// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE PORTABLE WALLET'S CRYPTO (kanban #3930 step 1, #3993; spec §24C.1, rulings 11948, 11958-11961, 11980, 11982). The wallet seed is
// encrypted under a random key K; K is split by Shamir over GF(2^8) so that a threshold of sync servers of different operators must
// each release a share, and each releases it only to the right PIN through RFC 9497 POPRF (ristretto255-SHA512, mode 0x02) - the
// server never sees the PIN, and the lookup id it counts tries against is bound into its key (info = "ARENA/v1/SyncPin" || id).
//
// Shared by the page (the wallet) and the seat (the sync server): the curves are @noble/curves (ristretto255 OPRF, Ed25519, BIP-340
// secp256k1), HKDF is @noble/hashes, AES-256-GCM is WebCrypto (globalThis.crypto.subtle: every browser and Node 20+) - no new dependency.
//
//   lookup id   = tagged_hash("ARENA/v1/SyncLookup", server_node_pubkey || name), name NFKC, lower case, 3..32 of [a-z0-9._-]
//   out         = POPRF Finalize (64 bytes)
//   enc_share   = share XOR HKDF-SHA256(out, salt id, info "ARENA/v2/SyncShareMask", 32) || 28 zero bytes   (record version 2)
//   auth key    = Ed25519 from HKDF-SHA256(K, salt id, info "ARENA/v2/SyncAuth", 32)                       (record version 2)
//   owner key   = BIP-340 secp256k1, secret tagged_hash("ARENA/v1/SyncOwner", wallet seed) (the seed's child, as the node owner key is)
//   K           = 32 random bytes, Shamir over GF(2^8) (polynomial 0x11b), x = index 1..count
//   blob        = AES-256-GCM under K, AAD "ARENA/v1/SyncBlob" || rev (u64 BE), plaintext JSON { v: 1, seed, set: [node keys], created }
//
// ONE SERVER CANNOT TEST A PIN (kanban #4588, spec §24C.1: offline PIN trying needs a threshold of the player's servers). In record
// version 1 the share was sealed (AES-GCM) under a key of the server's own POPRF output, and the auth key came from that output too: the
// server holding the OPRF key ran Evaluate(its key, id, guess) over all PINs offline and checked each against its own auth_pub or enc_share,
// then opened the seed with one try at an honest holder. In version 2 nothing a record holds is checkable with one output: the share is
// only masked (every guess gives some share, none told apart) and the auth key comes from K, which takes a threshold of outputs. The page
// gets the masked share with its evaluation (one counted try), joins K from a threshold, opens the blob - the one check of the PIN - and
// only then signs the opens, with the K-derived key. Version 1 (shareKeyOf, sealShare, openShare, authKeyOf below) stays for reading old
// fixtures; a server takes no new version 1 record and the page never signs with a version 1 auth key.
//
// Wire formats (binary, big endian): SYNC_ANNOUNCE 0x54, SYNC_RECORD 0x55 (at most 1280 bytes), SYNC_UNLOCK 0x56, SYNC_FORGET 0x57 -
// encode*/decode* below; each signature is over tagged_hash(<its tag>, all bytes before it).
import { ristretto255_oprf, ed25519 } from '@noble/curves/ed25519.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { taggedHash } from '../../arena-protocol/src/hash.js';

