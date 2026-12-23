// THE ARENA'S TRANSACTION EXPLORER, explorer.bitcoinarena.io (kanban #624, 2026-10-24: "each order that was executed gets a transaction
// id in upordown and in the account history. They point to explorer.bitcoinarena.io which records all transactions. They query nodes in the
// background for new transactions but maintains a local cache for faster loading. Also records the timing info we already display there and
// all relevant data. Also timings for all other apps."; "It should all be cached not be fetched from a node"; "You should do that for each
// tx not just on the fly"). A transaction's id is its entry id, the same at every seat.
//
//   every minute (cron)   each seat's GET /txs?full=1 over the last READ_BACK_MS: every transaction it holds with its whole record;
//                         merged across the seats and written to D1 (txs) for EVERY transaction, only where it changed
//   every minute (cron)   each seat's GET /payments: the gifts, zaps and items bought (kanban #683), each a row of its own kind
//   every minute (cron)   EVENT_SEATS seats' GET /liquidations, in turn: the arbitration set's liquidations and slashes (kanban #723), each a row
//   GET /api/recent       a page of them, newest first, from D1: ?app= &kind= &fed= &since= &q=, &before= / &after= a row's cursor (kanban #683)
//   GET /api/tx/<id>      from D1; one the minute has not read yet is read from the seats once and kept
//   /, /tx/<id>           the pages (www/), with what D1 holds built into the page, so they draw at once
//   GET /api/metrics      the Metrics page's figures (kanban #676): volume per day from D1, the protocol reserve and the websites' fees
//   /metrics              that page, its figures built in
//   GET /api/health       the Network health page's kept copy (kanban #686): every door that page asks, asked every minute (its own cron)
//   GET /api/played       played rounds per day, week and month, per game, real players apart from the owner and our bots (kanban #1090)
//   GET /api/reads        what each read last failed with and where the walk back stands (kanban #7021)
//   GET /api/totals       every round since the first one this explorer holds, per game: rounds, rounds settled, entries (kanban #1197; a count that only grows)
//   POST /api/mark        entry keys that are the owner's or a bot's, with the admin code (kanban #1090); the owner's address is kept (kanban #1414);
//                         bot entries alone with the mark code (the setting MARK_SHA256, kanban #6975); kind 'none' takes a mark back, admin code only
//   GET  /api/admin-ip    { admin }: whether the caller's address sent the admin code within 48 hours (kanban #1414, #1420)
//   POST /api/mark-ip     entry keys of a browser on an admin address, marked as the owner's without the code - only entries held here, never
//                         over another mark, with the address recorded (kanban #1414, #1420)
import { readHealth, HEALTH_CRON } from './health.js';

const SEATS = [1, 2, 3, 4, 5, 6, 7].map((i) => `https://tn4.bitcoin-arena.io/guardian-${i}`)
  .concat([1, 2, 3, 4, 5, 6, 7].map((i) => `https://tn4.bitcoin-arena.io/fed2-${i}`));
const PAGE = 200, PAGE_MAX = 1000;
const ASK_MS = 6000, READ_MS = 20000;
const READ_BACK_MS = 3 * 3600000;    // a transaction's record still changes until its round settles: read again for 3 h
const hex64 = /^[0-9a-f]{64}$/;
const seatName = (url) => url.replace('https://tn4.bitcoin-arena.io/', '');

const json = (body, { status = 200, maxAge = 0 } = {}) => new Response(JSON.stringify(body), { status,
  headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'cache-control': maxAge ? `public, max-age=${maxAge}` : 'no-store' } });

// ONE SEAT'S ANSWER IS READ UP TO A BOUND (kanban #2828, #1489 r23-faucet-1): r.text() buffered whatever a seat streamed - a valid list padded with
// 160 MiB of spaces, read twice a run, was past a Worker's 128 MB and killed every minute's read. Read chunk by chunk, the stream cancelled past `max`.
async function textUpTo(r, max) {
  const said = Number(r.headers && r.headers.get ? r.headers.get('content-length') : NaN);
  if (Number.isFinite(said) && said > max) { try { await r.body?.cancel(); } catch { /* gone */ } throw new Error(`its answer is ${said} bytes, more than ${max}`); }
  if (!r.body || typeof r.body.getReader !== 'function') { const t = await r.text(); if (t.length > max) throw new Error(`its answer is more than ${max} bytes`); return t; }
  const reader = r.body.getReader(), parts = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > max) { try { await reader.cancel(); } catch { /* gone */ } throw new Error(`its answer is more than ${max} bytes`); }
    parts.push(value);
  }
  const all = new Uint8Array(n); let at = 0;
  for (const p of parts) { all.set(p, at); at += p.byteLength; }
  return new TextDecoder().decode(all);
}
const SEAT_ANSWER_MAX = 12 * 1024 * 1024;   // kanban #2828: a seat's /txs?full=1 of 500 is a few MB
async function ask(url, ms = ASK_MS) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(ms), headers: { accept: 'application/json' } });
    const text = await textUpTo(r, SEAT_ANSWER_MAX);
    let body = null; try { body = JSON.parse(text); } catch { body = null; }
    return { status: r.status, body };
  } catch (e) { return { status: 0, body: null, why: String(e && e.message ? e.message : e).slice(0, 120) }; }
}

// NO ONE SEAT SAYS WHAT A TRANSACTION IS (kanban #1510): its entry, locks, settlement and result are the value at least AGREE seats send
// byte for byte (and more of them than any other value), never the first seat's - one seat of fourteen could list a made-up order that
// /api/played and Umami counted as a real player's round, turn an order the others hold as lost into won, swap an entry's player key past
// the bot and owner marks, or backdate it to another day. An id fewer than AGREE seats hold the same entry of is not found and not stored.
const AGREE = 2;
function agreed(values) {
  const n = new Map();
  for (const v of values) { if (v === null || v === undefined) continue; const k = JSON.stringify(v); n.set(k, (n.get(k) || 0) + 1); }
  const top = [...n].sort((a, b) => b[1] - a[1]);
  if (!top.length || top[0][1] < AGREE || (top[1] && top[1][1] === top[0][1])) return null;
  return JSON.parse(top[0][0]);
}

// HOW MANY SEATS BACK A ROW (kanban #2440, #2491, #2525, #1489 a44 refute 0 s3): the seats its merge counts as holding it (an order:
// the seats that know it; a payment: the seats that list it byte for byte). No honest order's entry id is a payment's id or federation
// txid, so where they meet one of the two is made up - and two agreeing seats (AGREE=2) can make up either. The one MORE seats back wins;
// on a tie the row D1 holds stays. Without this, two seats' made-up order took a real gift's id for good (the mirror of #1599), hid a gift
// all 14 seats list by naming its federation txid (#2201's check), and /api/tx/<that txid> showed their order instead of the gift.
const support = (tx) => (tx && Array.isArray(tx.seats) ? tx.seats.filter((x) => x && x.known).length : 0);
const supportOf = (json) => { try { return support(JSON.parse(json)); } catch { return 0; } };

// ONE SEAT'S OWN FIELDS ARE BOUNDED (kanban #4097, #4086 r60-faucet-2): merge() copied each seat's steps, book, locks, processed.mine and key
// as sent, and keep() writes the order as one D1 row - D1 refuses a row over 2,000,000 bytes and the minute's batch of 50 rolled back with it,
// so one seat's 2.1 MB `steps` stopped every order of the minute being stored. Each seat's own field is kept only up to SEAT_FIELD_MOST bytes
// (14 seats x 4 fields stay under 1 MB), a seat key only as 64-66 hex digits, a why cut to WHY_MOST characters.
const SEAT_FIELD_MOST = 16 * 1024, WHY_MOST = 300;
const bytesOf = (v) => { try { return new TextEncoder().encode(JSON.stringify(v) ?? '').length; } catch { return Infinity; } };
const ownList = (l) => { if (!Array.isArray(l)) return []; if (bytesOf(l) <= SEAT_FIELD_MOST) return l;
  const out = []; let n = 2; for (const x of l) { n += bytesOf(x) + 1; if (n > SEAT_FIELD_MOST) break; out.push(x); } return out; };
const ownValue = (v) => (v == null || bytesOf(v) > SEAT_FIELD_MOST ? null : v);
const seatKeyOf = (k) => (typeof k === 'string' && /^[0-9a-fA-F]{64,66}$/.test(k) ? k : null);
// A SEAT'S keptMs AS A NUMBER, NEVER COERCED (kanban #4211): Number() of one seat's {"toString":1,"valueOf":1} threw, and the minute's read of
// every seat's gifts, zaps and items stopped; only a number or a numeric string is read, anything else is NaN
const keptNum = (v) => (typeof v === 'number' || (typeof v === 'string' && v.length <= 32) ? Number(v) : NaN);
/** How far past the explorer's read a seat's stored time may be (clock slack) before it is not taken (kanban #4260). */
const STORED_SLACK_MS = 10 * 60 * 1000;
const whyOf = (w) => (w == null ? null : String(w).slice(0, WHY_MOST));

/** One transaction from every seat's answer ([{ seat, status, body, why }]), merged. */
function merge(id, answers, readMs = null) {
  const held = answers.filter((a) => a.body && a.body.known);
  const entry = agreed(held.map((a) => a.body.entry));
  // the seats that hold that entry (kanban #1510): only they speak for the rest of it
  const known = entry ? held.filter((a) => JSON.stringify(a.body.entry) === JSON.stringify(entry)) : [];
  // HAS IT = HOLDS THE AGREED ENTRY (kanban #2120, refute of #1510): a seat's own body.known was shown, so a seat sending a made-up entry
  // under a real id read "Has it: yes" with its own stored time and counted in "Nodes N of 14"; paymentTx already used the agreed row
  const holds = new Set(known);
  const seats = answers.map((a) => ({ seat: seatName(a.seat), key: a.body ? seatKeyOf(a.body.seat) : null,
    status: a.status, known: holds.has(a), storedAt: holds.has(a) && a.body.storedAt ? ownValue(a.body.storedAt) : null,
    steps: a.body ? ownList(a.body.steps) : [], book: a.body ? ownValue(a.body.book || null) : null, why: whyOf(a.why || null),
    did: a.body && a.body.processed ? ownList(a.body.processed.mine) : [],
    locks: a.body && a.body.locks ? ownValue(a.body.locks) : null }));
  // NO SETTLEMENT IS A VALUE TOO (kanban #4226, audit #4138 q91-collusion-faucet-1): the seats holding none were dropped before the count, so two
  // colluding seats' made-up { txid, ACCEPTED } beat twelve that hold none; a settlement now needs more of the holding seats than 'none' has
  const NONE = '\u0000none';
  const settled = agreed(known.map((a) => (a.body.settlement && a.body.settlement.txid ? a.body.settlement : NONE)));
  const settlement = settled === NONE ? null : settled;
  // the page's timing is what AGREE of those seats send too, never the first seat's (kanban #1885, #1920, #1963)
  const client = agreed(known.map((a) => a.body.client));
  // its result (won, lost, refunded, pending): what the seats that hold the settlement agree on; else what they agree it is (pending)
  const results = known.map((a) => a.body.result).filter(Boolean);
  // kanban #4226: one count over every holding seat's result, pending included - 'not pending first' let two colluding seats' { won } beat
  // twelve seats' pending; a seat still catching up counts as pending until it has the settlement (recheckPending reads the row again)
  const result = agreed(results);
  // WHO PROCESSED ITS ROUND (2026-10-24: "Also show who processed the round, e.g for settlement and verify"): the committees, the
  // asker and the outcome's attestors, each seat key named by the seat that has it
  // EACH FIELD IS WHAT AGREE SEATS NAME, NEVER THE FIRST SEAT'S (kanban #1885, #1920, #1963): guardian-1 (SEATS[0]) copied the honest entry
  // and result, named itself the asker and only attestor and set a made-up settledAt, and the explorer stored that over 13 seats; a field
  // fewer than AGREE seats send the same of is left null
  const proc = known.map((a) => a.body.processed).filter(Boolean);
  const pick = (k) => agreed(proc.map((p) => p[k]).filter((v) => v && (!Array.isArray(v) || v.length)));
  // A KEY'S NAME ONLY FROM A SEAT THAT HOLDS THE AGREED ENTRY (kanban #2090, refute of #1510): every answering seat's body.seat was taken and
  // the last one won, so a seat that does not hold the order (fed2-7, known:false) renamed the asker and attestors
  // A KEY TWO SEATS CLAIM IS NOBODY'S (kanban #4096, gap in #2090): every committee seat holds the agreed entry, so one of them answering
  // body.seat = the honest asker's key took that key's name (the last claimant won) - the page named it asker and attestor of a round the
  // honest seat processed. A key is named only when the seats holding the entry that claim it are one seat
  const claims = new Map();
  for (const x of seats) if (x.key && x.known) claims.set(x.key, (claims.get(x.key) || new Set()).add(x.seat));
  const names = Object.fromEntries([...claims].filter(([, by]) => by.size === 1).map(([k, by]) => [k, [...by][0]]));
  const processed = proc.length ? { game: pick('game'), settlement: pick('settlement'), asker: pick('asker'), outcomes: pick('outcomes') || [],
    settledAt: pick('settledAt'), settlementWhy: pick('settlementWhy'), names } : null;
  // stored first: the AGREE-th earliest time of the seats that hold the entry - no one seat moves it to another day (kanban #1510)
  // ONLY A TIME COUNTS, IN TIME ORDER (kanban #2559, refute of #1599): a storedAt that is no date (one seat's S+'x') sorted as a string
  // became storedFirst, Date.parse gave NaN, stored_ms NOT NULL failed and the whole batch of 50 rolled back - no order stored that minute
  // NO TIME AFTER THE READ (kanban #4260, audit #4138 q92-seat-faucet-1): with two seats holding an order the AGREE-th earliest was the later
  // one, so one of them sending storedAt 2099-01-01 moved the order's played day there (and out of recheckPending for good). A time later
  // than this read (plus STORED_SLACK_MS of clock slack) is no seat's stored time
  const latest = Date.now() + STORED_SLACK_MS;
  const stored = known.map((a) => a.body.storedAt).filter((x) => typeof x === 'string' && Number.isFinite(Date.parse(x)) && Date.parse(x) <= latest)
    .sort((x, y) => Date.parse(x) - Date.parse(y));
  return { id, found: known.length > 0, readAt: new Date().toISOString(), readMs,
    entry, locks: agreed(known.map((a) => a.body.locks)), settlement, client, processed, result,
    storedFirst: stored[Math.min(AGREE, stored.length) - 1] || null, seats };
}

