// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A PAID DAY ROUND AT THE PAGE (kanban #5125; ruling 14997 rules 1, 3, 4, 9; ruling 15371 points 1, 2, 4, 5): attempt 0 is the paid join,
// attempts 1.. free; the lock's one expiry height; the 51st player refused before payment; the pot's lines.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  isPaidDayRound, paidDayExpiryHeight, dayLockDelta, dayLockExpiryHolds, dayPotOf, paidDayJoinPlan, freeAttemptRound,
  dayPayoutShares, dayPayoutLine, dayPotLines, DAY_LOCK_LEFT_MIN,
} from '../src/day-paid.js';

const day = (stake) => ({ duty: [{ kind: 4, stakesSat: [stake] }] });
const START = Date.UTC(2026, 11, 20);
const NOW = START + 3600000;
const ME = 'ab'.repeat(32);
const boardOf = (node, { runs = [], pot = null } = {}) => ({ node: node.repeat(64).slice(0, 64), level: { levelHash: 'x' },
  day: { attempts: 5, runTicks: 3600, entryOpen: new Date(START + 600000).toISOString(), entryClose: new Date(START + 86400000 - 60000).toISOString() },
  runs, ...(pot ? { pot } : {}) });
const pot = (o = {}) => ({ stakeMsat: '100000', attempts: 5, minPlayers: 3, maxPlayers: 50, full: false, players: 4, potMsat: '392000', shares: [10000],
  refunded: false, why: null, decided: false, federation: 'cd'.repeat(32), expiryHeight: 200000, ranking: [], ...o });

test('#5125 a paid day round: a day game whose template stakes, a round of 43+ that stakes', () => {
  const round = { protocolVersion: 43, stakeMsat: 100000n };
  assert.equal(isPaidDayRound(round, day(100n)), true);
  assert.equal(isPaidDayRound({ ...round, protocolVersion: 42 }, day(100n)), false, 'below 43: free as before');
  assert.equal(isPaidDayRound(round, day(0n)), false, 'a free template');
  assert.equal(isPaidDayRound({ ...round, stakeMsat: 0n }, day(100n)), false);
  assert.equal(isPaidDayRound(round, { duty: [{ kind: 1, stakesSat: [100n] }] }), false, 'no day game');
});

