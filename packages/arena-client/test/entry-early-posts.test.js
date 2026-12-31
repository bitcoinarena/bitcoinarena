// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AN EARLY POST CAN ONLY HELP (entry-elsewhere.js): the client's own join over the same seven seats, once with the entry going to all of them at once and once
// with every seat asked at its turn only. The first never hands the stake lock over later, and never fails where the second joins, as long as no seat recovers
// meanwhile: a join that gets on faster asks sooner, so it can still meet the end of an outage a slower one just misses. On a test clock.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '../src/client.js';
import { EntryVotes } from '../src/entry-elsewhere.js';
import { decodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const b32 = (n) => new Uint8Array(32).fill(n), b33 = (n) => new Uint8Array(33).fill(n), KEYS = [1, 2, 3, 4, 5, 6, 7].map(b32);
const ENTRY = { roundId: b32(9), playerPubkey: b32(0x32), sessionPubkey: b32(7), stakeCommitment: b32(0x34), stakeMsat: 1000000n, feeMsat: 0n, donationMsat: 0n, joinTick: 0,
  worldSecret: new Uint8Array(32), vssSharesRef: b32(8), stakePoint: b33(2), feePreimage: new Uint8Array(32), stakeLockOutpoint: { txid: b32(0x27), outIdx: 0n },
  feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, claimKeyAttestationRef: new Uint8Array(32) };
const FIELDS = { paymentImage: { kind: 'point', bytes: b33(2) }, amountMsat: 1000000n, claimPk: b33(3), refundPk: b33(2), expiration: 900144 };

// THE TEST CLOCK: the next timer fires once everything that runs without one has run
const real = { setTimeout, clearTimeout, now: Date.now, timeout: AbortSignal.timeout, fetch: globalThis.fetch }, idle = () => new Promise((r) => setImmediate(r));
let nowMs = real.now(), timers = new Map(), ids = 0;
globalThis.setTimeout = (fn, ms = 0, ...a) => { const id = ++ids; timers.set(id, { at: nowMs + Math.max(0, Number(ms) || 0), id, fn: () => fn(...a) }); return id; };
globalThis.clearTimeout = (id) => { timers.delete(id); };
Date.now = () => nowMs;
AbortSignal.timeout = (ms) => { const c = new AbortController(); setTimeout(() => c.abort(new DOMException('timed out', 'TimeoutError')), ms); return c.signal; };
after(() => { globalThis.setTimeout = real.setTimeout; globalThis.clearTimeout = real.clearTimeout; Date.now = real.now; AbortSignal.timeout = real.timeout; globalThis.fetch = real.fetch; });
async function until(isDone, endMs) {
  for (;;) {
    for (let i = 0; i < 3; i++) await idle();
    if (isDone()) return;
    const next = [...timers.values()].sort((a, b) => a.at - b.at || a.id - b.id)[0];
    if (!next || next.at > endMs) return;
    timers.delete(next.id); nowMs = Math.max(nowMs, next.at); next.fn();
  }
}
const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });

/**
 * One join over `seats`, each { ms: its answer's time, how, till, work }: 'yes'; 'no'; 'passing' and 'busy' (5xx) end at `till`; 'out' loses every request before `till`; 'closes' takes no new
 * entry from `till` on; 'lost' loses the first post; 'deaf' takes it and its answer is lost; 'silent'; 'one' refuses a post while it works on another. `work`: the time it takes over each post, or over the first, the second ...
 * `named`: what the page does as it names the entry on its lock, handed the number of posts so far.
 */
