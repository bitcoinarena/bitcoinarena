// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #8214: a paid round still not settled 20 minutes after it closed is said by the health watcher.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readUnsettled, assessUnsettled } from '../tools/unsettled-rounds.mjs';
import { config, assess, gather, pass } from '../tools/health-watcher.mjs';

const NOW = Date.UTC(2026, 11, 30, 13, 0, 0), MIN = 60000;
const SEATS = ['http://s1', 'http://s2', 'http://s3'];
const ID = 'ab'.repeat(32);
const idOf = (i) => i.toString(16).padStart(2, '0').repeat(32);
const row = (state, min, id = ID) => ({ id, state, madeMs: String(NOW - min * MIN), payouts: [], refunds: [] });
const result = (outcomes) => ({ players: outcomes.map((outcome) => ({ outcome, seated: true })) });

// `lists`: per seat the rows it answers, null = no answer; `results`: round id -> the outcomes, missing = the result door fails
function standIn(lists, results = {}) {
  const calls = [];
  const get = async (base, path, ms) => {
    calls.push([base, path, ms]);
    if (path.startsWith('/settled?since=')) {
      const l = lists[SEATS.indexOf(base)];
      return l ? { ok: true, body: { rounds: l } } : { ok: false, why: 'HTTP 502' };
    }
    const id = path.replace('/api/round-result?round=', '');
    return results[id] ? { ok: true, body: result(results[id]) } : { ok: false, why: 'HTTP 404' };
  };
  return { get, calls };
}
const asked = (calls) => calls.filter((c) => c[1].startsWith('/api/round-result'));
async function judge(lists, results, { cfg = { minutes: 20 }, st = {}, opts = {} } = {}) {
  const io = standIn(lists, results);
  const read = await readUnsettled(io.get, SEATS, NOW, { minutes: cfg.minutes, ...opts });
  const problems = [], counts = {};
  const streak = (key, on) => { if (on) counts[key] = (counts[key] || 0) + 1; return counts[key] || 0; };
  assessUnsettled(read, cfg, problems, streak, st, NOW);
  return { read, problems, calls: io.calls, st };
}

test('#8214 SUBMITTING at two seats for 25 minutes: one problem with the round, the minutes and the counts; one list request per seat', async () => {
  const { problems, calls } = await judge([[row('SUBMITTING', 25)], [row('SUBMITTING', 24)], []]);
  assert.equal(problems.length, 1);
  assert.equal(problems[0].alert, true);
  assert.equal(problems[0].ticket, '8214');
  assert.ok(problems[0].key.includes(ID.slice(0, 16)));
  for (const part of [ID.slice(0, 16), '25 min', 'SUBMITTING at 2']) assert.ok(problems[0].title.includes(part), `${part} in: ${problems[0].title}`);
  assert.deepEqual(calls, SEATS.map((s) => [s, `/settled?since=${NOW - 24 * 60 * MIN}`, 20000]));
});

test('#8214 15 minutes old: none yet', async () => {
  const { problems, calls } = await judge([[row('SUBMITTING', 15)], [row('SUBMITTING', 15)], []]);
  assert.deepEqual(problems, []);
  assert.equal(calls.length, 3);
});

test('#8214 one seat ACCEPTED: none', async () => {
  assert.deepEqual((await judge([[row('ACCEPTED', 25)], [row('SUBMITTING', 25)], []])).problems, []);
});

test('#8214 all NONE and an outcome that is not VOID: a problem with the outcomes', async () => {
  const { problems, calls } = await judge([[row('NONE', 25)], [row('NONE', 25)], []], { [ID]: ['DELIVERED', 'FAILED'] });
  assert.equal(problems.length, 1);
  for (const part of ['NONE at 2', 'DELIVERED 1', 'FAILED 1']) assert.ok(problems[0].title.includes(part), `${part} in: ${problems[0].title}`);
  assert.deepEqual(asked(calls), [['http://s1', `/api/round-result?round=${ID}`, 15000]]);
});

test('#8214 all NONE and all VOID: none, exactly one result request', async () => {
  const { problems, calls } = await judge([[row('NONE', 25)], [row('NONE', 25)], []], { [ID]: ['VOID', 'VOID'] });
  assert.deepEqual(problems, []);
  assert.equal(asked(calls).length, 1);
});

test('#8214 all NONE, fewer than two seated players: none, an unseated entry is not a player', async () => {
  assert.deepEqual((await judge([[row('NONE', 25)], [], []], { [ID]: [null] })).problems, []);
  const io = standIn([[row('NONE', 25)], [], []]);
  const get = async (base, path, ms) => (path.startsWith('/api/') ? { ok: true, body: { players: [{ outcome: null, seated: true }, { outcome: null, seated: false }] } } : io.get(base, path, ms));
  const problems = [];
  assessUnsettled(await readUnsettled(get, SEATS, NOW), { minutes: 20 }, problems, () => 1, {}, NOW);
  assert.deepEqual(problems, []);
});

