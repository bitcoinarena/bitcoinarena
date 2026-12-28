// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A ZAP FROM THE SEASON BOARD IS E-CASH IN THE FEDERATION (2026-10-17: "zaps in the leaderboard go to the federation's
// account of the user not an external lightning payment, remove the configuration setting"): the sender's wallet pays one payout
// contract to the player's identity refund key, the record names the player and no set, the seats' rule takes it, and the player's
// own page finds it on the seats and spends it into its wallet with the identity secret - once.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1.js';
import { zapPlayer } from '../src/donation-gift-page.js';
import { collectZaps, tabIdentity, ZAPS_COLLECTED_KEY } from '../src/identity.js';
import { decodeDonationGift, encodeDonationGift, donationGiftId, giftStands, playerGiftRecipients, GIFT_TO_PLAYER } from '../../arena-protocol/src/donation-gift.js';
import { refundKeyOf } from '../../arena-protocol/src/stake-lock.js';
import { identitySecretFor } from '../../arena-protocol/src/player-key.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const SECRET = b32(0x77), donor = { pubkey: schnorr.getPublicKey(SECRET), sign: (m) => schnorr.sign(m, SECRET) };
const verify = (s, m, k) => schnorr.verify(s, m, k);
const TXID = 'cd'.repeat(32);
const curve = { pointX: (sk) => schnorr.getPublicKey(sk), signSchnorr: (m, sk) => schnorr.sign(m, sk) };
const mem = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
const SEED = 'ab'.repeat(32);
const storage = () => { const s = mem(); s.setItem('arena.player.seed', SEED); return s; };

test('the zap: one output of the whole amount to the player\'s identity refund key, a record that names the player and that the seats\' rule takes', async () => {
  const player = tabIdentity({ storage: storage(), curve }).pubkey;
  const paid = [], posted = [];
  const wallet = { paySubmit: async (j) => { paid.push(JSON.parse(j)); return JSON.stringify({ txid: TXID }); },
    lockAccepted: async () => JSON.stringify({ donations: paid[0].map((o, i) => ({ out_idx: i, recipient_pk: o.pk, amount_msat: o.msat, ids_match: true })) }) };
  const fetch = async (u, o) => { posted.push(JSON.parse(o.body)); return new Response('{}', { status: 200 }); };
  const got = await zapPlayer({ player, sat: 21, wallet, federationId: 'fe'.repeat(32), donor, seats: ['https://s.example'], fetch, nowMs: () => 1792240000000 });
  assert.deepEqual([got.ok, got.sat, got.outputs], [true, 21, 1]);
  assert.deepEqual(paid[0], [{ pk: toHex(refundKeyOf(player)), msat: '21000', image: toHex(donor.pubkey) }]);
  const g = { ...decodeDonationGift(fromHex(posted[0].gift)), signature: fromHex(posted[0].signature) };
  assert.deepEqual([g.target, toHex(g.gameDevPubkey), g.gameName, g.totalMsat], [GIFT_TO_PLAYER, toHex(player), '', 21000n]);
  assert.deepEqual(giftStands(g, { recipients: playerGiftRecipients(g.gameDevPubkey), verify, nowMs: 1792240000000 }), { ok: true, id: donationGiftId(g) });
  // a zap names a player and no game
  assert.throws(() => encodeDonationGift({ ...g, gameDevPubkey: b32(0) }), /32-byte identity key/);
  assert.throws(() => encodeDonationGift({ ...g, gameName: 'nextblock' }), /and no game/);
});

