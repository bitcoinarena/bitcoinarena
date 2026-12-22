// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5872, #5932: both drawn auditors read a seat's GET /audit-run up to the protocol's derived ceiling (auditRunMaxBytes). A read is
// dropped once it falls behind its first-byte allowance plus the bytes received at BUNDLE_MIN_RATE, and at the latest at the deadline of the
// bundle parts (PEER_WAIT_MS plus the ceiling at that rate). Before, the round auditor left after a flat 8 s and the head-to-head auditor
// after 6 s or 4 MiB, both short of an honest wide round.
import { describe, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { auditorNet } from '../src/round-auditor.js';
import { H2hAuditor, h2hAuditorNet, H2H_AUDIT_REVEALS_MAX_BYTES } from '../src/h2h-auditor.js';
import { h2hResultsHash, decodeH2hAudit } from '../../arena-protocol/src/h2h-audit.js';
import { PEER_WAIT_MS } from '../src/peer-read.js';
import { auditRunMaxBytes, BUNDLE_MIN_RATE } from '../../arena-protocol/src/audit-answers.js';
import { encodeEntryContract, decodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { DONATION_SET_MAX_RECIPIENTS } from '../../arena-protocol/src/donation.js';
import { encodePlayerResult, resultId, joinSignedResult } from '../../arena-protocol/src/result.js';
import { H2H_PLAYERS_MAX } from '../../arena-protocol/src/manifest.js';
import { headToHeadCommit, VERDICT } from '../../arena-protocol/src/head-to-head.js';
import { DELIVERED, FAILED } from '../../arena-protocol/src/payout.js';
import { taggedHash, toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { transcriptBytesHash } from '../../arena-protocol/src/posting.js';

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
    const r = { roundId, playerPubkey: player, outcome: DELIVERED, score: 1, transcriptHash: transcriptBytesHash(Uint8Array.of(...entryId(entry), 0xff)), simCoreHash: b32, nodePubkey: s.pubkey };
    return toHex(joinSignedResult(encodePlayerResult(r), schnorr.sign(resultId(r), s.secret)));
  });
  return { id: toHex(entryId(entry)), entry: toHex(encodeEntryContract(entry)), results, reruns: [], finals: [] };
}
const rows = Array.from({ length: 60 }, (_, i) => wideRow(i));
const answerOf = (n) => Buffer.from(JSON.stringify({ round: toHex(roundId), entries: rows.slice(0, n) }) + '\n');

