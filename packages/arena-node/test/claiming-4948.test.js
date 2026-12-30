// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// NO ACK, SHARE, SUBMIT OR FORFEIT LEAVES A SEAT BEFORE THE RECORD IT RESTS ON IS ON THE DISK (kanban #4948). A power loss is played on the seat's own
// file: its WAL cut back to what the last synced commit left, and the store opened again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, rmSync, statSync, truncateSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import * as curve from '../src/curve.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { LockSettlement, SUBMITTING } from '../src/settlement.js';
import { Forfeit } from '../src/forfeit.js';
import { PAYOUT, createReservePayouts, nonceOf, planIdOf, recordDigestOf } from '../src/reserve-payout.js';
import { encodeCommitments, decodeCommitments, encodeShare } from '../src/pool-wire.js';
import { trustedDealerSplit } from '../../arena-protocol/src/frost.js';
import { evenGroupSecret } from '../../arena-protocol/src/frost-bip340.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { world, NODE_KEYS, PROPOSAL } from './reserve-payout-fixture.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const RID = b32(0x71), TXID = 'ab'.repeat(32), MESSAGE = b32(0x0a), LOSER = b32(0x12), FED = 'cd'.repeat(32);
const SECRET = evenGroupSecret(0x51515n, curve).secret;
const DEAL = trustedDealerSplit({ secret: SECRET, max: 2, min: 2, coefficients: [0x77n], curve });
const signed = (message) => schnorr.sign(message, Uint8Array.from(Buffer.from(SECRET.toString(16).padStart(64, '0'), 'hex')));

/** A seat's store in a file. `afterPowerLoss()` opens what the disk holds of it now; `full.off = true` keeps synchronous = FULL from taking effect. */
function storeOnDisk(t) {
  const dir = mkdtempSync(join(tmpdir(), 'claiming-4948-')), path = join(dir, 'seat.db');
  const db = openStore(path), open = [db], full = { off: false };
  t.after(() => { for (const d of open) d.close(); rmSync(dir, { recursive: true, force: true }); });
  db.exec('PRAGMA foreign_keys = OFF; PRAGMA wal_checkpoint(TRUNCATE)');
  const wal = () => statSync(`${path}-wal`).size, exec = db.exec.bind(db);
  let before = null, synced = 0, syncs = 0;
  db.exec = (sql) => {
    if (sql === 'PRAGMA synchronous = FULL') { if (full.off) return undefined; before = wal(); }
    const out = exec(sql);
    if (sql === 'PRAGMA synchronous = 1' && before !== null) { if (wal() > before) { synced = wal(); syncs++; } before = null; }
    return out;
  };
  return {
    db, path, full, syncs: () => syncs,
    checkpoint() { exec('PRAGMA wal_checkpoint(TRUNCATE)'); synced = 0; },
    afterPowerLoss() {
      const lost = join(dir, `lost-${open.length}.db`);
      copyFileSync(path, lost); copyFileSync(`${path}-wal`, `${lost}-wal`); truncateSync(`${lost}-wal`, synced);
      const back = openStore(lost); open.push(back);
      return new Round(back);
    },
  };
}

