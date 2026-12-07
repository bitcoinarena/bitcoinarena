// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE SIGNER NODES' ONE SETTLEMENT OF A LOCK ROUND (W4; FEDERATION.md money flow step
// 5). 2026-09-14 07:22: "a loser loses the stake. The lock is claimed into
// the pool. Winners are paid from that."
//
// "Each signer node then rebuilds one settlement transaction from the public payout
// table. Inputs: every loser's stake lock (`Claim(P)`) ... Outputs: one payout
// contract per qualifier (a pre-expired lock, `refund_pk` = the qualifier's
// key). A signer node signs only the txid it rebuilt itself; one FROST signing covers
// every input."
//
// FROM THIS SIGNER NODE'S OWN RECORD, as the forfeit is: its own signed result for every
// entry, its own no-quorum and ENTRY_VOID records, its own finality - nothing
// waiting inside its window, nothing suspended - and the locks IT verified. The
// decision is protocol's `lockSettlement` (the hold path's own verdict over one
// payout table). Each loser's P is opened by the signer nodes' share conversation and
// must be the scalar of the point that loser's lock names. The transaction is
// rebuilt by the stock client (arena-stake-lock --mode settle, dry), and the signer node
// signs only the 32 bytes it got back.
//
// FEES ARE NOT IN IT. The fee locks' claim hash and §22A's node slots are not
// decided (FEDERATION.md F5); the fee lock expires back to its player as before.
import { feeBpsOf, donationBpsOf, donationInFee } from '../../arena-protocol/src/fee.js';
import { cancelId } from '../../arena-protocol/src/order-book.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { schnorr } from '@noble/curves/secp256k1.js';

import { decodeRoundContract, decodeEntryContract, entryFederation } from '../../arena-protocol/src/contracts.js';
import { takesAnyFederation, runsDisjointRules, latePaysNoPublisher } from '../../arena-protocol/src/constants.js';
import { splitByFederation } from '../../arena-protocol/src/federation-settlement.js';
import { pluginForRound, payoutRuleOfRound } from './plugins.js';
import { heldOutcomes, marketFinalityOf, attestedTable } from './game-market.js';
import { jsonUpTo, BODY_MOST } from './body-read.js';
import { answersUpTo, binaryUpTo, textUpTo } from './peer-read.js';
// A PEER'S SETTLEMENT ANSWER HAS A LIMIT (kanban #2113, #1489 v1-refute-53-s3): #peerCommitments read each peer's POST /settle-commit answer
// with a bare arrayBuffer(), bounded only in time (peerAskMs) - one peer's 256 MiB answer was read whole right before the settlement was
// signed; /settle-share, /settle-sends and /lock-settlement the same. Every answer this settlement reads from a peer now goes through
// answersUpTo (PEER_ANSWER_BYTES, 8 MiB: a send plan, a kept settlement), and the FROST answers - one encoded commitment, one share - and
// a refusal's text are read up to PEER_FROST_BYTES.
export const PEER_FROST_BYTES = 64 * 1024;
/** kanban #2737: how long a settlement summary that did not rebuild is not rebuilt again for a reader */
const SUMMARY_MISS_MS = 10 * 60000;
// a refusal's text, up to the bound (a stand-in answer with no body stream, a test's, is read as it offers itself)
const whyUpTo = async (r) => (r.body === undefined && typeof r.text === 'function' ? r.text() : textUpTo(r, PEER_FROST_BYTES));
import { decodePlayerResult, splitSignedResult } from '../../arena-protocol/src/result.js';
import { lockSettlement, lateLockSettlement, attestedLockSettlement, bookLockSettlement, RESERVE_LATER_PK } from '../../arena-protocol/src/lock-settlement.js';
import { roundSplitBps } from '../../arena-protocol/src/fee-proposal.js';
import { paysReserves, giftsInFeeLock, ROUND_SPLIT_BPS } from '../../arena-protocol/src/reserves.js';
import { bookSettlement } from '../../arena-protocol/src/book-ledger.js';
import { isScalar, marketOfRound } from '../../arena-protocol/src/manifest.js';
import { FORFEIT, VOID, ENTRY_VOID, isQualifier } from '../../arena-protocol/src/payout.js';
import { signShare340, aggregate340, nonceGenerate340, verifyShare340 } from '../../arena-protocol/src/frost-bip340.js';
import { receiptsNeeded } from '../../arena-protocol/src/threshold.js';
import { lockFieldsFromJson } from '../../arena-protocol/src/stake-lock.js';
import { scalarFrom32, FIELD } from '../../arena-protocol/src/shares.js';
import { FINAL, SUSPENDED, PROVISIONALLY_FINAL } from '../../arena-protocol/src/objection.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { windowsOf } from '../../arena-protocol/src/window.js';
import { resultFinality } from './finality.js';
import { encodeCommitments, decodeCommitments, encodeShare, decodeShare, commitmentListRefusal, decodePeerCommitment, peerCommitmentRefusal, leftOffLast, committedIds } from './pool-wire.js';
import { sendPlanToJson, planKey } from './winnings-send.js';
import { askerOrder, eligibleAsker } from './payout.js';
import { REFUSAL } from './settle-backoff.js';
import { RETRY, retryStep, retryBlocks, locksExpired, isFinalRetry } from './settle-retry.js';
import { LOCK_FATE, lockFateStep, lockFateOf, markLockFate, misnamedSigners, spoiltShares } from './forfeit.js';
import { planTakenId, signPlanTaken, countPlanTaken, joinCertificate, splitCertificate, PLAN_TAKEN_BYTES } from './plan-taken.js';
import { PLAN_ASK, SEND_PLAN_ASK_HEADER, sendPlanAskHeaders, checkSendPlanAsk, settleCommitAskBody } from './send-plan-ask.js';
import { commitAsker, shareAsker, spendRefusal, OWN } from './asker-pairs.js';
import { askPeers, PEER_ASK_MS, PEER_READ_MS, PEER_GRACE_MS } from './peer-ask.js';
import { NoncePool, SignerLists, sharesRefused, BOUND_ELSEWHERE, PAIRS_PER_KEY } from './nonce-pool.js';

/**
 * THE SHARE A ROUND SETTLES WITH IS THE ONE OF THE KEY ITS LOCKS NAME (kanban #4450, ruling #4450 comment 13470 (4)): a committee's key may
 * be made again under a later key epoch, and a seat then serves the newest - but a lock made before that names the older key, and is
 * settled by it if it can still sign (its holders there), or goes back by expiry.
 * ONE KEY PER ROUND (kanban #4461, ruling #4472 1): of the claim keys the round's verified locks (stake and fee) name, the one of the LOWEST key
 * epoch (dkg.claimKeyEpoch) - the same at every seat that holds the same lock set, never the first row in a seat's own order. A key this seat
 * knows no epoch of counts as the lowest (an older epoch it took no part in, so it cannot sign by it: the round is not settled here); ties by the
 * key's bytes. A round with no lock here: null (the key the seat serves).
 */
export function roundLockKeyOf(round, roundIdBytes, dkg = null, nodes = null) {
  const keys = new Map();
  try {
    for (const { entryId } of round.entriesOf(roundIdBytes)) {
      for (const l of [round.stakeLock(entryId), typeof round.feeLock === 'function' ? round.feeLock(entryId) : null]) {
        if (!l || !l.fields) continue;
        let f; try { f = lockFieldsFromJson(l.fields); } catch { continue; }
        if (f && f.claimPk instanceof Uint8Array) keys.set(toHex(f.claimPk), f.claimPk);
      }
    }
  } catch { /* none read */ }
  if (keys.size <= 1) return keys.size ? [...keys.values()][0] : null;
  let nodesOf = nodes;
  if (!nodesOf) { try { const row = round.get(roundIdBytes); nodesOf = row ? decodeRoundContract(new Uint8Array(row.contract)).nodes : null; } catch { nodesOf = null; } }
  const epochOf = (pk) => { try { const e = dkg && nodesOf && typeof dkg.claimKeyEpoch === 'function' ? dkg.claimKeyEpoch(nodesOf, pk) : null; return Number.isInteger(e) ? e : -1; } catch { return -1; } };
  return [...keys.entries()].map(([hex, pk]) => ({ hex, pk, e: epochOf(pk) }))
    .sort((x, y) => (x.e !== y.e ? (x.e < y.e ? -1 : 1) : x.hex < y.hex ? -1 : x.hex > y.hex ? 1 : 0))[0].pk;
}
/** kanban #4461 (ruling #4472 3): does this lock row name another claim key than the round's? Such a lock is no entry of the round (a gone stake). */
export function offRoundKey(lockRow, claimPk) {
  if (!lockRow || !lockRow.fields || !(claimPk instanceof Uint8Array)) return false;
  try { return toHex(lockFieldsFromJson(lockRow.fields).claimPk) !== toHex(claimPk); } catch { return false; }
}
export function roundKeyHeld(dkg, round, roundIdBytes, nodes, claimPk = roundLockKeyOf(round, roundIdBytes, dkg, nodes)) {
  if (claimPk instanceof Uint8Array && claimPk.length === 33) return dkg.signerNodeFor(nodes, { claimPk });
  return dkg.signerNodeFor(nodes);
}
// the payouts of an accepted settlement kept as rows (GET /donations, GET /reserves): a walk-away's donation keys and a market's reserve
// AND THE WEBSITE THAT BROUGHT AN ENTRY (kanban #676: "total referrer fees accumulated" on the explorer's metrics): its 'frontend' payout is a row
// under the website's payout key, listed as 'website', so the seats can say what each website earned (GET /referral-fees)
const SETTLEMENT_ROW_KINDS = new Set(['donation key', 'reserve', 'frontend']);

// WHO THE FEE LOCKS PAID: the signer nodes, and a market's donation keys - named apart
const feeLine = (payouts) => {
  const part = (kind) => { const p = payouts.filter((x) => (x.kind === 'donation key') === kind); return [p.length, p.reduce((t, x) => t + x.msat, 0n)]; };
  const [n, nodes] = part(false); const [d, gifts] = part(true);
  return `${n} signer node(s) ${nodes} msat${d ? ` and ${d} donation key(s) ${gifts} msat` : ''}`;
};

// THE NONCE PAIRS KEPT PER SETTLEMENT (kanban #1489, #2044): each /settle-commit hands out a pair of its own, in nonce-pool.js - the forfeit's
// and the winnings send's rule. The oldest went past 64, so a stranger who asked 65 commitments between an honest commit and its share pushed
// the honest pair out at every seat and the losers' locks were never settled. Now spent and old pairs make room first, then one young unspent
// pair at random, never of the oldest quarter and never the seat's own; the pool is wide.
export const PAIRS_KEPT = PAIRS_PER_KEY;
const listKey = (commitments) => commitments.map((c) => `${c.id}:${toHex(c.hiding)}:${toHex(c.binding)}`).sort().join('|');
// `code` (settle-backoff.js REFUSAL, kanban #1186): what a sweep decides by - never the text
const refuse = (why, status = 409, code = null, more = {}) => ({ ok: false, status, why, ...(code ? { code } : {}), ...more });
const outpointOf = (s) => { const [txid, idx] = String(s).split(':'); return { txid: fromHex(txid), outIdx: BigInt(idx) }; };

/** How often the backfill tries a recovered round it could not rebuild before it marks it checked. */
export const BACKFILL_TRIES = 4;
/** ...counted at most once per this many ms, whatever the seat restarts: 6 h, the backfill's own clock. */
export const BACKFILL_TRY_GAP_MS = 6 * 3600 * 1000;
export const SUBMITTING = 'SUBMITTING';
/** The txid a round that takes any federation keeps its moves under: it has one transaction per federation (2026.0.3). */
export const FEDERATIONS_TXID = 'federations';
export const ACCEPTED = 'ACCEPTED';
export const REFUSED = 'REFUSED';

/**
 * THE ROUND'S SETTLEMENT ROW, ONE TRANSITION FUNCTION (kanban #1171, the 2026-11-06 state-machine audit): none -> SUBMITTING -> ACCEPTED | REFUSED,
 * REFUSED -> SUBMITTING (signed again) | ACCEPTED (found landed). ACCEPTED is final. ACCEPTED only on what the guardians hold (`verified`: the payouts
 * stored and the claimed locks gone, or the federation found it in) - a submit the guardians pre-validated is not a landed one (two askers, F and F',
 * both got Ok and only one landed). REFUSED only once every txid this seat signed or was handed was asked (`checkedAll`). Answers { ok, why }.
 */
const ROW_EDGES = Object.freeze({ none: [SUBMITTING], SUBMITTING: [SUBMITTING, ACCEPTED, REFUSED], REFUSED: [SUBMITTING, ACCEPTED, REFUSED], ACCEPTED: [] });
export function settlementRowStep(held, next) {
  const from = held && held.state ? held.state : 'none';
  if (!(ROW_EDGES[from] || []).includes(next.state)) return { ok: false, why: `a settlement row goes ${from} -> ${(ROW_EDGES[from] || []).join(' | ') || 'nowhere (final)'}, not -> ${next.state}` };
  if (next.state === ACCEPTED && !next.verified) return { ok: false, why: 'ACCEPTED only on what the guardians hold, not on a pre-validated submit' };
  if (next.state === REFUSED && !next.checkedAll) return { ok: false, why: 'REFUSED only after every txid this seat signed or was handed was asked' };
  return { ok: true };
}

/** Whether a round's stake is a federation stake lock (and so settled here). */
export const locksStake = (contract) => contract.federationId instanceof Uint8Array
  && (contract.federationId.some((b) => b !== 0) || takesAnyFederation(contract)) && contract.stakeMsat > 0n;

const NO_FEES = { ppm: 0n, baseMsat: 0n };
// THE LATE SENDERS KEPT IN MEMORY AT MOST (kanban #1518); the oldest goes past it and is rebuilt from the store when asked again
const LATE_SENDERS_MAX = 4096;
// THE BUILDS KEPT ARE BOUNDED (kanban #4246, audit #4138 q92-longrun-settle-1): `built` kept every settlement a seat ever built - message bytes,
// plan, claims with the opened loser preimages - for the life of the process (6000 rounds ~12 MB of message bytes alone, measured), while byPlan
// beside it keeps 4096. A build set again moves to the newest end; past BUILT_MAX the oldest is dropped (asked again, it is built again - from
// byPlan while that still holds it).
const BUILT_MAX = 4096;
class BoundedMap extends Map {
  constructor(max) { super(); this.max = max; }
  set(k, v) { if (this.has(k)) this.delete(k); super.set(k, v); if (this.size > this.max) this.delete(this.keys().next().value); return this; }
}
/**
 * A ROUND THAT TAKES ANY FEDERATION, SETTLED (2026.0.3): its plan decided once - lockSettlement with no fee, since
 * every federation prices its own (splitByFederation) - and split into one balanced transaction per federation. `args`:
 * lockSettlement's; `federationOf(outpoint)` -> the federation hex a claimed lock is in; `feesOf(fidHex)` -> its fee rule.
 */
// `reserveKeyOf(fidHex)`: each federation's reserve key, for a protocol-27 round's reserves line (kanban #1486) - planned to RESERVE_LATER_PK
/** How long an empty any-federation split is kept for GET /lock-settlement, and how many rounds' splits (kanban #3038). */
export const FED_SUMMARY_MISS_MS = 30000, FED_SUMMARY_MOST = 512;
// kanban #3312 (audit settle a5-3-1): a settled round's split (every row ACCEPTED, the split not empty) is final - kept apart, up to this many rounds,
// so a stranger reading 513 settled rounds in turn no longer pushes each out of the 512 before it is read again
export const FED_SUMMARY_SETTLED_MOST = 20000;
export function federationPlans(args, { federationOf, feesOf, reserveKeyOf = null }) {
  const plan = lockSettlement({ ...args, fees: NO_FEES });
  if (!plan.ok) return { ok: false, why: plan.why };
  if (plan.nothing) return { ok: false, why: plan.why, ...(plan.noFill ? { code: REFUSAL.NOTHING_CLAIMED } : {}) };
  // from protocol 33 a federation's fee locks whose fee part pays no signer node stay unclaimed (kanban #2983)
  const split = splitByFederation(plan, { roundId: args.roundId, federationOf, feesOf, reserveKeyOf,
    unreachedFeesStay: !!(args.contract && runsDisjointRules(args.contract.protocolVersion)) });
  if (!split.ok) return { ok: false, why: split.why };
  return { ok: true, plan, split };
}

// A PLAN NAMED BY EVERYTHING IN IT (NODE-OPT-1648): claims, payouts, nonce, the claim key and the seat it names - bigints
// as decimal, bytes as hex - so an identical plan has the identical name and any change in it a different one.
const planFingerprint = (plan, claimPk, signerNode) => JSON.stringify({ c: plan.claims, p: plan.payouts, n: plan.nonce, k: claimPk, s: signerNode },
  (k, v) => (typeof v === 'bigint' ? `${v}n` : v instanceof Uint8Array ? toHex(v) : v));

/** What a settlement plan moved, as /lock-settlement and /settled answer it (W6). */
function planSummary(txid, p) {
  return {
    txid,
    claims: p.claims.map((c) => ({ kind: c.kind || 'stake', msat: String(c.amountMsat) })),
    payouts: p.payouts.map((x) => ({ kind: x.kind || 'qualifier', pk: toHex(x.payoutPk), msat: String(x.msat), feeMsat: String(x.feeMsat),
      ...(x.donation ? { donation: x.donation.lnurl || x.donation.label || "a key" } : {}) })),
    // A WALK-AWAY'S REMAINDER (RULED 2026-09-30): what went 75% to the sitting signer nodes and 25% to the donation set.
    remainder: p.remainder ? { nodesMsat: String(p.remainder.nodesMsat), donationMsat: String(p.remainder.donationMsat),
      signerNodes: p.remainder.sitting, recipients: p.remainder.recipients, heldMsat: String(p.remainder.heldMsat || 0n) } : null,
    poolMsat: String(p.poolMsat), inputFeesMsat: String(p.inputFeesMsat), paidMsat: String(p.paidMsat),
    outputFeesMsat: String(p.outputFeesMsat || 0n), unspentMsat: String(p.unspentMsat || 0n), stakeWhy: p.stakeWhy || null,
    // THE POOL: qualifiers not paid, each with why (no address - its share split over those who named one).
    pooled: (p.unpaid || []).filter((u) => !/fee share/.test(u.why)).map((u) => ({ pk: toHex(u.pubkey), owedMsat: String(u.owedMsat), why: u.why })),
    feePoolMsat: String(p.feePoolMsat || 0n), feeInputFeesMsat: String(p.feeInputFeesMsat || 0n), feePaidMsat: String(p.feePaidMsat || 0n),
    feeHole: p.feeHole ? p.feeHole.why : null,
    // THE LOCKS LEFT OUT (kanban #4323, ruling #4360 C): a loser whose P could not be opened - its lock expires back to it
    ...(p.unopened ? { unopened: p.unopened.map((u) => ({ pk: toHex(u.pubkey), msat: String(u.amountMsat), why: u.why })) } : {}),
  };
}

// HOW OFTEN A SEAT PULLS THE OTHER SEATS' CANCELS (kanban #576): only for a round it holds an entry of - a cancel is kept only for an
// entry this seat holds - and at most once per CANCEL_CARRY_MS for each round. Pulled from every peer on every plan, the attested rounds
// cost each test host seat ~100 GET /cancels a second (measured 2026-10-22 10:5xZ on seat 1: 2,985 in 30 s).
export const CANCEL_CARRY_MS = 30000;
export function cancelCarryDue(carried, key, nowMs, entries, everyMs = CANCEL_CARRY_MS) {
  if (!entries) return false;
  const last = carried.get(key);
  if (last !== undefined && nowMs - last < everyMs) return false;
  carried.set(key, nowMs);
  if (carried.size > 4096) for (const [k, t] of carried) if (nowMs - t >= everyMs) carried.delete(k);
  return true;
}

// A PLAN THAT CANNOT REACH ITS SIGNATURES (kanban #970): seats that hold no such series refuse for as long as the series is gone, and a
// round of a dropped posting was offered 120 times a restart, on every seat (24,271 lines in one seat's log). A seat just restarted
// may still be reading the series, so a few offers stay: 16 are about 11 minutes. A restart asks again, so no round is given up for good.
export const PLAN_OUT_OF_REACH_OFFERS = 16;
// THE DEADLINE G (kanban #4323, ruling #4408 2): final_after + 30 min, the same instant at every seat. Before it a loser's lock whose P this seat
// could not open holds the build; from it the plan carries every claimed loser's P, and a lock no seat holds a P for is left out.
export const GATHER_DEADLINE_MS = 30n * 60n * 1000n;
// THE P'S A COMMIT ASK CARRIES (ruling #4408 3-4): POST /settle-commit's body, JSON { opened: [[entry hex, P hex]], leftOut: [player key hex] }
export const CARRIED_MOST = 256;
export const OPENED_TOKEN = /opened=([0-9a-f]{64}):([0-9a-f]{64})/g;
/** A commit ask's carried body, decoded and bounded, or null. */
export function decodeCarried(bytes) {
  if (!(bytes instanceof Uint8Array) || !bytes.length) return null;
  let j;
  try { j = JSON.parse(Buffer.from(bytes).toString('utf8')); } catch { return null; }
  if (!j || typeof j !== 'object') return null;
  const hex64 = (x) => typeof x === 'string' && /^[0-9a-f]{64}$/.test(x);
  const opened = Array.isArray(j.opened) ? j.opened.slice(0, CARRIED_MOST).filter((x) => Array.isArray(x) && hex64(x[0]) && hex64(x[1])) : [];
  const leftOut = Array.isArray(j.leftOut) ? j.leftOut.slice(0, CARRIED_MOST).filter(hex64) : [];
  return { opened, leftOut };
}
export function planOutOfReach({ agreed, needed, refused = [] }) {
  const gone = refused.filter((r) => /holds no such series/.test(String(r))).length;
  return gone > 0 && agreed + refused.length - gone < needed;
}

export class LockSettlement {
  /**
   * `dkg` holds this signer node's share of the round's claim key; `port` is the
   * federation (arena-stake-lock); `stakeSecrets` opens a loser's P with the other
   * signer nodes; `peersFor(rid)` names the other settlement signer nodes' bases.
   */
  constructor(round, { dkg, port, curve, random, stakeSecrets, peersFor = () => [], fetcher = (u, o) => fetch(u, o),
    signerNodesFor = (rid, contract) => ({ gameVerify: contract.nodes, settlement: contract.nodes }), winnings = null,
    turnClock = null, donationSetFor = null, donationTargetFor = null, orderBook = null, now = () => Date.now(), conflictsFor = null,
    reserveKeyFor = null, feesFor = null, peerAskMs = PEER_ASK_MS, peerReadMs = PEER_READ_MS, peerGraceMs = PEER_GRACE_MS, lockSetContested = null,
    pickResync = null, finalityOf = resultFinality, publicationPull = null } = {}) {
    this.round = round;
    // THE SERIES' PUBLICATION PROOF PULLED BEFORE A SETTLEMENT IS BUILT (server.js pullSeriesPublication, kanban #2638): `publicationPull(rid)`
    // asks the round's peers for a proof this seat lacks, so every seat of a series' paying round builds the same publisher line
    this.publicationPull = publicationPull;
    // A CONTESTED LOCK SET (ruling #2587, kanban #2606; server.js -> lock-set-book.js contested): `lockSetContested(rid)` true when two standing
    // certificates over different sets of a protocol-28 head-to-head round reached this seat. The round is VOID: no settlement of either side is
    // built, committed to or signed here - every lock goes back by forfeit (lock-set-book.js lockOut)
    this.lockSetContested = lockSetContested;
    // A POOL'S PLAIN PICKS WHOSE LOCKS NEVER REACHED THIS SEAT, PULLED FROM ITS PEERS (server.js pullPickLocks, kanban #1790, #2198, #2293):
    // `pickResync(rid)` -> whether one became stake-seen here; run by bookResync, so a peer down across the close is asked again later
    this.pickResync = pickResync;
    // HOW LONG A SEAT IS WAITED FOR (peer-ask.js, kanban #1061)
    this.peerAskMs = peerAskMs;
    this.peerReadMs = peerReadMs;
    this.peerGraceMs = peerGraceMs;
    // THE FEES IN FORCE AT A ROUND (funding-book.js feesAt): `feesFor(contract)` -> the fee set at its census height. A
    // version-11 round's node fee and every round's website share are settled from it; unset, today's
    this.feesFor = feesFor;
    // A FEDERATION'S RESERVE KEY (server.js `reserveKeyFor(fedHex)`, async): where a market's protocol reserve is paid
    this.reserveKeyFor = reserveKeyFor;
    // `conflictsFor` is no longer consulted (§5A.13, ruled 2026-10-14): no player declares an operator
    this.conflictsFor = conflictsFor;
    this.now = now;
    // THE ROUND'S SIGNED DONATION SET (server.js `donationSetFor`): where a walk-away's claimed lock sends its 25%.
    this.donationSetFor = donationSetFor;
    // A ROUND'S DONATION TARGET (server.js `donationTargetFor`: the network's set and its game's): where a market's donation,
    // held in its fee locks until the market resolves, is paid
    this.donationTargetFor = donationTargetFor;
    // THE MARKET ORDER BOOK (comment 1127): a round whose entries are orders settles from its certified batches
    this.orderBook = orderBook;
    // HOW THIS SIGNER NODE READS A RUN'S FINALITY - `resultFinality`; a test may hand another view (a test aid, as
    // `finality.rerunMs` is), since two signer nodes that agree on a run cannot hold a valid objection against it.
    this.finalityOf = finalityOf;
    // WHOSE TURN IT IS TO COMBINE (M3.3-19's clock): the round's beacon height and this node's chain tip, or null.
    this.turnClock = turnClock;
    // WINNINGS ALWAYS SENT (winnings-send.js): when given, a qualifier who named an address is paid by send, not collect.
    this.winnings = winnings;
    // THE ROUND'S SITTING SIGNER NODES BY POOL (Pick A): who the fee locks pay, §22A's weights.
    this.signerNodesFor = signerNodesFor;
    this.dkg = dkg;
    this.port = port;

    this.curve = curve;
    this.random = random;
    this.stakeSecrets = stakeSecrets;
    this.peersFor = peersFor;
    this.fetcher = answersUpTo(fetcher);
    this.built = new BoundedMap(BUILT_MAX);   // round id hex -> the settlement this signer node rebuilt (kanban #4246: the newest BUILT_MAX)
    this.summaries = new Map();      // round id hex -> what its settlement moved, rebuilt after a restart
    this.summaryMisses = new Map();  // round id hex -> when its rebuild last did not match its kept moves (kanban #2737)
    this.byPlan = new Map();         // round id hex -> { fp, built }: the last build and the plan it was built for
    this.planCertificates = new Map(); // round id hex [:late entry hex] -> { planId, certificate } the seats signed
    this.planRetries = new Map();    // round id hex -> how often a peer refused the send plan
    this.retryTimers = new Set();
    // round id hex [:late entry | :fed:federation] -> the pairs handed out for its settlement, each { message, hiding, binding, commitment, at, own, asker, list, share }
    // (nonce-pool.js, kanban #1489, #2044; a pool per asker, kanban #2386); an unspent pair is surely kept for one commit ask and its share ask, twice over
    this.pairHoldMs = 2 * (this.peerAskMs + this.peerGraceMs);
    this.pairs = new NoncePool({ holdMs: () => this.pairHoldMs });
    this.fees = new Map();           // round id hex -> the guardians' fee rule, read once
  }

