// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHO THIS TAB IS IN THE LOBBY (M3.3-34): a key the page generated, a name
// made from that key, and the name the player chose instead, if they did.
//
// THE KEY COMES FROM THE TAB'S SEED - the seed every round's player key is
// derived from (§24, F2) - under its own tag (`identitySecretFor`), so it is
// never a round's key, and the seed backup the page already shows is the backup
// of this key too. The private half never leaves this module: the page is
// handed the public key and its fingerprint. Two tabs are two players, as they
// always were, because the seed is kept per tab.
//
// THE NAME DECIDES NOTHING. It is in no entry, no mark and no result; nothing a
// node replays reads it. The generated name is a function of the public key, so
// one key always shows one name, and a custom name is kept in the tab beside
// the seed - cleared, the generated one comes back.
//
// AND THE OTHER PLAYERS OF A ROUND ARE SHOWN IT: once joined, the tab hands the
// round's signer nodes one record - this round, the round key it is joined under, its
// identity key, the name it chose (empty for none) - signed with that round key
// (lobby-name.js). The other pages check each record before they draw its name,
// so a signer node can leave a name out but cannot write one, and nobody is shown a
// key in place of a name: no record, no name, only a count.
import { tabSeed, playerFor } from './join.js';
import { identitySecretFor } from '../../arena-protocol/src/player-key.js';
import { matchProofId, presenceId } from '../../arena-protocol/src/match.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { encodeLobbyName, decodeLobbyName, lobbyNameId, lobbyNameIsValid, LOBBY_NAME_MAX } from '../../arena-protocol/src/lobby-name.js';
import { displayNameFromKey } from '../../arena-protocol/src/display-name.js';
import { signEvent } from './nwc.js';
import { refundKeyOf } from '../../arena-protocol/src/stake-lock.js';
import { encodeReferralName, referralNameId } from '../../arena-protocol/src/referral-name.js';
import { readJsonUpTo } from './item-buy.js';
import { peerAnswer, peerRows } from '../../arena-protocol/src/peer-answer.js';
// kanban #2802 (audit r21 client-2): one seat's GET /donations and /names answers are read up to a bound, not whole
export const DONATIONS_BYTES_MAX = 4 * 1024 * 1024, NAMES_BYTES_MAX = 1024 * 1024;

/** Where a tab keeps the name its player chose. */
export const CUSTOM_NAME_KEY = 'arena.player.name';

/** The longest name a player may choose, in characters - the signer nodes' rule too. */
export const PLAYER_NAME_MAX = LOBBY_NAME_MAX;

/**
 * THE NAME MADE FROM A PLAYER'S IDENTITY KEY: §0.12's one default,
 * adjective-animal-NNNN from display-name.js - the only wordlist that names a
 * player (ruled 2026-09-12: a second list here named one player twice). Made
 * from the tab's stable identity key, never a round key, so one player shows
 * one generated name in the lobby, on the board and in every round.
 */
export const generatedName = (identityPubkey) => displayNameFromKey(identityPubkey);

/** 64 bits of the identity key, grouped, for a player to recognise it by. */
export const identityFingerprint = (pubkey) => toHex(pubkey.subarray(0, 8)).match(/.{4}/g).join('-');

/**
 * WHETHER A CHOSEN NAME STANDS, and the name as it is kept: the protocol's
 * rule (lobby-name.js), so a signer node keeps exactly the names a page lets through.
 */
export const playerNameIsValid = lobbyNameIsValid;

/**
 * THE PLAYER'S OWN NAME, OVER THE GENERATED ONE - or, blank, back to the
 * generated one. A name that does not stand is refused and nothing is kept.
 */
export function setPlayerName(text, { storage } = {}) {
  if (!storage) throw new Error('a name is kept in the tab, and no storage was given');
  if (String(text == null ? '' : text).trim() === '') { storage.removeItem(CUSTOM_NAME_KEY); return { ok: true, custom: false }; }
  const checked = playerNameIsValid(text);
  if (!checked.ok) return checked;
  storage.setItem(CUSTOM_NAME_KEY, checked.name);
  return { ok: true, custom: true, name: checked.name };
}

/**
 * WHO THIS TAB IS: the identity key's public half and fingerprint, the
 * generated name, and the name shown - the player's own if they chose one.
 * The curve is injected, as everywhere in this bundle.
 */
export function tabIdentity({ storage, random, curve } = {}) {
  if (!curve || typeof curve.pointX !== 'function') throw new Error('an identity is a key on a curve, and none was injected');
  const seed = tabSeed({ storage, random });
  const pubkey = curve.pointX(identitySecretFor(seed));
  const generated = generatedName(pubkey);
  const kept = storage ? storage.getItem(CUSTOM_NAME_KEY) : null;
  const chosen = kept ? playerNameIsValid(kept) : null;
  const custom = !!(chosen && chosen.ok);
  return { pubkey, pubkeyHex: toHex(pubkey), fingerprint: identityFingerprint(pubkey), generated,
    name: custom ? chosen.name : generated, custom };
}

/**
 * A NOSTR EVENT SIGNED BY THIS TAB'S IDENTITY KEY: a zap request to another player, or the profile
 * (kind 0) that says where this player takes zaps. The key the season board and the badges name signs it, and its private
 * half still never leaves this module: the page hands a template `{ kind, tags, content }` and gets the signed event.
 */
