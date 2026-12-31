// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A STAKE LOCKED FOR A ROUND THE SIGNER NODES REFUSE, AND NEVER ENTERED, COMES BACK AT ONCE (2026-10-06
// 08:57: "A round the seats refuse gets an immediate refund. Seats sign the return of a stake that was locked for that round
// and never entered"; §23.2 row REFUSED). Measured live 05:31Z: round 49a50535 refused (donation set not in force), the
// page's 100 sat locked, no entry stored at any seat - the lock came back only after its expiry. On a locked fixture round
// (two signer nodes, a fake federation): a player who dealt the round's handout and locked, then never entered, hands the
// lock to each seat (POST /refused-lock). While the seats offer the round it is refused by name; once they refuse it, each
// seat keeps it on its own record - its own handout for the round, the lock's image that handout's A0, its refund key the
// handout player's, the federation holding it under this round's claim key - lists it at /stake-lock, and the committee
// signs its forfeit (GET /forfeit, the existing two rounds between seats) with no result and no finality. Never for a lock
// a seat holds as an entry's stake, nor one whose refund key is not the handout player's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { lockRound, lockAndPlay, openLockRound } from './lock-round-fixture.js';
import { feldmanGroup } from '../src/curve.js';
import { rand, secretScalar, LOSER } from './window-fixture.js';
import { dealHandout, encodeHandout, handoutId } from '../../arena-protocol/src/handout.js';
import { FIELD, scalarFrom32 } from '../../arena-protocol/src/shares.js';
import { refundKeyOf, lockFieldsToJson } from '../../arena-protocol/src/stake-lock.js';
import { toHex, fromHex, sha256 } from '../../arena-protocol/src/hash.js';
import { lockClaimDigest } from '../../arena-protocol/src/lock-claim.js';
import { skipTo, testNow } from './test-clock.js';
import { lockPort } from './lock-fixture.js';
import { at, heldBackPort, arenaFields, post, enter, handBack, say, keyPair, returnSig, askBack, keptId, tabStorage } from './refused-lock-fixture.js';
import { namedKey } from '../src/named-claim.js';
import { decodeRoundContract, encodeRoundContract, entryId, roundId } from '../../arena-protocol/src/contracts.js';
import { arenaLockContractId, namedClaims, namedClaimKeys, fallbackAfterFor, LOCK_STALL_BLOCKS } from '../../arena-protocol/src/arena-lock.js';
import { lookOwed, redeemStake, saveLock } from '../../arena-client/src/page-lock.js';
import { playerFor } from '../../arena-client/src/join.js';
import { pageCurve } from '../../arena-client/src/page-curve.js';

