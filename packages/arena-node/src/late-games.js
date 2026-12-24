// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A GAME REFUSED ONLY FOR TIME IS ASKED AGAIN (kanban #7586): a slow or busy machine missed a deadline at start and nothing asked
// again before the next restart. Each is asked a set number of times with growing pauses, one at a time; a refusal for anything
// but time ends the asking. A passing game goes into the map the node already serves from, as an update does (server.js adoptPackage).
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { hostedPlugins, outOfTime } from './plugins.js';
import { loadLate } from './plugin-package.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { gameIdOf } from '../../arena-protocol/src/manifest.js';

export const LATE_PAUSES_MS = Object.freeze([60000, 300000, 900000, 3600000]);
export const LATE_GAP_MS = 5000;

const label = (g) => `${g.name} ${g.id.slice(0, 16)}`;
const heldBack = (g) => Number(/an earlier trial's core thread/.test(String(g.why)));

/**
 * The start's late refusals, each { id, name, why, ask }: `installed` as loadInstalled refused them, and what hostedPlugins left out
 * of `hosted`. ask() answers { ok } or { ok: false, why }, or throws the refusal.
 */
export function lateGames({ hosted, installed = [], verify, trial, onHosted = () => {} }) {
  const host = (registration) => {
    const id = toHex(gameIdOf(registration.manifest));
    const game = hostedPlugins([registration], { verify, donors: [...hosted.values()], log: () => {} }).get(id);
    hosted.set(id, game);
    onHosted(game);
    return { ok: true };
  };
  const fromDisk = ({ id, dir, name, why }) => ({ id, name, why, ask: async () => {
    if (hosted.has(id)) return { ok: true };   // taken meanwhile: an update or the owner
    if (!existsSync(join(dir, 'package.json'))) return { ok: false, why: 'removed from this seat meanwhile' };
    const got = await loadLate(dir, id, { verify, trial, parentOf: (parent) => hosted.get(toHex(parent))?.manifest || null });
    if (!got.registration) return { ok: false, why: got.why };
    // loadLate waits: asked once more, with no await between this and hosted.set
    return hosted.has(id) ? { ok: true } : host(got.registration);
  } });
  const fromStart = ({ p, why }) => {
    const id = toHex(gameIdOf(p.manifest));
    return { id, name: p.name, why, ask: async () => (hosted.has(id) ? { ok: true } : host(p)) };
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
      else if (outOfTime(got.why)) still.push({ ...g, why: got.why });
      else log(`[games] ${label(g)}: refused, not asked again: ${got.why}`);
    }
    off = still;
  }
  log(off.length ? `[games] all asked ${pauses.length} times, off until the next start: ${off.map(label).join(', ')}` : '[games] all asked: none is waiting');
}
