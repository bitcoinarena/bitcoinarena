// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE HEALTH WATCHER'S FEDERATIONS (kanban #6960: two federations completed no consensus session for two hours and nobody was told).
// Each pass reads the end of every guardian's log, one script per host, and asks which guardians run (a fedimintd holds the log open).
//   fed-stalled:<name>    no guardian of it completed a session for 15 minutes
//   fed-guardians:<name>  fewer than 5 of its guardians run
//   fed-unread:<names>    a host that does not answer, or no log readable: UNKNOWN - never "fine", never "stalled"
// Read only: nothing is restarted or repaired here.
//
//   HW_FEDERATIONS='<name>,<host>,<log path>[,<stall min>[,<guardians needed>]];...'
//     host '-' is this machine, else an ssh target; {1..7} in the path is one log per guardian; a path not starting with / is under HOME.
//   HW_FED_TAIL_MB=4   how much of each log is read

const n = (v, d) => (v != null && v !== '' ? Number(v) : d);

export function federationsConfig(env = process.env) {
  const feds = String(env.HW_FEDERATIONS || '').split(';').map((x) => x.trim()).filter(Boolean).map((x) => {
    const [name, host, path, stallMin, minRun] = x.split(',').map((y) => y.trim());
    const m = /\{(\d+)\.\.(\d+)\}/.exec(path || '');
    const nums = m ? Array.from({ length: Number(m[2]) - Number(m[1]) + 1 }, (_, i) => Number(m[1]) + i) : [1];
    const logs = path ? nums.map((g) => ({ n: g, path: m ? path.replace(m[0], String(g)) : path })) : [];
    return { name, host, logs, stallMs: n(stallMin, 15) * 60000, minRun: n(minRun, 5) };
  }).filter((f) => f.name && f.host && f.logs.length);
  return { feds, tailBytes: n(env.HW_FED_TAIL_MB, 4) * 1000000 };
}

// ---------------------------------------------------------------- THE READ
const quote = (s) => `'${String(s).replace(/^~\//, '').replace(/'/g, "'\\''")}'`;
/** One host's script (bash, Linux and macOS): a line "G <fed> <guardian> <runs 1|0|-> <first> <completed> <started> <session>" per log. */
export function fedScript(feds, tailBytes) {
  return [
    'export LC_ALL=C; PATH="$PATH:/usr/sbin:/usr/bin:/bin"; cd "$HOME" || exit 1',
    "esc=$(printf '\\033')",
    'g() {',
    '  r=-; if command -v lsof >/dev/null 2>&1; then if lsof -a -c fedimintd -t -- "$3" >/dev/null 2>&1; then r=1; else r=0; fi; fi',
    `  echo "G $1 $2 $r $(tail -c ${Math.round(tailBytes)} "$3" 2>/dev/null | sed "s/$esc\\[[0-9;]*m//g" | awk '`,
    '    /^20[0-9][0-9]-[0-9][0-9]-[0-9][0-9]T/ { if (f == "") f = $1',
    '      if (/Completed consensus session/) c = $1',
    '      if (/Starting consensus session/) { s = $1; if (match($0, /session_index=[0-9]+/)) i = substr($0, RSTART + 14, RLENGTH - 14) } }',
    '    END { print (f == "" ? "-" : f), (c == "" ? "-" : c), (s == "" ? "-" : s), (i == "" ? "-" : i) }\')"',
    '}',
    ...feds.flatMap((f, i) => f.logs.map((l) => `g ${i} ${l.n} ${quote(l.path)}`)),
    'echo END',
  ].join('\n') + '\n';
}

export function parseFed(text, feds) {
  const lines = String(text).split('\n');
  if (!lines.includes('END')) throw new Error('answer cut off');
  const at = (s) => { const t = Date.parse(s); return Number.isFinite(t) ? t : null; };
  const out = feds.map((f) => ({ name: f.name, guardians: [] }));
  for (const l of lines) {
    const m = /^G (\d+) (\d+) ([01-]) (\S+) (\S+) (\S+) (\S+)$/.exec(l.trim());
    if (!m || !out[Number(m[1])]) continue;
    out[Number(m[1])].guardians.push({ n: Number(m[2]), running: m[3] === '-' ? null : m[3] === '1', firstMs: at(m[4]), completedMs: at(m[5]), startedMs: at(m[6]), session: m[7] === '-' ? null : Number(m[7]) });
  }
  if (out.some((r, i) => r.guardians.length !== feds[i].logs.length)) throw new Error('answer incomplete');
  return out;
}

/** Every federation read with run(cmd, args, { timeout, input }) -> stdout, one call per host; a host that fails answers { name, error }. */
export async function readFederations(run, c) {
  const hosts = [...new Set(c.feds.map((f) => f.host))];
  const got = await Promise.all(hosts.map(async (host) => {
    const feds = c.feds.filter((f) => f.host === host), input = fedScript(feds, c.tailBytes);
    try {
      const text = host === '-' ? await run('bash', ['-s'], { timeout: 60000, input })
        : await run('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', host, 'bash -s'], { timeout: 60000, input });
      return parseFed(text, feds);
    } catch (e) { return feds.map((f) => ({ name: f.name, error: String(e.message || e).slice(0, 200) })); }
  }));
  const all = got.flat();
  return c.feds.map((f) => all.find((r) => r.name === f.name));
}

