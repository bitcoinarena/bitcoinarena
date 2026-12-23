// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE HEALTH WATCHER'S GUARDIAN MIRRORS (kanban #6966: the databases of two federations lay on a RAM disk that vanished; the copy to
// disk skipped them without a word). A guardian whose database is in RAM is mirrored to disk once a minute, and every mirroring run
// renames the database's CURRENT into the mirror folder - so the folder's modification time is when it was last mirrored. Each pass
// reads that time, one script per host, Linux or macOS, against the host's own clock:
//   mirror-old:<name>     a guardian's mirror was not written for more than 5 minutes (or there is none): what RAM holds since then is lost
//                         with the RAM disk
//   mirror-unread:<names> a host that does not answer: UNKNOWN, and its open alerts stay open
// Read only: nothing is restarted, copied or repaired here.
//
//   HW_MIRRORS='<name>,<host>,<mirror folder>[,<max age min>];...'
//     host '-' is this machine, else an ssh target; {1..7} in the path is one mirror per guardian; a path not starting with / is under HOME.

export function mirrorsConfig(env = process.env) {
  const groups = String(env.HW_MIRRORS || '').split(';').map((x) => x.trim()).filter(Boolean).map((x) => {
    const [name, host, path, maxMin] = x.split(',').map((y) => y.trim());
    const m = /\{(\d+)\.\.(\d+)\}/.exec(path || '');
    const nums = m ? Array.from({ length: Number(m[2]) - Number(m[1]) + 1 }, (_, i) => Number(m[1]) + i) : [1];
    const dirs = path ? nums.map((g) => ({ n: g, path: m ? path.replace(m[0], String(g)) : path })) : [];
    return { name, host, dirs, maxMs: (maxMin ? Number(maxMin) : 5) * 60000 };
  }).filter((g) => g.name && g.host && g.dirs.length);
  return { groups };
}

// ---------------------------------------------------------------- THE READ
const quote = (s) => `'${String(s).replace(/^~\//, '').replace(/'/g, "'\\''")}'`;
/** One host's script (bash, Linux and macOS): "NOW <s>", then a line "M <group> <guardian> <modification time s|->" per mirror. */
export function mirrorScript(groups) {
  return [
    'export LC_ALL=C; PATH="$PATH:/usr/sbin:/usr/bin:/bin"; cd "$HOME" || exit 1',
    'if [ "$(uname -s)" = Darwin ]; then t() { stat -f %m "$1" 2>/dev/null; }; else t() { stat -c %Y "$1" 2>/dev/null; }; fi',
    'g() { x=-; if [ -d "$3" ]; then x=$(t "$3") || x=-; fi; echo "M $1 $2 ${x:--}"; }',
    'echo "NOW $(date +%s)"',
    ...groups.flatMap((gr, i) => gr.dirs.map((d) => `g ${i} ${d.n} ${quote(d.path)}`)),
    'echo END',
  ].join('\n') + '\n';
}

/** The answer -> per group [{ n, ageMs | null }]. */
export function parseMirrors(text, groups) {
  const lines = String(text).split('\n').map((l) => l.trim());
  if (!lines.includes('END')) throw new Error('answer cut off');
  const now = lines.map((l) => /^NOW (\d+)$/.exec(l)).find(Boolean);
  if (!now) throw new Error('answer without the host\'s time');
  const out = groups.map((g) => ({ name: g.name, mirrors: [] }));
  for (const l of lines) {
    const m = /^M (\d+) (\d+) (\d+|-)$/.exec(l);
    if (!m || !out[Number(m[1])]) continue;
    out[Number(m[1])].mirrors.push({ n: Number(m[2]), ageMs: m[3] === '-' ? null : (Number(now[1]) - Number(m[3])) * 1000 });
  }
  if (out.some((r, i) => r.mirrors.length !== groups[i].dirs.length)) throw new Error('answer incomplete');
  return out;
}

/** Every group read with run(cmd, args, { timeout, input }) -> stdout, one call per host; a host that fails answers { name, error }. */
export async function readMirrors(run, c) {
  const hosts = [...new Set(c.groups.map((g) => g.host))];
  const got = await Promise.all(hosts.map(async (host) => {
    const groups = c.groups.filter((g) => g.host === host), input = mirrorScript(groups);
    try {
      const text = host === '-' ? await run('bash', ['-s'], { timeout: 60000, input })
        : await run('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', host, 'bash -s'], { timeout: 60000, input });
      return parseMirrors(text, groups);
    } catch (e) { return groups.map((g) => ({ name: g.name, error: String(e.message || e).slice(0, 200) })); }
  }));
  const all = got.flat();
  return c.groups.map((g) => all.find((r) => r.name === g.name));
}

// ---------------------------------------------------------------- THE JUDGEMENT (pure)
const mins = (ms) => Math.floor(ms / 60000);

/** The guardians of one group whose mirror is missing or older than the group allows. */
export function judgeMirrors(group, reading) {
  return reading.mirrors.filter((m) => m.ageMs == null || m.ageMs > group.maxMs);
}

/** The problems of one pass. `readings` null: not read this pass. */
export function assessMirrors(readings, c, problems, streak, st, nowMs, confirm) {
  if (!readings || !c.groups.length) return;
  const deaf = new Map();
  for (const group of c.groups) {
    const r = readings.find((x) => x && x.name === group.name);
    if (!r) continue;
    const key = `mirror-old:${group.name}`;
    if (r.error) {
      const d = deaf.get(group.host) || { names: [], why: r.error };
      d.names.push(group.name); deaf.set(group.host, d);
      // an open alert of something not known this pass is neither repeated nor resolved
      if (st.alerts[key]) problems.push({ key, ticket: '6966', title: `guardian mirrors ${group.name}: not known this pass`, alert: false });
      continue;
    }
    const old = judgeMirrors(group, r);
    if (!old.length) continue;
    const count = streak(key, true);
    const oldest = Math.max(...old.map((m) => m.ageMs ?? 0));
    problems.push({ key, ticket: '6966', alert: count >= confirm, tried: ['nothing (read-only)'], needs: 'the mirror loop and the RAM disk checked, see #6966',
      title: `guardian mirrors ${group.name}: ${old.length} of ${r.mirrors.length} not written for more than ${group.maxMs / 60000} min${oldest ? ` (oldest ${mins(oldest)} min)` : ''}`,
      lines: old.map((m) => (m.ageMs == null ? `guardian ${m.n}: there is no mirror` : `guardian ${m.n}: last mirrored ${mins(m.ageMs)} min ago`)) });
  }
  for (const [host, d] of deaf) {
    const key = `mirror-unread:${d.names.join('+')}`;
    const count = streak(key, true);
    problems.push({ key, ticket: '6966', alert: count >= confirm, lines: [d.why], tried: ['nothing (read-only)'], needs: 'the guardians\' host checked, see #6966',
      title: `guardian mirrors ${d.names.join(', ')} UNKNOWN: ${host === '-' ? 'not read' : 'the guardians\' host does not answer'}` });
  }
}

/** The plain log line. */
export function mirrorsLine(readings) {
  if (!readings || !readings.length) return null;
  return readings.map((r) => {
    if (r.error) return `${r.name} UNKNOWN`;
    const ages = r.mirrors.map((m) => m.ageMs).filter((x) => x != null), none = r.mirrors.length - ages.length;
    return `${r.name} oldest ${ages.length ? `${Math.round(Math.max(...ages) / 1000)} s` : '?'} of ${r.mirrors.length}${none ? `, ${none} without` : ''}`;
  }).join('; ');
}
