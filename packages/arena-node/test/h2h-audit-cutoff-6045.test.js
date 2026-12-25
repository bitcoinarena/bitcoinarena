// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6045: a seat sending a padded GET /audit-run just above BUNDLE_MIN_RATE holds h2hAuditorNet.dataFor past the auditor's posting
// cutoff (up to the 86.6 s pace deadline for 7 signers), so the drawn auditor misses the 60 s window and the round falls to 600 s.
// Safe behaviour: each head-to-head read ends before the posting cutoff minus the margin, cancelling the slow seat, and the audit posts
// once from the seats already read before the cutoff.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { H2hAuditor, h2hAuditorNet } from '../src/h2h-auditor.js';
import { h2hResultsHash, decodeH2hAudit } from '../../arena-protocol/src/h2h-audit.js';
import { BUNDLE_MIN_RATE } from '../../arena-protocol/src/audit-answers.js';
import { encodePlayerResult, resultId, joinSignedResult } from '../../arena-protocol/src/result.js';
import { headToHeadCommit, VERDICT } from '../../arena-protocol/src/head-to-head.js';
import { DELIVERED, FAILED } from '../../arena-protocol/src/payout.js';
import { taggedHash, toHex } from '../../arena-protocol/src/hash.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { transcriptBytesHash } from '../../arena-protocol/src/posting.js';

const roundId = new Uint8Array(32).fill(0x60);
const b32 = new Uint8Array(32).fill(7);
const seats = Array.from({ length: 7 }, (_, i) => {
  const secret = taggedHash('test/6045-seat', Uint8Array.of(i));
  return { secret, pubkey: schnorr.getPublicKey(secret) };
});
const committee = seats.map((s) => s.pubkey);
const contract = { gameVerifySlots: 7, entryCloseMs: 1000n };

function played(n, move, outcome, score) {
  const player = new Uint8Array(32).fill(n), id = toHex(player), salt = new Uint8Array(32).fill(n + 10);
  const results = seats.slice(0, 5).map((s) => {
    const r = { roundId, playerPubkey: player, outcome, score, transcriptHash: transcriptBytesHash(Uint8Array.of(...player, 0xff)), simCoreHash: b32, nodePubkey: s.pubkey };
    return toHex(joinSignedResult(encodePlayerResult(r), schnorr.sign(resultId(r), s.secret)));
  });
  return {
    player, outcome, score,
    row: { id, entry: id, results },
    reveal: { entry: id, move, salt: toHex(salt), receivedMs: 1500 },
    commit: headToHeadCommit({ roundId, entryKey: player, move, salt }),
  };
}

const TWO = [played(1, 1, DELIVERED, 2), played(2, 0, FAILED, 0)];
const HONEST_RUN = JSON.stringify({ round: toHex(roundId), entries: TWO.map((e) => e.row) });
const HONEST_REV = JSON.stringify({ reveals: TWO.map((e) => e.reveal) });
const AGREED = [toHex(h2hResultsHash(TWO.map((e) => ({ entryId: e.player, outcome: e.outcome, score: e.score }))))];
const decide = ([x, y]) => (x.move > y.move ? { [x.key]: VERDICT.WIN, [y.key]: VERDICT.LOSS } : { [x.key]: VERDICT.LOSS, [y.key]: VERDICT.WIN });
const decodeEntry = (bytes) => { const e = TWO.find((x) => toHex(x.player) === toHex(bytes)); return { sessionPubkey: e.player, commit: e.commit }; };

const CHUNK_BYTES = 64 * 1024;
const PAD_TOTAL_BYTES = 10 * 1024 * 1024;
const TRICKLE_RATE = 1.1 * BUNDLE_MIN_RATE;

async function startServer(t, handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections?.(); server.close(); });
  return `http://127.0.0.1:${server.address().port}`;
}

function makeAuditor(urls, { closeMs, leadMs = 10_000, now, fetcher }) {
  const h2h = h2hAuditorNet({
    seatsFor: () => urls,
    committeeFor: () => committee,
    contractOf: () => contract,
    decodeEntry,
    entryIdOf: (_entry, bytes) => bytes,
    decideFor: () => ({ decide, config: null, moveCount: 3, players: 2 }),
    revealWindowOf: () => 10_000n,
    ...(fetcher ? { fetcher } : {}),
  });
  const self = seats[6].pubkey;
  const posted = [];
  const auditor = new H2hAuditor({
    selfKey: self,
    prove: () => new Uint8Array(81),
    outputOf: () => new Uint8Array(32),
    sign: () => new Uint8Array(64),
    due: () => [{ roundId, closeMs, leadMs }],
    eligibleFor: () => ({ eligible: new Map([[toHex(self), 1n]]), total: 1n }),
    dataFor: h2h.dataFor,
    ...(now ? { now } : {}),
    post: async (bytes) => { posted.push({ hash: toHex(decodeH2hAudit(bytes).resultsHash), at: Date.now() }); return 3; },
  });
  return { auditor, posted };
}

