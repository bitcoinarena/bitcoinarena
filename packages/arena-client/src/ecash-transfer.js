// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// E-CASH IN FLIGHT (kanban #1149, the 2026-11-06 state-machine audit): a send of e-cash makes a bearer string - whoever holds it can
// receive it - and the page's merge (arena.ecash.pending.*) and exchange (arena.ecash.exchange.*) wrote their record of it only after
// the send returned. A storage write that threw (a full browser) lost the string; the exchange POSTed the same string to each seat in
// turn until one said OK, so every seat that answered 4xx held a spendable copy; a kept record was dropped after any receive answer,
// a `Rejected` (spent elsewhere) included; and what came back was never compared with what was sent.
//
// ONE TRANSFER, ONE RECORD, ONE TRANSITION FUNCTION (ecashTransferStep), every move a compare-and-set on the stored record
// (moveEcashTransfer) written with putRoomy BEFORE the step that cannot be undone:
//   none --(the intent written)--> intent --(the wallet sent, the string written)--> kept
//   intent --(the wallet sent nothing / its log holds no send of this intent)--> none
//   MERGE (the counterparty is this browser's own wallet):  kept --(received: Success/AlreadyReceived, credited >= agreed)--> none
//   EXCHANGE (exactly one seat):  kept --(the seat named, written)--> handed --(POST to that seat only)--> answered --(received)--> none
//     handed --(the seat refused / never answered for 10 min)--> reclaiming --(the notes received back into the wallet they left)--> none
//     reclaiming --(Rejected after a silence or a refusal: the seat took them)--> handed (asked again, same seat, same notes; kanban #1583)
//     a take-back the wallet does not answer is waited for at most ECASH_RECLAIM_WAIT_MS; it goes on behind and moves the record (kanban #8157)
//   credited < agreed --> short (kept: the evidence);  Rejected of notes never handed (spent by someone else) --> refused (kept: the evidence)
// A record is removed only on Success/AlreadyReceived with the credited amount at least what was agreed.
//
// THE LOCK CLIENT KEEPS THE STRING TOO: the stock mintv2 send writes it into the wallet's operation log in the same commit that marks
// the notes spent, and the 2.0 lock client tags that send with the record's key (sendEcash(msat, key) / sendAllEcash(key)) and finds
// it again (sentEcash(key)): an intent left by a closed tab is resolved from the wallet that sent. An older lock client has no sentEcash;
// its intent stays, named, and is never counted as money.
import { putRoomy } from './page-lock.js';
import { sha256, toHex } from '../../arena-protocol/src/hash.js';   // kanban #4191

export const ECASH_PENDING_PREFIX = 'arena.ecash.pending.';
/** How long a string made for a wallet (`to`) is that wallet's alone; then it goes back to the one that sent it (`fromKey`). */
export const ECASH_TO_MS = 120000;
/** IS A KEPT STRING THIS WALLET'S (kanban #6937)? Made for it, or sent by it and not taken in time by the one it was made for. One that names nobody is not. */
export function ecashIsFor(rec, phrase, nowMs = Date.now()) {
  const me = String(phrase || '').toLowerCase().slice(0, 16), to = String((rec && rec.to) || '').toLowerCase().slice(0, 16), from = String((rec && rec.fromKey) || '').toLowerCase().slice(0, 16);
  if (!/^[0-9a-f]{16}$/.test(me)) return false;
  return to === me || (from === me && (!to || nowMs - Number(rec.at || 0) >= ECASH_TO_MS));
}
export const ECASH_EXCHANGE_PREFIX = 'arena.ecash.exchange.';
export const ECASH_TRANSFER_STATES = Object.freeze({ NONE: 'none', INTENT: 'intent', KEPT: 'kept', HANDED: 'handed', RECLAIMING: 'reclaiming',
  ANSWERED: 'answered', SHORT: 'short', REFUSED: 'refused' });
const TRANSFER_EDGES = Object.freeze({
  none: ['intent'],
  intent: ['kept', 'none'],
  kept: ['handed', 'reclaiming', 'none', 'short', 'refused', 'kept'],
  handed: ['answered', 'reclaiming', 'handed'],
  reclaiming: ['none', 'short', 'handed', 'refused', 'reclaiming'],
  answered: ['none', 'short', 'refused', 'answered'],
  short: [], refused: [], unreadable: [],
});
export const ECASH_HANDED_RECLAIM_MS = 600000;
export const ECASH_RECEIVE_CLAIM_MS = 300000;    // a receive's claim on its record (kanban #2212): older than this, its tab is taken as gone   // a seat silent this long after the hand-over: the notes are taken back (if it did not take them)
const SEAT_NOT_TAKEN = new Set([400, 404, 409, 429]);   // the seat's own refusal: it says it took nothing (ecash-exchange.js answers these before or instead of a receive)
/** kanban #8157: how long one pass waits for a take-back into the wallet; a halted federation's receive never answers. */
export const ECASH_RECLAIM_WAIT_MS = 8000;
const RECLAIMING = new Map();   // e-cash string -> the take-back in flight (one per string, whichever pass started it)
const HOLDS = new Map();   // phrase16 -> the work still running under this page's one hold of that phrase's lock (kanban #8157)

/** THE ONE TRANSITION: `rec` (or null) to state `to` with `patch`; null for none. Throws for a step a transfer does not take. */
export function ecashTransferStep(rec, to, patch = {}) {
  const from = rec && rec.state ? rec.state : 'none';
  if (!(TRANSFER_EDGES[from] || []).includes(to)) throw new Error(`an e-cash transfer goes ${from} -> ${(TRANSFER_EDGES[from] || []).join(' | ') || 'nowhere'}, not -> ${to}`);
  if (to === 'none') return null;
  const next = { ...(rec || {}), ...patch, v: 3, state: to };
  delete next.memoryOnly;
  return next;
}

