// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #8453 (gap in #4557): a census asked for 64 roots not judged yet at a time, each for BUNDLE_MISSING_MS, and the book kept the state of 256 and
// the verdicts of 512 - a stranger's hundreds of made-up hosting roots kept every census of 41 pending for hours, above ~256 for good.
// The book's clock here is a made-up one; a seat derives the census every 30 s and the seats' answers take made-up time.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { dutyMarkerOutput } from '../../arena-protocol/src/duty.js';
import { hostingMarkerOutput, hostingRoot, HOSTING_VERSION } from '../../arena-protocol/src/hosting-standing.js';
import { createHostingBook, BUNDLE_MISSING_MS } from '../src/hosting-book.js';
import { hostingCensus } from '../src/roster.js';

const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const keyOf = (i) => schnorr.getPublicKey(new Uint8Array(32).fill(i));
const NID = toHex(NETWORK_ID_REGTEST);
const DAY = 20600, MIN = 60000, STEP = 30000;

function rawTx(outs) {
  const raw = []; const u32 = (n) => raw.push(n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255);
  u32(2); raw.push(1, ...createHash('sha256').update(randomBytes(8)).digest()); u32(0); raw.push(0); u32(0xffffffff);
  raw.push(outs.length);
  for (const o of outs) raw.push(...new Array(8).fill(0), o.script.length, ...o.script);
  u32(0);
  return Uint8Array.from(raw);
}
const settle = async () => { for (let i = 0; i < 4; i++) await new Promise((r) => setImmediate(r)); };

/** A chain with the honest marker and K made-up ones that come before it, and one seat's book. `serve(root, clock)`: what the seats answer. */
function world(K, { serve = null, fetchWith = null } = {}) {
  const bundle = { day: DAY, anchor: 90, noStanding: [], proofs: {} };
  const honest = toHex(hostingRoot(bundle));
  bundle.root = honest;
  const forged = Array.from({ length: K }, () => toHex(randomBytes(32)));
  const header = (i) => { const h = new Uint8Array(80); new DataView(h.buffer).setUint32(68, (DAY + 1) * 86400 + 3600 + i * 60, true); return h; };
  const txs = [];
  for (let i = 0; i < K; i += 200) txs.push(rawTx([dutyMarkerOutput(0xbeef, 'x'), ...forged.slice(i, i + 200).map((r) => hostingMarkerOutput(DAY + 1, r))]));
  const view = { firstHeight: 92, blocks: [
    ...Array.from({ length: 8 }, () => ({ transactions: [] })),
    { transactions: [rawTx([hostingMarkerOutput(DAY, honest), dutyMarkerOutput(DAY, 'rps-day')])] },   // 100: honest
    { transactions: txs },                                                                             // 101: the stranger
    { transactions: [] },
  ].map((b, i) => ({ ...b, header: header(i) })) };
  const w = { now: (DAY + 1) * 86400000 + 3600000, honest, forged, bundle, asks: new Map(), sleepers: [], anchor: 90, readings: 0 };
  const t0 = w.now;
  w.minutes = () => (w.now - t0) / MIN;
  w.total = () => [...w.asks.values()].reduce((a, b) => a + b, 0);
  w.sleep = (ms) => new Promise((done) => w.sleepers.push({ at: w.now + ms, done }));
  const answer = fetchWith ? fetchWith(w) : async (root, accept) => {
    const b = serve ? serve(root, w) : root === honest ? bundle : null;
    return b && await accept(b) ? b : null;
  };
  w.book = createHostingBook({ db: new DatabaseSync(':memory:'), networkIdHex: NID, verify, nowMs: () => w.now,
    anchorCensus: async () => { w.readings++; return { ok: true, anchor: w.anchor, subjects: [], probers: [] }; },
    fetchBundle: (root, accept, how) => { w.asks.set(root, (w.asks.get(root) || 0) + 1); return answer(root, accept, how); } });
  const census = { ok: true, entries: [{ pubkey: keyOf(0x11), txid: new Uint8Array(32).fill(1), vout: 0, bondSats: 100000n }], leaves: [], root: new Uint8Array(32) };
  const contract = { protocolVersion: HOSTING_VERSION, censusHeight: 102, censusConfirmations: 1 };
  w.derive = () => hostingCensus(census, view, contract, { verdict: w.book.verdict, dayMs: 86400000 });
  // 30 s in steps of `by`: what sleeps till then wakes in its second
  w.pass = async (by = STEP) => {
    await settle();
    for (let t = 0; t < STEP; t += by) {
      w.now += by;
      const up = w.sleepers.filter((s) => s.at <= w.now);
      if (up.length) { w.sleepers = w.sleepers.filter((s) => s.at > w.now); for (const s of up) s.done(); await settle(); }
    }
  };
  w.until = async (mostMin, by) => {
    while (w.minutes() <= mostMin) { const c = w.derive(); if (c.ok) return c; await w.pass(by); }
    return null;
  };
  return w;
}

