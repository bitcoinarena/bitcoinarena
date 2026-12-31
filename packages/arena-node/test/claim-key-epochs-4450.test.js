// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A TABLE KEY WHOSE HOLDER IS GONE FOR GOOD IS MADE AGAIN UNDER THE NEXT KEY EPOCH (kanban #4450, spec ruling #4450 comment 13470).
//
// Live (#4449, 2026-12-05 from 15:38Z): the paid RPS table's claim key formed with Q of exactly 5 at threshold 5 (two of the seven seated
// members not in Q), and one of the five (an outside node) answered 500 for good: every paid entry failed "claim key confirmed by only 4
// of 5", and without that share the key could sign nothing. Here, seven members in one process (the #4056 harness): epoch 0 forms among
// five, one of them dies, the four left attest it - short of 5; after 30 minutes a member opens key epoch 1, the live members join and
// form it among five, five attest it, its shares sign, a lock made to epoch 0 is still matched to epoch 0's share; the dead holder comes
// back and still holds only epoch 0 (one attestation, never a threshold); with four live members no epoch 1 forms.
// kanban #6202 (ruling 22024): "key epoch 1" above is today the epoch of the running slot - its number and its start come from the clock alone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { Dkg, keyEpochId } from '../src/dkg.js';
import { keyEpochTrigger, keyEpochToJoin, parseOpenEpoch, keyEpochSlotAt, keyEpochSlotStart, KEY_EPOCH_SHORT_MS } from '../src/key-epochs.js';
import { roundKeyHeld, roundLockKeyOf } from '../src/settlement.js';
import { feldmanGroup, tweakPoint } from '../src/curve.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { epochId } from '../../arena-protocol/src/dkg.js';
import { claimKeyAttestationId, claimKeyIsAttested } from '../../arena-protocol/src/claim-key.js';
import { signShare340, aggregate340 } from '../../arena-protocol/src/frost-bip340.js';
import { nonceGenerate } from '../../arena-protocol/src/frost.js';

const curve = { ...feldmanGroup, tweakPoint };
const rand = (n) => new Uint8Array(randomBytes(n));
const DEADLINE = 30000, WINDOW = 20000, LATE = 10000;
const K5 = { needed: 5 };
const RID = new Uint8Array(32).fill(0x45);

function committee({ size = 7, lags = [] } = {}) {
  // kanban #6202 (ruling 22024): an epoch's number and start come from the clock alone, in slots from a fixed moment: the clock is inside one
  const clock = { now: keyEpochSlotStart(100) + 2 * 60000 };   // 30 minutes on is then in the first half of the next slot
  const dkgs = [];
  const dead = new Set();
  const fetcherOf = () => async (url, o = {}) => {
    const u = new URL(url); const i = Number(u.hostname.slice(1)); const method = o.method || 'GET';
    if (dead.has(i)) return new Response('no answer', { status: 503 });
    const d = dkgs[i];
    const epoch = fromHex(u.searchParams.get('epoch'));
    if (u.pathname === '/dkg' && method === 'POST') {
      const r = await d.accept(new Uint8Array(o.body), (o.headers || {})['x-arena-deal-sig'] || null);
      return r.ok ? new Response('ok') : new Response(r.why, { status: r.asksDealer ? 202 : 409 });
    }
    if (u.pathname === '/dkg') {
      const held = d.round.epoch(epoch);
      return held && held.mine ? new Response(held.mine, { headers: { 'x-arena-deal-sig': d.dealSigHex(epoch, toHex(d.round.pubkey)) } }) : new Response('none', { status: 404 });
    }
    if (u.pathname === '/dkg-attempts' && method === 'POST') {
      const a = await d.answerProposal(epoch, String(o.body));
      return a.ok ? new Response(a.text) : new Response(a.why, { status: 409 });
    }
    if (u.pathname === '/dkg-attempts') {
      const a = d.attemptsBytes(epoch);
      return a.ok ? new Response(a.text) : new Response(a.why, { status: 409 });
    }
    if (u.pathname === '/dkg-agreement') {
      const a = d.agreementBytes(epoch);
      return a.ok ? new Response(a.bytes) : new Response(a.why, { status: 409 });
    }
    return new Response('no such door', { status: 404 });
  };
  for (let i = 0; i < size; i++)
    dkgs.push(new Dkg(new Round(openStore(':memory:')), { curve, random: rand, fetcher: fetcherOf(i), qualified: true,
      deadlineMs: DEADLINE, windowMs: WINDOW, lateMs: LATE, now: () => clock.now + (lags[i] || 0) }));
  const nodes = dkgs.map((d) => d.round.pubkey);
  const peersOf = (i) => dkgs.map((_, j) => `http://n${j}`).filter((_, j) => j !== i);
  const runAll = async () => { for (let i = 0; i < size; i++) if (!dead.has(i)) await dkgs[i].run(nodes, peersOf(i), K5); };
  const settle = async (steps, stepMs) => { for (let s = 0; s < steps; s++) { await runAll(); await runAll(); clock.now += stepMs; } };
  // until every one of `who` holds a share of the key epoch `keyEpoch` - a dead member's turn as proposer costs a window (20 s)
  const settleUntil = async (who, keyEpoch, most = 12) => {
    for (let s = 0; s < most && !who.every((i) => dkgs[i].signerNodeFor(nodes, { keyEpoch }).ok); s++) { await runAll(); await runAll(); clock.now += WINDOW / 2; }
  };
  return { dkgs, nodes, clock, dead, runAll, settle, settleUntil, size };
}

