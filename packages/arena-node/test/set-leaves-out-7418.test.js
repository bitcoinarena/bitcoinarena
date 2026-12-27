// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7418, #7657 (ruling 21027, an exception to #4418): WHAT A SET MAY LEAVE OUT OF WHAT THE THRESHOLD OF ITS PROPOSALS NAMES.
// A sell the ledger refuses on top of the set, and a cancel whose order is neither in the book nor in the set. Every other cancel and sell the
// threshold names is carried. Each seat names what it holds, and judges a missing one on its own certified book with the set applied.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { market, certifiedWith, B } from './order-batch-market-fixture.js';
import { wait } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { bookBatchId, YES, NO } from '../../arena-protocol/src/order-book.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const BOOK = { protocolVersion: 40, marketKind: 'book' };
const byId = (a, b) => (a.id < b.id ? -1 : 1);
const named = (m, d, k, ev) => d.orderBook.proposal(m.w.rid, k).events.includes(ev.id);
const nextK = () => Math.floor(testNow() / B) + 1;

for (const [version, keyBase] of [[40, 0x10], [41, 0x20], [42, 0x30]]) test(`version ${version}: one player's cancels and sells that cannot all stand stop no batch, three leaders in a row`, { timeout: 170000 }, async (t) => {
  const m = await market(keyBase, { protocolVersion: version, marketKind: 'book' });
  const { w, order, take, hold, unsold, sell, cancel, P, Q } = m;
  try {
    await t.test('four sells of a third, every three seats holding another three: the three lowest ids go in, every seat signs', async () => {
      const S = [1, 2, 3, 4].map((n) => sell(P, n, String(unsold(P) / 3n))).sort(byId), leaders = new Set();
      const plan = [[0, 1, 2], [0, 1, 2], [0, 1, 3], [0, 1, 3], [0, 2, 3], [0, 2, 3], [1, 2, 3]];
      for (let i = 0; i < 3; i++) {
        const O = await order(6 + i, YES, 5 + i);
        const r = await m.batch(() => { if (!i) w.nodes.forEach((d, n) => take({ kind: 'sell', body: S[plan[n][0]].body }, [d]) || take({ kind: 'sell', body: S[plan[n][1]].body }, [d]) || take({ kind: 'sell', body: S[plan[n][2]].body }, [d])); }, { avoid: [...leaders] });
        leaders.add(r.L);
        certifiedWith(r, i ? [] : S.slice(0, 3), [S[3]]);
        assert.equal(r.a.heldBy, 7);
        assert.deepEqual(r.a.orderIds, [toHex(O.eid)]);
      }
      assert.equal(w.nodes.filter((d) => named(m, d, nextK(), S[3])).length, 5, 'the sell left out is no longer named');
    });
    await t.test('a sell too large, and a sell beside the cancel of its entry, at every seat', async () => {
      const big = sell(P, 5, '9000000000000'), seller = await order(9, NO, 95), S = sell(seller, 6, '100', NO), C = cancel(seller);
      hold(big, w.nodes);
      certifiedWith(await m.batch(() => {}), [], [big]);
      assert.ok(unsold(seller, NO) > 0n, 'setup: the entry bought nothing');
      for (let i = 0; i < 3; i++) {
        const other = cancel(Q[i]);
        certifiedWith(await m.batch((L, o) => { if (!i) { take(S, w.nodes); take(C, w.nodes); } take(other, [L, ...o]); }), i ? [other] : [other, C], [S, big]);
      }
    });
  } finally { await w.close(); }
});

