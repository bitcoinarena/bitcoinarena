// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as curve from '../src/curve.js';
import { LockSettlement, GONE_MARGIN_BLOCKS } from '../src/settlement.js';
import { schnorr } from '../src/schnorr.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { encodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { DELIVERED, FAILED, computePayoutTable, withGoneStakes } from '../../arena-protocol/src/payout.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const RID = b32(0x61);
const CONTRACT = encodeRoundContract({ networkId: NETWORK_ID_REGTEST, configHash: b32(1), censusConfirmations: 1, gameVerifySlots: 7, settlementSlots: 7,
  gameId: NEXTBLOCK_GAME_ID, simCoreHash: b32(9), committeeTimeMs: 0n, randomnessRule: 'bitcoin-block-hash', startTimeMs: 1n, entryCloseMs: 2n,
  objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID,
  stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'], donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000,
  censusRoot: b32(2), stakeMsat: 100000n, bondMinSats: 50000n, blockTicks: 4920, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
  timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [], protocolVersion: 2 });
const CLAIM_PK = new Uint8Array(33).fill(2);
const STAKE = 100000n;
const entry = (n, outcome, score) => ({ entryId: b32(0x10 + n), pubkey: b32(0x20 + n), stakeMsat: STAKE, feeMsat: 0n, donationMsat: 0n, outcome, score });
const W = entry(1, DELIVERED, 5), L1 = entry(2, FAILED, 0), L2 = entry(3, FAILED, 0);
const outpointOf = (e) => `${toHex(b32(0x40 + e.pubkey[0]))}:0`;

// A round's SUBMITTING settlement over two locks of which one left and one stands can never land: the seat settles over the standing one.
// A settlement that landed, or may have, stays as it was. kanban #8190.
import { createHash } from 'node:crypto';
const at = (c) => `${toHex(c.outpoint.txid)}:${String(c.outpoint.outIdx)}`;
function seat(round, goneAt, log, { answer = () => undefined, claimPk = CLAIM_PK, share } = {}) {
  round.get = (rid) => (toHex(rid) === toHex(RID) ? { contract: CONTRACT } : null);
  const byId = new Map([W, L1, L2].map((e) => [toHex(e.entryId), e]));
  round.stakeLock = (eid) => { const e = byId.get(toHex(eid));
    return { outpoint: outpointOf(e), fields: { paymentImage: { kind: 'hash', bytes: '' }, amountMsat: String(STAKE), claimPk: toHex(claimPk), refundPk: toHex(Uint8Array.from([2, ...e.pubkey])), expiration: 1000 } }; };
  const landed = new Set();
  const port = {
    fees: async () => ({ ppm: 0n, baseMsat: 0n }),
    settle: async ({ claims, signature }) => {
      const names = claims.map(at).sort();
      const gone = names.find((n) => goneAt.has(n));
      const txid = createHash('sha256').update(names.join()).digest('hex');
      if (signature) { log.push({ submit: names }); return gone ? { accepted: false, txid, error: `the guardians hold no lock at ${gone}` } : { accepted: true, txid }; }
      if (gone) throw new Error(`the guardians hold no lock at ${gone}`);
      log.push({ build: names });
      return { message: '00'.repeat(32), txid };
    },
    status: async (o) => { const k = `${toHex(o.txid)}:${String(o.outIdx)}`; const said = answer(k);
      if (said === 'throw') throw new Error('the guardians did not answer');
      const lock = [W, L1, L2].map(outpointOf).includes(k) && !goneAt.has(k) && said !== 'gone';
      return { blockCount: 500, stored: lock || landed.has(k) ? { contractId: 'cd'.repeat(32), blocksLeft: 100 } : null }; },
  };
  const ls = new LockSettlement(round, { curve, port, dkg: { signerNodeFor: () => ({ ok: true, signerNode: { id: 1, share }, pool: { groupPublicKey: claimPk } }) },
    stakeSecrets: { open: async () => ({ ok: true, preimage: b32(0x99) }) }, winnings: { sendsFor: () => new Map() } });
  ls.turn = async () => ({ mine: true, place: 0 });   // this seat's turn, no send planned: neither is under test
  ls.planSends = async () => ({ ok: true });
  ls.sendWinnings = async () => null;
  ls.entriesOnRecord = () => ({ ok: true, entries: [W, L1, L2] });
  return ls;
}
const passes = async (ls, n = 6) => { const whys = []; for (let i = 0; i < n; i++) { const r = await ls.settle(RID).catch((e) => ({ why: `threw: ${e.message}` })); whys.push(String(r.why)); } return whys; };
const triedFprime = (log) => log.some((x) => (x.build || x.submit).join() === outpointOf(L2));

