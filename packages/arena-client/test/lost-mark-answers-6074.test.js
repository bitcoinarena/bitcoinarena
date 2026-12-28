// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6074: every answer to one mark is lost while some seats stored it. The client counted no receipt, so it kept no link, and the next mark
// named the same parent: two marks on one parent under the player's own key, the proof a seat signs FORFEIT on. The same bytes go out again first.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SIGNED_CHECKPOINT_BYTES, checkpointId, decodeCheckpoint, splitSigned } from '../../arena-protocol/src/checkpoint.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { rig, drive, wait, HASH } from './marks-rig-6074.js';
import { fastClock } from './fast-clock.js';

fastClock({ stepMs: 25 });

const held = async (s, rid, eid) => {
  const b = new Uint8Array(await (await fetch(`http://127.0.0.1:${s.port}/checkpoints?round=${toHex(rid)}&entry=${toHex(eid)}`)).arrayBuffer()), out = [];
  for (let at = 0; at + SIGNED_CHECKPOINT_BYTES <= b.length; at += SIGNED_CHECKPOINT_BYTES) { const c = decodeCheckpoint(splitSigned(b.subarray(at, at + SIGNED_CHECKPOINT_BYTES)).body); out.push({ tick: c.tick, id: toHex(checkpointId(c)), prev: toHex(c.previousHash) }); }
  return out;
};
/** `stored`: the seats that take mark 20 and whose answer is lost; it reaches none of the others. `last`: that mark is the run's final one. */
async function run({ stored, last = false, refusedAfter = false, dead = null }) {
  const { seats, fronts, client, rid, eid, close } = await rig();
  try {
    let tick = 0; const step = async () => { await drive(client, 10); tick += 10; };
    await step(); assert.equal((await client.markNow(HASH, tick)).live, true);
    fronts.forEach((f, i) => { if (stored.includes(i)) f.loseAnswer = true; else f.dropMarks = true; });
    await step();
    if (last) client.finish({ stateHash: HASH, tick, why: 'the core said DELIVERED' }); else { const m = await client.markNow(HASH, tick); assert.equal(client.witnessed(m.id), 0, 'no answer came'); }
    if (last) await wait(300);
    const has = async (t) => (await Promise.all(seats.map((s) => held(s, rid, eid)))).map((l) => l.filter((m) => m.tick === t).length);
    assert.deepEqual(await has(20), seats.map((_, i) => (stored.includes(i) ? 1 : 0)));
    for (const f of fronts) { f.loseAnswer = false; f.dropMarks = false; }
    if (refusedAfter) for (const f of fronts) f.refuse = 'error the checkpoint is 1501 ticks behind the round\'s clock';
    if (dead !== null) { fronts[dead].dead = 'broken'; for (const c of fronts[dead].wss.clients) c.terminate(); }
    if (!last) {
      for (let i = 0; i < 3; i++) { await wait(300); await step(); await client.markNow(HASH, tick); if (i === 0) for (const f of fronts) f.refuse = null; }
      await step(); await client.finish({ stateHash: HASH, tick, why: 'the core said DELIVERED' });
    }
    await wait(2500);
    const lists = await Promise.all(seats.map((s) => held(s, rid, eid))), all = new Map(lists.flat().map((m) => [m.id, m])), byParent = new Map();
    for (const m of all.values()) byParent.set(m.prev, [...(byParent.get(m.prev) || []), m.tick]);
    const forks = [...byParent.values()].filter((t) => t.length > 1), atEnd = lists.filter((l) => l.some((m) => m.tick === tick)).length;
    console.log(`  FACTS stored ${stored} lost ${last ? 'final ' : ''}answers: marks ${lists.map((l) => l.map((m) => m.tick).join('+')).join(' | ')}; forks ${JSON.stringify(forks)}; final mark at ${atEnd} seats`);
    return { forks, atEnd };
  } finally { await close(client); }
}
for (const stored of [[1, 2, 3], [0, 1, 2], [4], [1, 2, 3, 4]])
  test(`#6074 all answers to a mark are lost, seats ${stored} hold it: it goes out again before any other`, async () => {
    const r = await run({ stored }); assert.deepEqual(r.forks, []); assert.equal(r.atEnd, 7);
  });
test('#6074 the same for the run\'s final mark: it is offered until the seats have it', async () => {
  const r = await run({ stored: [1, 2, 3], last: true }); assert.deepEqual(r.forks, []); assert.ok(r.atEnd >= 5, `at ${r.atEnd} seats`);   // the home seat's socket went with the run's end and is not opened again
});
test('#6074 nobody stored it and the seats will not take it any more: the run is not held up by it', async () => {
  const r = await run({ stored: [], refusedAfter: true }); assert.deepEqual(r.forks, []); assert.equal(r.atEnd, 7);
});
test('#6074 one of the seats that stored it dies: the others carry it', async () => {
  const r = await run({ stored: [1, 2, 3], dead: 2 }); assert.deepEqual(r.forks, []); assert.equal(r.atEnd, 6);
});
test('#6074 the home seat takes the ticks and no mark, the others\' answers to the last ticks are still on their way: the final mark reaches them', async () => {
  const { seats, fronts, client, rid, eid, close } = await rig();
  try {
    await drive(client, 10); assert.equal((await client.markNow(HASH, 10)).live, true);
    fronts[0].refuse = 'error the mark at tick 20 is 1501 ticks behind the round\'s clock'; for (const f of fronts.slice(1)) f.slowMs = 60;
    await drive(client, 10); assert.equal((await client.markNow(HASH, 20)).live, true);
    await drive(client, 10); await client.finish({ stateHash: HASH, tick: 30, why: 'the core said DELIVERED' }); await wait(2500);
    const last = (await Promise.all(seats.map((s) => held(s, rid, eid)))).map((l) => (l.length ? l.at(-1).tick : 0));
    console.log(`  FACTS home takes no mark: last marks ${last}`); assert.deepEqual(last, [10, 30, 30, 30, 30, 30, 30]);
  } finally { await close(client); }
});
