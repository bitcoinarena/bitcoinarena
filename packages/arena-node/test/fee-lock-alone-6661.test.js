// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// a22 g2s2x0-pat-entry 1: A STRANGER'S FEE LOCK ALONE UNSTAKES AN HONEST, CLAIMED PLAYER BEFORE THE FIRST RECEIPT (way around #3223 / #3808 / #3320).
// POST /fee-lock of a LOWER entry under the player's PUBLIC key lets the honest entry's stake lock, fee lock and stake seen go at every seat
// (stake-lock-signer-node.js otherStakedUnderKey -> round.yieldEntryLocks). The stranger makes no stake lock at all: only the small fee lock.
// #3320 closed this for rounds without receipts; a replayed round is open from the lock to the first receipted mark.
// Invariant: an entry that is staked (both locks verified, the player's own lock claim held) keeps its stake against an entry with no stake lock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519.js';
import { entryId, encodeEntryContract } from '../../arena-protocol/src/contracts.js';
import { entryProofDigest, ENTRY_PROOF_HEADER } from '../../arena-protocol/src/entry-proof.js';
import { lockPort } from './lock-fixture.js';
import { lockRound, lockAndPlay } from './lock-round-fixture.js';
import { WINNER, LOSER, wait, say, rand } from './window-fixture.js';
import { testNow } from './test-clock.js';
import { lockFieldsToJson } from '../src/stake-lock-signer-node.js';
import { toHex, sha256 } from '../../arena-protocol/src/hash.js';

const feeFieldsOf = (p) => ({ paymentImage: { kind: 'hash', bytes: sha256(p.entry.feePreimage) }, amountMsat: p.entry.feeMsat,
  claimPk: p.fields.claimPk, refundPk: p.fields.refundPk, expiration: p.fields.expiration });
const said = (a) => (a instanceof Uint8Array ? `${a.length} bytes` : String(a).slice(0, 200));

const scenario = async (attack) => {
  const port = lockPort();
  const w = await lockRound({ port, serveOpts: { doorSweepMs: 250 }, endMs: testNow() + 30000 });
  const base = (d) => `http://127.0.0.1:${d.port}`;
  const post = async (d, path, p, fields) => { const r = await fetch(`${base(d)}${path}?entry=${toHex(p.eid)}`, { method: 'POST', body: JSON.stringify(lockFieldsToJson(fields)) }); return [r.status, (await r.text()).slice(0, 140)]; };
  try {
    // the honest player: handout, entry, his claim, stake lock and fee lock at both seats - the game still loading, no mark yet
    const honest = await lockAndPlay(w, WINNER, { noMarks: true });
    assert.ok(w.nodes.every((d) => d.round.stakeSeen(honest.eid)), 'precondition: the honest player is staked at both seats');
    assert.ok(w.nodes.every((d) => d.round.lockClaim(honest.eid)), 'precondition: both seats hold the honest player\'s lock claim');
    const facts = {};
    if (attack) {
      // the stranger: his own handout and entry naming the honest player's PUBLIC key; no stake lock exists in the federation
      // he grinds the entry id offline (a fresh session key per try), then posts one entry through the ordinary door
      const dealt = await lockAndPlay(w, { ...LOSER, name: 'stranger', key: WINNER.key }, { noMarks: true, only: [], lockFirst: false, stakeHeld: false, lockClaim: false });
      // its own lock outpoints: the fixture's first entry already named dealt's (the first-namer rule)
      const outpoint = { txid: rand(32), outIdx: 0n }, feeOutpoint = { txid: rand(32), outIdx: 1n };
      let copy = null;
      for (let i = 0; i < 200000 && !copy; i++) {
        const session = ed25519.utils.randomSecretKey(), entry = { ...dealt.entry, stakeLockOutpoint: outpoint, feeLockOutpoint: feeOutpoint, sessionPubkey: ed25519.getPublicKey(session) }, eid = entryId(entry);
        if (Buffer.compare(Buffer.from(eid), Buffer.from(honest.eid)) < 0) copy = { ...dealt, entry, eid, session, outpoint, feeOutpoint };
      }
      assert.ok(copy, 'fixture: no lower entry id');
      for (const d of w.nodes) {
        const r = await fetch(`${base(d)}/entry`, { method: 'POST', body: encodeEntryContract(copy.entry), headers: { [ENTRY_PROOF_HEADER]: toHex(ed25519.sign(entryProofDigest(copy.eid), copy.session)) } });
        const t = await r.text(); assert.equal(r.status, 201, `fixture: the stranger's entry was refused: ${t}`);
      }
      await port.put(copy.feeOutpoint, feeFieldsOf(copy));   // the only sats he locks: the fee
      facts.feeMsat = String(copy.entry.feeMsat); facts.stakeMsat = String(copy.entry.stakeMsat);
      facts.strangerFeeLock = []; for (const d of w.nodes) facts.strangerFeeLock.push(await post(d, '/fee-lock', copy, feeFieldsOf(copy)));
      facts.copyStakeLock = w.nodes.map((d) => !!d.round.stakeLock(copy.eid));
      for (let i = 0; i < 10; i++) await wait(10);
    }
    facts.honest = w.nodes.map((d) => ({ seen: !!d.round.stakeSeen(honest.eid), stakeLock: !!d.round.stakeLock(honest.eid), feeLock: !!d.round.feeLock(honest.eid) }));
    // the honest page hands its lock again, then sends its run
    facts.lockAgain = []; for (const d of w.nodes) facts.lockAgain.push(await post(d, '/lock', honest, honest.fields));
    facts.run = []; for (const d of w.nodes) facts.run.push([said(await say(d.port, honest.late[0])), said(await say(d.port, honest.late[1]))]);
    const f = await fetch(`${base(w.a)}/forfeit?round=${toHex(w.rid)}&entry=${toHex(honest.eid)}`);
    facts.forfeit = [f.status, (await f.text()).slice(0, 160)];
    return facts;
  } finally { await w.close(); }
};

