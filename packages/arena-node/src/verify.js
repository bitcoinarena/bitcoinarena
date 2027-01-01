// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHAT THE DAEMON DOES WHEN A ROUND CLOSES.
//
// Everything under it was already built and nothing called it: the pool, the
// replay and the signing were reachable only from tests, which is another way
// of saying the daemon did not do them. Section 13 has each committee node
// replay the canonical transcript once the round is over and sign what it
// found - so closing a round is the event, and this is the thing that hears it.
//
// IT IS NOT A SECOND SIMULATOR AND IT HAS NO CLOCK. It reacts to a close and
// stops when the queue empties. Nothing here polls, nothing ticks, and nothing
// here reaches the core: `replay.js` remains the only file in this daemon that
// does, and this file only decides which runs are handed to it.
import { coreAnswersRefused } from './runtime-pin.js';   // kanban #4221
import { priceFrontJudged } from '../../arena-protocol/src/price-front-cutover.js';   // kanban #3903, ruling #4066
import { peerBody as sharedPeerBody } from './peer-body.js';
import { PEER_WAIT_MS } from './peer-read.js';
import { sandboxFor } from './core-sandbox.js';
import { windowsOf } from '../../arena-protocol/src/window.js';
import { noQuorumGoesToRerun, rerunsCarriedMarks, TWO_ZERO_VERSION } from '../../arena-protocol/src/constants.js';   // TWO_ZERO_VERSION: kanban #3903 cut-over
import { dissentsOn, dissentsFirstOn, dissentsFailOn, postsLateOn, LATE_POSTING_AFTER_MS } from './test-dissent.js';
import { receiptsNeeded } from '../../arena-protocol/src/threshold.js';
import { ReplayPool } from './pool.js';
import { checkObjectionBundle, replayKeyOf, liveRunKeyOf, namedIsWithin, cutPieceOf, NAMED_TRANSCRIPT_WAIT_MS } from './objection-check.js';
import { canonicalMaxBytes } from '../../arena-protocol/src/audit-answers.js';
// the held objection's bundle, read for the run it names when a contradicted AUDIT is filed (kanban #3911: used and never imported - the ReferenceError was caught,
// the objected run read as none, and every AUDIT_CONTRADICTED was refused "no objection held against the run this AUDIT vouched for")
import { decodeObjectionBundle } from '../../arena-protocol/src/objection.js';
import { sha256 } from '../../arena-protocol/src/hash.js';
import { stateOf } from './settlement-state.js';
import { OPEN } from './store.js';
import { verifyKept } from './verify-kept.js';
import { timed } from './slow.js';
import { SIGNED_RECEIPT_BYTES, splitSignedReceipt, decodeCheckpointReceipt, receiptId } from '../../arena-protocol/src/receipt.js';

// How many of one peer's /receipts records are taken before the loop is given back (kanban #1636).
const RECEIPTS_PER_TURN = 64;
// kanban #2980: how long a close is held back for a final mark a peer holds and this seat lacks (the player alone can feed it)
export const HELD_FINAL_ASK_MS = Number(process.env.ARENA_HELD_FINAL_ASK_MS || 5000);
import { resultFrom, signResult, verifiedFinal, runId } from './verdict.js';
import { stoppedOutcome, roundEndMs } from '../../arena-protocol/src/first-mark.js';   // roundEndMs: kanban #4637
import { noQuorumOutcome as noQuorumRule, FAILED, VOID } from '../../arena-protocol/src/payout.js';
import {
  provesEquivocation, SIGNED_CHECKPOINT_BYTES as SIGNED_MARK_BYTES, splitSigned as splitMark,
  decodeCheckpoint as decodeMark, checkpointId as markIdOf,
} from '../../arena-protocol/src/checkpoint.js';
import { verifyEd25519Strict, verifyEd25519Compat } from './ed25519.js';
import { requiresRevealProof, revealProofHolds, revealProofNeeded, UNSIGNED_REVEAL_GAMES } from '../../arena-protocol/src/entry-proof.js';
import { resultFinality as finalityOf, chainIndex, resultWindow } from './finality.js';
import { holdsRun, objectionWaitEndsMs, evidenceWindow } from './finality.js';

let retryJobs = 0;                     // each re-tried close is its own pool job
export const MOVED_TRIES = 5;           // how often one run's close is read again because the run changed under its replay (kanban #7400)
let objectionJobs = 0;                 // each objection's replay is its own pool job (§13A)
import { carriesName, publishedNameOf } from './published-transcript.js';
import { encodeInputBatch, decodeInputBatch, joinSignedBatch, SIGNED_BATCH_SIGNATURE_BYTES } from '../../arena-protocol/src/batch.js';
import { encodeTranscript, decodeTranscript, transcriptHash as hashOfTranscript } from '../../arena-protocol/src/transcript.js';
import { TRANSCRIPT_BATCH_MAX_BYTES, playerCausedRefusal, MAX_LEADING_TICKLESS_BATCHES } from './round.js';
import {
  encodeTranscriptPosting, transcriptPostingId, joinSignedPosting, splitSignedPosting, decodeTranscriptPosting,
  transcriptBytesHash, relayPath, transcriptIsPublished, SIGNED_POSTING_BYTES,
} from '../../arena-protocol/src/posting.js';
import {
  encodeRerunResult, rerunResultId, joinSignedRerun, splitSignedRerun, decodeRerunResult, rerunIsAgreed,
  SIGNED_RERUN_BYTES, runOf, cutSignedReruns,
} from '../../arena-protocol/src/rerun.js';
import { encodeSlashProof, slashHolds, joinSlashEvidence, slashHoldsOnRerun, joinRerunSlashEvidence,
  encodeAuditSlashProof, joinAuditSlashEvidence, slashHoldsOnAudit, slashHoldsOnDoubleSign, orderedResultIds,
  joinDoubleSlashEvidence } from '../../arena-protocol/src/slash.js';
import { decodeAudit, auditId } from '../../arena-protocol/src/auditor.js';
import { agreedRunsOf } from './audit-seat.js';
import {
  joinSignedResult, splitSignedResult, decodePlayerResult, resultId, SIGNED_RESULT_BYTES, cutSignedResults,
  RESULT_FRONT_BYTES, RESULT_SIGNATURE_BYTES,
  encodePlayerResult,
} from '../../arena-protocol/src/result.js';
import { decodeRoundContract, encodeRoundContract, decodeEntryContract } from '../../arena-protocol/src/contracts.js';
import { decidesGenesisRun } from '../../arena-protocol/src/constants.js';   // kanban #3762
import { matchProofId } from '../../arena-protocol/src/match.js';
import { decodeLobbyName, lobbyNameId, lobbyNameReadyId, nameReadyRule } from '../../arena-protocol/src/lobby-name.js';   // READY: kanban #4176
import { headToHeadResults, headToHeadCommit } from '../../arena-protocol/src/head-to-head.js';
import { certifiedSeats } from '../../arena-protocol/src/lock-set.js';   // kanban #3257
import { splitSigned as splitSignedMark, decodeCheckpoint, checkpointId, SIGNED_CHECKPOINT_BYTES } from '../../arena-protocol/src/checkpoint.js';
import { pluginForRound, hostedPlugins, itemUnlocksOf } from './plugins.js';

/** Why an attested round's entry is not closed, gathered or signed as a run (§0A.7a). */
const ATTESTED_NO_RUN = 'that round\'s game is attested: its result is its attestors\' outcome (GET /outcome), not a run - nothing of it is replayed';
import { committeeSeedFromBeacon, beaconFromChain, beaconIsTheChains } from '../../arena-protocol/src/beacon.js';
import { schnorr } from './schnorr.js';
import { INPUTS_READ_HEADER, inputsReadDigest } from '../../arena-protocol/src/inputs-read.js';   // kanban #4093
import { postTranscript, relayTargets, RELAY_TIMEOUT_MS } from './relay.js';

/**
 * WHAT A BEACON IS WORTH TO THIS NODE, worked out once per round.
 *
 * The published value feeds TWO seeds and they are not the same number:
 *
 *   world seed      H(round_randomness || pubkey || worldSecret || joinTick),
 *                   per player, and what `replay` rebuilds the run from
 *   committee seed  H(census roots || round_id || round_randomness), 5A.5,
 *                   and what decides which nodes hold the round
 *
 * One SOURCE feeds both, because they must be the same round's randomness, and
 * they stay two numbers because they answer different questions. Collapsing
 * them would make a player's private world a function of the committee's seed.
 *
 * AND NEITHER IS PRODUCED FROM A VALUE THAT PROVES NOTHING. A hash with no
 * height, or one from a height the round already committed to, is refused
 * here - before a run is replayed rather than after - because a round whose
 * committee could have been ground is not a round to sign a result for.
 */
/**
 * THE HEADERS OF A VIEW, BUILT ONCE PER VIEW (2026-09-17 19:15, the ghost lag). A view of an old round reaches
 * from twenty below its census to the tip - twenty thousand blocks on the Daily - and this used to lay out its
 * headers again on every ask. Measured live: the finality watch's retry of ONE old round held the loop a median
 * 305 ms, 255 times in eight minutes, and that is the thread another player's truck is drawn from. The view object
 * is the same object while it is the same view, so its headers are kept beside it and go when it does.
 */
const headersOfView = new WeakMap();
const headersOf = (view) => {
  let had = headersOfView.get(view);
  if (!had || had.blocks !== view.blocks.length) {
    had = { blocks: view.blocks.length, headers: { headers: view.blocks.map((b) => b.header), firstHeight: view.firstHeight } };
    headersOfView.set(view, had);
  }
  return had.headers;
};

/**
 * And the answer that scan gives, per round, per view START and per beacon - never per block count.
 *
 * Keyed on the count, it was thrown away every time the chain moved: measured live, one old round's finality retry
 * still rescanned twenty thousand headers and held the loop 605 ms twice in six minutes, which is the 635 ms the other
 * player's truck was late by. A beacon is the first block after the round's committee time, so a view that reaches it
 * gives the same answer however much more chain arrives after it. ONLY A PASS IS KEPT: a refusal may be a view that
 * has not reached the beacon yet, and that one is asked again.
 */
const beaconChecks = new Map();

/** Whether some beacon would seed this round (kanban #7788): the same rule, asked with a block well after its committee time. */
function beaconCanCome(contract, roundIdBytes) {
  if (typeof contract.committeeTimeMs !== 'bigint' || !Number.isInteger(contract.censusConfirmations) || contract.censusConfirmations < 1) return false;
  return committeeSeedFromBeacon(contract, { roundId: roundIdBytes, randomness: new Uint8Array(32).fill(1), height: Number(contract.censusHeight ?? 0) + 1000000,
    timeMs: contract.committeeTimeMs + 86400000n }).ok;
}

function beaconFor(randomnessFor, contract, roundIdBytes, entry, entryId, chainFor) {
  const given = randomnessFor({ contract, roundIdBytes, entry, entryId });
  const hash = given && (given.hash || (given instanceof Uint8Array ? given : undefined));
  const height = given && given.height;
  const seeded = committeeSeedFromBeacon(contract, {
    roundId: roundIdBytes, randomness: hash, height, timeMs: given && given.timeMs,
  });
  // `later` (kanban #7788): only the beacon is missing or not the round's yet. A contract no beacon could ever satisfy has none
  if (!seeded.ok) return { ...seeded, later: beaconCanCome(contract, roundIdBytes) };

  // AND AGAINST THIS NODE'S OWN CHAIN, exactly as the roster asks at joining.
  //
  // 27's rule is all `committeeSeedFromBeacon` can ask - it has no chain - and
  // "after committee_time" is not "the block the chain names". The beacon here
  // is not idle: `replay` derives every player's world from it, so a node
  // closing on a late-but-wrong block computes a different world, a different
  // state hash and a result no honest node will agree with. The same door the
  // signer node goes through, for the same reason.
  //
  // A node with no view is left as it was: it has no chain to ask, 27's rule
  // has already run, and refusing here would refuse every node that closes
  // without one.
  const view = chainFor ? chainFor({ contract, roundIdBytes }) : null;
  // A VIEW STILL BEING READ IS NOT A VIEW, AND NOT "NO CHAIN" EITHER: this node has a chain and has not read this
  // round's part of it yet, so it says so and is asked again rather than passing the beacon unchecked.
  if (view && view.pending)
    return { ok: false, why: 'this node is still reading its chain view for that round', later: true };
  if (view && Array.isArray(view.blocks) && view.blocks.length) {
    const key = `${hex(roundIdBytes)}:${view.firstHeight}:${hash ? hex(hash) : 'none'}:${height}`;
    if (!beaconChecks.has(key)) {
      const headers = headersOf(view);
      const named = beaconFromChain(contract, headers);
      if (!named.ok) return { ...named, later: beaconCanCome(contract, roundIdBytes) };   // the view grows, or its tip is replaced
      const agrees = beaconIsTheChains(contract, { hash, height, timeMs: given && given.timeMs }, headers);
      if (!agrees.ok) return { ...agrees, later: true };
      beaconChecks.set(key, true);
      if (beaconChecks.size > 64) beaconChecks.delete(beaconChecks.keys().next().value);
    }
  }

  return { ok: true, hash, height, committeeSeed: seeded.seed, rootsAreOne: seeded.rootsAreOne };
}

/**
 * WHERE THE ROUND'S RANDOMNESS COMES FROM, AND IT IS NOT INVENTED HERE.
 *
 * The seed stopped being a hole: the owner put the world secret on the Entry
 * Contract (e942580) and `replay` now derives H(round_randomness || pubkey ||
 * secret || join_tick) for itself. What it still needs is the first of those
 * four, and section 5A makes it a FUTURE BITCOIN BLOCK HASH - randomness
 * nobody in the round can grind, drawn at a height after committee_time.
 *
 * That is chain state this daemon does not read yet, and a node that made one
 * up would be seeding a world its peers could not reproduce. So the source is
 * asked for and refused when absent, in `replay`'s own words. Nothing here
 * defaults it to zeros, and nothing here draws it.
 */
export const NO_RANDOMNESS_SOURCE = () => undefined;

// kanban #4669: how many rows of one entry that open its commitment #recordHashesOf checks the session-key signature of, per peer answer
const REVEAL_TRIES_PER_PEER = 2;
// A READ THAT CARRIES A RUN'S RECORDS MAY BE LONGER, AND IT HAS A DEADLINE TOO (kanban #1060, measured on seven seats): a stopped seat takes the connection and never answers, and with
// no deadline each one held a seat's receipt pull for 300 s, one peer at a time, past the re-run window's end.
const PEER_DATA_WAIT_MS = 10000;

/**
 * A PEER'S BODY, READ UP TO A CAP (kanban #1507): a seat that answers 200 and trickles its body, or sends a huge one, is
 * cut off - by the caller's AbortSignal for time, by `maxBytes` for memory - and treated as down for this pass.
 */
async function capped(answer, maxBytes) {
  const reader = answer.body.getReader();
  const parts = []; let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > maxBytes) { try { await reader.cancel(); } catch { /* gone already */ } throw new Error(`body over ${maxBytes} bytes`); }
    parts.push(value);
  }
  return Buffer.concat(parts);
}

/**
 * EVERY PEER PULL HAS A DEADLINE AND A SIZE CAP (kanban #1550): a bare fetch() and arrayBuffer() let one peer that
 * answered 200 and then sent a byte every few seconds hold the close for ever - before a played run is signed,
 * #forkFromPeers awaited each peer's /checkpoints in turn, so one bad seat kept every honest seat from signing any
 * run of the round. The signal bounds the connect and the whole body read (PEER_WAIT_MS); a body past `cap` bytes is
 * dropped. A peer that does not answer in time, or answers too much, proves nothing and is treated as down.
 */
const PEER_BODY_MAX_BYTES = 16 * 1024 * 1024;
/** Marks a peer may hold past this seat's own chain in one /checkpoints answer (#1550's cap). */
const PEER_MARKS_AHEAD = 1024;
/** How long one catch-up of an open run stores peers' batches (#8094); what is left comes with the next read. */
const CATCH_UP_STORE_MS = 2000;
/** A catch-up walks a peer's chain at most this long before the loop takes its turn (#8094). */
const CATCH_UP_SLICE_MS = 8;
/** Two catch-up pulls of one open run start this far apart at least (#8094). */
const CATCH_UP_EVERY_MS = 1000;
/** Catch-up pulls that run at one time on a seat, over all rounds and entries (#8094); with no room a read is answered with what the seat holds, as before #8094. */
const CATCH_UP_AT_ONCE = 4;
/** Can a peer's transcript be a run's: not longer than a seat's can be, and its batch count (bytes 67-68) not above one a tick and the leading ones without (kanban #8094). */
export function chainCanBeARun(bytes, blockTicks) {
  if (bytes.length > canonicalMaxBytes(blockTicks) || bytes.length < 69) return false;
  return ((bytes[67] << 8) | bytes[68]) <= blockTicks + MAX_LEADING_TICKLESS_BATCHES;
}
/** A batch's previousHash in its bytes: behind u8 type, u16 version, roundId and entryId (batch.js encodeInputBatch). */
const PREVIOUS_AT = 67, BATCH_HEAD_BYTES = PREVIOUS_AT + 32;
/** A chain that skips held batches says so once in this many, so that its walker can give the loop its turn (kanban #8094). */
const SKIPPED_PER_TURN = 1024;
/** A peer's chain one batch at a time, from byte 69, each behind its u16 length. It ends at the first that runs past the bytes or does not decode; the marks behind are never read (kanban #8094).
 * With `after` (the head a seat holds) the batches before the first that follows it are skipped without being decoded: `skipped.n` counts them (a batch's place in the chain picks its signature),
 * and `null` is yielded once every SKIPPED_PER_TURN of them. */
export function* chainBatches(bytes, after = null, skipped = { n: 0 }) {
  const n = (bytes[67] << 8) | bytes[68];
  let seek = after !== null;
  for (let i = 0, at = 69; i < n && at + 2 <= bytes.length; i++) {
    const end = at + 2 + ((bytes[at] << 8) | bytes[at + 1]);
    if (end > bytes.length) return;
    if (seek) {
      if (end - at - 2 < BATCH_HEAD_BYTES) return;
      let k = 0;
      while (k < 32 && bytes[at + 2 + PREVIOUS_AT + k] === after[k]) k++;
      if (k < 32) { at = end; if (++skipped.n % SKIPPED_PER_TURN === 0) yield null; continue; }
      seek = false;
    }
    let b; try { b = decodeInputBatch(bytes.subarray(at + 2, end)); } catch { return; }
    yield b;
    at = end;
  }
}
/** The transcript hash (hex) a signed result names, or null for a record that does not decode (kanban #1802). */
function namedTranscript(record) {
  try { return hex(decodePlayerResult(splitSignedResult(record).body).transcriptHash); } catch { return null; }
}
/**
 * THE OBJECTION DOOR'S BOUND ON ONE ENTRY'S LIVE-RUN VARIANTS (kanban #1878): distinct inputs carried for one entry's
 * live run that this seat replays when it holds no run reproducing the receipted marks to check them against. Past
 * this many, a further variant is refused by name, unreplayed and without holding the entry SUSPENDED.
 */
export const OBJECTION_VARIANTS_PER_ENTRY = 3;
/** How often one entry's reference run is asked of the committee seats while none is held (kanban #1878). */
const OBJECTION_REFERENCE_RETRY_MS = 30000;
/** While an objection waits for the transcript its signed result names (NAMED_TRANSCRIPT_WAIT_MS): asked again after each try, the next seat while one is slow. */
const NAMED_TRANSCRIPT_RETRY_MS = 5000, NAMED_TRANSCRIPT_NEXT_PEER_MS = 1500;
/** #namedBeyond's answer when the round's window had no time left to ask the seats once. */
const NO_TIME_TO_ASK = Symbol('no time to ask');
/** Entries whose objection-door memory (reference run, variants replayed) is kept at once; the oldest goes first. */
const OBJECTION_MEMORY_ENTRIES = 512;
/** The longest one pull of a first-mark proof takes: its three doors asked one after the other, at every peer at once (#equivocationProven). */
const PULL_LONGEST_MS = 3 * PEER_WAIT_MS;
async function peerFetch(url, waitMs = PEER_WAIT_MS, headers = undefined) {
  return fetch(url, { signal: AbortSignal.timeout(waitMs), ...(headers ? { headers } : {}) });
}
/** kanban #4093 (ruling #4355 part 1): a seat's read of an entry's inputs, signed by its node key - a running shared-world round's doors answer only that */
function seatReadHeaders(round, roundIdBytes, entryIdBytes) {
  try {
    if (!round || !round.identity || !round.identity.secret) return undefined;
    const at = Math.floor(Number(typeof round.now === 'function' ? round.now() : Date.now()));
    const sig = schnorr.sign(inputsReadDigest(roundIdBytes, entryIdBytes, at), round.identity.secret);
    return { [INPUTS_READ_HEADER]: `${hex(round.pubkey)}:${at}:${hex(sig)}` };
  } catch { return undefined; }
}
/** The body of a peer's answer, at most `cap` bytes, read under the fetch's own deadline; throws past the cap (peer-body.js, shared since #1870/#1901). */
const peerBody = (answer, cap = PEER_BODY_MAX_BYTES) => sharedPeerBody(answer, cap);
/**
 * THE FIRST `cap` BYTES OF A PEER'S ANSWER, THE REST NEVER READ (kanban #1632): for an answer whose head is all this
 * seat uses (a peer's /equivocation pairs), so a padded answer is cut, not read whole, and an honest long one still counts.
 */
async function peerHead(answer, cap) {
  if (!answer.body) return new Uint8Array(0);
  const out = new Uint8Array(cap); let n = 0;
  for await (const chunk of answer.body) {
    const take = Math.min(chunk.length, cap - n);
    out.set(chunk.subarray(0, take), n); n += take;
    if (n >= cap) { try { await answer.body.cancel(); } catch { /* gone */ } break; }
  }
  return out.slice(0, n);
}
/**
 * PAIRS TAKEN FROM ONE PEER'S /equivocation (kanban #1632): a fork needs one pair. Before, a peer's answer was read whole
 * and every pair in it ed25519-verified on the seat's one thread - 6000 made-up pairs held it 3.7 s in one stranger's
 * POST /proof-pull, and again at every close. Now each peer gives at most this many.
 */
const EQUIVOCATION_PAIRS_PER_PEER = 32;
/**
 * A PEER'S /entry-void ANSWER IS ONE SMALL JSON OBJECT (kanban #1632, #2163): why, the first mark, the evidence (a signed
 * mark), the seat's own receipt, a receipt per committee seat and an offer per seat. #1632 set 4096, about 3.9 KB away
 * from an honest answer at 7 seats; 64 KB holds an honest one for a committee far past any the census seats, and parses in
 * well under a millisecond. Every reader of the door uses this one cap: verify.js (#equivocationProven, #peerVoidBefore)
 * and server.js lateByPeers through peerEntryVoid.
 */
const ENTRY_VOID_MAX_BYTES = 64 * 1024;
/**
 * ONE PEER'S GET /entry-void, timed and capped (kanban #2163): the parsed answer, or null when the peer holds none (any
 * status but 200). Throws when the peer is down, too slow or answers past ENTRY_VOID_MAX_BYTES - it then proves nothing.
 * Before, server.js lateByPeers read this door with a bare fetch + r.json(): one peer's 120 MB answer, sent inside the
 * 1.5 s timeout, held the seat's thread 4.3 s per /play message carrying a first mark the seat did not hold.
 */
export async function peerEntryVoid(peer, entryIdHex, waitMs = PEER_WAIT_MS) {
  const r = await fetch(`${String(peer).replace(/(?<!\/)\/+$/, '')}/entry-void?entry=${entryIdHex}`, { signal: AbortSignal.timeout(waitMs) });
  if (r.status !== 200) { try { await r.body?.cancel(); } catch { /* gone */ } return null; }
  return JSON.parse(Buffer.from(await peerBody(r, ENTRY_VOID_MAX_BYTES)).toString('utf8'));
}
/**
 * A PEER'S GET /results ANSWER IS BOUNDED (kanban #1634): it was read whole (fetch + arrayBuffer, no #1550 cap) and every
 * record that named the round, the player and a committee key cost a schnorr.verify, all in one synchronous block - one
 * seat answering 4000 copies of a member's result with a bad signature (928 KB) held an honest seat's thread 3.95 s in one
 * close gather of one entry. A peer holds at most one result per committee key, so its answer is at most that many of the
 * largest record (twice over, for slack); past that it is a peer that is down. And each committee key is checked at most
 * once per answer, and not at all when this seat already holds that key's result.
 */
const RESULT_RECORD_MAX_BYTES = RESULT_FRONT_BYTES + RESULT_SIGNATURE_BYTES;
const peerResultsCap = (committeeSize) => 2 * Math.max(1, committeeSize) * RESULT_RECORD_MAX_BYTES;
async function peerJson(answer, cap = PEER_BODY_MAX_BYTES) { return JSON.parse(Buffer.from(await peerBody(answer, cap)).toString('utf8')); }
/** An answer this seat does not read (not 200): its body dropped unread, so a peer cannot make it pile up (kanban #1744). */
async function dropBody(answer) { try { await answer.body?.cancel(); } catch { /* gone */ } }
/** GET /checkpoints of every peer AT ONCE (#1550: in parallel, not one after another), each its bytes or null when down. */
async function peersCheckpoints(peers, roundIdBytes, entryId, cap, waitMs = PEER_WAIT_MS) {
  return Promise.all(peers.map(async (peer) => {
    try {
      const r = await peerFetch(`${peer}/checkpoints?round=${hex(roundIdBytes)}&entry=${hex(entryId)}`, waitMs);
      if (!r.ok) { try { await r.body?.cancel(); } catch { /* gone */ } return { peer, body: null }; }
      return { peer, body: await peerBody(r, cap) };
    } catch { return { peer, body: null }; }   // a peer that is down, slow or too long proves nothing
  }));
}

/**
 * A PEER'S /evidence-blocks ANSWER IS BOUNDED (kanban #1561): at most this many listed records are read from one answer, and an
 * entry's mark keeps at most EVIDENCE_RECORDS_PER_MARK records (one block each) - a committee names far fewer.
 */
const EVIDENCE_PULL_MAX = 65536;
const EVIDENCE_RECORDS_PER_MARK = 64;
/**
 * A MARK THIS SEAT HOLDS NO RECORD OF, BUT HAS CHECKED ITSELF (kanban #1803): an on-time first mark of the entry a peer showed
 * (its refusal, its Void), verified here under the entry's own session key (round.onTimeFirstMark). Its peers' records are
 * kept like a held mark's - at most this many such marks an entry on one pull.
 */
const EVIDENCE_PROVEN_MARKS = 16;

// A FAILED DECIDE IS NOT RUN AGAIN AND AGAIN (kanban #3298, audit hosting-a5-1-1; gap in #2844): the plugin trial decides only a few move sets as a
// fresh thread's first call, so an adapter that spins on one chosen set as its first call passes it, and the seat decides every close on a fresh
// thread - each retryClose of each entry held the seat's main thread ASK_MS again (2032 ms measured), every finality tick, until the window
// ended. Now a decide that failed for a round's exact move list is tried at most DECIDE_TRIES times on this seat (a second try for a slow
// moment); after that the stored failure is answered at once, and the round goes VOID as an undecidable one did before.
export const DECIDE_TRIES = 2;
const DECIDE_FAILED_MAX = 4096;
export function decideBounded(failed, key, run) {
  const had = failed.get(key);
  if (had && had.n >= DECIDE_TRIES) throw new Error(had.why);
  try { return run(); } catch (e) {
    if (failed.size >= DECIDE_FAILED_MAX && !had) failed.delete(failed.keys().next().value);
    failed.set(key, { n: (had ? had.n : 0) + 1, why: `${e.message} (not decided again here: kanban #3298)` });
    throw e;
  }
}
/** decideBounded for a decide whose core is waited for without blocking the seat's thread (kanban #3556). */
export async function decideBoundedAsync(failed, key, run) {
  const had = failed.get(key);
  if (had && had.n >= DECIDE_TRIES) throw new Error(had.why);
  try { return await run(); } catch (e) {
    if (failed.size >= DECIDE_FAILED_MAX && !failed.has(key)) failed.delete(failed.keys().next().value);
    const now = failed.get(key);
    failed.set(key, { n: (now ? now.n : 0) + 1, why: `${e.message} (not decided again here: kanban #3298)` });
    throw e;
  }
}
/**
 * headToHeadResults WITH THE GAME'S DECIDE ASKED WITHOUT BLOCKING (kanban #3556, RCE audit #3552): `decideAsync(moves, config)` answers a
 * promise. The rule stays headToHeadResults' own - it is run once to learn whether and with what the game is asked, and again with
 * its verdict - so the moves the core sees and the results are exactly the synchronous ones.
 */
export async function headToHeadResultsAsync(entries, decideAsync, config, opts) {
  const ASK = Symbol('ask');
  let asked = null;
  try { return headToHeadResults(entries, (moves, cfg) => { asked = { moves, config: cfg }; throw ASK; }, config, opts); }
  catch (e) { if (e !== ASK) throw e; }
  const verdict = await decideAsync(asked.moves, asked.config);
  return headToHeadResults(entries, () => verdict, config, opts);
}

/** How many runs' carry reports a verifier keeps in memory, the newest (kanban #4288). */
export const CARRIED_MAX = 4096;
class CarriedMap extends Map {
  constructor(max) { super(); this.max = max; }
  set(k, v) { if (this.has(k)) this.delete(k); super.set(k, v); if (this.size > this.max) this.delete(this.keys().next().value); return this; }
}
export class Verifier {
  constructor(round, {
    randomnessFor = NO_RANDOMNESS_SOURCE, chainFor = null, pool = new ReplayPool(), peers = [],
    peersFor = null, advertsFor = null, plugins = [], conflictsFor = null,
  } = {}) {
    // `conflictsFor` is no longer consulted (§5A.13, ruled 2026-10-14): no player declares an operator
    this.conflictsFor = conflictsFor;
    // THE GAMES THIS NODE HOSTS (M3 R1): a round's runs are replayed by the core its game installed, or not at all.
    this.plugins = hostedPlugins(plugins);
    /**
     * THE SIGNER NODES' OWN ADVERTISEMENTS, by round: a Map of node key (hex) to the
     * decoded advertisement, whose bond outpoint a slash proof must name. The
     * daemon passes its census's (5A.2 resolves the bodies out of the blocks).
     */
    this.advertsFor = advertsFor;
    /**
     * THE OTHER SIGNER NODES OF ONE ROUND, when the operator named none: a function
     * of the round, because a committee is a round's. The daemon passes the
     * census's own addresses - the signed advertisement in each signer node's bond -
     * which is the record signer node selection already reads. Measured on the regtest
     * rehearsal before it: both daemons' `peers` were [], so a close could ask
     * nobody for anything.
     */
    this.peersFor = peersFor;
    /** What each close carried from its peers, by `round:entry`. */
    // BOUNDED (kanban #4288, audit #4138 q93-longrun-play-1): a report was kept for every run ever closed (6000 runs: 6000 reports) until the
    // daemon restarted. The newest CARRIED_MAX are kept (a report set again moves to the newest end); one gone reads as no peers' carry
    this.carried = new CarriedMap(CARRIED_MAX);
    /** The first-mark pulls other doors have open, by `round:entry` (kanban #8051). */
    this.openPulls = new Map();
    this.round = round;
    this.randomnessFor = randomnessFor;
    /** The chain this node has, so the beacon it closes on can be checked. */
    this.chainFor = chainFor;
    /**
     * THE OTHER SIGNER NODES, as base URLs. A node's committee is named in the round
     * contract by KEY, and a key is not an address: 25.1 makes finding an
     * address discovery's job, which is not this letter's. So the operator
     * says where its peers are and the CONTRACT still says whose signatures
     * count - a peer that is not on the committee can answer all it likes and
     * still not be a signer node.
     */
    this.peers = peers;
    /** The committee seed each closed round derived, by round id. */
    // kanban #4794: every close and every retry set one for the life of the daemon and nothing let one go; the
    // newest CARRIED_MAX are kept, as `carried` is since #4288 (nothing in src reads it - it is for inspection)
    this.seeds = new CarriedMap(CARRIED_MAX);
    this.pool = pool;
    /** What the last close produced, so a caller can wait for it or read it. */
    this.done = [];
    /** What it QUEUED, and how - so a node can be asked what it thought it had. */
    this.queued = [];
    // THE OBJECTION DOOR'S BOUNDS (audit): one check in flight per entry, and each replayed run kept by its bytes
    this.objectionTurns = new Map();
    this.objectionReplays = new Map();
    this.objectionReplayCount = 0;
    // PER ENTRY (kanban #1878): the run remembered as reproducing its receipted marks, the keys known to reproduce them,
    // the carried variants replayed, and when the committee seats were last asked for a reference
    this.objectionMemory = new Map();
    this.latePostingSaid = new Set();
    // ONE RETRY IN FLIGHT PER RUN (kanban #1569): a retry asked for while one for the same run is replaying gets that one.
    this.retrying = new Map();
    // WHO IS IN A HEAD-TO-HEAD ROUND, KNOWN BEFORE ANY RETRY SIGNS IT (kanban #2295, #1755, #1071): the server sets this to a
    // predicate (roundIdBytes) -> true once its close has learned the round's members (membersKnown). A head-to-head round is
    // signed by retry / retryClose only after that: a player's own checkpoint receipt over /play reached retry's #headToHeadClose
    // with no members check, and a seat short of the second entry signed VOID 0 for a two-player round alone. Unset (a verifier
    // made without a server), nothing is gated.
    this.membersSettled = null;
    /** The last close's whole sequence: replays, then the asking. */
    this.settling = Promise.resolve([]);
  }

