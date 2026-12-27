// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5391 (found as #1489 r41-settle-1): POST /slash-claim takes the claim's time (`atMs`) from the claimant's own body. A claimant backdates it:
// (a) a claim filed after the 30-day claims window closed is still taken, and (b) under 'as-claimed' (first come, first paid while the escrow
// lasts) a claim filed LAST but dated 1 ms after the epoch is paid FIRST, and the honest claimant who filed first is short-paid.
// Safe behaviour: a claim counts by when it reached the seat (its own clock), never by a time the claimant wrote; a body marked as relayed
// keeps its time only within 60 s of the seat's clock (so honest seats agree on the order).
import test from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { joinedWithLock } from './lock-fixture.js';

const hex = (b) => Buffer.from(b).toString('hex');
const BAD = hex(schnorr.getPublicKey(Uint8Array.from(Buffer.alloc(32, 31))));
const DAY = 24 * 3600 * 1000;

async function harness({ confirmedMs, escrowMsat }) {
  const { slashClaimDigest } = await import('../../arena-protocol/src/served-file.js');
  const PROOF = 'ab'.repeat(32);
  const keyOf = (i) => Uint8Array.from(Buffer.alloc(32, 70 + i));
  const tickets = new Map();
  const idOf = (i) => String(i).padStart(64, '0');
  const ticketOf = (i, amountMsat) => { const t = { id: idOf(i), hoster: BAD, round: 'cd'.repeat(32), player: hex(schnorr.getPublicKey(keyOf(i))), amountMsat, issuedMs: confirmedMs - 7200e3, expiryMs: confirmedMs + 3600e3 /* protocol 42: a ticket signs its issue time */ }; tickets.set(t.id, t); return { id: t.id }; };
  const s = await joinedWithLock({ servedFileGiven: { peers: () => [],
    slashOf: (p) => (p === PROOF ? { id: PROOF, node: BAD, offenceMs: confirmedMs - 3600e3, slashMs: confirmedMs, confirmedMs, escrowMsat } : null),
    ticketStands: (json) => tickets.get(json.id) || null } });
  const base = `http://127.0.0.1:${s.d.port}`;
  const claim = async (i, amountMsat, extra = {}) => {
    const payTo = '5120' + hex(Buffer.alloc(32, i));
    const r = await fetch(`${base}/slash-claim`, { method: 'POST', body: JSON.stringify({ slash: PROOF, ticket: ticketOf(i, amountMsat), sigs: [], payTo,
      sig: hex(schnorr.sign(slashClaimDigest({ slashId: PROOF, payTo }), keyOf(i))), ...extra }) });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };
  return { s, base, claim, idOf, PROOF };
}

test('r41-settle-1a: a claim filed after the 30-day claims window is refused, whatever atMs its body names', async () => {
  const h = await harness({ confirmedMs: Date.now() - 31 * DAY, escrowMsat: 5_000_000n });
  try {
    const honestLate = await h.claim(1, 2_000_000n);
    assert.equal(honestLate.status, 409, 'baseline: a late claim with no atMs is refused (window ended)');
    const backdated = await h.claim(2, 2_000_000n, { atMs: 1 });
    assert.equal(backdated.status, 409, `a claim filed 31 days after the slash confirmed was taken (status ${backdated.status}, ${JSON.stringify(backdated.body)}) because it named atMs: 1`);
    const forgedRelay = await h.claim(3, 2_000_000n, { atMs: 1, relayed: true });
    assert.equal(forgedRelay.status, 409, 'a late claim posing as a relayed one with atMs: 1 is refused too');
  } finally { await h.s.d.close(); }
});

test('r41-settle-1b: in-order pays in the order claims reached the seat - a later claim cannot jump the queue by naming an early atMs', async () => {
  const h = await harness({ confirmedMs: Date.now() - 60000, escrowMsat: 3_000_000n });
  try {
    assert.equal((await h.claim(1, 2_000_000n)).status, 201, 'the honest claim, filed first');
    assert.equal((await h.claim(2, 2_000_000n, { atMs: 1 })).status, 201, 'the attacker\'s claim, filed second, dated atMs 1');
    const list = await (await fetch(`${h.base}/slash-payout?proof=${h.PROOF}`)).json();
    const due = Object.fromEntries(list.due.map((d) => [d.ticket, d.msat]));
    assert.equal(due[h.idOf(1)], '2000000', `the claim filed first is short-paid: due ${JSON.stringify(list.due)} - the one filed second took the escrow first by naming atMs 1`);
  } finally { await h.s.d.close(); }
});

test('5391-c: a relayed claim keeps the relayer\'s time only within 60 s of the seat\'s clock; equal times order by ticket id', async () => {
  const h = await harness({ confirmedMs: Date.now() - 60000, escrowMsat: 3_000_000n });
  try {
    const t0 = Date.now();
    assert.equal((await h.claim(1, 2_000_000n)).status, 201, 'the honest claim, filed first');
    assert.equal((await h.claim(2, 2_000_000n, { atMs: t0 - 3600e3, relayed: true })).status, 201, 'a forged relay dated an hour back');
    const list = await (await fetch(`${h.base}/slash-payout?proof=${h.PROOF}`)).json();
    // protocol 42 (kanban #5247): a body's atMs is never taken - the claim is timed by this seat's clock (or a census seat's signed stamp), so the
    // forged relay stands after t1; rule 'in-order' (ruling #5239): t1 in full now, t2 waits for what the escrow cannot cover
    assert.equal(list.due[0] && list.due[0].ticket, h.idOf(1), JSON.stringify(list.due));
    assert.ok(list.due.reduce((a, d) => a + BigInt(d.msat), 0n) <= 3_000_000n, 'the escrow is paid out once, never more');
  } finally { await h.s.d.close(); }
});

test('5391-d: slashPayoutDue orders equal claim times by ticket id, the same on every holder', async () => {
  const { slashPayoutDue } = await import('../../arena-protocol/src/served-file.js');
  const slash = { id: 'ab'.repeat(32), node: BAD, offenceMs: 1000, slashMs: 2000, confirmedMs: 2000, escrowMsat: 3_000_000n };
  const mk = (id) => ({ ticket: { id, hoster: BAD, player: id.repeat(32), amountMsat: 2_000_000n, issuedMs: 900, expiryMs: 1500 }, payTo: '5120' + '11'.repeat(32), sig: '00'.repeat(64), atMs: 5000 });
  const run = (claims, rule) => slashPayoutDue({ rule, slash, claims, escrowMsat: 3_000_000n, nowMs: 6000, verify: () => true }).due.map((d) => [d.ticket, String(d.msat)]);
  // the one rule ('in-order', ruling #5239; kanban #5080): the same order on every holder; a claim the escrow cannot cover in full waits
  const c = run([mk('bb'), mk('aa')]), d = run([mk('aa'), mk('bb')]);
  assert.deepEqual(c, d, 'two holders with the claims in another row order build the same list'); assert.deepEqual(c, [['aa', '2000000']]);
});
