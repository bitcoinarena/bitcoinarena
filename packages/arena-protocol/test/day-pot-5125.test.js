// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5125 (spec ruling 14997): the paid day round - 100 sat a player a day, the pot split by the day's ranking, min 3 players else void
// with every entry refunded, the lock outliving the day, batches of 50 - and its gate at protocol 43.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { manifestBodyId, encodeManifestBody } from '../src/manifest.js';
import { dutyFits } from '../src/manifest-info.js';
import { dayRoundOf, dayEntryFits, ticksGone } from '../src/day-round.js';
import { dayPotShares, dayPotTable, dayPotPlayers, dayExpiryBlocks, dayPotBatches, DAY_SETTLE_BATCH_MAX, PAID_DAY_VERSION } from '../src/day-pot.js';
import { PAID_DAY_VERSION as FROM_CONSTANTS, HELD_FIXES_VERSION, SUPPORTED_PROTOCOL_VERSIONS } from '../src/constants.js';
import { DELIVERED, FAILED, FORFEIT, ENTRY_VOID } from '../src/payout.js';
import { attestedLockSettlement } from '../src/lock-settlement.js';
import { stakeExpiryFits } from '../src/lock-expiry.js';
import { NETWORK_ID_REGTEST, NETWORK_ID_TESTNET4 } from '../src/genesis-ids.js';
import { toHex } from '../src/hash.js';
import { registerShippedNetworkManifests, forgetNetworkManifests } from '../src/network-manifest.js';
import { networkOf } from '../src/constants.js';
import { verifyEd25519 } from '../../arena-node/src/ed25519.js';
import { oprBody } from '../../../tools/manifest-v40.mjs';
import { dayContract, OPR_TEST_MANIFEST } from './day-round-3990.test.js';

const KEY = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.alloc(32, 0x3d)]), format: 'der', type: 'pkcs8' });
const PUB = new Uint8Array(createPublicKey(KEY).export({ type: 'spki', format: 'der' }).subarray(-32));
const b32 = (n) => new Uint8Array(32).fill(n);
const STAKE = 100000n, FEE = 10000n, NET = STAKE - FEE;

/** The paid OPR manifest: the day shape's stakes [100], requiring protocol 43. */
function paidManifest() {
  const body = oprBody(PUB);
  const duty = body.duty.map((s) => (s.kind === 4 ? { ...s, stakesSat: [100n] } : s));
  const b = { ...body, duty, requiredProtocolVersion: PAID_DAY_VERSION };
  encodeManifestBody(b);
  return { ...b, signature: new Uint8Array(sign(null, Buffer.from(manifestBodyId(b)), KEY)) };
}
const key = (i) => { const k = new Uint8Array(32); k[0] = 0x02; k[30] = (i >> 8) & 0xff; k[31] = i & 0xff; return k; };
const eid = (i, a = 0) => { const k = new Uint8Array(32); k[0] = a; k[30] = (i >> 8) & 0xff; k[31] = i & 0xff; return toHex(k); };
/** `n` players, each with a paid attempt 0 and `score(i)` as its best; a second free attempt scoring lower. */
function players(n, score = (i) => 1000 - i) {
  const out = [];
  for (let i = 0; i < n; i++) {
    out.push({ entryId: eid(i, 0), pubkey: key(i), attempt: 0, stakeMsat: STAKE, feeMsat: FEE, donationMsat: 0n, outcome: FAILED, score: score(i) - 5 });
    out.push({ entryId: eid(i, 1), pubkey: key(i), attempt: 1, stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n, outcome: DELIVERED, score: score(i) });
  }
  return out;
}
const sum = (rows) => rows.reduce((s, r) => s + r.payoutMsat, 0n);

test('#5125 the version: PAID_DAY_VERSION is 43 (owner 2026-12-16: not in 42\'s activation), above HELD_FIXES_VERSION, and a version the network speaks', () => {
  assert.equal(PAID_DAY_VERSION, 43);
  assert.equal(FROM_CONSTANTS, 43);
  assert.ok(PAID_DAY_VERSION > HELD_FIXES_VERSION);
  assert.ok(SUPPORTED_PROTOCOL_VERSIONS.includes(43));
});

