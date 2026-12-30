// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #7453 (way around #3750 / #2547): A STRANGER KEEPS A LIVE PLAYER'S STAKE LOCK AS "REFUSED" BEFORE HIS ENTRY ARRIVES.
// #3750 guards POST /refused-lock of an older closed round only with an ENTRY of the live round this seat already holds (with its lock claim).
// A player locks first and posts the entry afterwards, and the lock's fields (A0, refund key, claim key, amount, expiration, outpoint) are public in
// the federation from the moment it is made. In that gap a stranger with no sats deals, per seat, a handout of a closed round of the same seats with
// the player's A0 and key, cut to open at that seat, and hands the lock to that round's return door. The seats then refused it at /lock (until kanban #7819).
// SAFE: a lock made for a live round stakes the player's entry there, whatever a stranger handed to an older round's return door before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keptId } from './refused-lock-fixture.js';
import { lockRound, openLockRound, lockAndPlay } from './lock-round-fixture.js';
import { b32, rand, secretScalar } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { feldmanGroup } from '../src/curve.js';
import { encodeHandout } from '../../arena-protocol/src/handout.js';
import { FIELD, scalarFrom32 } from '../../arena-protocol/src/shares.js';
import { sealShare } from '../../arena-protocol/src/seal.js';
import { lockFieldsToJson } from '../../arena-protocol/src/stake-lock.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const player = (n) => ({ name: `g5-${n}`, key: b32(n), worldSecret: new Uint8Array(32), ticks: 0, words: () => [0, 0, 0, 0, 0] });
const base = (d) => `http://127.0.0.1:${d.port}`;
const modInv = (a, m) => { let [r0, r1, s0, s1] = [((a % m) + m) % m, m, 1n, 0n]; while (r1) { const q = r0 / r1; [r0, r1] = [r1, r0 - q * r1]; [s0, s1] = [s1, s0 - q * s1]; } return ((s0 % m) + m) % m; };

// a handout of round `w` (2 seats, threshold 2) for a public A0 and refund key, opening at the seat with key `seatPk` only; P is not known
async function forged(w, { a0, playerPubkey }, seatPk) {
  assert.equal(w.needed, 2, 'test setup: a 2-of-2 round');
  const x = BigInt(w.c.nodes.findIndex((n) => toHex(n) === toHex(seatPk)) + 1);
  const s = scalarFrom32(rand(32)) % FIELD, e = secretScalar();
  const D = feldmanGroup.combinePoints([{ point: feldmanGroup.pointFromScalar(s), coefficient: 1n }, { point: a0, coefficient: FIELD - 1n }]);
  const C1 = feldmanGroup.combinePoints([{ point: D, coefficient: modInv(x, FIELD) }]);
  const shares = [];
  for (const [i, pk] of w.c.nodes.entries()) shares.push({ signerNode: i + 1, signerNodePubkey: pk,
    sealed: await sealShare({ value: s, signerNode: i + 1, signerNodePubkey: pk, ephemeralSecret: e, curve: feldmanGroup }) });
  return { roundId: w.rid, playerPubkey, ephemeralPubkey: feldmanGroup.pointX(e), needed: 2, commitments: [a0, C1], shares };
}

for (const dealtFirst of [false, true]) test(`a stranger\'s hand-over of a live player\'s lock to an older closed round does not keep that lock from staking the player\'s entry (${dealtFirst ? 'his handout came before the lock, as the page posts it' : 'the lock came before anything else of his'})`, { timeout: 170000 }, async () => {
  const old = await lockRound({});
  try {
    skipTo(Number(old.c.entryCloseMs) + 125000);   // past its close and the unentered grace (120 s)
    const live = await openLockRound(old, { endMs: testNow() + 3600000 });
    skipTo(Math.max(testNow(), Number(live.c.committeeTimeMs) + 20));
    assert.ok(testNow() < Number(live.c.entryCloseMs), 'test setup: the live round is open');
    assert.equal(toHex(live.claimPk), toHex(old.claimPk), 'test setup: one committee, one claim key');

    const stranger = [];
    // the victim's client, whose stake lock the stranger sees in the federation the moment it is made (before the victim's handout or entry is posted)
    const watched = Object.create(live.port);
    watched.put = async (outpoint, fields) => {
      await live.port.put(outpoint, fields);
      if (fields.paymentImage.kind !== 'point') return;
      const pub = { a0: fields.paymentImage.bytes, playerPubkey: fields.refundPk.slice(1) };
      if (dealtFirst) for (const d of old.nodes) assert.equal((await fetch(`${base(d)}/handout`, { method: 'POST', body: encodeHandout(await forged(live, pub, d.round.pubkey)) })).status, 201, 'test setup: a handout of the live round for that key and point');
      if (dealtFirst) skipTo(testNow() + 50);
      for (const d of old.nodes) {
        const h = await fetch(`${base(d)}/handout`, { method: 'POST', body: encodeHandout(await forged(old, pub, d.round.pubkey)) });
        const hSaid = h.status === 201 ? '' : (await h.text()).slice(0, 200); if (h.status === 201) await h.arrayBuffer();
        const r = await fetch(`${base(d)}/refused-lock?round=${toHex(old.rid)}`, { method: 'POST',
          body: JSON.stringify({ outpoint: `${toHex(outpoint.txid)}:${outpoint.outIdx}`, fields: lockFieldsToJson(fields) }) });
        const said = await r.text(), ask = await fetch(`${base(d)}/forfeit?round=${toHex(old.rid)}&entry=${keptId([r.status, said])}`); await ask.arrayBuffer();
        stranger.push({ handout: h.status, hSaid, refusedLock: r.status, said: said.slice(0, 200), ask: ask.status });
      }
    };
    const enter = async (w, n) => { let why = null; try { await lockAndPlay(w, player(n), { noMarks: true }); } catch (e) { why = String(e.message).slice(0, 300); }
      return { why, staked: live.nodes.map((d) => d.round.entriesOf(live.rid).some((x) => toHex(x.entry.playerPubkey) === toHex(b32(n)) && !!d.round.stakeLock(x.entryId))) }; };

    const control = await enter(live, 0x31);
    const victim = await enter({ ...live, port: watched }, 0x32);
    console.log('  FACTS g5s2x0-outsider-entry-1:', JSON.stringify({ control, stranger, victim }));
    assert.deepEqual(control, { why: null, staked: [true, true] }, 'control: a player nobody attacks is staked at both seats');
    assert.deepEqual(stranger.map((s) => s.handout), [201, 201], 'test setup: the forged handouts are taken');
    assert.deepEqual(stranger.map((s) => s.refusedLock), [201, 201], 'test setup: the stranger had it kept as the older round\'s');
    assert.deepEqual(stranger.map((s) => s.ask), [403, 403], 'a stranger began the return of a live player\'s lock at the older round');
    assert.deepEqual(victim.staked, [true, true], `the live player's stake lock stakes nothing: a stranger had it kept as a closed round's refused lock first. The player was told: ${victim.why}`);
  } finally { await old.close(); }
});
