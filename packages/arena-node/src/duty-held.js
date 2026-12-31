// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
/**
 * WHAT A DAY DUTY HOLDS OUTLIVES A RESTART (kanban #7976): held-<item>.json in the duty's folder, beside its status file. The held postings
 * (kanban #6108) and the marker postings in the mempool, with their bytes and their parents' bytes (each parent once, in `parents` by txid), the postings given up that no pass has
 * judged yet (givenUp: bytes, markers, when), those given up last (letGo) and the time out of the mempool each given-up one has used (used: no
 * bytes). A file without givenUp or used reads as one with none.
 * Markers are never read from the file: they come from the bytes (markersOf), the file only says which of them count.
 */
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { postedSeriesOf } from '../../arena-protocol/src/duty.js';

export const HELD_MAX_BYTES = 4 * 1024 * 1024;

/** The bytes of `hex` when they are the transaction `txid` (display order), else a throw. */
const bytesOf = (txid, hex) => {
  const raw = fromHex(hex);
  if (toHex(Uint8Array.from(parseTransaction(raw).txid).reverse()) !== txid) throw new Error(`bytes that are not ${String(txid).slice(0, 16)}`);
  return raw;
};
const num = (x) => { if (!Number.isFinite(x)) throw new Error('not a time'); return x; };

/**
 * -> { postings: [{ txid, raw, marks, anc, seen, ms, asked, leftAt, live }], givenUp: [{ txid, raw, marks, seen, atMs }],
 * letGo: [[slot, { atMs, at, txid }]], used: [[txid, { ms, leftAt, at }]], bad: [why] }; never throws.
 * No time of the file is later than `nowMs` (seen, leftAt, atMs, used's at): a clock that was ahead does not outlive the restart.
 * `marks` are markersOf(raw)'s own, each with the speaker the file names. What does not fit is left out and named in `bad`.
 */
export function readHeld(file, item, markersOf, nowMs) {
  const out = { postings: [], givenUp: [], letGo: [], used: [], bad: [] };
  let kept;
  try {
    kept = JSON.parse(readFileSync(file, 'utf8'));
    if (!kept || kept.item !== item || !Array.isArray(kept.postings) || !Array.isArray(kept.letGo)) throw new Error('not this duty\'s file');
  } catch (e) { out.bad.push(e.code === 'ENOENT' ? 'no file yet' : e.message); return out; }
  const past = (x) => Math.min(num(x), nowMs);
  // a parent stands once in the file: read and checked against its txid once, however many rows name it
  const read = new Map();                        // txid -> its bytes, null: missing or not its own
  const parent = (txid) => {
    if (!read.has(txid)) {
      try { read.set(txid, bytesOf(txid, kept.parents[txid])); } catch { read.set(txid, null); }
    }
    const raw = read.get(txid);
    if (!raw) throw new Error(`no parent ${String(txid).slice(0, 16)}`);
    return { txid, raw };
  };
  // what a held row and a given-up one share: the bytes are the txid's, and every marker named is one they carry
  const posting = (p) => {
    const raw = bytesOf(p.txid, p.raw);
    const has = markersOf(raw);
    const marks = p.marks.map((w) => {
      const m = has.find((x) => x.slot === w.slot && x.tag === w.tag);
      if (!m) throw new Error(`a marker ${p.txid.slice(0, 16)} does not carry`);
      return { marker: m, speaker: w.speaker && typeof w.speaker.creator === 'string' ? w.speaker : null };
    });
    if (!marks.length) throw new Error('no marker');
    return { txid: p.txid, raw, marks, seen: Number.isFinite(p.seen) ? Math.min(p.seen, nowMs) : null, ...(Number.isFinite(p.kin) ? { kin: Math.min(p.kin, nowMs) } : {}) };
  };
  for (const p of kept.postings) {
    try {
      const { txid, raw, marks, seen, kin } = posting(p);
      const anc = p.anc ? { all: p.anc.all === true, list: p.anc.list.map(parent) } : undefined;
      const live = p.live !== undefined;
      out.postings.push({ txid, raw, marks, anc, seen, ...(kin === undefined ? {} : { kin }), ms: num(p.ms), asked: num(p.asked),
        leftAt: past(live ? p.live : p.leftAt), live });
    } catch (e) { out.bad.push(e.message); }
  }
  // a list an older file does not have
  const newer = (name, what) => {
    if (kept[name] === undefined || Array.isArray(kept[name])) return kept[name] || [];
    out.bad.push(`${what}: not a list`); return [];
  };
  for (const p of newer('givenUp', 'given up')) {
    try { out.givenUp.push({ ...posting(p), atMs: past(p.atMs) }); } catch (e) { out.bad.push(`given up: ${e.message}`); }
  }
  for (const row of kept.letGo) {
    try { const [slot, g] = row; out.letGo.push([num(slot), { atMs: past(g.atMs), at: num(g.at), txid: String(g.txid) }]); } catch (e) { out.bad.push(e.message); }
  }
  for (const row of newer('used', 'used time')) {
    try {
      const [txid, o] = row;
      if (!/^[0-9a-f]{64}$/.test(txid)) throw new Error('not a txid');
      out.used.push([txid, { ms: num(o.ms), leftAt: past(o.leftAt), at: past(o.at) }]);
    } catch (e) { out.bad.push(`used time: ${e.message}`); }
  }
  return out;
}

