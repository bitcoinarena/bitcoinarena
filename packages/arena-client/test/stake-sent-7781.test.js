// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7781: a stake whose tab closed around the lock's answer is looked at by the page's own look, whatever is played next.
import './held-games-3967.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as PL from '../src/page-lock.js';
import * as JOIN from '../src/join.js';
import { pageCurve } from '../src/page-curve.js';
import { TRUCK_V3_CONFIG_HASH, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { MIN_ENTRY_WINDOW_MS } from '../../arena-protocol/src/constants.js';
import { roundId, encodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { refundKeyOf } from '../../arena-protocol/src/stake-lock.js';
import { signedSeats } from './settled-signed.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { CORE_HASH } from '../../arena-node/tools/core-hash.mjs';
import { CLAIM } from '../../arena-node/test/lock-fixture.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const INVITE = 'fed11qgqpw9thwvaz7te3xgmjuvpwxqhrzw' + 'q'.repeat(20);
const seed = b32(0x51), NODES = ['http://127.0.0.1:9'];
const claimKey = { ok: true, claimPk: CLAIM, ref: b32(0x9a) };
const roundAt = (laterMs, federationId = TEST_FEDERATION_ID) => {
  const now = BigInt(Date.now() + laterMs);
  const round = { networkId: NETWORK_ID_REGTEST, configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 1, gameVerifySlots: 2, settlementSlots: 2,
    gameId: NEXTBLOCK_GAME_ID, simCoreHash: CORE_HASH, startTimeMs: now + MIN_ENTRY_WINDOW_MS, entryCloseMs: now + MIN_ENTRY_WINDOW_MS + 600000n,
    objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId,
    stakeExpiryBlocks: 144, publicationRelays: ['http://127.0.0.1:9'], donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000,
    censusRoot: b32(2), committeeTimeMs: now - 1000n, randomnessRule: 'bitcoin-block-hash', stakeMsat: 1000000n,
    bondMinSats: 50000n, blockTicks: BLOCK_TICKS, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
    timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [b32(0x31), b32(0x32)] };
  const id = roundId(round);
  return { round, id, player: JOIN.playerFor({ ...round, id }, { seed, curve: pageCurve, order: 0 }).pubkey };
};
function browser(from = []) {
  const m = new Map(from);
  return { m, get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null, getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); } };
}
const chain = { height: 1000 };
let n = 0;
/** The federation (`fed`: txid -> its outputs) and a lock client on it; `answers`: false - the tab goes before lockSubmit answers. */
function lockClient(fed, { answers = true, accepts = true } = {}) {
  return class Fake {
    static async join() { return new Fake(); }
    static lockAllowanceMsat(msat) { return String(2000n + BigInt(msat) * 3000n / 1000000n); }
    async feeRule() { return JSON.stringify({ fee_ppm: 0, fee_base_msat: 0 }); }
    async balanceMsat() { return '100000000'; }
    async lockSubmit(point, stakeMsat, hash, feeMsat, claim, refund, delta) {
      const txid = (++n).toString(16).padStart(2, '0').repeat(32), exp = chain.height + delta;
      const outputs = [{ out_idx: 0, role: 'stake', computed_contract_id: 's' + n, computed_expiration: exp, amount_msat: Number(stakeMsat) }];
      if (hash) outputs.push({ out_idx: 1, role: 'fee', computed_contract_id: 'f' + n, computed_expiration: exp, amount_msat: Number(feeMsat) });
      if (accepts) fed.set(txid, outputs);
      if (!answers) return new Promise(() => {});
      return JSON.stringify({ operation: 'op' + n, txid, block_count_at_lock: chain.height, expiry_delta: delta, with_fee: !!hash, outputs });
    }
    async lockAccepted(sub) {
      const s = JSON.parse(sub);
      const one = (o) => ({ txid: s.txid, ...o, stored_contract_id: o.computed_contract_id, ids_match: true, stored_expiration: o.computed_expiration });
      await new Promise((r) => setTimeout(r, 200));
      return JSON.stringify({ stake: one(s.outputs[0]), fee: s.with_fee ? one(s.outputs[1]) : null, donations: [] });
    }
    async lockStatus(txid, i) {
      const o = (fed.get(txid) || [])[Number(i)];
      return JSON.stringify({ block_count: chain.height, stored: o ? { contract_id: o.computed_contract_id, blocks_left: Math.max(0, o.computed_expiration - chain.height) } : null });
    }
  };
}
const press = async (storage, LockClient, r) => PL.lockStake({ round: r.round, roundId: r.id, invite: INVITE, seed, claimKey, playerPubkey: r.player, LockClient, storage,
  keep: true, federationId: r.round.federationId, collect: { invite: INVITE, nodes: NODES, seed, order: 0 },
  stake: await JOIN.stakeFor({ ...r.round, id: r.id }, { signerNodes: [0x21, 0x22].map((x) => pageCurve.pointX(b32(x))), curve: pageCurve,
    random: (k) => new Uint8Array(k).fill(9), playerPubkey: r.player, needed: 2 }) });
const record = (storage, r, stakeLock) => PL.saveCollect(storage, { roundIdHex: toHex(r.id), round: r.round, invite: INVITE, nodes: NODES, seed, order: 0, stakeLock });
const silent = async () => ({ ok: false, status: 404, headers: { get: () => null }, json: async () => ({}), text: async () => '{}' });

// THE PAGE'S OWN LIST OF RECORDS, from its source: every look walks keptRecords()
const page = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const src = /function keptRecords\(\) \{[\s\S]*?\n    \}/.exec(page)[0];
const pageRecords = (storage) => new Function('ARENACLIENT', 'vault', 'collectSeed', src + '; return keptRecords();')(PL, () => storage, () => seed).collectable;
/** One pass of the page's look: every open record looked at; answers the msat owed back, by round. */
async function pageLooks(storage, LockClient) {
  const owed = {};
  for (const rec of (PL.recordsToCollect(storage, { tabSeed: seed }).unanswered || [])) await PL.settleUnanswered(storage, { rec, client: new LockClient(), curve: pageCurve, now: () => Date.now() + 130000 });
  for (const r of pageRecords(storage).filter((x) => !x.done)) {
    const look = await PL.lookOwed({ round: r.round, roundId: JOINhex(r.roundIdHex), seed: r.seed, curve: pageCurve, nodes: r.nodes, fetcher: silent, client: new LockClient(), storage, order: 0, LockClient });
    owed[r.roundIdHex] = look.refundMsat;
  }
  return owed;
}
const JOINhex = (h) => Uint8Array.from(h.match(/../g), (x) => parseInt(x, 16));
/** The first press, its tab gone at `gone` (a predicate on the intent): the browser's storage as the tab left it. */
async function tabGone(fed, r, opts, gone) {
  const s = browser();
  press(s, lockClient(fed, opts), r).catch(() => {});
  for (let i = 0; i < 400; i++) {
    const k = [...s.m.keys()].find((x) => x.startsWith('arena.lock.intent.'));
    if (k && gone(JSON.parse(s.getItem(k)))) return browser(s.m);
    await new Promise((res) => setTimeout(res, 2));
  }
  throw new Error('the tab never got there');
}
/** Another round played in the reopened page, then the clock past every lock's expiry. */
async function playsOn(fed, storage) {
  const b = roundAt(3600000), made = await press(storage, lockClient(fed), b);
  await made.accepted;
  record(storage, b, made);
  chain.height += 1000;
  return b;
}

