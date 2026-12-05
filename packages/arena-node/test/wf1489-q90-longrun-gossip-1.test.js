// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 q90-longrun-gossip-1 (find only): A ROUND SERVED DAYS AGO MUST NOT COUNT AS SERVED TODAY.
//
// GET /served (and the item purchase / node bounty / funding reads built on it) names the nodes that served a round in a window by the
// signed time of their FINAL signatures. GET /final-sig signs a FRESH FINAL at the seat's clock for every run that is FINAL here, for
// ever, to anybody; POST /final-sig keeps it with INSERT OR REPLACE (round.js putFinalSig), so the stored FINAL of an old round is
// replaced by one signed now. Safe behaviour stated here: three days after a round went FINAL, a stranger who GETs the holder's fresh
// FINAL and POSTs it back (and a committee seat that POSTs a fresh FINAL of its own) does not make that old round count in today's
// 24 h served window: GET /served?to=<now> names nobody for it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { sevenSignerNodes } from './window-fixture.js';
import { testNow, skipTo } from './test-clock.js';
import { windowsOf } from '../../arena-protocol/src/window.js';
import { resultFinality } from '../src/finality.js';
import { signFinalSig } from '../../arena-protocol/src/final-sig.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const DAY = 24 * 3600 * 1000;

test('a FINAL round of three days ago is not made "served today" by re-signed FINALs posted back to the seat', { timeout: 90000 }, async () => {
  const w = await sevenSignerNodes(1000, undefined, { endMs: testNow() + 4000 });
  try {
    w.sign('agrees', () => ({}), { posted: false });
    w.post('agrees', 5);
    const eid = w.runs.agrees.eid;
    skipTo(Number(windowsOf(w.contract).finalAfterMs) + 100);
    const signed = await w.finalNow('agrees');
    assert.equal(signed.state, 'FINAL', signed.why);
    const base = `http://127.0.0.1:${w.holder.port}`;
    const q = `round=${toHex(w.rid)}&entry=${toHex(eid)}`;
    const servedNow = async () => (await fetch(`${base}/served?to=${w.holder.round.now()}`)).json();
    const atFinal = await servedNow();
    console.log(`  served at FINAL time: ${atFinal.nodes.length} node(s), ${atFinal.rounds} round(s)`);

    // three days pass: the round was served three days ago, nobody served anything since
    skipTo(testNow() + 3 * DAY);
    const before = await servedNow();
    assert.equal(before.rounds, 0, 'control: before the refresh the old round is not in today\'s window');

    // a stranger: the holder's own FINAL, signed fresh on a GET, POSTed straight back
    const fresh = await fetch(`${base}/final-sig?${q}`);
    const freshBytes = new Uint8Array(await fresh.arrayBuffer());
    const back = await fetch(`${base}/final-sig?${q}`, { method: 'POST', body: freshBytes });
    const backSaid = `${back.status} ${await back.text()}`;
    // and one committee seat re-signing its own FINAL at today's clock (what its own GET /final-sig hands anybody)
    const f = resultFinality(w.holder.round, w.rid, eid);
    const runId = fromHex(typeof f.runId === 'string' ? f.runId : toHex(f.runId));
    const x = { roundId: w.rid, entryId: eid, runId, signerPubkey: schnorr.getPublicKey(w.others[0]), signedAtMs: BigInt(w.holder.round.now()) };
    const peer = await fetch(`${base}/final-sig?${q}`, { method: 'POST', body: signFinalSig(x, (d) => schnorr.sign(d, w.others[0])) });
    const peerSaid = `${peer.status} ${await peer.text()}`;

    const after = await servedNow();
    console.log(`  GET /final-sig three days on: ${fresh.status}; posted back: ${backSaid}; peer's fresh FINAL: ${peerSaid}`);
    console.log(`  served today after the refresh: ${after.rounds} round(s), nodes ${after.nodes.map((n) => `${n.key.slice(0, 8)}=${n.rounds}`).join(' ')}`);
    assert.equal(after.rounds, 0, `a round that went FINAL three days ago counts as served in today's 24 h window (${after.nodes.length} node(s) credited)`);
    assert.deepEqual(after.nodes, [], 'no node served a round in the last 24 h');
  } finally { await w.close(); }
});