/** A seat of a two-seat round whose settlement claims `locks` locks: `ls` its settlement, `forfeit` its forfeits. */
function seatOn(db, { id = 1, locks = 3 } = {}) {
  const round = new Round(db);
  round.get = () => null;
  const claims = Array.from({ length: locks }, (_, outIdx) => ({ outpoint: { txid: b32(0x52), outIdx: BigInt(outIdx) } }));
  const m = { ok: true, named: false, txid: TXID, message: MESSAGE, claimPk: DEAL.groupPublicKey, needed: 2, signerNode: DEAL.shares[id - 1], claims,
    contract: { protocolVersion: 2, nodes: [b32(1), b32(2)], settlementSlots: 2 }, plan: { claims, payouts: [], stakeShares: [], nonce: new Uint8Array(8) } };
  const random = (n) => crypto.getRandomValues(new Uint8Array(n));
  const ls = new LockSettlement(round, { curve, random });
  for (const built of ['message', 'fedMessage', 'lateMessage']) ls[built] = async () => m;
  ls.planOf = async () => ({ ok: true, anyFed: true, split: { settlements: [{ federation: FED }] } });
  ls.confirmSoon = () => {};
  const forfeit = new Forfeit(round, { curve, random });
  forfeit.message = async () => ({ ...m, stakes: () => null, outpoint: `${toHex(b32(0x52))}:9` });
  return { round, ls, forfeit, m };
}
const ackable = (s) => { s.m.contract = { ...s.m.contract, protocolVersion: 22 }; s.m.ackTable = { roundId: RID, rows: [] }; return s; };
const fates = (round) => round.db.prepare('SELECT state FROM lock_fates').all().map((r) => r.state);
/** Both seats' commitments, and a list of them. */
const committed = async (part, ...seats) => (await Promise.all(seats.map((s) => s[part].commit(RID, part === 'forfeit' ? LOSER : {})))).map((c) => c.commitment);

/** Seat 1 settling with seat 2 as its peer: `submits` what its federation was handed. */
function settling(db) {
  const one = seatOn(db), two = seatOn(openStore(), { id: 2 }), submits = [];
  const answer = (bytes) => ({ ok: true, headers: null, arrayBuffer: async () => Uint8Array.from(bytes).buffer, text: async () => '' });
  one.ls.peersFor = () => ['http://two'];
  one.ls.fetcher = async (url, o) => {
    const door = new URL(url).pathname;
    if (door === '/settle-commit') return answer(encodeCommitments([(await two.ls.commit(RID)).commitment]));
    if (door === '/settle-share') return answer(encodeShare((await two.ls.share(RID, decodeCommitments(new Uint8Array(o.body)))).share));
    if (door === '/settle-signature') { await one.handed?.(); return answer([]); }
    return { ok: false, text: async () => 'no such door' };
  };
  one.ls.portFor = async () => ({ settle: async ({ signature }) => { submits.push(toHex(signature)); one.submitted?.(); return { accepted: true, payoutsStored: [null], locksAfter: [{}] }; } });
  return { ...one, one, submits };
}

test('#4948 ten locks are claimed in one synced commit before the ack', async (t) => {
  const disk = storeOnDisk(t), seat = ackable(seatOn(disk.db, { locks: 10 }));
  assert.equal((await seat.ls.ack(RID)).ok, true);
  assert.deepEqual(fates(disk.afterPowerLoss()), Array(10).fill('CLAIMING'));
  assert.equal(disk.syncs(), 1);
});

test('#4948 a conflict on the last lock leaves no earlier one CLAIMING, and the ack is refused', async (t) => {
  const disk = storeOnDisk(t), seat = ackable(seatOn(disk.db));
  const put = seat.round.putLockFate.bind(seat.round);
  let asked = 0;
  seat.round.putLockFate = (row) => { asked++; return !row.outpoint.endsWith(':2') && put(row); };
  const got = await seat.ls.ack(RID);
  assert.equal(got.ok, false);
  assert.equal(got.bytes, undefined);
  assert.equal(asked, 3);
  assert.deepEqual(fates(seat.round), []);
});

for (const [name, where, scope] of [['the round\'s', {}, null], ['a federation\'s', { federation: FED }, `fed:${FED}`], ['a late entry\'s', { entry: LOSER }, `late:${toHex(LOSER)}`]]) {
  test(`#4948 ${name} settlement taken from a peer survives a power loss: its row, its moves and its signature`, async (t) => {
    const disk = storeOnDisk(t), seat = seatOn(disk.db), signature = signed(MESSAGE);
    assert.equal((await seat.ls.take(RID, signature, where)).ok, true);
    const back = disk.afterPowerLoss();
    const row = where.federation ? back.fedLockSettlement(RID, FED) : where.entry ? back.lateLockSettlement(RID, LOSER) : back.lockSettlement(RID);
    assert.equal(row?.state, SUBMITTING);
    const [kept] = scope ? back.scopedSettlementTxidsOf(RID, scope) : back.settlementTxidsOf(RID);
    assert.equal(kept.claims.length, 3);
    assert.equal(toHex(kept.signature), toHex(signature));
  });
}

