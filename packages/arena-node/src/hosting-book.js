// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE SEAT'S HOSTING BOOK (multiplayer_p2p.md §25B.6, protocol 41, kanban #3982): the HOSTING_ATTESTs it holds (its own as a prober, and every
// one the probers hand it - POST /hosting/attest), the bundles behind the hosting roots it read on the chain, and its verdict on each:
//
//   posting   the day's duty node commits, in its primary posting of day D, the root of day D-1 (bundleFor): the nodes of D-1's anchor census
//             without standing, and the 5 passing attests that prove each other node's standing. The bundle is kept here and served
//             (GET /hosting/standing?root=)
//   checking  a seat reading a round of 41 finds the root that governs its census (hosting-standing.js governingHostingRoot) and asks verdict(root):
//             held and standing -> the nodes with standing; not held yet -> fetched from the seats in the background and the census is "not yet";
//             refused (a forged proof, or a node named without standing that this seat holds 5 passes of) -> it governs nothing here
//
// Attests are kept HOSTING_KEEP_DAYS days, the bundles that stood for good (kanban #4620); one row per (node, day, prober, time) - a prober's later word replaces its earlier one when standing
// is read (its retry).
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { verifyHostingAttest, buildHostingBundle, checkHostingBundle, drawHostingProbers, hostingDayOf, hostingDayStartMs, HOSTING_DAY_MS }
  from '../../arena-protocol/src/hosting-standing.js';
import { createAskQueue } from './hosting-ask.js';

export const HOSTING_KEEP_DAYS = 4;
/** At most this many attests one POST takes, and one GET /hosting/attests answers. */
export const ATTESTS_PER_POST = 256;
/** A root not found at any seat is asked again after this long. */
export const BUNDLE_ASK_AGAIN_MS = 30000;
/** A root whose bundle no seat served for this long (asked at least 3 times) is refused here as missing - asked again later (kanban #4510). */
export const BUNDLE_MISSING_MS = 600000;
/**
 * Roots this seat keeps its asks and refusals of, and roots that stand (kanban #8453). Kept apart, and far above what one census asks for at once:
 * a root let go while it is being judged starts again at its first ask, so made-up roots pushed each other out and were never all refused.
 */
export const ROOTS_KEPT = 16384;
export const STANDING_KEPT = 4096;
const HEX64 = /^[0-9a-f]{64}$/;
/** At most this many attests of one prober about one node on one day are kept, its latest (kanban #4523, #4524). */
export const ATTESTS_PER_PROBER = 4;
/** At most this many bundles that stood are kept for one test day - the first ones (kanban #4620: bundles are kept for good). */
export const BUNDLES_PER_DAY = 4;
/**
 * While a day's anchor census is not read here, at most this many attests about one node that day, and in all that day, are kept unfiltered
 * (kanban #4575); an attest of a day after today is not kept at all until its census is read.
 */
export const UNREAD_PER_NODE = 64;
export const UNREAD_PER_DAY = 8192;
/** A day's anchor census read here is read again (in the background) at most this often: a reorg of the anchor block is followed (kanban #4691). */
export const CENSUS_RECHECK_MS = 60000;

