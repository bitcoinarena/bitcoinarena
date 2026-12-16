// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ORANGE PILL RUN v4, THE PAID DAY ROUND (kanban #5125, rulings 14997 and 15371): version 3 (game be542560) with protocol 43, its day template
// staking [100] sat a player a day, and its own hosted client (tools/hosted-games/client.mjs orange-pill-run-v4: the client library
// LIB_OPR_V4, and the pot on the result sheet). Body cf849a75, built by tools/manifest-v40/orange-pill-run-v4.mjs; its developer the release
// key set, as version 3's (no handover). SIGNED BY RELEASE KEY 2 ALONE (kanban #5124, testnet only): a mainnet build refuses it. The same bytes as
// tools/manifest-v40/signed/orange-pill-run-v4-cf849a7518c0e770.testnet-key2.manifest.hex. PUBLIC BYTES ONLY; a node verifies, never signs.
// game_id b5eb24182afcadef04fe956d3fcea8f649e0b53723642680a77c49912ddb9134
// Its hosted client is the package in ../hosted-v4, whose client.html is the one the manifest names; versions 1 and 2 keep ../hosted, ../hosted-v2.
import { readFileSync } from 'node:fs';
import { oprRegistration } from './opr.js';
import { decodeManifest, gameIdOf } from '../../arena-protocol/src/manifest.js';
import { fromHex } from '../../arena-protocol/src/hash.js';

export const MANIFEST_V4_HEX = '1c0001000f6f72616e67652d70696c6c2d72756e2688a7e16858e564f310c5ce4d00845bee70d9da0024e168b139541fb97801a700000004be54256063665068b0bb12d99ffa8daadda0d865ef3326b5c784658e517baad9010001078386c8165b605ace3d46a8299e92155b5a7eb7f7bc4a11b7ae512c0919026000013129d88eb69e96e80fcd085e35473c92477b70795e88b87e97932f876b4810e22a3000000000000000000103040000000000018c3e718b84562fb4362d9b2539eaaf03b15f3c01dc2255739d2fddf567ddf859a5dc55c1ffef31fae9b7450fb687334675089bb33aea54c667e233c9b3c237790c000f4f72616e67652050696c6c2052756e000000000000000000000000000000000000000000000000000000000000000000066172636164650000010d0001040000000005265c000000000005265c00000000000000010000000000000064000100002a3005000002587cb4595b2379630686ac82c3992f542d04186aba540a446d81dd25e22e73a0f30e00013129d88eb69e96e80fcd085e35473c92477b70795e88b87e97932f876b4810e20002002b0f02035fca22462162d1b75cea8cee12684243eac20ddaba11466c6dc392e5b6c7fe957ef3d6e6471b36e771da1e6e29432907ef22e35e422e8bf2893d55cec5c4c78ece8d1ee7c371883e7c2e843f243ee6c648d3952a14f9e1eabf71e8cc5a90c8920101765b5dccd0aa720721cab4d263cfc15b43a1b9557d7e089b95802c1aeb34ebc0b9b06b04a1ccee6b1afa5b2f05e9cf3e46b60266b8979f8b1ab805c3e04d1f0d';
export const MANIFEST_V4 = decodeManifest(fromHex(MANIFEST_V4_HEX));
export const GAME_ID_V4 = gameIdOf(MANIFEST_V4);
const HOSTED = new URL('../hosted-v4/', import.meta.url);
const hosted = JSON.parse(readFileSync(new URL('hosted.json', HOSTED), 'utf8'));
/** What a launcher loads from this module (ARENA_APPS): the paid day round's game, its core in the sandbox, its client served at /play. */
export const GAME = oprRegistration(MANIFEST_V4, { clientUrls: [new URL('client.html', HOSTED).href],
  assets: hosted.assets.map((a) => ({ url: new URL(a.file, HOSTED).href, type: a.type, hash: a.hash })) });