// A LIVE READ OF THE SEATS IS BOUNDED (kanban #2697, #1489 r4-faucet-11): an id D1 does not hold - or any id with ?fresh - asked all 14 seats at
// once, every time: a stranger's loop of made-up ids was 14 seat reads a request, without limit. Now each caller (ipKey: an address, an IPv6 /64)
// gets LIVE_READS_PER_MIN live reads a minute, and an id no seat held is not asked again for MISS_KEEP_MS; past either the answer is what D1
// holds (404: not found yet). Kept in this isolate (a bound per isolate, as the seats' own doors are per process).
const LIVE_READS_PER_MIN = 5, MISS_KEEP_MS = 60000, LIVE_KEYS_MOST = 10000;
const liveReads = new Map(), missed = new Map();
const trim = (m) => { if (m.size > LIVE_KEYS_MOST) for (const k of [...m.keys()].slice(0, m.size - LIVE_KEYS_MOST)) m.delete(k); };
// A NETWORK AND ALL CALLERS ARE BOUNDED TOO (kanban #4789, audit wf20 c2-pat-faucet-3): the bound above was per ipKey only - one IPv6 /64 - so
// one ordinary /48 (65,536 /64s) was 65,536 callers with 5 live fan-outs each, and the 14x multiplication was back. Now a caller's enclosing
// networks (IPv6 /48 and /32, IPv4 /24, as the faucet counts them since #2539/#3366) share NET_LIVE_READS_PER_MIN and NET32_LIVE_READS_PER_MIN, and
// all callers of this isolate together share ALL_LIVE_READS_PER_MIN. A read is counted only when every bound still has room (one refused bound
// spends nothing elsewhere); past any of them the answer is what D1 holds (404: not found yet).
const NET_LIVE_READS_PER_MIN = 20, NET32_LIVE_READS_PER_MIN = 60, ALL_LIVE_READS_PER_MIN = 200;
function liveNetsOf(caller) {
  const k = String(caller || 'unknown');
  const v6 = /^([0-9a-f]{4}):([0-9a-f]{4}):([0-9a-f]{4}):[0-9a-f]{4}::\/64$/.exec(k);
  if (v6) return [[k, LIVE_READS_PER_MIN], [`${v6[1]}:${v6[2]}:${v6[3]}::/48`, NET_LIVE_READS_PER_MIN], [`${v6[1]}:${v6[2]}::/32`, NET32_LIVE_READS_PER_MIN]];
  const v4 = /^(\d{1,3}\.\d{1,3}\.\d{1,3})\.\d{1,3}$/.exec(k);
  if (v4) return [[k, LIVE_READS_PER_MIN], [`${v4[1]}.0/24`, NET_LIVE_READS_PER_MIN]];
  return [[k, LIVE_READS_PER_MIN]];
}
function mayReadLive(caller, id, now = Date.now()) {
  const miss = missed.get(id); if (miss && now - miss < MISS_KEEP_MS) return false;
  const keys = [...liveNetsOf(caller), ['*all*', ALL_LIVE_READS_PER_MIN]];
  const counts = keys.map(([k, most]) => { const r = liveReads.get(k); return [k, most, !r || now - r.at >= 60000 ? { at: now, n: 0 } : r]; });
  if (counts.some(([, most, c]) => c.n >= most)) return false;
  for (const [k, , c] of counts) { c.n += 1; liveReads.delete(k); liveReads.set(k, c); }
  trim(liveReads);
  return true;
}
const notedMiss = (tx, now = Date.now()) => { if (tx && !tx.found) { missed.delete(tx.id); missed.set(tx.id, now); trim(missed); } return tx; };
const notFoundYet = (id) => ({ id, found: false, readAt: new Date().toISOString(), why: 'not found yet (live reads of the seats are bounded: try again in a minute)' });

/** Every seat's view of one transaction, asked now - only for one the minute's read has not stored yet. */
async function readTx(id) {
  const t0 = Date.now();
  const answers = await Promise.all(SEATS.map(async (seat) => ({ seat, ...(await ask(`${seat}/tx?id=${id}`)) })));
  return merge(id, answers, Date.now() - t0);
}

