// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #8110
import test from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { askPocketTicket } from '../src/wallet-frame.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { openStore } from '../../arena-node/src/store.js';
import { Round } from '../../arena-node/src/round.js';
import { pocketTicketAsk } from '../../arena-node/src/pocket-door.js';
import { contractFor } from '../../arena-node/test/window-fixture.js';

// loaded per case, so that each one is red or green by itself
const R = await import('../src/second-route.js').catch(() => ({}));

const A = 'a.example', B = 'b.example', PAGE = 'https://login.example/wallet.html';
const sock = (host, n) => `wss://${host}/guardian-${n}/v1?k=${n}`;
const seven = () => Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map((n) => [`${A}/guardian-${n}`, B]));

// the fake network: at host A the 21st open socket of one address errors before open, host B takes all
function net() {
  const made = []; let atA = 0;
  class Real {
    constructor(...a) { this.url = String(a[0]); this.args = a; this.on = {}; this.opened = false; made.push(this); }
    addEventListener(t, f) { (this.on[t] ||= []).push(f); }
    close() { this.closedHere = true; }
    send(d) { (this.sent ||= []).push(d); }
    fire(t) { if (t === 'open') this.opened = true; for (const f of this.on[t] || []) f({ type: t }); }
  }
  const answer = (w) => { if (new URL(w.url).hostname === A && atA >= 20) return w.fire('error'); if (new URL(w.url).hostname === A) atA++; w.fire('open'); };
  return { Real, made, answer };
}
const storageOf = (kept = {}) => { const m = new Map(Object.entries(kept)); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), m }; };
const answerOf = (alt) => ({ ok: true, json: async () => ({ testnet: { alt } }) });
const never = () => new Promise(() => {});
const turns = () => new Promise((r) => setImmediate(r));
const fakeTimer = () => { const set = []; return { set, setTimeout: (f, ms) => { set.push({ f, ms }); return set.length; } }; };
const framed = ({ kept, fetch = never, storage = storageOf(kept), href = PAGE } = {}) => {
  const n = net(), t = fakeTimer(), scope = { WebSocket: n.Real }, asked = [];
  const f = R.frameRoutes({ scope, href, storage, fetch: (...a) => { asked.push(a); return fetch(...a); }, setTimeout: t.setTimeout, clearTimeout: () => {} });
  return { n, t, scope, asked, storage, f, open: (url) => new scope.WebSocket(url) };
};
const done = (p) => { const s = { done: false }; p.then(() => { s.done = true; }); return s; };

test('1 the frame as today (no routes): of 24 sockets to A 20 open and 4 fail', () => {
  const n = net(), W = R.routedSocket(n.Real, R.secondRoute());
  for (let i = 0; i < 24; i++) n.answer(new W(sock(A, 1 + (i % 7))));
  assert.equal(n.made.filter((w) => w.opened).length, 20);
  assert.equal(n.made.filter((w) => !w.opened).length, 4);
  assert.deepEqual(n.made.map((w) => w.url), [...Array(24)].map((_, i) => sock(A, 1 + (i % 7))), 'urls untouched');
  assert.ok(n.made.every((w) => w.args.length === 1), 'no protocols passed when none given');
  const own = new URL(sock(A, 1)); new W(own); assert.equal(R.secondRoute().routed(own).url, own, 'no route: the very same url');
  new W(sock(A, 1), ['p']); assert.deepEqual(n.made.at(-1).args[1], ['p']);
});

test('2 seven guardians with a second route: 21 sockets all go to B with path, query and wss unchanged, all open', () => {
  const n = net(), route = R.secondRoute(); route.add(seven());
  const W = R.routedSocket(n.Real, route);
  for (let g = 1; g <= 7; g++) for (let i = 0; i < 3; i++) n.answer(new W(sock(A, g)));
  assert.equal(n.made.length, 21);
  assert.deepEqual(n.made.map((w) => w.url), [1, 2, 3, 4, 5, 6, 7].flatMap((g) => [sock(B, g), sock(B, g), sock(B, g)]));
  assert.ok(n.made.every((w) => w.opened));
});