/** A kept record as v3: a v3 JSON; an older page's { ecash, msat, ... } (a merge's: kept; an exchange's: reclaiming, its seats unknown). */
export function readEcashTransfer(storage, key) {
  const raw = storage.getItem(key);
  if (raw === null || raw === undefined) return null;
  let r = null; try { r = JSON.parse(raw); } catch { r = null; }
  if (r && r.v === 3 && typeof r.state === 'string') return r;
  if (r && typeof r.ecash === 'string' && r.ecash) {
    return String(key).startsWith(ECASH_EXCHANGE_PREFIX)
      ? { ...r, v: 3, state: 'reclaiming', seat: null, refusedBySeat: false, legacy: true }
      : { ...r, v: 3, state: 'kept', legacy: true };
  }
  if (typeof raw === 'string' && /^fedimint[0-9a-v]+$/i.test(raw.trim())) return { v: 3, state: 'kept', ecash: raw.trim(), legacy: true };
  return { v: 3, state: 'unreadable' };
}

/** THE MOVE: the step, written only if the stored record is still the one this step started from (another tab may have moved it). */
export function moveEcashTransfer(storage, key, rec, to, patch = {}, put = putRoomy) {
  const next = ecashTransferStep(rec, to, patch);
  const now = readEcashTransfer(storage, key);
  if (JSON.stringify(now) !== JSON.stringify(rec)) {
    const e = new Error(`the transfer ${key} moved under this step (${rec ? rec.state : 'none'} -> ${now ? now.state : 'none'})`);
    e.code = 'ECASH_TRANSFER_MOVED';
    throw e;
  }
  if (next === null) storage.removeItem(key); else put(storage, key, JSON.stringify(next));
  return next;
}
const moved = (e) => e && e.code === 'ECASH_TRANSFER_MOVED';

/** What a record still holds on its way, msat: a kept, handed or taken-back string, or a seat's answer not yet received. Intent, short, refused: 0. */
export function ecashTransferMsatInFlight(rec) {
  if (!rec || rec.look) return 0n;   // looked for (kanban #6915): not known to be there
  try {
    if (['kept', 'handed', 'reclaiming'].includes(rec.state)) return BigInt(rec.msat || 0);
    if (rec.state === 'answered') return BigInt(rec.answerMsat || rec.msat || 0);
  } catch { return 0n; }
  return 0n;
}

/**
 * WHAT IS IN THE WALLET ALREADY IS NOT ALSO ON ITS WAY (kanban #6102, live 2026-12-22: a new player reloaded while the 3,000 sat welcome was being received; the
 * closed page's claim keeps the record for up to ECASH_RECEIVE_CLAIM_MS, the notes had landed, and the lobby said 6,000 sat). A claimed record names what the wallet
 * held when the receive began (`receivingHeldMsat`, its balance and what is being issued to it); once it holds that and the string's amount, the record counts for
 * nothing. A record with no claim, or whose wallet could not be read, counts as before.
 */
export function ecashTransferLanded(rec, holdsMsat) {
  if (!rec || !rec.receivingAtMs || !/^\d+$/.test(String(rec.receivingHeldMsat ?? '')) || holdsMsat === null || holdsMsat === undefined) return false;
  try { const m = ecashTransferMsatInFlight(rec); return m > 0n && BigInt(holdsMsat) >= BigInt(rec.receivingHeldMsat) + m; } catch { return false; }
}

// THE STRING'S FACE VALUE, read here (the 1.9 lock client's receive does not say it): fedimint's prefixed base32 (lowercase RFC 4648 hex
// alphabet, least significant bits first) of the mintv2 ECash - a Vec of fields, each a BigSize variant and a BigSize-length payload;
// variant 0 the federation id (32 bytes), variant 1 a note whose first byte is its denomination (2^d msat). Null for anything else.
const B32 = '0123456789abcdefghijklmnopqrstuv';
export function ecashFaceValue(ecash) {
  const s = String(ecash || '').trim().toLowerCase();
  if (!s.startsWith('fedimint')) return null;
  const bytes = [];
  let buf = 0, bits = 0;
  for (const c of s.slice(8)) {
    const v = B32.indexOf(c);
    if (v < 0) return null;
    buf |= v << bits; bits += 5;
    while (bits >= 8) { bytes.push(buf & 0xff); buf >>= 8; bits -= 8; }
  }
  let p = 0;
  const big = () => {
    if (p >= bytes.length) throw new Error('short');
    const b = bytes[p++];
    const n = b < 0xfd ? 0 : b === 0xfd ? 2 : b === 0xfe ? 4 : 8;
    if (!n) return BigInt(b);
    if (p + n > bytes.length) throw new Error('short');
    let x = 0n; for (let i = 0; i < n; i++) x = (x << 8n) | BigInt(bytes[p++]);
    return x;
  };
  try {
    const fields = big();
    if (fields > 100000n) return null;
    let msat = 0n, notes = 0, federation = null;
    for (let i = 0n; i < fields; i++) {
      const variant = big(), len = big();
      if (BigInt(p) + len > BigInt(bytes.length)) return null;
      const body = bytes.slice(p, p + Number(len)); p += Number(len);
      if (variant === 0n) { if (body.length !== 32) return null; federation = body.map((b) => b.toString(16).padStart(2, '0')).join(''); }
      else if (variant === 1n) { if (!body.length || body[0] > 63) return null; msat += 1n << BigInt(body[0]); notes++; }
    }
    if (p !== bytes.length) return null;
    return { msat, federation, notes };
  } catch { return null; }
}
const creditedOf = (got, ecash) => {
  if (got && got.msat !== undefined && got.msat !== null && /^\d+$/.test(String(got.msat))) return BigInt(got.msat);
  const f = ecashFaceValue(ecash);
  return f ? f.msat : null;
};

/** The send this wallet's log kept for `key` (2.0 lock client): { ecash, msat } or null; undefined when the wallet cannot say. */
async function sentByIntent(wallet, key) {
  if (!wallet || typeof wallet.sentEcash !== 'function') return undefined;
  try { const r = JSON.parse(await wallet.sentEcash(key)); return r && r.ecash ? r : null; } catch { return undefined; }
}