/** What a seat's GET /claim-key attests: its served key (signerNodeFor), signed by it - { signerNodePubkey, signature, claimPk, keyEpoch }. */
function attestationOf(d, nodes) {
  const held = d.signerNodeFor(nodes);
  if (!held.ok) return null;
  const a = { roundId: RID, claimPk: held.pool.groupPublicKey, signerNodePubkey: d.round.pubkey };
  return { signerNodePubkey: d.round.pubkey, signature: schnorr.sign(claimKeyAttestationId(a), d.round.identity.secret),
    claimPk: held.pool.groupPublicKey, keyEpoch: d.servedKeyEpochOf(nodes) };
}
const attestedBy = (c, live, claimPk) => claimKeyIsAttested({ roundId: RID, claimPk, signerNodes: c.nodes, settlementSlots: 7,
  verify: (s, m, k) => schnorr.verify(s, m, k),
  signatures: live.map((i) => attestationOf(c.dkgs[i], c.nodes)).filter((a) => a && toHex(a.claimPk) === toHex(claimPk)) });

function signs(helds) {
  const groupPublicKey = helds[0].pool.groupPublicKey;
  const message = rand(32);
  const nonces = helds.map((h) => ({ hiding: nonceGenerate(rand(32), h.signerNode.share), binding: nonceGenerate(rand(32), h.signerNode.share) }));
  const commitments = helds.map((h, i) => ({ id: h.signerNode.id, hiding: curve.pointFromScalar(nonces[i].hiding), binding: curve.pointFromScalar(nonces[i].binding) }));
  const shares = helds.map((h, i) => signShare340({ id: h.signerNode.id, share: h.signerNode.share, groupPublicKey, nonces: nonces[i], message, commitments, curve }));
  const sig = aggregate340({ commitments, message, groupPublicKey, shares, curve });
  return schnorr.verify(sig.signature, message, groupPublicKey.subarray(1));
}

/** Epoch 0 among members 0-4 (5 and 6 never deal): a key of Q 5 at threshold 5 - the live table key of #4449. */
async function liveTableKey() {
  const c = committee();
  c.dead.add(5); c.dead.add(6);
  await c.settle(2, 1000);
  c.clock.now += DEADLINE;
  await c.settleUntil([0, 1, 2, 3, 4], 0);
  const helds = [0, 1, 2, 3, 4].map((i) => c.dkgs[i].signerNodeFor(c.nodes));
  for (const h of helds) assert.equal(h.ok, true, h.why);
  const key0 = helds[0].pool.groupPublicKey;
  for (const h of helds) assert.equal(toHex(h.pool.groupPublicKey), toHex(key0), 'one epoch-0 key');
  assert.equal(c.dkgs[0].qualifiedFor(c.nodes).leftOut.length, 2, 'Q is 5 of the 7 seated');
  return { c, key0 };
}

