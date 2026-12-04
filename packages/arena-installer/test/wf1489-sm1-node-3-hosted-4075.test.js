// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 sm1-node-3 (state audit, node lifecycle): the owner page's Hosted switch (#3935, hosted-apps.js setAppHosted) writes two
// records - state.json (appsOff) first, then arena.conf's apps= - and decides "changed" from state.json alone. When the arena.conf write
// fails after the state was saved (a full disk, a file the seat cannot write; or the seat killed between the two), the owner's retry finds
// state.json already saying "out", answers { ok, changed: false } and never writes arena.conf: the seat keeps loading the app for good
// (the seat's start only ADDS hosted apps, withReleaseAppVersions) while state.json, the owner page and the advertisement (chosenApps)
// say it is not hosted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appsIn } from '../src/apps.js';
import { nodeState } from '../src/state.js';
import { setAppHosted, hostedAppsView } from '../src/hosted-apps.js';

function release(ids) {
  const r = mkdtempSync(join(tmpdir(), 'wf1489-sm1-node-3-rel-'));
  for (const id of ids) {
    mkdirSync(join(r, 'packages', id, 'plugin'), { recursive: true });
    writeFileSync(join(r, 'packages', id, 'app.json'), JSON.stringify({ id, title: id, registrations: [`plugin/${id}.js`] }));
  }
  return r;
}

test('sm1-node-3: a Hosted switch whose arena.conf write failed is written when the owner asks again', { skip: process.getuid && process.getuid() === 0 ? 'root ignores the file mode' : false }, () => {
  const R = release(['nextblock', 'btc-updown', 'rock-paper-scissors']);
  const home = mkdtempSync(join(tmpdir(), 'wf1489-sm1-node-3-'));
  const st = nodeState(home);
  st.save({ apps: ['nextblock', 'btc-updown', 'rock-paper-scissors'] });
  const conf = join(home, 'arena.conf');
  const all = appsIn(R).flatMap((a) => a.registrations).join(',');
  writeFileSync(conf, `apps=${all}\nport=8770\n`, { mode: 0o600 });
  // the arena.conf write fails once (the fault, made in this test's own fixture)
  chmodSync(conf, 0o400);
  let threw = null;
  try { setAppHosted({ home, release: R, app: 'rock-paper-scissors', hosted: false }); } catch (e) { threw = e.code || e.message; }
  chmodSync(conf, 0o600);
  assert.ok(threw, 'the first switch failed at arena.conf');
  // the owner presses the switch again
  const again = setAppHosted({ home, release: R, app: 'rock-paper-scissors', hosted: false });
  assert.equal(again.ok, true);
  const view = hostedAppsView(st.read(), R).find((a) => a.id === 'rock-paper-scissors');
  assert.equal(view.hosted, false, 'state.json and the owner page: not hosted');
  const text = readFileSync(conf, 'utf8');
  assert.ok(!text.includes('rock-paper-scissors'), `arena.conf still loads the app the owner took out (changed: ${again.changed}): ${/^apps=.*$/m.exec(text)[0]}`);
});