/**
 * THE SEND, KEPT BEFORE IT HAPPENS: the intent (`fields`) written under `key`, then the wallet's send (`amountMsat`, or everything when
 * null) tagged with `key`, then the string written. A browser that cannot write the intent sends nothing; one that cannot write the
 * string gets the notes back into the wallet; failing that they are answered in memory (`memoryOnly`) and the intent stays.
 * Answers { ok, sent, rec, msat, why, nothing, memoryOnly }.
 */
export async function sendKeptEcash({ storage, key, wallet, amountMsat = null, fields = {}, put = putRoomy, nowMs = Date.now() }) {
  let rec;
  try { rec = moveEcashTransfer(storage, key, null, 'intent', { ...fields, atMs: nowMs }, put); }
  catch (e) { return { ok: false, sent: false, why: `nothing sent: this browser could not write the transfer first (${e.message})` }; }
  const drop = () => { try { moveEcashTransfer(storage, key, rec, 'none', {}, put); } catch { /* moved by another tab */ } };
  let sent;
  try { sent = JSON.parse(await (amountMsat === null ? wallet.sendAllEcash(key) : wallet.sendEcash(String(amountMsat), key))); }
  catch (e) {
    const found = await sentByIntent(wallet, key);   // a send that threw after its commit is in the wallet's log; one before it spent nothing
    if (!found) { drop(); return { ok: false, sent: false, why: `the wallet could not send: ${e && e.message ? e.message : e}` }; }
    sent = found;
  }
  if (!sent || !sent.ecash) { drop(); return { ok: true, sent: false, nothing: true, msat: '0' }; }
  try {
    rec = moveEcashTransfer(storage, key, rec, 'kept', { ecash: sent.ecash, msat: String(sent.msat) }, put);
    return { ok: true, sent: true, rec, msat: String(sent.msat) };
  } catch (e) {
    let back = false;
    try { const got = JSON.parse(await wallet.receiveEcash(sent.ecash)); back = got.state === 'Success' || got.state === 'AlreadyReceived'; } catch { back = false; }
    if (back) { drop(); return { ok: false, sent: false, why: `this browser could not keep the notes (${e.message}); they are back in the wallet` }; }
    return { ok: false, sent: true, memoryOnly: true, rec: { ...rec, state: 'kept', ecash: sent.ecash, msat: String(sent.msat), memoryOnly: true }, msat: String(sent.msat),
      why: `this browser could not keep the notes (${e.message}) and the wallet did not take them back; the intent ${key} stays` };
  }
}

/** AN INTENT LEFT BEHIND, resolved from the wallet that sent: its kept string (kept), or no send of it (none). { ok, rec, unknown, nothing }. */
export async function recoverEcashIntent({ storage, key, rec, wallet, put = putRoomy }) {
  if (!rec || rec.state !== 'intent') return { ok: false, why: 'not an intent' };
  const found = await sentByIntent(wallet, key);
  if (found === undefined) return { ok: false, unknown: true, why: 'this lock client cannot tell whether that send happened: the intent stays' };
  try {
    if (found === null) { moveEcashTransfer(storage, key, rec, 'none', {}, put); return { ok: true, nothing: true }; }
    return { ok: true, rec: moveEcashTransfer(storage, key, rec, 'kept', { ecash: found.ecash, msat: String(found.msat), recovered: true }, put) };
  } catch (e) { return { ok: false, why: e.message, moved: moved(e) }; }
}

/**
 * A KEPT STRING RECEIVED (`field` of `rec`: 'ecash', or 'answer' for a seat's), by `receive(ecash)` (a wallet's receiveEcash). The record
 * is removed only on Success/AlreadyReceived with the credited amount (the receive's msat, else the string's face value) at least
 * `agreedMsat`; less is `short`; a Rejected is `onRejected` ('refused', or 'handed' for notes a silent seat took). `settle(got)` runs
 * between a Success and the removal (the page waits for the balance to show it). The record is claimed for the receive (kanban #2212): one
 * another tab is receiving answers `busy` and receives nothing. Answers { ok, state, credited, short, refused, retry, busy, why }.
 * `into` (kanban #6915; page-lock.js receivingWallet): the wallet itself. The record then goes only when its own notes are in it, and notes the federation calls spent while the wallet does not know them
 * start one read-back (`look`), told by `onLook({ msat, waits })`: `waits` why it cannot begin yet, or null. Read to its end: { looked, holdsMsat }.
 */
