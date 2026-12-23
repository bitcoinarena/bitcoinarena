// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6095: the health watcher reads attestShortfalls from every seat's GET /duty and alerts each short round once, naming the
// seats that owed a word.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { config, pass, appName } from '../tools/health-watcher.mjs';

const NOW = Date.UTC(2026, 11, 22, 12, 5, 50);
const CFG = config({ HW_STATE: '/nonexistent/hw.json' }, []);
const SEATS = [...CFG.testHost, ...CFG.mac];
const keyOf = (i) => String(i + 10).repeat(32);
const STRANGER = 'ee'.repeat(32);
const entry = (over = {}) => ({ round: 'ab'.repeat(32), game: 'btc-updown-15m', held: 3, needed: 5, endedAtMs: NOW - 11 * 60000,
  owed: [keyOf(2), keyOf(8), STRANGER], ...over });

// `lists`: seat index -> its attestShortfalls; every other seat answers /duty without the field
function world(lists) {
  const w = { now: NOW, lists, posts: [] };
  w.io = {
    now: () => w.now,
    loadavg: async () => [1, 1, 1],
    identity: async (base) => ({ ok: true, key: keyOf(SEATS.indexOf(base)) }),
    get: async (base, path) => {
      if (path === '/duty') { const l = w.lists[SEATS.indexOf(base)]; return { ok: true, body: { days: [], ...(l ? { attestShortfalls: l } : {}) } }; }
      if (path === '/rounds?next=8') return { ok: true, body: { games: [], rounds: [] } };
      if (path === '/pending') return { ok: true, body: { tip: w.now, txs: [] } };
      return { ok: false, why: 'HTTP 404' };
    },
    units: async () => ({}),
    post: async (text) => { w.posts.push(text); },
  };
  return w;
}
const run = async (w, state) => { const r = await pass(w.io, CFG, state); w.now += 180000; return r.state; };

test('#6095 one alert per short round: names the owing seats, not again on the next pass or after a restart, never resolved', async () => {
  // seat 4 (no duty seat) lists it; seat 5 could not reach seat 3, seat 4 could
  const w = world({ 3: [entry()], 4: [entry({ held: 2, owed: [keyOf(2), keyOf(8), keyOf(3), STRANGER] })] });
  let st = await run(w, {});
  assert.equal(w.posts.length, 1, w.posts.join('\n---\n'));
  assert.equal(w.posts[0], [
    '[health-watcher] #6095 @owner PROBLEM: round abababab (Up/Down) VOID: 3 of 5 attestor words',
    '• no word from: seat 3, second-host seat 2, node eeeeeeee',
    'Tried: nothing (read-only)',
    'Needs: the [attest] lines of those seats read, see #6095'].join('\n'));
  st = await run(w, st);
  st = await run(w, JSON.parse(JSON.stringify(st)));
  // the round leaves the list of 20
  w.lists = { 3: [] };
  for (let i = 0; i < 4; i++) st = await run(w, st);
  w.now += 2 * 3600000;
  w.lists = { 3: [entry()] };
  st = await run(w, st);
  assert.equal(w.posts.length, 1, w.posts.join('\n---\n'));
});

test('#6095 a failed post is tried again; an old round and a malformed entry raise nothing', async () => {
  const w = world({ 0: [entry(), entry({ round: 'cd'.repeat(32), endedAtMs: NOW - 9 * 24 * 3600000 }), entry({ round: 'no', held: '@owner' }), null] });
  const post = w.io.post;
  w.io.post = async () => { throw new Error('chat HTTP 502'); };
  const st = await run(w, {});
  w.io.post = post;
  await run(w, st);
  assert.equal(w.posts.length, 1, w.posts.join('\n---\n'));
  assert.match(w.posts[0], /round abababab/);
});

const hexOf = (n) => n.toString(16).padStart(2, '0').repeat(32);

test('#6095 rounds that are new in one pass make one message, also after a lost state file', async () => {
  const list = (from) => Array.from({ length: 20 }, (_, i) => entry({ round: hexOf(from + i), endedAtMs: NOW - (from + i) * 60000 - 11 * 60000 }));
  const w = world({ 0: list(1), 1: list(21) });
  let st = await run(w, {});
  st = await run(w, st);
  assert.equal(w.posts.length, 1, w.posts.join('\n---\n'));
  const lines = w.posts[0].split('\n');
  assert.equal(lines[0], '[health-watcher] #6095 @owner PROBLEM: 40 rounds VOID short of attestor words');
  assert.equal(lines[1], '• 01010101 (Up/Down) 3 of 5, no word from: seat 3, second-host seat 2, node eeeeeeee');
  assert.equal(lines[21], '• and 20 more rounds, in GET /duty of the seats');
  await run(w, {});
  assert.equal(w.posts.length, 2);
});

test('#6095 seats not reached are named apart, and a seat one list heard from owes nothing', async () => {
  const w = world({
    0: [entry({ held: 2, owed: [keyOf(2), keyOf(8)], unknown: [keyOf(3), keyOf(4)] })],
    1: [entry({ held: 2, owed: [keyOf(2), keyOf(3)], unknown: [keyOf(4)] })],
  });
  await run(w, {});
  assert.deepEqual(w.posts[0].split('\n').slice(0, 3), [
    '[health-watcher] #6095 @owner PROBLEM: round abababab (Up/Down) VOID: 2 of 5 attestor words seen',
    '• no word from: seat 3, seat 4',
    '• not reached: seat 5']);
});

