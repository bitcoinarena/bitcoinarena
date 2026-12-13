// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf20 c1 longrun/custody 2 (new: clock stepped back on a guardian machine). guardian-ram.js names every snapshot of a RAM guardian by
// the wall clock (snap-<stamp(nowMs)>) and writeSnap prunes by NAME ORDER (readdirSync().sort(), all but the last SNAPS_KEPT dropped) -
// right after it made the new one `current`. A machine whose clock was ahead (an RTC kept in local time read as UTC, a drifting RTC
// before NTP, a bad NTP answer) and is then stepped back leaves two snapshots dated in the "future": every later snapshot sorts BEFORE
// them and is removed the moment it is written, `current` left dangling. A clean stop in that window (ramFinal) deletes its own last
// snapshot; at the next start ramRestore finds no database - the guardian is refused, and its whole RocksDB (only in RAM) is gone except
// the stale future-dated copies. Also ramTick: a `last-set` from the ahead clock makes every tick "already taken" - no snapshot at all
// until the clock catches up, silently.
// SAFE: a clock stepped back never deletes the newest snapshot, never leaves `current` dangling, and never stops the minute's snapshots.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ramRestore, ramSnapshot, ramFinal, ramTick } from '../src/guardian-ram.js';

const fresh = () => { const root = mkdtempSync(join(tmpdir(), 'wf20c1-')); return { root, data: join(root, 'node.db.guardian'), ram: join(root, 'shm', 'a-guardian') }; };
const H = 3600000;

test('audit-4770 a: after the clock is stepped back one hour, a clean stop\'s snapshot survives and the guardian restarts from it', { timeout: 60000 }, async () => {
  const { data, ram, root } = fresh();
  const child = { pid: 424242, kill: () => {} };   // a fedimintd stand-in: the freeze is a no-op here
  const kill = () => {};
  try {
    mkdirSync(join(data, 'database'), { recursive: true }); writeFileSync(join(data, 'database', 'CURRENT'), 'MANIFEST-1\n'); writeFileSync(join(data, 'database', '000001.sst'), 'v1');
    const real = Date.UTC(2026, 11, 12, 6, 0), ahead = real + H;   // booted with the clock one hour ahead
    assert.equal(ramRestore(data, ram, { nowMs: ahead }).ok, true);
    for (const [i, v] of ['v2', 'v3'].entries()) {
      writeFileSync(join(ram, 'database', `00000${2 + i}.sst`), v);
      assert.equal((await ramSnapshot(data, ram, child.pid, { nowMs: ahead + (i + 1) * 60000, kill })).ok, true);
    }
    // NTP steps the clock back to the real time; the guardian keeps working, then the node stops cleanly
    writeFileSync(join(ram, 'database', '000004.sst'), 'v4-newest');
    const s = await ramSnapshot(data, ram, child.pid, { nowMs: real + 5 * 60000, kill });
    writeFileSync(join(ram, 'database', '000005.sst'), 'v5-at-stop');
    const f = await ramFinal(data, ram, { nowMs: real + 6 * 60000 });
    const snaps = readdirSync(join(data, 'ram-snaps')).filter((x) => /^snap-/.test(x)).sort();
    console.log(`  snapshot after the step back: ${JSON.stringify(s)}; clean stop: ${JSON.stringify(f)}; kept: ${snaps.join(', ')}; current resolves: ${existsSync(join(data, 'ram-snaps', 'current', 'CURRENT'))}`);
    // a reboot: RAM empty (a new RAM folder)
    const ram2 = join(root, 'shm2', 'a-guardian');
    const r = ramRestore(data, ram2, { nowMs: real + 10 * 60000 });
    console.log(`  restore after the reboot: ${JSON.stringify(r)}`);
    assert.equal(r.ok, true, `the guardian cannot start after a clean stop: ${r.why}`);
    assert.equal(readFileSync(join(ram2, 'database', '000005.sst'), 'utf8'), 'v5-at-stop', 'the clean stop\'s state is what comes back');
  } finally { child.kill(); }
});

test('audit-4770 b: after the clock is stepped back one hour, the machine\'s minute snapshot set is still taken', { timeout: 60000 }, async () => {
  const { root } = fresh();
  const base = join(root, 'shm');
  const real = Date.UTC(2026, 11, 12, 6, 0), ahead = real + H;
  const sets = [];
  const group = async () => { sets.push(1); return { ok: true }; };
  const me = { dataDir: join(root, 'd'), ram: join(root, 'r'), pid: process.pid, group };
  assert.equal((await ramTick(base, 'a', { ...me, nowMs: ahead })).taken, true);
  let taken = 0;
  for (let m = 1; m <= 30; m++) if ((await ramTick(base, 'a', { ...me, nowMs: real + m * 60000 })).taken) taken++;
  console.log(`  ticks after the step back: ${taken} of 30 minutes took a snapshot set`);
  assert.ok(taken >= 25, `only ${taken} of 30 minute ticks took a snapshot after the clock stepped back (the guardian's RAM database unsaved)`);
});
