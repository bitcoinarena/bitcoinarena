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
/** The most words one table keeps (a seating is 7 members, a few key epochs, a few seatings) and one answer carries. */
export const WORDS_PER_TABLE = 256;
const WORDS_ANSWER_MAX = 256 * 1024;

const sortedHex = (list) => [...(list || [])].map((k) => (typeof k === 'string' ? k.toLowerCase() : toHex(k))).sort();

export function createEarlyReseat({ db, me, sign, verify, fetcher = fetch, seats = () => [], tipHeight = null, blockHashAt = null, blockTimeAt = null,
  censusEntriesAt = null, fromMs = earlyReseatFromMs(), log = (s) => console.log(s) }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS claim_key_stalled (anchor TEXT NOT NULL, scope INTEGER NOT NULL, base TEXT NOT NULL, key_epoch INTEGER NOT NULL,
      signer TEXT NOT NULL, word TEXT NOT NULL, PRIMARY KEY (anchor, scope, base, key_epoch, signer));
    CREATE TABLE IF NOT EXISTS early_reseats (anchor TEXT NOT NULL, h INTEGER NOT NULL, scope INTEGER NOT NULL, body TEXT NOT NULL,
      PRIMARY KEY (anchor, h));
    CREATE TABLE IF NOT EXISTS early_reseats_set_aside (anchor TEXT NOT NULL, h INTEGER NOT NULL, block_hash TEXT NOT NULL, chain_hash TEXT NOT NULL,
      body TEXT NOT NULL, PRIMARY KEY (anchor, h, block_hash));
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
  const noop = new Map();       // `${anchor}:${scope}:${keyEpoch}` -> why no reseat came of a trigger (kept in memory: asked again after a restart)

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
      try {
        db.prepare('INSERT OR IGNORE INTO early_reseats_set_aside (anchor, h, block_hash, chain_hash, body) VALUES (?, ?, ?, ?, ?)')
          .run(anchorHex, r.H, r.blockHash, String(h), JSON.stringify(r));
        db.prepare('DELETE FROM early_reseats WHERE anchor = ? AND h = ?').run(anchorHex, r.H);
      } catch { continue; }
      records.set(anchorHex, reseatsOf(anchorHex).filter((x) => x !== r));
      const key = sortedHex(r.seated.settlement).join();
      const s = scopes.get(key);
      if (s && s.anchor === anchorHex && s.H === r.H) { scopes.delete(key); bases.delete(key); }
      for (const k of [...noop.keys()]) if (k.startsWith(`${anchorHex}:`)) noop.delete(k);
      log(`[reseat] table ${anchorHex.slice(0, 16)}: the early reseat at ${r.H} was drawn on block ${r.blockHash.slice(0, 16)}, and this chain holds ${String(h).slice(0, 16)} at ${r.drawAt ?? r.H} now - set aside, drawn again (kanban #4464)`);
    }
  }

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

  const wordsOf = (anchorHex) => db.prepare('SELECT word FROM claim_key_stalled WHERE anchor = ? LIMIT ?').all(anchorHex, WORDS_PER_TABLE)
    .map((r) => { try { return JSON.parse(r.word); } catch { return null; } }).filter(Boolean);
  const countOf = (anchorHex) => db.prepare('SELECT count(*) AS n FROM claim_key_stalled WHERE anchor = ?').get(anchorHex).n;
  function keepWord(w) {
    if (countOf(w.anchor) >= WORDS_PER_TABLE) return false;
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
    if (keepWord(w)) log(`[reseat] table ${anchorHex.slice(0, 16)}: key epoch ${stall.keyEpoch} of its seating${scope ? ` (scope ${scope})` : ''} FAILED here - signed STALLED at tip ${tip}, `
      + `${stall.absent.length} member(s) did not take part (${stall.absent.map((k) => k.slice(0, 8)).join(', ') || 'none'}) (kanban #4455)`);
    return ownWordOf(anchorHex, scope, base, stall.keyEpoch);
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
      const r = await fetcher(`${String(u).replace(/\/+$/, '')}/claim-key-stalled?table=${anchorHex}`, { signal: AbortSignal.timeout(5000) });
      if (!r.ok) { try { await r.body?.cancel(); } catch { /* dropped */ } return []; }
      const text = await r.text();
      if (text.length > WORDS_ANSWER_MAX) return [];
      const j = JSON.parse(text);
      return Array.isArray(j.words) ? j.words : [];
    }));
    return got.flatMap((a) => (a.status === 'fulfilled' ? a.value : []));
  }

  /**
   * EVALUATE a table (ruling 3-5): of the seatings this seat holds words of - its own committee first - the first whose words trigger. With
   * the block at H on this seat's chain (its time at or past the roll guard), the draw is made once and kept. `contract` a round of the table
   * (its slots, floors, eligibility and network). Answers { reseated: record } when a new reseat is kept now, else { waiting / why }.
   */
  async function evaluate(ctx, contract) {
    await dropReorged(ctx.anchorHex);   // kanban #4464
    const words = wordsOf(ctx.anchorHex);
    if (!words.length) return { why: 'no STALLED word held' };
    const groups = new Map();
    for (const w of words) { const k = `${w.scope}|${w.nodes.join()}`; if (!groups.has(k)) groups.set(k, { scope: w.scope, nodes: w.nodes }); }
    const own = sortedHex(ctx.ownNodes).join();
    const order = [...groups.values()].sort((a, b) => (a.nodes.join() === own ? -1 : 0) - (b.nodes.join() === own ? -1 : 0));
    for (const g of order) {
      const t = reseatTrigger(words, { anchor: ctx.anchorHex, scope: g.scope, nodes: g.nodes, verify });
      if (!t.ok) continue;
      if (reseatsOf(ctx.anchorHex).some((r) => r.scope === g.scope && r.base === t.base && r.keyEpoch === t.keyEpoch)) continue;
      const nk = `${ctx.anchorHex}:${g.scope}:${t.base}:${t.keyEpoch}`;
      if (noop.has(nk)) continue;
      if (typeof tipHeight !== 'function' || typeof blockHashAt !== 'function' || typeof censusEntriesAt !== 'function') return { why: 'this seat reads no chain to draw on' };
      let tip; try { tip = Number(await tipHeight()); } catch { return { why: 'the tip did not answer' }; }
      if (!(tip >= t.H)) return { waiting: true, H: t.H, why: `the trigger stands (key epoch ${t.keyEpoch}); waiting for block ${t.H} (tip ${tip})` };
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
      if (!drawn.ok) { noop.set(nk, drawn.why); log(`[reseat] table ${ctx.anchorHex.slice(0, 16)}: no early reseat at ${t.H} - ${drawn.why} (kanban #4455)`); continue; }
      if (sortedHex(drawn.seated.settlement).join() === g.nodes.join() || recordOfNodes(ctx.anchorHex, drawn.seated.settlement)) {
        noop.set(nk, 'the draw seats the same members'); log(`[reseat] table ${ctx.anchorHex.slice(0, 16)}: the draw at ${t.H} seats the members it would replace - no early reseat (kanban #4455)`); continue;
      }
      const record = { anchor: ctx.anchorHex, scope: g.scope, base: t.base, keyEpoch: t.keyEpoch, H: t.H, drawAt: D, blockHash: String(hash),
        words: t.canonical, excluded: t.excluded, seated: drawn.seated, replaced: g.nodes };
      const kept = db.prepare('INSERT OR IGNORE INTO early_reseats (anchor, h, scope, body) VALUES (?, ?, ?, ?)').run(ctx.anchorHex, t.H, g.scope, JSON.stringify(record)).changes > 0;
      if (!kept) continue;
      remember(record);
      log(`[reseat] table ${ctx.anchorHex.slice(0, 16)}: EARLY RESEAT at ${t.H}${D !== t.H ? ` (drawn at ${D})` : ''} - ${t.canonical.length} STALLED words of key epoch ${t.keyEpoch} (${t.canonical.map((w) => w.signer.slice(0, 8)).join(', ')}), `
        + `${t.excluded.length} left out (${t.excluded.map((k) => k.slice(0, 8)).join(', ') || 'none'}), seated ${drawn.seated.settlement.map((k) => k.slice(0, 8)).join(', ')} (kanban #4455)`);
      return { reseated: record };
    }
    return { why: 'no trigger' };
  }

  /** GET /reseat?table=: every early reseat of the table this seat holds, each signed by it (the page counts the new seating's signatures). */
  function reseatAnswer(anchorHex) {
    return { node: meHex, reseats: reseatsOf(anchorHex).slice(-RESEATS_KEPT).map((r) => ({ ...r, sig: toHex(sign(reseatDigest(r))) })) };
  }

  return { epochOf, reseatsOf, latest, recordOfNodes, scopeOf, wordsOf, takeWords, signWord, pull, evaluate, reseatAnswer,
    wordsAnswer: (anchorHex) => ({ words: wordsOf(anchorHex) }) };
}
