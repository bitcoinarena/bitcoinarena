// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7924: a wallet the look gave up. Real nameLeftLocks, nameByWallet and freshWallet; the page's own `open` and withRecordPhrase read out of index.html. Stub lock client.
import test from 'node:test'; import assert from 'node:assert/strict'; import { readFileSync } from 'node:fs';
import { nameLeftLocks } from '../src/left-locks.js';
import * as P from '../src/page-lock.js';
const h = (c) => c.repeat(64), un = (x) => Uint8Array.from(Buffer.from(x, 'hex')), wait = (ms) => new Promise((r) => setTimeout(r, ms)), never = () => new Promise(() => {});
const mem = () => { const m = new Map(); return { get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null, getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); } }; };
const A = h('a'), B = h('9'), fed = h('b'), pk = '02' + h('c');
const left = (s, round, seed = A, txid = h('e')) => { const tag = `${round}.${'d'.repeat(16)}`, atMs = Date.now() - 600000, submitTag = `arena.lock.${tag}.${atMs}`, key = `arena.lock.intent.${tag}`;
  s.setItem(key, JSON.stringify({ v: 3, state: 'intent', atMs, submitTag, submitting: true, refundPk: pk, body: '', txid: null }));
  P.walletStoreFor(s, un(fed), P.walletSecretFor(un(seed), un(fed))).put(P.lockLogRow(submitTag), '00');
  const row = { txid, operation: h('f'), claim_pk: pk, outputs: [{ role: 'stake', out_idx: 0, amount_msat: 1000, computed_expiration: 5, claim_pk: pk }] };
  return { key, said: JSON.stringify(row), row, txid: () => JSON.parse(s.getItem(key)).txid }; };
const ok = (l) => ({ lockKeptUnder: async () => l.said, locksByRefundKey: async () => '[]' });
const ask = { seeds: [A, B], federations: [fed], answerMs: 40 };

test('two left stakes, the first wallet does not open: the second is named in the same look, the first is not opened twice', async () => {
  const s = mem(), one = left(s, h('1'), A), two = left(s, h('2'), B, h('7')); const opens = []; let t = Date.now();
  const open = (seed, f, use) => { opens.push(seed[0]); return seed === A ? never() : use(ok(two)); };
  const n = await Promise.race([nameLeftLocks(s, { ...ask, open, now: () => t }), wait(2000).then(() => 'hangs')]);
  assert.deepEqual({ n, one: one.txid(), two: two.txid(), opens }, { n: 1, one: null, two: h('7'), opens: ['a', '9'] });
  t += 3600000; const three = left(s, h('3'), B, h('6'));
  assert.equal(await nameLeftLocks(s, { ...ask, now: () => t, open: (seed, f, use) => { opens.push(seed[0]); return use(ok(three)); } }), 1);
  assert.deepEqual(opens, ['a', '9', '9'], 'an opening that still runs is not begun again, whatever the pause'); });

// an opening that ends when `opened(wallet)` is called, after the look has moved on; `back` resolves when the phrase is given back
const slow = () => { const x = { held: false, opens: 0 }; x.back = new Promise((ok) => { x.open = async (a, b, use) => { x.opens++; x.held = true; try { await use(await new Promise((r) => { x.opened = r; })); } finally { x.held = false; ok(); } }; }); return x; };

test('an opening that ends late: that wallet is asked then, under a limit of its own, with the phrase still held, and the stake is named without a second opening', async () => {
  const s = mem(), l = left(s, h('1')), o = slow(); let t = Date.now(), answer, asking; const calls = [], asks = new Promise((r) => { asking = r; });
  assert.equal(await bound(nameLeftLocks(s, { ...ask, open: o.open, now: () => t })), 0); assert.equal(o.held, true);
  o.opened({ lockKeptUnder: () => { calls.push(`tag held=${o.held}`); asking(); return new Promise((r) => { answer = r; }); }, locksByRefundKey: async () => { calls.push(`list held=${o.held}`); return '[]'; } });
  await bound(asks); assert.deepEqual({ calls, held: o.held }, { calls: ['tag held=true'], held: true });
  answer(l.said); await bound(o.back);
  assert.deepEqual({ calls, held: o.held, opens: o.opens, txid: l.txid() }, { calls: ['tag held=true', 'list held=true'], held: false, opens: 1, txid: h('e') });
  t += 3600000; assert.equal(await nameLeftLocks(s, { ...ask, now: () => t, open: o.open }), 0); assert.equal(o.opens, 1); });

