// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6772: A SEAT LEAVES NO DEAD CHILD BEHIND. A replay worker starts its own core supervisor and core processes; it
// ended without seeing their exits, so each stayed a zombie of the seat for the seat's life (on Linux named bwrap, on macOS
// node). Here: replays in workers - one that answers, one whose core is refused at load - and then this process's children
// are counted with ps.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { replayInWorker } from '../src/replay.js';
import { coreBytesHashHex } from '../src/core-hash.js';

/** This process's children (ps itself left out): the zombies and the live ones. */
function children() {
  const got = spawnSync('ps', ['-A', '-o', 'pid=,ppid=,stat=,comm='], { encoding: 'utf8' });
  assert.equal(got.status, 0, got.stderr);
  const rows = got.stdout.split('\n').map((l) => l.trim().split(/\s+/))
    .filter((r) => Number(r[1]) === process.pid && Number(r[0]) !== got.pid).map((r) => ({ stat: r[2], comm: r.slice(3).join(' ') }));
  return { zombies: rows.filter((r) => r.stat.startsWith('Z')), live: rows.filter((r) => !r.stat.startsWith('Z')) };
}

const coreOf = (file) => ({ url: pathToFileURL(file).href, hash: coreBytesHashHex(readFileSync(file)), name: 'zombie test', config: {}, runTicks: 120 });
const run = (core) => replayInWorker({ ticks: [{ tick: 0, words: [1, 0, 0, 0, 0] }] }, { joinTick: 0 }, { core, seedWord: 1 });

test('#6772: a replay worker leaves no zombie behind, whether its core answers or is refused', async () => {
  const good = await run(coreOf(fileURLToPath(new URL('./cores/counter-core.js', import.meta.url))));
  assert.equal(good.ok, true, good.why);
  const bad = join(mkdtempSync(join(tmpdir(), 'zombie-6772-')), 'core.mjs');
  writeFileSync(bad, "throw new Error('this core does not load');\n");
  const refused = await run(coreOf(bad));
  assert.match(String(refused.why), /this core does not load/);
  // until no child of those workers still runs
  let got = children();
  for (let i = 0; i < 200 && got.live.length; i++) { await sleep(50); got = children(); }
  assert.deepEqual(got.live, [], 'a child of an ended worker still runs');
  assert.deepEqual(got.zombies, [], `${got.zombies.length} zombies left`);
});
