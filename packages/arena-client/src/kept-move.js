// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A HIDDEN MOVE IS OPENED FROM WHAT THE SEATS HOLD (kanban #6083). In a hosted Rock Paper Scissors round the move was kept in one place only: the tab storage of
// the seat that hosted the page. A lobby tab reloaded between the stake and the reveal, or a hosting seat that died before a reload, left nobody who knew it, and
// an entry nobody opens is FORFEIT. Nothing has to be kept for it: the salt is made from the session key and the round (rps.js, since its first hosted
// version), the seats hold the entry with its commitment, and a move is one byte - the one that opens the commitment is the player's. So whoever holds
// the session key (the game's page at any hoster, and the lobby that made the key) can open it. A game that hides its move in another way is left alone.
//
// NEVER BEFORE THE TABLE IS CLOSED: a paid move goes out only after a lock-set certificate this page checked itself - a threshold of the drawn seats signed, each at
// or after the close by its own clock, that this entry plays. The close is the contract's, and the contract hashes to the round. So neither this device's
// clock nor a seat that names another close, says that no certificate is needed or shows one of other keys can bring it out early.
import { decodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { LOCK_SET_WINDOW_MS, LOCK_SET_FINAL_AFTER_MS } from '../../arena-protocol/src/lock-set.js';
import { roundEndMs } from '../../arena-protocol/src/first-mark.js';
import { RESULT_TYPE } from '../../arena-protocol/src/manifest.js';
import { sha256, toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { bytesUpTo } from './reread.js';
import { verifyIdentityAt } from '../../arena-protocol/src/identity-proof.js';
import { handLock, postLockClaim } from './page-lock.js';
import { fetchRound, sharesNeededFor } from './join.js';
import { moveCommitment, revealSignerOfPkcs8, revealMove, lockSetOfSeats, lockSetThreshold, addressesForShare, seatsByHost } from './head-to-head.js';

/** The salt's tag, as the hosted client writes it (tools/hosted-games/rps.js SALT_TAG): salt = SHA-256(tag || session secret || round id). */
export const KEPT_MOVE_SALT_TAG = 'ARENA/v1/HostedRpsSalt';
const KEPT_MOVE_ASK_MS = 4000, KEPT_MOVE_IDS_MAX = 16, KEPT_MOVE_LOCK_SET_MAX = 512 * 1024, KEPT_MOVE_ENTRY_MAX = 64 * 1024, KEPT_MOVE_EVERY_MS = 400, KEPT_MOVE_AWAY_MS = 3000;
const KEPT_MOVE_POST_MS = 1000, KEPT_MOVE_WINDOW_MS = 10000, KEPT_MOVE_DOOR_SPARE_MS = 3000, KEPT_MOVE_MOVES = 3;
// GIVEN UP BY HOW LONG IT WAS, NEVER BY THIS DEVICE'S DATE (kanban #6083): a date some seconds or minutes ahead ended the looking before the table had closed
const KEPT_MOVE_LOOK_MS = 600000, KEPT_MOVE_SURE_MS = 30000;
// HOW LONG SOMETHING TOOK is counted by a clock nothing sets: a hosted page moves Date.now() to the seats' time, and a correction forward shut the door's seconds early
const keptMoveMono = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());
const KEPT_MOVE_LAST_MS = 3600000;   // where the seats' time stays not known: given up an hour after the close, on a clock nothing sets, never sooner
// the furthest ahead a paid table is counted on (the listed ones closed at most about 80 minutes ahead): the lead this device's date gives at the start is never taken as
// more, so a date that is hours behind does not stretch the wait; and no looking goes on longer than this and the hour, whatever the seats go on saying
const KEPT_MOVE_LEAD_MS = 3 * 3600000;
const KEPT_MOVE_SHUT_AFTER_MS = 5000;   // the seats take a move from the close + 5 s: nothing is given up before it
/**
 * HAS THE CLOSE, AND THE 5 s IN WHICH NO MOVE IS TAKEN, PASSED BY THE SEATS' CLOCKS (kanban #6083)? Each member asked on GET /identity, its time signed over a fresh nonce.
 * Past is believed only when as many say it as may lie and one more (3 of 7), "not yet" likewise: two liars beside two honest seats and three silent ones decided a middle
 * time, and a table still open was given up (critic of page n12). -> true | false | null when neither, or both, or too few said a time - never this device's date
 */
export async function keptMoveSeatsPast({ closeMs, nodes, committee, verify, fetcher = fetch, timeoutMs = KEPT_MOVE_ASK_MS }) {
  const members = new Set((committee || []).map((k) => String(k).toLowerCase())), told = new Map();
  await Promise.all(nodes.map(async (node) => {
    try {
      const nonce = globalThis.crypto.getRandomValues(new Uint8Array(32)), url = `${node}/identity`;
      const r = await fetcher(`${url}?nonce=${toHex(nonce)}&url=${encodeURIComponent(url)}`, { signal: AbortSignal.timeout(timeoutMs), cache: 'no-store' });
      if (!r.ok) return;
      const a = JSON.parse(new TextDecoder().decode(await bytesUpTo(r, KEPT_MOVE_ENTRY_MAX)));
      const key = verifyIdentityAt(a, { nonce, url, nowS: a && a.time, verify });   // its own time: the 5-minute rule of this device's date says nothing here
      if (key && members.has(key)) told.set(key, a.time * 1000);
    } catch { /* that seat says no time */ }
  }));
  if (told.size * 2 <= members.size) return null;
  const sure = members.size - lockSetThreshold(members.size) + 1, past = [...told.values()].filter((t) => t >= Number(closeMs) + KEPT_MOVE_SHUT_AFTER_MS).length, notYet = told.size - past;
  return (past >= sure) === (notYet >= sure) ? null : past >= sure;
}
/** The entry `id` as some seat serves it, hashing to it; all asked side by side. null: none did */
async function keptMoveEntry(id, nodes, fetcher) {
  return new Promise((done) => {
    let left = nodes.length; if (!left) done(null);
    for (const node of nodes) (async () => {
      const r = await fetcher(`${node}/entry?id=${id}`, { signal: AbortSignal.timeout(KEPT_MOVE_ASK_MS), cache: 'no-store' });
      if (!r.ok) return null;
      const e = decodeEntryContract(await bytesUpTo(r, KEPT_MOVE_ENTRY_MAX));
      return toHex(entryId(e)) === id ? e : null;
    })().catch(() => null).then((e) => { left -= 1; if (e) done(e); else if (!left) done(null); });
  });
}
/**
 * THE PLAYER'S OWN ENTRY IN THE CERTIFIED SET (kanban #6083, critic): any seat can serve a copy of it under another player key, and answer nothing for it the next time - so
 * the copy is not asked about again. The page holds move and salt, and the salt is secret: only his own entry's commitment is that of its session key and this move
 * -> its id, or null
 */
async function keptMoveOwn({ roundIdHex, certified, move, salt, nodes, fetcher }) {
  if (!Number.isInteger(move) || !salt) return null;
  const found = await Promise.all(certified.slice(0, KEPT_MOVE_IDS_MAX).map(async (id) => {
    const e = await keptMoveEntry(String(id), nodes, fetcher);
    return e && e.commit && toHex(e.roundId) === String(roundIdHex) && toHex(moveCommitment({ roundId: fromHex(roundIdHex), sessionPubkey: e.sessionPubkey, move, salt })) === toHex(e.commit) ? String(id) : null;
  }));
  return found.find(Boolean) || null;
}
/** From this version a paid head-to-head round's reveal waits for its certified lock set (lock-set.js). */
const KEPT_MOVE_CERTIFIED_FROM = 28;
const keptMoveIsHex = (x) => /^[0-9a-f]{64}$/.test(String(x || ''));

export function keptMoveSalt(sessionPkcs8Hex, roundHex) {
  if (!/^[0-9a-f]{96}$/.test(String(sessionPkcs8Hex || ''))) throw new Error('that is not a session key');
  const tag = new TextEncoder().encode(KEPT_MOVE_SALT_TAG), out = new Uint8Array(tag.length + 64);
  out.set(tag, 0); out.set(fromHex(String(sessionPkcs8Hex).slice(32)), tag.length); out.set(fromHex(roundHex), tag.length + 32);
  return sha256(out);
}
async function keptMoveSessionPub(sessionPkcs8Hex, subtle) {
  const j = await subtle.exportKey('jwk', await subtle.importKey('pkcs8', fromHex(sessionPkcs8Hex), { name: 'Ed25519' }, true, ['sign']));
  return Uint8Array.from(atob(String(j.x).replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
}
/** The public half (hex) of the session key a handoff carries: whose entry a round's record names, when two wallets of one browser sit at the same table. */
export const keptMoveSession = async (handoff, subtle = globalThis.crypto.subtle) => toHex(await keptMoveSessionPub(handoff.session, subtle));
/** The seats of a handoff as http(s) addresses, each once. */
export function keptMoveSeats(handoff) {
  return [...new Set((handoff.committee || []).map((c) => String((c && c.endpoint) || '').replace(/^ws/i, 'http').replace(/\/+$/, '')).filter((x) => /^https?:\/\//i.test(x)))];
}
/**
 * THE MOVE BEHIND THIS SESSION KEY'S ENTRY, asked of every seat side by side, so a dead seat is waited for by nobody. No seat's word is taken: the entry must hash to
 * its id, be this round's and carry the session key, and its commitment must open. With the entry's id known (the login page made it) only that entry counts.
 * Without it any seat may show an entry somebody else made with this public key, so one that does not open ends nothing: a match always wins, and `closed` /
 * `none` are said only once every seat was heard without one.
 * -> { found: { entry, move, salt } }, { closed: entry } (no move made this way opens it), { none: true } (no hidden moves in this round), or { } (ask again)
 */
export async function keptMoveFind({ handoff, entryHex = null, nodes = keptMoveSeats(handoff), fetcher = fetch, timeoutMs = KEPT_MOVE_ASK_MS, moves = KEPT_MOVE_MOVES, subtle = globalThis.crypto.subtle }) {
  const pub = await keptMoveSessionPub(handoff.session, subtle), pubHex = toHex(pub), salt = keptMoveSalt(handoff.session, handoff.round), rid = fromHex(handoff.round);
  const known = [entryHex, handoff.entry].map((x) => String(x || '').toLowerCase()).find(keptMoveIsHex) || null;
  const answered = new Set();   // the seats that answered this search: a 404 is an answer, a proxy's 5xx or silence is none
  const read = async (at, max) => {
    const r = await fetcher(at, { signal: AbortSignal.timeout(timeoutMs), cache: 'no-store' });
    if (r.status < 500) answered.add(nodes.find((n) => at.startsWith(`${n}/`)));
    if (!r.ok) throw new Error(`answered ${r.status}`);
    return bytesUpTo(r, max);
  };
  const look = async (node, id) => {
    const e = decodeEntryContract(await read(`${node}/entry?id=${id}`, KEPT_MOVE_ENTRY_MAX));
    if (toHex(entryId(e)) !== id || toHex(e.roundId) !== handoff.round || toHex(e.sessionPubkey) !== pubHex) return null;
    if (!e.commit) return { none: true, entry: id };
    const want = toHex(e.commit);
    for (let move = 0; move < moves; move++) if (toHex(moveCommitment({ roundId: rid, sessionPubkey: pub, move, salt })) === want) return { found: { entry: id, move, salt } };
    return { closed: id };
  };
  let openSeats = 0;
  const askSeat = async (node) => {
    if (known) return look(node, known);
    const s = JSON.parse(new TextDecoder().decode(await read(`${node}/lock-set?round=${handoff.round}`, KEPT_MOVE_LOCK_SET_MAX)));
    if (s && s.required === false) { openSeats += 1; return null; }
    const lists = [s && s.entries, ...[].concat((s && s.views) || [], (s && s.signatures) || []).map((v) => v && v.entries)];
    const ids = [...new Set(lists.flatMap((l) => (Array.isArray(l) ? l : [])).map((x) => String(x).toLowerCase()).filter(keptMoveIsHex))].slice(0, KEPT_MOVE_IDS_MAX);
    const got = (await Promise.all(ids.map((id) => look(node, id).catch(() => null)))).filter(Boolean);
    return got.find((x) => x.found) || got[0] || null;
  };
  let other = null;
  const got = await new Promise((done) => {
    let left = nodes.length; if (!left) done(null);
    nodes.forEach((n) => askSeat(n).catch(() => null).then((x) => { left -= 1; if (x && (x.found || known)) { done(x); return; } other = other || x; if (!left) done(other); }));
  });
  return Object.defineProperty({ ...(got || (openSeats * 2 > nodes.length ? { none: true } : {})) }, 'heard', { value: answered.size });   // how many seats answered: beside the answer, not in it
}
/** Is the table closed for good, by the seats' own word: more than half of them hold its lock set's certificate, or call it VOID. No clock of this device's in it. */
export async function keptMoveOver({ round, nodes, fetcher = fetch, timeoutMs = KEPT_MOVE_ASK_MS }) {
  const says = async (node) => {
    try {
      const r = await fetcher(`${node}/lock-set?round=${round}`, { signal: AbortSignal.timeout(timeoutMs), cache: 'no-store' });
      if (!r.ok) return false;
      const s = JSON.parse(new TextDecoder().decode(await bytesUpTo(r, KEPT_MOVE_LOCK_SET_MAX)));
      return !!(s && (s.certificate || s.void === true));
    } catch { return false; }
  };
  // answered as soon as it is decided: a silent seat is not waited for, the reveal's door is seconds wide
  return new Promise((done) => {
    let yes = 0, left = nodes.length;
    if (!left) done(false);
    for (const node of nodes) says(node).then((x) => { left -= 1; if (x) yes += 1; if (yes * 2 > nodes.length) done(true); else if (!left) done(false); });
  });
}
/**
 * THE ROUND'S LOCK SET, waited for until it is certain: { certified } a certificate of the drawn seats that names this entry, { notCertified, why } one that does not, or
 * { void, why } none will come. Only reads: with it a page says whether a stake counts, also when it has no key to open the move with
 */
export async function keptMoveCertificate({ roundIdHex, entryIdHex, move = null, salt = null, nodes, committee, verify, entryCloseMs, fetcher = fetch, now = () => Date.now(), mono = keptMoveMono, onWait = null, sleep = (ms) => new Promise((ok) => setTimeout(ok, ms)) }) {
  const { listed, hosts } = seatsByHost(nodes), closeMs = Number(entryCloseMs), n = committee.length, share = n - lockSetThreshold(n) + 1;
  let certified = null, deafFrom = null, seated = null, told, asking = null, late = false, voidsAt = null;
  const t0 = mono(), lastMs = Math.min(Math.max(0, closeMs - now()), KEPT_MOVE_LEAD_MS) + KEPT_MOVE_LAST_MS;
  for (let said = false; !certified;) {
    const got = await lockSetOfSeats({ roundIdHex, nodes: listed, committee, verify, entryCloseMs, fetcher, prefer: entryIdHex });
    if (got.required === true && got.certified) {
      if (!got.certified.entries.includes(String(entryIdHex))) {
        seated = await keptMoveOwn({ roundIdHex, certified: got.certified.entries, move, salt, nodes: listed, fetcher });
        if (!seated) return { notCertified: true, why: 'your entry is not in the round\'s certified lock set: it is not played, its stake comes back' };
      }
      certified = got.certified; break;
    }
    // OVER WITHOUT ONE: as many seats say VOID as hold an honest one among them, or for ten minutes no seat had a word for the set - and in both cases only once the close
    // and its 5 s have passed by the SEATS' time (kanban #6083: a table listed an hour ahead was given up after ten quiet minutes, or on one seat's "void")
    deafFrom = got.required === true ? null : deafFrom ?? mono();
    const voids = got.void === true && got.voids >= Math.max(1, Math.min(hosts.length, share)) && (got.voidAddresses || 0) >= addressesForShare(listed.length, committee, share);
    const quiet = deafFrom !== null && mono() - deafFrom > KEPT_MOVE_LOOK_MS;
    if (voids && voidsAt === null) voidsAt = mono();
    // the hour after the close, by the lead at the start; and after the first VOID of enough seats, where that came later. Never the hour after a VOID alone: said too
    // early, for a table an hour ahead, it gave a move up before its close while the seats' time still said "not yet"
    const over = mono() - t0 > lastMs, hourAfterVoid = over && voidsAt !== null && mono() - voidsAt > KEPT_MOVE_LAST_MS;
    // NO WAIT WITHOUT AN END (kanban #6083): seats that go on saying a certificate is needed, without one and without enough VOIDs, held the page for ever
    if (voids || quiet || over) {
      // the seats' time is asked beside the search, never between two looks for the certificate: a silent seat would hold it 4 s while the door runs
      // once they have said "not yet", an ask that comes back without an answer does not count until the hour after the close is over: one gap of a few seconds ended the wait
      if (!asking) asking = keptMoveSeatsPast({ closeMs, nodes: listed, committee, verify, fetcher }).then((p) => { if (p !== null || told !== false || mono() - t0 > lastMs) told = p; asking = null; });
      // THREE VOID WORDS HOLD AN HONEST SEAT (two may lie), and an honest one says VOID only from its own close + 5 s (ruled on kanban #6083): with them the page waits
      // only while the seats say "not yet" - and that not for ever
      const forEver = hourAfterVoid || mono() - t0 > KEPT_MOVE_LEAD_MS + KEPT_MOVE_LAST_MS;
      if (told === true || forEver || (told === null && (voids || over))) {
        // "VOID" is said on the seats' own word alone: a page that only heard nobody (`quiet`) cannot know whether the table was played without it (critic, round two)
        if (voids) return { void: true, why: 'the round\'s lock set was not certified: the round is VOID, every stake comes back' };
        return { void: true, unsure: true, why: 'no certificate of this table was seen, and your move was not sent: if the table was not certified, your stake comes back to your wallet' };
      }
    }
    if (onWait && !said && now() >= closeMs) { said = true; try { onWait('certifying'); } catch { /* the page's own */ } }
    // said sooner than the wait ends: a minute past the close, or with the seats calling the table VOID, the player reads what may happen
    if (onWait && !late && (voids || now() >= closeMs + 60000)) { late = true; try { onWait('late'); } catch { /* the page's own */ } }
    const away = closeMs - 2000 - now();   // well before the close: seldom, and never by this device's clock alone
    await sleep(away > 0 ? Math.min(KEPT_MOVE_AWAY_MS, away) : now() > closeMs + 60000 ? KEPT_MOVE_AWAY_MS : KEPT_MOVE_EVERY_MS);   // a minute past the close: seldom again
  }
  return seated ? { certified, entry: seated } : { certified };
}
/**
 * A PAID MOVE REVEALED, EACH SEAT ON ITS OWN CLOCK (kanban #6083). The seats take a reveal from 5 s to 10 s after the close. The older way (head-to-head.js) posts to all
 * and waits for all, up to 5 s, before it posts again: requests lost at the door's opening, or one silent seat, left a single try, and the stake was lost.
 * Here every seat is posted the same bytes about once a second, whether or not the last post was answered, until it has the move, refuses it for good or the door
 * is shut. It answers as soon as more than half of the seats hold the move; the others are still asked behind it.
 * `committee` the drawn seats' keys (hex), `verify` BIP-340. -> { seats: [{ node, status, why }], certified }, or { notCertified | void: true, why } with nothing sent
 */
export async function keptMoveReveal({ roundIdHex, entryIdHex, move, salt, nodes, committee, verify, entryCloseMs, windowMs = KEPT_MOVE_WINDOW_MS, sign, fetcher = fetch, now = () => Date.now(), mono = keptMoveMono, onWait = null,
  sleep = (ms) => new Promise((ok) => setTimeout(ok, ms)) }) {
  if (!Array.isArray(committee) || !committee.length || typeof verify !== 'function') throw new Error('a paid move is opened only against the round\'s drawn seats');
  const { listed } = seatsByHost(nodes);
  const set = await keptMoveCertificate({ roundIdHex, entryIdHex, move, salt, nodes: listed, committee, verify, entryCloseMs, fetcher, now, mono, onWait, sleep });
  if (!set.certified) return { seats: [], ...set };
  const certified = set.certified, entry = set.entry || entryIdHex;
  // no certificate is older than the close, so the door (close + the round's own window, kanban #6105: 10 s, or 20) is shut by then whatever this device's clock says
  const shutAt = mono() + windowMs + KEPT_MOVE_DOOR_SPARE_MS, last = new Map(), held = new Set(), need = Math.floor(listed.length / 2) + 1;
  const again = (x) => x.status === 0 || x.status === 404 || x.status === 408 || x.status === 425 || x.status === 429 || x.status >= 500 || (x.status === 409 && /not certified yet|ask again|try again/i.test(String(x.why || '')));
  const seatsNow = () => listed.map((node) => last.get(node) || { node, status: 0, why: 'not answered yet' });
  return new Promise((done) => {
    const loops = listed.map(async (node) => {
      let settled = false;
      while (!settled && mono() < shutAt) {
        revealMove({ entryIdHex: entry, move, salt, nodes: [node], fetcher, roundIdHex, sign }).then(([x]) => {
          if (held.has(node)) return;
          last.set(node, x);
          if (x.status === 200 || x.status === 201) { settled = true; held.add(node); if (held.size >= need) done({ seats: seatsNow(), certified, entry }); } else if (!again(x)) settled = true;
        });
        await sleep(KEPT_MOVE_POST_MS);
      }
    });
    Promise.all(loops).then(() => done({ seats: seatsNow(), certified, entry }));
  });
}
/**
 * THE LOBBY OPENS THE MOVE BY ITSELF: from the handoff it made (its session key) and what the seats hold - while the game is on the screen too, beside the game's own
 * reveal: the same move, salt and signature, byte for byte, and a seat keeps one reveal per entry. Only a paid round (its lock set is certified). `drawn` the
 * drawn seats' keys as the page keeps them, else the handoff's. `entryHex` the entry's id, or a function that names it once it is known.
 * `onSeen({ openMs, entry })` once the entry is found at the seats: from then to `openMs` (the seats take no move earlier) and a little beyond, somebody has to be there to open it.
 * -> { ok: true, entry, move, seats, certified }, or { ok: false, why, none | closed, entry, doorMs }: `none` no hidden move here, `closed` only its game can open it
 */
export async function keptMoveOpen({ handoff, entryHex = null, drawn = null, verify, nodes = keptMoveSeats(handoff), fetcher = fetch, now = () => Date.now(), mono = keptMoveMono, onSeen = null, sleep = (ms) => new Promise((ok) => setTimeout(ok, ms)) }) {
  const { contract } = await fetchRound(handoff.round, nodes, { fetcher });
  const doorMs = Number(roundEndMs(contract)), t0 = mono(), keys = (drawn && drawn.length ? drawn : (handoff.committee || []).map((c) => c.node)).map((k) => String(k).toLowerCase());
  if (!(contract.stakeMsat > 0n) || !(Number(contract.protocolVersion) >= KEPT_MOVE_CERTIFIED_FROM)) return { ok: false, none: true, why: 'no paid round with a certified lock set', doorMs };
  let got = {}, over = false, told, asking = null;
  const lastMs = Math.min(Math.max(0, Number(contract.entryCloseMs) - now()), KEPT_MOVE_LEAD_MS) + KEPT_MOVE_LAST_MS;
  for (;;) {
    const id = typeof entryHex === 'function' ? entryHex() : entryHex, known = keptMoveIsHex(id) || keptMoveIsHex(handoff.entry);
    got = await keptMoveFind({ handoff, entryHex: id, nodes, fetcher });
    if (got.found) break;
    if (got.none && (known || !got.entry)) return { ok: false, none: true, why: 'that round has no hidden move of this player', doorMs };
    if (got.closed && known) return { ok: false, closed: got.closed, entry: got.closed, why: 'the move was hidden in a way only its game knows', doorMs };
    // A CLOSED TABLE IS SEARCHED ONCE MORE (kanban #6896): the seats name an entry only from the close on, so a search that read just before it says nothing about the
    // certificate seen after it. Over is what a search that BEGAN after the seats said so finds nothing in, more than half of them answering
    // (and after ten minutes of looking only once the close has passed by the seats' time: a table listed an hour ahead is not over because one search was long in vain)
    const long = mono() - t0 > KEPT_MOVE_LOOK_MS;
    if (long && !asking) asking = keptMoveSeatsPast({ closeMs: contract.entryCloseMs, nodes, committee: keys, verify, fetcher }).then((p) => { told = p; asking = null; });
    if ((over && got.heard * 2 > nodes.length) || (long && (told === true || (told === null && mono() - t0 > lastMs) || mono() - t0 > KEPT_MOVE_LEAD_MS + KEPT_MOVE_LAST_MS)))
      return { ok: false, why: 'the round is over and no seat holds an entry of this player', doorMs };
    if (!over && mono() - t0 > KEPT_MOVE_SURE_MS && await keptMoveOver({ round: handoff.round, nodes, fetcher })) { over = true; continue; }
    await sleep(KEPT_MOVE_AWAY_MS);
  }
  const reveal = ({ entry, move, salt }) => keptMoveReveal({ roundIdHex: handoff.round, entryIdHex: entry, move, salt, nodes, entryCloseMs: contract.entryCloseMs, windowMs: doorMs - Number(contract.entryCloseMs), verify, fetcher, now, mono, sleep, committee: keys, sign: revealSignerOfPkcs8(handoff.session) });
  if (onSeen) { try { onSeen({ openMs: Number(contract.entryCloseMs) + LOCK_SET_WINDOW_MS + LOCK_SET_FINAL_AFTER_MS, entry: got.found.entry }); } catch { /* the page's own */ } }
  let rv = await reveal(got.found);
  if (rv.notCertified) {   // the table plays without that entry: another one of this session key may be at it
    const other = await keptMoveFind({ handoff: { ...handoff, entry: null }, nodes, fetcher });
    if (other.found && other.found.entry !== got.found.entry) { got = other; rv = await reveal(got.found); }
  }
  const { move } = got.found, entry = rv.entry || got.found.entry;
  const seats = rv.seats.filter((x) => x.status === 200 || x.status === 201).length;
  return { ok: seats > 0, entry, move, seats, certified: !!rv.certified, doorMs, ...(seats ? {} : { why: rv.why || rv.seats.map((x) => x.why).find(Boolean) || 'no seat took the reveal' }) };
}
/**
 * MAY A STAKE THAT WAS NOT CONFIRMED STILL COUNT (kanban #6083): some seat took the entry and has not refused its lock for good, or a seat did not answer at all. Only when
 * every seat said no is it certain - or when so many say the table seats others that the rest cannot certify it. `entries`, `lockSaid` as submitPick (market.js) answers them
 */
export function keptStakeMaybe({ entries = [], lockSaid = [] } = {}) {
  const others = (l) => l.filter((x) => x && x.status === 409 && /already seats/i.test(String(x.why || ''))).map((x) => x.node), out = new Set(others(lockSaid));
  if (entries.length && new Set([...out, ...others(entries)]).size > entries.length - lockSetThreshold(entries.length)) return false;
  return entries.some((x) => x && (x.status === 201 ? !out.has(x.node) : !(x.status >= 400 && x.status < 500)));
}
/**
 * THE ENTRY THAT STANDS FOR A ROUND A PLAYER OPENS AGAIN (kanban #6083), or null: the record is written anew then, and without the entry a second stake would be taken for the
 * round while the lobby watches the first. `was` the record before, `session` the public key handed over now; only in a head-to-head game (`resultType`)
 */
export const keptStakeEntry = (was, { session, resultType }) => (Number(resultType) === RESULT_TYPE.HEAD_TO_HEAD && was && keptMoveIsHex(was.entry) && was.session && was.session === session ? was.entry : null);
export const KEPT_STAKE_REFUSED = 'the guardians did not accept the stake lock: nothing was taken from your wallet';
/**
 * WHAT BECAME OF SUCH A STAKE: entered once a seat holds its lock (`held()`) or the certified lock set names it (`watch`, keptMoveOpen's answer); not entered once that
 * says so. Until then nothing is said to the game, so neither a wrong "entered" nor a second stake for the same choice
 */
export async function keptStakeSettled({ held = () => false, refused = () => false, watch, entry, sleep = (ms) => new Promise((ok) => setTimeout(ok, ms)) }) {
  let got = null; Promise.resolve(watch).then((x) => { got = x || {}; }, () => { got = {}; });
  for (;;) {
    if (held()) return { ok: true, result: { entry } };
    if (refused() && !got) return { ok: false, why: KEPT_STAKE_REFUSED };
    if (got && (got.ok || got.certified)) return { ok: true, result: { entry } };
    if (got) return { ok: false, why: 'your stake was not confirmed before the table closed: it is not played and comes back to your wallet' };
    await sleep(250);
  }
}
/** What became of an entry in a page that holds no handoff for the round (a window of its own): keptMoveOpen's answer, but nothing is opened from here. */
export async function keptStakeWatch({ round, entry, nodes, drawn, verify, fetcher = fetch, now, sleep }) {
  const { contract } = await fetchRound(round, nodes, { fetcher });
  const set = await keptMoveCertificate({ roundIdHex: round, entryIdHex: entry, nodes, committee: drawn.map((k) => String(k).toLowerCase()), verify, entryCloseMs: contract.entryCloseMs, fetcher, ...(now ? { now } : {}), ...(sleep ? { sleep } : {}) });
  return { ok: false, entry, certified: !!set.certified, why: set.why || null };
}
/**
 * THE LOCK OF AN ENTRY THAT IS OUT, HANDED ON UNTIL THE SEATS HOLD IT (kanban #6083). It was handed by the page that sent the entry, and only as long as that page waited: a reload before
 * a seat had it, or guardians that took longer than 60 s, left an entry with a good lock nobody ever saw. The lock is kept in the browser and each seat asks the
 * federation itself, so it is handed again, the same bytes for the same entry, each seat on its own clock, until the table closes.
 * `lockOf(playerPubkey)` -> { kept (page-lock.js savedLock), claimFor, committed() } or null. `onHeld(n)` how many seats hold it.
 * -> { ok, held }, { none: true } (more than half of the seats say they know no such entry, twice), or { ok: false, refused: true } (the guardians refused the lock)
 */
export async function keptLockHand({ handoff, entryHex, lockOf, nodes = keptMoveSeats(handoff), onHeld = null, fetcher = fetch, now = () => Date.now(), sleep = (ms) => new Promise((ok) => setTimeout(ok, ms)) }) {
  const { contract } = await fetchRound(handoff.round, nodes, { fetcher }), untilMs = Number(contract.entryCloseMs) + 1000, needed = sharesNeededFor(contract), pubHex = await keptMoveSession(handoff);
  let entry = null;
  for (let unknown = 0; !entry;) {
    let no = 0;
    entry = await new Promise((done) => { let left = nodes.length; if (!left) done(null); for (const n of nodes) (async () => {
      const r = await fetcher(`${n}/entry?id=${entryHex}`, { signal: AbortSignal.timeout(KEPT_MOVE_ASK_MS), cache: 'no-store' });
      if (!r.ok) { if (r.status === 404) no += 1; return null; }
      const e = decodeEntryContract(await bytesUpTo(r, KEPT_MOVE_ENTRY_MAX)); return toHex(entryId(e)) === entryHex && toHex(e.sessionPubkey) === pubHex ? e : null;
    })().catch(() => null).then((e) => { left -= 1; if (e) done(e); else if (!left) done(null); }); });
    if (entry) break;
    unknown = no * 2 > nodes.length ? unknown + 1 : 0;
    if (unknown >= 2) return { ok: false, none: true };
    if (now() > untilMs) return { ok: false };
    await sleep(KEPT_MOVE_AWAY_MS);
  }
  const eid = fromHex(entryHex), held = new Set(), stake = new Set(), got = lockOf(entry.playerPubkey), kept = got && got.kept;
  if (!kept || (kept.entry && kept.entry !== entryHex)) return { ok: false };
  if (kept.committedTo === entryHex) return { ok: true, held: needed };
  let refused = false, said = false;
  const doors = [['lock', kept.lock.fields], ...(kept.lock.feeLock ? [['fee-lock', kept.lock.feeLock.fields]] : [])];
  await Promise.all(nodes.map(async (node) => {
    if (got.claimFor) postLockClaim({ node, entryId: eid, claimFor: got.claimFor, fetcher });   // never throws; not waited on
    const took = new Set();
    for (let pause = 1000; now() < untilMs && !refused; pause = Math.min(pause * 1.5, 5000)) {
      const again = lockOf(entry.playerPubkey); if (again && again.kept.state === 'refused') { refused = true; break; }
      await Promise.all(doors.filter(([d]) => !took.has(d)).map(async ([door, fields]) => { const r = await handLock({ entryId: eid, fields, nodes: [node], needed: 1, fetcher, door }); if (r.committed) took.add(door); }));
      if (took.has('lock')) stake.add(node);
      // a seat counts once it has the fee lock too: without it the stake is not in (kanban #7814)
      if (took.size === doors.length && !held.has(node)) { held.add(node); if (onHeld) { try { onHeld(held.size); } catch { /* the page's own */ } } if (held.size >= needed && !said) { said = true; if (got.committed) { try { got.committed(eid); } catch { /* the page's bookkeeping */ } } } }
      if (took.size === doors.length) return;
      await sleep(pause);
    }
  }));
  return refused && !stake.size ? { ok: false, refused: true } : { ok: held.size >= needed, held: held.size };
}