export const SYNC_VERSION = 1;
/** kanban #4588: the record format whose share is masked and whose auth key comes from K (announce, unlock and forget stay at 1). */
export const SYNC_RECORD_VERSION = 2;
export const TYPE_SYNC_ANNOUNCE = 0x54;
export const TYPE_SYNC_RECORD = 0x55;
export const TYPE_SYNC_UNLOCK = 0x56;
export const TYPE_SYNC_FORGET = 0x57;
export const SYNC_RECORD_MAX = 1280;
export const SYNC_BLOB_MAX = 1024;          // ciphertext bytes, without nonce and tag
export const SIGNER_AUTH = 0;
export const SIGNER_OWNER = 1;
export const SYNC_TAGS = Object.freeze({
  lookup: 'ARENA/v1/SyncLookup', pin: 'ARENA/v1/SyncPin', announce: 'ARENA/v1/SyncAnnounce', record: 'ARENA/v1/SyncRecord',
  unlock: 'ARENA/v1/SyncUnlock', forget: 'ARENA/v1/SyncForget', open: 'ARENA/v1/SyncOpen', shareKey: 'ARENA/v1/SyncShareKey',
  auth: 'ARENA/v1/SyncAuth', owner: 'ARENA/v1/SyncOwner', blob: 'ARENA/v1/SyncBlob',
  shareMask: 'ARENA/v2/SyncShareMask', recordAuth: 'ARENA/v2/SyncAuth',   // kanban #4588, record version 2
});
/** Threshold and count a record may carry: default 2 of 3, at most 3 of 5 (spec §24C.1). */
export const SYNC_DEFAULT = Object.freeze({ threshold: 2, count: 3 });
export const SYNC_MAX_COUNT = 5;

const enc = new TextEncoder();
const utf8 = (s) => enc.encode(String(s));
const cat = (...parts) => { const n = parts.reduce((a, p) => a + p.length, 0), out = new Uint8Array(n); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };
const u8 = (n) => Uint8Array.of(n & 0xff);
const u16 = (n) => Uint8Array.of((n >>> 8) & 0xff, n & 0xff);
const u64 = (n) => { const b = new Uint8Array(8); let v = BigInt(n); for (let i = 7; i >= 0; i--) { b[i] = Number(v & 0xffn); v >>= 8n; } return b; };
const need = (b, len, what) => { if (!(b instanceof Uint8Array) || b.length !== len) throw new Error(`${what}: ${len} bytes`); return b; };

/** A reader over bytes that refuses to run past the end. */
function reader(bytes) {
  let o = 0;
  const take = (n, what) => { if (o + n > bytes.length) throw new Error(`truncated at ${what}`); const s = bytes.subarray(o, o + n); o += n; return s; };
  return {
    take, u8: (w) => take(1, w)[0], u16: (w) => { const b = take(2, w); return (b[0] << 8) | b[1]; },
    u64: (w) => { const b = take(8, w); let v = 0n; for (const x of b) v = (v << 8n) | BigInt(x); return v; },
    at: () => o, done: (what) => { if (o !== bytes.length) throw new Error(`${what}: ${bytes.length - o} trailing bytes`); },
  };
}

// ---- the name and the lookup id

/** The sign-in name as the servers hash it: NFKC, lower case, 3..32 of [a-z0-9._-]; or null. */
export function syncName(name) {
  const n = String(name ?? '').normalize('NFKC').toLowerCase();
  return /^[a-z0-9._-]{3,32}$/.test(n) ? n : null;
}
/** lookup id (32) = tagged_hash("ARENA/v1/SyncLookup", server_node_pubkey || name). */
export function lookupId(serverNodePubkey, name) {
  const n = syncName(name);
  if (!n) throw new Error('a sign-in name is 3..32 of a-z 0-9 . _ - (after NFKC, lower case)');
  return taggedHash(SYNC_TAGS.lookup, cat(need(serverNodePubkey, 32, 'server node key'), utf8(n)));
}

// ---- the POPRF (RFC 9497, ristretto255-SHA512, mode 0x02)

/** The POPRF's public info for one record: "ARENA/v1/SyncPin" || id - the server's key is tweaked by exactly the id it counts. */
export const pinInfo = (id) => cat(utf8(SYNC_TAGS.pin), need(id, 32, 'lookup id'));
const poprfOf = (id) => ristretto255_oprf.poprf(pinInfo(id));
/** The private input: the PIN's (or password's) UTF-8 bytes. */
export const pinInput = (pin) => utf8(String(pin));

