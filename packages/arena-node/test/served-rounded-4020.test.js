// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #4020 (follow-up of #3947): GET /served read, decoded and looked up every FINAL the seat holds in the window again for every
// window that differed by a millisecond - the door cache answers only the same query, and #3947 kept only the signature checks.
// SAFE: a window rounded out to a coarse step is read once; every window inside it is answered from that read, cut back to exactly the
// rows it asks for - no row outside it, none inside it left out, a FINAL that came or was replaced since the read counted as it stands.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { serve } from '../src/server.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { signFinalSig } from '../../arena-protocol/src/final-sig.js';
import { servedNodes } from '../../arena-protocol/src/served-nodes.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { b32, opts } from './window-fixture.js';

const SECRETS = [b32(0x41), b32(0x42), b32(0x43)];
const SEATS = SECRETS.map((s) => schnorr.getPublicKey(s));
const ridOf = (i) => { const rid = new Uint8Array(32); rid[0] = 0x5a; rid[1] = i >> 8; rid[2] = i & 0xff; return rid; };
const finalOf = (rid, s, at, entry = 1) => signFinalSig({ roundId: rid, entryId: b32(entry), runId: b32(0x77), signerPubkey: schnorr.getPublicKey(s), signedAtMs: BigInt(at) }, (d) => schnorr.sign(d, s));

// every FINAL row read by the seat's GET /served reads (round.js finalSigsBetween, finalSigRowsBetween), counted on the store it is handed
function countedStore() {
  const store = openStore(':memory:');
  const prepare = store.prepare;
  store.read = 0;
  store.prepare = (sql) => {
    const st = prepare(sql);
    if (!/FROM final_sigs WHERE seen_ms/.test(sql)) return st;
    return { all: (...a) => { const rows = st.all(...a); store.read += rows.length; return rows; } };
  };
  const ins = store.prepare('INSERT OR REPLACE INTO final_sigs (round_id, entry_id, run_id, signer_pubkey, bytes, seen_ms) VALUES (?, ?, ?, ?, ?, ?)');
  store.putFinal = (bytes, seen) => ins.run(bytes.subarray(3, 35), bytes.subarray(35, 67), bytes.subarray(67, 99), bytes.subarray(99, 131), bytes, seen);
  const sn = store.prepare('INSERT OR IGNORE INTO signer_nodes (round_id, pubkey) VALUES (?, ?)');
  store.seat = (rid) => { for (const k of SEATS) sn.run(rid, k); };
  return store;
}

test('a stranger shifting GET /served?to= or &from= by 1 ms does not make the seat read every held FINAL again', async () => {
  const ROUNDS = 400;
  const store = countedStore();
  const now = Date.now();
  for (let i = 0; i < ROUNDS; i++) {
    const rid = ridOf(i), at = now - 3600000 - i * 1000;
    store.seat(rid);
    for (const s of SECRETS) store.putFinal(finalOf(rid, s, at), at);
  }
  const d = await serve(store, { port: 0, ...opts });
  try {
    const get = async (from, to) => (await fetch(`http://127.0.0.1:${d.port}/served?to=${to}&from=${from}`)).json();
    const first = await get(now - 86400000, now);
    assert.equal(first.rounds, ROUNDS, 'every held round is listed');
    const before = store.read;
    assert.ok(before >= ROUNDS * SEATS.length, 'the first read reads every held FINAL');
    const shifted = [];
    for (let i = 1; i <= 3; i++) shifted.push(await get(now - 86400000, now + i), await get(now - 86400000 + i, now));
    for (const j of shifted) assert.equal(j.rounds, ROUNDS, 'a shifted window lists every held round too');
    const again = store.read - before;
    assert.ok(again < ROUNDS, `six windows shifted by 1-3 ms read ${again} held FINAL rows again (${ROUNDS * SEATS.length} are held): every held FINAL read anew`);
  } finally { await d.close(); }
});

