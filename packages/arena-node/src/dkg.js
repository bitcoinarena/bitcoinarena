// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THIS NODE'S HALF OF MAKING THE COMMITTEE'S KEY, AND IT KEEPS ONE SHARE.
//
// M3.3 item 14. Measured before any of it (`dkg-dealer.test.js`): the dealing
// process held 7 of 7 shares, five of them interpolate to the group secret,
// and `trustedDealerSplit` had zero callers under any `src/` - so the dealer
// was whatever process started the seven daemons, and "no one of them can
// steal" held among the signers and not against that process.
//
// `arena-protocol/src/dkg.js` is the round: what a contribution is, what an epoch
// is, and the arithmetic of combining. THIS is the signer node - what it deals, what
// it accepts, what it writes down, and what it refuses. The split is the one
// `pool-signing.js` and `frost-bip340.js` already keep: the maths has no
// business knowing a database and the signer node has no business knowing a field.
//
// EVERY SECRET DIES WHERE IT IS MADE. The contribution's own secret is chosen,
// split, sealed and forgotten inside one function - it is never stored and
// never sent. What survives is one share per signer node, and this node keeps exactly
// the one addressed to it.
import {
  epochId, dealContribution, acceptContribution, openMyContribution,
  groupKeyOf, combineShares, encodeContribution, decodeContribution,
  dealerIsProven, proveDealer, contributionSetOf, encodeAgreement, agreementId, splitSignedAgreement, agreementHolds, confirmationId, contributionId,
} from '../../arena-protocol/src/dkg.js';
import {
  dealCensusKey, acceptCensusDeal, openCensusDeal, checkDealsBatched, makeCensusComplaint, censusComplaintHolds, encodeCensusComplaint, decodeCensusComplaint, censusSetId, censusRecordOf,
  censusRecordAgreed, combineCensusKey, censusPointsHold, censusShareHolds, encodeCensusDeal, decodeCensusDeal, checkReshareDeals, censusDealId } from '../../arena-protocol/src/census-dkg.js';
import { censusKeyRecordId } from '../../arena-protocol/src/census-key.js';
import { schnorr } from './schnorr.js';
import { signOnce } from './sign-memo.js';
import { createHash } from 'node:crypto';
import { scalarFrom32, scalarTo32, FIELD } from '../../arena-protocol/src/shares.js';
import { isZeroPoint } from '../../arena-protocol/src/frost.js';
import { receiptsNeeded } from '../../arena-protocol/src/threshold.js';
import { toHex, fromHex, taggedHash } from '../../arena-protocol/src/hash.js';
import {
  DKG_ATTEMPT_WINDOW_MS, DKG_DEADLINE_AFTER_SEATING_MS, abandonsNeeded, proposerOf, makeAbandon, makeSign, makeProposal,
  encodeAttemptMessage, decodeAttemptMessage, encodeBundle, decodeBundle, proposalValid, messageVerifies, abandonDigest, abandonedBy,
  ATTEMPTS_KEPT_BACK, attemptAt, attemptStartMs, attemptAllowed,
} from './dkg-attempts.js';
import { KEY_EPOCH_FIRST, KEY_EPOCH_SHORT_MS, keyEpochSlotAt } from './key-epochs.js';

/**
 * EACH ATTEMPT MESSAGE CHECKED ONCE PER EPOCH, AND NO RUN HOLDS THE LOOP (kanban #4067, profiled live 2026-12-02 20:0xZ after the acd63cc74
 * roll: b1/b3 at ~95 % CPU, event-loop holds of 13 s, m2/m7 up to 6.6 s, 8,394 of 11,114 busy samples in verifyKept). A committee whose key
 * does not form goes on by attempts, one every 20 s, and each seat signs ABANDON of each: the live seats held up to 2,604 of them for one
 * epoch (b3), 48,055 over 126 such epochs. Every run read each peer's whole bundle and checked every signature in it again through ONE cache
 * of 4,096 entries, oldest dropped first - more distinct signatures than that in the stuck epochs alive together, so every entry was gone
 * before it was asked again and each run re-checked all of them on the loop, in one stretch. Now: a check is kept per epoch (its own
 * signatures, its peers', the ABANDONs a proposal carries), a whole epoch is dropped when its key forms, when it was not run for
 * ATTEMPT_CHECKS_IDLE_MS, or - least recently run first - when more than ATTEMPT_CHECK_EPOCHS epochs or ATTEMPT_CHECKS_MOST checks are kept;
 * an epoch past ATTEMPT_CHECKS_PER_EPOCH checks keeps what it has and checks the rest each time (nothing churns). And a run hands the loop
 * back every ATTEMPT_SLICE_MS while it reads messages or writes its ABANDONs. What is signed or accepted is unchanged: a kept answer is
 * schnorr.verify's own for those exact bytes.
 */
export const ATTEMPT_SLICE_MS = 8;
export const ATTEMPT_CHECKS_PER_EPOCH = 65536;
export const ATTEMPT_CHECK_EPOCHS = 512;
export const ATTEMPT_CHECKS_MOST = 262144;
export const ATTEMPT_CHECKS_IDLE_MS = 15 * 60 * 1000;
const yieldLoop = () => new Promise((resolve) => setImmediate(resolve));
/** A run's slicer: `await slice()` hands the loop back once ATTEMPT_SLICE_MS of work went by since the last time. */
export const slicer = () => {
  let since = performance.now();
  return async () => { if (performance.now() - since < ATTEMPT_SLICE_MS) return; await yieldLoop(); since = performance.now(); };
};

const same = (a, b) => a instanceof Uint8Array && b instanceof Uint8Array
  && a.length === b.length && a.every((v, i) => v === b[i]);

/**
 * WHEN A CLAIM KEY'S RUN GOES AGAIN (kanban #791, measured 2026-10-30 01:3xZ on second-host seat 3: 232 keys ended "no key after" 30 to 5,878
 * runs, one a second, waiting for a committee member that never dealt). `said` is run()'s answer; `waitMs` the last wait, `had` the
 * contributions held at the last run short of some. With every contribution in (or no count at all) the next run is in `everyMs`; short
 * of one, a run that added a peer or a contribution goes back to `everyMs`, one that added nothing doubles the wait, up to `maxMs`.
 *
 * STUCK PAST THE COUNT BACKS OFF TOO (kanban #4054, measured 2026-12-01 on the seat host's seats: 1,350-4,200 GET /dkg-agreement a minute per seat,
 * 47-57 % CPU; the seat logs: "no key after 3944 runs - 4 of the 5 members of the qualified set have signed it", "no key after 1428 runs - 7 of
 * the committee's 7 signer nodes have contributed and no qualified set this node can sign was proposed yet"). Every contribution held but no
 * share was "no count" and ran every second until the entry closed, each run asking every peer. Now any run that kept no share is progress
 * only if it held more contributions or more signatures of its set (`agreeing`), or reached a peer; otherwise the wait doubles the same way.
 */
export function runAgainIn(said, { waitMs, had = -1, everyMs = 1000, maxMs = 30000 }) {
  if (!said || said.ok) return { waitMs: everyMs, had };
  const count = (typeof said.have === 'number' ? said.have : 0) + (typeof said.agreeing === 'number' ? said.agreeing : 0);
  const moved = (said.moved || 0) > 0 || count > had;
  const next = moved ? everyMs : Math.min(Math.max(waitMs, everyMs) * 2, maxMs);
  // A DEADLINE OR A PROPOSER'S TURN COMING (kanban #4051): the run is not later than it, however long nothing arrived
  if (Number.isFinite(said.nextInMs)) return { waitMs: Math.min(next, Math.max(everyMs, Math.ceil(said.nextInMs))), had: count };
  return { waitMs: next, had: count };
}

/**
 * THE CLAIM KEY FORMS AMONG THOSE WHO DID THEIR PART (kanban #4051, ruling #4050 comment 12366; measured by the #4044 paid RPS v15 canary:
 * 4 of 7 held the key - two outside members flapping or with a dead tunnel, one warming up - and the key needs every seated member).
 * The DKG starts among the seated set S. A member whose dealing or whose share confirmation is not held by the DKG deadline is left out;
 * the others finish among the qualified set Q if it has at least the threshold t (5) - a t-of-|Q| key, the threshold never lower. Q is
 * agreed the way a lock set is: the lowest-ranked member proposes Q, a seat countersigns only if it holds and verified every dealing of Q
 * and its own share, and it signs one set per epoch (kept on disk). The attestation of (round_id, claim_pk) is unchanged.
 * DKG_DEADLINE_MS from this node's first run of an epoch; each proposer after the first gets its turn DKG_PROPOSER_STEP_MS later.
 */
// kanban #4056: a seat's run names the round's seating close (D = it + 30 s, makeClaimKey); a caller that names none (a test driving Dkg
// directly) gets D at its first run - as a key started late - unless it sets this
export const DKG_DEADLINE_MS = Number(process.env.ARENA_DKG_DEADLINE_MS || 0);
// #6273: a proven complaint is told again to a peer that does not show it, and the bundles of an epoch that is over are read again, at most this often
const PASS_ON_EVERY_MS = 60_000, LATE_READ_EVERY_MS = 5 * 60_000;
export const DKG_PROPOSER_STEP_MS = Number(process.env.ARENA_DKG_PROPOSER_STEP_MS || 10000);
// kanban #4056: a key whose run began after its deadline (a table's, made when a player first asks) - attempt 0's proposer waits this long
// for every dealing before it proposes with fewer
export const DKG_LATE_DEAL_MS = Number(process.env.ARENA_DKG_LATE_DEAL_MS || 10000);

/**
 * EVERY ASK OF A PEER IS BOUNDED, IN TIME AND IN BYTES (kanban #2541, wf1489 r13 gossip-1): run() asked each peer of both committees
 * one after the other, POST /dkg, GET /dkg and GET /dkg-agreement, with no timeout - one seat that took the connection and never
 * finished its answer (or trickled it) held the run forever, the peers after it were never told or asked, no share was stored, and
 * makeClaimKey's attempt never scheduled another run. Now the peers are asked side by side, each ask is aborted after
 * DKG_ASK_MS, and an answer longer than DKG_ANSWER_MAX bytes is refused: a hung peer is passed by like a refusing one and asked
 * again on the next run.
 */
export const DKG_ASK_MS = 10000;
export const DKG_ANSWER_MAX = 1 << 20;

/** One fetch of one peer, aborted after `ms`; its body read in the same time and at most `max` bytes. */
export async function askPeer(fetcher, url, opts = {}, { ms = DKG_ASK_MS, max = DKG_ANSWER_MAX } = {}) {
  const ctl = new AbortController();
  let timer;
  const expired = new Promise((_, rej) => { timer = setTimeout(() => { ctl.abort(); rej(new Error(`no answer in ${ms} ms`)); }, ms); });
  if (timer.unref) timer.unref();
  const read = (async () => {
    const r = await (fetcher || fetch)(url, { ...opts, signal: ctl.signal });
    const chunks = []; let size = 0;
    if (r.body) {
      for await (const c of r.body) {
        size += c.length;
        if (size > max) { ctl.abort(); throw new Error(`an answer over ${max} bytes`); }
        chunks.push(c);
      }
    }
    const bytes = new Uint8Array(size); let at = 0;
    for (const c of chunks) { bytes.set(c, at); at += c.length; }
    return { ok: r.ok, status: r.status, bytes, text: () => Buffer.from(bytes).toString('utf8'),
      header: (n) => { try { return r.headers && typeof r.headers.get === 'function' ? r.headers.get(n) : null; } catch { return null; } } };
  })();
  try { return await Promise.race([read, expired]); }
  finally { clearTimeout(timer); read.catch(() => {}); }
}

/**
 * A PEER THAT TAKES THE CONNECTION AND NEVER ANSWERS HOLDS NOBODY UP (kanban #7820). A run waited for every peer in four steps, each up to
 * DKG_ASK_MS: about 41 s with two such peers, against a window of 20 s, and the proposer of the attempt that ran came too late each time.
 * A step now goes on when every ask is settled, when `enough()`, or when nothing arrived for `quietMs()` - and not before `holdMs()` is
 * over, for a caller that still needs an answer on its way. The asks go on to their own limit: what arrives later is given to `late`.
 * `asks`: [{ peer, ask: Promise }]; `take(value, peer)` in turn, as they arrive; a failed ask is given to `failed`.
 */
export const DKG_GO_ON_MS = 1000;
/** kanban #7820: a proposer that cannot propose yet (short of ABANDONs, of dealings) looks again after this long, up to its last moment. */
const PROPOSER_AGAIN_MS = 2000;
/** The same, when only peers are open whose last ask found no answer in DKG_ASK_MS. */
const DKG_SILENT_GO_ON_MS = 250;
export async function takeAnswers(asks, { take, late = () => {}, failed = () => {}, enough = () => false, quietMs = null, silent = () => false, holdMs = () => 0 }) {
  const came = []; const open = new Set(asks);
  const quiet = quietMs || (() => ([...open].every((a) => silent(a.peer)) ? DKG_SILENT_GO_ON_MS : DKG_GO_ON_MS));
  let wentOn = false; let wake = () => {};
  for (const a of asks) {
    const said = (x) => { if (!wentOn) { came.push(x); wake(); } else if (!x.error) { try { Promise.resolve(late(x.value, a.peer)).catch(() => {}); } catch { /* asked again next run */ } } };
    a.ask.then((value) => said({ a, value }), (error) => said({ a, error }));
  }
  for (;;) {
    while (came.length) {
      const x = came.shift(); open.delete(x.a);
      if (x.error) failed(x.error, x.a.peer); else await take(x.value, x.a.peer);
    }
    if (!open.size || enough()) break;
    const more = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), Math.max(quiet(), holdMs([...open].map((a) => a.peer))));
      wake = () => { clearTimeout(timer); resolve(true); };
    });
    if (!more && !came.length) break;
  }
  wentOn = true;
  return [...open].map((a) => a.peer);
}

/**
 * A DEAL IS SIGNED BY ITS DEALER (kanban #4090, spec ruling #4353 comment 12619): BIP-340 under the dealer's node identity key over
 * tagged_hash("ARENA/v1/DkgDeal", scope id || the contribution's bytes). The signature travels beside the contribution - the
 * DEAL_SIG_HEADER on POST and GET /dkg, `dealSigs` in an attempts bundle - so a seat on older code reads the same bytes as before
 * (transition, ruling 2). A signed deal is kept from anywhere and relayed to anyone; an unsigned one only from its dealer's own endpoint
 * (#4088) and never relayed.
 */
export const DEAL_SIG_HEADER = 'x-arena-deal-sig';
/** Beside it, the dealer's proof that it knows the deal's ephemeral secret (#6273, ruling 22072): 128 hex characters, `dealProofs` in a bundle. */
export const DEAL_PROOF_HEADER = 'x-arena-deal-proof';

/**
 * A COMMITTEE'S CLAIM-KEY EPOCHS (kanban #4450, spec ruling #4450 comment 13470). Found live (#4449, 2026-12-05): the paid RPS table's key
 * was a 5-of-5 key and one holder (an outside node) was gone for good - every paid entry failed "confirmed by only 4 of 5" and the key could
 * sign nothing. The ruling: a claim key belongs to its scope (the committee) and carries an epoch number, the first key epoch 0; a seated
 * member that for 30 minutes cannot gather threshold attestations of the current key opens the next epoch - a new DKG by the attempt rules
 * among the same seated members - and a seat that holds a formed key of epoch e+1 attests only it. Epoch 0 is the committee's plain epoch id
 * (every key made so far, byte for byte); epoch e >= 1 is tagged_hash("ARENA/v1/ClaimKeyEpoch", base id || u32 e) - so its deals, attempts
 * and agreements are another epoch's to a seat on older code, which refuses them ("knows no such epoch") and keeps attesting epoch 0.
 */
export const KEY_EPOCH_TAG = 'ARENA/v1/ClaimKeyEpoch';
export const KEY_EPOCH_MOST = 0xffff;
export function keyEpochId(baseId, keyEpoch) {
  if (!keyEpoch) return baseId;
  if (!Number.isInteger(keyEpoch) || keyEpoch < 0 || keyEpoch > KEY_EPOCH_MOST) throw new Error('a key epoch is a small whole number');
  const b = new Uint8Array(36); b.set(baseId, 0); new DataView(b.buffer).setUint32(32, keyEpoch);
  return taggedHash(KEY_EPOCH_TAG, b);
}
/**
 * AN EPOCH THAT CANNOT FORM IS FAILED, AND ITS ATTEMPTS STOP (kanban #4455, spec ruling #4455 comment 13599 (1)). Live 2026-12-05: the paid
 * RPS table's members on the new code could not form key epoch 1 (the outside members ran 2026.1.9.31 or answered 500), and the attempts of
 * committees with outside members climbed past 1,000, costing seat CPU. Now a claim-key epoch makes at most STALL_ATTEMPTS_MOST attempts (the
 * #4083 schedule) and is FAILED at this seat after the 64th, or STALL_AFTER_MS after D without a formed key: no further attempt is proposed,
 * signed or abandoned for it, and the seat signs STALLED (early-reseat.js) - the trigger of an early reseat of its table.
 */
export const STALL_ATTEMPTS_MOST = 64;
export const STALL_AFTER_MS = Number(process.env.ARENA_CLAIM_KEY_STALL_MS || 30 * 60000);
export const dealDigest = (epochId, bytes) => {
  const b = new Uint8Array(epochId.length + bytes.length); b.set(epochId, 0); b.set(bytes, epochId.length);
  return taggedHash('ARENA/v1/DkgDeal', b);
};
const sigOf = (x) => { try { const h = String(x || '').trim(); return /^[0-9a-f]{128}$/.test(h) ? Uint8Array.from(Buffer.from(h, 'hex')) : null; } catch { return null; } };

/**
 * A PUSHED CONTRIBUTION IS NOT TAKEN; THE DEALER IS ASKED FOR IT (kanban #3852, wf1489 r20 gossip-3, measured on the test machine: a stranger
 * who knows only the committee's public keys dealt a polynomial of its own "from" an honest member H and POSTed it to the other members
 * before H's own arrived - nothing in a contribution is signed by the key it names (the proof of knowledge is bound to the dealer's
 * signer node number, and the dealer picks its sealing key), dkg_contributions keeps the first one per dealer, so both seats held the
 * forged deal, H its own, and every agreement after refused "they differ on the deal of <H>": no claim key, paid rounds stalled).
 * Binding the deal to the dealer's key would change what seats sign; this changes only what this node keeps: a contribution is stored
 * when it is this node's own or was fetched from a committee peer's own GET /dkg (the peers of the committee's census run() was
 * given), never because somebody posted it. A post that checks out and is not held yet makes this node ask those peers now, once at a
 * time per epoch, so a push still arrives within the dealer's run; the post is taken when what the peers served is the same bytes, and
 * otherwise answered "asks the dealer" (server: 202, the dealer counts that peer as told) - a forged deal is never kept, the real one is.
 */
const DKG_NO_EPOCH = 'this node knows no such epoch, so it is not making that key';
const DKG_NEEDS_PROOF = 'that deal comes without its dealer\'s proof that it knows the deal\'s ephemeral secret, and this node takes none without it (ARENA_REQUIRE_DEAL_PROOF)';
const DKG_COMPLAINED = 'a proven complaint shows that dealer\'s signed deal bad: none of its deals is kept';
const DKG_TWO_DEALS = 'that dealer dealt two signed deals for this committee: none is kept';
const DKG_NOT_WHOLE = 'that contribution is not dealt to exactly this committee, each member at its place, at its threshold: it is no deal';
/** The most bytes a signed deal that is no deal is kept with (kanban #7596): a committee's own deals are far below it. */
const DKG_EVIDENCE_MAX = 16384;
const DKG_KEEPS_COPY = 'this node keeps another deal of that dealer, unsigned, fetched from the dealer itself';
export const DKG_ASKS_DEALER = 'this node takes a contribution only from its dealer and asks it for this one';
// POST /dkg CHEAP SKIP & BOUNDS (kanban #3937, gap after #3852): once #3852 stopped storing pushed copies, a repeated or varied
// forged body ran the full proof-of-knowledge + ECDH + commitment checks (~8 ms) on every POST, even for a dealer already held or
// an epoch whose key was already made, and started a peer pull on every POST while a dealer was missing.
export const DKG_POST_PULL_MS = 5000;
export const DKG_POST_DEALER_MS = 2000;
export const DKG_POST_REFUSED_MAX = 4096;
/** #6273: how long a proposal or a SIGN waits for the members not yet heard on a deal, all asked at once (settle). */
export const DKG_SETTLE_MS = 2000;
const NO_ANSWER = /^no answer in |abort/i;
/** The ask (askOnce) of a run that tells a peer a deal again; told once more when its dealer's proof is known only later. */
const relayName = (dealId, proof) => `relay ${dealId}${proof ? '|proven' : ''}`;
/** `ask` settled, or `ms` over. */
const atMost = (ask, ms) => new Promise((resolve) => { const timer = setTimeout(resolve, ms), done = () => { clearTimeout(timer); resolve(); }; ask.then(done, done); });

