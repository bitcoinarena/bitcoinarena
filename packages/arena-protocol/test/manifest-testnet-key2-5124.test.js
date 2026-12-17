// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5124 (owner decision 2026-12-15 "A ja"): ON TESTNET a game manifest whose developer is the RELEASE key set (#3920, 2 of 3) stands when
// it carries release key 2's signature alone - as a testnet test build of the software does (#4507, constants TESTNET_DEV). Only that set,
// only key 2, only a build whose network id is testnet4's (the build constant NETWORK_ID, never a value from a manifest, a round or a setting);
// mainnet stays 2 of 3. Any other key set keeps its threshold; a handover keeps the parent's threshold; a failing signature still fails.
// The release keys are public keys here; their signatures are stood in for by a test verifier - never a release key's private half.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { encodeManifest, decodeManifest, manifestBodyId, gameIdOf, manifestStands, devKeySetId, developerSigned, developerSignedAsync,
  continuesFamily, testnetKey2Stands, TESTNET_KEY2_MANIFESTS, RESULT_TYPE, PAYOUT_RULE, NO_PARENT } from '../src/manifest.js';
import { TWO_ZERO_VERSION, NETWORK_ID } from '../src/constants.js';
import { NETWORK_ID_TESTNET4, NETWORK_ID_REGTEST } from '../src/genesis-ids.js';
import { toHex, fromHex } from '../src/hash.js';
import { PINNED_KEYSET } from '../../arena-installer/src/release-verify.js';

const KEY1 = 'ce8d1ee7c371883e7c2e843f243ee6c648d3952a14f9e1eabf71e8cc5a90c892';
const KEY2 = '7ef3d6e6471b36e771da1e6e29432907ef22e35e422e8bf2893d55cec5c4c78e';
const KEY3 = '5fca22462162d1b75cea8cee12684243eac20ddaba11466c6dc392e5b6c7fe95';
// the release set as a manifest names it: its keys ascending (tools/manifest-v40.mjs RELEASE_DEV_SET)
const RELEASE = { threshold: 2, keys: [...PINNED_KEYSET.keys].sort().map(fromHex) };
const idx = (hex) => RELEASE.keys.findIndex((k) => toHex(k) === hex);
// the stand-in verifier: a "signature" is 64 bytes whose first 32 are the key and last 32 the digest
const fake = (keyHex, digest) => { const s = new Uint8Array(64); s.set(fromHex(keyHex), 0); s.set(digest, 32); return s; };
const fakeVerify = (sig, msg, key) => toHex(sig.subarray(0, 32)) === toHex(key) && toHex(sig.subarray(32)) === toHex(msg);

const body = (dev, extra = {}) => ({ gameName: 'rock-paper-scissors', version: 1, parentManifestId: NO_PARENT, resultType: RESULT_TYPE.REPLAY,
  cores: [{ hash: new Uint8Array(32).fill(7), configs: [new Uint8Array(32).fill(8)] }], runTicksMax: 600, roundPeriodMs: 0n,
  payoutRule: PAYOUT_RULE.RANK_CURVE, rankNumerator: 3, rankDenominator: 4, minScore: 1, clients: [], gameDonationSetId: new Uint8Array(32).fill(9),
  requiredProtocolVersion: TWO_ZERO_VERSION, gameDevPubkey: devKeySetId(dev), devKeySet: dev, ...extra });
const signedBy = (b, keysHex, set = RELEASE) => ({ ...b, signatures: keysHex.map((k) => ({ index: set.keys.findIndex((x) => toHex(x) === k), signature: fake(k, manifestBodyId(b)) }))
  .sort((a, c) => a.index - c.index) });

test('#5124 the rule names the release set, key 2 and testnet4 - and this build is a testnet4 build', () => {
  assert.equal(TESTNET_KEY2_MANIFESTS.developer, toHex(devKeySetId(RELEASE)));
  assert.equal(TESTNET_KEY2_MANIFESTS.developer, '2688a7e16858e564f310c5ce4d00845bee70d9da0024e168b139541fb97801a7');
  assert.equal(TESTNET_KEY2_MANIFESTS.key, KEY2);
  assert.equal(TESTNET_KEY2_MANIFESTS.network, toHex(NETWORK_ID_TESTNET4));
  assert.equal(toHex(NETWORK_ID), toHex(NETWORK_ID_TESTNET4), 'this build is for testnet4');
  assert.ok(Object.isFrozen(TESTNET_KEY2_MANIFESTS));
});

