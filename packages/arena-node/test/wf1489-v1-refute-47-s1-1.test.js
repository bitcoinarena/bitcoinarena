// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 refute of #1532: the relay cap is ONE pool for everybody. A stranger who holds one entry (its own, in any round
// this seat holds) sends many DIFFERENT decodable transcripts of that entry (random signed-checkpoint-sized marks: decodeTranscript
// does not check them) until `relayed` reaches RELAY_MOST. From then on every honest relay - another player's real transcript, a
// slash proof - gets 507 until the attacker's round passes its claim window (never, for a contract with no claim window).
// Safe behaviour: what one entry (one party) can park is bounded far below the pool, so honest transcripts are still kept.
// Every door now checks each mark's signature: the junk is refused and nothing of it is kept, and the other entry's real transcript is taken.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

process.env.ARENA_RELAY_MOST = String(4 * 1024 * 1024);   // a small pool so the test is quick; the live 256 MiB fills the same way
const { serve } = await import('../src/server.js');
const { encodeTranscript, decodeTranscript, transcriptHashFor, GENESIS } = await import('../../arena-protocol/src/transcript.js');
const { SIGNED_CHECKPOINT_BYTES, encodeCheckpoint, checkpointId, joinSigned, NO_PREVIOUS } = await import('../../arena-protocol/src/checkpoint.js');
const { toHex } = await import('../../arena-protocol/src/hash.js');
const { HOSTED } = await import('./plugins/hosted.js');
const { copiedRound } = await import('./forfeit-round.js');

test('one held entry fills the shared relay pool; an honest transcript of another entry is then refused', async () => {
  const w = copiedRound(), db = w.stores[0], rid = w.rid, attackerEntry = w.copy.eid;
  const honest = w.seats[1].canonicalTranscript(rid, w.original.eid).bytes;
  const r = (n) => new Uint8Array(randomBytes(n));
  const seat = await serve(db, { port: 0, plugins: HOSTED });
  const at = (bytes) => `http://127.0.0.1:${seat.port}/transcript/${toHex(transcriptHashFor(decodeTranscript(bytes), w.contract.protocolVersion))}`;
  // that entry's marks, a sound chain of them, under made-up signatures: only the signatures say they are not the player's
  const chain = (n) => {
    let previousHash = NO_PREVIOUS;
    return Array.from({ length: n }, (_, tick) => {
      const m = { roundId: rid, entryId: attackerEntry, tick: w.copy.joinTick + tick, stateHash: r(32), inputChainHash: GENESIS, previousHash };
      previousHash = checkpointId(m);
      return joinSigned(encodeCheckpoint(m), r(64));
    });
  };
  const put = async (bytes) => { const x = await fetch(at(bytes), { method: 'PUT', body: bytes }); await x.text(); return x.status; };
  const pooled = () => db.prepare('SELECT COUNT(*) AS n FROM relayed').get().n;
  try {
    const answers = [];
    // large ones, and smaller ones (halving the marks) that would top the pool up to the byte
    for (let m = Math.floor((512 * 1024) / SIGNED_CHECKPOINT_BYTES); m >= 1; m = Math.floor(m / 2)) {
      for (let i = 0; i < 2; i++) answers.push(await put(encodeTranscript({ roundId: rid, entryId: attackerEntry, batches: [], marks: chain(m) })));
    }
    console.log(`attacker transcripts of ONE entry sent: ${answers.length}, answered ${[...new Set(answers)].join(' ')}, kept ${pooled()}`);
    assert.ok(answers.length >= 20, `only ${answers.length} junk transcripts were sent`);
    assert.deepEqual(answers.filter((s) => !(s >= 400 && s < 500)), [], 'every junk transcript is refused');
    assert.equal(pooled(), 0, 'the pool holds none of them');
    const got = await put(honest);
    console.log(`honest transcript of another entry: ${got}`);
    assert.equal(got, 201, `an honest transcript was refused with ${got} after one entry's junk`);
    const back = await fetch(at(honest));
    assert.equal(back.status, 200);
    assert.equal(toHex(new Uint8Array(await back.arrayBuffer())), toHex(honest));
  } finally { await seat.close(); }
});
