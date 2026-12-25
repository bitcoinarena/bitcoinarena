// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A REPORT'S CLIENT TEXT IS SCRUBBED ONCE (kanban #6593): list() and mine() answer what they did, and a later read scrubs only a kept event it has
// not scrubbed, or one the full store could not keep. Work is counted, not timed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { eventId } from '../src/nostr-relay.js';
import { openFeedbackStore, HTTP_AUTH_KIND } from '../src/feedback-store.js';

const hex = (b) => Buffer.from(b).toString('hex');
const secret = new Uint8Array(32).fill(7);
const pubkey = hex(schnorr.getPublicKey(secret));
const URL_MINE = 'https://example.org/feedback/mine';
let signs = 0;
const signIn = () => { const e = { pubkey, created_at: Math.floor(Date.now() / 1000), kind: HTTP_AUTH_KIND, tags: [['u', URL_MINE], ['method', 'GET'], ['n', String(++signs)]], content: '' };
  e.id = eventId(e); e.sig = hex(schnorr.sign(Buffer.from(e.id, 'hex'), secret)); return e; };

const kept = (body) => JSON.stringify({ content: JSON.stringify(body), tags: [] });
const idOf = (n) => n.toString(16).padStart(64, '0');

/** A store on a file, and a second handle that writes a report's kept event as it stands (take() would tidy the odd ones away). */
function open(opts) {
  const dir = mkdtempSync(join(tmpdir(), 'fb-debug-'));
  const file = join(dir, 'feedback.db');
  const store = openFeedbackStore(file, opts);
  const db = new DatabaseSync(file);
  const ins = db.prepare('INSERT INTO reports (id, pubkey, type, signed_at, received_ms, happened, expected, event, number) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  const set = db.prepare('UPDATE reports SET event = ? WHERE id = ?');
  return { store, put: (n, event) => ins.run(idOf(n), pubkey, 'bug', 1, 1000 + n, 'what happened', 'what was expected', event, n),
    change: (n, event) => set.run(event, idOf(n)),
    done: () => { db.close(); store.close(); rmSync(dir, { recursive: true, force: true }); } };
}

/** What `read` answered, and the numbers of the reports whose client text it scrubbed: a scrub replaces on a string that holds the report's mark. */
function scrubsIn(read) {
  const real = String.prototype.replace;
  const seen = new Set();
  String.prototype.replace = function (...args) {
    const mark = /report-(\d+)-text/.exec(String(this));
    if (mark) seen.add(Number(mark[1]));
    return real.apply(this, args);
  };
  try { const out = read(); return { out, scrubbed: [...seen].sort((a, b) => a - b) }; }
  finally { String.prototype.replace = real; }
}
const debugs = (rows) => Object.fromEntries(rows.map((r) => [r.number, r.debug]));
const mine = (store) => { const out = store.mine(signIn(), { url: URL_MINE }); assert.equal(out.ok, true, out.why); return out.reports; };

const HEX = 'ab'.repeat(32);
const LONG = `report-10-text ${'qq '.repeat(23000)}`;
const CASES = [
  [1, kept({ debug: 'report-1-text tick 12 hp 80' }), 'report-1-text tick 12 hp 80'],
  [2, kept({ debug: `report-2-text key ${HEX} end` }), 'report-2-text key [removed] end'],
  [3, kept({ happened: 'no debug at all' }), null],
  [4, kept({ debug: '' }), null],
  [5, kept({ debug: 0 }), null],
  [6, kept({ debug: 5 }), '5'],
  [7, kept({ debug: ['report-7-text', HEX] }), 'report-7-text,[removed]'],
  [8, kept({ debug: { a: 1 } }), '[object Object]'],
  [9, kept({ debug: { toString: 1, valueOf: 1 } }), null],
  [10, kept({ debug: LONG }), LONG.slice(0, 60000)],
  [11, JSON.stringify({ content: 'not JSON', tags: [] }), null],
  [12, JSON.stringify({ content: 'null', tags: [] }), null],
  [13, '{broken', null],
  [14, 'null', null],
];

test('list() and mine() answer the same for odd, broken, long and missing debug, and scrub each text once', () => {
  const f = open();
  try {
    for (const [n, event] of CASES) f.put(n, event);
    const want = Object.fromEntries(CASES.map(([n, , debug]) => [n, debug]));
    const first = scrubsIn(() => f.store.list());
    assert.deepEqual(debugs(first.out), want);
    assert.deepEqual(first.scrubbed, [1, 2, 7, 10], 'the first read scrubs the texts that are there');
    const again = scrubsIn(() => [f.store.list(), mine(f.store), f.store.report(idOf(2))]);
    const [list, own, one] = again.out;
    assert.deepEqual(again.scrubbed, [], 'no later read scrubs again');
    assert.equal(JSON.stringify(list), JSON.stringify(first.out));
    assert.equal(JSON.stringify(own), JSON.stringify(first.out));
    assert.equal(one.debug, want[2]);
  } finally { f.done(); }
});

test('a report whose kept event changed is scrubbed again, and the old text is not answered', () => {
  const f = open();
  try {
    f.put(1, kept({ debug: 'report-1-text before' }));
    assert.equal(mine(f.store)[0].debug, 'report-1-text before');
    f.change(1, kept({ debug: `report-1-text after ${HEX}` }));
    const read = scrubsIn(() => mine(f.store));
    assert.equal(read.out[0].debug, 'report-1-text after [removed]');
    assert.deepEqual(read.scrubbed, [1]);
    f.change(1, kept({ happened: 'the debug is gone' }));
    assert.equal(mine(f.store)[0].debug, null);
  } finally { f.done(); }
});

test('a scrub that throws answers no text, never the unscrubbed one, and the next read scrubs', () => {
  const f = open();
  try {
    f.put(1, kept({ debug: `report-1-text key ${HEX}` }));
    const real = String.prototype.replace;
    let threw = 0, out;
    String.prototype.replace = function (...args) {
      if (String(this).includes('report-1-text')) { threw++; throw new RangeError('out of memory'); }
      return real.apply(this, args);
    };
    try { out = f.store.list(); } finally { String.prototype.replace = real; }
    assert.ok(threw > 0, 'the scrub ran and threw');
    assert.equal(out[0].debug, null);
    assert.equal(f.store.list()[0].debug, 'report-1-text key [removed]');
  } finally { f.done(); }
});

test('what is kept is bounded in characters: a text that does not fit is scrubbed at every read, a changed one gives its room back', () => {
  const text = (n, word) => `report-${n}-text ${word} ${'qq '.repeat(1300)}`;
  const f = open({ debugKeptMost: 10000 });
  try {
    for (const n of [1, 2, 3, 4]) f.put(n, kept({ debug: text(n, 'one') }));
    const first = scrubsIn(() => f.store.list());
    assert.deepEqual(first.scrubbed, [1, 2, 3, 4]);
    const second = scrubsIn(() => f.store.list());
    assert.deepEqual(second.scrubbed, [1, 2], 'two texts fit: the newest two, as the list reads them');
    assert.equal(JSON.stringify(second.out), JSON.stringify(first.out));
    f.change(4, kept({ debug: text(4, 'two') }));
    assert.deepEqual(scrubsIn(() => f.store.list()).scrubbed, [1, 2, 4]);
    assert.deepEqual(scrubsIn(() => f.store.list()).scrubbed, [1, 2], 'the new text of report 4 is kept in the old one\'s room');
  } finally { f.done(); }
});