test('version 40: what each seat signs, and what it does not', { timeout: 170000 }, async (t) => {
  const m = await market(0x40, BOOK);
  const { w, order, take, hold, unsold, sell, cancel, P, Q } = m, rid = w.rid;
  // k's leader signs the set of `fields`, whatever it leaves out, with every seat's proposal
  const ask = async (setup) => {
    const k = nextK(), L = m.leaderOf(k), D = w.nodes.filter((d) => d !== L);
    const { orders = [], cancels = [], sells = [] } = await setup(D, k);
    skipTo((k + 1) * B + 5);
    const id = bookBatchId({ roundId: rid, k: BigInt(k), orderIds: [...orders.map((o) => toHex(o.eid)), ...cancels.map((c) => c.id), ...sells.map((s) => s.id)] });
    const record = { k: String(k), orders: orders.map((o) => toHex(o.eid)), cancels: cancels.map((c) => c.body), sells: sells.map((s) => s.body), leader: toHex(L.orderBook.round.pubkey),
      leaderSig: toHex(schnorr.sign(id, L.orderBook.round.identity.secret)),
      reports: w.nodes.map((d) => { const { seat, orders: o, events, signature } = d.orderBook.proposal(rid, k); return { seat, orders: o, events, signature }; }) };
    return { D, record, sign: (d, r = record) => d.orderBook.accept(rid, r) };
  };
  const refuses = (a) => { assert.equal(a.ok, false, 'the seat signed'); assert.match(a.why, /leaves out cancel or sell/); };
  const signs = (a) => assert.equal(a.ok, true, a.why);
  // each of `D` signs, and what they send each other certifies the batch at every seat: undecided it would hold the next one
  const allSign = async ({ D, record, sign }) => {
    for (const d of D) signs(sign(d));
    const open = () => w.nodes.filter((d) => d.orderBook.batchState(rid, Number(record.k)) !== 'CERTIFIED').length;
    for (let turn = 0; open(); turn++) { assert.ok(turn < 1500, `${open()} seats do not hold batch ${record.k} certified`); await wait(20); }
  };
  try {
    await t.test('a cancel of an order in the book is never missing', async () => {
      const C = cancel(Q[0]), S = sell(P, 1);
      const { D, sign } = await ask(() => { take(C, w.nodes); take(S, w.nodes); return { sells: [S] }; });
      for (const d of D) refuses(sign(d));
      certifiedWith(await m.batch(() => {}), [C, S]);
    });
    await t.test('nor of an order in the set, also when the set fills it', async () => {
      const O = await order(6, YES, 70), X = await order(7, NO, 60), C = cancel(O);
      const { D, record, sign } = await ask(() => { take(C, w.nodes); return { orders: [O, X] }; });
      assert.ok(D[0].orderBook.ledger(rid, record).positions.get(toHex(O.eid)).cost > 0n, 'setup: the set does not fill it');
      for (const d of D) refuses(sign(d));
      const r = await m.batch(() => {});
      certifiedWith(r, [C]);
      assert.equal(r.L.orderBook.ledger(rid).positions.get(toHex(O.eid)).cost, 0n);
    });
    await t.test('a sell is judged after the sells the set carries, not in the order of ids', async () => {
      const most = String(unsold(P) * 2n / 3n), [low, high] = [sell(P, 2, most), sell(P, 3, most)].sort(byId);
      await allSign(await ask(() => { hold(low, w.nodes); hold(high, w.nodes); return { sells: [high] }; }));
    });
    await t.test('one that still fits after them is never missing, and a book that cannot be read excuses nothing', async () => {
      const N = await order(8, YES, 60), M = await order(9, NO, 55);
      certifiedWith(await m.batch(() => {}), []);
      assert.ok(unsold(N) > 300n, 'setup: the entry holds too little');
      const [first, second] = [sell(N, 4), sell(N, 5)], big = sell(N, 6, '9000000000000');
      const { D, record, sign } = await ask(() => { take(first, w.nodes); take(second, w.nodes); return { sells: [first] }; });
      for (const d of D) refuses(sign(d));
      certifiedWith(await m.batch(() => {}), [first, second]);
      const two = await ask(() => { hold(big, w.nodes); return { cancels: [cancel(M)] , ...take(cancel(M), w.nodes) }; });
      const { ledger } = two.D[0].orderBook;
      two.D[0].orderBook.ledger = function (r, extra = null, o) { return extra ? ledger.call(this, r, extra, o) : { ok: false, why: 'not read' }; };
      refuses(two.sign(two.D[0]));
      delete two.D[0].orderBook.ledger;
      await allSign(two);
    });
    await t.test('a seat that never took the event judges it by what the leader hands over, read by its own fields', async () => {
      const big = sell(P, 7, '9000000000000'), C = cancel(Q[1]), S = sell(P, 8);
      const { D, record, sign } = await ask((others) => { hold(big, w.nodes.filter((d) => d !== others[0] && d !== others[1])); take(S, w.nodes); return { sells: [S] }; });
      const without = D[0], hand = (sells, cancels = []) => ({ ...record, reports: record.reports.map((p, i) => (i === 3 ? { ...p, left: [...cancels.map((body) => ({ kind: 'cancel', body })), ...sells.map((body) => ({ kind: 'sell', body }))] } : p)) });
      refuses(sign(without));
      refuses(sign(without, hand([{ ...big.body, sharesMsat: '9000000000001' }])));
      refuses(sign(without, hand([{ ...big.body, entry: big.body.entry.toUpperCase() }])));
      refuses(sign(without, hand([], [C.body])));
      signs(sign(without, hand([big.body])));
      signs(sign(D[2]));
      assert.equal((await m.batch(() => {})).a.ok, true);   // decides the hand-made one
      hold(big, w.nodes);
    });
    await t.test('a proposal that repeats an id, carried by an older leader: the id counts once', async () => {
      const [S, late] = [sell(P, 10), sell(P, 11)];
      const { D, record, sign } = await ask((others) => { take(S, w.nodes); take(late, others.slice(0, 2)); return { sells: [S] }; });
      const repeating = (n, ev) => ({ ...record, reports: record.reports.map((p, i) => { const { seat, orders, events, signature } = i === n ? m.resigned(w.nodes[i], { ...p, k: record.k }, { events: [...p.events, ev.id, ev.id, ev.id] }) : p; return { seat, orders, events, signature }; }) });
      signs(sign(D[0], repeating(w.nodes.indexOf(D[5]), late)));
      assert.equal((await m.batch(() => {})).a.ok, true);   // decides the hand-made one
    });
    await t.test('nothing is signed while the batch below is undecided, and once it is certified its orders\' cancels are owed', async () => {
      const O = await order(10, YES, 30), C = cancel(O), j = await m.undecided(() => {}), S = sell(P, 9);
      const { D, sign } = await ask(() => { take(C, w.nodes); take(S, w.nodes); return { sells: [S] }; });
      const d = D.find((x) => x !== j.L), cert = j.L.orderBook.certificates(rid).find((c) => Number(c.k) === j.k);
      assert.match(sign(d).why, /leaves out cancel or sell|is not decided at this seat/);
      const before = sign(d);
      assert.equal(before.ok, false);
      assert.match(before.why, /is not decided at this seat/);
      assert.equal(d.orderBook.certify(rid, { record: cert.record, sigs: cert.sigs }).ok, true);
      refuses(sign(d));
      j.heard();
    });
  } finally { await w.close(); }
});

