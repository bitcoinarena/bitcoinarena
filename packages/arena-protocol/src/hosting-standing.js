// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// HOSTING IS PART OF THE ROLES (multiplayer_p2p.md §25B.6, protocol 41, kanban #3982, #3925 step 8). A node is drawn for a round of 41 or later
// only if it holds hosting standing at the round's census height, and standing is earned by the daily hosting test:
//
//   DAY         the UTC day (a regtest devnet: its duty day, ARENA_DUTY_DAY_MS, as the day rounds take it - day-round.js dayLengthFits)
//   PROBERS     for each node of the census at the day's anchor (duty.js anchorHeight: the first block whose median time is past the day's start
//               less 3 h), HOSTING_PROBERS (9) of that census's nodes, the node itself left out: drawn by bond - every output of a key summed into
//               its weight, its ticket H("ARENA/v1/HostingProbers" || network || day || subject || its lowest outpoint), score ticket / weight,
//               lowest first (the duty order's rule, kanban #1325: an outpoint costs a bond, a key does not). The census is read at 41, so a
//               node the hosting root in force there leaves out (no standing) is no prober: "a prober that itself has no standing does not count"
//   SLOT        prober i (0 = first drawn) tests in slot i of HOSTING_PROBERS equal slots of the day, at H("ARENA/v1/HostingProbeTime" || ...)
//               into the slot's first part - so the nine tests are spread over the day and nobody can choose the minute
//   ATTEST      HOSTING_ATTEST { node, day, prober, passed, at } signed by the prober (BIP-340 over its tagged id), handed to the node and the seats
//   STANDING    for day d: at least HOSTING_PASSES (5) of the node's 9 drawn probers attest passed = 1 for day d
//   ROOT        the duty posting made on day D (it posts day D+1's rounds) commits, in an OP_RETURN "ARN" 'H' || day u32 || root, the nodes of
//               day D-1's anchor census WITHOUT standing; the bundle beside it (GET /hosting/standing) carries, for every node of that census
//               with standing, the 5 passing attests that prove it. A round of 41 is governed by the newest such marker confirmed at or below
//               its census height (the first confirmed of a day), at most HOSTING_ROOT_STALE_DAYS old; its census is the chain census less
//               every output of a node the bundle does not prove standing for. No marker in force: no filter (the first day of 41)
//   FLOOR       (ruling 12701 on kanban #4392 (3)) if leaving the set out would bring any role of the census below its census minimum, the set is
//               not applied that day for that census (arena-node roster.js hostingFloorRole): a network whose nodes mostly cannot host keeps drawing
//
// Kanban #4392: ruled in comment 12701 - (1)-(6) as built, with the floor above and a standard-safe carrier (2); (7) the in-round miss report is a card of its own.
import { Writer, Reader } from './encode.js';
import { taggedHash, bytesToBigInt, toHex, fromHex } from './hash.js';
import { TAG, TYPE_HOSTING_ATTEST, PROTOCOL_VERSION, speaksVersion, HOSTING_VERSION } from './constants.js';
import { parseTransaction, commitmentsOf, OP_RETURN } from './tx.js';
import { HOSTING_PROBERS, HOSTING_PASSES } from './hosting.js';
import { verifyStallNote, STALL_STAGE, HOSTING_MISS_QUORUM } from './stall.js';

export { HOSTING_VERSION, HOSTING_PROBERS, HOSTING_PASSES };
/** The test's day: 86,400,000 ms everywhere (a regtest devnet passes its own). */
export const HOSTING_DAY_MS = 86400000;
/** A root older than this many days before its round's census governs nothing (the duty postings stopped: no stale set keeps nodes out). */
export const HOSTING_ROOT_STALE_DAYS = 3;
/** A prober's test time lies in the first part of its slot: the slot less this margin, so a test that takes its full minutes ends inside it. */
export const HOSTING_SLOT_MARGIN_MS = 10 * 60000;
/** An attest's length: type, version, node, day, prober, passed, at, signature. */
export const HOSTING_ATTEST_BYTES = 1 + 2 + 32 + 4 + 32 + 1 + 8 + 64;
/** How far a prober's signed probe ask's time may be from the node's clock. */
export const HOSTING_ASK_SKEW_MS = 5 * 60000;

