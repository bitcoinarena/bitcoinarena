// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// NO STAKE IS LOCKED BEFORE ENOUGH SEATS TOOK ITS HANDOUT, AN UP OR DOWN ORDER'S NEITHER (kanban #6891). An order's lock went out beside its handout (#601, for speed),
// so with three of a round's seven seats gone the stake was locked, the entry refused after it, and the sats came back only as an unused lock does. The page's own lines are
// run here with the real postHandout, against the live layout: 14 seats behind one host, seven of them the round's, each proving its key for the host asked.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { schnorr } from '@noble/curves/secp256k1.js';
import { postHandout, handoutRefusalWords, h2hLockRecheck } from '../src/join.js';
import { NOT_PLAYED_WORDS } from '../src/played-now.js';
import { identityProofDigest, forgetProofs } from '../src/seat-identity.js';
import { identityBoundDigest, bindsIdentity } from '../../arena-protocol/src/identity-proof.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { encodeHandout, COMMITMENT_BYTES } from '../../arena-protocol/src/handout.js';
import { VSS_SEALED_BYTES } from '../../arena-protocol/src/constants.js';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const part = (from, to) => { const a = PAGE.indexOf(from), b = PAGE.indexOf(to, a); assert.ok(a > 0 && b > a, `index.html has no "${from.trim()}"`); return PAGE.slice(a, b); };
const HANDOUT = part('        putP = reuse ? ', '        // AND A ROUND WHOSE STAKE GOES INTO A FEDERATION LOCK GETS ITS LOCK');
const RECHECK = part('? await ARENACLIENT.h2hLockRecheck({ stake', '\n').slice(2);
const GIVEN_UP = part('      const givenUp = ', '\n'), REPLACED = part("if (givenUp()) throw new Error('this join was replaced", '\n');
const GOING = part('          const going = window.ARENA_JOIN; let from = null;\n          if (going && going.state', "          // A MARKET'S ROW: joined by its pick sheet");
const Async = Object.getPrototypeOf(async () => {}).constructor;
const R = 'cd'.repeat(32), HOST = 'seats.example';
const secrets = Array.from({ length: 14 }, (_, i) => new Uint8Array(32).fill(0x31 + i)), keys = secrets.map((s) => schnorr.getPublicKey(s));
const nodes = secrets.map((_, i) => `https://${HOST}/s${i + 1}`);

// seats 1..7 are the round's; `silent` ones never answer anything, `late` (seat -> ms) answer the handout late
const seats = ({ silent = [], late = {}, bound = true } = {}) => async (u, o = {}) => {
  const url = new URL(u), i = Number(url.pathname.split('/')[1].slice(1));
  if (silent.includes(i)) await new Promise((_, no) => { const end = () => no(new Error('The operation was aborted due to timeout')); if (o.signal.aborted) end(); o.signal.addEventListener('abort', end); });
  await new Promise((go) => setTimeout(go, 20));
  if (url.pathname.endsWith('/identity')) {
    const n = fromHex(url.searchParams.get('nonce')), s = secrets[i - 1];
    return Response.json({ node: toHex(keys[i - 1]), sig: toHex(schnorr.sign(identityProofDigest(n), s)), ...(bound ? { at: HOST, atSig: toHex(schnorr.sign(identityBoundDigest(n, HOST), s)) } : {}) });
  }
  if (late[i]) await new Promise((go) => setTimeout(go, late[i]));
  return i <= 7 ? new Response('taken', { status: 201 }) : new Response('this node is not one of the signer nodes that handout was dealt to', { status: 409 });
};

