// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A BAD NODE NEVER TAKES MORE THAN ITS BOND (kanban #4895, spec ruling 14792). The seed, the main balance and the wallet connection stay with
// the login page's origin (its wallet frame); the node's page only ever holds a POCKET - one entry's stake and that round's fees, funded just
// before the entry, handed back at once after it. Per node, the SUM of open pockets is held to the node's bond by the round's seats:
//
//   POCKET TICKET   { hoster (32), round (32), player (32), claim key (32), amount msat (u64P), expiry ms (u64P) = the round's entry close,
//                   issue ms (u64P) = the signing seats' time (spec ruling #5226 comment 15743: each seat refuses one more than 2 minutes off
//                   its clock; a claim counts only if issue <= T < expiry, T the slash's clamped offence time) }
//                   id = taggedHash("ARENA/v1/PocketTicket", hoster || round || player || claim key || amount u64P BE || expiry u64P BE
//                   || issue u64P BE)
//                   player: the entry's round key (the wallet frame's, kanban #4895 part 4); claim key: a key the login page makes for this
//                   pocket and keeps - it alone signs a claim on a SERVED_FOREIGN_FILE slash of the hoster (#4894, spec 14810 point 2).
//                   each seat of the round signs the id (BIP-340) only while the sum of the unexpired tickets it knows for that hoster - its
//                   own and the ones other census seats gossiped (spec ruling #5239 B), every round - plus this one is at most the hoster's
//                   bond (pocketTicketDecision); the wallet frame funds only against
//                   the signatures of a threshold of the round's seats (pocketTicketStands).
//   POCKET SCOPE    what the node page's session key may ask the wallet frame for: { session key (32), ticket id (32), most msat (u64P), expiry ms
//                   (u64P) }, signed by the player's identity key over taggedHash("ARENA/v1/PocketScope", ...).
//
// A pocket is bearer e-cash once handed over; the real bound is the ticket's amount and the per-hoster sum. Free rounds need neither.
// VERSION (kanban #4895, owner 2026-12-16): a rule of protocol 42 (constants.js POCKET_VERSION = HELD_FIXES_VERSION) - a seat signs a ticket only for a round of 42+.
import { taggedHash, toHex, fromHex } from './hash.js';
import { receiptsNeeded } from './threshold.js';
import { POCKET_VERSION, runsPocketRule } from './constants.js';
import { FIELD, scalarFrom32 } from './shares.js';

export const POCKET_TICKET_TAG = 'ARENA/v1/PocketTicket';
export const POCKET_SCOPE_TAG = 'ARENA/v1/PocketScope';
/** The federation's own fees on the locks (per input and output) and whole notes: what a pocket may hold beyond the stake - 2 % and 20 sat. */
export const POCKET_FEE_ALLOWANCE_BPS = 200n;
export const POCKET_FEE_ALLOWANCE_FLOOR_MSAT = 20000n;
/** The words a seat answers when a hoster's pockets have reached its bond (ruling 14792 tests: "this host is full, choose another"). */
export const POCKET_HOST_FULL = 'this host is full, choose another';
/** A pocket entry's hoster only needs a bond (owner decision 2026-12-17 on spec ruling #5227 point 1: "Er muss nur eine Bond haben."). */
export const POCKET_HOSTER_NO_BOND = 'the hoster holds no bond: a pocket entry is hosted by a bonded node';

const is32P = (b) => b instanceof Uint8Array && b.length === 32;
const b32 = (k, what) => {
  const b = typeof k === 'string' ? (/^[0-9a-f]{64}$/i.test(k) ? fromHex(k.toLowerCase()) : null) : k;
  if (!is32P(b)) throw new Error(`a pocket names a 32-byte ${what}`);
  return b;
};
const u64P = (v, what) => {
  const n = BigInt(v);
  if (n < 0n || n > 0xffffffffffffffffn) throw new Error(`a pocket's ${what} is a u64P`);
  return n;
};