  /**
   * QUEUE EVERY STORED ENTRY OF A ROUND THAT HAS JUST CLOSED.
   *
   * The objected ones go in objected, which is all the pool needs to put them
   * first; it is the node's own table that says so, not the caller.
   *
   * Returns a promise per entry so a daemon can ignore them and a test can
   * wait. Nothing is thrown at the socket that closed the round: a replay that
   * cannot run is a fact to record, not an error to hand back to whoever said
   * "close".
   */
  onRoundClosed(roundIdBytes) {
    const row = this.round.get(roundIdBytes);
    if (!row) return [];
    const contract = decodeRoundContract(new Uint8Array(row.contract));
    // AN ATTESTED ROUND HAS NO RUN TO REPLAY (§0A.7a): its result is its attestors' outcome (POST /outcome),
    // so its close queues nothing - no beacon, no receipts, no worker
    if (this.#attested(contract)) { this.queued = []; return []; }
    // A HEAD-TO-HEAD ROUND HAS NO RUN EITHER: its close is its reveal deadline, and every entry's result is
    // decided over all the round's reveals at once - by the game's decide adapter - then signed as a replayed result is
    const h2h = this.#headToHead(contract);
    if (h2h) { this.queued = []; const work = this.#headToHeadClose(roundIdBytes, contract, h2h); this.done = work; return work; }

    this.queued = [];
    const work = this.round.entriesOf(roundIdBytes).map(({ entryId, entry }) => {
      // THE BEACON BEFORE THE REPLAY. A round whose committee could have been
      // ground is not a round to spend a worker on, and it is certainly not
      // one to sign a result for.
      const beacon = timed(`close beacon ${hex(entryId).slice(0, 8)}`,
        () => beaconFor(this.randomnessFor, contract, roundIdBytes, entry, entryId, this.chainFor), { over: 20 });
      if (!beacon.ok) {
        this.queued.push({ entryId, objected: false, refused: beacon.why });
        return Promise.resolve({ entryId, stored: false, why: beacon.why });
      }
      this.seeds.set(hex(roundIdBytes), beacon.committeeSeed);

      // THE WORKER READS THE RUN WHEN THERE IS A FILE TO READ IT FROM (2026-09-17 19:15): this loop feeds
      // pictured trucks, and a stored run's rows are not its work. A store with no file - a test's ':memory:' - is
      // read here as before.
      const run = this.#runFor(roundIdBytes, entryId);
      const inputs = this.#inputsNow(roundIdBytes, entryId);
      const objected = this.round.objected(roundIdBytes, entryId);
      this.queued.push({ entryId, objected });
      // THE PEERS' RECEIPTS BEFORE THE CANONICAL CHAIN IS TAKEN (13C). Each
      // signer node receipts a mark itself and keeps only its own half, so a node
      // that asked nobody could never hold T of them. Pulled here, by the
      // node, and not trusted to the client: a losing player who withheld
      // receipts would reach no-quorum and a VOID refund.
      return timed(`close carryReceipts ${hex(entryId).slice(0, 8)}`, () => this.carryReceipts(roundIdBytes, entryId))
        .then(() => timed(`close hand to worker ${hex(entryId).slice(0, 8)}`, () => this.pool.submit({ core: this.#coreOf(roundIdBytes),
        key: `${hex(roundIdBytes)}:${hex(entryId)}`,
        objected,
        ...run,
        entry,
        // The WORLD seed's half of the same published value.
        options: { roundRandomness: beacon.hash },
      }))).then((answer) => timed(`close keep and sign ${hex(entryId).slice(0, 8)}`,
        () => this.#keep({ roundIdBytes, entryId, entry, contract, answer, inputs,
          options: { roundRandomness: beacon.hash } }), { over: 20 }));
    });

    this.done = work;
    return work;
  }

  /**
   * WHO TO ASK ABOUT ONE ROUND. A list the operator gave wins; otherwise the
   * round's own committee, from the census (`peersFor`); otherwise nobody.
   */
  peersOf(roundIdBytes) {
    if (this.peers && this.peers.length) return this.peers;
    if (typeof this.peersFor !== 'function') return [];
    try { return this.peersFor(roundIdBytes) || []; } catch { return []; }
  }

  /**
   * TAKE EVERY PEER'S RECEIPTS FOR ONE RUN, EACH THROUGH `takeReceipt`.
   *
   * Nothing is believed on arrival: `takeReceipt` stores a record only if the
   * mark is one this node holds, the signer is assigned to this round, and the
   * signature verifies - the same three checks as ever. A peer that is down is
   * named and skipped, never fatal: the next peer may carry what this one
   * could not. Kept in `carried` so a close can say what it was offered.
   */
  async carryReceipts(roundIdBytes, entryIdBytes) {
    // `ignored` (kanban #2661, #1489 r2-play-1): what shows no start - bytes that are no receipt, a signature that does not verify.
    // #neverStarted reads `refused` as doubt that the player started; one junk answer (144 zero bytes: "not a checkpoint receipt") put
    // there kept every walk-away of the round from FORFEIT at every honest seat. Such lines are kept apart and are not doubt.
    const report = { taken: 0, refused: [], ignored: [], down: [], answered: 0 };
    // WHO MAY HAVE SIGNED A RECORD WORTH A VERIFY (kanban #2151, #1489 audit44 refute of #1636): the round's assigned
    // committee, read once per carry. #1636 bounded only the records that FAIL to verify: a peer answering records that
    // each verify under a fresh key for a random mark passed the per-(mark, signer) dedupe every time, so every one of
    // up to ~130,000 per answer cost a schnorr verify and four SQL statements on the foreign path, at every close and
    // retry, and flushed every real divergence signal out of foreign_receipts (FOREIGN_RECEIPTS_KEPT). takeReceipt
    // refuses an off-committee signer for a mark this seat holds anyway; here it is refused before any curve work, for
    // a mark this seat does not hold too (a stranger's key is no divergence signal). A record for a mark this seat
    // holds under another entry is not this answer's business and is skipped unverified, and at most one committee's
    // worth of records for marks this seat has not got are filed per answer (the divergence signal needs one, not a
    // table full). An honest peer's answer (GET /receipts: its committee receipts for THIS entry's marks) is taken whole.
    const committee = typeof this.round.signerNodes === 'function' ? this.round.signerNodes(roundIdBytes).map((k) => hex(k)) : null;
    const onCommittee = committee && committee.length ? new Set(committee) : null;
    const foreignPerAnswer = onCommittee ? onCommittee.size : RECEIPTS_PER_TURN;
    const whose = typeof this.round.markOfEntry === 'function'
      ? (id) => this.round.markOfEntry(roundIdBytes, entryIdBytes, id) : () => 'entry';
    for (const peer of this.peersOf(roundIdBytes)) {
      let body;
      try {
        const answer = await peerFetch(`${peer}/receipts?round=${hex(roundIdBytes)}&entry=${hex(entryIdBytes)}`, PEER_DATA_WAIT_MS);
        if (!answer.ok) { report.down.push(`${peer}: answered ${answer.status}`); continue; }
        body = await peerBody(answer);
        report.answered++;
      } catch (e) { report.down.push(`${peer}: ${e.message}`); continue; }
      // THE RECEIPTS A PEER SENT, TAKEN INTO THE STORE - the continuation after that peer answered, and the last
      // unnamed one on this chain (2026-09-17 19:15, the ghost lag): stalls of 299-377 ms named only 6-9 ms of
      // frame work and left 190-250 ms of this thread's processor unaccounted. Each receipt is checked and written
      // here, per peer, per entry, at the close and at every retry.
      //
      // BOUNDED IN WORK, NOT ONLY IN BYTES (kanban #1636): #1550 capped the body at 16 MB, but every record that was not
      // byte-equal to a stored receipt cost a schnorr verify, all of them in one block - one seat answering 4000 copies of
      // a real receipt with one signature byte changed held this thread 2.6 s per entry, at every close and retry (about
      // 130,000 fit under the cap). Now each (mark, signer) is taken at most once per answer, a peer whose record does not
      // verify is read no further (an honest seat serves only receipts it verified itself), and the loop is given back
      // between batches of RECEIPTS_PER_TURN records.
      const seen = new Set();
      const skipped = { offCommittee: 0, otherEntry: 0, foreignOver: 0 };
      let foreign = 0;
      let at = 0;
      while (at + SIGNED_RECEIPT_BYTES <= body.length) {
        let stop = false;
        timed(`close take receipts ${hex(entryIdBytes).slice(0, 8)}`, () => {
          for (let n = 0; n < RECEIPTS_PER_TURN && at + SIGNED_RECEIPT_BYTES <= body.length; n++, at += SIGNED_RECEIPT_BYTES) {
            const one = body.slice(at, at + SIGNED_RECEIPT_BYTES);
            let r = null;
            try {
              r = decodeCheckpointReceipt(splitSignedReceipt(one).body);
              const key = `${hex(r.checkpointId)}:${hex(r.nodePubkey)}`;
              if (seen.has(key)) continue;
              seen.add(key);
              if (onCommittee && !onCommittee.has(hex(r.nodePubkey))) { skipped.offCommittee++; continue; }
              const held = whose(r.checkpointId);
              if (held === 'other') { skipped.otherEntry++; continue; }
              if (held === null && ++foreign > foreignPerAnswer) { skipped.foreignOver++; continue; }
              this.round.takeReceipt(one);
              report.taken++;
            } catch (e) {
              // no receipt at all, or one whose signature does not verify: nothing that shows a start (kanban #2661)
              // AND READ NO FURTHER (kanban #4724): an honest seat serves only receipts it decoded and verified itself, so a record
              // that is no receipt at all ends that peer's answer like a failing signature does. Read on, 16 MiB of zero records
              // put ~120,000 lines into one run's report (kept in `carried` for the newest 4096 runs): ~20 MB per entry closed,
              // an honest seat's heap grew until it died. Now one line per peer's answer, at most.
              if (!r || /does not verify/.test(e.message)) { report.ignored.push(`${peer}: ${e.message}`); stop = true; at = body.length; break; }
              report.refused.push(`${peer}: ${e.message}`);
              // kanban #2551: which mark a receipt for a mark this node has not got names - the close asks whether it is this entry's
              if (r && /a mark this node has not got/.test(e.message)) (report.foreign ||= []).push({ peer, at: report.refused.length - 1, markId: hex(r.checkpointId) });
              if (/does not verify/.test(e.message)) { stop = true; at = body.length; break; }
            }
          }
        }, { over: 20 });
        if (stop || at + SIGNED_RECEIPT_BYTES > body.length) break;
        await new Promise((r) => setImmediate(r));
      }
      // NAMED ONCE PER PEER, NOT ONCE PER RECORD: what was skipped unverified, so a close still says what it was offered
      // IGNORED, NOT REFUSED (kanban #4806, regression of #2661): a record skipped unverified shows no start - one seat appending
      // one receipt under a made-up key (or a real receipt of another entry's mark) put a line into `refused`, and #neverStarted
      // read it as doubt: no honest seat signed a walk-away FORFEIT, the entry went no-quorum VOID and the stake was refunded.
      // The over-the-cap foreign records follow the first committee's worth, which stay in `refused` for #placeForeign to place.
      if (skipped.offCommittee) report.ignored.push(`${peer}: ${skipped.offCommittee} receipts from signers off this round's committee, skipped unverified`);
      if (skipped.otherEntry) report.ignored.push(`${peer}: ${skipped.otherEntry} receipts for marks of another entry, skipped unverified`);
      if (skipped.foreignOver) report.ignored.push(`${peer}: ${skipped.foreignOver} more receipts for marks this node has not got than one committee's worth (${foreignPerAnswer}), skipped unverified`);
    }
    // AND ANY SIGNER NODE'S REFUSED FIRST MARK (M3.3-34): the player's own on-time first
    // mark that a signer node, up, refused - checked here (round.onTimeFirstMark). It
    // shows the player started, so the close does not read a walk-away.
    report.refusedMarks = [];
    for (const peer of this.peersOf(roundIdBytes)) {
      try {
        const r = await peerFetch(`${peer}/refused-first-mark?entry=${hex(entryIdBytes)}`);
        if (r.status !== 200) continue;
        const got = await peerJson(r);
        // A PEER'S REFUSAL THE PLAYER CAUSED (kanban #2411: a first mark sent without its batches) shows no up seat refusing
        // - a peer on an earlier build still keeps and serves one, and it is not counted here
        if (playerCausedRefusal(got.why)) continue;
        const c = this.round.onTimeFirstMark(Uint8Array.from(Buffer.from(String(got.mark || ''), 'hex')));
        if (c && hex(c.entryId) === hex(entryIdBytes)) report.refusedMarks.push({ peer, why: String(got.why || '').slice(0, 120), markId: markIdOf(c) });
      } catch { /* a signer node that cannot answer shows nothing */ }
    }
    this.carried.set(`${hex(roundIdBytes)}:${hex(entryIdBytes)}`, report);
    return report;
  }

  /**
   * SIGN WHAT THE REPLAY FOUND, AND KEEP IT.
   *
   * The canonical transcript is the one section 13 says is replayed and 13C
   * defines - the prefix of marks the committee receipted - so it is what the
   * result's `transcript_hash` is taken over. A run with no canonical
   * transcript yet is not signed, and the reason is carried back rather than
   * swallowed: a node that signed over the rows it happened to hold would be
   * signing a different object from the one its peers signed.
   */
  //
  // §15 AT THE CLOSE (ruled 2026-09-12): A TRANSCRIPT THAT STOPS BECOMES A
  // DETERMINISTIC RESULT, never a refund. This is only ever called on a close,
  // so a run still LIVE here had its checkpoints stop before the close: it ends
  // at its last receipted checkpoint, FAILED, scored there. And an entry that
  // never started - no mark at this signer node or any other, no ENTRY_VOID, no late
  // start already FORFEIT at the door - is FORFEIT, score 0, over the empty
  // receipted transcript. Measured before: both came to no result at all, and
  // the stake lock went back to the player at its expiry (no-mark-probe.mjs).
  async #keep(args) {
    return timed(`close keep ${hex(args.entryId).slice(0, 8)}`, () => this.#kept(args), { over: 20 });
  }

