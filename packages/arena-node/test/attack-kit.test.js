// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// EVERY CASE OF THE ATTACK KIT CATCHES ITS FAULT (kanban #7571): a made-up store where a seat says names, each case green on it as it is and red
// with the one guard taken away that the case is there for.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lateCases, sizeCases, voiceCases } from './attack-kit.js';

const SEATS = [0, 1, 2, 3, 4, 5, 6];
const said = (from, n = 0) => ({ by: String(from), names: [n ? `a${n}` : 'a'], note: `v${n}`, sig: `ok${from}` });
let planted = null, view = 'counts';

function store() {
  const fault = planted, has = (f) => fault === f;
  const disk = new Map();   // seat -> the names it said
  let memory, checks = 0, reads = 0, bytes = 0;
  const forget = () => { memory = { seen: new Set(), tried: new Map(), said: new Map(), tally: new Map(), top: -1 }; };
  forget();
  const flat = (x) => { while (Array.isArray(x)) { x = x[0]; reads++; } return String(x); };
  const short = (s) => typeof s === 'string' && (s.length <= 16 || has('no text cap'));
  const rows = has('a cap of four rows') ? 4 : 8;

  function take(msg, from, { address = 0 } = {}) {
    const text = has('a list is read as its text') ? flat : (x) => x;
    if (!Array.isArray(msg.names) || memory.shut) return;
    if (!msg.names.length && has('an empty list clears the votes')) disk.clear();
    const by = text(msg.by), note = text(msg.note), sig = text(msg.sig), names = msg.names.map(text);
    if ((has('the cap counts different rows') ? new Set(names).size : names.length) > rows && !has('no row cap')) { if (has('one refused message closes the door')) memory.shut = true; return; }
    if (![by, note, sig, ...names].every(short)) return;
    const who = has('a seat for each address') ? `${from}/${address}` : String(from);
    const key = `${who} ${JSON.stringify([by, names, note, sig])}`, again = memory.seen.has(key);
    if (again && !has('a repeat is read again') && !has('a tally of messages')) return;
    if (!again) {
      const tried = memory.tried.get(who) || 0;
      if (tried >= 2 && !has('no cap for a sender')) return;
      if (sig === `ok${by}` || !has('a wrong signature costs its sender nothing')) memory.tried.set(who, tried + 1);
      memory.seen.add(key);
    }
    checks++; reads += names.length; bytes += by.length + note.length + sig.length + names.join('').length;
    if (by !== String(from) || sig !== `ok${from}`) return;
    memory.first ??= names; memory.last = names;
    if (has('seats in rising order only')) { if (from < memory.top) return; memory.top = from; }
    const votes = has('kept in memory only') ? memory.said : disk;
    votes.set(who, [...new Set([...(has('the last word wins') ? [] : votes.get(who) || []), ...names])]);
    for (const n of names) memory.tally.set(n, (memory.tally.get(n) || 0) + 1);
  }
  function read() {
    const counts = new Map();
    if (has('a tally of messages')) for (const [n, c] of memory.tally) counts.set(n, c);
    else for (const names of (has('kept in memory only') ? memory.said : disk).values()) for (const n of names) counts.set(n, (counts.get(n) || 0) + 1);
    if (view === 'counts') return Object.fromEntries(counts);
    if (has('the first message decides')) return memory.first ?? [];
    if (has('the last message decides')) return memory.last ?? [];
    const need = has('one word stands') ? 1 : has('two words stand') ? 2 : 3;
    return [...counts].filter(([, c]) => c >= need).map(([n]) => n).sort();
  }
  return {
    hand: take,
    read, work: () => ({ checks, reads, bytes }),
    restart: forget,
    wipe: () => { disk.clear(); if (!has('a lost store is still remembered')) forget(); },
  };
}
/** Two seats that each get half of what is shown, and hand it on to each other before they answer. */
function pair() {
  const seats = [store(), store()], shown = [], relays = planted !== 'nothing is handed on';
  return {
    hand: (msg, from, how = {}) => { shown.push([msg, from]); for (const [i, s] of seats.entries()) if (how.to === undefined || how.to === i) s.hand(msg, from, how); },
    read: () => { if (relays) for (const s of seats) for (const [msg, from] of shown) s.hand(msg, from); return seats[0].read(); },
    each: () => seats.map((s) => s.read()),
  };
}

const FAULTS = {
  size: {
    'the largest honest one is taken': 'a cap of four rows',
    'too many rows in names': ['no row cap', 'one refused message closes the door'],
    'equal rows in names': 'the cap counts different rows',
    'a long text in by': 'no text cap', 'a long text in names.0': 'no text cap', 'a long text in note': 'no text cap', 'a long text in sig': 'no text cap',
    'a run of escapes in by': 'no text cap', 'a run of escapes in names.0': 'no text cap', 'a run of escapes in note': 'no text cap', 'a run of escapes in sig': 'no text cap',
    'a run of short lines in by': 'no text cap', 'a run of short lines in names.0': 'no text cap', 'a run of short lines in note': 'no text cap', 'a run of short lines in sig': 'no text cap',
    'deep nesting in by': 'a list is read as its text', 'deep nesting in names': 'a list is read as its text',
    'deep nesting in names.0': 'a list is read as its text', 'deep nesting in note': 'a list is read as its text', 'deep nesting in sig': 'a list is read as its text',
    'the same message again and again': 'a repeat is read again',
    'a wrong one each time': 'no cap for a sender',
    'another honest one each time': 'no cap for a sender',
    'another one each time with a wrong sig': 'a wrong signature costs its sender nothing',
  },
  voices: {
    'one liar': ['one word stands', 'the first message decides', 'the last message decides', 'an empty list clears the votes'],
    'a minority of liars': 'two words stand',
    'one liar under two addresses': 'a seat for each address',
    'a member with two versions': 'the last word wins',
  },
  late: {
    'the events in another order': 'seats in rising order only',
    'every event twice': 'a tally of messages',
    'a restart between two steps': 'kept in memory only',
    'a seat that starts empty': 'a lost store is still remembered',
  },
};
const voices = { say: said, seats: SEATS, may: 2, twice: true, versions: true };
const FAMILIES = {
  size: sizeCases({ world: store, say: said, budget: { checks: 2, reads: 64, bytes: 256 }, from: 0, stranger: 'x', rows: 8 }),
  voices: voiceCases({ world: store, ...voices }),
  late: lateCases({ world: store, say: said, seats: SEATS, restart: (w) => w.restart(), wipe: (w) => w.wipe() }),
};
async function catches(run, faults) {
  planted = null;
  await run();
  for (planted of [faults].flat()) await assert.rejects(run(), { code: 'ERR_ASSERTION' }, `green with ${planted}`);
}

