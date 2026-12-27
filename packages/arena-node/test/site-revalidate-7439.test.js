// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7439: after a page swap a returning browser handed out the old file, kept for minutes (a proxy made it hours), and the guard stopped it. The page's
// files and lists now go with no-cache and their tag: the browser asks each time and gets a 304 when what it holds is still the file. A browser puts the 304's
// headers over the ones it kept, so the 304 carries freshly signed headers and the guard reads the answer as it reads a 200.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { schnorr } from '@noble/curves/secp256k1.js';
import { pageHashesText } from '../src/app-bundle.js';
import { servedFileStands, SERVED_FILE_HEADER } from '../../arena-protocol/src/served-file.js';
import { SERVED_HEADER } from '../../arena-protocol/src/served-sig.js';
import { joinedWithLock } from './lock-fixture.js';

const sha = (b) => createHash('sha256').update(b).digest('hex');
const verify = (sig, digest, key) => { try { return schnorr.verify(sig, digest, key); } catch { return false; } };
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
// node's http, not fetch: fetch keeps a cache of nothing and would hide what the seat sends
const ask = (port, path, headers = {}, method = 'GET') => new Promise((ok, no) => http.request({ host: '127.0.0.1', port, path, headers, method }, (r) => {
  const p = []; r.on('data', (d) => p.push(d)); r.on('end', () => ok({ status: r.statusCode, headers: r.headers, body: Buffer.concat(p) }));
}).on('error', no).end());

const BIG = 'const words = "the same words again";\n'.repeat(400);
const FILES = { 'index.html': '<!doctype html><title>a</title>', 'wallet.html': '<!doctype html><title>w</title>', 'verify-sw.js': 'self.x=1', 'a.js': BIG, 'c/d.js': 'x()' };

test('#7439 the page files and lists go with no-cache and their tag, and an ask that names the tag is answered 304 with fresh signatures', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'app-7439-'));
  mkdirSync(join(dir, 'c'));
  for (const [p, b] of Object.entries(FILES)) writeFileSync(join(dir, p), b);
  const list = pageHashesText({ csp: "default-src 'none'; script-src 'sha256-x'", files: FILES });
  writeFileSync(join(dir, 'PAGE-SHA256SUMS'), list);
  const sums = Buffer.from(`${sha(list)}  PAGE-SHA256SUMS\n`);
  writeFileSync(join(dir, 'SHA256SUMS'), sums);
  const was = process.env.ARENA_APP_DIR, wasPc = process.env.ARENA_PAGE_CHECK;
  process.env.ARENA_APP_DIR = dir; process.env.ARENA_PAGE_CHECK = '0';
  const s = await joinedWithLock({});
  try {
    const port = s.d.port, origin = `http://127.0.0.1:${port}`;
    const stands = (answer, path, body) => servedFileStands(answer.headers[SERVED_FILE_HEADER], { origin, path, bodyHash: sha(body), node: s.d.round.pubkey, nowMs: Date.now(), verify });
    for (const [url, name] of [['/site/', 'index.html'], ['/site/wallet.html', 'wallet.html'], ['/site/a.js', 'a.js'], ['/site/c/d.js', 'c/d.js'], ['/site/verify-sw.js', 'verify-sw.js']]) {
      await t.test(url, async () => {
        const first = await ask(port, url);
        assert.equal(first.status, 200);
        assert.equal(first.headers['cache-control'], name === 'verify-sw.js' ? 'no-cache' : 'public, no-cache, no-transform');
        assert.equal(first.headers.etag, `"${sha(FILES[name])}"`);
        const firstAt = stands(first, `/site/${name}`, FILES[name]).timeMs;
        await wait(5);
        const again = await ask(port, url, { 'if-none-match': first.headers.etag });
        assert.equal(again.status, 304, 'what the browser holds is still the file');
        assert.equal(again.body.length, 0);
        for (const h of ['etag', 'cache-control', 'vary', 'content-security-policy', 'x-content-type-options', 'access-control-allow-origin', 'access-control-expose-headers'])
          assert.equal(again.headers[h], first.headers[h], h);
        assert.ok(again.headers[SERVED_HEADER], 'the node\'s signed serving header');
        // as a browser keeps it: the body it has, the headers of the 304 over the kept ones
        const merged = { headers: { ...first.headers, ...again.headers } };
        const st = stands(merged, `/site/${name}`, FILES[name]);
        assert.equal(st.ok, true, st.why);
        assert.ok(st.timeMs > firstAt, 'signed anew: the guard refuses a signature older than 5 minutes');
        assert.equal((await ask(port, url, { 'if-none-match': `"${'0'.repeat(64)}"` })).status, 200, 'another file\'s tag: sent in full');
      });
    }
    await t.test('a packed copy\'s tag, also weakened, also before this seat has packed one', async () => {
      const tag = `"${sha(BIG)}-br"`;
      for (const said of [tag, `W/${tag}`, `"x", ${tag}`]) {
        const r = await ask(port, '/site/a.js', { 'if-none-match': said, 'accept-encoding': 'br' });
        assert.equal(r.status, 304, said);
        assert.equal(r.headers.etag, tag);
        assert.equal(r.headers['content-length'], undefined);
        assert.equal(r.headers['content-encoding'], undefined);
      }
      assert.equal((await ask(port, '/site/a.js', { 'if-none-match': tag }, 'HEAD')).status, 304);
    });
    await t.test('the lists', async () => {
      for (const [url, body] of [['/release/page-hashes', Buffer.from(list)], ['/release/sums', sums]]) {
        const first = await ask(port, url);
        assert.equal(first.status, 200, url);
        assert.equal(first.headers['cache-control'], 'public, no-cache, no-transform', url);
        assert.equal(first.headers.etag, `"${sha(body)}"`, url);
        assert.equal(sha(first.body), sha(body), url);
        const again = await ask(port, url, { 'if-none-match': first.headers.etag });
        assert.equal(again.status, 304, url);
        assert.equal(again.body.length, 0, url);
        assert.equal(again.headers.etag, first.headers.etag, url);
        assert.equal(again.headers['access-control-allow-origin'], first.headers['access-control-allow-origin'], url);
      }
    });
    await t.test('what a 304 costs', async () => {
      const full = await ask(port, '/site/a.js'), size = (r) => r.body.length + Object.entries(r.headers).reduce((n, [k, v]) => n + k.length + String(v).length + 4, 0);
      let ms = 0, short = null;
      for (let i = 0; i < 50; i += 1) { const t0 = performance.now(); short = await ask(port, '/site/a.js', { 'if-none-match': full.headers.etag }); ms += performance.now() - t0; }
      t.diagnostic(`200: ${size(full)} bytes; 304: ${size(short)} bytes, ${(ms / 50).toFixed(1)} ms a round trip on loopback`);
      assert.ok(size(short) < 1600, `a 304 is headers only: ${size(short)} bytes`);
    });
  } finally {
    if (was === undefined) Reflect.deleteProperty(process.env, 'ARENA_APP_DIR'); else process.env.ARENA_APP_DIR = was;
    if (wasPc === undefined) Reflect.deleteProperty(process.env, 'ARENA_PAGE_CHECK'); else process.env.ARENA_PAGE_CHECK = wasPc;
    await s.d.close();
  }
});
