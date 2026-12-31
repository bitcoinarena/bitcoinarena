// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHAT A SEAT HANDS ON, AND TO WHOM (kanban #1068).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEntryRelay, RELAY_HEADER, lookAtMembers, seatView } from '../src/entry-relay.js';

const stub = (doors) => {
  const asked = [];
  const fetcher = async (url, init = {}) => {
    const u = new URL(url), key = `${init.method || 'GET'} ${u.origin}${u.pathname}`;
    asked.push({ key, relayed: init.headers && init.headers[RELAY_HEADER] });
    const a = await doors(key);   // a promise: a seat that has not answered yet
    // a real Response: every peer answer is read through peer-body.js under a cap (kanban #1870, #1901)
    const status = a.status ?? a;
    return new Response([101, 204, 205, 304].includes(status) ? null : a.raw ?? JSON.stringify(a.body ?? null), { status });
  };
  return { asked, fetcher };
};
const settle = () => new Promise((r) => setTimeout(r, 60));
const relay = (fetcher, more = {}) => createEntryRelay({ peersOf: () => ['http://a/', 'http://b'], entryOf: () => new Uint8Array([1]), handoutOf: () => new Uint8Array([2]),
  locksOf: () => ({ stake: { s: 1 }, fee: { f: 1 } }), fetcher, log: () => {}, afterMs: 0, spreadMs: 0, lockAfterMs: 0, againMs: 5, ...more });

test('the handout then the entry go only to the seat that does not hold the entry, marked as a seat\'s copy', async () => {
  const { asked, fetcher } = stub((k) => (k === 'GET http://a/entry' ? 200 : k === 'GET http://b/entry' ? 404 : 201));
  relay(fetcher).entryTaken(new Uint8Array(32), 'ab'.repeat(32), Date.now() + 60000);
  await settle();
  assert.deepEqual(asked.filter((x) => x.key.startsWith('POST')).map((x) => [x.key, x.relayed]), [['POST http://b/handout', '1'], ['POST http://b/entry', '1']]);
  assert.ok(!asked.some((x) => x.key.startsWith('POST http://a')));
});

test('an entry is handed on once, and at once when entry close is near: the seats\' doors shut there', async () => {
  const { asked, fetcher } = stub((k) => (k.endsWith('/entry') && k.startsWith('GET') ? 404 : 201));
  const r = relay(fetcher, { afterMs: 10000 });
  r.entryTaken(new Uint8Array(32), 'cd'.repeat(32), Date.now() + 100);
  r.entryTaken(new Uint8Array(32), 'cd'.repeat(32), Date.now() + 100);
  await settle();
  assert.equal(asked.filter((x) => x.key === 'POST http://b/entry').length, 1);
});

test('only the lock a seat lacks is handed on, and a seat still without the entry is asked again', async () => {
  let tries = 0;
  const { asked, fetcher } = stub((k) => {
    if (k === 'GET http://a/order-locks') return { status: 200, body: { stake: { s: 1 }, fee: null } };
    if (k === 'GET http://b/order-locks') return 404;
    if (k === 'POST http://b/lock') return ++tries === 1 ? 404 : 201;
    return 201;
  });
  relay(fetcher).lockTaken(new Uint8Array(32), 'ef'.repeat(32));
  await settle();
  const posts = asked.filter((x) => x.key.startsWith('POST')).map((x) => x.key);
  assert.deepEqual(posts.filter((x) => x.includes('//a/')), ['POST http://a/fee-lock']);
  assert.equal(posts.filter((x) => x === 'POST http://b/lock').length, 2);
});

test('a seat that does not answer costs nothing: no throw, the other seat is still handed it', async () => {
  const { asked, fetcher } = stub((k) => { if (k.includes('//a/')) throw new Error('fetch failed'); return k.startsWith('GET') ? 404 : 201; });
  relay(fetcher).entryTaken(new Uint8Array(32), '12'.repeat(32), Date.now() + 60000);
  await settle();
  assert.ok(asked.some((x) => x.key === 'POST http://b/entry'));
});

