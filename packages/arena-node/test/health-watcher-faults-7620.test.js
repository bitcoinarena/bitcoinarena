// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #7620: a store that fails for good no longer ends the seat, it says one [timer] line an hour. The health watcher reads that line and says when
// the fault lasts. The line is made by the seat's own timerPasses and read by the watcher's own script from real files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { config, assess, alertsDue } from '../tools/health-watcher.mjs';
import { faultsConfig, faultsDue, readFaults, faultIn } from '../tools/health-watcher-faults.mjs';
import { timerPasses } from '../src/timer-pass.js';

const MIN = 60000, T0 = Date.UTC(2026, 11, 28, 10, 0, 0);
const run = (cmd, args, o = {}) => new Promise((ok, no) => execFile(cmd, args, { timeout: 20000, ...o }, (e, out) => (e ? no(e) : ok(out))));
const facts = (faults, nowMs) => ({ nowMs, load: [1, 1, 1], seats: [], units: {}, lists: [], games: [], duty: [], pending: [], answering: [], minerc: null, faults });

function rig() {
  const dir = mkdtempSync(join(tmpdir(), 'faults-7620-')), log = join(dir, 'seat-1.log');
  writeFileSync(log, '[timer] old: a fault from before the watcher read this log - goes on with its next pass\n');
  const cfg = config({ HW_STATE: '/nonexistent/hw.json', HW_SEAT_LOGS: `seat 1,${log}` }, []);
  const w = { now: T0, state: {}, log, cfg };
  const seat = timerPasses({ stopped: () => false, now: () => w.now, say: (l) => appendFileSync(log, `noise\n${l}\n`) });
  w.fails = seat.pass('prune', () => { throw new Error(`database disk image is malformed at ${w.now}`); }, { of: () => 'ab'.repeat(32) });
  w.pass = async () => {
    const due = faultsDue(cfg.faults, w.state.seatFaults, w.now);
    const r = assess(facts(due.length ? await readFaults(run, due, w.state.seatFaults) : null, w.now), w.state, cfg);
    w.state = r.state; w.said = alertsDue(r.problems, r.state, cfg, w.now).filter((a) => a.key.startsWith('seat-fault:'));
    return r.problems.filter((p) => p.key.startsWith('seat-fault:'));
  };
  /** The seat's timer every 5 min and the watcher beside it, for so long. */
  w.go = async (min, failing) => { let p; for (let i = 0; i < min; i += 5) { w.now += 5 * MIN; if (failing) w.fails(); p = await w.pass(); } return p; };
  return w;
}

test('#7620 a fault that lasts is alerted with its place and words, and ends when it is gone', async () => {
  const w = rig();
  assert.deepEqual(await w.pass(), [], 'what the log held before is not new');
  assert.deepEqual(await w.go(55, true), [], 'said once so far');
  const [p] = await w.go(20, true);
  assert.equal(p.key, 'seat-fault:seat 1:prune'); assert.equal(p.alert, true); assert.match(p.title, /seat 1: "prune" fails at every pass since 10:05 UTC/); assert.match(p.lines[0], /database disk image is malformed/);
  assert.equal(w.said.length, 1); assert.match(w.said[0].text, /#7620/);
  assert.equal((await w.go(120, true)).length, 1, 'it lasts, it stays');
  assert.deepEqual(await w.go(200, false), [], 'gone');
});

test('#7620 a fault met once, or said again by a seat that was started anew, is no alert', async () => {
  const w = rig(); await w.pass();
  await w.go(5, true);
  appendFileSync(w.log, '[timer] prune abababababababab: database disk image is malformed at 5 - goes on with its next pass\n');
  assert.deepEqual(await w.go(120, false), []);
});

test('#7620 a log that began anew is read from its start; a log that cannot be read changes nothing', async () => {
  const w = rig(); await w.pass(); await w.go(75, true);
  const size = w.state.seatFaults.sizes['seat 1'];
  writeFileSync(w.log, '[timer] prune: database disk image is malformed at 6 - goes on with its next pass\n');
  w.now += 10 * MIN; assert.equal((await w.pass()).length, 1); assert.ok(w.state.seatFaults.sizes['seat 1'] < size); assert.equal(w.state.seatFaults.seen['seat 1:prune'].lastMs, w.now);
  const r = assess(facts([{ label: 'seat 1', error: 'no answer' }], w.now + 300 * MIN), w.state, w.cfg);
  assert.equal(r.problems.filter((p) => p.key.startsWith('seat-fault:')).length, 1, 'unread is not gone');
});

test('#7620 off unless named; a line\'s place without its round, its fault without its numbers', () => {
  assert.deepEqual(faultsConfig({}).logs, []); assert.deepEqual(faultsDue(faultsConfig({}), null, T0), []);
  assert.deepEqual(faultsConfig({ HW_SEAT_LOGS: "seat 1,/a/b-1.log;seat 9,/c.log,u@h;bad,/a'b" }).logs, [{ label: 'seat 1', path: '/a/b-1.log', host: '-' }, { label: 'seat 9', path: '/c.log', host: 'u@h' }]);
  const a = faultIn('[timer] prune abababababababab: locked at 12 (store.js:88) - goes on with its next pass'), b = faultIn('[timer] prune cdcdcdcdcdcdcdcd: locked at 99 (store.js:88) - goes on with its next pass');
  assert.equal(a.place, 'prune'); assert.equal(a.fault, b.fault);
});
