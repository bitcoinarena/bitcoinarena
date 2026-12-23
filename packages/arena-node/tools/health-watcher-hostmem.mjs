// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE HEALTH WATCHER'S HOST MEMORY (kanban #6949: a system service filled a seat host's swap and nobody saw it). Once an hour, one script
// per host, Linux or macOS:
//   mem-swap:<host>          swap in use over 80 % of its total AND over 10 GB (macOS grows and shrinks its swap file: a small full one is normal)
//   mem-proc:<host>:<name>   a process that is not ours holds over 10 GB (Linux: rss + swap; macOS: top's MEM) - never the disk image helper
//   mem-ramdisk:<host>       a RAM disk image (the guardians' databases) over 80 % full, or under 15 % of that host's memory free (macOS).
//                            Its helper process is as large as what the disk holds, so its size alone says nothing
//   mem-unread:<host>        the host does not answer: UNKNOWN, and its open alerts stay open
// Read only: no process is ever ended here.
//
//   HW_MEM_HOSTS='<label>,<host>;...'  host '-' is this machine, else an ssh target; empty turns the check off
//   HW_MEM_OURS=node,fedimintd,bitcoind,gatewayd,lnd   HW_MEM_EVERY_MIN=60   HW_MEM_SWAP_PCT=80   HW_MEM_MIN_GB=10
//   HW_MEM_DISK_PCT=80   HW_MEM_FREE_PCT=15

export function hostMemConfig(env = process.env) {
  const n = (k, d) => (env[k] != null && env[k] !== '' ? Number(env[k]) : d);
  const list = (v, sep) => String(v).split(sep).map((x) => x.trim()).filter(Boolean);
  return {
    hosts: list(env.HW_MEM_HOSTS != null ? env.HW_MEM_HOSTS : 'seat host,-', ';')
      .map((x) => { const [label, host] = x.split(',').map((y) => y.trim()); return { label, host }; }).filter((h) => h.label && h.host),
    ours: list(env.HW_MEM_OURS || 'node,fedimintd,bitcoind,gatewayd,lnd', ','),
    everyMs: n('HW_MEM_EVERY_MIN', 60) * 60000, swapPct: n('HW_MEM_SWAP_PCT', 80), minMb: n('HW_MEM_MIN_GB', 10) * 1024,
    diskPct: n('HW_MEM_DISK_PCT', 80), freePct: n('HW_MEM_FREE_PCT', 15),
  };
}

// ---------------------------------------------------------------- THE READ
// The program's name only, never its arguments: on Linux comm, and argv[0]'s basename where comm is a thread's name (node: "MainThread").
export const MEM_SCRIPT = `export LC_ALL=C; PATH="$PATH:/usr/sbin:/usr/bin:/bin"
if [ "$(uname -s)" = Darwin ]; then
  echo "OS Darwin"; sysctl vm.swapusage; memory_pressure -Q 2>/dev/null | grep -i "free percentage"
  # the mounted volumes of the RAM images (an APFS one is a derived disk, listed under its image): "RAM <KB> <used KB> <mount>"
  hdiutil info 2>/dev/null | awk -F'\\t' '/^=/ { ram = 0 } /^image-path/ { ram = index($0, "ram://") > 0 } ram && index($1, "/dev/disk") == 1 && index($3, "/") == 1 { print $3 }' |
  while IFS= read -r m; do df -kP "$m" 2>/dev/null | awk -v m="$m" 'NR == 2 { print "RAM", $2, $3, m }'; done
  top -l 1 -o mem -n 15 -stats pid,command,mem
else
  echo "OS Linux"; grep -E '^Swap(Total|Free):' /proc/meminfo
  grep -s -H -E '^(VmRSS|VmSwap):' /proc/[0-9]*/status | awk -F: '{ split($1, a, "/"); kb[a[3]] += $3 } END { for (p in kb) print kb[p], p }' | sort -rn | head -n 15 |
  while read -r kb pid; do
    name=$(cat "/proc/$pid/comm" 2>/dev/null)
    if [ "$name" = MainThread ]; then name=$(tr '\\0' '\\n' < "/proc/$pid/cmdline" 2>/dev/null | head -n 1); name=\${name##*/}; fi
    echo "P $pid $kb \${name:-?}"
  done
fi
echo END
`;

