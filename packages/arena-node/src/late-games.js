// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A GAME REFUSED ONLY FOR TIME IS ASKED AGAIN (kanban #7586): a slow or busy machine missed a deadline at start and nothing asked
// again before the next restart. Each is asked a set number of times with growing pauses, one at a time; a refusal for anything
// but time ends the asking. The check runs in a thread of its own, so rounds the node runs are not held. A passing game goes into the
// map the node already serves from, as an update does (server.js adoptPackage).
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { hostedPlugins } from './plugins.js';
import { outOfTime } from './out-of-time.js';
import { loadLate, registrationFromPackage, seatTitleAt } from './plugin-package.js';
import { sandboxChecked } from './core-sandbox.js';
import { coreRulesOf } from './plugin-trial.js';
import { verifyEd25519 } from './ed25519.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { gameIdOf } from '../../arena-protocol/src/manifest.js';

export const LATE_PAUSES_MS = Object.freeze([60000, 300000, 900000, 3600000]);
export const LATE_GAP_MS = 5000;

const label = (g) => `${g.name} ${g.id.slice(0, 16)}`;
const heldBack = (g) => Number(/an earlier trial's core thread/.test(String(g.why)));

/**
 * THE PART THAT BLOCKS, for a thread of its own: an installed version's whole check ({ dir, id, parents }) as a start makes it, or
 * the load of handed cores ({ cores }). Answers { ok } or { ok: false, why }.
 */
export async function checkLate(job, { trial } = {}) {
  if (job.cores) {
    try { for (const core of job.cores) sandboxChecked(core); } catch (e) { return { ok: false, why: `it does not load in its sandbox: ${e.message}` }; }
    return { ok: true };
  }
  const parents = new Map(job.parents);
  const got = await loadLate(job.dir, job.id, { verify: verifyEd25519, trial, parentOf: (parent) => parents.get(toHex(parent)) || null });
  return got.registration ? { ok: true } : { ok: false, why: got.why };
}

const checkThread = (job) => new Worker(new URL(import.meta.url), { workerData: { arenaLateGame: job } });
/**
 * checkLate in a thread that ends with it: its waits for the core threads and the compile child hold that thread, not the node's.
 * A thread that ends before it answers (the machine's memory, a crash) is no verdict on the game: { ok: false, again: true }.
 */
export function checkApart(job, { spawn = checkThread } = {}) {
  return new Promise((resolve) => {
    const died = (how) => resolve({ ok: false, again: true, why: `the checking thread ${how}` });
    let worker;
    try { worker = spawn(job); } catch (e) { died(`did not start: ${e.message}`); return; }
    worker.once('message', (m) => { resolve(m); worker.terminate(); });
    worker.once('error', (e) => died(`failed: ${e.message}`));
    worker.once('exit', (code) => died(`ended with ${code} before answering`));
  });
}

if (!isMainThread && workerData && workerData.arenaLateGame) {
  checkLate(workerData.arenaLateGame).then((m) => parentPort.postMessage(m), (e) => parentPort.postMessage({ ok: false, why: e.message }));
}

/**
 * The start's late refusals, each { id, name, why, ask }: `installed` as loadInstalled refused them, and what hostedPlugins left out
 * of `hosted`. ask() answers { ok } or { ok: false, why }, or throws the refusal.
 */
export function lateGames({ hosted, installed = [], verify, check = checkApart, onHosted = () => {} }) {
  // on the node's thread: file hashes, signatures and the map. `check` has loaded the cores, so none is loaded here
  const host = (registration) => {
    const id = toHex(gameIdOf(registration.manifest));
    if (hosted.has(id)) return { ok: true };   // taken meanwhile: an update or the owner
    const game = hostedPlugins([registration], { verify, donors: [...hosted.values()], log: () => {}, load: () => {} }).get(id);
    hosted.set(id, game);
    onHosted(game);
    return { ok: true };
  };
  const fromDisk = ({ id, dir, name, why }) => {
    const removed = () => (existsSync(join(dir, 'package.json')) ? null : { ok: false, why: 'removed from this seat meanwhile' });
    return { id, name, why, ask: async () => {
      if (hosted.has(id)) return { ok: true };
      if (removed()) return removed();
      const got = await check({ dir, id, parents: [...hosted].map(([k, g]) => [k, g.manifest]) });
      if (!got.ok) return got;
      if (removed()) return removed();
      const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
      const { unloaded, ...registration } = await registrationFromPackage(dir, pkg, { title: seatTitleAt(dir), load: false });
      return host(registration);
    } };
  };
  const fromStart = ({ p, why }) => {
    const id = toHex(gameIdOf(p.manifest));
    return { id, name: p.name, why, ask: async () => {
      if (hosted.has(id)) return { ok: true };
      const got = await check({ cores: [...p.cores.values()].map((c) => ({ name: c.name, hash: c.hash, sourceHash: c.sourceHash, url: String(c.url),
        ...(c.root ? { root: String(c.root) } : {}), ...coreRulesOf(p.manifest) })) });
      return got.ok ? host(p) : got;
    } };
  };
  return [...installed.map(fromDisk), ...(hosted.late || []).map(fromStart)];
}

/** `wait(ms)` answers false once the node is closing. */
export async function askAgain(games, { wait, log = (l) => console.log(l), pauses = LATE_PAUSES_MS, gapMs = LATE_GAP_MS }) {
  let off = games;
  for (let n = 0; n < pauses.length && off.length; n++) {
    log(`[games] off for time only: ${off.map((g) => `${label(g)} (${String(g.why).slice(0, 120)})`).join('; ')} - asked again in ${pauses[n] / 1000} s, ask ${n + 1} of ${pauses.length}`);
    if (!(await wait(pauses[n]))) return;
    // one another's thread held back goes before the one holding it (#2711): its trial has not run yet
    const order = [...off].sort((a, b) => heldBack(b) - heldBack(a));
    const still = [];
    for (const g of order) {
      if (g !== order[0] && !(await wait(gapMs))) return;
      let got;
      try { got = await g.ask(); } catch (e) { got = { ok: false, why: e.message }; }
      if (got.ok) log(`[games] ${label(g)}: hosted now`);
      else if (got.again || outOfTime(got.why)) still.push({ ...g, why: got.why });
      else log(`[games] ${label(g)}: refused, not asked again: ${got.why}`);
    }
    off = still;
  }
  log(off.length ? `[games] all asked ${pauses.length} times, off until the next start: ${off.map(label).join(', ')}` : '[games] all asked: none is waiting');
}
