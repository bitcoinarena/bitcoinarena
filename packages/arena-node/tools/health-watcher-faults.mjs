// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE HEALTH WATCHER'S LASTING SEAT FAULTS (kanban #7620). A timer's pass that throws no longer ends the seat (src/timer-pass.js): it says one
// "[timer] <place>: <fault> - goes on with its next pass" line an hour and goes on. So a store that fails for good raised no alert any more: the
// seat stays up and does part of its work never. Every HW_FAULTS_EVERY_MIN (10) the new part of each seat's log is read for those lines:
//   seat-fault:<seat>:<place>   the same fault said again at least 50 min after it was first said, never more than 130 min apart: it lasts
// A fault said once, or twice within minutes (a seat started anew says it again), stays in the log line only. It ends when it was not said for 130 min.
// Read only. A log is read from where the last pass stopped; one that was never read, from its end.
//
//   HW_SEAT_LOGS='<seat>,<path>[,<ssh target>];...'   empty (the default) turns the check off

const MIN = 60000, SAID_LAST_MS = 50 * MIN, GONE_MS = 130 * MIN;

export function faultsConfig(env = process.env) {
  return {
    logs: String(env.HW_SEAT_LOGS || '').split(';').map((x) => x.trim()).filter(Boolean)
      .map((x) => { const [label, path, host = '-'] = x.split(',').map((y) => y.trim()); return { label, path, host }; }).filter((l) => l.label && /^[\w./-]+$/.test(l.path || '')),
    everyMs: Number(env.HW_FAULTS_EVERY_MIN || 10) * MIN,
  };
}

export const faultsDue = (c, prev, nowMs) => (c.logs.length && !(prev && nowMs - prev.atMs < c.everyMs - 5000) ? c.logs : []);

/** One host's logs in one call: per log "LOG <index> <size>", then its new [timer] lines. A log shorter than last time began anew: read from its start. */
export const faultsScript = (logs) => `export LC_ALL=C
${logs.map((l, i) => `s=$(wc -c < '${l.path}' 2>/dev/null | tr -d ' ') && [ -n "$s" ] && { echo "LOG ${i} $s"; f=${Number.isInteger(l.from) ? l.from : '$s'}; [ "$f" -le "$s" ] || f=0; tail -c +$((f + 1)) '${l.path}' | head -c $((s - f)) | grep -a '^\\[timer\\] ' | cut -c1-600 | tail -n 200; }`).join('\n')}
echo END
`;

/** -> [{ label, size, lines } | { label, error }], in the order asked. */
export function parseFaults(text, logs) {
  const all = String(text).split('\n');
  if (!all.includes('END')) throw new Error('answer cut off');
  const out = logs.map((l) => ({ label: l.label, error: 'its log cannot be read' }));
  let at = null;
  for (const l of all) {
    const m = /^LOG (\d+) (\d+)$/.exec(l);
    if (m && out[m[1]]) { at = out[m[1]] = { label: logs[m[1]].label, size: Number(m[2]), lines: [] }; continue; }
    if (at && l.startsWith('[timer] ')) at.lines.push(l);
  }
  return out;
}

/** `run(cmd, args, options)` as the watcher has it; `prev` is state.seatFaults. A host that does not answer: its logs are UNKNOWN, read on later. */
export async function readFaults(run, logs, prev) {
  const sizes = (prev && prev.sizes) || {}, out = [];
  for (const host of new Set(logs.map((l) => l.host))) {
    const mine = logs.filter((l) => l.host === host).map((l) => ({ ...l, from: sizes[l.label] }));
    try {
      const script = faultsScript(mine);
      const text = host === '-' ? await run('bash', ['-c', script], { timeout: 30000 })
        : await run('ssh', ['-n', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', host, script], { timeout: 45000 });
      out.push(...parseFaults(text, mine));
    } catch (e) { out.push(...mine.map((l) => ({ label: l.label, error: String(e.message).split('\n')[0].slice(0, 120) }))); }
  }
  return out;
}

/** "[timer] <place>[ <round>]: <fault> - goes on ..." -> { place, fault }: the same whatever round, time or count it names. */
export function faultIn(line) {
  const m = /^\[timer\] ([^:]+): (.*?)(?: - goes on with its next pass)?$/.exec(line);
  return m && { place: m[1].replace(/ [0-9a-f]{8,16}$/, ''), fault: m[2].replace(/\b[0-9a-f]*\d[0-9a-f]*\b/gi, '#').slice(0, 200), said: m[2].slice(0, 200) };
}

export function assessFaults(readings, c, problems, st, nowMs) {
  if (!c.logs.length) { delete st.seatFaults; return; }
  const s = st.seatFaults = { atMs: 0, sizes: {}, seen: {}, ...st.seatFaults };
  if (readings) s.atMs = nowMs;
  for (const r of readings || []) {
    if (r.error) continue;   // unread: what is known of it stays as it is
    s.sizes[r.label] = r.size;
    for (const f of r.lines.map(faultIn).filter(Boolean)) {
      const key = `${r.label}:${f.place}`, was = s.seen[key];
      s.seen[key] = { label: r.label, place: f.place, said: f.said, fault: f.fault, firstMs: was && was.fault === f.fault ? was.firstMs : nowMs, lastMs: nowMs };
    }
    for (const [k, x] of Object.entries(s.seen)) if (x.label === r.label && nowMs - x.lastMs > GONE_MS) delete s.seen[k];
  }
  for (const [key, x] of Object.entries(s.seen)) {
    if (x.lastMs - x.firstMs < SAID_LAST_MS) continue;
    problems.push({ key: `seat-fault:${key}`, ticket: '7620', title: `${x.label}: "${x.place}" fails at every pass since ${new Date(x.firstMs).toISOString().slice(11, 16)} UTC, the seat goes on without it`,
      lines: [x.said], alert: true, tried: ['nothing (read-only)'], needs: 'the seat\'s store and log checked, then a restart, see #7620' });
  }
}

/** The plain log line of a pass that read the logs. */
export const faultsLine = (readings) => (readings && readings.length ? readings.filter((r) => r.error || r.lines.length)
  .map((r) => (r.error ? `${r.label} UNKNOWN (${r.error})` : `${r.label} ${r.lines.length} timer fault line(s)`)).join('; ') || `${readings.length} logs, none` : null);