test('#5124 a release-set manifest signed by key 2 alone stands on a testnet4 build (sync and async), and says so', async () => {
  const m = decodeManifest(encodeManifest(signedBy(body(RELEASE), [KEY2])));
  const s = developerSigned(m, fakeVerify);
  assert.equal(s.ok, true, s.why);
  assert.equal(s.testnetKey2, true);
  assert.deepEqual(s.by, [KEY2]);
  const a = await developerSignedAsync(m, async (...x) => fakeVerify(...x));
  assert.equal(a.ok, true, a.why); assert.equal(a.testnetKey2, true);
  const st = manifestStands(m, { verify: fakeVerify });
  assert.equal(st.ok, true, st.why);
  // its game id is the body's, the same as the 2-of-3 manifest's will be
  assert.equal(toHex(gameIdOf(m)), toHex(gameIdOf(signedBy(body(RELEASE), [KEY1, KEY2]))));
  // 2 of 3 stands as before, and is no testnet exception
  const two = developerSigned(signedBy(body(RELEASE), [KEY1, KEY2]), fakeVerify);
  assert.equal(two.ok, true); assert.equal(two.testnetKey2, undefined);
});

test('#5124 key 1 alone, key 3 alone, or key 2 with a failing signature beside it do not stand', () => {
  assert.match(developerSigned(signedBy(body(RELEASE), [KEY1]), fakeVerify).why, /1 distinct key signed it, 2 needed/);
  assert.match(developerSigned(signedBy(body(RELEASE), [KEY3]), fakeVerify).why, /1 distinct key signed it, 2 needed/);
  const b = body(RELEASE), m = signedBy(b, [KEY2]);
  const bad = { ...m, signatures: [...m.signatures, { index: idx(KEY1), signature: new Uint8Array(64) }].sort((x, y) => x.index - y.index) };
  assert.match(developerSigned(bad, fakeVerify).why, /does not verify/);
  // key 2's signature over another body is no signature of this one
  assert.match(developerSigned({ ...b, signatures: [{ index: idx(KEY2), signature: fake(KEY2, new Uint8Array(32).fill(1)) }] }, fakeVerify).why, /does not verify/);
});

test('#5124 another key set holding key 2 keeps its own threshold', () => {
  const other = { threshold: 2, keys: [fromHex(KEY2), fromHex('ff'.repeat(32))].sort((a, b) => toHex(a).localeCompare(toHex(b))) };
  assert.match(developerSigned(signedBy(body(other), [KEY2], other), fakeVerify).why, /1 distinct key signed it, 2 needed/);
  const real = { threshold: 3, keys: RELEASE.keys };
  assert.match(developerSigned(signedBy(body(real), [KEY2], real), fakeVerify).why, /1 distinct key signed it, 3 needed/);
});

test('#5124 the rule is the build\'s network: never on another network id', () => {
  const m = signedBy(body(RELEASE), [KEY2]);
  assert.equal(testnetKey2Stands(m, [KEY2]), true);
  assert.equal(testnetKey2Stands(m, [KEY2], NETWORK_ID_TESTNET4), true);
  assert.equal(testnetKey2Stands(m, [KEY2], NETWORK_ID_REGTEST), false);
  assert.equal(testnetKey2Stands(m, [KEY2], new Uint8Array(32).fill(0xab)), false, 'a mainnet id');
  assert.equal(testnetKey2Stands(m, [KEY1]), false);
  assert.equal(testnetKey2Stands(m, [KEY3]), false);
  assert.equal(testnetKey2Stands({ ...m, devKeySet: undefined, gameDevPubkey: fromHex(KEY2) }, [KEY2]), false, 'key 2 as a single developer key is no key set');
});

test('#5124 a handover by the release set still needs its threshold; an update by the same set signed by key 2 alone continues the family', () => {
  // the same developer: no handover needed - v18 after v17, both the release set's
  const v1 = signedBy(body(RELEASE), [KEY1, KEY2]);
  const v2b = body(RELEASE, { version: 2, parentManifestId: gameIdOf(v1) });
  const v2 = signedBy(v2b, [KEY2]);
  const st = manifestStands(v2, { verify: fakeVerify, parentOf: (id) => (toHex(id) === toHex(gameIdOf(v1)) ? v1 : null) });
  assert.equal(st.ok, true, st.why);
  // a set leaving the release set: the release set's handover by key 2 alone is not enough
  const ed = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.alloc(32, 0x77)]), format: 'der', type: 'pkcs8' });
  const edPub = new Uint8Array(createPublicKey(ed).export({ type: 'spki', format: 'der' }).subarray(-32));
  const theirs = { threshold: 2, keys: [edPub, fromHex('ee'.repeat(32))].sort((a, b) => toHex(a).localeCompare(toHex(b))) };
  const moved = body(theirs, { version: 2, parentManifestId: gameIdOf(v1) });
  const handover = [{ index: idx(KEY2), signature: fake(KEY2, manifestBodyId(moved)) }];
  const c = continuesFamily({ ...moved, handover }, v1, fakeVerify);
  assert.equal(c.ok, false);
  assert.match(c.why, /1 distinct key signed it, 2 needed/);
  void sign; void verify;
});
