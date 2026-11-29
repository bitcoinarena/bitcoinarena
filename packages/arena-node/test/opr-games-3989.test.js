// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3989 (step 4 of #3926, spec §25A.8: "registered like any game: a signed manifest served at GET /games"): a node handed Orange
// Pill Run's first manifest (tools/manifest-v40.mjs oprBody, signed here with a test key - the real signature comes with #3970) hosts it,
// its core loading in the sandbox, and serves it at GET /games with its info and its day shape; the duty catalog reads it from there.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { catalogOf } from '../src/duty-guard.js';
import { manifestBodyId, decodeManifest, gameIdOf, dutyJson } from '../../arena-protocol/src/manifest.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { DAY_LEVEL_VALUE_ID } from '../../arena-protocol/src/day-level.js';
import { oprBody } from '../../../tools/manifest-v40.mjs';
import { oprRegistration, OPR_CORE_HASH } from '../../orange-pill-run/plugin/opr.js';

const KEY = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.alloc(32, 0x3b)]), format: 'der', type: 'pkcs8' });
const PUB = new Uint8Array(createPublicKey(KEY).export({ type: 'spki', format: 'der' }).subarray(-32));

test('#3989 a node hosts Orange Pill Run from its signed first manifest and serves it at GET /games with its info and day shape', async () => {
  const body = oprBody(PUB), manifest = { ...body, signature: new Uint8Array(sign(null, Buffer.from(manifestBodyId(body)), KEY)) };
  const node = await serve(openStore(), { plugins: [oprRegistration(manifest)], port: 0, chain: 'bitcoin-regtest', donationSets: [TEST_DONATION_SET_REGTEST] });
  try {
    const listing = await (await fetch(`http://127.0.0.1:${node.port}/games`)).json();
    const g = listing.games.find((x) => x.name === 'orange-pill-run');
    assert.ok(g, JSON.stringify(listing.games.map((x) => x.name)));
    assert.equal(g.id, toHex(gameIdOf(manifest)));
    assert.equal(g.title, 'Orange Pill Run');
    assert.equal(g.type, 'game');
    assert.equal(g.version, 1);
    const back = decodeManifest(Buffer.from(g.manifest, 'hex'));
    assert.equal(toHex(back.cores[0].hash), OPR_CORE_HASH);
    assert.deepEqual(dutyJson(back.duty).map((s) => [s.kind, s.runTicks, s.attempts, s.entryOpenAfterS, s.levelValueId, s.stakesSat]),
      [['DAY', 10800, 5, 600, toHex(DAY_LEVEL_VALUE_ID), ['0']]]);
    assert.equal(back.info.title, 'Orange Pill Run');
    // the duty catalog (read from census seats' GET /games) takes it: signed by its developer, the newest of its name
    const cat = catalogOf([listing], { decode: decodeManifest, idOf: gameIdOf });
    const opr = [...cat.values()].filter((x) => x.name === 'orange-pill-run');
    assert.deepEqual(opr.map((x) => x.version), [1]);
  } finally { await node.close(); }
});
