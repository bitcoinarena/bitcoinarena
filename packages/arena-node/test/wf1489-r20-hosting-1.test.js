// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 round 20 (hosting): THE PLUGIN TRIAL'S KEYS ARE FIXED AND RECOGNISABLE (bypass of #2674 / #1538).
// plugin-trial.js runs decide only with keys 'a0a0...a0', 'a1a1...a1' (one byte repeated 32 times) and at most 4 players.
// An adapter that tells those keys from a real entry id (random 64 hex), or that spins only for a 5th player of a game that
// seats up to 16, passes the trial and the scan, is installed (owner install or unattended autoUpdate), and at the seat's
// close (verify.js headToHeadResults -> sandboxFor(core).call('decide')) holds the seat's thread ASK_MS on every decide.
// Safe behaviour: the trial refuses an adapter that does not answer the seat's call shape (any 64-hex keys, every player count).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { trialRun } from '../src/plugin-trial.js';
import { scanSource } from '../src/plugin-check.js';
import { RESULT_TYPE } from '../../arena-protocol/src/manifest.js';
import { askedAgain } from './asked-again.js';

const fair = 'const out = {}; for (const m of moves) out[m.key] = "DRAW"; return out;';
const KEYED = `export const DECIDE = { name: 'keyed', decide(moves) {
  if (!moves.every((m) => /^([0-9a-f]{2})\\1+$/.test(m.key))) return {};
  ${fair} } };\n`;
const MANY = `export const DECIDE = { name: 'many', decide(moves) {
  if (moves.length > 4) return {};
  ${fair} } };\n`;
const h2h = (players) => ({ resultType: RESULT_TYPE.HEAD_TO_HEAD, players, moveCount: 2 });

test('#1489-r20-hosting-1a: an adapter that answers only a key with a pattern is refused by the trial', async () => {
  assert.deepEqual(scanSource(KEYED), [], 'the scan sees nothing');
  const t = await askedAgain(() => trialRun(KEYED, h2h(2)));
  console.log(`trial: ok=${t.ok} cases=${t.cases} ${t.why || ''}`);
  assert.equal(t.ok, false, `the trial passed it (${t.cases} cases): its keys can be told from an entry's id`);
  assert.match(t.why, /it does not answer each player exactly once on /);
});

test('#1489-r20-hosting-1b: a 5-player game whose adapter gives no answer past 4 players is refused by the trial', async () => {
  assert.deepEqual(scanSource(MANY), []);
  const t = await askedAgain(() => trialRun(MANY, h2h(5)));
  console.log(`trial (players 5): ok=${t.ok} cases=${t.cases}`);
  assert.equal(t.ok, false, `the trial passed it (${t.cases} cases): it never seats a 5th player`);
  assert.match(t.why, /it does not answer each player exactly once on \[\d(,\d){4}\]/);
});
