// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AN ADVERTISEMENT UPDATE, NOT A NEW BOND (multiplayer_p2p.md §5A.2; 2026-09-28: "Advertisement updates, not new
// bonds. Spec 5A.2 is the path. Bond 0c82db59 stays the bond").
//
// "A new advertisement is an update, not a new bond. The bond commits, at its creation, to the node's first
// advertisement. Every later one is an advertisement update: one small transaction that pays the BOND_MARKER dust (so
// it is findable, as a bond is), carries OP_RETURN "ARN" ADV bond_outpoint H(NodeAdvertisement), carries the body in
// its witness (§25.1), and is signed by node_pubkey. It spends no bond and starts no maturity clock. The census reads,
// for each unspent bond, the newest valid update confirmed at or below census_height, else the advertisement the bond
// committed to at creation. An update whose node_pubkey is not the bond's is not an update of that bond."
//
// THE KIND BYTE IS OURS, as ROUND's 'R' and SERIES' 'S' are: ADV is 0x41, 'A'. The payload is 72 bytes:
//   "ARN" 'A' || bond txid (32, the byte order parseTransaction computes) || bond vout (u32 LE) || H(advertisement)
// The signed body travels in the witness exactly as a bond's does, in pieces the carrier script drops.
//
// WHAT THIS FILE DOES NOT DO: check the signature. The protocol package carries no curve; every reader passes its own
// BIP-340 verify, as the census's advertisement check does, and an update nobody verified is never applied.
import { parseTransaction, parseTransactionKept, keptForBlock, commitmentsOf, committedIds, witnessRunsOf } from './tx.js';
import { advertId, decodeAdvert, splitSignedAdvert } from './advert.js';
import { paysBondMarker, provesTransaction } from './chain.js';
import { positionIn } from './partial-view.js';

export const ADVERT_UPDATE_MAGIC = Uint8Array.from([0x41, 0x52, 0x4e, 0x41]);     // "ARN" 'A'
export const ADVERT_UPDATE_BYTES = 4 + 32 + 4 + 32;

const sameUpdateBytes = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

/** The 72 bytes an update's OP_RETURN carries. */
export function advertUpdatePayload({ bondTxid, bondVout, advertIdBytes }) {
  if (!(bondTxid instanceof Uint8Array) || bondTxid.length !== 32) throw new TypeError('an update names a 32-byte bond txid');
  if (!Number.isInteger(bondVout) || bondVout < 0) throw new TypeError('an update names the bond output index');
  if (!(advertIdBytes instanceof Uint8Array) || advertIdBytes.length !== 32) throw new TypeError('an update commits to a 32-byte advertisement id');
  const out = new Uint8Array(ADVERT_UPDATE_BYTES);
  out.set(ADVERT_UPDATE_MAGIC, 0);
  out.set(bondTxid, 4);
  new DataView(out.buffer).setUint32(36, bondVout, true);
  out.set(advertIdBytes, 40);
  return out;
}

/** The payload's fields, or null for any other commitment. */
export function readAdvertUpdatePayload(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length !== ADVERT_UPDATE_BYTES || !sameUpdateBytes(bytes.subarray(0, 4), ADVERT_UPDATE_MAGIC)) return null;
  return { bondTxid: bytes.slice(4, 36), bondVout: new DataView(bytes.buffer, bytes.byteOffset).getUint32(36, true), advertId: bytes.slice(40, 72) };
}

/**
 * What an update transaction says: the bond it updates, the advertisement it commits to, its signature and txid - or
 * why it is not an update. It must pay the network's marker, carry exactly the payload, and carry in its witness the
 * signed body whose id the payload names. The signature is the caller's to check.
 */
export function readAdvertUpdate(transaction, { network = 'regtest' } = {}) {
  let tx;
  try { tx = typeof transaction === 'object' && transaction.outputs ? transaction : parseTransaction(transaction); }
  catch (e) { return { ok: false, why: `that is not a transaction: ${e.message}` }; }
  const payloads = commitmentsOf(tx).map(readAdvertUpdatePayload).filter(Boolean);
  if (payloads.length !== 1) return { ok: false, why: payloads.length ? 'that transaction names more than one update' : 'that transaction carries no advertisement update' };
  if (!paysBondMarker(tx, network)) return { ok: false, why: 'an update pays the bond marker, and that transaction does not' };
  const p = payloads[0];
  let taken = null;
  for (const item of witnessRunsOf(tx)) {
    try {
      const { body, signature } = splitSignedAdvert(item);
      const advert = decodeAdvert(body);
      if (sameUpdateBytes(advertId(advert), p.advertId)) { taken = { advert, signature }; break; }
    } catch { /* not a signed body */ }
  }
  if (!taken) return { ok: false, why: 'the update commits to an advertisement its witness does not carry' };
  return { ok: true, txid: tx.txid, bondTxid: p.bondTxid, bondVout: p.bondVout, advert: taken.advert,
    advertId: p.advertId, signature: taken.signature, nodePubkey: taken.advert.nodePubkey };
}

