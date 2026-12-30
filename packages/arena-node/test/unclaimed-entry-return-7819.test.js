// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE LOCK OF AN ENTRY NOBODY PROVED IS THE PLAYER'S (kanban #7819). An entry carries no signature of its player, so anybody can post a copy that names his lock
// and make that copy's return due at once: cancel it, or post a plain pick into an order book. A return shuts the lock out of every entry, so a seat begins it
// without the player's signature only for an entry it holds staked and claimed (lock-claim.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { lockRound, lockAndPlay } from './lock-round-fixture.js';
import { rand, b32, wait, LOSER } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { at, heldBackPort, arenaFields, post, enter, keyPair, returnSig, askBack } from './refused-lock-fixture.js';
import { lockFieldsToJson } from '../../arena-protocol/src/stake-lock.js';
import { toHex, sha256 } from '../../arena-protocol/src/hash.js';
import { lockClaimDigest } from '../../arena-protocol/src/lock-claim.js';
import { entryId } from '../../arena-protocol/src/contracts.js';
import { cancelId, YES, NO } from '../../arena-protocol/src/order-book.js';
import { fallbackAfterFor, LOCK_STALL_BLOCKS } from '../../arena-protocol/src/arena-lock.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { marketExpiryBlocks } from '../../arena-protocol/src/lock-expiry.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { UPDOWN, UPDOWN_TERMS, UPDOWN_PERIOD_MS } from './plugins/updown/index.js';

const js = (f) => JSON.stringify(lockFieldsToJson(f)), STAKE = 0, FEE = 1, KIND = ['stake', 'fee'];