test('version 40: a cancel before the cutoff, its order tradable after it', { timeout: 170000 }, async () => {
  const m = await market(0x50, BOOK);
  const { w, order, take, sell, cancel, P } = m;
  try {
    const O = await order(6, YES, 70), C = cancel(O), all = sell(P, 1);
    const first = await m.batch((L, o) => {
      const k = nextK();
      for (const d of w.nodes) { d.orderBook.noteTradable(w.rid); d.orderBook.db.prepare('UPDATE market_orders SET received_ms = ? WHERE order_id = ?').run((k + 1) * B + 1, toHex(O.eid)); }
      take(C, [L, ...o]); take(all, [L, ...o]);
    });
    certifiedWith(first, [all], [C]);
    assert.equal(first.a.heldBy, 7);
    const X = await order(7, NO, 60);
    const second = await m.batch(() => {});
    certifiedWith(second, [C]);
    assert.deepEqual(second.a.orderIds, [O, X].map((x) => toHex(x.eid)).sort());
    const p = second.L.orderBook.ledger(w.rid).positions.get(toHex(O.eid));
    assert.deepEqual([p.cost, p.cancelled], [0n, true], 'the cancelled order was filled');
  } finally { await w.close(); }
});

test('version 40: older seats among the seven', { timeout: 170000 }, async (t) => {
  const m = await market(0x60, BOOK);
  const { w, take, hold, sell, P } = m, big = sell(P, 1, '9000000000000');
  hold(big, w.nodes);
  // an older seat answers no `mayLeaveOut` and refuses every set without an event the threshold names
  const older = (d) => { const { accept } = d.orderBook; d.orderBook.accept = function (rid, r, o) { return r.reports.some((p) => p.left) ? { ok: false, status: 409, why: 'leaves out' } : accept.call(this, rid, r, o); }; };
  try {
    for (const [n, ok] of [[2, true], [3, false]]) await t.test(`${n} older seats`, async () => {
      const S = sell(P, 10 + n);
      let old = [], posted = 0;
      const r = await m.batch((L, o) => {
        take(S, [L, ...o]); old = o.slice(0, n); old.forEach(older);
        const { fetcher } = L.orderBook;
        L.orderBook.fetcher = (u, x) => { if (/\/batch\?/.test(u)) posted++; return fetcher(u, x); };
        return { rewrite: new Map(old.map((d) => [d, ({ mayLeaveOut, ...p }) => p])), after: () => { L.orderBook.fetcher = fetcher; } };
      });
      for (const d of old) delete d.orderBook.accept;
      if (ok) { certifiedWith(r, [S], [big]); assert.equal(r.a.heldBy, 5); return; }
      assert.equal(r.a.ok, false);
      assert.match(r.a.why, /4 of the seats that answered sign such a set/);
      assert.ok(w.nodes.every((d) => d.orderBook.batchState(w.rid, r.k) === 'ABSENT'), 'a set too few would sign was signed');
    });
  } finally { await w.close(); }
});

