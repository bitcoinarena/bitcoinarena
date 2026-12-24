// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ONE OR TWO BAD MEMBERS OF A DRAWN COMMITTEE (kanban #6984, #6985): whatever they sign, for whom and when, the round has its certificate before it starts.
// A member that signed a seating with a dead seat in it, or two reserves that wait for each other, left it without one. Nine drawn, seven seats, whole agents.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seatingAgent } from '../src/seating-agent.js';
import { noSeen, seats } from './seating-seen-fixture.js';

const GRACE_TICK = 76000;   // the seats tick every 2 s, the grace ends at close + 75 s
const WAITED = 88000;       // and one SILENT_STEP_MS after that step
const nothing = () => ({ sig: null });
const bare = (e) => ({ ...e, sig: e.sig && noSeen(e.sig) });

/** Every honest seat holds the certificate of `seated` by close + `by`, and it stands. */
async function ends(options, seated, by) {
  let net = null;
  net = seats(typeof options === 'function' ? options(() => net) : options);
  await net.run();
  assert.equal(net.one, seated, net.trail());
  assert.ok(net.oneAt <= by, `at close + ${net.oneAt / 1000} s\n${net.trail()}`);
  for (const i of net.honest) assert.equal(net.stands(i), true, `seat ${i}`);
  return net;
}

test('#6984 a member signs a seating with a dead drawn seat in it: left at close + 76 s, as a silent one', async () => {
  const signs = (net) => ({ dishonest: { 3: () => ({ sig: net().signOver(3, '0123456') }) }, down: [1] });
  await ends({ dishonest: { 3: nothing }, down: [1] }, '0245678', GRACE_TICK);
  await ends(signs, '0245678', GRACE_TICK);
});

// seat 1 pushes its PRESENT and answers nobody: each seat leaves it out of its first seating (#979), and holds what it needs to go to the one with it in
test('#6984 the same, and the dead seat had sent its PRESENT: the others go to that seating first, and leave both when the grace ends', async () => {
  for (const from of [0, 70000]) {
    await ends((net) => ({ dishonest: { 1: nothing, 3: (e) => ({ sig: e.at >= from ? net().signOver(3, '0123456') : null }) }, cut: (_, to) => to === 1 }), '0245678', GRACE_TICK);
  }
});

test('#6985 two members silent, two reserves that each wait for the other: the five that signed hold the certificate one wait later', async () => {
  await ends({ dishonest: { 3: nothing, 5: nothing } }, '01246', WAITED);
  await ends({ dishonest: { 3: nothing, 5: bare } }, '01246', WAITED);
});

test('#6985 a silent member and a silent first reserve: the second reserve takes the seat', async () => {
  await ends({ dishonest: { 3: nothing, 7: nothing } }, '0124568', WAITED);
});

test('#6985 a second member goes silent once the seats left the first', async () => {
  await ends((net) => ({ dishonest: { 3: nothing, 5: () => ({ sig: net().signOver(5, '0123456') }) } }), '012468', WAITED);
});

test('#6985 one member hands nothing and an honest one is reached by a single seat from close + 30 s: the honest one keeps its seat', async () => {
  for (const answer of [nothing, bare]) await ends({ dishonest: { 3: answer }, cut: (from, to, at) => at >= 30000 && to === 5 && from !== 0 }, '0124567', WAITED);
});

test('#6985 two members each hand their signature to one other seat as the grace ends: handed on over the seating the seats left, the first seating stands', async () => {
  const to = (seat) => (e) => ({ sig: e.asker === seat && e.at >= GRACE_TICK ? e.sig : null });
  await ends({ dishonest: { 3: to(0), 5: to(1) } }, '0123456', GRACE_TICK + 6000);
});

test('two dishonest members sign any of the seatings, with a SEEN or without, for any seats, at any time: one certificate at every honest seat before the start', async () => {
  const failed = [];
  await Promise.all(Array.from({ length: 16 }, async (_, seed) => {
    let a = seed + 1;
    const rnd = () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };   // mulberry32
    const over = { 3: ['0123467', 5], 5: ['0124567', 3] }, plan = {};
    for (const x of [3, 5]) plan[x] = Array.from({ length: 9 }, () => ({ first: rnd() * 150000, later: 70000 + rnd() * 60000, seen: [rnd() < 0.7, rnd() < 0.7] }));
    let net = null;
    const answer = (x) => ({ asker, at }) => {
      const p = plan[x][asker], hand = (sig, seen) => (seen ? sig : noSeen(sig));
      return { sig: at >= p.first && at < 100000 ? hand(net.signOver(x, '0123456'), p.seen[0]) : null,
        relay: at >= p.later && at < 100000 ? [hand(net.signOver(x, over[x][0], { from: '0123456', member: over[x][1] }), p.seen[1])] : [] };
    };
    net = seats({ dishonest: { 3: answer(3), 5: answer(5) } });
    await net.run();
    if (!net.one || !net.honest.every((i) => net.stands(i))) failed.push(`seed ${seed}: ${net.honest.map((i) => net.certOf(i))}\n${net.trail()}`);
  }));
  assert.deepEqual(failed, [], failed.join('\n\n'));
});

test('what the seats send each other: no request more than past one silent member, and each answer hands on a bounded number of signatures', async () => {
  const run = async (dishonest) => {
    const sent = { requests: 0, most: 0, bytes: 0 };
    const agentOf = () => (o) => {
      const agent = seatingAgent({ ...o, fetcher: (...x) => { sent.requests++; return o.fetcher(...x); } });
      const { batchJsonOf } = agent;
      return Object.assign(agent, { batchJsonOf: (ids) => {
        const text = batchJsonOf(ids);
        for (const r of Object.values(JSON.parse(text).rounds)) sent.most = Math.max(sent.most, ...Object.values(r.relay || {}).map((l) => l.length));
        sent.bytes = Math.max(sent.bytes, text.length);
        return text;
      } });
    };
    const net = seats({ dishonest, agentOf });
    await net.run(74000); const before = sent.requests;
    await net.run(GRACE_TICK + 12000);
    return { ...sent, before, after: sent.requests - before };
  };
  const one = await run({ 3: nothing }), two = await run({ 3: nothing, 5: nothing });
  console.log(`  MEASURED: one silent member ${JSON.stringify(one)}; two ${JSON.stringify(two)}`);
  assert.ok(two.before <= one.before, 'until the grace ends');
  assert.ok(two.most <= 7 * 4 + 9, `${two.most} signatures handed on in one answer`);
  assert.ok(two.bytes < 100000, `${two.bytes} bytes in one answer`);
});