export const NOTES_SEEN_MS = 20000;
export async function receiveKeptEcash({ storage, key, rec, receive, field = 'ecash', agreedMsat = null, federation = null, onRejected = 'refused',
  settle = null, put = putRoomy, nowMs = () => Date.now(), alreadyReceivedOk = true, holds = null, into = null, onLook = () => {}, seenMs = NOTES_SEEN_MS, stepMs = 250 }) {
  const ecash = rec && rec[field];
  if (!ecash) return { ok: false, why: 'the record keeps no e-cash to receive' };
  const agreed = BigInt(agreedMsat === null ? rec.msat || 0 : agreedMsat);
  const face = ecashFaceValue(ecash);
  // every move out of the receive drops its claim (kanban #2212): a record kept as short/refused/handed carries none into its next step
  const write = (to, patch) => { if (rec.memoryOnly) return null; try { return moveEcashTransfer(storage, key, rec, to, { receivingAtMs: undefined, receivingHeldMsat: undefined, ...patch }, put); } catch (e) { if (moved(e)) return null; throw e; } };
  if (federation && face && face.federation && face.federation !== String(federation).toLowerCase())
    return { ok: false, why: `that e-cash is of federation ${face.federation.slice(0, 8)}, not ${String(federation).slice(0, 8)}: not received` };
  // ONE RECEIVE OF ONE RECORD AT A TIME (kanban #2212, the 2026-11-12 state audit): two tabs restored together both received the same kept
  // merge string; the one that lost the race got Rejected (the notes spent - by the other tab) and wrote the record 'refused' ("spent
  // elsewhere") while the winner waited in `settle`, whose removal then found the record moved. The receive now first CLAIMS the record
  // (a self-step stamping receivingAtMs, a compare-and-set like every move): a tab whose claim finds the record moved, or claimed by
  // another receive in the last ECASH_RECEIVE_CLAIM_MS, receives nothing and writes nothing (`busy`). A receive that ends without a final
  // answer gives the claim back; a claim of a closed tab is taken over once it is that old.
  if (!rec.memoryOnly) {
    if (rec.receivingAtMs && nowMs() - Number(rec.receivingAtMs) < ECASH_RECEIVE_CLAIM_MS)
      return { ok: false, retry: true, busy: true, why: 'another receive of this record is running (another tab)' };
    // what the wallet holds before the receive (`holds()`, kanban #6102): a wallet that does not say so within a second holds nothing up. A receive cut short keeps what the first one
    // read (kanban #6915): its notes may be in the wallet by now
    let held = into && /^\d+$/.test(String(rec.receivingHeldMsat ?? '')) ? rec.receivingHeldMsat : null;
    if (holds && held === null) { let timer; try { held = await Promise.race([holds(), new Promise((ok) => { timer = setTimeout(() => ok(null), 1000); })]); } catch { held = null; } clearTimeout(timer); }
    try { rec = moveEcashTransfer(storage, key, rec, rec.state, { receivingAtMs: nowMs(), receivingHeldMsat: held === null || held === undefined ? undefined : String(held) }, put); }
    catch (e) { if (moved(e)) return { ok: false, retry: true, busy: true, why: 'the record moved under this receive (another tab is receiving it)' }; /* not written: received unclaimed, as before */ }
  }
  const unclaim = () => { if (rec.receivingAtMs) write(rec.state, into ? { receivingHeldMsat: rec.receivingHeldMsat } : {}); };
  if (into && rec.look) return look();
  let got;
  try { if (into) await into.fresh(); got = JSON.parse(await receive(ecash)); }
  catch (e) { unclaim(); return { ok: false, retry: true, why: e && e.message ? e.message : String(e) }; }
  const state = got && got.state;
  // kanban #4191: an AlreadyReceived this record cannot claim as its own receive (a seat's answer this wallet took for no exchange of this
  // record) credits nothing - kept as evidence, never booked as paid
  if (state === 'AlreadyReceived' && !alreadyReceivedOk) {
    write('refused', { why: 'the wallet had already received that e-cash before this record asked it: nothing was credited for it' });
    return { ok: false, state, refused: true, why: 'the e-cash was already received before: nothing credited' };
  }
  if (state === 'Success' || state === 'AlreadyReceived') {
    const credited = creditedOf(got, ecash);
    if (credited !== null && credited >= agreed) {
      if (into) {   // "Success" says the federation took the notes; the record goes once the new ones are in the wallet (kanban #6915)
        const is = await arrived(); if (is === 'refused' && !rec.memoryOnly) return look();   // the wallet's log knows a receive that was refused: by a page cut short since
        if (is === 'coming') return { ok: true, state, waiting: true, credited: String(credited) };   // the record stays claimed, and is looked at again
      }
      if (settle && state === 'Success') { try { await settle(got); } catch { /* the removal does not wait longer */ } }
      write('none', {});
      return { ok: true, state, credited: String(credited) };
    }
    write('short', { creditedMsat: credited === null ? null : String(credited), agreedMsat: String(agreed), receivedState: state });
    return { ok: true, state, short: true, credited: credited === null ? null : String(credited),
      why: `credited ${credited === null ? 'an unreadable amount' : credited + ' msat'} for ${agreed} msat agreed: the record is kept` };
  }
  if (state === 'Rejected' && into && !rec.memoryOnly) return look();
  if (state === 'Rejected') {
    write(onRejected, onRejected === 'handed' ? { seatTook: true } : { why: `the federation said Rejected: the ${field === 'answer' ? 'seat\'s' : 'kept'} notes were spent elsewhere` });
    return { ok: false, state, refused: onRejected === 'refused', why: 'the federation said Rejected' };
  }
  unclaim();
  return { ok: false, state, retry: true, why: `the federation said ${state}` };

  /** Its own notes, told by the wallet's rows and never by a sum other sats can raise: 'in', 'refused', null (not known to it), or 'coming' when they are still being issued after `seenMs`. */
  async function arrived() {
    for (const until = Date.now() + seenMs; ;) { const is = into.received(ecash); if (is !== 'coming' || Date.now() >= until) return is; await new Promise((ok) => setTimeout(ok, stepMs)); }
  }
  /**
   * SPENT NOTES THIS WALLET DOES NOT HOLD (kanban #6915: a browser ended hard had not saved its last minute; the federation had taken the welcome's notes, the wallet's record of the new ones was gone,
   * and "Rejected" was read as spent elsewhere). The new notes are derived from the wallet's words: it is read back from the federation, once. The record says so (`look`) and counts for no money
   * meanwhile. A read-back that may not begin yet (an open invoice, a payment under way) leaves everything as it is and is asked for again; one that began is ended by the wallet's own next open.
   */
  async function look() {
    const claim = (patch) => { try { rec = moveEcashTransfer(storage, key, rec, rec.state, { receivingAtMs: nowMs(), ...patch }, put); return true; } catch { return false; } };
    const later = (why, waits) => { write(rec.state, {}); return { ok: false, state: 'Rejected', retry: true, looking: true, waits, why }; };
    if (!claim({ look: rec.look || { atMs: into.now() } })) return { ok: false, retry: true, busy: true, why: 'the record moved under this receive (another tab is looking for it)' };
    if (!rec.look.begunAtMs && !into.readSince(rec.look.atMs)) {
      let why = null; const still = setInterval(() => claim({}), ECASH_RECEIVE_CLAIM_MS / 5); if (still.unref) still.unref(); const told = (waits) => { try { onLook({ msat: String(agreed), waits }); } catch { /* the words are not the money */ } };
      try { await into.readBack(() => { claim({ look: { ...rec.look, begunAtMs: nowMs() } }); told(null); }); } catch (e) { why = (e && e.message) || String(e); } finally { clearInterval(still); }
      if (!rec.look.begunAtMs) { why = why || 'the wallet was busy'; told(why); return later(why, true); }
      if (why) return later(why, false);
    }
    if (into.owed()) return later('the wallet is still being read back', false);
    // read to its end the wallet holds all the federation has for its words; which of its sats were these cannot be told
    const holdsMsat = await into.holds(); write('refused', { why: 'the federation said Rejected; the wallet was read back from it to the end' });
    return { ok: true, state: 'Read', looked: true, holdsMsat };
  }
}

