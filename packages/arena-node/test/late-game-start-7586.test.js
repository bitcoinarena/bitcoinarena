// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7586: a game hosted after the start is the game the start would have hosted, and its check leaves nothing behind.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { schnorr } from '@noble/curves/secp256k1.js';
import { serve } from '../src/server.js';
import { openStore } from '../src/store.js';
import { hostedPlugins } from '../src/plugins.js';
import { timeError } from '../src/core-sandbox.js';
import { packageOf, installPackage, loadInstalled } from '../src/plugin-package.js';
import { lateGames, checkLate, checkApart } from '../src/late-games.js';
import { ownerSecretFromSeed, signOwnerRequest } from '../src/owner.js';
import { verifyEd25519 } from '../src/ed25519.js';
import { testGame } from './plugins/sign.js';
import { RPS } from './plugins/rps/index.js';
import { TALLY_CORE, TALLY_CONFIG_HASH } from './plugins/tally/index.js';
import { TALLY_RUN_TICKS } from './plugins/tally/core.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { askedAgain } from './asked-again.js';

// this process's own children, by their state ('Z': ended, and nobody took its exit)
const children = () => readdirSync('/proc').filter((p) => /^\d+$/.test(p)).map((p) => {
  try { const [state, parent] = readFileSync(`/proc/${p}/stat`, 'utf8').split(') ')[1].split(' '); return Number(parent) === process.pid ? state : null; } catch { return null; }
}).filter(Boolean);

// first in this file: the seats of the tests below load cores of their own
test('#7586: a late check leaves no dead process behind', { skip: process.platform === 'linux' ? false : 'reads /proc' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'w7586-start-'));
  installPackage(dir, packageOf(RPS), toHex(RPS.gameId));
  assert.deepEqual(children(), []);
  let most = 0;
  const watch = setInterval(() => { most = Math.max(most, children().length); }, 5);
  try {   // a timer left running after a red keeps the file from ending (kanban #7750)
    for (let i = 0; i < 3; i++) assert.deepEqual(await askedAgain(() => checkApart({ dir: join(dir, toHex(RPS.gameId)), id: toHex(RPS.gameId), parents: [] })), { ok: true });
  } finally { clearInterval(watch); }
  assert.ok(most > 0, 'the check ran its core in a process of its own');
  for (const end = Date.now() + 30000; Date.now() < end && children().some((state) => state !== 'Z');) await new Promise((ok) => setTimeout(ok, 20));
  assert.deepEqual(children(), []);
});

// The launcher's registration and an installed version on the same core and config hash: the config's object is only in the launcher's,
// a package carries its hash alone (kanban #3371)
const CONFIG_HEX = toHex(TALLY_CONFIG_HASH);
const CONFIG = { worldShared: true, committeeBeforeMs: 5000 };
const tallyWith = (name, config) => testGame({ name, cores: new Map([[TALLY_CORE.hash, { ...TALLY_CORE, configs: new Map([[CONFIG_HEX, config]]) }]]), runTicksMax: TALLY_RUN_TICKS });
const launchers = () => tallyWith('cfg-launcher', { ...CONFIG });
const INSTALLED = tallyWith('cfg-installed', {});
const ID = toHex(INSTALLED.gameId);
const configOf = (hosted) => hosted.get(ID).cores.get(TALLY_CORE.hash).configs.get(CONFIG_HEX);
const quiet = () => {};

for (const [how, off] of [['off for time too', (D, core) => { if ([...D.cores.values()].includes(core)) throw timeError('slow'); }],
  ['refused for good', (D, core) => { if ([...D.cores.values()].includes(core)) throw new Error('it is broken'); }]]) {
  test(`#7586: an installed game hosted late has the config of the launcher's registration, which is ${how}`, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'w7586-start-'));
    installPackage(dir, packageOf(INSTALLED), ID);
    const { refused } = await loadInstalled(dir, { verify: verifyEd25519, trial: () => ({ ok: false, outOfTime: true, cases: 0, why: 'the trial did not finish' }) });
    const D = launchers();
    const hosted = hostedPlugins([D, RPS], { log: quiet, load: (core) => off(D, core) });
    assert.ok(!hosted.has(toHex(D.gameId)) && !hosted.has(ID));
    const [first] = lateGames({ hosted, installed: refused, verify: verifyEd25519, check: (job) => checkLate(job, { trial: () => ({ ok: true, cases: 9 }) }) });
    assert.deepEqual(await first.ask(), { ok: true });
    assert.deepEqual(configOf(hosted), CONFIG);
    assert.deepEqual([...hosted.get(ID).sharedWorld], [CONFIG_HEX]);
  });
}

test('#7586: a game the owner installs has the config of a launcher\'s registration this seat does not host', { timeout: 60000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'w7586-start-'));
  const secret = ownerSecretFromSeed(new Uint8Array(32).fill(7));
  const rec = { pubkey: toHex(schnorr.getPublicKey(secret)), claimedAtMs: 1, settings: { sources: [], takeMarkets: false } };
  const from = await serve(openStore(':memory:'), { port: 0, plugins: [INSTALLED] });
  const node = await serve(openStore(':memory:'), { port: 0, plugins: [RPS, { ...launchers(), donationSet: [] }], pluginsDir: dir,
    owner: { store: { read: () => rec, write: (o) => Object.assign(rec, o), writeCode: () => {} } } });
  try {
    const at = (d, p) => `http://127.0.0.1:${d.port}${p}`;
    const self = (await (await fetch(at(node, '/owner'))).json()).node;
    const r = await askedAgain(async () => {
      const body = signOwnerRequest({ node: self, action: 'install', args: { game: ID, from: at(from, '') }, secret, sign: (m, k) => schnorr.sign(m, k), pubkeyOf: (k) => schnorr.getPublicKey(k) });
      const answer = await fetch(at(node, '/owner/plugins/install'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      return { ...await answer.json(), status: answer.status };
    });
    assert.equal(r.status, 200, r.why);
    assert.deepEqual(configOf(node.round.plugins), CONFIG);
  } finally { await node.close(); await from.close(); }
});
