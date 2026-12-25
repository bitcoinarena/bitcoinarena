// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE BALLOT COUNTED ON THIS SEAT'S OWN CHAIN, AND THE CONFIG IT MAKES LIVE (spec §27A.7.3-§27A.7.6the third
// slice). "The tally is a pure function of chain state. Every participant computes the same result" - so every seat counts
// for itself, from its own bitcoind, and nobody's count is taken on trust:
//
//   THE VOTES     the blocks of each kept proposal's voting phase, read from this seat's chain (`votesAt(height)`, main.js:
//                 getblock -> ballot-chain.js votesInBlock), each block ONCE however many proposals vote in it, and only its
//                 votes each open count keeps (its prefix, signed by a bond of its census; kanban #3728), never the block
//   THE CENSUS    the bonds active at the proposal's publication height, each with its bond amount (`censusAt(net, height)`,
//                 main.js: the same derivation the roster's rounds use, roster.js censusOfView) - read once per proposal
//   THE TALLY     ballot.js tally, re-run only when a block with new votes was read for that proposal
//   THE OUTCOME   once the voting phase is over and its last block is `decideDepthFor(net)` deep, written into the proposal's
//                 record once (proposals.js decide, the ballot_proposals table), with the hash of that last voting block (its
//                 ANCHOR) - and a decided proposal's blocks and census are not read again, not after a restart either
//   A REORG       the chain a count was made on is held to by hash (`blockHashAt(height)`, main.js getblockhash): a block's
//                 hash commits to every block below it, so ONE hash per proposal says whether anything it was counted on
//                 changed. Each pass asks it: a decided proposal's anchor (moved: the outcome is taken back, proposals.js
//                 undecide, and the proposal is counted again from its phase's first block), an open proposal's last block read
//                 (moved: its votes are read again from the start of its phase), and a proposal not read yet its publication
//                 block. Whichever moved, the publication block is asked too: another block there, the proposal is ORPHANED
//                 (proposals.js orphan) - kept with its bytes, counted for nothing, never deleted, and counted again when that
//                 block is back (restore) or it is posted again from a new block. Only a hash that DIFFERS moves anything
//                 (kanban #1152): an RPC that did not answer skips the pass, and a height above this seat's tip waits. Cost
//                 with no reorg: one getblockhash per kept proposal a pass
//   GOING LIVE    ballot-chain.js liveConfig over the passed proposals of a network (§27A.7.5): `live(net)` at the tip for
//                 GET /config, `spans(net)` over every passed proposal for the serving rule (configServesRound)
//
// BOUNDED, after the series writer's lesson (server.js `assignedSeen`, measured 2026-10-15: a pass that asked again what it had
// already learned outran its slice on the slower machine and held seven seats at 105-170 % of a core): a pass reads at most
// `maxBlocksPerPass` blocks over all proposals, each proposal keeps how far it has read, nothing already read or decided is
// asked again, and the vote cache drops every height below the lowest phase still open.
import { fundingScheduleFor } from '../../arena-protocol/src/funding.js';
import { tally, CLASS, MIN_DECIDE_DEPTH as MIN_DEPTH, LEGACY_DECIDE_DEPTH, underDepthRule, decodeVote, voteMessage, censusByKeyPrefix } from '../../arena-protocol/src/ballot.js';
import { liveConfig, BALLOT_GENESIS, SOURCES_GENESIS, hostsLiveAt, entriesLiveAt } from '../../arena-protocol/src/ballot-chain.js';
import { decodeHostList, decodeSourceList } from '../../arena-protocol/src/market-check.js';
// kanban #4076: the config hash of the span a seat does not know yet (an undecided proposal's activation on): no round names it
// and is served by it - server.js configRefusal answers 503 for a round created there before configServesRound is asked
const UNKNOWN_SPAN = new Uint8Array(32);
import { decodeConfigProposalBody } from '../../arena-protocol/src/ballot.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { stateOf, isLate, PROPOSAL_STATE as S } from './proposals.js';
import { TWO_ZERO_VERSION, TWO_ZERO_CAPITAL_BPS } from '../../arena-protocol/src/constants.js';
/**
 * VERSION 40 IN FORCE AT A PROPOSAL'S PUBLICATION (kanban #4089, ruling #4402 VERSIONS; #3921's activation): the bonds whose nodes list 40 hold at
 * least TWO_ZERO_CAPITAL_BPS of the census's bonded capital at that height. (#3921 also asks each role's census minimum of a ROUND's contract;
 * a proposal names no round, so for the ballot the capital share is the test.) Census entries [{ bondSats, protocolVersions }].
 */
export function versionFortyInForce(entries) {
  let all = 0n, listing = 0n;
  for (const e of entries || []) { const b = BigInt((e && e.bondSats) || 0); all += b; if (Array.isArray(e && e.protocolVersions) && e.protocolVersions.includes(TWO_ZERO_VERSION)) listing += b; }
  return all > 0n && listing * 10000n >= all * BigInt(TWO_ZERO_CAPITAL_BPS);
}

/** THE FEWEST CONFIRMATIONS AN OUTCOME IS WRITTEN AT (kanban #1152): a one- or two-block reorg never moves a decided proposal - a repeal's included. */
export const MIN_DECIDE_DEPTH = MIN_DEPTH;     // the protocol's (ballot.js), for a proposal published at or after BALLOT_DEPTH_HEIGHT (kanban #1196)
/** HOW FAR ABOVE (kanban #1941) AND BELOW (kanban #3809) ITS OLD PUBLICATION HEIGHT AN ORPHANED PROPOSAL'S DEPOSIT IS LOOKED FOR: about six hours of blocks. */
export const REFIND_SPAN = 36;

/**
 * A BLOCK'S HASH AT A HEIGHT, WITH ITS THREE ANSWERS (kanban #1152), over a bitcoind `call(method, params)` (chain-rpc.js): the
 * hash; null only when the height is above the tip (bitcoind's -8 "Block height out of range", or a tip below it); and an
 * RPC that did not answer THROWS - a full work queue, a timeout, a reindex is no reorg, and the tally skips that pass.
 */
export const chainHashReader = (call) => async (height) => {
  try { return String(await call('getblockhash', [height])); } catch (e) {
    if (/out of range|"code":\s*-8\b/i.test(String(e && e.message))) return null;
    let top; try { top = Number(await call('getblockcount')); } catch { throw e; }
    if (Number.isInteger(top) && height > top) return null;
    throw e;
  }
};

const str = (x) => (typeof x === 'bigint' ? String(x) : x);
/** A tally as JSON carries it: the sats as strings, the percentages as numbers. */
const tallyJson = (t) => ({ totalSats: str(t.totalSats), yesSats: str(t.yesSats), noSats: str(t.noSats), abstainSats: str(t.abstainSats),
  bondsVoted: t.bondsVoted, turnoutPct: t.turnoutPct, approvalPct: t.approvalPct, quorum: t.quorum, approved: t.approved, passed: t.passed });

