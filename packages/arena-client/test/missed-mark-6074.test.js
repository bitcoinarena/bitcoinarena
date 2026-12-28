// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6074: two seats miss one mark because their sockets were away for a moment, then another seat dies. Before the client kept its marks the two
// refused every mark after it ("the checkpoint does not follow the chain head"), the run hung on the other five, and with one of those dead nothing
// was carried any more: the final mark was never sent, the run ended at its last carried mark (FAILED), and the shell still said "safe".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { secureTranscript } from '../src/transcript-upload.js';
import { rig, drive, marksAt, cut, wait, HASH } from './marks-rig-6074.js';
import { fastClock } from './fast-clock.js';

fastClock({ stepMs: 25 });

const STEP = 10;

async function run({ miss, death }) {
  const { seats, fronts, client, rid, eid } = await rig(); const out = [];
  try {
    let tick = 0;
    const mark = async (label) => {
      await drive(client, STEP); tick += STEP;
      const m = await client.markNow(HASH, tick) || {};
      out.push({ tick, live: !!m.live, refused: (m.refused || []).map((x) => x.replace(/^\S+ /, '').slice(0, 60)), unreached: (m.unreached || []).length, why: m.skippedForLink ? 'skipped: the mark before it is not carried' : m.timedOut ? 'timed out' : '' });
      console.log(`  ${label.padEnd(34)} mark ${tick}: ${JSON.stringify(out.at(-1))} | marks held ${(await Promise.all(seats.map((s) => marksAt(s, rid, eid)))).join(',')} | pending ${client.pendingLink ? client.pendingLink.tick : '-'}`);
    };
    await mark('all seven');
    if (miss) { cut(fronts[5], true); cut(fronts[6], true); await mark('seats 6 and 7 away for a moment'); cut(fronts[5], false); cut(fronts[6], false); await wait(1200); }
    await mark('6 and 7 are back'); await mark('still all alive');
    if (death) { fronts[1].dead = 'broken'; cut(fronts[1], true); }
    await mark(death ? 'seat 2 is dead' : 'nobody died'); await mark('the player drives on');
    await drive(client, STEP); tick += STEP;
    const fin = await client.finish({ stateHash: HASH, tick, why: 'the core said DELIVERED' });
    await wait(2500);
    const held = await Promise.all(seats.map((s) => marksAt(s, rid, eid))), ticks = seats.map((s) => s.round.transcript(rid, eid).ticks.length);
    const safe = await secureTranscript({ roundId: rid, entryId: eid, nodes: [client.base, ...client.peers], finalTick: tick, waitMs: 1500 });
    const finalSeats = fin && fin.mark && fin.mark.id ? client.witnessed(fin.mark.id) : 0;
    console.log(`  the end: tick ${tick}, final mark ${fin && fin.mark ? (fin.mark.skippedForLink ? 'NOT SENT (skipped for the link before it)' : 'sent') : 'none'}, receipted by ${finalSeats} | marks held ${held.join(',')} | ticks held ${ticks.join(',')} | shell says safe: ${safe.safe} (${safe.holders.length} of ${safe.need})`);
    return { out, finalSeats, held, ticks, safe, tick };
  } finally { client.ended = true; try { client.close(); } catch { /* gone */ } client.leftPage = true; for (const f of fronts) await f.close(); for (const s of seats) await s.close(); }
}

test('control: one seat dies in mid-run, no mark was ever missed: every mark is carried', async () => {
  const r = await run({ miss: false, death: true });
  assert.ok(r.out.every((m) => m.live)); assert.ok(r.finalSeats >= 5);
});
test('two seats missed one mark and are back, nobody dies: do they take the later marks', async () => {
  const r = await run({ miss: true, death: false });
  assert.ok(r.finalSeats >= 5, 'the final mark is carried'); assert.equal(Math.min(...r.held), Math.max(...r.held), 'every living seat holds every mark');
});
test('two seats missed one mark and are back, then one seat dies: the run is still carried', async () => {
  const r = await run({ miss: true, death: true });
  assert.ok(r.finalSeats >= 5, `the final mark is receipted by ${r.finalSeats}`);
});
