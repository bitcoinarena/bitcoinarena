// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6086: an order said to be not placed, whose entry is still under way to its seats when the page calls the cancel finished. The page's own order acts, its own
// handler of a lock client that fails late, and the real submitPick with its own 20 s, on the real clock, over seven stand-in seats. The only stand-in of the page is the join
// up to its entry. A seat takes a cancel only for an entry it holds (404 else). An order trades from five seats that hold it with both locks and know of no cancel, and every book shows it
// one batch later; a cancel any seat holds is in that batch too. All of that is read off the seats' code, not run here.
import './held-games-3967.js';
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { generateKeyPairSync } from 'node:crypto';
import { orderCancelId, orderPlacedSeats, submitPick } from '../src/market.js';
import { ownEntrySeated } from '../src/page-lock.js';
import { entryFor } from '../src/join.js';
import { pageCurve } from '../src/page-curve.js';
import { entryId } from '../../arena-protocol/src/contracts.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { BATCH_MS } from '../../arena-protocol/src/order-book.js';
import { MARKET } from '../../arena-node/test/plugins/market/index.js';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8'), b32 = (n) => new Uint8Array(32).fill(n), ID = b32(0x77), R = toHex(ID);
const SEATS = [1, 2, 3, 4, 5, 6, 7].map((i) => `https://s${i}.example`), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PK8 = generateKeyPairSync('ed25519').privateKey.export({ format: 'der', type: 'pkcs8' }).toString('hex');
const round = { gameId: MARKET.registration.gameId, simCoreHash: b32(0), configHash: b32(0), networkId: NETWORK_ID_REGTEST, stakeMsat: 0n, id: ID, custody: 'FEDERATION', federationId: b32(9) };
const orderOf = (n) => ({ ...entryFor(round, { seed: b32(n), curve: pageCurve, random: () => b32(5), pick: 1, limitPrice: 60000, orderExpiryMs: 1999999999000n }), roundId: ID, sessionPubkey: b32(6) });
const pk = new Uint8Array(33).fill(2), fields = (kind, bytes) => ({ paymentImage: { kind, bytes }, amountMsat: 900000n, claimPk: pk, refundPk: pk, expiration: 300 });

