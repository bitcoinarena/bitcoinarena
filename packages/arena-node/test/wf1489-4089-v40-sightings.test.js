// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4089, ruling #4402 (version 40): A SIGHTING IS THE BOND'S KEYED VOTE MINED IN THE PHASE. wf1489-r60-census-1's split (a pivotal bond
// serving its off-chain sighting to one seat before activation-1 and to the other after) cannot happen: both seats read the same blocks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { createProposals, seenMessage, isLate } from '../src/proposals.js';
import { createBallotTally } from '../src/ballot-tally.js';
import { proposalId, decodeConfigProposalBody, encodeConfigProposalBody, proposalBodyId, encodeVote, voteMessage, CHOICE, CLASS, SCHEDULES, REPEAL_SCHEDULES, configHashOf } from '../../arena-protocol/src/ballot.js';
import { depositOutputsExpected, depositCommitmentScript } from '../../arena-protocol/src/ballot-chain.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const le = (n, bytes) => Uint8Array.from({ length: bytes }, (_, i) => Number((BigInt(n) >> BigInt(8 * i)) & 0xffn));
const tx = (fill, outs) => Uint8Array.from([...le(2, 4), 1, ...new Uint8Array(32).fill(fill), ...le(0, 4), 0, ...le(0xffffffff, 4),
  outs.length, ...outs.flatMap((o) => [...le(o.sats, 8), o.script.length, ...o.script]), ...le(0, 4)]);
const secret = new Uint8Array(32).fill(1); const proposer = schnorr.getPublicKey(secret);
const pk = (i) => Uint8Array.from([0x02, ...schnorr.getPublicKey(new Uint8Array(32).fill(i))]);
const SET = [{ recipientPk: pk(2), shareBps: 6000, label: 'a' }, { recipientPk: pk(3), shareBps: 4000, label: 'b' }];
const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const NET = new Uint8Array(32).fill(0x4e);
const G = Uint8Array.of(7, 7, 7), X = Uint8Array.of(1, 2, 3), Y = Uint8Array.of(4, 5, 6);
const GENESIS = { configHash: configHashOf(G), config: G };
const sk = (i) => (i === 1 ? secret : new Uint8Array(32).fill(0x30 + i));
const CENSUS = [1, 2, 3].map((i) => ({ pubkey: schnorr.getPublicKey(sk(i)), outpoint: `${String(i).repeat(64)}:0`, bondSats: [0, 50, 30, 20][i], protocolVersions: [39, 40] }));   // kanban #4089: 40 in force (all the capital lists it)
const chain = new Map();
// a bound deposit at `height` for G -> `cfg`, activating at `act` (regtest 1 / 6 / 1)
function deposit(fill, height, block, cfg, act) {
  const body = { networkId: NET, parent: GENESIS.configHash, configHash: configHashOf(cfg), config: cfg, class: CLASS.DESIGN, activationHeight: act, proposer };
  const outs = depositOutputsExpected(1000, SET).outputs.map((o) => ({ sats: o.sats, script: o.script }));
  const raw = tx(fill, [...outs, { sats: 0, script: depositCommitmentScript(body) }]);
  const depositTxid = Uint8Array.from(parseTransaction(raw).txid);
  chain.set(toHex(Uint8Array.from(depositTxid).reverse()), { raw, height, block });
  const p = { ...body, depositTxid };
  return { proposal: toHex(Uint8Array.from([...encodeConfigProposalBody(p), ...schnorr.sign(proposalBodyId(p), secret, new Uint8Array(32).fill(fill))])), blockHash: block };
}
const idOf = (r) => { const b = fromHex(r.proposal); return toHex(proposalId({ ...decodeConfigProposalBody(b.subarray(0, b.length - 64)), signature: b.slice(b.length - 64) })); };
const Q = deposit(8, 199, '19'.repeat(32), Y, 207);      // voting 200-205
const P = deposit(9, 200, '20'.repeat(32), X, 212);      // voting 201-206, activation 212 (the tally's decide depth: it is counted)
const sighting = (id, i, at) => ({ by: toHex(schnorr.getPublicKey(sk(i))), at, sig: toHex(schnorr.sign(seenMessage(id, at), sk(i))) });