export class Dkg {
  /**
   * `curve` is the group the daemon already injects everywhere else. `random`
   * makes the secrets; `peers` and `fetcher` are how a contribution reaches
   * the other signer nodes, injected the way `Payouts` injects them.
   */
  constructor(round, { curve, random, peers = [], fetcher = null, epochOf = epochId, thresholdOf = receiptsNeeded,
    qualified = false, deadlineMs = DKG_DEADLINE_MS, stepMs = DKG_PROPOSER_STEP_MS, windowMs = DKG_ATTEMPT_WINDOW_MS,
    lateMs = DKG_LATE_DEAL_MS, now = () => Date.now(), stallMs = STALL_AFTER_MS, stallAttempts = STALL_ATTEMPTS_MOST, plainEpochOf = null,
    keyEpochShortMs = KEY_EPOCH_SHORT_MS, postPullMs = DKG_POST_PULL_MS, postDealerMs = DKG_POST_DEALER_MS,
    settleMs = DKG_SETTLE_MS, requireDealProof = false } = {}) {
    this.round = round;
    this.postPullMs = postPullMs;
    this.postDealerMs = postDealerMs;
    this.settleMs = settleMs;
    this.requireDealProof = requireDealProof === true;   // #6273: see refusesUnproven
    this.formedSeen = new Map();          // epoch hex -> true: this node held t SIGNs of a proposal naming it (refusesUnproven)
    // kanban #4463: a table committee's plain epoch id beside an early reseat's scoped one (epochOf) - see epochFor
    this.plainEpochOf = plainEpochOf;
    this.keyEpochShortMs = keyEpochShortMs;   // kanban #6202: the trigger time, which the slots of the key epochs are cut by (key-epochs.js)
    this.stallMs = stallMs;                // kanban #4455 (1): an epoch with no key this long after D is FAILED here
    this.stallAttempts = stallAttempts;    // ... or after this many attempts
    this.partSeen = new Map();            // kanban #4455 (2): epoch hex -> the members (hex) whose SIGN this node held, as kept on disk
    // A ROUND COMMITTEE'S KEY FORMS AMONG ITS QUALIFIED SET (kanban #4051): on for the round's claim key, off for a federation's reserve key
    this.qualified = qualified;
    this.deadlineMs = deadlineMs;
    this.stepMs = stepMs;
    this.windowMs = windowMs;             // kanban #4056: each attempt's window (ruling #4055: 20 s)
    this.lateMs = lateMs;
    this.timing = new Map();              // epoch hex -> { seatingCloseMs, voidAtMs, windowsEndByMs } the caller named (run's opts)
    this.attemptEvidence = new Map();     // epoch hex -> the equivocations already logged
    this.now = now;
    this.started = new Map();             // epoch hex -> when this node first ran it (ms)
    this.dealing = new Map();             // epoch hex -> this node's deal() in flight for it (kanban #5200)
    this.atDeadline = new Map();          // epoch hex -> the dealers (hex) whose dealing this node held at its deadline
    // WHICH EPOCH A COMMITTEE IS: a round's by default; a federation's reserve key names its own (reserveEpochId)
    this.epochOf = epochOf;
    // ITS THRESHOLD: a round committee's by default; a federation's reserve key its guardian seats' own (guardianThreshold, kanban #397)
    this.thresholdOf = thresholdOf;
    this.curve = curve;
    this.random = random;
    this.peers = peers;
    this.fetcher = fetcher;
    this.openedKept = new Map();          // epoch:contribution bytes -> openMyContribution's answer (finish)
    // THE COMBINE AND THE SIGNED AGREEMENT, KEPT BY THE CONTRIBUTIONS THEY ARE MADE OF (kanban #786, profiled 2026-10-29 18:3xZ on two
    // test host seats: finish took 14-20 % of a seat's CPU - while a committee waits for its agreements, finish is asked every second and
    // combined the same contributions again (their proofs checked, the shares summed), and each peer's GET /dkg-agreement signed the same
    // set again); a different stored set makes them anew
    this.combinedKept = new Map();        // epoch + the stored contributions -> combineShares' answer
    this.agreementKept = new Map();       // epoch + the stored contributions -> { ok, bytes } signed
    // A PEER'S SIGNED AGREEMENT, CHECKED ONCE (kanban #786, profiled 2026-10-29 20:25Z on test host seat 1: agreementHolds took 6.5 % - each
    // second's finish verified every peer's same signature again): a signature check is a function of its bytes alone
    this.verifiedKept = new Map();        // signature:digest:key hex -> true / false
    // kanban #4067: the attempt messages' checks, per epoch: epoch hex -> { seen: Map(sha256(sig|digest|key) -> bool), at: last run (ms) },
    // in the order the epochs were last run
    this.attemptChecks = new Map();
    this.attemptChecksHeld = 0;
    // kanban #4082: each epoch's GET /dkg-attempts answer, made once and dropped when one of its rows or dealings is written - the door
    // read and decoded every row of the epoch on each call (1.3 s at attempt ~1,600, polled by every peer); and this node's own messages
    // of each epoch, decoded once and kept as they are written, not read again from disk on every run
    this.bundleKept = new Map();
    // kanban #4088: which member each peer endpoint is (url without trailing slash -> key hex), named by the caller from the census
    this.peerKeys = new Map();
    this.mineKept = new Map();
    // WHICH PEERS ARE DONE FOR AN EPOCH (kanban #791, measured 2026-10-30 01:3xZ on second-host seat 3: 25,000 /dkg requests served and
    // 39,000 sent a minute - a committee one member never deals to is run every second until its entry closes, up to 5,878 runs a
    // key, and every run posted this node's contribution to each peer again and fetched each peer's again): a peer that took this
    // node's contribution is not told again, a peer whose contribution this node holds is not asked again
    this.asking = new Map();              // epoch|what|peer -> { ask, at } still open since `at` (kanban #7820): never a second one beside it
    this.heard = new Map();               // peer url -> { at: its last answer, silentMs }: the one record of who is silent (askOf, silentFor)
    this.lateBundles = new Map();         // epoch hex -> Map(what|peer -> { text, atMs }): attempt bundles that arrived after their run went on
    this.peersDone = new Map();           // epoch hex -> see peersOf
    this.pullsNow = new Map();            // epoch hex -> the pull a post started and has not finished (kanban #3852)
    // BOUNDED MEMOS FOR PUSHED /dkg BODIES (kanban #3937): repeats cost one hash, variants for a missing dealer wait out
    // `postDealerMs`, and a post starts at most one peer pull per (epoch, dealer) per `postPullMs`.
    this.pushRefused = new Map();         // sha256(bytes) hex -> { res, asksDealer, at }
    this.pushDealerAt = new Map();        // epochHex:dealerHex -> last EC-checked push timestamp (ms)
    this.lastPostPull = new Map();        // epochHex:dealerHex -> last pull started by a push (ms)
    this.passed = new Map();              // #6273: epoch|peer -> { told: the dealers (hex) whose complaint its answer carried, atMs: the last post }
    this.lateRead = new Map();            // #6273: epoch -> { atMs, done }: when this node read the peers' bundles of an epoch that is over for it
    this.complaintsSeen = new Map();      // #6273: sha256 of a complaint record -> the dealer it proved (hex) or null: each judged once
  }

  get canDeal() { return !!(this.curve && this.random && this.round.identity); }

  /**
   * Which epoch a committee is, and this node's place in it. kanban #4450: which of the committee's KEY epochs - by default the newest one
   * this node opened or joined (the one its runs make); `served` the newest it holds a formed key of (what it attests and signs with; the
   * open one while none is formed); `keyEpoch` a given one; `claimPk` the one whose key is that key (a lock made to an older key settles by it).
   */
  epochFor(signerNodes, { keyEpoch = null, claimPk = null, served = false } = {}) {
    let id;
    try { id = this.epochOf(signerNodes); }
    catch (e) { return { ok: false, why: e.message }; }
    // ANOTHER TABLE'S FORMED KEY OF THE SAME MEMBERS STAYS THEIRS (kanban #4463): an early reseat's scope is kept per member set, so a reseat of
    // table A that drew exactly table B's members turned B's committee into A's scope here - B's formed key (its plain epoch id) was no longer
    // found, by signerNodeFor nor by the claim key its locks name. A claim key is looked up under both ids; and while this node holds a formed
    // share under the plain id and none under the scoped one, the plain id is the committee's (the members share one key per committee, as
    // the seats without A's reseat do).
    if (typeof this.plainEpochOf === 'function' && keyEpoch === null) {
      let plain = null; try { plain = this.plainEpochOf(signerNodes); } catch { plain = null; }
      if (plain && toHex(plain) !== toHex(id)) {
        const formed = (b) => this.keyEpochsOf(b).filter((e) => { const h = this.round.epoch(e.epochId); return !!(h && h.share && h.groupPubkey); });
        const pkUnder = (b) => claimPk instanceof Uint8Array && formed(b).some((e) => toHex(this.round.epoch(e.epochId).groupPubkey) === toHex(claimPk));
        if (claimPk instanceof Uint8Array ? (!pkUnder(id) && pkUnder(plain)) : (!formed(id).length && formed(plain).length)) id = plain;
      }
    }
    const mine = this.round.pubkey;
    if (!signerNodes.some((k) => same(k, mine)))
      return { ok: false, why: 'this node is not on that committee, so it makes no key with it' };
    if (Number.isInteger(keyEpoch)) {
      try { return { ok: true, epochId: keyEpochId(id, keyEpoch), keyEpoch, baseId: id }; } catch (e) { return { ok: false, why: e.message }; }
    }
    const all = this.keyEpochsOf(id);
    if (claimPk instanceof Uint8Array) {
      for (let i = all.length - 1; i >= 0; i--) {
        const h = this.round.epoch(all[i].epochId);
        if (h && h.share && h.groupPubkey && toHex(h.groupPubkey) === toHex(claimPk)) return { ok: true, ...all[i], baseId: id };
      }
      return { ok: false, why: 'this node holds no share of the claim key that names (of any key epoch of that committee)' };
    }
    if (served) {
      for (let i = all.length - 1; i >= 0; i--) {
        const h = this.round.epoch(all[i].epochId);
        if (h && h.share) return { ok: true, ...all[i], baseId: id };
      }
    }
    return { ok: true, ...all[all.length - 1], baseId: id };
  }

  /** kanban #4450: a committee's key epochs this node knows, by number: epoch 0 (its plain id) and each one opened or joined here. */
  keyEpochsOf(baseId) {
    const out = [{ keyEpoch: 0, epochId: baseId, seatingCloseMs: null }];
    if (typeof this.round.keyEpochRows !== 'function') return out;
    const rows = this.round.keyEpochRows(baseId).filter((r) => r.keyEpoch > 0);
    if (!rows.length) return out;
    // kanban #6202 (ruling 22024): A FORMED KEY'S ROW IS ALWAYS READ (locks name that key); of the others only the running slot's, with its
    // number and its start. Any other row - an epoch whose slot is over, or one older code kept on a member's word - stays on disk unread.
    const slot = keyEpochSlotAt(this.now(), this.keyEpochShortMs);
    for (const r of rows) {
      const h = this.round.epoch(r.epochId);
      if ((h && (h.share || h.groupPubkey)) || (slot && r.keyEpoch === slot.keyEpoch && r.seatingCloseMs === slot.clockMs)) out.push(r);
    }
    return out;
  }

  /**
   * THE SLOT OF A KEY EPOCH IS OVER WITHOUT A KEY HERE (kanban #6202): written FAILED if no run did so - an epoch opened inside its slot counts
   * its attempts from its first run and would fail only after it - so that the seat can sign its STALLED word. Answers whether it failed.
   */
  endKeyEpoch(epochIdBytes) {
    const r = typeof this.round.keyEpochRow === 'function' ? this.round.keyEpochRow(epochIdBytes) : null;
    const held = this.round.epoch(epochIdBytes);
    if (!r || (held && held.share)) return false;
    if (this.epochFailed(epochIdBytes)) return true;
    const D = r.seatingCloseMs + DKG_DEADLINE_AFTER_SEATING_MS;
    if (this.now() < D + this.stallMs) return false;
    this.keepAttempt(epochIdBytes, 'failed', 0, JSON.stringify({ atMs: this.now(), sinceD: this.now() - D }));
    return true;
  }

  /**
   * A NEWER KEY THIS NODE HOLDS NO SHARE OF, as threshold members attest it (kanban #6202): its number is kept beside the committee's id, once.
   * Numbers follow the clock and jump, so a gap no longer says which epoch this node missed (unknownKeyEpoch).
   */
  noteKeyEpoch(baseId, keyEpoch, claimPk) {
    if (!(Number.isInteger(keyEpoch) && keyEpoch >= 1 && keyEpoch <= KEY_EPOCH_MOST) || !(claimPk instanceof Uint8Array)) return;
    if (this.round.dkgAttempt(baseId, 'known', keyEpoch) === null) this.round.keepDkgAttempt(baseId, 'known', keyEpoch, toHex(claimPk));
  }

  /**
   * THE KEY EPOCH A CLAIM KEY IS (kanban #4461, ruling #4472 1): the number of the committee's key epoch whose formed group key is `claimPk`,
   * whether or not this node holds a share of it - under the committee's id and its plain one (#4463); null when this node knows no such key.
   */
  claimKeyEpoch(signerNodes, claimPk) {
    if (!(claimPk instanceof Uint8Array)) return null;
    const ids = [];
    try { ids.push(this.epochOf(signerNodes)); } catch { /* none */ }
    if (typeof this.plainEpochOf === 'function') { try { ids.push(this.plainEpochOf(signerNodes)); } catch { /* none */ } }
    for (const id of ids) for (const e of this.keyEpochsOf(id)) {
      const h = this.round.epoch(e.epochId);
      if (h && h.groupPubkey && toHex(h.groupPubkey) === toHex(claimPk)) return e.keyEpoch;
    }
    if (typeof this.round.knownKeyEpochs === 'function')
      for (const id of ids) for (const r of this.round.knownKeyEpochs(id)) if (r.key === toHex(claimPk)) return r.keyEpoch;   // kanban #6202
    return null;
  }

  /**
   * THE EPOCH OF A CLAIM KEY THIS NODE KNOWS NO EPOCH OF (kanban #4486, audit sm1-round-1): the lowest key epoch of the committee this node holds no
   * formed key of - one it took no part in, or joined after it formed - or, holding a formed key of every epoch up to its newest, the next one: a key
   * of the committee this node did not form is of an epoch it did not form. Counting every unknown key as the lowest (-1) made a holder of K0 that
   * missed epoch 1 take K1 for a round every other member settles by K0.
   * kanban #6202: that reading of a gap holds for the numbers before the slots (below KEY_EPOCH_FIRST), which were counted one by one. A slot's
   * number is the clock's and gaps say nothing: a key this node knows no number of (noteKeyEpoch) counts as newer than those it holds - if it holds
   * epoch 0's. Without that one the unknown key can be epoch 0's: it counts as that, and this node, which holds no share of it, settles nothing by a
   * later key until it is told the number.
   */
  unknownKeyEpoch(signerNodes) {
    const ids = [];
    try { ids.push(this.epochOf(signerNodes)); } catch { /* none */ }
    if (typeof this.plainEpochOf === 'function') { try { ids.push(this.plainEpochOf(signerNodes)); } catch { /* none */ } }
    const formed = new Set(); let top = 0;
    for (const id of ids) for (const e of this.keyEpochsOf(id)) {
      top = Math.max(top, e.keyEpoch);
      const h = this.round.epoch(e.epochId);
      if (h && h.groupPubkey) formed.add(e.keyEpoch);
    }
    if (top < KEY_EPOCH_FIRST) { for (let k = 0; k <= top; k++) if (!formed.has(k)) return k; }
    else if (!formed.has(0)) return 0;
    else top = Math.max(...formed);
    return top + 1;
  }

  /** kanban #4450: the newest key epoch of a committee this node opened or joined (0: none past the first), and the one it serves. */
  keyEpochOf(signerNodes) { const w = this.epochFor(signerNodes); return w.ok ? w.keyEpoch : 0; }
  servedKeyEpochOf(signerNodes) { const w = this.epochFor(signerNodes, { served: true }); return w.ok ? w.keyEpoch : 0; }
  /** The seating close a key epoch's clock counts from (null: epoch 0, whose clock is its round's), as this node keeps it. */
  keyEpochClockOf(signerNodes, keyEpoch) {
    const w = this.epochFor(signerNodes, { keyEpoch });
    if (!w.ok || !keyEpoch || typeof this.round.keyEpochRow !== 'function') return null;
    const r = this.round.keyEpochRow(w.epochId);
    return r ? r.seatingCloseMs : null;
  }

  /**
   * OPEN OR JOIN KEY EPOCH `keyEpoch` OF A COMMITTEE (kanban #4450, ruling 2): its clock counts from `seatingCloseMs` (D = it + 30 s), the start
   * of its slot (kanban #6202, key-epochs.js): the same at every member. A row of that number with another start (older code kept one on a
   * member's word) gets this one while no key is kept for it. Answers { ok, epochId, keyEpoch, seatingCloseMs, fresh }.
   */
  openKeyEpoch(signerNodes, keyEpoch, seatingCloseMs) {
    if (!(Number.isInteger(keyEpoch) && keyEpoch >= 1 && keyEpoch <= KEY_EPOCH_MOST)) return { ok: false, why: 'a key epoch past the first is 1 or more' };
    if (!Number.isFinite(Number(seatingCloseMs))) return { ok: false, why: 'a key epoch needs the clock it counts from' };
    if (typeof this.round.putKeyEpoch !== 'function') return { ok: false, why: 'this store keeps no key epochs' };
    const w = this.epochFor(signerNodes, { keyEpoch });
    if (!w.ok) return w;
    const had = this.round.keyEpochRow(w.epochId);
    let row = had || this.round.putKeyEpoch({ epochId: w.epochId, baseId: w.baseId, keyEpoch, seatingCloseMs: Number(seatingCloseMs) });
    const h = had ? this.round.epoch(w.epochId) : null;
    if (had && Number(seatingCloseMs) !== had.seatingCloseMs && !(h && (h.share || h.groupPubkey))) {
      this.round.setKeyEpochClock(w.epochId, Number(seatingCloseMs));
      this.timing.delete(toHex(w.epochId));
      row = this.round.keyEpochRow(w.epochId);
    }
    return { ok: true, epochId: w.epochId, keyEpoch, seatingCloseMs: row.seatingCloseMs, fresh: !had };
  }

  /** kanban #4450: whether an epoch id is one of this committee's key epochs (its plain id, or a key epoch opened here). */
  isKeyEpochOf(signerNodes, epochIdBytes) {
    let base;
    try { base = this.epochOf(signerNodes); } catch { return false; }
    // kanban #4463: the committee's plain id too, beside an early reseat's scope of the same members
    let plain = null; try { plain = typeof this.plainEpochOf === 'function' ? this.plainEpochOf(signerNodes) : null; } catch { plain = null; }
    const bases = [base, ...(plain ? [plain] : [])].map((b) => toHex(b));
    if (bases.includes(toHex(epochIdBytes))) return true;
    if (typeof this.round.keyEpochRow !== 'function') return false;
    const r = this.round.keyEpochRow(epochIdBytes);
    return !!(r && bases.includes(toHex(r.baseId)));
  }

  /**
   * THIS SIGNER NODE'S OWN DEAL, MADE ONCE PER EPOCH AND NEVER AGAIN.
   *
   * A restart must serve the SAME contribution to a peer that has already seen
   * it. Re-dealing would publish a second polynomial under a second id, and
   * the signer nodes that combined the first would be holding shares of a key nobody
   * else has - so the bytes are stored and handed back, and the secret behind
   * them is gone the moment they are made.
   *
   * SIGNER NODES ARE SORTED, because the signer node numbers are the x of the polynomial and
   * every signer node must use the same ones. `epochId` sorts to make its hash; this
   * sorts for the same reason and it is the same order.
   */
  async deal(signerNodes, { needed: given = null } = {}) {
    if (!this.canDeal) return { ok: false, why: 'this node cannot make key material' };
    const where = this.epochFor(signerNodes);
    if (!where.ok) return where;
    // ONE DEAL IN FLIGHT PER EPOCH (kanban #5200): two overlapping calls both passed the `held.mine` check below before either stored its
    // deal, so the seat signed two different deals and its peers left it out of every Q (a 2-of-2 committee then never formed its key).
    // A call while one is in flight gets that one's answer; a call after it reads the stored deal.
    const id = toHex(where.epochId);
    if (this.dealing.has(id)) return this.dealing.get(id);
    const made = this.dealOnce(signerNodes, where, given);
    this.dealing.set(id, made);
    try { return await made; } finally { this.dealing.delete(id); }
  }

  /** deal()'s body, run by one call at a time per epoch. */
  async dealOnce(signerNodes, where, given) {
    const held = this.round.epoch(where.epochId);
    if (held && held.mine) {
      // the deal is stored before this seat takes its own: a failed write or a stop between the two left it out of the seat's table
      if (!this.round.contributionsOf(where.epochId).some((r) => same(r.dealer, this.round.pubkey))) await this.take(held.mine);
      return { ok: true, contribution: decodeContribution(held.mine), again: true };
    }

    // THE COMMITTEE'S OWN THRESHOLD (M3.3-28): 2 of 2, 5 of 7 - the rule the
    // stake follows (`receiptsNeeded`). One `needed` of 5 for every committee
    // this daemon was ever on refused a two-signer-node one outright - "a threshold of
    // 5 cannot be dealt to 2 signer nodes" - and its round's pool had no key at all.
    // OR THE ROUND'S OWN, when the caller names it (kanban #675, measured 2026-10-26 07:4xZ: a round naming 5 or 6 nodes for 7 slots got
    // "no key after 158 runs - no committee threshold for 6 slots", so no claim key and no entry): the threshold of its committee's
    // slots, which every signer node reads the same off the contract
    let needed = given;
    if (!(Number.isInteger(needed) && needed > 0)) {
      try { needed = this.thresholdOf(signerNodes.length); }
      catch (e) { return { ok: false, why: e.message }; }
    }
    if (needed > signerNodes.length) return { ok: false, why: `a threshold of ${needed} cannot be dealt to ${signerNodes.length} signer nodes` };

    const order = [...signerNodes].sort((a, b) => (toHex(a) < toHex(b) ? -1 : toHex(a) > toHex(b) ? 1 : 0));
    // A SECRET BELOW THE ORDER, or it is not a scalar of the group. The same
    // rule `stakeFor` follows, and the answer is another one rather than this
    // one reduced.
    let secret = this.random(32);
    for (let tries = 0; scalarFrom32(secret) >= FIELD || scalarFrom32(secret) === 0n; tries++) {
      if (tries > 8) return { ok: false, why: 'this randomness never produced a scalar of the group' };
      secret = this.random(32);
    }
    const ephemeralSecret = this.random(32);
    const dealt = await dealContribution({
      secret, signerNodes: order, epochId: where.epochId, from: this.round.pubkey,
      ephemeralSecret, ephemeralPubkey: this.curve.pointX(ephemeralSecret),
      coefficients: Array.from({ length: needed - 1 },
        () => scalarFrom32(this.random(32)) % FIELD),
      needed, curve: this.curve,
    });
    if (!dealt.ok) return dealt;

    // the proof first, under this deal's own id: a stop between the two writes leaves a proof of a deal nobody saw, never a deal without its
    // proof. A deal kept by older code has none and gets none (its ephemeral secret is gone); it is served as it is and never dealt anew,
    // since a second signed deal would be a proof against this node
    this.keepAttempt(where.epochId, `dealproof-${toHex(contributionId(dealt.contribution))}`, 0, toHex(dealt.dealProof));
    this.round.putEpoch({ epochId: where.epochId, signerNodes: order, mine: encodeContribution(dealt.contribution) });
    // AND THIS SIGNER NODE ACCEPTS ITS OWN, so the combine below sees the whole
    // committee rather than everybody except itself.
    await this.take(encodeContribution(dealt.contribution));
    return { ok: true, contribution: dealt.contribution };
  }

  /**
   * TAKE SOMEBODY ELSE'S DEAL - AND OPEN THE ONE ENVELOPE ADDRESSED HERE.
   *
   * A contribution this signer node cannot open is not stored. That is the whole of
   * letter 29 in the committee's own key: a signer node that cut two polynomials
   * hands somebody a share that is not on the commitments it published, and
   * THAT signer node refuses it now, at the deal, rather than at a settlement months
   * later when there is nothing to be done.
   */
  async accept(bytes, sig = null, proof = null) {
    // THE POST /dkg DOOR (kanban #3852): checked as take() checks it, but not stored - unless held already, byte for byte
    const took = await this.take(bytes, { pushed: true, sig, proof });
    if (took.ok || !sig) return took;
    // the answer about a dealer known here to be bad says why, provably (#6273, ruling 22072): whoever holds its deal hears it at once
    const evidence = this.evidenceOf(bytes);
    return evidence ? { ...took, evidence } : took;
  }

