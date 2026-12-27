// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3805 (feedback #586): a 100 sat Tick Tock entry came back as "No payout this round: your 94 sat stake came back · +94 sat",
// and the stake dialog (Unity's lobby rows, "PAID · 100 sats") had said nothing of the other 6 sat. A protocol-11 game entry is a 90 sat
// stake lock, a 4 sat node-fee lock and 6 sat to the developers and the reserves paid as outputs of the lock's own transaction; a refund
// returns the two locks, never those outputs. The page now says the split before PLAY (a line Unity draws under the rows) and names
// what did not come back in the refund line. Runs the page's own text (src/arena-ui/index.html) over the client's real fee code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pageFunction } from './page-script.js';
import { entryBreakdown } from '../src/page-lock.js';
import { roundGiftsInFee, roundPaysReserves } from '../src/join.js';
import { reservesDonationForRound } from '../src/reserves-page.js';
import { marketForRound } from '../src/market.js';
import { RESERVES_VERSION, GIFTS_IN_FEE_LOCK_VERSION } from '../../arena-protocol/src/constants.js';

const PAGE = new URL('../../../src/arena-ui/index.html', import.meta.url);
const HTML = readFileSync(PAGE, 'utf8');
const A = HTML.indexOf('window.ARENA_ENTRY_COST = '), B = HTML.indexOf('window.ARENA_ROUND_RESULT = ', A);
const ARENACLIENT = { entryBreakdown, roundGiftsInFee, roundPaysReserves, reservesDonationForRound, marketForRound };
const page = () => {
  assert.ok(A > 0 && B > A, 'the page names what a paid entry takes (window.ARENA_ENTRY_COST), before its round result line');
  const window = { ARENACLIENT };
  pageFunction(PAGE, ['window'], [`const sats = (msat) => { try { return (BigInt(msat || 0) / 1000n).toLocaleString('en-US') + ' sat'; } catch { return '? sat'; } };
      const big = (v) => { try { return BigInt(v || 0); } catch { return 0n; } };`, HTML.slice(A, B)], 'return window;')(window);
  return window;
};
const tickTock = (stakeSats, protocolVersion = RESERVES_VERSION) => ({ stakeMsat: BigInt(stakeSats) * 1000n, protocolVersion, gameId: 'not-a-market' });

test('#3805 the stake dialog line splits every paid stake into stake, node fee and the developers\' and reserves\' part', () => {
  const w = page();
  const c = w.ARENA_ENTRY_COST(tickTock(100), 0n);
  console.log('#3805 MEASURED a 100 sat protocol-11 entry:', JSON.stringify(c, (k, v) => (typeof v === 'bigint' ? String(v) : v)));
  assert.deepEqual([c.entryMsat, c.lockMsat, c.feeMsat, c.donationMsat], [100000n, 90000n, 4000n, 6000n], 'the join\'s own split (entryBreakdown)');
  const line = w.ARENA_STAKE_COST_LINE([tickTock(1000), tickTock(100), tickTock(500), tickTock(100)], () => 0n);
  console.log('#3805 the line under the lobby rows:', JSON.stringify(line));
  assert.equal(line, 'Paid entry: 100 sat = 90 sat stake + 4 sat node fee + 6 sat to the developers and the reserves; '
    + '500 sat = 450 sat stake + 20 sat node fee + 30 sat to the developers and the reserves; '
    + '1,000 sat = 900 sat stake + 40 sat node fee + 60 sat to the developers and the reserves'
    + ' · a refund returns the stake and the node fee; the developers’ and reserves’ part is paid when the stake is locked and does not come back');
});

test('#3805 a protocol-27 entry (all of it in the fee lock) and a chosen donation are said as they are taken', () => {
  const w = page();
  const p27 = w.ARENA_STAKE_COST_LINE([tickTock(100, GIFTS_IN_FEE_LOCK_VERSION)], () => 5000n);
  assert.equal(p27, 'Paid entry: 100 sat = 90 sat stake + 10 sat fee (nodes, developers, reserves) · a refund returns all of it');
  const older = w.ARENA_STAKE_COST_LINE([tickTock(100, 1)], () => 2000n);
  assert.match(older, /^Paid entry: 100 sat = \d+ sat stake \+ \d+ sat node fee \+ 2 sat donation · a refund returns the stake and the node fee; the donation is paid/);
  assert.equal(w.ARENA_STAKE_COST_LINE([], () => 0n), '', 'no paid round, no line');
});