// kanban #7860: a seat that missed a lock once is sent it at a later try
const quiet = async (asked) => { let n; do { n = asked.length; await settle(); } while (asked.length !== n); };
// seat a holds both locks; `b(door, nth)` answers seat b, which else holds none and takes each
const handOn = async (b, closeMs = null) => {
  const n = {}, order = [];
  const { asked, fetcher } = stub((k) => {
    if (k.includes('//a/')) return { status: 200, body: { stake: { s: 1 }, fee: { f: 1 } } };
    const door = k.replace('http://b/', '');
    order.push(door);
    n[door] = (n[door] || 0) + 1;
    return b(door, n[door]) ?? (door === 'GET order-locks' ? 404 : 201);
  });
  relay(fetcher).lockTaken(new Uint8Array(32), '34'.repeat(32), closeMs);
  await quiet(asked);
  return { gets: n['GET order-locks'] || 0, lock: n['POST lock'] || 0, fee: n['POST fee-lock'] || 0, order };
};
const cut = () => { throw new Error('fetch failed'); };
const sent = ({ lock, fee }) => ({ lock, fee });

for (const [name, answer] of [['cuts the line', cut], ['answers 503', () => 503], ['answers 429', () => 429], ['answers what cannot be read', () => ({ status: 200, raw: '{"stake":' })]]) {
  test(`a seat that ${name} once when asked what it holds is asked again and gets both locks`, async () => {
    const got = await handOn((door, nth) => (door === 'GET order-locks' && nth === 1 ? answer() : undefined));
    assert.deepEqual(sent(got), { lock: 1, fee: 1 });
    assert.equal(got.gets, 2);
  });
}

test('a stake lock whose post gets no answer is sent again, and the fee lock goes in the same try', async () => {
  const got = await handOn((door, nth) => (door === 'POST lock' && nth === 1 ? cut() : undefined));
  assert.deepEqual(got.order, ['GET order-locks', 'POST lock', 'POST fee-lock', 'GET order-locks', 'POST lock']);
});

for (const status of [503, 409, 408, 425, 429]) {
  test(`a fee lock answered ${status} once is sent again, the stake lock that was taken is not`, async () => {
    const got = await handOn((door, nth) => (door === 'POST fee-lock' && nth === 1 ? status : undefined));
    assert.deepEqual(sent(got), { lock: 1, fee: 2 });
  });
}

test('a lock the seat cannot read (400) is not sent again, also while the other lock is', async () => {
  const got = await handOn((door, nth) => (door === 'POST lock' ? 400 : door === 'POST fee-lock' && nth < 3 ? 404 : undefined));
  assert.equal(got.gets, 2, 'a later try ran');
  assert.equal(got.lock, 1);
});

test('a lock that was taken is not sent again in a later try', async () => {
  const got = await handOn((door, nth) => (door === 'POST fee-lock' && nth < 3 ? 404 : undefined));
  assert.equal(got.gets, 2, 'a later try ran');
  assert.deepEqual(sent(got), { lock: 1, fee: 3 });
});

test('a seat that never answers, or never takes, is left after the tries: 3, or 8 before a close', async () => {
  const passed = Date.now() - 1000;                        // a close behind us: the pause stays againMs
  assert.equal((await handOn(cut)).gets, 3);
  assert.equal((await handOn(cut, passed)).gets, 8);
  assert.deepEqual(sent(await handOn((door) => (door.startsWith('POST') ? cut() : undefined))), { lock: 3, fee: 3 });
  assert.deepEqual(sent(await handOn((door) => (door.startsWith('POST') ? 409 : undefined), passed)), { lock: 8, fee: 8 });
});

test('a seat that does not answer holds no other seat\'s next try back', async () => {
  let n = 0, release;
  const silent = new Promise((r) => { release = r; });
  const { asked, fetcher } = stub((k) => {
    if (k.includes('//a/')) return silent;
    if (k === 'POST http://b/lock') return ++n < 3 ? 404 : 201;
    return k.startsWith('GET') ? 404 : 201;
  });
  relay(fetcher).lockTaken(new Uint8Array(32), '56'.repeat(32));
  await quiet(asked);
  const whileSilent = n;
  release(200);                                            // and it ends
  await quiet(asked);
  assert.equal(whileSilent, 3, 'the second try of seat b ran while seat a had not answered');
});

// WHO IS IN THE ROUND (kanban #1071, §17): seven seats, this one and six peers, 5 of 7
const E = 'e1'.repeat(32), F = 'f2'.repeat(32);
const look = (views, { held = [], take = async () => ({ ok: true }), players = 2, certified = null } = {}) => {
  const voided = [], asked = [];
  return lookAtMembers({ roundId: new Uint8Array(32), roundHex: '00'.repeat(32), peers: views.map((_, i) => `http://p${i}`), slots: 7, needed: 5, players, held: new Set(held),
    viewOf: async (base) => { const v = views[Number(base.slice(8))]; if (!v) throw new Error('down'); return new Set(v); }, certified: certified && new Set(certified),
    take: async (r, e, from) => { asked.push({ e, from }); return take(r, e, from); }, voidEntry: async (r, e) => { voided.push(e); } }).then((got) => ({ ...got, voidedHere: voided, asked }));
};

