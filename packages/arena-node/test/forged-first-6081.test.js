// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Regression tests for kanban #6081: a PlayerResult that is forged, non-encodable,
// or of another round or player, placed ahead of real records, must not spend a
// signer's vote or throw, and byte-identical copies of an already-checked record
// are dropped before any signature check.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { schnorr } from '@noble/curves/secp256k1.js';
import { verifiedFinal, runId } from '../src/verdict.js';
import { agreedRunsOf } from '../src/audit-seat.js';
import { auditorNet, auditRunFetch } from '../src/round-auditor.js';
import { joinAuditRuns, readAuditRun, settledEntries } from '../src/arbiter.js';
import { h2hAuditorNet } from '../src/h2h-auditor.js';
import { taggedHash, toHex } from '../../arena-protocol/src/hash.js';
import { encodePlayerResult, decodePlayerResult, splitSignedResult, resultId, joinSignedResult, RESULT_BYTES, FRONT_MODE } from '../../arena-protocol/src/result.js';
import { TYPE_RESULT_FRONT } from '../../arena-protocol/src/constants.js';
import { DELIVERED } from '../../arena-protocol/src/payout.js';
import { encodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { transcriptBytesHash } from '../../arena-protocol/src/posting.js';

const fill = (n) => new Uint8Array(32).fill(n);
const RID = fill(9);
const EID = fill(8);
const CONTRACT = { gameVerifySlots: 7, protocolVersion: 39 };
const seat = (i) => {
  const secret = taggedHash('test/forged-first-6081/seat', Uint8Array.of(i));
  return { secret, pubkey: schnorr.getPublicKey(secret) };
};
const SEATS = Array.from({ length: 7 }, (_, i) => seat(i));
const COMMITTEE = SEATS.map((s) => s.pubkey);
const URLS = SEATS.map((_, i) => `http://seat${i}`);

const resultOf = (s, score = 7) => ({
  roundId: RID,
  playerPubkey: fill(5),
  outcome: DELIVERED,
  score,
  transcriptHash: fill(6),
  simCoreHash: fill(7),
  nodePubkey: s.pubkey,
});
const signed = (s, r) => joinSignedResult(encodePlayerResult(r), schnorr.sign(resultId(r), s.secret));
const signFor = (s, score = 7) => signed(s, resultOf(s, score));
const flipSigBit = (bytes, at = bytes.length - 1, mask = 1) => {
  const c = bytes.slice();
  c[at] ^= mask;
  return c;
};
const nonEncodableMode0 = (good) =>
  Uint8Array.of(TYPE_RESULT_FRONT, ...good.subarray(1, RESULT_BYTES), ...new Uint8Array(10), ...good.subarray(RESULT_BYTES));
const nonEncodableMismatchedFront = (good) => {
  const front = Uint8Array.of(3, 0, 0, 0, 100, 0, 0, 0, 200, FRONT_MODE.LIVE); // FLAT (3) with open 100 != close 200
  return Uint8Array.of(TYPE_RESULT_FRONT, ...good.subarray(1, RESULT_BYTES), ...front, ...good.subarray(RESULT_BYTES));
};

const decodeResult = (b) => { const r = decodePlayerResult(splitSignedResult(b).body); return { result: r, runId: runId(r) }; };

const runEntriesFor = async (firstSeatResults, allGood) => {
  const fetcher = async (u) => {
    const i = URLS.findIndex((x) => u.startsWith(`${x}/`));
    const results = (i === 0 ? firstSeatResults : allGood).map(toHex);
    return new Response(JSON.stringify({ entries: [{ id: toHex(EID), entry: '00', results }] }), { status: 200 });
  };
  const net = auditorNet({
    seatsFor: () => URLS,
    committeeFor: () => COMMITTEE,
    contractOf: () => CONTRACT,
    decodeEntry: () => ({ roundId: RID, playerPubkey: fill(5) }),
    entryIdOf: () => EID,
    agreedRunsOf,
    decodeResult,
    fetcher,
    log: () => {},
    now: () => 0,
  });
  return net.entriesFor(RID);
};

test('forged records placed in front of real ones do not use up a signer vote', () => {
  const good = SEATS.map((s) => signFor(s, 7));
  const bad = good.map((b) => flipSigBit(b));

  const out = verifiedFinal([...bad, ...good], { contract: CONTRACT, signerNodes: COMMITTEE });
  assert.equal(out.ok, true, out.why);
  assert.equal(out.final, true, out.why);
  assert.equal(out.agreed, 7);
  assert.equal(out.forged, 7);
  assert.equal(out.doubled, 0);
  assert.equal(out.verified, 7);
  assert.equal(out.runId, toHex(runId(resultOf(SEATS[0], 7))));

  const three = verifiedFinal([...bad.slice(0, 3), ...good], { contract: CONTRACT, signerNodes: COMMITTEE });
  assert.equal(three.ok, true, three.why);
  assert.equal(three.final, true, three.why);
  assert.equal(three.agreed, 7);
  assert.equal(three.forged, 3);
  assert.equal(three.verified, 7);
});

test('a record that decodes but fails resultId encoding is counted as forged and does not throw', () => {
  const good = SEATS.map((s) => signFor(s, 7));
  const mode0 = nonEncodableMode0(good[0]);
  const mismatch = nonEncodableMismatchedFront(good[1]);

  const out = verifiedFinal([mode0, mismatch, ...good], { contract: CONTRACT, signerNodes: COMMITTEE });
  assert.equal(out.ok, true, out.why);
  assert.equal(out.final, true, out.why);
  assert.equal(out.agreed, 7);
  assert.equal(out.forged, 2);
  assert.equal(out.verified, 7);
});

test('auditorNet.entriesFor agrees despite a dishonest first seat sending forged or non-encodable records', async () => {
  const good = SEATS.map((s) => signFor(s, 7));
  const bad = good.map((b) => flipSigBit(b));

  const with7Bad = await runEntriesFor(bad, good);
  assert.ok(with7Bad, '7 forged records from seat 0 stalled entriesFor');
  assert.equal(with7Bad.length, 1);

  const with3Bad = await runEntriesFor(bad.slice(0, 3), good);
  assert.ok(with3Bad, '3 forged records from seat 0 stalled entriesFor');
  assert.equal(with3Bad.length, 1);

  const withNoEncode = await runEntriesFor([nonEncodableMode0(good[0])], good);
  assert.ok(withNoEncode, 'a non-encodable record from seat 0 stalled entriesFor');
  assert.equal(withNoEncode.length, 1);
});

test('one signer with two really signed different results keeps one vote, the first, in every order', () => {
  const goodA = SEATS.map((s) => signFor(s, 7));
  const altB = signFor(SEATS[0], 8);
  const forged = flipSigBit(goodA[0], goodA[0].length - 1, 2);
  const restA = goodA.slice(1, 5); // 4 votes for A; seat 0's single vote decides finality for A
  const runA = toHex(runId(resultOf(SEATS[0], 7)));

  const cases = [
    { name: '[A, B]', list: [goodA[0], altB], wantA: true, forged: 0, doubled: 1 },
    { name: '[B, A]', list: [altB, goodA[0]], wantA: false, forged: 0, doubled: 1 },
    { name: '[forged, A, B]', list: [forged, goodA[0], altB], wantA: true, forged: 1, doubled: 1 },
    { name: '[forged, B, A]', list: [forged, altB, goodA[0]], wantA: false, forged: 1, doubled: 1 },
    { name: '[A, forged, B]', list: [goodA[0], forged, altB], wantA: true, forged: 0, doubled: 2 },
    { name: '[B, forged, A]', list: [altB, forged, goodA[0]], wantA: false, forged: 0, doubled: 2 },
    { name: '[A, B, forged]', list: [goodA[0], altB, forged], wantA: true, forged: 0, doubled: 2 },
    { name: '[B, A, forged]', list: [altB, goodA[0], forged], wantA: false, forged: 0, doubled: 2 },
  ];

  for (const c of cases) {
    const out = verifiedFinal([...c.list, ...restA], { contract: CONTRACT, signerNodes: COMMITTEE });
    assert.equal(out.ok, true, `${c.name}: ${out.why}`);
    assert.equal(out.final, c.wantA, `${c.name}: wrong finality`);
    assert.equal(out.agreed, c.wantA ? 5 : 4, `${c.name}: wrong agreed count`);
    assert.equal(out.runId, c.wantA ? runA : null, `${c.name}: wrong runId`);
    assert.equal(out.verified, 5, `${c.name}: wrong verified count`);
    assert.equal(out.forged, c.forged, `${c.name}: wrong forged count`);
    assert.equal(out.doubled, c.doubled, `${c.name}: wrong doubled count`);
  }
});

test('many byte-identical forged copies are dropped after the first check', () => {
  const good = SEATS.map((s) => signFor(s, 91));
  const oneForged = flipSigBit(good[0], good[0].length - 1, 0x10);
  const copies = Array.from({ length: 2000 }, () => oneForged);

  const t0 = performance.now();
  const out = verifiedFinal([...copies, ...good], { contract: CONTRACT, signerNodes: COMMITTEE });
  const elapsedMs = performance.now() - t0;

  console.log(`  MEASURED #6081 2000 byte-identical forged copies: ${elapsedMs.toFixed(2)} ms (forged=${out.forged}, verified=${out.verified})`);
  assert.equal(out.ok, true, out.why);
  assert.equal(out.final, true, out.why);
  assert.equal(out.agreed, 7);
  assert.equal(out.forged, 1, 'byte-identical forged copies were checked/counted more than once');
  assert.equal(out.doubled, 0);
  assert.equal(out.verified, 7);
});

test('64 distinct forged records from seat 0 in entriesFor still reach agreement and time is reported', async () => {
  const good = SEATS.map((s) => signFor(s, 105));
  // Unique score + bad sig per record so verifyKept has a cold cache entry for every one of the 64 records.
  const distinctForged = Array.from({ length: 64 }, (_, k) => flipSigBit(signFor(SEATS[0], 1000 + k), good[0].length - 1, 0x20));

  const t0 = performance.now();
  const got = await runEntriesFor(distinctForged, good);
  const entryMs = performance.now() - t0;

  console.log(`  MEASURED #6081 64 distinct forged records via entriesFor: ${entryMs.toFixed(2)} ms/entry, ${(entryMs * 16).toFixed(2)} ms for 16 entries (reckoned)`);
  assert.ok(got, '64 distinct forged records from seat 0 stalled entriesFor');
  assert.equal(got.length, 1);

  // Also check verifiedFinal directly with 64 fresh distinct forged records (forged > verified).
  const freshForged = Array.from({ length: 64 }, (_, k) => flipSigBit(signFor(SEATS[0], 2000 + k), good[0].length - 1, 0x40));
  const t1 = performance.now();
  const direct = verifiedFinal([...freshForged, ...good], { contract: CONTRACT, signerNodes: COMMITTEE });
  const directMs = performance.now() - t1;

  console.log(`  MEASURED #6081 64 distinct forged records via verifiedFinal: ${directMs.toFixed(2)} ms/entry, ${(directMs * 16).toFixed(2)} ms for 16 entries (reckoned)`);
  assert.equal(direct.ok, true, direct.why);
  assert.equal(direct.final, true, direct.why);
  assert.equal(direct.agreed, 7);
  assert.equal(direct.forged, 64);
  assert.equal(direct.verified, 7, 'verified must equal distinct verified signers even when forged > verified');
});

const runEntriesForCap = async (nEntries, tag) => {
  // one signature over something else for every forged record: they are refused all the same, and 64 an entry are not signed
  const elsewhere = schnorr.sign(taggedHash('test/forged-first-6081/elsewhere', Uint8Array.of(tag)), SEATS[0].secret);
  const entries = Array.from({ length: nEntries }, (_, ei) => {
    const eid = taggedHash('test/forged-first-6081/eid', Uint8Array.of(tag, ei & 0xff, ei >> 8));
    const player = taggedHash('test/forged-first-6081/player', Uint8Array.of(tag, ei & 0xff, ei >> 8));
    const good = SEATS.map((s) => {
      const r = { roundId: RID, playerPubkey: player, outcome: DELIVERED, score: 7, transcriptHash: fill(6), simCoreHash: fill(7), nodePubkey: s.pubkey };
      return joinSignedResult(encodePlayerResult(r), schnorr.sign(resultId(r), s.secret));
    });
    const forged = Array.from({ length: 64 }, (_, k) => {
      const r = { roundId: RID, playerPubkey: player, outcome: DELIVERED, score: 3000 + k, transcriptHash: fill(6), simCoreHash: fill(7), nodePubkey: SEATS[0].pubkey };
      return joinSignedResult(encodePlayerResult(r), elsewhere);
    });
    return { id: toHex(eid), eid, player, good: good.map(toHex), forged: forged.map(toHex) };
  });
  const byId = new Map(entries.map((e) => [e.id, e]));
  let resultsSeen = 0, forgedSeen = 0;
  const decoded = new Set();
  const spyAgreed = (args) => {
    for (const e of args.entries) {
      resultsSeen += e.results.length;
      forgedSeen += verifiedFinal(e.results, { contract: args.contract, signerNodes: args.committee }).forged;
    }
    return agreedRunsOf(args);
  };
  const fetcher = async (u) => {
    const i = URLS.findIndex((x) => u.startsWith(`${x}/`));
    return new Response(JSON.stringify({
      entries: entries.map((e) => ({ id: e.id, entry: e.id, results: i === 0 ? [...e.forged, ...e.good] : e.good })),
    }), { status: 200 });
  };
  const net = auditorNet({
    seatsFor: () => URLS,
    committeeFor: () => COMMITTEE,
    contractOf: () => CONTRACT,
    decodeEntry: (b) => ({ roundId: RID, playerPubkey: byId.get(toHex(b)).player, _eid: byId.get(toHex(b)).eid }),
    entryIdOf: (e) => e._eid,
    agreedRunsOf: spyAgreed,
    decodeResult: (b) => { decoded.add(toHex(b)); return decodeResult(b); },
    fetcher,
    log: () => {},
    now: () => 0,
  });
  const t0 = performance.now();
  const got = await net.entriesFor(RID);
  const ms = performance.now() - t0;
  console.log(`  MEASURED #6081 entriesFor cap n=${nEntries}: ${ms.toFixed(2)} ms, resultsSeen=${resultsSeen}, forgedSeen=${forgedSeen}`);
  assert.ok(got, `n=${nEntries}: entriesFor stalled`);
  assert.equal(got.length, nEntries);
  assert.equal(decoded.size, nEntries * (COMMITTEE.length + COMMITTEE.length), `n=${nEntries}: expected committee.length forged + committee.length honest records read`);
  assert.equal(forgedSeen, 0, `n=${nEntries}: a forged record one seat hands was checked`);
  assert.equal(resultsSeen, nEntries * COMMITTEE.length, `n=${nEntries}: only the records a majority hands counted`);
};

test('auditorNet.entriesFor caps each seat to committee.length results per entry (1 entry)', () => runEntriesForCap(1, 11));
test('auditorNet.entriesFor caps each seat to committee.length results per entry (256 entries)', () => runEntriesForCap(256, 22));

test('auditorNet.entriesFor drops a seat that lists the same entry twice', async () => {
  const good = SEATS.map((s) => signFor(s, 7)).map(toHex);
  const eidHex = toHex(EID);
  const dupRows = Array.from({ length: 7 }, (_, r) => ({
    id: eidHex,
    entry: eidHex,
    results: Array.from({ length: 7 }, (_, k) => toHex(flipSigBit(signFor(SEATS[k], 5000 + r * 7 + k)))),
  }));
  let resultsSeen = 0, forgedSeen = 0;
  const spyAgreed = (args) => {
    for (const e of args.entries) {
      resultsSeen += e.results.length;
      forgedSeen += verifiedFinal(e.results, { contract: args.contract, signerNodes: args.committee }).forged;
    }
    return agreedRunsOf(args);
  };
  const fetcher = async (u) => {
    const i = URLS.findIndex((x) => u.startsWith(`${x}/`));
    const entries = i === 0 ? dupRows : [{ id: eidHex, entry: eidHex, results: good }];
    return new Response(JSON.stringify({ entries }), { status: 200 });
  };
  const net = auditorNet({
    seatsFor: () => URLS,
    committeeFor: () => COMMITTEE,
    contractOf: () => CONTRACT,
    decodeEntry: () => ({ roundId: RID, playerPubkey: fill(5) }),
    entryIdOf: () => EID,
    agreedRunsOf: spyAgreed,
    decodeResult,
    fetcher,
    log: () => {},
    now: () => 0,
  });
  const got = await net.entriesFor(RID);
  assert.ok(got, '7 duplicate rows from seat 0 stalled entriesFor');
  assert.equal(got.length, 1);
  assert.equal(forgedSeen, 0, 'duplicate-entry answer should be rejected as a whole');
  assert.equal(resultsSeen, COMMITTEE.length);
});

const settledRunOfFromServer = (answerOf) => {
  const src = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
  const i0 = src.indexOf('const notHeld = (contract)');
  const i1 = src.indexOf("  // OFFENCE (b)'S ROUND");
  assert.ok(i0 > 0 && i1 > i0, 'settledRunOf found in server.js');
  const keysHex = COMMITTEE.map(toHex);
  const urlOfKey = new Map(keysHex.map((k, i) => [k, URLS[i]]));
  const fetcher = async (u) => {
    const i = URLS.findIndex((x) => u.startsWith(`${x}/`));
    return new Response(JSON.stringify({ entries: answerOf(i) }), { status: 200 });
  };
  const round = { pubkey: fill(77), get: () => null };
  return new Function('toHex', 'readAuditRun', 'joinAuditRuns', 'roundSeatKeys', 'auditRunFetch', 'fetch', 'round', 'urlOfSeat', 'auditEntries', 'judgeProofBytes',
    `${src.slice(i0, i1)}\nreturn settledRunOf;`)(toHex, readAuditRun, joinAuditRuns, () => keysHex, auditRunFetch, fetcher, round, (k) => urlOfKey.get(k), () => [], { waits: () => false });
};

const RIGHT_RUN = toHex(runId(resultOf(SEATS[0])));
const realOfAnother = (over) => SEATS.map((s) => signed(s, { ...resultOf(s), ...over }));
const FOREIGN = [
  ['7 real results of another round', realOfAnother({ roundId: fill(10) })],
  ['7 real results of another player', realOfAnother({ playerPubkey: fill(11) })],
  ['3 real results of another player', realOfAnother({ playerPubkey: fill(11) }).slice(0, 3)],
];

test('auditorNet.entriesFor gives the honest run when the first seat sends real results of another round or player', async () => {
  const good = SEATS.map((s) => signFor(s));
  for (const [name, foreign] of FOREIGN) {
    const got = await runEntriesFor(foreign, good);
    assert.equal(got && toHex(got[0].runId), RIGHT_RUN, name);
  }
});

test('settledRunOf and settledEntries give the honest run when the first seat sends real results of another round or player', async () => {
  const e = {
    roundId: RID, playerPubkey: fill(5), sessionPubkey: fill(4), stakeCommitment: fill(3), stakeMsat: 1000n, feeMsat: 0n, donationMsat: 0n, joinTick: 0,
    worldSecret: fill(2), vssSharesRef: fill(0), stakePoint: new Uint8Array(33), feePreimage: fill(0), stakeLockOutpoint: { txid: fill(0), outIdx: 0n },
    feeLockOutpoint: { txid: fill(0), outIdx: 0n }, claimKeyAttestationRef: fill(0),
  };
  const contract = { ...CONTRACT, settlementSlots: 7, federationId: fill(1) };
  const good = SEATS.map((s) => toHex(signFor(s)));
  for (const [name, foreign] of FOREIGN) {
    const settledRunOf = settledRunOfFromServer((i) => [{ id: toHex(entryId(e)), entry: toHex(encodeEntryContract(e)), results: i === 0 ? foreign.map(toHex) : good }]);
    const run = await settledRunOf(contract, RID);
    const [got] = settledEntries({ run, roundId: RID, contract, committee: COMMITTEE, finalAfterMs: 0n });
    assert.equal(got.runId, RIGHT_RUN, name);
  }
});

test('settledRunOf caps each seat to committee.length results across repeated entry rows', async () => {
  const e = {
    roundId: RID, playerPubkey: fill(5), sessionPubkey: fill(4), stakeCommitment: fill(3), stakeMsat: 1000n, feeMsat: 0n, donationMsat: 0n, joinTick: 0,
    worldSecret: fill(2), vssSharesRef: fill(0), stakePoint: new Uint8Array(33), feePreimage: fill(0), stakeLockOutpoint: { txid: fill(0), outIdx: 0n },
    feeLockOutpoint: { txid: fill(0), outIdx: 0n }, claimKeyAttestationRef: fill(0),
  };
  const eidHex = toHex(entryId(e)), entryHex = toHex(encodeEntryContract(e));
  const good = SEATS.map((s) => signFor(s, 7)).map(toHex);
  const dupRowsFor = (seatIdx) => Array.from({ length: 7 }, (_, r) => ({
    id: eidHex,
    entry: entryHex,
    results: Array.from({ length: 7 }, (_, k) => toHex(flipSigBit(signFor(SEATS[k], 6000 + seatIdx * 100 + r * 7 + k)))),
  }));
  const runSettled = async (answerOf) => {
    const settledRunOf = settledRunOfFromServer(answerOf);
    const run = await settledRunOf(CONTRACT, RID);
    return run.entries.find((x) => x.id === eidHex).results.length;
  };

  assert.equal(
    await runSettled((i) => (i === 0 ? dupRowsFor(0) : [{ id: eidHex, entry: entryHex, results: good }])),
    COMMITTEE.length * 2,
    'one dishonest seat with 7 duplicate rows should add at most committee.length results',
  );
  assert.equal(
    await runSettled((i) => [{ id: eidHex, entry: entryHex, results: i === 0 ? dupRowsFor(0).flatMap((r) => r.results) : good }]),
    COMMITTEE.length * 2,
    'one dishonest seat with 49 results in one row should be capped at committee.length',
  );
  assert.equal(
    await runSettled((i) => dupRowsFor(i)),
    COMMITTEE.length * COMMITTEE.length,
    'all 7 seats with repeated rows should produce at most committee.length * seats results',
  );
});

test('h2hAuditorNet.dataFor caps each seat to committee.length results per entry before decoding', async () => {
  const player = fill(5);
  // a head-to-head result counts only when it signs its entry's reveal record, here the one without a reveal (kanban #6047)
  const transcriptHash = transcriptBytesHash(Uint8Array.of(...EID, 0xff));
  const bound = (s, score) => signed(s, { ...resultOf(s, score), transcriptHash });
  const good = SEATS.map((s) => bound(s, 111));
  const forged = Array.from({ length: 64 }, (_, k) => flipSigBit(bound(SEATS[0], 4000 + k)));
  const mkNet = (seatUrls) => {
    const fetcher = async (u) => {
      if (u.includes('/reveals')) return new Response(JSON.stringify({ reveals: [] }), { status: 200 });
      const i = seatUrls.findIndex((x) => u.startsWith(`${x}/`));
      const results = (i === 0 ? [...forged, ...good] : good).map(toHex);
      return new Response(JSON.stringify({ entries: [{ id: toHex(EID), entry: toHex(EID), results }] }), { status: 200 });
    };
    return h2hAuditorNet({
      seatsFor: () => seatUrls,
      committeeFor: () => COMMITTEE,
      contractOf: () => ({ gameVerifySlots: 7, protocolVersion: 39, entryCloseMs: 0n }),
      decodeEntry: () => ({ roundId: RID, playerPubkey: player, sessionPubkey: player, commit: fill(1) }),
      decideFor: () => ({ decide: () => ({}), config: {}, moveCount: 1, players: 2 }),
      revealWindowOf: () => 1000n,
      entryIdOf: () => EID,
      fetcher,
    });
  };

  const single = await mkNet([URLS[0]]).dataFor(RID);
  assert.equal(single, null, 'seat 0 honest results behind 64 forged ones should have been cut off by committee.length');

  const multi = await mkNet(URLS).dataFor(RID);
  assert.ok(multi, 'multi-seat dataFor should agree via honest seat 1');
  assert.equal(multi.seat, 1, 'seat 0 should not satisfy agreement with honest results past the cap');
});