test('2 a route of the whole host, and the route of a path first', () => {
  const route = R.secondRoute(); route.add({ [A]: B, [`${A}/guardian-2`]: 'c.example' });
  assert.deepEqual(route.routed(sock(A, 1)), { url: sock(B, 1), key: `${A}/guardian-1`, over: true });   // `over`: the way taken, for the turn
  assert.deepEqual(route.routed(sock(A, 2)), { url: sock('c.example', 2), key: `${A}/guardian-2`, over: true });
  assert.deepEqual(route.routed('not a url'), { url: 'not a url', key: null });
});

test('3 the turn: B refuses before the open, the next socket of that key goes to A, another key still to B', () => {
  const n = net(), route = R.secondRoute(); route.add(seven());
  const W = R.routedSocket(n.Real, route), url = (w) => w.url;
  const first = new W(sock(A, 1)); first.fire('error'); first.fire('error');   // two errors of one socket turn once
  assert.equal(url(new W(sock(A, 1))), sock(A, 1));
  assert.equal(url(new W(sock(A, 2))), sock(B, 2));
  const back = n.made.at(-2); back.fire('open'); back.fire('error');   // an error after the open turns nothing
  assert.equal(url(new W(sock(A, 1))), sock(A, 1));
  n.made.at(-1).fire('error'); assert.equal(url(new W(sock(A, 1))), sock(B, 1), 'and back again');
});

test('3 sockets of one key that fail together at B turn the way once: the next goes to A, not there and back', () => {
  const n = net(), route = R.secondRoute(); route.add(seven());
  const W = R.routedSocket(n.Real, route);
  const two = [new W(sock(A, 1)), new W(sock(A, 1))];   // a client opens its sets at once: both over B
  for (const w of two) assert.equal(w.url, sock(B, 1));
  for (const w of two) w.fire('error');
  assert.equal(new W(sock(A, 1)).url, sock(A, 1));
  const three = [new W(sock(A, 1)), new W(sock(A, 1)), new W(sock(A, 1))];   // and the same at A
  for (const w of three) w.fire('error');
  assert.equal(new W(sock(A, 1)).url, sock(B, 1));
});

test('3 a second host that opens and then closes without a word turns the way; a close after an answer and our own close do not', () => {
  const n = net(), route = R.secondRoute(); route.add(seven());
  const W = R.routedSocket(n.Real, route);
  const mute = new W(sock(A, 1)); mute.fire('open'); mute.fire('close'); mute.fire('close');
  assert.equal(new W(sock(A, 1)).url, sock(A, 1), 'the handshake alone is no working route');
  route.turned(`${A}/guardian-1`);   // back over B
  const spoke = new W(sock(A, 1)); spoke.fire('open'); spoke.fire('message'); spoke.fire('close');
  assert.equal(new W(sock(A, 1)).url, sock(B, 1));
  const ours = new W(sock(A, 1)); ours.fire('open'); ours.close(); ours.fire('close');
  assert.equal(ours.closedHere, true, 'the close reaches the socket');
  assert.equal(new W(sock(A, 1)).url, sock(B, 1));
});

test('3 a second host that takes the socket and stays silent: 20 s after the first request the way turns; an answer in time keeps it; our own close says nothing', () => {
  const n = net(), route = R.secondRoute(), t = fakeTimer(); route.add(seven());
  const W = R.routedSocket(n.Real, route, { setTimeout: t.setTimeout, clearTimeout: () => {} });
  const fire = (i) => t.set[i].f();
  const mute = new W(sock(A, 1)); mute.fire('open'); mute.send('{"id":1}'); mute.send('{"id":2}');
  assert.deepEqual(mute.sent, ['{"id":1}', '{"id":2}'], 'the requests reach the socket');
  assert.deepEqual(t.set.map((e) => e.ms), [20000, 20000], 'one watch for the handshake, one from the first request');
  fire(0);   // the handshake's watch: it had opened
  assert.equal(new W(sock(A, 1)).url, sock(B, 1), 'not before the 20 s');
  fire(1);
  assert.equal(new W(sock(A, 1)).url, sock(A, 1), 'the next set of sockets goes the first way');
  route.turned(`${A}/guardian-1`);   // back over B
  const at = t.set.length, well = new W(sock(A, 1)); well.fire('open'); well.send('{"id":1}'); well.fire('message'); fire(at); fire(at + 1);
  assert.equal(new W(sock(A, 1)).url, sock(B, 1), 'it answered in time');
  const gone = new W(sock(A, 1)); gone.fire('open'); gone.send('{"id":1}'); gone.close(); gone.fire('close');
  assert.equal(new W(sock(A, 1)).url, sock(B, 1), 'asked and closed by us before a word, as a question to all guardians that ends at the majority does: no word on the host');
  const before = t.set.length, direct = new W('wss://other.example/x'); direct.send('{"id":1}');
  assert.equal(t.set.length, before, 'a socket without a route is not watched');
});

