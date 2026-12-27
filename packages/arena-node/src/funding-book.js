// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE FUNDING PROPOSALS A SEAT KEEPS (§27A.9.3 stage 1): every proposal, comment and signal it was handed - by its
// owner's own node, by a writer, or forwarded by another seat - checked, kept in its store and listed with the signal's state. Signals
// are signed messages the seats keep and pass on (2026-10-16), never on chain; they weigh one per node and move no money.
//
//   add(kind, hex)   a new object (body || 64-byte BIP340 signature): kept when it stands - a proposal by ANY key (2026-10-17:
//                    "Anyone can do a proposal to pay out"; its signal and vote stay with the bonded nodes) not dated ahead of this
//                    seat's chain, a comment or signal on a proposal held here; `fresh` when it was new (the server
//                    forwards it once)
//   list()           every proposal with its comments, its signals and its signal's state
//   decide()         each proposal whose signal period is over is decided ONCE, on the nodes active in the 432 blocks before its end
//                    (`activeAt(endHeight)`, from the seats' signed FINALs) - written down, so a seat's answer does not move later
import { readSignedFunding, signalOutcome, votePeriodOf, fundingTally, voteWeights, trancheSchedule, FUNDING_SCHEDULES, FUNDING_TRANCHES } from '../../arena-protocol/src/funding.js';
import { createHash } from 'node:crypto';
import { newerPlayerName, PLAYER_NAME_SKEW_MS } from '../../arena-protocol/src/player-name.js';
import { VOTE_BOUND_BYTES, decodeVote, voteMessage } from '../../arena-protocol/src/ballot.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { countFeeChain } from '../../arena-protocol/src/fee-signal-chain.js';
import { feeProposalStands, feeProposalOutcome, feesAt as feesAtOf, FEES, FEES_TODAY, donationChanges, devMajority, applyFeeChanges, feeSetStands } from '../../arena-protocol/src/fee-proposal.js';
import { leaderboardVotePeriod, leaderboardPasses } from '../../arena-protocol/src/leaderboard-payout.js';
import { transact } from './store.js';

export const FUNDING_SQL = `CREATE TABLE IF NOT EXISTS funding_items (id TEXT PRIMARY KEY, kind TEXT NOT NULL, proposal TEXT NOT NULL, hex TEXT NOT NULL, at_ms INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS funding_items_kind_proposal ON funding_items (kind, proposal);   -- kanban #2722: the unsignalled count, per add
  CREATE TABLE IF NOT EXISTS funding_signal_ends (proposal TEXT PRIMARY KEY, seen_ms INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS funding_outcomes (proposal TEXT PRIMARY KEY, outcome TEXT NOT NULL, decided_ms INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS funding_vote_census (proposal TEXT PRIMARY KEY, height INTEGER NOT NULL, census TEXT NOT NULL, hash TEXT, legacy INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE IF NOT EXISTS funding_vote_blocks (proposal TEXT NOT NULL, height INTEGER NOT NULL, hash TEXT, votes TEXT NOT NULL, PRIMARY KEY (proposal, height));
  CREATE TABLE IF NOT EXISTS funding_vote_outcomes (proposal TEXT PRIMARY KEY, outcome TEXT NOT NULL, last_hash TEXT, decided_ms INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS funding_payments (proposal TEXT PRIMARY KEY, tranches INTEGER NOT NULL, cancelled TEXT, cancelled_k INTEGER);
  CREATE TABLE IF NOT EXISTS fee_outcomes (proposal TEXT PRIMARY KEY, outcome TEXT NOT NULL, activation INTEGER NOT NULL, decided_ms INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS funding_held_claims (id TEXT NOT NULL, seat TEXT NOT NULL, at_ms INTEGER NOT NULL, PRIMARY KEY (id, seat))`;

/**
 * A PEER'S "I HELD IT AT ..." IS A CLAIM, NOT A FACT (kanban #1607, audit #1489 r4 census-2): with the end block's time as the cutoff (#1410, every live
 * seat), a pulled signal took the earliest atMs ONE peer stated, and an UPDATE moved a held one earlier on that word - so one seat answering `atMs: 0` for
 * a signal signed after the end, to chosen seats only, flipped the outcome there: two outcomes for one period, two fee sets in force. This seat keeps
 * its own receipt time and keeps each peer's claim apart (by the seat it pulled it from). GET /funding-items answers this seat's own receipt time only, so
 * a claim is never relayed as a fact. Without `endTimeAt` (the cutoff is this seat's own first sight, the #1279 interim, no live seat) the claims count
 * as before.
 *
 * WHEN A SIGNAL COUNTS (kanban #2131, #2193, a44 refute of #1607): #1607 counted a signal held here before the cutoff, or claimed held before it by
 * PEER_CLAIM_SEATS (2) named seats. Both halves split one period: (1) two colluding seats (two bonds, one operator) answering atMs 0 to chosen seats still
 * backdated a late signal there; (2) a signal one honest seat X held just before the cutoff, handed on to Y and Z just after it, counted at X (its own
 * time) and nowhere else (one claim) - a split a lone signer makes with no seat at all. Now every seat judges from the same evidence, its own receipt
 * being one more seat's word: B = the named seats (this one included) that held it by the cutoff, L = those that first held it after. It counts
 *   - when this seat held it by the cutoff AND more holders held it before than after (B > L): what X does now sees Y's and Z's late receipts as Y and
 *     Z do, so X lands where they land; a lone seat that holds it (no peer reports it, #1426) still counts it;
 *   - or when more than a third of the active census (the nodes the signal is counted over) claim it held by the cutoff (3 B > census): a seat that was
 *     down catches up on the network's word, and no handful of bonds can buy that word - two seats of a census of 100 never backdate anything.
 * The peers' word alone never makes a late arrival count unless a third of the census says so; a seat's own early arrival counts unless the holders
 * it hears from say the signal mostly reached the network late. Shared protocol rules unchanged.
 *
 * ONE RULE, NO OWN BRANCH, WITH A MARGIN (kanban #2431, #2488, #2524, a44 refute 8 skeptic 2): `own && B > L` still let this seat's own copy decide alone,
 * with a simple majority one claim could flip: a stranger signer posting unforwarded to two seats X and W just before the cutoff counted there (B 2 > L 1)
 * and nowhere else; one peer missing from X's single decide pull did the same (B 2, L 1 at X; B 2, L 2 at W); and ONE colluding seat answering atMs 0 to
 * a seat that held the signal itself 1 s before the cutoff made B 2 > L 1 there. Now this seat's receipt is exactly one more holder's word, under the
 * same rule at every seat: it counts when the holders that held it by the cutoff outnumber those that first held it after by more than two to one
 * (B > 2 L - one late holder takes three early ones, so a late hand-on, a lying seat or a missing answer moves no outcome near the cutoff), or when more
 * than a third of the active census claims it held by the cutoff (3 B > census). A signal every holder had in time (L = 0) still counts, a lone seat's
 * own (#1426) too. Besides, decide() waits for every network seat to answer its pull (until PULL_WAIT_MS past the end block's time, a deadline every
 * seat reads alike), and POST /funding hands on every fresh signal and fee approval whatever its x-arena-forwarded says (server.js).
 */
export const CLAIM_QUORUM_DEN = 3;
/** the margin: a signal counts on the holders' word when more than CLAIM_MARGIN early holders stand for each late one */
export const CLAIM_MARGIN = 2;
/** decide() waits this long past the end block's time for every network seat to answer its pull (kanban #2488), then decides on what it holds */
export const PULL_WAIT_MS = 6 * 3600_000;
/** `own` this seat held it by the cutoff; `before` / `after` distinct named peer seats that claim they held it by / after the cutoff; `census` the active nodes. */
export function heldBeforeCounts({ own, before, after, census }) {
  const B = before + (own ? 1 : 0), L = after + (own ? 0 : 1);
  if (B <= 0) return false;
  if (B > CLAIM_MARGIN * L) return true;
  return B * CLAIM_QUORUM_DEN > Math.max(0, Number(census) || 0);
}

/** A payment's id: the proposal's own for a single payment (rule 5), else one per tranche. */
export const trancheIdOf = (pid, k, of) => (of === 1 ? pid : createHash('sha256').update(`ARENA/v1/FundingTranche:${pid}:${k}`).digest('hex'));

/**
 * HOW MANY PARTS A PASSED PROPOSAL PAYS IN (§27A.9.5 rule 5, kanban #1175): a function of the proposal's own amount, which every seat
 * reads alike. It was fixed from the reserves this seat held at its first ask - rows that differ between seats (and can be forged) - so
 * seats fixed different counts, named different part ids, and a payout plan was "no passed vote" at its peers: it never reached its
 * 5 signatures. Every payout now goes in FUNDING_TRANCHES monthly parts; an amount too small to split (under one sat a part) in one.
 */
export const trancheCountOf = (amountSats) => (BigInt(amountSats) >= BigInt(FUNDING_TRANCHES) ? FUNDING_TRANCHES : 1);
/** Every id a proposal's payment can have had (one part, or FUNDING_TRANCHES): what counts as paid by that proposal (rule 4). */
export const paymentIdsOf = (pid) => [pid, ...Array.from({ length: FUNDING_TRANCHES }, (_, k) => trancheIdOf(pid, k, FUNDING_TRANCHES))];

/**
 * A PROPOSAL'S PAYMENT ROW, ONE STATE AND ONE TRANSITION FUNCTION (kanban #1175): FIXED (its part count) -> CANCELLED (from part k,
 * for good). `row` the stored { tranches, cancelled, cancelled_k } or null; `ev` one of
 *   { kind: 'fix', tranches }                        null -> FIXED
 *   { kind: 'refix', tranches, payable: false }      FIXED -> FIXED with the derived count, only while no part is payable yet (no part
 *                                                    can have gone under the old ids): a row the old reserve rule fixed
 *   { kind: 'cancel', k, why, hash }                 FIXED -> CANCELLED, held to `hash`: its due block's as this seat counted it
 *   { kind: 'reopen', reorged: true, recorded: false } CANCELLED -> FIXED, only when the due block it was counted at is no longer
 *                                                    this chain's and no payout of part k or a later one is recorded (kanban #2536)
 * Answers { ok: true, row } or { ok: false, why }.
 */
export const FUNDING_PAYMENT_STATE = Object.freeze({ FIXED: 'FIXED', CANCELLED: 'CANCELLED' });
export const fundingPaymentStateOf = (row) => (!row ? null : row.cancelled !== null && row.cancelled !== undefined ? FUNDING_PAYMENT_STATE.CANCELLED : FUNDING_PAYMENT_STATE.FIXED);
export function fundingPaymentStep(row, ev) {
  const state = fundingPaymentStateOf(row);
  const count = (n) => n === 1 || n === FUNDING_TRANCHES;
  if (ev.kind === 'fix') return state === null && count(ev.tranches) ? { ok: true, row: { tranches: ev.tranches, cancelled: null, cancelled_k: null, cancelled_hash: null } }
    : { ok: false, why: state ? 'its parts are fixed already' : 'no such part count' };
  if (ev.kind === 'refix') {
    if (state !== FUNDING_PAYMENT_STATE.FIXED) return { ok: false, why: state ? 'a cancelled proposal keeps its parts' : 'nothing fixed to change' };
    if (ev.payable !== false) return { ok: false, why: 'a part is payable already: it may have gone under its id' };
    if (!count(ev.tranches) || ev.tranches === row.tranches) return { ok: false, why: 'no other part count' };
    return { ok: true, row: { ...row, tranches: ev.tranches } };
  }
  if (ev.kind === 'cancel') {
    if (state !== FUNDING_PAYMENT_STATE.FIXED) return { ok: false, why: state ? 'cancelled already, for good' : 'nothing fixed to cancel' };
    if (!Number.isInteger(ev.k) || ev.k < 0 || ev.k >= row.tranches) return { ok: false, why: 'no such part' };
    return { ok: true, row: { ...row, cancelled: String(ev.why || 'cancelled'), cancelled_k: ev.k, cancelled_hash: ev.hash ? String(ev.hash) : null } };
  }
  // A CANCELLATION IS HELD TO ITS CHAIN (kanban #2536, state audit 2026-11-12): it was "for good", but it is a re-count of vote blocks
  // held by hash - a reorg that took the NO away left this seat refusing the parts a seat on the new chain pays. It reopens only when
  // its due block moved and nothing of part k on is recorded (a payout that may have gone keeps the row as it is)
  if (ev.kind === 'reopen') {
    if (state !== FUNDING_PAYMENT_STATE.CANCELLED) return { ok: false, why: state ? 'not cancelled' : 'nothing fixed to reopen' };
    if (ev.reorged !== true) return { ok: false, why: 'its due block is still this chain\'s' };
    if (ev.recorded !== false) return { ok: false, why: 'a payout of a cancelled part may have gone' };
    return { ok: true, row: { ...row, cancelled: null, cancelled_k: null, cancelled_hash: null } };
  }
  return { ok: false, why: 'no such step' };
}