async function join(seats, { atOnce, relayMs = 0, moreMs = 0, named = () => {} }) {
  const n = ++ids, t0 = nowMs, urls = KEYS.map((_, i) => `https://s${i}.w${n}.example`), held = new Map(), working = new Set(), posts = KEYS.map(() => 0), claims = KEYS.map(() => 0);
  let handedMs = null, failed = null;
  const holdAt = (i, bytes) => {
    if (held.has(i)) return;
    held.set(i, bytes);
    if (relayMs) setTimeout(() => { for (const [j, s] of seats.entries()) if (['yes', 'deaf', 'lost'].includes(s.how)) holdAt(j, bytes); }, relayMs);
  };
  globalThis.fetch = async (url, o = {}) => {
    const u = new URL(url), i = urls.indexOf(u.origin), s = seats[i], at = nowMs - t0, door = u.pathname, post = o.method === 'POST';
    const lost = new Promise((_, no) => { o.signal?.addEventListener('abort', () => no(o.signal.reason), { once: true }); }); lost.catch(() => {});
    const answer = (status, body = '') => new Response(body, { status });
    if (i < 0) return lost;
    const first = door === '/entry' && post ? ++posts[i] : 0;
    if (door === '/lock') handedMs ??= at;
    if (s.how === 'silent' || (s.how === 'out' && at < s.till) || (s.how === 'lost' && first === 1)) return lost;
    await Promise.race([wait(s.ms), lost]);
    if (door === '/identity') return s.hides ? answer(503) : answer(200, JSON.stringify({ node: toHex(KEYS[i]), sig: '00'.repeat(64), at: u.host, atSig: '00'.repeat(64) }));
    if (door === '/lock-claim') { claims[i]++; return answer(201); }
    if (door !== '/entry') return answer(201, 'taken');
    if (!post) return held.has(i) ? answer(200, held.get(i)) : answer(404, 'no such entry');
    if (s.how === 'one' && working.has(i)) return answer(409, 'that entry is being worked on');
    working.add(i);
    const bytes = new Uint8Array(o.body), work = Array.isArray(s.work) ? s.work[first - 1] ?? 0 : s.work || 0;
    if (work) await Promise.race([wait(work), lost]).finally(() => working.delete(i));
    working.delete(i);
    if (s.how === 'no' || (s.how === 'closes' && !held.has(i) && at >= s.till)) return answer(400, `that round's entry closed at ${at}`);
    if (s.how === 'passing' && at < s.till) return answer(409, 'the gateways of that federation could not be checked just now');
    if (s.how === 'busy' && at < s.till) return answer(503, 'busy');
    holdAt(i, bytes);
    return s.how === 'deaf' ? lost : answer(201, entryId(decodeEntryContract(bytes)));
  };
  const client = new Client({ base: urls[0], core: {}, sign: async () => new Uint8Array(64), verify: () => true });
  client.nodes = KEYS; client.deliverTo(urls);
  client.stakeLock = { fields: FIELDS, needed: 5, claimFor: () => new Uint8Array(64), onNamed: () => named(() => posts.reduce((a, b) => a + b, 0)) };
  const { take } = EntryVotes.prototype;
  EntryVotes.prototype.take = function (o) { return take.call(this, { ...o, atOnce }); };
  try {
    client.join(ENTRY).catch((e) => { failed = e; });
    await until(() => failed || handedMs !== null, t0 + 200000);
    if (moreMs) { const end = nowMs + moreMs; setTimeout(() => {}, moreMs); await until(() => false, end); }
  } finally { EntryVotes.prototype.take = take; client.sleep = () => new Promise(() => {}); globalThis.fetch = () => new Promise(() => {}); timers = new Map(); }
  return { handedMs, why: failed && failed.message, nowhere: !!(failed && failed.nowhere), posts, claims };
}

/** mulberry32 */
const rng = (seed) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const HOW = ['yes', 'yes', 'yes', 'yes', 'yes', 'yes', 'yes', 'no', 'no', 'busy', 'lost', 'lost', 'lost', 'closes', 'deaf', 'silent'];
function mixture(seed) {
  const r = rng(seed), of = (a) => a[Math.floor(r() * a.length)];
  const seats = KEYS.map(() => ({ how: of(HOW), ms: 20 + Math.floor(r() * 400), till: Math.floor(r() * of([1000, 5000, 20000])), work: of([0, 0, 0, Math.floor(r() * 3000), Math.floor(r() * 18000)]), hides: r() < 0.08 }));
  for (const s of seats) if (s.how === 'busy') s.till = Infinity;
  return { seats, relayMs: of([0, 0, 200, 1500]) };
}