test('control: no settlement signed yet when the lock leaves - the seat goes on to build the settlement without it', async () => {
  const log = [], whys = await passes(seat(new Round(openStore(':memory:')), new Set([outpointOf(L1)]), log));
  console.log('CONTROL', JSON.stringify({ log, whys }));
  assert.ok(triedFprime(log));
});

test('SUBMITTING on T, never handed in; one of its two locks leaves: the seat still settles with the lock that stands', async () => {
  const goneAt = new Set(), log = [], round = new Round(openStore(':memory:'));
  const first = seat(round, goneAt, log);
  const m = await first.message(RID);
  assert.equal(m.ok, true, m.why);
  assert.equal(m.claims.length, 2);
  // what settle() writes before it hands the transaction in (settlement.js: keepMoves, then #putRow SUBMITTING); the seat stops there
  first.keepMoves(RID, m);
  round.putLockSettlement({ roundId: RID, txid: m.txid, message: m.message, signature: new Uint8Array(64).fill(1), state: 'SUBMITTING', why: 'about to submit' });
  goneAt.add(outpointOf(L1));
  log.length = 0;
  const again = seat(round, goneAt, log);   // the seat started again over the same store
  const whys = await passes(again);
  await again.recover().catch(() => {});
  const row = round.lockSettlement(RID);
  console.log('FACTS', JSON.stringify({ log, whys, state: row.state, why: row.why }));
  assert.ok(triedFprime(log), `never built without the gone lock; row ${row.state}: ${row.why}`);
});

test('T handed in and refused because one of its two locks left on the way: the next passes settle with the lock that stands', async () => {
  const goneAt = new Set(), log = [], round = new Round(openStore(':memory:'));
  const ls = seat(round, goneAt, log);
  const m = await ls.message(RID);
  const sig = new Uint8Array(64).fill(1);
  ls.keepMoves(RID, m);
  round.putLockSettlement({ roundId: RID, txid: m.txid, message: m.message, signature: sig, state: 'SUBMITTING', why: 'about to submit' });
  goneAt.add(outpointOf(L1));
  const state = await ls.recordSubmit(RID, m, sig, { accepted: false, error: 'the guardians hold no lock' }, '');   // settle()'s own next step
  log.length = 0;
  const whys = await passes(ls);
  console.log('FACTS2', JSON.stringify({ state, log, whys }));
  assert.ok(triedFprime(log), `never built without the gone lock; submit recorded as ${state}`);
});

// T on the disk as SUBMITTING over L1 and L2, as settle() writes it before the submit
async function insideT(round, goneAt, log) {
  const first = seat(round, goneAt, log), m = await first.message(RID), signature = new Uint8Array(64).fill(1);
  assert.equal(m.ok, true, m.why);
  first.keepMoves(RID, m);
  round.putLockSettlement({ roundId: RID, txid: m.txid, message: m.message, signature, state: 'SUBMITTING', why: 'about to submit' });
  log.length = 0;
  return { m, signature };
}
const submits = (log) => log.filter((x) => x.submit).length;

