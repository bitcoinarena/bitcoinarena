#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// COMBINE AND CHECK A 2.0 MANIFEST'S SIGNATURES (kanban #3989, ruling 12109; as tools/release/combine-sigs.mjs for a release, #3920).
// Reads the parts tools/manifest-v40/sign-part.mjs wrote for the game's body (<game>-v<version>-<body id 16>.sig-<key16> and
// .handover-<key16>), keeps those that verify by a key of the body's set (or, for a handover, by its parent's developer), and writes
//     <dir>/<game>-v<version>-<body id 16>.manifest.hex     the signed manifest, as a game's plugin file carries it
// only when it stands as a node checks it (manifest.js manifestStands, against its parent): at least the set's threshold of distinct keys,
// and - when its developer is not its parent's (Next Block v8, RPS v15, Up or Down v27 leave their old keys) - the parent's handover.
// Exits 1, writing nothing, below that: a manifest one key signed, or one without its handover, is never written.
//
//     node tools/manifest-v40/combine-sigs.mjs <game> [--dir <dir>] [--testnet-key2]
// --testnet-key2 (kanban #5124, owner decision 2026-12-15): writes the release set's manifest with release key 2's signature alone - it stands
// only on a testnet4 build (manifest.js testnetKey2Stands); a mainnet build refuses it. Without the flag, below the threshold nothing is written.
import { readFileSync, writeFileSync, readdirSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { createPublicKey, verify as edVerify } from 'node:crypto';
import { encodeManifest, gameIdOf, manifestBodyId, manifestStands, hasKeySet, testnetKey2Stands } from '../../packages/arena-protocol/src/manifest.js';
import { toHex } from '../../packages/arena-protocol/src/hash.js';
import { partName, keysOf } from './sign-part.mjs';

export const verifyEd25519 = (sig, msg, key) => {
  try {
    const pub = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(key)]), format: 'der', type: 'spki' });
    return edVerify(null, Buffer.from(msg), pub, Buffer.from(sig));
  } catch { return false; }
};

/** The valid parts of `kind` ('sig' | 'handover') in `dir` for `body`, by `dev`'s keys: [{ index, signature }] ascending, one per key. */
function partsOf(dir, body, kind, dev, log) {
  const name = `${partName(body)}.${kind}-`, digest = manifestBodyId(body), { keys } = keysOf(dev), got = new Map();
  for (const f of readdirSync(dir).filter((x) => x.startsWith(name))) {
    const k16 = f.slice(name.length);
    let sig; try { sig = new Uint8Array(Buffer.from(readFileSync(join(dir, f), 'utf8').trim(), 'base64')); } catch { sig = null; }
    const index = keys.findIndex((k) => k.startsWith(k16) && sig && sig.length === 64 && verifyEd25519(sig, digest, Buffer.from(k, 'hex')));
    if (index < 0 || !/^[0-9a-f]{16}$/.test(k16)) { log(`${f}: not a valid ${kind === 'sig' ? 'signature by a key of its set' : 'handover by its parent\'s developer'}: ignored`); continue; }
    got.set(index, sig);
  }
  return [...got].sort((a, b) => a[0] - b[0]).map(([index, signature]) => ({ index, signature }));
}

/**
 * COMBINE: `body` the unsigned body, `parent` the manifest it builds on (null for a first version), `dir` the parts. Answers { ok, why,
 * manifest, gameId, file, signedBy, handover }; writes the manifest only when it stands.
 */
export function combine({ body, parent = null, dir, log = console.log, write = true, testnetKey2 = false }) {
  if (!hasKeySet(body)) return { ok: false, why: `${body.gameName} v${body.version} names no developer key set` };
  const { threshold, keys } = keysOf(body);
  const signatures = partsOf(dir, body, 'sig', body, log);
  log(`${partName(body)}: signed by ${signatures.length} of ${keys.length} keys of its set (${threshold} needed): ${signatures.length >= threshold ? 'OK' : 'NOT ENOUGH'}`);
  for (const s of signatures) log(`  index ${s.index}: ${keys[s.index]}`);
  const key2Only = testnetKey2 && signatures.length < threshold && testnetKey2Stands(body, signatures.map((s) => keys[s.index]));
  if (key2Only) log('TESTNET ONLY (kanban #5124): release key 2 alone - a testnet4 build takes it, a mainnet build refuses it');
  if (signatures.length < threshold && !key2Only) return { ok: false, why: `${signatures.length} of ${threshold} signatures: not written` };
  const moves = !!parent && toHex(parent.gameDevPubkey) !== toHex(body.gameDevPubkey);
  let handover;
  if (moves) {
    const p = keysOf(parent);
    handover = partsOf(dir, body, 'handover', parent, log);
    log(`handover by its parent v${parent.version}'s developer ${toHex(parent.gameDevPubkey).slice(0, 16)}: ${handover.length} of ${p.threshold} needed: ${handover.length >= p.threshold ? 'OK' : 'MISSING'}`);
    if (handover.length < p.threshold) return { ok: false, why: `its developer is not its parent's and its handover has ${handover.length} of ${p.threshold} signatures: not written (without it, it would be a new game, not an update)` };
  }
  const manifest = { ...body, signatures, ...(moves ? { handover } : {}) };
  const st = manifestStands(manifest, { verify: verifyEd25519, parentOf: (id) => (parent && toHex(id) === toHex(gameIdOf(parent)) ? parent : null) });
  if (!st.ok) return { ok: false, why: `it does not stand: ${st.why}` };
  const file = join(dir, `${partName(body)}${key2Only ? '.testnet-key2' : ''}.manifest.hex`);
  if (write) writeFileSync(file, toHex(encodeManifest(manifest)) + '\n');
  log(`${write ? file : '(not written)'}: game ${toHex(st.gameId)}${moves ? ', handed over' : ''}`);
  return { ok: true, manifest, gameId: toHex(st.gameId), file, signedBy: signatures.map((s) => keys[s.index]), handover: moves, ...(key2Only ? { testnetKey2: true } : {}) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const a = process.argv.slice(2), i = a.indexOf('--dir'), dir = i >= 0 ? a[i + 1] : '.';
  const game = a.find((x, k) => !x.startsWith('--') && a[k - 1] !== '--dir');
  if (!game) { console.error('usage: combine-sigs.mjs <game> [--dir <dir>]'); process.exit(2); }
  const { bodyOf, parentOf, V40_GAMES } = await import('../manifest-v40.mjs');
  if (!V40_GAMES.includes(game)) { console.error(`${game}: not one of ${V40_GAMES.join(', ')}`); process.exit(2); }
  const r = combine({ body: await bodyOf(game), parent: await parentOf(game), dir, testnetKey2: a.includes('--testnet-key2') });
  if (!r.ok) console.error(r.why);
  process.exit(r.ok ? 0 : 1);
}
