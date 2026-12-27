// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
/**
 * ANOTHER SEAT'S ANSWER, READ UP TO A BOUND (kanban #1540, #1723): a seat in the census or the peers list could answer GET /games,
 * /plugin or /network with hundreds of MB, and `await r.json()` held all of it and its parsed objects at once (measured: one
 * 120 MB /games listing grew the reading seat's heap 218 MB and held its event loop 3.6 s). The body is read chunk by chunk
 * and refused, the connection dropped, as soon as it passes `maxBytes`. Shared by server.js (readNetworkApps, autoUpdate,
 * takeGame, takeNetwork) and the duty poster (duty-day.js createGridBase, duty-poster.js) - #1723: the poster's copy of the
 * /games reader was left unbounded by #1540.
 */
// 2.0 (kanban #1489 port of #1723): the same bounds as server.js LISTING_ANSWER_MAX_BYTES (4 MB) and PACKAGE_ANSWER_MAX_BYTES (16 MB)
// kanban #3107, #3108: a peer's redirect is no answer
import { noRedirect } from './fetch-routes.js';
import { decodeManifest } from '../../arena-protocol/src/manifest.js';   // kanban #3874
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';   // kanban #3874
export const PEER_LISTING_BYTES = 4 * 1048576, PEER_LISTING_GAMES = 64, PEER_PACKAGE_BYTES = 16 * 1048576;
// kanban #2018, #2052 (refute of #1540/#1723, the duty poster's other census reads): a seat's GET /rounds?next=1&ahead=50h - one open
// round of each series and the few closing within 2 min, measured 600-900 KB on live seats - and the rows of it walked; a seat's GET
// /headers is 80 bytes a block of ITS chain, so its bound is the reader's own tip plus PEER_HEADERS_SLACK blocks (testnet4: ~10 MB), and
// PEER_HEADERS_BYTES when the reader's tip is not known
export const PEER_ROUNDS_BYTES = 8 * 1048576, PEER_ROUNDS_ROWS = 8192, PEER_HEADERS_SLACK = 2016, PEER_HEADERS_BYTES = 128 * 1048576;

// THE BODY AS BYTES, READ UP TO A BOUND (kanban #2018, #2052): the same chunk loop for an answer that is not text - a seat's GET /headers,
// which the duty poster read with r.arrayBuffer() and no bound (measured: one census seat sending 256 MB was held whole and
// 3,355,443 headers hashed in the seat's own process)
// A read cut at its bound throws an error whose code is ANSWER_TOO_LARGE, so a reader can tell the cut from a failed connection
const tooLarge = (message) => Object.assign(new Error(message), { code: 'ANSWER_TOO_LARGE' });
export async function bytesUpTo(r, maxBytes, onBytes, refused) {
  const said = Number(r.headers?.get?.('content-length'));
  if (said > maxBytes) { try { await r.body?.cancel(); } catch { /* dropped */ } throw tooLarge(`its answer is ${said} bytes, more than ${maxBytes}`); }
  if (!r.body) return Buffer.alloc(0);
  const reader = r.body.getReader();
  const chunks = []; let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > maxBytes) { reader.cancel().catch(() => {}); throw tooLarge(`its answer passed ${maxBytes} bytes`); }
    const why = refused?.(value);
    if (why) { reader.cancel().catch(() => {}); throw tooLarge(why); }
    onBytes?.(n);
    chunks.push(value);
  }
  if (refused) await ownTurn();   // a checked answer is long, and copied together in one piece
  return Buffer.concat(chunks.map((x) => Buffer.from(x.buffer, x.byteOffset, x.byteLength)));
}

export async function textUpTo(r, maxBytes) { return (await bytesUpTo(r, maxBytes)).toString('utf8'); }

// A PEER'S JSON, JUDGED ON ITS BYTES BEFORE JSON.parse (kanban #7530): a size cap does not bound what parsing costs, in memory or in time.
// Both follow the number of values and keys and what a key is. The keys of an honest answer are short names
export const JSON_KEY_BYTES = 64;
const isLetter = (c) => (c | 32) >= 0x61 && (c | 32) <= 0x7a;
/** The check of ONE answer: called with its chunks in order, it says why the answer is not to be parsed, or null. Refused: more than
 *  `maxStructural` of `[ { , :` outside strings, and a key of more than JSON_KEY_BYTES bytes as written or not starting with a letter.
 *  `counted(bytes, structural)` is told what each chunk held, and may refuse it too: the count of several answers together. */
