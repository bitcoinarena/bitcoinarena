// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE ADVERTISEMENT IS KEPT CURRENT BY THE NODE ITSELF (kanban #3965, the owner 2026-11-28: "Auch das sollen wir loesen damit das nicht passieren
// kann"). Up to 2026.1.9.30 the games refresh (auto-update.js refreshGamesNow) ran only inside the auto-update service's loop, after an up-to-date
// check: a node with auto_update=0, or whose updater service was not running, never sent the update naming its new games and protocols and
// stayed out of most rounds although funded. The seat process an installer starts (ARENA_HOME) runs this instead: a refresh shortly after
// start (a release change and a hosted-app change both restart the seat), every 30 min, every 5 min while the wallet cannot pay it (kanban
// #3936), at once when the release in state.json changes, and when the owner presses "Refresh now". Each pass also reads the node wallet
// against the fee reserve (change-roles.js advertFunds) and whether the auto-update service runs - what GET /owner/standing warns about.
// The last pass is kept in state.json advertCheck, where `bitcoinarena status` reads it.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isUnpaid } from './change-roles.js';

export const ADVERT_REFRESH_MS = 30 * 60_000;
export const ADVERT_REFRESH_FIRST_MS = 2 * 60_000;
export const ADVERT_UNPAID_RETRY_MS = 5 * 60_000;
export const ADVERT_RELEASE_WATCH_MS = 60_000;

const stateOf = (home) => { try { return JSON.parse(readFileSync(join(home, 'state.json'), 'utf8')); } catch { return {}; } };
const releaseIn = (home) => { try { const s = JSON.parse(readFileSync(join(home, 'state.json'), 'utf8')); return (s.release && s.release.path) || null; } catch { return null; } };

/** Is the auto-update service on and running? { on, installed, running } (running null: not known). */
export async function updaterState({ home, overview = null }) {
  const { nodeOf } = await import('./node-services.js');
  const { autoUpdateOn } = await import('./auto-update.js');
  const n = nodeOf(home);
  if (!autoUpdateOn(n.conf.values || {})) return { on: false, installed: null, running: null };
  const view = overview ? await overview({ home }) : await (await import('./node-services.js')).overview({ home, probes: false });
  const row = (view.services || []).find((s) => s.id === 'updater');
  return { on: true, installed: !!row, running: row ? row.running : false };
}

/**
 * The refresher. `refresh({ home })` refreshGamesNow's answer; `funds({ home, release })` advertFunds' answer; `updater({ home })` updaterState's.
 * Answers { start(), stop(), now(by), view() }: now runs a pass (one at a time) and answers the view after it.
 */
export function advertRefresher({ home, release = null, refresh = null, funds = null, updater = updaterState, log = () => {}, now = Date.now,
  everyMs = ADVERT_REFRESH_MS, firstMs = ADVERT_REFRESH_FIRST_MS, unpaidRetryMs = ADVERT_UNPAID_RETRY_MS, watchMs = ADVERT_RELEASE_WATCH_MS,
  setTimer = setTimeout, clearTimer = clearTimeout, save = null }) {
  const go = refresh || (async (o) => (await import('./auto-update.js')).refreshGamesNow(o));
  const money = funds || (async (o) => (await import('./change-roles.js')).advertFunds(o));
  const keep = save || (async (v) => { if (existsSync(join(home, 'state.json'))) (await import('./state.js')).nodeState(home).save({ advertCheck: v }); });
  let last = null, fundsSeen = null, updaterSeen = null, nextMs = null, timer = null, watch = null, busy = null, said = null, releaseSeen = releaseIn(home), stopped = false;
  let lastSent = (() => { const u = stateOf(home).gamesUpdate; return u && u.txid ? { txid: u.txid, atMs: u.atMs || null } : null; })();
  const view = () => ({ running: !stopped && (!!timer || !!busy), busy: !!busy, nextMs, last, lastSent, funds: fundsSeen, updater: updaterSeen });
  const schedule = (ms) => { if (stopped) return; if (timer) clearTimer(timer); nextMs = now() + ms; timer = setTimer(() => { timer = null; pass('timer').catch(() => {}); }, ms); if (timer && timer.unref) timer.unref(); };
  const pass = (by) => {
    if (busy) return busy;
    busy = (async () => {
      const atMs = now();
      let g;
      try { g = await go({ home }); } catch (e) { g = { ok: false, why: e.message }; }
      last = !g ? { atMs, by, ok: false, why: 'no recorded release or installer state: nothing to refresh' }
        : { atMs, by, ok: !!g.ok, unchanged: !!g.unchanged, why: g.ok ? null : String(g.why || 'not sent'), sent: g.update ? g.update.txid : null, plan: g.plan || null, unpaid: !g.ok && isUnpaid(g.why) };
      if (last.sent) lastSent = { txid: last.sent, atMs };
      const rel = release || releaseIn(home);
      try { fundsSeen = await money({ home, release: rel }); } catch (e) { fundsSeen = { ok: false, why: e.message }; }
      try { updaterSeen = await updater({ home }); } catch (e) { updaterSeen = { on: null, running: null, why: e.message }; }
      const line = last.sent ? `the games update was sent (${last.plan ? `${last.plan.before} -> ${last.plan.after} games, ` : ''}${last.sent})`
        : last.ok ? null : `the games were not updated: ${last.why}`;
      if (line && line !== said) log(`[advert] ${line}${by !== 'timer' ? ` (${by})` : ''}`);
      said = line;
      schedule(last.unpaid ? unpaidRetryMs : everyMs);
      try { await keep({ ...last, lastSent, nextMs, funds: fundsSeen, updater: updaterSeen }); } catch { /* the view has it */ }
      return view();
    })().finally(() => { busy = null; });
    return busy;
  };
  return {
    start() {
      stopped = false; schedule(firstMs);
      // A RELEASE CHANGE WHILE THIS SEAT RUNS (an update that did not restart it yet): refreshed at once
      watch = setInterval(() => { const r = releaseIn(home); if (r && r !== releaseSeen) { releaseSeen = r; pass('release change').catch(() => {}); } }, watchMs);
      if (watch.unref) watch.unref();
      return this;
    },
    stop() { stopped = true; if (timer) clearTimer(timer); timer = null; if (watch) clearInterval(watch); watch = null; nextMs = null; },
    now: (by = 'owner') => pass(by),
    view,
  };
}
