// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE CLIENT BUILDS THE COMMITTEE ITSELF (spec 5A.6: "a client MUST NOT take a census, a committee or an
// endpoint on the word of any API"). Until this the page asked every node GET /committee and took the set when they
// agreed - so a set of colluding seats could name any committee and be dealt a player's stake.
//
// Here the client derives it from what it checks itself:
//   HEADERS   the chain it agreed from independent providers (directory.js agreedChain), from a compiled-in anchor;
//   CENSUS    every entry of the round's census as EVIDENCE a seat hands over (GET /census): its bond transaction proven
//             into one of those headers, the advertisement it commits to, the output rebuilt as the bond from the
//             network's arbitration set and a curve, its maturity, its floor - and, for a carried bond, its
//             re-affirmation and update, proved and signed by the bond's key. The verified set must hash to the round's
//             own census_root (censusRootOf, the seat's own function): an entry left out, added or altered is another
//             root, and the round is refused. Spentness at census_height is in that root.
//   BEACON    the first block whose median time is past committee_time, deep enough - off the same headers
//             (beaconFromChain), its hash the randomness (committeeSeedFromBeacon);
//   SORTITION selectCommittee over the verified entries, the function a seat's Roster.committeeFor runs.
// This package carries no curve and no signature scheme: `bond` brings the curve operations, `verify` BIP-340.
import { tableAnchorOf } from './known-game.js';
import { parseTransaction, commitmentsOf, witnessRunsOf } from './tx.js';
import { splitSignedAdvert, decodeAdvert, advertId } from './advert.js';
import { provesTransaction, recognizeBond, merkleRootFromProof } from './chain.js';
import { decodeAncestorAdvert } from './ancestor.js';
import { acceptAncestorEndpoint } from './ancestor-endpoint.js';
import { readAdvertUpdate } from './advert-update.js';
import { maturityStands } from './bond-script.js';
import { censusRootOf, sumsBonds, floorOnSums } from './census.js';
import { beaconFromChain, committeeSeedFromBeacon } from './beacon.js';
import { selectCommittee, drawCommittee, slotsForRole, drawAttestors } from './sortition.js';
import { networkOf } from './constants.js';
import { toHex, fromHex } from './hash.js';

const sameCC = (a, b) => a instanceof Uint8Array && b instanceof Uint8Array && a.length === b.length && a.every((x, i) => x === b[i]);
const bytesOfCC = (v) => (v instanceof Uint8Array ? v : typeof v === 'string' ? fromHex(v) : null);
// A BRANCH IS A LIST OR THE PROOF DOES NOT READ (kanban #2160, #2228, #2301): `(p.branch || []).map` threw a TypeError for a string branch
const proofOf = (p) => {
  if (!p) return null;
  if (p.branch !== undefined && p.branch !== null && !Array.isArray(p.branch)) throw new Error('its branch is not a list');
  return { transaction: bytesOfCC(p.transaction), branch: (p.branch || []).map(bytesOfCC), position: p.position | 0 };
};

// THE HEADERS BY THEIR MERKLE ROOT, once per header set: a proof's root is computed once and looked up, instead of
// re-deriving it against each of ~2,000 headers (measured on testnet4: 280 ms an entry, 2 s a census, before this)
const ROOTS = new WeakMap();
function rootsOf(headers) {
  let m = ROOTS.get(headers);
  if (!m) { m = new Map(); headers.forEach((h, i) => m.set(toHex(h.subarray(36, 68)), i)); ROOTS.set(headers, m); }
  return m;
}

/** The height of the agreed header that proves `txid` with this branch, or null. */
function provenAt(headers, firstHeight, txid, proof) {
  let root;
  try { root = merkleRootFromProof(txid, proof.branch, proof.position); } catch { return null; }
  const i = rootsOf(headers).get(toHex(root));
  return i === undefined || !provesTransaction(headers[i], txid, proof.branch, proof.position) ? null : firstHeight + i;
}

/** The Arena advertisement a bond transaction commits to, with its signature. */
function committedSigned(tx) {
  const commitments = commitmentsOf(tx).filter((c) => c.length === 32);
  for (const item of witnessRunsOf(tx)) {
    try {
      const { body, signature } = splitSignedAdvert(item);
      const advert = decodeAdvert(body);
      const id = advertId(advert);
      if (commitments.some((c) => sameCC(c, id))) return { advert, signature, id };
    } catch { /* not a signed body */ }
  }
  return null;
}

