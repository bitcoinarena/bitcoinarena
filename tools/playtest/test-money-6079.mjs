// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6079 (#6075): a paid run is green only when the round is FINAL and every wallet holds what the round must pay. The amounts are those of live
// rounds of 2026-12-21/22 (stake 100 sat: 90 + 10 fee in a skill game, 99 + 1 in a market).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { overAt, moneyVerdict, settlementOf, agreed, readingsOf, skillMustPay, rpsPairWhy, upDownMustPay, walletSays, needsWallets, recheck, GREEN, RED, PENDING } from './money.mjs';

/** The rules before #6079: the text of the page alone. */
const oldRule = { updown: (t) => /Result signed by \d+ node|You won|You lost|You win|You lose/i.test(t), rps: (a, b) => /Result signed by \d+ node/i.test(a) && /Result signed by \d+ node/i.test(b) };
const R = 'ab'.repeat(32), R2 = 'cd'.repeat(32), E = '12'.repeat(32), E2 = '34'.repeat(32);
const skill = { netMsat: 90000, feeMsat: 10000 }, market = { netMsat: 99000, feeMsat: 1000 };
const settled = (stakesMsat, paidMsat) => ({ [R]: { accepted: true, seats: 14, stakesMsat, paidMsat } });
const P = (tag, afterSat, o = {}) => ({ tag, round: R, entry: tag === 'A' ? E : E2, final: true, finality: 'FINAL', locks: [skill], beforeSat: 3000, stakedSat: 2900, afterSat, ...o });

// ---- Up or Down: 165 shares of 1 sat each, A Up and B Down, both limits 60 cent
const ud = (a, b, o = {}) => ({ game: 'updown', attested: 'Down', sharesMsat: 165000, settlements: settled([99000, 99000], [165000, 33334]),
  players: [P('A', a, { side: 'Up', entry: null, finality: null, locks: [market] }), P('B', b, { side: 'Down', entry: null, finality: null, locks: [market] })], ...o });

