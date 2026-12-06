// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// STATE AUDIT #1489 sm1-node-31 (find only, gap in #4364): the node's advertisement vs the games its seat hosts.
//
// Invariant: once the owner takes an app out (Hosted switch, hosted-apps.js setAppHosted; the owner page restarts the seat, which then
// refuses every round of that app - server.js unhostedRefusal), the next games check posts the advertisement update that drops its games,
// so the census stops drawing the node for rounds it will not serve.
//
// Path: a games update was paid an hour ago (state.gamesUpdate, e.g. auto-update took a new version) -> the owner takes an app out ->
// the refresher's next pass (refreshHostedGames post) finds a games-only change (same protocols) and answers `held` for up to 6 h (#4364
// GAMES_UPDATE_HOLD_MS): the hold meant for ADDED versions also holds a REMOVAL. The advertisement keeps naming games the seat refuses.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { nodeState } from '../src/state.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { SUPPORTED_PROTOCOL_VERSIONS } from '../../arena-protocol/src/constants.js';

const repo = join(import.meta.dirname, '..', '..', '..');
const tmpBase = process.env.TMPDIR || join(repo, '.tmp');

// a release with two apps, each one real registration (the arena-node test plugins' tally core under two game names)
function releaseOfTwo() {
  mkdirSync(tmpBase, { recursive: true });
  const r = mkdtempSync(join(tmpBase, 'sm1-node-31-rel-'));
  const sign = pathToFileURL(join(repo, 'packages/arena-node/test/plugins/sign.js')).href;
  const tally = pathToFileURL(join(repo, 'packages/arena-node/test/plugins/tally/index.js')).href;
  const core = pathToFileURL(join(repo, 'packages/arena-node/test/plugins/tally/core.js')).href;
  for (const id of ['alpha', 'beta']) {
    const dir = join(r, 'packages', id);
    mkdirSync(join(dir, 'plugin'), { recursive: true });
    writeFileSync(join(dir, 'plugin', 'game.js'), `import { testGame } from '${sign}';\nimport { TALLY_CORE } from '${tally}';\nimport { TALLY_RUN_TICKS } from '${core}';\n`
      + `export const GAME = testGame({ name: 'sm1-node-31-${id}', cores: new Map([[TALLY_CORE.hash, TALLY_CORE]]), runTicksMax: TALLY_RUN_TICKS });\n`);
    writeFileSync(join(dir, 'app.json'), JSON.stringify({ id, title: id, registrations: ['plugin/game.js'] }));
  }
  return r;
}

function bondedNode() {
  const home = mkdtempSync(join(tmpBase, 'sm1-node-31-'));
  const state = nodeState(home);
  writeFileSync(join(home, 'seed.hex'), '11'.repeat(32));
  const db = new DatabaseSync(join(home, 'node.db'));
  db.exec('CREATE TABLE identity (one INTEGER PRIMARY KEY, secret BLOB)'); db.prepare('INSERT INTO identity VALUES (0, ?)').run(new Uint8Array(32).fill(6)); db.close();
  state.save({ roles: ['verify', 'settlement', 'audit'], auditGranted: true, chain: { kind: 'core' }, owner: { pubkey: 'ab'.repeat(32) },
    reach: { mode: 'permanent', url: 'https://node.example.com' }, bond: { txid: '77'.repeat(32), vout: 0, sats: '50000', maturity: 157057 } });
  const sent = [];
  let coin = 0;
  const chainKit = {
    coinsOf: async () => ({ tip: 157000, coins: [{ txid: (++coin).toString(16).padStart(2, '0').repeat(32), vout: 1, sats: 200000 }] }),
    broadcast: async (_c, hex) => { sent.push(hex); return toHex(Uint8Array.from(parseTransaction(fromHex(hex)).txid).reverse()); },
    seen: async () => ({ confirmations: 1 }),
  };
  return { home, state, sent, chainKit };
}

test('sm1-node-31: an app the owner took out is dropped from the advertisement at the next games check, not held 6 h', async () => {
  const { refreshHostedGames } = await import('../src/change-roles.js');
  const { setAppHosted } = await import('../src/hosted-apps.js');
  const { hostedGameIdsOf, appsIn } = await import('../src/apps.js');
  const R = releaseOfTwo();
  const n = bondedNode();
  const both = await hostedGameIdsOf(R, ['alpha', 'beta'], appsIn(R));
  const marketOnly = await hostedGameIdsOf(R, ['beta'], appsIn(R));
  assert.equal(both.length, 2, `two games hosted: ${JSON.stringify(both)}`);
  const t0 = Date.parse('2026-12-06T10:00:00Z');
  // advertised: both games, the release's protocols; a games update was paid an hour ago (auto-update took a version)
  n.state.save({ hostedGames: both, advertProtocols: SUPPORTED_PROTOCOL_VERSIONS, gamesUpdate: { txid: 'aa'.repeat(32), advertId: 'bb'.repeat(32), before: 1, after: 2, atMs: t0 - 3600000 } });

  // the owner takes app beta out on the owner page: state.appsOff and arena.conf apps= (the seat restarts and refuses its rounds)
  const off = setAppHosted({ home: n.home, release: R, app: 'beta', hosted: false, state: n.state });
  assert.equal(off.ok, true, off.why);
  assert.ok(off.changed);

  // the seat's refresher runs its pass (2 min after the restart)
  const r = await refreshHostedGames({ home: n.home, release: R, state: n.state, chainKit: n.chainKit, post: true, nowMs: t0 + 120000 });
  const advertised = n.state.read().hostedGames;
  console.log('  MEASURED sm1-node-31 refresh answer:', JSON.stringify({ ok: r.ok, held: r.held, why: r.why, sent: n.sent.length, advertised: advertised.length }));
  assert.equal(n.sent.length > 0, true, `no advertisement update was sent after the owner took an app out (answer ${JSON.stringify(r)}): the census keeps drawing the node `
    + `for the removed game's rounds, which its seat refuses, for up to 6 h`);
  assert.ok(!advertised.includes(marketOnly[0]), 'the advertisement no longer names the game the seat stopped hosting');
});
