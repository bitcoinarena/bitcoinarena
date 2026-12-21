// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6015: replayInWorker spawned a nested core-supervisor worker per replay whose bwrap child outlived the replay worker;
// when the worker exited, Node destroyed the supervisor's libuv loop and left each exited bwrap process as a zombie.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Worker, MessageChannel } from 'node:worker_threads';
import { replayInWorker } from '../src/replay.js';
import { coreBytesHashHex } from '../src/core-hash.js';

const N = 3;
const HAS_PROC = existsSync('/proc/self/stat');
const HAS_BWRAP = process.platform === 'linux' && ['/usr/bin/bwrap', '/bin/bwrap'].some((p) => existsSync(p));
const SKIP_REASON = !HAS_PROC ? '/proc is missing' : !HAS_BWRAP ? 'bwrap is missing' : null;

const CORE_SRC = `export const CORE = {
  name: 'ztest', RUN_TICKS: 5, INPUT_WORDS: 5,
  start: () => ({ t: 0 }),
  eventsOf: () => ({ count: { liquidations: 0, loads: 0, samples: 0, tapes: 0 }, before() {} }),
  step(st) { st.t++; },
  picture: (st) => ({ x: st.t, z: 0, heading: 0 }),
  stateHash: (st) => '00'.repeat(32),
  result: (st) => ({ outcome: 'DELIVERED', score: st.t, heat: 0 }),
};`;

const DIR = mkdtempSync(join(tmpdir(), 'bwrap-zombies-6015-'));
const CORE_PATH = join(DIR, 'core.mjs');
writeFileSync(CORE_PATH, CORE_SRC);
const CORE = { hash: coreBytesHashHex(Buffer.from(CORE_SRC)), url: pathToFileURL(CORE_PATH).href, name: 'ztest', runTicks: 5 };
const TRANSCRIPT = { ticks: [{ tick: 0, words: [0, 0, 0, 0, 0] }], liquidations: [], loads: [], samples: [], tapes: [] };
const ENTRY = { id: 'e0', joinTick: 0 };

function procRows() {
  const rows = [];
  for (const name of readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const stat = readFileSync(`/proc/${name}/stat`, 'utf8');
      const end = stat.lastIndexOf(')');
      const comm = stat.slice(stat.indexOf('(') + 1, end);
      const rest = stat.slice(end + 2).split(' ');
      let cmdline = '';
      try { cmdline = readFileSync(`/proc/${name}/cmdline`, 'utf8').replace(/\0/g, ' '); } catch { /* zombie has no cmdline */ }
      rows.push({ pid: Number(name), comm, state: rest[0], ppid: Number(rest[1]), cmdline });
    } catch { /* exited while scanning */ }
  }
  return rows;
}

function zombiesOf(ppid) {
  return procRows().filter((r) => r.ppid === ppid && r.state === 'Z');
}