test('n1: T lands between the two reads of the lock that stood: neither in nor out, the row stays, nothing is built', async () => {
  const goneAt = new Set(), log = [], round = new Round(openStore(':memory:'));
  const { m } = await insideT(round, goneAt, log);
  goneAt.add(outpointOf(L1));
  const oneLook = () => { let n = 0; return { answer: (k) => (k === outpointOf(L2) && ++n > 1 ? 'gone' : undefined) }; };
  const saw = await seat(round, goneAt, log, oneLook()).federationSaw(RID, round.lockSettlement(RID));
  assert.equal(saw.verdict, 'mixed', saw.why);
  await passes(seat(round, goneAt, log, oneLook()), 1);
  const row = round.lockSettlement(RID);
  assert.equal(row.state, 'SUBMITTING', row.why);
  assert.equal(row.txid, m.txid);
  assert.deepEqual(log, []);
});

test('n2: T landed and its answer was lost, payouts redeemed: never REFUSED, never submitted again', async () => {
  const goneAt = new Set(), log = [], round = new Round(openStore(':memory:'));
  const { m, signature } = await insideT(round, goneAt, log);
  goneAt.add(outpointOf(L1)); goneAt.add(outpointOf(L2));
  const ls = seat(round, goneAt, log);
  assert.notEqual(await ls.recordSubmit(RID, m, signature, { accepted: false, error: 'the answer was lost' }, ''), 'REFUSED');
  const whys = await passes(ls);
  await ls.recover();
  const row = round.lockSettlement(RID);
  assert.ok(whys.every((w) => /neither in nor out/.test(w)), whys.join(' | '));
  assert.equal(row.state, 'SUBMITTING', row.why);
  assert.equal(row.txid, m.txid);
  assert.equal(submits(log), 0);
});

test('n3: a lock read that throws is not a gone lock: the row is unchanged', async () => {
  const goneAt = new Set(), log = [], round = new Round(openStore(':memory:'));
  const { m } = await insideT(round, goneAt, log);
  const ls = seat(round, goneAt, log, { answer: (k) => (k === outpointOf(L1) ? 'throw' : undefined) });
  const whys = await passes(ls);
  await ls.recover().catch(() => {});
  const row = round.lockSettlement(RID);
  assert.ok(whys.every((w) => /did not answer/.test(w)), whys.join(' | '));
  assert.equal(row.state, 'SUBMITTING');
  assert.equal(row.txid, m.txid);
  assert.equal(row.why, 'about to submit');
  assert.deepEqual(log, []);
});

test('n4: T can never land and another txid of the round may still: the row moves to it, not to REFUSED', async () => {
  const goneAt = new Set(), log = [], round = new Round(openStore(':memory:'));
  const { m } = await insideT(round, goneAt, log);
  const other = createHash('sha256').update(outpointOf(L2)).digest('hex'), signature = new Uint8Array(64).fill(3);
  round.putSettlementTxid({ roundId: RID, txid: other, message: m.message, signature, claims: [outpointOf(L2)], payouts: m.plan.payouts.length });
  goneAt.add(outpointOf(L1));
  const ls = seat(round, goneAt, log);
  ls.turn = async () => ({ mine: false, why: 'not under test' });   // the pass ends behind the federation's answer
  await passes(ls, 2);
  const row = round.lockSettlement(RID);
  assert.equal(row.state, 'SUBMITTING', row.why);
  assert.equal(row.txid, other, row.why);
  assert.equal(toHex(row.signature), toHex(signature));
  assert.deepEqual(log, []);
});

