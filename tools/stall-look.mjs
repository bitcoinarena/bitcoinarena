// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// A LOOK, NOT FOR THE LINE (kanban #8422): what the runner was short of while it stood still. Every half second the counters are read; when a
// reading comes more than 2.5 s late, what each counter moved by is printed, and the largest processes by name.
import { readFileSync, readdirSync } from 'node:fs';
import { basename } from 'node:path';
import { availableParallelism } from 'node:os';
const read = (f) => { try { return readFileSync(f, 'utf8'); } catch { return ''; } };
const rows = (t) => Object.fromEntries(t.split('\n').map((l) => l.trim().split(/[:\s]+/)).filter((c) => c.length > 1).map((c) => [c[0], Number(c[1])]));
const psi = (w) => Object.fromEntries(['some', 'full'].map((k) => [`${w}.${k}`, Number((new RegExp(`^${k} .*total=(\\d+)`, 'm').exec(read(`/proc/pressure/${w}`)) || [])[1]) / 1000]));
function look() {
  const c = (read('/proc/stat').split('\n')[0] || '').trim().split(/\s+/).slice(1).map(Number), v = rows(read('/proc/vmstat'));
  const d = read('/proc/diskstats').split('\n').map((l) => l.trim().split(/\s+/)).filter((x) => /^(sd[a-z]|nvme\d+n\d+|vd[a-z])$/.test(x[2] || ''));
  return { user: c[0] + c[1], system: c[2], idle: c[3], iowait: c[4], steal: c[7], swapIn: v.pswpin, swapOut: v.pswpout, majorFaults: v.pgmajfault, allocStall: (v.allocstall_normal || 0) + (v.allocstall_movable || 0),
    diskReadMB: d.reduce((s, x) => s + Number(x[5]) / 2048, 0), diskWriteMB: d.reduce((s, x) => s + Number(x[9]) / 2048, 0), diskBusyMs: d.reduce((s, x) => s + Number(x[12]), 0), ...psi('cpu'), ...psi('memory'), ...psi('io') };
}
const memory = () => { const m = rows(read('/proc/meminfo')); return `available ${Math.round(m.MemAvailable / 1024)} of ${Math.round(m.MemTotal / 1024)} MB, swap used ${Math.round((m.SwapTotal - m.SwapFree) / 1024)} of ${Math.round(m.SwapTotal / 1024)} MB, dirty ${Math.round(m.Dirty / 1024)} MB, writeback ${Math.round(m.Writeback / 1024)} MB`; };
function largest() {
  const all = [];
  for (const pid of readdirSync('/proc')) if (/^\d+$/.test(pid)) {
    const s = read(`/proc/${pid}/status`), rss = Number((/VmRSS:\s+(\d+)/.exec(s) || [])[1] || 0), swap = Number((/VmSwap:\s+(\d+)/.exec(s) || [])[1] || 0);
    const args = read(`/proc/${pid}/cmdline`).split('\0'), f = args.findLast((a) => /\.(test\.)?m?js$/.test(a));
    all.push({ n: f ? basename(f) : (/Name:\s+(\S+)/.exec(s) || [])[1], mb: Math.round(rss / 1024), sw: Math.round(swap / 1024) });
  }
  return `${all.length} processes: ` + all.sort((a, b) => b.mb - a.mb).slice(0, 8).map((p) => `${p.n} ${p.mb}${p.sw ? `+${p.sw} swapped` : ''}`).join(', ');
}
export function stallLook() {
  let was = look(), at = Date.now(), least = Infinity, minute = at;
  const say = (l) => process.stderr.write(`[stall-look] ${new Date().toISOString()} ${l}\n`);
  say(`${availableParallelism()} processors, load ${read('/proc/loadavg').trim()}; ${memory()}`);
  return setInterval(() => {
    const now = Date.now(), is = look(), late = now - at - 500;
    const free = Math.round(rows(read('/proc/meminfo')).MemAvailable / 1024); if (free < least) least = free;
    if (late > 2500) {
      say(`STOOD STILL ${late} ms; moved by: ${Object.keys(is).map((k) => `${k} ${Math.round(is[k] - was[k])}`).join(', ')} (processor counts in 1/100 s of all processors)`);
      say(`  after it: ${memory()}, load ${read('/proc/loadavg').trim()}`); say(`  ${largest()}`);
    } else if (now - minute > 60000) { say(`least available in the last minute ${least} MB; ${memory()}, load ${read('/proc/loadavg').trim()}; steal so far ${is.steal}, iowait ${is.iowait}, major faults ${is.majorFaults}`); say(`  ${largest()}`); least = Infinity; minute = now; }
    was = is; at = now;
  }, 500);
}