async function sha(text) {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** A merged transaction's write into D1, or null when it is what D1 holds already (its hash leaves out when it was read). */
async function keep(env, tx, had, over = false) {
  const { readAt, readMs, ...stable } = tx; void readAt; void readMs;
  const h = await sha(JSON.stringify(stable));
  if (had === h) return null;
  const e = tx.entry || {};
  // a payment's write never turns a stored order into another kind (kanban #1696, #1761); an agreed order still replaces a payment row
  return env.DB.prepare(`INSERT INTO txs (id, round, app, federation, stored_ms, settled, hash, json, updated_ms, kind, fed_txid, txids) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET round = excluded.round, app = excluded.app, federation = excluded.federation, stored_ms = excluded.stored_ms,
    settled = excluded.settled, hash = excluded.hash, json = excluded.json, updated_ms = excluded.updated_ms, kind = excluded.kind, fed_txid = excluded.fed_txid,
    txids = excluded.txids
    WHERE txs.kind = excluded.kind OR excluded.kind = 'order' OR ? = 1`)
    // a write replaces only a row of its own kind (kanban #1599): one seat's GET /payments row named with an order's entry id (public on
    // the explorer) no longer turns that order into its made-up gift - the round left /api/played, /api/totals and the volume. An order
    // (merged across the seats, #1510) still takes back an id a payment row held first - the readers let it only when more seats back it
    // than back that payment (kanban #2440); `over` lets a payment more seats back take back an id an order held first (kanban #2440).
    .bind(tx.id, e.round || null, e.app || null, e.federation || null, tx.storedFirst && Number.isFinite(Date.parse(tx.storedFirst)) ? Date.parse(tx.storedFirst) : Date.now(),
      tx.settlement ? tx.settlement.state : null, h, JSON.stringify(tx), Date.now(), tx.kind || 'order', tx.payment ? tx.payment.txid : null,
      Array.isArray(tx.txids) && tx.txids.length ? tx.txids.join(' ') : null, over ? 1 : 0);
}

// THE GIFTS, ZAPS AND ITEMS BOUGHT (kanban #683, 2026-10-26: "I don't see item purchases in the explorer"; #682: a gift "doesn't show in
// the explorer"): each a row of its own kind beside the orders - what it paid for, from whom, its federation transaction and its outputs,
// and which seats keep it. A seat keeps every one of its network (each is handed on to all), and a kept one never changes.
const PAYMENT_KINDS = ['item', 'donation', 'zap'];
// a seat's list row is read only when it is a plain object (kanban #1600: one seat's null element stopped the read of all fourteen)
const isRow = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
// NO ONE SEAT SAYS WHAT A PAYMENT IS EITHER (kanban #1696, #1761; the second copy of #1510's first-seat merge): the row is the one at
// least AGREE seats list byte for byte (keptMs aside, each seat's own time) and more of them than any other; only the seats that list
// that row are known, and its time is the AGREE-th earliest of theirs. A payment fewer than AGREE seats agree on is not found and not
// stored - one seat of fourteen could list a made-up 21 BTC item purchase as a real transaction, or a "gift" under a real order's id.
const withoutKept = (r) => { const { keptMs, ...rest } = r; void keptMs; return rest; };
// AN ID IS A STRING OF 64 HEX DIGITS, NOT ANYTHING THAT PRINTS AS ONE (kanban #2129, #2192, #2286): hex64.test(String(x)) let one seat's
// id [<hex>] (an array) through, it reached the SELECT ... IN (?) bind and D1 threw, so the minute's read of every seat's orders (or
// gifts) stopped. The raw value is tested, so only a real string id is read
const isHexId = (x) => typeof x === 'string' && hex64.test(x);
function paymentTx(id, answers) {
  const r = agreed(answers.filter((a) => a.row).map((a) => withoutKept(a.row)));
  const same = (a) => !!(r && a.row && JSON.stringify(withoutKept(a.row)) === JSON.stringify(r));
  const held = answers.filter(same);
  if (!r || !held.length) return { id, found: false };
  const payment = r;
  const kept = held.map((a) => keptNum(a.row.keptMs)).filter((x) => Number.isFinite(x) && Math.abs(x) <= 8.64e15 && x <= Date.now() + STORED_SLACK_MS).sort((a, b) => a - b);   // kanban #4260
  return { id, kind: PAYMENT_KINDS.includes(r.kind) ? r.kind : 'donation', found: true, readAt: new Date().toISOString(), readMs: null,
    entry: { app: r.gameName || null, federation: r.federation, player: r.kind === 'item' ? r.player : r.donor }, amountMsat: r.totalMsat, payment,
    settlement: null, client: null, processed: null, result: null, storedFirst: kept.length ? new Date(kept[Math.min(AGREE, kept.length) - 1]).toISOString() : null,
    seats: answers.map((a) => ({ seat: seatName(a.seat), key: seatKeyOf(a.key), status: a.status, known: same(a),
      storedAt: same(a) && Number.isFinite(keptNum(a.row.keptMs)) && Math.abs(keptNum(a.row.keptMs)) <= 8.64e15 ? new Date(keptNum(a.row.keptMs)).toISOString() : null, why: whyOf(a.why || null) })) };
}

/** Every seat's gifts and items kept after `since` (at most `limit` of each), merged into D1. `since` is one number for every seat (the
 *  minute's own read), or, for the walk, `walk` = { since: Map seat -> its own cursor, pending: Map seat -> Map id -> row } (kanban #2392):
 *  only the seats in walk.since are asked, and what each listed earlier that is not stored yet counts as its listing here too. */
async function readPayments(env, since, limit, walk = null) {
  const t0 = Date.now();
  const asked = walk ? SEATS.filter((s) => walk.since.has(s)) : SEATS;
  const sinceOf = (seat) => (walk ? walk.since.get(seat) : since);
  const got = await Promise.all(asked.map(async (seat) => ({ seat, ...(await ask(`${seat}/payments?since=${sinceOf(seat)}&limit=${limit}`, READ_MS)) })));
  const byId = new Map();
  // HOW FAR EACH SEAT REACHED (kanban #1602, #2127, #2392): per seat, the smaller of its two lists' reach - the last row's kept time
  // (whole ms) of a list it filled to its limit, or "all of it" (Infinity) when the list is not full. Each seat's reach is its own: the
  // walk goes on per seat from that seat's reach, in that seat's own clock, so no seat moves (or holds) another seat's cursor. #2127 went
  // on from the AGREE-th smallest reach of all seats: with only AGREE seats holding a payment and their clocks apart, the walk went past
  // what the earlier-clocked seat had not listed yet, and the later one no longer listed it - each listed by one seat, never stored
  // (measured: 2 of 300 lost). A full page whose last row is not a whole ms past since is no reach (null): that seat is not walked
  // further (one seat answering since + 1 or since + 1e-300 slows only itself). Each seat's list is cut to the `limit` asked for
  // (kanban #1885, #1920, #1963), and only a row that passes the id checks is read.
  const rowOk = (r) => isRow(r) && isHexId(r.id) && isHexId(r.txid);   // (kanban #1600: a plain object; #2129: a string id, not an array)
  const reach = new Map();
  for (const g of got) {
    if (!g.body || !Array.isArray(g.body.gifts) || !Array.isArray(g.body.items)) continue;
    let r = Infinity;
    for (const kind of ['gifts', 'items']) {
      const list = g.body[kind].slice(0, limit);
      // ONE SEAT'S JUNK ROW DROPS ONLY THAT ROW (kanban #1600): a null (or any non-object) row threw at r.id / .keptMs, and the minute's
      // read of every seat's gifts, zaps and items stopped
      const lastRow = list[list.length - 1];
      if (list.length >= limit) {
        const last = rowOk(lastRow) ? Math.floor(keptNum(lastRow.keptMs)) : NaN;
        if (r !== null) r = Number.isFinite(last) && last > sinceOf(g.seat) ? Math.min(r, last) : null;
      }
      for (const row of list) {
        if (!rowOk(row)) continue;
        if (!byId.has(row.id)) byId.set(row.id, new Map());
        byId.get(row.id).set(g.seat, { row, key: g.body.seat || null });
      }
    }
    reach.set(g.seat, r);
  }
  // a seat's earlier listing of a payment not stored yet (kanban #2392): the AGREE-th seat may list it a minute or more later
  if (walk) for (const [seat, rows] of walk.pending) for (const [id, row] of rows) {
    if (!byId.has(id)) byId.set(id, new Map());
    if (!byId.get(id).has(seat)) byId.get(id).set(seat, { row, key: null });
  }
  // ONLY AN ID AGREE SEATS LIST IS LOOKED UP OR WRITTEN (kanban #1885, #1920, #1963): one seat's made-up rows cost no D1 query; the walk
  // keeps them open (kanban #2392) in case more seats list them later
  const few = new Map();
  for (const [id, per] of byId) if (per.size < AGREE) { few.set(id, per); byId.delete(id); }
  // a seat that answered and did not list it does not keep it; a seat before GET /payments (404) or that did not answer is said so; a seat
  // the walk no longer asks (it reached the end) is one that answered
  const answered = new Map(SEATS.map((seat) => { const g = got.find((x) => x.seat === seat); return [seat, g ? !!(g.body && Array.isArray(g.body.gifts)) : !!walk]; }));
  const ids = [...byId.keys()];
  const hashes = new Map();
  // the orders D1 holds at these ids: how many seats back each (kanban #2440)
  const orderAt = new Map();
  for (let i = 0; i < ids.length; i += 90) {
    const part = ids.slice(i, i + 90);
    const r = await env.DB.prepare(`SELECT id, hash, kind, json FROM txs WHERE id IN (${part.map(() => '?').join(',')})`).bind(...part).all();
    for (const x of r.results || []) { hashes.set(x.id, { id: x.id, hash: x.hash, kind: x.kind, support: supportOf(x.json) }); if ((x.kind || 'order') === 'order') orderAt.set(x.id, supportOf(x.json)); }
  }
  // the federation txids the rows name that are an order's id in D1 (kanban #2201): no honest gift's txid is an order's entry id, so one
  // of the two is made up - the one fewer seats back (kanban #2440: two seats' made-up order at a real gift's txid hid the gift for good)
  const txids = [...new Set(ids.flatMap((id) => [...byId.get(id).values()].map((v) => String(v.row.txid))))];
  const orderIds = new Map();
  for (let i = 0; i < txids.length; i += 90) {
    const part = txids.slice(i, i + 90);
    const r = await env.DB.prepare(`SELECT id, json FROM txs WHERE kind = 'order' AND id IN (${part.map(() => '?').join(',')})`).bind(...part).all();
    for (const x of r.results || []) orderIds.set(x.id, supportOf(x.json));
  }
  const writes = [], open = new Map();
  for (const id of ids) {
    const per = byId.get(id);
    const answers = SEATS.map((seat) => (per.has(seat) ? { seat, status: 200, ...per.get(seat) }
      : answered.get(seat) ? { seat, status: 404 } : { seat, status: (got.find((g) => g.seat === seat) || { status: 0 }).status, why: 'did not list its payments' }));
    const had = hashes.get(id);
    const tx = paymentTx(id, answers);
    if (!tx.found) { open.set(id, per); continue; }   // fewer than AGREE seats list the same row: not stored (kanban #1601), kept for the walk
    // its federation txid is an order's id D1 holds that as many seats back or more: made up, not stored (kanban #2201, #2440)
    if (orderIds.has(String(tx.payment.txid)) && support(tx) <= orderIds.get(String(tx.payment.txid))) continue;
    // an order D1 holds at its id is never turned into a payment (#1696, #1761, #1599) unless more seats back this payment - then the
    // payment takes its id back (kanban #2440)
    if (orderAt.has(id) && support(tx) <= orderAt.get(id)) continue;
    // kanban #4282 (audit q92-collusion-faucet-2): a kept payment never changes, and a stored one fewer seats back now than when it was
    // stored is not replaced - the honest seats list only what they kept in the window, two seats' copy rewrote an old gift's donor and amount
    if (had && !orderAt.has(id) && support(tx) < had.support) continue;
    const w = await keep(env, tx, had ? had.hash : undefined, orderAt.has(id));
    if (w) writes.push(w);
  }
  for (let i = 0; i < writes.length; i += 50) await env.DB.batch(writes.slice(i, i + 50));
  const stored = ids.length - open.size;
  for (const [id, per] of few) open.set(id, per);
  return { seats: [...got].filter((g) => g.body && Array.isArray(g.body.gifts)).length, payments: ids.length + few.size, written: writes.length,
    stored, reach, open, ms: Date.now() - t0 };
}

// THE ARBITRATION SET'S LIQUIDATIONS AND SLASHES (kanban #723, the owner 2026-10-27: "Sind die Transaktionen alle im Explorer zu sehen als
// liquidation event?" - "Ja soll es"): the set signs each one as an event with every payout and its transaction and posts it to the seats,
// which hand it on to each other (packages/arena-node/src/arbitration-events.js), so any seat lists them all at GET /liquidations (`events`).
// Each minute EVENT_SEATS seats are asked, in turn; the version of each event at least AGREE of them hold is a row of its kind (kanban #4719)
// (`liquidation`, `slash`) named by its subject - the federation liquidated, the slash proof - with every transaction it names for the search.
const EVENT_KINDS = ['liquidation', 'slash'];
const EVENT_SEATS = 3;
const EVENTS_MAX = 5000;   // one seat's GET /liquidations rows read per minute (kanban #4719)
const eventSubject = (e) => (e.kind === 'slash' ? e.proof : e.federation);
/** Every transaction an event names, bitcoin and federation (as arbitration-events.js eventTxids). */
export function eventTxids(e) {
  const out = new Set(); const add = (x) => { if (hex64.test(String(x || ''))) out.add(String(x)); };
  add(e.txid); add(e.escrow && e.escrow.txid); add(e.escrow && e.escrow.outpoint && String(e.escrow.outpoint).split(':')[0]);
  for (const x of e.escrows || []) add(x.txid);
  for (const p of [...(e.payouts || []), ...(e.reserves || [])]) add(p.txid);
  add(e.remainder && e.remainder.txid);
  return [...out];
}
const msatOf = (sats) => (sats === null || sats === undefined ? null : String(BigInt(sats) * 1000n));
/** One event as the row the list and its page read: what it moved (a liquidation's escrow, a slash's bond), its status, its transactions. */
export function eventTx(e, seats) {
  const amountMsat = e.kind === 'slash' ? msatOf((e.sats && e.sats.bond) || null)
    : (e.escrow && (e.escrow.claimedMsat || msatOf(e.escrow.sats))) || null;
  return { id: eventSubject(e), kind: e.kind, found: true, readAt: new Date().toISOString(), readMs: null, event: e, status: e.status || null, amountMsat,
    entry: { app: null, federation: e.kind === 'liquidation' ? e.federation : null, round: e.kind === 'slash' ? e.round : null },
    txids: eventTxids(e), settlement: null, client: null, processed: null, result: null, storedFirst: new Date(Number(e.firstMs)).toISOString(), seats };
}
async function readEvents(env, now = Date.now()) {
  const t0 = Date.now();
  const from = Math.floor(now / 60000) % SEATS.length;
  const asked = Array.from({ length: Math.min(EVENT_SEATS, SEATS.length) }, (_, i) => SEATS[(from + i) % SEATS.length]);
  const got = await Promise.all(asked.map(async (seat) => ({ seat, ...(await ask(`${seat}/liquidations`, READ_MS)) })));
  // NO ONE SEAT SAYS WHAT A LIQUIDATION OR A SLASH IS (kanban #4719, gap in #1510/#1599 for #723's events): the newest version ANY asked
  // seat listed was kept, unsigned and unchecked - one seat of fourteen made up a liquidation of a running federation, or replaced a real
  // one's remainder payout with its own txid (atMs 9e15). A version (byte for byte) is kept only when at least AGREE of the asked seats list
  // it, each seat counted once; of those the one most seats hold wins, then the newest. Each seat's list is read up to EVENTS_MAX rows.
  const versions = new Map();   // key -> Map(version json -> { e, seats })
  for (const g of got) {
    const seen = new Set();
    for (const r of (g.body && Array.isArray(g.body.events) ? g.body.events.slice(0, EVENTS_MAX) : [])) {
      const e = r && r.event;
      if (!isRow(e) || !EVENT_KINDS.includes(e.kind) || !isHexId(eventSubject(e)) || !Number.isFinite(Number(e.atMs)) || !Number.isFinite(Number(e.firstMs))) continue;
      const k = `${e.kind}:${eventSubject(e)}`, v = JSON.stringify(e);
      if (seen.has(k + '\n' + v)) continue;
      seen.add(k + '\n' + v);
      if (!versions.has(k)) versions.set(k, new Map());
      const byV = versions.get(k);
      if (!byV.has(v)) byV.set(v, { e, seats: 0 });
      byV.get(v).seats += 1;
    }
  }
  const newest = new Map();
  for (const [k, byV] of versions) {
    const held = [...byV.values()].filter((x) => x.seats >= AGREE)
      .sort((a, b) => b.seats - a.seats || Number(b.e.atMs) - Number(a.e.atMs));
    if (held.length) newest.set(k, held[0].e);
  }
  const writes = [];
  for (const e of newest.values()) {
    const id = eventSubject(e);
    const had = await env.DB.prepare('SELECT hash FROM txs WHERE id = ?').bind(id).first();
    // which seats were asked is left out of the row: the read goes round the seats, and the row would change every minute
    const w = await keep(env, eventTx(e, []), had ? had.hash : undefined);
    if (w) writes.push(w);
  }
  for (let i = 0; i < writes.length; i += 50) await env.DB.batch(writes.slice(i, i + 50));
  if (writes.length) await readFacets(env).catch(() => null);
  return { seats: got.filter((g) => g.body && Array.isArray(g.body.events)).length, of: asked.length, events: newest.size, written: writes.length, ms: Date.now() - t0 };
}

// THE EXPLORER'S OWN STATE IN D1 (2026-10-26, Cloudflare blocked KV puts for the day: "exceeded the daily Workers KV free tier limit of
// 1,000 put operations" - the walks' positions and the kept figures were written every minute): one row per key in the table state
// (migrations/0003_state.sql); KV keeps only the Health copy
const stateGet = async (env, k) => { const r = await env.DB.prepare('SELECT v FROM state WHERE k = ?').bind(k).first(); return r ? r.v : null; };
const statePut = (env, k, v) => env.DB.prepare('INSERT INTO state (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').bind(k, String(v)).run();

// THE OLDER ONES TOO: from the first a seat kept, a page each minute, until a read leaves nothing over; the minute's own read covers
// the newest READ_BACK_MS from then on.
// ONE CURSOR PER SEAT (kanban #2392, #2127, #1602): each seat is walked from its own cursor ('payments-walk:<seat>'), in its own clock,
// a page a minute, until its lists are not full ('done') or it gives no reach (not answering a page, a full page not past since). A payment
// is stored once AGREE seats have listed the same row - in the same minute or not: a seat's listings not stored yet are kept
// ('payments-walk-open:<seat>', at most WALK_OPEN rows, each at most WALK_ROW_BYTES, the oldest dropped first, so one seat's junk fills
// only its own) and count with the other seats' later pages. 'payments-walk' says the walk's state: 'done' when every seat is, else
// the smallest cursor still walked.
const WALK_OPEN = 400, WALK_ROW_BYTES = 4096;
async function paymentsWalk(env) {
  const at = await stateGet(env, 'payments-walk');
  if (at === 'done') return;
  const st = new Map(((await env.DB.prepare("SELECT k, v FROM state WHERE k LIKE 'payments-walk:%' OR k LIKE 'payments-walk-open:%'").bind().all()).results || [])
    .map((r) => [r.k, r.v]));
  const since = new Map(), pending = new Map();
  for (const seat of SEATS) {
    const name = seatName(seat), c = st.get(`payments-walk:${name}`);
    if (c !== 'done') since.set(seat, Number(c) || 0);
    let rows = []; try { rows = JSON.parse(st.get(`payments-walk-open:${name}`) || '[]'); } catch { rows = []; }
    pending.set(seat, new Map((Array.isArray(rows) ? rows : []).filter(isRow).map((r) => [r.id, r])));
  }
  if (since.size) {
    const n = await readPayments(env, null, BACKFILL_ROWS, { since, pending });
    if (!n.seats) return;   // no seat lists payments yet (before their roll): asked again next minute
    const writes = [];
    for (const seat of since.keys()) {
      const r = n.reach.has(seat) ? n.reach.get(seat) : null;
      const v = r === null || r === Infinity ? 'done' : String(r);
      since.set(seat, v);
      writes.push(statePut(env, `payments-walk:${seatName(seat)}`, v));
    }
    // each seat's listings not stored yet, its newest WALK_OPEN kept (by its own kept time)
    for (const seat of SEATS) {
      const before = JSON.stringify([...pending.get(seat).values()]);
      const mine = [...n.open].filter(([, per]) => per.has(seat)).map(([, per]) => per.get(seat).row)
        .filter((r) => JSON.stringify(r).length <= WALK_ROW_BYTES).sort((a, b) => (keptNum(b.keptMs) || 0) - (keptNum(a.keptMs) || 0)).slice(0, WALK_OPEN).reverse();
      const now = JSON.stringify(mine);
      if (now !== before) writes.push(statePut(env, `payments-walk-open:${seatName(seat)}`, now));
    }
    await Promise.all(writes);
    console.log(JSON.stringify({ paymentsWalk: { seats: n.seats, payments: n.payments, written: n.written, open: n.open.size, ms: n.ms } }));
  }
  const left = [...since.values()].filter((v) => v !== 'done').map(Number);
  await statePut(env, 'payments-walk', left.length ? String(Math.min(...left)) : 'done');
}

// THE OLDER TRANSACTIONS TOO (2026-10-24: "You should do that for each tx"): besides the newest READ_BACK_MS, each minute reads one
// older window, walking back from where it stopped (KV 'backfill') until the nodes' 14 days; then it stops
const BACKFILL_UNTIL_MS = 14 * 24 * 3600000, BACKFILL_ROWS = 200;
// the orders' page of the walk, as large as the minute's own read: a busy day's window holds more than 200 a seat
const BACKFILL_ORDERS = 500;
// the least a run moves on inside a window where a seat's page was full, so no seat holds the walk on one window for more than 18 runs
const BACKFILL_STEP_MS = 10 * 60000;
async function backfill(env) {
  const t0 = Date.now();
  let at = Number(await stateGet(env, 'backfill')) || t0 - READ_BACK_MS;
  if (at <= t0 - BACKFILL_UNTIL_MS) return;
  const from = at - READ_BACK_MS;
  // where in this window the last run stopped, when a seat's page ended inside it
  const kept = Number(await stateGet(env, 'backfill-lo'));
  const lo = kept > from && kept < at ? kept : from;
  const n = await readWindow(env, lo, BACKFILL_ORDERS, at);
  // A SEAT'S PAGE IS ITS OLDEST FIRST AND BOUNDED: where one ended before the window did, the rest of that seat's window was not read (12-18 held
  // more than 500 a seat in 3 h and 55 orders were never stored). The walk stays on the window and reads on from there
  const next = n.cutMs === null ? at : Math.max(n.cutMs - 1, lo + BACKFILL_STEP_MS);
  await statePut(env, 'backfill-lo', next < at ? String(next) : '');
  await statePut(env, 'backfill', String(next < at ? at : from));
  console.log(JSON.stringify({ backfill: { from: new Date(lo).toISOString(), to: new Date(at).toISOString(), ...n } }));
}

// THE METRICS (kanban #676, 2026-10-25: "Explorer also shows volume in Sats / btc per day, current protocol reserve in sats / btc, and total
// referrer fees accumulated in sats / btc", "This is On a metrics page"): each minute every seat's GET /reserves and GET /referral-fees, kept in
// KV - per federation the reserve the seats agree on (the median), per website the median fee the seats indexed; the volume per day
// is read from D1's transactions when asked
// ONE SEAT DOES NOT SET THE RESERVE (kanban #1534): the largest any seat said was kept, so one seat of 14 could show 21M BTC or hide a
// drain behind an old, higher reserve, and BigInt() of one malformed amount threw for the whole read (the metrics went stale for everyone).
// Each amount is now checked (heldMsatOf: 1-20 digits, else that seat's row is skipped) and each figure is the median of the seats that report it.
const heldMsatOf = (v) => ((typeof v === 'string' || (typeof v === 'number' && Number.isSafeInteger(v))) && /^\d{1,20}$/.test(String(v)) ? BigInt(v) : null);
const median = (list) => { const s = [...list].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)); return s[Math.floor((s.length - 1) / 2)]; };
// ONE VALUE PER SEAT, AND THE MEDIAN OVER EVERY SEAT THAT ANSWERED (kanban #1709, #1773, #1821, #1855; #1534 did not hold): the median was taken over
// every ROW of the seats that report a key, so one seat repeating its row 14 times outvoted 13 honest seats, and a federation or site one seat
// made up had that seat's own value as its "median" and was summed into the total. byQuorum takes each seat's rows (an array per seat that
// answered), keeps the first row per key of each seat, and gives a key a value only when a strict majority of the answering seats list it;
// its value is the lower median over all answering seats, a seat that does not list the key counting 0 (with a strict majority listing it,
// that median is always one of the listed values). pick(row) -> bigint or null (null: the row is skipped).
// A MAJORITY OF ALL SEATS, NOT OF THOSE THAT ANSWERED (kanban #1993, #2007, #2040, #2059; #1534 did not hold): a key needs more than half of `of`
// (every seat asked, SEATS.length) listing it - with 13 seats timed out the one fast seat was the whole quorum and replaced the kept figures.
function byQuorum(perSeat, keyOf, pick, of = SEATS.length) {
  const rows = new Map();   // key -> [{ v, row }] one per seat
  for (const list of perSeat) {
    const seen = new Set();
    for (const row of list) {
      const k = keyOf(row); if (typeof k !== 'string' || seen.has(k)) continue;
      const v = pick(row); if (v === null) continue;
      seen.add(k);
      if (!rows.has(k)) rows.set(k, []); rows.get(k).push({ v, row });
    }
  }
  const n = perSeat.length, out = new Map();
  for (const [k, list] of rows) {
    if (2 * list.length <= Math.max(n, of)) continue;
    const mid = median([...list.map((r) => r.v), ...Array(n - list.length).fill(0n)]);
    out.set(k, list.find((r) => r.v === mid) || { v: mid, row: null });
  }
  return out;
}
// (kanban #1993, #2007, #2040, #2059) a part of the figures - the reserve, the referral fees - is replaced only when more than half of ALL seats
// answered it; with fewer the kept part stays (and the read says so in the log). A program (a site's name, kanban #675) is an object with a
// string site, a string name and a finite atMs, else it is skipped (one seat's programs: [null] threw for the whole read); its name is the
// (site, name) a majority of all seats list, one per site per seat - never "the newest any seat holds" by that seat's own atMs - and a site
// gets a zero-fee row only from such a name.
// kanban #4214 (audit #4138 q91-seat-faucet-3): Number() of a seat's object atMs ({ toString: 1, valueOf: 1 }) threw and the metrics were never
// written again; a seat's value is read as a number only when it is one (or a digit string)
const numberish = (v) => typeof v === 'number' || (typeof v === 'string' && /^\d{1,16}$/.test(v));
const programOf = (p) => (p && typeof p === 'object' && typeof p.site === 'string' && typeof p.name === 'string' && numberish(p.atMs) && Number.isFinite(Number(p.atMs)) ? p : null);
async function readMetrics(env) {
  const [res, ref] = await Promise.all([
    Promise.all(SEATS.map((seat) => ask(`${seat}/reserves`, READ_MS))),
    Promise.all(SEATS.map((seat) => ask(`${seat}/referral-fees`, READ_MS)))]);
  const kept = JSON.parse((await stateGet(env, 'metrics')) || 'null');
  const quorum = (n) => 2 * n > SEATS.length;
  const feds = new Map(), sites = new Map();
  const resSeats = res.filter((a) => a.body && Array.isArray(a.body.federations)).map((a) => a.body.federations);
  for (const [id, x] of byQuorum(resSeats, (f) => (f ? f.federationId : null), (f) => heldMsatOf(f.heldMsat))) feds.set(id, x.v);
  const refAnswered = ref.filter((a) => a.body && Array.isArray(a.body.sites));
  const progSeats = refAnswered.map((a) => {
    const one = new Map();
    for (const p of (Array.isArray(a.body.programs) ? a.body.programs : [])) { const q = programOf(p); if (q && !one.has(q.site)) one.set(q.site, q); }
    return [...one.values()];
  });
  const names = new Map();
  for (const [, x] of byQuorum(progSeats, (p) => JSON.stringify([p.site, p.name]), () => 1n)) names.set(x.row.site, x.row.name);
  const refSeats = refAnswered.map((a) => a.body.sites);
  // A SITE'S PAYOUTS COUNT IS AGREED ON ITS OWN (kanban #3744, gap in #1534/#1821/#2059): it was read from the row byQuorum served for the msat -
  // the first seat's (in SEATS order) whose msat equals the median - so one seat that copied the honest fee set the count on the Metrics page.
  // It is now a byQuorum of its own: a count (a safe integer >= 0) a strict majority of all seats list for the site, the lower median over all
  // answering seats; without such a majority the site shows 0 payouts.
  const siteOf = (r) => (r ? r.site : null);
  const payouts = new Map();
  for (const [site, x] of byQuorum(refSeats, siteOf, (r) => (Number.isSafeInteger(r.payouts) && r.payouts >= 0 ? BigInt(r.payouts) : null))) payouts.set(site, Number(x.v));
  for (const [site, x] of byQuorum(refSeats, siteOf, (r) => heldMsatOf(r.msat))) sites.set(site, { msat: x.v, payouts: payouts.get(site) || 0 });
  for (const [site] of names) if (!sites.has(site)) sites.set(site, { msat: 0n, payouts: 0 });
  const sum = (it) => [...it].reduce((t, m) => t + m, 0n);
  const resOk = quorum(resSeats.length), refOk = quorum(refSeats.length);
  if (!resOk || !refOk) console.log(JSON.stringify({ metricsShort: { reserves: resSeats.length, referral: refSeats.length, of: SEATS.length, kept: !!kept } }));
  if (!resOk && !refOk) return kept;
  const reserve = resOk ? { msat: String(sum(feds.values())), federations: [...feds].map(([federation, msat]) => ({ federation, msat: String(msat) })) }
    : kept ? kept.reserve : null;
  const referral = refOk ? { msat: String(sum([...sites.values()].map((x) => x.msat))), sites: [...sites].map(([site, x]) => ({ site, name: names.has(site) ? names.get(site) : null, msat: String(x.msat), payouts: x.payouts }))
    .sort((a, b) => (BigInt(b.msat) > BigInt(a.msat) ? 1 : BigInt(b.msat) < BigInt(a.msat) ? -1 : 0)) } : kept ? kept.referral : null;
  const m = { readAt: new Date().toISOString(), seats: { reserves: resSeats.length, referral: refSeats.length, of: SEATS.length }, reserve, referral };
  // CONTRIBUTION AGREEMENTS (§27A.4.2, kanban #1346): each seat's GET /contribution-shares at its tip; an agreement is shown with the share most
  // seats name and how many of the answering seats name it (a seat before 2.0 answers 404 and counts for nothing)
  try { m.contributions = await readContributions(); } catch (e) { m.contributions = { why: e.message, agreements: [] }; }
  await statePut(env, 'metrics', JSON.stringify(m));
  return m;
}
const CONTRIB_ROWS_MOST = 64;   // kanban #5397
async function readContributions() {
  const got = await Promise.all(SEATS.map(async (seat) => {
    const a = await ask(`${seat}/contribution-shares?height=tip`, READ_MS);
    return a.body && Array.isArray(a.body.shares) ? a.body : null;
  }));
  const answered = got.filter(Boolean);
  const by = new Map();
  // ONE SEAT'S ROWS ARE BOUNDED (kanban #5397, as #4097 for orders): a well-formed recipient key and share, at most CONTRIB_ROWS_MOST rows a seat,
  // each at most SEAT_FIELD_MOST bytes of JSON - one seat's 2 MB row made the 'metrics' state row too big for the store, frozen for every seat
  for (const a of answered) for (const x of a.shares.slice(0, CONTRIB_ROWS_MOST)) {
    if (!x || typeof x !== 'object' || !/^[0-9a-f]{64}$/.test(String(x.recipient)) || !Number.isSafeInteger(x.shareBps) || x.shareBps < 0 || x.shareBps > 10000) continue;
    let size = Infinity; try { size = JSON.stringify(x).length; } catch { /* not kept */ }
    if (size > SEAT_FIELD_MOST) continue;
    const per = by.get(x.recipient) || new Map();
    const k = String(x.shareBps);
    per.set(k, [...(per.get(k) || []), { ...x, height: a.height }]);
    by.set(x.recipient, per);
  }
  const agreements = [...by].map(([recipient, per]) => {
    const [, rows] = [...per].sort((p, q) => q[1].length - p[1].length)[0];
    return { ...rows[0], recipient, agreeing: rows.length, answered: answered.length };
  });
  return { agreements, answered: answered.length, of: SEATS.length };
}

