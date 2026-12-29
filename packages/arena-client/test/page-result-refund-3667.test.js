// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3667 (feedback #457): after a refunded 100 sat Up/Down order the result line read "No payout this round: your 99 sat stake came back
// · +100 sat into your wallet" - the stake lock (the order less its 1 % fee lock) and everything credited for the round, two sums in one
// sentence, while the wallet history said "Refund - 100 of 100 sat back". The line now names one amount the player can check: the whole
// order when more than the stake came back. It runs as the page has it (src/arena-ui/index.html ARENA_ROUND_RESULT_LINE).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const HTML = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const a = HTML.indexOf('window.ARENA_ROUND_RESULT_LINE = '), b = HTML.indexOf('window.ARENA_ROUND_RESULT = ', a);
const line = new Function(`const sats = (msat) => { try { return (BigInt(msat || 0) / 1000n).toLocaleString('en-US') + ' sat'; } catch { return '? sat'; } };
  const big = (v) => { try { return BigInt(v || 0); } catch { return 0n; } }; const window = {}; ${HTML.slice(a, b)}; return window.ARENA_ROUND_RESULT_LINE;`)();

test('#3667 a refund of the whole order says one amount, the one credited', () => {
  const got = line({ stakeMsat: '99000', stake: { state: 'refunded' } }, 100000n);
  console.log('#3667 MEASURED stake 99000 + fee lock 1000, credited 100000:', JSON.stringify(got));
  assert.equal(got, 'No payout this round: your 100 sat order came back in full · +100 sat into your wallet');
  assert.ok(!/99 sat stake came back/.test(got), 'the stake lock alone is said as what came back');
  assert.equal(line({ stakeMsat: '99000', stake: { refused: true } }, 100000n),
    'Your entry was not taken: your 100 sat order came back in full · +100 sat into your wallet');
});

test('#3667 a stake back with nothing more credited is said as before', () => {
  assert.equal(line({ stakeMsat: '90000', stake: {} }, 90000n), 'No payout this round: your 90 sat stake came back · +90 sat into your wallet');
  assert.equal(line({ stakeMsat: '90000', stake: { refused: true } }, 0n), 'Your entry was not taken: your 90 sat stake came back');
  assert.equal(line({ stakeMsat: '4000', stake: { fee: true, state: 'lost' } }, 4000n), 'Your 4 sat fee lock came back · +4 sat into your wallet');
});

test('#7680 nothing owed any more: what this browser\'s note says was collected is said', () => {
  const none = { payoutMsat: 0n, stakeMsat: 0n, refundMsat: 0n }, noted = (msat) => ({ state: 'collected', msat });
  assert.equal(line({ ...none, payout: { state: 'none' }, stake: noted(90000n) }, 0n), 'No payout this round: your 90 sat stake came back');
  assert.equal(line({ ...none, payout: noted(180000n), stake: {} }, 0n), 'You won: 180 sat payout');
  assert.equal(line({ ...none, payout: noted(180000n), stake: noted(90000n) }, 90000n), 'You won: 180 sat payout and your 90 sat stake back', 'the credited sum covers a part: not said beside');
  assert.equal(line({ ...none, payout: noted(180000n), stake: noted(90000n) }, 270000n), 'You won: 180 sat payout and your 90 sat stake back · +270 sat into your wallet');
});

test('#7680 a part that reads gone has no note: never said as come back or won, and not as "no payout"', () => {
  const none = { payoutMsat: 0n, stakeMsat: 0n, refundMsat: 0n, final: true };
  assert.equal(line({ ...none, payout: { state: 'none' }, stake: { state: 'gone', msat: 90000n } }, 0n), '');
  assert.equal(line({ ...none, payout: { state: 'gone', msat: 180000n }, stake: {} }, 0n), '');
  assert.equal(line({ ...none, payout: { state: 'gone' }, stake: { state: 'collected', msat: 90000n } }, 0n), 'Your 90 sat stake came back');
});

test('#7680 a fee lock beside a payout is not said as the stake', () => {
  assert.equal(line({ payoutMsat: 180000n, stakeMsat: 4000n, stake: { fee: true }, payout: {} }, 184000n), 'You won: 180 sat payout · +184 sat into your wallet');
});

const waitLine = new Function(`const sats = (msat) => (BigInt(msat || 0) / 1000n).toLocaleString('en-US') + ' sat';
  const big = (v) => { try { return BigInt(v || 0); } catch { return 0n; } }; const window = {}; ${HTML.slice(a, b)}; return window.ARENA_ROUND_WAIT_LINE;`)();

test('#7565 what is said while the result or the money is on its way', () => {
  const owed = { state: 'owed', how: 'forfeit', msat: 90000n }, refund = { state: 'waiting', how: 'refund', msat: 90000n, expiration: 912345 };
  const forfeit = { state: 'waiting', how: 'forfeit', msat: 90000n }, none = { state: 'none' };
  const back = 'Your stake comes back at block 912345.', over = 'Round over. Waiting for the result.';
  const result = 'Result is in: no payout for you. Waiting for the nodes about your stake.';
  assert.equal(waitLine({ settled: true, payout: none, stake: owed }, true), 'Your 90 sat stake is on its way back.');
  assert.equal(waitLine({ settled: true, payout: none, stake: refund }, false), back);
  // the round over, every seat silent, the guardians still hold the lock: the stake may have been lost, so no block is promised
  assert.equal(waitLine({ settled: false, payout: { state: 'waiting' }, stake: refund }, true), over);
  assert.equal(waitLine({ settled: false, payout: none, stake: refund }, true), over);
  assert.equal(waitLine({ settled: false, payout: { state: 'waiting' }, stake: forfeit }, true), over);
  assert.equal(waitLine({ settled: false, payout: none, stake: { ...refund, orphan: true } }, true), over);
  assert.equal(waitLine({ settled: true, payout: none, stake: forfeit }, true), result);
  assert.equal(waitLine({ settled: true, payout: none, stake: { ...refund, orphan: true } }, true), result);
});

test('#7565 nothing is said while the round is played, of a fee lock, or when nothing is known', () => {
  const refund = { state: 'waiting', how: 'refund', msat: 90000n, expiration: 912345 }, forfeit = { state: 'waiting', how: 'forfeit', msat: 90000n };
  assert.equal(waitLine({ settled: false, payout: { state: 'none' }, stake: refund }, false), '');
  assert.equal(waitLine({ settled: false, payout: { state: 'waiting' }, stake: forfeit }, false), '');
  assert.equal(waitLine({ settled: true, payout: { state: 'none' }, stake: { state: 'owed', how: 'forfeit', fee: true, msat: 4000n } }, true), '');
  assert.equal(waitLine({ settled: true, payout: { state: 'none' }, stake: { ...forfeit, fee: true } }, true), '');
  assert.equal(waitLine({ settled: true, payout: { state: 'waiting' }, stake: forfeit }, true), '');
  assert.equal(waitLine({ settled: true, payout: { state: 'none' }, stake: { state: 'collected', msat: 90000n } }, true), '');
  assert.equal(waitLine(null, true), '');
});