/** Two seats' open market, and what a player and a stranger do at its doors. `book()` makes it an order book: two orders matched in a certified batch. */
async function market(protocolVersion) {
  const { port, arenaLocks, hold } = heldBackPort(), set = TEST_DONATION_SET_KEYS_REGTEST, period = Number(UPDOWN_PERIOD_MS), arena = protocolVersion === 40;
  const w = await lockRound({ port, stakeMsat: 10_000_000n, endMs: testNow() + 1800000, alignCloseMs: period, stakeExpiryFor: (c) => marketExpiryBlocks(c, UPDOWN_TERMS).blocks,
    serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [set], orderBatchTimer: false },
    round: { protocolVersion, ...(arena ? { marketKind: 'pool' } : {}), gameId: UPDOWN.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(set.recipients), entryCloseMs: 900000n } });
  skipTo(Math.max(Number(w.c.committeeTimeMs), Number(w.c.entryCloseMs) - period) + 100);
  const all = async (path, body, to = w.nodes) => { const got = await Promise.all(to.map((d) => post(d, path, body))); assert.deepEqual(got.map(([s]) => s <= 201), got.map(() => true), `${path}: ${got.join('\n')}`); };
  /** A player whose locks are made and whose handout is at the seats; no entry yet. */
  const player = async (more = {}) => {
    const { key, secret } = keyPair(), p = await lockAndPlay(w, { ...LOSER, name: 'p', key, worldSecret: b32(0) }, { noMarks: true, pick: YES, unreached: [0, 1], ...more });
    const fee = { ...p.fields, paymentImage: { kind: 'hash', bytes: sha256(p.entry.feePreimage) }, amountMsat: p.entry.feeMsat };
    p.secret = secret;
    p.locks = [[p.outpoint, p.fields], [p.feeOutpoint, fee]].map(([outpoint, f]) => ({ outpoint, fields: arena ? { ...arenaFields(w, f), fallbackAfter: fallbackAfterFor(f.expiration, LOCK_STALL_BLOCKS.regtest, w.c.stakeExpiryBlocks) } : f }));
    if (arena) for (const l of p.locks) arenaLocks.set(at(l.outpoint), l.fields);
    await all('/handout', p.handoutBytes);
    return p;
  };
  const enterAll = async (entry, session) => { const got = await Promise.all(w.nodes.map((d) => enter(d, entry, session))); assert.deepEqual(got.map(([s]) => s <= 201), [true, true], got.join('\n')); };
  const give = async (p, which, eid = p.eid) => all(`/${which === STAKE ? 'lock' : 'fee-lock'}?entry=${toHex(eid)}`, js(p.locks[which].fields));
  const claim = (p, to) => all(`/lock-claim?entry=${toHex(p.eid)}`, schnorr.sign(lockClaimDigest(p.eid), p.preimage), to);
  const cancel = (eid, session) => all(`/cancel?entry=${toHex(eid)}`, ed25519.sign(cancelId({ roundId: w.rid, entryId: eid }), session));
  /** The player's entry under a stranger's session key, with the player's stake lock handed for it, and his fee lock where the stranger knows its secret. */
  const copy = async (p, { fee = false, entry = p.entry } = {}) => {
    const session = ed25519.utils.randomSecretKey(), copied = { ...entry, sessionPubkey: ed25519.getPublicKey(session), ...(fee ? {} : { feeLockOutpoint: { txid: rand(32), outIdx: 0n } }) }, eid = entryId(copied);
    await enterAll(copied, session); await give(p, STAKE, eid); if (fee) await give(p, FEE, eid);
    assert.ok(w.nodes.every((d) => d.round.stakeLock(eid)), 'setup: the copy holds the player\'s stake lock');
    return { eid, session };
  };
  const plays = async (p) => { await enterAll(p.entry, p.session); await claim(p); await give(p, STAKE); await give(p, FEE); assert.ok(w.nodes.every((d) => d.round.stakeSeen(p.eid)), 'the player\'s own entry is not counted'); };
  const begun = (p, which = STAKE) => w.nodes.filter((d) => (d.round.lockFate(at(p.locks[which].outpoint)) || {}).state === 'RETURNING').length;
  const book = async () => {
    for (const d of w.nodes) d.orderBook.intervalMs = 500;
    for (const [n, pick] of [[1, YES], [2, NO]]) { const o = await player({ pick, order: { price: 50000n } }); await plays(o); }
    const k = Math.floor(testNow() / 500); while (testNow() < (k + 1) * 500 + 20) await wait(5);
    const got = await w.nodes.find((d) => d.orderBook.leads(w.rid, k)).orderBook.lead(w.rid, k); assert.equal(got.certified, true, got.why);
  };
  /** Anybody asks for the return of the locks under that entry, at every seat, with no signature and with another key's. */
  const strangersAsk = async (p, eid, kinds) => { for (const which of kinds) for (const sig of [null, returnSig(w, eid, p.locks[which], keyPair().secret)]) for (const d of w.nodes) {
    const [status, text] = await askBack(d, w, eid, sig, KIND[which]); assert.deepEqual([status, begun(p, which)], [403, 0], `${KIND[which]}: ${text}`); } };
  const ask = (p, which, { eid = p.eid, signed = true, d = w.a, of = p.locks[which] } = {}) => askBack(d, w, eid, signed ? returnSig(w, eid, of, p.secret) : null, KIND[which]);
  return { w, hold, player, enterAll, give, claim, cancel, copy, plays, begun, book, strangersAsk, ask };
}

for (const [form, protocol] of [['stock', 39], ['Arena', 40]]) test(`${form} locks: a stranger's cancelled or voided copy of an entry gives back nothing on a stranger's ask, and the player's entry takes his lock`, { timeout: 120000 }, async () => {
  const m = await market(protocol);
  try {
    { const p = await m.player(), c = await m.copy(p); await m.cancel(c.eid, c.session); await m.strangersAsk(p, c.eid, [STAKE]); await m.plays(p); }
    // a copy with both locks, cancelled: neither goes back on a stranger's ask, both on the player's
    { const p = await m.player(), c = await m.copy(p, { fee: true }); await m.cancel(c.eid, c.session); await m.strangersAsk(p, c.eid, [STAKE, FEE]);
      for (const which of [STAKE, FEE]) { const [status, text] = await m.ask(p, which, { eid: c.eid }); assert.equal(status, 200, text); } }
    // VOID, at seats the player's entry has not reached
    { const p = await m.player(), c = await m.copy(p); for (const d of m.w.nodes) d.lockSets.lockOut = async () => 'test: the round is VOID with no certificate';
      await m.strangersAsk(p, c.eid, [STAKE]); const [status, text] = await m.ask(p, STAKE, { eid: c.eid }); assert.equal(status, 200, text); }
  } finally { await m.w.close(); }
});

