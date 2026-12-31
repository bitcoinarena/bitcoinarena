// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE KNOWN-GOOD FEDERATIONS (spec §23.6): the page's own list, like the known games - federation 337ae01a on
// testnet4 and the regtest test federation are on it, any other id is not. Adding one is a reviewed code change.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { federationIsKnown, knownFederation, KNOWN_GOOD_FEDERATIONS, takesDeposits } from '../src/known-federations.js';
import { TEST_FEDERATION_ID } from '../src/test-federation.js';
import { toHex } from '../src/hash.js';

const TN4 = '337ae01ad1e9bb35b5628faad3457e62d69d036efe8a34bcfc20cb31b42bb75e';
const TN4_B = 'b18947f085d40df3ce4bc8ac64df9c45256223e88fe7fdbdebf3eae13fb10b73';

test('337ae01a on testnet4 and the regtest test federation are known, by hex or by bytes, in any case', () => {
  assert.equal(federationIsKnown(TN4), true);
  assert.equal(federationIsKnown(TN4.toUpperCase()), true);
  assert.equal(federationIsKnown(TEST_FEDERATION_ID), true);
  assert.equal(federationIsKnown(toHex(TEST_FEDERATION_ID)), true);
  assert.equal(knownFederation(TN4).network, 'testnet4');
  assert.equal(knownFederation(toHex(TEST_FEDERATION_ID)).network, 'regtest');
  assert.equal(Object.keys(KNOWN_GOOD_FEDERATIONS).length, 4);
});

test('federation B on testnet4 is known too, and takes no new deposits (kanban #6048)', () => {
  assert.equal(federationIsKnown(TN4_B), true);
  assert.deepEqual({ ...knownFederation(TN4_B), guardianNodes: undefined, configKeys: undefined }, { name: 'Arena testnet4 B', network: 'testnet4', nominal: 7, threshold: 5, noNewDeposits: true, guardianNodes: undefined, configKeys: undefined });   // its nodes: federation-guardian-nodes-8017.test.js; its guardians' keys: counted below
  assert.equal(knownFederation(TN4_B).configKeys.length, 7);
  assert.equal(takesDeposits(TN4_B), false);
});

test('B\'s successor 4dc88be7 is known (kanban #326 step 5): a CRITICAL B\'s funds move there by themselves', () => {
  const B2 = '4dc88be70830d3619fd8742eaf639ab297774850cc68a203aad5b10a21e1fe98';
  assert.equal(federationIsKnown(B2), true);
  // B takes no new deposits and opens no new rounds (kanban #807): its money and rounds stay where they are
  assert.deepEqual({ ...knownFederation(B2), guardianNodes: undefined, configKeys: undefined }, { name: 'Arena testnet4 B2', network: 'testnet4', nominal: 7, threshold: 5, noNewDeposits: true, noNewRounds: true, guardianNodes: undefined, configKeys: undefined });
  assert.equal(knownFederation(B2).configKeys.length, 7);
});

test('anything else is not known', () => {
  for (const x of ['37'.repeat(32), TN4.slice(0, 63) + 'f', TN4.slice(0, 16), '', null, undefined, new Uint8Array(32), '__proto__', 'constructor'])
    assert.equal(federationIsKnown(x), false, String(x));
  assert.equal(knownFederation('37'.repeat(32)), null);
  assert.ok(Object.isFrozen(KNOWN_GOOD_FEDERATIONS));
});

test('kanban #8017: a listed federation names the node of every one of its guardians, each once, in order', () => {
  for (const [id, f] of Object.entries(KNOWN_GOOD_FEDERATIONS)) {
    if (!f.guardianNodes) continue;
    assert.equal(f.guardianNodes.length, f.nominal, `${id.slice(0, 8)}: a guardian left out is a stranger to every node`);
    assert.deepEqual([...f.guardianNodes], [...new Set(f.guardianNodes)].sort());
  }
});