/** Open the running slot's epoch at `opener` (its number and start) and let `joiners` hear of it, as keyEpochWatch does from the opener's header. */
function openAndJoin(c, opener, joiners) {
  const { keyEpoch, clockMs } = keyEpochSlotAt(c.clock.now);
  const o = c.dkgs[opener].openKeyEpoch(c.nodes, keyEpoch, clockMs);
  assert.equal(o.ok, true, o.why);
  const header = `${keyEpoch}:${o.seatingCloseMs}`;
  for (const j of joiners) {
    const join = keyEpochToJoin([parseOpenEpoch(header)], { openNow: c.dkgs[j].keyEpochOf(c.nodes), nowMs: c.clock.now });
    assert.deepEqual(join, { keyEpoch, clockMs }, `member ${j} joins the slot's key epoch`);
    assert.equal(c.dkgs[j].openKeyEpoch(c.nodes, join.keyEpoch, join.clockMs).ok, true);
  }
  return o;
}

test('key epoch 0 is the committee\'s plain epoch id (every key made so far, byte for byte); a slot\'s epoch is another id, refused by a seat that never opened it', async () => {
  const c = committee();
  assert.equal(toHex(c.dkgs[0].epochFor(c.nodes).epochId), toHex(epochId(c.nodes)), 'epoch 0 unchanged');
  assert.equal(c.dkgs[0].epochFor(c.nodes).keyEpoch, 0);
  const { keyEpoch: m, clockMs } = keyEpochSlotAt(c.clock.now);
  const id1 = keyEpochId(epochId(c.nodes), m);
  assert.notEqual(toHex(id1), toHex(epochId(c.nodes)));
  assert.equal(c.dkgs[0].openKeyEpoch(c.nodes, m, clockMs).ok, true);
  assert.equal(toHex(c.dkgs[0].epochFor(c.nodes).epochId), toHex(id1), 'its runs now make the slot\'s key epoch');
  const dealt = await c.dkgs[0].deal(c.nodes, K5);
  assert.equal(dealt.ok, true, dealt.why);
  // a seat on older code (or one that has not heard of this epoch) knows no such epoch and keeps nothing of it
  const r = await c.dkgs[1].accept(new Uint8Array((await import('../../arena-protocol/src/dkg.js')).encodeContribution(dealt.contribution)));
  assert.equal(r.ok, false);
  assert.equal(c.dkgs[1].round.epoch(id1), null);
  console.log(`  FACTS: epoch 0 id = epochId(nodes) ${toHex(epochId(c.nodes)).slice(0, 16)}, epoch ${m} id ${toHex(id1).slice(0, 16)}; unheard seat: ${r.why}`);
});

test('the 30-minute trigger: short of threshold from t0, nothing at t0 + 29 min, at t0 + 30 min the running slot\'s epoch with the slot\'s start; an epoch still forming is not passed over in its slot, the next slot takes the next number', () => {
  const G = keyEpochSlotStart, MIN = 60000;
  const t0 = G(100) + 2 * MIN + 12345;
  let st = keyEpochTrigger({ servedEpoch: 0, openEpoch: 0, attested: false, nowMs: t0 });
  assert.deepEqual(st, { short: { keyEpoch: 0, since: t0 }, open: null });
  st = keyEpochTrigger({ short: st.short, servedEpoch: 0, openEpoch: 0, attested: false, nowMs: t0 + 29 * MIN });
  assert.equal(keyEpochSlotAt(t0 + 29 * MIN).keyEpoch, 101, 'control: a slot is running that could be opened');
  assert.equal(st.open, null);
  const back = keyEpochTrigger({ short: st.short, servedEpoch: 0, openEpoch: 0, attested: true, nowMs: t0 + 29 * MIN + 1 });
  assert.deepEqual(back, { short: null, open: null }, 'attested again: the clock starts over');
  st = keyEpochTrigger({ short: st.short, servedEpoch: 0, openEpoch: 0, attested: false, nowMs: t0 + KEY_EPOCH_SHORT_MS });
  assert.deepEqual(st.open, { keyEpoch: 101, clockMs: G(101) });
  const forming = keyEpochTrigger({ short: st.short, servedEpoch: 0, openEpoch: 101, attested: false, nowMs: G(101) + 14 * MIN });
  assert.equal(forming.open, null, 'the slot\'s epoch is open: nothing else is opened in its slot');
  // ruling 22024: a failed slot is followed by the next one; a short key is not counted afresh
  const next = keyEpochTrigger({ short: forming.short, servedEpoch: 0, openEpoch: 101, attested: false, nowMs: G(102) + 200 });
  assert.deepEqual(next.open, { keyEpoch: 102, clockMs: G(102) });
  // short for 30 minutes only late in a slot (past its half): the next slot's
  const late = { keyEpoch: 0, since: G(100) + 17 * MIN };
  assert.equal(keyEpochTrigger({ short: late, nowMs: late.since + KEY_EPOCH_SHORT_MS }).open, null);
  assert.deepEqual(keyEpochTrigger({ short: late, nowMs: G(102) }).open, { keyEpoch: 102, clockMs: G(102) });
  assert.equal(parseOpenEpoch('1:1800000000000').keyEpoch, 1);
  for (const bad of ['0:5', 'x', '', null, '70000:1', '1:-5']) assert.equal(parseOpenEpoch(bad), null, String(bad));
});

