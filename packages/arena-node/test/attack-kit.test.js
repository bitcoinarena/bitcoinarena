// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// EVERY CASE OF THE ATTACK KIT CATCHES ITS FAULT (kanban #7571): a made-up store where a seat says names, each case green on it as it is and red
// with the one guard taken away that the case is there for.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lateCases, sizeCases, voiceCases } from './attack-kit.js';

const SEATS = [0, 1, 2, 3, 4, 5, 6];
const said = (from, n = 0) => ({ by: String(from), names: [n ? `a${n}` : 'a'], note: `v${n}` });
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
    if (!Array.isArray(msg.names)) return;
    const by = text(msg.by), note = text(msg.note), names = msg.names.map(text);
    if ((has('the cap counts different rows') ? new Set(names).size : names.length) > rows && !has('no row cap')) return;
    if (![by, note, ...names].every(short)) return;
    const who = has('a seat for each address') ? `${from}/${address}` : String(from);
    const key = `${who} ${JSON.stringify([by, names, note])}`, again = memory.seen.has(key);
    if (again && !has('a repeat is read again') && !has('a tally of messages')) return;
    if (!again) {
      const tried = memory.tried.get(who) || 0;
      if (tried >= 2 && !has('no cap for a sender')) return;
      memory.tried.set(who, tried + 1);
      memory.seen.add(key);
    }
    checks++; reads += names.length; bytes += by.length + note.length + names.join('').length;
    if (by !== String(from)) return;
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
    'too many rows in names': 'no row cap',
    'equal rows in names': 'the cap counts different rows',
    'a long text in by': 'no text cap', 'a long text in names.0': 'no text cap', 'a long text in note': 'no text cap',
    'a run of escapes in by': 'no text cap', 'a run of escapes in names.0': 'no text cap', 'a run of escapes in note': 'no text cap',
    'a run of short lines in by': 'no text cap', 'a run of short lines in names.0': 'no text cap', 'a run of short lines in note': 'no text cap',
    'deep nesting in by': 'a list is read as its text', 'deep nesting in names': 'a list is read as its text',
    'deep nesting in names.0': 'a list is read as its text', 'deep nesting in note': 'a list is read as its text',
    'the same message again and again': 'a repeat is read again',
    'a wrong one each time': 'no cap for a sender',
    'another honest one each time': 'no cap for a sender',
  },
  voices: {
    'one liar': 'one word stands',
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
async function catches(run, fault) {
  planted = null;
  await run();
  planted = fault;
  await assert.rejects(run(), { code: 'ERR_ASSERTION' }, `green with ${fault}`);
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
test('a world that takes nothing fails every family instead of passing it', async () => {
  const deaf = () => ({ hand() {}, read: () => [], work: () => ({ checks: 0 }) });
  for (const c of [sizeCases({ world: deaf, say: said, budget: { checks: 1 } })[1], voiceCases({ world: deaf, say: said, seats: SEATS })[0], lateCases({ world: deaf, say: said, seats: SEATS })[0]]) {
    await assert.rejects(c.run(), /changes? nothing|change nothing/, c.name);
  }
});
test('a budget for work the world does not report is refused', async () => {
  planted = null; view = 'counts';
  const c = sizeCases({ world: store, say: said, budget: { verifies: 1 }, rows: 8 }).find((x) => x.name === 'size: the same message again and again');
  await assert.rejects(c.run(), /reports no verifies/);
});
