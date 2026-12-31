// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A SEAT PAYS THE STAKES BACK FROM A SERVED_FOREIGN_FILE ESCROW (kanban #4894, owner decisions 2026-12-14, spec 14810; served-file-payout.js).
// Each pass, for each slash with no round whose proof is SERVED_FOREIGN_FILE and whose fallback is confirmed: the escrow it stands at now (the
// fallback's escrow output, then each payout's change), the list due under SLASH_PAYOUT_RULE from this seat's own claims, and - for a holder of
// the census key, on its turn - the spend, signed by a threshold of holders who each rebuild it (kind 'served-file-payout') from the asker's claims
// and their own (served-file-claims.js).
// The first escrow waits its leaf's CSV (slash_fallback_blocks); every payout escrow after it pays SLASH_PAYOUT_BATCH_BLOCKS (6) blocks after it
// confirmed - a batch every 6 blocks for the claims come in since the last one (spec 14814 4', kept by ruling #5239 R3).
// A HOSTER WITH TWO BONDS IS SLASHED TWICE, AND A TICKET THAT BOTH OWE IS PAID ONCE IN ALL (kanban #7706): one bond after the other, as a round's bonds
// (slash-held-run.js). The slash whose start is first in the chain pays it. A later one pays what that left open, once the earlier one's escrow is spent to its
// end 6 blocks deep, and at once a ticket the earlier one does not owe. A new start only ever comes after those that stand, so no order changes under a payout.
// WHAT ANY OF THEM PAID IS PAID (spec ruling 21339): an earlier one takes what a later one paid a ticket in a block off what it owes, as a later one always did.
import { schnorr } from './schnorr.js';
import { slashEscrowOutput, escrowWitness, holdSpendNames } from '../../arena-protocol/src/slash-release.js';
import { payoutEscrowOutput, payoutRate, payoutTooDear, payoutVsize, reservesOutput, servedFilePayoutSpend, PAYOUT_DUST_SATS } from '../../arena-protocol/src/served-file-payout.js';
import { scriptPathWitness, serializeSpend } from '../../arena-protocol/src/bond-spend.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { SLASH_PAYOUT_BATCH_BLOCKS, slashClaimDigest } from '../../arena-protocol/src/served-file.js';   // spec ruling #5239 R3
import { gatherCensusSignature, signingGeneration } from './census-sign.js';
import { closingWait } from './served-file-claims.js';

/** Blocks read at a time for what spent an escrow, for how long at one ask, and payments of a missed payout asked for at once. */
const SPENDER_BLOCKS = 36, SPENDER_MS = 3000, MISSED_ASKED = 100;
const display = (internal) => toHex(Uint8Array.from(fromHex(internal)).reverse());
/**
 * WHEN AN ESCROW LEG MAY BE SPENT (spec ruling #5239 R3): the fallback's escrow at its leaf's CSV, each payout's change escrow once it is
 * SLASH_PAYOUT_BATCH_BLOCKS deep - so the payouts come in batches every 6 blocks. `confHeight` the height it confirmed at, `tip` the tip now.
 */
export const payoutLegOpens = ({ firstLeg, confHeight, tip, fallbackBlocks }) => tip >= confHeight + (firstLeg ? fallbackBlocks : SLASH_PAYOUT_BATCH_BLOCKS) - 1;
/**
 * FROM WHEN AN EARLIER SLASH NO LONGER HOLDS A TICKET BACK (spec ruling 21339 point 1): SLASH_PAYOUT_BATCH_BLOCKS blocks after the latest of its fallback opened, its present
 * leg opened, the ticket was claimed. `openedHeight` the later of the first two; `claimedBy` the median time of the block that many below `atHeight`: a claim stamped at or
 * before it was there by then, which every holder reads alike off the stamp the claims are ordered by.
 */
export const earlierGivesUp = ({ openedHeight, atHeight }) => atHeight >= openedHeight + SLASH_PAYOUT_BATCH_BLOCKS;
/** The table of a fallback that is this many blocks late leaves a ticket to its escrow which a later slash owes too: that one pays it from SLASH_PAYOUT_BATCH_BLOCKS on. */
export const LATE_TABLE_BLOCKS = SLASH_PAYOUT_BATCH_BLOCKS / 2;
const ALREADY = /txn-same-nonwitness-data-in-mempool|already in (the )?(mempool|block ?chain)|txn-already-known|txn-already-in-mempool|already known/i;

