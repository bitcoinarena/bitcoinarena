// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// a22 s00-reorg-play 1: a reorg past the beacon AFTER the player's run was played and receipted. Ruling #4430: a round that took entries
// keeps its committee whatever a later branch draws. The WORLD must stay too: the run was played, marked and receipted in the world of the
// beacon every seat named then. The seats must not replay it in the world of the replacement block.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lockRound, lockAndPlay, closeRound } from './lock-round-fixture.js';
import { WINNER } from './window-fixture.js';
import { chainBeacon } from '../src/beacon-source.js';
import { publicationOf } from '../../arena-protocol/tools/chainview.js';
import { blockHashOf } from '../../arena-protocol/src/chain.js';
import { decodeCheckpoint, CHECKPOINT_BYTES } from '../../arena-protocol/src/checkpoint.js';
import { decodePlayerResult, splitSignedResult } from '../../arena-protocol/src/result.js';
import { coreOfGame } from '../src/plugins.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { replay } from '../src/replay.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const coreOf = (c) => { const f = coreOfGame(c, NEXTBLOCK); assert.equal(f.ok, true, f.why); return { ...f.core, config: f.config }; };
const said = async (d, rid) => { const r = await fetch(`http://127.0.0.1:${d.port}/randomness?round=${toHex(rid)}`); return toHex(new Uint8Array(await r.arrayBuffer())); };
const resultsAt = (d, w, eid) => d.round.results(w.rid, eid).filter((r) => toHex(r.nodePubkey) === toHex(d.round.pubkey))
  .map((r) => { const b = decodePlayerResult(splitSignedResult(r.bytes).body); return { outcome: b.outcome, score: b.score }; });

async function played() {
  const w = await lockRound();
  const p = await lockAndPlay(w, WINNER);
  const { bytes, count } = w.a.round.checkpoints(w.rid, p.eid);
  assert.ok(count >= 1, 'fixture: a receipted mark');
  const m = decodeCheckpoint(bytes.subarray(0, CHECKPOINT_BYTES));
  const under = (h) => replay(w.a.round.transcript(w.rid, p.eid), p.entry, { core: coreOf(w.c), roundRandomness: h, marks: [{ tick: m.tick, stateHash: m.stateHash }] });
  return { w, p, under };
}

test('control: no reorg - both seats sign the run the player drove', async () => {
  const { w, p, under } = await played();
  try {
    const own = under(w.randomness);
    assert.equal(own.agrees, true); assert.equal(own.outcome, 'DELIVERED');
    await closeRound(w, { window: false });
    for (const d of [w.a, w.b]) assert.deepEqual(resultsAt(d, w, p.eid), [{ outcome: 'DELIVERED', score: own.score }]);
  } finally { await w.close(); }
});

test('a reorg past the beacon after the run was receipted does not move the run into another world', async () => {
  const { w, p, under } = await played();
  try {
    const own = under(w.randomness);
    assert.equal(own.agrees, true); assert.equal(own.outcome, 'DELIVERED');
    // the reorg: every block below the beacon stands, the beacon's block carries another transaction, so it and all above it are other blocks
    const before = w.slot.randomnessFor({ contract: w.c });
    const oldView = w.slot.chainWith(w.c);
    // the seat's production beacon reader (main.js randomnessFor), on the same two branches
    let shown = oldView;
    const heightOf = (hash) => Number(hash);
    const call = async (m, a = []) => m === 'getblockcount' ? shown.firstHeight + shown.blocks.length - 1 : m === 'getblockhash' ? String(a[0])
      : Buffer.from(shown.blocks[heightOf(a[0]) - shown.firstHeight].header).toString('hex');
    const reader = chainBeacon({ call, window: 31, recheckMs: -1 });
    await reader.refresh(w.c);
    assert.equal(toHex(reader.for({ contract: w.c }).hash), toHex(before.hash), 'fixture: the reader names the first branch\'s beacon');

    w.slot.extra = { [before.height]: [publicationOf({ ...w.c, minScore: w.c.minScore + 1 })] };
    w.slot.views.clear();
    const after = w.slot.randomnessFor({ contract: w.c });
    const newView = w.slot.chainWith(w.c);
    const i = before.height - oldView.firstHeight;
    assert.equal(toHex(blockHashOf(newView.blocks[i - 1].header)), toHex(blockHashOf(oldView.blocks[i - 1].header)), 'fixture: the block below the beacon stands');
    assert.equal(after.height, before.height); assert.notEqual(toHex(after.hash), toHex(before.hash));
    shown = newView;
    let got;
    for (let n = 0; n < 50; n++) { got = reader.for({ contract: w.c }); if (got && toHex(got.hash) === toHex(after.hash)) break; await new Promise((r) => setTimeout(r, 10)); }
    assert.equal(got && toHex(got.hash), toHex(after.hash), 'fixture: the production reader follows the reorg to the new beacon');

    const other = under(after.hash);
    console.log('  FACTS (depth of the first beacon at the reorg):', oldView.blocks.length - i);
    console.log('  FACTS (played world / other world):', own.outcome, own.score, own.agrees, '/', other.outcome, other.score, other.agrees);
    assert.equal(other.agrees, false, 'fixture: the new world does not reach the receipted mark');
    await closeRound(w, { window: false });
    const signed = [w.a, w.b].map((d) => resultsAt(d, w, p.eid));
    console.log('  FACTS (randomness now):', await said(w.a, w.rid) === toHex(after.hash) ? 'the new branch' : 'the kept beacon');
    console.log('  FACTS (signed):', JSON.stringify(signed));
    assert.deepEqual(signed, [[{ outcome: 'DELIVERED', score: own.score }], [{ outcome: 'DELIVERED', score: own.score }]],
      'an honest winner\'s receipted run was signed as another run: the seats replayed it in the world of a block that replaced the beacon it was played on');
  } finally { await w.close(); }
});
