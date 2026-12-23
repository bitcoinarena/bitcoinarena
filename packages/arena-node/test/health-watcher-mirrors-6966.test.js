// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #6966: two federations' databases lay on a RAM disk that vanished, and the copy to disk skipped them without a word. The health
// watcher reads when each guardian database in RAM was last mirrored and says one older than 5 minutes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { config, assess, alertsDue, markAlerted, gather } from '../tools/health-watcher.mjs';
import { mirrorsConfig, mirrorScript, parseMirrors, readMirrors, mirrorsLine } from '../tools/health-watcher-mirrors.mjs';

const NOW = Date.UTC(2026, 11, 23, 14, 0, 0);
const MIN = 60000;
const CFG = config({ HW_STATE: '/nonexistent/hw.json', HW_MIRRORS: 'A,-,/g/node-{1..3}/mirror;B,u@h2,rel/node-{2..3}/mirror,9' }, []);
const group = (name, ...ages) => ({ name, mirrors: ages.map((a, i) => ({ n: i + 1, ageMs: a == null ? null : a * MIN })) });
const facts = (mirrors, nowMs = NOW) => ({ nowMs, load: [1, 1, 1], seats: [], units: {}, lists: [], games: [], duty: [], pending: [], answering: [], minerc: null, mirrors });
const of = (r) => r.problems.filter((p) => p.key.startsWith('mirror-'));
const due = (list) => list.filter((a) => a.key.startsWith('mirror-')).map((a) => `${a.kind} ${a.key}`);
const runner = () => { let st = {}; return (mirrors, at) => { const r = assess(facts(mirrors, at), st, CFG); st = r.state;
  const d = alertsDue(r.problems, st, CFG, at); for (const a of d) markAlerted(st, a, r.problems, at); return { r, due: due(d), st }; }; };

test('#6966 config: one mirror per guardian, 5 minutes unless said; empty is off', () => {
  const c = mirrorsConfig({ HW_MIRRORS: 'A,-,/g/node-{1..7}/mirror; B,u@h,n/{2..6}/m,9' });
  assert.deepEqual(c.groups.map((g) => [g.name, g.host, g.dirs.length, g.maxMs / MIN]), [['A', '-', 7, 5], ['B', 'u@h', 5, 9]]);
  assert.equal(c.groups[1].dirs[0].path, 'n/2/m');
  assert.deepEqual(mirrorsConfig({}).groups, []);
});

test('#6966 fresh mirrors: nothing', () => {
  assert.deepEqual(of(assess(facts([group('A', 0.5, 1, 5), group('B', 8, 1)]), {}, CFG)), []);
});

test('#6966 a mirror older than its limit or missing: named per guardian, alerted on the second pass', () => {
  const pass = runner(), bad = () => [group('A', 0.5, 12, null), group('B', 1, 1)];
  assert.deepEqual(pass(bad(), NOW).due, []);
  const two = pass(bad(), NOW + 3 * MIN);
  assert.deepEqual(two.due, ['new mirror-old:A']);
  const [p] = of(two.r);
  assert.equal(p.title, 'guardian mirrors A: 2 of 3 not written for more than 5 min (oldest 12 min)');
  assert.deepEqual(p.lines, ['guardian 2: last mirrored 12 min ago', 'guardian 3: there is no mirror']);
});

test('#6966 a host that does not answer is UNKNOWN and keeps its open alert', () => {
  const pass = runner();
  pass([group('A', 1, 1, 1), group('B', 20, 1)], NOW);
  pass([group('A', 1, 1, 1), group('B', 23, 1)], NOW + 3 * MIN);
  const deaf = [group('A', 1, 1, 1), { name: 'B', error: 'ssh: connect timed out' }];
  assert.deepEqual(pass(deaf, NOW + 6 * MIN).due, []);
  const two = pass(deaf, NOW + 9 * MIN);
  assert.deepEqual(two.due, ['new mirror-unread:B']);
  assert.ok(two.st.alerts['mirror-old:B']);
});

test('#6966 gather reads every pass', async () => {
  let asked = 0;
  const io = { loadavg: async () => [1, 1, 1], identity: async () => ({ ok: true }), units: async () => ({}), get: async () => ({ ok: false }), minercCheck: async () => null,
    mirrors: async (c) => { asked++; return c.groups.map((g) => group(g.name, 1)); } };
  let st = {};
  for (const min of [0, 3, 6]) { const f = await gather(io, CFG, st, NOW + min * MIN); st = assess(f, st, CFG).state; }
  assert.equal(asked, 3);
});

test('#6966 parse: the age is taken against the host\'s own clock; a cut answer is refused', () => {
  const groups = mirrorsConfig({ HW_MIRRORS: 'A,-,/g/{1..2}' }).groups;
  assert.deepEqual(parseMirrors('NOW 1000\nM 0 1 940\nM 0 2 -\nEND\n', groups)[0].mirrors, [{ n: 1, ageMs: 60000 }, { n: 2, ageMs: null }]);
  assert.throws(() => parseMirrors('NOW 1000\nM 0 1 940\n', groups), /cut off/);
  assert.throws(() => parseMirrors('NOW 1000\nM 0 1 940\nEND\n', groups), /incomplete/);
  assert.throws(() => parseMirrors('M 0 1 940\nM 0 2 -\nEND\n', groups), /time/);
});

test('#6966 the read: the real script on this machine, one call per host, a failed host is an error', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hw-mirrors-'));
  for (const n of [1, 2]) mkdirSync(join(dir, `node-${n}`));
  const old = new Date(Date.now() - 30 * MIN);
  utimesSync(join(dir, 'node-2'), old, old);
  const c = mirrorsConfig({ HW_MIRRORS: `A,-,${dir}/node-{1..3};B,u@h2,rel/{1..1}` });
  const calls = [];
  const run = (cmd, args, { input }) => new Promise((done, no) => {
    calls.push([cmd, ...args].join(' '));
    if (cmd === 'ssh') return no(new Error('ssh: no route'));
    assert.equal(input, mirrorScript([c.groups[0]]));
    const child = execFile(cmd, args, (e, out, err) => (e ? no(new Error(err)) : done(out)));
    child.stdin.end(input);
  });
  const [a, b] = await readMirrors(run, c);
  assert.deepEqual(calls.sort(), ['bash -s', 'ssh -o BatchMode=yes -o ConnectTimeout=8 u@h2 bash -s']);
  assert.ok(a.mirrors[0].ageMs < 2 * MIN);
  assert.ok(a.mirrors[1].ageMs > 29 * MIN);
  assert.equal(a.mirrors[2].ageMs, null);
  assert.equal(b.error, 'ssh: no route');
  assert.match(mirrorsLine([a, b]), /^A oldest 18\d\d s of 3, 1 without; B UNKNOWN$/);
});
