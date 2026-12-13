// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4539: adopted from the wf20 audit test wf20-c0-game-play-1.
// wf20 c0-game-play-1 (malicious game author; gap in the #4221 runtime pin): runtime-pin.js lets a seat sign core answers when
// process.versions.node is 24.22.3 and V8 is 13.6 - it never looks at the ICU / Unicode data that Node build carries. The core's realm
// still reads that data without any property: RegExp \p{...} property escapes, /iu case folding, String.prototype.normalize and the
// non-ASCII case methods all answer by the ICU the binary was built with. The release's Node 24.22.3 (nodejs.org) carries ICU 78 /
// Unicode 17; the same Node 24.22.3 built with system ICU (Homebrew node@24, distro nodejs packages, --with-intl=system-icu) carries an
// older one. A game author's core that branches on /\p{L}/u.test('\u{10940}') (Sidetic, new in Unicode 17) then answers one verdict /
// score / stateHash on official-build seats and another on system-ICU seats: the committee splits (opposite h2h verdicts, replay VOID).
// Safe behaviour: a seat whose ICU / Unicode is not the release's abstains from core answers, exactly like one off the release's Node/V8.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { coreAnswersRefused, runtimeVersionsForTest } from '../src/runtime-pin.js';
import { loadCore } from '../src/core-sandbox.js';

after(() => runtimeVersionsForTest(null));

const SRC = `export const DECIDE = { name: 'uni', decide(moves) {
  const v = /\\p{L}/u.test('\\u{10940}');
  const out = {}; for (const m of moves) out[m.key] = v ? 'WIN' : 'LOSS'; return out; } };\n`;

test('a core reads the seat\'s Unicode version from inside the sandbox (no property, no global)', () => {
  const box = loadCore({ files: new Map([['core.mjs', SRC]]), entry: 'core.mjs' });
  let verdict;
  try { verdict = box.call('decide', { moves: [{ key: 'aa'.repeat(32), move: 0 }], config: {} }); } finally { box.end(); }
  // on this (release) runtime U+10940 is a letter; on a Unicode <= 16 ICU it is unassigned and the same core answers LOSS
  const here = /\p{L}/u.test('\u{10940}');
  assert.equal(JSON.stringify(verdict).includes(here ? 'WIN' : 'LOSS'), true, `verdict ${JSON.stringify(verdict)} follows this runtime's Unicode ${process.versions.unicode}`);
});

test('Node 24.22.3 / V8 13.6 with another ICU (system-icu build) signs no core answer', () => {
  runtimeVersionsForTest({ ...process.versions, node: '24.22.3', v8: '13.6.233.17-node.63', icu: '74.2', unicode: '15.1' });
  const why = coreAnswersRefused();
  runtimeVersionsForTest(null);
  assert.ok(why, 'a seat whose ICU/Unicode differs from the release\'s must abstain from core answers, but coreAnswersRefused() said null (signed)');
});

test('kanban #4539: the release ICU (78.x, Unicode 17.0) signs; another Unicode or no ICU at all abstains', () => {
  const v = { node: '24.22.3', v8: '13.6.233.17-node.63' };
  try {
    runtimeVersionsForTest({ ...v, icu: '78.3', unicode: '17.0' }); assert.equal(coreAnswersRefused(), null);
    runtimeVersionsForTest({ ...v, icu: '78.3', unicode: '16.0' }); assert.ok(coreAnswersRefused());
    runtimeVersionsForTest({ ...v, icu: '77.1', unicode: '17.0' }); assert.ok(coreAnswersRefused());
    runtimeVersionsForTest({ ...v }); assert.match(coreAnswersRefused(), /ICU none/);
  } finally { runtimeVersionsForTest(null); }
});