/** Does a round of version `v` run the draw filter? */
export const runsHostingRule = (v) => Number.isInteger(Number(v)) && Number(v) >= HOSTING_VERSION;

const hx = (k) => (typeof k === 'string' ? k.toLowerCase() : toHex(k));
const b32 = (k, what) => {
  const b = typeof k === 'string' ? fromHex(k.toLowerCase()) : k;
  if (!(b instanceof Uint8Array) || b.length !== 32) throw new Error(`a hosting record names a 32-byte ${what}`);
  return b;
};
const dayOk = (d) => Number.isInteger(d) && d >= 0 && d <= 0xffffffff;

/** The day of a moment, and a day's start. */
export const hostingDayOf = (ms, dayMs = HOSTING_DAY_MS) => Math.floor(Number(ms) / Number(dayMs));
export const hostingDayStartMs = (day, dayMs = HOSTING_DAY_MS) => day * Number(dayMs);

// ---- HOSTING_ATTEST ----
function attestBody({ node, day, prober, passed, at }) {
  if (!dayOk(day)) throw new Error('a HOSTING_ATTEST names a day');
  if (typeof passed !== 'boolean') throw new Error('a HOSTING_ATTEST says passed or not');
  const w = new Writer();
  w.u8(TYPE_HOSTING_ATTEST); w.u16(PROTOCOL_VERSION); w.bytes32(b32(node, 'node key')); w.u32(day); w.bytes32(b32(prober, 'prober key'));
  w.u8(passed ? 1 : 0); w.u64(BigInt(at));
  return w.finish();
}
/** The id a prober signs. */
export const hostingAttestId = (a) => taggedHash(TAG.hostingAttest, attestBody(a));
/** The attest's bytes, signed: `sign(id)` with the prober's key. */
export function signHostingAttest(a, sign) {
  const body = attestBody(a);
  return Uint8Array.from([...body, ...sign(taggedHash(TAG.hostingAttest, body))]);
}
export function decodeHostingAttest(bytes) {
  const r = new Reader(bytes);
  if (r.u8() !== TYPE_HOSTING_ATTEST) throw new Error('that is not a HOSTING_ATTEST');
  if (!speaksVersion(r.u16())) throw new Error('a HOSTING_ATTEST of another protocol version');
  const node = r.bytes32(); const day = r.u32(); const prober = r.bytes32(); const p = r.u8(); const at = r.u64(); const signature = r.bytes(64);
  if (p > 1) throw new Error('a HOSTING_ATTEST says passed 0 or 1');
  if (r.at !== bytes.length) throw new Error('trailing bytes after the HOSTING_ATTEST');
  return { node, day, prober, passed: p === 1, at, signature };
}
/** An attest that stands: decodes and is signed by the prober it names. { ok, attest: { node hex, day, prober hex, passed, at } } or why not. */
export function verifyHostingAttest(bytes, { verify }) {
  let a; try { a = decodeHostingAttest(bytes); } catch (e) { return { ok: false, why: e.message }; }
  let good = false; try { good = verify(a.signature, hostingAttestId(a), a.prober) === true; } catch { good = false; }
  if (!good) return { ok: false, why: 'that HOSTING_ATTEST is not signed by the prober it names' };
  return { ok: true, attest: { node: toHex(a.node), day: a.day, prober: toHex(a.prober), passed: a.passed, at: a.at } };
}

// ---- WHO PROBES A NODE, AND WHEN ----
const cmpOut = (a, b) => { for (let i = 0; i < 32; i++) if (a.txid[i] !== b.txid[i]) return a.txid[i] - b.txid[i]; return a.vout - b.vout; };
function proberTicket(networkId, day, subject, entry) {
  const w = new Writer(); w.bytes32(b32(networkId, 'network id')); w.u32(day); w.bytes32(b32(subject, 'node key')); w.bytes32(entry.txid); w.u32(entry.vout);
  return bytesToBigInt(taggedHash(TAG.hostingProbers, w.finish()));
}
/**
 * THE NODE'S PROBERS FOR A DAY: up to HOSTING_PROBERS node keys (hex) of `entries` (the census at the day's anchor, read at 41: { pubkey, txid,
 * vout, bondSats }), the subject left out, in draw order (rank 0 first).
 */