test('a late opening whose ask hangs is given up after its own limit, and the phrase is given back', async () => {
  const s = mem(), l = left(s, h('1')), o = slow(); let answer, asked = 0;
  await bound(nameLeftLocks(s, { ...ask, open: o.open })); const keys = s.length;
  o.opened({ lockKeptUnder: async () => l.said, locksByRefundKey: () => { asked++; return new Promise((r) => { answer = r; }); } });
  await bound(o.back); assert.deepEqual({ held: o.held, opens: o.opens, asked }, { held: false, opens: 1, asked: 1 });
  answer(JSON.stringify([l.row])); await wait(50);
  assert.deepEqual({ txid: l.txid(), keys: s.length }, { txid: null, keys }); });

const counted = (l) => { const x = { asks: 0 }; x.wallet = { lockKeptUnder: async () => { x.asks++; return l.said; }, locksByRefundKey: async () => { x.asks++; return '[]'; } }; return x; };

test('a late opening does not ask for a record another tab named meanwhile', async () => {
  const s = mem(), l = left(s, h('1')), o = slow(), c = counted(l);
  await bound(nameLeftLocks(s, { ...ask, open: o.open })); assert.equal(o.held, true);
  s.setItem(l.key, JSON.stringify({ ...JSON.parse(s.getItem(l.key)), txid: h('5') })); const record = s.getItem(l.key), keys = s.length;
  o.opened(c.wallet); await bound(o.back);
  assert.deepEqual({ asks: c.asks, held: o.held, record: s.getItem(l.key), keys: s.length }, { asks: 0, held: false, record, keys }); });

test('a late opening does not ask while a tab\'s young intent of that round stands', async () => {
  const s = mem(), l = left(s, h('1')), o = slow(), c = counted(l), aside = `${l.key.replace('.intent.', '.orphan.')}.1`;
  s.setItem(aside, s.getItem(l.key)); s.removeItem(l.key);   // the old stake is a copy kept aside
  await bound(nameLeftLocks(s, { ...ask, open: o.open })); assert.equal(o.held, true);
  const atMs = Date.now(), old = JSON.parse(s.getItem(aside));   // the player presses play again in the same round
  s.setItem(l.key, JSON.stringify({ ...old, atMs, submitTag: `arena.lock.${l.key.slice('arena.lock.intent.'.length)}.${atMs}` }));
  const kept = [s.getItem(aside), s.getItem(l.key)], keys = s.length;
  o.opened(c.wallet); await bound(o.back);
  assert.deepEqual({ asks: c.asks, held: o.held, kept: [s.getItem(aside), s.getItem(l.key)], keys: s.length }, { asks: 0, held: false, kept, keys }); });

test('an answer after the look gave up writes nothing', async () => {
  const s = mem(), l = left(s, h('1')); let answer, held = false;
  await nameLeftLocks(s, { ...ask, open: async (a, b, use) => { held = true; try { await use({ lockKeptUnder: async () => l.said, locksByRefundKey: () => new Promise((r) => { answer = r; }) }); } finally { held = false; } } });
  const keys = s.length; await wait(5); assert.equal(held, false, 'a silent wallet keeps no phrase'); answer(JSON.stringify([l.row])); await wait(50);
  assert.deepEqual({ txid: l.txid(), keys: s.length }, { txid: null, keys }); });

test('a reopening that runs when the look gives up keeps the phrase until it has ended', async () => {
  const s = mem(), l = left(s, h('1')); const log = []; let held = false, done;
  const w = P.freshWallet(ok(l), { stale: () => true }, async () => { log.push(`begins held=${held}`); await new Promise((r) => { done = r; }); log.push(`ends held=${held}`); return { client: ok(l), store: { stale: () => false } }; });
  await nameLeftLocks(s, { ...ask, open: async (a, b, use) => { held = true; try { await use(w); } finally { held = false; } } });
  done(); await wait(50); assert.deepEqual({ log, held, txid: l.txid() }, { log: ['begins held=true', 'ends held=true'], held: false, txid: null }); });