test('two federation rows SUBMITTING, both dead: an ask at a door for one does not use up the release of the other', async () => {
  const goneAt = new Set([outpointOf(L1)]), round = new Round(openStore(':memory:'));
  const ls = seat(round, goneAt, []);
  const port = { status: async (o) => ({ blockCount: 500, stored: [W, L2].map(outpointOf).includes(`${toHex(o.txid)}:${String(o.outIdx)}`) ? { contractId: 'cd'.repeat(32), blocksLeft: 100 } : null }) };
  ls.portForFederation = async () => port;
  const rows = ['aa', 'bb'].map((x) => ({ federation: x.repeat(32), txid: x.repeat(31) + '01' }));
  for (const { federation, txid } of rows) {
    const next = { roundId: RID, txid, message: new Uint8Array(32), signature: new Uint8Array(64) };
    round.putScopedSettlementTxid({ ...next, scope: `fed:${federation}`, claims: [outpointOf(L1), outpointOf(L2)], payouts: 1 });
    round.putFedLockSettlement({ ...next, federation, state: 'SUBMITTING', why: 'about to submit' });
  }
  // both asked well within 10 s; what the door builds afterwards is not under test
  for (const { federation } of rows) await ls.take(RID, new Uint8Array(64), { federation }).catch(() => null);
  assert.deepEqual(rows.map(({ federation }) => round.fedLockSettlement(RID, federation).state), ['REFUSED', 'REFUSED']);
});

// kanban #8190: the mark that keeps the asking going is one per scope (the round's row, each federation's row)
const FEDA = 'aa'.repeat(32), FEDB = 'bb'.repeat(32), FEE_GONE = `${'ee'.repeat(32)}:0`;
async function askedAfter(scopes, between = () => {}) {
  const goneAt = new Set([outpointOf(L1)]), round = new Round(openStore(':memory:'));
  const ls = seat(round, goneAt, []);
  round.entriesOf = () => [W, L1, L2].map((e) => ({ entryId: e.entryId }));
  const port = { status: async (o) => { const k = `${toHex(o.txid)}:${String(o.outIdx)}`;
    return { blockCount: 500, stored: [W, L2].map(outpointOf).includes(k) ? { contractId: 'cd'.repeat(32), blocksLeft: 100 } : null }; } };
  ls.portForFederation = async () => port;
  for (const [federation, claims] of scopes) {
    const next = { roundId: RID, txid: federation.slice(2) + '01', message: new Uint8Array(32), signature: new Uint8Array(64) };
    round.putScopedSettlementTxid({ ...next, scope: `fed:${federation}`, claims, payouts: 1 });
    round.putFedLockSettlement({ ...next, federation, state: 'SUBMITTING', why: 'about to submit' });
  }
  let asked = 0;
  ls.settle = async () => { asked++; return { ok: false, why: 'not under test' }; };
  for (const [federation] of scopes) await ls.take(RID, new Uint8Array(64), { federation }).catch(() => null);
  for (const [federation] of scopes) assert.equal(round.fedLockSettlement(RID, federation).state, 'REFUSED');
  between(round);
  // the seat's own 2 s timer: waited for until it asks, or until none is armed any more
  while (ls.retryTimers.size && !asked) await new Promise((r) => setTimeout(r, 50));
  for (const timer of ls.retryTimers) clearTimeout(timer);
  return asked;
}
const A = [FEDA, [outpointOf(L1), outpointOf(L2)]];   // a stake lock left: the next build is another
const B = [FEDB, [outpointOf(L2), FEE_GONE]];         // only a fee lock left: nothing newly gone

test('two federations: A released with a stake newly gone, B refused with only a fee lock gone: the round is asked again soon', async () => {
  assert.ok((await askedAfter([A, B])) > 0);
});

test('one scope refused with nothing newly gone: the asking ends', async () => {
  assert.equal(await askedAfter([B]), 0);
});

test('A released, its row ACCEPTED by then: the asking ends', async () => {
  assert.equal(await askedAfter([A, B], (round) => {
    const row = round.fedLockSettlement(RID, FEDA);
    for (const state of ['SUBMITTING', 'ACCEPTED']) round.putFedLockSettlement({ roundId: RID, federation: FEDA, txid: row.txid, message: row.message, signature: row.signature, state, why: 'in' });
    assert.equal(round.fedLockSettlement(RID, FEDA).state, 'ACCEPTED');
  }), 0);
});