export function drawHostingProbers({ networkId, day, subject, entries, count = HOSTING_PROBERS }) {
  const me = hx(subject);
  const byKey = new Map();
  for (const e of entries || []) {
    if (!e || !(e.pubkey instanceof Uint8Array) || !(e.txid instanceof Uint8Array)) continue;
    const k = toHex(e.pubkey);
    if (k === me) continue;
    const had = byKey.get(k);
    if (!had) { byKey.set(k, { entry: e, w: BigInt(e.bondSats || 0) }); continue; }
    had.w += BigInt(e.bondSats || 0);
    if (cmpOut(e, had.entry) < 0) had.entry = e;
  }
  const scored = [...byKey.entries()].filter(([, x]) => x.w > 0n).map(([k, x]) => ({ k, t: proberTicket(networkId, day, me, x.entry), w: x.w, entry: x.entry }));
  scored.sort((a, b) => { const l = a.t * b.w, r = b.t * a.w; return l < r ? -1 : l > r ? 1 : cmpOut(a.entry, b.entry); });
  return scored.slice(0, count).map((x) => x.k);
}
/** The node keys a census holds (hex, sorted, once each): the subjects of a day's test. */
export const hostingSubjectsOf = (entries) => [...new Set((entries || []).filter((e) => e && e.pubkey instanceof Uint8Array && BigInt(e.bondSats || 0) > 0n).map((e) => toHex(e.pubkey)))].sort();

/** When prober `rank` tests `subject` on `day`: { slotFromMs, slotToMs, atMs }. */
export function hostingProbeTime({ networkId, day, subject, prober, rank, dayMs = HOSTING_DAY_MS, probers = HOSTING_PROBERS }) {
  if (!Number.isInteger(rank) || rank < 0 || rank >= probers) throw new Error(`a prober's rank is 0 to ${probers - 1}`);
  const len = Math.floor(Number(dayMs) / probers);
  const from = hostingDayStartMs(day, dayMs) + rank * len;
  const room = Math.max(1, len - Math.min(HOSTING_SLOT_MARGIN_MS, Math.floor(len / 2)));
  const w = new Writer(); w.bytes32(b32(networkId, 'network id')); w.u32(day); w.bytes32(b32(subject, 'node key')); w.bytes32(b32(prober, 'prober key'));
  const off = Number(bytesToBigInt(taggedHash(TAG.hostingProbeTime, w.finish())) % BigInt(room));
  return { slotFromMs: from, slotToMs: from + len, atMs: from + off };
}