/**
 * THE MOST ONE ENTRY'S POCKET MAY HOLD (ruling 14792 point 1: "the stake plus that round's fees"): the stake (the node fee and a donation are
 * paid out of it: stake lock + fee lock + donation = stake) and the federation's fees on those payments, bounded by POCKET_FEE_ALLOWANCE.
 * 0 for a free round. `contract` a decoded round contract (stakeMsat).
 */
export function pocketCapMsat(contract) {
  const stake = BigInt((contract && contract.stakeMsat) || 0n);
  if (stake <= 0n) return 0n;
  const pct = (stake * POCKET_FEE_ALLOWANCE_BPS + 9999n) / 10000n;
  return stake + (pct > POCKET_FEE_ALLOWANCE_FLOOR_MSAT ? pct : POCKET_FEE_ALLOWANCE_FLOOR_MSAT);
}

/**
 * What the player's page funds for one entry: THE ROUND'S AMOUNT, its stake and fees (spec ruling #5227 point 2: one ticket per round key, its
 * amount fixed by the round, so a retry is the same ticket). The page's own need must fit in it; the player's own limit must hold the whole
 * amount. What the entry does not use goes back to the main wallet with the rest of the pocket.
 */
export function pocketAmountFor(contract, { needMsat, playerMostMsat = null } = {}) {
  const cap = pocketCapMsat(contract), need = BigInt(needMsat ?? 0n);
  if (cap <= 0n) return { ok: false, why: 'a free round needs no pocket' };
  if (need <= 0n) return { ok: false, why: 'an entry funds a pocket of more than nothing' };
  if (need > cap) return { ok: false, why: `this entry asks ${need} msat, more than its stake and fees (${cap} msat)` };
  if (playerMostMsat !== null && cap > BigInt(playerMostMsat)) return { ok: false, why: `this entry's pocket is ${cap} msat, more than your own limit (${BigInt(playerMostMsat)} msat)` };
  return { ok: true, amountMsat: cap };
}

/**
 * A TICKET SIGNS ITS ISSUE TIME (spec ruling #5226 comment 15743, kanban #5247, protocol 42): the player's frame names the time it asks at and
 * each seat signs only an issue time within POCKET_ISSUE_SKEW_MS of its own clock, so every seat of a threshold vouches for it. A claim on a
 * slash counts the ticket only if it was issued by the offence time and had not expired then (served-file.js slashClaimStands).
 */
export const POCKET_ISSUE_SKEW_MS = 2 * 60 * 1000;
/** The ticket's bytes and id. An absent issue time is 0 - a time no seat signs. */
export function pocketTicketBytes({ hoster, round, player, claimKey, amountMsat, expiryMs, issuedMs = 0n }) {
  const m = new Uint8Array(32 * 4 + 24), v = new DataView(m.buffer);
  m.set(b32(hoster, 'hoster'), 0); m.set(b32(round, 'round'), 32); m.set(b32(player, 'player'), 64); m.set(b32(claimKey, 'claim key'), 96);
  v.setBigUint64(128, u64P(amountMsat, 'amount')); v.setBigUint64(136, u64P(expiryMs, 'expiry')); v.setBigUint64(144, u64P(issuedMs ?? 0n, 'issue time'));
  return m;
}
export const pocketTicketId = (t) => taggedHash(POCKET_TICKET_TAG, pocketTicketBytes(t));

/** A ticket as JSON (hex and decimal strings) and back. */
export const pocketTicketToJson = (t) => ({ hoster: toHex(b32(t.hoster, 'hoster')), round: toHex(b32(t.round, 'round')), player: toHex(b32(t.player, 'player')), claimKey: toHex(b32(t.claimKey, 'claim key')),
  amountMsat: String(u64P(t.amountMsat, 'amount')), expiryMs: String(u64P(t.expiryMs, 'expiry')), issuedMs: String(u64P(t.issuedMs ?? 0n, 'issue time')) });
