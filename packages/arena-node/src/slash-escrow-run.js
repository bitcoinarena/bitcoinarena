// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHAT A SLASH LEFT IN ESCROW IS SIGNED, CARRIED AND PAID ON (spec 5A.3B, RULED 2026-11-03, kanban #1085; built for #972 on the 2.0 line).
//
// A slash's table can leave money in its escrow: players owed with no carrier yet, or a reserves' part no federation had room for. The escrow output has the hold's release leaf
// (t of n of both panels, no wait) and its fallback leaf (slash_fallback_blocks, the census key); with no panels only the fallback leaf. Every seat checks its escrows every 6
// blocks. A spend is due when a carrier has published a signed peg-in for it (the players' part) or a federation has room for the reserves' part, read on the federation records
// in force at a height the spend names in its outputs[]: at or above the escrow's confirmation, at or below the tip when it is signed. Each signer builds the spend from what it
// reads itself at that height and signs only its own bytes:
//
//   A PANEL MEMBER builds at its own check height, serves its proposal and signature at GET /slash-release, reads the other members' proposals there, signs each one it rebuilds
//   byte for byte at the height it names, and sends one at t of each panel.
//   A HOLDER OF THE CENSUS KEY, once slash_fallback_blocks have passed since the escrow confirmed, files in a turn by a hash of the proof and its key, and asks the other holders
//   in two rounds of FROST (kind `escrow`); each signs only for its own outputs[] at the height asked.
//   A CARRIER publishes one CarrierPegIn per escrow outpoint and federation at POST /slash/<payout_table_id>/carriers, and once the spend is mined pays on what it carried.
//
// Who carries is the release's rule read again at the spend: panel A's members in score order for the panels' leaf, the census key's holders in descending shares (less the accused
// and the round's seats) for the fallback leaf, none above its own bond, a member that has left the census skipped. The fee is the start's own rate, off the reserves' part, and
// off each player's part pro rata to its loss only when there is no reserves' part (slash-release.js escrowSlices). Each players' output holds the table's carrier margin past
// its part, out of the reserves' share, and outputs[] says when there is no such share and the players bear it (kanban #1086).
import { schnorr } from './schnorr.js';
import { panelThreshold } from '../../arena-protocol/src/bond-script.js';
import { carrierEscrowPegInId } from '../../arena-protocol/src/census-key.js';
import { decodeSlashEscrowOutputs, decodeSlashPayoutTable, escrowTableSpend, slashEscrowOutputsId } from '../../arena-protocol/src/slash.js';
import { closingPaid, escrowSlices, escrowWitness, slashEscrowOutput, slashEscrowSpend } from '../../arena-protocol/src/slash-release.js';
import { serializeSpend, tapSighash } from '../../arena-protocol/src/bond-spend.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { gatherCensusSignature, signingGeneration } from './census-sign.js';
import { isStandardPegInScript } from './pegin-script.js';
import { createSlashKeep } from './slash-keep.js';
import { keptVerifierOf } from './verified.js';
import { CLOSINGS_PER_MEMBER, DEEP_BLOCKS, PROOF_IDS_READ, closingHeight, closingIn, createSlashHeld, holdsRest, ofHeldVersion, proofIdsIn } from './slash-held-run.js';

/** Every pass reads each signer's CarrierPegIns again, so an answer is kept. Not in the seat's shared cache: anyone can POST junk under a carrier's key, and here it pushes out slash answers only. */
const verifySig = keptVerifierOf((s, m, k) => schnorr.verify(s, m, k), 16384);
const display = (internalHex) => toHex(fromHex(internalHex).reverse());
const same = (a, b) => toHex(a) === toHex(b);
const ALREADY = /txn-same-nonwitness-data-in-mempool|already in (the )?(mempool|block ?chain)|txn-already-known|txn-already-in-mempool|already known/i;
/** "Every seat checks its escrows every 6 blocks" (#1085): a new spend is built once per such window, at its first height. */
export const ESCROW_CHECK_BLOCKS = 6;
/** The smallest closing there is: what an escrow must at least have the fee for. */
const NO_CLOSING = Object.freeze({ first: null, offence: new Uint8Array(32), proofs: [], proven: [], missing: [], entries: [] });
/**
 * What a door proposes for the escrow `inName`, each proposal read once and on its own: one that is none is left out, with nobody else's. `bytes` its outputs[], null for an older
 * closing, which a door names by its id alone; `sigs` [node, signature].
 */
function proposalsIn(said, inName) {
  const list = said && said.escrow && Array.isArray(said.escrow.proposals) ? said.escrow.proposals : [];
  return list.flatMap((p) => {
    try {
      if (p.escrow !== inName || !['release', 'fallback'].includes(p.path) || !Number.isInteger(p.loadHeight)) return [];
      const bytes = p.outputs === null ? null : fromHex(p.outputs), closing = bytes && decodeSlashEscrowOutputs(bytes).closing;
      const sigs = [p.own, ...(Array.isArray(p.signatures) ? p.signatures : [])].flatMap((x) => { try { return x ? [[String(x.node), fromHex(x.signature)]] : []; } catch { return []; } });
      return [{ path: p.path, outputsId: String(p.outputsId), loadHeight: p.loadHeight, bytes, named: closing ? closing.proofs.map(toHex) : null, sigs }];
    } catch { return []; }
  });
}
const outpointOf = (s) => { const [txid, vout] = String(s).split(':'); return { txid: fromHex(txid).reverse(), vout: Number(vout) }; };
/** The spend of `inName` a door read on the chain, with the block it says holds it. One a door: each may cost this seat the reading of a block. */
const spendsIn = (said, inName) => (said && said.escrow && Array.isArray(said.escrow.spends) ? said.escrow.spends : [])
  .flatMap((s) => { try { return s.escrow === inName && ['release', 'fallback'].includes(s.path) ? [{ path: s.path, bytes: fromHex(s.outputs), height: s.height }] : []; } catch { return []; } }).slice(0, 1);
const nameOf = (txidDisplay, vout) => `${txidDisplay}:${vout}`;
const NO_MANIFEST = 'this seat could not fetch that round\'s game manifest, and its committee is drawn by it: asked again at the next pass';

/**
 * Made by slash-release-run.js with its own reads: `confirmedOf(start)` the release or fallback that confirmed, `peers()` the census' keys, `askPeers(name, start, read)` the first of them whose door gives `read` something, `fallbackRank`, and the run's deps.
 */
