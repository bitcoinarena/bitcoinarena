// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ONE NODE'S SIDE OF MAKING A CENSUS KEY WITH ARENA_REQUIRE_CENSUS_DEAL_PROOF ON (kanban #6287, #6273; 5A.3B, #972, #1034 answer 5, #1041). censusKeyRunOf chooses between this file
// and census-key-run.js.
// Every height comes from the chain and the run from the census, so a seat needs no one's word to know the run, and nothing here is asked of a coordinator.
//
//   WHEN           founding_window from the epoch's first height e x E, and only if the newest key has been named by a bond (censusKeyPlan). A holder of no share sits it out
//   DEALS          first half: each holder deals once, signed by its node key, to every other holder, and any deal it missed is pulled from a few peers each pass
//   THE MIDPOINT   the deals held at it are the first set. The check runs there, in one batch. A holder whose share of a deal is bad complains, if the dealer proved the deal
//                  (#6273, ruling 22072): every holder checks that complaint itself and drops the dealer. A deal without its dealer's proof is dropped by its reader alone
//   THE STATEMENT  CENSUS_SIGN_FROM blocks after the midpoint: a deal needs one block to reach the holder it is bad for, and the complaint one block back. A node signs the
//                  CensusKeyRecord of the deals it held at the midpoint and has not dropped
//   SIGNING AGAIN  a dealer only moves forward: absent, held, dropped by a proof (kanban #6287). In a keygen, while no record is complete here, a holder whose set changed signs again,
//                  at most once a block. A statement counts for the record it names.
//   THE RECORD     holders of the threshold on one hash make the key. No hash gets there: the key fails and the newest stands. Two can: the chain keeps the first anchored, and
//                  a holder keeps its shares of every complete record and of the chain's, its deals taken from a peer that has them
//   THE ANCHOR     any holder, from its own wallet, in duty order: rank k posts from (k - 1) x 6 blocks after the record is complete. One that cannot pay says so and the next
//                  takes it. Nobody is paid and nobody is punished (kanban #1041 answer 1)
//
// A RESHARE (kanban #1048 answer 1), in the same epoch's window and beside its keygen, is a run of the same steps with one before them:
//
//   THE TRIGGER    the chain's: the plan of the epoch names the oldest live key held under 80 % by the census (census-key-chain.js planAt), so every node reads one answer
//   READY          first quarter: each old holder signs ReshareReady { key, run }, the run being the epoch, and those signatures go round the old holders
//   THE LIST       from the quarter's end, the first old holder in duty order with signatures covering the old threshold anchors them, rank k from (k - 1) blocks after it.
//                  The first valid anchor of a run is `present`, and the dealers are fixed from it (reshareDealers). No anchor, no reshare
//   DEALS ON       the rest of the window as a keygen, the old holders dealing their parts to the new census. A dealer that is gone fails the run: each part is a term over exactly that
//                  set. Nothing is lost, the old shares stand, and the next epoch's window starts again
//   A BAD DEALER   an old holder holds the old polynomial, so it reads each dealer's part off it, names a dealer whose constant term differs and drops its deal (#1050 reading 6). That fails
//                  the run too, and the name is kept: the next list this node posts leaves that dealer out where the others still cover the old threshold. A new holder has
//                  no old polynomial and nothing to check a name against, so it names nobody; a run it cannot read just fails
//   THE RECORD     as a keygen's, by the new census. Its 'K' anchor names the same public key, and when it stands the new shares are the key's and the old go
import { schnorr } from './schnorr.js';
import { censusHeightOfEpoch, censusKeyAnchor, censusKeyDrawHeight, censusKeyEpochOf, censusKeyRecordId, censusKeyShares, censusKeyWindow, decodeCensusKeyRecord,
  encodeCensusKeyBody, encodeReshareList, reshareAnchor, reshareReadyId, reshareWindow } from '../../arena-protocol/src/census-key.js';
import { censusComplaintHolds, censusDealId, censusDealValues, censusRecordAgreed, censusRunId, decodeCensusComplaint, decodeCensusDeal, joinSignedCensusDeal, reshareConstant, reshareDealers, splitSignedCensusDeal
 } from '../../arena-protocol/src/census-dkg.js';
import { dutyOrder } from '../../arena-protocol/src/duty.js';
import { dealerIsProven } from '../../arena-protocol/src/dkg.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { feldmanGroup } from './curve.js';
import { slicer, censusDealProven, DEAL_PROOF_HEADER } from './dkg.js';
import { censusKeyInWorker } from './census-key-work.js';
import { capAnswer, PEER_ANSWER_BYTES } from './peer-read.js';   // kanban #4725
import { CensusKeyStore } from './census-key-store.js';
import { ProvenCensusKeyStore } from './census-key-store-proven.js';
import { ANCHOR, anchorStateOf, CENSUS_KEY_POST_STEP, CENSUS_KEY_REORG_DEPTH, censusKeyPostOrder, censusKeySigners, createCensusKeyRun, RESHARE_POST_STEP,
  reshareSignedElsewhere, signedElsewhereWhy, signedOfRow } from './census-key-run.js';
import { transact } from './store.js';

/** From the midpoint, how many blocks until the first statement (kanban #6287, spec 22924): a bad deal and the complaint about it are two ways, and each may take a block. */
export const CENSUS_SIGN_FROM = 2;
/**
 * Between a seat's own check of a deal and its signing that deal, by its own clock (spec 23065, 23096): blocks are a time only when they take time, and on testnet4 a fifth of them
 * come two or more at once. Wherever this run counts blocks so that another seat is heard, this wait is beside them. No rule that others check: a later statement is taken like any other.
 */
export const CENSUS_SIGN_WAIT_MS = 60000;
/** How many blocks after it came a deal that came after the midpoint is signed: the holder it is bad for reads it and complains first. */
export const CENSUS_LATE_DEAL_BLOCKS = 3;
/** A complaint in hex is 464 characters; a longer one a peer lists is not looked at, and its text not kept. */
const COMPLAINT_HEX_MAX = 512;
const PROOF_HEX = /^[0-9a-f]{128}$/;
/** How much of a deal's tag names it in a set: a wrong one only makes a set whose record is not the one asked for. */
const TAG_SHORT = 16;
/** How many deals a run keeps the verdict on: twice the most dealers it can have. */
const DEAL_VALUES_KEPT = 2048;
const ANCHOR_MOVES = Object.freeze({ [ANCHOR.NONE]: [ANCHOR.SENDING, ANCHOR.SENT], [ANCHOR.SENDING]: [ANCHOR.REFUSED, ANCHOR.SENT, ANCHOR.SENDING], [ANCHOR.REFUSED]: [ANCHOR.SENDING, ANCHOR.SENT], [ANCHOR.SENT]: [] });
const safeVerify = (sig, msg, key) => { try { return schnorr.verify(sig, msg, key); } catch { return false; } };
const reach = (u) => String(u || '').replace(/^ws(s?):/, 'http$1:').replace(/(?<!\/)\/+$/, '');
const dealersOf = (r) => (r.run.reshare ? r.run.reshare.dealers : r.run.holders);

/**
 * `store` ProvenCensusKeyStore; `key`, `secret` the node's; `tipHeight()`; `blockHashAt(height)`; `censusEntriesAt(height)`; `standing()` the keys that stand, `scannedTo()` how far they
 * were read, `plan(epoch)`, `reshareList(keyHex, run)`, `generationOf(keyHex)` and `recordOf(epoch)` (census-key-chain.js); `post({ body, output })` sends an anchor from this node's wallet and answers
 * { ok, txid } or { ok: false, why }; `fetchFn`; `work` the worker's jobs; `clock` ms that only go forward. A pass does one step at a time, and a step that fails is tried again on the
 * next - a job of the worker that fails, after a rest that grows (kanban #6971).
 */
