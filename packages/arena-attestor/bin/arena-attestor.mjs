#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE ATTESTOR DAEMON: one attestor of one period market, run as a unit.
//
//   node packages/arena-attestor/bin/arena-attestor.mjs --name A --key <pkcs8 or 32-byte seed file> \
//     --sources coinbase,kraken,bitstamp --game btc-updown-15m --seats <url,url> --peers <url,url> \
//     --attestors <hex,hex,hex> --threshold 2 --port 21661 --log <file.jsonl>
//
// Every 10 s: a reading of its sources (their median, whole cents). Every 5 s: the seats' rounds of the game; each round
// whose window ended (the period before its entry close) gets this attestor's word once - signed or "signs nothing" -
// served at GET /attestation?round=; the other attestors' words are pulled, and with the threshold of signatures over one
// body the attestation goes to every seat (POST /outcome), again until each seat holds it. One line per event in the log.
//   --seats / --nodes: where it STARTS (kanban #3971, spec §25A.5) - any nodes, trusted for nothing. The seats of each round are taken from
//   the round's own census (src/seat-discovery.js: its committee built as a page builds it), and the census's nodes join the ones its
//   rounds are listed from; --census-seats 0 keeps to the start list alone (the 1.9 daemon).
//   --mode value: a SCALAR market's attestor (feature 8): it signs the value it observed - the 60 s average at the
//   window's end, whole cents (the market's unit must be cents) - as a value attestation, and POST /outcome takes that kind too.
import http from 'node:http';
import { readFileSync, appendFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { readSources } from '../src/sources.js';
import { seatDiscovery, pageCommitteeOf, statusNodes } from '../src/seat-discovery.js';
import { attestorKey, attestWindow, attestValue, combine, wordToJson, wordFromJson, marketsToAttest, marketVersions, roundCloseOf } from '../src/attestor.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { decodeManifest, gameIdOf } from '../../arena-protocol/src/manifest.js';
import { UP_DOWN_AVERAGE_MS } from '../../arena-protocol/src/up-down.js';

const arg = (name, dflt = null) => { const i = process.argv.indexOf(`--${name}`); return i > 1 ? process.argv[i + 1] : dflt; };
const NAME = arg('name', 'A');
const attestor = attestorKey(readFileSync(arg('key')));
const SOURCES = String(arg('sources', 'coinbase,kraken,bitstamp')).split(',');
const GAME = arg('game', 'btc-updown-15m');
// the market by its id (hex) - its name alone also matches an older manifest of the same name
// --game-id: one id, or several comma-separated - the v1 and v2 markets of one game side by side (2026.0.2); every other version a
// seat hosts whose manifest names this attestor's key is attested too (marketsToAttest)
const GAME_IDS = String(arg('game-id') || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
const PERIOD_MS = BigInt(arg('period-ms', '900000'));
const START = [...new Set([...String(arg('seats', '')).split(','), ...String(arg('nodes', '')).split(',')].map((x) => x.trim().replace(/(?<!\/)\/+$/, '')).filter(Boolean))];
const PEERS = String(arg('peers', '')).split(',').filter(Boolean);
const ATTESTORS = String(arg('attestors', '')).split(',').filter(Boolean);
const THRESHOLD = Number(arg('threshold', '2'));
const MODE = arg('mode', 'outcome');
if (MODE !== 'outcome' && MODE !== 'value') throw new Error('--mode outcome (an Up/Down market) or value (a scalar market)');
const PORT = Number(arg('port', '21661'));
const LOG = arg('log');
const SAMPLE_MS = Number(arg('sample-ms', '10000'));
// AS LONG AS THE LONGEST LEGAL WINDOW NEEDS (kanban #3303, audit attest-a5-2-1; the #2406 fix of the drawn seat, drawn-attestor.js KEEP_MS): a market
// may run on any period a day divides (manifest.js seriesPeriodFits), and the price to beat is the reading in force a minute before its window's
// START - with 2 h a 3 h market's was pruned before its close, the daemon signed nothing and every round went VOID. A day + the hour it signs in +
// the minute before the start: one reading every --sample-ms (8,900 rows at 10 s)
const KEEP_MS = Math.max(2 * 3600 * 1000, 24 * 3600 * 1000 + 3600 * 1000 + Number(UP_DOWN_AVERAGE_MS));
// THE READINGS ON DISK (measured 2026-10-13: a restart at 10:02:58Z signed nothing for the window that began at 10:00Z -
// "no reading a minute before the window's start" - its start reading lived only in the old process's memory): every median is
// kept in --samples-file (default: the log beside it, .samples), and read back at start, so a restart loses no window
const SAMPLES_FILE = arg('samples-file', LOG ? `${LOG}.samples` : null);

const CENSUS_SEATS = arg('census-seats', '1') !== '0';
const log = (o) => { const line = JSON.stringify({ at: new Date().toISOString(), attestor: NAME, ...o }, (k, v) => (typeof v === 'bigint' ? String(v) : v)); console.log(line); if (LOG) appendFileSync(LOG, line + '\n'); };
if (!ATTESTORS.includes(toHex(attestor.pubkey))) { log({ step: 'refused', why: `this key ${toHex(attestor.pubkey).slice(0, 16)} is not one of the market's attestors` }); process.exit(2); }

// THE NODES AND EACH ROUND'S SEATS (kanban #3971): the start list, then what the rounds' checked censuses name
const discovery = seatDiscovery({ start: START, committeeOf: CENSUS_SEATS ? pageCommitteeOf : async () => ({ ok: false, why: 'census seats are off (--census-seats 0)' }), log });
const nodesNow = () => (CENSUS_SEATS ? discovery.nodes() : START);
const samples = [];                    // { atMs, price } - this attestor's medians
let samplesFromDisk = 0;
if (SAMPLES_FILE && existsSync(SAMPLES_FILE)) {
  try {
    const now = BigInt(Date.now());
    for (const x of JSON.parse(readFileSync(SAMPLES_FILE, 'utf8'))) {
      const atMs = BigInt(x.atMs);
      if (Number(now - atMs) <= KEEP_MS) samples.push({ atMs, price: x.big ? BigInt(x.price) : Number(x.price) });
    }
    samplesFromDisk = samples.length;
  } catch (e) { console.error(`[attestor] the readings on disk did not read: ${e.message}`); }
}
const keepSamples = () => {
  if (!SAMPLES_FILE) return;
  try {
    writeFileSync(`${SAMPLES_FILE}.tmp`, JSON.stringify(samples.map((x) => ({ atMs: String(x.atMs), price: String(x.price), big: typeof x.price === 'bigint' }))));
    renameSync(`${SAMPLES_FILE}.tmp`, SAMPLES_FILE);
  } catch (e) { console.error(`[attestor] the readings were not kept on disk: ${e.message}`); }
};
const words = new Map();               // round hex -> this attestor's word (or { none: why })
const wordsPosted = new Set();         // `${round}|${seat}|${signature}`: this word taken by that seat (kanban #3971)
const posted = new Map();              // round hex -> Set of seats that hold its attestation
// A SEAT THAT HOLDS NO SUCH ROUND (2026-10-20 "Also fix this" - measured: the test host-only rounds went to the 7 second-host seats every
// 5 s, 7,834 refusals "404 this node holds no such round" in attestor A's log): asked again only after NO_ROUND_RETRY_MS, logged once
const NO_ROUND_RETRY_MS = Number(arg('no-round-retry-ms', '300000'));
const noRound = new Map();             // round hex -> Map seat -> ms it is asked again
// ONE LINE PER SEAT'S REFUSAL OF A ROUND (kanban #4154, audit #4138 q90-longrun-attest-1): a seat answering every POST /outcome with a
// 500 put a 'post refused' line in --log every 5 s tick for each of its rounds until the prune (~192 MiB a day from one seat); a refusal
// is logged again only when the seat's answer (status and text) changes. round hex -> Map seat -> the answer last logged
const refusedSaid = new Map();
const sample = async () => {
  const r = await readSources(SOURCES);
  const atMs = BigInt(Date.now());
  if (r.median !== null) samples.push({ atMs, price: r.median });
  while (samples.length && Number(atMs - samples[0].atMs) > KEEP_MS) samples.shift();
  if (r.median !== null) keepSamples();
  if (r.median === null) log({ step: 'no reading', sources: r.sources });
};

// A SEAT'S OR PEER'S ANSWER, READ UP TO A CAP (kanban #2457): GET /games, GET /rounds and the peers' GET /attestation were read whole
// with r.json(), so one seat of --seats (or one peer) could answer millions of rows: the daemon buffered and JSON-parsed them all before
// the SEAT_ROWS cut, ran out of heap and died on every tick - no attestation, every round VOID. Now a Content-Length over the cap is
// refused unread and the stream is cancelled once it passes the cap; such a seat or peer counts as not answered.
const ROUNDS_ANSWER_BYTES = 256 * 1024;
const GAMES_ANSWER_BYTES = 4 * 1024 * 1024;
const WORD_ANSWER_BYTES = 64 * 1024;
// kanban #2702 (#1489 r4-attest-11): the round's contract (GET /round), a series template and a seat's answer to POST /outcome were still
// read whole (arrayBuffer / text) - one seat streamed 256 MiB into the daemon for one made-up round, 32 at once. Each is capped now.
const CONTRACT_ANSWER_BYTES = 64 * 1024;
async function cappedJson(r, cap) { return JSON.parse((await cappedBytes(r, cap)).toString('utf8')); }
async function cappedBytes(r, cap) {
  const said = Number(r.headers.get('content-length'));
  if (said > cap) { try { await r.body?.cancel(); } catch { /* dropped */ } throw Object.assign(new Error(`its answer is ${said} bytes, more than ${cap}`), { tooBig: true }); }
  if (!r.body) throw new Error('its answer has no body');
  const reader = r.body.getReader();
  const parts = []; let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > cap) { reader.cancel().catch(() => {}); throw Object.assign(new Error(`its answer passed ${cap} bytes`), { tooBig: true }); }
    parts.push(value);
  }
  return Buffer.concat(parts);
}