test('3 a second host that never completes the handshake: after 20 s the way turns', () => {
  const n = net(), route = R.secondRoute(), t = fakeTimer(); route.add(seven());
  const W = R.routedSocket(n.Real, route, { setTimeout: t.setTimeout, clearTimeout: () => {} });
  const hung = new W(sock(A, 1));
  assert.equal(hung.url, sock(B, 1)); assert.deepEqual(t.set.map((e) => e.ms), [20000]);
  t.set[0].f();
  assert.equal(new W(sock(A, 1)).url, sock(A, 1));
});

test('4 a second host without a dot, or the address 0.0.0.0, is not taken', () => {
  const route = R.secondRoute();
  route.add({ [`${A}/guardian-1`]: 'intranet', [`${A}/guardian-2`]: '0.0.0.0', [`${A}/guardian-3`]: B, [`${A}/guardian-4`]: 'intranet:8443' });
  assert.deepEqual(route.all(), { [`${A}/guardian-3`]: B });
});

test('3 a private own host: from a public page always over the second host, from a private page it turns', () => {
  const own = 'wss://seat.tail.ts.net/guardian-1', alt = `wss://${B}/guardian-1`;
  const pub = R.secondRoute(); pub.add({ 'seat.tail.ts.net/guardian-1': B });
  assert.equal(pub.routed(own).url, alt); pub.turned('seat.tail.ts.net/guardian-1'); assert.equal(pub.routed(own).url, alt);
  const priv = R.secondRoute({ pagePrivate: true }); priv.add({ 'seat.tail.ts.net/guardian-1': B });
  assert.equal(priv.routed(own).url, alt); priv.turned('seat.tail.ts.net/guardian-1'); assert.equal(priv.routed(own).url, own);
});

test('4 add ignores what is not a public host: path, @, private, long key, the 257th entry, a string, null', () => {
  const route = R.secondRoute(), bad = ['b.example/x', 'u@b.example', 'wss://b.example', '', 'x.ts.net', 'x.ts.net:443', 'x.ts.net.', '10.0.0.1', '10.0.0.1:80', 'localhost', 'localhost:8080', '127.0.0.1', '192.168.1.1', '2130706433', '0x7f.0.0.1', 7, null, { a: 1 }];
  for (const [i, v] of bad.entries()) route.add({ [`${A}/${i}`]: v });
  route.add({ ['k'.repeat(300)]: B }); route.add('a.example'); route.add(null); route.add(undefined); route.add([B]); route.add(5);
  assert.deepEqual(route.all(), {});
  route.add({ [`${A}/ok`]: 'B.example:8443', ['k'.repeat(255)]: B });
  assert.deepEqual(Object.keys(route.all()), [`${A}/ok`, 'k'.repeat(255)]);
  const full = R.secondRoute(); full.add(Object.fromEntries([...Array(257)].map((_, i) => [`${A}/${i}`, B])));
  assert.equal(Object.keys(full.all()).length, 256); assert.equal(full.all()[`${A}/256`], undefined);
  full.add({ [`${A}/0`]: 'c.example' }); assert.equal(full.all()[`${A}/0`], 'c.example', 'a key that is there is still updated');
  assert.equal(R.secondRoute().routed('wss://constructor/x').key, null);
});