/** One order through the page's lines, up to its lock. */
function order(fetcher, { join = { state: 'joining', round: R }, w = { ARENA_JOIN: join }, waitMs = 2500, limitPrice = 51, at = nodes, protocolVersion = 41 } = {}) {
  const C = { handoutRefusalWords, sharesNeededFor: () => 5, bindsIdentity,
    postHandout: (s, n, o) => postHandout(s, n, { ...o, fetcher, waitMs, keys: keys.slice(0, 7), verify: (sig, m, k) => schnorr.verify(sig, m, k) }) };
  const locks = w.locks = w.locks || [], t0 = Date.now();
  const run = new Async('window', 'ARENACLIENT', 'named', 'stake', 'reuse', 'signerNodes', 'press', 'joinStep', 'thisJoin', 'console', 'lock', 'moreSeatsBeforeStake', `const pressed = {}, refuse = (why) => { window.ARENA_JOIN_REFUSED = why; };\n${GIVEN_UP}\nconst handedOut = {}; let putP;\n${HANDOUT}\n${REPLACED}\nlock();`);
  const done = run(w, C, { roundIdHex: R, nodes: at, round: { protocolVersion } }, { body: new Uint8Array([1]) }, null, { signerNodes: keys.slice(0, 7) }, { chosen: { limitPrice } },
    (name, f) => f(), join, { log() {}, error() {} }, () => locks.push({ round: R, ms: Date.now() - t0 }),
    async () => false /* kanban #7591: no further address to learn */);
  return { w, locks, done };
}
beforeEach(() => forgetProofs());

test('#6891 three of seven seats silent: an order locks nothing, says so in plain words, and goes through when it is sent again', async () => {
  const a = order(seats({ silent: [2, 4, 6] }));
  await a.done;
  assert.deepEqual(a.locks, [], 'the stake was locked though only four of the five seats needed took it');
  assert.match(a.w.ARENA_JOIN_REFUSED, /Nothing was locked, your sats stay in your wallet\. Please try again\./);
  assert.doesNotMatch(a.w.ARENA_JOIN_REFUSED, /handout|settled|seats needed/);
  const again = order(seats(), { w: a.w });
  await again.done;
  assert.equal(again.locks.length, 1, 'the order sent again was not placed');
});

test('#6891 a healthy order locks once, after its handout', async () => {
  const { locks, done } = order(seats());
  await done;
  assert.equal(locks.length, 1);
  console.log(`  FACTS healthy: lock after ${locks[0].ms} ms`);
  assert.ok(locks[0].ms < 1500);
});

test('#6891 one seat of seven, silent or slow, does not hold the order: five that took it are enough', async () => {
  for (const [name, o] of [['silent', { silent: [3] }], ['slow by 2 s', { late: { 3: 2000 } }], ['a silent one outside the round', { silent: [11] }]]) {
    forgetProofs();
    const { locks, done } = order(seats(o), { waitMs: 6000 });
    await done;
    assert.equal(locks.length, 1, name);
    console.log(`  FACTS ${name}: lock after ${locks[0].ms} ms`);
    assert.ok(locks[0].ms < 1500, `${name}: the lock waited ${locks[0].ms} ms`);
  }
});

test('#6891 a second tap while the first waits makes no second lock', async () => {
  const tap = (w, id, next = false) => new Function('window', 'id', 'next', 'answer', 'console', `const press = {}, staked = false; ${GOING}\nreturn answer(true, 'starts');`)(w, id, next, (ok, why) => ({ ok, why }), { log() {} });
  const same = order(seats({ late: { 1: 400, 2: 400, 3: 400 } }));
  assert.deepEqual(tap(same.w, R), { ok: true, why: 'already-joining' }, 'the same round tapped twice started a second join');
  await same.done;
  assert.equal(same.locks.length, 1);
  // another round tapped meanwhile: the first gives up before its lock
  const other = order(seats({ late: { 1: 400, 2: 400, 3: 400 } }));
  assert.equal(tap(other.w, 'ab'.repeat(32)).why, 'starts');
  await assert.rejects(other.done, /replaced by another PLAY before its stake was locked/);
  assert.deepEqual(other.locks, []);
});