  /** EVERY ENTRY OF THE ROUND, AS THIS SIGNER NODE HOLDS IT - or why the round still waits. */
  entriesOnRecord(roundIdBytes, contract) {
    const entries = [];
    const leftOut = [];
    for (const { entryId, entry } of this.round.entriesOf(roundIdBytes)) {
      // A STAKE THIS SIGNER NODE NEVER SAW COMMITTED IS NOT IN THE ROUND (§23.1 step 5: play begins
      // only after it). With pick (a), a round whose gate mints counts a stake only with its
      // fee lock, so an entry that brought none never reaches this set.
      if (this.round.stakeSeen && !this.round.stakeSeen(entryId)) continue;
      const base = { entryId, pubkey: entry.playerPubkey, stakeMsat: entry.stakeMsat, feeMsat: entry.feeMsat, donationMsat: entry.donationMsat,
        feePreimage: entry.feePreimage, ...(entry.frontendPk ? { frontendPk: entry.frontendPk } : {}) };   // the website that brought it (item 7)
      const nq = this.round.noQuorum ? this.round.noQuorum(entryId) : null;
      // §13C's FORFEIT is proven equivocation (§13B): claimed like a walk-away's when nobody qualifies ((b))
      const proven = () => typeof this.round.provenEquivocation === 'function' && this.round.provenEquivocation(roundIdBytes, entryId);
      // AN OUTAGE VOID LATER DECIDED FORFEIT ON TWO FIRST MARKS (kanban #2318, ruled 2026-09-12): the Void stays as
      // history and the entry is FORFEIT - read in the forfeit door's order (forfeit.js: two first marks or the stored
      // no-quorum FORFEIT before the Void), so this seat lists it as a seat without the Void does, and its lock is
      // claimed like a walk-away's (ruling 2026-10-04 (b)), never left to return to the equivocator at expiry.
      const voided = !!(this.round.entryVoid && this.round.entryVoid(entryId));
      const twoFirst = voided && typeof this.round.twoFirstMarks === 'function' && !!this.round.twoFirstMarks(roundIdBytes, entryId);
      if ((nq && nq.outcome === FORFEIT) || twoFirst) { entries.push({ ...base, outcome: FORFEIT, score: 0, ...(proven() ? { atTheDoor: true } : {}) }); continue; }
      if (voided) { entries.push({ ...base, outcome: ENTRY_VOID, score: 0 }); continue; }
      if (nq && nq.outcome === VOID) { entries.push({ ...base, outcome: VOID, score: 0 }); continue; }
      const standing = this.finalityOf(this.round, roundIdBytes, entryId);
      if (standing.state === VOID) { entries.push({ ...base, outcome: VOID, score: 0 }); continue; }
      // A RE-RUN WINDOW THAT CLOSED ON PROVEN EQUIVOCATION (§13A, §13C, RULED 2026-09-24): FORFEIT on the finality
      // itself, as VOID is above - no stored no-quorum record needed. A stored one was already taken, once, above.
      if (standing.state === FORFEIT) { entries.push({ ...base, outcome: FORFEIT, score: 0, ...(proven() ? { atTheDoor: true } : {}) }); continue; }
      // AN ENTRY STILL IN ITS RE-RUN WINDOW IS LEFT OUT, AND THE ROUND SETTLES WITHOUT IT (§13A, RULED 2026-09-24,
      // slice C3a): SUSPENDED, or PROVISIONALLY_FINAL on a re-run. It is not in the payout table, and its lock is neither
      // claimed nor forfeited here; what becomes of it after is `lockAfterSettlement`'s to say.
      // BUT NOT ON AN OBJECTION NOBODY HAS CHECKED YET (kanban #4280, audit #4138): POST /objection is open to anyone and the pending row is
      // written before the bundle is looked at - a stranger's junk timed before final_after left the leader out of the round's one settlement
      // (stake back only, no share) and was refused a moment later. Until its check answers, nothing is settled: junk only delays (#1225)
      if (standing.state === SUSPENDED && standing.pendingObjection)
        return refuse(`nothing is settled while an objection to ${toHex(entryId).slice(0, 16)} is still being checked`);
      if (standing.state === SUSPENDED || (standing.state === PROVISIONALLY_FINAL && standing.rerun)) {
        leftOut.push({ entryId, why: 'left out of the round\'s settlement: still in its re-run window' });
        continue;
      }
      if (standing.state !== FINAL)
        return refuse(`nothing is claimed while a run is not final with its window closed: ${toHex(entryId).slice(0, 16)} is `
          + `${standing.state || 'without a result'}${standing.why ? ` (${standing.why})` : ''}`);
      const mine = this.round.results(roundIdBytes, entryId).find((r) => toHex(r.nodePubkey) === toHex(this.round.pubkey));
      if (!mine) return refuse(`this signer node signed no result for ${toHex(entryId).slice(0, 16)}, so it settles nothing`);
      const r = decodePlayerResult(splitSignedResult(mine.bytes).body);
      // A WALK-AWAY, AS ONLY THIS STORE KNOWS IT (RULED 2026-09-30): FORFEIT at the §15 door - no first mark held
      // here, or a first mark past the line already recorded FORFEIT. Its lock is never a refund (lock-action.js). The
      // other FORFEITs above - no quorum, proven equivocation - are left unmarked and keep the no-qualifier expiry.
      // AND A PROVEN EQUIVOCATOR (§13B at any tickRULED 2026-10-04 (b): "Claim the proven
      // equivocator's lock like a walk-away's, 75% to the sitting seats and 25% to the donation set. Do not leave it
      // unclaimed for return at the 144-block expiry"): marked as the walk-away is, so with a qualifier its lock is
      // claimed into the pool like any loser's, and with nobody qualified it is claimed into the remainder split.
      const equivocated = r.outcome === FORFEIT && typeof this.round.provenEquivocation === 'function'
        && this.round.provenEquivocation(roundIdBytes, entryId);
      // AND A COPIED RUN (§13D, kanban #3612: "exactly the §13B FORFEIT path ... never back to the copier"): marked the same way
      const copied = r.outcome === FORFEIT && typeof this.round.copiedRun === 'function' && !!this.round.copiedRun(roundIdBytes, entryId);
      const atTheDoor = equivocated || copied || (r.outcome === FORFEIT
        && (!this.round.firstMarkHeld(roundIdBytes, entryId) || !!(this.round.startForfeit && this.round.startForfeit(entryId))));
      entries.push({ ...base, outcome: r.outcome, score: r.score, ...(atTheDoor ? { atTheDoor } : {}) });
    }
    void contract;
    return { ok: true, entries, leftOut };
  }

  /**
   * WHAT BECOMES OF ONE ENTRY'S LOCK ONCE THE ROUND HAS SETTLED (slice C3a), from what is kept: the outpoints the round's
   * settlement claimed, and the entry's finality now. Claimed there, it was a loser at the close. Left out, it was still
   * in its re-run window, and: VOID returns to the player at its expiry - nobody acts; FORFEIT, or FINAL and not a
   * qualifier, is claimed in the round's second settlement (C3b, not built); a qualifier gets its stake back by its own
   * forfeit - stake back only, no share of the pool (RULED 2026-09-24).
   */
  lockAfterSettlement(roundIdBytes, entryIdBytes) {
    const moves = this.round.lockSettlementMoves(roundIdBytes);
    if (!moves) return { claimed: false, why: 'the round has not settled its locks yet' };
    const lock = this.round.stakeLock(entryIdBytes);
    if (!lock) return { claimed: false, why: 'this signer node verified no stake lock for that entry' };
    if ((moves.claims || []).includes(String(lock.outpoint))) return { claimed: true, why: 'claimed in the round\'s settlement' };
    const late = this.round.lateLockSettlement ? this.round.lateLockSettlement(roundIdBytes, entryIdBytes) : null;
    if (late && late.state === ACCEPTED) return { claimed: true, why: 'claimed in the round\'s second settlement' };
    const standing = this.finalityOf(this.round, roundIdBytes, entryIdBytes);
    if (standing.state === SUSPENDED || (standing.state === PROVISIONALLY_FINAL && standing.rerun))
      return { claimed: false, why: 'left out of the round\'s settlement: still in its re-run window' };
    if (standing.state === VOID || standing.state === ENTRY_VOID)
      return { claimed: false, why: 'VOID: nothing acts, and the lock returns to the player at its expiry' };
    if (standing.state === FORFEIT) return { claimed: false, why: 'claimed in the round\'s second settlement, not built yet' };
    if (standing.state === FINAL) {
      const row = this.round.get(roundIdBytes);
      const mine = this.round.results(roundIdBytes, entryIdBytes).find((r) => toHex(r.nodePubkey) === toHex(this.round.pubkey));
      const r = mine ? decodePlayerResult(splitSignedResult(mine.bytes).body) : null;
      const minScore = row ? decodeRoundContract(new Uint8Array(row.contract)).minScore : Infinity;
      if (r && isQualifier(r, minScore))
        return { claimed: false, why: 'a qualifier: its stake comes back by its own forfeit - stake back only, no share' };
      return { claimed: false, why: 'claimed in the round\'s second settlement, not built yet' };
    }
    return { claimed: false, why: `not decided: ${standing.state || 'without a result'}` };
  }

  /**
   * A LATE LOSER'S SECOND SETTLEMENT, AS THIS SIGNER NODE REBUILDS IT (§13A; RULED 2026-09-24, slice C3b-1): only
   * after the round's own settlement is ACCEPTED, for an entry it did not claim that has since ended FINAL and FAILED, or
   * FORFEIT - never while it is still in its re-run window. The plan is `lateLockSettlement` over the shares that
   * settlement kept; the P opened as for any loser; one transaction per (round, entry), its own nonce.
   */
  /**
   * THE PORT OF THIS ROUND'S FEDERATION (RULED 2026-10-13: "Every node serves every federation"): a
   * router's own port for the round's federation, else the one port this node has, as before.
   */
  async portFor(roundIdBytes) {
    const p = this.port;
    if (!p || typeof p.forFederation !== 'function') return p;
    const row = this.round.get(roundIdBytes);
    if (!row) return p;
    const c = decodeRoundContract(new Uint8Array(row.contract));
    return (await p.forFederation(toHex(c.federationId))) || p;
  }

  /**
   * THE PORT A LATE LOSER'S SETTLEMENT IS IN (kanban #1172): a round in one federation, that one; a round that takes any federation, the late loser's
   * entry's federation - its lock is there, and the winners' payouts are to keys, the same in every federation. null when it names none reachable.
   */
  async latePort(roundIdBytes, entryIdBytes) {
    const row = this.round.get(roundIdBytes);
    const c = row ? decodeRoundContract(new Uint8Array(row.contract)) : null;
    if (!c || !takesAnyFederation(c)) return this.portFor(roundIdBytes);
    const raw = this.round.entry(entryIdBytes);
    let ef = null;
    try { ef = raw ? entryFederation(c, decodeEntryContract(new Uint8Array(raw))) : null; } catch { ef = null; }
    return ef && ef.ok ? this.portForFederation(toHex(ef.federationId)) : null;
  }

  /** THE PORT OF ONE FEDERATION by its id hex (2026.0.3): a router's port for it, else the one port this node has. */
  async portForFederation(fid) {
    const p = this.port;
    if (!p || typeof p.forFederation !== 'function') return p;
    return (await p.forFederation(String(fid).toLowerCase())) || null;
  }

  /**
   * ONE FEDERATION'S SETTLEMENT BYTES of a round that takes any federation (2026.0.3): that federation's part of the split -
   * its claimed locks (each loser's P opened as message() opens it), its payouts, its nonce - built by that federation's port.
   */
  async fedMessage(roundIdBytes, fid) {
    { const held = this.#contestedHold(roundIdBytes); if (held) return held; }
    const key = `${toHex(roundIdBytes)}:fed:${String(fid).toLowerCase()}`;
    const kept = this.built.get(key);
    if (kept) return kept;
    await this.#pullPublication(roundIdBytes);
    const got = await this.planOf(roundIdBytes);
    if (!got.ok) return got;
    if (!got.anyFed) return refuse('that round settles in its one federation: it has no per-federation settlement');
    // A PEER KEEPS THE SPLIT TOO (kanban #1838, merged in #1489 onto #1576's fed_lock_split): a seat that builds a federation's bytes for the
    // combiner holds the round ACCEPTED only once every federation of the split is, as the combiner does
    if (this.round.putFedLockSplit && Array.isArray(got.split.settlements)) this.round.putFedLockSplit(roundIdBytes, got.split.settlements.map((x) => x.federation));
    const s = got.split.settlements.find((x) => x.federation === String(fid).toLowerCase());
    if (!s) return refuse(`that round's settlement moves nothing in federation ${String(fid).slice(0, 16)}`, 404);
    const claims = [], openedP = [];   // openedP: [entry id, P] of each claimed loser (kanban #4323, ruling #4408)
    for (const c of s.claims) {
      if (c.kind === 'fee') { claims.push(c); continue; }
      const entryId = got.lockEntry.get(toHex(c.pubkey));
      const opened = await this.stakeSecrets.open({ roundId: roundIdBytes, entryId, needed: receiptsNeeded(got.contract.settlementSlots) });
      if (!opened.ok) {
        // ONE LOSER NEVER FREEZES A ROUND (kanban #4323, ruling #4360 C): a lock whose gathered shares do not open it is left out and the round planned again
        if (opened.definitive && this.#leaveOut(roundIdBytes, c.pubkey, opened.why)) return this.fedMessage(roundIdBytes, fid);
        if (!opened.definitive && this.#pastG(got.contract) && this.#leaveOutUnheld(roundIdBytes, c.pubkey, entryId, opened.why)) return this.fedMessage(roundIdBytes, fid);
        return refuse(`a loser's P could not be opened: ${opened.why}`);
      }
      claims.push({ ...c, preimage: opened.preimage }); openedP.push([entryId, opened.preimage, c.pubkey]);
    }
    const port = await this.portForFederation(fid);
    if (!port || typeof port.settle !== 'function') return refuse(`this signer node cannot reach federation ${String(fid).slice(0, 16)}, so it builds nothing there`);
    const tx = await port.settle({ claimPk: got.claimPk, claims, payouts: s.payouts, nonce: s.nonce });
    const built = { ok: true, message: fromHex(tx.message), txid: tx.txid, settlement: s, plan: got.plan, claims, claimPk: got.claimPk,
      signerNode: got.held.signerNode, needed: receiptsNeeded(got.contract.settlementSlots), federation: String(fid).toLowerCase(),
      nodes: got.contract.nodes,   // THE COMMITTEE THE LIST IS CHECKED AGAINST (kanban #2247, #2260): its size bounds the ids, its public shares judge each share
      ...this.#carryOf(roundIdBytes, got.contract, openedP) };
    this.built.set(key, built);
    return built;
  }

  /**
   * What each federation's settlement of a round that takes any federation moved, as this node holds it (GET /lock-settlement):
   * each row, and with `moved` its transaction's payouts in their order (the out_idx a winner redeems by, 2026.0.3 step 7),
   * rebuilt from the round's plan once a row is ACCEPTED - the same plan every signer node signed.
   */
  async fedSummary(roundIdBytes, { moved = false } = {}) {
    const rows = this.round.fedLockSettlementsOf ? this.round.fedLockSettlementsOf(roundIdBytes) : [];
    if (!moved || !rows.some((r) => r.state === ACCEPTED)) return rows;
    // KEPT, NOT REBUILT PER READ (kanban #3038, audit settle r3-1, gap in #2737): every public GET /lock-settlement of a settled any-federation round
    // ran planOf (entries, finality, locks, committee, each federation's fees, the split) again. The split is kept per round while its federation
    // rows are unchanged - a split that came out empty for FED_SUMMARY_MISS_MS only - at most FED_SUMMARY_MOST rounds
    if (!this.fedSummaries) this.fedSummaries = new Map();
    const rid = toHex(roundIdBytes), rowsKey = JSON.stringify(rows.map((r) => [r.federation, r.state, r.txid || null]));
    if (!this.fedSettled) this.fedSettled = new Map();
    const final = rows.every((r) => r.state === ACCEPTED);
    const had = (final && this.fedSettled.get(rid)) || this.fedSummaries.get(rid);
    let split;
    if (had && had.rowsKey === rowsKey && (had.split.length || Date.now() - had.at < FED_SUMMARY_MISS_MS)) split = had.split;
    else {
      let got = null;
      try { got = await this.planOf(roundIdBytes); } catch { got = null; }
      split = got && got.ok && got.split ? got.split.settlements : [];
      this.fedSummaries.delete(rid);
      if (final && split.length) {   // kanban #3312: a settled round's split does not change - kept in the larger store
        this.fedSettled.delete(rid);
        this.fedSettled.set(rid, { rowsKey, split, at: Date.now() });
        if (this.fedSettled.size > FED_SUMMARY_SETTLED_MOST) this.fedSettled.delete(this.fedSettled.keys().next().value);
      } else {
        this.fedSummaries.set(rid, { rowsKey, split, at: Date.now() });
        if (this.fedSummaries.size > FED_SUMMARY_MOST) this.fedSummaries.delete(this.fedSummaries.keys().next().value);
      }
    }
    return rows.map((r) => {
      const s = split.find((x) => x.federation === r.federation);
      return s ? { ...r, moved: { payouts: s.payouts.map((p) => ({ kind: p.kind || 'qualifier', pk: toHex(p.payoutPk), msat: String(p.msat) })) } } : r;
    });
  }

  /** The winners' shares this seat's plan names for a settled round, kept when the plan pays as many as the kept moves do (kanban #1240); null when not. */
  async #sharesFromPlan(roundIdBytes) {
    if (typeof this.round.putLockSettlementShares !== 'function') return null;
    let got; try { got = await this.planOf(roundIdBytes, { withSends: true }); } catch { return null; }
    if (!got || !got.ok || !got.plan || !Array.isArray(got.plan.stakeShares)) return null;
    const paid = got.split && Array.isArray(got.split.settlements) ? got.split.settlements.reduce((t, x) => t + x.payouts.length, 0) : got.plan.payouts.length;
    const moves = this.round.lockSettlementMoves(roundIdBytes);
    if (moves && Number.isInteger(moves.payouts) && moves.payouts !== paid) return null;
    this.round.putLockSettlementShares(roundIdBytes, got.plan.stakeShares);
    return got.plan.stakeShares;
  }

  async lateMessage(roundIdBytes, entryIdBytes, { onlyBase = false } = {}) {
    { const held = this.#contestedHold(roundIdBytes); if (held) return held; }
    if (this.#attestedOf(roundIdBytes)) return refuse('an attested round has no late entry: its picks are all in its one settlement');
    const key = `${toHex(roundIdBytes)}:${toHex(entryIdBytes)}`;
    const kept = onlyBase ? null : this.built.get(key);
    if (kept) return kept;
    await this.#pullPublication(roundIdBytes);
    const row = this.round.get(roundIdBytes);
    if (!row) return refuse('this node holds no such round', 404);
    const contract = decodeRoundContract(new Uint8Array(row.contract));
    if (!locksStake(contract)) return refuse('that round\'s stake is not a federation lock, so there is no lock to claim');
    if (!this.port || typeof this.port.settle !== 'function') return refuse('this signer node reaches no federation, so it settles nothing');
    // A ROUND THAT TAKES ANY FEDERATION HAS NO ROW OF ITS OWN (kanban #1172): its settlement is ACCEPTED once every federation's row is
    const first = this.round.settlementState ? this.round.settlementState(roundIdBytes) : (this.round.lockSettlement(roundIdBytes) || {}).state;
    if (first !== ACCEPTED) return refuse('the round\'s own settlement is not accepted here yet, so no entry is late');
    let shares = this.round.lockSettlementShares ? this.round.lockSettlementShares(roundIdBytes) : null;
    // A SEAT THAT ONLY TOOK THE HANDED FEDERATION SIGNATURES (kanban #1240, audit 3 FIXES-6): an any-federation round's shares were kept only by
    // the seat that combined its transactions, so every other seat refused every late loser and fewer than a threshold ever committed - the
    // late stake went back to the loser at its expiry. The shares are derived from this seat's own plan (as backfillShares does) and kept.
    // SHARES MARKED UNKNOWN (kanban #2277): the row was made ACCEPTED on a txid the history kept without its shares, so the kept ones were another
    // txid's; derived the same way, only when this seat's plan pays as many as the landed txid's moves
    const unknown = typeof this.round.lockSettlementSharesUnknown === 'function' && this.round.lockSettlementSharesUnknown(roundIdBytes);
    if (!shares && (takesAnyFederation(contract) || unknown)) shares = await this.#sharesFromPlan(roundIdBytes);
    if (!shares) return refuse('this signer node kept no shares of the round\'s settlement, so it cannot split a late stake');
    const lockRow = this.round.stakeLock(entryIdBytes);
    if (!lockRow) return refuse('this signer node verified no stake lock for that entry');
    const moves = this.round.lockSettlementMoves(roundIdBytes);
    if (moves && (moves.claims || []).includes(String(lockRow.outpoint))) return refuse('that lock was claimed in the round\'s settlement');
    const standing = this.finalityOf(this.round, roundIdBytes, entryIdBytes);
    if (standing.state === SUSPENDED || (standing.state === PROVISIONALLY_FINAL && standing.rerun))
      return refuse('that entry is still in its re-run window: no second settlement yet');
    const found = this.round.entriesOf(roundIdBytes).find((x) => toHex(x.entryId) === toHex(entryIdBytes));
    if (!found) return refuse('no such entry in that round', 404);
    let outcome = standing.state; let score = 0;
    if (standing.state === FINAL) {
      const mine = this.round.results(roundIdBytes, entryIdBytes).find((r) => toHex(r.nodePubkey) === toHex(this.round.pubkey));
      if (!mine) return refuse('this signer node signed no result for that entry, so it settles nothing');
      const r = decodePlayerResult(splitSignedResult(mine.bytes).body);
      outcome = r.outcome; score = r.score;
    } else if (standing.state !== FORFEIT && standing.state !== VOID) {
      return refuse(`that entry is not decided: ${standing.state || 'without a result'}`);
    }
    // kanban #4450: the share of the key this lock names (an older key epoch's, if the lock was made to it)
    const held = roundKeyHeld(this.dkg, this.round, roundIdBytes, contract.nodes);   // kanban #4461: the round's one key (ruling #4472)
    if (!held.ok) return refuse(`this signer node holds no share of the round's claim key: ${held.why}`);
    const claimPk = held.pool.groupPublicKey;
    const e = found.entry;
    const entry = { pubkey: e.playerPubkey, stakeMsat: e.stakeMsat, feeMsat: e.feeMsat, donationMsat: e.donationMsat, outcome, score };
    const fields = lockFieldsFromJson(lockRow.fields);
    if (toHex(fields.claimPk) !== toHex(claimPk)) return refuse('that lock names another claim key than the round\'s');
    const lock = { outpoint: outpointOf(lockRow.outpoint), amountMsat: fields.amountMsat, refundPk: fields.refundPk };
    // A WINNER'S LOCK FROM THE ENTRY THAT HOLDS ONE (kanban #2592): an entry carries no player signature, so a lockless copy of a winner's entry
    // under another session key, its id sorted after the winner's, named the winner here - "no key to pay" - and the late lock went back to its loser
    const byPlayer = new Map(this.round.entriesOf(roundIdBytes).filter((x) => this.round.stakeLock(x.entryId))
      .map((x) => [toHex(x.entry.playerPubkey), x.entryId]));
    const winnerLocks = new Map();
    const entryOf = new Map();
    for (const x of shares) {
      const eid = byPlayer.get(toHex(x.pubkey));
      if (eid) entryOf.set(toHex(x.pubkey), eid);
      const wl = eid ? this.round.stakeLock(eid) : null;
      if (wl) winnerLocks.set(toHex(x.pubkey), { refundPk: lockFieldsFromJson(wl.fields).refundPk });
    }
    const fl = this.round.feeLock ? this.round.feeLock(entryIdBytes) : null;
    const feeLock = fl ? { outpoint: outpointOf(fl.outpoint), amountMsat: lockFieldsFromJson(fl.fields).amountMsat, preimage: e.feePreimage } : null;
    // THE LATE LOSER'S FEDERATION'S PORT AND FEE RULE (kanban #1172): its lock is there; for a round in one federation, the round's
    const port = await this.latePort(roundIdBytes, entryIdBytes);
    if (!port || typeof port.settle !== 'function') return refuse('this signer node reaches no federation of that late loser\'s lock, so it builds nothing');
    const feeKey = takesAnyFederation(contract) ? `${toHex(roundIdBytes)}:late:${toHex(entryIdBytes)}` : toHex(roundIdBytes);
    let fees = this.fees.get(feeKey);
    if (!fees) { fees = await port.fees(); this.fees.set(feeKey, fees); }
    // A PROTOCOL-27 LATE LOSER'S FEE LOCK HOLDS THE DEVELOPERS' AND THE RESERVES' PARTS TOO (kanban #1486): its own federation's reserve key
    const ef = takesAnyFederation(contract) ? entryFederation(contract, e) : null;
    const gf = await this.giftsFor(contract, { feeLocks: feeLock ? 1 : 0, federationHex: ef && ef.ok ? toHex(ef.federationId) : null });
    if (!gf.ok) return gf;
    // kanban #3882: a late loser's settlement of a new-version round is built without the series publisher - its fee back was round 0's own settlement's
    let lateNodes = feeLock ? this.signerNodesFor(roundIdBytes, contract) : null;
    if (lateNodes && lateNodes.publisher && latePaysNoPublisher(contract)) { const { publisher: _dropped, ...rest } = lateNodes; lateNodes = rest; }
    const args = { roundId: roundIdBytes, entryId: entryIdBytes, entry, lock, feeLock, shares, fees,
      signerNodes: lateNodes, contract, ...this.roundFees(contract), ...(gf.gifts ? { gifts: gf.gifts } : {}) };
    // THE BASE PLAN the late sends are sized from (C3b-2a). With a winnings sender it is never signed, so a winner whose
    // lock row is missing here does not block it: its payout goes by send, refunding to the committee key.
    // WINNINGS-AUTO (RULED 2026-10-01): the late shares are paid by payout contracts to the winners' own lock keys
    // (C3b-1), never by a send - so the base plan is the plan, and a winner's lock row is required.
    const basePlan = lateLockSettlement({ ...args, winnerLocks });
    if (!basePlan.ok) return refuse(`no late lock is claimed: ${basePlan.why}`);
    const base = { plan: basePlan, entryOf };
    if (onlyBase) return { ok: true, base, contract, claimPk };
    // THE PLAN THAT IS SIGNED pays every winner by its accepted late send (slice C3b-2a): a winner the first settlement
    // paid with no address or no accepted send is refused by name - never paid by a contract only its key can move.
    const plan = basePlan;
    if (!plan.ok) return refuse(`no late lock is claimed: ${plan.why}`);
    const claims = [];
    for (const c of plan.claims) {
      if (c.kind === 'fee') { claims.push(c); continue; }
      const opened = await this.stakeSecrets.open({ roundId: roundIdBytes, entryId: entryIdBytes, needed: receiptsNeeded(contract.settlementSlots) });
      if (!opened.ok) return refuse(`the late loser's P could not be opened: ${opened.why}`);
      if (fields.paymentImage.kind === 'point') {
        const point = this.curve.pointFromScalar(scalarFrom32(opened.preimage) % FIELD);
        if (toHex(point) !== toHex(fields.paymentImage.bytes)) return refuse('the P the signer nodes opened is not the scalar of the point the late lock names');
      }
      claims.push({ ...c, preimage: opened.preimage });
    }
    const tx = await port.settle({ claimPk, claims, payouts: plan.payouts, nonce: plan.nonce });
    const built = { ok: true, message: fromHex(tx.message), txid: tx.txid, plan, claims, claimPk,
      signerNode: held.signerNode, needed: receiptsNeeded(contract.settlementSlots), nodes: contract.nodes };   // the committee (kanban #2247, #2260)
    this.built.set(key, built);
    return built;
  }

  /**
   * AN ATTESTED ROUND SETTLES ONLY ON A FINAL OUTCOME (§0A.7a2026-10-07): held while it has
   * no attestation (OPEN), while its first standing attestation is inside the objection window, and when two contradict
   * (DISPUTED) - nothing of it moves then, and with no outcome ever every lock expires back to its player. A settlement
   * already ACCEPTED is not held again: a contradiction after it is kept as proof and undoes nothing. null for any other
   * round, or for an attested one whose outcome is final.
   */
  #attestedHold(roundIdBytes) {
    const a = this.#attestedOf(roundIdBytes);
    if (!a) return null;
    const kept = this.round.lockSettlement(roundIdBytes);
    if (kept && kept.state === ACCEPTED) return null;
    // a round that takes any federation keeps one row per federation: one ACCEPTED is a settlement that went in
    if (this.round.fedLockSettlementsOf && (this.round.fedLockSettlementsOf(roundIdBytes) || []).some((r) => r.state === ACCEPTED)) return null;
    // REFUND AT THE DEADLINE: a market round with no standing outcome by its deadline, or whose attestors
    // contradicted themselves, is VOID - nothing is claimed, every stake comes back by the return door (forfeit.js)
    // AND A MARKET ON A GAME WHOSE SOURCE RESULT REFUNDS IT, OR WHOSE SOURCE CAN NEVER FIT IT (feature 6): VOID at once,
    // not at its deadline (game-market.js marketVoidOf)
    // ON THE ROUND'S PERSISTED STATE (kanban #1151): VOID and FINAL are terminal, so a round VOID here never settles, and one FINAL
    // here is never voided by what comes after - a late contradiction is evidence only
    if (a.finality.voided) return { ok: false, state: 'VOID', why: `a market round that is not settled on any outcome: ${a.finality.why}`, outcome: 'VOID' };
    if (a.finality.final) return null;
    const f = a.finality;
    const why = f.state === 'OPEN' ? 'an attested round with no outcome attested: nothing is settled, and its locks expire back to their players'
      : f.state === 'DISPUTED' ? `an attested round whose attestors contradicted themselves: ${f.why}`
        : `an attested round inside its objection window: its outcome is final at ${new Date(f.finalAtMs).toISOString()}, and a contradiction before then settles nothing`;
    return { ok: false, state: 'HELD', why, outcome: f.state };
  }

  /** The round's attested game and the finality of its outcome on this seat's clock - or null for a replayed round. */
  #attestedOf(roundIdBytes) {
    const row = this.round.get(roundIdBytes);
    if (!row || !this.round.plugins) return null;
    const contract = decodeRoundContract(new Uint8Array(row.contract));
    const found = pluginForRound(contract, this.round.plugins);
    if (!found.ok || !found.attested) return null;
    // EVERY STANDING OUTCOME: the attestations, and a market on a game's held source result in an attestation's shape (kanban
    // feature 6, game-market.js heldOutcomes) - final, held, disputed and paid by the same rules
    // THE FINALITY IS THE ROUND'S PERSISTED STATE (kanban #1151, game-market.js marketFinalityOf): final only once FINAL is stored
    // here, so no lock is claimed before that state is persisted
    const held = heldOutcomes(this.round, roundIdBytes);
    return { contract, plugin: found.plugin, held,
      finality: marketFinalityOf(this.round, roundIdBytes, { contract, manifest: found.plugin.manifest, nowMs: this.round.now ? this.round.now() : Date.now() }) };
  }

  /**
   * THE PLAN OF AN ATTESTED ROUND WHOSE OUTCOME IS FINAL (§0A.7a slice 2): its counted entries (a stake this seat saw), the
   * pari-mutuel table over them and the outcome, and `attestedLockSettlement` - the losers' stake locks and every fee lock
   * claimed, the winners paid their shares of the losing pool, the seats their §22A fee.
   */
  // THE CANCELS THE OTHER SEATS HOLD, pulled before a market is settled so every seat builds its table from
  // the same entries: each kept only if its player's session key signed it - a seat cannot forge one for anybody.
  // ONLY BEFORE THE ENTRY CLOSE ON THIS SEAT'S OWN CLOCK (kanban #1435, audit 8 R1): a cancel's signed message is (round, entry) and carries
  // no time, so a loser could sign one after the outcome and a single colluding seat list it; from the close on, a seat holds only the
  // cancels its own door took in time (a seat's door hands each on to the round's other seats when it takes it: server.js POST /cancel)
  async #carryCancels(roundIdBytes, contract) {
    // the round store's clock, as the door's (round.now) and the outcome's finality read it
    if (!contract || BigInt(Math.floor(Number(this.round.now ? this.round.now() : this.now()))) >= BigInt(contract.entryCloseMs)) return;
    if (!cancelCarryDue(this.#cancelsCarried, toHex(roundIdBytes), this.now(), this.round.entriesOf(roundIdBytes).length)) return;
    // EVERY SEAT IS READ, there is no threshold to a cancel; a seat that does not answer in time is as one that is down
    const asked = await askPeers(this.peersFor(roundIdBytes), async (peer, signal) => {
      const answer = await this.fetcher(`${peer}/cancels?round=${toHex(roundIdBytes)}`, { signal });
      return answer.ok ? jsonUpTo(answer, BODY_MOST) : null; // kanban #2458: capped, past it that seat counts as unheard
    }, { boundMs: this.peerReadMs });
    for (const { value: body } of asked) {
      for (const c of (body && Array.isArray(body.cancels) ? body.cancels : [])) {
        if (!/^[0-9a-f]{64}$/.test(String(c.entry)) || !/^[0-9a-f]{128}$/.test(String(c.signature))) continue;
        const entryId = fromHex(c.entry);
        if (this.round.cancelled(entryId)) continue;
        const raw = this.round.entry(entryId);
        if (!raw) continue;
        // a stored entry that no longer decodes (kanban #1889) is not in its round: skip it, do not stop the other cancels
        let entry; try { entry = decodeEntryContract(raw); } catch { continue; }
        if (toHex(entry.roundId) !== toHex(roundIdBytes)) continue;
        let good = false;
        try { good = ed25519.verify(fromHex(c.signature), cancelId({ roundId: roundIdBytes, entryId }), entry.sessionPubkey); } catch { good = false; }
        if (good) this.round.putCancel({ roundId: roundIdBytes, entryId, signature: fromHex(c.signature), receivedMs: this.now() });
      }
    }
  }

  /**
   * AN ORDER BOOK'S PLAN (comment 1127; 2026-10-09 "(a)"): every certified batch this seat or another
   * holds (carried first), none pending, through the ledger (book-ledger.js) to the settlement table on the final outcome,
   * and `bookLockSettlement`: each filled order's stake lock and fee lock claimed whole and paid out of in this one
   * transaction - winnings, sellers' proceeds, every unfilled rest, the fees due to the nodes and the donation. An order
   * with no fill is not claimed: its locks come back whole by the return door.
   */
  /** The fees in force at this round as the lock settlements take them: a version-11 round's node fee, the website share. */
  roundFees(contract) {
    const set = typeof this.feesFor === 'function' && contract ? this.feesFor(contract) : null;
    if (!set) return {};
    return { websitePct: set.websitePct, ...(paysReserves(contract) ? { feeBps: roundSplitBps(set).nodes } : {}) };
  }

  /**
   * A PROTOCOL-27 GAME ROUND'S GIFTS (kanban #1486): its fee locks hold the developers' and the reserves' parts beside the nodes', paid at
   * settlement for the counted entries only (lock-settlement.js feeSettlement `gifts`). Answers { ok, gifts } - null below 27, for a market
   * (its donation has its own path) or with no fee lock to claim - or why no lock is claimed. `federationHex`: the federation whose
   * reserve key is paid (a late loser's on a round that takes any); else the round's, or RESERVE_LATER_PK when it takes any, each federation's
   * part then paid to its own key (splitByFederation).
   */
  async giftsFor(contract, { feeLocks = 1, federationHex = null } = {}) {
    if (!giftsInFeeLock(contract) || !feeLocks) return { ok: true, gifts: null };
    const ofGame = this.round.plugins ? pluginForRound(contract, this.round.plugins) : null;
    if (ofGame && ofGame.ok && donationInFee(ofGame.plugin.manifest)) return { ok: true, gifts: null };
    const t = this.donationTargetFor ? this.donationTargetFor(contract) : { ok: false, why: 'this signer node names no donation target' };
    if (!t.ok) return refuse(`no lock is claimed: this round's fee locks hold the developers' part, and ${t.why}`);
    const set = typeof this.feesFor === 'function' ? this.feesFor(contract) : null;
    const split = set ? roundSplitBps(set) : ROUND_SPLIT_BPS;
    let reserveKey = null;
    if (takesAnyFederation(contract) && !federationHex) reserveKey = RESERVE_LATER_PK;
    else {
      const fid = federationHex || toHex(contract.federationId);
      reserveKey = this.reserveKeyFor ? await this.reserveKeyFor(fid).catch(() => null) : null;
      if (!reserveKey) return refuse('no lock is claimed: this round\'s fee locks hold the reserves\' part, and no reserve key is known for its federation');
    }
    return { ok: true, gifts: { recipients: t.target, reserveKey, split } };
  }

  async #bookPlan(roundIdBytes, a, claimPk, held) {
    const { contract } = a;
    // THE BOOK AS A THRESHOLD OF THE ROUND'S SEATS HOLD IT FIRST (kanban #740, round 5d4cbd41: two seats that never received batch
    // 3586289144 cleared batch 3586289193 alone and answered "no order filled" while the five others filled it at 40c): every certified
    // batch the other seats list is taken here, once per round (order-batch.js sync). Until a threshold of seats answered, this seat
    // says "not yet" - the combiner asks again - and never plans a book it may hold short, least of all one that claims nothing.
    const synced = await this.orderBook.sync(roundIdBytes);
    if (!synced.ok) return refuse(`not yet: reading the other seats' batches - ${synced.why}`, 409);
    // a batch still LAPSED at the settlement counts as not filled (kanban #4123, ruling #4356 part 2): its orders' locks go back by their expiry
    const pending = this.orderBook.pending(roundIdBytes, { lapsedOut: true });
    if (pending.length) return refuse(`no lock is claimed: batch ${pending[0]} of the book is not decided at this seat`);
    const L = this.orderBook.ledger(roundIdBytes);
    if (!L.ok) return refuse(`no lock is claimed: ${L.why}`);
    let table;
    // a scalar market's book (§0A.7e) settles on the signed value between THIS round's bounds (marketOfRound)
    const scalar = isScalar(a.plugin.manifest) ? { value: a.finality.value, bounds: marketOfRound(a.plugin.manifest, contract).scalar } : null;
    // AN ORDER LOCKED TO ANOTHER KEY THAN THE ROUND'S IS NO POSITION OF IT (kanban #4461, ruling #4472 3): a gone stake - not in the book's pool,
    // not claimed, back to its owner at expiry; the book settles by the round's one key with the others (the pool pro rata as before)
    const offKey = (hex) => { const id = fromHex(String(hex)); return offRoundKey(this.round.stakeLock(id), claimPk) || offRoundKey(this.round.feeLock ? this.round.feeLock(id) : null, claimPk); };
    const positions = [...L.positions.values()].some((p) => offKey(p.entry)) ? new Map([...L.positions].filter(([, p]) => !offKey(p.entry))) : L.positions;
    try { table = bookSettlement({ positions, outcome: a.finality.outcome, scalar }); } catch (e) { return refuse(`no lock is claimed: ${e.message}`); }
    const entries = [];
    const locks = new Map();
    const lockEntry = new Map();
    const feeLocks = new Map();
    for (const r of table.claimed) {
      const entryId = fromHex(r.entry);
      const raw = this.round.entry(entryId);
      if (!raw) return refuse(`no lock is claimed: this seat holds no entry ${r.entry.slice(0, 16)}`);
      // the ledger leaves out an order that no longer decodes (kanban #2036), so none is claimed; should one be, it is refused by name, not thrown
      let e; try { e = decodeEntryContract(raw); } catch (x) { return refuse(`no lock is claimed: entry ${r.entry.slice(0, 16)} no longer decodes: ${x.message}`); }
      // the website that brought this order (comment 2295): bookLockSettlement pays it 20% of the nodes' part of its fee
      entries.push({ entryId: r.entry, pubkey: e.playerPubkey, ...(e.frontendPk ? { frontendPk: e.frontendPk } : {}) });
      const lock = this.round.stakeLock(entryId);
      if (lock) {
        const fields = lockFieldsFromJson(lock.fields);
        if (toHex(fields.claimPk) !== toHex(claimPk)) return refuse('a lock of this round names another claim key than the round\'s');
        locks.set(toHex(e.playerPubkey), { outpoint: outpointOf(lock.outpoint), amountMsat: fields.amountMsat, refundPk: fields.refundPk, fields });
        lockEntry.set(toHex(e.playerPubkey), entryId);
      }
      const fl = this.round.feeLock ? this.round.feeLock(entryId) : null;
      if (fl) {
        const fields = lockFieldsFromJson(fl.fields);
        if (toHex(fields.claimPk) !== toHex(claimPk)) return refuse('a fee lock of this round names another claim key than the round\'s');
        feeLocks.set(toHex(e.playerPubkey), { outpoint: outpointOf(fl.outpoint), amountMsat: fields.amountMsat, preimage: e.feePreimage });
      }
    }
    const key = toHex(roundIdBytes);
    let fees = this.fees.get(key);
    if (!fees && !takesAnyFederation(contract)) { fees = await (await this.portFor(roundIdBytes)).fees(); this.fees.set(key, fees); }
    let donation = null;
    if (L.market.donationBps > 0 && table.feesDueMsat > 0n) {
      const t = this.donationTargetFor ? this.donationTargetFor(contract) : { ok: false, why: 'this signer node names no donation target' };
      if (!t.ok) return refuse(`no lock is claimed: the book's fees carry a donation, and ${t.why}`);
      donation = { recipients: t.target };
    }
    // THE PROTOCOL RESERVE: a market whose terms name one pays it to its federation's reserve key - each federation's
    // part to its own when the round takes any federation
    const reserveBps = L.market.reserveBps || 0;
    const anyFed = takesAnyFederation(contract);
    let reserveKey = null;
    if (reserveBps > 0 && table.feesDueMsat > 0n) {
      if (anyFed) reserveKey = RESERVE_LATER_PK;
      else {
        reserveKey = this.reserveKeyFor ? await this.reserveKeyFor(toHex(contract.federationId)).catch(() => null) : null;
        if (!reserveKey) return refuse('no lock is claimed: this market pays the protocol reserve, and no reserve key is known for its federation');
      }
    }
    const book = (f) => bookLockSettlement({ roundId: roundIdBytes, table, entries, locks, feeLocks, fees: f, contract,
      nodeBps: L.market.nodeBps, donationBps: L.market.donationBps, donation, reserveBps, reserveKey,
      ...(L.market.websitePct !== undefined ? { websitePct: L.market.websitePct } : {}) });
    if (anyFed)
      return this.#anyFederationPlan(roundIdBytes, contract, entries.map((e) => ({ entryId: fromHex(e.entryId), pubkey: e.pubkey })), locks, feeLocks,
        book, { claimPk, held, lockEntry, table }, reserveBps > 0);
    const plan = book(fees);
    if (!plan.ok) return refuse(`no lock is claimed: ${plan.why}`);
    if (plan.nothing) return refuse(`no lock is claimed: ${plan.why}`, 409, plan.noFill ? REFUSAL.NOTHING_CLAIMED : null);
    return { ok: true, plan, base: { plan, entryOf: lockEntry }, contract, claimPk, held, locks, lockEntry, table };
  }

  /**
   * WHERE A ROUND THAT TAKES ANY FEDERATION HOLDS EACH CLAIMED LOCK (2026.0.3): each lock's federation is its
   * entry's (entryFederation), each federation's fee rule its own port's, read once per round. `entries` [{ entryId (bytes),
   * pubkey }]; answers { ok, federationOf(outpoint), feesOf(fidHex) } for splitByFederation, or a refusal.
   */
  async #federationsOf(roundIdBytes, contract, entries, locks, feeLocks) {
    const key = toHex(roundIdBytes);
    const fedOf = new Map();
    for (const e of entries) {
      const raw = this.round.entry ? this.round.entry(e.entryId) : null;
      if (!raw) continue;
      const ef = entryFederation(contract, decodeEntryContract(raw));
      if (!ef.ok) return refuse(`no lock is claimed: ${ef.why}`);
      const fid = toHex(ef.federationId);
      const sl = locks.get(toHex(e.pubkey)); if (sl) fedOf.set(`${toHex(sl.outpoint.txid)}:${sl.outpoint.outIdx}`, fid);
      const fl = feeLocks.get(toHex(e.pubkey)); if (fl) fedOf.set(`${toHex(fl.outpoint.txid)}:${fl.outpoint.outIdx}`, fid);
    }
    const feesByFed = new Map();
    for (const fid of new Set(fedOf.values())) {
      const fk = `${key}:fed:${fid}`;
      let f = this.fees.get(fk);
      if (!f) {
        const port = await this.portForFederation(fid);
        if (!port || typeof port.fees !== 'function') return refuse(`this signer node cannot reach federation ${fid.slice(0, 16)}, so it settles nothing there`);
        f = await port.fees(); this.fees.set(fk, f);
      }
      feesByFed.set(fid, f);
    }
    return { ok: true, federationOf: (o) => fedOf.get(`${toHex(o.txid)}:${o.outIdx}`) || null, feesOf: (fid) => feesByFed.get(fid) || null,
      federationIds: [...feesByFed.keys()] };
  }

  /**
   * AN ATTESTED OR BOOK ROUND THAT TAKES ANY FEDERATION (2026.0.3 step 5c): its plan decided once with no fee - `planWith(fees)`
   * is the round's own settlement (attestedLockSettlement, bookLockSettlement) - then split into one transaction per federation,
   * each priced by its own guardians' rule; answered in the shape the lock rounds' per-federation settlement takes.
   */
  async #anyFederationPlan(roundIdBytes, contract, entries, locks, feeLocks, planWith, rest, paysReserve = false) {
    const fed = await this.#federationsOf(roundIdBytes, contract, entries, locks, feeLocks);
    if (!fed.ok) return fed;
    const plan = planWith(NO_FEES);
    if (!plan.ok) return refuse(`no lock is claimed: ${plan.why}`);
    if (plan.nothing) return refuse(`no lock is claimed: ${plan.why}`, 409, plan.noFill ? REFUSAL.NOTHING_CLAIMED : null);
    // each federation's reserve key, read before the split: the split itself is not async
    const reserveKeys = new Map();
    if (paysReserve && plan.payouts.some((p) => p.reserve)) {
      for (const fid of fed.federationIds) reserveKeys.set(fid, this.reserveKeyFor ? await this.reserveKeyFor(fid).catch(() => null) : null);
    }
    const split = splitByFederation(plan, { roundId: roundIdBytes, ...fed, reserveKeyOf: (fid) => reserveKeys.get(fid) || null,
      unreachedFeesStay: runsDisjointRules(contract.protocolVersion) });   // kanban #2983, protocol 33
    if (!split.ok) return refuse(`no lock is claimed: ${split.why}`);
    return { ok: true, anyFed: true, plan, split, base: { plan, entryOf: rest.lockEntry }, contract, locks, ...rest };
  }