test('a seat short of an entry asks only the peers that hold it, and waits until it is taken', async () => {
  const got = await look([[E, F], [E, F], [E, F], [E, F], [E, F], null], { held: [E], take: async () => ({ ok: false, why: '4 of 5 seats signed a result naming it' }) });
  assert.match(got.wait, /4 of 5/);
  assert.deepEqual(got.asked, [{ e: F, from: ['http://p0', 'http://p1', 'http://p2', 'http://p3', 'http://p4'] }]);
  assert.deepEqual(got.voidedHere, []);
  assert.equal((await look([[E, F], [E, F], [E, F], [E, F], [E, F], null], { held: [E] })).wait, null);
});

test('an entry three seats lack can never reach five: void where held, not taken where lacked, and silent seats do not count as lacking', async () => {
  const lacks = await look([[E, F], [E, F], [E, F], [E], [E], [E]], { held: [E, F] });
  assert.deepEqual(lacks.voidedHere, [F]);
  assert.equal(lacks.wait, null);
  const short = await look([[E, F], [E, F], [E, F], [E, F], [E], [E]], { held: [E] });
  assert.deepEqual(short.asked, []);
  assert.equal(short.wait, null);
  const silent = await look([[E, F], [E, F], [E], null, null, null], { held: [E, F] });
  assert.deepEqual(silent.voidedHere, []);
});

// kanban #6703: the certificate names the round's players; an entry outside it that this seat cannot take holds nothing up
test('with a certified lock set a seat waits for a certified entry it cannot take, and for no other', async () => {
  const G = 'a3'.repeat(32), five = [[E, F, G], [E, F, G], [E, F, G], [E, F, G], [E, F, G], null];
  const refuse = async () => ({ ok: false, why: 'its share does not open' });
  const outside = await look(five, { held: [E, F], certified: [E, F], take: refuse });
  assert.deepEqual(outside.asked.map((a) => a.e), [G], 'it is still asked for');
  assert.equal(outside.wait, null);
  assert.deepEqual(outside.voidedHere, []);
  const named = await look(five, { held: [E], certified: [E, F], take: async (r, e) => (e === F ? { ok: false, why: 'not handed over' } : { ok: false, why: 'its share does not open' }) });
  assert.match(named.wait, /^f2f2.*not handed over$/, 'the certified one alone');
  assert.match((await look(five, { held: [E, F], take: refuse })).wait, /share does not open/, 'with no certificate every entry that can reach the threshold is waited for');
});

test('a seat alone with an entry signs nothing while too few seats answered to rule another out; three answers rule it out', async () => {
  assert.match((await look([[E], null, null, null, null, null], { held: [E] })).wait, /2 of 7 seats answered/);
  assert.equal((await look([[E], [E], null, null, null, null], { held: [E] })).wait, null);
  assert.equal((await look([null, null, null, null, null, null], { held: [] })).wait, null, 'a seat holding nothing has nothing to wait for');
});

test('a peer\'s view is a list of entries; a peer that holds no such round holds none of it, and one that fails did not answer', async () => {
  const fetcher = async (url) => (url.includes('//gone') ? { status: 404, ok: false } : url.includes('//bad') ? { status: 503, ok: false } : new Response(JSON.stringify({ players: [{ entry: E }] }), { status: 200 }));
  const view = seatView(fetcher);
  assert.deepEqual([...(await view('http://here', 'ab'))], [E]);
  assert.equal((await view('http://gone', 'ab')).size, 0);
  await assert.rejects(view('http://bad', 'ab'));
});

// kanban #6087: an order's entry goes on before the close, its locks only after it
const orderSeats = () => {
  const seen = [];   // [method and url, ms]
  const has = new Set();   // seats that took the entry
  const { fetcher } = stub((k) => {
    seen.push([k, Date.now()]);
    if (k === 'GET http://a/entry') return 200;
    if (k === 'GET http://b/entry') return has.has('b') ? 200 : 404;
    if (k === 'POST http://b/entry') { has.add('b'); return 201; }
    if (k.endsWith('/order-locks')) return k.includes('//a/') ? { status: 200, body: { stake: { s: 1 }, fee: { f: 1 } } } : { status: 200, body: { stake: null, fee: null } };
    return 201;
  });
  const posts = (re) => seen.filter(([k]) => k.startsWith('POST') && re.test(k));
  return { seen, fetcher, posts, locks: () => posts(/lock$/) };
};

