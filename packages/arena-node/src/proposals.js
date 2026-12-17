// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE PROPOSALS A SEAT KEEPS AND SERVES (spec §27A.7.2-3): a vote carries only proposal_id[0:8] (ballot.js), so a voter
// needs the full proposal from somewhere - the seats. A proposal is taken only when it stands on its face (proposalStands: signed by
// its proposer, activation after cooldown, deposit within the cap) and its deposit is on this seat's chain (depositOf, RULED option
// A): the proposer names the block its deposit_txid confirmed in, and the seat reads the transaction from that block itself.
//
//   POST /proposal   { proposal: hex of body || signature, blockHash: hex }   -> 201 { id, publishedAt, votingFrom, ... } or 422 why
//   GET  /proposals                                                            -> { proposals: [...] }, newest publication first
//
// A REPEAL (§27A.7.6) is read against the history live AT THE PROPOSAL'S PUBLICATION HEIGHT (`historyFor(net, height)`, the
// tally's - ballot-tally.js): the same answer at every seat, whenever it is asked. Until this seat has decided every proposal
// that activates at or before that height, it cannot know that history, and says so (503) rather than guess a schedule.
// ITS STATE, ONE ENUM AND ONE TRANSITION FUNCTION (kanban #1152): COUNTING (kept, in review or voting, or counted again) -> PASSED |
// FAILED (the outcome, written once at its depth, ballot-tally.js) -> COUNTING again only when the chain it was counted on changed
// below its anchor (a hash that differs, never an RPC error); and ORPHANED when its publication block left this seat's chain:
// kept with its bytes and its old outcome, never deleted, and COUNTING again when that block is back or the proposal is posted
// again from a new block. Each move is a compare-and-set on the state it leaves, and is written to the store BEFORE this
// seat's memory takes it: a write that fails leaves the proposal where it was.
import { bondWeightedMedian } from '../../arena-protocol/src/census-median.js';
// A PROPOSED SOURCE'S EXAMPLE (kanban #921): the list without one does not stand on any seat (hostListProblem). Each seat also reads the example of every host the
// proposal adds and keeps what it saw (`example`), for the voters to see. It does not refuse on that read: a seat keeps what stands on its face, or a page that
// answers one seat and not another would give the seats different lists. A new socket's init code is another matter: its check gives every seat the same answer, so code that fails stands nowhere.
import { CLASS, addedHosts, decodeConfigProposalBody, proposalId, proposalStands, SCHEDULES, REPEAL_SCHEDULES, encodeConfigProposalBody, configHashOf, proposalBodyId, underDepthRule } from '../../arena-protocol/src/ballot.js';
import { depositOf } from '../../arena-protocol/src/ballot-chain.js';
import { checkMarketCode, decodeSourceList } from '../../arena-protocol/src/market-check.js';
import { toHex, fromHex, taggedHash } from '../../arena-protocol/src/hash.js';

/**
 * `confirmedTx(txidHex, blockHashHex)` -> { raw: Uint8Array, height } or null: the transaction from that block of this seat's
 * chain, and the block's height (main.js: getrawtransaction with the block hash, which needs no txindex). `recipientsFor(networkIdHex,
 * height)` -> the network's donation set in force at that height (its recipients), or null; `lowestBondMinSatsFor(networkIdHex)` -> BigInt; `verify(sig, msg, pubkey)`; `store`:
 * { read() -> [], write(list) }. `scheduleFor(net)` / `repealScheduleFor(net)`: the network's schedules (regtest's short ones);
 * `historyFor(net, height)` -> the live history at that height ([{ config }], liveConfig's), or null while it cannot be known yet;
 * none given: no proposal is read as a repeal (the first slice's behaviour). `exampleCheck(entry)` -> { ok, value, why }: the read of a new source's example.
 * `depthHeightFor(net)` -> the network's BALLOT_DEPTH_HEIGHT (kanban #1196; none given: 0, every proposal under the rule) and
 * `minDecideDepthFor(net)` -> the depth its seats decide at (none given: the schedule's, ballot.js minDecideDepthOf).
 * `depthVersionAt(net, height)` -> (async) the protocol version in force at that height, null when none is, undefined while the census there
 * cannot be read yet; `depthVersionHeld(net, height)` the same, read only from what is already held (sync). A proposal published below the
 * network's BALLOT_DEPTH_HEIGHT is under the #1196 rule when 42 is in force at its publication (ruling #5242 Q1); none given: the height alone.
 * `censusAt(networkIdHex, height)` -> [{ pubkey }] or
 * null: the bonds active at that height (the tally's census, ballot-tally.js); given, a proposer outside it is refused (kanban #1489).
 * `tipHeight()` -> this seat's tip (or set later by the tally, `useTip`); given, a proposal first posted once its voting has begun is
 * refused (kanban #1608) - unless it is an ORPHANED record this seat holds, posted again from a new block (kanban #2135, #2197).
 * `blockHashAt(height)` -> this seat's block hash at that height, null above the tip (throws: no answer): given (here, or to
 * recheck by the tally), a kept record's proposer is judged only on the branch its publication block is on (kanban #2032).
 * `bindHeightFor(net)` -> the network's BALLOT_BIND_HEIGHT (ballot.js; none given: never bound, the old reading): a proposal whose
 * deposit confirmed at or above it is BOUND (ruled 2026-11-12, kanban #2125 / #2012) - its deposit must commit to its proposer
 * and bytes (ballot-chain.js depositOf), it is taken at any time (the commitment, not this seat's tip, fixes it before its voting),
 * and the tally reads its votes by seq (`bound(record)`).
 */
/**
 * A SIGHTING (kanban #2432, decided 2026-11-14 "a text counts only if a seat majority held it before voting ended"): "the seat with node
 * key K held proposal `id` at its tip `at`" - signed by K, checked by anyone. `seenSigner` { pubkey, sign(msg) -> sig }: this seat's
 * node key (server.js: round.identity), which signs its own sighting of each proposal it takes before its voting ends.
 */
export const SEEN_TAG = 'arena/proposal-seen/v1';
/** How many entries of a peer's sightings list one pull reads (kanban #3040): far above any census, and every key checked once. */
export const SIGHTINGS_READ_MOST = 4096;
export const seenMessage = (idHex, at) => taggedHash(SEEN_TAG, Uint8Array.from([...fromHex(String(idHex).toLowerCase()),
  at & 0xff, (at >>> 8) & 0xff, (at >>> 16) & 0xff, (at >>> 24) & 0xff]));
const xOnlyHex = (k) => { const h = typeof k === 'string' ? k.toLowerCase() : k ? toHex(Uint8Array.from(k)) : ''; return h.length === 66 ? h.slice(2) : h; };
/** KEPT LATE (kanban #2432): first held here once its voting had ended, and not yet seen in time by a census majority - not counted. */
export const isLate = (r) => !!(r && r.late && !(r.late.agreed && r.late.agreed.rule === 'census-weight'));
export const PROPOSAL_STATE = Object.freeze({ COUNTING: 'COUNTING', PASSED: 'PASSED', FAILED: 'FAILED', ORPHANED: 'ORPHANED' });
const S = PROPOSAL_STATE;
/** The only moves there are: anything else is refused. */
const MOVES = Object.freeze({ [S.COUNTING]: [S.PASSED, S.FAILED, S.ORPHANED], [S.PASSED]: [S.COUNTING, S.ORPHANED], [S.FAILED]: [S.COUNTING, S.ORPHANED],
  [S.ORPHANED]: [S.COUNTING] });
/** A kept record's state - a record written before kanban #1152 carries none, and reads as its `decided` says. */
export const stateOf = (r) => (r && S[r.state] ? r.state : r && r.orphaned ? S.ORPHANED : r && r.decided ? (r.decided.passed ? S.PASSED : S.FAILED) : S.COUNTING);