// ---- A PROBER'S SIGNED ASK AT GET /hosting/probe (ruling on kanban #3976 (2): the door answers only a census key) ----
// A "TEST NOW" ASK IS MARKED (kanban #4640): GET /hosting/test runs for whoever names a node, and its asks were counted on the prober's key
// like the drawn daily test's - two stranger runs took a drawn prober's whole day at an honest node (429 in its slot, no attest). An ask made
// for "Test now" signs one more byte (HOSTING_ASK_NOW) after the time, and the door counts it apart from the daily test's. Backward
// compatible: an unmarked ask (the daily test's) hashes exactly as before; only a marked ask is new, and a node before #4640 refuses it (401).
export const HOSTING_ASK_NOW = 'now';
/** The 32 bytes a prober signs: the node asked, the seed, the length, the prober, the time (ms) - and for a "Test now" ask (`kind` 'now') a 1. */
export function hostingProbeAskDigest({ subject, seed, n, prober, atMs, kind = null }) {
  const w = new Writer(); w.bytes32(b32(subject, 'node key')); w.bytes32(b32(seed, 'seed')); w.u32(Number(n)); w.bytes32(b32(prober, 'prober key')); w.u64(BigInt(atMs));
  if (kind === HOSTING_ASK_NOW) w.u8(1);
  else if (kind !== null && kind !== undefined) throw new Error(`a probe ask's kind is '${HOSTING_ASK_NOW}' or none`);
  return taggedHash(TAG.hostingProbeAsk, w.finish());
}
/** The query of a signed ask: { seed, n, prober, at, sig } (hex but n and at), and kind: 'now' for a "Test now" ask. */
export function signHostingProbeAsk({ subject, seed, n, prober, atMs, kind = null }, sign) {
  return { seed: hx(seed), n: Number(n), prober: hx(prober), at: Number(atMs), ...(kind === HOSTING_ASK_NOW ? { kind } : {}),
    sig: toHex(sign(hostingProbeAskDigest({ subject, seed, n, prober, atMs, kind }))) };
}
/** Whether an ask stands at node `subject` now: signed by the prober it names, at a time near `nowMs`. { ok, why }. Who may ask is the door's. */
export function checkHostingProbeAsk(q, { subject, verify, nowMs = Date.now(), skewMs = HOSTING_ASK_SKEW_MS }) {
  if (!q || !/^[0-9a-f]{64}$/.test(String(q.prober || '')) || !/^[0-9a-f]{128}$/.test(String(q.sig || ''))) return { ok: false, why: 'the probe is asked by a census key: prober=<64 hex>&at=<ms>&sig=<128 hex>' };
  const kind = q.kind === null || q.kind === undefined || q.kind === '' ? null : String(q.kind);
  if (kind !== null && kind !== HOSTING_ASK_NOW) return { ok: false, why: `a probe ask's kind is '${HOSTING_ASK_NOW}' or none` };
  const at = Number(q.at);
  if (!Number.isSafeInteger(at) || Math.abs(at - Number(nowMs)) > skewMs) return { ok: false, why: 'that probe ask\'s time is too far from this node\'s clock' };
  let good = false;
  try { good = verify(fromHex(q.sig), hostingProbeAskDigest({ subject, seed: q.seed, n: q.n, prober: q.prober, atMs: at, kind }), fromHex(q.prober)) === true; } catch { good = false; }
  return good ? { ok: true, why: null } : { ok: false, why: 'that probe ask is not signed by the key it names' };
}

// ---- STANDING ----
/**
 * A NODE'S STANDING FOR A DAY from the attests held (`attests`: verified { node, day, prober, passed }): the passes of distinct drawn probers
 * (`probers`, hex). { standing, passes: [prober hex], fails: [prober hex] } - a prober's later word replaces its earlier one (its retry).
 */
export function hostingStandingOf({ subject, day, attests, probers, passes = HOSTING_PASSES }) {
  const me = hx(subject), drawn = new Set((probers || []).map(hx));
  const last = new Map();
  for (const a of attests || []) {
    if (!a || a.node !== me || a.day !== day || !drawn.has(a.prober)) continue;
    const had = last.get(a.prober);
    if (!had || BigInt(a.at) > BigInt(had.at)) last.set(a.prober, a);
  }
  const p = [...last.values()].filter((a) => a.passed).map((a) => a.prober).sort();
  const f = [...last.values()].filter((a) => !a.passed).map((a) => a.prober).sort();
  return { standing: p.length >= passes, passes: p, fails: f };
}

/** THE ROOT: H("ARENA/v1/HostingNoStanding" || day u32 || anchor u32 || the node keys without standing, sorted, once each). */
export function hostingRoot({ day, anchor, noStanding }) {
  if (!dayOk(day) || !Number.isInteger(anchor) || anchor < 0) throw new Error('a hosting root names its day and its anchor height');
  const keys = [...new Set((noStanding || []).map(hx))].sort();
  const w = new Writer(); w.u32(day); w.u32(anchor); w.vec(keys.map((k) => fromHex(k)), (k, ww) => ww.bytes32(k));
  return taggedHash(TAG.hostingNoStanding, w.finish());
}

