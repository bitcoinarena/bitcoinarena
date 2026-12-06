// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// "ARRIVING" THAT NEVER ENDS, ITS ETA MOVING ON (kanban #3779, feedback #508, UI 760): twenty minutes after a Move of 100 sat into b18947f0 the
// lobby still read "100 arriving - merging in 100 sat from this browser's other tab - expected by 19:56 UTC" at 19:55Z. The merge pass noted its
// reason for every kept copy before receiving it - also one another tab's receive held, which this pass receives nothing of - and each note
// reset "since" and the ETA to now + 30 s. Here: index.html's ARENA_NOTE_ARRIVING / ARENA_NOTE_MERGE_ARRIVING / ARENA_ARRIVING_LINE, run as written.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pageFunction } from './page-script.js';

const PAGE = new URL('../../../src/arena-ui/index.html', import.meta.url);
const HTML = readFileSync(PAGE, 'utf8');
const FED = 'b18947f0'.padEnd(64, '0');

function page(start) {
  const store = new Map();
  const vault = () => ({ getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) });
  const a = HTML.indexOf("      const ARRIVING_KEY = 'arena.arriving';");
  const b = HTML.indexOf('      window.ARENA_ORDER_TIMES = window.ARENA_ORDER_TIMES || new Map();', a);
  const window = { ARENA_MONEY_ALERT: { creditedHas: () => false, credited: () => {} } };
  let now = start;
  const FakeDate = class extends Date { static now() { return now; } };
  pageFunction(PAGE, ['window', 'vault', 'Date'], [HTML.slice(a, b)], '')(window, vault, FakeDate);
  return { window, at: (ms) => { now = ms; }, store };
}
const T = Date.UTC(2025, 10, 25, 19, 35, 0);
const kept = (extra = {}) => ({ v: 3, state: 'kept', kind: 'merge', msat: '100000', from: '9a1c33d0 (another tab)', fromKey: '9a1c33d0'.padEnd(16, '0'), fed: FED, ...extra });
const part = { federation: FED, sats: 100, arriving: 100 };

test('#3779: the merge pass noting the same kept copy again does not move its ETA - twenty minutes on, the line says it is late', () => {
  const p = page(T);
  // the merge pass's note (before #3779 it was written inline: ARENA_NOTE_ARRIVING with the same words, on every pass)
  const note = (rec) => (p.window.ARENA_NOTE_MERGE_ARRIVING ? p.window.ARENA_NOTE_MERGE_ARRIVING(FED, rec)
    : p.window.ARENA_NOTE_ARRIVING(FED, 'merging in 100 sat from this browser\'s other tab', 30000));
  note(kept());
  assert.equal(p.window.ARENA_ARRIVING_LINE([part]), '100 sat arriving: merging in 100 sat from this browser\'s other tab · expected by 19:35 UTC');
  // pass after pass, the same copy noted again
  for (let m = 1; m <= 20; m++) { p.at(T + m * 60000); note(kept()); p.window.ARENA_ARRIVING_LINE([part]); }
  const line = p.window.ARENA_ARRIVING_LINE([part]);
  assert.doesNotMatch(line, /expected by 19:55 UTC/, 'the ETA moved on with every pass');
  assert.match(line, /late: expected by 19:35 UTC, arriving since 20 min - the federation b18947f0 has not issued them yet$/);
});

test('#3779: a kept copy another tab\'s receive holds is not noted as merging in here', () => {
  const p = page(T);
  assert.equal(p.window.ARENA_NOTE_MERGE_ARRIVING(FED, kept({ receivingAtMs: T - 60000 })), false);
  assert.equal(p.store.get('arena.arriving'), undefined, 'noted as "merging in" though this pass receives nothing of it');
  // a claim older than five minutes is a closed tab's: this pass takes it over, and says so
  assert.equal(p.window.ARENA_NOTE_MERGE_ARRIVING(FED, kept({ receivingAtMs: T - 6 * 60000 })), true);
  // a refused copy is evidence, never "merging in"
  const q = page(T);
  assert.equal(q.window.ARENA_NOTE_MERGE_ARRIVING(FED, kept({ state: 'refused' })), false);
  assert.equal(q.store.get('arena.arriving'), undefined);
});

test('#3779: once the money landed, the same reason later is a new arrival with its own times; another reason replaces it', () => {
  const p = page(T);
  p.window.ARENA_NOTE_MERGE_ARRIVING(FED, kept());
  p.window.ARENA_ARRIVING_LINE([part]);
  p.at(T + 60000);
  assert.equal(p.window.ARENA_ARRIVING_LINE([{ federation: FED, sats: 200, arriving: 0 }]), '', 'landed');
  p.at(T + 3600000);
  p.window.ARENA_NOTE_MERGE_ARRIVING(FED, kept());
  assert.match(p.window.ARENA_ARRIVING_LINE([part]), /merging in 100 sat from this browser's other tab · expected by 20:35 UTC$/);
  p.at(T + 3600000 + 10000);
  p.window.ARENA_NOTE_ARRIVING(FED, 'exchanged in from federation 337ae01a', 30000);
  assert.match(p.window.ARENA_ARRIVING_LINE([part]), /^100 sat arriving: exchanged in from federation 337ae01a · expected by 20:35 UTC$/);
});