/**
 * An update, proved into a header, for the bond `{ txid, vout, nodePubkey }`, signed by that key (`verify(sig, msg,
 * key)`). The answer carries the update; the caller keeps the newest by height and position.
 */
export async function acceptAdvertUpdate({ transaction, header, branch, position, network, bond, verify }) {
  const read = readAdvertUpdate(transaction, { network });
  if (!read.ok) return read;
  if (header && !provesTransaction(header, read.txid, branch, position)) return { ok: false, why: 'the update is not in that block' };
  return checkAgainstBond(read, bond, verify);
}

/** The rule every reader applies to a read update: it names this bond, by this bond's key, signed by that key. */
export async function checkAgainstBond(read, bond, verify) {
  // A MISSING OR MALFORMED BOND IS REFUSED BY NAME: measured before, no bond threw "Cannot read properties of undefined
  // (reading 'txid')" here and in acceptAdvertUpdate.
  if (!bond || !(bond.txid instanceof Uint8Array) || bond.txid.length !== 32 || !Number.isInteger(bond.vout) || bond.vout < 0
      || !(bond.nodePubkey instanceof Uint8Array) || bond.nodePubkey.length !== 32)
    return { ok: false, why: 'no bond { txid, vout, nodePubkey } was given, so the update is an update of nothing' };
  if (!sameUpdateBytes(read.bondTxid, bond.txid) || read.bondVout !== bond.vout) return { ok: false, why: 'the update names another bond' };
  if (!sameUpdateBytes(read.nodePubkey, bond.nodePubkey)) return { ok: false, why: 'an update whose node key is not the bond\'s is not an update of that bond' };
  if (typeof verify !== 'function') return { ok: false, why: 'no signature check was given, so no update is applied' };
  if (!await verify(read.signature, read.advertId, read.nodePubkey)) return { ok: false, why: 'the update is not signed by the bond\'s node key' };
  return { ok: true, ...read };
}

/**
 * THE NEWEST VALID UPDATE PER BOND, from blocks (a chain view: { blocks: [{ transactions }], firstHeight }), at or
 * below `atHeight`, for the census's entries ({ txid, vout, pubkey }). `verify` is synchronous here, as the census is.
 * Answers Map(outpoint key -> { advert, advertId, txid, height, position }). `seen(entry, read, height)`: told of every valid update in chain order, the newest or not: a bond's presig
 * stays in the update that posted it, whatever came after (one pass over the view).
 */