// EVERY VERSION OF THE MARKET THAT NAMES THIS KEY (marketsToAttest): the seats' /games, read again each minute - with --game-id
// the listed ids are kept beside them; without it and before the first read, the game's name alone matches, as before
let marketIds = new Set(GAME_IDS);
let marketsReadMs = 0;
const MARKETS_EVERY_MS = Number(arg('markets-every-ms', '60000'));
let versions = [];                     // [{ id, version }] of the seats' listing, oldest first
let listed = false;
const periods = new Map();             // market id hex -> its manifest's roundPeriodMs (0n: no grid)
const manifestsById = new Map();       // market id hex -> its decoded manifest: the keys and threshold its rounds combine by (kanban #2635)
const readMarkets = async () => {
  if (Date.now() - marketsReadMs < MARKETS_EVERY_MS) return;
  const games = [];
  let read = 0;
  // every seat at once (kanban #1891): one seat that never answers costs one timeout, not one per seat after it
  await Promise.all(nodesNow().map(async (seat) => {
    try {
      const r = await fetch(`${seat}/games`, { signal: AbortSignal.timeout(8000) });
      if (!r.ok) return;
      games.push(...((await cappedJson(r, GAMES_ANSWER_BYTES)).games || [])); read++; // kanban #2457: capped
    } catch { /* the other seats */ }
  }));
  if (!read) return;
  marketsReadMs = Date.now();
  const key = toHex(attestor.pubkey);
  const next = marketsToAttest({ games, name: GAME, key, mode: MODE, ids: GAME_IDS });
  versions = marketVersions({ games, name: GAME, key, mode: MODE, ids: GAME_IDS });
  // each version's own grid (its manifest's roundPeriodMs) - a close off it is no round of the market (kanban #1705); only of a
  // market believed above (kanban #2080: a forged manifest's grid is no grid of this market's) - a grid of a market no longer
  // believed is dropped with it
  for (const id of [...periods.keys()]) if (!next.has(id)) periods.delete(id);
  for (const id of [...manifestsById.keys()]) if (!next.has(id)) manifestsById.delete(id);
  for (const g of games) { try { const m = decodeManifest(fromHex(String(g.manifest))); const id = toHex(gameIdOf(m)); if (next.has(id)) { periods.set(id, m.roundPeriodMs); manifestsById.set(id, m); } } catch { /* not a manifest */ } }
  const added = [...next].filter((id) => !marketIds.has(id));
  const dropped = [...marketIds].filter((id) => !next.has(id));
  // THE WHOLE LIST at the first read and on every change, the latest version named
  if (added.length || dropped.length || !listed) log({ step: 'markets', of: next.size, latest: versions.at(-1) || null, added, dropped, versions });
  listed = true;
  marketIds = next;
};
const ofThisMarket = (x) => (marketIds.size ? marketIds.has(String(x.game.id).toLowerCase()) : x.game.name === GAME);

