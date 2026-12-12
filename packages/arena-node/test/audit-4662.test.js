// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4662 (audit wf20 c1-pat-play-1, P5 / P4, new code of #4321 / ruling #4400 B): ONE SEAT'S GET /checkpoints ANSWER BUYS ONE ED25519 VERIFY PER PADDED COPY,
// ON THE SEAT'S THREAD, AT EVERY CLOSE AND RETRY OF EVERY ENTRY.
//
// verify.js #lowestCopies (824cac1e7) pulls each peer's GET /checkpoints before a run is signed and hands EVERY 231-byte record that differs
// from this seat's own bytes to round.offerMarkCopy, which decodes it, reads the stored mark at its tick and - the ids being equal - runs a
// strict Ed25519 verify under the session key, synchronously, before it asks whether the copy is lower or whether this seat has signed. One
// committee seat pads its answer up to the cap (marks held + PEER_MARKS_AHEAD = 1024 records) with copies of one real mark under made-up
// signatures (the real R, a made-up S < L: a full verify, never a cheap decode refusal). Nothing is remembered, so every close and every
// retry of every entry pays again. #forkFromPeers reads the same answer and skips such a copy before any verify (same id: "the same mark").
//
// SAFE: one peer's copies of a mark this seat already holds cost at most one session-key verify per mark id held - padding one answer with
// a thousand junk-signed copies of one mark does not reach offerMarkCopy's verify a thousand times on one close.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { ed25519 } from '@noble/curves/ed25519.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { Verifier } from '../src/verify.js';
import { encodeRoundContract, encodeEntryContract, decodeEntryContract } from '../../arena-protocol/src/contracts.js';
import { encodeCheckpoint, checkpointId, NO_PREVIOUS, joinSigned, SIGNED_CHECKPOINT_BYTES } from '../../arena-protocol/src/checkpoint.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId as idOfDonationSet } from '../../arena-protocol/src/donation.js';
import { entryFeeMsat } from '../../arena-protocol/src/fee.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const session = ed25519.utils.randomSecretKey();
const sessionPubkey = ed25519.getPublicKey(session);
const seatSecrets = Array.from({ length: 7 }, () => schnorr.utils.randomSecretKey());
const seatKeys = seatSecrets.map((s) => schnorr.getPublicKey(s));

const contract = {
  networkId: NETWORK_ID_REGTEST, configHash: b32(0x31), censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7, gameId: b32(0x32), simCoreHash: b32(0x33),
  startTimeMs: 60500n, entryCloseMs: 2000n, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT',
  federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'], donationSetId: idOfDonationSet(TEST_DONATION_SET_REGTEST.recipients),
  censusHeight: 900000, censusRoot: b32(2), committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash',
  stakeMsat: 100000n, bondMinSats: 50000n, blockTicks: 9000,
  exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
  timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4,
  nodes: seatKeys,
};
const rid = b32(0x71), eid = b32(0x72);
const entry = {
  roundId: rid, playerPubkey: b32(5), sessionPubkey,
  stakeCommitment: b32(7), stakeMsat: 100000n, feeMsat: entryFeeMsat(100000n), donationMsat: 0n, joinTick: 0, worldSecret: b32(0x5e), vssSharesRef: new Uint8Array(32), stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32), stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, claimKeyAttestationRef: new Uint8Array(32),
};

test('audit-4662: one peer\'s padded /checkpoints answer does not buy ~1000 session-key verifies per close', async () => {
  // THIS SEAT'S STORE: the round, the entry and the player's one real (first) mark
  const real = new Round(openStore(), () => 1234, { plugins: [] });
  real.db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, ?, ?)').run(rid, encodeRoundContract(contract), 'CLOSED', 1);
  real.db.prepare('INSERT INTO entries (entry_id, round_id, contract, joined_ms) VALUES (?, ?, ?, ?)').run(eid, rid, encodeEntryContract(entry), 1);
  assert.equal(Buffer.from(decodeEntryContract(new Uint8Array(real.db.prepare('SELECT contract FROM entries').get().contract)).sessionPubkey).toString('hex'),
    Buffer.from(sessionPubkey).toString('hex'));
  const mark = { roundId: rid, entryId: eid, tick: 60, stateHash: b32(60), inputChainHash: b32(0x61), previousHash: NO_PREVIOUS };
  const id = checkpointId(mark);
  const sig = ed25519.sign(id, session);
  const markBytes = joinSigned(encodeCheckpoint(mark), sig);
  real.db.prepare('INSERT INTO checkpoints (round_id, entry_id, tick, checkpoint_id, bytes, received_ms) VALUES (?, ?, ?, ?, ?, ?)').run(rid, eid, 60, id, markBytes, 1);

  // ONE COMMITTEE PEER: its /checkpoints answer is the real mark, then 1000 copies of it under made-up signatures (real R, made-up S < L)
  const pad = [];
  for (let i = 0; i < 1000; i++) {
    const c = Buffer.from(markBytes);
    const s = c.subarray(SIGNED_CHECKPOINT_BYTES - 32);
    for (let j = 0; j < 31; j++) s[j] = (i * 7 + j * 13 + 1) & 0xff;
    s[31] = 0x01;
    pad.push(c);
  }
  const answer = Buffer.concat([Buffer.from(markBytes), ...pad]);
  let pulled = 0;
  const evil = createServer((req, res) => {
    if (req.url.startsWith('/checkpoints')) pulled++;
    if (req.url.startsWith('/checkpoints')) { res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': answer.length }); return res.end(answer); }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => evil.listen(0, '127.0.0.1', r));

  // THE VERIFIER OVER THIS STORE, its round reads stubbed only where the close needs a game this test does not host
  let offered = 0, spentMs = 0;
  const stub = new Proxy(real, {
    get(t, k) {
      if (k === 'offerMarkCopy') return (bytes) => { offered++; const t0 = performance.now(); try { return t.offerMarkCopy(bytes); } finally { spentMs += performance.now() - t0; } };
      if (k === 'hasResult') return () => false;
      if (k === 'objected') return () => false;
      if (k === 'transcript') return () => null;
      const v = Reflect.get(t, k);
      return typeof v === 'function' ? v.bind(t) : v;
    },
  });
  const verifier = new Verifier(stub, {
    randomnessFor: () => ({ hash: b32(0x9b), height: 900001, timeMs: 900n }),
    pool: { submit: async () => ({ ok: true, outcome: 'DELIVERED', score: 1, ticks: 61 }) },
    peers: [`http://127.0.0.1:${evil.address().port}`],
  });
  try {
    const work = verifier.retry(rid, eid);
    assert.ok(work, 'the close ran');
    await Promise.race([work.catch(() => null), new Promise((r) => setTimeout(r, 20000))]);
    console.log('  FACTS:', JSON.stringify({ marksHeld: 1, copiesOfferedToVerify: offered, msOnSeatThread: Math.round(spentMs) }));
    assert.ok(pulled > 0, 'the close pulled the peer\'s copies (#lowestCopies ran)');
    assert.ok(offered <= 1,
      `one peer's padded GET /checkpoints made the seat run ${offered} session-key verifies of made-up copies of the one mark it holds on one close `
      + `(${Math.round(spentMs)} ms on the seat's thread) - again on every close and retry of every entry`);
  } finally {
    evil.closeAllConnections(); evil.close();
  }
});