test('#6095 lists that share no owing seat say so', async () => {
  const w = world({ 0: [entry({ held: 4, owed: [keyOf(2)] })], 1: [entry({ held: 4, owed: [keyOf(8)] })] });
  await run(w, {});
  assert.equal(w.posts[0].split('\n')[1], '• no seat lacks a word in every list');
});

test('#6095 entries of the wrong shape raise nothing and do not stop the pass', async () => {
  const bad = [
    entry({ round: [hexOf(1)] }), entry({ round: hexOf(2), owed: [[keyOf(2)]] }), entry({ round: hexOf(3), held: 9 }),
    entry({ round: hexOf(4), held: 5 }), entry({ round: hexOf(5), held: 0, needed: 0 }), entry({ round: hexOf(6), endedAtMs: NOW + 3600000 }),
  ];
  const w = world({ 0: [...bad, entry({ round: hexOf(7), game: { toString: 1 } })] });
  await run(w, {});
  assert.equal(w.posts.length, 1, w.posts.join('\n---\n'));
  assert.match(w.posts[0], /PROBLEM: round 07070707 \(\) VOID: 3 of 5 attestor words\n/);
  assert.deepEqual(['constructor', 'toString', '__proto__', 'nextblock'].map(appName), ['constructor', 'toString', '__proto__', 'Next Block']);
});

test('#6095 a round with no seat heard without a word blames none: it names those not reached', async () => {
  const w = world({ 0: [entry({ held: 4, owed: [], unknown: [keyOf(3), keyOf(4), keyOf(5)] })] });
  await run(w, {});
  assert.deepEqual(w.posts.map((p) => p.split('\n').slice(0, 3)), [[
    '[health-watcher] #6095 @owner PROBLEM: round abababab (Up/Down) VOID: 4 of 5 attestor words seen',
    '• not reached: seat 4, seat 5, seat 6',
    'Tried: nothing (read-only)']]);
});

const lateEntry = (over = {}) => entry({ held: 5, owed: [], unknown: [], late: true, ...over });

test('#6169 a round signed late is said, naming no seat', async () => {
  const w = world({ 0: [lateEntry({ held: 6 })] });
  await run(w, {});
  assert.deepEqual(w.posts.map((p) => p.split('\n').slice(0, 3)), [[
    '[health-watcher] #6095 @owner PROBLEM: round abababab (Up/Down) VOID: 6 words agree now (5 needed), signed late, or not gathered in time',
    '• signed late, or not gathered in time: no seat is named',
    'Tried: nothing (read-only)']]);
});

test('#6169 one list says late, another short: the short count and names stay', async () => {
  const short = () => entry({ held: 4, owed: [keyOf(5)] });
  for (const lists of [{ 0: [lateEntry()], 1: [short()] }, { 0: [short()], 1: [lateEntry()] }, { 0: [short()], 1: [lateEntry()], 2: [short()] }]) {
    const w = world(lists);
    await run(w, {});
    assert.deepEqual(w.posts.map((p) => p.split('\n').slice(0, 3)), [[
      '[health-watcher] #6095 @owner PROBLEM: round abababab (Up/Down) VOID: 4 of 5 attestor words',
      '• no word from: seat 6',
      '• another list saw 5 agree later']]);
  }
});

test('#6169 a market with a source of its own is not said to have been signed late', async () => {
  const w = world({ 0: [lateEntry({ sourced: true })] });
  await run(w, {});
  assert.match(w.posts[0], /VOID: 5 words agree now \(5 needed\), its market has a source of its own\n• its market has a source of its own, which may have answered late/);
  assert.doesNotMatch(w.posts[0], /signed late/);
});

test('#6169 rounds in one message are titled by what they are', async () => {
  for (const [entries, title] of [
    [[lateEntry({ round: hexOf(1) }), lateEntry({ round: hexOf(2) })], '2 rounds VOID with attestor words signed late, or not gathered in time'],
    [[lateEntry({ round: hexOf(1) }), entry({ round: hexOf(2) })], '2 rounds VOID with no attestation in time'],
    [[lateEntry({ round: hexOf(1) }), lateEntry({ round: hexOf(2), sourced: true })], '2 rounds VOID with no attestation in time'],
  ]) {
    const w = world({ 0: entries });
    await run(w, {});
    assert.equal(w.posts[0].split('\n')[0], `[health-watcher] #6095 @owner PROBLEM: ${title}`);
  }
});

test('#6169 `late` and the count must agree; a late entry\'s names are not said', async () => {
  const w = world({ 0: [lateEntry({ round: hexOf(1), held: 4 }), entry({ round: hexOf(2), held: 5 }), lateEntry({ round: hexOf(3), owed: [keyOf(2)] })] });
  await run(w, {});
  assert.equal(w.posts.length, 1);
  assert.match(w.posts[0], /round 03030303/);
  assert.doesNotMatch(w.posts[0], /seat 3/);
});