function serveHonest(req, res, revBody = HONEST_REV) {
  const path = req.url.split('?')[0];
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(path === '/audit-run' ? HONEST_RUN : revBody);
}

function makeTrickler(state) {
  const space = Buffer.alloc(CHUNK_BYTES, 0x20);
  return (req, res) => {
    const path = req.url.split('?')[0];
    if (path !== '/audit-run') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(HONEST_REV); return; }
    state.started += 1;
    res.writeHead(200, { 'content-type': 'application/json' });
    const head = Buffer.from(HONEST_RUN + '\n');
    const t0 = Date.now();
    let timer = null;
    let stopped = false;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      if (timer) { clearTimeout(timer); timer = null; }
    };
    res.on('close', () => {
      if (!res.writableEnded) state.aborted = true;
      state.closedAt = Date.now();
      stop();
    });
    const sendNext = () => {
      if (stopped || res.writableEnded || res.destroyed) return;
      const left = PAD_TOTAL_BYTES - state.sent;
      if (left <= 0) { state.finished = true; res.end(); stop(); return; }
      const piece = left < space.length ? space.subarray(0, left) : space;
      const ok = res.write(piece);
      state.sent += piece.length;
      const wait = Math.max(0, t0 + (state.sent * 1000) / TRICKLE_RATE - Date.now());
      if (ok) timer = setTimeout(sendNext, wait);
      else res.once('drain', () => { if (!stopped) timer = setTimeout(sendNext, wait); });
    };
    res.write(head);
    state.sent += head.length;
    timer = setTimeout(sendNext, Math.max(0, t0 + (state.sent * 1000) / TRICKLE_RATE - Date.now()));
  };
}

async function waitForClose(state, maxMs = 500) {
  const end = Date.now() + maxMs;
  while (!state.closedAt && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 20));
}

test('three real HTTP seats: a trickling 1.1 MiB/s /audit-run is cancelled before the posting cutoff and the audit posts once', { timeout: 30_000 }, async (t) => {
  const trickle = { started: 0, sent: 0, aborted: false, finished: false, closedAt: 0 };
  const s0 = await startServer(t, (req, res) => serveHonest(req, res));
  const s1 = await startServer(t, (req, res) => serveHonest(req, res));
  const s2 = await startServer(t, makeTrickler(trickle));

  const t0 = Date.now();
  const leadMs = 10_000;
  const closeMs = t0 + 13_000;   // 3 s left before lastMs
  const lastMs = closeMs - leadMs;
  const { auditor, posted } = makeAuditor([s0, s1, s2], { closeMs, leadMs });
  await auditor.pass();
  const took = Date.now() - t0;
  await waitForClose(trickle);
  const done = auditor.done.get(toHex(roundId));
  const rateMiBps = trickle.closedAt > t0 ? (trickle.sent / (1024 * 1024)) / ((trickle.closedAt - t0) / 1000) : 0;
  console.log('  MEASURED:', JSON.stringify({ done, took, postedCount: posted.length, sentBytes: trickle.sent, padBytes: PAD_TOTAL_BYTES, aborted: trickle.aborted, finished: trickle.finished, rateMiBps: +rateMiBps.toFixed(2) }));

  assert.equal(trickle.started, 1, 'the trickling seat was read');
  assert.ok(trickle.aborted && !trickle.finished && trickle.sent < PAD_TOTAL_BYTES, `the trickling read was cancelled early (sent ${trickle.sent} of ${PAD_TOTAL_BYTES}, aborted=${trickle.aborted}, finished=${trickle.finished})`);
  assert.equal(done, 'audited');
  assert.deepEqual(posted.map((p) => p.hash), AGREED);
  assert.ok(posted[0].at <= lastMs, `posted at ${posted[0].at} <= lastMs ${lastMs} (took ${took} ms)`);
});

