// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 sm1 census (state machine, order/restart): a proposal this seat keeps COUNTING whose activation height is already at or
// below the tip - the seat was down through its voting phase and cooldown, or its census at the publication height is not readable
// yet after a restart (minutes when cold), or its phase is still being read 64 blocks a pass - is UNDECIDED here. For that state the
// tally itself says the history is unknown (historyAt -> null: proposals.js answers a repeal 503, the duty poster holds its day,
// server.js ballotForDuty `pending`), but GET /config (`live`) answers the genesis as live at the tip, and the serving rule
// (`spans`, configServesRound behind POST /round and offerRefusal) serves a round created after the activation under the config the
// proposal replaces. One pass later the same seat decides PASSED and refuses that very round: listed, entered and locked here, then
// refused here and everywhere else; GET /config handed an opener (round-2of2.mjs configForNewRound) a config every seat refuses.
// Safe behaviour: while the history at a height is unknown here, the seat answers no config for it (live null / round not served).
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

test('wf1489 sm1 census-20: an undecided proposal past its activation - GET /config and the serving rule answer genesis, then flip', async () => {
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
  const proposals = createProposals({ confirmedTx: async () => null, recipientsFor: () => null, lowestBondMinSatsFor: () => 1n, verify, schedule: SCHEDULES.regtest,
    store: { read: () => [{ ...record }], write: () => {} } });
  // the chain: tip 140, one hash per height; the proposer's YES at 101
  const tip = 140;
  const hashAt = async (h) => (h <= tip ? h.toString(16).padStart(64, '0') : null);
  const yes = { payload: encodeVote({ proposalId: idBytes, choice: CHOICE.YES, signature: schnorr.sign(voteMessage(idBytes, CHOICE.YES), A.secret) }), height: 101, txid: 'ab'.repeat(32) };
  const census = [{ pubkey: A.pubkey, outpoint: 'aa:0', bondSats: 100000000n }];
  let censusReady = false;   // the census at 100 is still being derived after the restart (main.js: null = not readable yet)
  const t = createBallotTally({ proposals, tipHeight: async () => tip, votesAt: async (h) => (h === 101 ? [yes] : []),
    censusAt: async () => (censusReady ? census : null), blockHashAt: hashAt, verify, decideDepthFor: () => 1, minDecideDepthFor: () => 1 });

  await t.pass();
  const netHex = toHex(net);
  assert.equal(proposals.list()[0].state, 'COUNTING', 'the proposal is undecided here, its activation (108) below the tip (140)');
  assert.equal(t.historyAt(netHex, tip), null, 'the tally itself says the history at the tip is not known here yet');
  // a round created at census height 130 (after the activation) naming the config the proposal replaces
  const before = configServesRound({ configHash: BALLOT_GENESIS.configHash, height: 130, history: t.spans(netHex) });
  const liveBefore = t.live(netHex);

  // the census becomes readable: one pass decides it PASSED
  censusReady = true;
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