//
// ONLY A NEWER BODY IS AN UPDATE (kanban #2426, decided 2026-11-14 "the higher-timestamp rule, now"): the node's signature covers the body
// alone, so anyone could re-post a body the node once signed - its seat's old check, the bond's own creation body, an old step-out - as a
// newer update, and undo a step-out (or step a serving node out). An update counts only when its signed `timestamp` is strictly greater
// than every body of that node key before it in chain order: each of its bonds' creation bodies (at their heights) and every update that
// counted. A replay is never newer than what it copies, so it counts nowhere.
const tsOf = (a) => { try { return a && a.timestamp !== undefined && a.timestamp !== null ? BigInt(a.timestamp) : null; } catch { return null; } };
// `signedOwn` (kanban #2994): the outputs whose creation body the node signed (deriveCensus); a creation body outside it sets no timestamp -
// measured before, a stranger's unsigned body with timestamp 2^62 on a dust output to the node's key made every later signed update "not
// newer". Without it every creation body counts, as before.
// kanban #4063: the transactions of one block newestUpdates reads, in order (`position`: the index in the list) - an update payload's (its reading, kept only when it is an
// update) and a marker-paying transaction's committed bodies - exactly what the loop below read of each, without the per-call checks
export function updatesInBlock(transactions, network) {
  const out = [];
  transactions.forEach((raw, position) => {
    let tx;
    // kanban #5527: what is read here is kept per block (keptForBlock 'updates:'), so the parse of every transaction of the block is let go
    try { tx = raw instanceof Uint8Array ? parseTransaction(raw) : parseTransactionKept(raw); } catch { return; }
    const commitments = commitmentsOf(tx);
    if (!commitments.some((c) => readAdvertUpdatePayload(c))) {
      if (!paysBondMarker(tx, network)) return;
      const bodies = [], committed = committedIds(commitments), once = new Set();
      for (const item of witnessRunsOf(tx)) {
        let body, signature, advert, id;
        try { ({ body, signature } = splitSignedAdvert(item)); advert = decodeAdvert(body); id = advertId(advert); } catch { continue; }
        if (!committed(id)) continue;
        const same = `${id}:${signature}`; if (once.has(same)) continue; once.add(same);   // the same body signed the same says nothing twice (newestUpdates)
        bodies.push({ advert: { nodePubkey: advert.nodePubkey, bondVout: advert.bondVout, timestamp: advert.timestamp }, id, signature: signature.slice() });   // what newestUpdates reads of it
      }
      if (bodies.length) out.push({ position, raw, tx, update: false, bodies });
      return;
    }
    const read = readAdvertUpdate(tx, { network });
    if (read.ok) out.push({ position, raw, tx, update: true, read });
  });
  return out;
}

