// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHO MAY HOLD THIS ROUND: the daemon's own answer, from the chain.
//
// Everything letter 15 built was library code with no caller. Measured at the
// start of this slice: not one file under any `src/` called `scanCensus`,
// `resolveCensus`, `deriveCensus` or `commitCensus`, so a node could serve
// rounds without ever asking Bitcoin who was bonded - the census was a thing
// the tests did.
//
// This is the caller, and it is the ONLY one. Eligibility is not re-decided
// here: this fetches a chain view, hands it to `deriveCensus` with the curve
// the census needs, and hands what comes back to `selectCommittee`. Every rule
// - the marker, the template, the floor, the roles, the version, spentness,
// depth, and the network's minimum census - lives where it already lived. A
// second implementation of any of them here is exactly the divergence 5A.2
// exists to prevent, and the guard test in `round.test.js` counts the files
// that reach the census the same way it counts the files that reach the core.
import { tableAnchorOf } from '../../arena-protocol/src/known-game.js';
import { deriveCensus, censusRootOf, censusReadsStep, meetsCensusMinimum } from '../../arena-protocol/src/census.js';
import { ROLES } from '../../arena-protocol/src/constants.js';
import { presignedBond, roundPresigPlan } from '../../arena-protocol/src/slash-presig.js';
import { standingKeysName } from '../../arena-protocol/src/census-key.js';
import { dropsAbsent, withoutAbsent, absenceWithinCap, presenceWindow, censusTimeMs, ABSENT_WHY } from '../../arena-protocol/src/presence.js';
import { stallsOut, STALLED_WHY } from '../../arena-protocol/src/stall.js';
import { runsHostingRule, hostingRootCandidates, withHostingStanding, hostingDayOf, HOSTING_DAY_MS } from '../../arena-protocol/src/hosting-standing.js';
import { selectCommittee, drawCommittee, drawPanels, slotsForRole, drawAttestors } from '../../arena-protocol/src/sortition.js';
import { drawHeartbeat, hasHeartbeats, heartbeatCloseMs } from '../../arena-protocol/src/heartbeat.js';
import { decodeRoundContract, roundId as roundIdOfContract } from '../../arena-protocol/src/contracts.js';
import { receiptsNeeded } from '../../arena-protocol/src/threshold.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { blockHashOf, merkleBranchOf, hash256 } from '../../arena-protocol/src/chain.js';
import { positionIn, branchIn, isPartialBlock } from '../../arena-protocol/src/partial-view.js';
import { networkOf, namesNoDraw, SEATED_GUARDIAN_VERSION } from '../../arena-protocol/src/constants.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { guardianPayoutKeyOf } from '../../arena-protocol/src/guardian-payout.js';
import { timed } from './slow.js';
import { contractName, isRoundOf } from './round-contract.js';
import { committeeSeedFromBeacon, beaconFromChain, beaconIsTheChains } from '../../arena-protocol/src/beacon.js';
import { findPublication, publicationIsBeforeBeacon, publicationLeadHolds, headerTimeMs } from '../../arena-protocol/src/publication.js';
import { seriesPublicationPayload, seriesPublicationSigned, findSeriesPublication as findSeriesPublicationIn } from '../../arena-protocol/src/series.js';
import { commitmentsOf } from '../../arena-protocol/src/tx.js';

// A BLOCK'S COMMITMENTS, READ ONCE PER BLOCK (2026-10-15: "Do everything you can to lower the load"; profiled on a testnet4
// seat: 22.9 % of its main thread was series.js findSeriesPublication - parse and hash every transaction of a ~2,600-block view -
// asked again for every round of the 8 s grids, whose chain check is kept per committee time, so per round). The blocks are one
// shared object each (main.js blockCache), so their commitments - the OP_RETURN payloads, as hex - are kept beside each block
// object and a series' publication is a set lookup per block. The same answer as findSeriesPublication: the first block of the
// view whose transactions commit the series' payload, by height.
const commitmentsKept = new WeakMap();      // block object -> Set of its transactions' commitment payloads (hex)
/** Read a block's commitments ahead of the first chain check that asks for them (kanban #6104). */
export const warmCommitments = (block) => { blockCommitments(block); };
export const commitmentsRead = (block) => commitmentsKept.has(block);
export function blockCommitments(block) {
  let got = commitmentsKept.get(block);
  if (!got) {
    got = new Set();
    for (const raw of block.transactions || []) {
      let tx; try { tx = parseTransaction(raw); } catch { continue; }
      for (const p of commitmentsOf(tx)) got.add(toHex(p));
    }
    commitmentsKept.set(block, got);
  }
  return got;
}
// `signed` (kanban #4284, ruling #4447): a version-40 series' rule (Round#seriesPublicationRule) - a block carrying the payload counts only
// when one of its carriers is a transaction the creator signed; that block's transactions are then read, and { tx, height } answered
export function findSeriesPublication(view, seriesIdBytes, { signed = null } = {}) {
  if (!view || !Array.isArray(view.blocks) || !Number.isInteger(view.firstHeight)) return null;
  const want = toHex(seriesPublicationPayload(seriesIdBytes));
  for (let i = 0; i < view.blocks.length; i++) {
    if (!blockCommitments(view.blocks[i]).has(want)) continue;
    if (typeof signed !== 'function') return { height: view.firstHeight + i };
    const pub = findSeriesPublicationIn({ firstHeight: view.firstHeight + i, blocks: [view.blocks[i]] }, seriesIdBytes, { signed });
    if (pub) return pub;
  }
  return null;
}
import { isOldTestnet4Id, isOldTestnet4Series, OLD_TESTNET4_SERIES_CENSUS_FROM } from '../../arena-protocol/src/old-series.js';
import { bondSetFor } from './curve.js';
import { schnorr } from './schnorr.js';

/**
 * WHERE THE BLOCKS COME FROM, AND THEY ARE NOT INVENTED HERE.
 *
 * The same shape as `verify.js`'s randomness: a node given no chain view says
 * so and holds no round, rather than deriving a census from what it happens to
 * remember. 5A.2 makes the census a function of Bitcoin, and a function of
 * something else is a different census - the divergence the whole section
 * exists to remove.
 */
export const NO_CHAIN_VIEW = () => undefined;

/**
 * AND WHERE THE BEACON COMES FROM, which is not here either.
 *
 * 5A.5's seed is `H(roots || round_id || round_randomness)` and the randomness
 * is the network's `randomness_source` - `bitcoin-block-hash` on every network
 * this build knows. A node given none assigns nobody: "I have no beacon" and
 * "the committee is whatever the contract says" must never be the same answer,
 * because the second is the grinding attack.
 */
export const NO_BEACON = () => undefined;

/**
 * WHERE THE OTHER SIGNER NODES OF A COMMITTEE ANSWER, off their own advertisements.
 *
 * A committee is keys; a key is not an address. The census entry of each signer node
 * carries the signed advertisement from its bond, and its `endpoint` is where
 * that signer node says it answers - the socket form (`ws://`), turned into the HTTP
 * base the doors are on. This node is never its own peer, and a signer node that
 * advertised nowhere is left out rather than guessed at. One rule, used by
 * the payout path and the close alike.
 *
 * ITS ANNOUNCED ADDRESS FIRST (kanban #757): `endpointOf(entry)`, when given, is the address book's (address-book.js): the
 * node's newest valid signed address announcement, else its advert endpoint. A node whose quick tunnel restarted is dialed
 * at its new address, not the dead one its bond names (measured 2026-10-28: drawn in 67 rounds, advert host gone). Without
 * one, or for a node with no announcement, the advert endpoint as before.
 */
export function endpointsOf(committee, selfPubkey, endpointOf = null) {
  const self = selfPubkey ? toHex(selfPubkey) : null;
  const found = new Set();
  for (const e of committee || []) {
    if (!e || !e.advert || !e.advert.endpoint) continue;
    if (self && toHex(e.pubkey) === self) continue;
    let at = e.advert.endpoint;
    // KANBAN #3082 (feedback #361, a gap in #2856): the address book answers null for an endpoint it refuses - that is no dial
    if (endpointOf) { let r; try { r = endpointOf(e); } catch { r = at; /* a resolver that throws: the advert, as before */ } if (!r) continue; at = r; }
    found.add(String(at).replace(/^ws(s?):/, 'http$1:').replace(/(?<!\/)\/+$/, ''));
  }
  return [...found];
}

/**
 * THE SAME ENDPOINTS WITH THE MEMBER EACH ONE IS (kanban #4088): [{ url, key }] (key hex), so a peer's GET /dkg answer is kept only as
 * that member's own deal - a member serving a deal in another member's name is refused.
 */
export function endpointKeysOf(committee, selfPubkey, endpointOf = null) {
  const out = [];
  for (const e of committee || []) {
    if (!e || !e.pubkey) continue;
    for (const url of endpointsOf([e], selfPubkey, endpointOf)) out.push({ url, key: toHex(e.pubkey) });
  }
  return out;
}

/** THE ONE REFUSAL A NODE THAT READS NO CHAIN GIVES FOR A ROUND'S CENSUS - and POST /round's for a paying round (RULED 2026-09-25). */
export const NO_CHAIN_VIEW_WHY = 'this node has no chain view for that round, so it cannot say who is bonded';

// THE TXID INDEX PER BLOCK, NOT PER VIEW (kanban #3236, a seat's heap snapshot: one full index per view held every txid of every view at once):
// a block's own index is built once and shared by every view that holds the block; a view keeps only the answers asked of it
// ONE TXID BUFFER PER BLOCK (kanban #3238): a 32-byte buffer per txid was one malloc'd backing store per transaction of every kept block
// (measured at 1.7 M txs: 220 B/tx of glibc heap, now 43, and the index's RSS 911 MB, now 287); `ids` holds them all, 32 bytes each in block order
const WHERE_OF_BLOCK = new WeakMap();          // block -> { ids, at: txid hex -> position } | null (a transaction that does not parse)
function whereInBlock(block) {
  let w = WHERE_OF_BLOCK.get(block);
  if (w === undefined) {
    try {
      const txs = block.transactions || [];
      const ids = new Uint8Array(txs.length * 32);
      const at = new Map();
      txs.forEach((raw, position) => { const t = parseTransaction(raw).txid; ids.set(t, position * 32); at.set(toHex(t), position); });
      w = { ids, at };
    } catch { w = null; }
    WHERE_OF_BLOCK.set(block, w);
  }
  return w;
}
// a block's txids as one array of views into its buffer, made when a proof first asks for them and kept with the index (TREE_OF is keyed by it)
const txidsOf = (w) => w.txids || (w.txids = Array.from({ length: w.ids.length / 32 }, (_, i) => w.ids.subarray(i * 32, i * 32 + 32)));
const whereOf = new WeakMap();                 // chain view, or its shared list -> txid hex -> { block, txids, position } | null, the answers asked for
export function whereInView(view, hex) {
  // views of the same blocks hold one frozen list (chain-rpc.js sharedBlocksOver, kanban #5530), and one set of answers with it
  const of = view && Object.isFrozen(view.blocks) && Array.isArray(view.blocks) ? view.blocks : view;
  const kept = of && typeof of === 'object' ? (whereOf.get(of) || whereOf.set(of, new Map()).get(of)) : null;
  if (kept && kept.has(hex)) return kept.get(hex) || undefined;
  let found = null;
  const blocks = view && Array.isArray(view.blocks) ? view.blocks : [];
  for (let i = blocks.length - 1; i >= 0 && !found; i--) {
    const w = blocks[i] && typeof blocks[i] === 'object' ? whereInBlock(blocks[i]) : null;
    const position = w ? w.at.get(hex) : undefined;
    if (position !== undefined) found = { block: blocks[i], txids: txidsOf(w), position };
  }
  if (kept) kept.set(hex, found);
  return found || undefined;
}