const H_MAGIC = [0x41, 0x52, 0x4e, 0x48];   // "ARN" 'H'
/** The marker's payload: "ARN" 'H' || day (u32) || root (32) - 40 bytes. */
export function hostingMarkerPayload(day, root) {
  if (!dayOk(day)) throw new Error('a hosting marker names a day');
  const p = new Uint8Array(40); p.set(H_MAGIC, 0); new DataView(p.buffer).setUint32(4, day, false); p.set(b32(root, 'root'), 8); return p;
}
/** The output that carries it: zero value, OP_RETURN, one direct push. */
export function hostingMarkerOutput(day, root) {
  const payload = hostingMarkerPayload(day, root);
  const script = new Uint8Array(2 + payload.length); script[0] = OP_RETURN; script[1] = payload.length; script.set(payload, 2);
  return { value: 0n, script };
}
/** The hosting markers a transaction carries: [{ day, root hex }]. */
export function hostingMarkersOf(raw) {
  let tx; try { tx = typeof raw === 'object' && raw.outputs ? raw : parseTransaction(raw); } catch { return []; }
  return commitmentsOf(tx).filter((p) => p.length === 40 && H_MAGIC.every((b, i) => p[i] === b))
    .map((p) => ({ day: new DataView(p.buffer, p.byteOffset).getUint32(4, false), root: toHex(p.subarray(8, 40)) }));
}
/** Does a transaction carry a day's duty marker ("ARN" 'D', 12 bytes): only a duty posting's hosting marker governs. */
const carriesDutyMarker = (tx) => commitmentsOf(tx).some((p) => p.length === 12 && p[0] === 0x41 && p[1] === 0x52 && p[2] === 0x4e && p[3] === 0x44);

const markersKept = new WeakMap();
/** Does `raw` hold the four bytes "ARN" 'H' anywhere (a block without them is not parsed). */
function holdsHostingMagic(raw) {
  for (let i = 0, n = raw.length - 3; i < n; i++) if (raw[i] === 0x41 && raw[i + 1] === 0x52 && raw[i + 2] === 0x4e && raw[i + 3] === 0x48) return true;
  return false;
}
function markersOfBlock(block) {
  let got = markersKept.get(block);
  if (got) return got;
  got = [];
  for (const raw of (block && block.transactions) || []) {
    if (!(raw instanceof Uint8Array) || !holdsHostingMagic(raw)) continue;
    let tx; try { tx = parseTransaction(raw); } catch { continue; }
    const ms = hostingMarkersOf(tx);
    if (ms.length && carriesDutyMarker(tx)) for (const m of ms) got.push(m);
  }
  markersKept.set(block, got);
  return got;
}

/**
 * THE HOSTING ROOT THAT GOVERNS A CENSUS AT `censusHeight` in `view` ({ firstHeight, blocks }): the newest day's first-confirmed hosting marker of a
 * duty posting at or below that height, not more than `staleDays` days before `censusDay` (the day of the census block's median time; null: not
 * bounded). { day, root, height } or null.
 */
export function governingHostingRoot(view, censusHeight, opts = {}) {
  return hostingRootCandidates(view, censusHeight, opts)[0] || null;
}

/**
 * EVERY HOSTING ROOT THAT MAY GOVERN A CENSUS, the governing one first: newest day first, a day's first-confirmed marker first, each { day, root,
 * height }. A marker of a day after the census's own day is no day's root yet (kanban #4510: a stranger's "ARN" 'D' + 'H' of a far day took the
 * honest root's place and froze every census of 41) and is not a candidate; nor is one more than `staleDays` before it.
 */
export function hostingRootCandidates(view, censusHeight, { censusDay = null, staleDays = HOSTING_ROOT_STALE_DAYS } = {}) {
  if (!view || !Array.isArray(view.blocks)) return [];
  const first = Number(view.firstHeight);
  const out = [];
  for (let h = first, top = Math.min(Number(censusHeight), first + view.blocks.length - 1); h <= top; h++) {
    for (const m of markersOfBlock(view.blocks[h - first])) {
      if (censusDay !== null && (m.day > censusDay || m.day < censusDay - staleDays)) continue;
      out.push({ ...m, height: h });
    }
  }
  return out.sort((a, b) => b.day - a.day || a.height - b.height);
}

