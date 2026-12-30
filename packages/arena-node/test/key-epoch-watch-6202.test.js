// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #6202: WHICH TABLES A SEAT WATCHES, WHEN IT SIGNS STALLED, AND WHICH EPOCH IT NAMES. Seven seats run server.js's own functions (the watch,
// the STALLED word, claimKeyOf, the GET /claim-key door), cut from its source and asking each other; the key store (dkg) is a small stand-in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { schnorr } from '@noble/curves/secp256k1.js';
import * as epochs from '../src/key-epochs.js';
import { keyEpochId } from '../src/dkg.js';
import { stakesOpenAtMs } from '../src/series-writer.js';
import { roundLockKeyOf } from '../src/settlement.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { DatabaseSync } from 'node:sqlite';
import { createEarlyReseat } from '../src/early-reseat-seat.js';
import * as claim from '../../arena-protocol/src/claim-key.js';
import { receiptsNeeded as roundThreshold } from '../../arena-protocol/src/genesis.js';

const src = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
const cut = (from, end) => { const a = src.indexOf(from); assert.ok(a > 0, from); return src.slice(a, src.indexOf(end, a) + end.length); };
const BODY = ['  function claimKeyOf(', '  function keyEpochHeaders(', '  function lockedToOther(', '  function keyWatchRound(', '  async function keyEpochWatchTable(', '  async function keyEpochWatch(', '  async function stallTable(', '  async function unattestedTable(']
  .map((n) => cut(n, '\n  }\n')).concat(src.includes('  const keptKeyOf = ') ? [cut('  const keptKeyOf = ', ';\n'), cut('  function stakesOpenAt(', '\n  }\n')] : []).join('\n');   // a source before #6273 has no keptKeyOf
const MAKE = cut('  function makeClaimKey(', '\n  }\n');
const DOOR = cut("      if (req.method === 'GET' && url.pathname === '/claim-key') {", '\n      }\n');
const b32 = (n) => new Uint8Array(32).fill(n);
const pk33 = (n) => Uint8Array.from([2, ...schnorr.getPublicKey(b32(n))]);
const RID = b32(0x71), LATER = b32(0x74), BASE = b32(0x72), TABLE = b32(0x73), K0 = pk33(0x33), K70 = pk33(0x34), MIN = 60000;

const idOf = (e) => keyEpochId(BASE, e);