export async function identitySignEvent(template, { storage, random, curve, now } = {}) {
  if (!curve || typeof curve.signSchnorr !== 'function') throw new Error('an event is signed with the identity key, and no signer was injected');
  const secret = identitySecretFor(tabSeed({ storage, random }));
  return signEvent({ kind: template.kind, tags: template.tags || [], content: String(template.content || ''), secret, curve, now });
}

/**
 * THE NAME THIS TAB HANDS THE SIGNER NODES OF A ROUND IT IS JOINED IN: the round, the
 * round key it is joined under, its identity key, the name the player chose -
 * empty for none, and the others are then shown the generated one - and now,
 * signed with that round key. The others are shown what this tab shows itself.
 */
// `order`: an order's own round key is the order-th the seed makes for the round (playerFor) - each order of a market is
// named under its own key, so the season counts every order under the player's identity
export function nameRecordFor(round, { storage, random, curve, nowMs = Date.now(), order = 0 } = {}) {
  if (!curve || typeof curve.signSchnorr !== 'function') throw new Error('a name is signed with the round key, and no signer was injected');
  const me = tabIdentity({ storage, random, curve });
  const seed = tabSeed({ storage, random });
  const player = playerFor(round, { seed, curve, order });
  const record = { roundId: player.roundId, playerPubkey: player.pubkey, identityPubkey: me.pubkey,
    name: me.custom ? me.name : '', atMs: BigInt(Math.floor(nowMs)) };
  // AND THE IDENTITY'S OWN CONSENT (kanban #1278, RULED #1276): the identity key over (round id, round key) - matchProofId with the round key in place of
  // the entry id. A round books to an identity on the season only with it; a record alone (signed by the round key) no longer books a round to anyone
  const identitySig = toHex(curve.signSchnorr(matchProofId({ roundId: player.roundId, entryId: player.pubkey, identityKey: me.pubkey }), identitySecretFor(seed)));
  return { record: toHex(encodeLobbyName(record)), sig: toHex(curve.signSchnorr(lobbyNameId(record), player.secret)), identitySig };
}

/** The signed record, handed to every signer node (POST /name); what each answered. */
export async function postName(signed, nodes, { fetcher = fetch } = {}) {
  const said = [];
  for (const node of [...new Set(nodes || [])]) {
    try {
      const r = await fetcher(`${String(node).replace(/\/+$/, '')}/name`, { method: 'POST', body: JSON.stringify(signed) });
      said.push({ node, status: r.status });
    } catch (e) { said.push({ node, status: 0, why: e.message }); }
  }
  return said;
}

/** The name a checked record shows: the one its player chose, or the one made from its identity key. */
export const shownNameOf = (record) => record.name || generatedName(record.identityPubkey);

/**
 * ONE ROUND'S PLAYERS BY NAME, CHECKED: each record decodes, is for THIS round,
 * and verifies under the player key it names; a player's newest record wins.
 * Anything else is dropped, never shown. `verify` is BIP-340, injected.
 * @returns {{ player: string, name: string, chosen: boolean }[]} by player key
 */
// THE SIGNATURE CHECKS ONE ROUND'S NAMES MAY COST, BOUNDED (kanban #1864, attacker audit r8): the lobby builds every row
// synchronously and re-reads every few seconds, and one seat's /rounds or /names answer was kept whole - 50,000 forged
// records for this round were 50,000 BIP-340 checks on the main thread each paint (a forgery is dropped only after its
// check). A round holds at most MAX_PLAYERS_PER_ROUND (64) players: a seat's list is cut to NAMES_PER_SEAT before it is
// merged, the same record from several seats is checked once, a record no newer than the one kept for its player is not
// checked at all, and one round's render runs at most NAME_CHECKS_MAX checks whatever the seats hand it.
export const NAMES_PER_SEAT = 128;
export const NAME_CHECKS_MAX = 512;

// A READ'S SHARE (kanban #2259, #2276): `budget`, when given, is { left } shared by every round of one lobby read - each check
// spends one, and none is run once it is spent - so the rounds one seat makes up cannot add NAME_CHECKS_MAX each per paint;
// with { perSeat: Map, share } too, each seat (an item's `by`) runs at most `share` of them (kanban #2342)
export function checkedNames(items, roundIdHex, verify, budget = null) {
  const newest = new Map();
  const seen = new Set();
  let checks = 0;
  for (const x of Array.isArray(items) ? items : []) {
    let record;
    try {
      const same = `${String(x && x.record)}|${String(x && x.sig)}`;
      if (seen.has(same)) continue;
      record = decodeLobbyName(fromHex(String(x && x.record)));
      if (toHex(record.roundId) !== String(roundIdHex).toLowerCase()) { seen.add(same); continue; }
      const had = newest.get(toHex(record.playerPubkey));
      if (had && record.atMs <= had.atMs) { seen.add(same); continue; }
      if (checks >= NAME_CHECKS_MAX) break;
      if (budget && !(budget.left > 0)) break;
      // A SEAT'S SHARE (kanban #2342): with `budget.perSeat` and `budget.share`, a name is charged to the seat that supplied it (`x.by`);
      // once that seat's share is spent its names are passed over unchecked - and not marked seen, so the same record from another seat
      // is still checked on that seat's share
      const by = budget && budget.perSeat && x && x.by !== undefined ? String(x.by) : null;
      if (by !== null && (budget.perSeat.get(by) || 0) >= budget.share) continue;
      seen.add(same);
      checks++;
      if (budget) budget.left--;
      if (by !== null) budget.perSeat.set(by, (budget.perSeat.get(by) || 0) + 1);
      if (!verify(fromHex(String(x.sig)), lobbyNameId(record), record.playerPubkey)) continue;
    } catch { continue; }
    newest.set(toHex(record.playerPubkey), record);
  }
  return [...newest.entries()].sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([player, r]) => ({ player, name: shownNameOf(r), chosen: r.name !== '' }));
}

