// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5872, #5932: both drawn auditors read a seat's GET /audit-run up to the protocol's derived ceiling (auditRunMaxBytes). A read is
// dropped once it falls behind its first-byte allowance plus the bytes received at BUNDLE_MIN_RATE, and at the latest at the deadline of the
// bundle parts (PEER_WAIT_MS plus the ceiling at that rate). Before, the round auditor left after a flat 8 s and the head-to-head auditor
// after 6 s or 4 MiB, both short of an honest wide round.
import { describe, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { auditorNet } from '../src/round-auditor.js';
import { h2hAuditorNet } from '../src/h2h-auditor.js';
import { PEER_WAIT_MS } from '../src/peer-read.js';
import { auditRunMaxBytes, BUNDLE_MIN_RATE } from '../../arena-protocol/src/audit-answers.js';
import { encodeEntryContract, decodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { DONATION_SET_MAX_RECIPIENTS } from '../../arena-protocol/src/donation.js';
import { encodePlayerResult, resultId, joinSignedResult } from '../../arena-protocol/src/result.js';
import { H2H_PLAYERS_MAX } from '../../arena-protocol/src/manifest.js';
import { DELIVERED } from '../../arena-protocol/src/payout.js';
import { taggedHash, toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { schnorr } from '@noble/curves/secp256k1.js';

const MiB = 1048576;
const roundId = new Uint8Array(32).fill(0x58);
const seats = Array.from({ length: 7 }, (_, i) => { const secret = taggedHash('test/5872-seat', Uint8Array.of(i)); return { secret, pubkey: schnorr.getPublicKey(secret) }; });
const committee = seats.map((s) => s.pubkey);
const ceiling = auditRunMaxBytes(committee.length);
const deadline = PEER_WAIT_MS + Math.ceil((ceiling * 1000) / BUNDLE_MIN_RATE);

const b32 = new Uint8Array(32).fill(3), point = fromHex('0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798');
const outpoints = Array.from({ length: 2 * DONATION_SET_MAX_RECIPIENTS }, (_, i) => ({ txid: new Uint8Array(32).fill(i % 251), outIdx: BigInt(i) }));
// one /audit-run row as server.js writes it: a widest entry and five signers' results
function wideRow(i) {
  const player = new Uint8Array(32).fill(i + 1);
  const entry = { roundId, playerPubkey: player, sessionPubkey: player, stakeCommitment: b32, stakeMsat: 10n ** 12n, feeMsat: 1n, donationMsat: 10n ** 11n,
    joinTick: 0, worldSecret: b32, vssSharesRef: b32, stakePoint: point, feePreimage: b32, stakeLockOutpoint: outpoints[0], feeLockOutpoint: outpoints[1],
    claimKeyAttestationRef: b32, donationOutpoints: outpoints, commit: b32 };
  const results = seats.slice(0, 5).map((s) => {
    const r = { roundId, playerPubkey: player, outcome: DELIVERED, score: 1, transcriptHash: b32, simCoreHash: b32, nodePubkey: s.pubkey };
    return toHex(joinSignedResult(encodePlayerResult(r), schnorr.sign(resultId(r), s.secret)));
  });
  return { id: toHex(entryId(entry)), entry: toHex(encodeEntryContract(entry)), results, reruns: [], finals: [] };
}
const rows = Array.from({ length: 60 }, (_, i) => wideRow(i));
const answerOf = (n) => Buffer.from(JSON.stringify({ round: toHex(roundId), entries: rows.slice(0, n) }) + '\n');

// each auditor's read of one seat: the number of entries it read, null when the seat gave no answer
const net = { seatsFor: () => ['https://seat.example'], committeeFor: () => committee, contractOf: () => ({ gameVerifySlots: 7, entryCloseMs: 1000n }) };
const READERS = {
  'round auditor': async (fetcher) => (await auditorNet({ ...net, fetcher, decodeEntry: decodeEntryContract, entryIdOf: entryId,
    agreedRunsOf: ({ entries }) => ({ ok: true, runs: entries.map((x) => ({ entryId: x.entryId, runId: b32 })) }),
    decodeResult: () => ({ result: {}, runId: b32 }) }).entriesFor(roundId))?.length ?? null,
  'head-to-head auditor': async (fetcher, timeoutMs) => (await h2hAuditorNet({ ...net, fetcher, timeoutMs, decodeEntry: decodeEntryContract, entryIdOf: entryId,
    decideFor: () => ({ decide: () => ({}), config: null, moveCount: 3, players: H2H_PLAYERS_MAX }), revealWindowOf: () => 10_000n,
  }).dataFor(roundId))?.check.entries.length ?? null,
};
// what each auditor waits for a first byte; the head-to-head auditor's is its timeoutMs
const FIRST_BYTE_MS = { 'round auditor': 8000, 'head-to-head auditor': 6000 };

// a seat whose /audit-run body is `pieces`, each after `waitMs(bytes sent so far)`; as with fetch, the body errors when the read's signal aborts
function seat(pieces, waitMs, sent = { n: 0 }) {
  return async (url, init) => {
    if (!String(url).includes('/audit-run')) return Response.json({ reveals: [] });
    const it = pieces();
    return new Response(new ReadableStream({
      start(ctl) { init?.signal?.addEventListener('abort', () => ctl.error(init.signal.reason), { once: true }); },
      async pull(ctl) {
        if (waitMs) await new Promise((resolve) => setTimeout(resolve, waitMs(sent.n)));
        const { done, value } = it.next();
        if (done) ctl.close(); else { sent.n += value.length; ctl.enqueue(value); }
      },
    }));
  };
}
// the wait that holds a body to `bytesPerSec` from now on
function atRate(bytesPerSec) {
  const t0 = Date.now();
  return (sent) => Math.max(0, t0 + (sent * 1000) / bytesPerSec - Date.now());
}
function* chunks(body, size) { for (let at = 0; at < body.length; at += size) yield body.subarray(at, at + size); }
// an honest one-row answer followed by JSON whitespace up to `n` bytes
function* padded(n) {
  const head = answerOf(1), space = Buffer.alloc(MiB, ' ');
  yield head;
  for (let left = n - head.length; left > 0; left -= space.length) yield space.subarray(0, Math.min(left, space.length));
}

// the two ways a seat stops sending; each is left at the first-byte allowance, long before the deadline
const STALLS = {
  'never answers': async (url, init) => (String(url).includes('/audit-run')
    ? new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true }))
    : Response.json({ reveals: [] })),
  'sends a first byte and then 2 KiB/s': seat(function* () { for (;;) yield Buffer.alloc(1024, ' '); }, () => 500),
};
// a seat that sends much at once and then nothing: left at the first-byte allowance after its last byte, not after its bytes at the rate
const BURST = { bytes: 40 * MiB, fetcher: seat(() => padded(40 * MiB)) };
const burstThenSilence = (fetcher) => async (url, init) => {
  const r = await fetcher(url, init);
  if (!String(url).includes('/audit-run')) return r;
  const reader = r.body.getReader();
  return new Response(new ReadableStream({
    start(ctl) { init?.signal?.addEventListener('abort', () => ctl.error(init.signal.reason), { once: true }); },
    async pull(ctl) { const { done, value } = await reader.read(); if (done) return new Promise(() => {}); ctl.enqueue(value); },
  }));
};

