// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A SEAT'S SIDE OF AN EARLY RESEAT (kanban #4455, spec ruling #4455 comment 13599; the rules in arena-protocol/src/early-reseat.js).
//
// What a seat keeps and does:
//  - its own STALLED word for a table seating whose claim-key epoch FAILED here (dkg.js stalledOf), signed once with its tip height, and the
//    words of the other members it pulled (GET /claim-key-stalled?table=) - each checked: signed by a member of the seating it names, and
//    that seating the table's (this seat's own committee, a reseat it holds, or a settlement certificate the word carries that verifies
//    against this seat's own draw of the table);
//  - the TRIGGER (f+1 words for one key epoch), and once the chain holds the block at H (and, during the roll, that block's time is at or
//    past EARLY_RESEAT_FROM_MS - decided by the chain, never by this seat's clock): the draw on the census and the seed of the block at D
//    (H itself, or during the roll the first multiple of 6 at or above H whose block is at or past the activation - words signed before it
//    stay valid), less the excluded - kept once per (table, H) in early_reseats, never recomputed after;
//  - the key scope of each reseat seating (epochOf: its DKG base is tagged by table and H - epoch 0 of its own scope);
//  - GET /reseat?table=: every reseat of the table it holds, each signed by this seat (a page counts the new seating's signatures, rule 7).
// server.js wires it: makeClaimKey signs the word when an epoch fails, a minute's pass pulls words and evaluates, the roster's seatedFor
// seats a reseated table's rounds without entries by the newest reseat, and those rounds are written in again (their key made at once).
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { TWO_ZERO_VERSION } from '../../arena-protocol/src/constants.js';
import { epochId } from '../../arena-protocol/src/dkg.js';
import { claimKeyAttestationId, decodeClaimKeyAttestation, claimKeyIsAttested, SIGNED_ATTESTATION_BYTES } from '../../arena-protocol/src/claim-key.js';
import { binaryUpTo, textUpTo } from './peer-read.js';   // kanban #4829
import { makeStalled, stalledValid, reseatTrigger, reseatSeed, drawReseat, reseatDigest, reseatScopeBase, wordsSeatingProved, RESEATS_KEPT, RESEAT_GRID }
  from '../../arena-protocol/src/early-reseat.js';

/**
 * THE ROLL GUARD (the owner's "safe during a seat-by-seat roll"): an early reseat takes effect only at an H whose block's time is at or past
 * this (2026-12-06 09:00Z; ARENA_EARLY_RESEAT_FROM_MS) - every seat reads the same block, so seats rolled before it agree, and a seat
 * still on older code seats nobody anew (it never holds words). The f+1 signed words are the other half: no seat reseats on its own view.
 */
/** RULED #4456: a table whose rounds are protocol 40+ runs the early reseat with no date read. */
export const tableRunsTwoZero = (contract) => !!contract && Number.isFinite(Number(contract.protocolVersion)) && Number(contract.protocolVersion) >= TWO_ZERO_VERSION;
export const EARLY_RESEAT_FROM_MS = Date.UTC(2026, 11, 6, 9, 0, 0);
export function earlyReseatFromMs(env = process.env) {
  const v = env.ARENA_EARLY_RESEAT_FROM_MS;
  return v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : EARLY_RESEAT_FROM_MS;
}
/**
 * kanban #4470 (spec ruling #4470 comment 13636 (ii)): A FORMED KEY THAT THRESHOLD SEATS WILL NOT STAND BEHIND IS STALLED TOO. Live
 * 2026-12-06: table 86baea2b's key formed among five with an outside 2026.1.9.31 holder that never attests - four of the five attestations a
 * page needs, for hours, and the epoch never FAILED, so no STALLED word and no early reseat. A seated member that holds its share and for
 * UNATTESTED_MS (30 min) on end cannot gather threshold attestations of the key (GET /claim-key at each holder, the page's check) signs
 * STALLED for that key epoch, its absent set the holders from which it got no valid attestation in those minutes. The word's signed bytes
 * are #4455's: `kind` ('unattested') rides beside it unsigned and decides nothing - the trigger, H, exclusion and draw are #4455 rules 3-7
 * for either kind, so a seat still on 2005131ad takes these words and draws the same reseat.
 */
export const UNATTESTED_MS = 30 * 60000;
export function unattestedMs(env = process.env) {
  const v = env.ARENA_CLAIM_KEY_UNATTESTED_MS;
  return v !== undefined && v !== '' && Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : UNATTESTED_MS;
}
/**
 * kanban #4470: ASK EACH HOLDER FOR ITS ATTESTATION of a round's claim key (GET /claim-key?round=, the page's check): the members (hex)
 * whose answer is a valid signed attestation of exactly this round and key, of the served key epoch (x-claim-key-epoch; a seat on older
 * code names none and is read as epoch 0) -> Map hex -> its 64-byte signature. No answer, an error, a 409 or another key: not attested.
 * `pairs` [{ url, key }].
 */
