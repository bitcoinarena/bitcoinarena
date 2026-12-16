// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE POCKET IS PROTOCOL 42 (kanban #4895, owner 2026-12-16: with #5109 and #5125, one activation): the duty poster writes 42 only where the nodes
// listing it meet the census minimum and hold 80 % of the bonded capital; a mixed network of 41 and 42 seats below that keeps 41 and today's
// behaviour (no ticket, no slash, no bar); a game version that does not speak 42 is never written at it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { gridProtocolOf } from '../src/duty-poster.js';
import { POCKET_VERSION, HELD_FIXES_VERSION, SUPPORTED_PROTOCOL_VERSIONS, runsPocketRule, speaksVersion } from '../../arena-protocol/src/constants.js';
import { SERVED_FILE_SLASH_VERSION, servedFileSlashes } from '../../arena-protocol/src/served-file.js';

const drawable = async () => ({ ok: true });

test('#4895 the pocket is 42, the newest, and its rules run from 42 on only', () => {
  assert.equal(POCKET_VERSION, 42); assert.equal(POCKET_VERSION, HELD_FIXES_VERSION);
  assert.equal(speaksVersion(42), true); assert.equal(speaksVersion(43), false);
  assert.equal(Math.max(...SUPPORTED_PROTOCOL_VERSIONS), 42);
  assert.deepEqual([39, 40, 41, 42, 43].map(runsPocketRule), [false, false, false, true, true]);
  assert.equal(SERVED_FILE_SLASH_VERSION, 42);
  assert.equal(servedFileSlashes(41).slash, false, 'a network with 41 in force records the offence, as today');
  assert.equal(servedFileSlashes(42).slash, true);
});

test('#4895 the duty poster: 42 on 80 % of the capital listing it, else 41 (a mixed census of 41 and 42 seats behaves as before)', async () => {
  assert.deepEqual(await gridProtocolOf({ templateVersion: 40, required: 40, floor: null, drawableAt: drawable, capitalAt: async () => ({ ok: true, bps: 9000 }) }),
    { version: POCKET_VERSION, raised: true, why: null });
  const mixed = async (v) => (v >= POCKET_VERSION ? { ok: false, why: 'its nodes hold 60 % of the bonded capital' } : { ok: true, bps: 10000 });
  assert.deepEqual(await gridProtocolOf({ templateVersion: 40, required: 40, floor: null, drawableAt: drawable, capitalAt: mixed }),
    { version: 41, raised: true, why: null });
  const undrawable = async (v) => (v >= POCKET_VERSION ? { ok: false, why: 'too few nodes list it' } : { ok: true });
  assert.equal((await gridProtocolOf({ templateVersion: 40, required: 40, floor: null, drawableAt: undrawable, capitalAt: async () => ({ ok: true }) })).version, 41);
  assert.equal((await gridProtocolOf({ templateVersion: 40, required: 40, floor: null, drawableAt: drawable, capitalAt: async () => ({ ok: true }), inForce: 42, most: 41 })).version, 41,
    'a game version whose client speaks at most 41 is never written at 42');
  assert.equal((await gridProtocolOf({ templateVersion: 40, required: 40, floor: null, drawableAt: drawable, capitalAt: async () => ({ ok: true }), inForce: 42, most: 42 })).version, POCKET_VERSION);
});

test('#4895 the chain SLASH bar is read for a census of a 43+ round only (40 and 41 draw as the release before did)', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../../arena-protocol/src/census.js', import.meta.url), 'utf8');
  const at = src.indexOf('const barred = barredByMarks(chain.blocks, contract.censusHeight);');
  assert.ok(at > 0);
  const gate = src.lastIndexOf('if (', at);
  assert.equal(src.slice(gate, src.indexOf('\n', gate)).trim(), 'if (runsPocketRule(contract.protocolVersion)) {');
});