describe('timing', { concurrency: true }, () => {
  for (const [who, read] of Object.entries(READERS)) {
    test(`the ${who} reads a large honest /audit-run sent just above BUNDLE_MIN_RATE whole`, { timeout: 60_000 }, async () => {
      const body = answerOf(rows.length), rate = 1.25 * BUNDLE_MIN_RATE, sent = { n: 0 }, t0 = Date.now();
      // a short first-byte allowance where it can be set, so that only the rate floor keeps the head-to-head read open
      const read60 = await read(seat(() => chunks(body, 128 * 1024), atRate(rate), sent), 1000);
      const took = Date.now() - t0;
      console.log('  MEASURED:', JSON.stringify({ who, bytes: body.length, sent: sent.n, took, ceiling, deadline }));
      assert.equal(read60, rows.length, `every entry read (the read ended after ${took} ms and ${sent.n} of ${body.length} bytes)`);
    });

    test(`the ${who} leaves a seat that sends ${BURST.bytes / MiB} MiB at once and then nothing at its first-byte allowance`, { timeout: 30_000 }, async () => {
      const first = FIRST_BYTE_MS[who], t0 = Date.now();
      const got = await read(burstThenSilence(BURST.fetcher));
      const took = Date.now() - t0;
      console.log('  MEASURED:', JSON.stringify({ who, burst: BURST.bytes, took, first, byRate: first + Math.floor((BURST.bytes * 1000) / BUNDLE_MIN_RATE) }));
      assert.equal(got, null, `no answer from the seat (after ${took} ms)`);
      assert.ok(took < first + 3000, `left after ${took} ms, the first-byte allowance is ${first} ms`);
    });

    for (const [how, fetcher] of Object.entries(STALLS)) {
      test(`the ${who} leaves a seat that ${how} at its first-byte allowance`, { timeout: 30_000 }, async () => {
        const first = FIRST_BYTE_MS[who], t0 = Date.now();
        let watchdog;
        const got = await Promise.race([read(fetcher), new Promise((resolve) => { watchdog = setTimeout(() => resolve('still waiting'), first + 4000); })]);
        clearTimeout(watchdog);
        const took = Date.now() - t0;
        console.log('  MEASURED:', JSON.stringify({ who, how, took, first, deadline }));
        assert.equal(got, null, `no answer from the seat (after ${took} ms)`);
        assert.ok(took >= first - 50 && took < first + 2000, `left after ${took} ms, the first-byte allowance is ${first} ms`);
      });
    }
  }
});