let over = false;   // the cases are through: the page's own loop, which runs as long as its tab, starts nothing more
// `arrives(seat)`: ms from the post to its arrival; `gone(seat)`: once the lock client failed that seat answers nothing more: 'hangs' or 'refuses'
function world({ arrives, gone = () => null }) {
  const seats = SEATS.map(() => ({ entries: new Set(), stake: new Set(), fee: new Set(), cancelled: new Set() })), at = (u) => SEATS.indexOf(new URL(u).origin), log = [], t0 = Date.now(), ms = () => Date.now() - t0;
  const say = (status, why = '') => ({ status, ok: status < 300, text: async () => why, arrayBuffer: async () => new TextEncoder().encode(why).buffer, headers: { get: () => null } });
  const wait = (time, signal) => new Promise((ok, no) => { const t = setTimeout(ok, time); if (signal) signal.addEventListener('abort', () => { clearTimeout(t); no(signal.reason); }, { once: true }); });
  const live = (e) => (settled(e) ? 0 : seats.filter((s) => s.entries.has(e) && s.stake.has(e) && s.fee.has(e) && !s.cancelled.has(e)).length);
  let first = null, down = () => null; const since = new Map(), batched = (e) => since.has(e) && Date.now() - since.get(e) > Number(BATCH_MS), settled = (e) => batched(e) && seats.some((s) => s.cancelled.has(e)), books = () => [...since.keys()].filter(batched).map((entry) => ({ entry, shares: [0, 0], cancelled: settled(entry) }));
  const traded = () => { for (const e of w.ids || []) if (!since.has(e) && live(e) >= 5) since.set(e, Date.now()); };
  const post = async (u, o) => { const i = at(u), x = new URL(u), s = seats[i];
    if (x.pathname === '/entry') { const e = toHex(entryId((await import('../../arena-protocol/src/contracts.js')).decodeEntryContract(o.body))); await wait(e === first ? arrives(i) : 50, o.signal); s.entries.add(e); if (e === first) log.push([ms(), 'arrived', i + 1]); return say(201); }
    const e = x.searchParams.get('entry'); await wait(30, o.signal); if (!s.entries.has(e)) return say(404, 'no such entry');
    if (x.pathname === '/lock') { s.stake.add(e); traded(); return say(201); } if (x.pathname === '/fee-lock') { s.fee.add(e); traded(); return say(201); } return say(200); };
  const pageFetch = async (u, o = {}) => { const i = at(u), x = new URL(u), s = seats[i]; if (down(i) === 'refuses') throw new TypeError('Failed to fetch'); if (down(i)) await wait(60000, o.signal);
    if (x.pathname === '/book') return { ok: true, status: 200, json: async () => ({ positions: books() }) };
    const e = x.searchParams.get('entry'); if (!s.entries.has(e)) return say(404, 'this node holds no such entry'); s.cancelled.add(e); log.push([ms(), 'cancel taken', i + 1]); return say(202); };
  const a = PAGE.indexOf('    // THE 90 S RUN FROM THE JOIN'), b = PAGE.indexOf('    function openMoney(', a), store = new Map(), w = { lines: [], picks: [], n: 0 }; assert.ok(a > 0 && b > a);
  Object.assign(w, { window: w, console: { log: (t) => w.lines.push(String(t)), warn() {}, error() {} }, sessionStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) }, Date, Promise, setTimeout: (f, ms) => { if (over) return 0; const t = setTimeout(f, ms); if (ms > 60000) t.unref(); return t; }, clearTimeout, setInterval, clearInterval, Object, JSON, String, Number, Array, Math, Set, Map, Uint8Array, URL, AbortSignal, AbortController, DOMException, crypto: globalThis.crypto,
    ARENA_BROWSER_STORE: () => null, ARENACLIENT: { confirmOrderMost: () => 51, fromHex, toHex, orderCancelId, orderPlacedSeats, handoffRecordOf: () => ({ hosters: SEATS.map((origin) => ({ origin })) }), ownEntrySeated }, readPicks: () => w.picks, rememberPick: (p) => { w.picks = w.picks.filter((x) => x.entryIdHex !== p.entryIdHex).concat(p); },
    confirmLobbyFor: async () => {}, openMoney: async () => ({ ok: true }), ARENA_LOBBY_ROWS: [{ id: R, joinable: true, entryCloseMs: Date.now() + 600000 }], fetch: pageFetch });
  // the page's own handler of a lock client that fails once the entry is out
  const h = PAGE.indexOf("console.error('[arena] the stake lock was not accepted: ' + e.message);"), hEnd = PAGE.indexOf('                });', h); assert.ok(h > 0 && hEnd > h);
  const failedLate = (press, e) => new Function('window', 'thisJoin', 'pressed', 'refuse', 'e', 'console', PAGE.slice(h, hEnd))(w, press.join, press, (why) => { press.refused = why; }, e, { error() {} });
  // the join from its entry on, as the page's: the entry named for the confirmation, then submitPick
  w.ARENA_LOBBY_ACT = { join(id, { press }) { const at = press.orderIndex = Number(press.chosen.orderIndex), n = ++w.n, entry = orderOf(10 + n), e = toHex(entryId(entry)), j = w.ARENA_JOIN = press.join = { state: 'joining', round: id, locking: true }; if (n === 1) first = e; w.ids = (w.ids || []).concat(e);
    const m = press.made; Object.assign(m, { entries: m.entries.concat(e), nodes: SEATS.slice(), key: PK8, index: at, expiryMs: Date.now() + 300000, need: 3 }); w.ARENA_ORDER_ACTS.late(m);
    const accepted = n === 1 ? w.lockClient() : Promise.resolve({}); accepted.catch((x) => failedLate(press, x));
    submitPick({ entry, stakeLock: { fields: fields('point', pk), feeLock: { fields: fields('hash', b32(8)) }, accepted, handForMs: 30000 }, nodes: SEATS, fetcher: post, placedSeats: 3, onHolding: (k) => { m.holding = k; } })
      .then((sent) => { if (sent.ok) { press.picked = { entryIdHex: e, state: 'placed' }; if (j.state === 'joining') j.state = 'picked'; } });
    return true; } };
  vm.createContext(w); vm.runInContext(PAGE.slice(a, b), w);
  w.order = async () => JSON.parse(JSON.stringify(await w.ARENA_CONFIRM_ACTS.order({ kind: 'order', round: R, side: 0, price: 50000, size: 100, expiry: Date.now() + 300000 }, { round: R, game: 'g', hosters: SEATS.map((origin) => ({ origin })) })));
  w.lockClient = () => sleep(5000).then(() => { down = gone; throw new Error('Transport error: connection closed'); });
  return Object.assign(w, { live, log, ms, seats });
}
// the first order; "not placed"; the next one as soon as the page takes it; then 40 s from the start are over
async function two(o) {
  const w = world(o), one = await w.order(), saidAt = w.ms(); let next, nextAt = null;
  while (w.ms() < 40000) { if (!next || !next.ok) { next = await w.order(); if (next.ok) nextAt = w.ms(); } await sleep(250); }
  const [e1, e2] = w.ids, late = w.log.filter((x) => x[1] === 'arrived').map((x) => x[0]), r = { one: one.ok, saidAt, nextAt, arrived: late, firstLive: w.live(e1), firstCancels: w.seats.filter((s) => s.cancelled.has(e1)).length, nextLive: e2 ? w.live(e2) : 0 };
  console.log(`  ${o.name}: ${JSON.stringify(r)}`); return r;
}
const others = (ms) => (i) => (i === 0 ? 500 : ms);   // the first seat has it at once and verifies its lock, so the page goes on handing the locks
describe('an entry that arrives after its order was said to be not placed', { concurrency: 16 }, () => {
  after(() => { over = true; });
  for (const how of ['refuses', 'hangs']) for (const ms of [8000, 12000, 16000, 18000, 18800, 19500]) test(`#6086 six posts take ${ms / 1000} s, the seat that had it ${how}: never two live orders`, async () => {
    const r = await two({ name: `${how} ${ms}`, arrives: others(ms), gone: (i) => (i === 0 ? how : null) }); assert.equal(r.one, false); assert.ok(!(r.firstLive >= 5 && r.nextLive >= 5), `two live orders: the first at ${r.firstLive} seats, the next at ${r.nextLive}`);
  });
  test('#6086 six posts take 19.5 s, and the seat that had it takes the cancel: one seat knows of it, and every batch asks every seat for its cancels', async () => {
    const r = await two({ name: 'taken 19500', arrives: others(19500) }); assert.equal(r.one, false); assert.ok(r.firstCancels >= 1); assert.ok(r.firstLive < 5);
  });
  test('#6086 no seat verified the lock before the lock client failed: the late entry gets no locks and never trades', async () => {
    const r = await two({ name: 'no lock 17600', arrives: () => 17600 }); assert.equal(r.one, false); assert.ok(r.firstLive < 5);
  });
  test('#6086 control: a post that takes longer than its own limit does not arrive', async () => {
    const r = await two({ name: 'refuses 21000', arrives: others(21000), gone: (i) => (i === 0 ? 'refuses' : null) }); assert.equal(r.arrived.length, 1);
  });
});