test('#7781 control: with the round\'s record there, the look brings the unanswered stake home after its expiry', async () => {
  const fed = new Map(), a = roundAt(0);
  const storage = await tabGone(fed, a, {}, (i) => !!i.txid);
  record(storage, a, null);
  const b = await playsOn(fed, storage), owed = await pageLooks(storage, lockClient(fed));
  assert.ok(owed[toHex(b.id)] > 0n, 'the round played after it is looked at');
  assert.ok(owed[toHex(a.id)] > 0n, 'and so is the first stake');
});
test('#7781 accepted, and the tab gone right after the answer: the stake comes home after another round', async () => {
  const fed = new Map(), a = roundAt(0);
  const storage = await tabGone(fed, a, {}, (i) => !!i.txid);
  assert.equal(fed.size, 1, 'the federation holds the first stake');
  const b = await playsOn(fed, storage), owed = await pageLooks(storage, lockClient(fed));
  assert.ok(owed[toHex(b.id)] > 0n, 'the look ran');
  assert.ok(owed[toHex(a.id)] > 0n, `the first stake is owed back; looked at: ${Object.keys(owed).length} round(s)`);
});
test('#7781 the answer came and the lock was kept, the tab gone before the page\'s record: the stake comes home', async () => {
  const fed = new Map(), a = roundAt(0), storage = browser();
  await (await press(storage, lockClient(fed), a)).accepted;
  const b = await playsOn(fed, storage), owed = await pageLooks(storage, lockClient(fed));
  assert.ok(owed[toHex(b.id)] > 0n, 'the look ran');
  assert.ok(owed[toHex(a.id)] > 0n, 'the first stake is owed back');
});

// THE PAGE'S OWN PASS, from its source: findTheRoundsOwed (its scan and the stakes with no record) and settleTheUnanswered, then the look and the collect.
const cut = (a, b) => { const i = page.indexOf(a), j = page.indexOf(b, i); assert.ok(i > 0 && j > i, a); return page.slice(i, j); };
const SCAN = cut('    const OWED_LOOKBACK_MS = 24 * 3600 * 1000;', '    // THE SAME SCAN, ASKED BY THE LIVE HARNESS');
const SETTLE = cut('    const unansweredPause = new Map();', '    async function lookThePayout() {');
const LOBBY = toHex(TEST_FEDERATION_ID), OTHER = b32(0x77), INVITE2 = 'fed11other' + 'q'.repeat(30);
const FED_OF = { [INVITE]: LOBBY, [INVITE2]: toHex(OTHER) };
/** The guardians of both federations: what they hold, what each was asked, what was taken back. `served`: the rounds a seat hands; `settled`: its settlements. */
function world() {
  const w = { feds: { [LOBBY]: new Map(), [toHex(OTHER)]: new Map() }, asked: [], back: [], down: new Set(), served: new Map(), settled: new Map() };
  const held = (fed, txid, i) => (w.feds[fed].get(txid) || [])[Number(i)] || null;
  w.Client = class {
    static async join(invite, fed) {
      w.asked.push(`${fed.slice(0, 4)} join`);
      if (FED_OF[invite] !== fed) throw new Error('the invite is of another federation');
      if (w.down.has(fed)) throw new Error('no guardian answers');
      return Object.assign(new w.Client(), { fed });
    }
    async balanceMsat() { return '5000000'; }
    async withdrawableMsat() { return '0'; }
    async lockStatus(txid, i) {
      w.asked.push(`${this.fed.slice(0, 4)} status`);
      const o = held(this.fed, txid, i);
      return JSON.stringify({ block_count: chain.height, stored: o ? { contract_id: o.computed_contract_id, blocks_left: Math.max(0, o.computed_expiration - chain.height) } : null });
    }
    async refund(txid, i) {
      await new Promise((ok) => setTimeout(ok, 20));
      const o = held(this.fed, txid, i);
      if (!o || o.computed_expiration > chain.height) return JSON.stringify({ accepted: false, stored_before: o ? {} : null, error: 'refused by the guardians' });
      w.feds[this.fed].get(txid)[Number(i)] = null;
      w.back.push({ fed: this.fed, txid, role: o.role, msat: o.amount_msat });
      return JSON.stringify({ accepted: true, stored_before: {}, balance_before: '0', balance_after: String(o.amount_msat), txid: 'ee'.repeat(32) });
    }
  };
  w.fetcher = signedSeats(async (url) => {
    const u = new URL(url), id = u.searchParams.get('id') || u.searchParams.get('round');
    const json = (j) => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => j, text: async () => JSON.stringify(j) });
    if (u.pathname.endsWith('/settled')) return json({ since: u.searchParams.get('since'), rounds: [...w.settled].map(([i, x]) => ({ id: i, state: 'ACCEPTED', madeMs: String(Date.now() - 60000), payouts: x.moved.payouts.map((p) => p.pk), refunds: [] })) });
    if (u.pathname.endsWith('/lock-settlement') && w.settled.has(id)) return json(w.settled.get(id));
    if (u.pathname.endsWith('/round') && w.served.has(id)) { const b = encodeRoundContract(w.served.get(id)); return { ok: true, status: 200, headers: { get: () => null }, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) }; }
    return silent();
  }).fetcher;
  return w;
}
const parsed = (v) => { try { return JSON.parse(v); } catch { return null; } };
const recordKeys = (storage, id) => [...storage.m.keys()].filter((k) => k.includes(id) && !k.startsWith('arena.lock') && (parsed(storage.getItem(k)) || {}).round);
const kept = (storage, id) => { const k = recordKeys(storage, id)[0]; return k ? parsed(storage.getItem(k)) : null; };
/** One visit of the page: `said` - the lines of its own log, `shown` - what it painted. */
async function visit(w, storage) {
  const before = globalThis.fetch; globalThis.fetch = w.fetcher;
  const out = { said: [], shown: 0, owed: {}, collected: {} };
  try {
    const ARENACLIENT = { ...PL, fetchRound: JOIN.fetchRound, toHex, fromHex: JOINhex, inviteFederationId: (i) => JOINhex(FED_OF[i]) };
    const window = { ARENA_CURVE: pageCurve, ARENA_OPR_IN_PLAY: () => false, ARENA_TRACK() {}, ARENA_LOCK_WASM: async () => ({ default: async () => {}, LockClient: w.Client }) };
    const names = { ARENACLIENT, vault: () => storage, collectSeed: () => seed, window, lookThePayout() {}, withRecordPhrase: (r, fn) => fn(), collectNote: (k, t) => out.said.push(t),
      paintHistory: () => { out.shown++; }, orderClear: async () => {}, backKey: (r) => r.roundIdHex + ':' + (Number(r.order) || 0), keptRecords: () => PL.recordsToCollect(storage, { tabSeed: seed }),
      roundWallet: async (r) => ({ LockClient: w.Client, client: await w.Client.join(r.invite, toHex(r.round.federationId)) }) };
    const at = new Function(...Object.keys(names), SCAN + SETTLE + '; return { findTheRoundsOwed, settleTheUnanswered };')(...Object.values(names));
    await at.findTheRoundsOwed({ nodes: NODES, federation: INVITE });
    await at.settleTheUnanswered(true);
    for (const r of PL.recordsToCollect(storage, { tabSeed: seed }).collectable.filter((x) => !x.done)) {
      const ask = { round: r.round, roundId: JOINhex(r.roundIdHex), seed: r.seed, curve: pageCurve, nodes: r.nodes, invite: r.invite, storage, order: r.order || 0, LockClient: w.Client };
      try {
        const client = await w.Client.join(r.invite, toHex(r.round.federationId));
        const look = await PL.lookOwed({ ...ask, client });
        out.owed[r.roundIdHex] = look;
        if (look.owedMsat > 0n) out.collected[r.roundIdHex] = await PL.collectIntoPlayerWallet({ ...ask, look });
      } catch (e) { out.said.push(String(e.message)); }
    }
  } finally { globalThis.fetch = before; }
  return out;
}
const rows = (storage, r) => PL.ledgerRows ? PL.ledgerRows(storage, toHex(r.round.federationId)).filter((x) => x.round === toHex(r.id) && x.kind === 'refund').length : null;
const age = (storage, r, ms) => { for (const [k, v] of [...storage.m]) { const j = k.includes(toHex(r.id)) && parsed(v); if (j) { for (const n of ['atMs', 'absentMs']) if (j[n]) j[n] -= ms; storage.m.set(k, JSON.stringify(j)); } } };
const strip = (storage, r) => { for (const k of recordKeys(storage, toHex(r.id))) storage.m.delete(k); };
/** A stake of an older page: its intent names the transaction, no record of the round; ten minutes old. */
async function lastWeeks(w, r, o = {}) {
  const s = await tabGone(w.feds[toHex(r.round.federationId)], r, o, (i) => !!i.txid);
  strip(s, r); age(s, r, 600000);
  assert.equal(kept(s, toHex(r.id)), null, 'no record of the round');
  return s;
}