test('the player\'s page collects what was sent to its identity key into its wallet, with the identity secret, once', async () => {
  const s = storage(), keep = mem();
  const secret = identitySecretFor(fromHex(SEED));
  const pk = toHex(refundKeyOf(schnorr.getPublicKey(secret)));
  const F = 'fe'.repeat(32);
  const rows = [{ outpoint: `${TXID}:0`, federationId: F, amountMsat: '21000', senderOnContract: true, playerKey: toHex(donor.pubkey) },
    { outpoint: `${'ef'.repeat(32)}:0`, federationId: 'aa'.repeat(32), amountMsat: '5000', senderOnContract: true, playerKey: toHex(donor.pubkey) }];
  const asked = [];
  const fetcher = async (u) => { asked.push(u); return new Response(JSON.stringify({ donations: rows }), { status: 200 }); };
  const refunds = [];
  const client = { refund: async (txid, outIdx, fields, secretHex) => { refunds.push({ txid, outIdx, fields: JSON.parse(fields), secretHex }); return JSON.stringify({ accepted: true, txid: 'f0'.repeat(32) }); } };
  const got = await collectZaps({ storage: s, keep, curve, clients: new Map([[F, client]]), seats: ['https://a.example', 'https://b.example/'], fetcher });
  assert.equal(got.key, pk);
  assert.ok(asked.every((u) => u.endsWith(`/donations?key=${pk}&since=0`)) && asked.length === 2);
  assert.deepEqual([got.collected.length, got.waiting.length, got.totalMsat], [1, 1, '21000'], 'the other federation waits for a wallet there');
  assert.deepEqual(refunds[0], { txid: TXID, outIdx: 0, secretHex: toHex(secret),
    fields: { paymentImage: { kind: 'hash', bytes: toHex(donor.pubkey) }, amountMsat: '21000', claimPk: pk, refundPk: pk, expiration: 0 } });
  assert.deepEqual(JSON.parse(keep.getItem(ZAPS_COLLECTED_KEY)), [`${TXID}:0`]);
  const again = await collectZaps({ storage: s, keep, curve, clients: new Map([[F, client]]), seats: ['https://a.example'], fetcher });
  assert.deepEqual([again.collected.length, refunds.length], [0, 1], 'collected once');
  // nothing held there: spent (by this key, the only one that can) or still queued - not booked, and not on the collected list yet (kanban #7758)
  const spentClient = { refund: async () => JSON.stringify({ accepted: false, stored_before: null }) };
  const k2 = mem();
  const sp = await collectZaps({ storage: s, keep: k2, curve, clients: new Map([[F, spentClient]]), seats: ['https://a.example'], fetcher });
  assert.deepEqual([sp.spent.length, JSON.parse(k2.getItem(ZAPS_COLLECTED_KEY)).length], [1, 0]);
  void secp256k1;
});

// kanban #7758: A PRIZE STILL QUEUED WHEN IT WAS FIRST ASKED IS ASKED AGAIN. A seat may list a payout while the federation still has it
// queued; the refund then answers "nothing held there" (stored_before null), which is also what a spent one answers. It was filed as
// collected at once and never asked again. Each test drives collectZaps as the page does: same storage, one pass at a time, the clock read
// by the module itself.
const FED7758 = 'fe'.repeat(32), OTHER7758 = 'fd'.repeat(32), HOUR = 3600e3, DAY = 24 * HOUR, T0 = Date.UTC(2026, 11, 28, 12);
const listOf = (keep, key) => JSON.parse(keep.getItem(key) || (key === 'arena.zaps.notheld' ? '{}' : '[]'));
const opAt = (i) => `${(i + 1).toString(16).padStart(64, '0')}:0`;
function device({ rows, held = new Set(), keep = mem(), seats = ['https://a.example', 'https://b.example'] } = {}) {
  const storage = mem(); storage.setItem('arena.player.seed', 'ab'.repeat(32));
  const d = { held, keep, asks: [], rows, at: T0, refund: null, clients: null };
  const client = { refund: async (txid, vout) => {
    const o = `${txid}:${vout}`; d.asks.push(o);
    if (d.refund) return d.refund(o);
    if (!held.has(o)) return JSON.stringify({ accepted: false, stored_before: null });
    held.delete(o); return JSON.stringify({ accepted: true, stored_before: { contract_id: 'c', blocks_left: 0 } });
  } };
  d.clients = new Map([[FED7758, client]]);
  const fetcher = async (u) => new Response(JSON.stringify({ donations: typeof d.rows === 'function' ? d.rows(u) : d.rows }), { status: 200 });
  d.pass = async (at = d.at) => {
    d.at = at; const real = Date.now; Date.now = () => d.at;
    try { return await collectZaps({ storage, keep: d.keep, random: () => { throw new Error('no seed'); }, curve, clients: d.clients, seats, fetcher }); } finally { Date.now = real; }
  };
  return d;
}
const prize = (o = {}) => ({ outpoint: opAt(0), federationId: FED7758, amountMsat: '500000000', item: 'leaderboard payout', verifiedMs: T0 - 60e3, ...o });

test('#7758 a prize still queued at the first ask is asked again an hour later, and collected once it is held', async () => {
  const d = device({ rows: [prize()] });
  const p1 = await d.pass(T0);
  assert.deepEqual([p1.collected.length, d.asks.length], [0, 1]);
  assert.deepEqual(listOf(d.keep, ZAPS_COLLECTED_KEY), [], 'not held is not collected');
  for (let m = 1; m < 60; m++) await d.pass(T0 + m * 60e3);
  assert.equal(d.asks.length, 1, 'asked at most once an hour');
  const p2 = await d.pass(T0 + HOUR);
  assert.deepEqual([p2.collected.length, d.asks.length], [0, 2], 'still queued: asked, nothing booked');
  d.held.add(opAt(0));
  const p3 = await d.pass(T0 + 2 * HOUR);
  assert.deepEqual([p3.collected.length, p3.totalMsat, d.asks.length], [1, '500000000', 3]);
  assert.deepEqual([listOf(d.keep, ZAPS_COLLECTED_KEY), listOf(d.keep, 'arena.zaps.notheld')], [[opAt(0)], {}]);
  for (let h = 3; h < 8; h++) assert.equal((await d.pass(T0 + h * HOUR)).collected.length, 0);
  assert.equal(d.asks.length, 3, 'an accepted one is never asked again');
});