test('a lock for a round the seats refuse, never entered, is kept by each seat on its own record and its forfeit signed at once; an entered stake never', { timeout: 120000 }, async () => {
  const refusing = { why: null };
  // the return of a lock that entered nothing after the entry close (the next test) kept far off: this one is about refusal
  const w = await lockRound({ serveOpts: { refusedFor: () => refusing.why, unenteredGraceMs: 1e12 } });
  try {
    const base = (d) => `http://127.0.0.1:${d.port}`;
    // AN ENTERED LOSER, staked at both seats before the round is refused
    const entered = await lockAndPlay(w, LOSER, { noMarks: true });
    // A PLAYER WHO DEALT THE ROUND'S HANDOUT AND LOCKED, AND NEVER ENTERED
    const { key, secret } = keyPair(), e = rand(32);
    const dealt = await dealHandout({ preimage: secretScalar(), signerNodes: w.c.nodes, roundId: w.rid, playerPubkey: key,
      ephemeralSecret: e, ephemeralPubkey: feldmanGroup.pointX(e), coefficients: Array.from({ length: w.needed - 1 }, () => scalarFrom32(rand(32)) % FIELD),
      needed: w.needed, curve: feldmanGroup });
    assert.equal(dealt.ok, true, dealt.why);
    for (const d of w.nodes) assert.equal((await fetch(`${base(d)}/handout`, { method: 'POST', body: encodeHandout(dealt.handout) })).status, 201);
    const hid = toHex(handoutId(dealt.handout));
    const outpoint = { txid: rand(32), outIdx: 0n };
    const fields = { paymentImage: { kind: 'point', bytes: dealt.handout.commitments[0] }, amountMsat: 98000n, claimPk: w.claimPk,
      refundPk: refundKeyOf(key), expiration: w.port.height + 200 };
    await w.port.put(outpoint, fields);
    const hand = (d, f = fields, at = outpoint) => fetch(`${base(d)}/refused-lock?round=${toHex(w.rid)}`, { method: 'POST',
      body: JSON.stringify({ outpoint: `${toHex(at.txid)}:${at.outIdx}`, fields: lockFieldsToJson(f) }) });

    // 1. THE ROUND IS OFFERED: refused by name
    const offered = await hand(w.a);
    const offeredWhy = await offered.text();
    // 2. REFUSED: each seat keeps it
    refusing.why = 'test: this signer node refuses the round';
    const kept = [];
    for (const d of w.nodes) { const r = await hand(d); kept.push([r.status, (await r.text()).slice(0, 90)]); }
    // AND ITS NODE-FEE LOCK (the same transaction, image H(F), the same refund key): returned with it (measured live 07:26Z:
    // 49a50535's stake came back, its 2000 msat fee lock stayed locked for its expiry)
    const feeAt = { txid: outpoint.txid, outIdx: 1n };
    const feeFields = { paymentImage: { kind: 'hash', bytes: rand(32) }, amountMsat: 2000n, claimPk: w.claimPk, refundPk: refundKeyOf(key), expiration: w.port.height + 200 };
    await w.port.put(feeAt, feeFields);
    const feeKept = [];
    for (const d of w.nodes) { const r = await hand(d, feeFields, feeAt); feeKept.push([r.status, (await r.text()).slice(0, 90)]); }
    const listed = await (await fetch(`${base(w.a)}/stake-lock?round=${toHex(w.rid)}&refund=${toHex(refundKeyOf(key))}`)).json();
    const feeRow = listed.find((l) => l.outpoint === `${toHex(feeAt.txid)}:1`);
    const ff = feeRow ? await fetch(`${base(w.a)}/forfeit?round=${toHex(w.rid)}&entry=${feeRow.entryId}&sig=${returnSig(w, feeRow.entryId, { outpoint: feeAt, fields: feeFields }, secret)}`) : null;
    const ffj = ff && ff.status === 200 ? await ff.json() : { why: ff ? await ff.text() : 'not listed' };
    const feeVerifies = !!ffj.signature && schnorr.verify(fromHex(ffj.signature), fromHex(ffj.contractId), w.claimPk.subarray(1));
    // 3. THE FORFEIT, signed at once
    const unsigned = await askBack(w.a, w, hid);
    const f = await fetch(`${base(w.a)}/forfeit?round=${toHex(w.rid)}&entry=${hid}&sig=${returnSig(w, hid, { outpoint, fields }, secret)}`);
    const fj = f.status === 200 ? await f.json() : { why: await f.text() };
    const verifies = !!fj.signature && schnorr.verify(fromHex(fj.signature), fromHex(fj.contractId), w.claimPk.subarray(1));
    // NEGATIVES: a refund key that is not the handout player's; the entered loser's own lock; a lock no handout names
    const other = { txid: rand(32), outIdx: 0n };
    const wrongKey = { ...fields, refundPk: refundKeyOf(rand(32)) };
    await w.port.put(other, wrongKey);
    const r1 = await hand(w.a, wrongKey, other); const w1 = await r1.text();
    const [s2, w2] = await handBack(w.a, w, entered.outpoint, entered.fields);
    const third = { txid: rand(32), outIdx: 0n };
    const noHandout = { ...fields, paymentImage: { kind: 'point', bytes: entered.fields.paymentImage.bytes.map((b, i) => (i === 0 ? b : b ^ 1)) } };
    await w.port.put(third, noHandout);
    const r3 = await hand(w.a, noHandout, third); const w3 = await r3.text();
    console.log('  FACTS:', JSON.stringify({ offered: [offered.status, offeredWhy.slice(0, 90)], kept, listed: listed.map((l) => [l.entryId.slice(0, 8), l.outpoint.slice(0, 8)]),
      forfeit: [f.status, verifies, String(fj.why || '').slice(0, 120)], feeKept, fee: [ff && ff.status, feeVerifies, String(ffj.why || '').slice(0, 120)], wrongKey: [r1.status, w1.slice(0, 90)], entered: [s2, w2.slice(0, 90)], noHandout: [r3.status, w3.slice(0, 90)] }));
    assert.equal(offered.status, 409); assert.match(offeredWhy, /offers that round/);
    for (const [s, why] of kept) assert.equal(s, 201, why);
    assert.deepEqual(listed.find((l) => l.entryId === hid) && listed.find((l) => l.entryId === hid).outpoint, `${toHex(outpoint.txid)}:0`);
    for (const [st, why] of feeKept) assert.equal(st, 201, why);
    // kanban #2029, #2056: a handout's lone lock is listed under its alias AND its own id - two locks, each listed twice
    assert.equal(new Set(listed.map((l) => l.outpoint)).size, 2, 'the stake and its fee lock are not both listed');
    assert.equal(listed.length, 4, 'each lone lock is not listed under both its alias and its own id');
    assert.ok(feeRow && feeRow.entryId !== hid, 'the fee lock is not kept under an id of its own');
    assert.equal(ff && ff.status, 200, ffj.why); assert.equal(feeVerifies, true, 'the fee lock\'s forfeit does not verify');
    assert.equal(f.status, 200, fj.why); assert.equal(verifies, true, 'the forfeit does not verify under the round\'s claim key');
    assert.equal(r1.status, 409); assert.match(w1, /refund key/);
    assert.equal(unsigned[0], 403, unsigned[1]);
    assert.equal(s2, 409, w2); assert.match(w2, /that player entered the round/);
    assert.equal(r3.status, 409); assert.match(w3, /no handout/);
  } finally { await w.close(); }
});