/**
 * `payoutOf(proofHex, escrowMsat, paid, { nowMs, asked })` -> { due: [{ ticket, payTo, msat, claimKey, player }], reservesMsat|null, claims,
 * closing?, deferred? } or null: the server's list under the rule, `paid` what earlier spends carried here ([{ ticket, claimKey, player }]; a row from before
 * keeps bare ticket ids), `nowMs` the cut-off (chain time). `claims.take(proofHex, claims)`, `claims.unborne(proofHex, restsOn, took)` and
 * `claims.refusal(proofHex, restsOn, took)` a holder's steps with the asker's claims (server.js takeAskedClaims, bearInsisted),
 * `claims.learn(proofHex, refused)` the asker's with what the holders handed back. `chainTimeAt(height)` the median time of a block in ms (kanban #5247).
 * `claims.held(proofHex)` every claim held of a slash, in claim order: [{ ticket, player, amountMsat, payTo, sig, void }]; `claims.wire(proofHex, tickets)` those claims
 * as a request carries them. `spenderOf(txid, vout, from, to)` and `rawTx(txid, height)` this seat's own blocks: what spent an output.
 * `relayFloor()` the least sat/vB this seat's own node relays now (null: not known).
 * `payoutOf`'s `before` is what `beside` reads, its `feeSats` what a spend costs. Everything else as slash-release-run hands its runs.
 */