/**
 * The names a round's signer nodes keep (GET /names), checked as above. A signer node that
 * does not answer is one of several; when NONE answers that is an error, not
 * an empty round - a page that drew "nobody named" there would wipe the names
 * it had (measured: a busy page whose every ask timed out lost them).
 */
export async function namesOf({ roundId, nodes, fetcher = fetch, verify } = {}) {
  if (typeof verify !== 'function') throw new Error('names are checked against the players\' keys, and no verify was injected');
  const id = typeof roundId === 'string' ? roundId.toLowerCase() : toHex(roundId);
  const items = [];
  const refused = [];
  let answered = 0;
  for (const node of [...new Set(nodes || [])]) {
    try {
      const r = await fetcher(`${String(node).replace(/\/+$/, '')}/names?round=${id}`);
      if (!r.ok) { refused.push(`${node}: ${r.status}`); continue; }
      const body = await readJsonUpTo(r, NAMES_BYTES_MAX);
      answered++;
      if (body && Array.isArray(body.names)) items.push(...body.names.slice(0, NAMES_PER_SEAT));   // kanban #1864: one seat's share, bounded
    } catch (e) { refused.push(`${node}: ${e.name === 'TimeoutError' ? 'no answer in time' : e.message}`); }
  }
  if (!answered) throw new Error(`no seat answered for the names: ${refused.join('; ') || 'no seats named'}`);
  return checkedNames(items, id, verify);
}

/**
 * A BOARD'S ROWS WITH THE NAME TO DRAW BESIDE EACH - presentation only. The
 * board (leaderboard.js) is built from signed finals and carries no name; this
 * puts each row's checked display name (`checkedNames`: the custom name, or the
 * generated one from the identity key its record carries) beside it by the
 * row's player key. A row whose player published no record gets none - never a
 * name made from its round key, which would rename that player every round.
 */
export function boardNames(rows, names) {
  const byPlayer = new Map((Array.isArray(names) ? names : []).map((n) => [n.player, n.name]));
  return (Array.isArray(rows) ? rows : []).map((row) => ({ row,
    name: (row && row.playerPubkey instanceof Uint8Array && byPlayer.get(toHex(row.playerPubkey))) || null }));
}

/**
 * THIS TAB'S IDENTITY ON A HEAD-TO-HEAD ENTRY: its identity key and that key's signature over (round, entry,
 * key) - handed to the seats with the reveal, so the rounds this tab plays against the same opponent count one score.
 * Without it a round counts for itself alone.
 */
export function identityProofFor({ roundIdHex, entryIdHex, storage, random, curve } = {}) {
  if (!curve || typeof curve.signSchnorr !== 'function') throw new Error('an identity proof is signed with the identity key, and no signer was injected');
  const secret = identitySecretFor(tabSeed({ storage, random }));
  const key = curve.pointX(secret);
  const id = matchProofId({ roundId: fromHex(roundIdHex), entryId: fromHex(entryIdHex), identityKey: key });
  return { key: toHex(key), sig: toHex(curve.signSchnorr(id, secret)) };
}

/**
 * THIS TAB AT A HEAD-TO-HEAD ROUND'S TABLE: its identity key and that key's signature over (round, key) - said
 * to the round's seats while the tab sits at the table, so the other player sees someone is there before any move is in.
 */
export function presenceProofFor({ roundIdHex, storage, random, curve } = {}) {
  if (!curve || typeof curve.signSchnorr !== 'function') throw new Error('a presence is signed with the identity key, and no signer was injected');
  const secret = identitySecretFor(tabSeed({ storage, random }));
  const key = curve.pointX(secret);
  return { key: toHex(key), sig: toHex(curve.signSchnorr(presenceId({ roundId: fromHex(roundIdHex), identityKey: key }), secret)) };
}

/**
 * A PLAYER'S OWN REFERRAL PROGRAM (kanban #681, 2026-10-26: "Add user support for referrer program, not just websites. A user may also
 * use a referrer code and link to testnet.bitcoinarena.io. He gets 10% of the node's income"): the program's key IS this tab's identity
 * refund key - 02 and the identity key, the key a zap to this player is paid to - so nothing new is kept or backed up: the 24 words make
 * it again. An entry names it as its website key (frontend_pk), the settlement pays it 10 % of the nodes' fee on that entry as it pays a
 * node's program, the seats list the payout under it ('website'), and collectZaps spends it into this wallet with the identity secret.
 * `origin` is the page's own (https://testnet.bitcoinarena.io). Answers { key, link }.
 */
export function referralOf({ storage, random, curve, origin = '' } = {}) {
  if (!curve || typeof curve.pointX !== 'function') throw new Error('a referral key is the identity key, and no curve was injected');
  const key = toHex(refundKeyOf(curve.pointX(identitySecretFor(tabSeed({ storage, random })))));
  return { key, link: `${String(origin).replace(/\/$/, '')}/?ref=${key}` };
}

