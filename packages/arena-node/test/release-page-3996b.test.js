// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE RULINGS ON THE RELEASE'S PAGE (kanban #3996, card comments 12080 Q1-Q6, 12084, 12085; #3978's 12083 (1)): legacy clients only under
// legacy/, verified by hash when loaded; two policies - "csp" strict for the entry documents, "csp-legacy" for legacy/ and the app document
// while legacy/ exists; each document's policy as a <meta> first in its <head>, a node's header the same plus frame-ancestors 'none'; no
// third-party script; the main place https://arena-verify.github.io/; /app-config.json names frontend_pk.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { schnorr } from '@noble/curves/secp256k1.js';
import { joinedWithLock } from './lock-fixture.js';
import { pageHashesText, parsePageHashes, policyOf, policyHeaderOf, appConfigFrontendPk, MAIN_PLACE } from '../src/app-bundle.js';
import { bundleCsp, withPolicyMeta, bundleRefusals, STRICT_POLICY } from '../../../tools/release/page-bundle.mjs';
import { sitePath, withIntegrity } from '../../../tools/build-arena-page.mjs';

const sha = (b) => createHash('sha256').update(b).digest('hex');
const b64 = (s) => `'sha256-${createHash('sha256').update(s).digest('base64')}'`;
const ROOT = new URL('../../../', import.meta.url);

