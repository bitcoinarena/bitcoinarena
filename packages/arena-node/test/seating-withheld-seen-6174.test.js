// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A SEATED MEMBER THAT WITHHOLDS ITS SEEN (kanban #6174): from protocol 22 a certificate carries every seated member's SEEN. A member that handed its
// seating signature without one was not silent (#1332 read the signature alone) and not complete, so one drawn seat left every round it was drawn for
// without its seats. It is now left at close + 75 s, as a member that hands nothing. Nine drawn, seven seats; seat 3 is the dishonest one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seats, nodes, noSeen, certificateOf, hex, ROLE } from './seating-seen-fixture.js';
import { decodeJustification } from '../../arena-protocol/src/seating.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const X = 3, FIRST = '0123456', PAST_X = '0124567';
const GRACE_TICK = 76000;   // the seats tick every 2 s, the grace ends at close + 75 s
const nothing = () => ({ sig: null });
const bare = (e) => ({ ...e, sig: e.sig && noSeen(e.sig) });
const seenWhen = (when) => (e) => (when(e) ? { sig: e.sig } : bare(e));

// after `of` (2 seats), `present` (1), the member and the signature: the 32 bytes of `bound`
const setUnused = (bytes) => { bytes[2 + 2 * 32 + 2 + 32 + 32 + 64] = 1; };
// a present list of `n` keys, the last reserve among them
const present = (n) => [...Array.from({ length: n - 1 }, (_, i) => Uint8Array.from({ length: 32 }, (_, b) => (b === 1 ? i >> 8 : b === 2 ? i & 255 : 0))), nodes[8].pubkey];
const reboundOver = (n) => (net) => { let made; return (e) => ({ sig: e.sig && (made ??= net().rebound(X, e.sig, undefined, present(n))) }); };

// form: [what seat 3 hands, the seating every honest seat ends on, by when]
const forms = {
  'nothing at all (the control)': [() => nothing, PAST_X, GRACE_TICK],
  'its signature, no SEEN': [() => bare, PAST_X, GRACE_TICK],
  'a SEEN whose signature does not verify': [() => (e) => ({ sig: e.sig && { ...e.sig, seen: { ...e.sig.seen, signature: '00'.repeat(64) } } }), PAST_X, GRACE_TICK],
  'a SEEN that is no lists': [() => (e) => ({ sig: e.sig && { ...e.sig, seen: { present: 'all', leftOut: null, signature: 7 } } }), PAST_X, GRACE_TICK],
  'a signed SEEN no certificate can carry (it says the census left out a drawn seat)': [(net) => (e) => ({ sig: e.sig && net().reseen(X, e.sig, { leftOut: [hex[8]] }) }), PAST_X, GRACE_TICK],
  'a signature bound to a justification, as a certificate carries it': [(net) => (e) => ({ sig: e.sig && net().rebound(X, e.sig) }), FIRST, 2000],
  'a signature bound to a justification no certificate can carry (a byte set in the field a silent step does not use)':
    [(net) => (e) => ({ sig: e.sig && net().rebound(X, e.sig, setUnused) }), PAST_X, GRACE_TICK],
  'a signature bound to a justification that lists 4,096 keys of no node of the round (kanban #6617)': [reboundOver(4096), PAST_X, GRACE_TICK],
  'a signature bound to a justification larger than a certificate may be': [reboundOver(40000), PAST_X, GRACE_TICK],
  'the same good justification each tick, read once and then taken as held (#5943), with a SEEN no certificate can carry':
    [(net) => (e) => ({ sig: e.sig && net().reseen(X, net().rebound(X, e.sig), { leftOut: [hex[8]] }) }), PAST_X, GRACE_TICK],
  'a good justification, and from close + 20 s the same with a byte set': [(net) => (e) => ({ sig: e.sig && (e.at < 20000 ? noSeen : (x) => x)(net().rebound(X, e.sig, e.at < 20000 ? undefined : setUnused)) }), FIRST, 20000],
  'its SEEN to three seats only': [() => seenWhen((e) => e.asker < 3), FIRST, 2000],
  'its SEEN to one seat at close + 74 s': [() => seenWhen((e) => e.asker === 0 && e.at >= 74000), FIRST, 74000],
  'its SEEN to one seat just after the others left it': [() => seenWhen((e) => e.asker === 0 && e.at >= 78000), PAST_X, GRACE_TICK],
  'another SEEN to every second seat': [(net) => (e) => ({ sig: e.sig && net().reseen(X, e.sig, { present: hex.slice(0, 7 + (e.asker % 2)) }) }), FIRST, 2000],
};
for (const [form, [answer, seated, by]] of Object.entries(forms)) {
  test(`#6174 a member hands ${form}: every honest seat holds the certificate of ${seated} by close + ${by / 1000} s`, async () => {
    let net = null;
    net = seats({ dishonest: { [X]: answer(() => net) } });
    await net.run();
    assert.equal(net.one, seated, net.trail());
    assert.ok(net.oneAt <= by, `at close + ${net.oneAt / 1000} s\n${net.trail()}`);
    for (const i of net.honest) assert.equal(net.stands(i), true, `seat ${i}`);
  });
}

