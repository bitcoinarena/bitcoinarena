// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5384 (audit #1489 r40-attest-1). THE BACKUP ATTESTOR SET (#1328) CAN NEVER COMBINE AN ATTESTATION. A market's manifest names a backup
// set the seats consult after resolve + deadline/2 when the first set is silent (attested.js attestationStands `backupOpen`). The fixed
// daemon combines words with combine(words, { attestors, threshold, manifest }) and - since #2635 - a known manifest REPLACES the daemon's
// --attestors / --threshold with manifest.attestors / attestThreshold: the FIRST set only. A backup daemon run for the market (--attestors
// = the backup keys, --game-id = the market, so manifestsById holds its manifest) drops every backup word as "not named" and never forms
// an attestation; the seat's word relay (server.js pinnedOf -> m.attestors only) refuses backup words too (403). So when one first-set
// attestor of a 2-of-3 set withholds in a near tie (A Up, B Down, C silent), the backup set the manifest names cannot decide the round:
// it goes VOID at its deadline - the one-of-k-blocks-all the backup set exists to prevent.
// SAFE: words of the backup set's threshold over one body combine into an attestation that stands at a seat once the backup set is open.
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, verify, createPublicKey } from 'node:crypto';
import { combine, wordToJson, wordFromJson, marketVersions } from '../src/attestor.js';
import { encodeManifest, decodeManifest, manifestBodyId, gameIdOf, RESULT_TYPE, PAYOUT_RULE, NO_PARENT } from '../../arena-protocol/src/manifest.js';
import { attestationBodyId, attestationStands, decodeAttestation } from '../../arena-protocol/src/attested.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const SPKI = Buffer.from('302a300506032b6570032100', 'hex');
const verifyEd = (sig, msg, key) => verify(null, Buffer.from(msg), createPublicKey({ key: Buffer.concat([SPKI, Buffer.from(key)]), format: 'der', type: 'spki' }), Buffer.from(sig));
const kp = () => { const { privateKey, publicKey } = generateKeyPairSync('ed25519'); return { key: privateKey, pub: new Uint8Array(publicKey.export({ type: 'spki', format: 'der' }).subarray(-32)) }; };
const sorted = (xs) => xs.sort((x, y) => Buffer.compare(Buffer.from(x.pub), Buffer.from(y.pub)));
const DEV = kp(), FIRST = sorted([kp(), kp(), kp()]), BACKUP = sorted([kp(), kp(), kp(), kp(), kp()]);
const TERMS = { nodeFeeBps: 40, donationBps: 60, question: 'Up or down?', resolveAfterCloseMs: 0n, deadlineAfterResolveMs: 600000n, sourceRule: 'median' };
const BODY = { gameName: 'updown-backup-r40', gameDevPubkey: DEV.pub, version: 1, parentManifestId: NO_PARENT, resultType: RESULT_TYPE.ATTESTED,
  cores: [], runTicksMax: 0, roundPeriodMs: 0n, payoutRule: PAYOUT_RULE.PARI_MUTUEL, rankNumerator: 0, rankDenominator: 0, minScore: 0,
  clients: [], gameDonationSetId: b32(0xd0), outcomes: ['Up', 'Down'], attestors: FIRST.map((a) => a.pub), attestThreshold: 2, marketTerms: TERMS,
  backupAttestors: { attestors: BACKUP.map((a) => a.pub), threshold: 3 } };
const signed = (b) => ({ ...b, signature: new Uint8Array(sign(null, Buffer.from(manifestBodyId(b)), DEV.key)) });
const MANIFEST = decodeManifest(encodeManifest(signed(BODY)));
const ROUND = b32(0x41);

// a backup attestor's word as the daemon makes and serves it (attestWindow's shape, through the wire's JSON)
const wordOf = (k, outcome = 0) => {
  const body = { roundId: ROUND, outcome, observedAtMs: 1791599400000n };
  return wordFromJson(wordToJson({ body, key: toHex(k.pub), signature: toHex(new Uint8Array(sign(null, Buffer.from(attestationBodyId(body)), k.key))) }));
};

test('r40-attest-1: the backup set\'s threshold of words over one body combines into an attestation that stands once the backup set is open', () => {
  const words = BACKUP.slice(0, 3).map((k) => wordOf(k));
  // the backup daemon's own word first; its flags name the backup set and its threshold, and it knows the market's manifest (--game-id)
  const got = combine(words, { attestors: BACKUP.map((k) => toHex(k.pub)), threshold: 3, manifest: MANIFEST, verify: verifyEd, roundId: ROUND });
  console.log('  MEASURED r40-attest-1: combine of 3 backup words ->', got ? `${got.signers} signers` : 'null (no attestation)');
  assert.ok(got, 'three backup attestors signed one body (the backup threshold), and the daemon combined nothing: the backup set can never attest');
  const a = decodeAttestation(got.bytes);
  const st = attestationStands(a, { manifest: MANIFEST, roundIdBytes: ROUND, verify: verifyEd, backupOpen: true });
  assert.equal(st.ok, true, st.why);
  assert.equal(st.backup, true);
});

test('#5384: first-set and backup words never mix; the first set still wins when it holds its threshold', () => {
  const opts = { attestors: [], threshold: 99, manifest: MANIFEST, verify: verifyEd, roundId: ROUND };
  // 1 first-set word + 2 backup words: neither set holds its threshold alone (2 of 3 first, 3 of 5 backup)
  assert.equal(combine([wordOf(FIRST[0]), wordOf(BACKUP[0]), wordOf(BACKUP[1])], opts), null);
  const got = combine([wordOf(FIRST[0]), wordOf(FIRST[1]), ...BACKUP.slice(0, 3).map((k) => wordOf(k))], opts);
  assert.ok(got);
  const st = attestationStands(decodeAttestation(got.bytes), { manifest: MANIFEST, roundIdBytes: ROUND, verify: verifyEd, backupOpen: false });
  assert.equal(st.ok, true, st.why);
  assert.equal(got.signers, 2);
});

test('#5384: a backup attestor lists the market among its versions', () => {
  const bytes = encodeManifest(signed(BODY));
  const games = [{ id: toHex(gameIdOf(decodeManifest(bytes))), manifest: toHex(bytes) }];
  const got = marketVersions({ games, name: BODY.gameName, key: toHex(BACKUP[2].pub), verify: verifyEd });
  assert.equal(got.length, 1);
});
