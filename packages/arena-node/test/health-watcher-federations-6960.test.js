// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #6960: two federations completed no consensus session for two hours and nobody was told. The health watcher reads the guardians'
// logs each pass and says a federation that stalls or has too few guardians running; a host that does not answer is UNKNOWN.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { config, assess, alertsDue, markAlerted, gather } from '../tools/health-watcher.mjs';
import { federationsConfig, fedScript, parseFed, readFederations, federationsLine } from '../tools/health-watcher-federations.mjs';

const NOW = Date.UTC(2026, 11, 23, 11, 30, 0);
const MIN = 60000;
const ENV = { HW_STATE: '/nonexistent/hw.json', HW_FEDERATIONS: 'A,-,/g/node-{1..7}.log;B,u@h2,rel/node-{1..7}.log;C,u@h2,rel/next-{1..6}.log' };
const CFG = config(ENV, []);
const guardians = (count, ageMin, up = count, at = NOW) => Array.from({ length: count }, (_, i) => ({ n: i + 1, running: i < up, firstMs: at - 600 * MIN,
  completedMs: at - ageMin * MIN, startedMs: at - ageMin * MIN, session: 100 }));
const ok = (name, ageMin = 2, up, at) => ({ name, guardians: guardians(name === 'C' ? 6 : 7, ageMin, up, at) });
const facts = (federations, nowMs = NOW) => ({ nowMs, load: [1, 1, 1], seats: [], units: {}, lists: [], games: [], duty: [], pending: [], answering: [], minerc: null, federations });
const fed = (r) => r.problems.filter((p) => p.key.startsWith('fed-'));
const all = (b = {}, at) => ['A', 'B', 'C'].map((x) => b[x] || ok(x, 2, undefined, at));

test('#6960 config: one log per guardian, 15 minutes and 5 guardians unless said', () => {
  const c = federationsConfig({ HW_FEDERATIONS: 'A,-,/g/node-{1..7}.log; C,u@h,n/{1..6}.log,20,4' });
  assert.deepEqual(c.feds.map((f) => [f.name, f.host, f.logs.length, f.stallMs / MIN, f.minRun]), [['A', '-', 7, 15, 5], ['C', 'u@h', 6, 20, 4]]);
  assert.equal(c.feds[0].logs[6].path, '/g/node-7.log');
  assert.equal(c.tailBytes, 4000000);
  assert.deepEqual(federationsConfig({}).feds, []);
});

test('#6960 moving federations: nothing to say, nothing alerted', () => {
  const r = assess(facts(all()), {}, CFG);
  assert.deepEqual(fed(r), []);
  assert.deepEqual(fed(assess(facts(all()), r.state, CFG)), []);
});