test('version 40: a seat without its peers\' last batch is handed it when it owes a sell the set leaves out', { timeout: 170000 }, async () => {
  const m = await market(0x70, BOOK);
  const { w, take, hold, unsold, sell, cancel, P, Q } = m;
  try {
    const A = sell(P, 1, String(unsold(P) - 200n)), again = sell(P, 2, String(unsold(P) - 200n)), all = cancel(Q[0]);
    let behind = [];
    const j = await m.batch((L, o) => { behind = o.slice(0, 2); take(A, [L, ...o]);
      for (const d of behind) d.orderBook.certify = () => ({ ok: false, status: 409, why: 'not yet' });
      return { drop: behind.map((d) => [d, '/batch']) }; });
    certifiedWith(j, [A]);
    for (const d of behind) delete d.orderBook.certify;
    assert.ok(behind.every((d) => !m.carried(d, j.k)), 'setup: the two hold the batch');
    const r = await m.batch((L, o) => { hold(again, w.nodes); take(all, [L, ...o]);
      return { drop: o.filter((d) => !behind.includes(d)).slice(0, 2).map((d) => [d, '/batch']) }; }, { avoid: behind });
    certifiedWith(r, [all], [again]);   // two seats never got it: without both of these it has three signatures
    assert.equal(r.a.heldBy, 5);
    assert.ok(behind.every((d) => m.carried(d, j.k)));
  } finally { await w.close(); }
});

