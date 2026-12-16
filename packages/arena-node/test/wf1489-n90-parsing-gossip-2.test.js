// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 n90-parsing-gossip-2: ONE SEAT'S /reveals ANSWER WITH A null ROW BREAKS EVERY HONEST SEAT'S HEAD-TO-HEAD CLOSE (P4, a bypass of #2708).
// verify.js carryReveals reads each peer's GET /reveals inside a try, but walks the rows OUTSIDE it: `byId.get(String(r.entry))` on a null row
// throws a TypeError out of carryReveals, so #headToHeadClose's `decided` rejects - no verdict is signed - and the peers after the bad seat (which
// may hold the missing reveal) are never asked. A walk-away entry (no reveal anywhere) keeps allHeld() false, so the bad seat is asked on every
// close and retry: the round is never decided at any honest seat that asks it.
// Safe behaviour: a malformed row is skipped like any row that does not open a commitment; the pull goes on and returns.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { Verifier } from '../src/verify.js';
import { headToHeadCommit } from '../../arena-protocol/src/head-to-head.js';

const hex = (b) => Buffer.from(b).toString('hex');
const listen = (srv) => new Promise((r) => srv.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${srv.address().port}`)));

test('n90-parsing-gossip-2: a peer answering {"reveals":[null]} does not break the reveal pull of a head-to-head close', async () => {
  const roundId = new Uint8Array(randomBytes(32)), sessionPubkey = new Uint8Array(randomBytes(32)), entryId = new Uint8Array(randomBytes(32));
  const salt = new Uint8Array(randomBytes(32)), move = 1;
  const commit = headToHeadCommit({ roundId, entryKey: sessionPubkey, move, salt });
  const entries = [{ entryId, entry: { roundId, sessionPubkey, commit } }];
  const bad = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"reveals":[null]}'); });
  const good = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ reveals: [{ entry: hex(entryId), move, salt: hex(salt) }] }));
  });
  const badUrl = await listen(bad), goodUrl = await listen(good);
  const held = [];
  const round = { revealsOf: () => held.slice(), putReveal: (r) => { held.push(r); return true; } };
  const v = new Verifier(round, { peers: [badUrl, goodUrl] });
  let outcome;
  try { await v.carryReveals(roundId, entries, 3); outcome = 'returned'; } catch (e) { outcome = `threw: ${e.message}`; }
  bad.closeAllConnections(); good.closeAllConnections(); bad.close(); good.close();
  assert.equal(outcome, 'returned', 'carryReveals must not throw on one peer\'s malformed row: #headToHeadClose signs no verdict when it does');
  assert.equal(held.length, 1, 'the honest peer after the bad one is still asked and its reveal carried');
});
