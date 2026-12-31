// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE DAY LEVEL AT THE SEATS (§25A.8; ruling 12010 on kanban #3986, item 2; kanban #3988). For a day round (a round starting at
// 00:00:00 UTC of day d whose game's level is the day before it - `dayRound(contract)`), the committee's seats agree the candles of
// day d - 1 as an attested value, committed by hash (arena-protocol day-level.js for the bytes and the rules):
//   READ.   Once day d - 1 has ended (at the round's start_time), every committee seat reads the day from the price sources itself
//           (day-candles.js), signs its own reading once - written to its database before it leaves - and posts it to the
//           committee's other seats (POST /day-level-reading). A key that posted two different readings counts for none.
//   LEAD.   The leader - the committee's seat 0 first; another seat each LEAD_SLOT_MS after SERVE_AFTER_MS (passed over, #3864) -
//           builds the certificate from ALL the readings it holds once every seat's reading is in or SERVE_AFTER_MS has passed,
//           at least the threshold: the level is their per-position median; it signs the certificate and asks every seat
//           (POST /day-level-sign).
//   SIGN.   A seat countersigns only an ask of the round's leader of now, signed by it (kanban #4565), and only if (1) every
//           reading verifies under a committee key, once per key, (2) the set holds every reading this seat holds itself, and (3)
//           it has signed no other certificate for the round - what it signed is on its disk before the signature leaves it, so a
//           restart signs no second one. Only exception (kanban #4837): a seat that holds no certificate yet may sign a later one when
//           the one it signed counts the reading of a key it now holds two signed readings of (that certificate counts a key that
//           counts for none; the two readings are the proof).
//   HOLD.   With the threshold the leader hands the certificate to every seat (POST /day-level-attested); each checks that it stands
//           (dayLevelStands: the readings, the median, the hash, the signatures) and keeps the FIRST that stands. A different level
//           for a round already held is refused by name. GET /day-level?round= serves the readings and the certificate held; a seat
//           without a certificate asks the committee for theirs (ASK_EVERY_MS).
//   GATE.   `levelHeld(roundId)` is the attested value or null: a seat takes an entry of a day round only once it holds it (item 2;
//           the entry door is the day round's, kanban #3990). With none by start_time + VOID_AFTER_MS the round is VOID (`voided`).
import { durably } from './store.js';
import { schnorr } from './schnorr.js';
import { decodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { receiptsNeeded } from '../../arena-protocol/src/threshold.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { levelDayOf, checkDayCandles, dayLevelReadingId, dayLevelReadingsStand, dayLevelStands, dayLevelCertificateId } from '../../arena-protocol/src/day-level.js';
import { readDayCandles } from './day-candles.js';

/** The leader builds once every reading is in, or this long after the start (the sources' last candle may come late). */
export const SERVE_AFTER_MS = 120000;
/** A leader that has not handed out a certificate within this long is passed over: the next seat of the committee builds it. */
export const LEAD_SLOT_MS = 60000;
/** Entries open at start_time + 600 s (ruling 12010 item 2). */
export const ENTRY_OPEN_AFTER_MS = 600000;
/** No attested value by start_time + 3,600 s: the round is VOID (ruling 12010 item 2). */
export const VOID_AFTER_MS = 3600000;
/** kanban #4565: an ask to countersign is taken from the leader of a slot within this long before now (its catch-up and the post
 *  take time) or LEAD_SKEW_MS after it (the clocks of two seats differ a little); from nobody else. */
export const LEAD_GRACE_MS = 75000;
export const LEAD_SKEW_MS = 15000;
/** kanban #6107: a certificate handed over is taken this long past VOID_AFTER_MS: a certificate signed in the hour's last moment
 *  (sign() closes LEAD_SKEW_MS past it) still needs the wait for the signatures and the POST, between clocks LEAD_SKEW_MS off on
 *  either side. With one instant for both, the leader held a level that every other seat then refused. */
export const HOLD_AFTER_MS = 60000;
/** A seat without a certificate asks the committee for theirs at most this often; a failed read of the sources is tried again as often. */
export const ASK_EVERY_MS = 30000;
/** kanban #6107: past VOID_AFTER_MS + HOLD_AFTER_MS a seat still without a certificate asks for the one the others made in time, at
 *  most this often. */
export const LATE_ASK_EVERY_MS = 300000;
/** kanban #6107: that late ask is made again after this long when it held nothing and a seat of the committee did not answer. */
export const LATE_RETRY_MS = 60000;
/** The most of one peer's GET /day-level answer that is read: seven readings of 48 candles are about 25 kB. */
export const FETCH_MAX_BYTES = 256 * 1024;
/** kanban #4599: the most of one peer's answer to POST /day-level-reading, -sign or -attested that is read: a countersignature or a
 *  refusal is well under 1 kB. A seat that answers with more (a JSON string that never ends) counts as no answer. */
export const POST_ANSWER_MAX_BYTES = 16 * 1024;

const verify = (sig, msg, key) => { try { return schnorr.verify(sig, msg, key); } catch { return false; } };
const refuse = (why, status = 409) => ({ ok: false, status, why });
const HEX64 = /^[0-9a-f]{64}$/, HEX128 = /^[0-9a-f]{128}$/;
const byKey = (a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
const sameCandles = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((c, i) => Array.isArray(b[i]) && c.length === b[i].length && c.every((v, j) => v === b[i][j]));
const roundOf = (body) => (body && typeof body.round === 'string' && HEX64.test(body.round.toLowerCase()) ? fromHex(body.round.toLowerCase()) : null);
const baseOf = (b) => String(b).replace(/(?<!\/)\/+$/, '');

async function cappedJson(r, cap) {
  if (!r.body || typeof r.body.getReader !== 'function') return r.json();
  const reader = r.body.getReader(), parts = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > cap) { try { await reader.cancel(); } catch { /* gone */ } throw new Error(`an answer of more than ${cap} bytes`); }
    parts.push(value);
  }
  return JSON.parse(Buffer.concat(parts).toString('utf8'));
}