/**
 * `db` a better-sqlite3 handle; `verify(sig, digest, key32)` BIP340; `isBonded(nodeHex)` true / false, or null when this seat cannot
 * tell yet; `tip()` this seat's height (a promise; null when unknown); `activeAt(endHeight)` -> { ok, nodes: [hex] } or { ok: false, why };
 * `schedule` FUNDING_SCHEDULES.spec unless a live proof runs the short one; `seasonedNodes(networkHex, publishedHeight, atHeight)` -> [hex]
 * the nodes whose bond confirmed `season` blocks before publication (the signal rule), or null when this seat cannot tell yet.
 */
// FEE PROPOSALS (fee-proposal.js): kind 'fee', kept and passed on as a funding proposal is, given the same signal and the
// same bond-weighted vote; kind 'fee-approval', a protocol developer's yes or no to one. `devKeysOf(networkHex)` -> the protocol
// developers' keys (32-byte x-only hex) of that network, or null when this seat cannot tell yet. Once its vote is decided a fee
// proposal is decided whole (feeProposalOutcome) against the fees in force before its activation; feesAt(height) answers the set
// in force at a height - what a round of that census height settles with.
/** kanban #2722: the unsignalled proposals of one kind a seat keeps, whatever the author keys */
export const FUNDING_UNSIGNALED_MAX = 256;
/**
 * kanban #4741 (wf20 c1 longrun/custody 1; the #2522 comment bound 1.9 had, ported): a stranger's comments on any held proposal were kept for good,
 * forwarded to every seat and BIP-340 checked again on every GET /funding - 1500 from one key, all kept. A seat now keeps at most
 * FUNDING_COMMENTS_PER_AUTHOR_MAX comments by one key on one proposal and, keys being free, FUNDING_COMMENTS_PER_PROPOSAL_MAX on one proposal
 * in all; it takes at most FUNDING_NEW_NAMES_PER_HOUR names of players it holds no name of per hour (a player's rename is never refused).
 * One past a bound is refused (429), so the server never forwards it. Kept comments and names are verified once (heldVerify), not on every list.
 */
