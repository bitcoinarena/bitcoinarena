// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6149: seats gather what a player locked at each other's doors: a census seat's signed ask has a budget of its own, a busy seat is asked again
// soon and is no silent one, a silent one does not hold every gathering up (pocket-locked.js). And the claims of a slash judged again give the loop back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { createAskDoor, createPocketLocked, createStatementSeeker, SEAT_ASKS_PER_MINUTE, STATEMENTS_GAP_MS } from '../src/pocket-locked.js';
import { pocketTicketRateLimit } from '../src/pocket-door.js';
import { createSlashClaimBook } from '../src/served-file-claims.js';
import { openStore } from '../src/store.js';
import { pocketLockedDigest, pocketLockedAskDigest } from '../../arena-protocol/src/pocket.js';
import { taggedHash, toHex, fromHex } from '../../arena-protocol/src/hash.js';

const key = (n) => { const sk = taggedHash('ARENA/test/PocketAsks', new TextEncoder().encode(String(n))), pub = schnorr.getPublicKey(sk); return { sk, pub, hex: toHex(pub) }; };
const ME = key('me'), SEATS = Array.from({ length: 7 }, (_, i) => key(`seat-${i}`)), PLAYER = key('player'), ROUND = 'cd'.repeat(32), NETWORK = new Uint8Array(32).fill(3);
const verify = (sig, m, k) => { try { return schnorr.verify(sig, m, k); } catch { return false; } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** A seat's ask at the door of `to`, signed at `atMs`. */
const askOf = (by, atMs, { to = ME, over = {} } = {}) => ({ round: ROUND, player: PLAYER.hex, asker: { seat: by.hex, atMs, sig: toHex(schnorr.sign(pocketLockedAskDigest({ to: to.pub, round: ROUND, player: PLAYER.hex, atMs }), by.sk)), ...over } });

test('a census seat\'s signed asks have their own budget, whatever its address has used; anything else is a stranger\'s', () => {
  let ms = 1_000_000, checks = 0;
  const now = () => ms;
  const admits = createAskDoor({ me: ME.hex, isSeat: (k) => SEATS.some((s) => s.hex === k), stranger: pocketTicketRateLimit('60', { now }), verify: (...a) => { checks++; return verify(...a); }, now });
  const plain = { round: ROUND, player: PLAYER.hex };
  for (let i = 0; i < 60; i++) assert.equal(admits('192.0.2.1', plain).ok, true);
  assert.deepEqual(admits('192.0.2.1', plain), { ok: false, againMs: 60000 });
  const good = askOf(SEATS[0], ms);
  for (let i = 0; i < SEAT_ASKS_PER_MINUTE; i++) if (!admits('192.0.2.1', good).ok) assert.fail(`ask ${i} refused`);
  ms += 1000;
  assert.deepEqual(admits('192.0.2.1', good), { ok: false, againMs: 59000 }, 'and says when to come back');
  assert.equal(admits('192.0.2.1', askOf(SEATS[1], ms)).ok, true, 'another seat behind the same address is not held up');
  for (const [what, ask] of Object.entries({ 'for another seat\'s door': askOf(SEATS[1], ms, { to: SEATS[2] }), stale: askOf(SEATS[1], ms - 120001), 'no census seat': askOf(key('stranger'), ms), 'under another name': askOf(SEATS[1], ms, { over: { seat: SEATS[2].hex } }) }))
    assert.equal(admits('192.0.2.1', ask).ok, false, what);
  const forged = askOf(SEATS[1], ms, { over: { seat: SEATS[2].hex } });
  for (let i = 0; i < 80; i++) admits('192.0.2.9', forged);
  checks = 0;
  admits('192.0.2.9', askOf(SEATS[1], ms));
  assert.equal(checks, 0, 'an address that sent sixty badly signed asks has no signature checked in that minute');
  assert.equal(admits('192.0.2.1', askOf(SEATS[2], ms)).ok, true, 'and the seat it named has all of its budget');
});

test('a gathering asks a seat at most four times, so one that starts every gap stays inside a seat\'s budget', () => {
  assert.ok((60000 / STATEMENTS_GAP_MS) * 4 <= SEAT_ASKS_PER_MINUTE);
});

/** What seat ME gathers from seven others: `at(i)` the answer of seat i: an amount, 'busy', 'silent' or 'gone'. */
function gatherer(at, askMs = 100) {
  const asked = [], bases = new Map(SEATS.map((s, i) => [s.hex, `http://seat-${i}`]));
  let ms = 1_000_000;
  const fetchFn = (url, { body, signal }) => {
    const i = Number(/seat-(\d)/.exec(url)[1]), is = at(i), o = JSON.parse(body);
    asked.push(i);
    assert.equal(verify(fromHex(o.asker.sig), pocketLockedAskDigest({ to: SEATS[i].pub, round: ROUND, player: PLAYER.hex, atMs: o.asker.atMs }), ME.pub), true, 'signed for the seat it asks');
    if (is === 'gone') return Promise.reject(new Error('connect ECONNREFUSED'));
    if (is === 'silent') return new Promise((_, no) => { signal.addEventListener('abort', () => no(signal.reason)); });
    if (is === 'busy') return Promise.resolve({ status: 429, json: async () => ({ ok: false, againMs: 7000, why: 'too many asks' }) });
    return Promise.resolve({ status: 200, json: async () => ({ ok: true, seat: SEATS[i].hex, amountMsat: is, sig: toHex(schnorr.sign(pocketLockedDigest({ networkId: NETWORK, round: ROUND, player: PLAYER.hex, amountMsat: is }), SEATS[i].sk)) }) });
  };
  const p = createPocketLocked({ round: { pubkey: ME.pub }, sign: (d) => schnorr.sign(d, ME.sk), portOf: () => null, verify, fetchFn, now: () => ms, askMs });
  const t = { networkId: NETWORK, round: ROUND, player: PLAYER.hex, hoster: key('hoster').hex, seatings: [{ nodes: SEATS.map((s) => s.pub), need: 5 }] };
  return { asked, gather: (over = {}) => p.gather({ ...t, ...over }, bases), pass: (by) => { ms += by; } };
}

test('a busy seat is asked again after what it says, and is no silent one', async () => {
  let busy = true;
  const g = gatherer((i) => (busy && i < 3 ? 'busy' : '5000'));
  assert.deepEqual(await g.gather(), { locked: null, againMs: 7000 });
  busy = false; g.asked.length = 0;
  const got = await g.gather();
  assert.deepEqual([got.locked.amountMsat, got.locked.sigs.length, got.againMs, g.asked.length], ['5000', 5, undefined, 7], 'all seven are asked at once again');
});

test('a seat that does not answer in time is gone past for half a minute, one that refuses the connection is not', async () => {
  const g = gatherer((i) => (i === 0 ? 'silent' : i === 1 ? 'gone' : '0'));
  assert.equal((await g.gather()).locked.amountMsat, '0');
  g.asked.length = 0;
  const t0 = performance.now();
  assert.equal((await g.gather()).locked.amountMsat, '0');
  assert.ok(performance.now() - t0 < 90, 'nobody waits for the silent one again');
  assert.deepEqual(g.asked.sort(), [1, 2, 3, 4, 5, 6]);
  g.pass(30001); g.asked.length = 0;
  await g.gather();
  assert.deepEqual(g.asked.sort(), [0, 1, 2, 3, 4, 5, 6]);
});

test('a statement stands where one seating bears it, and names that one; words of two seatings make none', async () => {
  const old = { nodes: [...SEATS.slice(0, 4), key('x'), key('y'), key('z')].map((k) => k.pub), need: 5, seating: { cert: 'aa', index: 0 } }, later = { nodes: SEATS.map((s) => s.pub), need: 5, seating: { cert: 'bb', index: 10 } };
  assert.equal((await gatherer(() => '7').gather({ seatings: [old, later] })).locked.seating, later.seating);
  assert.equal((await gatherer((i) => (i < 4 ? '7' : 'gone')).gather({ seatings: [old, later] })).locked, null);
});

test('200 claims without a statement: eight at once at most, one every gap, and a busy seat puts each off by what it said and not by a minute', async () => {
  const first = new Set(), done = new Set();
  let running = 0, most = 0;
  const starts = [];
  const seeker = createStatementSeeker({ gapMs: 2, firstMs: 60000, seek: async (_proof, id) => {
    starts.push(performance.now()); most = Math.max(most, ++running);
    await wait(5);
    running--;
    if (!first.has(id)) { first.add(id); if (id % 10 === 0) return { againMs: 20 }; }
    done.add(id);
    return null;
  } });
  try {
    const t0 = performance.now();
    for (let id = 0; id < 200; id++) seeker.want('p', id);
    // the seeker looks for what is due after each gathering, and every five seconds when none runs
    for (const end = Date.now() + 15000; done.size < 200 && Date.now() < end;) await wait(10);
    assert.equal(done.size, 200);
    assert.ok(most <= 8, `${most} at once`);
    assert.ok(starts.at(-1) - starts[0] >= 200 * 2 * 0.9, 'spaced');
    console.log(`6149 measured: 200 claims, 20 of them put off once, in ${Math.round(performance.now() - t0)} ms at a gap of 2 ms`);
  } finally { seeker.stop(); }
});

test('a seat that is busy every time puts a claim off twice as long each time, up to the longest wait, and an answer starts that again', async () => {
  let clock = 0;
  const asked = [], says = [...Array(6).fill({ againMs: 5 }), 0, { againMs: 5 }, null];
  const seeker = createStatementSeeker({ gapMs: 0, firstMs: 5, mostMs: 60, now: () => clock, seek: async () => { asked.push(clock); return says[asked.length - 1]; } });
  try {
    seeker.want('p', 'id');
    for (const end = Date.now() + 10000; asked.length < says.length && Date.now() < end;) { await wait(1); clock++; }
    // the seeker looks again every 5 ms, so a wait is at least what is asserted
    const gaps = asked.slice(1).map((t, i) => t - asked[i]);
    [5, 10, 20, 40, 60, 60, 5, 5].forEach((least, i) => assert.ok(gaps[i] >= least, `wait ${i}: ${gaps[i]}, not ${least}`));
    assert.ok(gaps[6] < 60 && gaps[7] < 60, `${gaps} start again`);
  } finally { seeker.stop(); }
});

test('1,001 claims judged by another census give the loop back within 100 ms, and one taken meanwhile stays as it is', async () => {
  const db = openStore(':memory:'), book = createSlashClaimBook({ db, peers: () => [] }), proof = 'ab'.repeat(32);
  const claim = (n, census) => ({ ticket: { id: toHex(taggedHash('ARENA/test/Id', new TextEncoder().encode(String(n)))), amountMsat: '1' }, raw: { ticket: { pad: 'x'.repeat(1500) }, sigs: [] }, payTo: '51', sig: '00', atMs: 1000 + n, stamp: { seat: 'gone', atMs: 1000 + n, sig: '00' }, census, locked: null });
  for (let n = 0; n < 1001; n++) book.take(proof, claim(n, 'old'));
  let worst = 0, last = performance.now();
  const beat = setInterval(() => { const t = performance.now(); worst = Math.max(worst, t - last - 5); last = t; }, 5);
  const t0 = performance.now();
  const judging = book.rejudge(proof, 'new', { stands: () => false, restamp: (c) => ({ atMs: 5_000_000, stamp: { seat: 'me', atMs: 5_000_000, sig: toHex(schnorr.sign(taggedHash('x', fromHex(c.ticket.id)), ME.sk)) } }) });
  await wait(30);
  book.take(proof, { ...claim('meanwhile', 'new'), stamp: { seat: 'here', atMs: 7, sig: '00' } });
  await judging;
  const took = performance.now() - t0;
  await wait(20);
  clearInterval(beat);
  console.log(`6149 measured: 1,001 claims judged and stamped again in ${Math.round(took)} ms, longest hold ${Math.round(worst)} ms`);
  assert.ok(worst < 100, `the loop was held ${Math.round(worst)} ms`);
  const all = book.claims(proof);
  assert.deepEqual([all.length, all.filter((c) => c.stamp.seat === 'me').length, all.filter((c) => c.stamp.seat === 'here').length], [1002, 1001, 1]);
  book.stop();
});

test('a newer census ends the judging by an older one', async () => {
  const db = openStore(':memory:'), book = createSlashClaimBook({ db, peers: () => [] }), proof = 'ab'.repeat(32), id = 'cd'.repeat(32);
  book.take(proof, { ticket: { id }, raw: { ticket: {}, sigs: [] }, payTo: '51', sig: '00', atMs: 1, stamp: { seat: 'a', atMs: 1, sig: '00' }, census: 'one', locked: null });
  await book.rejudge(proof, 'two', { stands: () => true, restamp: () => null, wanted: () => false });
  assert.equal(book.held(proof, id).census, 'one');
  book.stop();
});
