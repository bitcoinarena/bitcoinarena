#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE 2.0 VERSIONS ON A DEVNET (kanban #3970): the bodies of tools/manifest-v40.mjs - the ruled info, duty template and round facts - as
// version 1 of a family under a devnet developer key (a fixed test key, never a real developer's), signed here, so a devnet hosts and lists
// them and its duty poster posts from their templates before the real versions are signed (ruling 12016 "WHEN TO SIGN"). Writes, per game,
// <out>/<game>.mjs: a registration module (the app's own GAME with this manifest) for DEVNET_GAMES.
//     node tools/devnet-v40/make.mjs <out dir> [--nextblock-hosted <package dir>]
// --nextblock-hosted (kanban #3980): Next Block's registration carries its hosted client and assets, as tools/hosted-nextblock/client.mjs built
// them in <package dir> (its manifest names that client), under the name nextblock-hosted - a devnet's /open-paid?game=nextblock-hosted opens its rounds.
// --hosted <game>=<package dir> (kanban #3981, repeatable): Rock Paper Scissors' or Up or Down's registration carries its hosted client and
// its scripts, as tools/hosted-games/client.mjs built them in <package dir> (its manifest names that client), under its own name.
// --hosted orange-pill-run=<package dir> (kanban #3991): Orange Pill Run's registration carries its hosted client the same way.
import { createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { RULED, shippedManifests, newestOf, nextBody, oprBody } from '../manifest-v40.mjs';
import { encodeManifest, manifestBodyId, gameIdOf, NO_PARENT } from '../../packages/arena-protocol/src/manifest.js';
import { toHex } from '../../packages/arena-protocol/src/hash.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const KEY = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.alloc(32, 0x3c)]), format: 'der', type: 'pkcs8' });
const PUB = new Uint8Array(createPublicKey(KEY).export({ type: 'spki', format: 'der' }).subarray(-32));
// the registration of the version the body is built on (its installed cores): <app dir>/plugin/<app dir name>-v<version>.js
const pluginOf = (game, version) => join(RULED[game].dir, 'plugin', `${RULED[game].dir.split('/').pop()}-v${version}.js`);

const args = process.argv.slice(2), hk = args.indexOf('--nextblock-hosted'), hostedDir = hk >= 0 ? resolve(args.splice(hk, 2)[1]) : null;
const hostedGames = {};
for (let i; (i = args.indexOf('--hosted')) >= 0;) { const [g, d] = String(args.splice(i, 2)[1] || '').split('='); if (!(RULED[g] || g === 'orange-pill-run') || !d) throw new Error('--hosted <game>=<package dir>'); hostedGames[g] = resolve(d); }
const out = resolve(args[0] || 'devnet-v40');
mkdirSync(out, { recursive: true });
for (const game of Object.keys(RULED)) {
  const newest = newestOf(await shippedManifests(game, ROOT));
  const body = { ...nextBody(newest, RULED[game], PUB), version: 1, parentManifestId: NO_PARENT };   // the devnet key, not the release set (#3989)
  const m = { ...body, signature: new Uint8Array(sign(null, Buffer.from(manifestBodyId(body)), KEY)) };
  const hex = toHex(encodeManifest(m));
  const file = join(out, `${game}.mjs`);
  writeFileSync(file, `// kanban #3970: ${game}'s 2.0 body as a devnet family (tools/devnet-v40/make.mjs), game id ${toHex(gameIdOf(m))}\n`
    + `import { GAME as APP } from ${JSON.stringify(pathToFileURL(join(ROOT, pluginOf(game, newest.version))).href)};\n`
    + `import { decodeManifest, gameIdOf } from ${JSON.stringify(pathToFileURL(join(ROOT, 'packages/arena-protocol/src/manifest.js')).href)};\n`
    + `import { fromHex } from ${JSON.stringify(pathToFileURL(join(ROOT, 'packages/arena-protocol/src/hash.js')).href)};\n`
    + `const manifest = decodeManifest(fromHex(${JSON.stringify(hex)}));\n`
    + (game === 'nextblock' && hostedDir
      ? `import { registrationOf } from ${JSON.stringify(pathToFileURL(join(ROOT, 'tools/hosted-nextblock/client.mjs')).href)};\n`
        + `export const GAME = Object.freeze({ ...APP, name: 'nextblock-hosted', manifest, gameId: gameIdOf(manifest), ...registrationOf(${JSON.stringify(hostedDir)}) });\n`
      : hostedGames[game]
        ? `import { registrationOf } from ${JSON.stringify(pathToFileURL(join(ROOT, 'tools/hosted-games/client.mjs')).href)};\n`
          + `export const GAME = Object.freeze({ ...APP, manifest, gameId: gameIdOf(manifest), ...registrationOf(${JSON.stringify(hostedGames[game])}) });\n`
        : `export const GAME = Object.freeze({ ...APP, manifest, gameId: gameIdOf(manifest) });\n`));
  console.log(JSON.stringify({ game, gameId: toHex(gameIdOf(m)), dev: toHex(PUB), file }));
}
// ORANGE PILL RUN (kanban #3990): its first body (tools/manifest-v40.mjs oprBody, #3989) under the same devnet key, hosted through its own
// registration (orange-pill-run/plugin/opr.js) - the day round's game on a devnet
{
  const body = oprBody(PUB), m = { ...body, signature: new Uint8Array(sign(null, Buffer.from(manifestBodyId(body)), KEY)) };
  const hex = toHex(encodeManifest(m)), file = join(out, 'orange-pill-run.mjs');
  writeFileSync(file, `// kanban #3990: Orange Pill Run's first body as a devnet game (tools/devnet-v40/make.mjs), game id ${toHex(gameIdOf(m))}\n`
    + `import { oprRegistration } from ${JSON.stringify(pathToFileURL(join(ROOT, 'packages/orange-pill-run/plugin/opr.js')).href)};\n`
    + `import { decodeManifest } from ${JSON.stringify(pathToFileURL(join(ROOT, 'packages/arena-protocol/src/manifest.js')).href)};\n`
    + `import { fromHex } from ${JSON.stringify(pathToFileURL(join(ROOT, 'packages/arena-protocol/src/hash.js')).href)};\n`
    + (hostedGames['orange-pill-run']
      ? `import { registrationOf } from ${JSON.stringify(pathToFileURL(join(ROOT, 'tools/hosted-games/client.mjs')).href)};\n`
        + `export const GAME = oprRegistration(decodeManifest(fromHex(${JSON.stringify(hex)})), registrationOf(${JSON.stringify(hostedGames['orange-pill-run'])}));\n`
      : `export const GAME = oprRegistration(decodeManifest(fromHex(${JSON.stringify(hex)})));\n`));
  console.log(JSON.stringify({ game: 'orange-pill-run', gameId: toHex(gameIdOf(m)), dev: toHex(PUB), file }));
}