test('#7758 a payout held at the first ask is collected and filed at once, as before', async () => {
  const d = device({ rows: [prize()], held: new Set([opAt(0)]) });
  assert.equal((await d.pass()).collected.length, 1);
  assert.deepEqual([listOf(d.keep, ZAPS_COLLECTED_KEY), listOf(d.keep, 'arena.zaps.notheld')], [[opAt(0)], {}]);
  for (let h = 1; h < 5; h++) await d.pass(T0 + h * HOUR);
  assert.equal(d.asks.length, 1);
});

test('#7758 a prize the player\'s other device took is never booked here, asked more and more seldom, and filed after 14 days', async () => {
  const d = device({ rows: [prize()] });
  let filedAt = null;
  for (let q = 0; q <= 15 * 24 * 2; q++) {   // a pass every half hour for 15 days
    assert.equal((await d.pass(T0 + q * HOUR / 2)).collected.length, 0);
    if (filedAt === null && listOf(d.keep, ZAPS_COLLECTED_KEY).length) filedAt = d.at - T0;
  }
  // the wait is a quarter of the counted age, an hour at least and a day at most: about 30 asks in all (337 with one an hour)
  assert.ok(filedAt >= 14 * DAY && filedAt <= 15 * DAY, `filed after ${filedAt / DAY} days`);
  assert.ok(d.asks.length >= 20 && d.asks.length <= 32, `${d.asks.length} asks`);
  assert.deepEqual(listOf(d.keep, 'arena.zaps.notheld'), {});
});

test('#7758 a device clock that jumps ahead or is set back neither files a queued prize early nor stops asking for it', async () => {
  const d = device({ rows: [prize()] });
  await d.pass(T0);
  await d.pass(T0 + 365 * DAY);   // a jump counts as one day at most
  await d.pass(T0 + 365 * DAY + 23 * HOUR);
  assert.equal(d.asks.length, 2, 'by this clock the row is old: asked once a day');
  await d.pass(T0 + 366 * DAY + HOUR);
  assert.deepEqual([d.asks.length, listOf(d.keep, ZAPS_COLLECTED_KEY)], [3, []]);
  await d.pass(T0 - 365 * DAY);   // set back: the last ask lies in the future
  assert.deepEqual([d.asks.length, listOf(d.keep, ZAPS_COLLECTED_KEY)], [4, []]);
  d.held.add(opAt(0));
  assert.equal((await d.pass(T0 - 365 * DAY + 13 * HOUR)).collected.length, 1);
});

test('#7758 two tabs at once: neither loses what the other filed, and one prize is booked once', async () => {
  const keep = mem(), held = new Set([opAt(0), opAt(1)]);
  const a = device({ rows: [prize()], keep, held }), b = device({ rows: [prize({ outpoint: opAt(1) }), prize()], keep, held });
  let go; const gate = new Promise((r) => { go = r; });
  // tab B has read the lists and is inside its first refund while tab A runs a whole pass
  let first = true, inside; const started = new Promise((r) => { inside = r; });
  b.refund = async (o) => { if (first) { first = false; inside(); await gate; }
    if (!held.has(o)) return JSON.stringify({ accepted: false, stored_before: null });
    held.delete(o); return JSON.stringify({ accepted: true, stored_before: { contract_id: 'c', blocks_left: 0 } }); };
  const pb = b.pass(); await started;
  const ra = await a.pass(); go(); const rb = await pb;
  assert.deepEqual([ra.collected.map((c) => c.outpoint), rb.collected.map((c) => c.outpoint)], [[opAt(0)], [opAt(1)]]);
  assert.deepEqual(listOf(keep, ZAPS_COLLECTED_KEY).sort(), [opAt(0), opAt(1)], 'both tabs\' collects are on the list');
  assert.deepEqual(listOf(keep, 'arena.zaps.notheld'), {}, 'what the other tab collected does not wait');
  const n = a.asks.length + b.asks.length;
  await a.pass(T0 + HOUR); await b.pass(T0 + HOUR);
  assert.equal(a.asks.length + b.asks.length, n);
});