test('over many mixtures of what the seats do, the entry sent to all of them at once never joins later and never fails where the turns alone join', async () => {
  const wrong = [], seen = { both: 0, sooner: 0, onlyNew: 0, none: 0 };
  for (let seed = 1; seed <= 1000; seed++) {
    const { seats, relayMs } = mixture(seed), turns = await join(seats, { atOnce: false, relayMs }), all = await join(seats, { atOnce: true, relayMs });
    seen[all.handedMs === null ? 'none' : turns.handedMs === null ? 'onlyNew' : all.handedMs < turns.handedMs ? 'sooner' : 'both']++;
    if (turns.handedMs !== null && (all.handedMs === null || all.handedMs > turns.handedMs))
      wrong.push(`seed ${seed}: the turns alone handed the lock over after ${turns.handedMs} ms, all at once ${all.handedMs === null ? `failed (${all.why})` : `after ${all.handedMs} ms`}: ${JSON.stringify(seats)}, relayed after ${relayMs}`);
  }
  console.log('  1000 mixtures:', JSON.stringify(seen));
  assert.deepEqual(wrong.slice(0, 3), [], `${wrong.length} of 1000`);
  assert.ok(seen.both > 100 && seen.sooner > 100 && seen.none > 5 && seen.onlyNew > 0, 'the mixtures hold all kinds of joins');
});

const yes = { how: 'yes', ms: 60 }, no = { how: 'no', ms: 60 };
test('the fifth seat lost its first request and answers again by the home seat\'s yes: the lock is handed over no later than by the turns alone', async () => {
  const seats = [{ ...yes, work: 1000 }, yes, yes, yes, no, no, { how: 'out', ms: 60, till: 900 }];
  const turns = await join(seats, { atOnce: false }), all = await join(seats, { atOnce: true });
  assert.ok(turns.handedMs < 1500, `${turns.handedMs}`);
  assert.ok(all.handedMs !== null && all.handedMs <= turns.handedMs, `${all.handedMs} ms, by the turns alone ${turns.handedMs}`);
  assert.equal(all.posts[6], 2);
});

test('an early yes that comes after the seat\'s second post went out counts then, and the seat gets one claim', async () => {
  const seats = [{ ...yes, work: 1000 }, yes, yes, yes, no, no, { ...yes, work: [2000, 9000] }];
  const all = await join(seats, { atOnce: true, moreMs: 12000 });
  assert.ok(all.handedMs >= 2000 && all.handedMs < 2500, `${all.handedMs}`);
  assert.deepEqual([all.posts[6], all.claims], [2, [1, 1, 1, 1, 0, 0, 1]]);
});

test('a seat that refuses the second post while it works on the first, and then takes the first: the join stands by the early yes', async () => {
  const seats = [{ ...yes, work: 1000 }, yes, yes, yes, no, no, { how: 'one', ms: 60, work: 3000 }];
  const all = await join(seats, { atOnce: true, moreMs: 5000 });
  assert.ok(all.handedMs !== null && all.handedMs <= (await join(seats, { atOnce: false })).handedMs, `${all.handedMs}`);
  assert.deepEqual([all.posts[6], all.claims[6]], [2, 1]);
});

test('the join ends in refusals while a seat that had only its early post took the entry, or still works on it: it is not said that no seat has it', async () => {
  const late = { ms: 300, hides: true };   // its turn does not come before three seats refused
  for (const [what, seat] of [['took it', { how: 'yes', ...late }], ['still works on it', { how: 'yes', ...late, work: 9000 }], ['said nothing', { how: 'silent', ...late }]]) {
    const all = await join([no, no, no, no, no, no, seat], { atOnce: true });
    assert.match(all.why, /^the node refused the entry/, what); assert.equal(all.posts[6], 1, `${what}: posted to once, early`);
    assert.equal(all.nowhere, false, what);
  }
  const none = await join([no, no, no, no, no, no, { how: 'no', ...late }], { atOnce: true });
  assert.match(none.why, /^the node refused the entry/); assert.deepEqual([none.posts[6], none.nowhere], [1, true], 'every seat refused it');
});

test('no seat gets the entry before it is named on its lock: a page closed in between would not know which bytes are out (kanban #7814)', async () => {
  for (const atOnce of [true, false]) {
    let meanwhile = null; const seats = KEYS.map(() => yes);
    const all = await join(seats, { atOnce, named: async (posted) => { await wait(5000); meanwhile = posted(); } });
    assert.equal(meanwhile, 0, 'nothing was posted while the name was being written'); assert.ok(all.handedMs >= 5000, `${all.handedMs}`);
    const failed = await join(seats, { atOnce, named: async () => { throw new Error('the lock is another entry\'s'); } });
    assert.match(failed.why, /another entry's/); assert.deepEqual(failed.posts, KEYS.map(() => 0), 'nor when it cannot be named');
  }
});
