// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AUDIT census a10-1-1 (find only): the #3831 rule - "a lack of hosted games only waits for READ_AGAIN_MS (6 h) after the last paid
// update, versions arriving meanwhile go out together in one update" - lives in the seat's own advert check (arena-node advert-self.js
// ownAdvertDue). The installer node's seat also runs the #3965 refresher (arena-installer advert-refresh.js, every 30 min, every 5 min
// while unpaid), which calls change-roles.js refreshHostedGames: it posts a paid advertisement update (funding + update tx from the node
// wallet) whenever the installed packages in node.db.plugins differ from state.hostedGames, with no wait after the last games update.
// The auto-update sweep (#4019) takes one new head per game family per hour, unattended, from any seat's GET /games listing. So a
// developer who signs one new version an hour makes every installer node hosting the game pay one advertisement update an hour.
//
// Safe behaviour asserted here: a second games-only change shortly after a paid games update is NOT posted at once (as #3831 rules for
// the seat's own check); it waits and goes out together with later versions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { nodeState } from '../src/state.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { SUPPORTED_PROTOCOL_VERSIONS } from '../../arena-protocol/src/constants.js';
import { packageOf, installPackage } from '../../arena-node/src/plugin-package.js';
import { ROCK_PAPER_SCISSORS as RPS_V1 } from '../../rock-paper-scissors/plugin/rock-paper-scissors.js';
import { GAME as RPS_V2 } from '../../rock-paper-scissors/plugin/rock-paper-scissors-v2.js';

const repo = join(import.meta.dirname, '..', '..', '..');
const tmpBase = process.env.TMPDIR || join(repo, '.tmp');

function bondedNode() {
  mkdirSync(tmpBase, { recursive: true });
  const home = mkdtempSync(join(tmpBase, 'audit-census-a10-1-1-'));
  const state = nodeState(home);
  writeFileSync(join(home, 'seed.hex'), '11'.repeat(32));
  const db = new DatabaseSync(join(home, 'node.db'));
  db.exec('CREATE TABLE identity (one INTEGER PRIMARY KEY, secret BLOB)'); db.prepare('INSERT INTO identity VALUES (0, ?)').run(new Uint8Array(32).fill(6)); db.close();
  state.save({ roles: ['verify', 'settlement'], chain: { kind: 'core' }, owner: { pubkey: 'ab'.repeat(32) }, reach: { mode: 'permanent', url: 'https://node.example.com' },
    apps: ['nextblock'], bond: { txid: '77'.repeat(32), vout: 0, sats: '50000', maturity: 157057 } });
  mkdirSync(join(home, 'node.db.plugins'), { recursive: true });
  const sent = [];
  let coin = 0;
  const chainKit = {
    coinsOf: async () => ({ tip: 157000, coins: [{ txid: (++coin).toString(16).padStart(2, '0').repeat(32), vout: 1, sats: 200000 }] }),
    broadcast: async (_c, hex) => { sent.push(hex); return toHex(Uint8Array.from(parseTransaction(fromHex(hex)).txid).reverse()); },
    seen: async () => ({ confirmations: 1 }),
  };
  return { home, state, sent, chainKit };
}

test('a games-only change right after a paid games update is not posted again at once (#3831 rule on the #3965 refresher path)', async () => {
  const { refreshHostedGames } = await import('../src/change-roles.js');
  const { hostedGameIdsOf } = await import('../src/apps.js');
  const n = bondedNode();
  const release = await hostedGameIdsOf(repo, ['nextblock']);
  n.state.save({ hostedGames: release, advertProtocols: SUPPORTED_PROTOCOL_VERSIONS });
  const plugins = join(n.home, 'node.db.plugins');

  // hour 0: the auto-update sweep took RPS v1 (the family's head); the refresher posts the update naming it - fair, the first one
  installPackage(plugins, packageOf(RPS_V1), toHex(RPS_V1.gameId));
  { const refused = []; const ids = await hostedGameIdsOf(repo, ['nextblock'], undefined, { pluginsDir: plugins, refused });
    assert.ok(ids.includes(toHex(RPS_V1.gameId)), `v1 is hosted from the plugins dir: ${JSON.stringify(refused)}`); }
  const t0 = Date.parse('2026-12-04T10:00:00Z');
  const first = await refreshHostedGames({ home: n.home, release: repo, state: n.state, chainKit: n.chainKit, post: true, nowMs: t0 });
  assert.equal(first.ok, true, first.why);
  const afterFirst = n.sent.length;
  assert.ok(afterFirst >= 1, `the first games update was sent: ${JSON.stringify(first)}`);

  // hour 1: the developer signed v2 (free for them); the sweep takes it, the refresher's next 30-min pass runs
  installPackage(plugins, packageOf(RPS_V2, { ancestors: [RPS_V1.manifest] }), toHex(RPS_V2.gameId));
  { const refused = []; const ids = await hostedGameIdsOf(repo, ['nextblock'], undefined, { pluginsDir: plugins, refused });
    assert.ok(ids.includes(toHex(RPS_V2.gameId)), `v2 is hosted from the plugins dir: ${JSON.stringify(refused)}`); }
  const second = await refreshHostedGames({ home: n.home, release: repo, state: n.state, chainKit: n.chainKit, post: true, nowMs: t0 + 3600000 });
  const paidAgain = n.sent.length - afterFirst;
  assert.equal(paidAgain, 0, `an hour after a paid games update, one new version made the node wallet pay another update at once (${paidAgain} more tx sent, plan ${JSON.stringify(second.plan || second.why)}): `
    + 'one version an hour by the developer is one paid update an hour per hosting node, with no #3831 6 h hold on this path');
});