const DAY_MS = 86400000, VOLUME_DAYS = 30;
// THE RESERVE OVER TIME (kanban #1095, the owner 2026-11-03: "Gespielte Runden auf Explorer auch grafisch darstellen, auch Volume, und Reserven"):
// every payment into a federation's reserve carries its time (GET /reserves?all=1, paidIn[].at), so the history is rebuilt from the start, not
// only recorded from now. Read once an hour from three seats; per federation and UTC day the median of what the seats say came in that day
// (kanban #1534: not the longest list, which one seat could pad; an amount that does not parse skips that payment, never the read); the
// reserve held at each day's end, summed over the federations. Payouts out of the reserve (none yet) are taken off on their day.
const HISTORY_SEATS = [0, 1, 7];
// (kanban #1993, #2007, #2040, #2059) THREE ANSWERS OR THE KEPT HISTORY: with one history seat slow the lower median of the other two was the
// smaller one (one seat set every day to 0), with two slow the third alone was the history. A history seat that does not answer is replaced by
// the next seat (at most HISTORY_ROUNDS rounds of asking); fewer than HISTORY_SEATS.length answers leave the kept history. A payment's time
// counts only from HISTORY_FROM_MS to now, and a day enters the history only when its median is above 0: one seat naming a payment in 1900
// (or year -271821, ~1e8 days) no longer starts the history there.
const HISTORY_ROUNDS = 3, HISTORY_FROM_MS = Date.UTC(2026, 7, 1);
async function readReserveHistory(env) {
  const want = HISTORY_SEATS.length;
  const order = [...HISTORY_SEATS, ...SEATS.map((_, i) => i).filter((i) => !HISTORY_SEATS.includes(i))];
  const answers = [];
  for (let round = 0, next = 0; round < HISTORY_ROUNDS && answers.length < want && next < order.length; round++) {
    const ask1 = order.slice(next, next + want - answers.length); next += ask1.length;
    const got = await Promise.all(ask1.map((i) => ask(`${SEATS[i]}/reserves?all=1`, 45000)));
    answers.push(...got.filter((a) => a.body && Array.isArray(a.body.federations)));
  }
  if (answers.length < want) {
    console.log(JSON.stringify({ reserveHistoryShort: { answered: answers.length, of: want } }));
    return JSON.parse((await stateGet(env, 'reserve-history')) || 'null');
  }
  // (kanban #1709, #1773, #1821, #1855): a federation counts only when a strict majority of the history seats that answered list it, and each
  // day's median is over all of them - a seat that does not list the federation (or has nothing that day) counts 0
  const answered = answers.filter((a) => a.body && Array.isArray(a.body.federations));
  const best = new Map();   // federation -> one per-day map per seat that reports it
  for (const a of answered) {
    const seen = new Set();
    for (const f of a.body.federations) {
      if (!f || typeof f.federationId !== 'string' || seen.has(f.federationId)) continue; seen.add(f.federationId);
      const day = new Map();
      for (const x of (Array.isArray(f.paidIn) ? f.paidIn : [])) {
        const t = x && typeof x.at === 'string' ? Date.parse(x.at) : NaN, m = x ? heldMsatOf(x.amountMsat) : null;   // kanban #4214: an object at threw
        if (!Number.isFinite(t) || t < HISTORY_FROM_MS || t > Date.now() || m === null) continue;
        const d = new Date(Math.floor(t / DAY_MS) * DAY_MS).toISOString().slice(0, 10);
        day.set(d, (day.get(d) || 0n) + m);
      }
      if (!best.has(f.federationId)) best.set(f.federationId, []); best.get(f.federationId).push(day);
    }
  }
  const kept = [...best.values()].filter((views) => 2 * views.length > answered.length);
  if (!kept.length) return null;
  const perDay = new Map();
  for (const views of kept) {
    const all = [...views, ...Array(answered.length - views.length).fill(new Map())];
    for (const d of new Set(views.flatMap((v) => [...v.keys()]))) {
      const mid = median(all.map((v) => v.get(d) || 0n));
      if (mid > 0n) perDay.set(d, (perDay.get(d) || 0n) + mid);
    }
  }
  const days = [...perDay.keys()].sort();
  const out = []; let held = 0n;
  if (days.length) for (let t = Date.parse(days[0]); t <= Date.now(); t += DAY_MS) {
    const d = new Date(t).toISOString().slice(0, 10);
    const came = perDay.get(d) || 0n; held += came;
    out.push({ day: d, inMsat: String(came), heldMsat: String(held) });
  }
  const h = { readAt: new Date().toISOString(), federations: kept.length, days: out };
  await statePut(env, 'reserve-history', JSON.stringify(h));
  return h;
}
async function metrics(env) {
  const kept = JSON.parse((await stateGet(env, 'metrics')) || 'null');
  // the volume is a kept reading too (kanban #2231, #2303, audit a44 #49): the json_extract scan below ran on every GET /api/metrics and /metrics
  const volume = await keptRead(env, 'volume', VOLUME_KEEP_MS, readVolume);
  const history = JSON.parse((await stateGet(env, 'reserve-history')) || 'null');
  return { volume, reserve: kept ? kept.reserve : null, referral: kept ? kept.referral : null, readAt: kept ? kept.readAt : null, seats: kept ? kept.seats : null,
    reserveHistory: history };
}
const VOLUME_KEEP_MS = 60000;
async function readVolume(env) {
  const since = Math.floor(Date.now() / DAY_MS) * DAY_MS - (VOLUME_DAYS - 1) * DAY_MS;
  // the stakes of the orders (kanban #683: the gifts and items bought are rows too, not stakes)
  // THE STAKE IS READ BEFORE THE GROUPING (kanban #1459, the owner 2026-11-11: "metrics is offline" - D1_ERROR: out of memory: SQLITE_NOMEM): grouped
  // directly, SQLite sorted each order's whole json (14.5 KB on average, 238 MB in all) by its day; now only the day and the stake are sorted
  const r = await env.DB.prepare(`WITH x AS MATERIALIZED (SELECT stored_ms / ${DAY_MS} AS d, CAST(json_extract(json, '$.entry.stakeMsat') AS INTEGER) AS s
    FROM txs WHERE stored_ms >= ? AND kind = 'order') SELECT d, COUNT(*) AS n, SUM(s) AS msat FROM x GROUP BY d ORDER BY d DESC`).bind(since).all();
  return (r.results || []).map((x) => ({ day: new Date(Number(x.d) * DAY_MS).toISOString().slice(0, 10), txs: Number(x.n), msat: String(x.msat || 0) }));
}

// PLAYED ROUNDS (kanban #1090, the owner 2026-11-03: "Played rounds mit Tages / Wochen / Monats Anzeige", "Auch rueckwirkend seit 1.11",
// "Wieviel Runden insgesamt und pro Spiel, tu da meine Runden RAUS NEHMEN", "nicht CH pauschal ausblenden"): every paid entry the explorer
// keeps (txs, kind order) since 2026-11-01, by its round. An entry is the OWNER's or a BOT's when its key was marked (POST /api/mark, with the
// admin code the page's flag holds, kanban #1092); every other entry is a real player's - no country, no guess. A round is a real players'
// round when at least one of its entries is. Counted per UTC day, ISO week (from Monday) and month, per game.
// ADMIN CODE ROTATED (prepub audit S-03, kanban #4845, owner 2026-12-12): the old code's hash had shipped publicly in this file for 133 versions
const ADMIN_SHA256 = '5539e5d63400f0144dca5dbda9499c073fec941bf8dd687d788526dc5ccf8fa3';
const PLAYED_FROM_MS = Date.UTC(2026, 10, 1);
const sha256Hex = async (t) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(t))))].map((b) => b.toString(16).padStart(2, '0')).join('');
// ADMIN BY ADDRESS (kanban #1414): an address that sent the admin code within ADMIN_IP_DAYS is the admin's - a private window or a fresh browser there
// is flagged too, and its entries are marked without the code. An IPv6 address counts by its /64 (its first four groups, written out).
// AN ADDRESS IS THE ADMIN'S FOR 48 HOURS AFTER ITS LAST CODE MARK (audit 6, kanban #1420; was 90 days): a shared address - a carrier's CGNAT, a hotel's
// Wi-Fi - did not stay flagged for months; the admin's own browser, which marks with the code each minute it plays, keeps it fresh
const ADMIN_IP_HOURS = 48;
export function ipKey(ip) {
  const s = String(ip || '').trim().toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  if (!s) return null;
  const v4 = /^(?:::ffff:)?(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s); if (v4) return v4[1];
  if (!s.includes(':') || s.split('::').length > 2) return s;
  const [head, tail = null] = s.split('::'); const a = head ? head.split(':') : [], b = tail ? tail.split(':') : [];
  const groups = tail === null ? a : [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill('0'), ...b];
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return s;
  return `${groups.slice(0, 4).map((g) => g.padStart(4, '0')).join(':')}::/64`;
}
const callerIp = (request) => ipKey(request.headers.get('cf-connecting-ip'));
async function adminIp(env, request) {
  const ip = callerIp(request); if (!ip) return false;
  const r = await env.DB.prepare('SELECT at_ms FROM admin_ips WHERE ip = ?').bind(ip).first().catch(() => null);
  return !!(r && Date.now() - Number(r.at_ms) < ADMIN_IP_HOURS * 3600000);
}
async function putMarks(env, keys, kind) {
  const at = Date.now();
  for (let i = 0; i < keys.length; i += 50)
    await env.DB.batch(keys.slice(i, i + 50).map((k) => env.DB.prepare('INSERT INTO marked (key, kind, at_ms) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET kind = excluded.kind, at_ms = excluded.at_ms, by_ip = NULLIF(by_ip, \'mark-code\')').bind(k, kind, at)));
  await dropPlayed(env);   // kanban #1680: the counts after a mark are read fresh
}
const keysOf = (b) => [...new Set((Array.isArray(b && b.keys) ? b.keys : []).map((k) => String(k).toLowerCase()).filter((k) => hex64.test(k)))].slice(0, 500);
// POST /api/mark-ip { keys }: the entries of a browser on an admin address, marked as the owner's - no code; any other address is refused.
// ONLY ENTRIES THIS EXPLORER HOLDS, NEVER OVER ANOTHER MARK, AND SAYING WHO (audit 6, kanban #1420): any key was taken and a code or bot mark was
// overwritten, with no record of the address - now a key must be an entry id in txs, a key already marked keeps its mark, and the row names the
// address (by_ip) so it can be found and undone. Answers the keys it took: the page counts only those as sent
// A TEST BROWSER CLOSES BEFORE ITS ENTRY IS HERE (kanban #1466, the owner 2026-11-11: "Sind die Runden vom 11.11 heute von 22 echten spielern? Prüfe das" - all 22 were
// playtest scripts on the admin's address: each placed an order and closed its browser within the minute, before the explorer's next read held the entry,
// so every mark was refused and never asked again - "fix it in code so it won't happen again"): an entry id from an admin address that is not held yet is
// kept in mark_pending and marked when the entry arrives (applyPendingMarks, each poll), for PENDING_MARK_MS. Still only from an admin address, never over
// another mark, by_ip kept. A browser under automation (navigator.webdriver) sends kind 'bot'; every other admin browser 'owner'.
const PENDING_MARK_MS = 2 * DAY_MS;
const pendingTable = (env) => env.DB.prepare('CREATE TABLE IF NOT EXISTS mark_pending (key TEXT PRIMARY KEY, kind TEXT NOT NULL, at_ms INTEGER NOT NULL, by_ip TEXT)').run();
// kanban #4367: the player key column (migration 0011) of the rows stored before it, PLAYER_FILL rows a minute - read through the partial index
// of the unfilled rows, so once all are filled a read costs nothing
const PLAYER_FILL = 500;
export async function fillPlayerKeys(env) {
  await env.DB.prepare(`UPDATE txs SET player = COALESCE(lower(json_extract(json, '$.entry.player')), '')
    WHERE id IN (SELECT id FROM txs WHERE player IS NULL LIMIT ${PLAYER_FILL})`).run();
}