/** A chain view's transactions by txid, indexed once per view object (censusFor). */
const TXIDS_OF_VIEW = new WeakMap();
// A block's transactions by txid (kanban #3010), from the block's one txid index (whereInBlock) - not a second map of its own (kanban #3238:
// TXIDS_OF_BLOCK held another hex string per txid of every kept block beside WHERE_OF_BLOCK's). A block with a transaction that does not
// parse has no index; its transactions are read one by one, as before, and not kept.
function txidsOfBlock(block) {
  const w = whereInBlock(block);
  const txs = block.transactions || [];
  if (w) return { get: (hex) => { const at = w.at.get(hex); return at === undefined ? undefined : txs[at]; }, *[Symbol.iterator]() { for (const [hex, at] of w.at) yield [hex, txs[at]]; } };
  const m = new Map();
  for (const raw of txs) { try { m.set(toHex(parseTransaction(raw).txid), raw); } catch { /* not one */ } }
  return m;
}
// A CENSUS THAT DID NOT MATCH ITS ROUND'S ROOT, kept with the view it was derived from (2026-10-25, measured on testnet4: the
// day's rounds posted on a branch the chain left named roots the public chain does not give; every listing derived their
// series' census again, each a few seconds of curve math, and all seven test host seats sat at 100 % CPU with full accept queues).
// KEPT WITH THE BLOCK AT THE CENSUS HEIGHT, NOT A MINUTE (measured 22:40Z: eight such series, ~3.5 s each, derived again on the next listing
// after the minute or the next block - a lobby listing took 27-39 s): a census reads the blocks up to its height, so the refusal holds
// while that block is the same object in the view - a view extended at its tip keeps it; a reorganised one is read anew, and asks again.
const REFUSED_AT_BLOCK = new WeakMap();
// THE CENSUS BLOCK'S HASH, once per block object (kanban #1373): the memory key of a census names the block it was read under
const HASH_OF_BLOCK = new WeakMap();
const hashOfBlock = (b) => { let h = HASH_OF_BLOCK.get(b); if (!h) { h = toHex(blockHashOf(b.header)); HASH_OF_BLOCK.set(b, h); } return h; };

const blockAtCensus = (view, contract) => {
  const i = Number(contract.censusHeight) - view.firstHeight;
  const b = Number.isInteger(i) && i >= 0 && i < view.blocks.length ? view.blocks[i] : null;
  return b && typeof b === 'object' ? b : null;
};

// A CENSUS AS STORED: JSON, its bytes and bigints marked (the page keeps an entry the same way)
export const censusReplacer = (k, v) => (v instanceof Uint8Array ? { u8: toHex(v) } : typeof v === 'bigint' ? { big: String(v) } : v);
// ONE BYTE ARRAY PER VALUE, NOT PER MENTION (kanban #5953): a census read back from the store made a new Uint8Array (and ArrayBuffer) for
// every byte field of every entry. Measured on a seat store copy: 64 kept censuses held 161,581 byte arrays of only 1,238 distinct values
// (each entry names its ~35 hosted games twice, in the entry and in its advertisement), heap snapshots of a 42c seat ~600k small
// ArrayBuffers and 78-108 MB in censuses and committees, and the kept committees (~15 KB an entry) held the arrays of every census read
// they were drawn on. A value already revived and still referenced is handed out again; the map holds it weakly, so it keeps nothing
// alive. Same bytes, same own buffer (offset 0, its own length) as before. Census bytes are never written in place: a census in
// Roster.censuses was already one object shared by every caller.
const BYTES_REVIVED = new Map();
const BYTES_GONE = new FinalizationRegistry((hex) => { const r = BYTES_REVIVED.get(hex); if (r && r.deref() === undefined) BYTES_REVIVED.delete(hex); });
export function revivedBytes(hex) {
  const r = BYTES_REVIVED.get(hex);
  const had = r && r.deref();
  if (had) return had;
  const b = Uint8Array.from(Buffer.from(hex, 'hex'));
  BYTES_REVIVED.set(hex, new WeakRef(b));
  BYTES_GONE.register(b, hex);
  return b;
}
export const censusReviver = (k, v) => (v && typeof v === 'object' && typeof v.u8 === 'string' && Object.keys(v).length === 1 ? revivedBytes(v.u8)
  : v && typeof v === 'object' && typeof v.big === 'string' && Object.keys(v).length === 1 ? BigInt(v.big) : v);
/** A stored census's text as censusReviver reads it, without its call per value (kanban #6104: 50-94 ms of the loop for each one read back). */
export function censusFromText(text) {
  const revive = (v) => {
    if (v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) { for (let i = 0; i < v.length; i++) if (typeof v[i] === 'object') v[i] = revive(v[i]); return v; }
    let keys = 0; for (const k in v) { keys++; if (v[k] !== null && typeof v[k] === 'object') v[k] = revive(v[k]); }
    if (keys === 1) { if (typeof v.u8 === 'string') return revivedBytes(v.u8); if (typeof v.big === 'string') return BigInt(v.big); }
    return v;
  };
  return revive(JSON.parse(text));
}
function readKeptCensus(round, key) {
  const db = round && round.db;
  if (!db) return null;
  try {
    const row = db.prepare('SELECT body FROM census_kept WHERE key = ?').get(key);
    return row ? censusFromText(row.body) : null;
  } catch { return null; }
}
function keepCensus(round, key, census) {
  const db = round && round.db;
  if (!db) return;
  try { db.prepare('INSERT OR REPLACE INTO census_kept (key, body, kept_ms) VALUES (?, ?, ?)').run(key, JSON.stringify(census, censusReplacer), Date.now()); }
  catch { /* kept in memory only */ }
}

/**
 * THE CENSUS A VIEW GIVES FOR A CONTRACT, derived as every census of this node is (5A.2): the view's transactions indexed by
 * txid once per view, `deriveCensus` with this network's bond set and the BIP-340 check of advertisement updates and
 * re-affirmations. The roster's `censusFor` calls it for a round; the ballot's tally (ballot-tally.js, via main.js) for the
 * bonds active at a proposal's publication height (§27A.7.3) - one derivation, so a vote is weighed by the census a round
 * would draw from. `readFrom`: the part of the view the scan reads (PICK B's slice), the whole view by default. `standingKeys`: the
 * census keys standing on this chain, and any cache of the answer must name them (census-key.js standingKeysName).
 */
/**
 * THE ROUND'S GUARDIAN POOL (§22A v4.6.4), by node key: from SEATED_GUARDIAN_VERSION the guardians its federation's record seats
 * (`seated`: the record store's, null when this seat holds no record - then, as below the version, the census nodes whose
 * advertisement names the federation), and after them a draining predecessor's seated guardians (`drain`).
 */
export function guardianPoolOf({ contract, census, seated = null, drain = [] }) {
  const fid = toHex(contract.federationId);
  const own = Number(contract.protocolVersion) >= SEATED_GUARDIAN_VERSION && Array.isArray(seated) ? seated
    : (census.entries || []).filter((e) => ((e.advert && e.advert.guardianOf) || []).some((g) => toHex(g.federationId) === fid)).map((e) => e.pubkey);
  return [...own, ...drain];
}

// A SIGNATURE CHECKED ONCE, NOT ONCE PER CENSUS (kanban #4063, measured 2026-12-02 on a live testnet4 seat's chain: every census verified
// every advertisement body and update of every bonded node in its ~8,300-block view again - BIP-340 is a pure function of its three byte
// strings, so its answer is kept by them; bounded, the oldest let go first). Anything that is not three byte strings is checked as before.
const VERIFIED_KEPT = new Map();
const VERIFIED_KEPT_MAX = 65536;
function verifyKept(sig, msg, key) {
  const bytes = sig instanceof Uint8Array && msg instanceof Uint8Array && key instanceof Uint8Array;
  const k = bytes ? `${toHex(sig)}:${toHex(msg)}:${toHex(key)}` : null;
  if (k !== null && VERIFIED_KEPT.has(k)) return VERIFIED_KEPT.get(k);
  let ok;
  try { ok = schnorr.verify(sig, msg, key); } catch { ok = false; }
  if (k !== null) {
    VERIFIED_KEPT.set(k, ok);
    if (VERIFIED_KEPT.size > VERIFIED_KEPT_MAX) VERIFIED_KEPT.delete(VERIFIED_KEPT.keys().next().value);
  }
  return ok;
}

// HOW FAR A CHAIN HAS BEEN READ AHEAD (kanban #5530): what is read of a block is kept with the block, so a view needs only the blocks after the
// ones it has in common, object by object, with the longest list read ahead from its first height
const READ_AHEAD = new Map();                  // `network:firstHeight` -> a WeakRef of that list of blocks
const READ_AHEAD_MAX = 8;
const AHEAD_OF = new WeakMap();                // that list -> { view: what its readings are kept under, upTo: how many of its blocks are read }
const FACTS_PART = 500;                        // blocks

/**
 * A VIEW READ AHEAD FOR ITS CENSUSES, OFF THE LOOP'S LONG HOLDS (kanban #4063): what every census of the view reads of its blocks, read in
 * slices of `sliceMs` with the loop given back between them (census.js censusReadsStep), so the first census of a newly read view - after a
 * restart, ~8,300 blocks on testnet4 - finds them kept. A view's later blocks are read as they arrive. Never throws.
 */
export async function warmCensusView(view, network, { sliceMs = 15 } = {}) {
  if (!view || !Array.isArray(view.blocks) || !network) return;
  const giveBack = () => new Promise((r) => setImmediate(r));
  const { blocks, firstHeight } = view, key = `${network}:${firstHeight}`;
  const last = READ_AHEAD.get(key)?.deref(), had = last && AHEAD_OF.get(last);
  let at = 0;
  if (had) while (at < had.upTo && at < blocks.length && last[at] === blocks[at]) at++;
  let ahead = had;
  if (!had || at < blocks.length) {
    ahead = { view: { blocks, firstHeight }, upTo: at };
    if (last) AHEAD_OF.delete(last);
    AHEAD_OF.set(blocks, ahead);
    READ_AHEAD.delete(key);
    READ_AHEAD.set(key, new WeakRef(blocks));
    if (READ_AHEAD.size > READ_AHEAD_MAX) READ_AHEAD.delete(READ_AHEAD.keys().next().value);
  }
  try {
    // the chain facts are one index a few chains share (census.js chainFactsKept): let go or rolled back since, they are read again here, a
    // part at a time; held, a part is a comparison
    let since = Date.now();
    for (let to = 0; to < at;) {
      to = Math.min(to + FACTS_PART, at);
      if (censusReadsStep(ahead.view, network, to - 1, 0) !== to) return;   // a block that does not parse: the census says so when it reads it
      if (Date.now() - since >= sliceMs) { await giveBack(); since = Date.now(); }
    }
    while (at < blocks.length) {
      at = censusReadsStep(ahead.view, network, at, sliceMs);
      ahead.upTo = at;
      if (at < blocks.length) await giveBack();
    }
  } catch { /* read by the census itself */ }
}

/** At most this many hosting roots not judged yet are asked for by one census derivation (kanban #4557). */
export const HOSTING_ROOTS_ASKED_AT_ONCE = 64;
/**
 * FROM PROTOCOL 41 ONLY NODES WITH HOSTING STANDING (§25B.6, kanban #3982): the census of a round of 41 is the chain census less every output of a node
 * the governing hosting root's bundle does not prove standing for (hosting-standing.js; the root: the newest duty posting's marker at or below the
 * census height, at most 3 days old). `hosting` { verdict(rootHex), dayMs } - the seat's hosting book. A root not judged yet: the census is not yet
 * (pending); a root refused here: it governs nothing. No root in force, or below 41: the census as before.
 */