test('#4948 at the submit the disk holds the row, its moves and its signature', async (t) => {
  const disk = storeOnDisk(t), s = settling(disk.db);
  let back = null;
  s.one.submitted = () => { back = disk.afterPowerLoss(); };
  await s.ls.settle(RID);
  assert.equal(s.submits.length, 1);
  assert.equal(back.lockSettlement(RID)?.state, SUBMITTING);
  assert.equal(toHex(back.settlementTxidsOf(RID)[0].signature), s.submits[0]);
  assert.equal(back.lockSettlementMoves(RID).claims.length, 3);
});

test('#4948 the acks a share stands on and a kept forfeit survive a power loss', (t) => {
  const disk = storeOnDisk(t), round = new Round(disk.db);
  round.putSettlementAcks({ roundId: RID, scope: '', txid: TXID, tableId: b32(3), table: b32(4), acks: b32(5) });
  assert.equal(disk.afterPowerLoss().settlementAcksOf(RID).length, 1);
  round.putForfeit({ entryId: LOSER, roundId: RID, message: MESSAGE, signature: new Uint8Array(64), claimPk: DEAL.groupPublicKey });
  assert.notEqual(disk.afterPowerLoss().forfeit(LOSER), null);
});

/** Each way a store refuses a write-ahead record; answers what ends it. */
const REFUSED = {
  'FULL does not take effect': ({ full }) => { full.off = true; return () => { full.off = false; }; },
  'another connection writes': ({ path }) => { const other = new DatabaseSync(path); other.exec('BEGIN IMMEDIATE'); return () => { other.exec('COMMIT'); other.close(); }; },
};
for (const [name, refuseWrites] of Object.entries(REFUSED)) {
  test(`#4948 a refused record lets nothing leave (${name}): no ack, no share, no forfeit share, no submit; asked again, each does`, async (t) => {
    const disk = storeOnDisk(t), seat = seatOn(disk.db), peer = seatOn(openStore(), { id: 2 });
    const list = await committed('ls', seat, peer), back = await committed('forfeit', seat, peer);
    const leaves = {
      share: () => seat.ls.share(RID, list),
      ack: () => ackable(seat).ls.ack(RID),
      'forfeit share': () => seat.forfeit.share(RID, LOSER, back),
    };
    for (const [what, ask] of Object.entries(leaves)) {
      const again = refuseWrites(disk);
      await assert.rejects(ask, /did not take effect|database is locked/, what);
      again();
      assert.equal((await ask()).ok, true, what);
    }

    const d2 = storeOnDisk(t), s = settling(d2.db);
    let again = null;
    s.one.handed = () => { again ??= refuseWrites(d2); };
    await assert.rejects(s.ls.settle(RID), /did not take effect|database is locked/);
    assert.equal(s.submits.length, 0);
    again();
    s.one.handed = null;
    await s.ls.settle(RID);
    assert.equal(s.submits.length, 1);
  });
}

test('#4948 a reserve payout\'s plan and signed attempt are on the disk before a share, its transaction before the hand-in', async (t) => {
  const disks = NODE_KEYS.map(() => storeOnDisk(t));
  const w = world({ more: (i) => ({ db: disks[i].db }) });
  for (const d of disks) d.checkpoint();   // the payout's own tables, made by world()
  const row = (i, table) => disks[i].afterPowerLoss().db.prepare(`SELECT * FROM ${table} WHERE proposal = ?`).all(PROPOSAL);
  const shared = [];
  const { share } = w.seats[1].api;
  w.seats[1].api.share = async (b) => { const r = await share(b); if (b.kind === 'tx') shared.push({ ok: r.ok, state: row(1, 'reserve_payouts')[0]?.state, inputs: row(1, 'reserve_payout_inputs').length, signed: row(1, 'reserve_payout_signed').length }); return r; };
  const { settle } = w.port, handed = [];
  w.port.settle = async (a) => { if (a.signature) handed.push(row(0, 'reserve_payouts')[0]); return settle(a); };
  const [got] = await w.seats[0].api.round({ height: 500 });
  assert.equal(got.state, PAYOUT.PAID, got.why);
  assert.equal(shared.length, 1);
  assert.equal(shared[0].ok, true);
  assert.equal(shared[0].state, PAYOUT.PLANNED);
  assert.ok(shared[0].inputs > 0);
  assert.equal(shared[0].signed, 1);
  assert.deepEqual(handed.map((r) => [r?.state, r?.submit_sig?.length]), [[PAYOUT.SUBMITTING, 128]]);
});