  /** The inputs of a run as this seat holds them now, as one word: noted before a replay reads them (kanban #7400). */
  #inputsNow(roundIdBytes, entryId) {
    return typeof this.round.inputsStamp === 'function' ? this.round.inputsStamp(roundIdBytes, entryId) : null;
  }

  /**
   * DID THE RUN MOVE SINCE IT WAS READ (kanban #7400)? A replay, and the peers asked after it, take seconds; the player's last batch, its
   * final mark or the receipts that carry it may land meanwhile, and the answer would be signed for a run this seat no longer holds - a
   * whole DELIVERED run as FAILED, for good. Read in the same turn as the signature. `carried`: the transcript the result is signed over;
   * `inputs`: the inputs the answer was made from (null: not asked). At most MOVED_TRIES times a run, so nobody can put a close off for ever.
   */
  #moved(roundIdBytes, entryId, { carried, inputs = null }) {
    const now = typeof this.round.carriedStamp === 'function' ? this.round.carriedStamp(roundIdBytes, entryId) : carried;
    const what = now !== carried ? 'its carried marks' : inputs !== null && this.#inputsNow(roundIdBytes, entryId) !== inputs ? 'its inputs' : null;
    if (!this.movedTries) this.movedTries = new Map();
    const k = hex(entryId);
    const tries = (this.movedTries.get(k) || 0) + 1;
    if (!what || tries > MOVED_TRIES) { this.movedTries.delete(k); return null; }
    this.movedTries.set(k, tries);
    console.log(`[close] ${k.slice(0, 16)}: ${what} changed here while the run was replayed: nothing signed, the close is read again (kanban #7400)`);
    return { entryId, stored: false, waiting: true, heldBack: true, why: `${what} changed here while the run was replayed: the close is read again` };
  }

  /**
   * THE WORLD THIS RUN WAS PLAYED IN (kanban #6143). Every player's world is drawn from the round's beacon. A reorg past the round's depth names
   * another block, and a run played before it was replayed in the world of the new one: an honest DELIVERED run was signed FAILED 0. A page reads the
   * beacon from the headers as they stand when it starts, so of one round some runs belong to the old world and some to the new: each run's own
   * receipted marks say which. Asked only where this seat named another beacon for the round before: the present one where its replay
   * reproduces every carried mark, else the former one that does, else the present one as ever (a mark over a false state decides nothing here).
   * Answers { hash, answer }: `answer` that world's replay, null where the present world stands.
   */
  async #worldOf(roundIdBytes, entryId, entry, hash, canonical) {
    const stays = { hash, answer: null };
    const left = typeof this.round.beaconsLeft === 'function' ? this.round.beaconsLeft(roundIdBytes, hash) : [];
    if (!left.length || !canonical || !(canonical.bytes instanceof Uint8Array)) return stays;
    const marks = decodeTranscript(canonical.bytes).marks.map((m) => { const c = decodeCheckpoint(splitSignedMark(m).body); return { tick: c.tick, stateHash: c.stateHash }; });
    const under = (h) => this.pool.submit({ core: this.#coreOf(roundIdBytes), key: `${hex(roundIdBytes)}:${hex(entryId)}:world:${++retryJobs}`, objected: false,
      ...this.#runFor(roundIdBytes, entryId), entry, options: { roundRandomness: h, marks } });
    const reproduces = (a) => !!(a && a.ok && (a.divergedAt === null || a.divergedAt === undefined) && !(a.unchecked > 0));
    if (reproduces(await under(hash))) return stays;
    for (const h of left) {
      const answer = await under(h);
      if (!reproduces(answer)) continue;
      console.log(`[close] ${hex(entryId).slice(0, 16)}: played in the world of beacon ${hex(h).slice(0, 16)}, which a reorg replaced - its receipted marks say so (kanban #6143)`);
      return { hash: h, answer };
    }
    return stays;
  }

  /**
   * A RUN WHOSE CARRIED MARKS COMMIT TO NO INPUT, WHERE THE REPLAY HAS NO ANSWER (kanban #7199, the way around #3762): a player who sent one first
   * mark over GENESIS and no batch at all left nothing to replay, so the close ended at "no ticks" before it came to #3762's rule - no seat signed,
   * the entry went VOID and a walk-away had its stake back. That rule decides it as it does once a batch is stored: FORFEIT, score 0, over the same
   * canonical transcript. NOT WHERE THIS SEAT MAY BE THE ONE THAT MISSED THE RUN (down after the first mark, or cut off from the player): while any
   * peer shows a receipt for a mark this seat has not got, or a threshold of them cannot be reached, nothing is decided here, as before.
   * WHAT COUNTS IS THE TICKS the carried marks commit to, not the batches: a batch may carry none, and a run of such batches holds no input either.
   * NOR WHILE THIS SEAT CANNOT SAY YET (`notReady`: no level of the day round here, replay.js): it is asked again, and decides then.
   */
  #genesisRun(roundIdBytes, entryId, contract, canonical, answer) {
    if (!canonical || answer.notReady || !decidesGenesisRun(contract.protocolVersion) || decodeTranscript(canonical.bytes).batches.some((b) => b.ticks.length)) return false;
    const carried = this.carried.get(`${hex(roundIdBytes)}:${hex(entryId)}`);
    const line = this.round.startLine(roundIdBytes, entryId);
    if (!carried || !line) return false;
    return !(carried.foreign && carried.foreign.length) && this.#unreached(roundIdBytes, carried) < line.needed;
  }

  /** The canonical transcript held here, or null. */
  #canonicalOf(roundIdBytes, entryId) { try { return this.round.canonicalTranscript(roundIdBytes, entryId); } catch { return null; } }

  async #kept({ roundIdBytes, entryId, entry, contract, answer, inputs = null, options, retried = false }) {
    // A HEAD-TO-HEAD ENTRY IS NEVER KEPT AS A RUN (kanban #1586): it has no marks, so every rule below - above all #neverStarted's
    // FORFEIT over the empty transcript - would sign a player who revealed in time as one who never played. Only
    // #headToHeadClose signs it.
    if (this.#headToHead(contract)) return { entryId, stored: false, why: 'a head-to-head entry is signed from the round\'s reveals, not kept as a run' };
    await this.#lowestCopies(roundIdBytes, entryId);
    let canonical = null;
    let noCanonical = null;
    const carriedAt = typeof this.round.carriedStamp === 'function' ? this.round.carriedStamp(roundIdBytes, entryId) : null;
    try { canonical = this.round.canonicalTranscript(roundIdBytes, entryId); }
    catch (err) { noCanonical = err.message; }

    // A SIGNER NODE THAT COULD NOT REACH A PEER WHOSE RECEIPTS COULD LENGTHEN THE
    // RECEIPTED TRANSCRIPT cannot know that transcript, so it signs nothing and
    // waits: the finality watch tries the close again (retryClose). Measured on
    // the Daily (round a09ce9a5): signer node B down at the end, signer node A signed a played
    // run over the one mark it held B's receipt of, signer node B later signed the same
    // run over all 94 - two transcripts, never 2 of 2, stuck. A peer whose
    // receipts could not change it (the prefix already whole, or too few signer nodes
    // down to carry the next mark) stops nothing. An entry with no mark here
    // waits while any signer node is down: that signer node may hold the first mark - and so
    // does a late start's (M3.3-34, ruled): a signer node holding only a late first
    // mark cannot know that a signer node it cannot reach holds no on-time one.
    const carried = this.carried.get(`${hex(roundIdBytes)}:${hex(entryId)}`);
    const down = this.#unreached(roundIdBytes, carried);
    const noMarkHere = !this.round.firstMarkHeld(roundIdBytes, entryId);
    // A PROOF OF TWO FIRST MARKS HELD HERE waits on nobody (§13B; M3.3-34, a
    // signer node that stays down): no transcript a down signer node holds can unmake it.
    if (down && !this.round.provenTwoFirstMarks(roundIdBytes, entryId) && (noMarkHere ? !this.round.entryVoid(entryId)
      : this.#mightGrow(roundIdBytes, entryId, down))) {
      // SIGNED HERE ALREADY, AT THE DOOR (kanban #6076, devnet round 457eebfb): a player who never started is signed FORFEIT soon after the start. With one
      // signer node down at the close he was answered `waiting`, so the close asked no seat for its result of him and the finality watch never did either: six
      // living seats held one signature each, no quorum, and the winner's money stayed. This seat signs nothing more; what it signed goes the usual way
      const own = this.#ownSigned(roundIdBytes, entryId);
      if (own) return own;
      const why = `waiting on ${down} signer node(s): ${(carried && carried.down.length ? carried.down.join('; ') : 'none of them answered').slice(0, 160)}`
        + `${noCanonical ? ` - ${noCanonical}` : ''}`;
      // PAST THE RESULT WINDOW, still unable to retrieve the transcript: §13C decides (07:49).
      return (await this.#unretrievedPastWindow(roundIdBytes, entryId, contract, why)) || { entryId, stored: false, waiting: true, why };
    }

    // §13C, ONE SIGNER NODE REFUSED (M3.3-34): no mark carried at the threshold, every
    // signer node answered, and the signer nodes it is short of were up and refused the
    // on-time first mark - held until the result window passes, then VOID (or
    // FORFEIT on proven equivocation), decided here once.
    // §13B BEFORE ANY RESULT: a signer node holding the proof of two first marks signs
    // no run for that entry - the no-quorum rule decides it FORFEIT after the
    // window. Measured before on 5 of 7 (an outage-VOID, a second first mark,
    // the one signer node that refused it down): six signer nodes signed FAILED over a
    // transcript the late-taken first mark made canonical - four of them holding
    // the proof - the results never agreed, no signer node settled, and the hold went
    // back to the player at its expiry (98000 msat).
    const voided = !!this.round.entryVoid(entryId);
    if (!canonical || voided || this.round.provenTwoFirstMarks(roundIdBytes, entryId)) {
      const nq = await this.#noQuorum(roundIdBytes, entryId, contract, down);
      if (nq) return nq;
    }
    // AN ENTRY THIS SIGNER NODE HOLDS ENTRY_VOID (§16) GETS NO RUN SIGNED HERE (M3.3-34,
    // ruled 2026-09-13): two first marks stay FORFEIT (the no-quorum rule just
    // above); anything else is the Void. Measured before on 5 of 7: signer nodes 0-3
    // voided on a real outage, the down signer nodes were caught up late, and all seven
    // signed FAILED over the late-carried mark - the hold settled into the pool.
    if (voided && !this.round.provenTwoFirstMarks(roundIdBytes, entryId))
      return { entryId, stored: false, why: 'this signer node holds the entry ENTRY_VOID (§16): it signs no run for it' };
    if (!canonical) await this.#placeForeign(roundIdBytes, entryId, entry);
    if (!canonical && this.#neverStarted(roundIdBytes, entryId)) {
      const ruled = stoppedOutcome({ receiptedMarks: 0, deadlinePassed: true });
      return this.#sign({ roundIdBytes, entryId, entry, contract, retried,
        // No core is stepped for a run that never started - §15 rules it over the empty transcript - so the
        // answer names the core this signer node holds for the round (M3 R1): a signer node that holds none signs nothing.
        answer: { ok: true, outcome: ruled.outcome, score: 0, coreHash: this.#coreOf(roundIdBytes)?.hash },
        transcript: this.#unstarted(roundIdBytes, entryId) });
    }
    if (canonical) {
      const world = await this.#worldOf(roundIdBytes, entryId, entry, options.roundRandomness, canonical);
      if (world.answer) { answer = world.answer; options = { ...options, roundRandomness: world.hash }; }
    }
    if (!answer.ok && this.#genesisRun(roundIdBytes, entryId, contract, canonical, answer)) answer = { ok: true, outcome: 'FORFEIT', score: 0, coreHash: this.#coreOf(roundIdBytes)?.hash };
    if (!answer.ok) return { entryId, stored: false, why: answer.why };
    if (!canonical) return { entryId, stored: false, why: noCanonical };
    // §13B AT ANY TICK (RULED 2026-10-04): "a player who publishes two different checkpoints for the
    // same tick, or two chains that diverge at any tick, forfeits the entry". Before signing the run, this seat looks for
    // the proof - its own store, and every peer's /equivocation pulled and checked (provesEquivocation, unchanged; a fork
    // sent to different seats reaches each) - and holding it signs FORFEIT, score 0, over the canonical transcript, not
    // the run. Before: only two FIRST marks diverted; a fork at a later tick was stored and the run signed as ever.
    {
      if (!this.round.provenFork(roundIdBytes, entryId)) await this.#equivocationProven(roundIdBytes, entryId);
      if (!this.round.provenFork(roundIdBytes, entryId)) await this.#forkFromPeers(roundIdBytes, entryId, entry.sessionPubkey);
      const fork = this.round.provenFork(roundIdBytes, entryId);
      if (fork) {
        console.log(`[close] ${hex(entryId).slice(0, 16)} FORFEIT: two chains at tick ${fork.tick} (§13B)`);
        return this.#sign({ roundIdBytes, entryId, entry, contract, retried,
          answer: { ok: true, outcome: 'FORFEIT', score: 0, coreHash: this.#coreOf(roundIdBytes)?.hash },
          transcript: canonical, stopped: true });
      }
    }
    // §13D COPIED RUN (kanban #3615, RULED 2026-11-24; #3612): in a shared-world round of protocol 39 or later, an entry whose inputs at
    // tick - joinTick share an earlier joiner's first 32 input changes (#3663: same relative tick, same word), is signed FORFEIT, score 0,
    // over its canonical transcript - compared with every earlier-joined entry's canonical transcript this seat holds. Every other round,
    // and the earlier entry, close as before.
    {
      const copy = this.copiedRunOf(roundIdBytes, entryId, canonical);
      if (copy) {
        console.log(`[close] ${hex(entryId).slice(0, 16)} FORFEIT: copied run of ${copy.of.slice(0, 16)} (§13D)`);
        return this.#sign({ roundIdBytes, entryId, entry, contract, retried,
          answer: { ok: true, outcome: 'FORFEIT', score: 0, coreHash: this.#coreOf(roundIdBytes)?.hash },
          transcript: canonical, stopped: true });
      }
    }
    // A HELD-BACK FINAL MARK (ruled 2026-09-23): a run that would be signed as a stopped transcript, while a peer
    // holds the run's final mark over inputs this signer node is short of, is not signed yet - its close does not
    // end the window; the settlement's combine does. Only this case; every other stopped run is signed as ever.
    // ONE CHECK, WHATEVER THE REPLAY SAID (ruled 2026-09-24): a DELIVERED signature is over the transcript that holds
    // the final mark, so a node short the mark - its inputs short or whole - does not sign until it has it.
    const held = await this.#holdBack(roundIdBytes, entryId, entry, answer);
    if (held && !held.signStopped) return held;
    // THE COMBINE CAME FIRST while this node still lacked the final mark: the stopped transcript is signed - never a
    // DELIVERED over a transcript without the mark (ruled 2026-09-23/24).
    if (held && held.signStopped) {
      // WHERE NOTHING IS CUT THE REPLAY'S OWN ANSWER STANDS (kanban #7074): the carried transcript is then the whole run this seat holds, and
      // "stopped" is no outcome of it - signed so, a complete DELIVERED run went out FAILED over the very transcript that delivers.
      const stoppedAt = await this.#atLastMark(roundIdBytes, entryId, entry, answer, canonical, options);
      return this.#moved(roundIdBytes, entryId, { carried: carriedAt, inputs: stoppedAt === answer ? inputs : null }) || this.#sign({ roundIdBytes, entryId, entry, contract, retried, answer: stoppedAt, transcript: canonical, stopped: true });
    }
    // AND THE SIGNER NODE THAT HOLDS THE FINAL MARK'S ASK, while that mark is not yet carried because a peer is short
    // of its inputs: its close does not end the window either, so both sign over the same transcript (measured: A
    // signed at its close without the final mark, B after its catch-up with it - two hashes, never 2 of 2). Only the
    // run's final mark (the end of the inputs held here), only until the settlement is combined.
    // A DELIVERED RUN ONLY: a player who kept its last inputs from one node would otherwise hold a pair of nodes open on
    // a run it lost (§15: closing the browser does not escape a losing stake).
    const pendingFinal = answer.outcome === 'DELIVERED' ? this.round.pendingFinalMark(roundIdBytes, entryId) : null;
    if (pendingFinal) {
      // THIS HOLD HAS AN END THE PLAYER CANNOT MOVE TOO (kanban #3212, #1489 refute of #2980 s2-2): the player sent its last mark to this seat
      // only and stopped; the settlement never combines while the run is not final, so this seat held its DELIVERED close for good (240+
      // attempts measured) while the peer signed the stopped transcript. A peer whose inputs are whole now takes the mark from here
      // (#holdBack); a peer short of them signs the stopped transcript HELD_FINAL_ASK_MS after its hold began. Twice that long after this
      // seat first saw its hold (round clock or this process's clock, never past half the round's objection window), the mark still not
      // carried, this seat signs that same stopped transcript - at its last carried mark, never a DELIVERED without the mark's receipts.
      const k = `${hex(roundIdBytes)}:${hex(entryId)}`;
      if (!this.pendingSeen) this.pendingSeen = new Map();
      if (!this.pendingSeen.has(k)) this.pendingSeen.set(k, { round: this.round.now(), here: Date.now() });
      if (!(await this.#combined(roundIdBytes))) {
        const seen = this.pendingSeen.get(k);
        if (this.round.now() - seen.round <= 2 * this.#heldLimit(roundIdBytes) && Date.now() - seen.here <= 2 * this.#heldLimit(roundIdBytes))
          return { entryId, stored: false, waiting: true, heldBack: true,
            why: `holding back the close: the run's final mark at tick ${pendingFinal.tick} is carried by ${pendingFinal.receipts} of the ${pendingFinal.need} it needs` };
        this.pendingSeen.delete(k);
        const stoppedAt = await this.#atLastMark(roundIdBytes, entryId, entry, answer, canonical, options);
        return this.#moved(roundIdBytes, entryId, { carried: carriedAt, inputs: stoppedAt === answer ? inputs : null }) || this.#sign({ roundIdBytes, entryId, entry, contract, retried, answer: stoppedAt, transcript: canonical, stopped: true });
      }
      this.pendingSeen.delete(k);
    }
    // EVERY CLOSE AT THE LAST CARRIED MARK, WHATEVER THE FULL REPLAY REACHED (kanban #3372, audit play-a6-3-1, high): only a LIVE replay was
    // cut back; a player who sent the rest of the run, no mark, to some seats only had those seats sign DELIVERED (or a crash) over the same
    // canonical transcript the others signed FAILED - two results, no threshold, the run VOID. Ticks no mark carried decide nothing; a run
    // whose last carried mark is at its last stored tick (a carried final mark) is signed as the replay said (#atLastMark: nothing to cut).
    const scored = await this.#atLastMark(roundIdBytes, entryId, entry, answer, canonical, options);
    return this.#moved(roundIdBytes, entryId, { carried: carriedAt, inputs }) || this.#sign({ roundIdBytes, entryId, entry, contract, retried, answer: scored, transcript: canonical, stopped: true });
  }

  /**
   * A FORK SENT TO DIFFERENT SEATS (§13B;: "A fork sent to different seats still reaches both"). A player who
   * sends mark X only here and a different mark Y at the same tick (or from the same parent) only to a peer leaves no
   * seat holding both - so no seat's /equivocation has the pair to pull. Each peer's receipted marks (GET /checkpoints)
   * are set against this seat's own: a mark at the same tick, or naming the same parent, with another id, checked by
   * provesEquivocation unchanged, is kept as a fork pair (served at /equivocation from then on). Nothing else is taken.
   */
  /**
   * THE PEERS' COPIES OF THIS RUN'S MARKS, BEFORE IT IS SIGNED (kanban #4321, ruling #4400 B): a player who signed one mark twice (two
   * Ed25519 nonces) and sent one copy to some seats and the other to the rest split the transcript hash and voided the run. Each peer's
   * receipted marks (GET /checkpoints) are offered to the store, which keeps the lowest valid signature per mark id (round.offerMarkCopy);
   * seats that see the same copies then sign one runId. An honest run holds one signature per mark: nothing changes.
   */
  async #lowestCopies(roundIdBytes, entryId) {
    if (typeof this.round.offerMarkCopy !== 'function') return 0;
    let n = 0;
    try {
      const mineBytes = this.round.checkpoints(roundIdBytes, entryId).bytes;
      if (!mineBytes || !mineBytes.length) return 0;
      const cap = (Math.floor(mineBytes.length / SIGNED_MARK_BYTES) + PEER_MARKS_AHEAD) * SIGNED_MARK_BYTES;
      // ONE COPY PER PEER PER TICK, AND ONLY A LOWER ONE (kanban #4662): a peer's store holds one mark per tick, so its answer carries one
      // record per tick. Only the first record at each tick is read, and it is offered (one strict session-key verify) only when its
      // signature is bytewise lower than the one held - checked here, before any verify. One seat padding its answer with a thousand
      // junk-signed copies of a held mark bought a thousand verifies on this seat's thread at every close and retry; now at most one per
      // mark held per peer.
      const mine = new Map();
      for (let at = 0; at + SIGNED_MARK_BYTES <= mineBytes.length; at += SIGNED_MARK_BYTES) {
        const b = mineBytes.slice(at, at + SIGNED_MARK_BYTES);
        try { mine.set(decodeCheckpoint(splitSignedMark(b).body).tick, b); } catch { /* not a mark */ }
      }
      for (const { body } of await peersCheckpoints(this.peersOf(roundIdBytes), roundIdBytes, entryId, cap)) {
        if (!body) continue;
        const seen = new Set();
        for (let at = 0; at + SIGNED_MARK_BYTES <= body.length; at += SIGNED_MARK_BYTES) {
          const theirs = body.slice(at, at + SIGNED_MARK_BYTES);
          let tick; try { tick = decodeCheckpoint(splitSignedMark(theirs).body).tick; } catch { continue; }
          if (seen.has(tick)) continue;
          seen.add(tick);
          const held = mine.get(tick);
          if (!held || !signatureLower(theirs, held)) continue;
          if (this.round.offerMarkCopy(theirs)) n++;
        }
      }
    } catch { /* a peer's copies are a convergence, never a refusal */ }
    if (n) console.log(`[close] ${hex(entryId).slice(0, 16)}: ${n} mark(s) now carry a peer's lower signature (#4400 B)`);
    return n;
  }

  async #forkFromPeers(roundIdBytes, entryId, sessionPubkey) {
    const mineBytes = this.round.checkpoints(roundIdBytes, entryId).bytes;
    const mine = [];
    for (let at = 0; at + SIGNED_MARK_BYTES <= mineBytes.length; at += SIGNED_MARK_BYTES) {
      const b = mineBytes.slice(at, at + SIGNED_MARK_BYTES);
      try { mine.push({ bytes: b, c: decodeCheckpoint(splitSignedMark(b).body) }); } catch { /* not a mark */ }
    }
    if (!mine.length) return false;
    // INDEXED ONCE (kanban #3313): each of this seat's marks hexed once and filed by tick and by parent, so a peer mark is set only
    // against the marks at its tick or from its parent - linear in the marks, where every pair (theirs x mine, two 231-byte hexes
    // each) held the seat's thread for marks^2 x peers at the close of a run marked every tick
    const byTick = new Map();
    const byParent = new Map();
    const file = (map, key, i) => { const l = map.get(key); if (l) l.push(i); else map.set(key, [i]); };
    mine.forEach((m, i) => { m.hex = hex(m.bytes); file(byTick, m.c.tick, i); file(byParent, hex(m.c.previousHash), i); });
    const verify = (sig, msg, pub) => verifyEd25519Strict(sig, msg, pub);
    const cap = (mine.length + PEER_MARKS_AHEAD) * SIGNED_MARK_BYTES;
    for (const { peer, body } of await peersCheckpoints(this.peersOf(roundIdBytes), roundIdBytes, entryId, cap, PEER_DATA_WAIT_MS)) {
      if (!body) continue;                   // a peer that is down proves nothing
      for (let at = 0; at + SIGNED_MARK_BYTES <= body.length; at += SIGNED_MARK_BYTES) {
        const theirs = body.slice(at, at + SIGNED_MARK_BYTES);
        let tc; try { tc = decodeCheckpoint(splitSignedMark(theirs).body); } catch { continue; }
        const theirsHex = hex(theirs);
        const near = [...new Set([...(byTick.get(tc.tick) || []), ...(byParent.get(hex(tc.previousHash)) || [])])].sort((x, y) => x - y);
        for (const m of near.map((i) => mine[i])) {
          if (m.hex === theirsHex) continue;
          // TWO CHAINS FROM ONE PARENT FORFEIT ONLY WHEN BOTH WERE RECEIPTED (ruled 2026-10-05 (b); kanban #2550, #1489 r13 play-2): a peer's
          // listed mark is its word, and a stale-head mark every seat refused is public at /equivocation - one seat appended it to its
          // /checkpoints and every honest seat signed an honest stuck page FORFEIT. A peer's mark at another tick (one parent) that THIS seat
          // refused itself as not following the chain head (offered_marks) was not carried here, whatever the peer lists: no pair is kept
          // from it. A pair at one tick, and a fork limb this seat never saw (one mark at each seat), are unchanged
          if (m.c.tick !== tc.tick && this.round.refusedOfferedMark(checkpointId(tc))) continue;
          try {
            // both receipted: this seat's own chain, and the peer's receipted chain it serves
            if ((await provesEquivocation(m.bytes, theirs, sessionPubkey, verify)).ok && this.round.putForkPair({ a: m.bytes, b: theirs, receipted: true })) {
              console.log(`[equivocation] ${hex(entryId).slice(0, 16)}: a fork at tick ${Math.min(m.c.tick, tc.tick)} - this seat's mark and ${peer}'s, kept as a pair`);
              return true;
            }
          } catch { /* not a proof */ }
        }
      }
    }
    return false;
  }

  /**
   * HOLD BACK THIS RUN'S CLOSE-TIME RESULT? Only when a peer's receipts named a mark this node has not got (the close's
   * own pull) and that mark is at a peer - signed by the entry's session key, chained onto a mark this node holds -
   * whether this node is short of the inputs before its tick or short only the mark (ruled 2026-09-24: measured on
   * 5 of 7, a node whose batches landed just before its close signed DELIVERED without the mark). Then the mark is kept (`putHeldFinalAsk`) and the doors take
   * its batches and it, feed first, until the run can be replayed whole. Not once the settlement is combined: then the
   * stopped transcript is signed and the doors shut. Answers the held answer, or null to sign as ever.
   */
  /** How long a close is held for a final mark (kanban #2980): HELD_FINAL_ASK_MS, never past a quarter of the round's objection window. */
  #heldLimit(roundIdBytes) {
    let limit = HELD_FINAL_ASK_MS;
    try { const w = Number(decodeRoundContract(new Uint8Array(this.round.get(roundIdBytes).contract)).objectionWindowMs); if (w > 0) limit = Math.min(limit, w / 4); } catch { /* the default */ }
    return limit;
  }

  async #holdBack(roundIdBytes, entryId, entry, answer = null) {
    if (await this.#combined(roundIdBytes)) {
      const kept = this.round.heldFinalAsk(entryId);
      if (!kept) return null;
      this.round.dropHeldFinalAsk(entryId);            // the window ended: the doors shut
      const markHere = this.round.holdsMark(checkpointId(decodeCheckpoint(splitSignedMark(kept.mark).body)));
      return markHere ? null : { signStopped: true };
    }
    let ask = this.round.heldFinalAsk(entryId);
    if (!ask) {
      const carried = this.carried.get(`${hex(roundIdBytes)}:${hex(entryId)}`);
      if (!carried || !carried.refused.some((r) => /a mark this node has not got/.test(r))) return null;
      ask = await this.#peerFinalMark(roundIdBytes, entryId, entry);
      if (!ask) return null;
      this.round.putHeldFinalAsk({ roundId: roundIdBytes, entryId, mark: ask.mark, tick: ask.tick });
    }
    // A MARK THAT DOES NOT FOLLOW THIS SEAT'S CHAIN HOLDS NOTHING (kanban #7074): an ask kept before #peerFinalMark looked for that
    if (!this.round.holdsMark(checkpointId(decodeCheckpoint(splitSignedMark(ask.mark).body))) && !this.#followsHead(roundIdBytes, entryId, ask.mark)) {
      this.round.dropHeldFinalAsk(entryId);
      if (this.holdSeen) this.holdSeen.delete(hex(entryId));
      return null;
    }
    // THE MARK IN, AND ITS INPUTS: the hold is done - the doors shut, and the run is signed over the transcript with it.
    const have = this.round.heldInputTicks(roundIdBytes, entryId);
    const markHere = this.round.holdsMark(checkpointId(decodeCheckpoint(splitSignedMark(ask.mark).body)));
    if (markHere && have >= ask.tick) {
      this.round.dropHeldFinalAsk(entryId);
      return null;
    }
    // THE MARK AT A PEER, THE INPUTS WHOLE HERE, THE RUN DELIVERED (kanban #3213, #1489 refute of #2980 s2-3): this seat does not wait for
    // the player to send the mark again - the peer's copy is the player's own mark (signed under the session key, chained onto a mark held
    // here, checked by #peerFinalMark and again by the checkpoint door, which takes after the close only this held mark). Measured before:
    // an honest winner whose connection to this seat dropped at its last mark and came back 7 s later was signed FAILED here at the 5 s
    // bound and its resent mark refused ('the round is closed'), while the peer held its DELIVERED close for good - the run never final.
    // Taken here, this seat's receipt reaches the peer on its next pull, and both seats sign DELIVERED over the transcript with the mark.
    // A DELIVERED run only, as the peer's own hold (pendingFinal): a run that is not delivered is signed stopped at the peer at its close.
    if (!markHere && have >= ask.tick && answer && answer.ok && answer.outcome === 'DELIVERED') {
      // NOT AFTER A SEAT OF THE ROUND SIGNED THE STOPPED TRANSCRIPT (kanban #3224, #1489 sm1-round-1): the mark holder gives its own hold up
      // (#3212, pendingFinal) twice HELD_FINAL_ASK_MS after it first saw it and signs the transcript without the mark, for good. A seat whose
      // close came later than that (its replays queued behind a round end's others, or catching up after a restart) took the mark here and
      // signed DELIVERED - measured: FAILED at one seat, DELIVERED at the other, never 2 of 2, the winner's run to §13C. The peers' results
      // are pulled first (the gather); a stopped result another seat already signed is met: this seat signs that same stopped transcript.
      try { await this.#gather(roundIdBytes, entryId); } catch { /* a peer that is down signed nothing we can read */ }
      // ONLY ONCE AN HONEST HOLD COULD HAVE RUN OUT (kanban #4880, audit wf20-e0-seat-play-1): one seat that held the mark, served it, and
      // signed the stopped transcript at once (no hold) had every seat the mark missed drop the player's own signed final mark and sign
      // FAILED with it - an honest winner's DELIVERED run agreed FAILED. An honest holder closes at the round's end at the earliest and gives
      // its hold up twice #heldLimit later; a peer's stopped result counts here only once this seat's round clock is past that instant.
      let holdOverMs = Infinity;
      try { holdOverMs = Number(windowsOf(decodeRoundContract(new Uint8Array(this.round.get(roundIdBytes).contract))).openMs) + 2 * this.#heldLimit(roundIdBytes); } catch { /* no contract: no peer's stop counts */ }
      const stoppedElsewhere = this.round.now() > holdOverMs && this.round.results(roundIdBytes, entryId).some((r) => {
        if (hex(r.nodePubkey) === hex(this.round.pubkey)) return false;
        try { return decodePlayerResult(splitSignedResult(r.bytes).body).outcome !== 'DELIVERED'; } catch { return false; }
      });
      if (stoppedElsewhere) {
        this.round.dropHeldFinalAsk(entryId);
        if (this.holdSeen) this.holdSeen.delete(hex(entryId));
        console.log(`[close] ${hex(entryId).slice(0, 16)}: a peer already signed the stopped transcript: the final mark at tick ${ask.tick} is not taken`);
        return { signStopped: true };
      }
      try {
        this.round.checkpoint(new Uint8Array(ask.mark));
        this.round.dropHeldFinalAsk(entryId);
        if (this.holdSeen) this.holdSeen.delete(hex(entryId));
        console.log(`[close] ${hex(entryId).slice(0, 16)}: took the run's final mark at tick ${ask.tick} from a peer (inputs whole here)`);
        // the close is read again with the mark in: its receipts pulled, the transcript carried with it
        return { entryId, stored: false, waiting: true, heldBack: true, why: `took the run's final mark at tick ${ask.tick} from a peer: the close is read again with it` };
      } catch (e) { console.log(`[close] ${hex(entryId).slice(0, 16)}: the peer's final mark was not taken: ${e.message}`); }
    }
    // THE HOLD HAS AN END THE PLAYER CANNOT MOVE (kanban #2980, audit play r1-1, measured 2 of 2 on 2026-11-19: a player sent its last mark to
    // seat A only and stopped; seat B held its close for that mark, which only the player could feed it, until the settlement combined - and
    // the settlement does not combine while a run is not final, so B never signed: A alone decided the run VOID past final_after, a loser's
    // refund, and on 5 of 7 every payout of the round stalled). HELD_FINAL_ASK_MS after the hold began, a mark still not here is not waited
    // for: the stopped transcript is signed, as at the combine.
    // on the round's clock from the stored hold, and on this process's own clock from the first time it saw the hold (a seat's watch runs on it);
    // never past a quarter of the round's own objection window, so the seats' results still meet inside the windows the round names
    const limit = this.#heldLimit(roundIdBytes);
    const k = hex(entryId);
    if (!this.holdSeen) this.holdSeen = new Map();
    if (!this.holdSeen.has(k)) this.holdSeen.set(k, Date.now());
    if ((Number.isFinite(Number(ask.heldMs)) && this.round.now() - Number(ask.heldMs) > limit) || Date.now() - this.holdSeen.get(k) > limit) {
      this.holdSeen.delete(k);
      this.round.dropHeldFinalAsk(entryId);
      return markHere ? null : { signStopped: true };
    }
    return { entryId, stored: false, waiting: true, heldBack: true,
      why: `holding back the close: a peer holds the run's final mark at tick ${ask.tick}; this signer node holds inputs `
        + `through ${have}${have >= ask.tick ? ' (whole) and not the mark' : ''}` };
  }

  /**
   * IS THE ROUND'S SETTLEMENT COMBINED? This node's own row - or, for a node that was down across it (measured: B came
   * back after the combine, held its close for ever and never signed), a peer's row whose combined signature verifies
   * under the round's claim key over the message it names (`combinedElsewhere`, the server's): only a threshold of the
   * round's signer nodes can make one, so a peer's word alone ends nothing.
   */
  async #combined(roundIdBytes) {
    const st = stateOf(this.round, roundIdBytes);
    if (st === 'SUBMITTING' || st === 'ACCEPTED') return true;
    if (typeof this.combinedElsewhere !== 'function') return false;
    try { return !!(await this.combinedElsewhere(roundIdBytes)); } catch { return false; }
  }

  /** Is this mark the next one of this seat's own chain: its parent the head, its tick past it? No other is ever taken (round.checkpoint). */
  #followsHead(roundIdBytes, entryId, mark) {
    if (typeof this.round.checkpointHead !== 'function') return true;
    const c = mark instanceof Uint8Array ? decodeCheckpoint(splitSignedMark(mark).body) : mark;
    const head = this.round.checkpointHead(roundIdBytes, entryId);
    return hex(c.previousHash) === hex(head.id) && (head.tick === null || c.tick > head.tick);
  }

  /**
   * THE MARKS AND RECEIPTS A THRESHOLD GAVE, TAKEN FROM THE PEERS FOR A RE-RUN (kanban #7271, ruled 2026-12-25). One seat that showed a run's final mark to
   * some seats only, and late, had the honest seats sign two results, and each re-ran what it held: no 5 of 7, the stake went back. Every peer is asked
   * once, all at once, PEER_WAIT_MS at most. A mark is taken only if it is the next of this seat's own chain, receipts of the threshold of DISTINCT committee
   * seats verify for it, and round.checkpoint takes it: the session key's signature, every input before its tick held here, none of them lagged by this
   * seat's own arrival times. No receipt of its own is given for it. -> marks taken
   */
  async #takeCarried(roundIdBytes, entryId, contract, { resume = false } = {}) {
    const committee = new Set(this.round.signerNodes(roundIdBytes).map((k) => hex(k))), need = receiptsNeeded(contract.gameVerifySlots), peers = this.peersOf(roundIdBytes);
    const held = Math.floor(this.round.checkpoints(roundIdBytes, entryId).bytes.length / SIGNED_CHECKPOINT_BYTES);
    const [marks, receipts] = await Promise.all([peersCheckpoints(peers, roundIdBytes, entryId, (held + PEER_MARKS_AHEAD) * SIGNED_CHECKPOINT_BYTES),
      Promise.all(peers.map(async (peer) => {
        try { const r = await peerFetch(`${peer}/receipts?round=${hex(roundIdBytes)}&entry=${hex(entryId)}`); if (!r.ok) { await dropBody(r); return null; }
          return await peerBody(r, (held + PEER_MARKS_AHEAD) * Math.max(1, committee.size) * SIGNED_RECEIPT_BYTES); } catch { return null; }   // a peer that is down, slow or too long shows nothing
      })), resume ? this.#takeBatches(roundIdBytes, entryId, peers, contract.blockTicks) : 0]);
    const next = new Map();       // parent id -> { mark id -> its bytes }: marks of this entry not held here
    for (const { body } of marks) for (let at = 0; body && at + SIGNED_CHECKPOINT_BYTES <= body.length; at += SIGNED_CHECKPOINT_BYTES) {
      const bytes = body.slice(at, at + SIGNED_CHECKPOINT_BYTES);
      let c; try { c = decodeCheckpoint(splitSignedMark(bytes).body); } catch { break; }
      if (hex(c.entryId) !== hex(entryId) || hex(c.roundId) !== hex(roundIdBytes)) continue;
      const id = checkpointId(c), parent = hex(c.previousHash);
      if (this.round.holdsMark(id)) continue;
      if (!next.has(parent)) next.set(parent, new Map());
      const copies = next.get(parent); if (!copies.has(hex(id))) copies.set(hex(id), []); copies.get(hex(id)).push({ c, bytes });
    }
    // each committee seat's receipts by mark, unread yet: a peer that sent one that does not verify is read no further (as carryReceipts)
    const given = new Map(), liars = new Set();
    let turn = 0;
    const breathe = async () => { if (++turn % RECEIPTS_PER_TURN === 0) await new Promise((r) => setImmediate(r)); };
    for (const [from, body] of receipts.entries()) for (let at = 0; body && at + SIGNED_RECEIPT_BYTES <= body.length; at += SIGNED_RECEIPT_BYTES) {
      const bytes = body.slice(at, at + SIGNED_RECEIPT_BYTES);
      let r; try { r = decodeCheckpointReceipt(splitSignedReceipt(bytes).body); } catch { break; }
      const who = hex(r.nodePubkey), id = hex(r.checkpointId);
      if (!committee.has(who)) continue;
      if (!given.has(id)) given.set(id, new Map());
      const by = given.get(id); if (!by.has(who)) by.set(who, []); by.get(who).push({ r, bytes, from });
      await breathe();
    }
    const verified = async (id) => {
      const out = [];
      for (const copies of (given.get(id) || new Map()).values()) for (const x of copies) {
        if (liars.has(x.from)) continue;
        let ok = false; try { ok = schnorr.verify(splitSignedReceipt(x.bytes).signature, receiptId(x.r), x.r.nodePubkey); } catch { ok = false; }
        await breathe();
        if (ok) { out.push(x.bytes); break; }
        liars.add(x.from);
      }
      return out;
    };
    const keep = (list) => { for (const x of list) { try { this.round.takeReceipt(x); } catch { /* another body of that seat's receipt is held: nothing to add */ } } };
    for (const id of this.round.markIds(roundIdBytes, entryId)) if (this.round.receiptCount(id) < need) keep(await verified(hex(id)));
    let taken = 0;
    for (;;) {
      const head = this.round.checkpointHead(roundIdBytes, entryId);
      let step = false;
      for (const [id, copies] of next.get(hex(head.id)) || []) {
        if ((given.get(id) || new Map()).size < need) continue;
        const by = await verified(id);
        if (by.length < need) continue;
        for (const { bytes } of copies) { try { this.round.checkpoint(bytes, { carried: true, resume }); step = true; } catch (e) { console.log(`[rerun] ${hex(entryId).slice(0, 16)}: a mark the committee receipted is not taken: ${e.message}`); } }
        if (step) { keep(by); taken++; break; }
      }
      if (!step) break;
    }
    if (taken) console.log(`[rerun] ${hex(entryId).slice(0, 16)}: ${taken} mark(s) with ${need} seats' receipts taken from the peers`);
    return taken;
  }

  /**
   * THE BATCHES THIS SEAT MISSED WHILE IT WAS AWAY, FROM THE PEERS (#8094). A mark is taken only over inputs held here. Nothing is believed: each
   * batch goes through round.signedBatch, the door of the player's own frames (the session key's signature, the chain head, the next tick, the
   * prices). The chain most peers serve goes first; a batch that does not verify or follow ends that chain, and the ones before it stay.
   */
  async #takeBatches(roundIdBytes, entryId, peers, blockTicks) {
    const q = `round=${hex(roundIdBytes)}&entry=${hex(entryId)}`, chains = new Map();
    const read = async (url, headers, cap) => { const r = await peerFetch(url, PEER_WAIT_MS, headers); if (!r.ok) { await dropBody(r); throw new Error(`answered ${r.status}`); } return peerBody(r, cap); };
    await Promise.all(peers.map(async (peer) => {
      try {   // held=1: what the peer holds, without a catch-up of its own - two seats would wait for each other
        const [t, sigs] = await Promise.all([read(`${peer}/transcript?${q}&held=1`, seatReadHeaders(this.round, roundIdBytes, entryId), canonicalMaxBytes(blockTicks)), read(`${peer}/batch-signatures?${q}`, undefined, (blockTicks + MAX_LEADING_TICKLESS_BATCHES) * SIGNED_BATCH_SIGNATURE_BYTES)]);
        if (!chainCanBeARun(t, blockTicks)) { this.catchUpTooLong = (this.catchUpTooLong || 0) + 1; throw new Error('a chain no run can be'); }
        const key = hex(sha256(t)); if (!chains.has(key)) chains.set(key, { t, sigs: [] }); chains.get(key).sigs.push(sigs);
      } catch { /* a peer that is down, slow or too long shows nothing */ }
    }));
    const until = Date.now() + CATCH_UP_STORE_MS, W = SIGNED_BATCH_SIGNATURE_BYTES;
    let taken = 0;
    for (const { t, sigs } of [...chains.values()].sort((a, b) => b.sigs.length - a.sigs.length || b.t.length - a.t.length)) {
      await new Promise((r) => setImmediate(r));   // never two chains walked in one turn of the loop
      const after = this.round.head(roundIdBytes, entryId), head = hex(after), skipped = { n: 0 };
      let i = -1, found = false, turned = Date.now();
      for (const b of chainBatches(t, after, skipped)) {
        if (b) i++;
        if (Date.now() - turned > CATCH_UP_SLICE_MS) { await new Promise((r) => setImmediate(r)); turned = Date.now(); }
        if (Date.now() >= until) break;
        if (!b || !(found ||= hex(b.previousHash) === head)) continue;
        if (Number(this.round.get(roundIdBytes)?.state) !== 0) break;   // nothing is taken into a round after it closed
        if (hex(b.entryId) !== hex(entryId) || hex(b.roundId) !== hex(roundIdBytes)) break;
        let ok = false, why = 'no signature beside it';
        for (const s of sigs) {
          const at = skipped.n + i, sig = s.slice(at * W, (at + 1) * W);   // by the batch's place in the whole chain
          if (sig.length !== W || !sig.some((x) => x !== 0)) continue;
          try { this.round.signedBatch(joinSignedBatch(encodeInputBatch(b), sig)); ok = true; break; } catch (e) { why = e.message; }
        }
        await new Promise((r) => setImmediate(r));
        turned = Date.now();
        if (!ok) { console.log(`[catch-up] ${hex(entryId).slice(0, 16)}: a peer's batch at tick ${b.firstTick} is not taken: ${why}`); break; }
        taken++;
      }
    }
    if (taken) console.log(`[catch-up] ${hex(entryId).slice(0, 16)}: ${taken} batch(es) the player signed taken from the peers`);
    return taken;
  }

  /** An open run read for a resume (#8094): the marks a threshold receipted and this seat lacks are taken first. null: not an open round's entry.
   * EVERY CALL IS ANSWERED BY A PULL THAT STARTED AT OR AFTER IT: per round and entry at most one runs and one follower is promised, which later
   * callers share; two starts are CATCH_UP_EVERY_MS apart at least. Best effort: at most CATCH_UP_AT_ONCE pulls run on the seat; with no room,
   * or the round closed meanwhile, no peer is asked and the promise gives 0. Nothing waits for room. */
  catchUpMarks(roundIdBytes, entryId) {
    const row = this.round.get(roundIdBytes), now = Date.now();
    if (!row || Number(row.state) !== 0) return null;   // store.js OPEN = 0
    const entry = this.round.db.prepare('SELECT round_id FROM entries WHERE entry_id = ?').get(entryId);
    if (!entry || hex(new Uint8Array(entry.round_id)) !== hex(roundIdBytes)) return null;
    const key = hex(roundIdBytes) + hex(entryId);
    this.caughtUp ??= new Map();
    for (const [k, v] of this.caughtUp) if (!v.pull && !v.next && now - v.ended >= 5000) this.caughtUp.delete(k);
    let run = this.caughtUp.get(key);
    if (!run) this.caughtUp.set(key, run = { at: -Infinity, ended: 0, pull: null, next: null });
    if (run.next) return run.next;   // promised and not started yet: it starts after this call
    this.catchUpRunning ??= 0;
    const promised = (async () => {
      await run.pull;
      const ms = run.at + CATCH_UP_EVERY_MS - Date.now();
      if (ms > 0) await new Promise((ok) => { setTimeout(ok, ms).unref?.(); });
      run.next = null;
      let asked = false;
      const start = async () => {
        const now = this.round.get(roundIdBytes);
        if (!now || Number(now.state) !== 0) return 0;          // closed while it waited
        if (this.catchUpRunning >= CATCH_UP_AT_ONCE) return 0;  // no room: no peer is asked
        this.catchUpRunning++;
        asked = true;
        run.at = Date.now();
        try { return await this.#takeCarried(roundIdBytes, entryId, decodeRoundContract(new Uint8Array(now.contract)), { resume: true }); }
        finally { this.catchUpRunning--; }
      };
      return (run.pull = start().catch(() => 0).finally(() => { run.pull = null; if (asked) run.ended = Date.now(); }));
    })();
    return (run.next = promised);
  }

  /** The mark a peer holds past this node's chain - checked, never believed. */
  async #peerFinalMark(roundIdBytes, entryId, entry) {
    const held = Math.floor(this.round.checkpoints(roundIdBytes, entryId).bytes.length / SIGNED_CHECKPOINT_BYTES);
    const cap = (held + PEER_MARKS_AHEAD) * SIGNED_CHECKPOINT_BYTES;
    for (const { body } of await peersCheckpoints(this.peersOf(roundIdBytes), roundIdBytes, entryId, cap, PEER_DATA_WAIT_MS)) {
      if (!body) continue;
      for (let at = 0; at + SIGNED_CHECKPOINT_BYTES <= body.length; at += SIGNED_CHECKPOINT_BYTES) {
        const bytes = body.slice(at, at + SIGNED_CHECKPOINT_BYTES);
        let c; let sig;
        try { const x = splitSignedMark(bytes); c = decodeCheckpoint(x.body); sig = x.signature; } catch { continue; }
        if (hex(c.entryId) !== hex(entryId) || hex(c.roundId) !== hex(roundIdBytes)) continue;
        const id = checkpointId(c);
        if (this.round.holdsMark(id) || !this.round.holdsMark(c.previousHash)) continue;
        // THE NEXT MARK OF THE CHAIN, NOT ANY CHILD OF A MARK HELD HERE (kanban #7074): a page that missed the answers to a mark signs one more
        // on the head before it, and every seat refuses that. It is the player's own signature, so one seat could list it as "the final
        // mark"; it can never be taken, the hold for it ran out, and the honest seats signed the whole run as a stopped one.
        if (!this.#followsHead(roundIdBytes, entryId, c)) continue;
        // kanban #4570: inputs held here that came far behind the round clock - the mark is not asked for (the checkpoint door refuses it too),
        // unless enough seats vouch for it. What this seat answered to it live is not asked (kanban #7641, round.lateAtClose)
        if (typeof this.round.lateAtClose === 'function' && this.round.heldInputTicks(roundIdBytes, entryId) >= c.tick
          && this.round.lateAtClose(id, c) !== false) continue;
        let ok = false;
        ok = verifyEd25519Strict(sig, id, entry.sessionPubkey);
        if (!ok) continue;
        return { mark: bytes, tick: c.tick };
      }
    }
    return null;
  }

  /**
   * DID THIS PLAYER NEVER START, as far as the round's signer nodes can say? This signer node
   * holds no mark of the entry, has recorded no ENTRY_VOID (§16, a first mark
   * some signer node held), and every other signer node answered the close's receipt pull
   * with nothing for it - a signer node that is down may hold the first mark, and a
   * receipt this signer node could not take is a mark it does not hold. Any doubt is
   * no FORFEIT. A LATE START IS NEVER A START (M3.3-34, ruled): its only mark
   * was refused at the door and never receipted, so it is signed FORFEIT 0
   * over the same empty transcript as no mark - at the signer node that recorded the
   * late mark and at the one that never saw it alike.
   */
  /**
   * COULD SIGNER NODES THIS CLOSE COULD NOT REACH LENGTHEN THE RECEIPTED TRANSCRIPT?
   * The first mark this signer node holds that is short of the round's receipts
   * decides: with `down` more receipts it would be carried. Every mark carried
   * already, nothing a missing signer node holds can lengthen the prefix of marks here.
   */
  /**
   * HOW MANY OF THE ROUND'S OTHER SIGNER NODES THIS CLOSE'S RECEIPT PULL DID NOT HEAR
   * FROM: the signer nodes joined here, less this one, less the peers that answered -
   * or the peers that were down, whichever is more. A signer node that asked nobody
   * (measured: a restart ran its close before it knew its peers) heard from
   * none of them; "nobody answered" is not "nobody is missing".
   */
  #unreached(roundIdBytes, carried) {
    if (!carried) return 0;
    const others = this.round.signerNodes(roundIdBytes).filter((s) => hex(s) !== hex(this.round.pubkey)).length;
    return Math.max(carried.down.length, others - (carried.answered || 0));
  }

  #mightGrow(roundIdBytes, entryId, down) {
    const line = this.round.startLine(roundIdBytes, entryId);
    if (!line) return false;
    for (const id of this.round.markIds(roundIdBytes, entryId)) {
      const n = this.round.receiptCount(id);
      if (n >= line.needed) continue;
      return n + down >= line.needed;
    }
    return false;
  }

  /** The empty receipted transcript of an entry that never started: what its FORFEIT is signed over and posted as. */
  #unstarted(roundIdBytes, entryId) {
    return { roundId: new Uint8Array(roundIdBytes), entryId: new Uint8Array(entryId), batches: [], marks: [] };
  }

  #neverStarted(roundIdBytes, entryId) {
    if (this.round.firstMarkHeld(roundIdBytes, entryId)) return false;
    if (this.round.entryVoid(entryId)) return false;
    const carried = this.carried.get(`${hex(roundIdBytes)}:${hex(entryId)}`);
    // kanban #2551: a receipt for a mark this node has not got is doubt only when that mark was shown to be this entry's (#placeForeign)
    const unplaced = new Set(carried && carried.unplaced ? carried.unplaced : []);
    const refused = carried ? carried.refused.filter((_, i) => !unplaced.has(i)) : [];
    return !!carried && this.#unreached(roundIdBytes, carried) === 0 && refused.length === 0 && carried.taken === 0
      && !(carried.refusedMarks && carried.refusedMarks.length);
  }

  /**
   * THE CORE A ROUND'S RUNS ARE REPLAYED UNDER (M3 R1): the one its contract names, as this signer node's
   * plugins.js resolves it - or none, and the replay refuses (replay.js NO_CORE_RULE).
   */
  /** Is this round's game attested (§0A.7a)? Then nothing of it is replayed, gathered or signed as a run here. */
  #headToHead(contract) {
    const found = pluginForRound(contract, this.plugins);
    return found.ok && found.headToHead === true ? found : null;
  }

  /**
   * A RECEIPT FOR A MARK THIS NODE HAS NOT GOT IS DOUBT ONLY WHEN THE MARK IS THIS ENTRY'S (kanban #2551, #1489 r13 play-1): a receipt carries a
   * checkpoint id and a node key, nothing that ties it to the entry asked about, and takeReceipt checks only its signature - so one seat adding
   * to its GET /receipts answer a receipt it signed over 32 random bytes (or a real receipt of another entry's mark) kept #neverStarted false,
   * and a paying entry whose player sat down and never played was signed FORFEIT at no honest seat. Each such mark is looked for in the peers'
   * GET /checkpoints for this round and entry: it counts as doubt once one peer serves it there, of this round and entry, signed under the
   * entry's session key. Otherwise its refusal is set aside (`carried.unplaced`, indexes into carried.refused) - the rest of the close reads as before.
   */
  async #placeForeign(roundIdBytes, entryId, entry) {
    const carried = this.carried.get(`${hex(roundIdBytes)}:${hex(entryId)}`);
    if (!carried || !Array.isArray(carried.foreign) || !carried.foreign.length || this.round.firstMarkHeld(roundIdBytes, entryId)) return;
    const want = new Set(carried.foreign.map((f) => f.markId));
    const placed = new Set();
    const cap = (want.size + PEER_MARKS_AHEAD) * SIGNED_CHECKPOINT_BYTES;
    for (const { body } of await peersCheckpoints(this.peersOf(roundIdBytes), roundIdBytes, entryId, cap)) {
      if (!body) continue;
      for (let at = 0; at + SIGNED_CHECKPOINT_BYTES <= body.length; at += SIGNED_CHECKPOINT_BYTES) {
        let c, sig;
        try { const x = splitSignedMark(body.slice(at, at + SIGNED_CHECKPOINT_BYTES)); c = decodeCheckpoint(x.body); sig = x.signature; } catch { continue; }
        if (hex(c.roundId) !== hex(roundIdBytes) || hex(c.entryId) !== hex(entryId)) continue;
        const id = hex(checkpointId(c));
        if (!want.has(id) || placed.has(id)) continue;
        let ok = false;
        ok = !!entry && verifyEd25519Strict(sig, checkpointId(c), entry.sessionPubkey);
        if (ok) placed.add(id);
      }
    }
    carried.unplaced = carried.foreign.filter((f) => !placed.has(f.markId)).map((f) => f.at);
    if (carried.unplaced.length) console.log(`[close] ${hex(entryId).slice(0, 16)}: ${carried.unplaced.length} receipt(s) for marks no peer shows as this entry's - not counted as a start (kanban #2551)`);
  }

  /**
   * A HEAD-TO-HEAD ROUND'S CLOSE: the other seats' reveals first (so every seat decides from the same moves),
   * then the game's decide over all of them (head-to-head.js headToHeadResults: WIN / DRAW / LOSS onto the payout rule,
   * FORFEIT for no reveal), then one signed result per entry through #sign - its transcript hash the digest of the entry's
   * reveal (entry id || 0xff for none, #revealRecord), its core the round's decide adapter. One promise per entry, as a replayed close.
   */
  #headToHeadClose(roundIdBytes, contract, found, only = null) {
    // AN ENTRY BELOW THE ROUND'S THRESHOLD IS NO MEMBER (§17, kanban #1071): it is not decided, played against or signed for
    const entries = this.round.entriesOf(roundIdBytes).filter(({ entryId }) => !this.round.entryVoid(entryId));
    // AND IN A PAYING ROUND ONLY THE ENTRIES BACKED BY A LOCK ARE PLAYED (kanban #1437, audit 8 R3): one with no lock took no seat, is played against
    // nobody and is signed VOID - its reveal cannot change the seated players' verdicts. Its stake SEEN, not only its stake lock waiting for its
    // fee lock (kanban #1544): the settlement counts only a seen stake, so an unseen one played was a stake never at risk
    let seated = new Set((typeof this.round.seatedEntriesOf === 'function' ? this.round.seatedEntriesOf(roundIdBytes, contract.stakeMsat, { played: true }) : entries).map(({ entryId }) => hex(entryId)));
    // A ROUND NOBODY ENTERED HERE ASKS NO PEER (kanban #3915, owner 2026-11-28; measured on the live the seat host's seats: 35-65 requests/s each, GET /lock-set
    // 11.5/s and GET /names 12/s of seat 1's, nearly all for the RPS grid's empty rounds): with no entry held there is no verdict to sign - the map below
    // is over `entries` - yet the decide pulled every peer's lock set every LOCK_SET_PULL_MS until the window closed, carried names and reveals and kept an
    // empty decision row. Now it returns at once. The lock set itself is untouched: a peer with an entry still steps this seat through GET / POST /lock-set
    // (server.js), so its view, signature and certificate are made as before; an entry that reaches this seat after its close is decided by its retry
    // (retryClose / the finality watch, `only`), which finds no stored decision and settles the certified set then.
    if (!entries.length) return [];
    // ONE DECISION PER ROUND, NOT ONE PER RETRY (kanban #2625, state audit 2026-11-13 sm1-find-h2h 3): a retry signs only its entry (#1586), but
    // decided again from its OWN /reveals pull - past the result window (#1589 waits only until then) the watch retried A while the peer holding
    // B's reveal was silent (A the lone revealer, WIN, signed) and B a moment later when it answered (paper beats rock, B WIN, signed): one seat,
    // two winners, no loser's lock claimed. Now the first decision of a round is kept (head_to_head_decisions: the verdicts and the reveal set
    // they were decided over) before any verdict of it is signed, and every later close or retry of the round, after a restart too, signs from it.
    const stored = typeof this.round.headToHeadDecision === 'function';
    const fromStored = (d) => ({ results: d.results, held: new Map(d.reveals.map((r) => [r.entry, { entryId: new Uint8Array(Buffer.from(r.entry, 'hex')), move: r.move, salt: new Uint8Array(Buffer.from(r.salt, 'hex')) }])) });
    const decided = (async () => {
      { const d = stored ? this.round.headToHeadDecision(roundIdBytes) : null; if (d) return fromStored(d); }
      // PROTOCOL 28: ONLY THE CERTIFIED LOCK SET IS PLAYED (kanban #2561, ruling #2116 (b)) - this seat's certificate, else one pulled from the
      // peers now; none standing anywhere it asked and every entry is VOID, every stake back (never a partial round)
      if (this.lockSets && typeof this.lockSetRound === 'function' && this.lockSetRound(roundIdBytes)) {
        const cert = await this.lockSets.settle(roundIdBytes);
        // from 33 the certified set holds every entry seen before the close at a threshold of seats, and its seats are the game's `players`
        // lowest entry ids of it (kanban #3257, lock-set.js certifiedSeats); below 33 the set as certified, as before
        seated = new Set(cert ? certifiedSeats(cert.entries, contract, found.plugin.manifest.players) : []);
        if (!cert) console.log(`[h2h] ${hex(roundIdBytes).slice(0, 16)}: ${typeof this.lockSets.contested === 'function' && this.lockSets.contested(roundIdBytes) ? 'a contested lock set (two certificates, ruling #2587)' : 'no certified lock set'} - every entry VOID (kanban #2561)`);
      }
      const carried = await this.carryReveals(roundIdBytes, entries, found.plugin.manifest.moveCount);
      const held = new Map(this.round.revealsOf(roundIdBytes).map((r) => [hex(r.entryId), r]));
      // NO VERDICT WHILE THE REVEAL SET IS OPEN (kanban #1589, again as #1648; audit 2026-11-12 sm1-h2h-2): a reveal may stand at one seat only (the page
      // counts it sent at one 201, SM-P3), so a seat whose peer did not answer its /reveals pull decided without it - the honest
      // revealer FORFEIT, his opponent the lone revealer the WINNER - signed, and kept it for good (one result per seat), while the seat
      // holding the reveal signed the opposite: neither verdict reached the threshold, the round never settled. Now a seated entry
      // with no reveal held here, while a peer of the round did not answer, signs nothing yet: the finality watch closes again
      // (retryClose) until every peer answered - then every reveal that stood at any seat is held - or the result window has passed.
      const missing = entries.some(({ entryId }) => seated.has(hex(entryId)) && !held.has(hex(entryId)));
      // ...BUT NOT ON ONE PEER'S SILENCE ONCE A THRESHOLD ANSWERED (kanban #2708, audit #1489 r4-h2h-1, high): a seat answering 503 (or nothing) held
      // every honest seat's verdict until the result window had passed, and the lone revealer's WIN was then VOID (no quorum) - one seat of 7 on
      // every walk-away round it sat on. When this seat and the peers that answered are a threshold of the committee and none of them held the
      // missing reveal, the silent ones can hold it at most below a threshold: they cannot carry the opposite verdict, so this one is decided now.
      const answered = carried && Number.isInteger(carried.asked) ? 1 + carried.asked - carried.down.length : 0;
      // a committee size with no known threshold (a 6-node committee is live, feedback #019) keeps the old rule - wait - and never throws:
      // the throw here crashed every seat at start on audit90 (2026-11-14 12:15Z), the close runs inside the finality watch's startup pass
      let need = Infinity; try { need = receiptsNeeded(Math.max(1, (contract.nodes || []).length)); } catch { need = Infinity; }
      const quorumAnswered = answered >= need;
      if (missing && carried && carried.down.length && !quorumAnswered && !resultWindow(this.round, roundIdBytes, contract).ok)
        return { waiting: `reveals not settled: ${carried.down.length} peer(s) of the round did not answer (${carried.down.join('; ').slice(0, 140)})` };
      const list = entries.filter(({ entryId }) => seated.has(hex(entryId)))
        .map(({ entryId }) => { const r = held.get(hex(entryId)); return { key: hex(entryId), move: r ? r.move : null }; });
      // DECIDED IN THE CORE'S SANDBOX (§0A.6): the moves in as JSON, the verdicts out as JSON
      let box = null;
      try { box = found.core ? sandboxFor(found.core) : null; } catch (e) { throw new Error(`game "${found.plugin.manifest.gameName}"'s decide adapter does not load in its sandbox: ${e.message}`); }
      if (!box || !box.meta.decide) throw new Error(`game "${found.plugin.manifest.gameName}"'s decide adapter is not installed on this node`);
      if (!this.decideFailed) this.decideFailed = new Map();
      // kanban #3556: the core is waited for without blocking this seat's thread (core-sandbox.js callAsync)
      const results = await decideBoundedAsync(this.decideFailed, `${hex(roundIdBytes)}:${JSON.stringify(list)}`,
        // kanban #4221: off the release's runtime the decide is no answer - nothing is signed for it, never VOID
        () => headToHeadResultsAsync(list, (moves, config) => { const why = coreAnswersRefused(); if (why) throw new Error(why); return box.callAsync('decide', { moves, config }); }, found.config, { players: found.plugin.manifest.players }));
      if (!stored) return { held, results };
      // kanban #2625: kept once - a decision a concurrent close kept first is the one signed from
      return fromStored(this.round.keepHeadToHeadDecision(roundIdBytes, { results,
        reveals: [...held.values()].map((r) => ({ entry: hex(r.entryId), move: r.move, salt: hex(r.salt) })) }));
    })();
    // A RETRY SIGNS ONLY THE ENTRY IT WAS ASKED FOR (kanban #1586), decided over all of the round's reveals as the close is
    return entries.filter(({ entryId }) => !only || hex(entryId) === hex(only)).map(({ entryId, entry }) => decided.then(({ held, results, waiting }) => {
      if (waiting) return { entryId, stored: false, waiting: true, why: waiting };   // kanban #1589: no verdict while a peer may hold a reveal
      const r = results[hex(entryId)] || { outcome: VOID, score: 0 };
      const rv = held.get(hex(entryId));
      this.queued.push({ entryId, objected: false });
      console.log(`[h2h] ${hex(roundIdBytes).slice(0, 16)} ${hex(entryId).slice(0, 16)}: ${rv ? `move ${rv.move}` : 'no reveal'} -> ${r.outcome} ${r.score}`);
      return this.#sign({ roundIdBytes, entryId, entry, contract,
        answer: { ok: true, outcome: r.outcome, score: r.score, coreHash: hex(contract.simCoreHash) },
        transcript: { roundId: entry.roundId, entryId, hash: transcriptBytesHash(this.#revealRecord(entryId, rv)) } });
    }).catch((e) => ({ entryId, stored: false, why: e.message })));
  }

  /**
   * WHAT A HEAD-TO-HEAD RESULT IS SIGNED OVER AND PUBLISHED AS: the entry's reveal record - entry id || move ||
   * salt, or entry id || 0xff for no reveal - in place of a run's transcript. Every seat builds it alike from the same
   * reveals, so its hash names it the way a transcript hash names a run, and publish() posts these bytes to the relays.
   */
  #revealRecord(entryIdBytes, reveal) {
    return reveal ? Uint8Array.of(...entryIdBytes, reveal.move, ...reveal.salt) : Uint8Array.of(...entryIdBytes, 0xff);
  }

  /**
   * WHICH SEATS OF THE ROUND SIGNED A RESULT NAMING THIS ENTRY (§17, kanban #1071): the keys of the committee's members, each proven by its own signature on a
   * result about this round and this entry's player, read from the peers' GET /results. What a seat short of an entry needs before it takes it past its
   * door, so no record is believed for who sent it. A FINAL signature stands on these results, so counting them counts every FINAL too.
   */
  //
  // ONLY RESULTS ABOUT THIS ENTRY, AND FOR A LOCK ONLY SEATED ONES (kanban #2063, refute of #1916 / #1479 / feedback #007 via kanban #1489): a result
  // names a player key, not an entry, and VOID was counted like any other - so an honest seat's VOID for a lockless winner (#1437) and one colluding
  // seat's DELIVERED made "two seats signed results naming it" at a later honest seat, which took the colluder's late locks past its door (#1916's
  // exception) and paid the winner. Now, given `entry` (its decoded contract), a head-to-head round's result counts only when its transcript hash is
  // this entry's reveal record (entry id || move || salt for a reveal that opens its commitment, entry id || 0xff for none, #revealRecord), and with
  // `seated` only a result of an entry the seat played counts (not VOID): an honest seat signs one only for an entry backed by a lock it held.
  async signersNaming(roundIdBytes, entryIdBytes, playerPubkey, { seated = false, entry = null } = {}) {
    const committee = new Set(this.round.signerNodes(roundIdBytes).map(hex)), signers = new Set();
    // EACH SIGNER COUNTED ONLY FOR A RESULT TIED TO THIS ENTRY (kanban #1489, #1918, #1961 - the #1802 rule of #gather, one helper):
    // a PlayerResult names its player, never its entry, so the committee's real results for the same player's other entry,
    // served under /results?entry=<this one>, made an entry no seat signed look signed by the threshold and taken past the door.
    const row = typeof this.round.get === 'function' ? this.round.get(roundIdBytes) : null;
    if (!row && typeof this.round.get === 'function') return signers;
    // a store without round rows (a stand-in) ties nothing: every checked result counts, as before #1918
    const tie = row ? this.#entryTie(roundIdBytes, entryIdBytes, decodeRoundContract(new Uint8Array(row.contract))) : { ties: async () => true };
    const aboutIt = entry ? await this.#recordHashesOf(roundIdBytes, entryIdBytes, entry) : null;
    await Promise.all(this.peersOf(roundIdBytes).map(async (peer) => {
      let body;
      try {
        const answer = await fetch(`${peer}/results?round=${hex(roundIdBytes)}&entry=${hex(entryIdBytes)}`, { signal: AbortSignal.timeout(PEER_WAIT_MS) });
        if (!answer.ok) { try { await answer.body?.cancel(); } catch { /* gone */ } return; }
        body = await peerBody(answer, peerResultsCap(committee.size));   // kanban #1634: bounded
      } catch { return; }
      let records = [];
      try { records = cutSignedResults(body); } catch { return; }
      const tried = new Set();   // kanban #1634: one check per committee key per answer, none for a key already proven
      for (const record of records) {
        try {
          const { signature, body: signedBody } = splitSignedResult(record);
          const result = decodePlayerResult(signedBody);
          if (hex(result.roundId) !== hex(roundIdBytes) || hex(result.playerPubkey) !== hex(playerPubkey) || !committee.has(hex(result.nodePubkey))) continue;
          if (seated && result.outcome === VOID) continue;                                   // kanban #2063: a VOID seats nobody
          if (aboutIt && !aboutIt.has(hex(result.transcriptHash))) continue;                 // kanban #2063: about another entry, or no reveal of this one
          const key = hex(result.nodePubkey);
          if (signers.has(key) || tried.has(key)) continue;
          tried.add(key);
          if (!schnorr.verify(signature, resultId(result), result.nodePubkey)) continue;
          if (await tie.ties(hex(result.transcriptHash))) signers.add(key);   // tied to this entry (kanban #1918)
        } catch { /* a record that does not read proves nothing */ }
      }
    }));
    return signers;
  }

  /**
   * THE TRANSCRIPT HASHES A RESULT ABOUT THIS ENTRY CAN CARRY (kanban #2063): in a head-to-head round its reveal record's - no reveal, or a reveal
   * that opens the entry's commitment (this seat's own, else each peer's GET /reveals, checked as carryReveals checks it). null for a replayed
   * round, whose transcript hash names a run this seat cannot rebuild here: there the player key alone binds the result (one entry per key, #1479).
   */
  async #recordHashesOf(roundIdBytes, entryIdBytes, entry) {
    const row = this.round.get(roundIdBytes);
    let found = null;
    try { found = row ? this.#headToHead(decodeRoundContract(new Uint8Array(row.contract))) : null; } catch { found = null; }
    if (!found) return null;
    const out = new Set([hex(transcriptBytesHash(this.#revealRecord(entryIdBytes, null)))]);
    // kanban #4381: a round of version 40 or later - and signed by the entry's session key (its own reveals were taken so at the door)
    let signedOnly = false, contractOf = null;
    try { contractOf = decodeRoundContract(new Uint8Array(row.contract)); signedOnly = requiresRevealProof(contractOf); } catch { signedOnly = false; }
    const games = this.unsignedRevealGames || UNSIGNED_REVEAL_GAMES;
    const opens = (move, salt, proof = undefined) => {
      if (!(entry.commit instanceof Uint8Array) || !Number.isInteger(move) || move < 0 || move > 254) return false;
      // kanban #4669: the cheap commitment check first - a row that does not open it never buys a curve check
      try { if (hex(headToHeadCommit({ roundId: entry.roundId, entryKey: entry.sessionPubkey, move, salt })) !== hex(entry.commit)) return false; } catch { return false; }
      // kanban #4885: an unsigned reveal of a round of a game whose client cannot sign (UNSIGNED_REVEAL_GAMES) opens it as below 40
      if (signedOnly && proof !== undefined && revealProofNeeded(contractOf, proof, games) && !revealProofHolds({ roundId: entry.roundId, entryId: entryIdBytes, move, salt, sessionPubkey: entry.sessionPubkey, proof,
        verify: verifyEd25519Compat })) return false;
      return true;
    };
    const own = (typeof this.round.revealsOf === 'function' ? this.round.revealsOf(roundIdBytes) : []).find((r) => hex(r.entryId) === hex(entryIdBytes));
    if (own && opens(own.move, own.salt)) { out.add(hex(transcriptBytesHash(this.#revealRecord(entryIdBytes, own)))); return out; }
    for (const peer of this.peersOf(roundIdBytes)) {
      let body;
      try {
        const answer = await peerFetch(`${peer}/reveals?round=${hex(roundIdBytes)}`);
        if (!answer.ok) continue;
        body = JSON.parse((await capped(answer, 65536 + 1024 * 1024)).toString('utf8'));
      } catch { continue; }
      // kanban #4669: an entry has ONE reveal (its commitment binds move and salt), so a peer's rows of it after the first few that open the
      // commitment are padding - a seat answering one reveal and thousands of copies with a junk session-key signature held this thread for
      // seconds of Ed25519 checks per ask. At most REVEAL_TRIES_PER_PEER signature checks per peer, and none once the reveal is proven.
      let tries = 0;
      for (const r of (body && Array.isArray(body.reveals) ? body.reveals : [])) {
        if (!r || typeof r !== 'object' || typeof r.entry !== 'string' || (r.salt !== undefined && typeof r.salt !== 'string')) continue;   // kanban #4327: a row that is no object is no reveal - never a throw out of the pull
        if (String(r.entry) !== hex(entryIdBytes) || !/^[0-9a-f]{64}$/i.test(String(r.salt))) continue;
        const salt = new Uint8Array(Buffer.from(String(r.salt), 'hex'));
        const proof = /^[0-9a-f]{128}$/i.test(String(r.proof)) ? new Uint8Array(Buffer.from(String(r.proof), 'hex')) : null;
        if (!opens(r.move, salt)) continue;                                       // cheap: no curve check (kanban #4669)
        if (++tries > REVEAL_TRIES_PER_PEER) break;
        if (opens(r.move, salt, proof)) { out.add(hex(transcriptBytesHash(this.#revealRecord(entryIdBytes, { move: r.move, salt })))); return out; }
      }
    }
    return out;
  }

  /**
   * EVERY PEER'S REVEALS FOR A HEAD-TO-HEAD ROUND, each taken only if it hashes to the commitment its entry
   * named and is a move the game offers. Not held to the reveal window: a peer's door already was, and a reveal that came
   * late can change no one's choice - the moves were committed before entry close. A peer that is down is skipped,
   * and named in what it returns ({ down }): a close that misses a reveal while one is down waits (kanban #1589).
   */
  /**
   * THE ROUND'S NAME RECORDS, AS F + 1 OF ITS SEATS HOLD THEM (kanban #1851, #2659 for head-to-head; #3054 for every game). Each peer's GET /names is
   * read and every record checked on its own: its round key's signature, it names this round and a player of it, its signed atMs at or before the entry
   * close, and the identity's consent where one is sent. A record whose same bytes at least f + 1 seats hold (f = floor((n - 1) / 3) of the n seats,
   * never fewer than two; this seat counted when it holds them too) is carried here when this seat misses it, and marked held - 1 its bytes, 2 with the
   * consent held as widely. The season account books a record's name and identity only so (season-read.js), so the seats that hold a record and those
   * that do not sign one account of the round, not two: a record posted to some seats only (a griefer's, or one lost to a restart) no longer drops the
   * round from the leaderboard payout and the board badge, and one posted widely is booked by every seat alike.
   * `entries` [{ entryId, entry }], the round's (default: every entry held).
   */
  async carryNames(roundIdBytes, entries = null) {
    if (typeof this.round.putLobbyName !== 'function' || typeof this.round.lobbyNames !== 'function') return;
    const peers = [...new Set(this.peersOf(roundIdBytes))];
    if (!peers.length) return;
    let closeMs = null, version = null;
    try { const c = decodeRoundContract(new Uint8Array(this.round.get(roundIdBytes).contract)); closeMs = Number(c.entryCloseMs); version = Number(c.protocolVersion); } catch { closeMs = null; }
    // VERSION 40 (kanban #4281, RULED #4434 comment 13145): the entry names the identity it plays for, no name record is booked - nothing to carry,
    // no peer asked (#4420's READY step is withdrawn there; carryNamesReady below stays only as history)
    if (version >= TWO_ZERO_VERSION) return;
    const list = entries || this.round.entriesOf(roundIdBytes);
    const players = new Set(list.filter((e) => e.entry && e.entry.playerPubkey instanceof Uint8Array).map((e) => hex(e.entry.playerPubkey)));
    // kanban #3915: no player held, no record could be taken (check() refuses one naming no player of the round): no peer is asked
    if (!players.size) return;
    // what the door would have taken, of a record and its consent: { rec, sig, consented }, or null
    const check = (bytes, sig, identitySig) => {
      const rec = decodeLobbyName(bytes);
      if (hex(rec.roundId) !== hex(roundIdBytes) || !players.has(hex(rec.playerPubkey))) return null;
      if (closeMs === null || !Number.isFinite(closeMs) || !(Number(rec.atMs) <= closeMs)) return null;
      if (!schnorr.verify(sig, lobbyNameId(rec), rec.playerPubkey)) return null;
      const consented = !!identitySig && schnorr.verify(identitySig, matchProofId({ roundId: roundIdBytes, entryId: rec.playerPubkey, identityKey: rec.identityPubkey }), rec.identityPubkey);
      return { rec, consented };
    };
    const seen = new Map();   // record hex -> { peers: Set, consentedBy: Set, n }
    await Promise.all(peers.map(async (peer) => {
      let body;
      try {
        const answer = await fetch(`${peer}/names?round=${hex(roundIdBytes)}`, { signal: AbortSignal.timeout(PEER_WAIT_MS) });
        if (!answer.ok) return;
        body = JSON.parse((await capped(answer, 65536 + players.size * 1024)).toString('utf8'));
      } catch { return; }
      for (const n of (body && Array.isArray(body.names) ? body.names : []).slice(0, players.size * 2 + 8)) {
        try {
          if (!/^[0-9a-f]+$/i.test(String(n.record)) || !/^[0-9a-f]{128}$/i.test(String(n.sig))) continue;
          const sentConsent = /^[0-9a-f]{128}$/i.test(String(n.identitySig));
          const bytes = new Uint8Array(Buffer.from(n.record, 'hex')), sig = new Uint8Array(Buffer.from(n.sig, 'hex'));
          const identitySig = sentConsent ? new Uint8Array(Buffer.from(n.identitySig, 'hex')) : null;
          const k = hex(bytes);
          if (seen.has(k) && seen.get(k).peers.has(peer)) continue;
          const ok = check(bytes, sig, identitySig);
          if (!ok) continue;
          const at = seen.get(k) || { peers: new Set(), consentedBy: new Set(), n: { bytes, rec: ok.rec, sig, identitySig: null } };
          at.peers.add(peer);
          if (ok.consented) { at.consentedBy.add(peer); if (!at.n.identitySig) at.n.identitySig = identitySig; }
          seen.set(k, at);
        } catch { /* a record that does not read or verify is neither carried nor counted */ }
      }
    }));
    const need = Math.max(2, Math.floor(peers.length / 3) + 1);   // n = peers + this seat: f + 1 = floor((n - 1) / 3) + 1
    const own = new Map();
    for (const n of this.round.lobbyNames(roundIdBytes)) {
      try { const ok = check(n.record, n.signature, n.identitySig || null); if (ok) own.set(hex(n.record), { ...ok, bytes: n.record }); } catch { /* not counted */ }
    }
    // ONE RECORD PER PLAYER KEY, THE SAME AT EVERY SEAT (kanban #3345, audit settle-a6-1-1; gap in #3054): a player who posted two consented records of
    // one round key, each to f + 1 seats, had each seat keep its own (marked held) and skip the other - seats booked the entry to two identities and
    // signed two season accounts, the round left out of the season. Of the records f + 1 seats hold for one player key, every seat now takes the
    // same one - the newest atMs, the lowest bytes on a tie - and carries it over whatever record of that player it holds
    const best = new Map();   // player hex -> { k, at, mine, holders, consenting }
    for (const [k, at] of seen) {
      const mine = own.get(k);
      const holders = at.peers.size + (mine ? 1 : 0);
      if (holders < need) continue;
      const consenting = at.consentedBy.size + (mine && mine.consented ? 1 : 0);
      const p = hex(at.n.rec.playerPubkey), cur = best.get(p);
      const later = !cur || Number(at.n.rec.atMs) > Number(cur.at.n.rec.atMs) || (Number(at.n.rec.atMs) === Number(cur.at.n.rec.atMs) && k < cur.k);
      if (later) best.set(p, { k, at, mine, consenting });
    }
    for (const { at, mine, consenting } of best.values()) {
      if (mine) {
        this.round.markLobbyNameHeld(roundIdBytes, at.n.rec.playerPubkey, mine.bytes, consenting >= need && mine.consented ? 2 : 1);
        continue;
      }
      // A RECORD THIS SEAT MISSED (#1851), or the one every seat takes over another record of that player this seat holds (#3345)
      this.round.putLobbyName({ roundId: roundIdBytes, playerPubkey: at.n.rec.playerPubkey, record: at.n.bytes, signature: at.n.sig, atMs: at.n.rec.atMs,
        identitySig: consenting >= need ? at.n.identitySig : null, held: consenting >= need ? 2 : 1, replace: true });
    }
  }

  /**
   * THE READY MARKS SPREAD UNTIL FINAL_AFTER (RULED #4420 point 5, kanban #4176): a version-40 round's names are pulled again after its close -
   * 15 s, 1 min, 3 min, then every 5 min - and once more at its final_after, the instant from which this seat signs its season account of it
   * (season-read.js). A mark another seat signed after this seat's last pass still reaches it by then. Nothing below version 40.
   */
  nameReadyPasses(roundIdBytes) {
    let c; try { c = decodeRoundContract(new Uint8Array(this.round.get(roundIdBytes).contract)); } catch { return; }
    if (!(Number(c.protocolVersion) >= TWO_ZERO_VERSION)) return;
    if (!this.namePassesOf) this.namePassesOf = new Set();
    const k = hex(roundIdBytes);
    if (this.namePassesOf.has(k)) return;
    this.namePassesOf.add(k);
    let finalAfter; try { finalAfter = Number(windowsOf(c).finalAfterMs); } catch { return; }
    const steps = [15000, 60000, 180000];
    const next = (i) => {
      const now = Number(this.round.now());
      if (now >= finalAfter) { this.namePassesOf.delete(k); return; }
      const wait = Math.min(i < steps.length ? steps[i] - (i ? steps[i - 1] : 0) : 300000, finalAfter - now);
      const t = setTimeout(() => {
        this.carryNames(roundIdBytes).catch(() => {}).finally(() => {
          if (Number(this.round.now()) >= finalAfter) { this.namePassesOf.delete(k); return; }
          next(i + 1);
        });
      }, Math.max(1000, wait));
      if (t && typeof t.unref === 'function') t.unref();
    };
    next(0);
  }

  /**
   * THE NAME RECORDS OF A VERSION-40 ROUND, IN TWO STEPS (RULED #4420, kanban #4176). One seat that serves a record on GET /names to some askers
   * only split the one-step f + 1 count above (audit q90-collusion-nostr-1: seats 0-1 booked the identity, seats 2-5 the bare key, the round left
   * the season). Here a peer's GET /names says what it HOLDS - `names`, the records it took at its own door, never a carried one - and `ready`,
   * the READY marks it signed. Each record (with or without its consent) is checked as the door would have; this seat marks it READY, signed
   * with its node key, when 2f + 1 of the round's seats serve it held (its own holding counts) or f + 1 seats' READY marks over it verify, and
   * keeps every verified mark (season-read.js books a record only with 2f + 1 of them). Nothing is written into lobby_names: a carried record is
   * never served as held. `check(bytes, sig, identitySig)` is carryNames'.
   */
  async carryNamesReady(roundIdBytes, peers, check, playerCount) {
    const committee = this.round.signerNodes(roundIdBytes);
    const seats = new Set(committee.map(hex));
    const me = hex(this.round.pubkey);
    const n = committee.length || peers.length + 1;
    const units = new Map();   // record hex + ':' + consented -> { bytes, sig, identitySig, consented, holders: Set, ready: Map seat hex -> sig }
    const unitOf = (bytes, sig, identitySig, consented) => {
      const k = `${hex(bytes)}:${consented ? 1 : 0}`;
      if (!units.has(k)) units.set(k, { bytes, sig, identitySig: consented ? identitySig : null, consented, holders: new Set(), ready: new Map() });
      return units.get(k);
    };
    const hold = (bytes, sig, identitySig, by) => {
      const ok = check(bytes, sig, identitySig);
      if (!ok) return;
      unitOf(bytes, sig, identitySig, false).holders.add(by);
      if (ok.consented) unitOf(bytes, sig, identitySig, true).holders.add(by);
    };
    // what this seat took at its own door, and the marks it holds (its own and those it verified before)
    for (const r of this.round.lobbyNames(roundIdBytes)) { try { hold(r.record, r.signature, r.identitySig || null, me); } catch { /* not counted */ } }
    for (const m of this.round.nameReadyMarks(roundIdBytes)) { try { unitOf(m.record, m.signature, m.identitySig, m.consented).ready.set(hex(m.seat), m.readySig); } catch { /* not counted */ } }
    await Promise.all(peers.map(async (peer) => {
      let body;
      try {
        const answer = await fetch(`${peer}/names?round=${hex(roundIdBytes)}`, { signal: AbortSignal.timeout(PEER_WAIT_MS) });
        if (!answer.ok) return;
        body = JSON.parse((await capped(answer, 65536 + playerCount * 4096)).toString('utf8'));
      } catch { return; }
      const read = (x) => {
        if (!x || !/^[0-9a-f]+$/i.test(String(x.record)) || !/^[0-9a-f]{128}$/i.test(String(x.sig))) return null;
        const identitySig = /^[0-9a-f]{128}$/i.test(String(x.identitySig)) ? new Uint8Array(Buffer.from(x.identitySig, 'hex')) : null;
        return { bytes: new Uint8Array(Buffer.from(x.record, 'hex')), sig: new Uint8Array(Buffer.from(x.sig, 'hex')), identitySig };
      };
      for (const x of (body && Array.isArray(body.names) ? body.names : []).slice(0, playerCount * 2 + 8)) {
        try { const r = read(x); if (r) hold(r.bytes, r.sig, r.identitySig, peer); } catch { /* neither carried nor counted */ }
      }
      // a READY mark counts by the seat that signed it, whoever serves it; one that is not a seat's of this round, or does not verify, counts nothing
      for (const x of (body && Array.isArray(body.ready) ? body.ready : []).slice(0, (playerCount * 2 + 8) * 2 * Math.max(1, seats.size))) {
        try {
          const r = read(x);
          const seat = String((x && x.seat) || '').toLowerCase();
          if (!r || !seats.has(seat) || !/^[0-9a-f]{128}$/i.test(String(x.readySig))) continue;
          const consented = x.consented === true;
          const ok = check(r.bytes, r.sig, r.identitySig);
          if (!ok || (consented && !ok.consented)) continue;
          const u = unitOf(r.bytes, r.sig, r.identitySig, consented);
          if (u.ready.has(seat)) continue;
          const readySig = new Uint8Array(Buffer.from(x.readySig, 'hex'));
          if (!schnorr.verify(readySig, lobbyNameReadyId(r.bytes, consented), Buffer.from(seat, 'hex'))) continue;
          u.ready.set(seat, readySig);
          this.round.putNameReady({ roundId: roundIdBytes, record: u.bytes, signature: u.sig, identitySig: u.identitySig, consented, seat: Buffer.from(seat, 'hex'), readySig });
        } catch { /* not counted */ }
      }
    }));
    for (const u of units.values()) {
      if (u.ready.has(me) || !seats.has(me)) continue;
      if (!nameReadyRule({ n, holders: u.holders.size, readySeats: u.ready.size }).ready) continue;
      const readySig = schnorr.sign(lobbyNameReadyId(u.bytes, u.consented), this.round.identity.secret);
      u.ready.set(me, readySig);
      this.round.putNameReady({ roundId: roundIdBytes, record: u.bytes, signature: u.sig, identitySig: u.identitySig, consented: u.consented, seat: this.round.pubkey, readySig });
    }
  }

  async carryReveals(roundIdBytes, entries, moveCount) {
    const down = [];
    // kanban #4381: a round of version 40 or later carries only reveals its entry's session key signed
    let signedOnly = false, win = null, contractOf = null;
    try {
      const row = this.round.get(roundIdBytes), c = row ? decodeRoundContract(new Uint8Array(row.contract)) : null;
      signedOnly = !!c && requiresRevealProof(c); contractOf = c;
      try { if (c) win = { from: Number(c.entryCloseMs), to: Number(roundEndMs(c)) }; } catch { win = null; }
    } catch { signedOnly = false; }
    // A CARRIED REVEAL KEEPS THE TIME IT STOOD, NOT THE CARRY TIME (kanban #4637): putReveal stamped Date.now() - at this close, always after the
    // reveal window - and GET /reveals served it as receivedMs, so a drawn H2H auditor reading this seat refused the honest reveal ('the reveal
    // window closed'), found the committee to differ and signed no H2H_AUDIT. The reveal is checked against its commitment above and counted here
    // whatever its time, so it is kept with the peer's time, held inside the round's reveal window [entry close, round end] where the contract is
    // known (no time served: the entry close); never a time after now
    const carriedAt = (t) => {
      let at = Number.isFinite(Number(t)) && t !== null && t !== '' ? Math.floor(Number(t)) : (win ? win.from : Date.now());
      if (win && Number.isFinite(win.from) && Number.isFinite(win.to)) at = Math.min(Math.max(at, win.from), win.to);
      return Math.min(at, Date.now());
    };
    const byId = new Map(entries.map((e) => [hex(e.entryId), e.entry]));
    // NO MORE PEERS ONCE EVERY ENTRY'S REVEAL IS HELD (kanban #576, measured 2026-10-23 02:39Z: /reveals was the largest fetch left on
    // test host seat 1, 216 a minute): a reveal is bound to its entry's commitment, so another peer can add nothing
    // A NAME RECORD THIS SEAT MISSED IS CARRIED (kanban #1851, state audit 2026-11-12 sm3-h2h-1): the page posts its name record once to every seat at the
    // join, and /name refuses after a head-to-head round's entry close (#1263). A seat that missed it (restarting, slow, a lost post) dropped the reveal's
    // identity for want of consent (#1401) and booked the entry to the bare round key for good, while the other seats booked it to the player's identity.
    // The record is signed by the player's round key and the consent by the identity, so a peer's copy is checked here on its own: taken only if both
    // signatures verify, it names this round and a player of it, and its signed atMs is at or before the entry close - what the door would have taken.
    // ...and an entry is held in full only with its reveal AND, where its player's consent is held here, its identity: the reveal door dropped the
    // identity of a reveal that came before the consent was carried, and a peer's /reveals serves it again
    const allHeld = () => {
      const held = new Set(this.round.revealsOf(roundIdBytes).map((r) => hex(r.entryId)));
      return [...byId.entries()].every(([k, e]) => held.has(k) && !(typeof this.round.identityOf === 'function' && typeof this.round.consentedIdentityOf === 'function'
        && e.playerPubkey instanceof Uint8Array && this.round.consentedIdentityOf(roundIdBytes, e.playerPubkey) && !this.round.identityOf(Buffer.from(k, 'hex'))));
    };
    await this.carryNames(roundIdBytes, entries);
    let asked = 0;   // kanban #2708: how many peers were asked for their reveals (answered = asked - down)
    for (const peer of this.peersOf(roundIdBytes)) {
      if (allHeld()) break;
      asked++;
      let body;
      try {
        // BOUNDED IN TIME AND SIZE (kanban #1507): a seat that answered 200 and trickled its body a byte at a time held
        // #headToHeadClose forever (undici's body timeout restarts on every chunk), so no head-to-head round was signed and
        // the peers after it, which may hold the missing reveal, were never asked. Now PEER_WAIT_MS covers the body too,
        // and the body is read up to about 1 KiB per entry plus 64 KiB of slack (a reveal with its identity is ~350 bytes; the
        // array is not cut to the entry count, since a peer also sends reveals of entries this seat holds void).
        const answer = await peerFetch(`${peer}/reveals?round=${hex(roundIdBytes)}`);   // kanban #1550: the same deadline
        // a peer that holds no such round (404) holds no reveal of it: it answered (kanban #1589)
        if (!answer.ok) { if (answer.status !== 404) down.push(`${peer}: ${answer.status}`); continue; }
        body = JSON.parse((await capped(answer, 65536 + byId.size * 1024)).toString('utf8'));
      } catch (e) { down.push(`${peer}: ${String(e && e.message || e).slice(0, 60)}`); continue; }
      // kanban #7949: `heldUntilMs` and 'pending' are no answer yet
      if (body && typeof body.heldUntilMs === 'number') { down.push(`${peer}: reveals held until ${body.heldUntilMs}`); continue; }
      if (body && body.lockSet === 'pending') { down.push(`${peer}: lock set pending`); continue; }
      for (const r of (body && Array.isArray(body.reveals) ? body.reveals : [])) {
        if (!r || typeof r !== 'object' || typeof r.entry !== 'string' || (r.salt !== undefined && typeof r.salt !== 'string')) continue;   // kanban #4327: a row that is no object is no reveal - never a throw out of the pull
        const entry = byId.get(String(r.entry));
        if (!entry || !(entry.commit instanceof Uint8Array) || !Number.isInteger(r.move) || r.move < 0 || r.move >= moveCount) continue;
        const salt = /^[0-9a-f]{64}$/i.test(String(r.salt)) ? new Uint8Array(Buffer.from(r.salt, 'hex')) : null;
        if (!salt) continue;
        let c;
        try { c = headToHeadCommit({ roundId: entry.roundId, entryKey: entry.sessionPubkey, move: r.move, salt }); } catch { continue; }
        if (hex(c) !== hex(entry.commit)) continue;
        // VERSION 40 (kanban #4381, ruling #4439 (a)): and signed by the entry's session key, as the reveal door takes it - an unsigned peer reveal is not carried
        let proof = null;
        // kanban #4885: a peer's unsigned reveal of a round of a game whose client cannot sign (UNSIGNED_REVEAL_GAMES) is carried as below 40
        if (signedOnly && revealProofNeeded(contractOf, r.proof, this.unsignedRevealGames || UNSIGNED_REVEAL_GAMES)) {
          proof = /^[0-9a-f]{128}$/i.test(String(r.proof)) ? new Uint8Array(Buffer.from(String(r.proof), 'hex')) : null;
          if (!revealProofHolds({ roundId: roundIdBytes, entryId: new Uint8Array(Buffer.from(r.entry, 'hex')), move: r.move, salt, sessionPubkey: entry.sessionPubkey, proof,
            verify: verifyEd25519Compat })) continue;
        }
        this.round.putReveal({ roundId: roundIdBytes, entryId: new Uint8Array(Buffer.from(r.entry, 'hex')), move: r.move, salt, proof, receivedMs: carriedAt(r.receivedMs) });   // kanban #4637
        // ITS IDENTITY TOO, kept only if its key signed it over this round and entry
        if (r.identity && /^[0-9a-f]{64}$/.test(String(r.identity.key)) && /^[0-9a-f]{128}$/.test(String(r.identity.sig)) && this.round.putIdentity) {
          const entryId = new Uint8Array(Buffer.from(r.entry, 'hex')), key = new Uint8Array(Buffer.from(r.identity.key, 'hex')), sig = new Uint8Array(Buffer.from(r.identity.sig, 'hex'));
          let good = false;
          try { good = schnorr.verify(sig, matchProofId({ roundId: roundIdBytes, entryId, identityKey: key }), key); } catch { good = false; }
          // and only the identity the player's name record names, where it is held (kanban #1224)
          if (good && typeof this.round.namedIdentityOf === 'function') { const named = this.round.namedIdentityOf(roundIdBytes, entry.playerPubkey); if (named && named !== hex(key)) good = false; }
          // and only one the player consented to at the join, as at the reveal door (audit 5 #1401): none held here, none kept
          if (good && typeof this.round.consentedIdentityOf === 'function' && this.round.consentedIdentityOf(roundIdBytes, entry.playerPubkey) !== hex(key)) good = false;
          if (good) this.round.putIdentity({ roundId: roundIdBytes, entryId, identity: key, sig });
        }
      }
    }
    return { down, asked };
  }

  /** §13D COPIED RUN (kanban #3612): the earlier entry this entry's run copies, or null - the store's one answer (round.js copiedRun). */
  copiedRunOf(roundIdBytes, entryIdBytes, canonical = null) {
    return typeof this.round.copiedRun === 'function' ? this.round.copiedRun(roundIdBytes, entryIdBytes, canonical) : null;
  }

  #attested(contract) {
    const found = pluginForRound(contract, this.plugins);
    return found.ok && found.attested === true;
  }

  #coreOf(roundIdBytes, none = null) {
    const row = this.round.get(roundIdBytes);
    if (!row) return null;
    const contract = decodeRoundContract(new Uint8Array(row.contract));
    const found = pluginForRound(contract, this.plugins);
    if (none && !found.ok) none.later = found.later === true;   // a core that did not load may the next time (#7788)
    // AND THE ROUND'S WORLD RULE: its config hash, census root and id, so the replay derives the world the page did
    return found.ok ? { ...found.core, config: found.config, runTicks: found.runTicks, items: itemUnlocksOf(found.plugin),
      world: { configHash: contract.configHash, censusRoot: contract.censusRoot, roundId: new Uint8Array(roundIdBytes),
        sharedWorld: [...found.plugin.sharedWorld] } } : null;
  }

  /**
   * THE RESULT WINDOW IS THE OBJECTION WINDOW (2026-09-15 07:49): "same duration, on the
   * contract. A signer node that cannot retrieve the transcript in that window treats the entry as VOID."
   * A signer node still waiting on a signer node it cannot reach - so it cannot know the receipted transcript -
   * once its close plus the round's objection_window_ms has passed, decides by §13C's no-quorum
   * rule: VOID, or FORFEIT on the player's proven equivocation; a result already at the threshold
   * is not touched (the rule answers nothing for it). Decided once, kept with the other no-quorum
   * outcomes. Inside the window it answers null and the signer node waits, as before. This ends the
   * M3.3-34 hold "past the window, keep asking" for a signer node that cannot retrieve the transcript.
   */
  async #unretrievedPastWindow(roundIdBytes, entryId, contract, why) {
    // PAST THE RESULT WINDOW (§13A, WINDOW-10-SPEC): the round's end + 600 s, decided at + 605 s on this seat's clock.
    const rw = resultWindow(this.round, roundIdBytes, contract);
    if (!rw.ok) return null;
    const had = this.round.noQuorum(entryId);
    if (had) return { entryId, stored: false, decided: had.outcome, why: had.why };
    const line = this.round.startLine(roundIdBytes, entryId);
    if (!line) return null;
    // THE PROOF THIS SEAT HOLDS WHEN IT DECIDES, after asking the peers for theirs.
    let proven = await this.#equivocationProven(roundIdBytes, entryId, null, rw.window);
    // FROM PROTOCOL 22 THIS DOOR HOLDS TO THE RE-RUN WINDOW'S END, FORFEIT FIRST, WHILE THE ENTRY HAS A RUN (RULED 2026-11-02, kanban #1047 point 3, #1060): a signed result or a
    // receipted mark, here or at a peer. A peer's receipts this seat could not take name marks it does not hold, and that is a run too. A seat just back asks the peers what they
    // signed first. With no run anywhere it decides now, as before. Past the window's end a seat that was out asks for the re-runs first: five may have agreed without it.
    const maybeRerun = noQuorumGoesToRerun(contract) && !proven;
    if (maybeRerun && !holdsRun(this.round, roundIdBytes, entryId)) { try { await this.gather(roundIdBytes, entryId); } catch { /* a peer that cannot answer shows nothing */ } }
    if (!proven) proven = await this.#provenAfterOpenPulls(roundIdBytes, entryId, rw.window);
    if (maybeRerun && !proven) {
      const carried = this.carried.get(`${hex(roundIdBytes)}:${hex(entryId)}`);
      if (holdsRun(this.round, roundIdBytes, entryId) || (carried && (carried.taken > 0 || carried.refused.length > 0))) {
        if (BigInt(this.round.now()) < windowsOf(contract).rerunDeadlineMs) return null;
        await this.gatherReruns(roundIdBytes, entryId);
        proven = await this.#provenAfterOpenPulls(roundIdBytes, entryId, rw.window);
        if ((finalityOf(this.round, roundIdBytes, entryId).rerun || {}).runId) return null;
      }
    }
    const signers = new Set(this.round.results(roundIdBytes, entryId).map((r) => hex(r.nodePubkey))).size;
    const d = noQuorumRule({ signatures: signers, needed: line.needed,
      equivocationProven: proven,
      state: finalityOf(this.round, roundIdBytes, entryId).state });
    if (!d.outcome) return null;
    const reason = `${d.why} - this signer node could not retrieve the transcript within the result window, `
      + `closed at ${new Date(Number(rw.closesAtMs)).toISOString()}: ${why}`;
    this.round.putNoQuorum({ entryId, roundId: roundIdBytes, outcome: d.outcome, why: reason });
    return { entryId, stored: false, decided: d.outcome, why: reason };
  }

  /**
   * §13C FOR A RUN THIS SIGNER NODE SIGNED, PAST ITS RESULT WINDOW, THAT NO QUORUM CAN REACH ANY MORE (the
   * follow-up to 2026-09-15 07:49). Measured: a signer node back after its peer had decided VOID
   * signed 1 of 2 and its watch asked with no end. Not on the peer's word about the entry - only on
   * the count of signer nodes that say they decided it by §13C and so will sign nothing (`gather`'s
   * noQuorumPeers): when the signer nodes left cannot reach the threshold and this signer node's own result window
   * (its close + objection_window_ms) has passed, it decides by the same rule - VOID, or FORFEIT on
   * proven equivocation. A quorum that can still form, or has, is not touched.
   */
  async shortPastWindow(roundIdBytes, entryIdBytes, gathered) {
    const row = this.round.get(roundIdBytes);
    if (!row) return null;
    const contract = decodeRoundContract(new Uint8Array(row.contract));
    // PAST THE RESULT WINDOW (§13A, WINDOW-10-SPEC): the round's end + 600 s, decided at + 605 s on this seat's clock.
    const rw = resultWindow(this.round, roundIdBytes, contract);
    if (!rw.ok) return null;
    const had = this.round.noQuorum(entryIdBytes);
    if (had) return { entryId: entryIdBytes, stored: false, decided: had.outcome, why: had.why };
    const line = this.round.startLine(roundIdBytes, entryIdBytes);
    if (!line || !gathered) return null;
    const signerNodes = this.round.signerNodes(roundIdBytes).length;
    const declined = new Set((gathered.noQuorumPeers || []).map((p) => p.peer)).size;
    if (signerNodes - declined >= line.needed) return null;          // a quorum can still form
    const proven = await this.#equivocationProven(roundIdBytes, entryIdBytes, null, rw.window)
      || await this.#provenAfterOpenPulls(roundIdBytes, entryIdBytes, rw.window);
    const signers = new Set(this.round.results(roundIdBytes, entryIdBytes).map((r) => hex(r.nodePubkey))).size;
    const d = noQuorumRule({ signatures: signers, needed: line.needed,
      equivocationProven: proven,
      state: finalityOf(this.round, roundIdBytes, entryIdBytes).state });
    if (!d.outcome) return null;
    const why = `${d.why} - past the result window (closed ${new Date(Number(rw.closesAtMs)).toISOString()}) with ${signers} of ${line.needed} signatures, and `
      + `${declined} of ${signerNodes} signer nodes decided it by §13C, so no quorum can form`;
    this.round.putNoQuorum({ entryId: entryIdBytes, roundId: roundIdBytes, outcome: d.outcome, why });
    return { entryId: entryIdBytes, stored: false, decided: d.outcome, why };
  }

  /**
   * §13C'S NO-QUORUM RULE FOR A ONE-SIGNER NODE REFUSAL (M3.3-34, ruled). The evidence,
   * on this signer node's own record: it holds the player's on-time first mark with
   * fewer than the threshold's receipts, and the signer nodes it is short of answered
   * the forward and REFUSED it (they were up - not §16's outage); or it is the
   * signer node that refused (refused_first_marks) and holds no first mark. Only when
   * no signer node is unreachable (a signer node that cannot be reached may still carry the
   * mark: the hold goes on). Before the result window has passed - this signer node's
   * close plus the round's objection window - it holds; after it, VOID, or
   * FORFEIT when the player's equivocation is proven (§13B). Not ENTRY_VOID, not
   * a late start, never a FINAL result (§14). Answers null when this is not
   * that case.
   */
  async #noQuorum(roundIdBytes, entryId, contract, down) {
    const had = this.round.noQuorum(entryId);
    if (had) return { entryId, stored: false, decided: had.outcome, why: had.why };
    // THE RESULT WINDOW, AND THE EVIDENCE IN IT (RULED 2026-09-24): once its end block is here, every piece of evidence
    // - a late start, a pair, a refusal - counts only if it sits strictly before that block, at every holder. Before it,
    // nothing is decided, and what evidence there is only says the decision is pending.
    const rw = resultWindow(this.round, roundIdBytes, contract);
    // PAST THE WINDOW (wall clock): the evidence this seat held before its decision instant counts (WINDOW-10-SPEC).
    const win = rw.ok ? rw.window : null;
    if (win) await this.#pullEvidenceBlocks(roundIdBytes, entryId);
    const counts = (m) => !win || this.round.markCounts(entryId, m, win.chain, win.end);
    // AN OUTAGE-VOID, THEN THE PLAYER'S SECOND FIRST MARK (ruled 2026-09-12): the
    // Void stays as history and the entry is decided here like any two first
    // marks - FORFEIT after the window. A Void with no such proof is decided VOID past the end block: NO FREE STAND
    // (RULED 2026-09-24) - a late closer holding a peer's Void writes the §13C record every holder writes.
    const voided = !!this.round.entryVoid(entryId);
    // A signer node down stops the rule - unless this signer node holds the proof of two first
    // marks itself: that FORFEIT needs no quorum (§13B). Measured before: signer node B
    // down through the hold's expiry, A holding the proof decided nothing and
    // the hold stayed in flight to expire back to the player. Nor, past the end block, a Void: a pair only a down
    // signer node holds is the ruled residual, not a reason to write nothing.
    if (down && !this.round.provenTwoFirstMarks(roundIdBytes, entryId, win) && !(voided && win)) return null;
    const line = this.round.startLine(roundIdBytes, entryId);
    if (!line) return null;
    // A LATE START IS FORFEIT 0 AT THE CLOSE (a390ca0) - unless the player also
    // signed an on-time first mark somewhere: two first marks, one parent, the
    // player's equivocation (§13B). Then no quorum is reachable and the rule's
    // answer is FORFEIT, decided here after the window like every no-quorum
    // outcome - never ENTRY_VOID (measured before: ENTRY_VOID and the lock
    // forfeited to the player at both signer nodes). A late start at or after the end block is outside.
    const late = this.round.startForfeit(entryId);
    const lateHere = !!late && counts(late.mark);
    // ...or a proof this signer node holds itself (it refused a second first mark) - or
    // a first mark this signer node holds that no quorum carried: the other signer nodes may
    // hold the player's other first mark, and the proof is portable, so it is
    // asked of them. Measured before on 5 of 7: signer nodes that took the second first
    // mark by forward never saw the first, asked nobody, and decided nothing.
    const suspect = lateHere || voided || this.round.equivocation(roundIdBytes, entryId).length > 0
      || !!this.round.firstMarkHeld(roundIdBytes, entryId);
    const twoFirst = suspect ? await this.#equivocationProven(roundIdBytes, entryId, null, win) : false;
    if (lateHere && !twoFirst) return null;
    if (voided && !twoFirst && !win) return null;
    const held = this.round.firstMarkHeld(roundIdBytes, entryId);
    // A PEER'S ENTRY_VOID, PAST THE END BLOCK (RULED 2026-09-24): a holder with no first mark of its own reads the Void a peer
    // holds - its on-time first mark placed at the block that peer named - as the same evidence, and writes the same VOID.
    // Not recorded here as an ENTRY_VOID: only the §13C record every holder writes.
    const peerVoid = win && !voided && !twoFirst && !held ? await this.#peerVoidBefore(roundIdBytes, entryId, counts) : null;
    let evidence;
    if (twoFirst) {
      evidence = 'the player signed two first marks for this entry - one of them late (§13B)';
    } else if (voided) {
      evidence = 'this signer node holds the entry ENTRY_VOID and no pair of first marks sits before the result window\'s end block';
    } else if (peerVoid) {
      evidence = `signer node ${peerVoid} holds the entry ENTRY_VOID on a first mark before the result window's end block, and no pair of first marks sits before it`;
    } else if (held) {
      let c;
      try { c = decodeMark(splitMark(held).body); } catch { return null; }
      if (c.tick > line.lastTick || !c.previousHash.every((x) => x === 0)) return null;
      const receipts = this.round.receiptCount(markIdOf(c));
      if (receipts >= line.needed) return null;
      // A REFUSAL COUNTS WHERE THIS NODE RECORDED IT (RULED 2026-09-24): strictly before the end block.
      const offers = this.round.firstMarkOfferBlocks(entryId);
      // kanban #4757: only 'refused' - a forward the peer refused for the player's own reason is recorded 'player-refused'
      // (forwardFirstMark) and is no up seat's refusal (#2411)
      const refused = Object.values(offers).filter((o) => o.answer === 'refused'
        && (!win || (o.atMs !== null && o.atMs !== undefined && BigInt(o.atMs) < BigInt(win.end.untilMs)))).length;
      if (refused < line.needed - receipts) return null;
      evidence = `the on-time first mark here has ${receipts} of ${line.needed} receipts and ${refused} signer node(s) that were up refused it`;
    } else {
      // THIS SIGNER NODE REFUSED IT, or ANOTHER SIGNER NODE SHOWS IT REFUSED IT (checked in
      // this close's pull): the first mark reached only a signer node that refused it,
      // and no signer node holds it. Measured before: FORFEIT 0 at both signer nodes. Each refusal counts where its
      // refusing node recorded it (RULED 2026-09-24).
      const own = this.round.refusedFirstMark(entryId);
      const r = own && counts(own.mark) ? own : null;
      const carried = this.carried.get(`${hex(roundIdBytes)}:${hex(entryId)}`);
      const shownAll = carried && carried.refusedMarks && carried.refusedMarks.length ? carried.refusedMarks : [];
      const shownCounted = shownAll.filter((x) => !x.markId || counts(x.markId));
      const shown = shownCounted.length ? shownCounted : null;
      if (!r && !shown) return null;
      evidence = r
        ? `this signer node was up, refused the player's on-time first mark (${String(r.why).slice(0, 90)}) and holds none`
        : `${shown.length} signer node(s) that were up refused the player's on-time first mark (${shown[0].why.slice(0, 80)}), and no signer node holds it`;
    }
    // ONLY ONCE THE RESULT WINDOW HAS ENDED ON THE CHAIN (RULED 2026-09-24): its end block, the same for every holder.
    if (!rw.ok)
      return { entryId, stored: false, waiting: true, noQuorumPending: true,
        why: `no quorum yet: ${evidence} - decided only once the result window ends on the chain: ${rw.why}` };
    const proven = twoFirst || await this.#equivocationProven(roundIdBytes, entryId, null, win)
      || await this.#provenAfterOpenPulls(roundIdBytes, entryId, win);
    const signers = new Set(this.round.results(roundIdBytes, entryId).map((r) => hex(r.nodePubkey))).size;
    const d = noQuorumRule({ signatures: signers, needed: line.needed,
      equivocationProven: proven,
      state: finalityOf(this.round, roundIdBytes, entryId).state });
    if (!d.outcome) return null;
    this.round.putNoQuorum({ entryId, roundId: roundIdBytes, outcome: d.outcome, why: `${d.why} - ${evidence}` });
    return { entryId, stored: false, decided: d.outcome, why: d.why };
  }

  /**
   * EVERY PEER'S EVIDENCE RECORDS FOR AN ENTRY'S MARKS AND THE BLOCKS THEY NAME (§13C, RULED 2026-09-24): kept here as
   * the peer named them (`/evidence-blocks`), so a mark is placed at the earliest block among the records this node holds.
   * A peer that cannot answer shows nothing - an earlier record it alone holds is the ruled residual.
   */
  async #pullEvidenceBlocks(roundIdBytes, entryId, proven = []) {
    // AND THE MARKS THIS SEAT CHECKED ITSELF (kanban #1803): #1561 kept records only of marks held here, so a seat the first mark
    // never reached (it went only to the signer node that refused it) dropped that node's record of it, its counts() never
    // held, and it stayed HOLDING while the refusing node decided VOID. A mark id is taken as well when this seat verified the
    // signed mark under the entry's session key: a peer's refused first mark from the close's gather (carried.refusedMarks,
    // each checked by round.onTimeFirstMark) or one a caller checked (`proven`, hex ids) - a made-up id is still not one.
    const checked = [];
    const carried = this.carried.get(`${hex(roundIdBytes)}:${hex(entryId)}`);
    for (const x of (carried && carried.refusedMarks) || []) if (x && x.markId) checked.push(hex(x.markId));
    for (const id of proven) checked.push(String(id));
    const provenIds = [...new Set(checked.filter((id) => /^[0-9a-f]{64}$/.test(id)))].slice(0, EVIDENCE_PROVEN_MARKS);
    for (const peer of this.peersOf(roundIdBytes)) {
      try {
        // ONLY RECORDS OF MARKS THIS SEAT HOLDS, BOUNDED, ON A TIMED ASK (kanban #1561): a peer's list of made-up mark ids wrote a row
        // each, without limit, on every pull of every entry - and this seat then served them on as its own. A pulled record is
        // kept only for a mark id this seat already holds a record of for the entry (its checkpoints, offered and void marks,
        // kept pairs - each noted when stored), at most EVIDENCE_RECORDS_PER_MARK records a mark, from at most EVIDENCE_PULL_MAX
        // listed records an answer; the ask waits PEER_WAIT_MS like every other peer ask here, its body capped (peerJson).
        const r = await peerFetch(`${peer}/evidence-blocks?entry=${hex(entryId)}`);   // timed and size-capped (kanban #1550)
        if (r.status !== 200) continue;
        const got = await peerJson(r);
        const held = new Map();
        for (const e of this.round.evidenceBlocks(entryId)) { const k = hex(e.markId); held.set(k, (held.get(k) || 0) + 1); }
        for (const k of provenIds) if (!held.has(k)) held.set(k, 0);
        const listed = got && Array.isArray(got.marks) ? got.marks.slice(0, EVIDENCE_PULL_MAX) : [];
        for (const x of listed) {
          if (!x || !/^[0-9a-f]{64}$/.test(String(x.mark)) || !/^[0-9a-f]{64}$/.test(String(x.block))) continue;
          const have = held.get(x.mark);
          if (have === undefined || have >= EVIDENCE_RECORDS_PER_MARK) continue;
          // A PULLED RECORD IS THE PEER'S, KEPT AS ITS OWN ROW AND BOUNDED PER PEER (kanban #1883, #1914, #1489; 1.9's form, kanban #3919):
          // round.notePulledEvidenceBlock keeps it under pulled_from with that peer's share only, never earlier than this seat's own record
          // of the mark (#3678 there). 2.0 wrote it through noteEvidenceBlock as this seat's OWN record (pulled_from NULL): a peer's time
          // then stood as this seat's own, and a seat whose own copy came after the end block (a forward) read the peer's on-time Void as
          // not counted or counted by the order of a pull and a forward - first-mark-late's late proof, A wrote no record in 1 of 4 runs
          if (this.round.notePulledEvidenceBlock(entryId, Uint8Array.from(Buffer.from(x.mark, 'hex')), Uint8Array.from(Buffer.from(x.block, 'hex')),
            Number.isSafeInteger(x.seenMs) ? x.seenMs : undefined, peer)) held.set(x.mark, have + 1);
        }
      } catch { /* a signer node that cannot answer shows nothing */ }
    }
  }

  /** A peer that holds the entry ENTRY_VOID on an on-time first mark of it that counts in the window (`counts`), or null. */
  async #peerVoidBefore(roundIdBytes, entryId, counts) {
    for (const peer of this.peersOf(roundIdBytes)) {
      try {
        const r = await peerFetch(`${peer}/entry-void?entry=${hex(entryId)}`);
        if (r.status !== 200) { await dropBody(r); continue; }
        const got = await peerJson(r, ENTRY_VOID_MAX_BYTES);   // kanban #1744
        const mark = Uint8Array.from(Buffer.from(String(got.firstMark || ''), 'hex'));
        const c = this.round.onTimeFirstMark(mark);
        if (!c || hex(c.entryId) !== hex(entryId)) continue;
        // A VOID'S FIRST MARK THIS SEAT NEVER HELD (kanban #1803): checked just now under the entry's session key, so the peers'
        // records of it are pulled once before it is placed (a pull keeps records only of marks this seat holds or checked).
        if (!counts(mark)) await this.#pullEvidenceBlocks(roundIdBytes, entryId, [hex(markIdOf(c))]);
        if (counts(mark)) return peer;
      } catch { /* a signer node that cannot answer shows nothing */ }
    }
    return null;
  }

  /**
   * BEFORE A §13C OUTCOME IS READ FROM THE RE-RUN WINDOW (RULED 2026-09-24): the peers' evidence records and their pairs,
   * kept here, so the window's proof is read off the same records a holder that asked would hold. In the window, as a close asks (kanban
   * #8051): a pair new here gets the times it reached the peers, and a pair held already that does not count does not end the search.
   */
  async pullEvidence(roundIdBytes, entryIdBytes) {
    const contract = decodeRoundContract(new Uint8Array(this.round.get(roundIdBytes).contract));
    const window = evidenceWindow(this.round, roundIdBytes, contract, windowsOf(contract).rerunDeadlineMs);
    if (await this.#asOpenPull(roundIdBytes, entryIdBytes, this.#equivocationProven(roundIdBytes, entryIdBytes, null, window))) return;
    await this.#provenAfterOpenPulls(roundIdBytes, entryIdBytes, window);
  }

  /**
   * IS THE PLAYER'S EQUIVOCATION PROVEN (§13B)? A pair of the entry's own signed
   * marks that `provesEquivocation` accepts - from this signer node's store, or from
   * any signer node's /equivocation door, each pair checked here and never taken on
   * a peer's word.
   */
  /** Pull the other signer nodes' proof of two first marks and keep it here if it verifies (M3.3-34). */
  async pullFirstMarkProof(roundIdBytes, entryId) {
    return this.#asOpenPull(roundIdBytes, entryId, this.#equivocationProven(roundIdBytes, entryId));
  }

  /**
   * THE SAME PULL, AND WHETHER IT REACHED EVERY OTHER SIGNER NODE (M3.3-34, ruled
   * 2026-09-13): `{ proven, peers, reached }` - a signer node reached is one that
   * answered its /equivocation ask at all. What a signer node that learned the Void only
   * from a forfeit ask needs before it signs a lock refund: with a signer node
   * unreachable, that signer node may hold the proof ("a signer node down stops the rule").
   */
  async pullFirstMarkProofReach(roundIdBytes, entryId) {
    const report = { peers: 0, reached: 0 };
    const proven = await this.#asOpenPull(roundIdBytes, entryId, this.#equivocationProven(roundIdBytes, entryId, report));
    return { proven, peers: report.peers, reached: report.reached };
  }

  /**
   * NO ENDING IS WRITTEN WHILE A PULL FOR THE ENTRY IS OPEN (kanban #8051, RULED 2026-12-31; model spec/tla/close-pull). A pull another door
   * started stores the pair under this seat's own time, now; a close that was asking meanwhile judged it by that time as too late and wrote VOID
   * where the other seats wrote FORFEIT. So before a VOID the open pulls end first, each by its own time limits, and a pair that is held then is
   * asked for once more with the times it reached the peers. Only a pair that was in time counts, as ever.
   */
  async #provenAfterOpenPulls(roundIdBytes, entryId, window) {
    await this.#openPullsEnd(roundIdBytes, entryId);
    return this.round.provenEquivocation(roundIdBytes, entryId) && this.#equivocationProven(roundIdBytes, entryId, null, window);
  }

  async #asOpenPull(roundIdBytes, entryId, pull) {
    const key = `${hex(roundIdBytes)}:${hex(entryId)}`;
    const open = this.openPulls.get(key) || new Set();
    this.openPulls.set(key, open.add(pull));
    try { return await pull; } finally { open.delete(pull); if (!open.size) this.openPulls.delete(key); }
  }

  /** Every pull open now, and those started while waiting for up to one pull's longest time, so that no row of pulls keeps an entry open. */
  async #openPullsEnd(roundIdBytes, entryId) {
    const key = `${hex(roundIdBytes)}:${hex(entryId)}`;
    for (const from = Date.now(); this.openPulls.has(key) && Date.now() - from <= PULL_LONGEST_MS;) await Promise.allSettled([...this.openPulls.get(key)]);
  }

  async #equivocationProven(roundIdBytes, entryId, report = null, window = null) {
    const found = this.round.entriesOf(roundIdBytes).find((e) => hex(e.entryId) === hex(entryId));
    if (!found) return false;
    // IN A WINDOW (RULED 2026-09-24): the peers' own records of the marks and the blocks they name come first, so each mark
    // is placed at the earliest block this node then holds; a pair counts only if both its marks sit before the end block.
    if (window) await this.#pullEvidenceBlocks(roundIdBytes, entryId);
    const counts = (m) => !window || this.round.markCounts(entryId, m, window.chain, window.end);
    const verify = (sig, msg, pub) => verifyEd25519Strict(sig, msg, pub);
    // Each pair carries where it came from: null for this seat's own records, the peer's address for a pulled one - kept
    // within that peer's bound, its marks' records as pulled (kanban #2060, round.js putForkPair).
    const pairs = this.round.equivocation(roundIdBytes, entryId).map((f) => [f.stored, f.offered, null]);
    // The on-time first mark this signer node voided and the late one it kept: one parent, two chains.
    const voided = this.round.entryVoid(entryId);
    const lateStake = !!(voided && voided.evidenceKind === 'late-stake' && voided.learned === 'own');   // kanban #4207
    const late = this.round.startForfeit(entryId);
    if (voided && late) pairs.push([voided.firstMark, late.mark, null]);
    // THE PLAYER'S OTHER FIRST MARK, PULLED (M3.3-34, path 2): a peer's late first
    // mark, or the first mark a peer voided - paired with this signer node's own first
    // mark, so a lost forward still leaves the pair to be pulled at the close.
    const mine = [voided && voided.firstMark, late && late.mark, this.round.firstMarkHeld(roundIdBytes, entryId)].filter(Boolean);
    // EVERY PEER'S DOORS READ WITH A DEADLINE AND A CAP, ALL PEERS AT ONCE (kanban #1632): a bare fetch + arrayBuffer read
    // a padded answer whole; /late-first-mark is one signed mark, /entry-void one small object, and /equivocation gives at
    // most EQUIVOCATION_PAIRS_PER_PEER pairs - the head of its answer, the rest never read.
    const peers = this.peersOf(roundIdBytes);
    const pulled = await Promise.all(peers.map(async (peer) => {
      const got = { pairs: [], reached: false };
      if (mine.length) {
        try {
          const r = await peerFetch(`${peer}/late-first-mark?round=${hex(roundIdBytes)}&entry=${hex(entryId)}`);
          if (r.status === 200) { const theirs = await peerBody(r, SIGNED_MARK_BYTES); for (const m of mine) got.pairs.push([m, theirs, peer]); }
          else { try { await r.body?.cancel(); } catch { /* gone */ } }   // kanban #1685: a refused body is not left open
        } catch { /* a signer node that cannot answer proves nothing */ }
        try {
          const r = await peerFetch(`${peer}/entry-void?entry=${hex(entryId)}`);
          if (r.status === 200) {
            const v = JSON.parse(Buffer.from(await peerBody(r, ENTRY_VOID_MAX_BYTES)).toString('utf8'));
            if (v.firstMark) { const theirs = Uint8Array.from(Buffer.from(String(v.firstMark), 'hex')); for (const m of mine) got.pairs.push([m, theirs, peer]); }
          }
        } catch { /* a signer node that cannot answer proves nothing */ }
      }
      try {
        const r = await peerFetch(`${peer}/equivocation?round=${hex(roundIdBytes)}&entry=${hex(entryId)}`);
        got.reached = true;
        if (r.status === 200) {
          const body = await peerHead(r, EQUIVOCATION_PAIRS_PER_PEER * 2 * SIGNED_MARK_BYTES);
          for (let at = 0; at + 2 * SIGNED_MARK_BYTES <= body.length; at += 2 * SIGNED_MARK_BYTES)
            got.pairs.push([body.slice(at, at + SIGNED_MARK_BYTES), body.slice(at + SIGNED_MARK_BYTES, at + 2 * SIGNED_MARK_BYTES), peer]);   // its peer: kept within that peer's bound (kanban #2060)
        } else { try { await r.body?.cancel(); } catch { /* gone */ } }   // kanban #1685
      } catch { /* a signer node that cannot answer proves nothing */ }
      return got;
    }));
    for (const got of pulled) {
      if (report) { report.peers++; if (got.reached) report.reached++; }
      pairs.push(...got.pairs);
    }
    // EACH PAIR ONCE, AND A KEPT PAIR NOT CHECKED AGAIN (measured live 2026-10-06 on 0.0.2815, entry 0b68a08f): a
    // page stuck on an old head sent 63 refused marks; every peer served the same 63 pairs, each was verified again on every
    // call, and provenFork - itself over every pair - ran once per pair. A seat's one thread sat at 100% for minutes and
    // five seats never signed the entry. Now: duplicates dropped, a pair this node already keeps (verified when it was
    // stored) is not verified again, and the later-parent limb's provenFork is asked once, after the pairs are kept.
    const seen = new Set();
    let laterParent = false;
    const repulled = new Set();
    for (const [a, b, from] of pairs) {
      try {
        const key = Buffer.compare(Buffer.from(a), Buffer.from(b)) < 0 ? hex(a) + hex(b) : hex(b) + hex(a);
        if (seen.has(key)) continue;
        seen.add(key);
        // NOT OF THIS ENTRY, NOT VERIFIED (kanban #1632): a pair whose marks name another round or entry is dropped before
        // any signature check
        const ma = decodeCheckpoint(splitSignedMark(a).body), mb = decodeCheckpoint(splitSignedMark(b).body);
        if ([ma, mb].some((c) => hex(c.entryId) !== hex(entryId) || hex(c.roundId) !== hex(roundIdBytes))) continue;
        // TWO FIRST MARKS OF AN ENTRY THIS SEAT HOLDS LATE-STAKE ENTRY_VOID PROVE NOTHING HERE (kanban #4207, audit #4138): it refused every mark
        // of it (2026.0.39), so an honest client that got no receipt signed a second first mark, and one peer's /equivocation pair of the two
        // turned the no-fault VOID into a §13B FORFEIT
        if (lateStake && [ma, mb].every((c) => c.previousHash.every((v) => v === 0))) continue;
        const kept = this.round.pairKept(entryId, a, b);
        if (kept || (await provesEquivocation(a, b, found.entry.sessionPubkey, verify)).ok) {
          // A PULLED PAIR OF FIRST MARKS IS KEPT HERE TOO, so this signer node's own
          // record (its forfeit door, its close) says two first marks from now on.
          // AND A FORK AT ANY LATER TICK, kept as a pair (§13B): this node's close and its /equivocation
          // say it from now on, as the seat that held it does
          // A PULLED PAIR (`from`, its peer) IS KEPT WITHIN THAT PEER'S BOUND, its marks' records as pulled (kanban #2060)
          if (!kept && !this.round.putFirstMarkPair({ a, b, peer: from })) this.round.putForkPair({ a, b, peer: from });
          // A PAIR FIRST HELD HERE NOW (kanban #1561): the peers' records of its marks were passed over above (a pull keeps records
          // only of marks this seat holds), so they are pulled once more before the pair is placed in the window - also a pair another pull
          // stored while this one was asking (kanban #8051). Once for the pairs new here and once for those held.
          if (!(counts(a) && counts(b)) && !repulled.has(kept)) { repulled.add(kept); await this.#pullEvidenceBlocks(roundIdBytes, entryId); }
          // WHAT A PAIR PROVES (RULED 2026-10-05 (b)): two first marks, or two marks at one tick - as ever; two chains
          // from one later parent only when both marks were receipted by a seat (the store's own ruled check, provenFork) -
          // a page stuck on an old head sends refused marks naming that head, and those forfeit nothing
          const ca = decodeCheckpoint(splitSignedMark(a).body), cb = decodeCheckpoint(splitSignedMark(b).body);
          const zero = (h) => h.every((v) => v === 0);
          const firstPair = zero(ca.previousHash) && zero(cb.previousHash);
          if (!(counts(a) && counts(b))) continue;
          if (firstPair || ca.tick === cb.tick) return true;
          laterParent = true;
        }
      } catch { /* not a proof */ }
    }
    return laterParent && this.round.provenFork(roundIdBytes, entryId, window) !== null;
  }

  /**
   * THE REPLAY AT THE LAST RECEIPTED CHECKPOINT of a run the close found LIVE:
   * where §15 says the valid run ends. Ticks this signer node stored past that mark
   * were never carried, so they are replayed away - the prefix alone is
   * submitted to the same pool - and when there are none the answer stands.
   */
  async #atLastMark(roundIdBytes, entryId, entry, answer, canonical, options) {
    if (!Number.isInteger(canonical.throughTick)) return answer;
    // AND NOT PAST THE INPUTS THAT MARK COMMITTED TO (kanban #3567, audit play-a7-1-2, high): a last mark may name an earlier batch head
    // than the ticks below its own tick, and those uncommitted ticks - sent one way to one seat, another way to the next - split the
    // signed result over one canonical transcript. The replay ends at whichever comes first: the mark's tick or the committed inputs.
    const inputs = canonical.inputsThroughTick === undefined ? canonical.throughTick
      : (Number.isInteger(canonical.inputsThroughTick) ? canonical.inputsThroughTick : entry.joinTick);
    const last = Math.min(canonical.throughTick, inputs);
    const full = this.round.transcript(roundIdBytes, entryId);
    const reach = full.ticks.length ? full.ticks[full.ticks.length - 1].tick + 1 : entry.joinTick;
    if (reach <= last) return answer;
    const prefix = { ticks: full.ticks.filter((t) => t.tick < last),
      liquidations: full.liquidations.filter((l) => l[0] < last), loads: full.loads.filter((l) => l[0] < last),
      samples: (full.samples || []).filter((l) => l[0] < last), tapes: (full.tapes || []).filter((l) => l[0] < last) };
    // MARKS THAT COMMIT TO NO INPUT DECIDE A RUN THAT NEVER STARTED (kanban #3762, RULED 2026-11-26 (a), protocol 34): every carried mark
    // named GENESIS, so the cut leaves no tick and the replay answered "no ticks" - no seat signed, nothing else decided the run, and the
    // round never settled. From 34 it is FORFEIT, score 0 (§15), over the same canonical transcript at every seat; below 34 as before
    if (!prefix.ticks.length) {
      let v = null; try { v = decodeRoundContract(new Uint8Array(this.round.get(roundIdBytes).contract)).protocolVersion; } catch { v = null; }
      if (decidesGenesisRun(v)) return { ok: true, outcome: 'FORFEIT', score: 0, coreHash: this.#coreOf(roundIdBytes)?.hash };
    }
    return this.pool.submit({ core: this.#coreOf(roundIdBytes), key: `${hex(roundIdBytes)}:${hex(entryId)}:stopped`, objected: false,
      transcript: prefix, entry, options });
  }

  #sign({ roundIdBytes, entryId, entry, contract, answer, transcript, stopped = false, retried = false }) {
    // asked in the step that signs, no await between the look and the signature (kanban #7646)
    { const started = retried && this.#startedAtDoor(roundIdBytes, entryId); if (started) return started; }
    // A ROUND PLAYED AGAINST THE PRICE FEED (§11) signs the front its run ended on (§13 front_*)
    let priceRound = false;
    try { priceRound = !!(this.round.pricesRequired && this.round.pricesRequired(encodeRoundContract(contract))); } catch { priceRound = false; }
    const built = resultFrom({
      answer, contract, entry, transcript, entryId,
      nodePubkey: this.round.pubkey, stopped, priceRound,
    });
    if (!built.ok) return { entryId, stored: false, why: built.why };
    // NO PLAYER-NODE CONFLICT GATE (§5A.13, RULED 2026-10-14): a player declares no operator, so no signer node
    // withholds its result for one
    // THE TEST FAULT, FIRST RESULT (test-dissent.js dissentsFirstOn, off by default): one score higher
    // AND THE FAIL FAULT (test-dissent.js dissentsFailOn, off by default): FAILED with score 0
    if (dissentsFailOn(entryId)) {
      built.result = { ...built.result, outcome: FAILED, score: 0 };
      built.encoded = encodePlayerResult(built.result);
      console.log(`[test-dissent] ${hex(entryId).slice(0, 16)}: first result signed FAILED 0`);
    } else if (dissentsFirstOn(entryId)) {
      built.result = { ...built.result, score: (built.result.score + 1) >>> 0 };
      built.encoded = encodePlayerResult(built.result);
      console.log(`[test-dissent] ${hex(entryId).slice(0, 16)}: first result signed with score ${built.result.score}, not ${built.result.score - 1}`);
    }

    const signed = signResult(built.result, this.round.identity.secret);
    const bytes = joinSignedResult(built.encoded, signed.signature);
    this.round.putResult(roundIdBytes, entryId, this.round.pubkey, signed.resultId, bytes);
    // THE SCORE AND THE PLAYER TRAVEL WITH THE OUTCOME. Both are already in
    // the object this node signed, and 23.2's table needs all three: the word
    // says which act, the score says whether the player placed, and the pool
    // is ordered by key. A caller that had to go and decode the signed result
    // again to learn them would be reading back what it just wrote.
    return { entryId, stored: true, resultId: signed.resultId,
      outcome: built.result.outcome, score: built.result.score,
      playerPubkey: entry.playerPubkey, stakeMsat: entry.stakeMsat,
      // the fee and the donation too: 23.2's table is over NET stakes (22A)
      feeMsat: entry.feeMsat, donationMsat: entry.donationMsat };
  }

  /** The result this seat has signed for an entry, as a close answers one it signs - or null (kanban #6076). */
  #ownSigned(roundIdBytes, entryIdBytes) {
    try {
      const held = this.round.heldResult(roundIdBytes, entryIdBytes, this.round.pubkey);
      const mine = held && this.round.entriesOf(roundIdBytes).find((e) => hex(e.entryId) === hex(entryIdBytes));
      if (!mine) return null;
      const result = decodePlayerResult(splitSignedResult(held.bytes).body), { entry } = mine;
      return { entryId: entryIdBytes, stored: true, resultId: held.resultId, outcome: result.outcome, score: result.score, playerPubkey: entry.playerPubkey,
        stakeMsat: entry.stakeMsat, feeMsat: entry.feeMsat, donationMsat: entry.donationMsat };
    } catch { return null; }
  }

  /**
   * WHAT A CLOSE ACTUALLY SETS OFF: replay every entry, then ask the other
   * signer nodes about the ones that produced a signature.
   *
   * Kept as one method, and the promise kept on `settling`, because the two
   * halves are one event - a node that replayed and never asked has done half
   * of section 13 - and because a caller that cannot await the whole thing
   * cannot tell "not fetched yet" from "not fetched".
   */
  settleRound(roundIdBytes) {
    // WHAT IT RESOLVES WITH IS BOTH HALVES. The replays carry the core's own
    // outcome word for every entry and the gathers carry whether the committee
    // agreed on it - and a caller deciding what happens to a stake needs one
    // of each. Nothing here moves money: this is section 13, and the money
    // word is `Custody.settleHeldInvoices`.
    this.settling = Promise.all(this.onRoundClosed(roundIdBytes))
      .then(async (replayed) => timed(`close asked the others ${hex(roundIdBytes).slice(0, 8)}`, async () => ({
        replayed,
        gathered: await Promise.all(replayed
          .filter((d) => d && d.stored)
          .map((d) => this.gather(roundIdBytes, d.entryId))),
      }), { over: 20 }))
      // THE NAME RECORDS OF A REPLAYED GAME OR A MARKET TOO (kanban #3054): read from the round's seats once its runs are kept, before any season
      // account of it is signed; a head-to-head round's close reads them itself (carryReveals)
      .then(async (out) => {
        let h2h = false;
        try { h2h = !!this.#headToHead(decodeRoundContract(new Uint8Array(this.round.get(roundIdBytes).contract))); } catch { h2h = true; }
        if (!h2h) await timed(`close carry names ${hex(roundIdBytes).slice(0, 8)}`, () => this.carryNames(roundIdBytes).catch(() => {}), { over: 20 });
        // (kanban #4281, RULED #4434: no READY passes for version 40 - its entries name their identity, nameReadyPasses stays only as history)
        return out;
      });
    return this.settling;
  }

  /**
   * WHAT A WORKER IS GIVEN OF A RUN: its name when this store is a file, its rows when it is not (a test's memory).
   * The daemon's own thread reads no stored run it does not have to - it is the thread that pushes another player's
   * truck (2026-09-17 19:15, the ghost lag).
   */
  #runFor(roundIdBytes, entryIdBytes) {
    const store = this.round.db.arenaPath || null;
    return store
      ? { transcript: null, source: { store, roundId: roundIdBytes, entryId: entryIdBytes } }
      : { transcript: this.round.transcript(roundIdBytes, entryIdBytes), source: null };
  }

  /**
   * THE CLOSE, ONCE MORE, FOR A RUN THIS SIGNER NODE COULD NOT SIGN AT ITS CLOSE
   * (M3.3-34, the Daily's close). A signer node whose peer was down or unreachable at
   * the close could not pull that peer's receipts, so it could neither form the
   * receipted transcript of a run that played nor tell that no signer node held a
   * walk-away's first mark - it signed nothing, and nothing asked again.
   * Measured: both runs silent at the live signer node. The finality watch calls this
   * on its cadence: the cheap pull first, and only once every peer answered,
   * the same replay and signature the close makes. Until then it is waiting -
   * inside the result window; past it, a signer node still unable to retrieve the
   * transcript decides by §13C (2026-09-15 07:49, #unretrievedPastWindow).
   */
  /**
   * THE STATE OF A STORED RUN AT A TICK (kanban #1331/#1383): what an AUDIT's tick hash is checked against - this seat's own replay of the
   * transcript it stores, at min(t, the run's last tick), its state hash in hex. Null when it stores no transcript of that entry (no run);
   * throws when it cannot replay one it stores.
   */
  async stateHashAt(roundIdBytes, entryIdBytes, t) {
    const row = this.round.get(roundIdBytes);
    if (!row) throw new Error('no such round');
    const contract = decodeRoundContract(new Uint8Array(row.contract));
    const found = this.round.entriesOf(roundIdBytes).find((e) => hex(e.entryId) === hex(entryIdBytes));
    if (!found) throw new Error('no such entry in that round');
    const held = this.round.transcript(roundIdBytes, entryIdBytes);
    if (!held || !Array.isArray(held.ticks) || !held.ticks.length) return null;
    const beacon = beaconFor(this.randomnessFor, contract, roundIdBytes, found.entry, entryIdBytes, this.chainFor);
    if (!beacon.ok) throw new Error(beacon.why);
    const world = await this.#worldOf(roundIdBytes, entryIdBytes, found.entry, beacon.hash, this.#canonicalOf(roundIdBytes, entryIdBytes));   // kanban #6143
    const answer = await this.pool.submit({ core: this.#coreOf(roundIdBytes), key: `${hex(roundIdBytes)}:${hex(entryIdBytes)}:tick:${t}:${++retryJobs}`,
      objected: false, ...this.#runFor(roundIdBytes, entryIdBytes), entry: found.entry, options: { roundRandomness: world.hash, hashTicks: [t] } });
    if (!answer || !answer.ok) throw new Error(`entry ${hex(entryIdBytes).slice(0, 16)} does not replay here: ${answer ? answer.why : 'no answer'}`);
    const h = (answer.hashes || [])[0];
    if (!h || !h.stateHash) throw new Error(`entry ${hex(entryIdBytes).slice(0, 16)}: the replay gave no state at tick ${t}`);
    return String(h.stateHash);
  }

  #membersSettled(roundIdBytes) {
    if (typeof this.membersSettled !== 'function') return true;
    try { return this.membersSettled(roundIdBytes) === true; } catch { return false; }
  }
  retryClose(roundIdBytes, entryIdBytes) {
    return timed(`close retry ${hex(entryIdBytes).slice(0, 8)}`, () => this.#retryClose(roundIdBytes, entryIdBytes), { over: 50 });
  }

  /**
   * THE DOOR SIGNS ONE THING, THE FORFEIT OF A PLAYER WHO NEVER STARTED (kanban #7646). The sweep looks for a first mark, then the close asks the
   * peers and waits for the ones that do not answer; three seats that stood still answered 25 s later, the first mark had come meanwhile and was
   * carried, and what was signed was the RUNNING run, stopped at that mark: FAILED 0 at every seat, over a run its player then delivered. So the
   * question is asked again after the waits and in the very step that signs: a first mark held here and the round still open - nothing is signed,
   * and the round's close decides the run, as it decides every other one (onRoundClosed).
   * Every close asked again (retryClose) is held to it: the door is the one caller that asks while a round is open.
   */
  #startedAtDoor(roundIdBytes, entryId) {
    if (!this.round.firstMarkHeld(roundIdBytes, entryId)) return null;
    const row = this.round.get(roundIdBytes);
    if (!row || row.state !== OPEN) return null;
    return { entryId, stored: false, started: true, why: 'its first mark came while the door asked the other signer nodes: the run goes on, the close decides it' };
  }

  async #retryClose(roundIdBytes, entryIdBytes) {
    { const row = this.round.get(roundIdBytes);
      if (row && this.#attested(decodeRoundContract(new Uint8Array(row.contract)))) return { entryId: entryIdBytes, stored: false, why: ATTESTED_NO_RUN }; }
    // A RUN THIS SIGNER NODE HAS SIGNED IS NOT CLOSED AGAIN (as `retry`): one signer node, one result.
    if (this.round.hasResult(roundIdBytes, entryIdBytes, this.round.pubkey))
      return { entryId: entryIdBytes, stored: false, why: 'this signer node has already signed this run' };
    const row = this.round.get(roundIdBytes);
    if (!row) return { entryId: entryIdBytes, stored: false, why: 'no such round' };
    const contract = decodeRoundContract(new Uint8Array(row.contract));
    // A HEAD-TO-HEAD ROUND'S ENTRY IS RETRIED AS ITS CLOSE IS, NEVER AS A RUN (kanban #1586): the reveals carried, the decide
    // asked again, the entry signed from the reveals (WIN / DRAW / LOSS, FORFEIT only for no reveal) - or nothing, and the watch
    // asks again (kanban #1589: a close waiting on a peer that may hold a reveal answers `waiting` for this entry too). Before, a close whose decide failed once (a sandbox call past ASK_MS, a load past LOAD_MS) came here, found no
    // first mark and every peer up, and #kept signed every revealed entry - the winner too - FORFEIT 0 as a run that never started.
    { const h2h = this.#headToHead(contract);
      if (h2h) {
        // kanban #2295: not before this seat knows who is in the round (as retry)
        if (!this.#membersSettled(roundIdBytes)) return { entryId: entryIdBytes, stored: false, why: 'this seat does not yet know who is in that head-to-head round: it signs nothing for it' };
        const [work] = this.#headToHeadClose(roundIdBytes, contract, h2h, entryIdBytes);
        return work ? await work : { entryId: entryIdBytes, stored: false, why: 'no such member entry in that head-to-head round' };
      } }
    const found = this.round.entriesOf(roundIdBytes).find((e) => hex(e.entryId) === hex(entryIdBytes));
    if (!found) return { entryId: entryIdBytes, stored: false, why: 'no such entry in that round' };
    const beacon = beaconFor(this.randomnessFor, contract, roundIdBytes, found.entry, entryIdBytes, this.chainFor);
    if (!beacon.ok) return { entryId: entryIdBytes, stored: false, why: beacon.why };
    const carried = await this.carryReceipts(roundIdBytes, entryIdBytes);
    { const started = this.#startedAtDoor(roundIdBytes, entryIdBytes); if (started) return started; }
    // THE CHEAP ANSWER FIRST: still waiting on a signer node that matters, no replay.
    const noMarkHere = !this.round.firstMarkHeld(roundIdBytes, entryIdBytes);
    const down = this.#unreached(roundIdBytes, carried);
    // ...and not for an entry this signer node holds the proof of two first marks for
    // (§13B; M3.3-34): measured, this wait kept signer node A from deciding FORFEIT
    // with B down through the hold's expiry, after #keep no longer waited.
    if (down && !this.round.provenTwoFirstMarks(roundIdBytes, entryIdBytes)
      && (noMarkHere || this.#mightGrow(roundIdBytes, entryIdBytes, down))) {
      const why = `waiting on ${down} signer node(s): ${(carried.down.length ? carried.down.join('; ') : 'none of them answered').slice(0, 160)}`;
      // PAST THE RESULT WINDOW, still unable to retrieve the transcript: §13C decides (07:49).
      return (await this.#unretrievedPastWindow(roundIdBytes, entryIdBytes, contract, why))
        || { entryId: entryIdBytes, stored: false, waiting: true, why };
    }
    // A RUN WHOSE TRANSCRIPT CANNOT BE FRAMED: a batch longer than a transcript's u16 frame, taken before the
    // intake refused one - every replay of it fails the same way, so it is not replayed again (measured: all seven seats
    // retried a full replay back to back, then every 60 s without end); past the result window §13C decides it
    const largest = typeof this.round.largestBatch === 'function' ? this.round.largestBatch(roundIdBytes, entryIdBytes) : 0;
    if (largest > TRANSCRIPT_BATCH_MAX_BYTES) {
      const why = `a batch of this run is ${largest} bytes and a transcript frames each in at most ${TRANSCRIPT_BATCH_MAX_BYTES}: it can never be replayed or signed`;
      return (await this.#unretrievedPastWindow(roundIdBytes, entryIdBytes, contract, why)) || { entryId: entryIdBytes, stored: false, why };
    }
    const options = { roundRandomness: beacon.hash };
    const inputs = this.#inputsNow(roundIdBytes, entryIdBytes);
    const answer = await this.pool.submit({ core: this.#coreOf(roundIdBytes), key: `${hex(roundIdBytes)}:${hex(entryIdBytes)}:retry:${++retryJobs}`,
      objected: this.round.objected(roundIdBytes, entryIdBytes),
      ...this.#runFor(roundIdBytes, entryIdBytes), entry: found.entry, options });
    { const started = this.#startedAtDoor(roundIdBytes, entryIdBytes); if (started) return started; }
    return this.#keep({ roundIdBytes, entryId: entryIdBytes, entry: found.entry, contract, answer, inputs, options, retried: true });
  }

  /**
   * ASK THE OTHER SIGNER NODES WHAT THEY FOUND, AND COUNT.
   *
   * Serving a result nobody fetches is a committee of one writing in a diary.
   * Section 13 needs five of seven to have signed the IDENTICAL result, and
   * that is only checkable by a node holding more than its own signature.
   *
   * WHAT COMES BACK IS NOT TRUSTED. Every record is split, decoded, re-encoded
   * to its own id and checked against the signature under the key it names -
   * a peer that sends somebody else's bytes, or its own bytes with a borrowed
   * key, is dropped before anything is written. Then `verifiedFinal` does the
   * counting against the contract's own slots, so a peer cannot make itself a
   * signer node by answering.
   */
  gather(roundIdBytes, entryIdBytes, { silent } = {}) {
    return timed(`close gather ${hex(entryIdBytes).slice(0, 8)}`, () => this.#gather(roundIdBytes, entryIdBytes, silent), { over: 50 });
  }

  async #gather(roundIdBytes, entryIdBytes, silent) {
    const row = this.round.get(roundIdBytes);
    if (row && this.#attested(decodeRoundContract(new Uint8Array(row.contract)))) return { entryId: entryIdBytes, stored: false, why: ATTESTED_NO_RUN };
    if (!row) return { ok: false, why: 'no such round' };
    const contract = decodeRoundContract(new Uint8Array(row.contract));

    // WHOSE RUN THIS IS, off the entry the node itself stores.
    const mine = this.round.entriesOf(roundIdBytes)
      .find((e) => hex(e.entryId) === hex(entryIdBytes));
    if (!mine) return { ok: false, why: 'no such entry in that round' };
    const playerPubkey = mine.entry.playerPubkey;

    let fetched = 0, kept = 0, refused = 0;
    // AND EACH SIGNER NODE'S OWN WORD THAT IT DECIDED THE ENTRY BY §13C (x-no-quorum): not taken as the entry's
    // outcome here - it only says that signer node will sign nothing, which `shortPastWindow` counts.
    const noQuorumPeers = [];
    // THE ROUND'S COMMITTEE, read once: a peer result counts only under one of its keys (kanban #1489, #1502, #1512) - the
    // contract's nodes where this node holds no signer list
    const signers = this.round.signerNodes(roundIdBytes);
    const committee = signers.length ? signers : contract.nodes || [];
    // EVERY PEER RESULT TIED TO THIS ENTRY (kanban #1489, #1802, #1918, #1961; a reload's second entry, #1479): a PlayerResult
    // names its round and its player, never its entry, so a committee member's real signed result for the player's
    // other entry passes every check above. A peer filing it under this entry would have it stored here, outvote this
    // node's own result in every plurality read of the store (the Nostr result signed and published once, /results,
    // a slash proof against the honest signers) and push the committee's true rows out as duplicates. A peer result is
    // kept only when the transcript it names is this entry's: one this node holds or builds for it, or bytes a peer
    // serves that hash to that name and name this entry inside them (#entryTie). NOT GATED ON THIS SEAT'S VIEW OF THE
    // PLAYER'S ENTRIES (#1918): a seat short of E1 (its post lost, its door refused it - entry-relay.js measured 18 of
    // 114 two-entry rounds) sees a one-entry player and would keep E1's results under E2 unchecked. For a player with
    // one entry this only adds a /canonical ask for a dissent's transcript.
    const tie = this.#entryTie(roundIdBytes, entryIdBytes, contract);
    const pending = new Map();      // transcript hash (hex) -> the records naming it, until it is tied to this entry or not
    for (const peer of this.peersOf(roundIdBytes)) {
      let body;
      if (silent?.has(peer)) { refused++; continue; }   // it gave no answer in this pass (kanban #7802): as a peer that is down
      try {
        const url = `${peer}/results?round=${hex(roundIdBytes)}&entry=${hex(entryIdBytes)}`;
        // A PEER THAT IS SLOW IS A PEER THAT IS DOWN, AFTER THIS LONG. The call had no deadline at all, and a close
        // gather waits on it before it may move to the next entry - measured on the Daily, gathers running 2946 to
        // 6140 ms each while a page's own calls were aborting at 8 s. "A peer that is down is not a fault" was
        // already this function's rule; without a deadline it was a rule it could not keep.
        // kanban #1685: and a size cap (#1550) - the gather buffered a peer's whole /results, however large.
        const answer = await peerFetch(url);
        if (!answer.ok) { try { await answer.body?.cancel(); } catch { /* gone */ } refused++; continue; }
        const said = answer.headers.get('x-no-quorum');
        if (said) noQuorumPeers.push({ peer, outcome: said });
        body = await peerBody(answer, peerResultsCap(committee.length));   // kanban #1634: bounded, as #1550's pulls
      } catch (e) { if (e?.name === 'TimeoutError') silent?.add(peer); refused++; continue; }      // a peer that is down (or answers too much) is not a fault

      // THE RECORDS A PEER SENT, CHECKED: every one split, decoded, re-encoded to its own id and checked against the
      // signature under the key it names. This is the continuation after that peer answered, and it is timed because a
      // stall named only "a promise" is a stall nobody can act on (2026-09-17 19:15).
      timed(`close gather records ${hex(entryIdBytes).slice(0, 8)}`, () => {
        // record by record, each its type's size; kanban #1634: at most one check per committee key per answer, and
        // none for a key whose result this seat already holds (the store keeps the first valid one anyway)
        const tried = new Set();
        for (const record of cutSignedResults(body)) {
          fetched++;
          let r;
          try { r = decodePlayerResult(splitSignedResult(record).body); } catch { continue; }
          // only a record that would be checked marks its key: one about another round or player costs no signature
          if (hex(r.roundId) !== hex(roundIdBytes) || hex(r.playerPubkey) !== hex(playerPubkey)) continue;
          const key = hex(r.nodePubkey);
          if (tried.has(key)) continue;
          tried.add(key);
          // A KEY WHOSE RESULT IS HELD costs nothing more - unless the record is a DIFFERENT result about the same transcript (kanban #3919):
          // #1634's skip of every held key dropped a signer's second result before #storePeerResult could file it (5A.3 row 1, kanban #986),
          // so no TWO_RESULTS proof ever formed. Comparing ids and transcript hashes costs no signature; only such a record goes on to the checks
          const had = this.round.heldResult(roundIdBytes, entryIdBytes, r.nodePubkey);
          if (had && !this.#mayBeSecond(had, r)) continue;
          // THE CHEAP CHECKS FIRST, THEN THE TIE (kanban #2072, #1489 v1-refute-32-s4): round, player, committee key and
          // signature are checked here before a record may cost a peer ask, as signersNaming does - every peer result tied to
          // this entry, whatever this seat holds of the player's other entries (kanban #1918)
          const checked = this.#checkPeerResult(roundIdBytes, record, playerPubkey, committee);
          if (!checked) { refused++; continue; }
          const named = hex(checked.result.transcriptHash);
          if (!tie.known.has(named)) {
            if (!pending.has(named)) pending.set(named, []);
            pending.get(named).push(checked);
            continue;
          }
          if (this.#storePeerResult(roundIdBytes, entryIdBytes, checked)) kept++;
        }
      }, { over: 20 });
    }
    // THE TRANSCRIPTS NOT TIED HERE YET, all compared against one read of the peers (#1802, #2072): a dissent about this
    // entry still counts (and can be slashed) when its transcript is this entry's; one about the player's other entry is
    // refused. Only committee-signed results about this player get here, and the peers are asked once per gather, not
    // once per hash.
    for (const [named, records] of pending) {
      if (await tie.ties(named)) {
        for (const checked of records) if (this.#storePeerResult(roundIdBytes, entryIdBytes, checked)) kept++;
      } else refused += records.length;
    }

    const { held, seen } = timed(`close gather counted ${hex(entryIdBytes).slice(0, 8)}`, () => {
      const rows = this.round.results(roundIdBytes, entryIdBytes);
      return { held: rows, seen: verifiedFinal(rows.map((r) => r.bytes), {
        contract, signerNodes: this.round.signerNodes(roundIdBytes),
      }) };
    }, { over: 20 });
    // The entry is in the answer because a caller with a round's worth of
    // them cannot otherwise say which run each one is about.
    return { ok: true, entryId: entryIdBytes, fetched, kept, refused, held: held.length, noQuorumPeers, ...seen };
  }

  /**
   * POST THE AGREED RUN'S TRANSCRIPT WHERE ANYONE CAN REPLAY IT, AND SAY SO (P2).
   *
   * v4.6.2 §13A: a result is not FINAL until the canonical transcript it names
   * has been retrieved by the round's threshold of settlement signer nodes and posted
   * by them to the contract's `publication_relays[]`. Measured before this: a
   * seven-signer node run and a two-daemon round went FINAL and moved money with the
   * contract's relay asked nothing (publication-finality.test.js).
   *
   * This signer node, if it is one: take the transcript the agreed result names - its
   * own canonical one, else a peer's `/canonical`, either way only if its bytes
   * hash to that name - PUT it to every relay, read it back, and only when at
   * least one relay gives back the same bytes sign a posting. Then take every
   * peer's postings, each checked as far as it can be. Idempotent: a signer node that
   * has posted does not post again, and the gather is the same gather.
   */
  publish(roundIdBytes, entryIdBytes, { silent } = {}) {
    const key = `${hex(roundIdBytes)}:${hex(entryIdBytes)}`;
    let running = this.#publishing.get(key);
    if (!running) {
      running = this.#publish(roundIdBytes, entryIdBytes, silent).finally(() => this.#publishing.delete(key));
      this.#publishing.set(key, running);
    }
    return running;
  }

  #publishing = new Map();

  async #publish(roundIdBytes, entryIdBytes, silent) {
    const row = this.round.get(roundIdBytes);
    if (!row) return { ok: false, why: 'no such round' };
    const contract = decodeRoundContract(new Uint8Array(row.contract));
    const signerNodes = this.round.signerNodes(roundIdBytes);
    const mine = this.round.entriesOf(roundIdBytes).find((e) => hex(e.entryId) === hex(entryIdBytes));
    if (!mine) return { ok: false, why: 'no such entry in that round' };
    const playerPubkey = mine.entry.playerPubkey;

    // WHICH TRANSCRIPT: the one the agreed run names, and no other.
    const held = this.round.results(roundIdBytes, entryIdBytes);
    const seen = verifiedFinal(held.map((r) => r.bytes), { contract, signerNodes });
    // A NO-QUORUM ENTRY'S AGREED RE-RUN NAMES THE TRANSCRIPT (kanban #1038): it is the run that can become FINAL, whatever the late results say
    const standing = noQuorumGoesToRerun(contract) ? finalityOf(this.round, roundIdBytes, entryIdBytes) : null;
    const rerunRun = standing && standing.noQuorumRerun && standing.rerunResult ? standing.rerunResult : null;
    if (!rerunRun && (!seen.ok || !seen.final)) return { ok: false, why: seen.why || 'no run of that entry is agreed yet' };
    let transcriptHash = rerunRun ? rerunRun.transcriptHash : null;
    for (const r of rerunRun ? [] : held) {
      try {
        const res = decodePlayerResult(splitSignedResult(r.bytes).body);
        if (hex(runId(res)) === seen.runId) { transcriptHash = res.transcriptHash; break; }
      } catch { /* a record that does not decode names nothing */ }
    }
    if (!transcriptHash) return { ok: false, why: 'the agreed run names no transcript this node can read' };

    const report = { relays: [], refused: [] };
    const joined = signerNodes.some((s) => hex(s) === hex(this.round.pubkey));
    const said = this.round.postings(roundIdBytes, entryIdBytes).some((p) => hex(p.signerNodePubkey) === hex(this.round.pubkey));
    const relays = contract.publicationRelays || [];
    if (joined && !said && !relays.length)
      report.refused.push('the round contract names no publication relay, so this signer node can post its transcript nowhere');
    // THE TEST FAULT, LATE POSTING (test-dissent.js postsLateOn, off by default): for its one named entry this
    // seat posts nothing until its own clock reads the round's final_after + 10 s
    let holdLate = false;
    if (joined && !said && postsLateOn(entryIdBytes)) {
      let w = null; try { w = windowsOf(contract); } catch { w = null; }
      if (w && BigInt(this.round.now()) < w.finalAfterMs + LATE_POSTING_AFTER_MS) {
        holdLate = true;
        if (!this.latePostingSaid.has(hex(entryIdBytes))) {
          this.latePostingSaid.add(hex(entryIdBytes));
          const at = Number(w.finalAfterMs + LATE_POSTING_AFTER_MS);
          console.log(`[test-late-posting] ${hex(entryIdBytes).slice(0, 16)}: no posting until ${new Date(at).toISOString()}`);
          // AND THEN IT POSTS, whether or not anything still asks it to: an entry decided at the deadline is never published
          // again by the close, so the fault makes the late posting itself (measured live 2026-10-04: without this, the
          // late posting never existed). On this seat's own clock.
          const rid = new Uint8Array(roundIdBytes), eid = new Uint8Array(entryIdBytes);
          setTimeout(() => {
            this.publish(rid, eid).then((r) => console.log(`[test-late-posting] ${hex(eid).slice(0, 16)}: posted late - ${r && r.ok ? 'published' : (r && r.why) || 'done'}`),
              (e) => console.log(`[test-late-posting] ${hex(eid).slice(0, 16)}: the late posting failed: ${e.message}`));
          }, Math.max(0, at - Number(this.round.now())) + 500).unref?.();
        }
      }
    }
    if (joined && !said && relays.length && !holdLate) {
      const bytes = await this.#transcriptNamed(roundIdBytes, entryIdBytes, transcriptHash, report);
      const posted = bytes ? await postTranscript({ listed: relays, announced: this.peersOf(roundIdBytes), path: relayPath(transcriptHash), bytes,
        // a relay may hold the same run with another valid signature of one mark: the name decides, not the bytes
        sameBytes: (x, y) => hex(x) === hex(y) || carriesName(x, hex(transcriptHash), { protocolVersion: contract.protocolVersion, sessionPubkey: this.#sessionKeyOf(entryIdBytes) }) })
        : { held: [], refused: [] };
      const readBack = posted.held.length;
      report.relays.push(...posted.held);
      report.refused.push(...posted.refused);
      // THE POSTING NAMES THE BLOCK IT SITS IN (§13A, RULED 2026-09-24): this node's chain tip when it posts.
      const tip = chainIndex(this.round, roundIdBytes, contract);
      if (readBack && !tip.ok) report.refused.push(`this signer node names no block for its posting: ${tip.why}`);
      if (readBack && tip.ok) {
        const posting = { roundId: roundIdBytes, playerPubkey, transcriptHash, signerNodePubkey: this.round.pubkey, blockHash: tip.tipHash() };
        const body = encodeTranscriptPosting(posting);
        const signature = schnorr.sign(transcriptPostingId(posting), this.round.identity.secret);
        this.round.putPosting(roundIdBytes, entryIdBytes, this.round.pubkey, joinSignedPosting(body, signature));
      }
    }

    // AND THE OTHER SIGNER NODES' WORD, each checked here, never taken on arrival.
    for (const peer of this.peersOf(roundIdBytes)) {
      let body;
      if (silent?.has(peer)) continue;
      try {
        const answer = await peerFetch(`${peer}/postings?round=${hex(roundIdBytes)}&entry=${hex(entryIdBytes)}`);
        if (!answer.ok) continue;
        // BOUNDED, AND ONE CHECK PER SIGNER KEY (kanban #2729, audit #1489 r5-gossip-3, high; #1634 for /results): one seat answered 16 MiB of
        // copies of a posting naming its own key with random signatures and every honest seat verified each one on its thread (74,000 BIP-340
        // checks, ~48 s per publish). The read is capped at two postings per signer node, and an answer gets one check per signer key at most,
        // none for a key whose posting this seat already holds (a held posting is never replaced)
        body = await peerBody(answer, 2 * Math.max(1, signerNodes.length) * SIGNED_POSTING_BYTES);
      } catch (e) { if (e?.name === 'TimeoutError') silent?.add(peer); continue; }   // a peer that is down is not a fault
      const tried = new Set(this.round.postings(roundIdBytes, entryIdBytes).map((x) => hex(x.signerNodePubkey)));
      for (let at = 0; at + SIGNED_POSTING_BYTES <= body.length; at += SIGNED_POSTING_BYTES)
        this.#keepPeerPosting(roundIdBytes, entryIdBytes, body.slice(at, at + SIGNED_POSTING_BYTES), playerPubkey, signerNodes, tried, transcriptHash);
    }

    const count = transcriptIsPublished({
      roundId: roundIdBytes, playerPubkey, transcriptHash, postings: this.round.postings(roundIdBytes, entryIdBytes),
      signerNodes, settlementSlots: contract.settlementSlots, verify: (s, m, k) => schnorr.verify(s, m, k),
    });
    return { ...count, entryId: entryIdBytes, ...report };
  }

  /**
   * AN OBJECTION BUNDLE AT THIS SEAT'S DOOR (§13ARULED 2026-10-04): checked here, on its own
   * evidence, before anything is stored - the objector's signature, what it names, the transcript's hash and chain, that
   * it is this entry's, a committee member's receipt on every checkpoint, and a replay under the round's own core through
   * the same pool as a close (first in its queue: it is objected). `signedResultId` is the run it is filed against.
   * AN AUDITOR'S REPLAY (§13A.1, kanban #725) runs the very same check: it holds the round but neither its entries nor a seat in it, so
   * it hands the entry contract (`given.entry`, checked against the entry id) and the committee it drew (`given.committee`).
   * `later` beside holds:false (kanban #7788): this seat has no beacon or no loaded core YET, so it judged nothing; the door says 503 while the
   * round's window is open. Not `notReady`: nothing is waited for here and the entry is not held.
   * `given.arrivedMs`: when the bundle reached the door, on the round's clock (none: now).
   */
  async checkObjection(roundIdBytes, entryIdBytes, bundle, signedResultId, given = {}) {
    const row = this.round.get(roundIdBytes);
    if (!row) return { holds: false, step: 'names', why: 'no such round' };
    const contract = decodeRoundContract(new Uint8Array(row.contract));
    const found = given.entry ? { entryId: entryIdBytes, entry: given.entry }
      : this.round.entriesOf(roundIdBytes).find((e) => hex(e.entryId) === hex(entryIdBytes));
    if (!found) return { holds: false, step: 'names', why: 'no such entry in that round' };
    const beacon = beaconFor(this.randomnessFor, contract, roundIdBytes, found.entry, entryIdBytes, this.chainFor);
    if (!beacon.ok) return { holds: false, step: 'replay', why: `no beacon to replay under: ${beacon.why}`, later: beacon.later === true && this.randomnessFor !== NO_RANDOMNESS_SOURCE };
    const none = {}, core = this.#coreOf(roundIdBytes, none);
    if (!core) return { holds: false, step: 'replay', why: 'this signer node holds no core for that round', later: none.later === true };
    const world = await this.#worldOf(roundIdBytes, entryIdBytes, found.entry, beacon.hash, this.#canonicalOf(roundIdBytes, entryIdBytes));   // kanban #6143
    // THE DOOR IS OPEN TO ANYONE, SO ITS REPLAYS ARE BOUNDED (audit: every bundle that passed the cheap checks cost a
    // full replay, ~1.4 s measured live, first in the pool - a flood of copies would have starved the closes):
    //   - ONE CHECK IN FLIGHT PER ENTRY: the next bundle for that entry waits its turn (its arrival is already stamped at
    //     the door, so waiting never makes an objection late);
    //   - THE SAME RUN IS REPLAYED ONCE: a replay is keyed by the input it replays (the parsed form and marks, kanban
    //     #1517), kept in flight and after, so copies of one bundle share one answer;
    //   - AND IN THE ORDINARY CLASS: a check is not yet an objection, so it does not go ahead of a close. The re-run a held
    //     objection starts is still first (rerun, objected: true).
    // A CHECK QUEUED OR RUNNING HERE HOLDS ITS ENTRY (kanban #1225, audit 2 #1204 SETTLEMENT-3): a pending objection held the entry SUSPENDED
    // for 120 s only, but checks of one entry run one at a time - a valid objection behind enough junk bundles (or on a loaded seat) waited past
    // that, the seat signed FINAL, released P and acked, and the objection was re-dated late. finality.js reads this count: while it is above 0
    // the pending row holds whatever its age (a restart clears both).
    // PER ENTRY'S MEMORY AT THE DOOR (kanban #1878), and A VARIANT PAST THE CAP refused here, before the hold below: it
    // is never replayed, so it neither waits its turn nor keeps the entry SUSPENDED
    const memKey = `${hex(roundIdBytes)}:${hex(entryIdBytes)}`;
    let mem = this.objectionMemory.get(memKey);
    if (!mem) {
      mem = { reference: new Map(), good: new Set(), variants: new Set(), askedMs: new Map() };
      this.objectionMemory.set(memKey, mem);
      if (this.objectionMemory.size > OBJECTION_MEMORY_ENTRIES) this.objectionMemory.delete(this.objectionMemory.keys().next().value);
    }
    const keyHash = (k) => hex(sha256(new TextEncoder().encode(k)));
    const marksKeyOf = (marks) => JSON.stringify((marks || []).map((m) => [m.tick, hex(m.stateHash)]));
    const admitReplay = (k) => {
      const h = keyHash(k);
      if (mem.good.has(h) || mem.variants.has(h)) return true;
      if (mem.variants.size >= OBJECTION_VARIANTS_PER_ENTRY) return false;
      mem.variants.add(h);
      return true;
    };
    {
      const k = liveRunKeyOf(bundle);
      // ...BUT NEVER WHILE A REFERENCE FETCH IS DUE (kanban #2017, #2051): a cap filled while the committee seats were down
      // for a moment must not close the door for the entry for good. Once the retry time has passed, the bundle goes in, so
      // referenceRuns asks the seats again - fetch first, the cap after, and only if no run reproduces the marks.
      const lastAsk = mem.askedMs.get('at');
      const fetchDue = lastAsk === undefined || Date.now() - lastAsk >= OBJECTION_REFERENCE_RETRY_MS;
      if (k !== null && !dissentsOn(entryIdBytes) && mem.variants.size >= OBJECTION_VARIANTS_PER_ENTRY && mem.reference.size === 0 && !fetchDue) {
        const h = keyHash(k);
        if (!mem.good.has(h) && !mem.variants.has(h))
          return { holds: false, step: 'replay', why: `this seat has already replayed ${OBJECTION_VARIANTS_PER_ENTRY} different inputs for that entry's live run, `
            + 'and holds no run of it that reproduces the receipted checkpoints to check these against - refused without a replay (kanban #1878)' };
      }
    }
    const live = this.round.objectionChecks || (this.round.objectionChecks = new Map());
    const liveKey = hex(entryIdBytes);
    live.set(liveKey, (live.get(liveKey) || 0) + 1);
    const tail = this.objectionTurns.get(hex(entryIdBytes)) || Promise.resolve();
    let release;
    const turn = new Promise((r) => { release = r; });
    const mine = tail.then(() => turn);
    this.objectionTurns.set(hex(entryIdBytes), mine);
    await tail;
    try {
      const at = {
        bundle, roundId: roundIdBytes, entryId: entryIdBytes, entry: found.entry, contract,
        committee: given.committee || this.round.signerNodes(roundIdBytes), signedResultId, core, roundRandomness: world.hash,
        verify: (sig, msg, key) => verifyKept(sig, msg, key), hashTicks: given.hashTicks || [],
        // THIS SEAT'S OWN RUN OF THE ENTRY (kanban #1706): a live run's inputs that differ from it are checked against its
        // replay, one key per entry, instead of each costing a replay of its own (objection-check.js 7a)
        ownInputs: () => this.round.transcript(roundIdBytes, entryIdBytes),
        // A LIVE RUN'S INPUTS ARE BOUND TO THE ONES THIS SEAT STORED, which the session key signed (kanban #1952, #1990)
        storedInputs: (() => { try { return this.round.transcript(roundIdBytes, entryIdBytes); } catch { return null; } })(),
        heldThroughTick: (() => { try { const c = this.round.canonicalTranscript(roundIdBytes, entryIdBytes); return Number.isInteger(c && c.throughTick) ? c.throughTick : null; } catch { return null; } })(),   // kanban #2596
        // A REFERENCE RUN WHERE THIS SEAT'S OWN DOES NOT REPRODUCE THE MARKS (kanban #1878): the first run that did, carried or
        // fetched, remembered per entry and marks; else the run the committee seats hand out (GET /replay/transcript), asked
        // at most once per OBJECTION_REFERENCE_RETRY_MS while none is held. Each is checked by its replay against the marks.
        knownRun: (marks) => mem.reference.get(marksKeyOf(marks)) || null,
        keepRun: (form, k) => {
          mem.good.add(keyHash(k));
          const mk = JSON.parse(k)[1];
          const at = JSON.stringify(mk);
          if (!mem.reference.has(at) && mem.reference.size < 4) mem.reference.set(at, form);
        },
        referenceRuns: async () => {
          const now = Date.now();
          const last = mem.askedMs.get('at');
          if (last !== undefined && now - last < OBJECTION_REFERENCE_RETRY_MS) return [];
          mem.askedMs.set('at', now);
          const got = await Promise.all(this.peersOf(roundIdBytes).slice(0, 9).map(async (peer) => {
            try {
              const r = await peerFetch(`${peer}/replay/transcript?round=${hex(roundIdBytes)}&entry=${hex(entryIdBytes)}`, PEER_WAIT_MS, seatReadHeaders(this.round, roundIdBytes, entryIdBytes));
              if (r.status !== 200) { try { await r.body?.cancel(); } catch { /* gone */ } return null; }
              return await peerJson(r);
            } catch { return null; }
          }));
          return got.filter(Boolean);
        },
        admitReplay,
        replayRun: (form, entry, options) => {
          // KEYED BY WHAT IS REPLAYED, NOT BY THE BYTES POSTED (kanban #1517): the raw transcript + inputs bytes let a
          // stranger make every copy of one run a fresh key (whitespace or an unknown key in a live run's inputs, or an
          // inputs part beside a batch transcript, never read) - each a full replay, the entry held SUSPENDED behind
          // them. The parsed replay form (replayFormOf / inputsFormOf: fixed fields, integers only) and the marks it
          // must reproduce are the replay's whole input for this entry, so any bytes giving the same input share one job.
          // And rows no replay applies are dropped before the key (inputsFormOf, kanban #1706), so they make no new key.
          let content = '';
          try {
            content = hex(sha256(new TextEncoder().encode(replayKeyOf(form, options.marks))));
          } catch { content = ''; }
          const ticksAsked = (options.hashTicks || []).join('.');
          const key = `${hex(roundIdBytes)}:${hex(entryIdBytes)}:${content}${ticksAsked ? `:h${ticksAsked}` : ''}`;
          const had = content && this.objectionReplays.get(key);
          if (had) return had;
          this.objectionReplayCount++;
          const job = this.pool.submit({ core, key: `${hex(roundIdBytes)}:${hex(entryIdBytes)}:objection:${++objectionJobs}`,
            objected: false, transcript: form, source: null, entry, options: { roundRandomness: options.roundRandomness, marks: options.marks || [], ...(ticksAsked ? { hashTicks: options.hashTicks } : {}) } });
          if (content) {
            this.objectionReplays.set(key, job);
            // no level of that day round here yet (replay.js `notReady`, kanban #5219): that is no answer to keep, the next check replays
            job.then((a) => { if (a && a.notReady) this.objectionReplays.delete(key); }, () => this.objectionReplays.delete(key));
            if (this.objectionReplays.size > 256) this.objectionReplays.delete(this.objectionReplays.keys().next().value);
          }
          return job;
        },
      };
      // PROVEN ONCE, NOT AGAIN (kanban #2596): after one piece of the signed result's run was refused, the next true beginning of it is refused before its
      // replay, so pieces in a row do not hold the entry SUSPENDED one replay each. Anything else goes on to its own replay
      const proven = !given.entry && !dissentsOn(entryIdBytes) && signedResultId instanceof Uint8Array && mem.named && mem.named.bytes && mem.named.proven
        && mem.named.proven.run === hex(signedResultId) ? mem.named : null;
      if (proven) at.knownPiece = async () => { const cut = await cutPieceOf({ ...at, named: proven.bytes, through: proven.proven.through }); return cut ? cut.why : null; };
      const checked = await checkObjectionBundle(at);
      // ONE THAT WOULD BE TAKEN MAY STILL BE A CUT PIECE of the run the signed result is over (kanban #2596). Not at an auditor: it holds no result
      if (!checked.holds || given.entry || dissentsOn(entryIdBytes)) return checked;
      const named = await this.#namedBeyond(roundIdBytes, entryIdBytes, contract, signedResultId, bundle, mem, given.arrivedMs ?? null);
      if (named === NO_TIME_TO_ASK) return { holds: false, notReady: true, step: 'chain', why: 'the seats could not be asked in time for the transcript the signed result names' };
      const cut = named && await cutPieceOf({ ...at, named });
      if (cut && cut.notReady) return { holds: false, notReady: true, step: 'replay', why: cut.why };
      if (cut && mem.named && mem.named.bytes === named) mem.named.proven = { run: hex(signedResultId), through: cut.through };
      return cut ? { holds: false, step: 'chain', why: cut.why } : checked;
    } finally {
      release();
      if (this.objectionTurns.get(hex(entryIdBytes)) === mine) this.objectionTurns.delete(hex(entryIdBytes));
      { const n = (live.get(liveKey) || 1) - 1; if (n > 0) live.set(liveKey, n); else live.delete(liveKey); }
    }
  }

  /**
   * THE TRANSCRIPT A SIGNED RESULT NAMES, where it may go on after the one an objection carries, or null. Only for a result a threshold of the committee
   * signed. The bytes are this seat's own or any seat's (GET /canonical): the hash proves them. The asks are repeated for NAMED_TRANSCRIPT_WAIT_MS,
   * once per entry and result and never past objectionWaitEndsMs of its arrival. EVERY SEAT IS ASKED ONCE WHATEVER THE CLOCK SAYS, each for PEER_DATA_WAIT_MS:
   * a check that starts late, and each further objection, makes that one ask; only then, unanswered, the objection is judged without the bytes. An ask the
   * window has no time for (three quarters of the way, objectionWaitEndsMs) answers NO_TIME_TO_ASK: nothing is taken, the signed result stands.
   */
  async #namedBeyond(roundIdBytes, entryIdBytes, contract, signedResultId, bundle, mem, arrivedMs = null) {
    try {
      if (!(signedResultId instanceof Uint8Array) || this.#headToHead(contract)) return null;
      const committee = new Set(this.round.signerNodes(roundIdBytes).map((x) => hex(x))), run = hex(signedResultId);
      const quorum = (rows, read) => {
        const by = new Set(); let hash = null;
        for (const row of rows) { try { const { result, ok } = read(row.bytes); if (hex(runId(result)) !== run || !committee.has(hex(result.nodePubkey)) || !ok()) continue; by.add(hex(result.nodePubkey)); hash = result.transcriptHash; } catch { /* names nothing */ } }
        return by.size >= receiptsNeeded(contract.gameVerifySlots) ? hash : null;
      };
      const hash = quorum(this.round.results(roundIdBytes, entryIdBytes), (b) => { const x = splitSignedResult(b), result = decodePlayerResult(x.body); return { result, ok: () => schnorr.verify(x.signature, resultId(result), result.nodePubkey) }; })
        || quorum(this.round.reruns(roundIdBytes, entryIdBytes), (b) => { const x = splitSignedRerun(b), re = decodeRerunResult(x.body); return { result: re.result, ok: () => schnorr.verify(x.signature, rerunResultId(re), re.result.nodePubkey) }; });
      if (!hash || await namedIsWithin({ bundle, namedHash: hash, contract })) return null;
      const want = hex(hash), had = mem.named && mem.named.want === want ? mem.named : null;
      if (had && had.bytes) return had.bytes;
      const kept = mem.named = had || { want, bytes: null, waited: false };
      const good = (bytes) => carriesName(bytes, want, { protocolVersion: contract.protocolVersion, sessionPubkey: this.#sessionKeyOf(entryIdBytes) });
      try { const own = this.round.canonicalTranscript(roundIdBytes, entryIdBytes); if (hex(own.hash) === want) return (kept.bytes = own.bytes); } catch { /* not held here */ }
      const now = Number(this.round.now()), arrived = Number(arrivedMs ?? now), from = Date.now();
      const ends = objectionWaitEndsMs(this.round, roundIdBytes, arrived), latest = objectionWaitEndsMs(this.round, roundIdBytes, arrived, 3n);
      const until = from + (kept.waited || ends === null ? 0 : Math.min(NAMED_TRANSCRIPT_WAIT_MS, ends - now)), last = latest === null ? Infinity : from + latest - now;
      kept.waited = true;
      const sleep = (ms, end) => new Promise((go) => { setTimeout(go, Math.max(0, Math.min(ms, end - Date.now()))).unref?.(); });
      for (let asked = false; !asked || Date.now() < until;) {
        const asks = [], over = asked ? until : last;   // the first ask is a whole one
        if (Date.now() >= last) return NO_TIME_TO_ASK;
        for (const peer of this.peersOf(roundIdBytes)) {
          if (kept.bytes || Date.now() >= over) break;
          const ask = (async () => {
            try {
              const r = await peerFetch(`${peer}/canonical?round=${hex(roundIdBytes)}&entry=${hex(entryIdBytes)}`, Math.max(1, Math.min(last, Math.max(until, Date.now() + PEER_DATA_WAIT_MS)) - Date.now()), seatReadHeaders(this.round, roundIdBytes, entryIdBytes));
              if (!r.ok) { await dropBody(r); return; }
              const bytes = await peerBody(r, canonicalMaxBytes(contract.blockTicks));
              if (!kept.bytes && good(bytes)) kept.bytes = bytes;
            } catch { /* another seat may have it */ }
          })();
          asks.push(ask);
          await Promise.race([ask, sleep(NAMED_TRANSCRIPT_NEXT_PEER_MS, over)]);   // a slow seat holds up no other
        }
        const all = Promise.all(asks);
        for (let done = false; !kept.bytes && !done && Date.now() < over;) done = await Promise.race([all.then(() => true), sleep(250, over).then(() => false)]);
        if (kept.bytes) break;
        if (!asked && Date.now() >= last - 5) return NO_TIME_TO_ASK;   // cut short: no whole ask
        asked = true;
        await sleep(NAMED_TRANSCRIPT_RETRY_MS, until);
      }
      return kept.bytes;
    } catch (e) { console.log(`[objection] ${hex(entryIdBytes).slice(0, 16)}: the transcript the signed result names was not read: ${e.message}`); return null; }
  }

  /** The beacon a proof's replay runs under, of a contract in the proof: a seat that does not hold the round reads the chain the same way (kanban #1065). */
  proofBeacon(contract, roundIdBytes, entry, entryIdBytes) { return beaconFor(this.randomnessFor, contract, roundIdBytes, entry, entryIdBytes, this.chainFor); }

  /** A proof's replay in this seat's pool, in the ordinary class: it goes ahead of no close. */
  proofReplay(roundIdBytes, entryIdBytes, core) {
    return (form, entry, options) => this.pool.submit({ core, key: `${hex(roundIdBytes)}:${hex(entryIdBytes)}:proof:${++objectionJobs}`, objected: false, transcript: form, source: null, entry,
      options: { roundRandomness: options.roundRandomness, marks: options.marks || [] } });
  }

  /**
   * RE-RUN A SUSPENDED RESULT, AND COUNT THE COMMITTEE'S RE-RUNS (v4.6.2 §13A).
   *
   * "The full committee re-runs the canonical transcript; the replay outcome is
   * authoritative." Measured before this: a result five of seven signed and a
   * valid objection contradicted stayed SUSPENDED two windows later, nothing
   * released and nothing re-run (rerun.test.js, 2f01ea1).
   *
   * This signer node, if it is one and has not re-run this run yet: replays the run
   * again through the same pool as the close - a new job, not its old answer -
   * and signs the result the CURRENT canonical transcript gives, tied to the
   * contradicted run. Then takes every peer's re-runs, each checked. Returns the
   * count; whether it replaces SUSPENDED is `resultFinality`'s to say.
   */
  async rerun(roundIdBytes, entryIdBytes, contradictedRunId) {
    const row = this.round.get(roundIdBytes);
    if (!row) return { ok: false, why: 'no such round' };
    const contract = decodeRoundContract(new Uint8Array(row.contract));
    const signerNodes = this.round.signerNodes(roundIdBytes);
    const found = this.round.entriesOf(roundIdBytes).find((e) => hex(e.entryId) === hex(entryIdBytes));
    if (!found) return { ok: false, why: 'no such entry in that round' };
    const report = { refused: [] };

    const joined = signerNodes.some((s) => hex(s) === hex(this.round.pubkey));
    const done = this.round.reruns(roundIdBytes, entryIdBytes).some((r) => hex(r.signerNodePubkey) === hex(this.round.pubkey));
    // A NO-QUORUM ENTRY (kanban #1038) MAY HAVE NO CANONICAL TRANSCRIPT YET: no replay for it until it has, since this is asked again every few seconds on seats already short of time
    let ready = true;
    const carriedRule = rerunsCarriedMarks(contract.protocolVersion);   // kanban #7271
    if (joined && !done && carriedRule) await this.#takeCarried(roundIdBytes, entryIdBytes, contract);
    if (joined && !done && contradictedRunId.every((b) => b === 0)) {
      try { this.round.canonicalTranscript(roundIdBytes, entryIdBytes); } catch (e) { ready = false; report.refused.push(e.message); }
      // NOR WHILE A PEER IT CANNOT REACH COULD LENGTHEN THAT TRANSCRIPT (kanban #1060), the rule for a first result (#kept). Measured on seven seats with nobody handing receipts over: a
      // first mark forwarded at the start has its 5 receipts, so four seats signed re-runs over that prefix; the seat back at + 808 s signed over the whole run. Same outcome and
      // score, two transcripts, 4 and 1, VOID at the window's end.
      const down = this.#unreached(roundIdBytes, this.carried.get(`${hex(roundIdBytes)}:${hex(entryIdBytes)}`));
      // NOT FOR EVER (kanban #7271): a seat that showed four others the final mark and went silent, its own receipt withheld, held their re-runs to the window's
      // end - 2 of 5, the stake went back. Past half the re-run window what the threshold receipted by then is re-run; a seat back before that is still heard
      const win = windowsOf(contract), heard = carriedRule && BigInt(this.round.now()) >= win.rerunOpenMs + (win.rerunCloseMs - win.rerunOpenMs) / 2n;
      if (ready && down && !heard && this.#mightGrow(roundIdBytes, entryIdBytes, down)) { ready = false; report.refused.push(`waiting on ${down} signer node(s) whose receipts could lengthen the transcript`); }
    }
    if (joined && !done && ready) {
      const beacon = beaconFor(this.randomnessFor, contract, roundIdBytes, found.entry, entryIdBytes, this.chainFor);
      if (!beacon.ok) report.refused.push(beacon.why);
      else {
        const inputs = this.#inputsNow(roundIdBytes, entryIdBytes);
        let answer = await this.pool.submit({ core: this.#coreOf(roundIdBytes),
          key: `${hex(roundIdBytes)}:${hex(entryIdBytes)}:rerun`,
          objected: true,
          ...this.#runFor(roundIdBytes, entryIdBytes),
          entry: found.entry,
          options: { roundRandomness: beacon.hash },
        });
        let canonical = null;
        const carriedAt = typeof this.round.carriedStamp === 'function' ? this.round.carriedStamp(roundIdBytes, entryIdBytes) : null;
        const world = await this.#worldOf(roundIdBytes, entryIdBytes, found.entry, beacon.hash, this.#canonicalOf(roundIdBytes, entryIdBytes));   // kanban #6143
        if (world.answer) answer = world.answer;
        if (!answer.ok && this.#genesisRun(roundIdBytes, entryIdBytes, contract, this.#canonicalOf(roundIdBytes, entryIdBytes), answer))   // kanban #7199
          answer = { ok: true, outcome: 'FORFEIT', score: 0, coreHash: this.#coreOf(roundIdBytes)?.hash };
        if (!answer.ok) report.refused.push(answer.why);
        else {
          try { canonical = this.round.canonicalTranscript(roundIdBytes, entryIdBytes); }
          catch (e) { report.refused.push(e.message); }
        }
        // A RE-RUN IS AFTER THE CLOSE TOO: a run LIVE at its last receipted
        // mark is the same FAILED the close signed (§15, ruled 2026-09-12).
        let scored = canonical   // every run at its last carried mark and its committed inputs, as the close (kanban #3372, #3567)
          ? await this.#atLastMark(roundIdBytes, entryIdBytes, found.entry, answer, canonical, { roundRandomness: world.hash })
          : answer;
        // §13B AT ANY TICK HOLDS IN A RE-RUN TOO (audit): an entry this seat holds a proven fork of is re-run as
        // FORFEIT, score 0 - never the replayed run, or an objection against its FORFEIT would hand the equivocator its run back
        if (canonical) {
          if (!this.round.provenFork(roundIdBytes, entryIdBytes)) await this.#equivocationProven(roundIdBytes, entryIdBytes);
          const fork = this.round.provenFork(roundIdBytes, entryIdBytes);
          if (fork) scored = { ok: true, outcome: 'FORFEIT', score: 0, coreHash: this.#coreOf(roundIdBytes)?.hash };
          // §13D COPIED RUN HOLDS IN A RE-RUN TOO (kanban #3612): a copy is re-run as FORFEIT, score 0, as the close signed it
          else if (this.copiedRunOf(roundIdBytes, entryIdBytes, canonical)) scored = { ok: true, outcome: 'FORFEIT', score: 0, coreHash: this.#coreOf(roundIdBytes)?.hash };
        }
        // A PRICE ROUND'S RE-RUN CARRIES ITS FRONT, as its first result does (#sign; kanban #3903): without it the re-run of an honest price round named
        // another run than the one it re-ran, and an agreed re-run contradicted the honest first result
        // A round of a version the 1.9 line wrote (27..39) re-runs as 1.9.31 does: with its front only at or above the cut-over (ruling #4066)
        let priceRound = false;
        if (Number(contract.protocolVersion) >= TWO_ZERO_VERSION || priceFrontJudged(contract)) {
          try { priceRound = !!(this.round.pricesRequired && this.round.pricesRequired(encodeRoundContract(contract))); } catch { priceRound = false; }
        }
        const built = canonical && resultFrom({
          answer: scored, contract, entry: found.entry, transcript: canonical, entryId: entryIdBytes,
          nodePubkey: this.round.pubkey, stopped: true, priceRound,
        });
        if (built && !built.ok) report.refused.push(built.why);
        // kanban #7400: not for a run that moved while it was replayed - this is asked again every few seconds
        const moved = built && built.ok ? this.#moved(roundIdBytes, entryIdBytes, { carried: carriedAt, inputs }) : null;
        if (moved) report.refused.push(moved.why);
        // THE RE-RUN CARRIES WHEN IT WAS SIGNED, ON THIS SEAT'S CLOCK (§13A, WINDOW-10-SPEC, RULED 2026-10-01): a holder
        // counts it only within 5 s of its own clock at arrival, before its re-run window's end + 5 s.
        if (built && built.ok && !moved) {
          // THE TEST FAULT (test-dissent.js, off by default): for its one named entry this seat signs a different run.
          const result = dissentsOn(entryIdBytes) ? { ...built.result, score: (built.result.score + 1) >>> 0 } : built.result;
          if (dissentsOn(entryIdBytes)) console.log(`[test-dissent] ${hex(entryIdBytes).slice(0, 16)}: re-run signed with score ${result.score}, not ${built.result.score}`);
          const x = { contradictedRunId, signedAtMs: BigInt(this.round.now()), result };
          const signature = schnorr.sign(rerunResultId(x), this.round.identity.secret);
          this.round.putRerun(roundIdBytes, entryIdBytes, this.round.pubkey, joinSignedRerun(encodeRerunResult(x), signature));
        }
      }
    }

    await this.gatherReruns(roundIdBytes, entryIdBytes, contradictedRunId);

    const count = rerunIsAgreed({
      roundId: roundIdBytes, playerPubkey: found.entry.playerPubkey, contradictedRunId,
      records: this.round.reruns(roundIdBytes, entryIdBytes), signerNodes, slots: contract.gameVerifySlots,
      verify: (s, m, k) => schnorr.verify(s, m, k),
    });
    return { ...count, ...report };
  }

  /**
   * THE OTHER SIGNER NODES' RE-RUNS OF ONE ENTRY, each checked here, never taken on arrival. `contradictedRunId`: only re-runs of that run are kept (kanban #3362);
   * null keeps any. A PARAMETER (kanban #3911): #3362 passed it on from here without declaring it, so every pass that read a peer's re-run threw "contradictedRunId is
   * not defined" - measured on the 2.0 devnet, seats 2-7 held an in-time objection SUSPENDED and none of them ever finished a re-run pass: "1 of 5" for good, no slash
   */
  async gatherReruns(roundIdBytes, entryIdBytes, contradictedRunId = null) {
    const found = this.round.entriesOf(roundIdBytes).find((e) => hex(e.entryId) === hex(entryIdBytes));
    if (!found) return;
    const signerNodes = this.round.signerNodes(roundIdBytes);
    for (const peer of this.peersOf(roundIdBytes)) {
      let body;
      try {
        const answer = await peerFetch(`${peer}/reruns?round=${hex(roundIdBytes)}&entry=${hex(entryIdBytes)}`);
        if (!answer.ok) continue;
        // kanban #2729: the same bound as /postings - two re-runs per signer node read (a price round's result is 10 bytes longer), one check per
        // signer key and answer (a held re-run may still be replaced by a fresh one that counts, putRerun, so held keys are checked again)
        body = await peerBody(answer, 2 * Math.max(1, signerNodes.length) * (SIGNED_RERUN_BYTES + 16));
      } catch { continue; }
      const tried = new Set();
      for (const rec of cutSignedReruns(body))
        this.#keepPeerRerun(roundIdBytes, rec.slice(), found.entry.playerPubkey, signerNodes, entryIdBytes, tried, contradictedRunId);
    }
  }

  /**
   * FILE A SLASH PROOF AGAINST EVERY SIGNER NODE THE RE-RUN CONTRADICTED (§13A, 5A.3B).
   *
   * "Every node that signed the contradicted result is slashed (§5A.3)." 5A.3B
   * step 1, anyone publishes the fraud proof; step 2, it is mechanically
   * checkable. So for each result this node holds whose run is the contradicted
   * one: a REPLAY_CONTRADICTS proof naming the canonical transcript, the signed
   * result and the bond the signer node's OWN advertisement names - filed only if
   * `slashHolds` says it slashes, kept beside its evidence, served, and posted
   * to the round's relays. The one judgement, that the replay differed, is this
   * node's own replay: it is the re-run's authoritative outcome and not the
   * contradicted one. Steps 3 and 5 are the arbitration set's.
   */
  async fileSlashProofs(roundIdBytes, entryIdBytes, contradictedRunId, authoritativeRunId) {
    return this.#fileFirstResultProofs(roundIdBytes, entryIdBytes, contradictedRunId,
      (myRun) => myRun !== hex(contradictedRunId) && myRun === hex(authoritativeRunId));
  }

  /**
   * THE FIRST RESULT'S SIGNERS, WHEN THE ENTRY ENDS VOID - OR FORFEIT BY §13C (§13A; RULED 2026-09-24, ruling C
   * steps 2 and 3: "the slashing of the first result's signers stands, because the objection that proved them wrong
   * already exists"). The same proof, evidence (the signer's own signed player result), check (`slashHolds`) and table
   * (slash_proofs) as `fileSlashProofs`, and the same dedupe. What differs is the verdict: there is no authoritative
   * re-run to agree with, so it is this node's own replay differing from the contradicted run - the fact the first
   * objection held on. Filed only when this node answers VOID by a second objection, or VOID or FORFEIT by §13C at the
   * re-run window's end; never while SUSPENDED or PROVISIONALLY_FINAL. Money is not touched.
   */
  async fileFirstResultSlashProofs(roundIdBytes, entryIdBytes) {
    const standing = finalityOf(this.round, roundIdBytes, entryIdBytes);
    // AND A LATE OBJECTION (§13A, WINDOW-10-SPEC): one that reached this seat after its close + 5 s suspends nothing and
    // the run is FINAL, but "a valid objection is also a fraud proof against every node that signed the contradicted
    // result ... that proof has no deadline: it is filed for slashing".
    const late = standing.state === 'FINAL' && standing.lateObjection && !standing.contradictedRunId;
    const ended = (standing.state === 'VOID' && (standing.secondObjection || standing.noQuorum))
      || (standing.state === 'FORFEIT' && standing.noQuorum) || late;
    if (!ended || !standing.runId)
      return { filed: [], refused: [`that entry has not ended VOID or FORFEIT after an objection (it is ${standing.state || 'without a result'}), so its first result's signers are not slashed yet`], published: 0 };
    const contradicted = Buffer.from(standing.secondObjection ? standing.contradictedRunId : standing.runId, 'hex');
    // A LATE OBJECTION IS ITS OWN REPLAY (kanban #972, measured 11-04 on the slash-release regtest: all seven signers signed the false run, the
    // objection held at all 19 seats, and not one filed - each filer needed a signed result of its own that differed, and a committee that lies
    // as one has none). The objection held here because this seat replayed the run under the round's core and the replay contradicts it, so
    // that replay is the differing one: a seat files with it whether it signed nothing or signed the false run itself.
    const report = await this.#fileFirstResultProofs(roundIdBytes, entryIdBytes, contradicted, (myRun) => myRun !== hex(contradicted), { objectionReplay: late });
    // AND BY NAME, THE ONES WHO ARE NOT FILED AGAINST: this node, whose own result is the replay; and a re-run signer
    // who never signed the contradicted result.
    const signedFirst = new Set();
    for (const r of this.round.results(roundIdBytes, entryIdBytes)) {
      try {
        const body = decodePlayerResult(splitSignedResult(r.bytes).body);
        if (hex(runId(body)) === hex(contradicted)) signedFirst.add(hex(body.nodePubkey));
      } catch { /* a record that does not decode signed nothing */ }
    }
    const me = hex(this.round.pubkey);
    report.refused.unshift(`${me.slice(0, 16)}: this node's own result, which is the replay`);
    const named = new Set([me]);
    for (const r of this.round.reruns(roundIdBytes, entryIdBytes)) {
      const who = hex(r.signerNodePubkey);
      if (named.has(who) || signedFirst.has(who)) continue;
      named.add(who);
      report.refused.push(`${who.slice(0, 16)}: signed the re-run, not the contradicted result`);
    }
    return report;
  }

  /**
   * SLASH PROOFS AGAINST THE ROUND'S CONTRADICTED AUDITS (§13A.1, kanban #724, #725): "an AUDIT over a result that a valid objection
   * later contradicts is a fraud proof against its signer ... and slashes its bond". Until this a contradicted AUDIT was only unpaid.
   * Filed where the first result's signers are - an agreed re-run of another run, VOID or FORFEIT after an objection, a late
   * objection - with the same standing and the same verdict: the contradicted run is the one those filings name, and the replay is
   * this node's own signed result differing from it (and, for an agreed re-run, being the authoritative run). One proof per AUDIT
   * held (`audits`: [{ bytes, signature }] from the seat's desk), checked by `slashHoldsOnAudit` against the round's eligible set
   * (`eligible`, `total`) with `vrf`, stored once per auditor and round, and published to the round's relays. Money is not touched.
   */
  async fileAuditSlashProofs(roundIdBytes, entryIdBytes, { audits = [], eligible, total, vrf } = {}) {
    const report = { filed: [], refused: [], published: 0 };
    if (!audits.length) return report;
    const row = this.round.get(roundIdBytes);
    if (!row) { report.refused.push('no such round'); return report; }
    const contract = decodeRoundContract(new Uint8Array(row.contract));
    const standing = finalityOf(this.round, roundIdBytes, entryIdBytes);
    // THE CONTRADICTED RUN, AS THE FIRST-RESULT FILINGS READ IT
    let contradicted = null, differs = null;
    if (standing.state === 'FINAL' && standing.contradictedRunId && standing.runId) {
      contradicted = standing.contradictedRunId;
      differs = (myRun) => myRun !== contradicted && myRun === standing.runId;
    } else {
      const late = standing.state === 'FINAL' && standing.lateObjection && !standing.contradictedRunId;
      const ended = (standing.state === 'VOID' && (standing.secondObjection || standing.noQuorum))
        || (standing.state === 'FORFEIT' && standing.noQuorum) || late;
      if (ended && standing.runId) {
        contradicted = standing.secondObjection ? standing.contradictedRunId : standing.runId;
        differs = (myRun) => myRun !== contradicted;
      }
    }
    if (!contradicted) {
      report.refused.push(`no valid objection has contradicted that entry's run (it is ${standing.state || 'without a result'}), so no AUDIT of it is contradicted`);
      return report;
    }
    let canonical;
    try { canonical = this.round.canonicalTranscript(roundIdBytes, entryIdBytes); }
    catch (e) { report.refused.push(e.message); return report; }
    const signerNodes = this.round.signerNodes(roundIdBytes);
    const mine = this.round.results(roundIdBytes, entryIdBytes).find((r) => hex(r.nodePubkey) === hex(this.round.pubkey));
    if (!mine) { report.refused.push('this node signed no result for that run, so it has no replay to accuse with'); return report; }
    const replayDiffers = differs(hex(runId(decodePlayerResult(splitSignedResult(mine.bytes).body))));
    // THE RUN THE HELD OBJECTION NAMES: off its bundle as it was checked at this door; a row from before the bundle was kept is
    // against the committee's run, which is the contradicted one
    let objectedRunId = null;
    const bundle = this.round.objectionBundle(roundIdBytes, entryIdBytes);
    if (bundle) { try { objectedRunId = decodeObjectionBundle(bundle).objection.signedResultId; } catch { objectedRunId = null; } }
    else if (this.round.objected(roundIdBytes, entryIdBytes)) objectedRunId = Buffer.from(contradicted, 'hex');
    // THE ROWS EVERY AUDIT OF THE ROUND WAS OVER: the agreed run of every entry but one void at the door, as the desk took it
    const entries = this.round.entriesOf(roundIdBytes).filter((e) => !this.round.entryVoid(e.entryId));
    const runs = agreedRunsOf({ contract, committee: signerNodes,
      entries: entries.map((e) => ({ entryId: e.entryId, results: this.round.results(roundIdBytes, e.entryId).map((r) => r.bytes) })) });
    if (!runs.ok) { report.refused.push(runs.why); return report; }
    const rows = runs.runs.map((r) => ({ entryId: new Uint8Array(r.entryId), runId: new Uint8Array(r.runId) }));
    const entry = (entries.find((e) => hex(e.entryId) === hex(entryIdBytes)) || {}).entry;
    if (!entry) { report.refused.push('this node holds no such entry of that round'); return report; }
    let adverts = null;
    try { adverts = this.advertsFor ? this.advertsFor(roundIdBytes) : null; } catch { adverts = null; }
    const filed = new Set(this.round.auditSlashProofs(roundIdBytes).map((p) => hex(p.nodePubkey)));
    const verify = (sig, m, k) => { try { return schnorr.verify(sig, m, k); } catch { return false; } };
    const closeMs = windowsOf(contract).closeMs;
    for (const held of audits) {
      let a;
      try { a = decodeAudit(held.bytes); } catch { continue; }
      const who = hex(a.nodePubkey);
      if (filed.has(who)) continue;
      const advert = adverts instanceof Map ? adverts.get(who) : null;
      const proof = {
        roundId: new Uint8Array(roundIdBytes), entryId: new Uint8Array(entryIdBytes), playerPubkey: entry.playerPubkey, nodePubkey: a.nodePubkey,
        auditId: auditId(a), contradictedRunId: Buffer.from(contradicted, 'hex'), transcriptHash: canonical.hash,
        bondTxid: advert ? advert.bondTxid : new Uint8Array(32), bondVout: advert ? advert.bondVout : 0,
      };
      const check = slashHoldsOnAudit({ proof, audit: held.bytes, signature: held.signature, rows, entry, advert, eligible, total, vrf, verify,
        windowCloseMs: closeMs, canonicalTranscriptHash: canonical.hash, objectedRunId, replayDiffers, protocolVersion: contract.protocolVersion });
      if (!check.slashed) { report.refused.push(`${who.slice(0, 16)}: ${check.why}`); continue; }
      const record = joinAuditSlashEvidence(encodeAuditSlashProof(proof), held.bytes, held.signature, rows);
      const { id, bytes: complete } = this.round.fraudProof(roundIdBytes, entryIdBytes, record);
      if (!this.round.putAuditSlashProof(roundIdBytes, entryIdBytes, a.nodePubkey, id, record)) continue;
      report.filed.push(who);
      for (const relay of contract.publicationRelays || []) {
        try {
          const put = await fetch(`${String(relay).replace(/(?<!\/)\/+$/, '')}/slash/${hex(id)}`, { method: 'PUT', body: complete });
          if (put.ok) report.published += 1;
          else report.refused.push(`${relay}: kept no proof (${put.status})`);
        } catch (e) { report.refused.push(`${relay}: ${e.message}`); }
      }
    }
    return report;
  }

  /** The body both first-result filings share: one proof per signer of `contradictedRunId`, on `differs(myRun)`. */
  async #fileFirstResultProofs(roundIdBytes, entryIdBytes, contradictedRunId, differs, { objectionReplay = false } = {}) {
    const row = this.round.get(roundIdBytes);
    if (!row) return { filed: [], refused: ['no such round'], published: 0 };
    const contract = decodeRoundContract(new Uint8Array(row.contract));
    const signerNodes = this.round.signerNodes(roundIdBytes);
    const report = { filed: [], refused: [], published: 0 };
    let canonical;
    try { canonical = this.round.canonicalTranscript(roundIdBytes, entryIdBytes); }
    catch (e) { report.refused.push(e.message); return report; }

    const held = this.round.results(roundIdBytes, entryIdBytes);
    const mine = held.find((r) => hex(r.nodePubkey) === hex(this.round.pubkey));
    if (!mine && !objectionReplay) { report.refused.push('this node signed no result for that run, so it has no replay to accuse with'); return report; }
    const myRun = mine ? hex(runId(decodePlayerResult(splitSignedResult(mine.bytes).body))) : null;
    const replayDiffers = objectionReplay || differs(myRun);

    let adverts = null;
    try { adverts = this.advertsFor ? this.advertsFor(roundIdBytes) : null; } catch { adverts = null; }
    const filed = new Set(this.round.slashProofs(roundIdBytes, entryIdBytes).map((p) => hex(p.nodePubkey)));
    for (const r of held) {
      let body;
      try { body = decodePlayerResult(splitSignedResult(r.bytes).body); } catch { continue; }
      if (hex(runId(body)) !== hex(contradictedRunId)) continue;
      const who = hex(body.nodePubkey);
      if (filed.has(who)) continue;
      if (!signerNodes.some((k) => hex(k) === who)) { report.refused.push(`${who.slice(0, 16)}: ${who} is not on this round's committee`); continue; }
      const advert = adverts instanceof Map ? adverts.get(who) : null;
      if (!advert) { report.refused.push(`${who.slice(0, 16)}: no advertisement names its bond`); continue; }
      const proof = {
        roundId: roundIdBytes, playerPubkey: body.playerPubkey, nodePubkey: body.nodePubkey,
        transcriptHash: canonical.hash, signedResultId: resultId(body),
        bondTxid: advert.bondTxid, bondVout: advert.bondVout,
      };
      const check = slashHolds({
        proof, signedResult: r.bytes, advert, committee: signerNodes,
        canonicalTranscriptHash: canonical.hash, replayDiffers,
      });
      if (!check.slashed) { report.refused.push(`${who.slice(0, 16)}: ${check.why}`); continue; }
      const record = joinSlashEvidence(encodeSlashProof(proof), r.bytes);
      const { id, bytes: complete } = this.round.fraudProof(roundIdBytes, entryIdBytes, record);
      this.round.putSlashProof(roundIdBytes, entryIdBytes, body.nodePubkey, id, record);
      report.filed.push(who);
      for (const relay of relayTargets(contract.publicationRelays, this.peersOf(roundIdBytes))) {
        try {
          const put = await fetch(`${String(relay).replace(/(?<!\/)\/+$/, '')}/slash/${hex(id)}`, { method: 'PUT', body: complete, signal: AbortSignal.timeout(RELAY_TIMEOUT_MS) });   // kanban #3001: a relay's answer has a deadline
          if (put.ok) report.published += 1;
          else report.refused.push(`${relay}: kept no proof (${put.status})`);
        } catch (e) { report.refused.push(`${relay}: ${e.message}`); }
      }
    }
    return report;
  }

  /**
   * SLASH PROOFS AGAINST THE AGREED RE-RUN'S SIGNERS (§13A, §5A.3B; RULED 2026-09-24, slice C2c). Only once a
   * second valid objection has made the entry VOID - "the signers of that result are slashed as well" - and never
   * before: a re-run still PROVISIONALLY_FINAL, FINAL or not yet agreed has contradicted nobody. One REPLAY_CONTRADICTS
   * proof per agreeing re-run signer, the accused's own signed re-run beside it, checked by `slashHoldsOnRerun` with
   * this node's own re-run as the replay; stored once per signer and published to the round's relays once. Anyone
   * else - this node itself, a stranger, a key whose re-run is another outcome, a signer with no advertisement - is
   * refused by name and nothing is stored. The first result's signers are not filed against here (the next cut).
   */
  async fileRerunSlashProofs(roundIdBytes, entryIdBytes) {
    const report = { filed: [], refused: [], published: 0 };
    const row = this.round.get(roundIdBytes);
    if (!row) { report.refused.push('no such round'); return report; }
    const contract = decodeRoundContract(new Uint8Array(row.contract));
    const standing = finalityOf(this.round, roundIdBytes, entryIdBytes);
    if (standing.state !== 'VOID' || !standing.secondObjection || !standing.runId) {
      report.refused.push(`no second objection has made that entry VOID (it is ${standing.state || 'without a result'}), so no re-run signer is contradicted`);
      return report;
    }
    const agreedRunId = Buffer.from(standing.runId, 'hex');
    let canonical;
    try { canonical = this.round.canonicalTranscript(roundIdBytes, entryIdBytes); }
    catch (e) { report.refused.push(e.message); return report; }
    const signerNodes = this.round.signerNodes(roundIdBytes);
    const records = this.round.reruns(roundIdBytes, entryIdBytes);
    const own = records.find((r) => hex(r.signerNodePubkey) === hex(this.round.pubkey));
    let ownRun = null;
    try { ownRun = own ? runOf(decodeRerunResult(splitSignedRerun(own.bytes).body).result) : null; } catch { ownRun = null; }
    const replayDiffers = ownRun !== null && hex(ownRun) !== hex(agreedRunId);

    let adverts = null;
    try { adverts = this.advertsFor ? this.advertsFor(roundIdBytes) : null; } catch { adverts = null; }
    const filed = new Set(this.round.rerunSlashProofs(roundIdBytes, entryIdBytes).map((p) => hex(p.nodePubkey)));
    for (const r of records) {
      let x;
      try { x = decodeRerunResult(splitSignedRerun(r.bytes).body); } catch { continue; }
      const who = hex(x.result.nodePubkey);
      if (who === hex(this.round.pubkey)) { report.refused.push(`${who.slice(0, 16)}: this node's own re-run, which dissented`); continue; }
      if (filed.has(who)) continue;
      const advert = adverts instanceof Map ? adverts.get(who) : null;
      const proof = {
        roundId: roundIdBytes, playerPubkey: x.result.playerPubkey, nodePubkey: x.result.nodePubkey,
        transcriptHash: canonical.hash, signedResultId: rerunResultId(x),
        bondTxid: advert ? advert.bondTxid : new Uint8Array(32), bondVout: advert ? advert.bondVout : 0,
      };
      const check = slashHoldsOnRerun({
        proof, signedRerun: r.bytes, advert, committee: signerNodes, canonicalTranscriptHash: canonical.hash,
        agreedRunId, replayDiffers, verify: (sig, m, k) => schnorr.verify(sig, m, k),
      });
      if (!check.slashed) { report.refused.push(`${who.slice(0, 16)}: ${check.why}`); continue; }
      const record = joinRerunSlashEvidence(encodeSlashProof(proof), r.bytes);
      const { id, bytes: complete } = this.round.fraudProof(roundIdBytes, entryIdBytes, record, this.round.rerunObjectionBundle(roundIdBytes, entryIdBytes));
      if (!this.round.putRerunSlashProof(roundIdBytes, entryIdBytes, x.result.nodePubkey, id, record)) continue;
      report.filed.push(who);
      for (const relay of relayTargets(contract.publicationRelays, this.peersOf(roundIdBytes))) {
        try {
          const put = await fetch(`${String(relay).replace(/(?<!\/)\/+$/, '')}/slash/${hex(id)}`, { method: 'PUT', body: complete, signal: AbortSignal.timeout(RELAY_TIMEOUT_MS) });   // kanban #3001: a relay's answer has a deadline
          if (put.ok) report.published += 1;
          else report.refused.push(`${relay}: kept no proof (${put.status})`);
        } catch (e) { report.refused.push(`${relay}: ${e.message}`); }
      }
    }
    return report;
  }

  /** One re-run from a peer: about this round and player, from a joined signer node, and signed by it. */
  #keepPeerRerun(roundIdBytes, record, playerPubkey, signerNodes, entryIdBytes, tried = null, contradictedRunId = null) {
    let x, signature;
    try {
      const split = splitSignedRerun(record);
      signature = split.signature;
      x = decodeRerunResult(split.body);
    } catch { return false; }
    if (hex(x.result.roundId) !== hex(roundIdBytes) || hex(x.result.playerPubkey) !== hex(playerPubkey)) return false;
    // ONLY A RE-RUN OF THE RUN THIS ENTRY'S OBJECTION CONTRADICTS (kanban #3362, audit gossip a6-2-2): a re-run names no entry, so one committee
    // seat answered GET /reruns for the player's entry E2 with the honest re-runs of the same player's E1 - kept first under E2, they held its
    // slots and the honest E2 re-runs were ignored: 0 of 5 counted, VOID instead of the re-run's outcome
    if (contradictedRunId && hex(x.contradictedRunId) !== hex(contradictedRunId)) return false;
    if (!signerNodes.some((s) => hex(s) === hex(x.result.nodePubkey))) return false;
    if (tried) { if (tried.has(hex(x.result.nodePubkey))) return false; tried.add(hex(x.result.nodePubkey)); }   // kanban #2729
    let ok = false;
    try { ok = schnorr.verify(signature, rerunResultId(x), x.result.nodePubkey); } catch { ok = false; }
    if (!ok) return false;
    return this.round.putRerun(roundIdBytes, entryIdBytes, x.result.nodePubkey, record) === 1;
  }

  #sessionKeyOf(entryIdBytes) { try { return decodeEntryContract(new Uint8Array(this.round.entry(entryIdBytes))).sessionPubkey; } catch { return null; } }
  #versionOf(roundIdBytes) { try { return decodeRoundContract(new Uint8Array(this.round.get(roundIdBytes).contract)).protocolVersion; } catch { return null; } }

  /** The transcript a hash names: this node's canonical one, else a peer's - only bytes with that hash. */
  async #transcriptNamed(roundIdBytes, entryIdBytes, transcriptHash, report) {
    try {
      const own = this.round.canonicalTranscript(roundIdBytes, entryIdBytes);
      if (hex(own.hash) === hex(transcriptHash)) return own.bytes;
    } catch { /* not held here; a peer may */ }
    // A HEAD-TO-HEAD ENTRY: its result names its reveal record, built here from the reveals this seat holds
    {
      const row = this.round.get(roundIdBytes);
      if (row && this.#headToHead(decodeRoundContract(new Uint8Array(row.contract)))) {
        const rv = this.round.revealsOf(roundIdBytes).find((r) => hex(r.entryId) === hex(entryIdBytes));
        const rec = this.#revealRecord(entryIdBytes, rv);
        if (hex(transcriptBytesHash(rec)) === hex(transcriptHash)) return rec;
      }
    }
    // AN ENTRY THAT NEVER STARTED (§15 at the close): its FORFEIT names the empty
    // receipted transcript, which every signer node builds alike and none holds as marks.
    const empty = this.#unstarted(roundIdBytes, entryIdBytes);
    if (hex(hashOfTranscript(empty)) === hex(transcriptHash)) return encodeTranscript(empty);
    for (const peer of this.peersOf(roundIdBytes)) {
      try {
        const answer = await peerFetch(`${peer}/canonical?round=${hex(roundIdBytes)}&entry=${hex(entryIdBytes)}`, PEER_DATA_WAIT_MS, seatReadHeaders(this.round, roundIdBytes, entryIdBytes));
        if (!answer.ok) continue;
        const bytes = await peerBody(answer);
        if (carriesName(bytes, hex(transcriptHash), { protocolVersion: this.#versionOf(roundIdBytes), sessionPubkey: this.#sessionKeyOf(entryIdBytes) })) return bytes;
        report.refused.push(`${peer}: served a transcript that is not the one the agreed result names`);
      } catch { /* the next peer may have it */ }
    }
    report.refused.push('no signer node served the transcript the agreed result names');
    return null;
  }

  /**
   * THE TRANSCRIPT HASHES THIS NODE ITSELF TIES TO AN ENTRY (kanban #1802): its own result's, its canonical transcript's,
   * the empty transcript of an entry that never started, and a head-to-head entry's reveal record - each names the
   * entry inside its bytes, so none of them is another entry's.
   */
  #transcriptsOfEntry(roundIdBytes, entryIdBytes, contract) {
    const out = new Set();
    for (const r of this.round.results(roundIdBytes, entryIdBytes)) {
      if (hex(r.nodePubkey) !== hex(this.round.pubkey)) continue;
      const named = namedTranscript(r.bytes);
      if (named) out.add(named);
    }
    try { out.add(hex(this.round.canonicalTranscript(roundIdBytes, entryIdBytes).hash)); } catch { /* none held */ }
    out.add(hex(hashOfTranscript(this.#unstarted(roundIdBytes, entryIdBytes))));
    if (this.#headToHead(contract)) {
      const rv = this.round.revealsOf(roundIdBytes).find((r) => hex(r.entryId) === hex(entryIdBytes));
      out.add(hex(transcriptBytesHash(this.#revealRecord(entryIdBytes, rv))));
      // THE NO-REVEAL RECORD (entry id || 0xff) is this entry's whatever this node holds (kanban #2072): an honest dissent
      // that saw no reveal is tied here, with no peer ask.
      out.add(hex(transcriptBytesHash(this.#revealRecord(entryIdBytes, null))));
    }
    return out;
  }

  /**
   * ONE TIE OF PEER RESULTS TO AN ENTRY, shared by #gather and signersNaming (kanban #1802, #1918, #1961): `known` the hashes this
   * node itself ties to it (#transcriptsOfEntry), `ties(named)` true for one of them or when a peer serves bytes for the entry
   * that hash to `named` and name the entry inside them. THE PEERS ARE READ ONCE PER TIE (kanban #2072, #1489 v1-refute-32-s4), all
   * at once and only when a hash is not known here: every hash is compared against that one read, so the number of distinct
   * hashes a peer names costs no further ask (before, each one was a sequential /canonical round of every peer, PEER_WAIT_MS each).
   */
  #entryTie(roundIdBytes, entryIdBytes, contract) {
    const known = this.#transcriptsOfEntry(roundIdBytes, entryIdBytes, contract);
    let proven = null;
    const ties = (named) => {
      if (!named) return Promise.resolve(false);
      if (known.has(named)) return Promise.resolve(true);
      if (!proven) proven = this.#transcriptsPeersTie(roundIdBytes, entryIdBytes, contract).catch(() => new Set());
      return proven.then((set) => set.has(named));
    };
    return { known, ties };
  }

  /**
   * THE TRANSCRIPT HASHES THE PEERS PROVE ARE THIS ENTRY'S (kanban #1802, #2072): each peer's /canonical bytes for it that name the
   * entry inside them, and for head-to-head each reveal record built from a peer's GET /reveals for it. Every peer asked once, in parallel.
   */
  async #transcriptsPeersTie(roundIdBytes, entryIdBytes, contract) {
    const h2h = !!this.#headToHead(contract), out = new Set(), peers = this.peersOf(roundIdBytes);
    await Promise.all(peers.map(async (peer) => {
      try {
        const answer = await peerFetch(`${peer}/canonical?round=${hex(roundIdBytes)}&entry=${hex(entryIdBytes)}`, PEER_WAIT_MS, seatReadHeaders(this.round, roundIdBytes, entryIdBytes));
        if (!answer.ok) { try { await answer.body?.cancel(); } catch { /* gone */ } return; }
        const bytes = await peerBody(answer);
        if (h2h) { if (bytes.length >= 33 && hex(bytes.slice(0, 32)) === hex(entryIdBytes)) out.add(hex(transcriptBytesHash(bytes))); return; }
        const t = decodeTranscript(bytes);
        if (hex(t.roundId) === hex(roundIdBytes) && hex(t.entryId) === hex(entryIdBytes)) out.add(publishedNameOf(bytes, contract.protocolVersion));
      } catch { /* the next peer may have it */ }
    }));
    // A HEAD-TO-HEAD ENTRY'S REVEAL RECORD (kanban #1918, #1961): /canonical serves no reveal record, and a seat short of the entry (its door
    // refused it, entry-relay.js) holds no reveal for it, so the committee's results for it named a record nothing above could tie. A peer's
    // GET /reveals carries its move and salt: the record built from them starts with this entry's id, so one that hashes to `named` is this
    // entry's. No commitment is needed for that - bytes prefixed with this id cannot hash to another entry's record.
    if (h2h) {
      await Promise.all(peers.map(async (peer) => {
        try {
          const answer = await peerFetch(`${peer}/reveals?round=${hex(roundIdBytes)}`);
          if (!answer.ok) { try { await answer.body?.cancel(); } catch { /* gone */ } return; }
          const body = JSON.parse((await capped(answer, 65536 + (this.round.entriesOf(roundIdBytes).length + 64) * 1024)).toString('utf8'));
          for (const r of (body && Array.isArray(body.reveals) ? body.reveals : [])) {
            if (!r || typeof r !== 'object' || typeof r.entry !== 'string' || (r.salt !== undefined && typeof r.salt !== 'string')) continue;   // kanban #4327: a row that is no object is no reveal - never a throw out of the pull
            if (String(r.entry).toLowerCase() !== hex(entryIdBytes) || !Number.isInteger(r.move) || r.move < 0 || r.move > 254) continue;
            if (!/^[0-9a-f]{64}$/i.test(String(r.salt))) continue;
            const rv = { move: r.move, salt: new Uint8Array(Buffer.from(r.salt, 'hex')) };
            out.add(hex(transcriptBytesHash(this.#revealRecord(entryIdBytes, rv))));
          }
        } catch { /* the next peer may have it */ }
      }));
    }
    return out;
  }

  /** One posting from a peer: about this round and player, from a joined signer node, and signed by it. */
  #keepPeerPosting(roundIdBytes, entryIdBytes, record, playerPubkey, signerNodes, tried = null, transcriptHash = null) {
    let p, signature;
    try {
      const split = splitSignedPosting(record);
      signature = split.signature;
      p = decodeTranscriptPosting(split.body);
    } catch { return false; }
    if (hex(p.roundId) !== hex(roundIdBytes) || hex(p.playerPubkey) !== hex(playerPubkey)) return false;
    // AND IT POSTS THIS ENTRY'S AGREED TRANSCRIPT (kanban #3361, audit gossip-a6-2-1, high): a posting names no entry, so one seat answered
    // GET /postings for E2 with the honest postings of the same player's E1 - they filled E2's slots for good (INSERT OR IGNORE) and the
    // agreed run read 'not published', VOID. A posting of another transcript is not kept under this entry.
    if (transcriptHash && hex(p.transcriptHash) !== hex(transcriptHash)) return false;
    if (!signerNodes.some((s) => hex(s) === hex(p.signerNodePubkey))) return false;
    // kanban #2729: one signature check per signer key and answer, none for a key held already
    if (tried) { if (tried.has(hex(p.signerNodePubkey))) return false; tried.add(hex(p.signerNodePubkey)); }
    let ok = false;
    try { ok = schnorr.verify(signature, transcriptPostingId(p), p.signerNodePubkey); } catch { ok = false; }
    if (!ok) return false;
    return this.round.putPosting(roundIdBytes, entryIdBytes, p.signerNodePubkey, record) === 1;
  }

  /** A checked peer result stored under this entry (#gather stores it only once it is tied to the entry, kanban #1802, #2072). */
  /** Whether a peer's record `r` (decoded) may be a signer's second result beside the one held, `had`: another id, the same transcript. */
  #mayBeSecond(had, r) {
    if (hex(had.resultId) === hex(resultId(r))) return false;
    try { return hex(decodePlayerResult(splitSignedResult(had.bytes).body).transcriptHash) === hex(r.transcriptHash); } catch { return false; }
  }

  #storePeerResult(roundIdBytes, entryIdBytes, { result, id, record }) {
    const kept = this.round.putResult(roundIdBytes, entryIdBytes, result.nodePubkey, id, record) === 1;
    if (!kept) this.#noteSecondResult(roundIdBytes, entryIdBytes, result, id, record);   // 5A.3 row 1, kanban #986
    return kept;
  }

  /**
   * ONE RECORD FROM A PEER, BELIEVED ONLY AS FAR AS IT CAN BE CHECKED - the checks that cost no peer ask (kanban #1489, #2072): it decodes, is about this round and player, and is
   * signed by one of the round's signer nodes. { result, id, record } when it passes, else null.
   */
  #checkPeerResult(roundIdBytes, record, playerPubkey, signerNodes) {
    let result, signature;
    try {
      const split = splitSignedResult(record);
      signature = split.signature;
      result = decodePlayerResult(split.body);
    } catch { return null; }

    // IT MUST BE ABOUT THIS RUN, and a PlayerResult names its round and its
    // PLAYER - never an entry - so both are checked and the entry is what the
    // player is looked up from.
    //
    // The player half is not tidiness. The store keys a result by (round,
    // entry, signer), so a record about another player filed under this entry
    // would take that signer node's row - and the signer node's true record, arriving later,
    // would be ignored as a duplicate. One peer could then stop any signer node's
    // real answer from ever being stored, without forging a signature.
    if (hex(result.roundId) !== hex(roundIdBytes)) return null;
    if (!(playerPubkey instanceof Uint8Array)
      || hex(result.playerPubkey) !== hex(playerPubkey)) return null;

    // AND IT MUST BE SIGNED BY ONE OF THE ROUND'S SIGNER NODES, as #keepPeerPosting asks (kanban #1489). A signature
    // that verifies under a key the record itself names proves nothing: one peer could mint throwaway keys, have every
    // forged result stored (one row per key) and outvote the committee in every plurality read off the store -
    // /api/round-result, the Nostr result, the head-to-head score.
    if (!Array.isArray(signerNodes) || !signerNodes.some((s) => hex(s) === hex(result.nodePubkey))) return null;

    const id = resultId(result);
    let ok = false;
    try { ok = schnorr.verify(signature, id, result.nodePubkey); } catch { ok = false; }
    if (!ok) return null;
    return { result, id, record };
  }

  /**
   * THE STORE KEEPS ONE RESULT PER SIGNER, AND A SIGNER'S SECOND ONE USED TO STOP THERE (5A.3 row 1, kanban #986). `record` was just
   * checked: this run's round and player, signed by the key it names. A repeat of what is held says nothing. A different result about
   * ANOTHER transcript says nothing either: one player key holds several entries, and a peer can hand one entry's result under another.
   * About the SAME transcript, by a signer of this round, it is the offence, and it is kept before anything else can lose it.
   */
  #noteSecondResult(roundIdBytes, entryIdBytes, result, id, record) {
    const first = this.round.heldResult(roundIdBytes, entryIdBytes, result.nodePubkey);
    if (!first || hex(first.resultId) === hex(id)) return;
    let held;
    try { held = decodePlayerResult(splitSignedResult(first.bytes).body); } catch { return; }
    if (hex(held.transcriptHash) !== hex(result.transcriptHash)) return;
    if (!this.round.signerNodes(roundIdBytes).some((k) => hex(k) === hex(result.nodePubkey))) return;
    if (!this.round.putDoubleResult(roundIdBytes, entryIdBytes, result.nodePubkey, first.bytes, record)) return;
    console.log(`[slash] ${hex(entryIdBytes).slice(0, 16)}: ${hex(result.nodePubkey).slice(0, 16)} signed two results about one run`);
    this.fileDoubleSignProofs(roundIdBytes, entryIdBytes).catch((e) => console.log(`[slash] ${hex(entryIdBytes).slice(0, 16)}: ${e.message}`));
  }

  /**
   * FILE A SLASH PROOF FROM EACH PAIR THIS NODE KEPT (5A.3 row 1, kanban #986): TWO_RESULTS, filed only if `slashHoldsOnDoubleSign` says it
   * slashes, stored once per (round, entry, node), listed at GET /slashes `doubleSlashes`, served at GET /double-slash-proofs and posted to
   * the round's relays. Nothing is replayed and nothing is this node's word: the two signatures are the proof. A signer whose advertisement
   * this node does not hold yet is refused by name and tried again by the seat's pass. Money is not touched.
   */
  async fileDoubleSignProofs(roundIdBytes, entryIdBytes) {
    const report = { filed: [], refused: [], published: 0 };
    const row = this.round.get(roundIdBytes);
    if (!row) { report.refused.push('no such round'); return report; }
    const contract = decodeRoundContract(new Uint8Array(row.contract));
    const committee = this.round.signerNodes(roundIdBytes);
    let adverts = null;
    try { adverts = this.advertsFor ? this.advertsFor(roundIdBytes) : null; } catch { adverts = null; }
    const verify = (sig, m, k) => { try { return schnorr.verify(sig, m, k); } catch { return false; } };
    for (const held of this.round.doubleResults(roundIdBytes, entryIdBytes)) {
      if (held.proofId) continue;
      const who = hex(held.nodePubkey);
      const advert = adverts instanceof Map ? adverts.get(who) : null;
      if (!advert) { report.refused.push(`${who.slice(0, 16)}: no advertisement names its bond`); continue; }
      let a, b;
      try {
        a = decodePlayerResult(splitSignedResult(held.first).body);
        b = decodePlayerResult(splitSignedResult(held.second).body);
      } catch (e) { report.refused.push(`${who.slice(0, 16)}: ${e.message}`); continue; }
      const { named, other } = orderedResultIds(resultId(a), resultId(b));
      const proof = { roundId: roundIdBytes, playerPubkey: a.playerPubkey, nodePubkey: a.nodePubkey, transcriptHash: other, signedResultId: named,
        bondTxid: advert.bondTxid, bondVout: advert.bondVout };
      const check = slashHoldsOnDoubleSign({ proof, signedResults: [held.first, held.second], advert, committee, verify });
      if (!check.slashed) { report.refused.push(`${who.slice(0, 16)}: ${check.why}`); continue; }
      const pair = hex(resultId(a)) === hex(named) ? [held.first, held.second] : [held.second, held.first];
      const record = joinDoubleSlashEvidence(encodeSlashProof(proof), ...pair);
      const { id, bytes: complete } = this.round.fraudProof(roundIdBytes, null, record);
      if (!this.round.fileDoubleResult(roundIdBytes, entryIdBytes, held.nodePubkey, id, record)) continue;
      report.filed.push(who);
      console.log(`[slash] ${hex(entryIdBytes).slice(0, 16)} filed TWO_RESULTS against ${who.slice(0, 16)}`);
      for (const relay of relayTargets(contract.publicationRelays, this.peersOf(roundIdBytes))) {
        try {
          const put = await fetch(`${String(relay).replace(/(?<!\/)\/+$/, '')}/slash/${hex(id)}`, { method: 'PUT', body: complete, signal: AbortSignal.timeout(PEER_WAIT_MS) });
          if (put.ok) report.published += 1;
          else report.refused.push(`${relay}: kept no proof (${put.status})`);
        } catch (e) { report.refused.push(`${relay}: ${e.message}`); }
      }
    }
    return report;
  }

  /**
   * A RUN THAT COULD NOT BE SIGNED YET, TRIED AGAIN.
   *
   * A replay finished before the committee had carried the transcript is not a
   * failure, it is an EARLY one: 13C's prefix grows as receipts arrive, so the
   * same run signs later without anything else changing. Without this a late
   * receipt would leave the run permanently unsigned - the node would have
   * replayed it, found the answer, and thrown the answer away.
   *
   * A run this node has already signed is not replayed again: one signer node, one
   * result, and re-signing is what the store refuses anyway.
   */
  retry(roundIdBytes, entryIdBytes) {
    if (this.round.hasResult(roundIdBytes, entryIdBytes, this.round.pubkey)) return null;
    // NOT A SECOND REPLAY OF THE SAME RUN WHILE ONE IS QUEUED OR RUNNING (kanban #1569): each /play receipt used to queue
    // its own whole-run replay, unbounded. Asked again while one is in flight, ONE more follows it (a receipt that came
    // during the replay may be what completes the run) and every further ask shares that one - at most two per run.
    const runKey = `${hex(roundIdBytes)}:${hex(entryIdBytes)}`;
    const flying = this.retrying.get(runKey);
    if (flying) {
      if (!flying.next) flying.next = flying.work.catch(() => null).then(() => this.retry(roundIdBytes, entryIdBytes));
      return flying.next;
    }
    const row = this.round.get(roundIdBytes);
    if (!row) return null;
    const contract = decodeRoundContract(new Uint8Array(row.contract));
    // A HEAD-TO-HEAD ENTRY IS RETRIED AS ITS CLOSE, never replayed as a run (kanban #1586; as #retryClose)
    { const h2h = this.#headToHead(contract);
      if (h2h) {
        // kanban #2295: not before this seat knows who is in the round - its close decides it then
        if (!this.#membersSettled(roundIdBytes)) return null;
        const [work] = this.#headToHeadClose(roundIdBytes, contract, h2h, entryIdBytes);
        if (!work) return null;
        this.done = [...this.done, work];
        return work;
      } }
    const found = this.round.entriesOf(roundIdBytes)
      .find((e) => hex(e.entryId) === hex(entryIdBytes));
    if (!found) return null;

    const beacon = beaconFor(this.randomnessFor, contract, roundIdBytes, found.entry,
      entryIdBytes, this.chainFor);
    if (!beacon.ok) return null;
    this.seeds.set(hex(roundIdBytes), beacon.committeeSeed);

    // THE PEERS' RECEIPTS FIRST, AS EVERY OTHER CLOSE (kanban #6677): this is set off by one receipt, from anybody, and may run while the round's own
    // close still pulls. Signed before that pull, the canonical transcript is only as long as the receipts held here so far - an honest DELIVERED run
    // was signed FORFEIT 0 at its first mark, for good. A peer that does not answer is now seen by #kept, which waits for it (#unreached).
    const options = { roundRandomness: beacon.hash };
    let inputs = null;
    const work = this.carryReceipts(roundIdBytes, entryIdBytes).then(() => {
      inputs = this.#inputsNow(roundIdBytes, entryIdBytes);
      return this.pool.submit({ core: this.#coreOf(roundIdBytes),
        key: `${hex(roundIdBytes)}:${hex(entryIdBytes)}:retry`,
        objected: this.round.objected(roundIdBytes, entryIdBytes),
        ...this.#runFor(roundIdBytes, entryIdBytes),
        entry: found.entry,
        options,
      });
    }).then((answer) => this.#keep({
      roundIdBytes, entryId: entryIdBytes, entry: found.entry, contract, answer, inputs, options,
    })).finally(() => { this.retrying.delete(runKey); });
    this.retrying.set(runKey, { work, next: null });
    this.done = [...this.done, work];
    return work;
  }
}

const hex = (b) => [...b].map((v) => v.toString(16).padStart(2, '0')).join('');
// kanban #4662: is `a`'s 64-byte signature (the record's tail) bytewise lower than `b`'s - the order round.lowerMarkSignature keeps
function signatureLower(a, b) {
  if (a.length !== b.length) return false;
  const n = a.length;
  for (let i = n - 64; i < n; i++) if (a[i] !== b[i]) return a[i] < b[i];
  return false;
}
