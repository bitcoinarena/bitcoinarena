// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 r100 (find-only): handoffSignedResult (the 2.0 result line after a hosted head-to-head round, §25B.4 "the frontend reads the
// result from the committee's signed records") groups every record a seat sends for GET /results?round=&entry= without checking the record is
// THIS entry's: a result names its player key, not the entry, and only the round id is compared. One seat answers with the opponent's
// records - public, each signed by its own node - and the page shows the opponent's outcome as final, signed by all seven.
import test from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { handoffSignedResult } from '../../arena-client/src/handoff.js';
import { encodePlayerResult, resultId, joinSignedResult } from '../../arena-protocol/src/result.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

test('r100-h2h-1: one seat answering with the opponent\'s signed records does not set the player\'s shown result', async () => {
  const round = 'ab'.repeat(32), entry = 'cd'.repeat(32);
  const mine = new Uint8Array(32).fill(9), theirs = new Uint8Array(32).fill(8);
  const keys = Array.from({ length: 7 }, (_, i) => new Uint8Array(32).fill(i + 1));
  const committee = keys.map((k, i) => ({ node: toHex(schnorr.getPublicKey(k)), endpoint: `http://127.0.0.1:${100 + i}` }));
  const rec = (k, player, outcome, score) => {
    const r = { roundId: fromHex(round), playerPubkey: player, outcome, score, transcriptHash: new Uint8Array(32).fill(3), simCoreHash: new Uint8Array(32).fill(4), nodePubkey: schnorr.getPublicKey(k) };
    return joinSignedResult(encodePlayerResult(r), schnorr.sign(resultId(r), k));
  };
  const cat = (bs) => { const out = new Uint8Array(bs.reduce((n, b) => n + b.length, 0)); let at = 0; for (const b of bs) { out.set(b, at); at += b.length; } return out; };
  // the player WON: every honest seat signed DELIVERED for his key. The opponent's records (FAILED) are public at every seat.
  const honest = (i) => rec(keys[i], mine, 'DELIVERED', 1);
  const opponentAll = cat(keys.map((k) => rec(k, theirs, 'FAILED', 0)));
  const fetcher = async (u) => {
    const port = Number(new URL(u).port);
    if (port === 100) return new Response(opponentAll);                       // the one bad seat, answering first
    await new Promise((ok) => setTimeout(ok, 30));
    return new Response(honest(port - 100));
  };
  const verify = (sig, msg, key) => { try { return schnorr.verify(sig, msg, key); } catch { return false; } };
  const got = await handoffSignedResult({ roundId: round, entryId: entry, committee, verify, fetcher, session: toHex(mine) });
  console.log(`shown: ${got.outcome} score ${got.score}, signers ${got.signers && got.signers.length}, final ${got.final}`);
  assert.equal(got.outcome, 'DELIVERED', 'the player won; one seat\'s copy of the opponent\'s records must not be shown as his result');
});
