#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ONE KEY'S PART OF A 2.0 MANIFEST'S SIGNATURE (kanban #3989; the owner's decision in card comment 12108, the spec's ruling 12109): the
// manifests of tools/manifest-v40.mjs are signed by the release key set, 2 of 3, the way a release is (tools/release/sign-part.mjs,
// combine-sigs.mjs, #3920). Each key holder runs this on his own machine with his own key; it signs the body's id - the tagged digest a
// developer signs (manifest.js manifestBodyId), never a release file's bytes - and writes the signature beside the others as
//     <dir>/<game>-v<version>-<body id, 16 hex>.sig-<public key, 16 hex>         a key of the body's set
//     <dir>/<game>-v<version>-<body id, 16 hex>.handover-<public key, 16 hex>    --handover: the parent's developer key handing the game over
// (base64, one line). tools/manifest-v40/combine-sigs.mjs then checks the parts and writes the manifest, or refuses below the threshold.
//
//     node tools/manifest-v40/sign-part.mjs <game> <private key> [--dir <dir>]
//     node tools/manifest-v40/sign-part.mjs <game> <old developer key> --handover [--dir <dir>]
//
// The key is a PKCS#8 pem as tools/release/sign-part.mjs takes it (an encrypted one asks for its passphrase on the terminal, never stored
// or printed; a plain one must be mode 0600), or a developer key file of the dev client (arena-donor game-key: game-dev.pkcs8, DER, 0600,
// or the directory holding it). A key that is not one of the body's set (or, with --handover, not the parent's developer) is refused
// before anything is signed. Prints only public values.
import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { readFileSync, writeFileSync, statSync, existsSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { manifestBodyId, hasKeySet } from '../../packages/arena-protocol/src/manifest.js';
import { toHex } from '../../packages/arena-protocol/src/hash.js';

const die = (m) => { console.error(m); process.exit(2); };

/** The base name of a body's parts: game, version and the body id's first 16 hex (a part of another body is never combined with it). */
export const partName = (body) => `${body.gameName}-v${body.version}-${toHex(manifestBodyId(body)).slice(0, 16)}`;

/** The developer's keys (hex) and threshold: a key set's, or a single key's (threshold 1). */
export const keysOf = (m) => (hasKeySet(m) ? { keys: m.devKeySet.keys.map(toHex), threshold: m.devKeySet.threshold } : { keys: [toHex(m.gameDevPubkey)], threshold: 1 });

const pubHex = (priv) => createPublicKey(priv).export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex');

/** A private key from a file: a pem (via tools/release/sign-part.mjs loadKey: passphrase when encrypted), or a dev client's DER key. */
export async function loadAnyKey(file, { ask } = {}) {
  let path = file;
  if (existsSync(path) && statSync(path).isDirectory()) path = join(path, 'game-dev.pkcs8');
  if (!existsSync(path)) die(`${path}: no such key file`);
  const raw = readFileSync(path);
  if (raw.subarray(0, 32).toString('latin1').includes('-----BEGIN')) {
    const { loadKey } = await import('../release/sign-part.mjs');
    return loadKey(path, ask ? { ask } : {});
  }
  if (process.platform !== 'win32' && (statSync(path).mode & 0o077)) die(`${path} is not encrypted and must be mode 600`);
  let key; try { key = createPrivateKey({ key: raw, format: 'der', type: 'pkcs8' }); } catch { die(`${path} is not a private key (pem or PKCS#8 DER)`); }
  if (key.asymmetricKeyType !== 'ed25519') die(`${path} is not an Ed25519 key`);
  return key;
}

/**
 * SIGN ONE PART: `body` the manifest body (unsigned), `priv` a KeyObject, `parent` the manifest it builds on (for --handover), `dir` where
 * the part is written. Refuses a key that may not sign this part. Answers { file, pub, index } (index in the set it signs for).
 */
export function signPart({ body, priv, dir, handover = false, parent = null }) {
  const pub = pubHex(priv);
  let index;
  if (handover) {
    if (!parent) throw new Error(`${body.gameName} v${body.version} has no parent: a first version needs no handover`);
    if (toHex(parent.gameDevPubkey) === toHex(body.gameDevPubkey)) throw new Error('its developer is its parent\'s: no handover is needed');
    index = keysOf(parent).keys.indexOf(pub);
    if (index < 0) throw new Error(`${pub.slice(0, 16)} is not the developer of its parent v${parent.version} (${keysOf(parent).keys.map((k) => k.slice(0, 16)).join(', ')}): not signed`);
  } else {
    if (!hasKeySet(body)) throw new Error(`${body.gameName} v${body.version} names no developer key set`);
    index = keysOf(body).keys.indexOf(pub);
    if (index < 0) throw new Error(`${pub.slice(0, 16)} is not a key of its developer set (${keysOf(body).keys.map((k) => k.slice(0, 16)).join(', ')}): not signed`);
  }
  const digest = Buffer.from(manifestBodyId(body));
  const sig = sign(null, digest, priv);
  if (!verify(null, digest, createPublicKey(priv), sig)) throw new Error('the signature does not verify');
  const file = join(dir, `${partName(body)}.${handover ? 'handover' : 'sig'}-${pub.slice(0, 16)}`);
  writeFileSync(file, sig.toString('base64') + '\n');
  return { file, pub, index };
}

async function main(argv) {
  const at = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : null; };
  const handover = argv.includes('--handover');
  const dir = at('--dir') || '.';
  const [game, keyFile] = argv.filter((x, i) => !x.startsWith('--') && argv[i - 1] !== '--dir');
  if (!game || !keyFile) die('usage: sign-part.mjs <game> <private key> [--handover] [--dir <dir>]');
  const { bodyOf, parentOf, V40_GAMES } = await import('../manifest-v40.mjs');
  if (!V40_GAMES.includes(game)) die(`${game}: not one of ${V40_GAMES.join(', ')}`);
  const body = await bodyOf(game), parent = await parentOf(game);
  const priv = await loadAnyKey(keyFile);
  let r; try { r = signPart({ body, priv, dir, handover, parent }); } catch (e) { die(e.message); }
  console.log(`${r.file}: ${handover ? `handover of ${game} v${body.version} by its parent's developer` : `${game} v${body.version} signed by key index ${r.index} of its set`}, ${r.pub}`);
  console.log(`body id ${toHex(manifestBodyId(body))}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) await main(process.argv.slice(2));
