// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 a44 refute-13 (#1608): the tip check makes a seat's ballot depend on WHEN it heard of a proposal. A proposal
// posted to one seat in the last block before its voting (the documented single-seat post, #1152) is taken there; every other
// seat hears it only through the peer pull (30 s after start, then every 10 min), after its voting began, and refuses it.
// The proposal passes at seat A and nowhere else: two seats go live on different configs, and a round created after the
// activation under the new config is served at A and refused at B (and the other way round for the genesis config).
// SAFE: seats that read the same chain agree on the live config.
// RULED (kanban #2012 (c), with #2432 and #2700): the deposit commits to the proposal, so the chain says it was there before its voting and
// a seat that hears of it later takes it; and no seat counts it before bonds holding more than half of the census weight (the proposer's
// left out) signed that they held it before its voting ended. The seats read every network so (server.js bindHeightFor: regtest and mainnet
// from block 0, testnet4 from 161 400). This file drove the reading before the ruling, with no gate given, and was kept open for it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { createProposals } from '../src/proposals.js';
import { createBallotTally } from '../src/ballot-tally.js';
import { encodeConfigProposalBody, proposalBodyId, proposalId, encodeVote, voteMessage, CLASS, CHOICE, SCHEDULES, configHashOf } from '../../arena-protocol/src/ballot.js';
import { depositOutputsExpected, depositCommitmentScript, BALLOT_GENESIS, configServesRound } from '../../arena-protocol/src/ballot-chain.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const le = (n, bytes) => Uint8Array.from({ length: bytes }, (_, i) => Number((BigInt(n) >> BigInt(8 * i)) & 0xffn));
const tx = (outs) => Uint8Array.from([...le(2, 4), 1, ...new Uint8Array(32).fill(7), ...le(0, 4), 0, ...le(0xffffffff, 4),
  outs.length, ...outs.flatMap((o) => [...le(o.sats, 8), o.script.length, ...o.script]), ...le(0, 4)]);
const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const key = (b) => { const secret = new Uint8Array(32).fill(b); return { secret, pubkey: schnorr.getPublicKey(secret) }; };
const ATTACKER = key(0x51), H1 = key(0x52), H2 = key(0x53);
const pk = (i) => Uint8Array.from([0x02, ...schnorr.getPublicKey(new Uint8Array(32).fill(i))]);
const SET = [{ recipientPk: pk(2), shareBps: 6000, label: 'a' }, { recipientPk: pk(3), shareBps: 4000, label: 'b' }];
const NET = new Uint8Array(32).fill(0x4e), NETHEX = toHex(NET);
// the attacker's bond is 35 % of the census: alone above DESIGN's 30 % turnout; the two honest bonds hold 65 % and would vote NO
const CENSUS = [{ pubkey: ATTACKER.pubkey, outpoint: 'aa:0', bondSats: 35000000n }, { pubkey: H1.pubkey, outpoint: 'bb:0', bondSats: 35000000n },
  { pubkey: H2.pubkey, outpoint: 'cc:0', bondSats: 30000000n }];


// seats A (H2, 30 of the honest 65: no majority alone) and B (H1); the attacker posts to A alone in the deposit's own block, B hears it by its peer pull at tip `pullAt`
async function split(pullAt) {
  const DEP_HEIGHT = 200;
  const want = depositOutputsExpected(1000, SET);
  const config = Uint8Array.of(9, 9, 9);
  const body = { networkId: NET, parent: BALLOT_GENESIS.configHash, configHash: configHashOf(config), config, class: CLASS.DESIGN,
    activationHeight: DEP_HEIGHT + 8, proposer: ATTACKER.pubkey };
  const raw = tx([...want.outputs.map((o) => ({ sats: o.sats, script: o.script })), { sats: 0, script: depositCommitmentScript(body) }]);
  const p = { ...body, depositTxid: Uint8Array.from(parseTransaction(raw).txid) };
  const signature = schnorr.sign(proposalBodyId(p), ATTACKER.secret);
  const idBytes = proposalId({ ...p, signature });
  const hex = toHex(Uint8Array.from([...encodeConfigProposalBody(p), ...signature]));
  const txid = toHex(Uint8Array.from(p.depositTxid).reverse());
  const BLOCK = 'dd'.repeat(32);
  const votes = new Map([[202, [{ payload: encodeVote({ proposalId: idBytes, choice: CHOICE.YES, seq: 1, signature: schnorr.sign(voteMessage(idBytes, CHOICE.YES, 1), ATTACKER.secret) }), height: 202, txid: 'a1' }]]]);
  let tip = DEP_HEIGHT;
  const seat = (me) => {
    let tally = null;
    const proposals = createProposals({ bindHeightFor: () => 0, confirmedTx: async (t, b) => (t === txid && b === BLOCK ? { raw, height: DEP_HEIGHT } : null),
      recipientsFor: () => SET, lowestBondMinSatsFor: () => 100000n, verify, schedule: SCHEDULES.regtest,
      seenSigner: { pubkey: me.pubkey, sign: (m) => schnorr.sign(m, me.secret) },
      historyFor: (net, h) => tally.historyAt(net, h), censusAt: async () => CENSUS, store: { read: () => [], write: () => {} } });
    tally = createBallotTally({ proposals, tipHeight: async () => tip, votesAt: async (h) => votes.get(h) || [], censusAt: async () => CENSUS, verify,
      decideDepthFor: () => 1, minDecideDepthFor: () => 1 });
    return { proposals, tally };
  };
  const A = seat(H2), B = seat(H1);
  await A.tally.pass(); await B.tally.pass();
  const atA = await A.proposals.add({ proposal: hex, blockHash: BLOCK });
  tip = pullAt;
  const tookB = await B.proposals.pull(A.proposals.list());
  await A.proposals.pull(B.proposals.list());      // A's own pull: what B signed reaches A
  tip = 250;
  for (let i = 0; i < 3; i++) { await A.tally.pass(); await B.tally.pass(); }
  const at230 = (s) => configServesRound({ configHash: BALLOT_GENESIS.configHash, height: 230, history: s.tally.spans(NETHEX) }).ok;
  assert.equal(atA.status, 201);
  assert.equal(tookB, 1, 'the seat that heard of it later takes it');
  return { proposed: toHex(body.configHash), liveA: A.tally.live(NETHEX).configHash, liveB: B.tally.live(NETHEX).configHash, r230A: at230(A), r230B: at230(B) };
}

test('two seats on the same chain go live on the same config when one heard of the proposal only after its voting began', async () => {
  const r = await split(201);
  assert.equal(r.liveA, r.liveB, 'two seats reading the same chain must agree on the live config');
  assert.equal(r.liveA, r.proposed, 'both held it before its voting ended: it counts at both');
  assert.equal(r.r230A, r.r230B, 'a round is served at every seat or at none');
});

test('two seats on the same chain keep the same config when one heard of the proposal only after its voting ended', async () => {
  const r = await split(210);
  assert.equal(r.liveA, r.liveB, 'two seats reading the same chain must agree on the live config');
  assert.equal(r.liveA, toHex(BALLOT_GENESIS.configHash), 'only a minority of the census held it in time: it counts at neither');
  assert.equal(r.r230A && r.r230B, true, 'a round on the config live all along is served at both');
});