/** A sync server's OPRF key pair: random, or derived from (seed, keyInfo) as RFC 9497 DeriveKeyPair. */
export function oprfKeyPair({ seed = null, keyInfo = utf8('ARENA/v1/SyncOprfKey') } = {}) {
  const o = ristretto255_oprf.poprf(new Uint8Array(0));
  return seed ? o.deriveKeyPair(seed, keyInfo) : o.generateKeyPair();
}
/** Client: blind the PIN for record `id` against the server's oprf_pub. -> { blind, blinded, tweakedKey } (keep blind and tweakedKey). */
export const blindPin = (pin, id, oprfPub, rng) => poprfOf(id).blind(pinInput(pin), oprfPub, ...(rng ? [rng] : []));
/** Server: evaluate a blinded element for record `id`. -> { evaluated (32), proof (64) }. */
export const evaluatePin = (secretKey, id, blinded, rng) => poprfOf(id).blindEvaluate(secretKey, blinded, ...(rng ? [rng] : []));
/** Client: check the proof and finalize. -> out (64). Throws on a bad proof. */
export const finalizePin = (pin, id, { blind, blinded, tweakedKey }, { evaluated, proof }) => poprfOf(id).finalize(pinInput(pin), blind, evaluated, blinded, proof, tweakedKey);
/** The output without the protocol (a test, or a server checking itself): Evaluate(sk, input, info). */
export const evaluateDirect = (secretKey, id, pin) => poprfOf(id).evaluate(secretKey, pinInput(pin));

// ---- the keys

/** share_key = HKDF-SHA256(out, salt id, info "ARENA/v1/SyncShareKey"), 32 bytes. */
export const shareKeyOf = (out, id) => hkdf(sha256, need(out, 64, 'POPRF output'), need(id, 32, 'lookup id'), utf8(SYNC_TAGS.shareKey), 32);
/** The auth key: Ed25519 from HKDF-SHA256(out, salt id, info "ARENA/v1/SyncAuth"). -> { secret (32 seed), pub (32) }. */
export function authKeyOf(out, id) {
  const secret = hkdf(sha256, need(out, 64, 'POPRF output'), need(id, 32, 'lookup id'), utf8(SYNC_TAGS.auth), 32);
  return { secret, pub: ed25519.getPublicKey(secret) };
}
// kanban #4588 (record version 2): the mask and the auth key, neither checkable with one server's POPRF output
const shareMaskOf = (out, id) => hkdf(sha256, need(out, 64, 'POPRF output'), need(id, 32, 'lookup id'), utf8(SYNC_TAGS.shareMask), 32);
/** enc_share (60) of version 2: share XOR mask(out, id) || 28 zero bytes - no tag, so a wrong PIN gives a wrong share, not a refusal. */
export function maskShare(out, id, share) {
  const m = shareMaskOf(out, id), y = need(share, 32, 'share'), e = new Uint8Array(60);
  for (let i = 0; i < 32; i++) e[i] = y[i] ^ m[i];
  return e;
}
/** The share (32) from a version 2 enc_share; throws when the 28 padding bytes are not zero (not a version 2 share). */
export function unmaskShare(out, id, encShare) {
  need(encShare, 60, 'enc_share');
  if (encShare.subarray(32).some((b) => b !== 0)) throw new Error('not a version 2 enc_share');
  const m = shareMaskOf(out, id), y = new Uint8Array(32);
  for (let i = 0; i < 32; i++) y[i] = encShare[i] ^ m[i];
  return y;
}
/** The auth key of a version 2 record: Ed25519 from HKDF-SHA256(K, salt id, info "ARENA/v2/SyncAuth"). -> { secret, pub }. */
export function recordAuthKeyOf(K, id) {
  const secret = hkdf(sha256, need(K, 32, 'K'), need(id, 32, 'lookup id'), utf8(SYNC_TAGS.recordAuth), 32);
  return { secret, pub: ed25519.getPublicKey(secret) };
}
/** The owner key: the wallet seed's child under "ARENA/v1/SyncOwner" (BIP-340). -> { secret, pub (32, x-only) }. */
export function ownerKeyOf(walletSeed) {
  if (!(walletSeed instanceof Uint8Array) || walletSeed.length < 16) throw new Error('a wallet seed of at least 16 bytes');
  const secret = taggedHash(SYNC_TAGS.owner, walletSeed);
  return { secret, pub: schnorr.getPublicKey(secret) };
}

