// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4475 (after #4474: the duty posting wallet ran dry on 2026-12-06, 299 sat, and no 12-07 posting went out): the health watcher
// reads the posting wallet each pass and warns below ~10 days of postings; above that it logs one plain balance line and raises nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { config, assess, report } from '../tools/health-watcher.mjs';
import { walletConfig, parseWallet, readWallet, daySat, walletLine } from '../tools/health-watcher-wallet.mjs';

const NOW = Date.UTC(2026, 11, 7, 12, 0, 0);
const S = NOW / 1000;
const C = walletConfig({});
const CFG = config({ HW_STATE: '/nonexistent/hw.json' }, []);
const bal = (btc, pending = 0) => JSON.stringify({ mine: { trusted: btc, untrusted_pending: pending, immature: 0 } });
// listtransactions as bitcoin-cli prints it: one row per output, the fee on each row; a replaced tx (confirmations < 0) cost nothing
const TXS = JSON.stringify([
  { category: 'send', amount: 0, fee: -0.00001816, txid: 'a1', confirmations: 156, time: S - 86400 },
  { category: 'send', amount: 0, fee: -0.00001816, txid: 'a1', confirmations: 156, time: S - 86400 },
  { category: 'send', amount: 0, fee: -0.0000036, txid: 'b2', confirmations: -127, time: S - 86400 },
  { category: 'send', amount: -0.0001, fee: -0.00000454, txid: 'c3', confirmations: 3, time: S - 3600 },
  { category: 'receive', amount: 0.006, txid: 'd4', confirmations: 7, time: S - 7200 },
  { category: 'send', amount: 0, fee: -0.5, txid: 'old', confirmations: 2000, time: S - 30 * 86400 },
]);
const facts = (wallet) => ({ nowMs: NOW, load: [1, 1, 1], seats: [], units: {}, lists: [], games: [], duty: [], pending: [], answering: [], minerc: null, wallet });

test('#4475 parse: balance in sat, the spend of the last 7 days (fee once per tx plus what left), replaced and old txs left out', () => {
  const w = parseWallet(bal(0.00580587), TXS, NOW, C);
  assert.deepEqual(w, { sat: 580587, pendingSat: 0, spentSat: 1816 + 454 + 10000, txs: 2 });
  // a day costs the larger of 3 postings x 230 vB x 8 sat/vB and the measured spend a day
  assert.equal(daySat(w, C), 5520);
  assert.equal(daySat({ ...w, spentSat: 70000 }, C), 10000);
});

test('#4475 a full wallet: one plain line in the pass log, no problem', () => {
  const w = parseWallet(bal(0.00580587), TXS, NOW, C);
  const r = assess(facts(w), {}, CFG);
  assert.ok(!r.problems.some((p) => /^wallet/.test(p.key)));
  const line = JSON.parse(report({ facts: facts(w), problems: r.problems, fixes: [], did: [], alerts: [] }, CFG).split('\n')[0]).wallet;
  assert.equal(line, 'blwp-tn4-bonds 580,587 sat = 105.2 days at 5,520 sat/day (12,270 sat spent in 7 d)');
});

test('#4475 below 10 days: a problem, alerted on the second pass in a row; gone once topped up; an unread wallet is said', () => {
  const low = parseWallet(bal(0.0005, 0.001), TXS, NOW, C);
  const r1 = assess(facts(low), {}, CFG);
  const p1 = r1.problems.find((p) => p.key === 'wallet-low');
  assert.equal(p1.title, 'posting wallet blwp-tn4-bonds: 50,000 sat, 9.1 days of postings (< 10)');
  assert.equal(p1.alert, false);
  const r2 = assess(facts(low), r1.state, CFG);
  assert.equal(r2.problems.find((p) => p.key === 'wallet-low').alert, true);
  assert.match(walletLine(low, C), /^blwp-tn4-bonds 50,000 sat \(\+100,000 pending\) = 9\.1 days/);
  const r3 = assess(facts(parseWallet(bal(0.006), TXS, NOW, C)), r2.state, CFG);
  assert.ok(!r3.problems.some((p) => p.key === 'wallet-low'));
  const r4 = assess(facts({ error: 'bitcoin-cli getbalances: could not connect' }), r3.state, CFG);
  assert.equal(r4.problems.find((p) => p.key === 'wallet-unread').title, 'posting wallet blwp-tn4-bonds not read');
  // no wallet read (the io has none, or HW_WALLET_CHECK=0): nothing said
  assert.ok(!assess(facts(null), {}, CFG).problems.some((p) => /^wallet/.test(p.key)));
  assert.equal(walletConfig({ HW_WALLET_CHECK: '0' }).on, false);
});

test('#4475 the read is two read-only bitcoin-cli calls on the named wallet', async () => {
  const calls = [];
  const run = async (cmd, args) => { calls.push([cmd, ...args].join(' ')); return args.includes('getbalances') ? bal(0.001) : '[]'; };
  const w = await readWallet(run, walletConfig({ HW_WALLET_CLI: 'cli -datadir=/d', HW_DUTY_WALLET: 'w1' }), NOW);
  assert.deepEqual(calls, ['cli -datadir=/d -rpcwallet=w1 getbalances', 'cli -datadir=/d -rpcwallet=w1 listtransactions * 500']);
  assert.equal(w.sat, 100000);
});