/**
 * ONE CENSUS ENTRY FROM ITS EVIDENCE, as RESOLVE and the update/re-affirmation steps of deriveCensus make it - or why not.
 * `item` is { transaction, branch, position, update?, reaffirm? } (hex or bytes), each proved into `headers`.
 */
// EVIDENCE THAT DOES NOT READ IS A REFUSED ENTRY, NEVER A THROW (kanban #2160, #2228, #2301): one seat's entry with odd-length hex or a branch
// that is not a list threw out of censusFromEvidence and clientCommittee, so the client never asked the honest seats and named nobody
export function entryFromEvidence(item, opts) {
  try { return readEntryFromEvidence(item, opts); }
  catch (e) { return { ok: false, why: `the evidence does not read: ${e && e.message ? e.message : String(e)}` }; }
}
function readEntryFromEvidence(item, { contract, headers, firstHeight, bond, verify }) {
  const network = networkOf(contract.networkId);
  if (!network) return { ok: false, why: 'that round names a network this client has no genesis for' };
  const b = proofOf(item);
  if (!b || !b.transaction) return { ok: false, why: 'no bond transaction' };
  let tx; try { tx = parseTransaction(b.transaction); } catch (e) { return { ok: false, why: `the bond is not a transaction: ${e.message}` }; }
  const height = provenAt(headers, firstHeight, tx.txid, b);
  if (height === null) return { ok: false, why: `bond ${toHex([...tx.txid].reverse()).slice(0, 16)} is not in any block of the agreed headers` };
  const sig = (s, m, k) => { try { return verify(s, m, k) === true; } catch { return false; } };

  let advert, id, ancestor = false, vout, bondSats, ownSignature = null;
  const r = proofOf(item.reaffirm);
  if (r && r.transaction) {
    // A CARRIED BOND (spec 0A.9): its ancestor body, its re-affirmation and its update, proved and signed by the bond's key
    // the three headers its proofs name, found by root - acceptAncestorEndpoint proves each into the chain it is handed
    const named = [height, (() => { try { return provenAt(headers, firstHeight, parseTransaction(r.transaction).txid, r); } catch { return null; } })(),
      (() => { const u0 = proofOf(item.update); try { return u0 && u0.transaction ? provenAt(headers, firstHeight, parseTransaction(u0.transaction).txid, u0) : null; } catch { return null; } })()]
      .filter((h) => h !== null).map((h) => headers[h - firstHeight]);
    const carried = acceptAncestorEndpoint({ chain: named, transaction: b.transaction, branch: b.branch, position: b.position,
      update: proofOf(item.update), reaffirm: r });
    if (!carried.ok) return { ok: false, why: carried.why };
    // the re-affirmation's signature, as the seat's census checks it (reaffirmedBonds); the update's below
    for (const c of carried.checks.filter((x) => /re-affirmation/.test(x.what)))
      if (!sig(c.signature, c.message, c.key)) return { ok: false, why: `${c.what} is not signed by the bond's key` };
    const rHeight = provenAt(headers, firstHeight, parseTransaction(r.transaction).txid, r);
    if (rHeight === null || rHeight < height || rHeight > contract.censusHeight)
      return { ok: false, why: 'its re-affirmation is not between the bond and the census height' };
    ancestor = true; vout = carried.bondVout;
    // the bond's own body, for its key and the resolve filters (the ancestor's layout)
    let body = null;
    for (const w of witnessRunsOf(tx)) { try { body = decodeAncestorAdvert(splitSignedAdvert(w).body); if (body.nodePubkey && sameCC(body.nodePubkey, carried.nodePubkey)) break; body = null; } catch { body = null; } }
    if (!body) return { ok: false, why: 'the carried bond\'s ancestor body does not read' };
    advert = body; id = new Uint8Array(32).fill(1);         // the ancestor's id is not a leaf field; it only marks "resolved"
  } else {
    // THE ADVERTISEMENT THE OUTPUT COMMITS TO. Its own signature is not asked, as a seat's census does not ask it
    // (BOND_UNCHECKED): the output key is rebuilt from the node key it names, so the body is bound to the money anyway.
    const c = committedSigned(tx);
    if (!c) return { ok: false, why: 'the bond carries no advertisement its output commits to' };
    advert = c.advert; id = c.id; vout = advert.bondVout; ownSignature = c.signature;
  }
  const seen = recognizeBond(tx, vout, advert, { network, bond, ...(ancestor ? { ancestor: true } : {}) });
  if (!seen.ok) return { ok: false, why: seen.why };
  bondSats = seen.valueSats;
  const matures = maturityStands(advert, height, network, { txid: tx.txid, vout }, contract.censusHeight);   // #3669
  if (!matures.ok) return { ok: false, why: matures.why };
  // RESOLVE's filters, on the body the bond committed to
  // FROM PROTOCOL 19 THE FLOOR IS THE NODE'S SUM (kanban #544), asked over the whole census below - as a seat's census asks it.
  // Asked per output here, a node's 32,000 top-up was refused where every seat counted it, and no paid round could be joined (#543).
  if (!sumsBonds(contract) && bondSats < contract.bondMinSats) return { ok: false, why: `that bond is ${bondSats} where this round's floor is ${contract.bondMinSats}` };
  // ROLES AND VERSION OFF THE NEWEST ADVERTISEMENT (2026.0.2): a bond whose update announces this round's
  // version counts - asked of its first advertisement, every node that announced version 2 by update was refused (the seats'
  // census had the same order, fixed in e8f039d8). The update, when there is one, is asked below.
  const updated = !!(proofOf(item.update) && proofOf(item.update).transaction);
  // FROM PROTOCOL 19 THE NODE'S NEWEST BODY DECIDES (kanban #4285): asked after every output of the node is read (censusFromEvidence)
  if (!sumsBonds(contract)) {
    if (!updated && !(advert.roles || []).length) return { ok: false, why: 'that advertisement declares no role' };
    if (!updated && !(advert.protocolVersions || []).includes(contract.protocolVersion)) return { ok: false, why: 'that advertisement does not speak this round\'s version' };
  }
  let entry = { txid: tx.txid, vout, pubkey: advert.nodePubkey, bondSats, height, roles: advert.roles, hostedGames: advert.hostedGames, advert, advertId: id,
    ...(ancestor ? { ancestor: true } : {}) };
  // kanban #4285: the own body as newestPerNode ranks it - its height, its timestamp, whether the node's key signed it
  entry.own = { height, ts: typeof advert.timestamp === 'bigint' ? advert.timestamp : null, advert, advertId: id, roles: advert.roles, hostedGames: advert.hostedGames,
    signed: !ancestor && ownSignature instanceof Uint8Array && sig(ownSignature, id, advert.nodePubkey) };

  // ITS NEWEST UPDATE (§5A.2), when the seat says there is one: proved, for this bond, by this bond's key, at or below the
  // census height. A seat handing an older one, or none, makes the root differ - so omission is caught there.
  const u = proofOf(item.update);
  if (u && u.transaction) {
    const read = readAdvertUpdate(u.transaction, { network });
    if (!read.ok) return { ok: false, why: read.why };
    const uHeight = provenAt(headers, firstHeight, read.txid, u);
    if (uHeight === null || uHeight < height || uHeight > contract.censusHeight) return { ok: false, why: 'its update is not between the bond and the census height' };
    // FROM PROTOCOL 19 THE NODE'S NEWEST UPDATE DECIDES FOR EACH OF ITS OUTPUTS (kanban #544, census.js newestPerNode): a seat hands
    // an output the update of another output of the same node - signed by this bond's key, so it is this node's (kanban #543)
    if (!sumsBonds(contract) && (!sameCC(read.bondTxid, tx.txid) || read.bondVout !== vout)) return { ok: false, why: 'its update names another bond' };
    if (!sameCC(read.nodePubkey, entry.pubkey) || !sig(read.signature, read.advertId, entry.pubkey)) return { ok: false, why: 'its update is not signed by the bond\'s key' };
    const roles = read.advert.roles || [];
    if (!sumsBonds(contract) && (!roles.length || !(read.advert.protocolVersions || []).includes(contract.protocolVersion)))
      return { ok: false, why: 'its newest update declares no role or not this round\'s version' };
    // each output keeps its own maturity and template (census.js ownMaturity)
    const advertNow = sumsBonds(contract) ? { ...read.advert, bondMaturityHeight: entry.advert.bondMaturityHeight, bondScriptTemplateVersion: entry.advert.bondScriptTemplateVersion } : read.advert;
    entry = { ...entry, advert: advertNow, advertId: read.advertId, roles, hostedGames: read.advert.hostedGames,
      upd: { height: uHeight, pos: Number.isInteger(u.position) ? u.position : 0, txid: read.txid, ts: typeof read.advert.timestamp === 'bigint' ? read.advert.timestamp : null,
        advert: read.advert, advertId: read.advertId, roles, hostedGames: read.advert.hostedGames } };
  }
  return { ok: true, entry };
}

