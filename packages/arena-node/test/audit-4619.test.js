// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4619 (audit wf20 c0-pat-entry-2, P5, new code of kanban #4181, version-40 market cancels): carryCancelReady reads every round seat's GET /cancels and,
// for a list its seat signed, runs goodCancel (an entry read, a decode and an Ed25519 verify) on EVERY item - the list has no cap and no
// de-duplication; and for each of up to 4096 READY marks it runs a BIP-340 verify before any check that the mark is about a cancel of an entry
// this seat holds. One seat of the round (role b) serves, within the 8 MiB a peer answer may be, its own correctly signed list naming one real
// cancel (public: any seat's GET /cancels) 25,000 times, plus 4096 junk READY marks: every honest seat then runs ~25,000 Ed25519 and ~4,096
// BIP-340 verifies synchronously on its event loop on every ready pass (close + 1 s, 3 s, 10 s, 30 s, 1 min, 3 min, then every 5 min until
// the decision instant, and once more in decideCancels) - every door of the seat (play sockets, /lock, /entry) stalls for seconds each time.
// Safe behaviour: one pass over such an answer checks each distinct (entry, seat) at most once and costs well under a second.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { carryCancelReady, goodListedCancels, BAD_CANCELS_MOST } from '../src/cancel-ready.js';
import { cancelListId } from '../../arena-protocol/src/cancel-ready.js';
import { cancelId } from '../../arena-protocol/src/order-book.js';
import { encodeEntryContract, entryId as idOfEntry } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const b32 = (x) => new Uint8Array(32).fill(x);

test('kanban #4619: one seat\'s signed GET /cancels list of one real cancel repeated, plus junk READY marks, does not cost an honest seat seconds per pass', { timeout: 120000 }, async () => {
  const rid = new Uint8Array(randomBytes(32));
  const sessionSk = ed25519.utils.randomSecretKey ? ed25519.utils.randomSecretKey() : new Uint8Array(randomBytes(32));
  const e = { roundId: rid, playerPubkey: b32(0x51), sessionPubkey: ed25519.getPublicKey(sessionSk), stakeCommitment: b32(0x70), stakeMsat: 100000n,
    feeMsat: 0n, donationMsat: 0n, joinTick: 0, worldSecret: b32(0), vssSharesRef: b32(0x80),
    stakePoint: Uint8Array.from([2, ...b32(0x90)]), feePreimage: b32(0), stakeLockOutpoint: { txid: b32(0xa0), outIdx: 0n },
    feeLockOutpoint: { txid: b32(0), outIdx: 0n }, claimKeyAttestationRef: b32(0), pick: 0 };
  const raw = encodeEntryContract(e), eid = idOfEntry(e);
  const cancelSig = ed25519.sign(cancelId({ roundId: rid, entryId: eid }), sessionSk);   // the player's real cancel, public at every seat's GET /cancels
  const meSk = new Uint8Array(randomBytes(32)), badSk = new Uint8Array(randomBytes(32));
  const me = schnorr.getPublicKey(meSk), bad = schnorr.getPublicKey(badSk);
  const honest = [1, 2, 3, 4, 5].map(() => schnorr.getPublicKey(new Uint8Array(randomBytes(32))));
  let entryReads = 0;
  const round = {
    pubkey: me, identity: { secret: meSk },
    signerNodes: () => [me, bad, ...honest],
    entry: (id) => { entryReads++; return toHex(id) === toHex(eid) ? raw : null; },
    cancelsOf: () => [], provisionalCancelsOf: () => [], cancelReadyMarks: () => [], putCancelReady: () => true,
  };
  // the bad seat's answer: its own list (signed by its own node key, as an honest list is) naming the one real cancel N times, and 4096 junk marks
  const N = 25000;
  const items = Array.from({ length: N }, () => ({ entryId: eid, signature: cancelSig, provisional: true }));
  const listSig = schnorr.sign(cancelListId(rid, items), badSk);
  const hex = (n) => toHex(new Uint8Array(randomBytes(n)));
  const body = JSON.stringify({ round: toHex(rid), seat: toHex(bad), listSig: toHex(listSig),
    cancels: items.map(() => ({ entry: toHex(eid), signature: toHex(cancelSig), provisional: true })),
    ready: Array.from({ length: 4096 }, () => ({ entry: hex(32), signature: hex(64), seat: toHex(honest[0]), readySig: hex(64) })) });
  assert.ok(body.length < 8 * 1024 * 1024, `setup: the answer fits a peer read (${body.length} bytes)`);
  const fetcher = async () => new Response(body, { status: 200, headers: { 'content-type': 'application/json' } });
  const t0 = Date.now();
  const { units } = await carryCancelReady({ round, roundIdBytes: rid, peers: ['http://bad.example'], fetcher });
  const ms = Date.now() - t0;
  const u = units.get(toHex(eid));
  console.log('  FACTS audit-4619:', JSON.stringify({ bytes: body.length, items: N, junkMarks: 4096, passMs: ms, entryReads, listsCounted: u ? u.lists.size : 0 }));
  assert.ok(u && u.lists.has(toHex(bad)), 'setup: the bad seat\'s list counted (it is a real, signed list)');
  assert.ok(entryReads <= 16, `one seat's list made this seat check ${entryReads} cancel items (an entry read and an Ed25519 verify each) for one cancel`);
  assert.ok(ms < 1500, `one ready pass over one seat's answer took ${ms} ms of synchronous signature checks on the seat's event loop`);
});

