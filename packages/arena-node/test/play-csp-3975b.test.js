// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE PLAY POLICY, DERIVED FROM THE PINNED BYTES (kanban #3975 ruling, card comment 12053): no 'unsafe-inline' - inline code by hash, one
// 'sha256-…' per inline <script> (no src) and per <style> element in file order; every other file only from this node's /asset/; the hashes
// computed apart (Python hashlib) and kept.
import test from 'node:test';
import assert from 'node:assert/strict';
import { playCsp, inlineHashes, httpOriginOf } from '../src/hosted-client.js';

const CLIENT = Buffer.from('<!doctype html><html><head><style>body{margin:0}</style>'
  + '<script src="/asset/' + 'ab'.repeat(32) + '"></script>'
  + '<script>document.body.dataset.a="1"</script></head><body>'
  + '<SCRIPT type="module">\n  document.body.dataset.b = "2";\n</SCRIPT ></body></html>');
const H_A = "'sha256-oQlhCVnb57+NReg70IdzYBWdmyWoHMmleGfhQksJkd8='";
const H_B = "'sha256-4N7eq1V33PmQdXC43sGj9+HVpSjdYVU3fKuUx9tHzNA='";
const H_STYLE = "'sha256-IAdwN3biDCQ3brrgp1m8kBEsPQYyqfREKOEfeoREopc='";

test('#3975b the inline code of a pinned client by hash, in file order; a script with src is not inline', () => {
  assert.deepEqual(inlineHashes(CLIENT, 'script'), [H_A, H_B]);
  assert.deepEqual(inlineHashes(CLIENT, 'style'), [H_STYLE]);
  assert.deepEqual(inlineHashes(Buffer.from('<p>no code</p>'), 'script'), []);
});

test('#3975b the policy as ruled, exactly, and nothing unsafe in it', () => {
  const peers = ['wss://n2.example/guardian', 'https://quiet-river-4821.trycloudflare.com', 'https://n3.example:8443'];
  const csp = playCsp({ origin: 'https://quiet-river-4821.trycloudflare.com', client: CLIENT, peers });
  const O = 'https://quiet-river-4821.trycloudflare.com', A = `${O}/asset/`;
  assert.equal(csp, [
    "default-src 'none'",
    `script-src ${A} ${H_A} ${H_B} 'wasm-unsafe-eval'`,
    `style-src ${A} ${H_STYLE}`,
    `img-src ${A} data: blob:`,
    `media-src ${A} data: blob:`,
    `font-src ${A} data: blob:`,
    `worker-src ${A} blob:`,
    `connect-src ${O} wss://quiet-river-4821.trycloudflare.com https://n2.example https://n3.example:8443 wss://n2.example wss://n3.example:8443`,
    "frame-src 'none'", "form-action 'none'", "base-uri 'none'", 'frame-ancestors https:'].join('; '));   // kanban #5126: the lobby frames it in the player's tab
  assert.doesNotMatch(csp, /'unsafe-inline'|'unsafe-eval'|'unsafe-hashes'|'self'/);
  // the same bytes and origin give the same header (a prober derives it and compares); other bytes another one
  assert.equal(playCsp({ origin: `${O}/`, client: Buffer.from(CLIENT), peers: [...peers].reverse() }), csp);
  assert.notEqual(playCsp({ origin: O, client: Buffer.from(String(CLIENT).replace('"1"', '"x"')), peers }), csp);
});

test('#3975b the own origin: from the public address (wss -> https), never something that is not a plain origin', () => {
  assert.equal(httpOriginOf('wss://Node.Example:8443/'), 'https://node.example:8443');
  assert.equal(httpOriginOf('127.0.0.1:24011', 'http'), 'http://127.0.0.1:24011');
  for (const bad of ['javascript:alert(1)', "https://x.example'; script-src *", 'https://u:p@x.example', '']) assert.equal(httpOriginOf(bad), null, bad);
  assert.throws(() => playCsp({ origin: 'javascript:alert(1)', client: CLIENT }), /own origin/);
});