export function createServedFilePayout({ generationAt = () => null, asker = null, me, clocks, db, tweakPoint, tipHeight, txOut, rawTx = async () => null, spenderOf = null, fetchProof, judge, holdersOf, heldKey, thresholdOf, signer, urlOf,
  fetchFn = fetch, send, confirmedOf, payoutOf, claims = null, now = Date.now, log = () => {}, chainTimeAt = null, relayFloor = null }) {
  db.exec(`CREATE TABLE IF NOT EXISTS sf_payouts (start TEXT NOT NULL, seq INTEGER NOT NULL, escrow_in TEXT NOT NULL, txid TEXT NOT NULL, paid TEXT NOT NULL, change_vout INTEGER, change_value INTEGER, closing INTEGER NOT NULL,
    sent TEXT, PRIMARY KEY (start, seq))`);
  try { db.exec('ALTER TABLE sf_payouts ADD COLUMN height INTEGER'); } catch { /* there already */ }   // the block that holds it, once it is deep
  try { db.exec('ALTER TABLE sf_payouts ADD COLUMN signed_at INTEGER'); } catch { /* there already */ }   // the tip when this seat first signed it (signedOf)
  const contexts = new Map();
  const CUT_OFF_LAG = 6;
  async function contextOf(start) {
    if (contexts.has(start)) return contexts.get(start);
    const h = db.prepare('SELECT * FROM slash_holds WHERE start = ?').get(start);
    if (!h || h.round_id || !h.census_key || !h.proof_id) return null;
    const bytes = await fetchProof(fromHex(h.proof_id));
    const read = bytes ? judge.read(bytes) : null;
    if (!read || !read.ok || read.kind !== 'served-file') { contexts.set(start, null); return null; }
    const conf = await confirmedOf(start);
    if (!conf) return null;
    const at = conf.table.outputs.findIndex((o) => o.pays === 'escrow');   // none: the fallback spent the whole hold
    const censusKey = fromHex(h.census_key);
    const first = slashEscrowOutput({ censusKey, fallbackBlocks: clocks.fallbackBlocks }, { tweakPoint });
    // the claims the fallback paid, with the round key its table names (the claim key comes from the claim body held here, served-file.js slashPaidKeys)
    const ctx = { start, h, proofHex: h.proof_id, censusKey, first, paidByFallback: (conf.table.entries || []).map((x) => ({ ticket: toHex(x.entryId), player: x.playerPubkey ? toHex(x.playerPubkey) : null, msat: String(x.lossMsat) })), endedAt: conf.height, firstAt: at < 0 ? null : { txid: conf.txid, vout: at + 1, value: BigInt(conf.table.outputs[at].value), height: conf.height },
      change: payoutEscrowOutput({ censusKey }, { tweakPoint }), reserves: reservesOutput({ censusKey }, { tweakPoint }), rate: h.rate == null ? null : payoutRate(BigInt(h.rate)) };
    // read again while the start's fee coin is not read here, and until the fallback is deep: a reorg may put another table in its place
    if (ctx.rate === null || !conf.deep) return ctx;
    contexts.set(start, ctx);
    return ctx;
  }
  const rowsOf = (start) => db.prepare('SELECT * FROM sf_payouts WHERE start = ? ORDER BY seq').all(start);
  /**
   * Where the escrow stands: { cur: { txid display, vout, value, confHeight, firstLeg, name }, paid } or { done, paid, endedAt } once a spend left no escrow, or
   * { wait, missed? }. Read off the chain at every ask, from the fallback's escrow on: what is unspent is where it stands, else what spent it comes next
   * (`spendOf`). `told` what an asker says of a payout this seat missed (check).
   */
  async function walk(ctx, told = null) {
    // the claims the fallback itself paid (owner decision 2026-12-14): its table's entries, by ticket id
    const paid = [...ctx.paidByFallback], tip = await tipHeight();
    if (!ctx.firstAt) return { done: true, paid, endedAt: ctx.endedAt };
    let cur = { ...ctx.firstAt, firstLeg: true, name: `${ctx.firstAt.txid}:${ctx.firstAt.vout}` };
    for (;;) {
      const got = await txOut(cur.txid, cur.vout).catch(() => null);
      if (got && got.confirmations > 0) { unspentAt(cur.name, tip); return { cur: { ...cur, confHeight: tip - got.confirmations + 1 }, paid }; }
      const next = await spendOf(ctx, cur, tip, paid, told);
      if (!next) return { wait: `the escrow ${cur.name.slice(0, 16)} is not confirmed here`, paid };
      if (next.wait) return { ...next, paid };
      const { row, height } = next;
      if (row.height === null && height !== null && tip - height + 1 >= SLASH_PAYOUT_BATCH_BLOCKS) db.prepare('UPDATE sf_payouts SET height = ? WHERE start = ? AND txid = ?').run(height, ctx.start, row.txid);
      paid.push(...JSON.parse(row.paid));
      if (row.change_vout === null) return { done: true, paid, endedAt: height };
      cur = { txid: row.txid, vout: row.change_vout, value: BigInt(row.change_value), firstLeg: false, name: `${row.txid}:${row.change_vout}`, height: height ?? cur.height };
    }
  }
  /**
   * THE SPEND THAT TOOK AN ESCROW, whoever signed it (kanban #7706): -> { row, height }, null where none is seen yet, or { wait, missed? }. One this seat
   * built or signed is a row here; it counts once the chain holds it, so one that never landed is passed over. One it was down for is read off its own
   * blocks and kept as a row like the others. `height` null only where this seat reads no blocks (a test).
   */
  async function spendOf(ctx, cur, tip, paid, told) {
    const rows = rowsOf(ctx.start), here = rows.filter((r) => r.escrow_in === cur.name), deep = here.find((r) => r.height !== null);
    if (deep) return { row: deep, height: deep.height };
    for (const r of here.filter((x) => x.change_vout !== null)) {
      const o = await txOut(r.txid, r.change_vout).catch(() => null);
      if (o && o.confirmations > 0) return { row: r, height: tip - o.confirmations + 1 };
    }
    if (typeof spenderOf !== 'function') {
      const row = here.find((r) => r.sent && (r.change_vout === null || rows.some((x) => x.escrow_in === `${r.txid}:${r.change_vout}` && x.sent)));
      return row ? { row, height: null } : null;
    }
    let by, raw = null;
    try {
      by = await spenderIn(cur, tip);
      if (!by) return null;
      const row = here.find((r) => r.txid === by.txid);
      if (row) return { row, height: by.height };
      raw = await rawTx(by.txid, by.height);
    } catch (e) { return { wait: `this seat cannot read its own blocks for what spent the escrow ${cur.name.slice(0, 16)}: ${e.message}` }; }
    if (!raw) return { wait: `this seat's node does not hand out the payout ${by.txid.slice(0, 16)}` };
    const read = paymentsOf(ctx, parseTransaction(raw), paid, told?.txid === by.txid ? told : null);
    if (read.lacks.length) return { wait: `this seat missed the payout ${by.txid.slice(0, 16)} and holds no claim for ${read.lacks.length} of its payments`, missed: { txid: by.txid, lacks: read.lacks.slice(0, MISSED_ASKED) } };
    keepRow(ctx, cur, { txid: by.txid, ...read });
    log(`[served-file] the payout ${by.txid.slice(0, 16)} of ${ctx.start.slice(0, 16)}, which this seat did not sign, was read off the chain: ${read.paid.length} claim(s)`);
    return { row: rowsOf(ctx.start).find((r) => r.txid === by.txid), height: by.height };
  }
  const lookedTo = new Map();   // escrow -> the deep block up to which nothing spent it
  const unspentAt = (name, height) => lookedTo.set(name, Math.max(lookedTo.get(name) ?? -1, height - SLASH_PAYOUT_BATCH_BLOCKS));
  /** What spent an output, in the blocks not read for it yet; where they are too many for one ask the next one goes on. */
  async function spenderIn({ txid, vout, name, height }, tip) {
    const since = Date.now();
    for (let from = Math.max(height, (lookedTo.get(name) ?? -1) + 1); from <= tip && Date.now() - since < SPENDER_MS; from += SPENDER_BLOCKS) {
      const to = Math.min(from + SPENDER_BLOCKS - 1, tip), by = await spenderOf(txid, vout, from, to);
      if (by) return by;
      unspentAt(name, Math.min(to + SLASH_PAYOUT_BATCH_BLOCKS, tip));
    }
    return null;
  }
  /**
   * WHOM A PAYOUT ON THE CHAIN PAID, by the claims held here: the census key signed it, so its outputs are what a threshold of holders agreed on. An output is
   * the one claim held with its script that is large enough. Where there are several (a player's tickets all name one script) or none (another payTo took the
   * paid one's place), nothing is guessed: a receipt the asker names says which, and counts where the ticket's own player signed that script for this slash.
   * -> { paid, changeVout, changeValue, closing, lacks: the places of the outputs nothing here explains }
   */
  function paymentsOf(ctx, tx, before, told) {
    const last = tx.outputs.length - 1, end = last > 0 ? toHex(tx.outputs[last].script) : null;
    const closing = end === toHex(ctx.reserves.script), back = end === toHex(ctx.change.script);
    const done = new Set(before.map((p) => String(p.ticket))), held = claims?.held ? claims.held(ctx.proofHex) : [], byScript = new Map(), paid = [], lacks = [];
    for (const c of held) if (!c.void) byScript.set(c.payTo, [...(byScript.get(c.payTo) || []), c]);
    const receipts = new Map((Array.isArray(told?.receipts) ? told.receipts : []).map((r) => [r?.at, r]));
    const signed = (r, sats) => {
      const c = r && !done.has(r.ticket) && held.find((x) => x.ticket === r.ticket);
      try { return c && sats * 1000n <= c.amountMsat && schnorr.verify(fromHex(r.sig), slashClaimDigest({ slashId: ctx.proofHex, payTo: r.payTo }), fromHex(c.player)) ? { ...c, sig: r.sig } : null; } catch { return null; }
    };
    tx.outputs.slice(1, closing || back ? last : undefined).forEach((o, at) => {
      const payTo = toHex(o.script), mine = (byScript.get(payTo) || []).filter((c) => !done.has(c.ticket)), r = receipts.get(at);
      const fit = mine.filter((x) => x.amountMsat >= o.value * 1000n), c = (r?.payTo === payTo ? signed(r, o.value) : null) || (fit.length === 1 ? fit[0] : null);
      if (!c) { lacks.push(at); return; }
      done.add(c.ticket);
      paid.push({ ticket: c.ticket, claimKey: c.player, player: c.player, msat: String(o.value * 1000n), payTo, sig: c.sig });
    });
    return { paid, lacks, closing, changeVout: back ? last : null, changeValue: back ? tx.outputs[last].value : null };
  }
  /** The other slashes of that start's hoster as their starts stand in the chain, first come first, `later` those after it: rows of slash_holds with no round. */
  const startsBeside = (start) => {
    const h = db.prepare('SELECT * FROM slash_holds WHERE start = ?').get(start);
    return db.prepare('SELECT * FROM slash_holds WHERE node = ? AND round_id IS NULL AND start <> ? ORDER BY height, start').all(h.node, start)
      .map((r) => ({ ...r, later: r.height > h.height || (r.height === h.height && r.start > start) }));
  };
  /**
   * THE TICKETS THIS SEAT SIGNED INTO A PAYOUT THAT IS IN NO BLOCK YET, or asks the others to sign now: no other slash pays them meanwhile, so two escrows do not pay one ticket in
   * one block (spec ruling 21339 point 3): of the holders of two payouts at least one honest one is in both. `leg` the escrow the payout spends, still unspent. It holds
   * SLASH_PAYOUT_BATCH_BLOCKS blocks from the first payout of that leg with the ticket: one that never lands keeps nobody waiting.
   */
  const asking = new Map();   // start -> { leg, tickets }
  // THIS SEAT'S OWN ASK, KNOWN IN THE COPIES THE GATHER HANDS ON (kanban #6184): a spread keeps a Symbol, JSON sends none, so no ask from another seat carries it
  const OWN_ASK = Symbol('own served-file payout ask');
  const signedOf = (start, leg, tip) => {
    const first = new Map(), now = asking.get(start);
    for (const r of rowsOf(start)) if (r.escrow_in === leg && r.signed_at !== null) for (const p of JSON.parse(r.paid)) if (!first.has(p.ticket)) first.set(p.ticket, r.signed_at);
    return new Set([...[...first].filter(([, at]) => tip < at + SLASH_PAYOUT_BATCH_BLOCKS).map(([t]) => t), ...(now?.leg === leg ? now.tickets : [])]);
  };
  /** Read again with nothing awaited before the row is written: did this seat sign one of a payout's tickets for another slash since its list was built? */
  const signedBeside = (b, beside, tip) => beside.some((o) => { const of = o.leg ? signedOf(o.start, o.leg, tip) : null; return !!of && b.paid.some((t) => of.has(String(t))); });
  const SIGNED_BESIDE = 'a payout of another slash of that node with one of these tickets is signed and in no block yet';
  const kinds = new Map();   // start -> whether it is a SERVED_FOREIGN_FILE's: read once
  async function paysTickets(r) {
    if (!kinds.has(r.start)) {
      const bytes = r.proof_id ? await fetchProof(fromHex(r.proof_id)).catch(() => null) : null;
      if (!bytes) return null;
      const read = judge.read(bytes);
      kinds.set(r.start, !!read && !!read.ok && read.kind === 'served-file');
    }
    return kinds.get(r.start);
  }
  const seen = new Map();   // proof -> what was last read of the slashes beside it, for the page (besideSeen)
  /**
   * WHAT THE OTHER SLASHES OF THE SAME HOSTER DID, at the block both sides judge at: { list: [{ proofHex, start, later, closed, givenUpMs, paid, leg, signed }] } or { wait, missed? }.
   * `paid` in a block, whichever slash it was: it comes off what this one owes (spec ruling 21339 point 2). `closed` once nothing can be paid from it any more, 6 deep: its
   * escrow is spent to the end or holds less than a spend costs, or its hold went back to the owner. An earlier one that is not closed still pays the tickets it owes, so a
   * later slash leaves them to it - but for the claims stamped by `givenUpMs` (earlierGivesUp; null: none yet). `signed` signedOf. One that cannot be read stops the payout: a guess
   * could pay twice.
   */
  async function beside(start, atHeight, told = null) {
    const list = [], tip = await tipHeight(), claimedBy = typeof chainTimeAt === 'function' ? await cutOffAt(atHeight - SLASH_PAYOUT_BATCH_BLOCKS) : { ok: true, atMs: now() - SLASH_PAYOUT_BATCH_BLOCKS * 600e3 };
    for (const r of startsBeside(start)) {
      const pays = await paysTickets(r), wait = `this seat cannot read the ${r.later ? 'later' : 'earlier'} slash ${r.start.slice(0, 16)} of that node yet`;
      if (pays === null) return { wait };
      if (!pays) continue;
      const ctx = await contextOf(r.start);
      let paid = [], ended, leg = null;   // `ended` the height it ended at; undefined: it has not
      let openedHeight = r.height + clocks.fallbackBlocks - 1;   // its hold's fallback, while no escrow stands
      if (ctx) {
        const w = await walk(ctx, told);
        if (w.wait || ctx.rate === null) return { wait: w.wait ? `${wait}: ${w.wait}` : wait, ...(w.missed && { missed: w.missed }) };
        paid = w.paid;
        if (w.cur) { leg = w.cur.name; openedHeight = w.cur.confHeight + (w.cur.firstLeg ? clocks.fallbackBlocks : SLASH_PAYOUT_BATCH_BLOCKS) - 1; }
        if (w.done) ended = w.endedAt;
        else if (w.cur.value < feeOf(ctx, w.cur.firstLeg)({ payees: 0, scriptBytes: 0 })) ended = w.cur.confHeight;
      } else if (await txOut(r.start, 0).catch(() => null)) unspentAt(`${r.start}:0`, await tipHeight());
      else {
        // no table of it is known here: its owner took the hold back after the return height, or this seat has yet to read the table
        let by = null, raw = null;
        try { by = typeof spenderOf === 'function' ? await spenderIn({ txid: r.start, vout: 0, name: `${r.start}:0`, height: r.height }, await tipHeight()) : null; raw = by && await rawTx(by.txid, by.height); } catch { raw = null; }
        if (!raw || holdSpendNames(raw)) return { wait };
        ended = by.height;
      }
      const closed = ended === null || ended + SLASH_PAYOUT_BATCH_BLOCKS - 1 <= atHeight, givesUp = !r.later && !closed && earlierGivesUp({ openedHeight, atHeight });
      if (givesUp && !claimedBy.ok) return { wait: claimedBy.why };
      list.push({ proofHex: r.proof_id, start: r.start, later: r.later, closed, givenUpMs: givesUp ? claimedBy.atMs : null, paid, leg, signed: leg ? [...signedOf(r.start, leg, tip)] : [] });
    }
    seen.set(db.prepare('SELECT proof_id FROM slash_holds WHERE start = ?').get(start).proof_id, list);
    return { list };
  }
  /**
   * The same for the table of a FALLBACK, which has to go out before the hold opens to its owner: nothing of what the other slashes paid is read for it, so
   * holders that read the chain at different times build one table. A ticket an earlier slash owes is paid from the escrow, and so is one a later slash owes too once
   * the table is LATE_TABLE_BLOCKS late (`owesToo`): that slash may pay it soon. Null: a slash that decides this cannot be told.
   */
  async function besideStarts(start) {
    const list = [], { height } = db.prepare('SELECT height FROM slash_holds WHERE start = ?').get(start);
    const late = await tipHeight() >= height + clocks.fallbackBlocks - 1 + LATE_TABLE_BLOCKS;
    for (const r of startsBeside(start)) {
      if (r.later && !late) continue;
      const pays = await paysTickets(r);
      if (pays === null) return null;
      if (pays) list.push({ proofHex: r.proof_id, start: r.start, later: r.later, closed: false, givenUpMs: null, paid: [], leg: null, signed: [], ...(r.later && { owesToo: true }) });
    }
    const { proof_id: proofHex } = db.prepare('SELECT proof_id FROM slash_holds WHERE start = ?').get(start);
    if (!seen.has(proofHex)) seen.set(proofHex, list);
    return list;
  }
  /**
   * THE EVALUATION CUT-OFF FROM THE CHAIN (cross-family review finding 3, kanban #5247): the median time of the block at `height` - the asker's tip,
   * named in its request, so every holder judges the window's end at the same moment. A run with no chain time reader (tests) takes its clock.
   */
  async function cutOffAt(height) {
    if (typeof chainTimeAt !== 'function') return { ok: true, height, atMs: now() };
    let ms = null; try { ms = Number(await chainTimeAt(height)); } catch { ms = null; }
    return Number.isFinite(ms) && ms > 0 ? { ok: true, height, atMs: ms } : { ok: false, why: `the median time of block ${height} cannot be read here` };
  }
  const witnessOf = (ctx, firstLeg, signature) => (firstLeg ? escrowWitness({ escrow: ctx.first, path: 'fallback', signature }) : scriptPathWitness({ stack: [signature], script: ctx.change.leaf, controlBlock: ctx.change.controlBlock }));
  /**
   * THE FEE EVERY HOLDER READS ALIKE (kanban #7706): the start's own rate, at most PAYOUT_RATE_MOST, as a hold's spend and a liquidation escrow's pay it, times this spend's size.
   * No seat asks its own node for it: the bytes have to be the same. The ruling's other bound, twice a signer's own estimate, can only allow more than the start's rate.
   */
  const feeOf = (ctx, firstLeg) => { const witness = witnessOf(ctx, firstLeg, new Uint8Array(64)); return (paid) => ctx.rate * BigInt(payoutVsize({ ...paid, witness })); };
  async function build(ctx, w, cut, before, asked = null) {
    if (ctx.rate === null) return { ok: false, why: 'this seat has not read the fee rate of that slash start yet' };
    { const floor = relayFloor ? await relayFloor().catch(() => null) : null; if (floor !== null && Number(ctx.rate) < floor) return { ok: false, why: `this seat's node relays nothing under ${floor} sat/vB now, and the payout pays ${ctx.rate}` }; }
    const feeSats = feeOf(ctx, w.cur.firstLeg);
    const got = payoutOf(ctx.proofHex, w.cur.value * 1000n, w.paid, { nowMs: cut.atMs, asked, feeSats, before });
    if (!got) return { ok: false, why: 'no standing slash of that proof here' };
    if (got.deferred) return { ok: false, why: got.deferred };
    const waits = await closingWait(got.closing, { height: cut.height, timeAt: chainTimeAt, now });   // kanban #6149: no batch follows a closing one
    if (waits) return { ok: false, due: false, closingWaits: true, why: waits };
    const out = w.cur.firstLeg ? ctx.first : ctx.change;
    const spend = servedFilePayoutSpend({ escrow: { txid: fromHex(w.cur.txid).reverse(), vout: w.cur.vout, value: w.cur.value, leafHash: w.cur.firstLeg ? out.leaves.fallback : out.leafHash,
      sequence: w.cur.firstLeg ? clocks.fallbackBlocks : 0xfffffffd, script: out.script }, proofId: fromHex(ctx.proofHex), due: got.due, reservesMsat: got.reservesMsat, change: ctx.change, reserves: ctx.reserves, feeSats,
      leastRest: PAYOUT_DUST_SATS + feeOf(ctx, false)({ payees: 0, scriptBytes: 0 }) });
    if (!spend.ok) return { ...spend, claims: got.claims };
    if (!got.closing) {   // past the window every batch goes out
      const pays = spend.tx.outputs.slice(1, spend.paid.length + 1), fee = feeSats({ payees: pays.length, scriptBytes: pays.reduce((n, o) => n + o.script.length, 0) }), sum = pays.reduce((n, o) => n + o.value, 0n);
      if (payoutTooDear({ feeSats: fee, paidSats: sum })) return { ok: false, due: false, claims: got.claims, why: `a fee of ${fee} sat is over a tenth of the ${sum} sat it would pay: the claims wait for others, or for the closing payout` };
    }
    // EACH PAYMENT IS KEPT WITH ITS CLAIM KEY AND ROUND KEY (cross-family review finding 1, kanban #5247): the next batch takes them as paid even
    // when this seat no longer holds that claim's body, and with what the player signed, for a holder that missed the payout
    const byTicket = new Map(got.due.map((d) => [String(d.ticket), d])), sigOf = new Map((got.claims || []).map((c) => [c.id, c]));
    return { ...spend, claims: got.claims, paidKeys: spend.paid.map((t, i) => { const d = byTicket.get(String(t)) || {}, c = sigOf.get(String(t));
      return { ticket: String(t), claimKey: d.claimKey || null, player: d.player || null, msat: String(spend.tx.outputs[i + 1].value * 1000n), payTo: d.payTo, ...(c?.payTo === d.payTo && { sig: c.sig }) }; }) };
  }
  const opens = (w, tip) => payoutLegOpens({ firstLeg: w.cur.firstLeg, confHeight: w.cur.confHeight, tip, fallbackBlocks: clocks.fallbackBlocks });
  const kept = (ctx, txid) => !!db.prepare('SELECT 1 FROM sf_payouts WHERE start = ? AND txid = ?').get(ctx.start, txid);
  const keepRow = (ctx, cur, { txid, paid, changeVout, changeValue, closing }, signedAt = null) => kept(ctx, txid) || db.prepare('INSERT OR IGNORE INTO sf_payouts (start, seq, escrow_in, txid, paid, change_vout, change_value, closing, sent, signed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)')
    .run(ctx.start, rowsOf(ctx.start).length, cur.name, txid, JSON.stringify(paid), changeVout, changeValue === null ? null : Number(changeValue), closing ? 1 : 0, signedAt);
  function keep(ctx, w, b, tip) {
    const txid = display(toHex(parseTransaction(serializeSpend({ ...b.tx, witnesses: [[new Uint8Array(64)]] })).txid));
    keepRow(ctx, w.cur, { txid, paid: b.paidKeys || b.paid, changeVout: b.changeVout, changeValue: b.changeVout === null ? null : b.tx.outputs[b.changeVout].value, closing: b.closing }, tip);
    return txid;
  }
  // WHAT A HOLDER MISSED GOES WITH THE NEXT ASK (kanban #7706): it named a payout that is a row here, and the payments of it that it cannot explain
  const telling = new Map();   // start asked for -> { start, txid, claims, receipts }
  function tellNext(start, refused) {
    const missed = refused.map((r) => r.missed).filter(Boolean), row = missed.map((m) => db.prepare('SELECT * FROM sf_payouts WHERE txid = ?').get(m.txid)).find(Boolean);
    if (!row || !claims?.wire) { telling.delete(start); return; }
    const paid = JSON.parse(row.paid), at = [...new Set(missed.filter((m) => m.txid === row.txid).flatMap((m) => m.lacks))].filter((i) => paid[i]?.ticket).slice(0, MISSED_ASKED);
    const { proof_id: proofHex } = db.prepare('SELECT proof_id FROM slash_holds WHERE start = ?').get(row.start);
    telling.set(start, { start: row.start, txid: row.txid, claims: claims.wire(proofHex, at.map((i) => paid[i].ticket)), receipts: at.map((i) => ({ at: i, ticket: paid[i].ticket, payTo: paid[i].payTo, sig: paid[i].sig })) });
  }
  async function pass() {
    const done = [];
    const tip = await tipHeight();
    for (const r of db.prepare('SELECT start FROM slash_holds WHERE round_id IS NULL AND census_key IS NOT NULL ORDER BY height, start').all()) {
      const ctx = await contextOf(r.start).catch(() => null);
      if (!ctx?.firstAt || !heldKey(ctx.censusKey)) continue;
      const w = await walk(ctx);
      if (w.missed) log(`[served-file] the payout of ${ctx.start.slice(0, 16)} waits: ${w.wait}`);
      if (!w.cur || !opens(w, tip)) continue;
      const cut = await cutOffAt(tip);
      if (!cut.ok) { log(`[served-file] the payout of ${ctx.start.slice(0, 16)} waits: ${cut.why}`); continue; }
      const before = await beside(ctx.start, tip);
      if (before.wait) { log(`[served-file] the payout of ${ctx.start.slice(0, 16)} waits: ${before.wait}`); continue; }
      const b = await build(ctx, w, cut, before.list);
      if (!b.ok) { if (b.due !== false) log(`[served-file] the payout of ${ctx.start.slice(0, 16)} waits: ${b.why}`); continue; }
      const holders = (await holdersOf(toHex(ctx.censusKey), ctx.h.height)).map((x) => x.key);
      const threshold = thresholdOf(toHex(ctx.censusKey));
      if (!threshold) continue;
      const request = { kind: 'served-file-payout', start: ctx.start, escrow: w.cur.name, outputsId: b.outputsId, atHeight: tip, ...(b.claims && { claims: b.claims }), ...(telling.has(ctx.start) && { missed: telling.get(ctx.start) }), [OWN_ASK]: true };
      if (signedBeside(b, before.list, tip)) { log(`[served-file] the payout of ${ctx.start.slice(0, 16)} waits: ${SIGNED_BESIDE}`); continue; }
      asking.set(ctx.start, { leg: w.cur.name, tickets: b.paid.map(String) });
      let txid = null;
      const got = await gatherCensusSignature({ asker, request, digest: b.digest, publicKey: ctx.censusKey, threshold, urls: holders.filter((k) => k !== me).map(urlOf).filter(Boolean), generation: await signingGeneration({ keyHex: toHex(ctx.censusKey), generationAt, holdersOf, urlOf, me }), own: heldKey(ctx.censusKey) ? signer() : null, fetchFn })
        .then((x) => { if (x.ok) txid = keep(ctx, w, b, tip); return x; }).finally(() => asking.delete(ctx.start));
      tellNext(ctx.start, got.refused || []);
      if (!got.ok) {
        if (claims) await claims.learn(ctx.proofHex, got.refused);   // the next pass builds with them
        log(`[served-file] the payout of ${ctx.start.slice(0, 16)} was not signed: ${got.why}`); done.push({ start: ctx.start, ok: false, why: got.why });
        continue;
      }
      const witness = witnessOf(ctx, w.cur.firstLeg, got.signature);
      const raw = serializeSpend({ ...b.tx, witnesses: [witness] });
      let sent; try { sent = String(await send(toHex(raw))); } catch (e) { if (!ALREADY.test(e.message)) { log(`[served-file] the payout of ${ctx.start.slice(0, 16)} was not taken: ${String(e.message).slice(0, 200)}`); done.push({ start: ctx.start, ok: false, why: e.message }); continue; } sent = txid; }
      db.prepare('UPDATE sf_payouts SET sent = ? WHERE start = ? AND txid = ?').run(sent, ctx.start, txid);
      log(`#4894 [served-file] stakes paid back from ${ctx.start.slice(0, 16)}: ${b.paid.length} claim(s)${b.closing ? ', the rest to the reserves' : ''}: ${sent}`);
      done.push({ start: ctx.start, ok: true, txid: sent, paid: b.paid, closing: b.closing });
    }
    return done;
  }
  /** A HOLDER ASKED TO SIGN: the escrow is the one it reads, its leaf has opened, and its own list builds the very outputs named. */
  async function check(request) {
    const ctx = await contextOf(String(request.start || '').toLowerCase());
    if (!ctx?.firstAt) return { ok: false, why: 'this seat reads no confirmed SERVED_FOREIGN_FILE escrow for that start' };
    let w = await walk(ctx);
    // A PAYOUT IT MISSED: it takes the claims the asker names for it through the claim door's own checks, and reads the payout again
    const told = async (missed) => {
      const said = missed && request.missed?.txid === missed.txid ? request.missed : null, of = said && await contextOf(String(said.start));
      if (of && claims && Array.isArray(said.claims) && said.claims.length) await claims.take(of.proofHex, said.claims);
      return said;
    };
    { const said = await told(w.missed); if (said) w = await walk(ctx, said); }
    if (!w.cur) return { ok: false, why: w.wait || 'that escrow is spent to the end', ...(w.missed && { missed: w.missed }) };
    if (w.cur.name !== String(request.escrow)) return { ok: false, why: `this seat's escrow is ${w.cur.name.slice(0, 16)}, not that one` };
    const tip = await tipHeight();
    if (!opens(w, tip)) return { ok: false, why: 'that escrow\'s leaf has not opened yet' };
    // the asker's cut-off block: one this seat holds, at most CUT_OFF_LAG blocks below its tip (a stale ask is refused, the asker asks again)
    let at = tip;
    if (typeof chainTimeAt === 'function') {
      at = Number(request.atHeight);
      if (!Number.isSafeInteger(at) || at > tip) return { ok: false, why: `the cut-off block ${request.atHeight} is not on this seat's chain yet` };
      if (at < tip - CUT_OFF_LAG) return { ok: false, why: `the cut-off block ${at} is more than ${CUT_OFF_LAG} blocks below this seat's tip ${tip}` };
    }
    const cut = await cutOffAt(at);
    if (!cut.ok) return cut;
    let before = await beside(ctx.start, at);
    { const said = await told(before.missed); if (said) before = await beside(ctx.start, at, said); }
    if (before.wait) return { ok: false, why: before.wait, ...(before.missed && { missed: before.missed }) };
    // THE ASKER'S CLAIMS FIRST (kanban #6149): a holder that was down when one came takes it here, before it builds
    const took = claims && Array.isArray(request.claims) ? await claims.take(ctx.proofHex, request.claims) : null;
    if (took?.refused) return { ok: false, why: took.why };
    let b = await build(ctx, w, cut, before.list, took?.asked);
    const another = () => !b.ok || b.outputsId !== String(request.outputsId);
    // it insists on a claim only with the words of enough holders: one that has none leaves its list, and it builds again
    while (took && another() && await claims.unborne(ctx.proofHex, b.claims || [], took)) b = await build(ctx, w, cut, before.list, took.asked);
    if (b.closingWaits) return { ok: false, why: b.why };
    if (another()) {
      const refusal = took && claims.refusal(ctx.proofHex, b.claims || [], took);
      return { ok: false, ...(refusal || { why: b.ok ? 'this seat\'s own list builds other outputs' : b.why }) };
    }
    if (signedBeside(b, before.list, tip)) return { ok: false, why: SIGNED_BESIDE };
    if (!request[OWN_ASK]) keep(ctx, w, b, tip);   // its own ask is a row once enough signed: its share alone went to nobody
    return { ok: true, digest: b.digest, publicKey: ctx.censusKey };
  }
  const list = (start) => rowsOf(start).map((r) => ({ seq: r.seq, txid: r.txid, sent: r.sent, paid: JSON.parse(r.paid), closing: !!r.closing }));
  return { pass, check, list, contextOf, walk, besideStarts, besideSeen: (proofHex) => seen.get(proofHex) ?? [] };
}
