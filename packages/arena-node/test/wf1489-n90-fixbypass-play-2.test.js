// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 n90 fix-bypass play 2: A BYPASS OF #2707 THROUGH THE OLDER FRAME TYPE. #2707 refuses a SIGNED batch frame (0x..
// TYPE_SIGNED_INPUT_BATCH) larger than any batch the store takes before it is decoded - in playOf and in the handler. The
// older UNSIGNED frame (TYPE_INPUT_BATCH, refused since #1503) is still decoded whole by playOf (decodeInputBatch: the decode
// and its canonical re-encode) on the seat's thread before the handler refuses it by its type byte. The same few-MB batch sent
// bare, with no signature bytes at all, holds the loop as the signed one did before #2707.
// (The original #2707 text follows.)
// kanban #1489 round 4 (play path): A STRANGER'S UNSIGNED, OVERSIZED BATCH FRAME IS DECODED AND RE-ENCODED SEVERAL TIMES ON THE
// SEAT'S ONE THREAD BEFORE ANYTHING REFUSES IT. The /play socket takes frames up to MAX_FRAME_BYTES (the largest batch the
// encoder can write, several MB), while round.batch refuses any batch over TRANSCRIPT_BATCH_MAX_BYTES (65535) - and only
// after the signature check. Before that, playOf (splitSignedBatch: decode, the canonical re-encode, batchId's encode +
// hash) and round.signedBatch (the same again) run on the whole frame, for any made-up entry id, with a zero signature.
// One frame of a few MB from anybody holds the loop that answers every player's batch and mark. Safe: a signed batch frame
// larger than any batch the store takes is refused before it is decoded, so one such frame costs the seat almost nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WebSocket } from 'ws';
import { lockPort } from './lock-fixture.js';
import { lockRound } from './lock-round-fixture.js';
import { wait } from './window-fixture.js';
import { encodeInputBatch, joinSignedBatch, TAPE_PRICES } from '../../arena-protocol/src/batch.js';
import { TRANSCRIPT_BATCH_MAX_BYTES } from '../src/round.js';
import { MAX_FRAME_BYTES } from '../src/server.js';

test('wf1489-n90-fixbypass-play-2: an oversized bare (TYPE_INPUT_BATCH) batch frame does not hold the seat\'s thread', async () => {
  const port = lockPort();
  const w = await lockRound({ port });
  try {
    const N = 65535;
    const b = {
      roundId: w.rid, entryId: new Uint8Array(32).fill(7), previousHash: new Uint8Array(32), firstTick: 0,
      ticks: Array.from({ length: N }, () => [1, 2, 3, 4, 5]),
      liquidations: Array.from({ length: N }, (_, i) => [i, 1]),
      loads: Array.from({ length: N }, (_, i) => [i, 1, 1, 1]),
      samples: Array.from({ length: N }, (_, i) => [i, 1]),
      tapes: [[0, ...Array.from({ length: TAPE_PRICES }, () => 1)]],
    };
    const body = encodeInputBatch(b);
    const frame = body;   // the bare, older frame type: no signature at all
    assert.ok(frame.length <= MAX_FRAME_BYTES, 'the frame must fit the socket cap');
    assert.ok(frame.length > TRANSCRIPT_BATCH_MAX_BYTES * 10, 'the frame is far over any batch the store takes');
    const port0 = w.a.port;
    // the same batch as the frame #2707 guards (signed type, zero signature) and as the older bare frame: each sent FRAMES times
    const signedFrame = joinSignedBatch(body, new Uint8Array(64));
    const sendAll = async (f) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port0}/play`);
      await new Promise((r, j) => { ws.on('open', r); ws.on('error', j); });
      const answers = [];
      ws.on('message', (d) => answers.push(d.toString()));
      let last = Date.now(); let worst = 0;
      const tick = setInterval(() => { const now = Date.now(); worst = Math.max(worst, now - last); last = now; }, 5);
      const t0 = Date.now();
      for (let i = 0; i < FRAMES; i++) ws.send(f);
      for (const stop = Date.now() + 60000; Date.now() < stop && answers.length < FRAMES; await wait(20));
      const took = Date.now() - t0;
      clearInterval(tick);
      ws.close();
      return { answers: answers.length, answer: (answers[0] || '').slice(0, 90), tookMs: took, worstLoopGapMs: worst };
    };
    const FRAMES = 20;
    const signed = await sendAll(signedFrame);
    const bare = await sendAll(frame);
    const facts = { frameBytes: frame.length, storeMax: TRANSCRIPT_BATCH_MAX_BYTES, frames: FRAMES, signedAfter2707: signed, bareOlderType: bare };
    console.log('  FACTS:', JSON.stringify(facts));
    assert.equal(bare.answers, FRAMES, 'every frame is answered');
    // safe: the older frame type, refused by its type byte, costs the seat no more than the frame #2707 refuses by its size
    assert.ok(bare.tookMs <= 3 * signed.tookMs + 100,
      `${FRAMES} bare ${frame.length}-byte batch frames (refused only for their type) held the seat ${bare.tookMs} ms (worst loop gap ${bare.worstLoopGapMs} ms), `
      + `the same batch in the signed frame #2707 refuses before decoding ${signed.tookMs} ms (worst gap ${signed.worstLoopGapMs} ms)`);
  } finally {
    await Promise.race([w.close(), wait(5000)]);
  }
});