test('version 40: a proposal names each id once, as a string, and an older one hides no newer one', { timeout: 170000 }, async (t) => {
  const m = await market(0x80, BOOK);
  const { w, base, order, take, resigned, sell, P } = m, bad = w.nodes.slice(0, 2);
  try {
    for (const [seats, times] of [[2, 65000], [1, 125180]]) await t.test(`${seats} seats repeat one id ${times} times: three leaders in a row`, async () => {
      const leaders = new Set();
      for (let i = 0; i < 3; i++) {
        const id = toHex((await order(5 + 3 * seats + i, YES, 20 + i)).eid), repeat = (d) => (p) => resigned(d, p, { orders: [...p.orders, ...Array(times).fill(id)] });
        const r = await m.batch(() => ({ rewrite: new Map(bad.slice(0, seats).map((d) => [d, repeat(d)])) }), { avoid: [...bad, ...leaders] });
        leaders.add(r.L);
        certifiedWith(r, []);
        assert.deepEqual(r.a.orderIds, [id]);
      }
    });
    await t.test('an id in an array', async () => {
      const O = await order(6, YES, 50), all = sell(P, 41), id = toHex(O.eid);
      // not the leader of the batch before: what it says is not read then, and this batch is skipped once
      const r = await m.batch((L, o, k) => { take(all, [L, ...o]); const [a, b, c] = o.filter((d) => d !== m.leaderOf(k - 1)); return { rewrite: new Map([[a, []], [b, []], [c, [[id]]]].map(([d, orders]) => [d, (p) => resigned(d, p, { orders })])) }; });
      certifiedWith(r, [all]);
      assert.deepEqual(r.a.orderIds, []);
    });
    await t.test('two seats hand on what two others signed before the cutoff, and one names another\'s address as its own: what the five said is counted', async () => {
      const over = sell(P, 42, '9000000000000'), at = (L) => L.orderBook.peersFor(w.rid).map((b) => w.nodes.find((d) => base(d) === b));
      // not where one of the two leads the batch before: its leader answering for itself no more, that batch would be skipped
      const avoid = Array.from({ length: 7 }, (_, i) => nextK() + i).filter((k) => [0, 5].some((i) => at(m.leaderOf(k))[i] === m.leaderOf(k - 1))).map(m.leaderOf);
      const r = await m.batch(async (L) => {
        let k = nextK(); while (m.leaderOf(k) !== L) k++;
        const peers = at(L);
        // one is read before the seat it repeats, one after
        const early = [peers[4], peers[1]].map((d) => d.orderBook.proposal(w.rid, k));
        await order(7, YES, 51);
        m.hold(over, w.nodes);
        const { peerKeysOf } = L.orderBook;
        L.orderBook.peerKeysOf = (rid) => [{ url: base(peers[2]), key: toHex(peers[0].orderBook.round.pubkey) }, ...peerKeysOf(rid)];
        return { after: () => { L.orderBook.peerKeysOf = peerKeysOf; }, rewrite: new Map([peers[0], peers[5]].map((d, i) => [d, () => ({ ...early[i], cancels: [], sells: [], mayLeaveOut: undefined })])) };
      }, { avoid });
      certifiedWith(r, [], [over]);
      assert.equal(r.a.orderIds.length, 2);
    });
  } finally { await w.close(); }
});

test('below version 40: two seats hand on what two others signed, without its cancel and sell: both are carried', { timeout: 170000 }, async () => {
  const m = await market(0xb0, {});
  const { w, base, take, sell, cancel, P, Q } = m, bad = w.nodes.slice(0, 2), honest = w.nodes.slice(2);
  try {
    const C = cancel(Q[0]), S = sell(P, 1);
    const r = await m.batch((L) => {
      take(C, honest); take(S, honest);
      const last = L.orderBook.peersFor(w.rid).map((b) => w.nodes.find((d) => base(d) === b)).filter((d) => !bad.includes(d)).slice(-2);
      return { rewrite: new Map(bad.map((d, i) => [d, (p) => ({ ...last[i].orderBook.proposal(w.rid, Number(p.k)), cancels: [], sells: [] })])) };
    }, { avoid: [...bad, ...Array.from({ length: 7 }, (_, i) => nextK() + i).filter((k) => bad.includes(m.leaderOf(k - 1))).map(m.leaderOf)] });
    certifiedWith(r, [C, S]);
  } finally { await w.close(); }
});