/**
 * THE ROUND'S CENSUS, CHECKED BY THE CLIENT: every evidence item an entry, and the set's root the round's census_root.
 * Answers { ok, entries, root } or { ok: false, why, refused: [{ i, why }] }.
 */
/**
 * FROM PROTOCOL 19 THE NODE'S NEWEST ADVERTISEMENT, OVER ALL ITS OUTPUTS, DECIDES FOR EACH OF THEM (kanban #4285, audit #4138; census.js
 * newestPerNode, kanban #544): the seats let a node's newest body - an update, or another output's own newer body the node's key signed and
 * that is newer than every body of the node in an earlier block (#3142's freshOwn) - give every output of the node its roles, games and
 * version, each output keeping its own maturity. The client read each output on its own body, so a node that added a bond announcing a new
 * role set or protocol version made every client's root differ from the seats': no round of that census could be joined. Then the filters
 * the seats run after it: a role, this round's version, serving.
 */
function newestBodyDecides(entries, contract) {
  const hexOf = (x) => (x ? toHex(x) : '');
  const nodeOf = (e) => `${hexOf(e.pubkey)}|${String((e.own && e.own.advert && e.own.advert.operatorId) || '')}`;
  // freshness of each own body: strictly newer than every body of the node seen in an earlier block (own bodies and updates)
  const bodies = [];
  for (const e of entries) {
    if (e.own) bodies.push({ node: nodeOf(e), height: e.own.height, ts: e.own.ts });
    if (e.upd) bodies.push({ node: nodeOf(e), height: e.upd.height, ts: e.upd.ts });
  }
  const freshOf = (e) => {
    if (!e.own || e.own.ts === null) return false;
    return bodies.every((b) => b.node !== nodeOf(e) || b.height >= e.own.height || b.ts === null || e.own.ts > b.ts);
  };
  const best = new Map();
  for (const e of entries) {
    const c = e.upd ? { u: e.upd, height: e.upd.height, pos: e.upd.pos, tie: hexOf(e.upd.txid), signed: true }
      : { own: e, height: e.height, pos: -1, tie: hexOf(e.txid), signed: !!(e.own && e.own.signed) && freshOf(e) };
    const k = nodeOf(e), b = best.get(k);
    if (b && c.signed !== b.signed) { if (c.signed) best.set(k, c); continue; }
    if (!b || c.height > b.height || (c.height === b.height && (c.pos > b.pos || (c.pos === b.pos && c.tie > b.tie)))) best.set(k, c);
  }
  const ownMaturity = (advert, own) => (own ? { ...advert, bondMaturityHeight: own.bondMaturityHeight, bondScriptTemplateVersion: own.bondScriptTemplateVersion } : advert);
  const kept = [], out = [];
  for (const raw of entries) {
    let e = raw;
    const d = best.get(nodeOf(e));
    let body = e.upd ? { advert: e.upd.advert, roles: e.upd.roles } : { advert: e.own ? e.own.advert : e.advert, roles: e.roles };
    if (d && d.u && d.u !== e.upd) {
      e = { ...e, advert: ownMaturity(d.u.advert, e.own ? e.own.advert : e.advert), advertId: d.u.advertId, roles: d.u.roles, hostedGames: d.u.hostedGames };
      body = { advert: d.u.advert, roles: d.u.roles };
    } else if (d && d.own && d.own !== raw) {
      e = { ...e, advert: ownMaturity(d.own.own.advert, e.own ? e.own.advert : e.advert), advertId: d.own.own.advertId, roles: d.own.own.roles, hostedGames: d.own.own.hostedGames };
      body = { advert: d.own.own.advert, roles: d.own.own.roles };
    }
    const roles = body.roles || [], versions = (body.advert && body.advert.protocolVersions) || [];
    if (!roles.length) { out.push({ i: -1, why: 'the advertisement that decides that output declares no role' }); continue; }
    if (body.advert && body.advert.serving === false) { out.push({ i: -1, why: 'the advertisement that decides that output says serving = false' }); continue; }
    if (!versions.includes(contract.protocolVersion)) { out.push({ i: -1, why: 'the advertisement that decides that output does not speak this round\'s version' }); continue; }
    const { own: _o, upd: _u, ...clean } = e; void _o; void _u;
    kept.push(clean);
  }
  return { kept, out };
}