// THE EXCHANGE (kanban #614): the seat's side is ecash-exchange.js; a retry with the same notes is answered the same, never paid twice
// A SEAT'S ANSWER IS READ ONLY UP TO A BOUND (kanban #2846, #1489 r25-client-1): GET /exchange's offer and POST /exchange's answer were read with
// r.json() - one listed seat answering 256 MB was pulled into the page's memory and parsed on every cross-federation exchange (a phone tab froze
// during a paid join). An offer is read up to EXCHANGE_OFFER_BYTES, an e-cash answer up to EXCHANGE_ANSWER_BYTES; past it the seat is passed by.
export const EXCHANGE_OFFER_BYTES = 64 * 1024, EXCHANGE_ANSWER_BYTES = 4 * 1024 * 1024;
async function readJsonCapped(r, maxBytes) {
  const len = Number(r.headers && typeof r.headers.get === 'function' ? r.headers.get('content-length') : NaN);
  if (Number.isFinite(len) && len > maxBytes) { try { await r.body?.cancel(); } catch { /* gone already */ } throw new Error(`its answer of ${len} bytes is over ${maxBytes}`); }
  if (!r.body || typeof r.body.getReader !== 'function') {
    if (typeof r.json === 'function') return r.json();      // a stand-in fetch with no body stream (tests)
    const t = await r.text(); if (t.length > maxBytes) throw new Error(`its answer is over ${maxBytes} bytes`); return JSON.parse(t);
  }
  const reader = r.body.getReader(), parts = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) { try { await reader.cancel(); } catch { /* gone already */ } throw new Error(`its answer is over ${maxBytes} bytes`); }
    parts.push(value);
  }
  const all = new Uint8Array(total); let at = 0;
  for (const p of parts) { all.set(p, at); at += p.byteLength; }
  return JSON.parse(new TextDecoder().decode(all));
}
async function askSeat({ seat, rec, fetcher, timeoutMs }) {
  let r;
  try {
    r = await fetcher(String(seat).replace(/\/+$/, '') + '/exchange', { method: 'POST', signal: AbortSignal.timeout(timeoutMs),
      body: JSON.stringify({ from: rec.from, to: rec.to, ecash: rec.ecash, amountMsat: String(rec.msat) }) });
  } catch (e) { return { silent: e && e.message ? e.message : String(e) }; }
  if (r.ok) {
    let a = null; try { a = await readJsonCapped(r, EXCHANGE_ANSWER_BYTES); } catch { a = null; }
    return a && typeof a.ecash === 'string' && a.ecash ? { answer: a } : { silent: 'the seat answered no e-cash' };
  }
  let body = ''; try { body = (await r.text()).trim().slice(0, 160); } catch { body = ''; }
  return SEAT_NOT_TAKEN.has(r.status) ? { refused: `${r.status} ${body}` } : { silent: `${r.status} ${body}` };
}

// kanban #4191: the answers received, each under the exchange record it was received for (a print of the string, the newest 500 kept)
export const ECASH_ANSWERS_KEY = 'arena.ecash.answersReceived';
const answerPrint = (ecash) => toHex(sha256(new TextEncoder().encode(String(ecash)))).slice(0, 32);
function answersReceived(storage) {
  try { const m = JSON.parse(storage.getItem(ECASH_ANSWERS_KEY) || '{}'); return m && typeof m === 'object' && !Array.isArray(m) ? m : {}; } catch { return {}; }
}
function noteAnswerReceived(storage, fp, key, put) {
  const m = answersReceived(storage);
  delete m[fp]; m[fp] = key;
  const keys = Object.keys(m);
  for (const k of keys.slice(0, Math.max(0, keys.length - 500))) delete m[k];
  put(storage, ECASH_ANSWERS_KEY, JSON.stringify(m));
}

/**
 * ONE EXCHANGE RECORD MOVED AS FAR AS IT GOES NOW. `walletFrom` holds the notes handed over (taken back into it), `walletTo()` opens
 * the wallet the seat's answer goes into. Answers { ok, msat, state, short, reclaimed, pending, lost, why }.
 */
