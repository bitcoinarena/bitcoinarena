// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5179: verifyStakeLock wrote the stake lock (putStakeLock) and its "stake counted" row (putStakeSeen) as two commits. A seat that
// stopped between them, in a round that mints no fee locks, held the lock and never counted it: every repeat POST /lock was answered
// "already verified here" from the lock row, and no fee lock ever came to count it (verifyFeeLock's repair needs one).
// Safe behaviour: the two rows land together or not at all, so the same POST /lock after the restart verifies the lock and counts the stake.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lockRound, lockAndPlay, curve } from './lock-round-fixture.js';
import { b32, opts } from './window-fixture.js';
import { skipTo } from './test-clock.js';
import { CLOCK } from './block-clock.js';
import { HOSTED } from './plugins/hosted.js';
import { serve } from '../src/server.js';
import { roundMintsFees } from '../src/stake-lock-signer-node.js';
import { decodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { lockFieldsToJson } from '../../arena-protocol/src/stake-lock.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const who = { name: 'p5179', key: b32(0x79), worldSecret: new Uint8Array(32), ticks: 0, words: () => [0, 0, 0, 0, 0] };
const lockOnce = (port, played) => fetch(`http://127.0.0.1:${port}/lock?entry=${toHex(played.eid)}`, { method: 'POST', body: JSON.stringify(lockFieldsToJson(played.fields)) })
  .then(async (r) => ({ status: r.status, said: (await r.text()).slice(0, 240) }));
// ONE RETRY: a kept-alive connection to the server before the restart answers with a closed socket
const lockAt = (port, played) => lockOnce(port, played).catch(() => lockOnce(port, played));

// a round whose federation fee rule is not known mints no fee lock: a verified stake lock is counted at once
async function noFeeRound() {
  const w = await lockRound({});
  skipTo(Number(w.c.committeeTimeMs) + 20);
  w.port.feeRule = null;
  const row = w.nodes[0].round.get(w.rid);
  assert.equal((await roundMintsFees({ contract: decodeRoundContract(new Uint8Array(row.contract)), port: w.port })).mints, false, 'the round still mints fee locks');
  return w;
}

// the seat stops after the first of the two writes: its putStakeSeen throws once, as a process killed there would never run it
function stopBeforeCounted(round) {
  const real = round.putStakeSeen;
  round.putStakeSeen = function stopped() { round.putStakeSeen = real; throw new Error('the seat stopped before the stake was counted'); };
}

test('#5179: a seat stopped between the stake lock and its counted row counts the stake on the same POST /lock after a restart', { timeout: 120000 }, async () => {
  const w = await noFeeRound();
  let again = null;
  try {
    const played = await lockAndPlay(w, who, { feeLock: false, noMarks: true, only: [] });
    const d0 = w.nodes[0];
    stopBeforeCounted(d0.round);
    const stopped = await lockAt(d0.port, played);
    assert.notEqual(stopped.status, 201, `the stop was not reached: ${stopped.said}`);
    // SEAT 0 RESTARTS: the same store, the same port, the same options lockRound stood it with
    const port0 = d0.port, store0 = d0.round.db;
    await d0.close();
    again = await serve(store0, { plugins: HOSTED, port: port0, ...opts, stakeLocks: w.slot.port, poolCurve: curve, finality: { everyMs: 100 },
      chainFor: w.slot.chainFor, randomnessFor: w.slot.randomnessFor, lnurlFetch: w.lnurl.fetchLike,
      seatedGatewaysGiven: w.slot.port.seatedGateways ? () => w.slot.port.seatedGateways() : null, payoutFeeMaxGiven: w.slot.port.payoutFeeMax ? () => w.slot.port.payoutFeeMax() : null });
    again.round.chainView = CLOCK.chainView();
    const there = w.nodes.slice(1).map((o) => `http://127.0.0.1:${o.port}`);
    again.verifier.peers = there; again.stakeSecrets.peers = there; again.dkg.peers = there;
    const repeat = await lockAt(port0, played);
    console.log('  FACTS (#5179):', JSON.stringify({ stopped, repeat, lock: !!again.round.stakeLock(played.eid), counted: !!again.round.stakeSeen(played.eid) }));
    assert.equal(repeat.status, 201, repeat.said);
    assert.ok(again.round.stakeLock(played.eid), 'the restarted seat holds no stake lock for the entry');
    assert.ok(again.round.stakeSeen(played.eid), `the restarted seat holds the stake lock and never counts it: ${repeat.said}`);
  } finally { if (again) await again.close(); w.nodes.splice(0, 1); await w.close(); }
});

test('#5179: a throw between the stake lock and its counted row leaves neither row', { timeout: 120000 }, async () => {
  const w = await noFeeRound();
  try {
    const played = await lockAndPlay(w, who, { feeLock: false, noMarks: true, only: [] });
    const d0 = w.nodes[0];
    stopBeforeCounted(d0.round);
    const stopped = await lockAt(d0.port, played);
    assert.notEqual(stopped.status, 201, `the stop was not reached: ${stopped.said}`);
    assert.equal(d0.round.stakeSeen(played.eid), null, 'the stake was counted although its write threw');
    assert.equal(d0.round.stakeLock(played.eid), null, 'the stake lock was kept although its counted row was never written');
  } finally { await w.close(); }
});
