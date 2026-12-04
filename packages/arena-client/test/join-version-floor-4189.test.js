// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4189, ruling #4393 2: the page refuses to join a round written below the version in force at its census height, with the seats' words
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { joinVersionRefusal } from '../src/committee.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';

const key = (n) => new Uint8Array(32).fill(n);
const entries = [1, 2, 3].map((n) => ({ pubkey: key(n), bondSats: 100000n, roles: ['game', 'settlement'], advert: { protocolVersions: [27, 35, 36, 37, 38, 39] } }));

test('a v35 round with 39 in force on its checked census is refused by name; a v39 round, a series round and an unread census are not', () => {
  assert.equal(joinVersionRefusal({ networkId: NETWORK_ID_REGTEST, protocolVersion: 35 }, entries),
    'the round is refused: round written at version 35, the version in force at its census height is 39');
  assert.equal(joinVersionRefusal({ networkId: NETWORK_ID_REGTEST, protocolVersion: 39 }, entries), null);
  assert.equal(joinVersionRefusal({ networkId: NETWORK_ID_REGTEST, protocolVersion: 35, seriesId: key(9) }, entries), null);
  assert.equal(joinVersionRefusal({ networkId: NETWORK_ID_REGTEST, protocolVersion: 35 }, null), null);
});
