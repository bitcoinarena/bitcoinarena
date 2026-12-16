// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Regression tests for kanban #3939 (audit settle a9-1-1):
// POST /settle-commit, /settle-share, and /settle-signature do not rebuild planOf on every stranger ask with a made-up
// &federation= id (on either a one-federation or an any-federation round), nor on a round whose plan or P-open refuses,
// including concurrent bursts. Real federations of an any-federation split, retries after BUILD_MISS_MS, own passes, and
// bookResync still rebuild cleanly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

import { moneyWriters } from './money-store-stub.js';
import { LockSettlement } from '../src/settlement.js';
import * as curve from '../src/curve.js';

// Pin the five-second retry window independently of the cache implementation.
const BUILD_MISS_MS = 5000;
const RID = new Uint8Array(32).fill(0x7c);
const FED_REAL = 'aa'.repeat(32);
const CLAIM_PK = curve.pointFromScalar(7n);
const TXID = 'bb'.repeat(32);
const MSG = 'cc'.repeat(32);
const SIG = new Uint8Array(64);

function makeSeat({ planOf, now = () => 10000, stakeSecrets = { open: async () => ({ ok: true, preimage: new Uint8Array(32).fill(1) }) },
  port = { settle: async () => ({ message: MSG, txid: TXID }) }, round = null, orderBook = null, pickResync = null } = {}) {
  const r = round || { ...moneyWriters(), get: () => null, lockSettlement: () => null, fedLockSettlementsOf: () => [] };
  const s = new LockSettlement(r, { curve, random: (n) => new Uint8Array(randomBytes(n)), dkg: {}, port, stakeSecrets, now, orderBook, pickResync });
  let rebuilt = 0;
  s.planOf = async (...a) => { rebuilt++; return planOf(...a); };
  return { s, rebuilt: () => rebuilt };
}

test('#3939: any-federation round refuses junk &federation= ids on commit/share/take and concurrent bursts without rebuilding, while real federation builds', async () => {
  let clock = 10000;
  const plan = {
    ok: true,
    anyFed: true,
    claimPk: CLAIM_PK,
    held: { signerNode: { id: 1, share: 9n } },
    contract: { settlementSlots: 2, nodes: [new Uint8Array(32).fill(1), new Uint8Array(32).fill(2)] },
    plan: { payouts: [], claims: [] },
    lockEntry: new Map(),
    split: { settlements: [{ federation: FED_REAL, claims: [], payouts: [], nonce: new Uint8Array(8) }] },
  };
  const { s, rebuilt } = makeSeat({
    now: () => clock,
    planOf: async () => { await new Promise((r) => setTimeout(r, 5)); return plan; },
  });

  // Concurrent burst of 30 junk federation ids across commit, share, and take -> coalesced to 1 planOf call
  const burst = [];
  for (let i = 0; i < 10; i++) burst.push(s.commit(RID, { federation: randomBytes(32).toString('hex') }));
  for (let i = 0; i < 10; i++) burst.push(s.share(RID, [], { federation: randomBytes(32).toString('hex') }));
  for (let i = 0; i < 10; i++) burst.push(s.take(RID, SIG, { federation: randomBytes(32).toString('hex') }));
  const res = await Promise.all(burst);
  for (const r of res) {
    assert.equal(r.ok, false);
    assert.equal(r.status, 404);
    assert.match(r.why, /moves nothing in federation/);
  }
  assert.equal(rebuilt(), 1, 'concurrent junk federation burst ran planOf more than once');

  // Calling message() without &federation= on an any-federation round also refuses without rebuilding
  for (let i = 0; i < 10; i++) {
    const r = await s.commit(RID, {});
    assert.equal(r.ok, false);
    assert.match(r.why, /takes any federation/);
  }
  assert.equal(rebuilt(), 1, 'no-federation asks on an any-federation round rebuilt planOf');

  // Asking for the REAL federation in the split builds once and caches in this.built
  const real1 = await s.commit(RID, { federation: FED_REAL });
  assert.equal(real1.ok, true, real1.why);
  assert.equal(rebuilt(), 2, 'real federation built once');
  const real2 = await s.commit(RID, { federation: FED_REAL });
  assert.equal(real2.ok, true, real2.why);
  assert.equal(rebuilt(), 2, 'cached real federation did not rebuild');
});