test('control: with no stranger the honest entry stays staked and its run is receipted', { timeout: 60000 }, async () => {
  const facts = await scenario(false);
  console.log('  FACTS control:', JSON.stringify(facts));
  for (const s of facts.honest) assert.equal(s.seen, true);
  for (const s of facts.run) assert.match(s[1], /bytes$/);
});

test('a22 g2s2x0-pat-entry 1: a stranger\'s fee lock alone does not unstake an honest claimed player', { timeout: 90000 }, async () => {
  const facts = await scenario(true);
  console.log('  FACTS attack:', JSON.stringify(facts));
  assert.deepEqual(facts.copyStakeLock, [false, false], 'the stranger has no stake lock at any seat');
  for (const [i, s] of facts.honest.entries())
    assert.equal(s.seen, true, `seat ${i} let the honest player's stake go for a stranger's entry that holds only a ${facts.feeMsat} msat fee lock (stake ${facts.stakeMsat} msat): ${JSON.stringify(facts)}`);
});

// THE MIRROR: the stranger's fee lock lands first. It keeps nobody's locks out; and two whole entries of one key still meet on the lower one (#2477)
test('a stranger\'s fee lock that came first does not keep the honest player\'s own locks out', { timeout: 90000 }, async () => {
  const port = lockPort();
  const w = await lockRound({ port, serveOpts: { doorSweepMs: 250 }, endMs: testNow() + 30000 });
  const post = async (d, path, p, fields) => { const r = await fetch(`http://127.0.0.1:${d.port}${path}?entry=${toHex(p.eid)}`, { method: 'POST', body: JSON.stringify(lockFieldsToJson(fields)) }); return [r.status, (await r.text()).slice(0, 140)]; };
  try {
    const stranger = await lockAndPlay(w, { ...LOSER, name: 'stranger', key: WINNER.key }, { noMarks: true, only: [], lockFirst: false, stakeHeld: false, lockClaim: false });
    for (const d of w.nodes) {
      const r = await fetch(`http://127.0.0.1:${d.port}/entry`, { method: 'POST', body: encodeEntryContract(stranger.entry), headers: { [ENTRY_PROOF_HEADER]: toHex(ed25519.sign(entryProofDigest(stranger.eid), stranger.session)) } });
      assert.equal(r.status, 201, `fixture: the stranger's entry was refused: ${await r.text()}`);
    }
    await port.put(stranger.entry.feeLockOutpoint, feeFieldsOf(stranger));
    for (const d of w.nodes) { const got = await post(d, '/fee-lock', stranger, feeFieldsOf(stranger)); assert.equal(got[0], 201, `fixture: ${got}`); }
    const honest = await lockAndPlay(w, WINNER, { noMarks: true });
    assert.deepEqual(w.nodes.map((d) => !!d.round.stakeSeen(honest.eid)), [true, true], 'the honest player is staked, whichever entry id is lower');
    assert.deepEqual(w.nodes.map((d) => !!d.round.stakeSeen(stranger.eid)), [false, false]);
    // and once the other entry is counted itself (its owner locked a whole stake), the lower of the two has the key at every seat, as before
    await port.put(stranger.outpoint, stranger.fields);
    for (const d of w.nodes) await post(d, '/lock', stranger, stranger.fields);
    const lower = Buffer.compare(Buffer.from(stranger.eid), Buffer.from(honest.eid)) < 0;
    assert.deepEqual(w.nodes.map((d) => [!!d.round.stakeSeen(stranger.eid), !!d.round.stakeSeen(honest.eid)]), [[lower, !lower], [lower, !lower]]);
  } finally { await w.close(); }
});