test('#6891 only proven seats count early: a box with five paths that proves nothing is no seat', async () => {
  const box = (u, o) => (u.includes('/identity') ? Promise.resolve(new Response('no', { status: 404 })) : seats()(u, o));
  const put = await postHandout({ body: new Uint8Array([1]) }, nodes.slice(0, 7), { needed: 5, fetcher: box, waitMs: 1000, keys: keys.slice(0, 7), verify: (s, m, k) => schnorr.verify(s, m, k), bound: true });
  assert.deepEqual([put.ok, put.accepted], [false, 0]);
});

const strict = (list, o = {}) => postHandout({ body: new Uint8Array([1]) }, list, { needed: 5, waitMs: 2500, keys: keys.slice(0, 7), verify: (s, m, k) => schnorr.verify(s, m, k), bound: true, ...o });
test('#6891 silent listed seats outside the round refuse nothing: all seven of its seats took the order', async () => {
  for (const silent of [[14], [12, 13, 14], [8, 9, 10, 11, 12, 13, 14]]) {
    forgetProofs(); const t = Date.now(), put = await strict(nodes, { fetcher: seats({ silent }) });
    console.log(`  FACTS ${silent.length} silent outside the round: ${put.ok ? 'taken' : 'refused'} by ${put.accepted} seats after ${Date.now() - t} ms`);
    assert.deepEqual([put.ok, put.accepted], [true, 7]); assert.ok(Date.now() - t < 1500);
  }
});

test('#6891 four seats and hosts that prove nothing are four; below protocol 34 they count as before', async () => {
  const boxes = Array.from({ length: 6 }, (_, i) => `https://box.example/b${i}`), at = (o) => (u, x) => (u.startsWith('https://box') ? Promise.resolve(u.includes('/identity') ? new Response('no', { status: 404 }) : new Response('taken', { status: 201 })) : seats(o)(u, x));
  const put = await strict([...nodes.slice(0, 4), ...boxes], { fetcher: at({}) });
  assert.deepEqual([put.ok, put.accepted], [false, 4]);
  forgetProofs();
  const old = await strict([...nodes.slice(0, 4), boxes[0]], { fetcher: at({ bound: false }), bound: false });
  assert.deepEqual([old.ok, old.accepted], [true, 5], 'a round below 34 is counted by hosts, as before');
  forgetProofs();
  const outside = await strict(nodes, { fetcher: seats({ silent: [12, 13, 14], bound: false }), bound: false });
  assert.equal(outside.ok, false, 'and by listed addresses, as before');
});