test('#3996b PAGE-SHA256SUMS: a "csp-legacy" line 3 exactly when the list names files under legacy/', () => {
  const files = { 'index.html': Buffer.from('<p>x</p>'), 'legacy/Build/a.js': Buffer.from('1'), 'verify.html': Buffer.from('<p>v</p>') };
  const t = pageHashesText({ csp: "default-src 'none'", cspLegacy: "default-src 'none'; script-src 'unsafe-eval'", files });
  const lines = t.toString().split('\n');
  assert.equal(lines[1], "csp default-src 'none'");
  assert.equal(lines[2], "csp-legacy default-src 'none'; script-src 'unsafe-eval'");
  const p = parsePageHashes(t);
  assert.equal(p.cspLegacy, "default-src 'none'; script-src 'unsafe-eval'"); assert.equal(p.files.size, 3);
  assert.throws(() => pageHashesText({ csp: 'a', files }), /legacy\/ and has no "csp-legacy/);
  const plain = { 'index.html': Buffer.from('x') };
  assert.throws(() => pageHashesText({ csp: 'a', cspLegacy: 'b', files: plain }), /names no file under legacy\//, 'the loose policy ends with legacy/');
  assert.equal(parsePageHashes(pageHashesText({ csp: 'a', files: plain })).cspLegacy, null);
  // which document carries which: legacy/ and the app document loose while legacy/ exists; everything else strict
  assert.equal(policyOf(p, 'legacy/games/x/a.html'), p.cspLegacy);
  assert.equal(policyOf(p, 'index.html'), p.cspLegacy);
  assert.equal(policyOf(p, 'verify.html'), p.csp);
  assert.equal(policyOf(p, 'wallet/index.html'), p.csp);
  assert.equal(policyOf({ csp: 'a', cspLegacy: null }, 'index.html'), 'a', 'without legacy/ the app document is strict too');
  assert.equal(policyHeaderOf(p, 'verify.html'), "default-src 'none'; frame-ancestors 'none'");
});

test('#3996b the strict policy has no unsafe-eval, no blob: script, no unsafe-hashes; a strict document with a handler or style attribute is refused', () => {
  const app = '<!doctype html><head></head><script>boot()</script><button onclick="go()" style="color:red">x</button>';
  const verify = '<!doctype html><head></head><style>b{}</style><script>check()</script>';
  const { csp, cspLegacy } = bundleCsp({ 'index.html': Buffer.from(app), 'verify.html': Buffer.from(verify), 'legacy/blwp-core.js': Buffer.from('var BLWP;') });
  for (const bad of ["'unsafe-eval'", 'blob:', "'unsafe-hashes'"]) assert.ok(!new RegExp(`script-src[^;]*${bad.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(csp), `strict script-src has no ${bad}`);
  assert.ok(!csp.includes("'unsafe-hashes'")); assert.match(csp, /worker-src 'self';/);
  assert.ok(csp.includes(b64('check()')) && csp.includes(b64('b{}')), 'the verify page\'s blocks by hash');
  assert.ok(!csp.includes(b64('boot()')), 'the app document\'s code is not in the strict policy');
  assert.match(cspLegacy, /script-src 'self' blob: 'wasm-unsafe-eval' 'unsafe-eval' 'unsafe-hashes'/);
  for (const h of [b64('boot()'), b64('go()'), b64('color:red')]) assert.ok(cspLegacy.includes(h));
  assert.ok(!cspLegacy.includes(b64('check()')), 'the verify page\'s code is not in the loose policy');
  // the same app document without legacy/ is strict, and its handler stops the build by name
  assert.throws(() => bundleCsp({ 'index.html': Buffer.from(app) }), /index\.html carries the strict policy and has 1 handler and 1 style attribute/);
  assert.throws(() => bundleCsp({ 'verify.html': Buffer.from('<head></head><p style="x:y">'), 'legacy/a.js': Buffer.from('') }), /verify\.html carries the strict policy/);
  assert.equal(STRICT_POLICY([], []).includes('frame-ancestors'), false);
});

test('#3996b each document carries its policy as the first element of <head>; no head, no bundle', () => {
  const list = { csp: "default-src 'none'; script-src 'self' 'sha256-abc='", cspLegacy: "default-src 'none'; script-src 'unsafe-eval'" };
  const out = withPolicyMeta({ 'verify.html': Buffer.from('<!doctype html><html><head lang="en"><meta charset="utf-8"><title>v</title></head></html>'),
    'index.html': Buffer.from('<!doctype html><head>\n<meta charset="utf-8"></head>'), 'legacy/games/x/part-page.html': Buffer.from('<div>a fragment</div>'),
    'a.js': Buffer.from('x') }, list);
  assert.equal(out['verify.html'].toString(), `<!doctype html><html><head lang="en"><meta http-equiv="Content-Security-Policy" content="${list.csp}"><meta charset="utf-8"><title>v</title></head></html>`);
  assert.ok(out['index.html'].toString().startsWith(`<!doctype html><head><meta http-equiv="Content-Security-Policy" content="${list.cspLegacy}">`));
  assert.equal(out['legacy/games/x/part-page.html'].toString(), '<div>a fragment</div>', 'a legacy fragment is read by the app, not opened');
  assert.equal(out['a.js'].toString(), 'x');
  assert.throws(() => withPolicyMeta({ 'wallet/index.html': Buffer.from('<p>no head</p>') }, list), /wallet\/index\.html has no <head>/);
  assert.throws(() => withPolicyMeta({ 'v.html': Buffer.from('<head><meta http-equiv="content-security-policy" content="x"></head>') }, list), /already carries a policy meta/);
  // the meta does not change what the policies hash
  const files = { 'index.html': Buffer.from('<head></head><script>a()</script>'), 'legacy/x.js': Buffer.from('') };
  const c = bundleCsp(files);
  assert.deepEqual(bundleCsp(withPolicyMeta(files, c)), c);
});

test('#4533 the policy goes into the real <head>, never into a comment that names "<head>" (verify.html did: its CSP was not applied)', () => {
  const list = { csp: "default-src 'none'; script-src 'self'", cspLegacy: "default-src 'none'" };
  const doc = '<!doctype html>\n<!-- the build puts that\n     policy first in <head>). Edit the template. -->\n<html lang="en">\n<head>\n<meta charset="utf-8"></head></html>';
  const out = withPolicyMeta({ 'verify.html': Buffer.from(doc) }, list)['verify.html'].toString();
  const meta = `<meta http-equiv="Content-Security-Policy" content="${list.csp}">`;
  assert.ok(out.includes('<head>\n'.replace('\n', '') + meta), 'right after the real <head>');
  assert.equal(out.indexOf(meta) > out.indexOf('-->'), true, 'not inside the comment');
  assert.ok(out.includes('policy first in <head>). Edit'), 'the comment is unchanged');
  // a policy meta inside a comment is not "already carried", and the live verify.html's own template is placed right
  assert.doesNotThrow(() => withPolicyMeta({ 'v.html': Buffer.from('<!-- <meta http-equiv="content-security-policy" content="x"> --><head></head>') }, list));
  const real = readFileSync(new URL('../../../src/arena-ui/verify.html', import.meta.url), 'utf8');
  const v = withPolicyMeta({ 'verify.html': Buffer.from(real) }, list)['verify.html'].toString();
  assert.ok(v.indexOf(meta) > v.indexOf('-->'), 'verify.html: the policy after its leading comment');
});

test('#3996b no game code outside legacy/, nothing loaded from another origin (the analytics script is out)', () => {
  assert.deepEqual(bundleRefusals({ 'legacy/games/nextblock/unity-page.js': Buffer.from(''), 'legacy/Build/a.wasm.unityweb': Buffer.from(''), 'arena-client.js': Buffer.from('') }), []);
  assert.deepEqual(bundleRefusals({ 'games/rps/client.js': Buffer.from(''), 'Build/a.js': Buffer.from(''), 'blwp-core.js': Buffer.from(''), 'core-0847c99f.js': Buffer.from('') }).length, 4);
  const why = bundleRefusals({ 'index.html': Buffer.from('<script defer src="https://stats.example/script.js"></script><link rel="stylesheet" href="//cdn.example/a.css"><a href="https://x.example/">ok</a>') });
  assert.equal(why.length, 2); assert.match(why[0], /stats\.example/);
  // the page as it is in the source
  const html = readFileSync(new URL('src/arena-ui/index.html', ROOT), 'utf8');
  assert.deepEqual(bundleRefusals({ 'index.html': Buffer.from(html) }), [], 'the app document loads nothing from another origin');
  assert.doesNotMatch(html, /stats\.bitcoinarena\.io\/script\.js/);
});

test('#3996b the legacy clients are placed under legacy/ and checked by hash when loaded', () => {
  for (const [rel, at] of [['games/nextblock/unity-page.js', 'legacy/games/nextblock/unity-page.js'], ['blwp-core.js', 'legacy/blwp-core.js'],
    ['blwp-core-2069b4c2.js', 'legacy/blwp-core-2069b4c2.js'], ['core-8cbc74b2.js', 'legacy/core-8cbc74b2.js'], ['Build/x.loader.js', 'legacy/Build/x.loader.js'],
    ['textures.json', 'legacy/textures.json'], ['index.html', 'index.html'], ['arena-client.js', 'arena-client.js'], ['wallet/index.html', 'wallet/index.html']]) assert.equal(sitePath(rel), at, rel);
  const held = { 'legacy/a.js': Buffer.from('A'), 'legacy/b.css': Buffer.from('B') };
  const out = withIntegrity('<script src="legacy/a.js"></script><link rel="stylesheet" href="legacy/b.css"><script src="arena-client.js"></script>', (p) => held[p] || null);
  // kanban #4500 (found by #4498 on rc2): the app document runs in a sandbox="allow-scripts" frame, an opaque origin, so every file is
  // cross-origin to it - a no-cors load cannot be checked against its integrity and the browser refuses it ("BLWP is not defined");
  // crossorigin="anonymous" makes it a CORS load the hash is checked on
  assert.equal(out, `<script src="legacy/a.js" integrity="sha256-${createHash('sha256').update('A').digest('base64')}" crossorigin="anonymous"></script>`
    + `<link rel="stylesheet" href="legacy/b.css" integrity="sha256-${createHash('sha256').update('B').digest('base64')}" crossorigin="anonymous"><script src="arena-client.js"></script>`);
  assert.equal(withIntegrity('<script src="legacy/a.js" crossorigin="anonymous"></script>', (p) => held[p]),
    `<script src="legacy/a.js" integrity="sha256-${createHash('sha256').update('A').digest('base64')}" crossorigin="anonymous"></script>`, 'one crossorigin only');
  assert.throws(() => withIntegrity('<script src="legacy/none.js"></script>', () => null), /does not hold/);
  assert.throws(() => withIntegrity('<script src="legacy/a.js" integrity="sha256-x"></script>', (p) => held[p]), /already has an integrity/);
  // the page names its legacy files at legacy/, and fetches the client's files from there against their pins
  const html = readFileSync(new URL('src/arena-ui/index.html', ROOT), 'utf8');
  for (const p of ['legacy/games/nextblock/unity-page.js', 'legacy/games/btc-updown/market-page.css', 'legacy/blwp-core.js', "file: 'legacy/core-8cbc74b2.js'"]) assert.ok(html.includes(p), p);
  assert.doesNotMatch(html, /<script src="(games\/|blwp-core)/);
  assert.match(html, /const at = new URL\(LEGACY \+ rel\.split\('\/'\)\.map\(encodeURIComponent\)\.join\('\/'\) \+ u\.search, PAGE_BASE\)\.href;/);
  assert.match(html, /return realFetch\(atLegacy\(input, pin\), init\)/);
});

test('#3996b the main place is https://arena-verify.github.io/; /app-config.json names frontend_pk and the main place\'s checker', async () => {
  assert.equal(MAIN_PLACE, 'https://arena-verify.github.io/');
  const own = `02${schnorr.getPublicKey(Uint8Array.from({ length: 32 }, (_, i) => i + 1)).reduce((s, b) => s + b.toString(16).padStart(2, '0'), '')}`;
  assert.equal(appConfigFrontendPk(undefined, own), own, 'unset: the key the node\'s own fee share is paid to');
  assert.equal(appConfigFrontendPk('', own), own);
  assert.equal(appConfigFrontendPk('none', own), null);
  assert.equal(appConfigFrontendPk(` ${own.toUpperCase()} `, 'x'), own);
  assert.equal(appConfigFrontendPk('02' + 'f'.repeat(64), own), null, 'not a curve point: nothing named');
  assert.equal(appConfigFrontendPk('04' + 'a'.repeat(64), own), null);

  const dir = mkdtempSync(join(tmpdir(), 'app-3996b-'));
  mkdirSync(join(dir, 'legacy'));
  const raw = { 'index.html': Buffer.from('<!doctype html><head></head><script>1</script>'), 'verify.html': Buffer.from('<!doctype html><head></head><script>2</script>'),
    'legacy/core.js': Buffer.from('var x;') };
  const c = bundleCsp(raw);
  const files = withPolicyMeta(raw, c);
  for (const [p, b] of Object.entries(files)) writeFileSync(join(dir, p), b);
  const list = pageHashesText({ ...c, files });
  writeFileSync(join(dir, 'PAGE-SHA256SUMS'), list);
  const bundle = sha(list);
  const was = { app: process.env.ARENA_APP_DIR, checker: process.env.ARENA_CHECKER_URL, fpk: process.env.ARENA_FRONTEND_PK };
  process.env.ARENA_APP_DIR = dir; Reflect.deleteProperty(process.env, 'ARENA_CHECKER_URL'); Reflect.deleteProperty(process.env, 'ARENA_FRONTEND_PK');
  const ownerRec = { pubkey: 'ab'.repeat(32), claimedAtMs: 1 };
  const s = await joinedWithLock({ owner: { store: { read: () => ownerRec, write: (o) => Object.assign(ownerRec, o), writeCode: () => {} } } });
  try {
    const base = `http://127.0.0.1:${s.d.port}`;
    const head = async (p) => (await fetch(`${base}/app/${bundle}/${p}`)).headers.get('content-security-policy');
    assert.equal(await head('verify.html'), `${c.csp}; frame-ancestors 'none'`, 'a strict document: its policy, framing forbidden');
    assert.equal(await head('index.html'), `${c.cspLegacy}; frame-ancestors 'none'`, 'the app document while legacy/ exists');
    assert.equal(await head('legacy/core.js'), `${c.cspLegacy}; frame-ancestors 'none'`);
    const v = Buffer.from(await (await fetch(`${base}/app/${bundle}/verify.html`)).arrayBuffer()).toString();
    assert.ok(v.startsWith(`<!doctype html><head><meta http-equiv="Content-Security-Policy" content="${c.csp}">`), 'the same policy inside the bytes');
    const app = await (await fetch(`${base}/app/`)).json();
    assert.equal(app.csp, c.csp); assert.equal(app.csp_legacy, c.cspLegacy);
    const cfg = await (await fetch(`${base}/app-config.json`)).json();
    assert.equal(cfg.checker, 'https://arena-verify.github.io/verify.html#check');
    assert.match(cfg.frontend_pk, /^02[0-9a-f]{64}$/);
    assert.equal(cfg.frontend_pk, `02${cfg.node}`, 'the key the node\'s fee share is paid to: refundKeyOf of its node key');
  } finally {
    for (const [k, v] of [['ARENA_APP_DIR', was.app], ['ARENA_CHECKER_URL', was.checker], ['ARENA_FRONTEND_PK', was.fpk]]) {
      if (v === undefined) Reflect.deleteProperty(process.env, k); else process.env[k] = v;
    }
    await s.d.close();
  }
});
