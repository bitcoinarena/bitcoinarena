// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6050 (devnet 2026-12-22, round 3fd9b457): a Next Block winner's stake came back 5 s before his winnings. The page said "No payout this round: your
// 90 sat stake came back" while the payout was still waiting, and dropped "You won" as a repeat: the same 90,000 msat for the same round.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const HTML = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const a = HTML.indexOf('window.ARENA_ROUND_RESULT_LINE = '), b = HTML.indexOf('window.ARENA_ROUND_RESULT = ', a), e = HTML.indexOf('\n    })();', b);
/** The page's own two functions with a notice element that keeps every line it was given. */
function page() {
  const said = [], el = { set textContent(v) { said.push(v); }, classList: { add() {}, remove() {} }, appendChild() {}, onclick: null };
  const window = { ARENA_ENTRY_TAKEN: () => null, ARENA_BROWSER_STORE: () => ({ setItem() {} }) };
  const document = { getElementById: () => el, createElement: () => ({ setAttribute() {} }) };
  new Function('window', 'document', 'setTimeout', 'clearTimeout', 'console', `const sats = (msat) => (BigInt(msat || 0) / 1000n).toLocaleString('en-US') + ' sat';
    const big = (v) => { try { return BigInt(v || 0); } catch { return 0n; } }; const said = new Set(); ${HTML.slice(a, e)}`)(window, document, () => 1, () => {}, { log() {}, error(x) { throw new Error(x); } });
  return { window, said };
}
const REC = { own: true, order: 0, roundIdHex: '3fd9b457' + '0'.repeat(56) };

test('#6050 the stake first, the winnings of the same sum after it: no "No payout", and "You won" is said', () => {
  const p = page();
  p.window.ARENA_ROUND_RESULT(REC, { stakeMsat: '90000', stake: { state: 'forfeit' }, payout: { state: 'waiting', why: 'no seat holds an accepted settlement yet' } }, 90000n);
  p.window.ARENA_ROUND_RESULT(REC, { payoutMsat: '90000', payout: { state: 'collected' }, stake: { state: 'collected' } }, 90000n);
  assert.deepEqual(p.said, ['Round 3fd9b457: Your 90 sat stake came back \u00b7 +90 sat into your wallet', 'Round 3fd9b457: You won: 90 sat payout \u00b7 +90 sat into your wallet']);
  p.window.ARENA_ROUND_RESULT(REC, { payoutMsat: '90000', payout: { state: 'collected' }, stake: {} }, 90000n);
  assert.equal(p.said.length, 2, 'the win is said once');
});
test('#6050 a payout decided as none is said as before', () => {
  const p = page();
  p.window.ARENA_ROUND_RESULT(REC, { stakeMsat: '90000', stake: {}, payout: { state: 'none' } }, 90000n);
  assert.deepEqual(p.said, ['Round 3fd9b457: No payout this round: your 90 sat stake came back \u00b7 +90 sat into your wallet']);
});