test('#7758 storage that is full, missing or holds nonsense: the pass goes on and a queued prize is still collected', async () => {
  const full = { getItem: () => null, setItem: () => { throw new Error('QuotaExceededError'); } };
  const nonsense = mem(); nonsense.setItem('arena.zaps.notheld', `{"${opAt(0)}":["x",null],"y":3}`); nonsense.setItem('arena.zaps.filed', '{"a":');
  for (const keep of [full, null, nonsense]) {
    const d = device({ rows: [prize()] }); d.keep = keep;
    assert.equal((await d.pass(T0)).collected.length, 0);
    d.held.add(opAt(0));
    assert.equal((await d.pass(T0 + HOUR)).collected.length, 1);
  }
});

test('#7758 a federation that does not answer is not "not held": asked again and again, never filed', async () => {
  const d = device({ rows: [prize()] });
  d.refund = async () => { throw new Error('no guardian answered'); };
  for (let i = 0; i < 20; i++) assert.equal((await d.pass(T0 + i * DAY)).failed.length, 1);
  assert.deepEqual([listOf(d.keep, ZAPS_COLLECTED_KEY), Object.keys(listOf(d.keep, 'arena.zaps.notheld'))], [[], [opAt(0)]]);
  // it is back, and the payout is still queued: the days it was silent are not days the payout was not held
  d.refund = null; await d.pass(d.at + HOUR);
  assert.deepEqual(listOf(d.keep, ZAPS_COLLECTED_KEY), []);
  d.held.add(opAt(0));
  assert.equal((await d.pass(d.at + HOUR)).collected.length, 1);
});

test('#7758 a collect that was sent and whose answer was lost is not booked a second time', async () => {
  const d = device({ rows: [prize({ item: 'website' })], held: new Set([opAt(0)]) });
  d.refund = async (o) => { d.held.delete(o); throw new Error('the connection closed'); };
  assert.equal((await d.pass(T0)).failed.length, 1);
  d.refund = null;
  for (const at of [60e3, 120e3, HOUR + 60e3]) { const r = await d.pass(T0 + at); assert.deepEqual([r.collected.length, r.referral.msat], [0, '0']); }
  assert.equal(d.asks.length, 3, 'the lost one, the next pass, and an hour later');
});

test('#7758 rows an older page filed: a prize is asked again until held, another young row once more, one past 30 days not at all', async () => {
  const [PRIZE, YOUNG, UNTIMED, OLD, HELD] = [0, 1, 2, 3, 4].map(opAt);
  const keep = mem(); keep.setItem(ZAPS_COLLECTED_KEY, JSON.stringify([PRIZE, YOUNG, UNTIMED, OLD, HELD]));
  const zap = (outpoint, verifiedMs) => ({ outpoint, federationId: FED7758, amountMsat: '1000', item: 'zap', ...(verifiedMs ? { verifiedMs } : {}) });
  const d = device({ keep, held: new Set([HELD]), rows: [prize({ verifiedMs: T0 - 5 * DAY }), zap(YOUNG, T0 - 29 * DAY), zap(UNTIMED), zap(OLD, T0 - 31 * DAY), zap(HELD, T0 - DAY)] });
  assert.deepEqual((await d.pass(T0)).collected.map((c) => c.outpoint), [HELD]);
  assert.deepEqual([...d.asks].sort(), [PRIZE, YOUNG, UNTIMED, HELD].sort());
  d.held.add(PRIZE); d.asks.length = 0;
  assert.deepEqual((await d.pass(T0 + HOUR)).collected.map((c) => c.outpoint), [PRIZE]);
  await d.pass(T0 + 2 * HOUR);
  assert.deepEqual(d.asks, [PRIZE], 'every other one was asked once and is filed');
});

test('#7758 the list of not held rows is bounded, and what only one seat lists leaves it first', async () => {
  const keep = mem();
  keep.setItem('arena.zaps.notheld', JSON.stringify(Object.fromEntries(Array.from({ length: 4000 }, (_, i) => [opAt(i + 10), [T0 - HOUR, T0 - 60e3, 1]]))));
  const d = device({ keep, rows: [prize()] });   // listed by two seats
  await d.pass(T0);
  const kept = listOf(keep, 'arena.zaps.notheld');
  assert.equal(Object.keys(kept).length, 4000);
  assert.ok(kept[opAt(0)], 'the prize two seats list stays on the list');
});

