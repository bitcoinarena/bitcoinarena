// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3936 (measured 2026-11-28 on an outside node): its bond spent the whole funding (51,768 sat), the node wallet held 0 sat, and the
// advertisement update naming a release's new games and protocols - paid from that wallet - could never be sent: the node stayed out of ~90 %
// of the rounds and only the auto-update log said so. A bond now keeps a fee reserve in the wallet, an unpaid update is kept in the state for
// the owner page (address, amount), and the node tries again every 5 minutes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { buildBond, buildAdvertUpdate, advertFor, ADVERT_RESERVE_SATS, ADVERT_UPDATE_SATS, ADVERT_UPDATES_KEPT, MARKER_SATS, BOND_MIN_SATS } from '../src/bond.js';
import { walletOf, payoutKeyOf } from '../src/wallet.js';
import { nodeState } from '../src/state.js';
import { depositParts } from '../src/wizard.js';
import { refreshHostedGames, isUnpaid } from '../src/change-roles.js';
import { runAutoUpdate } from '../src/auto-update.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { SUPPORTED_PROTOCOL_VERSIONS } from '../../arena-protocol/src/constants.js';
import { pathToFileURL } from 'node:url';

const repo = join(import.meta.dirname, '..', '..', '..');
const seed = new Uint8Array(32).fill(9);
const w = walletOf(seed);
const nodeSecret = new Uint8Array(32).fill(3);
const bondOf = (sats, o = {}) => buildBond({ wallet: w, nodeSecret, coins: [{ txid: '11'.repeat(32), vout: 0, sats }], tip: 156900, operatorId: 'op-test', roles: ['verify'],
  endpoint: 'https://node.example.com', payoutPubkey: payoutKeyOf(seed), nowMs: 1792300000000, ...o });

test('one advertisement update at the installer\'s rate fits ADVERT_UPDATE_SATS, even naming 80 games; the reserve is 5 of them', () => {
  for (const n of [1, 43, 80]) {   // 43: the games an installer node served on 2026-11-22
    const games = Array.from({ length: n }, (_, i) => toHex(new Uint8Array(32).fill(i + 1)));
    const advert = advertFor({ nodeKey: schnorr.getPublicKey(nodeSecret), operatorId: 'op-test', roles: ['verify', 'settlement'], endpoint: 'https://node.example.com',
      payoutPubkey: payoutKeyOf(seed), maturity: 157200, softwareHash: new Uint8Array(32), hostedGames: games });
    const u = buildAdvertUpdate({ wallet: w, nodeSecret, coins: [{ txid: '22'.repeat(32), vout: 0, sats: 100000 }], bond: { txid: '33'.repeat(32), vout: 0 }, advert, feeRate: 2 });
    const cost = MARKER_SATS + u.fees.funding + u.fees.update;
    console.log(`# MEASURED one advertisement update, ${n} games, 2 sat/vB: ${cost} sat (funding ${u.fees.funding}, update ${u.fees.update}, marker ${MARKER_SATS})`);
    assert.ok(cost <= ADVERT_UPDATE_SATS, `${cost} <= ${ADVERT_UPDATE_SATS}`);
  }
  assert.equal(ADVERT_RESERVE_SATS, BigInt(ADVERT_UPDATES_KEPT) * ADVERT_UPDATE_SATS);
  assert.equal(ADVERT_UPDATES_KEPT, 5);
});

test('a bond that would leave the wallet below the reserve is refused, with what to send; one that keeps it leaves it as change', () => {
  // the measured case: 51,768 sat for a 50,000 sat bond - all of it spent before, refused now
  assert.throws(() => bondOf(51768), (e) => {
    assert.match(e.message, /the wallet holds 51768 sat: a bond of 50000 sat needs at least (\d+) sat - (\d+) sat for the bond and its fees, and 15000 sat kept in the node wallet for its next 5 advertisement updates .*: send (\d+) sat more/);
    const [, need, bare, send] = /needs at least (\d+) sat - (\d+) sat.*send (\d+) sat more/.exec(e.message).map(Number);
    assert.equal(need, bare + 15000); assert.equal(send, need - 51768);
    return true;
  });
  const need = Number(/needs at least (\d+)/.exec((() => { try { bondOf(51768); } catch (e) { return e.message; } })())[1]);
  const b = bondOf(need);
  assert.equal(b.bondSats, BOND_MIN_SATS);
  assert.ok(b.changeSats >= ADVERT_RESERVE_SATS, `change ${b.changeSats} keeps the reserve`);
  // the old rule still answers without a reserve (reserveSats 0)
  assert.equal(bondOf(51768, { reserveSats: 0n }).bondSats, BOND_MIN_SATS);
});

test('the deposit the bond step asks names the reserve as its own part', () => {
  const parts = depositParts({ roles: ['verify'] }, 0);
  assert.equal(parts.updates, Number(ADVERT_RESERVE_SATS));
  assert.equal(parts.bond, Number(BOND_MIN_SATS));
});

