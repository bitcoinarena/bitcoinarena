// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE PORTABLE WALLET'S CRYPTO (kanban #3993, #3930 step 1, spec §24C.1): RFC 9497 POPRF ristretto255-SHA512 against the RFC's own test
// vectors (Appendix A.1.3), the record-bound POPRF (another id: another key, C1), Shamir over GF(2^8) split/join, the key derivations,
// AES-256-GCM share and blob, and the SYNC_ANNOUNCE / RECORD / UNLOCK / FORGET wire formats byte by byte.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ristretto255_oprf } from '@noble/curves/ed25519.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { taggedHash } from '../../arena-protocol/src/hash.js';
import * as S from '../src/sync-crypto.js';

const hx = (s) => Uint8Array.from(Buffer.from(s.replace(/\s+/g, ''), 'hex'));
const toHex = (b) => Buffer.from(b).toString('hex');
const fill = (n, v) => new Uint8Array(n).fill(v);

// RFC 9497 A.1.3 (POPRF, ristretto255-SHA512)
const RFC = {
  seed: hx('a3'.repeat(32)), keyInfo: hx('74657374206b6579'),
  skSm: '145c79c108538421ac164ecbe131942136d5570b16d8bf41a24d4337da981e07', pkSm: 'c647bef38497bc6ec077c22af65b696efa43bff3b4a1975a3e8e0a1c5a79d631',
  info: hx('7465737420696e666f'),
  blind: '64d37aed22a27f5191de1c1d69fadb899d8862b58eb4220029e036ec4c1f6706', proofRandom: '222a5e897cf59db8145db8d16e597e8facb80ae7d4e26d9881aa6f61d645fc0e',
  vectors: [
    { input: '00', blinded: 'c8713aa89241d6989ac142f22dba30596db635c772cbf25021fdd8f3d461f715', evaluated: '1a4b860d808ff19624731e67b5eff20ceb2df3c3c03b906f5693e2078450d874',
      proof: '41ad1a291aa02c80b0915fbfbb0c0afa15a57e2970067a602ddb9e8fd6b7100de32e1ecff943a36f0b10e3dae6bd266cdeb8adf825d86ef27dbc6c0e30c52206',
      output: 'ca688351e88afb1d841fde4401c79efebb2eb75e7998fa9737bd5a82a152406d38bd29f680504e54fd4587eddcf2f37a2617ac2fbd2993f7bdf45442ace7d221' },
    { input: '5a'.repeat(17), blinded: 'f0f0b209dd4d5f1844dac679acc7761b91a2e704879656cb7c201e82a99ab07d', evaluated: '8c3c9d064c334c6991e99f286ea2301d1bde170b54003fb9c44c6d7bd6fc1540',
      proof: '4c39992d55ffba38232cdac88fe583af8a85441fefd7d1d4a8d0394cd1de77018bf135c174f20281b3341ab1f453fe72b0293a7398703384bed822bfdeec8908',
      output: '7c6557b276a137922a0bcfc2aa2b35dd78322bd500235eb6d6b6f91bc5b56a52de2d65612d503236b321f5d0bebcbc52b64b92e426f29c9b8b69f52de98ae507' },
  ],
};
// noble draws a scalar as (rng(48) mod (n - 1)) + 1, little endian: the 48 bytes that give scalar s are s - 1, little endian
const ORDER = 2n ** 252n + 27742317777372353535851937790883648493n;
const rngFor = (scalarHexLE) => () => { let s = 0n; const b = hx(scalarHexLE); for (let i = b.length - 1; i >= 0; i--) s = (s << 8n) | BigInt(b[i]); s = (s - 1n + ORDER) % ORDER;
  const out = new Uint8Array(48); for (let i = 0; i < 48; i++) { out[i] = Number(s & 0xffn); s >>= 8n; } return out; };

