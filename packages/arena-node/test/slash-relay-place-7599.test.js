// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A RELAY'S ONE PLACE FOR A PROOF GOES TO THE ONE THAT CAN BE JUDGED (kanban #7599). The contract, the entry and the objection bundle stand beside the
// accused's signed result, where whoever hands the proof in writes them. A real proof (forfeit-round.js accuse) is put through PUT /slash after the same
// evidence with one of them missing or unreadable: it takes the place, keeps it, and is not refused for the room the other one took.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeFraudProof, encodeFraudProof, fraudProofHash } from '../../arena-protocol/src/slash.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { serve } from '../src/server.js';
import { HOSTED } from './plugins/hosted.js';
import { BOND, accuse, playedRound } from './forfeit-round.js';

const none = new Uint8Array(0), junk = (n) => new Uint8Array(n).fill(7);

/** A seat that relays, the real proof against another seat of the round, and PUT /slash. */
async function relay() {
  const w = playedRound(), accused = w.seats[1], whole = accuse(w, accused, w.player);
  const seat = await serve(w.stores[0], { port: 0, plugins: HOSTED, advertsFor: () => new Map([[toHex(accused.pubkey), { nodePubkey: accused.pubkey, bondTxid: BOND.txid, bondVout: BOND.vout }]]) });
  const at = (bytes) => `http://127.0.0.1:${seat.port}/slash/${toHex(fraudProofHash(bytes))}`;
  const put = async (bytes) => { const r = await fetch(at(bytes), { method: 'PUT', body: bytes }); return { status: r.status, said: await r.text() }; };
  const kept = async (bytes) => { const r = await fetch(at(bytes)); await r.arrayBuffer(); return r.status === 200; };
  return { seat, store: w.stores[0], whole, put, kept, but: (parts) => encodeFraudProof({ ...decodeFraudProof(whole), ...parts }) };
}

const SHORT = { 'no contract': { contract: none }, 'a contract nobody reads': { contract: junk(3) }, 'no entry': { entry: none }, 'an entry nobody reads': { entry: junk(9) },
  'no bundle': { bundle: none }, 'a bundle nobody reads': { bundle: junk(40) }, 'nothing but the evidence': { contract: none, entry: none, bundle: none },
  'a contract that fills the accused\'s share': (whole) => ({ contract: junk(1024 * 1024 - whole.length - 1024) }) };

for (const [what, parts] of Object.entries(SHORT)) test(`the whole proof takes the place of the same evidence with ${what}, and keeps it`, async () => {
  const r = await relay();
  try {
    const short = r.but(typeof parts === 'function' ? parts(r.whole) : parts);
    assert.equal((await r.put(short)).status, 201, 'alone it is kept, as before');
    const whole = await r.put(r.whole);
    assert.equal(whole.status, 201, whole.said);
    assert.equal(await r.kept(r.whole), true);
    assert.equal(await r.kept(short), false, 'the one nobody can judge left with its place');
    assert.equal((await r.put(short)).status, 409, 'and does not come back');
    assert.equal((await r.put(r.whole)).status, 200, 'the whole one is still the one kept');
  } finally { await r.seat.close(); }
});

test('a proof larger than any share is refused before its bundle is read, and the row of a proof fetched for a start stays', async () => {
  const r = await relay();
  try {
    const big = await r.put(r.but({ bundle: junk(1024 * 1024 + 1) }));
    assert.equal(big.status, 507); assert.match(big.said, /that large/);
    const short = r.but({ contract: none });
    assert.equal((await r.put(short)).status, 201);
    r.store.prepare('UPDATE relayed SET accused = NULL WHERE hash = ?').run(fraudProofHash(short));
    const whole = await r.put(r.whole);
    assert.equal(whole.status, 201, whole.said);
    assert.equal(await r.kept(short), true, 'it was in no share, so nothing is freed by it');
  } finally { await r.seat.close(); }
});