test('#7781 1 ordinary round: the lock client is asked the same, and the round ends with one plain record', async () => {
  const seen = [];
  for (const collect of [true, false]) {
    const fed = new Map(), r = roundAt(0), storage = browser(), asked = [];
    const Base = lockClient(fed), L = class extends Base { static async join() { return new Proxy(new L(), { get: (t, k) => (typeof t[k] === 'function' ? (...a) => { asked.push(String(k)); return t[k](...a); } : t[k]) }); } };
    const ask = { round: r.round, roundId: r.id, invite: INVITE, seed, claimKey, playerPubkey: r.player, LockClient: L, storage, keep: true, federationId: r.round.federationId,
      ...(collect ? { collect: { invite: INVITE, nodes: NODES, seed, order: 0 } } : {}),
      stake: await JOIN.stakeFor({ ...r.round, id: r.id }, { signerNodes: [0x21, 0x22].map((x) => pageCurve.pointX(b32(x))), curve: pageCurve, random: (k) => new Uint8Array(k).fill(9), playerPubkey: r.player, needed: 2 }) };
    const made = await PL.lockStake(ask);
    record(storage, r, made); await made.accepted;
    const id = toHex(r.id);
    seen.push({ asked: asked.filter((k) => k !== 'then'), keys: [...storage.m.keys()].map((k) => k.replaceAll(id, 'R').replace(/^(arena\.ledger\.[^.]+)\..*/, '$1').replace(/\d{13}/g, 'T').replace(/[0-9a-f]{16,}/g, 'x')).sort(), marked: !!kept(storage, id).unanswered });
  }
  assert.ok(seen[0].asked.includes('lockSubmit'));
  assert.deepEqual(seen[0], seen[1]);
  assert.equal(seen[0].marked, false);
});
test('#7781 2 last week\'s stake, its round still handed or not: home after its expiry, once', async () => {
  for (const handed of [true, false]) {
    const w = world(), r = roundAt(handed ? 1000 : 2000), storage = await lastWeeks(w, r), id = toHex(r.id);
    if (handed) w.served.set(id, r.round);
    await visit(w, storage);
    assert.deepEqual(w.back, [], 'nothing before the expiry');
    chain.height += 1000;
    const v = await visit(w, storage);
    assert.deepEqual(w.back.map((b) => b.role).filter((x) => x === 'stake'), ['stake'], `handed ${handed}: ${v.said.join(' | ')}`);
    const n = w.back.length, h = rows(storage, r);
    await visit(w, storage); await visit(w, storage);
    assert.equal(w.back.length, n, 'the next looks send nothing');
    assert.equal(rows(storage, r), h, 'and write no second row');
  }
});
test('#7781 3 a stake of another federation: only that one is asked, and one that does not answer is tried again', async () => {
  const w = world(), r = roundAt(3000, OTHER), other = roundAt(4000, OTHER), storage = await lastWeeks(w, r), id = toHex(r.id), far = toHex(OTHER).slice(0, 4);
  w.served.set(id, r.round); chain.height += 1000;
  await visit(w, storage);
  assert.deepEqual([w.asked, kept(storage, id)], [[], null], 'no invite of it known here: left as it is, nobody asked');
  PL.saveCollect(storage, { roundIdHex: toHex(other.id), round: other.round, invite: INVITE2, nodes: NODES, seed, order: 0 });
  w.down.add(toHex(OTHER));
  const v = await visit(w, storage);
  assert.equal(kept(storage, id).unanswered, true, 'kept while its federation does not answer');
  assert.deepEqual([w.back, v.shown], [[], 0]);
  w.down.clear(); w.asked.length = 0;
  await visit(w, storage);
  assert.equal(w.back.filter((b) => b.role === 'stake' && b.fed === toHex(OTHER)).length, 1);
  assert.ok(w.asked.length && w.asked.every((a) => a.startsWith(far)), w.asked.join());
});
test('#7781 4 refused by the guardians: dropped with a log line, no word to the player', async () => {
  const w = world(), r = roundAt(5000), storage = browser();
  const Base = lockClient(w.feds[LOBBY], { accepts: false });
  const No = class extends Base { static async join() { return new No(); } async lockAccepted() { throw new Error('the federation did not accept the lock transaction: refused'); } };
  const made = await press(storage, No, r).catch((e) => e);
  if (made.accepted) await made.accepted.catch(() => {});
  await new Promise((ok) => setTimeout(ok, 50)); age(storage, r, 600000); w.served.set(toHex(r.id), r.round);
  const v = await visit(w, storage);
  assert.equal(kept(storage, toHex(r.id)), null, 'its record is gone');
  assert.ok(made instanceof Error || v.said.some((t) => /gone/.test(t)), v.said.join(' | '));
  assert.deepEqual([w.back, v.shown, PL.recordsToCollect(storage, { tabSeed: seed }).collectable], [[], 0, []]);
  await visit(w, storage);
  assert.equal(kept(storage, toHex(r.id)), null, 'and is not made again');
});
test('#7781 5 never arrived: kept, dropped only after two looks 24 h apart past its expiry; the intent stays, marked', async () => {
  const w = world(), r = roundAt(6000), storage = await lastWeeks(w, r, { accepts: false }), id = toHex(r.id);
  w.served.set(id, r.round);
  await visit(w, storage); age(storage, r, 25 * 3600000); await visit(w, storage);
  assert.ok(kept(storage, id).unanswered && !kept(storage, id).absentMs, 'before the expiry nothing is counted');
  chain.height += 1000;
  await visit(w, storage); await visit(w, storage);
  assert.ok(kept(storage, id).absentMs, 'the first look past the expiry is noted, a second right after drops nothing');
  age(storage, r, 25 * 3600000); await visit(w, storage);
  assert.equal(kept(storage, id), null);
  const k = [...storage.m.keys()].find((x) => x.startsWith('arena.lock.intent.' + id));
  assert.ok(k && JSON.parse(storage.getItem(k)).gone && JSON.parse(storage.getItem(k)).txid, 'the intent is there, marked');
  await visit(w, storage);
  assert.deepEqual([kept(storage, id), w.back], [null, []]);
});
test('#7781 6 nothing was submitted: no record left behind', async () => {
  const r = roundAt(7000), storage = browser(); let during = null;
  const Base = lockClient(new Map()), No = class extends Base { static async join() { return new No(); } async lockSubmit() { during = kept(storage, toHex(r.id)); throw new Error('not enough'); } };
  await assert.rejects(press(storage, No, r));
  assert.equal(during && during.unanswered, true, 'it was there while the stake went out');
  assert.equal(kept(storage, toHex(r.id)), null);
});
test('#7781 7 two tabs settle at the same time: one refund', async () => {
  for (const handed of [true, false]) {
    const w = world(), r = roundAt(handed ? 8000 : 8500), storage = await lastWeeks(w, r);
    if (handed) w.served.set(toHex(r.id), r.round);
    chain.height += 1000;
    await Promise.all([visit(w, storage), visit(w, storage)]);
    assert.equal(w.back.filter((b) => b.role === 'stake').length, 1);
    assert.ok(rows(storage, r) <= 1, 'one row in the history: ' + rows(storage, r));
  }
});
test('#7781 8 the same round opened again: no second stake, and its record stays', async () => {
  const w = world(), r = roundAt(9000), storage = browser();
  const made = await press(storage, lockClient(w.feds[LOBBY]), r); await made.accepted;
  await assert.rejects(press(storage, lockClient(w.feds[LOBBY]), r), /no second lock/);
  assert.equal(w.feds[LOBBY].size, 1);
  assert.equal(kept(storage, toHex(r.id)).unanswered, true, 'the refused second press leaves the first one\'s record');
});
test('#7781 9 the round counts the stake after all: its payout is collected as ever, no stake is taken back beside it', async () => {
  for (const [handed, won] of [[true, true], [true, false], [false, false]]) {
    const w = world(), r = roundAt(10000 + (handed ? 1 : 2) * 1000 + (won ? 1 : 0)), storage = await lastWeeks(w, r), id = toHex(r.id), fed = w.feds[LOBBY];
    // the settlement claimed the stake; a winner's payout stands at its outpoint
    const [[txid, outs]] = [...fed]; fed.set(txid, outs.map(() => null));
    const mine = toHex(refundKeyOf(r.player)), T = 'ab'.repeat(32), pk = won ? mine : '11'.repeat(32);
    fed.set(T, [{ role: 'payout', computed_contract_id: 'p', computed_expiration: 0, amount_msat: 1900000 }]);
    if (handed) { w.served.set(id, r.round); w.settled.set(id, { state: 'ACCEPTED', txid: T, moved: { payouts: [{ kind: 'qualifier', pk, msat: '1900000' }] } }); }
    chain.height += 1000;
    const a = await visit(w, storage); age(storage, r, 25 * 3600000); await visit(w, storage); await visit(w, storage);
    assert.deepEqual(w.back.map((b) => b.role), won ? ['payout'] : [], `handed ${handed}, won ${won}: ${a.said.join(' | ')}`);
    assert.ok(w.asked.some((x) => x.endsWith('status')), 'the guardians were asked');
  }
});
test('#7781 10 an unreadable record or a full store: the join goes on, and the log says it', async () => {
  const lines = [], was = console.warn; console.warn = (...a) => lines.push(a.join(' '));
  try {
    const r = roundAt(13000), full = browser(), set = full.setItem;
    full.setItem = (k, v) => { if (/"unanswered":true/.test(v)) throw Object.assign(new Error('full'), { name: 'QuotaExceededError' }); set(k, v); };
    const made = await press(full, lockClient(new Map()), r); await made.accepted;
    assert.ok(lines.some((l) => /#7781/.test(l)), 'said in the log');
  } finally { console.warn = was; }
  const w = world(), a = roundAt(14000), storage = await tabGone(w.feds[LOBBY], a, {}, (i) => !!i.txid), id = toHex(a.id);
  const key = [...storage.m.keys()].find((k) => k.includes(id) && /"unanswered":true/.test(storage.getItem(k)));
  storage.m.set(key, '{broken'); w.served.set(id, a.round);
  const b = roundAt(15000), made = await press(storage, lockClient(w.feds[LOBBY]), b); await made.accepted;
  assert.ok(made.outpoint, 'the next round is entered');
  assert.ok(made.outpoint, 'the next round is entered');
  age(storage, a, 600000); chain.height += 1000;
  await visit(w, storage);
  assert.equal(w.back.filter((x) => x.role === 'stake' && x.txid === [...w.feds[LOBBY].keys()][0]).length, 1, 'the stake under the unreadable record comes home too');
});

test('winnings are looked at before a stake without its answer, never beside it, and a look that fails does not hold it back', async () => {
  const vm = await import('node:vm');
  const page = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
  const i = page.indexOf('    async function lookTheMoney() {'), code = page.slice(i, page.indexOf('    async function lookThePayout() {', i)); assert.ok(i > 0);
  const run = async (set = {}) => {
    const did = [], box = { did, console: { error() {} }, performance: { now: () => 40000 }, window: {}, ARENACLIENT: { savedCollects() {} }, payoutAsking: false, payoutAskingSince: 0, rescanWanted: false, unansweredDue: () => [1],
      lookThePayout: async () => { did.push('winnings'); }, settleTheUnanswered: async () => { did.push('stake ' + box.payoutAsking); }, ...set };
    vm.runInNewContext(code + '; this.go = lookTheMoney;', box); await box.go(); assert.equal(box.payoutAsking, !!set.payoutAsking, 'given back'); return did;
  };
  assert.deepEqual(await run(), ['winnings', 'stake true']);
  assert.deepEqual(await run({ lookThePayout: async () => { throw new Error('x'); } }), ['stake true']);
  for (const set of [{ payoutAsking: true }, { rescanWanted: true }, { unansweredDue: () => [] }, { window: { ARENA_OPR_IN_PLAY: () => true } }]) assert.deepEqual(await run(set), ['winnings'], JSON.stringify(Object.keys(set)));
  assert.match(page, /setInterval\(lookTheMoney, 5000\);/);
  const scan = page.slice(page.indexOf('    async function findTheRoundsOwed('), page.indexOf('    window.ARENA_FIND_OWED ='));
  assert.ok(scan.indexOf('lookThePayout()') > 0 && scan.indexOf('lookThePayout()') < scan.indexOf('ARENACLIENT.noteStrayStakes('), 'the scan too');
});

// kanban #7782: ONE ROUND, ONE STAKE. The page's own step before a stake (from its source), then its lock step, over what an earlier try left behind.
const EARLIER = cut("        const whoseTry = { roundId: ARENACLIENT.fromHex(named.roundIdHex)", '        let keptEarly = ARENACLIENT.savedLock(');
/** `fn` in a tab of its own: a navigator lock manager that goes with the tab (null: a browser without one). */
async function inTab(fn, locks = true) {
  const was = Object.getOwnPropertyDescriptor(globalThis, 'navigator'), held = new Set();
  const request = async (name, opts, run) => { if (held.has(name)) return run(null); held.add(name); try { return await run({ name }); } finally { held.delete(name); } };
  Object.defineProperty(globalThis, 'navigator', { value: locks ? { locks: { request } } : {}, configurable: true, writable: true });
  try { return await fn(); } finally { if (was) Object.defineProperty(globalThis, 'navigator', was); else delete globalThis.navigator; }
}
/** The federation, the wallet's own log (tag -> answer) and what was paid. `now` is how the reopened page's client answers: `status`, `accepted` and `keptUnder` replace the honest answers. */
function bank() {
  const w = { fed: new Map(), log: new Map(), locks: [], paid: [], tags: true };
  w.client = ({ answers = true, accepts = true, status = null, accepted = null, keptUnder = null, tags = true, dies = null } = {}) => {
    const Base = lockClient(w.fed, { answers, accepts });
    const C = class extends Base {
      static async join() { return new C(); }
      async lockSubmit(...a) {
        w.paid.push(a[8]);
        if (dies) throw new Error(dies);
        const was = n, going = super.lockSubmit(...a), txid = (was + 1).toString(16).padStart(2, '0').repeat(32), exp = chain.height + a[6];
        const outputs = [{ out_idx: 0, role: 'stake', computed_contract_id: 's' + (was + 1), computed_expiration: exp, amount_msat: Number(a[1]) }];
        if (a[2]) outputs.push({ out_idx: 1, role: 'fee', computed_contract_id: 'f' + (was + 1), computed_expiration: exp, amount_msat: Number(a[3]) });
        if (tags) w.log.set(a[8], JSON.stringify({ operation: 'op' + (was + 1), txid, block_count_at_lock: chain.height, expiry_delta: a[6], with_fee: !!a[2], outputs, claim_pk: toHex(CLAIM) }));
        // what the wallet's own submission state keeps, with or without a tag
        w.locks.unshift({ refund: a[5], operation: 'op' + (was + 1), txid, outputs: outputs.map((o) => ({ ...o, claim_pk: toHex(CLAIM) })) });
        return going;
      }
      async lockStatus(...a) { return status ? status() : super.lockStatus(...a); }
      async lockAccepted(s) { return accepted ? accepted(s) : super.lockAccepted(s); }
    };
    if (accepted === 'none') Object.defineProperty(C.prototype, 'lockAccepted', { value: undefined });
    if (tags) C.prototype.lockKeptUnder = async (tag) => (keptUnder ? keptUnder(tag) : w.log.get(tag) || 'null');
    if (tags) C.prototype.locksByRefundKey = async (pk) => JSON.stringify(w.locks.filter((l) => l.refund === pk).map(({ refund, ...l }) => l));
    return C;
  };
  return w;
}
const intentOf = (storage, r) => { const k = [...storage.m.keys()].find((x) => x.startsWith('arena.lock.intent.' + toHex(r.id))); return k ? parsed(storage.getItem(k)) : null; };
/** An earlier try whose tab went at `gone`; three minutes ago. */
async function earlierTry(w, r, opts, gone) {
  const s = await inTab(async () => {
    const s = browser();
    press(s, w.client(opts), r).catch(() => {});
    for (let i = 0; i < 400; i++) { const it = intentOf(s, r); if (it && w.paid.length && gone(it)) return browser(s.m); await new Promise((ok) => setTimeout(ok, 2)); }
    throw new Error('the tab never got there');
  });
  age(s, r, 180000);
  return s;
}
const named = (i) => !!i.txid, unnamed = (i) => i.submitting && !i.txid;
/** PLAY in the reopened page: its step before a stake, then the kept lock used or a new one made. Answers how it went. */
async function plays(storage, Client, r) {
  const window = { ARENA_LOCK_WASM: async () => ({ default: async () => {}, LockClient: Client }) };
  const names = { ARENACLIENT: { ...PL, fromHex: JOINhex }, vault: () => storage, seed, window, player: { pubkey: r.player }, named: { round: r.round, roundIdHex: toHex(r.id), federation: INVITE }, console: { log() {}, error() {} } };
  const on = await new Function(...Object.keys(names), `return (async () => { ${EARLIER}; return true; })();`)(...Object.values(names));
  if (!on) return { refused: window.ARENA_JOIN_REFUSED };
  const kept = PL.savedLock(storage, { roundId: r.id, playerPubkey: r.player }), use = PL.keptLockUse(kept, { entry: null, beforeStart: true, beforeClose: true }).use;
  if (use !== 'new') return { use, txid: toHex(kept.lock.outpoint.txid), kept };
  try { const made = await press(storage, Client, r); await made.accepted; return { use: 'new', txid: toHex(made.outpoint.txid) }; } catch (e) { return { refused: String(e.message) }; }
}
const CHECKED = /still being checked: no second stake is sent and nothing is paid now/;
const UNFINISHED = /An earlier try to pay for this round did not finish, so this browser does not pay for it again\. Nothing new was paid\. Every other round is open to you\.$/;
/** Neither the page's step nor the lock step itself pays, however often; what the first try left stays. */
async function neverPaysAgain(w, storage, Client, r, words = CHECKED) {
  const before = w.paid.length, was = intentOf(storage, r);
  const a = await inTab(() => plays(storage, Client, r)); assert.match(String(a.refused), words);
  await assert.rejects(inTab(() => press(storage, Client, r)), words);
  assert.equal(w.paid.length, before, 'nothing more was paid');
  const now = intentOf(storage, r);
  assert.deepEqual([now.txid, now.submitTag, now.preimage, !!now.failed, !!now.gone], [was.txid, was.submitTag, was.preimage, false, false], 'the first try is still named');
}
const REFUSED = async () => { throw new Error('the federation did not accept the lock transaction: refused'); };
const absent = () => JSON.stringify({ block_count: chain.height, stored: null });

test('#7782 1 an earlier try the federation holds: the join goes on with that stake, one payment in all', async () => {
  for (const [at, o] of [['stored', {}], ['accepted, its outpoint not listed yet', { status: absent }]]) {
    const w = bank(), r = roundAt(20000), storage = await earlierTry(w, r, {}, named), was = intentOf(storage, r);
    const p = await inTab(() => plays(storage, w.client(o), r));
    assert.deepEqual([p.refused, p.use, p.txid, w.paid.length], [undefined, 'reuse', was.txid, 1], at);
    assert.equal(toHex(p.kept.stake.preimage), was.preimage, 'its own stake, not a new one');
    assert.deepEqual([p.kept.state, toHex(p.kept.lock.fields.claimPk), !!p.kept.lock.feeLock], ['accepted', toHex(CLAIM), was.outputs.length > 1]);
    assert.deepEqual([(await inTab(() => plays(storage, w.client(), r))).txid, w.paid.length], [was.txid, 1], 'and again on the next PLAY');
    await assert.rejects(inTab(() => press(storage, w.client(), r)), /already accepted/);
  }
});
test('#7782 2 held, and the lock step is reached all the same: it pays nothing and the next PLAY goes on with the stake', async () => {
  const w = bank(), r = roundAt(21000), storage = await earlierTry(w, r, {}, named), txid = intentOf(storage, r).txid;
  await assert.rejects(inTab(() => press(storage, w.client(), r)), /already went out and the federation holds it: no second stake/);
  const p = await inTab(() => plays(storage, w.client(), r));
  assert.deepEqual([p.use, p.txid, w.paid.length], ['reuse', txid, 1]);
});
test('#7782 3 an earlier try refused for good: a new stake, the refused one still named', async () => {
  for (const direct of [false, true]) {
    const w = bank(), r = roundAt(22000 + (direct ? 500 : 0)), storage = await earlierTry(w, r, { accepts: false }, named), first = intentOf(storage, r).txid;
    let asked = 0; const accepted = async (s) => (JSON.parse(s).txid === first ? (asked++, REFUSED()) : JSON.stringify({ stake: { ids_match: true, ...JSON.parse(s).outputs[0], txid: JSON.parse(s).txid, stored_contract_id: JSON.parse(s).outputs[0].computed_contract_id, stored_expiration: JSON.parse(s).outputs[0].computed_expiration }, fee: JSON.parse(s).with_fee ? { ids_match: true, ...JSON.parse(s).outputs[1], txid: JSON.parse(s).txid, stored_contract_id: JSON.parse(s).outputs[1].computed_contract_id, stored_expiration: JSON.parse(s).outputs[1].computed_expiration } : null, donations: [] }));
    const C = w.client({ accepted });
    const p = direct ? await inTab(async () => { const m = await press(storage, C, r); await m.accepted; return { txid: toHex(m.outpoint.txid) }; }) : await inTab(() => plays(storage, C, r));
    assert.equal(p.refused, undefined); assert.ok(asked >= 1, 'the guardians were asked');
    assert.notEqual(p.txid, first); assert.deepEqual([w.paid.length, w.fed.size], [2, 1]);
    assert.ok([...storage.m].some(([k, v]) => k.startsWith('arena.lock.orphan.') && v.includes(first)));
  }
});
test('#7782 4 no answer, not known or an error: refused as still being checked, nothing paid', async () => {
  const cases = { 'the read throws': { status: () => { throw new Error('no guardian answers'); } }, 'the read is no answer': { status: () => 'x' },
    'not stored, the guardians never say': { status: absent, accepted: () => new Promise(() => {}) },
    'not stored, their answer an error': { status: absent, accepted: async () => { throw new Error('the connection was lost'); } },
    'not stored, a client that cannot ask them': { status: absent, accepted: 'none' } };
  for (const [name, o] of Object.entries(cases)) {
    const w = bank(), r = roundAt(23000), storage = await earlierTry(w, r, {}, named), txid = intentOf(storage, r).txid;
    await neverPaysAgain(w, storage, w.client(o), r).catch((e) => { e.message = `${name}: ${e.message}`; throw e; });
    const p = await inTab(() => plays(storage, w.client(), r));
    assert.deepEqual([p.use, p.txid, w.paid.length], ['reuse', txid, 1], `${name}: held once the federation answers`);
  }
});
test('#7782 5 an earlier try without a transaction: never a second stake, also when the wallet answers null', async () => {
  const cases = { 'null': () => 'null', 'throws': () => { throw new Error('closed'); }, 'no transaction in it': () => '{}', 'unreadable': () => 'x' };
  for (const [name, keptUnder] of Object.entries(cases)) for (const witness of [false, true]) {
    const w = bank(), r = roundAt(24000), storage = await earlierTry(w, r, { answers: false }, unnamed);
    if (witness) {   // the wallet's log as it was at the submission, the tag's row not in it
      const row = '2c' + '5a'.repeat(32), k = [...storage.m.keys()].find((x) => x.startsWith('arena.lock.intent.' + toHex(r.id)));
      PL.walletStoreFor(storage, r.round.federationId, PL.walletSecretFor(seed, r.round.federationId)).put(row, '00');
      storage.setItem(k, JSON.stringify({ ...JSON.parse(storage.getItem(k)), log: row }));
    }
    w.locks = [];   // nor does it name one for the round's refund key
    await neverPaysAgain(w, storage, w.client({ keptUnder }), r, name === 'null' || name === 'no transaction in it' ? UNFINISHED : CHECKED).catch((e) => { e.message = `${name}, witness ${witness}: ${e.message}`; throw e; });
    assert.equal(w.paid.length, 1);
  }
});
test('#7782 6 no transaction in this browser, but the wallet names the stake: it is taken as this round\'s', async () => {
  const w = bank(), r = roundAt(25000), storage = await earlierTry(w, r, { answers: false }, unnamed), txid = [...w.fed.keys()][0];
  strip(storage, r);
  assert.deepEqual([intentOf(storage, r).txid, kept(storage, toHex(r.id))], [null, null]);
  const p = await inTab(() => plays(storage, w.client(), r));
  assert.deepEqual([p.refused, p.use, p.txid, w.paid.length], [undefined, 'reuse', txid, 1]);
});
test('#7782 7 PLAY pressed twice quickly: one stake, with and without an earlier try, with and without navigator locks', async () => {
  for (const locks of [true, false]) {
    const a = bank(), ra = roundAt(26000), sa = browser(), A = a.client();
    const two = await inTab(() => Promise.all([plays(sa, A, ra), plays(sa, A, ra)]), locks);
    assert.equal(a.paid.length, 1, `fresh, locks ${locks}`); assert.equal(two.filter((x) => x.use === 'new').length, 1); assert.match(two.find((x) => x.refused).refused, /another tab is locking/);
    const b = bank(), rb = roundAt(27000), sb = await earlierTry(b, rb, {}, named), B = b.client(), txid = intentOf(sb, rb).txid;
    const over = await inTab(() => Promise.all([plays(sb, B, rb), plays(sb, B, rb)]), locks);
    assert.equal(b.paid.length, 1, `over a held one, locks ${locks}`);
    assert.ok(over.some((x) => x.txid === txid) && over.every((x) => x.txid === txid || x.refused), JSON.stringify(over.map((x) => x.refused || x.use)));
    assert.deepEqual([(await inTab(() => plays(sb, B, rb), locks)).txid, b.paid.length], [txid, 1]);
  }
});
test('#7782 8 a lock client of today, without the new call: an ordinary round as before; an earlier try is held, or refused by name', async () => {
  const w = bank(), r = roundAt(28000), Old = w.client({ tags: false });
  assert.equal(typeof new Old().lockKeptUnder, 'undefined');
  assert.deepEqual([(await inTab(() => plays(browser(), Old, r))).use, w.paid.length], ['new', 1]);
  const h = bank(), rh = roundAt(29000), sh = await earlierTry(h, rh, { tags: false }, named), txid = intentOf(sh, rh).txid;
  const p = await inTab(() => plays(sh, h.client({ tags: false }), rh));
  assert.deepEqual([p.refused, p.use, p.txid, h.paid.length], [undefined, 'reuse', txid, 1]);
  const u = bank(), ru = roundAt(30000), su = await earlierTry(u, ru, { tags: false, answers: false }, unnamed);
  await neverPaysAgain(u, su, u.client({ tags: false }), ru, UNFINISHED);
  // its throw before anything went out: the next PLAY pays, as before
  const t = bank(), rt = roundAt(31000), st = browser();
  assert.match((await inTab(() => plays(st, t.client({ tags: false, dies: 'not enough' }), rt))).refused, /not enough/);
  assert.equal((await inTab(() => plays(st, t.client({ tags: false }), rt))).use, 'new');
});
test('#7782 9 an earlier try of another round does not matter, and is left as it is', async () => {
  const w = bank(), a = roundAt(32000), b = roundAt(3700000), storage = await earlierTry(w, a, { answers: false }, unnamed), was = JSON.stringify(intentOf(storage, a));
  const p = await inTab(() => plays(storage, w.client({ keptUnder: () => 'null' }), b));
  assert.deepEqual([p.refused, p.use, w.paid.length], [undefined, 'new', 2]);
  assert.equal(JSON.stringify(intentOf(storage, a)), was);
});

// ---- a KEPT stake that is slow (kanban #7789): refused only by the guardians' final word on it
const never = () => new Promise(() => {}), refusedForGood = async () => { throw new Error('the guardians did not accept the lock transaction: spent inputs'); };
/** A stake sent, its tab reloaded before the guardians answered: the record is kept as submitted. */
async function keptAndOpen(w, r) {
  const s = browser(); await inTab(() => press(s, w.client({ accepted: never }), r));
  const who = { roundId: r.id, playerPubkey: r.player }; assert.equal(PL.keptLockUse(PL.savedLock(s, who)).use, 'check');
  return { s, who, txid: toHex(PL.savedLock(s, who).lock.outpoint.txid) };
}
const reads = (s, who, C, o = {}) => PL.reconcileKeptLock(s, { ...who, client: new C(), waitMs: 5, limitMs: 200, ...o });
test('#7789 1 not stored and no word from the guardians: still being checked, no second stake; accepted later, it is this round\'s stake', async () => {
  const w = bank(), r = roundAt(41000), { s, who, txid } = await keptAndOpen(w, r);
  for (const accepted of [never, async () => { throw new Error('the connection was lost'); }, 'none']) {
    await assert.rejects(reads(s, who, w.client({ status: absent, accepted })), CHECKED);
    assert.equal(PL.savedLock(s, who).state, 'submitted');
    await inTab(() => press(s, w.client(), r)).catch(() => {}); assert.equal(w.paid.length, 1);
  }
  const at = await reads(s, who, w.client());
  assert.deepEqual([at.state, toHex(at.lock.outpoint.txid), PL.keptLockUse(at).use, w.paid.length], ['accepted', txid, 'reuse', 1]);
});
test('#7789 2 the guardians\' final refusal, at once or late: refused, the next PLAY pays one new stake', async () => {
  for (const ms of [0, 60]) {
    const w = bank(), r = roundAt(42000 + ms), { s, who } = await keptAndOpen(w, r);
    const at = await reads(s, who, w.client({ status: absent, accepted: async () => { await new Promise((go) => setTimeout(go, ms)); return refusedForGood(); } }));
    assert.deepEqual([at.state, PL.keptLockUse(at).use], ['refused', 'new']);
    await inTab(() => press(s, w.client(), r)); assert.equal(w.paid.length, 2);
  }
});
test('#7789 3 a slow line: "not stored" for many reads, then accepted by their word or stored: waited for in one PLAY; a stored one takes one read', async () => {
  const slow = (ms, v) => new Promise((go) => setTimeout(() => go(v), ms));
  let n = 0; const cases = { word: { status: absent, accepted: () => slow(80, '{}') }, stored: { status: () => (++n < 10 ? absent() : JSON.stringify({ stored: { contract_id: 's' } })), accepted: never },
    'a read that hangs': { status: never, accepted: () => slow(80, '{}') } };
  for (const [name, o] of Object.entries(cases)) {
    const w = bank(), r = roundAt(43000 + name.length), { s, who } = await keptAndOpen(w, r), at = await reads(s, who, w.client(o), { limitMs: 5000 });
    assert.deepEqual([at.state, w.paid.length], ['accepted', 1], name);
  }
  let once = 0; const w = bank(), r = roundAt(43500), { s, who } = await keptAndOpen(w, r);
  await reads(s, who, w.client({ status: () => { once += 1; return JSON.stringify({ stored: { contract_id: 's' } }); }, accepted: never })); assert.equal(once, 1);
});
test('#7789 4 the word that comes after the PLAY gave up is written down; "refused" kept by an older page from its reads is asked again', async () => {
  const w = bank(), r = roundAt(44000), { s, who } = await keptAndOpen(w, r); let say;
  await assert.rejects(reads(s, who, w.client({ status: absent, accepted: () => new Promise((_, no) => { say = no; }) })), CHECKED);
  say(new Error('the guardians did not accept the lock transaction: x')); await new Promise((go) => setTimeout(go, 20)); assert.equal(PL.savedLock(s, who).state, 'refused');
  const w2 = bank(), r2 = roundAt(45000), b = await keptAndOpen(w2, r2), k = [...b.s.m.keys()].find((x) => x.startsWith('arena.lock.saved.'));
  b.s.setItem(k, JSON.stringify({ ...JSON.parse(b.s.getItem(k)), state: 'refused', refusedMs: 1, readFrom: 'lockStatus' }));
  assert.equal(PL.keptLockUse(PL.savedLock(b.s, b.who)).use, 'check');
  await inTab(() => press(b.s, w2.client(), r2)).catch(() => {}); assert.equal(w2.paid.length, 1);
  assert.equal((await reads(b.s, b.who, w2.client())).state, 'accepted');
});
test('#7789 5 the page says it in these words, also on the line of a game that shows its own', () => {
  const html = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
  const from = html.indexOf('const refusedWords = (why) => {'), to = html.indexOf('if (/^the window closed /i.test(w))', from);
  const words = new Function(`${html.slice(from, to)} return 'other'; }; return refusedWords;`)();
  assert.match(words('your earlier stake for this round is still being checked: no second stake is sent and nothing is paid now. Try again in a moment'), /^Your earlier stake for this round is still being checked: .* Try again in a moment\.$/);
  assert.equal(words('anything else'), 'other');
  assert.match(html, /still being checked\/\.test\(String\(e && e\.message\)\) \? String\(e\.message\)/);
});

// ---- a stake no record of this browser names (kanban #7782): the page's look asks the player's own wallet
for (const [name, tags] of [['by its tag', true], ['sent by an older client, by the round\'s refund key', false]])
  test(`#7782 10 the tab closed before the transaction was written, the round never played again: found ${name}, and home after its expiry`, async () => {
    const w = bank(), r = roundAt(tags ? 51000 : 52000), storage = await earlierTry(w, r, { answers: false, tags }, unnamed), id = toHex(r.id);
    const Client = w.client(), txid = [...w.fed.keys()][0], federation = toHex(r.round.federationId);
    const rec = PL.recordsToCollect(storage, { tabSeed: seed }).unanswered[0]; assert.ok(rec, 'the record was written at the submission');
    const reads = { lockStatus: (t, i) => new Client().lockStatus(t, i) };   // as the page's look: a client that only reads
    let opened = 0;
    const look = (own) => PL.settleUnanswered(storage, { rec, client: reads, ownWallet: async () => { opened++; return own; }, federation, curve: pageCurve });
    assert.equal(await PL.settleUnanswered(storage, { rec, client: reads, ownWallet: async () => new Client(), federation: 'ab'.repeat(32), curve: pageCurve }), 'other');
    assert.equal(intentOf(storage, r).txid, null, 'a wallet of another federation is not asked');
    assert.equal(await look({ lockKeptUnder: async () => { throw new Error('closed'); } }), 'unnamed');
    assert.equal(await look(new Client()), 'held', 'asked again after a wallet that could not say');
    assert.equal(opened, 2);
    const it = intentOf(storage, r);
    assert.deepEqual([it.txid, it.outputs.length > 0, it.claimPk], [txid, true, toHex(CLAIM)]);
    assert.ok(pageRecords(storage).some((x) => x.roundIdHex === id && !x.done), 'a record like any other from now on');
    assert.ok(!((await pageLooks(storage, Client))[id] > 0n), 'not before its expiry');
    chain.height += 1000;
    assert.ok((await pageLooks(storage, Client))[id] > 0n, 'owed back after it');
    assert.equal(w.paid.length, 1);
  });
test('#7782 11 a wallet that knows no such stake: nothing is named, and it is not asked again the same day', async () => {
  const w = bank(), r = roundAt(53000), storage = await earlierTry(w, r, { answers: false }, unnamed), Client = w.client();
  w.log.clear(); w.locks.length = 0;
  let opened = 0;
  const look = (later) => PL.settleUnanswered(storage, { rec: PL.recordsToCollect(storage, { tabSeed: seed }).unanswered[0], client: new Client(), ownWallet: async () => { opened++; return new Client(); },
    federation: toHex(r.round.federationId), curve: pageCurve, now: () => Date.now() + later });
  assert.deepEqual([await look(0), await look(3600000), opened], ['unnamed', 'unnamed', 1]);
  assert.deepEqual([await look(25 * 3600000), opened], ['unnamed', 2]);
});
test('#7782 12 the same stake with no record of its round: the record is written, a tab still at it is left alone', async () => {
  const w = bank(), r = roundAt(54000), storage = await earlierTry(w, r, { answers: false }, unnamed);
  strip(storage, r);
  const ask = { seeds: [seed], curve: pageCurve, invite: INVITE, federationId: r.round.federationId, nodes: NODES, readRound: async () => r.round };
  assert.equal(await PL.noteStrayStakes(storage, { ...ask, now: () => Date.now() - 170000 }), 0);
  assert.equal(await PL.noteStrayStakes(storage, ask), 1);
  assert.equal(await PL.settleUnanswered(storage, { rec: PL.recordsToCollect(storage, { tabSeed: seed }).unanswered[0], client: new (w.client())(), federation: toHex(r.round.federationId), curve: pageCurve }), 'held');
});

// ---- what paying says when it goes wrong (kanban #7782, F2 to F6)
const opRow = (storage, r) => PL.walletStoreFor(storage, r.round.federationId, PL.walletSecretFor(seed, r.round.federationId)).put('2c' + '5a'.repeat(32), '00');
test('#7782 F5 a question that never ends: PLAY ends after 30 s as still being checked; a late answer leaves a newer try as it is', async () => {
  const w = bank(), r = roundAt(81000), storage = await earlierTry(w, r, {}, named), from = Date.now();
  const p = await inTab(() => plays(storage, w.client({ status: never }), r));
  assert.match(String(p.refused), CHECKED); assert.ok(Date.now() - from >= 29000, 'it was waited for');
  const w2 = bank(), r2 = roundAt(82000), s2 = await earlierTry(w2, r2, { answers: false }, unnamed), said = w2.log.get(intentOf(s2, r2).submitTag);
  let answer; const slow = new Promise((ok) => { answer = ok; }), asks = [];
  const p2 = inTab(() => plays(s2, w2.client({ keptUnder: (tag) => { asks.push(tag); return slow; } }), r2));
  for (let i = 0; i < 400 && !asks.length; i++) await new Promise((ok) => setTimeout(ok, 5));
  assert.equal(asks.length, 1);
  const k = [...s2.m.keys()].find((x) => x.startsWith('arena.lock.intent.' + toHex(r2.id))), newer = JSON.stringify({ ...intentOf(s2, r2), atMs: 5, submitTag: 'newer' });
  s2.setItem(k, newer); answer(said);
  assert.match(String((await p2).refused), CHECKED);
  assert.equal(s2.getItem(k), newer, 'the newer try is untouched');
});
for (const witness of [true, false]) test(`#7782 F4 the payment throws before it went out, ${witness ? 'with' : 'without'} an operation in the wallet: the next PLAY pays; one the wallet names is kept`, async () => {
  const w = bank(), r = roundAt(witness ? 83000 : 84000), storage = browser(); if (witness) opRow(storage, r);
  assert.match((await inTab(() => plays(storage, w.client({ dies: 'insufficient funds' }), r))).refused, /insufficient funds/);
  assert.ok(intentOf(storage, r).failed);
  assert.equal((await inTab(() => plays(storage, w.client(), r))).use, 'new');
  const h = bank(), rh = roundAt(witness ? 85000 : 86000), sh = browser(); if (witness) opRow(sh, rh);
  const C = h.client(), D = class extends C { static async join() { return new D(); } async lockSubmit(...a) { await super.lockSubmit(...a); throw new Error('the store is full'); } };
  assert.match((await inTab(() => plays(sh, D, rh))).refused, /the store is full/);
  const it = intentOf(sh, rh); assert.ok(it.txid && !it.failed, 'kept, with its transaction');
  age(sh, rh, 180000);
  assert.deepEqual([(await inTab(() => plays(sh, h.client(), rh))).txid, h.paid.length], [it.txid, 1]);
  // a wallet that cannot say: kept, no second stake
  const u = bank(), ru = roundAt(witness ? 87000 : 88000), su = browser(); if (witness) opRow(su, ru);
  await inTab(() => plays(su, u.client({ dies: 'closed', keptUnder: () => { throw new Error('closed'); } }), ru));
  assert.ok(intentOf(su, ru).submitting && !intentOf(su, ru).failed);
});
test('#7782 F3 the first stake refused for good and the second try throws before it went out: a new stake, the refused one still named', async () => {
  const w = bank(), r = roundAt(89000), storage = browser(); opRow(storage, r);
  let submits = 0; const C = w.client({ accepted: async () => { throw new Error('the guardians did not accept the lock transaction: The note is already spent'); } });
  const D = class extends C { static async join() { return new D(); } async lockSubmit(...a) { if (++submits > 1) throw new Error('no guardian answers'); return super.lockSubmit(...a); } };
  await inTab(async () => { const m = await press(storage, D, r); await m.accepted; }).catch(() => {});
  assert.equal(submits, 2, 'the second try was reached');
  const it = intentOf(storage, r); assert.ok(it.failed && it.refused.length === 1);
  assert.equal((await inTab(() => plays(storage, w.client(), r))).use, 'new');
  assert.ok([...storage.m].some(([k, v]) => k.startsWith('arena.lock.orphan.' + toHex(r.id)) && v.includes(it.refused[0].txid)));
});
test('#7782 F2 the tile passes over a round this browser may not pay for, and plays the next', async () => {
  const w = bank(), r = roundAt(90000), storage = await earlierTry(w, r, { answers: false }, unnamed), id = toHex(r.id);
  const pick = () => {
    const window = { ARENA_CURVE: pageCurve, ARENA_LOBBY_ROWS: [id, 'ab'.repeat(32)].map((x) => ({ id: x, joinable: true, free: false, entryCloseMs: Date.now() + 600000, contract: { gameId: r.round.gameId } })) };
    const at = page.indexOf('      const openRows = () => ['), line = page.slice(at, page.indexOf(';\n', at) + 1);
    const names = { window, ARENACLIENT: { ...PL, toHex }, vault: () => storage, collectSeed: () => seed, ids: new Set([toHex(r.round.gameId)]), id: toHex(r.round.gameId), rowHosted: () => true, headToHead: false, entersInGame: false, tileFrames: false, freeOffered: false, market: false, left: new Map() };
    return new Function(...Object.keys(names), cut('    let stakeClosed = new Set();', '    window.ARENA_PAID_PICK = (wanted,') + line + '; return openRows().map((x) => x.id);')(...Object.values(names));
  };
  assert.deepEqual(pick(), [id, 'ab'.repeat(32)], 'before the answer it is offered: the stake may be taken up');
  w.locks = [];
  assert.match(String((await inTab(() => plays(storage, w.client({ keptUnder: () => 'null' }), r))).refused), UNFINISHED);
  assert.deepEqual(pick(), ['ab'.repeat(32)]);
  assert.deepEqual([...PL.roundsNotPaidAgain(storage, { seed: b32(0x52), curve: pageCurve })], [], 'another player of this browser may');
  assert.match(page, /if \(\/\^An earlier try to pay for this round \/\.test\(w\)\) return w;/);
});
test('#7782 F6 done written by an older page, then the stake proves held: the record is open again', async () => {
  const w = bank(), r = roundAt(91000), storage = await earlierTry(w, r, {}, named), id = toHex(r.id);
  assert.equal(PL.markCollectDone(storage, id, { payout: 'nothing', stake: null }, seed, 0), true);
  const rec = PL.recordsToCollect(storage, { tabSeed: seed }).unanswered[0], C = w.client();
  assert.equal(await PL.settleUnanswered(storage, { rec, client: new C(), federation: toHex(r.round.federationId), curve: pageCurve }), 'held');
  assert.ok(!kept(storage, id).done);
});

test('#7782 the only open round is closed for this browser: the tile says so and does not say "try again"', async () => {
  const vm = await import('node:vm'), page = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
  const i = page.indexOf('      const noRoundWords = () =>'), code = page.slice(i, page.indexOf('      let unready = false;', i)); assert.ok(i > 0);
  const say = (rows, closed) => { const box = { ids: new Set(['g']), ARENACLIENT: { toHex: (x) => x }, window: { ARENA_LOBBY_ROWS: rows, ARENA_STAKE_CLOSED: (r) => closed.includes(r.id) } }; return vm.runInNewContext(code + '; noRoundWords();', box); };
  const row = (id, gameId = 'g', joinable = true) => ({ id, joinable, contract: { gameId } });
  assert.match(say([row('a')], ['a']), /not paid again\. The next round is open to you\.$/);
  for (const [rows, closed] of [[[], []], [[row('a')], []], [[row('a', 'other')], ['a']], [[row('a', 'g', false)], ['a']]]) assert.equal(say(rows, closed), 'No round opened. Tap to try again.');
});