export function jsonShapeCheck(maxStructural, counted = null) {
  let structural = 0, inString = false, escaped = false, length = 0, first = 0;   // of the last string opened
  return (chunk) => {
    const bytes = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength), had = structural;
    const plain = bytes.indexOf(0x5c) < 0;   // no escape in this chunk: a string can be jumped to its quote
    for (let i = 0; i < bytes.length; i++) {
      const c = bytes[i];
      if (inString) {
        if (!escaped && c === 0x22) { inString = false; continue; }
        if (length === 0) first = c;
        if (escaped || c === 0x5c) { escaped = !escaped; length++; continue; }
        if (!plain) { length++; continue; }
        // as far as a key may be long byte by byte, and what goes on from there to its quote at once: an honest answer is mostly long hex
        const near = Math.min(bytes.length, i + Math.max(0, JSON_KEY_BYTES - length));
        let end = i;
        while (end < near && bytes[end] !== 0x22) end++;
        if (end - i >= JSON_KEY_BYTES - length) { const quote = bytes.indexOf(0x22, end); end = quote < 0 ? bytes.length : quote; }
        length += end - i;
        i = end - 1;
      } else if (c === 0x22) { inString = true; length = 0; first = 0; }
      else if (c === 0x5b || c === 0x7b || c === 0x2c || c === 0x3a) {
        if (c === 0x3a && (length > JSON_KEY_BYTES || !isLetter(first))) return `its answer has a key of more than ${JSON_KEY_BYTES} bytes or not starting with a letter`;
        if (++structural > maxStructural) return `its answer holds more than ${maxStructural} of [ { , :`;
      }
    }
    return counted ? counted(bytes.length, structural - had) : null;
  };
}

// A REFUSAL'S FIRST BYTES ONLY (kanban #3011, #3012): a peer's non-ok answer is read for its reason - at most `maxBytes`, then the stream is
// dropped. The duty poster's POST /series and a guardian's spent-set post read a refusal whole, and one seat streaming an endless body for
// the 20-30 s timeout filled the posting seat's heap. Never throws for the size; a stand-in with no stream is read as it offers itself
export const REFUSAL_BYTES = 4096;
export async function textHead(r, maxBytes = REFUSAL_BYTES) {
  if (!r) return '';
  if (r.body === undefined) return typeof r.text === 'function' ? String(await r.text()).slice(0, maxBytes) : '';
  return (await bytesHead(r, maxBytes)).toString('utf8');
}
/** The first `maxBytes` bytes of an answer, the rest never read. */
export async function bytesHead(r, maxBytes) {
  if (!r.body) return Buffer.alloc(0);
  const reader = r.body.getReader();
  const chunks = []; let n = 0;
  try {
    while (n < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      const take = value.subarray(0, maxBytes - n);
      chunks.push(Buffer.from(take.buffer, take.byteOffset, take.byteLength)); n += take.length;
    }
  } finally { reader.cancel().catch(() => {}); }
  return Buffer.concat(chunks);
}

// a fetch Response always has `body` (a stream, or null for no body); only an injected stand-in (tests' fetchFn) has none at all,
// and that one is read as it offers itself
export const jsonUpTo = async (r, maxBytes) => (r.body === undefined && typeof r.json === 'function' ? r.json() : JSON.parse(await textUpTo(r, maxBytes)));
// the same for bytes (kanban #2018, #2052): a stand-in with no body at all offers its arrayBuffer(), still held to the bound
export const binaryUpTo = async (r, maxBytes) => {
  if (r.body !== undefined || typeof r.arrayBuffer !== 'function') return bytesUpTo(r, maxBytes);
  const b = Buffer.from(await r.arrayBuffer());
  if (b.length > maxBytes) throw new Error(`its answer is ${b.length} bytes, more than ${maxBytes}`);
  return b;
};

