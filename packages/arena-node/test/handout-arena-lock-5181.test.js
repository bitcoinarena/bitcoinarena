// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5181: POST /handout WITH AN ARENA LOCK SHOWN THREW. A round at or past its network's NAMED_CLAIM_HEIGHT (arena-lock.js: mainnet,
// regtest and devnet from 0) makes the page lock in the Arena lock's form - claimKeys and threshold, no claimPk. The page re-posts its handout
// with that lock (x-arena-stake-lock) when the seat refuses the round's offer (kanban #2415), and stakeLockMadeFor read fields.claimPk alone:
// toHex(undefined) threw, every seat answered 400 "Cannot read properties of undefined (reading 'length')", and the order stayed at "Placing
// your order" for good. Safe behaviour: an Arena lock shown with a handout is checked as one (or refused by name), never a 400 TypeError.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lockRound } from './lock-round-fixture.js';
import { lockPort } from './lock-fixture.js';
import { feldmanGroup } from '../src/curve.js';
import { STAKE_LOCK_HEADER } from '../src/server.js';
import { rand, secretScalar } from './window-fixture.js';
import { testNow, skipTo } from './test-clock.js';
import { msForTicks } from '../../arena-protocol/src/tick.js';
import { RPS, RPS_CORE_HASH, RPS_CONFIG_HASH, RPS_GAME_ID } from './plugins/rps/index.js';
import { dealHandout, encodeHandout } from '../../arena-protocol/src/handout.js';
import { FIELD, scalarFrom32 } from '../../arena-protocol/src/shares.js';
import { refundKeyOf, lockFieldsToJson } from '../../arena-protocol/src/stake-lock.js';
import { arenaLockFieldsToJson, arenaLockContractId, namedClaims, namedClaimKeys } from '../../arena-protocol/src/arena-lock.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { encodeRoundContract, decodeRoundContract } from '../../arena-protocol/src/contracts.js';

const deal = (w, key) => { const e = rand(32); return dealHandout({ preimage: secretScalar(), signerNodes: w.c.nodes, roundId: w.rid, playerPubkey: key,
  ephemeralSecret: e, ephemeralPubkey: feldmanGroup.pointX(e), coefficients: Array.from({ length: w.needed - 1 }, () => scalarFrom32(rand(32)) % FIELD),
  needed: w.needed, curve: feldmanGroup }); };
// seat order is the encoded contract's (sorted nodes), which the page and the seat read; w.c.nodes is in the order the nodes started
const seatsOf = (w) => namedClaimKeys(decodeRoundContract(encodeRoundContract(w.c)));

test('kanban #5181: a handout re-posted with an Arena lock (claimKeys) on a refused round gets a named answer, never 400 TypeError', { timeout: 120000 }, async () => {
  const refusing = { why: null };
  const w = await lockRound({ endMs: testNow() + 600000, serveOpts: { refusedFor: () => refusing.why, unenteredGraceMs: 1e12 } });
  try {
    const base = (d) => `http://127.0.0.1:${d.port}`;
    const key = rand(32);
    const dealt = await deal(w, key);
    assert.equal(dealt.ok, true, dealt.why);
    const body = encodeHandout(dealt.handout);
    const outpoint = { txid: rand(32), outIdx: 0n };
    // the page's Arena lock: the round's seat keys and threshold in place of one claim key
    const arena = { paymentImage: { kind: 'point', bytes: dealt.handout.commitments[0] }, amountMsat: 98000n, expiration: w.port.height + 200,
      fallbackAfter: w.port.height + 203, roundId: w.rid, claimKeys: seatsOf(w).seatKeys, threshold: w.needed, refundPk: refundKeyOf(key) };
    const shownArena = { [STAKE_LOCK_HEADER]: JSON.stringify({ outpoint: `${toHex(outpoint.txid)}:0`, fields: arenaLockFieldsToJson(arena) }) };
    refusing.why = 'test: this signer node refuses the round';
    for (const d of w.nodes) {
      const r = await fetch(`${base(d)}/handout`, { method: 'POST', body, headers: shownArena });
      const why = await r.text();
      assert.doesNotMatch(why, /Cannot read properties/, 'the lock check threw');
      assert.equal(r.status, 409, why);
      assert.match(why, /handout refused: .*refuses the round/);
    }
    // the stock lock's path is unchanged: the same handout shown with its stock lock, which the federation holds, is taken back (kanban #2415)
    const stock = { paymentImage: { kind: 'point', bytes: dealt.handout.commitments[0] }, amountMsat: 98000n, claimPk: w.claimPk, refundPk: refundKeyOf(key), expiration: w.port.height + 200 };
    await w.port.put(outpoint, stock);
    const shownStock = { [STAKE_LOCK_HEADER]: JSON.stringify({ outpoint: `${toHex(outpoint.txid)}:0`, fields: lockFieldsToJson(stock) }) };
    for (const d of w.nodes) {
      const r = await fetch(`${base(d)}/handout`, { method: 'POST', body, headers: shownStock });
      assert.equal(r.status, 201, await r.text());
    }
  } finally { await w.close(); }
});

