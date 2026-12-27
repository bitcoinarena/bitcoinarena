// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AN EMPTY CENSUS READ IS UNKNOWN, NOT MISSING (kanban #5524, measured 2026-12-18: seat 1 refused 36 and seat 2 20 Up/Down handouts in an hour,
// "no reserve key - the census this seat reads names no guardian seats for it (federations named: none)"): the #803 pause took a null key read
// while censusNow() was momentarily not ok for "this federation has no reserve key" and refused every order of the market for a minute.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { reserveRefusalGate } from '../src/reserve-refusal-gate.js';

const A = '337ae01a'.padEnd(64, '0');
const KEY = Uint8Array.from([2, 0xef, 0xa7, 0x60]);
const tick = () => new Promise((r) => setImmediate(r));

const world = () => {
  const w = { t: 1_000_000, named: true, key: KEY, kept: KEY, asks: 0 };
  w.gate = reserveRefusalGate({ keyFor: async () => { w.asks += 1; return w.key; }, censusNamesAny: () => w.named, keptKey: () => w.kept, now: () => w.t });
  return w;
};

test('#5524 a null key read while the census names no federation at all does not pause a market whose key is kept', async () => {
  const w = world();
  assert.equal(w.gate.refusal(A), false, 'not asked yet: not refused (#803)');
  await tick();
  assert.equal(w.gate.refusal(A), false, 'the key stands');
  // the census read is momentarily empty: reserveKeyFor answers null
  w.named = false; w.key = null; w.t += 61000;
  w.gate.refusal(A); await tick();
  assert.equal(w.gate.refusal(A), false, 'an empty census read is unknown, not missing');
  assert.equal(w.gate.stateOf(A).missing, false);
  assert.equal(w.gate.stateOf(A).unknown, true);
});

test('#5524 while unknown the federation is asked again after 10 s, not a minute; a read that names it again settles it', async () => {
  const w = world();
  w.named = false; w.key = null;
  w.gate.refusal(A); await tick();
  const asked = w.asks;
  w.t += 5000; w.gate.refusal(A); await tick();
  assert.equal(w.asks, asked, 'not before 10 s');
  w.t += 6000; w.named = true; w.key = KEY; w.gate.refusal(A); await tick();
  assert.equal(w.asks, asked + 1, 'asked again 11 s later');
  assert.deepEqual([w.gate.stateOf(A).missing, w.gate.stateOf(A).unknown], [false, false]);
});

test('#5524 a federation the census names with no key found is still refused (#803), also through a later empty read with no kept key', async () => {
  const w = world();
  w.key = null; w.kept = null;
  w.gate.refusal(A); await tick();
  assert.equal(w.gate.refusal(A), true, 'named, no key: paused as before');
  w.named = false; w.t += 61000; w.gate.refusal(A); await tick();
  assert.equal(w.gate.refusal(A), true, 'an empty read keeps the state it had, and no key is kept');
  w.kept = KEY;
  assert.equal(w.gate.refusal(A), false, 'unknown with a kept key: not refused');
  w.named = true; w.kept = null; w.t += 11000; w.gate.refusal(A); await tick();
  assert.equal(w.gate.refusal(A), true, 'the census names it again and no key is found: paused');
  w.key = KEY; w.t += 61000; w.gate.refusal(A); await tick();
  assert.equal(w.gate.refusal(A), false, 'the key stands: open again by itself');
});

test('#5524 server.js: the pause goes through the gate, and an empty census read lets go of no kept key', () => {
  const src = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
  assert.match(src, /reserveRefusalGate\(\{ keyFor: \(fed\) => \(reserveKeyGiven \? reserveKeyGiven\(fed\) : reserveKeyFor\(fed\)\), censusNamesAny: \(\) => !!reserveKeyGiven \|\| Object\.keys\(reserveGuardians\(\)\)\.length > 0/);
  assert.match(src, /return reserveGate\.refusal\(fed\) \? `paused: this market pays the protocol reserve/);
  assert.doesNotMatch(src, /reserveMissing/);
  assert.match(src, /dropMoved\(\(f\) => \(guards\[f\] \? reserveEpochOf\(f, guards\[f\]\) : \(namesAny \? 'none' : null\)\)\)/);
});