// ---- A HOSTER THAT FAILS IN A ROUND (§25B.6 last bullet, kanban #4407, ruling 12701 (7) on #4392) ----
/** The ranks each seat probes during a round's entry window: 1 to 3. */
export const HOSTING_MISS_RANKS = 3;
// kanban #6473: the most notes (and hex characters a note) a bundle's miss is read with, at a checker that does not hold the round too
export const HOSTING_MISS_NOTES_MOST = 32, HOSTING_MISS_NOTE_HEX = 4096;
/** A node's hoster rank key at a round: taggedHash("ARENA/v1/Hoster", round_id || node_pubkey) - the login page's own (arena-client handoff.js handoffRankKey). */
export function hosterRankKey(roundId, node) {
  const m = new Uint8Array(64); m.set(fromHex(hx(roundId)), 0); m.set(fromHex(hx(node)), 32);
  return toHex(taggedHash('ARENA/v1/Hoster', m));
}
/** The round's hosters in rank order (hex keys, each once), rank 1 first. */
export function hosterOrder(roundId, nodes) {
  return [...new Set((nodes || []).map(hx))].map((k) => [hosterRankKey(roundId, k), k]).sort((a, b) => (a[0] < b[0] ? -1 : 1)).map((x) => x[1]);
}
/**
 * DOES A MISS STAND: `m` { round (hex), notes: [hex] } names `node` by HOSTING_MISS_QUORUM HOSTING notes of that round from distinct seats of it,
 * none the node itself. `roundOf(roundHex)` -> { seats: [hex], day } (the checker's own reading of the round: its game seats and the test day its
 * entry window closed in) or null. -> { ok, day } or { ok: false, why }.
 */
export function hostingMissStands(node, m, { roundOf, verify }) {
  const s = hx(node);
  if (!m || !/^[0-9a-f]{64}$/.test(String(m.round)) || !Array.isArray(m.notes)) return { ok: false, why: 'a miss names a round and its notes' };
  const r = roundOf ? roundOf(m.round) : null;
  if (!r || !Array.isArray(r.seats)) return { ok: false, why: `this checker does not hold round ${String(m.round).slice(0, 16)} the miss names` };
  const seats = new Set(r.seats.map(hx)), by = new Set();
  // kanban #6473: one note a seat at most - a longer list is refused before any signature
  if (m.notes.length > seats.size) return { ok: false, why: `a miss of round ${String(m.round).slice(0, 16)} carries ${m.notes.length} notes, the round has ${seats.size} seats` };
  for (const h of m.notes) {
    let bytes; try { bytes = fromHex(String(h)); } catch { return { ok: false, why: 'a miss note is not hex' }; }
    const v = verifyStallNote(bytes, { verify });
    if (!v.ok) return { ok: false, why: `a miss note: ${v.why}` };
    const n = v.note;
    if (n.stage !== STALL_STAGE.HOSTING || n.roundId !== m.round || !n.silent.includes(s)) return { ok: false, why: `a miss note does not name ${s.slice(0, 16)} as a missed hoster of round ${m.round.slice(0, 16)}` };
    if (n.signer !== s && seats.has(n.signer)) by.add(n.signer);
  }
  if (by.size < HOSTING_MISS_QUORUM) return { ok: false, why: `${by.size} seats of round ${m.round.slice(0, 16)} name ${s.slice(0, 16)} as missed; it takes ${HOSTING_MISS_QUORUM}` };
  return { ok: true, day: r.day };
}

// ---- THE BUNDLE A ROOT STANDS ON ----
/**
 * WHAT A DUTY NODE POSTS FOR DAY `day`: from the anchor census `entries` (the subjects: read at 41 without the hosting filter, so a node without
 * standing is tested and comes back), `proberEntries` (the same census with the filter of the root in force at the anchor: the probers) and the attests it holds (verified records + their bytes as hex,
 * `held`: [{ attest, hex }]), the nodes without standing and, for each node with it, HOSTING_PASSES passing attests. -> { day, anchor, root (hex),
 * noStanding: [hex], proofs: { node hex: [attest hex] } }
 */
