// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #6980: the explorer stored no entry for eleven days and nobody was told. The health watcher compares its newest order with the
// orders two seats hold after it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { config, assess, alertsDue, markAlerted, gather } from '../tools/health-watcher.mjs';
import { explorerConfig, readExplorer } from '../tools/health-watcher-explorer.mjs';

const NOW = Date.UTC(2026, 11, 23, 13, 30, 0);
const MIN = 60000;
const ENV = { HW_STATE: '/nonexistent/hw.json', HW_MEM_HOSTS: '', HW_EXPLORER_URL: 'https://x.example/' };
const CFG = config(ENV, []);
const reading = (behindMin, { newestMin = 60, seatsRead = 14, at = NOW } = {}) => ({ sinceMs: at - 3 * 60 * MIN, newestMs: newestMin == null ? null : at - newestMin * MIN, seatsRead,
  entries: behindMin.map((m) => at - m * MIN) });
const facts = (explorer, nowMs = NOW) => ({ nowMs, load: [1, 1, 1], seats: [], units: {}, lists: [], games: [], duty: [], pending: [], answering: [], minerc: null, explorer });
const found = (r) => r.problems.filter((p) => p.key.startsWith('explorer'));
// the sample facts have no /duty, so the watcher's own duty-unread alerts too: only the explorer's keys are compared
function watch() {
  let st = {};
  return (x, at) => {
    const r = assess(facts(x, at), st, CFG); st = r.state;
    const due = alertsDue(r.problems, st, CFG, at);
    for (const a of due) markAlerted(st, a, r.problems, at);
    return due.filter((a) => a.key.startsWith('explorer')).map((a) => `${a.kind} ${a.key}`);
  };
}

test('#6980 config: off without an address; 15 minutes and 2 entries unless said', () => {
  assert.deepEqual(explorerConfig({}), { url: '', lagMs: 15 * MIN, minBehind: 2, stillMs: 10 * MIN });
  assert.equal(CFG.explorer.url, 'https://x.example');
});

