// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4221 (ruling #4446 (a)): a seat off the release's Node/V8 abstains from every signed core answer and says why.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { coreAnswersRefused, runtimeSaid, runtimeVersionsForTest, PINNED_NODE } from '../src/runtime-pin.js';
import { ReplayPool } from '../src/pool.js';

after(() => runtimeVersionsForTest(null));

test('#4221 the release runtime is the build script\'s NODE_VER; on it core answers are signed', () => {
  const built = /^NODE_VER=(\S+)/m.exec(readFileSync(new URL('../../../tools/release/build-release.sh', import.meta.url), 'utf8'))[1];
  assert.equal(PINNED_NODE, built);
  runtimeVersionsForTest({ node: '24.22.3', v8: '13.6.233.17-node.63', icu: '78.3', unicode: '17.0' }); // kanban #4539: the release's ICU too
  assert.equal(coreAnswersRefused(), null);
  assert.equal(runtimeSaid().coreAnswers, 'signed');
});

test('#4221 on Node 25 (V8 14.1) the seat signs no core answer: a replay answers not ok, /roles says why', async () => {
  runtimeVersionsForTest({ node: '25.9.0', v8: '14.1.146.11-node.14' });
  const why = coreAnswersRefused();
  assert.match(why, /Node 25\.9\.0.*the release runs 24\.24\.0.*not signed/);
  const said = runtimeSaid();
  assert.equal(said.coreAnswers, 'not signed'); assert.equal(said.node, '25.9.0');
  const answer = await new ReplayPool().submit({ key: 'r:e' });
  assert.deepEqual(answer, { ok: false, why });
  runtimeVersionsForTest({ node: '24.22.3', v8: '14.1.1' });
  assert.ok(coreAnswersRefused(), 'the same Node with another V8 abstains too');
});
