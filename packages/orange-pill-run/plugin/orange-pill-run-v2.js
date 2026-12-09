// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ORANGE PILL RUN v2, SIGNED (kanban #3896): version 1 with the hosted client rebuilt after #4502 (tools/hosted-games/opr.js), on version 1 (game
// 574eb19e), its developer the same release key set 2 of 3 - no handover; signed by keys 7ef3d6e6 (index 1) and ce8d1ee7 (index 2). The same bytes as
// tools/manifest-v40/signed/orange-pill-run-v2-f701492c6400bae0.manifest.hex. PUBLIC BYTES ONLY; a node verifies, never signs.
// game_id 577bcfef498fd650871636144b4a372012f8471b20f1d272bea034ac8c2b638c
// Its hosted client is the package in ../hosted-v2, whose client.html is the one the manifest names; version 1 keeps ../hosted.
import { readFileSync } from 'node:fs';
import { oprRegistration } from './opr.js';
import { decodeManifest } from '../../arena-protocol/src/manifest.js';
import { fromHex } from '../../arena-protocol/src/hash.js';

export const MANIFEST_V2_HEX = '1c0001000f6f72616e67652d70696c6c2d72756e2688a7e16858e564f310c5ce4d00845bee70d9da0024e168b139541fb97801a700000002574eb19e701e928c6176577b769f6cf4b41ad6a9ab071f0a70804c7fb5b7f6ee010001078386c8165b605ace3d46a8299e92155b5a7eb7f7bc4a11b7ae512c0919026000013129d88eb69e96e80fcd085e35473c92477b70795e88b87e97932f876b4810e22a3000000000000000000103040000000000012f8e016e6be63d5cfb163f4736e3be859e0a0c5367bd8ff3edd380ebca5ef531a5dc55c1ffef31fae9b7450fb687334675089bb33aea54c667e233c9b3c237790c000f4f72616e67652050696c6c2052756e000000000000000000000000000000000000000000000000000000000000000000066172636164650000010d0001040000000005265c000000000005265c00000000000000010000000000000000000100002a3005000002587cb4595b2379630686ac82c3992f542d04186aba540a446d81dd25e22e73a0f30e00013129d88eb69e96e80fcd085e35473c92477b70795e88b87e97932f876b4810e2000200280f02035fca22462162d1b75cea8cee12684243eac20ddaba11466c6dc392e5b6c7fe957ef3d6e6471b36e771da1e6e29432907ef22e35e422e8bf2893d55cec5c4c78ece8d1ee7c371883e7c2e843f243ee6c648d3952a14f9e1eabf71e8cc5a90c8920201cbb68af19d7b06f7219a2cf7ca6edd0a95c2183e326612852c0af63b0ce0a082ac72087259aff1d5af8c0ca570a8f96c4b8e7114744ad63847ee5732022a410302deaffd93bd7550e1232f0e433fddf9abe59db1bfa7da65c7821134c843b329004afef6b6d6ee357a781626854db29ec1f3700f87717ac70eae70d0ead65bf402';
export const MANIFEST_V2 = decodeManifest(fromHex(MANIFEST_V2_HEX));
const HOSTED = new URL('../hosted-v2/', import.meta.url);
const hosted = JSON.parse(readFileSync(new URL('hosted.json', HOSTED), 'utf8'));
/** What a launcher loads from this module (ARENA_APPS): the day round's game, its core in the sandbox, its client served at /play. */
export const GAME = oprRegistration(MANIFEST_V2, { clientUrls: [new URL('client.html', HOSTED).href],
  assets: hosted.assets.map((a) => ({ url: new URL(a.file, HOSTED).href, type: a.type, hash: a.hash })) });
