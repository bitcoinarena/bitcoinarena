// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// HOSTING STANDING (kanban #3982, #3925 step 8, spec §25B.6, protocol 41): HOSTING_ATTEST, the draw of a node's nine probers and their times, the
// prober's signed probe ask, the no-standing root and its marker, the root that governs a census, and the bundle a root stands on. The byte
// vectors (attest body and id, root, prober order) were computed apart from this code (Python hashlib, kanban #3982 comment) and are kept.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';
import { toHex, fromHex } from '../src/hash.js';
import { HOSTING_VERSION, SUPPORTED_PROTOCOL_VERSIONS, TYPE_HOSTING_ATTEST, runsTwoZeroRule, PRESENCE_VERSION } from '../src/constants.js';
import { NETWORK_ID_REGTEST } from '../src/genesis-ids.js';
import { dutyMarkerOutput } from '../src/duty.js';
import {
  signHostingAttest, decodeHostingAttest, verifyHostingAttest, hostingAttestId, HOSTING_ATTEST_BYTES, drawHostingProbers, hostingProbeTime,
  signHostingProbeAsk, checkHostingProbeAsk, hostingStandingOf, hostingRoot, hostingMarkerOutput, hostingMarkersOf, governingHostingRoot,
  buildHostingBundle, checkHostingBundle, withHostingStanding, hostingSubjectsOf, runsHostingRule, HOSTING_PROBERS, HOSTING_PASSES, HOSTING_DAY_MS,
} from '../src/hosting-standing.js';

const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const secretOf = (i) => new Uint8Array(32).fill(i);
const keyOf = (i) => schnorr.getPublicKey(secretOf(i));
const signer = (i) => (d) => schnorr.sign(d, secretOf(i));
const NID = NETWORK_ID_REGTEST;
const DAY = 20600;
// twelve census nodes, one bond each (node 3 with two outputs), keys 0x11.. 0x1c
const NODES = Array.from({ length: 12 }, (_, i) => 0x11 + i);
const entryOf = (i, k = 0, sats = 100000n * BigInt(1 + (i % 3))) => ({ pubkey: keyOf(i), txid: new Uint8Array(32).fill(i).map((b, j) => (j === 31 ? k : b)), vout: k, bondSats: sats });
const ENTRIES = [...NODES.map((i) => entryOf(i)), entryOf(0x13, 1, 50000n)];

// kept: computed apart (Python 3, hashlib.sha256 tagged hashes over the same keys and fields), equal to this code's output
const VECTORS = {
  attestBody: '5800014f355bdcb7cc0af728ef3cceb9615d90684bb5b2ca5f859ab0f0b704075871aa000050786360e856310ce5d294e8be33fc807077dc56ac80d95d9cd4ddbd21325eff73f7010000019e66bb207b',
  attestId: '1b54d3075f2edcc7edf63666fb436e4b732cdd1dcc8d921f953ca348e07f7ce8',
  root: '5a4dab2b26c877380724224e66c6d005905a1a749f83cf67f72dfaeb56f8ef64',
  probersOfFirst: ['6360e856310ce5d294e8be33fc807077dc56ac80d95d9cd4ddbd21325eff73f7', 'c1252a71c9e1e3253aca075f230742835deeb50e39c7bf2ca5ca28babc7aa29b',
    '57eb3638f51f4dc5c8d5a7324b47df99e816cfcc5b5eb1245bc8c98029f9e674', 'd793631af7aa0e709439dd47fc001acd0b0727670b6670ea528ac83cb0127f4a',
    '74306da530af516569ccc486261db3dd67a4ee87f11c96c8ac14725dc07f293e', 'ff8adab52623bcb2717fc71d7edc6f55e98396e6c234dff01f307a12b2af1c99',
    'dcec806deb8da0774ec5a5d0f5097ffde1f70a9f40d44363bd3dc2dc2590ca5d', 'e4d24944ed947bc34ed14ea4b2e063aa27ebd8da658577a263f55a631c7f656a',
    '1d16453b3ab3132acb0a5bc16cc49690d819a585267a15cd5a064e2a0ad40599'],
  probeTimeAt: 1779848910597,
};