function node(sats) {
  const home = mkdtempSync(join(tmpdir(), 'reserve3936-'));
  const state = nodeState(home);
  writeFileSync(join(home, 'seed.hex'), '11'.repeat(32));
  const db = new DatabaseSync(join(home, 'node.db'));
  db.exec('CREATE TABLE identity (one INTEGER PRIMARY KEY, secret BLOB)'); db.prepare('INSERT INTO identity VALUES (0, ?)').run(new Uint8Array(32).fill(6)); db.close();
  // a bonded node whose advertisement names one old game and old protocols: the games check has an update to send
  state.save({ roles: ['verify', 'settlement'], chain: { kind: 'core' }, owner: { pubkey: 'ab'.repeat(32) }, reach: { mode: 'permanent', url: 'https://node.example.com' },
    apps: ['demo'], bond: { txid: '77'.repeat(32), vout: 0, sats: '50000', maturity: 157057 }, hostedGames: ['99'.repeat(32)], advertProtocols: [1] });
  // a release with one app (a worktree's own release fetches none): the regtest market's registration
  const release = join(home, 'release');
  mkdirSync(join(release, 'packages', 'demo'), { recursive: true });
  writeFileSync(join(release, 'packages', 'demo', 'app.json'), JSON.stringify({ id: 'demo', title: 'Demo', registrations: ['game.js'] }));
  writeFileSync(join(release, 'packages', 'demo', 'game.js'), `export { GAME } from '${pathToFileURL(join(repo, 'packages', 'arena-node', 'test', 'plugins', 'market', 'game.js')).href}';\n`);
  const sent = [];
  const box = { sats };
  const chainKit = { coinsOf: async () => ({ tip: 157000, coins: box.sats ? [{ txid: '5a'.repeat(32), vout: 1, sats: box.sats }] : [] }),
    broadcast: async (_c, hex) => { sent.push(hex); return toHex(Uint8Array.from(parseTransaction(fromHex(hex)).txid).reverse()); } };
  return { home, state, sent, chainKit, box, release };
}

test('the games update on an empty wallet: kept in the state with the address and the amount; sent and cleared once coins arrive', async () => {
  const n = node(0);
  const r = await refreshHostedGames({ home: n.home, release: n.release, state: n.state, chainKit: n.chainKit, post: true, nowMs: 1000 });
  assert.equal(r.ok, false); assert.ok(isUnpaid(r.why), r.why);
  assert.equal(n.sent.length, 0);
  const u = n.state.read().advertUnpaid;
  assert.ok(u, 'the unpaid update is in the state');
  assert.equal(u.kind, 'games'); assert.equal(u.deposit, walletOf(fromHex('11'.repeat(32))).address); assert.equal(u.haveSats, '0');
  assert.ok(Number(u.needSats) > 330 && Number(u.sendSats) === Number(u.needSats), JSON.stringify(u));
  assert.equal(u.suggestSats, String(ADVERT_RESERVE_SATS), 'asks for the whole reserve, not one update');
  assert.equal(u.sinceMs, 1000);
  // too little: still unpaid, since kept
  n.box.sats = 400;
  await refreshHostedGames({ home: n.home, release: n.release, state: n.state, chainKit: n.chainKit, post: true, nowMs: 2000 });
  assert.equal(n.state.read().advertUnpaid.sinceMs, 1000); assert.equal(n.state.read().advertUnpaid.haveSats, '400');
  // funded: sent, cleared
  n.box.sats = 20000;
  const ok = await refreshHostedGames({ home: n.home, release: n.release, state: n.state, chainKit: n.chainKit, post: true, nowMs: 3000 });
  assert.equal(ok.ok, true, ok.why); assert.ok(ok.update.txid);
  assert.equal(n.sent.length, 2);
  assert.equal(n.state.read().advertUnpaid, null, 'cleared once paid');
  assert.deepEqual(SUPPORTED_PROTOCOL_VERSIONS.length > 0, true);
});

test('auto update: an unpaid games update is tried again every 5 minutes, not at the next 30-min check', async () => {
  const sleeps = [], logs = [];
  let calls = 0;
  const unpaid = { ok: false, why: 'the wallet holds no coins for the advertisement update' };
  await runAutoUpdate({ home: '/x', latest: null, everyMs: 30 * 60_000, firstMs: 0, rounds: 1, log: (l) => logs.push(l), sleep: async (ms) => { sleeps.push(ms); },
    interactive: async () => null, resume: async () => null, once: async () => ({ ok: true, upToDate: true, version: 'v' }),
    games: async () => (++calls < 3 ? unpaid : { ok: true, update: { txid: 'ab'.repeat(32) } }) });
  assert.equal(calls, 3, 'asked again until it was sent');
  assert.deepEqual(sleeps, [0, 5 * 60_000, 5 * 60_000, 20 * 60_000], 'two 5-min retries, then the rest of the 30 min');
  assert.ok(logs.some((l) => /games update was sent once the wallet was funded/.test(l)), logs.join('\n'));
});