export async function advanceEcashExchange({ storage, key, rec, walletFrom, walletTo, fetcher = fetch, seats = [], nowMs = Date.now(), put = putRoomy,
  timeoutMs = 60000, reclaimWaitMs = null }) {
  const mv = (to, patch) => (rec = moveEcashTransfer(storage, key, rec, to, patch, put));
  try {
    for (let i = 0; i < 6; i++) {
      if (!rec) return { ok: false, why: 'the record is gone' };
      if (rec.state === 'intent') {
        const r = await recoverEcashIntent({ storage, key, rec, wallet: walletFrom, put });
        if (!r.ok || r.nothing) return { ok: false, pending: !!r.unknown, why: r.nothing ? 'the wallet never sent it' : r.why };
        rec = r.rec; continue;
      }
      if (rec.state === 'kept') { mv('reclaiming', { refusedBySeat: true, seatSaid: 'never handed to a seat', neverHanded: true }); continue; }
      if (rec.state === 'handed') {
        // EXACTLY ONE COUNTERPARTY: the seat named before the hand-over; only a record of an older page (no seat named) asks its seats in turn
        let a = { silent: 'no seat named' };
        for (const seat of rec.seat ? [rec.seat] : seats) { a = await askSeat({ seat, rec, fetcher, timeoutMs }); if (a.answer) break; }
        if (a.answer) { mv('answered', { answer: a.answer.ecash, answerMsat: String(a.answer.msat || ''), answeredAtMs: nowMs }); continue; }
        // a seat known to hold the notes (seatTook: a take-back was Rejected) is only asked again, never taken back from twice (kanban #1583)
        if (a.refused && rec.seat && !rec.seatTook) { mv('reclaiming', { refusedBySeat: true, seatSaid: a.refused }); continue; }
        if (nowMs - Number(rec.handedAtMs || 0) >= ECASH_HANDED_RECLAIM_MS && !rec.seatTook) { mv('reclaiming', { refusedBySeat: false, seatSaid: a.silent || a.refused }); continue; }
        mv('handed', { lastAskMs: nowMs, seatSaid: a.silent || a.refused });
        return { ok: false, pending: true, why: `the seat has not answered yet (${a.silent || a.refused}); asked again with the same notes` };
      }
      if (rec.state === 'reclaiming') {
        // NOTES HANDED TO A SEAT AND NOT TAKEN BACK ARE THE SEAT'S TO ANSWER (kanban #1583, audit #1489 sm1-page-2): a seat's 4xx is not proof
        // it took nothing (a restarted seat without its federation client answered 409 for a row it had taken and owed the payout of), so a
        // Rejected take-back after any refusal goes back to asking that one seat (handed, seatTook) - never the terminal `refused` that is
        // never asked again. `refused` is left for notes never handed to a seat (kept -> reclaiming), spent elsewhere
        // kanban #8157: with reclaimWaitMs (the resume's) the take-back is waited for at most that long; it goes on behind and moves the record
        // itself. The wait moves nothing. Without (an exchange being made) it is waited out, so the next offering seat is asked
        const notes = rec.ecash;
        let back = RECLAIMING.get(notes);
        const found = !!back;   // started by an earlier pass: not waited for again, only read if it has settled
        if (!back) {
          back = receiveKeptEcash({ storage, key, rec, receive: (e) => walletFrom.receiveEcash(e), field: 'ecash', federation: rec.from,
            onRejected: rec.neverHanded && rec.refusedBySeat && rec.seat ? 'refused' : 'handed', put });
          RECLAIMING.set(notes, back);
          const settled = () => { RECLAIMING.delete(notes); };
          back.then(settled, settled);
        }
        let timer;
        const r = reclaimWaitMs == null ? await back
          : found ? await Promise.race([back, Promise.resolve(null)])
            : await Promise.race([back, new Promise((ok) => { timer = setTimeout(() => ok(null), reclaimWaitMs); })]).finally(() => clearTimeout(timer));
        if (!r) return { ok: false, pending: true, waiting: true, why: 'the federation the notes left does not answer yet: taken back as soon as it does' };
        if (r.ok) return { ok: false, reclaimed: true, short: !!r.short, why: rec.seatSaid || 'taken back' };
        if (r.state === 'Rejected') return r.refused ? { ok: false, lost: true, why: `the seat ${rec.seat} refused and the notes were spent: kept as evidence` }
          : { ok: false, pending: true, why: 'the seat took the notes: it is asked again for its answer' };
        return { ok: false, pending: true, why: r.why };
      }
      if (rec.state === 'answered') {
        const face = ecashFaceValue(rec.answer);
        if (face && face.federation && face.federation !== String(rec.to).toLowerCase()) {
          mv('refused', { why: `the seat answered e-cash of federation ${face.federation.slice(0, 8)}` });
          return { ok: false, lost: true, why: `the seat ${rec.seat} answered e-cash of another federation: kept as evidence` };
        }
        // ONE ANSWER, ONE EXCHANGE (kanban #4191, audit q91 page-client-1): a seat answered a later exchange with the string it answered an
        // earlier one with; the wallet said AlreadyReceived (no msat), the face value passed as credited, the record went and the seat kept
        // the player's notes. Each answer is noted under the record it is received for BEFORE the receive: an answer noted for another record
        // is refused at once, and an AlreadyReceived counts only for an answer this record noted itself (its own receive, cut short)
        const fp = answerPrint(rec.answer);
        const seen = answersReceived(storage);
        if (seen[fp] && seen[fp] !== key) {
          mv('refused', { why: `the seat ${rec.seat} answered e-cash already received for an earlier exchange` });
          return { ok: false, lost: true, why: `the seat ${rec.seat} answered e-cash already received for an earlier exchange: kept as evidence` };
        }
        const mine = seen[fp] === key;
        if (!mine) noteAnswerReceived(storage, fp, key, put);
        const w = await walletTo();
        const r = await receiveKeptEcash({ storage, key, rec, receive: (e) => w.receiveEcash(e), field: 'answer', agreedMsat: rec.msat, federation: rec.to, put,
          alreadyReceivedOk: mine });
        return r.ok ? { ok: true, msat: r.credited, state: r.state, short: !!r.short, why: r.why } : { ok: false, pending: !!r.retry, lost: !!r.refused, state: r.state, why: r.why };
      }
      return { ok: false, done: true, why: `kept as ${rec.state}` };
    }
    return { ok: false, pending: true, why: 'not finished in one pass' };
  } catch (e) { return { ok: false, pending: true, why: e && e.message ? e.message : String(e) }; }
}

/**
 * THE PAGE'S EXCHANGE: `needMsat` of `walletFrom` (federation `from`) into federation `to` through ONE seat - the first of `seats`
 * whose offer (GET /exchange, which hands nothing over) holds enough of `to`. A seat that refuses gets nothing more: the notes are taken
 * back, and only then is the next offering seat handed new ones. Answers { ok, from, to, msat, state, short, why }.
 */
