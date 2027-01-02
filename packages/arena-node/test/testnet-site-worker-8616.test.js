// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #8616: the repository's Worker of the site is the one that runs - a deploy takes no path to the login page or to a guardian away
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import worker from '../../../deploy/testnet-site/worker.js';

const DOMAINS = ['testnet.bitcoinarena.io', 'testnet.bitcoin-arena.io'];
const NEW = `https://${DOMAINS[0]}`;
const PAGES = 'https://bitcoin-arena-site.pages.dev';
const ENV = { GUARDIAN_ORIGIN: 'https://guardians.example' };
const LIST = JSON.parse(readFileSync(new URL('../../../deploy/testnet-site/paths.json', import.meta.url), 'utf8'));
const UPGRADE = { connection: 'Upgrade', upgrade: 'websocket' };

// upstreams: a socket upgrade answers 101, everything else 200 (`missing` = URLs the Pages project answers 404)
let calls, missing, realFetch;
beforeEach(() => {
  calls = []; missing = new Set(); realFetch = globalThis.fetch;
  globalThis.fetch = async (req, init) => {
    calls.push({ url: req.url, method: req.method, upgrade: req.headers.get('upgrade'), redirect: init?.redirect });
    if (req.headers.get('upgrade') === 'websocket') return { status: 101, headers: new Headers() };
    return new Response('page', { status: missing.has(req.url) ? 404 : 200 });
  };
});
afterEach(() => { globalThis.fetch = realFetch; });

const ask = (url, { env = ENV, method = 'GET', upgrade = false } = {}) => worker.fetch(new Request(url, { method, headers: upgrade ? UPGRADE : {} }), env);
const target = (res) => { const to = res.headers.get('location'); if (!to) return undefined; const u = new URL(to, NEW); u.search = ''; return u.origin === NEW ? u.pathname : u.toString(); };

test('every path of the list answers as the list says', async () => {
  const wrong = [];
  for (const row of LIST) {
    const res = await ask(NEW + row.path, { upgrade: row.upgrade });
    if (res.status !== row.status || target(res) !== row.location) wrong.push(`${row.path}: ${res.status} ${target(res) ?? ''}`);
  }
  assert.deepEqual(wrong, []);
});

test('the list holds the login page and every guardian socket', () => {
  const paths = LIST.map((r) => r.path);
  const sockets = [1, 2, 3, 4, 5, 6, 7].flatMap((n) => [`/guardian-${n}/guardian`, `/fed2-${n}/guardian`]);
  for (const p of ['/', '/fed2-8/guardian', ...sockets]) assert.ok(paths.includes(p), p);
});

// tools/release/worker-check.mjs against a local server that runs the Worker
const serve = async (env) => {
  const server = http.createServer();
  const run = (req) => ask(`http://127.0.0.1:${server.address().port}${req.url}`, { env, upgrade: !!req.headers.upgrade });
  server.on('request', async (req, out) => { const res = await run(req); const to = res.headers.get('location'); out.writeHead(res.status, to ? { location: to } : {}); out.end(); });
  server.on('upgrade', async (req, socket) => { const res = await run(req); socket.end(`HTTP/1.1 ${res.status} x\r\n${res.status === 101 ? 'Connection: Upgrade\r\nUpgrade: websocket\r\n' : 'Content-Length: 0\r\nConnection: close\r\n'}\r\n`); });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
};
const check = (...sites) => new Promise((done) => execFile(process.execPath, [fileURLToPath(new URL('../../../tools/release/worker-check.mjs', import.meta.url)), ...sites],
  { timeout: 60000 }, (err, stdout) => done({ code: err ? err.code : 0, lines: stdout.trim().split('\n') })));

test('worker-check: one line per path, exit 0 when both sites answer as the list says, 1 when one does not', async () => {
  const good = await serve(ENV), bare = await serve({});
  try {
    const same = await check(good.url, good.url);
    assert.equal(same.code, 0, same.lines.join('\n'));
    assert.equal(same.lines.filter((l) => l.startsWith('ok ')).length, LIST.length);
    const other = await check(good.url, bare.url);
    assert.equal(other.code, 1);
    assert.deepEqual(other.lines.filter((l) => l.startsWith('DIFF')).map((l) => l.split(/\s+/)[1]), [1, 2, 3, 4, 5, 6, 7].map((n) => `/guardian-${n}/guardian`).concat('/fed2-8/guardian'));
  } finally { good.close(); bare.close(); }
});