test('5 the stored map is used before the fetch answers; ready() waits no longer than waitMs for a fetch that never answers', async () => {
  const x = framed({ kept: { 'arena.frame.routes': JSON.stringify(seven()) } });
  assert.notEqual(x.scope.WebSocket, x.n.Real);
  assert.equal(x.open(sock(A, 3)).url, sock(B, 3));
  assert.equal(x.asked.length, 1); assert.deepEqual(x.asked[0], ['https://login.example/daily.json', { cache: 'no-store' }]);
  const s = done(x.f.ready()); await turns(); assert.equal(s.done, false);
  assert.deepEqual(x.t.set.map((e) => e.ms), [1500, 20000], 'the wait for the file, and the watch of the one socket'); x.t.set[0].f(); await turns(); assert.equal(s.done, true);
  await x.f.ready(); assert.equal(x.asked.length, 1, 'one fetch');
});

test('5 ready() resolves after the fetch, and the answer is written to the storage key', async () => {
  const x = framed({ kept: { 'arena.frame.routes': JSON.stringify({ [`${A}/guardian-1`]: B }) }, fetch: async () => answerOf({ [`${A}/guardian-2`]: B, [`${A}/guardian-3`]: 'x.ts.net' }) });
  await x.f.ready();   // the fake timer is never fired
  assert.deepEqual(JSON.parse(x.storage.m.get('arena.frame.routes')), { [`${A}/guardian-2`]: B }, 'what the file names now, not what was kept');
  assert.equal(x.open(sock(A, 2)).url, sock(B, 2));
});

test('5 what daily.json names now replaces what was kept; an answer without routes clears them, a failed read keeps them', async () => {
  const kept = { 'arena.frame.routes': JSON.stringify({ [`${A}/guardian-1`]: B }) };
  const x = framed({ kept, fetch: async () => answerOf({ [`${A}/guardian-2`]: B }) });
  assert.equal(x.open(sock(A, 1)).url, sock(B, 1), 'the kept route, before the answer');
  await x.f.ready();
  assert.equal(x.open(sock(A, 1)).url, sock(A, 1), 'a second host the file no longer names is not tried for ever');
  assert.equal(x.open(sock(A, 2)).url, sock(B, 2));
  const y = framed({ kept, fetch: async () => ({ ok: true, json: async () => ({}) }) });
  await y.f.ready();
  assert.equal(y.open(sock(A, 1)).url, sock(A, 1)); assert.equal(y.storage.m.get('arena.frame.routes'), '{}');
  const z = framed({ kept, fetch: async () => ({ ok: false }) });
  await z.f.ready();
  assert.equal(z.open(sock(A, 1)).url, sock(B, 1)); assert.equal(z.storage.m.get('arena.frame.routes'), kept['arena.frame.routes']);
});

test('5 a fetch that fails or has no daily.json changes nothing, and ready() resolves', async () => {
  for (const fetch of [async () => { throw new Error('offline'); }, () => { throw new Error('at once'); }, async () => ({ ok: false, json: async () => ({ testnet: { alt: seven() } }) }), async () => ({ ok: true, json: async () => { throw new Error('not JSON'); } }), async () => ({ ok: true, json: async () => null })]) {
    const x = framed({ fetch }); await x.f.ready();
    assert.deepEqual(JSON.parse(x.storage.getItem('arena.frame.routes') || '{}'), {}, 'no route kept'); assert.equal(x.open(sock(A, 1)).url, sock(A, 1));
  }
});

test('5 a storage that throws, holds rubbish or is null changes nothing else; no WebSocket is left alone', async () => {
  const broken = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('full'); } };
  for (const storage of [broken, null, storageOf({ 'arena.frame.routes': '{not json' })]) {
    const x = framed({ storage, fetch: async () => answerOf(seven()) }); await x.f.ready();
    assert.equal(x.open(sock(A, 1)).url, sock(B, 1));
  }
  const scope = {}, t = fakeTimer(); await R.frameRoutes({ scope, href: PAGE, storage: null, fetch: async () => answerOf({}), setTimeout: t.setTimeout }).ready(); assert.equal('WebSocket' in scope, false);
});

