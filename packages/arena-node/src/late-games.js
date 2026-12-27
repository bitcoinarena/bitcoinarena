// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A GAME REFUSED ONLY FOR TIME IS ASKED AGAIN (kanban #7586): a slow or busy machine missed a deadline at start and nothing asked
// again before the next restart. Each is asked with growing pauses, then once an hour, one at a time; a refusal for anything
// but time ends the asking. The check runs in a thread of its own, so rounds the node runs are not held. A passing game goes into the
// map the node already serves from, as an update does (server.js adoptPackage).
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { hostOneMore } from './plugins.js';
import { loadLate, registrationFromPackage, seatTitleAt } from './plugin-package.js';
import { sandboxChecked, endCoreProcesses } from './core-sandbox.js';
import { coreRulesOf } from './plugin-trial.js';
import { verifyEd25519 } from './ed25519.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { gameIdOf } from '../../arena-protocol/src/manifest.js';

export const LATE_PAUSES_MS = Object.freeze([60000, 300000, 900000, 3600000]);
export const LATE_GAP_MS = 5000;

const label = (g) => `${g.name} ${g.id.slice(0, 16)}`;
const heldBack = (g) => Number(g.lingering === true);

/**
 * THE PART THAT BLOCKS, for a thread of its own: an installed version's whole check ({ dir, id, parents }) as a start makes it, or
 * the load of handed cores ({ cores }). Answers { ok } or { ok: false, why }.
 */
export async function checkLate(job, { trial } = {}) {
  if (job.cores) {
    try { for (const core of job.cores) sandboxChecked(core); } catch (e) { return { ok: false, why: `it does not load in its sandbox: ${e.message}`, outOfTime: e.outOfTime === true }; }
    return { ok: true };
  }
  const parents = new Map(job.parents);
  const got = await loadLate(job.dir, job.id, { verify: verifyEd25519, trial, parentOf: (parent) => parents.get(toHex(parent)) || null });
  return got.registration ? { ok: true } : { ok: false, why: got.why, outOfTime: got.outOfTime, lingering: got.lingering };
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
  // its core processes end before it does: left to die with the thread, each stays a dead process of the node's (kanban #6772)
  const answer = (m) => { endCoreProcesses(); parentPort.postMessage(m); };
  checkLate(workerData.arenaLateGame).then(answer, (e) => answer({ ok: false, why: e.message }));
}

/**
 * THE VERSIONS THE AUTOMATIC UPDATE'S CHECK REFUSED, by game id: one refused for what it is waits `keepMs`; one refused only for time
 * (`outOfTime`, kanban #7586) is asked again after each of LATE_PAUSES_MS, then after `keepMs`
 * too: this check holds the node's own thread (#7587). At most `max` are kept.
 */
export function updateRefusals({ keepMs, max, now = Date.now }) {
  const kept = new Map();   // game id -> { until, late: its refusals for time in a row }
  return {
    waits: (id) => { const r = kept.get(id); return r !== undefined && now() < r.until; },
    refused(id, { outOfTime = false } = {}) {
      const late = outOfTime ? (kept.get(id)?.late || 0) + 1 : 0;
      kept.delete(id);
      if (kept.size >= max) kept.delete(kept.keys().next().value);
      kept.set(id, { until: now() + (LATE_PAUSES_MS[late - 1] ?? keepMs), late });
    },
  };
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
    onHosted(hostOneMore(hosted, registration, { verify, log: () => {}, load: () => {} }));
    return { ok: true };
  };
  const fromDisk = ({ id, dir, name, why, lingering }) => {
    const removed = () => (existsSync(join(dir, 'package.json')) ? null : { ok: false, why: 'removed from this seat meanwhile' });
    return { id, name, why, lingering, ask: async () => {
      if (hosted.has(id)) return { ok: true };
      if (removed()) return removed();
      const got = await check({ dir, id, parents: [...hosted].map(([k, g]) => [k, g.manifest]) });
      if (!got.ok) return got;
      if (removed()) return removed();
      const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
      const { unloaded, ...registration } = await registrationFromPackage(dir, pkg, { title: seatTitleAt(dir), load: false });
      return removed() || host(registration);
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

/**
 * Asked after each of `pauses`, then after the last one again for as long as the reason is time. `wait(ms)` answers false once the
 * node is closing. `advertised()` answers the ids the node's advertisement says it hosts: a line names those it does not. `ended(id)` hears
 * each game that is not asked again, `roundDone()` the end of each round of asks.
 */
export async function askAgain(games, { wait, log = (l) => console.log(l), pauses = LATE_PAUSES_MS, gapMs = LATE_GAP_MS, advertised = () => new Set(), ended = () => {}, roundDone = () => {} }) {
  const missing = (list) => {
    const ids = advertised(), named = list.filter((g) => ids.has(g.id));
    return named.length ? `; this node's advertisement names ${named.map(label).join(', ')}, which it does not host` : '';
  };
  let off = games;
  for (let n = 0; off.length; n++) {
    const pause = pauses[Math.min(n, pauses.length - 1)];
    log(`[games] off for time only: ${off.map((g) => `${label(g)} (${String(g.why).slice(0, 120)})`).join('; ')} - asked again in ${pause / 1000} s, `
      + `${n < pauses.length ? `ask ${n + 1} of ${pauses.length}` : `and every ${pause / 1000} s until it is for something else`}${missing(off)}`);
    if (!(await wait(pause))) return;
    // one another's thread held back goes before the one holding it (#2711): its trial has not run yet
    const order = [...off].sort((a, b) => heldBack(b) - heldBack(a));
    const still = [];
    for (const g of order) {
      if (g !== order[0] && !(await wait(gapMs))) return;
      let got;
      try { got = await g.ask(); } catch (e) { got = { ok: false, why: e.message, outOfTime: e.outOfTime === true }; }
      if (got.ok) log(`[games] ${label(g)}: hosted now`);
      else if (got.again || got.outOfTime) still.push({ ...g, why: got.why, lingering: got.lingering });
      else log(`[games] ${label(g)}: refused, not asked again: ${got.why}${missing([g])}`);
    }
    const waiting = new Set(still.map((g) => g.id));
    for (const g of off) if (!waiting.has(g.id)) ended(g.id);
    off = still;
    roundDone();
  }
  log('[games] all asked: none is waiting');
}
