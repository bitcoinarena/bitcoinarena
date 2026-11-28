// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3965 (the owner 2026-11-28, found with #3935/#3936): in 2026.1.9.30 the games advertisement refresh ran only inside the auto-update
// service's loop - a node with auto_update=0 or a stopped updater never refreshed it and stayed out of most rounds although funded. The seat runs
// it itself now (advert-refresh.js): soon after start, every 30 min, every 5 min while unpaid, at a release change and on "Refresh now"; each
// pass reads the wallet against the fee reserve (warned before an update fails) and whether the updater runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { advertRefresher, ADVERT_REFRESH_MS, ADVERT_UNPAID_RETRY_MS } from '../src/advert-refresh.js';
import { advertFunds } from '../src/change-roles.js';
import { runAutoUpdate } from '../src/auto-update.js';
import { advertLines } from '../src/bitcoinarena.js';
import { ADVERT_RESERVE_SATS } from '../src/bond.js';
import { nodeState } from '../src/state.js';
import { walletOf } from '../src/wallet.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const repo = join(import.meta.dirname, '..', '..', '..');

function clock() {
  let t = 1_000_000; const timers = [];
  return { now: () => t, timers,
    setTimer: (fn, ms) => { const x = { fn, at: t + ms, ms }; timers.push(x); return x; },
    clearTimer: (x) => { const i = timers.indexOf(x); if (i >= 0) timers.splice(i, 1); },
    async fire() { const x = timers.shift(); t = x.at; x.fn(); await new Promise((ok) => setImmediate(ok)); await new Promise((ok) => setImmediate(ok)); return x.ms; } };
}
const homeWith = (s = {}) => { const h = mkdtempSync(join(tmpdir(), 'advert3965-')); writeFileSync(join(h, 'state.json'), JSON.stringify({ release: { path: '/r/1' }, ...s })); return h; };

test('the refresh runs without the auto-update service: soon after start, then every 30 min; kept in state.json', async () => {
  const home = homeWith(), c = clock(), saved = [];
  let calls = 0;
  const r = advertRefresher({ home, now: c.now, setTimer: c.setTimer, clearTimer: c.clearTimer, firstMs: 120_000, watchMs: 3_600_000,
    refresh: async () => { calls++; return { ok: true, unchanged: true }; }, funds: async () => ({ ok: true, level: 'ok' }),
    updater: async () => ({ on: false, installed: null, running: null }), save: async (v) => saved.push(v) }).start();
  assert.equal(c.timers.length, 1); assert.equal(c.timers[0].ms, 120_000, 'the first pass two minutes after start');
  assert.equal(await c.fire(), 120_000); assert.equal(calls, 1);
  assert.equal(c.timers[0].ms, ADVERT_REFRESH_MS, 'then every 30 min');
  await c.fire(); assert.equal(calls, 2);
  assert.equal(saved.length, 2); assert.equal(saved[1].ok, true); assert.equal(saved[1].nextMs, c.now() + ADVERT_REFRESH_MS);
  r.stop(); assert.equal(c.timers.length, 0);
});

