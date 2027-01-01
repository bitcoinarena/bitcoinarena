// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7781: a stake whose tab closed around the lock's answer is looked at by the page's own look, whatever is played next.
import './held-games-3967.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as PL from '../src/page-lock.js';
import * as JOIN from '../src/join.js';
import { refusalParts, stakesOf, stakeWords } from '../src/stakes.js';
import { stakesTold } from '../src/kept-press.js';
import { pageCurve } from '../src/page-curve.js';
import { startPocketLobby, keepPocketSeed } from '../src/pocket-lobby.js';
import { nameLeftLocks } from '../src/left-locks.js';
import { TRUCK_V3_CONFIG_HASH, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { MIN_ENTRY_WINDOW_MS } from '../../arena-protocol/src/constants.js';
import { roundId, encodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { refundKeyOf } from '../../arena-protocol/src/stake-lock.js';
import { arenaLockContractId, arenaLockFieldsFromJson } from '../../arena-protocol/src/arena-lock.js';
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
const roundAt = (laterMs, federationId = TEST_FEDERATION_ID, more = {}) => {
  const now = BigInt(Date.now() + laterMs);
  const round = { networkId: NETWORK_ID_REGTEST, configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 1, gameVerifySlots: 2, settlementSlots: 2,
    gameId: NEXTBLOCK_GAME_ID, simCoreHash: CORE_HASH, startTimeMs: now + MIN_ENTRY_WINDOW_MS, entryCloseMs: now + MIN_ENTRY_WINDOW_MS + 600000n,
    objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId,
    stakeExpiryBlocks: 144, publicationRelays: ['http://127.0.0.1:9'], donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000,
    censusRoot: b32(2), committeeTimeMs: now - 1000n, randomnessRule: 'bitcoin-block-hash', stakeMsat: 1000000n,
    bondMinSats: 50000n, blockTicks: BLOCK_TICKS, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
    timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [b32(0x31), b32(0x32)], ...more };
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
/** The two numbers lock_accepted_inner of the lock client wants of a stock submission, as it says it. */
const wantsBlocks = (s) => { if (!Number.isInteger(s.block_count_at_lock)) throw new Error('no block count'); if (!Number.isInteger(s.expiry_delta)) throw new Error('no expiry delta'); };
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
      wantsBlocks(s);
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
let FRAMED = false;   // the round's key is the wallet frame's (kanban #7924)
const press = async (storage, LockClient, r, kept = null) => PL.lockStake({ press: kept, round: r.round, roundId: r.id, invite: INVITE, seed, claimKey, playerPubkey: r.player, LockClient, storage,
  keep: true, federationId: r.round.federationId, collect: { invite: INVITE, nodes: NODES, seed, order: 0, framed: FRAMED },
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
    // the ids before the times: about one player key in 200 has 13 digits in a row (kanban #8422)
    seen.push({ asked: asked.filter((k) => k !== 'then'), keys: [...storage.m.keys()].map((k) => k.replaceAll(id, 'R').replace(/^(arena\.ledger\.[^.]+)\..*/, '$1').replace(/[0-9a-f]{16,}/g, 'x').replace(/\d{13}/g, 'T')).sort(), marked: !!kept(storage, id).unanswered });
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
  const Base = lockClient(new Map()), No = class extends Base { static async join() { return new No(); } async lockSubmit() { during = kept(storage, toHex(r.id)); throw new Error('insufficient funds'); } };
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
const EARLIER = cut('      const ownKeys = {}, stakes = ', '      let back = noPress || beside ');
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
async function earlierTry(w, r, opts, gone, used = false) {
  const s = await inTab(async () => {
    const s = browser(); if (used) opRow(s, r);   // a used wallet: the intent names a row of its log as witness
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
  const window = { ARENA_CURVE: pageCurve, ARENA_LOCK_WASM: async () => ({ default: async () => {}, LockClient: Client }) };
  let ours = {}; window.ARENA_STAKES_OURS = (id, stakes) => { ours = Object.fromEntries(stakes.map((l) => [l.player16, l.order])); };
  window.ARENA_STAKES = (id, round, ownKeys = ours) => stakesOf(storage, id, { tab16: toHex(seed).slice(0, 16), closeMs: Number(r.round.entryCloseMs), oneEntry: true, ownKeys });
  const names = { ARENACLIENT: { ...PL, playerFor: JOIN.playerFor, stakeWords, stakesTold, toHex, fromHex: JOINhex }, vault: () => storage, seed, window, named: { round: r.round, roundIdHex: toHex(r.id), federation: INVITE }, console: { log() {}, error() {} },
    pays: true, noPress: false, beside: null, thisJoin: null, press: {}, pressed: {}, roundWithId: { ...r.round, id: r.id }, framedOn: async () => false, framedOr: async (p) => p, tagOf: (p) => toHex(p.pubkey).slice(0, 16),
    refuse: (why) => { window.ARENA_JOIN_REFUSED = stakeWords(window.ARENA_STAKES(toHex(r.id)), why); } };
  const on = await new Function(...Object.keys(names), `return (async () => { ${EARLIER}; return true; })();`)(...Object.values(names));
  if (!on) return { refused: window.ARENA_JOIN_REFUSED };
  const kept = PL.savedLock(storage, { roundId: r.id, playerPubkey: r.player }), use = PL.keptLockUse(kept, { entry: null, beforeStart: true, beforeClose: true }).use;
  if (use !== 'new') return { use, txid: toHex(kept.lock.outpoint.txid), kept };
  try { const made = await press(storage, Client, r); await made.accepted; return { use: 'new', txid: toHex(made.outpoint.txid) }; } catch (e) { return { refused: String(e.message) }; }
}
// kanban #8249: the page's own step from the press on, with the round key and its own question whose pocket this tab holds
const FROM_PRESS = cut('      let press = named.press = ', '      let back = noPress || beside ');
/** A paid press (`thisJoin`: a join that only goes on with a kept stake) on a pocket that names a player, the wallet frame not connected. */
async function pressOnNamedPocket(thisJoin) {
  const w = bank(), r = roundAt(0), storage = browser(), out = { said: '', done: null, on: false, mine: 0 };
  const Client = w.client(), session = new Map([['arena.player.seed', toHex(seed)], ['arena.player.seed.from', 'pocket']]);
  storage.setItem('arena.seeds', JSON.stringify([{ hex: toHex(seed), from: 'pocket', player: '12'.repeat(32) }]));
  storage.setItem('arena.wallet.frame', 'https://frame.example'); storage.setItem('arena.wallet.login', 'login');   // kanban #8261: a signed-in pocket tab
  const window = { ARENA_CURVE: pageCurve, ARENA_LOCK_WASM: async () => ({ default: async () => {}, LockClient: Client }), ARENA_LINK_PRESSED: thisJoin ? '' : toHex(r.id), ARENA_STAKES_OURS() {},
    ARENA_POCKET: { ready: async () => ({ ok: false, why: 'the wallet is not connected yet' }), owns: () => false, framedKeys: async () => false, free: () => '' } };
  window.ARENA_STAKES = (id, round, ownKeys = {}) => stakesOf(storage, id, { tab16: toHex(seed).slice(0, 16), closeMs: Number(r.round.entryCloseMs), oneEntry: true, ownKeys });
  const sessionStorage = { getItem: (k) => (session.has(k) ? session.get(k) : null), setItem: (k, v) => session.set(k, String(v)), removeItem: (k) => session.delete(k) };
  window.sessionStorage = sessionStorage;
  const own = page.match(/^( *)window\.ARENA_POCKET_MINE = async[\s\S]*?\n\1\};\n/m);
  if (own) { new Function('window', 'sessionStorage', 'vault', own[0])(window, sessionStorage, () => storage); const ask = window.ARENA_POCKET_MINE; window.ARENA_POCKET_MINE = (...a) => { out.mine++; return ask(...a); }; }
  const pressed = {};
  const names = { ARENACLIENT: { ...PL, playerFor: JOIN.playerFor, stakeWords, stakesTold, toHex, fromHex: JOINhex, roundPays: () => true, joinPress: () => ({ asked: !thisJoin }), tabSeed: () => seed }, vault: () => storage, window, sessionStorage, crypto,
    named: { round: r.round, roundIdHex: toHex(r.id), federation: INVITE }, console: { log() {}, error() {} }, thisJoin, pressed, beside: null, givenUp: () => false, refuse: (why) => { out.said = why; } };
  out.on = !!(await new Function(...Object.keys(names), `return (async () => { ${FROM_PRESS}; return true; })();`)(...Object.values(names)));
  if (out.on) { const made = await press(storage, Client, r); await made.accepted; }
  out.done = pressed.done; out.paid = w.paid.length;
  return out;
}

test('#8249 a paid press on a pocket that names a player, the wallet frame not connected: the lock client is not asked, and the words say nothing was paid', async () => {
  const out = await inTab(() => pressOnNamedPocket(null));
  assert.equal(out.paid, 0, 'the lock client is not asked');
  assert.match(out.said, /Nothing was paid.*the wallet is not connected yet/);
  assert.deepEqual(out.done, { ok: false, why: out.said });
});

test('#8249 the same join with only a kept stake (noPress) is not asked', async () => {
  const out = await inTab(() => pressOnNamedPocket({ onlyKept: true }));
  assert.equal(out.mine, 0);
  assert.doesNotMatch(out.said, /the wallet is not connected/);
});

const CHECKED = /still being checked: no second stake is sent and nothing is paid now/;
const UNFINISHED = /This page got no answer about an earlier payment for this round, so it cannot tell whether your stake went out\. To be safe, it pays nothing more for this round now\. Other rounds are not affected by this\.$/;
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
      opRow(storage, r);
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
    assert.equal(a.paid.length, 1, `fresh, locks ${locks}`); assert.equal(two.filter((x) => x.use === 'new').length, 1); assert.match(two.find((x) => x.refused).refused, /another tab is locking|stake lock for it is already accepted/);   // the second waits a moment for the browser's lock, and may find the first one done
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
  assert.match((await inTab(() => plays(st, t.client({ tags: false, dies: 'insufficient funds' }), rt))).refused, /insufficient funds/);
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
  // kanban #8013: cut from the words the page says as they are, which refusedWords reads
  const from = html.indexOf('const NOT_KNOWN = '), to = html.indexOf('if (/^the window closed /i.test(w))', from);
  const words = new Function('ARENACLIENT', `${html.slice(from, to)} return 'other'; }; return refusedWords;`)({ refusalParts });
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
/** An operation of the wallet's log as Fedimint writes it: the entry and, beside it, the row of the time order with when it was written. */
const logged = (storage, r, atMs, op = '5a'.repeat(32)) => {
  const st = PL.walletStoreFor(storage, r.round.federationId, PL.walletSecretFor(seed, r.round.federationId));
  const num = (n) => (n < 0xfd ? n.toString(16).padStart(2, '0') : n <= 0xffff ? 'fd' + n.toString(16).padStart(4, '0') : 'fe' + n.toString(16).padStart(8, '0'));
  st.put('2c' + op, '00'); st.put('2d' + num(Math.floor(atMs / 1000)) + num((atMs % 1000) * 1000000) + op, '');
};
const opRow = (storage, r) => logged(storage, r, Date.now() - 10 * 86400000);
test('#7814 the tab closes while its stake is on its way: the stake found later still knows its press, so the entry can go in by itself', async () => {
  const w = bank(), r = roundAt(80500), kept = { choice: 'the move', entry: 'ab' };
  const storage = await inTab(async () => { const s = browser(); press(s, w.client({ answers: false }), r, kept).catch(() => {}); for (let i = 0; i < 400 && !(intentOf(s, r) && w.paid.length); i++) await new Promise((ok) => setTimeout(ok, 2)); return browser(s.m); });
  age(storage, r, 180000);
  assert.equal(await inTab(() => PL.takeUpStake(storage, { round: r.round, roundId: r.id, playerPubkey: r.player, seed, client: new (w.client())() })), 'held');
  const [stake] = stakesOf(storage, toHex(r.id), { tab16: toHex(seed).slice(0, 16), closeMs: Number(r.round.entryCloseMs) });
  assert.deepEqual([stake.row, stake.may, stake.press && stake.press.choice], [4, 'send', 'the move']); assert.equal(w.paid.length, 1);
});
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
// kanban #7986: a page that is closing breaks the open call to the lock client off, and its catch still runs
for (const [name, tags, more] of [['a lock client that keeps no tags', false, {}], ['a round that locks to named seats', true, { protocolVersion: 40 }]]) {
  const tried = (w, dies, sends) => { const C = w.client({ tags });
    const submit = async function (tag, send) { if (sends) await send(); else w.paid.push(tag); throw new Error(dies); };
    const D = class extends C { static async join() { return new D(); }
      async lockSubmit(...a) { return submit(a[8], () => super.lockSubmit(...a)); }
      async arenaLockSubmit() { return submit('arena', () => w.paid.push('arena')); }
      async arenaLockAccepted() { throw new Error('no lock was answered'); } };
    return D; };
  test(`#7986 the call is broken off after the stake went out, ${name}: no "failed" is written, and no second stake goes out`, async () => {
    const w = bank(), r = roundAt(tags ? 90000 : 91000, TEST_FEDERATION_ID, more), storage = browser(); opRow(storage, r);
    await assert.rejects(inTab(() => press(storage, tried(w, 'Failed to fetch', true), r)), /Failed to fetch/);
    assert.equal(w.paid.length, 1);
    const it = intentOf(storage, r);
    assert.deepEqual([it.submitting, it.txid, it.failed], [true, null, undefined]);
    assert.ok(kept(storage, toHex(r.id)).unanswered, 'the page goes on looking for the stake');
    age(storage, r, 180000);
    for (let i = 0; i < 2; i++) await assert.rejects(inTab(() => press(storage, tried(w, 'Failed to fetch', true), r)));
    assert.equal(w.paid.length, 1, 'one stake in all');
  });
  test(`#7986 the wallet refuses before it sends, ${name}: "failed", and the next PLAY may pay`, async () => {
    const w = bank(), r = roundAt(tags ? 92000 : 93000, TEST_FEDERATION_ID, more), storage = browser(); opRow(storage, r);
    for (let i = 1; i <= 2; i++) {
      await assert.rejects(inTab(() => press(storage, tried(w, 'insufficient funds', false), r)), /insufficient funds/);
      assert.deepEqual([intentOf(storage, r).failed, kept(storage, toHex(r.id)), w.paid.length], ['insufficient funds', null, i]);
    }
  });
}
test('#7986 refused before the stake is handed to the wallet: "failed", whatever the words, and the next PLAY may pay', async () => {
  const w = bank(), r = roundAt(120000, TEST_FEDERATION_ID, { protocolVersion: 40 }), storage = browser();
  for (let i = 0; i < 2; i++) {
    await assert.rejects(inTab(() => press(storage, w.client(), r)), /this page's lock client cannot/);   // it has no arenaLockSubmit
    assert.match(intentOf(storage, r).failed, /this page's lock client cannot/);
  }
  assert.equal(w.paid.length, 0);
});
const NAMED = { protocolVersion: 40 }; let at7986 = 0;
/** A lock client whose call fails on the network, nothing sent; `named`: it keeps a named-seat lock's tag too, and `lists` what its list by refund key answers. */
function failing(w, { named = false, lists } = {}) {
  const C = w.client(), dies = async () => { w.paid.push('call'); throw new Error('no guardian answers'); };
  const D = class extends C { static async join() { return new D(); } async lockSubmit() { return dies(); } async arenaLockSubmit() { return dies(); } async arenaLockAccepted() { throw new Error('no lock was answered'); } };
  if (named) D.prototype.arenaLockKeptUnder = async () => 'null';
  if (lists) D.prototype.locksByRefundKey = lists;
  return D;
}
for (const [name, more, opts, end] of [
  ['a stock lock', {}, {}, 'failed'],
  ['named seats, the wallet keeps their tag, and its list knows none', NAMED, { named: true }, 'failed'],
  ['named seats, a wallet that keeps no tag for them', NAMED, {}, 'in doubt'],
  ['named seats, the tag is not known and the list names a transaction', NAMED, { named: true, lists: async () => JSON.stringify([{ txid: 'ab'.repeat(32), outputs: [] }]) }, 'in doubt'],
  ['named seats, the tag is not known and the list does not answer', NAMED, { named: true, lists: async () => { throw new Error('closed'); } }, 'in doubt'],
]) for (const fresh of [true, false]) test(`#7986 the network fails under the wallet's call, ${fresh ? 'a new wallet' : 'a used wallet'}, ${name}: ${end}`, async () => {
  const w = bank(), r = roundAt(94000 + 1000 * (++at7986), TEST_FEDERATION_ID, more), storage = browser(); if (!fresh) opRow(storage, r);
  await assert.rejects(inTab(() => press(storage, failing(w, opts), r)), /no guardian answers/);
  assert.equal(intentOf(storage, r).failed, end === 'failed' ? 'no guardian answers' : undefined);
  age(storage, r, 180000);
  await assert.rejects(inTab(() => press(storage, failing(w, opts), r)));
  assert.equal(w.paid.length, end === 'failed' ? 2 : 1, 'the next PLAY asks the wallet for a stake only when nothing went out');
});
// kanban #7986: the page before this rule wrote "failed" also over a call that broke off after the stake was out: an old one is asked about
/** An earlier try whose stake is out (or not: `out` false), with the "failed" the page before wrote. */
async function oldFailedTry(w, r, { out = true, used = true } = {}) {
  const s = await earlierTry(w, r, {}, named, used), k = [...s.m.keys()].find((x) => x.startsWith('arena.lock.intent.' + toHex(r.id)));
  const { txid, operation, outputs, submitted, claimPk, ...rest } = intentOf(s, r);
  s.setItem(k, JSON.stringify({ ...rest, txid: null, failed: 'Failed to fetch' }));
  if (!out) { w.locks.length = 0; w.log.clear(); w.fed.clear(); }
  return s;
}
/** A lock client on the bank that counts how often its list is read; `list` answers in its place. */
function listing(w, { list, tags = true } = {}) {
  const C = w.client(), asks = [], D = class extends C { static async join() { return new D(); } };
  const own = C.prototype.locksByRefundKey;
  D.prototype.locksByRefundKey = async function (pk) { asks.push(pk); return list ? list() : own.call(this, pk); };
  if (!tags) D.prototype.lockKeptUnder = undefined;
  return { D, asks };
}
test('#7986 F1 an old "failed" over a stake that went out: the list names it, one stake in all and the join goes on with it', async () => {
  const w = bank(), r = roundAt(130000), storage = await oldFailedTry(w, r);
  const p = await inTab(() => plays(storage, w.client(), r));
  assert.equal(p.use !== 'new' && !p.refused, true, JSON.stringify([p.use, p.refused]));
  assert.equal(w.paid.length, 1, 'one stake in all');
});
test('#7986 an old "failed" two minutes young: the tab may be at it still, so the wallet\'s one question of the day is not spent before it can know', async () => {
  const w = bank(), r = roundAt(130500), storage = await oldFailedTry(w, r), list = w.locks.splice(0), log = [...w.log]; w.log.clear();
  let opened = 0;
  const look = (later) => PL.settleUnanswered(storage, { rec: PL.recordsToCollect(storage, { tabSeed: seed }).unanswered[0], client: new (w.client())(), ownWallet: async () => { opened++; return new (w.client())(); },
    federation: toHex(r.round.federationId), curve: pageCurve, now: () => Date.now() + later });
  assert.deepEqual([await look(-170000), opened], ['live', 0]);
  w.locks.push(...list); for (const [k, v] of log) w.log.set(k, v);
  assert.deepEqual([await look(0), opened], ['held', 1], 'the stake that went out is found at the next look');
});
test('#7986 F1 the lock step alone, and a wallet that keeps no tags: the stake the list names is not paid again', async () => {
  const w = bank(), r = roundAt(131000), storage = await oldFailedTry(w, r);
  await assert.rejects(inTab(() => press(storage, w.client(), r)), /already went out and the federation holds it/);
  assert.equal(w.paid.length, 1);
  const u = bank(), ru = roundAt(132000), su = await oldFailedTry(u, ru);
  const p = await inTab(() => plays(su, listing(u, { tags: false }).D, ru));
  assert.match(String(p.refused), /already went out/);
  await assert.rejects(inTab(() => press(su, listing(u, { tags: false }).D, ru)));
  assert.equal(u.paid.length, 1);
});
test('#7986 F1 an old "failed" and the list names nothing: a new stake, as ever; the list is asked once', async () => {
  for (const step of [true, false]) {
    const w = bank(), r = roundAt(step ? 133000 : 134000), storage = await oldFailedTry(w, r, { out: false }), { D, asks } = listing(w);
    if (step) assert.equal((await inTab(() => plays(storage, D, r))).use, 'new');
    else await inTab(async () => (await press(storage, D, r)).accepted);
    assert.deepEqual([w.paid.length, asks.length], [2, 1]);
  }
});
test('#7986 F1 an old "failed" and the list gives no answer, or there is none: nothing is paid, and the next PLAY asks again', async () => {
  const silent = () => new Promise(() => {}), closed = () => { throw new Error('closed'); };
  for (const [at, list] of [[135000, closed], [136000, silent], [137000, null]]) {
    const w = bank(), r = roundAt(at), storage = await oldFailedTry(w, r), { D, asks } = listing(w, { list });
    if (!list) D.prototype.locksByRefundKey = undefined;
    await neverAsk(w, storage, D, r);
    assert.equal(asks.length, list ? 2 : 0);
    assert.equal((await inTab(() => plays(storage, w.client(), r))).refused, undefined, 'answered later: the join goes on');
    assert.equal(w.paid.length, 1);
  }
});
async function neverAsk(w, storage, Client, r) {
  const a = await inTab(() => plays(storage, Client, r)); assert.match(String(a.refused), CHECKED);
  await assert.rejects(inTab(() => press(storage, Client, r)), CHECKED);
  assert.equal(w.paid.length, 1, 'nothing more was paid');
  assert.equal(intentOf(storage, r).failed, 'Failed to fetch', 'left as it was');
}
test('#7986 F1 an old "failed" in a round of named seats on a wallet that keeps none of their tags: nothing is paid, the list proves nothing', async () => {
  const w = bank(), r = roundAt(138000, TEST_FEDERATION_ID, NAMED), storage = browser();
  await assert.rejects(inTab(() => press(storage, failing(w, { named: true }), r)));
  const k = [...storage.m.keys()].find((x) => x.startsWith('arena.lock.intent.')), { failedRule, ...old } = intentOf(storage, r);
  assert.equal(failedRule, 2);
  storage.setItem(k, JSON.stringify(old));
  await assert.rejects(inTab(() => press(storage, failing(w, { lists: async () => '[]' }), r)), CHECKED);
  assert.equal(w.paid.length, 1);
});
test('#7986 F1 the page of this rule marks its "failed", and it is believed: no list is asked and the next PLAY pays', async () => {
  const w = bank(), r = roundAt(139000), storage = browser(); opRow(storage, r);
  assert.match((await inTab(() => plays(storage, w.client({ dies: 'insufficient funds' }), r))).refused, /insufficient funds/);
  assert.equal(intentOf(storage, r).failedRule, 2);
  const { D, asks } = listing(w);
  assert.equal((await inTab(() => plays(storage, D, r))).use, 'new');
  assert.equal(asks.length, 0);
});
test('#7986 F1 an old "failed" from before the stake was handed to the wallet: paid anew at once, the wallet is not asked', async () => {
  const w = bank(), r = roundAt(140000, TEST_FEDERATION_ID, NAMED), storage = browser();
  await assert.rejects(inTab(() => press(storage, w.client(), r)), /this page's lock client cannot/);
  const k = [...storage.m.keys()].find((x) => x.startsWith('arena.lock.intent.')), { failedRule, ...old } = intentOf(storage, r);
  storage.setItem(k, JSON.stringify(old));
  const { D, asks } = listing(w, { list: () => { throw new Error('closed'); } });
  assert.equal(PL.stakeInDoubt(storage, { roundId: r.id, playerPubkey: r.player }), false);
  await assert.rejects(inTab(() => press(storage, D, r)), /this page's lock client cannot/);
  assert.equal(asks.length, 0);
});
test('#7986 F3 a round closed unchecked: the whole read says why and until when; one still being locked says so as before', async () => {
  const at = Date.UTC(2026, 11, 29, 10, 0, 30), days = 2 * 86400000;
  const says = async (intent) => {
    const storage = browser([['arena.lock.intent.x.y', JSON.stringify(intent)]]);
    try { await PL.readWholeWallet({ recoverAfresh: async () => {} }, { storage, seed, federationId: TEST_FEDERATION_ID }); return 'read'; } catch (e) { return e.waits; }
  };
  const t = Date.now;
  try {
    Date.now = () => at + 60000;
    assert.equal(await says({ atMs: at, submitting: true, txid: null, closed: at }), 'A stake of an earlier round could not be checked. The whole wallet can be read again after 2026-12-31 10:01 UTC.');
    assert.equal(await says({ atMs: at, submitting: true, txid: null }), 'a stake of it is still being locked');
    Date.now = () => at + days + 1;
    assert.equal(await says({ atMs: at, submitting: true, txid: null, closed: at }), 'read');
  } finally { Date.now = t; }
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
  const from = page.indexOf('const refusedWords = (why) => {'), to = page.indexOf('if (/^the window closed /i.test(w))', from);
  assert.equal(new Function('ARENACLIENT', `${page.slice(from, to)} return 'other'; }; return refusedWords;`)({ refusalParts })(PL.STAKE_UNFINISHED), PL.STAKE_UNFINISHED);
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

// kanban #7959: the same page over a round that locks to an Arena lock (protocol 40 and later).
const arenaRoundAt = (ms) => {
  const { round } = roundAt(ms); round.protocolVersion = 42;
  const id = roundId(round);
  return { round, id, player: JOIN.playerFor({ ...round, id }, { seed, curve: pageCurve, order: 0 }).pubkey };
};
/** The federation's Arena locks and a wallet that names them. `says`: its answer by the tag; `keys`: its list carries the claim keys. */
function arenaBank() {
  const w = { fed: new Map(), list: [], says: null, paid: [], redeemed: 0, keys: true, listThrows: false };
  w.client = ({ answers = true, accepted = null } = {}) => class C {
    static async join() { return new C(); }
    static lockAllowanceMsat(msat) { return String(2000n + BigInt(msat) * 3000n / 1000000n); }
    async feeRule() { return JSON.stringify({ fee_ppm: 0, fee_base_msat: 0 }); }
    async balanceMsat() { return '100000000'; }
    async lockSubmit() { throw new Error('a stock lock for an Arena round'); }
    async arenaLockSubmit(stakeJson, feeJson, delta) {
      const txid = (++n).toString(16).padStart(2, '0').repeat(32), exp = chain.height + delta, asked = JSON.parse(stakeJson);
      const outputs = [stakeJson, feeJson].filter(Boolean).map((j, i) => {
        const said = JSON.parse(j), f = arenaLockFieldsFromJson({ ...said, expiration: exp, fallbackAfter: chain.height + said.stallBlocks });
        return { out_idx: i, role: i ? 'fee' : 'stake', computed_contract_id: toHex(arenaLockContractId(f)), computed_expiration: exp, computed_fallback_after: f.fallbackAfter, amount_msat: Number(f.amountMsat) };
      });
      const sub = { operation: 'op' + n, txid, block_count_at_lock: chain.height, expiry_delta: delta, with_fee: !!feeJson, arena: true, outputs };
      w.paid.push(txid); w.fed.set(txid, outputs);
      w.list.unshift({ refund: asked.refundPk, claim_keys: asked.claimKeys, threshold: asked.threshold, operation: sub.operation, txid, outputs });
      return answers ? JSON.stringify(sub) : new Promise(() => {});
    }
    async arenaLockAccepted(s) {
      if (accepted) return accepted(s);
      const j = JSON.parse(s), one = (o) => ({ txid: j.txid, ...o, stored_contract_id: o.computed_contract_id, ids_match: true, stored_expiration: o.computed_expiration });
      return JSON.stringify({ stake: one(j.outputs[0]), fee: j.with_fee ? one(j.outputs[1]) : null, donations: [] });
    }
    async arenaLockStatus(txid, i) {
      const o = (w.fed.get(txid) || [])[Number(i)];
      return JSON.stringify({ block_count: chain.height, stored: o ? { contract_id: o.computed_contract_id, blocks_left: Math.max(0, o.computed_expiration - chain.height) } : null });
    }
    async lockStatus() { return JSON.stringify({ block_count: chain.height, stored: null }); }
    async arenaRedeem() { w.redeemed++; return JSON.stringify({ accepted: false }); }
    async lockKeptUnder() { return w.says ? JSON.stringify(w.says) : 'null'; }
    async locksByRefundKey(pk) {
      if (w.listThrows) throw new Error('the list was not read');
      return JSON.stringify(w.list.filter((l) => l.refund === pk).map(({ refund, claim_keys, threshold, ...l }) => ({ ...l, arena: true,
        ...(w.keys ? { claim_keys, threshold } : {}), outputs: l.outputs.map((o) => ({ ...o, claim_pk: null })) })));
    }
  };
  return w;
}
const paidMsat = (w, txid) => w.fed.get(txid).reduce((a, o) => a + BigInt(o.amount_msat), 0n);
const lookAt = async (storage, C, r) => PL.lookOwed({ round: r.round, roundId: r.id, seed, curve: pageCurve, nodes: NODES, fetcher: silent, client: new C(), storage, order: 0, LockClient: C });
/** The answer came and the record was refused by the storage, the tab gone: the intent names the stake. Three minutes ago. */
async function answeredNoRecord(w, r) {
  const full = browser(), set = full.setItem;
  full.setItem = (k, v) => { if (k.startsWith('arena.lock.saved.')) throw new Error('QuotaExceededError'); set(k, v); };
  await inTab(async () => { await (await press(full, w.client(), r)).accepted; });
  const s = browser(full.m); age(s, r, 180000);
  return s;
}
/** The tab went while the submission was asked: no answer ever came. Three minutes ago. */
async function neverAnswered(w, r) {
  const s = await inTab(async () => {
    const s = browser();
    press(s, w.client({ answers: false }), r).catch(() => {});
    for (let i = 0; i < 400; i++) { if (w.paid.length) return browser(s.m); await new Promise((ok) => setTimeout(ok, 2)); }
    throw new Error('the tab never got there');
  });
  age(s, r, 180000);
  return s;
}
/** What the page's look does before the round's own: every record still unanswered is settled. */
async function settles(storage, C) {
  for (const rec of (PL.recordsToCollect(storage, { tabSeed: seed }).unanswered || [])) await PL.settleUnanswered(storage, { rec, client: new C(), curve: pageCurve, now: () => Date.now() + 130000 });
}
const intentKey = (storage, r) => [...storage.m.keys()].find((x) => x.startsWith('arena.lock.intent.' + toHex(r.id)));

test('#7959 an Arena stake whose tab went after the answer is owed back whole after its expiry', async () => {
  const w = arenaBank(), r = arenaRoundAt(80000), storage = await answeredNoRecord(w, r);
  chain.height += 1000;
  const look = await lookAt(storage, w.client(), r);
  assert.deepEqual([look.stake && look.stake.state, look.refundMsat], ['owed', paidMsat(w, w.paid[0])]);
});
test('#7959 a record with another contract id builds no lock: still waiting, and no refund is tried', async () => {
  const w = arenaBank(), r = arenaRoundAt(81000), storage = await answeredNoRecord(w, r), k = intentKey(storage, r), was = JSON.parse(storage.getItem(k));
  storage.setItem(k, JSON.stringify({ ...was, outputs: was.outputs.map((o) => ({ ...o, contractId: '00'.repeat(32) })) }));
  chain.height += 1000;
  const look = await lookAt(storage, w.client(), r);
  assert.deepEqual([look.stake && look.stake.state, look.refundMsat, w.redeemed], ['waiting', 0n, 0]);
});
test('#7959 a stock round\'s intent has no new key, an Arena one names its claim keys', async () => {
  const stock = bank(), a = roundAt(82000), s = await earlierTry(stock, a, {}, named);
  assert.ok(!('arena' in intentOf(s, a)));
  assert.ok(intentOf(s, a).outputs.every((o) => !('contractId' in o) && !('fallbackAfter' in o)));
  const w = arenaBank(), r = arenaRoundAt(83000), t = await answeredNoRecord(w, r);
  assert.deepEqual(intentOf(t, r).arena, { claimKeys: r.round.nodes.map((x) => toHex(x)), threshold: intentOf(t, r).arena.threshold });
  assert.equal(intentOf(t, r).claimPk, null);
});

/** An intent as the page before kept it: no claim keys, no contract ids. `answered`: it names the transaction, else the tab went before the answer. */
function asKeptBefore(storage, r, answered) {
  const k = intentKey(storage, r), j = JSON.parse(storage.getItem(k));
  delete j.arena; j.claimPk = null;
  if (answered) j.outputs = j.outputs.map(({ contractId, fallbackAfter, ...o }) => o);
  else { delete j.txid; delete j.outputs; delete j.submitted; }
  storage.setItem(k, JSON.stringify(j));
}
test('#7959 an intent kept before, with or without its transaction: owed back once the wallet names the claim keys, else waiting and nothing is paid', async () => {
  let later = 84000;
  for (const answered of [true, false]) for (const keys of [true, false]) {
    const w = arenaBank(), r = arenaRoundAt(later += 1000), storage = await (answered ? answeredNoRecord(w, r) : neverAnswered(w, r)), what = `answered ${answered}, keys ${keys}`;
    asKeptBefore(storage, r, answered); w.keys = keys;
    chain.height += 1000;
    // the round's look asks the wallet only while no transaction is named; a named one is completed by the look at rounds nobody hands
    await settles(storage, w.client());
    if (answered) await PL.takeStrayBack(storage, { roundIdHex: toHex(r.id), seed, order: 0, curve: pageCurve, invite: INVITE, federationId: r.round.federationId, LockClient: w.client() }).catch(() => {});
    const look = await lookAt(storage, w.client(), r);
    assert.deepEqual([look.stake && look.stake.state, look.refundMsat], keys ? ['owed', paidMsat(w, w.paid[0])] : ['waiting', 0n], what);
    await assert.rejects(inTab(() => press(storage, w.client(), r)), /already went out|still being checked/, what);
    assert.equal(w.paid.length, 1, what);
  }
});

const NOT_YET = async () => { throw new Error('no answer yet'); };
const owedOf = (w, txid) => w.locks.find((l) => l.txid === txid).outputs.reduce((a, o) => a + BigInt(o.amount_msat), 0n);
/** An earlier try with no transaction in the intent, its tag naming a later one of the same operation that is not stored. Answers both ids. */
async function twoTries(w, r) {
  const storage = await earlierTry(w, r, { answers: false }, unnamed), tag = w.paid[0], first = JSON.parse(w.log.get(tag)), second = 'ee'.repeat(32);
  w.log.set(tag, JSON.stringify({ ...first, txid: second }));
  w.locks.unshift({ ...w.locks[0], txid: second });
  return { storage, first: first.txid, second };
}
test('#7959 the tag names a transaction that is not stored, another one is: nothing is paid again, and that one is owed back once', async () => {
  let later = 90000;
  for (const [accepted, lookFirst] of [[NOT_YET, false], [REFUSED, false], [NOT_YET, true]]) {
    const w = bank(), r = roundAt(later += 1000), { storage, first } = await twoTries(w, r), C = w.client({ accepted }), what = `${accepted === REFUSED ? 'refused' : 'open'}, look first ${lookFirst}`;
    if (!lookFirst) for (let i = 0; i < 2; i++) await assert.rejects(inTab(() => press(storage, C, r)), /already went out: no second stake is sent/, what);
    chain.height += 1000;
    await settles(storage, C);
    const look = await lookAt(storage, C, r);
    assert.deepEqual([look.stake && look.stake.state, look.refundMsat], ['owed', owedOf(w, first)], what);
    assert.equal(w.paid.length, 1, what);
  }
});
test('#7959 every transaction of the earlier try refused for good: PLAY pays once more', async () => {
  const w = bank(), r = roundAt(94000), { storage, first, second } = await twoTries(w, r), C = w.client(), honest = C.prototype.lockAccepted;
  C.prototype.lockAccepted = async function (s) { return [first, second].includes(JSON.parse(s).txid) ? REFUSED() : honest.call(this, s); };
  w.fed.clear();
  const said = await inTab(() => plays(storage, C, r));
  assert.deepEqual([said.use, w.paid.length], ['new', 2], said.refused);
});
test('#7959 the wallet\'s list is not read: still being checked, nothing is paid', async () => {
  const w = bank(), r = roundAt(95000), storage = await earlierTry(w, r, {}, named), C = w.client({ accepted: REFUSED });
  w.fed.clear(); C.prototype.locksByRefundKey = async () => { throw new Error('the list was not read'); };
  await neverPaysAgain(w, storage, C, r);
});
test('#7959 an Arena stake whose tag names a transaction that is not stored, another one is: nothing is paid again, and that one is owed back once', async () => {
  for (const [accepted, later] of [[NOT_YET, 96000], [REFUSED, 97000]]) {
    const w = arenaBank(), r = arenaRoundAt(later), storage = await answeredNoRecord(w, r), k = intentKey(storage, r), was = JSON.parse(storage.getItem(k));
    const { txid, outputs, submitted, ...unanswered } = was, second = 'ee'.repeat(32), C = w.client({ accepted });
    storage.setItem(k, JSON.stringify(unanswered));
    w.says = { ...submitted, txid: second, claim_keys: w.list[0].claim_keys, threshold: w.list[0].threshold };
    w.list.unshift({ ...w.list[0], txid: second });
    for (let i = 0; i < 2; i++) await assert.rejects(inTab(() => press(storage, C, r)), /already went out: no second stake is sent/);
    chain.height += 1000;
    const look = await lookAt(storage, C, r);
    assert.deepEqual([look.stake && look.stake.state, look.refundMsat, w.paid.length], ['owed', paidMsat(w, txid), 1]);
  }
});

// ---- the page hands a warm player wallet to every look; refused stakes are said refused (kanban #7959) ----
const STATUS = (/ {4}function statusOnly\(player\) \{[\s\S]*?\n {4}\}/.exec(page) || [''])[0];
const LOOKAT = page.indexOf("    const TAB_EMPTY = 'arena.tabempty.';");
const LOOK = page.slice(LOOKAT, page.indexOf('\n    }\n', page.indexOf('async function lookRound', LOOKAT)) + '\n    }\n'.length);
const RESCANLOOK = cut('                const wasm = await window.ARENA_LOCK_WASM(); await wasm.default();\n                const player', '                LockClient = wasm.LockClient;');
const warmWindow = (C, wallet, fed) => ({ ARENA_CURVE: pageCurve, ARENA_LOCK_WASM: async () => ({ default: async () => {}, LockClient: C }), ARENA_WALLET_WARM: Promise.resolve(wallet), ARENA_WALLET_FEDERATION: fed });
const askOf = (s, r, C) => ({ round: r.round, roundId: r.id, seed, curve: pageCurve, nodes: NODES, fetcher: silent, storage: s, order: 0, LockClient: C });
/** The player wallet as the page holds it: with both status calls, or (today's lock client) with lockStatus alone. */
const walletOf = (C, arena = true) => { const c = new C(); return arena ? c : { lockStatus: (t, i) => c.lockStatus(t, i) }; };
/** The page's own settleTheUnanswered, from its source. */
async function pageSettles(storage, C, warm, fed, arena = true) {
  const said = [];
  const window = warm ? warmWindow(C, walletOf(C, arena), fed) : { ARENA_CURVE: pageCurve, ARENA_LOCK_WASM: async () => ({ default: async () => {}, LockClient: C }) };
  const names = { ARENACLIENT: { ...PL, toHex, fromHex: JOINhex }, vault: () => storage, window, lookThePayout() {}, withRecordPhrase: (r, fn) => fn(), collectNote: (k, t) => said.push(t),
    orderClear: async () => {}, backKey: (r) => r.roundIdHex, keptRecords: () => PL.recordsToCollect(storage, { tabSeed: seed }), roundWallet: async () => ({ LockClient: C, client: new C() }) };
  await new Function(...Object.keys(names), STATUS + SETTLE + '; return settleTheUnanswered(true);')(...Object.values(names));
  const k = PL.recordsToCollect(storage, { tabSeed: seed });
  return { said, unanswered: k.unanswered.length, collectable: k.collectable.length };
}
/** The page's own lookRound from its source: the round's wallet was read empty before, the player wallet is open. */
async function pageLookRound(storage, C, r, arena = true) {
  storage.setItem('arena.tabempty.' + toHex(r.id) + '.' + toHex(seed).slice(0, 16), '1');
  const window = warmWindow(C, walletOf(C, arena), toHex(r.round.federationId));
  let seen = null;   // what the look through the player wallet read: with something owed the page goes on to the round's wallet
  const names = { ARENACLIENT: { ...PL, toHex, fromHex: JOINhex, lookOwed: async (a) => (seen = await PL.lookOwed(a)) }, vault: () => storage, window, performance: { now: () => 60000 },
    roundAsk: (x, LockClient) => askOf(storage, r, LockClient), roundWallet: async () => null };
  const look = new Function(...Object.keys(names), LOOK + '; return lookRound;')(...Object.values(names));
  await look({ round: r.round, roundIdHex: toHex(r.id), seed, nodes: NODES, invite: INVITE, order: 0 });
  return seen;
}
/** The Rescan's own step for a round held by another tab, from its source. */
async function pageRescanLook(storage, C, r, arena = true) {
  const window = warmWindow(C, walletOf(C, arena), toHex(r.round.federationId));
  const names = { ARENACLIENT: { ...PL, toHex, fromHex: JOINhex }, window, roundAsk: (x, LockClient) => askOf(storage, r, LockClient), r: { round: r.round } };
  return new Function(...Object.keys(names), STATUS + `; return (async () => { let look, LockClient; ${RESCANLOOK} return look; })();`)(...Object.values(names));
}
const stateOf = async (p) => { try { return (await p).stake.state; } catch (e) { return String(e.message); } };
for (const warm of [false, true]) {
  test(`#7959 F1 the page's settle, an Arena stake past its expiry, player wallet warm ${warm}: the record becomes collectable`, async () => {
    const w = arenaBank(), r = arenaRoundAt(200000 + (warm ? 1000 : 0)), s = await answeredNoRecord(w, r);
    chain.height += 1000;
    const got = await pageSettles(s, w.client(), warm, toHex(r.round.federationId));
    assert.deepEqual([got.unanswered, got.collectable], [0, 1], JSON.stringify(got));
  });
}
for (const arena of [true, false]) {
  test(`#7959 F1 a stock stake through the page's settle and a warm wallet ${arena ? 'with both status calls' : 'with lockStatus alone'}: as before`, async () => {
    const w = bank(), r = roundAt(210000 + (arena ? 1000 : 0)), s = await earlierTry(w, r, {}, named);
    chain.height += 1000;
    const got = await pageSettles(s, w.client(), true, toHex(r.round.federationId), arena);
    assert.deepEqual([got.unanswered, got.collectable], [0, 1], JSON.stringify(got));
  });
}
test('#7959 F1 an Arena stake named by an intent, through the page\'s own lookRound and Rescan step', async () => {
  const w = arenaBank(), r = arenaRoundAt(220000), s = await answeredNoRecord(w, r), C = w.client();
  chain.height += 1000;
  assert.equal(await stateOf(pageLookRound(s, C, r)), 'owed');
  assert.equal(await stateOf(pageRescanLook(s, C, r)), 'owed');
});
test('#7959 F1 a normally kept Arena lock past its expiry: the page\'s wrapped looks read what the full client reads', async () => {
  const w = arenaBank(), r = arenaRoundAt(250000), s = browser(), C = w.client();
  await inTab(async () => { const m = await press(s, C, r); await m.accepted; record(s, r, m); });
  chain.height += 1000;
  assert.equal(await stateOf(PL.lookOwed({ ...askOf(s, r, C), client: new C() })), 'owed');
  assert.equal(await stateOf(pageLookRound(s, C, r)), 'owed');
  assert.equal(await stateOf(pageRescanLook(s, C, r)), 'owed');
  // a wallet of today, with lockStatus alone: nothing changes for it
  assert.match(await stateOf(pageLookRound(s, C, r, false)), /arenaLockStatus is not a function/);
});
test('#7959 ARENA: no answer before the tab went, named by refund key, refused for good: PLAY pays or the round is passed over', async () => {
  const w = arenaBank(), r = arenaRoundAt(240000), s = await neverAnswered(w, r), C = w.client({ accepted: REFUSED });
  w.fed.clear();
  const before = w.paid.length;
  const said = []; for (let i = 0; i < 3; i++) { const p = await inTab(() => plays(s, C, r)); said.push(p.refused || p.use); }
  // the new stake is refused by this client too: what counts is that it was paid, or that the round is passed over
  const it = intentOf(s, r);
  assert.ok(w.paid.length > before || (it && it.closed), JSON.stringify({ said, it }));
});
/** A wallet client whose guardians refused `refused(submission)` for good; a submission is read as the lock client reads it. */
const refusing = (C, refused) => { const was = C.prototype.lockAccepted; C.prototype.lockAccepted = async function (s) { const j = JSON.parse(s); wantsBlocks(j); return refused(j) ? REFUSED() : was.call(this, s); }; return C; };
/** PLAY 1 refused and PLAY 2 (tab gone after the answer) refused too. `heard`: what this browser still has of PLAY 1's transaction. */
async function twoRefused(ms, heard) {
  const w = bank(), r = roundAt(ms), s = await earlierTry(w, r, {}, named), no = new Set(w.locks.map((l) => l.txid));
  w.fed.clear();
  const C = () => refusing(w.client(), (j) => no.has(j.txid));
  const two = browser(s.m); let p2 = null;
  await inTab(async () => { plays(two, C(), r).then((x) => { p2 = x; }, () => {});
    for (let i = 0; i < 600 && w.paid.length < 2; i++) await new Promise((ok) => setTimeout(ok, 2)); await new Promise((ok) => setTimeout(ok, 5)); });
  assert.equal(w.paid.length, 2, 'PLAY 2 paid after a final refusal');
  for (const l of w.locks) no.add(l.txid);
  w.fed.clear();
  // the intent as PLAY 2's tab left it: the refused try still named beside it
  const three = browser(two.m), l = w.locks[0], key = [...s.m.keys()].find((k) => k.startsWith('arena.lock.intent.')), old = JSON.parse(s.getItem(key));
  for (const k of [...three.m.keys()]) if (k.startsWith('arena.lock.saved.')) three.m.delete(k);
  three.setItem(key, JSON.stringify({ ...old, submitTag: w.paid[1], txid: l.txid, operation: l.operation, submitted: JSON.parse(w.log.get(w.paid[1])), refused: heard === 'refused' ? [{ txid: old.txid, operation: old.operation || '', submitTag: old.submitTag }] : [] }));
  if (heard === 'nothing') for (const k of [...three.m.keys()]) if (k.startsWith('arena.lock.orphan.')) three.m.delete(k);
  if (heard === 'kept') three.setItem(key.replace('.intent.', '.orphan.') + '.1', JSON.stringify({ ...old, failed: true }));
  const before = w.paid.length, p = await inTab(() => plays(three, C(), r));
  return { said: String(p.refused || p.use), paid: w.paid.length - before };
}
test('#7959 STOCK: PLAY 1 refused, PLAY 2 (tab gone after the answer) refused too: PLAY 3 pays', async () => {
  const got = await twoRefused(230000, 'refused');
  assert.deepEqual(got, { said: 'new', paid: 1 }, JSON.stringify(got));
});
test('#7959 STOCK: the other try kept here with its submission is asked by it', async () => {
  const got = await twoRefused(231000, 'kept');
  assert.deepEqual(got, { said: 'new', paid: 1 }, JSON.stringify(got));
});
test('#7959 STOCK: another try this browser never heard about is asked too; refused, PLAY 3 pays once', async () => {
  const got = await twoRefused(232000, 'nothing');
  assert.deepEqual(got, { said: 'new', paid: 1 }, JSON.stringify(got));
});

test('#7959 STOCK: the first try named by refund key (no tag in the wallet), refused for good: PLAY pays or the round is passed over', async () => {
  const w = bank(), r = roundAt(300000), s = await earlierTry(w, r, { answers: false, tags: false, accepts: false }, unnamed), no = w.locks[0].txid;
  const C = refusing(w.client(), (j) => j.txid === no), before = w.paid.length, said = [];
  for (let i = 0; i < 3; i++) { const p = await inTab(() => plays(s, C, r)); said.push(p.refused || p.use); }
  // refused for good, so one new stake is paid, and only one
  assert.equal(w.paid.length - before, 1, JSON.stringify(said));
});
/** The page's settling of every unanswered record. `Own`: the wallet that paid; null: it cannot be opened. */
async function settleOwn(s, C, Own = C) {
  const out = [];
  for (const rec of PL.recordsToCollect(s, { tabSeed: seed }).unanswered || []) out.push(await PL.settleUnanswered(s, { rec, client: new C(), ownWallet: async () => (Own ? new Own() : null), federation: toHex(rec.round.federationId), curve: pageCurve }));
  return out;
}
for (const [name, first] of [['the page and lock client before looked an hour ago', 'asked'], ['today\'s lock client, which names no Arena lock, looked first', 'oldclient'], ['the wallet\'s list failed at the first look', 'throws'], ['the wallet could not be opened at the first look', 'nowallet']])
  test(`#7959 an intent kept before, transaction named, no contract ids; ${name}: owed back after its expiry`, async () => {
    const w = arenaBank(), r = arenaRoundAt(310000 + name.length * 1000), s = await answeredNoRecord(w, r), C = w.client(), said = [];
    asKeptBefore(s, r, true);
    const Old = w.client(); Old.prototype.locksByRefundKey = async () => '[]';
    // the page before asked, was told nothing and kept the time it asked
    if (first === 'asked') s.setItem(recordKeys(s, toHex(r.id))[0], JSON.stringify({ ...kept(s, toHex(r.id)), askedMs: Date.now() - 3600000 }));
    if (first === 'oldclient') said.push(await settleOwn(s, Old));
    if (first === 'throws') { w.listThrows = true; said.push(await settleOwn(s, C)); w.listThrows = false; }
    if (first === 'nowallet') said.push(await settleOwn(s, C, null));
    said.push(await settleOwn(s, C));
    chain.height += 1000;
    const now = Date.now;
    try { Date.now = () => now() + 3 * 86400000; said.push(await settleOwn(s, C)); } finally { Date.now = now; }
    const look = await lookAt(s, C, r);
    assert.deepEqual([look.stake.state, look.refundMsat], ['owed', paidMsat(w, w.paid[0])], JSON.stringify(said));
  });

const besideDead = async (deadInStore, deadStored) => {
  const w = arenaBank(), r = arenaRoundAt(500000 + (deadInStore ? 2000 : 0) + (deadStored ? 4000 : 0)), s = await answeredNoRecord(w, r), k = intentKey(s, r), good = w.paid[0];
  const j = JSON.parse(s.getItem(k)), dead = 'dd'.repeat(32), tag = k.slice('arena.lock.intent.'.length);
  // an earlier try of the same round, kept aside by a page before (no `gone`, no claim keys, no contract ids)
  const old = { ...j, atMs: j.atMs - 600000, submitTag: 'x', txid: dead, operation: 'opdead', submitted: { ...j.submitted, txid: dead, operation: 'opdead' }, outputs: j.outputs.map(({ contractId, fallbackAfter, ...o }) => o) };
  delete old.arena; s.setItem(`arena.lock.orphan.${tag}.${old.atMs}`, JSON.stringify(old));
  if (deadInStore) w.list.push({ ...w.list[0], txid: dead, operation: 'opdead' });
  if (deadStored) w.fed.set(dead, w.fed.get(good));
  const said = []; said.push(await settleOwn(s, w.client()));
  chain.height += 1000;
  const now = Date.now; try { for (const d of [1, 3, 30]) { Date.now = () => now() + d * 86400000; said.push(await settleOwn(s, w.client())); } } finally { Date.now = now; }
  const rec = PL.recordsToCollect(s, { tabSeed: seed });
  const look = await lookAt(s, w.client(), r);
  return { said: said.flat(), collectable: rec.collectable.length, look: look.stake && look.stake.state, refund: String(look.refundMsat), good: String(paidMsat(w, good)) };
};
for (const [a, b, name] of [[true, false, 'control: the wallet still names the dead try'], [false, false, 'the wallet does not name the dead try, not stored'], [false, true, 'the wallet does not name the first try, stored too']])
  test('kanban #7959: a dead first try beside a whole stake, ' + name + ': the whole stake reaches the collect', async () => { const g = await besideDead(a, b); assert.equal(g.collectable, 1, JSON.stringify(g)); });
// an empty list is proof only while the wallet's log is the one of the try (kanban #7986)
/** The log goes with the store, as a read-back leaves it: its rows and what the lock client knows of them. The federation (w.fed) keeps the stake. */
function emptied(storage, w, r) {
  const st = PL.walletStoreFor(storage, r.round.federationId, PL.walletSecretFor(seed, r.round.federationId));
  for (const [k] of JSON.parse(st.entries())) st.remove(k);
  w.locks.length = 0; w.log.clear();
}
const wholeRead = async (storage, w, r) => {
  try { await PL.readWholeWallet({ recoverAfresh: async () => emptied(storage, w, r) }, { storage, seed, federationId: r.round.federationId }); return 'read'; } catch (e) { return e.waits; }
};
test('#7986 an old "failed" over a stake that went out: the whole read waits, and PLAY pays no second stake', async () => {
  const w = bank(), r = roundAt(150000), storage = await oldFailedTry(w, r);
  assert.match(await wholeRead(storage, w, r), /^A stake of an earlier round could not be checked yet\. The whole wallet can be read again after \d{4}-\d\d-\d\d \d\d:\d\d UTC\.$/);
  const p = await inTab(() => plays(storage, w.client(), r));
  assert.equal(w.paid.length, 1, JSON.stringify([p.use, p.refused]));
});
/** An old "failed" the list can prove nothing about: the round is closed, never a second stake, and what names the first one stays. */
async function closedUnpaid(w, r, storage, Client) {
  const p = await inTab(() => plays(storage, Client, r));
  assert.equal(w.paid.length, 1, JSON.stringify([p.use, p.refused]));
  const i = intentOf(storage, r);
  assert.deepEqual([!!i.closed, i.failed, i.gone, !!i.submitTag, !!i.refundPk], [true, undefined, undefined, true, true], JSON.stringify(p.refused));
  await assert.rejects(inTab(() => press(storage, Client, r)));
  assert.equal(w.paid.length, 1, 'one stake in all');
}
test('#7986 an old "failed", the store read back as the wallet is opened for the list (a put-off read): the empty list is no proof, one stake', async () => {
  for (const step of [true, false]) {
    const w = bank(), r = roundAt(step ? 151000 : 152000), storage = await oldFailedTry(w, r);
    assert.match(String(intentOf(storage, r).log), /^2c/);
    const { D, asks } = listing(w, { list: async () => { emptied(storage, w, r); return '[]'; } });
    if (!step) await assert.rejects(inTab(() => press(storage, D, r)));
    await closedUnpaid(w, r, storage, D);
    assert.equal(asks.length > 0, true);
  }
});
test('#7986 an old "failed" without a witness, a new wallet or a store read back since: the round is closed, one stake, the intent kept', async () => {
  for (const [at, used] of [[153000, false], [154000, true]]) for (const step of [true, false]) {
    const w = bank(), r = roundAt(at + (step ? 0 : 5000)), storage = await oldFailedTry(w, r, { used });
    emptied(storage, w, r);
    if (!step) await assert.rejects(inTab(() => press(storage, w.client(), r)));
    await closedUnpaid(w, r, storage, w.client());
  }
});
test('#7986 an old "failed" with the wallet\'s own refusal for too little money: believed as it is, the next PLAY pays at once, the whole read is not held', async () => {
  for (const step of [true, false]) {
    const w = bank(), r = roundAt(step ? 160000 : 161000), storage = browser();
    await assert.rejects(inTab(() => press(storage, w.client({ dies: 'insufficient funds' }), r)), /insufficient funds/);
    const k = [...storage.m.keys()].find((x) => x.startsWith('arena.lock.intent.')), { failedRule, ...old } = intentOf(storage, r);
    storage.setItem(k, JSON.stringify(old));
    assert.equal(old.log, '');
    assert.equal(await wholeRead(storage, w, r), 'read');
    const { D, asks } = listing(w, { list: () => { throw new Error('closed'); } }), before = w.paid.length;
    if (step) assert.equal((await inTab(() => plays(storage, D, r))).use, 'new');
    else await inTab(async () => (await press(storage, D, r)).accepted);
    assert.deepEqual([w.paid.length - before, asks.length], [1, 0]);
  }
});
test('#7986 the note of a waiting read says each reason as a sentence of its own, none glued to another', () => {
  const storage = browser(), fed = TEST_FEDERATION_ID, at = Date.UTC(2026, 11, 29, 10, 0, 30);
  // a wallet a pocket paid from, not read on from its own point since: only its read waits for a stake that is unanswered
  PL.markSeedRecover(storage, toHex(seed)); storage.setItem('arena.wallet.frame', '1');
  PL.walletStoreFor(storage, fed, PL.walletSecretFor(seed, fed)).put('ff0221', '01010000');
  const note = () => PL.healNote(storage, seed, fed, { now: () => at }), head = 'your wallet still has to be checked again, your balance may change';
  const intent = (more) => storage.setItem('arena.lock.intent.x.y', JSON.stringify({ atMs: at, submitting: true, txid: null, ...more }));
  assert.equal(note(), `${head}: it starts in a moment`);
  intent({});
  assert.equal(note(), `${head}: it waits because a stake of it is still being locked`);
  intent({ closed: at });
  assert.equal(note(), `${head}. A stake of an earlier round could not be checked. The whole wallet can be read again after 2026-12-31 10:01 UTC.`);
});

test('CRIT A an old "failed" over a stake that is out, the round never pressed again: a record is written and the stake is found', async () => {
  const w = bank(), r = roundAt(250000), storage = await oldFailedTry(w, r);
  strip(storage, r); age(storage, r, 180000);
  const ask = { seeds: [seed], curve: pageCurve, invite: INVITE, federationId: r.round.federationId, nodes: NODES, readRound: async () => r.round };
  assert.equal(await PL.noteStrayStakes(storage, ask), 1, 'the stray stake is noted');
});
test('CRIT A2 the same, its record still kept: the settle asks the wallet and finds it', async () => {
  const w = bank(), r = roundAt(255000), storage = await oldFailedTry(w, r), Client = w.client();
  age(storage, r, 180000);
  const rec = PL.recordsToCollect(storage, { tabSeed: seed }).unanswered[0];
  console.log('# A2 record kept: ' + !!rec);
  if (rec) assert.equal(await PL.settleUnanswered(storage, { rec, client: new Client(), ownWallet: async () => new Client(), federation: toHex(r.round.federationId), curve: pageCurve }), 'held');
});
const OPEN_LOBBY = 'A stake of an earlier round could not be checked yet. Open the lobby with your wallet online, then try again.';
test('CRIT A3 the whole read does not empty the only log that names the stake before the wallet was asked, past 2 days neither', async () => {
  const w = bank(), r = roundAt(260000), storage = await oldFailedTry(w, r);
  age(storage, r, 2 * 86400000 - 600000);
  assert.notEqual(await wholeRead(storage, w, r), 'read');
  age(storage, r, 660000);   // past the 2 days of every other stake: one answered look is still owed
  assert.equal(await wholeRead(storage, w, r), OPEN_LOBBY);
});
test('CRIT B the store was read back and the deposit scan wrote the witness row again (same operation id): no second stake', async () => {
  for (const step of [true, false]) {
    const w = bank(), r = roundAt(step ? 270000 : 275000), storage = await oldFailedTry(w, r), log = intentOf(storage, r).log;
    assert.match(log, /^2c/);
    emptied(storage, w, r);
    logged(storage, r, Date.now() + 1000, log.slice(2));
    if (step) { const p = await inTab(() => plays(storage, w.client(), r)); console.log('# B ' + JSON.stringify([p.use, p.refused, w.paid.length])); }
    else await inTab(() => press(storage, w.client(), r)).catch((e) => console.log('# B step ' + e.message));
    assert.equal(w.paid.length, 1, 'one stake in all');
  }
});
// an old "failed" is looked for outside a press too: the round may be over (kanban #7986)
const heldWords = /^A stake of an earlier round could not be checked yet\. The whole wallet can be read again after /;
test('#7986 an old "failed": a list that throws or is no list, or a wallet that cannot be opened, marks nothing; an answered one that names nothing lets the read go on', async () => {
  for (const [i, how] of ['throws', 'no list', 'no wallet'].entries()) {
    const w = bank(), r = roundAt(280000 + i * 1000), storage = await oldFailedTry(w, r, { out: false });
    age(storage, r, 180000);
    const before = intentOf(storage, r);
    const Bad = how === 'no wallet' ? null : listing(w, { list: how === 'throws' ? () => { throw new Error('closed'); } : () => 'null' }).D;
    await settleOwn(storage, w.client(), Bad);
    assert.deepEqual(intentOf(storage, r), before, how);
    assert.match(await wholeRead(storage, w, r), heldWords, how);
    if (how === 'no list') continue;   // answered, if with nothing readable: asked again the next day
    assert.deepEqual(await settleOwn(storage, w.client()), ['unnamed'], how);
    const { lookedMs, askedMs, ...after } = intentOf(storage, r);
    assert.deepEqual([after, lookedMs > 0, askedMs > 0], [before, true, true], how);
    assert.equal(await wholeRead(storage, w, r), 'read', how);
  }
});
test('#7986 an old "failed", the list names nothing, but no witness written before the intent: no mark, the read waits the 2 days', async () => {
  for (const [i, how] of ['none', 'written again after', 'time does not read'].entries()) {
    const w = bank(), r = roundAt(290000 + i * 1000), storage = await oldFailedTry(w, r, { out: false, used: how !== 'none' });
    if (how === 'written again after') { emptied(storage, w, r); logged(storage, r, Date.now() + 1000); }
    if (how === 'time does not read') { const st = PL.walletStoreFor(storage, r.round.federationId, PL.walletSecretFor(seed, r.round.federationId)); for (const [k] of JSON.parse(st.entries())) if (k.startsWith('2d')) { st.remove(k); st.put('2dff' + '5a'.repeat(32), ''); } }
    age(storage, r, 180000);
    await settleOwn(storage, w.client());
    assert.equal(intentOf(storage, r).lookedMs, undefined, how);
    assert.match(await wholeRead(storage, w, r), heldWords, how);
    age(storage, r, 2 * 86400000);
    assert.equal(await wholeRead(storage, w, r), 'read', how);
  }
});
test('#7986 two old "failed" of one wallet: the one whose stake is out is taken up, the other stays as it is, and only then the read goes on', async () => {
  const w = bank(), r = roundAt(293000), o = roundAt(296000), storage = await oldFailedTry(w, r), other = await oldFailedTry(w, o);
  w.locks.shift(); w.log.delete(intentOf(other, o).submitTag);   // the other one never went out
  for (const [k, v] of other.m) if (k.includes(toHex(o.id))) storage.m.set(k, v);
  age(storage, r, 180000);
  assert.match(await wholeRead(storage, w, r), heldWords);
  assert.deepEqual((await settleOwn(storage, w.client())).sort(), ['held', 'unnamed']);
  const a = intentOf(storage, r), b = intentOf(storage, o);
  assert.deepEqual([a.failed, !!a.txid, b.failed, b.txid, b.gone, b.failedRule, b.lookedMs > 0], [undefined, true, 'Failed to fetch', null, undefined, undefined, true]);
  assert.equal(await wholeRead(storage, w, r), 'read');
});
test('#7986 an old "failed": nothing is written for another seed\'s record, nor marked by a wallet that is not the player\'s own, nor asked in its first two minutes', async () => {
  const w = bank(), r = roundAt(299000), storage = await oldFailedTry(w, r);
  const ask = { seeds: [seed.map((x) => x ^ 1)], curve: pageCurve, invite: INVITE, federationId: r.round.federationId, nodes: NODES, readRound: async () => r.round };
  strip(storage, r); age(storage, r, -180000);   // younger than two minutes by its own time
  assert.equal(await PL.noteStrayStakes(storage, { ...ask, seeds: [seed] }), 0, 'not in its first two minutes');
  age(storage, r, 180000);
  const before = intentOf(storage, r);
  assert.equal(await PL.noteStrayStakes(storage, ask), 0, 'another seed');
  assert.equal(await PL.noteStrayStakes(storage, { ...ask, seeds: [seed] }), 1);
  const rec = PL.recordsToCollect(storage, { tabSeed: seed }).unanswered[0], Empty = bank().client();   // another wallet: no tag, no transaction
  await PL.settleUnanswered(storage, { rec, client: new Empty(), federation: toHex(r.round.federationId), curve: pageCurve });
  const { atMs, ...after } = intentOf(storage, r), { atMs: was, ...first } = before;
  assert.deepEqual(after, first);
});
test('#7986 in doubt, the store read back and the witness row written again: the empty list is no proof, one stake', async () => {
  const w = bank(), r = roundAt(305000), storage = await earlierTry(w, r, { answers: false }, unnamed, true);
  emptied(storage, w, r); logged(storage, r, Date.now() + 1000);
  const p = await inTab(() => plays(storage, w.client(), r));
  assert.equal(w.paid.length, 1, JSON.stringify([p.use, p.refused]));
});
// the real list starts at now + 30 s and goes back (fedimint-client oplog.rs paginate_operations_rev): an operation written under a fast clock is not in it
const windowed = (w, atMs) => { const { D } = listing(w); const own = D.prototype.locksByRefundKey; D.prototype.locksByRefundKey = async function (pk) { return atMs > Date.now() + 30000 ? '[]' : own.call(this, pk); }; return D; };
test('#7986 an old "failed", the clock an hour fast at the stake, set right since: no second stake', async () => {
  const w = bank(), r = roundAt(700000), s = await oldFailedTry(w, r); age(s, r, -3600000);
  const p = await inTab(() => plays(s, windowed(w, intentOf(s, r).atMs + 1000), r));
  assert.equal(w.paid.length, 1, JSON.stringify([p.use, p.refused]));
});
test('#7986 control: the same with the right clock, one stake', async () => {
  const w = bank(), r = roundAt(703000), s = await oldFailedTry(w, r);
  const p = await inTab(() => plays(s, windowed(w, intentOf(s, r).atMs + 1000), r));
  assert.equal(w.paid.length, 1, JSON.stringify([p.use, p.refused]));
});
test('#7986 an old "failed" never looked at: after 2 days the whole read waits for one answered look, and the stake is found', async () => {
  const w = bank(), r = roundAt(706000), s = await oldFailedTry(w, r); age(s, r, 2 * 86400000 + 1000);
  assert.equal(await wholeRead(s, w, r), OPEN_LOBBY);
  await settleOwn(s, w.client(), listing(w, { list: () => { throw new Error('closed'); } }).D);
  assert.equal(await wholeRead(s, w, r), OPEN_LOBBY, 'a list that did not answer is no look');
  assert.deepEqual([await settleOwn(s, w.client()), !!intentOf(s, r).txid], [['held'], true]);
});
test('#7986 an old "failed" over named seats, a lock client that lists no Arena lock: marked neither as looked nor as asked', async () => {
  for (const [i, how] of [{ arena: { claimKeys: ['aa'.repeat(32)], threshold: 1 } }, { submitted: { arena: true } }].entries()) {
    const w = bank(), r = roundAt(709000 + i * 1000), s = await oldFailedTry(w, r, { out: false }), k = [...s.m.keys()].find((x) => x.startsWith('arena.lock.intent.' + toHex(r.id)));
    s.setItem(k, JSON.stringify({ ...intentOf(s, r), ...how }));
    await settleOwn(s, listing(w, { list: () => '[]' }).D);
    assert.deepEqual([intentOf(s, r).lookedMs, intentOf(s, r).askedMs], [undefined, undefined]);
    const { D } = listing(w, { list: () => '[]' }); D.prototype.arenaLockKeptUnder = async () => 'null';
    const rk = recordKeys(s, toHex(r.id))[0], { askedMs, ...rec } = parsed(s.getItem(rk)); s.setItem(rk, JSON.stringify(rec));   // the record's own pause of a day is over
    await settleOwn(s, D);
    assert.deepEqual([intentOf(s, r).lookedMs > 0, intentOf(s, r).askedMs > 0], [true, true], 'one that lists them');
  }
});
test('#7986 a held transaction only a copy kept aside names, old "failed" on the intent: no second stake', async () => {
  const w = bank(), r = roundAt(712000), s = await oldFailedTry(w, r), k = [...s.m.keys()].find((x) => x.startsWith('arena.lock.intent.' + toHex(r.id))), l = w.locks[0];
  const { failed, ...was } = intentOf(s, r);
  s.setItem(k.replace('.intent.', '.orphan.') + '.' + (was.atMs - 1000), JSON.stringify({ ...was, atMs: was.atMs - 1000, txid: l.txid, claimPk: toHex(CLAIM), outputs: l.outputs.map((o) => ({ role: o.role, outIdx: o.out_idx, amountMsat: String(o.amount_msat), expiration: o.computed_expiration })) }));
  const p = await inTab(() => plays(s, w.client(), r));
  assert.equal(w.paid.length, 1, JSON.stringify([p.use, p.refused]));
});
const FED_B = new Uint8Array(32).fill(0xb7);
test('#7986 a round no seat hands any more is looked at by takeStrayBack, and the read goes on', async () => {
  const w = bank(), r = roundAt(810000), s = await oldFailedTry(w, r, { out: false }); strip(s, r); age(s, r, 2 * 86400000 + 1000);
  const unread = [];
  await PL.noteStrayStakes(s, { seeds: [seed], curve: pageCurve, invite: INVITE, federationId: r.round.federationId, nodes: NODES, readRound: async () => null, onUnread: (x) => unread.push(x) });
  assert.equal(unread.length, 1);
  await PL.takeStrayBack(s, { ...unread[0], curve: pageCurve, invite: INVITE, federationId: r.round.federationId, LockClient: w.client() });
  assert.deepEqual([intentOf(s, r).askedMs > 0, await wholeRead(s, w, r)], [true, 'read']);
});
for (const how of ['a federation whose invite is not known', 'a phrase no longer kept']) test('#7986 an old "failed" of ' + how + ', 30 days old: the whole read is not held for ever', async () => {
  const w = bank(), r = roundAt(how.includes('phrase') ? 820000 : 823000), s = await oldFailedTry(w, r, { out: false }); strip(s, r); age(s, r, 30 * 86400000);
  const unread = [], other = how.includes('phrase');
  const n = await PL.noteStrayStakes(s, { seeds: [other ? seed.map((x) => x ^ 1) : seed], curve: pageCurve, invite: INVITE, federationId: other ? r.round.federationId : FED_B, nodes: NODES, readRound: async () => r.round, onUnread: (x) => unread.push(x) });
  assert.deepEqual([n, unread.length], [0, 0], 'nothing looks at it');
  // the log at stake is the one with the witness: its read still waits
  assert.equal(await wholeRead(s, w, r), OPEN_LOBBY);
  const store = other ? { seed: seed.map((x) => x ^ 1), federationId: r.round.federationId } : { seed, federationId: FED_B };
  let read = 'read';
  try { await PL.readWholeWallet({ recoverAfresh: async () => {} }, { storage: s, ...store }); } catch (e) { read = e.waits; }
  assert.equal(read, 'read', 'another store is read');
});
test('#7986 an old "failed" with no witness that nothing looks at holds the whole read for 14 days, not longer', async () => {
  const w = bank(), r = roundAt(826000), s = await oldFailedTry(w, r, { out: false, used: false }); strip(s, r);
  assert.equal(intentOf(s, r).log || '', '', 'no witness');
  age(s, r, 13 * 86400000);
  assert.equal(await wholeRead(s, w, r), OPEN_LOBBY);
  age(s, r, 86400000);
  assert.equal(await wholeRead(s, w, r), 'read');
});
test('#7986 a round no seat hands, looked for in the wallet of ANOTHER federation: not marked as asked, its own log stays', async () => {
  const w = bank(), r = roundAt(830000), s = await oldFailedTry(w, r); strip(s, r); age(s, r, 2 * 86400000 + 1000);
  await PL.takeStrayBack(s, { roundIdHex: toHex(r.id), seed, order: 0, curve: pageCurve, invite: INVITE, federationId: FED_B, LockClient: bank().client() });
  const i = intentOf(s, r);
  assert.deepEqual([i.askedMs, await wholeRead(s, w, r)], [undefined, OPEN_LOBBY], 'stake is out, txid ' + i.txid);
});
test('#7986 a round no seat hands, no witness on the intent: the wallet asked does not say it is the right one, so nothing is marked', async () => {
  const w = bank(), r = roundAt(833000), s = await oldFailedTry(w, r, { used: false }); strip(s, r); age(s, r, 2 * 86400000 + 1000);
  assert.equal(intentOf(s, r).log || '', '', 'no witness');
  await PL.takeStrayBack(s, { roundIdHex: toHex(r.id), seed, order: 0, curve: pageCurve, invite: INVITE, federationId: FED_B, LockClient: bank().client() });
  assert.deepEqual([intentOf(s, r).askedMs, await wholeRead(s, w, r)], [undefined, OPEN_LOBBY]);
});
for (const gone of [false, true]) test('#7986 PLAY 1 refused for good (saved record), PLAY 2 an old "failed" that never went out: a new stake may be paid' + (gone ? ' (control: record marked gone)' : ''), async () => {
  const w = bank(), r = roundAt(800000 + (gone ? 3000 : 0)), s = await oldFailedTry(w, r, { out: false }), T1 = 'e1'.repeat(32);
  const k = [...s.m.keys()].find((x) => x.startsWith('arena.lock.intent.' + toHex(r.id)));
  s.setItem(k.replace('.intent.', '.saved.'), JSON.stringify({ state: 'refused', readFrom: 'lockAccepted', refusedMs: Date.now() - 200000, outpoint: { txid: T1, outIdx: '0' }, ...(gone ? { gone: 1 } : {}) }));
  const { D } = listing(w, { list: () => JSON.stringify([{ txid: T1, operation: 'op1', outputs: [] }]) });
  let said = 'paid'; try { await inTab(async () => (await press(s, D, r)).accepted); } catch (e) { said = e.message; }
  assert.equal(w.paid.length, 2, said + ' closed=' + !!(intentOf(s, r) || {}).closed);
});
test('#7986 a saved record "refused" from "not stored" reads alone is no refusal: the old "failed" beside it still closes the round, one stake', async () => {
  const w = bank(), r = roundAt(806000), s = await oldFailedTry(w, r, { out: false }), T1 = 'e1'.repeat(32);
  const k = [...s.m.keys()].find((x) => x.startsWith('arena.lock.intent.' + toHex(r.id)));
  s.setItem(k.replace('.intent.', '.saved.'), JSON.stringify({ state: 'refused', readFrom: 'lockStatus', refusedMs: Date.now() - 200000, outpoint: { txid: T1, outIdx: '0' } }));
  const { D } = listing(w, { list: () => JSON.stringify([{ txid: T1, operation: 'op1', outputs: [] }]) });
  await inTab(async () => (await press(s, D, r)).accepted).catch(() => {});
  assert.equal(w.paid.length, 1);
});


// ---- #7924: the round's key is the wallet frame's, the stake is the lobby's own wallet's, and the tab went before the lock client answered.
const LOGIN7924 = 'https://arena-verify.github.io';
/** A new lobby over what the closed tab left (`vault`), and the frame's own store (`frame`): the real hand loop and the real takeSavedLock. Answers what the frame said. */
async function nextLobby(vault, frame, r, extra = {}) {
  const session = browser(), said = []; keepPocketSeed(session);
  vault.setItem('arena.wallet.frame', `${LOGIN7924}/wallet.html`); vault.setItem('arena.wallet.login', `${LOGIN7924}/verify.html`);
  const lockOf = async (round, raw, aside) => {   // wallet-frame.js 'pocket.lock' without a contract: the row of this round, then takeLock
    const ok = round === toHex(r.id) && PL.takeSavedLock(frame, { roundId: r.id, playerPubkey: r.player, raw, aside: !!aside });
    said.push(ok); return ok ? { ok: true } : { ok: false, why: 'that lock is not kept' };
  };
  const p = startPocketLobby({ win: {}, doc: {}, session, local: vault, mount: () => ({ client: { lockOf, hello: async () => null }, state: { paired: true }, ready: Promise.resolve() }), ...extra });
  await new Promise((ok) => setTimeout(ok, 200)); p.stop(); return said;
}
const framedRun = async (fn) => { FRAMED = true; try { return await fn(); } finally { FRAMED = false; } };
const owedAt = async (store, w, r) => { const l = await lookAt(store, w.client(), r); return [l.stake && l.stake.state, l.refundMsat]; };
const listOf = async (w, vault, r) => { const C = w.client(); return JSON.parse(await new C().locksByRefundKey(intentOf(vault, r).refundPk)); };

/** The paying wallet's store in this browser, as the lock client writes it before it sends: the operation's row in its log. */
const logRow = (vault, r) => PL.walletStoreFor(vault, r.round.federationId, PL.walletSecretFor(seed, r.round.federationId)).put(PL.lockLogRow(intentOf(vault, r).submitTag), '00');
const look = (r, C, opened = []) => ({ seeds: [toHex(seed)], federations: [toHex(r.round.federationId)], open: async (s, f, use) => { opened.push([s, f]); return use(new C()); } });

test('#7924 RED framed stake, tab gone before the answer: the next lobby brings it to the frame, and it is owed back after its expiry', async () => {
  const w = arenaBank(), r = arenaRoundAt(97000), vault = await framedRun(() => neverAnswered(w, r)), frame = browser();
  const C = w.client(); logRow(vault, r);
  const said = await nextLobby(vault, frame, r, { everyMs: 50, nameLeft: () => nameLeftLocks(vault, look(r, C)) });
  chain.height += 1000;
  assert.deepEqual([said.at(-1), ...await owedAt(frame, w, r)], [true, 'owed', paidMsat(w, w.paid[0])]);
});
test('#7924 cause: the lock is out, the intent names no transaction, no collect record is there, and the paying wallet names it by the refund key', async () => {
  const w = arenaBank(), r = arenaRoundAt(98000), vault = await framedRun(() => neverAnswered(w, r)), i = intentOf(vault, r);
  assert.deepEqual([w.paid.length, i.submitting, i.txid, kept(vault, toHex(r.id))], [1, true, null, null]);
  assert.deepEqual((PL.recordsToCollect(vault, { tabSeed: seed }).unanswered || []).length, 0);
  assert.deepEqual((await listOf(w, vault, r)).map((l) => l.txid), w.paid);
});
test('#7924 control: framed and the answer came: the same lobby and frame bring it back', async () => {
  const w = arenaBank(), r = arenaRoundAt(99000), vault = await framedRun(() => answeredNoRecord(w, r)), frame = browser();
  const said = await nextLobby(vault, frame, r); chain.height += 1000;
  assert.deepEqual([said.at(-1), ...await owedAt(frame, w, r)], [true, 'owed', paidMsat(w, w.paid[0])]);
});
test('#7924 control: pocket off, no answer: the page asks its own wallet and the stake is owed back', async () => {
  const w = arenaBank(), r = arenaRoundAt(100000), storage = await neverAnswered(w, r);
  await settles(storage, w.client()); chain.height += 1000;
  assert.deepEqual(await owedAt(storage, w, r), ['owed', paidMsat(w, w.paid[0])]);
});
test('#7924 the cure by hand: the intent named from the paying wallet\'s list before the hand-over is enough', async () => {
  const w = arenaBank(), r = arenaRoundAt(101000), vault = await framedRun(() => neverAnswered(w, r)), frame = browser(), k = intentKey(vault, r), [f] = await listOf(w, vault, r);
  vault.setItem(k, JSON.stringify({ ...intentOf(vault, r), txid: f.txid, operation: f.operation, outputs: f.outputs.map((o) => ({ role: o.role, outIdx: o.out_idx, amountMsat: String(o.amount_msat),
    expiration: o.computed_expiration, contractId: o.computed_contract_id, fallbackAfter: o.computed_fallback_after })) }));
  const said = await nextLobby(vault, frame, r); chain.height += 1000;
  assert.deepEqual([said.at(-1), ...await owedAt(frame, w, r)], [true, 'owed', paidMsat(w, w.paid[0])]);
});

test('#7924 no store holds the row: no wallet is opened, the record stays, and it is asked again next time', async () => {
  const w = arenaBank(), r = arenaRoundAt(102000), vault = await framedRun(() => neverAnswered(w, r)), k = intentKey(vault, r), was = vault.getItem(k), opened = [];
  assert.deepEqual([await nameLeftLocks(vault, look(r, w.client(), opened)), opened.length, vault.getItem(k)], [0, 0, was]);
  logRow(vault, r);
  assert.deepEqual([await nameLeftLocks(vault, look(r, w.client(), opened)), opened, intentOf(vault, r).txid], [1, [[toHex(seed), toHex(r.round.federationId)]], w.paid[0]]);
});
test('#7924 the wallet does not answer: the record stays as it is and it is asked again', async () => {
  const w = arenaBank(), r = arenaRoundAt(103000), vault = await framedRun(() => neverAnswered(w, r)), k = intentKey(vault, r), opened = [];
  logRow(vault, r);
  const was = vault.getItem(k), Silent = class extends w.client() { async locksByRefundKey() { return new Promise(() => {}); } };
  for (let i = 1; i <= 2; i++) assert.deepEqual([await nameLeftLocks(vault, { ...look(r, Silent, opened), answerMs: 50, now: () => Date.now() + i * 15000 }), opened.length, vault.getItem(k)], [0, i, was]);
});
test('#7924 a young intent is a live tab\'s: no wallet is opened and nothing is touched', async () => {
  const w = arenaBank(), r = arenaRoundAt(104000), vault = await framedRun(() => neverAnswered(w, r)), k = intentKey(vault, r), was = vault.getItem(k), opened = [];
  logRow(vault, r);
  const atMs = intentOf(vault, r).atMs;
  assert.deepEqual([await nameLeftLocks(vault, { ...look(r, w.client(), opened), now: () => atMs + PL.LOCK_INTENT_LIVE_MS - 1 }), opened.length, vault.getItem(k)], [0, 0, was]);
});