/** Seven seats of one table. Per seat: keys [[epoch, key]] it holds, `pin` the key its locks of the first round name, `open`, `failed`, `silent`. */
function table({ stakeMsat = 1000n, rounds = [RID] } = {}) {
  const clock = { now: epochs.keyEpochSlotStart(100) + 2 * MIN };
  const secrets = [1, 2, 3, 4, 5, 6, 7].map(b32), nodes = secrets.map((s) => schnorr.getPublicKey(s));
  const contract = { nodes, stakeMsat, settlementSlots: 7 };
  const seats = secrets.map((secret, i) => {
    const s = { keys: [[0, K0]], pin: null, open: 0, failed: false, silent: false, asked: 0, words: [], made: 0, noted: [], wanted: new Set(),
      retired: new Set(), provenMs: -1, passed: [] };
    const top = () => s.keys[s.keys.length - 1];
    const dkg = { canDeal: true,
      servedKeyEpochOf: () => (top() ? top()[0] : 0), keyEpochOf: () => Math.max(s.open, top() ? top()[0] : 0),
      epochFor: (_n, { claimPk = null, served = false } = {}) => {
        const k = claimPk ? s.keys.find(([, pk]) => toHex(pk) === toHex(claimPk)) : null;
        if (claimPk && !k) return { ok: false, why: 'no share of that key' };
        const keyEpoch = k ? k[0] : served ? dkg.servedKeyEpochOf() : dkg.keyEpochOf();
        return { ok: true, baseId: BASE, epochId: idOf(keyEpoch), keyEpoch };
      },
      committeeEpochs: () => [0, ...s.keys.map(([e]) => e).filter((e) => e > 0)].map((keyEpoch) => ({ keyEpoch, epochId: idOf(keyEpoch) })),
      // `retired` holds the epochs whose dealer is proven crooked here; of: the signer nodes (the served key) or an epoch id
      retired: (of) => { const id = toHex(Array.isArray(of) ? idOf(dkg.servedKeyEpochOf()) : of); return s.keys.some(([e]) => s.retired.has(e) && toHex(idOf(e)) === id); },
      // as the real one (retired-key-doors-6273 tests it): a round that opened before the proof keeps the first key, a later one takes no retired key
      keyAtOpening: (_n, openMs) => (s.retired.has(0) && openMs <= s.provenMs ? { claimPk: K0 } : dkg.retired(_n) ? { retired: true } : {}),
      passOn: async (to, peers) => { s.passed.push([to, peers]); return 0; },
      lateReadDue: () => false,
      signerNodeFor: (_n, { claimPk } = {}) => { const k = claimPk ? s.keys.find(([, pk]) => toHex(pk) === toHex(claimPk)) : top(); return k ? { ok: true, pool: { groupPublicKey: k[1] } } : { ok: false }; },
      holdersOf: () => ({ ok: true, keyEpoch: dkg.servedKeyEpochOf(), holders: nodes.map(toHex).sort() }),
      claimKeyEpoch: (_n, pk) => { const k = s.keys.find(([, x]) => toHex(x) === toHex(pk)); return k && !s.unnumbered ? k[0] : null; },
      keyEpochClockOf: (_n, e) => epochs.keyEpochSlotStart(e), noteKeyEpoch: (_b, e, pk) => s.noted.push([e, toHex(pk)]),
      openKeyEpoch: (_n, e, clockMs) => { s.open = e; return { ok: true, fresh: true, seatingCloseMs: clockMs }; },
      stalledOf: () => (s.failed ? { ok: true, keyEpoch: s.open } : { ok: false }) };
    const lock = () => (s.pin ? { fields: { paymentImage: { kind: 'hash', bytes: '00'.repeat(32) }, amountMsat: '1000', claimPk: toHex(s.pin), refundPk: '02'.padEnd(66, '1'), expiration: 100 } } : null);
    const round = { pubkey: nodes[i], identity: { secret }, now: () => clock.now, get: (rid) => ({ contract: rid }), signerNodes: () => nodes,
      entriesOf: (rid) => (s.pin && toHex(rid) === toHex(RID) ? [{ entryId: b32(1) }] : []), stakeLock: lock, feeLock: () => null };
    const env = { stakesOpenAtMs, pastSeries: new Map(), series: [], ...epochs, ...claim, schnorr, toHex, fromHex, roundThreshold, roundLockKeyOf, dkg, round, claimKeyFor: null, shuttingDown: false, tableWriters: new WeakMap(), addressBook: {}, seating: null, CORS: {},
      wantedTables: s.wanted, writers: [{ template: {}, soonest: () => toHex(rounds[0]), startingWithin: () => rounds.map(toHex) }], seriesRound: (t) => t, tableAnchorOf: () => ({ anchorId: TABLE }), decodeRoundContract: (bytes) => ({ ...contract, committeeTimeMs: toHex(bytes) === toHex(LATER) ? 200n : 50n }),
      roster: { committeeFor: () => ({ ok: true, committee: [] }) }, endpointKeysOf: () => nodes.map((key, j) => ({ url: `http://n${j}`, key: toHex(key) })).filter((_, j) => j !== i),
      bytesUpTo: async (r) => new Uint8Array(await r.arrayBuffer()), claimKeyVoid: () => false, claimKeyAgain: () => {}, text: (res, code) => { res.writeHead(code, {}); res.end(null); },
      keyEpochOpenAnswer: (res) => { res.writeHead(409, {}); res.end(null); }, makeClaimKey: () => { if (s.wanted.has(toHex(TABLE))) s.made++; }, earlyReseat: { signWord: (w) => { s.words.push(w); return w; } },
      console: { log() {}, error: (m) => { throw new Error(m); } },
      chainTip: async () => 1000,
      fetch: async (u) => { s.asked++; const f = seats[Number(new URL(u).hostname.slice(1))]; if (f.silent) throw new Error('no answer'); return f.door(u); } };
    delete env.default;
    env.earlyReseat.attestPass = createEarlyReseat({ db: new DatabaseSync(':memory:'), me: nodes[i], sign: (d) => schnorr.sign(d, secret), verify: (a, m, k) => schnorr.verify(a, m, k), fetcher: env.fetch, tipHeight: async () => 1000, log() {} }).attestPass;
    Object.assign(s, new Function(...Object.keys(env), `let keyEpochPass = null; const keyEpochShort = new Map();\n${BODY}\n  const door = (req, url, res) => {\n${DOOR}\n  };
      const KEY_WATCH_ROUNDS = 256;
      return { watch: keyEpochWatch, stall: stallTable, unattested: (rid, c) => unattestedTable(rid, c, writers[0]), short: keyEpochShort, answer: door, keyOf: claimKeyOf };`)(...Object.values(env)));
    s.door = (u) => { let head; let out; s.answer({ method: 'GET' }, new URL(u), { writeHead: (status, headers) => { head = { status, headers }; }, end: (b) => { out = new Response(b, head); } }); return out; };
    s.word = () => s.stall(RID, contract); s.held = () => s.unattested(RID, { ...contract, committeeTimeMs: 50n });
    return s;
  });
  return { clock, seats, me: seats[0], silence: (...who) => seats.forEach((x, i) => { x.silent = who.includes(i); }) };
}
const SHORT = toHex(BASE);

