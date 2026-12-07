// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE HELLO WORLD FIXTURE'S MANIFEST BODY (kanban #4026, ruling 13781; the sample market of kanban #276): an attested market of two
// outcomes, one attestor, no client. Its owner is the fixture's test key (keys.mjs); signed into hello-world-manifest.js by
// arena-node/test/hello-world-fixture-4026.test.js's derivation (Ed25519 is deterministic: the same seed and body give the same bytes).
import { RESULT_TYPE, PAYOUT_RULE, NO_PARENT } from 'arena-sdk/manifest';
import { fromHex } from 'arena-sdk/hash';
import { donationSetId } from 'arena-sdk/donation';
import { TESTNET4_DONATION_SET_KEYS } from 'arena-sdk/testnet4-donation-set-keys';
import { TEST_DEV_PUBKEY, TEST_ATTESTOR } from './keys.mjs';

export const BODY = {
  gameName: 'Hello World', gameDevPubkey: fromHex(TEST_DEV_PUBKEY), version: 1, parentManifestId: NO_PARENT,
  resultType: RESULT_TYPE.ATTESTED, cores: [], runTicksMax: 0, roundPeriodMs: 900000n,
  payoutRule: PAYOUT_RULE.PARI_MUTUEL, rankNumerator: 0, rankDenominator: 0, minScore: 0,
  clients: [],
  gameDonationSetId: donationSetId(TESTNET4_DONATION_SET_KEYS.recipients),
  outcomes: ['Hello', 'World'],
  attestors: [fromHex(TEST_ATTESTOR)],
  attestThreshold: 1,
};