test('an order goes to a seat without its entry before the close with no lock, and its locks after the close, once', async () => {
  const s = orderSeats(), r = relay(s.fetcher, { orderLockAfterMs: 120, orderSpreadMs: 0 }), close = Date.now() + 400;
  r.orderTaken(new Uint8Array(32), '56'.repeat(32), close);
  r.orderTaken(new Uint8Array(32), '56'.repeat(32), close);
  await settle();
  assert.deepEqual(s.posts(/./).map(([k]) => k), ['POST http://b/handout', 'POST http://b/entry']);
  await new Promise((done) => setTimeout(done, 700));
  assert.deepEqual(s.locks().map(([k]) => k).sort(), ['POST http://b/fee-lock', 'POST http://b/lock']);
  for (const [k, at] of s.locks()) assert.ok(at >= close + 110, `${k} ${at - close} ms after the close`);
  r.orderTaken(new Uint8Array(32), '56'.repeat(32), close);
  await new Promise((done) => setTimeout(done, 100));
  assert.equal(s.posts(/\/entry$/).length, 1);
  assert.equal(s.locks().length, 2);
});

test('an order taken after its close hands on only its locks', async () => {
  const s = orderSeats();
  relay(s.fetcher, { orderLockAfterMs: 0, orderSpreadMs: 0 }).orderTaken(new Uint8Array(32), '78'.repeat(32), Date.now() - 1000);
  await settle();
  assert.ok(!s.seen.some(([k]) => k.endsWith('/entry') && k.startsWith('GET')));
  assert.equal(s.locks().length, 2);
});

test('an order\'s entry is tried up to three times at a seat, never after the close', async () => {
  let n = 0;
  const { fetcher } = stub((k) => { if (k === 'GET http://b/entry') { n++; throw new Error('fetch failed'); } return k.endsWith('/entry') ? 200 : { status: 200, body: {} }; });
  relay(fetcher, { orderLockAfterMs: 60000 }).orderTaken(new Uint8Array(32), '9a'.repeat(32), Date.now() + 60000);
  await new Promise((done) => setTimeout(done, 200));
  assert.equal(n, 3);
  n = 0;
  let now = 1000;
  const late = stub((k) => { if (k === 'GET http://b/entry') { n++; now = 5000; throw new Error('fetch failed'); } return 200; });
  relay(late.fetcher, { orderLockAfterMs: 60000, nowMs: () => now }).orderTaken(new Uint8Array(32), 'bc'.repeat(32), 4000);
  await new Promise((done) => setTimeout(done, 200));
  assert.equal(n, 1);
});

test('control: a plain pick\'s locks go with its entry, before the close', async () => {
  const s = orderSeats();
  relay(s.fetcher).entryTaken(new Uint8Array(32), 'de'.repeat(32), Date.now() + 60000);
  await settle();
  assert.equal(s.locks().length, 2);
});

// kanban #6087: an order's pass after its close. A close behind us and no wait after it: the pass runs at once
const orderPass = async (b, n = 1) => {
  const count = {}, posts = [];
  const { asked, fetcher } = stub((k) => {
    if (k.includes('//a/')) return { status: 200, body: { stake: { s: 1 }, fee: { f: 1 } } };
    const door = k.replace('http://b/', '');
    count[door] = (count[door] || 0) + 1;
    if (door.startsWith('POST')) posts.push(door.replace('POST ', ''));
    return b(door, count[door]) ?? (door === 'GET order-locks' ? 404 : 201);
  });
  const r = relay(fetcher, { orderLockAfterMs: 0, orderSpreadMs: 0, orderAgainMs: 30 });
  for (let i = 0; i < n; i++) r.orderTaken(new Uint8Array(32), '78'.repeat(32), Date.now() - 1000);
  let seen; do { seen = asked.length; await new Promise((x) => setTimeout(x, 150)); } while (asked.length !== seen);
  return { posts, gets: count['GET order-locks'] || 0 };
};

test('#6087: an order\'s fee lock goes first, and the stake only once the fee is there', async () => {
  const { posts } = await orderPass((door, nth) => (door === 'POST fee-lock' && nth === 1 ? 503 : undefined));
  assert.deepEqual(posts, ['fee-lock', 'fee-lock', 'lock']);
});

