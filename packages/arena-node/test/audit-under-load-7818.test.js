// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE AUDITOR UNDER LOAD, AGAINST THE REAL AUDIT DESK (kanban #7818): every seat is createAuditDesk, which refuses an AUDIT signed more than
// 5 s before it arrives. Every AUDIT is taken, and none is signed over a list that leaves out an entry a late seat alone lists.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store.js';
import { createAuditDesk } from '../src/audit-seat.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { auditResultsHash, decodeAudit } from '../../arena-protocol/src/auditor.js';
import { RoundAuditor, auditorNet, readSeats } from '../src/round-auditor.js';

const id = (n) => new Uint8Array(32).fill(n), T0 = 1e12, KEY = id(8);
function heldClock() {
  const timers = new Set(), turns = async () => { for (let i = 0; i < 60; i++) await new Promise((go) => setImmediate(go)); };
  const c = { ms: 0 };
  c.setTimeout = (f, ms, ...a) => { const t = { at: c.ms + Math.max(1, ms || 0), f: () => f(...a) }; timers.add(t); t.unref = () => t; return t; };
  c.clearTimeout = (t) => { timers.delete(t); };
  c.signal = (ms) => { const x = new AbortController(); c.setTimeout(() => x.abort(new DOMException('timed out', 'TimeoutError')), ms); return x.signal; };
  c.run = async (p) => { let over = false; p.then(() => { over = true; }, () => { over = true; });
    for (;;) { await turns(); if (over) return p; const n = [...timers].sort((a, b) => a.at - b.at)[0]; assert.ok(n, `no timer set at ${c.ms} ms`); timers.delete(n); c.ms = n.at; n.f(); } };
  return c;
}
/** Runs `ok(clock)` with the process's timers on a held clock. */
async function onHeldClock(ok) {
  const clock = heldClock(), was = [AbortSignal.timeout, globalThis.setTimeout, globalThis.clearTimeout, performance.now];
  AbortSignal.timeout = clock.signal; globalThis.setTimeout = clock.setTimeout; globalThis.clearTimeout = clock.clearTimeout; performance.now = () => clock.ms;
  try { await ok(clock); } finally { [AbortSignal.timeout, globalThis.setTimeout, globalThis.clearTimeout, performance.now] = was; }
}
const E0 = 2, E1 = 5, SEATS = [...'abcdefg'];   // entries, seats
/** listMs(seat, round, askNo) -> ms or null (silent); holds(seat) -> entries; judgeMs: a seat's time for one AUDIT;
 *  refuse(seat, version): the status that seat answers to that AUDIT without judging it, or null;
 *  fail(seat, n, version): the n-th post to that seat of the round's version-th AUDIT breaks; hang(seat): it never answers an AUDIT;
 *  holds(seat, posted) also gets the number of AUDIT posts so far; round n closes n * apartMs after the first one's time */