// ---------------------------------------------------------------- THE JUDGEMENT (pure)
const hm = (ms) => new Date(Number(ms)).toISOString().slice(11, 16);
const mins = (ms) => Math.floor(ms / 60000);
const newest = (xs) => { const v = xs.filter((x) => x != null); return v.length ? Math.max(...v) : null; };

/** One federation's reading. `kept` is what the last pass saw: a long stall pushes the last completed session out of the log's tail. */
export function judgeFederation(fed, reading, kept, nowMs) {
  const gs = reading.guardians;
  const firsts = gs.map((g) => g.firstMs).filter((x) => x != null);
  const readable = firsts.length > 0;
  const completedMs = newest([...gs.map((g) => g.completedMs), kept.completedMs]);
  // none completed anywhere: none since the oldest line read, or since the first look that found none
  const noneSinceMs = completedMs == null ? Math.min(kept.noneSinceMs ?? nowMs, ...firsts) : null;
  const sinceMs = completedMs ?? noneSinceMs;
  const running = gs.some((g) => g.running == null) ? null : gs.filter((g) => g.running).length;
  const open = gs.filter((g) => g.startedMs != null).sort((a, b) => b.startedMs - a.startedMs)[0] || null;
  return { readable, completedMs, noneSinceMs, sinceMs, stalled: readable && nowMs - sinceMs >= fed.stallMs,
    running, total: gs.length, few: running != null && running < fed.minRun, open };
}

/** The problems of one pass. `readings` null: not read this pass. `st` is the watcher's kept state. */
export function assessFederations(readings, c, problems, streak, st, nowMs, confirm) {
  if (!readings || !c.feds.length) return;
  st.fed = st.fed || {};
  // an open alert of something not known this pass is neither repeated nor resolved
  const hold = (key, name) => { if (st.alerts[key]) problems.push({ key, ticket: '6960', title: `federation ${name}: not known this pass`, alert: false }); };
  const unread = (key, title, lines) => {
    const count = streak(key, true);
    problems.push({ key, ticket: '6960', title, lines, tried: ['nothing (read-only)'], needs: 'the guardians\' host checked, see #6960', alert: count >= confirm });
  };
  const deaf = new Map();
  for (const fed of c.feds) {
    const r = readings.find((x) => x && x.name === fed.name);
    if (!r) continue;
    const stalledKey = `fed-stalled:${fed.name}`, fewKey = `fed-guardians:${fed.name}`;
    if (r.error) {
      const d = deaf.get(fed.host) || { names: [], why: r.error };
      d.names.push(fed.name); deaf.set(fed.host, d);
      hold(stalledKey, fed.name); hold(fewKey, fed.name);
      continue;
    }
    const kept = st.fed[fed.name] || {};
    const j = judgeFederation(fed, r, kept, nowMs);
    const fewSinceMs = j.few ? kept.fewSinceMs ?? nowMs : null;
    st.fed[fed.name] = { completedMs: j.completedMs, noneSinceMs: j.noneSinceMs, fewSinceMs };
    const run = j.running == null ? `guardians running: not known (${j.total} configured)` : `${j.running} of ${j.total} guardians run`;
    const open = j.open && j.open.session != null ? [`newest session ${j.open.session} started ${hm(j.open.startedMs)} UTC`] : [];
    if (!j.readable) {
      unread(`fed-unread:${fed.name}`, `federation ${fed.name} UNKNOWN: no guardian log readable, ${run}`, []);
      hold(stalledKey, fed.name);
    } else if (j.stalled) {
      const count = streak(stalledKey, true);
      problems.push({ key: stalledKey, ticket: '6960', alert: count >= confirm, tried: ['nothing (read-only)'], needs: 'the guardians\' logs read, see #6960', lines: open,
        title: `federation ${fed.name} stalled: no session completed since ${j.completedMs == null ? 'at least ' : ''}${hm(j.sinceMs)} UTC (${mins(nowMs - j.sinceMs)} min), ${run}` });
    }
    if (j.few) {
      const count = streak(fewKey, true);
      const down = r.guardians.filter((g) => !g.running).map((g) => g.n).join(', ');
      problems.push({ key: fewKey, ticket: '6960', alert: count >= confirm, tried: ['nothing (read-only)'], needs: 'the stopped guardians checked, see #6960', lines: [`not running: ${down}`],
        title: `federation ${fed.name}: only ${j.running} of ${j.total} guardians run (since ${hm(fewSinceMs)} UTC)` });
    } else if (j.running == null) hold(fewKey, fed.name);
  }
  for (const [host, d] of deaf) {
    unread(`fed-unread:${d.names.join('+')}`, `federation ${d.names.join(', ')} UNKNOWN: ${host === '-' ? 'guardian logs not read' : 'the guardians\' host does not answer'}`, [d.why]);
  }
}

/** The plain log line. */
export function federationsLine(readings) {
  if (!readings || !readings.length) return null;
  return readings.map((r) => {
    if (r.error) return `${r.name} UNKNOWN`;
    const done = newest(r.guardians.map((g) => g.completedMs)), runs = r.guardians.filter((g) => g.running).length;
    return `${r.name} last session ${done == null ? '?' : hm(done)}, ${r.guardians.some((g) => g.running == null) ? '?' : runs}/${r.guardians.length} run`;
  }).join('; ');
}
