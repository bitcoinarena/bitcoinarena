// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// FIVE SIGNER NODES, AND ONLY FIVE SIGNER NODES, OPEN A STAKE.
//
// 23.4: "Settling a loser's HTLC requires reconstructing the preimage from at
// least 5 preimage shares." Seven daemons, seven real identities, one player
// dealing to all of them, and then the three numbers this item closes on:
//
//   one node alone      yields nothing
//   four answers        refuse by name
//   five answers        reconstruct, and it hashes to the entry's own commitment
//
// Everything here goes through the daemons' own doors. Nothing hands a share
// to anybody in this file.
import { signFinalSig } from '../../arena-protocol/src/final-sig.js';
import { resultFinality } from '../src/finality.js';
import { fromHex } from '../../arena-protocol/src/hash.js';
import { lockPort, lockedEntry, bondedChainSlot, bondedChainFor } from './lock-fixture.js';
import { CLOCK } from './block-clock.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH } from '../../nextblock/plugin/nextblock.js';
// THE RUN LENGTH IS THE CORE'S (2026-09-20). This fixture said 9000 and the core has ended a run at 10800
// since c01cc655, so `Round.open` refused the contract - "a second clock is not a shorter round" - and every
// test here died with "this node holds no such round" before a single share was dealt. These seven tests are
// the evidence that five-of-seven reconstruction works (§23.4), so a stale number was hiding the proof.
import { BLOCK_TICKS as RUN_TICKS } from '../../nextblock/src/rules/gate.js';
import { PLANTED_FIRST_MARK_DEADLINE } from './planted-marks.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId as idOfDonationSet } from '../../arena-protocol/src/donation.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';
import { ed25519 } from '@noble/curves/ed25519.js';

import { openStore } from '../src/store.js';
import { FORFEIT, DELIVERED } from '../../arena-protocol/src/payout.js';
import { serve } from '../src/server.js';
import { feldmanGroup } from '../src/curve.js';
import { assumeAssigned, assumeStakeSeen } from './assignment.js';
import { StakeSecrets, decodeShareAnswer, SEALED_ANSWER_BYTES } from '../src/stake-secret.js';
import { dealHandout, encodeHandout } from '../../arena-protocol/src/handout.js';
import { openShare } from '../../arena-protocol/src/seal.js';
import { SHARES_NEEDED } from '../../arena-protocol/src/shares.js';
import {
  encodeRoundContract, roundId, encodeEntryContract, entryId,
} from '../../arena-protocol/src/contracts.js';
import { encodeInputBatch, signedBatchOf, batchId } from '../../arena-protocol/src/batch.js';
import {
  encodeCheckpoint, checkpointId, joinSigned, NO_PREVIOUS,
} from '../../arena-protocol/src/checkpoint.js';
import {
  encodeCheckpointReceipt, receiptId, joinSignedReceipt, SIGNED_RECEIPT_BYTES,
} from '../../arena-protocol/src/receipt.js';
import {
  splitSignedResult, decodePlayerResult, encodePlayerResult, joinSignedResult, resultId,
} from '../../arena-protocol/src/result.js';
import { encodeTranscriptPosting, transcriptPostingId, joinSignedPosting } from '../../arena-protocol/src/posting.js';
import { init, step } from '../../nextblock/src/sim.js';
import { hash as stateHash } from '../../nextblock/src/state.js';
import { seedWordForEntry } from '../../arena-protocol/src/seed.js';
import { MIN_ENTRY_WINDOW_MS } from '../../arena-protocol/src/constants.js';
import { windowsOf } from '../../arena-protocol/src/window.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { GENESIS } from '../../arena-protocol/src/transcript.js';
import { toHex, sha256 } from '../../arena-protocol/src/hash.js';

