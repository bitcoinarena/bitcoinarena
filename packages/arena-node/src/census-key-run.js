// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ONE NODE'S SIDE OF MAKING A CENSUS KEY, ON THE CHAIN'S CLOCK (5A.3B, kanban #972, #1034 answer 5, #1041). Every height comes from the chain and the run from the census, so a
// seat needs no one's word to know the run, and nothing here is asked of a coordinator.
//
//   WHEN           founding_window from the epoch's first height e x E, and only if the newest key has been named by a bond (censusKeyPlan). A holder of no share sits it out
//   DEALS          first half: each holder deals once, signed by its node key, to every other holder, and any deal it missed is pulled from a few peers each pass
//   THE MIDPOINT   the deal set is every valid deal held at it. The check runs there, in one batch, and a bad deal is dropped by the holder that reads it so (ruling 21954 on #6273: nobody is told)
//   THE STATEMENT  one block later: a node signs the CensusKeyRecord of what it still holds, once for the run
//   THE RECORD     holders of the threshold on one hash make the key. Nodes that differ sign different hashes, no hash gets there, the key fails and the newest stands.
//                  A node that signed another hash, or none, takes the agreed deal set from a peer that signed the agreed one, and keeps its shares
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
import { censusDealId, censusDealValues, censusRecordAgreed, censusRunId, decodeCensusDeal, joinSignedCensusDeal, reshareConstant, reshareDealers, splitSignedCensusDeal
 } from '../../arena-protocol/src/census-dkg.js';
import { dutyOrder } from '../../arena-protocol/src/duty.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { feldmanGroup } from './curve.js';
import { slicer } from './dkg.js';
import { censusKeyInWorker } from './census-key-work.js';
import { capAnswer, PEER_ANSWER_BYTES } from './peer-read.js';   // kanban #4725
import { transact } from './store.js';

/** From the record's completion, how many blocks each next rank waits (kanban #1041 answer 1). */
export const CENSUS_KEY_POST_STEP = 6;
/** From the end of a reshare's first quarter, how many blocks each next rank waits: a list has only until the midpoint. */
export const RESHARE_POST_STEP = 1;
/** How many deals a run keeps the verdict on: twice the most dealers it can have. */
const DEAL_VALUES_KEPT = 2048;
/** How deep the scan follows a reorg (census-key-chain.js keepHashes): a reshare's record replaces the old shares only once it is buried deeper than that (kanban #1188). */
export const CENSUS_KEY_REORG_DEPTH = 288;
/**
 * ONE RUN'S ANCHOR, AND THE ONE WAY IT MOVES (kanban #1188). none -> sending (written, with the height, before the wallet is asked) -> refused (the wallet said why) | sent (its txid).
 * refused -> sending at a later block. A `sending` found after a restart is an answer never heard: the anchor may be out, so the same node asks again only CENSUS_KEY_POST_STEP blocks
 * later, by when the chain shows it (and the run is `sent`, by another) or does not. Any state -> sent when the chain holds the record.
 * SENT FOLLOWS THE CHAIN (kanban #4604): before, sent never changed, so an anchor a reorg took back (and a double-spend of its input kept off the chain) left every holder
 * `sent` and nobody posted the record again: the epoch's key was lost. Now a sent run whose key is not on the scanned chain CENSUS_KEY_POST_STEP blocks after it was sent or
 * last seen goes back to none, and the posting order runs again from that height (`again`).
 */
export const ANCHOR = Object.freeze({ NONE: 'none', SENDING: 'sending', REFUSED: 'refused', SENT: 'sent' });
const ANCHOR_MOVES = Object.freeze({ [ANCHOR.NONE]: [ANCHOR.SENDING, ANCHOR.SENT], [ANCHOR.SENDING]: [ANCHOR.REFUSED, ANCHOR.SENT, ANCHOR.SENDING], [ANCHOR.REFUSED]: [ANCHOR.SENDING, ANCHOR.SENT], [ANCHOR.SENT]: [] });
/** A run's anchor state as its row has it; a row from before #1188 that names a txid is sent. */
export const anchorStateOf = (state) => (state.anchored ? ANCHOR.SENT : (state.anchor && state.anchor.state) || ANCHOR.NONE);
const safeVerify = (sig, msg, key) => { try { return schnorr.verify(sig, msg, key); } catch { return false; } };
const reach = (u) => String(u || '').replace(/^ws(s?):/, 'http$1:').replace(/(?<!\/)\/+$/, '');
const dealersOf = (r) => (r.run.reshare ? r.run.reshare.dealers : r.run.holders);