// [made-up roots, minutes until the census must be there]
for (const [K, most] of [[150, 15], [300, 15], [600, 15], [3000, 60]]) {
  test(`${K} made-up hosting roots: the honest root is judged and governs within ${most} min`, async () => {
    const w = world(K);
    const c = await w.until(6 * 60);
    console.log(`${K} made-up roots: ${c ? `census after ${w.minutes()} min` : 'still pending after 6 h'}, ${w.total()} asks`);
    assert.ok(c && w.minutes() <= most, `${K} made-up roots: ${c ? `${w.minutes()} min` : 'still pending after 6 h'}`);
    assert.equal(c.hosting.root, w.honest);
    // none was refused before its time: at least 3 asks each
    assert.ok(w.forged.every((r) => w.asks.get(r) >= 3), 'every made-up root was asked for at least 3 times');
  });
}

test('3000 made-up roots: the honest verdict holds for the day after, and the asks of a day are bounded', async () => {
  const w = world(3000);
  assert.ok(await w.until(60), 'derivable within the hour');
  const before = w.total(), from = w.minutes();
  while (w.minutes() - from < 24 * 60) {
    await w.pass();
    const c = w.derive();
    assert.ok(c.ok && c.hosting.root === w.honest, `the census stands at minute ${w.minutes()}: ${c.why || ''}`);
  }
  const day = w.total() - before;
  console.log(`3000 made-up roots: ${before} asks until judged, ${day} asks in the 24 h after`);
  assert.ok(day <= 64 * 2881, `${day} asks in a day: at most 64 per 30 s`);
  assert.ok(day >= 3000, 'the missing roots are still asked for');
  assert.equal(w.asks.get(w.honest), 1, 'the root that stands was fetched once');
});

test('600 made-up roots: a refused root whose bundle is served later governs again', async () => {
  let late = null;
  const w = world(600, { serve: (root, x) => (root === x.honest && late !== null && x.now >= late ? x.bundle : null) });
  const none = await w.until(20);
  assert.ok(none && !none.hosting, 'every root is missing: the census as before');
  late = w.now;
  for (let i = 0; i < 20; i++) { await w.pass(); const c = w.derive(); if (c.hosting) { assert.equal(c.hosting.root, w.honest); console.log(`governs ${(w.now - late) / MIN} min after it was served`); return; } }
  assert.fail('the honest root was not asked for again within 10 min');
});

test('600 made-up roots: an honest root refused on another anchor reading (a reorg) is judged again at once when the reading changes', async () => {
  const w = world(600);
  w.anchor = 91;
  const none = await w.until(20);
  assert.ok(none && !none.hosting, 'refused on the reading of anchor 91');
  const before = w.readings;
  for (let i = 0; i < 20; i++) { await w.pass(); w.derive(); }
  assert.ok(w.readings - before <= 21, `${w.readings - before} anchor readings in 20 derivations`);
  w.anchor = 90;
  const from = w.minutes();
  for (let i = 0; i < 6; i++) { await w.pass(); const c = w.derive(); if (c.ok && c.hosting) { console.log(`governs ${w.minutes() - from} min after the reading changed`); assert.equal(c.hosting.root, w.honest); return; } }
  assert.fail('not judged again within 3 min');
});

test('up to 64 candidates nothing changes: every root asked for every 30 s, refused after 10 min; nobody attacks: judged at the first ask', async () => {
  const w = world(60);
  const c = await w.until(60);
  assert.equal(w.minutes(), BUNDLE_MISSING_MS / MIN + 0.5);
  assert.equal(c.hosting.root, w.honest);
  assert.ok(w.forged.every((r) => w.asks.get(r) === 22), 'asked at 0, 30 s, ... 10 min, and again at the derivation that passes them over');
  const q = world(0);
  assert.equal(q.derive().pending, true);
  await q.pass();
  const one = q.derive();
  assert.equal(one.hosting.root, q.honest);
  assert.equal(q.total(), 1);
});