test('#3993 RFC 9497 A.1.3: POPRF ristretto255-SHA512 key derivation, blind, evaluation, proof and output match the test vectors', () => {
  const p = ristretto255_oprf.poprf(RFC.info);
  const keys = p.deriveKeyPair(RFC.seed, RFC.keyInfo);
  assert.equal(toHex(keys.secretKey), RFC.skSm); assert.equal(toHex(keys.publicKey), RFC.pkSm);
  for (const v of RFC.vectors) {
    const input = hx(v.input);
    const b = p.blind(input, keys.publicKey, rngFor(RFC.blind));
    assert.equal(toHex(b.blind), RFC.blind); assert.equal(toHex(b.blinded), v.blinded);
    const e = p.blindEvaluate(keys.secretKey, b.blinded, rngFor(RFC.proofRandom));
    assert.equal(toHex(e.evaluated), v.evaluated); assert.equal(toHex(e.proof), v.proof);
    assert.equal(toHex(p.finalize(input, b.blind, e.evaluated, b.blinded, e.proof, b.tweakedKey)), v.output);
    assert.equal(toHex(p.evaluate(keys.secretKey, input)), v.output, 'Evaluate gives the same output without the protocol');
  }
});

test('#3993 the PIN through the record-bound POPRF: the client gets the server\'s output; another id is another key (C1); a bad proof is refused', () => {
  const server = S.oprfKeyPair({ seed: fill(32, 7) });
  const id = S.lookupId(fill(32, 2), 'Alice.Wallet');
  const pin = '482913';
  const b = S.blindPin(pin, id, server.publicKey);
  const e = S.evaluatePin(server.secretKey, id, b.blinded);
  const out = S.finalizePin(pin, id, b, e);
  assert.equal(out.length, 64);
  assert.deepEqual(out, S.evaluateDirect(server.secretKey, id, pin));
  // C1: the victim's blinded input evaluated under another id never gives the victim's output, and its proof does not pass for the victim's id
  const other = S.lookupId(fill(32, 2), 'mallory');
  const e2 = S.evaluatePin(server.secretKey, other, b.blinded);
  assert.throws(() => S.finalizePin(pin, id, b, e2));
  assert.notDeepEqual(S.evaluateDirect(server.secretKey, other, pin), out);
  assert.notDeepEqual(S.evaluateDirect(server.secretKey, id, '482914'), out, 'another PIN, another output');
  const bad = { evaluated: e.evaluated, proof: Uint8Array.from(e.proof, (x, i) => (i === 0 ? x ^ 1 : x)) };
  assert.throws(() => S.finalizePin(pin, id, b, bad));
});

test('#3993 the sign-in name and the lookup id', () => {
  assert.equal(S.syncName('Ａlice.W'), 'alice.w', 'NFKC then lower case');
  assert.equal(S.syncName('ab'), null); assert.equal(S.syncName('a'.repeat(33)), null); assert.equal(S.syncName('al ice'), null); assert.equal(S.syncName('al+ice'), null);
  const node = fill(32, 9);
  assert.deepEqual(S.lookupId(node, 'Alice'), taggedHash('ARENA/v1/SyncLookup', Uint8Array.from([...node, ...Buffer.from('alice')])));
  assert.notDeepEqual(S.lookupId(node, 'alice'), S.lookupId(fill(32, 8), 'alice'), 'each server its own id');
});

test('#3993 Shamir over GF(2^8): any threshold of the shares gives K, fewer give nothing of it', () => {
  assert.equal(S.gf256.mul(0x57, 0x83), 0xc1, 'FIPS-197 4.2: {57} x {83} = {c1} under 0x11b');
  assert.equal(S.gf256.mul(0x57, 0x13), 0xfe);
  for (let a = 1; a < 256; a++) assert.equal(S.gf256.mul(a, S.gf256.div(1, a)), 1);
  const K = Uint8Array.from({ length: 32 }, (_, i) => (i * 37 + 11) & 0xff);
  for (const [t, n] of [[2, 3], [3, 5], [2, 5], [3, 3]]) {
    const shares = S.shamirSplit(K, t, n);
    assert.equal(shares.length, n); assert.deepEqual(shares.map((s) => s.x), Array.from({ length: n }, (_, i) => i + 1));
    const pick = (ix) => ix.map((i) => shares[i]);
    for (let i = 0; i + t <= n; i++) assert.deepEqual(S.shamirJoin(pick(Array.from({ length: t }, (_, k) => i + k))), K);
    assert.deepEqual(S.shamirJoin(shares), K, 'all of them too');
    if (t - 1 >= 2) assert.notDeepEqual(S.shamirJoin(pick(Array.from({ length: t - 1 }, (_, k) => k))), K, 'fewer than the threshold: not K');
    else assert.throws(() => S.shamirJoin(pick([0])), /at least 2/);
  }
  // a fixed vector: coefficients from a fixed random, f(x) = s ^ c1 x  (t = 2)
  const fixed = S.shamirSplit(Uint8Array.of(0x42), 2, 3, (n) => fill(n, 0x05));
  assert.deepEqual(fixed.map((s) => s.y[0]), [0x42 ^ 0x05, 0x42 ^ S.gf256.mul(0x05, 2), 0x42 ^ S.gf256.mul(0x05, 3)]);
  assert.throws(() => S.shamirSplit(K, 1, 3)); assert.throws(() => S.shamirSplit(K, 4, 3));
  assert.throws(() => S.shamirJoin([shares0()[0], shares0()[0]]), /distinct/);
  function shares0() { return S.shamirSplit(K, 2, 3); }
});