test('#3982 41 is spoken, runs the 2.0 rules, and its type byte and length are fixed', () => {
  assert.equal(HOSTING_VERSION, 41);
  assert.ok(SUPPORTED_PROTOCOL_VERSIONS.includes(41));
  assert.ok(runsTwoZeroRule(41, PRESENCE_VERSION), '41 includes 40');
  assert.ok(runsHostingRule(41) && !runsHostingRule(40) && !runsHostingRule(39));
  assert.equal(TYPE_HOSTING_ATTEST, 0x58);
  assert.equal(HOSTING_ATTEST_BYTES, 144);
  assert.equal(HOSTING_PROBERS, 9); assert.equal(HOSTING_PASSES, 5); assert.equal(HOSTING_DAY_MS, 86400000);
});

test('#3982 HOSTING_ATTEST: signed by the prober, read back, and nothing else stands', () => {
  const a = { node: keyOf(0x11), day: DAY, prober: keyOf(0x12), passed: true, at: 1779840000123 };
  const bytes = signHostingAttest(a, signer(0x12));
  assert.equal(bytes.length, HOSTING_ATTEST_BYTES);
  const body = toHex(bytes.subarray(0, 80)), id = toHex(hostingAttestId(a));
  console.log(`attest body ${body}\nattest id ${id}\nnode ${toHex(keyOf(0x11))} prober ${toHex(keyOf(0x12))}`);
  if (VECTORS.attestBody) { assert.equal(body, VECTORS.attestBody); assert.equal(id, VECTORS.attestId); }
  const v = verifyHostingAttest(bytes, { verify });
  assert.deepEqual(v, { ok: true, attest: { node: toHex(keyOf(0x11)), day: DAY, prober: toHex(keyOf(0x12)), passed: true, at: 1779840000123n } });
  assert.equal(decodeHostingAttest(bytes).passed, true);
  // a fail reads as one
  assert.equal(verifyHostingAttest(signHostingAttest({ ...a, passed: false }, signer(0x12)), { verify }).attest.passed, false);
  // signed by another key than the prober it names; one bit changed; trailing bytes; another type
  assert.match(verifyHostingAttest(signHostingAttest(a, signer(0x13)), { verify }).why, /not signed by the prober/);
  const flipped = bytes.slice(); flipped[40] ^= 1;
  assert.equal(verifyHostingAttest(flipped, { verify }).ok, false);
  assert.match(verifyHostingAttest(Uint8Array.from([...bytes, 0]), { verify }).why, /trailing/);
  const other = bytes.slice(); other[0] = 0x39;
  assert.match(verifyHostingAttest(other, { verify }).why, /not a HOSTING_ATTEST/);
  const two = bytes.slice(); two[75] = 2;
  assert.equal(verifyHostingAttest(two, { verify }).ok, false);
});

test('#3982 the probers: nine of the census, by bond, never the node itself, the same for everyone', () => {
  const subject = keyOf(0x11);
  const p = drawHostingProbers({ networkId: NID, day: DAY, subject, entries: ENTRIES });
  console.log(`probers of 0x11 on ${DAY}: ${p.map((k) => k.slice(0, 8)).join(' ')}`);
  if (VECTORS.probersOfFirst) assert.deepEqual(p, VECTORS.probersOfFirst);
  assert.equal(p.length, HOSTING_PROBERS);
  assert.ok(!p.includes(toHex(subject)), 'never itself');
  assert.equal(new Set(p).size, p.length, 'one key, one place (node 0x13\'s two outputs count once)');
  assert.deepEqual(drawHostingProbers({ networkId: NID, day: DAY, subject, entries: [...ENTRIES].reverse() }), p, 'order of the census does not matter');
  assert.notDeepEqual(drawHostingProbers({ networkId: NID, day: DAY + 1, subject, entries: ENTRIES }), p, 'another day, another draw');
  // a census of five: everyone else
  assert.equal(drawHostingProbers({ networkId: NID, day: DAY, subject, entries: ENTRIES.slice(0, 5) }).length, 4);
  // a prober's time is in its own ninth of the day
  for (let rank = 0; rank < HOSTING_PROBERS; rank++) {
    const t = hostingProbeTime({ networkId: NID, day: DAY, subject, prober: fromHex(p[rank]), rank });
    assert.equal(t.slotFromMs, DAY * 86400000 + rank * 9600000);
    assert.ok(t.atMs >= t.slotFromMs && t.atMs < t.slotToMs - 10 * 60000, `rank ${rank} at ${t.atMs}`);
    if (rank === 0) { console.log(`rank 0 tests at ${t.atMs}`); if (VECTORS.probeTimeAt) assert.equal(t.atMs, VECTORS.probeTimeAt); }
  }
});