export async function applyPendingMarks(env, now = Date.now()) {
  await pendingTable(env);
  await env.DB.batch([
    env.DB.prepare('INSERT INTO marked (key, kind, at_ms, by_ip) SELECT p.key, p.kind, p.at_ms, p.by_ip FROM mark_pending p WHERE p.key IN (SELECT id FROM txs) ON CONFLICT(key) DO NOTHING'),
    env.DB.prepare('DELETE FROM mark_pending WHERE key IN (SELECT id FROM txs) OR at_ms < ?').bind(now - PENDING_MARK_MS),
  ]);
}
// THE ARENA'S OWN PAGES ONLY (kanban #4339, audit #4138 n90-privacy-faucet-2): /api/mark-ip decides by the caller's address alone, and took any body
// from any origin - a stranger's page sent a no-preflight text/plain POST from the admin's browser and real players' entries were marked as the
// owner's. A browser's mark by address is now taken only when the Origin it names is one of the Arena's own pages (no Origin: not a browser's
// cross-site request), and the preflight names that origin, not *
const ARENA_ORIGIN = /^https:\/\/(?:[a-z0-9-]+\.)*(?:bitcoinarena\.io|bitcoin-arena\.io|bitcoin-arena-site\.pages\.dev)$|^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/;
const arenaOrigin = (request) => { const o = request.headers.get('origin'); return o === null || ARENA_ORIGIN.test(String(o).toLowerCase()); };
async function markByIp(env, request) {
  if (!arenaOrigin(request)) return json({ ok: false, why: 'a mark by address is taken only from the Arena\'s own pages' }, { status: 403 });
  let b; try { b = await request.json(); } catch { return json({ ok: false, why: 'a mark is JSON: { keys }' }, { status: 400 }); }
  if (!(await adminIp(env, request))) return json({ ok: false, why: 'this address is not the admin\'s' }, { status: 403 });
  const kind = b && b.kind === 'bot' ? 'bot' : 'owner';
  const ip = callerIp(request), asked = keysOf(b), at = Date.now(), took = [];
  for (let i = 0; i < asked.length; i += 50) {
    const part = asked.slice(i, i + 50);
    const held = await env.DB.prepare(`SELECT id FROM txs WHERE id IN (${part.map(() => '?').join(',')})`).bind(...part).all().then((r) => new Set((r.results || []).map((x) => x.id))).catch(() => new Set());
    const fresh = part.filter((k) => held.has(k)), later = part.filter((k) => !held.has(k));
    if (fresh.length) await env.DB.batch(fresh.map((k) => env.DB.prepare('INSERT INTO marked (key, kind, at_ms, by_ip) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO NOTHING').bind(k, kind, at, ip)));
    if (later.length) { await pendingTable(env); await env.DB.batch(later.map((k) => env.DB.prepare('INSERT INTO mark_pending (key, kind, at_ms, by_ip) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO NOTHING').bind(k, kind, at, ip))); }
    took.push(...fresh, ...later);   // marked now, or kept until the entry is here: the page need not send them again
  }
  if (took.length) await dropPlayed(env);   // kanban #1680: the counts after a mark are read fresh
  return json({ ok: true, marked: took.length, took, kind, by: 'address' });
}
// THE CODE THAT CAN ONLY MARK (kanban #6975, the owner 2026-12-23: our test players are filtered out). The jobs that tell the explorer our bots' entries hold a code
// of their own, not the admin code. Its hash is the Worker's setting MARK_SHA256, never a constant here; with none set there is no such code. It opens this one door,
// for kind 'bot' alone - 'owner' would keep the caller's address as the admin's, which then marks without any code and shows the admin's flag - and it changes no
// mark that stands. The admin code does everything it did.
// WHAT IT MARKED IS TOLD APART AND BOUNDED: its rows name it (by_ip, migration 0008), so they can be found and undone, and it adds at most MARK_NEW_A_DAY keys
// a day (UTC) that had no mark - entry ids and keys are public, and with marking alone a holder of the code could hide real players. The admin takes a mark back
// at the same door (kind 'none'); a job that still has the key in its files marks it again.
const MARK_BY = 'mark-code';
export const MARK_NEW_A_DAY = 2000;
const sameHex = (a, b) => { let d = a.length ^ b.length; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i % (b.length || 1)); return d === 0; };
/** Which code is this: 'admin', 'mark' or null. */
async function codeOf(env, code) {
  if (typeof code !== 'string') return null;
  const h = await sha256Hex(code.trim()), mark = String(env.MARK_SHA256 || '').trim().toLowerCase();
  if (sameHex(h, env.ADMIN_SHA256 || ADMIN_SHA256)) return 'admin';
  return /^[0-9a-f]{64}$/.test(mark) && sameHex(h, mark) ? 'mark' : null;
}
/** The mark code's marks of the keys that have none, within the day's bound: all of them, or none and why. */
async function addMarks(env, keys, kind, now = Date.now()) {
  const held = new Set();
  for (let i = 0; i < keys.length; i += 50) {
    const part = keys.slice(i, i + 50);
    for (const r of (await env.DB.prepare(`SELECT key FROM marked WHERE key IN (${part.map(() => '?').join(',')})`).bind(...part).all()).results || []) held.add(r.key);
  }
  const fresh = keys.filter((k) => !held.has(k));
  if (!fresh.length) return { ok: true, added: 0 };
  const day = Math.floor(now / DAY_MS) * DAY_MS;
  const today = Number((await env.DB.prepare('SELECT COUNT(*) AS n FROM marked WHERE by_ip = ? AND at_ms >= ?').bind(MARK_BY, day).first()).n);
  if (today + fresh.length > MARK_NEW_A_DAY) return { ok: false, why: `the mark code adds at most ${MARK_NEW_A_DAY} new marks a day (UTC): ${today} today, ${fresh.length} more asked - nothing of this request was marked` };
  for (let i = 0; i < fresh.length; i += 50)
    await env.DB.batch(fresh.slice(i, i + 50).map((k) => env.DB.prepare('INSERT INTO marked (key, kind, at_ms, by_ip) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO NOTHING').bind(k, kind, now, MARK_BY)));
  await dropPlayed(env);
  return { ok: true, added: fresh.length };
}
/** The admin takes marks back (kind 'none'), those waiting for their entry too. */
async function dropMarks(env, keys) {
  await pendingTable(env);
  for (let i = 0; i < keys.length; i += 50) {
    const part = keys.slice(i, i + 50), q = part.map(() => '?').join(',');
    await env.DB.batch(['marked', 'mark_pending'].map((t) => env.DB.prepare(`DELETE FROM ${t} WHERE key IN (${q})`).bind(...part)));
  }
  await dropPlayed(env);
}
async function mark(env, request) {
  let b; try { b = await request.json(); } catch { return json({ ok: false, why: 'a mark is JSON: { keys, kind, code }' }, { status: 400 }); }
  const who = await codeOf(env, b && b.code);
  if (!who) return json({ ok: false, why: 'not the admin code' }, { status: 403 });
  if (who === 'mark') {
    if (b.kind !== 'bot') return json({ ok: false, why: 'that code marks bots only' }, { status: 403 });
    const keys = keysOf(b);
    const added = await addMarks(env, keys, 'bot');
    if (!added.ok) return json({ ok: false, why: added.why }, { status: 429 });
    return json({ ok: true, marked: keys.length, kind: 'bot' });
  }
  if (b.kind === 'none') { const keys = keysOf(b); await dropMarks(env, keys); return json({ ok: true, unmarked: keys.length, kind: 'none' }); }
  if (!['owner', 'bot'].includes(b.kind)) return json({ ok: false, why: 'kind is owner, bot or none' }, { status: 400 });
  // entry ids (transaction ids) or player keys, 64 hex each
  const keys = keysOf(b);
  await putMarks(env, keys, b.kind);
  // the owner's address is kept (kanban #1414): a fresh browser there is the admin's too. A bot's runner is not an admin address
  if (b.kind === 'owner') { const ip = callerIp(request); if (ip) await env.DB.prepare('INSERT INTO admin_ips (ip, at_ms) VALUES (?, ?) ON CONFLICT(ip) DO UPDATE SET at_ms = excluded.at_ms').bind(ip, Date.now()).run().catch(() => null); }
  return json({ ok: true, marked: keys.length, kind: b.kind });
}
const weekOf = (ms) => { const d = new Date(Math.floor(ms / DAY_MS) * DAY_MS); const back = (d.getUTCDay() + 6) % 7; return new Date(d.getTime() - back * DAY_MS).toISOString().slice(0, 10); };
// THE PLAYED ROUNDS, TOLD TO UMAMI (kanban #1110, the owner 2026-11-03: "die events in umami muessen mit unseren gespielten runden im explorer
// übereinstimmen, admin und bot runden ausgenommen"): the page's own events miss what an ad blocker stops or what is not played on the page, and
// they came from admin play too. So the explorer sends them itself, from the same rows /api/played counts, with the same rule: an order is
// real when neither its entry id nor its player key is marked. Each real entry once ('played-entry'), each round with a real entry once
// ('played-round'), at the time it was played (a round at its first order's time, as /api/played dates it), from 2026-11-01. An order is
// told only an hour after it was stored, so the bots' marking (every 10 min) and the owner's have come first. UMAMI_SEND=off stops it.
const UMAMI_SEND_URL = 'https://stats.bitcoinarena.io/api/send', UMAMI_SITE = '024ff09e-c3a6-4dfd-bede-3163eb8be36a', UMAMI_HOST = 'testnet.bitcoinarena.io';
const UMAMI_DELAY_MS = 3600000, UMAMI_PER_RUN = 25;
async function sendPlayed(env, now = Date.now(), post = fetch) {
  if (env.UMAMI_SEND === 'off') return { sent: 0, off: true };
  const rows = ((await env.DB.prepare(`SELECT t.id, t.round, t.app, t.stored_ms AS ms,
      (SELECT MIN(o.stored_ms) FROM txs o WHERE o.round = t.round AND COALESCE(o.kind, 'order') = 'order') AS round_ms,
      EXISTS (SELECT 1 FROM umami_sent u WHERE u.key = 'r:' || t.round) AS round_sent
    FROM txs t WHERE COALESCE(t.kind, 'order') = 'order' AND t.round IS NOT NULL AND t.stored_ms >= ? AND t.stored_ms < ?
      AND NOT EXISTS (SELECT 1 FROM marked m WHERE m.key = t.id OR m.key = lower(json_extract(t.json, '$.entry.player')))
      AND NOT EXISTS (SELECT 1 FROM umami_sent u WHERE u.key = 'e:' || t.id)
    ORDER BY t.stored_ms LIMIT ?`).bind(PLAYED_FROM_MS, now - UMAMI_DELAY_MS, UMAMI_PER_RUN).all()).results) || [];
  let sent = 0; const roundsNow = new Set();
  const tell = async (name, game, ms) => {
    // (kanban #2754) the stats Worker passes a played-* event on only with the secret both Workers hold
    const r = await post(env.UMAMI_SEND_URL || UMAMI_SEND_URL, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 (compatible; arena-explorer)', ...(env.PLAYED_TOKEN ? { 'x-arena-played': env.PLAYED_TOKEN } : {}) },
      body: JSON.stringify({ type: 'event', payload: { website: env.UMAMI_SITE || UMAMI_SITE, hostname: UMAMI_HOST, url: '/played/' + game, name, data: { game }, timestamp: Math.floor(Number(ms) / 1000) } }) });
    if (!r.ok) throw new Error(`umami ${r.status}`);
    sent++;
  };
  // EACH ONE CLAIMED BEFORE IT IS SENT (measured 2026-11-03: a run of 60 took longer than the minute, the next run read the same rows and
  // 11-02 got 15 rounds twice): the row is written first, and a run that finds it written skips it; a send that fails takes it back
  const claim = async (key) => { const r = (await env.DB.prepare('INSERT INTO umami_sent (key, at_ms) VALUES (?, ?) ON CONFLICT(key) DO NOTHING').bind(key, now).run()) || {};
    return Number(r.meta ? r.meta.changes : r.changes) > 0; };
  const unclaim = (key) => env.DB.prepare('DELETE FROM umami_sent WHERE key = ?').bind(key).run();
  for (const x of rows) {
    const game = x.app || 'unknown';
    if (!Number(x.round_sent) && !roundsNow.has(x.round) && await claim('r:' + x.round)) {
      roundsNow.add(x.round);
      try { await tell('played-round', game, x.round_ms ?? x.ms); } catch (e) { await unclaim('r:' + x.round); return { sent, why: e.message }; }
    }
    if (!(await claim('e:' + x.id))) continue;
    try { await tell('played-entry', game, x.ms); } catch (e) { await unclaim('e:' + x.id); return { sent, why: e.message }; }
  }
  return { sent, rows: rows.length };
}