const UNIT_MB = { B: 1 / 1048576, K: 1 / 1024, M: 1, G: 1024, T: 1048576 };
const size = (v, unit) => Number(String(v).replace(',', '.')) * UNIT_MB[unit];

/** The script's answer -> { swapTotalMb, swapUsedMb, procs: [{ pid, name, mb }] }. */
export function parseHostMem(text) {
  const lines = String(text).split('\n');
  if (!lines.includes('END')) throw new Error('answer cut off');
  const procs = [];
  let swapTotalMb = null, swapUsedMb = null, image = {};
  if (lines.includes('OS Darwin')) {
    const free = lines.map((l) => /free percentage:\s*(\d+)\s*%/i.exec(l)).find(Boolean);
    image = { freePct: free ? Number(free[1]) : null,
      ram: lines.map((l) => /^RAM (\d+) (\d+) (.+)$/.exec(l)).filter(Boolean).map((m) => ({ mount: m[3], totalMb: Number(m[1]) / 1024, usedMb: Number(m[2]) / 1024 })) };
    let table = false;
    for (const l of lines) {
      const s = /^vm\.swapusage:\s*total = ([\d.,]+)([KMGT])\s+used = ([\d.,]+)([KMGT])/.exec(l);
      if (s) { swapTotalMb = size(s[1], s[2]); swapUsedMb = size(s[3], s[4]); }
      const p = table && /^(\d+)[*+-]?\s+(.*?)\s+([\d.]+)([BKMGT])[+-]?\s*$/.exec(l);
      if (p) procs.push({ pid: Number(p[1]), name: p[2], mb: size(p[3], p[4]) });
      if (/^PID\s+COMMAND\s+MEM/.test(l)) table = true;
    }
  } else {
    const kb = (k) => { const m = lines.map((l) => new RegExp(`^${k}:\\s+(\\d+) kB`).exec(l)).find(Boolean); return m ? Number(m[1]) : null; };
    const total = kb('SwapTotal'), free = kb('SwapFree');
    if (total != null && free != null) { swapTotalMb = total / 1024; swapUsedMb = (total - free) / 1024; }
    for (const l of lines) { const p = /^P (\d+) (\d+) (.+)$/.exec(l); if (p) procs.push({ pid: Number(p[1]), name: p[3], mb: Number(p[2]) / 1024 }); }
  }
  if (swapTotalMb == null || !procs.length) throw new Error('answer without swap or processes');
  return { swapTotalMb, swapUsedMb, procs, ...image };
}

/** The hosts asked, with run(cmd, args, { timeout, input }) -> stdout: [{ label, host, ...reading }] or [{ label, host, error }]. */
export function readHostMem(run, hosts) {
  return Promise.all(hosts.map(async ({ label, host }) => {
    try {
      const text = host === '-' ? await run('bash', ['-s'], { timeout: 60000, input: MEM_SCRIPT })
        : await run('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', host, 'bash -s'], { timeout: 60000, input: MEM_SCRIPT });
      return { label, host, ...parseHostMem(text) };
    } catch (e) { return { label, host, error: String(e.message || e).slice(0, 200) }; }
  }));
}

/** The hosts due: never read, not answering last time, or read an hour ago. */
export function hostMemDue(c, kept = {}, nowMs) {
  return c.hosts.filter((h) => { const k = kept[h.label]; return !k || k.error || nowMs - k.atMs >= c.everyMs; });
}

// ---------------------------------------------------------------- THE JUDGEMENT (pure)
const gb = (mb) => (mb / 1024).toFixed(1);

// top cuts a name at 16 characters: diskimages-helpe(r)
const IMAGE_HELPER = /^diskimages-helpe/;
const KEEP = 'diskimages-helper is the RAM disk of the guardians\' databases and must not be ended';

/** One host's reading -> { swap: the swap is full and big, big: per name the largest process that is not ours, over the limit (never the image
 *  helper: it is as large as its disk's content), full: the RAM disks over their limit, low: little memory free on a host with a RAM disk }. */
