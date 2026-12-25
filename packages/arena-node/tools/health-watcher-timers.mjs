// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE HEALTH WATCHER'S TIMED JOBS (kanban #6973: our own timed jobs stayed failed for days and nobody was told). Each pass lists the
// user's timers that will run again and reads the units they start:
//   timer-job:<unit>   its last 3 runs or more failed (more than two runs of its timer), with the last thing its log said
//   timers-unread      systemd does not answer: UNKNOWN, open alerts stay open
// A unit without a live timer (a one-off that ended) never counts. Read only: nothing is started, stopped or reset.
//
//   HW_TIMERS_SKIP='<unit>,<unit>'   units to leave out (.service or .timer may be written)
//   HW_TIMERS_CHECK=0                the check off

const bare = (s) => String(s).replace(/\.(service|timer)$/, '');

export function timersConfig(env = process.env) {
  return {
    on: env.HW_TIMERS_CHECK !== '0',
    skip: String(env.HW_TIMERS_SKIP || '').split(/[\s,]+/).filter(Boolean).map(bare),
    runs: 3,   // "stays failed for more than two runs"
  };
}

// ---------------------------------------------------------------- THE LOG LINE (pure)
// what says nothing: a crash's version trailer, stack frames, brackets, rows of byte values
const NOISE = /^(Node\.js v\d.*|at .*|\.\.\. \d+ more.*|[\s{}[\](),;:'"+^~|-]*|[\d\s,.]+)$/;
const SAYS = /error|refus|denied|fail|could ?n[o']t|can ?not|unable|no such|not found|timed? ?out|invalid|exception/i;
// after a word that announces a secret nothing is kept
const SECRET = /(pass(word|wd|phrase)|\bpwd\b|secret|token|api[-_ ]?key|private[-_ ]?key|\bkey\b|mnemonic|\bseed\b|macaroon|authorization|bearer|cookie|rpcauth|admin[-_ ]?code\s*[=:])/i;

/** A log line cut to `max`, without anything that looks like a key or token. */
export function redact(line, max = 200) {
  let s = String(line).replace(/\x1b\[[0-9;]*m/g, '').replace(/\s+/g, ' ').trim();
  s = s.replace(/\/\/[^/\s:@]+(:[^/\s@]*)?@/g, '//<hidden>@');
  const word = SECRET.exec(s);
  if (word) s = `${s.slice(0, word.index + word[0].length)} <hidden>`;
  const opaque = (x) => (/\d/.test(x) || (/[a-z]/.test(x) && /[A-Z]/.test(x)) ? '<hidden>' : x);
  s = s.replace(/[A-Za-z0-9+/=]{32,}/g, (x) => (/\d/.test(x) && /[a-z]/.test(x) && /[A-Z]/.test(x) ? '<hidden>' : x));
  s = s.replace(/[A-Za-z0-9+=_-]{20,}/g, opaque);
  return s.length > max ? `${s.slice(0, max)}...` : s;
}

/** The last line that says something went wrong, else the last line that says anything. */
export function lastSaid(lines) {
  const kept = lines.map((l) => String(l).trim()).filter((l) => l && !NOISE.test(l));
  return [...kept].reverse().find((l) => SAYS.test(l)) || kept[kept.length - 1] || '';
}

// `journalctl -o short-unix`: "<seconds> <host> <name>[<pid>]: <message>"
const entry = (l) => { const m = /^(\d+(?:\.\d+)?) \S+ ([^\s[:]+)(?:\[\d+\])?: (.*)$/.exec(l); return m ? { ms: Math.round(Number(m[1]) * 1000), from: m[2], text: m[3] } : null; };

/** systemd's own lines about a unit -> { runs: failed in a row at the end, sinceMs: the first of them, sawOk: a good run before them was read }. */
export function runHistory(text) {
  let runs = 0, sinceMs = null, sawOk = false;
  for (const e of String(text).split('\n').map(entry)) {
    if (!e || e.from !== 'systemd') continue;
    if (/^Finished |: Deactivated successfully\.|: Succeeded\./.test(e.text)) { runs = 0; sinceMs = null; sawOk = true; }
    else if (/: Failed with result /.test(e.text)) { runs++; if (sinceMs == null) sinceMs = e.ms; }
  }
  return { runs, sinceMs, sawOk };
}

/** The unit's own lines of its last run (after systemd's last "Starting"). */
export function lastRunLines(text) {
  let out = [];
  for (const l of String(text).split('\n')) {
    const e = entry(l);
    if (e && e.from === 'systemd') { if (/^Starting /.test(e.text)) out = []; continue; }
    if (e) out.push(e.text);
  }
  return out;
}

// ---------------------------------------------------------------- THE READ
const blocks = (text) => String(text).split(/\n\n+/).map((b) => Object.fromEntries(b.split('\n').filter((l) => l.includes('='))
  .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]))).filter((m) => m.Id);

/** The file a unit writes to instead of the journal (`systemctl cat`: the last StandardOutput=append:/file:), or null. */
export function logFileOf(unitText, home) {
  const all = [...String(unitText).matchAll(/^StandardOutput=(?:append|file|truncate):(.+)$/gm)];
  return all.length ? all[all.length - 1][1].trim().replace(/^%h/, home) : null;
}
const HIDDEN = /\/\./;   // a log file under a hidden folder is not opened: private tool folders are not the watcher's to read

/** The units of the live timers, with run(cmd, args, { timeout }) -> stdout. A failed one comes with its history and last log line. */
export async function readTimerJobs(run, c, { home = process.env.HOME || '' } = {}) {
  const ask = (cmd, args) => run(cmd, args, { timeout: 30000 });
  const sys = (args) => ask('systemctl', ['--user', ...args]);
  const names = (await sys(['list-units', '--type=timer', '--all', '--plain', '--no-legend', '--no-pager'])).split('\n').map((l) => l.trim().split(/\s+/)[0]).filter((x) => /\.timer$/.test(x));
  if (!names.length) return [];
  // a one-off timer that has elapsed stays listed: only one that waits or runs counts
  const units = [...new Set(blocks(await sys(['show', ...names, '-p', 'Id', '-p', 'Unit', '-p', 'ActiveState', '-p', 'SubState']))
    .filter((t) => t.ActiveState === 'active' && (t.SubState === 'waiting' || t.SubState === 'running') && /\.service$/.test(t.Unit || '')).map((t) => t.Unit))]
    .filter((u) => !c.skip.includes(bare(u)));
  if (!units.length) return [];
  const out = [];
  for (const s of blocks(await sys(['show', ...units, '-p', 'Id', '-p', 'ActiveState', '-p', 'ExecMainStartTimestamp']))) {
    const job = { unit: bare(s.Id), state: s.ActiveState === 'failed' ? 'failed' : s.ActiveState === 'inactive' ? 'ok' : 'running' };
    out.push(job);
    if (job.state !== 'failed') continue;
    job.run = s.ExecMainStartTimestamp || '';
    const journal = (extra) => ask('journalctl', ['--user', '-u', s.Id, ...extra.match, '--no-pager', '-o', 'short-unix', '-n', String(extra.n)]);
    try { job.history = runHistory(await journal({ match: ['_COMM=systemd'], n: 4000 })); } catch { job.history = null; }
    try {
      const file = logFileOf(await sys(['cat', s.Id]), home);
      if (file && HIDDEN.test(file)) job.line = '(its log file is not read)';
      else job.line = redact(lastSaid(file ? (await ask('tail', ['-n', '60', file])).split('\n') : lastRunLines(await journal({ match: [], n: 200 }))));
    } catch (e) { job.line = `(log not read: ${redact(e.message, 120)})`; }
  }
  return out;
}

// ---------------------------------------------------------------- THE JUDGEMENT (pure)
const stamp = (ms) => new Date(Number(ms)).toISOString().slice(5, 16).replace('T', ' ');

/** The problems of one pass. `jobs`: what readTimerJobs answered, { error } when systemd did not, null when not read. */
export function assessTimerJobs(jobs, c, problems, streak, st, nowMs, confirm) {
  if (!jobs || !c.on) return;
  // an open alert of something not known this pass is neither repeated nor resolved
  const hold = (key) => problems.push({ key, ticket: '6973', title: `${key}: not known this pass`, alert: false });
  if (jobs.error) {
    const count = streak('timers-unread', true);
    problems.push({ key: 'timers-unread', ticket: '6973', title: 'timed jobs UNKNOWN: systemd does not answer', lines: [redact(jobs.error)], tried: ['nothing (read-only)'], needs: 'the host checked, see #6973', alert: count >= confirm });
    for (const key of Object.keys(st.alerts)) if (key.startsWith('timer-job:')) hold(key);
    return;
  }
  const was = st.timerJobs || {};
  st.timerJobs = {};
  for (const j of jobs) {
    if (c.skip.includes(j.unit)) continue;
    const key = `timer-job:${j.unit}`, kept = was[j.unit];
    if (j.state === 'running') {
      if (kept) st.timerJobs[j.unit] = kept;
      if (st.alerts[key]) hold(key);
      continue;
    }
    if (j.state !== 'failed') continue;
    // the failed runs this watcher saw itself: for a timer so slow that the journal no longer reaches back three runs
    const seen = [...new Set([...((kept && kept.seen) || []), j.run])].filter(Boolean).slice(-c.runs);
    const h = j.history || { runs: 0, sinceMs: null, sawOk: false };
    const runs = Math.max(h.runs, seen.length);
    const sinceMs = Math.min(kept ? kept.sinceMs : nowMs, h.sinceMs ?? nowMs);
    st.timerJobs[j.unit] = { seen, sinceMs };
    const open = !h.sawOk;   // no good run in what was read: it may be older and longer
    problems.push({ key, ticket: '6973', alert: runs >= c.runs, lines: [`log: ${j.line || '(it said nothing)'}`], tried: ['nothing (read-only)'], needs: 'its log read, see #6973',
      title: `timed job ${j.unit} failed ${runs}${open ? '+' : ''} run${runs === 1 ? '' : 's'} in a row, since ${open ? 'at least ' : ''}${stamp(sinceMs)} UTC` });
  }
}

/** The plain log line: the failed ones. */
export function timerJobsLine(jobs) {
  if (!jobs) return null;
  if (jobs.error) return 'UNKNOWN';
  const failed = jobs.filter((j) => j.state === 'failed').map((j) => j.unit);
  return `${jobs.length} with a live timer, ${failed.length ? `failed: ${failed.join(', ')}` : 'none failed'}`;
}