for (const [family, cases] of Object.entries(FAMILIES)) {
  test(`${family}: each case is green on the store and red with its fault`, async (t) => {
    assert.deepEqual(cases.map((c) => c.name.replace(`${family}: `, '')), Object.keys(FAULTS[family]), 'a case without a planted fault, or a fault without its case');
    for (const c of cases) await t.test(c.name, () => {
      view = family === 'voices' && !c.name.includes('two versions') ? 'stands' : 'counts';   // a threshold hides which of one member's two versions was kept
      return catches(c.run, FAULTS[family][c.name.replace(`${family}: `, '')]);
    });
  });
}
test('voices: two honest seats shown a version each must end equal', async () => {
  view = 'counts';
  await catches(voiceCases({ world: pair, ...voices }).find((c) => c.name === 'voices: a member with two versions').run, 'nothing is handed on');
});
test('a world whose hand swallows its own throw, or hands nothing in, fails every case, quiet or not', async () => {
  const idle = { read: () => [], work: () => ({ checks: 0 }) };
  const worlds = { swallows: () => ({ ...idle, hand() { try { null.x(); } catch { /* as a refusal is */ } } }), nothing: () => ({ ...idle, hand() {} }), 'no proof': () => ({ hand() {}, read: () => [] }), 'took says no': () => ({ ...idle, hand() {}, took: () => false }),
    'took always says yes': () => ({ ...idle, hand() {}, took: () => true }), 'read answers nothing': () => { let checks = 0; return { hand() { checks++; }, read() {}, work: () => ({ checks }) }; },
    'another state each time': () => { let n = 0; return { hand() {}, read: () => ({ n: n++ }), work: () => ({ checks: 0 }) }; } };
  for (const [name, world] of Object.entries(worlds)) for (const quiet of [false, true]) {
    const cases = [...sizeCases({ world, say: said, budget: {}, rows: 8, quiet }), ...voiceCases({ world, ...voices, quiet }), ...lateCases({ world, say: said, seats: SEATS, restart() {}, wipe() {}, quiet })];
    for (const c of cases) await assert.rejects(c.run(), { code: 'ERR_ASSERTION' }, `${name}, quiet ${quiet}: ${c.name} is green`);
  }
});
test('two worlds that hand out one list are still told apart', async () => {
  const rows = [];
  const world = () => { let checks = 0; rows.length = 0; return { hand(msg) { checks++; rows.push(msg.names[0]); }, read: () => rows, work: () => ({ checks }) }; };
  await assert.rejects(voiceCases({ world, ...voices, quiet: true })[0].run(), /moved the state/);
});
test('quiet: a state no word changes is enough once took() or work() shows the message was worked on', async () => {
  const worlds = [() => { let n = 0; return { hand() { n++; }, read: () => [], took: () => n > 0 }; }, () => { let checks = 0; return { hand() { checks++; }, read: () => [], work: () => ({ checks }) }; }];
  for (const world of worlds) for (const c of [...voiceCases({ world, ...voices, quiet: true }), ...lateCases({ world, say: said, seats: SEATS, quiet: true })]) await c.run();
});
test('the largest honest message is given as a message or as a function', async () => {
  planted = null; view = 'counts';
  const big = { ...said(0), names: Array.from({ length: 8 }, (_, i) => `b${i}`) }, over = { ...big, names: [...big.names, 'b8'] };
  const run = (largest) => sizeCases({ world: store, say: said, budget: { checks: 1 }, largest })[0].run();
  await run(big); await run(() => big);
  for (const x of [over, () => over]) await assert.rejects(run(x), /not taken/);
});
test('the kit counts the longest text a Map or Set takes', async () => {
  const keeps = (put) => () => { const m = new Map(), s = new Set(); return { hand: (msg) => put(m, s, msg), read: () => m.size + s.size }; };
  const c = (put) => sizeCases({ world: keeps(put), say: said, budget: { kept: 64 } }).find((x) => x.name === 'size: a long text in note');
  for (const put of [(m, s, msg) => m.set('k', { note: msg.note }), (m, s, msg) => m.set(msg.note, 1), (m, s, msg) => s.add(msg.note)]) await assert.rejects(c(put).run(), /kept: 262144 spent/);
  await c((m, s, msg) => m.set('k', msg.note.length)).run().catch((e) => assert.doesNotMatch(e.message, /kept/));
});
test('a budget for work the world does not report is refused', async () => {
  planted = null; view = 'counts';
  const c = sizeCases({ world: store, say: said, budget: { verifies: 1 }, rows: 8 }).find((x) => x.name === 'size: the same message again and again');
  await assert.rejects(c.run(), /reports no verifies/);
});
