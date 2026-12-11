// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 r100 entry-2 (find only): the way back from a hosted round (§25B, handoff.js handoffSignedResult) asks every hoster for
// /results?round=<r>&entry=<e> and takes every signed result a seat returns that names the round and a committee member - it never checks the
// result is of THIS entry's player (a result names round + player key, not the entry). ONE seat of the round answers with another player's
// results (public: every seat serves them, each signed by its node) and the page shows that player's WIN, "final", as the player's own.
// Safe behaviour: only results of the entry's own player count.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handoffSignedResult } from '../src/handoff.js';
import { encodePlayerResult, resultId, joinSignedResult } from '../../arena-protocol/src/result.js';
import { DELIVERED, FAILED } from '../../arena-protocol/src/payout.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const RID = new Uint8Array(32).fill(0x11), EID = new Uint8Array(32).fill(0x22);
const ME = new Uint8Array(32).fill(0x33), OTHER = new Uint8Array(32).fill(0x44);
const nodes = [1, 2, 3, 4, 5, 6, 7].map((i) => new Uint8Array(32).fill(0x50 + i));
// a stand-in BIP-340: a "signature" is the result id followed by the node key; verify checks exactly that
const sign = (id, pk) => { const s = new Uint8Array(64); s.set(id, 0); s.set(pk, 32); return s; };
const verify = (sig, id, pk) => toHex(sig.slice(0, 32)) === toHex(id) && toHex(sig.slice(32)) === toHex(pk);
const signed = (player, outcome, score, node) => {
  const r = { roundId: RID, playerPubkey: player, outcome, score, transcriptHash: new Uint8Array(32).fill(7), simCoreHash: new Uint8Array(32).fill(8), nodePubkey: node };
  return joinSignedResult(encodePlayerResult(r), sign(resultId(r), node));
};
const cat = (parts) => { const n = parts.reduce((a, p) => a + p.length, 0), o = new Uint8Array(n); let i = 0; for (const p of parts) { o.set(p, i); i += p.length; } return o; };

test('wf1489 r100 entry-2: one seat answers another player\'s results and the way back shows them as the player\'s own', async () => {
  const committee = nodes.map((n, i) => ({ node: toHex(n), endpoint: `https://n${i}.example` }));
  // six honest seats: this entry's player FAILED, score 3, each its own signature
  // seat 7 (the attacker): another player's DELIVERED, score 9999, signed by all seven nodes (copied from their own /results)
  const fetcher = async (url) => {
    const i = Number(/n(\d)\.example/.exec(url)[1]);
    const body = i === 6 ? cat(nodes.map((n) => signed(OTHER, DELIVERED, 9999, n))) : signed(ME, FAILED, 3, nodes[i]);
    if (i !== 6) await new Promise((r) => setTimeout(r, 30));
    return { ok: true, arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) };
  };
  const got = await handoffSignedResult({ roundId: toHex(RID), entryId: toHex(EID), committee, verify, fetcher });
  assert.equal(got.ok, true);
  assert.equal(got.outcome, FAILED, `the page shows ${got.outcome}, score ${got.score}, final ${got.final} (${got.signers.length} signers) - another player's result`);
  assert.equal(got.score, 3);
});