test('#6891 a full table and a closed round are named, when enough seats say so', async () => {
  const says = (why, n) => async (u, o) => { const i = Number(new URL(u).pathname.split('/')[1].slice(1)); return u.endsWith('/handout') && i <= n ? new Response(why, { status: 409 }) : seats()(u, o); };
  const full = 'handout refused: that table is full - the round already seats game "rock-paper-scissors"\'s 2 players; nothing is locked, tap the next round';
  const closed = 'handout refused: that round\'s entries close at 2026-12-23T00:00:00.000Z, and a head-to-head order needs 6 s before it to lock and enter - nothing is locked, tap the next round';
  const words = async (f, x) => { forgetProofs(); const put = await strict(nodes, { fetcher: f }); assert.equal(put.ok, false); return handoutRefusalWords(put, x); };
  assert.match(await words(says(full, 7)), /took the last seat of this round\. Nothing was locked.*next round/);
  assert.match(await words(says(closed, 7)), /takes no more entries\. Nothing was locked.*next round/);
  // two seats' word is no reason; the page's own clock past the close is
  const mixed = async (u, o) => { const i = Number(new URL(u).pathname.split('/')[1].slice(1)); return u.endsWith('/handout') && i <= 3 ? new Response(i <= 2 ? full : 'busy', { status: i <= 2 ? 409 : 503 }) : seats()(u, o); };
  assert.match(await words(mixed), /too few of this round's nodes .* try again/);
  assert.match(await words(mixed, { entryCloseMs: Date.now() - 1 }), /takes no more entries/);
});

test('#8411 a round not played in its window is named, when enough seats say so', async () => {
  const primary = 'handout refused: this window is played on its primary grid, whose committee is drawn (the backup rule, §5A.5)';
  const backup = 'handout refused: this window\'s backup round already holds entries on this seat (the backup rule, §5A.5)';
  const says = (why, n, busy = 0) => async (u, o) => { const i = Number(new URL(u).pathname.split('/')[1].slice(1));
    return u.endsWith('/handout') && i <= n + busy ? new Response(i <= n ? why : 'busy', { status: i <= n ? 409 : 503 }) : seats()(u, o); };
  const words = async (f, x) => { forgetProofs(); const put = await strict(nodes, { fetcher: f }); assert.equal(put.ok, false); return handoutRefusalWords(put, x); };
  assert.equal(await words(says(primary, 7)), NOT_PLAYED_WORDS);
  assert.equal(await words(says(backup, 7)), NOT_PLAYED_WORDS);
  // three of seven leave four of the five needed: enough; two are no reason
  assert.equal(await words(says(primary, 3)), NOT_PLAYED_WORDS);
  assert.match(await words(says(primary, 2, 1)), /too few of this round's nodes .* try again/);
  // a round past its entry close is said to be closed
  assert.match(await words(says(primary, 7), { entryCloseMs: Date.now() - 1 }), /takes no more entries/);
});

// A LINK MAY NAME ADDRESSES THAT ARE NO SEATS (kanban #6891): each passes on the proof an honest seat gives for that seat's own host, and takes any handout. From
// protocol 34 a proof names the host asked, so such an address is no seat: the page's one lock waits for the round's threshold of real ones
const PASSED = Array.from({ length: 3 }, (_, i) => `https://box${i + 3}.example/s${i + 3}`);
const HANDED = encodeHandout({ roundId: fromHex(R), playerPubkey: keys[8], ephemeralPubkey: keys[9], needed: 5, commitments: Array.from({ length: 5 }, () => new Uint8Array(COMMITMENT_BYTES).fill(2)),
  shares: keys.slice(0, 7).map((k, i) => ({ signerNode: i, signerNodePubkey: k, sealed: new Uint8Array(VSS_SEALED_BYTES).fill(3) })) });
const passedOn = (o) => (u, x) => (/^https:\/\/box/.test(u) && u.endsWith('/handout') ? Promise.resolve(new Response('taken', { status: 201 })) : seats(o)(u, x));
test('two seats and three addresses that pass other seats\' proofs on: a new stake is not locked, in any paid version from 34 on', async () => {
  for (const protocolVersion of [34, 40, 42]) {
    forgetProofs();
    const a = order(passedOn(), { at: [...nodes.slice(0, 2), ...PASSED], protocolVersion });
    await a.done;
    assert.deepEqual(a.locks, [], `protocol ${protocolVersion}`);
    assert.match(a.w.ARENA_JOIN_REFUSED, /Nothing was locked/);
  }
  // the same five addresses, each the seat it says: locked
  forgetProofs();
  const real = order(passedOn(), { at: nodes.slice(0, 5) });
  await real.done;
  assert.equal(real.locks.length, 1);
});
test('and the question right before a head-to-head lock counts them as little', async () => {
  globalThis.ARENA_CURVE = { verify: (s, m, k) => schnorr.verify(s, m, k) };
  try {
    // the page's own call, with the real question behind it
    const ask = (at) => { forgetProofs();
      return new Async('window', 'ARENACLIENT', 'named', 'stake', 'put', `return ${RECHECK}`)({ ARENA_H2H_LEAD_MS: () => 1000 }, { bindsIdentity, sharesNeededFor: () => 5, h2hLockRecheck: (o) => h2hLockRecheck({ ...o, fetcher: passedOn(), waitMs: 1000 }) },
        { nodes: at, round: { protocolVersion: 42, entryCloseMs: Date.now() + 600000 } }, { body: HANDED }, null); };
    assert.match(String(await ask([...nodes.slice(0, 2), ...PASSED])), /nothing was locked/);
    assert.equal(await ask(nodes.slice(0, 5)), null);
  } finally { delete globalThis.ARENA_CURVE; }
});