test('#4449 live case: a 5-of-5 table key loses a holder for good - after the trigger the five live members form the slot\'s key epoch, five attest it, it signs; the old key stays matched to old locks; the holder returns and cannot attest the old key to threshold', async () => {
  const { c, key0 } = await liveTableKey();
  // the holder outside the five live members is gone (b7de99f8: 500 for good); a seated member outside Q answers again (5 live members)
  c.dead.add(4); c.dead.delete(5);
  const live = [0, 1, 2, 3, 5];
  const before = attestedBy(c, live, key0);
  assert.equal(before.ok, false);
  assert.equal(before.attested, 4, 'the four live holders attest epoch 0 - 4 of 5 (#4449)');
  // THE TRIGGER: 30 minutes short at member 0
  const t0 = c.clock.now;
  let st = keyEpochTrigger({ servedEpoch: 0, openEpoch: 0, attested: before.ok, nowMs: t0 });
  c.clock.now = t0 + KEY_EPOCH_SHORT_MS;
  st = keyEpochTrigger({ short: st.short, servedEpoch: c.dkgs[0].servedKeyEpochOf(c.nodes), openEpoch: c.dkgs[0].keyEpochOf(c.nodes), attested: attestedBy(c, live, key0).ok, nowMs: c.clock.now });
  const e = keyEpochSlotAt(c.clock.now).keyEpoch;
  assert.deepEqual(st.open, { keyEpoch: e, clockMs: keyEpochSlotStart(e) });
  const o = openAndJoin(c, 0, [1, 2, 3, 5]);
  // until it forms every live seat still serves epoch 0
  for (const i of [0, 1, 2, 3]) assert.equal(c.dkgs[i].servedKeyEpochOf(c.nodes), 0, 'the epoch-0 holders still serve epoch 0');
  assert.equal(c.dkgs[5].signerNodeFor(c.nodes).ok, false, 'member 5 holds no key yet');
  await c.settle(2, 1000);
  c.clock.now = Math.max(c.clock.now, o.seatingCloseMs + DEADLINE);
  await c.settleUntil(live, e);
  const helds = live.map((i) => c.dkgs[i].signerNodeFor(c.nodes));
  for (const [n, h] of helds.entries()) assert.equal(h.ok, true, `member ${live[n]}: ${h.why}`);
  const key1 = helds[0].pool.groupPublicKey;
  for (const h of helds) assert.equal(toHex(h.pool.groupPublicKey), toHex(key1), `one epoch-${e} key`);
  assert.notEqual(toHex(key1), toHex(key0));
  for (const i of live) assert.equal(c.dkgs[i].servedKeyEpochOf(c.nodes), e, `member ${i} serves epoch ${e}`);
  const after = attestedBy(c, live, key1);
  assert.equal(after.ok, true, after.why);
  assert.equal(after.attested, 5, 'five attest epoch 1');
  assert.equal(signs(helds), true, 'the five epoch-1 shares make a signature under the epoch-1 key (the settlement signs)');
  assert.equal(signs(helds.slice(0, 4)), false, 'four do not');
  // a lock made to epoch 0 is matched to epoch 0's share - it settles by it if its holders sign, else goes back by expiry
  for (const i of [0, 1, 2, 3]) {
    const old = c.dkgs[i].signerNodeFor(c.nodes, { claimPk: key0 });
    assert.equal(old.ok, true);
    assert.equal(toHex(old.pool.groupPublicKey), toHex(key0));
  }
  assert.equal(c.dkgs[5].signerNodeFor(c.nodes, { claimPk: key0 }).ok, false, 'member 5 holds no share of epoch 0');
  // settlement.js roundKeyHeld: the round's lock names key0 -> epoch 0's share; no lock -> the served (epoch 1) key
  const fakeRound = (pk) => ({ entriesOf: () => [{ entryId: new Uint8Array(32) }], stakeLock: () => (pk ? { fields: { paymentImage: { kind: 'hash', bytes: '00'.repeat(32) },
    amountMsat: '1000', claimPk: toHex(pk), refundPk: '02'.padEnd(66, '1'), expiration: 100 } } : null), feeLock: () => null });
  assert.equal(toHex(roundKeyHeld(c.dkgs[0], fakeRound(key0), RID, c.nodes).pool.groupPublicKey), toHex(key0));
  assert.equal(toHex(roundKeyHeld(c.dkgs[0], fakeRound(key1), RID, c.nodes).pool.groupPublicKey), toHex(key1));
  assert.equal(toHex(roundKeyHeld(c.dkgs[0], fakeRound(null), RID, c.nodes).pool.groupPublicKey), toHex(key1));
  assert.equal(roundKeyHeld(c.dkgs[5], fakeRound(key0), RID, c.nodes).ok, false, 'no share of the key the lock names: refused, the lock goes back by expiry');
  // kanban #4461 (ruling #4472 1): a round with locks to both keys is the lowest epoch's - key0 - in any row order, at every seat
  const twoLocks = (first, second) => { const at = [first, second]; return { entriesOf: () => [{ entryId: new Uint8Array(32) }, { entryId: new Uint8Array(32).fill(1) }],
    stakeLock: (eid) => ({ fields: { paymentImage: { kind: 'hash', bytes: '00'.repeat(32) }, amountMsat: '1000', claimPk: toHex(at[eid[0]]), refundPk: '02'.padEnd(66, '1'), expiration: 100 } }), feeLock: () => null }; };
  assert.equal(c.dkgs[0].claimKeyEpoch(c.nodes, key0), 0);
  assert.equal(c.dkgs[0].claimKeyEpoch(c.nodes, key1), e);
  for (const i of [0, 3]) for (const r of [twoLocks(key1, key0), twoLocks(key0, key1)])   // member 5, which never held epoch 0: the last test
    assert.equal(toHex(roundLockKeyOf(r, RID, c.dkgs[i], c.nodes)), toHex(key0), `member ${i}: the round's key is epoch 0's`);
  // THE GONE HOLDER RETURNS: it holds epoch 0 only; with epoch 1 formed nobody else attests epoch 0, so it never stands again
  c.dead.delete(4);
  assert.equal(c.dkgs[4].servedKeyEpochOf(c.nodes), 0);
  const all = [0, 1, 2, 3, 4, 5];
  assert.equal(attestedBy(c, all, key0).attested, 1, 'epoch 0 attested by the returned holder alone');
  assert.equal(attestedBy(c, all, key0).ok, false);
  assert.equal(attestedBy(c, all, key1).ok, true, 'epoch 1 stands');
  // and old locks can still settle by epoch 0 now its five holders are back
  assert.equal(signs([0, 1, 2, 3, 4].map((i) => c.dkgs[i].signerNodeFor(c.nodes, { claimPk: key0 }))), true, 'epoch 0 signs with its holder back');
  console.log(`  FACTS: epoch 0 ${toHex(key0).slice(0, 16)} 4 of 5 -> epoch ${e} ${toHex(key1).slice(0, 16)} formed among ${live.join(',')}, attested 5 of 5 needed; returned holder: epoch 0 attested by 1`);
});