/**
 * `proposals`: proposals.js (list, decide, undecide, orphan, restore). `blockHashAt(height)` -> the hash of this seat's block at that
 * height, null above the tip, and THROWS when the chain did not answer (none given: no reorg is followed - the first slice's
 * behaviour, kept for a harness). `tipHeight()` -> this seat's tip; `votesAt(height)` -> [{ payload, height, txid }];
 * `censusAt(networkIdHex, height)` -> [{ pubkey, outpoint, bondSats }] or null (not readable yet); `verify(sig, msg, pubkey)`;
 * `genesisFor(net)` -> { configHash, config }; `decideDepthFor(net)` -> confirmations of the last voting block before the outcome
 * is written (a reorg below it is followed through the anchor: the outcome is taken back and counted again), held to at least
 * `minDecideDepthFor(net)` (MIN_DECIDE_DEPTH; regtest's seat passes 1) - for a proposal published at or after
 * `depthHeightFor(net)`, the network's BALLOT_DEPTH_HEIGHT (kanban #1196; none given: 0). A proposal published before it keeps
 * the old rule: decided at depth 1 at least (LEGACY_DECIDE_DEPTH). One under the rule whose activation leaves fewer than
 * `minDecideDepthFor` blocks after its last voting block is invalid on its face: never counted, never decided.
 * `depthVersionAt(net, height)` (async) / `depthVersionHeld(net, height)` (sync, what is held): the protocol version in force at that height,
 * null when none is, undefined while not read. Below `depthHeightFor(net)` a proposal is under the rule when 42 is in force at its
 * publication (ruling #5242 Q1, a version and not a height); one whose version is not read yet is not decided.
 */