test('600 made-up roots while seats are dead or slow: still within 15 min, and at most 64 asks run at once', async () => {
  const { createBundleFetch, ASKS_AT_ONCE } = await import('../src/hosting-ask.js');
  const seats = ['dead-1', 'a', 'slow', 'b', 'dead-2', 'holder'];
  const asked = new Map(); let open = 0, most = 0;
  const w = world(600, { fetchWith: (x) => {
    const fetchBundle = createBundleFetch({ seats: () => seats, nowMs: () => x.now, askSeat: async (u, root) => {
      asked.set(u, (asked.get(u) || 0) + 1);
      await x.sleep(u.startsWith('dead') ? 10000 : u === 'slow' ? 9000 : 1000);
      if (u.startsWith('dead')) throw Object.assign(new Error('timed out'), { name: 'TimeoutError' });
      return u === 'holder' && root === x.honest ? x.bundle : null;
    } });
    return async (...a) => { open++; most = Math.max(most, open); try { return await fetchBundle(...a); } finally { open--; } };
  } });
  const c = await w.until(6 * 60, 1000);
  console.log(`dead and slow seats: ${c ? `${w.minutes()} min` : 'still pending after 6 h'}, ${w.total()} asks, most at once ${most}, per seat ${JSON.stringify(Object.fromEntries(asked))}`);
  assert.ok(c && w.minutes() <= 15, `${c ? w.minutes() : '> 360'} min`);
  assert.equal(c.hosting.root, w.honest);
  assert.ok(most <= ASKS_AT_ONCE, `${most} at once`);
});

test('600 made-up roots while the only seat that holds the honest bundle is slow: its root is not refused', async () => {
  const { createBundleFetch } = await import('../src/hosting-ask.js');
  for (const [name, ms] of [['slow', 2100], ['slower at times', 9000]]) {
    const w = world(600, { fetchWith: (x) => createBundleFetch({ seats: () => ['a', 'holder'], nowMs: () => x.now, askSeat: async (u, root) => {
      await x.sleep(u === 'holder' ? ms : 100);
      return u === 'holder' && root === x.honest ? x.bundle : null;
    } }) });
    const c = await w.until(60, 1000);
    assert.ok(c, `${name}: still pending`);
    assert.equal(c.hosting.root, w.honest, name);
  }
});

test('the seats are asked as before without `many`: a seat that timed out is asked again for the next root', async () => {
  const { createBundleFetch } = await import('../src/hosting-ask.js');
  let now = 0; const asked = [];
  const fetchBundle = createBundleFetch({ seats: () => ['dead', 'ok'], nowMs: () => now, askSeat: async (u, root) => {
    asked.push(u);
    if (u === 'dead') throw Object.assign(new Error('timed out'), { name: 'TimeoutError' });
    return { root };
  } });
  for (let i = 0; i < 2; i++) assert.equal((await fetchBundle('r')).root, 'r');
  assert.deepEqual(asked.splice(0), ['dead', 'ok', 'dead', 'ok']);
  for (let i = 0; i < 2; i++) assert.equal((await fetchBundle('r', null, { many: true })).root, 'r');
  assert.deepEqual(asked.splice(0), ['dead', 'ok', 'ok']);
  now += 60000;
  await fetchBundle('r', null, { many: true });
  assert.deepEqual(asked, ['dead', 'ok'], 'after its rest it is tried again');
});

{
const { createBundleFetch } = await import('../src/hosting-ask.js');
for (const [name, startS] of [['control: the third ask begins after the 10 minutes', 601], ['the third ask begins 2 s before the 10 minutes and ends after them', 598]]) test(name, async () => {
  let holderAsked = 0;
  const w = world(0, { fetchWith: (x) => createBundleFetch({ seats: () => ['a', 'holder'], nowMs: () => x.now, askSeat: async (u, root) => {
    if (u === 'holder' && root === x.honest) holderAsked++;
    x.now += u === 'holder' ? 2100 : root === x.honest ? 5000 : 10;
    return u === 'holder' && root === x.honest ? x.bundle : null;
  } }) });
  const made = async () => { await w.book.ensure(toHex(randomBytes(32)), { many: true }); };   // a made-up root: the holder is slow for nothing and rests
  await made(); await w.book.ensure(w.honest, { many: true });
  const first = w.now;
  w.now = first + 300000; await made(); await w.book.ensure(w.honest, { many: true });
  w.now = first + 590000; await made();
  w.now = first + startS * 1000; await w.book.ensure(w.honest, { many: true });
  const v = w.book.verdict(w.honest, { many: true });
  assert.ok(!v.refused, 'refused while the holder serves it');
});
}