test('#3939: refusing planOf caches miss across commit/share/take and random federations, expires after BUILD_MISS_MS, and own:true bypasses it', async () => {
  let clock = 20000;
  let ready = false;
  const goodPlan = {
    ok: true,
    anyFed: false,
    claimPk: CLAIM_PK,
    held: { signerNode: { id: 1, share: 9n } },
    contract: { settlementSlots: 2, nodes: [new Uint8Array(32).fill(1), new Uint8Array(32).fill(2)] },
    plan: { payouts: [], claims: [], nonce: new Uint8Array(8) },
    locks: new Map(),
    lockEntry: new Map(),
  };
  const { s, rebuilt } = makeSeat({
    now: () => clock,
    planOf: async () => (ready ? goodPlan : { ok: false, status: 409, why: 'no lock is claimed: runs not yet final' }),
  });

  // 20 unsigned asks without federation + 20 with random federations -> 1 planOf call total
  for (let i = 0; i < 10; i++) assert.equal((await s.commit(RID, {})).ok, false);
  for (let i = 0; i < 10; i++) assert.equal((await s.share(RID, [], {})).ok, false);
  for (let i = 0; i < 10; i++) assert.equal((await s.commit(RID, { federation: randomBytes(32).toString('hex') })).ok, false);
  for (let i = 0; i < 10; i++) assert.equal((await s.take(RID, SIG, { federation: randomBytes(32).toString('hex') })).ok, false);
  assert.equal(rebuilt(), 1, 'refusing planOf was rebuilt more than once within BUILD_MISS_MS');

  // Round becomes ready: own:true (this seat's own pass) bypasses the miss cache immediately
  ready = true;
  const own = await s.commit(RID, { own: true });
  assert.equal(own.ok, true, own.why);
  assert.equal(rebuilt(), 2, 'own:true rebuilt immediately once ready');

  // Subsequent external ask hits built without rebuilding
  const peer = await s.commit(RID, {});
  assert.equal(peer.ok, true, peer.why);
  assert.equal(rebuilt(), 2);

  // Test expiry on a second round where ready flips after BUILD_MISS_MS
  const RID2 = new Uint8Array(32).fill(0x7d);
  ready = false;
  assert.equal((await s.commit(RID2, {})).ok, false);
  assert.equal((await s.commit(RID2, {})).ok, false);
  assert.equal(rebuilt(), 3);
  ready = true;
  clock += BUILD_MISS_MS + 1;
  const afterExpiry = await s.commit(RID2, {});
  assert.equal(afterExpiry.ok, true, afterExpiry.why);
  assert.equal(rebuilt(), 4, 'external ask rebuilt after BUILD_MISS_MS elapsed');
});

test('#3939: loser P-open refusal is cached for BUILD_MISS_MS and bookResync clears the miss cache immediately', async () => {
  let clock = 30000;
  let openOk = false;
  let openCalls = 0;
  const pk = new Uint8Array(32).fill(3);
  const eid = new Uint8Array(32).fill(4);
  const { s, rebuilt } = makeSeat({
    now: () => clock,
    stakeSecrets: {
      open: async () => {
        openCalls++;
        return openOk ? { ok: true, preimage: new Uint8Array(32).fill(9) } : { ok: false, why: 'not enough shares yet' };
      },
    },
    pickResync: async () => true,
    planOf: async () => ({
      ok: true,
      anyFed: false,
      claimPk: CLAIM_PK,
      held: { signerNode: { id: 1, share: 9n } },
      contract: { settlementSlots: 2, nodes: [new Uint8Array(32).fill(1), new Uint8Array(32).fill(2)] },
      plan: { payouts: [], claims: [{ kind: 'stake', pubkey: pk }], nonce: new Uint8Array(8) },
      locks: new Map([[Buffer.from(pk).toString('hex'), { fields: { paymentImage: { kind: 'hash' } } }]]),
      lockEntry: new Map([[Buffer.from(pk).toString('hex'), eid]]),
    }),
  });

  // 20 stranger asks while P cannot open -> 1 planOf and 1 stakeSecrets.open
  for (let i = 0; i < 20; i++) {
    const r = await s.commit(RID, {});
    assert.equal(r.ok, false);
    assert.match(r.why, /loser's P could not be opened/);
  }
  assert.equal(rebuilt(), 1, 'P-open refusal rebuilt planOf repeatedly');
  assert.equal(openCalls, 1, 'P-open refusal retried stakeSecrets.open repeatedly');

  // bookResync finding fresh state clears the cached miss and rebuilds immediately
  openOk = true;
  const resynced = await s.bookResync(RID);
  assert.equal(resynced, true);
  const ok = await s.commit(RID, {});
  assert.equal(ok.ok, true, ok.why);
  assert.equal(rebuilt(), 2);
});
