// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ORANGE PILL RUN v4, THE PAID DAY ROUND (kanban #5125, rulings 14997 and 15371): version 3 (game be542560) with protocol 43, its day template
// staking [100] sat a player a day, and its own hosted client (tools/hosted-games/client.mjs orange-pill-run-v4: the client library
// LIB_OPR_V4, and the pot on the result sheet). Body a1fce03b, built by tools/manifest-v40/orange-pill-run-v4.mjs; its developer the release
// key set, as version 3's (no handover). SIGNED BY RELEASE KEY 2 ALONE (kanban #5124, testnet only): a mainnet build refuses it. The same bytes as
// tools/manifest-v40/signed/orange-pill-run-v4-a1fce03b3c591acb.testnet-key2.manifest.hex. PUBLIC BYTES ONLY; a node verifies, never signs.
// game_id c84e1da61696b37dcafde8dd0296e189714879d8f0c18bc98835893060bd6fdc
// Its hosted client is the package in ../hosted-v4, whose client.html is the one the manifest names; versions 1 and 2 keep ../hosted, ../hosted-v2.
import { readFileSync } from 'node:fs';
import { oprRegistration } from './opr.js';
import { decodeManifest, gameIdOf } from '../../arena-protocol/src/manifest.js';
import { fromHex } from '../../arena-protocol/src/hash.js';

export const MANIFEST_V4_HEX = '1c0001000f6f72616e67652d70696c6c2d72756e2688a7e16858e564f310c5ce4d00845bee70d9da0024e168b139541fb97801a700000004be54256063665068b0bb12d99ffa8daadda0d865ef3326b5c784658e517baad9010001078386c8165b605ace3d46a8299e92155b5a7eb7f7bc4a11b7ae512c0919026000013129d88eb69e96e80fcd085e35473c92477b70795e88b87e97932f876b4810e22a30000000000000000001030400000000000132fc7f9effd10bbf4efdb5eef14290aa728b8b335e66604198b89188b11ebf0aa5dc55c1ffef31fae9b7450fb687334675089bb33aea54c667e233c9b3c237790c000f4f72616e67652050696c6c2052756e000000000000000000000000000000000000000000000000000000000000000000066172636164650000010d0001040000000005265c000000000005265c00000000000000010000000000000064000100002a3005000002587cb4595b2379630686ac82c3992f542d04186aba540a446d81dd25e22e73a0f30e00013129d88eb69e96e80fcd085e35473c92477b70795e88b87e97932f876b4810e20002002b0f02035fca22462162d1b75cea8cee12684243eac20ddaba11466c6dc392e5b6c7fe957ef3d6e6471b36e771da1e6e29432907ef22e35e422e8bf2893d55cec5c4c78ece8d1ee7c371883e7c2e843f243ee6c648d3952a14f9e1eabf71e8cc5a90c8920101c6e369f05d110acf3bc4762285439603810a1af82380e4cc5d9e5fcc0e6225973cbfafa0ef0391d6de97d9d5969ddfb721b359ceeac932735da8321662d30200';
export const MANIFEST_V4 = decodeManifest(fromHex(MANIFEST_V4_HEX));
export const GAME_ID_V4 = gameIdOf(MANIFEST_V4);
const HOSTED = new URL('../hosted-v4/', import.meta.url);
const hosted = JSON.parse(readFileSync(new URL('hosted.json', HOSTED), 'utf8'));
/** What a launcher loads from this module (ARENA_APPS): the paid day round's game, its core in the sandbox, its client served at /play. */
export const GAME = oprRegistration(MANIFEST_V4, { clientUrls: [new URL('client.html', HOSTED).href],
  assets: hosted.assets.map((a) => ({ url: new URL(a.file, HOSTED).href, type: a.type, hash: a.hash })) });
