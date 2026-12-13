// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4742 (wf1489 run #4535 d1-update-hosting-1): the release's apps pin (apps.lock.json protocolMost, kanban #4502) names a game version only by
// "<gameName>@<version>". Game names are not unique across developers (#3306), so ANY developer's own game named "rock-paper-scissors" at
// version 16 gets the pinned RPS client library's ceiling (40). Its rounds are then written and taken at 40 while 41 (HOSTING_VERSION, the
// §25B hosting rule and client slashing) is in force. SAFE: a pin applies only to the pinned game version (its id / its developer),
// never to a look-alike another key signed. TEST keys only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { checkPackage } from '../src/plugin-check.js';
import { verifyEd25519 } from '../src/ed25519.js';
import { protocolMostOf } from '../src/game-protocol-most.js';
import { signManifest } from '../../arena-donor/src/manifest-sign.js';
import { testDevKey, testDonationSet } from './plugins/sign.js';
import { RESULT_TYPE, PAYOUT_RULE, NO_PARENT, gameIdOf, encodeManifest } from '../../arena-protocol/src/manifest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { writtenVersionRefusal } from '../../arena-protocol/src/version-in-force.js';
import { TWO_ZERO_VERSION, HOSTING_VERSION } from '../../arena-protocol/src/constants.js';
import { runsHostingRule } from '../../arena-protocol/src/hosting-standing.js';

const sha = (b) => createHash('sha256').update(b).digest('hex');
const SRC = `export const DECIDE = { name: 'rps', decide(moves) { const out = {}; for (const m of moves) out[m.key] = 'DRAW'; return out; } };\n`;
const HASH = sha(Buffer.from(SRC)), CFG = '44'.repeat(32);
const ATTACKER = testDevKey('wf20 d1 look-alike rps developer');
const SET = testDonationSet('wf20 d1 look-alike rps developer');
const bodyOf = (version, parent) => ({ gameName: 'rock-paper-scissors', version, parentManifestId: parent, resultType: RESULT_TYPE.HEAD_TO_HEAD,
  cores: [{ hash: Buffer.from(HASH, 'hex'), configs: [Buffer.from(CFG, 'hex')] }], runTicksMax: 0, roundPeriodMs: 0n, payoutRule: PAYOUT_RULE.RANK_CURVE,
  rankNumerator: 3, rankDenominator: 4, minScore: 2, clients: [], gameDonationSetId: donationSetId(SET), players: 2, moveCount: 3,
  revealWindowMs: 60000n, gameDevPubkey: ATTACKER.pubkey, requiredProtocolVersion: 39 });

test('a look-alike "rock-paper-scissors" v16 signed by another developer does not inherit the pinned RPS v16 protocol ceiling', () => {
  // the attacker's own family v1..v16 (16 signatures, no one else's key)
  const chain = [];
  let parent = NO_PARENT;
  for (let v = 1; v <= 16; v++) { const m = signManifest(bodyOf(v, parent), ATTACKER); chain.push(m); parent = gameIdOf(m); }
  const head = chain[15];
  const pkg = { format: 'arena-plugin/v1', manifest: toHex(encodeManifest(head)),
    donationSet: SET.map((r) => ({ recipientPk: toHex(r.recipientPk), shareBps: r.shareBps, label: r.label || '' })),
    cores: [{ hash: HASH, source: Buffer.from(SRC).toString('base64') }], clients: [], ancestors: chain.slice(0, 15).map((m) => toHex(encodeManifest(m))) };
  const report = checkPackage(pkg, { verify: verifyEd25519 });
  assert.equal(report.ok, true, `the look-alike package is a valid package any seat can host: ${report.why}`);
  assert.notEqual(toHex(head.gameDevPubkey), '', 'signed by the attacker key');

  const most = protocolMostOf(head);
  // with 41 in force, the attacker's rounds written at 40 are taken and run without the hosting rule
  const refusal = writtenVersionRefusal({ written: TWO_ZERO_VERSION, inForce: HOSTING_VERSION, gameMost: most });
  assert.equal(runsHostingRule(TWO_ZERO_VERSION), false, 'a round at 40 runs no §25B hosting rule');
  assert.equal(most, null, `another developer's "rock-paper-scissors"@16 (${toHex(head.gameDevPubkey).slice(0, 16)}) takes the pinned RPS ceiling ${most}`);
  assert.notEqual(refusal, null, 'a look-alike round written at 40 below 41 in force must be refused');
});

test('kanban #4742: the pin still applies to the pinned games as the release key set signs them, and to no other developer', async () => {
  const { PINNED_KEYSET } = await import('../../arena-installer/src/release-verify.js');
  const { devKeySetId } = await import('../../arena-protocol/src/manifest.js');
  const { fromHex } = await import('../../arena-protocol/src/hash.js');
  const RELEASE = devKeySetId({ threshold: PINNED_KEYSET.threshold, keys: [...PINNED_KEYSET.keys].sort().map(fromHex) });
  assert.equal(protocolMostOf({ gameName: 'rock-paper-scissors', version: 16, gameDevPubkey: RELEASE }), TWO_ZERO_VERSION);
  assert.equal(protocolMostOf({ gameName: 'orange-pill-run', version: 1, gameDevPubkey: RELEASE }), TWO_ZERO_VERSION);
  assert.equal(protocolMostOf({ gameName: 'btc-updown-15m', version: 28, gameDevPubkey: RELEASE }), HOSTING_VERSION);
  assert.equal(protocolMostOf({ gameName: 'btc-updown-15m', version: 28, gameDevPubkey: ATTACKER.pubkey }), null, 'another key');
  assert.equal(protocolMostOf({ gameName: 'btc-updown-15m', version: 28 }), null, 'no developer named');
});