/** EVERY ROUND SINCE THE FIRST ONE HELD HERE, PER GAME (kanban #1197, the homepage's numbers): rounds, settled rounds and entries - nothing that shrinks when nobody plays. */
// kept for TOTALS_KEEP_MS (its max-age) whatever the query (kanban #2231, #2303, audit a44 #49): it grouped every order ever held on each request
const TOTALS_KEEP_MS = 300000;
const totals = (env) => keptRead(env, 'totals', TOTALS_KEEP_MS, readTotals);
async function readTotals(env) {
  const r = await env.DB.prepare(`SELECT app, COUNT(DISTINCT round) AS rounds, COUNT(DISTINCT CASE WHEN settled = 'ACCEPTED' THEN round END) AS settled, COUNT(*) AS entries,
    MIN(stored_ms) AS first FROM txs WHERE kind = 'order' AND round IS NOT NULL GROUP BY app`).all();
  const games = {}; let first = null;
  for (const x of r.results || []) {
    games[x.app || 'unknown'] = { rounds: Number(x.rounds), settled: Number(x.settled), entries: Number(x.entries) };
    if (x.first !== null && (first === null || Number(x.first) < first)) first = Number(x.first);
  }
  const all = Object.values(games).reduce((t, g) => ({ rounds: t.rounds + g.rounds, settled: t.settled + g.settled, entries: t.entries + g.entries }), { rounds: 0, settled: 0, entries: 0 });
  return { since: first === null ? null : new Date(first).toISOString(), readAt: new Date().toISOString(), all, games };
}

// ONE READING A MINUTE, WHOEVER ASKS (kanban #1680, audit #1489 r5): every GET /api/played and /metrics read every order since 2026-11-01 with
// json_extract over its stored json (the read that ran D1 out of memory in #1459) and every marked key - the max-age was only a header, and each
// query string a new URL, so a stranger asking ?x=1, ?x=2, ... ran the whole-table scan each time. Now the answer is kept in state ('played') with
// its time and served from there for PLAYED_KEEP_MS, whatever the query; a new mark (code or admin address) drops the copy, so the counts after
// marking are read fresh.
const PLAYED_KEEP_MS = 60000;
const played = (env) => keptRead(env, 'played', PLAYED_KEEP_MS, readPlayed);
// the list's kept totals too (kanban #2540): a mark changes what the default filter hides
const dropPlayed = (env) => Promise.all([dropKept(env, 'played'), statePut(env, 'recent-totals', '').catch(() => {})]);

// ONE READING AT A TIME, NOT ONE PER REQUEST (kanban #2164, #2231, #2303, audit a44 #49 on #1680): the kept copy was checked and written with
// nothing claimed in between, so every request that came while the first reading was still running found no copy and ran its own whole-table
// scan - a stranger's parallel traffic got (rate x scan time) scans at each expiry. Now, per isolate, the callers of one key share one
// promise (the check of the copy and the reading both); across isolates the reading is claimed in state ('<key>-claim', its time, taken by a
// conditional upsert, held at most KEEP_CLAIM_MS): an isolate that finds the claim taken serves the last copy, even an old one, and reads
// itself only when there is no copy at all. A copy dated in the future is never served. A drop (a new mark) clears the copy and makes a
// reading already running not write its now-old answer.
const KEEP_CLAIM_MS = 30000;
const keptByDb = new WeakMap();   // env.DB -> Map(key -> { gen, flight })
function keptSlot(env, k) {
  let m = keptByDb.get(env.DB); if (!m) keptByDb.set(env.DB, (m = new Map()));
  if (!m.has(k)) m.set(k, { gen: 0, flight: null });
  return m.get(k);
}
async function claimRead(env, k, now) {
  const r = await env.DB.prepare('INSERT INTO state (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v WHERE CAST(state.v AS INTEGER) <= ?')
    .bind(k + '-claim', String(now), now - KEEP_CLAIM_MS).run();
  const changes = r && r.meta && r.meta.changes !== undefined ? r.meta.changes : r && r.changes !== undefined ? r.changes : 1;
  return Number(changes) > 0;
}
function keptRead(env, k, keepMs, read) {
  const slot = keptSlot(env, k);
  if (slot.flight) return slot.flight;
  const gen = slot.gen;
  const p = (async () => {
    // THE DROP GENERATION IN D1, NOT IN THIS ISOLATE (kanban #4335, audit #4138 n90-race-faucet-1): a mark in another isolate bumped only that
    // isolate's slot.gen, so a reading already running here wrote its pre-mark rows back with a fresh `at` and served them for a minute. The
    // generation is a state row; a reading stores its answer only if that row is still what it was before the reading began
    const dbGen = await stateGet(env, k + '-gen').then((v) => String(v || '0')).catch(() => null);
    const kept = await stateGet(env, k).then((v) => (v ? JSON.parse(v) : null)).catch(() => null);
    const age = kept && Number.isFinite(kept.at) ? Date.now() - kept.at : NaN;
    const usable = age >= 0;
    if (usable && age < keepMs) return kept.v;
    let mine = await claimRead(env, k, Date.now()).catch(() => true);
    if (!mine && usable) return kept.v;   // another isolate is reading it now: the last copy meanwhile
    // AND WITH NO COPY AT ALL, IT WAITS FOR THE HOLDER'S (kanban #2544, refute of #1680/#2164): an isolate that lost the claim on a cold
    // start read the whole table itself, so a stranger's requests spread over 10 isolates ran 10 scans while one held the claim. It now
    // polls the state for the holder's copy and reads itself only once the claim is free again (the holder failed, or KEEP_CLAIM_MS ran out)
    for (const until = Date.now() + KEEP_CLAIM_MS; !mine && Date.now() < until;) {
      await new Promise((ok) => setTimeout(ok, 100));
      const now = await stateGet(env, k).then((v) => (v ? JSON.parse(v) : null)).catch(() => null);
      if (now && Number.isFinite(now.at) && Date.now() - now.at >= 0) return now.v;
      mine = await claimRead(env, k, Date.now()).catch(() => false);
    }
    // A READING THAT FAILS SERVES THE LAST COPY AND HOLDS THE CLAIM (kanban #2504, #1489 a44-refute-49-s2): while the whole-table scan failed
    // (the #1459 D1 out-of-memory) nothing was kept and the claim was released at once, so every next request (?x=1, ?x=2, ...) ran the
    // failing scan again and answered 500 though a minute-old copy was in state. Now, with a copy, a failed reading answers that copy and
    // keeps the claim until it runs out (KEEP_CLAIM_MS): every other request meanwhile serves the copy too, and one reading is tried again
    // after it. Only with no copy at all is the claim let go and the failure thrown.
    let failed = false;
    try {
      const v = await read(env);
      if (slot.gen === gen && dbGen !== null) {
        await env.DB.prepare("INSERT INTO state (k, v) SELECT ?, ? WHERE COALESCE((SELECT v FROM state WHERE k = ?), '0') = ? ON CONFLICT(k) DO UPDATE SET v = excluded.v")
          .bind(k, JSON.stringify({ at: Date.now(), v }), k + '-gen', dbGen).run().catch(() => {});
      }
      return v;
    } catch (e) {
      if (usable) { failed = true; return kept.v; }
      throw e;
    } finally {
      if (mine && !failed) await statePut(env, k + '-claim', '0').catch(() => {});
    }
  })();
  slot.flight = p;
  const clear = () => { if (slot.flight === p) slot.flight = null; };
  p.then(clear, clear);
  return p;
}
async function dropKept(env, k) {
  const slot = keptSlot(env, k); slot.gen += 1; slot.flight = null;
  // kanban #4335: and in D1, so a reading running in any isolate does not store its answer
  await env.DB.prepare("INSERT INTO state (k, v) VALUES (?, '1') ON CONFLICT(k) DO UPDATE SET v = CAST(CAST(state.v AS INTEGER) + 1 AS TEXT)").bind(k + '-gen').run().catch(() => {});
  // THE COPY IS MARKED OLD, NOT EMPTIED (kanban #2544): an empty copy after every mark sent every isolate that lost the claim to its own
  // whole-table scan; an old one (at 0) is read fresh by the claim's holder and served meanwhile by the others
  const old = await stateGet(env, k).then((v) => (v ? JSON.parse(v) : null)).catch(() => null);
  await statePut(env, k, old && 'v' in old ? JSON.stringify({ at: 0, v: old.v }) : '').catch(() => {});
}
async function readPlayed(env) {
  const [rows, marks] = await Promise.all([
    env.DB.prepare(`SELECT id, round, app, stored_ms AS ms, settled, json_extract(json, '$.entry.player') AS p FROM txs WHERE kind = 'order' AND stored_ms >= ? AND round IS NOT NULL`).bind(PLAYED_FROM_MS).all(),
    env.DB.prepare('SELECT key, kind FROM marked').all()]);
  const kindOf = new Map((marks.results || []).map((m) => [m.key, m.kind]));
  // each round once: its game, its first entry's time, its entries' kinds, whether it settled
  const rounds = new Map();
  for (const r of rows.results || []) {
    // marked by its entry id (a transaction's id: what our bots keep of each order) or by its player key
    const k = String(r.p || '').toLowerCase(), who = kindOf.get(String(r.id)) || kindOf.get(k) || 'real';
    const x = rounds.get(r.round) || { app: r.app || 'unknown', ms: Number(r.ms), settled: false, entries: { real: 0, owner: 0, bot: 0 }, players: new Set() };
    x.ms = Math.min(x.ms, Number(r.ms)); x.entries[who] += 1; if (who === 'real') x.players.add(k);
    if (r.settled === 'ACCEPTED') x.settled = true;
    rounds.set(r.round, x);
  }
  const out = { day: new Map(), week: new Map(), month: new Map() };
  const add = (map, period, x) => {
    const row = map.get(period) || { period, all: { rounds: 0, real: 0, settled: 0, entries: 0, realEntries: 0, owner: 0, bot: 0, players: new Set() }, games: new Map() };
    for (const t of [row.all, row.games.get(x.app) || (row.games.set(x.app, { rounds: 0, real: 0, settled: 0, entries: 0, realEntries: 0, owner: 0, bot: 0, players: new Set() }), row.games.get(x.app))]) {
      t.rounds += 1; if (x.entries.real) t.real += 1; if (x.settled) t.settled += 1;
      t.entries += x.entries.real + x.entries.owner + x.entries.bot; t.realEntries += x.entries.real; t.owner += x.entries.owner; t.bot += x.entries.bot;
      for (const p of x.players) t.players.add(p);
    }
    map.set(period, row);
  };
  for (const x of rounds.values()) {
    add(out.day, new Date(x.ms).toISOString().slice(0, 10), x);
    add(out.week, weekOf(x.ms), x);
    add(out.month, new Date(x.ms).toISOString().slice(0, 7), x);
  }
  const flat = (t) => ({ rounds: t.rounds, real: t.real, settled: t.settled, entries: t.entries, realEntries: t.realEntries, owner: t.owner, bot: t.bot, realPlayers: t.players.size });
  const list = (map) => [...map.values()].sort((a, b) => (a.period < b.period ? 1 : -1))
    .map((r) => ({ period: r.period, all: flat(r.all), games: Object.fromEntries([...r.games].map(([g, t]) => [g, flat(t)])) }));
  const marked = { owner: 0, bot: 0 }; for (const k of kindOf.values()) marked[k] = (marked[k] || 0) + 1;
  return { from: new Date(PLAYED_FROM_MS).toISOString().slice(0, 10), readAt: new Date().toISOString(), marked, day: list(out.day), week: list(out.week), month: list(out.month) };
}

// WHAT A READ LAST FAILED WITH (kanban #7021: the walk back stood on one window for an hour and only this Worker's log said why). Per read: when it
// last failed, with what, and in how many runs in a row (0 once it works again). Written only when that changes, and it never stops the run
async function noteReads(env, errors) {
  try {
    const reads = JSON.parse((await stateGet(env, 'reads')) || '{}');
    let changed = false;
    for (const [what, why] of Object.entries(errors)) {
      const was = reads[what];
      if (why) reads[what] = { at: Date.now(), why: String(why).slice(0, 200), runs: ((was && was.runs) || 0) + 1 };
      else if (was && was.runs) reads[what] = { ...was, runs: 0 };
      else continue;
      changed = true;
    }
    if (changed) await statePut(env, 'reads', JSON.stringify(reads));
  } catch (e) { console.log(JSON.stringify({ noteReadsError: String(e && e.message ? e.message : e) })); }
}
/** GET /api/reads: the failed reads and where the walk back stands (null before its first whole run; done once it is past its 14 days). */
async function readsState(env) {
  const at = Number(await stateGet(env, 'backfill')) || null;
  return { now: Date.now(), walk: { at, lo: Number(await stateGet(env, 'backfill-lo')) || null, done: at !== null && at <= Date.now() - BACKFILL_UNTIL_MS },
    reads: JSON.parse((await stateGet(env, 'reads')) || '{}') };
}

async function poll(env) {
  // a failed read of the orders does not stop the payments' (kanban #1885, #1920, #1963)
  const n = await readWindow(env, Date.now() - READ_BACK_MS, 500, null).catch((e) => ({ error: String(e && e.message ? e.message : e) }));
  const pay = await readPayments(env, Date.now() - READ_BACK_MS, 500).catch((e) => ({ error: String(e && e.message ? e.message : e) }));
  const events = await readEvents(env).catch((e) => ({ error: String(e && e.message ? e.message : e) }));
  console.log(JSON.stringify({ poll: n, payments: pay, events }));
  await noteReads(env, { orders: n.error, payments: pay.error, events: events.error });
  await paymentsWalk(env).catch((e) => console.log(JSON.stringify({ paymentsWalkError: String(e && e.message ? e.message : e) })));
  // every quarter hour: each app's, kind's and federation's count for the list's filters (a read of every row)
  if (Math.floor(Date.now() / 60000) % 15 === 0 || !(await stateGet(env, 'facets')))
    await readFacets(env).catch((e) => console.log(JSON.stringify({ facetsError: String(e && e.message ? e.message : e) })));
  // every fifth minute: the figures change slowly, and each read asks every seat twice
  if (Math.floor(Date.now() / 60000) % 5 === 0 || !(await stateGet(env, 'metrics')))
    await readMetrics(env).catch((e) => console.log(JSON.stringify({ metricsError: String(e && e.message ? e.message : e) })));
  // every hour: the reserve's history (kanban #1095), three seats' whole lists of payments in
  if (Math.floor(Date.now() / 60000) % 60 === 7 || !(await stateGet(env, 'reserve-history')))
    await readReserveHistory(env).catch((e) => console.log(JSON.stringify({ reserveHistoryError: String(e && e.message ? e.message : e) })));
  let walkError = null;
  await backfill(env).catch((e) => { walkError = String(e && e.message ? e.message : e); console.log(JSON.stringify({ backfillError: walkError })); });
  await noteReads(env, { walk: walkError });
  // every tenth minute: orders still read "pending" past the read-back window (kanban #2881, feedback #103 - 43 of the latest 200, up to
  // 377 h old: past READ_BACK_MS a row was never read again, so a round that ended without a settlement stayed pending for good)
  if (Math.floor(Date.now() / 60000) % 10 === 3)
    await recheckPending(env).catch((e) => console.log(JSON.stringify({ recheckError: String(e && e.message ? e.message : e) })));
}