function createProvenCensusKeyRun({ store, network, networkId, key, secret, firstHeight, foundingWindow, censusConfirmations, genesis = null, sharesMax = undefined,
  tipHeight, blockHashAt, censusEntriesAt, standing, scannedTo, plan, reshareList, generationOf, recordOf = () => null, post = null, fetchFn = fetch, work = censusKeyInWorker, peersPerPass = 8, pushAtOnce = 8,
  timeoutMs = 20000, reorgDepth = CENSUS_KEY_REORG_DEPTH, log = () => {}, clock = () => performance.now() }) {
  const me = toHex(key);
  const runs = new Map();               // epoch:hash[:key] -> the run, read once
  const active = new Map();             // run id hex -> the runs doors answer for: this epoch's keygen and its reshare
  let ready = null;                     // the reshare whose ReshareReady is going round: { target, window, id, peers, order }
  let running = false;
  let lastWhy = null;
  const retiredShares = new Set();
  const keptShares = new Set();         // key:epoch whose old shares were said to be kept

  /** Over the row's signature, never without it (kanban #7963). `change` comes last. */
  const setState = (r, change) => transact(store.db, () => { r.state = { ...signedOfRow(store.runState(r.run.runId), r.state), ...change }; store.putRunState(r.run.runId, r.run.epoch, r.state); });
  /** True where another process has signed in this run: its signature is taken into memory, and this one signs nothing on what it knew before. */
  const signedByAnother = (r) => { const before = r.state; r.state = signedOfRow(store.runState(r.run.runId), before); return r.state !== before; };
  /** THE ANCHOR'S ONE TRANSITION (kanban #1188): compare and set on the row, written before anything follows from it. False when `from` is not the state now. */
  function anchorMove(r, from, to, data = {}) {
    if (anchorStateOf(r.state) !== from || !ANCHOR_MOVES[from].includes(to)) return false;
    setState(r, to === ANCHOR.SENT ? { anchored: data.txid, anchor: { state: to, txid: data.txid, at: data.at ?? null } } : { anchor: { state: to, ...data } });
    return true;
  }
  /** Sent by another, as the chain shows: from whatever state this node's own try is in. */
  const anchoredByAnother = (r, tip) => { const from = anchorStateOf(r.state); if (from !== ANCHOR.SENT) anchorMove(r, from, ANCHOR.SENT, { txid: 'by another', at: tip }); };
  const lastStood = new Map();          // run id hex -> the last height this node saw its key on the chain (kanban #4604), in memory: after a restart the sent height counts
  /**
   * A COMPLETE RUN'S ANCHOR AS THE CHAIN SHOWS IT (kanban #4604): `stands` whether its key is on the chain now. Standing -> sent (by another, if not by this node). Not standing
   * while sent: once the scan reads the tip and CENSUS_KEY_POST_STEP blocks passed since it was sent or last seen, the anchor is off the chain (a reorg, a conflicted or evicted
   * transaction), so the run goes back to none and the posting order starts again from this height. The record is still threshold-signed and still due.
   */
  function anchorFollowsChain(r, tip, stands) {
    const id = toHex(r.run.runId), from = anchorStateOf(r.state);
    if (stands) { lastStood.set(id, tip); if (from !== ANCHOR.SENT) anchoredByAnother(r, tip); return; }
    if (from !== ANCHOR.SENT) return;
    const read = scannedTo();
    if (read === null || read === undefined || read < tip) return;
    const since = Math.max(Number((r.state.anchor && r.state.anchor.at) ?? r.state.complete) || 0, lastStood.get(id) ?? 0);
    if (tip < since + CENSUS_KEY_POST_STEP) return;
    const was = String(r.state.anchored || '').slice(0, 64);
    setState(r, { anchored: null, again: tip, anchor: { state: ANCHOR.NONE, at: tip, left: was } });
    lastStood.delete(id);
    log(`[census-key] epoch ${r.run.epoch}: the anchor ${was} is not on the chain at ${tip}: the record is posted again in rank order`);
  }

  /** The census of an epoch and its shares, from the chain alone, or null while it is not readable. */
  async function censusOf(epoch) {
    const hash = await blockHashAt(censusKeyDrawHeight(epoch, network));
    if (!hash) return null;
    const censusHeight = censusHeightOfEpoch(epoch, network, censusConfirmations);
    if (censusHeight === null) return null;
    const entries = await censusEntriesAt(censusHeight);
    if (!entries) return null;
    const shares = censusKeyShares({ entries, network, genesis, blockHash: fromHex(String(hash)), ...(sharesMax ? { sharesMax } : {}) });
    const endpoints = new Map();
    for (const e of entries) if (e.advert && e.advert.endpoint) endpoints.set(toHex(e.pubkey), reach(e.advert.endpoint));
    return { hash: String(hash), censusHeight, shares, endpoints };
  }

  /** The keygen of an epoch, or null while it is not readable or none is due. */
  async function runOf(epoch) {
    const census = await censusOf(epoch);
    if (!census) return null;
    const memo = `${epoch}:${census.hash}`;
    if (runs.has(memo)) return runs.get(memo);
    const { censusHeight, endpoints, shares: { holders, total, threshold } } = census;
    if (holders.length < 2) { lastWhy = `the census at ${censusHeight} has ${holders.length} holder(s)`; return null; }
    const runId = censusRunId({ networkId, epoch, censusHeight, holders, threshold });
    const run = { runId, networkId, epoch, censusHeight, holders, total, threshold, needed: threshold };
    const r = { run, peers: run.holders.map((h) => endpoints.get(h.key)).filter((u, i) => u && run.holders[i].key !== me), order: censusKeyPostOrder({ networkId, epoch, holders }),
      window: null, state: store.runState(runId), heard: new Set(), refused: new Map(), falsely: new Set(), unproven: new Set(), kept: 0, values: new Map(), looked: new Map(), told: new Set(), fetched: new Map(), holder: holders.some((h) => h.key === me), dealer: holders.some((h) => h.key === me), part: null };
    runs.set(memo, r);
    return r;
  }

  /** A reshare's run once its list stands: the old holders it names deal to the new census, each to the x of its epoch's shares. Null where that census cannot make one. */
  async function reshareRunOf(epoch, target, list, window, signed = null) {
    const census = await censusOf(epoch);
    if (!census) return null;
    const memo = `${epoch}:${census.hash}:${target.key}${signed ? `:${signed}` : ''}`;
    if (runs.has(memo)) return runs.get(memo);
    const { censusHeight, endpoints, shares: { holders, total, threshold } } = census;
    const dealing = reshareDealers({ holders: target.holders, threshold: target.threshold, present: list.present });
    if (!dealing.ok || holders.length < 2) { lastWhy = dealing.why || `the census at ${censusHeight} has ${holders.length} holder(s)`; return null; }
    const held = store.held(target.publicKey, target.generation.epoch);
    const dealer = dealing.dealers.some((h) => h.key === me);
    if (dealer && !held) { lastWhy = `this node is a dealer of the reshare of ${target.key.slice(0, 16)} and holds no shares of it`; return null; }
    const runId = censusRunId({ networkId, epoch, censusHeight, holders, threshold, reshareOf: target.publicKey, dealers: dealing.dealers.map((h) => h.key) });
    const run = { runId, networkId, epoch, censusHeight, holders, total, threshold, needed: threshold, reshare: { dealers: dealing.dealers, xs: dealing.xs, oldThreshold: target.threshold,
      oldCommitments: held ? held.commitments : null, groupPublicKey: Uint8Array.from([0x02, ...target.publicKey]) } };
    const r = { run, peers: run.holders.map((h) => endpoints.get(h.key)).filter((u, i) => u && run.holders[i].key !== me), order: censusKeyPostOrder({ networkId, epoch, holders }),
      window, state: store.runState(runId), heard: new Set(), refused: new Map(), falsely: new Set(), unproven: new Set(), kept: 0, values: new Map(), looked: new Map(), told: new Set(), fetched: new Map(), holder: holders.some((h) => h.key === me), dealer, part: dealer ? reshareConstant({ xs: dealing.xs, shares: held.shares }) : null, target };
    if (signed && r.state.recordId !== signed) return null;   // the census of now makes another run than the one that was signed
    runs.set(memo, r);
    return r;
  }

  // A PEER'S ANSWER, READ UP TO A CAP (kanban #4725). Before: GET /census-dkg and every GET /census-dkg/deal were read with a bare r.json() / r.arrayBuffer() over
  // whatever fetch server.js handed in (the global one, which caps no body), so one census node that streamed 64 MiB was buffered whole by every holder gathering
  // from it, on every pass. Now every answer this run reads is held to PEER_ANSWER_BYTES (8 MiB: a 1024-share run's lists are far below it), whatever the fetchFn,
  // and a peer whose answer passed it is not asked again in this process: an honest holder never sends that much, so it costs one capped read, not one per pass.
  const overfull = new Set();
  const originOf = (u) => { try { return new URL(u).origin; } catch { return u; } };
  const peerGet = async (url, until = Infinity) => {
    const got = capAnswer(await fetchFn(url, { signal: AbortSignal.timeout(Math.max(1, Math.min(timeoutMs, until - Date.now()))) }), PEER_ANSWER_BYTES);
    if (!got || typeof got.arrayBuffer !== 'function') return got;
    const over = (read) => async () => { try { return await read(); } catch (e) { if (/more than|passed/.test(String(e && e.message))) overfull.add(originOf(url)); throw e; } };
    return { ok: got.ok, status: got.status, json: over(() => got.json()), arrayBuffer: over(() => got.arrayBuffer()) };
  };
  // an object or a throw: one peer's `null` ended every holder's pass before it signed (kanban #6274)
  const peerJson = async (url, until) => {
    const r = await peerGet(url, until); if (!r.ok) throw new Error(`${url}: ${r.status}`);
    const said = await r.json(); if (!said || typeof said !== 'object') throw new Error(`${url}: not an object`);
    return said;
  };
  const pickPeers = (r) => [...r.peers].filter((u) => !overfull.has(originOf(u))).sort(() => Math.random() - 0.5).slice(0, peersPerPass);

  /** To every other holder, a few at a time. One that does not take it pulls it later. */
  async function push(r, path, body, headers = {}) {
    const list = [...r.peers];
    const one = async () => {
      for (let u = list.shift(); u; u = list.shift()) {
        try { await fetchFn(`${u}${path}`, { method: 'POST', body, headers, signal: AbortSignal.timeout(timeoutMs) }); } catch { /* it pulls */ }
      }
    };
    await Promise.all(Array.from({ length: pushAtOnce }, one));
  }

  // THE DOORS' HALF, on the seat's thread: cheap checks, and a deal's points and proof in slices. Whether its shares lie on its polynomial is the check's, at the midpoint.
  const named = (runIdHex) => active.get(runIdHex) || null;
  const NOT_IN_A_RUN = 'this node is not in a census key run';

  /** A signed deal of this run by one of its dealers, its signature checked: { ok, deal, id } or { ok: false, why }. */
  function readSignedDeal(r, wire) {
    let parts, deal, id;
    // the id encodes the deal again, so an unsorted list of envelopes does not decode either (kanban #6274)
    try { parts = splitSignedCensusDeal(wire); deal = decodeCensusDeal(parts.bytes); id = censusDealId(deal); } catch (e) { return { ok: false, why: e.message }; }
    if (toHex(deal.runId) !== toHex(r.run.runId)) return { ok: false, why: 'that deal belongs to another run' };
    if (!dealersOf(r).some((h) => h.key === toHex(deal.from))) return { ok: false, why: 'that deal is by a node that is not a dealer of this run' };
    if (!safeVerify(parts.signature, id, deal.from)) return { ok: false, why: 'that deal is not signed by its dealer' };
    return { ok: true, deal, id };
  }

  /**
   * Whether every public value of a deal readSignedDeal took is valid of its kind (kanban #6274), checked once per deal, also while the check runs: one that is
   * not is kept nowhere and is no side of a pair. Before, every holder kept it, the check at the midpoint threw on it, and the census made no key. A deal of
   * another size than the run's is not read further here: every check refuses it by its size, before its points.
   * EVERY DEAL IS CHECKED, so that all holders count the same one.
   */
  function valuesOf(r, read) {
    if (read.deal.commitments.length !== r.run.needed) return { ok: true };
    const id = toHex(read.id);
    if (!r.values.has(id)) {
      r.values.set(id, censusDealValues(read.deal, { curve: feldmanGroup, slice: slicer() }));
      if (r.values.size > DEAL_VALUES_KEPT) r.values.delete(r.values.keys().next().value);
    }
    return r.values.get(id);
  }

  /** The dealers a complaint proves bad. */
  const complainedOf = (r) => store.complainedOf(r.run.runId);
  /**
   * WHETHER THIS RUN'S SET CAN STILL MOVE HERE (kanban #6287): a deal, a dealer's proof, two deals of one dealer or a complaint is taken until then. In a keygen until a record is
   * complete; a reshare is signed once, over exactly its dealers, so there until the statements.
   */
  const settled = (r) => !!r.state.complete || Object.keys(r.state.without || {}).length > 0;
  const closesAt = (r) => (r.run.reshare ? r.window.midpoint + CENSUS_SIGN_FROM : r.window.end);
  const setMoves = (r, tip) => !settled(r) && tip < closesAt(r);
  /** Whether a holder signs again here: a reshare is signed once, over exactly its dealers. */
  const signsAgain = (r) => !r.run.reshare;
  /**
   * The height now if the set still moves, else null: asked right before a write, which keeps it. ONCE THIS SEAT'S CHECK BEGAN, NEVER BELOW THE MIDPOINT: when the block there gives way, a deal
   * can come at a lower height again, and as one that came in time nobody would read it before signing it (measured: the holder it is bad for has no share of the key that stands).
   */
  const openAt = async (r) => { const tip = Number(await tipHeight()); return !setMoves(r, tip) ? null : r.checking || r.state.checked ? Math.max(tip, r.window.midpoint) : tip; };
  const closed = (r) => `the deals of this run closed ${settled(r) ? 'with its record' : `at ${closesAt(r)}`}`;
  const NEEDS_PROOF = 'that deal comes without its dealer\'s proof that it knows the deal\'s ephemeral secret, and this node takes none without it (ARENA_REQUIRE_CENSUS_DEAL_PROOF)';
  const NO_NUMBER = 'a holder does that when it runs with no ARENA_REQUIRE_CENSUS_DEAL_PROOF or a later epoch in it (kanban #7945)';
  /** For a line about a run that came to nothing: whose deals came here and never with a proof. */
  const unprovenSaid = (r) => {
    const has = new Set(store.dealMarks(r.run.runId).filter((d) => d.proof).map((d) => d.dealer)), without = [...r.unproven].filter((d) => !has.has(d));
    return without.length ? `. ${without.length} deal${without.length === 1 ? '' : 's'} came without a proof and did not count, of ${without.map((d) => d.slice(0, 16)).join(' ')}: ${NO_NUMBER}` : '';
  };
  /** A dealer's proof as it came, hex or nothing: its bytes if it proves this deal, else null. */
  const provenBy = (read, proof) => {
    if (typeof proof !== 'string' || !PROOF_HEX.test(proof)) return null;
    const bytes = fromHex(proof);
    return dealerIsProven({ ...censusDealProven(read.deal), proof: bytes, curve: feldmanGroup }) ? bytes : null;
  };

  /**
   * One deal per dealer, the first: with one kept, another is refused before its values are checked, and compareDeals makes the pair. Only a kept deal that is itself
   * malformed gives way: an older version stored it, and left in place it kept this node from the key the others make with the dealer's good deal.
   */
  async function keepSignedDeal(r, wire, proofHex = null) {
    const read = readSignedDeal(r, wire);
    if (!read.ok) return read;
    const from = read.deal.from, held = store.dealOf(r.run.runId, from);
    if (held && Buffer.compare(held, wire) === 0) return { ok: true, fresh: await keepProof(r, toHex(from), proofHex) };
    if (held && await keptHolds(r, held)) return { ok: false, fresh: false, why: 'this node holds another deal of that dealer' };
    const proof = provenBy(read, proofHex);
    if (!proof) {
      const dealer = toHex(from);
      if (!r.unproven.has(dealer)) {
        r.unproven.add(dealer);
        log(`[census-key] epoch ${r.run.epoch}: the deal of ${dealer.slice(0, 16)} came without its dealer's proof and does not count: ${NO_NUMBER}`);
      }
      return { ok: false, why: NEEDS_PROOF };
    }
    const values = await valuesOf(r, read);
    if (!values.ok) return values;
    const height = await openAt(r);
    if (height === null) return { ok: false, why: closed(r) };
    const fresh = held ? store.replaceDeal(r.run.runId, from, held, wire, { proof, height }) : store.keepDeal(r.run.runId, from, wire, { proof, height });
    if (fresh) r.kept += 1;
    return { ok: true, fresh };
  }
  /** The proof of a deal this node holds without one. None counts unproven, so the deal is as if it came now. */
  async function keepProof(r, dealer, proofHex) {
    if (typeof proofHex !== 'string') return false;
    const height = await openAt(r), wire = store.dealOf(r.run.runId, fromHex(dealer));
    if (height === null || !wire || store.proofOf(r.run.runId, fromHex(dealer))) return false;
    const read = readSignedDeal(r, wire), proof = read.ok ? provenBy(read, proofHex) : null;
    if (!proof || !store.keepProof(r.run.runId, read.deal.from, wire, proof, height)) return false;
    r.kept += 1;
    return true;
  }
  async function keptHolds(r, held) {
    const kept = readSignedDeal(r, held);
    return kept.ok && (await valuesOf(r, kept)).ok;
  }

  /**
   * A DEALER THAT SIGNED TWO DEALS FOR ONE RUN (kanban #4656). Before: the first deal a holder heard stood and nobody compared, so a dealer that gave deal A to some holders and deal B
   * to the rest split the deal sets, the holders signed different records and none reached the threshold - every epoch, on one seat's word. Now two valid deals of one dealer with
   * different ids are kept as a proof anyone checks, the dealer is dropped from the set at every node and the proof is passed on.
   */
  async function keepTwin(r, dealer, a, b) {
    if (!a || !b) return false;
    const x = readSignedDeal(r, a), y = readSignedDeal(r, b);
    if (!x.ok || !y.ok || toHex(x.deal.from) !== dealer || toHex(y.deal.from) !== dealer || toHex(x.id) === toHex(y.id)) return false;
    if (!(await valuesOf(r, x)).ok || !(await valuesOf(r, y)).ok) return false;
    if (store.keepTwin(r.run.runId, x.deal.from, a, b)) log(`[census-key] epoch ${r.run.epoch}: dealer ${toHex(x.deal.from).slice(0, 16)} signed two deals, it is dropped`);
    return true;
  }

  /** POST /census-dkg/deal, the dealer's proof beside it in a header. */
  async function takeDeal(wire, proofHex = null) {
    if (!active.size) return { ok: false, status: 409, why: NOT_IN_A_RUN };
    let id; try { id = toHex(decodeCensusDeal(splitSignedCensusDeal(wire).bytes).runId); } catch (e) { return { ok: false, status: 409, why: e.message }; }
    const r = active.get(id);
    if (!r) return { ok: false, status: 409, why: 'that deal belongs to another run' };
    if (await openAt(r) === null) return { ok: false, status: 409, why: closed(r) };
    const kept = await keepSignedDeal(r, wire, proofHex);
    return kept.ok ? kept : { ...kept, status: 409 };
  }

  /**
   * POST /census-dkg/complaint: it proves itself, against the deal this node holds, and one drops the dealer. Only of a deal its dealer proved (#6273, ruling 22072), and never one of a
   * dealer against its own deal (kanban #4814).
   */
  async function takeComplaint(bytes) {
    if (!active.size) return { ok: false, status: 409, why: NOT_IN_A_RUN };
    let c; try { c = decodeCensusComplaint(bytes); } catch (e) { return { ok: false, status: 400, why: e.message }; }
    const r = active.get(toHex(c.runId)), no = (why) => ({ ok: false, status: 409, why });
    if (!r) return no('that complaint belongs to another run');
    if (toHex(c.node) === toHex(c.dealer)) return no('a dealer\'s complaint against its own deal is not taken');
    if (complainedOf(r).includes(toHex(c.dealer))) return { ok: true };
    const wire = store.dealOf(r.run.runId, c.dealer);
    if (!wire) return no('this node holds no such deal');
    if (!store.proofOf(r.run.runId, c.dealer)) return no('this node holds no proof of that deal by its dealer');
    // ONCE FALSE, NOT JUDGED AGAIN: one judgement for each node and deal
    const about = `${toHex(c.node)}:${toHex(wire.slice(-64))}`;
    if (r.falsely.has(about)) return no('that node complained falsely of that deal');
    const proven = await censusComplaintHolds({ complaint: c, deal: decodeCensusDeal(splitSignedCensusDeal(wire).bytes), holders: r.run.holders, curve: feldmanGroup });
    if (/lies on its polynomial$/.test(proven.why)) r.falsely.add(about);   // by its words: that file is in every pinned game client, and a field more would change them
    if (!proven.ok) return no(proven.why);
    if (await openAt(r) === null) return no('the complaints of this run are closed');
    store.keepComplaint(r.run.runId, c.dealer, c.node, bytes);
    log(`[census-key] epoch ${r.run.epoch}: a complaint proves the deal of ${toHex(c.dealer).slice(0, 16)} bad, it is dropped`);
    return { ok: true };
  }

  /** POST /census-dkg/ready: { key, run, node, signature } in hex, one old holder's ReshareReady for the run going round now. */
  function takeReady(body) {
    if (!ready || !body || String(body.key) !== ready.target.key || Number(body.run) !== ready.epoch) return { ok: false, status: 409, why: 'that is not the reshare this node is reading' };
    let s; try { s = { node: fromHex(String(body.node)), signature: fromHex(String(body.signature)) }; } catch (e) { return { ok: false, status: 400, why: e.message }; }
    if (s.node.length !== 32 || s.signature.length !== 64) return { ok: false, status: 400, why: 'that is not a ReshareReady' };
    if (!ready.target.holders.some((h) => h.key === toHex(s.node))) return { ok: false, status: 409, why: 'that node holds no share of that key' };
    if (!safeVerify(s.signature, ready.id, s.node)) return { ok: false, status: 409, why: 'that ReshareReady is not signed by its node' };
    store.keepStatement(ready.id, { ...s, recordId: ready.id });
    return { ok: true };
  }

  /** GET /census-dkg/ready?key=&run=: the ReshareReady signatures this node holds. */
  const readyHeld = (keyHex, run) => (ready && ready.target.key === keyHex && ready.epoch === Number(run)
    ? { key: keyHex, run: ready.epoch, signatures: store.statements(ready.id).map((s) => ({ node: toHex(s.node), signature: toHex(s.signature) })) } : null);

  /** POST /census-dkg/statement: { run, node, recordId, signature } in hex. */
  function takeStatement(body) {
    const r = body && named(String(body.run));
    if (!r) return { ok: false, status: 409, why: 'that is not this node\'s census key run' };
    let s; try { s = { node: fromHex(String(body.node)), recordId: fromHex(String(body.recordId)), signature: fromHex(String(body.signature)) }; }
    catch (e) { return { ok: false, status: 400, why: e.message }; }
    if (s.node.length !== 32 || s.recordId.length !== 32 || s.signature.length !== 64) return { ok: false, status: 400, why: 'that is not a statement' };
    if (!r.run.holders.some((h) => h.key === toHex(s.node))) return { ok: false, status: 409, why: 'that node holds no share of this run' };
    if (!safeVerify(s.signature, s.recordId, s.node)) return { ok: false, status: 409, why: 'that statement is not signed by its node' };
    // NO MORE RECORDS BROUGHT BY ONE NODE THAN THIS NODE CAN ACCOUNT FOR (kanban #4728): two, and one for each move of a dealer it saw. `later`: it may still see that move
    if (!store.keepStatement(r.run.runId, s, { most: () => recordsOfOne(r) })) return { ok: false, later: true, status: 409, why: 'that node has signed more records of this run than its deals moved here' };
    return { ok: true };
  }

  /** GET /census-dkg?run=: what this node holds, public all of it. `sets`: the deals behind each record it signed or keeps the shares of; `set` is what older code reads, of `recordId`. */
  function heldOf(runIdHex) {
    const r = named(runIdHex);
    if (!r) return null;
    const id = r.run.runId, sets = r.state.sets || {}, recordId = r.state.agreed && sets[r.state.agreed] ? r.state.agreed : r.state.recordId || null, marks = store.dealMarks(id);
    return { run: runIdHex, epoch: r.run.epoch, dealers: marks.map((d) => d.dealer), tags: Object.fromEntries(marks.map((d) => [d.dealer, d.tag])),
      proofs: Object.fromEntries(marks.filter((d) => d.proof).map((d) => [d.dealer, d.proof])), twins: store.twinDealers(id), complaints: Object.values(Object.fromEntries(store.complaints(id).map((c) => [c.dealer, toHex(c.bytes)]))),
      sets, set: sets[recordId] ? Object.keys(sets[recordId]) : r.state.set || null, recordId,
      statements: store.statements(id).map((s) => ({ node: toHex(s.node), recordId: toHex(s.recordId), signature: toHex(s.signature) })) };
  }

  /** GET /census-dkg/deal?run=&dealer=[&twin=a|b]: the signed bytes, so a holder that missed a deal asks a peer and not the dealer; with `twin` one side of a dealer's proof (kanban #4656). */
  const dealWire = (runIdHex, dealerHex, twin = null) => {
    const r = named(runIdHex);
    if (!r || !/^[0-9a-f]{64}$/.test(String(dealerHex))) return null;
    if (twin === 'a' || twin === 'b') return store.twinOf(r.run.runId, fromHex(dealerHex), twin);
    return store.dealOf(r.run.runId, fromHex(dealerHex));
  };

  // THE PASS

  // What a peer names is checked once when it is good, and once per peer when it is not: a wrong signature under another holder's name must not
  // keep this node from the true one at the next peer (kanban #6274)
  const heardFrom = (heard, u, name) => heard.has(name) || heard.has(`${u} ${name}`);
  const hear = (heard, u, name, taken) => { heard.add(taken.ok ? name : `${u} ${name}`); };

  /**
   * What a few peers hold that this node does not. IN TWO TIMEOUTS' TIME, ALL OF IT (kanban #6287). What was fetched is kept, and the next pass goes on.
   */
  async function gather(r) {
    const id = toHex(r.run.runId), until = Date.now() + 2 * timeoutMs;
    await Promise.all(pickPeers(r).map(async (u) => {
      let held; try { held = await peerJson(`${u}/census-dkg?run=${id}`, until); } catch { return; }
      // each statement is checked once: every peer lists all of them on every pass. AND A FEW NEW ONES PER ANSWER (kanban #4725): a statement only of a
      // holder of this run and at most two new ones per holder; the rest wait for the next pass (heard ones never count)
      const holderKeys = new Set(r.run.holders.map((h) => h.key)), perNode = new Map(), known = new Set(store.statements(r.run.runId).map((s) => toHex(s.recordId)));
      for (const s of Array.isArray(held.statements) ? held.statements : []) {
        if (!s || typeof s !== 'object' || typeof s.node !== 'string' || typeof s.recordId !== 'string' || s.recordId.length !== 64 || !holderKeys.has(s.node)) continue;
        const name = `${s.node}:${s.recordId}`;
        if (heardFrom(r.heard, u, name)) continue;
        if (!known.has(s.recordId)) {   // one of a record signed here is never put off (kanban #6287)
          if ((perNode.get(s.node) || 0) >= 2) continue;
          perNode.set(s.node, (perNode.get(s.node) || 0) + 1);
        }
        const taken = takeStatement({ run: id, ...s });
        if (!taken.later) hear(r.heard, u, name, taken);
      }
      await compareDeals(r, u, held, until);
      if (await openAt(r) === null) return;
      await pullDeals(r, u, held, until);
      await hearComplaints(r, held);
    }));
  }

  /** ONE NEW COMPLAINT PER DEALER, PEER AND PASS: one is enough to drop it, and each is judged on the seat's own thread. */
  async function hearComplaints(r, held) {
    const slice = slicer(), judged = new Set(complainedOf(r));
    for (const c of (Array.isArray(held.complaints) ? held.complaints : []).slice(0, 4 * r.run.holders.length)) {
      // a refused complaint is looked at again once this node keeps another deal or proof: one heard before the deal it is about would else never count here
      if (typeof c !== 'string' || c.length > COMPLAINT_HEX_MAX || r.refused.get(c) === r.kept) continue;
      const at = r.kept;
      let bytes, dealer; try { bytes = fromHex(c); dealer = toHex(decodeCensusComplaint(bytes).dealer); } catch { continue; }
      if (judged.has(dealer)) continue;
      judged.add(dealer);
      try { if (!(await takeComplaint(bytes)).ok) refuse(r, c, at); } catch { /* this node could not judge it now: the next pass does */ }
      await slice();
    }
  }
  const refuse = (r, c, at) => { r.refused.delete(c); r.refused.set(c, at); if (r.refused.size > 4 * r.run.holders.length) r.refused.delete(r.refused.keys().next().value); };

  const peerWire = async (url, until) => {
    const got = await peerGet(url, until);   // capped (kanban #4725)
    return got.ok ? new Uint8Array(await got.arrayBuffer()) : null;
  };

  const proofIn = (held, dealer) => (held.proofs && typeof held.proofs === 'object' ? held.proofs[dealer] : null) ?? null;

  /**
   * THE DEALS A PEER HOLDS AGAINST THIS NODE'S (kanban #4656): a dealer whose signature tag differs is asked for at that peer and, if it is a second valid deal, makes a proof; a proof
   * the peer names is fetched whole and checked here. Each once per peer that answers: a peer lists all of them on every pass, and one that names a tag and never hands the deal over must not
   * keep this node from asking the others. Only dealers of this run are looked at,
   * and comparing stops when the pass's time for its peers is over, as the pull does (kanban #6274); the next pass goes on.
   */
  async function compareDeals(r, u, held, until) {
    const id = toHex(r.run.runId), dealerKeys = new Set(dealersOf(r).map((h) => h.key));
    const proven = new Set(store.twinDealers(r.run.runId));
    const mine = store.dealTags(r.run.runId);
    const tags = held.tags && typeof held.tags === 'object' ? held.tags : {};
    for (const d of dealerKeys) {
      const tag = tags[d];
      if (proven.has(d) || typeof tag !== 'string' || tag.length !== 128 || !mine[d] || mine[d] === tag || r.heard.has(`tag:${d}:${u}:${tag}`)) continue;
      if (Date.now() >= until) return;
      try {
        const theirs = await peerWire(`${u}/census-dkg/deal?run=${id}&dealer=${d}`, until);
        r.heard.add(`tag:${d}:${u}:${tag}`);
        if (await keepTwin(r, d, store.dealOf(r.run.runId, fromHex(d)), theirs)) proven.add(d);
        else if (toHex(decodeCensusDeal(splitSignedCensusDeal(theirs).bytes).from) === d) await keepSignedDeal(r, theirs, proofIn(held, d));
      } catch { /* it proves nothing */ }
    }
    for (const d of new Set(Array.isArray(held.twins) ? held.twins : [])) {
      if (!dealerKeys.has(d) || proven.has(d) || r.heard.has(`twin:${d}:${u}`)) continue;
      if (Date.now() >= until) return;
      try {
        const a = await peerWire(`${u}/census-dkg/deal?run=${id}&dealer=${d}&twin=a`, until), b = await peerWire(`${u}/census-dkg/deal?run=${id}&dealer=${d}&twin=b`, until);
        r.heard.add(`twin:${d}:${u}`);
        if (await keepTwin(r, d, a, b)) proven.add(d);
      } catch { /* it proves nothing */ }
    }
  }

  /**
   * THE DEALS AND PROOFS A PEER NAMES, BOUNDED (kanban #4725). Before: every key the peer listed was asked for in turn, 20 s each, so a list of 100k made-up keys held the pass for
   * hours. Now only a deal of a dealer of this run that this node lacks is asked for, each once per list, until the pass's time for its peers is over; the next pass goes on.
   */
  async function pullDeals(r, url, held, until) {
    const id = toHex(r.run.runId);
    const mine = new Map(store.dealMarks(r.run.runId).map((d) => [d.dealer, d])), listed = new Set(Array.isArray(held.dealers) ? held.dealers : []);
    for (const { key: d } of dealersOf(r)) {
      if (!listed.has(d)) continue;
      if (Date.now() >= until) break;
      const proof = proofIn(held, d), name = `proof:${d}:${url}:${proof}`;
      try {
        if (mine.has(d)) {
          if (mine.get(d).proof || !proof || r.heard.has(name)) continue;
          await keepProof(r, d, proof);
          if (typeof proof === 'string' && proof.length === 128) r.heard.add(name);
        } else if (proof) {
          const wire = await peerWire(`${url}/census-dkg/deal?run=${id}&dealer=${d}`, until);
          if (wire) await keepSignedDeal(r, wire, proof);
        }
      } catch { /* the next peer has it */ }
    }
  }

  // A JOB THAT FAILS EACH TIME IS NOT STARTED EACH PASS (kanban #6971): a run's job that failed rests 20 s, then 40, up to 10 minutes, as long as it would be handed the same: with
  // another deal or statement it is tried at once. One that works ends its rest. A line when the rest changes, not each try. While it rests its last answer stands: none when the
  // worker threw or died, the refusal when it gave one
  const REST_FIRST_MS = 20000, REST_MOST_MS = 600000;
  const rests = new Map();              // run id hex|kind -> { ms, until, got, handed }
  const job = async (r, kind, extra = {}, about = '') => {   // `about`: what tells two jobs of one kind apart
    const id = `${toHex(r.run.runId)}|${kind}`, rest = rests.get(id), { deals = [], statements = [] } = extra;
    const handed = `${deals.length}:${deals.reduce((n, d) => n + d.length, 0)}:${statements.length}:${about}`;
    if (rest && rest.handed === handed && clock() < rest.until) return rest.got;
    let got = null, why = null;
    try { got = await work({ kind, key, secret, run: r.run, part: r.part, ...extra }); } catch (e) { why = e.message; }
    // a refusal to sign is the run's answer and is written down (signOnce), not tried again
    if (got && (got.ok !== false || kind === 'sign')) {
      if (rest) { rests.delete(id); log(`[census-key] epoch ${r.run.epoch}: the ${kind} job works again`); }
      return got;
    }
    const ms = Math.min(REST_MOST_MS, rest ? rest.ms * 2 : REST_FIRST_MS);
    rests.set(id, { ms, until: clock() + ms, got, handed });
    if (!rest || ms !== rest.ms) log(`[census-key] epoch ${r.run.epoch}: the ${kind} job failed (${why || (got && got.why)}): tried again in ${ms / 1000} s at the earliest`);
    return got;
  };
  // THE SET, FROM WHAT IS STORED: a dealer with a deal here and no proof against it is in it, from the height its deal counts
  const droppedOf = (r) => new Set([...(r.state.bad || []), ...complainedOf(r), ...store.twinDealers(r.run.runId)]);   // a dealer of two deals too (kanban #4656)
  const cameLate = (r, d) => d.height !== null && d.height >= r.window.midpoint;
  const counted = (r) => { const gone = droppedOf(r); return store.dealMarks(r.run.runId).filter((d) => !gone.has(d.dealer) && d.proof); };
  const recordsOfOne = (r) => (!signsAgain(r) ? 2 : 2 + droppedOf(r).size + store.dealMarks(r.run.runId).filter((d) => cameLate(r, d)).length);
  const plain = (wire) => new Uint8Array(splitSignedCensusDeal(wire).bytes);
  const plainOf = (r, marks) => marks.map((d) => plain(store.dealOf(r.run.runId, fromHex(d.dealer))));
  const setOf = (marks) => Object.fromEntries(marks.map((d) => [d.dealer, d.tag.slice(0, TAG_SHORT)]));

  // each of these answers false when its job gave nothing to go on with: the step ends there, as it did when the job threw, and the pass goes on to the reshare
  async function dealOnce(r) {
    // A STORED DEAL IS THE DEAL (kanban #5207): a stop after keepDeal and before setState left the run not dealt, and the next pass signed and pushed a second deal (#4656)
    if (!store.dealOf(r.run.runId, key)) {
      const made = await job(r, 'deal');
      if (!made || !made.ok) return false;
      const signed = joinSignedCensusDeal(made.bytes, schnorr.sign(censusDealId(decodeCensusDeal(made.bytes)), secret));
      store.keepDeal(r.run.runId, key, signed, { durable: true, proof: made.proof, height: Number(await tipHeight()) });    // written - and synced (kanban #1243) - before it leaves: a node deals once, and a restart never deals again
    }
    const wire = store.dealOf(r.run.runId, key), proof = store.proofOf(r.run.runId, key);
    setState(r, { dealt: true });
    log(`[census-key] epoch ${r.run.epoch}: dealt, ${wire.length} bytes, to ${r.peers.length} holders`);
    await push(r, '/census-dkg/deal', wire, proof ? { [DEAL_PROOF_HEADER]: toHex(proof) } : {});
  }

  async function checkOnce(r) {
    r.checking = true;
    const marks = counted(r), seen = await job(r, 'check', { deals: plainOf(r, marks) });
    if (!seen || !seen.ok) return false;   // not marked done: the next pass runs it again (kanban #6274)
    for (const d of marks) r.looked.set(d.dealer, clock());
    setState(r, { checked: true, bad: seen.bad, ...(seen.why ? { why: seen.why } : {}) });
    log(`[census-key] epoch ${r.run.epoch}: checked ${marks.length} deals, ${seen.bad.length} bad${r.target && seen.bad.length ? `, named: ${seen.bad.map((d) => d.slice(0, 16)).join(' ')}` : ''}`);
  }

  /** The deals that came since the check. After a restart those after the midpoint are read again. */
  async function checkLate(r) {
    const marks = counted(r).filter((d) => cameLate(r, d) && !r.looked.has(d.dealer));
    if (!marks.length) return;
    const seen = await job(r, 'check', { deals: plainOf(r, marks) }, 'late');
    if (!seen || !seen.ok) return;
    if (seen.bad.length) setState(r, { bad: [...new Set([...(r.state.bad || []), ...seen.bad])] });
    for (const d of marks) r.looked.set(d.dealer, clock());
    log(`[census-key] epoch ${r.run.epoch}: checked ${marks.length} deals that came after the midpoint, ${seen.bad.length} bad`);
  }

  /** Of each deal bad here whose dealer proved it, one complaint to all. Its proof may come after the check. */
  async function complain(r) {
    const said = new Set(complainedOf(r));
    for (const d of r.state.bad || []) {
      const proof = store.proofOf(r.run.runId, fromHex(d));
      if (d === me || said.has(d) || r.told.has(d) || !proof) continue;
      const got = await job(r, 'complain', { deals: [plain(store.dealOf(r.run.runId, fromHex(d)))], proof }, d);
      if (!got || !got.ok) continue;
      r.told.add(d);
      if (!got.complaint) continue;
      store.keepComplaint(r.run.runId, fromHex(d), key, got.complaint);
      log(`[census-key] epoch ${r.run.epoch}: complained of the deal of ${d.slice(0, 16)}: this node's share of it is bad`);
      await push(r, '/census-dkg/complaint', got.complaint);
    }
  }

  /** Whether another seat had time to be heard about what this one checked then, whatever the blocks did meanwhile. Never checked: no. */
  const waited = (checkedAt) => clock() - checkedAt >= CENSUS_SIGN_WAIT_MS;

  /**
   * THIS NODE'S STATEMENT, AND THE NEXT ONE WHEN ITS SET MOVED (kanban #6287). The first is over the deals held at the midpoint, so late ones move nobody who signed only once. AT MOST ONE A BLOCK,
   * ON DISK with the statement: neither a restart nor a replaced block of the same height gives a second. A state of older code has no `signedAt` and signs no more.
   */
  async function signOnce(r) {
    const tip = Number(await tipHeight()), w = r.window;
    if (signedByAnother(r)) return;
    const first = !r.state.signed;
    r.checkedAt ??= clock();   // in memory: a seat that starts again waits again
    if (settled(r) || tip >= w.end || tip < w.midpoint + CENSUS_SIGN_FROM || (first && !waited(r.checkedAt)) || (!first && (!signsAgain(r) || !(tip > r.state.signedAt)))) return;
    const other = reshareSignedElsewhere(store, runs, r);   // kanban #7963
    if (other) { setState(r, { signed: true, signedAt: tip, why: signedElsewhereWhy(other) }); log(`[census-key] epoch ${r.run.epoch}: nothing signed: ${signedElsewhereWhy(other)}`); return; }
    const marks = counted(r).filter((d) => !cameLate(r, d) || (!first && waited(r.looked.get(d.dealer)) && d.height + CENSUS_LATE_DEAL_BLOCKS <= tip));
    const set = setOf(marks), name = JSON.stringify(set), sets = r.state.sets || {};
    if (!first && (!marks.length || Object.values(sets).some((x) => JSON.stringify(x) === name))) return;
    const said = await job(r, 'sign', { deals: plainOf(r, marks) });
    if (!said) return false;
    const signedAt = Math.max(tip, Number(await tipHeight()));   // the job can outlast a block
    if (!said.ok) { setState(r, { signed: true, signedAt, why: said.why }); log(`[census-key] epoch ${r.run.epoch}: nothing signed: ${said.why}${unprovenSaid(r)}`); return; }
    const recordId = toHex(said.recordId), state = { ...r.state, signed: true, signedAt, signedFor: r.target ? r.target.key : null, recordId, sets: { ...sets, [recordId]: set },
      ...(r.target ? { signedDealers: r.run.reshare.dealers.map((h) => h.key) } : {}) };
    // ASKED AGAIN WHERE IT IS WRITTEN (kanban #7963): the job can take minutes, and another process on this store may have signed meanwhile. Then nothing is written and nothing leaves
    let late = null, theirs = false;
    store.keepSigned(r.run.runId, r.run.epoch, state, said, { unless: () => (theirs = signedByAnother(r)) || (late = reshareSignedElsewhere(store, runs, r)) });
    if (theirs) { log(`[census-key] epoch ${r.run.epoch}: nothing sent: another process on this store has signed in this run`); return; }
    if (late) { r.state = { ...r.state, ...store.runState(r.run.runId) }; log(`[census-key] epoch ${r.run.epoch}: nothing sent: ${signedElsewhereWhy(late)}`); return; }
    r.state = state;
    log(`[census-key] epoch ${r.run.epoch}: signed record ${recordId.slice(0, 16)} over ${marks.length} deals${first ? '' : ', its deals moved'}`);
    await push(r, '/census-dkg/statement', JSON.stringify({ run: toHex(r.run.runId), node: me, recordId, signature: toHex(said.signature) }));
  }

  /** The signed bytes of one deal of a set, by its tag (null: whichever that peer serves), from here or from the peer that named it, and kept here if this node had none of that dealer. */
  async function dealBy(r, u, dealer, tag) {
    const id = r.run.runId, d = fromHex(dealer), fits = (wire) => !!wire && toHex(wire.slice(-64)).slice(0, TAG_SHORT) === tag;
    const here = [store.dealOf(id, d), store.twinOf(id, d, 'a'), store.twinOf(id, d, 'b'), r.fetched.get(`${dealer}:${tag}`)].find(fits);
    if (here || !u) return here || null;
    for (const side of ['', '&twin=a', '&twin=b']) {
      const wire = await peerWire(`${u}/census-dkg/deal?run=${toHex(id)}&dealer=${dealer}${side}`);
      if (!fits(wire)) continue;
      const read = readSignedDeal(r, wire);
      if (!read.ok || toHex(read.deal.from) !== dealer || !(await valuesOf(r, read)).ok) return null;
      if (!store.keepDeal(id, d, wire, { height: Number(await tipHeight()) })) r.fetched.set(`${dealer}:${tag}`, wire);
      return wire;
    }
    return null;
  }

  /** The deals behind a record: this node's own set, or a peer's. { set, deals } or null; nothing here is believed, the record made of them has to be the one asked for. */
  async function dealsBehind(r, recordId) {
    const mine = (r.state.sets || {})[recordId], dealerKeys = new Set(dealersOf(r).map((h) => h.key));
    for (const u of mine ? [null] : pickPeers(r)) {
      try {
        const held = u && await peerJson(`${u}/census-dkg?run=${toHex(r.run.runId)}`), tags = (held && held.tags) || {};
        const theirs = held && ((held.sets && held.sets[recordId]) || (held.recordId === recordId && Array.isArray(held.set) ? Object.fromEntries(held.set.map((d) => [d, String(tags[d] || '').slice(0, TAG_SHORT)])) : null));
        const set = mine || theirs, names = set && typeof set === 'object' ? Object.keys(set).sort() : [];
        if (!names.length || !names.every((d) => dealerKeys.has(d) && typeof set[d] === 'string' && set[d].length === TAG_SHORT)) continue;
        const deals = [], until = Date.now() + 3 * timeoutMs;
        for (const d of names) { const wire = Date.now() < until ? await dealBy(r, u, d, set[d]) : null; if (!wire) break; deals.push(plain(wire)); }
        if (deals.length === names.length) return { set: Object.fromEntries(names.map((d) => [d, set[d]])), deals };
      } catch { /* the next peer has it */ }
    }
    return null;
  }

  /** The records that make a key: holders of the threshold signed it, or the chain keeps it. In a reshare a holder signs once, so there is one, and a node that signed two counts for neither. */
  function recordsMade(r) {
    const all = store.statements(r.run.runId), { holders, threshold } = r.run;
    const agreed = (statements) => { const a = censusRecordAgreed({ holders, threshold, statements, verify: () => true }); return a.ok ? [{ recordId: toHex(a.recordId), statements }] : []; };
    if (r.run.reshare) return agreed(all);
    const by = new Map();
    for (const s of all) by.set(toHex(s.recordId), [...(by.get(toHex(s.recordId)) || []), s]);
    const onChain = recordOf(r.run.epoch);
    if (onChain) by.set(onChain.recordId, onChain.signatures.map((s) => ({ node: s.key, recordId: fromHex(onChain.recordId), signature: s.signature })));
    return [...by.values()].flatMap(agreed);
  }

  /** This node's shares of every record that makes a key. The run's state names the first, and the chain's once it keeps one. */
  async function finishOnce(r, tip) {
    const onChain = r.run.reshare ? null : recordOf(r.run.epoch), chainId = onChain && onChain.recordId;
    const rowOf = (publicKey) => { const row = store.held(publicKey, r.run.epoch); return row && { row, recordId: toHex(censusKeyRecordId(decodeCensusKeyRecord(row.record))) }; };
    for (const { recordId, statements } of recordsMade(r)) {
      const kept = (r.state.kept || {})[recordId] || (recordId === r.state.agreed ? r.state.publicKey : null);
      if ((r.state.without || {})[recordId] || (r.run.reshare && r.state.complete)) continue;
      // one key and epoch, one row: two dealers can make two records of the same public key, and then the row is the chain's
      if (kept && (recordId !== chainId || rowOf(fromHex(kept))?.recordId === recordId)) {
        if (recordId === chainId && r.state.agreed !== recordId) setState(r, { agreed: recordId, record: toHex(rowOf(fromHex(kept)).row.record), publicKey: kept });
        continue;
      }
      const behind = await dealsBehind(r, recordId);
      if (!behind) continue;
      const done = await job(r, 'finish', { deals: behind.deals, statements }, `${recordId}:${JSON.stringify(behind.set)}`);
      if (!done) return false;
      if (!done.ok) {
        lastWhy = done.why;
        if (!r.run.reshare && done.final) { setState(r, { without: { ...r.state.without, [recordId]: done.why } }); log(`[census-key] epoch ${r.run.epoch}: record ${recordId.slice(0, 16)} makes a key without this node: ${done.why}`); }
        continue;
      }
      const publicKey = toHex(done.publicKey), before = rowOf(done.publicKey);
      if (!before || before.recordId !== chainId || recordId === chainId) {
        store.keepHeld({ publicKey: done.publicKey, epoch: r.run.epoch, runId: r.run.runId, record: done.record, negated: done.negated, shares: done.shares, commitments: done.commitments });
      }
      setState(r, { sets: { ...r.state.sets, [recordId]: behind.set }, kept: { ...r.state.kept, [recordId]: publicKey },
        ...(!r.state.complete || recordId === chainId ? { complete: r.state.complete ?? tip, agreed: recordId, record: toHex(done.record), publicKey } : {}) });
      log(`[census-key] epoch ${r.run.epoch}: key ${publicKey.slice(0, 16)}, record ${recordId.slice(0, 16)}; this node keeps ${done.shares.size} shares`);
    }
  }

  async function anchorIfDue(r, tip) {
    const rank = r.order.indexOf(me) + 1;
    const due = (r.state.again ?? r.state.complete) + (rank - 1) * CENSUS_KEY_POST_STEP;   // after an anchor left the chain, from that height (kanban #4604)
    const from = anchorStateOf(r.state), at = r.state.anchor ? r.state.anchor.at : null;
    if (tip < due || from === ANCHOR.SENT || !post) return;
    // ONE TRY PER BLOCK, ON DISK (kanban #1188): a funded carrier whose reveal failed costs its fee, and a try every pass would spend that every 10 s. Before: the height was kept in memory,
    // so a restart in the same block posted a second anchor. A try whose answer was never heard waits CENSUS_KEY_POST_STEP blocks for the chain to show it
    if (from === ANCHOR.REFUSED && at === tip) return;
    if (from === ANCHOR.SENDING && tip < at + CENSUS_KEY_POST_STEP) return;
    const record = decodeCensusKeyRecord(fromHex(r.state.record));
    const signatures = censusKeySigners({ holders: r.run.holders, threshold: r.run.threshold, statements: store.statements(r.run.runId), recordId: censusKeyRecordId(record) });
    if (!signatures) return;
    if (!anchorMove(r, from, ANCHOR.SENDING, { at: tip })) return;
    let sent;
    try { sent = await post({ body: encodeCensusKeyBody({ record, signatures }), output: censusKeyAnchor(record) }); } catch (e) { sent = { ok: false, why: e.message, unknown: true }; }
    if (!sent.ok) {
      lastWhy = `the anchor of epoch ${r.run.epoch} is not posted by this node: ${sent.why}`; log(`[census-key] ${lastWhy}`);
      // A THROW IS NO ANSWER: the carrier may be out, so it stays sending and waits as after a restart
      if (!sent.unknown) anchorMove(r, ANCHOR.SENDING, ANCHOR.REFUSED, { at: tip, why: String(sent.why || '').slice(0, 200) });
      return;
    }
    anchorMove(r, ANCHOR.SENDING, ANCHOR.SENT, { txid: sent.txid, at: tip });
    log(`[census-key] epoch ${r.run.epoch}: anchor ${sent.txid} posted at rank ${rank}, ${signatures.length} signers, ${sent.vsize} vB`);
  }

  /** The epoch's run is over: failed if it made no key, and its deals go. Older runs' data with it. */
  function closeRuns(epoch) {
    for (const id of store.runsBefore(epoch)) store.dropRunData(id);
    for (const m of runs.keys()) if (Number(m.split(':')[0]) < epoch) runs.delete(m);
  }

  /** A reshare's runs over one generation of a key share what they named. */
  const generationName = (t) => `${t.key}:${t.generation.epoch}`;
  /**
   * Who this run's checks named: this node's own reading of each part and share. AND A LISTED DEALER THAT DEALT
   * NOTHING (kanban #4684): a reshare fails if one of its dealers withholds its deal, and before, an old holder could say ready every window, be listed, never deal
   * and so block every reshare of the key. Its deal is not held here by the run's end, so it is named; readyPass leaves it off the next list only where the others
   * still cover the old threshold, as it does a bad dealer.
   */
  const silentDealers = (r) => {
    if (!r.run.reshare) return [];
    const dealt = new Set(store.dealMarks(r.run.runId).filter((d) => !cameLate(r, d)).map((d) => d.dealer));   // one that came after the midpoint is in no reshare
    return r.run.reshare.dealers.map((h) => h.key).filter((k) => !dealt.has(k));
  };
  const namedIn = (r) => [...new Set([...droppedOf(r), ...silentDealers(r)])];

  /** One run's steps, a keygen's or a reshare's: deals to the midpoint, the check there, the statements, the record and its anchor. */
  async function step(r, tip, listed = true) {
    const w = r.window;
    if (tip < w.midpoint) {
      if (r.dealer && !r.state.dealt) await dealOnce(r);
      if (r.holder) await gather(r);
      return 'deals';
    }
    if (!r.holder) return 'dealt';
    if (tip < w.end && !r.state.checked && (await checkOnce(r)) === false) return 'resting';   // nothing is signed that was not checked
    if (await openAt(r) !== null) await complain(r);   // before any peer is waited for
    await gather(r);
    if (await openAt(r) !== null) { await checkLate(r); await complain(r); }
    if ((await signOnce(r)) === false || (await finishOnce(r, tip)) === false) return 'resting';
    if (r.state.complete) { if (listed) await anchorIfDue(r, tip); }
    else if (tip >= w.end && !r.state.failed) {
      setState(r, { failed: true, ...(r.target ? { reshareOf: generationName(r.target), named: namedIn(r) } : {}) });
      log(`[census-key] epoch ${r.run.epoch}: no record reached the threshold at this node by ${w.end}. ${r.target ? 'The old shares stand and the next epoch\'s window starts again' : 'The newest key stands and the next epoch tries again'}${unprovenSaid(r)}`);
    }
    return r.state.complete ? 'complete' : r.state.failed ? 'failed' : 'statements';
  }

  /** The first quarter and the list: what comes before a reshare has its dealers. */
  async function readyPass(t, tip) {
    const held = store.held(t.publicKey, t.generation.epoch);
    if (!held || !t.holders.some((h) => h.key === me)) return;           // only an old holder has a part to offer
    const { id, window: w } = ready;
    if (!store.statements(id).some((s) => toHex(s.node) === me) && tip < w.ready) {
      const signature = schnorr.sign(id, secret);
      store.keepStatement(id, { node: key, recordId: id, signature });
      log(`[census-key] epoch ${ready.epoch}: ready to reshare ${t.key.slice(0, 16)}`);
      const body = JSON.stringify({ key: t.key, run: ready.epoch, node: me, signature: toHex(signature) });
      await Promise.all(ready.peers.map((u) => fetchFn(`${u}/census-dkg/ready`, { method: 'POST', body, signal: AbortSignal.timeout(timeoutMs) }).catch(() => null)));
    }
    const holderKeys = new Set(t.holders.map((h) => h.key));
    await Promise.all(pickPeers(ready).map(async (u) => {
      let held2; try { held2 = await peerJson(`${u}/census-dkg/ready?key=${t.key}&run=${ready.epoch}`); } catch { return; }
      for (const s of Array.isArray(held2.signatures) ? held2.signatures : []) if (s && holderKeys.has(s.node) && !heardFrom(ready.heard, u, s.node)) hear(ready.heard, u, s.node, takeReady({ key: t.key, run: ready.epoch, ...s }));
    }));
    const due = w.ready + ready.order.indexOf(me) * RESHARE_POST_STEP;
    // THE LIST'S POST, AS AN ANCHOR'S (kanban #1188): its state on the ready row, written before the wallet is asked, so a restart neither posts it twice in a block nor forgets it was sent
    const row = store.runState(id), was = (row.list && row.list.state) || ANCHOR.NONE, wasAt = row.list ? row.list.at : null;
    const listMove = (to, data) => { store.putRunState(id, ready.epoch, { ...store.runState(id), list: { state: to, ...data } }); };
    if (tip < due || tip >= w.midpoint || !post || was === ANCHOR.SENT) return;
    if ((was === ANCHOR.REFUSED && wasAt === tip) || (was === ANCHOR.SENDING && tip < wasAt + RESHARE_POST_STEP + 1)) return;
    // A DEALER THIS NODE NAMED LAST TIME STAYS OFF THE LIST, unless the threshold needs it: a list naming it can still hold, and none cannot (#1050 reading 6)
    const heard = store.statements(id), named = store.namedDealers(generationName(t));
    const signatures = censusKeySigners({ holders: t.holders, threshold: t.threshold, statements: heard.filter((s) => !named.has(toHex(s.node))), recordId: id })
      || censusKeySigners({ holders: t.holders, threshold: t.threshold, statements: heard, recordId: id });
    if (!signatures) { lastWhy = `the ReshareReady signatures of ${t.key.slice(0, 16)} do not cover its threshold of ${t.threshold} at ${tip}`; return; }
    const body = encodeReshareList({ networkId, key: t.publicKey, run: ready.epoch, signatures });
    listMove(ANCHOR.SENDING, { at: tip });
    let sent;
    try { sent = await post({ body, output: reshareAnchor(body) }); } catch (e) { sent = { ok: false, why: e.message, unknown: true }; }
    if (!sent.ok) {
      lastWhy = `the list of ${t.key.slice(0, 16)} is not posted by this node: ${sent.why}`; log(`[census-key] ${lastWhy}`);
      if (!sent.unknown) listMove(ANCHOR.REFUSED, { at: tip, why: String(sent.why || '').slice(0, 200) });
      return;
    }
    listMove(ANCHOR.SENT, { at: tip, txid: sent.txid });
    ready.posted = sent.txid;
    log(`[census-key] epoch ${ready.epoch}: list ${sent.txid} posted, ${signatures.length} signers, ${sent.vsize} vB`);
  }

  /**
   * THE RUN THIS NODE SIGNED IN, WHEN THE LIST IS NO LONGER ITS LIST (kanban #7963). A replaced block with another list is another run, and this node signs nothing there. The record
   * it signed may still be the one that stands, so it goes on with that run beside the list's: gathers, finishes, anchors, answers its doors. The signed state keeps the dealers, from
   * which the run is made again after a restart. One signature for each key and epoch, so at most one such run. Null where there is none, or the state is of older code.
   */
  async function signedRunOf(epoch, target, current, window) {
    if (current && current.state.recordId) return null;
    const row = store.runsNewestFirst(Infinity).find((x) => x.epoch === epoch && x.recordId && x.signedDealers && x.signedFor === target.key);
    if (!row) return null;
    const kept = [...runs.values()].find((x) => x.run.reshare && x.run.epoch === epoch && x.target.key === target.key && x.state.recordId === row.recordId);
    return kept || reshareRunOf(epoch, target, { present: row.signedDealers }, window, row.recordId);
  }

  /** One pass of a reshare's run. `listed` false: no list stands, so a record would be refused and no anchor is posted. */
  async function goOn(r, epoch, tip, t, listed = true) {
    const generation = generationOf(t.key);
    if (r.state.complete) anchorFollowsChain(r, tip, !!(generation && generation.epoch === epoch));
    return step(r, tip, listed);
  }

  /** The epoch's reshare, if its plan names one. */
  async function resharePass(epoch, tip, t) {
    const window = reshareWindow(epoch, network, foundingWindow);
    if (!ready || ready.epoch !== epoch || ready.target.key !== t.key) {
      const old = t.generation.censusHeight === null ? [] : await censusEntriesAt(t.generation.censusHeight);      // key 0's holders are named by genesis: their addresses are this census'
      const now = await censusOf(epoch);
      if (!old || !now) return { phase: 'waits for its census' };
      const endpoints = new Map();
      for (const e of old) if (e.advert && e.advert.endpoint) endpoints.set(toHex(e.pubkey), reach(e.advert.endpoint));
      for (const [k, u] of now.endpoints) endpoints.set(k, u);
      ready = { epoch, target: t, window, id: reshareReadyId({ networkId, key: t.publicKey, run: epoch }), heard: new Set(), order: dutyOrder({ networkId, slot: epoch, nodeKeys: t.holders.map((h) => fromHex(h.key)) }).map(toHex),
        peers: t.holders.map((h) => endpoints.get(h.key)).filter((u, i) => u && t.holders[i].key !== me) };
      if (!store.runState(ready.id).ready) store.putRunState(ready.id, epoch, { ready: true });   // its statements close with the epoch's runs
    }
    const list = reshareList(t.key, epoch);
    if (!list) {
      const signed = await signedRunOf(epoch, t, null, window);
      if (signed) { active.set(toHex(signed.run.runId), signed); await goOn(signed, epoch, tip, t, false); }
      await readyPass(t, tip);
      return { phase: tip >= window.midpoint ? 'no anchor, no reshare' : 'ready', key: t.key };
    }
    const r = await reshareRunOf(epoch, t, list, window);
    const signed = await signedRunOf(epoch, t, r, window);
    const mine = !!r && (r.holder || r.dealer);
    if (mine) active.set(toHex(r.run.runId), r);
    if (signed) { active.set(toHex(signed.run.runId), signed); await goOn(signed, epoch, tip, t); }   // after the list's in `active`: the status shows the list's
    if (!r) return { phase: 'no run', key: t.key };
    if (!mine) return { phase: 'not in it', key: t.key };
    return { phase: await goOn(r, epoch, tip, t), key: t.key };
  }

  /**
   * The shares a reshare replaced go once its record stands, not before: only the chain says the run held. AND ONLY ONCE IT IS DEEP (kanban #1188): before, they went the pass the record
   * was read, and a reorg that took the record off left the holder with no share of the key that still stands. Now the record is buried deeper than the scan follows a reorg (`reorgDepth`).
   * AND NOT AT A HOLDER THAT LACKS THE NEW ONES WHILE THEY CAN STILL COME (kanban #7963): it has not finished the run whose record stands and would be left with no share at all.
   */
  async function dropReplacedShares(epoch) {
    const read = scannedTo();
    if (read === null || read === undefined) return;
    for (const k of standing()) {
      const hex = toHex(k.publicKey);
      const g = generationOf(hex);
      if (!g || retiredShares.has(`${hex}:${g.epoch}`)) continue;
      if (g.height === null || g.height === undefined || read - g.height + 1 <= reorgDepth) continue;   // not deep yet: asked again next pass
      // KEPT ONLY BY A HOLDER THAT CAN STILL GET THE NEW ONES: in epoch g.epoch, whose run is open. Who is no holder of the generation keeps no share of the key
      if (!store.held(k.publicKey, g.epoch)) {
        const older = store.held(k.publicKey);
        if (!older || older.epoch >= g.epoch) continue;
        if (epoch <= g.epoch) {
          let census = null;
          try { census = await censusOf(g.epoch); } catch (e) { lastWhy = e.message; }
          if (!census) continue;   // the holders are not readable: asked again next pass, and the shares go when the epoch is over
          if (census.shares.holders.some((h) => h.key === me)) {
            if (!keptShares.has(`${hex}:${g.epoch}`)) {
              keptShares.add(`${hex}:${g.epoch}`);
              log(`[census-key] the old shares of ${hex.slice(0, 16)} are kept: this node does not hold its shares of epoch ${g.epoch}, whose record stands`);
            }
            continue;
          }
        }
      }
      retiredShares.add(`${hex}:${g.epoch}`);
      if (store.dropHeldBefore(k.publicKey, g.epoch)) log(`[census-key] the old shares of ${hex.slice(0, 16)} are gone: the record of epoch ${g.epoch} stands ${read - g.height + 1} blocks deep`);
    }
  }

  async function pass() {
    if (running || firstHeight === null || firstHeight === undefined) return { skipped: true };
    running = true;
    try {
      const tip = Number(await tipHeight());
      const epoch = censusKeyEpochOf(tip, network);
      closeRuns(epoch);
      const window = censusKeyWindow(epoch, network, foundingWindow);
      if (window.start < firstHeight) { active.clear(); return { idle: 'before the first key height' }; }
      const read = scannedTo();
      if (read === null || read < window.start) return { idle: 'the chain scan has not reached this epoch' };
      await dropReplacedShares(epoch);   // `running` holds off a second pass
      const r = await runOf(epoch);
      if (!r) return { idle: lastWhy || 'no run for this epoch' };
      r.window = window;
      const planned = await plan(epoch);
      active.clear();
      const out = {};
      if (!planned.newKey && !r.state.dealt) out.idle = 'the newest key has not been named by a bond';
      else if (!r.holder) out.idle = 'this node holds no share of this run';
      else {
        active.set(toHex(r.run.runId), r);
        if (r.state.complete) anchorFollowsChain(r, tip, standing().some((k) => k.epoch === epoch));
        out.phase = await step(r, tip);
        out.epoch = epoch;
      }
      if (planned.reshare) out.reshare = await resharePass(epoch, tip, planned.reshare);
      else ready = null;
      return out;
    } finally { running = false; }
  }

  const runStatus = (r) => ({ epoch: r.run.epoch, runId: toHex(r.run.runId), censusHeight: r.run.censusHeight, total: r.run.total, threshold: r.run.threshold, holders: r.run.holders.length,
    window: r.window, deals: store.dealers(r.run.runId).length, statements: store.statements(r.run.runId).length, state: { ...r.state, record: undefined, set: undefined, sets: undefined } });
  const inRun = () => [...active.values()];
  /** The standing keys of the last epochs this node was dealt a bad share of, with why: [{ epoch, why }]. It can sign nothing under them. */
  const leftOut = () => store.runsNewestFirst(4).flatMap((x) => { const made = recordOf(x.epoch), why = made && (x.without || {})[made.recordId]; return why ? [{ epoch: x.epoch, why }] : []; });

  return {
    pass, takeDeal, takeComplaint, takeStatement, takeReady, readyHeld, heldOf, dealWire, leftOut,
    status: () => {
      const keygen = inRun().find((r) => !r.run.reshare), reshare = inRun().find((r) => r.run.reshare);
      return { run: keygen ? runStatus(keygen) : null,
        reshare: ready ? { key: ready.target.key, run: ready.epoch, window: ready.window, signed: store.statements(ready.id).length, list: reshareList(ready.target.key, ready.epoch), posted: ready.posted || (store.runState(ready.id).list || {}).txid || null,
          ...(reshare ? { dealers: reshare.run.reshare.dealers.length, ...runStatus(reshare) } : {}) } : null,
        recent: store.runsNewestFirst(4).map((x) => ({ epoch: x.epoch, complete: x.complete ?? null, failed: !!x.failed, anchored: x.anchored ?? null, ...(x.reshareOf ? { reshareOf: x.reshareOf, named: x.named } : {}) })), lastWhy };
    },
  };
}

/** One node's run by the setting, over its `db`: on the one above, off the one of before, with its own store each. */
export const censusKeyRunOf = ({ db, requireProof, ...options }) => (requireProof
  ? createProvenCensusKeyRun({ store: new ProvenCensusKeyStore(db), ...options }) : createCensusKeyRun({ store: new CensusKeyStore(db), ...options }));