// imported as restore-point-6019 does it: the module needs a location of its own long before this card (`const SELF = location.origin`)
test('6 wallet-page.js imported in node does not throw, and the sockets of the frame take the second route', async () => {
  const n = net(), set = (k, value) => Object.defineProperty(globalThis, k, { value, configurable: true, writable: true }), asked = [];
  set('localStorage', storageOf({ 'arena.frame.routes': JSON.stringify(seven()) })); set('location', { origin: 'https://login.example', hostname: 'login.example', href: PAGE });
  set('document', { cookie: '', referrer: '', addEventListener() {}, getElementById: () => null, body: { appendChild() {} }, createElement: () => ({ style: {}, appendChild() {} }) });
  const win = { opener: null, addEventListener() {} }; win.top = win; win.parent = win; set('window', win); set('WebSocket', n.Real); set('fetch', async (url) => { asked.push(String(url)); return { ok: false }; });
  const real = globalThis.setInterval; globalThis.setInterval = (...x) => { const t = real(...x); t.unref(); return t; };
  await import('../src/wallet-page.js');
  const w = new globalThis.WebSocket(sock(A, 4));
  assert.equal(w.url, sock(B, 4)); assert.ok(w.on.message?.length, 'the byte count still sits on top'); assert.ok(asked.includes('https://login.example/daily.json'));
});

test('7 a plain request to a seat goes over the second host first, and once over the other way when it fails before any answer', async () => {
  const route = R.secondRoute(); route.add(seven());
  const asked = [], dead = new Set([B]);
  const real = async (u, init) => { asked.push([u, init]); if (dead.has(new URL(String(u)).hostname)) throw new TypeError('Failed to fetch'); return { ok: true, url: String(u) }; };
  const f = R.routedFetch(real, route), seat = `https://${A}/guardian-1/pocket-ticket`, init = { method: 'POST', body: '{"ticket":1}' };
  const got = await f(seat, init);
  assert.deepEqual(asked.map((a) => a[0]), [`https://${B}/guardian-1/pocket-ticket`, seat]);
  assert.equal(asked[0][1], init); assert.equal(asked[1][1], init, 'the same request, body and all');
  assert.equal(got.url, seat);
  asked.length = 0; await f(seat, init);
  assert.deepEqual(asked.map((a) => a[0]), [seat], 'the way stays turned for the next request');
  assert.equal(new (R.routedSocket(net().Real, route))(sock(A, 1)).url, sock(A, 1), 'and for the sockets of that path, as in the lobby');
  asked.length = 0; await f(`https://${A}/guardian-2/rounds`);
  assert.deepEqual(asked.map((a) => a[0]), [`https://${B}/guardian-2/rounds`, `https://${A}/guardian-2/rounds`], 'another path has its own way');
});

test('7 both ways dead: the request fails after one try each; the caller\'s own abort is no word on a host and is not tried again', async () => {
  const route = R.secondRoute(); route.add(seven());
  const asked = [];
  const real = async (u) => { asked.push(String(u)); throw new TypeError('Failed to fetch'); };
  const f = R.routedFetch(real, route), seat = `https://${A}/guardian-1/pocket-ticket`;
  await assert.rejects(f(seat), /Failed to fetch/);
  assert.deepEqual(asked, [`https://${B}/guardian-1/pocket-ticket`, seat]);
  asked.length = 0; const other = `https://${A}/guardian-3/pocket-ticket`;
  await assert.rejects(f(other, { signal: { aborted: true } }), /Failed to fetch/);
  assert.deepEqual(asked, [`https://${B}/guardian-3/pocket-ticket`], 'one try');
  asked.length = 0; await assert.rejects(f(other, { signal: { aborted: true } }));
  assert.deepEqual(asked, [`https://${B}/guardian-3/pocket-ticket`], 'and the way did not turn');
});

test('7 without a route a request is made with the very same arguments: a string, a URL, a Request, the page\'s own files', async () => {
  const route = R.secondRoute(); route.add(seven());
  const asked = [], real = async (...a) => { asked.push(a); return { ok: true }; };
  const f = R.routedFetch(real, route);
  const url = new URL('https://other.example/guardian-1/x'), req = { url: `https://${A}/guardian-1/x`, method: 'GET' }, init = { cache: 'no-store' };
  await f('daily.json', init); await f(url, init); await f(req); await f('https://other.example/y');
  assert.deepEqual(asked, [['daily.json', init], [url, init], [req, undefined], ['https://other.example/y', undefined]]);
  assert.equal(asked[1][0], url); assert.equal(asked[2][0], req);
});