// ---- Shamir over GF(2^8), polynomial 0x11b

const EXP = new Uint8Array(510), LOG = new Uint8Array(256);
{ let x = 1; for (let i = 0; i < 255; i++) { EXP[i] = x; LOG[x] = i; x ^= (x << 1) ^ ((x & 0x80) ? 0x11b : 0); x &= 0xff; } for (let i = 255; i < 510; i++) EXP[i] = EXP[i - 255]; }
// (generator 3: x*3 = x ^ xtime(x), reduced by 0x11b)
const gmul = (a, b) => (a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]]);
const gdiv = (a, b) => { if (b === 0) throw new Error('division by zero in GF(2^8)'); return a === 0 ? 0 : EXP[(LOG[a] + 255 - LOG[b]) % 255]; };
export const gf256 = Object.freeze({ mul: gmul, div: gdiv });

/**
 * Split `secret` into `count` shares of which any `threshold` give it back: per byte a random polynomial of degree threshold - 1 with the
 * byte as its constant, share i = its value at x = i (1..count). `random(n)` gives n random bytes (WebCrypto by default).
 * -> [{ x, y (Uint8Array, secret.length) }].
 */
export function shamirSplit(secret, threshold, count, random = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n))) {
  if (!(secret instanceof Uint8Array) || !secret.length) throw new Error('a secret of bytes');
  if (!Number.isInteger(threshold) || !Number.isInteger(count) || threshold < 2 || count < threshold || count > 255) throw new Error('2 <= threshold <= count <= 255');
  const coef = random(secret.length * (threshold - 1));
  const shares = Array.from({ length: count }, (_, i) => ({ x: i + 1, y: new Uint8Array(secret.length) }));
  // f(x) = secret + c1 x + ... + c_{t-1} x^{t-1}, by Horner: ((c_{t-1} x + c_{t-2}) x + ... + c1) x + secret
  for (let b = 0; b < secret.length; b++) {
    for (const s of shares) {
      let v = 0;
      for (let k = threshold - 2; k >= 0; k--) v = gmul(v, s.x) ^ coef[b * (threshold - 1) + k];
      s.y[b] = gmul(v, s.x) ^ secret[b];
    }
  }
  return shares;
}

/** The secret from `threshold` or more shares [{ x, y }] (distinct x in 1..255): Lagrange at x = 0. */
export function shamirJoin(shares) {
  if (!Array.isArray(shares) || shares.length < 2) throw new Error('at least 2 shares');
  const xs = shares.map((s) => s.x);
  if (xs.some((x) => !Number.isInteger(x) || x < 1 || x > 255) || new Set(xs).size !== xs.length) throw new Error('distinct share indexes 1..255');
  const len = shares[0].y.length;
  if (shares.some((s) => !(s.y instanceof Uint8Array) || s.y.length !== len)) throw new Error('shares of one length');
  const out = new Uint8Array(len);
  for (let i = 0; i < shares.length; i++) {
    let l = 1;   // Lagrange basis at 0: prod x_j / (x_j - x_i), minus is xor
    for (let j = 0; j < shares.length; j++) if (j !== i) l = gmul(l, gdiv(xs[j], xs[j] ^ xs[i]));
    for (let b = 0; b < len; b++) out[b] ^= gmul(shares[i].y[b], l);
  }
  return out;
}

// ---- AES-256-GCM (WebCrypto)

