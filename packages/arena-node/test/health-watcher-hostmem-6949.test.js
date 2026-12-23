// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #6949: a system service filled a seat host's swap and nobody saw it. Once an hour the health watcher reads each host's swap and its
// largest processes; a full big swap or a foreign process over 10 GB is said. It never ends a process.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { config, assess, alertsDue, markAlerted, gather } from '../tools/health-watcher.mjs';
import { hostMemConfig, parseHostMem, readHostMem, hostMemLine, MEM_SCRIPT } from '../tools/health-watcher-hostmem.mjs';

const NOW = Date.UTC(2026, 11, 23, 11, 30, 0);
const MIN = 60000, GB = 1024;
const CFG = config({ HW_STATE: '/nonexistent/hw.json', HW_MEM_HOSTS: 'seat host,-;second host,u@h2' }, []);
const host = (label, usedGb, totalGb, procs = []) => ({ label, host: label === 'seat host' ? '-' : 'u@h2', swapUsedMb: usedGb * GB, swapTotalMb: totalGb * GB,
  procs: procs.map(([name, gb], i) => ({ pid: 100 + i, name, mb: gb * GB })) });
const facts = (hostMem, nowMs = NOW) => ({ nowMs, load: [1, 1, 1], seats: [], units: {}, lists: [], games: [], duty: [], pending: [], answering: [], minerc: null, hostMem });
const mem = (r) => r.problems.filter((p) => p.key.startsWith('mem-'));
// the sample facts have no /duty, so the watcher's own duty-unread alerts too: only the memory keys are compared
const memDue = (due) => due.filter((a) => a.key.startsWith('mem-')).map((a) => `${a.kind} ${a.key}`);
const fine = () => host('second host', 1, 5, [['node', 2.2]]);

test('#6949 config: this machine unless said, our programs, hourly, 80 % and 10 GB', () => {
  const c = hostMemConfig({});
  assert.deepEqual(c.hosts, [{ label: 'seat host', host: '-' }]);
  assert.deepEqual([c.everyMs / MIN, c.swapPct, c.minMb, c.diskPct, c.freePct], [60, 80, 10 * GB, 80, 15]);
  assert.ok(c.ours.includes('fedimintd'));
  assert.deepEqual(hostMemConfig({ HW_MEM_HOSTS: '' }).hosts, []);
});

