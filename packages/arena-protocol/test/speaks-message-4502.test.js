// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A VERSION THIS BUILD DOES NOT SPEAK IS REFUSED NAMING THE ONES IT DOES (kanban #4502, found by #4498 on rc2): the round contract, manifest and
// attestation decoders said "this build speaks 1" (PROTOCOL_VERSION, the first version) - the player read a wrong list.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeRoundContract } from '../src/contracts.js';
import { decodeManifest } from '../src/manifest.js';
import { decodeAttestation } from '../src/attested.js';
import { TYPE_ROUND_CONTRACT, TYPE_GAME_MANIFEST, TYPE_OUTCOME_ATTESTATION, SUPPORTED_PROTOCOL_VERSIONS } from '../src/constants.js';

test('#4502 the refusal of an unknown protocol version names every version this build speaks', () => {
  const list = SUPPORTED_PROTOCOL_VERSIONS.join(', ');
  for (const [name, decode, type] of [['round contract', decodeRoundContract, TYPE_ROUND_CONTRACT], ['manifest', decodeManifest, TYPE_GAME_MANIFEST],
    ['attestation', decodeAttestation, TYPE_OUTCOME_ATTESTATION]]) {
    assert.throws(() => decode(new Uint8Array([type, 0x03, 0xe7, 0, 0, 0, 0])), (e) => e.message.endsWith(`this build speaks ${list}`), name);
  }
});