/**
 * WHICH ROWS STAY WHEN NOT ALL CAN (kanban #7976), for memory and file alike: -> `rows` in the order they are to be taken. A group is the day slot, tag
 * and series a row publishes (a row of several markers: its latest slot). In a slot one row of each group in turn, the group known longest first; in a
 * group the longest known row first, whatever its rank, then the others by `rank`, the longest known first. The slots take turns, the latest first, so copies of one day's posting, or other series beside it, take
 * no place of another day's, and the first posting of each slot stays. `of(row)` -> { marks: [{ slot, tag }], series: [hex], age: ms (undefined: the newest), rank }.
 */
export function keepOrder(rows, of) {
  const groups = new Map();
  for (const row of rows) {
    const { marks, series, age = Number.MAX_VALUE, rank = 0 } = of(row);
    const slot = Math.max(...marks.map((m) => m.slot));
    const tag = marks.filter((m) => m.slot === slot).map((m) => m.tag).sort()[0];
    const key = `${slot}|${tag}|${[...series].sort().join(',')}`;
    let g = groups.get(key);
    if (!g) groups.set(key, g = { slot, age, list: [] });
    else if (age < g.age) g.age = age;
    g.list.push({ row, age, rank });
  }
  const slots = new Map();
  for (const g of groups.values()) {
    // the longest known before any rank: later copies, however many and wherever they stand now, never go before what they copy
    const first = g.list.reduce((a, b) => (b.age < a.age || (b.age === a.age && b.rank < a.rank) ? b : a));
    g.list.sort((a, b) => (b === first) - (a === first) || a.rank - b.rank || a.age - b.age);
    if (!slots.has(g.slot)) slots.set(g.slot, []);
    g.list.forEach((x, turn) => slots.get(g.slot).push({ row: x.row, turn, g }));
  }
  const taken = [];
  for (const list of slots.values()) list.sort((a, b) => a.turn - b.turn || a.g.age - b.g.age).forEach((x, place) => taken.push({ ...x, place }));
  return taken.sort((a, b) => a.place - b.place || b.g.slot - a.g.slot).map((x) => x.row);
}

// what a row's text holds beside its bytes, the names of its parents and its markers: never below it
const ROW_ALLOWANCE = 400;

/**
 * The file's text: at most `max` rows and HELD_MAX_BYTES, held and given up counted together, and at most `max` of `used`, the last held. Full, keepOrder
 * says which stay: of one group first the LONGEST KNOWN row, one with no `seen` as the newest: a copy can only be written after what it copies. Then the
 * rows held or given up before the live ones (`live`: in the mempool) - what left the mempool stands nowhere else. A row's `series` (else read
 * from its bytes) is not written.
 * Rows come with their bytes as they are. THEY ARE CHOSEN BEFORE ANYTHING IS WRITTEN OUT, their size reckoned from lengths: text made of all of
 * them first was more than a heap holds. A parent's bytes stand once, in `parents` by txid, and a row names its txids. A row too large is passed
 * over, the next ones are still tried.
 */
export function heldText(item, postings, letGo, max, givenUp = [], used = []) {
  const lastHeld = [...used].sort((a, b) => b[1].at - a[1].at).slice(0, max);
  const frame = { item, postings: [], givenUp: [], parents: {}, letGo, used: lastHeld };
  const rows = [...postings, ...givenUp];
  const of = (r) => ({ marks: r.marks, series: r.series ?? postedSeriesOf(r.raw), age: r.kin ?? r.seen ?? undefined, rank: r.live === undefined ? 0 : 1 });
  const chosen = new Set(), parents = new Map();
  let bytes = Buffer.byteLength(JSON.stringify(frame)) + 1;
  for (const r of keepOrder(rows, of)) {
    if (chosen.size >= max) break;
    let size = ROW_ALLOWANCE + 2 * r.raw.length + Buffer.byteLength(JSON.stringify(r.marks));
    const more = new Map();                      // the parents no chosen row has brought yet
    for (const a of r.anc ? r.anc.list : []) {
      size += a.txid.length + 3;
      if (!parents.has(a.txid) && !more.has(a.txid)) { more.set(a.txid, a.raw); size += a.txid.length + 6 + 2 * a.raw.length; }
    }
    if (bytes + size > HELD_MAX_BYTES) continue;
    bytes += size; chosen.add(r);
    for (const [txid, raw] of more) parents.set(txid, raw);
  }
  const written = ({ series, ...r }) => ({ ...r, raw: toHex(r.raw), ...(r.anc ? { anc: { all: r.anc.all, list: r.anc.list.map((a) => a.txid) } } : {}) });
  const left = (list) => list.filter((r) => chosen.has(r)).map(written);
  return `${JSON.stringify({ ...frame, postings: left(postings), givenUp: left(givenUp), parents: Object.fromEntries([...parents].map(([txid, raw]) => [txid, toHex(raw)])) })}\n`;
}

/** Through a temporary file, so a stop in the middle leaves the last whole one. */
export function writeHeld(file, text) {
  writeFileSync(`${file}.tmp`, text);
  renameSync(`${file}.tmp`, file);
}