test('7 the frame takes the routes for its requests too', async () => {
  const n = net(), t = fakeTimer(), asked = [];
  const scope = { WebSocket: n.Real, fetch: async (u) => { asked.push(String(u)); return { ok: true }; } }, own = scope.fetch;
  R.frameRoutes({ scope, href: PAGE, storage: storageOf({ 'arena.frame.routes': JSON.stringify(seven()) }), fetch: never, setTimeout: t.setTimeout, clearTimeout: () => {} });
  assert.notEqual(scope.fetch, own);
  await scope.fetch(`https://${A}/guardian-4/pocket-ticket`); await scope.fetch('https://login.example/daily.json');
  assert.deepEqual(asked, [`https://${B}/guardian-4/pocket-ticket`, 'https://login.example/daily.json']);
});

test('7 a second host that is silent to requests: the caller gives up after its own seconds, and the next request goes the other way', async () => {
  const route = R.secondRoute(); route.add(seven());
  let clock = 0; const asked = [], seat = `https://${A}/guardian-1/pocket-ticket`;
  const real = (u, init) => { asked.push(String(u)); return new URL(String(u)).hostname === B
    ? new Promise((_, no) => { init.signal.onabort = () => no(Object.assign(new Error('aborted'), { name: 'AbortError' })); }) : Promise.resolve({ status: 200 }); };
  const f = R.routedFetch(real, route, { now: () => clock });
  const sig = () => { const s = { aborted: false, onabort: null }; return { s, abort: () => { s.aborted = true; s.onabort(); } }; };
  const early = sig(), p1 = f(seat, { signal: early.s }); clock = 1000; early.abort(); await assert.rejects(p1, /aborted/);
  const late = sig(), p2 = f(seat, { signal: late.s }); clock = 7000; late.abort(); await assert.rejects(p2, /aborted/);
  assert.deepEqual(asked, [`https://${B}/guardian-1/pocket-ticket`, `https://${B}/guardian-1/pocket-ticket`], 'given up after 1 s on purpose: no word on the host');
  assert.equal((await f(seat, { signal: sig().s })).status, 200); assert.equal(asked.at(-1), seat, 'given up after 6 s of silence: the next one goes the first way');
});

test('7 a second host that answers 502, 504 or 52x, or a 503 that is not a seat\'s own: asked once over the other way, and the way turns', async () => {
  const seat = `https://${A}/guardian-1/pocket-ticket`, init = { method: 'POST', body: '{}' };
  for (const bad of [502, 504, 520, 530, 503]) {
    const route = R.secondRoute(), asked = []; route.add(seven());
    const f = R.routedFetch(async (u, i) => { asked.push([String(u), i]); return new URL(String(u)).hostname === B ? { status: bad, headers: { get: () => 'text/html' } } : { status: 200 }; }, route);
    assert.equal((await f(seat, init)).status, 200, String(bad));
    assert.deepEqual(asked, [[`https://${B}/guardian-1/pocket-ticket`, init], [seat, init]]);
    await f(seat, init); assert.equal(asked.at(-1)[0], seat, 'the way stays turned');
  }
  const own = R.secondRoute(), seen = []; own.add(seven());
  const mine = await R.routedFetch(async (u) => { seen.push(String(u)); return { status: 503, headers: { get: () => 'application/json' } }; }, own)(seat, init);
  assert.equal(mine.status, 503); assert.equal(seen.length, 1, 'a seat\'s own 503 is its answer');
  const both = R.secondRoute(), twice = []; both.add(seven());
  const first = await R.routedFetch(async (u) => { twice.push(String(u)); if (new URL(String(u)).hostname === A) throw new TypeError('Failed to fetch'); return { status: 502, mark: 'first' }; }, both)(seat, init);
  assert.equal(first.mark, 'first'); assert.equal(twice.length, 2, 'the other way failed too: the first answer stands');
});

