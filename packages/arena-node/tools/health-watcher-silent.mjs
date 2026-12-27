// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A SEAT THAT IS SILENT FOR A MINUTE (kanban #6104). A seat can run and answer nobody: its event loop held for 64 to 191 s on the live seats of
// 2026-12-20 to 12-22, and no alert came - the watcher's pass asks every 3 min, and its seat-down alert needs 10 min. So between the passes
// each seat is asked for GET /identity every HW_SILENT_EVERY_S (15; 0 turns it off), and one that gave no answer for HW_SILENT_S (60) is said once:
// one message for all that are silent, each seat at most once in HW_REPEAT_MIN, none inside an announced window or a roll. When it answers
// again, how long it was silent goes to the log. Nothing is restarted here.
import { openWindows, coverNames } from './health-watcher-planned.mjs';

export const silentConfig = (env = process.env) => {
  const n = (k, d) => (env[k] != null && env[k] !== '' ? Number(env[k]) : d);
  return { everyMs: n('HW_SILENT_EVERY_S', 15) * 1000, silentMs: n('HW_SILENT_S', 60) * 1000, askMs: n('HW_SILENT_ASK_S', 10) * 1000 };
};

/**
 * One round of asking. `state` { base: { okMs, saidMs, over } } is changed in place; a seat is silent from its last answer on (from the first ask, if
 * it never gave one). Answers { silent: [{ base, ms, why }] to be said now, back: [{ base, ms }] } - `back` only for a silence that lasted `silentMs`.
 */
export function silentStep(state, reads, nowMs, { silentMs, repeatMs }) {
  const silent = [], back = [];
  for (const { base, ok, why } of reads) {
    const s = state[base] || (state[base] = { okMs: nowMs, saidMs: null, over: false });
    const ms = nowMs - s.okMs;
    if (ok) { if (s.over) back.push({ base, ms }); s.okMs = nowMs; s.over = false; continue; }
    if (ms < silentMs) continue;
    s.over = true;
    if (s.saidMs === null || nowMs - s.saidMs >= repeatMs) silent.push({ base, ms, why: why || 'no answer' });
  }
  return { silent, back };
}

const nameOf = (base, cfg) => coverNames(`seat-down:${base}`, cfg)[1] || String(base).replace(/^https?:\/\//, '');

/** Ask every seat once and say what is to be said. `io` is the watcher's: identity, post, planned, rolls, now. Never throws. */
export async function silentRound(io, cfg, silentCfg, state, say = () => {}) {
  try {
    const seats = [...cfg.testHost, ...cfg.mac];
    const reads = await Promise.all(seats.map(async (base) => ({ base, ...(await io.identity(base, silentCfg.askMs).catch((e) => ({ ok: false, why: e.message }))) })));
    const nowMs = io.now();
    const { silent, back } = silentStep(state, reads, nowMs, { silentMs: silentCfg.silentMs, repeatMs: cfg.repeatMs });
    for (const b of back) say(JSON.stringify({ hw: 'seat answers again', seat: nameOf(b.base, cfg), silentS: Math.round(b.ms / 1000), at: new Date(nowMs).toISOString() }));
    if (!silent.length) return { said: null, silent, back };
    // what we take down ourselves is no alert: an announced window that names the seat, or a roll running now
    const rolls = io.rolls ? await io.rolls().catch(() => []) : [];
    const windows = openWindows(io.planned ? await io.planned().catch(() => []) : [], nowMs, { graceMs: cfg.plannedGraceMs }).map((w) => String(w.what).trim().toLowerCase());
    const due = rolls && rolls.length ? [] : silent.filter((s) => !coverNames(`seat-down:${s.base}`, cfg).some((n) => windows.includes(n)));
    if (!due.length) return { said: null, silent, back };
    const text = `[health-watcher] #6104 ${cfg.chat.mention} ${due.map((s) => `${nameOf(s.base, cfg)} silent for ${Math.round(s.ms / 1000)} s`).join(', ')}: GET /identity gave no answer (${due[0].why}). `
      + 'Needed: the seat\'s [lag] lines - what held its loop.';
    if (!cfg.dry) await io.post(text);
    for (const s of due) state[s.base].saidMs = nowMs;
    say(JSON.stringify({ hw: 'seat silent', seats: due.map((s) => nameOf(s.base, cfg)), silentS: due.map((s) => Math.round(s.ms / 1000)), dry: !!cfg.dry, at: new Date(nowMs).toISOString() }));
    return { said: text, silent, back };
  } catch (e) { say(JSON.stringify({ hw: 'silent check failed', why: e.message })); return { said: null, silent: [], back: [] }; }
}

/** The rounds beside the passes, one at a time. */
export function watchSilent(io, cfg, silentCfg, say) {
  if (!(silentCfg.everyMs > 0)) return { stop() {} };
  const state = {}; let busy = false;
  const t = setInterval(async () => { if (busy) return; busy = true; try { await silentRound(io, cfg, silentCfg, state, say); } finally { busy = false; } }, silentCfg.everyMs);
  return { stop: () => clearInterval(t) };
}