export function createBallotTally({ proposals, tipHeight, votesAt, censusAt, verify, blockHashAt = null, genesisFor = () => BALLOT_GENESIS,
  decideDepthFor = () => 6, minDecideDepthFor = () => MIN_DECIDE_DEPTH, depthHeightFor = () => 0, depthVersionAt = null, depthVersionHeld = null, maxBlocksPerPass = 64, log = () => {} }) {
  // THE PROPOSALS READ THIS CHAIN'S TIP TOO (kanban #1608): one posted once its voting has begun is refused at the door
  if (proposals && typeof proposals.useTip === 'function' && typeof tipHeight === 'function') proposals.useTip(tipHeight);
  const votesByHeight = new Map();          // height -> proposal id -> what its count keeps of that block, until it takes it (#3728)
  const hashByHeight = new Map();           // height -> the hash of the block read there (the count is held to it)
  const open = new Map();                   // proposal id -> { readTo, readHash, census, votes: [], result } while undecided
  const reorgs = [];                        // what the reorg checks did, newest last (GET /proposals shows the last few)
  const bodies = new Map();                 // proposal id -> its decoded body (parent, configHash, config bytes)
  const refindSeen = new Map();             // orphaned proposal id -> height -> the block hash its deposit was looked for in (#1941)
  let tip = null;
  let lives = new Map();                    // network hex -> liveConfig at the tip
  let livesAt = null;                       // the tip `lives` was built at (kanban #2266)
  let spansAll = new Map();                 // network hex -> liveConfig over every passed proposal (no height cut)
  let running = false;

  /**
   * THE RULE A PROPOSAL IS DECIDED UNDER (§27A.7.4, kanban #1196): `minDepth` the fewest confirmations of its last voting block,
   * and `invalid` when under the rule its activation leaves fewer than that after the last voting block (refused at intake,
   * proposals.js; a record kept before is still never counted).
   */
  const byHeight = (p) => underDepthRule(p.publishedAt, depthHeightFor(p.networkId));
  const ruleOf = (p) => {
    let v = null;
    if (depthVersionHeld && !byHeight(p)) { v = depthVersionHeld(p.networkId, p.publishedAt); if (v === undefined) return { pending: true, ruled: false, minDepth: LEGACY_DECIDE_DEPTH, invalid: false }; }
    const ruled = underDepthRule(p.publishedAt, depthHeightFor(p.networkId), v);
    const minDepth = ruled ? Math.max(LEGACY_DECIDE_DEPTH, minDecideDepthFor(p.networkId)) : LEGACY_DECIDE_DEPTH;
    return { ruled, minDepth, invalid: ruled && p.activationHeight - (p.votingUntil - 1) < minDepth };
  };
  const invalidLogged = new Set();
  const bodyOf = (p) => {
    let b = bodies.get(p.id);
    if (!b) {
      const bytes = fromHex(p.proposal);
      b = decodeConfigProposalBody(bytes.subarray(0, bytes.length - 64));
      bodies.set(p.id, b);
    }
    return b;
  };
  // THE OUTCOME A RECOUNT REPLACES STAYS IN FORCE UNTIL THE RECOUNT ENDS (kanban #1635): a reorg below a decided proposal's anchor
  // (undecide) used to drop it from the live config at once, so a repeal on the mainnet schedule decided 1 deep and live from 820
  // went back to the config it replaced for the whole recount (720 blocks at 64 a pass, ~12 passes) after a 3-block reorg with no
  // vote in it - rounds at census >= 820 naming the live config refused, new rounds handed the old one, seats recounting at
  // different speeds disagreeing. Now a COUNTING proposal that was undecided keeps its last outcome for liveConfig until it is
  // decided again (then the new outcome rules, the same one when no vote moved) or orphaned (its publication left: nothing held).
  // Held in memory from the undecide, and read back after a restart from the record (proposals.js keeps it as undecided.outcome).
  // THE RECORD RULES, MEMORY NEVER OUTLIVES A MOVE (kanban #2229, #1489 audit44 refute of #1635): the memory hold was cleared
  // only in the counting loop, so an orphan in a pass that stopped at an RPC error before the loop reached it left the hold in
  // memory; once restored, the running seat served the old config while a seat restarted then (record: the hold stripped at the
  // orphan, SM-B15) served genesis. Now a record that carries `undecided` (proposals.js) is the only answer, and the memory
  // hold (for a store that keeps no undecided record) is dropped where the move happens: orphan, restore, reschedule.
  const heldOutcome = new Map();            // proposal id -> the outcome its recount replaces, while it is COUNTING again
  const outcomeOf = (p) => {
    const st = stateOf(p);
    if (st === S.PASSED) return p.decided;
    if (st !== S.COUNTING) return null;
    if (p.undecided) return p.undecided.outcome || null;
    return heldOutcome.get(p.id) || null;
  };
  // A DEPOSIT THAT BACKS TWO KEPT PROPOSALS BACKS NONE (kanban #1840, proposals.js counts): such a proposal is not tallied,
  // not live, and its phase is 'void' - the same answer at every seat that holds both
  const counted = (p) => (typeof proposals.counts === 'function' ? proposals.counts(p.id) : true);
  // SIGHTINGS ON CHAIN FROM VERSION 40 (kanban #4089, ruling #4402): a bound proposal published where 40 is in force has SEEN-by a bond exactly when
  // that bond's keyed vote (any choice) is mined inside its voting phase - every seat reads the same blocks. It is counted like any other (the
  // off-chain sightings, the late keep and vouch() are not asked), and it passes only when the bonds that voted hold more than half of the census
  // weight at its publication. true / false, or null while its census is not readable yet. Below 40: #2776 as before.
  const onChainRule = new Map();
  const sightedOnChain = async (p) => {
    if (!(keyedOf(p) || boundOf(p))) return false;
    if (onChainRule.has(p.id)) return onChainRule.get(p.id);
    let c = null; try { c = await censusAt(p.networkId, p.publishedAt); } catch { c = null; }
    if (!c) return null;
    const v = versionFortyInForce(c); onChainRule.set(p.id, v); return v;
  };
  // A LIST OF SOURCES IS NOT A GAME'S CONFIG (kanban #921): each class keeps to its own chain
  const passedAll = (net) => proposals.list().filter((p) => { if (p.networkId !== net || !counted(p)) return false; const o = outcomeOf(p); return !!(o && o.passed); })
    .map((p) => { const b = bodyOf(p); return { id: fromHex(p.id), class: b.class, parent: b.parent, configHash: b.configHash, config: b.config, activationHeight: p.activationHeight }; });
  const passedOf = (net) => passedAll(net).filter((p) => p.class !== CLASS.SOURCES);
  const passedSources = (net) => passedAll(net).filter((p) => p.class === CLASS.SOURCES);
  const networks = () => new Set(proposals.list().map((p) => p.networkId));
  // AN UNDECIDED PROPOSAL LEAVES THE HISTORY FROM ITS ACTIVATION UNKNOWN, FOR SERVING TOO (kanban #4076, #1489 sm1 census-1): a
  // COUNTING proposal with no kept outcome (the seat was down through its voting and cooldown, its census is not readable yet
  // after a restart, its phase is still being read 64 blocks a pass) was left out of `live` and `spans`, so past its activation
  // GET /config named the config it may replace and a round created after the activation under that config was served, listed
  // and locked here - and refused here one pass later, when it was decided PASSED, as at every seat that had decided. historyAt,
  // ballotForDuty and proposals.add already answered "not known" for it; now `live` answers null while one activates at or below
  // the tip, and `spans` ends the known history at the lowest such activation (UNKNOWN_SPAN, served for no round: server.js
  // configRefusal answers 503 there first). A recount after a reorg keeps its #1635 hold (outcomeOf) and still answers.
  // kanban #4101 (bypass of #4076): server.js always gives proposals.js `censusAt`, so after a restart a record stored COUNTING is held
  // hidden as unchecked (ORPHANED in the list) until recheck reads its census - minutes when cold. It was not COUNTING in the list, so
  // `live` named the config it may replace and `spans` served rounds after its activation under it. Its activation counts here too.
  const undecidedFrom = (net) => {
    let m = typeof proposals.openUncheckedFrom === 'function' ? proposals.openUncheckedFrom(net) : null;
    for (const p of proposals.list()) {
      if (p.networkId !== net || stateOf(p) !== S.COUNTING || !counted(p) || outcomeOf(p)) continue;
      if (Number.isFinite(p.activationHeight) && (m === null || p.activationHeight < m)) m = p.activationHeight;
    }
    return m;
  };
  /** Recomputed when something was decided or the tip moved: a few proposals, so a few comparisons. */
  const refreshLive = () => {
    const l = new Map(), s = new Map();
    for (const net of networks()) {
      const genesis = genesisFor(net);
      const passed = passedOf(net);
      l.set(net, liveConfig({ genesis, passed, height: tip === null ? 0 : tip }));
      s.set(net, liveConfig({ genesis, passed, height: Number.MAX_SAFE_INTEGER }));
    }
    lives = l; spansAll = s; livesAt = tip;
  };
  // `LIVE` IS ALWAYS THE TIP'S (kanban #2266, #1489 fix-refute of #1751): a pass that read the tip and then threw (a votesAt /
  // getblock timeout, the #1633 hash recheck) never reached refreshLive, so `lives` stayed at the height it was built at - after a
  // restart the construction's height 0, i.e. genesis - while GET /config named the new tip beside it. Every reader of `lives` goes
  // through here: built again whenever the tip moved since it was built, and every pass refreshes it in its finally as well.
  const livesNow = () => { if (livesAt !== tip) refreshLive(); return lives; };
  // A KEPT OUTCOME IS THIS SEAT'S STATE FROM ITS FIRST ANSWER (kanban #1570): after a restart `spans` (the serving rule) and
  // `live` (GET /config) are read from the PASSED records in the store at once - not only at the end of the first pass that got
  // through the reorg check, which a bitcoind still loading its block index (-28) holds off for minutes. Until then the seat
  // served rounds naming the config its own outcome replaced, which every other seat refuses
  // (kanban #1751, 1.9's fix of the same: and `live` needs the tip, so until a pass names one it answers null for a network that keeps a
  // proposal - server.js GET /config answers 503 then, never genesis)
  refreshLive();

  /**
   * THE REORG CHECK, before anything is counted: per kept proposal one hash - its anchor if decided, its last block read if
   * open, its publication block otherwise. Answers how many proposals were taken back or forgotten.
   */
  async function followReorgs() {
    if (typeof blockHashAt !== 'function') return 0;
    // THREE ANSWERS, NEVER TWO (kanban #1152): the hash (`same` or `other`), `above` this seat's tip (bitcoind said so: null), or
    // an RPC that did not answer (it threw). Only `other` is evidence of a reorg. A failed read is no answer at all: the
    // whole pass stops before anything moves (an exception, ballot-tally pass), and the next pass asks again
    const at = async (h, want) => {
      const x = await blockHashAt(h);                      // throws on an RPC error: the pass is skipped
      if (!x) return 'above';
      return String(x).toLowerCase() === want ? 'same' : 'other';
    };
    // ONE SNAPSHOT OF WHAT TO CHECK, then every read, then the moves: a read that fails part way has moved nothing
    const plan = [];
    for (const p of proposals.list()) {
      const st = stateOf(p), o = open.get(p.id);
      if (st === S.ORPHANED) { if (p.blockHash) plan.push({ p, st, kind: 'back', got: await at(p.publishedAt, p.blockHash) }); continue; }
      if ((st === S.PASSED || st === S.FAILED) && p.decided.anchor) plan.push({ p, st, kind: 'anchor', got: await at(p.decided.anchor.height, p.decided.anchor.hash) });
      else if (st === S.COUNTING && o && o.readHash) plan.push({ p, st, kind: 'read', got: await at(o.readTo, o.readHash) });
      else if (st === S.COUNTING && p.blockHash) plan.push({ p, st, kind: 'published', got: await at(p.publishedAt, p.blockHash) });
    }
    // and the publication block of each one whose count moved: is it still on this chain?
    for (const c of plan) if (c.got === 'other' && c.kind !== 'published' && c.kind !== 'back') c.pub = c.p.blockHash ? await at(c.p.publishedAt, c.p.blockHash) : 'same';
    let moved = 0;
    for (const c of plan) {
      const { p, st } = c;
      let what = null;
      if (c.kind === 'back') {
        if (c.got === 'same' && proposals.restore(p.id, { at: tip })) { heldOutcome.delete(p.id); what = 'its publication block is on this chain again: counted again'; }
      } else if (c.got === 'above' && c.kind === 'read') {
        open.delete(p.id);                                  // this chain is shorter than the count: read again when it is there (memory only)
        // AND THE CACHE ABOVE THE TIP GOES WITH IT (kanban #2019): a chain seen shorter may be a reorg seen part way - the
        // heights above it are read again from the chain that grows there, never from the branch it may have left
        for (const h of [...hashByHeight.keys()]) if (h > tip) { votesByHeight.delete(h); hashByHeight.delete(h); }
      } else if (c.got === 'other') {
        open.delete(p.id);
        const published = c.kind === 'published' ? 'other' : c.pub;
        if (published === 'other') {
          if (proposals.orphan(p.id, { at: tip })) { heldOutcome.delete(p.id); what = `its publication block left this chain${st === S.COUNTING ? '' : ` (it had ${st} at ${p.decided.decidedAt})`}: orphaned, kept with its bytes`; }
        } else if (st !== S.COUNTING) {
          if (p.decided) heldOutcome.set(p.id, p.decided);    // kanban #1635: in force until the recount decides
          if (proposals.undecide(p.id, `the chain under its outcome changed at ${p.decided.anchor.height}`)) what = `the chain under its outcome (${st} at ${p.decided.decidedAt}) changed: counted again`;
        } else what = 'the chain under its count changed: its votes are read again';
      }
      // `above` for an anchor or a publication: no evidence either way - nothing moves until this chain reaches that height again
      if (!what) continue;
      moved++;
      reorgs.push({ id: p.id, at: tip, what }); if (reorgs.length > 16) reorgs.shift();
      log(`[ballot] reorg: proposal ${p.id.slice(0, 16)}: ${what}`);
    }
    // ITS DEPOSIT MINED AGAIN IN ANOTHER BLOCK (kanban #1941): a reorg across the publication height usually puts the deposit
    // back in the mempool and into a later block of the winning branch. Its old block never returns, and every peer holds the
    // same old block hash, so the proposal stayed ORPHANED for good, deposit paid and confirmed. Now each orphaned proposal looks
    // for its deposit in this chain's blocks from its old publication height up to REFIND_SPAN above it, and a block that holds
    // it is handed to proposals.add - the ORPHANED -> COUNTING path that checks everything again (deposit, set, census,
    // schedule). Bounded: each height is asked once per hash it has (memory only; a restart asks each once again).
    for (const p of proposals.list()) {
      if (stateOf(p) !== S.ORPHANED || typeof p.proposal !== 'string' || !Number.isInteger(p.publishedAt)) continue;
      let seen = refindSeen.get(p.id);
      if (!seen) { seen = new Map(); refindSeen.set(p.id, seen); }
      // AND BELOW IT TOO (kanban #3809): a reorg deeper than one block forks below the publication block, and the winning
      // branch's miner may put the deposit (in its mempool then) into a block LOWER than the old one. The scan starts
      // REFIND_SPAN below the old height; the once-per-hash rule keeps it bounded, and add() checks the schedule for the
      // lower publication height again.
      const top = Math.min(tip === null ? p.publishedAt : tip, p.publishedAt + REFIND_SPAN);
      for (let h = Math.max(0, p.publishedAt - REFIND_SPAN); h <= top; h++) {
        const x = await blockHashAt(h);                        // throws on an RPC error: the pass is skipped
        if (!x) break;
        const hash = String(x).toLowerCase();
        if (hash === p.blockHash || seen.get(h) === hash) continue;
        let got = null;
        try { got = await proposals.add({ proposal: p.proposal, blockHash: hash }, { own: true }); } catch { got = null; }
        if (!got || got.status === 503) break;                 // not answerable yet: asked again next pass
        seen.set(h, hash);
        if (got.ok && got.status === 201) {
          refindSeen.delete(p.id);
          open.delete(p.id);
          const what = `its deposit is on this chain in block ${h}: taken again from that block, counted again`;
          moved++;
          reorgs.push({ id: p.id, at: tip, what }); if (reorgs.length > 16) reorgs.shift();
          log(`[ballot] reorg: proposal ${p.id.slice(0, 16)}: ${what}`);
          break;
        }
      }
    }
    // a moved chain: no vote read before is trusted again - every open proposal reads its heights afresh
    if (moved) { votesByHeight.clear(); hashByHeight.clear(); }
    return moved;
  }

  /** A (signature, message, bond key) result, verified at most once per open proposal (kanban #1564). */
  const pairKey = (sig, msg, pk) => `${toHex(sig)}:${toHex(msg)}:${toHex(pk)}`;
  const checkedVerify = (o, sig, msg, pk) => {
    const key = pairKey(sig, msg, pk);
    if (o.checked.has(key)) return o.checked.get(key);
    let good = false; try { good = !!verify(sig, msg, pk); } catch { good = false; }
    o.checked.set(key, good);
    return good;
  };
  const boundOf = (p) => !!(proposals && typeof proposals.bound === 'function' && proposals.bound(p));
  /** 'kept' (its prefix, signed by a bond of the census), 'other' (not this proposal's), or 'junk' (no bond signed it). */
  // A BOUND PROPOSAL'S TWINS (kanban #2607, ruling #2591 (c), proposals.js twins): the same body re-signed on the same deposit is the
  // same proposal, so a vote under any twin's id counts for the one that stands for them, the seq rule across all of them
  const twinIdsOf = (p) => (boundOf(p) && typeof proposals.twins === 'function' ? proposals.twins(p.id) : [p.id]).map((x) => String(x).toLowerCase());
  // A KEYED PROPOSAL (kanban #2671, ruled 2026-11-14): published at or above its network's BALLOT_KEY_HEIGHT - its votes name their bond
  const keyedOf = (p) => !!(proposals && typeof proposals.keyed === 'function' && proposals.keyed(p));
  const keepVote = (p, o, v) => {
    const d = decodeVote(v.payload);
    // a bound proposal (kanban #2125) reads only the 80-byte seq votes, an older one only the 77-byte ones; a keyed one only keyed votes
    const keyed = keyedOf(p);
    const bound = keyed || boundOf(p);
    if (!d || d.bound !== bound || !!d.keyed !== keyed) return 'other';
    const named = (o.twins || [p.id]).filter((x) => toHex(d.idPrefix) === x.slice(0, 2 * d.idPrefix.length));
    if (!named.length) return 'other';
    const msgs = named.map((x) => (bound ? voteMessage(fromHex(x), d.choice, d.seq) : voteMessage(fromHex(x), d.choice)));
    // ONE LOOKUP, NOT THE CENSUS (kanban #2671): a keyed vote is checked only against the bond key(s) it names - junk under a proposal's
    // prefix costs one check at most, where it cost one per census bond (10,000 junk outputs x a census of 20 = 200,000 checks a block)
    if (keyed && !o.byKey) o.byKey = censusByKeyPrefix(o.census);
    const entries = keyed ? o.byKey.get(toHex(d.keyPrefix)) || [] : o.census;
    // ONE CHECK PER DISTINCT KEY, NOT PER BOND OUTPUT (kanban #4133, audit #4086): a key with N bond outputs is N census entries, and a junk
    // vote naming it was verified N times - 500 junk votes against 40 outputs of one key held a tally pass 15 s. A signature verifies under a
    // key or not, whichever output of that key it is counted for, so each distinct key is checked once
    const against = [...new Map(entries.map((b) => [toHex(b.pubkey), b])).values()];
    if (!against.length) return 'junk';
    const results = msgs.flatMap((msg) => against.map((b) => { let good = false; try { good = !!verify(d.signature, msg, b.pubkey); } catch { good = false; } return [pairKey(d.signature, msg, b.pubkey), good]; }));
    if (!results.some(([, good]) => good)) return 'junk';     // nothing remembered for junk: memory grows with kept votes only
    for (const [key, good] of results) o.checked.set(key, good);
    return 'kept';
  };
  // THE VOTE CACHE HOLDS WHAT A COUNT KEEPS, NEVER A BLOCK'S OUTPUTS (kanban #3728, audit census a8-1-1): it held every vote-shaped
  // output of every block read for an open phase until that phase ended - outputs under no proposal's prefix, outputs no bond
  // signed - so a stranger filling a phase's blocks with 80-byte "ARNK" outputs (min-difficulty blocks on testnet4) grew every
  // counting seat's heap by ~5 MB a filled block, for 1,440 blocks, and a restart read them all back. Now a block's outputs are
  // sorted when it is read, for the count reading it and for every other open count that will ask for that height, and let go:
  //   a count with its census   only the votes keepVote keeps (its prefix, signed by a bond of its census) and the junk count
  //   a count not set up yet    (its turn comes later in this pass) only the outputs under its prefixes, at most
  //                             UNSORTED_PER_BLOCK - more, and nothing is held for it: it reads that block again itself
  // Each count takes its entry once, and only the count it was sorted for (the same object - a count read again after a reorg,
  // a new twin or a new schedule reads afresh). keepVote over the kept subset answers what it answered over the whole block, in
  // the same order, so the tally is the one counted before - every honest vote counts as it did.
  const UNSORTED_PER_BLOCK = 128;
  const namedBy = (p, twins, v) => {
    const d = decodeVote(v.payload);
    const keyed = keyedOf(p);
    if (!d || d.bound !== (keyed || boundOf(p)) || !!d.keyed !== keyed) return false;
    const pre = toHex(d.idPrefix);
    return twins.some((x) => pre === x.slice(0, 2 * d.idPrefix.length));
  };
  const sortFor = (p, o, outputs) => {
    const twins = o ? o.twins : twinIdsOf(p);
    if (o && o.census) {
      const votes = []; let junk = 0;
      for (const v of outputs) { const k = keepVote(p, o, v); if (k === 'kept') votes.push(v); else if (k === 'junk') junk++; }
      return { o, twins: twins.join(), votes, junk, sorted: true };
    }
    if (o) return null;                                     // its census is not readable yet: it reads its blocks itself
    const named = [];
    for (const v of outputs) if (namedBy(p, twins, v) && named.push(v) > UNSORTED_PER_BLOCK) return null;
    return { o: null, twins: twins.join(), votes: named, junk: 0, sorted: false };
  };
  /** A block just read at `h`: its votes for `p` (counted now), and an entry for each other open count that will ask for `h`. */
  const sortBlock = (h, outputs, p, o) => {
    const m = votesByHeight.get(h) || new Map();
    for (const q of proposals.list()) {
      if (q.id === p.id || stateOf(q) !== S.COUNTING || !counted(q) || h < q.votingFrom || h > q.votingUntil - 1) continue;
      const oq = open.get(q.id);
      if (oq && oq.readTo >= h) continue;
      const e = sortFor(q, oq, outputs);
      if (e) m.set(q.id, e); else m.delete(q.id);
    }
    if (m.size) votesByHeight.set(h, m); else votesByHeight.delete(h);
    return sortFor(p, o, outputs);
  };

  /** One pass: the tip, the reorg check, then for each undecided proposal in its voting phase its census once and its new blocks. */
  async function pass() {
    if (running) return { skipped: true };
    running = true;
    let read = 0, decided = 0, reorged = 0;
    try {
      const now = Number(await tipHeight());
      if (!Number.isInteger(now) || now < 0) return { skipped: 'tip', why: 'this seat\'s chain named no tip', read: 0, decided: 0, reorged: 0 };
      tip = now;
      // THE PROPOSER CHECK OF RECORDS KEPT BEFORE THIS START (kanban #1670, proposals.js recheck): one not checked yet reads as
      // ORPHANED and is not counted; one whose census was not readable at the start is asked again here, before anything is counted
      // - on the branch of each one's own publication block (kanban #2032): this tally's block reader goes with it, and an
      // `unbonded` record not yet confirmed on its own block is read again too
      if (typeof proposals.recheck === 'function' && typeof proposals.unchecked === 'function'
        && (proposals.unchecked() || (typeof proposals.toReview === 'function' && typeof blockHashAt === 'function' && proposals.toReview()))) {
        try { await proposals.recheck(typeof blockHashAt === 'function' ? { blockHashAt } : {}); } catch (e) { log(`[ballot] the proposer check did not run: ${e.message}`); }
      }
      // A CHAIN THAT DID NOT ANSWER IS NO REORG (kanban #1152): the pass stops here - nothing taken back, orphaned or written
      try { reorged = await followReorgs(); } catch (e) {
        log(`[ballot] the chain did not answer the reorg check (${e.message}): this pass is skipped, nothing moved`);
        refreshLive();                                          // kanban #1570: the tip moved; `live` follows it from the kept outcomes
        return { tip, skipped: 'rpc', why: e.message, read: 0, decided: 0, reorged: 0 };
      }
      if (reorged) refreshLive();
      for (const listed of proposals.list().slice().sort((a, b) => a.votingFrom - b.votingFrom || a.publishedAt - b.publishedAt)) {
        // EACH RECORD AS IT IS NOW, NOT AS THE LIST AT THE TOP OF THE PASS SAW IT (kanban #3671): the list was read before this pass
        // awaited the chain for the proposals before this one (their census, their blocks); a sightings majority the peer pull
        // completed in that await (proposals.vouch -> late.agreed) left this record "late" in the old list, and the branch below
        // decided it FAILED "no census majority signed ..." on a record that held that majority - for good, while a seat whose
        // vouch landed before its pass counted it: two final outcomes for one proposal. Gone from the list meanwhile: not handled
        let p = proposals.list().find((x) => x.id === listed.id);
        if (!p) continue;
        // ITS SCHEDULE FROM THE HISTORY AT ITS PUBLICATION, AS IT IS NOW (kanban #1631, proposals.js reschedule): never the one
        // frozen at intake. Not known yet: not counted this pass. Rewritten: its count starts again on the new window.
        const sched = typeof proposals.reschedule === 'function' ? proposals.reschedule(p.id, { at: tip }) : 'same';
        if (sched === 'pending' && stateOf(p) === S.COUNTING) continue;
        if (sched === 'moved') {
          open.delete(p.id); heldOutcome.delete(p.id);         // kanban #2229: a rewritten schedule holds nothing (proposals.js drops undecided)
          p = proposals.list().find((x) => x.id === listed.id) || listed;
          log(`[ballot] proposal ${p.id.slice(0, 16)}: its schedule read again from the history at ${p.publishedAt}: ${p.repeal ? 'repeal' : 'ordinary'}, voting ${p.votingFrom}-${p.votingUntil}${stateOf(p) === S.FAILED ? ' (void)' : ''}`);
        }
        // NO SIGHTINGS QUORUM BY THE BLOCK BEFORE ITS ACTIVATION: FAILED (kanban #2700, ruling #2776): a bound proposal counts only once bonds
        // holding more than half of the census weight signed that they held it before its voting ended (proposals.js vouch); sightings only
        // grow and arrive by the peer pull, so a seat does not decide "failed" for want of them at the decide depth - it keeps pulling and
        // decides at activation_height - 1 at the latest: passed if the quorum is held by then (counted below), failed otherwise.
        if (stateOf(p) === S.COUNTING && isLate(p) && tip >= p.activationHeight - 1
          && (typeof proposals.twinOf !== 'function' || proposals.twinOf(p.id) === p.id) && (await sightedOnChain(p)) === false) {
          const outcome = { passed: false, why: `no census majority signed that it held it before its voting ended by ${p.activationHeight - 1}, the block before its activation (kanban #2432, #2700)`,
            decidedAt: tip, sightingsWeight: p.late && p.late.agreed ? p.late.agreed.weight : null };
          if (proposals.decide(p.id, outcome)) { decided++; log(`[ballot] proposal ${p.id.slice(0, 16)} FAILED at ${tip}: ${outcome.why}`); }
          open.delete(p.id); heldOutcome.delete(p.id); continue;
        }
        const onChain = isLate(p) ? await sightedOnChain(p) : null;   // kanban #4089: a late record of a version-40 proposal is counted
        if (stateOf(p) !== S.COUNTING || !(counted(p) || (onChain === true && typeof proposals.standsInGroup === 'function' && proposals.standsInGroup(p.id)))) { open.delete(p.id); heldOutcome.delete(p.id); continue; }       // decided, orphaned, or void (#1840): not counted
        // THE VERSION IN FORCE AT ITS PUBLICATION (ruling #5242 Q1), read once: until it is, the proposal is not decided
        if (depthVersionAt && depthVersionHeld && !byHeight(p) && depthVersionHeld(p.networkId, p.publishedAt) === undefined) {
          try { await depthVersionAt(p.networkId, p.publishedAt); } catch { /* the next pass */ }
        }
        const rule = ruleOf(p);
        if (rule.pending) continue;
        if (rule.invalid) {                                     // invalid on its face (kanban #1196): never counted
          open.delete(p.id);
          if (!invalidLogged.has(p.id)) { invalidLogged.add(p.id); log(`[ballot] proposal ${p.id.slice(0, 16)}: activation ${p.activationHeight} is fewer than ${rule.minDepth} blocks after its last voting block (${p.votingUntil - 1}): invalid on its face, not counted`); }
          continue;
        }
        // ITS SCHEDULE NOT KNOWN YET (kanban #1842): a proposal activating by its publication is undecided here, so whether it is a
        // repeal (its voting window) is not known either - not counted, and so never decided, on a window it may not have
        if (!api.historyAt(p.networkId, p.publishedAt, bodyOf(p).class)) continue;
        if (tip < p.votingFrom) continue;                       // review: votes are not counted yet (27A.7.4)
        let o = open.get(p.id);
        // a window that moved (rescheduled, kanban #1842) is counted afresh from its own first block
        if (o && (o.from !== p.votingFrom || o.until !== p.votingUntil)) { open.delete(p.id); o = null; }
        // a twin taken since its count began (kanban #2607): its votes in the blocks read already were passed over - read them again
        const twins = twinIdsOf(p);
        if (o && (o.twins || []).join() !== twins.join()) { open.delete(p.id); o = null; }
        if (!o) { o = { from: p.votingFrom, until: p.votingUntil, readTo: p.votingFrom - 1, readHash: null, census: null, votes: [], checked: new Map(), result: null, dirty: true, twins }; open.set(p.id, o); }
        // THE CENSUS AT ITS PUBLICATION (27A.7.3: "the census is snapshotted when the proposal is published"), read once
        if (!o.census) {
          let c = null;
          try { c = await censusAt(p.networkId, p.publishedAt); } catch (e) { log(`[ballot] ${p.id.slice(0, 16)}: no census at ${p.publishedAt} yet: ${e.message}`); }
          if (!c) continue;
          o.census = c; o.dirty = true;
        }
        // ITS VOTING PHASE'S BLOCKS, from where it stopped, up to the tip - each height read once for every proposal
        const last = Math.min(tip, p.votingUntil - 1);
        const fromTo = o.readTo, fromHash = o.readHash;
        while (o.readTo < last && read < maxBlocksPerPass) {
          const h = o.readTo + 1;
          // A CACHED HEIGHT IS USED ONLY WHILE ITS BLOCK IS STILL THIS SEAT'S (kanban #2019): its hash is asked again, and a
          // block that changed is read afresh - so a count's votes always come from the chain its anchor (the last block read)
          // is on, whatever the reorg checks saw before
          const cached = votesByHeight.get(h), e = cached && cached.get(p.id);
          let mine = e && e.twins === o.twins.join() && (!e.o || e.o === o) ? e : null;
          if (mine && typeof blockHashAt === 'function') {
            const now = await blockHashAt(h);
            if (!now) break;                                                 // above this seat's tip after all: the next pass
            if (String(now).toLowerCase() !== hashByHeight.get(h)) { votesByHeight.delete(h); hashByHeight.delete(h); mine = null; }
          }
          if (!mine) {
            // the block's hash first, and its votes from THAT block: the hash the count is later held to is the block it read
            const hash = typeof blockHashAt === 'function' ? await blockHashAt(h) : null;
            if (typeof blockHashAt === 'function' && !hash) break;          // above this seat's tip after all: the next pass
            const outputs = await votesAt(h, hash || undefined); read++;
            const at = hash ? String(hash).toLowerCase() : null;
            if (hashByHeight.has(h) && hashByHeight.get(h) !== at) votesByHeight.delete(h);   // sorted from another block: gone
            hashByHeight.set(h, at);
            mine = sortBlock(h, outputs, p, o);                              // kanban #3728: the block's outputs are let go here
          } else if (!mine.sorted) mine = sortFor(p, o, mine.votes);       // held under its prefix before its census was read
          if (votesByHeight.has(h)) { const m = votesByHeight.get(h); m.delete(p.id); if (!m.size) votesByHeight.delete(h); }
          // ONLY ITS OWN VALID VOTES ARE KEPT (kanban #1564): a stranger who knows a public proposal id could fill blocks of its
          // phase with vote outputs under its prefix and junk signatures, and every later block with a vote re-ran the tally over
          // all of them against every bond. Now each vote is checked once against the census (sortBlock, keepVote) - another
          // proposal's vote is not kept, a vote no bond signed is dropped by count, and the (signature, bond) results of a kept
          // vote are remembered so the tally below never verifies a pair again
          for (const v of mine.votes) { o.votes.push(v); o.dirty = true; }
          if (mine.junk) log(`[ballot] ${p.id.slice(0, 16)}: ${mine.junk} vote(s) at ${h} signed by no bond of its census: dropped`);
          o.readTo = h; o.readHash = hashByHeight.get(h) || null;
        }
        // THE BLOCKS OF ONE PASS ARE ONE CHAIN (kanban #1633): each block's hash was asked on its own, a few RPC awaits apart, so
        // a reorg landing between two reads left the abandoned branch's votes in the count while readHash (the last block, on
        // the new branch) said nothing moved - and the outcome was written on them, with an anchor no later check ever doubts.
        // Every height this pass added (and the block it went on from) is asked once more: one that differs, or is above the
        // tip now, means the count is not this chain's - it is dropped with the vote cache and its phase is read again next pass
        if (typeof blockHashAt === 'function' && o.readTo > fromTo) {
          // THE FIRST BLOCKS OF A PHASE ARE HELD TO ITS PUBLICATION BLOCK TOO (kanban #2414): the reorg check asks a proposal's
          // publication block only while nothing of its phase is read ('published'); from its first read block on it holds the
          // count to readHash alone. A reorg landing after that check and before this pass's first reads (its census is read
          // in between - minutes when cold) put the census and the phase on a branch without the deposit, readHash named that
          // branch, and every later check answered 'same': counted, PASSED and live here, orphaned at a seat that first looked
          // after the reorg. So when this pass read the phase's first blocks (no block to go on from), the publication block is
          // asked once more: another block there orphans it, as the reorg check would; above the tip, the count is dropped
          if (!fromHash && p.blockHash) {
            const pub = await blockHashAt(p.publishedAt);      // throws on an RPC error: the pass stops, nothing written
            if (!pub || String(pub).toLowerCase() !== String(p.blockHash).toLowerCase()) {
              open.delete(p.id); votesByHeight.clear(); hashByHeight.clear(); reorged++;
              const what = pub && proposals.orphan(p.id, { at: tip }) ? 'its publication block left this chain before its phase was read: orphaned, kept with its bytes'
                : 'the chain changed while its phase was read: its votes are read again';
              reorgs.push({ id: p.id, at: tip, what }); if (reorgs.length > 16) reorgs.shift();
              log(`[ballot] reorg: proposal ${p.id.slice(0, 16)}: ${what}`);
              continue;
            }
          }
          let broken = false;
          for (let h = fromHash ? fromTo : fromTo + 1; h <= o.readTo && !broken; h++) {
            const want = h === fromTo ? fromHash : hashByHeight.get(h);
            const now = await blockHashAt(h);                 // throws on an RPC error: the pass stops, nothing written
            if (!now || !want || String(now).toLowerCase() !== want) broken = true;
          }
          if (broken) {
            open.delete(p.id); votesByHeight.clear(); hashByHeight.clear(); reorged++;
            const what = 'the chain changed while its phase was read: its votes are read again';
            reorgs.push({ id: p.id, at: tip, what }); if (reorgs.length > 16) reorgs.shift();
            log(`[ballot] reorg: proposal ${p.id.slice(0, 16)}: ${what}`);
            continue;
          }
        }
        if (o.dirty) {
          // a MONEY vote counts bonds of rule 1's age at publication (kanban #1335): the network's funding season
          // a BOUND proposal (kanban #2125/#2562) is read by seq: the highest seq per bond inside the phase
          o.result = tally({ proposal: { class: CLASS[p.class] }, standing: { id: fromHex(p.id), votingFrom: p.votingFrom, votingUntil: p.votingUntil, publishedAt: p.publishedAt,
              twins: o.twins.filter((x) => x !== p.id).map(fromHex) },
            census: o.census, votes: o.votes, verify: (sig, msg, pk) => checkedVerify(o, sig, msg, pk), ageBlocks: (() => { try { return fundingScheduleFor(fromHex(p.networkId)).season; } catch { return null; } })(),
            bound: keyedOf(p) || boundOf(p), keyed: keyedOf(p) });
          o.dirty = false;
        }
        // DECIDED ONCE: the whole phase read, and its last block deep enough - no later than the block before its activation
        // (a round created at the activation height must already find the new config live here, or it would be taken under
        // the old one and refused later, mid-flight), and never less than `minDecideDepthFor` deep (kanban #1152: a one- or
        // two-block reorg moves no outcome; a repeal's cooldown, 27A.7.6, leaves room for exactly that) - for a proposal published
        // at or after the network's BALLOT_DEPTH_HEIGHT; an older one keeps the old rule, depth 1 at least (kanban #1196)
        const depth = Math.max(rule.minDepth, Math.min(decideDepthFor(p.networkId), p.activationHeight - p.votingUntil + 1));
        // a count held to the chain names the block it ends on (its anchor); without one nothing is written
        if (typeof blockHashAt === 'function' && !o.readHash) continue;
        if (o.readTo >= p.votingUntil - 1 && tip >= p.votingUntil - 2 + depth) {
          // THE TWIN SET IS THE ONE HELD AT THE DECISION (kanban #3605): the list above was read before this pass awaited the
          // chain (its census - minutes when cold - and its phase's blocks); a twin taken by POST /proposal or the peer pull in
          // that await found the group still COUNTING, so the #2629 undecide did not run. Deciding on the old list left the new
          // twin's votes out for good (decided once, the group never counted again) while a seat that held the twin before its
          // decision counted them: two final outcomes for one proposal. A list that moved drops the count; the next pass reads
          // the phase again with every twin
          if (twinIdsOf(p).join() !== (o.twins || []).join()) { open.delete(p.id); continue; }
          // ITS ANCHOR: the last voting block's hash - it commits to the publication, the census and every vote below it
          const outcome = { ...tallyJson(o.result), decidedAt: tip, census: o.census.length,
            anchor: o.readHash ? { height: o.readTo, hash: o.readHash } : null };
          // kanban #4089 (ruling #4402 2): at 40 the sightings quorum is the bonds that voted, any choice, in the phase - more than half the weight
          const fortyRule = await sightedOnChain(p);
          if (fortyRule === null) continue;                       // its census is not readable yet: decided at a later pass
          if (fortyRule) {
            const seen = BigInt(o.result.yesSats) + BigInt(o.result.noSats) + BigInt(o.result.abstainSats), total = BigInt(o.result.totalSats);
            outcome.sightingsRule = 'keyed votes in the phase (kanban #4089)';
            outcome.sightingsWeight = String(seen);
            if (outcome.passed && !(seen * 2n > total)) Object.assign(outcome, { passed: false, why: `bonds holding ${seen} of ${total} sat voted in its phase, not more than half of the census weight (kanban #4089, ruling #4402)` });
          }
          if (proposals.decide(p.id, outcome)) {
            decided++;
            log(`[ballot] proposal ${p.id.slice(0, 16)} ${outcome.passed ? 'PASSED' : 'FAILED'} at ${tip}: turnout ${outcome.turnoutPct} %, approval ${outcome.approvalPct} % `
              + `(yes ${outcome.yesSats}, no ${outcome.noSats}, abstain ${outcome.abstainSats} of ${outcome.totalSats} sat)`);
          }
          open.delete(p.id);
        }
      }
      // THE VOTE CACHE BELOW EVERY OPEN PHASE IS LET GO: no undecided proposal will ask for those heights again
      const floor = Math.min(...[...open.keys()].map((id) => { const p = proposals.list().find((x) => x.id === id); return p ? p.votingFrom : Infinity; }));
      for (const h of [...hashByHeight.keys()]) if (h < floor) { votesByHeight.delete(h); hashByHeight.delete(h); }
      // and what was sorted for a count that is gone (decided, read again, rescheduled) or for a proposal no longer counted (#3728)
      const counting = new Set(proposals.list().filter((x) => stateOf(x) === S.COUNTING).map((x) => x.id));
      for (const [h, m] of votesByHeight) {
        for (const [id, e] of m) if (e.o ? open.get(id) !== e.o : !counting.has(id)) m.delete(id);
        if (!m.size) votesByHeight.delete(h);
      }
      refreshLive();
      return { tip, read, decided, reorged };
    } finally {
      running = false;
      // kanban #2266: whatever the pass decided or wherever the tip went before it threw, `live`/`spans` follow it now
      try { refreshLive(); } catch (e) { log(`[ballot] the live config could not be rebuilt (${e.message}): rebuilt on the next read`); livesAt = null; }
    }
  }

  /** The phase of a kept proposal at the tip (27A.7.4): review, voting, cooldown, activated, failed - or void (27A.7.2). */
  const phaseOf = (p) => {
    // a twin (kanban #2607) is in the phase of the twin that stands for it
    const stands = typeof proposals.twinOf === 'function' ? proposals.twinOf(p.id) : p.id;
    if (stands && stands !== p.id) { const q = proposals.list().find((x) => x.id === stands); if (q) return phaseOf(q); }
    if (stateOf(p) === S.ORPHANED) return 'orphaned';
    if (isLate(p)) return p.late && Number.isFinite(p.late.at) && p.late.at < p.votingUntil ? 'sightings' : 'late';   // kanban #2432; #2700: held in time here, waiting for a census majority's sightings
    if (!counted(p)) return 'void';
    if (!p.decided && ruleOf(p).invalid) return 'invalid';
    if (!p.decided) return tip !== null && tip >= p.votingFrom ? 'voting' : 'review';
    if (!p.decided.passed) return 'failed';
    if (tip === null || tip < p.activationHeight) return 'cooldown';
    const l = livesNow().get(p.networkId);
    if (bodyOf(p).class === CLASS.SOURCES) return liveConfig({ genesis: SOURCES_GENESIS, passed: passedSources(p.networkId), height: tip }).void.some((v) => toHex(v.id) === p.id) ? 'void' : 'activated';
    return l && l.void.some((v) => toHex(v.id) === p.id) ? 'void' : 'activated';
  };
  const historyJson = (h) => h.map((x) => ({ configHash: toHex(x.configHash), config: x.config ? toHex(x.config) : null, since: x.since, by: x.by ? toHex(x.by) : null }));

  const api = {
    pass,
    get tip() { return tip; },
    /** The last reorg checks that moved something (newest last), for GET /proposals. */
    reorgs: () => reorgs.slice(),
    /** GET /proposals: each kept proposal with its phase and its tally - the decided one, or the running count of its phase. */
    list: () => proposals.list().map((p) => {
      const o = open.get(p.id);
      const t = p.decided ? p.decided : o && o.result ? { ...tallyJson(o.result), running: true } : null;
      return { ...p, phase: phaseOf(p), tally: t };
    }),
    /** GET /config for a network: the config live at the tip (27A.7.5), since when and by which proposal, and its history. */
    live(net) {
      // kanban #1751: no tip yet, and a kept proposal could have moved the config - nothing is said rather than genesis
      if (tip === null && networks().has(net)) return null;
      // kanban #4076: a proposal activating at or below the tip is undecided here - the config live at the tip is not known
      { const u = undecidedFrom(net); if (u !== null && tip >= u) return null; }
      const l = livesNow().get(net) || liveConfig({ genesis: genesisFor(net), passed: [], height: tip === null ? 0 : tip });
      const now = l.history[l.history.length - 1];
      return { network: net, tip, configHash: toHex(l.configHash), since: now.since, by: now.by ? toHex(now.by) : null,
        history: historyJson(l.history), void: l.void.map((v) => ({ id: toHex(v.id), why: v.why })) };
    },
    /** GET /market-sources: the hosts live at the tip, since when and by which proposal, and what came before. */
    sources(net) {
      const l = liveConfig({ genesis: SOURCES_GENESIS, passed: passedSources(net), height: tip === null ? 0 : tip });
      const now = l.history[l.history.length - 1];
      return { network: net, tip, hosts: decodeHostList(now.config), entries: decodeSourceList(now.config), configHash: toHex(now.configHash), since: now.since, by: now.by ? toHex(now.by) : null,
        history: l.history.map((x) => ({ hosts: decodeHostList(x.config), since: x.since, by: x.by ? toHex(x.by) : null })) };
    },
    /** The hosts a round of census height `height` may read. */
    hostsAt: (net, height) => hostsLiveAt({ passed: passedSources(net), height }),
    /** And each one's example and init code. */
    entriesAt: (net, height) => entriesLiveAt({ passed: passedSources(net), height }),
    /** The history over every passed proposal, for the serving rule (ballot-chain.js configServesRound). */
    spans: (net) => {
      const h = (spansAll.get(net) || liveConfig({ genesis: genesisFor(net), passed: [], height: 0 })).history;
      // kanban #4076: from the lowest undecided activation on, no config is known here (the unknown span serves no round)
      const u = undecidedFrom(net);
      return u === null ? h : [...h.filter((x) => x.since < u), { configHash: UNKNOWN_SPAN, config: null, since: u, by: null, unknown: true }];
    },
    /** kanban #4076: the lowest activation height of a proposal still undecided here (no config is known from it on), or null. */
    undecidedFrom,
    /**
     * The history live at `height`, for reading a repeal (proposals.js historyFor) - or null while a proposal that would
     * activate by then is still undecided here (its outcome is not known yet, so neither is the history).
     */
    historyAt(net, height, cls = null) {
      const sources = cls === CLASS.SOURCES;
      // (one invalid on its face is never decided, so it holds nothing up)
      // a record whose proposer is not checked yet (kanban #1670) may be a PASSED one: its outcome is not known here yet either
      // (kanban #1865: only one stored OPEN and activating by `height` - a decided one is held with its outcome, see proposals.js)
      const pending = (typeof proposals.openUnchecked === 'function' ? proposals.openUnchecked(net, height) > 0
        : typeof proposals.unchecked === 'function' && proposals.unchecked(net) > 0)
        || proposals.list().some((p) => p.networkId === net && stateOf(p) === S.COUNTING && counted(p) && !ruleOf(p).invalid && p.activationHeight <= height && (bodyOf(p).class === CLASS.SOURCES) === sources);
      if (pending) return null;
      return sources ? liveConfig({ genesis: SOURCES_GENESIS, passed: passedSources(net), height }).history : liveConfig({ genesis: genesisFor(net), passed: passedOf(net), height }).history;
    },
  };
  return api;
}