test('#3805 the cost line is kept among the three lines Unity draws, after at most two of the collect\'s own', () => {
  const w = page();
  const view = { mode: 'lobby', collect: [{ kind: 'failed', text: 'a' }, { kind: 'other', text: 'b' }, { kind: 'uncollectable', text: 'c' }] };
  assert.deepEqual(w.ARENA_WITH_STAKE_COST(view, 'cost').collect.map((c) => c.text), ['a', 'b', 'cost', 'c']);
  assert.deepEqual(w.ARENA_WITH_STAKE_COST({ collect: [] }, 'cost').collect, [{ text: 'cost', kind: 'cost' }]);
  assert.equal(w.ARENA_WITH_STAKE_COST(view, ''), view);
  // and the lobby Unity reads is made with it, as the round result is made with the record's own locks
  assert.match(HTML, /const plainView = window\.ARENA_LOBBY_VIEW;\s+window\.ARENA_LOBBY_VIEW = \(\) => \{\s+const view = plainView\(\);[\s\S]{0,900}window\.ARENA_WITH_STAKE_COST\(view, line\)/);
  assert.match(HTML, /taken = window\.ARENA_ENTRY_TAKEN\(rec\)[\s\S]{0,400}window\.ARENA_ROUND_RESULT_LINE\(look, creditedMsat, taken, order\)/);
});

// the record #586's entry left: a 90 sat stake lock, its 4 sat fee lock, and two donation outputs (developers 4 sat, reserves 2 sat)
const rec586 = { round: tickTock(100), stakeLock: { fields: { amountMsat: 90000n }, feeLock: { fields: { amountMsat: 4000n } },
  donations: [{ amountMsat: 4000n }, { amountMsat: 2000n }] } };

test('#3805 the refund line names the stake and the fee that came back, and the part that does not', () => {
  const w = page();
  const taken = w.ARENA_ENTRY_TAKEN(rec586);
  assert.deepEqual([taken.entryMsat, taken.lockMsat, taken.feeMsat, taken.donationMsat, taken.reserves], [100000n, 90000n, 4000n, 6000n, true]);
  const got = w.ARENA_ROUND_RESULT_LINE({ stakeMsat: '94000', stake: {} }, 94000n, taken);
  console.log('#3805 MEASURED the refund line of #586\'s entry:', JSON.stringify(got));
  assert.equal(got, 'No payout this round: your 90 sat stake and 4 sat node fee came back · +94 sat into your wallet'
    + ' · of your 100 sat entry, 6 sat to the developers and the reserves was paid when the stake was locked and does not come back');
  assert.ok(!/94 sat stake came back/.test(got), 'the stake lock and the fee lock are not said as one "stake"');
  // the stake alone back, its fee lock still out: said so
  assert.equal(w.ARENA_ROUND_RESULT_LINE({ stakeMsat: '90000', stake: { refused: true } }, 90000n, taken),
    'Your entry was not taken: your 90 sat stake came back · +90 sat into your wallet · your 4 sat node fee lock is collected on its own'
    + ' · of your 100 sat entry, 6 sat to the developers and the reserves was paid when the stake was locked and does not come back');
  // the stake by forfeit, the fee lock by refund in the same collect: not "in full" while 6 sat stayed out
  assert.equal(w.ARENA_ROUND_RESULT_LINE({ stakeMsat: '90000', stake: {} }, 94000n, taken),
    'No payout this round: your 90 sat stake and 4 sat node fee came back · +94 sat into your wallet'
    + ' · of your 100 sat entry, 6 sat to the developers and the reserves was paid when the stake was locked and does not come back');
});

test('#3805 nothing changes where nothing else was taken (#3667, #2913) or the record keeps no lock', () => {
  const w = page();
  const whole = w.ARENA_ENTRY_TAKEN({ round: tickTock(100, GIFTS_IN_FEE_LOCK_VERSION), stakeLock: { fields: { amountMsat: 99000n }, feeLock: { fields: { amountMsat: 1000n } }, donations: [] } });
  assert.equal(w.ARENA_ROUND_RESULT_LINE({ stakeMsat: '99000', stake: { state: 'refunded' } }, 100000n, whole),
    'No payout this round: your 100 sat order came back in full · +100 sat into your wallet');
  assert.equal(w.ARENA_ROUND_RESULT_LINE({ stakeMsat: '4000', stake: { fee: true, state: 'lost' } }, 4000n, w.ARENA_ENTRY_TAKEN(rec586)),
    'Your 4 sat fee lock came back · +4 sat into your wallet');
  assert.equal(w.ARENA_ROUND_RESULT_LINE({ payoutMsat: '180000', stakeMsat: '0', stake: {} }, 180000n, w.ARENA_ENTRY_TAKEN(rec586)),
    'You won: 180 sat payout · +180 sat into your wallet');
  assert.equal(w.ARENA_ENTRY_TAKEN({ round: tickTock(100) }), null);
  assert.equal(w.ARENA_ROUND_RESULT_LINE({ stakeMsat: '90000', stake: {} }, 90000n, null), 'No payout this round: your 90 sat stake came back · +90 sat into your wallet');
});