test('(1) a restarted seat that holds its paid table\'s key watches it: 30 minutes short it opens the slot\'s epoch, and it joins one a member names', async () => {
  const { clock, me, seats, silence } = table();
  silence(4, 5, 6);                         // the key is attested by 4 of the 5 needed; nobody has asked this seat for anything since its start
  await me.watch();
  assert.ok(me.short.has(SHORT), 'the short key is counted from the first watch on');
  clock.now += 30 * MIN;
  await me.watch();
  assert.equal(me.open, 101, 'the running slot\'s epoch is opened');
  assert.equal(me.made, 1, 'and its key is made');
  const two = table(); two.silence(4, 5, 6); two.seats[1].open = 100;
  await two.me.watch();
  assert.deepEqual([two.me.open, two.me.made], [100, 1], 'a member names the running slot\'s epoch: joined');
  assert.equal(seats[0].asked, 12, 'six members asked once a watch');
});
test('(1) a table nobody wanted and whose key is not held, and a free one, stay unwatched and get no key', async () => {
  const t = table(); t.me.keys = [];
  await t.me.watch(); await t.me.watch({ shortOnly: true });
  assert.deepEqual([t.me.asked, t.me.made, t.me.wanted.size], [0, 0, 0]);
  const free = table({ stakeMsat: 0n });
  await free.me.watch();
  assert.deepEqual([free.me.asked, free.me.wanted.size], [0, 0], 'free, its key held');
});
test('(3) a slot that made no key: no STALLED word while the key served here is attested, one while it is short, one for a first key that never formed', async () => {
  const { clock, me, seats, silence } = table();
  me.wanted.add(toHex(TABLE));
  silence(4, 5, 6); seats[1].open = 100;
  await me.watch();
  assert.equal(me.open, 100, 'one short check and one member\'s word: joined');
  silence(); me.failed = true;
  await me.watch();
  await me.word();
  assert.equal(me.words.length, 0, 'the key is attested again: no word');
  silence(4, 5, 6);
  await me.watch();
  await me.word();
  assert.equal(me.words.length, 0, 'one bad check at the slot\'s end: no word');
  clock.now += 16 * MIN;
  await me.watch();
  await me.word();
  assert.equal(me.words.length, 1, 'really short: the word is signed');
  const none = table().me; none.keys = []; none.failed = true;
  await none.word();
  assert.equal(none.words.length, 1, 'no key ever formed: as before');
});
test('(4) GET /claim-key names the epoch of the key it attests: a round pinned to the older key says that one', () => {
  const { me } = table(), url = `http://n0/claim-key?round=${toHex(RID)}`;
  const said = async () => { const r = me.door(url); return [r.headers.get('x-claim-key-epoch'), toHex(claim.decodeClaimKeyAttestation(new Uint8Array(await r.arrayBuffer()).subarray(0, 100)).claimPk)]; };
  me.keys = [[0, K0], [70, K70]];
  return (async () => {
    assert.deepEqual(await said(), ['70', toHex(K70)]);
    me.pin = K0;
    assert.deepEqual(await said(), ['0', toHex(K0)]);
    me.unnumbered = true;
    assert.deepEqual(await said(), ['70', toHex(K0)], 'a key without a known number: the served one, as before');
  })();
});
test('(4) a seat that missed the newer key does not note the older one under the newer number', async () => {
  const { me, seats } = table();
  me.wanted.add(toHex(TABLE));
  for (const s of seats.slice(1)) { s.keys = [[0, K0], [70, K70]]; s.pin = K0; }
  await me.watch();
  assert.deepEqual(me.noted, []);
  assert.equal(me.short.size, 0);
});
test('(4) a round pinned here to another key than the served one is not counted: no join, no open, the kept count stays; the next round is counted as before', async () => {
  const { clock, me, seats, silence } = table();
  me.wanted.add(toHex(TABLE));
  for (const s of seats) { s.keys = [[0, K0], [70, K70]]; s.pin = K0; }
  seats[1].open = 100;
  await me.watch();
  assert.deepEqual([me.open, me.made, me.short.size], [0, 0, 0], 'the healthy newer key is not read as short, no word is followed');
  const kept = { keyEpoch: 70, since: clock.now - 40 * MIN };
  me.short.set(SHORT, kept);
  await me.watch();
  assert.equal(me.open, 0, 'nothing opened');
  assert.equal(me.short.get(SHORT), kept, 'the kept count is untouched');
  for (const s of seats) s.pin = null;
  silence(4, 5, 6); seats[1].open = 0;
  await me.watch();
  assert.equal(me.open, 100, 'an unpinned round: short for 30 minutes, opened');
  silence();
  await me.watch();
  assert.equal(me.short.size, 0, 'attested: the count ends');
});
test('(2) two members attest to one seat alone: it joins when three name the running slot, not when two do (ruling 22174)', async () => {
  for (const [names, open] of [[2, 0], [3, 100]]) {
    const { me, seats } = table(); me.wanted.add(toHex(TABLE));
    for (const s of seats.slice(1, 1 + names)) s.open = 100;
    await me.watch();
    assert.deepEqual([me.open, me.short.size], [open, 0], `${names} members`);
  }
});
test('(4) while the next round is locked to an older key the first later one that is not is asked: a dead key is followed in 30 minutes, a healthy one gets no STALLED word', async () => {
  for (const dead of [false, true]) {
    const { clock, me, seats, silence } = table({ rounds: [RID, LATER] });
    for (const s of seats) { s.keys = [[0, K0], [70, K70]]; s.pin = K0; }
    if (dead) silence(4, 5, 6);
    for (let m = 0; m <= 31; m++) { await me.watch(); await me.held(); clock.now += MIN; }
    assert.deepEqual([me.open, me.words.length > 0], dead ? [101, true] : [0, false], dead ? 'three seats gone' : 'all seven live');
  }
});
test('(4) every round locked to the older key: no word, no count', async () => {
  const { clock, me, seats } = table();
  for (const s of seats) { s.keys = [[0, K0], [70, K70]]; s.pin = K0; }
  for (let m = 0; m <= 31; m++) { await me.held(); clock.now += MIN; }
  assert.deepEqual([me.words.length, me.asked], [0, 0]);
});
test('(retired D) a retired key all seven seats attest: the next key epoch is opened at the next slot, without 30 minutes, until enough seats attest a newer key', async () => {
  const late = table(); late.me.retired.add(0); late.clock.now += 20 * MIN;
  await late.me.watch();
  assert.equal(late.me.open, 0, '22 minutes into slot 100: too late for its epoch');
  late.clock.now = epochs.keyEpochSlotStart(101);
  await late.me.watch();
  assert.deepEqual([late.me.open, late.me.made], [101, 1], 'opened as slot 101 begins, 9 minutes later');
  const early = table(); early.me.retired.add(0);
  await early.me.watch();
  assert.deepEqual([early.me.open, early.me.made], [100, 1], '2 minutes into slot 100: opened at the first watch');
  for (const [holders, after] of [[4, 101], [5, 100]]) {   // of the five needed
    const { clock, me, seats } = table(); me.retired.add(0);
    await me.watch();
    for (const s of seats.slice(1, 1 + holders)) s.keys.push([100, K70]);
    clock.now += epochs.keyEpochSlotStart(101) - epochs.keyEpochSlotStart(100);
    await me.watch();
    assert.deepEqual([me.open, me.short.size], [after, holders === 5 ? 0 : 1], `${holders} seats attest the newer key`);
  }
  const { clock, me } = table();
  for (let m = 0; m <= 31; m++) { await me.watch(); clock.now += MIN; }
  assert.deepEqual([me.open, me.made, me.short.size], [0, 0, 0], 'not retired: nothing is opened');
});
test('(retired E) every watch hands the committee\'s addresses to dkg.passOn, retired or not', async () => {
  for (const retired of [false, true]) {
    const { me, seats } = table(); if (retired) me.retired.add(0);
    for (let n = 1; n <= 2; n++) {
      await me.watch();
      assert.equal(me.passed.length, n, `watch ${n}, retired ${retired}`);
      const [to, peers] = me.passed[n - 1];
      assert.deepEqual(to.map(toHex), [1, 2, 3, 4, 5, 6, 7].map((k) => toHex(schnorr.getPublicKey(b32(k)))));
      assert.deepEqual(peers, seats.slice(1).map((_, j) => `http://n${j + 1}`));
    }
  }
});
test('(retired F) a FAILED epoch without a share here: one dkg.run while its late read is due, none after it, the STALLED word as before', async () => {
  const nodes = [1, 2, 3, 4, 5, 6, 7].map((k) => schnorr.getPublicKey(b32(k))), contract = { nodes, settlementSlots: 7, entryCloseMs: 0n };
  let due = true, stalled = 0; const runs = [], askedFor = [], timers = [];
  const dkg = { canDeal: true, qualified: true, epochFor: () => ({ ok: true, baseId: BASE, epochId: idOf(100), keyEpoch: 100 }), signerNodeFor: () => ({ ok: false }), epochFailed: () => true,
    lateReadDue: (id) => { askedFor.push(id); return due; }, namePeers() {}, endKeyEpoch: () => false,
    run: async (to, peers) => { runs.push([to, peers]); due = false; return { ok: false, failed: true, why: 'that epoch FAILED here' }; } };
  const env = { dkg, claimKeyFor: null, round: { get: () => ({ contract: [] }), pubkey: nodes[0], now: () => 0 }, decodeRoundContract: () => contract, tableAnchorOf: () => ({ anchorId: TABLE }), wantedTables: new Set([toHex(TABLE)]),
    toHex, claimKeyRuns: new Set(), claimKeyGaveUp: new Map(), stallTable: async () => { stalled++; }, committeePeers: () => ({ peers: ['http://n1', 'http://n2'] }), roster: { committeeFor: () => ({ ok: true, committee: [] }) },
    endpointKeysOf: () => [], addressBook: {}, roundThreshold, claimKeyTiming: () => ({}), timerPass: (_n, f) => f, runAgainIn: () => ({ waitMs: 1, had: 0 }), setTimeout: (f) => { timers.push(f); return {}; },
    CLAIM_KEY_EVERY_MS: 1, CLAIM_KEY_MAX_WAIT_MS: 1, CLAIM_KEY_MIN_TRIES: 1, console: { log() {}, error() {} } };
  const make = new Function(...Object.keys(env), `${MAKE}\n  return makeClaimKey;`)(...Object.values(env));
  assert.equal(make(RID), true, 'due: a run starts');
  assert.equal(make(RID), false, 'one run at a time');
  await new Promise((done) => { setImmediate(done); });
  assert.deepEqual([runs.length, stalled, timers.length, env.claimKeyRuns.size], [1, 1, 0, 0], 'one run, ended FAILED: the word, no further attempt');
  assert.deepEqual(runs[0], [nodes, ['http://n1', 'http://n2']]);
  assert.equal(make(RID), false, 'no longer due');
  await new Promise((done) => { setImmediate(done); });
  assert.deepEqual([runs.length, stalled], [1, 2], 'no second run, the word as before');
  assert.deepEqual([...new Set(askedFor)], [toHex(idOf(100))], 'asked by the epoch\'s hex id');
});
test('(retired D) once the newer key is made, the round that keeps the old one is not counted: a later round is watched, a healthy key is not followed by another', async () => {
  const { clock, me, seats } = table({ rounds: [RID, LATER] });
  for (const s of seats) { s.keys = [[0, K0], [70, K70]]; s.retired.add(0); s.provenMs = 100; }   // RID opened at 50, LATER at 200
  for (let m = 0; m <= 31; m++) { await me.watch(); await me.held(); clock.now += MIN; }
  assert.deepEqual([me.open, me.words.length, me.short.size], [0, 0, 0]);
});
test('(retired B) a round open when its key was retired keeps it, one that opens later is served the next key only', () => {
  const { me } = table(), key = (rid) => { const k = me.keyOf(rid); return k && toHex(k); };
  assert.deepEqual([key(RID), key(LATER)], [toHex(K0), toHex(K0)], 'not retired: served');
  me.retired.add(0); me.provenMs = 100;   // RID opened at 50, LATER opens at 200
  assert.deepEqual([key(RID), key(LATER)], [toHex(K0), null], 'retired, no newer key yet');
  me.keys.push([70, K70]);
  assert.deepEqual([key(RID), key(LATER)], [toHex(K0), toHex(K70)], 'the newer key is served');
});