const world = ({ rounds, closeS = 600, listMs = () => 50, holds = () => [E0], judgeMs = 50, fail = () => false, refuse = () => null, hang = () => false, apartMs = 1, truth = [E0], replayMs = 10, arrive = () => 0, closeAt = null }, ok) => onHeldClock(async (clock) => {
  const now = () => T0 + clock.ms, said = [], audits = [], posts = new Map(), versions = new Map(), asks = new Map();
  const full = auditResultsHash(truth.map((e) => ({ entryId: id(e), resultDigest: id(3) })));
  const desk = () => createAuditDesk({ db: openStore(':memory:'), now, verify: () => true, vrf: { verify: () => new Uint8Array(32), proofToHash: () => new Uint8Array(32) },
    contextFor: async (rid) => ({ ok: true, eligible: new Map([[toHex(KEY), 1n]]), total: 1n, closeMs: T0 + (closeAt ? closeAt(rid[0]) : closeS * 1000 + rid[0] * apartMs), resultsHash: full }) });
  const desks = Object.fromEntries(SEATS.map((s) => [s, desk()]));
  const wait = (ms, signal) => new Promise((go, no) => { if (ms !== null) clock.setTimeout(go, ms); signal?.addEventListener('abort', () => no(signal.reason), { once: true }); });
  const net = auditorNet({ seatsFor: () => SEATS.map((x) => `https://${x}.example`), committeeFor: () => [11, 12, 13, 14, 15, 16, 17].map(id), contractOf: () => ({ protocolVersion: 25, blockTicks: 1000 }), secret: id(1),
    votersFor: async (_r, urls) => urls.map((u) => toHex(id(11 + SEATS.indexOf(new URL(u).host[0])))),
    buildBundle: async () => ({ bundle: new Uint8Array(8), transcript: id(1), receipts: id(1), inputs: id(1) }),
    check: async () => ({ replayedRunId: toHex(id(3)), replayed: { outcome: 'DELIVERED', score: 7 } }), decodeEntry: (b) => ({ roundId: b.subarray(0, 32), id: b.subarray(32, 64), playerPubkey: id(0) }), entryIdOf: (e) => e.id,
    agreedRunsOf: ({ entries }) => ({ ok: true, runs: entries.map((e) => ({ entryId: e.entryId, runId: e.results[0] })) }), decodeResult: (b) => ({ result: { outcome: 'DELIVERED', score: 7 }, runId: b }), now, log: (m) => said.push(`${clock.ms} ${m}`),
    fetcher: async (url, init) => {
      const u = new URL(url), s = u.host[0];
      if (u.pathname === '/audit') {
        const body = new Uint8Array(init.body), a = decodeAudit(body.subarray(0, body.length - 64)), n = a.roundId[0];
        const all = versions.get(n) || [], hex = toHex(body);
        if (!all.includes(hex)) all.push(hex);
        versions.set(n, all);
        const k = s + hex, tries = posts.get(k) || 0; posts.set(k, tries + 1);
        const sent = { s, round: n, version: all.indexOf(hex), atS: clock.ms / 1000, whole: toHex(a.resultsHash) === toHex(full), ok: false };
        audits.push(sent);
        await wait(20, init.signal);   // the way there
        if (hang(s)) await wait(null, init.signal);
        if (fail(s, tries, sent.version)) throw new Error('connection reset');
        const no = refuse(s, sent.version, n);
        if (no) return new Response('no', { status: no });
        const got = await desks[s].take(body);   // the arrival is taken before the seat's replay
        sent.ok = got.ok; sent.why = got.why;
        if (got.ok) await wait(judgeMs, init.signal);   // refused by the cheap checks: at once
        return new Response(got.why || 'kept', { status: got.ok ? 201 : got.status });
      }
      const r = u.searchParams.get('round'), n = parseInt(r.slice(0, 2), 16), asked = (asks.get(s + n) || 0) + 1; asks.set(s + n, asked);
      await wait(listMs(s, n, asked), init.signal);
      return new Response(JSON.stringify({ entries: holds(s, audits.length).map((e) => ({ id: toHex(id(e)), entry: r + toHex(id(e)), results: [toHex(id(3))] })) }), { status: 200 });
    } });
  const auditor = new RoundAuditor({ selfKey: KEY, prove: () => id(1), outputOf: () => new Uint8Array(32), sign: () => new Uint8Array(64), eligibleFor: () => null, ...net, tickOf: () => null,
    replay: async (...a) => { await wait(replayMs); return net.replay(...a); },
    due: () => rounds.filter((n) => arrive(n) <= clock.ms).map((n) => ({ roundId: id(n), closeMs: T0 + (closeAt ? closeAt(n) : closeS * 1000 + n * apartMs) })), now, log: (m) => said.push(`${clock.ms} ${m}`) });
  auditor.drawOf = () => ({ drawn: true, pi: new Uint8Array(81) });
  const heldBy = (n) => SEATS.filter((s) => desks[s].held(id(n)).length).length;
  // a pass every 10 s until `endMs`, as the seat does while rounds come due
  const timed = (endMs) => clock.run((async () => { while (clock.ms < endMs) { await auditor.pass(); await new Promise((go) => clock.setTimeout(go, 10000)); } auditor.stop(); await auditor.settled(); })());
  await ok({ timed, clock, auditor, desks, desk, heldBy, said, audits, rounds, run: async (passes = 1) => clock.run((async () => { for (let i = 0; i < passes; i++) await auditor.pass(); await auditor.settled(); })()) });
});
const upTo = (n) => Array.from({ length: n }, (_, i) => i + 1);
const T = (name, more, ok) => test(name, { timeout: 60000 }, () => world(more, ok));

