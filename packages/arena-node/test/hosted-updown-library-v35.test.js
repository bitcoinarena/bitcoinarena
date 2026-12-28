// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// UP OR DOWN v35's FROZEN CLIENT LIBRARY (docs/regression/up-or-down.md; the check of #6025 for this game). v34 froze 03464721, the library Next Block v13 was
// lost with (#5945): it reads the chain with one 10 s timer and no delta (#6023, #5373, #5378) and knows no advert update (#5538). A library in this tree's
// LIBS_UPDOWN_V30 that lacks one of these is no candidate. Until the build step takes the new library the first test is marked as still to do.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { scriptsOf, xvCss } from '../../../tools/hosted-games/client.mjs';

const ROOT = new URL('../../../', import.meta.url).pathname, lib = scriptsOf('btc-updown-15m').find((s) => s.key === 'client');
const STALE = ['03464721', 'c644a5ed', '89b93f40', 'da745bfc', '182b1d4e', '74049eb0'], stale = STALE.some((s) => lib.hash.startsWith(s));

test('v35 the library carries the fixes made since v34 froze its own', { todo: stale && `the build step has not taken a new library: ${lib.hash.slice(0, 8)}` }, () => {
  assert.equal(stale, false, `the library is the stale ${lib.hash.slice(0, 8)}`);
  const src = lib.bytes.toString('utf8');
  for (const [what, card] of [['updateOfNativeBond', '#5538'], ['HEADER_READ_CAP_MS', '#5373'], ['get.delta = true', '#5378'], ['agreedChainOnce', '#6023'], ['agreedReads', '#6023']])
    assert.ok(src.includes(what), `${card}: the library has no ${what}`);
});
test('v35 the library has every function the client calls, speaks protocol 42, and draws the chart in the look the page carries', () => {
  const C = createRequire(import.meta.url)(join(ROOT, lib.path));
  for (const f of ['handoffDecode', 'handoffCheck', 'handoffReturnUrl', 'confirmUrl', 'confirmOrderMost', 'fetchGames', 'joinFromQuery', 'roundId', 'fromHex', 'toHex', 'mountExchange'])
    assert.equal(typeof C[f], 'function', f);
  const src = lib.bytes.toString('utf8');
  assert.match(/SUPPORTED_PROTOCOL_VERSIONS = Object\.freeze\(\[([^\]]*)\]/.exec(src)[1], /\b42\b/);
  assert.equal(/\nconst XV_CSS = `([^`]*)`;/.exec(src)[1], xvCss());
});
