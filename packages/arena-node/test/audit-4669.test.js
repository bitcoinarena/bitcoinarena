// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4669 (audit wf20 d1-seat-h2h-1; P5 in the #4381 fix, the #1612 pattern again): ONE SEAT'S GET /reveals ANSWER BUYS ~3,700 ED25519 CHECKS ON AN
// HONEST SEAT'S MAIN THREAD.
// verify.js #recordHashesOf (signersNaming's tie for a head-to-head entry a seat is short of; server.js takeAcceptedEntry, looped by membersKnown
// until the result window) reads every peer's GET /reveals up to 64 KiB + 1 MiB and, for a round of version 40, runs revealProofHolds - one
// Ed25519 verify - on EVERY row naming the entry, before (and whatever) the cheap commitment check says, with no bound on how many rows of one
// entry are looked at. An entry has one reveal; one seat of the round answers that one reveal followed by thousands of copies carrying a
// well-formed signature of another key. Each copy costs a full curve check, synchronously, in one loop: the honest seat's thread is held for
// seconds per ask - its doors (reveals at a deadline, lock sets, other rounds' closes) wait.
// Safe behaviour: a peer's /reveals costs at most a bounded number of signature checks per entry (one reveal per entry), so the seat's thread is
// never held for long by one answer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomBytes, createHash } from 'node:crypto';
import { ed25519 } from '@noble/curves/ed25519.js';
import { Verifier } from '../src/verify.js';
import { testHeadToHeadGame } from './plugins/sign.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId as idOfDonationSet } from '../../arena-protocol/src/donation.js';
import { OBJECTION_WINDOW_MS } from '../../arena-protocol/src/window.js';
import { encodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { headToHeadCommit } from '../../arena-protocol/src/head-to-head.js';
import { revealProofDigest, ENTRY_PROOF_VERSION } from '../../arena-protocol/src/entry-proof.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const listen = (srv) => new Promise((r) => srv.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${srv.address().port}`)));
const sha = (s) => createHash('sha256').update(s).digest('hex');

test('wf20 d1-seat-h2h-1: one seat\'s padded GET /reveals does not hold an honest seat\'s thread with thousands of Ed25519 checks', { timeout: 120000 }, async () => {
  // a head-to-head game this seat hosts (its decide is never called here)
  const coreHash = sha('wf20-d1-seat-h2h core'), cfgHash = sha('wf20-d1-seat-h2h config');
  const G = testHeadToHeadGame({ name: 'wf20-d1-seat-h2h', core: { name: 'wf20-d1-seat-h2h', hash: coreHash, configs: new Map([[cfgHash, {}]]) } });
  const plugins = new Map([[toHex(G.gameId), G]]);
  const nodes = Array.from({ length: 7 }, () => new Uint8Array(randomBytes(32)));
  // window-fixture.js contractFor's fields (that fixture loads the Next Block package, not in this tree), as a head-to-head round of version 40
  const base = { startDeadlineTicks: 300, networkId: NETWORK_ID_REGTEST, censusConfirmations: 1, gameVerifySlots: 7, settlementSlots: 7, startTimeMs: 60500n,
    entryCloseMs: 2000n, objectionWindowMs: OBJECTION_WINDOW_MS, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID,
    stakeExpiryBlocks: 144, publicationRelays: [], donationSetId: idOfDonationSet(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000, censusRoot: new Uint8Array(32).fill(2),
    committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash', bondMinSats: 50000n, blockTicks: 600, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
    timeFloor: 30, timeCeil: 150, nodes };
  const c = { ...base, gameId: G.gameId, simCoreHash: fromHex(coreHash), configHash: fromHex(cfgHash), protocolVersion: ENTRY_PROOF_VERSION,
    stakeMsat: 0n, minScore: 2, rankNumerator: 3, rankDenominator: 4 };
  const contract = encodeRoundContract(c);
  const rid = roundIdOf(c);

  // the entry this seat is short of: a real session key, its commitment and its one signed reveal
  const session = ed25519.utils.randomSecretKey(), sessionPubkey = ed25519.getPublicKey(session);
  const eid = new Uint8Array(randomBytes(32)), salt = new Uint8Array(randomBytes(32)), move = 1;
  const entry = { roundId: rid, sessionPubkey, playerPubkey: new Uint8Array(randomBytes(32)), commit: headToHeadCommit({ roundId: rid, entryKey: sessionPubkey, move, salt }) };
  const honestProof = toHex(ed25519.sign(revealProofDigest({ roundId: rid, entryId: eid, move, salt }), session));
  // a well-formed signature (R a point, S below L) of ANOTHER key: every check of it runs the whole curve equation and fails
  const other = ed25519.utils.randomSecretKey();
  const junkProof = toHex(ed25519.sign(new Uint8Array(32), other));

  // THE HOSTILE SEAT: the true reveal first, then copies of it with the junk proof, up to the cap #recordHashesOf reads (64 KiB + 1 MiB)
  const row = (proof) => JSON.stringify({ entry: toHex(eid), move, salt: toHex(salt), proof });
  const one = row(junkProof).length + 1;
  const copies = Math.floor((65536 + 1024 * 1024 - 1024) / one);
  const body = `{"round":"${toHex(rid)}","reveals":[${[row(honestProof), ...Array(copies).fill(row(junkProof))].join(',')}]}`;
  const peer = http.createServer((req, res) => {
    if (req.url.startsWith('/reveals')) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(body); }
    res.writeHead(404); res.end();
  });
  const url = await listen(peer);

  const round = {
    get: () => ({ contract }), signerNodes: () => nodes, results: () => [], pubkey: new Uint8Array(32), canonicalTranscript: () => { throw new Error('none'); },
    revealsOf: () => [], identity: null, now: () => Date.now(), firstMarkHeld: () => false, entryVoid: () => false,
  };
  const v = new Verifier(round, { peers: [url], plugins });

  // the longest stretch the seat's thread was held while it took the answer (a 10 ms ticker's largest gap)
  let last = performance.now(), longest = 0;
  const ticker = setInterval(() => { const t = performance.now(); longest = Math.max(longest, t - last); last = t; }, 10);
  const t0 = performance.now();
  let signers;
  try { signers = await v.signersNaming(rid, eid, entry.playerPubkey, { entry }); } finally { clearInterval(ticker); peer.closeAllConnections(); peer.close(); }
  const took = performance.now() - t0;
  // one verify, for scale
  const v0 = performance.now(); for (let i = 0; i < 50; i++) ed25519.verify(fromHex(junkProof), revealProofDigest({ roundId: rid, entryId: eid, move, salt }), sessionPubkey, { zip215: false });
  const perVerify = (performance.now() - v0) / 50;
  console.log('  FACTS:', JSON.stringify({ bodyBytes: body.length, copies, perVerifyMs: +perVerify.toFixed(3), expectedChecksMs: Math.round(perVerify * copies),
    signersNamingMs: Math.round(took), longestThreadHoldMs: Math.round(longest), signers: signers ? signers.size : null }));
  assert.ok(longest < 500, `one seat's GET /reveals answer (${copies} copies of one reveal with a junk session-key signature) held this seat's thread for ${Math.round(longest)} ms in one stretch `
    + `(~${copies} Ed25519 checks at ~${perVerify.toFixed(2)} ms each, signersNaming ${Math.round(took)} ms): no bound on the rows of one entry, the signature checked before anything cheaper`);
});
