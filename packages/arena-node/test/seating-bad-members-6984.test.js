// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ONE OR TWO BAD MEMBERS OF A DRAWN COMMITTEE (kanban #6984, #6985): whatever they sign, for whom and when, the round has its certificate before it starts.
// A member that signed a seating with a dead seat in it, or two reserves that wait for each other, left it without one. Nine drawn, seven seats, whole agents.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seatingAgent } from '../src/seating-agent.js';
import { ROLE, hex, nodes, noSeen, seats } from './seating-seen-fixture.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const GRACE_TICK = 76000;   // the seats tick every 2 s, the grace ends at close + 75 s
const WAITED = 88000;       // and one SILENT_STEP_MS after that step
const PLANS = Number(process.env.ARENA_TEST_SEATING_PLANS || 8);   // random plans of two bad members; 32 were green on 2026-12-24
const mulberry32 = (a) => () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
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
test('#6984 the same, and the dead seat had sent its PRESENT: the others go to that seating first, leave the dead one when the grace ends and the member one wait later', async () => {
  for (const from of [0, 70000]) {
    await ends((net) => ({ dishonest: { 1: nothing, 3: (e) => ({ sig: e.at >= from ? net().signOver(3, '0123456') : null }) }, cut: (_, to) => to === 1 }), '0245678', WAITED);
  }
});

// RULED 2026-12-24 (#6985 c19948): a reserve signs once five others signed the same list and only reserves ranked below it are missing
test('#6985 two members silent, two reserves enter: the higher one signs on five, the lower one after everybody, seven seats at close + 76 s', async () => {
  for (const second of [nothing, bare]) {
    const net = await ends({ dishonest: { 3: nothing, 5: second } }, '0124678', GRACE_TICK);
    for (const [seat, n] of [[7, 5], [8, 6]]) assert.ok(net.logs[seat].some((l) => l.includes(`signed the seating of 7 that ${n} seated member(s) signed`)), net.trail());
  }
});

test('#6985 the lower reserve does not sign on five while the higher one is missing, and nobody leaves a third member', async () => {
  const net = seats({ dishonest: { 3: nothing, 5: nothing, 7: nothing } });
  await net.run();
  assert.equal(net.agents.get(8).mySignature(net.rid, ROLE), null, net.trail());
  for (const i of [0, 1, 2, 4, 6]) assert.equal(net.agents.get(i).mySignature(net.rid, ROLE).seated.length, 7, net.trail());
});

test('#6985 a reserve shown four valid signatures and one forged does not sign; with the fifth valid it does', async () => {
  for (const forged of [true, false]) {
    let net = null;
    const checked = [];
    const sixth = (e) => {
      if (e.at < GRACE_TICK) return { sig: e.sig };
      const sig = net.signOver(6, '0124678', { from: '0123456', member: 3 });
      return { sig: forged ? { ...sig, signature: '00'.repeat(64) } : sig };
    };
    net = seats({ dishonest: { 3: nothing, 5: nothing, 6: sixth }, onVerify: (seat, signature) => { if (seat === 7) checked.push(toHex(signature)); } });
    await net.run();
    const mine = net.agents.get(7).mySignature(net.rid, ROLE);
    if (forged) {
      assert.ok(checked.includes('00'.repeat(64)), 'it was shown the forged one');
      for (const i of [0, 1, 2, 4]) assert.ok(checked.includes(net.agents.get(i).mySignature(net.rid, ROLE).signature), `and seat ${i}'s\n${net.trail()}`);
      assert.equal(mine, null, net.trail());
    } else assert.equal(net.one, '0124678', net.trail());
  }
});

test('#6985 a silent member and a silent first reserve: the second reserve takes the seat', async () => {
  // two seconds past the wait: the reserve's 12 s count from the last higher-ranked signature kept, and seat 0 reads seat 6's one tick after its own
  await ends({ dishonest: { 3: nothing, 7: nothing } }, '0124568', WAITED + 2000);
});

test('#6985 a second member goes silent once the seats left the first', async () => {
  await ends((net) => ({ dishonest: { 3: nothing, 5: () => ({ sig: net().signOver(5, '0123456') }) } }), '0124678', WAITED);
});

