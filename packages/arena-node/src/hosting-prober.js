// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THIS NODE AS A PROBER (multiplayer_p2p.md §25B.6, protocol 41, kanban #3982): every pass (once a minute) it reads the census at the day's anchor,
// finds the nodes whose nine drawn probers it is one of (hosting-standing.js drawHostingProbers), and at its time in its slot of the day
// (hostingProbeTime) runs the hosting test against each (hosting-test.js) - one at a time, never two probes on its own line - signs a
// HOSTING_ATTEST { node, day, prober, passed, at } and hands it to the node and to the seats (POST /hosting/attest). A probe door that is busy
// (429/503) is asked again inside the slot; a node it could not test before its slot ends gets no attest from it that day (neither pass nor fail).
// A node that knows no game the subject hosts, or no address of it, gives no attest either: it cannot run the test, which is not the subject's fault.
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { drawHostingProbers, hostingProbeTime, hostingSubjectsOf, signHostingAttest, hostingDayOf, HOSTING_DAY_MS } from '../../arena-protocol/src/hosting-standing.js';
import { runHostingTest } from './hosting-test.js';

export const PROBER_TICK_MS = 60000;
/** The most tests one pass runs (the rest wait for the next pass, still in their slots). */
export const TESTS_PER_PASS = 3;

/**
 * `selfKey` hex, `sign(digest)` its key; `networkIdHex()`; `anchorCensus(day)` -> { ok, anchor, subjects, probers } (hosting-book's);
 * `addressOf(nodeHex, entry)` the subject's public address or null; `gameOf(entry)` -> { id, clients } a game the subject hosts whose manifest
 * this node holds, or null; `deliver(bytes, subjectBase)` hands the attest on; `run` the test (runHostingTest's arguments less the subject's).
 */
export function createHostingProber({ selfKey, sign, verify, networkIdHex, anchorCensus, addressOf, gameOf, deliver, keep = null, nowMs = () => Date.now(),
  dayMs = HOSTING_DAY_MS, allowHttp = false, n = undefined, run = runHostingTest, say = () => {} }) {
  const me = String(selfKey).toLowerCase();
  const done = new Map();   // `${day}:${subject}` -> { passed, why, atMs } | { busy: true, untilMs }
  let busy = false;
  const last = { day: null, mine: [], ran: [], why: null };

  async function tick() {
    if (busy) return last;
    busy = true;
    try {
      const day = hostingDayOf(nowMs(), dayMs);
      const ac = await anchorCensus(day);
      if (!ac || !ac.ok) { last.why = (ac && ac.why) || 'no anchor census'; return last; }
      const nid = fromHex(networkIdHex());
      // a prober is drawn from the filtered census: a node without standing tests nobody
      if (!(ac.probers || []).some((e) => toHex(e.pubkey) === me)) { last.day = day; last.mine = []; last.why = 'not a prober today (no standing, or not in the census at the day\'s anchor)'; return last; }
      const byKey = new Map((ac.subjects || []).map((e) => [toHex(e.pubkey), e]));
      const mine = [];
      for (const s of hostingSubjectsOf(ac.subjects)) {
        if (s === me) continue;
        const probers = drawHostingProbers({ networkId: nid, day, subject: s, entries: ac.probers });
        const rank = probers.indexOf(me);
        if (rank < 0) continue;
        mine.push({ subject: s, rank, ...hostingProbeTime({ networkId: nid, day, subject: s, prober: me, rank, dayMs }) });
      }
      last.day = day; last.mine = mine.map((m) => ({ subject: m.subject, rank: m.rank, atMs: m.atMs, slotToMs: m.slotToMs, result: done.get(`${day}:${m.subject}`) || null })); last.why = null;
      let ran = 0;
      for (const m of mine.sort((a, b) => a.atMs - b.atMs)) {
        if (ran >= TESTS_PER_PASS) break;
        const k = `${day}:${m.subject}`, had = done.get(k);
        const now = nowMs();
        if (now < m.atMs || now >= m.slotToMs) continue;
        if (had && !had.busy) continue;
        if (had && had.busy && now < had.untilMs) continue;
        const entry = byKey.get(m.subject);
        const base = addressOf(m.subject, entry);
        const game = gameOf(entry);
        if (!base || !game) { done.set(k, { skipped: true, why: !base ? 'no address of it is known here' : 'no game it hosts is known here', atMs: now }); continue; }
        ran++;
        let r;
        try { r = await run({ base, subject: m.subject, prober: me, sign, verify, game, allowHttp, nowMs, ...(n ? { n } : {}) }); }
        catch (e) { r = { passed: false, step: 0, why: e.message }; }
        if (r.busy) { done.set(k, { busy: true, untilMs: nowMs() + 1000 * Math.max(5, Math.min(120, Number(r.retryAfterS) || 30)), why: r.why }); continue; }
        const at = nowMs();
        const bytes = signHostingAttest({ node: m.subject, day, prober: me, passed: !!r.passed, at }, sign);
        if (keep) { try { keep(bytes); } catch { /* the seats hold it */ } }
        done.set(k, { passed: !!r.passed, step: r.step, why: r.why, atMs: at, mbps: r.mbps ? Number(r.mbps.toFixed(1)) : null });
        say({ hosting: 'tested', node: m.subject.slice(0, 16), day, rank: m.rank, passed: !!r.passed, ...(r.passed ? { mbps: r.mbps ? r.mbps.toFixed(1) : null } : { step: r.step, why: r.why }) });
        try { await deliver(bytes, base); } catch { /* a seat that missed it gets it from the bundle */ }
      }
      for (const key of done.keys()) if (Number(key.split(':')[0]) < day - 1) done.delete(key);
      last.ran = [...done.entries()].filter(([key]) => key.startsWith(`${day}:`)).map(([key, v]) => ({ node: key.split(':')[1], ...v }));
      return last;
    } finally { busy = false; }
  }

  return { tick, state: () => last };
}