test('#6949 swap 50 of 51 GB: said at once with the largest processes', () => {
  const r = assess(facts([host('seat host', 50, 51, [['node', 2.3], ['servicex', 9], ['bitcoind', 1], ['cron', 0.1]]), fine()]), {}, CFG);
  assert.deepEqual(mem(r).map((p) => [p.key, p.alert, p.title, p.lines]), [['mem-swap:seat host', true, 'seat host: swap 50.0 of 51.0 GB in use',
    ['servicex (pid 101) 9.0 GB', 'node (pid 100) 2.3 GB', 'bitcoind (pid 102) 1.0 GB']]]);
  assert.ok(alertsDue(r.problems, r.state, CFG, NOW).some((a) => a.key === 'mem-swap:seat host' && /#6949 .*PROBLEM: seat host: swap 50\.0/.test(a.text)));
});

test('#6949 swap 4 of 5 GB, or 30 of 64 GB: no alert', () => {
  assert.deepEqual(mem(assess(facts([host('seat host', 30, 64, [['node', 2]]), host('second host', 4, 5, [['node', 2]])]), {}, CFG)), []);
  // over 80 % but not over 10 GB
  assert.deepEqual(mem(assess(facts([host('seat host', 4.9, 5, [['node', 2]]), fine()]), {}, CFG)), []);
});

test('#6949 a foreign process of 51 GB is named with its size; ours of 51 GB is not', () => {
  const r = assess(facts([host('seat host', 1, 40, [['servicex', 51], ['node', 51]]), fine()]), {}, CFG);
  assert.deepEqual(mem(r).map((p) => [p.key, p.alert, p.title, p.lines]), [['mem-proc:seat host:servicex', true, 'seat host: servicex holds 51.0 GB of memory', ['pid 100']]]);
});

// the image helper holds the RAM disk of the guardians' databases: it held 24 GB without harm, and was alerted at 11 GB with 71 % free
const disk = (usedGb, freePct, procs = [['diskimages-helpe', 24]]) => ({ ...host('second host', 1, 5, procs), freePct, ram: [{ mount: '/Volumes/ram', totalMb: 24 * GB, usedMb: usedGb * GB }] });
const stays = 'diskimages-helper is the RAM disk of the guardians\' databases and must not be ended';

test('#6949 the disk image helper is never alerted for its size: 24 GB with the disk a third full and 71 % free says nothing', () => {
  assert.deepEqual(mem(assess(facts([host('seat host', 1, 40, [['node', 2]]), disk(7.6, 71)]), {}, CFG)), []);
  assert.deepEqual(mem(assess(facts([host('second host', 1, 5, [['diskimages-helpe', 24]])]), {}, CFG)), []);
});

test('#6949 the disk image over 80 % full: said, with how full, and that its process must not be ended', () => {
  const [p] = mem(assess(facts([disk(20, 71)]), {}, CFG));
  assert.deepEqual([p.key, p.alert, p.title], ['mem-ramdisk:second host', true, 'second host: the RAM disk of the guardians\' databases is 83 % full']);
  assert.deepEqual(p.lines, ['/Volumes/ram: 20.0 of 24.0 GB used', 'memory free 71 %', stays]);
  assert.match(p.tried[0], /no process is ended/);
});

test('#6949 under 15 % of memory free on the host of the disk image: said; 15 % is not, nor a host without one', () => {
  const [p] = mem(assess(facts([disk(7.6, 14)]), {}, CFG));
  assert.deepEqual([p.key, p.title], ['mem-ramdisk:second host', 'second host: only 14 % of memory free, with the guardians\' RAM disk on it']);
  assert.ok(p.lines.includes(stays));
  assert.deepEqual(mem(assess(facts([disk(19.2, 15)]), {}, CFG)), []);
  assert.deepEqual(mem(assess(facts([{ ...host('second host', 1, 5, [['node', 2]]), freePct: 3, ram: [] }]), {}, CFG)), []);
});

test('#6949 one host unknown: its own words, its open alert stays open; the other is judged', () => {
  let st = {};
  const pass = (hostMem, at) => {
    const r = assess(facts(hostMem, at), st, CFG); st = r.state;
    const due = alertsDue(r.problems, st, CFG, at);
    for (const a of due) markAlerted(st, a, r.problems, at);
    return { r, due: memDue(due) };
  };
  const full = () => host('second host', 1, 5, [['servicey', 12]]);
  assert.deepEqual(pass([host('seat host', 50, 51, [['node', 2]]), full()], NOW).due, ['new mem-swap:seat host', 'new mem-proc:second host:servicey']);
  const deaf = () => [host('seat host', 50, 51, [['node', 2]]), { label: 'second host', host: 'u@h2', error: 'ssh: connect timed out' }];
  assert.deepEqual(pass(deaf(), NOW + 60 * MIN).due.filter((x) => !/^again mem-swap/.test(x)), []);
  const two = pass(deaf(), NOW + 63 * MIN);
  assert.deepEqual(two.due, ['new mem-unread:second host']);
  assert.equal(mem(two.r).find((p) => p.key === 'mem-unread:second host').title, 'second host: swap and process memory UNKNOWN, the host does not answer');
  assert.equal(mem(two.r).find((p) => p.key === 'mem-proc:second host:servicey').alert, false);
  assert.deepEqual(pass(deaf(), NOW + 66 * MIN).due, []);
  assert.ok(st.alerts['mem-proc:second host:servicey']);
});

test('#6949 between two reads the last one stands: not resolved; the next good read resolves after two passes', () => {
  let st = {};
  const pass = (hostMem, at) => {
    const r = assess(facts(hostMem, at), st, CFG); st = r.state;
    const due = alertsDue(r.problems, st, CFG, at);
    for (const a of due) markAlerted(st, a, r.problems, at);
    return memDue(due);
  };
  pass([host('seat host', 50, 51, [['node', 2]]), fine()], NOW);
  for (let i = 1; i <= 5; i++) assert.deepEqual(pass([], NOW + i * 3 * MIN), []);
  pass([host('seat host', 2, 51, [['node', 2]]), fine()], NOW + 61 * MIN);
  assert.deepEqual(pass([], NOW + 64 * MIN), ['resolved mem-swap:seat host']);
});

test('#6949 gather reads once an hour, an unanswering host again on the next pass', async () => {
  const asked = [];
  const io = { loadavg: async () => [1, 1, 1], identity: async () => ({ ok: true }), units: async () => ({}), get: async () => ({ ok: false }), minercCheck: async () => null,
    hostMem: async (hosts) => { asked.push(hosts.map((h) => h.label)); return hosts.map((h) => (h.host === '-' ? host(h.label, 1, 40, [['node', 2]]) : { ...h, error: 'x' })); } };
  let st = {};
  for (const min of [0, 3, 30, 60]) { const f = await gather(io, CFG, st, NOW + min * MIN); st = assess(f, st, CFG).state; }
  assert.deepEqual(asked, [['seat host', 'second host'], ['second host'], ['second host'], ['seat host', 'second host']]);
});

test('#6949 parse: macOS top and swapusage, Linux meminfo with rss plus swap', () => {
  const mac = parseHostMem(['OS Darwin', 'vm.swapusage: total = 5120.00M  used = 4364.88M  free = 755.12M  (encrypted)', 'Processes: 666 total', 'PhysMem: 61G used', '',
    'PID    COMMAND          MEM  ', '635    com.example.App  9120M', '3950   diskimages-helpe 12G+', '81     Google Chrome He 512K-', 'END', ''].join('\n'));
  assert.equal(Math.round(mac.swapUsedMb), 4365);
  assert.equal(mac.swapTotalMb, 5120);
  const image = parseHostMem(['OS Darwin', 'vm.swapusage: total = 5120.00M  used = 1.00M  free = 5119.00M', 'System-wide memory free percentage: 71%',
    'RAM 25165824 7999796 /Volumes/ram', 'PID    COMMAND          MEM  ', '3950   diskimages-helpe 12G+', 'END', ''].join('\n'));
  assert.equal(image.freePct, 71);
  assert.deepEqual(image.ram, [{ mount: '/Volumes/ram', totalMb: 25165824 / 1024, usedMb: 7999796 / 1024 }]);
  assert.deepEqual(mac.procs, [{ pid: 635, name: 'com.example.App', mb: 9120 }, { pid: 3950, name: 'diskimages-helpe', mb: 12288 }, { pid: 81, name: 'Google Chrome He', mb: 0.5 }]);
  const linux = parseHostMem(['OS Linux', 'SwapTotal:       53477376 kB', 'SwapFree:         1048576 kB', 'P 7 53477376 servicex', 'P 9 1048576 tmux: server', 'END', ''].join('\n'));
  assert.deepEqual([linux.swapTotalMb, linux.swapUsedMb], [51 * GB, 50 * GB]);
  assert.deepEqual(linux.procs[0], { pid: 7, name: 'servicex', mb: 51 * GB });
  assert.throws(() => parseHostMem('OS Linux\n'), /cut off/);
  assert.throws(() => parseHostMem('OS Linux\nEND\n'), /without swap/);
});

test('#6949 the read: the real script on this machine, one call per host, a failed host is an error', async () => {
  const calls = [];
  const run = (cmd, args, { input }) => new Promise((done, no) => {
    calls.push([cmd, ...args].join(' '));
    assert.equal(input, MEM_SCRIPT);
    if (cmd === 'ssh') return no(new Error('ssh: no route'));
    const child = execFile(cmd, args, (e, out, err) => (e ? no(new Error(err)) : done(out)));
    child.stdin.end(input);
  });
  const [a, b] = await readHostMem(run, CFG.hostMem.hosts);
  assert.deepEqual(calls.sort(), ['bash -s', 'ssh -o BatchMode=yes -o ConnectTimeout=8 u@h2 bash -s']);
  assert.equal(a.error, undefined);
  assert.ok(a.procs.length > 3 && a.procs.every((p) => p.pid >= 0 && p.name && p.mb > 0));
  if (process.platform === 'darwin') assert.ok(a.freePct >= 0 && a.freePct <= 100 && Array.isArray(a.ram), 'free memory and the RAM disks are read');
  assert.equal(b.error, 'ssh: no route');
  assert.match(hostMemLine([a, b]), /^seat host swap [\d.]+\/[\d.]+ GB, largest .+ GB; second host UNKNOWN$/);
});
