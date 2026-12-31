// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// EVERY FUNCTION A PAGE CALLS ON THE CLIENT IS ONE THE BUILT CLIENT HAS (kanban #6937). tools/bundle.js hands out a written list of names; the tests of the page pass the source modules in, so a
// name missing from the list was seen by none of them. Here the client is built as the page gets it, run, and asked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
/** The names a document asks of the client: ARENACLIENT.x, a copy of it under another name (const C = window.ARENACLIENT ... C.x, up to the end of its block), and { a, b } = ARENACLIENT. */
export function namesAsked(all) {
  const text = all.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');   // a comment calls nothing
  const names = new Set([...text.matchAll(/\bARENACLIENT\s*(?:\?\.|\.)\s*([A-Za-z_$][\w$]*)/g)].map((m) => m[1]));
  for (const m of text.matchAll(/\{([^{}]*)\}\s*=\s*(?:window\.)?ARENACLIENT\b(?!\s*\??\.)/g)) for (const x of m[1].split(',')) { const n = x.split(':')[0].split('=')[0].trim(); if (n) names.add(n); }
  for (const m of text.matchAll(/\b([A-Za-z_$][\w$]*)\s*=\s*(?:window\.)?ARENACLIENT\s*[;,)]/g)) {
    let depth = 0, end = m.index; for (; end < text.length; end++) { if (text[end] === '{') depth++; else if (text[end] === '}' && --depth < 0) break; }
    for (const x of text.slice(m.index, end).matchAll(new RegExp(`(?<![\\w$.])${m[1].replace(/\$/g, '\\$')}\\.([A-Za-z_$][\\w$]*)`, 'g'))) names.add(x[1]);
  }
  return names;
}

test('every function the lobby calls on the client is in the built client', () => {
  const out = mkdtempSync(join(tmpdir(), 'names-6937-')); execFileSync(process.execPath, [fileURLToPath(new URL('../tools/bundle.js', import.meta.url))], { env: { ...process.env, ARENA_BUNDLE_OUT: out } });
  const code = readFileSync(join(out, 'arena-client.js'), 'utf8'), client = new Function('module', 'exports', 'require', code + '\n;return ARENACLIENT;')({ exports: {} }, {}, createRequire(import.meta.url));
  const page = read('../../../src/arena-ui/index.html'), asked = namesAsked(page), made = new Set([...page.matchAll(/\bARENACLIENT\.([A-Za-z_$][\w$]*)\s*=(?!=)/g)].map((m) => m[1]));   // what the page puts there itself
  assert.ok(asked.size > 300, `the page's calls are found: ${asked.size}`);
  assert.deepEqual([...asked].filter((n) => client[n] === undefined && !made.has(n)).sort(), []);
  for (const n of ['ecashIsFor', 'listedNamedGateways']) assert.equal(typeof client[n], 'function', n);
});
test('the login page and the wallet page call nothing on that client: their own bundler takes their imports, and stops at a name that is not there', () => {
  for (const f of ['verify-page.js', 'wallet-page.js']) { assert.equal(namesAsked(read(`../src/${f}`)).size, 0, f); assert.match(read(`../src/${f}`), /^import \{/m); }
  for (const f of ['verify-page.html', 'wallet-page.html']) assert.equal(namesAsked(read(`../src/${f}`)).size, 0, f);
  assert.equal(namesAsked(read('../../../src/arena-ui/verify-sw.html')).size, 0);
});
test('the names are found however the page writes them', () => {
  assert.deepEqual([...namesAsked('// ARENACLIENT.z\nARENACLIENT.a(); window.ARENACLIENT?.b; const { c, d: e } = window.ARENACLIENT; { const C = window.ARENACLIENT, v = 1; C.f(C.g); } C.h; ({ x, y } = ARENACLIENT.i());')].sort(), ['a', 'b', 'c', 'd', 'f', 'g', 'i']);
});

// THE SHIPPED LOCK CLIENT HAS EVERY METHOD THE PAGE CALLS ON IT (kanban #7782). The page asks for the newer ones behind a typeof guard, so an older build skips a cure without a word: here the
// COMMITTED files of dist/ are loaded and asked, not the Rust source.
/** Names behind such a variable that are not the lock client's own: page-lock.js puts recoverAfresh on the wallet itself; the others belong to other objects the lobby calls `wallet` or `client`
 *  (the wallet connector, a market client). A method of the lock client never goes on this list, also not one the page asks for by typeof. */
const NOT_THE_LOCK_CLIENTS = ['current', 'locksHeld', 'openRound', 'recoverAfresh', 'setLockSeats', 'sign'];
const code = (t) => t.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
const onName = (text, v) => { const n = v.replace(/\$/g, '\\$');
  return [...text.matchAll(new RegExp(`(?<![\\w$.])${n}(?:\\?\\.|\\.)([A-Za-z_$][\\w$]*)\\s*(?:\\?\\.)?\\(|typeof\\s+${n}(?:\\?\\.|\\.)([A-Za-z_$][\\w$]*)`, 'g'))].map((m) => m[1] || m[2]); };
/** What the engine and the lobby call on the lock client and on a wallet of it. The engine names them always the same; the lobby also uses `c` for other things, so there such a
 *  variable counts from where a wallet is put in it to the end of that block. */
export function lockNamesAsked(engine, page) {
  const e = code(engine), p = code(page), names = new Set(['client', 'wallet', 'LockClient', 'stale', 'c'].flatMap((v) => onName(e, v)));
  for (const v of ['client', 'wallet', 'main', 'other', 'LockClient']) for (const x of onName(p, v)) names.add(x);
  for (const m of p.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*=\s*await\s+(?:Promise\.race\(\[\s*)?(?:window\.)?ARENACLIENT\.(?:openPlayerWallet|playerWallet)\(/g)) {
    let depth = 0, end = m.index; for (; end < p.length; end++) { if (p[end] === '{') depth++; else if (p[end] === '}' && --depth < 0) break; }
    for (const x of onName(p.slice(m.index, end), m[1])) names.add(x);
  }
  return names;
}

test('every method the page calls on the lock client is in the shipped lock client, its script and its wasm', async () => {
  const dist = (f) => new URL(`../dist/${f}`, import.meta.url), esm = join(mkdtempSync(join(tmpdir(), 'names-7782-')), 'lock.mjs');
  copyFileSync(dist('blwp_lock_client.js'), esm);
  const { LockClient } = await import(pathToFileURL(esm).href);
  const asked = lockNamesAsked(read('../src/page-lock.js'), read('../../../src/arena-ui/index.html'));
  for (const n of ['join', 'recover', 'balanceMsat', 'lockSubmit', 'lockAccepted', 'lockStatus', 'lockKeptUnder', 'locksByRefundKey', 'receiveEcash', 'keepBlockCount']) assert.ok(asked.has(n), `the call of ${n} is found`);
  const missing = [...asked].filter((n) => !NOT_THE_LOCK_CLIENTS.includes(n) && typeof LockClient.prototype[n] !== 'function' && typeof LockClient[n] !== 'function').sort();
  assert.deepEqual(missing, []);
  // the script's methods are calls into the wasm beside it: the two are one build
  const exported = new Set(WebAssembly.Module.exports(new WebAssembly.Module(readFileSync(dist('blwp_lock_client_bg.wasm')))).map((x) => x.name));
  assert.deepEqual([...new Set([...readFileSync(esm, 'utf8').matchAll(/\bwasm\.(lockclient_\w+)/g)].map((m) => m[1]))].filter((n) => !exported.has(n)).sort(), []);
});