export function pocketTicketFromJson(j) {
  if (!j || typeof j !== 'object') throw new Error('a pocket ticket is { hoster, round, player, claimKey, amountMsat, expiryMs }');
  const issued = j.issuedMs === undefined || j.issuedMs === null ? '0' : String(j.issuedMs);
  if (!/^\d{1,20}$/.test(String(j.amountMsat)) || !/^\d{1,20}$/.test(String(j.expiryMs)) || !/^\d{1,20}$/.test(issued)) throw new Error('a pocket ticket\'s amount, expiry and issue time are decimal strings');
  const t = { hoster: b32(String(j.hoster || ''), 'hoster'), round: b32(String(j.round || ''), 'round'), player: b32(String(j.player || ''), 'player'), claimKey: b32(String(j.claimKey || ''), 'claim key'),
    amountMsat: u64P(j.amountMsat, 'amount'), expiryMs: u64P(j.expiryMs, 'expiry'), issuedMs: u64P(issued, 'issue time') };
  return t;
}

/**
 * A SEAT'S DECISION (ruling 14792 point 2). `open` the unexpired tickets this seat knows for the same hoster ({ id hex, amountMsat }), in any
 * round - signed here or heard from other census seats (spec ruling #5239 B); the same ticket asked again (same id) is not counted twice; `bondMsat` the hoster's bond as the round's census counts it (the whole
 * bond a #4894 slash takes). { ok, why, openMsat }.
 */
export function pocketTicketDecision({ ticket, contract, hosterBondMsat, open = [], nowMs, samePlayer = [], capacityEntries = null }) {
  const t = ticket, idHex = toHex(pocketTicketId(t));
  if (!contract) return { ok: false, why: 'this seat holds no such round' };
  if (!runsPocketRule(contract.protocolVersion)) return { ok: false, why: `pocket tickets are a rule of protocol ${POCKET_VERSION}; that round runs ${contract.protocolVersion}` };
  if (BigInt(contract.stakeMsat || 0n) <= 0n) return { ok: false, why: 'a free round needs no pocket ticket' };
  if (BigInt(t.expiryMs) !== BigInt(contract.entryCloseMs)) return { ok: false, why: 'a pocket ticket expires at its round\'s entry close' };
  if (!(BigInt(nowMs) < BigInt(contract.entryCloseMs))) return { ok: false, why: 'that round\'s entry is closed' };
  // THE RANGE OF A TICKET'S NUMBERS (kanban #7399): the round's creator chooses them as u64; a seat signs what it keeps exactly
  if (BigInt(contract.entryCloseMs) > POCKET_NUMBER_MOST || pocketCapMsat(contract) > POCKET_NUMBER_MOST)
    return { ok: false, why: `a pocket ticket's expiry and amount are at most ${POCKET_NUMBER_MOST}` };
  // THE ISSUE TIME IS THE SIGNING SEATS' TIME (#5226 comment 15743): within 2 minutes of this seat's clock - except the very ticket this seat
  // signed already (a retry, a reload: the same id is the same signature, no new claim)
  const issued = BigInt(t.issuedMs ?? 0n), skew = issued > BigInt(nowMs) ? issued - BigInt(nowMs) : BigInt(nowMs) - issued;
  if (!samePlayer.some((o) => o.id === idHex) && skew > BigInt(POCKET_ISSUE_SKEW_MS))
    return { ok: false, issueOff: true, why: `a pocket ticket's issue time is the signing seats' time: ${issued} is more than ${POCKET_ISSUE_SKEW_MS / 60000} minutes off this seat's clock` };
  if (issued > BigInt(t.expiryMs)) return { ok: false, why: 'a pocket ticket is issued before it expires' };
  // THE AMOUNT IS THE ROUND'S (#5227 point 2): stake and fees, so a retry is the same ticket and nothing is replaced
  const cap = pocketCapMsat(contract);
  if (BigInt(t.amountMsat) !== cap) return { ok: false, why: `a pocket ticket of that round holds its stake and fees: ${cap} msat` };
  // ONE TICKET PER (round, player round key) (#5227 point 2): the same id again is the same ticket; another one is refused - with the ticket this
  // seat signed (`held`), so the frame can ask again with it (its issue time is the one the seats signed, kanban #5247)
  for (const o of samePlayer) if (o.id !== idHex) return { ok: false, held: o.ticket || null, why: 'that round key holds a pocket ticket of this round already: one per entry' };
  // THE HOSTER ONLY NEEDS A BOND (OWNER DECISION 2026-12-17 on spec ruling #5227 point 1, for good - mainnet too: "Er muss nur eine Bond
  // haben."): any node with a valid, bonded advert may host a pocket entry - no committee check, no other membership check; that bond (as the
  // round's census reads it) is what the round's seats count its open tickets against (#4895 rule 2)
  const bond = BigInt(hosterBondMsat || 0n);
  if (bond <= 0n) return { ok: false, noBond: true, why: POCKET_HOSTER_NO_BOND };
  // A ROUND NEEDS NO MORE THAN IT CAN SEAT (#5227 point 3, the word "whole" of spec comment 15744, kanban #5247): the hoster's open tickets of
  // this round stay within the round's WHOLE entry capacity x the amount - fixed by the round contract, the same at every seat; a ticket of a
  // player who entered already is one of those places, so nobody is counted twice
  if (capacityEntries !== null) {
    const ridHex = toHex(t.round);
    let roundMsat = 0n;
    for (const o of open) if (o.id !== idHex && o.round === ridHex) roundMsat += BigInt(o.amountMsat);
    const most = BigInt(Math.max(0, Number(capacityEntries))) * cap;
    if (roundMsat + cap > most) return { ok: false, full: true, why: `${POCKET_HOST_FULL} (this round's open pockets at that host ${roundMsat} msat + ${cap} msat > what its ${Number(capacityEntries)} places need, ${most} msat)` };
  }
  let openMsat = 0n;
  for (const o of open) if (o.id !== idHex) openMsat += BigInt(o.amountMsat);
  if (openMsat + BigInt(t.amountMsat) > bond) return { ok: false, full: true, why: `${POCKET_HOST_FULL} (open pockets ${openMsat} msat + ${BigInt(t.amountMsat)} msat > its bond ${bond} msat)`, openMsat };
  return { ok: true, why: null, openMsat };
}