// the bytes already received never buy time past the deadline: a seat that sends nearly a ceiling at once, then one space a second
for (const [who, read] of Object.entries(READERS)) {
  test(`the ${who} leaves a seat at the deadline however much it has sent`, { timeout: 60_000 }, async (t) => {
    let stalled = false;
    const fetcher = async (url, init) => {
      if (!String(url).includes('/audit-run')) return Response.json({ reveals: [] });
      const it = padded(ceiling - 1000);
      return new Response(new ReadableStream({
        start(ctl) { init.signal.addEventListener('abort', () => ctl.error(init.signal.reason), { once: true }); },
        async pull(ctl) {
          const { done, value } = it.next();
          if (!done) return ctl.enqueue(value);
          stalled = true;
          await new Promise((resolve) => setTimeout(resolve, 1000));
          ctl.enqueue(Buffer.from(' '));
        },
      }));
    };
    mock.timers.enable({ apis: ['setTimeout'] });
    t.after(() => mock.timers.reset());
    let got = 'still waiting';
    read(fetcher).then((n) => { got = n; });
    const flush = () => new Promise((resolve) => setImmediate(resolve));
    while (!stalled && got === 'still waiting') await flush();
    let ticked = 0;
    for (; got === 'still waiting' && ticked < deadline + 10_000; ticked += 100) { mock.timers.tick(100); await flush(); }
    console.log('  MEASURED:', JSON.stringify({ who, ticked, deadline }));
    assert.equal(got, null, `no answer from the seat (${got} after ${ticked} ms of timers)`);
    assert.ok(ticked >= deadline && ticked < deadline + 1000, `left after ${ticked} ms of timers, the deadline is ${deadline} ms`);
  });
}

test('the head-to-head auditor reads 13 wide rows, a table the protocol allows', async () => {
  const body = answerOf(13);
  assert.ok(13 <= H2H_PLAYERS_MAX && body.length > 4 * MiB, `${body.length} bytes`);
  assert.equal(await READERS['head-to-head auditor'](seat(() => chunks(body, MiB))), 13);
});

// a failed /reveals must not leave the longer /audit-run read behind for the next pass to add to
test('the head-to-head auditor does not return while it is still reading a seat\'s /audit-run', async () => {
  let ended = false;
  const run = seat(function* () { yield* chunks(answerOf(1), 64 * 1024); ended = true; }, () => 20);
  const fetcher = async (url, init) => { if (String(url).includes('/reveals')) throw new Error('refused'); return run(url, init); };
  assert.equal(await READERS['head-to-head auditor'](fetcher), null);
  assert.ok(ended, 'the /audit-run read outlived dataFor');
});

for (const [who, read] of Object.entries(READERS)) {
  test(`the ${who} reads an answer of exactly the ceiling and refuses one byte more`, { timeout: 120_000 }, async () => {
    assert.equal(await read(seat(() => padded(ceiling))), 1, 'at the ceiling');
    assert.equal(await read(seat(() => padded(ceiling + 1))), null, 'one byte past the ceiling');
  });
}
