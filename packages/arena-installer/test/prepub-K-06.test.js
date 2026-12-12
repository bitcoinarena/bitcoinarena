// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4863 (prepub K-06, High): the sign-in address of `bitcoinarena open` is passed to the browser on its command line, so any local
// user sees it in `ps`. The address alone must never answer the owner key: /key needs the cookie the page set in the browser that opened it
// first, and a browser's fetch metadata; a second opener of the address spoils the hand-over for everyone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { ownerKeyOf, serveHandoff, handedAt } from '../src/owner-handoff.js';

const seed = '3c'.repeat(32);
const NAV = { 'sec-fetch-site': 'none', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' };
const XHR = { 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' };
const ask = (url, { method = 'GET', headers = {} } = {}) => new Promise((ok, fail) => {
  const u = new URL(url);
  const r = request({ host: '127.0.0.1', port: u.port, path: u.pathname, method, headers }, (res) => {
    let b = ''; res.on('data', (d) => { b += d; }); res.on('end', () => ok({ status: res.statusCode, body: b, cookie: (res.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ') }));
  });
  r.on('error', fail); r.end();
});
const node = () => {
  const home = mkdtempSync(join(tmpdir(), 'k06-'));
  writeFileSync(join(home, 'state.json'), JSON.stringify({ owner: { mode: 'seed' } }));
  writeFileSync(join(home, 'seed.hex'), seed + '\n');
  return home;
};
const target = 'https://testnet.bitcoinarena.io/owner/#node=ab&owner-handoff';

test('a local user who read the address from ps gets no key: not directly, not with forged fetch metadata', async () => {
  const home = node(); const key = ownerKeyOf(home);
  const { url, done } = await serveHandoff({ home, key, target, holdMs: 50, ttlMs: 400 });
  const direct = await ask(url + '/key');
  assert.notEqual(direct.status, 200, 'the address alone answers no key');
  assert.ok(!direct.body.includes(key.secret) && !direct.body.includes(key.dev));
  const forged = await ask(url + '/key', { headers: XHR });
  assert.notEqual(forged.status, 200, 'fetch metadata without the browser\'s cookie answers no key');
  assert.ok(!forged.body.includes(key.secret));
  assert.equal(await done, false);
});

test('the attacker opens the address before the browser: the browser\'s visit spoils the hand-over, nobody gets the key', async () => {
  const home = node(); const key = ownerKeyOf(home);
  const { url, done } = await serveHandoff({ home, key, target, holdMs: 300 });
  const thief = await ask(url, { headers: NAV });
  assert.ok(thief.cookie, 'the first opener gets the page');
  const pending = ask(url + '/key', { headers: { ...XHR, cookie: thief.cookie } });   // held back a moment
  const browser = await ask(url, { headers: NAV });                                  // the owner's browser arrives
  assert.notEqual(browser.status, 200);
  assert.ok(!browser.cookie, 'a second opener gets no cookie');
  const r = await pending;
  assert.notEqual(r.status, 200, 'the key is refused once a second opener came');
  assert.ok(!r.body.includes(key.secret) && !r.body.includes(key.dev));
  assert.equal(await done, false);
  assert.equal(handedAt(home), null);
});

test('the owner\'s browser: page, cookie, fetch metadata -> the key once, the hand-over recorded', async () => {
  const home = node(); const key = ownerKeyOf(home);
  const { url, done } = await serveHandoff({ home, key, target, holdMs: 50 });
  const page = await ask(url, { headers: NAV });
  assert.equal(page.status, 200);
  assert.ok(page.cookie);
  assert.notEqual((await ask(url + '/key', { headers: { cookie: page.cookie } })).status, 200, 'no fetch metadata: refused');
  const k = await ask(url + '/key', { headers: { ...XHR, cookie: page.cookie } });
  assert.deepEqual(JSON.parse(k.body), { ok: true, ...key });
  assert.equal((await ask(url + '/key', { headers: { ...XHR, cookie: page.cookie } })).status, 410, 'once');
  assert.equal((await ask(url, { headers: { ...NAV, cookie: page.cookie } })).status, 200, 'the same browser may reload its page');
  await ask(url + '/done', { method: 'POST', headers: { ...XHR, cookie: page.cookie } });
  assert.equal(await done, true);
  assert.ok(handedAt(home) > 0);
});