// THE ROUND'S CLOSE IS ITS CONTRACT'S, NEVER ONE SEAT'S WORD (kanban #1489 / #1705, refute of fix:attest:3 9a2c0df4c): every seat's
// listing is read (not the first that answers - one seat omitting a round no longer keeps it from its word either), and a round's
// close is taken from contract bytes some seat serves that hash to the round's id (attestor.js roundCloseOf - for a series round,
// the template's derivation too). Before, the FIRST seat's unsigned entryCloseMs fixed the window, the word was signed ONCE per
// round and never redone: a seat listing a shifted close made this attestor sign another window, every seat refused it (observed_at
// is not the window's end), and the round went VOID - a refund the lying seat could choose after watching the price. Only when no
// seat serves the round's contract is a listed close used - and then only while every seat listing the round names the same one,
// and the word is SIGNED AGAIN whenever that close changes: a lie can no longer fix the round's word for good.
// AND, AS #1613: each seat's rows of this market are cut to SEAT_ROWS, and each seat answers for at most SEAT_WORDS_PER_HOUR new words
// (roundMeta below) - a seat serving contracts for made-up rounds of the market spends only its own budget, never the honest seats'.
const SEAT_ROWS = 64;
const SEAT_WORDS_PER_HOUR = 256;
const CONTRACT_RETRY_MS = Number(arg('contract-retry-ms', '30000'));
const closes = new Map();              // round hex -> { closeMs } believed from its contract (never changes: the bytes are the round)
const closeTried = new Map();          // round hex -> ms its contract was last asked for, while none verified
const noClose = new Set();             // round hex: logged once as having no close to sign
// ONE LINE PER SEAT'S UNBELIEVED CONTRACT OF A ROUND (kanban #4696, audit a20 c1-longrun-attest-1): a seat listing 64 rounds of the
// market and answering GET /round with junk put a 'contract not believed' line in --log every CONTRACT_RETRY_MS for each of them (~50 MB
// a day from one seat). As refusedSaid (#4154): logged again only when that seat's answer about the round changes. The contract is still
// asked for (an honest seat may serve it later). round hex -> Map seat -> the answer last logged
const contractSaid = new Map();
const sayContract = (round, seat, answer, line) => {
  const said = contractSaid.get(round) || new Map();
  if (said.get(seat) === answer) return;
  said.set(seat, answer); contractSaid.set(round, said); log(line);
};
const getJson = async (u, cap = ROUNDS_ANSWER_BYTES) => { const r = await fetch(u, { signal: AbortSignal.timeout(8000) }); if (!r.ok) return null; return cappedJson(r, cap); };   // kanban #2457: every answer read up to a cap
// ONLY THIS MARKET'S ROUNDS ARE ASKED (kanban #7264): a seat's whole listing - every game it hosts, each row with its drawn keys - passed the
// cap (600-800 KB measured live), so every honest seat was dropped at once and no round of the market was seen. Its ids in groups of 16 (the
// seat takes at most 16 an ask), the committee as `drawn` only (compact=1 - nothing read here changes). No id known yet: every game, as before.
// A seat that does not know `games=` answers every ask with everything, and counts as before while that is under the cap.
const LIST_GAMES_MOST = 16;
const listingAsks = () => {
  const ids = [...marketIds];
  if (!ids.length) return ['/rounds?next=16&compact=1'];
  const asks = [];
  for (let i = 0; i < ids.length; i += LIST_GAMES_MOST) asks.push(`/rounds?next=16&compact=1&games=${ids.slice(i, i + LIST_GAMES_MOST).join(',')}`);
  return asks;
};
const tooBigSaid = new Set();          // seats whose listing was dropped for its size, logged once each (kanban #7264)
// a seat's rows of this market, each round once, in the listing's own order (by start); an ask that fails leaves the others standing
const listedBySeat = async (seat) => {
  const asks = listingAsks();
  const rows = new Map();
  await Promise.all(asks.map(async (ask) => {
    try {
      const j = await getJson(`${seat}${ask}`, ROUNDS_ANSWER_BYTES);   // kanban #2457: capped
      if (!j) return;
      let kept = 0;
      for (const x of Array.isArray(j) ? j : j.rounds || []) {
        // entryCloseMs is decimal ms (a string on the wire)
        if (!x || !x.game || !ofThisMarket(x) || !/^[0-9a-f]{64}$/i.test(String(x.id)) || !/^[0-9]{1,16}$/.test(String(x.entryCloseMs))) continue;
        rows.set(String(x.id).toLowerCase(), x);
        if (++kept > SEAT_ROWS) break;
      }
    } catch (e) {
      if (e.tooBig && !tooBigSaid.has(seat)) { tooBigSaid.add(seat); log({ step: 'listing dropped for its size', seat, why: e.message }); }
    }
  }));
  const all = [...rows];
  // several asks came back side by side: put in order again, so the cut below keeps the soonest as one listing did
  if (asks.length > 1) all.sort(([, a], [, b]) => (String(a.startTime) < String(b.startTime) ? -1 : String(a.startTime) > String(b.startTime) ? 1 : 0));
  return all.slice(0, SEAT_ROWS);   // (kanban #1613)
};
const roundsOfGame = async () => {
  await readMarkets();
  const byId = new Map();              // round hex -> Map seat -> listed close
  await Promise.all(nodesNow().map(async (seat) => {
    // THE NEXT 16 OF EACH SERIES, NOT EVERY ROUND (2026-10-12 "Bring down test-host CPU usage back to 12"):
    // the full listing every 5 s made a seat sign all its ~2,400 rows each 45 s window - 4,800 signatures a window, its
    // listing-sign worker at ~42 % (measured 16:02Z on seat 3). A market's rounds whose window ended within the hour are a
    // handful, kept in the listing's closed tally.
    for (const [id, x] of await listedBySeat(seat)) {
      // EACH SEAT'S OWN (close, game) PAIR (kanban #2080): not the game label of whichever seat answered first
      if (!byId.has(id)) byId.set(id, { listedBy: new Map() });
      byId.get(id).listedBy.set(seat, { close: BigInt(x.entryCloseMs), gameId: String(x.game.id || '').toLowerCase() });
    }
  }));
  return [...byId].map(([id, v]) => ({ id, ...v }));
};
// NO SEAT CAN STALL ANOTHER ROUND'S WORD (kanban #1891, #1489, refute of 3285179cc): the contracts were asked for one round after
// another, one seat after another, inside the single tick (8 s each, `now` taken once at its start) - one seat listing N fake rounds
// of the market it never serves pushed every tick to 8*N s, the real round's word past `window.endMs + 1 h` (never signed: VOID),
// a refund that seat could turn on just before the close, after watching the price. Now:
//  - a round's contract is asked of every seat AT ONCE, the first verified answer wins (firstOf) - its template likewise;
//  - each round is handled on its own (handleRound, one at a time per round, never awaited by the tick): a slow seat, contract
//    or POST /outcome holds back only the round it is about, and each round takes its own `now`;
//  - a round with no verified contract is asked about only while one of its listed closes is on the market's grid and inside the
//    signing hour, and each seat's listing gets at most UNVERIFIED_PER_SEAT such rounds at a time (the latest closes first): a
//    seat that lists hundreds of fakes spends only its own share, a round an honest seat lists is taken on that seat's share.
const UNVERIFIED_PER_SEAT = Number(arg('unverified-per-seat', '32'));
const HOUR = 3600000n;
// the first non-null answer of fn over items, all asked at once; null once every one answered null (or failed)
const firstOf = (items, fn) => new Promise((resolve) => {
  let left = items.length, done = false;
  if (!left) return resolve(null);
  for (const it of items) {
    Promise.resolve().then(() => fn(it)).catch(() => null).then((v) => {
      left--;
      if (done) return;
      if (v) { done = true; resolve(v); } else if (!left) { done = true; resolve(null); }
    });
  }
});
// one seat's contract for the round, verified (attestor.js roundCloseOf), or null
const contractFrom = async (seat, r) => {
  const x = await fetch(`${seat}/round?id=${r.id}`, { signal: AbortSignal.timeout(8000) });
  if (!x.ok) return null;
  const bytes = new Uint8Array(await cappedBytes(x, CONTRACT_ANSWER_BYTES));   // kanban #2702
  let got = roundCloseOf({ id: r.id, contract: bytes, marketIds });
  if (!got.ok && got.seriesId) {
    const t = await firstOf([seat, ...nodesNow().filter((s) => s !== seat)], async (s2) => {
      const y = await fetch(`${s2}/series-template?id=${got.seriesId}`, { signal: AbortSignal.timeout(8000) });
      if (!y.ok) return null;
      const k = roundCloseOf({ id: r.id, contract: bytes, seriesLine: (await cappedBytes(y, CONTRACT_ANSWER_BYTES)).toString('utf8'), marketIds });
      return k.ok ? k : null;
    });
    if (t) got = t;
  }
  if (!got.ok) { sayContract(r.id, seat, `not believed ${String(got.why).slice(0, 200)}`, { step: 'contract not believed', round: r.id, seat, why: got.why }); return null; }   // kanban #4696
  const p = periods.get(got.gameId) || 0n;
  if (p > 0n && got.closeMs % p !== 0n) { sayContract(r.id, seat, `off the grid ${got.closeMs}/${p}`, { step: 'contract off the grid', round: r.id, seat, closeMs: got.closeMs, periodMs: p }); return null; }
  return { ...got, bytes };
};
// the round's close: its contract's, else the one close every seat listing it agrees on, else none (signs nothing yet)
const closeOfRound = async (r) => {
  const known = closes.get(r.id);
  if (known) return { closeMs: known.closeMs, gameId: known.gameId, from: 'contract' };
  // only a round whose window may have ended is worth asking about: its listed closes are all this attestor has before
  const nowMs = BigInt(Date.now());
  const due = [...r.listedBy.values()].some(({ close }) => nowMs >= close + BigInt(SAMPLE_MS));
  if (due && Date.now() - (closeTried.get(r.id) || 0) >= CONTRACT_RETRY_MS) {
    closeTried.set(r.id, Date.now());
    const got = await firstOf([...r.listedBy.keys(), ...nodesNow().filter((s) => !r.listedBy.has(s))], (seat) => contractFrom(seat, r));
    if (got) {
      closes.set(r.id, { closeMs: got.closeMs, gameId: got.gameId, bytes: got.bytes }); closeTried.delete(r.id);
      const liars = [...r.listedBy].filter(([, l]) => l.close !== got.closeMs || l.gameId !== got.gameId).map(([s]) => s);
      if (liars.length) log({ step: 'listed close is not the contract\'s', round: r.id, contract: got.closeMs, seats: liars });
      return { closeMs: got.closeMs, gameId: got.gameId, from: 'contract' };
    }
  }
  // no contract: a listed close only while every seat listing the round names the same close AND the same game (kanban #2080)
  const pairs = [...new Set([...r.listedBy.values()].map((l) => `${l.close}/${l.gameId}`))];
  if (pairs.length === 1) { const only = [...r.listedBy.values()][0]; return { closeMs: only.close, gameId: only.gameId, from: 'listing' }; }
  // SEATS DISAGREE (kanban #2647, audit #1489 r1-attest-1): one seat listing a shifted close made the round unsigned (VOID) - or, read
  // first, signed on its window. A (close, game) pair listed by more than half of ALL configured seats is the round's; else none
  // THE CONFIGURED SEATS ONLY (kanban #3971): the nodes learned from censuses are any bonded nodes, so their listings get no vote here -
  // the majority is of the start list, as in 1.9; a round whose contract is served is decided by its bytes alone
  const votes = new Map();
  for (const [s, l] of r.listedBy) { if (!START.includes(s)) continue; const k = `${l.close}/${l.gameId}`; votes.set(k, { n: (votes.get(k)?.n || 0) + 1, l }); }
  const top = [...votes.values()].find((v) => v.n * 2 > START.length);
  if (!top) return { closeMs: null, why: `the seats list ${pairs.length} (close, game) pairs for it, none by a majority of the ${START.length} seats, and none serves its contract` };
  log({ step: 'listed close by majority', round: r.id, closeMs: top.l.close, seats: top.n, of: START.length });
  return { closeMs: top.l.close, gameId: top.l.gameId, from: 'listing' };
};