test('#4948 a reserve refund is on the disk before the hand-in', async (t) => {
  const disk = storeOnDisk(t);
  const w = world({ gatewayFails: true, more: (i) => (i === 0 ? { db: disk.db } : {}) });
  disk.checkpoint();
  await w.seats[0].api.round({ height: 500 });
  w.fed.height = 1000 + 144 + 1;
  const { settle } = w.port, handed = [];
  w.port.settle = async (a) => { if (a.signature) handed.push(disk.afterPowerLoss().db.prepare('SELECT state FROM reserve_payouts').all().map((r) => r.state)); return settle(a); };
  await w.seats[0].api.round({ height: 700 });
  assert.deepEqual(handed, [[PAYOUT.REFUNDING]]);
});

test('#4948 a reserve payout whose record the store refuses is neither signed nor handed in, and is paid once on the next pass', async (t) => {
  const disk = storeOnDisk(t);
  const w = world({ more: (i) => (i === 0 ? { db: disk.db } : {}) });
  disk.full.off = true;
  const [planned] = await w.seats[0].api.round({ height: 500 });
  assert.equal(planned.ok, false);
  assert.match(planned.why, /the store refused it/);
  assert.equal(w.seats[0].api.stateOf(PROPOSAL), null);

  disk.full.off = false;
  const { share } = w.seats[1].api;
  w.seats[1].api.share = async (b) => { const r = await share(b); disk.full.off = true; return r; };   // seat 0 has signed: its SUBMITTING row is refused
  const [signedOnly] = await w.seats[0].api.round({ height: 500 });
  assert.match(signedOnly.why, /not moved to SUBMITTING/);
  assert.equal(w.fed.submits.length, 0);

  w.seats[1].api.share = share;
  disk.full.off = false;
  await w.seats[0].api.round({ height: 501 });
  assert.equal(w.fed.submits.length, 1);
  assert.equal(w.fed.payments.length, 1);
});

test('#4948 a guardian\'s plans handed on cost a seat that signs nothing for that federation no disk write each', async (t) => {
  const { db } = storeOnDisk(t);
  let synced = 0;
  const exec = db.exec.bind(db);
  db.exec = (sql) => { if (sql === 'PRAGMA synchronous = FULL') synced++; return exec(sql); };
  const secret = b32(0x11), guardian = toHex(schnorr.getPublicKey(secret));
  const payouts = createReservePayouts({ db, me: '22'.repeat(32), curve, random: (n) => new Uint8Array(randomBytes(n)), passed: () => [], leaderboards: () => [], moves: () => [],
    guardians: () => new Map([[FED, { members: [guardian], key: null, needed: 1, signer: null, peers: [] }]]),
    reserveRows: () => [], portOf: async () => null, keepRow: () => {}, broadcast: () => {}, heightNow: () => 500, log: () => {} });
  for (let i = 1; i <= 10; i++) {
    const plan = { proposal: toHex(b32(i)), federation: FED, nonce: toHex(nonceOf(toHex(b32(i)))), refunds: [] };
    const rec = { proposal: plan.proposal, planId: planIdOf(plan), federation: FED, state: PAYOUT.PLANNED, plan, from: guardian };
    const got = await payouts.learn({ ...rec, sig: toHex(schnorr.sign(recordDigestOf(rec), secret)) });
    assert.equal(got.ok, true, got.why);
  }
  assert.equal(synced, 0);
});