  /** Whether a run of this Dkg named the peers of an epoch (hex), whom a post for it makes this node ask (kanban #3852). */
  asksFor(epochHex) { const d = this.peersDone.get(epochHex); return !!(d && d.peers); }

  /**
   * WHETHER A DEAL IS ONE (kanban #7596, ruling comment 20412): every public field the round's committee fixes has its one right value. The one
   * list of them, for the seat that takes a deal, the proposer and the signer alike (dealsOf):
   *   - recipients: exactly the committee's members, one share each, no other key and none twice;
   *   - places: the member at place i of the sorted committee has share number i, from 1, and the shares stand in that order;
   *   - threshold: the committee's own, the one this node dealt at (`held.mine`);
   *   - number of commitments: the threshold.
   * Two more are settled before `held` is known: a deal belongs to the key epoch it names, and its dealer is a member of it (take()). The attempt
   * is in no deal. Every seat reads these alike from the signed bytes; what needs a secret or a proof (an encrypted share, the ephemeral key, the
   * commitments' values, the proof of knowledge) is not judged here. A deal that is not one counts for nothing; a signed one stays kept as the
   * evidence against its dealer, in the place its deal would have.
   */
  static isWhole(c, held) {
    const S = held.signerNodes, { needed } = decodeContribution(held.mine);
    return c.needed === needed && c.commitments.length === needed
      && c.shares.length === S.length && c.shares.every((s, i) => s.signerNode === i + 1 && same(s.signerNodePubkey, S[i]));
  }

  /** The deals this node holds for an epoch, as every reader counts them: the rows kept, less each that is no deal (isWhole). */
  dealsOf(epochIdBytes) {
    const held = this.round.epoch(epochIdBytes);
    return this.round.contributionsOf(epochIdBytes).filter((r) => {
      try { return !held || Dkg.isWhole(decodeContribution(r.bytes), held); } catch { return false; }
    }).filter((r) => !this.requireDealProof || this.dealProofHex(decodeContribution(r.bytes)) !== null || !this.refusesUnproven(epochIdBytes, held));
  }

  /**
   * WHETHER A DEAL WITHOUT ITS DEALER'S PROOF COUNTS FOR NOTHING HERE (#6273, ruling 22072): the start setting is on, and the epoch holds nothing the
   * setting could take away. It changes nothing in an epoch whose key is formed (this node's share is kept, or t members signed a proposal that names
   * it), nor in one where this node signed a proposal naming a deal it has no proof of, which only a node without the setting does: that key may
   * exist, and this node's share of it is made of exactly those deals. A SIGN of proven deals alone needs no exception: each of them counts anyway.
   */
  refusesUnproven(epochIdBytes, held) {
    if (!this.requireDealProof || !this.qualifiedEpoch(epochIdBytes, held) || held.share || this.formedSeen.has(toHex(epochIdBytes))) return false;
    const signs = this.round.dkgAttemptsOfKind(epochIdBytes, 'sign').filter((r) => r.kind === 'sign');
    if (!signs.length) return true;
    const seen = new Map(this.round.dkgAttemptsOfKind(epochIdBytes, 'seen').filter((r) => r.kind === 'seen').map((r) => [r.k, r.text]));
    try {
      return signs.every((r) => {
        const p = decodeAttemptMessage(seen.get(r.k));
        return same(p.digest, decodeAttemptMessage(r.text).proposal) && p.q.every((h) => this.round.dkgAttempt(epochIdBytes, `dealproof-${toHex(h.id)}`, 0) !== null);
      });
    } catch { return false; }   // what it signed cannot be read here: nothing is taken away
  }

  /** The refusal of a deal that needs a proof here and has none, or null. `proof`: the one that came beside it, counted beside a signature only. */
  unprovenHere(c, signed, proof) {
    if (!this.requireDealProof || this.dealProofHex(c) || !this.refusesUnproven(c.epochId, this.round.epoch(c.epochId))) return null;
    return signed && this.provenBy(c, proof) ? null : { ok: false, from: c.from, why: DKG_NEEDS_PROOF };
  }

  /**
   * WHAT THIS NODE HOLDS SAYS OF A DEAL (kanban #7583), with no await: take() asks before it opens the deal and again in the step that writes.
   * { res } is its answer; { copy } is the unsigned deal of that dealer the signed one takes the place of, null when none is kept; { twin } is
   * another signed deal kept of that dealer: with this one, once take() has checked its values, it is the pair (keepTwins).
   * `sigBytes`: the dealer's signature, checked, or null.
   */
  standing(c, bytes, sigBytes) {
    const held = this.round.epoch(c.epochId);
    if (!held) return { res: { ok: false, why: DKG_NO_EPOCH } };
    const dealerHex = toHex(c.from);
    if (this.dealerEquivocated(c.epochId, dealerHex)) return { res: { ok: false, why: DKG_TWO_DEALS } };
    if (this.dealerComplained(c.epochId, dealerHex)) return { res: { ok: false, why: DKG_COMPLAINED } };
    const mineOfDealer = this.round.contributionsOf(c.epochId).find((r) => same(r.dealer, c.from)) || null;
    if (!sigBytes) {
      // ONE THIS NODE HOLDS ALREADY, byte for byte, is not proven and opened again: every run of a peer posts
      // its contribution anew, and checking it each time was a third of a seat's processor at grid density.
      // kanban #3937: and an unsigned deal of a dealer already held in other bytes is refused at once (rememberContribution keeps only the
      // first per dealer); an epoch whose key is already made takes no other unsigned contribution either (a signed one goes on as #4090 says)
      if (mineOfDealer) return { res: same(mineOfDealer.bytes, bytes) ? { ok: true, fresh: false, from: c.from }
        : { ok: false, from: c.from, why: 'this node already holds a different contribution from that dealer' } };
      return held.share ? { res: { ok: false, from: c.from, why: 'this node already holds that committee\'s key' } } : { copy: null };
    }
    if (!mineOfDealer) return { copy: null };
    if (same(mineOfDealer.bytes, encodeContribution(c))) {
      if (!this.round.dkgAttempt(c.epochId, `dealsig-${dealerHex}`, 0)) this.keepAttempt(c.epochId, `dealsig-${dealerHex}`, 0, JSON.stringify({ sig: toHex(sigBytes), at: this.now() }));
      return { res: { ok: true, fresh: false, from: c.from } };
    }
    const otherSig = this.dealSigHex(c.epochId, dealerHex);
    if (otherSig) return { twin: { bytes: mineOfDealer.bytes, sig: otherSig } };
    return this.copyGivesWay(c.epochId, mineOfDealer) ? { copy: mineOfDealer } : { res: { ok: false, why: DKG_KEEPS_COPY } };
  }

  /** The dealer's proof (hex) for exactly this deal, or null: only one that held is ever kept (#6273, ruling 22072). */
  dealProofHex(c) { return typeof this.round.dkgAttempt === 'function' ? this.round.dkgAttempt(c.epochId, `dealproof-${toHex(contributionId(c))}`, 0) : null; }

  /**
   * Keep a proof that came beside a SIGNED deal this node keeps, when it holds; one that does not is as none. Asked only where the deal itself is
   * kept (at most two of a dealer), so a dealer cannot fill the store with proofs. True when this deal is proven here.
   */
  keepProof(c, proofHex) {
    if (this.dealProofHex(c)) return true;
    const proof = typeof this.round.keepDkgAttempt === 'function' ? this.provenBy(c, proofHex) : null;
    if (!proof) return false;
    this.keepAttempt(c.epochId, `dealproof-${toHex(contributionId(c))}`, 0, proof);
    return true;
  }

  /** The proof (hex) that shows this deal's dealer knows its ephemeral secret: the one kept, or `proofHex` when it holds. Null: not proven. */
  provenBy(c, proofHex) {
    const kept = this.dealProofHex(c);
    if (kept) return kept;
    const proof = sigOf(proofHex);
    return proof && dealerIsProven({ scopeId: c.epochId, from: c.from, ephemeralPubkey: c.ephemeralPubkey, dealId: contributionId(c), proof, curve: this.curve }) ? toHex(proof) : null;
  }

  /** Two different SIGNED deals of one dealer for one scope: the pair is the proof (ruling #4353 4) - kept and served, neither is that dealer's. */
  keepTwins(c, sigBytes, twin, proof = null) {
    this.keepProof(c, proof);
    const dealerHex = toHex(c.from);
    this.keepAttempt(c.epochId, `dealeq-${dealerHex}`, 0, JSON.stringify([
      { bytes: Buffer.from(twin.bytes).toString('base64'), sig: twin.sig },
      { bytes: Buffer.from(encodeContribution(c)).toString('base64'), sig: toHex(sigBytes) }]));
    console.log(`[claim-key] ${toHex(c.epochId).slice(0, 16)}: dealer ${dealerHex.slice(0, 16)} signed two different deals - it is in no Q of this committee (kanban #4090, ruling #4353 4)`);
    return { ok: false, why: DKG_TWO_DEALS };
  }

  /**
   * WHETHER EVERY PUBLIC VALUE OF A DEAL IS VALID OF ITS KIND (kanban #7596, ruling comment 20436): the points are on the curve and the proof of
   * knowledge holds. A deal with one that is not is no deal at any member, whatever else that member keeps of the dealer: it proves nothing.
   * A commitment of 33 zero bytes is valid: it is the identity, a coefficient of 0, and every sum and check here reads it so.
   */
  valuesHold(c) {
    try { for (const point of [Uint8Array.of(0x02, ...c.ephemeralPubkey), ...c.commitments]) this.curve.combinePoints([{ point, coefficient: 1n }]); }
    catch (e) { return { ok: false, why: `a point of that contribution is not on the curve: ${e.message}` }; }
    return acceptContribution(c, { curve: this.curve });
  }

  /** Keep a deal, with its dealer's signature or none, in the place of `copy` (standing) or as the first of its dealer. True when it was written. */
  keepDeal(c, copy, sigBytes, proof = null) {
    if (sigBytes) this.keepProof(c, proof);
    const id = toHex(c.epochId), dealerHex = toHex(c.from);
    const bytes = encodeContribution(c), sigText = sigBytes && JSON.stringify({ sig: toHex(sigBytes), at: this.now() });
    this.bundleKept.delete(id);   // kanban #4082: the dealings a bundle serves may have changed
    if (copy) {
      const fresh = this.round.replaceContribution({ epochId: c.epochId, dealer: c.from, was: copy.bytes, bytes, sigText });
      this.openedKept.delete(`${id}:${Buffer.from(copy.bytes).toString('base64')}`);
      if (fresh) console.log(`[claim-key] ${id.slice(0, 16)}: dealer ${dealerHex.slice(0, 16)}'s signed deal takes the place of the one kept before (kanban #7583)`);
      return fresh;
    }
    const fresh = this.round.rememberContribution({ epochId: c.epochId, dealer: c.from, bytes });
    if (sigBytes && !this.round.dkgAttempt(c.epochId, `dealsig-${dealerHex}`, 0)) this.keepAttempt(c.epochId, `dealsig-${dealerHex}`, 0, sigText);
    return fresh;
  }

  /**
   * Keep a deal the key being formed is made of (kanban #7305), in the place of another one of its dealer: every member's public share is read from
   * the kept deals of Q (publicSharesFor), and with another deal there this node would refuse the honest signers of a payout. Two signed ones stay
   * kept and served as the pair, each beside its own signature.
   */
  keepNamedDeal(c, sigBytes, proof) {
    const other = this.round.contributionsOf(c.epochId).find((r) => same(r.dealer, c.from)) || null;
    const otherSig = other && this.dealSigHex(c.epochId, toHex(c.from));
    if (otherSig && !this.dealerEquivocated(c.epochId, toHex(c.from))) this.keepTwins(c, sigBytes, { bytes: other.bytes, sig: otherSig }, proof);
    return this.keepDeal(c, other, sigBytes, proof);
  }

  /** Check, open and (unless `pushed`, kanban #3852) store a contribution: this node's own, or one fetched from its dealer. */
  async take(bytes, { pushed = false, sig = null, proof = null } = {}) {
    let c;
    try { c = decodeContribution(bytes); }
    catch (e) { return { ok: false, why: 'that is not a contribution: ' + e.message }; }
    // CHEAP STATE CHECKS BEFORE ANY EC WORK (kanban #3937, gap after #3852): an unknown epoch and a dealer not on the committee are refused
    // before the deal's signature or proofs are checked - each was refused after them before, so the answer is the same
    const held = this.round.epoch(c.epochId);
    if (!held)
      return { ok: false, why: DKG_NO_EPOCH };
    if (!held.signerNodes.some((k) => same(k, c.from)))
      return { ok: false, why: 'that contribution was dealt by somebody who is not on this committee' };
    // kanban #4090 (ruling #4353 1): a deal signed by the dealer it names - kept from anywhere; one whose signature does not hold is refused
    const sigBytes = sig instanceof Uint8Array ? sig : sigOf(sig);
    let signed = false;
    if (sigBytes) {
      try { signed = schnorr.verify(sigBytes, dealDigest(c.epochId, encodeContribution(c)), c.from); } catch { signed = false; }
      if (!signed) return { ok: false, why: 'that deal\'s signature does not hold under the dealer it names' };
    }
    const dealerHex = toHex(c.from);
    if (!Dkg.isWhole(c, held)) {
      if (signed && bytes.length <= DKG_EVIDENCE_MAX) {
        const { res, copy, twin } = this.standing(c, bytes, sigBytes);
        if (twin) this.keepTwins(c, sigBytes, twin, proof);
        else if (!res) this.keepDeal(c, copy, sigBytes, proof);
        else if (res.ok) this.keepProof(c, proof);
      }
      return { ok: false, from: c.from, why: DKG_NOT_WHOLE };
    }
    const before = this.standing(c, bytes, signed ? sigBytes : null);
    if (before.res) { if (before.res.ok && signed) this.keepProof(c, proof); return (before.res.ok && this.unprovenHere(c, signed, proof)) || before.res; }
    if (signed) pushed = false;   // ruling #4353 1: a signed deal is kept from anywhere (B1)

    const id = toHex(c.epochId);
    const dealerKey = `${id}:${dealerHex}`;
    let bodyKey = null;
    if (pushed) {
      bodyKey = createHash('sha256').update(bytes).digest('hex');
      const seen = this.pushRefused.get(bodyKey);
      if (seen) {
        if (!seen.asksDealer || this.now() - seen.at < this.postPullMs) return seen.res;
        this.pushRefused.delete(bodyKey);
      }
      const checkedAt = this.pushDealerAt.get(dealerKey);
      if (checkedAt !== undefined && this.now() - checkedAt < this.postDealerMs)
        return { ok: false, asksDealer: true, from: c.from, why: DKG_ASKS_DEALER };
      Dkg.keep(this.pushDealerAt, dealerKey, this.now(), DKG_POST_REFUSED_MAX);
    }

    // kanban #7583: a signed deal whose proofs do not hold is refused by its bytes from then on, not checked again on every post
    const signedKey = signed ? `signed:${createHash('sha256').update(bytes).digest('hex')}` : null;
    if (signed && this.pushRefused.has(signedKey)) return this.pushRefused.get(signedKey).res;
    const shaped = this.valuesHold(c);
    if (!shaped.ok) {
      if (signed) Dkg.keep(this.pushRefused, signedKey, { res: shaped, asksDealer: false, at: this.now() }, DKG_POST_REFUSED_MAX);
      if (pushed) Dkg.keep(this.pushRefused, bodyKey, { res: shaped, asksDealer: false, at: this.now() }, DKG_POST_REFUSED_MAX);
      return shaped;
    }
    if (before.twin) return this.keepTwins(c, sigBytes, before.twin, proof);
    // not remembered as refused: the same deal is good as soon as its proof comes with it
    const unproven = this.unprovenHere(c, signed, proof);
    if (unproven) return unproven;

    const mine = await openMyContribution(c, {
      pubkey: this.round.pubkey, secret: this.round.identity.secret, curve: this.curve,
    });
    // A DEAL WHOSE SHARE FOR THIS NODE DOES NOT OPEN OR IS OFF ITS POLYNOMIAL is not kept. It is complained of when its dealer signed it AND proved
    // that it knows the deal's ephemeral secret (ruling 22072 on #6273), and only then: without that proof nothing is said of it to anyone. A peer
    // tells the deal again once it knows the proof, and the complaint is made then
    if (!mine.ok) {
      const proven = signed && this.qualified ? this.provenBy(c, proof) : null;
      if (proven) await this.complainOf(c, sigBytes, proven);
      if (pushed) Dkg.keep(this.pushRefused, bodyKey, { res: mine, asksDealer: false, at: this.now() }, DKG_POST_REFUSED_MAX);
      return mine;
    }
    // kanban #3852: a posted one is not kept in the dealer's name - this node fetches the dealer's own from the committee's peers
    if (pushed) {
      const done = this.peersDone.get(id);
      if (done && done.peers) {
        let pulling = this.pullsNow.get(id);
        const nowMs = this.now();
        const lastPull = this.lastPostPull.get(dealerKey);
        // kanban #3937: at most one pull a post starts per (epoch, dealer) per postPullMs, and none when every peer's is held
        if (!pulling && done.peers.some((p) => !done.got.has(p)) && (lastPull === undefined || nowMs - lastPull >= this.postPullMs)) {
          Dkg.keep(this.lastPostPull, dealerKey, nowMs, DKG_POST_REFUSED_MAX);
          pulling = this.pull(id, done.peers, done).finally(() => this.pullsNow.delete(id));
          this.pullsNow.set(id, pulling);
        }
        if (pulling) await pulling;
        const now = this.round.contributionsOf(c.epochId).find((r) => same(r.dealer, c.from) && Buffer.compare(Buffer.from(r.bytes), Buffer.from(bytes)) === 0);
        if (now) return { ok: true, fresh: false, from: c.from };
      }
      const res = { ok: false, asksDealer: true, from: c.from, why: DKG_ASKS_DEALER };
      Dkg.keep(this.pushRefused, bodyKey, { res, asksDealer: true, at: this.now() }, DKG_POST_REFUSED_MAX);
      return res;
    }

    // kanban #7583: opening it waited, so all of it is decided again in the step that writes: the epoch, its share, the dealer's proofs, and what
    // is kept of the dealer - a signature is kept only beside the bytes it signs
    const { res, copy, twin } = this.standing(c, bytes, signed ? sigBytes : null);
    if (res) { if (res.ok && signed) this.keepProof(c, proof); return (res.ok && this.unprovenHere(c, signed, proof)) || res; }
    if (twin) return this.keepTwins(c, sigBytes, twin, proof);
    const fresh = this.keepDeal(c, copy, signed ? sigBytes : null, proof);
    return { ok: true, fresh, signerNode: mine.signerNode, from: c.from };
  }

  /**
   * WHEN EVERY SIGNER NODE HAS DEALT, COMBINE - AND THE SHARE IS WRITTEN ONCE.
   *
   * A combine over a subset is a key that subset chose, so this refuses until
   * the whole committee has contributed. `combineShares` says so itself; this
   * is where the answer is kept.
   */
  /** The key of what an epoch's stored contributions make (combinedKept, agreementKept): the epoch and each contribution's bytes. */
  keptKeyOf(epochIdBytes, stored) {
    return `${toHex(epochIdBytes)}:${stored.map((r) => Buffer.from(r.bytes).toString('base64')).join(',')}`;
  }

  /** A kept answer, the oldest dropped past `cap` (256). */
  static keep(map, k, v, cap = 256) { map.delete(k); map.set(k, v); if (map.size > cap) map.delete(map.keys().next().value); return v; }

  async finish(signerNodes, peers = this.peers) {
    const where = this.epochFor(signerNodes);
    if (!where.ok) return where;
    const held = this.round.epoch(where.epochId);
    if (!held) return { ok: false, why: 'this node has dealt nothing for that committee' };
    if (held.share)
      return {
        ok: true, already: true, signerNode: held.signerNodeNo,
        groupPublicKey: held.groupPubkey, negated: held.negated,
      };
    if (this.qualifiedEpoch(where.epochId, held)) return this.finishAttempts(where.epochId, held, peers);

    const stored = this.dealsOf(where.epochId);
    const contributions = stored.map((r) => decodeContribution(r.bytes));
    if (contributions.length !== held.signerNodes.length)
      return {
        ok: false, have: contributions.length, of: held.signerNodes.length,
        why: `${contributions.length} of the committee's ${held.signerNodes.length} signer nodes have `
          + 'contributed, and a key a subset chose is a key that subset can steer',
      };

    // EACH CONTRIBUTION OPENED ONCE: a finish that waits for the committee's agreements is asked again every
    // second, and opening every contribution again each time was most of a seat's processor at grid density. Kept by the
    // contribution's own bytes, so a different contribution is opened as before.
    const opened = [];
    for (const [i, c] of contributions.entries()) {
      const k = `${toHex(where.epochId)}:${Buffer.from(stored[i].bytes).toString('base64')}`;
      let one = this.openedKept.get(k);
      if (!one) {
        one = await openMyContribution(c, {
          pubkey: this.round.pubkey, secret: this.round.identity.secret, curve: this.curve,
        });
        if (one.ok) { this.openedKept.set(k, one); if (this.openedKept.size > 4096) this.openedKept.delete(this.openedKept.keys().next().value); }
      }
      if (!one.ok) return { ok: false, why: `a stored contribution no longer opens: ${one.why}` };
      opened.push(one);
    }

    const kk = this.keptKeyOf(where.epochId, stored);
    const combined = this.combinedKept.get(kk) || combineShares({
      opened, signerNodes: held.signerNodes, contributions, curve: this.curve,
    });
    if (!combined.ok) return combined;
    Dkg.keep(this.combinedKept, kk, combined);

    // AND EVERY SIGNER NODE COMBINED THE SAME SET, or this one keeps nothing.
    // Measured without it: a dealer sent two valid contributions to two halves
    // of a 5-of-7 committee and the honest signer nodes finished on two keys and two
    // pool addresses. Each signer node signs the set it holds; a share is written only
    // when every signer node of the committee has signed the same one.
    const own = this.agreementBytes(where.epochId);
    if (!own.ok) return own;
    const statements = [splitSignedAgreement(own.bytes)];
    // THE SAME PEERS THE CONTRIBUTIONS CAME FROM. Measured: a run handed the
    // committee's census peers exchanged both contributions and then asked
    // nobody for their agreement - "1 of the committee's 2 signer nodes have said which
    // contributions they combined" - because this read the daemon-wide list.
    // each peer asked side by side and bounded (kanban #2541)
    const answers = await Promise.allSettled(peers.map((peer) =>
      askPeer(this.fetcher, `${peer.replace(/(?<!\/)\/+$/, '')}/dkg-agreement?epoch=${toHex(where.epochId)}`)));
    for (const a of answers) {
      try {
        if (a.status !== 'fulfilled' || !a.value.ok) continue;
        statements.push(splitSignedAgreement(a.value.bytes));
      } catch { /* a signer node that does not answer is waited for, by name */ }
    }
    const agreed = agreementHolds({
      epochId: where.epochId, signerNodes: held.signerNodes, statements,
      verify: (sig, digest, key) => {
        const k = `${toHex(sig)}:${toHex(digest)}:${toHex(key)}`;
        const was = this.verifiedKept.get(k);
        return was !== undefined ? was : Dkg.keep(this.verifiedKept, k, schnorr.verify(sig, digest, key), 4096);
      },
    });
    if (!agreed.ok) return { ok: false, why: agreed.why, agreeing: statements.length };   // kanban #4054: progress for runAgainIn

    this.round.putEpoch({
      epochId: where.epochId, signerNodes: held.signerNodes,
      share: scalarTo32(combined.share), signerNodeNo: combined.signerNode,
      groupPubkey: combined.groupPublicKey, negated: combined.negated,
    });
    return {
      ok: true, signerNode: combined.signerNode,
      groupPublicKey: combined.groupPublicKey, negated: combined.negated,
    };
  }