// MISSES (kanban #4407): `missesOf(day)` -> [{ node, round, notes }] the misses of rounds whose entry window closed that day (the stall book's), put in
// the day's bundle; `missRoundOf(roundHex)` -> { seats, day } this seat's reading of a round a bundle's miss names, for the check
export function createHostingBook({ db, networkIdHex, verify, anchorCensus, fetchBundle = null, nowMs = () => Date.now(), dayMs = HOSTING_DAY_MS, say = () => {}, missesOf = null, missRoundOf = null }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS hosting_attests (node TEXT NOT NULL, day INTEGER NOT NULL, prober TEXT NOT NULL, at_ms INTEGER NOT NULL, passed INTEGER NOT NULL,
      bytes BLOB NOT NULL, PRIMARY KEY (node, day, prober, at_ms));
    CREATE TABLE IF NOT EXISTS hosting_bundles (root TEXT PRIMARY KEY, day INTEGER NOT NULL, body TEXT NOT NULL, kept_ms INTEGER NOT NULL);
  `);
  // WHEN THIS SEAT TOOK EACH ATTEST (kanban #4665): the absence rule counts only attests taken while their day was open (judge). A row of a book
  // from before has none (NULL): it is not counted there.
  try { if (!db.prepare('PRAGMA table_info(hosting_attests)').all().some((c) => c.name === 'took_ms')) db.exec('ALTER TABLE hosting_attests ADD COLUMN took_ms INTEGER'); } catch { /* counted as not in time */ }
  const stands = new Map();        // root hex -> { ok: true, day, standing: Set }
  const refusals = new Map();      // root hex -> { ok: false, refused: true, why }
  const bound = (map, most) => { if (map.size > most) map.delete(map.keys().next().value); };
  const verdictOf = (r) => stands.get(r) || refusals.get(r);
  const keepVerdict = (r, v) => {
    (v.ok ? refusals : stands).delete(r);
    (v.ok ? stands : refusals).set(r, v);
    bound(stands, STANDING_KEPT); bound(refusals, ROOTS_KEPT);
    return v;
  };
  const asking = new Map();        // root hex -> { atMs, p }
  const missing = new Map();       // root hex -> { firstMs, n } asks that found no bundle at any seat
  const nid = () => (typeof networkIdHex === 'function' ? networkIdHex() : networkIdHex);
  const today = () => hostingDayOf(nowMs(), dayMs);
  let pruned = 0;
  const prune = () => {
    if (nowMs() - pruned < 3600000) return;
    pruned = nowMs();
    try { db.prepare('DELETE FROM hosting_attests WHERE day < ?').run(today() - HOSTING_KEEP_DAYS); } catch { /* next time */ }
    // THE BUNDLES ARE NOT PRUNED (kanban #4620): each root is judged against the census under the root before it, back to the first day of
    // protocol 41 - a seat back after a few days, or a new one, walks that chain from the start. Pruned at every seat, the oldest link was
    // "missing", the next day's census read unfiltered, the honest proofs failed and every later root stayed "not yet" there for good. Only
    // bundles that stood are kept, at most BUNDLES_PER_DAY a day (keepBundle): one bundle a day, bounded by PEER_LISTING_BYTES each.
  };

  // THE DRAWN PROBERS OF A NODE ON A DAY, once the day's anchor census is read here (kanban #4523, #4524): an attest of any other key is not
  // kept. The census is read in the background (anchorCensus is async); until it is, an attest is kept under the per-prober cap and the
  // UNREAD_PER_NODE / UNREAD_PER_DAY caps only, and once it is read the rows of keys not drawn for their node that day are dropped (kanban #4575).
  // A REORG OF THE ANCHOR BLOCK (kanban #4691): the census read first was kept for the day, drawn sets too, with no block hash - after a reorg
  // put another block (a bond in or out) at the anchor height, anchorCensus answered the new census and the probers drew from it, but take()
  // still refused their attests ("not a drawn prober") for the rest of the day. A read census is read again in the background at most every
  // CENSUS_RECHECK_MS (one read in flight per day); a reading that answers another anchor block or census replaces it, the day's drawn sets go.
  const censusOfDay = new Map();   // day -> { ac, readMs, checking } | { atMs } (asked, not read)
  const drawnOf = new Map();       // `${day}:${node}` -> Set of prober hex
  const censusMark = (ac) => {
    try { return `${ac.anchor}:${ac.anchorHash ?? ''}:${ac.probers.map((e) => `${toHex(e.pubkey)}${toHex(e.txid)}:${e.vout}:${e.bondSats}`).join(',')}`; } catch { return null; }
  };
  const recheck = (day, c) => {
    if (c.checking || nowMs() - c.readMs < CENSUS_RECHECK_MS) return;
    c.checking = true;
    Promise.resolve().then(() => anchorCensus(day)).then((ac) => {
      if (censusOfDay.get(day) !== c) return;
      if (!(ac && ac.ok && Array.isArray(ac.probers))) return;
      const mark = censusMark(ac);
      if (mark !== null && mark === c.mark) { c.readMs = nowMs(); return; }
      censusOfDay.set(day, { ac, mark, readMs: nowMs() });
      for (const k of [...drawnOf.keys()]) if (k.startsWith(`${day}:`)) drawnOf.delete(k);
      say({ hosting: 'anchor census read again', day, anchor: ac.anchor });
    }, () => {}).finally(() => { c.checking = false; if (censusOfDay.get(day) === c) c.readMs = Math.max(c.readMs, nowMs()); });
  };
  const drawnFor = (day, node) => {
    const k = `${day}:${node}`;
    const c = censusOfDay.get(day);
    if (c && c.ac) recheck(day, c);
    if (drawnOf.has(k)) return drawnOf.get(k);
    if (c && c.ac) {
      let set = null;
      try { set = new Set(drawHostingProbers({ networkId: fromHex(nid()), day, subject: node, entries: c.ac.probers })); } catch { set = null; }
      if (set) { drawnOf.set(k, set); if (drawnOf.size > 8192) drawnOf.delete(drawnOf.keys().next().value); }
      return set;
    }
    if (!c || nowMs() - c.atMs > 60000) {
      censusOfDay.set(day, { atMs: nowMs() });
      Promise.resolve().then(() => anchorCensus(day)).then((ac) => { if (ac && ac.ok && Array.isArray(ac.probers)) { censusOfDay.set(day, { ac, mark: censusMark(ac), readMs: nowMs() }); dropUndrawn(day); } }, () => {});
      if (censusOfDay.size > 16) censusOfDay.delete(censusOfDay.keys().next().value);
    }
    return null;
  };

  // THE ROWS TAKEN BEFORE THE CENSUS WAS READ ARE FILTERED WHEN IT IS (kanban #4575): a stranger's attests under thousands of fresh keys, taken
  // while the census could not be read, stayed for good - held(day, node) reads LIMIT 4096 rows in key order, so keys sorting low hid the drawn
  // probers' passes from seenPasses (the absence rule), GET /hosting/attests and the duty node's bundle. Each node's non-drawn rows go now.
  function dropUndrawn(day) {
    let nodes = [];
    try { nodes = db.prepare('SELECT DISTINCT node FROM hosting_attests WHERE day = ?').all(day).map((r) => r.node); } catch { return; }
    for (const node of nodes) {
      const set = drawnFor(day, node);
      if (!set) return;
      try {
        const keep = [...set];
        db.prepare(`DELETE FROM hosting_attests WHERE node = ? AND day = ? AND prober NOT IN (${keep.map(() => '?').join(', ')})`).run(node, day, ...keep);
      } catch { /* next read */ }
    }
  }

  /** One attest, checked and kept: { ok, attest, fresh } or { ok: false, why }. Only the last HOSTING_KEEP_DAYS days and today+1. */
  function take(bytes) {
    const v = verifyHostingAttest(bytes, { verify });
    if (!v.ok) return v;
    const a = v.attest, t = today();
    if (a.day < t - HOSTING_KEEP_DAYS || a.day > t + 1) return { ok: false, why: `an attest of day ${a.day}, this seat keeps ${t - HOSTING_KEEP_DAYS} to ${t + 1}` };
    const drawn = drawnFor(a.day, a.node);
    if (drawn && !drawn.has(a.prober)) return { ok: false, why: `${a.prober.slice(0, 16)} is not a drawn prober of ${a.node.slice(0, 16)} on day ${a.day}` };
    // NOTHING UNFILTERED PILES UP (kanban #4575): tomorrow's census cannot be read for most of today, so an attest of a later day is not kept
    // before its census is read here (hand it again then); one of a day whose census is not read yet is kept only under the caps
    if (!drawn) {
      if (a.day > t) return { ok: false, why: `the anchor census of day ${a.day} is not read here yet: hand the attest again later` };
      try {
        if (db.prepare('SELECT COUNT(*) AS n FROM hosting_attests WHERE node = ? AND day = ?').get(a.node, a.day).n >= UNREAD_PER_NODE
          || db.prepare('SELECT COUNT(*) AS n FROM hosting_attests WHERE day = ?').get(a.day).n >= UNREAD_PER_DAY) {
          return { ok: false, why: `the anchor census of day ${a.day} is not read here yet and the attests kept unread are full: hand it again later` };
        }
      } catch (e) { return { ok: false, why: e.message }; }
    }
    let fresh = false;
    // the first taking is kept (INSERT OR IGNORE): the same attest handed again later does not move its took_ms (kanban #4665)
    try { fresh = db.prepare('INSERT OR IGNORE INTO hosting_attests (node, day, prober, at_ms, passed, bytes, took_ms) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(a.node, a.day, a.prober, Number(a.at), a.passed ? 1 : 0, Buffer.from(bytes), Number(nowMs())).changes > 0; } catch (e) { return { ok: false, why: e.message }; }
    // ONE PROBER'S WORD IS ITS LAST FEW (kanban #4523, #4524): a key's older attests about the node that day beyond ATTESTS_PER_PROBER go
    if (fresh) {
      try { db.prepare('DELETE FROM hosting_attests WHERE node = ? AND day = ? AND prober = ? AND at_ms NOT IN (SELECT at_ms FROM hosting_attests WHERE node = ? AND day = ? AND prober = ? ORDER BY at_ms DESC LIMIT ?)')
        .run(a.node, a.day, a.prober, a.node, a.day, a.prober, ATTESTS_PER_PROBER); } catch { /* kept */ }
    }
    prune();
    return { ok: true, attest: a, fresh };
  }
  /** Lines of hex (POST /hosting/attest): { took, refused: [why] }. */
  function takeLines(textBody) {
    const lines = String(textBody || '').split(/\s+/).filter(Boolean).slice(0, ATTESTS_PER_POST);
    let took = 0; const refused = [];
    for (const l of lines) {
      let b; try { if (!/^[0-9a-f]+$/i.test(l)) throw new Error('not hex'); b = fromHex(l.toLowerCase()); } catch { refused.push('a line that is not hex'); continue; }
      const t = take(b);
      if (t.ok) took++; else refused.push(t.why);
    }
    return { took, refused: refused.slice(0, 16) };
  }
  /** The attests held for a day (and a node): [{ attest, hex }]. */
  function held(day, node = null) {
    const rows = node ? db.prepare('SELECT bytes FROM hosting_attests WHERE day = ? AND node = ? LIMIT 4096').all(day, String(node).toLowerCase())
      : db.prepare('SELECT bytes FROM hosting_attests WHERE day = ? LIMIT 65536').all(day);
    const out = [];
    // each row's signature was checked when it was taken (take): read here without checking again (kanban #4523: a GET re-verified every row)
    for (const r of rows) { const v = verifyHostingAttest(new Uint8Array(r.bytes), { verify: () => true }); if (v.ok) out.push({ attest: v.attest, hex: toHex(new Uint8Array(r.bytes)) }); }
    return out;
  }
  /**
   * How many distinct drawn probers this seat holds a pass of, for `node` on `day` (their last word). `tookBefore` (ms): only the attests this
   * seat took before then (kanban #4665).
   */
  function seenPasses(node, day, probers, { tookBefore = null } = {}) {
    const drawn = new Set(probers), last = new Map();
    let rows = held(day, node);
    if (tookBefore != null) {
      rows = [];
      for (const r of db.prepare('SELECT bytes FROM hosting_attests WHERE day = ? AND node = ? AND took_ms IS NOT NULL AND took_ms < ? LIMIT 4096').all(day, String(node).toLowerCase(), Number(tookBefore))) {
        const v = verifyHostingAttest(new Uint8Array(r.bytes), { verify: () => true }); if (v.ok) rows.push({ attest: v.attest });
      }
    }
    for (const x of rows) if (drawn.has(x.attest.prober) && (!last.has(x.attest.prober) || BigInt(x.attest.at) > BigInt(last.get(x.attest.prober).at))) last.set(x.attest.prober, x.attest);
    return [...last.values()].filter((a) => a.passed).length;
  }

  const keepBundle = (b) => {
    try {
      // kept for good (kanban #4620): the first BUNDLES_PER_DAY roots of a day that stood stay, a later one is judged but not stored
      if (!db.prepare('SELECT 1 FROM hosting_bundles WHERE root = ?').get(b.root)
        && db.prepare('SELECT COUNT(*) AS n FROM hosting_bundles WHERE day = ?').get(b.day).n >= BUNDLES_PER_DAY) return;
      db.prepare('INSERT OR REPLACE INTO hosting_bundles (root, day, body, kept_ms) VALUES (?, ?, ?, ?)').run(b.root, b.day, JSON.stringify(b), nowMs());
    } catch { /* memory only */ }
  };
  const bundleBody = (root) => {
    const r = String(root || '').toLowerCase();
    if (!HEX64.test(r)) return null;
    try { const row = db.prepare('SELECT body FROM hosting_bundles WHERE root = ?').get(r); return row ? JSON.parse(row.body) : null; } catch { return null; }
  };

  /** Check a bundle against the anchor census of its day: the verdict, kept. */
  async function judge(root, b) {
    const ac = await anchorCensus(b.day);
    if (!ac || !ac.ok) return { ok: false, notYet: true, why: `the anchor census of day ${b.day} cannot be read here yet: ${(ac && ac.why) || 'not read'}` };
    // THE ABSENCE RULE COUNTS ONLY WHAT WAS OUT WHILE THE DAY WAS OPEN (kanban #4665): the day's root is built after the day closes (the duty
    // node's primary of the next day). A pass a drawn prober kept back and handed to seats it picks after that - after the marker - made those
    // seats refuse the duty node's honest root while the others kept it (two census roots for one round of 41), and a seat that had taken the
    // root flipped on its next restart (verdicts are in memory, the attest was in the db). Only attests this seat took before the day's end
    // count now: what it took later cannot change its verdict, and a restart judges the same rows again. A pass handed to only some seats while
    // the day is open still counts there (the rule's purpose: a poster must not hide passes that were handed out).
    const closed = hostingDayStartMs(b.day + 1, dayMs);
    const seen = (node) => seenPasses(node, b.day, drawHostingProbers({ networkId: fromHex(nid()), day: b.day, subject: node, entries: ac.probers }), { tookBefore: closed });
    const c = checkHostingBundle(b, { networkId: fromHex(nid()), root, entries: ac.subjects, proberEntries: ac.probers, verify, seen, missRoundOf });
    // AN ANSWER'S FAULT IS NOT THE ROOT'S VERDICT (kanban #4522): a bundle whose proofs or shape fail (or that does not hash to the root) is that
    // seat's answer - nothing is cached, the next seat (or a later ask) may serve the bundle that stands
    if (!c.ok && c.peer) { say({ hosting: 'bundle answer refused', root: root.slice(0, 16), day: b.day, why: c.why }); return { ok: false, notYet: true, peer: true, why: c.why }; }
    // A REFUSAL RESTS ON THIS SEAT'S ANCHOR READING (kanban #4577): the day's anchor and its census are read on the chain this seat follows -
    // read on a branch a reorg then took back, they refused the honest root for good. The refusal keeps the reading it was judged against
    // (anchor, block hash) and is judged again once the anchor census answers differently (ensure)
    const reading = { day: b.day, anchor: ac.anchor, anchorHash: ac.anchorHash ?? null, atMs: nowMs() };
    // the root hashes the anchor: past the hash check a bundle naming another anchor than the day's is the root's own fault
    if (ac.anchor !== b.anchor) {
      const v = { ok: false, refused: true, ...reading, why: `the bundle names anchor ${b.anchor}, the day's anchor is ${ac.anchor}` };
      return keepVerdict(root, v);
    }
    // the proofs it carries are attests this seat holds from now on
    if (c.ok) for (const list of Object.values(b.proofs)) for (const h of list) { try { take(fromHex(h)); } catch { /* checked above */ } }
    const v = c.ok ? { ok: true, day: b.day, standing: c.standing, noStanding: c.noStanding } : { ok: false, refused: true, ...reading, why: c.why };
    keepVerdict(root, v);
    // (only the fields checked: what else an answer carries is not kept - kanban #6473)
    if (c.ok) keepBundle({ day: b.day, anchor: b.anchor, root, noStanding: b.noStanding, proofs: b.proofs,
      ...(b.misses ? { misses: Object.fromEntries(Object.entries(b.misses).map(([k, m]) => [k, { round: String(m.round).slice(0, 64), notes: m.notes }])) } : {}) });
    say({ hosting: c.ok ? 'root stands' : 'root refused', root: root.slice(0, 16), day: b.day, ...(c.ok ? { standing: c.standing.size, without: c.noStanding.size } : { why: c.why }) });
    return v;
  }

  // ONE ANCHOR READING FOR ALL REFUSALS OF A DAY (kanban #8453): with many candidates each refusal's check (ensure) shares it for BUNDLE_ASK_AGAIN_MS
  const readings = new Map();      // day -> { atMs, p }
  const readingOf = (day) => {
    const had = readings.get(day);
    if (had && nowMs() - had.atMs < BUNDLE_ASK_AGAIN_MS) return had.p;
    const p = anchorCensus(day);
    readings.set(day, { atMs: nowMs(), p }); bound(readings, 16);
    return p;
  };

  /**
   * Fetch (if not held) and judge a root in the background; one at a time per root, again after BUNDLE_ASK_AGAIN_MS. `many`: for a census with
   * more candidates than are asked for at once (kanban #8453) - a root to be judged again is left to the queue.
   */
  function ensure(root, { many = false } = {}) {
    const r = String(root).toLowerCase();
    const had = asking.get(r);
    // a refusal that rests on this seat's anchor reading is checked against the reading now (kanban #4577; verdict() asks at most every
    // BUNDLE_ASK_AGAIN_MS): one anchorCensus read, the bundle fetched and judged again only when the reading changed
    const was = verdictOf(r), rests = !!(was && was.refused && was.anchor !== undefined);
    if (had && (had.p || (!rests && nowMs() - had.atMs < BUNDLE_ASK_AGAIN_MS))) return had.p || Promise.resolve(null);
    const p = (async () => {
      if (rests) {
        was.atMs = nowMs();
        const ac = await (many ? readingOf(was.day) : anchorCensus(was.day));
        if (!ac || !ac.ok || (ac.anchor === was.anchor && (ac.anchorHash ?? null) === was.anchorHash)) return was;
        if (refusals.get(r) === was) refusals.delete(r);
        say({ hosting: 'root judged again', root: r.slice(0, 16), day: was.day, anchor: ac.anchor, was: was.anchor });
        if (many) return null;
      }
      const b = bundleBody(r);
      if (b) return judge(r, b);
      if (typeof fetchBundle !== 'function') return null;
      // each seat's answer is judged as it comes; the fetch goes on past an answer whose own fault refused it (kanban #4522)
      let last = null, got = null;
      const m0 = missing.get(r), all = !!m0 && m0.n >= 2 && nowMs() - m0.firstMs >= BUNDLE_MISSING_MS;   // this ask may refuse it
      try { got = await fetchBundle(r, async (x) => { last = await judge(r, x); return !!(last && (last.ok || last.refused)); }, { many, all }); } catch { got = null; }
      if (got && !last) last = await judge(r, got);   // a fetch that does not ask
      // NO SEAT SERVES IT (kanban #4510): a root posted with no bundle behind it is refused after BUNDLE_MISSING_MS - the census passes it over
      if (!got) {
        const m = missing.get(r) || { firstMs: nowMs(), n: 0 }; m.n++; missing.set(r, m);
        bound(missing, ROOTS_KEPT);
        if (all && !stands.has(r)) {
          const v = { ok: false, refused: true, missing: true, why: `no seat serves the bundle of hosting root ${r.slice(0, 16)} (asked ${m.n} times since ${new Date(m.firstMs).toISOString()})` };
          const before = refusals.get(r);
          keepVerdict(r, v);
          if (!many || !before) say({ hosting: 'root missing', root: r.slice(0, 16), asks: m.n });
          return v;
        }
      } else missing.delete(r);
      return last;
    })().catch((e) => { say({ hosting: 'root not judged', root: r.slice(0, 16), why: e.message }); return null; })
      .finally(() => { asking.set(r, { atMs: nowMs(), p: null }); bound(asking, ROOTS_KEPT); });
    asking.set(r, { atMs: nowMs(), p });
    return p;
  }

  const queue = createAskQueue({ nowMs, againMs: BUNDLE_ASK_AGAIN_MS, most: ROOTS_KEPT, ask: (r) => ensure(r, { many: true }),
    stateOf: (r) => {
      const v = verdictOf(r), a = asking.get(r), m = missing.get(r);
      return { judged: !!v, missing: !!(v && v.missing), asks: m ? m.n : 0, atMs: a ? a.atMs : null, running: !!(a && a.p) };
    } });

  /**
   * THE VERDICT ON A ROOT, synchronously (the census derivation asks it): { ok: true, standing } | { ok: false, refused: true, why } (governs
   * nothing) | { ok: false, notYet: true, why } (asked for in the background). `many`: the census has more candidates than are asked for at once
   * (roster.js HOSTING_ROOTS_ASKED_AT_ONCE, kanban #8453): the queue asks for the root in its turn. The answer is the same either way.
   */
  function verdict(root, { many = false } = {}) {
    const r = String(root).toLowerCase();
    const v = verdictOf(r);
    const askFor = () => (many ? queue.want(r) : ensure(r));
    if (v) {
      if (v.missing) askFor();   // a missing bundle is asked for again: once one stands, it governs
      else if (v.refused && v.anchor !== undefined && nowMs() - v.atMs >= BUNDLE_ASK_AGAIN_MS) ensure(r, { many });   // its anchor reading, checked again (kanban #4577)
      return v;
    }
    askFor();
    return { ok: false, notYet: true, why: `the bundle of hosting root ${r.slice(0, 16)} is not judged here yet` };
  }

  /** THE BUNDLE OF TEST DAY `day`, as this node would post it (the duty node, its primary of day + 1): built, checked, kept. */
  async function bundleFor(day) {
    const ac = await anchorCensus(day);
    if (!ac || !ac.ok) return { ok: false, why: `the anchor census of day ${day} cannot be read: ${(ac && ac.why) || 'not read'}` };
    let misses = []; try { misses = missesOf ? missesOf(day) || [] : []; } catch (e) { say({ hosting: 'misses not read', day, why: e.message }); }
    const b = buildHostingBundle({ networkId: fromHex(nid()), day, anchor: ac.anchor, entries: ac.subjects, proberEntries: ac.probers, held: held(day), misses });
    const v = await judge(b.root, b);
    if (!v.ok) return { ok: false, why: `this node's own bundle does not stand: ${v.why}` };
    return { ok: true, bundle: b };
  }

  return { take, takeLines, held, seenPasses, verdict, ensure, bundleFor, bundleBody, judge };
}