test('#5125 the lock expiry height is census height + span, and the delta is what is left of it from the federation count', () => {
  const h = paidDayExpiryHeight({ censusHeight: 120000, stakeExpiryBlocks: 3024 });
  assert.equal(h, 123024);
  assert.throws(() => paidDayExpiryHeight({ censusHeight: 120000 }), /no census height or lock span/);
  assert.deepEqual(dayLockDelta({ expiryHeight: h, blockCount: 121000 }), { ok: true, delta: 2024 });
  const near = dayLockDelta({ expiryHeight: h, blockCount: h - DAY_LOCK_LEFT_MIN });
  assert.equal(near.ok, false); assert.match(near.why, /too close to the lock's end/);
  assert.equal(dayLockDelta({ expiryHeight: h, blockCount: h - DAY_LOCK_LEFT_MIN - 1 }).ok, true);
  assert.equal(dayLockDelta({ expiryHeight: h, blockCount: null }).ok, false, 'no count read: no lock');
});

test('#5125 a lock built at another expiry than the day height is never named in an entry', () => {
  assert.equal(dayLockExpiryHolds({ expiryHeight: 123024, expiration: 123024 }).ok, true);
  const off = dayLockExpiryHolds({ expiryHeight: 123024, expiration: 123025 });
  assert.equal(off.ok, false); assert.match(off.why, /seats would refuse it/);
});

test('#5125 attempt 0 is the paid join, a later attempt free', () => {
  const p0 = paidDayJoinPlan({ boards: [boardOf('1', { pot: pot() }), boardOf('2', { pot: pot() }), boardOf('3', { pot: pot() })], seats: 3, playerHex: ME, startMs: START, nowMs: NOW });
  assert.equal(p0.ok, true); assert.equal(p0.attempt, 0); assert.equal(p0.paid, true); assert.equal(p0.free, false);
  const run0 = { entryId: '01'.repeat(32), player: ME, attempt: 0, joinTick: 100, endTick: 200 };
  const b = (n) => boardOf(n, { runs: [run0], pot: pot() });
  const p1 = paidDayJoinPlan({ boards: [b('1'), b('2'), b('3')], seats: 3, playerHex: ME, startMs: START, nowMs: NOW });
  assert.equal(p1.ok, true); assert.equal(p1.attempt, 1); assert.equal(p1.paid, false); assert.equal(p1.free, true);
});

test('#5125 the 51st player is refused before anything is paid; a player of the day keeps his free attempts', () => {
  const full = pot({ players: 50, full: true });
  const r = paidDayJoinPlan({ boards: [boardOf('1', { pot: full }), boardOf('2', { pot: full }), boardOf('3', { pot: full })], seats: 3, playerHex: ME, startMs: START, nowMs: NOW });
  assert.equal(r.ok, false); assert.match(r.why, /today's round is full/); assert.match(r.why, /Nothing was paid/);
  const run0 = { entryId: '01'.repeat(32), player: ME, attempt: 0, joinTick: 100, endTick: 200 };
  const b = (n) => boardOf(n, { runs: [run0], pot: full });
  assert.equal(paidDayJoinPlan({ boards: [b('1'), b('2'), b('3')], seats: 3, playerHex: ME, startMs: START, nowMs: NOW }).ok, true);
});

test('#5125 one seat\'s pot does not move the page: the majority is read', () => {
  const lying = pot({ full: true, players: 50 });
  const got = dayPotOf([boardOf('1', { pot: lying }), boardOf('2', { pot: pot() }), boardOf('3', { pot: pot() })]);
  assert.equal(got.full, false); assert.equal(got.players, 4);
  assert.equal(dayPotOf([boardOf('1')]), null);
});

test('#5125 a free attempt keeps the round id and stakes nothing', () => {
  const rid = new Uint8Array(32).fill(7);
  const r = freeAttemptRound({ stakeMsat: 100000n, censusHeight: 1, orderStakeMsat: 5n }, rid);
  assert.equal(r.stakeMsat, 0n); assert.equal(r.id, rid); assert.equal(r.orderStakeMsat, undefined);
});

test('#5125 the payout table for the number of players (rule 3)', () => {
  assert.equal(dayPayoutShares(2), null);
  assert.deepEqual(dayPayoutShares(3), [10000]); assert.deepEqual(dayPayoutShares(4), [10000]);
  assert.deepEqual(dayPayoutShares(5), [6000, 2500, 1500]); assert.deepEqual(dayPayoutShares(19), [6000, 2500, 1500]);
  assert.deepEqual(dayPayoutShares(20), [4000, 2500, 1500, 1200, 800]);
  assert.match(dayPayoutLine(2), /every entry is refunded/);
  assert.equal(dayPayoutLine(4), 'The winner takes the pot');
  assert.equal(dayPayoutLine(12), 'Payouts: 1st 60 % · 2nd 25 % · 3rd 15 %');
  assert.equal(dayPayoutLine(25), 'Payouts: 1st 40 % · 2nd 25 % · 3rd 15 % · 4th 12 % · 5th 8 %');
});

test('#5125 the page says the terms, the pot, the player\'s place, bots marked, the federation (rule 9, points 2 and 5)', () => {
  const ranking = [{ place: 1, player: 'ef'.repeat(32), best: 900, payoutMsat: '235200', bot: true }, { place: 2, player: ME, best: 700, payoutMsat: '98000', bot: false }];
  const lines = dayPotLines({ pot: pot({ players: 12, potMsat: '1176000', ranking }), playerHex: ME });
  assert.equal(lines[0], '100 sat per day, 5 attempts, refunded if fewer than 3 players.');
  assert.equal(lines[1], 'Pot: 1176 sat · 12 players so far');
  assert.equal(lines[2], 'Payouts: 1st 60 % · 2nd 25 % · 3rd 15 %');
  assert.equal(lines[3], 'Your best: 700 · 2nd place · payout 98 sat');
  assert.match(lines[4], /^1st efefefef \(bot\) · 900 · 235\.2 sat$/);
  assert.match(lines[5], /^2nd abababab · 700/); assert.doesNotMatch(lines[5], /bot/);
  assert.equal(lines[6], 'Locks in federation ' + 'cd'.repeat(8));
  assert.deepEqual(dayPotLines({ pot: null }), ['100 sat per day, 5 attempts, refunded if fewer than 3 players.']);
  assert.match(dayPotLines({ pot: pot({ refunded: true, why: '2 player(s) paid in', players: 2, decided: true }) }).join('\n'), /Refunded: 2 player/);
});

test('#5125 the page decides the attempt before paying, locks at the day height and plays the same attempt', () => {
  const html = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
  assert.match(html, /const pays = ARENACLIENT\.roundPays\(named\.round\) && !dayFree;/);
  assert.match(html, /expiryHeight: window\.ARENA_DAY_PAID\.expiryHeight, manifest: named\.round\.dayManifest/);
  assert.match(html, /dayFree \? ARENACLIENT\.freeAttemptRound\(named\.round/);
  assert.match(html, /the day moved since this join/);
  const lock = readFileSync(new URL('../src/page-lock.js', import.meta.url), 'utf8');
  assert.match(lock, /dayLockDelta\(\{ expiryHeight, blockCount: count \}\)/);
  assert.match(lock, /dayLockExpiryHolds\(\{ expiryHeight, expiration: lock\.fields\.expiration \}\)/);
  assert.match(lock, /round\.dayManifest/);
});

// kanban #5125 rule 7 (ruling on #5221): a paid day round settled in batches - each batch a row named by its scope, its transaction in `home`,
// the round's one federation; the winner collects every batch's payout into that one federation's wallet, each noted by its batch
import { redeemPayoutsAcross } from '../src/page-lock.js';
import { playerFor } from '../src/join.js';
import { pageCurve } from '../src/page-curve.js';
import { refundKeyOf } from '../../arena-protocol/src/stake-lock.js';
import { DAY_PAID_MAX_PLAYERS } from '../src/day-paid.js';

test('#5125/#5221 the page: a batched day payout is collected batch by batch in the round\'s one federation; a reload asks nothing twice', async () => {
  assert.equal(DAY_PAID_MAX_PLAYERS, 500);
  const fill = (n) => new Uint8Array(32).fill(n);
  const rid = fill(0x5e), seed = fill(0x53), HOME = 'fe'.repeat(32);
  const round = { id: rid, protocolVersion: 43, federationId: fill(0xfe), stakeMsat: 100000n };
  const me = playerFor({ ...round, id: rid }, { seed, curve: pageCurve });
  const pk = Buffer.from(refundKeyOf(me.pubkey)).toString('hex');
  const scope = (i) => String(i).repeat(64).slice(0, 64);
  const listing = { state: 'ACCEPTED', federations: [0, 1, 2].map((i) => ({ federation: scope(i + 1), batch: i, home: HOME, state: 'ACCEPTED', txid: `${i}a`.repeat(32),
    moved: { payouts: [{ kind: 'qualifier', pk: '02' + '11'.repeat(32), msat: '1000' }, { kind: 'qualifier', pk, msat: String(100000 * (i + 1)) }] } })) };
  const fetcher = async () => ({ ok: true, status: 200, json: async () => listing });
  const asked = [];
  const clientFor = async (fid) => ({ refund: async (txid, outIdx, fields) => { asked.push([fid, txid.slice(0, 2), outIdx, JSON.parse(fields).amountMsat]); return JSON.stringify({ accepted: true }); } });
  const m = new Map(), storage = { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) };
  const got = await redeemPayoutsAcross({ round, roundId: rid, seed, curve: pageCurve, storage, nodes: ['http://a'], clientFor, fetcher });
  assert.equal(got.ok, true, got.why);
  assert.deepEqual(asked, [[HOME, '0a', 1, '100000'], [HOME, '1a', 1, '200000'], [HOME, '2a', 1, '300000']], 'every batch, in the home federation\'s wallet');
  assert.equal(got.collected.reduce((t, c) => t + c.amountMsat, 0n), 600000n);
  assert.equal(new Set(got.collected.map((c) => c.federation)).size, 3, 'noted per batch');
  asked.length = 0;
  const again = await redeemPayoutsAcross({ round, roundId: rid, seed, curve: pageCurve, storage, nodes: ['http://a'], clientFor, fetcher });
  assert.equal(again.ok, true); assert.equal(asked.length, 0);
});
