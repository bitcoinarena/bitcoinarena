// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7814: an entry is in once enough seats hold it with BOTH its locks; a refusal is noted on the stake lock it was said of, as two wallets of one browser share an
// order's number; and what closes by itself after an act within the allowance is its own card, never the next one's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { submitPick } from '../src/market.js';
import { keptLockHand } from '../src/kept-move.js';
import { saveCollect, savedCollects, markCollectRefused } from '../src/page-lock.js';
import { forgetRounds } from '../src/join.js';
import { Client } from '../src/client.js';
import * as H from '../src/handoff.js';
import { framedRefused, framedRoundOf } from '../src/pocket-lobby.js';
import { decodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { rpsTable } from './rps-table-6083.js';

const b32 = (n) => new Uint8Array(32).fill(n), KEY = new Uint8Array(33).fill(2);
const FIELDS = { paymentImage: { kind: 'point', bytes: KEY }, amountMsat: 900000n, claimPk: KEY, refundPk: KEY, expiration: 300 };
const FEE = { ...FIELDS, paymentImage: { kind: 'hash', bytes: b32(8) }, amountMsat: 50000n };
const answer = (status, body = '') => ({ status, ok: status < 300, text: async () => body, arrayBuffer: async () => new ArrayBuffer(0) });
/** Seats of which `fee()` say yes to the fee lock; every one takes the entry and the stake lock. */
const seatsTaking = (fee) => async (url) => (new URL(url).pathname !== '/fee-lock' || fee(new URL(url).origin) ? answer(201) : answer(409, 'this fee lock is not there yet'));
const soon = (ms) => new Promise((go) => setTimeout(go, ms));

// the entry of a real table, as both ways in below send it
const table = async () => { forgetRounds(); const t = await rpsTable({ closeInMs: 1500 }); const r = await t.fetch(`${t.seats[0]}/entry?id=${t.mine}`); return { t, entry: decodeEntryContract(new Uint8Array(await r.arrayBuffer())) }; };

for (const [name, fee, wanted] of [['no seat holds the fee lock', () => false, 0], ['three seats hold both', (at) => /[123]$/.test(at), 1]])
  test(`#7814 a pick that is handed out: ${name}`, async () => {
    const { t, entry } = await table(), told = [], counted = [], nodes = [1, 2, 3, 4, 5, 6, 7].map((i) => `https://s${i}`);
    const sent = submitPick({ entry, nodes, placedSeats: 3, fetcher: seatsTaking(fee), stakeLock: { fields: FIELDS, feeLock: { fields: FEE }, needed: 3, handForMs: 200, onHeld: (n) => counted.push(n), onCommitted: (id) => told.push(toHex(id)) } });
    await soon(700); assert.equal(told.length, wanted, wanted ? 'never noted as in' : 'noted as in with the stake lock alone');
    assert.equal(Math.max(...counted), wanted ? 3 : 0, 'the seats it is told of hold both');
    if (wanted) assert.equal(told[0], toHex(entryId(entry)));
    t.close(); sent.catch(() => {});
  });

for (const [name, fee, wanted] of [['no seat holds the fee lock', () => false, 0], ['every seat holds both', () => true, 1]])
  test(`#7814 a kept lock that is handed on: ${name}`, async () => {
    const { t, entry } = await table(), told = [], seats = seatsTaking(fee), shut = Date.now() + 1200;
    const fetcher = (u, x) => (/\/(fee-)?lock$/.test(new URL(u).pathname) ? seats(u) : t.fetch(u, x));
    const lockOf = () => ({ kept: { state: 'accepted', entry: t.mine, lock: { fields: FIELDS, feeLock: { fields: FEE } } }, committed: (id) => told.push(toHex(id)) });
    const out = await keptLockHand({ handoff: t.handoff, entryHex: t.mine, lockOf, fetcher, now: () => (Date.now() > shut ? t.closeMs + 60000 : Date.now()) });
    assert.equal(told.length, wanted, wanted ? 'never noted as in' : 'noted as in with the stake lock alone'); assert.equal(out.ok, !!wanted);
    if (wanted) assert.equal(told[0], toHex(entryId(entry)));
    t.close();
  });

const storage = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); }, key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; } }; };
test('#7814 two wallets of one browser, both with order 0 in one round: a refusal is noted on the stake lock it names, and on no other', async () => {
  const { t } = await table(), store = storage(), { contract } = await (await import('../src/join.js')).fetchRound(t.handoff.round, t.seats, { fetcher: t.fetch });
  const lock = (n) => ({ outpoint: { txid: b32(n), outIdx: 0n }, fields: FIELDS });
  for (const n of [1, 2]) assert.equal(saveCollect(store, { invite: 'i', roundIdHex: t.handoff.round, seed: b32(n), nodes: t.seats, order: 0, framed: true, round: contract, stakeLock: lock(n) }), true);
  markCollectRefused(store, t.handoff.round, 0, 7, { at: `${toHex(b32(1))}:0` });
  const read = Object.fromEntries([...savedCollects(store)].map((r) => [toHex(r.seed), r.refusedCloseMs]));
  assert.equal(read[toHex(b32(1))], 7); assert.equal(read[toHex(b32(2))], undefined, 'the other wallet\'s stake is called refused');
  t.close();
});

