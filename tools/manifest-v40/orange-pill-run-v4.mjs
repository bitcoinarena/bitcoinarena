#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ORANGE PILL RUN V4: THE PAID DAY ROUND (kanban #5125, rulings 14997 and 15371). Version 3 (signed/orange-pill-run-v3-ff562b89ca764fb8,
// game be542560) with three changes, nothing else:
//   - requiredProtocolVersion PAID_DAY_VERSION (43): a seat writes its days only at 43, where a day round may stake;
//   - its day template stakes [100] sat (manifest-info.js dayFits: [0] or [100] from 43);
//   - its client the hosted one of tools/hosted-games/client.mjs 'orange-pill-run-v4': the client library LIB_OPR_V4 and room for the pot.
// Its parent is version 3, its developer the same release key set (no handover): its developer fields are version 3's. Built from the
// signed version 3 alone (not manifest-v40.mjs bodyOf, which reads the shipped plugins and needs every app placed).
//
//     node tools/manifest-v40/orange-pill-run-v4.mjs                       prints the body's id, its game id and its client
//     node tools/manifest-v40/orange-pill-run-v4.mjs --sign <key> [--dir <dir>]   one key's part (sign-part.mjs signPart)
//     node tools/manifest-v40/orange-pill-run-v4.mjs --combine [--dir <dir>] [--testnet-key2]
// --testnet-key2 (kanban #5124, owner 2026-12-15): writes the manifest with release key 2's signature alone, as
// <dir>/orange-pill-run-v4-<body 16>.testnet-key2.manifest.hex - it stands only where the testnet key-2 rule of #5124 is built in; a mainnet
// build refuses it. Without the flag the release set's threshold (2 of 3) applies, as combine-sigs.mjs.
import { readFileSync, writeFileSync, readdirSync, realpathSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join, dirname } from 'node:path';
import { decodeManifest, encodeManifest, encodeManifestBody, manifestBodyId, gameIdOf } from '../../packages/arena-protocol/src/manifest.js';
import { PAID_DAY_VERSION } from '../../packages/arena-protocol/src/constants.js';
import { DAY_PAID_STAKE_SAT } from '../../packages/arena-protocol/src/manifest-info.js';
import { fromHex, toHex } from '../../packages/arena-protocol/src/hash.js';
import { clientHash } from '../hosted-games/client.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const OPR_V4_CLIENT_GAME = 'orange-pill-run-v4';
/** Version 3, signed 2 of 3 (keys 7ef3d6e6, ce8d1ee7): the parent. */
export const V3_FILE = join(HERE, 'signed', 'orange-pill-run-v3-ff562b89ca764fb8.manifest.hex');
export const v3Manifest = () => decodeManifest(fromHex(readFileSync(V3_FILE, 'utf8').trim()));

/** Version 4's body (unsigned): version 3's fields and developer, version 4, parent version 3, the paid day, its own client. */
export function oprV4Body() {
  const v3 = v3Manifest();
  if (v3.version !== 3 || v3.gameName !== 'orange-pill-run') throw new Error(`${V3_FILE} is not Orange Pill Run version 3`);
  const { signature, signatures, handover, ...fields } = v3;
  const body = { ...fields, version: 4, parentManifestId: gameIdOf(v3), duty: v3.duty.map((s) => ({ ...s, stakesSat: [DAY_PAID_STAKE_SAT] })),
    clients: [fromHex(clientHash(OPR_V4_CLIENT_GAME))], requiredProtocolVersion: PAID_DAY_VERSION };
  encodeManifestBody(body);   // held to the encoder's rules here, before anyone signs it
  return body;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const a = process.argv.slice(2), at = a.indexOf('--dir'), dir = at >= 0 ? a[at + 1] : join(HERE, 'signed');
  const body = oprV4Body(), parent = v3Manifest();
  if (a[0] === '--sign') {
    const { signPart, loadAnyKey } = await import('./sign-part.mjs');
    const r = signPart({ body, priv: await loadAnyKey(a[1]), dir });
    console.log(JSON.stringify({ file: r.file, pub: r.pub, index: r.index }));
  } else if (a[0] === '--combine') {
    const { combine } = await import('./combine-sigs.mjs');
    if (!a.includes('--testnet-key2')) { const r = combine({ body, parent, dir }); if (!r.ok) console.error(r.why); process.exit(r.ok ? 0 : 1); }
    // KEY 2 ALONE (kanban #5124): its one signature checked here by key 2 of the release set, then written under the testnet name
    const { verifyEd25519 } = await import('./combine-sigs.mjs');
    const { partName } = await import('./sign-part.mjs');
    const key2 = toHex(parent.devKeySet.keys[1]), name = `${partName(body)}.sig-${key2.slice(0, 16)}`;
    if (!readdirSync(dir).includes(name)) { console.error(`${name}: no part of release key 2`); process.exit(1); }
    const sig = new Uint8Array(Buffer.from(readFileSync(join(dir, name), 'utf8').trim(), 'base64'));
    if (sig.length !== 64 || !verifyEd25519(sig, manifestBodyId(body), Buffer.from(key2, 'hex'))) { console.error(`${name}: not release key 2's signature of this body`); process.exit(1); }
    const manifest = { ...body, signatures: [{ index: 1, signature: sig }] };
    const file = join(dir, `${partName(body)}.testnet-key2.manifest.hex`);
    writeFileSync(file, toHex(encodeManifest(manifest)) + '\n');
    console.log(JSON.stringify({ file, testnetKey2: true, body: toHex(manifestBodyId(body)), game: toHex(gameIdOf(manifest)), key2 }));
  } else {
    console.log(JSON.stringify({ body: toHex(manifestBodyId(body)), game: toHex(gameIdOf({ ...body, signatures: [] })), parent: toHex(body.parentManifestId),
      client: clientHash(OPR_V4_CLIENT_GAME), requiredProtocolVersion: body.requiredProtocolVersion, stakesSat: body.duty.map((s) => s.stakesSat.map(String)) }));
  }
}