test('#7758 rows never asked before do not keep a waiting prize from its turn, and a pass keeps to its budget', async () => {
  let n = 100;
  const d = device({ rows: (u) => (u.startsWith('https://a') ? Array.from({ length: 200 }, () => prize({ outpoint: opAt(n++), item: 'zap' })) : [prize()]) });
  await d.pass(T0);
  for (let i = 0; i < 3 && !d.asks.includes(opAt(0)); i++) await d.pass(T0 + i * 60e3);
  assert.ok(d.asks.includes(opAt(0)));
  d.held.add(opAt(0)); d.asks.length = 0;
  let got = 0;
  for (let i = 0; i < 90 && !got; i++) { const was = d.asks.length; got = (await d.pass(d.at + 60e3)).collected.length; assert.ok(d.asks.length - was <= 50); }
  assert.equal(got, 1, 'the prize was not collected within an hour and a half');
});

test('#7758 a full answer of a seat: a young row not held is kept in sight, one past 14 days does not hold later rows back', async () => {
  for (const [age, stays] of [[DAY, true], [20 * DAY, false]]) {
    const keep = mem(), old = T0 - 60 * DAY;
    const rows = Array.from({ length: 5000 }, (_, i) => ({ outpoint: opAt(i + 1), federationId: FED7758, amountMsat: '1', item: 'zap', verifiedMs: old + i }));
    rows[0] = prize({ verifiedMs: T0 - age });
    keep.setItem(ZAPS_COLLECTED_KEY, JSON.stringify(rows.slice(1).map((r) => r.outpoint)));
    keep.setItem('arena.zaps.notheld', JSON.stringify({ [opAt(0)]: [T0 - HOUR / 2, T0 - HOUR / 2, 2] }));
    const d = device({ keep, rows });
    await d.pass(T0);
    assert.equal(JSON.parse(keep.getItem('arena.zaps.floor'))['https://a.example'], stays ? T0 - age : old + 4999);
  }
});

const seatRows = (by) => (u) => by[new URL(u).hostname[0]] || [];
const zapOf = (i, verifiedMs, o = {}) => ({ outpoint: opAt(i), federationId: FED7758, amountMsat: '1000', item: 'zap', verifiedMs, ...o });
// a second federation whose wallet is open too and that holds nothing
const withOther = (d) => { d.otherAsks = 0; d.clients.set(OTHER7758, { refund: async () => { d.otherAsks++; return JSON.stringify({ accepted: false, stored_before: null }); } }); return d; };

test('#7758 a new device: 300 rows settled 60 days ago are asked once a day each, filed after 14 days, and then not asked at all', async () => {
  const d = device({ rows: Array.from({ length: 300 }, (_, i) => zapOf(i, T0 - 60 * DAY)) });
  const perDay = [];
  for (let day = 0; day < 17; day++) {
    const before = d.asks.length;
    for (let m = 0; m < 24 * 60; m += 10) await d.pass(T0 + day * DAY + m * 60e3);
    perDay.push(d.asks.length - before);
  }
  assert.deepEqual(perDay, [...Array(15).fill(300), 0, 0]);
  assert.deepEqual([listOf(d.keep, 'arena.zaps.filed').length, listOf(d.keep, 'arena.zaps.notheld')], [300, {}]);
});

test('#7758 a device clock 40 days ahead, for one pass or for good: a payout queued at the first ask is still collected', async () => {
  for (const item of ['zap', 'website', 'leaderboard payout']) for (const forGood of [false, true]) {
    const name = `${item}, ${forGood ? 'for good' : 'one pass'}`, off = 40 * DAY, d = device({ rows: [prize({ item })] });
    await d.pass(T0 + off);
    const then = T0 + (forGood ? off : 0);
    for (let m = 1; m <= 3; m++) await d.pass(then + m * 60e3);
    assert.deepEqual([listOf(d.keep, ZAPS_COLLECTED_KEY), Object.keys(listOf(d.keep, 'arena.zaps.notheld'))], [[], [opAt(0)]], name);
    d.held.add(opAt(0));
    let at = null;
    for (let h = 1; h <= 26 && at === null; h++) if ((await d.pass(then + h * HOUR)).collected.length) at = h;
    assert.ok(at !== null && at <= (forGood ? 24 : 2), `${name}: collected at hour ${at}`);
  }
});

test('#7758 two seats date a row back while the others are silent for one pass: it is asked again within the hour and collected', async () => {
  for (const item of ['zap', 'website', 'leaderboard payout']) {
    let silent = true;
    const d = device({ seats: ['a', 'b', 'c', 'd'].map((s) => `https://${s}.example`), rows: (u) => {
      if (new URL(u).hostname[0] < 'c') return [prize({ item, verifiedMs: T0 - 60 * DAY })];
      if (silent) throw new Error('no answer');
      return [prize({ item })];
    } });
    await d.pass(T0);
    silent = false;
    await d.pass(T0 + HOUR);   // still queued at the second ask
    assert.deepEqual([d.asks.length, listOf(d.keep, ZAPS_COLLECTED_KEY)], [2, []], item);
    d.held.add(opAt(0));
    assert.equal((await d.pass(T0 + 2 * HOUR)).collected.length, 1, item);
  }
});