test('#5125 the template: stakes [100] only on a manifest requiring 43; a 40 manifest stays free', () => {
  const m = paidManifest();
  assert.equal(dutyFits(m.duty, m).ok, true, dutyFits(m.duty, m).why);
  const old = { ...m, requiredProtocolVersion: 40 };
  assert.match(dutyFits(old.duty, old).why, /free: stakes \[0\].*protocol 43/);
  const ten = { ...m, duty: m.duty.map((s) => (s.kind === 4 ? { ...s, stakesSat: [10n] } : s)) };
  assert.match(dutyFits(ten.duty, ten).why, /stakes \[0\] or \[100\]/);
});

test('#5125 the round: a paid day round is protocol 43 and stakes the template\'s 100 sat; the free template stays free', () => {
  const m = paidManifest();
  const ok = dayRoundOf(dayContract({ manifest: m, protocolVersion: 43, stakeMsat: STAKE }), m);
  assert.equal(ok.ok, true, ok.why);
  assert.equal(ok.day.paid, true);
  assert.equal(ok.day.stakeMsat, STAKE);
  assert.match(dayRoundOf(dayContract({ manifest: m, protocolVersion: 42, stakeMsat: STAKE }), m).why, /protocol 43 or later/);
  assert.match(dayRoundOf(dayContract({ manifest: m, protocolVersion: 43, stakeMsat: 10000n }), m).why, /stakes its template's 100000 msat/);
  assert.match(dayRoundOf(dayContract({ manifest: m, protocolVersion: 43, stakeMsat: 0n }), m).why, /stakes its template's/);
  // the free manifest: unchanged at 43 too
  assert.equal(dayRoundOf(dayContract({ protocolVersion: 43 }), OPR_TEST_MANIFEST).day.paid, false);
  assert.match(dayRoundOf(dayContract({ protocolVersion: 43, stakeMsat: STAKE }), OPR_TEST_MANIFEST).why, /free/);
});

test('#5125 the door: attempt 0 stakes 100 sat, later attempts nothing and only after attempt 0; a second paid entry of the key refused', () => {
  const m = paidManifest();
  const day = dayRoundOf(dayContract({ manifest: m, protocolVersion: 43, stakeMsat: STAKE }), m).day;
  const now = day.entryOpenMs + 1000n, j0 = ticksGone(day.startMs, now), j1 = ticksGone(day.startMs, now + 3600000n);
  const e = (over) => ({ attempt: 0, joinTick: j0, stakeMsat: STAKE, feeMsat: FEE, donationMsat: 0n, ...over });
  assert.equal(dayEntryFits({ day, entry: e(), nowMs: now }).ok, true);
  assert.match(dayEntryFits({ day, entry: e({ stakeMsat: 0n, feeMsat: 0n }), nowMs: now }).why, /attempt 0 .* stakes 100000/);
  assert.match(dayEntryFits({ day, entry: e({ attempt: 1, stakeMsat: 0n, feeMsat: 0n }), nowMs: now }).why, /holds his paid attempt 0/);
  assert.equal(dayEntryFits({ day, entry: e({ attempt: 1, stakeMsat: 0n, feeMsat: 0n }), nowMs: now, accepted: true }).ok, true, 'a relayed later attempt may come first');
  const held = [{ attempt: 0, joinTick: 0 }];
  assert.equal(dayEntryFits({ day, entry: e({ attempt: 1, stakeMsat: 0n, feeMsat: 0n, joinTick: j1 }), held, nowMs: now + 3600000n }).ok, true);
  assert.match(dayEntryFits({ day, entry: e({ attempt: 1, joinTick: j1 }), held, nowMs: now + 3600000n }).why, /stakes nothing/);
  assert.match(dayEntryFits({ day, entry: e({ joinTick: j1 }), held, nowMs: now + 3600000n }).why, /already holds attempt 0/, 'one paid entry per key per day');
});

test('#5125 2 players: the day is void and both are refunded by the committee at once (nothing claimed, fees too)', () => {
  const t = dayPotTable({ entries: players(2) });
  assert.equal(t.refunded, true);
  assert.match(t.why, /needs 3/);
  assert.equal(t.rows.length, 2);
  for (const r of t.rows) assert.equal(r.payoutMsat, r.netMsat);
  const plan = attestedLockSettlement({ roundId: b32(9), table: t, entries: players(2).filter((e) => e.attempt === 0), locks: new Map(), fees: { ppm: 0n, baseMsat: 0n } });
  assert.equal(plan.ok, true);
  assert.equal(plan.refunded, true, 'the settlement claims nothing: every stake and fee comes back at once');
});

test('#5125 4 players: the winner takes the pot (the net stakes, the fee already out)', () => {
  const t = dayPotTable({ entries: players(4) });
  assert.equal(t.refunded, false);
  assert.equal(t.potMsat, 4n * NET);
  assert.deepEqual(t.shares, [10000]);
  assert.equal(t.ranking[0].payoutMsat, 4n * NET);
  assert.equal(toHex(t.ranking[0].pubkey), toHex(key(0)), 'the best score wins, here from the free attempt 1');
  assert.equal(sum(t.rows), 4n * NET);
  const win = t.rows.find((r) => r.won);
  assert.equal(win.payoutMsat, 4n * NET);
  assert.equal(t.rows.filter((r) => !r.won && r.payoutMsat === 0n).length, 3);
});

test('#5125 12 players: 60 / 25 / 15 %', () => {
  const t = dayPotTable({ entries: players(12) });
  const pot = 12n * NET;
  assert.deepEqual(t.shares, [6000, 2500, 1500]);
  assert.deepEqual(t.ranking.slice(0, 3).map((r) => r.payoutMsat), [pot * 60n / 100n, pot * 25n / 100n, pot * 15n / 100n]);
  assert.equal(sum(t.rows), pot);
  // third place gets less than its own lock: it is claimed and paid its share back (won false, payout > 0)
  const third = t.rows.find((r) => toHex(r.pubkey) === toHex(key(2)));
  assert.equal(third.won, true, `${third.payoutMsat} > ${third.netMsat}`);
});

test('#5125 5 players: third place is paid less than its stake - its lock is claimed and its part paid back', () => {
  const t = dayPotTable({ entries: players(5) });
  const third = t.rows.find((r) => toHex(r.pubkey) === toHex(key(2)));
  assert.equal(third.payoutMsat, 5n * NET * 15n / 100n);
  assert.ok(third.payoutMsat < third.netMsat);
  assert.equal(third.won, false);
  const locks = new Map(players(5).filter((e) => e.attempt === 0).map((e, i) => [toHex(e.pubkey), { outpoint: { txid: b32(0x40 + i), outIdx: 0n }, amountMsat: NET, refundPk: e.pubkey }]));
  const plan = attestedLockSettlement({ roundId: b32(9), table: t, entries: players(5).filter((e) => e.attempt === 0), locks, fees: { ppm: 0n, baseMsat: 0n } });
  assert.equal(plan.ok, true, plan.why);
  assert.equal(plan.claims.length, 3, 'the locks of places 3, 4, 5 are claimed; 1 and 2 keep theirs');
  const paid = plan.payouts.reduce((s, p) => s + p.msat, 0n);
  assert.equal(paid, 3n * NET, 'the claimed locks are paid out whole: the winners\' excess and third place\'s part');
});

test('#5125 25 players: top 5 - 40 / 25 / 15 / 12 / 8 %', () => {
  const t = dayPotTable({ entries: players(25) });
  const pot = 25n * NET;
  assert.deepEqual(t.shares, [4000, 2500, 1500, 1200, 800]);
  assert.deepEqual(t.ranking.slice(0, 5).map((r) => r.payoutMsat), [40n, 25n, 15n, 12n, 8n].map((p) => pot * p / 100n));
  assert.equal(t.ranking.slice(5).every((r) => r.payoutMsat === 0n), true);
  assert.equal(sum(t.rows), pot);
});

test('#5125 a tie for 2nd shares 25 + 15 % equally; the odd msat to the first by key order', () => {
  const t = dayPotTable({ entries: players(7, (i) => (i === 0 ? 1000 : i === 1 || i === 2 ? 900 : 500 - i)) });
  const pot = 7n * NET;
  const second = t.ranking.filter((r) => r.place === 2);
  assert.equal(second.length, 2);
  const group = pot * 40n / 100n;
  const each = group / 2n;
  assert.equal(second[0].payoutMsat, each + (group - each * 2n));
  assert.equal(second[1].payoutMsat, each);
  assert.ok(toHex(second[0].pubkey) < toHex(second[1].pubkey), 'key order inside the tie');
  assert.equal(t.ranking.find((r) => r.place === 4).payoutMsat, 0n, 'the tie covers places 2 and 3; nothing for 4th');
  assert.equal(sum(t.rows), pot);
});

test('#5125 the same table whatever order the entries come in (every seat builds the same)', () => {
  const es = players(13, (i) => (i % 3) * 100);
  const a = dayPotTable({ entries: es }), b = dayPotTable({ entries: [...es].reverse() });
  assert.deepEqual(a.rows.map((r) => [r.entryId, r.payoutMsat]).sort(), b.rows.map((r) => [r.entryId, r.payoutMsat]).sort());
});

test('#5125 who is a player: one paid entry per key (a second staked one refunded whole); a gone stake left out; no scored run - void', () => {
  const es = players(3);
  const dup = { ...es[0], entryId: eid(0, 7), attempt: 2 };
  const { players: ps, extra } = dayPotPlayers([...es, dup]);
  assert.equal(ps.length, 3);
  assert.equal(extra.length, 1);
  const t = dayPotTable({ entries: [...es, dup] });
  const r = t.rows.find((x) => x.entryId === eid(0, 7));
  assert.equal(r.payoutMsat, r.netMsat, 'the second staked entry is refunded whole');
  const gone = es.map((e) => (e.entryId === eid(2, 0) ? { ...e, outcome: ENTRY_VOID } : e));
  assert.equal(dayPotTable({ entries: gone }).refunded, true, 'a gone stake leaves 2 players: void');
  const walked = es.map((e) => ({ ...e, outcome: FORFEIT }));
  assert.match(dayPotTable({ entries: walked }).why, /no player has a scored run/);
});

test('#5125 the lock: the round names 2 x a day\'s blocks at the signed network manifest\'s fastest + 144; another span is refused by name, before any lock', () => {
  forgetNetworkManifests();
  assert.equal(dayExpiryBlocks(NETWORK_ID_REGTEST), null, 'no network manifest held: no paid day round');
  registerShippedNetworkManifests({ verify: verifyEd25519, networkOf });
  assert.equal(dayExpiryBlocks(NETWORK_ID_REGTEST), 2 * 8640 + 144);
  assert.equal(dayExpiryBlocks(NETWORK_ID_TESTNET4), 2 * 1440 + 144);
  assert.equal(dayExpiryBlocks(b32(0x33)), null, 'a network with no signed manifest (mainnet until it is signed 2 of 3) has none');
  const m = paidManifest();
  const c = dayContract({ manifest: m, protocolVersion: 43, stakeMsat: STAKE, stakeExpiryBlocks: dayExpiryBlocks(NETWORK_ID_REGTEST) });
  assert.equal(stakeExpiryFits(c, { manifest: m }).ok, true);
  assert.match(stakeExpiryFits({ ...c, stakeExpiryBlocks: 144 }, { manifest: m }).why, /paid day round names stake_expiry_blocks 144/);
  // a free day round keeps the ruled 144
  assert.equal(stakeExpiryFits(dayContract({ protocolVersion: 43 }), { manifest: OPR_TEST_MANIFEST }).ok, true);
});

test('#5125 120 entries settle in 3 batches of at most 50, ordered by lock id, the same at every seat', () => {
  const claims = Array.from({ length: 120 }, (_, i) => ({ outpoint: { txid: b32((i * 37) % 251), outIdx: BigInt(i) }, amountMsat: NET }));
  const a = dayPotBatches(claims), b = dayPotBatches([...claims].reverse());
  assert.deepEqual(a.map((x) => x.length), [50, 50, 20]);
  assert.equal(DAY_SETTLE_BATCH_MAX, 50);
  const ids = (bs) => bs.map((x) => x.map((c) => `${toHex(c.outpoint.txid)}:${c.outpoint.outIdx}`));
  assert.deepEqual(ids(a), ids(b));
});

test('#5125 the splits by players: 3-4 winner, 5-19 top 3, 20+ top 5, under 3 void', () => {
  assert.equal(dayPotShares(2), null);
  assert.deepEqual(dayPotShares(3), [10000]);
  assert.deepEqual(dayPotShares(4), [10000]);
  assert.deepEqual(dayPotShares(5), [6000, 2500, 1500]);
  assert.deepEqual(dayPotShares(19), [6000, 2500, 1500]);
  assert.deepEqual(dayPotShares(20), [4000, 2500, 1500, 1200, 800]);
});