  /**
   * WHICH CONTRIBUTIONS THIS SIGNER NODE COMBINED FOR AN EPOCH, SIGNED BY ITS OWN KEY.
   * Only once it holds one from every signer node: before that it has combined nothing
   * and says so rather than signing a partial set.
   */
  agreementBytes(epochIdBytes) {
    const held = this.round.epoch(epochIdBytes);
    if (!held) return { ok: false, why: 'this node has dealt nothing for that committee' };
    // kanban #4056 (ruling #4055): a round committee's key is agreed by numbered attempts (GET /dkg-attempts); no set is signed on an ask
    if (this.qualifiedEpoch(epochIdBytes, held))
      return { ok: false, why: 'this node agrees its claim key by numbered attempts (kanban #4056) and signs no set on an ask: GET /dkg-attempts' };
    const stored = this.dealsOf(epochIdBytes);
    if (stored.length !== held.signerNodes.length)
      return { ok: false, why: `this node holds ${stored.length} of the committee's ${held.signerNodes.length} contributions and has combined nothing yet` };
    const kk = this.keptKeyOf(epochIdBytes, stored);
    const was = this.agreementKept.get(kk);
    if (was) return was;
    const agreement = {
      epochId: epochIdBytes, signerNode: this.round.pubkey,
      held: contributionSetOf(stored.map((r) => decodeContribution(r.bytes))),
    };
    const body = encodeAgreement(agreement);
    const signature = schnorr.sign(agreementId(agreement), this.round.identity.secret);
    const bytes = new Uint8Array(body.length + signature.length);
    bytes.set(body, 0); bytes.set(signature, body.length);
    return Dkg.keep(this.agreementKept, kk, { ok: true, bytes });
  }

  /**
   * EVERY SIGNER NODE'S PUBLIC SHARE OF THE COMMITTEE'S KEY, from the commitments this
   * signer node stored - public data every signer node holds - so a payout can check one
   * signer's share against what that signer must have. Y_j is the sum, over
   * every dealer's polynomial, of A_k * j^k; negated with the key when the key
   * came out odd, as the secret shares were.
   */
  publicSharesFor(signerNodes, opts = {}) {
    const where = this.epochFor(signerNodes, { served: true, ...opts });   // kanban #4450: the key it serves, or the one named
    if (!where.ok) return where;
    const held = this.round.epoch(where.epochId);
    if (!held || !held.share) return { ok: false, why: 'this node holds no share of that committee\'s key yet' };
    // ONLY THE QUALIFIED SET'S DEALINGS make the key (kanban #4051): a left-out member's dealing, held or not, is in no share
    const q = this.qualifiedDealers(where.epochId, held);
    const contributions = this.round.contributionsOf(where.epochId).map((r) => decodeContribution(r.bytes))   // every row: a key made by older code may rest on a deal that is none now (kanban #7596)
      .filter((c) => !q || q.has(toHex(c.from)));
    const shares = new Map();
    for (let j = 1; j <= held.signerNodes.length; j++) {
      const terms = [];
      for (const c of contributions) {
        let x = 1n;
        for (const A of c.commitments) { terms.push({ point: A, coefficient: x }); x = (x * BigInt(j)) % FIELD; }
      }
      let P = this.curve.combinePoints(terms);
      if (isZeroPoint(P)) continue;   // its shares cancel: that member has no share (combineShares), so its id has no public one and no word under it stands
      if (held.negated) P = this.curve.combinePoints([{ point: P, coefficient: FIELD - 1n }]);
      shares.set(String(j), P);
    }
    return { ok: true, shares };
  }

  /** Whether a round of version 40 or later runs this epoch here: its attempts count signed deals only (ruling #4433). */
  signedDealsOnly(epochIdBytes) { return (this.timing.get(toHex(epochIdBytes)) || {}).signedDealsOnly === true; }

  /**
   * WHETHER THE UNSIGNED DEAL KEPT OF A DEALER GIVES WAY TO ITS SIGNED ONE (kanban #7583, model spec/tla/claim-key-deals): from version 40 on it
   * counts for nothing, so it keeps no signed deal out. It stays where this node's word or share may rest on it: the key is made, the key
   * takes the whole committee's deals (no attempts), or this node proposed or signed a set that names it (in a round below 40).
   */
  copyGivesWay(epochIdBytes, copy) {
    const held = this.round.epoch(epochIdBytes);
    const c = decodeContribution(copy.bytes);
    if (!held.share && !Dkg.isWhole(c, held)) return true;   // kanban #7596: no deal, kept by older code
    if (!this.signedDealsOnly(epochIdBytes) || held.share || !this.qualifiedEpoch(epochIdBytes, held)) return false;
    const copyId = toHex(contributionId(c));
    return !['proposal', 'seen'].some((kind) => this.round.dkgAttemptsOfKind(epochIdBytes, kind)
      .some((r) => decodeAttemptMessage(r.text).q.some((h) => toHex(h.id) === copyId)));
  }

  /** Whether this node holds two different signed deals of `dealerHex` for an epoch (ruling #4353 4): that dealer is in no Q. */
  dealerEquivocated(epochIdBytes, dealerHex) {
    return typeof this.round.dkgAttempt === 'function' && this.round.dkgAttempt(epochIdBytes, `dealeq-${dealerHex}`, 0) !== null;
  }

  /** Whether a proven complaint against `dealerHex` is kept here (#6273, ruling 22072): that dealer is in no Q. Rows `dealbad-` of older code hold no proof and count nowhere. */
  dealerComplained(epochIdBytes, dealerHex) {
    return typeof this.round.dkgAttempt === 'function' && this.round.dkgAttempt(epochIdBytes, `dealcrook-${dealerHex}`, 0) !== null;
  }

  /** The complaint rows of an epoch: { dealer (hex), rec: { deal, sig, proof, complaint }, atMs: when it was kept here }. */
  complaintsOf(epochIdBytes) {
    const out = [];
    for (const r of typeof this.round.dkgAttemptsOfKind === 'function' ? this.round.dkgAttemptsOfKind(epochIdBytes, 'dealcrook-') : [])
      try { out.push({ dealer: r.kind.slice(10), rec: JSON.parse(r.text), atMs: r.atMs }); } catch { /* skipped */ }
    return out;
  }

  /** Every key epoch this node has a row of, of the committee an epoch id belongs to: [{ keyEpoch, epochId }], epoch 0 first. Unlike keyEpochsOf also those of slots that are over. */
  committeeEpochs(epochIdBytes) {
    const row = typeof this.round.keyEpochRow === 'function' ? this.round.keyEpochRow(epochIdBytes) : null, base = row ? row.baseId : epochIdBytes;
    return [{ keyEpoch: 0, epochId: base }, ...(typeof this.round.keyEpochRows === 'function' ? this.round.keyEpochRows(base).filter((r) => r.keyEpoch > 0) : [])];
  }

  /** The dealers (hex) in no Q of an epoch: two signed deals in it, or a proven complaint in any key epoch of its committee (ruling 22120): one proven once is in no later key. */
  knownBad(epochIdBytes) {
    return new Set([...this.equivocatingDealers(epochIdBytes), ...this.committeeEpochs(epochIdBytes).flatMap((e) => this.complaintsOf(e.epochId)).map((x) => x.dealer)]);
  }

  /**
   * WHEN THE KEY OF AN EPOCH WAS RETIRED HERE (#6273, ruling 22120), ms, or null: this node holds its share and a dealer of its Q is proven, by a
   * complaint kept here since then, to have dealt a bad share. Two signed deals alone retire nothing. The key goes on signing for its rounds.
   */
  retiredAt(epochIdBytes) {
    const crooked = this.complaintsOf(epochIdBytes);
    const held = crooked.length ? this.round.epoch(epochIdBytes) : null;
    const q = held && held.share ? this.qualifiedDealers(epochIdBytes, held) : null;
    const at = q ? crooked.filter((x) => q.has(x.dealer)).map((x) => x.atMs) : [];
    return at.length ? Math.min(...at) : null;
  }

  /** Whether the key of a DKG epoch id, or the one served for a committee's signer nodes, is retired here. */
  retired(of) {
    const where = Array.isArray(of) ? this.epochFor(of, { served: true }) : { ok: true, epochId: of };
    return where.ok && this.retiredAt(where.epochId) !== null;
  }

  /**
   * A ROUND KEEPS THE KEY IT OPENED WITH (#6273, ruling 22263): for a round of these signer nodes whose entries opened at `openMs`, { claimPk } when the
   * key served then was retired only later - with or without a lock in it, also once a newer key is served; { retired: true } when it opened after the
   * served key was retired, and takes no stake on it; {} in every other case, the served key as ever. Never a change of key inside an open round:
   * seats decide it one by one, and would end on two keys.
   */
  keyAtOpening(signerNodes, openMs) {
    const w = this.epochFor(signerNodes, { served: true });
    if (!w.ok) return {};
    const formedAt = (id) => { const f = this.round.newestDkgAttemptRow(id, 'formed'); return f ? f.atMs : Infinity; };
    const all = this.committeeEpochs(w.baseId).sort((a, b) => a.keyEpoch - b.keyEpoch);
    let retired = false;
    for (const e of all) {
      const at = this.retiredAt(e.epochId);
      if (at === null) continue;
      if (openMs <= at && !all.some((x) => x.keyEpoch > e.keyEpoch && formedAt(x.epochId) <= at)) return { claimPk: this.round.epoch(e.epochId).groupPubkey };
      retired = e.keyEpoch === w.keyEpoch;
    }
    return retired ? { retired } : {};
  }

  /**
   * TELL THE COMMITTEE'S PEERS THE PROVEN COMPLAINTS KEPT HERE (#6273, ruling 22120): of the key this node serves and of later epochs; of every one
   * while it holds no share. A peer is told once its answer carries that dealer's complaint (older code answers 200 and reads nothing), and
   * is asked again at most once in PASS_ON_EVERY_MS. No complaint: no request. Called by run, and by whoever watches a formed key. Answers the posts made.
   */
  async passOn(signerNodes, peers = this.peers) {
    const w = this.epochFor(signerNodes, { served: true });
    if (!w.ok) return 0;
    const served = this.round.epoch(w.epochId), from = served && served.share ? w.keyEpoch : 0, asks = [];
    for (const { epochId } of this.committeeEpochs(w.baseId).filter((e) => e.keyEpoch >= from)) {
      const known = this.complaintsOf(epochId), id = toHex(epochId);
      for (const peer of known.length ? peers : []) {
        const was = this.passed.get(`${id}|${peer}`) || Dkg.keep(this.passed, `${id}|${peer}`, { told: new Set(), atMs: -Infinity }, 4096);
        const open = known.filter((x) => !was.told.has(x.dealer));
        if (!open.length || this.now() - was.atMs < PASS_ON_EVERY_MS) continue;
        was.atMs = this.now();
        const body = encodeBundle({ from: this.round.pubkey, messages: [], complaints: open.map((x) => x.rec) });
        asks.push({ peer, ask: (async () => {
          const r = await this.askOf(peer, `${peer.replace(/(?<!\/)\/+$/, '')}/dkg-attempts?epoch=${id}`, { method: 'POST', body });
          if (r.ok) for (const rec of decodeBundle(r.text()).complaints) was.told.add(toHex(decodeContribution(new Uint8Array(Buffer.from(rec.deal, 'base64'))).from));
        })() });
      }
    }
    if (asks.length) await this.answersOf(asks, { take: () => {} });
    return asks.length;
  }

  /** Whether this node, with no share of an epoch that is over for it, reads its peers' bundles now: once a start, again only while too few answered. */
  lateReadDue(id) { const was = this.lateRead.get(id); return !was || (!was.done && this.now() - was.atMs >= LATE_READ_EVERY_MS); }

  /** This node's complaint of a signed deal, `proof` (hex) holding for it: it proves itself like anyone else's before it is kept. */
  async complainOf(c, sigBytes, proof) {
    try {
      const mine = c.shares.find((s) => same(s.signerNodePubkey, this.round.pubkey));
      if (!mine || !this.random) return null;
      const made = makeCensusComplaint({ deal: { runId: c.epochId, from: c.from, ephemeralPubkey: c.ephemeralPubkey }, x: mine.signerNode,
        secret: this.round.identity.secret, nonce: (scalarFrom32(this.random(32)) % (FIELD - 1n)) + 1n, curve: this.curve });
      return await this.hearComplaint(c.epochId, { deal: Buffer.from(encodeContribution(c)).toString('base64'), sig: toHex(sigBytes), proof, complaint: toHex(encodeCensusComplaint(made)) });
    } catch { return null; }
  }

  /**
   * A COMPLAINT, this node's own or one a peer serves (#6273, ruling 22072). It counts only for a deal its dealer signed and proved to know the
   * ephemeral secret of; a record without that proof is kept nowhere and handed on to nobody. Answers the dealer (hex) it proves bad, or null.
   */
  async hearComplaint(epochIdBytes, rec) {
    if (!rec || ![rec.deal, rec.sig, rec.proof, rec.complaint].every((x) => typeof x === 'string') || rec.deal.length > (1 << 16) || rec.complaint.length > 512) return null;
    const id = toHex(epochIdBytes), seenKey = createHash('sha256').update([id, rec.deal, rec.sig, rec.proof, rec.complaint].join(':')).digest('hex');
    if (this.complaintsSeen.has(seenKey)) return this.complaintsSeen.get(seenKey);
    const answer = (v) => Dkg.keep(this.complaintsSeen, seenKey, v, 4096);
    const held = this.round.epoch(epochIdBytes);
    if (!held || !held.mine) return null;       // not judged: this node may open the epoch later
    try {
      const c = decodeContribution(new Uint8Array(Buffer.from(rec.deal, 'base64'))), k = decodeCensusComplaint(fromHex(rec.complaint)), dealerHex = toHex(c.from);
      if (toHex(c.epochId) !== id || toHex(k.runId) !== id || !same(k.dealer, c.from) || same(k.node, c.from)) return answer(null);
      if (this.dealerComplained(epochIdBytes, dealerHex)) return dealerHex;
      if (!held.signerNodes.some((m) => same(m, c.from)) || !Dkg.isWhole(c, held)) return answer(null);
      const share = c.shares.find((s) => s.signerNode === k.x);
      if (!share || !same(share.signerNodePubkey, k.node)) return answer(null);
      if (!schnorr.verify(fromHex(rec.sig), dealDigest(c.epochId, encodeContribution(c)), c.from)) return answer(null);
      const proof = this.provenBy(c, rec.proof);
      if (!proof || !this.valuesHold(c).ok) return answer(null);
      const sealed = c.shares.map((s) => ({ x: s.signerNode, bytes: s.sealed }));   // whole: share i + 1 stands at place i
      const proven = await censusComplaintHolds({ complaint: k, deal: { runId: c.epochId, from: c.from, ephemeralPubkey: c.ephemeralPubkey, commitments: c.commitments, sealed },
        holders: [{ key: toHex(k.node), ids: [k.x] }], curve: this.curve });
      if (!proven.ok) return answer(null);
      this.keepAttempt(epochIdBytes, `dealcrook-${dealerHex}`, 0, JSON.stringify({ deal: rec.deal, sig: rec.sig, proof, complaint: rec.complaint }));
      this.bundleKept.delete(id);
      console.log(`[claim-key] ${id.slice(0, 16)}: ${toHex(k.node).slice(0, 16)} proved dealer ${dealerHex.slice(0, 16)}'s signed deal bad (${proven.why}) - it is in no Q of this committee (#6273)`);
      return answer(dealerHex);
    } catch { return answer(null); }
  }

  /** What this node can show against the dealer of `bytes`, as a bundle's text: its complaint, or both of its signed deals. Null: nothing. */
  evidenceOf(bytes) {
    try {
      const c = decodeContribution(bytes), dealerHex = toHex(c.from);
      const text = this.round.dkgAttempt(c.epochId, `dealcrook-${dealerHex}`, 0);
      if (text) return encodeBundle({ from: this.round.pubkey, messages: [], complaints: [JSON.parse(text)] });
      const pair = this.round.dkgAttempt(c.epochId, `dealeq-${dealerHex}`, 0);
      if (!pair) return null;
      const two = JSON.parse(pair).map((x) => ({ bytes: new Uint8Array(Buffer.from(x.bytes, 'base64')), sig: x.sig }));
      return encodeBundle({ from: this.round.pubkey, messages: [], dealings: two.map((x) => x.bytes), dealSigs: two.map((x) => x.sig), dealProofs: two.map((x) => this.dealProofHex(decodeContribution(x.bytes))) });
    } catch { return null; }
  }

  /** Read a peer's evidence (evidenceOf) into this node's store: every part proves itself here or counts for nothing. */
  async hearEvidence(epochIdBytes, text, { complaints = 1, deals = 2 } = {}) {
    let b; try { b = decodeBundle(text); } catch { return; }
    for (const rec of b.complaints.slice(0, complaints)) await this.hearComplaint(epochIdBytes, rec);
    for (const [i, d] of b.dealings.slice(0, deals).entries())
      try { if (b.dealSigs[i] && same(decodeContribution(d).epochId, epochIdBytes)) await this.take(d, { sig: b.dealSigs[i], proof: b.dealProofs[i] }); } catch { /* skipped */ }
  }

  /** What this node remembers of a committee's peers for an epoch (peersDone). `opened`: deal id -> the peers (url) that said they opened that
   *  deal; `asks`: the asks of settle, one per peer, deal and attempt; `hearing`: the evidence being read now, whoever sent it. */
  peersOf(id) {
    return this.peersDone.get(id) || Dkg.keep(this.peersDone, id, { told: new Set(), got: new Set(), opened: new Map(), asks: new Map(), hearing: new Set() }, 4096);
  }

  /** Show `peer` a signed deal { dealId, bytes, sg, pf }: whether it opened it and what it has against the dealer are kept whenever the answer comes. */
  async showDeal(done, epochIdBytes, peer, { dealId, bytes, sg, pf }, ms = DKG_ASK_MS) {
    const said = await this.tell(peer, toHex(epochIdBytes), bytes, sg, pf, ms);
    if (said.opened) { if (!done.opened.has(dealId)) done.opened.set(dealId, new Set()); done.opened.get(dealId).add(peer); }
    if (said.evidence) await this.hearing(done, this.hearEvidence(epochIdBytes, said.evidence));
    return said;
  }

  /** Evidence being read: a proposal or a SIGN waits until it is (settle). */
  async hearing(done, reading) {
    const r = reading.catch(() => {});
    done.hearing.add(r);
    try { await r; } finally { done.hearing.delete(r); }
  }

  /**
   * EVERY OTHER MEMBER HAS SEEN A DEAL BEFORE THIS NODE PROPOSES OR SIGNS A KEY WITH IT (#6273, ruling 22072). A deal is settled when every member
   * but its dealer said that it opened it; one that is not goes to the members not known to have opened it, all at once. This waits until each
   * of them answered (opened, a complaint, a second deal, or no connection), at most settleMs; their evidence is heard before it returns, and
   * the caller reads knownBad again in the step that writes. A member is asked once per deal and attempt; a silent one (askOf) is
   * asked and not waited for, until it answers anything. A run's own relay of the deal still open to it (#7820) is that ask, its settleMs counted from
   * when it was sent - unless the member answered something else since and settleMs are over: then the relay is lost, and it is asked again. False: this node does not know its peers yet (no run since its start), so it cannot say.
   */
  async settle(epochIdBytes, deals, attempt) {
    const id = toHex(epochIdBytes), done = this.peersDone.get(id), asks = [];
    for (const c of deals) {
      const dealer = toHex(c.from);
      if (same(c.from, this.round.pubkey)) continue;
      const sig = this.dealSigHex(epochIdBytes, dealer);
      if (!sig) continue;                 // an unsigned deal proves nothing about its dealer: nobody can show it bad
      if (!done || !done.peers) return false;
      const dealId = toHex(contributionId(c)), opened = done.opened.get(dealId);
      let bytes = null;
      for (const peer of done.peers) {
        if ((opened && opened.has(peer)) || this.peerKeys.get(peer.replace(/(?<!\/)\/+$/, '')) === dealer) continue;
        const pf = this.dealProofHex(c), waited = !this.silentFor(peer, this.settleMs);
        const relay = this.asking.get(`${id}|${relayName(dealId, pf)}|${peer}`);
        if (relay) {
          const left = relay.at + this.settleMs - this.now();
          if (left > 0 && waited) asks.push(atMost(relay.ask, left));
          if (left > 0 || !this.heardSince(peer, relay.at)) continue;
        }
        const key = `${peer}|${dealId}|${attempt}`;
        let ask = done.asks.get(key);
        if (!ask) {
          bytes = bytes || encodeContribution(c);
          ask = { over: false };
          ask.said = this.showDeal(done, epochIdBytes, peer, { dealId, bytes, sg: sig, pf }, this.settleMs).catch(() => {}).finally(() => { ask.over = true; });
          Dkg.keep(done.asks, key, ask, 1024);
        }
        if (waited && !ask.over) asks.push(ask.said);
      }
    }
    await Promise.all(asks);
    if (done) await Promise.all(done.hearing);
    return true;
  }

  /** The dealers (hex) proven to have dealt two signed deals for an epoch (ruling #4353 4). */
  equivocatingDealers(epochIdBytes) { return typeof this.round.dkgAttemptsOfKind === 'function' ? new Set(this.round.dkgAttemptsOfKind(epochIdBytes, 'dealeq-').map((r) => r.kind.slice(7))) : new Set(); }

  /**
   * The dealer's signature (hex) of the deal this node keeps for `dealerHex`, or null (unsigned). This node's own deal is signed here, with
   * its identity key (ruling #4353 1).
   */
  dealSigHex(epochIdBytes, dealerHex) {
    if (dealerHex === toHex(this.round.pubkey)) {
      const held = this.round.epoch(epochIdBytes);
      if (!held || !held.mine) return null;
      return toHex(signOnce(dealDigest(epochIdBytes, new Uint8Array(held.mine)), this.round.identity.secret));   // kanban #4890: once, not per ask
    }
    const row = this.round.dkgAttempt(epochIdBytes, `dealsig-${dealerHex}`, 0);
    try { return row === null ? null : JSON.parse(row).sig; } catch { return null; }
  }