test('#7758 one seat that dates a row back does not end the asking: every seat that lists it must say it is old', async () => {
  for (const b of [T0 - 60e3, undefined, 'x', 0]) {
    const d = device({ rows: seatRows({ a: [prize({ verifiedMs: T0 - 60 * DAY })], b: [prize({ verifiedMs: b })] }) });
    assert.equal((await d.pass(T0)).collected.length, 0);
    d.held.add(opAt(0));
    assert.equal((await d.pass(T0 + HOUR)).collected.length, 1, `the other seat says ${b}`);
  }
  // listed by the one seat alone first, by the other one a few minutes later
  const by = { a: [prize({ verifiedMs: T0 - 60 * DAY })], b: [] }, d = device({ rows: seatRows(by) });
  await d.pass(T0);
  by.b = [prize()];
  await d.pass(T0 + 5 * 60e3);
  d.held.add(opAt(0));
  assert.equal((await d.pass(T0 + 5 * 60e3 + HOUR)).collected.length, 1);
});

test('#7758 an old row that one seat lists while another seat does not answer is asked again', async () => {
  let silent = true;
  const d = withOther(device({ held: new Set([opAt(0)]), rows: (u) => { if (u.startsWith('https://b')) { if (silent) throw new Error('no answer'); return [zapOf(0, T0 - 60 * DAY)]; }
    return [zapOf(0, T0 - 60 * DAY, { federationId: OTHER7758 })]; } }));
  assert.deepEqual([(await d.pass(T0)).collected.length, d.otherAsks], [0, 1]);
  silent = false;
  assert.equal((await d.pass(T0 + DAY)).collected.length, 1);
});

test('#7758 a prize queued for three hours is collected within about an hour after', async () => {
  const d = device({ rows: [prize()] });
  let at = null;
  for (let m = 0; m <= 5 * 60 && at === null; m++) { if (m === 185) d.held.add(opAt(0)); if ((await d.pass(T0 + m * 60e3)).collected.length) at = m; }
  assert.ok(at !== null && at <= 185 + 65, `collected at minute ${at}`);
});

test('#7758 two federations named for one outpoint, both wallets open: the right one is asked in the first pass, whatever the order', async () => {
  for (const seats of [['https://a.example', 'https://b.example'], ['https://b.example', 'https://a.example']]) {
    for (const verifiedMs of [T0 - 60e3, T0 - 60 * DAY]) {
      const d = withOther(device({ seats, held: new Set([opAt(0)]), rows: seatRows({ a: [prize({ federationId: OTHER7758, verifiedMs })], b: [prize({ verifiedMs })] }) }));
      const p = await d.pass(T0);
      assert.deepEqual([p.collected.length, p.collected[0]?.federationId], [1, FED7758]);
      for (let h = 1; h < 5; h++) assert.equal((await d.pass(T0 + h * HOUR)).collected.length, 0);
      assert.equal(d.asks.length, 1, 'booked once, not asked again');
      assert.ok(d.otherAsks <= 1);
    }
  }
});

test('#7758 the right federation\'s wallet not open yet, or silent: the prize waits, and is collected once it answers', async () => {
  const rows = seatRows({ a: [prize({ federationId: OTHER7758, verifiedMs: T0 - 60 * DAY })], b: [prize({ verifiedMs: T0 - 60 * DAY })] });
  const d = withOther(device({ held: new Set([opAt(0)]), rows })), right = d.clients.get(FED7758);
  d.clients.delete(FED7758);
  for (let m = 0; m < 5; m++) assert.equal((await d.pass(T0 + m * 60e3)).waiting.length, 1);
  assert.deepEqual([listOf(d.keep, ZAPS_COLLECTED_KEY), Object.keys(listOf(d.keep, 'arena.zaps.notheld'))], [[], [opAt(0)]], 'kept to be asked again, not filed');
  d.clients.set(FED7758, right);
  assert.equal((await d.pass(T0 + 6 * 60e3)).collected.length, 1);
  const e = withOther(device({ held: new Set([opAt(0)]), rows }));
  e.refund = async () => { throw new Error('no guardian answered'); };
  assert.equal((await e.pass(T0)).collected.length, 0);
  for (let m = 1; m < 120; m++) await e.pass(T0 + m * 60e3);
  assert.ok(e.asks.length > 5 && e.asks.length < 40, `asked again within minutes, then more and more seldom: ${e.asks.length} of 120`);
  e.refund = null;
  assert.equal((await e.pass(T0 + 3 * HOUR)).collected.length, 1);
});