const subtle = () => { const s = globalThis.crypto && globalThis.crypto.subtle; if (!s) throw new Error('this runtime has no WebCrypto'); return s; };
const randomBytes = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n));
async function gcmSeal(key, plaintext, aad, nonce = randomBytes(12)) {
  const k = await subtle().importKey('raw', need(key, 32, 'AES-256 key'), 'AES-GCM', false, ['encrypt']);
  const ct = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv: need(nonce, 12, 'nonce'), additionalData: aad, tagLength: 128 }, k, plaintext));
  return cat(nonce, ct);   // nonce 12 | ciphertext | tag 16
}
async function gcmOpen(key, sealed, aad) {
  if (!(sealed instanceof Uint8Array) || sealed.length < 28) throw new Error('sealed bytes: nonce 12, ciphertext, tag 16');
  const k = await subtle().importKey('raw', need(key, 32, 'AES-256 key'), 'AES-GCM', false, ['decrypt']);
  try { return new Uint8Array(await subtle().decrypt({ name: 'AES-GCM', iv: sealed.subarray(0, 12), additionalData: aad, tagLength: 128 }, k, sealed.subarray(12))); }
  catch { throw new Error('the sealed bytes do not open under this key (wrong PIN, or altered)'); }
}
/** enc_share (60 = nonce 12, 32, tag 16): the share under share_key, AAD id || rev. */
export const sealShare = (shareKey, share, id, rev, nonce) => gcmSeal(shareKey, need(share, 32, 'share'), cat(need(id, 32, 'lookup id'), u64(rev)), nonce);
export const openShare = (shareKey, encShare, id, rev) => gcmOpen(shareKey, need(encShare, 60, 'enc_share'), cat(need(id, 32, 'lookup id'), u64(rev)));
/**
 * blob (nonce 12, ciphertext <= 1024, tag 16): { v: 1, seed (hex), set: [node keys hex], created[, nwc][, entropy] } under K, AAD "ARENA/v1/SyncBlob" || rev.
 * nwc (kanban #4887): the player's Nostr Wallet Connect URI - a secret, so only here, inside the sealed blob, never beside it.
 * entropy (#8435): the 16 bytes of the wallet's 12 words as 32 hex, as secret as the seed. Left out where it does not fit beside a long nwc;
 * a blob without it opens the same wallet.
 */
export async function sealBlob(K, { seed, set, created, nwc = null, entropy = null }, rev, nonce) {
  const fields = { v: 1, seed, set, created, ...(typeof nwc === 'string' && nwc ? { nwc } : {}) };
  let plain = utf8(JSON.stringify(fields));
  if (typeof entropy === 'string' && /^[0-9a-f]{32}$/.test(entropy)) { const more = utf8(JSON.stringify({ ...fields, entropy })); if (more.length <= SYNC_BLOB_MAX) plain = more; }
  if (plain.length > SYNC_BLOB_MAX) throw new Error(`the blob is ${plain.length} bytes, at most ${SYNC_BLOB_MAX}`);
  return gcmSeal(K, plain, cat(utf8(SYNC_TAGS.blob), u64(rev)), nonce);
}
export async function openBlob(K, blob, rev) {
  const j = JSON.parse(new TextDecoder().decode(await gcmOpen(K, blob, cat(utf8(SYNC_TAGS.blob), u64(rev)))));
  if (!j || j.v !== 1) throw new Error('not a version 1 wallet blob');
  return j;
}

// ---- the wire formats

const bip340Sign = (tag, body, secret) => schnorr.sign(taggedHash(tag, body), secret);
const bip340Ok = (tag, body, sig, pub) => { try { return schnorr.verify(sig, taggedHash(tag, body), pub); } catch { return false; } };
const edSign = (tag, body, secret) => ed25519.sign(taggedHash(tag, body), secret);
// "no PIN yet" is an auth key of 32 zero bytes: it is nobody's key, so nothing is signed by it; strict verification refuses the other keys without an owner as well
const edOk = (tag, body, sig, pub) => { try { return pub.some((x) => x !== 0) && ed25519.verify(sig, taggedHash(tag, body), pub, { zip215: false }); } catch { return false; } };

