// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5872, #5932: both drawn auditors read a seat's GET /audit-run up to the protocol's derived ceiling (auditRunMaxBytes), with the
// deadline of the bundle parts (PEER_WAIT_MS plus that ceiling at BUNDLE_MIN_RATE). Before, the round auditor left after a flat 8 s and the
// head-to-head auditor after 6 s or 4 MiB, both short of an honest wide round.
import { describe, test } from 'node:test';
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
  'head-to-head auditor': async (fetcher) => (await h2hAuditorNet({ ...net, fetcher, decodeEntry: decodeEntryContract, entryIdOf: entryId,
    decideFor: () => ({ decide: () => ({}), config: null, moveCount: 3, players: H2H_PLAYERS_MAX }), revealWindowOf: () => 10_000n,
  }).dataFor(roundId))?.check.entries.length ?? null,
};

// a seat whose /audit-run body is `pieces`, one every `everyMs`; as with fetch, the body errors when the read's signal aborts
function seat(pieces, everyMs = 0, sent = { n: 0 }) {
  return async (url, init) => {
    if (!String(url).includes('/audit-run')) return Response.json({ reveals: [] });
    const it = pieces();
    return new Response(new ReadableStream({
      start(ctl) { init?.signal?.addEventListener('abort', () => ctl.error(init.signal.reason), { once: true }); },
      async pull(ctl) {
        if (everyMs) await new Promise((resolve) => setTimeout(resolve, everyMs));
        const { done, value } = it.next();
        if (done) ctl.close(); else { sent.n += value.length; ctl.enqueue(value); }
      },
    }));
  };
}
function* chunks(body, size) { for (let at = 0; at < body.length; at += size) yield body.subarray(at, at + size); }
// an honest one-row answer followed by JSON whitespace up to `n` bytes
function* padded(n) {
  const head = answerOf(1), space = Buffer.alloc(MiB, ' ');
  yield head;
  for (let left = n - head.length; left > 0; left -= space.length) yield space.subarray(0, Math.min(left, space.length));
}

describe('timing', { concurrency: true }, () => {
  for (const [who, read] of Object.entries(READERS)) {
    test(`the ${who} reads a large honest /audit-run sent at 2 MiB/s whole`, { timeout: 60_000 }, async () => {
      const body = answerOf(rows.length), size = 128 * 1024, sent = { n: 0 }, t0 = Date.now();
      const read60 = await read(seat(() => chunks(body, size), (size * 1000) / (2 * MiB), sent));
      const took = Date.now() - t0;
      console.log('  MEASURED:', JSON.stringify({ who, bytes: body.length, sent: sent.n, took, ceiling, deadline }));
      assert.equal(read60, rows.length, `every entry read (the read ended after ${took} ms and ${sent.n} of ${body.length} bytes)`);
    });

    test(`the ${who} leaves a stalled seat at the derived deadline`, { timeout: 150_000 }, async () => {
      const t0 = Date.now();
      const fetcher = async (url, init) => (String(url).includes('/audit-run')
        ? new Response(new ReadableStream({ start(ctl) {
            ctl.enqueue(Buffer.from('{'));
            init?.signal?.addEventListener('abort', () => ctl.error(init.signal.reason), { once: true });
          } }))
        : Response.json({ reveals: [] }));
      let watchdog;
      const got = await Promise.race([read(fetcher), new Promise((resolve) => { watchdog = setTimeout(() => resolve('still waiting'), deadline + 10_000); })]);
      clearTimeout(watchdog);
      const took = Date.now() - t0;
      console.log('  MEASURED:', JSON.stringify({ who, took, deadline }));
      assert.equal(got, null, 'no answer from the stalled seat');
      assert.ok(took >= deadline - 50 && took < deadline + 3000, `left after ${took} ms, the derived deadline is ${deadline} ms`);
    });
  }
});

test('the head-to-head auditor reads 13 wide rows, a table the protocol allows', async () => {
  const body = answerOf(13);
  assert.ok(13 <= H2H_PLAYERS_MAX && body.length > 4 * MiB, `${body.length} bytes`);
  assert.equal(await READERS['head-to-head auditor'](seat(() => chunks(body, MiB))), 13);
});

// a failed /reveals must not leave the longer /audit-run read behind for the next pass to add to
test('the head-to-head auditor does not return while it is still reading a seat\'s /audit-run', async () => {
  let ended = false;
  const run = seat(function* () { yield* chunks(answerOf(1), 64 * 1024); ended = true; }, 20);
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
