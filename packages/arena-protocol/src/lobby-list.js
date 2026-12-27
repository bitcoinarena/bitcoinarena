// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ONE SIGNATURE FOR A WHOLE LIST OF ROUNDS (kanban #6940), the answer to GET /rounds?...&form=2. Today every row carries its own signature
// (lobby-listing.js), 40 to 50 % of the bytes. Here the seat signs one head: its key, the window's time, when the list was built, the question it
// answers, how many rows, and the hash of all rows. So every field of a row is signed, not seven of them.
//
// The text is one JSON line with the head, then one JSON line per row. A reader hashes each line AS IT CAME and never writes a row anew, so two
// browsers cannot differ. Like a row's signature, it decides nothing about money: it is what one signer node says at a time.
import { Writer } from './encode.js';
import { sha256, taggedHash, fromHex } from './hash.js';
import { utf8Encode } from './utf8.js';

export const LOBBY_LIST_FORM = 2;
/** The most rows one list has: a seat's window holds no more, and a reader refuses more before it hashes anything. */
export const LOBBY_LIST_MOST_ROWS = 1200;
// kept here and not in constants.js TAG: that table is in every page bundle, and no page reads this form yet. tag-uniqueness-5005 covers it here too
const LOBBY_LIST_TAG = 'ARENA/v1/LobbyList';

/** kanban #2783: the most rounds of one series one GET /rounds names, and the furthest its `ahead` reaches (120 h). */
export const LISTING_NEXT_MAX = 64;
export const LISTING_AHEAD_MAX_MS = 120n * 3600000n;
/**
 * WHAT A GET /rounds LISTS (kanban #2783, feedback #082: next=10000 or ahead=8760h held a seat over 30 s - every kept row is signed and its
 * committees asked): `aheadMs` (null: no `ahead`) at most LISTING_AHEAD_MAX_MS - the 72 h a series is held, with room - and `perSeries` (null:
 * every round) at most LISTING_NEXT_MAX. A bare listing keeps `bareNext` a series (#742). Larger values read as the bound, malformed ones as not
 * given (a huge or malformed `ahead` threw before). The full listing - `all=1`, or `ahead` alone - stays what it was: every held round, its rows
 * signed once a window and shared by every ask in that window, built in slices so the seat keeps answering (rounds-listing-yields).
 */
export function listingBounds(params, bareNext = 8) {
  const aheadRaw = params.get('ahead'), nextRaw = params.get('next');
  const asked = aheadRaw === null ? null : /^\d{1,15}h$/.test(aheadRaw) ? BigInt(aheadRaw.slice(0, -1)) * 3600000n : /^\d{1,18}$/.test(aheadRaw) ? BigInt(aheadRaw) : null;
  const aheadMs = asked === null ? null : asked > LISTING_AHEAD_MAX_MS ? LISTING_AHEAD_MAX_MS : asked;
  const bare = nextRaw === null && aheadRaw === null && params.get('all') !== '1';
  const perSeries = bare ? bareNext : nextRaw !== null && /^\d+$/.test(nextRaw) ? Math.min(LISTING_NEXT_MAX, Number(nextRaw.slice(0, 6))) : null;
  return { aheadMs, perSeries };
}
/** The games a listing is narrowed to: at most 16 well-formed ids, small letters, each once, sorted. Empty: every game. */
export const listingGames = (params) => [...new Set(String(params.get('games') || '').toLowerCase().split(',').filter((g) => /^[0-9a-f]{64}$/.test(g)).slice(0, 16))].sort();

/**
 * THE QUESTION IN ITS ONE FORM: what `params` (URLSearchParams) asks of GET /rounds, as a query string of the values the seat really reads. Two
 * addresses with the same list have the same question, whatever a tunnel or a browser did to order, case or escapes, and a word the seat does not
 * know is not in it. It is the seat's key for a kept list, it is signed in the head, and a page compares it with its own.
 */
export function listQuestion(params) {
  const bare = listingBounds(params, 'bare').perSeries === 'bare', { aheadMs, perSeries } = listingBounds(params);
  const games = listingGames(params), out = [];
  if (!bare && aheadMs === null && perSeries === null) out.push('all=1');
  if (!bare && perSeries !== null) out.push(`next=${perSeries}`);
  if (aheadMs !== null) out.push(`ahead=${aheadMs}`);
  if (params.get('compact') === '1') out.push('compact=1');
  if (games.length) out.push(`games=${games.join(',')}`);
  return out.join('&');
}

/** The hash of a list's rows, each `{ id, line }`: over every id and the SHA-256 of its line, in ascending order of id. Throws on an id that is not 64 small hex letters, on one named twice, and on too many rows. */
export function lobbyListHash(rows) {
  if (rows.length > LOBBY_LIST_MOST_ROWS) throw new Error(`a list has at most ${LOBBY_LIST_MOST_ROWS} rows, not ${rows.length}`);
  for (const { id } of rows) if (typeof id !== 'string' || !/^[0-9a-f]{64}$/.test(id)) throw new Error('a listed round\'s id is 64 small hex letters');
  const sorted = [...rows].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)), all = new Uint8Array(sorted.length * 64);
  sorted.forEach(({ id, line }, i) => {
    if (i && sorted[i - 1].id === id) throw new Error('a list names a round once');
    all.set(fromHex(id), i * 64); all.set(sha256(typeof line === 'string' ? utf8Encode(line) : line), i * 64 + 32);
  });
  return sha256(all);
}

/** What a signer node signs (BIP-340, its node key) for one whole list. */
export function lobbyListId({ nodePubkey, nowMs, builtMs, question, rows, listHash }) {
  if (!(nodePubkey instanceof Uint8Array) || nodePubkey.length !== 32) throw new Error('a list is signed by a 32-byte node key');
  if (!(listHash instanceof Uint8Array) || listHash.length !== 32) throw new Error('a list\'s hash is 32 bytes');
  if (!Number.isInteger(rows) || rows < 0 || rows > LOBBY_LIST_MOST_ROWS) throw new Error(`a list has 0 to ${LOBBY_LIST_MOST_ROWS} rows`);
  const w = new Writer();
  w.bytes32(nodePubkey); w.u64(BigInt(nowMs)); w.u64(BigInt(builtMs)); w.str(question); w.u32(rows); w.bytes32(listHash);
  return taggedHash(LOBBY_LIST_TAG, w.finish());
}