test('#6980 entries the seats hold longer than 15 minutes and the explorer does not: said on the second pass', () => {
  const x = reading([40, 30, 20, 5]);
  const r1 = assess(facts(x), {}, CFG), r2 = assess(facts(x), r1.state, CFG);
  assert.equal(found(r1)[0].alert, false);
  assert.deepEqual(found(r2).map((p) => [p.key, p.alert, p.title, p.lines]), [['explorer-behind', true, 'explorer stores no entry since 12-23 12:30 UTC',
    ['the seats hold 3 newer entries older than 15 min, the first of 12-23 12:50 UTC']]]);
  assert.ok(alertsDue(r2.problems, r2.state, CFG, NOW).some((a) => a.key === 'explorer-behind' && /#6980 .*PROBLEM: explorer stores no entry/.test(a.text)));
});

test('#6980 nothing in its window at all is said as before the window', () => {
  const r = assess(facts(reading([50, 40], { newestMin: null })), {}, CFG);
  assert.equal(found(r)[0].title, 'explorer stores no entry since before 12-23 10:30 UTC');
});

test('#6980 up to date, only young entries, or one entry alone: nothing', () => {
  for (const x of [reading([]), reading([5, 3, 1]), reading([40])]) assert.deepEqual(found(assess(facts(x), {}, CFG)), []);
});

test('#6980 its list not answering is UNKNOWN and resolves nothing; fewer than two seats read say nothing new and resolve nothing', () => {
  const pass = watch(), stuck = () => reading([40, 30]);
  assert.deepEqual(pass(stuck(), NOW), []);
  assert.deepEqual(pass(stuck(), NOW + 3 * MIN), ['new explorer-behind']);
  const deaf = { error: 'HTTP 500' };
  assert.deepEqual(pass(deaf, NOW + 6 * MIN), []);
  assert.deepEqual(pass(deaf, NOW + 9 * MIN), ['new explorer-unread']);
  assert.deepEqual(pass(reading([], { seatsRead: 1 }), NOW + 12 * MIN), []);
  assert.deepEqual(pass(reading([], { seatsRead: 1 }), NOW + 15 * MIN), ['resolved explorer-unread']);
  assert.deepEqual(pass(reading([]), NOW + 18 * MIN), []);
  assert.deepEqual(pass(reading([]), NOW + 21 * MIN), ['resolved explorer-behind']);
});

test('#6980 the read: its newest order, then each seat from just after it; an entry counts when two seats hold it', async () => {
  const calls = [], newest = NOW - 60 * MIN;
  const t = (id, min) => ({ id, storedMs: NOW - min * MIN });
  const lists = { s1: [t('a', 40), t('b', 30), t('old', 61)], s2: [t('a', 39), t('c', 20)], s3: [t('b', 29)] };
  const get = async (base, path) => {
    calls.push(`${base}${path}`);
    if (base === 'https://x.example') return { ok: true, body: { txs: [{ id: 'z', storedMs: newest }] } };
    return lists[base] ? { ok: true, body: { txs: lists[base] } } : { ok: false, why: 'no answer' };
  };
  const r = await readExplorer(get, CFG.explorer, ['s1', 's2', 's3', 's4'], NOW);
  const since = NOW - 4 * 60 * MIN;
  assert.equal(calls[0], 'https://x.example/api/recent?marked=1&kind=order&since=14400&limit=1');
  assert.equal(calls[1], 'https://x.example/api/reads');
  assert.equal(calls[2], `s1/txs?since=${newest + 2 * MIN}&limit=500`);
  assert.deepEqual(r, { sinceMs: since, newestMs: newest, seatsRead: 3, entries: [NOW - 39 * MIN, NOW - 29 * MIN] });
  assert.deepEqual(await readExplorer(async () => ({ ok: false, why: 'HTTP 500' }), CFG.explorer, ['s1'], NOW), { error: 'HTTP 500' });
});

// as the explorer reads it (filterSql): `since` is how many seconds back, not a time - a time there filtered nothing and each pass counted every row
test('#6980 the read asks for the last four hours only: an older row is not listed, and nothing in them is said as before them', async () => {
  const rows = [{ id: 'old', storedMs: NOW - 12 * 24 * 60 * MIN }];
  const get = async (base, path) => {
    if (base !== 'https://x.example') return { ok: true, body: { txs: [] } };
    const back = Number(new URL(path, base).searchParams.get('since'));
    return { ok: true, body: { txs: rows.filter((r) => r.storedMs >= NOW - back * 1000) } };
  };
  const r = await readExplorer(get, CFG.explorer, ['s1', 's2'], NOW);
  assert.equal(r.newestMs, null);
  assert.equal(r.sinceMs, NOW - 4 * 60 * MIN);
});

const own = (walkAt, reads = {}, { done = false, lo = null, now = NOW } = {}) => ({ now, walk: { at: walkAt, lo, done }, reads });

test('#7021 a read failing three runs in a row is said at once with its text; two runs or an old failure are not', () => {
  const e = (runs, age = 30000) => ({ orders: { at: NOW - age, why: 'D1_ERROR: too many SQL variables', runs } });
  const at = (reads) => found(assess(facts({ ...reading([]), own: own(null, reads) }), {}, CFG)).map((p) => [p.key, p.alert, p.title, p.lines]);
  assert.deepEqual(at(e(3)), [['explorer-read:orders', true, "explorer's orders read fails, 3 runs in a row", ['D1_ERROR: too many SQL variables']]]);
  assert.deepEqual(at(e(2)), []);
  assert.deepEqual(at(e(3, 10 * MIN)).map((p) => p[1]), [false]);
});

test('#7021 the walk back standing for ten minutes is said; a moving or a finished one is not', () => {
  const pass = watch(), stands = NOW - 50 * MIN;
  const x = (w) => ({ ...reading([]), own: w });
  for (const min of [0, 3, 6, 9]) assert.deepEqual(pass(x(own(stands)), NOW + min * MIN), [], `${min} min`);
  assert.deepEqual(pass(x(own(stands)), NOW + 12 * MIN), ['new explorer-walk']);
  assert.deepEqual(pass(reading([]), NOW + 15 * MIN), [], 'unknown: held');
  assert.deepEqual(pass(x(own(stands - 180 * MIN)), NOW + 18 * MIN), []);
  assert.deepEqual(pass(x(own(stands - 360 * MIN)), NOW + 21 * MIN), ['resolved explorer-walk']);
  const done = watch();
  for (const min of [0, 6, 12, 18]) assert.deepEqual(done(x(own(stands, {}, { done: true })), NOW + min * MIN), []);
});

test('#7021 the read takes the Worker\'s reads where it has that address, also when its list does not answer', async () => {
  const body = { now: NOW, walk: { at: NOW - 60 * MIN, lo: null, done: false }, reads: {} };
  const get = async (base, path) => (path === '/api/reads' ? { ok: true, body } : base === 'https://x.example' ? { ok: false, why: 'HTTP 500' } : { ok: true, body: { txs: [] } });
  assert.deepEqual(await readExplorer(get, CFG.explorer, ['s1'], NOW), { error: 'HTTP 500', own: body });
  const without = async (base, path) => (path === '/api/reads' ? { ok: false, why: 'HTTP 404' } : { ok: true, body: { txs: [] } });
  assert.equal('own' in (await readExplorer(without, CFG.explorer, ['s1'], NOW)), false);
});

test('#6980 gather reads it each pass, only with an address', async () => {
  const io = { loadavg: async () => [1, 1, 1], identity: async () => ({ ok: true }), units: async () => ({}), get: async () => ({ ok: false, why: 'x' }), minercCheck: async () => null };
  assert.equal((await gather(io, config({ HW_STATE: '/nonexistent/hw.json' }, []), {}, NOW)).explorer, null);
  assert.deepEqual((await gather(io, CFG, {}, NOW)).explorer, { error: 'x' });
});