/** The holders in duty order for an epoch: the slot of duty.js's rule is the epoch. */
export const censusKeyPostOrder = ({ networkId, epoch, holders }) => dutyOrder({ networkId, slot: epoch, nodeKeys: holders.map((h) => fromHex(h.key)) }).map(toHex);

/** The fewest signers reaching the threshold, the largest first, so the anchor is as small as it can be. Their signatures on `recordId`, ascending key. */
export function censusKeySigners({ holders, threshold, statements, recordId }) {
  const said = new Map(statements.filter((s) => toHex(s.recordId) === toHex(recordId)).map((s) => [toHex(s.node), s.signature]));
  const out = [];
  let have = 0;
  for (const h of [...holders].sort((a, b) => b.shares - a.shares || (a.key < b.key ? -1 : 1))) {
    if (have >= threshold) break;
    if (!said.has(h.key)) continue;
    out.push({ key: fromHex(h.key), signature: said.get(h.key) }); have += h.shares;
  }
  return have < threshold ? null : out.sort((a, b) => (toHex(a.key) < toHex(b.key) ? -1 : 1));
}

/**
 * ONE SIGNATURE FOR EACH KEY AND EPOCH IN A RESHARE (kanban #7963). A reshare's run is named by its dealers, and they come from the list on this node's chain: a replaced block with
 * another list is another run of the same epoch. Both complete, the second run's shares replaced the first's (keepHeld), though the first record may be the one that stands: the key
 * then had too few shares and could not sign again. A record needs over two thirds of the shares, so two runs can not both complete while no holder signs in both.
 * The record id this node signed in ANOTHER run of this epoch for this key, or null. `signedFor` is the key a reshare signed for, null a new key's. A state of older code has none:
 * its record names the key where it was kept, else every signed run counts that is not a new key's run this process knows.
 */
export function reshareSignedElsewhere(store, runs, r) {
  if (!r.target) return null;
  const newKeys = new Set([...runs.values()].filter((x) => !x.run.reshare).map((x) => x.state.recordId));
  const forThisKey = (x) => {
    if (x.signedFor !== undefined) return x.signedFor === r.target.key;
    if (x.record) return toHex(decodeCensusKeyRecord(fromHex(x.record)).publicKey) === r.target.key;
    return !newKeys.has(x.recordId);
  };
  const other = store.runsNewestFirst(Infinity).find((x) => x.epoch === r.run.epoch && x.recordId && x.recordId !== r.state?.recordId && forThisKey(x));
  return other ? other.recordId : null;
}
/**
 * WHAT ANOTHER PROCESS SIGNED STAYS ON THE ROW (kanban #7963): two processes can share this store, and one writes its whole memory. Where the row holds a signature that `memory` does
 * not know, its fields are taken over. A finished run keeps its own `record`: the anchor is made of the agreed one.
 */
export function signedOfRow(row, memory) {
  if (!row.recordId || row.recordId === memory.recordId) return memory;
  const state = { ...memory };
  for (const k of ['signed', 'signedAt', 'signedFor', 'signedDealers', 'recordId', 'set', 'record']) if (row[k] !== undefined && !(k === 'record' && memory.complete)) state[k] = row[k];
  for (const k of ['sets', 'without']) if (row[k] || memory[k]) state[k] = { ...memory[k], ...row[k] };
  return state;
}
export const signedElsewhereWhy = (recordId) => `this node has signed record ${recordId.slice(0, 16)} in another reshare run of this key and epoch`;

