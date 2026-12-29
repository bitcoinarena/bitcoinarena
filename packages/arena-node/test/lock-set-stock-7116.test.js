// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7116 (rulings #4428 / #4431 (d)): a seat that did not see an entry's locks itself checks them at the federation - also in a round whose locks are
// stock contracts (testnet4), for which arenaLockStands answers null: "check it as a stock lock", not "the federation does not hold it".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NETWORK_ID_REGTEST, NETWORK_ID_TESTNET4 } from '../../arena-protocol/src/genesis-ids.js';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';
import { lockPort } from './lock-fixture.js';
import { LockSetBook } from '../src/lock-set-book.js';
import { lockSetEntryCheck } from '../src/lock-set-entry-check.js';
import { lockSetOf, lockSetId, lockSetViewId, LOCK_SET_WINDOW_MS, LOCK_SET_FINAL_AFTER_MS } from '../../arena-protocol/src/lock-set.js';
import { arenaLockFor, arenaLockContractId, namedClaims, namedClaimKeys, lockStallBlocks, fallbackAfterFor } from '../../arena-protocol/src/arena-lock.js';
import { lockFieldsToJson, refundKeyOf } from '../../arena-protocol/src/stake-lock.js';
import { netStakeMsat } from '../../arena-protocol/src/payout.js';
import { networkOf } from '../../arena-protocol/src/constants.js';
import { toHex, fromHex, sha256 } from '../../arena-protocol/src/hash.js';

const CLOSE = 1_900_000_000_000;
const LAT_MS = 20;
const rand = (n = 32) => new Uint8Array(randomBytes(n));
const tick = () => new Promise((ok) => setTimeout(ok, 5));
const at = (o) => `${toHex(o.txid)}:${o.outIdx}`;

/** Entry C of a round of `networkId` at `protocolVersion`, its stake and fee locks made at the federation at height 1000. */
async function lockedC({ networkId, protocolVersion, nodes }) {
  const rid = rand();
  const contract = { networkId, protocolVersion, censusHeight: 170000, stakeExpiryBlocks: 144, settlementSlots: 7, nodes, stakeMsat: 1_000_000n, entryCloseMs: BigInt(CLOSE) };
  const feePreimage = rand(), key = rand();
  const entry = { roundId: rid, playerPubkey: key, stakeMsat: 1_000_000n, feeMsat: 40_000n, donationMsat: 0n, stakeCommitment: rand(), feePreimage,
    stakePoint: Uint8Array.from([2, ...rand()]), stakeLockOutpoint: { txid: rand(), outIdx: 0n }, feeLockOutpoint: { txid: rand(), outIdx: 1n } };
  const port = lockPort();
  const arena = new Map();
  port.arenaStatus = async (o) => { const f = arena.get(at(o));
    return { blockCount: port.height, stored: f ? { contractId: toHex(arenaLockContractId(f)), blocksLeft: f.expiration - port.height, expiration: f.expiration, fallbackAfter: f.fallbackAfter } : null }; };
  const claimPk = Uint8Array.from([2, ...rand()]);
  const expiration = port.height + contract.stakeExpiryBlocks;
  const named = namedClaims(contract);
  const make = (kind, amountMsat, bytes) => {
    if (!named) return { paymentImage: { kind: kind === 'stake' ? 'point' : 'hash', bytes }, amountMsat, claimPk, refundPk: refundKeyOf(key), expiration };
    const { seatKeys, threshold } = namedClaimKeys(contract);
    return { ...arenaLockFor({ kind, entry, roundId: rid, seatKeys, threshold, amountMsat, imageBytes: bytes }), expiration,
      fallbackAfter: fallbackAfterFor(expiration, lockStallBlocks(networkOf(networkId)), contract.stakeExpiryBlocks), arena: true };
  };
  const stake = make('stake', netStakeMsat(entry), entry.stakePoint), fee = make('fee', entry.feeMsat, sha256(feePreimage));
  for (const [o, f] of [[entry.stakeLockOutpoint, stake], [entry.feeLockOutpoint, fee]]) { if (named) arena.set(at(o), f); else await port.put(o, f); }
  return { rid, contract, entry, port, stake, fee, claimPk, named };
}

/** The shipped check of a seat that holds entry C and not its locks: the peers serve the locks (GET /order-locks), the federation holds them. */
const checkOf = (c, entryHex, { fields = null, port = c.port, claimKeyOf = () => c.claimPk } = {}) => lockSetEntryCheck({ round: { entry: () => new Uint8Array(1) }, peersOf: () => ['http://s0'], portOf: async () => port, claimKeyOf,
  fetchFn: async () => new Response(JSON.stringify(fields || { stake: lockFieldsToJson(c.stake), fee: lockFieldsToJson(c.fee) })),
  decode: () => c.entry, idOf: () => fromHex(entryHex), federationOf: () => ({ ok: true, federationId: new Uint8Array(32).fill(9) }) });

