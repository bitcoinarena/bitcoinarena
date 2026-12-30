// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE TEST MACHINE'S LINE (kanban #7007): a line is played only after a clean minute of pings, and a run whose line was cut says nothing of the game.
// PLAYTEST_PING_HOST names the host to ping; unset, none of this is done.
import { spawn, execFile } from 'node:child_process';

export const CUT_MS = 5000;   // no reply for this long is a cut
export const NOT_JUDGED = 'NOT JUDGED: line of the test machine';

/** [sent, received] from ping's summary line (macOS and Linux), or null. */
export const counted = (out) => { const m = /(\d+) packets transmitted, (\d+)(?: packets)? received/.exec(String(out)); return m ? [Number(m[1]), Number(m[2])] : null; };
const pingMinute = (host) => new Promise((ok) => { execFile('ping', ['-c', '60', '-i', '1', host], { timeout: 120000 }, (_e, out) => ok(String(out || ''))); });

/** A minute in which at most `lost` of 60 pings went missing, asked again until `maxMs` is over. -> true | false */
export async function waitClean(host, { maxMs = 3600000, lost = 1, ping = pingMinute, log = () => {}, now = Date.now, pauseMs = 5000 } = {}) {
  for (const until = now() + maxMs; ;) {
    const c = counted(await ping(host));
    if (c && c[0] - c[1] <= lost) return true;
    log(`the line: ${c ? `${c[0] - c[1]} of ${c[0]} pings lost` : 'no ping answered'}, waiting for a clean minute`);
    if (now() >= until) return false;
    await new Promise((r) => setTimeout(r, pauseMs));
  }
}

/** The cuts in a run (pure): gaps of CUT_MS or more between replies, the run's start and end counted. */
export function cutsOf(replies, fromMs, toMs, cutMs = CUT_MS) {
  const at = [fromMs, ...replies, toMs], out = [];
  for (let i = 1; i < at.length; i++) if (at[i] - at[i - 1] >= cutMs) out.push({ fromMs: at[i - 1], toMs: at[i] });
  return out;
}

/** One ping a second beside a run; stop() -> the cuts it saw. */
export function watchLine(host) {
  const replies = [], fromMs = Date.now(), c = spawn('ping', ['-i', '1', host], { stdio: ['ignore', 'pipe', 'ignore'] });
  c.stdout.on('data', (d) => { if (/bytes from/.test(String(d))) replies.push(Date.now()); });
  c.on('error', () => { /* no ping here: no reply, said as one long cut */ });
  return { stop: () => { c.kill(); return cutsOf(replies, fromMs, Date.now()); } };
}

const hms = (ms) => new Date(ms).toISOString().slice(11, 19);
/** The judged verdict with the line's word put in (pure): a red of a run whose line was cut is not judged. A wrong payout stays red: that is the seats' data. */
export function lineJudged(v, cuts) {
  if (!cuts.length || v.ok || v.pending || (v.money && v.money.state === 'RED')) return v;
  const c = cuts.reduce((a, b) => (b.toMs - b.fromMs > a.toMs - a.fromMs ? b : a));
  return { ...v, notJudged: true, word: NOT_JUDGED, why: `the line was cut ${hms(c.fromMs)} to ${hms(c.toMs)}Z (${cuts.length} cut${cuts.length > 1 ? 's' : ''}); the run said: ${v.why || v.word}` };
}