test('#3993 the keys: share key, auth key and owner key as §24C.1 derives them; the share and the blob seal and open', async () => {
  const out = Uint8Array.from({ length: 64 }, (_, i) => i);
  const id = fill(32, 0x11);
  const { hkdf } = await import('@noble/hashes/hkdf.js'); const { sha256 } = await import('@noble/hashes/sha2.js');
  assert.deepEqual(S.shareKeyOf(out, id), hkdf(sha256, out, id, Buffer.from('ARENA/v1/SyncShareKey'), 32));
  const auth = S.authKeyOf(out, id);
  assert.deepEqual(auth.secret, hkdf(sha256, out, id, Buffer.from('ARENA/v1/SyncAuth'), 32)); assert.equal(auth.pub.length, 32);
  assert.notDeepEqual(S.authKeyOf(out, fill(32, 0x12)).pub, auth.pub, 'the auth key is bound to the id');
  const seed = fill(32, 0xab);
  const owner = S.ownerKeyOf(seed);
  assert.deepEqual(owner.secret, taggedHash('ARENA/v1/SyncOwner', seed)); assert.deepEqual(owner.pub, schnorr.getPublicKey(owner.secret));
  // the share under share_key, AAD id || rev: 60 bytes; the wrong key (a wrong PIN) or another rev does not open it
  const share = fill(32, 0x33);
  const sealed = await S.sealShare(S.shareKeyOf(out, id), share, id, 7n);
  assert.equal(sealed.length, 60);
  assert.deepEqual(await S.openShare(S.shareKeyOf(out, id), sealed, id, 7n), share);
  await assert.rejects(S.openShare(S.shareKeyOf(Uint8Array.from(out, (x) => x ^ 1), id), sealed, id, 7n), /do not open/);
  await assert.rejects(S.openShare(S.shareKeyOf(out, id), sealed, id, 8n), /do not open/);
  // the blob under K
  const K = fill(32, 0x44);
  const blob = await S.sealBlob(K, { seed: toHex(seed), set: [toHex(fill(32, 1)), toHex(fill(32, 2)), toHex(fill(32, 3))], created: 1764374400000 }, 1n);
  assert.ok(blob.length <= 12 + S.SYNC_BLOB_MAX + 16);
  assert.deepEqual((await S.openBlob(K, blob, 1n)).set.length, 3);
  await assert.rejects(S.openBlob(K, blob, 2n));
  await assert.rejects(S.sealBlob(K, { seed: 'x'.repeat(1100), set: [], created: 0 }, 1n), /at most 1024/);
});