test('fewer than threshold live members: the slot\'s epoch is opened and never forms - no key has threshold attestations (paid rounds take no stake), nothing else is opened in that slot', async () => {
  const { c, key0 } = await liveTableKey();
  c.dead.add(4);                   // live: 0-3 only (5 and 6 still silent)
  const live = [0, 1, 2, 3];
  const o = openAndJoin(c, 0, [1, 2, 3]);
  await c.settle(2, 1000);
  c.clock.now = Math.max(c.clock.now, o.seatingCloseMs + DEADLINE);
  await c.settle(6, WINDOW);
  for (const i of live) {
    assert.equal(c.dkgs[i].servedKeyEpochOf(c.nodes), 0, 'still epoch 0');
    assert.equal(c.dkgs[i].signerNodeFor(c.nodes, { keyEpoch: o.keyEpoch }).ok, false, 'no share of the slot\'s epoch');
  }
  assert.equal(attestedBy(c, live, key0).ok, false, 'epoch 0: 4 of 5');
  assert.equal(keyEpochSlotAt(c.clock.now).keyEpoch, o.keyEpoch, 'control: still in that slot');
  assert.equal(c.dkgs[0].keyEpochOf(c.nodes), o.keyEpoch);
  const st = keyEpochTrigger({ short: { keyEpoch: 0, since: 0 }, servedEpoch: 0, openEpoch: c.dkgs[0].keyEpochOf(c.nodes), attested: false, nowMs: c.clock.now });
  assert.equal(st.open, null);
});

