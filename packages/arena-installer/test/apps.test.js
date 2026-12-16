// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE APPS STEP (kanban #569, 2026-10-21: "The node still comes with the 3 apps pre installed, that is a step in the installer
// where all apps are automatically selected"): the release's apps read from their app.json, all chosen at first, the choice saved by the
// wizard's door and written into the seat's settings - and an update moving every one of them to the new release.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync, existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { appsIn, appsEnvValue, appsView, chosenApps } from '../src/apps.js';
import { nodeState, seatEnv, nextStep, doneOf, STEPS } from '../src/state.js';
import { createWizard } from '../src/wizard.js';
import { envForRelease } from '../src/update.js';

const RELEASE = resolve(fileURLToPath(import.meta.url), '../../../..');
// EACH APP'S REGISTRATIONS AS ITS OWN app.json LISTS THEM (kanban #3919): since #575 the apps are their own repositories, placed at the
// apps.lock.json pin (tools/fetch-apps.mjs); every new version moves the count, so the expected lists are read from the placed app.json
// and the test holds what the installer does with them - Next Block first, then by title, each registration absolute and present
const appJson = (app) => JSON.parse(readFileSync(join(RELEASE, 'packages', app, 'app.json'), 'utf8'));
const reg = (app) => appJson(app).registrations.map((f) => join(RELEASE, 'packages', app, f));
const NEXTBLOCK = reg('nextblock');
const RPS = reg('rock-paper-scissors');
const UPDOWN = reg('btc-updown');
const OPR = reg('orange-pill-run');

test('the release\'s apps: Next Block first, then by title, each with every registration it hosts, absolute', () => {
  const apps = appsIn(RELEASE);
  assert.deepEqual(apps.map((a) => [a.id, a.title, a.short, a.registrations.length]), [
    ['nextblock', 'Tick Tock, Next Block', 'Next Block', NEXTBLOCK.length],
    ['btc-updown', 'Bitcoin Up or Down', 'Up or Down', UPDOWN.length],
    ['orange-pill-run', 'Orange Pill Run', 'Orange Pill Run', OPR.length],
    ['rock-paper-scissors', 'Rock Paper Scissors', 'Rock Paper Scissors', RPS.length]]);
  assert.ok([NEXTBLOCK, UPDOWN, OPR, RPS].every((l) => l.length > 0 && l.every((f) => existsSync(f))), 'every registration an app lists is in the release');
  assert.deepEqual([apps[0].registrations, apps[1].registrations, apps[2].registrations, apps[3].registrations], [NEXTBLOCK, UPDOWN, OPR, RPS]);
  assert.deepEqual(appsView(apps).map((a) => a.versions), [NEXTBLOCK.length, UPDOWN.length, OPR.length, RPS.length]);
  assert.deepEqual(appsIn(join(RELEASE, 'none')), [], 'no release folder: no apps');
});

test('ARENA_APPS: the chosen apps\' registrations, comma-joined; an unknown app refused by name; all chosen when none was saved', () => {
  assert.equal(appsEnvValue(RELEASE, ['rock-paper-scissors', 'nextblock']), [...NEXTBLOCK, ...RPS].join(','));
  assert.equal(appsEnvValue(RELEASE, ['nextblock', 'btc-updown', 'orange-pill-run', 'rock-paper-scissors']).split(',').length, NEXTBLOCK.length + UPDOWN.length + OPR.length + RPS.length);
  assert.throws(() => appsEnvValue(RELEASE, ['nextblock', 'chess']), /no app chess in this release/);
  const apps = appsIn(RELEASE);
  assert.deepEqual(chosenApps({}, apps), ['nextblock', 'btc-updown', 'orange-pill-run', 'rock-paper-scissors']);
  assert.deepEqual(chosenApps({ apps: ['btc-updown'], appsOff: ['nextblock', 'orange-pill-run', 'rock-paper-scissors'] }, apps), ['btc-updown']);
  assert.deepEqual(chosenApps({ apps: ['btc-updown'] }, apps), ['btc-updown', 'orange-pill-run'], 'legacy state without appsOff hosts new apps (#3935)');
});

test('seatEnv: the saved choice; every app with none saved (an older state); Next Block alone for a release without app.json', () => {
  const s = { port: 8470, roles: ['verify'], chain: { kind: 'core', url: 'http://x/' } };
  const appsLine = (env) => env.split('\n').find((l) => l.startsWith('ARENA_APPS=')).slice('ARENA_APPS='.length);
  assert.equal(appsLine(seatEnv({ ...s, apps: ['btc-updown'], appsOff: ['nextblock', 'orange-pill-run', 'rock-paper-scissors'] }, { home: '/h', release: RELEASE })), UPDOWN.join(','));
  assert.equal(appsLine(seatEnv(s, { home: '/h', release: RELEASE })), [...NEXTBLOCK, ...UPDOWN, ...OPR, ...RPS].join(','));
  assert.equal(appsLine(seatEnv({ ...s, apps: ['chess'] }, { home: '/h', release: RELEASE })), OPR.join(','), 'legacy state omitting LEGACY_APPS still hosts newer release apps (#3935)');
  assert.equal(appsLine(seatEnv({ ...s, appsOff: ['nextblock', 'btc-updown', 'orange-pill-run', 'rock-paper-scissors'] }, { home: '/h', release: RELEASE })), [...NEXTBLOCK, ...UPDOWN, ...OPR, ...RPS].join(','), 'opting out every app falls back to all');
  assert.equal(appsLine(seatEnv(s, { home: '/h', release: '/opt/arena' })), '/opt/arena/packages/nextblock/plugin/nextblock.js');
});

