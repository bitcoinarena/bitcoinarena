// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4036 (feedback #625, after #3601): an Up/Down order the page called "not placed" while its stake was locked vanished from My orders
// and Past orders after a reload. Measured live 2026-11-29: round 3e359774, entry 44df9dfd - its 49.5 + 0.5 sat locks verified at six seats
// and still held by the federation, the order resting in the seats' book, the market FINAL; the page had dropped the pick (index.html's
// refusal branch filtered it out of arena.market.picks), so no line said the sats were on their way, and no seat was ever asked for its
// return (its forfeit was first made at 22:25Z, when asked by hand). Now the refused order with a stake lock is kept under `notPlaced`,
// and its market line is 'refund in transit' until the stake is credited back, then 'refunded'. A free order is still dropped.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { marketLines } from '../src/market.js';

const HTML = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const from = HTML.indexOf("        if (!sent.entries.some((x) => x.status === 201) || (sent.why && /not accepted/.test(sent.why))) {");
const end = "refuse('the seats refused the pick: ' + sent.why); return;\n        }\n";
const to = HTML.indexOf(end, from) + end.length;
assert.ok(from > 0 && to > from, 'index.html holds the refusal branch of the order submit');
const BRANCH = HTML.slice(from, to);

const RID = '3e359774' + 'f1'.repeat(28), EID = '44df9dfd' + 'ad'.repeat(28);

function refuse({ stakeLock }) {
  const session = new Map([['arena.market.picks', JSON.stringify([{ roundIdHex: RID, entryIdHex: EID, pick: 0, stakeMsat: '50000', entryCloseMs: 1795976100000,
    order: { limitPrice: 60000, orderExpiryMs: '1795975299184', placedMs: 1, index: 0, state: 'submitted' } }])]]);
  const window = { sessionStorage: { getItem: (k) => (session.has(k) ? session.get(k) : null), setItem: (k, v) => session.set(k, String(v)) } };
  const readPicks = () => JSON.parse(session.get('arena.market.picks') || '[]');
  const rememberPick = (p) => { const all = readPicks().filter((x) => x.entryIdHex !== p.entryIdHex); all.push(p); session.set('arena.market.picks', JSON.stringify(all)); };
  const recordOf = (eid, state) => ({ roundIdHex: RID, entryIdHex: eid, pick: 0, stakeMsat: '50000', entryCloseMs: 1795976100000,
    order: { limitPrice: 60000, orderExpiryMs: '1795975299184', placedMs: 2, index: 0, state } });
  const ARENACLIENT = { toHex: (x) => x, entryId: () => EID };
  const sent = { ok: false, why: 'not accepted: 4 of the 5 seats needed hold the stake', entries: [{ status: 0 }, { status: 0 }] };
  const run = new Function('window', 'readPicks', 'rememberPick', 'recordOf', 'ARENACLIENT', 'sent', 'early', 'stakeLock', 'entry', 'performance', 'tookEnd',
    `const refuse = () => {}; (() => {\n${BRANCH}})();`);
  run(window, readPicks, rememberPick, recordOf, ARENACLIENT, sent, EID, stakeLock, {}, { now: () => 0 }, () => {});
  return readPicks();
}

test('#4036 a refused order whose stake is locked stays in the tab\'s picks, marked not placed', () => {
  const kept = refuse({ stakeLock: { outpoint: { txid: '6e874f93', outIdx: 0 } } });
  console.log('#4036 MEASURED picks after the refusal:', JSON.stringify(kept.map((p) => ({ entry: p.entryIdHex.slice(0, 8), state: p.order && p.order.state, notPlaced: p.notPlaced }))));
  assert.equal(kept.length, 1, 'the refused order with a locked stake was dropped: after a reload nothing shows it');
  assert.equal(kept[0].entryIdHex, EID);
  assert.equal(kept[0].order.state, 'not placed');
  assert.match(kept[0].notPlaced, /not accepted/);
});

test('#4036 a refused free order (no stake lock) is still dropped', () => {
  assert.deepEqual(refuse({ stakeLock: null }), []);
});

const market = { name: 'BTC up or down', outcomes: ['Up', 'Down'], threshold: 1, attestors: ['a'], terms: null };
const pick = (more) => ({ roundIdHex: RID, entryIdHex: EID, pick: 0, stakeMsat: '50000', entryCloseMs: 1000, market, notPlaced: 'not accepted: 4 of 5', order: { index: 0, state: 'not placed' }, ...more });

test('#4036 a not-placed order\'s line says its sats are in flight until the stake is back, then refunded', () => {
  const before = marketLines({ picks: [pick({})], nowMs: 500 })[0];
  const waiting = marketLines({ picks: [pick({ stakeBack: false })], nowMs: 2000 })[0];
  const noRecord = marketLines({ picks: [pick({})], outcomes: new Map([[RID, { state: 'OPEN' }]]), nowMs: 2000 })[0];
  const back = marketLines({ picks: [pick({ stakeBack: true })], nowMs: 2000 })[0];
  console.log('#4036 MEASURED lines:', JSON.stringify([before, waiting, noRecord, back].map((l) => l.state)));
  assert.equal(before.state, 'refund in transit', 'before the close a not-placed order showed as an open order');
  assert.match(before.text, /order not placed \(not accepted: 4 of 5\) · its 50 sats are on their way back/);
  assert.equal(waiting.state, 'refund in transit');
  assert.equal(noRecord.state, 'refund in transit');
  assert.equal(back.state, 'refunded');
  assert.equal(back.backMsat, '50000');
});

test('#4036 an order without notPlaced reads as before', () => {
  const p = pick({ notPlaced: undefined });
  assert.equal(marketLines({ picks: [p], nowMs: 500 })[0].state, 'open');
  assert.equal(marketLines({ picks: [p], nowMs: 2000 })[0].state, 'waiting');
});