/**
 * ITS NAME, SAID BY ITS KEY (protocol referral-name.js, as a node's program says its own): { record, signature } in hex for POST
 * /referral-name - the explorer and Health then name the program, not its key. Signed with the identity secret, which never leaves here.
 */
export function referralNameFor({ name, storage, random, curve, nowMs = Date.now() } = {}) {
  if (!curve || typeof curve.signSchnorr !== 'function') throw new Error('a program\'s name is signed with the identity key, and no signer was injected');
  const secret = identitySecretFor(tabSeed({ storage, random }));
  const rec = { site: refundKeyOf(curve.pointX(secret)), name: String(name || '').trim(), atMs: BigInt(nowMs) };
  return { record: toHex(encodeReferralName(rec)), signature: toHex(curve.signSchnorr(referralNameId(rec), secret)) };
}

/**
 * THE ZAPS THIS PLAYER WAS SENT, COLLECTED INTO ITS OWN WALLET (2026-10-17: "zaps in the leaderboard go to the
 * federation's account of the user"): every seat asked what was paid to this tab's identity refund key (GET /donations?key=), merged
 * by outpoint; each one in a federation this page holds a wallet client of (`clients`: Map federation id hex -> lock client) is spent
 * by `Refund` under the identity secret - which never leaves this module - into that wallet. An accepted one
 * is noted in `keep` (arena.zaps.collected) and not asked again. One the federation does not hold was spent by this key, the only one that
 * can, or is not there yet: it goes on a second list (arena.zaps.notheld), see ZAPS_NOT_HELD_KEY. Answers { key, collected: [{ outpoint, federationId, amountMsat, item, roundId }], spent, failed, waiting, totalMsat,
 * referral }.
 * AND WHAT THIS PLAYER'S REFERRAL LINK EARNED (kanban #681): the website payouts under the same key ('website' rows, referralOf) are
 * collected the same way; `referral` is every one this wallet collected - { msat, payouts } - kept in `keep` (arena.zaps.referral,
 * kanban #1929): a row a seat lists is data, not money.
 */
// kanban #2133, #2195: [outpoint, byVersion] in the order the Refund budget is spent - most distinct seats first, then round-robin
// by the lowest-index seat that listed each outpoint (Map order is the order rows were read, so a seat's own rows keep their order).
function fairOrder(found, seen) {
  const tiers = new Map(); // distinct seats -> first seat -> [entries]
  for (const e of found) {
    if (seen.has(e[0])) continue;
    const seatsOf = new Set();
    for (const v of e[1].values()) for (const si of v.seats) seatsOf.add(si);
    const n = seatsOf.size, owner = Math.min(...seatsOf);
    if (!tiers.has(n)) tiers.set(n, new Map());
    const byOwner = tiers.get(n);
    if (!byOwner.has(owner)) byOwner.set(owner, []);
    byOwner.get(owner).push(e);
  }
  const out = [];
  for (const n of [...tiers.keys()].sort((a, b) => b - a)) {
    const queues = [...tiers.get(n).keys()].sort((a, b) => a - b).map((o) => tiers.get(n).get(o));
    for (let i = 0, more = true; more; i++) {
      more = false;
      for (const q of queues) if (i < q.length) { out.push(q[i]); more = true; }
    }
  }
  return out;
}
export const ZAPS_COLLECTED_KEY = 'arena.zaps.collected';
export const ZAPS_CURSOR_KEY = 'arena.zaps.cursor';
export const ZAPS_ROWS_PER_SEAT = 200;
// kanban #4316 (audit #4138 q93-outsider-client-1): a seat lists a key's rows oldest first and at most ZAPS_SEAT_LIST_MAX of them (round.js
// donationsFor), and the page sends no read receipt, so 5,000 one-sat zaps from a stranger hid every later zap and payout from every seat's
// answer for good. Per seat, a full answer moves a floor (arena.zaps.floor) up to its first row this tab has not settled - the newest row
// when all are settled - and the next pass asks since=<floor>. The floor only moves up, only on a full answer, and only for that seat.
export const ZAPS_FLOOR_KEY = 'arena.zaps.floor';
export const ZAPS_SEAT_LIST_MAX = 5000;
export const ZAPS_REFUNDS_PER_PASS = 50;
// kanban #2428: settled outpoints remembered (was 500) - one dropped is asked again, found spent, and noted again.
export const ZAPS_SEEN_KEPT = 4000;
// kanban #7758: NOT HELD IS NOT COLLECTED. A seat may list a payout while the federation still has it queued; it was filed as collected at
// the first ask and the money stayed there. Such an outpoint is kept as outpoint -> [first ms, last asked ms, seats that listed it], asked
// again after an hour, then more and more seldom (zapWaitMs), and filed after 14 counted days. One that is old by every seat's listing is
// kept the same way and only asked more seldom, once a day: a device clock that is wrong, or what one seat says about a row's age, changes
// how often it is asked and never whether. `arena.zaps.filed` names what this rule filed: an outpoint only in
// arena.zaps.collected was filed by an older page (perhaps still open in another tab), and is asked once more while it is young.
export const ZAPS_NOT_HELD_KEY = 'arena.zaps.notheld';
export const ZAPS_FILED_KEY = 'arena.zaps.filed';
const ZAPS_MINUTE_MS = 60000, ZAPS_HOUR_MS = 60 * ZAPS_MINUTE_MS, ZAPS_DAY_MS = 24 * ZAPS_HOUR_MS;
export const ZAPS_NOT_HELD_FILED_MS = 14 * ZAPS_DAY_MS;
export const ZAPS_OLD_ROW_MS = 30 * ZAPS_DAY_MS;
export const ZAPS_NOT_HELD_KEPT = 4000;
// the calls of a pass that rows never asked before leave to the rows asked again
export const ZAPS_AGAIN_PER_PASS = 10;
// a call that failed after this long is a federation that does not answer; one that fails at once can be a made-up row
export const ZAPS_SILENT_MS = 5000;
function zapOutpoints(keep, key) {
  try { const l = JSON.parse((keep && keep.getItem(key)) || '[]'); return Array.isArray(l) ? l : []; } catch { return []; }
}
function zapsNotHeld(keep) {
  let o = null;
  try { o = JSON.parse((keep && keep.getItem(ZAPS_NOT_HELD_KEY)) || '{}'); } catch { o = null; }
  return new Map(Object.entries(o && typeof o === 'object' ? o : {}).filter(([k, v]) => /^[0-9a-f]{64}:\d+$/.test(k) && Array.isArray(v) && v.length >= 3 && v.length <= 5 && v.every(Number.isSafeInteger)));
}
// the wait after an ask: a quarter of the age counted so far, never under an hour or over a day, and a day for a row listed long ago. When a
// federation named gave no answer in it (a fourth value, 1: the prize may lie there) from a minute up to an hour, whatever the row's age
const zapWaitMs = (e, old) => e[3] ? Math.min(ZAPS_HOUR_MS, Math.max(ZAPS_MINUTE_MS, (e[1] - e[0]) / 4)) : old ? ZAPS_DAY_MS : Math.min(ZAPS_DAY_MS, Math.max(ZAPS_HOUR_MS, (e[1] - e[0]) / 4));
// a last ask in the future is a clock that was set back: the wait off either way is due
// and so is one that now names more federations with a wallet here than it ever did when it was asked (the fifth value): the player opened the
// payout's own federation, or a seat names it for the first time. The most ever, so a seat that changes its rows gains no ask a pass
const zapDue = (e, now, old, open = 0) => open > (e[4] ?? open) || Math.abs(now - e[1]) >= zapWaitMs(e, old);
/**
 * A pass's own changes put into the lists as they stand now (no await between read and write), so a tab loses nothing another one wrote.
 * `filed`: outpoints settled; `missed`: outpoint -> [seats, whether a federation named did not answer, federations named with a wallet here], not
 * held in this pass.
 * One a federation gave no answer for is never filed: it is asked until every federation named has answered.
 */