test('#6960 stalled 16 minutes: said with since when and how many run, alerted on the second pass', () => {
  const b = all({ B: ok('B', 16) });
  const r1 = assess(facts(b), {}, CFG);
  assert.deepEqual(fed(r1).map((p) => [p.key, p.alert, p.title]), [['fed-stalled:B', false, 'federation B stalled: no session completed since 11:14 UTC (16 min), 7 of 7 guardians run']]);
  const r2 = assess(facts(b, NOW + 3 * MIN), r1.state, CFG);
  assert.equal(fed(r2)[0].alert, true);
  assert.deepEqual(fed(r2)[0].lines, ['newest session 100 started 11:14 UTC']);
  const due = alertsDue(r2.problems, r2.state, CFG, NOW + 3 * MIN);
  assert.ok(due.some((a) => a.key === 'fed-stalled:B' && a.kind === 'new' && /#6960 .*PROBLEM: federation B stalled/.test(a.text)));
});

test('#6960 one guardian that completed is enough: the others\' old lines are no stall', () => {
  const one = ok('A', 40);
  one.guardians[3].completedMs = NOW - 2 * MIN;
  assert.deepEqual(fed(assess(facts(all({ A: one })), {}, CFG)), []);
});

test('#6960 a federation whose sessions take 15.5 minutes does not alert: the second pass finds the next one', () => {
  const r1 = assess(facts(all({ A: ok('A', 15.4) })), {}, CFG);
  assert.equal(fed(r1)[0].alert, false);
  const r2 = assess(facts(all({ A: ok('A', 2.9, 7, NOW + 3 * MIN) }, NOW + 3 * MIN), NOW + 3 * MIN), r1.state, CFG);
  assert.deepEqual(fed(r2), []);
});

test('#6960 4 of 7 guardians run: said with since when, alerted on the second pass; 5 of 7 is enough', () => {
  const b = all({ A: ok('A', 2, 4) });
  const r1 = assess(facts(b), {}, CFG), r2 = assess(facts(all({ A: ok('A', 2, 4, NOW + 3 * MIN) }, NOW + 3 * MIN), NOW + 3 * MIN), r1.state, CFG);
  assert.equal(fed(r1)[0].alert, false);
  assert.deepEqual(fed(r2).map((p) => [p.key, p.alert, p.title, p.lines]), [['fed-guardians:A', true, 'federation A: only 4 of 7 guardians run (since 11:30 UTC)', ['not running: 5, 6, 7']]]);
  assert.deepEqual(fed(assess(facts(all({ A: ok('A', 2, 5) })), {}, CFG)), []);
});

test('#6960 a host that does not answer is UNKNOWN in its own words: not stalled, and an open stall is not resolved', () => {
  const b = all({ B: ok('B', 16) });
  let st = assess(facts(b), {}, CFG).state;
  const r = assess(facts(b, NOW + 3 * MIN), st, CFG);
  st = r.state;
  for (const a of alertsDue(r.problems, st, CFG, NOW)) markAlerted(st, a, r.problems, NOW);
  const deaf = [ok('A'), { name: 'B', error: 'ssh: connect timed out' }, { name: 'C', error: 'ssh: connect timed out' }];
  let last;
  for (let i = 2; i < 5; i++) {
    last = assess(facts(deaf, NOW + i * 3 * MIN), st, CFG); st = last.state;
    const due = alertsDue(last.problems, st, CFG, NOW + i * 3 * MIN);
    assert.ok(!due.some((a) => a.kind === 'resolved'), 'nothing resolved while unknown');
    for (const a of due) markAlerted(st, a, last.problems, NOW + i * 3 * MIN);
  }
  assert.deepEqual(fed(last).filter((p) => p.alert).map((p) => [p.key, p.title]), [['fed-unread:B+C', 'federation B, C UNKNOWN: the guardians\' host does not answer']]);
  assert.ok(!fed(last).some((p) => /stalled/.test(p.title)));
  assert.ok(st.alerts['fed-stalled:B'], 'the stall alert stays open');
  assert.equal(federationsLine(deaf).split('; ')[1], 'B UNKNOWN');
});

test('#6960 a long stall that left the log\'s tail: the last completed session is remembered', () => {
  const st = assess(facts(all({ B: ok('B', 2) })), {}, CFG).state;
  const spam = { name: 'B', guardians: guardians(7, 2).map((g) => ({ ...g, firstMs: NOW + 110 * MIN, completedMs: null, startedMs: null, session: null })) };
  const r = assess(facts(all({ B: spam }, NOW + 120 * MIN), NOW + 120 * MIN), st, CFG);
  assert.equal(fed(r)[0].title, 'federation B stalled: no session completed since 11:28 UTC (122 min), 7 of 7 guardians run');
});

test('#6960 no completed session in any line, never seen one: a stall 15 minutes after the first look', () => {
  const fresh = (at) => ({ name: 'B', guardians: guardians(7, 0).map((g) => ({ ...g, firstMs: at - MIN, completedMs: null })) });
  const r1 = assess(facts(all({ B: fresh(NOW) })), {}, CFG);
  assert.deepEqual(fed(r1), []);
  const r2 = assess(facts(all({ B: fresh(NOW + 16 * MIN) }, NOW + 16 * MIN), NOW + 16 * MIN), r1.state, CFG);
  assert.match(fed(r2)[0].title, /^federation B stalled: no session completed since at least 11:29 UTC \(17 min\)/);
});

test('#6960 no log readable is UNKNOWN, with how many run', () => {
  const gone = { name: 'B', guardians: guardians(7, 2, 0).map((g) => ({ ...g, firstMs: null, completedMs: null, startedMs: null })) };
  const r1 = assess(facts(all({ B: gone })), {}, CFG), r2 = assess(facts(all({ B: gone })), r1.state, CFG);
  assert.deepEqual(fed(r2).map((p) => [p.key, p.alert]), [['fed-unread:B', true], ['fed-guardians:B', true]]);
  assert.equal(fed(r2)[0].title, 'federation B UNKNOWN: no guardian log readable, 0 of 7 guardians run');
});

test('#6960 the read: the real script on coloured logs, one call per host, a failed host is an error', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hw6960-'));
  const at = (t, text) => `\x1b[2m${t}\x1b[0m \x1b[32m INFO\x1b[0m \x1b[1mrun\x1b[0m: fm::consensus: ${text} \x1b[3msession_index\x1b[0m\x1b[2m=\x1b[0m`;
  writeFileSync(join(dir, 'g1.log'), [at('2026-12-23T09:00:00.000001Z', 'Starting consensus session') + '6', at('2026-12-23T09:30:07.5Z', 'Completed consensus session') + '6',
    at('2026-12-23T09:30:08.000000Z', 'Starting consensus session') + '7', 'a line without a time', ''].join('\n'));
  const c = federationsConfig({ HW_FEDERATIONS: `A,-,${dir}/g{1..2}.log;B,u@h,x{1..2}.log` });
  const calls = [];
  const run = (cmd, args, { input }) => new Promise((done, no) => {
    calls.push([cmd, ...args].join(' '));
    if (cmd === 'ssh') return no(new Error('ssh: no route'));
    const child = execFile(cmd, args, (e, out, err) => (e ? no(new Error(err)) : done(out)));
    child.stdin.end(input);
  });
  const [a, b] = await readFederations(run, c);
  assert.deepEqual(calls.sort(), ['bash -s', 'ssh -o BatchMode=yes -o ConnectTimeout=8 u@h bash -s']);
  assert.deepEqual(a.guardians[0], { n: 1, running: false, firstMs: Date.parse('2026-12-23T09:00:00.000Z'), completedMs: Date.parse('2026-12-23T09:30:07.500Z'), startedMs: Date.parse('2026-12-23T09:30:08.000Z'), session: 7 });
  assert.deepEqual(a.guardians[1], { n: 2, running: false, firstMs: null, completedMs: null, startedMs: null, session: null });
  assert.deepEqual(b, { name: 'B', error: 'ssh: no route' });
  assert.throws(() => parseFed('G 0 1 1 - - - -\n', c.feds.slice(0, 1)), /cut off/);
  assert.match(fedScript(c.feds.slice(0, 1), 1000), /tail -c 1000 /);
});

test('#6960 gather reads them each pass, only when configured', async () => {
  const io = { loadavg: async () => [1, 1, 1], identity: async () => ({ ok: true }), units: async () => ({}), get: async () => ({ ok: false }), minercCheck: async () => null,
    federations: async (c) => c.feds.map((f) => ({ name: f.name, error: 'x' })) };
  const none = config({ HW_STATE: '/nonexistent/hw.json' }, []);
  assert.equal((await gather(io, none, {}, NOW)).federations, null);
  assert.deepEqual((await gather(io, CFG, {}, NOW)).federations.map((r) => r.name), ['A', 'B', 'C']);
});