/**
 * ONE GLOBAL CAP (spec ruling #5239 B, protocol 42): a seat counts every pocket ticket it learns of for a hoster - the ones it signed and the ones
 * other census seats gossip (POST /pocket-ticket-heard { ticket, seat, sig }: each seat that signs a ticket tells every census seat once) - so
 * a hoster's tickets in the rounds of many committees together stay within its one bond. A heard ticket counts once POCKET_HEARD_SEATS distinct
 * census seats other than the hoster signed it: one seat alone cannot fill a host with tickets nobody else signed. What two committees sign in
 * the same moment, before either has heard the other, can still overshoot the bond: that overshoot is the one case where claims exceed the escrow,
 * and the slash pays it pro rata at the window's end (served-file.js 'in-order').
 */
export const POCKET_HEARD_SEATS = 2;
/** The largest expiry or amount of a ticket a seat keeps: 2^53 - 1, the last whole number read back exactly (kanban #7399). */
export const POCKET_NUMBER_MOST = BigInt(Number.MAX_SAFE_INTEGER);
/** A ticket runs to its round's entry close; a heard ticket that runs longer than this is refused, so the heard rows stay bounded. */
export const POCKET_HEARD_MOST_MS = 7 * 24 * 3600 * 1000;
/** The running heard rows one census seat may open at another (review of #5227 finding 4, kanban #5247): the table stays bounded per seat. */
export const POCKET_HEARD_PER_SEAT = 20000;
/**
 * A GOSSIPED TICKET JUDGED: `msg` { ticket (JSON), seat (hex), sig (hex, the seat over the ticket id) }; `isCensusKey(hex)` the census this seat
 * reads. { ok, status, why, ticket, id, seat }.
 */