/** SYNC_ANNOUNCE: type | version u16 | node (32) | oprf_pub (32) | max_record u16 | at_ms u64 | sig (64, BIP-340 by the node key). */
export function encodeSyncAnnounce({ version = SYNC_VERSION, node, oprfPub, maxRecord = SYNC_RECORD_MAX, atMs }, nodeSecret) {
  const body = cat(u8(TYPE_SYNC_ANNOUNCE), u16(version), need(node, 32, 'node'), need(oprfPub, 32, 'oprf_pub'), u16(maxRecord), u64(atMs));
  return cat(body, bip340Sign(SYNC_TAGS.announce, body, nodeSecret));
}
export function decodeSyncAnnounce(bytes) {
  const r = reader(bytes);
  if (r.u8('type') !== TYPE_SYNC_ANNOUNCE) throw new Error('not a SYNC_ANNOUNCE');
  const a = { version: r.u16('version'), node: r.take(32, 'node'), oprfPub: r.take(32, 'oprf_pub'), maxRecord: r.u16('max_record'), atMs: r.u64('at_ms') };
  const end = r.at(); a.sig = r.take(64, 'sig'); r.done('SYNC_ANNOUNCE');
  a.valid = bip340Ok(SYNC_TAGS.announce, bytes.subarray(0, end), a.sig, a.node);
  return a;
}

/**
 * SYNC_RECORD (at most 1280 bytes): type | version u16 | id (32) | rev u64 | threshold u8 | count u8 | index u8 (1..count) |
 * auth_pub (32, Ed25519) | owner_pub (32, x-only) | enc_share (60) | blob_len u16 | blob | signer u8 (0 auth, 1 owner) | sig (64).
 * `sign`: { signer: SIGNER_AUTH, secret: auth seed } or { signer: SIGNER_OWNER, secret: owner secret }.
 */
export function encodeSyncRecord(rec, { signer, secret }) {
  const { version = SYNC_RECORD_VERSION, id, rev, threshold, count, index, authPub, ownerPub, encShare, blob } = rec;
  if (!(threshold >= 2 && threshold <= count && count <= SYNC_MAX_COUNT)) throw new Error(`2 <= threshold <= count <= ${SYNC_MAX_COUNT}`);
  if (!(index >= 1 && index <= count)) throw new Error('index is 1..count');
  if (!(blob instanceof Uint8Array) || blob.length < 28 || blob.length > SYNC_BLOB_MAX + 28) throw new Error(`blob: nonce 12, ciphertext <= ${SYNC_BLOB_MAX}, tag 16`);
  if (signer !== SIGNER_AUTH && signer !== SIGNER_OWNER) throw new Error('signer 0 (auth key) or 1 (owner key)');
  const body = cat(u8(TYPE_SYNC_RECORD), u16(version), need(id, 32, 'id'), u64(rev), u8(threshold), u8(count), u8(index), need(authPub, 32, 'auth_pub'),
    need(ownerPub, 32, 'owner_pub'), need(encShare, 60, 'enc_share'), u16(blob.length), blob, u8(signer));
  const sig = signer === SIGNER_AUTH ? edSign(SYNC_TAGS.record, body, secret) : bip340Sign(SYNC_TAGS.record, body, secret);
  const out = cat(body, sig);
  if (out.length > SYNC_RECORD_MAX) throw new Error(`a SYNC_RECORD is at most ${SYNC_RECORD_MAX} bytes`);
  return out;
}
/** A record read; `valid` is its signature by the key it names (auth_pub or owner_pub) - a replacement is checked against the STORED keys. */
export function decodeSyncRecord(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length > SYNC_RECORD_MAX) throw new Error(`a SYNC_RECORD is at most ${SYNC_RECORD_MAX} bytes`);
  const r = reader(bytes);
  if (r.u8('type') !== TYPE_SYNC_RECORD) throw new Error('not a SYNC_RECORD');
  const rec = { version: r.u16('version'), id: r.take(32, 'id'), rev: r.u64('rev'), threshold: r.u8('threshold'), count: r.u8('count'), index: r.u8('index'),
    authPub: r.take(32, 'auth_pub'), ownerPub: r.take(32, 'owner_pub'), encShare: r.take(60, 'enc_share') };
  const blobLen = r.u16('blob_len');
  if (blobLen < 28 || blobLen > SYNC_BLOB_MAX + 28) throw new Error('blob_len out of range');
  rec.blob = r.take(blobLen, 'blob');
  rec.signer = r.u8('signer');
  const end = r.at(); rec.sig = r.take(64, 'sig'); r.done('SYNC_RECORD');
  if (!(rec.threshold >= 2 && rec.threshold <= rec.count && rec.count <= SYNC_MAX_COUNT && rec.index >= 1 && rec.index <= rec.count)) throw new Error('threshold, count or index out of range');
  if (rec.signer !== SIGNER_AUTH && rec.signer !== SIGNER_OWNER) throw new Error('signer is 0 or 1');
  rec.body = bytes.subarray(0, end);
  rec.signedBy = (authPub, ownerPub) => (rec.signer === SIGNER_AUTH ? edOk(SYNC_TAGS.record, rec.body, rec.sig, authPub) : bip340Ok(SYNC_TAGS.record, rec.body, rec.sig, ownerPub));
  rec.valid = rec.signedBy(rec.authPub, rec.ownerPub);
  return rec;
}