test('#7758 one seat names a second federation that answers "not held", the right one is silent for 20 days: not filed, collected once it answers', async () => {
  const d = withOther(device({ held: new Set([opAt(0)]), rows: seatRows({ a: [prize({ federationId: OTHER7758 })], b: [prize()] }) }));
  d.refund = async () => { throw new Error('no guardian answered'); };
  for (let h = 0; h < 20 * 24; h++) await d.pass(T0 + h * HOUR);
  assert.ok(d.otherAsks > 14 && d.asks.length > 14, 'both were asked all the time');
  assert.deepEqual(listOf(d.keep, ZAPS_COLLECTED_KEY), [], 'a silent federation settles nothing');
  d.refund = null;
  assert.equal((await d.pass(T0 + 20 * DAY)).collected.length, 1);
});

test('#7758 60 rows of a federation that is down: a new prize in another one is collected at once, and theirs when it is back', async () => {
  const dead = Array.from({ length: 60 }, (_, i) => zapOf(i + 1, T0 - 60e3 - i, { federationId: OTHER7758 }));
  const d = device({ rows: dead }); let down = true; const paid = new Set();
  d.clients.set(OTHER7758, { refund: async (t, v) => { if (down) throw new Error('no guardian answered');
    if (paid.has(t)) return JSON.stringify({ accepted: false, stored_before: null });
    paid.add(t); return JSON.stringify({ accepted: true, stored_before: { contract_id: 'c', blocks_left: 0 } }); } });
  for (let m = 0; m < 3; m++) await d.pass(T0 + m * 60e3);
  d.rows = [...dead, prize()]; d.held.add(opAt(0));
  assert.equal((await d.pass(T0 + 3 * 60e3)).collected.length, 1, 'the dead rows do not use every call');
  down = false;
  for (let m = 60; m < 75; m++) await d.pass(T0 + m * 60e3);
  assert.equal(paid.size, 60);
});

test('#7758 a row asked again that names two federations: both are asked, also beside 200 fresh rows a pass', async () => {
  const pair = { a: prize({ federationId: OTHER7758 }), b: prize() }; let pass = 0;
  const fresh = (n) => Array.from({ length: 200 }, (_, i) => zapOf(1000 + n * 200 + i, T0 - i));
  const d = withOther(device({ rows: seatRows({ a: [pair.a], b: [pair.b] }) }));
  await d.pass(T0);
  assert.deepEqual([d.asks.length, d.otherAsks], [1, 1]);
  d.held.add(opAt(0));
  d.rows = (u) => seatRows({ a: [pair.a, ...fresh(pass)], b: [pair.b] })(u);
  let got = 0;
  for (pass = 1; pass <= 5; pass++) got += (await d.pass(T0 + HOUR + pass * 60e3)).collected.length;
  assert.equal(got, 1);
});

test('#7758 one federation named with three amounts, nothing held: asked once in a pass', async () => {
  const d = device({ seats: ['https://a.example', 'https://b.example', 'https://c.example'],
    rows: seatRows({ a: [prize({ amountMsat: '1' })], b: [prize()], c: [prize({ amountMsat: '2' })] }) });
  await d.pass(T0);
  assert.equal(d.asks.length, 1);
});

test('#7758 one seat names a federation without a wallet here for 60 rows not held: a new prize is still collected at once', async () => {
  const rows = Array.from({ length: 60 }, (_, i) => zapOf(i + 1, T0 - 60e3 - i)), lie = rows.map((r) => ({ ...r, federationId: OTHER7758 }));
  const d = device({ rows: seatRows({ a: lie, b: rows }) });
  for (let m = 0; m < 3; m++) await d.pass(T0 + m * 60e3);
  d.rows = seatRows({ a: lie, b: [...rows, prize()] }); d.held.add(opAt(0));
  assert.equal((await d.pass(T0 + 3 * 60e3)).collected.length, 1);
  assert.deepEqual(listOf(d.keep, ZAPS_COLLECTED_KEY), [opAt(0)], 'the others are not filed');
});