export function createProposals({ confirmedTx, recipientsFor, lowestBondMinSatsFor, verify, store, schedule = SCHEDULES.mainnet, scheduleFor = null,
  repealSchedule = REPEAL_SCHEDULES.mainnet, repealScheduleFor = null, historyFor = null, exampleCheck = null, depthHeightFor = null, minDecideDepthFor = null, depthVersionAt = null, depthVersionHeld = null, censusAt = null, tipHeight = null, bindHeightFor = null, keyHeightFor = null, blockHashAt = null,
  seenSigner = null, blockHeightOf = null, censusNow = null }) {
  let tipOf = typeof tipHeight === 'function' ? tipHeight : null;
  /** BOUND: deposited at or above its network's BALLOT_BIND_HEIGHT (kanban #2125); below it, or with no gate given, the old reading. */
  const isBound = (net, height) => {
    if (typeof bindHeightFor !== 'function') return false;
    const gate = Number(bindHeightFor(net));
    return Number.isFinite(gate) && Number.isInteger(height) && height >= gate;
  };
  /** KEYED: published at or above its network's BALLOT_KEY_HEIGHT (kanban #2671) - its votes name their bond; no gate given, never. */
  const isKeyed = (net, height) => {
    if (typeof keyHeightFor !== 'function') return false;
    const gate = Number(keyHeightFor(net));
    return Number.isFinite(gate) && Number.isInteger(height) && height >= gate;
  };
  const held = new Map((store && store.read ? store.read() || [] : []).map((x) => [x.id, { ...x, state: stateOf(x) }]));
  // EVERY KEPT RECORD IS HELD TO THE CENSUS AGAIN ON LOAD (kanban #1670, after #1489): a record a seat kept on a build without the
  // proposer check (a never-bonded key, a 1-sat deposit) would otherwise stay COUNTING - served and tallied - or PASSED after the
  // upgrade. Nothing in a stored record proves its proposer was checked (a field saying so is the store's word, not the chain's),
  // so with `censusAt` given each one is UNCHECKED until `recheck` reads the census at its publication height: meanwhile it reads
  // as ORPHANED in this seat's memory (counted for nothing, not restorable, its outcome not live) while the store keeps the
  // record as it was. Bonded: it is back exactly as it was kept (a PASSED one keeps its outcome, nothing is counted again).
  // Not bonded: it is written ORPHANED with `unbonded` - kept with its bytes, never deleted, never restored from that block.
  const unchecked = new Map();              // id -> the record as stored, while its proposer is not checked yet
  const xOnly = (k) => { const h = typeof k === 'string' ? k.toLowerCase() : k ? toHex(Uint8Array.from(k)) : ''; return h.length === 66 ? h.slice(2) : h; };
  const asOrphan = (r, why, extra = {}) => {
    const { decided, orphaned, ...rest } = r;
    const was = stateOf(r) === S.ORPHANED && orphaned ? orphaned.was : stateOf(r);
    const outcome = decided || (orphaned && orphaned.outcome) || null;
    return { ...rest, state: S.ORPHANED, orphaned: { at: orphaned ? orphaned.at : null, why, was, ...(outcome ? { outcome } : {}), ...extra } };
  };
  // A DECIDED OUTCOME STAYS LIVE UNTIL THE CENSUS SHOWS ITS PROPOSER UNBONDED (kanban #1865, after #1670): a PASSED / FAILED record
  // is NOT hidden while its census is unreadable - a bitcoind warming up, main.js's 60 s hold after a failed block read, an old
  // height whose census takes minutes to derive. Hiding it rolled an activated config back to genesis on an ordinary restart:
  // GET /config named the old hash, rounds were created and served under the superseded config. Such a record is held as
  // stored and waits in `decidedUnchecked`; recheck orphans it (unbonded) only when the census it reads positively leaves its
  // proposer out. An open (COUNTING) or ORPHANED record is not live anyway, so it waits hidden as before - nothing is counted
  // for it until its proposer is checked.
  const decidedUnchecked = new Set();       // ids of PASSED / FAILED records held as stored while their proposer is not checked yet
  const uncheckedWhy = 'kept before this start: its proposer is checked against the census first (kanban #1670)';
  if (typeof censusAt === 'function') {
    for (const [id, r] of held) {
      if (stateOf(r) === S.PASSED || stateOf(r) === S.FAILED) { decidedUnchecked.add(id); continue; }
      unchecked.set(id, r);
      held.set(id, asOrphan(r, uncheckedWhy, { unchecked: true }));
    }
  }
  /**
   * WRITTEN FIRST: the store takes `next` (or throws), and only then this seat's memory. A record not checked yet is written as it was stored.
   * A decided record not checked yet that leaves its outcome (a reorg: undecided or orphaned, kanban #1865) is written as it
   * moves but waits for its proposer check hidden, like a record loaded open: nothing is counted or restored for it unchecked.
   */
  const commit = (next) => {
    if (store && store.write) store.write([...held.values()].filter((x) => x.id !== next.id).map((x) => unchecked.get(x.id) || x).concat([next]));
    unchecked.delete(next.id);
    if (decidedUnchecked.has(next.id) && stateOf(next) !== S.PASSED && stateOf(next) !== S.FAILED) {
      decidedUnchecked.delete(next.id);
      unchecked.set(next.id, next);
      held.set(next.id, asOrphan(next, uncheckedWhy, { unchecked: true }));
      return;
    }
    held.set(next.id, next);
  };
  /**
   * THE ONE TRANSITION: `id` from state `from` to state `to` - false when it is not in `from` (compare-and-set), the move is not
   * one there is, or the store did not take it. `outcome` (to PASSED / FAILED: the tally, its `passed` agreeing with `to`),
   * `record` (ORPHANED -> COUNTING from a new block: the record add() checked), `at` (the tip), `why`.
   */
  function transition(id, from, to, { outcome = null, record = null, at = null, why = '' } = {}) {
    const had = held.get(id);
    if (!had || stateOf(had) !== from || !MOVES[from] || !MOVES[from].includes(to)) return false;
    // NOT CHECKED, OR NOT BONDED (kanban #1670): only add() - which checks the census - takes it back to COUNTING (`record`)
    if (from === S.ORPHANED && !record && had.orphaned && (had.orphaned.unchecked || had.orphaned.unbonded)) return false;
    let next;
    if (to === S.PASSED || to === S.FAILED) {
      if (!outcome || outcome.passed !== (to === S.PASSED)) return false;
      next = { ...had, state: to, decided: outcome };
    } else if (to === S.ORPHANED) {
      // kanban #1635: an outcome a recount held in force (undecided.outcome) is not carried on - an orphan is counted for nothing
      const { decided, undecided, ...rest } = had;
      const u = undecided ? (({ outcome: _o, ...x }) => x)(undecided) : null;
      next = { ...rest, ...(u ? { undecided: u } : {}), state: S.ORPHANED, orphaned: { at, why, was: from, ...(decided ? { outcome: decided } : {}) } };
    } else if (from === S.ORPHANED) {
      const { orphaned, ...rest } = record ? { ...record, orphaned: had.orphaned } : had;
      next = { ...rest, state: S.COUNTING, restored: { at, why, was: orphaned ? orphaned.was : null } };
    } else {
      const { decided, ...rest } = had;
      // kanban #1635: the replaced outcome is kept with the record, so ballot-tally.js holds it in force through a restart mid-recount
      next = { ...rest, state: S.COUNTING, undecided: { at: decided ? decided.decidedAt : null, was: from, why, ...(decided ? { outcome: decided } : {}) } };
    }
    try { commit(next); } catch { return false; }
    return true;
  }
  // ONE DEPOSIT, ONE PROPOSAL (kanban #1489, 27A.7.2 "a fixed price"): the deposit_txid a kept proposal names backs no other -
  // a proposal naming a deposit another kept one (in any state, orphaned too) already names is refused at the door, so the first
  // kept stays. A record kept before #1489 carries no depositTxid: it is read off its own bytes.
  const depositTxidOf = (r) => {
    if (r && typeof r.depositTxid === 'string') return r.depositTxid;
    try { const b = fromHex(String(r.proposal)); return toHex(decodeConfigProposalBody(b.subarray(0, b.length - 64)).depositTxid); } catch { return null; }
  };
  // A DEPOSIT ITS OWN PROPOSER SIGNED TWICE (kanban #1840): the first-kept rule above decided by ARRIVAL ORDER, so two proposals of
  // one proposer over one deposit (a resend with an edit, or both posted at once) reaching two seats in different orders left seat 1
  // counting A and seat 2 counting B, each refusing the other's in the peer pull for good - different configs live. Now such a
  // competitor is KEPT (and pulled) like any proposal, up to SAME_DEPOSIT_KEPT per deposit, and a deposit that backs more than
  // one kept proposal backs NONE: every one of them is void (counts(): not tallied, not live, phase 'void'). Contested is monotonic
  // and read from the set alone, so every seat that holds two of them answers the same. Another proposer naming a kept deposit
  // is still refused by name (the deposit is not his).
  const SAME_DEPOSIT_KEPT = 8;
  const PROPOSAL_CONFIG_MAX = 4096;   // kanban #2723
  const backedBy = (depositHex, id, proposerHex = null) => [...held.values()].find((r) => r.id !== id && depositTxidOf(r) === depositHex
    && (proposerHex === null || String(r.proposer || '').toLowerCase() !== proposerHex)) || null;
  const sameDeposit = (depositHex, id) => [...held.values()].filter((r) => r.id !== id && depositTxidOf(r) === depositHex);
  // TWINS ARE ONE PROPOSAL (ruling #2591 (c), kanban #2607): a BOUND proposal's identity is its deposit's commitment (proposer key +
  // body hash). The same body re-signed on the same deposit - another proposal_id, since the id covers the signature - is the SAME
  // proposal: its deposit is not voided (#1840 stays for a DIFFERENT body on one deposit, and for unbound deposits, which commit to
  // nothing), votes under any twin id count for it (ballot-tally.js, protocol tally `twins`), and one twin stands for the group: the
  // one already decided (or holding an outcome through a recount), else one counting, else the lowest id. A twin taken after the
  // outcome reopens the count over every twin (kanban #2629, add): the outcome held in force until it is decided again.
  // The #2590 tip check for twins is gone.
  const bodyHexOf = (r) => { const h = String((r && r.proposal) || '').toLowerCase(); return h.length > 128 ? h.slice(0, -128) : null; };
  const boundRecord = (r) => !!r && isBound(r.networkId, Number(r.publishedAt));
  const rankOf = (r) => { const st = stateOf(r); return st === S.PASSED || st === S.FAILED ? 0 : st === S.COUNTING ? (r.undecided && r.undecided.outcome ? 1 : 2) : 3; };
  /** The group of a kept record: [record] alone, or every twin with it (same deposit, same body, bound) - null when its deposit is void. */
  const groupOf = (id) => {
    const r = held.get(id); if (!r) return null;
    const d = depositTxidOf(r); if (!d) return null;
    const others = sameDeposit(d, id);
    if (!others.length) return [r];
    const body = bodyHexOf(r);
    if (!boundRecord(r) || !body || others.some((o) => !boundRecord(o) || bodyHexOf(o) !== body)) return null;   // #1840: void
    return [r, ...others];
  };
  // A TWIN KEPT LATE IS NOT IN ITS GROUP'S COUNT (kanban #3871, audit census r20-3): a twin's id covers its signature, so votes under
  // it could sit in the voting blocks while only the proposer knew that id; posting the twin after the activation recounted the group
  // with those votes and rewrote the config live at heights already passed. A twin is held to the #2432 / #2700 rule by its own id:
  // until bonds holding more than half of the census weight signed that they held THAT twin before its voting ended, it neither
  // stands for its group nor are votes under its id counted, and taking it does not reopen a decided group (add, vouch)
  const counting = (g) => g.filter((r) => !isLate(r));
  const standsFor = (id) => {
    const g = groupOf(id); if (!g) return null;
    return g.slice().sort((a, b) => Number(isLate(a)) - Number(isLate(b)) || rankOf(a) - rankOf(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))[0].id;
  };
  /** COUNTED: the only kept proposal its deposit backs (kanban #1840), or the twin that stands for its group (#2607) - and not kept late (#2432). */
  const counts = (id) => standsFor(id) === id && !isLate(held.get(id));
  // ONE PROPOSAL, ONE SCHEDULE AT EVERY SEAT (kanban #1842): kept in the merge (kanban #1489, as in 1.9) as #1631's reschedule below,
  // which the tally asks for every kept proposal at the start of each pass.
  // THE CENSUS OF A KEPT RECORD'S OWN BRANCH (kanban #2032, after #1670 / #1865): a restart while a reorg has taken out its
  // publication block (and a fresh bond with it) read the census of ANOTHER branch, which left the proposer out - and the
  // record was written `unbonded` for good, never restored when its block came back. With a block reader the census is read
  // only while the block at its publication height IS its block (read before and after the census); otherwise it waits (null).
  // Without one, the census alone as before. Answers the census (`ownBranch` true when the branch was checked) or null.
  const OTHER_BRANCH = Object.freeze({ other: true });
  const confirmedUnbonded = new Set();      // ids of unbonded records whose census was read on their own block: settled for good
  const withoutUnbonded = (r) => {
    const { unbonded: _u, unchecked: _c, ...o } = r.orphaned || {};
    return { ...r, state: S.ORPHANED, orphaned: { ...o, why: 'its proposer is bonded on the branch of its publication block (kanban #2032)' } };
  };
  async function ownCensus(r, reader) {
    const own = reader && r.blockHash ? String(r.blockHash).toLowerCase() : null;
    // 'same' | 'other' (a hash that differs: evidence) | 'none' (above the tip, or no answer: no evidence either way)
    const onIt = async () => { try { const h = await reader(r.publishedAt); return !h ? 'none' : String(h).toLowerCase() === own ? 'same' : 'other'; } catch { return 'none'; } };
    if (own) { const w = await onIt(); if (w !== 'same') return w === 'other' ? OTHER_BRANCH : null; }
    let census = null;
    try { census = await censusAt(r.networkId, r.publishedAt); } catch { census = null; }
    if (!Array.isArray(census)) return null;
    if (own && (await onIt()) !== 'same') return null;                      // the branch moved while the census was read
    const out = census.slice(); out.ownBranch = !!own;
    return out;
  }
  // kanban #2792: the new (network, height) keys the POST /proposal pre-check may derive a census for, per minute
  const DOOR_CENSUS_KEYS = 4, DOOR_CENSUS_WINDOW_MS = 60000;
  // kanban #2840 (#1489 r25-census-1): a peer's listing pulled into add() is outside input too - one seat listing 256 junk records under fresh keys
  // at 256 heights made every honest seat's pull start 256 census derivations. The pull has a window of its own, the door's size, so it cannot
  // shut the door either; proposers bonded in the census held now pass both (#2831); the tally's own re-post (`own: true`) is not held to it.
  const windows = { door: { from: 0, keys: new Set() }, peer: { from: 0, keys: new Set() } };
  const doorCensusKey = (key, which = 'door') => {
    const now = Date.now();
    if (now - windows[which].from >= DOOR_CENSUS_WINDOW_MS) windows[which] = { from: now, keys: new Set() };
    const w = windows[which];
    if (w.keys.has(key)) return true;
    if (w.keys.size >= DOOR_CENSUS_KEYS) return false;
    w.keys.add(key);
    return true;
  };
  // kanban #3676 (#1489 r1-census-1, the gap #2831 left): a proposer bonded in the census held now was not held to any budget - one bonded
  // node posting (or listing at its GET /proposals) one signed proposal naming a different real block each time made every honest seat
  // derive a census per height it named, as many a minute as it posted. Now each bonded proposer has a window of its own, door and pull
  // apart, of BONDED_CENSUS_KEYS new (network, height) keys a minute: an honest proposer names one block, and strangers' posts still
  // never shut it out. The map is keyed by keys the current census names, so it is as large as that census at most.
  const BONDED_CENSUS_KEYS = 2;
  const bondedWindows = new Map();
  const bondedCensusKey = (proposerHex, key, which) => {
    const now = Date.now(), at = `${which}:${proposerHex}`;
    let w = bondedWindows.get(at);
    if (!w || now - w.from >= DOOR_CENSUS_WINDOW_MS) {
      if (bondedWindows.size >= 4096) for (const [k, v] of bondedWindows) if (now - v.from >= DOOR_CENSUS_WINDOW_MS) bondedWindows.delete(k);
      w = { from: now, keys: new Set() }; bondedWindows.set(at, w);
    }
    if (w.keys.has(key)) return true;
    if (w.keys.size >= BONDED_CENSUS_KEYS) return false;
    w.keys.add(key);
    return true;
  };
  // A BUDGET OF WHOLE-BLOCK READS PER PROPOSER (kanban #4314, audit #4138 q93-seat-census-2): #2670 and #3676 bound census reads, not block reads -
  // one bonded operator posting (or listing) proposals that name a large real block and a deposit not in it cost a whole-block read each (64
  // posts + one pull of 256: 320 reads). A (deposit, block) read that found nothing is not read again for BLOCK_MISS_MS, and each proposer has
  // BLOCK_READS_PER_PROPOSER reads a minute that find nothing, the door and each listing seat's pull counted apart (a read that finds its deposit
  // costs nothing); past them the door answers 503 (ask again), and the pull takes the record on a later pass. The tally's own re-post is not held to it.
  const BLOCK_MISS_MS = 120000, BLOCK_READS_PER_PROPOSER = 4, BLOCK_READ_WINDOW_MS = 60000;
  const blockMissed = new Map(), blockReadWindows = new Map();
  const blockReadAllowed = (proposerHex, which) => {
    const now = Date.now(), at = `${which}:${proposerHex}`;
    let w = blockReadWindows.get(at);
    if (!w || now - w.from >= BLOCK_READ_WINDOW_MS) {
      if (blockReadWindows.size >= 4096) for (const [k, v] of blockReadWindows) if (now - v.from >= BLOCK_READ_WINDOW_MS) blockReadWindows.delete(k);
      w = { from: now, n: 0 }; blockReadWindows.set(at, w);
    }
    return w;
  };
  const api = {
    async add({ proposal: hex, blockHash } = {}, { own = false, lister = null } = {}) {
      if (!/^[0-9a-f]+$/i.test(String(hex || '')) || String(hex).length < 130) return { ok: false, status: 400, why: 'a proposal is the hex of its body and its 64-byte signature' };
      if (!/^[0-9a-f]{64}$/i.test(String(blockHash || ''))) return { ok: false, status: 400, why: 'name the block its deposit confirmed in (blockHash, 64 hex)' };
      const bytes = fromHex(String(hex).toLowerCase());
      let p;
      try { p = { ...decodeConfigProposalBody(bytes.subarray(0, bytes.length - 64)), signature: bytes.slice(bytes.length - 64) }; }
      catch (e) { return { ok: false, status: 400, why: `that is no config proposal: ${e.message}` }; }
      // A CONFIG IS A GAME'S CONFIG, NOT 64 KiB (kanban #2723, #1489 r5-census-11): a proposal carries its config whole (a u16 vec), and one
      // bonded seat posting ~33 proposals with 64 KiB configs pushed every seat's GET /proposals past the 4 MiB a peer listing is read to -
      // no seat could pull any proposal (nor its #2432 sightings) from any other, for good. The game configs are under 100 bytes (the
      // genesis 74); a proposal's config is at most PROPOSAL_CONFIG_MAX bytes - a rule of the bytes alone, the same answer at every seat.
      if (p.config && p.config.length > PROPOSAL_CONFIG_MAX) return { ok: false, status: 422, why: `its config is ${p.config.length} bytes; a proposal carries at most ${PROPOSAL_CONFIG_MAX}` };
      const id = toHex(proposalId(p));
      // KEPT ALREADY - unless orphaned and named from another block: then it is checked again, and taken from that block
      const was = held.get(id);
      if (was && (stateOf(was) !== S.ORPHANED || was.blockHash === String(blockHash).toLowerCase())) return { ok: true, status: 200, ...was, already: true };
      const net = toHex(p.networkId);
      const depositHex = toHex(p.depositTxid);
      // ITS FACE AND ITS PROPOSER BEFORE THE CHAIN IS READ (kanban #2670, #1489 r2-census-3): confirmedTx loads the whole block the deposit is
      // named in (getrawtransaction with a block hash), and it ran before the signature and the proposer's bond were checked - 50 junk-signed
      // proposals naming a large block were 50 block reads, and in parallel they filled bitcoind's work queue for the tally, census and
      // settlement. Now what needs no chain is checked first (proposalStands' face: its encoding, config_hash = H(config), the proposer's
      // signature), then the proposer's bond in the census at the named block's height (its header - the publication height, as below);
      // only then is the block read.
      { try { encodeConfigProposalBody(p); } catch (e) { return { ok: false, status: 422, why: e.message }; }
        if (toHex(p.configHash) !== toHex(configHashOf(p.config))) return { ok: false, status: 422, why: 'config_hash is not the hash of the config the proposal carries (27A.7.1)' };
        if (typeof verify !== 'function' || !verify(p.signature, proposalBodyId(p), p.proposer)) return { ok: false, status: 422, why: 'the proposal is not signed by the node it names as proposer' };
        if (typeof blockHeightOf === 'function' && typeof censusAt === 'function') {
          let h = null; try { h = await blockHeightOf(String(blockHash).toLowerCase()); } catch { h = null; }
          if (Number.isInteger(h) && h >= 0) {
            // A NETWORK THIS SEAT KEEPS NO DONATION SET FOR, AND A BUDGET OF CENSUS READS (kanban #2792, #1489 r20-census-1): the pre-check
            // derived a census (a 2016-block walk and a census_kept row kept 3 days) at the network and height the poster picks - any 32-byte
            // network_id, any real block hash, a fresh key, no auth: one derivation per request. A network with no donation set in force at
            // that height is refused before any census (the deposit check below refuses it anyway); and the door starts at most
            // DOOR_CENSUS_KEYS new (network, height) census reads a minute (#1818 / #2270 for the guardian doors) - over it, 503 (ask
            // again). The pull and the tally's re-post (`own`) are this seat's own passes and are not held to it.
            let known = null; try { known = recipientsFor(net, h); } catch { known = null; }
            if (!known) return { ok: false, status: 422, why: `this seat knows no donation set in force for that network at height ${h}` };
            // A PROPOSER BONDED IN THE CENSUS THIS SEAT ALREADY HOLDS IS NOT HELD TO THE BUDGET (kanban #2831, #1489 r24-census-1: the budget was one
            // window for every poster, and 4 unbonded stranger posts a minute shut out each bonded proposer with 503): `censusNow()`, the seat's current
            // census (no derivation), names the bonded node keys; only posters it does not name share the DOOR_CENSUS_KEYS window
            let bondedHere = false;
            if (typeof censusNow === 'function') { try { const now = censusNow(); bondedHere = Array.isArray(now) && now.some((e) => e && xOnly(e.pubkey) === xOnly(p.proposer)); } catch { bondedHere = false; } }
            // PER LISTING SEAT ON THE PULL (kanban #4263, audit #4138): the block hash is the lister's word, not the proposer's, so one seat listing an
            // honest bonded proposal under two other real blocks spent that proposer's whole pull window, and the honest seats' copy pulled next in
            // the same pass was 503 - never learned from the pull. Each listing seat now has its own window per proposer (the seats are few)
            const which = own === 'peer' ? 'peer' : 'door', whose = which === 'peer' && lister ? `peer|${lister}` : which;
            if ((!own || own === 'peer') && !(bondedHere ? bondedCensusKey(xOnly(p.proposer), `${net}:${h}`, whose) : doorCensusKey(`${net}:${h}`, which))) return { ok: false, status: 503, why: 'this seat reads only a few new censuses a minute for posted proposals: ask again shortly' };
            let census = null; try { census = await censusAt(net, h); } catch { census = null; }
            if (Array.isArray(census) && !census.some((e) => e && xOnly(e.pubkey) === xOnly(p.proposer)))
              return { ok: false, status: 422, why: `the proposer holds no active bond in the census at height ${h} (27A.7.2)` };
            // kanban #4217 (gap in #2670/#2792): A CENSUS THAT CANNOT BE READ CHECKS NO BOND, so it lets no stranger on to the block read - censusAt answers
            // null for a minute after any failed block read (main.js chainCensusKept), in a reorg, or before a census can be derived, and every unbonded
            // post then cost one whole-block read with no budget (one (network, height) key passes the door again and again). A proposer the seat's
            // current census names goes on; the tally's own re-post is not held to it.
            if (!Array.isArray(census) && !bondedHere && (!own || own === 'peer'))
              return { ok: false, status: 503, why: `this seat cannot read the census at height ${h} yet, so it cannot check the proposer's bond: ask again shortly` };
          }
        } }
      const readKey = `${toHex(p.depositTxid)}:${String(blockHash).toLowerCase()}`;
      { const m = blockMissed.get(readKey); if (m !== undefined && Date.now() - m < BLOCK_MISS_MS) return { ok: false, status: 422, why: 'that block of this seat\'s chain does not hold the deposit the proposal names' }; }
      let missWindow = null;
      if (!own || own === 'peer') {
        const which = own === 'peer' ? `peer|${lister || ''}` : 'door';
        missWindow = blockReadAllowed(xOnly(p.proposer), which);
        if (missWindow.n >= BLOCK_READS_PER_PROPOSER) return { ok: false, status: 503, why: 'this seat reads only a few blocks a minute for one proposer\'s proposals that name no deposit there: ask again shortly' };
      }
      const tx = await confirmedTx(toHex(Uint8Array.from(p.depositTxid).reverse()), String(blockHash).toLowerCase());
      if (!tx) {
        if (missWindow) missWindow.n++;
        blockMissed.delete(readKey); blockMissed.set(readKey, Date.now()); if (blockMissed.size > 4096) blockMissed.delete(blockMissed.keys().next().value);
        return { ok: false, status: 422, why: 'that block of this seat\'s chain does not hold the deposit the proposal names' };
      }
      // the network's donation set IN FORCE AT THE DEPOSIT'S HEIGHT (27A.4): the set the deposit had to pay
      const recipients = recipientsFor(net, tx.height);
      if (!recipients) return { ok: false, status: 422, why: `this seat knows no donation set in force for that network at height ${tx.height}` };
      const bound = isBound(net, tx.height);
      const dep = depositOf({ raw: tx.raw, height: tx.height, proposal: p, recipients, bound });
      if (!dep.ok) return { ok: false, status: 422, why: dep.why };
      // THE HISTORY A REPEAL IS READ AGAINST: the configs live before, at the height it was published at (27A.7.6)
      const history = historyFor ? historyFor(net, dep.publishedAt, p.class) : null;
      if (historyFor && !history)
        return { ok: false, status: 503, why: `this seat has not yet decided every proposal that activates by height ${dep.publishedAt}, so it cannot yet say whether this one is a repeal: ask again shortly` };
      // THE #1196 RULE BY VERSION (ruling #5242 Q1): below the network's BALLOT_DEPTH_HEIGHT a proposal is under it when 42 is in force at its
      // publication - read off the census there; a census not readable yet is a 503, never a guess (a guess would split the seats)
      let versionAtPublication = null;
      if (depthVersionAt && !underDepthRule(dep.publishedAt, depthHeightFor ? depthHeightFor(net) : 0)) {
        try { versionAtPublication = await depthVersionAt(net, dep.publishedAt); } catch { versionAtPublication = undefined; }
        if (versionAtPublication === undefined)
          return { ok: false, status: 503, why: `this seat cannot yet read the census at height ${dep.publishedAt}, so it cannot yet say which ballot rule the proposal is under: ask again shortly` };
      }
      const stands = proposalStands(p, { versionAtPublication, publishedAt: dep.publishedAt, depositSats: dep.depositSats, lowestBondMinSats: lowestBondMinSatsFor(net),
        schedule: (scheduleFor && scheduleFor(net)) || schedule, repealSchedule: (repealScheduleFor && repealScheduleFor(net)) || repealSchedule, verify, history,
        // THE #1196 RULE FROM THE NETWORK'S BALLOT_DEPTH_HEIGHT (§27A.7.4): before it the old rule; from it a repeal's cooldown 2 and an
        // activation fewer than the network's decide depth after the last voting block refused here, so it is never counted
        ...(depthHeightFor ? { depthHeight: depthHeightFor(net) } : {}), ...(minDecideDepthFor ? { minDecideDepth: minDecideDepthFor(net) } : {}) });
      if (!stands.ok) return { ok: false, status: 422, why: stands.why };
      // SEEN BEFORE ITS VOTING (kanban #1608): the deposit commits to nothing of the proposal and a vote names only
      // proposal_id[0:8], so a proposer could confirm a deposit, vote YES alone, and post the proposal only after its voting phase
      // and activation - counted on his own vote, and live retroactively under rounds this seat served. Taken only while this
      // seat's tip is below its first voting block (a review-0 repeal, whose voting starts at its own block: at that block).
      // Mainnet's review is 1008 blocks, time enough for every seat to hear of it (POST or the peer pull). A tip not read is a 503.
      // AN ORPHANED RECORD THIS SEAT HOLDS (kanban #2135, #2197) is not asked again: it was taken here through this same check, so
      // it was seen before its voting; a reorg that moved its deposit to another block does not make it late. Refused, the honest
      // proposal was lost for good and the votes already on chain for it counted for nothing, while a seat whose chain never left
      // the old block kept counting it. Only the new block's deposit and the stands rules above are checked for it.
      const seenBefore = !!was && stateOf(was) === S.ORPHANED;
      let seenAt = was ? (Number.isFinite(Number(was.seenAt)) ? Number(was.seenAt) : null) : null;
      // BOUND (ruling #2012 (c)): the deposit commits to these bytes and confirmed at the publication height - before the first
      // voting block (votingFrom >= publishedAt: a repeal's review 0 votes from that very block) - so the chain, not this seat's
      // tip, says it was there in time: a late pull is as good as an early POST, and every seat that hears of it takes it.
      // HELD BEFORE ITS VOTING ENDED, OR KEPT LATE (kanban #2432, decided 2026-11-14): the binding fixes the bytes, not that anyone saw
      // them - a proposer could commit, vote YES alone, and show the text only after its voting and activation (#1608 again, measured:
      // passed on his own 35 %, live from 208, the round served at 220 refused after the fact). A bound proposal this seat first
      // holds once its voting has ended is KEPT LATE: listed, never counted, until bonds holding more than half of the census weight
      // at its publication (the proposer's left out) signed that they held it before its voting ended (`sightings`, vouch). Every
      // record notes the tip it was taken at; one taken in time carries this seat's own signed sighting.
      let lateWhy = null;
      if (bound) {
        if (!(dep.publishedAt <= stands.votingFrom)) return { ok: false, status: 422, why: `its deposit confirmed at ${dep.publishedAt}, after its first voting block ${stands.votingFrom}` };
        if (tipOf && !seenBefore) {
          let tip = NaN;
          try { tip = Number(await tipOf()); } catch { tip = NaN; }
          if (!Number.isFinite(tip)) return { ok: false, status: 503, why: 'this seat could not read its tip: ask again shortly' };
          seenAt = tip;
          if (tip >= stands.votingUntil)
            lateWhy = `its voting ended at ${stands.votingUntil} and this seat first held it at ${tip}: kept, but not counted until bonds holding more than half of the census weight signed that they held it before its voting ended (kanban #2432)`;
          // HELD IN TIME HERE IS NOT A MAJORITY (kanban #2700, #1489 r4-census-1): the #2432 rule ran only at a seat that first held the text
          // late - a proposer who showed it to ONE seat in its last voting block had that seat count it on its own sighting (passed, live)
          // while every other seat kept it late and never counted it: he chose which seats moved to the new config. Now every seat counts a
          // bound proposal only once bonds holding more than half of the census weight (the proposer's left out) signed that they held it
          // before its voting ended - its own sighting included, the others' taken from the peer pull (vouch), the same rule everywhere.
          else if (typeof censusAt === 'function')
            lateWhy = `held here at ${tip}, before its voting ended at ${stands.votingUntil}: counted once bonds holding more than half of the census weight signed that they held it in time (kanban #2432, #2700)`;
        }
      } else if (tipOf && !seenBefore) {
        let tip = NaN;
        try { tip = Number(await tipOf()); } catch { tip = NaN; }
        if (!Number.isFinite(tip)) return { ok: false, status: 503, why: 'this seat could not read its tip: ask again shortly' };
        if (tip >= Math.max(stands.votingFrom, dep.publishedAt + 1))
          return { ok: false, status: 422, why: `its voting began at ${stands.votingFrom} and this seat's tip is ${tip}: a proposal must be posted before its voting phase` };
        seenAt = tip;
      }
      // THE PROPOSER IS A BONDED NODE (27A.7.2 "node pubkey with an active bond", kanban #1489): its key is in the census at the
      // publication height - the census the tally counts with. A fresh key with a 1-sat deposit took the ballot before; now refused
      // at the door. A census not readable yet is a 503 (ask again), never a guess.
      if (typeof censusAt === 'function') {
        let census = null;
        try { census = await censusAt(net, dep.publishedAt); } catch { census = null; }
        if (!Array.isArray(census)) return { ok: false, status: 503, why: `this seat cannot read the census at height ${dep.publishedAt} yet: ask again shortly` };
        const me = xOnly(p.proposer);
        if (!census.some((e) => e && xOnly(e.pubkey) === me))
          return { ok: false, status: 422, why: `the proposer holds no active bond in the census at height ${dep.publishedAt} (27A.7.2)` };
        // THE PRICE OF PROPOSING IS THE CENSUS'S MEDIAN (kanban #2741, #1489 r6-census-2; §27A.7.2 "proposal_deposit_sats is a median"): only the
        // cap was checked, so a bonded node proposed for 1 sat each. The deposit must reach the bond-weighted median proposal_deposit_sats its
        // census declares at the publication height (census-median.js; nodes declaring none do not count, none declaring: no floor) - held
        // to the cap, so the two never ask for more than a deposit may be. A function of the chain, the same answer at every seat.
        const median = bondWeightedMedian(census, 'proposalDepositSats');
        if (median !== null) {
          const cap = BigInt(lowestBondMinSatsFor(net)) / 100n, floor = median < cap ? median : cap;
          if (BigInt(dep.depositSats) < floor)
            return { ok: false, status: 422, why: `a deposit of ${dep.depositSats} sat is under the ${floor} sat the census at height ${dep.publishedAt} prices proposing at (its bond-weighted median proposal_deposit_sats, 27A.7.2)` };
        }
      }
      // checked on a proposal that stands on its face and on the chain: refused by its own fault first, then by the deposit (#1489)
      const other = backedBy(depositHex, id, toHex(p.proposer));
      if (other) return { ok: false, status: 409, why: `that deposit (deposit_txid) already backs proposal ${other.id}: one deposit pays for one proposal` };
      // kanban #2607 (ruling #2591 (c)): a bound twin - the same body re-signed over the same deposit - is the same proposal, taken at
      // any time; the #2590 tip check for twins is gone (counts(): one twin stands for the group, a decided one first)
      if (sameDeposit(depositHex, id).length >= SAME_DEPOSIT_KEPT)
        return { ok: false, status: 409, why: `that deposit already backs ${SAME_DEPOSIT_KEPT} proposals of this proposer: no more are kept (kanban #1840, #2607)` };
      // A TWIN OF A TEXT HELD IN TIME (kanban #2607, #2432): the same body over the same deposit is the same proposal - its text was held
      // before its voting ended when a twin kept here (not late) was, so a re-signed twin taken later is not late
      // kanban #3871: no longer - a twin's id is new, so votes under it are only fair once a census majority held THAT twin in time
      const kept = { id, proposal: toHex(bytes), networkId: net, parent: toHex(p.parent), configHash: toHex(p.configHash), class: stands.class,
        proposer: toHex(p.proposer), publishedAt: dep.publishedAt, depositSats: String(dep.depositSats), votingFrom: stands.votingFrom,
        votingUntil: stands.votingUntil, activationHeight: stands.activationHeight, repeal: stands.repeal, depositTxid: depositHex,
        // THE BLOCK IT WAS PUBLISHED IN: a reorg that takes it out unpublishes the proposal (ballot-tally.js)
        blockHash: String(blockHash).toLowerCase(), state: S.COUNTING,
        // THE TIP IT WAS FIRST SEEN AT here (kanban #2135, #2197): kept through an orphan and a re-post from a new block
        ...(seenAt !== null ? { seenAt } : {}), ...(lateWhy ? { late: { at: seenAt, why: lateWhy } } : {}),
        // AN ORPHAN TAKEN AGAIN keeps what it was: kept late stays late until vouched for, its sightings stay (kanban #2432)
        ...(was && was.late ? { late: was.late } : {}), ...(was && Array.isArray(was.sightings) ? { sightings: was.sightings } : {}) };
      // THIS SEAT'S OWN SIGHTING (kanban #2432): held before its voting ended, its node key signs "held at `seenAt`"
      if (!kept.sightings && seenAt !== null && seenAt < stands.votingUntil && seenSigner && typeof seenSigner.sign === 'function') {   // kanban #2700: also while it waits for the majority
        try { kept.sightings = [{ by: xOnlyHex(seenSigner.pubkey), at: seenAt, sig: toHex(Uint8Array.from(seenSigner.sign(seenMessage(id, seenAt)))) }]; } catch { /* kept without one */ }
      }
      // KEPT LATE: vouched for at once with what it holds (counted at once when no bond but the proposer's is in the census)
      const late = async (r) => { if (!isLate(r)) return r; try { await api.vouch(id, null); } catch { /* the next pull */ } return { ...(held.get(id) || r), why: (r.late && r.late.why) || lateWhy }; };
      if (history && p.class === CLASS.SOURCES) {
        const adds = addedHosts(p, history);
        kept.added = decodeSourceList(p.config).filter((e) => adds.includes(e.host));
        for (const e of kept.added) if (e.init) {
          const check = checkMarketCode(e.init, (await import('acorn')).parse, 'init');
          if (!check.ok) return { ok: false, status: 422, why: `${e.host}: its init code fails its check, line ${check.problems[0].line}: ${check.problems[0].why}` };
        }
        if (exampleCheck) kept.example = await Promise.all(kept.added.map(async (e) => ({ host: e.host, ...await exampleCheck(e).catch((x) => ({ ok: false, why: x.message })) })));
      }
      // A TWIN AFTER ITS GROUP'S OUTCOME COUNTS IT AGAIN (kanban #2629, state audit #1489 sm1 census-1): votes under a twin's id
      // can sit in the voting blocks before any seat holds the twin, so a seat that decided before the twin reached it and one
      // that took it before its own decision wrote two final outcomes for one proposal - and two live configs. Now a decided
      // twin of the group is undecided BEFORE the new one is kept (its outcome held in force through the recount, #1635), and
      // the group is counted again over every twin it holds: the outcome is one function of the chain and the twins held, the
      // same at every seat. Undecided first: a crash between the two writes only recounts to the outcome it had.
      // kanban #3871: only a twin counted at once reopens it; one kept late does so once vouched for (vouch)
      if (bound && !lateWhy && !(was && was.late)) {
        const body = toHex(bytes).slice(0, -128);
        for (const r of sameDeposit(depositHex, id)) {
          const st = stateOf(r);
          if ((st !== S.PASSED && st !== S.FAILED) || !boundRecord(r) || bodyHexOf(r) !== body) continue;
          if (!api.undecide(r.id, `a twin (${id.slice(0, 16)}) was taken after its outcome: counted again over every twin (kanban #2629)`) && stateOf(held.get(r.id)) === st)
            return { ok: false, status: 503, why: 'this seat could not reopen the count of its twin: ask again shortly' };
        }
      }
      // TAKEN AGAIN FROM A NEW BLOCK: the orphaned record moves back to COUNTING with the record checked here
      if (was) {
        if (!transition(id, S.ORPHANED, S.COUNTING, { record: kept, at: dep.publishedAt, why: 'posted again from a block of this chain' }))
          return held.has(id) ? { ok: true, status: 200, ...held.get(id), already: true } : { ok: false, status: 409, why: 'that proposal moved while it was checked: ask again' };
        return { ok: true, status: 201, ...(await late(held.get(id))) };
      }
      if (held.has(id)) return { ok: true, status: 200, ...held.get(id), already: true };   // taken by another ask while this one read the chain
      try { commit(kept); } catch (e) { return { ok: false, status: 503, why: `this seat could not keep it: ${e.message}` }; }
      return { ok: true, status: 201, ...(await late(kept)) };
    },
    list: () => [...held.values()].sort((a, b) => b.publishedAt - a.publishedAt),
    /** Is a kept record read bound (kanban #2125): its votes by seq. From its network's gate and its publication height, never the store's word. */
    bound: (r) => !!r && isBound(r.networkId, Number(r.publishedAt)),
    /** Is a kept record read keyed (kanban #2671): its votes name their bond. From its network's gate and its publication height. */
    keyed: (r) => !!r && isKeyed(r.networkId, Number(r.publishedAt)),
    counts,
    // kanban #4089: the twin that stands for its group, late or not - a version-40 proposal's sightings are its keyed votes on chain
    standsInGroup: (id) => standsFor(id) === id,
    /** The twin that stands for `id`'s group (kanban #2607): `id` itself when it has none; null when its deposit is void (#1840). */
    twinOf: standsFor,
    /** The ids of `id`'s twins, `id` first ([id] alone when it has none, [] when void). */
    twins: (id) => { const g = groupOf(id); return g ? [g[0], ...counting(g.slice(1))].map((r) => r.id) : []; },   // kanban #3871: late twins left out
    /** THE TIP add() reads (kanban #1608), handed by the tally when none was given here. */
    useTip(fn) { if (!tipOf && typeof fn === 'function') tipOf = fn; },
    /** How many kept records of `net` (any network: none given) wait for their proposer check (kanban #1670). */
    unchecked: (net = null) => [...unchecked.values()].filter((r) => net === null || r.networkId === net).length
      + [...decidedUnchecked].filter((id) => net === null || (held.get(id) && held.get(id).networkId === net)).length,
    /**
     * How many hidden unchecked records of `net` were stored OPEN (COUNTING) and activate by `height` (kanban #1865): only these
     * leave the history at `height` unknown (ballot-tally historyAt). A decided one is held with its outcome; an orphaned one is
     * live for nothing either way - neither blocks a new proposal's repeal reading for good when its census never comes back.
     */
    openUnchecked: (net, height) => [...unchecked.values()].filter((r) => r.networkId === net && stateOf(r) === S.COUNTING
      && !(Number(r.activationHeight) > height)).length,
    /**
     * The lowest activation height of a hidden unchecked record of `net` stored OPEN (COUNTING), or null (kanban #4101): from there on
     * the history is not known here until recheck reads its census (ballot-tally undecidedFrom: `live` and `spans`).
     */
    openUncheckedFrom: (net) => {
      let m = null;
      for (const r of unchecked.values()) {
        if (r.networkId !== net || stateOf(r) !== S.COUNTING) continue;
        const a = Number(r.activationHeight);
        if (Number.isFinite(a) && (m === null || a < m)) m = a;
      }
      return m;
    },
    /**
     * THE PROPOSER CHECK OF THE RECORDS KEPT BEFORE THIS START (kanban #1670): the census at each one's publication height,
     * the one add() asks. Bonded: the record is back as stored. Not bonded: written ORPHANED with `unbonded`. Census not
     * readable yet: it waits for the next call (ballot-tally runs one before each pass). Answers { restored, unbonded, waiting }.
     */
    async recheck({ blockHashAt: hashGiven = null } = {}) {
      const reader = typeof hashGiven === 'function' ? hashGiven : typeof blockHashAt === 'function' ? blockHashAt : null;
      let restored = 0, unbonded = 0, cleared = 0;
      for (const [id, r] of [...unchecked]) {
        const census = await ownCensus(r, reader);
        if (!census || unchecked.get(id) !== r) continue;          // not readable yet, or add() took it meanwhile
        if (census === OTHER_BRANCH) {
          // its publication block is not on this chain: no verdict on its proposer. An open one is orphaned plainly (as
          // followReorgs would have done in session) and waits, still unchecked, for its block - it holds no history up meanwhile
          if (stateOf(r) === S.COUNTING) {
            const next = asOrphan(r, 'its publication block left this chain');
            try {
              if (store && store.write) store.write([...held.values()].filter((x) => x.id !== id).map((x) => unchecked.get(x.id) || x).concat([next]));
              unchecked.set(id, next); held.set(id, asOrphan(next, uncheckedWhy, { unchecked: true }));
            } catch { /* the store did not take it: asked again */ }
          }
          continue;
        }
        if (census.some((e) => e && xOnly(e.pubkey) === xOnly(r.proposer))) {
          // bonded ON ITS OWN BRANCH: a stored `unbonded` (read on another branch by an earlier build, kanban #2032) is cleared
          if (census.ownBranch && r.orphaned && r.orphaned.unbonded) {
            try { commit(withoutUnbonded(r)); cleared++; } catch { /* the store did not take it: still unchecked, asked again */ }
            continue;
          }
          held.set(id, r); unchecked.delete(id); restored++; continue;
        }
        const next = asOrphan(r, `the proposer holds no active bond in the census at height ${r.publishedAt} (27A.7.2, kanban #1670)`, { unbonded: true });
        try { commit(next); unbonded++; } catch { /* the store did not take it: still unchecked, asked again */ }
      }
      // THE DECIDED ONES, HELD AS STORED (kanban #1865): orphaned only on a census that positively leaves the proposer out
      for (const id of [...decidedUnchecked]) {
        const r = held.get(id);
        if (!r) { decidedUnchecked.delete(id); continue; }
        const census = await ownCensus(r, reader);
        // not readable yet, not on its own branch (followReorgs orphans it, and it waits hidden for its block), or it moved
        if (!census || census === OTHER_BRANCH || !decidedUnchecked.has(id) || held.get(id) !== r) continue;
        if (census.some((e) => e && xOnly(e.pubkey) === xOnly(r.proposer))) { decidedUnchecked.delete(id); restored++; continue; }
        const next = asOrphan(r, `the proposer holds no active bond in the census at height ${r.publishedAt} (27A.7.2, kanban #1670)`, { unbonded: true });
        decidedUnchecked.delete(id);
        try { commit(next); unbonded++; } catch { decidedUnchecked.add(id); /* the store did not take it: still unchecked, asked again */ }
      }
      // AN `unbonded` READ ON ANOTHER BRANCH IS NO VERDICT (kanban #2032): each kept unbonded record is read once more on the
      // branch of its own publication block - bonded there, it is a plain orphan again, and restore brings it back with its block
      if (reader) for (const r of [...held.values()]) {
        if (unchecked.has(r.id) || stateOf(r) !== S.ORPHANED || !r.orphaned || !r.orphaned.unbonded || !r.blockHash) continue;
        if (confirmedUnbonded.has(r.id)) continue;
        const census = await ownCensus(r, reader);
        if (!census || census === OTHER_BRANCH || !census.ownBranch || held.get(r.id) !== r) continue;   // not on its own branch now: asked again later
        if (!census.some((e) => e && xOnly(e.pubkey) === xOnly(r.proposer))) { confirmedUnbonded.add(r.id); continue; }
        try { commit(withoutUnbonded(r)); cleared++; } catch { /* the store did not take it: asked again */ }
      }
      return { restored, unbonded, cleared, waiting: unchecked.size + decidedUnchecked.size };
    },
    /** How many kept `unbonded` records are not yet confirmed on their own branch (kanban #2032): the tally runs recheck for them. */
    toReview: () => [...held.values()].filter((r) => !unchecked.has(r.id) && stateOf(r) === S.ORPHANED && r.orphaned && r.orphaned.unbonded
      && r.blockHash && !confirmedUnbonded.has(r.id)).length,
    transition,
    /**
     * ITS SCHEDULE READ AGAIN (kanban #1631): whether a proposal is a repeal, and so its voting window (27A.7.6), is a function of
     * the history live at its publication height - not of what this seat had decided when the proposal reached it. A seat that
     * took a repeal before it heard of the proposal it repeals (posted to one seat, pulled 10 min later) read it against the
     * genesis alone and kept the ordinary schedule for good, so two seats counted different blocks and went live on different
     * configs. The tally (ballot-tally.js) asks this for every kept proposal on every pass, before it counts: 'pending' while
     * that history is not known here (a proposal activating by then is undecided: nothing of this one is counted or moved),
     * 'same', or 'moved' - the record's repeal / votingFrom / votingUntil rewritten from the history now (written FIRST, a
     * failed write moves nothing), a decided one back to COUNTING to be counted on its window, and one that no longer stands
     * on its face under that schedule (activation before the end of its cooldown) FAILED as void, held to its publication block.
     */
    reschedule(id, { at = null } = {}) {
      const had = held.get(id);
      const st = stateOf(had);
      if (!had || st === S.ORPHANED || !historyFor) return 'same';
      let p; try { const b = fromHex(String(had.proposal)); p = { ...decodeConfigProposalBody(b.subarray(0, b.length - 64)), signature: b.slice(b.length - 64) }; } catch { return 'same'; }
      const net = had.networkId;
      const history = historyFor(net, had.publishedAt, p.class);
      if (!history) return 'pending';
      // the version in force at its publication, as add() read it (ruling #5242 Q1); not held yet: read again later
      let versionAtPublication = null;
      if (depthVersionHeld && !underDepthRule(had.publishedAt, depthHeightFor ? depthHeightFor(net) : 0)) {
        versionAtPublication = depthVersionHeld(net, had.publishedAt);
        if (versionAtPublication === undefined) return 'pending';
      }
      // 2.0 (kanban #1489 port of #1631): the schedule is read by proposalStands itself, as add() reads it - host removals, the #1196
      // depth rule and its repeal cooldown included. Signature and deposit were checked at intake and do not move with the history:
      // `probe` (activation at the top, so it stands) gives the window, `face` whether its own activation still stands on it.
      const opts = { publishedAt: had.publishedAt, versionAtPublication, depositSats: 0, lowestBondMinSats: 10n ** 30n, verify: () => true, history,
        schedule: (scheduleFor && scheduleFor(net)) || schedule, repealSchedule: (repealScheduleFor && repealScheduleFor(net)) || repealSchedule,
        ...(depthHeightFor ? { depthHeight: depthHeightFor(net) } : {}), ...(minDecideDepthFor ? { minDecideDepth: minDecideDepthFor(net) } : {}) };
      const probe = proposalStands({ ...p, activationHeight: 0xffffffff }, opts);
      if (!probe.ok) return 'same';
      const face = proposalStands(p, opts);
      const repeal = !!probe.repeal, votingFrom = probe.votingFrom, votingUntil = probe.votingUntil, stands = face.ok;
      const isVoid = !!(had.decided && had.decided.void);
      if (repeal === !!had.repeal && votingFrom === had.votingFrom && votingUntil === had.votingUntil && stands === !isVoid) return 'same';
      // a record whose window did not move and that intake took is never voided here for another reason (only the schedule is re-read)
      if (!stands && !isVoid && repeal === !!had.repeal && votingFrom === had.votingFrom && votingUntil === had.votingUntil) return 'same';
      const { decided, undecided, ...rest } = had;
      const rescheduled = { at, was: { state: st, repeal: !!had.repeal, votingFrom: had.votingFrom, votingUntil: had.votingUntil } };
      const next = stands
        ? { ...rest, repeal, votingFrom, votingUntil, state: S.COUNTING, rescheduled }
        : { ...rest, repeal, votingFrom, votingUntil, state: S.FAILED, rescheduled, decided: { passed: false, decidedAt: at,
          void: `${face.why} under the history live at ${had.publishedAt}`,
          anchor: had.blockHash ? { height: had.publishedAt, hash: had.blockHash } : null } };
      if (held.get(id) !== had) return 'same';                          // compare-and-set: moved meanwhile, asked again next pass
      try { commit(next); } catch { return 'same'; }
      return 'moved';
    },
    /** THE OUTCOME, WRITTEN ONCE (ballot-tally.js): COUNTING -> PASSED | FAILED - not tallied again, across restarts too. */
    decide: (id, outcome) => transition(id, S.COUNTING, outcome && outcome.passed ? S.PASSED : S.FAILED, { outcome }),
    /** A REORG BELOW ITS DECISION - a hash that differs (ballot-tally.js): PASSED | FAILED -> COUNTING, counted again on the chain now. */
    undecide(id, why = 'the chain under its outcome changed') {
      const from = stateOf(held.get(id));
      return (from === S.PASSED || from === S.FAILED) && transition(id, from, S.COUNTING, { why });
    },
    /** ITS PUBLICATION BLOCK LEFT THE CHAIN (ballot-tally.js): kept with its bytes and its old outcome, counted for nothing, never deleted. */
    orphan(id, { at = null, why = 'its publication block left this chain' } = {}) {
      if (!held.has(id)) return false;
      const from = stateOf(held.get(id));
      return from !== S.ORPHANED && transition(id, from, S.ORPHANED, { at, why });
    },
    /** ITS PUBLICATION BLOCK IS ON THIS CHAIN AGAIN (ballot-tally.js): ORPHANED -> COUNTING, from the same record. */
    restore: (id, { at = null, why = 'its publication block is on this chain again' } = {}) => transition(id, S.ORPHANED, S.COUNTING, { at, why }),
    /**
     * THE PEER PULL (server.js: GET /proposals of the census seats): each record a peer keeps is checked by add, as if posted
     * here - nothing a peer says is taken on trust. Answers how many were taken.
     */
    async pull(records, { from = null } = {}) {
      let took = 0;
      // OLDEST PUBLICATION FIRST (kanban #1842): a peer lists newest first, and a repeal taken before the proposal it repeals
      // read a history without it (an ordinary schedule here, a repeal at every other seat); oldest first, the earlier one is
      // held when the later one is checked (and 503s it until decided here). Bounded first, in the peer's order, as before.
      // ONE PROPOSER CANNOT FILL THE WINDOW (kanban #3826, audit r40 census-1): the window was the first 256 of a newest-first listing, so
      // one bonded node publishing 256 cheap proposals after an honest one pushed it out of every seat's pull for good (never learned,
      // its sightings never spread, FAILED everywhere). The window is still 256 records, now taken in turns per proposer key (read from
      // the signed body, not the listing's word): each proposer's first record, then each one's second, ... - in the peer's order within
      // a turn. Which records a seat checks is its own business; each one is still checked by add as before.
      const listed = (Array.isArray(records) ? records : []).slice(0, 4096);
      const proposerOf = (r) => { try { const b = fromHex(String(r.proposal)); return toHex(decodeConfigProposalBody(b.subarray(0, b.length - 64)).proposer); } catch { return ''; } };
      const turnOf = new Map();
      const inTurns = listed.map((r, i) => { const k = r && typeof r.proposal === 'string' ? proposerOf(r) : ''; const t = turnOf.get(k) || 0; turnOf.set(k, t + 1); return { r, i, t }; })
        .sort((a, b) => a.t - b.t || a.i - b.i).slice(0, 256).map(({ r, i }) => ({ r, i }));
      const asked = inTurns
        .map(({ r, i }) => ({ r, i, at: r && Number.isFinite(Number(r.publishedAt)) ? Number(r.publishedAt) : Infinity }))
        .sort((a, b) => a.at - b.at || a.i - b.i).map((x) => x.r);
      // ONE RECORD ONCE PER LISTING (kanban #3373, audit census a6-3-1, gap in #3040): a seat listing one late record 256 times, each copy with
      // junk sightings by every census key, cost 256 x K signature checks per pull (vouch's one-check-per-key holds within one call only)
      const seenHere = new Set();
      // ONE VOUCH PER PROPOSAL PER PULL, KEYED BY THE ID THIS SEAT COMPUTED (kanban #3840, bypass of #3373): the key above is the peer's own
      // unsigned `id` field, so 256 copies of one late proposal under 256 made-up ids each ran vouch (K signature checks) again. A proposal
      // this seat keeps is vouched for at most once in one pull, under mine.id / add()'s got.id - the proposal id of the decoded bytes.
      const vouchedHere = new Set();
      const vouchOnce = async (pid, r) => { if (vouchedHere.has(pid)) return; vouchedHere.add(pid); await api.vouch(pid, r); };
      for (const r of asked) {
        if (!r || typeof r.proposal !== 'string' || typeof r.blockHash !== 'string') continue;
        const once = typeof r.id === 'string' ? `id:${r.id.toLowerCase()}` : `p:${r.proposal.toLowerCase()}`;
        if (seenHere.has(once)) continue;
        seenHere.add(once);
        const mine = typeof r.id === 'string' ? held.get(r.id.toLowerCase()) : null;
        // kept here: only its signed sightings are news (kanban #2432) - who listed it proves nothing
        if (mine && stateOf(mine) !== S.ORPHANED) { if (isLate(mine)) { try { await vouchOnce(mine.id, r); } catch { /* the next pull */ } } continue; }
        try {
          const got = await api.add({ proposal: r.proposal, blockHash: r.blockHash }, { own: 'peer', lister: from === null ? null : String(from) });   // kanban #2840, #4263
          if (got.ok && got.status === 201) took++;
          if (got.ok && isLate(held.get(got.id))) await vouchOnce(got.id, r);
        } catch { /* not one */ }
      }
      return took;
    },
    /**
     * SIGHTINGS OF A PROPOSAL KEPT LATE HERE (kanban #2432): `record` (a peer's listed record, or null) offers `sightings` [{ by, at, sig }]
     * - each a census bond key's signature over seenMessage(id, at). One is taken when its key holds a bond in the census at the
     * publication height and is NOT the proposer's, `at` is below votingUntil (kanban #4291: any publication) - held before its voting ended - and the
     * signature checks; who listed it does not matter (a late seat relays the ones it holds). The record counts here once the keys that
     * signed hold MORE THAN HALF of the census weight left after the proposer's - or at once when no bond but the proposer's is in the
     * census (nobody else could vote). Never a seat URL, never a seat's own unsigned word. Written first. Answers whether it counts now.
     */
    async vouch(id, record) {
      const had = held.get(String(id || '').toLowerCase());
      if (!isLate(had) || typeof censusAt !== 'function') return false;
      let census = null;
      try { census = await censusAt(had.networkId, had.publishedAt); } catch { census = null; }
      if (!Array.isArray(census)) return false;
      const proposerKey = xOnlyHex(had.proposer);
      const weight = new Map();
      for (const e of census) {
        const k = e && xOnlyHex(e.pubkey);
        if (!k || k.length !== 64 || k === proposerKey) continue;
        let w = 0n; try { w = BigInt(e.bondSats ?? 0); } catch { w = 0n; }
        weight.set(k, (weight.get(k) || 0n) + (w > 0n ? w : 0n));
      }
      const signed = new Map();
      // NOT CUT BY POSITION (kanban #3040, audit census r3-1): a peer's first 64 sightings were taken, served in key order, so 64 low-key dust bonds
      // put in front hid every honest sighting and no bound proposal ever counted. A peer's list is read up to SIGHTINGS_READ_MOST entries; a key
      // not in the census, or held already, is passed over before any signature is checked, and at most one signature per census key is checked
      const offered = [...(Array.isArray(had.sightings) ? had.sightings : []), ...(record && Array.isArray(record.sightings) ? record.sightings.slice(0, SIGHTINGS_READ_MOST) : [])];
      const tried = new Set();
      for (const x of offered) {
        if (!x || typeof x.by !== 'string' || typeof x.sig !== 'string') continue;
        const by = x.by.toLowerCase(), at = Number(x.at);
        if (signed.has(by) || tried.has(by) || !weight.has(by) || !/^[0-9a-f]{128}$/.test(x.sig.toLowerCase())) continue;
        tried.add(by);
        // BEFORE ITS VOTING ENDED, WHATEVER BLOCK PUBLISHED IT (kanban #4291, audit q93-reorg-census-1): a reorg that re-mined the deposit two blocks
        // later moved publishedAt past every in-time sighting (signed "held at 200", now published at 202) - they were dropped, the seats that held
        // the text could not sign again (seenBefore), and a seat whose record had already counted kept it while another never could. The lower
        // bound proved nothing (a key can sign any height); only the end of the voting matters
        if (!Number.isInteger(at) || at < 0 || at >= had.votingUntil) continue;
        let good = false;
        try { good = !!verify(fromHex(x.sig.toLowerCase()), seenMessage(had.id, at), fromHex(by)); } catch { good = false; }
        if (good) signed.set(by, { by, at, sig: x.sig.toLowerCase() });
      }
      const total = [...weight.values()].reduce((a, b) => a + b, 0n);
      const seen = [...signed.keys()].reduce((a, k) => a + weight.get(k), 0n);
      const agreed = total === 0n || 2n * seen > total;
      const sightings = [...signed.values()].sort((a, b) => (a.by < b.by ? -1 : 1));
      if (JSON.stringify(sightings) === JSON.stringify(had.sightings || []) && !agreed) return false;
      const next = { ...had, sightings, ...(agreed ? { late: { ...had.late, agreed: { rule: 'census-weight', weight: String(seen), of: String(total),
        by: sightings.map((x) => x.by), at: sightings.length ? Math.min(...sightings.map((x) => x.at)) : null } } } : {}) };
      if (held.get(had.id) !== had) return false;                       // moved meanwhile: asked again on the next pull
      try { commit(next); } catch { return false; }
      // A TWIN VOUCHED FOR REOPENS ITS DECIDED GROUP (kanban #3871, as #2629 did on taking it): a census majority held it in time, so a seat
      // that decided before it counted joins the seats that counted it - the outcome one function of the chain and the twins counted
      if (agreed) {
        const g = groupOf(had.id) || [];
        for (const r of g) { const st = stateOf(r); if (r.id !== had.id && (st === S.PASSED || st === S.FAILED)) api.undecide(r.id, `its twin ${had.id.slice(0, 16)} was vouched for after its outcome: counted again over every twin (kanban #2629, #3871)`); }
      }
      return agreed;
    },
  };
  // the first check runs at once; the tally asks again before each pass for any census that was not readable yet
  if (unchecked.size || decidedUnchecked.size) api.recheck().catch(() => {});
  return api;
}
