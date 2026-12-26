// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4660 (audit wf20 d1 longrun-settle 1, gap in #4246): a protocol-27 (named, Arena lock) seat draws a MuSig2 nonce session per round
// scope. Before #4598 they sat in LockSettlement.pairs, never dropped; since #4598 they sit in the nonce pool, which was swept only once full
// (PAIRS_ALL over every signing), so a seat up for weeks kept every finished round's session - its public nonces, a copy of its signing
// secret and the unspent BIP-327 secret nonces - in memory. The safe behaviour: a round's sessions are let go of once past the hold.
import { moneyWriters } from './money-store-stub.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';

import { LockSettlement } from '../src/settlement.js';
import * as curve from '../src/curve.js';

const ROUNDS = 4400;
const b32 = (n) => { const b = new Uint8Array(32); b[31] = n; b[0] = 1; return b; };
const toHex = (b) => Buffer.from(b).toString('hex');

test('a protocol-27 seat does not keep the nonce sessions of rounds long past their hold', async () => {
  const realNow = Date.now;
  let skew = 0;
  Date.now = () => realNow() + skew;
  try {
    const seats = [1, 2, 3, 4, 5, 6, 7].map((n) => { const secret = b32(0x40 + n); return { secret, pubkey: schnorr.getPublicKey(secret) }; });
    const me = seats[0];
    const round = { ...moneyWriters(), pubkey: me.pubkey, identity: { secret: me.secret }, get: () => null, lockSettlement: () => null, now: () => Date.now() };
    const s = new LockSettlement(round, { curve, dkg: {}, port: {}, random: (n) => globalThis.crypto.getRandomValues(new Uint8Array(n)) });
    const contract = { protocolVersion: 1, nodes: seats.map((x) => x.pubkey), settlementSlots: 7 };
    s.message = async (rid) => ({ ok: true, named: true, message: rid, txid: toHex(rid), contract, payouts: [] });
    const hold = s.noncePool.holdMs();
    assert.ok(Number.isFinite(hold) && hold > 0);
    // thousands of rounds a day: one round every 30 s of (simulated) uptime, about 1.5 days
    for (let i = 0; i < ROUNDS; i++) {
      skew += 30_000;
      const rid = new Uint8Array(32); new DataView(rid.buffer).setUint32(0, i + 1);
      const c = await s.commit(rid, { own: true });
      assert.equal(c.ok, true, c.why);
      assert.equal(c.named, true);
    }
    // sessions of every kind the seat keeps for named rounds
    let kept = 0; let unspent = 0; let stale = 0;
    const now = Date.now();
    for (const map of s.noncePool.pools.values()) for (const p of map.values()) {
      kept += 1;
      if (p.nonces && p.nonces.secnonces.some((x) => x !== null)) unspent += 1;
      if (now - p.at > 2 * Math.max(hold, 1000)) stale += 1;
    }
    for (const p of s.pairs.values()) if (p.nonces && p.nonces.secnonces.some((x) => x !== null)) { kept += 1; unspent += 1; stale += 1; }
    assert.equal(kept, s.noncePool.count, 'the pool counts what it holds');
    assert.equal(stale, 0, `after ${ROUNDS} named rounds the seat still keeps ${kept} nonce sessions (${unspent} with unspent secret nonces), ${stale} long past the hold`);
    assert.ok(kept <= Math.ceil((2 * Math.max(hold, 1000)) / 30_000) + 1, `kept ${kept} sessions, more than the hold covers`);
    // a fresh commit inside the hold is still kept and usable
    const rid = new Uint8Array(32); rid[0] = 0xff;
    const c = await s.commit(rid, { own: true });
    assert.equal(c.ok, true, c.why);
    assert.ok(s.noncePool.holds(toHex(rid)) || [...s.noncePool.subs.keys()].some((k) => k.startsWith(toHex(rid))), 'the new round\'s session is kept');
  } finally {
    Date.now = realNow;
  }
});