export function buildHostingBundle({ networkId, day, anchor, entries, proberEntries = entries, held, misses = [] }) {
  // A MISS IN A ROUND OF THE DAY (kanban #4407): `misses` [{ node, round, notes: [hex] }] that stand (hostingMissStands), each of a round whose entry
  // window closed in `day`: the node has no standing that day whatever its tests say, and the bundle carries the miss that proves it
  const missed = new Map(); for (const m of misses || []) if (m && m.node && !missed.has(hx(m.node))) missed.set(hx(m.node), { round: hx(m.round), notes: [...m.notes] });
  const subjects = hostingSubjectsOf(entries);
  const byNode = new Map();
  for (const x of held || []) if (x && x.attest && x.attest.day === day) (byNode.get(x.attest.node) || byNode.set(x.attest.node, []).get(x.attest.node)).push(x);
  const noStanding = [], proofs = {};
  for (const s of subjects) {
    const probers = drawHostingProbers({ networkId, day, subject: s, entries: proberEntries });
    const mine = byNode.get(s) || [];
    const st = hostingStandingOf({ subject: s, day, attests: mine.map((x) => x.attest), probers });
    if (!st.standing || missed.has(s)) { noStanding.push(s); continue; }
    const want = new Set(st.passes.slice(0, HOSTING_PASSES));
    const pick = new Map();
    for (const x of mine) if (want.has(x.attest.prober) && x.attest.passed && (!pick.has(x.attest.prober) || BigInt(x.attest.at) > BigInt(pick.get(x.attest.prober).attest.at))) pick.set(x.attest.prober, x);
    proofs[s] = [...pick.values()].sort((a, b) => (a.attest.prober < b.attest.prober ? -1 : 1)).map((x) => x.hex);
  }
  const out = { day, anchor, root: toHex(hostingRoot({ day, anchor, noStanding })), noStanding, proofs };
  const ms = {}; for (const k of noStanding) if (missed.has(k)) ms[k] = missed.get(k);
  if (Object.keys(ms).length) out.misses = ms;
  return out;
}

/**
 * DOES A BUNDLE STAND, at a checker that holds the anchor census `entries` and `proberEntries` (as buildHostingBundle) and `seen(node hex)` -> the number of passing attests of
 * distinct drawn probers it holds itself for that node and day (the absence rule's "seen": a root that leaves out a node this checker holds standing
 * for is refused, so a poster cannot hide passes it did not collect). Checks: the root is the bundle's set; the set is exactly the anchor census's
 * nodes without a proof; every proof is HOSTING_PASSES passing attests of that day, for that node, by distinct probers drawn for it.
 * { ok, standing: Set(hex), noStanding: Set(hex) } or { ok: false, why, node? }.
 */
