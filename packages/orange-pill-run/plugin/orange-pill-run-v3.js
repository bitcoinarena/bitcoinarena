// GENERATED for bitcoin-arena kanban #4885 from parts-v40-1213/orange-pill-run-v3-ff562b89ca764fb8.manifest.hex - do not edit by hand. PUBLIC BYTES ONLY.
// orange-pill-run's GameManifest version 3 (protocol 40): version 2 with the hosted client the tree builds (the fixes merged since version 2),
// its developer the release key set 2 of 3, signed by keys 7ef3d6e6 and ce8d1ee7; the same developer as version 2, so no handover.
// game_id be54256063665068b0bb12d99ffa8daadda0d865ef3326b5c784658e517baad9
import { readFileSync } from 'node:fs';
import { GAME as PREV } from './orange-pill-run-v2.js';
import { decodeManifest, gameIdOf } from 'arena-sdk/manifest';
import { fromHex } from 'arena-sdk/hash';
export const MANIFEST_V3_HEX = '1c0001000f6f72616e67652d70696c6c2d72756e2688a7e16858e564f310c5ce4d00845bee70d9da0024e168b139541fb97801a700000003577bcfef498fd650871636144b4a372012f8471b20f1d272bea034ac8c2b638c010001078386c8165b605ace3d46a8299e92155b5a7eb7f7bc4a11b7ae512c0919026000013129d88eb69e96e80fcd085e35473c92477b70795e88b87e97932f876b4810e22a300000000000000000010304000000000001ec91b5ff3e51954e2ee92722e153218788b3680af304991f76740ad1b5af3c77a5dc55c1ffef31fae9b7450fb687334675089bb33aea54c667e233c9b3c237790c000f4f72616e67652050696c6c2052756e000000000000000000000000000000000000000000000000000000000000000000066172636164650000010d0001040000000005265c000000000005265c00000000000000010000000000000000000100002a3005000002587cb4595b2379630686ac82c3992f542d04186aba540a446d81dd25e22e73a0f30e00013129d88eb69e96e80fcd085e35473c92477b70795e88b87e97932f876b4810e2000200280f02035fca22462162d1b75cea8cee12684243eac20ddaba11466c6dc392e5b6c7fe957ef3d6e6471b36e771da1e6e29432907ef22e35e422e8bf2893d55cec5c4c78ece8d1ee7c371883e7c2e843f243ee6c648d3952a14f9e1eabf71e8cc5a90c89202012d419ac89e5e10d4700fa886ff104d9d1fba622ae2ac741213cd9a85606af244dd929a25d778effaf1636f0850fa0bb2a4d1d4368bc937dc0a677759f3ffe400026a0e5ff9290babb90b69230b951cc512249e1ae9b5850cab214516ae4944587bc3c23f375d8e63465236e29f0bd297d68856dde665673f7ec2af8db9111e1e04';
export const MANIFEST_V3 = decodeManifest(fromHex(MANIFEST_V3_HEX));
export const GAME_ID_V3 = gameIdOf(MANIFEST_V3);
const HOSTED = new URL('../hosted-v3/', import.meta.url);
const hosted = JSON.parse(readFileSync(new URL('hosted.json', HOSTED), 'utf8'));
/** What a launcher loads from this module (ARENA_APPS): version 2's registration under version 3's manifest, with its hosted client. */
export const GAME = Object.freeze({ ...PREV, manifest: MANIFEST_V3, gameId: GAME_ID_V3, clientUrls: [new URL('client.html', HOSTED).href],
  assets: hosted.assets.map((a) => ({ url: new URL(a.file, HOSTED).href, type: a.type, hash: a.hash })) });