test('#6087: a fee lock refused for good (400) does not hold the stake back', async () => {
  const { posts, gets } = await orderPass((door) => (door === 'POST fee-lock' ? 400 : undefined));
  assert.deepEqual(posts, ['fee-lock', 'lock']);
  assert.equal(gets, 1);
});

test('#6087: a seat still short after the tries is come back to once; a fee refused to the end lets the stake go then', async () => {
  const { posts, gets } = await orderPass((door) => (door === 'POST fee-lock' ? 409 : undefined));
  assert.deepEqual(posts, [...Array(6).fill('fee-lock'), 'lock']);
  assert.equal(gets, 6);
});

test('#6087: a seat that answers nothing is asked 3 times, once more 3 times, and no more', async () => {
  const { posts, gets } = await orderPass(() => 503);
  assert.equal(gets, 6);
  assert.deepEqual(posts, []);
});

test('#6087: 2,000 orders of one round stand in one line: at most 8 passes at a time, all done', { timeout: 60000 }, async () => {
  let open = 0, peak = 0, asks = 0;
  const done = new Set();
  const fetcher = async (url) => { asks++; open++; peak = Math.max(peak, open); done.add(new URL(url).searchParams.get('entry')); await new Promise((r) => setTimeout(r, 3)); open--; return new Response('{"stake":{"a":1},"fee":{"a":1}}', { status: 200 }); };
  const r = createEntryRelay({ peersOf: () => [1, 2, 3, 4, 5, 6].map((i) => `http://s${i}`), entryOf: () => null, handoutOf: () => null,
    locksOf: () => ({ stake: { a: 1 }, fee: { a: 1 } }), fetcher, log: () => {}, orderLockAfterMs: 0, orderSpreadMs: 100 });
  for (let i = 0; i < 2000; i++) r.orderTaken('r', i.toString(16).padStart(64, '0'), Date.now() - 1000);
  const end = Date.now() + 45000;
  while ((asks < 12000 || open) && Date.now() < end) await new Promise((x) => setTimeout(x, 50));
  assert.equal(asks, 12000);
  assert.equal(done.size, 2000);
  assert.ok(peak <= 8 * 6, `asks open at once: ${peak}`);
});

test('#6087: the passes of orders that closed together start spread out, not all at once', async () => {
  const started = new Set();
  const fetcher = async (url) => { started.add(new URL(url).searchParams.get('entry')); return new Response('{"stake":{"a":1},"fee":{"a":1}}', { status: 200 }); };
  const r = createEntryRelay({ peersOf: () => ['http://s'], entryOf: () => null, handoutOf: () => null,
    locksOf: () => ({ stake: { a: 1 }, fee: { a: 1 } }), fetcher, log: () => {}, orderLockAfterMs: 0, orderSpreadMs: 4000 });
  for (let i = 0; i < 40; i++) r.orderTaken('r', i.toString(16).padStart(64, '0'), Date.now() - 1000);
  await new Promise((x) => setTimeout(x, 1000));
  assert.ok(started.size > 0 && started.size < 40, `started within a quarter of the spread: ${started.size} of 40`);
});

const orderRun = async (peersAt) => {
  let asks = 0, looks = 0; const posts = [];
  const fetcher = async (u, o = {}) => { asks++; if (o.method === 'POST') { posts.push(String(u)); return new Response('ok', { status: 201 }); } return new Response(JSON.stringify({ stake: null, fee: null }), { status: 200 }); };
  const r = createEntryRelay({ peersOf: () => (++looks >= peersAt ? ['http://p1'] : []), entryOf: () => new Uint8Array(4), handoutOf: () => null,
    locksOf: () => ({ stake: { a: 1 }, fee: { a: 2 } }), fetcher, log: () => {}, afterMs: 0, spreadMs: 0, againMs: 5, orderLockAfterMs: 0, orderSpreadMs: 0, orderAgainMs: 50 });
  const close = Date.now() - 1000;
  r.orderTaken('r', 'aa'.repeat(32), close); await new Promise((g) => setTimeout(g, 400));
  r.orderTaken('r', 'aa'.repeat(32), close); await new Promise((g) => setTimeout(g, 400));
  return { asks, looks, posts: posts.length };
};
test('kanban #6087 control: peers known at once, both locks are posted', async () => { const x = await orderRun(1); assert.ok(x.posts >= 2); });
test('kanban #6087: no peers known at the first look: the order is come back to', async () => { const x = await orderRun(2); assert.ok(x.posts >= 2, JSON.stringify(x)); });