// A LOCK THAT ENTERED NOTHING, ITS ROUND OFFERED, COMES BACK ONCE THE ROUND'S ENTRIES CLOSED (kanban #593, playtest 2026-10-23:
// a page's 100 sat stake for round 9412cdf9, locked while the seats restarted, entered at no seat - back only at its expiry, 1834
// blocks on). While the round takes entries it is refused by name; after its entry close each seat keeps it on its own record and
// the committee signs its forfeit at once. An entered player's stake never.
test('a lock that entered nothing comes back once the round\'s entries closed, the round still offered; an entered stake never', { timeout: 120000 }, async () => {
  const GRACE = 600000;
  const w = await lockRound({ serveOpts: { unenteredGraceMs: GRACE } });
  try {
    const base = (d) => `http://127.0.0.1:${d.port}`;
    const entered = await lockAndPlay(w, LOSER, { noMarks: true });
    const { key, secret } = keyPair(), e = rand(32);
    const dealt = await dealHandout({ preimage: secretScalar(), signerNodes: w.c.nodes, roundId: w.rid, playerPubkey: key,
      ephemeralSecret: e, ephemeralPubkey: feldmanGroup.pointX(e), coefficients: Array.from({ length: w.needed - 1 }, () => scalarFrom32(rand(32)) % FIELD),
      needed: w.needed, curve: feldmanGroup });
    assert.equal(dealt.ok, true, dealt.why);
    for (const d of w.nodes) assert.equal((await fetch(`${base(d)}/handout`, { method: 'POST', body: encodeHandout(dealt.handout) })).status, 201);
    const hid = toHex(handoutId(dealt.handout));
    const outpoint = { txid: rand(32), outIdx: 0n };
    const fields = { paymentImage: { kind: 'point', bytes: dealt.handout.commitments[0] }, amountMsat: 98000n, claimPk: w.claimPk,
      refundPk: refundKeyOf(key), expiration: w.port.height + 200 };
    await w.port.put(outpoint, fields);
    const hand = (d, f = fields, at = outpoint) => fetch(`${base(d)}/refused-lock?round=${toHex(w.rid)}`, { method: 'POST',
      body: JSON.stringify({ outpoint: `${toHex(at.txid)}:${at.outIdx}`, fields: lockFieldsToJson(f) }) });
    // 1. INSIDE THE GRACE AFTER THE ENTRY CLOSE: refused by name
    const open = await hand(w.a); const openWhy = await open.text();
    // 2. PAST IT (the fixtures' clock skipped): each seat keeps it, the forfeit is signed
    skipTo(Number(w.c.entryCloseMs) + GRACE + 1000);
    const kept = [];
    for (const d of w.nodes) { const r = await hand(d); kept.push([r.status, (await r.text()).slice(0, 90)]); }
    const unsigned = await askBack(w.a, w, hid);
    const f = await fetch(`${base(w.a)}/forfeit?round=${toHex(w.rid)}&entry=${hid}&sig=${returnSig(w, hid, { outpoint, fields }, secret)}`);
    const fj = f.status === 200 ? await f.json() : { why: await f.text() };
    const verifies = !!fj.signature && schnorr.verify(fromHex(fj.signature), fromHex(fj.contractId), w.claimPk.subarray(1));
    const [s2, w2] = await handBack(w.a, w, entered.outpoint, entered.fields);
    console.log('  FACTS:', JSON.stringify({ open: [open.status, openWhy.slice(0, 90)], kept, forfeit: [f.status, verifies, String(fj.why || '').slice(0, 120)], entered: [s2, w2.slice(0, 90)] }));
    assert.equal(open.status, 409); assert.match(openWhy, /offers that round and its entries are not closed long enough/);
    for (const [s, why] of kept) assert.equal(s, 201, why);
    assert.equal(f.status, 200, fj.why); assert.equal(verifies, true, 'the forfeit does not verify under the round\'s claim key');
    assert.equal(unsigned[0], 403, unsigned[1]);
    assert.equal(s2, 409, w2); assert.match(w2, /that player entered the round/);
  } finally { await w.close(); }
});

