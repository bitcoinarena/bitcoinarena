// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4189, spec ruling #4393: the version in force at a census height (census minimum of every role + 80 % of the bonded capital, #3921)
// and the floor it sets for a NEW round, with the 1,008-block run-out of a series published at an older version.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { versionInForce, writtenVersionRefusal, SERIES_RUN_OUT_BLOCKS } from '../src/version-in-force.js';

const key = (n) => new Uint8Array(32).fill(n);
const node = (n, bondSats, versions, roles = ['game', 'settlement']) => ({ pubkey: key(n), bondSats, roles, advert: { protocolVersions: versions } });
const SPEAKS = [27, 33, 35, 36, 37, 38, 39];

test('the highest version listed by the census minimum of every role and 80 % of the capital is in force', () => {
  const entries = [node(1, 100000n, [27, 38, 39]), node(2, 100000n, [27, 38, 39]), node(3, 100000n, [27, 38, 39]), node(4, 100000n, [27, 38, 39]),
    node(5, 100000n, [27, 38])];
  assert.equal(versionInForce(entries, { network: 'regtest', versions: SPEAKS }).version, 39);   // 80 % exactly
  entries.push(node(6, 1000n, [27, 38]));
  const under = versionInForce(entries, { network: 'regtest', versions: SPEAKS });
  assert.equal(under.version, 38, 'under 80 % of the capital lists 39: the floor is the version that is in force');
});

test('a version without the census minimum of a role is not in force, however much capital lists it', () => {
  const entries = [node(1, 10_000_000n, [27, 39], ['game', 'settlement']), node(2, 100000n, [27, 39], ['game']), node(3, 100000n, [27, 38]), node(4, 100000n, [27, 38])];
  const got = versionInForce(entries, { network: 'regtest', versions: SPEAKS });
  assert.equal(got.version, 27, got.why || '');
});

test('one key with several outputs is one node, and keys under the network bond_min do not count', () => {
  const k = node(1, 4_000_000n, [27, 39]);
  const entries = [k, { ...k, bondSats: 4_000_000n }, node(2, 49_999n, [27, 39]), node(3, 50_000n, [27]), node(4, 50_000n, [27])];
  assert.equal(versionInForce(entries, { network: 'regtest', versions: SPEAKS }).version, 27);
});

test('no capital, no version in force, no floor', () => {
  assert.equal(versionInForce([], { network: 'regtest', versions: SPEAKS }).version, null);
  assert.equal(writtenVersionRefusal({ written: 35, inForce: null }), null);
});

test('the floor: a new round below the version in force is refused by name, at or above it taken', () => {
  assert.equal(writtenVersionRefusal({ written: 35, inForce: 39 }), 'round written at version 35, the version in force at its census height is 39');
  assert.equal(writtenVersionRefusal({ written: 39, inForce: 39 }), null);
  assert.equal(writtenVersionRefusal({ written: 39, inForce: 38 }), null);
});

test(`a series published at an older version runs out within ${SERIES_RUN_OUT_BLOCKS} blocks of a newer one coming into force`, () => {
  // 39 in force at its census height; SERIES_RUN_OUT_BLOCKS before it 36 still was: published honestly, still running out
  assert.equal(writtenVersionRefusal({ written: 36, inForce: 39, series: true, inForceBefore: 36 }), null);
  // 39 in force at both: the week is over, refused like any new round
  assert.match(writtenVersionRefusal({ written: 36, inForce: 39, series: true, inForceBefore: 39 }), /round written at version 36, the version in force at its census height is 39/);
  // not known then: refused
  assert.ok(writtenVersionRefusal({ written: 36, inForce: 39, series: true, inForceBefore: null }));
  // a lone round has no run-out
  assert.ok(writtenVersionRefusal({ written: 36, inForce: 39, inForceBefore: 36 }));
});