// THE ROUNDS WORTH WORK THIS TICK: every round whose close is known from its contract or that holds a word; of the others, only
// a round that is due, inside the signing hour and on the market's grid by some seat's listing - at most UNVERIFIED_PER_SEAT of
// them per listing seat, the latest closes first (a round is taken on the first of its seats with room left)
// EACH SEAT'S PAIR ON ITS OWN (kanban #2080, #1489, refute 4 of fix:attest:3): the round's game was the label of the first seat
// that answered, and every seat's close was checked against THAT game's grid - one seat labelling the real round with a forged
// version of the market (a day grid) put every honest close off the grid, and the round was never asked about. Now a round is kept
// when ANY listing seat's own (close, game) is due, in the hour and on that game's grid, and it is charged to such a seat's share:
// a seat's label decides nothing about another seat's listing.
const capped = new Set();              // seats logged once as listing more unverified rounds than their share
const roundsToWork = (rounds) => {
  const nowMs = BigInt(Date.now());
  const out = [];
  const open = [];
  for (const r of rounds) {
    if (closes.has(r.id) || words.has(r.id)) { out.push(r); continue; }
    const ok = [...r.listedBy].filter(([, { close: c, gameId }]) => {
      const gp = periods.get(gameId);
      return nowMs >= c + BigInt(SAMPLE_MS) && nowMs < c + HOUR && !(typeof gp === 'bigint' && gp > 0n && c % gp !== 0n);
    });
    if (!ok.length) continue;
    open.push({ r, seats: ok.map(([s]) => s), latest: ok.map(([, l]) => l.close).reduce((a, b) => (b > a ? b : a)) });
  }
  open.sort((a, b) => (a.latest > b.latest ? -1 : a.latest < b.latest ? 1 : 0));
  const used = new Map();
  for (const { r, seats } of open) {
    const seat = seats.find((s) => (used.get(s) || 0) < UNVERIFIED_PER_SEAT);
    if (seat === undefined) {
      for (const s of seats) if (!capped.has(s)) { capped.add(s); log({ step: 'seat lists too many unverified rounds', seat: s, share: UNVERIFIED_PER_SEAT }); }
      continue;
    }
    used.set(seat, (used.get(seat) || 0) + 1);
    out.push(r);
  }
  return out;
};

