// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5125: the spec's ruling on #5202 (2026-12-16) - the tests it names: expiry height identical at page and seats; a lock with another
// expiry refused; the 51st entry refused before payment; a payout list with a wrong order or split caught by the check; a bot entry counted on
// testnet and marked on the board (no bot on mainnet). The FINAL-score reading of point 3 is the seat's (arena-node day-pot-seat-5125 test).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { encodeSignedNetworkManifest, decodeSignedNetworkManifest, networkManifestId, networkManifestStands, registerNetworkManifest,
  registerShippedNetworkManifests, forgetNetworkManifests, manifestFastestBlockMs, RELEASE_KEY_SET } from '../src/network-manifest.js';
import { SIGNED_NETWORK_MANIFESTS } from '../src/network-manifests.js';
import { dayExpiryBlocks, dayLockExpiryHeight, stakeExpiryFits, DAY_LOCK_MIN_LEFT } from '../src/lock-expiry.js';
import { lockFieldsMatchEntry, lockMatchesEntry, refundKeyOf } from '../src/stake-lock.js';
import { arenaLockMatchesEntry } from '../src/arena-lock.js';
import { dayPotTable, dayDoorFits, DAY_POT_MAX_PLAYERS, DAY_POT_FULL_WHY } from '../src/day-pot.js';
import { dayAckRows, dayTableDiffers, dayRowsAgainstFinals } from '../src/day-pot-check.js';
import { attestedLockSettlement } from '../src/lock-settlement.js';
import { NETWORK_ID_REGTEST, NETWORK_ID_TESTNET4 } from '../src/genesis-ids.js';
import { networkOf } from '../src/constants.js';
import { DELIVERED, FAILED } from '../src/payout.js';
import { toHex, fromHex } from '../src/hash.js';
import { PINNED_KEYSET } from '../../arena-installer/src/release-verify.js';
import { verifyEd25519 } from '../../arena-node/src/ed25519.js';
import { dayContract } from './day-round-3990.test.js';
import { oprBody } from '../../../tools/manifest-v40.mjs';
import { manifestBodyId } from '../src/manifest.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const STAKE = 100000n, FEE = 10000n, NET = STAKE - FEE;
const devKey = (n) => createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.alloc(32, n)]), format: 'der', type: 'pkcs8' });
const pubOf = (k) => new Uint8Array(createPublicKey(k).export({ type: 'spki', format: 'der' }).subarray(-32));

/** The paid OPR manifest (stakes [100], protocol 43), signed by a test developer key. */
function paidManifest() {
  const k = devKey(0x3d), body = oprBody(pubOf(k));
  const b = { ...body, duty: body.duty.map((s) => (s.kind === 4 ? { ...s, stakesSat: [100n] } : s)), requiredProtocolVersion: 43 };
  return { ...b, signature: new Uint8Array(sign(null, Buffer.from(manifestBodyId(b)), k)) };
}

test('#5125/#5202 the network manifest: the shipped testnet4 and regtest manifests stand with release key 2 alone; the key set is the installer\'s', () => {
  assert.deepEqual(RELEASE_KEY_SET.keys.map(toHex), [...PINNED_KEYSET.keys].sort(), 'the same pinned keys, ascending');
  assert.equal(RELEASE_KEY_SET.threshold, PINNED_KEYSET.threshold);
  forgetNetworkManifests();
  const got = registerShippedNetworkManifests({ verify: verifyEd25519, networkOf });
  assert.deepEqual(got.map((g) => [g.network, g.ok]).sort(), [['regtest', true], ['testnet4', true]]);
  assert.equal(manifestFastestBlockMs(NETWORK_ID_TESTNET4), 60000n, 'testnet4: 1 min (its 20-minute rule bursts)');
  assert.equal(manifestFastestBlockMs(NETWORK_ID_REGTEST), 10000n);
  const m = decodeSignedNetworkManifest(fromHex(SIGNED_NETWORK_MANIFESTS.testnet4));
  assert.equal(m.signatures.length, 1);
  assert.equal(toHex(RELEASE_KEY_SET.keys[m.signatures[0].index]), '7ef3d6e6471b36e771da1e6e29432907ef22e35e422e8bf2893d55cec5c4c78e', 'signed by release key 2, never key 1');
});