// THE SAME WAY BACK FOR AN ARENA LOCK (kanban #6252): every seat answered such a lock 400 (it names claim keys, no claim key), so the stake lay until its
// expiry. The page's own code against the seats' own doors; the federation is a stand-in that takes a Cancel by the guardians' rule: the round's
// threshold of named signers, their joint signature over the contract id, the player's key.
test('an Arena stake and its fee lock, never entered in a round the seats refuse, come back through the page at once', { timeout: 120000 }, async () => {
  const refusing = { why: null }, held = new Map(), port = lockPort(), at = (o) => `${toHex(o.txid)}:${o.outIdx}`;
  port.moduleVersion = async () => ({ major: 1, minor: 100 });
  port.arenaStatus = async (o) => { const f = held.get(at(o)); return { blockCount: port.height, stored: f ? { contractId: toHex(arenaLockContractId(f)), blocksLeft: f.expiration - port.height, expiration: f.expiration, fallbackAfter: f.fallbackAfter } : null }; };
  const w = await lockRound({ port, round: { protocolVersion: 40 }, endMs: testNow() + 600000, serveOpts: { refusedFor: () => refusing.why, unenteredGraceMs: 1e12 } });
  try {
    const c = decodeRoundContract(encodeRoundContract(w.c)), round = { ...c, id: w.rid }, seed = rand(32), curve = pageCurve;
    assert.equal(namedClaims(c), true, 'the round locks to an Arena lock');
    const { seatKeys, threshold } = namedClaimKeys(c), player = playerFor(round, { seed, curve }), e = rand(32);
    const preimage = secretScalar(), dealt = await dealHandout({ preimage, signerNodes: w.c.nodes, roundId: w.rid, playerPubkey: player.pubkey, ephemeralSecret: e, ephemeralPubkey: feldmanGroup.pointX(e),
      coefficients: Array.from({ length: w.needed - 1 }, () => scalarFrom32(rand(32)) % FIELD), needed: w.needed, curve: feldmanGroup });
    assert.equal(dealt.ok, true, dealt.why);
    const nodes = w.nodes.map((d) => `http://127.0.0.1:${d.port}`), body = encodeHandout(dealt.handout), expiration = port.height + 144;
    // the join was cut off: only the first seat has the handout, the second takes it back with the lock shown
    assert.equal((await fetch(`${nodes[0]}/handout`, { method: 'POST', body })).status, 201);
    const lockOf = (paymentImage, amountMsat) => ({ arena: true, paymentImage, amountMsat, expiration, fallbackAfter: fallbackAfterFor(expiration, LOCK_STALL_BLOCKS.regtest), roundId: w.rid, claimKeys: seatKeys, threshold, refundPk: refundKeyOf(player.pubkey) });
    const txid = rand(32), feeSecret = rand(32), stake = { outpoint: { txid, outIdx: 0n }, fields: lockOf({ kind: 'point', bytes: dealt.handout.commitments[0] }, 98000n) };
    const fee = { outpoint: { txid, outIdx: 1n }, fields: lockOf({ kind: 'hash', bytes: sha256(feeSecret) }, 2000n) };
    for (const l of [stake, fee]) held.set(at(l.outpoint), l.fields);
    const client = {
      arenaLockStatus: async (t, i) => { const f = held.get(`${t}:${i}`); return JSON.stringify({ block_count: port.height, stored: f ? { contract_id: toHex(arenaLockContractId(f)), blocks_left: f.expiration - port.height } : null }); },
      arenaRedeem: async (t, i, witness, key) => {
        const f = held.get(`${t}:${i}`), x = JSON.parse(witness);
        const good = f && x.kind === 'cancel' && x.signers.length === f.threshold && toHex(refundKeyOf(pageCurve.pointX(fromHex(key)))) === toHex(f.refundPk)
          && schnorr.verify(fromHex(x.signature), arenaLockContractId(f), namedKey(f.claimKeys, f.threshold, x.signers));
        if (good) held.delete(`${t}:${i}`);
        return JSON.stringify({ accepted: !!good, txid: 'ee'.repeat(32) });
      },
    };
    const doors = [];
    const fetcher = async (url, init) => { const r = await fetch(url, init); if (/\/(refused-lock|handout)\?|\/handout$/.test(String(url))) doors.push([new URL(url).pathname, r.status, r.status === 201 ? '' : await r.clone().text()]); return r; };
    const storage = tabStorage(), ask = { round, roundId: w.rid, seed, curve, nodes, fetcher, client, storage };
    saveLock(storage, { roundId: w.rid, playerPubkey: player.pubkey, stake: { preimage, body }, lock: { ...stake, feeLock: { ...fee, preimage: feeSecret } } });
    refusing.why = 'test: this signer node refuses the round';
    const { stake: owed } = await lookOwed(ask);
    assert.deepEqual(doors.filter(([p]) => p === '/refused-lock').map(([, s, why]) => [s, why]), [[201, ''], [201, ''], [201, ''], [201, '']], 'a seat kept no Arena lock');
    assert.deepEqual(doors.filter(([p]) => p === '/handout').map(([, s]) => s), [201, 201], 'the second seat did not take the handout back');
    assert.deepEqual([owed.state, owed.how, owed.msat], ['owed', 'forfeit', 100000n], owed.why);
    const got = await redeemStake({ ...ask, invite: null, LockClient: null });
    assert.deepEqual(got.redeems.map((r) => r.accepted), [true, true], 'the federation takes no Cancel');
    assert.equal(held.size, 0, 'a lock is still in the federation');
  } finally { await w.close(); }
});