test('the step: after the roles; a state from before it that is past the seed does not go back to it', () => {
  assert.deepEqual(STEPS.slice(0, 5), ['start', 'chain', 'roles', 'apps', 'seed']);
  assert.equal(nextStep({ done: { chain: 1, roles: 2 } }), 'apps');
  assert.equal(nextStep({ done: { chain: 1, roles: 2, apps: 3 } }), 'seed');
  assert.equal(nextStep({ done: { chain: 1, roles: 2, seed: 3, owner: 4 } }), 'reach', 'an older state, mid-install');
  assert.equal(doneOf({ done: { seed: 3 } }).apps, 3);
});

test('the door: the release\'s apps in the state, all on; at least one, no unknown app; the choice saved and the step done', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'arena-apps-'));
  const state = nodeState(home);
  state.save({ chain: { kind: 'core', url: 'http://x/' }, roles: ['verify'], done: { chain: 1, roles: 2 } });
  const w = createWizard({ state, release: RELEASE, seatPort: 1 });
  const server = http.createServer((q, s) => w.handle(q, s));
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  t.after(() => { server.close(); rmSync(home, { recursive: true, force: true }); });
  const port = server.address().port; let cookie = '';
  const go = (method, path, body) => new Promise((ok) => {
    const q = http.request({ host: '127.0.0.1', port, method, path, headers: { cookie, 'x-arena-wizard': '1', 'content-type': 'application/json' } }, (r) => {
      if (r.headers['set-cookie']) cookie = r.headers['set-cookie'][0].split(';')[0];
      let b = ''; r.on('data', (d) => { b += d; }); r.on('end', () => { try { ok(JSON.parse(b)); } catch { ok(null); } });
    });
    if (body) q.write(JSON.stringify(body)); q.end();
  });
  await go('GET', `/?t=${w.token}`);
  const s = await go('GET', '/api/state');
  assert.equal(s.step, 'apps');
  assert.deepEqual(s.appInfo, [
    { id: 'nextblock', title: 'Tick Tock, Next Block', short: 'Next Block', versions: NEXTBLOCK.length },
    { id: 'btc-updown', title: 'Bitcoin Up or Down', short: 'Up or Down', versions: UPDOWN.length },
    { id: 'orange-pill-run', title: 'Orange Pill Run', short: 'Orange Pill Run', versions: OPR.length },
    { id: 'rock-paper-scissors', title: 'Rock Paper Scissors', short: 'Rock Paper Scissors', versions: RPS.length }]);
  assert.deepEqual(s.apps, ['nextblock', 'btc-updown', 'orange-pill-run', 'rock-paper-scissors'], 'all chosen at first');
  assert.deepEqual(await go('POST', '/api/apps', { apps: [] }), { ok: false, why: 'choose at least one app: Next Block, Up or Down, Orange Pill Run, Rock Paper Scissors' });
  assert.deepEqual(await go('POST', '/api/apps', { apps: ['nextblock', 'chess'] }), { ok: false, why: 'no app chess in this release' });
  assert.equal(state.read().done.apps, undefined, 'nothing saved on a refusal');
  const saved = await go('POST', '/api/apps', { apps: ['rock-paper-scissors', 'nextblock', 'nextblock'] });
  assert.deepEqual([saved.ok, saved.apps], [true, ['rock-paper-scissors', 'nextblock']]);
  // the games its bond names: every version of the chosen apps, sorted (2026-10-25: "the newest versions of games")
  assert.equal(saved.hostedGames.length, NEXTBLOCK.length + RPS.length, 'every version of Next Block and Rock Paper Scissors');
  assert.deepEqual(saved.hostedGames, [...saved.hostedGames].sort());
  assert.deepEqual(state.read().apps, ['rock-paper-scissors', 'nextblock']);
  const after = await go('GET', '/api/state');
  // the ids hosted, in the release's order (kanban #3935, 76b950d13: every app of the release less the ones opted out)
  assert.deepEqual([after.step, after.apps, Boolean(after.done.apps)], ['seed', ['nextblock', 'rock-paper-scissors'], true]);
});

test('an update moves every app registration to the new release, not only the last one', () => {
  const root = mkdtempSync(join(tmpdir(), 'arena-apps-up-'));
  try {
    const v1 = join(root, 'arena-node-2026.1.0-linux-x64'), v2 = join(root, 'arena-node-2026.1.1-linux-x64');
    const files = ['packages/nextblock/plugin/nextblock.js', 'packages/nextblock/plugin/nextblock-v2.js', 'packages/rock-paper-scissors/plugin/rock-paper-scissors.js'];
    for (const f of files) { mkdirSync(join(v2, f, '..'), { recursive: true }); writeFileSync(join(v2, f), ''); }
    const conf = `roles=verify,settlement\napps=${files.map((f) => join(v1, f)).join(',')}\nport=8470\n`;
    assert.equal(envForRelease(conf, v2), `roles=verify,settlement\napps=${files.map((f) => join(v2, f)).join(',')}\nport=8470\n`);
    assert.equal(envForRelease(`apps=${join(v1, files[0])},${join(v1, 'packages/gone/plugin/gone.js')}\r\n`, v2),
      `apps=${join(v2, files[0])},${join(v1, 'packages/gone/plugin/gone.js')}\r\n`, 'a path the new release does not carry stays as it was');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