export async function gatherAttests({ fetcher = fetch, pairs, ridHex, claimPkHex, keyEpoch = 0, verify, timeoutMs = 5000 }) {
  const by = new Map();
  const got = await Promise.allSettled((pairs || []).map(async ({ url, key }) => {
    const r = await fetcher(`${String(url).replace(/(?<!\/)\/+$/, '')}/claim-key?round=${ridHex}`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!r.ok) { try { await r.body?.cancel(); } catch { /* dropped */ } return null; }
    // kanban #4829: one seated member answered an endless (or gzip-bombed) body and this seat held all of it, every pass, for every paid
    // table, before the length check - an attestation is SIGNED_ATTESTATION_BYTES, so a longer answer is dropped as soon as it passes them
    let bytes;
    try { bytes = new Uint8Array(await binaryUpTo(r, SIGNED_ATTESTATION_BYTES)); } catch { return null; }
    if (bytes.length !== SIGNED_ATTESTATION_BYTES) return null;
    const e = Number(r.headers.get('x-claim-key-epoch'));
    if ((Number.isInteger(e) && e >= 0 ? e : 0) !== keyEpoch) return null;
    const at = decodeClaimKeyAttestation(bytes.subarray(0, 100));
    const signer = toHex(at.signerNodePubkey);
    if (toHex(at.roundId) !== ridHex || toHex(at.claimPk) !== claimPkHex) return null;
    if (key && (typeof key === 'string' ? key : toHex(key)) !== signer) return null;
    if (!verify(bytes.subarray(100), claimKeyAttestationId(at), at.signerNodePubkey)) return null;
    return { signer, signature: bytes.subarray(100) };
  }));
  for (const g of got) if (g.status === 'fulfilled' && g.value && !by.has(g.value.signer)) by.set(g.value.signer, g.value.signature);
  return by;
}
/** The most words one table keeps (a seating is 7 members, a few key epochs, a few seatings) and one answer carries. */
export const WORDS_PER_TABLE = 256;
/**
 * kanban #4572: THE MOST WORDS ONE SIGNER HAS KEPT PER TABLE SEATING. A word needs no proof that its epoch failed, so one seated member
 * could sign 256 words for invented key epochs, fill the table's cap through honest pulls, and keep out every honest word (this seat's own
 * too) when a real epoch then FAILS - no f+1 trigger, no early reseat, the table VOID. Each signer keeps at most this many key epochs of a
 * seating (the first valid ones), and this seat's own word is always kept: one member's words never keep out another member's.
 */
export const WORDS_PER_SIGNER = 8;
/**
 * kanban #4578: HOW FAR PAST THIS SEAT'S TIP A STALLED WORD'S TIP MAY LIE AND STILL COUNT. A word's tip is its signer's say alone, and the
 * trigger's H is the highest tip of the canonical f+1 words (the lowest signer keys): two colluding members signing tip 0xfffffff0 set
 * H ~2^32, every honest seat waited for that block for ever and the table stayed VOID. A word signed more than this many blocks past this
 * seat's own chain does not count here (kept, never read into the trigger); an honest seat's tip is never that far ahead.
 */
export const STALLED_TIP_AHEAD = 2 * RESEAT_GRID;
const WORDS_ANSWER_MAX = 256 * 1024;

const sortedHex = (list) => [...(list || [])].map((k) => (typeof k === 'string' ? k.toLowerCase() : toHex(k))).sort();

