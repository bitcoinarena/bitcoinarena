// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4486: audit #1489 sm1-round-1 (rc2 3d60291f0, kanban #3896): ONE KEY PER ROUND (#4461) disagrees between seats.
// roundLockKeyOf picks the round's key as the LOWEST key epoch among its locks, and a key this seat knows no epoch of counts as -1 (lowest,
// "an older epoch it took no part in"). But the member that is gone while key epoch 1 forms (#4449: the 5-of-5 epoch-0 holder) knows key
// epoch 0 and NOT epoch 1: for a round with locks to K0 and K1 it picks K1, every other member picks K0. It is a holder K0 needs (Q 5 of
// threshold 5), and it refuses to sign K0 ("no share of the round's claim key") - the round the ruling settles by K0 is never signed.
// The committee harness is the one of claim-key-epochs-4450.test.js (copied, not changed).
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

function committee({ size = 7 } = {}) {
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
      deadlineMs: DEADLINE, windowMs: WINDOW, lateMs: LATE, now: () => clock.now }));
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

test('sm1-round-1: the returned epoch-0 holder picks the same round key as every other member (and signs the K0 round its share is needed for)', async () => {
  const { c, key0 } = await liveTableKey();
  c.dead.add(4); c.dead.delete(5);
  const live = [0, 1, 2, 3, 5];
  c.clock.now += KEY_EPOCH_SHORT_MS;
  const o = openAndJoin(c, 0, [1, 2, 3, 5]);
  await c.settle(2, 1000);
  c.clock.now = Math.max(c.clock.now, o.seatingCloseMs + DEADLINE);
  await c.settleUntil(live, 1);
  const key1 = c.dkgs[0].signerNodeFor(c.nodes).pool.groupPublicKey;
  assert.notEqual(toHex(key1), toHex(key0));
  // the round: W locked to K0 before the key was made again, L locked to K1 after (ruling #4472: the round's key is K0)
  const twoLocks = (first, second) => { const at = [first, second]; return { entriesOf: () => [{ entryId: new Uint8Array(32) }, { entryId: new Uint8Array(32).fill(1) }],
    stakeLock: (eid) => ({ fields: { paymentImage: { kind: 'hash', bytes: '00'.repeat(32) }, amountMsat: '1000', claimPk: toHex(at[eid[0]]), refundPk: '02'.padEnd(66, '1'), expiration: 100 } }), feeLock: () => null }; };
  // THE GONE HOLDER RETURNS (as the 4450 test) - it hears of epoch 1 as keyEpochWatch would and runs with the others
  c.dead.delete(4);
  const r = twoLocks(key0, key1);
  const at = (i) => toHex(roundLockKeyOf(r, RID, c.dkgs[i], c.nodes)).slice(0, 16);
  const before = at(4);
  console.log(`  returned holder 4: claimKeyEpoch(K0)=${c.dkgs[4].claimKeyEpoch(c.nodes, key0)} claimKeyEpoch(K1)=${c.dkgs[4].claimKeyEpoch(c.nodes, key1)}; round key at 0: ${at(0)}, at 4: ${before} (K0 ${toHex(key0).slice(0, 16)}, K1 ${toHex(key1).slice(0, 16)})`);
  const join = keyEpochToJoin(live.map((i) => ({ key: `n${i}`, ...parseOpenEpoch(`${o.keyEpoch}:${o.seatingCloseMs}`) })), { openNow: c.dkgs[4].keyEpochOf(c.nodes), nowMs: c.clock.now });
  if (join) c.dkgs[4].openKeyEpoch(c.nodes, join.keyEpoch, join.clockMs);
  await c.settle(4, WINDOW);
  console.log(`  after it joined epoch 1 and ran 4 windows: claimKeyEpoch(K1) at 4 = ${c.dkgs[4].claimKeyEpoch(c.nodes, key1)}; round key at 4: ${at(4)}; roundKeyHeld at 4: ${(() => { const h = roundKeyHeld(c.dkgs[4], r, RID, c.nodes); return h.ok ? 'ok' : h.why; })()}`);
  assert.equal(before, toHex(key0).slice(0, 16), 'the returned holder (in K0\'s Q) takes K1 as the round\'s key while every other member takes K0');
  assert.equal(at(4), toHex(key0).slice(0, 16), 'still after it ran with the others');
  const held = roundKeyHeld(c.dkgs[4], r, RID, c.nodes);
  assert.equal(held.ok, true, `the K0 share the round needs (5 of 5) is not used: ${held.why}`);
  assert.equal(signs([0, 1, 2, 3, 4].map((i) => roundKeyHeld(c.dkgs[i], r, RID, c.nodes))), true, 'the K0 round signs with its five holders');
});