test('version 40: a seat that missed a set and never took what it leaves out signs it late, and declines none shown without that', { timeout: 170000 }, async () => {
  const m = await market(0xc0, BOOK);
  const { w, order, hold, sell, P } = m;
  try {
    const big = sell(P, 1, '9000000000000');
    let away = [], silent = null;
    const j = await m.batch(async (L, o, k) => {
      // three get the set. The next leader is one of them; one of the others answers nothing, so one that never took the sell must sign
      const next = m.leaderOf(k + 1), rest = o.filter((d) => d !== next);
      away = rest.slice(3); silent = rest[2];
      hold(big, w.nodes.filter((d) => !away.includes(d)));
      await order(6, YES, 40);
      return { drop: [silent, ...away].map((d) => [d, '/batch']) };
    });
    assert.equal(j.a.heldBy, 4);
    const held = m.leaderOf(j.k + 1).orderBook, { record } = held.proposal(w.rid, j.k + 1).pending[0];
    const bare = { ...record, reports: record.reports.map(({ left, ...p }) => p) }, d = away[0].orderBook;
    assert.notDeepEqual(bare, record, 'setup: the set names nothing it leaves out');
    const asked = await d.voidAsk(w.rid, j.k, { ...held.voidAskFor(w.rid, j.k, record), record: bare, sigs: [] });
    assert.deepEqual([asked.ok, asked.notYet, d.batchState(w.rid, j.k)], [false, true, 'ABSENT'], asked.why);
    silent.orderBook.voidAsk = async () => ({ ok: false, why: 'silent' });
    skipTo((j.k + 2) * B + 20);
    const next = await held.lead(w.rid, j.k + 1);
    assert.deepEqual(next.decided.map((x) => [Number(x.k), x.state]), [[j.k, 'CERTIFIED']], next.why);
  } finally { await w.close(); }
});

test('the server names the seat at each address a leader asks, by the drawn committee and by the addresses kept for the round', { timeout: 170000 }, async () => {
  const { w } = await market(0xd0, BOOK);
  try {
    const [d, ...others] = w.nodes, at = (o) => `http://127.0.0.1:${o.port}`;
    const named = () => d.orderBook.peerKeysOf(w.rid).map((x) => `${x.key} ${x.url}`).sort(), asked = () => [...d.orderBook.peersFor(w.rid)].sort();
    assert.deepEqual(named(), others.map((o) => `${toHex(o.round.pubkey)} ${at(o)}`).sort());
    assert.deepEqual(asked(), others.map(at).sort());
    // no committee is read, and the last two seats keep one address
    const kept = w.nodes.map((o, i) => ({ node: toHex(o.round.pubkey), endpoint: `${at(w.nodes[Math.min(i, 5)]).replace('http', 'ws')}/` }));
    d.roster.committeeFor = () => ({ ok: false, why: 'no chain view' });
    d.round.roundPeers = () => kept;
    assert.deepEqual(named(), others.map((o, i) => `${toHex(o.round.pubkey)} ${at(others[Math.min(i, 4)])}`).sort());
    assert.deepEqual(asked(), others.slice(0, 5).map(at).sort());
  } finally { await w.close(); }
});