export class DayLevel {
  /**
   * `round`: the seat's Round (db, identity, get, openHeld and contractOf, or openRounds). `dayRound(contract)`: whether that round's level is its previous UTC day.
   * `readDay(dayStartS)`: this seat's own read, { candles } in cents. `peersFor(roundIdBytes)`: the other seats' base URLs.
   */
  constructor(round, { dayRound = () => false, readDay = (d) => readDayCandles(d), peersFor = () => [], fetcher = (u, o) => fetch(u, o),
    now = () => Date.now(), log = (line) => console.log(line), levelDay = null } = {}) {
    Object.assign(this, { round, dayRound, readDay, peersFor, fetcher, now, log, levelDay: typeof levelDay === 'function' ? levelDay : null });
    this.heard = new Map();    // round hex -> Map(key hex -> [{ candles, signature }] - two only from a key that read twice)
    this.held = new Map();     // round hex -> the certificate that stood here, with its level
    this.mine = new Map();     // round hex -> this seat's own reading
    this.signed = new Map();   // round hex -> the certificate id this seat signed (one a round)
    this.asked = new Map();    // round hex -> when this seat last asked the committee / read the sources
    this.stood = new Map();    // kanban #4715: round hex -> the held level once checked here ({ levelHash, dayStartS, candles } or null)
    this.db = null;
    try {
      round.db.exec('CREATE TABLE IF NOT EXISTS day_level (round TEXT NOT NULL, slot TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (round, slot))');
      const put = round.db.prepare('INSERT OR IGNORE INTO day_level (round, slot, value) VALUES (?, ?, ?)');
      const swap = round.db.prepare('INSERT OR REPLACE INTO day_level (round, slot, value) VALUES (?, ?, ?)');   // kanban #4837
      this.db = { get: round.db.prepare('SELECT value FROM day_level WHERE round = ? AND slot = ?'), put: { run: (...a) => durably(round.db, () => put.run(...a)) },
        twos: round.db.prepare("SELECT value FROM day_level WHERE round = ? AND slot LIKE 'twice:%'"),
        swap: { run: (...a) => durably(round.db, () => swap.run(...a)) } };
    } catch { this.db = null; }   // a stand-in store without SQL: kept in memory only
  }