export function newestUpdates(view, entries, { atHeight, network = 'regtest', verify, seen = null, signedOwn = null } = {}) {
  const found = new Map();
  // NO LIST OF BONDS, NOTHING TO UPDATE: measured before, a missing list threw on entries.map.
  if (typeof verify !== 'function' || !view || !Array.isArray(view.blocks) || !Array.isArray(entries)) return found;
  const want = new Map(entries.map((e) => [`${Array.from(e.txid).join(',')}:${e.vout}`, e]));
  const nodeOf = (k) => Array.from(k).join(',');
  const events = [];   // { height, position, ts, node, key?, update?, seen? } - the bonds' own bodies at position -1
  // EVERY BODY THE NODE SIGNED, NOT ONLY THOSE ON ITS ELIGIBLE OUTPUTS (kanban #3179, #3184; refute of #3142): the node's newest timestamp
  // is the newest of every body of its key the view holds and the key signed - updates of an output that is spent, outside the census
  // window or never a bond, and creation bodies of its spent or no longer eligible bonds. Those are `seen` events: they raise the node's
  // newest timestamp and never count as an update or decide. Measured before: the node stepped out (ts 2000) and back in (ts 3000) on its
  // first output A, withdrew A after its lock and kept its added output B (ts 1500) - the 3000 left the view of this rule, and a replay of
  // the signed 2000 step-out, on a stranger's 330-sat bond to bondOutputKey(node) or as an update of B, counted as newer and stepped it out.
  // A replay is never newer than the body it copies, and that body is now always read.
  const nodes = new Set(entries.map((e) => e.pubkey || (e.advert && e.advert.nodePubkey)).filter((k) => k instanceof Uint8Array).map(nodeOf));
  const ownKeys = new Set(entries.map((e) => `${Array.from(e.txid).join(',')}:${e.vout}`));
  const signedBy = (signature, id, pk) => { try { return !!verify(signature, id, pk); } catch { return false; } };
  view.blocks.forEach((block, i) => {
    const height = view.firstHeight + i;
    if (height > atHeight) return;
    // WHAT EACH BLOCK CARRIES, READ ONCE PER BLOCK AND NETWORK (kanban #4063, measured 2026-12-02 on a live testnet4 seat's ~8,300-block
    // view: this loop parsed and hashed every transaction and decoded every bond body again for each census - 3.8 s of a 8.7 s derivation
    // on a test machine). Only the transactions this rule reads are kept: the ones carrying an update payload (their reading, when it is one),
    // and those paying the bond marker (their committed bodies). What follows - which node, which entry, whose signature - is per call.
    const carried = keptForBlock(block.transactions || [], `updates:${network}`, () => updatesInBlock(block.transactions || [], network));
    for (const c of carried) {
      const { raw, tx } = c;
      const position = positionIn(block, c.position);   // a partial block's kept position (partial-view.js)
      if (!c.update) {
        // a creation body of the node's key on an output that is not an entry here (kanban #3179, #3184): history only
        if (!nodes.size) continue;
        for (const { advert, id, signature } of c.bodies) {
          if (!(advert.nodePubkey instanceof Uint8Array) || !nodes.has(nodeOf(advert.nodePubkey))) continue;
          if (ownKeys.has(`${Array.from(tx.txid).join(',')}:${advert.bondVout}`)) continue;   // an entry's own body: its event below
          if (!signedBy(signature, id, advert.nodePubkey)) continue;
          events.push({ height, position, ts: tsOf(advert), node: nodeOf(advert.nodePubkey), seen: true });
        }
        continue;
      }
      const read = c.read;
      const key = `${Array.from(read.bondTxid).join(',')}:${read.bondVout}`;
      const e = want.get(key);
      if (!e || !sameUpdateBytes(read.nodePubkey, e.pubkey) || height < e.height) {
        // an update of an output that is not this node's entry here (kanban #3179, #3184): history only
        if (!nodes.has(nodeOf(read.nodePubkey)) || !signedBy(read.signature, read.advertId, read.nodePubkey)) continue;
        events.push({ height, position, ts: tsOf(read.advert), node: nodeOf(read.nodePubkey), seen: true });
        continue;
      }
      if (!signedBy(read.signature, read.advertId, read.nodePubkey)) continue;
      if (seen) seen(e, read, height);
      events.push({ height, position, ts: tsOf(read.advert), node: nodeOf(read.nodePubkey), key,
        update: { advert: read.advert, advertId: read.advertId, txid: read.txid, height, position, raw } });
    }
  });
  for (const e of entries) {
    const pk = e.pubkey || (e.advert && e.advert.nodePubkey);
    if (signedOwn && !signedOwn.has(`${Array.from(e.txid).join(',')}:${e.vout}`)) continue;
    if (pk && Number.isInteger(e.height)) events.push({ height: e.height, position: -1, ts: tsOf(e.advert), node: nodeOf(pk), own: `${Array.from(e.txid).join(',')}:${e.vout}` });
  }
  events.sort((a, b) => (a.height - b.height) || (a.position - b.position));
  const newest = new Map();   // node key -> the newest timestamp of its bodies so far
  // THE SAME RULE FOR A CREATION BODY THAT DECIDES (kanban #3142, refute of #2994): `found.freshOwn` is the set of outputs whose creation
  // body was strictly newer than every body of its node key in an EARLIER block (creation bodies and counted updates) - census.js
  // newestPerNode lets only those decide for the node's other outputs. Measured before: a stranger's 330-sat bond to bondOutputKey(victim)
  // whose creation body was a body the victim once signed (an old step-out, or its own creation body) verified, and so decided for every
  // output by height alone - the victim, back in since, was stepped out again, or a stepped-out victim was put back in. Creation bodies in
  // one block are each compared against the blocks before, so two of the node's own bonds in one block stand side by side as before.
  const freshOwn = new Set();
  const atBlockStart = new Map();   // node key -> its newest timestamp before this block (for the creation bodies at position -1)
  let blockHeight = null;
  for (const ev of events) {
    const had = newest.has(ev.node) ? newest.get(ev.node) : null;
    if (ev.height !== blockHeight) { blockHeight = ev.height; atBlockStart.clear(); }
    if (ev.seen) {   // kanban #3179, #3184: a signed body elsewhere raises the node's newest timestamp, nothing more
      if (!atBlockStart.has(ev.node)) atBlockStart.set(ev.node, had);
      if (ev.ts !== null && (had === null || ev.ts > had)) newest.set(ev.node, ev.ts);
      continue;
    }
    if (!ev.update) {
      if (!atBlockStart.has(ev.node)) atBlockStart.set(ev.node, had);
      const before = atBlockStart.get(ev.node);
      if (ev.ts !== null && (before === null || ev.ts > before)) freshOwn.add(ev.own);
      if (ev.ts !== null && (had === null || ev.ts > had)) newest.set(ev.node, ev.ts);
      continue;
    }
    if (ev.ts === null || (had !== null && ev.ts <= had)) continue;   // kanban #2426: not newer than a body before it - a replay
    newest.set(ev.node, ev.ts);
    found.set(ev.key, ev.update);
  }
  found.freshOwn = freshOwn;
  return found;
}