export function hostingCensus(census, view, contract, hosting) {
  if (!census || !census.ok || !hosting || typeof hosting.verdict !== 'function' || !runsHostingRule(contract.protocolVersion)) return census;
  const t = censusTimeMs(view, Number(contract.censusHeight));
  // A ROOT REFUSED HERE IS PASSED OVER FOR THE NEXT (kanban #4510): a forged marker's root - no seat serves a bundle for it, or the bundle does
  // not stand - does not take the honest root's place; with none left the census is as before
  // EVERY ROOT THAT MAY STILL GOVERN IS ASKED FOR AT ONCE (kanban #4557): with only the first one not refused asked, a stranger's k forged markers
  // (one tx: "ARN" 'D' + k 'H' of the census day) were judged missing one after another - every census of 41 pending k x BUNDLE_MISSING_MS. The
  // walk goes on asking (verdict starts the background ask) past a root not judged yet, up to the first root that stands - none after it can
  // govern - and at most HOSTING_ROOTS_ASKED_AT_ONCE roots not judged yet per derivation; the governing root is chosen exactly as before
  // MORE CANDIDATES THAN THAT (kanban #8453): the walk names every one of them to the book, and the book's queue limits the work (hosting-ask.js) -
  // 64 at a time, each for BUNDLE_MISSING_MS, 600 made-up roots kept a round without seats for hours. Same candidates, same order, same verdicts
  let gov = null, v = null, waiting = 0;
  const candidates = hostingRootCandidates(view, Number(contract.censusHeight), { censusDay: t === null ? null : hostingDayOf(Number(t), hosting.dayMs || HOSTING_DAY_MS) });
  const many = candidates.length > HOSTING_ROOTS_ASKED_AT_ONCE && new Set(candidates.map((c) => c.root)).size > HOSTING_ROOTS_ASKED_AT_ONCE;
  for (const c of candidates) {
    const cv = hosting.verdict(c.root, { many });
    if (cv && cv.refused) continue;
    // A MARKER GOVERNS ONLY WITH THE BUNDLE OF ITS OWN DAY (kanban #4549): the duty poster's marker names the day its bundle tests (server.js
    // hostingMarkerFor). A stranger's marker of the census day over an old bundle re-cut to drop nodes (its attests pruned here, so the absence
    // rule cannot see them) stood and governed before the honest root; a root whose judged bundle is of another day than its marker is passed over
    if (cv && cv.ok && cv.day !== undefined && Number(cv.day) !== Number(c.day)) continue;
    if (!gov) { gov = c; v = cv; }
    if ((cv && cv.ok) || (++waiting >= HOSTING_ROOTS_ASKED_AT_ONCE && !many)) break;
  }
  if (!gov) return census;
  if (v && v.notYet) return { ok: false, pending: true, notYet: true, why: `the hosting root ${gov.root.slice(0, 16)} of day ${gov.day} that governs this census is not judged here yet` };
  if (!v || !v.ok) return census;
  const keptEntries = withHostingStanding(census.entries, v.standing);
  if (keptEntries.length === census.entries.length) return { ...census, hosting: { root: gov.root, day: gov.day, height: gov.height } };
  // THE FLOOR (ruling 12701 on kanban #4392 (3)): if leaving the set out would bring any role of the census below its census minimum, the set is
  // not applied that day for that census - no filter, as if no root were in force. A role the whole census already misses is not "brought" below.
  const floor = hostingFloorRole(census.entries, keptEntries, contract);
  if (floor) return { ...census, hosting: { root: gov.root, day: gov.day, height: gov.height, notApplied: floor.role, why: floor.why } };
  const kept = censusRootOf(keptEntries, { censusHeight: Number(contract.censusHeight), censusConfirmations: Number(contract.censusConfirmations ?? 1) });
  const out = new Set(census.entries.filter((e) => !v.standing.has(toHex(e.pubkey))).map((e) => toHex(e.pubkey)));
  return { ...census, entries: kept.entries, leaves: kept.leaves, root: kept.root, hosting: { root: gov.root, day: gov.day, height: gov.height, without: [...out].sort() },
    excluded: [...(census.excluded || []), ...census.entries.filter((e) => out.has(toHex(e.pubkey))).map((e) => ({ ...e, step: 'hosting', why: `no hosting standing on day ${gov.day} (§25B.6)` }))] };
}

/** The first role the hosting set would bring below the census minimum (it met it before), as { role, why }, or null (kanban #4392 ruling 12701 (3)). */
export function hostingFloorRole(entries, keptEntries, contract) {
  for (const role of ROLES) {
    let before, after;
    try { before = meetsCensusMinimum(entries, contract, role); after = meetsCensusMinimum(keptEntries, contract, role); } catch { continue; }
    if (before.ok && !after.ok) return { role, why: `leaving the nodes without hosting standing out would leave ${after.have} ${role} node(s), under the census minimum of ${after.need}: the set is not applied to this census (§25B.6, the floor)` };
  }
  return null;
}

export function censusOfView(view, contract, { network = networkOf(contract.networkId), readFrom = view, standingKeys = null, hosting = null } = {}) {
  if (hosting) return hostingCensus(censusOfView(view, contract, { network, readFrom, standingKeys }), view, contract, hosting);
  // THE VIEW'S TRANSACTIONS BY TXID, ONCE PER VIEW (2026-10-03, measured: a restarted seat held its loop 3-8 s per
  // assignment - every series' census parsed every transaction of the same ~2,080-block view again). Kept with the view
  // object itself, so a new view is indexed afresh and an old one is let go with it.
  // ONLY THE BLOCK AN ENTRY NAMES IS READ (kanban #3010, measured 2026-11-19 on testnet4 seat 7's heap snapshot: TXIDS_OF_VIEW held 729 MB of
  // its 1,463 MB live heap - every transaction of the ~2,080-block view keyed by a 64-character hex txid - and with it the seat sat at its
  // 2 GB limit, every full GC ~1 s, the tn4 timeouts of #3010): a census resolves only its scanned bond entries, and each entry carries the
  // height it was created at, so its transaction is looked up in that one block. A block's txids are kept with the block (shared by every
  // view that holds it); a view without heights, or an entry not found there, falls back to reading every block once, as before.
  const blockAt = (h) => {
    const first = Number(view.firstHeight);
    const i = Number(h) - first;
    return Number.isInteger(i) && i >= 0 && i < view.blocks.length ? view.blocks[i] : null;
  };
  let byTxid = null;
  const everyTx = () => {
    if (byTxid) return byTxid;
    byTxid = TXIDS_OF_VIEW.get(view);
    if (!byTxid) {
      byTxid = new Map();
      for (const block of view.blocks) for (const [hex, raw] of txidsOfBlock(block)) byTxid.set(hex, raw);
      TXIDS_OF_VIEW.set(view, byTxid);
    }
    return byTxid;
  };
  return deriveCensus(readFrom, {
    contract,
    // A TEMPLATE-3 BOND COUNTS ONLY NAMING A KEY THAT STOOD (5A.3B): the keys of this node's own chain scan, census-key-chain.js. None held refuses such a bond by name.
    bond: standingKeys ? { ...bondSetFor(network), standingKeys } : bondSetFor(network),
    resolve: (e) => {
      const want = toHex(e.txid);
      const block = e.height !== undefined ? blockAt(e.height) : null;
      const raw = (block && txidsOfBlock(block).get(want)) || everyTx().get(want);
      return raw ? { transaction: raw } : null;
    },
    // THE NEWEST ADVERTISEMENT UPDATE (§5A.2), each checked against its bond's own node key - each signature once (kanban #4063)
    verifyUpdate: verifyKept,
  });
}

/** Each entry of a census as evidence off the view it was read from: { ok, entries }, what Roster.censusEvidenceFor hands a client, and GET /census-key/census for a key's census. */
// WHERE EACH TRANSACTION OF A VIEW STANDS, ONCE PER VIEW: txid hex -> { block, i, txids }. A partial block (the seat's index, kanban #925)
// answers its kept positions and branches (partial-view.js positionIn / branchIn); a whole block its index and a branch from all its txids.
function whereIn(view) {
  // 2.0: answered off the per-block index (whereInView, kanban #3236), in this file's { block, txids, i } shape
  return { get: (hex) => { const f = whereInView(view, hex); return f ? { block: f.block, txids: f.txids, i: f.position } : undefined; } };
}
// A BLOCK'S MERKLE TREE IS BUILT ONCE (kanban #2801, audit r21 census-1): merkleBranchOf rehashed the whole block for every entry of every
// GET /census and guardian-bonds answer - 40 entries in a 6,000-tx block held the event loop ~240 ms per request, from any stranger.
// The levels of a block's tree are kept per txids array (whereInBlock keeps one per block), and each branch is read from them.
const TREE_OF = new WeakMap();
function cachedBranchOf(txids, position) {
  if (!Array.isArray(txids) || !Number.isInteger(position) || position < 0 || position >= txids.length) return merkleBranchOf(txids, position);
  let levels = TREE_OF.get(txids);
  if (!levels) {
    levels = [txids];
    for (let level = txids; level.length > 1;) {
      const next = [];
      for (let i = 0; i < level.length; i += 2) { const pair = new Uint8Array(64); pair.set(level[i], 0); pair.set(level[i + 1] || level[i], 32); next.push(hash256(pair)); }
      levels.push(next); level = next;
    }
    TREE_OF.set(txids, levels);
  }
  const branch = [];
  let index = position;
  for (let d = 0; d < levels.length - 1; d++) { const level = levels[d]; branch.push((level[index ^ 1] || level[index]).slice()); index >>= 1; }
  return branch;
}
const proofAt = (at) => ({ transaction: toHex(at.block.transactions[at.i]), position: positionIn(at.block, at.i),
  branch: (isPartialBlock(at.block) || !at.txids ? branchIn(at.block, at.i, at.txids) : cachedBranchOf(at.txids, at.i)).map(toHex) });

export function censusEvidenceOf(census, view) {
  const where = whereIn(view);
  const proof = (txid) => { const at = txid ? where.get(toHex(txid)) : null; return at ? proofAt(at) : null; };
  const entries = [];
  for (const e of census.entries) {
    const bond = proof(e.txid);
    if (!bond) return { ok: false, why: `this node's view does not hold bond ${toHex(e.txid).slice(0, 16)}` };
    const update = e.updatedBy ? proof(e.updatedBy.txid) : null;
    const reaffirm = e.reaffirmedBy && e.reaffirmedBy.txid ? proof(e.reaffirmedBy.txid) : null;
    const presig = e.presigBy ? proof(e.presigBy.txid) : null;
    entries.push({ ...bond, ...(update ? { update } : {}), ...(reaffirm ? { reaffirm } : {}), ...(presig ? { presig } : {}) });
  }
  return { ok: true, entries };
}

// WHAT THE PUBLICATION CHECK OF A SERIES READS OF A CONTRACT beside its times (kanban #7352): whether the round is paid (a free one needs none) and
// whether its version asks for the creator's signature. In the key, as a posted contract's answer must not stand for the held rounds of its series
const publicationReads = (contract) => `${BigInt(contract.stakeMsat) > 0n ? 'paid' : 'free'}${seriesPublicationSigned(contract) ? '-signed' : ''}`;

export class Roster {
  constructor(round, { chainFor = NO_CHAIN_VIEW, randomnessFor = NO_BEACON, seatedFor = null, absence = null, standingKeys = null, tweakPoint = null, hosting = null } = {}) {
    this.round = round;
    // HOSTING STANDING (§25B.6, protocol 41, kanban #3982): the seat's hosting book ({ verdict(rootHex), dayMs }); a round of 41's census holds only nodes with standing
    this.hosting = hosting;
    this.tweakPoint = tweakPoint;     // the curve a hold output is built with (slash-presig.js)
    // THE CENSUS KEYS THIS NODE'S CHAIN SCAN FOUND (5A.3B, kanban #972): a function, as the list grows. A census is a function of them too, so they name its caches.
    this.standingKeys = standingKeys;
    // THE ABSENT OF A 22 CENSUS (§5A.3, kanban #727): `{ claimFor(rootHex), check(claims, { census, w }) }` - the seat's presence book
    // (presence-book.js). With none, a 22 round whose root leaves nodes out is refused as any other root the chain does not give.
    this.absence = absence;
    // RESERVE SEATS (§5A.7): who a seating certificate seats for a round and role - node keys (hex), or null
    // while none stands. Set by the seating agent (seating-agent.js); with none, the committee is the draw's first slots.
    this.seatedFor = seatedFor;
    this.chainFor = chainFor;
    this.randomnessFor = randomnessFor;
    // A CENSUS DERIVED ONCE, NOT ON EVERY ASK (2026-09-17 19:15, the ghost lag). Deriving one parses every
    // transaction of every block in the round's view, and the payout's `gather` asks for it on the finality cadence:
    // measured live, `payout peersOf` held the event loop that pushes a pictured truck 142-209 ms, every time, for an
    // answer that cannot change. A census is fixed at the round's own `censusHeight` - blocks mined above it are not
    // in it - so it is kept per round and per view start, and only when it matched the root the round names.
    this.censuses = new Map();
    this.censusBases = new Map();   // kanban #8068: chain censuses before the hosting filter, see censusFor
    this.chainChecks = new Map();                // series or round : beacon : view extent -> { tip: the view tip block hash, answer } (kanban #5243)
    this.publishedChecks = new Map();            // kanban #4315: series or round : beacon : view extent -> published below its beacon
    // AND THE SEED AND THE COMMITTEE THE SAME WAY, per round and per view.
    this.seeds = new Map();
    this.committees = new Map();
    // kanban #3863: when the censuses of rounds this seat does not hold were last derived (ms), at most FOREIGN_DERIVE_MAX a window
    this.foreignDerived = [];
    // kanban #4208: GET /served's rounds (drawnOfServed: what any seat lists, pulled on a stranger's POST /item-purchase too) spend a
    // budget of their own - one seat's invented rounds used up the shared one, and this seat's own draws of genuine rounds it does not
    // hold (a market's source round, a season account's, a seating certificate's) stayed pending
    this.servedDerived = [];
    this.checkDerived = [];   // kanban #7968
  }