  #slot(rh, slot, map) {
    if (map.has(rh)) return map.get(rh);
    if (!this.db) return null;
    let r = null; try { r = this.db.get.get(rh, slot); } catch { r = null; }
    if (!r) return null;
    const v = JSON.parse(r.value);
    map.set(rh, v);
    return v;
  }
  #keep(rh, slot, map, v, replace = false) {
    if (this.db) this.db[replace ? 'swap' : 'put'].run(rh, slot, JSON.stringify(v));   // on the disk before it leaves this seat
    map.set(rh, v);
  }

  // RULED #5363 (kanban #5144): THE LEVEL SEED A SEAT DERIVED (level-seed.js), kept on its disk beside the level - slot `seed:<core and
  // config>` - so a restart reads it and does not derive it again. Only a seed is kept: never "no seed".
  seedKept(rh, slot) {
    if (!/^seed:[0-9a-f]{64}$/.test(slot)) return null;
    return this.#slot(rh, slot, this.#seeds(slot));
  }
  keepSeed(rh, slot, v) {
    if (!/^seed:[0-9a-f]{64}$/.test(slot) || !v || !Number.isSafeInteger(v.seed)) throw new Error('a kept level seed is a safe integer');
    this.#keep(rh, slot, this.#seeds(slot), v);
  }
  #seedMaps = new Map();
  #seeds(slot) { let m = this.#seedMaps.get(slot); if (!m) { m = new Map(); this.#seedMaps.set(slot, m); } return m; }

  #contract(rid) {
    const row = this.round.get(rid);
    if (!row) return refuse('this seat holds no such round', 404);
    // the store's kept copy where it has one (kanban #742): shared, never changed here
    const contract = typeof this.round.contractOf === 'function' ? this.round.contractOf(rid, row) : decodeRoundContract(new Uint8Array(row.contract));
    // the cheap check first: a round that does not start at 00:00 UTC is no day round, whatever its game
    // the level's day (kanban #3990: `levelDay(contract)` where the seat reads it from the round's day shape - a regtest devnet's short day too)
    let dayStartS; try { dayStartS = this.levelDay ? this.levelDay(contract) : levelDayOf(contract.startTimeMs); } catch { return refuse('that round is not a day round: it does not start at 00:00:00 UTC'); }
    if (!this.dayRound(contract)) return refuse('that round is not a day round: it has no day level');
    let needed; try { needed = receiptsNeeded(contract.gameVerifySlots); } catch { needed = contract.nodes.length; }
    return { ok: true, contract, dayStartS, needed, committee: contract.nodes, keys: contract.nodes.map(toHex), startMs: Number(contract.startTimeMs) };
  }
  #me() { return toHex(this.round.identity.pubkey || this.round.pubkey); }
  #sign(id) { return { key: this.#me(), signature: toHex(schnorr.sign(id, this.round.identity.secret)) }; }
  #heardOf(rh) {
    if (!this.heard.has(rh)) {
      const heard = new Map();
      this.heard.set(rh, heard);
      const mine = this.#slot(rh, 'mine', this.mine);
      if (mine) heard.set(mine.key, [{ candles: mine.candles, signature: mine.signature }]);
      // kanban #6107: a key read twice is on this seat's disk with both readings - after a restart it still counts for none
      for (const { key, readings } of this.#twice(rh)) heard.set(key, readings);
      // kanban #6229: the readings this seat signed over are on its disk with the signature - held again after a restart
      const signed = this.#slot(rh, 'signed', this.signed);
      for (const x of Array.isArray(signed?.readings) ? signed.readings : []) if (!heard.has(x.key)) heard.set(x.key, [{ candles: x.candles, signature: x.signature }]);
    }
    return this.heard.get(rh);
  }
  // the round's `twice:` rows; one that does not parse is skipped, never thrown
  #twice(rh) {
    let rows = []; try { rows = this.db ? this.db.twos.all(rh) : []; } catch { rows = []; }
    return rows.flatMap((r) => {
      try { const v = JSON.parse(r.value); return typeof v.key === 'string' && v.readings.length === 2 ? [v] : []; } catch { return []; }
    });
  }
  /**
   * The readings that count: one a key, from keys that read once; in ascending key order. ONLY THE COMMITTEE'S OF NOW (kanban #6379):
   * a v2 round's id does not name its seats, and a reading taken from a seat that has left since (a reserve seated, another draw)
   * stays held but goes into no set and is asked of none - a set with it stands nowhere (dayLevelReadingsStand).
   */
  #counted(rh, keys) {
    return [...this.#heardOf(rh)].filter(([k, l]) => l.length === 1 && keys.includes(k)).map(([key, [x]]) => ({ key, candles: x.candles, signature: x.signature })).sort(byKey);
  }

  /** POST /day-level-reading: { round, key, candles, signature } - one committee seat's own signed reading of the day. */
  reading(body) {
    const rid = roundOf(body);
    if (!rid) return refuse('a reading names its round (64 hex)', 400);
    const c = this.#contract(rid); if (!c.ok) return c;
    const rh = toHex(rid);
    const key = typeof body.key === 'string' ? body.key.toLowerCase() : '';
    if (!HEX64.test(key) || !c.keys.includes(key)) return refuse('a reading is signed by a key of the round\'s committee');
    const signature = typeof body.signature === 'string' && HEX128.test(body.signature.toLowerCase()) ? body.signature.toLowerCase() : null;
    if (!signature) return refuse('a reading carries its 64-byte signature (128 hex)', 400);
    const bad = checkDayCandles(body.candles, c.dayStartS);
    if (bad) return refuse(`that reading is not of the day: ${bad}`, 400);
    const heard = this.#heardOf(rh), list = heard.get(key) || [];
    if (list.some((x) => x.signature === signature || sameCandles(x.candles, body.candles))) return { ok: true, kept: false };
    if (list.length >= 2) return { ok: true, kept: false };   // a key that read twice counts for none already
    if (!verify(fromHex(signature), dayLevelReadingId({ roundId: rid, dayStartS: c.dayStartS, candles: body.candles }), fromHex(key))) return refuse('that reading does not verify');
    const next = [...list, { candles: body.candles.map((x) => x.slice()), signature }];
    // kanban #6107: both readings of a key that read twice go to disk before they are held. Only a committee key's verified readings come
    // this far: at most one row a key and round
    if (next.length === 2 && this.db) {
      try { this.db.put.run(rh, `twice:${key}`, JSON.stringify({ key, readings: next })); }
      catch (e) { this.log(`day level of round ${rh.slice(0, 16)}: the second reading of ${key.slice(0, 16)} is held in memory only - ${e.message}`); }
    }
    heard.set(key, next);
    return { ok: true, kept: true };
  }

  /** This seat's own reading of the round's day: read once, signed once, kept on disk before it is posted. */
  async ownReading(rid) {
    const c = this.#contract(rid); if (!c.ok) return c;
    const rh = toHex(rid);
    const had = this.#slot(rh, 'mine', this.mine);
    if (had) return { ok: true, ...had };
    if (this.now() < c.startMs) return refuse('the day before this round has not ended yet');
    let got; try { got = await this.readDay(c.dayStartS); } catch (e) { return refuse(`the price sources: ${e.message}`, 503); }
    const bad = checkDayCandles(got && got.candles, c.dayStartS);
    if (bad) return refuse(`the price sources: ${bad}`, 503);
    const id = dayLevelReadingId({ roundId: rid, dayStartS: c.dayStartS, candles: got.candles });
    const mine = { round: rh, ...this.#sign(id), candles: got.candles, source: got.source || null };
    if (this.#slot(rh, 'mine', this.mine)) return { ok: true, ...this.#slot(rh, 'mine', this.mine) };   // a beat that read meanwhile
    this.#keep(rh, 'mine', this.mine, mine);
    this.#heardOf(rh).set(mine.key, [{ candles: mine.candles, signature: mine.signature }]);
    return { ok: true, ...mine };
  }

  /** Who leads the certificate at `now`: the committee's seat 0 until SERVE_AFTER_MS, then the next each LEAD_SLOT_MS. */
  leaderAt(c, now) {
    const slot = now < c.startMs + SERVE_AFTER_MS ? 0 : Math.floor((now - c.startMs - SERVE_AFTER_MS) / LEAD_SLOT_MS);
    return c.keys[slot % c.keys.length];
  }

  /** The certificate this seat would sign of what it holds, or why not. */
  #build(rid, c) {
    const rh = toHex(rid), readings = this.#counted(rh, c.keys);
    const s = dayLevelReadingsStand({ roundId: rid, dayStartS: c.dayStartS, readings, committee: c.committee, threshold: c.needed, verify });
    if (!s.ok) return s;
    return { ok: true, levelHash: toHex(s.levelHash), readings, id: dayLevelCertificateId({ roundId: rid, dayStartS: c.dayStartS, levelHash: s.levelHash, readingIds: s.readingIds }) };
  }

  /** The one certificate id this seat signs for a round: recorded on disk before the signature leaves. Refuses a second -
   *  unless (kanban #4837) the first counts a key this seat now holds two signed readings of and no certificate stands here yet. */
  #signOnce(rh, idHex, readings) {
    const had = this.#slot(rh, 'signed', this.signed);
    if (had && had.id === idHex) return { ok: true, key: had.key, signature: had.signature };   // the same answer again
    if (had) {
      // kanban #4837: a key that signed two readings posted one to some seats and the other to the rest; the seats that saw only the
      // first countersigned a certificate counting it, which the others refused - and the lock below then kept them from the later
      // certificate without that key: the round VOID with six honest seats online. A seat is held to its first certificate unless
      // that certificate counts a key proven (two verified signed readings, held here) to count for none, and it holds no level yet.
      const heard = this.#heardOf(rh);
      const countsNone = Array.isArray(had.keys) && had.keys.some((k) => (heard.get(k) || []).length > 1);
      if (!countsNone || this.#slot(rh, 'held', this.held)) return refuse(`this seat signed another day level for that round (certificate ${had.id.slice(0, 16)})`);
    }
    const sig = this.#sign(fromHex(idHex));
    // kanban #6229: the set signed over is kept with the signature - a leader asks for that same certificate again (#signedSet)
    const set = readings.map((x) => ({ key: String(x.key).toLowerCase(), candles: x.candles, signature: String(x.signature).toLowerCase() }));
    this.#keep(rh, 'signed', this.signed, { id: idHex, ...sig, keys: set.map((x) => x.key), readings: set }, !!had);
    return { ok: true, ...sig };
  }

  /**
   * The certificate this seat signed already, built again of the set it signed - or null (kanban #6229). A seat signs one certificate
   * a round: a leader that signed one and later holds more readings can only ever lead that one, so it asks for it again.
   */
  #signedSet(rid, c) {
    const had = this.#slot(toHex(rid), 'signed', this.signed);
    if (!had || !Array.isArray(had.readings)) return null;
    const s = dayLevelReadingsStand({ roundId: rid, dayStartS: c.dayStartS, readings: had.readings, committee: c.committee, threshold: c.needed, verify });
    if (!s.ok) return null;
    const id = dayLevelCertificateId({ roundId: rid, dayStartS: c.dayStartS, levelHash: s.levelHash, readingIds: s.readingIds });
    return toHex(id) === had.id ? { ok: true, levelHash: toHex(s.levelHash), readings: had.readings, id } : null;
  }

  /** POST /day-level-sign: { round, certificate: { levelHash, readings } } - this seat's countersignature, or why not. */
  sign(body) {
    const rid = roundOf(body);
    if (!rid) return refuse('an ask names its round (64 hex)', 400);
    const c = this.#contract(rid); if (!c.ok) return c;
    const rh = toHex(rid), cert = body.certificate;
    if (!cert || typeof cert !== 'object') return refuse('an ask carries the certificate', 400);
    // kanban #7953: the leader rotates for ever, so without this one crooked member got signatures for a VOID day hours later. Before
    // anything is kept or signed.
    if (this.now() > c.startMs + VOID_AFTER_MS + LEAD_SKEW_MS) return refuse('the day level\'s hour is over');
    // kanban #4565: the ask comes from the round's leader of now (a slot within LEAD_GRACE_MS before, LEAD_SKEW_MS after), shown by its
    // own signature of the certificate - checked below, before anything is kept. A seat that signs locks itself to that certificate
    // (#signOnce): an ask from anyone else let one committee seat lock three honest seats to the six readings it saw, post its own
    // reading to the other three only, and so leave every certificate short of the threshold - the round VOID.
    const lead = body.leader && typeof body.leader === 'object' ? body.leader : null;
    const leadKey = lead && typeof lead.key === 'string' ? lead.key.toLowerCase() : '';
    const leadSig = lead && typeof lead.signature === 'string' && HEX128.test(lead.signature.toLowerCase()) ? lead.signature.toLowerCase() : null;
    if (!HEX64.test(leadKey) || !leadSig) return refuse('an ask carries its leader\'s signature of the certificate (leader: { key, signature })', 400);
    const now = this.now(), leaders = new Set();
    for (let t = now - LEAD_GRACE_MS; t <= now + LEAD_SKEW_MS; t += LEAD_SKEW_MS) leaders.add(this.leaderAt(c, t));
    if (!leaders.has(leadKey)) return refuse('that ask does not come from the round\'s leader of now');
    // a key that read the day twice: the leader shows both readings, and they count for none here as there
    for (const d of Array.isArray(body.doubles) ? body.doubles.slice(0, c.keys.length * 2) : []) if (d && typeof d === 'object') this.reading({ ...d, round: rh });
    // (1) every reading verifies under a committee key, once per key - and the level is their median
    const s = dayLevelReadingsStand({ roundId: rid, dayStartS: c.dayStartS, readings: cert.readings, committee: c.committee, threshold: c.needed, verify });
    if (!s.ok) return refuse(s.why);
    if (String(cert.levelHash || '').toLowerCase() !== toHex(s.levelHash)) return refuse('that certificate names another level than the median of its readings');
    // (2) the set holds every reading this seat holds itself (a key that read twice counts for none, here as there)
    // kanban #4818: a reading is its key and its candles (the reading id the certificate names), not its signature - BIP-340
    // signatures are randomised, so a seat that signed its one reading twice and posted each signature to half the committee split
    // the honest seats by signature and voided the round. Any valid signature of the same candles is the same reading here.
    const inSet = new Map(cert.readings.map((x) => [String(x.key).toLowerCase(), x.candles]));
    const id = dayLevelCertificateId({ roundId: rid, dayStartS: c.dayStartS, levelHash: s.levelHash, readingIds: s.readingIds });
    // kanban #6229: the certificate this seat signed already is signed for good - asked for it again, a reading that came in since
    // does not take that signature back (the same id, the same signature: nothing new is signed)
    const again = this.#slot(rh, 'signed', this.signed)?.id === toHex(id);
    for (const x of again ? [] : this.#counted(rh, c.keys)) if (!sameCandles(inSet.get(x.key), x.candles)) return refuse(`that set leaves out the reading of ${x.key.slice(0, 16)} this seat holds`);
    for (const [key, list] of this.#heardOf(rh)) if (list.length > 1 && inSet.has(key)) return refuse(`${key.slice(0, 16)} read the day twice: its reading counts for none`);
    // (3) it has signed no other certificate for the round
    if (!verify(fromHex(leadSig), id, fromHex(leadKey))) return refuse('the leader\'s signature of that certificate does not verify');   // kanban #4565
    const got = this.#signOnce(rh, toHex(id), cert.readings);
    // kanban #6229: the readings signed over are held here from now on, and served (GET /day-level): a set of them can be built again,
    // also of one only the asking leader held
    if (got.ok) for (const x of cert.readings) this.reading({ ...x, round: rh });
    return got;
  }

  /**
   * POST /day-level-attested: { round, certificate: { levelHash, readings, sigs } } - kept when it stands; the first one only. Past the
   * first hour and HOLD_AFTER_MS only #lateAsk brings a new one (`counted`: its own argument, nothing a request body can set).
   */
  hold(body, { counted = false } = {}) {
    const rid = roundOf(body);
    if (!rid) return refuse('a certificate names its round (64 hex)', 400);
    const c = this.#contract(rid); if (!c.ok) return c;
    const rh = toHex(rid);
    // kanban #4715: the first certificate that stood is kept and never changes - a round already held is answered from what it holds,
    // before any signature check: a replay of the held certificate (or another level) cost the seat ~14 BIP-340 verifies a post.
    const had = this.#slot(rh, 'held', this.held);
    if (had) {
      const lh = body.certificate && typeof body.certificate === 'object' ? body.certificate.levelHash : null;
      const named = lh instanceof Uint8Array && lh.length === 32 ? toHex(lh) : typeof lh === 'string' ? lh.toLowerCase() : '';
      return named === had.levelHash ? { ok: true, kept: false, levelHash: had.levelHash }
        : refuse(`this seat holds day level ${had.levelHash.slice(0, 16)} for that round: a different level (${HEX64.test(named) ? named.slice(0, 16) : 'none named'}) is refused`);
    }
    // kanban #6107: past the first hour and HOLD_AFTER_MS a certificate is not taken from one sender: only #lateAsk brings a new one.
    if (!counted && this.now() > c.startMs + VOID_AFTER_MS + HOLD_AFTER_MS) return refuse('past the first hour a level is taken from several seats\' word');
    const s = dayLevelStands({ roundId: rid, dayStartS: c.dayStartS, certificate: body.certificate, committee: c.committee, threshold: c.needed, verify });
    if (!s.ok) return refuse(s.why);
    const cert = body.certificate;
    const kept = { levelHash: s.levelHash, dayStartS: c.dayStartS, readings: cert.readings.map((x) => ({ key: String(x.key).toLowerCase(), candles: x.candles, signature: String(x.signature).toLowerCase() })),
      sigs: cert.sigs.filter((x) => x && s.signed.includes(String(x.key).toLowerCase())).map((x) => ({ key: String(x.key).toLowerCase(), signature: String(x.signature).toLowerCase() })) };
    this.#keep(rh, 'held', this.held, kept);
    this.stood.set(rh, { levelHash: s.levelHash, dayStartS: c.dayStartS, candles: s.candles });   // kanban #4715: checked just now
    for (const x of kept.readings) this.reading({ round: rh, ...x });   // the readings travel with it
    return { ok: true, kept: true, levelHash: s.levelHash };
  }

  /** The attested day level of a round: { levelHash, dayStartS, candles (cents) } once a certificate stood here, else null. */
  levelHeld(rid) {
    const rh = toHex(rid);
    // kanban #4715: the held certificate is checked once - when it is kept, or once after a restart as read back from disk - not
    // again for every entry at the day round's door (each check was ~14 BIP-340 verifies on the seat's one thread, for free entries).
    if (this.stood.has(rh)) { const v = this.stood.get(rh); return v ? { ...v, candles: v.candles.map((x) => x.slice()) } : null; }
    const k = this.#slot(rh, 'held', this.held);
    if (!k) return null;
    const c = this.#contract(rid);
    if (!c.ok) return null;
    const s = dayLevelStands({ roundId: rid, dayStartS: k.dayStartS, certificate: k, committee: c.committee, threshold: c.needed, verify });
    const v = s.ok ? { levelHash: s.levelHash, dayStartS: k.dayStartS, candles: s.candles } : null;
    this.stood.set(rh, v);   // a certificate on disk that does not stand stays refused (fail closed), without re-checking it
    return v ? { ...v, candles: v.candles.map((x) => x.slice()) } : null;
  }
  /** VOID (ruling 12010 item 2): no attested value by start_time + 3,600 s. */
  voided(rid, now = this.now()) {
    const c = this.#contract(rid);
    return !!c.ok && now >= c.startMs + VOID_AFTER_MS && !this.levelHeld(rid);
  }
  /** Whether this seat may take an entry of the round now: entries open at start_time + 600 s, and only once the level is held. */
  entryOpen(rid, now = this.now()) {
    const c = this.#contract(rid); if (!c.ok) return c;
    // kanban #5529: beat() reads no level outside the committee, so a seat there without one must not call the round VOID
    if (!c.keys.includes(this.#me()) && !this.levelHeld(rid)) return refuse('this seat is not in that day round\'s committee, so it takes no entry of it');
    if (now < c.startMs + ENTRY_OPEN_AFTER_MS) return refuse('the day round takes entries from start_time + 600 s');
    // kanban #5219, #5363: no entry, so no attempt, while the level or its seed is not here (`door`: POST /entry answers with this status)
    if (!this.levelHeld(rid)) {
      if (this.voided(rid, now)) return refuse('the day round is VOID: no attested level by start_time + 3,600 s', 503);
      return { ...refuse('this seat does not hold the day\'s attested level yet: it is being prepared', 503), door: true };
    }
    const seed = this.seedState?.(rid);   // unset (a bare DayLevel): no seed is asked of anybody
    if (seed && !seed.ready) return { ...refuse(`the day's level is ${seed.refused ? 'not there' : 'being prepared'}: ${seed.why}`, seed.refused ? 409 : 503), door: true };
    return { ok: true };
  }

  /** GET /day-level?round=: the readings and the certificate this seat holds. */
  list(roundHex) {
    if (!HEX64.test(String(roundHex))) return refuse('GET /day-level?round=<id>', 400);
    const c = this.#contract(fromHex(roundHex)); if (!c.ok) return c;
    const held = this.#slot(roundHex, 'held', this.held);
    const readings = [];
    for (const [key, list] of this.#heardOf(roundHex)) for (const x of list) readings.push({ key, candles: x.candles, signature: x.signature });
    return { ok: true, round: roundHex, dayStartS: c.dayStartS, readings: readings.sort(byKey), certificate: held ? { levelHash: held.levelHash, readings: held.readings, sigs: held.sigs } : null };
  }

  async #post(rid, door, body) {
    return Promise.all(this.peersFor(rid).map(async (base) => {
      try {
        const r = await this.fetcher(`${baseOf(base)}/${door}`, { method: 'POST', body: JSON.stringify(body), signal: AbortSignal.timeout(5000) });
        if (!r.ok) { try { await r.body?.cancel?.(); } catch { /* gone */ } return null; }
        return await cappedJson(r, POST_ANSWER_MAX_BYTES);   // kanban #4599: read up to a cap, never a peer's answer whole
      } catch { return null; }
    }));
  }

  /** As leader: build, sign, collect the threshold, hand it out. */
  async lead(rid) {
    const c = this.#contract(rid); if (!c.ok) return c;
    const rh = toHex(rid);
    if (this.#slot(rh, 'held', this.held)) return { ok: true, held: true };
    // every reading the committee holds first (GET /day-level of every seat): a set that leaves out one some seat holds is refused by it
    if (this.#counted(rh, c.keys).length < c.keys.length && (await this.catchUp(rid, { all: true })).held) return { ok: true, held: true };
    let b = this.#build(rid, c); if (!b.ok) return b;
    let own = this.#signOnce(rh, toHex(b.id), b.readings);
    if (!own.ok) {   // kanban #6229: this seat signed a certificate of fewer readings - it leads that one, or none
      const before = this.#signedSet(rid, c); if (!before) return own;
      b = before;
      own = this.#signOnce(rh, toHex(b.id), b.readings); if (!own.ok) return own;
    }
    const cert = { levelHash: b.levelHash, readings: b.readings };
    const doubles = [];
    for (const [key, list] of this.#heardOf(rh)) if (list.length > 1 && c.keys.includes(key)) for (const x of list.slice(0, 2)) doubles.push({ key, candles: x.candles, signature: x.signature });
    // kanban #4565: the leader's own signature of the certificate travels with the ask - the seats countersign only their leader's
    const got = await this.#post(rid, 'day-level-sign', { round: rh, certificate: cert, leader: { key: own.key, signature: own.signature }, ...(doubles.length ? { doubles } : {}) });
    const sigs = [{ key: own.key, signature: own.signature }, ...got.filter((x) => x && typeof x.key === 'string' && typeof x.signature === 'string').map((x) => ({ key: x.key, signature: x.signature }))];
    const full = { ...cert, sigs };
    const kept = this.hold({ round: rh, certificate: full });
    if (!kept.ok) return kept;
    await this.#post(rid, 'day-level-attested', { round: rh, certificate: full });
    return { ok: true, levelHash: b.levelHash, signed: sigs.length };
  }

  /** A seat without a certificate asks the committee for its readings and certificate (GET /day-level). */
  async catchUp(rid, { all = false, late = false } = {}) {
    if (late) return this.#lateAsk(rid);
    const rh = toHex(rid);
    for (const base of this.peersFor(rid)) {
      if (!all && this.#slot(rh, 'held', this.held)) break;
      try {
        const r = await this.fetcher(`${baseOf(base)}/day-level?round=${rh}`, { signal: AbortSignal.timeout(10000) });
        if (!r.ok) continue;
        const j = await cappedJson(r, FETCH_MAX_BYTES);
        for (const x of Array.isArray(j.readings) ? j.readings.slice(0, 32) : []) this.reading({ round: rh, ...x });
        if (j.certificate && !this.#slot(rh, 'held', this.held) && this.hold({ round: rh, certificate: j.certificate }).ok && !all) return { ok: true, held: true };
      } catch { /* that seat is down or slow */ }
    }
    return { ok: true, held: !!this.#slot(rh, 'held', this.held) };
  }

  /**
   * kanban #6107: the ask past the first hour, when the certificate held is the one this seat keeps for the round. It asks EVERY seat at
   * once and holds a level only when at least (committee - threshold + 1) of them name it - more than can be bad - and more seats
   * name it than name every other level together plus the seats that did not answer: a silent seat may hold another. `asked` is how
   * many seats were asked, `answered` how many answered at all; `need` how many must name one.
   */
  async #lateAsk(rid) {
    const c = this.#contract(rid); if (!c.ok) return c;
    const rh = toHex(rid), need = c.keys.length - c.needed + 1;
    const got = await Promise.all([...new Set(this.peersFor(rid).map(baseOf))].map(async (base) => {
      try {
        const r = await this.fetcher(`${base}/day-level?round=${rh}`, { signal: AbortSignal.timeout(10000) });
        if (!r.ok) { try { await r.body?.cancel?.(); } catch { /* gone */ } return null; }
        const j = await cappedJson(r, FETCH_MAX_BYTES);
        for (const x of Array.isArray(j.readings) ? j.readings.slice(0, 32) : []) this.reading({ round: rh, ...x });
        return { certificate: j.certificate };
      } catch { return null; }   // that seat is down or slow
    }));
    const answered = got.filter(Boolean).length;
    const named = new Map();   // level hash -> the certificates that name it, one a seat
    for (const x of got) {
      const lh = typeof x?.certificate?.levelHash === 'string' ? x.certificate.levelHash.toLowerCase() : '';
      if (HEX64.test(lh)) named.set(lh, [...(named.get(lh) || []), x.certificate]);
    }
    // each level is checked once: the first of its certificates that stands speaks for all the seats that name it
    const standing = [];
    for (const certificates of named.values()) {
      const certificate = certificates.find((x) => {
        try { return dayLevelStands({ roundId: rid, dayStartS: c.dayStartS, certificate: x, committee: c.committee, threshold: c.needed, verify }).ok; } catch { return false; }
      });
      if (certificate) standing.push({ certificate, seats: certificates.length });
    }
    // a level that counts a seat's reading where this seat holds two of that seat gives way to one that counts none such; alone it stays,
    // or one bad seat could show a second reading afterwards and void every honest level (#6107)
    const counts2 = (x) => x.certificate.readings.some((r) => (this.#heardOf(rh).get(String(r.key).toLowerCase()) || []).length > 1);
    if (standing.some((x) => !counts2(x))) for (let i = standing.length - 1; i >= 0; i--) if (counts2(standing[i])) standing.splice(i, 1);
    standing.sort((a, b) => b.seats - a.seats);
    const [top] = standing;
    const silent = got.length - answered, other = [...named.values()].reduce((n, x) => n + x.length, 0) - (top?.seats || 0);
    if (top && top.seats >= need && top.seats > other + silent) this.hold({ round: rh, certificate: top.certificate }, { counted: true });
    const held = !!this.#slot(rh, 'held', this.held);
    if (!held && !this.asked.has(`${rh}:late-said`)) {
      this.asked.set(`${rh}:late-said`, this.now());
      this.log(`day level of round ${rh.slice(0, 16)}: none held past the first hour - ${top ? `${top.seats} name the level most seats name, ${other} name another and ${silent} did not answer` : `no seat names a level that stands, ${silent} did not answer`}; ${need} must name one, and more than the others and the silent together`);
    }
    return { ok: true, held, asked: got.length, answered, need };
  }

  /**
   * The open rounds a beat looks at, in the order they opened; a list of its own, so a round closed or opened during the beat does not
   * move it. From the store's kept ids and contracts only those whose start a beat can act on (kanban #5233: openRounds read every
   * open round, and past the 8,192 kept parses decoded each again every beat). A round's start is part of its id, so it never moves.
   */
  #beatRounds(now) {
    const round = this.round;
    if (typeof round.openHeld === 'function' && typeof round.contractOf === 'function') {
      return round.openHeld().filter((rid) => {
        const contract = round.contractOf(rid);
        if (!contract) return false;
        const startMs = Number(contract.startTimeMs);
        return now >= startMs && (now < startMs + VOID_AFTER_MS || startMs % 3600000 === 0);   // kanban #6107: a day round starts on a whole hour
      });
    }
    return (round.openRounds ? round.openRounds() : []).map((r) => (r.roundId instanceof Uint8Array ? r.roundId : fromHex(String(r.roundId))));
  }

  /** One beat: for each open day round whose day has ended, this seat's reading (once), its lead when it is its turn, catch-up. */
  async beat() {
    const now = this.now(), me = this.#me(), out = [];
    for (const rid of this.#beatRounds(now)) {
      const c = this.#contract(rid);
      if (!c.ok || !c.keys.includes(me) || now < c.startMs) continue;
      const rh = toHex(rid);
      if (this.#slot(rh, 'held', this.held)) continue;
      // kanban #6107: a seat away over the whole first hour never asked again and said VOID all day, while the others held the level. Past
      // the hour it reads and leads nothing more; it only takes the certificate the committee made in time: for HOLD_AFTER_MS as in the
      // hour, then the one most seats name (#lateAsk).
      if (now >= c.startMs + VOID_AFTER_MS + HOLD_AFTER_MS) {
        if (now - (this.asked.get(`${rh}:late`) || 0) < LATE_ASK_EVERY_MS) continue;
        this.asked.set(`${rh}:late`, now);
        const got = await this.catchUp(rid, { late: true });
        if (got.ok && !got.held && got.answered < got.asked) this.asked.set(`${rh}:late`, now - LATE_ASK_EVERY_MS + LATE_RETRY_MS);
        out.push(['catch-up', got]);
        continue;
      }
      const inHour = now < c.startMs + VOID_AFTER_MS;
      const last = this.asked.get(rh) || 0;
      if (inHour && !this.#slot(rh, 'mine', this.mine) && now - last >= ASK_EVERY_MS) {
        this.asked.set(rh, now);
        const mine = await this.ownReading(rid);
        out.push(['reading', mine.ok ? { ok: true } : mine]);
        if (mine.ok) { const { ok, source, ...body } = mine; await this.#post(rid, 'day-level-reading', body); }
      }
      const heard = this.#counted(rh, c.keys).length;
      if (inHour && this.leaderAt(c, now) === me && (heard === c.keys.length || now >= c.startMs + SERVE_AFTER_MS)) out.push(['lead', await this.lead(rid)]);
      else if (now >= c.startMs + SERVE_AFTER_MS && now - (this.asked.get(`${rh}:ask`) || 0) >= ASK_EVERY_MS) {
        this.asked.set(`${rh}:ask`, now);
        out.push(['catch-up', await this.catchUp(rid)]);
      }
    }
    return out;
  }
}
