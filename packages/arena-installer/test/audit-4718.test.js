// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4718 (wf20 d1-game-installer-1, angle: a hostile game author). refreshHostedGames keeps EVERY game the advertisement named once ANY installed
// package is refused (`if (refused.length) now = [...now, ...had]`), not only the refused package's own game. A hostile author's version that
// the start check refuses at every pass (left on disk: loadInstalled never moves a refused package aside) so freezes the node's advertisement:
// a game the owner removed (/owner/plugins/remove renames it .removed-...) or switched off is never advertised away (#4460 broken), and the
// census keeps drawing the node for rounds its seat refuses.
// Safe behaviour: a refused package keeps only ITS game (the directory's game id) advertised; a game removed for good is dropped.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { nodeState } from '../src/state.js';
import { readAdvertUpdate } from '../../arena-protocol/src/advert-update.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const repo = join(import.meta.dirname, '..', '..', '..');
const RPS_ID = 'cd'.repeat(32);   // a game this node advertised and its owner removed (its directory moved aside)
const HOSTILE_ID = 'ab'.repeat(32);   // a hostile author's installed version that every start check refuses

async function run({ hostile, hostileNamed = false }) {
  const { refreshHostedGames } = await import('../src/change-roles.js');
  const { hostedGameIdsOf } = await import('../src/apps.js');
  const home = mkdtempSync(join(tmpdir(), 'wf20-d1-1-'));
  const state = nodeState(home);
  writeFileSync(join(home, 'seed.hex'), '11'.repeat(32));
  const db = new DatabaseSync(join(home, 'node.db'));
  db.exec('CREATE TABLE identity (one INTEGER PRIMARY KEY, secret BLOB)'); db.prepare('INSERT INTO identity VALUES (0, ?)').run(new Uint8Array(32).fill(6)); db.close();
  const plugins = join(home, 'node.db.plugins');
  mkdirSync(plugins, { recursive: true });
  mkdirSync(join(plugins, RPS_ID));
  // the owner removes RPS: the seat moves its directory aside (server.js removeGame), never deletes it
  renameSync(join(plugins, RPS_ID), join(plugins, `.removed-1-${RPS_ID}`));
  // the hostile author's version: kept on disk, refused at every check
  if (hostile) mkdirSync(join(plugins, HOSTILE_ID));
  if (hostile) writeFileSync(join(plugins, HOSTILE_ID, 'package.json'), JSON.stringify({ format: 'arena-plugin/v1', manifest: '00', cores: [], clients: [], ancestors: [] }));
  const release = await hostedGameIdsOf(repo, ['orange-pill-run']);
  const named = [...release, RPS_ID, ...(hostileNamed ? [HOSTILE_ID] : [])].sort();
  state.save({ roles: ['verify', 'settlement'], chain: { kind: 'core' }, owner: { pubkey: 'ab'.repeat(32) }, reach: { mode: 'permanent', url: 'https://node.example.com' },
    appsOff: [], bond: { txid: '77'.repeat(32), vout: 0, sats: '50000', maturity: 157057 }, hostedGames: named, auditGranted: true,
    advertProtocols: (await import('../../arena-protocol/src/constants.js')).SUPPORTED_PROTOCOL_VERSIONS });
  const sent = [];
  const chainKit = { coinsOf: async () => ({ tip: 157000, coins: [{ txid: '5a'.repeat(32), vout: 1, sats: 20000 }] }),
    broadcast: async (_c, hex) => { sent.push(hex); return toHex(Uint8Array.from(parseTransaction(fromHex(hex)).txid).reverse()); } };
  // pass after pass (the 30-minute games check): the removed game must go at some pass
  let last;
  for (let i = 0; i < 3; i++) last = await refreshHostedGames({ home, release: repo, state, chainKit, post: true, nowMs: Date.now() + i * 7 * 3600000 });
  return { sent, last };
}
function check({ sent, last }) {
  assert.ok(sent.length > 0, `the removed RPS is never advertised away while an unrelated package is refused: ${JSON.stringify(last)}`);
  const read = readAdvertUpdate(fromHex(sent[sent.length - 1]), { network: 'testnet4' });
  assert.ok(!read.advert.hostedGames.map((g) => toHex(g)).includes(RPS_ID), 'the advertisement no longer names the removed RPS');
}

test('control: with no refused package the removed game is advertised away', async () => check(await run({ hostile: false })));
test('one refused package of another game does not keep a removed game advertised for good', async () => check(await run({ hostile: true })));
test('a refused package keeps its own advertised game named, while the removed game goes', async () => {
  const got = await run({ hostile: true, hostileNamed: true });
  check(got);
  const read = readAdvertUpdate(fromHex(got.sent[got.sent.length - 1]), { network: 'testnet4' });
  assert.ok(read.advert.hostedGames.map((g) => toHex(g)).includes(HOSTILE_ID), 'the refused package\'s own game stays advertised');
});