/** The round's lock set over its window: seats 0-3 saw A, B and C, seats 4-5 missed C, the seventh sends its view {A,B,C} and is then down. */
async function playSet({ networkId, protocolVersion }) {
  const seat = (name) => { const secret = rand(); return { name, secret, pubkey: schnorr.getPublicKey(secret) }; };
  const honest = [0, 1, 2, 3, 4, 5].map((i) => seat(`s${i}`)), m = seat('m');
  const committee = [...honest, m].map((s) => s.pubkey);
  const c = await lockedC({ networkId, protocolVersion, nodes: committee });
  const { rid, contract } = c;
  const A = toHex(rand()), B = toHex(rand()), C = toHex(rand());
  let now = CLOSE;
  const books = new Map(), wire = [], said = [];
  const deliver = () => { for (let i = 0; i < wire.length;) { if (wire[i].due <= now) wire.splice(i, 1)[0].run(); else i++; } };
  const fetchFn = (u, o = {}) => new Promise((ok, no) => {
    const host = new URL(u).host;
    if (host === 'm') { ok(o.method === 'POST' ? { ok: true, body: null } : { ok: true, text: async () => JSON.stringify({ views: [], signatures: [] }), body: null }); return; }
    const b = books.get(host); if (!b) { no(new Error('down')); return; }
    const body = o.method === 'POST' ? o.body : null;
    wire.push({ due: now + LAT_MS, run: () => {
      if (body !== null) { b.take(rid, JSON.parse(body)); ok({ ok: true, body: null }); return; }
      const text = JSON.stringify(b.state(rid)); ok({ ok: true, text: async () => text, body: null });
    } });
  });
  const b = honest.map((s, i) => {
    const round = { db: new DatabaseSync(':memory:'), signerNodes: () => committee, now: () => now, pubkey: s.pubkey, identity: { secret: s.secret, pubkey: s.pubkey } };
    const peers = [...honest.map((h) => h.name), 'm'].filter((n) => n !== s.name).map((n) => `http://${n}`);
    const check = checkOf(c, C);
    const verifyEntry = async (r, k, e) => { const v = await check(r, k, e); said.push({ seat: i, v }); return v; };
    const bk = new LockSetBook({ round, peersOf: () => peers, roundOf: () => contract, viewOf: () => (i < 4 ? [A, B, C] : [A, B]), verifyEntry, fetchFn });
    books.set(s.name, bk);
    return bk;
  });
  let sent = false;
  for (let t = CLOSE + 10; t <= CLOSE + LOCK_SET_WINDOW_MS - 10; t += 5) {
    now = t;
    if (!sent) {
      const set = lockSetOf({ roundId: rid, entries: [A, B, C] }), setId = lockSetId(set);
      const view = { key: toHex(m.pubkey), atMs: t, entries: set.entries.map(toHex), sig: toHex(schnorr.sign(lockSetViewId({ setId, atMs: t }), m.secret)) };
      for (const bk of b) bk.take(rid, { views: [view] });
      sent = true;
    }
    deliver();
    if ((t - CLOSE) % 100 === 0) for (const bk of b) await bk.step(rid);
    if ((t - CLOSE) % 20 === 0) await tick();
    deliver();
  }
  now = CLOSE + LOCK_SET_WINDOW_MS + LOCK_SET_FINAL_AFTER_MS + 100;
  deliver();
  const facts = b.map((bk, i) => { const st = bk.state(rid), mine = (st.signatures || []).find((x) => x.key === toHex(honest[i].pubkey));
    return { seat: i, signed: mine ? mine.entries.length : null, certified: st.entries ? st.entries.length : null, void: st.void }; });
  const played = b.filter((bk) => { const x = bk.certified(rid); return x && x.entries.includes(A) && x.entries.includes(B); }).length;
  return { facts, played, said, named: c.named };
}

const NODES = Array.from({ length: 7 }, (_, i) => new Uint8Array(32).fill(i + 1));
const ID = '33'.repeat(32);
const stock = () => lockedC({ networkId: NETWORK_ID_TESTNET4, protocolVersion: 42, nodes: NODES });
const ask = (c, more) => checkOf(c, ID, more)(c.rid, c.contract, ID);
const json = (c, stake = {}, fee = {}) => ({ stake: lockFieldsToJson({ ...c.stake, ...stake }), fee: lockFieldsToJson({ ...c.fee, ...fee }) });

test('stock locks the federation holds as the entry names them - true, also past the freshness of the lock door', async () => {
  const c = await stock();
  assert.equal(c.named, false, 'a testnet4 round locks to the stock contract');
  assert.equal(await ask(c), true);
  c.port.height += 20;
  assert.equal(await ask(c), true, 'the views are the evidence of the time (ruling #4431)');
});

test('a stock lock that is not there, not the entry\'s, or expired - false', async () => {
  const gone = await stock(); gone.entry.stakeLockOutpoint = { txid: rand(), outIdx: 0n };
  assert.equal(await ask(gone), false, 'nothing at the outpoint');
  const noFee = await stock(); noFee.entry.feeLockOutpoint = { txid: rand(), outIdx: 1n };
  assert.equal(await ask(noFee), false, 'no fee lock');
  const c = await stock();
  assert.equal(await ask(c, { fields: json(c, { expiration: c.stake.expiration + 1 }) }), false, 'another contract than the one held');
  assert.equal(await ask(c, { fields: json(c, { amountMsat: c.stake.amountMsat - 1n }) }), false, 'another amount');
  assert.equal(await ask(c, { claimKeyOf: () => Uint8Array.from([2, ...rand()]) }), false, 'another claim key than the round\'s');
  const old = await stock(); old.port.height = old.stake.expiration;
  assert.equal(await ask(old), false, 'expired');
});

test('a seat that could not tell says so - null, asked again', async () => {
  const c = await stock();
  assert.equal(await ask(c, { claimKeyOf: () => null }), null, 'no claim key here yet');
  assert.equal(await ask(c, { port: { ...c.port, status: async () => { throw new Error('unreachable'); } } }), null, 'the federation out of reach');
});

for (const [name, networkId] of [['stock locks (testnet4)', NETWORK_ID_TESTNET4], ['Arena locks (regtest)', NETWORK_ID_REGTEST]])
  test(`${name}: two seats that missed one entry sign the same set as the four that saw it`, async () => {
    const r = await playSet({ networkId, protocolVersion: 42 });
    assert.ok(r.said.length > 0, 'the two seats asked the check');
    assert.equal(r.played, 6, JSON.stringify(r.facts));
  });
