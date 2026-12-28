// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A LATE JOINER'S RUN IS COUNTED AS THE SEATS COUNT IT (kanban #6013). Measured live 2026-12-20, Next Block v12, round 35fb6bd6, entry 133f1d98:
// the run joined at tick 1061 and ended at 4920; every seat of the committee held its whole transcript (GET /transcript: x-ticks 3859, one hash),
// and the hosted client said "Securing your run: 0 of 5 nodes hold all of it … keep this tab open" for its whole 40 tries. The shell handed
// secureTranscript the client's nextTick (4920, a tick of the round) as the run's length, and secureTranscript compares it with x-ticks, the
// number of ticks a seat holds (from the join tick): 3859 >= 4920 never holds. A run that joined at tick 0 was not hit (the two numbers agree).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { secureTranscript } from '../../arena-client/src/transcript-upload.js';

const ROOT = new URL('../../../', import.meta.url).pathname;
const SHELL = readFileSync(join(ROOT, 'tools/hosted-nextblock/shell.js'), 'utf8');
const shell = () => { const W = {}; runInNewContext(SHELL, { window: W, URL, btoa, globalThis: W }); return W.NB_HOSTED; };

// seven seats that all hold the same run of `ticks` ticks, as GET /transcript answers it (headers only are read)
const seatsHolding = (ticks) => async () => ({ ok: true, status: 200, headers: new Map([['x-ticks', String(ticks)], ['x-transcript-hash', 'ae'.repeat(32)]]), body: null });
const NODES = [1, 2, 3, 4, 5, 6, 7].map((i) => `https://seat${i}.test`);

test('#6013 a run that joined at tick 1061 and ended at 4920 is safe once five seats hold its 3859 ticks', async () => {
  const N = shell();
  assert.equal(typeof N.runTicksOf, 'function', 'the shell says how many ticks of the run the seats must hold');
  const client = { nextTick: 4920, joinedEntry: { joinTick: 1061 } };   // the measured run
  const before = await secureTranscript({ roundId: new Uint8Array(32), entryId: new Uint8Array(32), nodes: NODES, finalTick: client.nextTick, fetcher: seatsHolding(3859) });
  assert.deepEqual([before.safe, before.holders.length], [false, 0], 'the live fault: nextTick as the length reads "0 of 5" while all seven hold the run');
  const ticks = N.runTicksOf(client);
  assert.equal(ticks, 3859);
  const got = await secureTranscript({ roundId: new Uint8Array(32), entryId: new Uint8Array(32), nodes: NODES, finalTick: ticks, fetcher: seatsHolding(3859) });
  assert.deepEqual([got.safe, got.holders.length], [true, 7], got.why);
});

test('#6013 a run from tick 0 counts as before; a run with no tick, or a seat short of the tail, is not safe', async () => {
  const N = shell();
  assert.equal(N.runTicksOf({ nextTick: 4920, joinedEntry: { joinTick: 0 } }), 4920);
  assert.equal(N.runTicksOf({ nextTick: 4920 }), 4920, 'no joined entry: the run began at tick 0');
  assert.equal(N.runTicksOf({ nextTick: 1061, joinedEntry: { joinTick: 1061 } }), null, 'joined and sent nothing: nothing to secure');
  assert.equal(N.runTicksOf(null), null);
  const short = await secureTranscript({ roundId: new Uint8Array(32), entryId: new Uint8Array(32), nodes: NODES, finalTick: N.runTicksOf({ nextTick: 4920, joinedEntry: { joinTick: 1061 } }), fetcher: seatsHolding(3858) });
  assert.equal(short.safe, false, 'a seat one tick short of the run does not hold all of it');
});

test('#6013 the run\'s end secures the count runTicksOf gives, not the client\'s nextTick', () => {
  const over = SHELL.slice(SHELL.indexOf('W.ARENA_RUN_OVER = function'), SHELL.indexOf('// A RUN ALREADY BEGUN'));
  assert.ok(over.length > 0);
  assert.match(over, /var finalTick = runTicksOf\(n && n\.client\)/);
  assert.match(over, /secureRun\(over\.word, finalTick\)/);
  assert.match(SHELL, /var secureRun = function \(word, finalTick\) \{[\s\S]*?secureTranscript\(\{[^}]*finalTick: finalTick/);
});
