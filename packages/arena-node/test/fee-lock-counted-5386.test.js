// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5386 (audit #1489 r41-entry-1, gap in #5179): verifyFeeLock writes the fee lock (putFeeLock) and then, for a stake lock already verified and
// waiting for it, the "stake counted" row (putStakeSeen) as two commits. A seat that stops between them holds both locks and never counts
// the stake: every repeat POST /fee-lock and POST /lock is answered "already verified here" from the stored rows (#4313), and nothing writes
// the counted row again. Safe behaviour: after a stop there, the same POSTs (or the seat on its own) count the stake.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lockRound, lockAndPlay } from './lock-round-fixture.js';
import { b32 } from './window-fixture.js';
import { skipTo } from './test-clock.js';
import { roundMintsFees } from '../src/stake-lock-signer-node.js';
import { decodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { lockFieldsToJson } from '../../arena-protocol/src/stake-lock.js';
import { toHex, sha256 } from '../../arena-protocol/src/hash.js';

const who = { name: 'p5386', key: b32(0x41), worldSecret: new Uint8Array(32), ticks: 0, words: () => [0, 0, 0, 0, 0] };
const post = (port, path, played, fields) => fetch(`http://127.0.0.1:${port}/${path}?entry=${toHex(played.eid)}`, { method: 'POST', body: JSON.stringify(lockFieldsToJson(fields)) })
  .then(async (r) => ({ status: r.status, said: (await r.text()).slice(0, 200) }));

test('#5386: a seat stopped between the fee lock and the stake\'s counted row counts the stake on the repeated POSTs', { timeout: 120000 }, async () => {
  const w = await lockRound({});
  try {
    skipTo(Number(w.c.committeeTimeMs) + 20);
    const row = w.nodes[0].round.get(w.rid);
    assert.equal((await roundMintsFees({ contract: decodeRoundContract(new Uint8Array(row.contract)), port: w.port })).mints, true, 'the round mints no fee lock');
    const played = await lockAndPlay(w, who, { feeLock: true, noMarks: true, only: [] });
    const feeFields = { ...played.fields, paymentImage: { kind: 'hash', bytes: sha256(played.entry.feePreimage) }, amountMsat: played.entry.feeMsat };
    const d0 = w.nodes[0];
    const s = await post(d0.port, 'lock', played, played.fields);
    assert.equal(s.status, 201, s.said);
    assert.equal(d0.round.stakeSeen(played.eid), null, 'counted before its fee lock');
    // the seat stops right after putFeeLock: putStakeSeen throws once, as a process killed there never runs it
    const real = d0.round.putStakeSeen;
    d0.round.putStakeSeen = function stopped() { d0.round.putStakeSeen = real; throw new Error('the seat stopped before the stake was counted'); };
    const stopped = await post(d0.port, 'fee-lock', played, feeFields).catch((e) => ({ status: 0, said: e.message }));
    assert.notEqual(stopped.status, 201, `the stop was not reached: ${stopped.said}`);
    const fee2 = await post(d0.port, 'fee-lock', played, feeFields);
    const stake2 = await post(d0.port, 'lock', played, played.fields);
    console.log('  FACTS (#5386):', JSON.stringify({ stopped, fee2, stake2, stakeLock: !!d0.round.stakeLock(played.eid), feeLock: !!d0.round.feeLock(played.eid), counted: !!d0.round.stakeSeen(played.eid) }));
    assert.ok(d0.round.stakeSeen(played.eid) || !d0.round.feeLock(played.eid),
      'the seat holds the stake lock and the fee lock, answers both POSTs "verified", and never counts the stake');
  } finally { await w.close(); }
});