/**
 * `store` CensusKeyStore; `key`, `secret` the node's; `tipHeight()`; `blockHashAt(height)`; `censusEntriesAt(height)`; `standing()` the keys that stand, `scannedTo()` how far they
 * were read, `plan(epoch)`, `reshareList(keyHex, run)` and `generationOf(keyHex)` (census-key-chain.js); `post({ body, output })` sends an anchor from this node's wallet and answers
 * { ok, txid } or { ok: false, why }; `fetchFn`; `work` the worker's jobs; `clock` ms that only go forward. A pass does one step at a time, and a step that fails is tried again on the
 * next - a job of the worker that fails, after a rest that grows (kanban #6971).
 */
export function createCensusKeyRun({ store, network, networkId, key, secret, firstHeight, foundingWindow, censusConfirmations, genesis = null, sharesMax = undefined,
  tipHeight, blockHashAt, censusEntriesAt, standing, scannedTo, plan, reshareList, generationOf, post = null, fetchFn = fetch, work = censusKeyInWorker, peersPerPass = 8, pushAtOnce = 8,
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
      window: null, state: store.runState(runId), heard: new Set(), kept: 0, values: new Map(), holder: holders.some((h) => h.key === me), dealer: holders.some((h) => h.key === me), part: null };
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
      window, state: store.runState(runId), heard: new Set(), kept: 0, values: new Map(), holder: holders.some((h) => h.key === me), dealer, part: dealer ? reshareConstant({ xs: dealing.xs, shares: held.shares }) : null, target };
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
  const peerGet = async (url) => {
    const got = capAnswer(await fetchFn(url, { signal: AbortSignal.timeout(timeoutMs) }), PEER_ANSWER_BYTES);
    if (!got || typeof got.arrayBuffer !== 'function') return got;
    const over = (read) => async () => { try { return await read(); } catch (e) { if (/more than|passed/.test(String(e && e.message))) overfull.add(originOf(url)); throw e; } };
    return { ok: got.ok, status: got.status, json: over(() => got.json()), arrayBuffer: over(() => got.arrayBuffer()) };
  };
  // an object or a throw: one peer's `null` ended every holder's pass before it signed (kanban #6274)
  const peerJson = async (url) => {
    const r = await peerGet(url); if (!r.ok) throw new Error(`${url}: ${r.status}`);
    const said = await r.json(); if (!said || typeof said !== 'object') throw new Error(`${url}: not an object`);
    return said;
  };
  const pickPeers = (r) => [...r.peers].filter((u) => !overfull.has(originOf(u))).sort(() => Math.random() - 0.5).slice(0, peersPerPass);

  /** To every other holder, a few at a time. One that does not take it pulls it later. */
  async function push(r, path, body) {
    const list = [...r.peers];
    const one = async () => {
      for (let u = list.shift(); u; u = list.shift()) {
        try { await fetchFn(`${u}${path}`, { method: 'POST', body, signal: AbortSignal.timeout(timeoutMs) }); } catch { /* it pulls */ }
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
   * NO CAP ON A DEALER'S FAILED DEALS: each costs one check, and a dealer could use a cap up at one seat and not at another. Then its good deal would count
   * at the one and not at the other, and the seats would sign different records.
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

  /**
   * One deal per dealer, the first: with one kept, another is refused before its values are checked, and compareDeals makes the pair. Only a kept deal that is itself
   * malformed gives way: an older version stored it, and left in place it kept this node from the key the others make with the dealer's good deal.
   * `open()` is asked after the check, right before the write: whether the deal set still takes one.
   */
  async function keepSignedDeal(r, wire, open = () => true) {
    const read = readSignedDeal(r, wire);
    if (!read.ok) return read;
    const held = store.dealOf(r.run.runId, read.deal.from);
    if (held && Buffer.compare(held, wire) === 0) return { ok: true, fresh: false };
    if (held && await keptHolds(r, held)) return { ok: false, fresh: false, why: 'this node holds another deal of that dealer' };
    const values = await valuesOf(r, read);
    if (!values.ok) return values;
    if (!await open()) return { ok: false, why: `the deals of this run closed at ${r.window.midpoint}` };
    const fresh = held ? store.replaceDeal(r.run.runId, read.deal.from, held, wire) : store.keepDeal(r.run.runId, read.deal.from, wire);
    if (fresh) r.kept += 1;
    return { ok: true, fresh };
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

  /** POST /census-dkg/deal. The deal set closes at the midpoint, by this node's own tip. */
  async function takeDeal(wire) {
    if (!active.size) return { ok: false, status: 409, why: NOT_IN_A_RUN };
    let id; try { id = toHex(decodeCensusDeal(splitSignedCensusDeal(wire).bytes).runId); } catch (e) { return { ok: false, status: 409, why: e.message }; }
    const r = active.get(id);
    if (!r) return { ok: false, status: 409, why: 'that deal belongs to another run' };
    const open = async () => Number(await tipHeight()) < r.window.midpoint;
    if (!await open()) return { ok: false, status: 409, why: `the deals of this run closed at ${r.window.midpoint}` };
    const kept = await keepSignedDeal(r, wire, open);
    return kept.ok ? kept : { ...kept, status: 409 };
  }

  /**
   * POST /census-dkg/complaint, which only code before ruling 21954 (#6273) sends: not judged, not kept, not handed on. The ones stored before stay in the store and
   * count nowhere, so every node on this code has the same deal set whatever it once heard.
   */
  const takeComplaint = () => ({ ok: false, status: 409, why: 'this node takes no complaints' });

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
    // a third record of one node is refused at the door (kanban #4728): two already name it an equivocator
    if (!store.keepStatement(r.run.runId, s) && !store.statements(r.run.runId).some((k) => toHex(k.node) === toHex(s.node) && toHex(k.recordId) === toHex(s.recordId))) {
      return { ok: false, status: 409, why: 'that node has signed two records of this run already' };
    }
    return { ok: true };
  }

  /** GET /census-dkg?run=: what this node holds, public all of it. */
  function heldOf(runIdHex) {
    const r = named(runIdHex);
    if (!r) return null;
    const id = r.run.runId;
    return { run: runIdHex, epoch: r.run.epoch, dealers: store.dealers(id), tags: store.dealTags(id), twins: store.twinDealers(id), set: r.state.set || null, recordId: r.state.recordId || null,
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

  /** What a few peers hold that this node does not: deals until the midpoint, statements always. */
  async function gather(r, { deals }) {
    const id = toHex(r.run.runId);
    await Promise.all(pickPeers(r).map(async (u) => {
      let held; try { held = await peerJson(`${u}/census-dkg?run=${id}`); } catch { return; }
      // each statement is checked once: every peer lists all of them on every pass. AND A FEW NEW ONES PER ANSWER (kanban #4725): a statement only of a
      // holder of this run and at most two new ones per holder; the rest wait for the next pass (heard ones never count)
      const holderKeys = new Set(r.run.holders.map((h) => h.key)), perNode = new Map();
      for (const s of Array.isArray(held.statements) ? held.statements : []) {
        if (!s || typeof s !== 'object' || typeof s.node !== 'string' || typeof s.recordId !== 'string' || s.recordId.length !== 64 || !holderKeys.has(s.node)) continue;
        const name = `${s.node}:${s.recordId}`;
        if (heardFrom(r.heard, u, name) || (perNode.get(s.node) || 0) >= 2) continue;
        perNode.set(s.node, (perNode.get(s.node) || 0) + 1);
        hear(r.heard, u, name, takeStatement({ run: id, ...s }));
      }
      await compareDeals(r, u, held, deals);
      if (deals) await pullDeals(r, u, held.dealers || []);
    }));
  }

  const peerWire = async (url) => {
    const got = await peerGet(url);   // capped (kanban #4725)
    return got.ok ? new Uint8Array(await got.arrayBuffer()) : null;
  };

  /**
   * THE DEALS A PEER HOLDS AGAINST THIS NODE'S (kanban #4656): a dealer whose signature tag differs is asked for at that peer and, if it is a second valid deal, makes a proof; a proof
   * the peer names is fetched whole and checked here. Each once per peer that answers: a peer lists all of them on every pass, and one that names a tag and never hands the deal over must not
   * keep this node from asking the others. Only dealers of this run are looked at,
   * and one peer's comparing stops after three timeouts' time, as its pull does (kanban #6274); the next pass goes on.
   */
  async function compareDeals(r, u, held, deals) {
    const id = toHex(r.run.runId), until = Date.now() + 3 * timeoutMs, dealerKeys = new Set(dealersOf(r).map((h) => h.key));
    const proven = new Set(store.twinDealers(r.run.runId));
    const mine = store.dealTags(r.run.runId);
    const tags = held.tags && typeof held.tags === 'object' ? held.tags : {};
    for (const d of dealerKeys) {
      const tag = tags[d];
      if (proven.has(d) || typeof tag !== 'string' || tag.length !== 128 || !mine[d] || mine[d] === tag || r.heard.has(`tag:${d}:${u}:${tag}`)) continue;
      if (Date.now() >= until) return;
      try {
        const theirs = await peerWire(`${u}/census-dkg/deal?run=${id}&dealer=${d}`);
        r.heard.add(`tag:${d}:${u}:${tag}`);
        if (await keepTwin(r, d, store.dealOf(r.run.runId, fromHex(d)), theirs)) proven.add(d);
        else if (deals && toHex(decodeCensusDeal(splitSignedCensusDeal(theirs).bytes).from) === d) await keepSignedDeal(r, theirs);
      } catch { /* it proves nothing */ }
    }
    for (const d of new Set(Array.isArray(held.twins) ? held.twins : [])) {
      if (!dealerKeys.has(d) || proven.has(d) || r.heard.has(`twin:${d}:${u}`)) continue;
      if (Date.now() >= until) return;
      try {
        const a = await peerWire(`${u}/census-dkg/deal?run=${id}&dealer=${d}&twin=a`), b = await peerWire(`${u}/census-dkg/deal?run=${id}&dealer=${d}&twin=b`);
        r.heard.add(`twin:${d}:${u}`);
        if (await keepTwin(r, d, a, b)) proven.add(d);
      } catch { /* it proves nothing */ }
    }
  }

  /**
   * THE DEALS A PEER NAMES, BOUNDED (kanban #4725). Before: every key the peer listed was asked for in turn, 20 s each, so a list of 100k made-up keys held the pass for
   * hours. Now only dealers of this run that this node lacks, or whose deal its check found bad, are asked for, each once per list, and one peer's pull stops after three timeouts' time; the next pass goes on.
   */
  async function pullDeals(r, url, dealers) {
    const id = toHex(r.run.runId), until = Date.now() + 3 * timeoutMs;
    const bad = r.state.bad || [], have = new Set(store.dealers(r.run.runId).filter((d) => !bad.includes(d))), dealerKeys = new Set(dealersOf(r).map((h) => h.key));
    for (const d of new Set(Array.isArray(dealers) ? dealers : [])) {
      if (!dealerKeys.has(d) || have.has(d)) continue;
      if (Date.now() >= until) break;
      try { const got = await peerGet(`${url}/census-dkg/deal?run=${id}&dealer=${d}`);
        if (got.ok) await keepSignedDeal(r, new Uint8Array(await got.arrayBuffer())); } catch { /* the next peer has it */ }
    }
  }

  // A JOB THAT FAILS EACH TIME IS NOT STARTED EACH PASS (kanban #6971): a run's job that failed rests 20 s, then 40, up to 10 minutes, as long as it would be handed the same: with
  // another deal or statement it is tried at once. One that works ends its rest. A line when the rest changes, not each try. While it rests its last answer stands: none when the
  // worker threw or died, the refusal when it gave one
  const REST_FIRST_MS = 20000, REST_MOST_MS = 600000;
  const rests = new Map();              // run id hex|kind -> { ms, until, got, handed }
  const job = async (r, kind, extra = {}) => {
    const id = `${toHex(r.run.runId)}|${kind}`, rest = rests.get(id), { deals = [], statements = [] } = extra;
    const handed = `${deals.length}:${deals.reduce((n, d) => n + d.length, 0)}:${statements.length}`;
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
  const plainDeals = (r, only = null) => {
    const dropped = new Set([...(r.state.bad || []), ...store.twinDealers(r.run.runId)]);   // a dealer of two deals too (kanban #4656)
    return store.deals(r.run.runId).filter((d) => (only ? only.includes(d.dealer) : !dropped.has(d.dealer))).map((d) => new Uint8Array(splitSignedCensusDeal(d.wire).bytes));
  };

  // each of the four answers false when its job gave nothing to go on with: the step ends there, as it did when the job threw, and the pass goes on to the reshare
  async function dealOnce(r) {
    // A STORED DEAL IS THE DEAL (kanban #5207): a stop after keepDeal and before setState left the run not dealt, and the next pass signed and pushed a second deal (#4656)
    if (!store.dealOf(r.run.runId, key)) {
      const made = await job(r, 'deal');
      if (!made || !made.ok) return false;
      const signed = joinSignedCensusDeal(made.bytes, schnorr.sign(censusDealId(decodeCensusDeal(made.bytes)), secret));
      store.keepDeal(r.run.runId, key, signed, { durable: true });    // written - and synced (kanban #1243) - before it leaves: a node deals once, and a restart never deals again
    }
    const wire = store.dealOf(r.run.runId, key);
    setState(r, { dealt: true });
    log(`[census-key] epoch ${r.run.epoch}: dealt, ${wire.length} bytes, to ${r.peers.length} holders`);
    await push(r, '/census-dkg/deal', wire);
  }

  async function checkOnce(r) {
    const seen = await job(r, 'check', { deals: plainDeals(r) });
    if (!seen || !seen.ok) return false;   // not marked done: the next pass runs it again (kanban #6274)
    setState(r, { checked: true, bad: seen.bad, ...(seen.why ? { why: seen.why } : {}) });
    log(`[census-key] epoch ${r.run.epoch}: checked ${store.dealers(r.run.runId).length} deals, ${seen.bad.length} bad${r.target && seen.bad.length ? `, named: ${seen.bad.map((d) => d.slice(0, 16)).join(' ')}` : ''}`);
  }

  async function signOnce(r) {
    if (signedByAnother(r)) return;
    const other = reshareSignedElsewhere(store, runs, r);
    if (other) { setState(r, { signed: true, why: signedElsewhereWhy(other) }); log(`[census-key] epoch ${r.run.epoch}: nothing signed: ${signedElsewhereWhy(other)}`); return; }
    const said = await job(r, 'sign', { deals: plainDeals(r) });
    if (!said) return false;
    if (!said.ok) { setState(r, { signed: true, why: said.why }); log(`[census-key] epoch ${r.run.epoch}: nothing signed: ${said.why}`); return; }
    const recordId = toHex(said.recordId);
    const state = { ...r.state, signed: true, signedFor: r.target ? r.target.key : null, recordId, set: said.set, record: toHex(said.record),
      ...(r.target ? { signedDealers: r.run.reshare.dealers.map((h) => h.key) } : {}) };
    // ON THE DISK BEFORE THE STATEMENT LEAVES, with it in one commit (kanban #7963): after a power loss the node would not know it had signed, and sign in another run
    // AND ASKED AGAIN THERE: the job can take minutes, and another process on this store may have signed meanwhile. Then nothing is written and nothing leaves
    let late = null, theirs = false;
    transact(store.db, () => {
      if ((theirs = signedByAnother(r))) return;
      late = reshareSignedElsewhere(store, runs, r);
      if (late) return;
      store.putRunState(r.run.runId, r.run.epoch, state); store.keepStatement(r.run.runId, said);
    }, { durable: true });
    if (theirs) { log(`[census-key] epoch ${r.run.epoch}: nothing sent: another process on this store has signed in this run`); return; }
    if (late) { r.state = { ...r.state, ...store.runState(r.run.runId) }; log(`[census-key] epoch ${r.run.epoch}: nothing sent: ${signedElsewhereWhy(late)}`); return; }
    r.state = state;
    log(`[census-key] epoch ${r.run.epoch}: signed record ${recordId.slice(0, 16)} over ${said.set.length} deals`);
    await push(r, '/census-dkg/statement', JSON.stringify({ run: toHex(r.run.runId), node: me, recordId, signature: toHex(said.signature) }));
  }

  /** Holders of the threshold on one record: keep this node's shares of it. */
  async function finishOnce(r, tip) {
    const statements = store.statements(r.run.runId);
    const agreed = censusRecordAgreed({ holders: r.run.holders, threshold: r.run.threshold, statements, verify: () => true });
    if (!agreed.ok) return;
    const recordId = toHex(agreed.recordId);
    let only = null;
    if (recordId !== r.state.recordId) {
      // ANOTHER SET WON: its deals, from a peer that signed it
      for (const u of pickPeers(r)) {
        let held; try { held = await peerJson(`${u}/census-dkg?run=${toHex(r.run.runId)}`); } catch { continue; }
        if (held.recordId !== recordId || !Array.isArray(held.set)) continue;
        await pullDeals(r, u, held.set);
        only = held.set; break;
      }
      if (!only) return;
    }
    const done = await job(r, 'finish', { deals: plainDeals(r, only), statements });
    if (!done) return false;
    if (!done.ok) { lastWhy = done.why; return; }
    store.keepHeld({ publicKey: done.publicKey, epoch: r.run.epoch, runId: r.run.runId, record: done.record, negated: done.negated, shares: done.shares, commitments: done.commitments });
    setState(r, { complete: tip, agreed: recordId, record: toHex(done.record), publicKey: toHex(done.publicKey) });
    log(`[census-key] epoch ${r.run.epoch}: key ${toHex(done.publicKey).slice(0, 16)}, holders of ${agreed.have} of ${r.run.total} shares signed; this node keeps ${done.shares.size}`);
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
    const dealt = new Set(store.dealers(r.run.runId));
    return r.run.reshare.dealers.map((h) => h.key).filter((k) => !dealt.has(k));
  };
  const namedIn = (r) => [...new Set([...(r.state.bad || []), ...store.twinDealers(r.run.runId), ...silentDealers(r)])];

  /** One run's steps, a keygen's or a reshare's: deals to the midpoint, the check there, the statement a block later, the record and its anchor. */
  async function step(r, tip, listed = true) {
    const w = r.window;
    if (tip < w.midpoint) {
      if (r.dealer && !r.state.dealt) await dealOnce(r);
      if (r.holder) await gather(r, { deals: true });
      return 'deals';
    }
    if (!r.holder) return 'dealt';
    if (tip < w.end && !r.state.checked && (await checkOnce(r)) === false) return 'resting';   // nothing is signed that was not checked
    await gather(r, { deals: false });
    if (tip < w.end && tip >= w.midpoint + 1 && !r.state.signed && (await signOnce(r)) === false) return 'resting';
    if (!r.state.complete && (await finishOnce(r, tip)) === false) return 'resting';
    if (r.state.complete) { if (listed) await anchorIfDue(r, tip); }
    else if (tip >= w.end && !r.state.failed) {
      setState(r, { failed: true, ...(r.target ? { reshareOf: generationName(r.target), named: namedIn(r) } : {}) });
      log(`[census-key] epoch ${r.run.epoch}: no record reached the threshold at this node by ${w.end}. ${r.target ? 'The old shares stand and the next epoch\'s window starts again' : 'The newest key stands and the next epoch tries again'}`);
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
    window: r.window, deals: store.dealers(r.run.runId).length, statements: store.statements(r.run.runId).length, state: { ...r.state, record: undefined, set: undefined } });
  const inRun = () => [...active.values()];

  return {
    pass, takeDeal, takeComplaint, takeStatement, takeReady, readyHeld, heldOf, dealWire,
    status: () => {
      const keygen = inRun().find((r) => !r.run.reshare), reshare = inRun().find((r) => r.run.reshare);
      return { run: keygen ? runStatus(keygen) : null,
        reshare: ready ? { key: ready.target.key, run: ready.epoch, window: ready.window, signed: store.statements(ready.id).length, list: reshareList(ready.target.key, ready.epoch), posted: ready.posted || (store.runState(ready.id).list || {}).txid || null,
          ...(reshare ? { dealers: reshare.run.reshare.dealers.length, ...runStatus(reshare) } : {}) } : null,
        recent: store.runsNewestFirst(4).map((x) => ({ epoch: x.epoch, complete: x.complete ?? null, failed: !!x.failed, anchored: x.anchored ?? null, ...(x.reshareOf ? { reshareOf: x.reshareOf, named: x.named } : {}) })), lastWhy };
    },
  };
}
