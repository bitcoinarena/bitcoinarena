// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4585 (audit 20 wf20 d0-collusion-installer 1): two guardians (f of 7, below the 5-of-7 threshold) that simply STAY on the old release - colluding, or two
// honest owners with auto_update=0 in arena.conf - and whose node keys sort lowest hold the staged-update queue (update-stage.js waitingBefore)
// for good: every other guardian's GET /update-stage answers "wait" forever, so no fix ever reaches the federation by auto update.
// Safe behaviour: a fellow that stays on the old release (signed ELSEWHERE, healthy) does not hold a place in the queue for ever.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { taggedHash, toHex } from '../../arena-protocol/src/hash.js';
import * as stage from '../src/update-stage.js';

const verify = (sig, m, k) => { try { return schnorr.verify(sig, m, k); } catch { return false; } };
const NOW = 1_800_000_000_000, V = '2026.2.0', OLD = '2026.1.9.24', NONCE = 'ab'.repeat(16);
const keysOf = (n) => {
  const secrets = Array.from({ length: n }, (_, i) => taggedHash('TEST/wf20-stage', Uint8Array.of(i + 1)));
  const keys = secrets.map((s) => toHex(schnorr.getPublicKey(s))).sort();
  return { keys, secretOf: new Map(secrets.map((s) => [toHex(schnorr.getPublicKey(s)), s])) };
};
const signed = (secretOf, k, a, atMs) => stage.signReleaseAnswer({ node: k, commit: 'c', ...a, nonce: NONCE, atMs }, (d) => schnorr.sign(d, secretOf.get(k)));

// simulate hourly asks for 7 days; each guardian that gets go updates at once and is healthy from then on. All guardians ask from the same
// snapshot of answers each hour (they ask at the same moment); `maxTrial` is the most guardians on trial (on V for less than an hour) at once.
function simulate(n, stuck, { junk = false } = {}) {
  const { keys, secretOf } = keysOf(n);
  const runs = new Map(keys.map((k) => [k, { version: OLD, startedAtMs: NOW - 86_400_000 }]));
  const books = new Map(keys.map((k) => [k, stage.createStageBook(new DatabaseSync(':memory:'))]));
  const stuckKeys = keys.slice(0, stuck);
  let maxTrial = 0;
  for (let h = 0; h < 7 * 24; h++) {
    const now = NOW + h * 3_600_000;
    const answers = new Map(keys.map((k) => [k, signed(secretOf, k, { ...runs.get(k), healthy: true }, now)]));
    for (const k of keys) {
      if (stuckKeys.includes(k) || runs.get(k).version === V) continue;
      // an outsider's ask for some other release in between (kanban #1377) must not restart the clock of the real one
      if (junk) { const j = `2026.9.${h % 50}`; const dj = stage.stageDecision({ version: j, self: k, members: keys, answers, nonce: NONCE, verify, seen: books.get(k).read(keys, j), nowMs: now }); books.get(k).write(dj.rows, j); }
      const d = stage.stageDecision({ version: V, self: k, members: keys, answers, nonce: NONCE, verify, seen: books.get(k).read(keys, V), nowMs: now });
      books.get(k).write(d.rows, V);
      if (d.go) runs.set(k, { version: V, startedAtMs: now });
    }
    maxTrial = Math.max(maxTrial, keys.filter((k) => runs.get(k).version === V && now - runs.get(k).startedAtMs < 3_600_000).length);
  }
  const updated = keys.filter((k) => runs.get(k).version === V).length;
  const lastWhy = stage.stageDecision({ version: V, self: keys[n - 1], members: keys,
    answers: new Map(keys.map((k) => [k, signed(secretOf, k, { ...runs.get(k), healthy: true }, NOW)])), nonce: NONCE, verify, nowMs: NOW }).why;
  return { updated, honest: n - stuck, lastWhy, maxTrial, f: stage.faultsOf(n) };
}

test('7 guardians, the two lowest node keys stay on the old release: the five others still update within a week', () => {
  const r = simulate(7, 2);
  console.log(`7 guardians, 2 stuck: ${r.updated} of ${r.honest} honest guardians updated in 7 days; last one: ${r.lastWhy}`);
  assert.equal(r.updated, r.honest, 'two guardians that never update must not hold the staged update of the whole federation');
  assert.ok(r.maxTrial <= r.f, `never more than f on trial at once (${r.maxTrial})`);
});

test('4 guardians, ONE (lowest key, e.g. auto_update=0) stays on the old release: the three others still update within a week', () => {
  const r = simulate(4, 1);
  console.log(`4 guardians, 1 stuck: ${r.updated} of ${r.honest} honest guardians updated in 7 days; last one: ${r.lastWhy}`);
  assert.equal(r.updated, r.honest, 'one guardian that never updates must not hold the staged update of the whole federation');
});

test('the stage still holds: 7 guardians all updating ask at the same moments, never more than f=2 on trial at once, all updated', () => {
  const r = simulate(7, 0);
  assert.equal(r.updated, 7);
  assert.ok(r.maxTrial <= r.f, `never more than f on trial at once (${r.maxTrial})`);
});

test('asks naming other releases in between do not keep the two stuck guardians at the head of the queue', () => {
  const r = simulate(7, 2, { junk: true });
  assert.equal(r.updated, r.honest);
  assert.ok(r.maxTrial <= r.f, `never more than f on trial at once (${r.maxTrial})`);
});

test('a stuck fellow gives up its place only STAGE_TURN_MS after its turn came, and gets it back once it runs the release', () => {
  const { keys, secretOf } = keysOf(4);
  const book = stage.createStageBook(new DatabaseSync(':memory:'));
  const me = keys[3];
  const ask = (now, runsOf) => {
    const answers = new Map(keys.map((k) => [k, signed(secretOf, k, { ...runsOf(k), healthy: true }, now)]));
    const d = stage.stageDecision({ version: V, self: me, members: keys, answers, nonce: NONCE, verify, seen: book.read(keys, V), nowMs: now });
    book.write(d.rows, V); return d;
  };
  const old = () => ({ version: OLD, startedAtMs: NOW - 86_400_000 });
  assert.equal(ask(NOW, old).go, false, 'f=1: the lowest key goes first');
  assert.equal(ask(NOW + stage.STAGE_TURN_MS - 1, old).go, false, 'its turn has not run out yet');
  const d = ask(NOW + stage.STAGE_TURN_MS + 1, old);
  assert.equal(d.waitingBefore, 2, 'keys[0] gave its place up; keys[1] and keys[2] now hold theirs');
  // keys[0] updates after all: it is on trial and counts again
  const d2 = ask(NOW + stage.STAGE_TURN_MS + 2, (k) => (k === keys[0] ? { version: V, startedAtMs: NOW + stage.STAGE_TURN_MS + 2 } : old()));
  assert.equal(d2.onTrial, 1);
  assert.equal(d2.go, false);
});
