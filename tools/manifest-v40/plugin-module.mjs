#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A SIGNED 2.0 VERSION AS A LAUNCHER'S REGISTRATION (kanban #5122): writes <app dir>/plugin/<app>-v<N>.js for a manifest combine-sigs.mjs wrote
// - the previous version's registration (its cores, its rules) under the new manifest, with the hosted client package it names
// (<app dir>/hosted-v<N>: client.html, assets/, hosted.json from tools/hosted-games/client.mjs) - the form RPS v17's module has (kanban #4885).
// Refused unless the manifest decodes, carries 2 signatures of the release key set (manifest.js), is the version after the newest placed one,
// names that one as its parent, and names the package's client.
//     node tools/manifest-v40/plugin-module.mjs <game> <combined .manifest.hex> [--card <n>]
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RULED, shippedManifests, newestOf } from '../manifest-v40.mjs';
import { decodeManifest, gameIdOf, manifestStands, developerSigned } from '../../packages/arena-protocol/src/manifest.js';
import { verifyEd25519 } from './combine-sigs.mjs';
import { fromHex, toHex } from '../../packages/arena-protocol/src/hash.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

export async function pluginModule(game, hex, { root = ROOT, card = 5122 } = {}) {
  if (!RULED[game]) throw new Error(`no ruled values for ${game}`);
  const dir = join(root, RULED[game].dir), app = basename(RULED[game].dir);
  hex = String(hex).trim().toLowerCase();
  const m = decodeManifest(fromHex(hex));
  if (m.gameName !== game) throw new Error(`the manifest is ${m.gameName}'s, not ${game}'s`);
  const prev = newestOf(await shippedManifests(game, root));
  const st = manifestStands(m, { verify: verifyEd25519, parentOf: (pid) => (toHex(pid) === toHex(gameIdOf(prev)) ? prev : null) });
  if (!st.ok) throw new Error(`the manifest does not stand: ${st.why}`);
  st.testnetKey2Ok = developerSigned(m, verifyEd25519).testnetKey2 === true;
  // below the set's threshold only as manifestStands takes it: release key 2 alone on a testnet4 build (kanban #5124)
  if (!m.signatures || (m.signatures.length < m.devKeySet.threshold && !st.testnetKey2Ok)) throw new Error(`fewer than ${m.devKeySet.threshold} signatures of the release key set`);
  if (m.version !== prev.version + 1) throw new Error(`version ${m.version} is not the one after the newest placed (${prev.version})`);
  if (toHex(m.parentManifestId) !== toHex(gameIdOf(prev))) throw new Error('its parent is not the newest placed version');
  const hosted = join(dir, `hosted-v${m.version}`, 'hosted.json');
  if (!existsSync(hosted)) throw new Error(`no package at ${hosted}: node tools/hosted-games/client.mjs ${game} ${join(RULED[game].dir, `hosted-v${m.version}`)}`);
  const client = JSON.parse(readFileSync(hosted, 'utf8')).client;
  if (!m.clients.map(toHex).includes(client)) throw new Error(`the package's client ${client.slice(0, 16)} is not one the manifest names`);
  const N = m.version, P = prev.version, id = toHex(gameIdOf(m)), keys = m.signatures.map((s) => toHex(m.devKeySet.keys[s.index]).slice(0, 8));
  const file = join(dir, 'plugin', `${app}-v${N}.js`);
  writeFileSync(file, `// GENERATED for bitcoin-arena kanban #${card} by tools/manifest-v40/plugin-module.mjs from the combined manifest - do not edit by hand. PUBLIC BYTES ONLY.
// ${game}'s GameManifest version ${N} (protocol ${m.requiredProtocolVersion}): version ${P} with the hosted client the tree builds,
// its developer the release key set 2 of 3${keys.length ? `, signed by key${keys.length > 1 ? 's' : ''} ${keys.join(' and ')}` : ''}${st.testnetKey2Ok ? ' - RELEASE KEY 2 ALONE: TESTNET ONLY (kanban #5124)' : ''}; the same developer as version ${P}, so no handover.
// game_id ${id}
import { readFileSync } from 'node:fs';
import { GAME as PREV } from './${app}-v${P}.js';
import { decodeManifest, gameIdOf } from 'arena-sdk/manifest';
import { fromHex } from 'arena-sdk/hash';
export const MANIFEST_V${N}_HEX = '${hex}';
export const MANIFEST_V${N} = decodeManifest(fromHex(MANIFEST_V${N}_HEX));
export const GAME_ID_V${N} = gameIdOf(MANIFEST_V${N});
const HOSTED = new URL('../hosted-v${N}/', import.meta.url);
const hosted = JSON.parse(readFileSync(new URL('hosted.json', HOSTED), 'utf8'));
/** What a launcher loads from this module (ARENA_APPS): version ${P}'s registration under version ${N}'s manifest, with its hosted client. */
export const GAME = Object.freeze({ ...PREV, manifest: MANIFEST_V${N}, gameId: GAME_ID_V${N}, clientUrls: [new URL('client.html', HOSTED).href],
  assets: hosted.assets.map((a) => ({ url: new URL(a.file, HOSTED).href, type: a.type, hash: a.hash })) });
`);
  return { file, version: N, gameId: id };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const a = process.argv.slice(2), ci = a.indexOf('--card'), card = ci >= 0 ? Number(a.splice(ci, 2)[1]) : 5122;
  const [game, hexFile] = a;
  if (!game || !hexFile) { console.error('usage: plugin-module.mjs <game> <combined .manifest.hex> [--card <n>]'); process.exit(2); }
  try { console.log(JSON.stringify(await pluginModule(game, readFileSync(hexFile, 'utf8'), { card }))); }
  catch (e) { console.error(`${game}: ${e.message}`); process.exit(1); }
}
