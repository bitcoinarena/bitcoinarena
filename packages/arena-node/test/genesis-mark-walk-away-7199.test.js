// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// A RUN THAT IS ONE FIRST MARK AND NO INPUT AT ALL IS A WALK-AWAY ON A 2.0 ROUND TOO (protocol 40 to 42): FORFEIT, score 0, signed at the
// close, as an entry that sent nothing is. The mark is sent live, at the round's start; the round is closed at its end, and then the clock
// is moved past final_after and past the re-run window, so the test shows what the entry becomes for good.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519.js';

import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { resultFinality } from '../src/finality.js';
import { assumeAssigned } from './assignment.js';
import { rand, WINDOW_MS, WINNER, GENESIS_HASH, contractFor, say, opts, wait, RANDOMNESS } from './window-fixture.js';
import { testNow, skipTo, decidesFromMs } from './test-clock.js';
import { encodeRoundContract, roundId, encodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { encodeCheckpoint, checkpointId, joinSigned, NO_PREVIOUS } from '../../arena-protocol/src/checkpoint.js';
import { decodePlayerResult, splitSignedResult } from '../../arena-protocol/src/result.js';
import { roundEndMs } from '../../arena-protocol/src/first-mark.js';
import { init } from '../../nextblock/src/sim.js';
import { hash as stateHash } from '../../nextblock/src/state.js';
import { seedWordForEntry } from '../../arena-protocol/src/seed.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { ENTRY_PROOF_HEADER, entryProofDigest } from '../../arena-protocol/src/entry-proof.js';
import { HOSTED } from './plugins/hosted.js';

async function run({ mark, version }) {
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
    const entry = { roundId: rid, playerPubkey: WINNER.key, sessionPubkey: ed25519.getPublicKey(session),
      stakeCommitment: rand(32), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n, joinTick: 0, worldSecret: WINNER.worldSecret,
      vssSharesRef: new Uint8Array(32), stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32),
      stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n },
      claimKeyAttestationRef: new Uint8Array(32) };
    const eid = entryId(entry);
    for (const d of seats) {
      const r = await fetch(`http://127.0.0.1:${d.port}/entry`, { method: 'POST', body: encodeEntryContract(entry),
        headers: { [ENTRY_PROOF_HEADER]: toHex(ed25519.sign(entryProofDigest(eid), session)) } });
      assert.equal(r.status, 201, `entry: ${r.status === 201 ? '' : await r.text()}`);
    }
    while (testNow() < Number(start) + 100) await wait(50);
    const markAnswers = [];
    if (mark) {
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
    const s = (await (await fetch(`http://127.0.0.1:${a.port}/closing?round=${toHex(rid)}`)).json()).find((x) => x.entry === toHex(eid)) || {};
    const out = { version, markAnswers, results: seats.map(results), closing: s.state, why: String(s.lastWhy || '').slice(0, 90), later: [] };
    const finalAfter = await decidesFromMs(c);
    for (const [name, at] of [['final_after', finalAfter + 1000], ['re-run window over', finalAfter + 602000], ['a day later', finalAfter + 86400000]]) {
      skipTo(at); await wait(2500);
      const f = resultFinality(a.round, rid, eid);
      out.later.push({ name, state: f.state, holdsRound: !!f.holdsRound, noQuorum: !!f.noQuorum, results: results(a), why: String(f.why || '').slice(0, 200) });
    }
    return out;
  } finally { for (const d of seats) { try { await d.close(); } catch { /* the run's error is the one to report */ } } }
}

test('control, protocol 42: an entry that sent nothing is FORFEIT 0 at both seats', { timeout: 60000 }, async () => {
  const r = await run({ mark: false, version: 42 });
  console.log('  FACTS (nothing sent):', JSON.stringify(r));
  assert.deepEqual(r.results, [['FORFEIT/0'], ['FORFEIT/0']]);
});

for (const version of [42, 40]) {
  test(`protocol ${version}: an entry that sent one first mark and no input is FORFEIT 0 too`, { timeout: 60000 }, async () => {
    const r = await run({ mark: true, version });
    console.log('  FACTS (one mark, no batch):', JSON.stringify(r));
    assert.deepEqual(r.markAnswers, ['receipt of 139 bytes', 'receipt of 139 bytes'], 'precondition: both seats receipt the mark');
    assert.deepEqual(r.results, [['FORFEIT/0'], ['FORFEIT/0']]);
  });
}