test('version 40: a seat names no more than a leader reads, those that stand first', { timeout: 170000 }, async (t) => {
  const m = await market(0x90, BOOK);
  const { w, hold, sell, P } = m;
  try {
    await t.test('more sells of one entry than the door takes, as after a void: all are carried in two batches', async () => {
      const over = Array.from({ length: 16 }, (_, i) => sell(P, 100 + i, '9000000000000')), S = Array.from({ length: 20 }, (_, i) => sell(P, i + 1));
      for (const e of [...over, ...S]) hold(e, w.nodes);
      const one = await m.batch(() => {}), two = await m.batch(() => {});
      certifiedWith(one, [], over);
      certifiedWith(two, [], over);
      assert.deepEqual([...one.carried, ...two.carried].sort(), S.map((s) => s.id).sort());
    });
    await t.test('sells of many entries', () => {
      const d = w.nodes[0], entries = Array.from({ length: 20 }, (_, i) => `${i}`.padStart(64, 'a'));
      const put = d.orderBook.db.prepare("INSERT INTO market_book_events (event_id, round_id, kind, entry_id, body, received_ms, batch) VALUES (?, ?, 'sell', ?, ?, ?, NULL)");
      entries.forEach((entry, i) => { for (let n = 0; n < 16; n++) put.run(`${i}x${n}`, Buffer.from(w.rid), entry, JSON.stringify({ ...sell(P, n).body, entry }), testNow() - 1000); });
      const S = sell(P, 50);
      hold(S, [d]);
      const p = d.orderBook.proposal(w.rid, nextK());
      assert.equal(p.sells.length, 256);
      assert.ok(p.events.includes(S.id), 'a sell that stands is kept out by those that do not');
      d.orderBook.db.prepare("DELETE FROM market_book_events WHERE event_id LIKE '%x%'").run();
    });
  } finally { await w.close(); }
});

for (const [version, keyBase] of [[39, 0xe0], [40, 0xe8]]) test(`version ${version}: four sells of all an entry holds, heard in another order at each seat, two seats silent: one is carried`, { timeout: 170000 }, async () => {
  const m = await market(keyBase, version === 40 ? BOOK : { protocolVersion: version });
  const { w, base, unsold, sell, P } = m;
  try {
    const S = [1, 2, 3, 4].map((n) => sell(P, n, String(unsold(P)))), post = (d, s) => fetch(`${base(d)}/sell?round=${toHex(w.rid)}`, { method: 'POST', body: JSON.stringify(s.body) });
    const r = await m.batch((L, o, k) => {
      w.nodes.forEach((d, i) => S.forEach((_, n) => m.take(S[(i + n) % 4], [d])));
      return { drop: o.filter((d) => d !== m.leaderOf(k - 1)).slice(0, 2).map((d) => [d, '/batch-proposal']) };
    });
    certifiedWith(r, []);
    assert.equal(r.carried.length, 1);
    assert.equal((await post(w.nodes[0], sell(P, 5))).status, 409, 'all of it rests in the book');
  } finally { await w.close(); }
});

test('version 40: the door takes no sell beyond what its entry has not yet offered', { timeout: 170000 }, async () => {
  const m = await market(0xa0, BOOK);
  const { w, base, order, take, hold, unsold, sell, P } = m;
  const post = async (d, s) => { const r = await fetch(`${base(d)}/sell?round=${toHex(w.rid)}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(s.body) }); return [r.status, await r.text()]; };
  try {
    const d = w.nodes[0], u = unsold(P);
    hold(sell(P, 1, '9000000000000'), [d]);   // one that cannot stand offers nothing
    assert.equal((await post(d, sell(P, 2, String(u - 100n))))[0], 201);
    const [status, why] = await post(d, sell(P, 3, String(u + 1n)));
    assert.equal(status, 409);
    assert.match(why, new RegExp(`has not ${u + 1n} msat of outcome 0 left to offer: it holds ${u} unsold`));
    certifiedWith(await m.batch(() => {}), []);
    assert.equal((await post(d, sell(P, 4, '101')))[0], 409, 'a sell resting in the book is offered');
    // newly filled shares: their batch is undecided at this seat
    const N = await order(6, YES, 65); await order(7, YES, 65); await order(8, NO, 65);
    certifiedWith(await m.batch(() => {}), []);
    const had = unsold(N);
    assert.ok(had > 0n, 'setup: the entry bought nothing');
    await order(9, NO, 65);
    const j = await m.undecided(() => {}), now = unsold(N, YES, j.L), S = sell(N, 5, String(now));
    assert.ok(now > had && unsold(N, YES, w.nodes.find((x) => x !== j.L)) === had, 'setup: nothing newly filled');
    certifiedWith(await m.batch((L, o) => { take(S, [L, ...o]); j.heard(); }), [S]);
  } finally { await w.close(); }
});
