// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3935: every app of the release is hosted unless the operator took it out - at install, after an update that brings a new app,
// and at the seat's start after an older updater moved the node; the owner page's Hosted switch writes the choice and arena.conf's apps=.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appsIn, chosenApps, optedOutApps } from '../src/apps.js';
import { appsSetting, nodeState } from '../src/state.js';
import { withNewAppVersions } from '../src/update.js';
import { setAppHosted, hostedAppsView } from '../src/hosted-apps.js';
import { withReleaseAppVersions } from '../../arena-node/src/app-fetch.js';

// a release with the three apps of #569 and one app new in it (a fourth game)
function release(ids) {
  const r = mkdtempSync(join(tmpdir(), 'rel3935-'));
  for (const id of ids) {
    mkdirSync(join(r, 'packages', id, 'plugin'), { recursive: true });
    writeFileSync(join(r, 'packages', id, 'app.json'), JSON.stringify({ id, title: id, registrations: [`plugin/${id}.js`, `plugin/${id}-v2.js`] }));
  }
  return r;
}
const THREE = ['nextblock', 'btc-updown', 'rock-paper-scissors'];

test('#3935 a node installed before an app existed hosts it after the update; an app the operator unticked stays out', () => {
  const R = release([...THREE, 'chess']);
  const apps = appsIn(R);
  // installed with all three chosen (the old wizard saved `apps` only): the new app is hosted
  const all = chosenApps({ apps: THREE }, apps);
  console.log('  MEASURED #3935 hosted after the update (saved apps = the three):', all.join(' '));
  assert.deepEqual([...all].sort(), [...THREE, 'chess'].sort());
  // unticked Up/Down in the old wizard: still out, the new app in
  assert.deepEqual([...chosenApps({ apps: ['nextblock', 'rock-paper-scissors'] }, apps)].sort(), ['chess', 'nextblock', 'rock-paper-scissors']);
  assert.deepEqual(optedOutApps({ apps: ['nextblock', 'rock-paper-scissors'] }), ['btc-updown']);
  // the new wizard writes appsOff: only those stay out
  assert.deepEqual(chosenApps({ apps: ['nextblock'], appsOff: ['chess'] }, apps).sort(), ['btc-updown', 'nextblock', 'rock-paper-scissors']);
  assert.deepEqual(chosenApps({}, apps).length, 4, 'nothing saved: every app');
  assert.deepEqual(chosenApps({ appsOff: apps.map((a) => a.id) }, apps).length, 4, 'all taken out: never nothing');
});

test('#3935 the update writes the new app into apps=, not only new versions of the listed ones', () => {
  const R = release([...THREE, 'chess']);
  const s = { apps: THREE };
  const conf = `apps=${THREE.map((id) => join(R, 'packages', id, 'plugin', `${id}.js`)).join(',')}\nport=1\n`;
  const out = withNewAppVersions(conf, R, appsSetting(s, R));
  const listed = /^apps=(.*)$/m.exec(out)[1].split(',');
  assert.ok(listed.includes(join(R, 'packages/chess/plugin/chess.js')) && listed.includes(join(R, 'packages/chess/plugin/chess-v2.js')), 'the new app is hosted');
  assert.equal(listed.length, 8);
  assert.equal(withNewAppVersions(out, R, appsSetting(s, R)), out, 'a second update adds nothing');
  // taken out: not in want, not added
  const off = withNewAppVersions(conf, R, appsSetting({ apps: THREE, appsOff: ['chess'] }, R));
  assert.ok(!off.includes('chess'));
});

test('#3935 at the seat\'s start (an older updater moved the node): the hosted apps are added to ARENA_APPS', () => {
  const R = release([...THREE, 'chess']);
  const apps = appsIn(R);
  const value = join(R, 'packages/nextblock/plugin/nextblock.js');
  const r = withReleaseAppVersions(value, apps, { hosted: chosenApps({ apps: THREE }, apps) });
  assert.equal(r.value.split(',').length, 8);
  assert.equal(withReleaseAppVersions(value, apps).value.split(',').length, 2, 'without the state: only new versions of the listed app, as before');
});

test('#3935 the owner page\'s Hosted switch: state and arena.conf written, the last app never taken out', () => {
  const R = release([...THREE, 'chess']);
  const home = mkdtempSync(join(tmpdir(), 'home3935-'));
  const st = nodeState(home); st.save({ apps: THREE });
  writeFileSync(join(home, 'arena.conf'), `# the node\napps=${join(R, 'packages/nextblock/plugin/nextblock.js')}\nport=8770\n`);
  assert.deepEqual(hostedAppsView(st.read(), R).map((a) => [a.id, a.hosted]), [['nextblock', true], ['btc-updown', true], ['chess', true], ['rock-paper-scissors', true]]);
  const r = setAppHosted({ home, release: R, app: 'rock-paper-scissors', hosted: false });
  assert.equal(r.changed, true);
  assert.deepEqual(st.read().appsOff, ['rock-paper-scissors']);
  const conf = readFileSync(join(home, 'arena.conf'), 'utf8');
  assert.match(conf, /^port=8770$/m); assert.ok(!conf.includes('rock-paper-scissors')); assert.ok(conf.includes('chess-v2.js'));
  assert.equal(setAppHosted({ home, release: R, app: 'rock-paper-scissors', hosted: false }).changed, false);
  assert.equal(setAppHosted({ home, release: R, app: 'rock-paper-scissors', hosted: true }).changed, true);
  assert.ok(readFileSync(join(home, 'arena.conf'), 'utf8').includes('rock-paper-scissors-v2.js'));
  for (const id of ['nextblock', 'btc-updown', 'chess']) setAppHosted({ home, release: R, app: id, hosted: false });
  assert.match(setAppHosted({ home, release: R, app: 'rock-paper-scissors', hosted: false }).why, /at least one app/);
  assert.match(setAppHosted({ home, release: R, app: 'go', hosted: true }).why, /no app go/);
});
