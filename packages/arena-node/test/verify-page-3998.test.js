// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE VERIFY PAGE IS ONE SELF-CONTAINED FILE UNDER THE STRICT POLICY (kanban #3998, #3930 step 6, spec §24C.3): src/arena-ui/verify.html is
// part of the bundle (sitePath: at its own path, not legacy), loads no file from anywhere, has no handler or style attribute (its inline
// code goes by hash), carries the checker's sentence word for word and the trust sentence, and its built-in publisher is Bitcoin Arena's
// pinned set. Its behaviour in Chrome (match, outdated, foreign publisher, mismatch) is tools/release/verify-page-chrome.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { bundleCsp, withPolicyMeta, bundleRefusals } from '../../../tools/release/page-bundle.mjs';
import { sitePath, sources } from '../../../tools/build-arena-page.mjs';
import { BITCOIN_ARENA, BITCOIN_ARENA_ID } from '../../arena-installer/src/release-publishers.js';

const ROOT = new URL('../../../', import.meta.url);
const html = readFileSync(new URL('src/arena-ui/verify.html', ROOT), 'utf8');
// kanban #3999: the page's code is packages/arena-client/src/verify-page.js, bundled into the one inline script of verify.html
const code = readFileSync(new URL('packages/arena-client/src/verify-page.js', ROOT), 'utf8');
const outside = html.replace(/<script>[\s\S]*?<\/script>/g, '<script></script>');

test('#3998 verify.html is in the page, at its own path, and builds under the strict policy', () => {
  assert.ok(Object.keys(sources()).includes('verify.html'));
  assert.equal(sitePath('verify.html'), 'verify.html', 'not under legacy/');
  const files = { 'verify.html': Buffer.from(html) };
  assert.deepEqual(bundleRefusals(files), []);
  const list = bundleCsp(files);   // throws on a handler or style attribute in a strict document
  assert.equal(list.cspLegacy, null);
  assert.doesNotMatch(list.csp, /'unsafe-eval'|'unsafe-hashes'|script-src[^;]*blob:/);
  const built = withPolicyMeta(files, list)['verify.html'].toString('utf8');
  assert.match(built, /<head>\s*<meta http-equiv="Content-Security-Policy"/, 'its policy is the first element of its head');
  // its inline script and style blocks are each named by hash in the policy
  for (const m of html.matchAll(/<(script|style)\b[^>]*>([\s\S]*?)<\/\1>/g)) {
    const h = `'sha256-${createHash('sha256').update(m[2], 'utf8').digest('base64')}'`;
    assert.ok(list.csp.includes(h), `${m[1]} block by hash`);
  }
});

test('#3998 verify.html loads nothing from anywhere and says what it is', () => {
  // kanban #7855: the QR library's own createImgTag, never called here, holds '<img' and ' src=' as two strings: that one place is taken out, once
  const noQr = html.replace(/"<img",(\w+)\+=' src="'/, '');
  assert.doesNotMatch(noQr, /<(script|img|iframe|link|object|embed|audio|video|source)\b[^>]*\s(src|href|data)\s*=/i, 'no file loaded');
  const style = (/<style>([\s\S]*?)<\/style>/.exec(html) || [])[1];
  assert.ok(style); assert.doesNotMatch(style, /@import|url\(/i, 'no style loaded');
  assert.doesNotMatch(outside, /\son[a-z]+\s*=/i, 'no handler attribute');
  assert.doesNotMatch(outside, /\sstyle\s*=/i, 'no style attribute');
  assert.equal((html.match(/<script\b/g) || []).length, 1, 'one script, inline');
  assert.ok(code.includes('This checked the code this page sent. It finds mistakes - an outdated or broken page, another publisher\\\'s build. It cannot detect an operator who wants to deceive you. To sign in, use Verify & sign in.'),
    'the checker\'s sentence, word for word (§24C.3 (A))');
  assert.ok(html.includes('It cannot detect an operator who wants to deceive you. To sign in, use Verify & sign in.'), 'and in the built page');
  assert.ok(html.includes('You trust the place you got this page from, once. A content address (IPFS) or a local copy whose SHA-256 you checked trusts nobody.'));
  for (const t of ['arena-check/1', 'arena-check-result/1', 'unknown-release', 'foreign-publisher', 'arena-frame/1']) assert.ok(html.includes(t), t);
});

test('#3998 the built-in publisher of verify.html is Bitcoin Arena\'s pinned 2-of-3 set, and its id is computed as the installer computes it', () => {
  const m = /export const BUILT_IN = \{ name: '([^']+)', genesis: \{ threshold: (\d+), keys: \[([^\]]+)\] \}/.exec(code);
  assert.ok(m, 'BUILT_IN found');
  const keys = [...m[3].matchAll(/'([0-9a-f]{64})'/g)].map((x) => x[1]);
  assert.equal(m[1], BITCOIN_ARENA.name); assert.equal(Number(m[2]), BITCOIN_ARENA.genesis.threshold);
  assert.deepEqual(keys, [...BITCOIN_ARENA.genesis.keys]);
  // the page's publisherIdOf: SHA-256(domain || JSON { seq: 0, threshold, keys sorted })
  assert.ok(code.includes("export const PUBLISHER_DOMAIN = 'arena-release-publisher/1';"));
  const id = createHash('sha256').update('arena-release-publisher/1' + JSON.stringify({ seq: 0, threshold: 2, keys: [...keys].sort() })).digest('hex');
  assert.equal(id, BITCOIN_ARENA_ID);
});