function keepZapLists(keep, filed, missed) {
  const now = Date.now(), held = zapsNotHeld(keep), known = new Set(zapOutpoints(keep, ZAPS_FILED_KEY)), all = new Set(zapOutpoints(keep, ZAPS_COLLECTED_KEY));
  const file = (o) => { known.add(o); all.add(o); };
  for (const o of filed) file(o);
  for (const [o, [seats, silent, open]] of missed) {
    if (known.has(o)) continue;   // another tab collected it meanwhile
    const was = held.get(o);
    if (was && !zapDue(was, now, false, open)) continue;   // another tab asked just now
    // the time between two asks counts as a day at most, and never backwards: a clock that jumped files nothing early
    // and the first full answer after a silence counts from zero: the federation is just back, the payout may still be queued there
    const age = was && (silent || !was[3]) ? Math.max(0, was[1] - was[0]) + Math.min(ZAPS_DAY_MS, Math.max(0, now - was[1])) : 0;
    if (age >= ZAPS_NOT_HELD_FILED_MS && !silent) file(o); else held.set(o, [now - age, now, seats, silent ? 1 : 0, Math.max(open, (was && was[4]) || 0)]);
  }
  for (const o of held.keys()) if (known.has(o)) held.delete(o);
  // over the limit the rows fewest seats list go first, then the newest: one dropped is only asked as a new row again
  const kept = [...held].sort((a, b) => b[1][2] - a[1][2] || a[1][0] - b[1][0]).slice(0, ZAPS_NOT_HELD_KEPT);
  try { if (keep) keep.setItem(ZAPS_COLLECTED_KEY, JSON.stringify([...all].slice(-ZAPS_SEEN_KEPT))); } catch { /* not kept: asked again, then not held */ }
  try { if (keep) keep.setItem(ZAPS_FILED_KEY, JSON.stringify([...known].slice(-ZAPS_SEEN_KEPT))); } catch { /* not kept: asked once more */ }
  try { if (keep) keep.setItem(ZAPS_NOT_HELD_KEY, JSON.stringify(Object.fromEntries(kept))); } catch { /* not kept: asked on the next pass */ }
}
export async function collectZaps({ storage, keep = storage, random, curve, clients, seats, fetcher = fetch } = {}) {
  if (!curve || typeof curve.pointX !== 'function') throw new Error('a zap is collected with the identity key, and no curve was injected');
  const secret = identitySecretFor(tabSeed({ storage, random }));
  const pk = toHex(refundKeyOf(curve.pointX(secret)));
  // kanban #7758: what a row is to this pass - 'new' (never asked), 'again' (not held and its wait is over, or on the collected list alone
  // and young), 'later' (not held, its wait not over) or 'filed'
  const startMs = Date.now();
  const filedHere = new Set(zapOutpoints(keep, ZAPS_FILED_KEY)), done = new Set(zapOutpoints(keep, ZAPS_COLLECTED_KEY)), notHeld = zapsNotHeld(keep);
  const listedMs = (d) => { const ms = Number(d.verifiedMs); return Number.isSafeInteger(ms) && ms > 0 ? ms : null; };
  // outpoint -> the youngest listing of all seats, null when one gives no valid time: one seat's word makes no row old
  const youngest = new Map();
  const isOld = (o) => { const ms = youngest.get(o); return Number.isSafeInteger(ms) && startMs - ms >= ZAPS_OLD_ROW_MS; };
  // outpoint -> the federations its rows name that have a wallet here
  const withWallet = new Map(), openOf = (o) => (withWallet.get(o) || { size: 0 }).size;
  const walletIn = (fid) => { const c = clients && clients.get ? clients.get(fid) : null; return !!c && typeof c.refund === 'function'; };
  const standing = (d) => {
    if (filedHere.has(d.outpoint)) return 'filed';
    const e = notHeld.get(d.outpoint);
    if (e) return zapDue(e, startMs, isOld(d.outpoint), openOf(d.outpoint)) ? 'again' : 'later';
    if (!done.has(d.outpoint)) return 'new';
    return isOld(d.outpoint) ? 'filed' : 'again';
  };
  const filed = new Set(), missed = new Map();
  let cursors = {};
  try { cursors = JSON.parse((keep && keep.getItem(ZAPS_CURSOR_KEY)) || '{}') || {}; } catch { cursors = {}; }
  if (typeof cursors !== 'object' || Array.isArray(cursors)) cursors = {};
  // kanban #1557: a /donations row is not signed, so one seat answering first with the real outpoint and a changed amountMsat /
  // playerKey / senderOnContract must not stand for that outpoint. Every distinct version is kept (outpoint -> version -> the seats
  // that said it; one version per seat and outpoint, so a seat cannot flood an outpoint), and each is tried - most seats first - until
  // one is collected or reads as spent, as lookOwed keeps every version since #1273.
  // `found` holds every well-formed row (the referral total counts them all, collected or not); `open` only the rows this pass may
  // spend its Refund budget on.
  const found = new Map(), open = new Map();
  const versionOf = (d) => JSON.stringify([String(d.federationId).toLowerCase(), String(d.amountMsat), !!d.senderOnContract, String(d.playerKey || ''), String(d.item || '')]);
  const note = (into, d, si) => {
    let byVersion = into.get(d.outpoint);
    if (!byVersion) into.set(d.outpoint, byVersion = new Map());
    if ([...byVersion.values()].some((v) => v.seats.has(si))) return;
    const k = versionOf(d);
    if (!byVersion.has(k)) byVersion.set(k, { d, seats: new Set() });
    byVersion.get(k).seats.add(si);
  };
  const seatList = (seats || []).map((s) => String(s).replace(/\/$/, ''));
  let floors = {};   // kanban #4316
  try { floors = JSON.parse((keep && keep.getItem(ZAPS_FLOOR_KEY)) || '{}') || {}; } catch { floors = {}; }
  if (typeof floors !== 'object' || Array.isArray(floors)) floors = {};
  const floorOf = (s) => { const f = Number(floors[s]); return Number.isSafeInteger(f) && f > 0 ? f : 0; };
  let answered = 0;
  const rowsOf = await Promise.all(seatList.map(async (s) => {
    try {
      const r = await fetcher(`${s}/donations?key=${pk}&since=${floorOf(s)}`, { cache: 'no-store', signal: AbortSignal.timeout(8000) });
      if (!r.ok) return [];
      // kanban #6872: a row's fields are read for their types where the answer comes in - one with no text form never ends the collect
      const rows = peerRows(peerAnswer(await readJsonUpTo(r, DONATIONS_BYTES_MAX))?.donations).filter((d) => /^[0-9a-f]{64}:\d+$/.test(String(d.outpoint))
        && /^[0-9a-f]{64}$/i.test(String(d.federationId)) && /^[1-9]\d{0,20}$/.test(String(d.amountMsat)));
      answered++;
      return rows;
    } catch { return []; /* another seat answers for it */ }
  }));
  for (const d of rowsOf.flat()) {
    const ms = listedMs(d), was = youngest.get(d.outpoint);
    youngest.set(d.outpoint, ms === null || was === null ? null : Math.max(ms, was || 0));
    const fid = String(d.federationId).toLowerCase();
    if (walletIn(fid)) withWallet.set(d.outpoint, (withWallet.get(d.outpoint) || new Set()).add(fid));
  }
  const nextCursors = {};
  rowsOf.forEach((rows, si) => {
    for (const d of rows) note(found, d, si);
    // kanban #1618: one seat's rows open to the Refund budget are at most ZAPS_ROWS_PER_SEAT well-formed rows a pass (outpoint
    // txid:vout, a 64-hex federation id, a positive whole msat amount) - a seat listing 20,000 made-up outpoints no longer drives
    // 20,000 Refund calls.
    // kanban #2428 (refute of #1618): the seats list a key's rows OLDEST FIRST and never delete a player's, so the first 200 rows
    // alone froze every zap after the 200th for good (200 old zaps or referral payouts, or 200 one-msat dust zaps a stranger sent).
    // Rows already settled (and rows not held whose wait is not over, #7758) no longer use the per-seat budget, and when more than ZAPS_ROWS_PER_SEAT unsettled rows are
    // listed, a per-seat cursor (kept in `keep`) moves the window forward each pass and wraps, so every row is reached in turn.
    const unsettled = rows.filter((d) => { const st = standing(d); return st === 'new' || st === 'again'; });
    let start = 0;
    if (unsettled.length > ZAPS_ROWS_PER_SEAT) {
      const c = Number(cursors[seatList[si]]);
      start = Number.isSafeInteger(c) && c >= 0 ? c % unsettled.length : 0;
      nextCursors[seatList[si]] = (start + ZAPS_ROWS_PER_SEAT) % unsettled.length;
    }
    const n = Math.min(ZAPS_ROWS_PER_SEAT, unsettled.length);
    for (let i = 0; i < n; i++) note(open, unsettled[(start + i) % unsettled.length], si);
  });
  // kanban #4316: a full answer moves that seat's floor up to its first unsettled row (its newest row when all are settled)
  const nextFloors = {};
  rowsOf.forEach((rows, si) => {
    const s = seatList[si], was = floorOf(s);
    let f = was;
    if (rows.length >= ZAPS_SEAT_LIST_MAX) {
      // kanban #7758: a row not held stays in sight for the 14 days it is asked again; one listed longer ago does not hold later rows back.
      // This seat's own time, not the youngest: the floor is asked of this seat alone, and another seat's word must not hold it still
      const at = rows.findIndex((d) => (notHeld.has(d.outpoint) && !filedHere.has(d.outpoint)
        ? notHeld.get(d.outpoint)[3] || listedMs(d) === null || startMs - listedMs(d) < ZAPS_NOT_HELD_FILED_MS : standing(d) === 'new')), pickRow = at < 0 ? rows[rows.length - 1] : rows[at];
      const ms = Number(pickRow && pickRow.verifiedMs);
      if (Number.isSafeInteger(ms) && ms > f) f = ms;
    }
    if (f > 0) nextFloors[s] = f;
  });
  try { if (keep) keep.setItem(ZAPS_FLOOR_KEY, JSON.stringify(nextFloors)); } catch { /* not kept: asked from the oldest row again */ }
  try { if (keep) keep.setItem(ZAPS_CURSOR_KEY, JSON.stringify(nextCursors)); } catch { /* not kept: the window starts at the oldest row again */ }
  const collected = [], spent = [], failed = [], waiting = [];
  const accepted = new Map(); // outpoint -> the version a refund accepted
  let asked = 0;
  // a federation whose call ran ZAPS_SILENT_MS and gave nothing is not asked again in this pass: at 16 s and more a call, one that is down
  // held every other one's payouts back for longer than a player keeps the page open
  const down = new Set();
  // kanban #2133, #2195 (refute of #1618): the ZAPS_REFUNDS_PER_PASS budget is spent fairly, not in the order the seats' answers
  // arrived - else one fast seat with 200 fresh made-up rows a pass took every call and a real zap every honest seat lists waited
  // for ever. Outpoints listed by more distinct seats go first; among those listed by as many, the seats that listed them take turns
  // (round-robin by the lowest-index seat that listed each), so one seat's rows alone never use the budget other seats' rows need.
  // kanban #7758: rows never asked go first and leave a few calls to those asked again, which go longest-not-asked first.
  const askedBefore = (o) => notHeld.has(o) || done.has(o);
  const again = [...open].filter(([o]) => askedBefore(o)).sort((a, b) => (notHeld.get(a[0]) || [0, 0])[1] - (notHeld.get(b[0]) || [0, 0])[1]);
  // calls are kept by the federations a row names, not by rows: with one call for a row naming two the second was never asked
  const named = ([o]) => new Set([...found.get(o).values()].map((v) => String(v.d.federationId).toLowerCase())).size;
  let budget = ZAPS_REFUNDS_PER_PASS - Math.min(ZAPS_AGAIN_PER_PASS, again.reduce((n, row) => n + named(row), 0));
  const order = fairOrder([...open].filter(([o]) => !askedBefore(o)), filedHere);
  for (const [i, [outpoint]] of [...order, ...again].entries()) {
    if (i >= order.length) budget = ZAPS_REFUNDS_PER_PASS;
    // a version in a federation this tab holds no wallet in is looked at first (it waits, asking nothing), so a spent answer elsewhere never files
    // the outpoint ahead of it (kanban #2833)
    const noWallet = (d) => (walletIn(String(d.federationId).toLowerCase()) ? 1 : 0);
    // every version the seats list, also one outside its seat's window this pass (kanban #7758)
    const said = [...found.get(outpoint).values()], versions = said.sort((a, b) => noWallet(a.d) - noWallet(b.d) || b.seats.size - a.seats.size).map((v) => v.d);
    const tried = [], waits = [], none = new Set();
    let settled = false;
    for (const d of versions) {
      const fid = String(d.federationId).toLowerCase();
      if (none.has(fid)) continue;   // nothing at the outpoint there, whatever amount a version names
      const r = await collectOne(d);
      if (r === 'collected') { accepted.set(outpoint, d); filed.add(outpoint); settled = true; break; }
      if (r === 'waiting') waits.push(d);
      else if (r === 'spent') none.add(fid);
      else if (r && r.why !== undefined) tried.push(r);
    }
    // NOT HELD IN ONE FEDERATION SETTLES NOTHING WHILE A VERSION NAMES ANOTHER ONE NOT YET ASKED (kanban #2833, #1489 r24-client-1, #7758): the
    // others are asked in the same pass; one that waits (no wallet open, or no budget left) keeps the outpoint as it is.
    if (!settled && none.size && !waits.length) {
      const seatsOf = new Set(said.flatMap((v) => [...v.seats])).size;
      // a row an older page filed is asked this once - it cannot tell a collected one - but a leaderboard payout waits its 14 days.
      // One ask is enough only when every federation named gave its answer, and the rows are not one seat's word while another seat was silent
      const sure = !tried.length && (seatsOf > 1 || answered === seatList.length);
      if (sure && done.has(outpoint) && !notHeld.has(outpoint) && !said.some((v) => v.d.item === 'leaderboard payout')) filed.add(outpoint);
      else missed.set(outpoint, [seatsOf, tried.length > 0, openOf(outpoint)]);
      settled = true;
    }
    if (!settled) {
      failed.push(...tried);
      // asked, and not settled: kept too (as silent, so never filed), or such rows stay new, go first every pass and use every call. A version in
      // a federation with no wallet here counts as silent; one not asked for lack of a call is asked first
      if ((tried.length || none.size) && waits.every((d) => noWallet(d) === 0)) missed.set(outpoint, [new Set(said.flatMap((v) => [...v.seats])).size, true, openOf(outpoint)]);
      if (waits.length) waiting.push(waits[0]);
    }
    if (down.size) keepZapLists(keep, filed, missed);   // the page can close while a pass is slow: what it found so far is kept
  }
  async function collectOne(d) {
    const client = clients && clients.get ? clients.get(String(d.federationId).toLowerCase()) : null;
    if (!client || typeof client.refund !== 'function') return 'waiting';
    // kanban #1618: at most ZAPS_REFUNDS_PER_PASS Refund calls a pass; the rest wait for the next pass (the page runs one a minute).
    const fid = String(d.federationId).toLowerCase();
    if (down.has(fid)) return { ...d, why: 'the federation does not answer' };
    if (asked >= budget) return 'waiting';
    asked++;
    const askedMs = Date.now();
    const m = /^([0-9a-f]{64}):(\d+)$/.exec(String(d.outpoint));
    if (!m || !/^\d+$/.test(String(d.amountMsat))) return 'skip';
    const image = d.senderOnContract && /^[0-9a-f]{64}$/.test(String(d.playerKey || '')) ? d.playerKey : '00'.repeat(32);
    const fields = JSON.stringify({ paymentImage: { kind: 'hash', bytes: image }, amountMsat: String(d.amountMsat), claimPk: pk, refundPk: pk, expiration: 0 });
    let said;
    try { said = JSON.parse(await client.refund(m[1], Number(m[2]), fields, toHex(secret))); } catch (e) {
      if (Date.now() - askedMs >= ZAPS_SILENT_MS) down.add(fid);
      return { ...d, why: String(e && e.message || e) };
    }
    if (said.accepted === true) { collected.push({ outpoint: d.outpoint, federationId: d.federationId, amountMsat: String(d.amountMsat), item: d.item || null, roundId: d.roundId || null }); return 'collected'; }
    if (said.stored_before === null || said.stored_before === undefined) { spent.push(d); return 'spent'; }
    return { ...d, why: said.error || 'the federation did not accept the collect' };
  }
  keepZapLists(keep, filed, missed);
  // kanban #1929 (the owner 2026-11-14: only collected payments count): the referral total is the website payouts the federation
  // accepted to this key, in this pass or an earlier one, kept in `keep` (arena.zaps.referral: outpoint -> msat) - never a seat's
  // bare /donations list, which one seat could make up (a row with no contract behind it). A payout waiting for a wallet in its
  // federation is counted once it is collected.
  let earned = {};
  try { const k = JSON.parse((keep && keep.getItem(ZAPS_REFERRAL_KEY)) || '{}'); if (k && typeof k === 'object' && !Array.isArray(k)) earned = k; } catch { earned = {}; }
  for (const c of collected) if (c.item === 'website' && /^\d{1,21}$/.test(String(c.amountMsat))) earned[c.outpoint] = String(c.amountMsat);
  const web = Object.entries(earned).filter(([o, a]) => /^[0-9a-f]{64}:\d+$/.test(o) && /^\d{1,21}$/.test(String(a))).slice(-500);
  try { if (keep && collected.some((c) => c.item === 'website')) keep.setItem(ZAPS_REFERRAL_KEY, JSON.stringify(Object.fromEntries(web))); } catch { /* counted again once kept */ }
  return { key: pk, collected, spent, failed, waiting, totalMsat: String(collected.reduce((t, c) => t + BigInt(c.amountMsat), 0n)),
    referral: { msat: String(web.reduce((t, [, a]) => t + BigInt(a), 0n)), payouts: web.length } };
}
/** kanban #1929: the website (referral) payouts this wallet collected, outpoint -> msat. */
export const ZAPS_REFERRAL_KEY = 'arena.zaps.referral';