export function checkHostingBundle(b, { networkId, root, entries, proberEntries = entries, verify, seen = null, missRoundOf = null }) {
  // `peer: true` on a refusal: the fault is the answer's (its proofs, its shape), not the root's - the root hashes only { day, anchor, noStanding },
  // so another seat's answer may stand (kanban #4522); a refusal without it is the root's own verdict
  if (!b || !dayOk(b.day) || !Number.isInteger(b.anchor) || !Array.isArray(b.noStanding) || !b.proofs || typeof b.proofs !== 'object')
    return { ok: false, peer: true, why: 'not a hosting bundle: { day, anchor, noStanding, proofs }' };
  const listed = b.noStanding.map(hx);
  for (let i = 1; i < listed.length; i++) if (!(listed[i - 1] < listed[i])) return { ok: false, peer: true, why: 'the bundle\'s nodes without standing are not sorted, or one is named twice' };
  if (toHex(hostingRoot({ day: b.day, anchor: b.anchor, noStanding: listed })) !== hx(root)) return { ok: false, peer: true, why: 'the bundle\'s set does not hash to the root posted' };
  const subjects = hostingSubjectsOf(entries), inCensus = new Set(subjects), out = new Set(listed);
  // A PADDED BUNDLE IS REFUSED BEFORE ANY SIGNATURE (kanban #4521): at most one proof list per node of the census, each at most HOSTING_PROBERS long
  const proofKeys = Object.keys(b.proofs);
  if (proofKeys.length > subjects.length) return { ok: false, peer: true, why: `the bundle carries ${proofKeys.length} proof lists, the census has ${subjects.length} nodes` };
  for (const k of proofKeys) if (!Array.isArray(b.proofs[k]) || b.proofs[k].length > HOSTING_PROBERS || b.proofs[k].some((h) => typeof h !== 'string' || h.length > 2 * HOSTING_ATTEST_BYTES)) return { ok: false, peer: true, node: hx(k), why: `the proof of ${hx(k).slice(0, 16)} is not a list of at most ${HOSTING_PROBERS} attests` };
  // AND SO ARE ITS MISSES (kanban #6473): they are not under the root either - only of nodes the root names without standing, a bounded list each
  if (b.misses !== undefined && b.misses !== null) {
    if (typeof b.misses !== 'object') return { ok: false, peer: true, why: 'the bundle\'s misses are not a map' };
    for (const k of Object.keys(b.misses)) {
      const m = b.misses[k];
      if (!out.has(k) || !m || !Array.isArray(m.notes) || m.notes.length > HOSTING_MISS_NOTES_MOST || m.notes.some((h) => typeof h !== 'string' || h.length > HOSTING_MISS_NOTE_HEX))
        return { ok: false, peer: true, node: hx(k), why: `the miss of ${hx(k).slice(0, 16)} is not of a node the root names without standing, with at most ${HOSTING_MISS_NOTES_MOST} notes` };
    }
  }
  for (const k of listed) if (!inCensus.has(k)) return { ok: false, node: k, why: `the root names ${k.slice(0, 16)} without standing, and it is not in the census of the day's anchor` };
  const standing = new Set();
  for (const s of subjects) {
    if (out.has(s)) {
      if (seen && Number(seen(s)) >= HOSTING_PASSES) {
        // ITS PASSES DO NOT KEEP A NODE THAT MISSED IN A ROUND OF THE DAY (kanban #4407): the bundle's miss must stand here, of a round of that day
        // A MISSING OR BAD MISS IS THE ANSWER'S FAULT (kanban #4819): `misses` is not under the root, so a seat that serves the honest root with
        // its miss stripped must not make this seat refuse that root for good - `peer`, the next seat is asked; a root no seat serves with a
        // standing miss is refused as missing after BUNDLE_MISSING_MS (kanban #4510)
        const m = b.misses && b.misses[s] ? hostingMissStands(s, b.misses[s], { roundOf: missRoundOf, verify }) : null;
        if (!(m && m.ok && m.day === b.day)) return { ok: false, peer: true, node: s, why: `the root names ${s.slice(0, 16)} without standing, and this seat holds ${HOSTING_PASSES} passing tests of it for that day`
          + (m && !m.ok ? ` (its miss: ${m.why})` : m && m.ok ? ` (its miss is of day ${m.day}, not ${b.day})` : '') };
      }
      continue;
    }
    const proof = b.proofs[s];
    if (!Array.isArray(proof) || proof.length < HOSTING_PASSES) return { ok: false, peer: true, node: s, why: `the bundle carries no proof that ${s.slice(0, 16)} has standing, and the root does not name it without` };
    const probers = new Set(drawHostingProbers({ networkId, day: b.day, subject: s, entries: proberEntries }));
    const by = new Set();
    for (const h of proof) {
      let bytes; try { bytes = fromHex(String(h)); } catch { return { ok: false, peer: true, node: s, why: 'a proof attest is not hex' }; }
      const v = verifyHostingAttest(bytes, { verify });
      if (!v.ok) return { ok: false, peer: true, node: s, why: `a proof of ${s.slice(0, 16)}: ${v.why}` };
      const a = v.attest;
      if (a.node !== s || a.day !== b.day || !a.passed) return { ok: false, peer: true, node: s, why: `a proof of ${s.slice(0, 16)} is not a pass of that node on day ${b.day}` };
      if (!probers.has(a.prober)) return { ok: false, peer: true, node: s, why: `a proof of ${s.slice(0, 16)} is signed by ${a.prober.slice(0, 16)}, who is not drawn to test it that day` };
      by.add(a.prober);
    }
    if (by.size < HOSTING_PASSES) return { ok: false, peer: true, node: s, why: `the proof of ${s.slice(0, 16)} has ${by.size} distinct probers, it takes ${HOSTING_PASSES}` };
    standing.add(s);
  }
  for (const k of Object.keys(b.proofs)) if (!inCensus.has(hx(k))) return { ok: false, peer: true, node: hx(k), why: `the bundle proves standing of ${hx(k).slice(0, 16)}, which is not in the census of the day's anchor` };
  return { ok: true, standing, noStanding: out };
}

/** The census entries a hosting verdict keeps: only nodes it proves standing for (a node new since the anchor has none yet: tested on its first day). */
export const withHostingStanding = (entries, standing) => (entries || []).filter((e) => standing.has(toHex(e.pubkey)));