test('#3993 the whole way: create with 2 of 3 servers, sign in with any two, a wrong PIN opens nothing', async () => {
  const seed = fill(32, 0x5e);
  const servers = [1, 2, 3].map((n) => ({ node: fill(32, n), key: S.oprfKeyPair({ seed: fill(32, 0x70 + n) }) }));
  const K = globalThis.crypto.getRandomValues(new Uint8Array(32));
  const shares = S.shamirSplit(K, 2, 3);
  const rev = 1n;
  const blob = await S.sealBlob(K, { seed: toHex(seed), set: servers.map((s) => toHex(s.node)), created: 1 }, rev);
  const owner = S.ownerKeyOf(seed);
  const outOf = (s, id, pin) => { const b = S.blindPin(pin, id, s.key.publicKey); return S.finalizePin(pin, id, b, S.evaluatePin(s.key.secretKey, id, b.blinded)); };
  const records = await Promise.all(servers.map(async (s, i) => {
    const id = S.lookupId(s.node, 'alice'), out = outOf(s, id, '123456'), auth = S.authKeyOf(out, id);
    const encShare = await S.sealShare(S.shareKeyOf(out, id), shares[i].y, id, rev);
    return S.encodeSyncRecord({ id, rev, threshold: 2, count: 3, index: i + 1, authPub: auth.pub, ownerPub: owner.pub, encShare, blob }, { signer: S.SIGNER_AUTH, secret: auth.secret });
  }));
  const signIn = async (which, pin) => {
    const got = [];
    for (const i of which) {
      const s = servers[i], id = S.lookupId(s.node, 'alice'), out = outOf(s, id, pin), rec = S.decodeSyncRecord(records[i]);
      assert.equal(rec.valid, true);
      got.push({ x: rec.index, y: await S.openShare(S.shareKeyOf(out, id), rec.encShare, id, rec.rev) });
    }
    const k = S.shamirJoin(got);
    return S.openBlob(k, S.decodeSyncRecord(records[which[0]]).blob, rev);
  };
  assert.equal((await signIn([0, 2], '123456')).seed, toHex(seed));
  assert.equal((await signIn([1, 2], '123456')).seed, toHex(seed));
  await assert.rejects(signIn([0, 1], '123457'), /do not open/);
});

test('#3993 SYNC_ANNOUNCE / RECORD / UNLOCK / FORGET: the bytes field by field, signed over all before, refused when altered', () => {
  const nodeSk = fill(32, 3), node = schnorr.getPublicKey(nodeSk), oprfPub = S.oprfKeyPair({ seed: fill(32, 4) }).publicKey;
  const a = S.encodeSyncAnnounce({ node, oprfPub, maxRecord: 1280, atMs: 0x0102030405060708n }, nodeSk);
  assert.equal(toHex(a.subarray(0, 1 + 2 + 32 + 32 + 2 + 8)), `540001${toHex(node)}${toHex(oprfPub)}05000102030405060708`);
  assert.equal(a.length, 141);
  const da = S.decodeSyncAnnounce(a);
  assert.equal(da.valid, true); assert.equal(da.atMs, 0x0102030405060708n); assert.equal(da.maxRecord, 1280); assert.deepEqual(da.oprfPub, oprfPub);
  assert.equal(S.decodeSyncAnnounce(Uint8Array.from(a, (x, i) => (i === 40 ? x ^ 1 : x))).valid, false);
  assert.ok(schnorr.verify(a.subarray(77), taggedHash('ARENA/v1/SyncAnnounce', a.subarray(0, 77)), node));

  const id = fill(32, 0x21), auth = S.authKeyOf(fill(64, 1), id), owner = S.ownerKeyOf(fill(32, 0x22));
  const encShare = fill(60, 0x60), blob = fill(100, 0xb0);
  const rec = { id, rev: 5n, threshold: 2, count: 3, index: 2, authPub: auth.pub, ownerPub: owner.pub, encShare, blob };
  const r = S.encodeSyncRecord(rec, { signer: S.SIGNER_AUTH, secret: auth.secret });
  // kanban #4588: a record is version 2 (the share masked, the auth key from K)
  const body = `550002${toHex(id)}0000000000000005020302${toHex(auth.pub)}${toHex(owner.pub)}${toHex(encShare)}0064${toHex(blob)}00`;
  assert.equal(toHex(r.subarray(0, r.length - 64)), body);
  const dr = S.decodeSyncRecord(r);
  assert.equal(dr.valid, true); assert.equal(dr.rev, 5n); assert.equal(dr.index, 2); assert.deepEqual(dr.blob, blob);
  assert.equal(dr.signedBy(S.authKeyOf(fill(64, 2), id).pub, owner.pub), false, 'not by another stored auth key');
  const ro = S.decodeSyncRecord(S.encodeSyncRecord(rec, { signer: S.SIGNER_OWNER, secret: owner.secret }));
  assert.equal(ro.signer, 1); assert.equal(ro.valid, true); assert.equal(ro.signedBy(auth.pub, S.ownerKeyOf(fill(32, 0x23)).pub), false);
  assert.equal(S.decodeSyncRecord(Uint8Array.from(r, (x, i) => (i === 60 ? x ^ 1 : x))).valid, false);
  assert.throws(() => S.encodeSyncRecord({ ...rec, blob: fill(1100, 1) }, { signer: 0, secret: auth.secret }), /blob/);
  assert.throws(() => S.encodeSyncRecord({ ...rec, threshold: 4, count: 6 }, { signer: 0, secret: auth.secret }));
  assert.throws(() => S.decodeSyncRecord(r.subarray(0, r.length - 1)));
  assert.throws(() => S.decodeSyncRecord(new Uint8Array(1281)));

  const u = S.encodeSyncUnlock({ id, atMs: 42n }, owner.secret);
  assert.equal(toHex(u.subarray(0, 43)), `560001${toHex(id)}000000000000002a`); assert.equal(u.length, 107);
  const du = S.decodeSyncUnlock(u);
  assert.equal(du.signedBy(owner.pub), true); assert.equal(du.signedBy(S.ownerKeyOf(fill(32, 9)).pub), false);
  const f = S.encodeSyncForget({ id, atMs: 43n }, { signer: S.SIGNER_AUTH, secret: auth.secret });
  assert.equal(toHex(f.subarray(0, 44)), `570001${toHex(id)}000000000000002b00`); assert.equal(f.length, 108);
  assert.equal(S.decodeSyncForget(f).signedBy(auth.pub, owner.pub), true);
  const fo = S.encodeSyncForget({ id, atMs: 43n }, { signer: S.SIGNER_OWNER, secret: owner.secret });
  assert.equal(S.decodeSyncForget(fo).signedBy(auth.pub, owner.pub), true); assert.equal(S.decodeSyncForget(fo).signedBy(auth.pub, S.ownerKeyOf(fill(32, 9)).pub), false);
  // POST /sync/open
  const nonce = fill(16, 0x0e);
  const sig = S.signOpen(auth.secret, id, nonce);
  assert.equal(S.openSigned(auth.pub, id, nonce, sig), true); assert.equal(S.openSigned(auth.pub, id, fill(16, 0x0f), sig), false);
});