// Seat 7 cannot reach seat 5 either: at close + 60 s it signs a seating without it, and goes to the one the others signed when the grace ends
test('#6985 one member hands nothing and an honest one is reached by a single seat from close + 30 s: the honest one keeps its seat', async () => {
  for (const answer of [nothing, bare]) await ends({ dishonest: { 3: answer }, cut: (from, to, at) => at >= 30000 && to === 5 && from !== 0 }, '0124567', WAITED);
});

test('#6985 two members each hand their signature to one other seat as the grace ends: handed on over the seating the seats left, the first seating stands', async () => {
  const to = (seat) => (e) => ({ sig: e.asker === seat && e.at >= GRACE_TICK ? e.sig : null });
  await ends({ dishonest: { 3: to(0), 5: to(1) } }, '0123456', GRACE_TICK + 6000);
});

// A MEMBER THAT SHOWS SOME SEATS ANOTHER FIRST SIGNATURE: they come to hold its real one too, and all go the same way
// RULED 2026-12-24 (#6984 c19973): a second signature without a justification counts over a seating the seat itself signed, and over no other
test('#6984 c19973: a member shows three seats a first signature over itself alone, the others its true one, with and without a silent member: all hold the true one and one certificate; a second one over a list the seat did not sign counts for nothing', async () => {
  for (const [silent, seated, by] of [[{}, '0123456', 14000], [{ 6: nothing }, '0123478', WAITED]]) {
    const shows = (net) => (e) => {
      if (e.at >= 20000) return { sig: net().signOver(5, '1234578') };
      return { sig: [2, 3, 4].includes(e.asker) ? net().signOver(5, '5') : e.at >= 10000 ? e.sig : null };
    };
    const net = await ends((n) => ({ dishonest: { 5: shows(n), ...silent } }), seated, by);
    for (const i of [0, 1, 2, 3, 4]) {
      const kept = net.dbs.get(i).prepare('SELECT seated FROM seat_sigs WHERE role = ? AND node = ?').all(ROLE, hex[5]).map((r) => JSON.parse(r.seated).map((k) => hex.indexOf(k)).join(''));
      // a certificate of the first seating carries the true one
      assert.ok(kept.includes('0123456') || net.certOf(i) === '0123456', `seat ${i} keeps ${kept}`);
      assert.equal(kept.includes('5'), i > 1, `seat ${i} keeps ${kept}: the other first one stays`);
      assert.ok(!kept.includes('1234578'), `seat ${i} keeps ${kept}`);
    }
  }
});

test('#6985 two members each show other seats a first signature over themselves alone: the first seating stands, no honest member is left', async () => {
  await ends((net) => ({ dishonest: {
    5: (e) => ({ sig: e.asker === 0 ? net().signOver(5, '5') : e.at < GRACE_TICK ? e.sig : net().signOver(5, e.at < WAITED ? '0123457' : '1234578', { from: '0123456', member: 6 }) }),
    6: (e) => ({ sig: e.asker !== 0 ? net().signOver(6, '6') : e.at >= 10000 ? e.sig : null }),
  } }), '0123456', GRACE_TICK);
});

test('#6985 a member signs the seating past a silent one at the last moment: the reserve that waited for it keeps its seat', async () => {
  await ends((net) => ({ dishonest: { 6: nothing,
    5: (e) => ({ sig: e.at < GRACE_TICK ? e.sig : null, relay: e.at >= WAITED ? [net().signOver(5, '0123457', { from: '0123456', member: 6 })] : [] }) } }), '0123457', WAITED + 2000);
});