test('#7814 the round\'s seats not known, every address heard: five with the stake lock and two of them without the fee lock are not enough', () => {
  const c = new Client({ base: 'https://s1', core: {}, sign: async () => new Uint8Array(64), verify: () => true }), at = (n) => new Set(Array.from({ length: n }, (_, i) => `https://s${i + 1}`));
  const holds = (stake, fee) => { c.stakeLock = { needed: 5 }; c.lockUnheard = new Set(); c.lockTook = new Map([['lock', at(stake)], ['fee-lock', at(fee)]]); return c.locksHeld(); };
  assert.equal(holds(5, 3), false, 'in with the stake lock alone'); assert.equal(holds(5, 5), true);
});

const PAGE = readFileSync(process.env.PAGE_HTML || new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const cut = (from, to) => { const a = PAGE.indexOf(from), b = PAGE.indexOf(to, a); assert.ok(a > 0 && b > a, from); return PAGE.slice(a, b); };
test('#7814 the page: a refusal of this tab\'s stake is noted on its own lock, and one kept of another wallet is not taken for this tab\'s', async () => {
  const { t } = await table(), store = storage(), round = t.handoff.round, { contract } = await (await import('../src/join.js')).fetchRound(round, t.seats, { fetcher: t.fetch });
  for (const n of [1, 2]) saveCollect(store, { invite: 'i', roundIdHex: round, seed: b32(n), nodes: t.seats, order: 0, framed: true, round: contract, stakeLock: { outpoint: { txid: b32(n), outIdx: 0n }, fields: FIELDS } });
  const kept = () => Object.fromEntries([...savedCollects(store)].map((r) => [toHex(r.seed).slice(0, 2), r])), row = { contractHex: 'aa', order: 0, lockAt: `${toHex(b32(1))}:0` };
  const w = { ARENA_POCKET: { state: {} }, ARENA_POCKET_FRAMED: { [`${round}:0`]: row }, ARENA_POCKET_COLLECT: async () => {} };
  const code = cut('    window.ARENA_STAKE_REFUSED = ', '    try { window.ARENA_POCKET_FRAMED = '), look = cut('    const backKey = (r) =>', '      const line1 = (text) =>') + '    };\n';
  new Function('window', 'ARENACLIENT', 'vault', 'sessionStorage', code + look)(w, { framedRefused, framedRoundOf, markCollectRefused, toHex }, () => store, storage());
  // the other wallet's stake was refused: this tab's own is not asked back for it
  markCollectRefused(store, round, 0, 7, { at: `${toHex(b32(2))}:0` }); await w.ARENA_FRAMED_LOOK(kept()['02'], null); assert.equal(row.returnMs, undefined, 'the other wallet\'s refusal is taken for this tab\'s');
  markCollectRefused(store, round, 0, 0, { at: `${toHex(b32(2))}:0` });
  w.ARENA_STAKE_REFUSED(round, 7, 0); assert.deepEqual([kept()['01'].refusedCloseMs, kept()['02'].refusedCloseMs], [7, undefined]); assert.ok(row.returnMs > 7);
  delete row.returnMs; await w.ARENA_FRAMED_LOOK(kept()['01'], null); assert.ok(row.returnMs > 7, 'its own is, also in a page opened later');
  w.ARENA_STAKE_REFUSED(round, 0, 0); assert.equal(kept()['01'].refusedCloseMs, undefined); assert.equal(row.returnMs, undefined);
  t.close();
});

test('#7814 the game asks for its next order right after one within the allowance: the card of that one stands until the player answers it', async () => {
  const R = 'cd'.repeat(32), G = 'ef'.repeat(32), store = storage(), answers = [], done = [], opener = { postMessage: (a) => answers.push(a) };
  // as much of a document as the cards need
  const el = () => { const e = { children: [], parent: null, id: '', style: {}, dataset: {}, classList: { add() {}, remove() {}, contains: () => e.children.length > 0 }, onclick: null, text: '',
    appendChild(x) { x.parent = e; e.children.push(x); return x; }, get firstChild() { return e.children[0] || null; }, set textContent(v) { e.children.forEach((x) => { x.parent = null; }); e.children = []; e.text = v; }, get textContent() { return e.text; },
    get isConnected() { let x = e; while (x.parent) x = x.parent; return x === root; }, find: (id) => (e.id === id ? e : e.children.map((x) => x.find(id)).find(Boolean) || null), querySelector: (q) => e.find(q.slice(1)) }; return e; };
  const root = el(); root.id = 'arena-hosted'; const listeners = {}, rec = { round: R, game: G, sent: [{ origin: 'https://game' }], expires: Date.now() + 600000, session: null, entry: null };
  const C = { ...H, handoffRecordOf: () => rec, handoffRemember() {} }, window = { addEventListener: (k, f) => { listeners[k] = f; }, ARENA_PLAY_FRAME_AT: { round: R }, ARENA_GAMES_FULL: [{ id: G, title: 'Up or Down', manifest: { resultType: 2, outcomes: ['UP', 'DOWN'] } }], ARENA_CONFIRM_ACTS: { order: async (q) => { done.push(q.id); if (q.id === 'four') root.textContent = ''; return { ok: true, result: { entry: 'ee'.repeat(32) } }; } } };
  const ctx = { C, window, location: { search: '' }, console: { log() {}, warn() {}, error() {} }, document: { createElement: el, getElementById: (id) => root.find(id) }, sheet: () => root, frontendName: () => 'Arena', store: () => store, tab: () => storage(), openingMoves: new Map(), setTimeout, clearTimeout, setInterval, clearInterval, Date, Promise, Object, String, Number, Array, Math, Map, Set, JSON };
  vm.runInNewContext(cut('      const card = (title, lines', '      window.ARENA_HOSTED_CLOSE = close;') + cut('      const confirmPage = (rid, emb = null) => {', '      const start = () => {') + 'window.confirmPage = confirmPage;', ctx);
  window.confirmPage(R, { opener, embedded: true });
  const ask = (id) => listeners.message({ source: opener, origin: 'https://game', data: { type: H.CONFIRM_REQUEST, v: 1, id, round: R, kind: 'order', side: 0, price: 50000, size: 100, expiry: Date.now() + 60000 } }), answered = (id) => answers.find((a) => a.id === id);
  H.confirmAllowanceSet(store, { round: R, sats: 80, expires: rec.expires });   // enough for one of them
  await ask('one'); assert.equal(answered('one').ok, true); assert.deepEqual(done, ['one']);
  await soon(300); await ask('two'); assert.ok(root.find('arena-confirm-yes'), 'the second one is asked');
  await soon(1500); assert.ok(root.find('arena-confirm-yes'), 'its card is gone, and nobody can answer it');
  await root.find('arena-confirm-yes').onclick(); assert.equal(answered('two').ok, true); assert.deepEqual(done, ['one', 'two']);
  // alone, the card of an act within the allowance still goes by itself
  H.confirmAllowanceSet(store, { round: R, sats: 1000, expires: rec.expires }); await ask('three'); assert.ok(root.firstChild); await soon(1700); assert.equal(root.firstChild, null);
  // and one the player closed himself takes no later card with it
  await ask('four'); assert.equal(root.firstChild, null); H.confirmAllowanceSet(store, { round: R, sats: 0, expires: rec.expires });
  await ask('five'); await soon(1700); assert.ok(root.find('arena-confirm-yes'), 'the next card went with a card that was closed before');
});