test('#5125/#5202 the network manifest: a changed value, a foreign key or one key on mainnet does not stand - and nothing is held from it', () => {
  forgetNetworkManifests();
  const m = decodeSignedNetworkManifest(fromHex(SIGNED_NETWORK_MANIFESTS.testnet4));
  const faster = { ...m, fastestBlockIntervalS: 1 };
  assert.match(networkManifestStands(faster, { keySet: RELEASE_KEY_SET, network: 'testnet4', verify: verifyEd25519 }).why, /does not verify/);
  assert.equal(registerNetworkManifest(encodeSignedNetworkManifest(faster), { keySet: RELEASE_KEY_SET, network: 'testnet4', verify: verifyEd25519 }).ok, false);
  assert.equal(manifestFastestBlockMs(NETWORK_ID_TESTNET4), null);
  // a key outside the set: its index names no key of the set, or its signature does not verify under the set's key
  const k = devKey(0x55), own = { networkId: b32(0x77), fastestBlockIntervalS: 300 };
  const sig = new Uint8Array(sign(null, Buffer.from(networkManifestId(own)), k));
  assert.equal(networkManifestStands({ ...own, signatures: [{ index: 0, signature: sig }] }, { keySet: RELEASE_KEY_SET, network: 'mainnet', verify: verifyEd25519 }).ok, false);
  // mainnet needs the set's threshold: one valid key of a set is not enough there (a set of our own test keys)
  const keys = [devKey(1), devKey(2), devKey(3)];
  const set = { threshold: 2, keys: keys.map(pubOf).sort((a, b) => (toHex(a) < toHex(b) ? -1 : 1)) };
  const idx = (kk) => set.keys.findIndex((p) => toHex(p) === toHex(pubOf(kk)));
  const signed = (ks) => ({ ...own, signatures: ks.map((kk) => ({ index: idx(kk), signature: new Uint8Array(sign(null, Buffer.from(networkManifestId(own)), kk)) })).sort((a, b) => a.index - b.index) });
  assert.match(networkManifestStands(signed([keys[0]]), { keySet: set, network: 'mainnet', verify: verifyEd25519 }).why, /1 release key\(s\) signed .* 2 needed/);
  assert.equal(networkManifestStands(signed([keys[0], keys[1]]), { keySet: set, network: 'mainnet', verify: verifyEd25519 }).ok, true);
  assert.equal(networkManifestStands(signed([keys[2]]), { keySet: set, network: 'testnet4', verify: verifyEd25519 }).ok, true, 'a test network: one key of the set (kanban #5124)');
  assert.throws(() => decodeSignedNetworkManifest(Uint8Array.from([...encodeSignedNetworkManifest(signed([keys[0]])), 0])), /trailing|bytes/);
});

test('#5125/#5202 point 1: one absolute expiry height per round - census height + 2 x (a day / fastest) + 144, the same at page and seats', () => {
  forgetNetworkManifests();
  registerShippedNetworkManifests({ verify: verifyEd25519, networkOf });
  const m = paidManifest();
  const span = dayExpiryBlocks(NETWORK_ID_TESTNET4);
  assert.equal(span, 2 * 1440 + 144);
  const c = dayContract({ manifest: m, protocolVersion: 43, stakeMsat: STAKE, networkId: NETWORK_ID_TESTNET4, censusHeight: 123000, stakeExpiryBlocks: span });
  const fits = stakeExpiryFits(c, { manifest: m });
  assert.equal(fits.ok, true, fits.why);
  assert.equal(fits.expiryHeight, 123000 + 3024);
  assert.equal(dayLockExpiryHeight(c), 126024, 'read off the signed contract alone: page and seats compute the same number');
  // the page's custody check and the seat's door both run stakeExpiryFits on the same bytes
  assert.match(stakeExpiryFits({ ...c, stakeExpiryBlocks: span + 1 }, { manifest: m }).why, /expire 3024 blocks after its census height/);
  forgetNetworkManifests();
  assert.match(stakeExpiryFits(c, { manifest: m }).why, /no signed network manifest/, 'no manifest held: no paid day round is taken');
});

const entry = { roundId: b32(9), playerPubkey: b32(5), stakePoint: Uint8Array.from([2, ...b32(7)]), stakeMsat: STAKE, feeMsat: FEE, donationMsat: 0n,
  feePreimage: b32(3), stakeCommitment: b32(8) };