test('unpaid: tried again every 5 min; sent once funded; the auto-update loop no longer refreshes by default', async () => {
  const home = homeWith(), c = clock(), lines = [];
  let calls = 0;
  const r = advertRefresher({ home, now: c.now, setTimer: c.setTimer, clearTimer: c.clearTimer, firstMs: 0, watchMs: 3_600_000, log: (l) => lines.push(l),
    refresh: async () => (++calls < 3 ? { ok: false, why: 'the wallet holds no coins for the advertisement update' } : { ok: true, update: { txid: 'ab'.repeat(32) }, plan: { before: 37, after: 43 } }),
    funds: async () => ({ ok: true, level: 'short' }), updater: async () => ({ on: true, installed: true, running: false }), save: async () => {} }).start();
  await c.fire(); assert.equal(c.timers[0].ms, ADVERT_UNPAID_RETRY_MS);
  await c.fire(); assert.equal(c.timers[0].ms, ADVERT_UNPAID_RETRY_MS);
  await c.fire(); assert.equal(c.timers[0].ms, ADVERT_REFRESH_MS, 'sent: back to 30 min');
  assert.equal(calls, 3);
  assert.equal(r.view().lastSent.txid, 'ab'.repeat(32));
  assert.equal(r.view().updater.running, false);
  assert.equal(lines.filter((l) => /games were not updated/.test(l)).length, 1, 'said once');
  assert.ok(lines.some((l) => /games update was sent \(37 -> 43 games/.test(l)), lines.join('\n'));
  r.stop();
  // the auto-update service with nothing given asks for no games refresh any more (the seat does it)
  const sleeps = [];
  await runAutoUpdate({ home: '/nonexistent-3965', latest: null, everyMs: 1, firstMs: 0, rounds: 1, log: () => {}, sleep: async (ms) => { sleeps.push(ms); },
    interactive: async () => null, resume: async () => null, once: async () => ({ ok: true, upToDate: true, version: 'v' }) });
  assert.deepEqual(sleeps, [0, 1]);
});

test('"Refresh now" and a release change run a pass at once; one pass at a time', async () => {
  const home = homeWith(), c = clock();
  let calls = 0, open = null;
  const r = advertRefresher({ home, now: c.now, setTimer: c.setTimer, clearTimer: c.clearTimer, firstMs: 120_000, watchMs: 20,
    refresh: async () => { calls++; await new Promise((ok) => { open = ok; }); return { ok: true, unchanged: true }; },
    funds: async () => null, updater: async () => null, save: async () => {} }).start();
  const a = r.now('owner'), b = r.now('owner');
  assert.equal(a, b, 'the same pass');
  open(); const v = await a;
  assert.equal(calls, 1); assert.equal(v.last.by, 'owner'); assert.equal(v.last.ok, true);
  writeFileSync(join(home, 'state.json'), JSON.stringify({ release: { path: '/r/2' } }));
  await new Promise((ok) => setTimeout(ok, 80));
  assert.equal(calls, 2, 'the release change refreshed'); open(); await new Promise((ok) => setTimeout(ok, 10));
  assert.equal(r.view().last.by, 'release change');
  r.stop();
});

function node(sats) {
  const home = mkdtempSync(join(tmpdir(), 'funds3965-'));
  const state = nodeState(home);
  writeFileSync(join(home, 'seed.hex'), '11'.repeat(32));
  const db = new DatabaseSync(join(home, 'node.db'));
  db.exec('CREATE TABLE identity (one INTEGER PRIMARY KEY, secret BLOB)'); db.prepare('INSERT INTO identity VALUES (0, ?)').run(new Uint8Array(32).fill(6)); db.close();
  state.save({ roles: ['verify', 'settlement'], chain: { kind: 'core' }, owner: { pubkey: 'ab'.repeat(32) }, reach: { mode: 'permanent', url: 'https://node.example.com' },
    apps: ['demo'], bond: { txid: '77'.repeat(32), vout: 0, sats: '50000', maturity: 157057 }, hostedGames: ['99'.repeat(32)], advertProtocols: [1] });
  const release = join(home, 'release');
  mkdirSync(join(release, 'packages', 'demo'), { recursive: true });
  writeFileSync(join(release, 'packages', 'demo', 'app.json'), JSON.stringify({ id: 'demo', title: 'Demo', registrations: ['game.js'] }));
  writeFileSync(join(release, 'packages', 'demo', 'game.js'), `export { GAME } from '${pathToFileURL(join(repo, 'packages', 'arena-node', 'test', 'plugins', 'market', 'game.js')).href}';\n`);
  const chainKit = { coinsOf: async () => ({ tip: 157000, coins: sats ? [{ txid: '5a'.repeat(32), vout: 1, sats }] : [] }),
    broadcast: async (_c, hex) => toHex(Uint8Array.from(parseTransaction(fromHex(hex)).txid).reverse()) };
  return { home, state, chainKit, release };
}

test('the wallet against the fee reserve, before an update fails: short below one update, low below the reserve, ok above', async () => {
  const deposit = walletOf(fromHex('11'.repeat(32))).address;
  const of = async (sats) => { const n = node(sats); return advertFunds({ home: n.home, release: n.release, state: n.state, chainKit: n.chainKit }); };
  const empty = await of(0);
  assert.equal(empty.ok, true, empty.why); assert.equal(empty.level, 'short'); assert.equal(empty.haveSats, '0'); assert.equal(empty.deposit, deposit);
  assert.ok(Number(empty.oneSats) > 330 && Number(empty.oneSats) < 3000, empty.oneSats);
  assert.equal(empty.reserveSats, String(ADVERT_RESERVE_SATS)); assert.equal(empty.sendSats, String(ADVERT_RESERVE_SATS));
  const low = await of(5000);
  assert.equal(low.level, 'low'); assert.equal(low.sendSats, String(ADVERT_RESERVE_SATS - 5000n));
  const ok = await of(20000);
  assert.equal(ok.level, 'ok'); assert.equal(ok.sendSats, '0');
  console.log(`# MEASURED one update ${empty.oneSats} sat, reserve ${empty.reserveSats} sat`);
});

test('bitcoinarena status names the last refresh, the wallet below the reserve and a stopped updater', () => {
  const now = 10_000_000;
  const l = advertLines({ atMs: now - 5 * 60000, ok: false, why: 'the wallet holds no coins for the advertisement update', nextMs: now + 60000,
    funds: { ok: true, level: 'low', haveSats: '5000', reserveSats: '15000', sendSats: '10000', deposit: 'tb1qx' }, updater: { on: true, running: false } }, now).join('\n');
  assert.match(l, /✗ advertisement refreshed 5 min ago: not updated: the wallet holds no coins/);
  assert.match(l, /next in 1 min/);
  assert.match(l, /! node wallet 5,000 sat, below the fee reserve of 15,000 sat: send 10,000 sat to tb1qx/);
  assert.match(l, /auto-update service is not running/);
  assert.deepEqual(advertLines(null), []);
});

test('the seat starts the refresher on an installer node, stops it at close, and answers POST /owner/advert-refresh', () => {
  const src = readFileSync(join(repo, 'packages', 'arena-node', 'src', 'server.js'), 'utf8');
  assert.match(src, /process\.env\.ARENA_HOME && process\.env\.ARENA_ADVERT_REFRESH !== '0'/);
  assert.match(src, /advertRefresher\(\{ home: process\.env\.ARENA_HOME/);
  assert.match(src, /if \(advertRefresh\) advertRefresh\.stop\(\);/);
  assert.match(src, /url\.pathname === '\/owner\/advert-refresh'[\s\S]{0,120}owner\.authorize\(body, 'advert-refresh'\)/);
});

test('GET /owner/standing - where the warnings are - names every helper it calls (standingExplained was used and not imported on 1.9)', () => {
  const src = readFileSync(join(repo, 'packages', 'arena-node', 'src', 'server.js'), 'utf8');
  for (const f of ['standingExplained', 'advertStaleWarning', 'advertFundsWarning', 'updaterWarning', 'unpaidWarning'])
    assert.match(src, new RegExp(`^import \\{[^}]*\\b${f}\\b[^}]*\\} from '\\./(node|game)-standing\\.js';`, 'm'), f);
});
