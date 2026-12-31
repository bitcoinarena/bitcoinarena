// GENERATED for bitcoin-arena kanban #6084 by tools/manifest-v40/plugin-module.mjs from the combined manifest - do not edit by hand. PUBLIC BYTES ONLY.
// orange-pill-run's GameManifest version 4 (protocol 40): version 3 with the hosted client the tree builds,
// its developer the release key set 2 of 3, signed by key 7ef3d6e6 - RELEASE KEY 2 ALONE: TESTNET ONLY (kanban #5124); the same developer as version 3, so no handover.
// game_id c25a0fe4f95dd98297e458328effebf974df36718b82a1dbe8be327cdc219c94
import { readFileSync } from 'node:fs';
import { GAME as PREV } from './orange-pill-run-v3.js';
import { decodeManifest, gameIdOf } from 'arena-sdk/manifest';
import { fromHex } from 'arena-sdk/hash';
export const MANIFEST_V4_HEX = '1c0001000f6f72616e67652d70696c6c2d72756e2688a7e16858e564f310c5ce4d00845bee70d9da0024e168b139541fb97801a700000004be54256063665068b0bb12d99ffa8daadda0d865ef3326b5c784658e517baad9010001078386c8165b605ace3d46a8299e92155b5a7eb7f7bc4a11b7ae512c0919026000013129d88eb69e96e80fcd085e35473c92477b70795e88b87e97932f876b4810e22a30000000000000000001030400000000000157f1a6f699600b0c3cb0b7d4882c15679edd2d4f961715e69cedb03eba2e05c4a5dc55c1ffef31fae9b7450fb687334675089bb33aea54c667e233c9b3c237790c000f4f72616e67652050696c6c2052756e000000000000000000000000000000000000000000000000000000000000000000066172636164650000010d0001040000000005265c000000000005265c00000000000000010000000000000000000100002a3005000002587cb4595b2379630686ac82c3992f542d04186aba540a446d81dd25e22e73a0f30e00013129d88eb69e96e80fcd085e35473c92477b70795e88b87e97932f876b4810e2000200280f02035fca22462162d1b75cea8cee12684243eac20ddaba11466c6dc392e5b6c7fe957ef3d6e6471b36e771da1e6e29432907ef22e35e422e8bf2893d55cec5c4c78ece8d1ee7c371883e7c2e843f243ee6c648d3952a14f9e1eabf71e8cc5a90c8920101e6fd1dc4cb29edfccbccc5ca6e9e8b6b9fa5086b337aaab137e9ca3f707babab98a08194909a3d30367c793e40297b3d78d01c2907bd37f6be3af15640552d05';
export const MANIFEST_V4 = decodeManifest(fromHex(MANIFEST_V4_HEX));
export const GAME_ID_V4 = gameIdOf(MANIFEST_V4);
const HOSTED = new URL('../hosted-v4/', import.meta.url);
const hosted = JSON.parse(readFileSync(new URL('hosted.json', HOSTED), 'utf8'));
/** What a launcher loads from this module (ARENA_APPS): version 3's registration under version 4's manifest, with its hosted client. */
export const GAME = Object.freeze({ ...PREV, manifest: MANIFEST_V4, gameId: GAME_ID_V4, clientUrls: [new URL('client.html', HOSTED).href],
  assets: hosted.assets.map((a) => ({ url: new URL(a.file, HOSTED).href, type: a.type, hash: a.hash })) });