// THE LATEST CERTIFICATE KNOWN: the honest seats sign 0123457, and at close + 74 s member 5's signature over 0123456 brings in member 6. Neither can be left early
// for signing nothing, so each costs a whole wait, the first one counted from close + 74 s
test('#6985 a PRESENT and a first signature shown at close + 74 s: two whole waits, and the certificate still stands before the start', async () => {
  const LATE = 74000;
  let net = null;
  net = seats({ cut: (from, to, at) => from === 6 && at < 0, dishonest: {
    5: (e) => ({ sig: e.at >= LATE ? net.signOver(5, '0123456') : null }),
    6: (e) => (e.at >= LATE ? { sig: net.signOver(6, '6') } : { sig: null, presents: e.presents.filter((p) => p.node !== hex[6]) }),
  } });
  await net.run(LATE - 2000);
  for (const i of [0, 1, 2, 3, 4]) assert.deepEqual(net.agents.get(i).mySignature(net.rid, ROLE).seated.map((k) => hex.indexOf(k)), [0, 1, 2, 3, 4, 5, 7], net.trail());
  await net.run(LATE);
  for (const i of [0, 1, 2, 3, 4]) assert.deepEqual(net.agents.get(i).mySignature(net.rid, ROLE).seated.map((k) => hex.indexOf(k)), [0, 1, 2, 3, 4, 5, 6], net.trail());
  await net.run();
  console.log(`  MEASURED: certificate of ${net.one} at close + ${net.one && net.oneAt / 1000} s`);
  assert.equal(net.one, '0123478', net.trail());
  assert.ok(net.oneAt < 120000, 'before the start');
  for (const i of net.honest) assert.equal(net.stands(i), true, `seat ${i}`);
});

// Seat 7 comes up two seconds before the close and hands its PRESENT to seats 4, 5 and 6 alone
test('#6985 a reserve whose PRESENT reached half of the seats before the close: past a silent member all go to the seating with it', async () => {
  let net = null;
  net = seats({ dishonest: { 3: nothing }, down: [7], cut: (from, to, at) => at < 0 && from === 7 && ![4, 5, 6].includes(to) });
  await net.run(118000, (at) => { if (at === -2000) net.boot(7); });
  assert.equal(net.one, '0124567', net.trail());
  assert.ok(net.oneAt <= GRACE_TICK + 4000, `at close + ${net.oneAt / 1000} s`);
  assert.equal(net.certOf(7), '0124567');
});

test('two dishonest members sign any of the seatings, with a SEEN or without, for any seats, at any time, other seats another first one: one certificate with every honest member of the first seating before the start', async () => {
  const failed = [];
  await Promise.all(Array.from({ length: PLANS }, async (_, seed) => {
    const rnd = mulberry32(seed + 1);
    const over = { 3: ['0123467', 5], 5: ['0124567', 3] }, plan = {};
    for (const x of [3, 5]) plan[x] = Array.from({ length: 9 }, () => ({ first: rnd() * 150000, later: 70000 + rnd() * 60000, seen: [rnd() < 0.7, rnd() < 0.7],
      // what it shows this seat before: nothing, or a first signature over some list with itself in it
      lure: rnd() < 0.5 ? null : nodes.map((_, i) => i).filter((i) => i === x || rnd() < 0.5).slice(0, 7).join('') }));
    let net = null;
    const answer = (x) => ({ asker, at }) => {
      const p = plan[x][asker], hand = (sig, seen) => (seen ? sig : noSeen(sig));
      const lure = p.lure && p.lure.includes(x) ? net.signOver(x, p.lure) : null;
      return { sig: at >= p.first && at < 100000 ? hand(net.signOver(x, '0123456'), p.seen[0]) : lure,
        relay: at >= p.later && at < 100000 ? [hand(net.signOver(x, over[x][0], { from: '0123456', member: over[x][1] }), p.seen[1])] : [] };
    };
    net = seats({ dishonest: { 3: answer(3), 5: answer(5) } });
    await net.run();
    if (!net.one || ![0, 1, 2, 4, 6].every((i) => net.one.includes(i)) || !net.honest.every((i) => net.stands(i))) failed.push(`seed ${seed}: ${net.honest.map((i) => net.certOf(i))}\n${net.trail()}`);
  }));
  assert.deepEqual(failed, [], failed.join('\n\n'));
});