test('#3982 the probe ask: signed by the prober for this node, seed, length and time', () => {
  const subject = keyOf(0x11), seed = '5e'.repeat(32), now = 1779840000000;
  const q = signHostingProbeAsk({ subject, seed, n: 16777216, prober: keyOf(0x12), atMs: now }, signer(0x12));
  assert.deepEqual(checkHostingProbeAsk(q, { subject, verify, nowMs: now + 1000 }), { ok: true, why: null });
  assert.match(checkHostingProbeAsk(q, { subject: keyOf(0x13), verify, nowMs: now }).why, /not signed/, 'an ask to another node');
  assert.match(checkHostingProbeAsk({ ...q, n: 1024 }, { subject, verify, nowMs: now }).why, /not signed/, 'another length');
  assert.match(checkHostingProbeAsk(q, { subject, verify, nowMs: now + 6 * 60000 }).why, /too far/, 'an old ask');
  assert.match(checkHostingProbeAsk({ ...q, sig: undefined }, { subject, verify, nowMs: now }).why, /census key/);
});

test('#3982 standing: five passes of distinct drawn probers, a prober\'s retry replaces its first word', () => {
  const subject = toHex(keyOf(0x11));
  const probers = drawHostingProbers({ networkId: NID, day: DAY, subject, entries: ENTRIES });
  const at = (p, passed, t = 1) => ({ node: subject, day: DAY, prober: p, passed, at: BigInt(t) });
  assert.equal(hostingStandingOf({ subject, day: DAY, probers, attests: probers.slice(0, 4).map((p) => at(p, true)) }).standing, false);
  assert.equal(hostingStandingOf({ subject, day: DAY, probers, attests: probers.slice(0, 5).map((p) => at(p, true)) }).standing, true);
  // a pass by a key not drawn, or of another day, does not count
  const stranger = toHex(keyOf(0x55));
  assert.equal(hostingStandingOf({ subject, day: DAY, probers, attests: [...probers.slice(0, 4).map((p) => at(p, true)), at(stranger, true)] }).standing, false);
  // the first word failed, the retry passed: a pass
  const s = hostingStandingOf({ subject, day: DAY, probers, attests: [...probers.slice(0, 4).map((p) => at(p, true)), at(probers[4], false, 1), at(probers[4], true, 2)] });
  assert.deepEqual([s.standing, s.fails], [true, []]);
});

