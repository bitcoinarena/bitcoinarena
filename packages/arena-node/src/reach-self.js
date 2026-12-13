// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE NODE ASKS THE NETWORK WHETHER IT CAN BE REACHED (kanban #3932, the owner 2026-11-28: an outside node in the census, serving, its bond
// 50k, never drawn - its Tailscale Funnel name timed out from outside on IPv4 and IPv6, and nothing told its operator). About every
// SELF_EVERY_MS (jittered, so the network's nodes do not ask at once) the node asks a few other census nodes GET /reach-probe for its own key
// and advertised address (address-check.js outsideCheck - each seat keeps a node's answer PROBE_KEEP_MS and limits askers, reach-probe.js).
// FAILS_TO_WARN checks in a row that a seat could not reach it, and none could: UNREACHABLE - one log line with the fix steps, a warning on
// GET /owner/standing (the owner page's Standing and its red line on the Overview). One check that passes: reachable again, said once.
// A check no seat could answer (seats down, too old to know the address) changes nothing.
//
// Cheap on purpose (the #3912-#3915 traffic work): SELF_SEATS seats per check, one address, one GET /identity of 64 bytes from each.
// What it does NOT do: post serving = false. That is an advertisement update on chain the census and every seat's draw read; whether a node
// that cannot be reached should step out is a spec question on the card, not this node's call.
import { outsideCheck, checkSeats, fixSteps } from './address-check.js';

export const SELF_EVERY_MS = 10 * 60000;
export const SELF_JITTER_MS = 3 * 60000;
export const SELF_FIRST_MS = 4 * 60000;
export const SELF_SEATS = 3;
export const FAILS_TO_WARN = 2;
// kanban #4782: the longest time between two failing checks that still counts as one unbroken failing streak (checks run every
// SELF_EVERY_MS +- SELF_JITTER_MS). Checks no seat answered (own outbound down, the machine asleep, the VM paused) are no failure: a failing
// check after a longer silence starts a new streak, and auto_step_out counts only the time between the streak's first and newest failure
export const STREAK_GAP_MS = 3 * SELF_EVERY_MS;
const SAY_AGAIN_EVERY = 6;   // while unreachable, the log line again every 6th check (about an hour)

/**
 * `endpointOf()` this node's public address now (or null: nothing checked); `entriesOf()` census entries to pick seats from; `ownKey` hex;
 * `mode()` the installer's reach mode when known. Answers { start, stop, runOnce, view }.
 */
export function createReachSelf({ ownKey, endpointOf, entriesOf, mode = () => null, check = outsideCheck, fetchFn = fetch, log = (m) => console.log(m), onCheck = null,
  nowMs = () => Date.now(), random = Math.random, everyMs = SELF_EVERY_MS, jitterMs = SELF_JITTER_MS, firstMs = SELF_FIRST_MS, seats = SELF_SEATS, failsToWarn = FAILS_TO_WARN, gapMs = Math.max(STREAK_GAP_MS, 3 * everyMs) } = {}) {
  let failsInARow = 0, unreachable = false, last = null, timer = null, busy = null, checks = 0;
  // THE STREAKS auto_step_out reads (auto-step-out.js): failing since (no seat reached it at any check since), the seats - with their
  // operators - that failed in that streak; passing since (every check since reached it, none failed)
  let failingSinceMs = null, passingSinceMs = null, failedPeers = new Map();
  let lastFailedMs = null;   // kanban #4782: the newest failing check of the streak
  const view = () => {
    const url = last ? last.url : endpointOf();
    const fix = url ? fixSteps({ url, mode: mode() }) : null;
    return { failingSinceMs, lastFailedMs, gapMs, passingSinceMs, failedPeers: [...failedPeers].map(([seat, operator]) => ({ seat, operator })),
      state: unreachable ? 'unreachable' : last ? (last.ok ? 'reachable' : 'unknown') : 'unknown', failsInARow, checkedAtMs: last ? last.atMs : null, url: url || null,
      last: last ? { ok: last.ok, asked: last.asked, reached: last.reached, failed: last.failed, unknown: last.unknown, why: last.why,
        results: (last.results || []).map((r) => ({ seat: r.seat, reached: r.reached, kind: r.kind || null, status: r.status || null, region: r.region || null })) } : null,
      warning: unreachable ? { kind: 'unreachable', urgent: true, fix,
        says: `the network cannot reach this node at ${url}: ${last && last.why ? last.why : 'no seat reached it'} (${failsInARow} checks in a row). Seats that cannot reach it do not see it up, so it is not drawn. `
          + `Fix (${fix.title}): ${fix.steps.join(' ')}` } : null };
  };
  const once = async () => {
    const url = endpointOf();
    if (!url) return view();
    let entries = []; try { entries = (await entriesOf()) || []; } catch { entries = []; }
    const list = checkSeats({ entries, ownKey, most: seats, seed: Math.floor(random() * 1e9) });
    if (!list.length) return view();
    let c; try { c = await check({ url, node: ownKey, seats: list, fetchFn, need: Math.min(2, list.length) }); } catch (e) { return view(); }
    checks++;
    const now = nowMs();
    const failedOutright = c.failed > 0 && c.reached === 0;
    const opOf = new Map();
    for (const e of entries) { const u = e && e.advert && String(e.advert.endpoint || '').replace(/(?<!\/)\/+$/, ''); if (u) opOf.set(u.toLowerCase(), String(e.advert.operatorId || (typeof e.pubkey === 'string' ? e.pubkey : Buffer.from(e.pubkey || []).toString('hex')))); }
    if (failedOutright) {
      // kanban #4782: a silence longer than gapMs since the streak's newest failure breaks the streak - start again from this check
      if (failingSinceMs === null || lastFailedMs === null || now - lastFailedMs > gapMs) { failingSinceMs = now; failedPeers = new Map(); }
      lastFailedMs = now;
      passingSinceMs = null;
      for (const r of c.results || []) if (r.reached === false) failedPeers.set(r.seat, opOf.get(String(r.seat).toLowerCase()) || r.seat);
    } else if (c.reached > 0) { failingSinceMs = null; lastFailedMs = null; failedPeers = new Map(); if (c.failed === 0) { if (passingSinceMs === null) passingSinceMs = now; } else passingSinceMs = null; }
    const done = (v) => { if (onCheck) { try { onCheck(v); } catch { /* the next check */ } } return v; };
    if (c.reached > 0 && c.failed === 0) {
      if (unreachable) log(`[address] reachable from outside again at ${url}: reached by ${c.reached} of ${c.asked} seats (kanban #3932)`);
      unreachable = false; failsInARow = 0;
    } else if (failedOutright) {
      failsInARow++;
      if (failsInARow >= failsToWarn) {
        const first = !unreachable;
        unreachable = true;
        last = { ...c, atMs: nowMs() };
        if (first || failsInARow % SAY_AGAIN_EVERY === 0) log(`[address] WARNING not reachable from outside: ${view().warning.says}`);
        return done(view());
      }
    }
    last = { ...c, atMs: nowMs() };
    return done(view());
  };
  const runOnce = () => { if (!busy) busy = once().finally(() => { busy = null; }); return busy; };
  const next = (ms) => { timer = setTimeout(() => { runOnce().catch(() => {}).finally(() => { if (timer) next(everyMs + Math.floor((random() * 2 - 1) * jitterMs)); }); }, ms); if (timer.unref) timer.unref(); };
  return {
    start: () => { if (!timer) next(firstMs + Math.floor(random() * jitterMs)); },
    stop: () => { if (timer) clearTimeout(timer); timer = null; },
    runOnce, view,
  };
}
