// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3989 (ruling 12109): the page reads a key-set manifest (2 of 3) as a game, and a version handed over by its parent's developer
// stays on its family's tile as the newest version; without the handover it is a tile of its own, a new developer's game. TEST keys only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { fetchGames, oneTilePerGame } from '../src/games.js';
import { encodeManifest, gameIdOf, manifestBodyId, devKeySetId, RESULT_TYPE, PAYOUT_RULE } from '../../arena-protocol/src/manifest.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const keyOf = (b) => {
  const key = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.alloc(32, b)]), format: 'der', type: 'pkcs8' });
  return { key, pub: new Uint8Array(createPublicKey(key).export({ type: 'spki', format: 'der' }).subarray(-32)) };
};
const ed = (key, d) => new Uint8Array(sign(null, Buffer.from(d), key));
const T = [keyOf(0x91), keyOf(0x92), keyOf(0x93)].sort((a, b) => Buffer.compare(Buffer.from(a.pub), Buffer.from(b.pub)));
const SET = { threshold: 2, keys: T.map((k) => k.pub) }, OLD = keyOf(0xa1);
const base = { gameName: 'tiles', resultType: RESULT_TYPE.REPLAY, cores: [{ hash: new Uint8Array(32).fill(7), configs: [new Uint8Array(32).fill(8)] }],
  runTicksMax: 600, roundPeriodMs: 0n, payoutRule: PAYOUT_RULE.RANK_CURVE, rankNumerator: 3, rankDenominator: 4, minScore: 1, clients: [],
  gameDonationSetId: new Uint8Array(32).fill(9), requiredProtocolVersion: 40 };
const v1b = { ...base, gameDevPubkey: OLD.pub, version: 1, parentManifestId: new Uint8Array(32) };
const V1 = { ...v1b, signature: ed(OLD.key, manifestBodyId(v1b)) };
const v2b = { ...base, gameDevPubkey: devKeySetId(SET), devKeySet: SET, version: 2, parentManifestId: gameIdOf(V1) };
const sigs = [0, 1].map((i) => ({ index: i, signature: ed(T[i].key, manifestBodyId(v2b)) }));
const V2 = { ...v2b, signatures: sigs, handover: [{ index: 0, signature: ed(OLD.key, manifestBodyId(v2b)) }] };
const V2_BARE = { ...v2b, signatures: sigs };
const row = (m) => ({ id: toHex(gameIdOf(m)), name: m.gameName, manifest: toHex(encodeManifest(m)) });
const lobby = (games) => async () => new Response(JSON.stringify({ games }), { status: 200 });

test('#3989 a key-set version handed over by v1\'s key: one tile, its newest version v2', async () => {
  const { games, refused } = await fetchGames({ nodes: ['http://a'], fetcher: lobby([row(V1), row(V2)]) });
  assert.deepEqual(refused, []);
  assert.equal(games.length, 2, 'both versions are games (v2 by 2 of its 3 keys)');
  const tiles = oneTilePerGame(games);
  assert.equal(tiles.length, 1);
  assert.equal(tiles[0].manifest.version, 2);
  assert.deepEqual(tiles[0].older.map((g) => g.manifest.version), [1]);
});

test('#3989 without the handover: two tiles, v2 a new developer\'s game; one key alone is no game at all', async () => {
  const tiles = oneTilePerGame((await fetchGames({ nodes: ['http://a'], fetcher: lobby([row(V1), row(V2_BARE)]) })).games);
  assert.deepEqual(tiles.map((t) => t.manifest.version).sort(), [1, 2]);
  const one = { ...v2b, signatures: [sigs[0]] };
  const r = await fetchGames({ nodes: ['http://a'], fetcher: lobby([row(V1), row(one)]) });
  assert.deepEqual(r.games.map((g) => g.manifest.version), [1]);
  assert.match(r.refused.join('\n'), /signature/);
});
