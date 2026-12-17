// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE SIGNED NETWORK MANIFEST (kanban #5125, spec ruling on #5202 point 1, 2026-12-16): the facts of a network that a rule reads and that are
// neither a constant in code nor a setting - signed by the release key set, as a game manifest of the release developer set is. Its first
// (and so far only) fact is the network's FASTEST BLOCK INTERVAL: mainnet 5 min, testnet4 1 min (its 20-minute rule bursts), regtest 10 s.
// A paid day round's lock expiry is read from it (lock-expiry.js dayExpiryBlocks):
//     expiry height = the posting's census height + 2 x (1,440 min / the fastest block interval) + 144
//
// THE BYTES (all big-endian):
//     body      u8 format (1) | network_id (32) | fastest_block_interval_s u32
//     id        tagged_hash("ARENA/v1/NetworkManifest", body)          - what every key signs
//     signed    body | u8 n | n x (u8 key index, 64-byte Ed25519 signature over the id), indices ascending and distinct
// A manifest stands with the release key set's threshold of distinct keys (2 of 3) on mainnet; on testnet4 and regtest with one key of the set
// (the owner's ruling for test builds, kanban #5124: release key 2 alone signs testnet). The key indices are the set's keys in ascending order,
// as manifest.js orders a developer key set.
//
// NO CURVE HERE, as everywhere in this package: `verify(signature, digest, key)` is handed in (arena-node ed25519.js). The signed manifests the
// build ships are in network-manifests.js; a seat verifies them when it starts (registerNetworkManifests) and only a verified one is read. A
// network without a standing manifest has no fastest block interval, and a rule that needs it refuses by name.
import { Writer, Reader } from './encode.js';
import { taggedHash } from './hash.js';
import { toHex, fromHex, isBytes32 } from './bytes.js';
import { SIGNED_NETWORK_MANIFESTS } from './network-manifests.js';

export const TAG_NETWORK_MANIFEST = 'ARENA/v1/NetworkManifest';
export const NETWORK_MANIFEST_FORMAT = 1;
const SIG_BYTES = 64;

/** The body's bytes: { networkId (32 bytes), fastestBlockIntervalS (whole seconds, 1 .. 86,400) }. */
export function encodeNetworkManifestBody(m) {
  if (!m || !isBytes32(m.networkId)) throw new Error('a network manifest names its 32-byte network id');
  const s = m.fastestBlockIntervalS;
  if (!Number.isInteger(s) || s < 1 || s > 86400) throw new Error('a network manifest names its fastest block interval: 1 to 86,400 whole seconds');
  const w = new Writer();
  w.u8(NETWORK_MANIFEST_FORMAT);
  w.bytes32(m.networkId);
  w.u32(s);
  return w.finish();
}

/** What the keys sign: the tagged hash of the body. */
export const networkManifestId = (m) => taggedHash(TAG_NETWORK_MANIFEST, encodeNetworkManifestBody(m));

/** The manifest on the wire: its body, then its signatures. */
export function encodeSignedNetworkManifest(m) {
  const body = encodeNetworkManifestBody(m);
  const sigs = Array.isArray(m.signatures) ? m.signatures : [];
  if (!sigs.length || sigs.length > 16) throw new Error('a signed network manifest carries 1 to 16 signatures');
  let last = -1;
  for (const s of sigs) {
    if (!s || !Number.isInteger(s.index) || s.index <= last || s.index > 15) throw new Error('its signatures name key indices 0 to 15, ascending and distinct');
    if (!(s.signature instanceof Uint8Array) || s.signature.length !== SIG_BYTES) throw new Error(`each signature is ${SIG_BYTES} bytes`);
    last = s.index;
  }
  const out = new Uint8Array(body.length + 1 + sigs.length * (1 + SIG_BYTES));
  out.set(body, 0);
  let at = body.length;
  out[at++] = sigs.length;
  for (const s of sigs) { out[at++] = s.index; out.set(s.signature, at); at += SIG_BYTES; }
  return out;
}

/** -> { networkId, fastestBlockIntervalS, signatures: [{ index, signature }] }; throws on anything else (trailing bytes too). */
export function decodeSignedNetworkManifest(bytes) {
  const r = new Reader(bytes instanceof Uint8Array ? bytes : fromHex(String(bytes)));
  const format = r.u8();
  if (format !== NETWORK_MANIFEST_FORMAT) throw new Error(`network manifest format ${format} is not ${NETWORK_MANIFEST_FORMAT}`);
  const networkId = r.bytes32();
  const fastestBlockIntervalS = r.u32();
  const n = r.u8();
  const signatures = [];
  for (let i = 0; i < n; i++) signatures.push({ index: r.u8(), signature: r.bytes(SIG_BYTES) });
  r.end();
  const m = { networkId, fastestBlockIntervalS, signatures };
  encodeSignedNetworkManifest(m);   // the same checks as writing it (range, order, count)
  return m;
}

/**
 * DOES IT STAND? `keySet` { threshold, keys: [32-byte keys, ascending] } - the release key set; `network` 'mainnet' | 'testnet4' | 'regtest' |
 * 'devnet' (the name of the network it names, constants.js networkOf); `verify(sig, digest, key)` Ed25519. -> { ok, by } | { ok: false, why }.
 * Mainnet needs the set's threshold of distinct keys; a test network one key of the set (kanban #5124).
 */