const claimPk = Uint8Array.from([2, ...b32(0x44)]);
const stakeLock = (expiration) => ({ paymentImage: { kind: 'point', bytes: entry.stakePoint }, amountMsat: NET, claimPk, refundPk: refundKeyOf(entry.playerPubkey), expiration });

test('#5125/#5202 point 1: a lock with another expiry than the round\'s height is refused; a lock taken with fewer than 144 blocks left too', () => {
  const H = 126024;
  assert.equal(lockFieldsMatchEntry({ lock: stakeLock(H), entry, kind: 'stake', claimPk, expiryBlocks: 3024, expiryHeight: H }).ok, true);
  assert.match(lockFieldsMatchEntry({ lock: stakeLock(H + 1), entry, kind: 'stake', claimPk, expiryBlocks: 3024, expiryHeight: H }).why, /expires at height 126025, and every lock of this paid day round expires at the round's height 126024/);
  assert.match(lockFieldsMatchEntry({ lock: stakeLock(H - 3024 + 3024 - 1), entry, kind: 'stake', claimPk, expiryBlocks: 3024, expiryHeight: H }).why, /round's height/);
  // taken a day after the census: the old span rule (lock height = expiration - span, fresh within 12) would refuse it; the height rule takes it
  assert.equal(lockMatchesEntry({ lock: stakeLock(H), entry, kind: 'stake', claimPk, height: 124500, expiryBlocks: 3024, expiryHeight: H }).ok, true);
  assert.equal(lockMatchesEntry({ lock: stakeLock(H), entry, kind: 'stake', claimPk, height: 124500, expiryBlocks: 3024 }).ok, false, 'without the height rule the same lock is stale');
  assert.match(lockMatchesEntry({ lock: stakeLock(H), entry, kind: 'stake', claimPk, height: H - DAY_LOCK_MIN_LEFT + 1, expiryBlocks: 3024, expiryHeight: H }).why, /143 blocks after .* 144 or more are left/);
  assert.equal(lockMatchesEntry({ lock: stakeLock(H), entry, kind: 'stake', claimPk, height: H - DAY_LOCK_MIN_LEFT, expiryBlocks: 3024, expiryHeight: H }).ok, true);
});

test('#5125/#5202 point 1: an Arena lock of a paid day round - its block count (fallback less stall_blocks) fresh, its expiration the round\'s height', () => {
  const H = 126024, stall = 1008, seatKeys = [b32(0x61), b32(0x62), b32(0x63)];
  const arena = (count, expiration = H) => ({ ...stakeLock(expiration), arena: true, claimKeys: seatKeys, threshold: 2, roundId: entry.roundId, fallbackAfter: count + stall });
  const ask = (lock, height) => arenaLockMatchesEntry({ lock, entry, kind: 'stake', roundId: entry.roundId, seatKeys, threshold: 2, height, expiryBlocks: 3024, stallBlocks: stall, expiryHeight: H });
  assert.equal(ask(arena(124500), 124505).ok, true);
  assert.match(ask(arena(124400), 124505).why, /block count 124400 .* not within 12 blocks below/, 'a lock made long before it is shown is refused');
  assert.match(ask(arena(124500, H + 5), 124505).why, /round's height/);
  assert.equal(ask(arena(124500), 0).ok, true, 'the height-free pre-check (before the federation is asked) passes the same lock');
});

// (the cap of point 4, 50, is 500 since the ruling on #5221 point 3 - rule 7's batches built; day-batches-5221.test.js)
test('#5125/#5202 point 4 (cap 500 by #5221): the paid entry past the cap is refused at the door by name; later attempts and a relayed copy are not counted twice', () => {
  const day = { paid: true };
  const b32k = (i) => { const k = new Uint8Array(32); k[30] = (i + 1) >> 8; k[31] = (i + 1) & 0xff; return k; };
  const keys = Array.from({ length: DAY_POT_MAX_PLAYERS }, (_, i) => b32k(i));
  const e51 = { attempt: 0, stakeMsat: STAKE, playerPubkey: b32(0xee) };
  assert.equal(DAY_POT_MAX_PLAYERS, 500);
  assert.deepEqual(dayDoorFits({ day, entry: e51, paidKeys: keys.slice(0, 49), network: 'testnet4' }), { ok: true });
  assert.equal(dayDoorFits({ day, entry: e51, paidKeys: keys, network: 'testnet4' }).why, DAY_POT_FULL_WHY);
  assert.match(DAY_POT_FULL_WHY, /today's round is full/);
  assert.equal(dayDoorFits({ day, entry: { ...e51, playerPubkey: keys[3] }, paidKeys: keys, network: 'testnet4' }).ok, true, 'the same key again is not a 51st player (dayEntryFits refuses its second attempt 0)');
  assert.equal(dayDoorFits({ day, entry: { attempt: 2, stakeMsat: 0n, playerPubkey: keys[3] }, paidKeys: keys, network: 'testnet4' }).ok, true, 'a later free attempt of a player');
  assert.equal(dayDoorFits({ day: { paid: false }, entry: e51, paidKeys: keys }).ok, true, 'a free day round has no cap here');
});

test('#5125/#5202 point 2: a bot that pays is a player on testnet and marked; on mainnet no declared bot enters a paid day round', () => {
  const day = { paid: true };
  assert.equal(dayDoorFits({ day, entry: { attempt: 0, stakeMsat: STAKE, playerPubkey: b32(1), bot: true }, network: 'testnet4' }).ok, true);
  assert.match(dayDoorFits({ day, entry: { attempt: 0, stakeMsat: STAKE, playerPubkey: b32(1), bot: true }, network: 'mainnet' }).why, /no bot enters a paid day round on mainnet/);
  const entries = [0, 1, 2].map((i) => ({ entryId: toHex(b32(0xa0 + i)), pubkey: b32(0x10 + i), attempt: 0, stakeMsat: STAKE, feeMsat: FEE, donationMsat: 0n,
    outcome: DELIVERED, score: 100 - i, bot: i === 0 }));
  const t = dayPotTable({ entries });
  assert.equal(t.players, 3, 'the bot counts for the 3-player minimum');
  assert.equal(t.refunded, false);
  assert.deepEqual(t.ranking.map((r) => r.bot), [true, false, false], 'and is marked on the board');
});

// A DAY OF `n` PLAYERS AS A SEAT ACKS IT: entries (attempt 0 paid, attempt 1 free), its pot table, the ack rows, the settlement (claims, payouts)
const FEES = { ppm: 0n, baseMsat: 0n };
function ackedDay(n, score = (i) => 1000 - i * 10) {
  const entries = [], contracts = new Map();
  for (let i = 0; i < n; i++) {
    for (const a of [0, 1]) {
      const id = Uint8Array.from([0xa0 + a, i, ...new Uint8Array(30)]);
      const e = { entryId: toHex(id), entryIdBytes: id, pubkey: b32(0x10 + i), attempt: a, stakeMsat: a ? 0n : STAKE, feeMsat: a ? 0n : FEE, donationMsat: 0n,
        outcome: a ? DELIVERED : FAILED, score: a ? score(i) : score(i) - 5 };
      entries.push(e);
      contracts.set(e.entryId, { id, playerPubkey: e.pubkey, attempt: a, stakeMsat: e.stakeMsat, feeMsat: e.feeMsat, donationMsat: 0n });
    }
  }
  const t = dayPotTable({ entries });
  const paid = entries.filter((e) => e.attempt === 0);
  const locks = new Map(paid.map((e, i) => [toHex(e.pubkey), { outpoint: { txid: b32(0xc0 + i), outIdx: 0n }, amountMsat: NET, refundPk: refundKeyOf(e.pubkey) }]));
  const plan = attestedLockSettlement({ roundId: b32(9), table: t, entries: paid, locks, fees: FEES });
  assert.equal(plan.ok, true, plan.why);
  const byKey = new Map(paid.map((e) => [toHex(e.pubkey), e]));
  const table = { roundId: b32(9), lateEntryId: b32(0), federationId: b32(0), rows: dayAckRows(t, entries),
    claims: plan.claims.map((c) => ({ entryId: byKey.get(toHex(c.pubkey)).entryIdBytes, outpoint: c.outpoint, amountMsat: c.amountMsat, kind: 'stake' })),
    payouts: plan.payouts.map((p) => ({ payoutPk: p.payoutPk, msat: p.msat })) };
  return { entries, contracts, table, t };
}
const check = (d, table = d.table) => dayTableDiffers({ table, entries: d.contracts, fees: FEES, idOf: (e) => e.id });

test('#5125/#5202 point 6: the honest day table reads clean - its rows name every entry, its payouts follow the ranking and the split', () => {
  for (const n of [4, 7, 22]) {
    const d = ackedDay(n);
    assert.equal(d.table.rows.length, 2 * n, 'every entry of the day has a row');
    assert.deepEqual(check(d), [], `${n} players`);
  }
});

test('#5125/#5202 point 6: a wrong winner, a wrong split or a wrong order of the payout list is caught by the check', () => {
  const d = ackedDay(7);
  // (a) the winner's and the second's amounts swapped in the rows (a wrong order)
  const rows = d.table.rows.map((r) => ({ ...r }));
  const paidRows = rows.filter((r) => r.amountMsat > 0n).sort((a, b) => (a.amountMsat > b.amountMsat ? -1 : 1));
  [paidRows[0].amountMsat, paidRows[1].amountMsat] = [paidRows[1].amountMsat, paidRows[0].amountMsat];
  assert.ok(check(d, { ...d.table, rows }).some((x) => /day's ranking owes it/.test(x)), 'a wrong order');
  // (b) a split of 50 / 30 / 20 instead of 60 / 25 / 15 (rows and payouts both moved, sums kept)
  const pot = d.t.potMsat;
  const wrong = [pot * 50n / 100n, pot * 30n / 100n];
  const rows2 = d.table.rows.map((r) => ({ ...r }));
  const top = rows2.filter((r) => r.amountMsat > 0n).sort((a, b) => (a.amountMsat > b.amountMsat ? -1 : 1));
  top[0].amountMsat = wrong[0]; top[1].amountMsat = wrong[1]; top[2].amountMsat = pot - wrong[0] - wrong[1];
  assert.ok(check(d, { ...d.table, rows: rows2 }).some((x) => /owes it/.test(x)), 'a wrong split');
  // (c) a row's score raised so another player wins, rows and payouts made to fit that ranking: the rows contradict the FINALs
  const proved = new Map(d.entries.map((e) => [e.entryId, { outcome: e.outcome, score: e.score }]));
  assert.deepEqual(dayRowsAgainstFinals({ table: d.table, proved }), []);
  const rows3 = d.table.rows.map((r) => (r.score === 940 ? { ...r, score: 5000 } : r));
  assert.ok(dayRowsAgainstFinals({ table: { ...d.table, rows: rows3 }, proved }).some((x) => /its FINAL says DELIVERED 940/.test(x)), 'a wrong winner by a false score');
  // (d) a FINAL run left out of the rows
  assert.ok(dayRowsAgainstFinals({ table: { ...d.table, rows: d.table.rows.slice(1) }, proved }).some((x) => /has no row for it/.test(x)));
  // (e) the winner's lock claimed (a wrong winner by the claims), or a loser's left out
  const winnerId = toHex(d.table.rows.find((r) => r.amountMsat === d.t.ranking[0].payoutMsat).entryId);
  const claims = [...d.table.claims, { entryId: fromHex(winnerId), outpoint: { txid: b32(0xcf), outIdx: 0n }, amountMsat: NET, kind: 'stake' }];
  assert.ok(check(d, { ...d.table, claims }).some((x) => /ranking lets it keep it/.test(x)));
  assert.ok(check(d, { ...d.table, claims: d.table.claims.slice(1) }).some((x) => /left out and the day's ranking claims it/.test(x)));
  // (f) the transaction's stake payout moved to another key, rows untouched
  const payouts = d.table.payouts.map((p, i) => (i === 0 ? { ...p, payoutPk: refundKeyOf(b32(0x99)) } : p));
  assert.ok(check(d, { ...d.table, payouts }).some((x) => /the transaction does not/.test(x)));
  // nothing is read on a stake not shown: no slash on missing evidence
  const partial = new Map([...d.contracts].slice(1));
  assert.deepEqual(dayTableDiffers({ table: { ...d.table, rows }, entries: partial, fees: FEES, idOf: (e) => e.id }), []);
});

test('#5125/#5202 point 1 safety net: the chain near the locks\' one expiry before the settlement - every entry refunded, nothing claimed', () => {
  const d = ackedDay(5);
  const t = dayPotTable({ entries: d.entries, expiryNear: 'chain height 126000, the locks expire at 126024' });
  assert.equal(t.refunded, true);
  assert.match(t.why, /neared the round's lock expiry/);
  for (const r of t.rows) assert.equal(r.payoutMsat, r.netMsat);
});