function liveSandboxKids(rootPid) {
  const rows = procRows();
  const tree = new Set([rootPid]);
  for (let grew = true; grew;) {
    grew = false;
    for (const r of rows) {
      if (tree.has(r.ppid) && !tree.has(r.pid)) { tree.add(r.pid); grew = true; }
    }
  }
  return rows.filter((r) => r.pid !== rootPid && tree.has(r.pid) && r.state !== 'Z' && /(?:^|\s|\/)bwrap(?:\s|$)|core-runner\.js/.test(r.cmdline));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('#6015: replayInWorker leaves no zombie or live sandbox child after N answering runs', async (t) => {
  if (SKIP_REASON) { console.log(`#6015 skipped: ${SKIP_REASON}`); t.skip(SKIP_REASON); return; }
  const before = zombiesOf(process.pid);
  for (let i = 0; i < N; i++) {
    const r = await replayInWorker(TRANSCRIPT, { ...ENTRY, id: `ok-${i}` }, { core: CORE, seedWord: 1 });
    assert.equal(r.ok, true, r.why);
  }
  // Allow shutdown (and any un-reaped --die-with-parent child) to finish exiting.
  await sleep(500);
  const after = zombiesOf(process.pid).filter((z) => !before.some((b) => b.pid === z.pid));
  const live = liveSandboxKids(process.pid);
  assert.equal(after.length, 0, `expected 0 zombie children after ${N} answering replays, got ${after.length}: ${JSON.stringify(after)}`);
  assert.equal(live.length, 0, `expected 0 live sandbox children after ${N} answering replays, got ${live.length}: ${JSON.stringify(live.map((x) => ({ pid: x.pid, comm: x.comm })))}`);
});

test('#6015: replayInWorker rejects with the original error and leaves no zombie after N throws post-load', async (t) => {
  if (SKIP_REASON) { console.log(`#6015 skipped: ${SKIP_REASON}`); t.skip(SKIP_REASON); return; }
  const before = zombiesOf(process.pid);
  for (let i = 0; i < N; i++) {
    // Valid core loads first, then ticks[0].tick throws TypeError outside replay()'s try/catch.
    await assert.rejects(
      () => replayInWorker({ ...TRANSCRIPT, ticks: [null] }, { ...ENTRY, id: `fail-${i}` }, { core: CORE, seedWord: 1 }),
      (err) => err instanceof TypeError && /reading 'tick'/.test(err.message),
    );
  }
  await sleep(500);
  const after = zombiesOf(process.pid).filter((z) => !before.some((b) => b.pid === z.pid));
  const live = liveSandboxKids(process.pid);
  assert.equal(after.length, 0, `expected 0 zombie children after ${N} throwing replays, got ${after.length}: ${JSON.stringify(after)}`);
  assert.equal(live.length, 0, `expected 0 live sandbox children after ${N} throwing replays, got ${live.length}: ${JSON.stringify(live.map((x) => ({ pid: x.pid, comm: x.comm })))}`);
});

test('#6015: replayInWorker without a core spawns no sandbox child and leaves no zombie', async (t) => {
  if (SKIP_REASON) { console.log(`#6015 skipped: ${SKIP_REASON}`); t.skip(SKIP_REASON); return; }
  const before = zombiesOf(process.pid);
  const r = await replayInWorker(TRANSCRIPT, ENTRY, { seedWord: 1 });
  assert.equal(r.ok, false);
  await sleep(100);
  const after = zombiesOf(process.pid).filter((z) => !before.some((b) => b.pid === z.pid));
  const live = liveSandboxKids(process.pid);
  assert.equal(after.length, 0);
  assert.equal(live.length, 0);
});

test('#6015: core-supervisor confirms shutdown only after every child exit event', async (t) => {
  if (SKIP_REASON) { console.log(`#6015 skipped: ${SKIP_REASON}`); t.skip(SKIP_REASON); return; }
  const w = new Worker(new URL('../src/core-supervisor.js', import.meta.url), {
    env: {}, workerData: { arenaCoreSupervisor: true, coreProcess: 'auto' }, execArgv: [],
  });
  t.after(() => w.terminate());
  const { port1: r1, port2: r2 } = new MessageChannel();
  const { port1: c1, port2: c2 } = new MessageChannel();
  const ctrl = new Int32Array(new SharedArrayBuffer(8 * 4));
  w.postMessage({ type: 'report', port: r2 }, [r2]);
  w.postMessage({ type: 'spawn', id: 1, group: 'g6015', files: [['core.mjs', CORE_SRC]], entry: 'core.mjs', name: 'ztest', port: c2, ctrl: ctrl.buffer,
    arrayBudget: 1e6, liveCap: 0, answerMax: 1e5, heap: { maxOldGenerationSizeMb: 64, maxYoungGenerationSizeMb: 8 }, triggerMb: 128, v40: false }, [c2]);
  for (let i = 0; i < 100 && liveSandboxKids(process.pid).length === 0; i++) await sleep(10);
  assert.ok(liveSandboxKids(process.pid).length >= 1, 'expected a live sandbox child before shutdown');
  let kidsAtConfirm = null;
  const done = await new Promise((resolve, reject) => {
    w.once('error', reject);
    w.on('message', (m) => {
      if (m && m.type === 'shutdown-done') { kidsAtConfirm = liveSandboxKids(process.pid); resolve(m); }
    });
    w.postMessage({ type: 'shutdown' });
  });
  await w.terminate();
  r1.close(); c1.close();
  assert.equal(done.pending, 0, `shutdown-done confirmed with ${done.pending} child(ren) still waiting for exit`);
  assert.equal(kidsAtConfirm.length, 0, `expected 0 live sandbox children at shutdown-done, got ${kidsAtConfirm.length}`);
  assert.equal(zombiesOf(process.pid).length, 0, 'expected 0 zombie children after supervisor shutdown');
});