export function judgeHostMem(r, c) {
  const swap = r.swapUsedMb > (r.swapTotalMb * c.swapPct) / 100 && r.swapUsedMb > c.minMb;
  const byName = new Map();
  for (const p of r.procs) if (p.mb > c.minMb && !c.ours.includes(p.name) && !IMAGE_HELPER.test(p.name) && !(byName.get(p.name)?.mb >= p.mb)) byName.set(p.name, p);
  const ram = r.ram || [];
  const full = ram.filter((d) => d.usedMb > (d.totalMb * c.diskPct) / 100);
  const low = ram.length > 0 && r.freePct != null && r.freePct < c.freePct;
  return { swap, big: [...byName.values()], full, low };
}

const note = (r, p) => (r.host !== '-' && IMAGE_HELPER.test(p.name) ? ' - it is the RAM disk of the guardians\' databases and must not be ended' : '');
const shown = (name) => name.replace(/^diskimages-helpe$/, 'diskimages-helper');

/**
 * The problems. `readings` are the hosts read this pass; the others are judged on their last reading, kept in `st` for the hour - so an
 * alert neither ends nor changes between two reads. A host that does not answer: its old alerts are held, not repeated, not resolved.
 */
export function assessHostMem(readings, c, problems, streak, st, nowMs, confirm) {
  if (!c.hosts.length) return;
  st.hostMem = st.hostMem || {};
  for (const r of readings || []) {
    const { label, host, error, ...last } = r;
    st.hostMem[label] = error ? { ...st.hostMem[label], error } : { atMs: nowMs, last };
  }
  for (const { label, host } of c.hosts) {
    const k = st.hostMem[label];
    if (!k) continue;
    if (k.error) {
      const count = streak(`mem-unread:${label}`, true);
      problems.push({ key: `mem-unread:${label}`, ticket: '6949', title: `${label}: swap and process memory UNKNOWN, the host does not answer`, lines: [k.error],
        tried: ['nothing (read-only)'], needs: 'the host checked, see #6949', alert: count >= confirm });
    }
    if (!k.last) continue;
    const r = { host, ...k.last }, alert = !k.error;
    const j = judgeHostMem(r, c);
    const add = (key, title, lines) => problems.push({ key, ticket: '6949', title, lines, alert, tried: ['nothing (read-only, no process is ended)'], needs: 'its owner looks, see #6949' });
    if (j.swap) {
      add(`mem-swap:${label}`, `${label}: swap ${gb(r.swapUsedMb)} of ${gb(r.swapTotalMb)} GB in use`,
        [...r.procs].sort((a, b) => b.mb - a.mb).slice(0, 3).map((p) => `${shown(p.name)} (pid ${p.pid}) ${gb(p.mb)} GB${note(r, p)}`));
    }
    for (const p of j.big) add(`mem-proc:${label}:${p.name}`, `${label}: ${shown(p.name)} holds ${gb(p.mb)} GB of memory`, [`pid ${p.pid}${note(r, p)}`]);
    if (j.full.length || j.low) {
      const pct = (d) => Math.round((d.usedMb * 100) / d.totalMb);
      add(`mem-ramdisk:${label}`, j.full.length ? `${label}: the RAM disk of the guardians' databases is ${Math.max(...j.full.map(pct))} % full`
        : `${label}: only ${r.freePct} % of memory free, with the guardians' RAM disk on it`,
      [...r.ram.map((d) => `${d.mount}: ${gb(d.usedMb)} of ${gb(d.totalMb)} GB used`), `memory free ${r.freePct ?? '?'} %`, KEEP]);
    }
  }
}

/** The plain log line of the hosts read this pass. */
export function hostMemLine(readings) {
  if (!readings || !readings.length) return null;
  return readings.map((r) => {
    if (r.error) return `${r.label} UNKNOWN`;
    const top = [...r.procs].sort((a, b) => b.mb - a.mb)[0];
    const ram = (r.ram || []).map((d) => `, RAM disk ${Math.round((d.usedMb * 100) / d.totalMb)} % full`).join('');
    return `${r.label} swap ${gb(r.swapUsedMb)}/${gb(r.swapTotalMb)} GB, largest ${shown(top.name)} ${gb(top.mb)} GB${ram}${ram ? `, ${r.freePct ?? '?'} % free` : ''}`;
  }).join('; ');
}