// each auditor's read of one seat: the number of entries it read, null when the seat gave no answer. One seat of seven names no majority
// (kanban #6091), so the round auditor's read is counted at the entries it decodes
const net = { seatsFor: () => ['https://seat.example'], committeeFor: () => committee, contractOf: () => ({ gameVerifySlots: 7, entryCloseMs: 1000n }) };
const READERS = {
  'round auditor': async (fetcher) => {
    let read = 0;
    await auditorNet({ ...net, fetcher, decodeEntry: (b) => { read++; return decodeEntryContract(b); }, entryIdOf: entryId,
      decodeResult: () => ({ result: {}, runId: b32 }) }).entriesFor(roundId);
    return read || null;
  },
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

// the bytes already received never buy time past the deadline: a seat that sends nearly a ceiling at once, then one space a second. A process
// paused for `lateMs` runs its timers late, and the read's deadline stays where it was
for (const [who, read] of Object.entries(READERS)) for (const lateMs of [0, 3500]) {
  test(`the ${who} leaves a seat at the deadline however much it has sent, its timers ${lateMs} ms late`, { timeout: 60_000 }, async (t) => {
    let stalled = false, clock = 0;
    t.mock.method(performance, 'now', () => clock);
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
    clock += lateMs;
    while (got === 'still waiting' && clock < deadline + 10_000) { clock += 100; mock.timers.tick(100); await flush(); }
    console.log('  MEASURED:', JSON.stringify({ who, lateMs, clock, deadline }));
    assert.equal(got, null, `no answer from the seat (${got} after ${clock} ms)`);
    assert.ok(clock >= deadline && clock < deadline + 1000, `left after ${clock} ms, the deadline is ${deadline} ms`);
  });
}

test('the head-to-head auditor reads 13 wide rows, a table the protocol allows', async () => {
  const body = answerOf(13);
  assert.ok(13 <= H2H_PLAYERS_MAX && body.length > 4 * MiB, `${body.length} bytes`);
  assert.equal(await READERS['head-to-head auditor'](seat(() => chunks(body, MiB))), 13);
});

// a seat one of whose two reads ends unusable is out: the other is cancelled at once and is over before the audit goes on. Two complete seats,
// and a third whose one read is unusable while its other takes 4 s, with 3 s left to post
const played = (n, move, outcome, score) => {
  const player = new Uint8Array(32).fill(n), id = toHex(player), salt = new Uint8Array(32).fill(n + 10);
  const results = seats.slice(0, 5).map((s) => {
    const r = { roundId, playerPubkey: player, outcome, score, transcriptHash: transcriptBytesHash(Uint8Array.of(...player, 0xff)), simCoreHash: b32, nodePubkey: s.pubkey };
    return toHex(joinSignedResult(encodePlayerResult(r), schnorr.sign(resultId(r), s.secret)));
  });
  return { player, outcome, score, row: { id, entry: id, results }, reveal: { entry: id, move, salt: toHex(salt), receivedMs: 1500 },
    commit: headToHeadCommit({ roundId, entryKey: player, move, salt }) };
};
const TWO = [played(1, 1, DELIVERED, 2), played(2, 0, FAILED, 0)];
const HONEST = { '/audit-run': { entries: TWO.map((e) => e.row) }, '/reveals': { reveals: TWO.map((e) => e.reveal) } };
const [ROW, REVEAL] = [TWO[0].row, TWO[0].reveal];
// each answers a promise, as fetch does, but the one that throws at once
const broken = {
  'fails': async () => { throw new Error('refused'); },
  'throws before it gives a promise': () => { throw new Error('refused'); },
  'is refused': async () => new Response('', { status: 503 }),
  'is not JSON': async () => new Response('{'),
};
const sends = (body) => async () => Response.json(body);
const UNUSABLE = {
  '/reveals': { ...broken,
    'passes its cap': async () => new Response(JSON.stringify(HONEST['/reveals']) + ' '.repeat(H2H_AUDIT_REVEALS_MAX_BYTES)),
    'has no reveals': sends({}),
    'has a null row': sends({ reveals: [null] }),
    'has a salt that is no hex': sends({ reveals: [{ ...REVEAL, salt: 'zz' }] }),
    'has a time that is no whole millisecond': sends({ reveals: [{ ...REVEAL, receivedMs: 1500.5 }] }),
    'has a time that is no number': sends({ reveals: [{ ...REVEAL, receivedMs: 'invalid' }] }),
    'has a negative time': sends({ reveals: [{ ...REVEAL, receivedMs: -1 }] }),
    'has an entry id that is a number': sends({ reveals: [{ ...REVEAL, entry: 123 }] }),
    'has an entry id in capitals': sends({ reveals: [{ ...REVEAL, entry: 'AB'.repeat(32) }] }),
    'has an entry id wrapped in a list': sends({ reveals: [{ ...REVEAL, entry: [REVEAL.entry] }] }),
    'has a row with no entry id': sends({ reveals: [{ ...REVEAL, entry: undefined }] }),
    'names one entry twice': sends({ reveals: [REVEAL, REVEAL] }),
    'has a move that is no number': sends({ reveals: [{ ...REVEAL, move: 'unknown' }] }),
    'has a move written as text': sends({ reveals: [{ ...REVEAL, move: '1' }] }),
    'has a move the game does not offer': sends({ reveals: [{ ...REVEAL, move: 3 }] }),
    'has a negative move': sends({ reveals: [{ ...REVEAL, move: -1 }] }),
    'has a row with no move': sends({ reveals: [{ ...REVEAL, move: undefined }] }),
    'has a salt of 16 bytes': sends({ reveals: [{ ...REVEAL, salt: REVEAL.salt.slice(0, 32) }] }),
    'gives its reveals as empty text': sends({ reveals: '' }),
  },
  '/audit-run': { ...broken,
    'has no entries': sends({}),
    'has a null row': sends({ entries: [null] }),
    'has a row under another id': sends({ entries: [{ ...ROW, id: toHex(b32) }] }),
    'names one entry twice': sends({ entries: [ROW, ROW] }),
    'has no agreed result': sends({ entries: [{ ...ROW, results: ROW.results.slice(0, 4) }] }),
    'lists no entry': sends({ entries: [] }),
  },
};
// one pass of a drawn auditor over `urls`, 3 s before the last time it may post: how the round ended and the results hashes it posted
async function auditPass(fetcher, urls) {
  const decide = ([x, y]) => (x.move > y.move ? { [x.key]: VERDICT.WIN, [y.key]: VERDICT.LOSS } : { [x.key]: VERDICT.LOSS, [y.key]: VERDICT.WIN });
  const h2h = h2hAuditorNet({ ...net, fetcher, seatsFor: () => urls,
    decodeEntry: (bytes) => { const e = TWO.find((x) => toHex(x.player) === toHex(bytes)); return { sessionPubkey: e.player, commit: e.commit }; },
    entryIdOf: (_entry, bytes) => bytes, decideFor: () => ({ decide, config: null, moveCount: 3, players: 2 }), revealWindowOf: () => 10_000n });
  const self = seats[6].pubkey, closeMs = Date.now() + 13_000;
  const posted = [];
  const auditor = new H2hAuditor({ selfKey: self, prove: () => new Uint8Array(81), outputOf: () => new Uint8Array(32), sign: () => new Uint8Array(64),
    due: () => [{ roundId, closeMs, leadMs: 10_000 }], eligibleFor: () => ({ eligible: new Map([[toHex(self), 1n]]), total: 1n }),
    dataFor: h2h.dataFor, post: async (bytes) => { posted.push(toHex(decodeH2hAudit(bytes).resultsHash)); return 3; } });
  await auditor.pass();
  return { done: auditor.done.get(toHex(roundId)), posted };
}
const AGREED = [toHex(h2hResultsHash(TWO.map((e) => ({ entryId: e.player, outcome: e.outcome, score: e.score }))))];
for (const [failing, shapes] of Object.entries(UNUSABLE)) for (const [how, answer] of Object.entries(shapes)) {
  test(`the head-to-head audit is posted in time when a seat's ${failing} ${how} and its other read is slow`, async () => {
    let cancelled = false;
    // the slow read: 4 s, or over 50 ms after it is cancelled
    const slowly = (body, signal) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve(Response.json(body)), 4000);
      const stop = () => { clearTimeout(timer); setTimeout(() => { cancelled = true; reject(signal.reason); }, 50); };
      if (signal.aborted) stop(); else signal.addEventListener('abort', stop, { once: true });
    });
    const fetcher = (url, init) => {
      const path = new URL(url).pathname;
      if (!url.startsWith('https://bad.example')) return Promise.resolve(Response.json(HONEST[path]));
      return path === failing ? answer() : slowly(HONEST[path], init.signal);
    };
    const t0 = Date.now();
    const { done, posted } = await auditPass(fetcher, ['https://one.example', 'https://two.example', 'https://bad.example']);
    assert.ok(cancelled, 'the slow read is cancelled, and over when the pass returns');
    // and at once: the posting cutoff, 1 s on, cancels it too
    assert.ok(Date.now() - t0 < 500, `the pass took ${Date.now() - t0} ms`);
    assert.equal(done, 'audited');
    assert.deepEqual(posted, AGREED);
  });
}

// two unusual rows that are still usable: one with no time (judged at the window's start) and one of an entry that is not audited
test('the head-to-head auditor reads reveals with no time beside one of another entry', async () => {
  const reveals = [...TWO.map(({ reveal: { receivedMs, ...untimed } }) => untimed), { ...REVEAL, entry: 'cf'.repeat(32) }];
  const fetcher = async (url) => Response.json({ ...HONEST, '/reveals': { reveals } }[new URL(url).pathname]);
  assert.deepEqual(await auditPass(fetcher, ['https://one.example']), { done: 'audited', posted: AGREED });
});

for (const [who, read] of Object.entries(READERS)) {
  test(`the ${who} reads an answer of exactly the ceiling and refuses one byte more`, { timeout: 120_000 }, async () => {
    assert.equal(await read(seat(() => padded(ceiling))), 1, 'at the ceiling');
    assert.equal(await read(seat(() => padded(ceiling + 1))), null, 'one byte past the ceiling');
  });
}