  /** When this node first held `dealerHex`'s SIGNED deal for an epoch (its own clock, ms), or null (ruling #4353 3: "held at D"). */
  signedDealAt(epochIdBytes, dealerHex) {
    const row = this.round.dkgAttempt(epochIdBytes, `dealsig-${dealerHex}`, 0);
    try { return row === null ? null : Number(JSON.parse(row).at); } catch { return null; }
  }

  /** kanban #4455 (1): whether this claim-key epoch FAILED here (no key after its attempts or STALL_AFTER_MS) - written once, never undone. */
  epochFailed(epochIdBytes) {
    if (this.round.dkgAttempt(epochIdBytes, 'failed', 0) === null) return false;
    const held = this.round.epoch(epochIdBytes);
    return !(held && held.share);   // #6273: a share read late from the key the others made
  }
  /** kanban #4455 (2): the members (hex) whose SIGN of an attempt of this epoch this node held (kept rows part-<key>). */
  partOf(epochIdBytes) {
    if (typeof this.round.dkgAttemptsOfKind !== 'function') return [];
    return this.round.dkgAttemptsOfKind(epochIdBytes, 'part-').map((r) => r.kind.slice(5));
  }
  /**
   * kanban #4455 (2): A FAILED EPOCH OF A COMMITTEE AND WHO DID NOT TAKE PART IN IT, at this seat: { ok, keyEpoch, epochId, baseId, absent
   * [hex], failedAtMs } - "did not take part" = no signed deal and no SIGN from that member in any attempt of the epoch this seat held. The
   * newest key epoch this node opened or joined (or `keyEpoch`); ok false while it has not failed (or a share of it is held).
   */
  stalledOf(signerNodes, { keyEpoch = null } = {}) {
    const w = this.epochFor(signerNodes, Number.isInteger(keyEpoch) ? { keyEpoch } : {});
    if (!w.ok) return w;
    const text = this.round.dkgAttempt(w.epochId, 'failed', 0);
    if (text === null) return { ok: false, why: 'that claim-key epoch has not failed here' };
    const held = this.round.epoch(w.epochId);
    if (held && held.share) return { ok: false, why: 'this node holds a share of that epoch\'s key' };
    const me = toHex(this.round.pubkey);
    const took = new Set([me, ...this.partOf(w.epochId)]);
    for (const r of this.dealsOf(w.epochId)) { const d = toHex(r.dealer); if (this.dealSigHex(w.epochId, d) !== null) took.add(d); }
    let failedAtMs = null; try { failedAtMs = Number(JSON.parse(text).atMs); } catch { failedAtMs = null; }
    const absent = signerNodes.map(toHex).filter((k) => !took.has(k)).sort();
    return { ok: true, keyEpoch: w.keyEpoch, epochId: w.epochId, baseId: w.baseId, absent, failedAtMs };
  }

  /**
   * kanban #4470 (ruling 13636 (ii)): THE HOLDERS OF THE KEY THIS NODE SERVES for a committee - the qualified set Q its share was kept from
   * (hex, sorted) - with its key epoch and when this node kept its share. { ok, keyEpoch, holders, formedAtMs } or { ok: false, why }.
   */
  holdersOf(signerNodes) {
    const w = this.epochFor(signerNodes, { served: true });
    if (!w.ok) return w;
    const held = this.round.epoch(w.epochId);
    if (!held || !held.share) return { ok: false, why: 'this node holds no share of that committee\'s key' };
    const q = this.qualifiedDealers(w.epochId, held);
    const members = new Set(signerNodes.map(toHex));
    const holders = (q ? [...q] : [...members]).filter((k) => members.has(k)).sort();
    return { ok: true, keyEpoch: w.keyEpoch, holders, formedAtMs: this.formedAtMs(signerNodes) };
  }

  /** Keep one of this node's attempt rows (dkg_attempts, written once) and drop the epoch's kept GET /dkg-attempts answer (kanban #4082). */
  keepAttempt(epochIdBytes, kind, k, text) {
    const kept = this.round.keepDkgAttempt(epochIdBytes, kind, k, text);
    this.bundleKept.delete(toHex(epochIdBytes));
    return kept;
  }

  /**
   * THE SEATING CLOSE AN EPOCH'S ATTEMPT CLOCK COUNTS FROM, KEPT ON DISK (kanban #4082), or null. Found live 2026-12-04: the clock (D =
   * seating close + 30 s) lived only in memory, taken from whichever round a run was for since the process started. A seat restarted
   * 8 min after its committee dealt (b1, the 12-03 roll) took a round 9 h later: its attempt 0 came when its peers were at attempt 1,648,
   * each side abandoning what the other proposed, and no key formed for that committee all night. Now the first seating close a run
   * names is written once with the epoch, and every later run - after a restart too, or for another round of the committee - counts from it.
   */
  seatingCloseOf(epochIdBytes) {
    // kanban #4450: a key epoch past the first counts from the clock it was opened with (claim_key_epochs), not from a round's
    if (typeof this.round.keyEpochRow === 'function') { const r = this.round.keyEpochRow(epochIdBytes); if (r) return r.seatingCloseMs; }
    let text = this.round.dkgAttempt(epochIdBytes, 'clock', 0);
    const tm = this.timing.get(toHex(epochIdBytes)) || {};
    if (text === null && Number.isFinite(tm.seatingCloseMs)) text = this.keepAttempt(epochIdBytes, 'clock', 0, String(tm.seatingCloseMs));
    const v = text === null ? NaN : Number(text);
    return Number.isFinite(v) ? v : null;
  }

  /** Whether this is a key epoch past the first (kanban #4450): its D is its slot's start + 30 s at every member, whenever it opened or joined it. */
  slotEpoch(epochIdBytes) { return typeof this.round.keyEpochRow === 'function' && !!this.round.keyEpochRow(epochIdBytes); }

  /** Whether an epoch's key forms among its qualified set (kanban #4051): a round committee's, on a `qualified` Dkg, threshold over half. */
  qualifiedEpoch(epochIdBytes, held) {
    if (!this.qualified || !held || !held.mine) return false;
    if (!this.isKeyEpochOf(held.signerNodes, epochIdBytes)) return false;   // kanban #4450: a later key epoch of the committee too
    let t;
    try { t = decodeContribution(held.mine).commitments.length; } catch { return false; }
    // TWO SETS CAN NEVER BOTH GATHER t SIGNATURES only when t is over half of S: each seat signs one set
    return 2 * t > held.signerNodes.length;
  }

  pastDeadline(idHex) {
    const at = this.started.get(idHex);
    return at !== undefined && this.now() >= at + this.deadlineMs;
  }

  /** The dealers (hex) of the set this node signed for a qualified epoch, or null (no set, or not such an epoch). */
  qualifiedDealers(epochIdBytes, held = this.round.epoch(epochIdBytes)) {
    if (!this.qualifiedEpoch(epochIdBytes, held)) return null;
    // kanban #4056: the Q of the attempt the share was kept from
    const formed = this.round.newestDkgAttemptRow(epochIdBytes, 'formed');
    if (formed) { try { return new Set(JSON.parse(formed.text).q); } catch { return null; } }
    const kept = this.round.dkgSignedSet(epochIdBytes);
    if (!kept) return null;
    try { return new Set(splitSignedAgreement(kept).agreement.held.map((h) => toHex(h.dealer))); } catch { return null; }
  }

  /** The DKG deadline D of a committee's key on this node's clock (ms, kanban #4056), or null before its first run or for a key not agreed by attempts. */
  deadlineAt(signerNodes, opts = {}) {
    const where = this.epochFor(signerNodes, opts);
    if (!where.ok) return null;
    return this.deadlineOfId(where.epochId);
  }

  /** D of one epoch by its id (kanban #4450: a key epoch's own, not whichever epoch its committee's signer nodes name now). */
  deadlineOfId(epochIdBytes, held = this.round.epoch(epochIdBytes)) {
    const id = toHex(epochIdBytes);
    if (!this.qualifiedEpoch(epochIdBytes, held)) return null;
    const startText = this.round.dkgAttempt(epochIdBytes, 'start', 0);
    const start = startText !== null ? Number(startText) : this.started.get(id);
    if (!Number.isFinite(start)) return null;
    const sc = this.seatingCloseOf(epochIdBytes);
    if (sc !== null && this.slotEpoch(epochIdBytes)) return sc + DKG_DEADLINE_AFTER_SEATING_MS;   // kanban #6202: as finishAttempts
    return Math.max(sc !== null ? sc + DKG_DEADLINE_AFTER_SEATING_MS : start + this.deadlineMs, start);
  }

  /** When this node kept its share of a committee's key from an attempt (ms, kanban #4056), or null (no share, or one made otherwise). */
  formedAtMs(signerNodes, opts = {}) {
    const where = this.epochFor(signerNodes, { served: true, ...opts });   // kanban #4450: the key it serves, or the one named
    if (!where.ok) return null;
    const formed = this.round.newestDkgAttemptRow(where.epochId, 'formed');
    return formed ? formed.atMs : null;
  }

  /**
   * WHEN THE ATTEMPT THIS NODE'S KEY FORMED IN ENDED (kanban #4095, ruling #4440 3): D + attemptStartMs(k + 1), k from the kept 'formed' row,
   * D = the seating close kept with the epoch + 30 s - the same at every seat, whenever and after however many restarts it kept its share.
   * null: no share from an attempt (a key made otherwise), or no clock known.
   */
  formedWindowEndMs(signerNodes, opts = {}) {
    const where = this.epochFor(signerNodes, { served: true, ...opts });   // kanban #4450: the key it serves, or the one named
    if (!where.ok) return null;
    const formed = this.round.newestDkgAttemptRow(where.epochId, 'formed');
    if (!formed) return null;
    let k = formed.k;
    try { const j = JSON.parse(formed.text); if (Number.isInteger(j.k)) k = j.k; } catch { /* the row's own k */ }
    if (!Number.isInteger(k) || k < 0) return null;
    const sc = this.seatingCloseOf(where.epochId);
    const D = sc !== null ? sc + DKG_DEADLINE_AFTER_SEATING_MS : this.deadlineAt(signerNodes, { keyEpoch: where.keyEpoch });
    return Number.isFinite(D) ? D + attemptStartMs(k + 1, this.windowMs) : null;
  }

  /**
   * WHO MADE THE KEY THIS NODE HOLDS (kanban #4051): `qualified` the members of Q, `leftOut` the seated members outside it - they hold no share
   * of the claim key and earn no settlement share of the round's fee. null while this node holds no share, or for a key every member made.
   */
  qualifiedFor(signerNodes, opts = {}) {
    const where = this.epochFor(signerNodes, { served: true, ...opts });   // kanban #4450: the key it serves, or the one named
    if (!where.ok) return null;
    const held = this.round.epoch(where.epochId);
    if (!held || !held.share) return null;
    const q = this.qualifiedDealers(where.epochId, held);
    if (!q) return null;
    const leftOut = held.signerNodes.filter((k) => !q.has(toHex(k)));
    if (!leftOut.length) return null;
    return { qualified: held.signerNodes.filter((k) => q.has(toHex(k))), leftOut };
  }

  /** Sign `contributions`' set as THE set of an epoch, once: the set kept first is answered (kanban #4051). */
  signSet(epochIdBytes, contributions) {
    const agreement = { epochId: epochIdBytes, signerNode: this.round.pubkey, held: contributionSetOf(contributions) };
    const body = encodeAgreement(agreement);
    const signature = schnorr.sign(agreementId(agreement), this.round.identity.secret);
    const bytes = new Uint8Array(body.length + signature.length);
    bytes.set(body, 0); bytes.set(signature, body.length);
    return this.round.keepDkgSignedSet(epochIdBytes, bytes);
  }

  /**
   * THIS NODE'S SHARE CONFIRMATION (kanban #4051): the set of dealings it holds - each opened to its own share when it was taken - signed under
   * the confirmation tag, which is never counted as a signed set. Only once its own dealing is among them.
   */
  confirmationBytes(epochIdBytes) {
    const held = this.round.epoch(epochIdBytes);
    if (!held || !held.mine) return { ok: false, why: 'this node has dealt nothing for that committee' };
    const stored = this.dealsOf(epochIdBytes);
    if (!stored.some((r) => same(r.dealer, this.round.pubkey))) return { ok: false, why: 'this node holds not even its own dealing' };
    const kk = `confirm:${this.keptKeyOf(epochIdBytes, stored)}`;
    const was = this.agreementKept.get(kk);
    if (was) return was;
    const agreement = { epochId: epochIdBytes, signerNode: this.round.pubkey, held: contributionSetOf(stored.map((r) => decodeContribution(r.bytes))) };
    const body = encodeAgreement(agreement);
    const signature = schnorr.sign(confirmationId(agreement), this.round.identity.secret);
    const bytes = new Uint8Array(body.length + signature.length);
    bytes.set(body, 0); bytes.set(signature, body.length);
    return Dkg.keep(this.agreementKept, kk, { ok: true, bytes });
  }

  /** An epoch's attempt checks, made the most recently run; epochs idle too long, or past the bounds, dropped whole (kanban #4067). */
  attemptChecksOf(id) {
    const now = Date.now();              // memory kept, by the host's clock (a test's moved clock is no reason to drop it)
    let e = this.attemptChecks.get(id);
    if (e) this.attemptChecks.delete(id);
    else e = { seen: new Map(), at: now };
    e.at = now;
    this.attemptChecks.set(id, e);
    for (const [k, x] of this.attemptChecks) {
      if (k === id) break;
      const over = this.attemptChecks.size > ATTEMPT_CHECK_EPOCHS || this.attemptChecksHeld > ATTEMPT_CHECKS_MOST;
      if (!over && now - x.at < ATTEMPT_CHECKS_IDLE_MS) break;
      this.dropAttemptChecks(k);
    }
    return e;
  }

  dropAttemptChecks(id) {
    const e = this.attemptChecks.get(id);
    if (!e) return;
    this.attemptChecksHeld -= e.seen.size;
    this.attemptChecks.delete(id);
  }

  /** One signature check of an attempt message, kept in its epoch's checks (`checks`, attemptChecksOf) by the exact bytes checked. */
  verifyKept(sig, digest, key, checks = null) {
    const k = createHash('sha256').update(sig).update(digest).update(key).digest('base64');
    const seen = checks ? checks.seen : this.verifiedKept;
    const was = seen.get(k);
    if (was !== undefined) return was;
    let good = false;
    try { good = schnorr.verify(sig, digest, key); } catch { good = false; }
    if (!checks) return Dkg.keep(this.verifiedKept, k, good, 4096);
    if (seen.size < ATTEMPT_CHECKS_PER_EPOCH) { seen.set(k, good); this.attemptChecksHeld++; }
    return good;
  }

  /**
   * A PROPOSAL'S ABANDON PROOF CHECKED A SLICE AT A TIME (kanban #4067): a proposal of attempt k carries up to |S| - t + 1 ABANDONs of every
   * earlier attempt, each a signature proposalValid checks in one stretch. Only for a proposal by its attempt's proposer whose own signature
   * holds (proposalValid checks nothing more of any other), and only the ABANDONs proposalValid would check; their answers kept, so its own
   * check then finds them.
   */
  async warmProof(p, { epochIdBytes, S, members, verify, slice, t }) {
    if (!p || p.kind !== 'proposal' || !Array.isArray(p.abandons) || !p.abandons.length) return;
    // ONLY A PROOF proposalValid COULD TAKE IS WARMED (kanban #4253, audit #4138 q92-seat-gossip-2): one member's push of its own signed proposal
    // padded with 4,000 junk ABANDONs cost an honest seat 4,000 signature checks here before proposalValid refused it on its count. Its cheap
    // checks come first now: no more ABANDONs than the proof needs, each of attempt k - 1
    if (p.abandons.length > (p.k === 0 ? 0 : abandonsNeeded(S.length, t)) || p.abandons.some((a) => !a || a.k !== p.k - 1)) return;
    if (toHex(p.epochId) !== toHex(epochIdBytes) || toHex(p.proposer) !== toHex(proposerOf(S, p.k)) || !messageVerifies(p, verify)) return;
    for (const a of p.abandons) {
      if (!(a.k < p.k) || !members.has(toHex(a.signer))) continue;
      try { verify(a.sig, abandonDigest({ epochId: epochIdBytes, k: a.k, signer: a.signer }), a.signer); } catch { /* proposalValid says */ }
      await slice();
    }
  }

