// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A GAME WHOSE TREE HOLDS adapter.js AND core.js (kanban #7771): it says nothing about which one it runs from, so it is neither handed out nor
// taken from a peer - but a seat that hosts it, from its app module or installed before that rule, goes on hosting it and starts as before.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { advertisedAppsCheck, hostedPlugins } from '../src/plugins.js';
import { treeHashHex } from '../src/plugin-check.js';
import { installPackage, loadInstalled, packageOf, verifyPackage } from '../src/plugin-package.js';
import { verifyEd25519 } from '../src/ed25519.js';
import { testGame, testDonationSet } from './plugins/sign.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { encodeManifest } from '../../arena-protocol/src/manifest.js';

const CONFIG = 'cc'.repeat(32), scratch = () => mkdtempSync(join(tmpdir(), 'both-7771-'));
const CORE = (name) => `export const CORE = { name: '${name}' };\n`;
const BOTH = { 'adapter.js': CORE('adapter'), 'core.js': CORE('core') }, THIRD = { 'core.js': CORE('core'), 'main.js': CORE('main') };

/** One signed game over these files: as its app module registers it (`game`, run from `entry`) and as a package (`pkg`). */
function gameOf(name, files, entry) {
  const hash = treeHashHex(Object.entries(files).map(([path, t]) => ({ path, bytes: new TextEncoder().encode(t) })));
  const root = join(scratch(), hash);
  mkdirSync(root, { recursive: true });
  for (const [path, t] of Object.entries(files)) writeFileSync(join(root, path), t);
  const cores = new Map([[hash, { name, hash, root: pathToFileURL(root + '/').href, url: pathToFileURL(join(root, entry)).href, configs: new Map([[CONFIG, {}]]) }]]);
  const game = testGame({ name, cores, runTicksMax: 100, dev: `${name}-dev` });
  const pkg = { format: 'arena-plugin/v1', name, manifest: toHex(encodeManifest(game.manifest)), ancestors: [],
    donationSet: testDonationSet(`${name}-dev`).map((r) => ({ recipientPk: toHex(r.recipientPk), shareBps: r.shareBps, label: r.label })),
    cores: [{ hash, name, configs: [CONFIG], entry, files: Object.entries(files).map(([path, t]) => ({ path, body: Buffer.from(t).toString('base64') })) }], clients: [] };
  return { game, pkg, hash, id: toHex(game.gameId) };
}

/** A seat that hosts `g` from its app module: it lists the game, runs it from `entry`, and answers 409 for its package. */
async function hostedNotHandedOut(g, entry) {
  const seat = await serve(openStore(), { plugins: [g.game], port: 0 }), at = `http://127.0.0.1:${seat.port}`;
  try {
    const { games } = await (await fetch(`${at}/games`)).json();
    assert.equal(games.length, 1, 'it is hosted');
    const held = (await seat.judge.gameOf({ gameId: g.game.gameId })).get(g.id);
    assert.ok(String(held.cores.get(g.hash).url).endsWith(`/${entry}`), 'it runs from the file its app module names');
    const r = await fetch(`${at}/plugin?game=${g.id}`);
    assert.equal(r.status, 409, (await r.text()).slice(0, 200));
    assert.equal(packageOf(g.game), null);
  } finally { await seat.close(); }
}

for (const entry of ['adapter.js', 'core.js'])
  test(`#7771 a game with both names, run from its ${entry}, is hosted and not handed out`, () => hostedNotHandedOut(gameOf(`both-${entry.slice(0, 4)}`, BOTH, entry), entry));

test('#7771 a game whose app module names a third file is hosted and not handed out', () => hostedNotHandedOut(gameOf('third-file', THIRD, 'main.js'), 'main.js'));

test('#7771 a package received with both names is refused, whichever it names', () => {
  for (const entry of ['adapter.js', 'core.js']) {
    const g = gameOf('both-sent', BOTH, entry), v = verifyPackage(g.pkg, { verify: verifyEd25519, want: g.id });
    assert.equal(v.ok, false, entry);
    assert.match(v.why, /exactly one of adapter\.js and core\.js/);
  }
  const { 'core.js': _, ...one } = BOTH, g = gameOf('one-sent', one, 'adapter.js'), v = verifyPackage(g.pkg, { verify: verifyEd25519, want: g.id });
  assert.equal(v.ok, true, `control: the same game with one name is taken: ${v.why}`);
});

test('#7771 a game with both names installed before that rule loads at a start from its adapter.js, so a seat that advertises it starts', async () => {
  const dir = scratch(), g = gameOf('both-kept', BOTH, 'adapter.js');
  installPackage(dir, g.pkg, g.id);
  for (const start of ['first', 'second, its trial kept']) {
    const got = await loadInstalled(dir, { verify: verifyEd25519 });
    assert.deepEqual(got.refused, [], start);
    assert.match(String(got.registrations[0].cores.get(g.hash).url), /\/adapter\.js$/, start);
    const plugins = hostedPlugins(got.registrations);
    assert.equal(advertisedAppsCheck({ hostedGames: [g.game.gameId] }, plugins).ok, true, start);
    assert.equal(packageOf(plugins.get(g.id)), null, 'nor is it handed out from there');
  }
});

test('#7771 an installed tree with both names that names its core.js was never loaded, and is not now', async () => {
  const dir = scratch(), g = gameOf('both-other', BOTH, 'core.js');
  installPackage(dir, g.pkg, g.id);
  const got = await loadInstalled(dir, { verify: verifyEd25519 });
  assert.equal(got.registrations.length, 0);
  assert.match(got.refused[0].why, /runs from its adapter\.js/);
});