T('control: three rounds, all well: each AUDIT at all seven seats', { rounds: upTo(3) }, async (x) => {
  await x.run();
  assert.deepEqual(x.rounds.map(x.heldBy), [7, 7, 7], x.said.slice(0, 5).join('\n'));
});
T('every seat drops the first post at once: the second try, the same bytes, is taken by every seat', { rounds: [1], fail: (_s, n) => n === 0 }, async (x) => {
  await x.run();
  assert.equal(x.heldBy(1), 7, x.said.slice(-5).join('\n'));
  assert.deepEqual([...new Set(x.audits.map((a) => a.version))], [0]);
});
T('four seats refuse it for good (400): each is asked twice, and the round is done with the three that took it, long before its close', { rounds: [1], refuse: (s) => ('abcd'.includes(s) ? 400 : null) }, async (x) => {
  await x.run();
  assert.deepEqual(SEATS.map((s) => x.audits.filter((a) => a.s === s).length), [2, 2, 2, 2, 1, 1, 1]);
  assert.equal(x.heldBy(1), 3); assert.equal(x.auditor.done.get(toHex(id(1))), 'audited');
  assert.ok(x.clock.ms < 60000, `over after ${x.clock.ms} ms, not at the round's close`);
});
T('every seat answers the first AUDIT with 400 (a fault that passes, at a seat of before): a fresh one is held by a majority', { rounds: [1], refuse: (_s, version) => (version === 0 ? 400 : null) }, async (x) => {
  await x.run();
  assert.equal(x.heldBy(1), 7, x.said.slice(-5).join('\n'));
});
// three seats never answer and a fourth cannot take it: no round gets a majority, every round still gets its turn
for (const [what, more] of [['closes 1 ms apart', { closeS: 300 }], ['closes 2 s apart', { closeS: 240, apartMs: 2000 }]]) {
  T(`sixty rounds, three seats silent and a fourth refusing with 409, ${what}: every round's AUDIT is held by a seat`, { rounds: upTo(60), hang: (s) => 'efg'.includes(s), refuse: (s) => (s === 'd' ? 409 : null), ...more }, async (x) => {
    await x.run();
    assert.deepEqual(x.rounds.filter((n) => x.heldBy(n) < 3), []);
  });
}
T('an entry reaches the seats after their lists were read: they are read again, and the AUDIT with it is held by all', { rounds: [1], truth: [E0, E1], holds: (_s, posted) => (posted ? [E0, E1] : [E0]) }, async (x) => {
  await x.run();
  assert.equal(x.heldBy(1), 0, 'the pass that saw the old lists ends its sending');
  assert.equal(x.auditor.done.get(toHex(id(1))), undefined, 'not said to be audited');
  assert.equal(x.audits.length, 7, x.said.slice(-5).join('\n'));
  await x.run();
  assert.equal(x.heldBy(1), 7, x.said.slice(-5).join('\n'));
});
T('four seats cannot take it yet (409, their runs are not agreed): a fresh one goes to them alone, and is taken', { rounds: [1], refuse: (s, version) => ('abcd'.includes(s) && version < 2 ? 409 : null) }, async (x) => {
  await x.run();
  assert.equal(x.heldBy(1), 7); assert.equal(x.audits.filter((a) => 'efg'.includes(a.s)).length, 3);
});
for (const judgeMs of [1000, 3000, 6000]) T(`forty rounds, one replay a 100 ms, each seat takes ${judgeMs} ms for an AUDIT: each is held by a majority`, { rounds: upTo(40), judgeMs, replayMs: 100, closeS: 3600 }, async (x) => {
  await x.run(3);
  assert.deepEqual(x.rounds.filter((n) => x.heldBy(n) < 4), []);
});
// three honest seats are late once, then answer in 3 s; they alone list the entry E1
const LATE = { rounds: [1, 2], holds: (s) => ('efg'.includes(s) ? [E0, E1] : [E0]), truth: [E0, E1], listMs: (s, n) => ('efg'.includes(s) ? (n === 1 ? 9000 : 3000) : 50) };
T('three honest seats late once alone list an entry: no AUDIT leaves it out, and the round is not said to be audited', LATE, async (x) => {
  await x.run();
  assert.deepEqual(x.audits.filter((a) => a.round === 2), []);
  assert.equal(x.auditor.done.get(toHex(id(2))), undefined);
});
T('late seats that list what the others list: the AUDIT is signed after their answer, and every seat takes it', { rounds: [1, 2], listMs: LATE.listMs }, async (x) => {
  await x.run();
  assert.deepEqual(x.rounds.map(x.heldBy), [7, 7]);
  assert.ok(x.audits.filter((a) => a.round === 2).every((a) => a.atS >= 11), JSON.stringify(x.audits.filter((a) => a.round === 2)[0]));
});
T('three seats take the first AUDIT, the four others a fresh one: the node stays paid at each of them', { rounds: [1], fail: (s, _n, version) => 'defg'.includes(s) && version === 0 }, async (x) => {
  await x.run();
  assert.deepEqual([x.heldBy(1), ...new Set(x.audits.map((a) => a.version))], [7, 0, 1], x.said.slice(-5).join('\n'));
  assert.deepEqual(x.audits.filter((a) => a.version === 1).map((a) => a.s).sort(), [...'defg'], 'the fresh one only to the seats that did not take the first');
  const relays = SEATS.map((s) => `https://${s}.example`);
  const fetcher = async (url) => new Response(JSON.stringify({ audits: x.desks[new URL(url).host[0]].list(id(1), { full: true }) }), { status: 200 });
  const none = x.desk();
  for (const at of [x.desks.a, none]) {
    await x.clock.run(at.fromRelays(id(1), relays, { fetcher }));
    assert.deepEqual(at.held(id(1)), [toHex(KEY)]);
  }
  assert.equal(none.list(id(1), { full: true })[0].audit, x.desks.d.list(id(1), { full: true })[0].audit, 'the majority\'s');
});
T('a majority took the first AUDIT: no fresh one is signed for the seats that did not', { rounds: [1], fail: (s) => 'efg'.includes(s) }, async (x) => {
  await x.run();
  assert.deepEqual([x.heldBy(1), ...new Set(x.audits.map((a) => a.version))], [4, 0]);
  assert.ok(x.audits.every((a) => a.atS - x.audits[0].atS < 4), 'the same bytes only while the seat would take them');
});