  /**
   * FINISH BY NUMBERED ATTEMPTS (kanban #4056, ruling #4055 comment 12407; it replaces #4051's one-set-per-epoch, whose seats that signed
   * the whole committee's set early could never countersign a smaller Q - live, keys stuck at 4 of 5).
   *
   * D: the seating close + 30 s when the caller names the seating close (run's `seatingCloseMs`), else this node's first run + deadlineMs;
   * a key whose run began after that (a table's key is made when a player first asks) counts D from its first run, and attempt 0's
   * proposer then waits up to lateMs for every dealing. Before D nothing is signed. Attempt k's window is [D + kW, D + (k+1)W).
   * In each run, in this order: (1) every attempt whose window ended that this node did not sign gets its ABANDON; (2) the proposer of
   * the current attempt proposes Q = every member whose dealing it holds, once it holds |S| - t + 1 ABANDONs of every earlier attempt;
   * (3) the newest valid proposal is signed if this node is in its Q, holds every dealing of it with the named id (a missing one taken
   * from the proposer's bundle by that id), the claim key is the sum of them, and it neither abandoned that attempt nor signed a later
   * one; (4) a share is kept when t members of Q signed the proposal this node signed - an ABANDON and a SIGN of one attempt by one seat
   * is an equivocation and that SIGN is not counted. After `voidAtMs` (entry close - 30 s, paying rounds) nothing more is signed.
   */
  async finishAttempts(epochIdBytes, held, peers, { extra = null } = {}) {
    const id = toHex(epochIdBytes);
    const now = this.now();
    if (!this.started.has(id)) Dkg.keep(this.started, id, now, 4096);
    // THE FIRST RUN, KEPT ON DISK: a restarted seat counts its attempts from the same start, not from a fresh one
    let startText = this.round.dkgAttempt(epochIdBytes, 'start', 0);
    if (startText === null) startText = this.keepAttempt(epochIdBytes, 'start', 0, String(this.started.get(id)));
    const start = Number.isFinite(Number(startText)) ? Number(startText) : this.started.get(id);
    const tm = this.timing.get(id) || {};
    // kanban #4082: the seating close kept on disk with the epoch - the same after a restart and for every round of the committee
    const sc = this.seatingCloseOf(epochIdBytes);
    const ref = sc !== null ? sc + DKG_DEADLINE_AFTER_SEATING_MS : start + this.deadlineMs;
    const late = ref <= start;
    // kanban #6202: A KEY EPOCH PAST THE FIRST IS OPENED AND JOINED DURING ITS SLOT, by each member at another moment. Counted from each one's own
    // first run its members were in different attempts for the rest of the slot (measured: opened 4 min in, joined within 60 s, attempts 7 to
    // 10 at one moment and no key). Its attempts count from the slot's D at every member, so a late one takes part in the attempt that runs.
    // Epoch 0 as before. A signed deal still has to be in every Q when this node held it at its first run (heldAtD below).
    const D = sc !== null && this.slotEpoch(epochIdBytes) ? ref : Math.max(ref, start);
    const W = this.windowMs;
    const S = held.signerNodes;
    const n = S.length;
    const t = decodeContribution(held.mine).commitments.length;
    const me = this.round.pubkey;
    const meHex = toHex(me);
    const members = new Set(S.map(toHex));
    const checks = this.attemptChecksOf(id);
    const verify = (sig, digest, key) => this.verifyKept(sig, digest, key, checks);
    const slice = slicer();
    const signHere = (digest) => schnorr.sign(digest, this.round.identity.secret);
    const storedNow = () => this.dealsOf(epochIdBytes);
    let stored = storedNow();
    if (now < D)
      return { ok: false, have: stored.length, of: n, nextInMs: D - now,
        why: `${stored.length} of the committee's ${n} signer nodes have contributed; nothing is signed before the DKG deadline, in ${D - now} ms` };
    // kanban #4083: windows of 20 s for 16 attempts, then doubled every 16 up to 10 min (attemptAt); no cap by count
    const cur = attemptAt(now - D, W);
    const voidAt = tm.voidAtMs;
    // kanban #4095 (ruling #4440 2): from the activation (windowsEndByMs named), an attempt is begun and signed only if its whole window ends
    // by the cut-off, on the shared clock D = seating close + 30 s; before it, kanban #4082: past the round's cut-off no attempt is made
    const endBy = tm.windowsEndByMs;
    const sharedD = sc !== null ? sc + DKG_DEADLINE_AFTER_SEATING_MS : D;
    const allowed = (k) => !Number.isFinite(endBy) || attemptAllowed(k, sharedD, endBy, W);
    let voided = Number.isFinite(endBy) ? !allowed(cur) : Number.isFinite(voidAt) && now >= voidAt;
    // kanban #4455 (1): past STALL_ATTEMPTS_MOST attempts or STALL_AFTER_MS after D with no key, the epoch is FAILED here - written once, and
    // nothing more is proposed, signed or abandoned for it (the members that took part are the ones kept by earlier runs, partOf)
    let failed = null;
    if (this.epochFailed(epochIdBytes)) failed = { ok: false, failed: true, have: stored.length, of: n, why: 'that claim-key epoch FAILED here: no attempt is made for it (kanban #4455)' };
    else if (cur >= this.stallAttempts || now - D >= this.stallMs) {
      this.keepAttempt(epochIdBytes, 'failed', 0, JSON.stringify({ atMs: now, attempts: cur, sinceD: now - D }));
      console.log(`[claim-key] ${id.slice(0, 16)}: no key ${Math.round((now - D) / 1000)} s after D, at attempt ${cur} - the epoch is FAILED here, no further attempt (kanban #4455)`);
      failed = { ok: false, failed: true, have: stored.length, of: n, why: `no claim key ${Math.round((now - D) / 60000)} min after D (attempt ${cur}): the epoch FAILED here (kanban #4455)` };
    }
    // #6273 (ruling 22223): THE OTHERS MAY HOLD A KEY OF IT. A member back after the end reads their bundles: a deal bad for it is complained of, and
    // a key t members signed whose deals all open gives it its share. It signs, proposes and abandons nothing (voided)
    const lateRead = extra === null && peers.length > 0 && this.lateReadDue(id);
    if (failed && !lateRead) return failed;
    if (failed) voided = true;

    // THIS NODE'S OWN MESSAGES, from disk (a restart signs nothing that contradicts them) - kanban #4082: decoded once per epoch and kept
    // as they are written (every row decoded again on each run was O(k) a run)
    let mine = this.mineKept.get(id);
    if (!mine) {
      mine = { proposal: new Map(), sign: new Map(), abandon: new Map(), seen: new Map() };
      for (const r of this.round.dkgAttempts(epochIdBytes)) {
        if (r.kind === 'formed' || r.kind === 'start' || r.kind === 'clock') continue;
        try { if (mine[r.kind]) mine[r.kind].set(r.k, decodeAttemptMessage(r.text)); } catch { /* not ours to read */ }
      }
      Dkg.keep(this.mineKept, id, mine, 256);
    }
    // NOTHING SIGNED AND NO ATTEMPT TO MAKE (kanban #4082): nobody is asked
    if (voided && !mine.sign.size && !lateRead)
      return { ok: false, void: true, have: stored.length, of: n, agreeing: 0,
        why: `no claim key with ${t} signatures by 30 s before the entry close: the round is VOID and takes no stake (no attempt is made after it)` };
    // keep one of this node's messages, the refusals checked against what is on disk right before the write
    // (kanban #4067: those two rows asked for by key - reading every row of the epoch before each ABANDON was quadratic in the attempts)
    const keepMine = (m) => {
      const has = (kind, k) => this.round.hasDkgAttempt(epochIdBytes, kind, k);
      if (m.kind === 'sign' && (has('abandon', m.k) || this.round.newestDkgAttempt(epochIdBytes, 'sign') >= m.k)) return null;
      if (m.kind === 'abandon' && has('sign', m.k)) return null;
      const text = this.keepAttempt(epochIdBytes, m.kind, m.k, encodeAttemptMessage(m));
      if (!text) return null;
      const kept = decodeAttemptMessage(text);
      mine[m.kind].set(m.k, kept);
      return kept;
    };

    // EVERY SEAT'S MESSAGES: this node's and each peer's bundle, asked side by side and bounded (kanban #2541)
    const pool = { proposals: new Map(), signs: new Map(), abandons: new Map() };
    const seenEq = this.attemptEvidence.get(id) || Dkg.keep(this.attemptEvidence, id, new Set(), 4096);
    let messages = 0;
    const takeMsg = (m) => {
      if (!m || toHex(m.epochId) !== id) return;
      if (m.kind === 'proposal') {
        if (pool.proposals.has(m.k) || !proposalValid(m, { epochId: epochIdBytes, S, t, verify }).ok) return;
        pool.proposals.set(m.k, m); messages++; return;
      }
      const who = toHex(m.signer);
      if (!members.has(who) || !messageVerifies(m, verify)) return;
      const map = m.kind === 'sign' ? pool.signs : pool.abandons;
      if (!map.has(m.k)) map.set(m.k, new Map());
      const at = map.get(m.k);
      const had = at.get(who);
      if (had) {
        if (m.kind === 'sign' && toHex(had.proposal) !== toHex(m.proposal) && !seenEq.has(`${who}:${m.k}:two`)) {
          seenEq.add(`${who}:${m.k}:two`);
          console.log(`[claim-key] ${id.slice(0, 16)}: ${who.slice(0, 16)} signed two proposals of attempt ${m.k} - an equivocation (kanban #4056)`);
        }
        return;
      }
      at.set(who, m); messages++;
    };
    // A KEY THAT EXISTS (kanban #7305): t members of its Q signed one proposal. A dishonest proposer shows a second proposal, or a second SIGN of its
    // own, to some members first, and the pool keeps the first of each: those members never counted t for the key the others hold. So a bundle that
    // brings a proposal together with t SIGNs of it is the proof by itself, whatever is in the pool. Only a whole set counts, nothing is kept of
    // less. With at most two dishonest members no attempt has two; should two be shown, it is the one this node signed, else the first. Two
    // attempts can: the later one's key is the one the others hold (its signers had not seen the earlier formed), so the highest attempt wins
    let proven = null;   // { p, signs }
    const signsFor = (pp) => {
      if (proven && same(proven.p.digest, pp.digest)) return proven.signs;
      const qd = new Set(pp.q.map((h) => toHex(h.dealer)));
      // ruling #4352 A2: an equivocator's SIGN counts toward recognising the key that formed
      return [...(pool.signs.get(pp.k) || new Map()).entries()].filter(([who, s]) => qd.has(who) && same(s.proposal, pp.digest)).map(([, s]) => s);
    };
    const inQOf = (pp) => pp.q.some((h) => toHex(h.dealer) === meHex);
    // the proposals here that are such a key with a share for this node; kanban #4095: a key of an attempt not allowed is no round's key
    const keysHere = () => [...(proven ? [proven.p] : []), ...pool.proposals.values()].sort((a, b) => b.k - a.k)
      .filter((pp) => allowed(pp.k) && inQOf(pp) && signsFor(pp).length >= t);
    const takeProven = async (list) => {   // at most one set of a bundle is checked, and none the pool has counted already
      const by = new Map();                // digest -> signer -> SIGN, by what they say
      for (const s of list) if (s.kind === 'sign' && same(s.epochId, epochIdBytes) && members.has(toHex(s.signer))) {
        const d = `${s.k}:${toHex(s.proposal)}`;
        if (!by.has(d)) by.set(d, new Map());
        by.get(d).set(toHex(s.signer), s);
      }
      const setOf = (m) => { const at = by.get(`${m.k}:${toHex(m.digest)}`); return at && at.size >= t ? m.q.map((h) => at.get(toHex(h.dealer))).filter(Boolean) : []; };
      const p = list.filter((m) => m.kind === 'proposal' && same(m.epochId, epochIdBytes) && allowed(m.k) && inQOf(m) && setOf(m).length >= t).sort((a, b) => b.k - a.k)[0];
      if (!p || signsFor(p).length >= t && (proven || same((pool.proposals.get(p.k) || {}).digest, p.digest))) return;
      if (proven && (p.k < proven.p.k || p.k === proven.p.k && !same((mine.sign.get(p.k) || {}).proposal, p.digest))) return;
      await this.warmProof(p, warm);
      if (!proposalValid(p, { epochId: epochIdBytes, S, t, verify }).ok) return;
      const signs = new Map();
      for (const s of setOf(p)) { await slice(); if (!messageVerifies(s, verify)) return; signs.set(toHex(s.signer), s); }
      if (signs.size >= t) proven = { p, signs: [...signs.values()] };
    };
    // each message taken in turn, the loop handed back between them (kanban #4067); a proposal's ABANDON proof checked a slice at a time first
    const warm = { epochIdBytes, S, members, verify, slice, t };
    const takeEach = async (list) => {
      for (const m of list) {
        if (m && m.kind === 'proposal' && toHex(m.epochId) === id && !pool.proposals.has(m.k)) await this.warmProof(m, warm);
        takeMsg(m);
        await slice();
      }
    };
    // kanban #4083: this node's own messages of the last attempts, and its newest SIGN with the proposal it answered - not its whole history
    const lastMine = mine.sign.size ? Math.max(...mine.sign.keys()) : -1;
    const ownNow = (m) => m.k >= cur - ATTEMPTS_KEPT_BACK - 1 || m.k === lastMine;
    for (const kind of ['proposal', 'seen', 'sign', 'abandon']) await takeEach([...mine[kind].values()].filter(ownNow));
    const relayed = [], complaints = [];
    if (voided && lateRead) Dkg.keep(this.lateRead, id, { atMs: now, done: false }, 4096);
    let bundles = 0;
    const answered = new Set([meHex]);    // the members taking part in attempts now: a proposal's Q is among them (ruling 4)
    const takeBundle = async (text) => {
      try {
        const b = decodeBundle(text);
        await takeEach(b.messages);
        await takeProven(b.messages);
        // A BUNDLE'S `from` IS NOT SIGNED (kanban #4131, audit #4086): one stranger's push {from: <a member that is down>} made that member
        // "answered" and the honest proposer put it in Q - and signed it; the live member left out never signed: the key froze. A member takes
        // part only on a bundle this node asked for (never a push) that carries a message that member signed, of the last attempts (at
        // attempt 0 none exists yet: the bundle's word, as before)
        const signedBy = (who) => b.messages.some((m) => m && m.kind !== 'proposal' && toHex(m.signer) === who && m.k >= cur - 2 && messageVerifies(m, verify));
        if (extra === null && b.from && members.has(b.from) && (cur === 0 || signedBy(b.from))) answered.add(b.from);
        b.dealings.forEach((d, i) => relayed.push({ bytes: d, sig: b.dealSigs[i], proof: b.dealProofs[i] }));
        complaints.push(...b.complaints.slice(0, n));   // #6273: at most one of a dealer is kept
      } catch { /* a seat that does not answer is waited for, by name */ }
    };
    // kanban #7820: THE LAST MOMENT OF A PROPOSAL. Its push still has to reach t members before their own clocks end the window (they sign nothing
    // of a window that is over, and an attempt signed by fewer than t can block the next ones), and a push is on its way for DKG_ASK_MS at the
    // most: so that much of the window is left, or half of a shorter one. Attempt 0 of a key begun late waits lateMs for the dealings first and has
    // half of what remains. The SIGNs back and the proposer's second push need no window: a key is kept whenever t SIGNs are held.
    const windowEnd = D + attemptStartMs(cur + 1, W);
    const canWait = windowEnd - D - attemptStartMs(cur, W) - (late && cur === 0 ? this.lateMs : 0);
    const lastMoment = windowEnd - Math.min(DKG_ASK_MS, Math.max(0, canWait) / 2);
    const myTurn = () => !voided && extra === null && toHex(proposerOf(S, cur)) === meHex && !mine.proposal.has(cur) && !mine.abandon.has(cur) && !pool.proposals.has(cur);
    const dealtByD = (d) => { const at = this.signedDealAt(epochIdBytes, d); return at !== null && at <= Math.max(D, start); };
    // the proposer holds its proposal for a slow member that is in Q only by its answer - never for one whose last ask found no answer at all
    const holdMs = (open) => (myTurn() && open.some((peer) => {
      const who = this.peerKeys.get(peer.replace(/(?<!\/)\/+$/, ''));
      return !this.silentFor(peer, DKG_ASK_MS) && !(who && (answered.has(who) || dealtByD(who)));
    }) ? lastMoment - this.settleMs - this.now() : 0);   // #6273: the members see each deal of Q after it, and the proposal comes after that
    const keepLate = (what) => (r, peer) => {
      if (!r || !r.ok || typeof r.text !== 'function') return;
      const kept = this.lateBundles.get(id) || Dkg.keep(this.lateBundles, id, new Map(), 64);
      const text = r.text();
      kept.set(`${what}|${peer}`, { text, atMs: this.now() });
      // #6273: its complaints and signed deals are read at once - an answer in time would have been read before the proposal or the SIGN of this run
      return this.hearing(this.peersOf(id), this.hearEvidence(epochIdBytes, text, { complaints: n, deals: Infinity }));
    };
    const attemptsUrl = (peer) => `${peer.replace(/(?<!\/)\/+$/, '')}/dkg-attempts?epoch=${id}`;
    const askAbandons = (list, k) => list.map((peer) => ({ peer, ask: this.askOnce(`${id}|abandon ${k}`, peer, () => this.askOf(peer, `${attemptsUrl(peer)}&abandon=${k}`)).ask }));
    if (extra !== null) await takeBundle(extra);   // a proposer's push (answerProposal) is read as the one bundle, and nobody is asked
    else {
      // what arrived after an earlier run went on, at most one window old
      const kept = this.lateBundles.get(id) || new Map();
      for (const [key, b] of [...kept]) { if (this.now() - b.atMs > W) kept.delete(key); else await takeBundle(b.text); }
      const turn = myTurn();
      const asks = peers.map((peer) => ({ peer, ...this.askOnce(`${id}|attempts`, peer, () => this.askOf(peer, attemptsUrl(peer))) }))
        .filter((a) => a.isNew || turn);           // one still open from an earlier run is waited for by the proposer only
      if (turn) for (const peer of peers) { const deal = this.asking.get(`${id}|deal|${peer}`); if (deal) asks.push({ peer, ask: deal.ask.then(() => null) }); }
      await this.answersOf(asks, { take: async (r) => { if (r && r.ok) { bundles++; await takeBundle(r.text()); } }, late: keepLate('attempts'), holdMs });
      // t - 1 of the others: with a key made by t members, one of them at least is an honest holder of it
      if (voided && lateRead) this.lateRead.get(id).done = bundles >= t - 1;
    }

    const hearAll = async () => { for (const rec of complaints.splice(0)) { await this.hearComplaint(epochIdBytes, rec); await slice(); } };
    await hearAll();

    // kanban #4455 (2): every member whose SIGN of any attempt of this epoch this node held took part - kept on disk once per member
    { const seen = this.partSeen.get(id) || Dkg.keep(this.partSeen, id, new Set(this.partOf(epochIdBytes)), 1024);
      for (const by of pool.signs.values()) for (const who of by.keys()) if (!seen.has(who) && members.has(who)) {
        seen.add(who); this.round.keepDkgAttempt(epochIdBytes, `part-${who}`, 0, String(cur));
      } }
    // #6273: t members signed a proposal naming this node: that key exists, so its deals are taken and read whatever the setting says
    if (this.requireDealProof && !this.formedSeen.has(id) && keysHere().length) { Dkg.keep(this.formedSeen, id, true, 4096); stored = storedNow(); }
    // A RELAYED DEALING is kept only when its dealer signed it (ruling #4353 1-2, kanban #4090): checked under the dealer it names, from
    // whoever relays it; an unsigned one is never taken from a relay (only from its dealer's own GET /dkg, #4088). Two different signed
    // deals of one dealer are the dealer's equivocation (take() keeps the pair; that dealer is in no Q)
    // kanban #7305: and a deal a key that exists names, by its id, is that key's also when take() refuses it (its dealer complained of, or a second
    // signed deal of it): it is checked and opened here for forming that key alone
    const namedDeals = new Map();   // deal id (hex) -> { c, sigBytes, proof }, or null when it is bad for this node
    const takeNamed = async (bytes, sig, proof, wanted) => {
      let c, dealId;
      try { c = decodeContribution(bytes); dealId = toHex(contributionId(c)); } catch { return; }
      if (!wanted.has(dealId) || namedDeals.has(dealId) || this.round.contributionsOf(epochIdBytes).some((r) => same(r.bytes, bytes))) return;
      const sigBytes = sigOf(sig);
      try { if (!sigBytes || !schnorr.verify(sigBytes, dealDigest(epochIdBytes, encodeContribution(c)), c.from)) return; } catch { return; }
      const one = Dkg.isWhole(c, held) && this.valuesHold(c).ok ? await openMyContribution(c, { pubkey: me, secret: this.round.identity.secret, curve: this.curve }) : { ok: false };
      if (one.ok) Dkg.keep(this.openedKept, `${id}:${Buffer.from(encodeContribution(c)).toString('base64')}`, one, 4096);
      namedDeals.set(dealId, one.ok ? { c, sigBytes, proof } : null);
    };
    const takeRelayed = async () => {
      const wanted = new Set(keysHere().flatMap((pp) => pp.q.map((h) => toHex(h.id))));
      for (const { bytes, sig, proof } of relayed.splice(0)) if (sig) { await this.take(bytes, { sig, proof }); if (wanted.size) await takeNamed(bytes, sig, proof, wanted); }
    };
    if (relayed.length) {
      await takeRelayed();
      stored = storedNow();
    } else if (tm.signedDealsOnly || extra === null) stored = storedNow();   // kanban #7583: a post may have replaced a deal while this run waited for its peers
    // the dealers whose deal was replaced since this run read it: what it decoded is not what the kept signature signs
    const asRead = new Map(stored.map((r) => [toHex(r.dealer), r.bytes]));
    const replaced = () => storedNow().filter((r) => asRead.has(toHex(r.dealer)) && !same(r.bytes, asRead.get(toHex(r.dealer)))).map((r) => toHex(r.dealer));
    // ruling #4353 4: a dealer proven to have dealt two signed deals is nobody's dealing here
    // and one a proven complaint names (#6273, ruling 22072)
    const badDealers = this.knownBad(epochIdBytes), storedAll = stored;
    if (badDealers.size) stored = stored.filter((r) => !badDealers.has(toHex(r.dealer)));
    // kanban #5235: a two-signed-deals proof recorded while this run awaits (the slices between its ABANDONs, its peer ask for
    // the ABANDONs of the last attempt it signed) is seen by this run: the set is read again in the same synchronous step as each proposal
    // and each SIGN (a dealer proven bad meanwhile is in no Q this run proposes or signs; the next run drops it everywhere, as before)
    const badNow = () => { for (const d of [...this.knownBad(epochIdBytes), ...replaced()]) badDealers.add(d); return badDealers; };
    const decoded = stored.map((r) => decodeContribution(r.bytes));
    const idOf = new Map(decoded.map((c) => [toHex(c.from), toHex(contributionId(c))]));
    // A KEY t MEMBERS SIGNED IS MADE OF THE DEALS IT NAMES, also one whose dealer was proven bad afterwards (#6273): a complaint told between the
    // SIGNs and a member's next run took that member's share of a key the others hold. The dealer stays in no Q this node proposes or signs
    const decodedAll = storedAll.length === stored.length ? decoded : storedAll.map((r) => decodeContribution(r.bytes));
    // B2 (ruling #4353 3): the members whose SIGNED, verified deal this node held at D (this node's own included), less proven equivocators
    // ONLY A SIGNED DEAL NAMES ITS DEALER INTO AN ATTEMPT'S Q (ruling #4358 A, comment 12671, kanban #4251): a dealer serving two different
    // UNSIGNED deals of its own, one to each half of the members, was in every proposer's Q with the deal that proposer held, and the other
    // half could never sign - the key never formed. An unsigned deal may still serve the whole-committee path, never an attempt's Q
    const signedHere = (d) => d === meHex || this.dealSigHex(epochIdBytes, d) !== null;
    // BELOW t SIGNED DEALS, AN UNSIGNED ONE COUNTS TOO (kanban #4427, measured live 2026-12-05 after the #4251 roll): a seat on code before
    // #4090 serves its deal unsigned, and a table whose live members were four signed dealers and that one (two members gone) held Q = 4
    // < t for good - no attempt was ever proposed, no paid RPS table got its key. An unsigned deal is kept only from its dealer's own GET
    // /dkg (#4088); while fewer than t members' deals are signed here no key can form without the unsigned ones, so taking them then costs
    // nothing, and with t signed the rule of #4358 A holds unchanged (an equivocating unsigned dealer is in no Q). Proposer and signer
    // decide it alike, each from the deals it holds; a seat on b1663bf2b refuses such a proposal (no key, as before), one before #4251 signs it
    // ruling #4433 (comment 13120): only for rounds below version 40 - a version-40 round (run's opts.signedDealsOnly) never counts an unsigned deal
    const unsignedCounts = tm.signedDealsOnly !== true && decoded.filter((c) => members.has(toHex(c.from)) && !badDealers.has(toHex(c.from)) && signedHere(toHex(c.from))).length < t;
    const inQ = (d) => signedHere(d) || unsignedCounts;
    const heldAtD = new Set(stored.map((r) => toHex(r.dealer)).filter((d) => !badDealers.has(d)
      && (d === meHex || dealtByD(d))));

    // AN ABANDON AND A SIGN OF ONE ATTEMPT BY ONE SEAT: the equivocation (ruling #4055 3). Ruling #4352 A2 (kanban #4113): its ABANDON(k) is
    // false by its own other message and counts toward NO proof; its SIGN(k) still counts toward recognising key k (that key exists); the
    // seat keeps and serves both halves ('evid-' rows) so every seat can hold the proof; and it accepts that seat in no later Q (A4)
    const equivocated = (who, k) => !!(pool.abandons.get(k) && pool.abandons.get(k).has(who) && pool.signs.get(k) && pool.signs.get(k).has(who));
    const equivocators = new Set();
    for (const [k, by] of pool.signs) for (const who of by.keys()) if (equivocated(who, k)) {
      equivocators.add(who);
      if (seenEq.has(`${who}:${k}`)) continue;
      seenEq.add(`${who}:${k}`);
      try {
        this.keepAttempt(epochIdBytes, `evid-${who.slice(0, 16)}`, k,
          JSON.stringify([encodeAttemptMessage(pool.abandons.get(k).get(who)), encodeAttemptMessage(pool.signs.get(k).get(who))]));
      } catch { /* logged below all the same */ }
      console.log(`[claim-key] ${id.slice(0, 16)}: ${who.slice(0, 16)} signed attempt ${k} and its ABANDON(${k}) - an equivocation: its ABANDON counts toward no proof, it is in no later Q (kanban #4113, ruling #4352 A2)`);
    }
    const notEquivocating = (k) => (entries) => entries.filter(([who]) => !equivocated(who, k));

    let proposedNow = null;
    let turnAgainMs = null;   // kanban #7820: this node's turn, and it cannot propose yet: when it looks again
    if (!voided) {
      // (1) THE LAST ATTEMPTS WHOSE WINDOW ENDED, NOT SIGNED HERE: ABANDON (kanban #4083: the next proposal's proof is ABANDON(cur - 1);
      // an older one is signed when a peer that signed it asks - GET /dkg-attempts?abandon=j - not one per window missed)
      for (let j = Math.max(0, cur - ATTEMPTS_KEPT_BACK); j < cur; j++)
        if (!mine.sign.has(j) && !mine.abandon.has(j)) {
          const a = keepMine(makeAbandon({ epochId: epochIdBytes, k: j, signer: me }, signHere));
          if (a) takeMsg(a);
          await slice();
        }

      // (2) THE PROPOSER OF THE CURRENT ATTEMPT PROPOSES, with three ABANDON(cur - 1) (ruling #4083 1: nothing older)
      // never on a push alone (kanban #4131): its bundle is not this node's view of who takes part - the regular run proposes
      const need = abandonsNeeded(n, t);
      const abandonsOf = (k) => notEquivocating(k)([...(pool.abandons.get(k) || new Map()).entries()]);
      // kanban #7820: short of ABANDON(cur - 1), it asks for them now: a peer signs its own when asked, and wrote none before its next run
      if (cur > 0 && myTurn() && this.now() <= lastMoment && abandonsOf(cur - 1).length < need) {
        await this.answersOf(askAbandons(peers, cur - 1), { take: async (r) => { if (r.ok) await takeBundle(r.text()); }, late: keepLate('abandon'), holdMs });
        await hearAll(); await takeRelayed();   // #6273: what these answers say against a dealer counts for this proposal
      }
      if (myTurn()) {
        let proof = [];
        if (cur > 0) {
          const by = abandonsOf(cur - 1);
          proof = by.length >= need ? by.slice(0, need).map(([, a]) => ({ k: cur - 1, signer: a.signer, sig: a.sig })) : null;
        }
        const waitLate = late && cur === 0 && decoded.length < n && now < D + this.lateMs;
        // Q: every member whose dealing this node holds and verified - and that takes part (answered its GET /dkg-attempts now): a member
        // dead from D, or on code older than the attempts, is left out (ruling 2 + 4)
        // and every member whose signed deal this node held at D, answering or not (ruling #4353 3 - a silent one holds nothing in a full
        // Q, five of the others suffice); a known equivocator never (ruling #4352 A4)
        const qNow = () => { const bad = badNow(); return decoded.filter((c) => members.has(toHex(c.from)) && (answered.has(toHex(c.from)) || heldAtD.has(toHex(c.from)))
          && !equivocators.has(toHex(c.from)) && !bad.has(toHex(c.from)) && inQ(toHex(c.from))); };   // ruling #4358 A: signed deals only (below t signed, kanban #4427)
        // #6273: every member has seen each deal of Q first; kanban #5235: Q is read again after it, no await between it and the proposal
        const settled = proof && !waitLate && this.now() <= lastMoment && await this.settle(epochIdBytes, qNow(), cur);
        const q = qNow(), nowMs = this.now();   // kanban #7820: the clock read again too, after every wait of this run
        if (nowMs <= lastMoment) turnAgainMs = waitLate ? D + this.lateMs - nowMs : PROPOSER_AGAIN_MS;
        if (settled && nowMs <= lastMoment && q.length >= t && q.some((c) => toHex(c.from) === meHex)) {
          const key = groupKeyOf(q, this.curve);
          if (key.ok) {
            const p = keepMine(makeProposal({ epochId: epochIdBytes, k: cur, proposer: me, q: q.map((c) => ({ dealer: c.from, id: contributionId(c) })),
              claimPk: key.groupPublicKey, abandons: proof }, signHere));
            if (p) { takeMsg(p); proposedNow = p; }
          }
        }
      }

      // (3) THE NEWEST VALID PROPOSAL IS THE CURRENT ATTEMPT: signed once, if this node may - only the current attempt's (ruling #4055 2;
      // kanban #4083: an older attempt this node did not abandon on its own is never signed late), never one it abandoned (rule 3), and
      // only holding three ABANDONs of the last attempt it signed itself (ruling #4083 2), asked of its peers when it lacks them
      const newest = [...pool.proposals.keys()].sort((a, b) => b - a)[0];
      const lastSigned = this.round.newestDkgAttempt(epochIdBytes, 'sign');
      let movesOn = true;
      if (newest !== undefined && newest >= cur && lastSigned >= 0 && lastSigned < newest) {
        // ruling #4352 A2/A3: no equivocator's ABANDON (one that also holds a SIGN of that attempt counts for nothing)
        const held = () => abandonedBy(notEquivocating(lastSigned)([...(pool.abandons.get(lastSigned) || new Map()).entries()]).map(([, a]) => a),
          { epochId: epochIdBytes, k: lastSigned, members, verify }).size;
        if (held() < need) {
          const askThem = peers.length ? peers : ((this.peersDone.get(id) || {}).peers || []);
          await this.answersOf(askAbandons(askThem, lastSigned), { enough: () => held() >= need, quietMs: () => DKG_ASK_MS, late: keepLate('abandon'), take: async (r) => {
            try { if (r.ok) await takeEach(decodeBundle(r.text()).messages.filter((m) => m.kind === 'abandon' && m.k === lastSigned)); } catch { /* asked again next run */ }
          } });
        }
        // ruling #4352 A3: moving on waits one further window after lastSigned's, and never while t SIGNs of it exist (that key formed)
        const signsOfLast = (pool.signs.get(lastSigned) || new Map()).size;
        movesOn = held() >= need && now >= D + attemptStartMs(lastSigned + 2, W) && signsOfLast < t;
      }
      if (newest !== undefined && newest >= cur && movesOn && allowed(newest) && !mine.sign.has(newest) && !mine.abandon.has(newest)
        && !this.round.hasDkgAttempt(epochIdBytes, 'abandon', newest) && lastSigned < newest) {
        const p = pool.proposals.get(newest);
        const qd = p.q.map((h) => toHex(h.dealer));
        const qc = decoded.filter((c) => qd.includes(toHex(c.from)));
        // ruling #4352 B3 (kanban #4090): signable only with its proposer's own SIGN of it - a proposer that proposes and does not sign has
        // made no proposal; A4: no known equivocator in Q; A2: its proof without an equivocator's ABANDON; B2 (ruling #4353 3, kanban #4090):
        // Q holds every member whose signed deal this node held at D - a proposer cannot choose |Q| = t while more members dealt
        const ps = (pool.signs.get(newest) || new Map()).get(toHex(p.proposer));
        const proposerSigned = toHex(p.proposer) === meHex || (!!ps && toHex(ps.proposal) === toHex(p.digest));
        // ruling #4358 A (kanban #4251): a proposal naming a dealer whose signed deal this node does not hold is not signed
        // #6273: and only when every member has seen each deal of Q; not on a push that came before this node's first run named its peers
        const settled = await this.settle(epochIdBytes, qc, newest) && this.round.newestDkgAttempt(epochIdBytes, 'sign') === lastSigned
          && this.now() < Math.min(D + attemptStartMs(newest + 1, W), Number.isFinite(endBy) || !Number.isFinite(voidAt) ? Infinity : voidAt);   // no SIGN of a window that is over
        const bad = badNow();   // kanban #5235: read again after the asks above, no await between it and the SIGN
        const cleanQ = !qd.some((d) => equivocators.has(d) || bad.has(d) || !inQ(d));   // kanban #4427: below t signed, unsigned too
        const fullQ = [...heldAtD].every((d) => !members.has(d) || qd.includes(d) || equivocators.has(d) || bad.has(d));
        const cleanProof = newest === 0 || p.abandons.filter((a) => !equivocated(toHex(a.signer), newest - 1)).length >= abandonsNeeded(n, t);
        const holdsAll = settled && proposerSigned && cleanQ && fullQ && cleanProof && qd.includes(meHex) && p.q.every((h) => idOf.get(toHex(h.dealer)) === toHex(h.id)) && qc.length === qd.length;
        const key = holdsAll ? groupKeyOf(qc, this.curve) : null;
        if (key && key.ok && toHex(key.groupPublicKey) === toHex(p.claimPk)) {
          this.keepAttempt(epochIdBytes, 'seen', newest, encodeAttemptMessage(p));
          mine.seen.set(newest, p);
          const s = keepMine(makeSign({ epochId: epochIdBytes, k: newest, signer: me, proposal: p.digest }, signHere));
          if (s) takeMsg(s);
        }
      }

      // A NEW PROPOSAL IS PUSHED: each peer answers it at once (POST /dkg-attempts - its own SIGN, or nothing it may sign), with the
      // dealings it names and this node's SIGN, so a committee whose members all hold everything forms in the proposer's own run
      if (proposedNow && extra === null && peers.length) {
        const named = new Set(proposedNow.q.map((h) => toHex(h.dealer)));
        const body = encodeBundle({ from: me, messages: [proposedNow, ...(mine.sign.has(proposedNow.k) ? [mine.sign.get(proposedNow.k)] : [])],
          dealings: stored.filter((r) => named.has(toHex(r.dealer))).map((r) => new Uint8Array(r.bytes)),
          dealSigs: stored.filter((r) => named.has(toHex(r.dealer))).map((r) => this.dealSigHex(epochIdBytes, toHex(r.dealer))),
          dealProofs: stored.filter((r) => named.has(toHex(r.dealer))).map((r) => this.dealProofHex(decodeContribution(r.bytes))) });
        const push = (text) => peers.map((peer) => ({ peer, ask: this.askOf(peer, attemptsUrl(peer), { method: 'POST', body: text }, { silence: false }) }));
        const signsNow = () => [...(pool.signs.get(proposedNow.k) || new Map()).entries()]
          .filter(([who, x]) => named.has(who) && toHex(x.proposal) === toHex(proposedNow.digest) && !equivocated(who, proposedNow.k));
        // kanban #7820: with t SIGNs held it waits for no peer that is silent; short of t, every answer counts
        await this.answersOf(push(body), { quietMs: () => (signsNow().length >= t ? DKG_SILENT_GO_ON_MS : DKG_ASK_MS), late: keepLate('push'), take: async (r) => {
          try { if (r.ok) await takeEach(decodeBundle(r.text()).messages); } catch { /* asked again next run */ }
        } });
        // AND WHEN t OF Q SIGNED IT, THE SIGNATURES GO OUT TOO (each signed by its seat, so relaying them is safe): every member that
        // signed keeps its share now instead of on its next run
        const signs = signsNow();
        if (signs.length >= t) {
          const all = encodeBundle({ from: me, messages: [proposedNow, ...signs.map(([, x]) => x)] });
          await this.answersOf(push(all), { take: () => {} });
        }
      }
    }

    // (4) A SHARE: t members of Q signed the proposal this node signed
    const signedK = [...mine.sign.keys()].sort((a, b) => b - a)[0];
    let agreeing = 0;
    let p = null;
    // the deals a proposal names, by their ids: from what is kept, or as they came beside the proof of that key (takeNamed); null when one is missing
    let byId = null;
    const dealsNamed = (pp) => {
      byId = byId || new Map(decodedAll.map((c, i) => [toHex(contributionId(c)), { c, bytes: storedAll[i].bytes }]));
      const found = pp.q.map((h) => byId.get(toHex(h.id)) || namedDeals.get(toHex(h.id)));
      return found.every(Boolean) ? found : null;
    };
    let formFrom = null;
    if (signedK !== undefined) {
      p = pool.proposals.get(signedK) || mine.seen.get(signedK) || mine.proposal.get(signedK) || null;
      if (p) {
        agreeing = signsFor(p).length;
        if (agreeing >= t && dealsNamed(p)) formFrom = p;
      }
    }
    // kanban #4106: A Q MEMBER THAT MISSED THE FORMING ATTEMPT (restarted, or its loop held past the push, in that one window) - t members
    // of Q signed a valid proposal naming this node, this node holds every dealing of Q by the named ids and they combine to its claim
    // key: that key exists, and this node's share of it is fixed by those dealings. It keeps it without a SIGN of its own (a share is no
    // signature: it signs nothing it abandoned). Before, it ABANDONed the attempt on its next run and never held a share of a key whose Q
    // names it - no attestation, no lock, and the holders counted it as qualified.
    // kanban #7305: also when the key of an earlier attempt, one this node signed, is there: the others hold the later one
    const there = keysHere().find(dealsNamed);
    if (there && (!formFrom || there.k > formFrom.k)) { formFrom = there; p = there; agreeing = signsFor(there).length; }
    if (formFrom) {
      const formedK = formFrom.k;
      {
        const qd = new Set(p.q.map((h) => toHex(h.dealer)));
        {
          const qDeals = dealsNamed(p), qContributions = qDeals.map((d) => d.c);
          const opened = [];
          for (const [i, c] of qContributions.entries()) {
            const k = `${id}:${Buffer.from(qDeals[i].bytes || encodeContribution(c)).toString('base64')}`;
            let one = this.openedKept.get(k);
            if (!one) {
              one = await openMyContribution(c, { pubkey: me, secret: this.round.identity.secret, curve: this.curve });
              if (one.ok) Dkg.keep(this.openedKept, k, one, 4096);
            }
            if (!one.ok) return { ok: false, why: `a stored contribution no longer opens: ${one.why}` };
            opened.push(one);
          }
          const combined = combineShares({ opened, signerNodes: S.filter((k) => qd.has(toHex(k))), contributions: qContributions, curve: this.curve });
          if (!combined.ok) return combined;
          if (toHex(combined.groupPublicKey) !== toHex(p.claimPk)) return { ok: false, why: 'the combined key is not the one the proposal names' };
          if (replaced().some((d) => qd.has(d))) return { ok: false, why: 'a deal of that key was replaced while its share was opened' };
          // ONE KEY AN EPOCH (kanban #7305): two runs at once (two pushes, each the proof of another attempt) both came here, and the second wrote its
          // share over the first's. No await from here to putEpoch: what one run kept stays
          const kept = this.round.epoch(epochIdBytes);
          if (kept && kept.share) return { ok: true, already: true, signerNode: kept.signerNodeNo, groupPublicKey: kept.groupPubkey, negated: kept.negated };
          for (const d of qDeals) if (d.sigBytes) this.keepNamedDeal(d.c, d.sigBytes, d.proof);
          this.keepAttempt(epochIdBytes, 'formed', formedK, JSON.stringify({ k: formedK, q: [...qd] }));
          // ruling #4352 A1 (kanban #4113): the proposal and the t SIGNs it formed on are served for as long as the scope lives
          this.keepAttempt(epochIdBytes, 'proof', formedK, JSON.stringify([encodeAttemptMessage(p), ...signsFor(p).map(encodeAttemptMessage)]));
          this.dropAttemptChecks(id);        // kanban #4067: a formed key is never run again
          this.mineKept.delete(id);
          this.lateBundles.delete(id);
          this.round.putEpoch({
            epochId: epochIdBytes, signerNodes: S,
            share: scalarTo32(combined.share), signerNodeNo: combined.signerNode,
            groupPubkey: combined.groupPublicKey, negated: combined.negated,
          });
          console.log(`[claim-key] ${id.slice(0, 16)}: the key formed in attempt ${formedK} among ${qd.size} of the committee's ${n} (threshold ${t}, ${agreeing} signed)`
            + (formedK !== signedK ? ' - kept without a SIGN of this node: it missed that attempt (kanban #4106)' : '')
            + (qd.size < n ? `; left out: ${S.filter((k) => !qd.has(toHex(k))).map((k) => toHex(k).slice(0, 16)).join(', ')}` : ''));
          return { ok: true, signerNode: combined.signerNode, groupPublicKey: combined.groupPublicKey, negated: combined.negated, qualified: qd.size, of: n, attempt: formedK };
        }
      }
    }

    if (failed) return failed;
    if (voided)
      return { ok: false, void: true, have: stored.length, of: n, agreeing: messages,
        why: `no claim key with ${t} signatures by 30 s before the entry close: the round is VOID and takes no stake (attempt ${Math.max(cur, 0)})` };
    const nextInMs = Math.min(windowEnd - this.now(), turnAgainMs !== null && !proposedNow ? turnAgainMs : Infinity);
    const why = signedK !== undefined && p
      ? `attempt ${signedK}: ${agreeing} of the ${p.q.length} members of its Q have signed it, and ${t} must before a share is kept`
      : pool.proposals.size
        ? `attempt ${cur}: ${stored.length} of the committee's ${n} signer nodes have contributed and this node cannot sign the newest proposal (attempt ${Math.max(...pool.proposals.keys())})`
        : `attempt ${cur}: ${stored.length} of the committee's ${n} signer nodes have contributed and no proposal of the current attempt arrived yet`;
    // kanban #4054: `agreeing` (every message held) is the progress runAgainIn backs off on; the next window is the latest next run
    return { ok: false, have: stored.length, of: n, agreeing: messages, nextInMs, attempt: cur, why };
  }