// round hex -> { closeMs, by: the seat whose budget it spent } (kanban #1613): the words, posted, noRound and closes maps keep a round
// for KEEP_ROUND_MS after its window's end and no longer (no word is signed past the hour; the rest is for late peer pulls)
const roundMeta = new Map();
const KEEP_ROUND_MS = 2n * HOUR;
const prune = (now) => {
  for (const [id, m] of roundMeta) {
    if (now < m.closeMs + KEEP_ROUND_MS) continue;
    roundMeta.delete(id); words.delete(id); posted.delete(id); noRound.delete(id); closes.delete(id); closeTried.delete(id); refusedSaid.delete(id); contractSaid.delete(id);
  }
};
const busy = new Set();                // round hex: being handled (one handleRound per round at a time)
let ticking = false;
const tick = async () => {
  if (ticking) return;
  ticking = true;
  let rounds;
  prune(BigInt(Date.now()));
  try { rounds = roundsToWork(await roundsOfGame()); } finally { ticking = false; }
  for (const r of rounds) {
    if (busy.has(r.id)) continue;
    busy.add(r.id);
    handleRound(r).catch((e) => log({ step: 'round failed', round: r.id, why: e.message })).finally(() => busy.delete(r.id));
  }
  if (closes.size > 5000) closes.clear();
  if (closeTried.size > 5000) closeTried.clear();
  if (contractSaid.size > 5000) contractSaid.clear();   // kanban #4696: bounded like closeTried (rounds never verified have no roundMeta)
  if (noClose.size > 5000) noClose.clear();
};
const handleRound = async (r) => {
  const c = await closeOfRound(r);
  if (c.closeMs === null) {
    if (!noClose.has(r.id)) { noClose.add(r.id); log({ step: 'no close', round: r.id, why: c.why }); }
    // a word signed for a close the seats no longer agree on is not served on as this round's
    if (words.has(r.id) && words.get(r.id).from !== 'contract') { words.delete(r.id); posted.delete(r.id); }
    return;
  }
  noClose.delete(r.id);
  // THE MARKET'S OWN GRID, when its manifest names one; else --period-ms as before
  const gp = periods.get(c.gameId);
  const period = typeof gp === 'bigint' && gp > 0n ? gp : PERIOD_MS;
  if (c.from === 'listing' && typeof gp === 'bigint' && gp > 0n && c.closeMs % gp !== 0n) {
    if (!noClose.has(r.id)) { noClose.add(r.id); log({ step: 'listed close off the grid', round: r.id, closeMs: c.closeMs, periodMs: gp }); }
    return;
  }
  const window = { startMs: c.closeMs - period, endMs: c.closeMs };
  // a word signed for ANOTHER close (one seat's listing, since corrected or since read from the contract) is signed again
  const had = words.get(r.id);
  if (had && had.closeMs !== c.closeMs) {
    log({ step: 'signs again', round: r.id, was: had.closeMs, close: c.closeMs, from: c.from });
    words.delete(r.id); posted.delete(r.id);
  }
  // ONE WORD PER ROUND AND CLOSE, once its window ended and the reading at its end is in (one sample period after it) - `now`
  // is this round's own, taken once its close is known (kanban #1891)
  const now = BigInt(Date.now());
  if (!words.has(r.id) && now >= window.endMs + BigInt(SAMPLE_MS) && now < window.endMs + HOUR) {
    // kanban #1613: the word is charged to one seat that listed the round and has budget left; none left -> no word
    const spent = new Map();
    for (const m of roundMeta.values()) spent.set(m.by, (spent.get(m.by) || 0) + 1);
    const by = [...r.listedBy.keys()].find((seat) => (spent.get(seat) || 0) < SEAT_WORDS_PER_HOUR);
    if (by === undefined) return;
    roundMeta.set(r.id, { closeMs: c.closeMs, by });
    // kanban #3049: a window counts only if read - three readings of this daemon's interval at most between two
    const w = (MODE === 'value' ? attestValue : attestWindow)({ samples, roundId: fromHex(r.id), window, attestor, gapMs: BigInt(3 * SAMPLE_MS) });
    words.set(r.id, w.ok ? { ...w, closeMs: c.closeMs, from: c.from } : { none: w.why, closeMs: c.closeMs, from: c.from });
    log(w.ok ? { step: 'signed', round: r.id, from: c.from, window: { start: new Date(Number(window.startMs)).toISOString(), end: new Date(Number(window.endMs)).toISOString() },
      ...(MODE === 'value' ? { value: w.value } : { priceToBeat: w.priceToBeat, endPrice: w.endPrice, outcome: w.label }),
      samples: samples.filter((s) => s.atMs >= window.startMs - 60000n && s.atMs < window.endMs).length }
      : { step: 'signs nothing', round: r.id, why: w.why });
  }
  const mine = words.get(r.id);
  if (!mine || mine.none) return;
  // THE ROUND'S SEATS (kanban #3971, spec §25A.5): its drawn nodes by its checked census, beside the start list and every node listing it
  // (a round whose committee is not built yet - or cannot be - goes where the 1.9 daemon sent it); the census is read once per round, in
  // the background: a post never waits for it (a market's deadline, kanban #1787) - the drawn seats get it on the next tick
  const known = closes.get(r.id);
  const drawn = discovery.seatsOf(r.id) || [];
  if (!discovery.seatsOf(r.id) && CENSUS_SEATS && known && known.bytes) discovery.learnRound(r.id, known.bytes).catch(() => null);
  const SEATS = [...new Set([...drawn, ...START, ...r.listedBy.keys()])];
  const held = posted.get(r.id) || new Set();
  const absent = noRound.get(r.id) || new Map();
  if (SEATS.every((seat) => held.has(seat) || (absent.get(seat) || 0) > Date.now())) return;
  // THE ATTESTORS MEET THROUGH THE ROUND'S SEATS (ruling 12044 on kanban #3971, §25A.5): this word posted to every seat of the round (POST
  // /attestation-word - a seat takes it only signed by a key the manifest pins, and hands it on to the round's other seats), the others' read
  // there (GET /attestation-word `words`); --peers is only a hint beside them. No attestor needs another's address.
  const wordText = JSON.stringify(wordToJson(mine));
  const fromSeats = await Promise.all(SEATS.map(async (seat) => {
    if (!wordsPosted.has(`${r.id}|${seat}|${mine.signature}`)) {
      try { const x = await fetch(`${seat}/attestation-word?round=${r.id}`, { method: 'POST', body: wordText, headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(5000) });
        if (x.status === 200 || x.status === 201) wordsPosted.add(`${r.id}|${seat}|${mine.signature}`); } catch { /* the next tick */ }
    }
    try { const x = await fetch(`${seat}/attestation-word?round=${r.id}`, { signal: AbortSignal.timeout(5000) }); if (!x.ok) return [];
      const j = await cappedJson(x, WORD_ANSWER_BYTES); return Array.isArray(j && j.words) ? j.words.slice(0, 64).map(wordFromJson).filter(Boolean) : []; } catch { return []; }
  }));
  if (wordsPosted.size > 20000) wordsPosted.clear();
  // THE OTHER ATTESTORS' WORDS, and the attestation once the threshold of them sign one body
  const theirs = await Promise.all(PEERS.map(async (p) => {
    try { const x = await fetch(`${p}/attestation?round=${r.id}`, { signal: AbortSignal.timeout(5000) }); return x.ok ? wordFromJson(await cappedJson(x, WORD_ANSWER_BYTES)) : null; } catch { return null; }
  }));
  const all = [mine, ...theirs.filter(Boolean), ...fromSeats.flat()];
  // kanban #2635 (bypass of #1487): by the attestors of the version the round's contract names - a key that version dropped is no
  // signer of its rounds, its valid word left out; the --attestors / --threshold flags only for a market whose manifest was not read
  const att = combine(all, { attestors: ATTESTORS, threshold: THRESHOLD, manifest: manifestsById.get(c.gameId) || null, roundId: r.id });   // kanban #4517
  if (!att) return;
  // every seat at once (kanban #1891): a seat that holds a POST open delays no other seat
  await Promise.all(SEATS.map(async (seat) => {
    if (held.has(seat) || (absent.get(seat) || 0) > Date.now()) return;
    try {
      const x = await fetch(`${seat}/outcome?round=${r.id}`, { method: 'POST', body: att.bytes, signal: AbortSignal.timeout(8000) });
      const text = (await cappedBytes(x, WORD_ANSWER_BYTES).catch(() => Buffer.from(''))).toString('utf8').trim();   // kanban #2702: capped
      if (x.status === 201 || x.status === 200) { held.add(seat); log({ step: 'posted', round: r.id, seat, status: x.status, signers: att.signers, ...(MODE === 'value' ? { value: att.body.value } : { outcome: att.body.outcome }),
        words: all.map((w) => ({ key: w.key.slice(0, 8), ...(MODE === 'value' ? { value: w.body.value } : { outcome: w.body.outcome }) })) }); }
      else if (x.status === 404) {
        if (!absent.has(seat)) log({ step: 'seat holds no such round', round: r.id, seat, again: `in ${NO_ROUND_RETRY_MS / 1000} s` });
        absent.set(seat, Date.now() + NO_ROUND_RETRY_MS); noRound.set(r.id, absent);
      } else {
        const said = refusedSaid.get(r.id) || new Map(), answer = `${x.status} ${text.slice(0, 200)}`;
        if (said.get(seat) !== answer) { said.set(seat, answer); refusedSaid.set(r.id, said); log({ step: 'post refused', round: r.id, seat, status: x.status, why: text.slice(0, 200) }); }
        // a seat that says the word is of another window: its contract is asked for again at once (never a reason to stop)
        if (/another window/.test(text) && !closes.has(r.id)) closeTried.delete(r.id);
      }
    } catch (e) {
      // kanban #4541: a seat that cuts (or times out) every POST /outcome logged 'post failed' each 5 s tick per round (~95 MiB/day of
      // --log from one seat); like a refusal (#4154), a failure is logged again only when its text changes (same map, cleared by prune)
      const said = refusedSaid.get(r.id) || new Map(), answer = `failed ${String(e?.message).slice(0, 200)}`;
      if (said.get(seat) !== answer) { said.set(seat, answer); refusedSaid.set(r.id, said); log({ step: 'post failed', round: r.id, seat, why: e?.message }); }
    }
  }));
  // a word signed again meanwhile keeps its own (fresh) set
  if (words.get(r.id) === mine) posted.set(r.id, held);
};