export function censusFromEvidence(evidence, { contract, headers, firstHeight, bond, verify }) {
  if (!Array.isArray(evidence) || !evidence.length) return { ok: false, why: 'no census evidence to check' };
  const entries = [], refused = [];
  evidence.forEach((item, i) => {
    const got = entryFromEvidence(item, { contract, headers, firstHeight, bond, verify });
    if (got.ok) entries.push(got.entry); else refused.push({ i, why: got.why });
  });
  if (sumsBonds(contract)) {
    const decided = newestBodyDecides(entries, contract);
    entries.splice(0, entries.length, ...decided.kept);
    refused.push(...decided.out);
    const f = floorOnSums(entries, contract);
    entries.splice(0, entries.length, ...f.kept);
    refused.push(...f.out.map((e) => ({ i: -1, why: e.why })));
  }
  let census;
  try { census = censusRootOf(entries, { censusHeight: contract.censusHeight, censusConfirmations: contract.censusConfirmations }); }
  catch (e) { return { ok: false, why: `that census cannot be committed: ${e.message}`, refused }; }
  if (!sameCC(census.root, contract.censusRoot))
    return { ok: false, why: `the census the seats handed over hashes to ${toHex(census.root).slice(0, 16)}, and this round names `
      + `${toHex(contract.censusRoot).slice(0, 16)}: an entry was left out, added or altered${refused.length ? ` (${refused.length} refused: ${refused[0].why})` : ''}`, refused };
  return { ok: true, entries: census.entries, root: census.root, refused };
}

