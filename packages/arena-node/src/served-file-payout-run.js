// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A SEAT PAYS THE STAKES BACK FROM A SERVED_FOREIGN_FILE ESCROW (kanban #4894, owner decisions 2026-12-14, spec 14810; served-file-payout.js).
// Each pass, for each slash with no round whose proof is SERVED_FOREIGN_FILE and whose fallback is confirmed: the escrow it stands at now (the
// fallback's escrow output, then each payout's change), the list due under SLASH_PAYOUT_RULE from this seat's own claims, and - for a holder of
// the census key, on its turn - the spend, signed by a threshold of holders who each rebuild it (kind 'served-file-payout') from the asker's claims
// and their own (served-file-claims.js).
// The first escrow waits its leaf's CSV (slash_fallback_blocks); every payout escrow after it pays SLASH_PAYOUT_BATCH_BLOCKS (6) blocks after it
// confirmed - a batch every 6 blocks for the claims come in since the last one (spec 14814 4', kept by ruling #5239 R3).
import { schnorr } from './schnorr.js';
import { slashEscrowOutput, escrowWitness } from '../../arena-protocol/src/slash-release.js';
import { payoutEscrowOutput, reservesOutput, servedFilePayoutSpend } from '../../arena-protocol/src/served-file-payout.js';
import { scriptPathWitness, serializeSpend } from '../../arena-protocol/src/bond-spend.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { SLASH_PAYOUT_BATCH_BLOCKS } from '../../arena-protocol/src/served-file.js';   // spec ruling #5239 R3
import { gatherCensusSignature } from './census-sign.js';

const display = (internal) => toHex(Uint8Array.from(fromHex(internal)).reverse());
/**
 * WHEN AN ESCROW LEG MAY BE SPENT (spec ruling #5239 R3): the fallback's escrow at its leaf's CSV, each payout's change escrow once it is
 * SLASH_PAYOUT_BATCH_BLOCKS deep - so the payouts come in batches every 6 blocks. `confHeight` the height it confirmed at, `tip` the tip now.
 */
export const payoutLegOpens = ({ firstLeg, confHeight, tip, fallbackBlocks }) => tip >= confHeight + (firstLeg ? fallbackBlocks : SLASH_PAYOUT_BATCH_BLOCKS) - 1;
const ALREADY = /txn-same-nonwitness-data-in-mempool|already in (the )?(mempool|block ?chain)|txn-already-known|txn-already-in-mempool|already known/i;

/**
 * `payoutOf(proofHex, escrowMsat, paid, { nowMs, asked })` -> { due: [{ ticket, payTo, msat, claimKey, player }], reservesMsat|null, claims,
 * notBeforeMs?, deferred? } or null: the server's list under the rule, `paid` what earlier spends carried here ([{ ticket, claimKey, player }]; a row from before
 * keeps bare ticket ids), `nowMs` the cut-off (chain time). `claims.take(proofHex, claims)`, `claims.unborne(proofHex, restsOn, took)` and
 * `claims.refusal(proofHex, restsOn, took)` a holder's steps with the asker's claims (server.js takeAskedClaims, bearInsisted),
 * `claims.learn(proofHex, refused)` the asker's with what the holders handed back. `chainTimeAt(height)` the median time of a block in ms (kanban #5247).
 * Everything else as slash-release-run hands its runs.
 */
