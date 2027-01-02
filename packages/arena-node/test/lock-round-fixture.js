// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A PAYING FEDERATION ROUND ON TWO SIGNER NODES AND A FAKE LOCK PORT, PLAYED TO ITS CLOSE (moved out of
// lock-settlement.test.js so the winnings test drives the very same round): `lockRound` stands it, `lockAndPlay`
// locks a player's stake and fee and plays their run, `closeRound`, `standing` and `untilSettled` watch it settle.
import { entryProofDigest, ENTRY_PROOF_HEADER } from '../../arena-protocol/src/entry-proof.js';
import { headToHeadCommit } from '../../arena-protocol/src/head-to-head.js';
import { CLOCK } from './block-clock.js';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { lockClaimDigest } from '../../arena-protocol/src/lock-claim.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { openStore } from '../src/store.js';
import { serve, STAKE_LOCK_HEADER } from '../src/server.js';
import { feldmanGroup, tweakPoint } from '../src/curve.js';
import { assumeAssigned } from './assignment.js';
import { lockPort, bondedChainSlot, bondedChainFor } from './lock-fixture.js';
import { askerOrder } from '../src/payout.js';
import { testInvoice } from './bolt11-fixture.js';
import { testNow, skipTo, clockByTurns } from './test-clock.js';
import { DKG_VOID_BEFORE_ENTRY_CLOSE_MS, DKG_DEADLINE_AFTER_SEATING_MS, attemptClockRules } from '../src/dkg-attempts.js';
import { roundEndMs } from '../../arena-protocol/src/first-mark.js';
import { MIN_ENTRY_WINDOW_MS, bindsHandout } from '../../arena-protocol/src/constants.js';
// the claim key's lead before a paying round's entry close (ruling #4055 (5): 30 s) and 30 s for the members' runs themselves - seven members'
// runs took over 10 s in a full parallel run (load 39 on the test machine, h2h-lock-set-2561); and 30 s before its DKG deadline, as a live round
// has them: with the deadline at once, two of three seats formed the key before the third had dealt, and it never got a share (kanban #8401)
const KEY_LEAD_MS = DKG_VOID_BEFORE_ENTRY_CLOSE_MS + 30000 + DKG_DEADLINE_AFTER_SEATING_MS;
// the most a future round starts after its entry close: for a key still to be made, its DKG deadline (start - 90 s) is then 60 s before the close
const START_AFTER_CLOSE_MS = 30000;
// the least time a later round whose key is already held keeps from now to its entry close (kanban #5829); 20 s keeps three back-to-back
// head-to-head closes inside MATCH_CONTINUE_MS (60 s)
const HELD_CLOSE_LEAD_MS = 20000;
import { resultFinality } from '../src/finality.js';
import { FINAL, PROVISIONALLY_FINAL } from '../../arena-protocol/src/objection.js';
import { verifiedFinal } from '../src/verdict.js';
import { windowsOf } from '../../arena-protocol/src/window.js';
import { claimLocks, b32, rand, RANDOMNESS, STAKE, WINDOW_MS, GENESIS_HASH, wordsAt, playFor, warmPlay, contractFor, presentDay, say, secretScalar, opts, wait } from './window-fixture.js';
import { encodeRoundContract, roundId, encodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { dealHandout, encodeHandout, handoutId } from '../../arena-protocol/src/handout.js';
import { FIELD, scalarFrom32 } from '../../arena-protocol/src/shares.js';
import { claimKeyRefFor } from '../tools/entry-locks.mjs';
import { encodeInputBatch, signedBatchOf, batchId } from '../../arena-protocol/src/batch.js';
import { encodeCheckpoint, checkpointId, joinSigned, NO_PREVIOUS } from '../../arena-protocol/src/checkpoint.js';
import { SIGNED_RECEIPT_BYTES } from '../../arena-protocol/src/receipt.js';
import { init, step, submitSample } from '../../nextblock/src/sim.js';
import { loaded, bedFrom } from './window-fixture.js';
import { hash as stateHash } from '../../nextblock/src/state.js';
import { seedWordForEntry } from '../../arena-protocol/src/seed.js';
import { netStakeMsat } from '../../arena-protocol/src/payout.js';
import { entryFeeMsat, entryFeeBpsOf } from '../../arena-protocol/src/fee.js';
import { pluginForRound } from '../src/plugins.js';
import { refundKeyOf, lockFieldsToJson } from '../../arena-protocol/src/stake-lock.js';
import { toHex, sha256 } from '../../arena-protocol/src/hash.js';
import { proposalDigest } from '../src/order-batch.js';
import { receiptsNeeded } from '../../arena-protocol/src/threshold.js';
import { HOSTED } from './plugins/hosted.js';
import { splitDonation, donationSetPaysKeys } from '../../arena-protocol/src/donation.js';
import { donationContractFields } from '../src/stake-lock-signer-node.js';
import { paysReserves, entryPaysReserves, entryFeeBpsForRound, roundSplit } from '../../arena-protocol/src/reserves.js';

// A WINNER NAMES A LIGHTNING ADDRESS (ruled 2026-09-23: only a qualifier who named one is paid; the others' shares
// are pooled over those who did). `lnurl` is that address: it answers LUD-16/LUD-06 with real-format invoices whose
// preimages it hands the fake port's gateway - or lies about the amount or the description hash, when told to.
export const ADDRESS = 'winner@pay.example';
export const METADATA = JSON.stringify([['text/plain', 'a BLWP winning']]);
export function lnurl(port, { lieAmount = false, lieHash = false } = {}) {
  const issued = [];
  // `box.donationDown`: the donation recipients do not answer (nothing listening), until a test sets it false
  const box = { issued, donationDown: false };
  const fetchLike = async (url) => {
    const u = new URL(url);
    if (box.donationDown && u.pathname.startsWith('/lnurlp/')) throw new Error(`connect ECONNREFUSED ${u.host}`);
    // AND THE DONATION SET'S RECIPIENTS (a walk-away's 25%, RULED 2026-09-30): their LNURLs name /lnurlp/<name>.
    if (u.pathname.startsWith('/.well-known/lnurlp/') || u.pathname.startsWith('/lnurlp/'))
      return { json: async () => ({ tag: 'payRequest', callback: `https://${u.host}/cb`, metadata: METADATA, minSendable: 1000, maxSendable: 100000000000 }) };
    if (u.pathname === '/cb') {
      const amountMsat = BigInt(u.searchParams.get('amount'));
      const preimage = new Uint8Array(32).map(() => Math.floor(Math.random() * 256));
      const paymentHash = sha256(preimage);
      const invoice = testInvoice({ amountMsat: lieAmount ? amountMsat + 1n : amountMsat, paymentHash,
        descriptionHash: lieHash ? sha256(new TextEncoder().encode('another metadata')) : sha256(new TextEncoder().encode(METADATA)) });
      port.preimages.set(toHex(paymentHash), preimage);
      issued.push({ host: u.host, amountMsat, paymentHash: toHex(paymentHash), invoice });
      return { json: async () => ({ pr: invoice, routes: [] }) };
    }
    throw new Error(`no such LNURL path ${u.pathname}`);
  };
  box.fetchLike = fetchLike;
  return box;
}

/** The address, signed by the entry's session key, POSTed to every signer node in `daemons`. */
export async function nameAddress(daemons, played, address = ADDRESS) {
  const signed = new TextEncoder().encode(address);
  const sig = ed25519.sign(signed, played.session);
  for (const d of daemons) {
    const r = await fetch(`http://127.0.0.1:${d.port}/payout-address?entry=${toHex(played.eid)}`,
      { method: 'POST', body: Buffer.concat([Buffer.from(signed), Buffer.from(sig)]) });
    assert.equal(r.status, 201, await r.text());
  }
}

export const curve = { ...feldmanGroup, tweakPoint };

// `n`: THE ROUND'S SIGNER NODES - 2 (a 2-of-2), or 7 (5 of 7, receiptsNeeded); `a` and `b` are the first two.
// `round`: fields of the round's contract over the fixture's (another game's id, core, config and run length).
// `alignCloseMs`: the round shifted forward so its entry close lands on that period's grid (a market's own clock), `closeResidueMs` after it;
// `stakeExpiryFor(contract)`: the round's own lock span (lock-expiry.js), from its final times
export async function lockRound({ minScore = 1, stakeMsat = STAKE, port = lockPort(), serveOpts = {}, n = 2, endMs = testNow() + 3000, round = {}, alignCloseMs = null, closeResidueMs = 0, stakeExpiryFor = null, leadMs = null, serves = null, startBeforeCloseMs = null } = {}) {
  const address = lnurl(port);
  // A CHAIN THAT BONDS THE ROUND'S TWO SIGNER NODES (RULED 2026-09-25: a paying round opens only on a node that reads the
  // chain). Both signer nodes are running daemons, so the round's claim key is their own live DKG, as before.
  const slot = bondedChainSlot(port);
  // `serves`: the serve() of each seat, for a round whose seats run different trees (kanban #7199)
  const mk = (i) => (serves ? serves[i] : serve)(openStore(':memory:'), { plugins: HOSTED, port: 0, seatedGatewaysGiven: slot.port.seatedGateways ? () => slot.port.seatedGateways() : null, payoutFeeMaxGiven: slot.port.payoutFeeMax ? () => slot.port.payoutFeeMax() : null, ...opts, stakeLocks: slot.port, poolCurve: curve, finality: { everyMs: 100 },
    chainFor: slot.chainFor, randomnessFor: slot.randomnessFor, lnurlFetch: address.fetchLike, ...serveOpts });
  // THE CHAIN §13A'S WINDOWS ARE READ FROM (RULED 2026-09-24): one block clock both signer nodes read.
  const nodes = [];
  const close = async () => { let err; for (const d of nodes) try { await d.close(); } catch (e) { err ??= e; } if (err) throw err; };
  // THE ROUND'S TIMES COUNT FROM THE NODES STANDING, NOT FROM THE CALL (kanban #3071): a caller's `endMs` is "now + its lead", and
  // since 38abec6c5 (#2688) every node starts its own sandboxed cores - seven of them take 6-7 s on an idle machine and far more in a
  // full parallel run, which ate a 4 s or even a 40 s lead and closed the entries before the first handout. The time the nodes took
  // to start is added to `endMs` of a round of more than two nodes; the round's own times (w.c) and `w.endMs` are the ones to skip to.
  // A 2-of-2 round keeps the caller's end; `countsFrom` below covers a slow start. Tests that stand two such rounds on one clock
  // (hosted-apps) settle the second inside the first's window only at the old times.
  // `leadMs` counts the end from the nodes standing at any size, for a test whose entries must still be open however slow they start (kanban #7025).
  const booting = testNow();
  // kanban #3919, #5132: a round that fails to open closes its nodes, or their servers hold the test file open
  try {
    for (let i = 0; i < n; i++) { const d = await mk(i); d.round.chainView = CLOCK.chainView(); nodes.push(d); }
    if (leadMs !== null) endMs = testNow() + leadMs;
    else if (endMs !== null && n > 2) endMs += testNow() - booting;
    const [a, b] = nodes;
    for (const d of nodes) {
      const there = nodes.filter((o) => o !== d).map((o) => `http://127.0.0.1:${o.port}`);
      d.verifier.peers = there;
      d.stakeSecrets.peers = there;
      d.dkg.peers = there;
    }
    // THE GAMES THE NODES' ADVERTISEMENTS HOST: the games they were handed
    const hostedGames = (serveOpts.plugins || HOSTED).map((p) => p.gameId);
    // the time the caller's `endMs` counts from: before the nodes' start for two of them (they keep the caller's end), after it for more
    const countsFrom = n > 2 ? testNow() : booting;
    return await openLockRound({ a, b, nodes, port, slot, lnurl: address, hostedGames, close }, { minScore, stakeMsat, endMs, countsFrom, round, alignCloseMs, closeResidueMs, stakeExpiryFor, startBeforeCloseMs });
  } catch (e) { try { await close(); } catch { /* the failure is the one to report */ } throw e; }
}

// EVERY SEAT HOLDS ITS SHARE OF A COMMITTEE KEY BEFORE THE ROUND IS HANDED TO A TEST (kanban #5149): on a loaded runner a seat's share
// landed after the members' last run had returned, and the test's first step met "this node has no share of that committee's key yet".
// `run` runs the members once; it is run, a short pause apart, until `holds(seat)` is ok at every seat, for at most KEY_SHARED_MS.
const KEY_SHARED_MS = 60000;
export async function untilEverySeatHolds(nodes, holds, run, what) {
  const short = () => nodes.map((d, i) => [i, holds(d)]).filter(([, h]) => !h.ok).map(([i, h]) => `seat ${i}: ${h.why}`);
  const stop = Date.now() + KEY_SHARED_MS;
  for (let first = true; short().length && Date.now() < stop; first = false) { if (!first) await wait(100); await run(); }
  assert.deepEqual(short(), [], `${what}: not every seat holds its share after ${KEY_SHARED_MS} ms`);
}

/**
 * A ROUND OPENED ON SIGNER NODES ALREADY STANDING (a second round on the same two nodes, of another game):
 * `on` is what lockRound stood - its nodes, lock port, chain slot and address - and the round is built, bonded, opened and
 * keyed on them as lockRound's first. Answers the same object lockRound does, for this round.
 * Its key has 30 s of the round's clock to form in: those go by the turns the seats had, not by the machine's time.
 */
export const openLockRound = (on, options) => clockByTurns(() => openRound(on, options));
async function openRound(on, { minScore = 1, stakeMsat = STAKE, endMs = testNow() + 3000, countsFrom = testNow(), round = {}, alignCloseMs = null, closeResidueMs = 0, stakeExpiryFor = null, startBeforeCloseMs = null } = {}) {
  const { nodes, slot } = on;
  const [a] = nodes;
  const n = nodes.length;
  const first = { ...contractFor(nodes.map((d) => d.round.pubkey), BigInt(WINDOW_MS), nodes.map((d) => `http://127.0.0.1:${d.port}`)),
    custody: 'FEDERATION', federationId: TEST_FEDERATION_ID, minScore, stakeMsat, ...round };
  // THE ROUND ENDS NOW, NOT IN 1970 (§13A/§13C,: a result counts only if its seat held it before the round's end
  // + 600 s + 5 s). The fixture's rounds were dated in 1970, so every result they held came decades after their window
  // closed - under the deadline every run of them would be VOID. A round ends 3 s after it is built (or at `endMs`); its
  // results are held inside its window, and closeRound skips the fixtures' clock past final_after. `endMs: null`: the old
  // 1970 dates, for a test about a round whose window is long gone.
  let drafted = endMs === null ? first : presentDay(first, endMs);
  // A PAYING ROUND'S CLAIM KEY STANDS 30 S BEFORE ITS ENTRY CLOSE (kanban #4056, ruling #4055 (5)), or the round is VOID and its seats lock
  // and attest no key for it ("this signer node holds no claim key for that round"). The fixtures' rounds close their entries a few seconds
  // after they are built - a lead the ruling leaves no room for - so a paying round is moved later by what it lacks: a key still to be made
  // (just below) forms at least KEY_LEAD_MS before its entry close, a key the committee already holds (a second round on the same nodes)
  // formed 30 s before it and keeps at least HELD_CLOSE_LEAD_MS (20 s) from now to its entry close (kanban #5829). Every interval of the
  // round is kept; `endMs` (w.endMs) moves with it. Not moved: a test that already gives that
  // lead, a round in 1970 (`endMs: null`), and a round whose entries closed before it was built (the fixture's default) - such a round is
  // never VOID for its key (server.js claimKeyVoid), and its tests post entries at once. CLOSED BEFORE IT WAS BUILT means a close before
  // `countsFrom` (kanban #7579): a close after it that the nodes' start has passed was meant to be open, and is moved like any other - left
  // alone, a slow start of two nodes (more than the 4 s some callers lead by) built the round closed and its first handout was refused.
  // RULED #4454 (comment 13606): a round of protocol 40+ runs the #4095 attempt clock with no date read, free rounds too (ruling #4055 (5)
  // names no stake) - its key forms only in an attempt whose whole window ends 30 s before the entry close, so a free 40 round whose key is
  // still to be made gets the same room below as a paying one (before #4454 the 1.9 date, 2026-12-14, kept the clock off for it).
  const clocked = (d) => d.stakeMsat > 0n || attemptClockRules(Number(d.entryCloseMs), undefined, d.protocolVersion ?? null);
  if (endMs !== null && clocked(drafted) && drafted.entryCloseMs > BigInt(countsFrom)) {
    const held = a.dkg.signerNodeFor(drafted.nodes).ok;
    if (drafted.stakeMsat > 0n) {
      const formedAt = held ? a.dkg.formedAtMs(drafted.nodes) : testNow() + KEY_LEAD_MS - DKG_VOID_BEFORE_ENTRY_CLOSE_MS;
      const from = Math.max(formedAt === null ? 0 : formedAt + DKG_VOID_BEFORE_ENTRY_CLOSE_MS + 1, testNow() + HELD_CLOSE_LEAD_MS);
      const lacking = BigInt(from) - drafted.entryCloseMs;
      if (lacking > 0n) { endMs = Number(BigInt(endMs) + lacking); drafted = presentDay(first, endMs); }
    }
    // AND ITS KEY CAN FORM IN TIME (kanban #3919, #5829): no attempt is signed before the DKG deadline, the seating close + 30 s = start - 90 s
    // (server.js claimKeyTiming), nor from 30 s before the entry close. The template closes the entries 58.5 s before the start, which
    // leaves only 1.5 s between committee time and entry close - under load a handout or key run misses it even when the key is already held.
    // Every round whose entries are still to come starts at most 30 s after its close here, and its committee time stays the protocol's 60 s
    // (MIN_ENTRY_WINDOW_MS) before the start - its entries open earlier; its end follows the start.
    const roomy = drafted.entryCloseMs + BigInt(START_AFTER_CLOSE_MS);
    if (drafted.startTimeMs > roomy) {
      const committee = drafted.committeeTimeMs < roomy - MIN_ENTRY_WINDOW_MS ? drafted.committeeTimeMs : roomy - MIN_ENTRY_WINDOW_MS;
      drafted = { ...drafted, startTimeMs: roomy, committeeTimeMs: committee };
      endMs = Number(roundEndMs(drafted));
    }
  }
  if (alignCloseMs) {
    const p = BigInt(alignCloseMs), off = (((drafted.entryCloseMs - BigInt(closeResidueMs)) % p) + p) % p, shift = off === 0n ? 0n : p - off;
    drafted = { ...drafted, committeeTimeMs: drafted.committeeTimeMs + shift, startTimeMs: drafted.startTimeMs + shift, entryCloseMs: drafted.entryCloseMs + shift };
  }
  // a round with late entry: it starts this long before its entries close
  if (startBeforeCloseMs !== null) {
    const startTimeMs = drafted.entryCloseMs - BigInt(startBeforeCloseMs);
    drafted = { ...drafted, startTimeMs, committeeTimeMs: startTimeMs - MIN_ENTRY_WINDOW_MS - 1000n };
  }
  if (stakeExpiryFor) drafted = { ...drafted, stakeExpiryBlocks: stakeExpiryFor(drafted) };
  // ONLY THE TWO FIELDS THE CHAIN DICTATES (RULED 2026-09-25): the census root its bonds derive to, and a committee time
  // among its blocks. The round id follows from them.
  const bonded = bondedChainFor(drafted.nodes, drafted, slot, { endpoints: nodes.map((d) => `ws://127.0.0.1:${d.port}`),
    ...(on.hostedGames ? { hostedGames: on.hostedGames } : {}),
    // each node signs its own bond body (kanban #3897: a round of 34+ draws only node-signed entries)
    signers: nodes.map((d) => d.round.identity.secret),
    // a round of a later version is seated only on nodes whose advert lists it: the bonded nodes then speak 1 .. that version
    ...(drafted.protocolVersion > 1 ? { protocolVersions: Array.from({ length: drafted.protocolVersion }, (_, i) => i + 1) } : {}) });
  const c = { ...drafted, censusRoot: bonded.censusRoot, committeeTimeMs: bonded.committeeTimeMs };
  const rid = roundId(c);
  // EVERY SEAT HAS DEALT, AND HOLDS EVERY DEAL, BEFORE THE FIRST ONE HEARS OF THE ROUND (kanban #8401): a round whose seating closed long ago (the
  // fixture's default, its entries closed before it was built) has its DKG deadline behind it, so the first two of three seats formed the key at once;
  // a third that had not dealt yet was left out of it and never got a share. Deals alone (deal, pull) start no clock: the round names its own below.
  const deals = (d) => { const e = d.dkg.epochFor(c.nodes); return e.ok ? d.round.contributionsOf(e.epochId).length : 0; };
  if (nodes.every((d) => d.dkg.canDeal) && !nodes.every((d) => d.dkg.signerNodeFor(c.nodes).ok)) {
    for (const d of nodes) await d.dkg.deal(c.nodes, { needed: receiptsNeeded(c.settlementSlots) });
    for (const stop = Date.now() + KEY_SHARED_MS; Date.now() < stop && !nodes.every((d) => deals(d) >= nodes.length); await wait(50)) {
      for (const d of nodes) { const e = d.dkg.epochFor(c.nodes); if (e.ok) await d.dkg.pull(toHex(e.epochId), d.dkg.peers, d.dkg.peersOf(toHex(e.epochId))); }
    }
  }
  for (const d of nodes) {
    const r = await fetch(`http://127.0.0.1:${d.port}/round`, { method: 'POST', body: encodeRoundContract(c) });
    assert.equal(r.status, 201, await r.text());
    assumeAssigned(d.round, rid, c.nodes);
  }
  for (let pass = 0; pass < 2; pass++) for (const d of nodes) await d.dkg.run(c.nodes);
  // kanban #4056 (ruling #4055): nothing is signed before the DKG deadline, the round's seating close + 30 s - for a round seated ahead
  // (a market seats 120 s before its window) the fixtures' clock skips to it, and the members run again - but not before every seat holds
  // every seat's deal: one whose deal comes after the deadline is left out of the key (kanban #8401)
  if (!nodes.every((d) => d.dkg.signerNodeFor(c.nodes).ok)) {
    const at = Math.max(0, ...nodes.map((d) => d.dkg.deadlineAt(c.nodes) || 0));
    while (testNow() < at && !nodes.every((d) => deals(d) >= nodes.length)) { await wait(50); for (const d of nodes) await d.dkg.run(c.nodes); }
    if (at > testNow()) skipTo(at + 1);
  }
  await untilEverySeatHolds(nodes, (d) => d.dkg.signerNodeFor(c.nodes), async () => { for (const d of nodes) await d.dkg.run(c.nodes); }, 'the round\'s claim key');
  const held = a.dkg.signerNodeFor(c.nodes);
  // THE ROUND'S OWN BEACON (RULED 2026-09-25): the block of the bonded chain the node replays from - the players seed their
  // marks from the same one, not from the fixtures' constant RANDOMNESS.
  const beacon = slot.randomnessFor({ contract: c });
  assert.ok(beacon && beacon.hash, 'the bonded chain names no beacon for the round');
  console.log(`  BEACON (lockRound): ${toHex(beacon.hash)} at ${beacon.height}`);
  // THE FEDERATION'S RESERVE KEY (§27A.9.2, protocol 11; kanban #725): a round that pays the reserves takes an entry only once its
  // seat knows the entry's federation's reserve key - the key the federation's guardian seats made by their own DKG (server.js
  // reserveKeyFor: the seat's own share when it guards the federation, read from the census its bonds derive to). The fixture's
  // bonds name every node a guardian of TEST_FEDERATION_ID, so the round's nodes ARE its guardian seats: their reserve DKG is run
  // here, as the claim key's is above, and every seat then answers the key from its own share. `reserveKey`: what the entries'
  // reserve outputs are made to (lockAndPlay). Null on a round before protocol 11, which pays no reserve.
  let reserveKey = null;
  if (paysReserves(c)) {
    const fedHex = toHex(c.federationId);
    const peersOf = (d) => nodes.filter((o) => o !== d).map((o) => `http://127.0.0.1:${o.port}`);
    const sorted = [...c.nodes].sort((x, y) => (toHex(x) < toHex(y) ? -1 : toHex(x) > toHex(y) ? 1 : 0));
    await untilEverySeatHolds(nodes, (d) => d.reserves.dkgOf(fedHex).signerNodeFor(sorted),
      async () => { for (const d of nodes) await d.reserves.make(fedHex, c.nodes, peersOf(d)); }, 'their federation\'s reserve key');
    const own = a.reserves.dkgOf(fedHex).signerNodeFor(sorted);
    reserveKey = own.pool.groupPublicKey;
    console.log(`  RESERVE KEY (lockRound): ${toHex(reserveKey)} of ${n} guardian seats`);
  }
  return { ...on, needed: receiptsNeeded(n), c, rid, claimPk: held.pool.groupPublicKey, randomness: beacon.hash, reserveKey, endMs };
}

// `feeLock` DEFAULTS TO TRUE (2026-09-21): on a federation that charges no base fee this round's gate mints
// fee locks at every size measured, so an entry that brings none is refused at the door - which is pick (a)
// working, not a failure. A test that is ABOUT that refusal builds its own entry below.
// `address`: the entry names the fixture's Lightning address at every signer node once it has played.
// `game`: { adapter, config } - the run played by that game's core, not the truck's, with no loads in its batch.
// `donation`: { msat, target } - the entry donates `msat`, split over `target` (one set, or a round's { network, game }; kanban
//) into one payout contract per share above 0 msat, each held by the federation at an outpoint the entry names.
// `pick`: the outcome an entry into an attested round backs (§0A.7a) - such an entry plays no run, so pass noMarks.
// `below`: an entry id this entry's must sort under (#2477: the lowest id owns the player key) - its stake outpoint is drawn again until it does,
// before anything reaches a seat.
// `hidden`: { move, salt } - an entry into a head-to-head round names H(round || session key || move || salt); such
// an entry plays no run either (noMarks), and reveals after entry close (POST /reveal).
// THE ROUND'S GAME'S ENTRY FEE: a market's node fee and donation together (1 % by default, both in the fee lock
// until it resolves), a game's the network's - as the page pays it
const gameFeeBps = (w) => { const f = pluginForRound(w.c, (w.a || w.nodes[0]).round.plugins); return f.ok ? entryFeeBpsForRound(w.c, f.plugin.manifest) : undefined; };
// A ROUND THAT PAYS THE RESERVES (§27A.9.2, protocol 11): its split of the gross stake - or null for an older round, or a market's
const reservesOf = (w) => { const f = pluginForRound(w.c, (w.a || w.nodes[0]).round.plugins); return f.ok && entryPaysReserves(w.c, f.plugin.manifest) ? roundSplit(w.c.stakeMsat) : null; };
// THE ROUND'S DONATION TARGET, AS THE SEAT READS IT (the network's set in force and the game's): what a protocol-11 entry's developer
// outputs are split over when the test names no `donation.target`
const donationTargetOf = (w) => { const d = (w.a || w.nodes[0]); const t = d.settlements && d.settlements.donationTargetFor ? d.settlements.donationTargetFor(w.c) : null; return t && t.ok ? t.target : null; };
// `order`: { price (PRICE_SCALE units), expiryMs } - a market order: the entry buys `pick` at that limit
export async function lockAndPlay(w, who, { session: fixedSession = null, feeLock = true, feeFirst = false, address = false, noMarks = false, fork = null, staleMarks = 1, game = null, priced = null, donation = null, pick = undefined, hidden = null, order = null, only = null, unreached = [], expirySpan = null, frontendPk = null, lockHeaders = null, lockFirst = true, lockClaim = true, stakeHeld = true, sessionPub = null, proof = 'sign', commit = null, below = null } = {}) {
  const session = fixedSession || ed25519.utils.randomSecretKey();   // `session`: a fixed session key, for a test that enters twice with one (kanban #1479)
  const preimage = secretScalar();
  const e = rand(32);
  // PICK A: the fee locked to H(F), F handed over openly in the entry (F5).
  const feeSecret = feeLock ? rand(32) : new Uint8Array(32);
  const feeOutpoint = feeLock ? { txid: rand(32), outIdx: 1n } : { txid: new Uint8Array(32), outIdx: 0n };
  const dealt = await dealHandout({ preimage, signerNodes: w.c.nodes, roundId: w.rid, playerPubkey: who.key,
    ephemeralSecret: e, ephemeralPubkey: feldmanGroup.pointX(e), coefficients: Array.from({ length: (w.needed || 2) - 1 }, () => scalarFrom32(rand(32)) % FIELD),
    needed: w.needed || 2, curve: feldmanGroup, bound: bindsHandout(w.c.protocolVersion) });
  assert.equal(dealt.ok, true, dealt.why);
  const outpoint = { txid: rand(32), outIdx: 0n };
  await warmPlay(who, w.randomness);
  const play = playFor(who, w.randomness);
  // ON PROTOCOL 11 (§27A.9.2) THE ENTRY'S MONEY IS THE ROUND'S SPLIT, as the page makes it: the nodes' 4 % in the fee lock, the
  // developers' 4 % and the reserves' 2 % in its donation - the developers' part as donation outputs over the round's target, the
  // reserves' part one output to the federation's reserve key (`w.reserveKey`), named as the entry's reserve lock. A test may still name
  // `donation` to choose the target; its msat is then the split's, not its own.
  const reserves = reservesOf(w);
  const entry = {
    roundId: w.rid, playerPubkey: who.key, sessionPubkey: sessionPub || ed25519.getPublicKey(session),   // `sessionPub`: another's public session key, its secret unknown (kanban #3824)
    stakeCommitment: sha256(preimage), stakeMsat: w.c.stakeMsat, feeMsat: reserves ? reserves.nodesMsat : entryFeeMsat(w.c.stakeMsat, gameFeeBps(w)),
    donationMsat: reserves ? reserves.protocolDevsMsat + reserves.gameDevsMsat + reserves.reservesMsat : (donation ? donation.msat : 0n),
    joinTick: 0, worldSecret: play.worldSecret, vssSharesRef: handoutId(dealt.handout), stakePoint: dealt.handout.commitments[0],
    feePreimage: feeSecret, stakeLockOutpoint: outpoint, feeLockOutpoint: feeOutpoint,
    claimKeyAttestationRef: claimKeyRefFor(w.c, b32(0x9a)),
    ...(pick !== undefined ? { pick } : {}),
    ...(order ? { limitPrice: Number(order.price), orderExpiryMs: order.expiryMs ?? 0n } : {}),
    // the website that brought this entry: its payout key, in the entry's signed bytes
    ...(frontendPk ? { frontendPk } : {}),
  };
  if (hidden) entry.commit = headToHeadCommit({ roundId: w.rid, entryKey: entry.sessionPubkey, move: hidden.move, salt: hidden.salt });
  if (commit) entry.commit = commit;   // kanban #4381: a commitment named as given (a copy of another entry's)
  // THE DONATION'S OUTPUTS: one payout contract per share, to its key, for exactly its amount
  const donated = [];
  const devsMsat = reserves ? reserves.protocolDevsMsat + reserves.gameDevsMsat : (donation ? donation.msat : 0n);
  const target = donation && donation.target ? donation.target : (reserves ? donationTargetOf(w) : null);
  // a set that pays LNURLs (the fixtures' regtest default) owes no output in the federation; a set of keys one per share
  if (devsMsat > 0n && target && donationSetPaysKeys(target)) {
    const split = splitDonation({ donationMsat: devsMsat, recipients: target });
    assert.ok(split.owed, split.why);
    for (const sh of split.shares.filter((x) => x.amountMsat > 0n)) {
      const outpoint = { txid: rand(32), outIdx: 0n };
      await w.port.put(outpoint, donationContractFields({ recipientPk: sh.recipientPk, amountMsat: sh.amountMsat }));
      donated.push({ outpoint, recipientPk: sh.recipientPk, amountMsat: sh.amountMsat });
    }
    entry.donationOutpoints = donated.map((d) => d.outpoint);
  }
  // AND THE RESERVE OUTPUT (§27A.9.2): the reserves' 2 % to the federation's reserve key, a payout contract as a donation output is
  let reserved = null;
  if (reserves) {
    assert.ok(w.reserveKey instanceof Uint8Array && w.reserveKey.length === 33, 'a round that pays the reserves names its federation\'s reserve key (lockRound makes it)');
    const reserveOutpoint = { txid: rand(32), outIdx: 2n };
    await w.port.put(reserveOutpoint, donationContractFields({ recipientPk: w.reserveKey, amountMsat: reserves.reservesMsat }));
    reserved = { outpoint: reserveOutpoint, recipientPk: w.reserveKey, amountMsat: reserves.reservesMsat };
    entry.reserveOutpoint = reserveOutpoint;
  }
  let eid = entryId(entry);
  if (below) {
    const under = () => Buffer.compare(Buffer.from(eid), Buffer.from(below)) < 0;
    for (let i = 0; i < 1e6 && !under(); i++) { outpoint.txid = rand(32); eid = entryId(entry); }
    assert.ok(under(), 'no entry id under the one given');
  }
  // THE LOCK SPAN: the round's own when it names more than the ruled 144 (a market's, - as the page locks for
  // round.stakeExpiryBlocks), else the fixture's 200 as before; `expirySpan` a test's own (a lock made at the old 144)
  const span = expirySpan ?? (w.c.stakeExpiryBlocks > 144 ? w.c.stakeExpiryBlocks : 200);
  const fields = { paymentImage: { kind: 'point', bytes: entry.stakePoint }, amountMsat: netStakeMsat(entry), claimPk: w.claimPk,
    refundPk: refundKeyOf(who.key), expiration: w.port.height + span };
  // `stakeHeld: false`: no lock is ever made at the federation - a client with no sats (kanban #2174: an entry past the lockless cap is entered
  // only once the federation holds its own stake lock, so the fixture's made lock would let it in)
  if (stakeHeld) await w.port.put(outpoint, fields);
  const feeFields = feeLock ? { paymentImage: { kind: 'hash', bytes: sha256(feeSecret) }, amountMsat: entry.feeMsat, claimPk: w.claimPk,
    refundPk: refundKeyOf(who.key), expiration: w.port.height + span } : null;
  if (feeLock && stakeHeld) await w.port.put(feeOutpoint, feeFields);
  const input = { roundId: w.rid, entryId: eid, previousHash: GENESIS_HASH, firstTick: 0,
    ticks: Array.from({ length: who.ticks }, (_, t) => play.words(t)), liquidations: [], loads: game ? [] : bedFrom(0) };
  // `priced(eid)`: the samples and their attestations the run's one batch carries, as a price round's page sends them (kanban #8447)
  if (priced) Object.assign(input, priced(eid));
  let endHash;
  // A GAME'S RUN IN TWO BATCHES: a first mark at `game.firstMark` (before the round's start deadline - a run
  // that only ends at its run length cannot make its first mark at its end), then the rest and the last mark.
  let gameRun = null;
  if (game) {
    const gs = game.adapter.start(seedWordForEntry(entry, w.randomness || RANDOMNESS), game.config, { runTicks: w.c.blockTicks });
    const first = game.firstMark || 60;
    const hashOf = (hex) => Uint8Array.from(hex.match(/../g).map((x) => parseInt(x, 16)));
    for (let t = 0; t < first; t++) game.adapter.step(gs, play.words(t));
    const b1 = { roundId: w.rid, entryId: eid, previousHash: GENESIS_HASH, firstTick: 0,
      ticks: Array.from({ length: first }, (_, t) => play.words(t)), liquidations: [], loads: [] };
    const m1 = { roundId: w.rid, entryId: eid, tick: first, stateHash: hashOf(game.adapter.stateHash(gs)), inputChainHash: batchId(b1),
      previousHash: NO_PREVIOUS, sessionPubkey: ed25519.getPublicKey(session) };
    for (let t = first; t < who.ticks; t++) game.adapter.step(gs, play.words(t));
    const b2 = { roundId: w.rid, entryId: eid, previousHash: batchId(b1), firstTick: first,
      ticks: Array.from({ length: who.ticks - first }, (_, t) => play.words(first + t)), liquidations: [], loads: [] };
    const m2 = { roundId: w.rid, entryId: eid, tick: who.ticks, stateHash: hashOf(game.adapter.stateHash(gs)), inputChainHash: batchId(b2),
      previousHash: checkpointId(m1), sessionPubkey: ed25519.getPublicKey(session) };
    const sign = (m) => joinSigned(encodeCheckpoint(m), ed25519.sign(checkpointId(m), session));
    gameRun = { b1, b2, m1: sign(m1), m2: sign(m2), first };
    endHash = game.adapter.stateHash(gs);
  } else {
    const st = loaded(init(seedWordForEntry(entry, w.randomness || RANDOMNESS)));
    const priceAt = new Map(input.samples || []);   // a sample lands before the tick it names, as the replay applies it
    for (let t = 0; t < who.ticks; t++) { if (priceAt.has(t)) submitSample(st, priceAt.get(t)); step(st, ...play.words(t)); }
    endHash = stateHash(st);
  }
  const mark = { roundId: w.rid, entryId: eid, tick: who.ticks,
    stateHash: Uint8Array.from(endHash.match(/../g).map((x) => parseInt(x, 16))),
    inputChainHash: batchId(input), previousHash: NO_PREVIOUS, sessionPubkey: ed25519.getPublicKey(session) };
  const signedMark = joinSigned(encodeCheckpoint(mark), ed25519.sign(checkpointId(mark), session));
  for (const d of w.nodes || [w.a, w.b]) {
    // `unreached`: the seats (by index) this client's posts never reach
    if (unreached.includes((w.nodes || [w.a, w.b]).indexOf(d))) continue;
    const base = `http://127.0.0.1:${d.port}`;
    // THIS CLIENT LOCKS FIRST (the stake lock is in the federation above, as the RPS bot's was): it shows that lock with its handout, which a
    // head-to-head seat needs inside its handout lead (kanban #1596). `lockFirst: false` plays the page, which posts the handout before any lock;
    // 'unheld' shows a lock at an outpoint the federation does not hold
    const shownAt = lockFirst === 'unheld' ? `${toHex(rand(32))}:0` : `${toHex(outpoint.txid)}:${outpoint.outIdx}`;
    const shown = lockFirst ? { headers: { [STAKE_LOCK_HEADER]: JSON.stringify({ outpoint: shownAt, fields: lockFieldsToJson(fields) }) } } : {};
    const handed = await fetch(`${base}/handout`, { method: 'POST', body: encodeHandout(dealt.handout), ...shown });
    assert.equal(handed.status, 201, handed.status === 201 ? undefined : await handed.text());
    // THE ENTRY PROOF (kanban #3824): signed by the session key the fixture holds (`proof: 'sign'`), none (`null`), the bytes given, or what
    // a function makes of that signature and the entry id (a player's own signature behind it, kanban #6149)
    const signed = ed25519.sign(entryProofDigest(eid), session), pf = proof === 'sign' ? signed : typeof proof === 'function' ? proof(signed, eid) : proof;
    const joined = await fetch(`${base}/entry`, { method: 'POST', body: encodeEntryContract(entry), ...(pf ? { headers: { [ENTRY_PROOF_HEADER]: toHex(pf) } } : {}) });
    assert.equal(joined.status, 201, await joined.text());
    // THE PLAYER'S CLAIM ON THE ENTRY'S LOCKS, as the page sends it with its entry (kanban #1897, #1938): signed by the stake point
    if (lockClaim) await claimLocks(base, eid, preimage);
    // PICK (a): THE STAKE COUNTS WHICHEVER LOCK COMES LAST - the fee lock may be handed first.
    const handFee = async () => {
      const fee = await fetch(`${base}/fee-lock?entry=${toHex(eid)}`, { method: 'POST', body: JSON.stringify(lockFieldsToJson(feeFields)), ...(lockHeaders ? { headers: lockHeaders } : {}) });
      assert.equal(fee.status, 201, await fee.text());
    };
    if (feeLock && feeFirst) {
      // a seat the entry relay already handed the stake lock (kanban #1598: an entry's locks go with it) counts the stake on the fee lock, rightly
      const relayed = !!d.round.stakeLock(eid);
      await handFee();
      if (!relayed) assert.equal(d.round.stakeSeen(eid), null, 'a stake counted on its fee lock alone, before its stake lock');
    }
    // `only`: the seats (by index) handed the locks - the others hold the entry and never verify a lock of it
    if (only && !only.includes((w.nodes || [w.a, w.b]).indexOf(d))) continue;
    const locked = await fetch(`${base}/lock?entry=${toHex(eid)}`, { method: 'POST', body: JSON.stringify(lockFieldsToJson(fields)), ...(lockHeaders ? { headers: lockHeaders } : {}) });
    assert.equal(locked.status, 201, await locked.text());
    if (feeLock && !feeFirst) await handFee();
    // `noMarks`: seated and staked, and nothing sent - a walk-away (§15 at the door)
    if (noMarks) continue;
    if (fork) continue;                                   // the fork's run goes out below, seat by seat
    if (gameRun) {
      // a later seat may already hold a batch, forwarded by the first (its answer is then 0 new ticks)
      for (const [msg, want] of [[signedBatchOf(gameRun.b1, (id) => ed25519.sign(id, session)), String(gameRun.first)], [gameRun.m1, SIGNED_RECEIPT_BYTES],
        [signedBatchOf(gameRun.b2, (id) => ed25519.sign(id, session)), String(who.ticks - gameRun.first)], [gameRun.m2, SIGNED_RECEIPT_BYTES]]) {
        const got = await say(d.port, msg);
        if (typeof want === 'number') assert.equal(got.length, want, typeof got === 'string' ? `the mark was refused: ${got}` : undefined);
        else assert.ok(got === want || got === '0', `a batch was answered ${String(got).slice(0, 160)}`);
      }
      continue;
    }
    // a later seat may already hold the batch, forwarded by the first (its answer is then 0 new ticks) - as the game run above
    { const took = await say(d.port, signedBatchOf(input, (id) => ed25519.sign(id, session))); assert.ok(took === String(who.ticks) || (d !== (w.nodes || [w.a, w.b])[0] && took === '0'), `the batch was answered ${String(took).slice(0, 160)}`); }
    const receipt = await say(d.port, signedMark);
    assert.equal(receipt.length, SIGNED_RECEIPT_BYTES, typeof receipt === 'string' ? `the mark was refused: ${receipt}` : undefined);
  }
  // `fork` (§13B at a later tick): the run in two batches, a first mark at tick 60, and at its end mark X to
  // the first seat and a contradicting mark Y to the second - `fork: 'tick'` Y at the same tick with another state,
  // `fork: 'parent'` Y one tick earlier from the same parent. Both signed by the entry's session key; each seat holds one.
  let forked = null;
  if (fork) {
    const sign = (m) => joinSigned(encodeCheckpoint(m), ed25519.sign(checkpointId(m), session));
    const b1 = { roundId: w.rid, entryId: eid, previousHash: GENESIS_HASH, firstTick: 0,
      ticks: Array.from({ length: 60 }, (_, t) => play.words(t)), liquidations: [], loads: bedFrom(0) };
    const b2 = { roundId: w.rid, entryId: eid, previousHash: batchId(b1), firstTick: 60,
      ticks: Array.from({ length: who.ticks - 60 }, (_, t) => play.words(60 + t)), liquidations: [], loads: [] };
    const s60 = loaded(init(seedWordForEntry(entry, w.randomness || RANDOMNESS)));
    for (let t = 0; t < 60; t++) step(s60, ...play.words(t));
    const hashOf = (x) => Uint8Array.from(stateHash(x).match(/../g).map((v) => parseInt(v, 16)));
    const m1 = { roundId: w.rid, entryId: eid, tick: 60, stateHash: hashOf(s60), inputChainHash: batchId(b1), previousHash: NO_PREVIOUS,
      sessionPubkey: ed25519.getPublicKey(session) };
    const x = { ...mark, inputChainHash: batchId(b2), previousHash: checkpointId(m1) };
    const y = fork === 'parent' ? { ...x, tick: who.ticks - 1, stateHash: sha256(x.stateHash) } : { ...x, stateHash: sha256(x.stateHash) };   // 'tick', 'one-seat'
    // `fork: 'stale'` - A PAGE STUCK ON AN OLD HEAD (measured on testnet4): the head H at the tick before the end,
    // receipted by every seat, then a later mark S naming the OLD parent (the first mark) - refused at every seat, never carried
    let stale = null;
    if (fork === 'stale') {
      const s999 = loaded(init(seedWordForEntry(entry, w.randomness || RANDOMNESS)));
      for (let t = 0; t < who.ticks - 1; t++) step(s999, ...play.words(t));
      const h = { ...x, tick: who.ticks - 1, stateHash: Uint8Array.from(stateHash(s999).match(/../g).map((v) => parseInt(v, 16))) };
      stale = { h, s: { ...x } };                         // S: the run's end, naming m1 - H's parent - not H
    }
    const nodes = w.nodes || [w.a, w.b];
    forked = { x: sign(x), y: sign(y), tick: Math.min(x.tick, y.tick), mode: fork };
    const said = (a) => (a instanceof Uint8Array ? `${a.length} bytes` : String(a).slice(0, 120));
    for (const [i, d] of nodes.entries()) {
      const answers = [];
      answers.push(said(await say(d.port, signedBatchOf(b1, (id) => ed25519.sign(id, session)))));
      answers.push(said(await say(d.port, sign(m1))));
      answers.push(said(await say(d.port, signedBatchOf(b2, (id) => ed25519.sign(id, session)))));
      // `fork: 'one-seat'`: both marks to the first seat (the second refused there as an equivocation, and kept), X alone to the rest
      if (stale) {
        answers.push(said(await say(d.port, sign(stale.h))));
        (forked.staleAnswers = forked.staleAnswers || []).push(said(await say(d.port, sign(stale.s))));
        // `staleMarks: N` (measured live: 63 refused marks from one stuck page): N - 1 more, each naming the
        // same old parent with another state - every one refused, every one a "second child" on paper
        for (let k = 1; k < staleMarks; k++)
          forked.staleAnswers.push(said(await say(d.port, sign({ ...stale.s, stateHash: sha256(Uint8Array.of(k, ...stale.s.stateHash)) }))));
        continue;
      }
      answers.push(said(await say(d.port, fork === 'one-seat' ? forked.x : (i === 0 ? forked.x : forked.y))));
      if (fork === 'one-seat' && i === 0) forked.refusedAtFirst = said(await say(d.port, forked.y));
      // a later seat may already hold the first batch, forwarded by the first (its answer is then 0 new ticks)
      assert.deepEqual([i > 0 && answers[0] === '0' ? '60' : answers[0], ...answers.slice(1)],
        ['60', `${SIGNED_RECEIPT_BYTES} bytes`, String(who.ticks - 60), `${SIGNED_RECEIPT_BYTES} bytes`],
        `seat ${i} did not take the fork run: ${JSON.stringify(answers)}`);
    }
  }
  // `late`: the run's batch and first mark, for a test that sends them after the start deadline (§15's same door)
  const played = { eid, entry, handout: dealt.handout, handoutBytes: encodeHandout(dealt.handout), preimage, claim: schnorr.sign(lockClaimDigest(eid), preimage), fields, feeFields, outpoint, feeOutpoint, session, late: [signedBatchOf(input, (id) => ed25519.sign(id, session)), signedMark], forked, donated, reserved };
  if (address) await nameAddress((w.nodes || [w.a, w.b]).filter((_, i) => !unreached.includes(i)), played, address === true ? ADDRESS : address);
  return played;
}

// THE SIGNER NODE THAT COMBINES AND SUBMITS: the round's asker, seat 0 of M3.3-19's order (the keys sorted, rotated by
// an index from the round id). Its row says what the settlement moved; the others say they found it in the federation.
export const proposerOf = (w) => {
  const nodes = [...(w.nodes || [w.a, w.b])].sort((x, y) => (toHex(x.round.pubkey) < toHex(y.round.pubkey) ? -1 : 1));
  const first = askerOrder(w.rid, nodes.map((d) => d.round.pubkey)).order[0];
  return nodes.find((d) => toHex(d.round.pubkey) === toHex(first));
};
/**
 * The signed proposals a leader carries with batch k's set (RULED #4361 (b)): every seat naming `orders`, signed with its own key. A set a test
 * hands out by hand carries them as lead() does, so a seat that missed it can sign it late (RULED #5533 (a): without them it answers "not yet").
 */
export const proposalsFor = (w, k, orders) => w.nodes.map((d) => ({ seat: toHex(d.round.pubkey), orders,
  signature: toHex(schnorr.sign(proposalDigest(w.rid, k, orders), d.round.identity.secret)) }));
export const standing = async (d, w) => (await fetch(`http://127.0.0.1:${d.port}/lock-settlement?round=${toHex(w.rid)}`)).json();
// EVERY SEAT'S RESULT IS HELD AND NO RUN HAS THE THRESHOLD (kanban #7585). A seat signs again only when its own answer changes, which `sitOut` waits for.
const splitForGood = (w, d, entryId) => {
  const held = d.round.results(w.rid, entryId);
  if (new Set(held.map((r) => toHex(r.nodePubkey))).size < w.c.nodes.length) return false;
  const seen = verifiedFinal(held.map((r) => r.bytes), { contract: w.c, signerNodes: d.round.signerNodes(w.rid) });
  return !(seen.ok && seen.final);
};
// CLOSE, AND - THE REPLAYS DONE, EVERY RESULT HELD INSIDE THE WINDOW - SKIP THE FIXTURES' CLOCK PAST final_after (the round's
// end + 600 s + 5 s), where a seat decides the window and may sign FINAL. `window: false` stays inside the window.
// `inside`: an async step run INSIDE the window, once every run is agreed and published and before the clock skips past
// final_after - what an auditor does there (§13A.1: its AUDIT is taken until window_close, never after).
// `awaited`: the ids of the entries to wait for, when another one is never agreed at some seat and would sit out the whole 30 s.
// `sitOut`: wait the whole time for a run that is split for good. For a test whose fault is a seat that changes its answer LATE, by a lock it takes after its result.
export async function closeRound(w, { window = true, inside = null, awaited = null, sitOut = false } = {}) {
  const nodes = w.nodes || [w.a, w.b];
  const said = await Promise.all(nodes.map((d) => say(d.port, `close ${toHex(w.rid)}`)));
  for (const d of nodes) for (const p of d.verifier.done || []) { try { await p; } catch { /* a close that failed says so itself */ } }
  // AND EVERY AGREED RUN PUBLISHED AT EVERY SEAT, as a live seat does seconds after its result - inside the window (§13A:
  // a posting counts only if its seat held it before final_after). Up to 30 s; a run whose results are all in and split is not waited for (splitForGood).
  // IN LIVE ORDER: the round's end first (the §15 door decides its walk-aways by then, and signs them), every entry decided
  // inside the window - agreed and published, or void at the door - and only then past final_after.
  if (window) {
    const win = windowsOf(w.c);
    skipTo(Number(win.openMs) + 1000);
    const ready = () => nodes.every((d) => d.round.entriesOf(w.rid).every(({ entryId }) => {
      if (awaited && !awaited.some((id) => toHex(id) === toHex(entryId))) return true;
      if (d.round.entryVoid(entryId) || d.round.noQuorum(entryId)) return true;
      const f = resultFinality(d.round, w.rid, entryId);
      return (f.state === PROVISIONALLY_FINAL && f.published === true) || (!sitOut && splitForGood(w, d, entryId));
    }));
    // AND AS LONG AS A REPLAY IS STILL AT WORK, up to 80 s (kanban #3919): on a starved runner one took 55 s, the clock was skipped over it, and every
    // entry of an honest round was VOID by the rule (its postings came after final_after)
    const t0 = Date.now(); let busyAt = t0;
    const goesOn = () => {
      const now = Date.now();
      if (nodes.some((d) => d.verifier.pool && d.verifier.pool.running + d.verifier.pool.waiting > 0)) busyAt = now;
      return now - t0 < 30000 || (now - busyAt < 5000 && now - t0 < 80000);
    };
    while (!ready() && goesOn()) await wait(100);
    if (inside) await inside();
    skipTo(Number(win.finalAfterMs) + 50);
  }
  return said;
}

// THE ROUND PAYS NOBODY AS IT STANDS (kanban #7585): /lock-settlement says NONE for "nothing to pay" and for "not yet". Here every entry's outcome
// stands at every seat - past final_after no late result moves it (finality.js) - and so many seats' own plans claim no lock that the others are
// short of the settlement's threshold. A plan can still change when a seat learns of a lock or a key late: `sitOut` waits for that.
const DECIDED = new Set([FINAL, 'VOID', 'FORFEIT']);
async function paysNobody(w) {
  const nodes = w.nodes || [w.a, w.b];
  const decided = nodes.every((d) => d.round.entriesOf(w.rid).every(({ entryId }) =>
    DECIDED.has(resultFinality(d.round, w.rid, entryId, { lookOnly: true }).state)));
  if (!decided) return false;
  const plans = await Promise.all(nodes.map((d) => d.settlements.planOf(w.rid)));
  const claiming = plans.filter((p) => p.ok || !/^no lock is claimed: /.test(p.why)).length;
  return claiming < receiptsNeeded(w.c.settlementSlots);
}

// Waits for the settlement, up to `ms`; a round that pays nobody (paysNobody) is answered as it stands, unless `sitOut`.
// `every` (kanban #3662): ACCEPTED at every signer node, not only at w.a - the seat that submits the settlement holds it ACCEPTED a moment
// before the other finds it in the federation, and a forfeit needs both: asked in between, the other refused. w.a's standing is answered.
export async function untilSettled(w, ms = 30000, { every = false, sitOut = false } = {}) {
  let got, elsewhere = null;
  const others = every ? (w.nodes || [w.a, w.b]).filter((d) => d !== w.a) : [];
  for (const stop = Date.now() + ms; Date.now() < stop; await wait(250)) {
    got = await standing(w.a, w);
    if (got.state === 'ACCEPTED' && (await Promise.all(others.map((d) => standing(d, w)))).every((s) => s.state === 'ACCEPTED')) return got;
    if (!sitOut && await paysNobody(w)) return got;
    // THE SEAT ASKED CAN BE THE ONE LEFT OUT: the settlement needs 5 of 7 and the first five words make it. On a busy machine w.a's came too late, and a seat
    // that did not sign learns of it from the chain, which these rounds have none of. As many seats as sign say ACCEPTED: that is the round's state,
    // once w.a had 5 s more to say it itself (what a case reads next, it often reads there)
    const all = every ? [] : (w.nodes || [w.a, w.b]), needed = receiptsNeeded(all.length || 2);
    if (all.length > needed) {
      const said = (await Promise.all(all.filter((d) => d !== w.a).map((d) => standing(d, w).catch(() => ({}))))).filter((x) => x.state === 'ACCEPTED');
      if (said.length >= needed && Date.now() - (elsewhere ??= Date.now()) >= 5000) return said[0];
    }
  }
  return got;
}