export async function exchangeEcashInto({ storage, from, to, needMsat, seats, walletFrom, walletTo, fetcher = fetch, put = putRoomy,
  nowMs = Date.now(), onStep = () => {}, timeoutMs = 60000, offerTimeoutMs = 8000, maxSeats = 3, phrase16 = null }) {
  const need = BigInt(needMsat);
  // THE OFFERS READ SIDE BY SIDE (kanban #1483, the owner 2026-11-11: "stake lock: exchanging at tn4.bitcoin-arena.io/guardian-1 ... make it more
  // efficient"): one after another, every seat that did not answer put its 8 s timeout in front of the lock. All are asked at once; the first
  // offering seats in the seats' order are used, as before. A GET /exchange hands nothing over.
  // THE ORDER-PREFIX DECIDES, NOT THE SLOWEST SEAT (kanban #2413, #2480): waiting for every answer put one silent or stalling seat's whole
  // offer timeout in front of every exchange, even when the first seats offered at once. The read ends as soon as the answered prefix of
  // the seats' order holds maxSeats offers (or every seat has answered); the asks still open are aborted.
  const list = [...(seats || [])];
  const said = new Array(list.length).fill(undefined);
  const ctls = list.map(() => new AbortController());
  const timers = [];
  const offering = await new Promise((resolve) => {
    let finished = false;
    const decide = () => {
      if (finished) return;
      const got = [];
      let i = 0;
      for (; i < list.length && said[i] !== undefined; i++) { if (said[i]) got.push(list[i]); if (got.length >= maxSeats) break; }
      if (got.length < maxSeats && i < list.length) return;   // an earlier seat in the order may still offer
      finished = true;
      resolve(got.slice(0, maxSeats));
    };
    list.forEach((seat, i) => {
      const ctl = ctls[i];
      timers.push(setTimeout(() => ctl.abort(new Error('timeout')), offerTimeoutMs));
      (async () => {
        try {
          const r = await fetcher(String(seat).replace(/\/+$/, '') + '/exchange?federations=' + to, { signal: ctl.signal });
          if (!r.ok) return false;
          const o = await readJsonCapped(r, EXCHANGE_OFFER_BYTES);   // kanban #2846
          return BigInt((o && o.holds && o.holds[to]) || 0) >= need && BigInt((o && o.maxMsat) || 0) >= need;
        } catch { return false; /* not this seat */ }
      })().then((ok) => { said[i] = !!ok; decide(); });
    });
    decide();
  });
  for (const t of timers) clearTimeout(t);
  ctls.forEach((c, i) => { if (said[i] === undefined) c.abort(new Error('not needed')); });
  if (!offering.length) return { ok: false, from, why: `no seat offers ${Math.ceil(Number(need) / 1000)} sat in federation ${String(to).slice(0, 8)}` };
  let why = '';
  for (let i = 0; i < offering.length; i++) {
    const seat = offering[i];
    const key = `${ECASH_EXCHANGE_PREFIX}${nowMs}.${i}`;
    const s = await sendKeptEcash({ storage, key, wallet: walletFrom, amountMsat: need, fields: { kind: 'exchange', from, to, msat: String(need), seat, ...(phrase16 ? { fromKey: String(phrase16).slice(0, 16) } : {}) }, put, nowMs });
    if (!s.sent || s.memoryOnly) return { ok: false, from, why: s.why || 'nothing sent' };
    let rec;
    try { rec = moveEcashTransfer(storage, key, s.rec, 'handed', { seat, handedAtMs: nowMs }, put); }
    catch (e) {
      const back = await advanceEcashExchange({ storage, key, rec: s.rec, walletFrom, walletTo, fetcher, nowMs, put, timeoutMs });
      return { ok: false, from, why: `the hand-over could not be written first (${e.message}); ${back.reclaimed ? 'the notes are back' : back.why}` };
    }
    onStep(`exchanging at ${String(seat).replace(/^https?:\/\//, '').slice(0, 40)}`);
    const r = await advanceEcashExchange({ storage, key, rec, walletFrom, walletTo, fetcher, nowMs, put, timeoutMs });
    if (r.ok) return { ok: true, from, to, msat: r.msat, state: r.state, short: r.short, why: r.why, seat };
    why = r.why;
    if (!r.reclaimed) return { ok: false, from, why, pending: !!r.pending };
  }
  return { ok: false, from, why: why || 'every offering seat refused' };
}

/**
 * EVERY EXCHANGE OF THIS TAB'S PHRASE, moved on: `walletFor(federationHex)` opens a wallet of the phrase `phrase16`. Answers one row per
 * record acted on.
 * ONE PHRASE'S EXCHANGE IS FINISHED ONLY INTO THAT PHRASE'S WALLETS (kanban #1641, the 2026-11-12 state audit): the records are shared
 * by every tab of the browser, and two tabs may be two players. A record named no phrase, so tab B (phrase P2) resumed tab A's (P1)
 * handed record and received the seat's e-cash for P1's notes into P2's wallet, then removed the record - while A still held P1. Now
 * exchangeEcashInto writes the sending phrase (fromKey, as the merge records do) and a record of another phrase is left alone: its own
 * tab, or the next tab opened on it, moves it on. A record of an older page names no phrase and is moved only when the caller says the
 * browser keeps one phrase (`takeUnnamed`, as scanLostDeposits' dropUnnamed).
 * A FREE PHRASE'S RECORD IS MOVED ON, NOT STRANDED (kanban #2148, #1489 a44 refute 27): "the next tab opened on it" never comes when the
 * player uses one tab - the seed keeper gives it the kept phrase with the most entries, and the combine drains the other phrase's wallets
 * into it as the same player's. A record of another phrase is now treated as the combine treats that phrase's wallets: taken only under
 * that phrase's Web Lock (arena.phrase.<16>, `locks.request(..., { ifAvailable: true })`, the lock its own tab and the merge hold), and
 * finished with that phrase's own wallets (`walletForPhrase(fromKey, federationHex)`; the caller's `walletFor` when none is given), which
 * `leavePhrase(fromKey)` closes while the lock is still held. A
 * phrase a live tab holds is still left alone (the #1641 case), and so is every other phrase when no lock list exists (`locks` null).
 * WHILE IT HOLDS ANOTHER PHRASE'S LOCK, THE RESUME SAYS SO (kanban #2401, #2470, #1489 a44 refute 27 s2): as the collect (withRecordPhrase)
 * and the deposit resume do, it writes arena.seed.collecting.<16> = { at } into `storage`, kept fresh every 10 s, and removes it before the
 * lock goes (`onHold(h16)` / `leavePhrase(h16)` tell the page, which counts the phrase as held here): a tab opened or reloaded on that phrase
 * meanwhile waits for the lock ((b), 2026-10-07: "the seed keeper must not mint") instead of dropping the phrase and minting a new one.
 * AND IT NEVER WAITS LONG ON THAT PHRASE'S WALLETS (kanban #2401, #2470): the caller (the stake lock of a join) awaits this, and another
 * phrase's wallets open cold. Each open is raced against `openMs` (10 s, the merge's MERGE_OPEN_MS), and its from-wallet is opened only when
 * the record needs it (an intent read from its log, or notes taken back) - a record waiting on its seat opens nothing of that phrase.
 */
