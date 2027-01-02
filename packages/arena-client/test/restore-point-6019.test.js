// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6019: A WALLET'S NEXT RESTORE STARTS WHERE AN EARLIER READ HAD COME TO, WITH THE NOTES IT HELD OPEN THERE, AND FINDS WHAT A FULL ONE FINDS. The lock client's recovery is modelled as
// the patched mintv2 source has it (slices in order; an own output adds its note, one held already is skipped, an input removes it; the state is written after every slice; the end is
// fixed at the start; a state that stands at the end hands out nothing; a store without a config, row 2f, is joined as a new wallet), over random federation histories. Around it the real page code: rows, points, the record on the relay.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import * as LOCK from '../src/page-lock.js';
import { restorePoints, pointEvent, pointOfEvent, pointKeys } from '../src/wallet-point.js';
import { checkpointRow, pointBytes, pointOf, pointText, pointOfText, POINT_NOTES_MAX, POINT_STEP } from '../src/restore-point.js';
import { pageCurve } from '../src/page-curve.js';
import { readBorn, BORN_MARGIN } from '../src/wallet-born.js';
import { handedPoint, tellBorn } from '../src/play-point.js';
import { inviteForGuardians } from '../../arena-node/src/invite.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const { markSeedRecover, useRestorePoints, askFullRead, readAgainDue, walletSecretFor } = LOCK;
const INVITE = 'fed11qgqpw9thwvaz7te3xgmjuvpwxqhrzw' + 'q'.repeat(20), FED = 0x21, seedOf = (b) => new Uint8Array(32).fill(b), wait = (ms) => new Promise((r) => setTimeout(r, ms));
const realNow = Date.now.bind(Date); let shift = 0; Date.now = () => realNow() + shift;
const tab = () => { const m = new Map(); return { get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null, getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); } }; };
const big = (n) => (n < 0xfd ? n.toString(16).padStart(2, '0') : n <= 0xffff ? 'fd' + n.toString(16).padStart(4, '0') : 'fe' + n.toString(16).padStart(8, '0'));
const rng = (seed) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
// a note by its name: 17 bytes (denomination, tweak), and the hash its output and its input carry - as Fedimint, both of the seed and the 17 bytes alone
const h = (x, n) => createHash('sha256').update(x).digest('hex').slice(0, n), noteOf = (name) => (parseInt(h(`d${name}`, 2), 16) % 42).toString(16).padStart(2, '0') + h(`t${name}`, 32), hashOf = (note) => h(`n${note}`, 40);
const rowOf = (next, total, open) => { const k = [...open.keys()].sort(); return big(next) + big(total) + big(k.length) + k.map((x) => x + open.get(x) + 'ab'.repeat(64)).join('') + big(k.length) + k.join(''); };

// THE FEDERATION'S HISTORY AND THE LOCK CLIENT OVER IT. An item: { out: name, own } or { in: name }
function clientOf(items, { slice = 7, points = true, stopAfter = Infinity, log = [] } = {}) {
  const read = async (st, s) => {
    let n = 0; if (s.next === s.total) return client([]);   // over: nothing is handed out
    while (s.next < s.total) {
      if (n++ >= stopAfter) return new Promise(() => {});   // the tab is closed here
      const part = items.slice(s.next, Math.min(s.next + slice, s.total)); log.push(s.next);
      for (const x of part) { const note = noteOf(x.in || x.out), k = hashOf(note); if (x.in) s.open.delete(k); else if (x.own) s.open.set(k, note); }
      s.next += part.length; put(st, s); await null;
    }
    return client([...s.open.values()].sort());
  };
  const client = (found) => ({ found, balanceMsat: async () => String(found.length) }), put = (st, s) => st.put('ff0221', rowOf(s.next, s.total, s.open));
  const begin = (st, next, open) => { st.put('2f', 'c0'); st.put('31', '01'); const s = { next, total: items.length, open: new Map(open.map((x) => [hashOf(x), x])) }; put(st, s); return read(st, s); };
  const C = { recover: async (i, f, s, st) => begin(st, 0, []), join: async (i, f, s, st) => { const m = new Map(JSON.parse(st.entries())), v = m.get('ff0221'); if (!m.has('2f') || !v) { log.push('joined empty'); st.put('2f', 'c0'); st.put('31', '00'); return client([]); } const c = checkpointRow('ff0221', v); return read(st, { next: c.n, total: c.total, open: new Map(c.open.map((x) => [hashOf(x), x])) }); } };
  if (points) C.recoverFromPoint = async (i, f, s, st, from, open) => (from < items.length ? begin(st, from, open.match(/.{34}/g) || []) : begin(st, 0, []));
  return C;
}
const open = (C, storage, seed, { L = LOCK, fed = FED } = {}) => { markSeedRecover(storage, toHex(seed)); return L.openPlayerWallet({ federationId: seedOf(fed), invite: INVITE, seed, LockClient: C, storage, joinWaitMs: 5000 }); };
const rowIn = (storage, name) => { for (let i = 0; i < storage.length; i++) if (storage.key(i).startsWith(`arena.wallet.${name}.`)) return storage.getItem(storage.key(i)); return null; };
const pointIn = (storage) => pointOfText(rowIn(storage, 'point')), carry = (a, b) => { for (let i = 0; i < a.length; i++) if (a.key(i).startsWith('arena.wallet.point.')) b.setItem(a.key(i), a.getItem(a.key(i))); return b; };
/** What is not spent, by the history alone. */
const truth = (items) => { const s = new Set(); for (const x of items) { if (x.in) s.delete(noteOf(x.in)); else if (x.own) s.add(noteOf(x.out)); } return [...s].sort(); };
function history(r, { length = 40 + Math.floor(r() * 160), own = 0.1 + r() * 0.5, tag = '', held = [] } = {}) {
  const items = []; let k = 0;
  while (items.length < length) { if (r() >= own) items.push(r() < 0.5 ? { out: `x${tag}${k++}` } : { in: `y${tag}${k++}` }); else if (held.length && r() < 0.5) items.push({ in: held.splice(Math.floor(r() * held.length), 1)[0] }); else { const n = `own${tag}${k++}`; held.push(n); items.push({ out: n, own: true }); } }
  return items;
}
// a relay as ours: the newest event of one key, kind and d
function relay() {
  const kept = new Map(), R = { silent: false, kept, points: (more = {}) => restorePoints({ curve: pageCurve, relays: ['wss://relay.example'], WebSocketImpl, readMs: 150, writeMs: 150, ...more }) };
  const WebSocketImpl = class { constructor() { setTimeout(() => this.onopen && this.onopen(), 0); } close() {} send(t) { if (R.silent) return; const m = JSON.parse(t), say = (x) => setTimeout(() => this.onmessage && this.onmessage({ data: JSON.stringify(x) }), 0);
    if (m[0] === 'EVENT') { const e = m[1], k = `${e.pubkey}:${e.kind}`, was = kept.get(k); assert.ok(JSON.stringify(e).length < 65536); if (!was || e.created_at > was.created_at) kept.set(k, e); say(['OK', e.id, true, '']); }
    else { for (const e of kept.values()) if (m[2].authors.includes(e.pubkey)) say(['EVENT', m[1], e]); say(['EOSE', m[1]]); } } };
  return R;
}
const ALONE = { load: async () => ({ heard: false, point: null }), save: async () => false };   // no relay answers: what this browser keeps
const settle = () => wait(60), who = (seed) => ({ secret: walletSecretFor(seed, seedOf(FED)), federation: toHex(seedOf(FED)) });