test('#7758 a federation that takes 16 s to say nothing is asked once a pass, and what the pass found is kept if the page closes in it', async () => {
  const dead = Array.from({ length: 20 }, (_, i) => zapOf(i + 1, T0 - 60e3 - i, { federationId: OTHER7758 }));
  const d = device({ rows: [...dead, prize()], held: new Set([opAt(0)]) }); let calls = 0;
  d.clients.set(OTHER7758, { refund: async () => { calls++; d.at += 16500; throw new Error('timeout'); } });
  const p = await d.pass(T0);
  assert.deepEqual([calls, p.collected.length], [1, 1]);
  assert.equal(Object.keys(listOf(d.keep, 'arena.zaps.notheld')).length, 20);
  // a prize further on whose call never comes back: the list written before it stands
  const e = device({ rows: [...dead, prize()] }); e.refund = () => new Promise(() => {});
  e.clients.set(OTHER7758, { refund: async () => { e.at += 16500; throw new Error('timeout'); } });
  const real = Date.now; const never = e.pass(T0); await Promise.race([never, new Promise((r) => setTimeout(r, 200))]); Date.now = real;
  assert.equal(Object.keys(listOf(e.keep, 'arena.zaps.notheld')).length, 20);
  // a call that fails at once says nothing of its federation: a made-up row does not close it to the others
  const f = device({ rows: [zapOf(1, T0 - 1), prize()], held: new Set([opAt(0)]) });
  f.refund = (o) => { if (o === opAt(1)) throw new Error('bad outpoint'); f.refund = null; return JSON.stringify({ accepted: true, stored_before: { contract_id: 'c', blocks_left: 0 } }); };
  assert.equal((await f.pass(T0)).collected.length, 1);
});

test('#7758 the player opens the federation of a waiting prize: it is collected in the next pass, whatever one seat says about it', async () => {
  // one seat names the prize under a federation whose wallet is open; the prize lies in the other one, opened five hours later
  const d = device({ rows: (u) => [u.startsWith('https://b') ? prize({ federationId: OTHER7758 }) : prize()] });
  for (let m = 0; m <= 300; m++) await d.pass(T0 + m * 60e3);
  let got = 0;
  d.clients.set(OTHER7758, { refund: async () => { got++; return JSON.stringify({ accepted: true, stored_before: {} }); } });
  const p = await d.pass(T0 + 301 * 60e3);
  assert.deepEqual([p.collected.length, got], [1, 1], 'collected in the pass after the wallet opened');
  // a seat that changes the federations it names from pass to pass gains one more ask, not one a pass
  let n = 0;
  const e = device({ rows: () => [prize(), ...(n++ % 4 < 2 ? [prize({ federationId: OTHER7758 })] : [])] });
  const asks = []; e.clients.set(OTHER7758, { refund: async (x) => { asks.push(x); return JSON.stringify({ accepted: false, stored_before: null }); } });
  for (let m = 0; m < 50; m++) await e.pass(T0 + m * 60e3);
  assert.ok(e.asks.length >= 1 && e.asks.length <= 2 && asks.length <= 2, `${e.asks.length} and ${asks.length} asks in 50 minutes`);
});

test('#7758 the page runs one pass at a time, and one that hangs holds the next for 10 minutes only', async () => {
  const html = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
  const a = html.indexOf('      const collect = async () => {\n        if (!ARENACLIENT.collectZaps'), b = html.indexOf('    })();\n    (function seasonBoard', a);
  assert.ok(a > 0 && b > a, 'the page\'s collect code was not found');
  let clock = 0, first, every; const ends = [];
  const page = { ARENA_WALLETS: new Map([[FED7758, {}]]), ARENA_BROWSER_STORE: mem };
  const client = { collectZaps: () => new Promise((resolve, reject) => ends.push({ resolve: () => resolve({ collected: [] }), reject })) };
  new Function('window', 'ARENACLIENT', 'store', 'noSeed', 'zapSeats', 'setTimeout', 'setInterval', 'performance', 'console', html.slice(a, b))(
    page, client, () => ({ getItem: () => 'seed' }), null, () => [], (f, ms) => { first = { f, ms }; }, (f, ms) => { every = { f, ms }; }, { now: () => clock }, { log() {}, warn() {} });
  const turn = () => new Promise((r) => setImmediate(r)), tick = async (ms) => { clock = ms; every.f(); await turn(); };
  assert.deepEqual([first.ms, every.ms], [20000, 60000]);
  clock = 20e3; first.f(); await turn();
  assert.equal(ends.length, 1);
  await tick(60e3); await tick(120e3);
  assert.equal(ends.length, 1, 'a second pass started while the first one ran');
  ends[0].resolve(); await turn(); await tick(180e3);
  assert.equal(ends.length, 2, 'the next pass starts once the first one ended');
  ends[1].reject(new Error('x')); await turn(); await tick(240e3);
  assert.equal(ends.length, 3, 'a pass that failed holds nothing');
  await tick(240e3 + 599e3); assert.equal(ends.length, 3);
  await tick(240e3 + 600e3); assert.equal(ends.length, 4, 'a pass that hangs holds the next one for 10 minutes only');
  ends[2].resolve(); await turn(); await tick(900e3);
  assert.equal(ends.length, 4, 'the late end of the hanging pass does not free the running one');
});