/** a seat's games, at most PEER_LISTING_GAMES of them: the rest of a longer list is not read (kanban #1540) */
// A FAIR SHARE PER GAME, NOT THE FIRST 64 ROWS (kanban #3874, #1489 r40-hosting-3): a seat lists every version it hosts in the order it took
// them, and automatic updates take every next version a hosted game's developer signs. So one developer signing 64 tiny versions of his
// game (free, one key) filled the first 64 rows of every hosting seat's listing, and every version taken after them - an honest game's
// update, the next Next Block or RPS version - was never read by another seat (autoUpdateSweep, readNetworkApps, the duty poster's
// catalog). A longer listing is now cut by lineage (the manifest's gameName + developer key, the pair an update must keep): the rows are
// dealt one per lineage in turn until PEER_LISTING_GAMES are chosen, and handed on in the listing's own order. A listing of at most
// PEER_LISTING_GAMES rows is read exactly as before; at most PEER_LISTING_SCAN rows of a longer one are looked at (the bytes are bounded
// by PEER_LISTING_BYTES already); a row whose manifest does not decode shares one lineage with all such rows. Read side only: nothing a
// seat serves, signs or agrees on changes.
export const PEER_LISTING_SCAN = 4096;
const lineageOf = (g) => {
  try { const m = decodeManifest(fromHex(String(g?.manifest || ''))); return `${m.gameName}\u0000${toHex(m.gameDevPubkey)}`; } catch { return '\u0000'; }
};
export const listedGames = (got) => {
  if (!got || !Array.isArray(got.games)) return [];
  const rows = got.games.filter((g) => g && typeof g.id === 'string');   // kanban #6255: a row that names no game is no row - every reader takes its id as a string
  if (rows.length <= PEER_LISTING_GAMES) return rows.slice();
  const byLineage = new Map();
  rows.slice(0, PEER_LISTING_SCAN).forEach((g, i) => { const k = lineageOf(g); if (!byLineage.has(k)) byLineage.set(k, []); byLineage.get(k).push(i); });
  const lanes = [...byLineage.values()], chosen = [];
  for (let turn = 0; chosen.length < PEER_LISTING_GAMES; turn++) {
    let any = false;
    for (const lane of lanes) { if (turn < lane.length && chosen.length < PEER_LISTING_GAMES) { chosen.push(lane[turn]); any = true; } }
    if (!any) break;
  }
  return chosen.sort((a, b) => a - b).map((i) => rows[i]);
};

// EVERY ANSWER A SEAT READS FROM ANOTHER SEAT HAS A LIMIT, AS EVERY REQUEST BODY DOES (kanban #2637, a bypass of #1469): #1469 capped what a
// seat reads from a request (body-read.js, 413); the same bytes came back in as a peer's ANSWER read with a bare r.json() - pullProposals'
// GET /proposals held a 16 MiB answer whole (heap +20.4 MB in one pull, no upper bound), as did /reserves, /absences, /emergency-departures,
// /funding-items, /lock-namer, /founding, address pulls and others. Fixing them one read at a time left the next one open, so the cap now
// sits on the fetch itself: answersUpTo(fetch) gives a fetch whose answers' json(), text(), arrayBuffer(), bytes(), blob() and formData()
// read at most `maxBytes` (chunk by chunk; past it the stream is cancelled and the read throws, as bytesUpTo). The stream itself (r.body)
// is untouched, so a read that names its own bound (bytesUpTo / textUpTo / jsonUpTo with PEER_PACKAGE_BYTES, PEER_HEADERS_BYTES, ...) still
// reads up to that. A stand-in answer with no body at all (a test's fetchFn) is handed on as it is. server.js reads every peer through it.
export const PEER_ANSWER_BYTES = 8 * 1048576;
/** How long a seat waits on a peer's answer, its body included, before it treats that peer as down for this pass. */
export const PEER_WAIT_MS = 2500;
// ONE CHECKED ANSWER, OR ONE PIECE OF WORK ON IT (round-auditor.js breather), A TURN OF THE LOOP: the seats' answers end together and were parsed
// back to back, and Node runs every setImmediate that is due in one turn
let turn = Promise.resolve();
export const ownTurn = () => (turn = turn.then(() => new Promise((resolve) => setImmediate(resolve))));