test('the old domain sends every path of the list to the same place on the new one', async () => {
  for (const row of LIST) {
    const res = await ask(`https://${DOMAINS[1]}${row.path}?a=1`, { upgrade: row.upgrade });
    assert.equal(res.status, 308, row.path);
    assert.equal(res.headers.get('location'), `${NEW}${row.path}?a=1`);
  }
  assert.equal(calls.length, 0);
});

test('the root goes to the login page with the net and the seven seats, a node of the asker stays alone', async () => {
  const seats = [1, 2, 3, 4, 5, 6, 7].map((n) => `https://seat${n}.testnet.bitcoinarena.io`);
  for (const method of ['GET', 'HEAD']) {
    const bare = new URL((await ask(`${NEW}/`, { method })).headers.get('location'));
    assert.equal(bare.origin + bare.pathname, 'https://arena-verify.github.io/login.html');
    assert.equal(bare.searchParams.get('net'), 'testnet');
    assert.deepEqual(bare.searchParams.getAll('node'), seats);
  }
  const own = new URL((await ask(`${NEW}/?node=https%3A%2F%2Fmine.example&net=x&game=1`)).headers.get('location'));
  assert.deepEqual(own.searchParams.getAll('node'), ['https://mine.example']);
  assert.deepEqual(own.searchParams.getAll('net'), ['testnet']);
  assert.equal(own.searchParams.get('game'), '1');
  assert.equal(calls.length, 0);
});

test('a guardian socket goes to the host of the setting, path and search kept, on any path under it', async () => {
  for (const env of [ENV, { GUARDIAN_ORIGIN: `${ENV.GUARDIAN_ORIGIN}/` }]) {
    for (const path of ['/guardian-1/guardian', '/guardian-7/guardian/ws?x=1', '/fed2-8', '/fed2-8/', '/fed2-8/a?b=2']) {
      calls.length = 0;
      assert.equal((await ask(NEW + path, { env, upgrade: true })).status, 101, path);
      assert.deepEqual(calls.map((c) => [c.url, c.upgrade]), [[ENV.GUARDIAN_ORIGIN + path, 'websocket']]);
    }
  }
});

test('without the setting the guardian paths answer 503 with a plain sentence and ask nobody', async () => {
  for (const env of [undefined, {}, { GUARDIAN_ORIGIN: '' }]) {
    for (const path of ['/guardian-1/guardian', '/guardian-7/guardian/ws', '/fed2-8', '/fed2-8/a']) {
      for (const upgrade of [true, false]) {
        const res = await worker.fetch(new Request(NEW + path, { headers: upgrade ? UPGRADE : {} }), env);
        assert.equal(res.status, 503, path);
        assert.match(await res.text(), /guardian.*not set up/i);
      }
    }
  }
  assert.equal(calls.length, 0);
});

test('the other guardian paths and fed2-1 to fed2-7 go to their seat, with or without the setting', async () => {
  for (const env of [ENV, {}]) {
    for (const [path, to] of [['/fed2-1', 'https://mseat1.testnet.bitcoinarena.io/'], ['/fed2-7/x?y=1', 'https://mseat7.testnet.bitcoinarena.io/x?y=1'],
      ['/guardian-3', 'https://seat3.testnet.bitcoinarena.io/'], ['/guardian-3/status', 'https://seat3.testnet.bitcoinarena.io/status']]) {
      calls.length = 0;
      assert.equal((await ask(NEW + path, { env, upgrade: true })).status, 101, path);
      assert.deepEqual(calls.map((c) => c.url), [to]);
    }
  }
});

test('the pages of the site: a .html path is fetched at its pretty path, /classic/ is the /v19/ copy', async () => {
  const urls = async (path, opt) => { calls.length = 0; const res = await ask(NEW + path, opt); return [res.status, ...calls.map((c) => c.url)]; };
  assert.deepEqual(await urls('/verify.html?a=1'), [200, `${PAGES}/verify?a=1`]);
  assert.equal(calls[0].redirect, 'manual');
  assert.deepEqual(await urls('/index.html'), [200, `${PAGES}/`]);
  assert.deepEqual(await urls('/classic/app.js'), [200, `${PAGES}/v19/app.js`]);
  assert.deepEqual(await urls('/', { method: 'POST' }), [200, `${PAGES}/`]);
  missing.add(`${PAGES}/gone`);
  assert.deepEqual(await urls('/gone.html'), [200, `${PAGES}/gone`, `${PAGES}/gone.html`]);
  assert.deepEqual(await urls('/verify.html', { env: { ORIGIN: 'https://branch.example' } }), [200, 'https://branch.example/verify']);
});