test('#8214 all NONE with an entry not decided, or a result not read: a problem', async () => {
  const undecided = await judge([[row('NONE', 25)], [], []], { [ID]: ['DELIVERED', null] });
  assert.equal(undecided.problems.length, 1);
  assert.ok(undecided.problems[0].title.includes('undecided 1'), undecided.problems[0].title);
  const unread = await judge([[row('NONE', 25)], [], []]);
  assert.equal(unread.problems.length, 1);
  assert.ok(unread.problems[0].title.includes('result not read'), unread.problems[0].title);
});

test('#8214 one seat silent, the other lists the round SUBMITTING: a problem that names 1 seat', async () => {
  const { problems, read } = await judge([null, [row('SUBMITTING', 25)], []]);
  assert.equal(read.silent, 1);
  assert.equal(problems.length, 1);
  assert.ok(problems[0].title.includes('SUBMITTING at 1'), problems[0].title);
});

test('#8214 every seat silent: the one "not read" problem', async () => {
  const { problems } = await judge([null, null, null]);
  assert.equal(problems.length, 1);
  assert.match(problems[0].title, /settlement states not read/);
});

test('#8214 seats without the list (404): nothing is said, and nothing kept is lost', async () => {
  const problems = [], st = { unsettled: { clear: [ID], first: {} } };
  assessUnsettled(await readUnsettled(async () => ({ ok: false, why: 'HTTP 404' }), SEATS, NOW), { minutes: 20 }, problems, () => 9, st, NOW);
  assert.deepEqual([problems, st.unsettled.clear], [[], [ID]]);
});

test('#8214 minutes 0: no request and no problem', async () => {
  const { problems, calls } = await judge([[row('SUBMITTING', 25)], [], []], {}, { cfg: { minutes: 0 } });
  assert.deepEqual(problems, []);
  assert.deepEqual(calls, []);
});

test('#8214 more NONE candidates than `most`: exactly `most` result requests, the oldest first, and the unasked ones are not reported', async () => {
  const rows = Array.from({ length: 15 }, (_, i) => row('NONE', 40 - i, idOf(i + 1)));
  const results = Object.fromEntries(rows.map((r) => [r.id, ['VOID', 'VOID']]));
  const first = await judge([rows, [], []], results);
  assert.deepEqual(asked(first.calls).map((c) => c[1].split('=')[1]), rows.slice(0, 12).map((r) => r.id));
  assert.deepEqual(first.problems, []);
  // the ones found to pay nothing are kept and not asked again, so the newer ones are reached on the next pass
  const second = await judge([rows, [], []], results, { st: first.st, opts: { clear: first.st.unsettled.clear } });
  assert.deepEqual(asked(second.calls).map((c) => c[1].split('=')[1]), rows.slice(12).map((r) => r.id));
});

test('#8214 a settlement row written again does not make the round young again; one seat ACCEPTED forgets it', async () => {
  const st = (await judge([[row('NONE', 25)], [], []], { [ID]: ['DELIVERED', 'FAILED'] })).st;
  const again = await judge([[row('SUBMITTING', 1)], [], []], {}, { st, opts: { first: st.unsettled.first } });
  assert.equal(again.problems.length, 1);
  assert.ok(again.problems[0].title.includes('25 min'), again.problems[0].title);
  const done = await judge([[row('ACCEPTED', 1)], [], []], {}, { st, opts: { first: st.unsettled.first } });
  assert.deepEqual([done.problems, done.st.unsettled.first], [[], {}]);
});

test('#8214 through the watcher: the problem is among the pass\'s problems, at most three seats asked', async () => {
  const cfg = config({ HW_STATE: '/nonexistent/hw.json', HW_LIST_SEATS: [...SEATS, 'http://s4'].join(','), HW_DRY_RUN: '1' }, []);
  const io = standIn([[row('SUBMITTING', 25)], [row('SUBMITTING', 25)], []]);
  const full = { now: () => NOW, loadavg: async () => [1, 1, 1], identity: async () => ({ ok: true }), units: async () => ({}), minercCheck: async () => null,
    get: async (base, path, ms) => (path.startsWith('/settled') || path.startsWith('/api/round-result') ? io.get(base, path, ms) : { ok: false, why: 'stand-in' }) };
  const f = await gather(full, cfg, {}, NOW);
  assert.equal(io.calls.length, 3);
  const problems = assess(f, {}, cfg).problems.filter((p) => p.key.startsWith('unsettled'));
  assert.deepEqual(problems.map((p) => p.key), [`unsettled:${ID.slice(0, 16)}`]);
  const r = await pass(full, { ...cfg, dry: true }, {});
  assert.ok(r.problems.some((p) => p.key === `unsettled:${ID.slice(0, 16)}`));
});

test('#8214 the setting: 20 minutes unless said, 0 is off', async () => {
  assert.equal(config({ HW_STATE: '/nonexistent/hw.json' }, []).unsettled.minutes, 20);
  const cfg = config({ HW_STATE: '/nonexistent/hw.json', HW_UNSETTLED_MINUTES: '0', HW_LIST_SEATS: SEATS.join(',') }, []);
  const io = standIn([[row('SUBMITTING', 25)], [], []]);
  await gather({ loadavg: async () => [1, 1, 1], identity: async () => ({ ok: true }), units: async () => ({}), minercCheck: async () => null, get: io.get }, cfg, {}, NOW);
  assert.deepEqual(io.calls.filter((c) => c[1].startsWith('/settled')), []);
});
