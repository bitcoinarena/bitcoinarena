// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4026 (ruling 13781, (3)): the hello-world sample the tests need is a fixture in the repository (test/fixtures/hello-world), so
// they run in a fresh checkout with nothing fetched. Its owner is a test key: the signed bytes are re-derived here from the fixture's own
// seed, its description stands under that key, it names no person, and no test reads a placed hello-world app.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gameDevKey, signManifest } from '../../arena-donor/src/manifest-sign.js';
import { encodeManifest, manifestStands } from '../../arena-protocol/src/manifest.js';
import { gameInfoStands } from '../../arena-protocol/src/game-info.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { verifyEd25519 } from '../src/ed25519.js';
import { TEST_DEV_SEED_HEX, TEST_DEV_PUBKEY } from './fixtures/hello-world/keys.mjs';
import { BODY } from './fixtures/hello-world/manifest-body.mjs';
import { HELLO_WORLD, HELLO_WORLD_MANIFEST_HEX } from './fixtures/hello-world/hello-world.js';

const FIX = fileURLToPath(new URL('./fixtures/hello-world/', import.meta.url));
const REPO = fileURLToPath(new URL('../../../', import.meta.url));
const testKey = () => gameDevKey(Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.from(TEST_DEV_SEED_HEX, 'hex')]));

test('#4026 the fixture\'s manifest is its body signed by the fixture\'s own test key, and it stands', () => {
  const dev = testKey();
  assert.equal(toHex(dev.pubkey), TEST_DEV_PUBKEY);
  assert.equal(Buffer.from(encodeManifest(signManifest(BODY, dev))).toString('hex'), HELLO_WORLD_MANIFEST_HEX);
  const s = manifestStands(HELLO_WORLD.manifest, { verify: verifyEd25519 });
  assert.equal(s.ok, true, s.why);
  assert.equal(toHex(HELLO_WORLD.manifest.gameDevPubkey), TEST_DEV_PUBKEY);
  assert.equal(toHex(HELLO_WORLD.gameId).slice(0, 8), '2b0a12bf');
  const i = gameInfoStands(HELLO_WORLD.info, { gameId: HELLO_WORLD.gameId, manifest: HELLO_WORLD.manifest, verify: verifyEd25519 });
  assert.equal(i.ok, true, i.why);
});

test('#4026 the fixture names no person and no private key file; no test reads a placed hello-world app', () => {
  for (const f of readdirSync(FIX)) {
    const t = readFileSync(join(FIX, f), 'utf8');
    assert.doesNotMatch(t, /\.config\/|a tester|owner \d{4}-|\(owner|said:/i, f);
  }
  const testDirs = readdirSync(join(REPO, 'packages')).map((p) => join(REPO, 'packages', p, 'test')).filter((d) => { try { return statSync(d).isDirectory(); } catch { return false; } });
  const files = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); if (f === 'node_modules' || f === 'fixtures') return [];
    return statSync(p).isDirectory() ? files(p) : /\.(m?js)$/.test(f) ? [p] : []; });
  const readers = testDirs.flatMap(files).filter((f) => /['"`][./]*\/hello-world\/plugin\//.test(readFileSync(f, 'utf8')));
  assert.deepEqual(readers.map((f) => f.slice(REPO.length)), []);
});