test('kanban #5181: on a round that locks to an Arena lock, the lock the federation holds takes the handout back; another is refused by name', { timeout: 120000 }, async () => {
  const refusing = { why: null };
  // the federation runs the Arena lock (LNv2 1.100) and answers what it holds at an outpoint
  const held = new Map();
  const port = lockPort(); port.moduleVersion = async () => ({ major: 1, minor: 100 });
  port.arenaStatus = async (o) => ({ blockCount: port.height, stored: held.get(`${toHex(o.txid)}:${o.outIdx}`) || null });
  // head-to-head, because its late-handout refusal is the one answer that says why a shown lock was not taken
  const round = { protocolVersion: 40, gameId: RPS_GAME_ID, simCoreHash: RPS_CORE_HASH, configHash: RPS_CONFIG_HASH, blockTicks: 600, startDeadlineTicks: 300 };
  const w = await lockRound({ port, round, minScore: 2, endMs: testNow() + Number(msForTicks(2 * 300 + 600).ms) + 600000,
    serveOpts: { plugins: [RPS], h2hHandoutLeadMs: 40000, refusedFor: () => refusing.why, unenteredGraceMs: 1e12 } });
  try {
    assert.equal(namedClaims(w.c), true, 'the round locks to an Arena lock (regtest, protocol 40)');
    const base = (d) => `http://127.0.0.1:${d.port}`;
    const key = rand(32);
    const dealt = await deal(w, key);
    assert.equal(dealt.ok, true, dealt.why);
    const body = encodeHandout(dealt.handout);
    const outpoint = { txid: rand(32), outIdx: 0n };
    const { seatKeys, threshold } = seatsOf(w);
    const arena = { paymentImage: { kind: 'point', bytes: dealt.handout.commitments[0] }, amountMsat: 98000n, expiration: w.port.height + 200,
      fallbackAfter: w.port.height + 203, roundId: w.rid, claimKeys: seatKeys, threshold, refundPk: refundKeyOf(key) };
    const shown = (f) => ({ [STAKE_LOCK_HEADER]: JSON.stringify({ outpoint: `${toHex(outpoint.txid)}:0`, fields: arenaLockFieldsToJson(f) }) });
    refusing.why = 'test: this signer node refuses the round';
    const post = async (h) => Promise.all(w.nodes.map(async (d) => { const r = await fetch(`${base(d)}/handout`, { method: 'POST', body, headers: h }); return [r.status, await r.text()]; }));
    // not held yet: refused by name
    for (const [s, why] of await post(shown(arena))) { assert.equal(s, 409, why); assert.doesNotMatch(why, /Cannot read/); }
    // claim keys out of seat order: refused by name
    for (const [s, why] of await post(shown({ ...arena, claimKeys: [...seatKeys].reverse() }))) assert.equal(s, 409, why);
    // held by the federation under the swapped order: still refused, by the claim-key check
    const swapped = { ...arena, claimKeys: [...seatKeys].reverse() };
    const holds = (f) => held.set(`${toHex(outpoint.txid)}:0`, { contractId: toHex(arenaLockContractId(f)), expiration: f.expiration, fallbackAfter: f.fallbackAfter });
    holds(swapped);
    refusing.why = null;
    skipTo(Number(w.c.entryCloseMs) - 30000);   // inside the 60 s lead, 30 s before the close
    for (const [s, why] of await post(shown(swapped))) {
      assert.equal(s, 409, why);
      assert.match(why, /the stake lock shown: that lock's claim keys are not this round's settlement seats in seat order/);
    }
    refusing.why = 'test: this signer node refuses the round';
    // the federation holds that very lock: taken back (kanban #2415's re-hand, in the Arena lock's form)
    holds(arena);
    for (const [s, why] of await post(shown(arena))) assert.equal(s, 201, why);
  } finally { await w.close(); }
});
