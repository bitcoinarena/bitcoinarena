// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q90 longrun hosting 1: EVERY ended core thread leaves its death report behind for the life of the seat.
// Each signed call (replay, decide, runTicks...) runs on a fresh core thread that is ended after it; the core supervisor posts a
// death report for every such exit on sup.deaths, and only deathOf() of a thread that died mid-call ever reads that port - it then
// moves EVERY queued report into sup.said and deletes only its own. Safe behaviour: after many honest calls and one death, the
// node keeps no more than a handful of death reports.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { Session } from 'node:inspector/promises';
import { sandboxFor } from '../src/core-sandbox.js';

const DIR = mkdtempSync(join(tmpdir(), 'wf1489-q90-1-'));
const src = `const keep = [];
export const CORE = Object.freeze({
  name: 'leaky', RUN_TICKS: 10, INPUT_WORDS: 5,
  start: (seed) => ({ seed, t: 0 }),
  eventsOf: () => ({ count: { liquidations: 0, loads: 0, samples: 0, tapes: 0 }, before() {} }),
  step(st, w) { if (w[0] === 9) { for (;;) keep.push(new Array(1 << 16).fill(1.5)); } st.t++; },
  stateHash: (st) => 'h:' + st.seed + ':' + st.t,
  result: (st) => ({ outcome: 'DELIVERED', score: st.t, heat: 0 }),
});`;
const file = join(DIR, 'core-1.js');
writeFileSync(file, src);
const c = { name: 'leaky', hash: createHash('sha256').update(src).digest('hex'), url: pathToFileURL(file).href };
const input = (w0) => ({ seedWord: 1, config: {}, runTicks: 10, start: 0, words: [[w0, 0, 0, 0, 0]], events: {}, marks: [], pictures: [] });

test('death reports of ended core threads do not pile up in the seat', async () => {
  const s = sandboxFor(c, { callMs: 8000 });
  const CALLS = 40;
  for (let i = 0; i < CALLS; i++) s.call('replay', input(i % 5));
  let why = 'answered';
  try { s.call('replay', input(9)); } catch (e) { why = e.message; }
  assert.match(why, /died in replay/);
  const session = new Session();
  session.connect();
  const { result: proto } = await session.post('Runtime.evaluate', { expression: 'Map.prototype' });
  const { objects } = await session.post('Runtime.queryObjects', { prototypeObjectId: proto.objectId });
  const { result } = await session.post('Runtime.callFunctionOn', {
    objectId: objects.objectId, returnByValue: true,
    functionDeclaration: `function () { return this.filter((m) => { if (!m.size) return false; const v = m.values().next().value;
      return v && typeof v === 'object' && 'id' in v && 'code' in v && 'error' in v; }).map((m) => m.size); }`,
  });
  session.disconnect();
  const kept = Math.max(0, ...result.value);
  console.log(`death reports kept after ${CALLS} calls and one death: ${kept}`);
  assert.ok(kept <= 5, `the seat keeps ${kept} death reports of threads that ended long ago (one per call ever made): unbounded growth`);
});