test('the pause of a silent wallet doubles from 15 s to 10 minutes; a phrase that is not free makes none', async () => {
  const s = mem(); left(s, h('1')); let t = Date.now(), busy = 0; const t0 = t, at = [];
  for (let i = 0; i < 3; i++) await nameLeftLocks(s, { ...ask, now: () => t, open: async () => { busy++; } });
  assert.equal(busy, 3);
  for (; t < t0 + 3000000; t += 15000) { await nameLeftLocks(s, { ...ask, answerMs: 5, now: () => t, open: (a, b, use) => { at.push((t - t0) / 1000); return use({ lockKeptUnder: never }); } }); await wait(1); }
  assert.deepEqual(at.slice(1).map((x, i) => x - at[i]), [15, 30, 60, 120, 240, 480, 600, 600, 600]); });

// THE PAGE'S OWN LINES, run: `nameLeft` and withRecordPhrase as they stand in index.html
const html = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const cut = (from, to) => { const i = html.indexOf(from); assert.ok(i > 0, from); return html.slice(i, html.indexOf(to, i) + to.length); };
const page = ({ L, own, openPlayerWallet, load = async () => ({ default: async () => {}, LockClient: {} }), warm = null }) => {
  const locks = new Set(), navigator = { locks: { request: async (k, o, fn) => { if (locks.has(k)) return fn(null); locks.add(k); try { return await fn({}); } finally { locks.delete(k); } } } };
  const window = { ARENA_FED_LOADS: new Map([[fed, 1]]), ARENA_LOCK_WASM: load, ARENA_WALLET_WARM: warm, ARENA_WALLET_FEDERATION: fed }, forgot = [];
  const C = { ...P, nameLeftLocks: (s, o) => nameLeftLocks(s, { ...o, answerMs: 40 }), rememberedInvite: () => 'invite', openPlayerWallet, forgetPhraseWallets: (x) => { forgot.push(x[0]); }, toHex: (x) => Buffer.from(x).toString('hex'), fromHex: un };
  const f = new Function('window', 'navigator', 'ARENACLIENT', 'vault', 'sessionStorage', 'location', `const PHRASES_HELD_HERE = new Set();\n${cut('function withRecordPhrase(r, fn) {', '\n    }\n')}\nreturn ({ ${cut('nameLeft: () => {', '\n          },')} }).nameLeft;`);
  return { look: f(window, navigator, C, () => L, { getItem: (k) => (k === 'arena.player.seed' ? own : 'tab') }, { reload() { throw new Error('reload'); } }), locks, forgot }; };
const bound = (p) => Promise.race([p, wait(2000).then(() => 'hangs')]);

test('page: another phrase whose wallet opens late keeps its lock until the opening has ended, is asked then and gives it back', async () => {
  const L = mem(), l = left(L, h('1'), A); L.setItem('arena.seeds', JSON.stringify([{ hex: A }])); let opened;
  const p = page({ L, own: B, openPlayerWallet: () => new Promise((r) => { opened = r; }) });
  assert.equal(await bound(p.look()), 0); assert.deepEqual([...p.locks], ['arena.phrase.' + A.slice(0, 16)]);
  opened(ok(l)); await wait(50); assert.deepEqual({ locks: p.locks.size, forgot: p.forgot, txid: l.txid(), mark: L.getItem('arena.seed.collecting.' + A.slice(0, 16)) }, { locks: 0, forgot: ['a'], txid: h('e'), mark: null }); });
test('page: the lock client does not load: the phrase is given back and no wallet is opened afterwards', async () => {
  const L = mem(); left(L, h('1'), A); L.setItem('arena.seeds', JSON.stringify([{ hex: A }])); let opens = 0, loaded;
  const p = page({ L, own: B, load: () => new Promise((r) => { loaded = r; }), openPlayerWallet: async () => { opens++; } });
  assert.equal(await bound(p.look()), 0); await wait(20); assert.equal(p.locks.size, 0); loaded({ default: async () => {}, LockClient: {} }); await wait(50); assert.equal(opens, 0); });
test('page: the tab\'s own warm wallet hangs: the other phrase\'s stake is named in the same look', async () => {
  const L = mem(), one = left(L, h('1'), B), two = left(L, h('2'), A, h('7')); L.setItem('arena.seeds', JSON.stringify([{ hex: A }]));
  const p = page({ L, own: B, warm: never(), openPlayerWallet: async () => ok(two) });
  assert.deepEqual({ n: await bound(p.look()), one: one.txid(), two: two.txid(), locks: p.locks.size }, { n: 1, one: null, two: h('7'), locks: 0 }); });
