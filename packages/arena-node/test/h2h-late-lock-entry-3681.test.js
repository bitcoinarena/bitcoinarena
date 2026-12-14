// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// PAID H2H TABLE FILLS BETWEEN HANDOUT AND ENTRY (kanban #3681, bypass of #1485):
// Two players both receive 201 on POST /handout (and pass the #3694 pre-lock recheck) while the last seat is free, then both lock in the
// federation (2-3 s). The faster player enters and fills the table; when the slower player's POST /entry arrives, round.js refused it at every
// seat ("already seats ... 2 players"), stranding the already-made stake and fee locks (POST /lock 404, no settlement forfeit).
// Now a paid head-to-head table takes that entry once the federation holds its own stake lock (holding it aside while a submitOnly lock is
// still being accepted, as LOCKLESS_CAP does), using the handout this seat already accepted while the table had room. seatedEntriesOf /
// certifiedSeats still seat only the game's `players` lowest entry ids (#2538, #3257), and the player left outside is signed VOID so both
// its stake lock (#1582) and fee lock (#2430) come back at settlement.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { ed25519 } from '@noble/curves/ed25519.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { lockRound, lockAndPlay, closeRound, untilSettled } from './lock-round-fixture.js';
import { b32, rand, playFor, warmPlay, secretScalar } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { RPS, RPS_CORE_HASH, RPS_CONFIG_HASH, RPS_GAME_ID } from './plugins/rps/index.js';
import { msForTicks } from '../../arena-protocol/src/tick.js';
import { headToHeadCommit } from '../../arena-protocol/src/head-to-head.js';
import { encodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { dealHandout, encodeHandout, handoutId } from '../../arena-protocol/src/handout.js';
import { FIELD, scalarFrom32 } from '../../arena-protocol/src/shares.js';
import { feldmanGroup } from '../src/curve.js';
import { netStakeMsat } from '../../arena-protocol/src/payout.js';
import { entryFeeMsat, entryFeeBpsOf } from '../../arena-protocol/src/fee.js';
import { entryGiftsInFee, entryFeeBpsForRound } from '../../arena-protocol/src/reserves.js';
import { pluginForRound } from '../src/plugins.js';
import { refundKeyOf, lockFieldsToJson } from '../../arena-protocol/src/stake-lock.js';
import { lockClaimDigest } from '../../arena-protocol/src/lock-claim.js';
import { decodePlayerResult, splitSignedResult } from '../../arena-protocol/src/result.js';
import { toHex, sha256 } from '../../arena-protocol/src/hash.js';
import * as join from '../../arena-client/src/join.js';

const START_DEADLINE = 300, BLOCK_TICKS = 600;
const SPAN_MS = Number(msForTicks(2 * START_DEADLINE + BLOCK_TICKS).ms);
const ROUND = { gameId: RPS_GAME_ID, simCoreHash: RPS_CORE_HASH, configHash: RPS_CONFIG_HASH, blockTicks: BLOCK_TICKS, startDeadlineTicks: START_DEADLINE };
const ROCK = 0, PAPER = 1, SCISSORS = 2;
const mk = (n) => ({ name: `p${n}`, key: b32(0x60 + n), worldSecret: new Uint8Array(32), ticks: 0, words: () => [0, 0, 0, 0, 0] });
const salt = () => new Uint8Array(randomBytes(32));
const base = (d) => `http://127.0.0.1:${d.port}`;
const feeBps = (w) => {
  const f = pluginForRound(w.c, w.nodes[0].round.plugins);
  if (!f.ok) return undefined;
  return entryGiftsInFee(w.c, f.plugin.manifest) ? entryFeeBpsForRound(w.c, f.plugin.manifest) : entryFeeBpsOf(f.plugin.manifest);
};
const resultsOf = (w, eid) => w.nodes.map((d) => d.round.results(w.rid, eid).map((r) => {
  const p = decodePlayerResult(splitSignedResult(r.bytes).body);
  return `${p.outcome} ${p.score}`;
}));

async function postHandoutAll(w, who) {
  const preimage = secretScalar(), e = rand(32);
  const needed = w.needed || 2;
  const dealt = await dealHandout({
    preimage, signerNodes: w.c.nodes, roundId: w.rid, playerPubkey: who.key, ephemeralSecret: e,
    ephemeralPubkey: feldmanGroup.pointX(e),
    coefficients: Array.from({ length: needed - 1 }, () => scalarFrom32(rand(32)) % FIELD),
    needed, curve: feldmanGroup,
  });
  assert.equal(dealt.ok, true, dealt.why);
  const body = encodeHandout(dealt.handout);
  const said = [];
  for (const d of w.nodes) {
    const r = await fetch(`${base(d)}/handout`, { method: 'POST', body });
    said.push(`${r.status} ${(await r.text()).slice(0, 100)}`);
  }
  return { preimage, dealt, body, stake: { body, handout: { needed } }, said };
}

async function buildOrder(w, who, { preimage, dealt }, move, s) {
  const session = ed25519.utils.randomSecretKey();
  await warmPlay(who, w.randomness);
  const feeSecret = rand(32);
  const outpoint = { txid: rand(32), outIdx: 0n };
  const feeOutpoint = { txid: rand(32), outIdx: 1n };
  const entry = {
    roundId: w.rid, playerPubkey: who.key, sessionPubkey: ed25519.getPublicKey(session),
    stakeCommitment: sha256(preimage), stakeMsat: w.c.stakeMsat, feeMsat: entryFeeMsat(w.c.stakeMsat, feeBps(w)), donationMsat: 0n,
    joinTick: 0, worldSecret: playFor(who, w.randomness).worldSecret, vssSharesRef: handoutId(dealt.handout), stakePoint: dealt.handout.commitments[0],
    feePreimage: feeSecret, stakeLockOutpoint: outpoint, feeLockOutpoint: feeOutpoint, claimKeyAttestationRef: b32(0x9a),
  };
  entry.commit = headToHeadCommit({ roundId: w.rid, entryKey: entry.sessionPubkey, move, salt: s });
  const eid = entryId(entry);
  const span = w.c.stakeExpiryBlocks > 144 ? w.c.stakeExpiryBlocks : 200;
  const fields = {
    paymentImage: { kind: 'point', bytes: entry.stakePoint }, amountMsat: netStakeMsat(entry), claimPk: w.claimPk,
    refundPk: refundKeyOf(who.key), expiration: w.port.height + span,
  };
  const feeFields = {
    paymentImage: { kind: 'hash', bytes: sha256(feeSecret) }, amountMsat: entry.feeMsat, claimPk: w.claimPk,
    refundPk: refundKeyOf(who.key), expiration: w.port.height + span,
  };
  return { entry, eid, preimage, outpoint, feeOutpoint, fields, feeFields, move, s };
}

async function fundLocks(w, order) {
  await w.port.put(order.outpoint, order.fields);
  await w.port.put(order.feeOutpoint, order.feeFields);
}

async function postEntryAll(w, order) {
  const out = [];
  for (const d of w.nodes) {
    const r = await fetch(`${base(d)}/entry`, { method: 'POST', body: encodeEntryContract(order.entry) });
    out.push({ status: r.status, held: r.headers.get('x-arena-entry') || '', text: (await r.text()).slice(0, 140) });
  }
  return out;
}

async function handLocksAll(w, order) {
  const out = [];
  for (const d of w.nodes) {
    const c = await fetch(`${base(d)}/lock-claim?entry=${toHex(order.eid)}`, { method: 'POST', body: schnorr.sign(lockClaimDigest(order.eid), order.preimage) });
    const l = await fetch(`${base(d)}/lock?entry=${toHex(order.eid)}`, { method: 'POST', body: JSON.stringify(lockFieldsToJson(order.fields)) });
    const f = await fetch(`${base(d)}/fee-lock?entry=${toHex(order.eid)}`, { method: 'POST', body: JSON.stringify(lockFieldsToJson(order.feeFields)) });
    out.push({
      claim: c.status,
      lock: l.status, lockText: (await l.text()).slice(0, 120),
      fee: f.status, feeText: (await f.text()).slice(0, 120),
    });
  }
  return out;
}

async function waitEverySettled(w, ms = 30000) {
  const settled = await untilSettled(w, ms, { every: true });
  for (const stop = Date.now() + ms; Date.now() < stop; await new Promise((r) => setTimeout(r, 200)))
    if (w.nodes.every((d) => { const x = d.round.lockSettlement(w.rid); return x && x.state === 'ACCEPTED'; })) break;
  return settled;
}

test('#3681: paid H2H table fills during lock - slower player with accepted handout enters and outside player gets stake and fee locks back at settlement', { timeout: 120000 }, async () => {
  const w = await lockRound({ serveOpts: { plugins: [NEXTBLOCK, RPS], entryCloseGraceMs: 15000, h2hHandoutLeadMs: 0 }, round: ROUND, minScore: 2, endMs: testNow() + SPAN_MS + 25000 });
  try {
    skipTo(Number(w.c.committeeTimeMs) + 20);
    const nodes = w.nodes.map(base);
    const needed = w.needed || 2;
    const sa = salt(), sb = salt(), sc = salt();

    // Player A takes the first seat
    const a = await lockAndPlay(w, mk(1), { hidden: { move: ROCK, salt: sa }, noMarks: true });

    // Players B and C both tap the last seat: both handouts 201 and both pass #3694 pre-lock recheck while 1 seat is free
    const bHand = await postHandoutAll(w, mk(2));
    const cHand = await postHandoutAll(w, mk(3));
    assert.ok(bHand.said.every((s) => s.startsWith('201')), `B handout should be 201: ${JSON.stringify(bHand.said)}`);
    assert.ok(cHand.said.every((s) => s.startsWith('201')), `C handout should be 201: ${JSON.stringify(cHand.said)}`);
    assert.equal(await join.h2hLockRecheck({ stake: bHand.stake, nodes, needed, put: null, entryCloseMs: w.c.entryCloseMs, leadMs: 0 }), null);
    assert.equal(await join.h2hLockRecheck({ stake: cHand.stake, nodes, needed, put: null, entryCloseMs: w.c.entryCloseMs, leadMs: 0 }), null);

    // Both B and C lock in the federation (2-3 s race window)
    const b = await buildOrder(w, mk(2), bHand, PAPER, sb);
    const c = await buildOrder(w, mk(3), cHand, SCISSORS, sc);
    await fundLocks(w, b);
    await fundLocks(w, c);

    // Faster player C enters and hands locks first: table is now full (2/2 seen stakes)
    const cEntries = await postEntryAll(w, c);
    const cLocks = await handLocksAll(w, c);
    assert.ok(cEntries.every((x) => x.status === 201), `C entry failed: ${JSON.stringify(cEntries)}`);
    assert.ok(cLocks.every((x) => x.lock === 201 && x.fee === 201), `C locks failed: ${JSON.stringify(cLocks)}`);

    // Slower player B now posts its entry and locks (still well before entryCloseMs)
    const bEntries = await postEntryAll(w, b);
    const bLocks = await handLocksAll(w, b);
    console.log('  FACTS (#3681 race):', JSON.stringify({ bEntries, bLocks }));
    assert.ok(bEntries.every((x) => x.status === 201), `B entry was refused after lock was made: ${JSON.stringify(bEntries)}`);
    assert.ok(bLocks.every((x) => x.lock === 201 && x.fee === 201), `B locks were refused: ${JSON.stringify(bLocks)}`);

    // All seats agree on the same 2 seated players (lowest 2 entry ids) and 1 player outside
    const seatedSets = w.nodes.map((d) => d.round.seatedEntriesOf(w.rid, w.c.stakeMsat, { played: true }).map(({ entryId: id }) => toHex(id)).sort());
    assert.deepEqual(seatedSets[0], seatedSets[1], 'every seat must seat the same pair');
    assert.equal(seatedSets[0].length, 2, 'exactly 2 players seated');

    const all = [[{ eid: a.eid }, ROCK, sa], [b, PAPER, sb], [c, SCISSORS, sc]]
      .sort((x, y) => (toHex(x[0].eid) < toHex(y[0].eid) ? -1 : 1));
    const [[p1, m1], [p2, m2], [outside]] = all;
    const loser = (m1 - m2 + 3) % 3 === 1 ? p2 : p1;
    assert.deepEqual(seatedSets[0], [toHex(p1.eid), toHex(p2.eid)].sort());

    // Reveal, close, settle
    skipTo(Number(w.c.entryCloseMs) + 500);
    for (const [p, move, s] of all) {
      await Promise.all(w.nodes.map((d) => fetch(`${base(d)}/reveal?entry=${toHex(p.eid)}`, { method: 'POST', body: JSON.stringify({ move, salt: toHex(s) }) })));
    }
    await closeRound(w);
    const settled = await waitEverySettled(w);
    assert.equal(settled.state, 'ACCEPTED', settled.why);

    // Outside player is VOID 0 and both stake and fee locks return via GET /forfeit at settlement (#1582 / #2430)
    for (const per of resultsOf(w, outside.eid)) assert.deepEqual([...new Set(per)], ['VOID 0']);
    const feStake = await fetch(`${base(w.nodes[0])}/forfeit?round=${toHex(w.rid)}&entry=${toHex(outside.eid)}`);
    const feStakeWhy = feStake.status === 200 ? 'signed' : (await feStake.text()).slice(0, 160);
    const feFee = await fetch(`${base(w.nodes[0])}/forfeit?round=${toHex(w.rid)}&entry=${toHex(outside.eid)}&kind=fee`);
    const feFeeWhy = feFee.status === 200 ? 'signed' : (await feFee.text()).slice(0, 160);
    const fl = await fetch(`${base(w.nodes[0])}/forfeit?round=${toHex(w.rid)}&entry=${toHex(loser.eid)}`);
    console.log('  FACTS (#3681 forfeit):', JSON.stringify({ settled: settled.state, feStake: [feStake.status, feStakeWhy], feFee: [feFee.status, feFeeWhy], loserForfeit: fl.status }));
    assert.equal(feStake.status, 200, `outside stake lock did not return at settlement: ${feStake.status} ${feStakeWhy}`);
    assert.equal(feFee.status, 200, `outside fee lock did not return at settlement: ${feFee.status} ${feFeeWhy}`);
    assert.notEqual(fl.status, 200, 'seated loser stake lock must not be forfeited back');
  } finally { await w.close(); }
});

test('#3681: submitOnly lock in flight when table fills - POST /entry holds aside without storing lockless, POST /lock enters once federation holds lock', { timeout: 120000 }, async () => {
  const w = await lockRound({ serveOpts: { plugins: [NEXTBLOCK, RPS], entryCloseGraceMs: 15000, h2hHandoutLeadMs: 0 }, round: ROUND, minScore: 2, endMs: testNow() + SPAN_MS + 25000 });
  try {
    skipTo(Number(w.c.committeeTimeMs) + 20);
    const sa = salt(), sb = salt(), sc = salt();
    const a = await lockAndPlay(w, mk(11), { hidden: { move: ROCK, salt: sa }, noMarks: true });
    const bHand = await postHandoutAll(w, mk(12));
    assert.ok(bHand.said.every((s) => s.startsWith('201')));
    const c = await lockAndPlay(w, mk(13), { hidden: { move: SCISSORS, salt: sc }, noMarks: true });

    // B posts /entry BEFORE its submitOnly lock is accepted at the federation
    const b = await buildOrder(w, mk(12), bHand, PAPER, sb);
    const bEntries = await postEntryAll(w, b);
    assert.ok(bEntries.every((x) => x.status === 201 && x.held === 'held-for-lock'), `expected held-for-lock: ${JSON.stringify(bEntries)}`);
    // Not stored in SQLite entries yet (lockless spam cannot pollute the store)
    for (const d of w.nodes) assert.equal(d.round.entry(b.eid), null, 'lockless entry must not be stored before federation holds its stake lock');

    // Now the guardians accept B's stake + fee lock, and B hands them over
    await fundLocks(w, b);
    const bLocks = await handLocksAll(w, b);
    assert.ok(bLocks.every((x) => x.lock === 201 && x.fee === 201), `B locks failed after acceptance: ${JSON.stringify(bLocks)}`);
    for (const d of w.nodes) assert.ok(d.round.entry(b.eid), 'entry must be stored once its stake lock is verified');

    const all = [[{ eid: a.eid }, ROCK, sa], [b, PAPER, sb], [{ eid: c.eid }, SCISSORS, sc]]
      .sort((x, y) => (toHex(x[0].eid) < toHex(y[0].eid) ? -1 : 1));
    const outside = all[2][0];
    skipTo(Number(w.c.entryCloseMs) + 500);
    for (const [p, move, s] of all) {
      await Promise.all(w.nodes.map((d) => fetch(`${base(d)}/reveal?entry=${toHex(p.eid)}`, { method: 'POST', body: JSON.stringify({ move, salt: toHex(s) }) })));
    }
    await closeRound(w);
    const settled = await waitEverySettled(w);
    assert.equal(settled.state, 'ACCEPTED', settled.why);
    const feStake = await fetch(`${base(w.nodes[0])}/forfeit?round=${toHex(w.rid)}&entry=${toHex(outside.eid)}`);
    const feFee = await fetch(`${base(w.nodes[0])}/forfeit?round=${toHex(w.rid)}&entry=${toHex(outside.eid)}&kind=fee`);
    assert.equal(feStake.status, 200, `outside stake lock did not return: ${feStake.status}`);
    assert.equal(feFee.status, 200, `outside fee lock did not return: ${feFee.status}`);
  } finally { await w.close(); }
});

test('#3681: full paid table still refuses an entry with no accepted handout, and free table still refuses a third entry', async () => {
  const w = await lockRound({ serveOpts: { plugins: [NEXTBLOCK, RPS], entryCloseGraceMs: 15000, h2hHandoutLeadMs: 0 }, round: ROUND, minScore: 2, endMs: testNow() + SPAN_MS + 25000 });
  try {
    skipTo(Number(w.c.committeeTimeMs) + 20);
    await lockAndPlay(w, mk(21), { hidden: { move: ROCK, salt: salt() }, noMarks: true });
    await lockAndPlay(w, mk(22), { hidden: { move: SCISSORS, salt: salt() }, noMarks: true });

    // Stranger D tries handout on full table -> 409 table is full
    const dHand = await postHandoutAll(w, mk(23));
    assert.ok(dHand.said.every((s) => /^409 .*table is full/.test(s)), `stranger handout on full table must be 409: ${JSON.stringify(dHand.said)}`);

    // Even if D locks in the federation and posts /entry naming that unaccepted handout, every seat refuses it
    const d = await buildOrder(w, mk(23), dHand, PAPER, salt());
    await fundLocks(w, d);
    const dEntries = await postEntryAll(w, d);
    assert.ok(dEntries.every((x) => x.status === 400 && /already seats/.test(x.text)), `entry without accepted handout must be refused 400 already seats: ${JSON.stringify(dEntries)}`);
  } finally { await w.close(); }

  // Free H2H round: a 3rd entry is still refused 400 already seats
  const wf = await lockRound({ stakeMsat: 0n, serveOpts: { plugins: [NEXTBLOCK, RPS] }, round: ROUND, minScore: 2, endMs: testNow() + SPAN_MS + 25000 });
  try {
    skipTo(Number(wf.c.committeeTimeMs) + 20);
    await lockAndPlay(wf, mk(24), { hidden: { move: ROCK, salt: salt() }, noMarks: true, only: [], feeLock: false });
    await lockAndPlay(wf, mk(25), { hidden: { move: PAPER, salt: salt() }, noMarks: true, only: [], feeLock: false });
    await assert.rejects(
      () => lockAndPlay(wf, mk(26), { hidden: { move: SCISSORS, salt: salt() }, noMarks: true, only: [], feeLock: false }),
      /already seats/,
    );
  } finally { await wf.close(); }
});

test('#3681 (protocol 33): certified lock set includes the 3rd locked entry, plays the 2 lowest entry ids, and signs the 3rd VOID', { timeout: 60000 }, async () => {
  const w = await lockRound({
    serveOpts: { plugins: [NEXTBLOCK, RPS], entryCloseGraceMs: 15000, h2hHandoutLeadMs: 0 },
    round: { ...ROUND, protocolVersion: 33 }, minScore: 2, endMs: testNow() + SPAN_MS + 25000,
  });
  try {
    skipTo(Number(w.c.committeeTimeMs) + 20);
    const sa = salt(), sb = salt(), sc = salt();
    const a = await lockAndPlay(w, mk(31), { hidden: { move: ROCK, salt: sa }, noMarks: true });
    const bHand = await postHandoutAll(w, mk(32));
    assert.ok(bHand.said.every((s) => s.startsWith('201')));
    const c = await lockAndPlay(w, mk(33), { hidden: { move: SCISSORS, salt: sc }, noMarks: true });

    const b = await buildOrder(w, mk(32), bHand, PAPER, sb);
    await fundLocks(w, b);
    const bEntries = await postEntryAll(w, b);
    const bLocks = await handLocksAll(w, b);
    assert.ok(bEntries.every((x) => x.status === 201), `B entry failed on v33: ${JSON.stringify(bEntries)}`);
    assert.ok(bLocks.every((x) => x.lock === 201 && x.fee === 201), `B locks failed on v33: ${JSON.stringify(bLocks)}`);

    const all = [[{ eid: a.eid }, ROCK, sa], [b, PAPER, sb], [{ eid: c.eid }, SCISSORS, sc]]
      .sort((x, y) => (toHex(x[0].eid) < toHex(y[0].eid) ? -1 : 1));
    const [[p1, m1], [p2, m2], [outside]] = all;
    const winner = (m1 - m2 + 3) % 3 === 1 ? p1 : p2;
    const loser = winner === p1 ? p2 : p1;

    // Step past entryCloseMs so the lock-set certificate forms over all 3 entries
    skipTo(Number(w.c.entryCloseMs) + 500);
    let certs = [];
    for (const stop = Date.now() + 15000; Date.now() < stop; await new Promise((r) => setTimeout(r, 150))) {
      certs = w.nodes.map((d) => d.verifier.lockSets.certified(w.rid));
      if (certs.every(Boolean)) break;
    }
    assert.ok(certs.every((x) => x && x.entries.length === 3), `lock-set certificate did not certify all 3 entries: ${JSON.stringify(certs)}`);
    // Seated 2 reveal cleanly; outside entry's reveal is refused (outside certifiedSeats)
    for (const [p, move, s] of all.slice(0, 2)) {
      const revs = await Promise.all(w.nodes.map((d) => fetch(`${base(d)}/reveal?entry=${toHex(p.eid)}`, { method: 'POST', body: JSON.stringify({ move, salt: toHex(s) }) })));
      assert.ok(revs.every((r) => r.status === 201), `seated reveal failed: ${revs.map((r) => r.status)}`);
    }
    const outRev = await Promise.all(w.nodes.map((d) => fetch(`${base(d)}/reveal?entry=${toHex(outside.eid)}`, { method: 'POST', body: JSON.stringify({ move: all[2][1], salt: toHex(all[2][2]) }) })));
    assert.ok(outRev.every((r) => r.status === 409), `outside reveal should be refused 409 on v33: ${outRev.map((r) => r.status)}`);

    await closeRound(w, { window: false });
    for (const stop = Date.now() + 15000; Date.now() < stop; await new Promise((r) => setTimeout(r, 100))) {
      if (resultsOf(w, winner.eid).every((per) => per.length > 0) && resultsOf(w, outside.eid).every((per) => per.length > 0)) break;
    }
    for (const per of resultsOf(w, winner.eid)) assert.deepEqual([...new Set(per)], ['DELIVERED 2']);
    for (const per of resultsOf(w, loser.eid)) assert.deepEqual([...new Set(per)], ['FAILED 0']);
    for (const per of resultsOf(w, outside.eid)) assert.deepEqual([...new Set(per)], ['VOID 0']);
  } finally { await w.close(); }
});
