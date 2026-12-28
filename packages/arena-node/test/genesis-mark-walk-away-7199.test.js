// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// A RUN THAT IS ONE FIRST MARK AND NO INPUT AT ALL IS A WALK-AWAY ON A 2.0 ROUND TOO (protocol 40 to 42): FORFEIT, score 0, signed at the
// close, as an entry that sent nothing is. One seat's close decides it on that seat's own marks and its peers' receipts; one case drives it over two
// seats, the mark sent live at the round's start and the round closed at its end.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { ed25519 } from '@noble/curves/ed25519.js';
import { schnorr } from '@noble/curves/secp256k1.js';

import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { Round } from '../src/round.js';
import { Verifier } from '../src/verify.js';
import { assumeAssigned } from './assignment.js';
import { b32, rand, WINDOW_MS, WINNER, GENESIS_HASH, contractFor, say, opts, wait, RANDOMNESS } from './window-fixture.js';
import { testNow, skipTo } from './test-clock.js';
import { encodeRoundContract, roundId, encodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { encodeCheckpoint, checkpointId, joinSigned, NO_PREVIOUS } from '../../arena-protocol/src/checkpoint.js';
import { encodeCheckpointReceipt, receiptId, joinSignedReceipt } from '../../arena-protocol/src/receipt.js';
import { decodePlayerResult, splitSignedResult } from '../../arena-protocol/src/result.js';
import { roundEndMs } from '../../arena-protocol/src/first-mark.js';
import { init } from '../../nextblock/src/sim.js';
import { hash as stateHash } from '../../nextblock/src/state.js';
import { seedWordForEntry } from '../../arena-protocol/src/seed.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { ENTRY_PROOF_HEADER, entryProofDigest } from '../../arena-protocol/src/entry-proof.js';
import { HOSTED } from './plugins/hosted.js';
import { COUNTER_GAME, COUNTER_GAME_ID, COUNTER_HASH, CONFIGS } from './cores/counter.js';

const freeEntry = (rid, session) => ({ roundId: rid, playerPubkey: WINNER.key, sessionPubkey: ed25519.getPublicKey(session),
  stakeCommitment: rand(32), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n, joinTick: 0, worldSecret: WINNER.worldSecret,
  vssSharesRef: new Uint8Array(32), stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32),
  stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n },
  claimKeyAttestationRef: new Uint8Array(32) });

/** One seat of two closes a round over one player's marks; the other seat is an address that serves its receipts. */
async function oneSeat({ version, mark = true }) {
  const clock = { ms: testNow() };
  const round = new Round(openStore(':memory:'), () => clock.ms, { plugins: [COUNTER_GAME] });
  const peerKey = b32(0x42), start = BigInt(clock.ms + 60000);
  const c = { ...contractFor([round.pubkey, schnorr.getPublicKey(peerKey)]), gameId: COUNTER_GAME_ID, simCoreHash: Buffer.from(COUNTER_HASH, 'hex'), configHash: CONFIGS[0].hash, blockTicks: 120, startDeadlineTicks: 60,
    stakeMsat: 0n, federationId: new Uint8Array(32), protocolVersion: version, committeeTimeMs: BigInt(clock.ms), entryCloseMs: start - 200n, startTimeMs: start };
  const rid = round.open(c);
  round.recordSignerNodes(rid, c.nodes);
  const session = ed25519.utils.randomSecretKey();
  const entry = freeEntry(rid, session);
  const eid = round.enter(entry, { proof: ed25519.sign(entryProofDigest(entryId(entry)), session) });
  let receipts = new Uint8Array(0);
  clock.ms = Number(start) + 100;
  if (mark) {
    const m = { roundId: rid, entryId: eid, tick: 0, stateHash: b32(1), inputChainHash: GENESIS_HASH, previousHash: NO_PREVIOUS };
    round.checkpoint(joinSigned(encodeCheckpoint(m), ed25519.sign(checkpointId(m), session)));
    const r = { checkpointId: checkpointId(m), nodePubkey: schnorr.getPublicKey(peerKey), receivedAtMs: BigInt(clock.ms) };
    receipts = joinSignedReceipt(encodeCheckpointReceipt(r), schnorr.sign(receiptId(r), peerKey));
  }
  const peer = createServer((req, res) => { if (req.url.startsWith('/receipts')) return res.end(receipts); res.writeHead(404); res.end(); });
  await new Promise((r) => peer.listen(0, '127.0.0.1', r));
  try {
    const verifier = new Verifier(round, { plugins: [COUNTER_GAME], randomnessFor: opts.randomnessFor, peers: [`http://127.0.0.1:${peer.address().port}`],
      pool: { submit: async () => ({ ok: false, why: 'that transcript carries no ticks' }) } });
    clock.ms = Number(roundEndMs(c)) + 1000;
    round.close(rid);
    const [said] = await Promise.all(verifier.onRoundClosed(rid));
    const [signed] = round.results(rid, eid).map((r) => decodePlayerResult(splitSignedResult(r.bytes).body));
    return { result: signed ? `${signed.outcome}/${signed.score}` : null, why: said.why };
  } finally { peer.closeAllConnections(); peer.close(); }
}

