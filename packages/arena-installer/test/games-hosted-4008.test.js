// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE 2.0 CHECK OF #3935 ON THE REAL RELEASE (kanban #4008, #3935 step 1): with the apps at their pins (apps.lock.json, fetched as a node
// fetches them), every app the release carries is listed by the installer, hosted by default on a fresh install, hosted after the update
// of a node a 1.9 installer set up (its state names the three apps of #569 only), shown hosted by the owner page, and every one of its
// registrations is a game the seat loads (GAME) and the advertisement names (hostedGameIdsOf). Orange Pill Run is checked by the same loop
// the day it is an app of the release (packages/orange-pill-run/app.json, once its manifest is signed - #3970, #3989); until then the
// OPR case says why it is not listed instead of passing silently.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { appsIn, appsView, chosenApps, hostedGameIdsOf, LEGACY_APPS } from '../src/apps.js';
import { appsSetting } from '../src/state.js';
import { withNewAppVersions } from '../src/update.js';
import { hostedAppsView } from '../src/hosted-apps.js';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const pins = JSON.parse(readFileSync(join(ROOT, 'apps.lock.json'), 'utf8')).apps;
const required = Object.entries(pins).filter(([, a]) => !a.optional).map(([name, a]) => ({ name, copy: a.copy, commit: a.commit }));
// the apps placed at their pins (app-fetch.js writes .arena-app.json; a checkout's own copy without it is not the pinned app)
const placed = required.filter((a) => { try { return JSON.parse(readFileSync(join(ROOT, a.copy, '.arena-app.json'), 'utf8')).commit === a.commit; } catch { return false; } });
const skip = placed.length === required.length ? false : `the apps are not at their pins in this tree (${required.filter((a) => !placed.includes(a)).map((a) => a.name).join(', ')}): run app-fetch ensureApps first`;

test('#4008 every app of the 2.0 release: listed by the installer, hosted on a fresh install and after the update of a 1.9 node, shown hosted by the owner page', { skip }, async () => {
  const apps = appsIn(ROOT);
  const ids = apps.map((a) => a.id);
  console.log(`  MEASURED #4008 the release's apps: ${appsView(apps).map((a) => `${a.id} (${a.versions} versions)`).join(', ')}`);
  for (const a of required) assert.ok(existsSync(join(ROOT, a.copy, 'app.json')), `${a.name} carries app.json`);
  assert.equal(apps.length, required.length + (existsSync(join(ROOT, 'packages/orange-pill-run/app.json')) ? 1 : 0));
  // fresh install: the wizard's step lists every app, all ticked (nothing saved yet)
  assert.deepEqual(chosenApps({}, apps), ids);
  // a node a 1.9 installer set up (state.apps = the three of #569, no appsOff), moved by the update: every app hosted
  assert.deepEqual(chosenApps({ apps: [...LEGACY_APPS] }, apps), ids);
  const conf = `apps=${join(ROOT, 'packages/nextblock/plugin/nextblock.js')}\nport=8770\n`;
  const after = /^apps=(.*)$/m.exec(withNewAppVersions(conf, ROOT, appsSetting({ apps: [...LEGACY_APPS] }, ROOT)))[1].split(',');
  for (const a of apps) for (const r of a.registrations) assert.ok(after.includes(r), `the update hosts ${a.id}: ${r.slice(ROOT.length)}`);
  // the owner page's Apps view: every game, hosted
  const view = hostedAppsView({ apps: [...LEGACY_APPS] }, ROOT);
  const rows = Array.isArray(view) ? view : view.apps;
  for (const id of ids) assert.ok(rows.some((x) => x.id === id && x.hosted === true), `owner page: ${id} hosted`);
  // what the seat loads and the advertisement names: every registration a GAME, every app's games named
  let n = 0;
  for (const a of apps) for (const r of a.registrations) { const m = await import(pathToFileURL(r).href); assert.ok(m.GAME, `${r.slice(ROOT.length)} exports GAME`); n++; }
  const games = await hostedGameIdsOf(ROOT, ids, apps);
  console.log(`  MEASURED #4008 ${n} registrations load; the advertisement names ${games.length} game ids`);
  assert.ok(games.length > 0 && games.length <= n);
});

test('#4008 Orange Pill Run is an app of the release, listed and hosted like the others', { skip }, (t) => {
  const opr = join(ROOT, 'packages/orange-pill-run/app.json');
  if (!existsSync(opr)) {
    // not yet: say so (the case turns into the check of the test above once app.json is there)
    const plugin = readFileSync(join(ROOT, 'packages/orange-pill-run/plugin/opr.js'), 'utf8');
    assert.ok(/oprRegistration/.test(plugin), 'the registration builder of #3989 is there');
    t.skip('Orange Pill Run is not an app of this release yet: no packages/orange-pill-run/app.json - its manifest is not signed (#3970, #3989 question 1), and a seat refuses an ARENA_APPS module without GAME');
    return;
  }
  assert.ok(appsIn(ROOT).some((a) => a.id === 'orange-pill-run'));
});

test('#8393 a fresh install hosts the live versions from its first start: Next Block 18, Rock Paper Scissors 21, Up or Down 35, Orange Pill Run 4', { skip }, async () => {
  const apps = appsIn(ROOT);
  const regs = apps.flatMap((a) => a.registrations).map((r) => r.slice(ROOT.length));
  const games = await hostedGameIdsOf(ROOT, apps.map((a) => a.id), apps);
  // the registration each live version loads from, and the first 12 digits of the game id it advertises
  for (const [file, id] of [
    ['packages/nextblock/plugin/nextblock-v18.js', '1a3e91e30748'],
    ['packages/rock-paper-scissors/plugin/rock-paper-scissors-v21.js', '5b3ce864cf82'],
    ['packages/btc-updown/plugin/btc-updown-v35.js', '777634d67748'],
    ['packages/orange-pill-run/plugin/orange-pill-run-v4.js', 'c25a0fe4f95d'],
  ]) {
    assert.ok(regs.includes(file), `the release registers ${file}`);
    assert.ok(games.some((g) => g.startsWith(id)), `the advertisement names ${id} (${file})`);
  }
});