// ruling 22024: number and start of a key epoch come from the clock alone; only the running slot's are read (before, two members' starts were
// settled between them by the earlier one)
test('the slot\'s edge: a seat whose clock is a few seconds behind does not read the epoch of the slot it has not reached, and joins it when its own clock is there', () => {
  const lag = -5000;
  const c = committee({ lags: [0, lag] });
  const m = 101;
  c.clock.now = keyEpochSlotStart(m) + 2000;
  const o = c.dkgs[0].openKeyEpoch(c.nodes, m, keyEpochSlotStart(m));
  assert.equal(o.ok, true, o.why);
  assert.equal(c.dkgs[0].keyEpochOf(c.nodes), m);
  const said = parseOpenEpoch(`${m}:${o.seatingCloseMs}`);
  assert.equal(keyEpochSlotAt(c.clock.now + lag).keyEpoch, m - 1, 'control: the other seat is still in the slot before');
  assert.equal(keyEpochToJoin([said], { openNow: c.dkgs[1].keyEpochOf(c.nodes), nowMs: c.clock.now + lag }), null);
  assert.equal(c.dkgs[1].keyEpochOf(c.nodes), 0);
  c.clock.now += 60000;   // its next watch
  const join = keyEpochToJoin([said], { openNow: c.dkgs[1].keyEpochOf(c.nodes), nowMs: c.clock.now + lag });
  assert.deepEqual(join, { keyEpoch: m, clockMs: keyEpochSlotStart(m) });
  const b = c.dkgs[1].openKeyEpoch(c.nodes, join.keyEpoch, join.clockMs);
  assert.equal(toHex(b.epochId), toHex(o.epochId), 'one epoch at both');
  assert.equal(b.seatingCloseMs, o.seatingCloseMs, 'one start at both');
});

// kanban #4461 (ruling #4472 1): a round with locks to both keys is the lowest epoch's at every seat, also at one that never held the first
// key - member 5 was silent while epoch 0 formed and holds the later key only
test('a round with locks to the first key and a later one has the first key at a seat that never held it: that seat settles nothing by the later one', async () => {
  const { c, key0 } = await liveTableKey();
  c.dead.add(4); c.dead.delete(5);
  const live = [0, 1, 2, 3, 5];
  c.clock.now += KEY_EPOCH_SHORT_MS;
  const o = openAndJoin(c, 0, [1, 2, 3, 5]);
  await c.settle(2, 1000);
  c.clock.now = Math.max(c.clock.now, o.seatingCloseMs + DEADLINE);
  await c.settleUntil(live, o.keyEpoch);
  const key1 = c.dkgs[5].signerNodeFor(c.nodes).pool.groupPublicKey;
  assert.notEqual(toHex(key1), toHex(key0), 'control: member 5 holds the later key');
  const twoLocks = (first, second) => { const at = [first, second]; return { entriesOf: () => [{ entryId: new Uint8Array(32) }, { entryId: new Uint8Array(32).fill(1) }],
    stakeLock: (eid) => ({ fields: { paymentImage: { kind: 'hash', bytes: '00'.repeat(32) }, amountMsat: '1000', claimPk: toHex(at[eid[0]]), refundPk: '02'.padEnd(66, '1'), expiration: 100 } }), feeLock: () => null }; };
  for (const r of [twoLocks(key1, key0), twoLocks(key0, key1)])
    assert.equal(toHex(roundLockKeyOf(r, RID, c.dkgs[5], c.nodes)), toHex(key0), 'member 5: the round\'s key is epoch 0\'s');
  assert.equal(roundKeyHeld(c.dkgs[5], twoLocks(key1, key0), RID, c.nodes).ok, false, 'member 5 holds no share of the round\'s key: it settles nothing');
});