export function createServedFilePayout({ asker = null, me, clocks, db, tweakPoint, tipHeight, txOut, fetchProof, judge, holdersOf, heldKey, thresholdOf, signer, urlOf,
  fetchFn = fetch, send, confirmedOf, payoutOf, claims = null, now = Date.now, log = () => {}, feeSats = 1000n, chainTimeAt = null }) {
  db.exec(`CREATE TABLE IF NOT EXISTS sf_payouts (start TEXT NOT NULL, seq INTEGER NOT NULL, escrow_in TEXT NOT NULL, txid TEXT NOT NULL, paid TEXT NOT NULL, change_vout INTEGER, change_value INTEGER, closing INTEGER NOT NULL,
    sent TEXT, PRIMARY KEY (start, seq))`);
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
    const at = conf.table.outputs.findIndex((o) => o.pays === 'escrow');
    if (at < 0) { contexts.set(start, null); return null; }
    const censusKey = fromHex(h.census_key);
    const first = slashEscrowOutput({ censusKey, fallbackBlocks: clocks.fallbackBlocks }, { tweakPoint });
    // the claims the fallback paid, with the round key its table names (the claim key comes from the claim body held here, served-file.js slashPaidKeys)
    const ctx = { start, h, proofHex: h.proof_id, censusKey, first, paidByFallback: (conf.table.entries || []).map((x) => ({ ticket: toHex(x.entryId), player: x.playerPubkey ? toHex(x.playerPubkey) : null })), firstAt: { txid: conf.txid, vout: at + 1, value: BigInt(conf.table.outputs[at].value) },
      change: payoutEscrowOutput({ censusKey }, { tweakPoint }), reserves: reservesOutput({ censusKey }, { tweakPoint }) };
    contexts.set(start, ctx);
    return ctx;
  }
  const rowsOf = (start) => db.prepare('SELECT * FROM sf_payouts WHERE start = ? ORDER BY seq').all(start);
  /**
   * Where the escrow stands: { cur: { txid display, vout, value, confHeight, firstLeg, name }, paid: [ids] } or { wait } / { done }. A kept spend counts once the
   * chain holds it (its change confirmed, or spent by a later kept spend); a spend that was built or checked and never landed is passed over.
   */
  async function walk(ctx) {
    // the claims the fallback itself paid (owner decision 2026-12-14): its table's entries, by ticket id
    const rows = rowsOf(ctx.start), paid = [...ctx.paidByFallback];
    let cur = { ...ctx.firstAt, firstLeg: true, name: `${ctx.firstAt.txid}:${ctx.firstAt.vout}` };
    for (const r of rows) {
      if (r.escrow_in !== cur.name) continue;
      if (r.change_vout === null) {
        const gone = !(await txOut(cur.txid, cur.vout).catch(() => null));
        if (gone && r.sent) return { done: true, paid: [...paid, ...JSON.parse(r.paid)] };
        continue;
      }
      const next = `${r.txid}:${r.change_vout}`;
      const o = await txOut(r.txid, r.change_vout).catch(() => null);
      if (!(o && o.confirmations > 0) && !rows.some((x) => x.escrow_in === next && x.sent)) continue;
      paid.push(...JSON.parse(r.paid));
      cur = { txid: r.txid, vout: r.change_vout, value: BigInt(r.change_value), firstLeg: false, name: next };
    }
    const got = await txOut(cur.txid, cur.vout).catch(() => null);
    if (!got || !(got.confirmations > 0)) return { wait: `the escrow ${cur.name.slice(0, 16)} is not confirmed here`, paid };
    const tip = await tipHeight();
    return { cur: { ...cur, confHeight: tip - got.confirmations + 1 }, paid };
  }
  /**
   * THE EVALUATION CUT-OFF FROM THE CHAIN (cross-family review finding 3, kanban #5247): the median time of the block at `height` - the asker's tip,
   * named in its request, so every holder judges the window's end at the same moment. A run with no chain time reader (tests) takes its clock.
   */
  async function cutOffAt(height) {
    if (typeof chainTimeAt !== 'function') return { ok: true, atMs: now() };
    let ms = null; try { ms = Number(await chainTimeAt(height)); } catch { ms = null; }
    return Number.isFinite(ms) && ms > 0 ? { ok: true, atMs: ms } : { ok: false, why: `the median time of block ${height} cannot be read here` };
  }
  function build(ctx, w, atMs, asked = null) {
    const got = payoutOf(ctx.proofHex, w.cur.value * 1000n, w.paid, { nowMs: atMs, asked });
    if (!got) return { ok: false, why: 'no standing slash of that proof here' };
    if (got.deferred) return { ok: false, why: got.deferred };
    // THE CLOSING LIST BY THIS SEAT'S CLOCK TOO (kanban #6149): the cut-off is chain time, which may run ahead, and no batch follows a closing one
    if (got.notBeforeMs && now() < got.notBeforeMs) return { ok: false, due: false, closingWaits: true, why: `the closing payout waits until ${new Date(got.notBeforeMs).toISOString()} by this seat's clock` };
    const out = w.cur.firstLeg ? ctx.first : ctx.change;
    const spend = servedFilePayoutSpend({ escrow: { txid: fromHex(w.cur.txid).reverse(), vout: w.cur.vout, value: w.cur.value, leafHash: w.cur.firstLeg ? out.leaves.fallback : out.leafHash,
      sequence: w.cur.firstLeg ? clocks.fallbackBlocks : 0xfffffffd, script: out.script }, proofId: fromHex(ctx.proofHex), due: got.due, reservesMsat: got.reservesMsat, change: ctx.change, reserves: ctx.reserves, feeSats });
    if (!spend.ok) return { ...spend, claims: got.claims };
    // EACH PAYMENT IS KEPT WITH ITS CLAIM KEY AND ROUND KEY (cross-family review finding 1, kanban #5247): the next batch takes them as paid even
    // when this seat no longer holds that claim's body
    const byTicket = new Map(got.due.map((d) => [String(d.ticket), d]));
    return { ...spend, claims: got.claims, paidKeys: spend.paid.map((t) => { const d = byTicket.get(String(t)) || {}; return { ticket: String(t), claimKey: d.claimKey || null, player: d.player || null }; }) };
  }
  const opens = (w, tip) => payoutLegOpens({ firstLeg: w.cur.firstLeg, confHeight: w.cur.confHeight, tip, fallbackBlocks: clocks.fallbackBlocks });
  function keep(ctx, w, b) {
    const txid = display(toHex(parseTransaction(serializeSpend({ ...b.tx, witnesses: [[new Uint8Array(64)]] })).txid));
    const back = b.tx.outputs.findIndex((o, i) => i > 0 && toHex(o.script) === toHex(ctx.change.script));
    if (db.prepare('SELECT 1 FROM sf_payouts WHERE start = ? AND txid = ?').get(ctx.start, txid)) return txid;
    db.prepare('INSERT OR IGNORE INTO sf_payouts (start, seq, escrow_in, txid, paid, change_vout, change_value, closing, sent) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)')
      .run(ctx.start, rowsOf(ctx.start).length, w.cur.name, txid, JSON.stringify(b.paidKeys || b.paid), back >= 0 ? back : null, back >= 0 ? Number(b.tx.outputs[back].value) : null, b.closing ? 1 : 0);
    return txid;
  }
  async function pass() {
    const done = [];
    const tip = await tipHeight();
    for (const r of db.prepare('SELECT start FROM slash_holds WHERE round_id IS NULL AND census_key IS NOT NULL').all()) {
      const ctx = await contextOf(r.start).catch(() => null);
      if (!ctx || !heldKey(ctx.censusKey)) continue;
      const w = await walk(ctx);
      if (!w.cur || !opens(w, tip)) continue;
      const cut = await cutOffAt(tip);
      if (!cut.ok) { log(`[served-file] the payout of ${ctx.start.slice(0, 16)} waits: ${cut.why}`); continue; }
      const b = build(ctx, w, cut.atMs);
      if (!b.ok) { if (b.due !== false) log(`[served-file] the payout of ${ctx.start.slice(0, 16)} waits: ${b.why}`); continue; }
      const holders = (await holdersOf(toHex(ctx.censusKey), ctx.h.height)).map((x) => x.key);
      const threshold = thresholdOf(toHex(ctx.censusKey));
      if (!threshold) continue;
      const request = { kind: 'served-file-payout', start: ctx.start, escrow: w.cur.name, outputsId: b.outputsId, atHeight: tip, ...(b.claims && { claims: b.claims }) };
      const got = await gatherCensusSignature({ asker, request, digest: b.digest, publicKey: ctx.censusKey, threshold, urls: holders.filter((k) => k !== me).map(urlOf).filter(Boolean), own: heldKey(ctx.censusKey) ? signer() : null, fetchFn });
      if (!got.ok) {
        if (claims) await claims.learn(ctx.proofHex, got.refused);   // the next pass builds with them
        log(`[served-file] the payout of ${ctx.start.slice(0, 16)} was not signed: ${got.why}`); done.push({ start: ctx.start, ok: false, why: got.why });
        continue;
      }
      const witness = w.cur.firstLeg ? escrowWitness({ escrow: ctx.first, path: 'fallback', signature: got.signature }) : scriptPathWitness({ stack: [got.signature], script: ctx.change.leaf, controlBlock: ctx.change.controlBlock });
      const raw = serializeSpend({ ...b.tx, witnesses: [witness] });
      const txid = keep(ctx, w, b);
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
    if (!ctx) return { ok: false, why: 'this seat reads no confirmed SERVED_FOREIGN_FILE escrow for that start' };
    const w = await walk(ctx);
    if (!w.cur) return { ok: false, why: w.wait || 'that escrow is spent to the end' };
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
    // THE ASKER'S CLAIMS FIRST (kanban #6149): a holder that was down when one came takes it here, before it builds
    const took = claims && Array.isArray(request.claims) ? await claims.take(ctx.proofHex, request.claims) : null;
    if (took?.refused) return { ok: false, why: took.why };
    let b = build(ctx, w, cut.atMs, took?.asked);
    const another = () => !b.ok || b.outputsId !== String(request.outputsId);
    // it insists on a claim only with the words of enough holders: one that has none leaves its list, and it builds again
    while (took && another() && await claims.unborne(ctx.proofHex, b.claims || [], took)) b = build(ctx, w, cut.atMs, took.asked);
    if (b.closingWaits) return { ok: false, why: b.why };
    if (another()) {
      const refusal = took && claims.refusal(ctx.proofHex, b.claims || [], took);
      return { ok: false, ...(refusal || { why: b.ok ? 'this seat\'s own list builds other outputs' : b.why }) };
    }
    keep(ctx, w, b);
    return { ok: true, digest: b.digest, publicKey: ctx.censusKey };
  }
  const list = (start) => rowsOf(start).map((r) => ({ seq: r.seq, txid: r.txid, sent: r.sent, paid: JSON.parse(r.paid), closing: !!r.closing }));
  return { pass, check, list, contextOf, walk };
}