  async #attestedPlan(roundIdBytes, a, claimPk, held) {
    const { contract } = a;
    // BOOK OR POOL BY THE CERTIFIED BATCHES (§0A.7b, kanban #1411/#1417): a round that took orders reads the other seats' batches first, so
    // every seat decides on the same certified set; a round with no certified batch holding an order is a pool, and its orders are no entries of it
    if (this.orderBook && this.orderBook.takesOrders && this.orderBook.takesOrders(roundIdBytes)) {
      const synced = await this.orderBook.sync(roundIdBytes);
      if (!synced.ok) return refuse(`not yet: reading the other seats' batches - ${synced.why}`, 409);
    }
    if (this.orderBook && this.orderBook.isBook(roundIdBytes)) return this.#bookPlan(roundIdBytes, a, claimPk, held);
    // NOT A POOL WHILE A BATCH HOLDING ORDERS IS UNDECIDED HERE (kanban #1666, audit #1489): it can still be certified, and then the round is a
    // book whose plain picks come back - a pool settled now would claim and pay them by the other rule. The combiner asks again.
    { const undecided = this.orderBook && this.orderBook.kindPending ? this.orderBook.kindPending(roundIdBytes) : [];
      if (undecided.length) return refuse(`not yet: batch ${undecided[0]} of the book is not decided at this seat, so neither is the round's kind`, 409); }
    if (this.round.cancelsOf) await this.#carryCancels(roundIdBytes, contract);
    const entries = this.round.entriesOf(roundIdBytes).filter(({ entryId }) => !this.round.stakeSeen || !!this.round.stakeSeen(entryId))
      .filter(({ entry }) => entry.limitPrice === undefined || entry.limitPrice === null)
      // kanban #4461 (ruling #4472 3): a lock to another key than the round's is no entry of it
      .filter(({ entryId }) => !offRoundKey(this.round.stakeLock(entryId), claimPk) && !offRoundKey(this.round.feeLock ? this.round.feeLock(entryId) : null, claimPk))
      .map(({ entryId, entry }) => ({ entryId: toHex(entryId), pubkey: entry.playerPubkey, stakeMsat: entry.stakeMsat, feeMsat: entry.feeMsat,
        donationMsat: entry.donationMsat, pick: entry.pick, feePreimage: entry.feePreimage, entryIdBytes: entryId,
        ...(entry.frontendPk ? { frontendPk: entry.frontendPk } : {}) }));
    if (!entries.length) return refuse('an attested round with no counted entry: nothing is claimed', 409, REFUSAL.NO_COUNTED_ENTRY);
    // THE TABLE BY THE GAME'S RULE: pari-mutuel on the outcome, or a scalar market's split by its signed value (feature 8)
    let table;
    try { table = attestedTable(a.plugin.manifest, entries, a.finality, a.contract); } catch (e) { return refuse(e.message); }
    const locks = new Map();
    const lockEntry = new Map();
    const feeLocks = new Map();
    for (const e of entries) {
      const lock = this.round.stakeLock(e.entryIdBytes);
      if (lock) {
        const fields = lockFieldsFromJson(lock.fields);
        if (toHex(fields.claimPk) !== toHex(claimPk)) return refuse('a lock of this round names another claim key than the round\'s');
        locks.set(toHex(e.pubkey), { outpoint: outpointOf(lock.outpoint), amountMsat: fields.amountMsat, refundPk: fields.refundPk, fields });
        lockEntry.set(toHex(e.pubkey), e.entryIdBytes);
      }
      const fl = this.round.feeLock ? this.round.feeLock(e.entryIdBytes) : null;
      if (fl) {
        const fields = lockFieldsFromJson(fl.fields);
        if (toHex(fields.claimPk) !== toHex(claimPk)) return refuse('a fee lock of this round names another claim key than the round\'s');
        feeLocks.set(toHex(e.pubkey), { outpoint: outpointOf(fl.outpoint), amountMsat: fields.amountMsat, preimage: e.feePreimage });
      }
    }
    const key = toHex(roundIdBytes);
    let fees = this.fees.get(key);
    if (!fees && !takesAnyFederation(contract)) { fees = await (await this.portFor(roundIdBytes)).fees(); this.fees.set(key, fees); }
    // THE MARKET'S OWN NODE FEE, 0.5 % by default - and its donation, which its entries' fee locks hold with
    // it (entryFeeBpsOf): due now, at resolution, to the round's donation target
    const ofGame = this.round.plugins ? pluginForRound(contract, this.round.plugins) : null;
    const manifest = ofGame && ofGame.ok ? ofGame.plugin.manifest : null;
    let donation = null;
    if (manifest && donationInFee(manifest) && donationBpsOf(manifest) > 0 && feeLocks.size) {
      const t = this.donationTargetFor ? this.donationTargetFor(contract) : { ok: false, why: 'this signer node names no donation target' };
      if (!t.ok) return refuse(`no lock is claimed: a market's fee locks hold its donation, and ${t.why}`);
      donation = { recipients: t.target };
    }
    const attested = (f) => attestedLockSettlement({ roundId: roundIdBytes, table, entries, locks, fees: f, feeLocks,
      signerNodes: feeLocks.size ? this.signerNodesFor(roundIdBytes, contract) : null, contract,
      feeBps: manifest ? feeBpsOf(manifest) : undefined, donation });
    if (takesAnyFederation(contract))
      return this.#anyFederationPlan(roundIdBytes, contract, entries.map((e) => ({ entryId: e.entryIdBytes, pubkey: e.pubkey })), locks, feeLocks,
        attested, { claimPk, held, lockEntry, table });
    const plan = attested(fees);
    if (!plan.ok) return refuse(`no lock is claimed: ${plan.why}`);
    if (plan.nothing) return refuse(`no lock is claimed: ${plan.why}`, 409, plan.noFill ? REFUSAL.NOTHING_CLAIMED : null);
    return { ok: true, pool: true, plan, base: { plan, entryOf: lockEntry }, contract, claimPk, held, locks, lockEntry, table };
  }

  /**
   * SETTLE A LATE LOSER (slice C3b-1): the round's asker combines and submits, as for the round's own settlement; a
   * second attempt on an ACCEPTED one builds nothing. A signer node whose turn it is not, holding a signature it was
   * handed, asks the federation whether it went in: every claimed lock gone and a payout of that txid stored.
   */
  async settleLate(roundIdBytes, entryIdBytes) {
    if (this.#attestedOf(roundIdBytes)) return { ok: false, state: 'HELD', why: 'an attested round has no late entry: its picks are all in its one settlement' };
    const where = { entry: entryIdBytes };
    let kept = this.round.lateLockSettlement(roundIdBytes, entryIdBytes);
    if (kept && kept.state === ACCEPTED) return { ok: true, kept: true, ...kept, sent: await this.sendLate(roundIdBytes, entryIdBytes) };
    // A ROW THIS SEAT WAS INSIDE, ASKED OF THE LATE LOSER'S FEDERATION FIRST (kanban #1172), by every seat: every txid it signed or was handed
    if (kept && (kept.state === SUBMITTING || kept.state === REFUSED)) {
      const c = await this.checkScoped(roundIdBytes, where);
      if (c.state === ACCEPTED) return { ok: true, state: ACCEPTED, why: c.why, txid: c.txid, recovered: true, sent: await this.sendLate(roundIdBytes, entryIdBytes) };
      if (kept.state === SUBMITTING && c.verdict === 'mixed') return refuse(`neither in nor out - not settled here, not submitted again: ${c.why}`, 409);
      kept = this.round.lateLockSettlement(roundIdBytes, entryIdBytes);
    }
    const t = await this.turn(roundIdBytes);
    if (!t.mine) return refuse(`not this signer node's turn to combine: ${t.why}`, 409, t.code || REFUSAL.NOT_MY_TURN, Number.isInteger(t.takeoverAt) ? { takeoverAt: t.takeoverAt } : {});
    // THE LATE SEND PLANS FIRST, as for the round's own settlement: proposed here, checked by every peer, or nothing.
    if (this.winnings && !(kept && kept.state === SUBMITTING)) {
      const planned = await this.planLateSends(roundIdBytes, entryIdBytes);
      if (!planned.ok) return planned;
    }
    const m = await this.lateMessage(roundIdBytes, entryIdBytes);
    if (!m.ok) return m;
    let signature = kept && kept.signature && kept.txid === m.txid ? kept.signature : null;
    if (!signature) {
      const q = `round=${toHex(roundIdBytes)}&entry=${toHex(entryIdBytes)}`;
      const own = await this.commit(roundIdBytes, { entry: entryIdBytes, own: true });
      if (!own.ok) return own;
      const { signers, refused } = await this.#peerCommitments(roundIdBytes, own, q, m, { entry: entryIdBytes });
      if (committedIds(signers) < m.needed)
        return refuse(`${committedIds(signers)} of the ${m.needed} signer nodes the late settlement needs committed to it: ${refused.join('; ')}`);
      const listed = this.#lists.listed(q, signers, m.needed);
      const combined = await this.#gatherShares(roundIdBytes, m, q, listed, { entry: entryIdBytes });
      // A SEAT THAT GAVE NO SHARE IS LEFT OUT, A POISONED LIST TRIES THE LISTS THAT LEAVE OUT WHO READ IT (nonce-pool.js SignerLists, kanban #2044)
      if (!combined.ok) return this.#lists.again(q, combined, listed, m.needed, this.peersFor(roundIdBytes)) ? this.settleLate(roundIdBytes, entryIdBytes) : combined;
      this.#lists.done(q);
      ({ signature } = combined);
      await this.#handSignature(roundIdBytes, q, signature, m);
    }
    // THE INTENT ON DISK FIRST, WITH WHAT IT MOVES (kanban #1172), through the row's one transition function; submitted in the late loser's federation
    this.keepScopedMoves(roundIdBytes, where, m);
    if (!this.#putScoped(roundIdBytes, where, { txid: m.txid, message: m.message, signature, state: SUBMITTING,
      why: 'about to submit; if this signer node dies here, ask the federation for the claimed lock' })) return refuse('this late settlement\'s row is final here: nothing is submitted again', 409);
    const latePort = await this.latePort(roundIdBytes, entryIdBytes);
    if (!latePort) return refuse('this signer node reaches no federation of that late loser\'s lock');
    const sent = await latePort.settle({ claimPk: m.claimPk, claims: m.claims, payouts: m.plan.payouts, nonce: m.plan.nonce, signature });
    const why = sent.accepted
      ? `claimed the late loser's lock, ${m.plan.poolMsat} msat; paid ${m.plan.payouts.filter((p) => p.kind !== 'signer node').length} winner(s) ${m.plan.paidMsat} msat`
        + `${m.plan.feeClaims && m.plan.feeClaims.length ? `; its fee lock ${m.plan.feePoolMsat} msat to ${m.plan.signerNodePayouts.length} signer node(s)` : ''}`
      : `the guardians refused it: ${sent.error}`;
    // ACCEPTED ONLY LANDED, REFUSED ONLY AFTER EVERY TXID WAS ASKED (kanban #1172), as the round's row
    const state = await this.recordScopedSubmit(roundIdBytes, where, m, signature, sent, why);
    if (!sent.accepted) this.built.delete(`${toHex(roundIdBytes)}:${toHex(entryIdBytes)}`);
    const row = this.round.lateLockSettlement(roundIdBytes, entryIdBytes);
    const winnings = state === ACCEPTED ? await this.sendLate(roundIdBytes, entryIdBytes) : null;
    return { ok: state === ACCEPTED, state, why: row ? row.why : why, txid: row ? row.txid : m.txid, signature, plan: m.plan, answer: sent, winnings };
  }

  /** THE LATE SETTLEMENT'S OWN WINNINGS SENDER (slice C3b-2a): the round's sender, over that late (round, entry)'s rows. */
  lateWinningsFor(roundIdBytes, entryIdBytes) {
    if (!this.winnings) return null;
    const key = `${toHex(roundIdBytes)}:${toHex(entryIdBytes)}`;
    if (!this.lateSenders) this.lateSenders = new Map();
    let w = this.lateSenders.get(key);
    if (!w) {
      const o = this.winnings;
      w = new o.constructor({ round: this.round.lateSendScope(entryIdBytes), port: o.port, curve: o.curve, random: o.random,
        peersFor: o.peersFor, fetcher: o.fetcher, lnurlFetch: o.lnurlFetch, network: o.network, scopeParam: `&late=${toHex(entryIdBytes)}`,
        dkg: o.dkg, peerAskMs: o.peerAskMs, peerGraceMs: o.peerGraceMs, lnurlMs: o.lnurlMs,
        localHosts: o.localHosts, seatedGatewaysOf: o.seatedGatewaysOf });   // the operator's own local LNURL hosts, as the round's sender asks them (kanban #2323, #2340, #2236); its seated gateways (#4330)
      this.lateSenders.set(key, w);
      // BOUNDED (kanban #1518): a sender is rebuilt from the store whenever it is asked again, so past a few thousand the oldest goes
      if (this.lateSenders.size > LATE_SENDERS_MAX) this.lateSenders.delete(this.lateSenders.keys().next().value);
    }
    return w;
  }

  /**
   * THE LATE SENDER A PUBLIC DOOR MAY READ (kanban #1518): GET /settle-sends?late= and POST /settle-taken?late= built and kept a
   * WinningsSend for any (round, late entry) a stranger named. Only one this seat already keeps, or one whose late settlement or
   * late send rows the store holds, is answered; for anything else null, and nothing is made.
   */
  lateWinningsHeld(roundIdBytes, entryIdBytes) {
    if (!this.winnings || !(entryIdBytes instanceof Uint8Array) || entryIdBytes.length !== 32) return null;
    const kept = this.lateSenders && this.lateSenders.get(`${toHex(roundIdBytes)}:${toHex(entryIdBytes)}`);
    if (kept) return kept;
    if (!this.round.get(roundIdBytes)) return null;
    const held = (this.round.lateLockSettlement && this.round.lateLockSettlement(roundIdBytes, entryIdBytes))
      || this.round.lateSendScope(entryIdBytes).sendAttemptsOf(roundIdBytes).length;
    return held ? this.lateWinningsFor(roundIdBytes, entryIdBytes) : null;
  }

  /** THE ASKER'S LATE SEND PLANS: proposed from the late base plan and handed to every peer, which checks them itself. */
  async planLateSends(roundIdBytes, entryIdBytes) {
    const got = await this.lateMessage(roundIdBytes, entryIdBytes, { onlyBase: true });
    if (!got.ok) return got;
    const w = this.lateWinningsFor(roundIdBytes, entryIdBytes);
    const proposed = await w.propose(roundIdBytes, got.base);
    if (!proposed.ok) return proposed;
    const body = JSON.stringify(proposed.rows.map(sendPlanToJson));
    const peers = this.peersFor(roundIdBytes);
    if (!peers.length && got.contract.nodes.length > 1) return refuse('this signer node knows no peer to hand the late send plan to yet');
    const agreed = await this.planAgreed(roundIdBytes, entryIdBytes, body, got.contract, peers,
      `${toHex(roundIdBytes)}&late=${toHex(entryIdBytes)}`);
    if (!agreed.final) return refuse(`${agreed.agreed} of the ${agreed.needed} seats the late settlement needs signed its send plan: ${agreed.refused.join('; ')}`);
    this.built.delete(`${toHex(roundIdBytes)}:${toHex(entryIdBytes)}`);
    return { ok: true, rows: proposed.rows };
  }

  /** A PEER'S TAKE of the asker's late send plans, checked against its own late base plan; `from` as `takeSends`. */
  async takeLateSends(roundIdBytes, entryIdBytes, proposed, { from = null } = {}) {
    if (!this.winnings) return refuse('this signer node sends no winnings');
    const got = await this.lateMessage(roundIdBytes, entryIdBytes, { onlyBase: true });
    if (!got.ok) return got;
    const checked = await this.lateWinningsFor(roundIdBytes, entryIdBytes).check(roundIdBytes, got.base, proposed, { from });
    if (checked.ok) this.built.delete(`${toHex(roundIdBytes)}:${toHex(entryIdBytes)}`);
    return checked.ok ? { ...checked, taken: this.planTakenBy(planTakenId({ roundId: roundIdBytes, lateEntryId: entryIdBytes, rows: proposed })) } : checked;
  }

  /** The accepted late settlement's winnings, sent - by the round's asker; the others answer and keep the preimage. */
  async sendLate(roundIdBytes, entryIdBytes) {
    const w = this.lateWinningsFor(roundIdBytes, entryIdBytes);
    if (!w || !w.round.sendPlansOf(roundIdBytes).length) return [];
    if (!(await this.turn(roundIdBytes)).mine) return [];
    const kept = this.round.lateLockSettlement(roundIdBytes, entryIdBytes);
    if (!kept || kept.state !== ACCEPTED) return [];
    const m = await this.lateMessage(roundIdBytes, entryIdBytes);
    if (!m.ok) return [{ ok: false, why: m.why }];
    return w.sendAll(roundIdBytes, m);
  }

  /** Ruling #2587: a refusal when the round's certified lock set is contested (VOID), else null. */
  #contestedHold(roundIdBytes) {
    let contested = false;
    try { contested = typeof this.lockSetContested === 'function' && !!this.lockSetContested(roundIdBytes); } catch { contested = false; }
    return contested ? refuse('that round\'s lock set is contested - two certificates over different sets: it is VOID, no settlement is signed and every lock goes back (ruling #2587)', 409, null, { state: 'VOID', outcome: 'VOID' }) : null;
  }

  /**
   * THE ROUND'S SIGNED SETTLEMENT AS ITS BYTES' PARTS (kanban #2176, a44 refute of #1757): what the stock client built `txid` from - every
   * claim (outpoint, P, msat), every payout, the nonce - so a seat that holds its close (its own result not signed, so it builds nothing)
   * can rebuild that transaction's message itself and tie it to the round by the locks it spends. Only for a built settlement of `txid`;
   * null otherwise. The server hands it out only once the round's row is ACCEPTED: the claims are spent then, every P in them public.
   */
  signedTx(roundIdBytes, txid) {
    const m = this.built.get(toHex(roundIdBytes));
    if (!m || !m.ok || !m.plan || !Array.isArray(m.claims) || String(m.txid) !== String(txid)) return null;
    return {
      claims: m.claims.map((c) => ({ outpoint: `${toHex(c.outpoint.txid)}:${c.outpoint.outIdx}`, preimage: toHex(c.preimage), amountMsat: String(c.amountMsat) })),
      payouts: m.plan.payouts.map((p) => ({ payoutPk: toHex(p.payoutPk), msat: String(p.msat),
        ...(p.sent ? { sent: { paymentHash: String(p.sent.paymentHash), gatewayPk: String(p.sent.gatewayPk), expiration: String(p.sent.expiration) } } : {}) })),
      nonce: toHex(m.plan.nonce),
    };
  }

  /**
   * IS A PEER'S SETTLEMENT TRANSACTION THIS ROUND'S (kanban #2176, #2417): every claim it spends is a stake or fee lock this seat verified for
   * an entry of THIS round and for no entry of another round here - an outpoint is spent once - and the stock client, asked
   * here without a signature (it only rebuilds), answers exactly `messageHex` for its parts. The caller has checked the threshold's
   * signature over that message under the round's claim key. Needs no result of this seat's own, no pair and no txid history.
   */
  async isRoundsTx(roundIdBytes, tx, messageHex) {
    try {
      if (!tx || typeof tx !== 'object' || !Array.isArray(tx.claims) || !Array.isArray(tx.payouts) || !tx.claims.length) return false;
      if (tx.claims.length > 4096 || tx.payouts.length > 4096 || !/^[0-9a-f]{64}$/i.test(String(messageHex))) return false;
      const row = this.round.get(roundIdBytes);
      if (!row) return false;
      const contract = decodeRoundContract(new Uint8Array(row.contract));
      const held = roundKeyHeld(this.dkg, this.round, roundIdBytes, contract.nodes);   // kanban #4450
      if (!held.ok) return false;
      const ours = new Set();
      for (const { entryId } of this.round.entriesOf(roundIdBytes)) {
        const s = this.round.stakeLock(entryId);
        if (s) ours.add(String(s.outpoint).toLowerCase());
        const f = this.round.feeLock ? this.round.feeLock(entryId) : null;
        if (f) ours.add(String(f.outpoint).toLowerCase());
      }
      const hex = (s, n) => { const v = String(s); if (!/^[0-9a-f]*$/i.test(v) || (n && v.length !== n)) throw new Error('bad hex'); return fromHex(v); };
      const claims = tx.claims.map((c) => {
        const [t, i] = String(c.outpoint).split(':');
        if (!/^[0-9]+$/.test(String(i))) throw new Error('bad outpoint');
        return { outpoint: { txid: hex(t, 64), outIdx: BigInt(i) }, preimage: hex(c.preimage, 64), amountMsat: BigInt(String(c.amountMsat)) };
      });
      // EVERY CLAIM IS A LOCK OF THIS ROUND, AND OF NO OTHER ROUND HERE (kanban #2417, a44 refute 71 s2 of #1757/#2176): one matching claim
      // was enough, and stake_locks / fee_locks are this seat's own - a player who names his round-1 lock X in a round-2 entry at a seat that
      // never stored X for round 1 put X in round 2's set, and one peer replaying round 1's ACCEPTED row (it claims X) made never-settled
      // round 2 "combined elsewhere". Round 1's transaction also claims round 1's other locks (none of them round 2's), and an outpoint this
      // seat holds under an entry of any other round ties the transaction to no round at all.
      const rid = toHex(roundIdBytes).toLowerCase();
      for (const c of claims) {
        const op = `${toHex(c.outpoint.txid)}:${c.outpoint.outIdx}`.toLowerCase();
        if (!ours.has(op)) return false;
        if (typeof this.round.lockRoundsAt === 'function' && this.round.lockRoundsAt(op).some((r) => r !== rid)) return false;
      }
      const payouts = tx.payouts.map((p) => ({ payoutPk: hex(p.payoutPk), msat: BigInt(String(p.msat)),
        ...(p.sent ? { sent: { paymentHash: String(p.sent.paymentHash), gatewayPk: String(p.sent.gatewayPk), expiration: String(p.sent.expiration) } } : {}) }));
      const port = await this.portFor(roundIdBytes);
      if (!port || typeof port.settle !== 'function') return false;
      const built = await port.settle({ claimPk: held.pool.groupPublicKey, claims, payouts, nonce: hex(tx.nonce, 16) });
      return !!built && String(built.message).toLowerCase() === String(messageHex).toLowerCase();
    } catch { return false; }
  }

  /** A series' publication proof this seat lacks, asked of its peers before a settlement is built (kanban #2638); never fails a build. */
  async #pullPublication(roundIdBytes) {
    if (typeof this.publicationPull !== 'function') return;
    try { await this.publicationPull(roundIdBytes); } catch { /* a peer that does not answer is as one that keeps none */ }
  }

  /** WHAT THIS SIGNER NODE WILL SIGN, rebuilt from its own store and the stock client - or the refusal. */
  async message(roundIdBytes) {
    { const held = this.#contestedHold(roundIdBytes); if (held) return held; }
    { const held = this.#attestedHold(roundIdBytes); if (held) return held; }
    const key = toHex(roundIdBytes);
    const kept = this.built.get(key);
    // A POOL BUILT BEFORE A CERTIFICATE MADE THE ROUND A BOOK (kanban #1666) is dropped, never signed: the book's plan is built instead
    if (kept && kept.pool && this.orderBook && this.orderBook.isBook(roundIdBytes)) { this.built.delete(key); this.byPlan.delete(key); }
    else if (kept) return kept;
    await this.#pullPublication(roundIdBytes);
    const got = await this.planOf(roundIdBytes, { withSends: true });
    if (!got.ok) return got;
    if (got.anyFed) return refuse('that round takes any federation: it is signed one federation at a time (name the federation)');
    const { plan, contract, claimPk, held, locks, lockEntry } = got;
    // THE SAME PLAN IS NOT BUILT TWICE (NODE-OPT-1648): `built` is dropped whenever send plans are checked - the coordinator
    // proposes the same ones every winnings sweep while a send is held - and every drop rebuilt the settlement: the losers'
    // P opened again and a stock-client settle run on the shared client directory, 49 a minute across seven idle testnet4
    // seats. The plan is recomputed from the store as before (no client run); built for an identical plan, it is reused.
    const fp = planFingerprint(plan, claimPk, held.signerNode);
    const prior = this.byPlan.get(key);
    if (prior && prior.fp === fp) { this.built.set(key, prior.built); return prior.built; }

    const claims = [], openedP = [];   // openedP: [entry id, P] of each claimed loser (kanban #4323, ruling #4408)
    for (const c of plan.claims) {
      if (c.kind === 'fee') { claims.push(c); continue; }
      const entryId = lockEntry.get(toHex(c.pubkey));
      const opened = await this.stakeSecrets.open({ roundId: roundIdBytes, entryId, needed: receiptsNeeded(contract.settlementSlots) });
      if (!opened.ok) {
        // ONE LOSER NEVER FREEZES A ROUND (kanban #4323, ruling #4360 C): shares gathered that do not open the stake are the same at every
        // seat (opened.definitive) - that lock is left out, expires back to its player, and the round is planned again without it. Too few
        // shares is not definitive (a seat down for a while): the round waits for them, as before.
        if (opened.definitive && this.#leaveOut(roundIdBytes, c.pubkey, opened.why)) return this.message(roundIdBytes);
        // FROM G NO SEAT HOLDING ITS P IS NOT A HOLD (kanban #4323, ruling #4408 4): left out here, taken back in as soon as any seat sends its P
        if (!opened.definitive && this.#pastG(contract) && this.#leaveOutUnheld(roundIdBytes, c.pubkey, entryId, opened.why)) return this.message(roundIdBytes);
        return refuse(`a loser's P could not be opened: ${opened.why}`);
      }
      const lock = locks.get(toHex(c.pubkey));
      if (lock.fields.paymentImage.kind === 'point') {
        const point = this.curve.pointFromScalar(scalarFrom32(opened.preimage) % FIELD);
        if (toHex(point) !== toHex(lock.fields.paymentImage.bytes))
          return refuse('the P the signer nodes opened is not the scalar of the point that loser\'s lock names');
      }
      claims.push({ ...c, preimage: opened.preimage }); openedP.push([entryId, opened.preimage, c.pubkey]);
    }
    const tx = await (await this.portFor(roundIdBytes)).settle({ claimPk, claims, payouts: plan.payouts, nonce: plan.nonce });
    const built = { ok: true, message: fromHex(tx.message), txid: tx.txid, plan, claims, claimPk,
      signerNode: held.signerNode, needed: receiptsNeeded(contract.settlementSlots), nodes: contract.nodes, ...(got.pool ? { pool: true } : {}),   // the committee (kanban #2247, #2260)
      ...this.#carryOf(roundIdBytes, contract, openedP) };
    this.built.set(key, built);
    this.byPlan.set(key, { fp, built });
    if (this.byPlan.size > 4096) this.byPlan.delete(this.byPlan.keys().next().value);
    return built;
  }

  /**
   * THE ROUND'S PLAN FROM THIS SIGNER NODE'S OWN STORE - no preimage opened, nothing cached. `withSends` pays each
   * qualifier with a kept send plan by its outgoing contract (winnings-send.js); without it, the base plan the send
   * plans are proposed and checked against.
   */
  /**
   * THE WINNERS' SHARES OF ROUNDS SETTLED BEFORE A BOOK KEPT THEM: an order book's settlement kept no shares until
   * bookLockSettlement returned them, so every market round settled before kept [] and a season read its winners as losers. Each
   * round this node signed whose kept shares are empty is planned again from its store (planOf - no preimage opened, no client
   * run), and the shares that plan names are kept when the plan pays as many as the signed one did. Answers how many were filled.
   */
  async backfillShares({ limit = 500 } = {}) {
    let rows = [];
    try { rows = this.round.db.prepare("SELECT round_id FROM lock_settlement_shares WHERE shares = '[]' LIMIT ?").all(limit); } catch { return 0; }
    let filled = 0;
    for (const { round_id: rid } of rows) {
      const id = new Uint8Array(rid);
      const moves = this.round.lockSettlementMoves(id);
      if (!moves) continue;
      let got;
      try { got = await this.planOf(id, { withSends: true }); } catch { continue; }
      if (!got || !got.ok || !got.plan || got.plan.payouts.length !== moves.payouts) continue;
      const shares = got.plan.stakeShares || [];
      if (!shares.length) continue;
      this.round.putLockSettlementShares(id, shares);
      filled++;
    }
    return filled;
  }

  #unopened = new Map();   // round id hex -> Map(player key hex -> why): the losers' locks left out of its settlement (kanban #4323)

  /** The losers' locks left out of a round's settlement (ruling #4360 C): this process's, else the store's. */
  #unopenedOf(roundIdBytes) {
    const key = toHex(roundIdBytes);
    let m = this.#unopened.get(key);
    if (!m) {
      try { m = typeof this.round.lockUnopened === 'function' ? this.round.lockUnopened(roundIdBytes) : new Map(); } catch { m = new Map(); }
      this.#unopened.set(key, m);
      if (this.#unopened.size > 4096) this.#unopened.delete(this.#unopened.keys().next().value);
    }
    return m;
  }

  /** Leave one loser's lock out of its round's settlement: true when it was not left out before (the plan is then built again). */
  #leaveOut(roundIdBytes, pubkey, why) {
    const m = this.#unopenedOf(roundIdBytes);
    const pk = toHex(pubkey);
    if (m.has(pk)) return false;
    m.set(pk, String(why));
    try { if (typeof this.round.putLockUnopened === 'function') this.round.putLockUnopened(roundIdBytes, pubkey, why); } catch { /* kept in memory */ }
    this.#dropBuilt(toHex(roundIdBytes));   // every part built on the old plan
    return true;
  }

  #unheld = new Map();   // round id hex -> Map(player key hex -> { why, entry }): left out from G, no P held here (kanban #4323, ruling #4408)

  /** Past the round's deadline G = final_after + 30 min (ruling #4408 2), by this seat's clock. */
  #pastG(contract) {
    try { return BigInt(Math.floor(Number(this.now()))) >= windowsOf(contract).finalAfterMs + GATHER_DEADLINE_MS; } catch { return false; }
  }

  /** From G, leave out a loser's lock whose P this seat does not hold: true when it was not left out before (the plan is built again). */
  #leaveOutUnheld(roundIdBytes, pubkey, entryId, why) {
    const rid = toHex(roundIdBytes);
    let m = this.#unheld.get(rid);
    if (!m) { m = new Map(); this.#unheld.set(rid, m); if (this.#unheld.size > 4096) this.#unheld.delete(this.#unheld.keys().next().value); }
    const pk = toHex(pubkey);
    if (m.has(pk)) return false;
    m.set(pk, { why: `its secret could not be opened by any seat by final_after + 30 min (${String(why)})`, entry: entryId ? toHex(entryId) : null });
    this.#dropBuilt(rid);
    return true;
  }

  #dropBuilt(rid) {
    for (const k of [...this.built.keys()]) if (k === rid || k.startsWith(`${rid}:fed:`)) this.built.delete(k);
    this.byPlan.delete(rid);
  }

  /** The claimed losers' P a built settlement keeps beside its claims (ruling #4408 3), and its deadline G - carried only from G (carryFor). */
  #carryOf(roundIdBytes, contract, openedP) {
    let gAtMs = null;
    try { gAtMs = windowsOf(contract).finalAfterMs + GATHER_DEADLINE_MS; } catch { gAtMs = null; }
    return { openedP: openedP.filter(([e, p]) => e instanceof Uint8Array && p instanceof Uint8Array).map(([e, p, pk]) => [toHex(e), toHex(p), toHex(pk)]), gAtMs };
  }

  /** What a commit ask for `m` carries (ruling #4408 3-4), or null before G: every claimed loser's P, and the locks left out for want of one. */
  carryFor(roundIdBytes, m) {
    if (!m || m.gAtMs === null || m.gAtMs === undefined || BigInt(Math.floor(Number(this.now()))) < m.gAtMs) return null;
    const u = this.#unheld.get(toHex(roundIdBytes));
    return { opened: (m.openedP || []).map(([e, p]) => [e, p]), leftOut: u ? [...u.keys()] : [] };
  }

  /**
   * A LOSER'S P ANOTHER SEAT SENT (ruling #4408 3-4): with its plan, or with its refusal of a plan that left that lock out. Checked by
   * StakeSecrets.offer (P*G == the stake point, or H(P)); taken, a lock left out here for want of it is claimed by the next build. True when taken.
   */
  takeOpened(roundIdBytes, entryHex, pHex) {
    if (!this.stakeSecrets || typeof this.stakeSecrets.offer !== 'function') return false;
    const row = this.round.get(roundIdBytes);
    let contract;
    try { contract = decodeRoundContract(new Uint8Array(row.contract)); } catch { return false; }
    if (!this.#pastG(contract)) return false;
    let got;
    try { got = this.stakeSecrets.offer({ entryId: fromHex(entryHex), preimage: fromHex(pHex) }); } catch { return false; }
    if (!got || !got.ok) return false;
    const rid = toHex(roundIdBytes);
    const u = this.#unheld.get(rid);
    if (u) for (const [pk, v] of [...u]) if (v.entry === String(entryHex).toLowerCase()) { u.delete(pk); this.#dropBuilt(rid); }
    return true;
  }

  /** The P's peers sent with their refusals of a plan that left their locks out (ruling #4408 4), each taken as takeOpened takes it: how many. */
  takeRefusedP(roundIdBytes, refused) {
    let n = 0;
    for (const why of refused || []) for (const [, e, p] of String(why).matchAll(OPENED_TOKEN)) if (this.takeOpened(roundIdBytes, e, p)) n++;
    return n;
  }

  async planOf(roundIdBytes, { withSends = false } = {}) {
    const key = toHex(roundIdBytes);
    const row = this.round.get(roundIdBytes);
    if (!row) return refuse('this node holds no such round', 404);
    const contract = decodeRoundContract(new Uint8Array(row.contract));
    if (!locksStake(contract)) return refuse('that round\'s stake is not a federation lock, so there is no lock to claim');
    if (!this.port || typeof this.port.settle !== 'function') return refuse('this signer node reaches no federation, so it settles nothing');
    const held = roundKeyHeld(this.dkg, this.round, roundIdBytes, contract.nodes);   // kanban #4450: the key the round's locks name
    if (!held.ok) return refuse(`this signer node holds no share of the round's claim key: ${held.why}`);
    const claimPk = held.pool.groupPublicKey;
    // NO PLAYER-NODE CONFLICT GATE (§5A.13, RULED 2026-10-14 ~20:01Z): a player declares no operator, and no
    // signer node is kept out of a settlement, nor a round voided, by a declaration; self-dealing is priced by the 5-of-7 bonded
    // slots (§5A.6) and overturnable by replay (§13A)
    const anyFed = takesAnyFederation(contract);
    // AN ATTESTED ROUND (§0A.7a): its plan is its pari-mutuel table's, on a final outcome only
    { const a = this.#attestedOf(roundIdBytes);
      if (a) {
        if (!a.finality.final) return refuse(this.#attestedHold(roundIdBytes)?.why || 'an attested round whose outcome is not final');
        return this.#attestedPlan(roundIdBytes, a, claimPk, held);
      } }

    const on0 = this.entriesOnRecord(roundIdBytes, contract);
    if (!on0.ok) return on0;
    // A LOCK TO ANOTHER KEY IS NO ENTRY OF THE ROUND (kanban #4461, ruling #4472 3): one that still reached the lock set (an old seat's door, or
    // one before it heard of the first lock) is a gone stake - not in the game, not claimed, back to its owner at expiry
    const offKey = (e) => offRoundKey(this.round.stakeLock(e.entryId), claimPk) || offRoundKey(this.round.feeLock ? this.round.feeLock(e.entryId) : null, claimPk);
    const on = on0.entries.some(offKey) ? { ...on0, entries: on0.entries.filter((e) => !offKey(e)), leftOut: [...(on0.leftOut || []), ...on0.entries.filter(offKey).map((e) => ({ entryId: e.entryId, why: 'left out: its lock names another claim key than the round\'s (ruling #4472 3)' }))] } : on0;
    // the losers' locks left out (kanban #4323): those whose shares do not open them (ruling #4360 C), and from G those no seat sent a P for (#4408)
    const unopened = new Map([...this.#unopenedOf(roundIdBytes), ...[...(this.#unheld.get(key) || new Map())].map(([pk, v]) => [pk, v.why])]);
    // THE GAME'S PAYOUT RULE: §18A's curve or its manifest's top split - the table every seat settles by
    const rule = payoutRuleOfRound(contract, this.round.plugins);
    if (!rule.ok) return refuse(`no lock is claimed: ${rule.why}`);
    const payoutShares = rule.payoutShares;
    const locks = new Map();
    const lockEntry = new Map();
    for (const e of on.entries) {
      const lock = this.round.stakeLock(e.entryId);
      if (!lock) continue;
      const fields = lockFieldsFromJson(lock.fields);
      if (toHex(fields.claimPk) !== toHex(claimPk)) return refuse('a lock of this round names another claim key than the round\'s');
      locks.set(toHex(e.pubkey), { outpoint: outpointOf(lock.outpoint), amountMsat: fields.amountMsat, refundPk: fields.refundPk, fields });
      lockEntry.set(toHex(e.pubkey), e.entryId);
    }
    // AND EVERY FEE LOCK THIS SIGNER NODE VERIFIED (Pick A), with the F its entry hands over.
    const feeLocks = new Map();
    for (const e of on.entries) {
      const fl = this.round.feeLock ? this.round.feeLock(e.entryId) : null;
      if (!fl) continue;
      const fields = lockFieldsFromJson(fl.fields);
      if (toHex(fields.claimPk) !== toHex(claimPk)) return refuse('a fee lock of this round names another claim key than the round\'s');
      feeLocks.set(toHex(e.pubkey), { outpoint: outpointOf(fl.outpoint), amountMsat: fields.amountMsat, preimage: e.feePreimage });
    }
    // A ROUND THAT TAKES ANY FEDERATION: each claimed lock's federation is its entry's (entryFederation), each federation's fee
    // rule its own port's, read once; the plan decided once and split into one transaction per federation (federationPlans)
    // A PROTOCOL-27 ROUND'S FEE LOCKS HOLD THE DEVELOPERS' AND THE RESERVES' PARTS TOO (kanban #1486)
    const gf = await this.giftsFor(contract, { feeLocks: feeLocks.size });
    if (!gf.ok) return gf;
    if (anyFed) {
      const ds = on.entries.some((e) => e.atTheDoor) && this.donationSetFor ? this.donationSetFor(contract) : null;
      const fed = await this.#federationsOf(roundIdBytes, contract, on.entries.map((e) => ({ entryId: e.entryId, pubkey: e.pubkey })), locks, feeLocks);
      if (!fed.ok) return fed;
      const reserveKeys = new Map();
      if (gf.gifts) for (const fid of fed.federationIds) reserveKeys.set(fid, this.reserveKeyFor ? await this.reserveKeyFor(fid).catch(() => null) : null);
      const got = federationPlans({ roundId: roundIdBytes, entries: on.entries, minScore: contract.minScore, payoutShares, locks, feeLocks,
        signerNodes: feeLocks.size ? this.signerNodesFor(roundIdBytes, contract) : null, contract, donationSet: ds && ds.ok ? ds.set : null,
        // kanban #2993 (audit settle r2-1): the fee set in force (websitePct, the nodes' fee) as the one-federation path has it - left out, a
        // round that takes any federation paid websites the 10 % default whatever the network voted
        ...this.roundFees(contract), ...(gf.gifts ? { gifts: gf.gifts } : {}), ...(unopened.size ? { unopened } : {}) }, { ...fed, reserveKeyOf: (fid) => reserveKeys.get(fid) || null });
      if (!got.ok) return refuse(`no lock is claimed: ${got.why}`);
      return { ok: true, anyFed: true, plan: got.plan, split: got.split, base: { plan: got.plan, entryOf: lockEntry }, contract, claimPk, held, locks, lockEntry };
    }
    let fees = this.fees.get(key);
    if (!fees) { fees = await (await this.portFor(roundIdBytes)).fees(); this.fees.set(key, fees); }
    // THE POOL (RULED 2026-09-23): only a qualifier whose entry named a Lightning address at this signer node is paid;
    // the others' shares are split over them, and with none nothing of the stakes is claimed. Every signer node reads
    // its own rows; a peer holding another set rebuilds other amounts and refuses the proposer's plan by name.
    const addressed = new Set();
    for (const e of on.entries) if (this.round.payoutAddress && this.round.payoutAddress(e.entryId)) addressed.add(toHex(e.pubkey));
    const ds = on.entries.some((e) => e.atTheDoor) && this.donationSetFor ? this.donationSetFor(contract) : null;
    const args = { roundId: roundIdBytes, entries: on.entries, minScore: contract.minScore, payoutShares, locks, fees,
      feeLocks, signerNodes: feeLocks.size ? this.signerNodesFor(roundIdBytes, contract) : null, contract, addressed,
      donationSet: ds && ds.ok ? ds.set : null, ...this.roundFees(contract), ...(gf.gifts ? { gifts: gf.gifts } : {}),
      ...(unopened.size ? { unopened } : {}) };
    let plan = lockSettlement(args);
    if (!plan.ok) return refuse(`no lock is claimed: ${plan.why}`);
    if (plan.nothing) return refuse(`no lock is claimed: ${plan.why}`, 409, plan.noFill ? REFUSAL.NOTHING_CLAIMED : null);
    const base = { plan, entryOf: lockEntry };
    // THE PLAN THAT IS SIGNED pays every addressed qualifier by its accepted send - never by a contract its key moves.
    if (withSends && plan.payouts.some((p) => p.kind === 'qualifier' || p.kind === 'donation')) {
      if (!this.winnings) return refuse('this signer node sends no winnings, so it builds no payout to a named address');
      plan = lockSettlement({ ...args, sends: this.winnings.sendsFor(roundIdBytes, base, claimPk), requireSends: true });
      if (!plan.ok) return refuse(`no lock is claimed: ${plan.why}`);
    }
    return { ok: true, plan, base, contract, claimPk, held, locks, lockEntry };
  }

  /**
   * WHAT THE SIGNER NODES' SETTLEMENT MOVES, AS THIS SIGNER NODE BUILT IT - for a reader (GET
   * /lock-settlement): every input with its kind and msat, every payout with its
   * kind, key, msat and the federation's fee on it, the input fees, the txid. Null
   * until this signer node has built it.
   */
  summary(roundIdBytes) {
    const m = this.built.get(toHex(roundIdBytes));
    if (m && m.ok) return planSummary(m.txid, m.plan);
    const kept = this.summaries.get(toHex(roundIdBytes));
    return kept || null;
  }

  /**
   * WHAT A SETTLEMENT MOVED, AFTER A RESTART TOO (playtest 2026-10-04: a DELIVERED player's 96 sat read
   * "paying out" for 2 h). `summary` read only the settlement this process built, so every round settled before a
   * restart answered "moved": null - and a page that cannot read the settlement never asks for its stake back. Measured
   * on testnet4: round 3568d136 ACCEPTED with moved null after the seats' 12:30Z and 13:19Z restarts. A round this signer
   * node settled (its moves kept at signing) is answered from its plan rebuilt from the store - no preimage opened, no
   * client run - when that plan claims and pays as many as the signed one did; else null, as before. Kept once found.
   */
  async summaryOf(roundIdBytes) {
    const now = this.summary(roundIdBytes);
    if (now) return now;
    const moves = this.round.lockSettlementMoves(roundIdBytes);
    if (!moves) return null;
    // A REBUILD THAT DID NOT MATCH IS NOT TRIED AGAIN ON EVERY READ (kanban #2737, #1489 r6-settle-2): GET /settled and /lock-settlement are
    // public, and a round whose plan does not rebuild to its kept moves (ACCEPTED on another asker's txid, a game version no longer hosted,
    // any refusal of planOf) was rebuilt whole on every read - up to 500 plans per stranger's GET. Its miss is kept SUMMARY_MISS_MS.
    const key = toHex(roundIdBytes), missed = this.summaryMisses.get(key);
    if (missed !== undefined && Date.now() - missed < SUMMARY_MISS_MS) return null;
    const miss = () => { this.summaryMisses.delete(key); this.summaryMisses.set(key, Date.now()); if (this.summaryMisses.size > 4096) this.summaryMisses.delete(this.summaryMisses.keys().next().value); return null; };
    let got;
    try { got = await this.planOf(roundIdBytes, { withSends: true }); } catch { return miss(); }
    if (!got || !got.ok) return miss();
    if (got.plan.claims.length !== moves.claims.length || got.plan.payouts.length !== moves.payouts) return miss();
    this.summaryMisses.delete(key);
    const s = planSummary(moves.txid, got.plan);
    this.summaries.set(toHex(roundIdBytes), s);
    if (this.summaries.size > 4096) this.summaries.delete(this.summaries.keys().next().value);
    return s;
  }

  /**
   * AN ORDER BOOK'S BATCHES READ AGAIN FROM THE OTHER SEATS (kanban #740), for a settlement whose fills or plan another seat rebuilt
   * otherwise: answers whether a certified batch this seat lacked was taken - and then every settlement built here for the round is
   * dropped, to be built again from the store. Not a book round, or nothing new: false, nothing dropped.
   */
  async bookResync(roundIdBytes) {
    const key = toHex(roundIdBytes);
    // AT MOST ONE READ A ROUND EVERY 30 S: an asker that keeps naming other bytes does not make an overloaded seat read every peer each time
    const last = this.#resyncedAt.get(key) || 0;
    if (Date.now() - last < 30000) return false;
    const book = !!this.orderBook && (this.orderBook.takesOrders ? this.orderBook.takesOrders(roundIdBytes) : this.orderBook.isBook(roundIdBytes));
    if (!book && !this.pickResync) return false;
    this.#resyncedAt.set(key, Date.now());
    if (this.#resyncedAt.size > 4096) this.#resyncedAt.delete(this.#resyncedAt.keys().next().value);
    // A POOL'S PLAIN PICK THIS SEAT HELD STAKE-UNSEEN (kanban #2198, #2293): its locks asked of the peers again, a book round's too
    let fresh = false;
    if (this.pickResync) { try { fresh = !!(await this.pickResync(roundIdBytes)); } catch { fresh = false; } }
    if (book) { const got = await this.orderBook.sync(roundIdBytes, { force: true }); if (got.ok && got.fresh) fresh = true; }
    if (!fresh) return false;
    for (const k of [...this.built.keys()]) if (k === key || k.startsWith(`${key}:fed:`)) this.built.delete(k);
    return true;
  }
  #resyncedAt = new Map();   // round id hex -> when its book was last read again on a mismatch (bookResync)

  /**
   * THE PEERS' COMMITMENTS, each asked at the same time and within a bound (kanban #1061): the list needs a threshold, not every seat, so a hung seat costs the grace and
   * not the settlement. Answers `signers`, this seat first and the peers in their order, and `refused`, each seat that is not among them, named.
   */
  async #peerCommitments(roundIdBytes, own, query, m, { entry = null, federation = null } = {}) {
    // THIS PASS'S ASK, SIGNED BY THIS SEAT'S NODE KEY (kanban #2386, #2389): each peer keeps the pair it draws for this seat in this seat's own
    // bucket and spends it only on the list this seat signs (a seat with no node key - a test's stub store - asks unsigned, the same bytes as before)
    let headers = {};
    let cq = `${query}&txid=${m.txid}`;
    if (this.#ownKey()) {
      const ask = toHex(this.random(32)).slice(0, 32);
      const askedAt = Number(this.now());
      headers = sendPlanAskHeaders(this.round, { kind: PLAN_ASK.SETTLE_COMMIT, roundId: roundIdBytes, lateEntryId: entry || null,
        body: settleCommitAskBody({ txid: m.txid, federation, ask, at: askedAt }) });
      cq = `${cq}&ask=${ask}&at=${askedAt}`;
    }
    // FROM G THE ASK CARRIES THE LOSERS' P (kanban #4323, ruling #4408 3): a seat that gathered too few shares checks each P*G itself
    const carry = this.carryFor(roundIdBytes, m);
    const carried = carry ? { body: Buffer.from(JSON.stringify(carry)) } : {};
    const asked = await askPeers(this.peersFor(roundIdBytes), async (base, signal) => {
      const r = await this.fetcher(`${base}/settle-commit?${cq}`, { method: 'POST', headers, signal, ...carried });
      if (!r.ok) return { why: String(await whyUpTo(r)).trim() };
      return { commitment: decodePeerCommitment(new Uint8Array(await binaryUpTo(r, PEER_FROST_BYTES))) };   // its nonces are points, or it is refused (kanban #2331, #2345)
    }, { boundMs: this.peerAskMs, graceMs: this.peerGraceMs, enough: m.needed - 1, counts: (x) => !!x.commitment });
    const signers = [{ base: null, commitment: own.commitment }];
    const refused = [];
    // A COMMITMENT UNDER ANOTHER SIGNER'S ID IS A REFUSAL (kanban #2402, #2471): listed, it made this seat's own share() refuse the list
    // with nobody left off, every pass. A seat left off this settlement before is read last, so its forged id never pushes out an honest one.
    // One under an id a PEER already holds is listed beside it (`contest`, kanban #2402 a45-refute-3 s1-2): the share check decides which one stands.
    for (const { peer: base, value, error } of leftOffLast(asked, this.#lists.withheld.get(query))) {
      const bad = value && value.commitment ? peerCommitmentRefusal(value.commitment, signers, { contest: true }) : null;
      if (value && value.commitment && !bad) signers.push({ base, commitment: value.commitment });
      else refused.push(`${base}: ${bad || (value ? value.why : error.message)}`);
    }
    // A SEAT THAT HOLDS THE P OF A LOCK THIS PLAN LEFT OUT refuses it and sends that P (ruling #4408 4): taken, the next build claims the lock
    if (carry) this.takeRefusedP(roundIdBytes, refused);
    return { signers, refused };
  }

  // THE SEATS ON THE NEXT LIST (kanban #1070; nonce-pool.js SignerLists, #2044): every seat that commits goes on the list and every seat on a list must give its share, so a
  // seat that commits and withholds is left out while enough others remain, and a list poisoned by a listed seat (423) tries the lists that leave out who read it
  #lists = new SignerLists();

  /**
   * ROUND TWO, AND THE COMBINED SIGNATURE: every seat on the list gives its share over it. Answers { ok, signature }, or a refusal, with `withheld` the doors at fault: the seat
   * that gave none, or by their public shares (dkg.publicSharesFor) those whose share does not stand. `own` the settlement's scope.
   */
  async #gatherShares(roundIdBytes, m, q, signers, own) {
    // EACH PEER UNDER ITS OWN ID (kanban #1807, forfeit.js misnamedSigners), checked before any share is asked; a list that still throws is a refusal, never an abort
    // THE COMMITTEE IS m.nodes (kanban #2247, #2260): message(), lateMessage() and fedMessage() carry no contract, so m.contract.nodes was undefined - the range
    // check was off and the public-share check threw, and a forger under an id no peer named stopped every pass without ever being left out
    const misnamed = misnamedSigners(signers, m.nodes);
    if (misnamed.out.length) return { ...refuse(`${misnamed.out[0]} committed under an id that is not its own on this list`), withheld: misnamed.out };
    // ONE DOOR PER ID ON THIS LIST (kanban #2247, #2260, forfeit.js misnamedSigners): the others naming it are set aside for this pass
    const list = misnamed.aside.length ? signers.filter((s) => !misnamed.aside.includes(s.base)) : signers;
    let got;
    try { got = await this.#gatherChecked(roundIdBytes, m, q, list, own); }
    catch (e) { got = { ...refuse(`the settlement list could not be signed: ${e.message}`, 500), withheld: [] }; }
    if (!got.ok && misnamed.kept.length && !(got.withheld && got.withheld.length)) got = { ...got, withheld: misnamed.kept };
    return got;
  }

  async #gatherChecked(roundIdBytes, m, q, signers, own) {
    const commitments = signers.map((s) => s.commitment).sort((a, b) => a.id - b.id);
    const mine = await this.share(roundIdBytes, commitments, { ...own, own: true });
    if (!mine.ok) return mine;
    // EVERY PEER ON THE LIST AT ONCE, WITHIN THE BOUND (kanban #1061): there is no threshold here, the binding factors are over the whole list. Each share is over the one list,
    // whichever answers first, and one that hung after its commitment is left off the next list like one that refused. `shares` keeps the list's order, this seat first.
    const body = encodeCommitments(commitments);
    // SIGNED BY THIS SEAT (kanban #2386, #2389): the list spends only the pairs this seat's own commit asks drew
    const headers = sendPlanAskHeaders(this.round, { kind: PLAN_ASK.SETTLE_SHARE, roundId: roundIdBytes, lateEntryId: own.entry || null, body });
    const asked = await askPeers(signers.filter((s) => s.base !== null).map((s) => s.base), async (base, signal) => {
      const r = await this.fetcher(`${base}/settle-share?${q}`, { method: 'POST', body, headers, signal });
      if (!r.ok) return { status: r.status, why: String(await whyUpTo(r)).trim() };
      return { share: decodeShare(new Uint8Array(await binaryUpTo(r, PEER_FROST_BYTES))) };
    }, { boundMs: this.peerAskMs });
    // A PAIR SPENT ON ANOTHER LIST (kanban #2044, the forfeit's #1699): `poisoned`, and the seat refusing is not at fault
    const failed = sharesRefused(asked);
    if (failed) return failed;
    const shares = [mine.share, ...asked.map((x) => x.value.share)];
    const { signature } = aggregate340({ commitments, message: m.message, groupPublicKey: m.claimPk, shares, curve: this.curve });
    if (schnorr.verify(signature, m.message, m.claimPk.subarray(1))) return { ok: true, signature };
    const held = this.dkg && this.dkg.publicSharesFor ? this.dkg.publicSharesFor(m.nodes, { claimPk: m.claimPk }) : null;   // kanban #4450: the key signed under
    const spoilt = spoiltShares({ signers, shares, held, m, commitments, curve: this.curve });
    return { ...refuse('the combined settlement signature does not verify under the round\'s claim key', 500), withheld: spoilt.map((s) => s.base) };
  }

  /**
   * THE COMBINED SIGNATURE, HANDED ON BEFORE THE SUBMIT: to every peer, not only those on the list, since a slow seat left off it committed all the same and keeps the
   * signature if it rebuilt these bytes; one that did not refuses it. A seat that misses it asks again, so the submit waits for no more than the threshold's answers.
   */
  async #handSignature(roundIdBytes, query, signature, m) {
    await askPeers(this.peersFor(roundIdBytes), (base, signal) => this.fetcher(`${base}/settle-signature?${query}`, { method: 'POST', body: signature, signal }),
      { boundMs: this.peerAskMs, graceMs: this.peerGraceMs, enough: m.needed - 1 });
  }

  /** ROUND ONE: this signer node's nonce commitment for the settlement it would sign. */
  async commit(roundIdBytes, { txid = null, entry = null, federation = null, header = null, ask = null, at: askedAt = null, own = false, carried = null } = {}) {
    const build = () => (federation ? this.fedMessage(roundIdBytes, federation) : entry ? this.lateMessage(roundIdBytes, entry) : this.message(roundIdBytes));
    // THE LOSERS' P THE ASKER'S PLAN CARRIES FROM G (kanban #4323, ruling #4408 3): each checked here (P*G == the stake point) before the build
    if (carried && !entry && !own) for (const [e, p] of carried.opened) this.takeOpened(roundIdBytes, e, p);
    let m = await build();
    // AN ORDER BOOK REBUILT OTHERWISE THAN THE ASKER'S, OR NOT AT ALL (kanban #740): the asker built bytes this seat did not - the other
    // seats' certified batches are read again (the read kept for the round may be older than a batch this seat missed), and with one
    // taken, the settlement is built again from the store
    if (txid && !entry && (!m.ok || String(txid).toLowerCase() !== String(m.txid).toLowerCase()) && (await this.bookResync(roundIdBytes))) m = await build();
    if (!m.ok) return m;
    // A COMMITMENT ONLY TO THE BYTES THE ASKER BUILT (measured on a 5-of-7): a signer node that rebuilt another
    // settlement - it saw a run end differently - would otherwise commit, and its share over its own bytes spoils the
    // combined signature for everyone. It refuses by name, and the threshold of the others decides.
    // A PLAN THAT LEAVES OUT A LOCK THIS SEAT HOLDS THE P OF is refused with that P (ruling #4408 4): the asker's next build claims it
    if (txid && carried && !entry && String(txid).toLowerCase() !== String(m.txid).toLowerCase() && this.carryFor(roundIdBytes, m)) {
      const left = new Set(carried.leftOut);
      const sent = (m.openedP || []).filter(([, , pk]) => left.has(pk)).map(([e, p]) => `opened=${e}:${p}`);
      if (sent.length) return refuse(`this signer node holds the P of a lock that plan leaves out: ${sent.join(' ')}`, 409);
    }
    if (txid && String(txid).toLowerCase() !== String(m.txid).toLowerCase())
      return refuse(`this signer node rebuilt settlement ${String(m.txid).slice(0, 16)}, not ${String(txid).slice(0, 16)}: it commits to no other bytes`, 409);
    const key = federation ? `${toHex(roundIdBytes)}:fed:${String(federation).toLowerCase()}` : entry ? `${toHex(roundIdBytes)}:${toHex(entry)}` : toHex(roundIdBytes);
    // A PAIR THAT SIGNED A LIST IS SPENT, and a new pair signs the next one (kanban #1070; a reserve payout's rule too: "a nonce pair signs one list once"): a list that never
    // completed - one seat on it gave no share - otherwise left every seat that signed it refusing any other until it restarted.
    // EVERY COMMIT ITS OWN PAIR (kanban #1489): an unspent pair was handed to whoever asked next, so anyone at the door - no seat needed - took the pair an asker had
    // just been given and spent it on a list of that commitment and four invented ones; the asker's list was then refused ("keeps no second pair") at every seat and no
    // pass reached the threshold. Now no pair is handed out twice: a list from outside spends only the pair its own commit drew.
    // NO PAIR PUSHED OUT BY A FLOOD, NO COMMIT REFUSED FOR ROOM (kanban #1610, #2044): nonce-pool.js, the forfeit's rule; `own` the pair of this seat's own pass
    // ...AND EACH ASKER HAS ITS OWN POOL (kanban #2386, #2389; WinningsSend's #2308): this seat's own pass, each seat of the round that signs its ask
    // (PLAN_ASK.SETTLE_COMMIT), and the unsigned asks together: a stranger fills only the unsigned one. A signed pass's ask id gives a replay the same pair.
    const now = Number(this.now());
    const keptMs = 2 * this.peerAskMs + this.peerGraceMs;
    const who = commitAsker({ own, header, ask, at: askedAt, now, keptMs,
      check: () => this.#askedBy(header, PLAN_ASK.SETTLE_COMMIT, roundIdBytes, m, entry, settleCommitAskBody({ txid: txid === null ? m.txid : txid, federation, ask, at: askedAt })) });
    if (!who.ok) return who;
    const again = this.pairs.replayed(who.askKey);
    if (again && toHex(again.message) === toHex(m.message)) return { ok: true, commitment: again.commitment };
    const hiding = nonceGenerate340(this.random(32), m.signerNode.share);
    const binding = nonceGenerate340(this.random(32), m.signerNode.share);
    const commitment = { id: m.signerNode.id, hiding: this.curve.pointFromScalar(hiding), binding: this.curve.pointFromScalar(binding) };
    const kept = this.pairs.add(key, { message: m.message, hiding, binding, commitment }, { own: who.asker === OWN, asker: who.asker, askKey: who.askKey });
    if (!kept.ok) return refuse(kept.why, kept.status);
    return { ok: true, commitment };
  }

  /** This seat's own node key, hex, or null when it holds none (a test's stub store). */
  #ownKey() {
    const pk = this.round && this.round.pubkey;
    return this.round && this.round.identity && this.round.identity.secret && pk ? toHex(pk).toLowerCase() : null;
  }

  /**
   * A SIGNED COMMIT OR SHARE ASK (kanban #2386, #2389): { ok, who } when a seat of the round signed these bytes - the round contract's nodes the
   * settlement `m` was built from, else read from this seat's store as server.js reads them for every signed send ask.
   */
  #askedBy(header, kind, roundIdBytes, m, entry, body) {
    let seats = m && m.contract && Array.isArray(m.contract.nodes) ? m.contract.nodes : null;
    if (!seats) {
      const row = this.round && typeof this.round.get === 'function' ? this.round.get(roundIdBytes) : null;
      if (!row || !row.contract) return { ok: false, why: 'this seat holds no contract of that round to check the asker against' };
      try { seats = decodeRoundContract(new Uint8Array(row.contract)).nodes; } catch (e) { return { ok: false, why: `the round's contract does not decode: ${e.message}` }; }
    }
    return checkSendPlanAsk(header, { kind, roundId: roundIdBytes, lateEntryId: entry || null, body, seats });
  }

  /**
   * CLAIMING ON DISK BEFORE THIS SEAT'S WORD ON A SETTLEMENT LEAVES IT (kanban #1184): every lock the settlement claims is checked first - one this
   * seat forfeited back to its player (RETURNING) refuses the share or take by name - then each is written CLAIMING (forfeit.js LOCK_FATE), so
   * a later ENTRY_VOID or qualifier rule at this seat signs no forfeit of the same lock. { ok } or a refusal.
   */
  #claiming(roundIdBytes, m, step) {
    const outpoints = (m.claims || []).map((c) => `${toHex(c.outpoint.txid)}:${c.outpoint.outIdx}`);
    for (const o of outpoints) {
      const st = lockFateStep(lockFateOf(this.round, roundIdBytes, o), LOCK_FATE.CLAIMING);
      if (!st.ok) return refuse(`lock ${o.slice(0, 16)}: ${st.why}`);
    }
    for (const o of outpoints) {
      const w = markLockFate(this.round, { roundId: roundIdBytes, outpoint: o, state: LOCK_FATE.CLAIMING, txid: m.txid, why: step });
      if (!w.ok) return refuse(`lock ${o.slice(0, 16)}: ${w.why}`);
    }
    return { ok: true };
  }

  /** ROUND TWO: this signer node's signature share over the txid it rebuilt, for ONE commitment list. */
  async share(roundIdBytes, commitments, { entry = null, federation = null, header = null, own: local = false } = {}) {
    const m = federation ? await this.fedMessage(roundIdBytes, federation) : entry ? await this.lateMessage(roundIdBytes, entry) : await this.message(roundIdBytes);
    if (!m.ok) return m;
    const scope = federation ? `${toHex(roundIdBytes)}:fed:${String(federation).toLowerCase()}` : entry ? `${toHex(roundIdBytes)}:${toHex(entry)}` : toHex(roundIdBytes);
    if (!this.pairs.holds(scope)) return refuse('this signer node committed to no settlement of that round');
    // NO LIST LONGER THAN A COMMITTEE (kanban #1672): a stranger's 85 598-commitment list held the loop ~49 s; refused before any curve work
    // (the committee this seat actually has, kanban #2247, #2260)
    { const why = commitmentListRefusal(commitments, { needed: m.needed, nodes: m.nodes || (m.contract && m.contract.nodes) }); if (why) return refuse(why); }
    // THE PAIR THE LIST NAMES (kanban #1489): the one whose commitment the list carries, of those this seat handed out for these bytes.
    const own = commitments.find((c) => String(c.id) === String(m.signerNode.id));
    const found = own ? this.pairs.get(scope, own) : null;
    const pair = found && toHex(found.message) === toHex(m.message) ? found : null;
    if (!pair) return refuse('that list does not carry this signer node\'s own commitment');
    // ONLY THE ASKER THAT DREW THE PAIR SPENDS IT (kanban #2386, #2389; WinningsSend's #2322): a committee seat handed the asker's list re-posted
    // it to every other seat with only its own commitment swapped, each spent its pair on that list and refused the asker's ("keeps no second
    // pair"), and one seat of seven stopped the settlement - and every winner's send - for good. Now a list spends a pair only when the same
    // asker signs it (PLAN_ASK.SETTLE_SHARE over the list's bytes); a pair an unsigned ask drew, only on an unsigned list; this seat's own, only in its own pass.
    { const by = shareAsker({ own: local, header, check: () => this.#askedBy(header, PLAN_ASK.SETTLE_SHARE, roundIdBytes, m, entry, encodeCommitments(commitments)) });
      if (!by.ok) return by;
      const no = spendRefusal(pair, by.by); if (no) return no; }
    if (commitments.length < m.needed) return refuse(`${commitments.length} commitments, and this round's key signs at ${m.needed}`);
    const key = listKey(commitments);
    if (pair.list && pair.list !== key) return refuse('this signer node signed that settlement over another list, and keeps no second pair', BOUND_ELSEWHERE);
    if (pair.share === null) {
      { const c = this.#claiming(roundIdBytes, m, 'a settlement share given'); if (!c.ok) return c; }
      // A SPENT PAIR KEEPS ITS LIST AND ITS SHARE, NEVER ITS NONCES (kanban #2044, the forfeit's #1699)
      NoncePool.spend(pair, key, signShare340({ id: pair.commitment.id, share: m.signerNode.share, groupPublicKey: m.claimPk,
        nonces: { hiding: pair.hiding, binding: pair.binding }, message: m.message, commitments, curve: this.curve }));
    }
    return { ok: true, share: pair.share };
  }

  /** A combined signature handed over by a peer: kept only if it verifies over what THIS signer node rebuilt. */
  async take(roundIdBytes, signature, { entry = null, federation = null } = {}) {
    const m = federation ? await this.fedMessage(roundIdBytes, federation) : entry ? await this.lateMessage(roundIdBytes, entry) : await this.message(roundIdBytes);
    if (!m.ok) return m;
    if (!schnorr.verify(signature, m.message, m.claimPk.subarray(1))) return refuse('that settlement signature does not verify under the round\'s claim key');
    { const c = this.#claiming(roundIdBytes, m, 'a settlement handed and kept'); if (!c.ok) return c; }
    if (federation || entry) {
      // THE SAME RULE AS THE ROUND'S ROW (kanban #1172): a REFUSED row takes a handed signature (the asker signed again); ACCEPTED never moves; the
      // txid kept with what it moves, and the federation asked soon
      const where = federation ? { federation } : { entry };
      const held = this.#scopeRow(roundIdBytes, where);
      this.keepScopedMoves(roundIdBytes, where, m);
      if (!held || held.state === REFUSED || (held.state === SUBMITTING && held.txid !== m.txid))
        this.#putScoped(roundIdBytes, where, { txid: m.txid, message: m.message, signature, state: SUBMITTING,
          why: 'signed by the signer nodes; submitted by the signer node that combined it' });
      if (federation) this.confirmSoon(roundIdBytes);
      return { ok: true };
    }
    // A SIGNATURE OVER THE BYTES THIS SIGNER NODE REBUILDS NOW replaces a SUBMITTING row of other bytes: the proposer
    // re-signs only after the federation answered that the old settlement is not in (measured: after a fee-rule change
    // across a restart, the proposer held ACCEPTED on the new txid and this node SUBMITTING on the old one for good).
    const held = this.round.lockSettlement(roundIdBytes);
    // A REFUSED ROW TAKES A HANDED SIGNATURE TOO (kanban #1171): the asker signed again after its first refusal; ACCEPTED never moves
    if (!held || held.state === REFUSED || (held.state === SUBMITTING && held.txid !== m.txid)) {
      this.keepMoves(roundIdBytes, m);
      this.#putRow(roundIdBytes, { txid: m.txid, message: m.message, signature, state: SUBMITTING,
        why: 'signed by the signer nodes; submitted by the signer node that combined it' });
    }
    // AND IT ASKS THE FEDERATION SOON, not on the minute's sweep (measured: a non-proposer read NONE while the proposer
    // held ACCEPTED): SUBMITTING becomes ACCEPTED when the settlement's payouts are stored.
    this.confirmSoon(roundIdBytes);
    return { ok: true };
  }

  /**
   * WHAT A ROUND THAT TAKES ANY FEDERATION MOVES, OVER ALL ITS FEDERATIONS (2026.0.3 step 6): every claimed lock of every
   * federation's transaction, under the txid "federations", and the whole plan's winners' shares - so a forfeit, a late entry
   * and the return door read one record, as for a round in one federation (keepMoves).
   */
  keepFederationMoves(roundIdBytes, got) {
    if (!got || !got.split || !Array.isArray(got.split.settlements)) return;
    const claims = got.split.settlements.flatMap((s) => s.claims.map((c) => `${toHex(c.outpoint.txid)}:${c.outpoint.outIdx}`));
    this.round.putLockSettlementMoves({ roundId: roundIdBytes, txid: FEDERATIONS_TXID, claims,
      payouts: got.split.settlements.reduce((t, s) => t + s.payouts.length, 0) });
    if (this.round.putLockSettlementShares) this.round.putLockSettlementShares(roundIdBytes, got.plan.stakeShares || []);
  }

  /**
   * THE ROUND'S MOVES AT A SEAT THAT DID NOT COMBINE (kanban #1661, audit #1489 sm1-settle-4): keepFederationMoves ran only at the combining seat, so
   * a seat handed the federation signatures (take -> keepScopedMoves) that then read every federation's transaction in held the round ACCEPTED and
   * no moves for good - lockAfterSettlement answered "not settled", forfeit.js refused the attested round's returns ("keeps no record of what its
   * settlement moved") at 6 of 7 seats, and lateMessage no longer saw a claimed lock. Once a federation's row is ACCEPTED here and no moves are
   * kept, they are written from this seat's own plan - only when, for every ACCEPTED federation, the plan claims exactly the locks and pays as
   * many payouts as the transaction this seat kept for that row's txid. Never rewrites kept moves.
   */
  async #federationMovesFromPlan(roundIdBytes) {
    if (this.round.lockSettlementMoves(roundIdBytes) || !this.round.scopedSettlementTxidsOf) return false;
    const rows = (this.round.fedLockSettlementsOf ? this.round.fedLockSettlementsOf(roundIdBytes) : []).filter((r) => r.state === ACCEPTED);
    if (!rows.length) return false;
    let got; try { got = await this.planOf(roundIdBytes); } catch { return false; }
    if (!got || !got.ok || !got.split || !Array.isArray(got.split.settlements)) return false;
    const key = (xs) => [...xs].map(String).sort().join(',');
    for (const r of rows) {
      const s = got.split.settlements.find((x) => x.federation === String(r.federation).toLowerCase());
      const kept = this.round.scopedSettlementTxidsOf(roundIdBytes, this.#rowScope(roundIdBytes, { federation: r.federation }).key).find((x) => x.txid === r.txid);
      if (!s || !kept) return false;
      if (key(s.claims.map((c) => `${toHex(c.outpoint.txid)}:${c.outpoint.outIdx}`)) !== key(kept.claims) || s.payouts.length !== kept.payouts) return false;
    }
    if (this.round.lockSettlementMoves(roundIdBytes)) return false;
    this.keepFederationMoves(roundIdBytes, got);
    return true;
  }

  /** What the signed settlement moves, kept with its intent (W6). */
  keepMoves(roundIdBytes, m) {
    const claims = m.claims.map((c) => `${toHex(c.outpoint.txid)}:${c.outpoint.outIdx}`);
    // THE TXID IS KEPT IN THE HISTORY ALWAYS; THE ROW'S MOVES ONLY WHILE THE ROW IS NOT FINAL ON ANOTHER (kanban #1275, audit 4 #1257 fixesB-4): a
    // settle pass that gathered for seconds wrote its own txid's moves after recover() had made the row ACCEPTED on the other asker's landed one -
    // #1249's rewrite had run and was undone, and the claims, payouts and shares read were those of a transaction that never landed
    // AND WITH ITS WINNERS' SHARES (kanban #2277): a row made ACCEPTED on this txid later puts them back next to its moves
    if (typeof this.round.putSettlementTxid === 'function') this.round.putSettlementTxid({ roundId: roundIdBytes, txid: m.txid, message: m.message, claims, payouts: m.plan.payouts.length, shares: m.plan.stakeShares || [] });
    // AND WHERE EACH SEND'S FIRST CONTRACT SITS IN IT (kanban #1988): the sends of a round ACCEPTED on this txid are driven from these, never from a rebuild
    if (typeof this.round.putSettlementPayoutKeys === 'function') this.round.putSettlementPayoutKeys({ roundId: roundIdBytes, txid: m.txid,
      payouts: m.plan.payouts.map((p) => ({ kind: p.kind, paymentHash: p.sent ? String(p.sent.paymentHash) : null, donationId: p.donation ? toHex(p.donation.id) : null })) });
    const row = typeof this.round.lockSettlement === 'function' ? this.round.lockSettlement(roundIdBytes) : null;
    if (row && row.state === ACCEPTED && row.txid !== m.txid) return;
    this.round.putLockSettlementMoves({ roundId: roundIdBytes, txid: m.txid, claims, payouts: m.plan.payouts.length });
    // AND WHAT IT PAID EACH WINNER, in the table's order: a late loser's second settlement is split by these (C3b-1).
    if (this.round.putLockSettlementShares) this.round.putLockSettlementShares(roundIdBytes, m.plan.stakeShares || []);
  }

  /**
   * DID THE SETTLEMENT THIS SIGNER NODE SIGNED GO THROUGH? (W6, 2026-09-15). Asked of the
   * federation from what the signer node kept with its intent - never from a rebuild, which a restart
   * may not manage or may make differently. IN: a payout contract of that txid is stored (only
   * that transaction makes one) and none of its claimed locks is still held. OUT: every claimed
   * lock still held and no payout of it stored. Anything else is not decided here - a claimed lock
   * can leave by its own refund after expiry, and a winner can collect its payout.
   */
  async federationSaw(roundIdBytes, kept) {
    let moves = this.round.lockSettlementMoves(roundIdBytes);
    // ANY TXID THIS SEAT SIGNED OR WAS HANDED (kanban #1171): its moves from the history, not only the last one kept
    if ((!moves || moves.txid !== kept.txid) && typeof this.round.settlementTxidsOf === 'function') {
      const h = this.round.settlementTxidsOf(roundIdBytes).find((x) => x.txid === kept.txid);
      moves = h ? { txid: h.txid, claims: h.claims, payouts: h.payouts } : null;
    }
    if (!moves || moves.txid !== kept.txid) return { verdict: 'unknown', why: 'this signer node kept no record of what its settlement moves' };
    if (!this.port || typeof this.port.status !== 'function') return { verdict: 'unknown', why: 'this signer node reaches no federation to ask' };
    const held = async (o) => !!(await (await this.portFor(roundIdBytes)).status(o)).stored;
    const claimsHeld = [];
    for (const c of moves.claims) claimsHeld.push(await held(outpointOf(c)));
    const payoutsHeld = [];
    for (let i = 0; i < moves.payouts; i++) payoutsHeld.push(await held({ txid: fromHex(kept.txid), outIdx: BigInt(i) }));
    const locksGone = claimsHeld.filter((x) => !x).length;
    const paid = payoutsHeld.filter(Boolean).length;
    const seen = `${paid} of ${moves.payouts} payout contract(s) of ${kept.txid.slice(0, 12)} stored, ${locksGone} of ${moves.claims.length} claimed lock(s) gone`;
    if (paid > 0 && locksGone === moves.claims.length) return { verdict: 'in', why: seen };
    // EVERY CLAIMED LOCK GONE AND NO PAYOUT STORED (kanban #2030): the payouts may have been made and already redeemed - the page redeems on the asker's
    // ACCEPTED - before this seat's first look, and the guardians do not tell a spent contract from one never made. The round's seats are asked
    // (#peersAccepted); a word short of theirs leaves the 'mixed' verdict below as it was
    const peerWord = async (mixed) => {
      if (!(paid === 0 && moves.claims.length > 0 && locksGone === moves.claims.length)) return mixed;
      let message = kept.message || null;
      if (!message && typeof this.round.settlementTxidsOf === 'function') { const h = this.round.settlementTxidsOf(roundIdBytes).find((x) => x.txid === kept.txid); message = h ? h.message : null; }
      const w = await this.#peersAccepted(roundIdBytes, { txid: kept.txid, message }).catch(() => null);
      return w && w.ok ? { verdict: 'in', why: `${seen}; ${w.why}` } : mixed;
    };
    // A SENT WINNING IS NOT STORED ONCE IT IS PAID: the gateway claims its contract (measured: every look read "0 of 1
    // payout contract(s) stored" after the winner was paid). A PAID ROW IS NO PROOF THE CONTRACT WAS MADE (kanban #1185): the payee holds its
    // invoice's preimage from the start, and a settlement that never landed, whose claimed locks refunded at expiry, read "every lock gone + a paid
    // send" and went ACCEPTED - forfeits gated on ACCEPTED then moved on false moves. The proof is the gateway's claim of one of this txid's
    // outgoing contracts, read from the federation (port.sendClaimed: the preimage the guardians stored when the gateway claimed that outpoint -
    // there is none for an outpoint no landed transaction made). A port that cannot read it leaves the row where it is ('mixed').
    if (paid === 0 && locksGone === moves.claims.length && this.winnings) {
      const paidSends = this.round.sendAttemptsOf(roundIdBytes).filter((r) => r.state === 'PAID' && r.preimage);
      if (paidSends.length) {
        const port = await this.portFor(roundIdBytes);
        if (!port || typeof port.sendClaimed !== 'function')
          return peerWord({ verdict: 'mixed', why: `${seen}; ${paidSends.length} send(s) of this round PAID here, and this seat reads no gateway claim at the federation to tell it landed` });
        for (let i = 0; i < moves.payouts; i++) {
          const c = await port.sendClaimed({ txid: fromHex(kept.txid), outIdx: BigInt(i) }).catch(() => null);
          if (c && c.claimed) return { verdict: 'in', why: `${seen}; the gateway's claim of ${kept.txid.slice(0, 12)}:${i} is held by the federation` };
        }
        return peerWord({ verdict: 'mixed', why: `${seen}; ${paidSends.length} send(s) PAID here, and the federation holds no gateway claim of a contract of ${kept.txid.slice(0, 12)}` });
      }
    }
    if (paid === 0 && locksGone === 0) return { verdict: 'out', why: seen };
    return peerWord({ verdict: 'mixed', why: seen });
  }

  /**
   * A LANDED SETTLEMENT WHOSE PAYOUTS WERE ALREADY REDEEMED (kanban #2030): asked only when every claimed lock of `txid` is gone and none of its payouts
   * is stored. The round's other seats are read (GET /lock-settlement, `scopeQuery` naming a late entry's or a federation's row); one counts when it
   * holds that row ACCEPTED on this same txid with a signature that verifies under the round's claim key over the message this seat kept for it. With
   * this seat's own signature over it, the settlement threshold: needed - 1 such seats (at least one). A seat reaches ACCEPTED only from the
   * guardians' word or from this one, so short of a threshold of lying seats - who could sign anything - one of them read it landed. { ok, n, why }.
   */
  async #peersAccepted(roundIdBytes, { txid, message, scopeQuery = '' }) {
    if (!message || !txid) return { ok: false, n: 0, why: 'this seat keeps no message of that txid to check a peer\'s signature over' };
    const row = this.round.get(roundIdBytes);
    if (!row || !this.dkg) return { ok: false, n: 0, why: 'no round or no claim key here' };
    const contract = decodeRoundContract(new Uint8Array(row.contract));
    const held = roundKeyHeld(this.dkg, this.round, roundIdBytes, contract.nodes);   // kanban #4450
    if (!held.ok) return { ok: false, n: 0, why: held.why };
    const claimPk = held.pool.groupPublicKey;
    const want = Math.max(1, receiptsNeeded(contract.settlementSlots) - 1);
    const msgHex = toHex(message);
    const asked = await askPeers([...new Set(this.peersFor(roundIdBytes) || [])], async (base, signal) => {
      const r = await this.fetcher(`${base}/lock-settlement?round=${toHex(roundIdBytes)}${scopeQuery}`, { signal });
      if (!r.ok) return false;
      const j = await r.json();
      if (!j || j.state !== ACCEPTED || String(j.txid).toLowerCase() !== String(txid).toLowerCase()) return false;
      if (typeof j.message !== 'string' || j.message.toLowerCase() !== msgHex || typeof j.signature !== 'string' || !/^[0-9a-f]{128}$/i.test(j.signature)) return false;
      try { return schnorr.verify(fromHex(j.signature), message, claimPk.subarray(1)); } catch { return false; }
    }, { boundMs: this.peerReadMs, graceMs: this.peerGraceMs, enough: want, counts: (x) => x === true });
    const n = asked.filter((a) => a.value === true).length;
    return { ok: n >= want, n, why: `${n} of the ${want} other seat(s) needed hold ${String(txid).slice(0, 12)} ACCEPTED under the round's claim key` };
  }

  /** THE ONE WRITER OF THE ROUND'S SETTLEMENT ROW (kanban #1171): through settlementRowStep, the txid kept in the history. False when the step is refused. */
  #putRow(roundIdBytes, next) {
    const held = this.round.lockSettlement(roundIdBytes);
    const st = settlementRowStep(held, next);
    if (!st.ok) { console.log(`#1171 [settle] ${toHex(roundIdBytes).slice(0, 16)} row not moved: ${st.why} (${held ? `${held.state} ${String(held.txid).slice(0, 12)}` : 'none'} -> ${next.state} ${String(next.txid).slice(0, 12)})`); return false; }
    this.round.putLockSettlement({ roundId: roundIdBytes, txid: next.txid, message: next.message, signature: next.signature, state: next.state, why: next.why });
    if (typeof this.round.putSettlementTxid === 'function') this.round.putSettlementTxid({ roundId: roundIdBytes, txid: next.txid, message: next.message, signature: next.signature });
    return true;
  }

  /**
   * EVERY TXID THIS SEAT SIGNED OR WAS HANDED, ASKED (kanban #1171): the first the federation holds as in decides. Answers { verdict: 'in' | 'mixed' |
   * 'out', txid, why } - 'mixed' when one of them is neither in nor out (its landing may be under way).
   */
  async #historyVerdict(roundIdBytes) {
    const rows = typeof this.round.settlementTxidsOf === 'function' ? this.round.settlementTxidsOf(roundIdBytes) : [];
    let mixed = null;
    for (const h of rows) {
      let saw;
      try { saw = await this.federationSaw(roundIdBytes, { txid: h.txid }); } catch (e) { saw = { verdict: 'unknown', why: e.message }; }
      if (saw.verdict === 'in') return { verdict: 'in', txid: h.txid, message: h.message, signature: h.signature, why: saw.why };
      if (saw.verdict !== 'out' && !mixed) mixed = { verdict: 'mixed', txid: h.txid, why: saw.why };
    }
    return mixed || { verdict: 'out', why: `${rows.length} txid(s) this seat signed or was handed, none in` };
  }

  /**
   * WHAT A SUBMIT DECIDES (kanban #1171): ACCEPTED only when the guardians hold its payouts stored and its claimed locks gone; a pre-validated submit
   * stays SUBMITTING and the federation is asked again; a refused one is REFUSED only after every txid of the round was asked - one of them may have
   * landed (the other asker's). Answers the state written.
   */
  async recordSubmit(roundIdBytes, m, signature, sent, whyAccepted) {
    const stored = Array.isArray(sent.payoutsStored) && sent.payoutsStored.some(Boolean);
    const gone = Array.isArray(sent.locksAfter) && sent.locksAfter.length > 0 && sent.locksAfter.every((x) => !x);
    if (sent.accepted && stored && gone) {
      this.#putRow(roundIdBytes, { txid: m.txid, message: m.message, signature, state: ACCEPTED, why: whyAccepted, verified: true });
      return ACCEPTED;
    }
    if (sent.accepted) {
      this.#putRow(roundIdBytes, { txid: m.txid, message: m.message, signature, state: SUBMITTING,
        why: `the guardians took the submit; not yet seen in (payouts ${stored ? 'stored' : 'not stored'}, claimed locks ${gone ? 'gone' : 'still held'}) - asked again` });
      this.confirmSoon(roundIdBytes);
      return SUBMITTING;
    }
    const h = await this.#historyVerdict(roundIdBytes);
    if (h.verdict === 'in') {
      this.#putRow(roundIdBytes, { txid: h.txid, message: h.message, signature: h.signature, state: ACCEPTED, verified: true,
        why: `this submit was refused (${sent.error}), and ${h.txid.slice(0, 12)} of the same round is in: ${h.why}` });
      return ACCEPTED;
    }
    if (h.verdict === 'mixed') {
      this.#putRow(roundIdBytes, { txid: m.txid, message: m.message, signature, state: SUBMITTING,
        why: `the guardians refused it (${sent.error}); ${h.txid.slice(0, 12)} of the same round is neither in nor out: ${h.why}` });
      this.confirmSoon(roundIdBytes);
      return SUBMITTING;
    }
    this.#putRow(roundIdBytes, { txid: m.txid, message: m.message, signature, state: REFUSED, checkedAll: true, why: `the guardians refused it: ${sent.error}` });
    return REFUSED;
  }

  // ---- A FEDERATION'S AND A LATE ENTRY'S SETTLEMENT ROWS (kanban #1172): the round's row rule (#1171), per scope ----

  /** The settlement row of a scope: the round's own, a late entry's, a federation's. */
  #scopeRow(roundIdBytes, { entry = null, federation = null } = {}) {
    if (federation) return this.round.fedLockSettlement ? this.round.fedLockSettlement(roundIdBytes, federation) : null;
    if (entry) return this.round.lateLockSettlement ? this.round.lateLockSettlement(roundIdBytes, entry) : null;
    return this.round.lockSettlement ? this.round.lockSettlement(roundIdBytes) : null;
  }

  /** A federation's or a late entry's row: its store key, its reads and writes, and the federation port its transaction is in. */
  #rowScope(roundIdBytes, { entry = null, federation = null }) {
    if (federation) {
      const fid = String(federation).toLowerCase();
      return { key: `fed:${fid}`, tag: `fed ${fid.slice(0, 8)}`, get: () => this.round.fedLockSettlement(roundIdBytes, fid),
        put: (x) => this.round.putFedLockSettlement({ roundId: roundIdBytes, federation: fid, ...x }), port: () => this.portForFederation(fid) };
    }
    return { key: `late:${toHex(entry)}`, tag: `late ${toHex(entry).slice(0, 8)}`, get: () => this.round.lateLockSettlement(roundIdBytes, entry),
      put: (x) => this.round.putLateLockSettlement({ roundId: roundIdBytes, entryId: entry, ...x }), port: () => this.latePort(roundIdBytes, entry) };
  }

  /** THE ONE WRITER OF A FEDERATION'S OR A LATE ENTRY'S ROW (kanban #1172): through settlementRowStep, as the round's own. False when the step is refused. */
  #putScoped(roundIdBytes, where, next) {
    const sc = this.#rowScope(roundIdBytes, where);
    const held = sc.get();
    const st = settlementRowStep(held, next);
    if (!st.ok) { console.log(`#1172 [settle] ${toHex(roundIdBytes).slice(0, 16)} ${sc.tag} row not moved: ${st.why} (${held ? `${held.state} ${String(held.txid).slice(0, 12)}` : 'none'} -> ${next.state} ${String(next.txid).slice(0, 12)})`); return false; }
    sc.put({ txid: next.txid, message: next.message, signature: next.signature, state: next.state, why: next.why });
    if (this.round.putScopedSettlementTxid) this.round.putScopedSettlementTxid({ roundId: roundIdBytes, scope: sc.key, txid: next.txid, message: next.message, signature: next.signature });
    return true;
  }

  /** What a federation's or a late entry's transaction moves, kept with its txid (kanban #1172) - before it is submitted, and when it is handed. */
  keepScopedMoves(roundIdBytes, where, m) {
    if (!this.round.putScopedSettlementTxid) return;
    const claims = (m.claims || []).map((c) => `${toHex(c.outpoint.txid)}:${c.outpoint.outIdx}`);
    const payouts = (m.settlement ? m.settlement.payouts : m.plan.payouts).length;
    this.round.putScopedSettlementTxid({ roundId: roundIdBytes, scope: this.#rowScope(roundIdBytes, where).key, txid: m.txid, message: m.message, claims, payouts });
  }

  /** DID THIS TXID OF THE SCOPE GO IN (kanban #1172), asked of the scope's own federation, as federationSaw asks for the round's: { verdict, why }. */
  async #scopedSaw(roundIdBytes, where, txid) {
    const sc = this.#rowScope(roundIdBytes, where);
    const moves = (this.round.scopedSettlementTxidsOf ? this.round.scopedSettlementTxidsOf(roundIdBytes, sc.key) : []).find((x) => x.txid === txid);
    if (!moves) return { verdict: 'unknown', why: 'this signer node kept no record of what that transaction moves' };
    const port = await sc.port();
    if (!port || typeof port.status !== 'function') return { verdict: 'unknown', why: `this signer node reaches no federation of ${sc.tag}` };
    const held = async (o) => !!(await port.status(o)).stored;
    let locksGone = 0, paid = 0;
    for (const c of moves.claims) if (!(await held(outpointOf(c)))) locksGone++;
    for (let i = 0; i < moves.payouts; i++) if (await held({ txid: fromHex(txid), outIdx: BigInt(i) })) paid++;
    const seen = `${sc.tag}: ${paid} of ${moves.payouts} payout contract(s) of ${txid.slice(0, 12)} stored, ${locksGone} of ${moves.claims.length} claimed lock(s) gone`;
    if (paid > 0 && locksGone === moves.claims.length) return { verdict: 'in', why: seen };
    if (paid === 0 && locksGone === 0) return { verdict: 'out', why: seen };
    // THE SAME FALLBACK AS THE ROUND'S ROW (kanban #2030): every claimed lock gone, no payout stored - the scope's row as the other seats hold it
    if (paid === 0 && moves.claims.length > 0 && locksGone === moves.claims.length) {
      const scopeQuery = where.federation ? `&federation=${String(where.federation).toLowerCase()}` : `&late=${toHex(where.entry)}`;
      const w = await this.#peersAccepted(roundIdBytes, { txid, message: moves.message, scopeQuery }).catch(() => null);
      if (w && w.ok) return { verdict: 'in', why: `${seen}; ${w.why}` };
    }
    return { verdict: 'mixed', why: seen };
  }

  /** Every txid of the scope this seat signed or was handed, asked (kanban #1172): 'in' (the first in decides), 'mixed', 'out', or 'unknown' (none kept). */
  async #scopedHistoryVerdict(roundIdBytes, where) {
    const sc = this.#rowScope(roundIdBytes, where);
    const rows = this.round.scopedSettlementTxidsOf ? this.round.scopedSettlementTxidsOf(roundIdBytes, sc.key) : [];
    let mixed = null;
    for (const h of rows) {
      let saw;
      try { saw = await this.#scopedSaw(roundIdBytes, where, h.txid); } catch (e) { saw = { verdict: 'unknown', why: e.message }; }
      if (saw.verdict === 'in') return { verdict: 'in', txid: h.txid, message: h.message, signature: h.signature, why: saw.why };
      if (saw.verdict !== 'out' && !mixed) mixed = { verdict: 'mixed', txid: h.txid, why: saw.why };
    }
    return mixed || { verdict: rows.length ? 'out' : 'unknown', why: `${rows.length} txid(s) of ${sc.tag} this seat signed or was handed, none in` };
  }

  /**
   * A FEDERATION'S OR A LATE ENTRY'S ROW, ASKED OF ITS FEDERATION (kanban #1172): a row not ACCEPTED whose txid - or any other this seat signed or was
   * handed - is in becomes ACCEPTED on it. Answers { state, verdict, txid, why }.
   */
  async checkScoped(roundIdBytes, where) {
    const sc = this.#rowScope(roundIdBytes, where);
    const held = sc.get();
    // AN ACCEPTED ROW OF A ROUND WITH NO MOVES KEPT (kanban #1661: a seat that did not combine, on the code before) gets them here
    if (held && held.state === ACCEPTED && where.federation) await this.#federationMovesFromPlan(roundIdBytes).catch(() => false);
    if (!held || held.state === ACCEPTED) return { state: held ? held.state : null, verdict: held ? 'in' : 'unknown', txid: held ? held.txid : null, why: held ? held.why : 'no row' };
    // A ROW KEPT BEFORE ITS TXID HISTORY (written by the code before this one): what it moves is read from a rebuild of the same txid, as the late
    // row's check did before
    if (this.round.scopedSettlementTxidsOf && !this.round.scopedSettlementTxidsOf(roundIdBytes, sc.key).length) {
      try {
        const m = where.federation ? await this.fedMessage(roundIdBytes, where.federation) : await this.lateMessage(roundIdBytes, where.entry);
        if (m && m.ok && m.txid === held.txid) this.keepScopedMoves(roundIdBytes, where, m);
      } catch { /* asked again next pass */ }
    }
    const h = await this.#scopedHistoryVerdict(roundIdBytes, where);
    if (h.verdict === 'in') {
      const why = `found in the federation (${held.state} here before): ${h.why}`;
      this.#putScoped(roundIdBytes, where, { txid: h.txid, message: h.message, signature: h.signature.length ? h.signature : held.signature, state: ACCEPTED, verified: true, why });
      // AND THE ROUND'S MOVES, if this seat did not combine it (kanban #1661)
      if (where.federation) await this.#federationMovesFromPlan(roundIdBytes).catch(() => false);
      return { state: ACCEPTED, verdict: 'in', txid: h.txid, why };
    }
    return { state: held.state, verdict: h.verdict, txid: held.txid, why: h.why };
  }

  /**
   * WHAT A FEDERATION'S OR A LATE ENTRY'S SUBMIT DECIDES (kanban #1172), as recordSubmit for the round's: ACCEPTED only landed (its payouts stored and its
   * claimed locks gone), a pre-validated submit stays SUBMITTING, REFUSED only after every txid of the scope was asked. Answers the state written.
   */
  async recordScopedSubmit(roundIdBytes, where, m, signature, sent, whyAccepted) {
    const stored = Array.isArray(sent.payoutsStored) && sent.payoutsStored.some(Boolean);
    const gone = Array.isArray(sent.locksAfter) && sent.locksAfter.length > 0 && sent.locksAfter.every((x) => !x);
    if (sent.accepted && stored && gone) {
      this.#putScoped(roundIdBytes, where, { txid: m.txid, message: m.message, signature, state: ACCEPTED, why: whyAccepted, verified: true });
      if (where.federation) await this.#federationMovesFromPlan(roundIdBytes).catch(() => false);
      return ACCEPTED;
    }
    if (sent.accepted) {
      this.#putScoped(roundIdBytes, where, { txid: m.txid, message: m.message, signature, state: SUBMITTING,
        why: `the guardians took the submit; not yet seen in (payouts ${stored ? 'stored' : 'not stored'}, claimed locks ${gone ? 'gone' : 'still held'}) - asked again` });
      if (where.federation) this.confirmSoon(roundIdBytes);
      return SUBMITTING;
    }
    const h = await this.#scopedHistoryVerdict(roundIdBytes, where);
    if (h.verdict === 'in') {
      this.#putScoped(roundIdBytes, where, { txid: h.txid, message: h.message, signature: h.signature.length ? h.signature : signature, state: ACCEPTED, verified: true,
        why: `this submit was refused (${sent.error}), and ${h.txid.slice(0, 12)} of the same scope is in: ${h.why}` });
      if (where.federation) await this.#federationMovesFromPlan(roundIdBytes).catch(() => false);
      return ACCEPTED;
    }
    if (h.verdict === 'mixed') {
      this.#putScoped(roundIdBytes, where, { txid: m.txid, message: m.message, signature, state: SUBMITTING,
        why: `the guardians refused it (${sent.error}); ${h.txid.slice(0, 12)} of the same scope is neither in nor out: ${h.why}` });
      if (where.federation) this.confirmSoon(roundIdBytes);
      return SUBMITTING;
    }
    this.#putScoped(roundIdBytes, where, { txid: m.txid, message: m.message, signature, state: REFUSED, checkedAll: true, why: `the guardians refused it: ${sent.error}` });
    return REFUSED;
  }

  /**
   * A SIGNER NODE STARTED AGAIN ASKS ABOUT EVERY SETTLEMENT IT WAS INSIDE (W6): each round it holds as
   * SUBMITTING goes through settle(), which asks the federation before anything else. A REFUSED row is asked too (kanban #1171): the other asker's
   * transaction of the same round may have landed - every txid this seat signed or was handed is asked, and one that is in makes the row ACCEPTED.
   */
  async recover() {
    const out = [];
    for (const rid of (this.round.lockSettlementsIn(REFUSED) || [])) {
      const h = await this.#historyVerdict(rid).catch((e) => ({ verdict: 'unknown', why: e.message }));
      if (h.verdict !== 'in') continue;
      this.#putRow(rid, { txid: h.txid, message: h.message, signature: h.signature, state: ACCEPTED, verified: true, why: `found in the federation after a REFUSED row: ${h.why}` });
      // ITS OUTPUTS ARE INDEXED TOO (kanban #2279), as every other path to ACCEPTED on a landed txid does: else a walk-away's donation-key payouts
      // and a market's reserve payout of that settlement were listed by no book of this seat (the backfill below reads this row as well)
      await this.indexRecovered(rid, h.txid).catch((e) => console.log(`[settle] ${toHex(rid).slice(0, 16)} donation keys not indexed: ${e.message}`));
      out.push({ round: toHex(rid), ok: true, state: ACCEPTED, why: h.why });
    }
    // AND EVERY FEDERATION'S AND LATE ENTRY'S ROW NOT ACCEPTED (kanban #1172, and #1186's gap on this line): asked of its own federation, every txid
    // this seat signed or was handed. Nothing is submitted here: a row found in becomes ACCEPTED, one neither in nor out stays where it is
    for (const state of [SUBMITTING, REFUSED]) {
      for (const { roundId: rid, federation } of (this.round.fedLockSettlementsIn ? this.round.fedLockSettlementsIn(state) : [])) {
        const c = await this.checkScoped(rid, { federation }).catch((e) => ({ state, verdict: 'unknown', why: e.message }));
        if (c.state === ACCEPTED || state === SUBMITTING) out.push({ round: toHex(rid), federation, ok: c.state === ACCEPTED, state: c.state, why: c.why });
      }
      for (const { roundId: rid, entryId } of (this.round.lateLockSettlementsIn ? this.round.lateLockSettlementsIn(state) : [])) {
        const c = await this.checkScoped(rid, { entry: entryId }).catch((e) => ({ state, verdict: 'unknown', why: e.message }));
        if (c.state === ACCEPTED || state === SUBMITTING) out.push({ round: toHex(rid), entry: toHex(entryId), ok: c.state === ACCEPTED, state: c.state, why: c.why });
      }
    }
    // A ROUND WHOSE FEDERATION ROWS ARE ACCEPTED HERE WITH NO MOVES KEPT (kanban #1661, a seat that did not combine it on the code before): written
    // from this seat's plan, once
    if (this.round.fedLockSettlementsIn) {
      const seen = new Set();
      for (const { roundId: rid } of this.round.fedLockSettlementsIn(ACCEPTED)) {
        const k = toHex(rid); if (seen.has(k)) continue; seen.add(k);
        if (!this.round.lockSettlementMoves(rid)) await this.#federationMovesFromPlan(rid).catch(() => false);
      }
    }
    for (const rid of this.round.lockSettlementsIn(SUBMITTING)) {
      const got = await this.settle(rid).catch((e) => ({ ok: false, why: e.message }));
      out.push({ round: toHex(rid), ok: !!got.ok, state: got.state || (this.round.lockSettlement(rid) || {}).state, why: got.why });
    }
    return out;
  }

  /**
   * A CLOSED LOCK ROUND NOBODY SETTLED IS ASKED AGAIN (kanban #803, measured 2026-11-01 on testnet4): at the close two seats built
   * other bytes than the asker, the asker's one settle ended there, and no other path reaches a round with every run FINAL, no send
   * plan row and no settlement row. Minutes later all six seats built the same bytes; the round sat at NONE until its locks
   * would have run out. Every closed lock round of the last day, once a quarter of an hour has passed, is asked every 5 minutes.
   * PAST THE TAKEOVER HEIGHT EVERY SEAT IS ON TURN, and two seats combining at once split the peers' one list ("keeps no second pair"),
   * so each takes its own slot of the clock: place k of n asks only in the k-th of n windows of `everyMs`.
   */
  async retryUnsettled({ ageMs = 900000, windowMs = 86400000, everyMs = 300000 } = {}) {
    if (this.#retrying) return [];
    this.#retrying = true;
    const out = [];
    try {
      const now = Number(this.now());
      for (const k of this.#retriedAt.keys()) if (now - this.#retriedAt.get(k).at > windowMs) this.#retriedAt.delete(k);
      // THE CHAIN TIP DECIDES HOW FAR BACK (kanban #1186): with a tip, every closed lock round not SETTLED or EXPIRED here, however old - a round is let
      // go only when its locks are past expiry; without one, the last day as before
      let tip = null;
      try { tip = this.turnClock && this.turnClock.tip ? await this.turnClock.tip() : null; } catch { tip = null; }
      if (!Number.isInteger(tip)) tip = null;
      const persisted = typeof this.round.settleRetry === 'function';
      for (const rid of this.round.closedLockRoundsUnsettled(tip !== null && persisted ? 0 : now - windowMs, now - ageMs)) {
        const k = toHex(rid);
        const row = persisted ? this.round.settleRetry(rid, '') : null;
        if (row && isFinalRetry(row.state)) continue;
        // EVERY LOCK PAST EXPIRY: nothing can be claimed, each lock is its player's again - EXPIRED, never asked again
        const gone = persisted && typeof this.round.lastLockExpiration === 'function' ? locksExpired(this.round.lastLockExpiration(rid), tip) : null;
        if (gone) {
          if (this.#retryMove(rid, row, { state: RETRY.EXPIRED, tries: row ? row.tries : 0, why: `every stake lock of the round is past its expiration at height ${tip}: nothing is claimed, each returns to its player` }))
            out.push({ round: k, ok: false, state: RETRY.EXPIRED, why: 'every stake lock past its expiration: not asked again' });
          continue;
        }
        if (row && row.nextAtHeight !== null && tip !== null && tip < row.nextAtHeight) continue;
        const was = this.#retriedAt.get(k);
        if (was && now - was.at < everyMs) continue;
        const seats = this.round.signerNodes(rid);
        if (!seats.some((s) => toHex(s) === toHex(this.round.pubkey))) continue;
        const t = await this.turn(rid);
        if (!t.mine || Math.floor(now / everyMs) % seats.length !== t.place % seats.length) continue;
        const got = await this.settle(rid).catch((e) => ({ ok: false, why: e.message }));
        const why = String(got.why || '');
        this.#retriedAt.set(k, { at: now, why });
        const settled = got.state === ACCEPTED || (typeof this.round.lockSettlement === 'function' && (this.round.lockSettlement(rid) || {}).state === ACCEPTED);
        const tries = (row ? row.tries : 0) + 1;
        this.#retryMove(rid, row, settled ? { state: RETRY.SETTLED, tries, why: why || 'ACCEPTED' }
          : { state: RETRY.WAITING, tries, nextAtHeight: tip === null ? null : tip + retryBlocks(tries), why: why || 'not settled' });
        if (got.ok || !was || was.why !== why) out.push({ round: k, ok: !!got.ok, state: got.state || null, why });
      }
    } finally { this.#retrying = false; }
    return out;
  }
  #retrying = false;

  /** A retry row moved through settle-retry.js retryStep, compare-and-set on the state it was read in (kanban #1186). True if it moved. */
  #retryMove(rid, row, next) {
    if (typeof this.round.putSettleRetry !== 'function') return true;
    const st = retryStep(row ? row.state : null, next.state);
    if (!st.ok) { console.log(`#1186 [settle] ${toHex(rid).slice(0, 16)} retry not moved: ${st.why}`); return false; }
    return this.round.putSettleRetry({ roundId: rid, scope: '', from: row ? row.state : null, ...next });
  }
  #retriedAt = new Map();   // round id hex -> { at, why } of its last ask (retryUnsettled)

  /**
   * THE SETTLEMENT, made now with the other signer nodes if this signer node holds none: the
   * combined signature checked under the claim key, the intent written, the
   * transaction submitted, and the guardians' answer kept.
   */
  async settle(roundIdBytes) {
    // ONE SETTLE OF A ROUND AT A TIME (measured 2026-10-10 on the regtest Up/Down market: the attested sweep asks
    // every 5 s, a settle of a book round with 26 locks ran longer than that, and the asks piled up - 80 arena-stake-lock
    // processes at once over the one client database, each killed at its timeout, and the round never settled). A second
    // ask while one runs waits for that one's answer instead of starting another.
    const k = toHex(roundIdBytes);
    if (this.#settling.has(k)) return this.#settling.get(k);
    const p = this.#settleOnce(roundIdBytes).finally(() => this.#settling.delete(k));
    this.#settling.set(k, p);
    return p;
  }
  #settling = new Map();
  #cancelsCarried = new Map();   // round id hex -> when its cancels were last pulled (cancelCarryDue)

  async #settleOnce(roundIdBytes) {
    // RULING #2587: a contested lock set settles nothing - unless a settlement of it already went in (kept ACCEPTED: evidence, offence (a))
    { const held = this.#contestedHold(roundIdBytes); const kept = held && this.round.lockSettlement(roundIdBytes); if (held && !(kept && kept.state === ACCEPTED)) return held; }
    { const row = this.round.get(roundIdBytes);
      if (row && takesAnyFederation(decodeRoundContract(new Uint8Array(row.contract)))) return this.#settleFederations(roundIdBytes); }
    const held = this.#attestedHold(roundIdBytes);
    if (held) return held;
    const kept = this.round.lockSettlement(roundIdBytes);
    if (kept && kept.state === ACCEPTED) {
      // WINNINGS ARE ALWAYS SENT, restart or not: a settled round whose winnings are not all PAID is sent now.
      const sent = await this.sendWinnings(roundIdBytes);
      return { ok: true, kept: true, ...kept, sent };
    }
    // A SETTLEMENT THIS SIGNER NODE WAS INSIDE (W6): the federation first. Measured before: a signer node
    // restarted inside one never asked again - its row stayed SUBMITTING whether the money had
    // moved or not.
    if (kept && kept.state === SUBMITTING) {
      let saw = await this.federationSaw(roundIdBytes, kept);
      // ANOTHER TXID OF THE ROUND MAY BE THE ONE THAT LANDED (kanban #1258, audit 3 #1210 FIXES-18; 2.0 #1170): the other asker's transaction, kept beside
      // the row's own in the history - read as in, the row is ACCEPTED on it. Before, only the row's own txid was asked here, and a row rebuilt onto a
      // second txid while the first was landing read "mixed" on every pass: SUBMITTING for good, the round never settled at this seat
      if (saw.verdict !== 'in' && typeof this.round.settlementTxidsOf === 'function' && this.round.settlementTxidsOf(roundIdBytes).some((x) => x.txid !== kept.txid)) {
        const h = await this.#historyVerdict(roundIdBytes);
        if (h.verdict === 'in' && h.txid !== kept.txid) {
          const why = `found in the federation on ${h.txid.slice(0, 12)}, not this row's ${kept.txid.slice(0, 12)}: ${h.why}`;
          this.#putRow(roundIdBytes, { txid: h.txid, message: h.message, signature: h.signature, state: ACCEPTED, why, verified: true });
          await this.indexRecovered(roundIdBytes, h.txid);
          return { ok: true, state: ACCEPTED, why, txid: h.txid, signature: h.signature, recovered: true };
        }
        if (h.verdict === 'mixed' && saw.verdict === 'out') saw = { verdict: 'mixed', why: h.why };
      }
      if (saw.verdict === 'in') {
        const why = `found in the federation after this signer node was inside it: ${saw.why}`;
        this.#putRow(roundIdBytes, { txid: kept.txid, message: kept.message, signature: kept.signature, state: ACCEPTED, why, verified: true });
        // ITS DONATION-KEY OUTPUTS, RESTART OR NOT: from the plan kept in memory, else rebuilt from the store
        // and indexed only when it is the plan that was signed
        await this.indexRecovered(roundIdBytes, kept.txid);
        return { ok: true, state: ACCEPTED, why, txid: kept.txid, signature: kept.signature, recovered: true };
      }
      if (saw.verdict === 'mixed') {
        const why = `neither in nor out - not settled here, not submitted again: ${saw.why}`;
        this.#putRow(roundIdBytes, { txid: kept.txid, message: kept.message, signature: kept.signature, state: SUBMITTING, why });
        // A SIGNER NODE THAT ONLY ANSWERS asks again: it submits nothing, and "neither" is what it reads while the
        // proposer's submit is landing (measured: its one look fell between the claim and the payout).
        if (this.winnings && !(await this.turn(roundIdBytes)).mine) this.confirmSoon(roundIdBytes);
        return refuse(why, 409);
      }
    }
    // ONE SIGNER NODE COMBINES AND SUBMITS AT A TIME: the round's asker, and after it the takeover order of M3.3-19 (seat
    // k once the chain is k x TAKEOVER_BLOCKS past the round's beacon). Measured on a 5-of-7: every node that took the
    // plan combined at once, each peer gives a share over one list only ("keeps no second pair"), and none completed;
    // and a single fixed proposer that saw the run end otherwise stalled the round for good. The others answer, keep
    // the signature they are handed (`take`), and ask the federation whether it went in.
    if (this.winnings) {
      const t = await this.turn(roundIdBytes);
      if (!t.mine) {
        if (kept && kept.state === SUBMITTING) this.confirmSoon(roundIdBytes);
        return refuse(`not this signer node's turn to combine: ${t.why}`, 409, t.code || REFUSAL.NOT_MY_TURN, Number.isInteger(t.takeoverAt) ? { takeoverAt: t.takeoverAt } : {});
      }
    }
    // THE SEND PLANS, before anything is rebuilt: proposed here, checked by every peer, or no settlement. After the
    // federation was asked (W6) - a plan the money already moved on is not re-planned - and before the rebuild, so a
    // kept plan the payout no longer matches is planned again (measured: a fee rule changed across a restart and every
    // rebuild was refused against the old amount).
    if (this.winnings) {
      const planned = await this.planSends(roundIdBytes);
      if (!planned.ok) {
        // A PEER NOT YET READY FOR THE PLAN IS OFFERED IT AGAIN, a second later, a bounded number of times. Measured:
        // a peer whose run was not yet final refused it, then became final and waited for a plan nobody offered again.
        if (planned.peerRefused) this.retryPlan(roundIdBytes, planned.outOfReach ? { most: PLAN_OUT_OF_REACH_OFFERS } : {});
        return planned;
      }
      this.planRetries.delete(toHex(roundIdBytes));
    }
    const m = await this.message(roundIdBytes);
    if (!m.ok) return m;
    // THE KEPT SIGNATURE ONLY OVER THE BYTES IT SIGNED: a plan rebuilt differently is signed afresh.
    let signature = kept && kept.signature && kept.txid === m.txid ? kept.signature : null;
    if (!signature) {
      const q = `round=${toHex(roundIdBytes)}`;
      const own = await this.commit(roundIdBytes, { own: true });
      if (!own.ok) return own;
      const { signers, refused } = await this.#peerCommitments(roundIdBytes, own, q, m);
      if (committedIds(signers) < m.needed) {
        // THE ASKER ITSELF HELD THE BOOK SHORT (kanban #740): peers that rebuilt another settlement have it read the batches again,
        // and the next pass builds anew
        if (refused.some((x) => /rebuilt settlement/.test(x))) await this.bookResync(roundIdBytes);
        return refuse(`${committedIds(signers)} of the ${m.needed} signer nodes the settlement needs committed to it: ${refused.join('; ')}`);
      }
      const listed = this.#lists.listed(q, signers, m.needed);
      const combined = await this.#gatherShares(roundIdBytes, m, q, listed, {});
      if (!combined.ok) return this.#lists.again(q, combined, listed, m.needed, this.peersFor(roundIdBytes)) ? this.#settleOnce(roundIdBytes) : combined;
      this.#lists.done(q);
      ({ signature } = combined);
      await this.#handSignature(roundIdBytes, q, signature, m);
    }
    // THE INTENT IS ON DISK BEFORE THE SUBMIT, as a hold's settle is: a signer node that
    // dies here comes back knowing it signed, and asks the federation.
    this.keepMoves(roundIdBytes, m);
    if (!this.#putRow(roundIdBytes, { txid: m.txid, message: m.message, signature, state: SUBMITTING,
      why: 'about to submit; if this signer node dies here, ask the federation for the claimed locks' })) return refuse('this round\'s settlement row is final here: nothing is submitted again', 409);
    const sent = await (await this.portFor(roundIdBytes)).settle({ claimPk: m.claimPk, claims: m.claims, payouts: m.plan.payouts, nonce: m.plan.nonce, signature });
    const stakeClaims = m.plan.claims.filter((c) => c.kind !== 'fee').length;
    const qualifiers = m.plan.payouts.filter((p) => p.kind === 'qualifier' || (p.kind === 'sent' && !p.donation)).length;
    const remainder = m.plan.remainder
      ? `; the walk-away's remainder ${m.plan.remainder.nodesMsat} msat to ${m.plan.remainder.sitting} signer node(s), `
        + `${m.plan.remainder.donationMsat} msat to ${m.plan.remainder.recipients} donation recipient(s)` : '';
    const feePart = m.plan.feeClaims && m.plan.feeClaims.length
      ? `; fee locks ${m.plan.feeClaims.length}, ${m.plan.feePoolMsat} msat, paid ${feeLine(m.plan.signerNodePayouts)}`
      : (m.plan.feeHole ? `; no fee lock claimed: ${m.plan.feeHole.why}` : '');
    const why = sent.accepted
      ? `claimed ${stakeClaims} loser lock(s), ${m.plan.poolMsat} msat; paid ${qualifiers} qualifier(s) ${m.plan.paidMsat} msat${remainder}${feePart}`
      : `the guardians refused it: ${sent.error}`;
    const state = await this.recordSubmit(roundIdBytes, m, signature, sent, why);
    // SAID, AND NEVER LOST IN A THROW (2026.1.9.11 release check: no seat held a settlement row since 10-25 - the website share of
    // settlement ed86a2fa (800 msat) was listed under its key nowhere, so a referrer's wallet could never collect it)
    // ONLY ON A LANDED SETTLEMENT (kanban #1171): a pre-validated submit stays SUBMITTING and its sends wait for the federation's word (confirmSoon,
    // then the kept-SUBMITTING path); one ACCEPTED on another txid of the round (the other asker's, found in) is indexed from what was kept of it
    const row = this.round.lockSettlement(roundIdBytes);
    if (state === ACCEPTED && row && row.txid !== m.txid) await this.indexRecovered(roundIdBytes, row.txid);
    if (state === ACCEPTED && row && row.txid === m.txid) {
      try {
        const n = this.indexDonationKeys(roundIdBytes, m.txid, m.plan);
        const kinds = (m.plan.payouts || []).filter((p) => SETTLEMENT_ROW_KINDS.has(p.kind)).map((p) => p.kind);
        console.log(`[settle] ${toHex(roundIdBytes).slice(0, 16)} donation keys of the settlement: ${n} row(s) kept${kinds.length ? ` (${kinds.join(', ')})` : ''}`);
      } catch (e) { console.error(`[settle] ${toHex(roundIdBytes).slice(0, 16)} donation keys not indexed: ${e.message}`); }
    }
    const winnings = state === ACCEPTED ? await this.sendWinnings(roundIdBytes) : null;
    return { ok: state === ACCEPTED, state, why: row ? row.why : why, txid: row ? row.txid : m.txid, signature, plan: m.plan, answer: sent, winnings };
  }

  /**
   * A ROUND THAT TAKES ANY FEDERATION, SETTLED ONE FEDERATION AT A TIME (2026.0.3): for each federation of the split
   * whose row is not ACCEPTED, the steps of the round's one settlement - this node's turn, the peers' commitments and shares over
   * THAT federation's bytes (`&federation=`), the combined signature checked under the claim key, the intent on disk, the submit
   * through that federation's port, the guardians' answer kept - each under its own nonce and its own row.
   */
  async #settleFederations(roundIdBytes) {
    // AN ATTESTED ROUND IS HELD, OR VOID, AS IN ONE FEDERATION (#attestedHold): nothing moves in any federation before its outcome
    const hold = this.#attestedHold(roundIdBytes);
    if (hold) return hold;
    // EVERY FEDERATION'S ROW THIS SEAT WAS INSIDE, ASKED OF ITS FEDERATION FIRST (kanban #1172), by every seat and before anything is rebuilt: a
    // SUBMITTING row was otherwise rebuilt and submitted again until the 24 h window ended, and never read as in
    const asked = new Map();
    for (const r of (this.round.fedLockSettlementsOf ? this.round.fedLockSettlementsOf(roundIdBytes) : [])) {
      if (r.state === ACCEPTED) continue;
      asked.set(r.federation, await this.checkScoped(roundIdBytes, { federation: r.federation }).catch((e) => ({ state: r.state, verdict: 'unknown', why: e.message })));
    }
    const got = await this.planOf(roundIdBytes);
    if (!got.ok) return got;
    if (this.winnings) {
      const t = await this.turn(roundIdBytes);
      if (!t.mine) return refuse(`not this signer node's turn to combine: ${t.why}`, 409, t.code || REFUSAL.NOT_MY_TURN, Number.isInteger(t.takeoverAt) ? { takeoverAt: t.takeoverAt } : {});
    }
    // WHAT THE ROUND MOVES OVER ALL ITS FEDERATIONS, NEVER REWRITTEN ONCE ONE FEDERATION'S IS IN (kanban #1172): each federation's own moves are kept
    // with its txid (keepScopedMoves) at its first SUBMITTING
    if (!(this.round.fedLockSettlementsOf ? this.round.fedLockSettlementsOf(roundIdBytes) : []).some((r) => r.state === ACCEPTED)) this.keepFederationMoves(roundIdBytes, got);
    // THE SPLIT'S FEDERATIONS ON DISK BEFORE ANY IS SIGNED (kanban #1576): one whose part fails before its SUBMITTING row keeps the round unsettled and retried
    if (this.round.putFedLockSplit) this.round.putFedLockSplit(roundIdBytes, got.split.settlements.map((s) => s.federation));
    const results = [];
    for (let i = 0; i < got.split.settlements.length; i++) {
      const s = got.split.settlements[i];
      const fid = s.federation;
      const where = { federation: fid };
      const kept = this.round.fedLockSettlement(roundIdBytes, fid);
      if (kept && kept.state === ACCEPTED) { results.push({ federation: fid, state: ACCEPTED, txid: kept.txid, kept: true }); continue; }
      // NEITHER IN NOR OUT: not submitted again (the round's row rule, W6)
      const a = asked.get(fid);
      if (kept && kept.state === SUBMITTING && a && a.verdict === 'mixed') { results.push({ federation: fid, ok: false, state: SUBMITTING, txid: kept.txid, why: `neither in nor out - not submitted again: ${a.why}` }); continue; }
      const m = await this.fedMessage(roundIdBytes, fid);
      if (!m.ok) { results.push({ federation: fid, ok: false, why: m.why }); continue; }
      let signature = kept && kept.signature && kept.txid === m.txid ? kept.signature : null;
      if (!signature) {
        const q = `round=${toHex(roundIdBytes)}&federation=${fid}`;
        const own = await this.commit(roundIdBytes, { federation: fid, own: true });
        if (!own.ok) { results.push({ federation: fid, ok: false, why: own.why }); continue; }
        const { signers, refused } = await this.#peerCommitments(roundIdBytes, own, q, m, { federation: fid });
        if (committedIds(signers) < m.needed) { results.push({ federation: fid, ok: false, why: `${committedIds(signers)} of the ${m.needed} signer nodes committed: ${refused.join('; ')}` }); continue; }
        const listed = this.#lists.listed(q, signers, m.needed);
        const combined = await this.#gatherShares(roundIdBytes, m, q, listed, { federation: fid });
        if (!combined.ok) {
          if (this.#lists.again(q, combined, listed, m.needed, this.peersFor(roundIdBytes))) { i--; continue; }
          results.push({ federation: fid, ok: false, why: combined.why });
          continue;
        }
        this.#lists.done(q);
        ({ signature } = combined);
        await this.#handSignature(roundIdBytes, q, signature, m);
      }
      // THE INTENT ON DISK WITH WHAT IT MOVES, THROUGH THE ROW'S ONE TRANSITION FUNCTION (kanban #1172), then the submit
      this.keepScopedMoves(roundIdBytes, where, m);
      if (!this.#putScoped(roundIdBytes, where, { txid: m.txid, message: m.message, signature, state: SUBMITTING,
        why: 'about to submit; if this signer node dies here, ask the federation for the claimed locks' })) { results.push({ federation: fid, ok: false, why: 'this federation\'s row is final here: nothing is submitted again' }); continue; }
      const port = await this.portForFederation(fid);
      const sent = await port.settle({ claimPk: m.claimPk, claims: m.claims, payouts: s.payouts, nonce: s.nonce, signature });
      const whyIn = sent.accepted ? `federation ${fid.slice(0, 16)}: claimed ${s.claims.length} lock(s), ${s.poolMsat + s.feePoolMsat} msat; paid ${s.payouts.length} payout(s)`
        : `the guardians of federation ${fid.slice(0, 16)} refused it: ${sent.error}`;
      // ACCEPTED ONLY LANDED, REFUSED ONLY AFTER EVERY TXID OF THIS FEDERATION WAS ASKED (kanban #1172)
      const state = await this.recordScopedSubmit(roundIdBytes, where, m, signature, sent, whyIn);
      // A REFUSED SUBMIT'S BUILD IS NOT REUSED (kanban #1172, the part of #1146 A this line can take): the next pass builds that federation's bytes again
      if (!sent.accepted) this.built.delete(`${toHex(roundIdBytes)}:fed:${fid}`);
      const row = this.round.fedLockSettlement(roundIdBytes, fid);
      results.push({ federation: fid, ok: state === ACCEPTED, state, txid: row ? row.txid : m.txid, why: row ? row.why : whyIn });
    }
    const all = results.length > 0 && results.every((r) => r.state === ACCEPTED);
    return { ok: all, state: all ? ACCEPTED : SUBMITTING, federations: results,
      why: results.map((r) => `${r.federation.slice(0, 8)}: ${r.state || 'not built'}${r.why ? ` (${r.why})` : ''}`).join('; ') };
  }

  /**
   * A WALK-AWAY'S DONATION, PAID TO KEYS, IN THE DONATIONS INDEX (2026-10-03): each `donation key` payout of an
   * accepted settlement is a payout contract at (txid, its place among the payouts) - the out_idx a winner redeems by -
   * listed under its key like a lock transaction's donation output, so the dev's client finds it (GET /donations).
   */
  indexDonationKeys(roundIdBytes, txid, plan, { only = null } = {}) {
    if (!plan || !Array.isArray(plan.payouts) || !this.round.putDonationOutputs || !/^[0-9a-f]{64}$/.test(String(txid))) return 0;
    const row = this.round.get(roundIdBytes);
    const federationId = row ? decodeRoundContract(new Uint8Array(row.contract)).federationId : new Uint8Array(32);
    // AND A MARKET'S PROTOCOL RESERVE (2026-10-20 #502, measured on round 6c68396b: its settlement paid 333 msat to
    // 337ae01a's reserve key - 20 % of the 1,666 msat of fees due - and GET /reserves never listed it: the reserves' book held only
    // the reserve outputs a game entry makes at its lock; a market pays its reserve at settlement): each 'reserve' payout is a
    // row under the reserve key too, its entry id zeros (it is the round's, no one entry's)
    const rows = plan.payouts.map((p, i) => ({ p, i })).filter(({ p, i }) => SETTLEMENT_ROW_KINDS.has(p.kind) && (!only || only.has(i))).map(({ p, i }) => ({
      outpoint: { txid: fromHex(String(txid)), outIdx: BigInt(i) }, entryId: p.donation ? p.donation.id : new Uint8Array(32), roundId: roundIdBytes, federationId,
      recipientPk: p.payoutPk, amountMsat: p.msat, contractId: `settlement:${i}`, ...(p.kind === 'frontend' ? { item: 'website' } : {}),
      // a market's donation names each filled order's part (kanban #580): its entry, its player key, the fee it paid (the weight)
      ...(p.donation && Array.isArray(p.donation.parts) && p.donation.parts.length ? { parts: p.donation.parts.map((x) => ({ entryId: String(x.entryId), playerPubkey: String(x.playerPubkey), feeMsat: String(x.feeMsat) })) } : {}) }));
    if (rows.length) this.round.putDonationOutputs(rows);
    return rows.length;
  }

  /**
   * A RECOVERED SETTLEMENT'S DONATION-KEY OUTPUTS (2026-10-07): a seat restarted between submitting a
   * walk-away's settlement and finding it in the federation had no plan in memory, so its donation-key payouts were never
   * indexed and the donors never saw them. The plan kept in this process is used when it is the settlement's; else it is
   * rebuilt from the store as summaryOf does (no preimage opened) and indexed ONLY when it is the signed one: the same
   * claimed locks and the same payout count as the moves kept at signing. A plan that is not is indexed nowhere, and the log
   * says why. `onlyStored` (the backfill) indexes only payouts the guardians still hold: one a donor already redeemed is
   * not handed to the donors again.
   */
  async indexRecovered(roundIdBytes, txid, { onlyStored = false } = {}) {
    const key = toHex(roundIdBytes);
    const not = (why) => { console.log(`[settle] ${key.slice(0, 16)} donation keys not indexed: ${why}`); return { indexed: 0, why }; };
    const b = this.built.get(key);
    let plan = b && b.ok && b.txid === txid ? b.plan : null;
    if (!plan) {
      const moves = this.round.lockSettlementMoves(roundIdBytes);
      if (!moves || moves.txid !== txid) return not('this signer node kept no record of what that settlement moves');
      let got;
      try { got = await this.planOf(roundIdBytes, { withSends: true }); } catch (e) { return not(`its plan was not rebuilt: ${e.message}`); }
      if (!got || !got.ok) return not(`its plan was not rebuilt: ${got ? got.why : 'no answer'}`);
      const claims = got.plan.claims.map((c) => `${toHex(c.outpoint.txid)}:${c.outpoint.outIdx}`).sort();
      const signed = [...moves.claims].sort();
      if (claims.length !== signed.length || claims.some((c, i) => c !== signed[i]) || got.plan.payouts.length !== moves.payouts)
        return Object.assign(not(`the rebuilt plan claims ${claims.length} lock(s) and pays ${got.plan.payouts.length}, the signed one claims `
          + `${signed.length} and pays ${moves.payouts}: nothing is indexed from a plan that was not signed`), { mismatched: true });
      plan = got.plan;
    }
    const keys = plan.payouts.map((p, i) => ({ p, i })).filter(({ p }) => SETTLEMENT_ROW_KINDS.has(p.kind)).map(({ i }) => i);
    if (!keys.length) return { indexed: 0, why: 'its plan pays no donation key' };
    let only = null, redeemed = 0;
    if (onlyStored) {
      only = new Set();
      for (const i of keys) {
        let held = false;
        try { held = !!(await (await this.portFor(roundIdBytes)).status({ txid: fromHex(txid), outIdx: BigInt(i) })).stored; } catch { held = false; }
        if (held) only.add(i); else redeemed++;
      }
    }
    const indexed = this.indexDonationKeys(roundIdBytes, txid, plan, { only });
    console.log(`[settle] ${key.slice(0, 16)} donation keys indexed: ${indexed} of ${keys.length}${redeemed ? ` (${redeemed} no longer held: redeemed already)` : ''}`);
    return { indexed, redeemed };
  }

  /**
   * THE BACKFILL OF (2026-10-07): every settlement this seat recovered from the federation ("found in the
   * federation after this signer node was inside it") with no donation output indexed for it, once each - the same matched
   * rebuild, only payouts the guardians still hold, a marker per round with a definitive outcome so none is asked twice -
   * a round not rebuildable yet stays unmarked and is tried on later passes, a try counted at most once per 6 h, and marked
   * checked after BACKFILL_TRIES counted tries. Paced: one round per
   * `paceMs`, so a seat with hundreds of them is not held at a core.
   */
  /**
   * THE MARKETS' RESERVES SETTLED BEFORE THEY WERE KEPT AS ROWS (2026-10-20, #502): every market round (one holding an outcome
   * attestation) whose settlement this seat holds ACCEPTED and that has no reserve row yet (a 'settlement:' row with entry id zeros)
   * is indexed again from its matched plan - only payouts the guardians still hold. Once per round per process; the backfill of
   * donation keys skips these rounds when their donation keys were indexed, so it never reached their reserve.
   */
  async backfillMarketReserves({ paceMs = 3000 } = {}) {
    const out = { checked: 0, indexed: 0 };
    if (!this.round.db || !this.round.lockSettlement) return out;
    const seen = this.reservesBackfilled || (this.reservesBackfilled = new Set());
    let ids = [];
    try { ids = this.round.db.prepare('SELECT DISTINCT round_id FROM outcome_attestations').all().map((r) => new Uint8Array(r.round_id)); } catch { return out; }
    const zero = Buffer.alloc(32);
    for (const rid of ids) {
      const key = toHex(rid);
      if (seen.has(key)) continue;
      const kept = this.round.lockSettlement(rid);
      if (!kept || kept.state !== ACCEPTED || !kept.txid) continue;
      seen.add(key);
      const has = this.round.db.prepare("SELECT COUNT(*) AS n FROM donation_outputs WHERE round_id = ? AND entry_id = ? AND contract_id LIKE 'settlement:%'").get(Buffer.from(rid), zero).n;
      if (has > 0) continue;
      out.checked++;
      const r = await this.indexRecovered(rid, kept.txid, { onlyStored: true });
      if (r.indexed) out.indexed++;
      if (paceMs) await new Promise((ok) => setTimeout(ok, paceMs));
    }
    if (out.checked) console.log(`[settle] markets' reserves backfilled: ${out.indexed} of ${out.checked} settled market round(s) indexed`);
    return out;
  }

  async backfillDonationKeys({ paceMs = 3000 } = {}) {
    const out = { checked: 0, indexed: 0, outputs: 0, mismatched: 0, redeemed: 0, noKeys: 0, failed: 0, gaveUp: 0 };
    if (!this.round.lockSettlementsIn || !this.round.donationBackfilled) return out;
    for (const rid of this.round.lockSettlementsIn(ACCEPTED)) {
      const kept = this.round.lockSettlement(rid);
      // EVERY ROW RECOVERED FROM THE FEDERATION (kanban #2279): also recover()'s "found in the federation after a REFUSED row" and one found on
      // another txid, not only "after this signer node was inside it" - a seat that stopped before indexing such a row is caught up here
      if (!kept || !String(kept.why || '').startsWith('found in the federation')) continue;
      if (this.round.donationBackfilled(rid) || this.round.settlementDonationOutputs(rid) > 0) continue;
      out.checked++;
      const r = await this.indexRecovered(rid, kept.txid, { onlyStored: true });
      if (r.indexed) { out.indexed++; out.outputs += r.indexed; }
      if (r.mismatched) out.mismatched++;
      else if (r.why === 'its plan pays no donation key') out.noKeys++;
      else if (!r.indexed && !r.redeemed) out.failed++;
      out.redeemed += r.redeemed || 0;
      // ONLY A DEFINITIVE OUTCOME IS MARKED: a round whose plan could not be rebuilt now - a run still
      // PROVISIONALLY_FINAL on this seat - is left unmarked, and a later pass tries it again
      const notRebuilt = !r.indexed && !r.redeemed && !r.mismatched && r.why !== 'its plan pays no donation key';
      // ...BUT NOT FOREVER (2026-10-07): after BACKFILL_TRIES passes that could not rebuild it - a day or more on the
      // 6 h clock - the round is marked checked with the reason, and not asked again
      // A TRY COUNTS ONLY WHEN THE ROUND'S LAST COUNTED TRY IS BACKFILL_TRY_GAP_MS OLD (2026-10-07, comment 723):
      // a seat start inside that time runs the pass but consumes nothing, so BACKFILL_TRIES tries span about a day
      let tries = 0;
      if (notRebuilt && this.round.backfillTry) {
        const was = this.round.backfillTry(rid), at = this.now();
        tries = was ? was.tries : 0;
        if (!was || at - was.lastMs >= BACKFILL_TRY_GAP_MS) { tries++; this.round.putBackfillTry(rid, tries, at); }
      }
      if (!notRebuilt) this.round.markDonationBackfilled(rid, { indexed: r.indexed || 0, why: r.why || null });
      else if (tries >= BACKFILL_TRIES) {
        this.round.markDonationBackfilled(rid, { indexed: 0, why: `not rebuilt after ${tries} tries: ${r.why}` });
        out.gaveUp++;
      }
      if (paceMs) await new Promise((ok) => setTimeout(ok, paceMs));
    }
    console.log(`[settle] donation-key backfill: ${out.checked} recovered settlement(s) checked - ${out.indexed} indexed `
      + `(${out.outputs} output(s)), ${out.redeemed} payout(s) already redeemed, ${out.noKeys} paying no donation key, ${out.mismatched} not the signed plan, ${out.failed} not rebuilt (${out.gaveUp} marked after ${BACKFILL_TRIES} tries)`);
    return out;
  }

  /** THE COORDINATOR'S SEND PLANS: proposed from the base plan and handed to every peer, which checks them itself. */
  async planSends(roundIdBytes) {
    const got = await this.planOf(roundIdBytes);
    if (!got.ok) return got;
    // ONE PROPOSER AT A TIME: whose turn it is (`turn`, M3.3-19's order). Every signer node settles on its own clock, and
    // two proposals would fetch two invoices and build two transactions that no signature joins (measured: "the
    // combined settlement signature does not verify"). The others wait for its plan and check it.
    const t = await this.turn(roundIdBytes);
    if (!t.mine) {
      if (this.round.sendPlansOf(roundIdBytes).length || !this.winnings.wanting(got.base).length) return { ok: true, rows: [] };
      return refuse(`the send plan is proposed by the signer node whose turn it is; this one waits for it and checks it (${t.why})`);
    }
    // ADOPT BEFORE PROPOSING: a plan a peer already keeps, if it stands here, is this asker's plan too - a second invoice
    // would be a second plan the peers split over. The lowest-keyed that stands wins (`check` gives way to it).
    await this.adoptPeerPlan(roundIdBytes, got.base);
    let proposed = await this.winnings.propose(roundIdBytes, got.base);
    if (!proposed.ok) return proposed;
    // AN EMPTY PLAN IS HANDED OUT TOO: a peer that holds an address this signer node does not refuses it by name.
    let body = JSON.stringify(proposed.rows.map(sendPlanToJson));
    const peers = this.peersFor(roundIdBytes);
    // A PLAN HANDED TO NOBODY IS NOT TAKEN. Measured: a signer node restarted inside a settlement asked again before it
    // knew its peers, "handed" a new plan to none, and the peer went on refusing against the old one.
    if (!peers.length && got.contract.nodes.length > 1)
      return { ...refuse('this signer node knows no peer to hand the send plan to yet, so nothing is settled'), peerRefused: true };
    // THE ROUND'S SIGNING THRESHOLD TAKES IT, NOT EVERY PEER (measured on a 5-of-7: one signer node that saw the run end
    // otherwise refused the plan, and nothing was ever settled). The settlement is signed by whoever rebuilt the same
    // bytes; the plan needs as many as that signature does. A 2-of-2 still needs both. AND IT IS COUNTED IN SIGNATURES,
    // NOT HTTP STATUSES (plan-taken.js): a seat's yes is its node key's signature over the plan's id.
    let agreed = await this.planAgreed(roundIdBytes, null, body, got.contract, peers, toHex(roundIdBytes));
    // A DONATION RECIPIENT THAT ANSWERS HERE AND NOT AT A SEAT (hole 1 (a)): a seat names the first it cannot reach; each
    // one named is planned HELD - its share settled under the committee key and retried - and the plan offered again,
    // until the seats agree or name no new one, rather than the whole settlement stalling into a refund.
    const hold = new Set();
    while (!agreed.final) {
      const named = proposed.rows.filter((r) => r.donation && r.invoice && !hold.has(r.address)
        && agreed.refused.some((x) => x.includes(`the donation recipient does not answer here: ${r.address}`))).map((r) => r.address);
      if (!named.length || !(this.round.dropPlannedSends(roundIdBytes) > 0)) break;
      for (const a of named) hold.add(a);
      proposed = await this.winnings.propose(roundIdBytes, got.base, { hold });
      if (!proposed.ok) return proposed;
      body = JSON.stringify(proposed.rows.map(sendPlanToJson));
      agreed = await this.planAgreed(roundIdBytes, null, body, got.contract, peers, toHex(roundIdBytes));
    }
    if (!agreed.final)
      return { ...refuse(`${agreed.agreed} of the ${agreed.needed} seats the settlement needs signed the send plan, so nothing is settled: ${agreed.refused.join('; ')}`), peerRefused: true, outOfReach: planOutOfReach(agreed) };
    console.log(`[winnings] ${toHex(roundIdBytes).slice(0, 16)} ${agreed.agreed} of ${got.contract.nodes.length} seats signed send plan ${toHex(agreed.planId).slice(0, 16)} (${agreed.needed} needed)${agreed.refused.length ? `; did not count: ${agreed.refused.join('; ')}` : ''}`);
    this.built.delete(toHex(roundIdBytes));
    return { ok: true, rows: proposed.rows };
  }

  /**
   * THE SEATS' SIGNED AGREEMENT ON A SEND PLAN (plan-taken.js): the plan handed to every peer, each answer a signed
   * acceptance or nothing, and only verified signatures by the round's seats over this plan's id counted - this seat's
   * own among them. The certificate that counted is kept, for GET /settle-taken and for anyone who checks it.
   */
  async planAgreed(roundIdBytes, lateEntryId, body, contract, peers, query) {
    const planId = planTakenId({ roundId: roundIdBytes, lateEntryId, rows: JSON.parse(body) });
    const own = this.planTakenBy(planId);
    // THE PLAN GOES SIGNED BY THIS SEAT'S NODE KEY (kanban #1154): a seat takes a send plan only from a seat of the round
    const headers = sendPlanAskHeaders(this.round, { kind: PLAN_ASK.PROPOSE, roundId: roundIdBytes, lateEntryId, body });
    // EVERY PEER AT ONCE, AND THE THRESHOLD GOES ON (kanban #1061): `receiptsNeeded` as `countPlanTaken` reads it, this seat's own acceptance among them. A seat left past the
    // grace is still sent the plan; only its acceptance is not in this certificate.
    const asked = await askPeers(peers, async (base, signal) => {
      const r = await this.fetcher(`${base}/settle-sends?round=${query}`, { method: 'POST', body, headers, signal });
      if (!r.ok) return { why: (await r.text()).trim() };
      return { bytes: new Uint8Array(await r.arrayBuffer()) };
    }, { boundMs: this.peerAskMs, graceMs: this.peerGraceMs, enough: receiptsNeeded(contract.settlementSlots) - 1, counts: (x) => !!x.bytes });
    const answers = asked.map(({ peer: base, value, error }) => ({ base, ...(value || { why: error.message }) }));
    const counted = countPlanTaken({ own, answers, seats: contract.nodes, planId, slots: contract.settlementSlots });
    if (counted.final) {
      const certificate = joinCertificate(counted.certificate);
      this.planCertificates.set(lateEntryId ? `${toHex(roundIdBytes)}:${toHex(lateEntryId)}` : toHex(roundIdBytes), { planId, certificate });
      // EVERY SEAT HOLDS IT, not the asker alone: handed to each peer, which keeps it only if it stands against the plan
      // that peer kept itself (`takeCertificate`). A peer that misses it still signed its own acceptance.
      const handed = new Uint8Array(32 + certificate.length); handed.set(planId, 0); handed.set(certificate, 32);
      await askPeers(answers.filter((a) => a.bytes).map((a) => a.base), (base, signal) => this.fetcher(`${base}/settle-taken?round=${query}`, { method: 'POST', body: handed, signal }),
        { boundMs: this.peerAskMs, graceMs: this.peerGraceMs, enough: 0 });
    }
    return { ...counted, planId };
  }

  /**
   * A PEER KEEPS THE SEATS' CERTIFICATE only if it stands here: over the id of the plan this seat kept, a threshold of
   * the round's seats, each signature verified here.
   */
  takeCertificate(roundIdBytes, lateEntryId, bytes) {
    if (!(bytes instanceof Uint8Array) || bytes.length < 32) return refuse('a certificate is a plan id and signed acceptances', 400);
    const row = this.round.get(roundIdBytes);
    if (!row) return refuse('this seat holds no such round');
    const contract = decodeRoundContract(new Uint8Array(row.contract));
    // NOTHING MADE FOR A LATE SETTLEMENT THIS SEAT DOES NOT HOLD (kanban #1518)
    const sender = lateEntryId ? this.lateWinningsHeld(roundIdBytes, lateEntryId) : this.winnings;
    if (!sender) return refuse(this.winnings ? 'this seat keeps no send plan for that settlement' : 'this signer node sends no winnings');
    const kept = sender.keptPlan(roundIdBytes);
    if (!kept.length) return refuse('this seat keeps no send plan for that settlement');
    const planId = planTakenId({ roundId: roundIdBytes, lateEntryId, rows: kept });
    if (toHex(planId) !== toHex(bytes.subarray(0, 32))) return refuse('that certificate is for another plan than the one this seat kept');
    // ONE RECORD PER SEAT AT MOST, COUNTED BEFORE ANY SIGNATURE IS CHECKED (kanban #1674): this door is public, and a stranger's
    // 8 MiB body of one real record repeated 65 535 times held the seat's loop ~61 s in BIP-340 verifies. A certificate that
    // is not whole 128-byte records, or has more records than the round has seats, is refused here.
    const tail = bytes.length - 32;
    if (tail % PLAN_TAKEN_BYTES !== 0) return refuse(`a certificate's signed acceptances are ${PLAN_TAKEN_BYTES} bytes each`, 400);
    if (tail / PLAN_TAKEN_BYTES > contract.nodes.length)
      return refuse(`a certificate of ${tail / PLAN_TAKEN_BYTES} signed acceptances, more than the round's ${contract.nodes.length} seats`, 400);
    const records = splitCertificate(bytes.subarray(32));
    const counted = countPlanTaken({ own: records[0], answers: records.slice(1).map((b, i) => ({ base: `record ${i + 1}`, bytes: b })),
      seats: contract.nodes, planId, slots: contract.settlementSlots });
    if (!counted.final) return refuse(`${counted.agreed} of the ${counted.needed} seats in that certificate stand here: ${counted.refused.join('; ')}`);
    this.planCertificates.set(lateEntryId ? `${toHex(roundIdBytes)}:${toHex(lateEntryId)}` : toHex(roundIdBytes),
      { planId, certificate: joinCertificate(counted.certificate) });
    return { ok: true, agreed: counted.agreed, needed: counted.needed };
  }

  /** This seat's signed acceptance of a plan id. */
  planTakenBy(planId) {
    return signPlanTaken({ planId, secret: this.round.identity.secret, pubkey: this.round.pubkey });
  }

  /** The certificate a settlement's plan was agreed by, or null. */
  planCertificate(roundIdBytes, lateEntryId = null) {
    return this.planCertificates.get(lateEntryId ? `${toHex(roundIdBytes)}:${toHex(lateEntryId)}` : toHex(roundIdBytes)) || null;
  }

  // A SECOND, THEN TWICE AS LONG EACH TIME, UP TO A MINUTE (2026-10-07 08:35): offered every second, a
  // plan no peer could take - "this signer node knows no peer to hand the send plan to yet" - was a whole settle pass a
  // second per round, 120 times, and every code-seat29 seat sat near one core. The bound of 120 offers stays.
  retryPlan(roundIdBytes, { everyMs = 1000, most = 120, longestMs = 60000 } = {}) {
    const key = toHex(roundIdBytes);
    const n = (this.planRetries.get(key) || 0) + 1;
    if (n > most) return;
    this.planRetries.set(key, n);
    const waitMs = Math.min(longestMs, everyMs * 2 ** Math.min(n - 1, 30));
    const t = setTimeout(() => {
      this.retryTimers.delete(t);
      this.settle(roundIdBytes).then((got) => console.log(`[settle] ${key.slice(0, 16)} plan offered again (${n}): ${got.state || (got.ok ? 'ok' : 'refused')} - ${got.why || ''}`))
        .catch((e) => console.log(`[settle] ${key.slice(0, 16)} plan offered again (${n}): ${e.message}`));
    }, waitMs);
    if (t.unref) t.unref();
    this.retryTimers.add(t);
  }

  stop() { for (const t of this.retryTimers) clearTimeout(t); this.retryTimers.clear(); }

  /**
   * WHOSE TURN IT IS TO PROPOSE THE SEND PLAN AND COMBINE THE SETTLEMENT - M3.3-19, the payout's own takeover, not a new
   * rule: the round's signer nodes sorted by key and rotated by an index from the round id (`askerOrder`); seat 0 alone
   * at the close, seat k once this node's chain is k x TAKEOVER_BLOCKS past the round's beacon. A node that reads no
   * chain tip or no beacon never takes over; seat 0 still asks.
   */
  async turn(roundIdBytes) {
    const row = this.round.get(roundIdBytes);
    if (!row) return { mine: false, why: 'this node holds no such round' };
    const contract = decodeRoundContract(new Uint8Array(row.contract));
    const nodes = [...contract.nodes].sort((a, b) => (toHex(a) < toHex(b) ? -1 : 1));
    const ring = askerOrder(roundIdBytes, nodes);
    if (!ring.ok) return { mine: false, why: ring.why, code: REFUSAL.NO_ASKER };
    const place = ring.order.findIndex((k) => toHex(k) === toHex(this.round.pubkey));
    if (place < 0) return { mine: false, place, why: 'this node is not one of the round\'s signer nodes', code: REFUSAL.NOT_A_SEAT };
    if (place === 0) return { mine: true, place, why: 'this node is the round\'s asker' };
    const clock = this.turnClock;
    let beacon = null; let tip = null;
    try { beacon = clock && clock.beaconHeight ? await clock.beaconHeight(roundIdBytes, contract) : null; } catch { beacon = null; }
    try { tip = clock && clock.tip ? await clock.tip() : null; } catch { tip = null; }
    if (!Number.isInteger(beacon) || !Number.isInteger(tip))
      return { mine: false, place, why: `this node is ${place} of ${ring.order.length} in the asker order and reads no chain to take over with` };
    const e = eligibleAsker({ roundId: roundIdBytes, signerNodes: nodes, beaconHeight: beacon, tipHeight: tip });
    if (!e.ok) return { mine: false, place, why: e.why };
    return place < e.allowed.length ? { mine: true, place, why: `this node takes over at ${tip}, ${e.advanced} block(s) past the beacon` }
      : { mine: false, place, takeoverAt: beacon + place * 2, why: `this node is ${place} of ${ring.order.length} in the asker order and may take over at height ${beacon + place * 2}; the chain is at ${tip}` };
  }

  /** A SIGNATURE THIS SIGNER NODE WAS HANDED, checked against the federation every 2 s until it is in, a bounded while. */
  confirmSoon(roundIdBytes, { everyMs = 2000, most = 60 } = {}) {
    const key = `confirm:${toHex(roundIdBytes)}`;
    if (this.planRetries.get(`${key}:pending`)) return;
    const n = (this.planRetries.get(key) || 0) + 1;
    if (n > most) return;
    this.planRetries.set(key, n);
    this.planRetries.set(`${key}:pending`, 1);
    const t = setTimeout(() => {
      this.retryTimers.delete(t);
      this.planRetries.delete(`${key}:pending`);
      const kept = this.round.lockSettlement(roundIdBytes);
      // A ROUND THAT TAKES ANY FEDERATION (kanban #1172): a SUBMITTING federation row is asked as the round's row is
      const fedPending = !kept && this.round.fedLockSettlementsOf && this.round.fedLockSettlementsOf(roundIdBytes).some((r) => r.state === SUBMITTING);
      if ((!kept || kept.state !== SUBMITTING) && !fedPending) return;
      this.settle(roundIdBytes)
        .then((got) => console.log(`[settle] ${toHex(roundIdBytes).slice(0, 16)} asked the federation (${n}): ${got.state || (got.ok ? 'ok' : 'not yet')} - ${String(got.why || '').slice(0, 140)}`))
        .catch(() => {});
    }, everyMs);
    if (t.unref) t.unref();
    this.retryTimers.add(t);
  }

  /**
   * The plans this asker's peers keep, lowest-keyed first; the first that stands here is kept (see `check`). EACH ANSWER SIGNED BY THE SEAT
   * THAT KEPT IT (kanban #1154): a plan a seat of the round signed may replace this asker's own lower-keyed; an unsigned one (a seat that
   * does not sign its answer yet) is only adopted where this asker keeps none, and is checked as any plan is.
   */
  async adoptPeerPlan(roundIdBytes, base) {
    const plans = [];
    const row = this.round.get(roundIdBytes);
    const seats = row ? decodeRoundContract(new Uint8Array(row.contract)).nodes : [];
    // EVERY SEAT'S PLAN IS WEIGHED, lowest-keyed first below, so all are read at once and none is cut off by a threshold; a peer down or hung: the others decide
    const asked = await askPeers(this.peersFor(roundIdBytes), async (peer, signal) => {
      const r = await this.fetcher(`${peer}/settle-sends?round=${toHex(roundIdBytes)}`, { signal });
      if (!r.ok) return null;
      const text = typeof r.text === 'function' ? await r.text() : JSON.stringify(await r.json());
      const by = checkSendPlanAsk(r.headers && r.headers.get ? r.headers.get(SEND_PLAN_ASK_HEADER) : null,
        { kind: PLAN_ASK.KEPT, roundId: roundIdBytes, body: text, seats });
      return { rows: JSON.parse(text), from: by.ok ? by.who : null };
    }, { boundMs: this.peerReadMs });
    for (const { value } of asked) {
      const rows = value && value.rows;
      // kanban #4243: a plan whose rows are not all objects is no plan - one seat's [null] threw out of planKey and check on every pass
      if (!Array.isArray(rows) || !rows.length || !rows.every((r) => r && typeof r === 'object' && !Array.isArray(r))) continue;
      const same = plans.find((p) => planKey(p.rows) === planKey(rows));
      if (!same) plans.push({ rows, from: value.from });
      else if (!same.from && value.from) same.from = value.from;
    }
    plans.sort((a, b) => (planKey(a.rows) < planKey(b.rows) ? -1 : 1));
    const mine = this.round.sendAttemptsOf(roundIdBytes).filter((x) => x.attempt === 0);
    for (const { rows, from } of plans) {
      if (mine.length && !(planKey(rows) < planKey(mine))) break;
      let took; try { took = await this.winnings.check(roundIdBytes, base, rows, { from }); } catch { continue; }   // kanban #4243: one seat's plan never throws out
      if (took.ok) { this.built.delete(toHex(roundIdBytes)); return took; }
    }
    return null;
  }

  /**
   * A PEER takes the coordinator's plans only if each stands here - and then rebuilds with them. `from`: the seat of the round that signed
   * them (server.js checked its signature against the contract's nodes, kanban #1154).
   */
  async takeSends(roundIdBytes, proposed, { from = null } = {}) {
    if (!this.winnings) return refuse('this signer node sends no winnings');
    const got = await this.planOf(roundIdBytes);
    if (!got.ok) return got;
    const checked = await this.winnings.check(roundIdBytes, got.base, proposed, { from });
    if (checked.ok) this.built.delete(toHex(roundIdBytes));
    return checked.ok ? { ...checked, taken: this.planTakenBy(planTakenId({ roundId: roundIdBytes, rows: proposed })) } : checked;
  }

  /** The settled round's winnings, sent (winnings-send.js `sendAll`). */
  async sendWinnings(roundIdBytes) {
    if (!this.winnings || !this.round.sendPlansOf(roundIdBytes).length) return [];
    // THE SIGNER NODE WHOSE TURN IT IS DRIVES THE SENDS; the others answer its signing rounds and keep its preimage.
    if (!(await this.turn(roundIdBytes)).mine) return [];
    // PLANNED BUT NOT YET SETTLED: the settlement is made first - the kept plan offered again - and the send follows it.
    // Measured: the proposer's one attempt met a peer whose run was not yet FINAL, the finality watch had nothing left
    // to wait for, and nothing tried again; the round sat unsettled.
    const kept = this.round.lockSettlement(roundIdBytes);
    if (!kept || kept.state !== ACCEPTED) {
      const got = await this.settle(roundIdBytes).catch((e) => ({ ok: false, why: e.message }));
      return [{ ok: !!got.ok, settle: got.state || null, why: got.why }];
    }
    const m = await this.sendsBuilt(roundIdBytes);
    if (!m.ok) return [{ ok: false, why: m.why }];
    return this.winnings.sendAll(roundIdBytes, m);
  }

  /**
   * WHAT AN ACCEPTED ROUND'S SENDS ARE DRIVEN FROM: THE TRANSACTION THAT LANDED (kanban #1988, state audit 2026-11-12 SM-3/SM-7). The sends
   * took `message()` - a fresh rebuild - and asked the gateway for attempt 0's contract at its txid; a restart that rebuilt other bytes (the
   * guardians' fee rule read again, or the row ACCEPTED on another asker's txid) refused to build or named a transaction that never existed,
   * and the landed contracts expired to the committee key with every send row SENDING for good. Once the row is ACCEPTED, the txid is the
   * row's and each payout output's send is the one kept with that txid (keepMoves); only a round with no such record still takes the rebuild.
   */
  async sendsBuilt(roundIdBytes) {
    const row = this.round.lockSettlement(roundIdBytes);
    const keys = row && row.state === ACCEPTED && typeof this.round.settlementPayoutKeys === 'function'
      ? this.round.settlementPayoutKeys(roundIdBytes, row.txid) : null;
    if (!keys) return this.message(roundIdBytes);
    const kept = this.built.get(toHex(roundIdBytes));
    if (kept && kept.ok && kept.txid === row.txid) return kept;
    const r = this.round.get(roundIdBytes);
    if (!r) return refuse('this node holds no such round', 404);
    const contract = decodeRoundContract(new Uint8Array(r.contract));
    const held = roundKeyHeld(this.dkg, this.round, roundIdBytes, contract.nodes);   // kanban #4450
    if (!held.ok) return refuse(`this signer node holds no share of the round's claim key: ${held.why}`);
    const payouts = keys.map((k) => ({ kind: k.kind, ...(k.paymentHash ? { sent: { paymentHash: k.paymentHash } } : {}),
      ...(k.donationId ? { donation: { id: fromHex(k.donationId) } } : {}) }));
    return { ok: true, landed: true, txid: row.txid, plan: { payouts }, claimPk: held.pool.groupPublicKey, signerNode: held.signerNode,
      needed: receiptsNeeded(contract.settlementSlots), contract };
  }
}

export { encodeCommitments, encodeShare, decodeCommitments };