// below protocol 40 a certified batch makes the round a book, and a plain pick from before it is no entry any more; from 40 the round names its kind at once
test('stock locks: a stranger\'s plain pick with the player\'s stake lock, in a round that is an order book, gives back nothing on a stranger\'s ask, and the player\'s order takes his lock', { timeout: 120000 }, async () => {
  const m = await market(39);
  try {
    const p = await m.player({ order: { price: 40000n } }), { limitPrice: _l, orderExpiryMs: _o, ...plain } = p.entry, c = await m.copy(p, { entry: plain });
    await m.book();
    assert.ok(m.w.nodes.every((d) => d.orderBook.standing(m.w.rid, c.eid).wrongType), 'setup: the plain pick is no entry of the book');
    await m.strangersAsk(p, c.eid, [STAKE]); await m.plays(p);
  } finally { await m.w.close(); }
});

for (const [form, protocol] of [['stock', 39], ['Arena', 40]]) test(`${form} locks: an entry's cancelled order comes back with the claim alone, or on its player's signature where a seat holds no claim; the signature opens nothing else`, { timeout: 120000 }, async () => {
  const m = await market(protocol), { w } = m;
  try {
    { const p = await m.player(); await m.plays(p); await m.cancel(p.eid, p.session);
      for (const which of [STAKE, FEE]) { const [status, text] = await m.ask(p, which, { signed: false }); assert.equal(status, 200, text); } }
    const unclaimed = async () => { const p = await m.player(); await m.enterAll(p.entry, p.session); await m.give(p, STAKE); await m.give(p, FEE); return p; };
    const p = await unclaimed(), q = await unclaimed();
    // while the entry is in the round his own signature gives nothing back
    for (const which of [STAKE, FEE]) { const [status, text] = await m.ask(p, which); assert.notEqual(status, 200, text); assert.equal(m.begun(p, which), 0); }
    await m.cancel(p.eid, p.session); await m.strangersAsk(p, p.eid, [STAKE, FEE]);
    for (const which of [STAKE, FEE]) { const [status, text] = await m.ask(p, which); assert.equal(status, 200, text); assert.equal(m.begun(p, which), 2); }
    // the signatures that left the page, shown again by anybody: no other entry's lock, and not the other lock
    await m.cancel(q.eid, q.session);
    for (const which of [STAKE, FEE]) for (const sig of [returnSig(w, p.eid, p.locks[which], p.secret), returnSig(w, q.eid, q.locks[1 - which], q.secret)]) assert.equal((await askBack(w.a, w, q.eid, sig, KIND[which]))[0], 403);
    assert.deepEqual([m.begun(q, STAKE), m.begun(q, FEE)], [0, 0]);
  } finally { await w.close(); }
});

test('the claim at one seat of two: a stranger\'s ask begins no return, and the player\'s goes on to the other seat, also while a stranger\'s runs', { timeout: 120000 }, async () => {
  const m = await market(39), { w } = m;
  try {
    const p = await m.player(); await m.enterAll(p.entry, p.session); await m.give(p, STAKE); await m.give(p, FEE); await m.claim(p, [w.a]); await m.cancel(p.eid, p.session);
    for (const d of w.nodes) { const [status, text] = await m.ask(p, STAKE, { signed: false, d }); assert.notEqual(status, 200, text); }
    assert.equal(m.begun(p), 0);
    const read = w.port.contractId.bind(w.port); let go, came; const opened = new Promise((ok) => { go = ok; }), asked = new Promise((ok) => { came = ok; });
    w.port.contractId = async (f) => { came(); await opened; return read(f); };
    const stranger = m.ask(p, STAKE, { signed: false }); await asked;
    const mine = m.ask(p, STAKE); await wait(50); go();
    assert.notEqual((await stranger)[0], 200); const [status, text] = await mine; assert.equal(status, 200, text);
  } finally { await w.close(); }
});