export const FUNDING_COMMENTS_PER_AUTHOR_MAX = 32;
export const FUNDING_COMMENTS_PER_PROPOSAL_MAX = 256;
export const FUNDING_NEW_NAMES_PER_HOUR = 128;
export function createFundingBook({ db, verify, isBonded, tip, activeAt, schedule = FUNDING_SCHEDULES.spec, log = () => {}, now = () => Date.now(),
  voteChain = null, maxBlocksPerPass = 64, seasonedNodes = null, devKeysOf = null, pull = null, feeChainFrom = () => null, endTimeAt = null, bindHeightFor = null, seatKeyOf = null }) {
  db.exec(FUNDING_SQL);
  // A FEE PROPOSAL'S SIGNAL READ FROM THE CHAIN (kanban #1283, RULED #1277 B): the signal period's blocks, held by hash, a reorg of one re-decides
  db.exec('CREATE TABLE IF NOT EXISTS fee_chain_blocks (proposal TEXT NOT NULL, height INTEGER NOT NULL, hash TEXT, items TEXT NOT NULL, PRIMARY KEY (proposal, height))');
  // kanban #1749: the census is held to the hash of the block it was read at (a store from before has no column: added, rows without one)
  // kanban #2169 (a44-refute-63): only the rows of such a store are LEGACY - the one kind of census that may still take the first hash
  // it finds; a row this build (or the #1749 build) wrote without a hash was read while getblockhash did not answer and is read again
  const censusCols = () => db.prepare('PRAGMA table_info(funding_vote_census)').all().map((c) => c.name);
  const preHash = !censusCols().includes('hash');
  if (preHash) db.exec('ALTER TABLE funding_vote_census ADD COLUMN hash TEXT');
  if (!censusCols().includes('legacy')) {
    db.exec('ALTER TABLE funding_vote_census ADD COLUMN legacy INTEGER NOT NULL DEFAULT 0');
    if (preHash) db.exec('UPDATE funding_vote_census SET legacy = 1 WHERE hash IS NULL');
  }
  // kanban #2536: a payment's cancellation is held to the hash of the due block it was counted at (older rows: none, taken at the next pass)
  if (!db.prepare('PRAGMA table_info(funding_payments)').all().some((c) => c.name === 'cancelled_hash')) db.exec('ALTER TABLE funding_payments ADD COLUMN cancelled_hash TEXT');
  const rows = (kind) => db.prepare('SELECT id, proposal, hex, kind FROM funding_items WHERE kind = ? ORDER BY at_ms, id').all(kind);
  // the proposals the signal and the vote run over: funding proposals and fee proposals
  // ... and leaderboard payout requests: voted on as they are, but with no signal - their vote starts at publication
  const votedRows = () => [...rows('proposal'), ...rows('fee'), ...rows('leaderboard')];
  const periodOf = (kind, o, signal) => (kind === 'leaderboard' ? leaderboardVotePeriod({ proposal: o, schedule }) : votePeriodOf({ proposal: o, signal, schedule }));
  // A LEADERBOARD PAYOUT'S ONLY PASS TEST (2026-10-18): YES >= 25 % of the voting weight (leaderboard-payout.js)
  const ruleOf = (kind, count) => (kind === 'leaderboard' && count ? leaderboardPasses(count) : count);
  const read = (kind, hex) => readSignedFunding(kind, fromHex(hex), verify);
  const outcomeOf = (pid) => { const r = db.prepare('SELECT outcome FROM funding_outcomes WHERE proposal = ?').get(pid); return r ? JSON.parse(r.outcome) : null; };
  // `beforeMs` (kanban #1279, RULED #1277 A): only the signals some seat held before the signal period ended (at_ms is the earliest time a seat held it)
  // kanban #1607, #2131, #2193: with the end block's time as the cutoff, a signal counts by heldBeforeCounts over the named seats' claims and this seat's own time
  const claimsOnly = typeof endTimeAt === 'function';
  const claimsOf = (id, beforeMs) => db.prepare("SELECT COALESCE(SUM(CASE WHEN at_ms <= ? THEN 1 ELSE 0 END), 0) AS b, COALESCE(SUM(CASE WHEN at_ms > ? THEN 1 ELSE 0 END), 0) AS l FROM funding_held_claims WHERE id = ? AND seat != ''")
    .get(Number(beforeMs), Number(beforeMs), id);
  const counts = (r, beforeMs, census) => { const own = Number(r.at_ms) <= Number(beforeMs); if (!claimsOnly) return own;
    const c = claimsOf(r.id, beforeMs); return heldBeforeCounts({ own, before: Number(c.b), after: Number(c.l), census }); };
  const signalsOf = (pid, beforeMs = null, census = 0) => db.prepare("SELECT id, hex, at_ms FROM funding_items WHERE kind = 'signal' AND proposal = ?").all(pid)
    .filter((r) => beforeMs === null || counts(r, beforeMs, census))
    .map((r) => read('signal', r.hex)).filter((x) => x.ok).map((x) => ({ node: toHex(x.obj.node), atHeight: x.obj.atHeight }));
  // THE VOTE (§27A.9.3 stage 2): opened only by a signal this seat decided passed; the census taken ONCE at the
  // vote's start (signalEnd); each voting block read once for this proposal's votes, held to by its hash; the outcome written once
  // when the last voting block is `decideDepth` deep, and reopened only when that counted block is reorged away
  const voteCensus = (pid) => { const r = db.prepare('SELECT height, census, hash, legacy FROM funding_vote_census WHERE proposal = ?').get(pid);
    return r ? { height: r.height, hash: r.hash || null, legacy: r.legacy === 1, census: JSON.parse(r.census).map((b) => ({ pubkey: fromHex(b.pubkey), outpoint: b.outpoint, bondSats: BigInt(b.bondSats),
      height: Number.isInteger(b.height) ? b.height : null, maturity: Number.isInteger(b.maturity) ? b.maturity : null })) } : null; };
  const voteBlocks = (pid) => db.prepare('SELECT height, hash, votes FROM funding_vote_blocks WHERE proposal = ? ORDER BY height').all(pid);
  const voteOutcome = (pid) => { const r = db.prepare('SELECT outcome, last_hash FROM funding_vote_outcomes WHERE proposal = ?').get(pid); return r ? { ...JSON.parse(r.outcome), lastHash: r.last_hash } : null; };
  const votesHeld = (pid) => voteBlocks(pid).flatMap((b) => JSON.parse(b.votes).map((v) => ({ payload: fromHex(v.payload), height: b.height, txid: v.txid })));
  // THE COUNT WITH THE FIVE RULES (§27A.9.5): only bonds 3 months old and locked 3 months past the vote vote, weighted by their age
  // (rules 1, 2); 60 % YES and YES at least 20 % of everyone who could vote (rule 3). `until` the vote's end, or a payment's due
  // height + 1 for its re-count (rule 5)
  // A BOND SPENT BEFORE last + lockAfterVote (kanban #1334): the census at min(tip, last + lockAfterVote) no longer holds it - read in voteRound,
  // kept per proposal; its vote is voided, its weight stays in everyone who could vote
  const lateCensus = new Map();                 // proposal -> { height, outpoints: Set }
  const spentAtOf = (pid) => { const l = lateCensus.get(pid); return l ? (op) => (l.outpoints.has(op) ? null : l.height) : null; };
  // A PROPOSAL PUBLISHED AT OR ABOVE ITS NETWORK'S BALLOT_BIND_HEIGHT is voted and counted bound (kanban #2576)
  // kanban #2590: publishedHeight is the author's own field, so a vote is read bound when any of its blocks is at or above the gate
  const voteEndOf = (o, kind) => o.publishedHeight + (kind === 'leaderboard' ? 0 : schedule.signal) + schedule.vote;
  const boundFor = (o, kind) => typeof bindHeightFor === 'function' && o && o.networkId instanceof Uint8Array && Number.isInteger(o.publishedHeight)
    && voteEndOf(o, kind) > bindHeightFor(toHex(o.networkId));
  // EACH (SIGNATURE, MESSAGE, BOND) CHECKED ONCE (kanban #2672, audit #1489 r2-census-2, the #1564 hole ballot-tally.js closed): GET /funding
  // ran fundingTally over every held vote against every voting bond on each request. Only votes some census bond signed are held now
  // (votePass below), and their pair results are remembered here - a read of the list looks them up. Bounded by the held votes x census;
  // past VERIFIED_MOST it starts afresh (a re-check, never a different answer).
  const VERIFIED_MOST = 200000;
  const verified = new Map();
  const heldVerify = (sig, msg, pk) => {
    const k = `${toHex(sig)}:${toHex(msg)}:${toHex(pk)}`;
    if (verified.has(k)) return verified.get(k);
    let good = false; try { good = verify(sig, msg, pk) === true; } catch { good = false; }
    if (verified.size >= VERIFIED_MOST) verified.clear();
    verified.set(k, good);
    return good;
  };
  /** A signature add() already checked and kept: remembered as good, so the reads after it do not check it again (kanban #3586). */
  const rememberGood = (sig, msg, pk) => { if (verified.size >= VERIFIED_MOST) verified.clear(); verified.set(`${toHex(sig)}:${toHex(msg)}:${toHex(pk)}`, true); };
  /** Some bond of `census` signed this vote for proposal `pid` (its pair results remembered); junk is checked once and not remembered. */
  const signedByCensus = (pid, payload, census) => {
    const d = decodeVote(payload); if (!d) return false;
    const msg = d.bound ? voteMessage(fromHex(pid), d.choice, d.seq) : voteMessage(fromHex(pid), d.choice);
    const results = census.map((b) => { let good = false; try { good = verify(d.signature, msg, b.pubkey) === true; } catch { good = false; } return [b.pubkey, good]; });
    if (!results.some(([, good]) => good)) return false;
    for (const [pk, good] of results) { if (verified.size >= VERIFIED_MOST) verified.clear(); verified.set(`${toHex(d.signature)}:${toHex(msg)}:${toHex(pk)}`, good); }
    return true;
  };
  const countOf = (pid, period, o, until = period.until, kind = 'proposal') => { const c = voteCensus(pid); if (!c) return null;
    const w = voteWeights({ census: c.census, publishedHeight: o.publishedHeight, last: period.last, schedule, spentAt: spentAtOf(pid) });
    // THE BOUND VOTE PAST THE GATE (kanban #2576, left open by #2562): a proposal published at or above its network's BALLOT_BIND_HEIGHT
    // is counted by seq (highest inside the period counts, equal seq with two choices = ABSTAIN), as a config proposal's; below it, as before
    const bound = boundFor(o, kind);
    return { ...fundingTally({ proposalId: fromHex(pid), census: w.voters, votes: votesHeld(pid), from: period.from, until, verify: heldVerify, bound }),
      votersEligible: w.voters.length, bondsInCensus: c.census.length }; };
  /** The last block a passed proposal's votes are read to: its last payment's due height (rule 5, at most four tranches). */
  const readEndOf = (period) => period.last + schedule.delay + (FUNDING_TRANCHES - 1) * schedule.trancheEvery;
  function voteView(pid, o, signal, kind = 'proposal') {
    const period = periodOf(kind, o, signal);
    if (!period) return null;
    const decided = voteOutcome(pid);
    const blocks = voteBlocks(pid);
    return { ...period, censusHeight: voteCensus(pid) ? voteCensus(pid).height : null, readTo: blocks.length ? blocks[blocks.length - 1].height : null,
      state: decided ? (decided.passed ? 'passed' : 'failed') : 'voting', count: decided || ruleOf(kind, countOf(pid, period, o, period.until, kind)) };
  }
  // ONLY THE NEWEST VOTE PASS WRITES (kanban #2405, #2474, #1489 refute of #2139 - audit44 item 14, skeptic 2): two passes could
  // run at once (server.js ticks every 120 s; a getblock or cs_main held through a reorg outlives that). A slow pass wrote an abandoned branch's row (INSERT OR
  // REPLACE) after the other pass checked its rows, or dropped every row (an RPC error in its re-check) while the other counted -
  // the outcome was written FAILED on a row set that was not the chain's, anchored to a block that never moves. Now every pass
  // takes a number; after EVERY await (each chain read) a pass that is no longer the newest stops there and writes nothing more.
  // A pass writes only between awaits, so no other pass's write can land between its last check and its writes: the rows it
  // checks are the rows it counts. The outcome is also written only when the store still holds the row set the pass checked.
  let votePassSeq = 0;
  const SUPERSEDED = Symbol('superseded vote pass');
  // the stored form of a census (kanban #1749); one function, so a legacy row is compared byte for byte with a fresh read (#2400)
  const censusText = (c) => JSON.stringify(c.map((b) => ({ pubkey: toHex(b.pubkey), outpoint: b.outpoint, bondSats: String(b.bondSats),
    height: Number.isInteger(b.height) ? b.height : null, maturity: Number.isInteger(b.maturity) ? b.maturity : null })));
  // kanban #2139: the proposals whose every held vote block this process has asked once (the full walk-back), and one step that
  // drops a proposal's vote blocks from a height up - with its outcome (and a fee proposal's) when `outcomeToo`, and its census too
  const walkedAll = new Set();
  function dropVoteFrom(pid, fromHeight, outcomeToo, censusToo = false) {
    transact(db, () => {
      if (censusToo) db.prepare('DELETE FROM funding_vote_census WHERE proposal = ?').run(pid);
      db.prepare('DELETE FROM funding_vote_blocks WHERE proposal = ? AND height >= ?').run(pid, fromHeight);
      if (outcomeToo) {
        db.prepare('DELETE FROM funding_vote_outcomes WHERE proposal = ?').run(pid);
        db.prepare('DELETE FROM fee_outcomes WHERE proposal = ?').run(pid);
      }
    });
    return Boolean(outcomeToo);
  }
  async function voteRound() {
    const gen = ++votePassSeq;
    try { return await votePass(gen); } catch (e) { if (e === SUPERSEDED) return []; throw e; }
  }
  async function votePass(gen) {
    if (!voteChain) return [];
    const newest = (x) => { if (gen !== votePassSeq) throw SUPERSEDED; return x; };
    const height = newest(await Promise.resolve(voteChain.tipHeight()).catch(() => null));
    if (!Number.isInteger(height)) return [];
    const hashAt = async (h) => { let x = null; try { x = await voteChain.blockHashAt(h); } catch { x = null; } newest(); return x ? String(x).toLowerCase() : null; };
    const done = [];
    for (const row of votedRows()) {
      const signal = outcomeOf(row.id);
      const p = read(row.kind, row.hex); if (!p.ok) continue;
      const period = periodOf(row.kind, p.obj, signal);
      if (!period || height < period.from) continue;
      // THE CENSUS IS HELD TO ITS BLOCK (kanban #1749, state audit 2026-11-12): read once at period.from, it stood for good, so a reorg
      // over the vote's start (a bond withdrawn in the replacing block) left this seat counting with a branch the chain left while a seat
      // that read it later counted with the chain's - one vote, two outcomes, never healed. Now its block hash is stored with it and
      // checked every pass, decided or not: a different hash at period.from (never a missing one - an RPC error or a tip below it) drops
      // the census, the vote blocks and the outcome (a fee proposal's with it), and all are read again on this chain. A census stored
      // without a hash from a store before this column (legacy) takes the hash it finds first.
      // NEVER ADOPTED WHEN READ BLIND (kanban #2169, a44-refute-63): a census stored while getblockhash did not answer (before === after
      // as null === null, fixed below) is not legacy - adopting the first hash found pinned an abandoned branch's census to the block
      // that replaced it. Such a row is dropped with its vote and read again, like a census whose block moved.
      // A LEGACY CENSUS IS CHECKED, NOT ADOPTED (kanban #2400, a44-refute-63 s2): a census from a store before the hash column was
      // never held to any block - taking the first hash found pinned an abandoned branch's census (a bond the reorg withdrew) to the
      // block that replaced it across an upgrade or restart. censusAt reads history, so it is read again at period.from between two
      // equal hash reads: byte-identical to the stored one, it takes that hash and the vote stands; different, it is dropped with its
      // vote blocks and outcome and read again, like a census whose block moved. Unresolved (an RPC error, a reorg in between), the
      // proposal waits for the next pass - never counted on a census no block vouches for.
      const held0 = voteCensus(row.id);
      let legacyMoved = false;
      if (held0 && !held0.hash && held0.legacy) {
        const before = await hashAt(period.from);
        let c = null; try { c = before ? await voteChain.censusAt(toHex(p.obj.networkId), period.from) : null; } catch { c = null; }
        const after = c ? await hashAt(period.from) : null;
        if (!before || !c || before !== after) continue;
        const storedText = db.prepare('SELECT census FROM funding_vote_census WHERE proposal = ?').get(row.id).census;
        if (censusText(c) === storedText) db.prepare('UPDATE funding_vote_census SET hash = ? WHERE proposal = ? AND hash IS NULL').run(after, row.id);
        else legacyMoved = true;
      }
      if (held0) {
        const fromHash = await hashAt(period.from);
        if (legacyMoved || (!held0.hash && !held0.legacy) || (fromHash && held0.hash && fromHash !== held0.hash)) {
          transact(db, () => {   // one step: the census never goes without its blocks and outcome
            db.prepare('DELETE FROM funding_vote_census WHERE proposal = ?').run(row.id);
            db.prepare('DELETE FROM funding_vote_blocks WHERE proposal = ?').run(row.id);
            db.prepare('DELETE FROM funding_vote_outcomes WHERE proposal = ?').run(row.id);
            db.prepare('DELETE FROM fee_outcomes WHERE proposal = ?').run(row.id);
          });
          lateCensus.delete(row.id);   // 2.0 (kanban #1334): the late census was read on the branch left, too
          log(`[funding] ${row.id.slice(0, 16)}: the census block ${period.from} was reorged away - census and vote are read again`);
        }
      }
      // A DECIDED VOTE STANDS while its counted last block is still on this chain; a reorg that replaced it reopens the count
      let decided = voteOutcome(row.id);
      if (decided) {
        const onChain = await hashAt(period.last);
        // A VOTE DECIDED WITH NO ANCHOR (kanban #1750): a store written before the guard below holds an outcome whose last_hash is
        // NULL (an RPC error read as null in the deciding pass) - no reorg could ever reopen it, so it is counted again from the
        // blocks held with a hash; the count over the same chain decides the same, a count over a replaced block now follows it
        if (onChain && (!decided.lastHash || onChain !== decided.lastHash)) {
          db.prepare('DELETE FROM funding_vote_outcomes WHERE proposal = ?').run(row.id);
          // AND A FEE PROPOSAL'S OUTCOME WITH IT (ruled on #1245, kanban #1231): decided again from the set held then
          db.prepare('DELETE FROM fee_outcomes WHERE proposal = ?').run(row.id);
          // the blocks read past the counted one (a passed vote's veto window) hang on the old branch: read again
          const unanchored = db.prepare('SELECT MIN(height) AS h FROM funding_vote_blocks WHERE proposal = ? AND hash IS NULL').get(row.id);
          db.prepare('DELETE FROM funding_vote_blocks WHERE proposal = ? AND height >= ?').run(row.id,
            unanchored && Number.isInteger(unanchored.h) ? Math.min(unanchored.h, period.last) : period.last);
          log(`[funding] ${row.id.slice(0, 16)}: the counted last voting block ${period.last} was reorged away - the vote is counted again`);
          decided = null;
        } else if (!decided.passed || row.kind === 'leaderboard') continue;   // a leaderboard payout has no veto window to read on
      }
      // the census at the vote's start, once
      if (!voteCensus(row.id)) {
        // kanban #1749: the hash read before and after the census - a reorg in between leaves it for the next pass
        const before = await hashAt(period.from);
        let c = null; try { c = await voteChain.censusAt(toHex(p.obj.networkId), period.from); } catch { c = null; }
        newest();
        if (!c) continue;
        const after = await hashAt(period.from);
        if (!before || before !== after) continue;   // kanban #2169: never stored without a known hash
        db.prepare('INSERT OR IGNORE INTO funding_vote_census (proposal, height, census, hash) VALUES (?, ?, ?, ?)').run(row.id, period.from, censusText(c), after);
      }
      // the bonds still held at a block up to last + lockAfterVote: one spent before is no longer in the census there (kanban #1334)
      // (its own door, `lateCensusAt`, read at most once every 144 blocks: the vote's census itself is read once, at the vote's start)
      // NEVER AT THE BARE TIP, ALWAYS HELD TO ITS HASH (kanban #4762, audit wf20 c1-reorg-custody-1): it was read at min(tip, last +
      // lockAfterVote) - at decidableAt the tip itself, 0 confirmations - and kept under its height alone, so a tip block that showed a
      // YES bond spent and was then taken back left this seat's outcome FAILED (or a tranche cancelled) for good, while every seat
      // deciding on the chain said PASSED; a restarted seat read it again at whatever tip it had. Now the height is one every seat
      // names alike and `decideDepth` deep: the vote is decided with the late census at `last` (the block its outcome is anchored to,
      // `decideDepth` deep at decidableAt), and once passed rule 5's re-counts use the one at last + a whole number of 144 blocks (or
      // last + lockAfterVote) that is `decideDepth` deep. It is read between two equal hash reads and checked every pass: a moved
      // block drops it and it is read again (an outcome counted with it was anchored to that same block `last`, reopened above).
      if (typeof voteChain.lateCensusAt === 'function') {
        const final = period.last + schedule.lockAfterVote;
        const deep = height - Math.max(1, Number(schedule.decideDepth) || 1) + 1;
        let had = lateCensus.get(row.id);
        if (had) { const h = await hashAt(had.height); if (h && h !== had.hash) { lateCensus.delete(row.id); had = null; } }
        const at = deep < period.last ? null : !decided ? period.last : deep >= final ? final : period.last + Math.floor((deep - period.last) / 144) * 144;
        if (at !== null && (!had || had.height !== at)) {
          const before = await hashAt(at);
          let lc = null; try { lc = before ? await voteChain.lateCensusAt(toHex(p.obj.networkId), at) : null; } catch { lc = null; }
          newest();   // kanban #2405: a pass no longer the newest writes nothing more
          const after = lc ? await hashAt(at) : null;
          if (lc && before && before === after) lateCensus.set(row.id, { height: at, hash: after, outpoints: new Set(lc.map((b) => b.outpoint)) });
        }
      }
      // blocks a reorg replaced are read again. THE WALK-BACK READS EVERY HELD ROW (kanban #2139, refute of #1633 audit44 item 14):
      // it stopped at the newest row whose hash still matched, so rows of an abandoned branch BELOW it (a reorg that landed between
      // two block reads of one pass, written by a build before the check after the read loop) stood for good. The first time this
      // process sees a proposal every held row is asked; after that a row set is only ever written as one chain (the check after
      // the read loop), so the newest row standing means every row under it stands (a block moved means every block above moved).
      let held = voteBlocks(row.id);
      if (!walkedAll.has(row.id)) {
        let bad = -1, moved = false;
        for (let i = 0; i < held.length; i++) {
          const h = await hashAt(held[i].height);
          if (!h || !held[i].hash || h !== held[i].hash) { bad = i; moved = Boolean(h && held[i].hash); break; }
        }
        if (bad >= 0) {
          if (dropVoteFrom(row.id, held[bad].height, moved && decided && held[bad].height <= period.last)) decided = null;
          log(`[funding] ${row.id.slice(0, 16)}: held vote block ${held[bad].height} is not this chain's - read again from it`);
          held = held.slice(0, bad);
        }
        walkedAll.add(row.id);
      }
      while (held.length) {
        const top = held[held.length - 1];
        const h = await hashAt(top.height);
        if (h && top.hash && h === top.hash) break;
        db.prepare('DELETE FROM funding_vote_blocks WHERE proposal = ? AND height = ?').run(row.id, top.height);
        held.pop();
      }
      // and a row a store holds with no hash (written before kanban #1750) is read again, with every one after it
      const noHash = held.findIndex((r) => !r.hash);
      if (noHash >= 0) { db.prepare('DELETE FROM funding_vote_blocks WHERE proposal = ? AND height >= ?').run(row.id, held[noHash].height); held = held.slice(0, noHash); }
      // read on, a pass at a time, this proposal's votes only
      const prefix = row.id.slice(0, 16);
      const censusNow0 = voteCensus(row.id);
      if (!censusNow0) continue;
      let next = held.length ? held[held.length - 1].height + 1 : period.from;
      const anchorAt = held.length ? held[held.length - 1].height : null;   // the held block this pass reads on from
      // a passed vote is read on through its payments' due heights: a NO in the delay cancels (rule 5)
      const upTo = Math.min(height, decided ? readEndOf(period) : period.last);
      for (let n = 0; next <= upTo && n < maxBlocksPerPass; next++, n++) {
        const hash = await hashAt(next);
        // NO BLOCK IS HELD WITHOUT ITS HASH (kanban #1750): a hash that did not answer (above the tip, or an RPC error - main.js
        // blockHashAt reads both as null) is read on the next pass, never stored as a row no reorg check can test
        if (!hash) break;
        let votes; try { votes = await voteChain.votesAt(next, hash || undefined); } catch { newest(); break; }
        newest();
        // kanban #2474: rows written and not yet checked after the loop - a pass stopped before its check (a newer pass took over)
        // leaves them to the next pass's full walk-back, never to its newest-row check alone
        walkedAll.delete(row.id);
        // the 77-byte vote names 8 bytes of the id; the bound seq vote (kanban #2562 / #2576, 80 bytes) names 7 - both are kept, the tally decides
        const mine = (votes || []).filter((v) => { const h = toHex(v.payload); return h.slice(8, 24) === prefix || (v.payload.length === VOTE_BOUND_BYTES && h.slice(8, 22) === prefix.slice(0, 14)); })
          // kanban #2672: a vote no bond of the vote's census signed is not held (it was kept for good and re-verified on every GET /funding)
          .filter((v) => signedByCensus(row.id, v.payload, censusNow0.census))
          .map((v) => ({ payload: toHex(v.payload), txid: String(v.txid) }));
        db.prepare('INSERT OR REPLACE INTO funding_vote_blocks (proposal, height, hash, votes) VALUES (?, ?, ?, ?)').run(row.id, next, hash, JSON.stringify(mine));
      }
      held = voteBlocks(row.id);
      // THE BLOCKS OF ONE PASS ARE ONE CHAIN (kanban #2139, the second copy of the #1633 hole - ballot-tally.js had it closed):
      // each block's hash was asked on its own, a few RPC awaits apart, so a reorg landing between two reads kept the abandoned
      // branch's votes in funding_vote_blocks while the anchor below (the new branch's last voting block) said nothing moved -
      // the vote was written PASSED (or FAILED) on votes not on this chain, and this seat paid tranches every other seat refuses.
      // After the read loop the census block and every row from the block this pass went on from up to the newest are asked
      // again (rows below the anchor were asked at the walk-back: one of them moved means the anchor moved). A moved or missing
      // hash drops the rows from the first such height up (and the outcome, with a fee proposal's, when a moved one is a counted
      // block), and nothing is decided this pass.
      const added = held.filter((r) => anchorAt === null || r.height >= anchorAt);
      if (anchorAt === null ? added.length : added.length > 1) {
        let broken = false;
        const c = voteCensus(row.id);
        const censusNow = await hashAt(period.from);
        // no answer (an RPC error): the rows this pass wrote are not held unchecked - they are read again next pass
        if (!censusNow) { dropVoteFrom(row.id, anchorAt === null ? -1 : anchorAt + 1, false); broken = true; }
        else if (c && c.hash && censusNow !== c.hash) {
          // the census block itself moved: everything goes, as the check at the top of the pass does it
          dropVoteFrom(row.id, -1, true, true); lateCensus.delete(row.id); decided = null; broken = true;   // 2.0: the late census too (#1334)
          log(`[funding] ${row.id.slice(0, 16)}: the census block ${period.from} moved while the vote was read - census and vote are read again`);
        }
        for (const r of broken ? [] : added) {
          const h = await hashAt(r.height);
          if (h && r.hash && h === r.hash) continue;
          const moved = Boolean(h && r.hash);
          if (dropVoteFrom(row.id, r.height, moved && decided && r.height <= period.last)) decided = null;
          log(`[funding] ${row.id.slice(0, 16)}: the chain changed while the vote was read (block ${r.height}) - its blocks are read again from there`);
          broken = true; break;
        }
        walkedAll.add(row.id);   // kanban #2474: this pass's rows are checked (or dropped from the first that moved)
        if (broken) continue;
      }
      const readTo = held.length ? held[held.length - 1].height : null;
      if (decided || readTo === null || readTo < period.last || held.length !== readTo - period.from + 1 || height < period.decidableAt) continue;
      // kanban #4762: never decided without the late census at `last` (when this seat reads one) - it waits for the next pass
      if (typeof voteChain.lateCensusAt === 'function' && !(lateCensus.get(row.id) && lateCensus.get(row.id).height === period.last)) continue;
      // NEVER DECIDED WITHOUT ITS ANCHOR (kanban #1750): the outcome is held to the hash of its last voting block as held, and that
      // block must still be this chain's - with no hash (an RPC error) or a moved one, the decision waits for the next pass
      const lastHash = await hashAt(period.last);
      const lastRow = held.find((r) => r.height === period.last);
      if (!lastHash || !lastRow || lastRow.hash !== lastHash || held.some((r) => !r.hash)) continue;
      // kanban #2405, #2474: counted only from the row set checked above - the store read again after the last await must hold
      // exactly those rows (heights, hashes, votes); anything else waits for the next pass
      const now0 = voteBlocks(row.id);
      if (now0.length !== held.length || now0.some((r, i) => r.height !== held[i].height || r.hash !== held[i].hash || r.votes !== held[i].votes)) continue;
      const out = ruleOf(row.kind, countOf(row.id, period, p.obj, period.until, row.kind));
      db.prepare('INSERT OR IGNORE INTO funding_vote_outcomes (proposal, outcome, last_hash, decided_ms) VALUES (?, ?, ?, ?)').run(row.id, JSON.stringify(out), lastHash, now());
      log(`[funding] ${row.id.slice(0, 16)}: vote ${out.passed ? 'passed' : 'failed'} - turnout ${out.turnoutPct} %, YES ${out.approvalPct} % of YES + NO, YES ${out.yesOfAllPct} % of everyone who could vote, ${out.bondsVoted} bond(s)`);
      done.push({ id: row.id, ...out, lastHash });
    }
    return done;
  }
  /**
   * THE PAYMENTS A PASSED PROPOSAL MAY MAKE NOW (§27A.9.5 rule 5): its parts (trancheCountOf: from its own amount, so every seat names
   * the same part ids - kanban #1175; `reservesSatsOf` is no longer read), each payable when its due block is `decideDepth` deep and a
   * re-count of every vote up to it still passes. A failed re-count cancels that payment and every later one, for good. Answers [{ id,
   * proposal, k, of, lnurl, amountSats, proposalSats, dueAt, decidableAt }].
   */
  // every write of a payment row is one fundingPaymentStep, kept by compare-and-set on the row as it was read
  const paymentRow = (pid) => db.prepare('SELECT tranches, cancelled, cancelled_k, cancelled_hash FROM funding_payments WHERE proposal = ?').get(pid) || null;
  function stepPayment(pid, ev) {
    const was = paymentRow(pid);
    const s = fundingPaymentStep(was, ev); if (!s.ok) return { ...s, row: was };
    const r = s.row;
    const ch = was === null
      ? db.prepare('INSERT OR IGNORE INTO funding_payments (proposal, tranches, cancelled, cancelled_k, cancelled_hash) VALUES (?, ?, ?, ?, ?)').run(pid, r.tranches, r.cancelled, r.cancelled_k, r.cancelled_hash ?? null).changes
      : db.prepare('UPDATE funding_payments SET tranches = ?, cancelled = ?, cancelled_k = ?, cancelled_hash = ? WHERE proposal = ? AND tranches = ? AND cancelled IS ? AND cancelled_k IS ? AND cancelled_hash IS ?')
        .run(r.tranches, r.cancelled, r.cancelled_k, r.cancelled_hash ?? null, pid, was.tranches, was.cancelled, was.cancelled_k, was.cancelled_hash ?? null).changes;
    return ch === 1 ? { ok: true, row: r } : { ok: false, why: 'the row moved meanwhile', row: paymentRow(pid) };
  }
  // `recorded(id)`: whether a reserve payout record exists under that payment id (any state) - a refix never moves a proposal
  // one of whose ids has gone out, or may have (kanban #1235, audit 3 FIXES-11)
  function payments({ tip, recorded = null } = {}) {
    const out = [];
    for (const row of rows('proposal')) {
      const decided = voteOutcome(row.id); if (!decided || !decided.passed) continue;
      const p = read('proposal', row.hex); if (!p.ok) continue;
      const period = votePeriodOf({ proposal: p.obj, signal: outcomeOf(row.id), schedule }); if (!period) continue;
      const n = trancheCountOf(p.obj.amountSats);
      const scheduleOf = (parts) => trancheSchedule({ amountSats: p.obj.amountSats, reservesSats: parts === 1 ? 0n : p.obj.amountSats, last: period.last, schedule });
      let fixed = paymentRow(row.id);
      if (!fixed) fixed = stepPayment(row.id, { kind: 'fix', tranches: n }).row;
      // A REFIX ONLY ON A KNOWN TIP AND WITH NOTHING RECORDED (kanban #1235): with the tip unknown (a seat's first 120 s, a failed chain read)
      // "no part is payable yet" was read as true, and a row fixed at 1 part and paid was refixed to 4 new ids and paid again
      else if (fixed.tranches !== n && fundingPaymentStateOf(fixed) === FUNDING_PAYMENT_STATE.FIXED && Number.isInteger(tip)
        && !(typeof recorded === 'function' && paymentIdsOf(row.id).some((id) => recorded(id)))) {
        // a row the old reserve rule fixed: set right while no part of either count is payable yet, else it stands (a part may have gone)
        const payable = [scheduleOf(fixed.tranches)[0], scheduleOf(n)[0]].some((t) => Number.isInteger(tip) && tip >= t.payableAt);
        const s = stepPayment(row.id, { kind: 'refix', tranches: n, payable });
        if (s.ok) log(`[funding] ${row.id.slice(0, 16)}: its payment goes in ${n} part(s), not the ${fixed.tranches} this seat's reserve rows once gave`);
        fixed = s.row;
      }
      if (!fixed) continue;
      const held = voteBlocks(row.id); const readTo = held.length ? held[held.length - 1].height : -1;
      const plan = scheduleOf(fixed.tranches);
      // A CANCELLATION WHOSE DUE BLOCK MOVED IS COUNTED AGAIN (kanban #2536): voteRound walks the vote blocks back over a reorg and reads
      // the new chain; the cancellation follows them. The held row at its due height names the block this seat counts now: no row yet
      // (walked back, not read again) keeps it; a row with another hash than the one it was cancelled at reopens it - unless a payout
      // record of part k or a later one exists. A cancellation written before this column takes the held hash first.
      if (fundingPaymentStateOf(fixed) === FUNDING_PAYMENT_STATE.CANCELLED && plan[fixed.cancelled_k]) {
        const dueRow = held.find((r) => r.height === plan[fixed.cancelled_k].dueAt);
        if (dueRow && dueRow.hash && !fixed.cancelled_hash) {
          db.prepare('UPDATE funding_payments SET cancelled_hash = ? WHERE proposal = ? AND cancelled_hash IS NULL').run(dueRow.hash, row.id);
          fixed = paymentRow(row.id);
        } else if (dueRow && dueRow.hash && dueRow.hash !== fixed.cancelled_hash) {
          const rec = typeof recorded === 'function' && plan.slice(fixed.cancelled_k).some((t) => recorded(trancheIdOf(row.id, t.k, t.of)));
          const s = stepPayment(row.id, { kind: 'reopen', reorged: true, recorded: rec });
          if (s.ok) log(`[funding] ${row.id.slice(0, 16)}: the due block ${plan[fixed.cancelled_k].dueAt} its payment ${fixed.cancelled_k + 1} was cancelled at was reorged away - counted again`);
          fixed = s.row;
        }
      }
      for (const t of plan) {
        // a cancelled proposal keeps listing the payments due before the cancelling one: they may have gone, and their records stand
        if (fixed.cancelled_k !== null && t.k >= fixed.cancelled_k) break;
        if (!(Number.isInteger(tip) && tip >= t.payableAt) || readTo < t.dueAt) break;
        // kanban #4762: no re-count (and so no payment, no cancel) without a late census read this process - after a restart it waits for voteRound
        if (voteChain && typeof voteChain.lateCensusAt === 'function' && !lateCensus.has(row.id)) break;
        const again = countOf(row.id, period, p.obj, t.dueAt + 1, row.kind);
        // A STOP NEEDS THE FLOOR A PASS NEEDS (kanban #1311/#1334): NO at least 20 % of rule 1's weight - one late NO does not stop a tranche
        if (!again || (!again.passed && again.stops)) {
          const why = `payment ${t.k + 1} of ${t.of} cancelled at its due block ${t.dueAt}: YES ${again ? again.approvalPct : '?'} % of YES + NO, ${again ? again.yesOfAllPct : '?'} % of everyone who could vote`;
          // compare-and-set from FIXED, held to the hash of the due block counted (kanban #2536: a reorg of it reopens the count above)
          const dueHash = (held.find((r) => r.height === t.dueAt) || {}).hash || null;
          if (stepPayment(row.id, { kind: 'cancel', k: t.k, why, hash: dueHash }).ok) log(`[funding] ${row.id.slice(0, 16)}: ${why}`);
          break;
        }
        out.push({ id: trancheIdOf(row.id, t.k, t.of), proposal: row.id, k: t.k, of: t.of, lnurl: p.obj.lnurl, amountSats: t.amountSats,
          proposalSats: p.obj.amountSats, dueAt: t.dueAt, decidableAt: t.payableAt });
      }
    }
    return out;
  }
  /**
   * Every payment of a passed vote, by its id and the height it is payable from, from this seat's rows alone - whether or not its due block, the
   * late census or a cap holds it back now (kanban #6968: a payout that waits must keep the seatings it goes by, right after a restart too). The
   * cancelled one and those after it are left out. Nothing is paid by this list: payments() is.
   */
  function plannedPayments() {
    const out = [];
    for (const row of rows('proposal')) {
      const decided = voteOutcome(row.id); if (!decided || !decided.passed) continue;
      const p = read('proposal', row.hex); if (!p.ok) continue;
      const period = votePeriodOf({ proposal: p.obj, signal: outcomeOf(row.id), schedule }); if (!period) continue;
      const fixed = paymentRow(row.id), parts = fixed ? fixed.tranches : trancheCountOf(p.obj.amountSats);
      for (const t of trancheSchedule({ amountSats: p.obj.amountSats, reservesSats: parts === 1 ? 0n : p.obj.amountSats, last: period.last, schedule })) {
        if (fixed && fixed.cancelled_k !== null && t.k >= fixed.cancelled_k) break;
        out.push({ id: trancheIdOf(row.id, t.k, t.of), decidableAt: t.payableAt });
      }
    }
    return out;
  }
  // THE FEE DECISIONS: accepted sets in activation order; feesAt(height) the one in force
  const feeOutcomes = () => db.prepare('SELECT proposal, outcome, activation FROM fee_outcomes ORDER BY activation, proposal').all()
    .map((r) => ({ proposal: r.proposal, activation: r.activation, ...JSON.parse(r.outcome) }));
  // THE FEES IN FORCE ARE FOLDED, NEVER FROZEN (kanban #2313, state audit 2026-11-12): a decision keeps only what does not depend
  // on the other proposals - its signal and vote passed (`passed`), the protocol developers' majority (`devs`) - and the set is
  // made here, over FEES_TODAY, from each such proposal's OWN changes in activation order (ties by proposal id), each one's limits
  // and donation rule checked against the set folded before it. A whole set frozen at decide time made the order seats decided in
  // matter: B (activation 400) decided before A (activation 140) existed kept a set without A, and undid A from 400 on the seat
  // that watched live, not on one that caught up. A pure function of the outcomes held - a reorg that reopens one re-folds it.
  // kanban #3317: a fee row is BIP-340 checked once per seat run (keyed by its bytes), and the fold reads only the proposals a
  // decision names - a stranger's 256 unsignalled rows made every feesAt (each round's feesFor) verify all of them, and GET /fees
  // did that once per row (65,536 checks, ~90 s on the seat's thread)
  const feeReads = new Map();
  const readFee = (hex) => { let x = feeReads.get(hex); if (!x) { x = read('fee', hex); feeReads.set(hex, x); } return x; };
  const feeHex = db.prepare("SELECT hex FROM funding_items WHERE kind = 'fee' AND id = ?");
  function feeFold() {
    let set = FEES_TODAY;
    const out = [];
    for (const o of feeOutcomes()) {
      const row = feeHex.get(o.proposal);
      const x = row ? readFee(row.hex) : null;
      const p = x && x.ok ? x.obj : null;
      // a decision written before #2313 has no `passed`: it stands as it was decided
      const passed = o.passed === undefined ? o.accepted === true : o.passed === true;
      if (!p || !passed) { out.push({ proposal: o.proposal, activationHeight: o.activation, inForce: false, fees: set }); continue; }
      const next = applyFeeChanges(set, p.changes);
      const stands = feeSetStands(next).ok && (donationChanges(p, set).length === 0 || (o.devs === undefined ? o.accepted === true : o.devs === true));
      if (stands) set = next;
      out.push({ proposal: o.proposal, activationHeight: o.activation, inForce: stands, fees: set });
    }
    return out;
  }
  const decisionOf = (d, f, o) => (f && f.inForce ? { accepted: true, fees: f.fees, activationHeight: o.activationHeight, passed: d.passed, devs: d.devs }
    : { ...d, accepted: false, fees: undefined, why: d.accepted === false && d.why ? d.why : 'its set does not stand on the fees in force before its activation' });
  function feesAt(height, fold = feeFold()) {
    let at = FEES_TODAY;
    for (const f of fold) if (f.activationHeight <= height) at = f.fees;
    return at;
  }
  // ---- THE FEE SIGNAL ON CHAIN (kanban #1283, RULED #1277 B) ----
  const chainMode = (o) => { if (!voteChain || typeof voteChain.feeItemsAt !== 'function') return false; let from = null; try { from = feeChainFrom(toHex(o.networkId)); } catch { from = null; } return Number.isInteger(from) && o.publishedHeight >= from; };
  const chainHash = async (h) => { try { const x = await voteChain.blockHashAt(h); return x ? String(x).toLowerCase() : null; } catch { return null; } };
  const chainDepth = () => Math.max(3, Number(schedule.decideDepth) || 6);   // decided 6 deep, never under 3 (#1196)
  async function chainSignal(pid, o, height, end) {
    const last = end - 1;
    let held = db.prepare('SELECT height, hash FROM fee_chain_blocks WHERE proposal = ? ORDER BY height').all(pid);
    // a held block whose hash moved is read again, and every one above it
    // and a row held with no hash (written before kanban #4636) is read again, with every one above it: no reorg check can test it
    for (const b of held) { const h = await chainHash(b.height); if (!b.hash || (h && h !== b.hash)) { db.prepare('DELETE FROM fee_chain_blocks WHERE proposal = ? AND height >= ?').run(pid, b.height); break; } }
    held = db.prepare('SELECT height FROM fee_chain_blocks WHERE proposal = ? ORDER BY height').all(pid);
    let next = held.length ? held[held.length - 1].height + 1 : o.publishedHeight;
    for (let n = 0; next <= Math.min(last, height) && n < maxBlocksPerPass; next++, n++) {
      const hash = await chainHash(next);
      // NO FEE BLOCK IS HELD WITHOUT ITS HASH (kanban #4636, as the vote path #1750): a hash that did not answer (above the tip, or an
      // RPC error - main.js blockHashAt reads both as null) is read on the next pass, never stored as a row no reorg check can test
      if (!hash) break;
      let items; try { items = await voteChain.feeItemsAt(next, hash); } catch { break; }
      // and a block that moved while it was read is not held: the next pass reads it again (kanban #4636)
      if ((await chainHash(next)) !== hash) break;
      const mine = (items || []).filter((x) => toHex(x.payload).slice(8, 24) === pid.slice(0, 16)).map((x) => ({ kind: x.kind, payload: toHex(x.payload), txid: String(x.txid) }));
      db.prepare('INSERT OR REPLACE INTO fee_chain_blocks (proposal, height, hash, items) VALUES (?, ?, ?, ?)').run(pid, next, hash, JSON.stringify(mine));
    }
    const rows = db.prepare('SELECT height, items FROM fee_chain_blocks WHERE proposal = ? ORDER BY height').all(pid);
    if (rows.length !== end - o.publishedHeight || height < last + chainDepth() - 1) return null;
    let census; try { census = await voteChain.censusAt(toHex(o.networkId), o.publishedHeight); } catch { census = null; }
    if (!Array.isArray(census)) { log(`[fees] ${pid.slice(0, 16)}: the census at ${o.publishedHeight} is not read yet`); return null; }
    let devKeys = []; if (typeof devKeysOf === 'function') { try { devKeys = (await devKeysOf(toHex(o.networkId))) || []; } catch { devKeys = []; } }
    const items = rows.flatMap((r) => JSON.parse(r.items).map((x) => ({ kind: x.kind, payload: fromHex(x.payload), height: r.height })));
    const c = countFeeChain({ proposalId: fromHex(pid), items, fromHeight: o.publishedHeight, toHeight: end, census, devKeys: devKeys.map((k) => (typeof k === 'string' ? fromHex(k) : k)), verify });
    return { state: c.signals.passes ? 'passed' : 'failed', chain: true, signalEnd: end, supporters: c.signals.bonds, active: c.signals.of, signals: c.signals.bonds,
      pct: c.signals.of ? Math.round((c.signals.bonds * 10000) / c.signals.of) / 100 : 0, sats: String(c.signals.sats), approvals: Object.fromEntries(c.approvals), lastHash: await chainHash(last), lastHeight: last };
  }
  // A REORG OF A COUNTED BLOCK RE-DECIDES (RULED #1277 B): a chain signal whose last block moved, of a fee not decided yet, is dropped and read again
  async function chainReorgs() {
    if (!voteChain) return;
    for (const r of db.prepare('SELECT proposal, outcome FROM funding_outcomes').all()) {
      let o; try { o = JSON.parse(r.outcome); } catch { continue; }
      if (!o || !o.chain || !Number.isInteger(o.lastHeight) || db.prepare('SELECT 1 FROM fee_outcomes WHERE proposal = ?').get(r.proposal)) continue;
      const h = await chainHash(o.lastHeight);
      if (h && o.lastHash && h !== o.lastHash) { db.prepare('DELETE FROM funding_outcomes WHERE proposal = ?').run(r.proposal); log(`[fees] ${r.proposal.slice(0, 16)}: block ${o.lastHeight} of its signal moved: decided again`); }
    }
  }
  // A FEE APPROVAL IS VERIFIED ONCE (kanban #3586, the #3317 stall through the approval rows): GET /fees ran approvalsOf for every fee row
  // and BIP-340 checked every held approval again on each request. Each approval's (signature, id, dev) result is remembered (heldVerify),
  // so a read decodes and looks it up; devMajority is handed the same remembered check. And only the protocol developers' keys of the
  // proposal's network are kept at add (below); `devKeysKnown` (network hex -> Set of keys, the last answer devKeysOf gave) also keeps an
  // approval held from before that rule out of what a page shows as the developers' answers.
  const devKeysKnown = new Map();
  const devKeysFor = async (networkHex) => {
    if (typeof devKeysOf !== 'function') return undefined;
    const keys = await Promise.resolve(devKeysOf(networkHex)).catch(() => null);
    if (Array.isArray(keys)) devKeysKnown.set(networkHex, new Set(keys.map((k) => String(k).toLowerCase())));
    return Array.isArray(keys) ? keys : null;
  };
  const approvalsOf = (pid, networkHex = null) => {
    const known = networkHex ? devKeysKnown.get(networkHex) : null;
    return db.prepare("SELECT hex FROM funding_items WHERE kind = 'fee-approval' AND proposal = ? ORDER BY at_ms, id").all(pid)
      .map((x) => readSignedFunding('fee-approval', fromHex(x.hex), heldVerify)).filter((x) => x.ok && (!known || known.has(toHex(x.obj.dev))))
      .map((x) => ({ approval: x.obj, signature: x.signature }));
  };
  /**
   * DECIDE THE FEE PROPOSALS WHOSE VOTE IS DECIDED: each once, whole - its set against the fees in force just before its
   * activation, its signal, its vote, and the protocol developers' majority for a donation it changes. A refusal is written too: it
   * applies nothing. Answers the decisions made now.
   */
  async function decideFees() {
    const done = [];
    for (const row of rows('fee').map((r) => ({ r, p: readFee(r.hex) })).filter((x) => x.p.ok).sort((a, b) => a.p.obj.activationHeight - b.p.obj.activationHeight)) {
      const pid = row.r.id;
      if (db.prepare('SELECT 1 FROM fee_outcomes WHERE proposal = ?').get(pid)) continue;
      const signal = outcomeOf(pid);
      if (!signal) continue;
      const vote = voteOutcome(pid);
      if (signal.state === 'passed' && !vote) continue;                 // its vote is still open
      const o = row.p.obj;
      let devKeys = [];
      // a proposal that moves any donation fee asks the developers' keys (kanban #2313): whether its change moves a donation is
      // known only when the set it lands on is folded, and that set can still change under it
      const donationFee = o.changes.some((c) => FEES[c.fee].donation);
      if (donationFee) {
        devKeys = typeof devKeysOf === 'function' ? await devKeysFor(toHex(o.networkId)) : null;
        if (!Array.isArray(devKeys)) { log(`[fees] ${pid.slice(0, 16)}: the protocol developers' keys not read yet`); continue; }
      }
      // THE PEERS' APPROVALS AND SIGNALS FIRST (ruled 2026-11-07 on #1245, kanban #1231): the census seats this seat reaches are asked for theirs and
      // every one that verifies is taken, so seats decide from the same set; what arrives after the decision is kept and not read
      if (typeof pull === 'function') {
        let got = []; try { got = await pull(pid); } catch { got = []; }
        let took = 0; for (const it of Array.isArray(got) ? got : []) { try { const r = await book.add(it.kind, it.hex, { heldAtMs: it.atMs === undefined ? null : Number(it.atMs), from: it.seat ?? null }); if (r && r.ok && r.fresh) took++; } catch { /* the next */ } }
        if (took) log(`[fees] ${pid.slice(0, 16)}: ${took} approval(s) or signal(s) pulled from the peers before deciding`);
      }
      const decided = feeProposalOutcome({ proposal: o, current: feesAt(o.activationHeight - 1), signal, tally: vote, approvals: approvalsOf(pid), devKeys, verify: heldVerify, schedule,
        ...(signal.chain ? { devSaid: new Map(Object.entries(signal.approvals || {})) } : {}) });
      // kept with it (kanban #2313): what feeFold re-reads - its signal and vote, and the developers' majority over everything it moves
      // (a chain signal's approvals as the chain counted them, kanban #1283; else the signed approvals held)
      const devsOf = () => {
        if (!signal.chain) return devMajority({ proposalId: fromHex(pid), approvals: approvalsOf(pid), devKeys, verify: heldVerify }).majority;
        const keys = new Set((devKeys || []).map((k) => String(typeof k === 'string' ? k : toHex(k)).toLowerCase()));
        const yes = Object.entries(signal.approvals || {}).filter(([k, v]) => keys.has(String(k).toLowerCase()) && v === true).length;
        return keys.size > 0 && yes * 2 > keys.size;
      };
      const out = { ...decided, passed: !!(signal.state === 'passed' && vote && vote.passed === true), devs: donationFee ? devsOf() : false };
      db.prepare('INSERT OR IGNORE INTO fee_outcomes (proposal, outcome, activation, decided_ms) VALUES (?, ?, ?, ?)').run(pid, JSON.stringify(out), o.activationHeight, now());
      log(`[fees] ${pid.slice(0, 16)}: ${out.accepted ? `accepted - in force from ${o.activationHeight}` : `refused - ${out.why}`}`);
      done.push({ id: pid, ...out });
    }
    return done;
  }
  /** The fee proposals as a page reads them: each one's changes, signal, vote, the developers' answers and its decision. */
  function feeList(height = null) {
    const fold = feeFold();                                   // once per request (kanban #3317), not once per row
    return rows('fee').map((row) => {
      const p = readFee(row.hex); if (!p.ok) return null;
      const o = p.obj;
      const st = outcomeOf(row.id) || signalOutcome({ proposal: o, signals: signalsOf(row.id), active: null, tip: height, schedule });
      const decided = db.prepare('SELECT outcome FROM fee_outcomes WHERE proposal = ?').get(row.id);
      // the decision as the fold holds it (kanban #2313): accepted = in force from its activation over the set folded before it
      const folded = decided ? fold.find((f) => f.proposal === row.id) : null;
      const before = feesAt(o.activationHeight - 1, fold);
      const devs = approvalsOf(row.id, toHex(o.networkId)).map((a) => ({ dev: toHex(a.approval.dev), approve: a.approval.approve }));
      return { id: row.id, network: toHex(o.networkId), author: toHex(o.author), publishedHeight: o.publishedHeight, activationHeight: o.activationHeight,
        changes: o.changes.map((c) => ({ fee: c.fee, from: before[c.fee], to: c.value, donation: !!FEES[c.fee].donation })), purpose: o.purpose,
        needsDevs: donationChanges(o, before).length > 0, devs, signal: st, vote: voteView(row.id, o, st), decision: decided ? decisionOf(JSON.parse(decided.outcome), folded, o) : null, hex: row.hex };
    }).filter(Boolean).sort((a, b) => b.publishedHeight - a.publishedHeight);
  }
  /** THE LEADERBOARD PAYOUTS WHOSE VOTE PASSED HERE: [{ id, proposal (decoded), decidableAt }] - reserve-payout.js pays them. */
  function leaderboardsPassed() {
    return rows('leaderboard').map((row) => ({ row, p: read('leaderboard', row.hex), v: voteOutcome(row.id) })).filter((x) => x.p.ok && x.v && x.v.passed)
      .map((x) => ({ id: x.row.id, proposal: x.p.obj, decidableAt: leaderboardVotePeriod({ proposal: x.p.obj, schedule }).decidableAt }));
  }
  /** Every leaderboard payout request as a page reads it: its terms, its vote (the 25 % rule) and its hex. */
  function leaderboardList(height = null) {
    return rows('leaderboard').map((row) => {
      const p = read('leaderboard', row.hex); if (!p.ok) return null;
      const o = p.obj;
      return { id: row.id, network: toHex(o.networkId), author: toHex(o.author), publishedHeight: o.publishedHeight, scope: o.scope, gameName: o.gameName, top: o.top,
        amountSats: String(o.amountSats), federation: toHex(o.federationId), splitBps: o.splitBps, periodDays: o.periodDays, paymentHeight: o.paymentHeight, purpose: o.purpose,
        vote: voteView(row.id, o, null, 'leaderboard'), hex: row.hex, tip: height };
    }).filter(Boolean).sort((a, b) => b.publishedHeight - a.publishedHeight);
  }
  const cancelledOf = (pid) => { const r = db.prepare('SELECT cancelled FROM funding_payments WHERE proposal = ?').get(pid); return r ? r.cancelled : null; };
  const book = {
    schedule,
    voteRound,
    decideFees,
    feesAt,
    leaderboardsPassed,
    leaderboardList,
    feeList,
    devMajorityOf: (pid, devKeys) => devMajority({ proposalId: fromHex(pid), approvals: approvalsOf(pid), devKeys, verify: heldVerify }),
    payments,
    plannedPayments,
    cancelledOf,
    // `heldAtMs` (kanban #1279): when a peer says it first held the object (GET /funding-items' atMs) - a signal or an approval is kept as of the
    // earliest time any seat held it, never later than now
    // `from` the seat a pulled object came from (kanban #1607: a claim is kept per seat, and with `endTimeAt` never moves this seat's own time)
    async add(kind, hex, { heldAtMs = null, from = null } = {}) {
      const r = (() => { try { return read(kind, String(hex || '').toLowerCase()); } catch (e) { return { ok: false, why: e.message }; } })();
      if (!r.ok) return { ok: false, status: 400, why: r.why };
      const id = toHex(r.id);
      const claimed = Number.isFinite(Number(heldAtMs)) && heldAtMs !== null ? Math.min(now(), Number(heldAtMs)) : now();
      const atMs = claimsOnly ? now() : claimed;
      const claim = () => { if (claimsOnly && heldAtMs !== null && (kind === 'signal' || kind === 'fee-approval')) {
        // A CLAIM IS ONE SEAT'S, BY ITS CENSUS KEY (kanban #4122, audit #4086): it was keyed by the URL it was pulled from, so a seat that announced a new
        // address between decide passes (each pass pulls again while a seat is missing, up to PULL_WAIT_MS) was one more early holder per address - B grew
        // past 2 L and a late signal counted at the seat it chose. `seatKeyOf(url)` names the census key whose advert or announced address the URL is;
        // a URL it names no key for (a configured peer, an owner's source) is kept by its URL as before
        let key = null; try { key = typeof seatKeyOf === 'function' && from ? seatKeyOf(String(from)) : null; } catch { key = null; }
        const seat = String(key || from || '').slice(0, 512);
        db.prepare('INSERT INTO funding_held_claims (id, seat, at_ms) VALUES (?, ?, ?) ON CONFLICT (id, seat) DO UPDATE SET at_ms = MIN(at_ms, excluded.at_ms)').run(id, seat, claimed);
      } };
      if (db.prepare('SELECT 1 FROM funding_items WHERE id = ?').get(id)) {
        if ((kind === 'signal' || kind === 'fee-approval') && heldAtMs !== null) {
          if (claimsOnly) claim();
          else db.prepare('UPDATE funding_items SET at_ms = ? WHERE id = ? AND at_ms > ?').run(atMs, id, atMs);
        }
        return { ok: true, fresh: false, id };
      }
      // AT MOST FUNDING_UNSIGNALED_MAX PROPOSALS OF A KIND NO BONDED NODE HAS SIGNALLED (kanban #2722, #1489 r5-census-12): anyone may author one
      // (ruled 2026-10-17) and keys are free - one stranger signing each with a fresh key had all 2000 kept, forwarded to every seat and
      // re-verified on every list. Past the bound a new one is refused (429, never forwarded) until a kept one is signalled.
      if (kind === 'proposal' || kind === 'fee' || kind === 'leaderboard') {
        const waiting = db.prepare("SELECT COUNT(*) AS n FROM funding_items p WHERE p.kind = ? AND NOT EXISTS (SELECT 1 FROM funding_items s WHERE s.kind = 'signal' AND s.proposal = p.id)").get(kind).n;
        if (waiting >= FUNDING_UNSIGNALED_MAX) return { ok: false, status: 429, why: `this seat holds ${FUNDING_UNSIGNALED_MAX} ${kind} proposals no node has signalled yet: try again once one is` };
      }
      // kanban #4741: comments bounded per author and proposal, and per proposal whatever the keys (the author at its fixed place in the signed bytes)
      if (kind === 'comment') {
        const pidHex = toHex(r.obj.proposalId);
        const mine = db.prepare("SELECT COUNT(*) AS n FROM funding_items WHERE kind = 'comment' AND proposal = ? AND substr(hex, 135, 64) = ?").get(pidHex, toHex(r.obj.author)).n;
        if (mine >= FUNDING_COMMENTS_PER_AUTHOR_MAX) return { ok: false, status: 429, why: `this seat keeps at most ${FUNDING_COMMENTS_PER_AUTHOR_MAX} comments of one author on one proposal` };
        const all = db.prepare("SELECT COUNT(*) AS n FROM funding_items WHERE kind = 'comment' AND proposal = ?").get(pidHex).n;
        if (all >= FUNDING_COMMENTS_PER_PROPOSAL_MAX) return { ok: false, status: 429, why: `this seat keeps at most ${FUNDING_COMMENTS_PER_PROPOSAL_MAX} comments on one proposal` };
      }
      const height = await Promise.resolve(tip()).catch(() => null);
      // A PLAYER'S NAME (PIP, player-name.js): the newest per player is kept, the one it replaces dropped; one dated
      // more than the skew ahead of this seat's clock is refused, so nobody pins a name by dating it in the future
      if (kind === 'name') {
        if (r.obj.atMs > BigInt(now() + PLAYER_NAME_SKEW_MS)) return { ok: false, status: 422, why: 'that name is dated ahead of this seat\'s clock' };
        const key = 'name:' + toHex(r.obj.player);
        const held = db.prepare("SELECT id, hex FROM funding_items WHERE kind = 'name' AND proposal = ?").get(key);
        // kanban #4741: identity keys are free - a new player's name is taken at most FUNDING_NEW_NAMES_PER_HOUR times an hour
        if (!held) {
          const recent = db.prepare("SELECT COUNT(*) AS n FROM funding_items WHERE kind = 'name' AND at_ms > ?").get(now() - 3600_000).n;
          if (recent >= FUNDING_NEW_NAMES_PER_HOUR) return { ok: false, status: 429, why: `this seat takes at most ${FUNDING_NEW_NAMES_PER_HOUR} new players' names an hour: try again later` };
        }
        if (held) {
          const h = read('name', held.hex);
          const keep = newerPlayerName(h.ok ? { ...h, idHex: held.id } : null, { ...r, idHex: id });
          if (keep.idHex !== id) return { ok: true, fresh: false, id, why: 'this seat keeps a newer name of that player' };
          db.prepare('DELETE FROM funding_items WHERE id = ?').run(held.id);
        }
        db.prepare('INSERT OR IGNORE INTO funding_items (id, kind, proposal, hex, at_ms) VALUES (?, ?, ?, ?, ?)').run(id, kind, key, String(hex).toLowerCase(), now());
        rememberGood(r.signature, r.id, r.obj.player);   // kanban #4741: checked here, not again on every names()
        return { ok: true, fresh: true, id, player: toHex(r.obj.player) };
      }
      let proposal;
      // A FEE PROPOSAL: anyone may propose; refused at submission when the whole set it makes from the fees in force at
      // its activation breaks a limit or a sum, or applies before its vote can be decided
      if (kind === 'fee') {
        const st = feeProposalStands(r.obj, { current: feesAt(r.obj.activationHeight - 1), schedule });
        if (!st.ok) return { ok: false, status: 422, why: st.why };
        if (Number.isInteger(height) && r.obj.publishedHeight > height + 1) return { ok: false, status: 422, why: `published at ${r.obj.publishedHeight}, and this seat's chain is at ${height}` };
        db.prepare('INSERT OR IGNORE INTO funding_items (id, kind, proposal, hex, at_ms) VALUES (?, ?, ?, ?, ?)').run(id, kind, id, String(hex).toLowerCase(), now());
        return { ok: true, fresh: true, id, proposal: id };
      }
      // A LEADERBOARD PAYOUT REQUEST: anyone may ask; kept as a proposal, voted from its publication
      if (kind === 'leaderboard') {
        if (Number.isInteger(height) && r.obj.publishedHeight > height + 1) return { ok: false, status: 422, why: `published at ${r.obj.publishedHeight}, and this seat's chain is at ${height}` };
        const vp = leaderboardVotePeriod({ proposal: r.obj, schedule });
        if (r.obj.paymentHeight < vp.decidableAt) return { ok: false, status: 422, why: `the payment height ${r.obj.paymentHeight} comes before its vote is decided (${vp.decidableAt})` };
        db.prepare('INSERT OR IGNORE INTO funding_items (id, kind, proposal, hex, at_ms) VALUES (?, ?, ?, ?, ?)').run(id, kind, id, String(hex).toLowerCase(), now());
        return { ok: true, fresh: true, id, proposal: id };
      }
      // A PROTOCOL DEVELOPER'S ANSWER: to a fee proposal this seat holds; a "no" of a developer stands over its "yes" (devMajority)
      // kanban #3586: ONLY A PROTOCOL DEVELOPER'S, of the proposal's network (devKeysOf): the signer was any key, so a stranger's
      // fresh keys were kept without bound and handed on to every seat. With the dev key checked, at most two are kept per (proposal,
      // developer) - its yes and its no, the whole payload being the id - so a proposal holds at most twice its network's developers.
      // When this seat cannot read the keys yet it refuses (503), and keeps nothing it cannot tell is a developer's: a pull before the
      // decision (decideFees reads the keys first) or the developer's next post brings it in.
      if (kind === 'fee-approval') {
        proposal = toHex(r.obj.proposalId);
        const fee = db.prepare("SELECT hex FROM funding_items WHERE kind = 'fee' AND id = ?").get(proposal);
        if (!fee) return { ok: false, status: 404, why: 'this seat holds no such fee proposal: send the proposal first' };
        const f = readSignedFunding('fee', fromHex(fee.hex), heldVerify);
        if (!f.ok) return { ok: false, status: 404, why: 'this seat holds no such fee proposal: send the proposal first' };
        const keys = await devKeysFor(toHex(f.obj.networkId));
        if (keys === null) return { ok: false, status: 503, why: 'this seat has not read the protocol developers\' keys of that network yet: try again later' };
        if (Array.isArray(keys) && !keys.some((k) => String(k).toLowerCase() === toHex(r.obj.dev))) {
          return { ok: false, status: 422, why: 'a fee approval is given by one of the network\'s protocol developers, and that key is none of theirs' };
        }
        db.prepare('INSERT OR IGNORE INTO funding_items (id, kind, proposal, hex, at_ms) VALUES (?, ?, ?, ?, ?)').run(id, kind, proposal, String(hex).toLowerCase(), atMs);
        rememberGood(r.signature, r.id, r.obj.dev);
        claim();
        return { ok: true, fresh: true, id, proposal };
      }
      if (kind === 'proposal') {
        // ANYONE MAY PROPOSE (2026-10-17: "Anyone can do a proposal to pay out, doesn't have to be the dev"): the
        // author is any key that signs it; only the nodes' signal and the bonded capital's vote decide whether it is paid
        proposal = id;
        if (Number.isInteger(height) && r.obj.publishedHeight > height + 1) return { ok: false, status: 422, why: `published at ${r.obj.publishedHeight}, and this seat's chain is at ${height}` };
      } else {
        proposal = toHex(r.obj.proposalId);
        if (!db.prepare("SELECT 1 FROM funding_items WHERE kind IN ('proposal', 'fee', 'leaderboard') AND id = ?").get(proposal)) return { ok: false, status: 404, why: 'this seat holds no such proposal: send the proposal first' };
        if (Number.isInteger(height) && r.obj.atHeight > height + 1) return { ok: false, status: 422, why: `dated ${r.obj.atHeight}, and this seat's chain is at ${height}` };
        if (kind === 'signal') {
          const bonded = isBonded(toHex(r.obj.node));
          if (bonded === false) return { ok: false, status: 422, why: 'a signal is given by a bonded node' };
        }
      }
      db.prepare('INSERT OR IGNORE INTO funding_items (id, kind, proposal, hex, at_ms) VALUES (?, ?, ?, ?, ?)').run(id, kind, proposal, String(hex).toLowerCase(), kind === 'signal' ? atMs : now());
      if (kind === 'comment') rememberGood(r.signature, r.id, r.obj.author);   // kanban #4741: checked here, not again on every list()
      claim();
      return { ok: true, fresh: true, id, proposal };
    },
    list(height = null) {
      return rows('proposal').map((row) => {
        const p = read('proposal', row.hex); if (!p.ok) return null;
        const o = p.obj;
        const comments = db.prepare("SELECT hex FROM funding_items WHERE kind = 'comment' AND proposal = ? ORDER BY at_ms, id").all(row.id)
          .map((c) => ({ c: readSignedFunding('comment', fromHex(c.hex), heldVerify), hex: c.hex }))   // kanban #4741: each checked once.filter((x) => x.c.ok)
          // each comment's signed hex beside it (kanban #2138, #2203, #2294): the page checks a comment itself, never one seat's JSON
          .map(({ c, hex }) => ({ id: toHex(c.id), parent: toHex(c.obj.parentId), author: toHex(c.obj.author), atHeight: c.obj.atHeight, text: c.obj.text, hex }));
        const signals = signalsOf(row.id);
        const decided = outcomeOf(row.id);
        const st = decided || signalOutcome({ proposal: o, signals, active: null, tip: height, schedule });
        return { id: row.id, network: toHex(o.networkId), author: toHex(o.author), publishedHeight: o.publishedHeight, amountSats: String(o.amountSats),
          lnurl: o.lnurl, purpose: o.purpose, signal: st, vote: voteView(row.id, o, st), cancelled: cancelledOf(row.id), signals, comments, hex: row.hex };
      }).filter(Boolean).sort((a, b) => b.publishedHeight - a.publishedHeight);
    },
    /** Every player's newest name this seat holds (PIP): the player's identity key, the name ('' = its generated one), when, the hex. */
    names() {
      return db.prepare("SELECT hex FROM funding_items WHERE kind = 'name' ORDER BY at_ms, id").all().map((x) => ({ x, r: readSignedFunding('name', fromHex(x.hex), heldVerify) })).filter(({ r }) => r.ok)
        .map(({ x, r }) => ({ player: toHex(r.obj.player), name: r.obj.name, atMs: String(r.obj.atMs), network: toHex(r.obj.networkId), hex: x.hex }));
    },
    /** The objects of one proposal as hex - what another seat is handed to hold it too. */
    hexOf(pid) { return db.prepare('SELECT kind, hex FROM funding_items WHERE proposal = ? ORDER BY at_ms').all(String(pid).toLowerCase()); },
    async decide() {
      const height = await Promise.resolve(tip()).catch(() => null);
      if (!Number.isInteger(height)) return [];
      const done = [];
      await chainReorgs();
      for (const row of votedRows()) {
        if (row.kind === 'leaderboard') continue;            // no signal period
        if (outcomeOf(row.id)) continue;
        const p = read(row.kind, row.hex); if (!p.ok) continue;
        const end = p.obj.publishedHeight + schedule.signal;
        if (height < end) continue;
        // FROM FEE_SIGNAL_CHAIN_HEIGHT A FEE PROPOSAL'S SIGNAL IS READ FROM THE CHAIN (kanban #1283): the off-chain records count for nothing
        if (row.kind === 'fee' && chainMode(p.obj)) {
          const out = await chainSignal(row.id, p.obj, height, end);
          if (out) { db.prepare('INSERT OR IGNORE INTO funding_outcomes (proposal, outcome, decided_ms) VALUES (?, ?, ?)').run(row.id, JSON.stringify(out), now());
            log(`[fees] ${row.id.slice(0, 16)}: signal on chain ${out.state} - ${out.supporters} of ${out.active} bonds (${out.pct} %)`); done.push({ id: row.id, ...out }); }
          continue;
        }
        // THE SIGNAL DECIDED AFTER A PULL, ON WHAT SOME SEAT HELD BEFORE THE END (kanban #1279, RULED #1277 A, the interim until signals are read from
        // the chain; audit 4 #1257 seats-4): each seat decided at the period's end from its own rows, so a signal posted to three seats just before the
        // end passed there and failed elsewhere - two fee sets from activation. When this seat first saw the end is kept; it decides once the end is
        // `decideDepth` deep, after asking the seats it reaches, and counts a signal only when some seat held it before then
        db.prepare('INSERT OR IGNORE INTO funding_signal_ends (proposal, seen_ms) VALUES (?, ?)').run(row.id, now());
        if (height < end + Math.max(1, Number(schedule.decideDepth) || 1) - 1) continue;
        // kanban #2488: the seats that did not answer this pull (server.js pull sets `missing`; a pull that throws missed every seat)
        let unanswered = [];
        if (typeof pull === 'function') {
          let got = []; try { got = await pull(row.id); } catch { got = []; unanswered = ['*']; }
          if (got && Array.isArray(got.missing)) unanswered = got.missing.map(String);
          let took = 0; for (const it of Array.isArray(got) ? got : []) { try { const x = await book.add(it.kind, it.hex, { heldAtMs: it.atMs === undefined ? null : Number(it.atMs), from: it.seat ?? null }); if (x && x.ok && x.fresh) took++; } catch { /* the next */ } }
          if (took) log(`[funding] ${row.id.slice(0, 16)}: ${took} signal(s) or approval(s) pulled from the peers before deciding the signal`);
        }
        // ONE CUTOFF FOR EVERY SEAT (audit 5, kanban #1410): the end was "when this seat first saw it" - a seat restarting or catching up hours later counted
        // every signal held before then, a live seat did not, and one period had two outcomes. With `endTimeAt(height)` (the end block's header time, the
        // same on every seat that holds that chain) a signal counts when some seat held it by the time the end block was made; without it, as before
        let endSeen = db.prepare('SELECT seen_ms FROM funding_signal_ends WHERE proposal = ?').get(row.id).seen_ms;
        if (typeof endTimeAt === 'function') {
          let t = null; try { t = Number(await endTimeAt(end)); } catch { t = null; }
          if (!Number.isFinite(t) || t <= 0) { log(`[funding] ${row.id.slice(0, 16)}: the signal ended at ${end}, that block's time not read yet`); continue; }
          // A HEADER TIME AHEAD OF THIS SEAT'S CLOCK (audit 6 re-check N5, kanban #1426): a miner may date a block up to 2 h ahead; deciding before that
          // moment, a seat missed signals other seats still counted until it - two outcomes again. It decides once its own clock has passed it
          if (t > now()) { log(`[funding] ${row.id.slice(0, 16)}: the end block is dated ${Math.round((t - now()) / 1000)} s ahead of this seat's clock: decided after it`); continue; }
          endSeen = t;
          // A SEAT MISSING FROM THE PULL (kanban #2488, a44 refute 8 s2-3): the outcome is written once, so one seat that did not answer (restarting, or
          // withholding) must not decide it - the pull is asked again next pass, until every seat answered or PULL_WAIT_MS past the end block's time
          if (unanswered.length && now() < t + PULL_WAIT_MS) { log(`[funding] ${row.id.slice(0, 16)}: ${unanswered.length} seat(s) did not answer the pull: decided once they do, or ${Math.round((t + PULL_WAIT_MS - now()) / 60000)} min from now`); continue; }
        }
        const a = await activeAt(end).catch((e) => ({ ok: false, why: e.message }));
        if (!a || !a.ok) { log(`[funding] ${row.id.slice(0, 16)}: the signal ended at ${end}, its active nodes not read yet: ${a ? a.why : '?'}`); continue; }
        const census = Array.isArray(a.nodes) ? a.nodes.length : 0;   // kanban #2131: the claim quorum is a third of the active nodes, before the seasoned filter
        // THE SIGNAL RULE: only nodes with a bond 3 months old count, among the active and among the signals
        if (typeof seasonedNodes === 'function') {
          const seasoned = await Promise.resolve(seasonedNodes(toHex(p.obj.networkId), p.obj.publishedHeight, end)).catch(() => null);
          if (!Array.isArray(seasoned)) { log(`[funding] ${row.id.slice(0, 16)}: the seasoned bonds at ${end} not read yet`); continue; }
          const s = new Set(seasoned.map((k) => String(k).toLowerCase()));
          a.nodes = a.nodes.filter((k) => s.has(String(k).toLowerCase()));
        }
        const out = { ...signalOutcome({ proposal: p.obj, signals: signalsOf(row.id, endSeen, census), active: a.nodes, tip: height, schedule }), activeFrom: a.fromHeight ?? null, activeTo: end };
        db.prepare('INSERT OR IGNORE INTO funding_outcomes (proposal, outcome, decided_ms) VALUES (?, ?, ?)').run(row.id, JSON.stringify(out), now());
        log(`[funding] ${row.id.slice(0, 16)}: signal ${out.state} - ${out.supporters} of ${out.active} active nodes (${out.pct} %, ${out.needed} needed)`);
        done.push({ id: row.id, ...out });
      }
      return done;
    },
    /** The signals and fee approvals this seat holds for a proposal, as signed (GET /funding-items, a peer's pull before it decides; kanban #1231). */
    itemsOf(pid) {
      return db.prepare("SELECT kind, hex, at_ms FROM funding_items WHERE kind IN ('signal', 'fee-approval') AND proposal = ? ORDER BY id").all(String(pid).toLowerCase())
        .map((r) => ({ kind: r.kind, hex: r.hex, atMs: String(r.at_ms) }));   // when this seat first held it (kanban #1279)
    },
    /** IS THIS FUNDING / FEE / LEADERBOARD PROPOSAL VOTED BOUND (feedback #031, kanban #2580)? true / false for one held, null otherwise */
    boundOf(id) {
      const row = db.prepare("SELECT kind, hex FROM funding_items WHERE id = ? AND kind IN ('proposal', 'fee', 'leaderboard')").get(String(id));
      if (!row) return null;
      const r = read(row.kind, row.hex);
      return r.ok ? boundFor(r.obj, row.kind) : null;
    },
  };
  return book;
}