export function createSlashEscrow({ asker = null, secret, me, clocks, db, tweakPoint, tipHeight, entriesAtTip, txOut, rawTx = async () => null, spenderOf = null, fetchProof, judge, panelsOf, seatsOf, holdersOf, heldKey, thresholdOf,
  signer, urlOf, fetchFn, send, portFor, scriptOf, federationsAt, retired, now, stepMs, log, confirmedOf, peers, fallbackRank, getJson, askPeers, payOn,
  generationAt = () => null, startedAtTip, lacksStart = () => null, chainTimeAt = null, lossesOn = async () => ({ ok: false, why: 'this seat reads no losses' }), roundRules = () => ({ committee: [] }), ownProofs = async () => [] }) {
  db.exec(`CREATE TABLE IF NOT EXISTS slash_escrow_chain (table_id TEXT NOT NULL, seq INTEGER NOT NULL, start TEXT NOT NULL, escrow_in TEXT NOT NULL, value INTEGER NOT NULL, path TEXT NOT NULL,
      outputs BLOB NOT NULL, txid TEXT NOT NULL, PRIMARY KEY (table_id, seq));
    CREATE TABLE IF NOT EXISTS slash_escrow_props (escrow TEXT NOT NULL, outputs_id TEXT NOT NULL, table_id TEXT NOT NULL, start TEXT NOT NULL, path TEXT NOT NULL, load_height INTEGER NOT NULL,
      outputs BLOB NOT NULL, txid TEXT NOT NULL, signature BLOB, sent TEXT, made_ms INTEGER NOT NULL, PRIMARY KEY (escrow, outputs_id));
    CREATE TABLE IF NOT EXISTS slash_escrow_sigs (escrow TEXT NOT NULL, outputs_id TEXT NOT NULL, node TEXT NOT NULL, signature BLOB NOT NULL, PRIMARY KEY (escrow, outputs_id, node));
    CREATE TABLE IF NOT EXISTS slash_carrier_pegins (table_id TEXT NOT NULL, escrow TEXT NOT NULL, federation TEXT NOT NULL, node TEXT NOT NULL, script BLOB NOT NULL, signature BLOB NOT NULL,
      PRIMARY KEY (table_id, escrow, federation, node))`);
  // HOW DEEP A SPEND IS, AND WHETHER THIS SEAT GAVE A SHARE OVER ONE (kanban #6134): a closing is read 6 blocks deep, and one signed before binds the next
  for (const [table, col] of [['slash_escrow_chain', 'height INTEGER'], ['slash_escrow_props', 'given INTEGER']]) { try { db.exec(`ALTER TABLE ${table} ADD COLUMN ${col}`); } catch { /* there already */ } }

  // ---- WHAT AN ESCROW IS: the confirmed table's escrow output, rebuilt from the start, the round's panels and the census key ----
  const contexts = new Map();                     // start -> the escrow's context, once its release or fallback confirmed
  const deepContexts = new Set();                 // those whose table is 6 blocks deep: until then a reorg may put another in its place
  // A TABLE'S LATER ROUND IS DRAWN BY ITS GAME'S MANIFEST (kanban #7759, proof-judge.js ready): held before the panels or the seats of a round are drawn
  const unfetched = new Set();                    // the starts that was said of
  async function drawable(start, contract) {
    if (!judge.ready || await judge.ready(contract)) { unfetched.delete(start); return true; }
    if (!unfetched.has(start)) { unfetched.add(start); log(`[slash] the escrow of ${start.slice(0, 16)}: ${NO_MANIFEST}`); }
    return false;
  }
  async function contextOf(start) {
    const h = db.prepare('SELECT * FROM slash_holds WHERE start = ?').get(start);
    if (!h) { contexts.delete(start); deepContexts.delete(start); return null; }
    if (deepContexts.has(start)) { const ctx = contexts.get(start); return ctx && Object.assign(ctx, { h }); }   // a reorg may have moved the start since (slash-starts.js)
    if (!h.census_key || h.rate === null || h.rate === undefined) return null;
    const conf = await confirmedOf(start), had = contexts.get(start);
    if (had && !(conf && conf.txid === had.conf.txid)) contexts.delete(start);
    if (!conf) return null;
    const keep = (ctx) => { contexts.set(start, ctx); if (conf.deep) deepContexts.add(start); return ctx; };
    if (contexts.get(start)) return keep(Object.assign(had, { conf, h }));
    const at = conf.table.outputs.findIndex((o) => o.pays === 'escrow');
    if (at < 0) return keep(null);
    const bytes = await fetchProof(fromHex(h.proof_id));
    const read = bytes ? judge.read(bytes) : null;
    if (!read || !read.ok) return null;
    // A SLASH WITH NO ROUND: its escrow pays a liquidation's claims (liquidation-escrow-run.js), not a round's entries
    if (!read.roundId) return keep(null);
    if (!(await drawable(start, read.contract))) return null;
    const censusKey = fromHex(h.census_key);
    const panels = panelsOf(read.contract, read.roundId);
    const escrowOut = conf.table.outputs[at];
    const withPanels = panels && panels.ok && panels.panelA.length ? slashEscrowOutput({ panelA: panels.panelA, panelB: panels.panelB, censusKey, fallbackBlocks: clocks.fallbackBlocks }, { tweakPoint }) : null;
    const bare = slashEscrowOutput({ censusKey, fallbackBlocks: clocks.fallbackBlocks }, { tweakPoint });
    const output = withPanels && same(withPanels.script, escrowOut.script) ? withPanels : same(bare.script, escrowOut.script) ? bare : null;
    if (!output) { log(`[slash] the escrow of ${start.slice(0, 16)} is under a script this seat cannot rebuild`); return null; }
    return keep({ start, h, conf, table: conf.table, tableId: conf.tableId, output, panels: output.panels ? panels : null, contract: read.contract, roundId: read.roundId, censusKey,
      proofId: fromHex(h.proof_id), rate: BigInt(h.rate), first: { txid: conf.txid, vout: at + 1, value: escrowOut.value }, playersFed: toHex(read.contract.federationId) });
  }
  const startOfTable = (tableId) => { for (const [s, c] of contexts) if (c && c.tableId === String(tableId).toLowerCase()) return s; return null; };

  // ---- THE ESCROW'S SPENDS ON THE CHAIN, IN ORDER ----
  const chainOf = (tableId) => db.prepare('SELECT * FROM slash_escrow_chain WHERE table_id = ? ORDER BY seq').all(tableId);
  const spendsOf = (rows) => rows.map((r) => { const d = decodeSlashEscrowOutputs(new Uint8Array(r.outputs)); return { value: BigInt(r.value), outputs: d.outputs, marginMsat: d.marginMsat, marginOff: d.marginOff, closing: d.closing ?? null }; });

  /** The transaction an escrow spend's outputs[] make, by `path` from the escrow `inName` of `value`: what every signer rebuilds, and what the txid checks. */
  async function txOfOutputs(ctx, inName, value, path, bytes) {
    let o, close; try { o = decodeSlashEscrowOutputs(bytes); } catch { return null; }
    if (toHex(o.tableId) !== ctx.tableId || o.version !== ctx.table.version) return null;
    try { close = o.closing && await held.closeOf(ctx.h.height); } catch { return null; }
    const payees = o.outputs.filter((x) => x.pays !== 'escrow');
    const fee = value - o.outputs.reduce((a, x) => a + x.value, 0n);
    if (fee < 0n) return null;
    const built = escrowTableSpend({ escrow: { ...outpointOf(inName), value, script: ctx.output.script }, tableId: o.tableId, loadHeight: o.loadHeight, marginMsat: o.marginMsat, marginOff: o.marginOff, payees, feeSats: fee,
      sequence: path === 'release' ? 0xfffffffd : clocks.fallbackBlocks, version: o.version, closing: o.closing, lockTime: close ? close.sec - 1 : 0 });
    if (!built.ok) return null;
    return { ...built, txid: display(toHex(parseTransaction(serializeSpend({ ...built.tx, witnesses: [[new Uint8Array(64)]] })).txid)), decoded: o };
  }

  /**
   * The first of `cands` that the chain holds as a spend of the escrow `inName`: its txid has a confirmed output, or, once all of them are spent, the block a door names for it spent that
   * escrow by that txid. Whoever comes long after a closing sees none of its outputs any more: the carriers have moved them on.
   */
  async function onChain(ctx, inName, value, cands) {
    const tip = await tipHeight(), [txid, vout] = inName.split(':'), spentBy = new Map();   // height -> the txid that spent it there
    for (const c of cands) {
      const t = await txOfOutputs(ctx, inName, value, c.path, c.bytes);
      if (!t) continue;
      const found = (height) => ({ path: c.path, bytes: c.bytes, txid: t.txid, decoded: t.decoded, height });
      for (let i = 1; i < t.tx.outputs.length; i++) {
        const got = await txOut(t.txid, i).catch(() => null);
        if (got && got.confirmations > 0) return found(tip - got.confirmations + 1);
      }
      if (typeof spenderOf !== 'function' || !Number.isInteger(c.height) || c.height < 0 || c.height > tip) continue;
      if (!spentBy.has(c.height)) spentBy.set(c.height, ((await spenderOf(txid, Number(vout), c.height, c.height).catch(() => null)) || {}).txid);
      if (spentBy.get(c.height) === t.txid) return found(c.height);
    }
    return null;
  }
  const askedWide = new Map();                    // an escrow -> the tip at which seats that sign nothing of it were last asked
  /** A spend of the escrow `inName` the chain holds: one of this seat's own proposals, or one a signer serves. `wide`: else one that any other seat has kept, asked once a block; its signers may be long gone. */
  async function findSpend(ctx, inName, value, { wide = false } = {}) {
    const cands = db.prepare('SELECT path, outputs FROM slash_escrow_props WHERE escrow = ?').all(inName).map((r) => ({ path: r.path, bytes: new Uint8Array(r.outputs) }));
    for (const k of signersOf(ctx).filter((x) => x !== me)) {
      try { const s = await getJson(`${urlOf(k)}/slash-release?start=${ctx.start}`); cands.push(...spendsIn(s, inName), ...proposalsIn(s, inName).filter((p) => p.bytes)); } catch { /* the next */ }
    }
    const found = await onChain(ctx, inName, value, cands), tip = await tipHeight();
    if (found || !wide || askedWide.get(inName) === tip) return found;
    askedWide.set(inName, tip);
    return askPeers(`escrow:${inName}`, ctx.start, (s) => onChain(ctx, inName, value, spendsIn(s, inName)));
  }

  /**
   * kanban #4646: whether the chain still holds a kept spend. Dropped only on proof: its escrow output is unspent again, or another spend of it has a confirmed output. One of its
   * own outputs confirmed, or a spent escrow output with no other spend seen, keeps it.
   */
  const settled = new Set();
  async function stillHeld(ctx, row) {
    if (settled.has(row.txid)) return true;
    const n = decodeSlashEscrowOutputs(new Uint8Array(row.outputs)).outputs.length;
    for (let i = 1; i <= n; i++) {
      const o = await txOut(row.txid, i).catch(() => null);
      if (!o || !(o.confirmations > 0)) continue;
      if (o.confirmations >= 100) settled.add(row.txid);
      const height = await tipHeight() - o.confirmations + 1;
      if (row.height !== height) db.prepare('UPDATE slash_escrow_chain SET height = ? WHERE table_id = ? AND seq = ?').run(height, ctx.tableId, row.seq);   // mined again after a reorg
      return true;
    }
    const [t, v] = String(row.escrow_in).split(':');
    const e = await txOut(t, Number(v)).catch(() => null);
    if (e && e.confirmations > 0) return false;
    const other = await findSpend(ctx, row.escrow_in, BigInt(row.value)).catch(() => null);
    // ALL IT PAID HAS MOVED ON, and the block a door names still holds it, 100 deep: no pass reads that block for it again
    if (other && other.txid === row.txid && await tipHeight() - other.height + 1 >= 100) settled.add(row.txid);
    return !(other && other.txid !== row.txid);
  }

  /**
   * WHERE THE ESCROW STANDS: its spends on the chain (kept once found) and the output it is now, with its confirmation height; `done` when a spend left nothing in it, `wait` when
   * this seat cannot see it confirmed yet.
   */
  async function walk(ctx) {
    const tip = await tipHeight();
    let rows = chainOf(ctx.tableId);
    let cur = ctx.first;
    for (let k = 0; k < 16 && rows.length; k++) {   // kanban #4646: a kept spend a reorg took back for another spend of the same escrow is dropped, as in liquidation-escrow-run.js
      const last = rows[rows.length - 1];
      if (await stillHeld(ctx, last)) { rows = chainOf(ctx.tableId); break; }
      db.prepare('DELETE FROM slash_escrow_chain WHERE table_id = ? AND seq >= ?').run(ctx.tableId, last.seq);
      log(`[slash-escrow] the chain no longer holds the escrow spend ${last.seq} of ${ctx.start.slice(0, 16)}: read again from there`);
      rows = chainOf(ctx.tableId);
    }
    if (rows.length) {
      const last = rows[rows.length - 1], o = decodeSlashEscrowOutputs(new Uint8Array(last.outputs)).outputs;
      const back = o.findIndex((x) => x.pays === 'escrow');
      if (back < 0) return { done: true, rows };
      cur = { txid: last.txid, vout: back + 1, value: o[back].value };
    }
    for (let step = 0; step < 16; step++) {
      const inName = nameOf(cur.txid, cur.vout);
      const got = await txOut(cur.txid, cur.vout).catch(() => null);
      if (got && got.confirmations > 0) return { rows, cur: { ...cur, name: inName, confHeight: tip - got.confirmations + 1 } };
      const next = await findSpend(ctx, inName, cur.value, { wide: true });
      if (!next) return { rows, wait: `the escrow ${inName.slice(0, 16)} is not confirmed here and no spend of it is known` };
      db.prepare('INSERT OR IGNORE INTO slash_escrow_chain (table_id, seq, start, escrow_in, value, path, outputs, txid, height) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(ctx.tableId, rows.length, ctx.start, inName, Number(cur.value), next.path, next.bytes, next.txid, next.height);
      rows = chainOf(ctx.tableId);
      const back = next.decoded.outputs.findIndex((x) => x.pays === 'escrow');
      if (back < 0) return { done: true, rows };
      cur = { txid: next.txid, vout: back + 1, value: next.decoded.outputs[back].value };
    }
    return { rows, wait: 'more escrow spends than one pass reads' };
  }

  // ---- WHO SIGNS AND WHO CARRIES ----
  // THE CENSUS KEY'S HOLDERS, SHARES AND THRESHOLD ARE THOSE OF ONE GENERATION (kanban #6134): in version 2 the one at the height the spend names, since an escrow outlasts reshares
  // and the shares of two generations add up to nothing. Version 1 reads its holders at the start's height, and the newest shares and threshold.
  const generationOf = (ctx, height) => (ofHeldVersion(ctx.table) ? generationAt(toHex(ctx.censusKey), height) : null);
  const thresholdFor = (ctx, height) => thresholdOf(toHex(ctx.censusKey), ...(ofHeldVersion(ctx.table) ? [height] : []));
  const holdersCache = new Map();                 // start -> generation -> its holders
  async function holdersFor(ctx, height) {
    const g = generationOf(ctx, height), name = g ? `${g.epoch}:${g.height}` : '', known = holdersCache.get(ctx.start) || new Map();
    if (!known.has(name)) holdersCache.set(ctx.start, known.set(name, (await holdersOf(toHex(ctx.censusKey), ofHeldVersion(ctx.table) ? height : ctx.h.height)) || []));
    return known.get(name);
  }
  /** The holders of every generation this seat has read for an escrow: one that left may still have what a closing needs. */
  const holdersRead = (ctx) => [...(holdersCache.get(ctx.start) || new Map()).values()].flat();
  /** Whom a seat asks about an escrow: both panels, and the census key's holders. */
  function signersOf(ctx) {
    const keys = new Set(ctx.panels ? [...ctx.panels.panelA, ...ctx.panels.panelB].map(toHex) : []);
    for (const h of holdersRead(ctx)) keys.add(h.key);
    return [...keys];
  }
  const neverCarries = async (ctx) => {
    if (!(await drawable(ctx.start, ctx.contract))) throw new Error(NO_MANIFEST);
    return new Set([ctx.h.node, ...(await seatsOf(ctx.contract, ctx.roundId))]);
  };
  /** The keys that may carry a spend that names `loadHeight` by `path`, in carrying order: panel A in score order, or the holders in descending shares less the accused and the round's seats. */
  async function carrierKeys(ctx, path, loadHeight) {
    if (path === 'release') return ctx.panels.panelA.map(toHex);
    const excluded = await neverCarries(ctx);
    return [...await holdersFor(ctx, loadHeight)].sort((a, b) => b.shares - a.shares || (a.key < b.key ? -1 : 1)).map((x) => x.key).filter((k) => !excluded.has(k));
  }
  /** Every key that may carry this escrow at all: what a CarrierPegIn is held to before a seat keeps it. */
  async function anyCarrier(ctx) {
    await holdersFor(ctx, await tipHeight());
    const keys = new Set(ctx.panels ? ctx.panels.panelA.map(toHex) : []), excluded = await neverCarries(ctx);
    for (const h of holdersRead(ctx)) if (!excluded.has(h.key)) keys.add(h.key);
    return keys;
  }

  /** The carriers of a spend by `path` of the escrow `inName`: each published peg-in, in carrying order, its bond at the tip; a key out of the census skipped. */
  async function carriersFor(ctx, path, inName, loadHeight) {
    const entries = (await entriesAtTip()) || [];
    const bonds = new Map();
    for (const e of entries) bonds.set(toHex(e.pubkey), (bonds.get(toHex(e.pubkey)) || 0n) + BigInt(e.bondSats));
    const rows = db.prepare('SELECT * FROM slash_carrier_pegins WHERE table_id = ? AND escrow = ?').all(ctx.tableId, inName);
    const out = [];
    for (const k of await carrierKeys(ctx, path, loadHeight)) {
      if (!bonds.has(k)) continue;
      const mine = rows.filter((r) => r.node === k && isStandardPegInScript(new Uint8Array(r.script)))   // kanban #4580: a row kept before the check
       .sort((a, b) => (a.federation === ctx.playersFed ? -1 : b.federation === ctx.playersFed ? 1 : a.federation < b.federation ? -1 : 1));
      for (const r of mine) out.push({ key: k, federation: r.federation, script: new Uint8Array(r.script), bondSats: bonds.get(k) });
    }
    return out;
  }

  // ---- CarrierPegIn: made, taken, handed on ----
  const pegInRecord = (r) => ({ node: r.node, tableId: r.table_id, escrow: r.escrow, federation: r.federation, script: toHex(new Uint8Array(r.script)), signature: toHex(new Uint8Array(r.signature)) });
  /**
   * POST /slash/<payout_table_id>/carriers: a CarrierPegIn { node, tableId, escrow "txid:vout", federation, script, signature }, checked against the carrier rule before it is
   * kept: its node key's signature, a table this seat holds confirmed, an escrow outpoint of that table, and a node that may carry it. A new one is handed on to the escrow's signers.
   */
  async function takeCarrierPegIn(tableId, rec) {
    const tid = String(tableId).toLowerCase();
    const start = startOfTable(tid);
    if (!start) return { ok: false, status: 503, why: 'this seat has not read a confirmed table with that id' };
    const ctx = contexts.get(start);
    if (!rec || String(rec.tableId || tid).toLowerCase() !== tid) return { ok: false, status: 400, why: 'a CarrierPegIn names its table' };
    let script, signature, fid, at;
    try { script = fromHex(String(rec.script)); signature = fromHex(String(rec.signature)); fid = String(rec.federation).toLowerCase(); at = outpointOf(rec.escrow); if (fromHex(fid).length !== 32 || at.txid.length !== 32 || !Number.isInteger(at.vout)) throw new Error('bad'); }
    catch { return { ok: false, status: 400, why: 'a CarrierPegIn is { node, tableId, escrow, federation, script, signature }' }; }
    // kanban #4580: a script bitcoind does not relay would be an output of every seat's spend and stop it for good - refused at the door
    if (!isStandardPegInScript(script)) return { ok: false, status: 400, why: 'a CarrierPegIn script is a standard output (P2TR, P2WSH, P2WPKH, P2SH, P2PKH)' };
    const name = String(rec.escrow).toLowerCase();
    const known = name === nameOf(ctx.first.txid, ctx.first.vout) || chainOf(tid).some((r) => { const o = decodeSlashEscrowOutputs(new Uint8Array(r.outputs)).outputs; const b = o.findIndex((x) => x.pays === 'escrow'); return b >= 0 && nameOf(r.txid, b + 1) === name; });
    if (!known) return { ok: false, status: 409, why: 'that is no escrow outpoint of this table here' };
    if (!(await drawable(start, ctx.contract))) return { ok: false, status: 503, why: NO_MANIFEST };
    if (!(await anyCarrier(ctx)).has(String(rec.node))) return { ok: false, status: 409, why: 'that node carries no part of this escrow by the carrier rule' };
    if (!verifySig(signature, carrierEscrowPegInId({ tableId: fromHex(tid), outpoint: at, federationId: fromHex(fid), script }), fromHex(String(rec.node)))) return { ok: false, status: 409, why: 'that CarrierPegIn is not signed by its node' };
    const had = db.prepare('SELECT 1 FROM slash_carrier_pegins WHERE table_id = ? AND escrow = ? AND federation = ? AND node = ?').get(tid, name, fid, String(rec.node));
    if (had) return { ok: true, kept: false };
    db.prepare('INSERT INTO slash_carrier_pegins (table_id, escrow, federation, node, script, signature) VALUES (?, ?, ?, ?, ?, ?)').run(tid, name, fid, String(rec.node), script, signature);
    handOn(ctx, { node: String(rec.node), tableId: tid, escrow: name, federation: fid, script: toHex(script), signature: toHex(signature) });
    return { ok: true, kept: true };
  }
  function handOn(ctx, rec) {
    for (const k of signersOf(ctx)) {
      if (k === me || k === rec.node || !urlOf(k)) continue;
      fetchFn(`${urlOf(k)}/slash/${ctx.tableId}/carriers`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(rec), signal: AbortSignal.timeout(20000) }).catch(() => {});
    }
  }
  const servedCarriers = (tableId) => ({ tableId: String(tableId).toLowerCase(), carriers: db.prepare('SELECT * FROM slash_carrier_pegins WHERE table_id = ?').all(String(tableId).toLowerCase()).map(pegInRecord) });

  /** THIS NODE AS A CARRIER: one peg-in per escrow outpoint and federation, made once by its own client and signed by its node key, kept here and handed to the signers. */
  async function ownEscrowPegIn(ctx, inName, fid) {
    const start = `escrow:${inName}`;
    let row = db.prepare('SELECT address, script FROM slash_pegins WHERE start = ? AND federation = ? AND use = ?').get(start, fid, 'escrow');
    if (!row) {
      const port = await portFor(fid);
      if (!port || typeof port.peginAddress !== 'function') return null;
      const address = await port.peginAddress();
      db.prepare('INSERT OR IGNORE INTO slash_pegins (start, federation, use, address, script) VALUES (?, ?, ?, ?, ?)').run(start, fid, 'escrow', address, scriptOf(address));
      row = db.prepare('SELECT address, script FROM slash_pegins WHERE start = ? AND federation = ? AND use = ?').get(start, fid, 'escrow');
    }
    const script = new Uint8Array(row.script);
    const signature = schnorr.sign(carrierEscrowPegInId({ tableId: fromHex(ctx.tableId), outpoint: outpointOf(inName), federationId: fromHex(fid), script }), secret);
    return { node: me, tableId: ctx.tableId, escrow: inName, federation: fid, script: toHex(script), signature: toHex(signature) };
  }
  const published = new Set();
  async function publish(ctx, cur) {
    const view = (await federationsAt(cur.confHeight)) || [];
    // a federation whose reserve key this seat has not read yet (reservePending, kanban #1129) gets its peg-in too: the spend waits for the key, not for a carrier after it
    const fids = [...new Set([ctx.playersFed, ...view.filter((f) => f && f.status === 'OPEN' && (f.reserveKey || f.reservePending)).map((f) => String(f.federation).toLowerCase())])];
    for (const fid of fids) {
      const name = `${cur.name}:${fid}`;
      if (published.has(name)) continue;
      let rec; try { rec = await ownEscrowPegIn(ctx, cur.name, fid); } catch (e) { log(`[slash] no escrow peg-in into ${fid.slice(0, 16)}: ${e.message}`); continue; }
      if (!rec) continue;
      published.add(name);
      await takeCarrierPegIn(ctx.tableId, rec);
    }
  }
  /** What the other signers hold, read at their doors: what a POST missed still arrives. */
  async function pull(ctx) {
    for (const k of signersOf(ctx)) {
      if (k === me || !urlOf(k)) continue;
      let got; try { got = await getJson(`${urlOf(k)}/slash/${ctx.tableId}/carriers`); } catch { continue; }
      for (const rec of got && Array.isArray(got.carriers) ? got.carriers : []) await takeCarrierPegIn(ctx.tableId, rec);
    }
  }

  // ---- THE HELD PART AND ITS CLOSING (kanban #6134) ----
  const spendInputs = (ctx, w, path) => ({ path, escrow: { ...outpointOf(w.cur.name), value: w.cur.value }, output: ctx.output, table: ctx.table, tableId: fromHex(ctx.tableId), spends: spendsOf(w.rows),
    playersFederation: ctx.playersFed, retired, rate: ctx.rate, panels: ctx.panels, fallbackBlocks: clocks.fallbackBlocks });
  /** What is left in an escrow cannot pay the smallest closing: it stays there, and blocks no other bond of the round. */
  const cannotClose = (ctx, w) => slashEscrowSpend({ ...spendInputs(ctx, w, ctx.panels ? 'release' : 'fallback'), loadHeight: 0, closing: NO_CLOSING }).spent === true;
  const held = createSlashHeld({ me, clocks, db, tipHeight, chainTimeAt, entriesAtTip, txOut, rawTx, spenderOf, fetchProof, judge, confirmedOf, contextOf, walk, spendsOf, signersOf, cannotClose, urlOf, fetchFn, getJson,
    startedAtTip, lacksStart, lossesOn, roundRules, ownProofs, log });
  /** Its turn to close, for an escrow that holds a part and has no closing yet; null where there is none to build. */
  const turnOf = async (ctx, w) => (holdsRest(ctx.table) && !closingRow(w.rows) ? held.mayClose(ctx) : null);
  const closingRow = (rows) => rows.find((r) => closingIn(new Uint8Array(r.outputs)));
  /** How far the escrow of a confirmed table is, 6 blocks deep: `closing` it is there; `closed` it is, or none is due; `emptied` nothing is left, or less than a spend's fee. Null: not read here. */
  async function escrowLeft(start, tip) {
    const ctx = await contextOf(start), w = ctx && await walk(ctx);
    if (!w) return null;
    const deep = (row) => !!row && Number.isInteger(row.height) && tip - row.height + 1 >= DEEP_BLOCKS;
    const closing = deep(closingRow(w.rows)), closed = !holdsRest(ctx.table) || closing;
    return { closing, closed, emptied: w.done ? deep(w.rows[w.rows.length - 1]) : closed && !!w.cur && holdsRest(ctx.table) && cannotClose(ctx, { ...w, rows: [] }) };
  }
  const keep = createSlashKeep({ db, secAt: held.secAt, readSpender: held.readSpender, holdLeft: held.holdLeft, escrowLeft, log });
  const closesAt = (turn, w) => closingHeight(turn.close, w.cur.confHeight);

  // ---- BUILDING, AT A NAMED HEIGHT ----
  /**
   * This seat's escrow spend by `path` at `loadHeight`, from its own records at that height and the peg-ins it holds. `closing` { turn, proofIds, from, atDoor } makes it the closing, `atDoor` where another seat asks for it, over the
   * proofs a proposal names or, with none named, over every one this seat holds (slash-held-run.js closingOf).
   */
  async function buildAt(ctx, w, path, loadHeight, closing = null) {
    const federations = (await federationsAt(loadHeight)) || [];
    // A RESERVE KEY THIS SEAT HAS NOT READ YET IS NOT "NO RESERVE KEY" (kanban #1129, as the release's table, slash-release-run.js build): a federation whose guardian
    // seats stand has a key; built without it, this seat's outputs[] place no reserves' part there and no signer that read the key builds those bytes. It waits, by name.
    // NO CAP HERE (#1130 caps the hold's release and fallback, which race the owner's return leaf): the escrow has no return leaf, so a wait loses nothing
    const gone = new Set((retired || []).map((x) => String(x).toLowerCase()));
    const unread = federations.filter((f) => f && f.status === 'OPEN' && !f.reserveKey && f.reservePending && !gone.has(String(f.federation).toLowerCase()) && BigInt(f.exposureCapSats || 0) > 0n);
    if (unread.length) return { ok: false, why: `the reserve key of federation ${unread.map((f) => String(f.federation).slice(0, 16)).join(', ')} is not read here yet: no escrow spend is built without its reserves' part`, wait: true };
    const inputs = { ...spendInputs(ctx, w, path), loadHeight, carriers: await carriersFor(ctx, path, w.cur.name, loadHeight), federations };
    if (!closing) return slashEscrowSpend(inputs);
    const c = await held.closingOf(ctx, closing.turn, closing.proofIds, closing.from, closing.atDoor === true);
    if (!c.ok) return c;
    const b = slashEscrowSpend({ ...inputs, closing: c.closing, lockTime: c.lockTime });
    // SO LITTLE LEFT THAT THE OUTPUTS ARE WHAT IT CANNOT PAY: it closes back into itself
    return b.spent ? slashEscrowSpend({ ...inputs, carriers: [], closing: c.closing, lockTime: c.lockTime }) : b;
  }
  /** A closing this seat signed, from the bytes it kept: it is gathered and sent as it was signed, whatever this seat has learnt since. */
  async function signedClosing(ctx, w, row) {
    const t = await txOfOutputs(ctx, w.cur.name, w.cur.value, row.path, new Uint8Array(row.outputs));
    return t ? { ok: true, spend: t, outputsId: slashEscrowOutputsId(t.decoded), feeSats: t.fee.sats, digest: tapSighash({ ...t.tx, prevouts: t.prevouts, inputIndex: 0, leafHash: ctx.output.leaves[row.path] }) } : { ok: false };
  }
  /** One that names an entry as missing is not: a seat that has got its bytes since signs the closing that pays (spec ruling, #6134 comment 19744 C). */
  async function proposedAgain(ctx, w, row) {
    const closing = closingIn(new Uint8Array(row.outputs));
    if (!closing) return buildAt(ctx, w, row.path, row.load_height);
    return await held.holdsMissing(ctx, closing) ? { ok: false } : signedClosing(ctx, w, row);
  }
  const propOf = (inName, oid) => db.prepare('SELECT * FROM slash_escrow_props WHERE escrow = ? AND outputs_id = ?').get(inName, oid) || null;
  function keepProp(ctx, w, path, b, loadHeight, signature = null) {
    const oid = toHex(b.outputsId);
    const txid = display(toHex(parseTransaction(serializeSpend({ ...b.spend.tx, witnesses: [[new Uint8Array(64)]] })).txid));
    db.prepare('INSERT OR IGNORE INTO slash_escrow_props (escrow, outputs_id, table_id, start, path, load_height, outputs, txid, signature, sent, made_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)')
      .run(w.cur.name, oid, ctx.tableId, ctx.start, path, loadHeight, b.bytes, txid, signature, now());
    if (signature && !propOf(w.cur.name, oid).signature) db.prepare('UPDATE slash_escrow_props SET signature = ? WHERE escrow = ? AND outputs_id = ?').run(signature, w.cur.name, oid);
    return propOf(w.cur.name, oid);
  }
  async function sendRaw(raw, txid, what) {
    try { return { ok: true, txid: String(await send(toHex(raw))) }; } catch (e) {
      if (!ALREADY.test(e.message)) return { ok: false, why: `the ${what} was not taken: ${e.message}` };
      return { ok: true, txid: display(toHex(txid)) };
    }
  }

  // ---- THE PANELS' LEAF: t of n of each, no wait ----
  async function escrowRelease(ctx, w, tip, fresh) {
    const members = [...ctx.panels.panelA, ...ctx.panels.panelB].map(toHex);
    const lowest = w.cur.confHeight;
    const builds = new Map();                     // outputs id -> { b, prop }
    const turn = await turnOf(ctx, w), closes = !!turn && turn.ok;
    const signOwn = async (loadHeight, wantId = null, closing = null) => {
      const b = await buildAt(ctx, w, 'release', loadHeight, closing);
      if (!b.ok) return b;
      if (wantId && toHex(b.outputsId) !== wantId) return { ok: false, why: 'not this seat\'s bytes' };
      const signature = schnorr.sign(b.digest, secret);
      const prop = keepProp(ctx, w, 'release', b, loadHeight, signature);
      builds.set(prop.outputs_id, { b, prop });
      return { ok: true, b, prop };
    };
    // ITS OWN: once per check window, at the window's first height (or the escrow's confirmation, if later)
    // A CLOSING IS BUILT AGAIN EACH PASS: a proof learnt from another's proposal belongs in this seat's own
    let mine = null;
    if (fresh || closes) { mine = await signOwn(closes ? closesAt(turn, w) : Math.max(lowest, Math.floor(tip / ESCROW_CHECK_BLOCKS) * ESCROW_CHECK_BLOCKS), null, closes ? { turn, proofIds: null } : null); if (!mine.ok && mine.due === false) log(`[slash] escrow ${w.cur.name.slice(0, 16)} not due: ${mine.why}`); }
    // THE OTHERS': each proposal of this escrow it rebuilds byte for byte at the height it names, it signs too
    const served = [];
    for (const k of members) {
      if (k === me) continue;
      try { const s = await getJson(`${urlOf(k)}/slash-release?start=${ctx.start}`); served.push(...proposalsIn(s, w.cur.name).filter((p) => p.path === 'release').map((p) => ({ ...p, via: k }))); } catch { /* says nothing yet */ }
    }
    const asked = new Map();                      // member -> the closings of its door this pass built
    // THE LARGEST SET OF A MEMBER FIRST: its older ones, which lack a proof held here, would use up its two places every pass
    const closingBy = (p) => (holdsRest(ctx.table) ? p.named : null), sizeOf = (p) => (closingBy(p) || []).length;
    const judgeOne = async (p) => {
      if (builds.has(p.outputsId) || !(p.loadHeight >= lowest && p.loadHeight <= tip)) return;
      const kept = propOf(w.cur.name, p.outputsId);
      if (kept && kept.signature) { const b = await proposedAgain(ctx, w, kept); if (b.ok && toHex(b.outputsId) === p.outputsId) builds.set(p.outputsId, { b, prop: kept }); return; }
      if (!p.bytes) return;
      const named = closingBy(p);
      if (!named) { await signOwn(p.loadHeight, p.outputsId); return; }
      if (!closes || p.loadHeight !== closesAt(turn, w) || (asked.get(p.via) || 0) >= CLOSINGS_PER_MEMBER) return;
      asked.set(p.via, (asked.get(p.via) || 0) + 1);
      await signOwn(p.loadHeight, p.outputsId, { turn, proofIds: named, from: [urlOf(p.via)] });
    };
    for (const p of [...served].sort((a, b) => sizeOf(b) - sizeOf(a) || b.loadHeight - a.loadHeight)) {
      await judgeOne(p).catch((e) => log(`[slash] a proposal of ${p.via.slice(0, 16)} for escrow ${w.cur.name.slice(0, 16)} is left out: ${e.message}`));
    }
    for (const r of db.prepare('SELECT * FROM slash_escrow_props WHERE escrow = ? AND path = ? AND signature IS NOT NULL').all(w.cur.name, 'release')) {
      if (builds.has(r.outputs_id)) continue;
      const b = await proposedAgain(ctx, w, r);
      if (b.ok && toHex(b.outputsId) === r.outputs_id) builds.set(r.outputs_id, { b, prop: r });
    }
    // THE SIGNATURES OVER EACH, AND ONE GOES OUT AT t OF EACH PANEL
    const t = panelThreshold(ctx.panels.panelA.length);
    for (const [oid, { b, prop }] of builds) {
      const sigs = new Map([[me, new Uint8Array(prop.signature)]]);
      for (const r of db.prepare('SELECT node, signature FROM slash_escrow_sigs WHERE escrow = ? AND outputs_id = ?').all(w.cur.name, oid)) sigs.set(r.node, new Uint8Array(r.signature));
      for (const p of served.filter((x) => x.outputsId === oid)) {
        for (const [node, sig] of p.sigs) {
          if (!members.includes(node) || sigs.has(node)) continue;
          if (verifySig(sig, b.digest, fromHex(node))) { sigs.set(node, sig); db.prepare('INSERT OR IGNORE INTO slash_escrow_sigs (escrow, outputs_id, node, signature) VALUES (?, ?, ?, ?)').run(w.cur.name, oid, node, sig); }
        }
      }
      const a = ctx.panels.panelA.filter((k) => sigs.has(toHex(k))).length, z = ctx.panels.panelB.filter((k) => sigs.has(toHex(k))).length;
      if (a < t || z < t) continue;
      const raw = serializeSpend({ ...b.spend.tx, witnesses: [escrowWitness({ escrow: ctx.output, path: 'release', panelA: ctx.panels.panelA, panelB: ctx.panels.panelB, signatures: sigs })] });
      const r = await sendRaw(raw, parseTransaction(raw).txid, 'escrow spend');
      if (!r.ok) return r;
      db.prepare('UPDATE slash_escrow_props SET sent = ? WHERE escrow = ? AND outputs_id = ?').run(r.txid, w.cur.name, oid);
      return { ok: true, txid: r.txid, outputsId: oid, loadHeight: prop.load_height, signers: { a, b: z, t }, feeSats: b.feeSats };
    }
    if (turn && !turn.ok && !builds.size) return { ...mine, ok: false, why: turn.why };
    return mine && !mine.ok ? mine : { ok: false, why: 'the panels have not signed one spend at t of each yet' };
  }

  // ---- THE CENSUS KEY'S LEAF: slash_fallback_blocks after the escrow confirmed ----
  const fbSince = new Map();
  /** On disk before a share of this seat leaves: a closing it signed binds the next one, after a restart too. */
  const giveShare = (w, oid) => db.prepare('UPDATE slash_escrow_props SET given = 1 WHERE escrow = ? AND outputs_id = ?').run(w.cur.name, oid);
  async function escrowFallback(ctx, w, tip, fresh) {
    const loadHeight = Math.max(w.cur.confHeight, Math.floor(tip / ESCROW_CHECK_BLOCKS) * ESCROW_CHECK_BLOCKS);
    const last = db.prepare('SELECT * FROM slash_escrow_props WHERE escrow = ? AND path = ? ORDER BY made_ms DESC').get(w.cur.name, 'fallback');
    const turn = await turnOf(ctx, w), closes = !!turn && turn.ok;
    const at = closes ? closesAt(turn, w) : fresh || !last ? loadHeight : last.load_height;
    const b = await buildAt(ctx, w, 'fallback', at, closes ? { turn, proofIds: null } : null);
    if (!b.ok) return turn && !turn.ok ? { ...b, why: turn.why } : b;
    const prop = keepProp(ctx, w, 'fallback', b, at);
    const holders = (await holdersFor(ctx, at)).map((x) => x.key);
    if (!fbSince.has(w.cur.name)) fbSince.set(w.cur.name, now());
    const rank = fallbackRank(ctx.proofId, holders, me);
    if (rank < 0 || now() - fbSince.get(w.cur.name) < rank * stepMs) return { ok: false, why: `not this holder's turn to file yet (rank ${rank})`, quiet: true };
    const keyHex = toHex(ctx.censusKey);
    const threshold = thresholdFor(ctx, at);
    if (!threshold) return { ok: false, why: `this seat reads no threshold for key ${keyHex.slice(0, 16)}` };
    const request = { kind: 'escrow', start: ctx.start, tableId: ctx.tableId, escrow: w.cur.name, loadHeight: prop.load_height, outputsId: prop.outputs_id,
      ...(closes ? { proofs: b.outputs.closing.proofs.map(toHex) } : {}) };
    const g = generationOf(ctx, at), mine = heldKey(ctx.censusKey, g ? g.epoch : null), own = mine ? signer() : null;
    if (own) giveShare(w, prop.outputs_id);
    // version 2 signs with the generation of its height (kanban #6134), version 1 with the newest (kanban #6184): `urls` stays the holders of the start, `generation` names whom to ask first
    const got = await gatherCensusSignature({ asker, request, digest: b.digest, publicKey: ctx.censusKey, threshold, urls: holders.filter((k) => k !== me).map(urlOf).filter(Boolean), generation: await signingGeneration({ keyHex, ...(g && { height: at }), generationAt, holdersOf, urlOf, me }), own, commitments: g && mine ? mine.commitments : null, fetchFn });
    if (!got.ok) return got;
    const raw = serializeSpend({ ...b.spend.tx, witnesses: [escrowWitness({ escrow: ctx.output, path: 'fallback', signature: got.signature })] });
    const r = await sendRaw(raw, parseTransaction(raw).txid, 'escrow fallback');
    if (!r.ok) return r;
    db.prepare('UPDATE slash_escrow_props SET sent = ? WHERE escrow = ? AND outputs_id = ?').run(r.txid, w.cur.name, prop.outputs_id);
    return { ok: true, txid: r.txid, outputsId: prop.outputs_id, loadHeight: prop.load_height, signers: got.signers, feeSats: b.feeSats };
  }

  /**
   * A HOLDER ASKED TO SIGN AN ESCROW SPEND (POST /census-sign/commit, kind `escrow`): the escrow is the one this seat reads now, its fallback leaf has opened, the height named
   * lies between its confirmation and the tip, and the outputs[] this seat builds at that height are the ones named. The digest is its own. A closing names its `proofs`; where the
   * escrow holds no part, or it is not its turn, they make no closing of it.
   */
  async function checkEscrow(request) {
    const start = String(request.start || '').toLowerCase(), ctx = await contextOf(start);
    const unready = { ok: false, why: NO_MANIFEST, wait: true };
    if (!ctx) return unfetched.has(start) ? unready : { ok: false, why: 'this seat reads no confirmed escrow for that start' };
    if (!(await drawable(ctx.start, ctx.contract))) return unready;
    if (ctx.tableId !== String(request.tableId).toLowerCase()) return { ok: false, why: 'that is not the table this seat reads confirmed' };
    const tip = await tipHeight();
    await holdersFor(ctx, tip);
    const w = await walk(ctx);
    if (!w.cur) return { ok: false, why: w.done ? 'that escrow is spent to the end' : w.wait };
    if (w.cur.name !== String(request.escrow).toLowerCase()) return { ok: false, why: `this seat's escrow is ${w.cur.name.slice(0, 16)}, not that one` };
    if (tip < w.cur.confHeight + clocks.fallbackBlocks - 1) return { ok: false, why: 'that escrow\'s fallback leaf has not opened yet' };
    const h = Number(request.loadHeight);
    if (!Number.isInteger(h) || h < w.cur.confHeight || h > tip) return { ok: false, why: `an escrow spend names a height from ${w.cur.confHeight} to ${tip}, not ${request.loadHeight}` };
    const turn = request.proofs === undefined ? null : await turnOf(ctx, w), named = turn && proofIdsIn(request.proofs);
    if (turn && !turn.ok) return turn;
    if (turn && h !== closesAt(turn, w)) return { ok: false, why: `that closing names height ${closesAt(turn, w)}, not ${h}` };
    if (turn && !named) return { ok: false, why: `a closing names its proofs in order, each once, at most ${PROOF_IDS_READ}` };
    const b = await buildAt(ctx, w, 'fallback', h, turn ? { turn, proofIds: named, from: null, atDoor: true } : null);
    if (!b.ok) return b;
    if (toHex(b.outputsId) !== String(request.outputsId).toLowerCase()) return { ok: false, why: `this seat's own outputs at ${h} are ${toHex(b.outputsId).slice(0, 16)}, not ${String(request.outputsId).slice(0, 16)}` };
    keepProp(ctx, w, 'fallback', b, h);
    giveShare(w, toHex(b.outputsId));
    const g = generationOf(ctx, h);
    return { ok: true, digest: b.digest, publicKey: ctx.censusKey, ...(g ? { epoch: g.epoch } : {}) };
  }

  // ---- ONE PASS: every escrow this seat reads, checked once per 6 blocks ----
  const checked = new Map();                      // escrow name -> the window it was last built in
  async function pass() {
    const done = [];
    const tip = await tipHeight();
    const win = Math.floor(tip / ESCROW_CHECK_BLOCKS);
    for (const h of db.prepare('SELECT start FROM slash_holds WHERE census_key IS NOT NULL ORDER BY height').all()) {
      let ctx; try { ctx = await contextOf(h.start); } catch (e) { done.push({ start: h.start, why: e.message }); continue; }
      if (!ctx) continue;
      await holdersFor(ctx, tip);
      const w = await walk(ctx);
      if (w.done) held.ended(ctx.start);
      if (!w.cur) continue;
      if (!(await drawable(ctx.start, ctx.contract))) continue;
      const onPanel = !!ctx.panels && [...ctx.panels.panelA, ...ctx.panels.panelB].some((k) => toHex(k) === me);
      const holder = !!heldKey(ctx.censusKey);
      const fallbackOpen = tip >= w.cur.confHeight + clocks.fallbackBlocks - 1;
      // let go and not to be had again while the holders were read: this escrow waits, the others go on
      const mayCarry = await anyCarrier(ctx).catch((e) => { if (e.message !== NO_MANIFEST) throw e; return new Set(); });
      if (mayCarry.has(me)) await publish(ctx, w.cur);
      const fresh = checked.get(w.cur.name) !== win;
      checked.set(w.cur.name, win);
      if (holdsRest(ctx.table)) await held.tend(ctx, fresh).catch((e) => log(`[slash-escrow] the proofs of ${ctx.start.slice(0, 16)} wait: ${e.message}`));
      if (!onPanel && !holder) continue;
      await pull(ctx);
      if (onPanel) {
        const r = await escrowRelease(ctx, w, tip, fresh).catch((x) => ({ ok: false, why: x.message }));
        done.push({ start: ctx.start, path: 'escrow-release', escrow: w.cur.name, ...r });
        if (r.ok) { log(`[slash] escrow spend of ${ctx.start.slice(0, 16)} sent: ${r.txid}`); continue; }
      }
      if (holder && fallbackOpen) {
        const r = await escrowFallback(ctx, w, tip, fresh).catch((x) => ({ ok: false, why: x.message }));
        done.push({ start: ctx.start, path: 'escrow-fallback', escrow: w.cur.name, ...r });
        if (r.ok) log(`[slash] escrow fallback of ${ctx.start.slice(0, 16)} sent: ${r.txid}`);
      }
      // A BUILD THAT WAITED (a reserve key not read yet, kanban #1129) has not checked this window: the next pass builds its own again, at the same height
      if (done.some((r) => r.escrow === w.cur.name && r.wait)) checked.delete(w.cur.name);
    }
    await keep.sweep(tip).catch((e) => log(`[slash] what is over was not looked for at ${tip}: ${e.message}`));
    return done;
  }

  // ---- THE CARRIERS PAY ON EACH ESCROW SPEND ON THE CHAIN ----
  async function carry() {
    const done = [];
    // WHAT THE CHAIN HOLDS NOW: a spend mined since the last pass is read here, so a carrier pays on without waiting for a pass
    if (db.prepare("SELECT 1 FROM slash_pegins WHERE use = 'escrow' LIMIT 1").get()) {
      for (const h of db.prepare('SELECT start FROM slash_holds WHERE census_key IS NOT NULL').all()) { const ctx = await contextOf(h.start).catch(() => null); if (ctx) await walk(ctx).catch(() => null); }
    }
    for (const t of db.prepare('SELECT DISTINCT table_id FROM slash_escrow_chain').all()) {
      const rows = chainOf(t.table_id);
      const tbl = db.prepare('SELECT bytes FROM slash_tables WHERE table_id = ?').get(t.table_id);
      if (!tbl) continue;
      const sliced = escrowSlices({ table: decodeSlashPayoutTable(new Uint8Array(tbl.bytes)), spends: spendsOf(rows) }).spends;
      for (const [seq, r] of rows.entries()) {
        const mine = db.prepare('SELECT federation, address, script FROM slash_pegins WHERE start = ?').all(`escrow:${r.escrow_in}`);
        if (!mine.length) continue;
        const d = decodeSlashEscrowOutputs(new Uint8Array(r.outputs));
        // EACH OUTPUT THIS CARRIER CARRIES, with the margin the spend names (kanban #1086): a players' output holds it past its slices, or the players bear it pro rata
        for (const [i, o] of d.outputs.entries()) {
          if (o.pays !== 'player_carrier' && o.pays !== 'reserves') continue;
          const peg = mine.find((p) => same(new Uint8Array(p.script), o.script));
          if (!peg) continue;
          const got = await payOn({ name: { start: `escrow:${r.escrow_in}`, path: 'escrow', index: i }, startHex: r.start, txid: r.txid, vout: i + 1, o, peg, marginMsat: d.marginMsat,
            slices: (sliced[seq].find((y) => y.index === i) || { slices: [] }).slices });
          if (got) done.push(got);
        }
      }
    }
    return done;
  }

  /**
   * What GET /slash-release?start= adds for the escrow: its table, its spends on the chain, and this seat's proposals with their signatures. Of the closings only the newest by each
   * leaf has its bytes: every closing a seat signs holds the proofs of those before it. The others are named for the signatures over them; one that confirms is among the spends.
   */
  function served(start) {
    const c = contexts.get(start);
    const props = db.prepare('SELECT * FROM slash_escrow_props WHERE start = ? ORDER BY made_ms, rowid').all(start);
    const closing = new Set(props.filter((r) => closingIn(new Uint8Array(r.outputs)))), newest = new Map([...closing].map((r) => [`${r.escrow}:${r.path}`, r]));
    const outputsOf = (r) => (closing.has(r) && newest.get(`${r.escrow}:${r.path}`) !== r ? null : toHex(new Uint8Array(r.outputs)));
    // THE SPENDS STAY WHEN THE ESCROW IS OVER: a seat that was away reads the closing from them
    const conf = c ? null : db.prepare('SELECT table_id FROM slash_confirmed WHERE start = ?').get(start), rows = c || conf ? chainOf(c ? c.tableId : conf.table_id) : [];
    if (!c && !props.length && !rows.length) return null;
    return {
      tableId: c ? c.tableId : conf ? conf.table_id : props[0].table_id,
      spends: rows.map((r) => ({ escrow: r.escrow_in, path: r.path, txid: r.txid, outputs: toHex(new Uint8Array(r.outputs)), height: r.height })),
      proposals: props.map((r) => ({ escrow: r.escrow, path: r.path, outputsId: r.outputs_id, loadHeight: r.load_height, outputs: outputsOf(r), txid: r.txid, sent: r.sent,
        own: r.signature ? { node: me, signature: toHex(new Uint8Array(r.signature)) } : null,
        signatures: db.prepare('SELECT node, signature FROM slash_escrow_sigs WHERE escrow = ? AND outputs_id = ?').all(r.escrow, r.outputs_id).map((x) => ({ node: x.node, signature: toHex(new Uint8Array(x.signature)) })) })),
    };
  }

  /**
   * What the confirmed closing of a start's escrow paid, 6 blocks deep, which may be less than the `entries` it names; none where it has not closed; undefined while this seat cannot say. A bond that `startedAt` a height past this
   * escrow's close waits for that closing, which does not wait for it; one that started before it goes first, and the closing takes off what its table paid.
   */
  async function closedEntries(start, startedAt) {
    const over = db.prepare('SELECT c.table_id FROM slash_ended e JOIN slash_confirmed c ON c.start = e.start WHERE e.start = ?').get(start);
    if (over) { const rows = chainOf(over.table_id); return closingRow(rows) ? closingPaid({ table: (await confirmedOf(start)).table, spends: spendsOf(rows) }) : []; }
    const ctx = await contextOf(start), w = ctx && await walk(ctx);
    if (!ctx || w.wait) return undefined;
    const row = closingRow(w.rows);
    if (row) return await tipHeight() - row.height + 1 >= DEEP_BLOCKS ? closingPaid({ table: ctx.table, spends: spendsOf(w.rows) }) : undefined;
    const { height } = await held.closeOf(ctx.h.height);
    return w.done || height === null || startedAt <= height || cannotClose(ctx, w) ? [] : undefined;
  }

  return { pass, carry, checkEscrow, takeCarrierPegIn, servedCarriers, served, waitsOf: held.waitsOf, unreadHolds: held.unreadHolds, holdLeft: held.holdLeft, closedEntries, takeEntryProof: held.takeEntryProof, proofsOf: held.proofsOf, takeEntryBytes: held.takeEntryBytes, entryBytesOf: held.entryBytesOf };
}
