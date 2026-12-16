// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4637 (audit wf20 d1-longrun-h2h-1): carried reveals keep an in-window time.
// wf20 d1-longrun-h2h-1: A SEAT THAT CARRIED A REVEAL (it was restarting, offline or slow during the reveal window and pulls the reveal from a peer
// at its close) STAMPS IT WITH THE CARRY TIME. verify.js carryReveals calls round.putReveal without receivedMs, so round.js stores Date.now() - a time
// after the reveal window by construction - and GET /reveals serves it as `receivedMs`. A drawn H2H auditor (h2h-auditor.js dataFor) judges that
// reveal at that time: "the reveal window closed", FORFEIT, the committee's agreed results "differ", no H2H_AUDIT. The #4512 loop over the next
// seats helps only while one seat that took the reveal at its own door answers: a player who reveals to one seat, or a round whose door seat
// restarted afterwards, leaves every answering seat serving the late carry time - the round is marked 'differs' for good and falls to the 600 s window.
// Safe behaviour: a carried reveal is not served with a time after the window it stood in (keep the peer's in-window time, or none).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { Verifier } from '../src/verify.js';
import { Round } from '../src/round.js';
import { openStore } from '../src/store.js';
import { headToHeadCommit, VERDICT } from '../../arena-protocol/src/head-to-head.js';
import { h2hCheck } from '../../arena-protocol/src/h2h-audit.js';