test('each window answered from a rounded read is exactly the window: its edges, a FINAL that came since and one replaced since', async () => {
  const store = countedStore();
  const now = Date.now();
  const H = 3600000;
  const ref = { db: store };
  // what GET /served answered before #4020: the window's own read, servedNodes over it with a plain verifier
  const exact = (from, to) => {
    const rounds = Round.prototype.finalSigsBetween.call(ref, from, to).map((r) => ({ ...r, committee: Round.prototype.signerNodes.call(ref, r.roundId) }));
    const got = servedNodes({ rounds, fromMs: from, toMs: to, verify: (sg, m, k) => schnorr.verify(sg, m, k) });
    return { rounds: got.rounds, root: got.root, nodes: got.nodes, refused: got.refused.length,
      held: rounds.map((r) => ({ roundId: toHex(r.roundId), finals: r.finals.map(toHex) })) };
  };
  const at = [];
  for (let i = 0; i < 8; i++) {
    const rid = ridOf(i), t = now - 2 * H - i * 7 * 60000 - 1234;   // FINALs 7 minutes apart: windows cut between them
    at.push(t);
    store.seat(rid);
    for (const [j, s] of SECRETS.entries()) store.putFinal(finalOf(rid, s, t + j), t + j + 2);
  }
  // a FINAL whose signature does not verify, and one by a key not of the round's committee
  const bad = finalOf(ridOf(20), SECRETS[0], at[2]); bad[bad.length - 1] ^= 1; store.seat(ridOf(20)); store.putFinal(bad, at[2] + 5);
  store.putFinal(finalOf(ridOf(3), b32(0x44), at[3], 3), at[3] + 5);
  const d = await serve(store, { port: 0, ...opts });
  try {
    const get = async (from, to) => {
      const j = await (await fetch(`http://127.0.0.1:${d.port}/served?to=${to}&from=${from}&finals=1`)).json();
      return { rounds: j.rounds, root: j.root, nodes: j.nodes, refused: j.refused, held: j.held.map((r) => ({ roundId: r.roundId, finals: r.finals })) };
    };
    const check = async (from, to, what) => { const want = exact(from, to); assert.deepEqual(await get(from, to), want, what); return want; };
    const whole = await check(now - 24 * H, now, 'the whole day');
    assert.equal(whole.rounds, 8);
    assert.equal(whole.refused, 2, 'the forged FINAL and the stranger\'s are refused');
    // edges through the rows: a signed time on the edge, one ms either side; a read edge (arrival + 5 s) on a row
    for (const t of [at[3], at[5]]) for (const e of [-1, 0, 1, 2, 3]) {
      await check(t + e, now + e, `from at a FINAL's time ${e >= 0 ? '+' : ''}${e}`);
      await check(now - 24 * H + e, t + e, `to at a FINAL's time ${e >= 0 ? '+' : ''}${e}`);
      await check(t + e - 5000, t + 5000 + e, `a read edge on a FINAL's arrival ${e >= 0 ? '+' : ''}${e}`);
    }
    const narrow = await check(at[4] - 1, at[4] + 3, 'one round');
    assert.equal(narrow.rounds, 1);
    // a FINAL that came after the read: counted at once
    const rid8 = ridOf(8), t8 = Date.now();
    store.seat(rid8);
    for (const s of SECRETS) store.putFinal(finalOf(rid8, s, t8), t8);
    const late = await check(now - 24 * H + 7, t8 + 1, 'a round that came since');
    assert.equal(late.rounds, 9);
    // a held FINAL replaced (final_sigs keeps the latest per seat and run): its old place no longer counts it, its new one does
    const t9 = Date.now() + 1;
    store.putFinal(finalOf(ridOf(4), SECRETS[1], t9), t9);
    const old = await check(at[4] - 1, at[4] + 4, 'the replaced FINAL\'s old place');
    assert.deepEqual(old.nodes.map((n) => n.key).sort(), [SEATS[0], SEATS[2]].map(toHex).sort(), 'the replaced seat is no longer counted where its FINAL was');
    await check(now - 24 * H + 9, t9 + 1, 'the day with the replaced FINAL');
  } finally { await d.close(); }
});