test('one seat, control: an entry that sent nothing is signed FORFEIT 0', async () => {
  assert.equal((await oneSeat({ version: 42, mark: false })).result, 'FORFEIT/0');
});

for (const version of [42, 40]) test(`one seat, protocol ${version}: an entry that sent one first mark and no input is signed FORFEIT 0 too`, async () => {
  const r = await oneSeat({ version });
  assert.equal(r.result, 'FORFEIT/0', r.why);
});

test('two seats: the mark sent to both, the round closed over their doors, both sign FORFEIT 0', { timeout: 60000 }, async () => {
  const version = 42;
  const mk = () => serve(openStore(':memory:'), { plugins: HOSTED, port: 0, ...opts, finality: { everyMs: 100 } });
  const seats = [];
  try {
    seats.push(await mk()); seats.push(await mk());
    const [a, b] = seats;
    for (const [d, o] of [[a, b], [b, a]]) { const there = [`http://127.0.0.1:${o.port}`]; d.verifier.peers = there; d.stakeSecrets.peers = there; d.dkg.peers = there; }
    const base = contractFor([a.round.pubkey, b.round.pubkey], BigInt(WINDOW_MS), seats.map((d) => `http://127.0.0.1:${d.port}`));
    const start = BigInt(testNow() + 4000);
    const c = { ...base, stakeMsat: 0n, federationId: new Uint8Array(32), protocolVersion: version,
      startTimeMs: start, entryCloseMs: start - 200n, committeeTimeMs: start - 60000n };
    const rid = roundId(c);
    for (const d of seats) {
      const r = await fetch(`http://127.0.0.1:${d.port}/round`, { method: 'POST', body: encodeRoundContract(c) });
      assert.equal(r.status, 201, `round: ${r.status === 201 ? '' : await r.text()}`);
      assumeAssigned(d.round, rid, c.nodes);
    }
    const session = ed25519.utils.randomSecretKey();
    const entry = freeEntry(rid, session);
    const eid = entryId(entry);
    for (const d of seats) {
      const r = await fetch(`http://127.0.0.1:${d.port}/entry`, { method: 'POST', body: encodeEntryContract(entry),
        headers: { [ENTRY_PROOF_HEADER]: toHex(ed25519.sign(entryProofDigest(eid), session)) } });
      assert.equal(r.status, 201, `entry: ${r.status === 201 ? '' : await r.text()}`);
    }
    while (testNow() < Number(start) + 100) await wait(50);
    const markAnswers = [];
    {
      const st = init(seedWordForEntry(entry, RANDOMNESS));
      const m = { roundId: rid, entryId: eid, tick: 0, stateHash: Uint8Array.from(Buffer.from(stateHash(st), 'hex')),
        inputChainHash: GENESIS_HASH, previousHash: NO_PREVIOUS, sessionPubkey: entry.sessionPubkey };
      const bytes = joinSigned(encodeCheckpoint(m), ed25519.sign(checkpointId(m), session));
      for (const d of seats) { const r = await say(d.port, bytes); markAnswers.push(typeof r === 'string' ? r : `receipt of ${r.length} bytes`); }
      await wait(300);
    }
    skipTo(Number(roundEndMs(c)) + 1000);
    for (const d of seats) assert.equal(await say(d.port, `close ${toHex(rid)}`), 'closed');
    const results = (d) => [...new Set(d.round.results(rid, eid).map((r) => { const p = decodePlayerResult(splitSignedResult(r.bytes).body); return `${p.outcome}/${p.score}`; }))];
    for (let t = Date.now(); Date.now() - t < 6000 && !seats.every((d) => results(d).length); await wait(100));
    assert.deepEqual(markAnswers, ['receipt of 139 bytes', 'receipt of 139 bytes'], 'precondition: both seats receipt the mark');
    assert.deepEqual(seats.map(results), [['FORFEIT/0'], ['FORFEIT/0']]);
  } finally { for (const d of seats) { try { await d.close(); } catch { /* the run's error is the one to report */ } } }
});