  // A ROUND THIS SEAT DOES NOT HOLD COSTS A BOUNDED NUMBER OF CENSUS DERIVATIONS (kanban #3863, audit #1489 r41-gossip-1, high): a draw of a
  // contract handed in from outside (committeeFor `posted`: GET /served's rounds in drawnOfServed, a season account's round, a market's
  // source round, a seating certificate's series round) derives the census its contract names when no census of that key is in memory. One
  // seat's /served answer of 20,000 invented rounds, each naming one more sat of bond_min (or a fresh series id), missed the cache every time:
  // 300 rounds were 300 derivations (2.1 s on a 33-block view; a live ~2,080-block view is 0.26-2.7 s each) on the main thread, per pull,
  // and POST /item-purchase lets any stranger start up to 8 such merges. Now at most FOREIGN_DERIVE_MAX such derivations (store read
  // included) run per FOREIGN_DERIVE_WINDOW_MS; past it the draw answers pending (asked again later; a /served round not drawn does not
  // count, as one whose contract is missing). A census already in memory - every round of a key derived once - is not charged.
  // Local work bound only: what the census of a key is, and who it draws, is unchanged.
  static FOREIGN_DERIVE_MAX = 8;
  static FOREIGN_DERIVE_WINDOW_MS = 60_000;
  #foreignDeriveAllowed(served = false) {
    const now = Date.now();
    // kanban #4208; POST /item-purchase/check has a third of its own (kanban #7968): a stranger's ask takes nothing from GET /served or a hand-in
    const spent = served === 'check' ? this.checkDerived : served ? this.servedDerived : this.foreignDerived;
    while (spent.length && now - spent[0] >= Roster.FOREIGN_DERIVE_WINDOW_MS) spent.shift();
    if (spent.length >= Roster.FOREIGN_DERIVE_MAX) return false;
    spent.push(now);
    return true;
  }

  /** How many derived censuses are kept: a round is asked about while it settles, and then never again. */
  static CENSUS_KEPT = 64;
  // kanban #8068: more than the heights one records' ask walks (64), so that walking them in a circle does not miss every time
  static CENSUS_BASES_KEPT = 256;
  // PER-ROUND ANSWERS (a seed, a committee) FOR A SERIES' WORTH OF ROUNDS (2026-09-30: ~440 listed rounds of
  // series 3cfbe516 missed a 64-entry cache on every listing and were drawn again each time).
  static PER_ROUND_KEPT = 4096;
  // ...AND NEVER FEWER THAN THE STORE HOLDS OPEN (kanban #742: ~11,400 open rounds on a test host seat, two roles each, cycled through a
  // 4,096-entry cache - every pass drew every committee again): three answers a round (two roles and the attestors) for each open one
  // a version-40 series' publication rule (kanban #4284): a store without signed proofs (a test's) is held to the signed rule all the same
  #seriesRule(contract) {
    if (typeof this.round.seriesPublicationRule === 'function') return this.round.seriesPublicationRule(contract);
    return seriesPublicationSigned(contract) ? () => false : null;
  }
  /**
   * A SERIES' SIGNED PUBLICATION PROOF CAME (kanban #5112): its chain checks and its published-below-beacon answers, kept per view extent,
   * are asked again - a "holds no publication" kept before the proof would stand for good on a view that no longer grows.
   */
  forgetSeriesChecks(seriesIdBytes) {
    const prefix = `series:${toHex(seriesIdBytes)}:`;
    for (const m of [this.chainChecks, this.publishedChecks]) for (const k of [...m.keys()]) if (k.startsWith(prefix)) m.delete(k);
  }
  #perRoundKept() { return Math.max(Roster.PER_ROUND_KEPT, 3 * (Number(this.round.openCount) || 0) + 512); }

  /** A held round's contract, decoded once while it is open (Round.contractOf, kanban #742); null for none. Shared: never changed. */
  #held(roundIdBytes) {
    if (typeof this.round.contractOf === 'function') return this.round.contractOf(roundIdBytes);
    const row = this.round.get(roundIdBytes);
    return row ? decodeRoundContract(new Uint8Array(row.contract)) : null;
  }

  /**
   * THE SEED THIS ROUND'S SIGNER NODES ARE ASSIGNED WITH, from the beacon and never from the
   * contract's own bytes.
   *
   * The field is checked against it - a round naming a seed its beacon does
   * not produce is refused by name - and the seed handed to the lottery is the
   * BEACON'S, so even a caller that skipped the comparison could not assign from
   * chosen bytes.
   */
  /**
   * THE SEED, CHECKED AGAINST THE CHAIN ONCE PER VIEW (2026-09-17 19:15, the ghost lag).
   *
   * A V8 profile of a live signer node named this path: `peersOf -> peersFor -> committeeFor -> seedFor ->
   * beaconFromChain / beaconIsTheChains -> chainWork -> meetsTarget -> blockHashOf -> hash256`, 39.8 s of a 417 s
   * window, under `carryReceipts` (31.3 s) and the finality tick (28.3 s) - and `carryReceipts` asks `peersOf` twice
   * per peer, per entry, at every close and every retry. Every ask re-hashed the round's whole view and re-checked its
   * proof of work. The work itself is not skipped: it runs when the view is new and when a header arrives, and the key
   * says so - a round it has not seen, or a view of a different length, misses and rebuilds. Only a pass is kept.
   */
  seedFor(roundIdBytes, contract, { foreign = false, served = false } = {}) {
    const view = this.chainFor({ contract, roundIdBytes });
    // AND THE BEACON'S OWN BLOCK IN THE KEY (kanban #727): a chain that left the beacon's block for another at the same height keeps
    // the view's start and length - the seed drawn on the block it left was kept and every committee drawn on it again
    const beacon = this.randomnessFor({ contract, roundIdBytes });
    const beaconHash = beacon instanceof Uint8Array ? beacon : beacon && beacon.hash;
    const kept = view && Array.isArray(view.blocks)
      ? `${toHex(roundIdBytes)}:${contractName(contract)}:${view.firstHeight}:${view.blocks.length}:${beaconHash ? toHex(beaconHash) : '-'}`
        // whether it is a table's draw (kanban #7746): a seed drawn while the game's manifest was not held here is not the one drawn with it
        + `:${tableAnchorOf(contract) ? 't' : '-'}` : null;
    if (kept && this.seeds.has(kept)) return this.seeds.get(kept);
    // TIMED WHERE THE PROFILE POINTED: this is the chain check - every header hashed, its proof of work read - and it
    // runs when the view is new or a header has arrived, never twice for the same one.
    const answer = timed(`committee chain check ${toHex(roundIdBytes).slice(0, 8)}`,
      () => this.#seedFor(roundIdBytes, contract, view, foreign, served), { over: 20 });
    if (kept && answer.ok) {
      this.seeds.set(kept, answer);
      if (this.seeds.size > this.#perRoundKept()) this.seeds.delete(this.seeds.keys().next().value);
    }
    return answer;
  }

  #seedFor(roundIdBytes, contract, viewGiven, foreign = false, served = false) {
    const given = this.randomnessFor({ contract, roundIdBytes });
    const randomness = given instanceof Uint8Array ? given : given && given.hash;
    if (!randomness)
      return {
        ok: false,
        why: 'this node has no beacon for that round, so it cannot say who the census assigns',
      };
    // 27'S RULE FIRST, because it needs no chain. "Did this come after
    // committee_time" is the question every node can ask, and a beacon the
    // creator could have held is refused for that before anything else is
    // considered - a node with no chain view still refuses it.
    // A TABLE'S ROUNDS DRAW ON THE TABLE'S FIRST ROUND (pick (c), known-game.js tableAnchorOf): one committee per table
    const anchor = tableAnchorOf(contract);
    const seeded = committeeSeedFromBeacon(contract, {
      roundId: anchor ? anchor.anchorId : roundIdBytes, randomness, height: given && given.height, timeMs: given && given.timeMs,
    });
    if (!seeded.ok) return seeded;

    // AND THEN: IS IT THE BLOCK THIS NODE'S OWN CHAIN NAMES?
    //
    // `committeeSeedFromBeacon` can only ask whether the beacon came AFTER
    // committee_time - it is handed a height and a time and no chain. This
    // node HAS a chain, so it asks the other half: 5A.5 wants the FIRST block
    // after committee_time, and a later one is a block somebody chose. Without
    // this an operator hands their own node any late block and picks the
    // committee, which is the grinding attack with one extra step.
    //
    // WHEN THE VIEW CANNOT ANSWER, THE CHECK DOES NOT RUN AND SAYS SO. A census
    // view is a window chosen for the census height, not for the beacon: it may
    // begin after the block in question or be shorter than the eleven blocks a
    // median is taken over. Refusing a round because a window has the wrong
    // shape would refuse for something that is not about the beacon at all. So
    // the answer carries `checkedAgainstChain`, and a caller that needs the
    // check can see whether it happened rather than assume it did.
    const view = viewGiven;
    if (view && view.pending)
      return { ok: false, why: 'this node is still reading its chain view for that round' };
    let checkedAgainstChain = false;
    // THE CHAIN CHECK ONCE PER SERIES AND VIEW (2026-09-30, measured on testnet4): the beacon's block, its proof of
    // work and the series' publication are the same question for every round of a series - one committee_time, one
    // depth, one randomness, one publication - and at ~220 ms a round, past a 64-entry cache, ~484 rounds held GET
    // /rounds past 90 s. Kept by series (or round), randomness and the view's extent; a new header asks again.
    const chainKey = view && Array.isArray(view.blocks) && view.blocks.length
      ? `${contract.seriesId instanceof Uint8Array ? `series:${toHex(contract.seriesId)}` : toHex(roundIdBytes)}:${publicationReads(contract)}:${contract.committeeTimeMs}:`
        + `${contract.censusConfirmations}:${toHex(randomness)}:${view.firstHeight}:${view.blocks.length}` : null;
    // HELD TO THE VIEW'S TIP AND KEPT FOR EVERY ROUND ASKED ABOUT (kanban #5243): the answer stands only for the tip it was computed on
    // (a chain on another branch of the same extent asks again; the entry is replaced, not kept beside it), and the answers are kept
    // as the per-round ones are - a seat lists hundreds of rounds ahead of their beacon, each under its own committee time, and 64
    // answers in insertion order were all pushed out before the next listing asked again (the same round checked up to 22 times)
    const tipHash = chainKey ? hashOfBlock(view.blocks[view.blocks.length - 1]) : null;
    if (chainKey && this.chainChecks.has(chainKey)) {
      const kept = this.chainChecks.get(chainKey);
      if (kept.tip === tipHash) {
        this.chainChecks.delete(chainKey);
        this.chainChecks.set(chainKey, kept);
        const had = kept.answer;
        return had.ok ? { ...seeded, checkedAgainstChain: true } : had;
      }
      this.chainChecks.delete(chainKey);
    }
    // kanban #4374 (gap in #3863): the chain check of a round this seat does not hold (findPublication reads every transaction of the
    // view, keyed per round id for a round of no series) is charged to the same budget as a foreign census derivation; past it, pending
    if (foreign && !this.#foreignDeriveAllowed(served))
      return { ok: false, pending: true, why: `this node is still checking rounds it does not hold against its chain (at most ${Roster.FOREIGN_DERIVE_MAX} a minute)` };
    const checked = this.#chainCheck(roundIdBytes, contract, view, randomness, given);
    if (chainKey) {
      this.chainChecks.set(chainKey, { tip: tipHash, answer: checked });
      const bound = this.#perRoundKept();
      while (this.chainChecks.size > bound) this.chainChecks.delete(this.chainChecks.keys().next().value);
    }
    if (!checked.ok) return checked;
    checkedAgainstChain = checked.checked;
    return { ...seeded, checkedAgainstChain };
  }

  #chainCheck(roundIdBytes, contract, view, randomness, given) {
    let checkedAgainstChain = false;
    if (view && Array.isArray(view.blocks) && view.blocks.length) {
      const headers = { headers: view.blocks.map((b) => b.header), firstHeight: view.firstHeight };
      const named = beaconFromChain(contract, headers);
      // A VIEW THAT CANNOT NAME THE BLOCK IS NOT A PASS.
      //
      // This used to skip the check and say so on the answer, and that was a
      // hole with a number: on the no-bitcoind path the census view was two
      // blocks and `checkedAgainstChain` came back FALSE while the round joined
      // anyway - so an operator handing a deliberately narrow view skipped the
      // one check that says the beacon is the chain's. A node that has a chain
      // and cannot answer with it refuses.
      //
      // A node with NO view at all is a different case and is left alone here:
      // it cannot derive a census either, so `censusFor` refuses it first, and
      // 27's rule above has already run without needing a chain.
      if (!named.ok) return named;
      const agrees = beaconIsTheChains(contract, {
        hash: randomness, height: given && given.height, timeMs: given && given.timeMs,
      }, headers);
      if (!agrees.ok) return agrees;

      // AND THE ROUND WAS ON THE CHAIN BEFORE THAT BLOCK (§5A.5, v4.6.2, P1).
      // "A round with no publication, or one confirmed at or after the beacon
      // block, is invalid and gets no entry receipts." Without this a creator
      // publishes many candidate rounds for free, waits for the beacon, and
      // promotes the one whose committee is his. Found in this node's own
      // view, so the height is the chain's and no txid is taken on trust.
      // A SERIES ROUND IS PUBLISHED BY ITS SERIES' PUBLICATION ("ARN" SERIES series_id), which must confirm strictly below
      // the beacon block as a round's own must (measured 2026-09-30: every round of series 3cfbe516 was refused here, "there
      // is no publication transaction to read", because only a round's own publication was looked for).
      // A FREE ROUND IS NOT POSTED ON THE CHAIN IN ADVANCE (2026-10-01 15:25, HARD): it moves no money, so there is
      // no committee worth grinding for; it is still multiplayer - its players join one round, its committee replays it.
      if (BigInt(contract.stakeMsat) === 0n) {
        // nothing to find: the free round is checked against the chain as every round is above, its census and beacon
      } else if (contract.seriesId instanceof Uint8Array) {
        const series = findSeriesPublication(view, contract.seriesId, { signed: this.#seriesRule(contract) });
        if (!series) return { ok: false, why: `this node's chain view holds no publication of series ${toHex(contract.seriesId).slice(0, 16)}` };
        if (!(series.height < named.height))
          return { ok: false, why: `series ${toHex(contract.seriesId).slice(0, 16)} was published at ${series.height}, not below its beacon block ${named.height}` };
      } else {
        const published = findPublication(view, roundIdBytes);
        const before = publicationIsBeforeBeacon({
          roundId: roundIdBytes, tx: published && published.tx,
          txHeight: published ? published.height : undefined, beaconHeight: named.height,
        });
        if (!before.ok) return before;
        // AND SOON ENOUGH BEFORE ITS COMMITTEE (§5A.5, kanban #1015): a round its creator published, by the time in the block that holds it. A series stands outside this (#1024):
        // its first round is hours after its committee time, and one shifted header must not refuse a whole day
        const lead = publicationLeadHolds({ committeeTimeMs: contract.committeeTimeMs, publishedAtMs: headerTimeMs(view.blocks[published.height - view.firstHeight].header), network: networkOf(contract.networkId) });
        if (!lead.ok) return lead;
      }
      checkedAgainstChain = true;
    }
    return { ok: true, checked: checkedAgainstChain };
  }

  /**
   * The census of a round this node holds, or the reason there is none.
   *
   * The advertisement bodies are resolved OUT OF THE SAME BLOCKS: 5A.2 puts
   * the body in the witness of the funding transaction, so a node holding the
   * chain needs nobody to serve it one, and a peer offering a different body
   * for the same outpoint has nothing to offer.
   */
  /**
   * THE CENSUS AT A HEIGHT SOMEBODY ELSE NAMED (§5A.3, ruled 2026-09-22).
   *
   * A slash is paid to "the active census nodes at the slashing height", and that height is one the
   * ARBITRATION SET names - at or below the tip when they sign, at or above the round's own
   * `census_height`. Same view, same bond set, same derivation; only the height moves, and the node
   * never picks it.
   *
   * AND THE ROUND'S CENSUS ROOT IS NOT CHECKED AGAINST IT, which is the whole reason this is not one
   * line calling `censusFor`. That check is what makes a census THIS ROUND'S: the contract commits to
   * one root, at one height, and a derivation that gives another is a round no honest node serves.
   * At any other height the chain is SUPPOSED to give another root - bonds funded after the round
   * opened are in it, bonds spent since are out - so reusing the check turns every slashing height
   * above `census_height` into "that round names census root X and the chain gives Y", which is the
   * measured behaviour of the first version of this method and is not a divergence at all. The set
   * returned here is therefore a statement about the chain at a height, not about the round, and the
   * height it was read at travels with it so no caller can mistake it for the round's own.
   */
  /**
   * A 22 CENSUS LESS ITS ABSENT (§5A.3, kanban #727): the chain census `census` less every node the claim kept for the round's root
   * names, if that set hashes to the root and every absence in the claim is proven (presence-book check: threshold-signed seating
   * certificates, the owner 2026-10-27). Answers the census, or why not - a wrong proof (`refuted`) is a refusal; no claim held yet, or a
   * proof seating this seat cannot draw yet, only "not yet". `asCommitted`: the census as its root commits, the claim's proofs not
   * checked - only to draw a seating named as proof, whose seated checked them before they signed.
   */
  absentCensus(contract, census, view, { asCommitted = false } = {}) {
    if (!dropsAbsent(contract) || !this.absence) return null;
    // EVERY CLAIM HELD FOR THE ROOT, the one that stood first (kanban #1367, audit 2 INSTALLER-DOORS-4 / FED-B3): anyone may post one, so a
    // wrong one never decides alone. The first that stands is the census's, and is kept as the root's claim; with none, a claim not yet
    // checkable answers not yet, else the first refusal
    const rootHex = toHex(contract.censusRoot);
    const helds = (typeof this.absence.claimsFor === 'function' ? this.absence.claimsFor(rootHex) : [this.absence.claimFor(rootHex)])
      .filter((h) => h && Array.isArray(h.claims));
    if (!helds.length) return { ok: false, notYet: true, why: 'no absent claim is held here for that root' };
    let first = null, notYet = null;
    for (const held of helds) {
      const got = this.#lessClaim(contract, census, view, held, { asCommitted });
      if (got.ok) { if (typeof this.absence.stand === 'function') try { this.absence.stand(rootHex, held); } catch { /* kept next time */ } return got; }
      // kanban #4791: an offer whose list does not give the root is never the census's - dropped, so junk does not hold an offer's place
      if (got.mismatch && typeof this.absence.drop === 'function') try { this.absence.drop(rootHex, held); } catch { /* dropped next time */ }
      if (got.notYet && !notYet) notYet = got;
      if (!first) first = got;
    }
    return notYet || first;
  }

  #lessClaim(contract, census, view, held, { asCommitted = false } = {}) {
    const claims = held.claims;
    // AND THE STALLED, AFTER THE ABSENT (§5A.3 "Stalled in its rounds", protocol 26, kanban #1052): the claim's other list, checked with it. Only the census's draw changes
    const stalled = Array.isArray(held.stalled) ? held.stalled : [];
    if (stalled.length && !stallsOut(contract)) return { ok: false, why: 'that claim leaves out stalled nodes and that round is not under the rule' };
    // THE ABSENCE CAP (§5A.3, kanban #1291): the absent weigh at most 20 % of the chain census - a claim over it is refused whatever its proofs
    const cap = absenceWithinCap(census.entries, claims);
    if (!cap.ok) return { ok: false, why: cap.why, refuted: { node: null, proof: 'cap' } };
    const kept = censusRootOf(withoutAbsent(census.entries, [...claims, ...stalled]), { censusHeight: contract.censusHeight, censusConfirmations: contract.censusConfirmations });
    if (!kept.root.every((b, i) => b === contract.censusRoot[i]))
      return { ok: false, mismatch: true, why: `less the ${claims.length} absent node(s) of its claim the chain gives ${toHex(kept.root).slice(0, 16)}` };
    if (!asCommitted) {
      const t = censusTimeMs(view, contract.censusHeight);
      if (t === null) return { ok: false, notYet: true, why: 'this seat\'s view does not reach the census block\'s median time, so its 24 h cannot be read' };
      const checked = this.absence.check(held, { census: census.entries.map((e) => toHex(e.pubkey)), w: presenceWindow(t), entries: census.entries, keptEntries: kept.entries, censusHeight: Number(contract.censusHeight) });
      if (!checked.ok && checked.notYet) return { ok: false, notYet: true, why: checked.why };
      if (!checked.ok) return { ok: false, why: checked.why, refuted: { node: checked.node, proof: checked.proof || null } };
    }
    const out = new Set(claims.map((c) => c.node)), benched = new Set(stalled.map((c) => c.node));
    return { ...census, entries: kept.entries, leaves: kept.leaves, root: kept.root, absent: claims, ...(stalled.length ? { stalled } : {}),
      excluded: [...(census.excluded || []), ...census.entries.filter((e) => out.has(toHex(e.pubkey))).map((e) => ({ ...e, absent: true, step: 'absent', why: ABSENT_WHY })),
        ...census.entries.filter((e) => benched.has(toHex(e.pubkey))).map((e) => ({ ...e, stalled: true, step: 'stalled', why: STALLED_WHY }))] };
  }

  censusAtHeight(roundIdBytes, height) {
    if (!Number.isInteger(height)) return { ok: false, why: 'a census is read at a block height' };
    const derived = this.censusFor(roundIdBytes, height, { asRoundsOwn: false });
    return derived.ok ? { ...derived, atHeight: height } : derived;
  }

  // `posted`: the contract of a round being posted, not yet stored (RULED 2026-09-25: POST /round asks whether the round's
  // federation is bonded BEFORE round.open, so nothing of a refused round exists). The census derived is the same.
  // `foreign` (kanban #3863): `posted` is a contract handed in from outside (committeeFor), its derivations bounded per window
  censusFor(roundIdBytes, atHeight = null, { asRoundsOwn = true, posted = null, asCommitted = false, foreign = false, served = false } = {}) {
    let asStored = posted;
    if (!asStored) {
      asStored = this.#held(roundIdBytes);
      if (!asStored) return { ok: false, why: 'this node holds no such round' };
    }
    // The only thing a named height changes is which height the census is read at.
    const contract = atHeight === null ? asStored : { ...asStored, censusHeight: atHeight };

    const network = contract.networkId ? networkOf(contract.networkId) : null;
    if (network === null)
      return { ok: false, why: 'that round names a network this build has no genesis for' };

    const view = this.chainFor({ contract, roundIdBytes });
    if (view && view.pending)
      return { ok: false, why: 'this node is still reading its chain view for that round' };
    if (!view || !Array.isArray(view.blocks))
      return {
        ok: false,
        why: NO_CHAIN_VIEW_WHY,
      };

    // THE ONE ALREADY DERIVED, if it was derived from a view that begins where this one does, for this round's own
    // census height. Nothing that arrives later is in it.
    // A SERIES ROUND'S CENSUS IS ITS SERIES' (2026-09-30, measured on testnet4): every round of series 3cfbe516 names
    // one template - one census height, one network, one bond floor - and ~500 of them derived their census each, from a
    // ~2080-block view, past a 64-entry cache, on every listing: GET /rounds took over 90 s. Keyed by the series id, one
    // derivation serves the series. A round naming no series keeps its own key.
    // AND A ROUND OF NO SERIES BY WHAT ITS CENSUS IS READ FROM: deriveCensus reads the view, the network, the
    // protocol version and the census height - nothing else of the contract - so every round naming those has one census.
    // An RPS grid's 450 rounds name one each, and a derivation per round cost every seat 0.5-1.3 s per posted round
    // (measured on testnet4, 2026-10-11), which is why a grid was posted one round every 4 s. A census kept this way is
    // still checked against each round's own root below, on every ask.
    // AND BY ITS BOND FLOOR AND DEPTH (kanban #1970, state audit 2026-11-12): deriveCensus also reads `bond_min` (the
    // floor, per output or on sums) and `census_confirmations` (the depth rule). Keyed without them, the first round a seat
    // asked at a census height fixed the census of every other round there: a higher bracket's valid round was refused
    // ("the chain gives ...") and a round naming the lower floor's root was served with bonds under its own floor - two
    // seats on one chain, two verdicts, by arrival order.
    // AND A SERIES ROUND'S BY THEM TOO (kanban #3964, audit census a9-3-1): "a series id hashes its whole template" holds only for a round
    // the seat holds. A POSTED contract (drawnOfServed, one peer's GET /served) naming a held series' id and an index not held passes
    // roundIdOf with any bond_min, and kept under `series:<id>` alone its census became every held round's of that series. The series
    // key now carries every field deriveCensus reads, so a contract naming another floor or depth is another key.
    const reads = `${contract.networkId instanceof Uint8Array ? toHex(contract.networkId) : ''}:${contract.protocolVersion ?? ''}`
      + `:${contract.bondMinSats ?? ''}:${contract.censusConfirmations ?? ''}`;
    const whose = contract.seriesId instanceof Uint8Array ? `series:${toHex(contract.seriesId)}:${reads}` : `census:${reads}`;
    // AND THE KEYS IT READS (kanban #1041 answer 4): a census kept before a key's anchor was read would hold its bonds out, so a key at or below this height is another census.
    // None is the empty name, and a network with no census key keeps every name it had.
    const standingKeys = this.standingKeys ? this.standingKeys() : null;
    const keysName = standingKeysName(standingKeys, Number(contract.censusHeight));
    const kept = `${whose}:${view.firstHeight}:${contract.censusHeight}${keysName ? `:keys${keysName}` : ''}:${asRoundsOwn ? (asCommitted ? 'committed' : 'round') : 'height'}`;
    // a census checked in full as the round's own serves a draw as committed too
    // KEPT IN MEMORY UNDER THE BLOCK AT THE CENSUS HEIGHT (kanban #1373, audit 2 #1204 FED-B2): as the store's key (#786) - after a reorg below the census
    // height the old branch's census is another key, never served; with no such block in the view nothing is read from memory
    const atBlock = blockAtCensus(view, contract);
    const memKey = atBlock && atBlock.header instanceof Uint8Array ? `${kept}@${hashOfBlock(atBlock)}` : null;
    const had = !memKey ? null : this.censuses.get(memKey) || (asCommitted ? this.censuses.get(memKey.replace(/:committed@/, ':round@')) : null);
    if (had) {
      // kanban #3964: a series round's own root is checked on a memory hit too, as every other round's is
      if (asRoundsOwn) {
        if (!(contract.censusRoot instanceof Uint8Array) || contract.censusRoot.length !== 32)
          return { ok: false, why: 'that round names no census root to check against the chain' };
        // A 22 ROUND WHOSE ROOT LEAVES OUT ITS ABSENT (kanban #727) is not another round's census: it is derived below, with its claim
        if (!had.root.every((b, i) => b === contract.censusRoot[i]) && !dropsAbsent(contract))
          return { ok: false, why: `that round names census root ${toHex(contract.censusRoot).slice(0, 16)} and the chain gives ${toHex(had.root).slice(0, 16)} at height ${contract.censusHeight}`, root: had.root };
        if (had.root.every((b, i) => b === contract.censusRoot[i])) return had;
      } else return had;
    }
    // KEPT ACROSS A RESTART (OPEN-LIST-2140 item 4, measured: one derivation held the loop 2.7 s - every transaction of a
    // ~2,000-block view parsed and hashed again - and a restarted seat derived one per series): a census this node checked
    // against its round's own root is read back from the store instead.
    const refusedHere = atBlock && REFUSED_AT_BLOCK.get(atBlock);
    const refused = refusedHere && asRoundsOwn && contract.censusRoot instanceof Uint8Array && refusedHere.get(`${kept}:${toHex(contract.censusRoot)}`);
    if (refused) return refused;
    // kanban #3863: a census of a round not held, not in memory, is derived (or read back) at most FOREIGN_DERIVE_MAX times a window
    if (foreign && posted && !this.#foreignDeriveAllowed(served))
      return { ok: false, pending: true, why: `this node is still reading censuses of rounds it does not hold (at most ${Roster.FOREIGN_DERIVE_MAX} a minute)` };
    // KEPT UNDER THE BLOCK AT THE CENSUS HEIGHT (kanban #786, measured 10-28: the test host seats kept the census of the 10-29 postings
    // derived on the private branch of 10-22; read back after the chain left that branch, it stood for a root the chain no longer gives,
    // and the series stayed held, written and listed): a census kept before another block took that height is not read back
    const storeKey = atBlock && atBlock.header instanceof Uint8Array ? `${kept.replace(/:committed$/, ':round')}:${toHex(blockHashOf(atBlock.header))}` : null;
    const rootIsOwn = (c) => c && c.root instanceof Uint8Array && contract.censusRoot instanceof Uint8Array
      && c.root.length === 32 && contract.censusRoot.length === 32 && c.root.every((b, i) => b === contract.censusRoot[i]);
    const stored = asRoundsOwn && storeKey ? readKeptCensus(this.round, storeKey) : null;
    if (rootIsOwn(stored)) {
      // BOUNDED AS EVERY OTHER CENSUS KEPT HERE (kanban #5527, measured on the testnet4 seats 2026-12-18: a restarted seat's JS heap went
      // from ~1.0 to ~1.75 GB in the 15 min of its catch-up and draws): a census read back from the store was kept in memory with no
      // bound - each series, census height and view start of the held rounds one more parsed census, never let go
      if (memKey) this.censuses.set(memKey, stored);
      if (this.censuses.size > Roster.CENSUS_KEPT) this.censuses.delete(this.censuses.keys().next().value);
      return stored;
    }
    // AND A SERIES ROUND'S CENSUS KEPT UNDER THE KEY BEFORE #3964 (kanban #4046, measured on the 2026-11-30 roll to 5b6104980): every
    // seat's store held its series' censuses under `series:<id>:<view start>:<census height>:round:<block>` (seat 7: 772 rows), and the
    // key #3964 added the read fields to found none of them - each restart onto the new key derived every held series' census again,
    // 20-30 min at ~100 % CPU before /roles answered under 2 s. A row under the old key is taken ONLY as the new key's is: when its root
    // is this round's own census_root, so a census a posted contract left there (#3964's attack) is never taken for a held round naming
    // another root. Taken, it is kept under the new key, so the old row is read once.
    if (asRoundsOwn && storeKey && contract.seriesId instanceof Uint8Array) {
      const legacy = readKeptCensus(this.round, `series:${toHex(contract.seriesId)}:${view.firstHeight}:${contract.censusHeight}${keysName ? `:keys${keysName}` : ''}:round:${toHex(blockHashOf(atBlock.header))}`);
      if (rootIsOwn(legacy)) {
        if (memKey) this.censuses.set(memKey, legacy);
        if (this.censuses.size > Roster.CENSUS_KEPT) this.censuses.delete(this.censuses.keys().next().value);
        if (!foreign) keepCensus(this.round, storeKey, legacy);   // kanban #4151
        return legacy;
      }
    }

    // PICK B (old-series.js): series 3cfbe516's census is read as its publisher read it, from 154152
    const readFrom = isOldTestnet4Id(contract.networkId) && contract.seriesId instanceof Uint8Array && isOldTestnet4Series(contract.seriesId)
      && view.firstHeight < OLD_TESTNET4_SERIES_CENSUS_FROM
      ? { firstHeight: OLD_TESTNET4_SERIES_CENSUS_FROM, blocks: view.blocks.slice(OLD_TESTNET4_SERIES_CENSUS_FROM - view.firstHeight) } : view;
    // THE CHAIN CENSUS IS DERIVED ONCE, THE HOSTING ROOT IS ASKED EVERY TIME (kanban #8068): while the governing root was not judged yet,
    // hostingCensus answered "not yet", nothing was kept and every ask derived the same census again (a seat stood still for minutes). This
    // base is NOT checked as any round's own: kept apart from this.censuses and the store, and never written to. Its key is all that
    // deriveCensus reads - of the contract `reads`, sumsBonds and the census height (not the series) - the view's start, the block at that
    // height and the standing keys. A failed derivation is not kept, nor one of a view without that block.
    const baseKey = memKey ? `${reads}:${contract.sumsBonds === true}:${contract.censusHeight}:${view.firstHeight}:${readFrom.firstHeight}:${keysName}@${hashOfBlock(atBlock)}` : null;
    let base = baseKey ? this.censusBases.get(baseKey) : null;
    if (!base) {
      base = censusOfView(view, contract, { network, readFrom, standingKeys });
      if (baseKey && base.ok) {
        this.censusBases.set(baseKey, base);
        if (this.censusBases.size > Roster.CENSUS_BASES_KEPT) this.censusBases.delete(this.censusBases.keys().next().value);
      }
    }
    // asked live: hosting.verdict() is also what starts the judging of a root
    let census = hostingCensus(base, view, contract, this.hosting);
    if (!census.ok) return census;

    // AND IT HAS TO BE THIS ROUND'S CENSUS - when it is being asked for as this round's.
    //
    // Every contract names a `censusRoot`, and on this path nothing compared
    // it with what the chain actually gives. A round could name any
    // thirty-two bytes, and this node would derive a different census, signer node a
    // committee out of it, and serve that - which is the divergence 5A.2
    // exists to remove, arriving from the round's own header. The spec is
    // blunt: a round whose census root is not the one its census derives to
    // "IS INVALID and no honest node will issue receipts against it".
    //
    // The comparison is against the root DERIVED HERE, from blocks, at the
    // contract's own height - not against a list anybody presented, which is
    // what `censusRootMatchesRound` is for when somebody else brings entries.
    if (!asRoundsOwn) return census;
    if (!(contract.censusRoot instanceof Uint8Array) || contract.censusRoot.length !== 32)
      return { ok: false, why: 'that round names no census root to check against the chain' };
    // FROM PROTOCOL 22 A ROOT MAY LEAVE OUT THE ABSENT (§5A.3, kanban #727): the chain census less the nodes its posting node's claim
    // names, when the claim is held here and stands against what this seat holds
    const lessAbsent = census.root.every((b, i) => b === contract.censusRoot[i]) ? null : this.absentCensus(contract, census, view, { asCommitted });
    if (lessAbsent && lessAbsent.ok) census = lessAbsent;
    if (!census.root.every((b, i) => b === contract.censusRoot[i])) {
      const answer = {
        ok: false,
        why: `that round names census root ${toHex(contract.censusRoot).slice(0, 16)} and the `
          + `chain gives ${toHex(census.root).slice(0, 16)} at height ${contract.censusHeight}${lessAbsent ? `; ${lessAbsent.why}` : ''}`,
        root: census.root,
        ...(lessAbsent && lessAbsent.refuted ? { refuted: lessAbsent.refuted } : {}),
      };
      // kept per series (or census key), so a series' other rounds naming the same root are answered from it
      // NOT KEPT WHILE ITS ABSENT CLAIM IS ONLY NOT HERE YET (kanban #727): the claim arrives by POST /absent or is fetched, and the
      // next ask must see it
      // a refusal through an absent claim is never kept per block (kanban #1367): another claim for the root may stand when it arrives
      if (atBlock && !lessAbsent) {
        if (!REFUSED_AT_BLOCK.has(atBlock)) REFUSED_AT_BLOCK.set(atBlock, new Map());
        REFUSED_AT_BLOCK.get(atBlock).set(`${kept}:${toHex(contract.censusRoot)}`, answer);
      }
      return answer;
    }

    // KEPT ONLY WHEN IT IS THIS ROUND'S OWN: a refusal above is never kept, so a view that grows into the answer is
    // still derived when it can be.
    if (memKey) this.censuses.set(memKey, census);
    if (this.censuses.size > Roster.CENSUS_KEPT) this.censuses.delete(this.censuses.keys().next().value);
    // A POSTED FOREIGN CONTRACT'S CENSUS IS HELD IN MEMORY ONLY (kanban #4151, audit #4138 q90-longrun-census-1): every invented contract (one more
    // sat of bond_min, a fresh series id) naming the real root wrote a new census_kept row, never pruned - 8 a minute for good from one seat's
    // /served answers. The store keeps the censuses of this seat's own rounds; the bounded memory map answers the posted ones
    if (!asCommitted && storeKey && !foreign) keepCensus(this.round, storeKey, census);
    return census;
  }

  /**
   * THE BONDS OF THIS ROUND'S GUARDIANS, AS EVIDENCE A PAGE CHECKS ITSELF (M3; the owner 07:33: every
   * guardian has its own bond). Every census node whose advertisement names a guardian key of the
   * round's federation under guardian_of[], with its bond transaction and the merkle branch that
   * puts it in a block of this signer node's chain view. A hint, not a count: the page proves each into
   * headers it agreed from providers and counts with the keys its own lock client read off the
   * federation (arena-client/src/guardians.js). A signer node can omit a bond here; it cannot forge one.
   */
  /**
   * THE ROUND'S GUARDIANS, FOR THE GUARDIAN POOL (§22A v4.6.4): the census nodes whose advertisement names the round's
   * federation among the ones they guard (one node is one guardian, §23A.2), by node key. None named: an empty list, and
   * the fee table keeps its two pools.
   */
  // `census`: the part of this round's census the pool reads (its entries advertising a federation), kept by a caller that asked it before
  // (the dashboard, kanban #4049) - the census is fixed per round, the seated and draining guardians are read here on every ask
  guardiansFor(roundIdBytes, { census: given = null } = {}) {
    const census = given || this.censusFor(roundIdBytes);
    if (!census.ok) return census;
    const contract = this.#held(roundIdBytes);
    const fid = toHex(contract.federationId);
    // AND THE DRAINING PREDECESSOR'S SEATED GUARDIANS (§23A.6 step 5,: "one share per seat across both
    // federations, so a guardian seated in both ... earns two shares"), until its record is CLOSED - a key listed twice
    // is paid twice by the fee table. `predecessorGuardians(fid)` is the seat's record store (federation-records.js).
    const drain = typeof this.predecessorGuardians === 'function' ? (this.predecessorGuardians(fid, Number(contract.censusHeight)) || []) : [];   // census height: drain shares end at drain_blocks (#1309)
    const seated = typeof this.seatedGuardians === 'function' ? this.seatedGuardians(fid) : null;
    return { ok: true, guardians: guardianPoolOf({ contract, census, seated, drain }) };
  }

  /**
   * WHERE EACH GUARDIAN OF A 2026.0.13 ROUND IS PAID (§22A v4.6.4, guardian-payout.js): node key hex -> the 33-byte payout key of its
   * census advertisement, for the guardians whose advert names a real one; the rest (a placeholder, no key, or not in the census)
   * are paid at their node key. Empty below the version.
   */
  guardianPayoutsFor(roundIdBytes) {
    const out = new Map();
    const census = this.censusFor(roundIdBytes);
    if (!census.ok) return out;
    const contract = this.#held(roundIdBytes);
    if (!(Number(contract.protocolVersion) >= SEATED_GUARDIAN_VERSION)) return out;
    for (const e of census.entries || []) {
      // ONLY A BODY THE NODE SIGNED NAMES ITS PAYOUT KEY (kanban #3364, audit census-a6-2-1, high; as #3348 for the emergency key): a stranger's
      // own bond to a guardian's key under another operator id, sorted after the guardian's, stood in the census with the stranger's payout key
      // and took the guardian's GUARDIAN/GATEWAY/LIQUIDITY fee share
      if (e.nodeSigned === false) continue;
      const pk = guardianPayoutKeyOf(e.advert && e.advert.payoutPubkey);
      if (pk) out.set(toHex(e.pubkey), pk);
    }
    return out;
  }

  guardianBondsFor(roundIdBytes) {
    const census = this.censusFor(roundIdBytes);
    if (!census.ok) return census;
    const contract = this.#held(roundIdBytes);
    const fid = toHex(contract.federationId);
    const view = this.chainFor({ contract, roundIdBytes });

    // ONE INDEX PER VIEW (the rounds of a series share their view): built once, not on every ask.
    const where = whereIn(view);
    const bonds = [];
    for (const e of census.entries) {
      if (!((e.advert && e.advert.guardianOf) || []).some((g) => toHex(g.federationId) === fid)) continue;
      const at = where.get(toHex(e.txid));
      if (!at) continue;
      // AND ITS NEWEST ADVERTISEMENT UPDATE, where the census applied one (§5A.2): the page proves it into its own headers
      // and reads the guardian keys from it, not from the bond's first advertisement
      const up = e.updatedBy ? where.get(toHex(e.updatedBy.txid)) : null;
      const bond = proofAt(at);
      bonds.push({
        nodePubkey: toHex(e.pubkey), position: bond.position, transaction: bond.transaction, branch: bond.branch,
        ...(up ? { update: proofAt(up) } : {}),
      });
    }
    return { ok: true, federationId: fid, bonds };
  }

  /**
   * THE ROUND'S WHOLE CENSUS AS EVIDENCE A CLIENT CHECKS ITSELF (spec 5A.6): each entry's bond transaction
   * and the merkle branch that puts it in a block of this node's view, with the update and the re-affirmation the census
   * applied to it. The client proves each into headers it agreed, rebuilds every entry and compares their root with the
   * round's census_root (arena-protocol client-committee.js) - so this node can withhold, never forge, and a withheld or
   * altered entry is a root that does not match.
   */
  censusEvidenceFor(roundIdBytes) {
    const census = this.censusFor(roundIdBytes);
    if (!census.ok) return census;
    const contract = this.#held(roundIdBytes);
    const evidence = censusEvidenceOf(census, this.chainFor({ contract, roundIdBytes }));
    if (!evidence.ok) return evidence;
    const { entries } = evidence;
    // THE NODES LEFT OUT FOR THEIR PROTOCOL VERSION (scope 3): bonded, but speaking no version this round runs - the
    // page names them ("protocol too old"); what decides the round is the root above, which they are not in
    const tooOld = (census.excluded || []).filter((x) => x.tooOld && x.pubkey)
      .map((x) => ({ node: toHex(x.pubkey), speaks: (x.speaks || []).map(Number) }));
    return { ok: true, root: toHex(census.root), censusHeight: contract.censusHeight, entries, ...(tooOld.length ? { tooOld } : {}) };
  }

  /**
   * EVERY SIGNER NODE THIS ROUND HAS, over the roles its contract names slots for.
   *
   * A contract carries one flat `nodes` list, so the assigned set is the union
   * of the role committees - a node assigned for either pool is assigned.
   */
  signerNodesFor(roundIdBytes) {
    const signerNodes = new Map();
    for (const role of ['game', 'settlement']) {
      const picked = this.committeeFor(roundIdBytes, role);
      if (!picked.ok) return picked;
      for (const e of picked.committee) signerNodes.set(toHex(e.pubkey), e.pubkey);
    }
    return { ok: true, signerNodes: [...signerNodes.values()] };
  }

  /**
   * ASSIGN THE ROUND'S SIGNER NODES, and refuse one whose contract names anybody else.
   *
   * 26's ruling: the assigned set from the chain census is the only list that
   * counts. `contract.nodes` is what a round's author wrote down, so it is
   * CHECKED against the signer nodes - exactly, both ways - and a contract naming a
   * stranger, omitting a assigned node, or being a different set altogether is
   * refused by name rather than rewritten or accepted on overlap.
   *
   * The signer nodes are stored, so `takeReceipt` and the verdict read the census's
   * answer rather than each deciding for themselves.
   */
  assignSignerNodes(roundIdBytes) {
    const row = this.round.get(roundIdBytes);
    if (!row) return { ok: false, why: 'this node holds no such round' };
    const contract = decodeRoundContract(new Uint8Array(row.contract));

    const seatedNow = this.signerNodesFor(roundIdBytes);
    if (!seatedNow.ok) return seatedNow;
    // A V2 ROUND NAMES NO DRAW (2026.0.2RULED 2026-10-13): nothing is compared against the contract -
    // its signer nodes are the census's answer alone, the one draw's seats (the certified seated set once the seating
    // stands, its first 7 before), written into this seat's stored contract (round.seatDrawFree)
    if (namesNoDraw(contract)) {
      const picked = this.committeeFor(roundIdBytes, 'settlement');
      if (!picked.ok) return picked;
      const keys = picked.committee.map((e) => e.pubkey);
      this.round.seatDrawFree(roundIdBytes, keys);
      return { ok: true, signerNodes: keys };
    }
    // THE CONTRACT NAMES THE DRAW (§5A.7, decision A of): every node drawn for either role - 9 for 7 seats where
    // the census has them, the seats themselves where it has no more (testnet4: 7) - and the seating says who serves
    const drawnUnion = new Map();
    for (const role of ['game', 'settlement']) {
      const picked = this.committeeFor(roundIdBytes, role);
      if (!picked.ok) return picked;
      for (const e of picked.drawn || picked.committee) drawnUnion.set(toHex(e.pubkey), e.pubkey);
    }
    const assigned = { ok: true, signerNodes: [...drawnUnion.values()] };

    const named = Array.isArray(contract.nodes) ? contract.nodes : [];
    const have = new Set(assigned.signerNodes.map(toHex));
    const says = new Set(named.map(toHex));

    const strangers = [...says].filter((k) => !have.has(k));
    const missing = [...have].filter((k) => !says.has(k));
    if (strangers.length || missing.length)
      return {
        ok: false,
        why: `that round names ${named.length} committee ${named.length === 1 ? 'key' : 'keys'} and `
          + `the census assigns ${assigned.signerNodes.length}: `
          + `${strangers.length} the chain did not assign`
          + `${strangers.length ? ` (${strangers[0].slice(0, 16)})` : ''}, `
          + `${missing.length} assigned ${missing.length === 1 ? 'node' : 'nodes'} it does not name`
          + `${missing.length ? ` (${missing[0].slice(0, 16)})` : ''}`,
      };

    this.round.recordSignerNodes(roundIdBytes, assigned.signerNodes);
    return { ok: true, signerNodes: assigned.signerNodes };
  }

  /**
   * The committee for a role, or the reason this round cannot be held.
   *
   * `selectCommittee` is what refuses a census smaller than the network's
   * minimum - a caller that pre-checked it here would be the second place that
   * rule lived, and the two would drift.
   */
  /**
   * A SERVED ROUND IS CREDITED ONLY WHEN THE CHAIN PROVES ITS CONTRACT OLDER THAN ITS BEACON (kanban #4315, ruling #4437 (c)): the round's
   * own publication or its series' (the duty posting's OP_RETURN commits the series id) confirmed in a block strictly below the beacon block,
   * found in this seat's own view - for every stake. #chainCheck lets a free round join without one (it moves no money), and two colluding
   * seats ground a hand-made free round's contract after its beacon until the draw named both of them: listed as served, a share of every
   * item purchase and ACTIVE for funding without sitting on a round. A free round of the network is duty-posted and passes; a hand-made one
   * (POST /round, stake 0, no posting) is still played and earns its nodes nothing. { ok } or { ok: false, why }.
   */
  publishedBelowBeacon(roundIdBytes, contract) {
    const view = this.chainFor({ contract, roundIdBytes });
    if (!view || view.pending || !Array.isArray(view.blocks) || !view.blocks.length) return { ok: false, why: 'this node holds no chain view for that round' };
    const series = contract.seriesId instanceof Uint8Array;
    // kanban #4817: the key names the view's last block hash, not only its extent - a same-length reorg (#4147 reads the view again to the
    // same first height and length) that took the publication back, or mined it below the beacon, is answered for the branch now held
    const last = view.blocks[view.blocks.length - 1];
    if (!last || !(last.header instanceof Uint8Array)) return { ok: false, why: 'this node\'s chain view for that round holds no headers' };
    const key = `${series ? `series:${toHex(contract.seriesId)}` : toHex(roundIdBytes)}:${publicationReads(contract)}:${contract.committeeTimeMs}:${contract.censusConfirmations}:${view.firstHeight}:${view.blocks.length}:${hashOfBlock(last)}`;
    if (this.publishedChecks.has(key)) return this.publishedChecks.get(key);
    let answer;
    const named = beaconFromChain(contract, { headers: view.blocks.map((b) => b.header), firstHeight: view.firstHeight });
    if (!named.ok) answer = named;
    else if (series) {
      const found = findSeriesPublication(view, contract.seriesId, { signed: this.#seriesRule(contract) });
      // kanban #5223: `missing` - its beacon named and no publication below it in this view, so no round of it is ever drawn here
      answer = !found ? { ok: false, missing: true, why: `this node's chain view holds no publication of series ${toHex(contract.seriesId).slice(0, 16)}` }
        : found.height < named.height ? { ok: true }
          // kanban #5222: `late` - published at or after its beacon, so no round of it is ever drawn (dup-ask.js dayPostingsKept)
          : { ok: false, late: true, why: `series ${toHex(contract.seriesId).slice(0, 16)} was published at ${found.height}, not below its beacon block ${named.height}` };
    } else {
      const published = findPublication(view, roundIdBytes);
      answer = publicationIsBeforeBeacon({ roundId: roundIdBytes, tx: published && published.tx, txHeight: published ? published.height : undefined, beaconHeight: named.height });
    }
    this.publishedChecks.set(key, answer);
    if (this.publishedChecks.size > Roster.CENSUS_KEPT) this.publishedChecks.delete(this.publishedChecks.keys().next().value);
    return answer;
  }

  /**
   * THE DRAW A SERVED ROUND IS CREDITED BY (kanban #3147, #3867, #4315 - server.js drawnOfServed): the node keys the census draws for a round
   * (game and settlement draws, the reserve seats too), read from its contract as GET /served hands it - checked against the round's id, drawn
   * on the census at the contract's height and the beacon (committeeFor `posted`, GET /served's own budget #4208), its contract published below
   * its beacon (publishedBelowBeacon) - and the threshold its committee signs by. { keys: Set of hex, threshold } or null.
   */
  servedDraw(rid, contractBytes, { template = null, check = false } = {}) {
    if (!(contractBytes instanceof Uint8Array)) return null;
    let c; try { c = decodeRoundContract(contractBytes); } catch { return null; }
    if (toHex(roundIdOfContract(c)) !== toHex(rid)) return null;
    if (template && c.seriesId !== undefined && c.seriesId !== null) {
      let t; try { t = template(toHex(c.seriesId)); } catch { t = null; }
      if (!t) return null;
      if (!isRoundOf(c, t).ok) return { keys: new Set(), threshold: null };   // a certain no: nobody is drawn, not "cannot say", which leaves the reader's own copy standing
      const mine = this.#held(rid);
      if (mine && contractName(mine) !== contractName(c)) return null;
    }
    const out = new Set();
    for (const role of ['game', 'settlement']) {
      const p = this.committeeFor(rid, role, { posted: c, served: check ? 'check' : true });
      if (!p || !p.ok) return null;
      for (const e of p.drawn || p.committee) out.add(toHex(e.pubkey).toLowerCase());
    }
    let published; try { published = this.publishedBelowBeacon(rid, c); } catch { published = null; }
    if (!published || !published.ok) return null;
    return { keys: out, threshold: Math.min(receiptsNeeded(c.gameVerifySlots), receiptsNeeded(c.settlementSlots)) };
  }

  /**
   * ASSIGNED ONCE PER ROUND, FROM THE CENSUS ROOT AND THE SEED (2026-09-18 01:30, the ghost lag).
   *
   * Keyed on the view's length it was rebuilt on every block - about ten a minute on the Daily - and that rebuild was
   * the 132-165 ms left sitting in the pictured truck's stalls. A committee cannot change when a header arrives: the
   * census is fixed at the round's census height and the seed is the randomness published after the round id, fixed
   * once the view reaches the beacon. So the key is what the answer is made of. A different census root or a different
   * seed misses and is assigned again; a refusal is never kept; and the chain check behind the seed still runs when the
   * view grows, so nothing is verified less often than before.
   */
  // `posted`: THE CONTRACT OF A ROUND THIS SEAT DOES NOT HOLD, already checked against its id by the caller - a market on a
  // game's source round fetched from its seats (game-market.js, feature 6). The draw is the same: the census at the
  // contract's height (its root checked against the chain), the beacon's seed. A round the seat holds is drawn on its own copy.
  // `asCommitted`: drawn on the census as its root commits, its absent claim's proofs not checked again - a seating named as proof
  // of an absence (presence-book drawOf, kanban #727), never a round this seat serves
  // `served` (kanban #4208): the contract is one of GET /served's rounds (drawnOfServed), drawn on the served budget
  // THE CONTRACT ITSELF IS IN EVERY KEY (kanban #7352): a series round's id does not hash it, so a posted copy with other slots had its draw kept and
  // answered for the genuine round once this seat held it (contractName; '' for a round of no series)
  committeeFor(roundIdBytes, role, { posted = null, asCommitted = false, served = false } = {}) {
    const held = this.#held(roundIdBytes);
    const contract = held || posted;
    const given = held ? null : posted;
    const census = contract ? this.censusFor(roundIdBytes, null, { ...(given ? { posted: given, foreign: true, served } : {}), asCommitted }) : null;   // kanban #3863, #4208
    // kanban #4374: a posted round whose census is refused or pending is not seeded (its chain check is not run for nothing), and its
    // draw is charged to the #3863 budget; a refused seed is answered here, not asked a second time below
    if (given && census && !census.ok) return census;
    const seeded = contract ? this.seedFor(roundIdBytes, contract, given ? { foreign: true, served } : {}) : null;
    if (given && seeded && !seeded.ok) return { ok: false, why: seeded.why, root: census && census.root, ...(seeded.pending ? { pending: true } : {}) };
    // AND TAKE THE TABLE'S SEATING (pick (c)): the certificate of the table's first round seats every round of it
    const anchor = contract ? tableAnchorOf(contract) : null;
    const seated = this.seatedFor ? this.seatedFor(anchor ? anchor.anchorId : roundIdBytes, role, roundIdBytes) : null;   // the seating at this round (kanban #1020)
    const kept = census && census.ok && seeded && seeded.ok && seeded.seed
      ? `${toHex(roundIdBytes)}:${contractName(contract)}:${role}:${toHex(census.root)}:${toHex(seeded.seed)}:${seated ? seated.join(',') : '-'}${asCommitted ? ':committed' : ''}` : null;
    if (kept && this.committees.has(kept)) return this.committees.get(kept);
    const answer = timed(`committee assigned ${toHex(roundIdBytes).slice(0, 8)}`,
      () => this.#committeeFor(roundIdBytes, role, seated, given, asCommitted, served), { over: 20 });
    if (kept && answer.ok) {
      this.committees.set(kept, answer);
      if (this.committees.size > this.#perRoundKept()) this.committees.delete(this.committees.keys().next().value);
    }
    return answer;
  }

  /**
   * A ROUND'S DRAWN ATTESTORS (kanban #630, protocol 21): the 7 node keys of its census drawn on the attestor seed - the same census and
   * beacon its committees are drawn on, so every seat names the same 7. { ok, attestors: [entry], root } or why it cannot say.
   */
  heartbeatCommitteeFor(roundIdBytes, slot, { asCommitted = false } = {}) {
    // A ROUND'S HEARTBEAT COMMITTEE (§5A.3, protocol 22, kanban #727, the owner 2026-10-27): the 9 node keys of its census drawn for heartbeat
    // slot `slot` on its own seed off the round's committee seed (heartbeat.js drawHeartbeat) - the census and beacon its seats are drawn
    // on, so every seat and the client name the same 9. Also the census's node keys (every one of them is expected to beat) and the
    // nodes the census left out as absent (they beat to come back). `asCommitted`: as for committeeFor, a slot named as proof.
    // { ok, committee: [entry], census: [hex], leftOut: [hex], closeMs, root } or why not.
    const contract = this.#held(roundIdBytes);
    if (!contract) return { ok: false, why: 'this node holds no such round' };
    if (!hasHeartbeats(contract)) return { ok: false, none: true, why: 'that round has no heartbeat slots (below 22, or a table\'s later round)' };
    const census = this.censusFor(roundIdBytes, null, { asCommitted });
    if (!census.ok) return census;
    const seeded = this.seedFor(roundIdBytes, contract);
    if (!seeded.ok) return { ok: false, why: seeded.why, root: census.root };
    const kept = `${toHex(roundIdBytes)}:heartbeat-${slot}:${toHex(census.root)}:${toHex(seeded.seed)}`;
    if (this.committees.has(kept)) return this.committees.get(kept);
    let committee;
    try { committee = drawHeartbeat({ entries: census.entries, contract, committeeSeed: seeded.seed, slot }); } catch (e) { return { ok: false, why: e.message, root: census.root }; }
    const answer = { ok: true, committee, census: [...new Set(census.entries.map((e) => toHex(e.pubkey)))], leftOut: (census.absent || []).map((a) => a.node),
      closeMs: heartbeatCloseMs(contract, slot), root: census.root };
    this.committees.set(kept, answer);
    if (this.committees.size > this.#perRoundKept()) this.committees.delete(this.committees.keys().next().value);
    return answer;
  }

  /**
   * WHAT A ROUND ASKS OF ITS TEMPLATE-3 BONDS (5A.3B, kanban #972): { ok, plan }, roundPresigPlan over the census and seed its committees are drawn on. A census with none costs a look at its
   * entries and draws nothing. `tweakPoint` was given at construction.
   */
  slashHoldsFor(roundIdBytes, { posted = null } = {}) {
    const contract = this.#held(roundIdBytes) || posted;
    if (!contract) return { ok: false, why: 'this node holds no such round' };
    const census = this.censusFor(roundIdBytes, null, this.#held(roundIdBytes) ? {} : { posted });
    if (!census.ok) return census;
    if (!census.entries.some(presignedBond)) return { ok: true, plan: new Map() };
    const seeded = this.seedFor(roundIdBytes, contract);
    if (!seeded.ok) return { ok: false, why: seeded.why, root: census.root };
    const kept = `${toHex(roundIdBytes)}:${contractName(contract)}:holds:${toHex(census.root)}:${toHex(seeded.seed)}`;
    if (this.committees.has(kept)) return this.committees.get(kept);
    const answer = roundPresigPlan({ entries: census.entries, contract, panels: drawPanels({ entries: census.entries, contract, committeeSeed: seeded.seed }), tweakPoint: this.tweakPoint });
    if (answer.ok) {
      this.committees.set(kept, answer);
      if (this.committees.size > this.#perRoundKept()) this.committees.delete(this.committees.keys().next().value);
    }
    return answer;
  }

  /** THE ROUND'S TWO PANELS, redrawn from this node's census and the round's seed (5A.3B): { ok, panelA, panelB } of keys. Whoever judges a release reads them here, and never off the accuser. */
  slashPanelsFor(roundIdBytes, { posted = null } = {}) {
    const contract = this.#held(roundIdBytes) || posted;
    if (!contract) return { ok: false, why: 'this node holds no such round' };
    const census = this.censusFor(roundIdBytes, null, this.#held(roundIdBytes) ? {} : { posted });
    if (!census.ok) return census;
    const seeded = this.seedFor(roundIdBytes, contract);
    if (!seeded.ok) return { ok: false, why: seeded.why };
    const panels = drawPanels({ entries: census.entries, contract, committeeSeed: seeded.seed });
    return panels.ok === false ? panels : { ok: true, panelA: panels.panelA.map((e) => e.pubkey), panelB: panels.panelB.map((e) => e.pubkey) };
  }

  attestorsFor(roundIdBytes) {
    const contract = this.#held(roundIdBytes);
    if (!contract) return { ok: false, why: 'this node holds no such round' };
    const census = this.censusFor(roundIdBytes);
    if (!census.ok) return census;
    const seeded = this.seedFor(roundIdBytes, contract);
    if (!seeded.ok) return { ok: false, why: seeded.why, root: census.root };
    const kept = `${toHex(roundIdBytes)}:attest:${toHex(census.root)}:${toHex(seeded.seed)}`;
    if (this.committees.has(kept)) return this.committees.get(kept);
    let attestors;
    try { attestors = drawAttestors({ entries: census.entries, contract, committeeSeed: seeded.seed }); } catch (e) { return { ok: false, why: e.message, root: census.root }; }
    const answer = { ok: true, attestors, root: census.root };
    this.committees.set(kept, answer);
    if (this.committees.size > this.#perRoundKept()) this.committees.delete(this.committees.keys().next().value);
    return answer;
  }

  #committeeFor(roundIdBytes, role, seated = null, posted = null, asCommitted = false, served = false) {
    const census = this.censusFor(roundIdBytes, null, { ...(posted ? { posted, foreign: true, served } : {}), asCommitted });   // kanban #3863, #4208
    if (!census.ok) return census;

    const contract = posted || this.#held(roundIdBytes);

    // THE LOTTERY IS DRAWN ON THE BEACON'S SEED. Not on `contract.committeeSeed`:
    // that field is the author's claim about it, and 34 offline tries were
    // enough to make it signer node a chosen pair.
    const seeded = this.seedFor(roundIdBytes, contract, posted ? { foreign: true, served } : {});   // kanban #4374
    if (!seeded.ok) return { ok: false, why: seeded.why, root: census.root };

    // THE DRAW (§5A.7): more than the seats - 9 for 7 - in score order; the committee is who a seating certificate seats,
    // and before one stands the draw's first slots (as every round was drawn before reserve seats)
    let drawn;
    try {
      drawn = drawCommittee({ entries: census.entries, contract, role, committeeSeed: seeded.seed });
    } catch (e) { return { ok: false, why: e.message, root: census.root }; }
    const slots = slotsForRole(contract, role);
    const committee = seated ? drawn.filter((e) => seated.includes(toHex(e.pubkey))) : drawn.slice(0, slots);
    // A HELD SEATING IS THE WHOLE COMMITTEE, NOT ITS OVERLAP WITH TODAY'S DRAW (ruling #4430, comment 13105, kanban #4237): a reorg past the
    // beacon draws the round again; a round that took entries keeps the seating certified then (seating-agent keepCertOnce, #2083), and its
    // locks and stake shares belong to that committee. Filtering it by the new draw left 3 of 7 (below threshold) - the round could never
    // settle. Every member the held certificate seats counts, in the draw's order and then the certificate's, each by its census entry; a
    // member whose bond is gone from the census is not there (below threshold the round is VOID, as any committee that cannot sign)
    if (seated && committee.length < seated.length) {
      const have = new Set(committee.map((e) => toHex(e.pubkey)));
      const byKey = new Map();
      for (const e of census.entries) { const k = toHex(e.pubkey); if (!byKey.has(k)) byKey.set(k, e); }
      for (const k of seated) if (!have.has(k) && byKey.has(k)) { have.add(k); committee.push(byKey.get(k)); }
    }

    return {
      ok: true,
      role,
      committee,
      drawn,
      seated: !!seated,
      root: census.root,
      eligible: census.entries.length,
      // NOT THE CENSUS'S EXCLUDED AND UNCHECKED LISTS (kanban #5527: heap snapshots of an isolated testnet4 seat copy on the live 42 tree -
      // the kept committees grew 45 -> 85 -> 172 -> 216 MB in its first 40 min, 163 MB of it 368 `excluded` lists of censuses long gone
      // from Roster.censuses, each ~0.45 MB of refused entries with their advertisements, held only by the answers kept here). No reader
      // of a committee reads them; the census itself still has them (censusFor).
    };
  }
}