// seats a to d answer at once, one of them with a list that decides nothing; e, f and g are late, e answers in 2 s
test('a late seat\'s answer is judged as it comes, not only what was there first', { timeout: 30000 }, () => onHeldClock(async (clock) => {
  const ms = { e: 2000, f: null, g: null };
  const read = (seat, _i, signal) => new Promise((go) => {
    if (ms[seat] !== null) clock.setTimeout(() => go(seat), ms[seat] ?? 50);
    signal.addEventListener('abort', () => go(null), { once: true });
  });
  let at = null;
  await clock.run(readSeats(SEATS, 7, 8000, read, new Set(), { isLate: (s) => 'efg'.includes(s), decides: async (some) => some.filter(Boolean).length >= 5 }).then((r) => { at = clock.ms; return r.full; }));
  assert.equal(at, 2000);
}));

// ONE SEAT THAT ANSWERS EVERY LIST AFTER 7.5 s: the lists of all due rounds are read one after the other
test('a hundred rounds due, one seat answers every list after 7.5 s: every round\'s AUDIT is held by a majority', { timeout: 110000 },
  () => world({ rounds: upTo(100), listMs: (s) => (s === 'g' ? 7500 : 50) }, async (x) => {
    await x.run();
    assert.deepEqual(x.rounds.filter((n) => x.heldBy(n) < 4), []);
  }));
test('a seat is late beside the others only: one seat behind them is named, a slow line of this node names none', { timeout: 30000 }, () => onHeldClock(async (clock) => {
  const slowOf = async (msOf) => {
    const read = (seat) => new Promise((go) => clock.setTimeout(() => go(seat), msOf(seat)));
    return (await clock.run(readSeats(SEATS, 7, 8000, read))).slow;
  };
  assert.deepEqual(await slowOf((s) => (s === 'g' ? 7500 : 50)), ['g']);
  assert.deepEqual(await slowOf(() => 7500), [], 'all seats slow');
  assert.deepEqual(await slowOf((s) => (s < 'e' ? 6000 : 7900)), [], 'answers that come in one after the other, 1.9 s apart');
  assert.deepEqual(await slowOf((s) => (s === 'g' ? 2100 : 50)), ['g'], 'more than 2 s after the majority');
  assert.deepEqual(await slowOf((s) => (s === 'g' ? 1900 : 50)), []);
}));

// the first AUDIT of the last of the 99 others under the order before this rule, measured
const LAST_FIRST_S = 255.8;
// 99 rounds come due in one minute and none of them gets a majority, so each turn lasts its 5 s; one more, due at 30 s, gets 409 for its first AUDIT
const DUE = 30000;
for (const afterS of [90, 150, 200, 240]) {
  test(`99 rounds without a majority, and one whose first AUDIT got 409 and closes ${afterS} s after it is due: it is held, the others lose one turn at most`, { timeout: 110000 },
    () => world({ rounds: upTo(100), hang: (s) => 'efg'.includes(s), refuse: (s, version, n) => (s === 'd' && n > 1) || (n === 1 && version === 0) ? 409 : null,
      arrive: (n) => (n === 1 ? DUE : n * 600), closeAt: (n) => (n === 1 ? DUE + afterS * 1000 : 600000 + n * 600) }, async (x) => {
      await x.timed(640000);
      assert.ok(x.heldBy(1) >= 3, `round 1 held by ${x.heldBy(1)}: ${[...new Set(x.audits.filter((a) => a.round === 1).map((a) => `${a.version}@${a.atS}`))].join(' ')}`);
      assert.deepEqual(x.rounds.filter((n) => x.heldBy(n) < 3), []);
      const lastFirst = Math.max(...x.rounds.slice(1).map((n) => x.audits.find((a) => a.round === n).atS));
      console.log(`first AUDIT of the last of the 99 others at ${lastFirst} s`);
      assert.ok(lastFirst <= LAST_FIRST_S + 5, `${lastFirst} s`);
    }));
}
