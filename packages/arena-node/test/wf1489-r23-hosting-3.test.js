// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 r23-hosting-3: A CORE MAY NAME ANY NUMBER OF CONFIGS (manifest.js: "at least one", a u16 vec - up to 65535 x 32 bytes, a
// 4 MB manifest, inside a 16 MB package), and plugins.js hostedPlugins checks them quadratically: for each installed config it scans the
// manifest's whole list with toHex - C x C hex encodings on the seat's thread. hostedPlugins runs on every adoptPackage (an owner's
// install, or autoUpdate taking the developer's next signed version unattended), at every start for every installed version (server.js
// serve), and a head-to-head game's single decide adapter may carry them too (the trial does not look at configs).
// Safe behaviour: the config check is linear, and the count bounded: a core with 3000 configs is refused outright (kanban #3847).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verifyPackage, installPackage, registrationFromPackage } from '../src/plugin-package.js';
import { hostedPlugins } from '../src/plugins.js';
import { MAX_MANIFEST_BYTES } from '../src/plugin-check.js';   // kanban #3847
import { verifyEd25519 } from '../src/ed25519.js';
import { testGame, testDonationSet } from './plugins/sign.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { encodeManifest, gameIdOf } from '../../arena-protocol/src/manifest.js';
import { askedAgain } from './asked-again.js';

const sha = (b) => createHash('sha256').update(b).digest('hex');

async function hostWith(C) {
  const name = `many-configs-${C}`;
  const src = `export const DECIDE = { name: 'many-configs', decide(moves) { return {}; } };\n`;
  const hash = sha(Buffer.from(src));
  const cfgs = Array.from({ length: C }, (_, i) => sha(`config ${i}`));
  const cores = new Map([[hash, { name, hash, configs: new Map(cfgs.map((h) => [h, {}])) }]]);
  const game = testGame({ name, cores, runTicksMax: 100 });
  const gameId = toHex(gameIdOf(game.manifest));
  const pkg = { format: 'arena-plugin/v1', name, manifest: toHex(encodeManifest(game.manifest)),
    donationSet: testDonationSet(name).map((r) => ({ recipientPk: toHex(r.recipientPk), shareBps: r.shareBps, label: r.label })),
    cores: [{ hash, name, configs: cfgs, source: Buffer.from(src).toString('base64') }], clients: [] };
  const v = await askedAgain(() => verifyPackage(pkg, { verify: verifyEd25519, want: gameId }));
  // kanban #3847: the count is now bounded - a manifest past MAX_MANIFEST_BYTES (here 1500 or 3000 configs) is refused at once, and
  // hostedPlugins leaves it out without a config check; within the bound (400 configs) the check stays linear
  if (pkg.manifest.length / 2 > MAX_MANIFEST_BYTES) {
    assert.equal(v.ok, false); assert.match(v.why, /its manifest is \d+ bytes, more than/);
    assert.throws(() => hostedPlugins([game], { verify: verifyEd25519, log: () => {} }), /more than the \d+ a seat hosts/);
    return null;
  }
  assert.ok(v.ok, v.why);
  const at = installPackage(mkdtempSync(join(tmpdir(), 'wf1489-r23-hosting-3-')), pkg, gameId);
  const reg = await registrationFromPackage(at, pkg);
  // kanban #7755: the work is counted, not the time - how often the manifest's list of configs is read
  let reads = 0;
  const counted = (list) => new Proxy(list, { get(of, key) { if (typeof key === 'string' && /^\d+$/.test(key)) reads++; return Reflect.get(of, key); } });
  const manifest = { ...reg.manifest, cores: reg.manifest.cores.map((c) => ({ ...c, configs: counted(c.configs) })) };
  const hosted = hostedPlugins([{ ...reg, manifest }], { verify: verifyEd25519 });
  assert.ok(hosted.has(gameId), 'the game is hosted');
  console.log(`  FACTS r23-hosting-3: ${C} configs: hostedPlugins read the manifest's list ${reads} times`);
  return reads;
}

test('#1489 r23-hosting-3: hostedPlugins reads a core\'s listed configs a few times each, never once per installed config', async () => {
  await hostWith(3000);   // kanban #3847: past MAX_MANIFEST_BYTES, refused before any config check
  const C = 400, reads = await hostWith(C);
  assert.ok(reads >= C, `the count sees the config check: ${reads} reads of ${C} configs`);
  assert.ok(reads < 50 * C, `${reads} reads of a list of ${C} configs: the check is quadratic`);
});