  /**
   * A PROPOSER'S PUSH (POST /dkg-attempts, kanban #4056): its bundle - the proposal, its SIGN and the dealings the proposal names - read as if
   * this node had asked for it, and answered with this node's own messages (its SIGN, when it may sign). It signs by the same rules as a run.
   */
  async answerProposal(epochIdBytes, text) {
    const held = this.round.epoch(epochIdBytes);
    if (!held || !held.mine) return { ok: false, why: 'this node has dealt nothing for that committee' };
    if (!this.qualifiedEpoch(epochIdBytes, held)) return { ok: false, why: 'that key is not agreed by attempts' };
    if (typeof text !== 'string' || text.length > (1 << 20)) return { ok: false, why: 'not an attempt bundle' };
    // a push is a proposal, the proposer's SIGN and at most one SIGN of each member: anything longer is refused before a signature is checked
    let o; try { o = JSON.parse(text); if (!o || !Array.isArray(o.messages) || o.messages.length > held.signerNodes.length + 1) return { ok: false, why: 'not a proposer\'s push' }; }
    catch { return { ok: false, why: 'not an attempt bundle' }; }
    // #6273: a complaint is heard here too when the key is made or over: a member that was away proves it later (passOn)
    if (o.complaints) await this.hearEvidence(epochIdBytes, text, { complaints: held.signerNodes.length, deals: 0 });
    if (!held.share) await this.finishAttempts(epochIdBytes, held, [], { extra: text });
    return this.attemptsBytes(epochIdBytes);
  }

  /**
   * This node's attempt messages for an epoch, as GET /dkg-attempts serves them, with the dealings of its newest proposal (kanban #4056).
   * kanban #4083: those of its last ATTEMPTS_KEPT_BACK + 1 attempts and its newest SIGN - the current proposal, its SIGNs, the ABANDONs of
   * the attempt before - kept until one of the epoch's rows or dealings is written (#4082). `abandon` (?abandon=j): only this node's
   * ABANDON(j), signed now if j's window ended here and this node did not sign j - what a seat that signed j needs before it signs again
   * (ruling #4083 2); an ABANDON is only ever "I have not signed j and will not", so signing it late is the same promise.
   */
  attemptsBytes(epochIdBytes, { abandon = null } = {}) {
    const held = this.round.epoch(epochIdBytes);
    if (!held || !held.mine) return { ok: false, why: 'this node has dealt nothing for that committee' };
    if (!this.qualifiedEpoch(epochIdBytes, held)) return { ok: false, why: 'that key is not agreed by attempts' };
    const id = toHex(epochIdBytes);
    if (abandon !== null) {
      const j = Number(abandon);
      if (!Number.isInteger(j) || j < 0 || j >= 0x7fffffff) return { ok: false, why: 'that is not an attempt number' };
      let text = this.round.dkgAttempt(epochIdBytes, 'abandon', j);
      const D = this.deadlineOfId(epochIdBytes, held);
      if (text === null && D !== null && this.now() >= D && attemptAt(this.now() - D, this.windowMs) > j && !this.round.hasDkgAttempt(epochIdBytes, 'sign', j)) {
        const m = makeAbandon({ epochId: epochIdBytes, k: j, signer: this.round.pubkey }, (digest) => schnorr.sign(digest, this.round.identity.secret));
        if (!this.round.hasDkgAttempt(epochIdBytes, 'sign', j)) { text = this.keepAttempt(epochIdBytes, 'abandon', j, encodeAttemptMessage(m)); this.mineKept.delete(id); }
      }
      let messages = [];
      try { messages = text === null ? [] : [decodeAttemptMessage(text)]; } catch { messages = []; }
      return { ok: true, text: encodeBundle({ from: this.round.pubkey, messages }) };
    }
    const kept = this.bundleKept.get(id);
    if (kept !== undefined) return { ok: true, text: kept };
    const top = Math.max(-1, ...['proposal', 'sign', 'abandon'].map((kind) => this.round.newestDkgAttempt(epochIdBytes, kind)));
    const rows = top < 0 ? [] : this.round.dkgAttemptsFrom(epochIdBytes, top - ATTEMPTS_KEPT_BACK);
    const newestSign = this.round.newestDkgAttemptRow(epochIdBytes, 'sign');
    if (newestSign && !rows.some((r) => r.kind === 'sign' && r.k === newestSign.k)) rows.unshift({ kind: 'sign', k: newestSign.k, text: newestSign.text });
    const messages = []; let newest = null;
    for (const r of rows) {
      if (r.kind !== 'proposal' && r.kind !== 'sign' && r.kind !== 'abandon') continue;
      try { const m = decodeAttemptMessage(r.text); messages.push(m); if (m.kind === 'proposal' && (!newest || m.k > newest.k)) newest = m; } catch { /* skipped */ }
    }
    // ruling #4352 A1/A2 (kanban #4113): the formed key's proposal and t SIGNs, and every equivocation this node holds (both halves)
    // kanban #7305: the dealings served are those the formed key names, not those of a later proposal of this node
    for (const prefix of ['proof', 'evid-'])
      for (const r of this.round.dkgAttemptsOfKind(epochIdBytes, prefix))
        try { for (const x of JSON.parse(r.text)) { const m = decodeAttemptMessage(x); messages.push(m); if (m.kind === 'proposal') newest = m; } } catch { /* skipped */ }
    let dealings = [];
    if (newest) {
      const named = new Set(newest.q.map((h) => toHex(h.dealer)));
      dealings = this.dealsOf(epochIdBytes).filter((r) => named.has(toHex(r.dealer))).map((r) => new Uint8Array(r.bytes));
    }
    // ruling #4353 1 + 4: each dealing with its dealer's signature, and both halves of every dealer equivocation this node holds
    const dealSigs = dealings.map((d) => { try { return this.dealSigHex(epochIdBytes, toHex(decodeContribution(d).from)); } catch { return null; } });
    for (const r of this.round.dkgAttemptsOfKind(epochIdBytes, 'dealeq-'))
      try { for (const x of JSON.parse(r.text)) if (dealings.length < 64) { dealings.push(new Uint8Array(Buffer.from(x.bytes, 'base64'))); dealSigs.push(x.sig); } } catch { /* skipped */ }
    // the proven complaints kept here go along; rows of kind dealbad- (older code, no proof) stay in the store and are neither served nor read
    const dealProofs = dealings.map((d) => { try { return this.dealProofHex(decodeContribution(d)); } catch { return null; } });
    const text = encodeBundle({ from: this.round.pubkey, messages, dealings, dealSigs, dealProofs, complaints: this.complaintsOf(epochIdBytes).map((x) => x.rec) });
    Dkg.keep(this.bundleKept, id, text, 1024);
    return { ok: true, text };
  }

  /**
   * WHAT THIS SIGNER NODE HOLDS, in the shape `PoolSigning` already takes.
   *
   * `{ id, share }` is what a signer node was HANDED before this letter, by whoever
   * started it. It is what the signer node MADE now, and nothing else about the
   * signing changes - which is the point: item 17's two rounds, item 13's
   * pool output and item 10's arithmetic all carry on, over key material
   * nobody dealt.
   */
  signerNodeFor(signerNodes, opts = {}) {
    const where = this.epochFor(signerNodes, { served: true, ...opts });   // kanban #4450: the key it serves, or the one named
    if (!where.ok) return where;
    const held = this.round.epoch(where.epochId);
    if (!held || !held.share)
      return { ok: false, why: 'this node has no share of that committee\'s key yet' };
    return {
      ok: true,
      signerNode: { id: held.signerNodeNo, share: scalarFrom32(held.share) },
      pool: { groupPublicKey: held.groupPubkey },
    };
  }

  /** One ask of one peer, and a refusal is an answer rather than a throw. */
  async tell(peer, id, bytes, sigHex = null, proofHex = null, ms = DKG_ASK_MS) {
    try {
      // kanban #4090 (ruling #4353 1): the dealer's signature beside the deal, in a header a seat on older code ignores
      const r = await this.askOf(peer, `${peer.replace(/(?<!\/)\/+$/, '')}/dkg?epoch=${id}`, { method: 'POST', body: bytes, ...(sigHex ? { headers: { [DEAL_SIG_HEADER]: sigHex, ...(proofHex ? { [DEAL_PROOF_HEADER]: proofHex } : {}) } } : {}) }, { ms });   // bounded (kanban #2541)
      // kanban #3852: a peer that will ask this node for its contribution has been told (202; a 409 saying so from a peer that maps every refusal to 409)
      // kanban #7596: and one that judged a relayed deal to be none has it as well
      if (!r.ok && [DKG_ASKS_DEALER, DKG_NOT_WHOLE].some((why) => r.text().trim().startsWith(why))) return { ok: true };
      // a refusal's first line says why; what follows is the peer's evidence against the deal's dealer (#6273, evidenceOf)
      if (!r.ok) { const [why, ...more] = r.text().trim().split('\n'); return { ok: false, why: `${r.status} ${why}`, evidence: more.join('\n') || null }; }
      return { ok: true, opened: r.status !== 202 };
    } catch (e) { return { ok: false, why: e.message }; }
  }

