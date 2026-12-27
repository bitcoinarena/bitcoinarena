// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 round 4 (play path): A STRANGER'S UNSIGNED, OVERSIZED BATCH FRAME IS DECODED AND RE-ENCODED SEVERAL TIMES ON THE
// SEAT'S ONE THREAD BEFORE ANYTHING REFUSES IT. The /play socket takes frames up to MAX_FRAME_BYTES (the largest batch the
// encoder can write, several MB), while round.batch refuses any batch over TRANSCRIPT_BATCH_MAX_BYTES (65535) - and only
// after the signature check. Before that, playOf (splitSignedBatch: decode, the canonical re-encode, batchId's encode +
// hash) and round.signedBatch (the same again) run on the whole frame, for any made-up entry id, with a zero signature.
// One frame of a few MB from anybody holds the loop that answers every player's batch and mark. Safe: a signed batch frame
// larger than any batch the store takes is refused before it is decoded, so one such frame costs the seat almost nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { Worker } from 'node:worker_threads';
import { lockPort } from './lock-fixture.js';
import { lockRound } from './lock-round-fixture.js';
import { wait } from './window-fixture.js';
import { ownCpu } from './own-cpu.js';
import { encodeInputBatch, joinSignedBatch, TAPE_PRICES } from '../../arena-protocol/src/batch.js';
import { TRANSCRIPT_BATCH_MAX_BYTES } from '../src/round.js';
import { MAX_FRAME_BYTES } from '../src/server.js';

// the stranger, on a thread of its own: writing a frame costs it processor time that is not the seat's
const STRANGER = `import { workerData, parentPort } from 'node:worker_threads';
import { WebSocket } from ${JSON.stringify(import.meta.resolve('ws'))};
const ws = new WebSocket(workerData.url);
ws.on('open', () => parentPort.postMessage('open'));
ws.on('message', (d) => parentPort.postMessage(d.toString()));
parentPort.on('message', () => ws.send(workerData.frame));`;

test('#1489-r4-play-4: an oversized unsigned batch frame does not hold the seat\'s thread', async () => {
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
    const frame = joinSignedBatch(body, new Uint8Array(64));
    assert.ok(frame.length <= MAX_FRAME_BYTES, 'the frame must fit the socket cap');
    assert.ok(frame.length > TRANSCRIPT_BATCH_MAX_BYTES * 10, 'the frame is far over any batch the store takes');
    const stranger = new Worker(new URL(`data:text/javascript,${encodeURIComponent(STRANGER)}`), { workerData: { url: `ws://127.0.0.1:${w.a.port}/play`, frame } });
    const said = () => once(stranger, 'message', { signal: AbortSignal.timeout(60000) });
    const FRAMES = 5;
    const answers = [], costs = [], cpu = ownCpu();
    try {
      await said();
      cpu.serverMessages();
      for (let i = 0; i < FRAMES; i++) {
        // the processor time the seat uses for this frame, whatever else its thread and the machine do (kanban #7717, #7736)
        const from = cpu.ms;
        stranger.postMessage('send');
        answers.push(String((await said())[0]));
        costs.push(Math.round((cpu.ms - from) * 10) / 10);
      }
    } finally { cpu.stop(); await stranger.terminate(); }
    assert.equal(cpu.runs, FRAMES, 'the seat took each frame as one message');
    // the middle one: 2 to 18 ms measured on two machines, and 103 ms and more with the frame decoded once before it is refused. The first one on its
    // own as well: a seat that decodes only the first frame of a socket spends 118 ms and more on it, and the middle one does not show it
    const cpuMs = [...costs].sort((x, y) => x - y)[FRAMES >> 1];
    const facts = { frameBytes: frame.length, storeMax: TRANSCRIPT_BATCH_MAX_BYTES, frames: FRAMES, answers: answers.length,
      answer: (answers[0] || '').slice(0, 120), cpuMsPerFrame: costs };
    console.log('  FACTS:', JSON.stringify(facts));
    assert.ok(answers.every((a) => /^error /.test(a)), 'every frame is refused');
    assert.ok(costs[0] < 50, `the first ${frame.length}-byte unsigned batch frame of a socket cost the seat's thread ${costs[0]} ms of processor time`);
    assert.ok(cpuMs < 50, `one stranger's ${frame.length}-byte unsigned batch frame cost the seat's thread ${cpuMs} ms of processor time`);
  } finally {
    await Promise.race([w.close(), wait(5000)]);
  }
});