/** Up to RECHECK_ROWS orders older than the read-back window whose result is still pending, least recently updated first, read again. */
const RECHECK_ROWS = 10;
async function recheckPending(env) {
  const { results } = await env.DB.prepare(`SELECT id, hash FROM txs WHERE kind = 'order' AND stored_ms < ? AND json_extract(json, '$.result.state') = 'pending'
    ORDER BY updated_ms ASC LIMIT ?`).bind(Date.now() - READ_BACK_MS, RECHECK_ROWS).all();
  let changed = 0;
  for (const r of results || []) {
    const tx = await readTx(r.id);
    if (!tx || !tx.found || (tx.kind && tx.kind !== 'order')) { await env.DB.prepare('UPDATE txs SET updated_ms = ? WHERE id = ?').bind(Date.now(), r.id).run(); continue; }
    const w = await keep(env, tx, r.hash);
    if (w) { await w.run(); changed++; } else await env.DB.prepare('UPDATE txs SET updated_ms = ? WHERE id = ?').bind(Date.now(), r.id).run();
  }
  console.log(JSON.stringify({ recheck: { rows: (results || []).length, changed } }));
}

/** Every seat's transactions stored from `since` (at most `limit` each, those before `before` when it is given), merged into D1. */
async function readWindow(env, since, limit, before) {
  const t0 = Date.now();
  const got = await Promise.all(SEATS.map(async (seat) => ({ seat, ...(await ask(`${seat}/txs?since=${since}&limit=${limit}&full=1`, READ_MS)) })));
  const byId = new Map();
  // ONE SEAT'S LIST DOES NOT SPEND THE MINUTE'S D1 QUERIES (kanban #1885, #1920, #1963): guardian-1 alone listed 95,000 made-up ids, each
  // 90 of them a D1 lookup before any agreement, past D1's 1000 queries per invocation - readWindow threw before its writes and no order or
  // payment was stored that minute. Each seat's list is cut to the `limit` asked for, and only an id AGREE seats list is looked up
  for (const g of got) {
    if (!g.body || !Array.isArray(g.body.txs)) continue;
    for (const t of g.body.txs.slice(0, limit)) {
      // ONE SEAT'S JUNK ELEMENT DROPS ONLY THAT ELEMENT (kanban #1600): a null one threw at t.id and no seat's orders were stored that minute
      if (!isRow(t) || !isHexId(t.id) || !t.detail || (before && Number(t.storedMs) >= before)) continue;
      if (!byId.has(t.id)) byId.set(t.id, new Map());
      byId.get(t.id).set(g.seat, { status: 200, body: t.detail });
    }
  }
  for (const [id, per] of byId) if (per.size < AGREE) byId.delete(id);
  // a seat that answered the read and did not list a transaction does not hold it; one that did not answer is said so
  const answered = new Map(got.map((g) => [g.seat, !!(g.body && Array.isArray(g.body.txs))]));
  const ids = [...byId.keys()];
  const hashes = new Map();
  for (let i = 0; i < ids.length; i += 90) {
    const part = ids.slice(i, i + 90);
    const r = await env.DB.prepare(`SELECT id, hash, kind, json FROM txs WHERE id IN (${part.map(() => '?').join(',')})`).bind(...part).all();
    for (const x of r.results || []) hashes.set(x.id, { id: x.id, hash: x.hash, kind: x.kind, support: supportOf(x.json) });
  }
  // the payment rows D1 holds at these ids, or whose federation txid is one of them: how many seats back each (kanban #2440)
  const payBack = new Map();
  const more = (id, n) => payBack.set(id, Math.max(payBack.get(id) || 0, n));
  // 45 ids, as each is bound twice: D1 takes at most 100 bound parameters a query, and past that the whole read fails
  for (let i = 0; i < ids.length; i += 45) {
    const part = ids.slice(i, i + 45), qs = part.map(() => '?').join(',');
    const r = await env.DB.prepare(`SELECT id, fed_txid, json FROM txs WHERE kind <> 'order' AND (id IN (${qs}) OR fed_txid IN (${qs}))`).bind(...part, ...part).all();
    for (const x of r.results || []) { const n = supportOf(x.json); if (byId.has(x.id)) more(x.id, n); if (x.fed_txid && byId.has(x.fed_txid)) more(x.fed_txid, n); }
  }
  const writes = [];
  for (const id of ids) {
    const per = byId.get(id);
    const answers = SEATS.map((seat) => (per.has(seat) ? { seat, ...per.get(seat) }
      : answered.get(seat) ? { seat, status: 404, body: { known: false } } : { seat, status: 0, body: null, why: 'did not answer the read' }));
    const tx = merge(id, answers, null);
    if (!tx.found) continue;   // fewer than AGREE seats hold its entry: not stored, so not counted (kanban #1510)
    // a payment at its id or with it as federation txid that as many seats back or more: this order is made up, not stored (kanban #2440)
    if (payBack.has(id) && support(tx) <= payBack.get(id)) continue;
    const had = hashes.get(id);   // a row { id, hash, kind } since kanban #1696: keep() compares the hash alone
    // A STORED ROW FEWER SEATS BACK NOW IS KEPT (kanban #4282, audit q92-collusion-faucet-1): a seat lists only what it stored since `since`, so
    // past the read-back window every honest seat answered without an order and counted as "does not hold it" - two colluding seats' copy of
    // an old order (another player key, won, a made-up settlement, another day) was the only one merged and replaced the row D1 held for good.
    // A copy fewer seats know than the stored row's replaces it no more (recheckPending's own read of every seat still updates a pending one)
    if (had && support(tx) < had.support) continue;
    const w = await keep(env, tx, had ? had.hash : undefined);
    if (w) writes.push(w);
  }
  for (let i = 0; i < writes.length; i += 50) await env.DB.batch(writes.slice(i, i + 50));
  await applyPendingMarks(env).catch((e) => console.log(JSON.stringify({ pendingMarksError: String(e && e.message ? e.message : e) })));
  await fillPlayerKeys(env).catch((e) => console.log(JSON.stringify({ playerKeysError: String(e && e.message ? e.message : e) })));
  // where the first full page of a seat ends, when that is before `before`: null when every seat's part of the window was read to its end
  const ends = got.map((g) => { const l = g.body && g.body.txs; return Array.isArray(l) && l.length >= limit ? keptNum(l[limit - 1] && l[limit - 1].storedMs) : NaN; })
    .filter((x) => before && x < before);
  return { seats: [...answered.values()].filter(Boolean).length, txs: ids.length, written: writes.length, cutMs: ends.length ? Math.min(...ends) : null, ms: Date.now() - t0 };
}

// THE LIST'S FILTERS (kanban #683, 2026-10-26: "I don't see other apps in the explorer"): the apps, kinds and federations over every row D1
// holds, not over the newest 1000 - kept in KV, read again each quarter hour
async function readFacets(env) {
  const r = await env.DB.prepare('SELECT kind, app, federation, COUNT(*) AS n FROM txs GROUP BY kind, app, federation').all();
  const sum = (key) => { const m = new Map(); for (const x of r.results || []) { const k = x[key] === null ? '-' : x[key]; m.set(k, (m.get(k) || 0) + Number(x.n)); }
    return [...m].map(([v, n]) => ({ [key]: v, n })).sort((a, b) => b.n - a.n); };
  const f = { apps: sum('app'), kinds: sum('kind'), feds: sum('federation').filter((x) => x.federation !== '-'), total: (r.results || []).reduce((t, x) => t + Number(x.n), 0), readAt: new Date().toISOString() };
  await statePut(env, 'facets', JSON.stringify(f));
  return f;
}
async function facets(env) { return JSON.parse((await stateGet(env, 'facets')) || 'null') || readFacets(env); }

// A ROW'S CURSOR: its time and id, "<ms>_<id>" - a page goes on before or after it (kanban #683: "Add paging to the explorer to display more
// than a 1000")
const cursorOf = (x) => `${Number(x.stored_ms)}_${x.id}`;
const cursorIn = (c) => { const m = /^(\d{1,16})_([0-9a-f]{64})$/.exec(String(c || '')); return m ? { ms: Number(m[1]), id: m[2] } : null; };
/** The filters a page is asked with, as SQL: app (- for none), kind, fed, since (seconds back), q (hex: part of an id, round or federation transaction). */
// A SEARCH WALKS THE TABLE ONLY INSIDE THE MINUTE'S BUDGET (kanban #2758, #1489 r7-faucet-2): `q` was matched with instr() over id, round and
// fed_txid on every row, newest first, looking for a page - a q that matches nothing walked all of txs, with the marked-hidden json_extract per
// row, and each fresh q is a fresh URL (the #2540 totals bound the count, not the page). Now a whole 64-hex q is an exact match on the three
// indexed columns; a part of one is matched anywhere in them (instr, as before) only while its filter is one of the minute's kept totals or
// there is room for it (recentTotal's RECENT_TOTAL_KEYS) - past that it matches the start of an id, round or federation transaction only,
// read through their indexes, never by walking the table. `substring: false` asks for that.
function filterSql(q, now = Date.now(), { substring = true } = {}) {
  const where = [], binds = [];
  const app = String(q.get('app') || '');
  if (app === '-') where.push('app IS NULL'); else if (app) { where.push('app = ?'); binds.push(app.slice(0, 80)); }
  const kind = String(q.get('kind') || '');
  if (kind) { where.push('kind = ?'); binds.push(kind.slice(0, 20)); }
  const fed = String(q.get('fed') || '').toLowerCase();
  if (hex64.test(fed)) { where.push('federation = ?'); binds.push(fed); }
  const since = Number(q.get('since'));
  if (Number.isFinite(since) && since > 0) { where.push('stored_ms >= ?'); binds.push(now - since * 1000); }
  const part = String(q.get('q') || '').toLowerCase();
  // and every transaction a liquidation or a slash names (kanban #723)
  // instr, not LIKE: D1 refuses a LIKE pattern over 50 bytes, so a whole 64-hex id ("%" + 64 + "%") answered 500 (kanban #1107, 2026-11-03)
  // (2.0) and a liquidation's or slash's named transactions (txids, kanban #723): matched only on those kinds' rows, read through txs_kind_stored
  if (hex64.test(part)) { where.push("txs.id IN (SELECT id FROM txs WHERE id = ? UNION SELECT id FROM txs WHERE round = ? UNION SELECT id FROM txs WHERE fed_txid = ? UNION SELECT id FROM txs WHERE kind IN ('liquidation', 'slash') AND instr(txids, ?) > 0)"); binds.push(part, part, part, part); }
  else if (/^[0-9a-f]{1,63}$/.test(part) && substring) { where.push('(instr(id, ?) > 0 OR instr(round, ?) > 0 OR instr(fed_txid, ?) > 0 OR instr(txids, ?) > 0)'); binds.push(part, part, part, part); }
  else if (/^[0-9a-f]{1,63}$/.test(part)) { const hi = part + 'g';   // past the last hex digit: [part, part+'g') is every value that starts with part
    where.push("txs.id IN (SELECT id FROM txs WHERE id >= ? AND id < ? UNION SELECT id FROM txs WHERE round >= ? AND round < ? UNION SELECT id FROM txs WHERE fed_txid >= ? AND fed_txid < ? UNION SELECT id FROM txs WHERE kind IN ('liquidation', 'slash') AND (txids >= ? AND txids < ? OR instr(txids, ?) > 0))");
    binds.push(part, hi, part, hi, part, hi, part, hi, ' ' + part); }
  // OUR BOTS' AND THE OWNER'S TRANSACTIONS LEFT OUT (kanban #1107, the owner 2026-11-03: "bot Transaktionen und admin tx standardmäßig ausblenden, es
  // gibt ein flag um es einzublenden"): an order whose entry id or player key is marked (POST /api/mark), and every other transaction of a round
  // whose orders are all marked; ?marked=1 shows them
  if (q.get('marked') !== '1') {
    // the player key from its column (kanban #4367: no parse of the stored json per walked row), from the json only for a row not filled yet
    const markedOrder = (t) => `EXISTS (SELECT 1 FROM marked m WHERE m.key = ${t}.id OR m.key = NULLIF(COALESCE(${t}.player, lower(json_extract(${t}.json, '$.entry.player'))), ''))`;
    where.push(`NOT ${markedOrder('txs')}`);
    where.push(`NOT (txs.round IS NOT NULL AND COALESCE(txs.kind, 'order') != 'order'
      AND EXISTS (SELECT 1 FROM txs o WHERE o.round = txs.round AND COALESCE(o.kind, 'order') = 'order')
      AND NOT EXISTS (SELECT 1 FROM txs o WHERE o.round = txs.round AND COALESCE(o.kind, 'order') = 'order' AND NOT ${markedOrder('o')}))`);
  }
  return { where, binds };
}
const ROW_SQL = `SELECT id, round, app, federation, stored_ms, kind, json_extract(json, '$.entry.stakeMsat') AS stake, json_extract(json, '$.amountMsat') AS amount,
  json_extract(json, '$.payment.item') AS item, json_extract(json, '$.result.state') AS rstate, json_extract(json, '$.result.netMsat') AS rnet,
  json_extract(json, '$.result.payoutMsat') AS rpaid, json_extract(json, '$.status') AS status FROM txs`;
const rowOut = (x) => ({ id: x.id, kind: x.kind || 'order', round: x.round, app: x.app, federation: x.federation, storedMs: Number(x.stored_ms),
  // with its amount (2026-10-24: "Also add the amount to the list page in sats"): an order's stake, msat; a gift's or purchase's total
  stakeMsat: x.stake !== null && x.stake !== undefined ? String(x.stake) : x.amount !== null && x.amount !== undefined ? String(x.amount) : null, item: x.item || null,
  // a liquidation's or a slash's step reached (kanban #723)
  ...(x.status ? { status: x.status } : {}),
  result: x.rstate ? { state: x.rstate, netMsat: x.rnet === null ? null : String(x.rnet), payoutMsat: x.rpaid === null ? null : String(x.rpaid) } : null });

