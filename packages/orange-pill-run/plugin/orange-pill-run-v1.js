// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ORANGE PILL RUN v1, SIGNED (kanban #3989, #3896): the body of tools/manifest-v40.mjs oprBody at 43f7c6e8f, its developer the release key set
// 2 of 3 (ruling 12109), signed by keys 7ef3d6e6 (index 1) and ce8d1ee7 (index 2) - tools/manifest-v40/sign-part.mjs + combine-sigs.mjs; the
// same bytes as tools/manifest-v40/signed/orange-pill-run-v1-6c5fef1139a2778e.manifest.hex. PUBLIC BYTES ONLY; a node verifies, never signs.
// game_id 574eb19e701e928c6176577b769f6cf4b41ad6a9ab071f0a70804c7fb5b7f6ee
// Its hosted client (kanban #3991) is the package in ../hosted (tools/hosted-games/client.mjs orange-pill-run packages/orange-pill-run/hosted),
// whose client.html is the one the manifest's clients name; plugins.js hashes every file again at the node's start.
import { readFileSync } from 'node:fs';
import { oprRegistration } from './opr.js';
import { decodeManifest } from '../../arena-protocol/src/manifest.js';
import { fromHex } from '../../arena-protocol/src/hash.js';

export const MANIFEST_V1_HEX = '1c0001000f6f72616e67652d70696c6c2d72756e2688a7e16858e564f310c5ce4d00845bee70d9da0024e168b139541fb97801a7000000010000000000000000000000000000000000000000000000000000000000000000010001078386c8165b605ace3d46a8299e92155b5a7eb7f7bc4a11b7ae512c0919026000013129d88eb69e96e80fcd085e35473c92477b70795e88b87e97932f876b4810e22a3000000000000000000103040000000000010c562d577d4b0dd8ca9ea112650f03189a6b3c1ff3cb5d91dbc0abb79b32576ba5dc55c1ffef31fae9b7450fb687334675089bb33aea54c667e233c9b3c237790c000f4f72616e67652050696c6c2052756e000000000000000000000000000000000000000000000000000000000000000000066172636164650000010d0001040000000005265c000000000005265c00000000000000010000000000000000000100002a3005000002587cb4595b2379630686ac82c3992f542d04186aba540a446d81dd25e22e73a0f30e00013129d88eb69e96e80fcd085e35473c92477b70795e88b87e97932f876b4810e2000200280f02035fca22462162d1b75cea8cee12684243eac20ddaba11466c6dc392e5b6c7fe957ef3d6e6471b36e771da1e6e29432907ef22e35e422e8bf2893d55cec5c4c78ece8d1ee7c371883e7c2e843f243ee6c648d3952a14f9e1eabf71e8cc5a90c89202010b71f03b16cbe8de565f455335ab0db258249f49649fa747c559cf9d029b201ead1d5dd23667c775270d99dd2536ec8923c474748e6b0e771f54f83e6662ba0502f794694f86dcd0e56a0447b21df041c13919c8fcd14bf8c0db0fee1ab1511fb6cf4accd645601a494ec27b6cc28e56717f91fbefa1cb83c94dc84e8a16708709';
export const MANIFEST_V1 = decodeManifest(fromHex(MANIFEST_V1_HEX));
const HOSTED = new URL('../hosted/', import.meta.url);
const hosted = JSON.parse(readFileSync(new URL('hosted.json', HOSTED), 'utf8'));
/** What a launcher loads from this module (ARENA_APPS): the day round's game, its core in the sandbox, its client served at /play. */
export const GAME = oprRegistration(MANIFEST_V1, { clientUrls: [new URL('client.html', HOSTED).href],
  assets: hosted.assets.map((a) => ({ url: new URL(a.file, HOSTED).href, type: a.type, hash: a.hash })) });