// kanban #6489, #6227: a list naming one real entry with another bad signature per item, and a list with a field that is not text
test('kanban #6489/#6227: bad signatures and unreadable fields in one seat\'s GET /cancels cost little and stop nothing', { timeout: 120000 }, async () => {
  const rid = new Uint8Array(randomBytes(32));
  const sessionSk = new Uint8Array(randomBytes(32));
  const e = { roundId: rid, playerPubkey: b32(0x51), sessionPubkey: ed25519.getPublicKey(sessionSk), stakeCommitment: b32(0x70), stakeMsat: 100000n,
    feeMsat: 0n, donationMsat: 0n, joinTick: 0, worldSecret: b32(0), vssSharesRef: b32(0x80),
    stakePoint: Uint8Array.from([2, ...b32(0x90)]), feePreimage: b32(0), stakeLockOutpoint: { txid: b32(0xa0), outIdx: 0n },
    feeLockOutpoint: { txid: b32(0), outIdx: 0n }, claimKeyAttestationRef: b32(0), pick: 0 };
  const raw = encodeEntryContract(e), eid = idOfEntry(e);
  const cancelSig = ed25519.sign(cancelId({ roundId: rid, entryId: eid }), sessionSk);
  const meSk = new Uint8Array(randomBytes(32)), badSk = new Uint8Array(randomBytes(32)), otherSk = new Uint8Array(randomBytes(32));
  const me = schnorr.getPublicKey(meSk), bad = schnorr.getPublicKey(badSk), other = schnorr.getPublicKey(otherSk);
  let entryReads = 0;
  const round = {
    pubkey: me, identity: { secret: meSk },
    signerNodes: () => [me, bad, other], cancelled: () => false,
    entry: (id) => { entryReads++; return toHex(id) === toHex(eid) ? raw : null; },
    cancelsOf: () => [], provisionalCancelsOf: () => [], cancelReadyMarks: () => [], putCancelReady: () => true,
  };
  const answer = (sk, items) => JSON.stringify({ round: toHex(rid), seat: toHex(schnorr.getPublicKey(sk)), listSig: toHex(schnorr.sign(cancelListId(rid, items), sk)),
    cancels: items.map((i) => ({ entry: toHex(i.entryId), signature: toHex(i.signature) })), ready: [] });
  const bySeat = (bodies) => async (url) => new Response(bodies[new URL(url).hostname], { status: 200, headers: { 'content-type': 'application/json' } });
  const pass = (bodies) => carryCancelReady({ round, roundIdBytes: rid, peers: Object.keys(bodies).map((h) => `http://${h}`), fetcher: bySeat(bodies) });
  const real = { entryId: eid, signature: cancelSig };

  // 3000 items of the real entry, each with another bad signature: the rest of that list is not read
  const wrong = Array.from({ length: 3000 }, () => ({ entryId: eid, signature: new Uint8Array(randomBytes(64)) }));
  const a = await pass({ 'bad.example': answer(badSk, wrong), 'other.example': answer(otherSk, [real]) });
  assert.ok(entryReads <= BAD_CANCELS_MOST + 2, `${entryReads} items of one bad list were checked`);
  assert.deepEqual([...a.units.get(toHex(eid)).lists], [toHex(other)], 'the honest seat\'s list counts');

  // an honest list naming many entries this seat does not hold is read to its end
  const unknown = Array.from({ length: 2 * BAD_CANCELS_MOST }, () => ({ entryId: new Uint8Array(randomBytes(32)), signature: new Uint8Array(randomBytes(64)) }));
  const b = await pass({ 'other.example': answer(otherSk, [...unknown, real]) });
  assert.deepEqual([...b.units.get(toHex(eid)).lists], [toHex(other)], 'the real cancel after them counts');

  // a field wrapped in a list, a seat or a signature that is no text: that answer's word is left out, the pass goes on
  const junk = [JSON.stringify({ seat: toHex(bad), listSig: '00'.repeat(64), cancels: [{ entry: [toHex(eid)], signature: toHex(cancelSig) }], ready: [] }),
    JSON.stringify({ seat: { toString: 1 }, listSig: { valueOf: 1 }, cancels: [], ready: [{ seat: { toString: 1 }, entry: [toHex(eid)] }, null] })];
  for (const body of junk) {
    const c = await pass({ 'bad.example': body, 'other.example': answer(otherSk, [real]) });
    assert.deepEqual([...c.units.get(toHex(eid)).lists], [toHex(other)]);
  }

  // the same items before the entry close (settlement.js #carryCancels): only what stands is taken
  const listed = [{ entry: [toHex(eid)], signature: toHex(cancelSig) }, null, { entry: toHex(eid), signature: toHex(cancelSig) }];
  assert.deepEqual((await goodListedCancels(round, rid, listed)).map((x) => toHex(x.entryId)), [toHex(eid)]);
  entryReads = 0;
  assert.deepEqual(await goodListedCancels(round, rid, wrong.map((x) => ({ entry: toHex(x.entryId), signature: toHex(x.signature) }))), []);
  assert.equal(entryReads, BAD_CANCELS_MOST);
});