export async function resumeEcashExchanges({ storage, keys, walletFor, fetcher = fetch, seats = [], nowMs = Date.now(), put = putRoomy, timeoutMs = 30000,
  reclaimWaitMs = ECASH_RECLAIM_WAIT_MS, phrase16 = null, takeUnnamed = false, walletForPhrase = null, leavePhrase = () => {}, onHold = () => {}, openMs = 10000,
  locks = (typeof navigator !== 'undefined' && navigator && navigator.locks && typeof navigator.locks.request === 'function') ? navigator.locks : null }) {
  const mine = phrase16 ? String(phrase16).slice(0, 16) : null;
  const out = [];
  const advance = async (key, rec, open) => {
    try {
      const walletFrom = await open(rec.from);
      const r = await advanceEcashExchange({ storage, key, rec, walletFrom, walletTo: () => open(rec.to), fetcher, seats, nowMs, put, timeoutMs, reclaimWaitMs });
      out.push({ key, ...r });
    } catch (e) { out.push({ key, ok: false, why: e && e.message ? e.message : String(e) }); }
  };
  for (const key of (keys || []).filter((k) => String(k).startsWith(ECASH_EXCHANGE_PREFIX))) {
    const rec = readEcashTransfer(storage, key);
    if (!rec || ['short', 'refused', 'unreadable'].includes(rec.state)) continue;
    if (!rec.fromKey) { if (takeUnnamed) await advance(key, rec, walletFor); continue; }   // unnamed: only in a browser of one phrase
    if (rec.fromKey === mine) { await advance(key, rec, walletFor); continue; }
    // ANOTHER PHRASE'S (kanban #1641, #2148): only while no live tab holds it, under its lock, into its own wallets
    if (!locks || !/^[0-9a-f]{16}$/i.test(rec.fromKey)) continue;
    const other = String(rec.fromKey).toLowerCase();
    const opener = walletForPhrase ? (fid) => walletForPhrase(other, fid) : walletFor;
    // EACH OPEN BOUNDED (kanban #2401): an open that ends after its limit (the lock may be gone by then) is handed to leavePhrase(h16, { late: true }):
    // the page drops its clients from the cache unless this tab holds that phrase again
    const open = (fid) => new Promise((ok, no) => {
      let late = false;
      const timer = setTimeout(() => { late = true; no(new Error(`the wallet of phrase ${other.slice(0, 8)} did not open in ${openMs / 1000} s: its exchange is moved on later`)); }, openMs);
      Promise.resolve().then(() => opener(fid)).then((w) => { clearTimeout(timer); if (!late) ok(w); else { try { leavePhrase(other, { late: true }); } catch { /* the next open reads the store */ } } },
        (e) => { clearTimeout(timer); no(e); });
    });
    // ITS FROM-WALLET ONLY WHEN THE RECORD NEEDS IT (kanban #2401): an intent is read from its log at once; notes are taken back through it
    const openLazily = (r) => {
      if (r.state === 'intent') return open;
      let w = null;
      return (fid) => (fid === r.from ? Promise.resolve({ receiveEcash: async (e) => (await (w || (w = open(fid)))).receiveEcash(e) }) : open(fid));
    };
    // read again under the lock: its tab may have finished it in between
    const reread = () => { const r = readEcashTransfer(storage, key); return !r || ['short', 'refused', 'unreadable'].includes(r.state) || r.fromKey !== rec.fromKey ? null : r; };
    const move = async (again, hold) => {
      await advance(key, again, openLazily(again));
      // an intent has its notes only now, in the record as it was moved on
      const back = RECLAIMING.get(again.ecash) || RECLAIMING.get(readEcashTransfer(storage, key)?.ecash);
      if (back) hold.push(back);
    };
    // THE LOCK STAYS AS LONG AS THE TAKE-BACK RUNS (kanban #8157): the pass goes on as soon as a take-back is left running behind, the lock
    // callback does not end before it has settled - so the beat, the mark and that phrase's wallets go only then
    // ALL RECORDS OF ONE PHRASE UNDER ONE HOLD (kanban #8157): a Web Lock is not re-entrant, so while this page holds it, the phrase's further
    // records (of this pass or a later one) are moved on under that hold, and the lock waits for them and their take-backs too
    await new Promise((passOn) => {
      (async () => {
        try {
          const held = HOLDS.get(other);
          if (held) {
            const again = reread();
            if (again) { const work = move(again, held); held.push(work); await work; }   // in the hold before the first await
          } else await locks.request('arena.phrase.' + other, { ifAvailable: true }, async (lock) => {
            if (!lock) return;   // a live tab plays that phrase: its own tab moves it on
            const again = reread();
            if (!again) return;
            // THE COLLECTING MARK (kanban #2401, #2470): a tab picking this phrase now waits for the lock rather than minting
            const mark = 'arena.seed.collecting.' + other;
            const say = () => { try { storage.setItem(mark, JSON.stringify({ at: Date.now() })); } catch { /* the lock is held all the same */ } };
            say(); const beat = setInterval(say, 10000);
            try { onHold(other); } catch { /* the lock is held all the same */ }
            const hold = [];
            HOLDS.set(other, hold);
            try {
              await move(again, hold);
            } finally {
              while (hold.length) { passOn(); await hold.shift().catch(() => {}); }   // also what joins while it waits
              HOLDS.delete(other);   // before the clean-up: from here on the lock is asked again
              clearInterval(beat);
              try { storage.removeItem(mark); } catch { /* stale in 30 s */ }
              try { await leavePhrase(other); } catch { /* the next open reads the store */ }   // its wallets closed before the lock goes
            }
          });
        } catch (e) { out.push({ key, ok: false, why: e && e.message ? e.message : String(e) }); }
        passOn();
      })();
    });
  }
  return out;
}
