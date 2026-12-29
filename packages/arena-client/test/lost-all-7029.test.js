// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7029 (test network 12-23, round 71275971): the loser of an Up or Down window read nothing in the lobby, and his wallet panel said the stake was back to his key. A
// stake the settlement took reads gone by forfeit, and so does one this key took back before; and a payout of 0 is no loss by itself: it is said as lost only when the round's own
// settlement seats say the settlement took the entry's stake (GET /tx).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const HTML = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const from = HTML.indexOf('const askedLost = '), end = HTML.indexOf('\n    })();', HTML.indexOf('window.ARENA_ROUND_RESULT = '));
const ROUND = '71275971' + '0'.repeat(56), ENTRY = '1f'.repeat(32), OTHER = '2e'.repeat(32);
// 14 listed nodes, the first 7 of them the round's own seats
const NODES = Array.from({ length: 14 }, (_, i) => `https://n${i}.example`), KEYS = NODES.map((_, i) => `k${i}`), SEATS = KEYS.slice(0, 7);
const REC = { own: true, order: 0, roundIdHex: ROUND };
const LOCKS = { entryMsat: 100000n, lockMsat: 99000n, feeMsat: 1000n, donationMsat: 0n };
const LOOK = { final: true, settled: true, payout: { state: 'none' }, stake: { state: 'gone', how: 'forfeit', msat: 99000n }, payoutMsat: 0n, stakeMsat: 0n, refundMsat: 0n };
const tx = (i, state = 'lost') => (i < 7 ? { id: ENTRY, seat: KEYS[i], known: true, processed: { settlement: SEATS }, result: { state } } : null);

/** The page's own functions, the pending note of the order, and nodes that answer GET /tx as told (null: none such there). */
function page({ answers = (i) => tx(i), note = {} } = {}) {
  assert.ok(from > 0 && end > from, 'the page has no word for a player who lost everything');
  const kept = new Map([['arena.pending.' + ROUND + '.' + ENTRY, JSON.stringify({ roundIdHex: ROUND, entryIdHex: ENTRY, nodes: NODES, order: 0, ...note })]]), asked = [], lines = [], box = { now: 1_000_000 };
  const store = { get length() { return kept.size; }, key: (i) => [...kept.keys()][i], getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => { kept.set(k, String(v)); } };
  const el = { set textContent(v) {}, appendChild(row) { if (!lines.includes(row.textContent)) lines.push(row.textContent); } };
  const window = { ARENA_ENTRY_TAKEN: () => LOCKS, ARENA_ORDER_OF: () => null, ARENA_BROWSER_STORE: () => store, ARENACLIENT: { toHex: (x) => x } };
  const document = { getElementById: () => el, createElement: () => ({ setAttribute() {}, appendChild() {} }) };
  const fetch = async (url) => { asked.push(url); const x = answers(NODES.findIndex((n) => url.startsWith(n + '/'))); return { ok: !!x, json: async () => x }; };
  new Function('window', 'document', 'fetch', 'setTimeout', 'clearTimeout', 'console', 'Date', `const sats = (msat) => (BigInt(msat || 0) / 1000n).toLocaleString('en-US') + ' sat';
    const big = (v) => { try { return BigInt(v || 0); } catch { return 0n; } }; const donationWords = () => 'donation'; const said = new Set(); ${HTML.slice(from, end)}`)(
    window, document, fetch, () => 1, () => {}, { log() {}, error(e) { throw new Error(e); } }, { now: () => box.now });
  const run = async (look = LOOK, rec = REC) => {
    const lostAll = await window.ARENA_LOST_ALL(rec, look);
    if (lostAll !== null) window.ARENA_ROUND_RESULT(rec, lostAll ? { ...look, lostAll } : look, 0n);
    return { lostAll, line: (lines.pop() || '').replace(/^Round [0-9a-f]{8}: /, '') };
  };
  return { run, asked, box, row: (entry) => window.ARENA_LOST_ENTRY({ kind: 'stake', round: ROUND, player: 'p', entry }), kept };
}
const SAID = 'You lost. Your 100 sat went to the winners.';