test('Up or Down: what two matched orders must pay together is known without the price', () => {
  const m = upDownMustPay({ players: [market, market], sharesMsat: 165000 });
  assert.ok(Math.abs(m.totalMsat - 198334) < 1, String(m.totalMsat));
  assert.equal(m.winnerMinMsat, 165000);
});
test('Up or Down: the attested side has the shares\' value, the other what he did not spend - green (round of 05:47Z)', () => {
  const v = moneyVerdict(ud(2933, 3065)); assert.equal(v.state, GREEN, v.why);
  assert.deepEqual(v.players.map((p) => p.mustMsat), [33334, 165000]);
  const up = moneyVerdict(ud(3098, 2900, { attested: 'Up', settlements: settled([99000, 99000], [198334]) })); assert.equal(up.state, GREEN, up.why);   // round of 03:06Z
});
test('#6075: "You won: 33 sat payout" is the LOSING player\'s line: green before, red now when the winner was not paid', () => {
  assert.equal(oldRule.updown('Round d3edd30a: You won: 33 sat payout · +33 sat into your wallet'), true);
  const v = moneyVerdict(ud(2933, 2900, { overdue: true })); assert.equal(v.state, RED); assert.match(v.why, /B had 3000 sat before the stake, 2900 after it and 2900 now; the round must pay 165 sat/);
});
test('#6075 the page\'s words from v35 on end the wait, and none of them is a pass: the money decides', () => {
  const lines = ['Round d3edd30a: You won: 165 sat payout \u00b7 +165 sat into your wallet', 'Round d3edd30a: You lost this round: 33 sat of your 100 sat order were never spent and came back \u00b7 +33 sat into your wallet',
    'Round d3edd30a: Your order is settled: 100 sat of its 100 sat came back \u00b7 +100 sat into your wallet', 'Result signed by 7 nodes: void.'];
  for (const l of lines) assert.ok(overAt(`Arena ${l}`) >= 6, l);
  for (const l of ['', null, 'Placing your order \u2026', '\u2713 Order placed', 'Order settled \u00b7 round d3edd30a']) assert.equal(overAt(l), -1, String(l));
  assert.equal(moneyVerdict(ud(2933, 3065)).state, GREEN);
  assert.match(moneyVerdict(ud(3000, 3000, { settlements: settled([], []) })).why, /only 0 of the two orders was filled/);   // both read "Your order is settled"
});
test('Up or Down: the pool paid to the wrong side, or not whole, is red at once', () => {
  assert.equal(moneyVerdict(ud(3065, 2933)).state, RED);
  assert.match(moneyVerdict(ud(2933, 3032, { settlements: settled([99000, 99000], [132000, 33334]) })).why, /pays 165\.334 sat and the two orders must get 198\.333 sat together/);
  assert.match(moneyVerdict(ud(2999, 2999, { settlements: settled([99000, 99000], [99167, 99167]) })).why, /attested side Down must get at least 165 sat/);
  assert.match(moneyVerdict(ud(3000, 3000, { settlements: settled([], []) })).why, /only 0 of the two orders was filled/);
});
test('Up or Down: with other traders in the market only the winner\'s shares are fixed', () => {
  const s = settled([99000, 99000, 50000], [170000, 60000, 20000]);
  assert.equal(moneyVerdict(ud(2920, 3070, { settlements: s })).state, GREEN);
  assert.equal(moneyVerdict(ud(2920, 2900, { settlements: s, overdue: true })).state, RED);
});
test('Up or Down: no side attested as final, or no settlement yet: pending with round and entry', () => {
  const v = moneyVerdict(ud(2900, 2900, { attested: null })); assert.equal(v.state, PENDING); assert.match(v.why, /^PENDING-MONEY: .*\(A round abababab entry not known, B round abababab/);
  assert.equal(moneyVerdict(ud(2900, 2900, { settlements: { [R]: { accepted: false, why: '14x SUBMITTING' } } })).state, PENDING);
});

// ---- Rock Paper Scissors: A Rock, B Paper
const rps = (a, b, o = {}) => ({ game: 'rps', moves: { A: 'Rock', B: 'Paper' }, settlements: settled([90000], [90000]), players: [P('A', a, { outcome: 'FAILED' }), P('B', b, { outcome: 'DELIVERED' })], ...o });

test('Rock Paper Scissors: the winner has his stake and the loser\'s, the loser nothing - green', () => {
  const v = moneyVerdict(rps(2900, 3080)); assert.equal(v.state, GREEN, v.why);
  assert.deepEqual(v.players.map((p) => p.mustMsat), [0, 180000]);
});
test('Rock Paper Scissors: signed VOID for both was green before (22:29Z 2026-12-20 and later), it is red', () => {
  assert.equal(oldRule.rps('Result signed by 7 nodes: void.', 'Result signed by 7 nodes: void.'), true);
  const f = rps(3000, 3000); f.players.forEach((p) => { p.outcome = 'VOID'; });
  const v = moneyVerdict(f); assert.equal(v.state, RED); assert.match(v.why, /one player must win and one lose; signed: A VOID, B VOID/);
});
test('Rock Paper Scissors: signed and never paid was green before; pending now, red when overdue', () => {
  assert.equal(oldRule.rps('Result signed by 7 nodes: failed.', 'Result signed by 7 nodes: delivered.'), true);
  assert.equal(moneyVerdict(rps(2900, 2990)).state, PENDING);
  assert.equal(moneyVerdict(rps(2900, 2990, { overdue: true })).state, RED);
});
test('Rock Paper Scissors: Rock is not signed the winner over Paper', () => {
  assert.match(rpsPairWhy([{ tag: 'A', outcome: 'DELIVERED' }, { tag: 'B', outcome: 'FAILED' }], { A: 'Rock', B: 'Paper' }), /Rock \(A\) was signed the winner over Paper \(B\)/);
  assert.equal(rpsPairWhy([{ tag: 'A', outcome: 'FAILED' }, { tag: 'B', outcome: 'DELIVERED' }], { A: 'Rock', B: 'Paper' }), null);
});
test('Rock Paper Scissors: a first table that never filled gives that stake back whole', () => {
  const f = rps(2900, 3080); f.players[1].locks = [skill, skill]; f.players[1].stakedSat = 2800;
  assert.equal(moneyVerdict(f).state, GREEN);
  f.players[1].afterSat = 2980; f.overdue = true;
  const v = moneyVerdict(f); assert.equal(v.state, RED); assert.match(v.why, /280 sat \(100 sat of it an earlier stake of this run\)/);
});

// ---- Next Block
const nb = (after, o = {}, p = {}) => ({ game: 'nextblock', settlements: settled([], []), players: [P('A', after, { outcome: 'FAILED', ...p })], ...o });

test('Next Block: a lone player has his stake back less the fee, run delivered or missed', () => {
  assert.equal(moneyVerdict(nb(2990)).state, GREEN);
  assert.equal(moneyVerdict(nb(2990, {}, { outcome: 'DELIVERED' })).state, GREEN);
  assert.equal(moneyVerdict(nb(2900)).state, PENDING);
  assert.equal(moneyVerdict(nb(2900, { overdue: true })).state, RED);
});
test('Next Block: the winner has his stake and the losers\' stakes; a loser nothing', () => {
  const s = settled([90000, 90000], [180000]);
  assert.equal(moneyVerdict(nb(3170, { settlements: s }, { outcome: 'DELIVERED' })).state, GREEN);
  assert.equal(moneyVerdict(nb(2990, { settlements: s, overdue: true }, { outcome: 'DELIVERED' })).state, RED);
  assert.equal(moneyVerdict(nb(2900, { settlements: s })).state, GREEN);
  const two = settled([90000], [60000, 30000]);   // two winners split it: his is one of the two
  for (const got of [3050, 3020]) assert.equal(moneyVerdict(nb(got, { settlements: two }, { outcome: 'DELIVERED' })).state, GREEN);
  assert.equal(moneyVerdict(nb(3035, { settlements: two, overdue: true }, { outcome: 'DELIVERED' })).state, RED);
});
test('Next Block: stakes taken and nobody paid, or paid short, is red without a look at the wallet', () => {
  assert.match(skillMustPay({ outcome: 'FAILED', netMsat: 90000, settlement: { stakesMsat: [90000], paidMsat: [] } }).bad, /no player was paid/);
  assert.match(skillMustPay({ outcome: 'DELIVERED', netMsat: 90000, settlement: { stakesMsat: [90000], paidMsat: [80000] } }).bad, /winners were paid 80 sat/);
});
test('#7007 Next Block: arrived under the round\'s minimum beside a player who walked away: his own stake back is right, the walker\'s goes to no player', () => {
  const settlement = { stakesMsat: [90000], paidMsat: [] }, lost = { settlements: settled([90000], []), walkAway: true, minScore: 100000 };
  assert.equal(moneyVerdict(nb(2990, lost, { outcome: 'DELIVERED', score: '0' })).state, GREEN);
  assert.deepEqual(skillMustPay({ outcome: 'DELIVERED', score: '99999', minScore: 100000, netMsat: 90000, settlement, walkAway: true }), { okMsat: [90000] });
  assert.equal(moneyVerdict(nb(2990, lost, { outcome: 'DELIVERED', score: '100000' })).state, RED, 'a qualifier who is not paid stays red');
  assert.equal(moneyVerdict(nb(2990, { ...lost, walkAway: false }, { outcome: 'DELIVERED', score: '0' })).state, RED, 'a stake taken from nobody who walked stays red');
  assert.equal(moneyVerdict(nb(2990, lost, { outcome: 'DELIVERED' })).state, RED, 'a score not known is not read as under the minimum');
});
test('Next Block #6055: signed by enough nodes and VOID 25 minutes later: pending until the seats say FINAL, red on VOID', () => {
  for (const finality of [null, 'PROVISIONALLY_FINAL', 'SUSPENDED']) assert.equal(moneyVerdict(nb(2990, {}, { finality })).state, PENDING);
  assert.equal(moneyVerdict(nb(2990, {}, { final: false })).state, PENDING);
  const v = moneyVerdict(nb(3000, {}, { finality: 'VOID' })); assert.equal(v.state, RED); assert.match(v.why, /VOID, not FINAL/);
});

// ---- the wallet
test('#6052: 105 sat lost beside the stake is red, the cost of one move between federations is not', () => {
  assert.equal(moneyVerdict(nb(2885, { overdue: true })).state, RED);
  const v = moneyVerdict(nb(2985)); assert.equal(v.state, GREEN); assert.match(v.why, /5 sat less|4 sat less/);
});
test('more money than the round pays is not right either; no stake locked is no paid run', () => {
  assert.equal(moneyVerdict(nb(3080)).state, RED);
  assert.match(moneyVerdict(nb(3000, {}, { locks: [] })).why, /never locked a stake/);
  assert.equal(walletSays({ beforeSat: 3000, afterSat: 2933, locks: [market] }, 33334, 0), 'ok');
});
test('a wallet not read is never green', () => {
  assert.equal(moneyVerdict(nb(null)).state, PENDING);
  assert.equal(moneyVerdict(nb(2990, {}, { beforeSat: null })).state, PENDING);
});
test('the readings: the highest settled one before the stake, the last before the result, the last after it', () => {
  const s = (atMs, sats, coming = 0) => ({ atMs, sats, coming });
  const samples = [s(1, 0), s(2, 3000, 3000), s(3, 3000), s(4, 2895), s(6, 2995, 100), s(8, 2900), s(20, 2900), s(22, 2990, 90), s(25, 2990)];
  assert.deepEqual(readingsOf({ samples, locks: [{ atMs: 5 }], endMs: 21 }), { beforeSat: 3000, stakedSat: 2900, afterSat: 2990 });
  assert.deepEqual(readingsOf({ samples: samples.slice(0, 8), locks: [{ atMs: 5 }], endMs: 21 }), { beforeSat: 3000, stakedSat: 2900, afterSat: null });
});

// ---- the seats' word, and the later look
test('a settlement counts when 5 seats say the same one', () => {
  const a = (txid, paid) => ({ state: 'ACCEPTED', txid, moved: { claims: [{ kind: 'stake', msat: '90000' }, { kind: 'fee', msat: '10000' }], payouts: [{ kind: 'qualifier', msat: paid }, { kind: 'signer node', msat: '571' }] } });
  const five = settlementOf([...Array(5).fill(a('t', '90000')), a('t', '1'), null]); assert.deepEqual([five.accepted, five.stakesMsat, five.paidMsat], [true, [90000], [90000]]);
  const four = settlementOf([...Array(4).fill(a('t', '90000')), { state: 'SUBMITTING' }, null]); assert.equal(four.accepted, false); assert.match(four.why, /4x ACCEPTED, 1x SUBMITTING, 1x no answer/);
  assert.equal(agreed(['FINAL', 'FINAL', 'FINAL', 'FINAL', null]), null); assert.equal(agreed(Array(5).fill('FINAL')), 'FINAL');
});
test('the wallets are opened again only when they are all that is missing', () => {
  assert.equal(needsWallets(nb(2900)), true);
  assert.equal(needsWallets(nb(2900, { settlements: {} })), false);
  assert.equal(needsWallets(nb(2900, {}, { finality: null })), false);
  assert.equal(recheck({ id: 'x', looks: 1 }, moneyVerdict(nb(2900)), 5).item.looks, 2);
  assert.deepEqual([recheck({}, moneyVerdict(nb(2990)), 5).done, recheck({}, moneyVerdict(nb(2990)), 5).ok], [true, true]);
});