function seat({ tip, votes, during }) {
  let tally = null;
  const proposals = createProposals({ confirmedTx: async (txid, block) => { const t = chain.get(txid); return t && t.block === block ? { raw: t.raw, height: t.height } : null; },
    recipientsFor: () => SET, lowestBondMinSatsFor: () => 100000n, verify, scheduleFor: () => SCHEDULES.regtest, repealScheduleFor: () => REPEAL_SCHEDULES.regtest,
    historyFor: (net, h) => tally.historyAt(net, h), censusAt: async () => CENSUS, store: { read: () => [], write: () => {} }, bindHeightFor: () => 0,
    // this seat's node key is bond 3's: 20 of the 50 left after the proposer's - its own sighting is no majority
    seenSigner: { pubkey: schnorr.getPublicKey(sk(3)), sign: (m) => schnorr.sign(m, sk(3)) } });
  tally = createBallotTally({ proposals, tipHeight: async () => tip.at, votesAt: async (h) => (votes.get(h) || []).map((v) => ({ ...v, height: h })),
    censusAt: async () => { if (during.fn) { const f = during.fn; during.fn = null; await f(proposals); } return CENSUS; }, verify, genesisFor: () => GENESIS });
  return { proposals, tally, liveAt: (h) => toHex(tally.historyAt(toHex(NET), h).at(-1).configHash) };
}
const vote = (i, id, choice, seq, txid) => ({ payload: encodeVote({ proposalId: fromHex(id), choice, seq, signature: schnorr.sign(voteMessage(fromHex(id), choice, seq), sk(i)) }), txid });


const outcomeAt = async (votes, { vouchOne = false } = {}) => {
  const pId = idOf(P);
  const t1 = { at: 200 }, t2 = { at: 200 };
  const s1 = seat({ tip: t1, votes, during: { fn: null } }), s2 = seat({ tip: t2, votes, during: { fn: null } });
  for (const s of [s1, s2]) { const p = await s.proposals.add(P); assert.equal(p.status, 201, p.why); }
  for (const t of [t1, t2]) t.at = 206;
  if (vouchOne) await s1.proposals.vouch(pId, { sightings: [sighting(pId, 2, 201)] });
  // both seats pass at activation - 1 (211): under #2776 the seat still without the sighting decides FAILED here
  for (const t of [t1, t2]) t.at = 211;
  await s1.tally.pass(); await s2.tally.pass();
  if (vouchOne) { for (const t of [t1, t2]) t.at = 212; await s2.proposals.vouch(pId, { sightings: [sighting(pId, 2, 201)] }); }
  for (const t of [t1, t2]) t.at = 215;
  for (let i = 0; i < 3; i++) { await s1.tally.pass(); await s2.tally.pass(); }
  const st = (s) => { const r = s.tally.list().find((x) => x.id === pId); return { state: r.state, passed: r.tally && r.tally.passed }; };
  return { o1: st(s1), o2: st(s2), live: [s1.liveAt(215), s2.liveAt(215)] };
};

test('#4089 at 40: the off-chain sighting of the pivotal bond served to one seat early and the other late changes nothing - one outcome', async () => {
  const pId = idOf(P);
  // bonds 1 (50) and 3 (20) vote in the phase: 70 of 100 seen on chain
  const votes = new Map([[202, [vote(1, pId, CHOICE.YES, 1, 'c1'.repeat(32)), vote(3, pId, CHOICE.YES, 1, 'c3'.repeat(32))]]]);
  const { o1, o2, live } = await outcomeAt(votes, { vouchOne: true });
  console.log('  #4089 seat 1:', JSON.stringify(o1), 'seat 2:', JSON.stringify(o2));
  assert.deepEqual(o1, o2); assert.equal(o1.passed, true); assert.equal(live[0], live[1]);
});

test('#4089 at 40: bonds holding no more than half of the weight voted in the phase - FAILED at every seat', async () => {
  const pId = idOf(P);
  // bonds 2 (30) and 3 (20) vote: 50 of 100, not more than half
  const votes = new Map([[202, [vote(2, pId, CHOICE.YES, 1, 'c2'.repeat(32)), vote(3, pId, CHOICE.YES, 1, 'c3'.repeat(32))]]]);
  const { o1, o2 } = await outcomeAt(votes);
  assert.deepEqual(o1, o2); assert.equal(o1.passed, false);
});