const hex = (b) => Buffer.from(b).toString('hex');
const listen = (srv) => new Promise((r) => srv.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${srv.address().port}`)));

test('d1-longrun-h2h-1: a reveal carried from a peer after the window is not served with the carry time (the H2H auditor refuses it)', async () => {
  const roundId = new Uint8Array(randomBytes(32));
  const now = Date.now();
  const entryCloseMs = BigInt(now - 30000), revealWindowMs = 20000n;   // the window closed 10 s ago: this seat closes the round now
  const mk = (move) => { const sessionPubkey = new Uint8Array(randomBytes(32)), entryId = new Uint8Array(randomBytes(32)), salt = new Uint8Array(randomBytes(32));
    return { entryId, move, salt, entry: { roundId, sessionPubkey, commit: headToHeadCommit({ roundId, entryKey: sessionPubkey, move, salt }) } }; };
  const a = mk(1), b = mk(0);   // paper (A) beats rock (B)
  // the real store; the round row is not needed for a round below version 40
  const db = openStore(':memory:');
  const round = { db, get: () => null, revealsOf: Round.prototype.revealsOf, putReveal: Round.prototype.putReveal };
  // B's reveal came to this seat's own door in the window; A's reached only a peer (this seat was restarting) - the peer took it 5 s after close
  round.putReveal({ roundId, entryId: b.entryId, move: b.move, salt: b.salt, receivedMs: Number(entryCloseMs) + 4000 });
  const peer = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ round: hex(roundId), reveals: [{ entry: hex(a.entryId), move: a.move, salt: hex(a.salt), receivedMs: Number(entryCloseMs) + 5000 }] })); });
  const peerUrl = await listen(peer);
  const v = new Verifier(round, { peers: [peerUrl] });
  try { await v.carryReveals(roundId, [a, b].map((x) => ({ entryId: x.entryId, entry: x.entry })), 3); } finally { peer.closeAllConnections(); peer.close(); }
  // what this seat's GET /reveals then serves (server.js: receivedMs: r.receivedMs), read as h2hAuditorNet.dataFor reads it
  const rows = round.revealsOf(roundId).map((r) => ({ entry: hex(r.entryId), move: r.move, salt: hex(r.salt), receivedMs: r.receivedMs }));
  const byEntry = new Map(rows.map((x) => [x.entry, x]));
  assert.equal(rows.length, 2, 'the peer\'s reveal of A was carried');
  const decide = (moves) => { const [x, y] = moves; const beats = (p, q) => (p - q + 3) % 3 === 1;
    return x.move === y.move ? { [x.key]: VERDICT.DRAW, [y.key]: VERDICT.DRAW } : beats(x.move, y.move) ? { [x.key]: VERDICT.WIN, [y.key]: VERDICT.LOSS } : { [x.key]: VERDICT.LOSS, [y.key]: VERDICT.WIN }; };
  const check = { roundId, decide, config: null, moveCount: 3, players: 2, entryCloseMs, revealWindowMs,
    entries: [a, b].map((e) => { const x = byEntry.get(hex(e.entryId));
      return { entryId: e.entryId, entryKey: e.entry.sessionPubkey, commit: e.entry.commit,
        reveal: x ? { move: Number(x.move), salt: Buffer.from(x.salt, 'hex'), atMs: Number.isFinite(Number(x.receivedMs)) ? BigInt(x.receivedMs) : entryCloseMs } : null }; }) };
  const got = h2hCheck(check);
  const served = byEntry.get(hex(a.entryId)).receivedMs;
  assert.ok(!(Number.isFinite(Number(served)) && BigInt(served) > entryCloseMs + revealWindowMs),
    `the carried reveal of A is served with receivedMs ${served}, ${Number(served) - Number(entryCloseMs + revealWindowMs)} ms after the reveal window closed (the carry time, not when it stood)`);
  assert.deepEqual(got.refused, [], `an H2H auditor reading this seat refuses A's honest reveal: ${JSON.stringify(got.refused)} - A is FORFEIT in its check, B the lone revealer WINS, so the committee's agreed results 'differ' and no H2H_AUDIT is signed`);
});

// kanban #4637: with the round's contract held, a carried reveal's time is held inside [entry close, round end] - a peer serving its own carry
// time (or none) does not push it past the window
import { contractFor } from './window-fixture.js';
import { encodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { roundEndMs } from '../../arena-protocol/src/first-mark.js';
test('kanban #4637: a carried reveal is kept inside the round\'s reveal window when the contract is held', async () => {
  const roundId = new Uint8Array(randomBytes(32));
  const now = Date.now();
  const contract = { ...contractFor([new Uint8Array(32).fill(1)], 3000n), entryCloseMs: BigInt(now - 3600000), startTimeMs: BigInt(now - 3700000) };
  const end = Number(roundEndMs(contract));
  assert.ok(end < now, 'the fixture round is over');
  const mk = (move) => { const sessionPubkey = new Uint8Array(randomBytes(32)), entryId = new Uint8Array(randomBytes(32)), salt = new Uint8Array(randomBytes(32));
    return { entryId, move, salt, entry: { roundId, sessionPubkey, commit: headToHeadCommit({ roundId, entryKey: sessionPubkey, move, salt }) } }; };
  const a = mk(1), b = mk(2);
  const db = openStore(':memory:');
  const row = { contract: encodeRoundContract(contract) };
  const round = { db, get: () => row, revealsOf: Round.prototype.revealsOf, putReveal: Round.prototype.putReveal };
  const peer = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ round: hex(roundId), reveals: [{ entry: hex(a.entryId), move: a.move, salt: hex(a.salt), receivedMs: now - 5 },
      { entry: hex(b.entryId), move: b.move, salt: hex(b.salt) }] })); });
  const peerUrl = await listen(peer);
  const v = new Verifier(round, { peers: [peerUrl] });
  try { await v.carryReveals(roundId, [a, b].map((x) => ({ entryId: x.entryId, entry: x.entry })), 3); } finally { peer.closeAllConnections(); peer.close(); }
  const got = new Map(round.revealsOf(roundId).map((r) => [hex(r.entryId), r.receivedMs]));
  assert.equal(got.size, 2, 'both reveals were carried');
  assert.equal(got.get(hex(a.entryId)), end, 'a late peer time is held at the round end');
  assert.equal(got.get(hex(b.entryId)), Number(contract.entryCloseMs), 'no time served: the entry close');
});