export function pocketHeardStands(msg, { nowMs, isCensusKey, verify, contract = null, contractRoundId = null }) {
  let t; try { t = pocketTicketFromJson(msg && msg.ticket); } catch (e) { return { ok: false, status: 400, why: `{ ticket, seat, sig, contract }: ${e.message}` }; }
  const seat = String((msg && msg.seat) || '').toLowerCase(), sig = String((msg && msg.sig) || '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(seat) || !/^[0-9a-f]{128}$/.test(sig)) return { ok: false, status: 400, why: '{ ticket, seat: 64 hex, sig: 128 hex, contract }' };
  if (seat === toHex(t.hoster)) return { ok: false, status: 409, why: 'the hoster\'s own signature counts for nothing' };
  let census = false; try { census = isCensusKey(seat) === true; } catch { census = false; }
  if (!census) return { ok: false, status: 409, why: 'that seat is not in the census this seat reads' };
  // THE TICKET OF A REAL ROUND, SIGNED BY ONE OF ITS SEATS, AT ITS AMOUNT AND EXPIRY (review of #5227 finding 4, kanban #5247): the gossip carries the
  // round contract (decoded by the caller, `contractRoundId` its id); a made-up ticket of no round, of any amount, blocks no hoster
  if (!contract || !(contractRoundId instanceof Uint8Array) || toHex(contractRoundId) !== toHex(t.round)) return { ok: false, status: 409, why: 'a heard pocket ticket comes with its round\'s contract' };
  if (!runsPocketRule(contract.protocolVersion)) return { ok: false, status: 409, why: `pocket tickets are a rule of protocol ${POCKET_VERSION}; that round runs ${contract.protocolVersion}` };
  if (!(contract.nodes || []).some((k) => toHex(k) === seat)) return { ok: false, status: 409, why: 'that seat does not sit on the ticket\'s round' };
  if (BigInt(t.amountMsat) !== pocketCapMsat(contract)) return { ok: false, status: 409, why: 'a pocket ticket holds its round\'s stake and fees, no other amount' };
  if (BigInt(t.expiryMs) !== BigInt(contract.entryCloseMs)) return { ok: false, status: 409, why: 'a pocket ticket expires at its round\'s entry close' };
  const id = pocketTicketId(t);
  let good = false; try { good = verify(fromHex(sig), id, fromHex(seat)) === true; } catch { good = false; }
  if (!good) return { ok: false, status: 409, why: 'the signature is not that seat\'s over the ticket id' };
  if (!(BigInt(t.expiryMs) > BigInt(nowMs))) return { ok: false, status: 409, why: 'that ticket has expired' };
  if (BigInt(t.expiryMs) > BigInt(nowMs) + BigInt(POCKET_HEARD_MOST_MS)) return { ok: false, status: 409, why: 'a pocket ticket runs to its round\'s entry close, not this long' };
  if (!(BigInt(t.amountMsat) > 0n)) return { ok: false, status: 409, why: 'a pocket ticket holds more than nothing' };
  if (BigInt(t.amountMsat) > POCKET_NUMBER_MOST) return { ok: false, status: 409, why: `a pocket ticket's amount is at most ${POCKET_NUMBER_MOST} msat` };   // kanban #7399
  return { ok: true, status: 200, why: null, ticket: t, id, seat };
}

/** The seats a round's ticket needs, of a seat list the caller wrote or checked ITSELF (a seat's stored round, where fewer may sit than its slots): its
 *  threshold (2 of 2, 5 of 7), else a majority. Never of a contract a page hands in (pocketNeedOf, kanban #6157). */
export function pocketThreshold(contract) {
  const n = Array.isArray(contract && contract.nodes) ? new Set(contract.nodes.map((k) => toHex(k))).size : 0;
  if (!n) return 0;
  try { return receiptsNeeded(n); } catch { return Math.floor(n / 2) + 1; }
}

/** The order numbers an entry with a pocket may have in one round, 0 to 255: those a claim after a slash looks for (kanban #6205). */
export const POCKET_ORDERS = 256;
/** The slots a paid round has (the genesis' 7, §5A.7; the test networks' paid rounds too): a pocket is funded for no smaller committee. */
export const POCKET_SLOTS = 7;
/** The seats that must sign before a wallet frame funds a pocket: of the round's slots, never of the `nodes` a page wrote in (kanban #6157). Throws. */
export function pocketNeedOf(contract) {
  const g = Number(contract && contract.gameVerifySlots), s = Number(contract && contract.settlementSlots);
  if (g !== POCKET_SLOTS || s !== POCKET_SLOTS) throw new Error(`that round has ${g}/${s} seats, a paid round has ${POCKET_SLOTS}: no pocket is funded for it`);
  return receiptsNeeded(s);
}

/**
 * DOES A TICKET STAND (the wallet frame, before it funds): `sigs` [{ seat hex, sig hex }]; only seats of `seats` (the round's committee as the
 * frame checked it, 32-byte keys or hex) count, each once, and the hoster's own signature never; at least `need` must verify.
 */
export function pocketTicketStands(ticket, sigs, { seats, need, verify }) {
  const id = pocketTicketId(ticket), hoster = toHex(b32(ticket.hoster, 'hoster'));
  const allowed = new Set((seats || []).map((k) => (typeof k === 'string' ? k.toLowerCase() : toHex(k))));
  const good = new Set();
  for (const s of Array.isArray(sigs) ? sigs : []) {
    const seat = String((s && s.seat) || '').toLowerCase();
    if (!allowed.has(seat) || seat === hoster || good.has(seat) || !/^[0-9a-f]{128}$/.test(String(s.sig || ''))) continue;
    let ok = false; try { ok = verify(fromHex(String(s.sig)), id, fromHex(seat)) === true; } catch { ok = false; }
    if (ok) good.add(seat);
  }
  if (!(need > 0)) return { ok: false, why: 'that round names no seats to sign its pocket ticket', seats: [...good] };
  return good.size >= need ? { ok: true, id, seats: [...good], why: null }
    : { ok: false, id, seats: [...good], why: `the pocket ticket is signed by ${good.size} of the round's seats, ${need} are needed` };
}

/**
 * WHAT A PLAYER LOCKED IN A ROUND (spec ruling 19517 on kanban #6149): "player P locked X msat in round R" on this network, signed by the seats that
 * sign the round's pocket tickets, each only for locks it verified with the federation itself and only after the round's entry close. X = 0 is a
 * statement too. A claim on a slashed hoster pays the ticket less X; of two statements for one (P, R) the larger X counts.
 */
export const POCKET_LOCKED_TAG = 'ARENA/v1/PocketLocked';
export function pocketLockedDigest({ networkId, round, player, amountMsat }) {
  const m = new Uint8Array(32 * 3 + 8);
  m.set(b32(networkId, 'network'), 0); m.set(b32(round, 'round'), 32); m.set(b32(player, 'player'), 64);
  new DataView(m.buffer).setBigUint64(96, u64P(amountMsat, 'locked amount'));
  return taggedHash(POCKET_LOCKED_TAG, m);
}
/**
 * THE LOCK A SEAT SHOWS BESIDE ITS WORD, signed by that seat over the word and the lock's own bytes: its word alone is public, and anybody could
 * show it again with a made-up lock. `lock` { entry, playerSig, stake, fee } as it travels.
 */
export const POCKET_LOCK_SHOWN_TAG = 'ARENA/v1/PocketLockShown';
export function pocketLockShownDigest({ networkId, round, player, amountMsat, lock }) {
  const word = pocketLockedDigest({ networkId, round, player, amountMsat }), shown = new TextEncoder().encode(JSON.stringify([lock.entry, lock.playerSig, lock.stake, lock.fee]));
  const m = new Uint8Array(32 + shown.length);
  m.set(word, 0); m.set(shown, 32);
  return taggedHash(POCKET_LOCK_SHOWN_TAG, m);
}
/**
 * A SEAT'S OWN ASK FOR SUCH A SIGNATURE: signed with its node key, for the seat it asks (`to`), at its clock, so that seat counts it against the asking
 * seat and not against the address it came from.
 */
export const POCKET_LOCKED_ASK_TAG = 'ARENA/v1/PocketLockedAsk';
export function pocketLockedAskDigest({ to, round, player, atMs }) {
  const m = new Uint8Array(32 * 3 + 8);
  m.set(b32(to, 'asked seat'), 0); m.set(b32(round, 'round'), 32); m.set(b32(player, 'player'), 64);
  new DataView(m.buffer).setBigUint64(96, u64P(atMs, 'ask time'));
  return taggedHash(POCKET_LOCKED_ASK_TAG, m);
}
/**
 * DOES A STATEMENT STAND: `locked` { amountMsat (decimal string), sigs: [{ seat hex, sig hex }] } for (network, round, player) under the seats and the
 * threshold of the ticket (as pocketTicketStands). One signature a seat is read, and no more than `need` are kept. { ok, amountMsat (string), sigs }.
 */
export function pocketLockedStands(locked, { networkId, round, player, hoster, seats, need, verify }) {
  const amountMsat = String(locked?.amountMsat ?? '');
  if (!/^(0|[1-9]\d{0,18})$/.test(amountMsat)) return { ok: false, why: 'a statement of what was locked names its amount as a decimal string' };
  const id = pocketLockedDigest({ networkId, round, player, amountMsat }), not = toHex(b32(hoster, 'hoster'));
  const left = new Set((seats || []).map((k) => (typeof k === 'string' ? k.toLowerCase() : toHex(k)))), sigs = [];
  left.delete(not);
  for (const s of Array.isArray(locked.sigs) ? locked.sigs : []) {
    if (sigs.length === need) break;
    const seat = String(s?.seat || '').toLowerCase(), sig = String(s?.sig || '').toLowerCase();
    if (!left.delete(seat) || !/^[0-9a-f]{128}$/.test(sig)) continue;
    let good = false; try { good = verify(fromHex(sig), id, fromHex(seat)) === true; } catch { good = false; }
    if (good) sigs.push({ seat, sig });
  }
  return need > 0 && sigs.length >= need ? { ok: true, amountMsat, sigs, why: null }
    : { ok: false, why: `what was locked is signed by ${sigs.length} of the round's seats, ${need} are needed` };
}

/** THE SESSION KEY'S SCOPE (ruling 14792 point 3), signed by the player's identity key. `origin` (kanban #5086 ruling: the hoster origin the
 *  frame takes asks from, scheme://host[:port]) is signed too when the scope names one: a length byte and its UTF-8 after the four fields. */
export function pocketScopeDigest({ session, ticketId, mostMsat, expiryMs, origin = null }) {
  const o = origin == null ? null : new TextEncoder().encode(String(origin));
  if (o && (o.length < 1 || o.length > 255)) throw new Error('a scope\'s origin is 1 to 255 bytes');
  const m = new Uint8Array(64 + 16 + (o ? 1 + o.length : 0)), v = new DataView(m.buffer);
  m.set(b32(session, 'session key'), 0); m.set(b32(ticketId, 'ticket id'), 32);
  v.setBigUint64(64, u64P(mostMsat, 'most')); v.setBigUint64(72, u64P(expiryMs, 'expiry'));
  if (o) { m[80] = o.length; m.set(o, 81); }
  return taggedHash(POCKET_SCOPE_TAG, m);
}
export function pocketScopeStands(scope, { player, verify, nowMs }) {
  let ok = false;
  try { ok = verify(fromHex(String(scope.sig)), pocketScopeDigest(scope), b32(player, 'player')) === true; } catch { ok = false; }
  if (!ok) return { ok: false, why: 'the scope is not signed by this player' };
  if (!(BigInt(nowMs) < BigInt(scope.expiryMs))) return { ok: false, why: 'the scope has expired' };
  return { ok: true, why: null };
}

/**
 * THE BALANCE THE PLAYER SEES (owner 2026-12-14, coordinator on #4895): always the whole - the main wallet the login page's frame holds and
 * every open pocket - with what is in play this round on its own line. `pockets` [{ round hex, amountMsat, state }]: 'funded' counts as in
 * play; 'returned' and 'spent' count nothing (spent went into the round's lock, which pays back to the main wallet).
 */
export function wholeBalance({ mainMsat, pockets = [] }) {
  const main = BigInt(mainMsat || 0n);
  let inPlay = 0n; const rounds = [];
  for (const p of pockets) if (p && p.state === 'funded') { inPlay += BigInt(p.amountMsat); rounds.push(String(p.round)); }
  return { mainMsat: main, pocketMsat: inPlay, totalMsat: main + inPlay, inPlayRounds: rounds,
    line: inPlay > 0n ? `${(inPlay / 1000n).toString()} sat in play this round` : null };
}


/**
 * THE CLAIM KEY OF A PLAYER'S POCKETS AT ONE HOSTER (kanban #4895 + #4894, spec 14810 point 2): one key per seed and hoster, made by the login
 * page's wallet frame and never handed to a node page - so the login page finds its tickets again by itself, also in another browser partition
 * or after the frame's storage is gone, by asking the seats for the tickets that name it (GET /pocket-tickets?claim=). A secret scalar (32 bytes).
 */
export const POCKET_CLAIM_KEY_TAG = 'ARENA/v1/PocketClaimKey';
export function pocketClaimSecret(seed, hoster) {
  const sd = b32(seed, 'seed'), h = b32(hoster, 'hoster');
  const msg = new Uint8Array(65); msg.set(sd, 0); msg.set(h, 32);
  for (let c = 0; c < 256; c++) {
    msg[64] = c;
    const secret = taggedHash(POCKET_CLAIM_KEY_TAG, msg);
    const v = scalarFrom32(secret);
    if (v > 0n && v < FIELD) return secret;
  }
  throw new Error('no scalar of the group in 256 tries, which should not happen');
}
/**
 * THE SESSION KEY OF A HOSTED ROUND IN POCKET MODE (kanban #6120): the lobby's own seed ends with its tab, and with it the key that opens a hidden
 * move - so the wallet frame makes the key from the player's seed, the same after the tab is closed. Bound to the node whose page asks (`hoster`)
 * and under a tag of its own: one node's page cannot get the key of a round entered through another node, nor an ordinary lobby's (handoff.js
 * handoffSessionSecret). It signs one entry's play frames, no money; the seed cannot be read back from it. 32 secret bytes (an Ed25519 seed).
 */
export const POCKET_SESSION_KEY_TAG = 'ARENA/v1/PocketHostedSession';
export function pocketSessionSecret(seed, hoster, roundId, index = 0, draw = 0) {
  const msg = new Uint8Array(104), at = new DataView(msg.buffer);
  msg.set(b32(seed, 'seed'), 0); msg.set(b32(hoster, 'hoster'), 32); msg.set(b32(roundId, 'round id'), 64); at.setUint32(96, index, false); at.setUint32(100, draw, false);
  return taggedHash(POCKET_SESSION_KEY_TAG, msg);
}
/**
 * WHERE A CLAIM IS PAID (the slash's fallback or escrow pays an on-chain output): a P2TR output of a key the seed alone makes, one per seed -
 * `5120 || x(key)`. The login page spends it with the same seed (the key path, the key itself as the output key).
 */
export const POCKET_PAYOUT_KEY_TAG = 'ARENA/v1/PocketPayoutKey';
export function pocketPayoutSecret(seed) {
  const sd = b32(seed, 'seed'), msg = new Uint8Array(33); msg.set(sd, 0);
  for (let c = 0; c < 256; c++) {
    msg[32] = c;
    const secret = taggedHash(POCKET_PAYOUT_KEY_TAG, msg);
    const v = scalarFrom32(secret);
    if (v > 0n && v < FIELD) return secret;
  }
  throw new Error('no scalar of the group in 256 tries, which should not happen');
}
export const pocketPayoutScript = (xOnlyKey) => { const k = b32(xOnlyKey, 'payout key'); const s = new Uint8Array(34); s[0] = 0x51; s[1] = 0x20; s.set(k, 2); return s; };