test('#3982 the root and its marker: day, anchor and the sorted set, read back from a duty posting only', () => {
  const without = [toHex(keyOf(0x15)), toHex(keyOf(0x12))];
  const root = toHex(hostingRoot({ day: DAY, anchor: 812, noStanding: without }));
  console.log(`root ${root} over ${[...without].sort().join(',')}`);
  if (VECTORS.root) assert.equal(root, VECTORS.root);
  assert.equal(toHex(hostingRoot({ day: DAY, anchor: 812, noStanding: [...without].reverse() })), root, 'the set, not the order');
  assert.notEqual(toHex(hostingRoot({ day: DAY, anchor: 813, noStanding: without })), root, 'the anchor is in it');
  const out = hostingMarkerOutput(DAY, root);
  assert.equal(out.script.length, 42);
  const tx = rawTx([out, dutyMarkerOutput(DAY, 'rps-day')]);
  assert.deepEqual(hostingMarkersOf(tx), [{ day: DAY, root }]);
  // governs: the newest day's first confirmed, in a transaction that also carries a duty marker; none older than 3 days
  const r1 = toHex(hostingRoot({ day: DAY, anchor: 812, noStanding: [] })), r1b = toHex(hostingRoot({ day: DAY, anchor: 812, noStanding: without }));
  const r0 = toHex(hostingRoot({ day: DAY - 1, anchor: 700, noStanding: [] }));
  const view = { firstHeight: 100, blocks: [
    { transactions: [rawTx([hostingMarkerOutput(DAY - 1, r0), dutyMarkerOutput(DAY - 1, 'rps-day')])] },                    // 100
    { transactions: [rawTx([hostingMarkerOutput(DAY + 5, r0)])] },                                                               // 101: no duty marker
    { transactions: [rawTx([hostingMarkerOutput(DAY, r1), dutyMarkerOutput(DAY, 'rps-day')])] },                                  // 102: first of DAY
    { transactions: [rawTx([hostingMarkerOutput(DAY, r1b), dutyMarkerOutput(DAY, 'updown-day')])] },                             // 103: second of DAY
  ] };
  assert.deepEqual(governingHostingRoot(view, 103, { censusDay: DAY + 1 }), { day: DAY, root: r1, height: 102 });
  assert.deepEqual(governingHostingRoot(view, 101, { censusDay: DAY + 1 }), { day: DAY - 1, root: r0, height: 100 }, 'at the census height, not above');
  assert.equal(governingHostingRoot(view, 103, { censusDay: DAY + 4 }), null, 'older than 3 days: none');
  assert.equal(governingHostingRoot(view, 99, { censusDay: DAY }), null);
});

/** A bundle's world: the census, every node passed by its probers but `failing` (probers fail them), attests as hex. */
function world({ failing = [], entries = ENTRIES } = {}) {
  const held = [];
  for (const i of NODES) {
    const s = toHex(keyOf(i));
    for (const p of drawHostingProbers({ networkId: NID, day: DAY, subject: s, entries })) {
      const pi = NODES.find((j) => toHex(keyOf(j)) === p);
      const bytes = signHostingAttest({ node: s, day: DAY, prober: p, passed: !failing.includes(i), at: 1 }, signer(pi));
      held.push({ attest: verifyHostingAttest(bytes, { verify }).attest, hex: toHex(bytes) });
    }
  }
  return held;
}