// The node fee is 27A.7's 2% of the stake, and the door checks it now
// (M3.3 item 20) - so a fixture carries the RULE rather than a number.
import { entryFeeMsat } from '../../arena-protocol/src/fee.js';
import { HOSTED } from './plugins/hosted.js';
import { NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
const b32 = (n) => new Uint8Array(32).fill(n);
const rand = (n) => new Uint8Array(randomBytes(n));

// THE FIXTURE'S OWN WORLD, RE-MEASURED. Letter 36 gave the round its relief
// from its own seed, so this drive is on hills now and it DELIVERED where it
// used to wreck - and these tests are about a run that came to nothing. The
// world secret is the fixture's to choose and it chooses one where the drive
// still loses: b32(0x16) wrecks player 5 at tick 956 with a score of 420 and
// player 6 at 377 (547 / 128 and 947 before the armour doctrine, 2026-09-16). 1000 ticks is past both, and a run's state latches when it
// leaves LIVE.
const TICKS = 1000;
const wordsAt = (t) => [45875, ((t * 977) % 30000) - 15000, (t % 700) < 40 ? 65536 : 0, 0, 0];
const coefficients = [1n, 2n, 3n, 4n].map((n) => n * 0x1234567890abcdefn + 7n);
const session = ed25519.utils.randomSecretKey();

// SEVEN SLOTS, SO FIVE OF SEVEN IS THE THRESHOLD EVERYWHERE - the results
// that make a run final, the receipts that make a transcript canonical, and
// the shares that open a stake. `genesis.js` fixes those together and this
// letter is about the third one, so the other two are not going to be two.
// AND NO OBJECTION WINDOW: final at the quorum. The window is
// objection-window.test.js's to pin (M3.3-32), not this letter's.
// P2 (v4.6.2 §13A): the relays each run's transcript is posted to - the
// committee's own doors, set when `committee` stands the daemons up, so every
// contract this file builds for them names the same ones and has the same id.
let committeePort = null;
let committeeRelays = [];
// THE COMMITTEE'S BONDED CHAIN (RULED 2026-09-25): every contract this file builds for the committee names its census,
// and the round's beacon is that chain's - the player seeds from it (playedRound). Only censusRoot changes.
let committeeSlot = null;
const contractFor = (nodes) => {
  const c = drafted(nodes);
  return committeeSlot ? { ...c, censusRoot: bondedChainFor(c.nodes, c, committeeSlot,
    { endpoints: committeeRelays.map((u) => u.replace('http://', 'ws://')) }).censusRoot } : c;
};
const drafted = (nodes) => ({
  startDeadlineTicks: PLANTED_FIRST_MARK_DEADLINE, networkId: NETWORK_ID_REGTEST, configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 1,
  gameVerifySlots: 7, settlementSlots: 7, gameId: NEXTBLOCK_GAME_ID, simCoreHash: TRUCK_CORE_HASH, startTimeMs: 60500n,
  // A WINDOW OF 1ms, NOT 0. This fixture named a zero objection window so finality was instant and the suite
  // did not have to wait; a zero window is now refused, because it erases §13A's replay veto (contracts.js).
  // The spec sets NO FLOOR - "reference: 10 minutes, contract-defined" - so the smallest legal window is 1ms,
  // which has passed by the time these tests ask. Nothing asserted here is about the window's length.
  entryCloseMs: 2000n, objectionWindowMs: 600000n, custody: 'FEDERATION',
  slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: committeeRelays, donationSetId: idOfDonationSet(TEST_DONATION_SET_REGTEST.recipients),
  censusHeight: 900000, censusRoot: b32(2), committeeTimeMs: 500n,
  randomnessRule: 'bitcoin-block-hash', stakeMsat: 100000n, bondMinSats: 50000n,
  blockTicks: RUN_TICKS, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
  timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4,
  nodes,
});

/** One signer node's signed posting of the transcript a result names (P2). */
const postedBy = (who, rid, result) => {
  const p = { roundId: rid, playerPubkey: result.playerPubkey, transcriptHash: result.transcriptHash, signerNodePubkey: who.round.pubkey,
    blockHash: CLOCK.tipAt(Date.now()) };   // the block it sits in (§13A, RULED 2026-09-24)
  return joinSignedPosting(encodeTranscriptPosting(p), schnorr.sign(transcriptPostingId(p), who.round.identity.secret));
};

/**
 * HELD IN THE RESULT WINDOW (§13A, "posted within the window"): a seat counts only the results and postings
 * it held before the round's final_after (end + 600 s + 5 s), by its own clock. This fixture's round ended in 1970 and its seats
 * run on today's clock, so everything they hold arrived "after the window" and every run went VOID - on every machine, not only
 * the test host (measured 2026-10-16: "0 of 5 postings held in time"). What this file tests is reconstruction, not the window
 * (objection-window.test.js pins that), so the fixture holds its round's results and postings one second inside it.
 */
const heldInWindow = (nodes, rid, c) => {
  const at = Number(windowsOf(c).finalAfterMs) - 1000;
  for (const n of nodes) {
    for (const t of ['results', 'postings']) n.round.db.prepare(`UPDATE ${t} SET seen_ms = ? WHERE round_id = ?`).run(at, rid);
    // and the no-quorum decision a seat wrote while its records still carried today's time - the decision those times made
    try { n.round.db.prepare('DELETE FROM no_quorum WHERE round_id = ?').run(rid); } catch { /* no decision written */ }
  }
};

/** Until the fixtures' chain has a block after the one of now (a window of 1 ms ends there). */
const untilNextBlock = async () => { const s = Math.floor(Date.now() / 1000); while (Math.floor(Date.now() / 1000) <= s) await new Promise((r) => setTimeout(r, 50)); };

/** Seven daemons, and the round they all hold. */
async function committee(n = 7) {
  const nodes = [];
  // THE COMMITTEE REACHES ONE FEDERATION (RULED 2026-09-25: a paying round opens only on a signer node that reaches one):
  // the lock fixture's port, shared, and an entry's stake and fee are locked in it (playedRound).
  committeeSlot = bondedChainSlot(lockPort());
  committeePort = committeeSlot.port;
  for (let i = 0; i < n; i++)
    nodes.push(await serve(openStore(':memory:'), { plugins: HOSTED, 
      port: 0, funded: () => true, stakeLocks: committeePort, chainFor: committeeSlot.chainFor,
      randomnessFor: committeeSlot.randomnessFor,
    }));
  // THE CHAIN §13A'S WINDOWS ARE READ FROM (RULED 2026-09-24): the block clock every fixture daemon reads.
  for (const d of nodes) d.round.chainView = CLOCK.chainView();
  committeeRelays = nodes.map((d) => `http://127.0.0.1:${d.port}`);
  return nodes;
}

/**
 * ONE WHOLE ROUND ON ONE DAEMON, ending in a signed result: the player deals a
 * stake to all seven signer nodes, joins, plays, marks, and the round is closed.
 */
async function playedRound(node, c, stake, signerNodes) {
  const rid = roundId(c);
  assumeAssigned(node.round, rid, c.nodes);

  const entry = {
    roundId: rid, playerPubkey: b32(5), sessionPubkey: ed25519.getPublicKey(session),
    stakeCommitment: stake.stakeCommitment, stakeMsat: 100000n, feeMsat: entryFeeMsat(100000n),
    donationMsat: 0n, joinTick: 0, worldSecret: b32(0x16), vssSharesRef: stake.ref, stakePoint: stake.stakePoint, feePreimage: new Uint8Array(32), stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, claimKeyAttestationRef: new Uint8Array(32),
  };
  // ONE ENTRY ON EVERY NODE: its locks are made once per stake and named the same everywhere, so its id is one id.
  if (!stake.locked) {
    await lockedEntry(committeePort, entry, b32(5));
    stake.locked = { feePreimage: entry.feePreimage, stakeLockOutpoint: entry.stakeLockOutpoint, feeLockOutpoint: entry.feeLockOutpoint };
  } else Object.assign(entry, stake.locked);
  const eid = entryId(entry);
  const joined = await fetch(`http://127.0.0.1:${node.port}/entry`,
    { method: 'POST', body: encodeEntryContract(entry) });
  assert.equal(joined.status, 201, await joined.text());
  assumeStakeSeen(node.round, entry);

  const { WebSocket } = await import('ws');
  const ws = new WebSocket(`ws://127.0.0.1:${node.port}/play`);
  const said = [];
  ws.on('message', (d, bin) => said.push(bin ? new Uint8Array(d) : d.toString()));
  await new Promise((r) => ws.once('open', r));
  const say = (m) => new Promise((resolve, reject) => {
    const at = said.length; let waited = 0;
    ws.send(m);
    const t = setInterval(() => {
      if (said.length > at) { clearInterval(t); return resolve(said[at]); }
      if ((waited += 2) > 20000) { clearInterval(t); reject(new Error('no answer')); }
    }, 2);
  });

  const rows = [];
  for (let t = 0; t < TICKS; t++) rows.push(wordsAt(t));
  const input = { roundId: rid, entryId: eid, previousHash: GENESIS, firstTick: 0, ticks: rows, liquidations: [] };
  assert.equal(await say(signedBatchOf(input, (id) => ed25519.sign(id, session))), String(TICKS));

  const st = init(seedWordForEntry(entry, committeeSlot.randomnessFor({ contract: c }).hash));
  for (let t = 0; t < TICKS; t++) step(st, ...wordsAt(t));
  const mark = {
    roundId: rid, entryId: eid, tick: TICKS,
    stateHash: Uint8Array.from(stateHash(st).match(/../g).map((x) => parseInt(x, 16))),
    inputChainHash: batchId(input), previousHash: NO_PREVIOUS,
    sessionPubkey: ed25519.getPublicKey(session),
  };
  const mid = checkpointId(mark);
  assert.equal((await say(joinSigned(encodeCheckpoint(mark), ed25519.sign(mid, session)))).length,
    SIGNED_RECEIPT_BYTES);

  // FIVE OF SEVEN RECEIPTS MAKE IT CANONICAL, from the signer nodes themselves.
  for (const signerNode of signerNodes.slice(0, 5)) {
    if (toHex(signerNode.round.pubkey) === toHex(node.round.pubkey)) continue;
    const receipt = { checkpointId: mid, receivedAtMs: 1234n, nodePubkey: signerNode.round.pubkey };
    assert.equal(await say(joinSignedReceipt(encodeCheckpointReceipt(receipt),
      schnorr.sign(receiptId(receipt), signerNode.round.identity.secret))), 'held');
  }

  assert.equal(await say(`close ${toHex(rid)}`), 'closed');
  ws.close();

  for (const p of node.verifier.done) await p;
  await node.verifier.settling;
  await node.stakes();
  return { rid, eid, entry };
}

/**
 * EVERY SIGNER NODE REPLAYS ITS OWN. A node hands out its share only for a run IT
 * signed a result for - a peer's record is a peer's claim - so a committee
 * where six signer nodes never replayed is a committee of one, and this measurement
 * would be measuring nothing.
 */
async function everyoneReplays(nodes, stake) {
  const c = contractFor(nodes.map((n) => n.round.pubkey));
  const rid = roundId(c);
  let out = null;
  for (const node of nodes) {
    await fetch(`http://127.0.0.1:${node.port}/round`,
      { method: 'POST', body: encodeRoundContract(c) });
    const posted = await fetch(`http://127.0.0.1:${node.port}/handout`,
      { method: 'POST', body: stake.body });
    assert.equal(posted.status, 201, await posted.text());
    out = await playedRound(node, c, stake, nodes);
  }

  // AND THEY TELL EACH OTHER, which is what `gather` does over `/results`.
  // Five agreeing is what makes the run final, and final is the condition a
  // share is handed out under.
  const every = [];
  for (const node of nodes) every.push(...node.round.results(rid, out.eid));
  for (const node of nodes)
    for (const r of every) node.round.putResult(rid, out.eid, r.nodePubkey, r.resultId, r.bytes);

  // AND EACH POSTS THE TRANSCRIPT THE AGREED RESULT NAMES to the relays, and
  // they tell each other that too (P2): final needs five of these as well.
  for (const node of nodes) await node.verifier.publish(rid, out.eid);
  const posted = [];
  for (const node of nodes) posted.push(...node.round.postings(rid, out.eid));
  for (const node of nodes)
    for (const p of posted) node.round.putPosting(rid, out.eid, p.signerNodePubkey, p.bytes);
  heldInWindow(nodes, rid, c);
  // THE WINDOW ENDS AT A BLOCK (RULED 2026-09-24): even this fixture's 1 ms window closes only at the next block of the
  // chain, a second away on the fixtures' block clock - waited for here, as a node waits for it.
  await untilNextBlock();
  // AND EVERY SEAT SIGNS IT FINAL TO EVERY SEAT (WINDOW-10-SPEC, as the two rounds below are signed): the round ended in 1970, so its
  // window closed long ago - what a seat's own FINAL loop does live, done here at once (waited for, it was never in 8 s)
  const agreed = resultFinality(nodes[0].round, rid, out.eid);
  if (agreed.runId) {
    for (const holder of nodes) for (const who of nodes) {
      const x = { roundId: rid, entryId: out.eid, runId: fromHex(agreed.runId), signerPubkey: who.round.pubkey, signedAtMs: BigInt(holder.round.now()) };
      await fetch(`http://127.0.0.1:${holder.port}/final-sig?round=${toHex(rid)}&entry=${toHex(out.eid)}`,
        { method: 'POST', body: signFinalSig(x, (d) => schnorr.sign(d, who.round.identity.secret)) });
    }
  }

  const outcome = decodePlayerResult(splitSignedResult(
    nodes[0].round.results(rid, out.eid)[0].bytes).body).outcome;
  return { ...out, rid, contract: c, outcome };
}

/** The player deals one preimage to every daemon, and every daemon accepts. */
async function dealTo(nodes, rid) {
  let preimage = rand(32);
  const e = rand(32);
  const dealt = await dealHandout({
    preimage, signerNodes: nodes.map((n) => n.round.pubkey), roundId: rid,
    playerPubkey: b32(5), ephemeralSecret: e, ephemeralPubkey: schnorr.getPublicKey(e),
    coefficients, curve: feldmanGroup,
  });
  assert.equal(dealt.ok, true, dealt.why);
  return { preimage, stakeCommitment: sha256(preimage), ref: dealt.id, stakePoint: dealt.handout.commitments[0], body: encodeHandout(dealt.handout) };
}

// wf1489 n90-crypto-settle-1: THE STAKE POINT IS THE BINDING COMMITMENT, H(P) IS SELF-DECLARED.
// A stake lock pays to the entry's stake point (= Feldman A0, checked at /handout), so P is fixed by the point. The entry's
// `stakeCommitment` = H(P) is a field the player writes and no seat can check against the point at entry. A losing player who
// deals an honest polynomial (A0 = stakePoint, every share on it) but writes a random stakeCommitment is admitted (201) - and
// then five seats' consistent shares are refused at open ("not the committed preimage"): Settlement.message() refuses the
// whole round ("a loser's P could not be opened"), no winner is paid, and the liar's lock expires back to them (F1 again).
// SAFE: shares on the polynomial whose A0 is the lock's point open P (P.G = stakePoint), whatever the self-declared hash says.
test('wf1489-n90-1: a loser who wrote a random H(P) beside an honest stake point still has P opened (the point binds it)', async () => {
  const nodes = await committee(7);
  try {
    const c = contractFor(nodes.map((n) => n.round.pubkey));
    const rid = roundId(c);
    const stake = await dealTo(nodes, rid);
    const lying = { ...stake, stakeCommitment: sha256(rand(32)) };
    const { eid, outcome } = await everyoneReplays(nodes, lying);
    assert.equal(outcome, 'FAILED', 'the liar lost the run');
    const opened = await new StakeSecrets(nodes[0].round, {
      curve: feldmanGroup, peers: nodes.slice(1).map((x) => `http://127.0.0.1:${x.port}`), fetcher: (u) => fetch(u), random: rand,
    }).open({ roundId: rid, entryId: eid });
    assert.equal(opened.held, 5, 'five seats gave consistent shares on the polynomial whose A0 is the lock\'s point');
    assert.equal(opened.ok, true, `the loser's stake (locked to its point) could not be opened, so it is never claimed and the round's settlement is refused: ${opened.why}`);
    assert.deepEqual(opened.preimage, stake.preimage);
  } finally { for (const n of nodes) await n.close(); }
});