export function networkManifestStands(m, { keySet, network, verify }) {
  if (!m || !Array.isArray(m.signatures) || !m.signatures.length) return { ok: false, why: 'that network manifest carries no signature' };
  if (!keySet || !Array.isArray(keySet.keys) || !Number.isInteger(keySet.threshold)) return { ok: false, why: 'no release key set to check it against' };
  if (typeof verify !== 'function') return { ok: false, why: 'no verifier to check its signatures' };
  let id; try { id = networkManifestId(m); } catch (e) { return { ok: false, why: `that network manifest does not encode: ${e.message}` }; }
  const by = new Set();
  for (const s of m.signatures) {
    const key = keySet.keys[s.index];
    if (!key) return { ok: false, why: `a signature names key ${s.index}, which is not one of the release key set's` };
    let ok = false; try { ok = verify(s.signature, id, key) === true; } catch { ok = false; }
    if (!ok) return { ok: false, why: `its signature by key ${toHex(key).slice(0, 16)} does not verify` };
    by.add(toHex(key));
  }
  const need = network === 'mainnet' ? keySet.threshold : 1;
  if (by.size < need) return { ok: false, why: `${by.size} release key(s) signed that ${network} network manifest, ${need} needed` };
  return { ok: true, by: [...by] };
}

/**
 * THE RELEASE KEY SET (the installer's pinned set, release-verify.js PINNED_KEYSET; a test holds the two equal): 2 of 3, its Ed25519 public keys
 * in ascending order - a signature's key index is its place here.
 */
export const RELEASE_KEY_SET = Object.freeze({ threshold: 2, keys: Object.freeze([
  '5fca22462162d1b75cea8cee12684243eac20ddaba11466c6dc392e5b6c7fe95',
  '7ef3d6e6471b36e771da1e6e29432907ef22e35e422e8bf2893d55cec5c4c78e',
  'ce8d1ee7c371883e7c2e843f243ee6c648d3952a14f9e1eabf71e8cc5a90c892',
].map(fromHex)) });

// THE MANIFESTS THIS PROCESS HOLDS, VERIFIED: network id hex -> { fastestBlockIntervalS }. Filled by registerNetworkManifest only.
const held = new Map();

/** Verify a signed network manifest and hold it (a seat at start, a test). -> { ok, networkId } | { ok: false, why }. Never holds one that does not stand. */
export function registerNetworkManifest(bytes, { keySet, network, verify }) {
  let m; try { m = decodeSignedNetworkManifest(bytes); } catch (e) { return { ok: false, why: `that network manifest does not decode: ${e.message}` }; }
  const s = networkManifestStands(m, { keySet, network, verify });
  if (!s.ok) return s;
  held.set(toHex(m.networkId), Object.freeze({ fastestBlockIntervalS: m.fastestBlockIntervalS, by: s.by }));
  return { ok: true, networkId: toHex(m.networkId), fastestBlockIntervalS: m.fastestBlockIntervalS };
}

/** The fastest block interval of `networkId` in ms (BigInt) from a held, verified network manifest - or null when none is held. */
export function manifestFastestBlockMs(networkId) {
  let k; try { k = typeof networkId === 'string' ? networkId.toLowerCase() : toHex(networkId); } catch { return null; }
  const h = held.get(k);
  return h ? BigInt(h.fastestBlockIntervalS) * 1000n : null;
}

/**
 * A SEAT AT START: verify every network manifest this build ships (network-manifests.js) and hold those that stand. `keySet` the release key
 * set (manifest order: keys ascending), `verify` Ed25519, `networkOf(networkIdBytes)` -> network name. -> [{ network, ok, why? }].
 */
export function registerShippedNetworkManifests({ keySet = RELEASE_KEY_SET, verify, networkOf }) {
  const out = [];
  for (const [network, hex] of Object.entries(SIGNED_NETWORK_MANIFESTS)) {
    let named = null; try { named = networkOf(decodeSignedNetworkManifest(fromHex(hex)).networkId); } catch { named = null; }
    if (named !== network) { out.push({ network, ok: false, why: `the manifest shipped as ${network} names network ${named}` }); continue; }
    const r = registerNetworkManifest(fromHex(hex), { keySet, network, verify });
    out.push({ network, ...r });
  }
  return out;
}

/**
 * THE LOGIN PAGE'S CLIENT: the shipped manifests held as the build carries them. The page has no curve; its whole bundle is the signed,
 * checked artifact (the login page verifies its hash), and every seat checks the same numbers again at its door with the signatures verified.
 */
export function holdShippedNetworkManifestsAsBuilt() {
  for (const hex of Object.values(SIGNED_NETWORK_MANIFESTS)) {
    try { const m = decodeSignedNetworkManifest(fromHex(hex)); held.set(toHex(m.networkId), Object.freeze({ fastestBlockIntervalS: m.fastestBlockIntervalS, by: ['build'] })); } catch { /* not held */ }
  }
}

/** Forget every held manifest (tests only). */
export function forgetNetworkManifests() { held.clear(); }
