// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7453: A STAKE IS NEVER BOTH PLAYED AND SIGNED BACK. A lock kept as an older closed round's refused lock is taken back by its own claimed entry until
// a forfeit of it is begun. The forfeit asks the federation for the contract id between its reading of the stake and its mark RETURNING, and an entry that
// staked the lock in that wait was counted with the lock's return signed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keyPair, returnSig } from './refused-lock-fixture.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import { ed25519 } from '@noble/curves/ed25519.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { lockRound, openLockRound } from './lock-round-fixture.js';
import { b32, rand, secretScalar, STAKE } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { feldmanGroup, tweakPoint } from '../src/curve.js';
import { Forfeit } from '../src/forfeit.js';
import { verifyStakeLock, verifyFeeLock } from '../src/stake-lock-signer-node.js';
import { dealHandout, encodeHandout, handoutId } from '../../arena-protocol/src/handout.js';
import { FIELD, scalarFrom32 } from '../../arena-protocol/src/shares.js';
import { encodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { entryFeeMsat } from '../../arena-protocol/src/fee.js';
import { netStakeMsat } from '../../arena-protocol/src/payout.js';
import { refundKeyOf, lockFieldsToJson } from '../../arena-protocol/src/stake-lock.js';
import { lockClaimDigest } from '../../arena-protocol/src/lock-claim.js';
import { toHex, sha256 } from '../../arena-protocol/src/hash.js';

const post = async (d, path, body) => { const r = await fetch(`http://127.0.0.1:${d.port}${path}`, { method: 'POST', body }); return `${r.status} ${(await r.text()).slice(0, 260)}`; };
const asked = async (p) => { const said = await p; assert.match(said, /^201/, 'setup'); return said; };

/** An older closed round and a live one of the same two seats. */
async function twoRounds() {
  const old = await lockRound({});
  try {
    skipTo(Number(old.c.entryCloseMs) + 125000);   // past its close and the unentered grace (120 s)
    const live = await openLockRound(old, { endMs: testNow() + 3600000 });
    skipTo(Math.max(testNow(), Number(live.c.committeeTimeMs) + 20));
    assert.equal(toHex(live.claimPk), toHex(old.claimPk), 'setup: one committee, one claim key');
    return { old, live };
  } catch (e) { await old.close(); throw e; }
}

/** A player with a handout of each round under one stake point, his entry of the live one, and its two locks at the federation. */
async function player({ old, live }, { key, secret }) {
  const preimage = secretScalar(), session = ed25519.utils.randomSecretKey(), feeSecret = rand(32);
  const deal = async (rid) => { const e = rand(32); const d = await dealHandout({ preimage, signerNodes: live.c.nodes, roundId: rid, playerPubkey: key, ephemeralSecret: e, ephemeralPubkey: feldmanGroup.pointX(e),
    coefficients: [scalarFrom32(rand(32)) % FIELD], needed: 2, curve: feldmanGroup }); assert.equal(d.ok, true, d.why); return d.handout; };
  const hOld = await deal(old.rid), hLive = await deal(live.rid);
  const outpoint = { txid: rand(32), outIdx: 0n }, feeOutpoint = { txid: rand(32), outIdx: 1n };
  const entry = { roundId: live.rid, playerPubkey: key, sessionPubkey: ed25519.getPublicKey(session), stakeCommitment: sha256(preimage), stakeMsat: STAKE, feeMsat: entryFeeMsat(STAKE), donationMsat: 0n,
    joinTick: 0, worldSecret: new Uint8Array(32), vssSharesRef: handoutId(hLive), stakePoint: hLive.commitments[0], feePreimage: feeSecret, stakeLockOutpoint: outpoint, feeLockOutpoint: feeOutpoint, claimKeyAttestationRef: b32(0x9a) };
  const eid = entryId(entry), common = { claimPk: live.claimPk, refundPk: refundKeyOf(key), expiration: live.port.height + 144 };
  const fields = { paymentImage: { kind: 'point', bytes: entry.stakePoint }, amountMsat: netStakeMsat(entry), ...common };
  const feeFields = { paymentImage: { kind: 'hash', bytes: sha256(feeSecret) }, amountMsat: entry.feeMsat, ...common };
  await live.port.put(outpoint, fields); await live.port.put(feeOutpoint, feeFields);
  const op = `${toHex(outpoint.txid)}:0`;
  return { hOld, hLive, entry, eid, fields, feeFields, op, sign: (round, id, kind = 'stake') => returnSig(round, id, kind === 'fee' ? { outpoint: `${toHex(feeOutpoint.txid)}:1`, fields: feeFields } : { outpoint: op, fields }, secret),
    keep: (d) => post(d, `/refused-lock?round=${toHex(old.rid)}`, JSON.stringify({ outpoint: op, fields: lockFieldsToJson(fields) })),
    claim: (d) => post(d, `/lock-claim?entry=${toHex(eid)}`, schnorr.sign(lockClaimDigest(eid), preimage)),
    stake: (d) => post(d, `/lock?entry=${toHex(eid)}`, JSON.stringify(lockFieldsToJson(fields))),
    fee: (d) => post(d, `/fee-lock?entry=${toHex(eid)}`, JSON.stringify(lockFieldsToJson(feeFields))),
    at: (d) => ({ staked: !!d.round.stakeLock(eid), counted: !!d.round.stakeSeen(eid), fate: (d.round.lockFate(op) || {}).state || null }) };
}

const als = new AsyncLocalStorage(), share = Forfeit.prototype.share;
Forfeit.prototype.share = function (...a) { return als.run({ seat: toHex(this.round.pubkey) }, () => share.apply(this, a)); };

for (const raced of [false, true]) test(`a lock is never both staked and signed back (${raced ? 'POST /lock lands while the seat asks the federation for the contract id' : 'POST /lock after the return'})`, { timeout: 110000 }, async () => {
  const w = await twoRounds(), { old, live } = w;
  try {
    const p = await player(w, keyPair());
    for (const d of old.nodes) { await asked(post(d, '/handout', encodeHandout(p.hOld))); await asked(p.keep(d)); }
    for (const d of old.nodes) { await asked(post(d, '/handout', encodeHandout(p.hLive))); await asked(post(d, '/entry', encodeEntryContract(p.entry))); await asked(p.claim(d)); await asked(p.fee(d)); }
    const locks = [], contractId = live.port.contractId.bind(live.port), done = new Set();
    live.port.contractId = async (f) => {
      const at = als.getStore(), id = await contractId(f);
      if (raced && at && !done.has(at.seat)) { done.add(at.seat); await als.exit(async () => locks.push(await p.stake(old.nodes.find((d) => toHex(d.round.pubkey) === at.seat)))); }
      return id;
    };
    const r = await fetch(`http://127.0.0.1:${old.a.port}/forfeit?round=${toHex(old.rid)}&entry=${toHex(handoutId(p.hOld))}&sig=${p.sign(old, handoutId(p.hOld))}`), back = `${r.status} ${(await r.text()).slice(0, 200)}`;
    if (!raced) for (const d of old.nodes) locks.push(await p.stake(d));
    const at = old.nodes.map(p.at);
    console.log('  FACTS', JSON.stringify({ raced, back, locks, at }));
    if (raced) { assert.ok(locks.length && locks.every((x) => /^201/.test(x)), 'setup: the lock came inside the wait'); assert.ok(at.some((s) => s.counted), 'the stake that came first is played'); }
    else { assert.match(back, /^200/, 'the return is signed'); assert.ok(at.every((s) => !s.staked), 'and the entry is refused after it'); }
    for (const s of at) assert.ok(!(s.staked && s.fate === 'RETURNING'), `one seat counts the stake AND signed it back: ${JSON.stringify(at)}`);
  } finally { await old.close(); }
});

/** Every order of the steps of `ops` (name -> how many steps), each op's own in their order. */
function orders(ops) {
  const names = Object.keys(ops).filter((k) => ops[k] > 0);
  return names.length ? names.flatMap((k) => orders({ ...ops, [k]: ops[k] - 1 }).map((o) => [k, ...o])) : [[]];
}

/*
 * EVERY ORDER AT ONE SEAT, AND SEVEN OF THEM. The seat's own code runs, cut where it waits for the federation: the return ask reads (step 1), then marks and
 * gives its share (step 2); the lock is read (1), then written (2); the lock claim and the entry's other lock come at any moment. A seat decides alone and
 * asks no other, so seven seats can end in every mix of what one can end in - and in no other.
 */
const PICK = 'a plain pick in a round that became an order book';
const CASES = {
  // the lock is kept as an older round's refused lock, no entry holds it (kanban #7453)
  'a kept refused lock': { kind: 'stake', opts: { refusedNow: () => 'its entries are closed' } },
  // an entry of the older round holds it, without a claim (kanban #7719): outside its round's lock set and never counted, or a counted plain pick
  'a held stake outside the lock set': { kind: 'stake', held: ['stake'], opts: { lockSetOut: async () => 'that lock is not in the round\'s certified lock set' } },
  'a counted pick\'s stake': { kind: 'stake', held: ['stake', 'fee'], opts: { bookStanding: () => ({ book: false, wrongType: PICK }) } },
  'a counted pick\'s fee lock': { kind: 'fee', held: ['stake', 'fee'], opts: { bookStanding: () => ({ book: false, wrongType: PICK }) } },
};
for (const [name, { kind, held = null, opts }] of Object.entries(CASES)) test(`${name}: over every order in which its return, the new entry's locks and claim reach the seats, never five shares beside five seats that count the new entry`, { timeout: 110000 }, async () => {
  const w = await twoRounds(), { old, live } = w, d = old.a;
  try {
    const all = orders({ back: 2, [kind]: 2, claim: 1, [kind === 'fee' ? 'stake' : 'fee']: 1 });
    assert.equal(all.length, 180);
    // and both answers in the same moment: the return's last look and its mark are one step, with no room for the lock between them
    for (const both of [`back+${kind}`, `${kind}+back`]) all.push(['claim', kind === 'fee' ? 'stake' : 'fee', 'back', kind, both]);
    // a step that asks the federation about the lock in question waits here until its order lets it go on
    let current = null, p = null;
    const waitsFor = (fn, mine) => async (x) => { const op = current, v = await fn(x); if (op && mine(x)) { op.waits(); await op.go; } return v; };
    const plain = live.port, port = Object.create(plain), at = () => (kind === 'fee' ? p.entry.feeLockOutpoint : p.entry.stakeLockOutpoint);
    port.status = waitsFor(plain.status.bind(plain), (o) => toHex(o.txid) === toHex(at().txid)); port.contractId = waitsFor(plain.contractId.bind(plain), (f) => f.paymentImage.kind === (kind === 'fee' ? 'hash' : 'point'));
    const forfeits = new Forfeit(d.round, { dkg: d.dkg, port, curve: { ...feldmanGroup, tweakPoint }, random: rand, peersFor: () => [], ...opts });
    const begin = async (run) => {
      const op = {}; op.go = new Promise((r) => { op.open = r; }); const waiting = new Promise((r) => { op.waits = r; });
      current = op; op.done = run(); await Promise.race([waiting, op.done]); current = null;
      return op;
    };
    const verify = (which, eid, on) => (which === 'fee' ? verifyFeeLock : verifyStakeLock)({ round: d.round, port: on, entryIdBytes: eid, fields: which === 'fee' ? p.feeFields : p.fields, claimPk: live.claimPk });
    const ends = new Map(), other = { hiding: feldmanGroup.pointFromScalar(secretScalar()), binding: feldmanGroup.pointFromScalar(secretScalar()) };
    for (const [i, order] of all.entries()) {
      p = await player(w, keyPair());
      d.round.rememberHandout({ id: handoutId(p.hOld), roundId: old.rid, bytes: encodeHandout(p.hOld) });
      let id;
      if (held) {
        // the same player's entry of the older round, on the very same locks
        const one = { ...p.entry, roundId: old.rid, vssSharesRef: handoutId(p.hOld) };
        id = entryId(one);
        d.round.db.prepare('INSERT INTO entries (entry_id, round_id, contract, joined_ms) VALUES (?, ?, ?, ?)').run(Buffer.from(id), Buffer.from(old.rid), encodeEntryContract(one), d.round.now());
        for (const which of held) { const v = await verify(which, id, plain); assert.equal(v.ok, true, `setup ${i}: ${v.why}`); }
        assert.equal(!!d.round.stakeSeen(id), held.length === 2, 'setup: counted with both');
      } else { const kept = await p.keep(d); assert.match(kept, /^201/, `setup ${i}`); id = d.round.refusedLockAt(p.op).handoutId; }
      const sig = p.sign(old, id, kind), c = await forfeits.commit(old.rid, id, kind, { own: true, sig }); assert.equal(c.ok, true, `setup ${i}: ${c.why}`);
      const list = [c.commitment, { ...other, id: String(c.commitment.id) === '1' ? 2 : 1 }].sort((x, y) => Number(x.id) - Number(y.id));
      d.round.rememberHandout({ id: handoutId(p.hLive), roundId: live.rid, bytes: encodeHandout(p.hLive) });
      const taken = await post(d, '/entry', encodeEntryContract(p.entry)); assert.match(taken, /^201/, `setup ${i}`);
      const running = {}, said = {}, start = { back: () => forfeits.share(old.rid, id, list, kind, { own: true, sig }), [kind]: () => verify(kind, p.eid, port) };
      for (const step of order) {
        if (step === 'claim') said.claim = await p.claim(d);
        else if (step.includes('+')) { const both = step.split('+'); for (const k of both) running[k].open(); for (const k of both) said[k] = await running[k].done; }
        else if (!start[step]) said[step] = await verify(step, p.eid, plain);
        else if (!running[step]) running[step] = await begin(start[step]);
        else { running[step].open(); said[step] = await running[step].done; }
      }
      assert.match(said.claim, /^20/, `setup ${i}`);
      const lockAt = `${toHex(at().txid)}:${at().outIdx}`, end = `${said.back.ok ? 'share' : '-'} ${d.round.stakeLock(p.eid) && d.round.feeLock(p.eid) && d.round.stakeSeen(p.eid) ? 'counted' : '-'}`;
      if (!ends.has(end)) ends.set(end, []);
      ends.get(end).push(order.join(' '));
      assert.equal(said.back.ok, (d.round.lockFate(lockAt) || {}).state === 'RETURNING', `the mark goes with the share: ${order.join(' ')}`);
    }
    console.log('  FACTS', name, JSON.stringify([...ends].map(([k, v]) => [k, v.length, v[0]])));
    assert.ok([...ends.keys()].some((k) => k.startsWith('share')) && ends.has('- counted'), 'both ways were gone');
    // seven seats, each ending in any of these
    const kinds = [...ends.keys()], worst = [];
    const mix = (left, from, shares, counted) => {
      if (!left) { if (shares >= 5 && counted >= 5) worst.push([shares, counted]); return; }
      for (let k = from; k < kinds.length; k++) mix(left - 1, k, shares + (kinds[k].startsWith('share') ? 1 : 0), counted + (kinds[k].endsWith('counted') ? 1 : 0));
    };
    mix(7, 0, 0, 0);
    assert.deepEqual([worst, ends.get('share counted') ?? []], [[], []], 'five seats give the lock back and five count the entry');
  } finally { await old.close(); }
});
