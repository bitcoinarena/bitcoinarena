#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A TEST RUN KEEPS ITS TEMP FILES TO ITSELF (kanban #3071): about 250 arena-node test files make a folder with mkdtemp(tmpdir()) and leave it
// behind, a relay store of 200-500 MB among them, so a few full runs filled a 15 GB /tmp and the run after them broke on "disk quota
// exceeded". This runs node with the given arguments and TMPDIR set to a fresh folder of its own, and removes that folder when node ends -
// passed, failed or stopped - so every test's os.tmpdir() lands in it without each file cleaning up after itself.
//
//
// THE APPS ARE PLACED FIRST (kanban #3919): this tree tracks no app (kanban #575); a test that imports packages/nextblock, rock-paper-scissors,
// btc-updown or hello-world reads the copy tools/fetch-apps.mjs places at the pin of apps.lock.json. A tree that skipped that step (a fresh
// clone, an rsynced copy) ran 1214 of 7166 tests red on "Cannot find module packages/nextblock/...". So before node starts, every app whose
// folder is missing or carries another pin's .arena-app.json is placed by fetch-apps with a deadline; an optional app this machine never
// cloned is skipped, as fetch-apps does (kanban #5180); an app already at its pin costs one small file read. ARENA_TEST_APPS=0 skips the step.
//
//     node ../../tools/test-tmp.mjs --test --test-timeout=120000 test/*.test.js        (every package's `npm test`)
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { spawn, execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
// kanban #5180: a fresh fetch of the apps takes ~15s; cap it at 60s so a stalled remote never hangs a test run
const rawTimeout = Number(process.env.ARENA_TEST_APPS_TIMEOUT_MS);
const FETCH_TIMEOUT_MS = Number.isFinite(rawTimeout) && rawTimeout > 0 ? rawTimeout : 60_000;
/** The apps of apps.lock.json not placed at their pin in this tree; an optional app with no checkout in .apps/ (not readable here) is left out. */
export function appsNotPlaced(root = ROOT) {
  const lock = JSON.parse(readFileSync(join(root, 'apps.lock.json'), 'utf8'));
  return Object.entries(lock.apps).filter(([name, app]) => {
    if (app.optional && !existsSync(join(root, '.apps', name, '.git'))) return false;
    try { return JSON.parse(readFileSync(join(root, app.copy, '.arena-app.json'), 'utf8')).commit !== app.commit; } catch { return true; }
  }).map(([name]) => name);
}
if (process.env.ARENA_TEST_APPS !== '0' && existsSync(join(ROOT, 'apps.lock.json'))) {
  const missing = appsNotPlaced();
  if (missing.length) {
    try {
      execFileSync(process.execPath, [join(ROOT, 'tools/fetch-apps.mjs'), ...missing], { stdio: ['ignore', 2, 2], timeout: FETCH_TIMEOUT_MS });
    } catch (e) {
      if (e?.code === 'ETIMEDOUT') {
        console.error(`test-tmp: timed out after ${FETCH_TIMEOUT_MS}ms fetching ${missing.join(', ')}; run tools/setup-worktree.sh or set ARENA_TEST_APPS=0`);
        process.exit(1);
      }
      throw e;
    }
  }
}

const dir = mkdtempSync(join(tmpdir(), 'arena-test-'));
const tidy = () => rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
// kanban #3919: and a node home of its own - on a machine that runs a real node (~/.arena-node/arena.conf with instance=4) every test read
// that node's instance and port offset, and 44 installer tests saw 'arena-node--4.service' where they expect 'arena-node.service'
const home = join(dir, 'arena-home');
const child = spawn(process.execPath, process.argv.slice(2), { stdio: 'inherit', env: { ...process.env, TMPDIR: dir, TMP: dir, TEMP: dir, ARENA_HOME: process.env.ARENA_HOME || home } });
// Ctrl-C reaches the child through the terminal; a signal sent to this process alone is passed on, and the folder goes once node ends
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => child.kill(sig));
child.on('error', (e) => { tidy(); console.error(e.message); process.exit(1); });
child.on('exit', (code, signal) => { tidy(); process.exit(code ?? (signal ? 1 : 0)); });