// NO REQUEST ENDS THE ATTESTOR (kanban #3048, as the faucet's #2284): a last guard logs anything that escapes a handler instead of ending
// the process - its words, posted sets and the market's attestation with them
process.on('uncaughtException', (e) => { log({ step: 'uncaught, kept running', why: String((e && e.stack) || e).slice(0, 2000) }); });
process.on('unhandledRejection', (e) => { log({ step: 'unhandled rejection, kept running', why: String((e && e.stack) || e).slice(0, 2000) }); });
http.createServer((req, res) => {
  // kanban #3048: a request target that is no URL (`GET //[`) threw here, outside any try, and ended the daemon (exit 1) - every word lost
  let url; try { url = new URL(req.url, 'http://x'); } catch { res.writeHead(400, { 'content-type': 'text/plain' }); return res.end('that request target is no URL'); }
  if (req.method === 'GET' && url.pathname === '/attestation') {
    const w = words.get(String(url.searchParams.get('round') || ''));
    if (!w || w.none) { res.writeHead(404, { 'content-type': 'text/plain' }); return res.end(w ? `signs nothing: ${w.none}` : 'no word on that round yet'); }
    res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify(wordToJson(w)));
  }
  if (req.method === 'GET' && url.pathname === '/status') {
    const last = samples[samples.length - 1];
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ attestor: NAME, key: toHex(attestor.pubkey), sources: SOURCES, samples: samples.length, last: last ? { at: new Date(Number(last.atMs)).toISOString(), cents: String(last.price) } : null, words: words.size,
      // prepub K-27 (kanban #4877): a stranger sees the public nodes and a count of the rest, never the operator's internal addresses
      start: statusNodes(START, req.socket.remoteAddress).nodes, ...statusNodes(nodesNow(), req.socket.remoteAddress), censusSeats: CENSUS_SEATS,
      markets: { ids: [...marketIds], latest: versions.at(-1) || null, versions, readAt: marketsReadMs ? new Date(marketsReadMs).toISOString() : null } }));
  }
  res.writeHead(404); res.end();
})
  // kanban #3173/#3180 (refute of #3048): a listen that fails (EADDRINUSE on a restart whose port is still held, EACCES) ends the daemon
  // with exit 1 here, before the last guard above can swallow it - else it ran on with no /attestation and no /status, and its supervisor
  // never restarted it. The guard stays for what escapes a request handler.
  .on('error', (e) => { log({ step: 'http server failed, exiting', why: String((e && e.stack) || e).slice(0, 2000) }); process.exit(1); })
  .listen(PORT, '0.0.0.0', () => log({ step: 'up', port: PORT, mode: MODE, key: toHex(attestor.pubkey), sources: SOURCES, gameIds: GAME_IDS, readingsFromDisk: samplesFromDisk, seats: START, censusSeats: CENSUS_SEATS, peers: PEERS }));

await sample();
setInterval(() => sample().catch((e) => log({ step: 'sample failed', why: e.message })), SAMPLE_MS);
setInterval(() => tick().catch((e) => log({ step: 'tick failed', why: e.message })), 5000);
