// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 q91-seat-faucet-4 (explorer Worker, role: ONE seat of fourteen): each minute's read (readWindow -> merge) names the seat keys
// of the seats that hold an order's agreed entry: names = Object.fromEntries(seats ... .map((x) => [x.key, x.seat])), x.key being that seat's
// own body.seat as sent. A seat that copies an order's honest record (entry ids and records are public) and sends seat: {"toString":1,
// "valueOf":1} holds the agreed entry, so its key is used as a property name - and ToPropertyKey of that object throws "Cannot convert object
// to primitive value". merge throws, readWindow throws before its writes: no order of ANY seat is stored that minute (nor /api/played, Umami,
// totals, volume fed), every minute while that seat answers so.
// Safe: one seat's odd seat key is that seat's own name only; the order the honest seats agree on is stored.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../../../src/website/explorer/worker.js';

const JUNK = { toString: 1, valueOf: 1 };
const GIFT = '12'.repeat(32), GTX = '34'.repeat(32);
const ID = 'ab'.repeat(32), ROUND = 'cd'.repeat(32), PLAYER = 'ef'.repeat(32);
function fakeDb() {
  const state = new Map(), txs = [];
  const stmt = (sql) => {
    let args = [];
    const s = {
      bind: (...a) => { args = a; return s; },
      all: async () => ({ results: [] }),
      first: async () => (/SELECT v FROM state WHERE k = \?/.test(sql) ? (state.has(args[0]) ? { v: state.get(args[0]) } : null) : null),
      run: async () => {
        if (/^INSERT INTO state \(k, v\)/.test(sql) && !/-claim/.test(String(args[0]))) state.set(args[0], args[1]);
        if (/^INSERT INTO txs/.test(sql)) txs.push(args[0]);
        return { meta: { changes: 1 } };
      },
    };
    return s;
  };
  return { state, txs, prepare: stmt, batch: async (list) => Promise.all(list.map((x) => x.run())) };
}
const detail = (seat) => ({ known: true, seat, storedAt: new Date(Date.now() - 60000).toISOString(), steps: [],
  entry: { round: ROUND, app: 'rock-paper-scissors', federation: 'fe'.repeat(32), player: PLAYER, stakeMsat: '100000' },
  result: { state: 'pending' } });
function seats(evil) {
  return async (url) => {
    const u = String(url);
    const m = /guardian-(\d)\/txs\?/.exec(u);
    if (m) {
      const n = Number(m[1]);
      const seat = n === 1 && evil === true ? JUNK : String(n).repeat(64).slice(0, 64);
      if (n <= 3) return new Response(JSON.stringify({ txs: [{ id: ID, storedMs: Date.now() - 60000, detail: detail(seat) }] }));
      return new Response(JSON.stringify({ txs: [] }));
    }
    const q = /guardian-(\d)\/payments\?/.exec(u);
    if (q && (evil === 'payments' || evil === 'payments-ok')) {
      const n = Number(q[1]);
      const row = { id: GIFT, txid: GTX, kind: 'donation', federation: 'fe'.repeat(32), donor: PLAYER, totalMsat: '5000', keptMs: n === 1 && evil === 'payments' ? JUNK : Date.now() - 60000 };
      if (n <= 3) return new Response(JSON.stringify({ gifts: [row], items: [] }));
      return new Response(JSON.stringify({ gifts: [], items: [] }));
    }
    return new Response(JSON.stringify({ why: 'no such door here' }), { status: 404 });
  };
}
async function runPoll(evil) {
  const real = globalThis.fetch, log = console.log, logs = [];
  globalThis.fetch = seats(evil); console.log = (x) => logs.push(String(x));
  const env = { DB: fakeDb(), UMAMI_SEND: 'off' };
  try {
    const waits = [];
    await worker.scheduled({ cron: '* * * * *' }, env, { waitUntil: (p) => waits.push(p) });
    await Promise.all(waits);
  } finally { globalThis.fetch = real; console.log = log; }
  return { txs: env.DB.txs, poll: logs.find((l) => l.startsWith('{"poll"')) };
}
// the same for the gifts: a seat copies an honest gift row byte for byte (keptMs aside, #1696) with keptMs {"toString":1,"valueOf":1};
// paymentTx's Number(a.row.keptMs) of the seats that list the agreed row throws, readPayments throws: no gift, zap or item is stored
for (const [name, evil] of [['control', 'payments-control'], ['guardian-1 lists an honest gift with keptMs {"toString":1,"valueOf":1}', 'payments']]) {
  test(`#1489 q91-seat-faucet-4 payments ${name}: the gift three seats list is stored`, async () => {
    const { txs, poll } = await runPoll(evil === 'payments-control' ? 'payments-ok' : evil);
    console.error(`  MEASURED (payments ${name}): rows written ${JSON.stringify(txs.map((x) => x.slice(0, 8)))}; ${poll}`);
    assert.ok(txs.includes(GIFT), 'one seat\'s keptMs stopped the minute\'s read of the gifts: no gift was stored');
  });
}

for (const [name, evil] of [['control', false], ['guardian-1 sends seat {"toString":1,"valueOf":1}', true]]) {
  test(`#1489 q91-seat-faucet-4 ${name}: the order three seats hold is stored`, async () => {
    const { txs, poll } = await runPoll(evil);
    console.error(`  MEASURED (${name}): orders written ${JSON.stringify(txs.map((x) => x.slice(0, 8)))}; ${poll}`);
    assert.ok(txs.includes(ID), 'one seat\'s seat key stopped the minute\'s read: no order was stored');
  });
}