// kanban #8190: a txid that was given up is not built, signed or kept at the seat's other doors either
const OTHER = 'ab'.repeat(32), SECRET = Uint8Array.from({ length: 32 }, (_, i) => (i === 31 ? 1 : 0));
const giveUp = (round, txid) => round.putLockSettlement({ roundId: RID, txid, message: new Uint8Array(32), signature: new Uint8Array(64).fill(1), state: 'REFUSED', why: 'it can never land: test' });
// a seat whose signer node holds a real key (secret 1, its point G has an even y)
const signing = () => { const round = new Round(openStore(':memory:')); const ls = seat(round, new Set(), [], { claimPk: curve.pointFromScalar(1n), share: 1n }); ls.random = (n) => new Uint8Array(n).fill(7); return { round, ls }; };

for (const given of [true, false]) {
  const name = given ? 'the row was given up on the asked txid' : 'control, the row was given up on another txid';

  test(`commit door, ${name}: ${given ? 'refused, no nonce handed' : 'a nonce is handed'}`, async () => {
    const { round, ls } = signing();
    const { txid } = await ls.message(RID);
    giveUp(round, given ? txid : OTHER);
    const r = await ls.commit(RID, { txid });
    if (!given) return assert.ok(r.ok && r.commitment, r.why);
    assert.match(String(r.why), /^given up: /);
    assert.equal(r.commitment, undefined);
  });

  test(`share, ${name}: ${given ? 'refused, no share handed' : 'a share is handed'}`, async () => {
    const { round, ls } = signing();
    const { txid } = await ls.message(RID);
    const c = await ls.commit(RID, { txid });
    assert.ok(c.ok, c.why);
    giveUp(round, given ? txid : OTHER);
    // the key signs at 5: four more commitments fill the list
    const others = [2, 3, 4, 5].map((id) => ({ id, hiding: curve.pointFromScalar(BigInt(id)), binding: curve.pointFromScalar(BigInt(id + 10)) }));
    const r = await ls.share(RID, [c.commitment, ...others]);
    if (!given) return assert.ok(r.ok && r.share !== undefined, r.why);
    assert.match(String(r.why), /^given up: /);
    assert.equal(r.share, undefined);
  });

  test(`take, ${name}: ${given ? 'a valid signature is not kept, the row stays REFUSED' : 'a valid signature is kept'}`, async () => {
    const { round, ls } = signing();
    const m = await ls.message(RID);
    giveUp(round, given ? m.txid : OTHER);
    const r = await ls.take(RID, schnorr.sign(m.message, SECRET));
    const row = round.lockSettlement(RID);
    if (!given) { assert.ok(r.ok, r.why); assert.equal(row.state, 'SUBMITTING'); return assert.equal(row.txid, m.txid); }
    assert.match(String(r.why), /^given up: /);
    assert.equal(row.state, 'REFUSED');
    assert.equal(row.why, 'it can never land: test');
  });

  // the fallback claim exists for a named lock only: its build is a stand-in body, no batch kept
  test(`fallback, ${name}: ${given ? 'refused' : 'goes on past the check'}`, async () => {
    const { round, ls } = signing();
    const T = 'cd'.repeat(32);
    ls.fallbackMessage = async () => ({ ok: true, named: true, txid: T, bodyId: T, claims: [], needed: 1, payouts: [], plan: { payouts: [], claims: [] } });
    giveUp(round, given ? T : OTHER);
    const r = await ls.settleFallback(RID).catch((e) => ({ why: `threw: ${e.message}` }));
    console.log('FALLBACK', given, String(r.why).slice(0, 160));
    if (given) assert.match(String(r.why), /^given up: /); else assert.doesNotMatch(String(r.why), /given up/);
    assert.equal(round.lockSettlement(RID).state, 'REFUSED');
  });
}