  /**
   * ASK EACH PEER NOT YET HEARD FROM FOR ITS OWN CONTRIBUTION: fetched side by side and bounded (kanban #2541), each answer then taken
   * in turn. What a committee peer's GET /dkg serves is the one way a contribution of another dealer is stored (kanban #3852).
   */
  /** Name the member behind each peer endpoint (kanban #4088): [{ url, key }] (key hex or bytes). */
  namePeers(pairs) {
    for (const { url, key } of pairs || []) {
      if (!url || !key) continue;
      Dkg.keep(this.peerKeys, String(url).replace(/(?<!\/)\/+$/, ''), typeof key === 'string' ? key : toHex(key), 8192);
    }
  }

  async pull(id, peers, done) {
    const got = []; const refused = [];
    const one = async (peer) => {
      const r = await this.askOf(peer, `${peer.replace(/(?<!\/)\/+$/, '')}/dkg?epoch=${id}`);
      if (!r.ok) return { ok: false, why: `${r.status} ${r.text().trim()}` };
      // kanban #4088: a peer's GET /dkg serves ITS OWN deal - one in another member's name is refused (the #3852 fix closed POST only:
      // one member served forged deals "from" honest members off its own GET, first kept per dealer, and no key formed)
      const sig = typeof r.header === 'function' ? r.header(DEAL_SIG_HEADER) : null;
      const who = sig ? null : this.peerKeys.get(peer.replace(/(?<!\/)\/+$/, ''));   // ruling #4353 1: a signed deal proves its dealer itself
      if (who) {
        let from = null; try { from = toHex(decodeContribution(r.bytes).from); } catch { /* take() says */ }
        if (from && from !== who) { return { ok: false, why: (`it served a deal in another member's name (${from.slice(0, 16)}), not its own`) }; }
      }
      const took = await this.take(r.bytes, { sig, proof: typeof r.header === 'function' ? r.header(DEAL_PROOF_HEADER) : null });    // fetched from the peer's own GET /dkg: kept (kanban #3852); signed: checked (#4353)
      if (took.ok) done.got.add(peer);
      return took;
    };
    const asks = peers.filter((peer) => !done.got.has(peer)).map((peer) => ({ peer, ...this.askOnce(`${id}|deal`, peer, () => one(peer)) })).filter((a) => a.isNew);
    const open = await this.answersOf(asks, { failed: (e, peer) => refused.push(`${peer}: ${e.message}`), late: (took) => { if (took.ok) done.movedLate = (done.movedLate || 0) + 1; },
      take: (took, peer) => { if (took.ok) got.push(peer); else refused.push(`${peer}: ${took.why}`); } });
    for (const peer of open) refused.push(`${peer}: no answer yet`);
    return { got, refused };
  }

  /** takeAnswers with this node's word on who was silent. */
  answersOf(asks, opts) { return takeAnswers(asks, { silent: (peer) => this.silentFor(peer, DKG_ASK_MS), ...opts }); }

  /**
   * One ask of a peer, and what it says about the peer (askPeer). A PEER IS SILENT (#7820, #6273) when an ask of it ran out and it has answered
   * nothing since that ask began; any answer, a refusal as well, ends it. `silence` false: an ask that may rightly take long (a proposal's push,
   * which the peer answers after asks of its own) - its answer counts, its running out does not.
   */
  async askOf(peer, url, opts = {}, { ms = DKG_ASK_MS, silence = true } = {}) {
    const began = this.now();
    const answered = () => { Dkg.keep(this.heard, peer, { at: this.now(), silentMs: 0 }, 4096); };
    try { const r = await askPeer(this.fetcher, url, opts, { ms }); answered(); return r; }
    catch (e) {
      if (!NO_ANSWER.test(e.message)) answered();
      else if (silence && !this.heardSince(peer, began)) {
        const was = this.heard.get(peer) || { at: -Infinity, silentMs: 0 };
        Dkg.keep(this.heard, peer, { at: was.at, silentMs: Math.max(was.silentMs, ms) }, 4096);
      }
      throw e;
    }
  }

  /** Whether `peer` is silent: an ask of it ran out after `ms` or longer, and it has answered nothing since. */
  silentFor(peer, ms) { const h = this.heard.get(peer); return !!h && h.silentMs > 0 && h.silentMs >= ms; }

  /** Whether `peer` answered anything at `at` or later. */
  heardSince(peer, at) { const h = this.heard.get(peer); return !!h && h.at >= at; }

  /** One ask of a kind at a time per peer (kanban #7820): the one still open is given back, not a second one sent. */
  askOnce(what, peer, start) {
    const key = `${what}|${peer}`;
    const open = this.asking.get(key);
    if (open) return { ask: open.ask, isNew: false };
    const ask = (async () => { try { return await start(); } finally { this.asking.delete(key); } })();
    this.asking.set(key, { ask, at: this.now() });
    ask.catch(() => {});
    return { ask, isNew: true };
  }

  /**
   * DEAL, TELL EVERYBODY, AND ASK FOR THEIRS.
   *
   * Both directions, because a signer node that only pushed would depend on every
   * peer being up at the moment it dealt, and a signer node that only pulled would
   * never start. Running it twice is harmless: the deal is made once and the
   * contributions are keyed by dealer.
   */
  async run(signerNodes, peers = this.peers, opts = {}) {
    // kanban #4455 (1): a FAILED epoch makes nothing any more - no deal told, no attempt. #6273: the peers' bundles are still read (finishAttempts)
    const w = this.epochFor(signerNodes);
    if (w.ok && this.qualified && this.epochFailed(w.epochId)) {
      const late = this.lateReadDue(toHex(w.epochId)) && (await this.deal(signerNodes, opts)).ok ? await this.finish(signerNodes, peers) : null;
      await this.passOn(signerNodes, peers);
      return late && late.ok ? late : { ok: false, failed: true, keyEpoch: w.keyEpoch,
        why: `claim-key epoch ${w.keyEpoch} of that committee FAILED here (no key after ${this.stallAttempts} attempts or ${Math.round(this.stallMs / 60000)} min): no attempt is made for it (kanban #4455)` };
    }
    const dealt = await this.deal(signerNodes, opts);
    if (!dealt.ok) return dealt;
    const bytes = encodeContribution(dealt.contribution);
    const id = toHex(dealt.contribution.epochId);
    if (!this.started.has(id)) Dkg.keep(this.started, id, this.now(), 4096);   // the DKG deadline counts from here (kanban #4051)
    // kanban #4056: the round's seating close (D = it + 30 s) and void time (entry close - 30 s), when the caller names them
    if (Number.isFinite(opts.seatingCloseMs) || Number.isFinite(opts.voidAtMs) || opts.signedDealsOnly === true) {
      const was = this.timing.get(id) || {};
      Dkg.keep(this.timing, id, {
        seatingCloseMs: Number.isFinite(was.seatingCloseMs) ? was.seatingCloseMs : opts.seatingCloseMs,
        voidAtMs: Number.isFinite(opts.voidAtMs) ? opts.voidAtMs : undefined,
        // ruling #4433 (kanban #4427): once a round of version 40 runs this committee, its attempts count signed deals only
        signedDealsOnly: was.signedDealsOnly === true || opts.signedDealsOnly === true,
        windowsEndByMs: Number.isFinite(opts.windowsEndByMs) ? opts.windowsEndByMs : undefined,   // kanban #4095
      }, 4096);
    }

    // THE PEERS OF THIS COMMITTEE, when the caller names them: a daemon on many
    // rounds has one committee per round, read from each round's own census.
    const done = this.peersOf(id);
    done.peers = peers;                   // whom a post for this epoch makes this node ask (kanban #3852)
    const told = [];
    const refused = [];
    // every peer told side by side, so one that never answers holds nobody else up (kanban #2541)
    const ownSig = this.dealSigHex(dealt.contribution.epochId, toHex(this.round.pubkey));
    const ownProof = this.dealProofHex(dealt.contribution);
    const tellings = peers.filter((peer) => !done.told.has(peer)).map((peer) => ({ peer, ...this.askOnce(`${id}|tell`, peer, () => this.tell(peer, id, bytes, ownSig, ownProof)) })).filter((a) => a.isNew);
    const untold = await this.answersOf(tellings, { take: (said, peer) => { if (said.ok) { told.push(peer); done.told.add(peer); } else refused.push(`${peer}: ${said.why}`); },
      late: (said, peer) => { if (said.ok) { done.told.add(peer); done.movedLate = (done.movedLate || 0) + 1; } } });
    for (const peer of untold) refused.push(`${peer}: no answer yet`);

    // AND ASK FOR THEIRS. A peer serves its own contribution for an epoch, so
    // this fills in whatever did not arrive by being pushed.
    const pulled = await this.pull(id, peers, done);
    const got = pulled.got;
    refused.push(...pulled.refused);

    // B1 (ruling #4353 1, kanban #4090): every SIGNED deal of another member this node holds goes to every peer once - so at D the seats hold
    // the same signed deals and B2's set is the same everywhere. An unsigned one is never relayed (transition, ruling 2).
    if (!done.relayed) done.relayed = new Set();
    const relays = [];
    for (const r of this.round.contributionsOf(dealt.contribution.epochId)) {
      const dh = toHex(r.dealer);
      if (dh === toHex(this.round.pubkey)) continue;
      const sg = this.dealSigHex(dealt.contribution.epochId, dh);
      if (!sg || this.dealerComplained(dealt.contribution.epochId, dh)) continue;   // a deal complained of is told no more: the complaint is
      // told once more when its proof is known only later (#6273)
      const c = decodeContribution(r.bytes), pf = this.dealProofHex(c), name = pf ? `${dh}|proven` : dh;
      if (!pf && this.refusesUnproven(c.epochId, this.round.epoch(c.epochId))) continue;
      for (const peer of peers) if (!done.relayed.has(`${peer}|${name}`)) relays.push({ peer, name, dealId: toHex(contributionId(c)), bytes: new Uint8Array(r.bytes), sg, pf });
    }
    await this.answersOf(relays.map((x) => ({ peer: x.peer, ...this.askOnce(`${id}|${relayName(x.dealId, x.pf)}`, x.peer, async () => {
      const said = await this.showDeal(done, dealt.contribution.epochId, x.peer, x);   // #6273: who opened it, known before D where there is time (settle)
      if (said.ok) done.relayed.add(`${x.peer}|${x.name}`);
      return said;
    }) })).filter((a) => a.isNew), { take: () => {} });

    const finished = await this.finish(signerNodes, peers);
    await this.passOn(signerNodes, peers);
    const movedLate = done.movedLate || 0; done.movedLate = 0;   // what arrived after its run had gone on (kanban #7820)
    // `told` / `got`: the peers that hold this node's contribution / whose contribution this node holds, all runs together;
    // `moved`: how many of them this run added
    return { ok: finished.ok, told: done.told.size, got: done.got.size, moved: told.length + got.length + movedLate, refused, ...finished };
  }
}

/**
 * THE CENSUS KEY, ONE NODE'S SIDE (spec 5A.3B, kanban #972). Beside `Dkg` and sharing nothing of its store: a round's claim key runs as ever. One
 * node, one run: it deals once, takes others' deals, drops a bad one, signs the CensusKeyRecord of the deals it holds, and keeps its shares
 * when holders of the threshold signed one record.
 *
 * `run` is { runId, networkId, epoch, censusHeight, holders, total, threshold, needed }, and for a reshare also { reshare: { dealers, oldThreshold, xs, oldCommitments, groupPublicKey } }:
 * `dealers` the old nodes of censusRunId's list as holders of the old key, all of whom must deal. `part` is this node's own, when it deals.
 * The caller keeps censusKeyWindow: deals in the first half, `statement` from the midpoint, on every valid deal held then.
 * These messages reach no route of the daemon yet.
 */
/** What the dealer's proof of a census deal is bound to (#6273, ruling 22072). */
export const censusDealProven = (deal) => ({ scopeId: deal.runId, from: deal.from, ephemeralPubkey: deal.ephemeralPubkey, dealId: censusDealId(deal) });

export class CensusDkg {
  constructor({ key, secret, run, curve, random, part = null }) {
    Object.assign(this, { key, secret, run, curve, random, part });
    this.me = run.holders.find((h) => h.key === toHex(key)) || null;
    this.dealers = run.reshare ? run.reshare.dealers : run.holders;
    this.deals = new Map();      // dealer hex -> { bytes, deal, shares }
    this.bad = new Map();        // dealer hex -> why
  }

  /** This node's deal, made once. A reshare deals its part of the key, a keygen a fresh secret. */
  async deal() {
    if (this.own) return { ok: true, bytes: this.own };
    const { runId, holders, needed, reshare } = this.run;
    if (reshare && this.part === null) return { ok: false, why: 'a reshare deals the node\'s part of the key, and none was given' };
    const scalar = () => { for (;;) { const v = scalarFrom32(this.random(32)); if (v > 0n && v < FIELD) return v; } };
    const ephemeralSecret = scalarTo32(scalar());
    const made = await dealCensusKey({ holders, dealers: this.dealers, runId, from: this.key, needed, secret: scalarTo32(reshare ? this.part : scalar()),
      coefficients: Array.from({ length: needed - 1 }, scalar), ephemeralSecret, proofNonce: scalar(), curve: this.curve });
    if (!made.ok) return made;
    this.own = encodeCensusDeal(made.deal);
    this.ownProof = proveDealer({ ...censusDealProven(made.deal), ephemeralSecret, curve: this.curve });
    return { ok: true, bytes: this.own, proof: this.ownProof };
  }

  /**
   * THIS HOLDER'S COMPLAINT ABOUT A DEAL WHOSE SHARE FOR IT IS BAD, { ok, complaint: bytes or null }. It shows the secret this node shares with the deal's ephemeral key,
   * so it is made only of a proven deal (#6273, ruling 22072).
   */
  async complain(bytes, proof) {
    const deal = decodeCensusDeal(bytes), none = (why) => ({ ok: true, complaint: null, why });
    if (!dealerIsProven({ ...censusDealProven(deal), proof, curve: this.curve })) return none('its dealer has not proven it');
    const points = censusPointsHold(deal, this.curve);
    if (!points.ok) return none(points.why);   // no deal at all: every reader drops it by itself
    const took = await this.accept(bytes), held = this.deals.get(toHex(deal.from));
    if (!took.ok || !held || !this.me) return none(took.why || 'this node holds no share of it');
    const wrong = held.unopened ?? (held.shares.find((s) => !censusShareHolds(s, { commitments: deal.commitments, curve: this.curve })) || {}).x;
    if (wrong === undefined) return none('every share of it is good here');
    const nonce = (() => { for (;;) { const v = scalarFrom32(this.random(32)); if (v > 0n && v < FIELD) return v; } })();
    return { ok: true, complaint: encodeCensusComplaint(makeCensusComplaint({ deal, x: wrong, secret: this.secret, nonce, curve: this.curve })) };
  }

  /** Take a deal. Its envelopes are opened now; whether they lie on its polynomial is `check`'s, in one batch. */
  async accept(bytes) {
    let deal;
    try { deal = decodeCensusDeal(bytes); } catch (e) { return { ok: false, why: e.message }; }
    const who = toHex(deal.from);
    if (this.deals.has(who)) return { ok: Buffer.compare(Buffer.from(this.deals.get(who).bytes), Buffer.from(bytes)) === 0, why: 'that node dealt twice', from: who };
    const { runId, holders, needed } = this.run;
    const shaped = acceptCensusDeal(deal, { holders, dealers: this.dealers, runId, needed, curve: this.curve });
    if (!shaped.ok) { this.bad.set(who, shaped.why); return shaped; }
    const opened = this.me ? await openCensusDeal(deal, { ids: this.me.ids, secret: this.secret, curve: this.curve }) : { ok: true, shares: [] };
    if (opened.malformed) { this.bad.set(who, opened.why); return { ok: false, why: opened.why, from: who }; }
    this.deals.set(who, { bytes, deal, shares: opened.ok ? opened.shares : null, unopened: opened.ok ? null : opened.x });
    return { ok: true, from: who };
  }

  /** Check what is held in one batch: a bad deal is dropped here and named to nobody (ruling 21954 on #6273). `ok` is false when one was dropped so. */
  check() {
    const crooked = [];
    const drop = (deal, x) => {
      crooked.push(toHex(deal.from));
      this.bad.set(toHex(deal.from), `a bad share at x ${x}`);
      this.deals.delete(toHex(deal.from));
    };
    // a deal with a point off the curve is no deal (kanban #6274): dropped
    const pointsHold = (deal) => {
      const points = censusPointsHold(deal, this.curve);
      if (!points.ok) { this.bad.set(toHex(deal.from), points.why); this.deals.delete(toHex(deal.from)); }
      return points.ok;
    };
    for (const held of [...this.deals.values()]) if (held.unopened && pointsHold(held.deal)) drop(held.deal, held.unopened);
    let checks = 0;
    if (this.me) {
      const seen = checkDealsBatched({ opened: [...this.deals.values()].map((h) => ({ deal: h.deal, shares: h.shares })), random: this.random, curve: this.curve });
      checks = seen.checks;
      for (const deal of seen.bad) {
        if (!pointsHold(deal)) continue;
        // the batch names the deal; which share it is, is for this node's own log and state
        const held = this.deals.get(toHex(deal.from));
        const wrong = held.shares.find((s) => !censusShareHolds(s, { commitments: deal.commitments, curve: this.curve }));
        drop(deal, wrong.x);
      }
    }
    const { reshare } = this.run;
    if (reshare && this.deals.size) {
      const idsOf = new Map(reshare.dealers.map((h) => [h.key, h.ids]));
      const parts = checkReshareDeals({ deals: [...this.deals.values()].map((h) => ({ deal: h.deal, ids: idsOf.get(toHex(h.deal.from)) })), xs: reshare.xs,
        oldCommitments: reshare.oldCommitments, groupPublicKey: reshare.groupPublicKey, random: this.random, curve: this.curve, complete: this.deals.size === reshare.dealers.length });
      if (!parts.ok) {
        for (const deal of parts.bad) { this.bad.set(toHex(deal.from), 'a reshare deal that is not its dealer\'s part'); this.deals.delete(toHex(deal.from)); }
        return { ok: false, crooked, checks, why: parts.why || 'a reshare deal is not its dealer\'s part: the run goes again without it' };
      }
    }
    return { ok: !crooked.length, crooked, checks };
  }

  /** A reshare's deal set is whole and its parts add up to the key, or this node signs nothing and keeps nothing of it. */
  reshareHolds() {
    const { reshare } = this.run;
    if (this.deals.size !== reshare.dealers.length) return { ok: false, why: `${this.deals.size} of the ${reshare.dealers.length} dealers of that reshare dealt: each part is a term over exactly that set, so the run fails` };
    const idsOf = new Map(reshare.dealers.map((h) => [h.key, h.ids]));
    const parts = checkReshareDeals({ deals: [...this.deals.values()].map((h) => ({ deal: h.deal, ids: idsOf.get(toHex(h.deal.from)) })), xs: reshare.xs, oldCommitments: reshare.oldCommitments,
      groupPublicKey: reshare.groupPublicKey, random: this.random, curve: this.curve });
    return parts.ok ? parts : { ok: false, why: parts.why || 'a reshare deal is not its dealer\'s part' };
  }

  /** The CensusKeyRecord of the deals this node holds, from public data: its transcript hash is the run and that set. Null with no deals. */
  record() {
    const { runId, networkId, epoch, censusHeight, total, threshold, reshare } = this.run;
    const deals = [...this.deals.values()].map((h) => h.deal);
    if (!deals.length) return null;
    const key = reshare ? { ok: true, groupPublicKey: reshare.groupPublicKey } : groupKeyOf(deals.map((d) => ({ commitments: [d.commitments[0]] })), this.curve);
    if (!key.ok) return null;
    return censusRecordOf({ networkId, epoch, censusHeight, runId, setId: censusSetId(deals), groupPublicKey: key.groupPublicKey, total, threshold });
  }

  /** This node's signature on that record. It says one record, once: a second is what names an equivocator. */
  statement() {
    if (this.said) return this.said;
    const record = this.record();
    if (!record) return null;
    const recordId = censusKeyRecordId(record);
    this.said = { node: this.key, recordId, signature: schnorr.sign(recordId, this.secret) };
    return this.said;
  }

  /** Keep the shares, once `statements` show holders of the threshold on the record of the deals this node holds. Absent nodes stop nothing, in a keygen. */
  finish(statements) {
    const { holders, threshold, reshare } = this.run;
    const agreed = censusRecordAgreed({ holders, threshold, statements: statements.filter(Boolean), verify: (sig, digest, key) => schnorr.verify(sig, digest, key) });
    if (!agreed.ok) return agreed;
    const held = [...this.deals.values()];
    const record = this.record();
    if (!record || toHex(censusKeyRecordId(record)) !== toHex(agreed.recordId)) return { ok: false, why: 'the agreed record is not the deals this node holds: fetch the rest from any holder' };
    if (reshare && held.length !== reshare.dealers.length) return { ok: false, why: `${held.length} of the ${reshare.dealers.length} dealers of that reshare dealt: each part is a term over exactly that set, so the run goes again without the absent` };
    // the agreed set may hold a deal this node could not read: it then keeps no share of that key, not a wrong one
    if (this.me && held.some((h) => !h.shares)) return { ok: false, final: true, why: 'a deal of the agreed set does not open here: this node keeps no share of that key' };
    const key = combineCensusKey({ opened: held.map((h) => ({ deal: h.deal, shares: h.shares })), holders: this.dealers, threshold: reshare ? reshare.oldThreshold : threshold, curve: this.curve });
    if (!key.ok) return key;
    if (reshare && toHex(key.groupPublicKey) !== toHex(reshare.groupPublicKey)) return { ok: false, why: 'the parts of that reshare do not add up to the key' };
    if (key.shares.size && checkDealsBatched({ opened: [{ deal: { from: this.key, commitments: key.commitments }, shares: [...key.shares].map(([x, value]) => ({ x, value })) }], random: this.random, curve: this.curve }).bad.length)
      return { ok: false, final: true, why: 'this node\'s shares are not on the agreed key\'s polynomial: it keeps none of them' };
    return { ...key, record, recordId: agreed.recordId, have: agreed.have, equivocated: agreed.equivocated };
  }
}
