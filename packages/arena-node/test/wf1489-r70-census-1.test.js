// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 r70 census-1 (bypass of the #4076 fix): the #4076 test builds proposals.js WITHOUT `censusAt`, but server.js always hands it
// one (ballot.censusAt). Then every record stored COUNTING is UNCHECKED after a restart (kanban #1670) and held in memory as ORPHANED until
// recheck reads the census at its publication height (minutes when cold) - and ballot-tally.js undecidedFrom() looks only at COUNTING
// records, so it never sees it. That is the #4076 scenario itself (the seat was down through voting and cooldown, then restarted):
// GET /config names the replaced config as live at the tip and configRefusal serves a round created after the activation under it -
// one pass after the census is readable the seat refuses that same round. historyAt already counts openUnchecked; live/spans do not.
// Safe behaviour: while such a record is unchecked, live() answers null and spans() ends the known history at its activation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { createProposals } from '../src/proposals.js';
import { createBallotTally } from '../src/ballot-tally.js';
import { encodeConfigProposalBody, proposalBodyId, proposalId, encodeVote, voteMessage, CLASS, CHOICE, SCHEDULES } from '../../arena-protocol/src/ballot.js';
import { BALLOT_GENESIS, configServesRound } from '../../arena-protocol/src/ballot-chain.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const H = (b) => new Uint8Array(32).fill(b);
const key = (b) => { const secret = new Uint8Array(32).fill(b); return { secret, pubkey: schnorr.getPublicKey(secret) }; };
const A = key(0x31);

test('wf1489 r70 census-1: an UNCHECKED stored proposal past its activation (proposals given censusAt, as server.js does) - GET /config and the serving rule answer genesis, then flip', async () => {
  // regtest schedule: published 100, review 1, voting 101-106, cooldown 1, activation 108
  const net = H(0x4e), publishedAt = 100, activationHeight = 108;
  const body = { networkId: net, parent: BALLOT_GENESIS.configHash, configHash: H(0x22), config: Uint8Array.of(2), class: CLASS.DESIGN, activationHeight,
    proposer: A.pubkey, depositTxid: H(0x77) };
  const signature = schnorr.sign(proposalBodyId(body), A.secret);
  const idBytes = proposalId({ ...body, signature });
  // THE STORE AS THE SEAT LEFT IT: taken in review (tip 100), then the seat was down; COUNTING, nothing read of its phase
  const record = { id: toHex(idBytes), proposal: toHex(Uint8Array.from([...encodeConfigProposalBody(body), ...signature])), networkId: toHex(net),
    parent: toHex(BALLOT_GENESIS.configHash), configHash: toHex(H(0x22)), class: 'DESIGN', proposer: toHex(A.pubkey), publishedAt, depositSats: '1000',
    votingFrom: 101, votingUntil: 107, activationHeight, repeal: false, depositTxid: toHex(H(0x77)), blockHash: (100).toString(16).padStart(64, '0'),
    state: 'COUNTING', seenAt: 100 };
  const census = [{ pubkey: A.pubkey, outpoint: 'aa:0', bondSats: 100000000n }];
  let censusReady = false;
  const proposals = createProposals({ confirmedTx: async () => null, recipientsFor: () => null, lowestBondMinSatsFor: () => 1n, verify, schedule: SCHEDULES.regtest,
    store: { read: () => [{ ...record }], write: () => {} }, censusAt: async () => (censusReady ? census : null) });
  // the chain: tip 140, one hash per height; the proposer's YES at 101
  const tip = 140;
  const hashAt = async (h) => (h <= tip ? h.toString(16).padStart(64, '0') : null);
  const yes = { payload: encodeVote({ proposalId: idBytes, choice: CHOICE.YES, signature: schnorr.sign(voteMessage(idBytes, CHOICE.YES), A.secret) }), height: 101, txid: 'ab'.repeat(32) };
  const t = createBallotTally({ proposals, tipHeight: async () => tip, votesAt: async (h) => (h === 101 ? [yes] : []),
    censusAt: async () => (censusReady ? census : null), blockHashAt: hashAt, verify, decideDepthFor: () => 1, minDecideDepthFor: () => 1 });

  const netHex = toHex(net);
  await t.pass();
  // with censusAt given it is held as ORPHANED (unchecked) here until its census is readable
  assert.equal(proposals.list()[0].state, 'ORPHANED');
  assert.equal(proposals.openUnchecked(netHex, tip), 1);
  assert.equal(t.historyAt(netHex, tip), null, 'the tally itself says the history at the tip is not known here yet');
  // a round created at census height 130 (after the activation) naming the config the proposal replaces
  const before = configServesRound({ configHash: BALLOT_GENESIS.configHash, height: 130, history: t.spans(netHex) });
  const liveBefore = t.live(netHex);

  // the census becomes readable: one pass decides it PASSED
  censusReady = true;
  await proposals.recheck();
  await t.pass();
  await t.pass();
  assert.equal(proposals.list()[0].state, 'PASSED');
  const after = configServesRound({ configHash: BALLOT_GENESIS.configHash, height: 130, history: t.spans(netHex) });
  assert.equal(after.ok, false, 'decided: the round at 130 under the replaced config is refused (as at every other seat)');
  assert.equal(toHex(H(0x22)), t.live(netHex).configHash, 'decided: GET /config names the new config');

  // THE INVARIANT: one seat never gives two answers for one height - while the history at 130 / 140 was unknown here it must not have
  // served that round, nor named the replaced config as live at the tip
  assert.equal(before.ok, false, `while undecided the seat served the round at 130 under the replaced config (configServesRound ${JSON.stringify({ ok: before.ok, governed: before.governed })}), and refuses it one pass later`);
  assert.ok(liveBefore === null || liveBefore.configHash === toHex(H(0x22)), `while undecided GET /config named ${liveBefore && liveBefore.configHash.slice(0, 8)} live at ${tip}, one pass later ${toHex(H(0x22)).slice(0, 8)} since ${activationHeight}`);
});