// Links cut from the close until close + 90 s, nobody dishonest: even seeds cut the nine in two halves, odd ones cut each direction of each pair or not. A first
// failure at the close makes a seat try again at 30 s and at 90 s. The MEASURED lines are what 70bc968ee5's seating-agent.js is compared with.
// NOT THE FIRST SEATING where one half is three members and both reserves: the reserves sign those five at 30 s, the members when the grace ends. Four seats that died
// after their PRESENT look the same to them, and such a round has only that certificate
test('links cut for 90 s and no bad member: every seat ends with one certificate before the start, the first seating unless a half of five could end alone', async () => {
  const failed = [];
  const plans = await Promise.all(Array.from({ length: 16 }, async (_, seed) => {
    const rnd = mulberry32(seed + 101), order = nodes.map((_, i) => [rnd(), i]).sort((a, b) => a[0] - b[0]).map(([, i]) => i);
    const half = new Set(order.slice(0, 4)), pairs = nodes.map(() => nodes.map(() => rnd() < 0.5));
    const cut = seed % 2 ? (from, to) => pairs[from][to] : (from, to) => half.has(from) !== half.has(to);
    const net = seats({ cut: (from, to, at) => at >= 0 && at < 90000 && cut(from, to) });
    await net.run();
    const rest = nodes.map((_, i) => i).filter((i) => !half.has(i)), alone = seed % 2 === 0 && rest.includes(7) && rest.includes(8);
    if (net.one !== (alone ? rest.join('') : '0123456') || !net.honest.every((i) => net.stands(i))) failed.push(`seed ${seed}: ${net.honest.map((i) => net.certOf(i))}\n${net.trail()}`);
    return `${seed} ${seed % 2 ? 'pairs' : [...half].sort().join('')}: ${net.one} at ${net.one && net.oneAt / 1000} s`;
  }));
  console.log(`  MEASURED: ${plans.join('; ')}`);
  assert.deepEqual(failed, [], failed.join('\n\n'));
});

test('#6985 what one member can make a seat keep and check: one first signature beside those over seatings the seat signed, and junk SEENs within the budget of an answer', async () => {
  const checks = new Map();
  let net = null;
  const lists = ['5', '05', '15', '25', '35', '45', '56', '57', '58', '01257', '34578'];
  const answer = ({ sig, asker, at }) => ({ sig: at < 0 ? null : at % 4000 ? noSeen(net.signOver(5, '0123456')) : net.signOver(5, lists[(asker + at / 4000) % lists.length]),
    relay: sig ? Array.from({ length: 37 }, () => ({ ...sig, seen: { ...sig.seen, signature: '00'.repeat(64) } })) : [] });
  net = seats({ dishonest: { 5: answer, 6: nothing }, onVerify: (seat, _, at) => { const k = `${seat} at ${at}`; checks.set(k, (checks.get(k) || 0) + 1); } });
  await net.run(60000);
  const most = Math.max(...[...checks].filter(([k]) => Number(k.split(' at ')[1]) >= 20000).map(([, n]) => n));
  assert.ok(most >= 1 && most <= 10, `${most} signature checks of one seat in one tick`);
  await net.run();
  for (const i of net.honest) {
    const rows = (node) => net.dbs.get(i).prepare('SELECT COUNT(*) AS n FROM seat_sigs WHERE node = ?').get(node).n;
    assert.ok(rows(hex[5]) <= 1 + rows(hex[i]), `seat ${i} keeps ${rows(hex[5])} of the member's and signed ${rows(hex[i])}\n${net.trail()}`);
  }
  assert.equal(net.one, '0123478', net.trail());
});

test('what the seats send each other: after the grace as many requests as before #6984 or fewer, and up to 11 signatures handed on in an answer', async () => {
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
  // 70bc968ee5 under the same test: 424 and 392 requests, 6 and 5 signatures, 21,719 and 18,927 bytes
  assert.deepEqual([one.after, two.after], [424, 368], 'requests past the grace');
  assert.deepEqual([one.most, two.most], [11, 9], 'signatures handed on in one answer');
  assert.ok(one.bytes < 32000 && two.bytes < 28000, `${one.bytes} and ${two.bytes} bytes in one answer`);
});
