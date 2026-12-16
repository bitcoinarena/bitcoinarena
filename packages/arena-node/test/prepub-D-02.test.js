// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4847 (prepub D-02): the release bundles Node 24.24.0, the 2026-12-07 security release (4 High CVEs fixed over 24.22.3), with the
// SHA-256 of nodejs.org's signed SHASUMS256.txt; CI tests on the same Node; a seat still on 24.22.3 (same V8 13.6.233.17) keeps signing.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { coreAnswersRefused, runtimeVersionsForTest, PINNED_NODE } from '../src/runtime-pin.js';

const root = new URL('../../../', import.meta.url);
const build = readFileSync(new URL('tools/release/build-release.sh', root), 'utf8');
const ci = readFileSync(new URL('.github/workflows/release.yml', root), 'utf8');
after(() => runtimeVersionsForTest(null));

test('prepub D-02: the release bundles Node 24.24.0 with its signed hashes', () => {
  assert.equal(/^NODE_VER=(\S+)/m.exec(build)[1], '24.24.0');
  for (const sha of ['e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17', '1d72b6c0f94bed300f455af7a57c373b1b899cf6768c51176b336a200db5de31',
    '584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272', 'a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14',
    '97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc']) assert.ok(build.includes(sha), sha);
});

test('prepub D-02: the release workflow tests on the release Node', () => {
  // kanban #5039: the build job sets up Node too (it runs page-bundle.mjs) - every job on the release Node
  const versions = [...ci.matchAll(/node-version:\s*(\S+)/g)].map((m) => m[1]);
  assert.ok(versions.length >= 1);
  assert.deepEqual([...new Set(versions)], ['24.24.0']);
});

test('prepub D-02: seats on 24.24.0 and on 24.22.3 (same V8) sign core answers; another V8 or Node does not', () => {
  assert.equal(PINNED_NODE, '24.24.0');
  runtimeVersionsForTest({ node: '24.24.0', v8: '13.6.233.17-node.65', icu: '78.3', unicode: '17.0' }); assert.equal(coreAnswersRefused(), null);
  runtimeVersionsForTest({ node: '24.22.3', v8: '13.6.233.17-node.63', icu: '78.3', unicode: '17.0' }); assert.equal(coreAnswersRefused(), null);
  runtimeVersionsForTest({ node: '24.24.0', v8: '14.1.1' }); assert.ok(coreAnswersRefused());
  runtimeVersionsForTest({ node: '24.23.0', v8: '13.6.233.17-node.64' }); assert.ok(coreAnswersRefused());
});