// THE POCKET TICKET, ASKED BY THE FRAME ITSELF (wallet-frame.js askPocketTicket), at the round's seven seats: each seat's real door over its own
// store (as wallet-frame-4895.test.js has them), reachable at /guardian-N of host A, where the seats announce themselves, and of host B
const key = (n) => { const sk = new Uint8Array(32).fill(n); return { sk, pk: schnorr.getPublicKey(sk), hex: toHex(schnorr.getPublicKey(sk)) }; };
const SEATS = [1, 2, 3, 4, 5, 6, 7].map(key), PLAYER = key(9), NOW = 1_800_000_000_000;
const contract = { ...contractFor(SEATS.map((x) => x.pk), 600000n, ['http://x']), protocolVersion: 42, stakeMsat: 100_000n, entryCloseMs: BigInt(NOW + 600000) };
const rid = roundId(contract), ridHex = toHex(rid);
function doors() {
  const at = new Map(), asked = [];
  SEATS.forEach((x, i) => {
    const r = new Round(openStore(':memory:'), () => NOW); Object.defineProperty(r, 'pubkey', { value: x.pk });
    const bytes = encodeRoundContract(contract); r.get = (id) => (toHex(id) === ridHex ? { contract: bytes } : null);
    const census = { ok: true, entries: [{ pubkey: SEATS[0].pk, bondSats: 5000n }, { pubkey: SEATS[1].pk, bondSats: 5000n }] };
    at.set(`/guardian-${i + 1}`, (o) => pocketTicketAsk(o, { round: r, censusFor: () => census, sign: (d) => schnorr.sign(d, x.sk) }));
  });
  // how(host): 'closed' the connection ends before the seat sees the request; 'lost' the seat takes it and its answer never arrives; else it answers
  const web = (how) => async (url, init) => {
    const u = new URL(String(url)), mode = how(u.hostname) || 'ok'; asked.push(`${u.hostname}${u.pathname} ${mode}`);
    if (mode === 'closed') throw new TypeError('ERR_CONNECTION_CLOSED');
    const got = at.get(u.pathname.replace(/\/pocket-ticket$/, ''))(JSON.parse(init.body));
    if (mode === 'lost') throw new TypeError('ERR_CONNECTION_CLOSED');
    return { status: got.status, json: async () => got.body };
  };
  return { web, asked, list: SEATS.map((x, i) => ({ pubkey: x.hex, endpoint: `https://${A}/guardian-${i + 1}` })) };
}
const askTicket = (d, fetcher) => askPocketTicket({ ticket: { hoster: SEATS[0].pk, round: rid, player: PLAYER.pk, claimKey: PLAYER.pk, amountMsat: 120_000n, expiryMs: contract.entryCloseMs, issuedMs: BigInt(NOW) },
  seats: d.list.slice(1), need: 5, signTicket: async (id) => toHex(schnorr.sign(id, PLAYER.sk)), verify: (sig, m, k) => schnorr.verify(sig, m, k), fetcher });

test('8 the pocket ticket: the first host closes every new connection, the second answers - as today signed by 0 seats, with the routes signed', async () => {
  const d = doors(), real = d.web((h) => (h === A ? 'closed' : null));
  const today = await askTicket(d, real);
  assert.equal(today.sigs.length, 0, 'the frame as today: no seat signs, "the pocket ticket is signed by 0 of the round\'s seats"');
  assert.equal(d.asked.length, 6); d.asked.length = 0;
  const route = R.secondRoute(); route.add(seven());
  const got = await askTicket(d, R.routedFetch(real, route));
  assert.ok(got.sigs.length >= 5, got.refusals.join('; '));
  assert.ok(d.asked.length >= 5 && d.asked.every((x) => x.startsWith(`${B}/guardian-`)), `every seat is asked once, at the second host: ${d.asked.join(', ')}`);
});

test('8 a ticket request the seat took while its answer was lost is asked again on the other way and signed: the same ticket, byte for byte', async () => {
  const d = doors(), bodies = [], real = d.web((h) => (h === B ? 'lost' : null));
  const route = R.secondRoute(); route.add(seven());
  const got = await askTicket(d, R.routedFetch(async (url, init) => { bodies.push(init.body); return real(url, init); }, route));
  assert.ok(got.sigs.length >= 5, got.refusals.join('; '));
  assert.ok(bodies.length >= 10, `each seat that signed was asked twice: ${bodies.length}`);
  assert.equal(new Set(bodies).size, 1, 'one ticket');
  assert.ok(d.asked.filter((x) => x.endsWith(' lost')).length >= 5 && d.asked.filter((x) => x.startsWith(`${A}/`)).length >= 5, d.asked.join(', '));
});