// With `shape` (a jsonShapeCheck maker) each read is checked as its bytes come in, and json() reads them as latin1: one byte a character,
// whatever a peer sends. An honest answer is ASCII. `shape.parsed`, where it is set, says why what json() read is not taken, or null
export function capAnswer(r, maxBytes = PEER_ANSWER_BYTES, pace, shape) {
  if (!r || typeof r !== 'object' || r.body === undefined) return r;
  const own = (k, v) => { try { Object.defineProperty(r, k, { value: v, configurable: true, writable: true }); } catch { /* frozen: left as is */ } };
  const clone = typeof r.clone === 'function' ? r.clone.bind(r) : null;
  const bytes = () => bytesUpTo(r, maxBytes, pace?.received, shape?.()).finally(pace?.done);
  own('arrayBuffer', async () => { const b = await bytes(); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); });
  own('bytes', async () => new Uint8Array(await bytes()));
  own('text', async () => (await bytes()).toString('utf8'));
  own('json', async () => {
    if (!shape) return JSON.parse((await bytes()).toString('utf8'));
    // up to 89 MB and 99,000 rows: made text, parsed and judged in a turn each, and only the last form of it kept over a turn
    let read = await bytes();
    await ownTurn();
    read = read.toString('latin1');
    await ownTurn();
    read = JSON.parse(read);
    await ownTurn();
    const why = shape.parsed?.(read);
    if (why) throw tooLarge(why);
    return read;
  });
  own('blob', async () => new Blob([await bytes()], { type: r.headers?.get?.('content-type') || '' }));
  own('formData', async () => new Response(await bytes(), { headers: r.headers }).formData());
  if (clone) own('clone', () => capAnswer(clone(), maxBytes, undefined, shape));
  return r;
}
// A SEAT THAT STOPS SENDING IS LEFT EARLY, however long its whole answer may take (kanban #5872): the signal aborts once the time passed is
// over `firstByteMs` plus the bytes read so far at `bytesPerSec`, once no byte came for `firstByteMs`, and at `totalMs` at the latest.
// The time passed is read off the monotonic clock each time: a timer that runs late does not move the cutoff
function paceOf({ firstByteMs, bytesPerSec, totalMs }) {
  const gaveUp = new AbortController();
  const quit = () => gaveUp.abort(new DOMException('the answer came too slowly', 'TimeoutError'));
  const startMs = performance.now();
  let got = 0, timer, idle;
  const arm = () => {
    const leftMs = Math.min(totalMs, firstByteMs + Math.floor((got * 1000) / bytesPerSec)) - (performance.now() - startMs);
    if (leftMs <= 0) return quit();
    timer = setTimeout(arm, Math.ceil(leftMs));
    timer.unref();
  };
  const sending = () => {
    clearTimeout(idle);
    idle = setTimeout(quit, firstByteMs);
    idle.unref();
  };
  arm();
  return { signal: gaveUp.signal, received: (n) => { got = n; sending(); }, done: () => { clearTimeout(timer); clearTimeout(idle); } };
}

// kanban #3107, #3108: and a peer's answer is its own - a call that names no `redirect` is made with redirect: 'error' (fetch-routes.js
// noRedirect), so a public endpoint the address book took cannot send this seat on to its own loopback or LAN service, whatever fetch
// is underneath (the process's capped one, or Node's own where main.js did not install it)
// With `floor` ({ firstByteMs, bytesPerSec, totalMs }) each call also gets paceOf's signal, beside any signal in `init`
export const answersUpTo = (fetchFn, maxBytes = PEER_ANSWER_BYTES, floor, shape) => async (input, init, ...rest) => {
  const pace = floor && paceOf(floor);
  const paced = pace ? { ...init, signal: AbortSignal.any([pace.signal, init?.signal].filter(Boolean)) } : init;
  try { return capAnswer(await fetchFn(input, noRedirect(paced), ...rest), maxBytes, pace, shape); }
  catch (e) { pace?.done(); throw e; }
};

/**
 * WHAT SOME SEAT HAS, ASKED OF `most` SEATS A CALL (kanban #6134): the first answer `ask(seat)` gives, null where none of them has it; then the next call goes on with the seats after them.
 * Asked from the front each time, the first `most` seats of a list could keep from this one what every other would give.
 */
export function askInTurn(most) {
  let from = 0;
  return async (seats, ask) => {
    for (let i = 0; i < Math.min(most, seats.length); i++) {
      try { const got = await ask(seats[(from + i) % seats.length]); if (got) return got; } catch { /* the next */ }
    }
    from = seats.length ? (from + most) % seats.length : 0;
    return null;
  };
}