// THE RETURN DOOR KEEPS A NOTE, THE SIGNING DECIDES (kanban #7819; #6252, #2547, #3750, #4136, #7453). Every way an entry and a player's stake and fee lock meet,
// asked of one refused round R and one live round L of the same seats, for both lock forms: a row is a player of his own, `said` the door's answers to his
// [stake, fee] lock. The door keeps every lock of R's own form (201), and the note keeps no entry's lock out (`its lock` 201). Then the player asks for both with
// his signature (`given`): a lock that stakes an entry stays (409), any other comes back (200) - also where an entry names it that never got its lock.
for (const [form, protocol] of [['stock', { protocolVersion: 39 }], ['Arena', { protocolVersion: 40 }]])
  test(`the return door keeps ${form === 'stock' ? 'a stock' : 'an Arena'} lock whatever entry names it, and the player gets it back unless it stakes one`, { timeout: 120000 }, async () => {
    const GRACE = 15000, arena = form === 'Arena', { port, arenaLocks, hold } = heldBackPort();
    let refused = null;   // of R: 'new' for new entries only (its publication seen late, kanban #5223), 'all' for held entries' locks too
    const isR = (id) => !!R && toHex(id) === toHex(R.rid);
    let R = null;
    R = await lockRound({ port, round: protocol, leadMs: 600000, serveOpts: { entryCloseGraceMs: GRACE, refusedFor: (c) => (refused === 'all' && isR(roundId(c)) ? 'test: this signer node refuses the round' : null) } });
    try {
      assert.equal(namedClaims(decodeRoundContract(encodeRoundContract(R.c))), arena, 'the round locks to the other form');
      const L = await openLockRound(R, { round: protocol, endMs: R.endMs - 8000 }), seat = R.a, said = {}, why = {}, given = {};   // L closes first
      // a round of the same seats whose claim key came less than 30 s before its close: no seat has a key for it until then (ruling #4055 (5))
      const late = arena ? null : await openLockRound(R, { round: protocol, endMs: R.endMs - 20000 });
      for (const d of R.nodes) { const read = d.roster.publishedBelowBeacon.bind(d.roster);
        d.roster.publishedBelowBeacon = (id, c) => (refused === 'new' && isR(id) ? { ok: false, late: true, why: 'test: published after its beacon' } : read(id, c)); }
      skipTo(Math.max(...[R, L, late || L].map((w) => Number(w.c.committeeTimeMs))) + 20);
      const good = async (asked) => { const [status, text] = await asked; assert.equal(status, 201, text); };
      const deal = async (w, preimage, key) => {
        const e = rand(32), dealt = await dealHandout({ preimage, signerNodes: w.c.nodes, roundId: w.rid, playerPubkey: key, ephemeralSecret: e, ephemeralPubkey: feldmanGroup.pointX(e),
          coefficients: Array.from({ length: w.needed - 1 }, () => scalarFrom32(rand(32)) % FIELD), needed: w.needed, curve: feldmanGroup });
        await good(post(seat, '/handout', encodeHandout(dealt.handout)));
        return dealt.handout;
      };
      // a player who locked for R: its handout at both seats, no entry anywhere
      const player = async ({ dealtInLFirst = false } = {}) => {
        const { key, secret } = keyPair(), p = await lockAndPlay(R, { name: 'p', key, worldSecret: new Uint8Array(32), ticks: 0, words: () => [0, 0, 0, 0, 0] }, { noMarks: true, unreached: [0, 1] });
        const fee = { ...p.fields, paymentImage: { kind: 'hash', bytes: sha256(p.entry.feePreimage) }, amountMsat: p.entry.feeMsat };
        p.secret = secret;
        p.locks = [[p.outpoint, p.fields], [p.feeOutpoint, fee]].map(([o, f]) => [o, arena ? arenaFields(R, f) : f]);
        if (arena) for (const [o, f] of p.locks) arenaLocks.set(at(o), f);
        if (dealtInLFirst) await deal(L, p.preimage, p.entry.playerPubkey);
        for (const d of R.nodes) await good(post(d, '/handout', p.handoutBytes));
        return p;
      };
      const claim = (entry, preimage) => good(post(seat, `/lock-claim?entry=${toHex(entryId(entry))}`, schnorr.sign(lockClaimDigest(entryId(entry)), preimage)));
      const own = async (p, { claimed = false } = {}) => { await good(enter(seat, p.entry, p.session)); if (claimed) await claim(p.entry, p.preimage); };
      // a copy of the player's entry, every field the same but those given: under its own session key and handout
      const copy = async (p, w, { claimed = false, key = p.entry.playerPubkey, preimage = p.preimage, ...over } = {}) => {
        const handout = await deal(w, preimage, key), session = ed25519.utils.randomSecretKey();
        const entry = { ...p.entry, roundId: w.rid, playerPubkey: key, stakePoint: handout.commitments[0], stakeCommitment: sha256(preimage), vssSharesRef: handoutId(handout), sessionPubkey: ed25519.getPublicKey(session), ...over };
        await good(enter(seat, entry, session));
        if (claimed) await claim(entry, preimage);
        return entryId(entry);
      };
      const back = (p, d = seat) => Promise.all(p.locks.map(([o, f]) => handBack(d, R, o, f)));
      const ask = async (row, state, p, meanwhile = null) => {
        refused = state;
        const asks = meanwhile && hold('lock', 2), returned = back(p);
        if (asks) { await Promise.race([asks.asked, returned]); await meanwhile(); asks.open(); }
        const got = await returned;
        said[row] = got.map(([status]) => status); why[row] = got.map(([, text]) => text);
        got.forEach(([status], i) => assert.equal(!!seat.round.refusedLockAt(at(p.locks[i][0])), status === 201, `${row}: kept or not, against its answer`));
        p.kept = got.map(keptId); p.state = state; refused = null;
      };
      // the player's own signed ask for both, once the other seat keeps them too
      const signed = async (row, p) => {
        refused = p.state; await back(p, R.b);
        const got = [];
        for (const [i, [outpoint, fields]] of p.locks.entries()) got.push(await askBack(seat, R, p.kept[i], returnSig(R, p.kept[i], { outpoint, fields }, p.secret)));
        given[row] = got.map(([status]) => status); why[`${row}, signed`] = got.map(([, text]) => text); refused = null;
      };
      const giveLock = async (row, p, eid = p.eid) => { [said[row], why[row]] = await post(seat, `/lock?entry=${toHex(eid)}`, JSON.stringify(lockFieldsToJson(p.locks[0][1]))); };
      // POST /entry passed its own refusal check and waits for the federation's fee rule until `store`
      const inFlight = async (p) => { const fees = hold('fees'), entered = own(p); await fees.asked; return async () => { fees.open(); await entered; }; };

      const players = {};
      const stored = async (row, ...puts) => { const p = players[row] = await player(); for (const put of puts) await put(p); return p; };
      const inR = (over) => (p) => copy(p, R, over), inL = (over) => (p) => copy(p, L, over), misfit = () => ({ preimage: secretScalar(), feePreimage: rand(32) });
      const swapped = (p) => copy(p, R, { stakeLockOutpoint: p.feeOutpoint, feeLockOutpoint: p.outpoint });

      // R's own entries, R refused for new ones only unless named
      await ask('1 own entry', 'new', await stored('1', own)); await giveLock('1 its lock', players['1']); await signed('1', players['1']);
      { const p = await player(), store = await inFlight(p); await ask('2 own entry, stored meanwhile', 'new', p, store); await giveLock('2 its lock', p); await signed('2', p); }
      { const p = await player(), store = await inFlight(p); await ask('3 own entry, stored after', 'new', p);
        await store(); await giveLock('3 its lock', p); await signed('3', p); }
      await ask('5 own entry, R refused altogether', 'all', await stored('5', own)); await signed('5', players['5']);
      await ask('6 another player\'s key', 'new', await stored('6a', inR({ key: rand(32) }))); await signed('6a', players['6a']);
      await ask('6 another stake point and F', 'new', await stored('6b', inR(misfit()))); await signed('6b', players['6b']);
      await ask('6 named as the other kind', 'new', await stored('6c', swapped)); await signed('6c', players['6c']);
      // the seat died between storing the entry and writing the lock names it goes by
      await ask('25 own entry, its lock names not written', 'new', await stored('25', own, (p) => { assert.equal(seat.round.db.prepare('DELETE FROM entry_lock_names WHERE entry_id = ?').run(p.eid).changes, 2); }));
      await giveLock('25 its lock', players['25']); await signed('25', players['25']);
      // entries of L
      await ask('9 claimed copy in L', 'all', await stored('9', inL({ claimed: true }))); await signed('9', players['9']);
      { const p = await player(); await ask('10 claimed copy in L, stored meanwhile', 'all', p, () => copy(p, L, { claimed: true })); await signed('10', p); }
      for (const state of ['all', 'new']) { await ask(`11, 12 unclaimed copy in L, ${state}`, state, await stored('11', inL())); await signed(`11, 12 ${state}`, players['11']); }
      await ask('13 claimed copy in L, another F', 'all', await stored('13a', inL({ claimed: true, feePreimage: rand(32) }))); await signed('13a', players['13a']);
      await ask('13 another player\'s copy in L', 'new', await stored('13b', inL({ key: rand(32) }))); await signed('13b', players['13b']);
      players['19'] = await player({ dealtInLFirst: true }); await ask('19 no entry, L dealt first', 'all', players['19']); await signed('19', players['19']);
      // locks that are no lock of R's: neither kept nor given a way back here
      const foreign = async (row, over) => { const p = await player(), [o, f] = p.locks[0], g = { ...f, ...over(p) }; if (arena) arenaLocks.set(at(o), g); else await port.put(o, g);
        refused = 'all'; [said[row], why[row]] = await handBack(seat, R, o, g); refused = null; assert.equal(seat.round.refusedLockAt(at(o)), null, row); };
      if (arena) await foreign('22 naming L', () => ({ roundId: L.rid }));
      await foreign('23 refund key of odd y', (p) => ({ refundPk: Uint8Array.from([3, ...p.entry.playerPubkey]) }));
      // the round whose key is not there yet takes the lock from its entry close on
      if (late) {
        let eid;
        const p = await stored('21', async (q) => { eid = await copy(q, late, { claimed: true }); }), [keyed] = await say(seat, `/claim-key?round=${toHex(late.rid)}`);
        assert.notEqual(keyed, 200, 'the late round has its key already');
        await ask('21 claimed copy in a round without its key yet', 'all', p);
        skipTo(Number(late.c.entryCloseMs) + 100);
        await giveLock('21 its lock', p, eid); await signed('21', p);
      }
      // L's lock doors closed, R's still open, then R's too
      await stored('8', inL(), (p) => own(p, { claimed: true })); await stored('14', inL({ claimed: true })); await stored('4', own);
      skipTo(Number(L.c.entryCloseMs) + GRACE + 100);
      assert.ok(testNow() < Number(R.c.entryCloseMs) + GRACE, 'R\'s lock doors are closed too');
      await ask('8 own entry behind a copy in L', 'new', players['8']); await giveLock('8 its lock', players['8']); await signed('8', players['8']);
      await ask('14 claimed copy in L', 'all', players['14']); await signed('14', players['14']);
      skipTo(Number(R.c.entryCloseMs) + GRACE + 100);
      await ask('4 own entry', 'new', players['4']); await signed('4', players['4']);

      assert.deepEqual(Object.keys(said).filter((row) => !/^(22|23) /.test(row) && said[row] !== 201 && String(said[row]) !== '201,201').map((row) => `${row}: ${said[row]} (${why[row]})`), []);
      assert.deepEqual([said['23 refund key of odd y'], ...(arena ? [said['22 naming L']] : [])], arena ? [409, 409] : [409]);
      // a player whose stake lock was taken after the note: it stays, and the fee lock he never handed over comes back alone
      const stays = ['1', '2', '3', '25', '8', ...(arena ? [] : ['21'])];
      assert.deepEqual(Object.keys(given).filter((row) => String(given[row]) !== (stays.includes(row) ? '409,200' : '200,200')).map((row) => `${row}: ${given[row]} (${why[`${row}, signed`]})`), []);
      assert.deepEqual([Object.keys(said).length, Object.keys(given).length], arena ? [25, 18] : [26, 19]);
      assert.match(why['1, signed'][0], /that lock stakes an entry at this signer node/);
    } finally { await R.close(); }
  });
