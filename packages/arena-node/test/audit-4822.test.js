// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4822 (audit wf20 f0-longrun-installer-1): GET /owner/leave is public and unauthenticated, and on every request it read and
// decoded EVERY row of the rounds table (no LIMIT, no window, no cache) and asked signerNodes / entriesOf / stateOf for each. Used rounds
// are never pruned (second-host seat 2: 52k used of 206k), so after weeks a stranger repeating GET /owner/leave held the event loop for
// seconds per request. Safe: one request reads a bounded number of stored rounds; rounds not counted yet keep the seat not free (fail
// closed); rounds free for good are not read again.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { schnorr } from '@noble/curves/secp256k1.js';
import { ownerSecretFromSeed } from '../src/owner.js';
import { encodeRoundContract, decodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { serve } from '../src/server.js';
import { openStore, CLOSED } from '../src/store.js';

const CONTRACT_HEX = readFileSync(new URL('../../arena-client/test/page-collect-other-seeds.test.js', import.meta.url), 'utf8').match(/CONTRACT_HEX = '([0-9a-f]+)'/)[1];

test('GET /owner/leave (public) reads a bounded number of stored rounds, not every round the seat ever held', async () => {
  const secret = ownerSecretFromSeed(new Uint8Array(32).fill(7));
  const ownerRec = { pubkey: toHex(schnorr.getPublicKey(secret)), claimedAtMs: 1 };
  const store = { read: () => ownerRec, write: (o) => Object.assign(ownerRec, o), writeCode: () => {} };
  const seat = await serve(openStore(':memory:'), { port: 0, owner: { store } });
  try {
    const base = `http://127.0.0.1:${seat.port}`;
    const db = seat.round.db;
    // weeks of uptime: 20,000 old rounds held, half of them signed by this seat (ended long ago, objection windows over)
    const c = decodeRoundContract(fromHex(CONTRACT_HEX));
    const bytes = Buffer.from(encodeRoundContract({ ...c, nodes: [seat.round.pubkey, ...c.nodes.slice(1)] }));
    const ins = db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, ?, ?)');
    const signs = db.prepare('INSERT INTO signer_nodes (round_id, pubkey) VALUES (?, ?)');
    db.exec('BEGIN');
    for (let i = 0; i < 20000; i++) { const id = randomBytes(32); ins.run(id, bytes, CLOSED, 1); if (i % 2) signs.run(id, Buffer.from(seat.round.pubkey)); }
    db.exec('COMMIT');
    let asked = 0;
    for (const f of ['signerNodes', 'entriesOf']) { const orig = seat.round[f].bind(seat.round); seat.round[f] = (rid) => { asked++; return orig(rid); }; }
    const t0 = performance.now();
    const r = await fetch(`${base}/owner/leave`);   // no signature, no owner key: any stranger
    const ms = Math.round(performance.now() - t0);
    assert.equal(r.status, 200);
    const first = await r.json();
    console.log(`GET /owner/leave over 20,000 stored rounds: ${asked} rounds read, ${ms} ms on the seat, uncounted ${first.uncounted}`);
    assert.ok(asked <= 1000, `one stranger GET /owner/leave read ${asked} stored rounds (${ms} ms); the door reads every round the seat ever held`);
    // not counted yet: never "free now" on a partial count
    assert.equal(first.freeNow, false);
    assert.ok(first.uncounted > 0);
    // the rest is counted in passes after it; then free, and the done rounds are not read again
    let st = first;
    for (let i = 0; i < 120 && st.uncounted; i++) { await new Promise((ok) => setTimeout(ok, 250)); st = await (await fetch(`${base}/owner/leave`)).json(); }
    assert.equal(st.uncounted, undefined, 'all rounds counted in the end');
    assert.equal(st.freeNow, true);
    assert.equal(st.owed, 0);
    await new Promise((ok) => setTimeout(ok, 3100));
    asked = 0;
    const again = await (await fetch(`${base}/owner/leave`)).json();
    assert.equal(again.freeNow, true);
    assert.equal(asked, 0, `rounds free for good were read again: ${asked}`);
  } finally { await seat.close(); }
});