test('#6019 400 random histories, notes open at the point spent or kept afterwards: the next device reads from the point, and finds exactly what a full read finds', async () => {
  useRestorePoints(ALONE); let held = 0, spent = 0, missed = 0;
  for (let n = 0; n < 400; n++) {
    const r = rng(n + 1), mine = [], items = history(r, { held: mine }), a = tab(), first = await open(clientOf(items, { slice: 1 + Math.floor(r() * 12) }), a, seedOf(1)); assert.deepEqual(first.found, truth(items), `history ${n}`);
    const p = pointIn(a), later = [...items, ...history(r, { length: 1 + Math.floor(r() * 40), tag: 'l', held: mine })], log = [];
    const second = await open(clientOf(later, { slice: 1 + Math.floor(r() * 12), log }), carry(a, tab()), seedOf(1)); assert.deepEqual(second.found, truth(later), `history ${n} from ${p.n}`); assert.equal(log[0], p.n);
    if (p.open.length) held++; if (p.open.some((o) => !truth(later).includes(o))) spent++;
    const lost = p.open.find((o) => truth(later).includes(o)); if (lost) { const w = await clientOf(later).recoverFromPoint(0, 0, 0, { put() {} }, p.n, p.open.filter((o) => o !== lost).join('')); assert.ok(!w.found.includes(lost)); missed++; }   // the test can see a wrong point
  }
  assert.ok(held > 300 && spent > 200 && missed > 200, `${held} ${spent} ${missed}`);
});
test('#6019 a history that ends on a slice, and nothing at all happened since: the point stands before the end, the notes are all there; one slice only: no point, read in full', async () => {
  useRestorePoints(ALONE); const items = history(rng(3), { length: 40, own: 0.5 }), all = truth(items); assert.ok(all.length > 0); let s = tab();
  for (const from of [0, 30, 30, 30]) { const log = [], w = await open(clientOf(items, { slice: 10, log }), s, seedOf(2)); assert.deepEqual([w.found, log[0]], [all, from]); assert.equal(pointIn(s).n, 30); s = carry(s, tab()); }
  assert.deepEqual((await clientOf(items).join(0, 0, 0, { entries: () => JSON.stringify([['2f', 'c0'], ['ff0221', rowOf(40, 40, new Map(all.map((x) => [hashOf(x), x])))]]) })).found, [], 'the trap: a state at the end hands out nothing');
  const t = tab(), w = await open(clientOf(items, { slice: 50 }), t, seedOf(2)); assert.deepEqual(w.found, all); assert.equal(pointIn(t), null);
});
test('#6019 two devices and the relay: a new one starts at the further point; the slower one puts nothing back; both hold the same notes at the same item', async () => {
  const R = relay(), seed = seedOf(3), mine = [], items = history(rng(77), { length: 120, held: mine }), more = [...items, ...history(rng(78), { length: 60, tag: 'm', held: mine })]; useRestorePoints(R.points());
  const a = tab(), b = tab(); await open(clientOf(items, { slice: 10 }), a, seed); await settle(); assert.equal((await R.points().load(who(seed))).point.n, 110);
  const log = [], w = await open(clientOf(more, { slice: 10, log }), b, seed); assert.deepEqual([w.found, log[0]], [truth(more), 110]); await settle(); assert.equal((await R.points().load(who(seed))).point.n, 170);
  assert.equal(await R.points().save({ ...who(seed), point: pointIn(a) }), true); assert.equal((await R.points().load(who(seed))).point.n, 170, 'the slower device');
  const c = tab(); useRestorePoints(ALONE); await open(clientOf(more, { slice: 10 }), c, seed); assert.deepEqual(pointIn(c), pointIn(b), 'read in full or from a point: the same state');
});
test('#6019 the record: sizes, and what is refused - another wallet, another federation, altered, too long, a voided rule', async () => {
  const seed = seedOf(4), { secret, federation } = who(seed), curve = pageCurve, notes = (n) => Array.from({ length: n }, (_, i) => noteOf(`s${i}`)), sizes = [];
  for (const n of [0, 100, 119, 120, POINT_NOTES_MAX]) { const point = { n: 1640000, open: notes(n), g: 5, rules: 1 }, e = await pointEvent({ secret, federation, point, curve }); assert.deepEqual(await pointOfEvent(e, { secret, federation, curve }), point); sizes.push(JSON.stringify(e).length); }
  assert.ok(sizes[0] === sizes[1] && sizes[1] === sizes[2] && sizes[2] < sizes[3] && sizes[4] < 32000, sizes.join()); console.log(`[6019] a record is ${sizes[0]} characters for up to 119 open notes, ${sizes[3]} for 120, ${sizes[4]} for ${POINT_NOTES_MAX}`);
  assert.throws(() => pointBytes({ n: 5, open: notes(POINT_NOTES_MAX + 1) })); const point = { n: 7, open: notes(3), g: 0, rules: 1 }, e = await pointEvent({ secret, federation, point, curve });
  assert.equal(await pointOfEvent(e, { secret, federation: 'cc'.repeat(32), curve }), null, 'a federation founded anew has another id'); assert.equal(await pointOfEvent(e, { secret: seedOf(5), federation, curve }), null);
  assert.equal(await pointOfEvent({ ...e, content: (e.content[0] === 'A' ? 'B' : 'A') + e.content.slice(1) }, { secret, federation, curve }), null); assert.equal(await pointOfEvent({ ...e, content: 'A'.repeat(70000) }, { secret, federation, curve }), null);
  assert.equal(await pointOfEvent(e, { secret, federation, curve, bad: 1 }), null, 'the rule that learned it was voided'); assert.equal(pointOfText(pointText(point), 1), null, 'here too');
  const b = pointBytes(point); for (const [i, x] of [[0, 9], [15, 0x7f], [POINT_STEP - 1, 1], [17, 42]]) { const y = b.slice(); y[i] = x; assert.equal(pointOf(y), null, `byte ${i}`); } assert.equal(pointOf(b.slice(0, 100)), null); assert.equal(pointOfText('not base64!'), null);
  assert.ok(!JSON.stringify(e).includes(federation) && e.pubkey === pointKeys(secret, curve).pubkey && !JSON.stringify(e).includes(notes(1)[0]));
});
test('#6019 more open notes than a point carries: none is kept and the one before stands; a client or a row that is not known: read in full', async () => {
  const seed = seedOf(5), R = relay(); useRestorePoints(R.points()); const small = history(rng(9), { length: 60 }), s = tab(); await open(clientOf(small, { slice: 10 }), s, seed); await settle(); const p = pointIn(s);
  const lots = [...small, ...Array.from({ length: POINT_NOTES_MAX + 50 }, (_, i) => ({ out: `lot${i}`, own: true }))], t = tab(), w = await open(clientOf(lots, { slice: 10 }), t, seed); assert.deepEqual(w.found, truth(lots)); await settle(); assert.deepEqual((await R.points().load(who(seed))).point, p);
  const log = [], v = await open(clientOf(lots, { slice: 10, log, points: false }), tab(), seed); assert.deepEqual([v.found, log[0]], [truth(lots), 0], 'the lock client of today');
  useRestorePoints({ load: async () => ({ heard: true, point: { n: 5000, open: [], g: 0, rules: 1 } }), save: async () => true }); const past = []; assert.deepEqual((await open(clientOf(small, { log: past }), tab(), seed)).found, truth(small)); assert.equal(past[0], 0, 'a point past the end'); useRestorePoints(null);
  const k = 'ff0221', open2 = new Map(['a', 'b'].map((x) => [hashOf(noteOf(x)), noteOf(x)])), good = rowOf(10000, 1640000, open2); assert.deepEqual(checkpointRow(k, good), { n: 10000, total: 1640000, open: [...open2.keys()].sort().map((x) => open2.get(x)) });
  for (const bad of [good + '00', good.slice(0, -2), good.slice(0, -40) + 'ee'.repeat(20), rowOf(9, 5, new Map()), '']) assert.equal(checkpointRow(k, bad), null); assert.equal(checkpointRow('ff0220', good), null);
});
test('#6019 a wrong point hides a note for good; the full read the player asks for finds it, voids the point here and on the relay, and his other device reads again once', async () => {
  const R = relay(), seed = seedOf(6), items = [{ out: 'old', own: true }, ...history(rng(5), { length: 99, own: 0.3 })], all = truth(items), P = R.points(); useRestorePoints(P); const wrong = { n: 90, open: [], g: 0, rules: 1 };   // it misses "old"
  assert.ok(await P.save({ ...who(seed), point: wrong })); const a = tab(), b = tab(), C = clientOf(items, { slice: 10 }); for (const s of [a, b]) assert.ok(!(await open(C, s, seed)).found.includes(noteOf('old'))); await settle();
  assert.equal(await readAgainDue(b, seed, seedOf(FED)), false); shift += 2 * 86400000;
  askFullRead(a, seed, seedOf(FED)); const log = [], healed = await open(clientOf(items, { slice: 10, log }), carryAsk(a, tab()), seed); assert.deepEqual([healed.found, log[0]], [all, 0]); await settle();
  const now = (await P.load(who(seed))).point; assert.ok(now.g > 0 && now.n === 90 && now.open.includes(noteOf('old')));
  shift -= 3 * 86400000; assert.equal(await P.save({ ...who(seed), point: { ...wrong, n: 95 } }), true); assert.deepEqual((await P.load(who(seed))).point, now, 'a device that has not heard puts the wrong one not back, however far'); shift += 3 * 86400000;
  assert.equal(await readAgainDue(b, seed, seedOf(FED)), true, 'the other device'); const again = []; assert.deepEqual((await open(clientOf(items, { slice: 10, log: again }), carry(b, tab()), seed)).found, all); assert.equal(again[0], 90, 'from the good point, not from the first item'); assert.equal(await readAgainDue(b, seed, seedOf(FED)), false, 'asked once a day');
});
const carryAsk = (a, b) => { for (let i = 0; i < a.length; i++) if (/^arena\.wallet\.(point|fullread)\./.test(a.key(i))) b.setItem(a.key(i), a.getItem(a.key(i))); return b; };
test('#6019 a full read that learns nothing voids the points all the same; a relay that is silent is told later, and nothing it may hold is written over', async () => {
  const R = relay(), seed = seedOf(7), items = history(rng(8), { length: 30 }), s = tab(), P = R.points(); useRestorePoints(P); await P.save({ ...who(seed), point: { n: 20, open: [], g: 0, rules: 1 } });
  askFullRead(s, seed, seedOf(FED)); R.silent = true; assert.deepEqual((await open(clientOf(items, { slice: 50 }), s, seed)).found, truth(items)); await wait(400); assert.equal(pointIn(s).n, 0); assert.equal(await P.save({ ...who(seed), point: { n: 25, open: [], g: 9, rules: 1 } }), false);
  R.silent = false; assert.equal((await P.load(who(seed))).point.g, 0); assert.equal(await readAgainDue(s, seed, seedOf(FED)), false); assert.ok((await P.load(who(seed))).point.g > 0, 'told now');
  const log = []; assert.deepEqual((await open(clientOf(items, { slice: 10, log }), tab(), seed)).found, truth(items)); assert.equal(log[0], 0); await settle();
});
test('#6019 broken off half way: nothing is kept before a read has ended, the next open goes on, its point is right; a full read asked for while one from a point runs is still owed', async () => {
  const R = relay(), seed = seedOf(8), items = history(rng(15), { length: 150, own: 0.3 }), s = tab(); useRestorePoints(R.points());
  // the closed tab is a page of its own: in this one its read, which never ends, would keep its turn (one recovery at a time in a tab) and hold up every open after it
  const closed = await import('../src/page-lock.js?closed-tab'); closed.useRestorePoints(R.points()); open(clientOf(items, { slice: 10, stopAfter: 14 }), s, seed, { L: closed }).catch(() => {}); await wait(400); assert.equal(R.kept.size, 0); assert.equal(pointIn(s), null);
  assert.deepEqual((await open(clientOf(items, { slice: 10 }), s, seed)).found, truth(items)); await settle(); assert.equal(pointIn(s).n, 140); const log = []; assert.deepEqual((await open(clientOf(items, { slice: 10, log }), tab(), seed)).found, truth(items)); assert.equal(log[0], 140);
  const t = tab(), two = await import('../src/page-lock.js?closed-tab-2'), far = [...items, ...history(rng(16), { length: 50, tag: 'z' })]; two.useRestorePoints(R.points()); open(clientOf(far, { slice: 10, stopAfter: 2 }), t, seed, { L: two }).catch(() => {}); await wait(400);
  askFullRead(t, seed, seedOf(FED)); await open(clientOf(far, { slice: 10 }), t, seed); await settle(); assert.equal(rowIn(t, 'fullread'), '1'); assert.equal(pointIn(t).g, 0); useRestorePoints(null);
});
// another page of this browser, or another device: a module of its own (one recovery at a time in a page)
let pages = 0; const page = async (P) => { const L = await import(`../src/page-lock.js?page-${++pages}`); L.useRestorePoints(P); return L; };
const wrongWorld = async (R, b) => { const seed = seedOf(b), items = [{ out: 'old', own: true }, ...history(rng(b), { length: 99, own: 0.3 })]; await R.points().save({ ...who(seed), point: { n: 40, open: [], g: 0, rules: 1 } }); return { seed, items, all: truth(items), full: async (s) => { const L = await page(R.points()); askFullRead(s, seed, seedOf(FED)); const w = await open(clientOf(items, { slice: 10 }), s, seed, { L }); await settle(); return w; } }; };   // the point misses "old"
test('#6019 a read from the wrong point, closed, and gone on with after another device read all of it: it ends as what it began as, puts nothing over the good point however far it came, and is read again', async () => {
  const R = relay(), { seed, items, all, full } = await wrongWorld(R, 30), b = tab(), more = [...items, ...history(rng(31), { length: 60, tag: 'q', own: 0.2 })];
  open(clientOf(more, { slice: 10, stopAfter: 3 }), b, seed, { L: await page(R.points()) }).catch(() => {}); await wait(350); assert.deepEqual((await full(tab())).found, all); const good = (await R.points().load(who(seed))).point; assert.ok(good.g > 0);
  const L = await page(R.points()), w = await open(clientOf(more, { slice: 10 }), b, seed, { L }); assert.ok(!w.found.includes(noteOf('old'))); assert.equal(await L.readAgainDue(b, seed, seedOf(FED)), true); assert.deepEqual((await R.points().load(who(seed))).point, good); assert.equal(pointIn(b), null);
  const log = []; assert.deepEqual((await open(clientOf(more, { slice: 10, log }), tab(), seed, { L: await page(R.points()) })).found, truth(more)); assert.equal(log[0], good.n);
});
test('#6019 two tabs, one store: one read from a point ends while the other reads all of it - it is not published as the full one; and the full one, broken off, ends as full', async () => {
  const R = relay(), { seed, items, all } = await wrongWorld(R, 32), s = tab(), one = await page(R.points()), two = await page(R.points()); let go; const gate = new Promise((r) => { go = r; });
  const C = clientOf(items, { slice: 10 }), held = { ...C, recoverFromPoint: async (...a) => { await gate; return C.recoverFromPoint(...a); } }, first = open(held, s, seed, { L: one }); await wait(250);
  askFullRead(s, seed, seedOf(FED)); open(clientOf(items, { slice: 10, stopAfter: 0 }), s, seed, { L: two }).catch(() => {}); await wait(250); go(); assert.ok(!(await first).found.includes(noteOf('old'))); await settle();
  assert.equal((await R.points().load(who(seed))).point.g, 0); assert.ok(rowIn(s, 'fullread') !== null, 'still owed');
  const t = tab(); askFullRead(t, seed, seedOf(FED)); open(clientOf(items, { slice: 10, stopAfter: 0 }), t, seed, { L: await page(R.points()) }).catch(() => {}); await wait(250); assert.equal(rowIn(t, 'fullread'), '1');   // closed at item 0, before its first checkpoint
  const log = [], w = await open(clientOf(items, { slice: 10, log }), t, seed, { L: await page(R.points()) }); assert.deepEqual([w.found, log[0], rowIn(t, 'fullread')], [all, 0, rowIn(t, 'fullread')]); await settle(); assert.equal(rowIn(t, 'fullread'), null, 'read once, not twice'); assert.ok((await R.points().load(who(seed))).point.g > 0);
});
test('#6019 a voided rule: the point goes, so does every point learned from one, and a copy of the wallet read from one is read again; one read from the first item is not', async () => {
  const R = relay(), P = R.points(), seed = seedOf(34), items = history(rng(34), { length: 100, own: 0.3 }), a = tab(), b = tab(), c = tab(); await P.save({ ...who(seed), point: { n: 40, open: truth(items.slice(0, 40)), g: 0, rules: 2 } });
  useRestorePoints(P); await open(clientOf(items, { slice: 10 }), a, seed); await settle(); assert.equal(pointIn(a).rules, 3, 'learned by rule 1 from a point of rule 2'); assert.equal(pointOfText(rowIn(a, 'point'), 2), null); assert.equal((await R.points({ bad: 2 }).load(who(seed))).point, null);
  assert.equal(await readAgainDue(a, seed, seedOf(FED), { bad: 2 }), true); assert.equal(await readAgainDue(a, seed, seedOf(FED)), false);
  useRestorePoints(ALONE); await open(clientOf(items, { slice: 10 }), c, seed); await settle(); assert.equal(await readAgainDue(c, seed, seedOf(FED), { bad: 1 }), false, 'it read everything'); assert.equal(await readAgainDue(b, seed, seedOf(FED), { bad: 0xffff }), false, 'a new wallet read nothing'); useRestorePoints(null);
});
test('#6019 the page closed after the last slice, before the read\'s end was written down: the copy is still known by what it started from', async () => {
  for (const [g, bad, due] of [[0, 2, true], [7, 0, false]]) {   // its rule was voided; and it knows its generation, so it is not read again for nothing
    const R = relay(), P = R.points(), seed = seedOf(38), items = history(rng(38), { length: 100, own: 0.3 }), s = tab(); await P.save({ ...who(seed), point: { n: 40, open: truth(items.slice(0, 40)), g, rules: 2 } }); let asked = 0;
    const w = await open(clientOf(items, { slice: 10 }), s, seed, { L: await page({ save: P.save, load: (x) => (asked++ ? new Promise(() => {}) : P.load(x)) }) }); assert.deepEqual(w.found, truth(items)); await settle(); assert.equal(asked, 2, 'its end waits for the relay');
    assert.equal(await (await page(P)).readAgainDue(s, seed, seedOf(FED), { bad }), due, `generation ${g}`);
  }
});
test('#7016 #7595 a lobby that holds the phrase itself: its full read leaves the point, the next place starts there and holds what a full read finds; it never starts at a point itself', async () => {
  const R = relay(), seed = seedOf(37), r = rng(37), held = [], items = history(r, { length: 90, held }), log = []; useRestorePoints({ ...R.points(), learnOnly: true }); await open(clientOf(items, { slice: 10, log }), tab(), seed); await settle(); assert.equal(log[0], 0); assert.equal(R.kept.size, 1);
  items.push(...history(r, { length: 40, held, tag: 'later' })); log.length = 0; const again = await open(clientOf(items, { slice: 10, log }), tab(), seed); await settle(); assert.equal(log[0], 0, 'the lobby reads all of it'); assert.equal(await again.balanceMsat(), String(truth(items).length));
  log.length = 0; useRestorePoints(R.points()); const frame = await open(clientOf(items, { slice: 10, log }), tab(), seed); assert.ok(log[0] >= 80, `from item ${log[0]}`); assert.equal(await frame.balanceMsat(), String(truth(items).length)); useRestorePoints(null);
});
test('#7016 the lobby\'s page sets it with the phrase\'s wallet only, never with a pocket', async () => {
  const { readFileSync } = await import('node:fs'), page = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8'), line = page.split('\n').find((l) => l.includes('ARENACLIENT.useRestorePoints({'));
  for (const [pocket, set] of [[null, 1], [{}, 0]]) { const got = []; new Function('window', 'ARENACLIENT', line)({ ARENA_POCKET: pocket, ARENA_CURVE: 7 }, { restorePoints: (o) => ({ load: () => o.curve(), save: () => 1 }), useRestorePoints: (b) => got.push(b) }); assert.equal(got.length, set); if (set) assert.deepEqual([got[0].learnOnly, got[0].load()], [true, 7]); }
});
test('#6019 no way out, no points: a page that sets no relay learns none and uses none; the name of a record is the wallet\'s own; a forgotten phrase leaves none', async () => {
  const R = relay(), seed = seedOf(35), items = history(rng(35), { length: 60 }), s = tab(); useRestorePoints(null); await open(clientOf(items, { slice: 10 }), s, seed); assert.equal(rowIn(s, 'point'), null); useRestorePoints(R.points()); const t = tab(); t.setItem(`arena.ledger.${toHex(seedOf(FED))}`, '[]'); await open(clientOf(items, { slice: 10 }), t, seed); await settle();
  useRestorePoints(null); const log = []; await open(clientOf(items, { slice: 10, log }), carry(t, tab()), seed); assert.equal(log[0], 0);
  const d = (x) => pointKeys(who(seedOf(x)).secret, pageCurve).name; assert.notEqual(d(35), d(36)); assert.match(d(35), /^[0-9a-f]{32}$/); assert.deepEqual([...R.kept.values()][0].tags, [['d', d(35)]]);
  const left = () => Array.from({ length: t.length }, (_, i) => t.key(i)).filter((k) => /\.(point|pointread|pointasked|pointbegan|fullread)\./.test(k)); assert.ok(left().length >= 2); LOCK.forgetPhrase(t, toHex(seed)); assert.deepEqual(left(), []);
});
test('#6019 a read back that fails half way and goes on in the same page: ends as what it began as; the relay is asked before the store is emptied', async () => {
  const R = relay(), P = R.points(), seed = seedOf(37), items = history(rng(37), { length: 100, own: 0.4 }), s = tab(), seen = []; let broken = false; LOCK.setElsewhereSettleMs(5);
  useRestorePoints({ save: P.save, load: async (x) => { seen.push([...Array(s.length)].filter((_, i) => s.key(i).startsWith('arena.walletdb.')).length > 0); return P.load(x); } });
  const C = clientOf(items, { slice: 10 }), w = await open({ ...C, recoverFromPoint: async (i, f, k, st, n, o) => { if (broken) return C.recoverFromPoint(i, f, k, st, n, o); broken = true; const p = clientOf(items, { slice: 10, stopAfter: 0 }).recoverFromPoint(i, f, k, st, n, o); p.catch(() => {}); throw new Error('the line broke'); } }, s, seed);
  await settle(); seen.length = 0; await assert.rejects(w.recoverAfresh(), /the line broke/); assert.equal(seen[0], true, 'the wallet still had its store'); assert.equal(await w.balanceMsat(), String(truth(items).length)); await settle(); assert.equal(rowIn(s, 'pointbegan'), null); assert.equal(JSON.parse(rowIn(s, 'pointread')).g, 0); useRestorePoints(null);
});
test('#6019 the button on the wallet\'s own page asks for the full read first, then reads the wallet back', async () => {
  // a federation on the list: the wallet page takes no other one from a login page (kanban #7351)
  const s = tab(), made = [], seen = [], fed = new Uint8Array(Buffer.from('337ae01ad1e9bb35b5628faad3457e62d69d036efe8a34bcfc20cb31b42bb75e', 'hex')), { inviteForGuardians } = await import('../../arena-node/src/invite.js'), set = (k, value) => Object.defineProperty(globalThis, k, { value, configurable: true, writable: true }), listeners = [];
  s.setItem('arena.wallet.invite', inviteForGuardians(fed, [{ url: 'wss://g.example/', peer: 0 }])); set('localStorage', s); set('location', { origin: 'https://login.example', href: 'https://login.example/wallet.html' });
  set('document', { cookie: '', referrer: '', addEventListener() {}, getElementById: () => null, body: { appendChild() {} }, createElement: (tag) => { const e = { tag, style: {}, appendChild() {} }; made.push(e); return e; } });
  const win = { opener: null, addEventListener: (t, f) => { if (t === 'message') listeners.push(f); } }; win.top = win; win.parent = win; set('window', win); const real = globalThis.setInterval; globalThis.setInterval = (...x) => { const t = real(...x); t.unref(); return t; };
  const page = await import('../src/wallet-page.js'); useRestorePoints(null); page.useFrameHooks({ openWallet: async () => ({ balanceMsat: async () => '5000', recoverAfresh: async () => { seen.push(rowIn(s, 'fullread')); } }) }); await wait(50);
  for (const f of listeners) await f({ origin: 'https://login.example', source: null, data: { proto: 'arena-wallet/1', t: 'paired', seed: '09'.repeat(32), nodes: [], federation: rowOfInvite(s) } });
  const b = made.find((e) => /Read everything/.test(String(e.textContent))); assert.ok(b, 'the button'); await b.onclick(); assert.deepEqual(seen, ['1']); assert.ok(made.some((e) => /full balance/.test(String(e.textContent)))); assert.equal(b.disabled, false);
});
const rowOfInvite = (s) => s.getItem('arena.wallet.invite');

test('#6019 a wallet made just now leaves its first point: the next place reads from there and finds all that came since; never over a point that is there', async () => {
  for (let i = 0; i < 40; i++) {
    const R = relay(), r = rng(900 + i), before = history(r, { own: 0 }), a = tab(), b = tab(), n = before.length - 3; useRestorePoints(R.points());
    assert.equal(await LOCK.keepFirstPoint(a, seedOf(1), seedOf(FED), n), true); assert.deepEqual({ ...pointIn(a) }, { n, open: [], g: 0, rules: 1 });
    const items = [...before, ...history(r, { tag: 'since' })], log = [], second = await open(clientOf(items, { log }), b, seedOf(1)); assert.deepEqual(second.found, truth(items)); assert.equal(log[0], n, 'not from the first item');
    await settle(); const p = pointIn(b); assert.ok(p.n >= n); assert.equal(await LOCK.keepFirstPoint(tab(), seedOf(1), seedOf(FED), items.length), false, 'the relay has one'); assert.equal(await LOCK.keepFirstPoint(b, seedOf(1), seedOf(FED), items.length), false); assert.deepEqual(pointIn(b), p);
  }
  useRestorePoints(relay().points()); for (const n of [0, -1, 1.5, NaN, null, undefined]) { const t = tab(); assert.equal(await LOCK.keepFirstPoint(t, seedOf(1), seedOf(FED), n), false); assert.equal(t.length, 0); }
  useRestorePoints(null); assert.equal(await LOCK.keepFirstPoint(tab(), seedOf(1), seedOf(FED), 5), false);
});
test('#6019 the relay is silent when the wallet is made: the point is kept here and told later', async () => {
  const R = relay(), a = tab(); R.silent = true; useRestorePoints(R.points()); assert.equal(await LOCK.keepFirstPoint(a, seedOf(1), seedOf(FED), 50), true); assert.equal(R.kept.size, 0);
  R.silent = false; assert.equal(await readAgainDue(a, seedOf(1), seedOf(FED)), false, 'and it is no reason to read again'); assert.equal((await R.points().load(who(seedOf(1)))).point.n, 50);
});
// seven guardians, each with its answers: { count } an honest one, null silent, { count, modules } other modules
const guardians = (list) => class { constructor(url) { this.at = Number(/g(\d)/.exec(url)[1]); setTimeout(() => (list[this.at] ? this.onopen && this.onopen() : 0), 0); } close() {}
  send(t) { const g = list[this.at], m = JSON.parse(t), [, mod, what] = /^module_(\d)_(.*)$/.exec(m.method), mint = (g.modules || [1]).includes(Number(mod)); const result = what === 'recovery_count' ? (mint ? g.count : mod === '3' ? 8 : undefined) : mint ? 'ab'.repeat(32) : undefined;
    setTimeout(() => this.onmessage && this.onmessage({ data: JSON.stringify({ id: m.id, ...(result === undefined ? { error: 'no' } : { result }) }) }), 0); } };
test('#6019 where a new wallet\'s read may start: the smallest answer less a slice, of enough guardians, or nothing at all', async () => {
  const invite = inviteForGuardians(seedOf(FED), Array.from({ length: 7 }, (_, i) => ({ peer: i, url: `wss://g${i}.example` }))), ask = (list, o = {}) => readBorn({ invite, nominal: 7, threshold: 5, ...o }, { WebSocketCtor: guardians(list), waitMs: 120, graceMs: 40 }), N = 1_600_000, all = Array.from({ length: 7 }, (_, i) => ({ count: N + i }));
  assert.equal(await ask(all), N - BORN_MARGIN);
  assert.equal(await ask([null, null, null, null, ...all.slice(4)]), N + 4 - BORN_MARGIN, 'three are enough');
  assert.equal(await ask([null, null, null, null, null, ...all.slice(5)]), null, 'two could lie together');
  assert.equal(await ask([{ count: 9e9 }, { count: 9e9 }, ...all.slice(2)]), N + 2 - BORN_MARGIN, 'two that name too much change nothing');
  assert.equal(await ask([...all.slice(0, 6), { count: N, modules: [2] }]), null, 'not agreed which module it is'); assert.equal(await ask([...all.slice(0, 6), { count: N, modules: [1, 2] }]), N - BORN_MARGIN, 'one with two such modules says nothing');
  assert.equal(await ask(all.map(() => ({ count: BORN_MARGIN }))), null); for (const o of [{ nominal: NaN }, { threshold: 8 }, { nominal: 3, threshold: 2 }, { invite: 'junk' }]) assert.equal(await ask(all, o), null);
});

// kanban #8375: the play wallet's first point comes with its seed from the login page; tab() is a frame whose storage ended with the browser
const noteAt = (n, b = 1, fed = FED) => ({ seed: toHex(seedOf(b)), federation: toHex(seedOf(fed)), n });
test('#8375 100 random histories, the frame\'s storage gone: the play wallet is read from the handed item and finds what a full read finds, each time again', async () => {
  for (let n = 0; n < 100; n++) {
    const r = rng(n + 900), before = history(r, { own: 0, tag: 'b' }), items = [...before, ...history(r, {})]; useRestorePoints(handedPoint(noteAt(before.length)));
    for (let again = 0; again < 2; again++) { const log = [], w = await open(clientOf(items, { log }), tab(), seedOf(1)); await settle(); assert.deepEqual(w.found, truth(items), `history ${n}`); assert.equal(log[0], before.length); }
  }
});
test('#8375 the point of the drawn seed is none for a pocket taken back, another federation, or without a number: read in full', async () => {
  const items = Array.from({ length: 90 }, (_, i) => ({ out: `n${i}`, own: i % 20 === 5 })), P = handedPoint(noteAt(80)); useRestorePoints(P); const log = [];
  assert.equal((await P.load(who(seedOf(1)))).point.n, 80); assert.equal((await P.load({ secret: walletSecretFor(seedOf(1), seedOf(0x22)) })).point, null);
  assert.deepEqual((await open(clientOf(items, { log }), tab(), seedOf(2))).found, truth(items), 'the older pocket shows all it has'); assert.equal(log[0], 0);
  for (const note of [null, noteAt(undefined), noteAt(0), noteAt(-1), noteAt(NaN)]) assert.equal(handedPoint(note), null);
});
test('#8375 the lobby takes the note only for the seed its tab plays with now, and only in the login page\'s frame', () => {
  const html = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8'), a = html.indexOf("    try {\n      const b = window.ARENA_STAGE_POCKET &&"), code = html.slice(a, html.indexOf('    // WHAT THE POCKET STILL HOLDS', a)); assert.ok(a > 0);
  const run = (seed, note, framed = true) => { const window = framed ? { ARENA_STAGE_POCKET() {} } : {}, used = []; new Function('window', 'sessionStorage', 'ARENACLIENT', code)(window, { getItem: (k) => (k.endsWith('.born') ? note : seed) }, { handedPoint: (b) => b, useRestorePoints: (b) => used.push(b) }); assert.deepEqual(used, window.ARENA_BORN ? [window.ARENA_BORN] : []); return window.ARENA_BORN || null; };
  const own = toHex(seedOf(1)), note = JSON.stringify({ of: own.slice(0, 16), federation: 'fe', n: 7 }); assert.deepEqual(run(own, note), { of: own.slice(0, 16), federation: 'fe', n: 7, seed: own });
  for (const x of [[toHex(seedOf(2)), note], [null, note], [own, null], [own, '{'], [own, note, false]]) assert.equal(run(...x), null);
});
test('#8375 a faulty point hides notes; the player\'s whole read finds them, and this tab does not go back to that point', async () => {
  const items = Array.from({ length: 90 }, (_, i) => ({ out: `n${i}`, own: i % 20 === 5 })), all = truth(items), o = { seed: seedOf(1), federationId: seedOf(FED) }, s = tab(), log = []; useRestorePoints(handedPoint(noteAt(80)));
  const w = await open(clientOf(items, { log }), s, seedOf(1)); assert.deepEqual([w.found.length, all.length], [1, 5]); await settle(); assert.equal(LOCK.readFromPoint(s, o.seed, o.federationId), 'read');
  log.length = 0; await LOCK.readWholeWallet(w, { ...o, storage: s }); assert.equal(log[0], 0, 'from the first item'); await settle(); assert.equal(LOCK.readFromPoint(s, o.seed, o.federationId), null, 'no button after it');
  assert.ok(pointIn(s).g > 0, 'the handed point stands no more in this tab');
});
test('#8375 the count is told for that seed; too few guardians: nothing is told', async () => {
  const invite = inviteForGuardians(seedOf(FED), Array.from({ length: 7 }, (_, i) => ({ peer: i, url: `wss://g${i}.example` }))), client = { guardians: async () => JSON.stringify({ guardians: 7, threshold: 5 }) }, seven = Array.from({ length: 7 }, () => ({ count: 50_000 }));
  const ask = async (list) => { const told = []; await tellBorn(client, { note: noteAt(), federation: toHex(seedOf(FED)), invite, tell: async (seed) => (born) => told.push([seed, born]), born: { WebSocketCtor: guardians(list), waitMs: 60, graceMs: 20 } }); return told; };
  assert.deepEqual(await ask(seven), [[toHex(seedOf(1)), { ask: 'born', federation: toHex(seedOf(FED)), n: 50_000 - BORN_MARGIN }]]); assert.deepEqual(await ask([null, null, null, null, null, ...seven.slice(5)]), []);
});