/** One page of the list, newest first: { txs, older, newer, total, facets } - older/newer the cursors of the pages beside it, or null. */
// TWO FILTERS, THE NARROWER ONE'S INDEX (kanban #4324, audit #4138 n90-fixbypass-faucet-1, bypass of #2758/#2985): SQLite uses one index per query, so
// ?kind=order&app=<fresh> (or ?fed=<live>&app=<fresh>) read every order through txs_kind_stored (txs_fed_stored) to find no match, per request, with no
// budget. With two or more of app / kind / fed the page query reads through the index of the one the kept facets count fewest rows for (a value
// they do not know: none), the app's when no facets are kept
async function pageIndexFor(env, q) {
  const app = String(q.get('app') || ''), kind = String(q.get('kind') || ''), fed = String(q.get('fed') || '').toLowerCase();
  const eq = [];
  if (app && app !== '-') eq.push({ index: 'txs_app_stored', list: 'apps', key: 'app', v: app.slice(0, 80) });
  if (kind) eq.push({ index: 'txs_kind_stored', list: 'kinds', key: 'kind', v: kind.slice(0, 20) });
  if (hex64.test(fed)) eq.push({ index: 'txs_fed_stored', list: 'feds', key: 'federation', v: fed });
  if (eq.length < 2) return null;
  let f = null; try { f = await facets(env); } catch { f = null; }
  if (!f || typeof f !== 'object') return (eq.find((e) => e.key === 'app') || eq[0]).index;
  const n = (e) => { const x = Array.isArray(f[e.list]) ? f[e.list].find((r) => r && r[e.key] === e.v) : null; return x ? Number(x.n) || 0 : 0; };
  return eq.reduce((a, b) => (n(b) < n(a) ? b : a)).index;
}
async function recent(env, q = new URLSearchParams()) {
  const limit = Math.min(PAGE_MAX, Math.max(1, Number(q.get('limit')) || PAGE));
  // (kanban #2758) a part of an id is searched anywhere only inside the minute's budget of kept totals
  const part = String(q.get('q') || '').toLowerCase();
  // A SUBSTRING WALK TAKES A COUNT SLOT FIRST (kanban #4776, audit wf20 c2-pat-faucet-1, gap in #2758 left by #4377): totalRoom() read only the
  // 'recent-totals' row, which one parallel burst leaves nearly empty (all read the same old row, the last write wins) while it takes every slot;
  // a fresh ?q= then saw room, walked the whole table with instr(), found no slot for its count and was never kept - so every following fresh q
  // walked again, unbounded. Now a q not already kept walks only after it took one of the RECENT_TOTAL_KEYS slot rows (the same slot its count
  // then uses); with no slot free it is matched by prefix through the indexes (substring: false)
  let substring = true, slot = false;
  if (/^[0-9a-f]{1,63}$/.test(part)) {
    const room = await totalRoom(env, q);
    if (room !== 'kept') substring = slot = room ? await recentTotalSlot(env, Date.now()).catch(() => false) : false;
  }
  const { where, binds } = filterSql(q, Date.now(), { substring });
  const before = cursorIn(q.get('before')), after = before ? null : cursorIn(q.get('after'));
  const at = before || after;
  const w = at ? [...where, after ? '(stored_ms > ? OR (stored_ms = ? AND id > ?))' : '(stored_ms < ? OR (stored_ms = ? AND id < ?))'] : where;
  const useIndex = await pageIndexFor(env, q);   // kanban #4324
  const sql = `${useIndex ? ROW_SQL.replace(' FROM txs', ` FROM txs INDEXED BY ${useIndex}`) : ROW_SQL}${w.length ? ' WHERE ' + w.join(' AND ') : ''} ORDER BY stored_ms ${after ? 'ASC' : 'DESC'}, id ${after ? 'ASC' : 'DESC'} LIMIT ?`;
  const got = ((await env.DB.prepare(sql).bind(...binds, ...(at ? [at.ms, at.ms, at.id] : []), limit + 1).all()).results) || [];
  const more = got.length > limit;
  let rows = got.slice(0, limit);
  // NEWER THAN A ROW, UP TO THE NEWEST: read upwards and turned round; at the top, the first page itself (a full page, no cursor)
  if (after && !more) return recent(env, new URLSearchParams([...q].filter(([k]) => k !== 'after')));
  if (after) rows = rows.reverse();
  const total = await recentTotal(env, q, where, binds, Date.now(), { slot });
  return { txs: rows.map(rowOut), older: rows.length && (after || more) ? cursorOf(rows[rows.length - 1]) : null,
    newer: rows.length && (after || before) ? cursorOf(rows[0]) : null, total, limit, facets: await facets(env) };
}
// THE LIST'S TOTAL, ONE COUNT A MINUTE PER FILTER (kanban #2540, audit #1489 r13): recent() counted every row of txs under the default marked-hidden
// filter - per row a json_extract over its whole stored json and a sub-select over every order of its round - on each GET /api/recent and /, and every
// query string (?x=1, ?x=2, ...) is a new URL, so one stranger ran the whole-table count per request (#1680 kept /api/played to one reading a minute;
// the list was left out). Now each total is kept in state ('recent-totals') under its filter alone - app, kind, fed, since, q, marked as filterSql reads
// them, every other parameter ignored - for RECENT_TOTAL_KEEP_MS; at most RECENT_TOTAL_KEYS filters are counted a minute, a further new filter is
// answered total: null (the page shows the list without its count) until a kept one runs out. A new mark drops the copy with the played counts.
const RECENT_TOTAL_KEEP_MS = 60000;
const RECENT_TOTAL_KEYS = 32;
function totalKey(q) {
  const app = String(q.get('app') || '').slice(0, 80), kind = String(q.get('kind') || '').slice(0, 20), fed = String(q.get('fed') || '').toLowerCase();
  const since = Number(q.get('since')), part = String(q.get('q') || '').toLowerCase();
  return JSON.stringify([app, kind, hex64.test(fed) ? fed : '', Number.isFinite(since) && since > 0 ? since : 0,
    /^[0-9a-f]{1,64}$/.test(part) ? part : '', q.get('marked') === '1' ? 1 : 0]);
}
/** Is `q`'s filter one of the minute's kept totals, or is there room for it (kanban #2758: a substring search is walked only then)? */
async function totalRoom(env, q, now = Date.now()) {
  const key = totalKey(q);
  const read = await stateGet(env, 'recent-totals').then((v) => (v ? JSON.parse(v) : null)).catch(() => null);
  const live = (e) => e && Number.isFinite(e.at) && now - e.at >= 0 && now - e.at < RECENT_TOTAL_KEEP_MS;
  const kept = read && typeof read === 'object' && !Array.isArray(read) ? Object.entries(read).filter(([, e]) => live(e)) : [];
  // 'kept' when its total is kept (kanban #4776: no slot needed then), true when there is room, false when there is none
  return kept.some(([k]) => k === key) ? 'kept' : kept.length < RECENT_TOTAL_KEYS;
}
async function recentTotalSlot(env, now) {
  await env.DB.prepare(`WITH RECURSIVE i(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM i WHERE n + 1 < ?)
    INSERT OR IGNORE INTO state (k, v) SELECT 'recent-totals-slot-' || n, '0' FROM i`).bind(RECENT_TOTAL_KEYS).run();
  const r = await env.DB.prepare(`UPDATE state SET v = ? WHERE k = (SELECT k FROM state WHERE k >= 'recent-totals-slot-' AND k < 'recent-totals-slot.'
    AND (CAST(v AS INTEGER) <= ? OR CAST(v AS INTEGER) > ?) LIMIT 1)`).bind(String(now), now - RECENT_TOTAL_KEEP_MS, now).run();
  const changes = r && r.meta && r.meta.changes !== undefined ? r.meta.changes : r && r.changes !== undefined ? r.changes : 1;
  return Number(changes) > 0;
}
async function recentTotal(env, q, where, binds, now = Date.now(), { slot = false } = {}) {
  const key = totalKey(q);
  const read = await stateGet(env, 'recent-totals').then((v) => (v ? JSON.parse(v) : null)).catch(() => null);
  const live = (e) => e && Number.isFinite(e.at) && now - e.at >= 0 && now - e.at < RECENT_TOTAL_KEEP_MS;
  const kept = Object.fromEntries(read && typeof read === 'object' && !Array.isArray(read) ? Object.entries(read).filter(([, e]) => live(e)) : []);
  if (Object.prototype.hasOwnProperty.call(kept, key)) return kept[key].n;
  if (Object.keys(kept).length >= RECENT_TOTAL_KEYS) return null;
  // A COUNT IS CLAIMED IN STATE FIRST (kanban #4377, audit faucet-a10-2-1): requests that arrived together all read the same old row, all saw
  // room and each ran its own whole-table count, and the last write won, so the 32-a-minute bound never filled. Now each count takes one of
  // RECENT_TOTAL_KEYS slot rows ('recent-totals-slot-<i>', v = the time it was taken) by one UPDATE of a slot taken
  // RECENT_TOTAL_KEEP_MS or more ago; a request that finds no slot free answers total: null like one past the kept row's room
  // (kanban #4776) a substring search's slot was taken in recent() before it walked; that slot is this count's
  if (!slot && !(await recentTotalSlot(env, now).catch(() => false))) return null;
  const count = await env.DB.prepare(`SELECT COUNT(*) AS n FROM txs${where.length ? ' WHERE ' + where.join(' AND ') : ''}`).bind(...binds).first();
  const n = count ? Number(count.n) : null;
  kept[key] = { at: now, n };
  await statePut(env, 'recent-totals', JSON.stringify(kept)).catch(() => {});
  return n;
}

async function txOf(env, ctx, id, caller = null) {
  // by its id, or a gift's or purchase's by its federation transaction - what the wallet history names (kanban #682)
  // AN ORDER'S ID SHOWS THE ORDER (kanban #2201, #1599, #1489 a44): two agreeing seats could list a gift with a fresh id whose federation
  // txid is a real order's entry id (or a gift row holding the order's id itself, until the minute reads the order), and until D1 held
  // that order, /api/tx/<order> and /tx/<order> served the seats' made-up 21M BTC gift as cached without asking the seats. Only an order
  // row with this id is served from D1 straight away; a payment row (by its id, or another row's by fed_txid) is served only after the
  // seats were asked and agree on no order with this id - an order they do agree on is kept (it takes the id back, #1599) and shown.
  // WHERE AN ORDER AND A PAYMENT MEET, THE ONE MORE SEATS BACK (kanban #2440, #2525): an order row with this id is served at once unless
  // a payment whose federation txid is this id has more seats behind it; a found order takes the id from a payment (by its id or its
  // txid) only when more seats back the order - two seats' made-up order at a stored gift's txid no longer shows instead of the gift.
  const own = await env.DB.prepare('SELECT json, kind FROM txs WHERE id = ?').bind(id).first();
  const alias = own && own.kind !== 'order' ? null : await env.DB.prepare("SELECT json FROM txs WHERE fed_txid = ? AND id <> ? AND kind <> 'order' LIMIT 1").bind(id, id).first();
  if (own && own.kind === 'order') {
    const row = alias && supportOf(alias.json) > supportOf(own.json) ? alias : own;
    return { ...JSON.parse(row.json), cached: true };
  }
  const row = own || alias;
  if (!mayReadLive(caller, id)) return row ? { ...JSON.parse(row.json), cached: true } : notFoundYet(id);   // kanban #2697
  const tx = notedMiss(await readTx(id));
  if (tx.found && !(row && support(tx) <= supportOf(row.json))) { const w = await keep(env, tx, null); if (w) ctx.waitUntil(w.run()); return tx; }
  if (row) return { ...JSON.parse(row.json), cached: true };
  // or a liquidation's or a slash's by any transaction it names (kanban #723): the escrow, a payout, the remainder, path B
  const ev = await env.DB.prepare(`SELECT json FROM txs WHERE kind IN ('liquidation', 'slash') AND txids LIKE ? LIMIT 1`).bind(`%${id}%`).first();
  if (ev) return { ...JSON.parse(ev.json), cached: true };
  return tx;
}

// what D1 holds, built into the page (no "Loading …"): a <script> before the page's own, its JSON safe inside HTML
export async function inline(env, request, data) {   // exported for its test (kanban #5396)
  const page = await env.ASSETS.fetch(new Request(new URL('/', request.url), request));
  // kanban #5396: a function, not a string - in a string replacement $` $' $& in a seat's data were patterns that spliced the page into the script
  const inlineTag = `<script>window.EXPLORER_DATA = ${JSON.stringify(data).replace(/</g, '\\u003c')};</script>\n</head>`;
  const html = (await page.text()).replace('</head>', () => inlineTag);
  return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
}

// THE OLD DOMAIN (kanban #937): every (sub)domain of it sends to the same place on the new one, path and query kept
const OLD_DOMAIN = /(^|\.)bitcoin-arena\.io$/;
const moved = (url) => { if (!OLD_DOMAIN.test(url.hostname)) return null; const to = new URL(url); to.hostname = url.hostname.replace(/bitcoin-arena\.io$/, 'bitcoinarena.io'); return Response.redirect(to.toString(), 308); };
export { sendPlayed };
export default {
  // the health copy on its own trigger (kanban #686): its own run, so its fetches do not count against the transactions' read
  async scheduled(event, env, ctx) {
    ctx.waitUntil(event.cron === HEALTH_CRON ? readHealth(env).catch((e) => console.log(JSON.stringify({ healthError: String(e && e.message ? e.message : e) })))
      : Promise.all([poll(env), sendPlayed(env).then((r) => { if (r.sent || r.why) console.log(JSON.stringify({ umami: r })); }).catch((e) => console.log(JSON.stringify({ umamiError: String(e && e.message ? e.message : e) })))]));
  },
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
  { const went = moved(url); if (went) return went; }
    if (url.pathname === '/robots.txt') return new Response('User-agent: *\nAllow: /\n', { headers: { 'content-type': 'text/plain' } });
    if (url.pathname === '/api/recent') return json(await recent(env, url.searchParams), { maxAge: 10 });
    if (url.pathname === '/api/metrics') return json(await metrics(env), { maxAge: 30 });
    if (url.pathname === '/api/played') return json(await played(env), { maxAge: 60 });
    if (url.pathname === '/api/totals') return json(await totals(env), { maxAge: 300 });
    if (url.pathname === '/api/reads') return json(await readsState(env), { maxAge: 10 });
    if (url.pathname === '/api/mark' && request.method === 'OPTIONS') return new Response(null, { headers: { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'content-type' } });
    if (url.pathname === '/api/mark' && request.method === 'POST') return mark(env, request);
    if (url.pathname === '/api/mark-ip' && request.method === 'OPTIONS') return new Response(null, { headers: { 'access-control-allow-origin': arenaOrigin(request) && request.headers.get('origin') ? request.headers.get('origin') : 'https://testnet.bitcoinarena.io', vary: 'origin', 'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'content-type' } });
    if (url.pathname === '/api/mark-ip' && request.method === 'POST') return markByIp(env, request);
    // ONLY TO THE ARENA'S OWN PAGES (kanban #4341, audit #4138 n90-privacy-faucet-1): with ACAO * any page could read whether its visitor is the
    // Arena's admin (and learn his address is flagged). A foreign Origin is answered admin:false and no CORS header; an Arena origin is named
    if (url.pathname === '/api/admin-ip') {
      const origin = request.headers.get('origin');
      if (!arenaOrigin(request)) return new Response(JSON.stringify({ ok: true, admin: false }), { headers: { 'content-type': 'application/json', 'cache-control': 'no-store', vary: 'origin' } });
      return new Response(JSON.stringify({ ok: true, admin: await adminIp(env, request) }), { headers: { 'content-type': 'application/json', 'cache-control': 'no-store', vary: 'origin',
        ...(origin ? { 'access-control-allow-origin': origin } : {}) } });
    }
    if (url.pathname === '/api/health') {
      const kept = await env.EXPLORER.get('health');
      return kept ? new Response(kept, { headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'cache-control': 'public, max-age=20' } })
        : json({ why: 'no copy read yet' }, { status: 404 });
    }
    if (url.pathname === '/metrics' || url.pathname === '/metrics/') return inline(env, request, { metrics: await metrics(env), played: await played(env).catch(() => null) });
    const m = /^\/api\/tx\/([0-9a-f]{64})$/.exec(url.pathname);
    if (m) {
      const caller = callerIp(request);
      const tx = url.searchParams.has('fresh') ? (mayReadLive(caller, m[1]) ? notedMiss(await readTx(m[1])) : await txOf(env, ctx, m[1], caller)) : await txOf(env, ctx, m[1], caller);
      return json(tx, { status: tx.found ? 200 : 404 });
    }
    const p = /^\/tx\/([0-9a-f]{64})\/?$/.exec(url.pathname);
    if (p) return inline(env, request, { tx: await txOf(env, ctx, p[1], callerIp(request)) });
    if (url.pathname === '/' || url.pathname === '/index.html') return inline(env, request, { recent: await recent(env, url.searchParams) });
    return env.ASSETS.fetch(request);
  },
};