test('kanban #4588: a version 2 share is masked (every output gives some share, none refused) and its auth key comes from K', () => {
  const id = fill(32, 0x31), out = fill(64, 0x41), share = fill(32, 0x51), K = fill(32, 0x61);
  const e = S.maskShare(out, id, share);
  assert.equal(e.length, 60); assert.deepEqual(e.subarray(32), new Uint8Array(28));
  assert.deepEqual(S.unmaskShare(out, id, e), share);
  const wrong = S.unmaskShare(Uint8Array.from(out, (x) => x ^ 1), id, e);
  assert.equal(wrong.length, 32); assert.notDeepEqual(wrong, share, 'another output gives another share, not a refusal');
  assert.throws(() => S.unmaskShare(out, id, fill(60, 6)), /version 2/);
  assert.deepEqual(S.recordAuthKeyOf(K, id).pub, S.recordAuthKeyOf(K, id).pub);
  assert.notDeepEqual(S.recordAuthKeyOf(K, id).pub, S.recordAuthKeyOf(K, fill(32, 0x32)).pub, 'bound to the id');
  assert.equal(S.SYNC_RECORD_VERSION, 2); assert.equal(S.SYNC_VERSION, 1, 'the announcement stays version 1');
});

test('#8435 the blob: the 12 words\' bytes sealed with the seed; left out when malformed or when a long wallet connection leaves no room', async () => {
  const K = new Uint8Array(32).fill(9), entropy = '11'.repeat(16), base = { seed: 'ab'.repeat(32), set: [], created: 1 };
  const open = async (more) => S.openBlob(K, await S.sealBlob(K, { ...base, ...more }, 1n), 1n);
  assert.equal((await open({ entropy })).entropy, entropy);
  assert.equal('entropy' in (await open({})), false);
  assert.equal('entropy' in (await open({ entropy: 'zz'.repeat(16) })), false);
  const room = 1024 - JSON.stringify({ v: 1, ...base, nwc: '' }).length, more = JSON.stringify({ entropy }).length - 1;
  assert.equal((await open({ entropy, nwc: 'n'.repeat(room - more) })).entropy, entropy, 'just fits');
  const long = await open({ entropy, nwc: 'n'.repeat(room - more + 1) });
  assert.equal('entropy' in long, false); assert.equal(long.seed, base.seed); assert.equal(long.nwc.length, room - more + 1);
});