/**
 * THE COMMITTEE, FROM THE CLIENT'S OWN CHECKS: the census above, the beacon off the same headers, and the sortition a seat
 * runs. `roles`: which committees to draw. Answers { ok, committees: { role: [pubkeys] }, beacon, census } or { ok: false, why }.
 */
export function committeeFromChain({ contract, roundId, headers, firstHeight, evidence, bond, verify, roles = ['game', 'settlement'], census: checked = null }) {
  // `census`: one this client already checked for this round's census_root (every round of a series shares it)
  const census = checked && sameCC(checked.root, contract.censusRoot) ? { ok: true, ...checked }
    : censusFromEvidence(evidence, { contract, headers, firstHeight, bond, verify });
  if (!census.ok) return census;
  const beacon = beaconFromChain(contract, { headers, firstHeight });
  if (!beacon.ok) return { ok: false, why: `no beacon: ${beacon.why}` };
  // A TABLE'S ROUNDS DRAW ON THE TABLE'S FIRST ROUND (pick (c), known-game.js tableAnchorOf), as the seats do
  const anchor = tableAnchorOf(contract);
  const seeded = committeeSeedFromBeacon(contract, { roundId: anchor ? anchor.anchorId : roundId, randomness: beacon.hash, height: beacon.height, timeMs: beacon.timeMs });
  if (!seeded.ok) return { ok: false, why: seeded.why };
  const committees = {};
  // THE DRAW (§5A.7 reserve seats): more than the seats, in score order - a seating certificate is checked
  // against it, and the committee is who that certificate seats; before one, the draw's first slots
  const drawn = {};
  for (const role of roles) {
    try { drawn[role] = drawCommittee({ entries: census.entries, contract, role, committeeSeed: seeded.seed }).map((e) => e.pubkey); }
    catch (e) { return { ok: false, why: `the ${role} committee cannot be drawn: ${e.message}` }; }
    committees[role] = drawn[role].slice(0, slotsForRole(contract, role));
  }
  // AND ITS DRAWN ATTESTORS (kanban #630): the 7 a drawn game's outcome is checked against - null where the census cannot hold the draw
  let attestors = null;
  try { attestors = drawAttestors({ entries: census.entries, contract, committeeSeed: seeded.seed }).map((e) => e.pubkey); } catch { attestors = null; }
  return { ok: true, committees, drawn, attestors, beacon: { height: beacon.height, hash: beacon.hash }, census: { root: census.root, entries: census.entries.length },
    checkedCensus: { root: census.root, entries: census.entries } };
}