test('#6174 a justification held here is not checked again (#5943) until its member hands it for the seating past a silent one', async () => {
  let net = null;
  const checks = [];   // without a SEEN for the second seating no certificate of it is checked, so each check below is of the handed signature
  const over = (e, seated) => net.reseen(5, net.rebound(5, { ...e.sig, seated: [...seated].map((i) => hex[i]) }), {});
  net = seats({ dishonest: { [X]: nothing, 5: (e) => ({ sig: e.sig && (e.at <= GRACE_TICK ? over(e, FIRST) : noSeen(over(e, PAST_X))) }) }, onVerify: (seat, signature, at) => checks.push({ seat, signature: toHex(signature), at }) });
  await net.run(82000);
  const held = net.dbs.get(0).prepare('SELECT justification FROM seat_sigs WHERE node = ? AND justification IS NOT NULL').all(hex[5]);
  // both: its justification leaves no seating held here, but seat 0 signed the second seating itself (RULED 2026-12-24, #6984 c19973, kanban #6985)
  assert.equal(held.length, 2, net.trail());
  const [step, second] = held.map((r) => toHex(decodeJustification(new Uint8Array(r.justification)).signature));
  assert.equal(step, second, 'one silent step under both');
  for (const i of net.honest.filter((n) => n < 7)) {
    const at = checks.filter((c) => c.seat === i && c.signature === step).map((c) => c.at);
    assert.ok(at.some((t) => t <= 2000), `seat ${i} at ${at}`);
    assert.deepEqual(at.filter((t) => t > 2000 && t <= GRACE_TICK), [], `seat ${i} at ${at}`);
    assert.equal(at.filter((t) => t > GRACE_TICK).length, 1, `seat ${i} at ${at}: the second one once, then taken as held`);
  }
});

test('#6174 all honest: the first seating stands at the first tick after the close, nobody is left', async () => {
  const net = seats({});
  await net.run(90000);
  assert.deepEqual([net.one, net.oneAt], [FIRST, 0], net.trail());
});

test('#6174 two members withhold, one reserve to take in: seated past both at close + 76 s, as past two silent ones', async () => {
  for (const dishonest of [{ 3: nothing, 5: nothing }, { 3: bare, 5: bare }, { 3: nothing, 5: bare }]) {
    const net = seats({ dishonest, down: [8] });
    await net.run();
    assert.deepEqual([net.one, net.oneAt], ['012467', GRACE_TICK], net.trail());
  }
});

test('#6174 the member completes and posts the seating the others left: the one past it stands everywhere and no pair is kept as equivocation', async () => {
  const net = seats({ dishonest: { [X]: bare } });
  await net.run(90000);
  assert.equal(net.one, PAST_X, net.trail());
  const late = certificateOf(net, [...FIRST].map(Number));
  for (const i of net.honest) assert.equal(net.agents.get(i).keepCert(net.rid, ROLE, late).superseded, true, `seat ${i}`);
  await net.run();
  assert.equal(net.one, PAST_X, net.trail());
  for (const i of net.honest) assert.deepEqual(net.agents.get(i).equivocationOf(net.rid), [], `seat ${i}`);
});

test('#6174 an honest member only one seat reaches after the close is kept: its SEEN goes on with its signature', async () => {
  const net = seats({ cut: (from, to, at) => at >= 0 && to === X && from !== 0 });
  await net.run(90000);
  assert.equal(net.one, FIRST, net.trail());
  assert.ok(net.oneAt <= 4000, `at close + ${net.oneAt / 1000} s`);
});

test('#6174 every seat restarted at close + 40 s and at close + 78 s still ends past the member that withholds its SEEN', async () => {
  const net = seats({ dishonest: { [X]: bare } });
  await net.run(118000, (at) => { if (at === 40000 || at === 78000) for (const i of net.honest) net.boot(i); });
  assert.equal(net.one, PAST_X, net.trail());
  assert.equal(net.oneAt, GRACE_TICK, net.trail());
});

test('#6174 a SEEN is kept with a signature over a seating the seat moves to later: it certifies from what it read, not reaching those members again', async () => {
  // seat 0 left seat 6 out of its first seating (#979) and is cut off from the close on, but for one tick: at close + 32 s it reads every other member's
  // signature over the seating with seat 6 in, and moves there
  const net = seats({ cut: (from, to, at) => (from === 0 && at !== 32000 && (to === 6 || at >= 2000)) || (to === 0 && at >= 0) });
  net.at = -58000;
  await net.run(70000);
  assert.ok(net.logs[0].some((l) => /^32s .*re-signed the seating of 7/.test(l)), net.trail());
  assert.equal(net.certOf(0), FIRST, net.trail());
});