test('#7029 the loser reads that he lost: 14 nodes listed, the 7 seats of the round say so; the history says it on that entry\'s row only', async () => {
  const p = page();
  assert.deepEqual(await p.run(), { lostAll: SAID, line: SAID });
  assert.equal(p.asked.length, 14); assert.ok(p.asked[0].endsWith('/tx?id=' + ENTRY));
  assert.equal(p.row(ENTRY), SAID);
  assert.equal(p.row(OTHER), '', 'another order of the same round');
  p.kept.set('arena.lock.saved.' + ROUND + '.p', JSON.stringify({ committedTo: ENTRY }));
  assert.equal(p.row(null), SAID, 'a row written before its entry was known');
});

for (const [what, answers] of [
  ['a run below the least score kept its stake, taken back on another device', (i) => tx(i, 'refunded')],
  ['the round was voided', (i) => tx(i, 'refunded')],
  ['the seats say the key was paid (a won order of the same round)', (i) => tx(i, 'won')],
  ['the order never filled', (i) => tx(i, 'unfilled')],
  ['one seat of seven says refunded', (i) => tx(i, i === 3 ? 'refunded' : 'lost')],
]) test('#7029 nothing is said as lost when ' + what, async () => {
  const p = page({ answers });
  assert.deepEqual(await p.run(), { lostAll: '', line: '' });
  assert.equal(p.row(ENTRY), '');
});

test('#7029 slow seats at the first ask: the record stays open, they are asked again after 30 s and not before', async () => {
  let slow = true;
  const p = page({ answers: (i) => (slow ? (i < 3 ? tx(i) : null) : tx(i)) });
  assert.deepEqual(await p.run(), { lostAll: null, line: '' });
  p.box.now += 29000; assert.equal((await p.run()).lostAll, null); assert.equal(p.asked.length, 14, 'no second ask within 30 s');
  slow = false; p.box.now += 2000; assert.equal((await p.run()).line, SAID); assert.equal(p.asked.length, 28);
});

test('#7029 an entry the seats never decide: ten asks, then the record is closed with its old words', async () => {
  const p = page({ answers: (i) => tx(i, 'pending') });
  for (let k = 1; k <= 9; k += 1) { assert.equal((await p.run()).lostAll, null, 'ask ' + k); p.box.now += 30000; }
  assert.equal((await p.run()).lostAll, '');
  p.box.now += 30000; assert.equal((await p.run()).lostAll, ''); assert.equal(p.asked.length, 140, 'no eleventh ask');
});

test('#7029 one node\'s own list of seats does not make a majority', async () => {
  const p = page({ answers: (i) => (i === 0 ? { ...tx(0), processed: { settlement: ['k0'] } } : i < 3 ? tx(i) : null) });
  assert.equal((await p.run()).lostAll, null);
});

test('#7029 a stake this key took back after its expiry, a winner and a round with no settlement are not asked about', async () => {
  for (const look of [{ ...LOOK, stake: { state: 'gone', how: 'refund' } }, { ...LOOK, stake: { state: 'collected' } }, { ...LOOK, payout: { state: 'gone' } }, { ...LOOK, settled: false }, { ...LOOK, final: false }]) {
    const p = page(); const r = await p.run(look);
    assert.deepEqual([r.lostAll, p.asked.length], ['', 0]);
  }
});

test('#7029 the note of another order or another phrase does not speak for this record', async () => {
  for (const [note, rec] of [[{ order: 1 }, REC], [{ seed: 'bb' }, { ...REC, seed: 'aa' }]]) {
    const p = page({ note }); assert.equal((await p.run(LOOK, rec)).lostAll, ''); assert.equal(p.asked.length, 0);
  }
});

test('#7029 the page keeps a record open while the answer is not known, and its history row asks by entry', () => {
  assert.match(HTML, /if \(lostAll === null\) return true;/);
  assert.equal((HTML.match(/lostAll !== null && ARENACLIENT\.markCollectDone/g) || []).length, 2);
  assert.match(HTML, /r\.kind === 'stake' && window\.ARENA_LOST_ENTRY && window\.ARENA_LOST_ENTRY\(r\)/);
});