/** SYNC_UNLOCK: type | version u16 | id (32) | at_ms u64 | sig (64, BIP-340 by the owner key). */
export function encodeSyncUnlock({ version = SYNC_VERSION, id, atMs }, ownerSecret) {
  const body = cat(u8(TYPE_SYNC_UNLOCK), u16(version), need(id, 32, 'id'), u64(atMs));
  return cat(body, bip340Sign(SYNC_TAGS.unlock, body, ownerSecret));
}
export function decodeSyncUnlock(bytes) {
  const r = reader(bytes);
  if (r.u8('type') !== TYPE_SYNC_UNLOCK) throw new Error('not a SYNC_UNLOCK');
  const u = { version: r.u16('version'), id: r.take(32, 'id'), atMs: r.u64('at_ms') };
  const end = r.at(); u.sig = r.take(64, 'sig'); r.done('SYNC_UNLOCK');
  const body = bytes.subarray(0, end);
  u.signedBy = (ownerPub) => bip340Ok(SYNC_TAGS.unlock, body, u.sig, ownerPub);
  return u;
}

/** SYNC_FORGET: type | version u16 | id (32) | at_ms u64 | signer u8 | sig (64, Ed25519 by the auth key or BIP-340 by the owner key). */
export function encodeSyncForget({ version = SYNC_VERSION, id, atMs }, { signer, secret }) {
  if (signer !== SIGNER_AUTH && signer !== SIGNER_OWNER) throw new Error('signer 0 (auth key) or 1 (owner key)');
  const body = cat(u8(TYPE_SYNC_FORGET), u16(version), need(id, 32, 'id'), u64(atMs), u8(signer));
  return cat(body, signer === SIGNER_AUTH ? edSign(SYNC_TAGS.forget, body, secret) : bip340Sign(SYNC_TAGS.forget, body, secret));
}
export function decodeSyncForget(bytes) {
  const r = reader(bytes);
  if (r.u8('type') !== TYPE_SYNC_FORGET) throw new Error('not a SYNC_FORGET');
  const f = { version: r.u16('version'), id: r.take(32, 'id'), atMs: r.u64('at_ms'), signer: r.u8('signer') };
  const end = r.at(); f.sig = r.take(64, 'sig'); r.done('SYNC_FORGET');
  if (f.signer !== SIGNER_AUTH && f.signer !== SIGNER_OWNER) throw new Error('signer is 0 or 1');
  const body = bytes.subarray(0, end);
  f.signedBy = (authPub, ownerPub) => (f.signer === SIGNER_AUTH ? edOk(SYNC_TAGS.forget, body, f.sig, authPub) : bip340Ok(SYNC_TAGS.forget, body, f.sig, ownerPub));
  return f;
}

/** POST /sync/open: Ed25519 by the auth key over tagged_hash("ARENA/v1/SyncOpen", id || nonce (16)). */
export const signOpen = (authSecret, id, nonce) => ed25519.sign(taggedHash(SYNC_TAGS.open, cat(need(id, 32, 'id'), need(nonce, 16, 'nonce'))), authSecret);
export const openSigned = (authPub, id, nonce, sig) => edOk(SYNC_TAGS.open, cat(need(id, 32, 'id'), need(nonce, 16, 'nonce')), sig, authPub);
