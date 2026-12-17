// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5121 (live 2026-12-15 14:02Z on, every new wallet: "the census has 2 sync servers of different operators and hosts for this wallet, 3 are
// needed"): on testnet the set is drawn regardless of operator (#4532: 13 of 14 seats name one operator id), but when one drawn server refused the
// share (seat5: 429 "too many new records from this address" - our own address made more than 20 records there that day) its replacement was drawn
// WITH the operator rule, found no other operator and threw. The replacement is drawn by the same rule as the set.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { replacementDraw, drawSyncServers } from '../src/sync-wallet.js';

const srv = (i) => ({ node: String(i).padStart(64, '0'), operatorId: '2of2', bondSats: 50000n, host: `seat${i}.example`, root: `https://seat${i}.example` });
const free = Array.from({ length: 11 }, (_, i) => srv(i + 1));

test('#5121 a refused share is replaced under the set\'s own rule: any operator on testnet', () => {
  const keep = [free[0], free[1]];
  assert.throws(() => drawSyncServers(free, { count: 1, keep }), /the census has 2 sync servers of different operators and hosts for this wallet, 3 are needed/, 'the old replacement');
  const [r] = replacementDraw(free, { sameOperator: true })({ keep, avoid: [free[2].node] });
  assert.ok(r && ![free[0].node, free[1].node, free[2].node].includes(r.node));
  assert.ok(!['seat1.example', 'seat2.example'].includes(r.host), 'still another host');
  // a set drawn with the operator rule keeps it
  assert.throws(() => replacementDraw(free, { sameOperator: false })({ keep, avoid: [] }), /3 are needed/);
});

test('#5121 createPortableWallet draws its replacements with replacementDraw and the set\'s rule', () => {
  const src = readFileSync(new URL('../src/sync-wallet.js', import.meta.url), 'utf8');
  const fn = src.slice(src.indexOf('export async function createPortableWallet('), src.indexOf('return { set: w.set, rev: w.rev, threshold, count'));
  assert.match(fn, /const draw = replacementDraw\(free, \{ random, get sameOperator\(\) \{ return sameOperator; \} \}\);/);
});