test('#3982 the bundle: built from the attests, it stands; a forged or short one, or one hiding passes, does not', () => {
  const held = world({ failing: [0x14, 0x19] });
  const b = buildHostingBundle({ networkId: NID, day: DAY, anchor: 812, entries: ENTRIES, held });
  assert.deepEqual(b.noStanding, [toHex(keyOf(0x14)), toHex(keyOf(0x19))].sort());
  assert.equal(Object.keys(b.proofs).length, 10);
  for (const list of Object.values(b.proofs)) assert.equal(list.length, HOSTING_PASSES);
  const c = checkHostingBundle(b, { networkId: NID, root: b.root, entries: ENTRIES, verify });
  assert.equal(c.ok, true, c.why);
  assert.equal(c.standing.size, 10);
  // the census keeps only nodes with standing (node 0x13's two outputs both stay)
  const kept = withHostingStanding(ENTRIES, c.standing);
  assert.equal(kept.length, ENTRIES.length - 2);
  assert.deepEqual(hostingSubjectsOf(kept).length, 10);
  // the root posted is another set
  assert.match(checkHostingBundle(b, { networkId: NID, root: '00'.repeat(32), entries: ENTRIES, verify }).why, /does not hash/);
  // a node left out of the set and given no proof
  const noProof = { ...b, proofs: { ...b.proofs } }; delete noProof.proofs[toHex(keyOf(0x11))];
  assert.match(checkHostingBundle(noProof, { networkId: NID, root: b.root, entries: ENTRIES, verify }).why, /no proof that/);
  // a proof signed by a key not drawn for that node
  const s = toHex(keyOf(0x11));
  const drawn = new Set(drawHostingProbers({ networkId: NID, day: DAY, subject: s, entries: ENTRIES }));
  const outsider = NODES.find((j) => toHex(keyOf(j)) !== s && !drawn.has(toHex(keyOf(j))));
  const forged = { ...b, proofs: { ...b.proofs, [s]: [...b.proofs[s].slice(1), toHex(signHostingAttest({ node: s, day: DAY, prober: keyOf(outsider), passed: true, at: 1 }, signer(outsider)))] } };
  assert.match(checkHostingBundle(forged, { networkId: NID, root: b.root, entries: ENTRIES, verify }).why, /not drawn to test it/);
  // five copies of one prober's pass
  const same = { ...b, proofs: { ...b.proofs, [s]: Array(5).fill(b.proofs[s][0]) } };
  assert.match(checkHostingBundle(same, { networkId: NID, root: b.root, entries: ENTRIES, verify }).why, /1 distinct probers/);
  // A POSTER HIDING PASSES: it leaves 0x16 without standing although its probers passed it - a seat holding those passes refuses the root
  const hide = toHex(keyOf(0x16));
  const hidden = buildHostingBundle({ networkId: NID, day: DAY, anchor: 812, entries: ENTRIES, held: held.filter((x) => x.attest.node !== hide) });
  assert.ok(hidden.noStanding.includes(hide));
  assert.equal(checkHostingBundle(hidden, { networkId: NID, root: hidden.root, entries: ENTRIES, verify }).ok, true, 'a seat that holds nothing of it cannot tell');
  const seen = (node) => hostingStandingOf({ subject: node, day: DAY, attests: held.map((x) => x.attest), probers: drawHostingProbers({ networkId: NID, day: DAY, subject: node, entries: ENTRIES }) }).passes.length;
  assert.match(checkHostingBundle(hidden, { networkId: NID, root: hidden.root, entries: ENTRIES, verify, seen }).why, /holds 5 passing tests/);
  assert.equal(checkHostingBundle(b, { networkId: NID, root: b.root, entries: ENTRIES, verify, seen }).ok, true, 'the honest bundle stands at that seat');
  // a node that bonded after the anchor is in no bundle: kept out until it is tested (its first day)
  const late = entryOf(0x30);
  assert.equal(withHostingStanding([...ENTRIES, late], c.standing).some((e) => toHex(e.pubkey) === toHex(late.pubkey)), false);
});

test('#3982 a prober without standing is no prober: the probers are drawn from the filtered census', () => {
  const p = drawHostingProbers({ networkId: NID, day: DAY, subject: keyOf(0x11), entries: ENTRIES });
  const out = p[0];
  const filtered = ENTRIES.filter((e) => toHex(e.pubkey) !== out);
  const q = drawHostingProbers({ networkId: NID, day: DAY, subject: keyOf(0x11), entries: filtered });
  assert.ok(!q.includes(out));
  // subjects come from the unfiltered census: the node without standing is still tested
  const held = world({ entries: ENTRIES });
  const b = buildHostingBundle({ networkId: NID, day: DAY, anchor: 812, entries: ENTRIES, proberEntries: filtered, held });
  assert.ok(hostingSubjectsOf(ENTRIES).includes(out));
  assert.equal(checkHostingBundle(b, { networkId: NID, root: b.root, entries: ENTRIES, proberEntries: filtered, verify }).ok, true);
});

/** A version-2 transaction with one input and these outputs (no witness). */
function rawTx(outs) {
  const raw = []; const u32 = (n) => raw.push(n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255);
  u32(2); raw.push(1, ...new Array(32).fill(createHash('sha256').update(String(Math.random())).digest()[0])); u32(0); raw.push(0); u32(0xffffffff);
  raw.push(outs.length);
  for (const o of outs) raw.push(...new Array(8).fill(0), o.script.length, ...o.script);
  u32(0);
  return Uint8Array.from(raw);
}