test('when the first seat differs and a third seat trickles until the cutoff, the round is marked late instead of differs', { timeout: 30_000 }, async (t) => {
  const trickle = { started: 0, sent: 0, aborted: false, finished: false, closedAt: 0 };
  // Seat 0 serves reveals stamped past the reveal window, so its check differs and pass() tries the next seat
  const lateRev = JSON.stringify({ reveals: TWO.map((e) => ({ ...e.reveal, receivedMs: 999_999 })) });
  const s0 = await startServer(t, (req, res) => serveHonest(req, res, lateRev));
  const s1 = await startServer(t, (req, res) => serveHonest(req, res));
  const s2 = await startServer(t, makeTrickler(trickle));

  const t0 = Date.now();
  const leadMs = 10_000;
  const closeMs = t0 + 13_000;   // 3 s left before lastMs
  const lastMs = closeMs - leadMs;
  const { auditor, posted } = makeAuditor([s0, s1, s2], { closeMs, leadMs });
  await auditor.pass();
  const took = Date.now() - t0;
  await waitForClose(trickle);
  const done = auditor.done.get(toHex(roundId));
  console.log('  MEASURED:', JSON.stringify({ case: 'next-seat-late', done, took, reads: trickle.started, postedCount: posted.length, sentBytes: trickle.sent, aborted: trickle.aborted }));

  assert.equal(trickle.started, 1, 'the trickling seat was read once');
  assert.ok(trickle.aborted && !trickle.finished, 'the trickling read was cancelled');
  assert.equal(done, 'late', 'not falsely marked differs when no time remains to check the next seat');
  assert.equal(posted.length, 0);
  assert.ok(t0 + took <= lastMs, `finished at ${t0 + took} <= lastMs ${lastMs} (took ${took} ms)`);
});

test('a pass starting inside the posting margin marks the round late without opening reads', { timeout: 10_000 }, async () => {
  let called = 0;
  const t0 = Date.now();
  const fetcher = async () => { called += 1; return Response.json({}); };
  const { auditor, posted } = makeAuditor(['http://127.0.0.1:1'], { closeMs: t0 + 10_500, leadMs: 10_000, now: () => t0, fetcher });
  await auditor.pass();
  assert.equal(called, 0, 'no read started inside the margin');
  assert.equal(auditor.done.get(toHex(roundId)), 'late');
  assert.equal(posted.length, 0);
});

test('a next-seat read cut by the cutoff while the loop still had time marks the round late, not differs', { timeout: 30_000 }, async (t) => {
  const trickle = { started: 0, sent: 0, aborted: false, finished: false, closedAt: 0 };
  const lateRev = JSON.stringify({ reveals: TWO.map((e) => ({ ...e.reveal, receivedMs: 999_999 })) });
  const s0 = await startServer(t, (req, res) => serveHonest(req, res, lateRev));
  // seat 1 answers the first pass's /audit-run at once and trickles the next seat's read
  let runs = 0;
  const trickling = makeTrickler(trickle);
  const s1 = await startServer(t, (req, res) => {
    if (req.url.split('?')[0] === '/audit-run' && ++runs > 1) return trickling(req, res);
    return serveHonest(req, res);
  });

  const t0 = Date.now();
  const leadMs = 10_000;
  const closeMs = t0 + 13_000;   // 3 s left before lastMs
  const lastMs = closeMs - leadMs;
  const { auditor, posted } = makeAuditor([s0, s1], { closeMs, leadMs });
  await auditor.pass();
  const took = Date.now() - t0;
  await waitForClose(trickle);
  const done = auditor.done.get(toHex(roundId));
  console.log('  MEASURED:', JSON.stringify({ case: 'next-seat-cut', done, took, runs, postedCount: posted.length, sentBytes: trickle.sent, aborted: trickle.aborted }));

  assert.equal(trickle.started, 1, 'the next seat read trickled');
  assert.ok(trickle.aborted && !trickle.finished, 'the next seat read was cut at the cutoff');
  assert.equal(done, 'late');
  assert.equal(posted.length, 0);
  assert.ok(t0 + took <= lastMs, `finished at ${t0 + took} <= lastMs ${lastMs} (took ${took} ms)`);
});

test('on regtest\'s 5 s window the read margin is a fifth of the 833 ms lead, so a pass on the first tick still reads', async () => {
  const waits = [];
  const t0 = 1_000_000;
  const self = seats[6].pubkey;
  const auditor = new H2hAuditor({
    selfKey: self, prove: () => new Uint8Array(81), outputOf: () => new Uint8Array(32), sign: () => new Uint8Array(64),
    due: () => [{ roundId, closeMs: t0 + 5000, leadMs: 833 }],
    eligibleFor: () => ({ eligible: new Map([[toHex(self), 1n]]), total: 1n }),
    dataFor: async (_rid, from, maxWaitMs) => { waits.push({ from, maxWaitMs }); return null; },
    now: () => t0 + 2999,
    post: async () => 0,
  });
  await auditor.pass();
  assert.deepEqual(waits, [{ from: 0, maxWaitMs: 1002 }]);
  assert.equal(auditor.done.has(toHex(roundId)), false, 'a round whose entries are not all agreed is left for the next pass');
});