export function createEarlyReseat({ db, me, sign, verify, fetcher = fetch, seats = () => [], tipHeight = null, blockHashAt = null, blockTimeAt = null,
  censusEntriesAt = null, fromMs = earlyReseatFromMs(), shortMs = unattestedMs(), log = (s) => console.log(s) }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS claim_key_stalled (anchor TEXT NOT NULL, scope INTEGER NOT NULL, base TEXT NOT NULL, key_epoch INTEGER NOT NULL,
      signer TEXT NOT NULL, word TEXT NOT NULL, PRIMARY KEY (anchor, scope, base, key_epoch, signer));
    CREATE TABLE IF NOT EXISTS early_reseats (anchor TEXT NOT NULL, h INTEGER NOT NULL, scope INTEGER NOT NULL, body TEXT NOT NULL,
      PRIMARY KEY (anchor, h));
    CREATE TABLE IF NOT EXISTS early_reseats_set_aside (anchor TEXT NOT NULL, h INTEGER NOT NULL, block_hash TEXT NOT NULL, chain_hash TEXT NOT NULL,
      body TEXT NOT NULL, PRIMARY KEY (anchor, h, block_hash));
    CREATE TABLE IF NOT EXISTS claim_key_attested_runs (anchor TEXT NOT NULL, base TEXT NOT NULL, key_epoch INTEGER NOT NULL,
      from_tip INTEGER NOT NULL, to_tip INTEGER NOT NULL, PRIMARY KEY (anchor, base, key_epoch, from_tip));
  `);
  const meHex = toHex(me);
  // node set (sorted hex joined) -> { anchor, H }: the seatings of the early reseats held, for their key scope
  const scopes = new Map();
  const bases = new Map();
  const records = new Map();    // anchor hex -> [record] by H
  for (const r of db.prepare('SELECT anchor, h, body FROM early_reseats ORDER BY h').all()) {
    let body; try { body = JSON.parse(r.body); } catch { continue; }
    remember(body);
  }
  function remember(body) {
    const list = records.get(body.anchor) || [];
    if (!list.some((x) => x.H === body.H)) list.push(body);
    list.sort((a, b) => a.H - b.H);
    records.set(body.anchor, list);
    scopes.set(sortedHex(body.seated.settlement).join(), { anchor: body.anchor, H: body.H });
  }
  // `${anchor}:${scope}:${keyEpoch}` -> why no reseat came of a trigger (kept in memory: asked again after a restart); a verdict of a draw
  // is { why, D, hash }, held to the block it was drawn on (kanban #4713)
  const noop = new Map();

  /**
   * A KEPT RESEAT WHOSE DRAW BLOCK WAS REORGED AWAY (kanban #4464): drawn at 0 confirmations, a one-block reorg of D left two seats on two
   * reseats of one table (seed and digest differ), and the seat on the orphaned block never drew again - the table stayed VOID. Each pass
   * reads block D again; a record whose hash this seat's chain no longer holds there is set aside (kept in early_reseats_set_aside, never
   * served) and the trigger is drawn again on the chain's block, so every seat holding the words keeps the reseat drawn on the block its chain holds.
   */
  async function dropReorged(anchorHex) {
    if (typeof blockHashAt !== 'function') return;
    for (const r of [...reseatsOf(anchorHex)]) {
      let h = null; try { h = await blockHashAt(Number(r.drawAt ?? r.H)); } catch { h = null; }
      if (!h || !/^[0-9a-f]{64}$/.test(String(h)) || String(h) === r.blockHash) continue;
      if (!setAside(anchorHex, r, String(h))) continue;
      log(`[reseat] table ${anchorHex.slice(0, 16)}: the early reseat at ${r.H} was drawn on block ${r.blockHash.slice(0, 16)}, and this chain holds ${String(h).slice(0, 16)} at ${r.drawAt ?? r.H} now - set aside, drawn again (kanban #4464)`);
    }
  }
  /** A kept reseat moved to early_reseats_set_aside (never served, never deleted): out of the records, its scope and the table's noop notes dropped. */
  function setAside(anchorHex, r, chainHash) {
    try {
      db.prepare('INSERT OR IGNORE INTO early_reseats_set_aside (anchor, h, block_hash, chain_hash, body) VALUES (?, ?, ?, ?, ?)')
        .run(anchorHex, r.H, r.blockHash, chainHash, JSON.stringify(r));
      db.prepare('DELETE FROM early_reseats WHERE anchor = ? AND h = ?').run(anchorHex, r.H);
    } catch { return false; }
    records.set(anchorHex, reseatsOf(anchorHex).filter((x) => x !== r));
    const key = sortedHex(r.seated.settlement).join();
    const s = scopes.get(key);
    if (s && s.anchor === anchorHex && s.H === r.H) { scopes.delete(key); bases.delete(key); }
    for (const k of [...noop.keys()]) if (k.startsWith(`${anchorHex}:`)) noop.delete(k);
    return true;
  }
  /**
   * TWO TRIGGERS AT ONE H (kanban #5367): the order of the reseats a table's words can make at the same H, the same at every seat - the
   * reseat of the table's own seating (scope 0) before a link on an earlier reseat, then the lower base. Before, a seat drew the group it
   * met first (its own words first) and kept it under (table, H) for good: live 2026-12-17 the 3 seats that had signed a link's words kept
   * the link, 11 seats and the page the scope-0 reseat.
   */
  const ranksBefore = (a, b) => (a.scope !== b.scope ? a.scope < b.scope : String(a.base) < String(b.base));

  /** THE DKG BASE ID OF A COMMITTEE (Dkg epochOf): an early reseat's seating is epoch 0 of its own scope, every other its plain epoch id. */
  function epochOf(nodes) {
    const key = sortedHex(nodes).join();
    const s = scopes.get(key);
    if (!s) return epochId(nodes);
    if (!bases.has(key)) bases.set(key, reseatScopeBase(nodes, s.anchor, s.H));
    return bases.get(key);
  }
  const reseatsOf = (anchorHex) => records.get(anchorHex) || [];
  const latest = (anchorHex) => { const l = reseatsOf(anchorHex); return l.length ? l[l.length - 1] : null; };
  /** The reseat whose settlement seating is exactly these members (sorted hex), or null. */
  const recordOfNodes = (anchorHex, nodesHex) => reseatsOf(anchorHex).find((r) => sortedHex(r.seated.settlement).join() === sortedHex(nodesHex).join()) || null;
  /** The key scope of a table seating: H of the reseat that seated it, 0 for the table's own. */
  const scopeOf = (anchorHex, nodesHex) => { const r = recordOfNodes(anchorHex, nodesHex); return r ? r.H : 0; };

  // kanban #4572: this seat's own words first, then the lowest key epochs - the cut of an answer never drops them
  const wordsOf = (anchorHex) => db.prepare('SELECT word FROM claim_key_stalled WHERE anchor = ? ORDER BY (signer = ?) DESC, key_epoch, signer LIMIT ?')
    .all(anchorHex, meHex, WORDS_PER_TABLE)
    .map((r) => { try { return JSON.parse(r.word); } catch { return null; } }).filter(Boolean);
  const countOf = (anchorHex) => db.prepare('SELECT count(*) AS n FROM claim_key_stalled WHERE anchor = ?').get(anchorHex).n;
  const countBySigner = (w) => db.prepare('SELECT count(*) AS n FROM claim_key_stalled WHERE anchor = ? AND scope = ? AND base = ? AND signer = ?')
    .get(w.anchor, w.scope, w.base, w.signer).n;
  function keepWord(w) {
    // kanban #4572: a cap per signer and seating; this seat's own word is kept even when the table's cap is full
    // kanban #4777: AN EQUIVOCATING SIGNER. A member that signs two valid words for one (table, scope, base, key epoch) differing only in its
    // self-declared tip (100 to some seats, 160 to the rest) split honest seats over two reseats of one table (H 102 and 162, two digests,
    // neither at threshold - the table VOID): each seat kept the first word it saw. Every seat now keeps, of one signer's words for one key
    // epoch, the LEAST by (tip, then signature hex) - an order alone, the same at every seat whatever the order of arrival - and serves that
    // one (GET /claim-key-stalled), so the word that wins spreads with the pulls. The lower tip is the one to keep: a seat holding the
    // higher one waits for a later block, while the lower word reaches it. An honest member signs once (signWord), so never meets this.
    const had = db.prepare('SELECT word FROM claim_key_stalled WHERE anchor = ? AND scope = ? AND base = ? AND key_epoch = ? AND signer = ?')
      .get(w.anchor, w.scope, w.base, w.keyEpoch, w.signer);
    if (had) {
      let old = null; try { old = JSON.parse(had.word); } catch { old = null; }
      const lower = !old || !Number.isInteger(old.tip) || w.tip < old.tip || (w.tip === old.tip && String(w.sig) < String(old.sig));
      if (!lower) return false;
      log(`[reseat] table ${String(w.anchor).slice(0, 16)}: member ${w.signer.slice(0, 8)} signed two STALLED words for key epoch ${w.keyEpoch} (tips ${old?.tip} and ${w.tip}) - the lower kept (kanban #4777)`);
      return db.prepare('UPDATE claim_key_stalled SET word = ? WHERE anchor = ? AND scope = ? AND base = ? AND key_epoch = ? AND signer = ?')
        .run(JSON.stringify(w), w.anchor, w.scope, w.base, w.keyEpoch, w.signer).changes > 0;
    }
    if (w.signer !== meHex && (countOf(w.anchor) >= WORDS_PER_TABLE || countBySigner(w) >= WORDS_PER_SIGNER)) return false;
    return db.prepare('INSERT OR IGNORE INTO claim_key_stalled (anchor, scope, base, key_epoch, signer, word) VALUES (?, ?, ?, ?, ?, ?)')
      .run(w.anchor, w.scope, w.base, w.keyEpoch, w.signer, JSON.stringify(w)).changes > 0;
  }
  const ownWordOf = (anchorHex, scope, base, keyEpoch) => {
    const r = db.prepare('SELECT word FROM claim_key_stalled WHERE anchor = ? AND scope = ? AND base = ? AND key_epoch = ? AND signer = ?').get(anchorHex, scope, base, keyEpoch, meHex);
    try { return r ? JSON.parse(r.word) : null; } catch { return null; }
  };

  /**
   * THIS SEAT'S STALLED WORD (ruling 2) for a table seating whose key epoch FAILED here: `stall` dkg.stalledOf's answer, `nodes` the seating,
   * `cert`/`certIndex` the settlement certificate this seat holds of it (evidence beside the word, not signed). Signed once per
   * (table, scope, base, epoch) with the tip height at that moment; answers the word kept.
   */
  async function signWord({ anchorHex, nodes, stall, cert = null, certIndex = 0 }) {
    const nodesHex = sortedHex(nodes);
    const scope = scopeOf(anchorHex, nodesHex);
    const base = toHex(reseatScopeBase(nodesHex, anchorHex, scope));
    const had = ownWordOf(anchorHex, scope, base, stall.keyEpoch);
    if (had) return had;
    if (typeof tipHeight !== 'function') return null;
    let tip; try { tip = Number(await tipHeight()); } catch { return null; }
    if (!Number.isInteger(tip) || tip < 0) return null;
    const w = makeStalled({ anchor: anchorHex, scope, keyEpoch: stall.keyEpoch, tip, nodes: nodesHex, absent: stall.absent, signer: meHex }, sign);
    if (cert) { w.cert = cert; w.certIndex = certIndex || 0; }
    if (stall.kind === 'unattested') w.kind = 'unattested';   // kanban #4470: beside the word, not signed (the trigger reads either kind alike)
    if (keepWord(w)) log(stall.kind === 'unattested'
      ? `[reseat] table ${anchorHex.slice(0, 16)}: key epoch ${stall.keyEpoch} of its seating${scope ? ` (scope ${scope})` : ''} formed but stayed below threshold attestations `
        + `${Math.round(shortMs / 60000)} min here - signed STALLED (unattested) at tip ${tip}, ${stall.absent.length} holder(s) never attested (${stall.absent.map((k) => k.slice(0, 8)).join(', ') || 'none'}) (kanban #4470)`
      : `[reseat] table ${anchorHex.slice(0, 16)}: key epoch ${stall.keyEpoch} of its seating${scope ? ` (scope ${scope})` : ''} FAILED here - signed STALLED at tip ${tip}, `
      + `${stall.absent.length} member(s) did not take part (${stall.absent.map((k) => k.slice(0, 8)).join(', ') || 'none'}) (kanban #4455)`);
    return ownWordOf(anchorHex, scope, base, stall.keyEpoch);
  }

  /**
   * kanban #4470 (ruling 13636 (ii)): ONE PASS OF A SEATED MEMBER'S WATCH OVER THE KEY IT HOLDS. `attestedBy` the holders whose valid
   * attestation came this pass (gatherAttests, this seat included), `attested` whether the page's count (claimKeyIsAttested) stands now.
   * Attested: the watch of that key ends, and the tip is noted (a reseat whose H is later than it does not run here - "a key that reaches
   * threshold attests before the reseat's H is mined stops the reseat at that seat"). Short: counted from the first short pass, the
   * attesters of every pass gathered; UNATTESTED_MS short on end -> { stall: { keyEpoch, absent, kind: 'unattested' } } (absent = the
   * holders, not this seat, that never attested in those minutes), which the caller signs with signWord. Else { short: since } / { attested }.
   */
  const unattested = new Map();   // `${anchor}|${claimPk}` -> { since, by: Set }
  /**
   * kanban #4821: THE TIPS AT WHICH THIS SEAT SAW THE KEY AT THRESHOLD ATTESTATIONS, KEPT ON DISK AS RUNS. Before, only the LAST such tip was
   * kept, in memory: the watch runs right before evaluate on every pass, so once block H was mined it wrote a tip >= H and the guard below
   * never held - two colluders releasing their STALLED words after H (or an honest seat restarting after H) reseated a healthy, attested
   * table and left its honest holders out. Now each unbroken stretch of attested passes is a run [from_tip, to_tip] in
   * claim_key_attested_runs (a pass short of threshold, or a restart, ends it; a new run starts at the next attested pass), never
   * overwritten, and the guard asks whether any run meets [lowest canonical word tip, H). At most ATTESTED_RUNS_KEPT runs per key, the newest.
   */
  const ATTESTED_RUNS_KEPT = 64;
  const openRun = new Map();      // `${anchor}|${base}|${keyEpoch}` -> from_tip of the run the last pass extended (memory: a restart ends it)
  function noteAttested(anchorHex, base, keyEpoch, tip) {
    const k = `${anchorHex}|${base}|${keyEpoch}`;
    const from = openRun.get(k);
    if (Number.isInteger(from) && from <= tip) {
      db.prepare('UPDATE claim_key_attested_runs SET to_tip = max(to_tip, ?) WHERE anchor = ? AND base = ? AND key_epoch = ? AND from_tip = ?').run(tip, anchorHex, base, keyEpoch, from);
      return;
    }
    db.prepare('INSERT INTO claim_key_attested_runs (anchor, base, key_epoch, from_tip, to_tip) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET to_tip = max(to_tip, excluded.to_tip)')
      .run(anchorHex, base, keyEpoch, tip, tip);
    openRun.set(k, tip);
    if (openRun.size > 4096) openRun.delete(openRun.keys().next().value);
    db.prepare(`DELETE FROM claim_key_attested_runs WHERE anchor = ? AND base = ? AND key_epoch = ? AND from_tip NOT IN
      (SELECT from_tip FROM claim_key_attested_runs WHERE anchor = ? AND base = ? AND key_epoch = ? ORDER BY from_tip DESC LIMIT ?)`)
      .run(anchorHex, base, keyEpoch, anchorHex, base, keyEpoch, ATTESTED_RUNS_KEPT);
  }
  /** kanban #4821: did this seat see a key of this seating (one key epoch, or any with keyEpoch null) at threshold attestations at a tip in [lo, hi)? */
  const attestedWithin = (anchorHex, base, keyEpoch, lo, hi) => !!db.prepare(
    `SELECT 1 FROM claim_key_attested_runs WHERE anchor = ? AND base = ? ${keyEpoch === null ? '' : 'AND key_epoch = ?'} AND from_tip < ? AND to_tip >= ? LIMIT 1`)
    .get(...(keyEpoch === null ? [anchorHex, base, hi, lo] : [anchorHex, base, keyEpoch, hi, lo]));
  function attestStep({ anchorHex, nodes, keyEpoch, claimPkHex, holders, attestedBy, attested, nowMs, tip = null }) {
    const k = `${anchorHex}|${claimPkHex}`;
    const nodesHex = sortedHex(nodes);
    const runBase = () => toHex(reseatScopeBase(nodesHex, anchorHex, scopeOf(anchorHex, nodesHex)));
    if (attested) {
      unattested.delete(k);
      if (Number.isInteger(tip) && tip >= 0) noteAttested(anchorHex, runBase(), keyEpoch, tip);   // kanban #4821: kept on disk, never overwritten
      return { attested: true };
    }
    openRun.delete(`${anchorHex}|${runBase()}|${keyEpoch}`);   // kanban #4821: a pass short of threshold ends the run
    let s = unattested.get(k);
    if (!s) { s = { since: nowMs, by: new Set() }; unattested.set(k, s); if (unattested.size > 4096) unattested.delete(unattested.keys().next().value); }
    for (const h of (attestedBy instanceof Map ? attestedBy.keys() : attestedBy) || []) s.by.add(typeof h === 'string' ? h : toHex(h));
    if (nowMs - s.since < shortMs) return { short: s.since };
    const absent = sortedHex(holders).filter((h) => h !== meHex && !s.by.has(h) && nodesHex.includes(h));
    return { stall: { keyEpoch, absent, kind: 'unattested' }, since: s.since };
  }

  /**
   * kanban #4470: ONE PASS OVER THE KEY A SEATED MEMBER HOLDS (server.js unattestedTable supplies what it reads): asks the key's `holders`
   * (`pairs` [{ url, key }], this seat left out) for their attestation of round `rid` (gatherAttests), adds its own, counts as a page does
   * (claimKeyIsAttested over `signerNodes` / `settlementSlots`) and takes one attestStep. Answers attestStep's answer plus { attested, needed }.
   */
  async function attestPass({ anchorHex, rid, nodes, keyEpoch, claimPk, holders, pairs, signerNodes, settlementSlots, nowMs, tip = null }) {
    const ridHex = typeof rid === 'string' ? rid : toHex(rid);
    const claimPkHex = toHex(claimPk);
    const want = new Set(sortedHex(holders));
    const by = await gatherAttests({ fetcher, pairs: (pairs || []).filter((p) => want.has(typeof p.key === 'string' ? p.key.toLowerCase() : toHex(p.key))),
      ridHex, claimPkHex, keyEpoch, verify });
    const roundId = fromHex(ridHex);
    by.set(meHex, sign(claimKeyAttestationId({ roundId, claimPk, signerNodePubkey: fromHex(meHex) })));
    const count = claimKeyIsAttested({ roundId, claimPk, signerNodes, settlementSlots, verify,
      signatures: [...by].map(([k, signature]) => ({ signerNodePubkey: fromHex(k), signature })) });
    const step = attestStep({ anchorHex, nodes, keyEpoch, claimPkHex, holders, attestedBy: by, attested: count.ok, nowMs, tip });
    return { ...step, attestedBy: [...by.keys()].sort(), count: count.attested ?? (count.ok ? by.size : 0), needed: count.needed };
  }

  /**
   * TAKE WORDS for a table (pulled or posted): each valid (stalledValid), of this table, and of a seating this seat knows is the table's -
   * a reseat's it holds (its scope), this seat's own committee, or (scope 0) one a settlement certificate the word carries proves against
   * this seat's own draw. `ctx` { anchorHex, seriesId, roundIndex, ownNodes (hex), drawn (keys), slots }. Answers how many were new.
   */
  function takeWords(list, ctx) {
    let n = 0;
    for (const w of (list || []).slice(0, WORDS_PER_TABLE)) {
      if (!w || w.anchor !== ctx.anchorHex || !stalledValid(w, verify).ok) continue;
      if (w.scope > 0) { const r = reseatsOf(ctx.anchorHex).find((x) => x.H === w.scope); if (!r || sortedHex(r.seated.settlement).join() !== w.nodes.join()) continue; }
      else if (w.nodes.join() !== sortedHex(ctx.ownNodes).join()
        && !wordsSeatingProved([w], { anchor: ctx.anchorHex, seriesId: ctx.seriesId, roundIndex: ctx.roundIndex, nodesHex: w.nodes, drawn: ctx.drawn, slots: ctx.slots, verify })) continue;
      if (keepWord(w)) n++;
    }
    return n;
  }

  /** The words of every other seat for a table (GET /claim-key-stalled?table=), side by side and bounded. */
  async function pull(anchorHex) {
    const got = await Promise.allSettled(seats().map(async (u) => {
      const r = await fetcher(`${String(u).replace(/(?<!\/)\/+$/, '')}/claim-key-stalled?table=${anchorHex}`, { signal: AbortSignal.timeout(5000) });
      if (!r.ok) { try { await r.body?.cancel(); } catch { /* dropped */ } return []; }
      // kanban #4829: read at most WORDS_ANSWER_MAX bytes - r.text() held a member's endless answer whole before its length was checked
      let text;
      try { text = await textUpTo(r, WORDS_ANSWER_MAX); } catch { return []; }
      const j = JSON.parse(text);
      return Array.isArray(j.words) ? j.words : [];
    }));
    return got.flatMap((a) => (a.status === 'fulfilled' ? a.value : []));
  }

  /**
   * EVALUATE a table (ruling 3-5): of the seatings this seat holds words of - in ranksBefore order (scope 0 first, then the lower base; kanban #5367) - the first whose words trigger. With
   * the block at H on this seat's chain (its time at or past the roll guard), the draw is made once and kept. `contract` a round of the table
   * (its slots, floors, eligibility and network). Answers { reseated: record } when a new reseat is kept now, else { waiting / why }.
   */
  async function evaluate(ctx, contract) {
    await dropReorged(ctx.anchorHex);   // kanban #4464
    let words = wordsOf(ctx.anchorHex);
    if (!words.length) return { why: 'no STALLED word held' };
    // kanban #4578: a word whose tip lies past this seat's chain (more than STALLED_TIP_AHEAD) does not count - its signer cannot set H
    if (typeof tipHeight === 'function') {
      let now; try { now = Number(await tipHeight()); } catch { return { why: 'the tip did not answer' }; }
      if (!Number.isInteger(now) || now < 0) return { why: 'the tip did not answer' };
      words = words.filter((w) => Number.isInteger(w.tip) && w.tip <= now + STALLED_TIP_AHEAD);
    }
    let waiting = null;   // kanban #4578: a group waiting for its block does not keep the seat from trying the next
    const groups = new Map();
    for (const w of words) { const k = `${w.scope}|${w.nodes.join()}`; if (!groups.has(k)) groups.set(k, { scope: w.scope, nodes: w.nodes }); }
    // kanban #5367: the groups in ranksBefore order (scope, then base) - the same at every seat, whatever words it signed itself
    const order = [...groups.values()].map((g) => ({ g, t: reseatTrigger(words, { anchor: ctx.anchorHex, scope: g.scope, nodes: g.nodes, verify }) }))
      .filter((x) => x.t.ok).sort((x, y) => (ranksBefore({ scope: x.g.scope, base: x.t.base }, { scope: y.g.scope, base: y.t.base }) ? -1 : 1));
    for (const { g, t } of order) {
      if (reseatsOf(ctx.anchorHex).some((r) => r.scope === g.scope && r.base === t.base && r.keyEpoch === t.keyEpoch)) continue;
      // kanban #5367: words of a link (scope > 0) count only while the reseat they link on is held (as takeWords takes them) - a link on a
      // reseat set aside is no seating of the table's
      if (g.scope > 0 && !reseatsOf(ctx.anchorHex).some((r) => r.H === g.scope && sortedHex(r.seated.settlement).join() === g.nodes.join())) continue;
      // kanban #5367: a reseat kept at this H that ranks before this trigger stands; one that ranks after is set aside when this one is kept
      const atH = reseatsOf(ctx.anchorHex).find((r) => r.H === t.H) || null;
      if (atH && !ranksBefore({ scope: g.scope, base: t.base }, atH)) continue;
      const nk = `${ctx.anchorHex}:${g.scope}:${t.base}:${t.keyEpoch}`;
      // kanban #4713: a "no reseat" of a DRAW (a failed draw, or one seating the members it would replace) was made at 0 confirmations on
      // block D - a reorg of D left this seat on the stalled seating for good (only kept records were read again, #4464) while every seat
      // on the canonical chain reseated. Block D is read again each pass; when the chain holds another block there, the verdict is dropped
      // and the trigger drawn again, as a kept reseat is.
      if (noop.has(nk)) {
        const held = noop.get(nk);
        if (!held || typeof held !== 'object' || !Number.isInteger(held.D) || typeof blockHashAt !== 'function') continue;
        let h = null; try { h = await blockHashAt(held.D); } catch { h = null; }
        if (!h || !/^[0-9a-f]{64}$/.test(String(h)) || String(h) === held.hash) continue;
        noop.delete(nk);
        log(`[reseat] table ${ctx.anchorHex.slice(0, 16)}: the "no early reseat" at ${t.H} was drawn on block ${held.hash.slice(0, 16)}, and this chain holds ${String(h).slice(0, 16)} at ${held.D} now - drawn again (kanban #4713)`);
      }
      // kanban #4470 (ruling 13636 (1)): the key reached threshold attestations here after the words were signed and before block H - no
      // reseat at this seat
      // kanban #4821: read from the runs kept on disk (any attested tip in [lowest word tip, H), not only the last one seen); and words of a
      // seating that is no longer the table's (ctx.ownNodes, a superseded scope-0 seating proved by an older certificate) are stopped as well
      // when this seat saw the CURRENT seating's key at threshold attestations in that span - those words say nothing of the key in use.
      { const lo = Math.min(...t.canonical.map((w) => w.tip));
        const ownHex = sortedHex(ctx.ownNodes);
        const ownBase = ownHex.length ? toHex(reseatScopeBase(ownHex, ctx.anchorHex, scopeOf(ctx.anchorHex, ownHex))) : null;
        const stale = g.nodes.join() !== ownHex.join() && ownBase && attestedWithin(ctx.anchorHex, ownBase, null, lo, t.H);
        if (attestedWithin(ctx.anchorHex, t.base, t.keyEpoch, lo, t.H) || stale) {
          noop.set(nk, 'its key reached threshold attestations before H');
          log(`[reseat] table ${ctx.anchorHex.slice(0, 16)}: key epoch ${t.keyEpoch}${stale ? ' (of a superseded seating; the current seating\'s key)' : ''} reached threshold attestations here between tip ${lo} and H ${t.H} - no early reseat (kanban #4470, #4821)`);
          continue;
        } }
      if (typeof tipHeight !== 'function' || typeof blockHashAt !== 'function' || typeof censusEntriesAt !== 'function') return { why: 'this seat reads no chain to draw on' };
      let tip; try { tip = Number(await tipHeight()); } catch { return { why: 'the tip did not answer' }; }
      if (!(tip >= t.H)) { waiting = waiting || { waiting: true, H: t.H, why: `the trigger stands (key epoch ${t.keyEpoch}); waiting for block ${t.H} (tip ${tip})` }; continue; }
      // RULED #4456 (comment 13617): the date guards only tables of protocol below 40 (1.9 history, read as 1.9 compiles it); a table of 40+ -
      // the version its rounds' contracts name - reseats early from the first day, no date read (§27A.10 point 4: the version is the switch)
      // THE DRAW HEIGHT D (kanban #4455, live 2026-12-06: every word of the stuck tables was signed before the activation, so H's block was
      // before it and the reseat waited forever - an epoch FAILS once and signs no later word). H stays the words' (the reseat's identity,
      // its key scope and what the page checks); the census and seed are read at D = the first multiple of RESEAT_GRID at or above H whose
      // block's time is at or past the activation - read off the chain alone, so every seat holding the words finds the same D. Words of an
      // old seat (never re-signed) are taken as they are: they only fix H, and D moves the draw past the activation.
      let D = t.H;
      if (typeof blockTimeAt === 'function' && !tableRunsTwoZero(contract)) {
        for (D = t.H; ; D += RESEAT_GRID) {
          if (D > tip) return { waiting: true, H: t.H, why: `block ${t.H} is before the early reseat's activation (${new Date(fromMs).toISOString()}); waiting for the first block of the grid at or past it (tip ${tip})` };
          let at = null; try { at = Number(await blockTimeAt(D)); } catch { at = null; }   // read each pass, never kept (a reorg may change it)
          if (!Number.isFinite(at)) return { why: `no time read for block ${D}` };
          if (at >= fromMs) break;
        }
      }
      let hash = null; try { hash = await blockHashAt(D); } catch { hash = null; }
      if (!hash || !/^[0-9a-f]{64}$/.test(String(hash))) return { why: `no hash read for block ${D}` };
      let entries = null; try { entries = await censusEntriesAt(toHex(contract.networkId), D); } catch { entries = null; }
      if (!Array.isArray(entries) || !entries.length) return { why: `no census read at ${D}` };
      const drawn = drawReseat({ entries, contract, excluded: t.excluded, seed: reseatSeed(ctx.anchorHex, D, hash) });
      if (!drawn.ok) { noop.set(nk, { why: drawn.why, D, hash: String(hash) }); log(`[reseat] table ${ctx.anchorHex.slice(0, 16)}: no early reseat at ${t.H} - ${drawn.why} (kanban #4455)`); continue; }
      if (sortedHex(drawn.seated.settlement).join() === g.nodes.join() || recordOfNodes(ctx.anchorHex, drawn.seated.settlement)) {
        noop.set(nk, { why: 'the draw seats the same members', D, hash: String(hash) }); log(`[reseat] table ${ctx.anchorHex.slice(0, 16)}: the draw at ${t.H} seats the members it would replace - no early reseat (kanban #4455)`); continue;
      }
      const record = { anchor: ctx.anchorHex, scope: g.scope, base: t.base, keyEpoch: t.keyEpoch, H: t.H, drawAt: D, blockHash: String(hash),
        words: t.canonical, excluded: t.excluded, seated: drawn.seated, replaced: g.nodes };
      if (atH) {
        // the reseat it replaces goes aside, and every link kept on it (their words no longer name a seating of the table's)
        const gone = [atH];
        for (let i = 0; i < gone.length; i++) for (const r of reseatsOf(ctx.anchorHex)) if (r.scope === gone[i].H && !gone.includes(r)) gone.push(r);
        for (const r of gone) setAside(ctx.anchorHex, r, `superseded:${t.base}`);
        log(`[reseat] table ${ctx.anchorHex.slice(0, 16)}: two early reseats at ${t.H} - the one of scope ${g.scope} ranks before the one kept (scope ${atH.scope}); set aside ${gone.map((r) => `${r.H}/${r.scope}`).join(', ')} (kanban #5367)`);
      }
      const kept = db.prepare('INSERT OR IGNORE INTO early_reseats (anchor, h, scope, body) VALUES (?, ?, ?, ?)').run(ctx.anchorHex, t.H, g.scope, JSON.stringify(record)).changes > 0;
      if (!kept) continue;
      remember(record);
      log(`[reseat] table ${ctx.anchorHex.slice(0, 16)}: EARLY RESEAT at ${t.H}${D !== t.H ? ` (drawn at ${D})` : ''} - ${t.canonical.length} STALLED words of key epoch ${t.keyEpoch} (${t.canonical.map((w) => w.signer.slice(0, 8)).join(', ')}), `
        + `${t.excluded.length} left out (${t.excluded.map((k) => k.slice(0, 8)).join(', ') || 'none'}), seated ${drawn.seated.settlement.map((k) => k.slice(0, 8)).join(', ')} (kanban #4455)`);
      return { reseated: record };
    }
    return waiting || { why: 'no trigger' };
  }

  /** GET /reseat?table=: every early reseat of the table this seat holds, each signed by it (the page counts the new seating's signatures). */
  function reseatAnswer(anchorHex) {
    return { node: meHex, reseats: reseatsOf(anchorHex).slice(-RESEATS_KEPT).map((r) => ({ ...r, sig: toHex(sign(reseatDigest(r))) })) };
  }

  return { epochOf, reseatsOf, latest, recordOfNodes, scopeOf, wordsOf, takeWords, signWord, pull, evaluate, reseatAnswer, attestStep, attestPass,
    wordsAnswer: (anchorHex) => ({ words: wordsOf(anchorHex) }) };
}
