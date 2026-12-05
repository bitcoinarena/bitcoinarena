// THE SITE IS OPEN (kanban #611, 2026-10-24: "Remove the password from the website so everything works as expected"): it was
// behind a password form (SITE_PASSWORD, cookie ba_gate) since 2026-10-08, and the games screen's "Docs" link opened that form. Every
// page is served as it is. A link from the gated days still works: /__login and ?password=... land on the page they named, without a form.
import { scanChain } from './chain-scan.js';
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
const SEASON_ANSWER_MAX = 4 * 1024 * 1024;   // kanban #2828: a season seat's network board is a few hundred KB

// THE NODES, AS BITCOIN NAMES THEM: the cron below reads testnet4 through mempool.space every 2 minutes and
// keeps the read in KV; /api/chain-nodes hands it out at once. It is evidence, not a verdict - the page (www/js/
// chain-nodes.js) proves every transaction into its block and checks every signature before it believes a node.
const CHAIN_KEY = 'chain:testnet4';
async function chainNodes(env, ctx) {
  let body = await env.CHAIN.get(CHAIN_KEY);
  if (!body) { body = JSON.stringify(await scanChain(null)); ctx.waitUntil(env.CHAIN.put(CHAIN_KEY, body)); }
  return new Response(body, { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=30', 'Access-Control-Allow-Origin': '*' } });
}

// THE LAST BOARD, KEPT (kanban #941): a seat takes 5-13 s to merge a season from every seat, so the page shows this at once and asks the seats behind it. The board is the
// seats' own answer, read every 30 min by the cron for the 7-day boards and when someone looks at another, at most once in 30 min.
// ONLY THE CRON WRITES A BOARD TO KV (kanban #1703, #1768): KV puts are the whole account's daily allowance, and a request wrote one each time it saw a
// stale or missing board - 200 concurrent GETs made 200 puts, with no sign-in. A request's read now goes to this isolate's memory and the colo's
// edge cache (neither spends a KV put), one read per board at a time (SEASON_READS) and at most one every SEASON_RETRY_MS after a failed one.
const SEASON_SEATS = ['https://tn4.bitcoin-arena.io/guardian-1', 'https://tn4.bitcoin-arena.io/guardian-2', 'https://tn4.bitcoin-arena.io/guardian-3'];
const SEASON_GAMES = ['nextblock', 'rock-paper-scissors', 'btc-updown-15m'], SEASON_DAYS = [7, 30, 90], SEASON_FRESH_MS = 1800000;
const seasonKey = (game, days) => `season:${game}:${days}`;
const SEASON_RETRY_MS = 60000;
const seasonMem = new Map(), SEASON_READS = new Map(), seasonFailed = new Map();
const keptAt = (kept) => Number(/^\{"at":(\d+)/.exec(kept || '')?.[1] || 0);
const edgeCache = () => { try { return typeof caches !== 'undefined' && caches.default ? caches.default : null; } catch { return null; } };
const edgeUrl = (key) => `https://bitcoinarena.io/__season-cache/${encodeURIComponent(key)}`;
// NOT ONE SEAT'S WORD (kanban #2698, #1489 r4-faucet-13): the board was Promise.any over the three seats - the first parseable answer, so the
// fastest seat showed any ranking it liked (a made-up leader, real players left out) for 30 minutes, and the tester report read it from KV.
// Now all three are read: a board two of them answer with the same rows is taken (each seat's answer names its own node, so the rows are
// compared); else each row two of them list the same way; fewer than two answers keep the last copy.
// EVERY FIELD, NOT ONLY THE ROWS (kanban #3677, #1489 r1-faucet-1): the rows were compared but the first agreeing seat's board was served
// whole, so one seat set rounds, days, leftOut, agree and seats. A board naming another window than the one asked is not counted; each other
// field is served only where two seats send the same bytes for it, else left out (`node` names one seat and is always null).
const agreedBoard = (texts, days = null) => {
  const boards = texts.map((t) => { try { const b = JSON.parse(t); return b && typeof b === 'object' && Array.isArray(b.rows) ? b : null; } catch { return null; } })
    .filter(Boolean).filter((b) => days === null || b.days === undefined || Number(b.days) === days);
  if (boards.length < 2) throw new Error(`${boards.length} of ${SEASON_SEATS.length} seats answered a board: one seat's word is not the board`);
  const twoSay = (vals) => vals.find((v, i) => v !== undefined && vals.some((o, j) => j !== i && o === v));
  const out = {};
  for (const k of new Set(boards.flatMap((b) => Object.keys(b)))) {
    if (k === 'rows' || k === 'node' || k === 'merged') continue;
    const v = twoSay(boards.map((b) => (Object.prototype.hasOwnProperty.call(b, k) ? JSON.stringify(b[k]) : undefined)));
    if (v !== undefined) out[k] = JSON.parse(v);
  }
  out.node = null;
  const rowsOf = boards.map((b) => JSON.stringify(b.rows));
  const same = twoSay(rowsOf);
  if (same !== undefined) return JSON.stringify({ ...out, rows: JSON.parse(same) });
  const count = new Map(); for (const b of boards) for (const r of new Set(b.rows.map((x) => JSON.stringify(x)))) count.set(r, (count.get(r) || 0) + 1);
  const rows = [], seen = new Set();
  for (const b of boards) for (const x of b.rows) { const k = JSON.stringify(x); if (count.get(k) >= 2 && !seen.has(k)) { seen.add(k); rows.push(x); } }
  // ONE ROW PER PLAYER (kanban #4166, audit #4138 q90-seat-faucet-1): agreement was counted per row, so one seat listing both honest versions
  // of an active player's row (rounds 12 and 13) had each "listed by two seats" and the board named that player twice; a player with two
  // agreed versions is left out, as a row no two seats agree on is
  const versions = new Map(); for (const x of rows) { const p = JSON.stringify(x && x.player); versions.set(p, (versions.get(p) || 0) + 1); }
  return JSON.stringify({ ...out, rows: rows.filter((x) => versions.get(JSON.stringify(x && x.player)) === 1), merged: true });
};
// one read of a board from the seats per isolate at a time; the answer goes to memory and the edge cache, never to KV
const fetchSeason = (game, days) => {
  const key = seasonKey(game, days);
  if (SEASON_READS.has(key)) return SEASON_READS.get(key);
  const p = (async () => {
    try {
      const said = await Promise.allSettled(SEASON_SEATS.map(async (s) => { const r = await fetch(`${s}/season?game=${game}&days=${days}&scope=network`, { signal: AbortSignal.timeout(25000) }); if (!r.ok) throw new Error(String(r.status)); return textUpTo(r, SEASON_ANSWER_MAX); }));
      const body = agreedBoard(said.filter((x) => x.status === 'fulfilled').map((x) => x.value), days);   // kanban #2698, #3677
      const kept = `{"at":${Date.now()},"season":${body}}`;
      seasonMem.set(key, kept); seasonFailed.delete(key);
      const edge = edgeCache();
      if (edge) await edge.put(edgeUrl(key), new Response(kept, { headers: { 'content-type': 'application/json', 'cache-control': `public, max-age=${SEASON_FRESH_MS / 1000}` } })).catch(() => {});
      return kept;
    } catch (e) { seasonFailed.set(key, Date.now()); throw e; }
  })().finally(() => SEASON_READS.delete(key));
  SEASON_READS.set(key, p);
  return p;
};
// THE CRON'S READ (the 7-day boards every 30 min): the only path that writes a board to KV
const readSeason = async (env, game, days) => { const kept = await fetchSeason(game, days); await env.CHAIN.put(seasonKey(game, days), kept); return kept; };
async function seasonSnapshot(url, env, ctx) {
  const game = url.searchParams.get('game') || '', days = Number(url.searchParams.get('days'));
  const headers = { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'cache-control': 'public, max-age=30' };
  if (!SEASON_GAMES.includes(game) || !SEASON_DAYS.includes(days)) return new Response('{"ok":false,"why":"no such board"}', { status: 404, headers });
  const key = seasonKey(game, days);
  // the newest of the cron's KV copy, this isolate's copy and the colo's edge copy
  let kept = seasonMem.get(key) || null;
  for (const read of [() => env.CHAIN.get(key), async () => { const edge = edgeCache(); const r = edge && await edge.match(edgeUrl(key)); return r ? r.text() : null; }]) {
    if (Date.now() - keptAt(kept) <= SEASON_FRESH_MS) break;
    try { const other = await read(); if (other && keptAt(other) > keptAt(kept)) kept = other; } catch { /* the next copy */ }
  }
  const mayRead = Date.now() - (seasonFailed.get(key) || 0) > SEASON_RETRY_MS || SEASON_READS.has(key);
  if (kept) { if (Date.now() - keptAt(kept) > SEASON_FRESH_MS && mayRead) ctx.waitUntil(fetchSeason(game, days).catch(() => {})); return new Response(kept, { headers }); }
  if (!mayRead) return new Response('{"ok":false,"why":"no seat answered"}', { status: 503, headers });
  try { return new Response(await fetchSeason(game, days), { headers }); } catch { return new Response('{"ok":false,"why":"no seat answered"}', { status: 503, headers }); }
}
const CHANNEL_LINKS = {
  '/x': 'utm_source=x&utm_medium=social&utm_content=profile',
  '/nostr': 'utm_source=nostr&utm_medium=social&utm_content=profile',
  '/tg': 'utm_source=telegram&utm_medium=social&utm_content=profile',
  '/discord': 'utm_source=discord&utm_medium=social&utm_content=profile',
  '/dm': 'utm_source=dm&utm_medium=direct&utm_content=invite',
  '/compat': 'utm_source=compat&utm_medium=community&utm_content=wallets',
  '/night': 'utm_source=night&utm_medium=community&utm_content=testnet-night',
  '/sn': 'utm_source=stacker-news&utm_medium=community&utm_content=post',
  '/live': 'utm_source=live&utm_medium=community&utm_content=stream',
  '/invite': 'utm_source=invite&utm_medium=referral&utm_content=tester',
  '/reddit': 'utm_source=reddit&utm_medium=community&utm_content=post',
  '/community': 'utm_source=community&utm_medium=community&utm_content=post',
};
// TESTNET NIGHT ON OR OFF (kanban #926, the owner 2026-11-03: "optional so it can be enabled or disabled"): KV key `night` in CHAIN,
// "off" switches it off, anything else or nothing leaves it on. No deploy needed:
//   npx wrangler kv key put --binding CHAIN night off --remote     (off)
//   npx wrangler kv key delete --binding CHAIN night --remote      (on again)
async function nightOn(env) { try { return (await env.CHAIN.get('night', { cacheTtl: 60 })) !== 'off'; } catch { return true; } }
// TESTNET NIGHT'S LIVE COUNT (kanban #926 item 7): players joined in the rounds still open or playing, and the rounds playing, kept 30 s at the edge
async function nightCount() {
  const headers = { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'cache-control': 'public, max-age=30' };
  try {
    // kanban #2698: every seat's count, and the middle one (two answers: the lower) - never the fastest seat's alone
    const said = await Promise.allSettled(SEASON_SEATS.map(async (s) => { const r = await fetch(`${s}/rounds?next=1`, { signal: AbortSignal.timeout(15000) }); if (!r.ok) throw new Error(String(r.status)); const j = JSON.parse(await textUpTo(r, SEASON_ANSWER_MAX)); if (!j || !Array.isArray(j.rounds)) throw new Error('no rounds');
      // kanban #4220 (audit #4138 q91-seat-faucet-1): each seat's count made inside its own settle - a row that is null, or a count that is an
      // object Number() throws on, was one throw for the whole answer (503 while two seats answered); only object rows, only number counts
      const n = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : 0);
      const rows = j.rounds.filter((r) => r !== null && typeof r === 'object'), live = rows.filter((r) => r.phase === 'open' || n(r.playing) > 0);
      return { joined: live.reduce((k, r) => k + n(r.joined), 0), playing: rows.reduce((k, r) => k + n(r.playing), 0), rounds: live.length }; }));
    const counts = said.filter((x) => x.status === 'fulfilled').map(({ value }) => value);
    if (counts.length < 2) throw new Error('one seat\'s word');
    const mid = (k) => { const v = counts.map((c) => c[k]).sort((a, b) => a - b); return v.length === 2 ? v[0] : v[Math.floor(v.length / 2)]; };
    return new Response(JSON.stringify({ ok: true, at: Date.now(), joined: mid('joined'), playing: mid('playing'), rounds: mid('rounds') }), { headers });
  } catch { return new Response('{"ok":false,"why":"no seat answered"}', { status: 503, headers }); }
}
// ONE READ OF THE SEATS PER NIGHT_KEPT_MS PER ISOLATE (kanban #4175, audit #4138 q90-outsider-faucet-2): every GET /api/night asked all three
// season seats (a Worker's own cache-control header caches nothing), so a stranger's loop was tripled onto them without bound. The answer is
// kept NIGHT_KEPT_MS (a failure NIGHT_FAILED_MS) and one read under way is shared by every caller meanwhile
const NIGHT_KEPT_MS = 30000, NIGHT_FAILED_MS = 10000;
let nightKept = null, nightRead = null;
async function nightCountKept() {
  const now = Date.now();
  if (!(nightKept && now - nightKept.at < (nightKept.status === 200 ? NIGHT_KEPT_MS : NIGHT_FAILED_MS))) {
    if (!nightRead) nightRead = nightCount().then(async (r) => ({ at: Date.now(), status: r.status, headers: [...r.headers], body: await r.text() }))
      .then((k) => { nightKept = k; return k; }).finally(() => { nightRead = null; });
    await nightRead;
  }
  return new Response(nightKept.body, { status: nightKept.status, headers: nightKept.headers });
}
// THE PUBLIC TESTNET REPORT'S NUMBERS (kanban #926 item 11): the kept 7-day boards, each player once, as tools/weekly-testers.mjs counts them; team keys and the test opponent left out
async function testers(env) {
  const team = new Set(JSON.parse(await env.CHAIN.get('team-keys') || '[]'));
  const everyone = new Set(); const games = []; let at = 0;
  for (const game of SEASON_GAMES) {
    const kept = JSON.parse(await env.CHAIN.get(seasonKey(game, 7)) || 'null');
    if (!kept) continue;
    at = Math.max(at, kept.at);
    const rows = (kept.season.rows || []).filter((r) => Number(r.rounds) > 0 && !team.has(String(r.player).toLowerCase()) && r.name !== 'Test bot');
    for (const r of rows) everyone.add(String(r.player).toLowerCase());
    games.push({ game, testers: rows.length, rounds: rows.reduce((n, r) => n + Number(r.rounds), 0), allRounds: Number(kept.season.rounds) || 0 });
  }
  return new Response(JSON.stringify({ at, testers: everyone.size, games }), { headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'cache-control': 'public, max-age=300' } });
}
// THE OLD DOMAIN (kanban #937): every (sub)domain of it sends to the same place on the new one, path and query kept
const OLD_DOMAIN = /(^|\.)bitcoin-arena\.io$/;
const moved = (url) => { if (!OLD_DOMAIN.test(url.hostname)) return null; const to = new URL(url); to.hostname = url.hostname.replace(/bitcoin-arena\.io$/, 'bitcoinarena.io'); return Response.redirect(to.toString(), 308); };
// A FEW BENCH WRITES A DAY (kanban #1536): KV puts are the whole account's daily allowance (the explorer hit the 1,000 on 2026-10-26), so
// POST /__bench stores at most BENCH_PER_CALLER runs a day per caller (cf-connecting-ip, an IPv6 address by its /64) and BENCH_PER_DAY in all
// per isolate; past that a run is still logged for wrangler tail, only not kept.
// ONLY A RUN THAT CARRIES THE BENCH KEY IS STORED (kanban #1703, #1768): those caps live in one isolate's memory, and Cloudflare runs many
// isolates, each starting at zero - a stranger with an IPv6 /48 reaching ~20 of them still spent the 1,000 puts. A run is kept in KV only when
// its address carries ?key=<the Worker secret BENCH_KEY> (a no-cors post cannot send its own header); every other run is logged (Workers Logs,
// wrangler.toml [observability], keeps it when no one is watching wrangler tail). No BENCH_KEY set: nothing is stored.
function benchKeyOk(url, env) {
  const want = typeof env.BENCH_KEY === 'string' ? env.BENCH_KEY : '', got = url.searchParams.get('key') || '';
  if (want.length < 16 || got.length !== want.length) return false;
  let d = 0; for (let i = 0; i < want.length; i++) d |= want.charCodeAt(i) ^ got.charCodeAt(i);
  return d === 0;
}
const BENCH_PER_CALLER = 5, BENCH_PER_DAY = 50;
let benchDay = '', benchTotal = 0, benchByCaller = new Map();
function benchMayStore(request) {
  const day = new Date().toISOString().slice(0, 10);
  if (day !== benchDay) { benchDay = day; benchTotal = 0; benchByCaller = new Map(); }
  const ip = request.headers.get('cf-connecting-ip') || '';
  let caller = ip;
  if (ip.includes(':')) { const [a, b = ''] = ip.toLowerCase().split('::'), head = a ? a.split(':') : [], tail = b ? b.split(':') : [];
    caller = [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail].slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':'); }
  const n = benchByCaller.get(caller) || 0;
  if (n >= BENCH_PER_CALLER || benchTotal >= BENCH_PER_DAY) return false;
  benchByCaller.set(caller, n + 1); benchTotal++;
  return true;
}
export default {
async scheduled(event, env, ctx) {
  if (new Date(event.scheduledTime).getUTCMinutes() % 30 < 2) ctx.waitUntil(Promise.allSettled(SEASON_GAMES.map((g) => readSeason(env, g, 7))));
  const before = await env.CHAIN.get(CHAIN_KEY, 'json');
  const read = await scanChain(before);
  // a read that reached nothing does not replace one that did
  if (read.txs.length || !before) await env.CHAIN.put(CHAIN_KEY, JSON.stringify(read));
  console.log(JSON.stringify({ chain: { txs: read.txs.length, tip: read.tip, fetches: read.fetches, partial: read.partial, errors: read.errors.length, ms: read.ms } }));
},
async fetch(request, env, ctx) {

  const url = new URL(request.url);
  // NIP-05: who our Nostr names are (kanban #958). Answered on every host, because the spec forbids a redirect here.
  if (url.pathname === '/.well-known/nostr.json') {
    return new Response(JSON.stringify({ names: { _: '09dbfd772e67e02440df604429f47c747668b82b8e8a5121d367976a06de2bf7', georgeprime: '97b7b1282ed2308f088c43b24b6e51ba9b5582c4d92aeae8691cfacf0f7c5e05', mateovives: 'cdbb9e44a92663610ffdfbedc003f9e5077dbc6470ca54ce973e06f683546e16', badges: '4e3c070cc5ed4cc1bb359edff94516313dfe9f782c04f261c89315d6641e63c5' } }), { headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'public, max-age=3600' } });
  }
  if (!url.pathname.startsWith('/api/')) { const went = moved(url); if (went) return went; }   // a page already open still calls /api/ here
  if (url.pathname === '/games' || url.pathname === '/games/') return Response.redirect(`${url.origin}/#games`, 301);   // kanban #948: the page is gone, a link to it lands on the home page's games
  if (url.pathname === '/api/season') return seasonSnapshot(url, env, ctx);
  if (url.pathname === '/api/testers') return testers(env);
  // TESTNET NIGHT'S LIVE COUNT (kanban #926 item 7, ruling #1081): how many have joined the rounds open or playing now, from the first seat that answers
  if (url.pathname === '/api/night') return (await nightOn(env)) ? nightCountKept() : new Response('{"ok":true,"on":false}', { headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' } });
  // A SHORT LINK PER CHANNEL (kanban #943): a profile shows bitcoinarena.io/x, the visit still arrives with its campaign, and the referrer stays
  // SN.BITCOINARENA.IO (kanban #1458, the owner 2026-11-11: "If we can't track the referrer refer to sn.bitcoinarena.io so we can track it" - "to the website"): Stacker
  // News links strip the referrer (rel="noreferrer"), so a post links here and the visit lands on the website with the /sn campaign; a path is kept
  if (url.hostname === 'sn.bitcoinarena.io' || url.hostname === 'sn.bitcoin-arena.io') {
    // ONLY ON OUR OWN SITE (feedback #109): a path beginning '//' is a protocol-relative URL, so '//example.com/' sent the visit to example.com -
    // the path's leading slashes are folded to one and the host is checked
    let to = new URL(url.pathname.replace(/^\/+/, '/') + url.search, 'https://bitcoinarena.io');
    if (to.hostname !== 'bitcoinarena.io') to = new URL('https://bitcoinarena.io/');
    if (!to.searchParams.has('utm_source')) for (const [k, v] of new URLSearchParams(CHANNEL_LINKS['/sn'])) to.searchParams.set(k, v);
    return Response.redirect(to.toString(), 302);
  }
  // TESTNET NIGHT SWITCHED OFF (kanban #926): its page and short link land on the home page
  if ((url.pathname === '/night' || url.pathname === '/night/') && !(await nightOn(env))) return Response.redirect(`${url.origin}/`, 302);
  // /night lands on the Testnet Night page (kanban #926 item 7), the others on the home page; a visit already carrying its campaign is served, not sent round again
  { const path = url.pathname.replace(/\/$/, ''); const utm = CHANNEL_LINKS[path];
    if (utm && !url.searchParams.has('utm_source')) return Response.redirect(`${url.origin}${path === '/night' ? '/night/' : '/'}?${utm}`, 302); }
  // THE GAME PAGE'S SEASON 2 FORM (kanban #2784, the owner 2026-11-15: Season 2 public): testnet.bitcoinarena.io (and the stage and previews) asks the
  // season's pot and links, checks and reads its community accounts here, cross-origin - the same doors the stage Worker opens, with CORS for
  // those pages only; the faucet takes a NIP-98 sign-in for https://bitcoinarena.io/api/faucet/feedback/<door> (FAUCET_BOUNTY_S2_BASES)
  const S2_DOORS = { '/api/faucet/feedback/link': 'POST', '/api/faucet/feedback/verify': 'POST', '/api/faucet/feedback/social': 'POST', '/api/faucet/feedback/season': 'GET', '/api/faucet/feedback/open-issues': 'GET' };
  const s2Origin = request.headers.get('origin') || '';
  // kanban #2877: a node's own owner page (its own address, any origin) signs in at the three POST doors too - each takes only a NIP-98 sign-in by
  // the caller's own key, no cookie and no secret of the browser, so any origin may ask them; the GET doors stay as they were
  const s2Cors = /^https:\/\/(testnet|testnet-stage)\.bitcoinarena\.io$|^https:\/\/([a-z0-9-]+\.)?bitcoin-arena-site\.pages\.dev$/.test(s2Origin)
    || (s2Origin && S2_DOORS[url.pathname] === 'POST')
    ? { 'access-control-allow-origin': s2Origin, vary: 'origin' } : {};
  if (S2_DOORS[url.pathname] && request.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...s2Cors, 'access-control-allow-methods': S2_DOORS[url.pathname], 'access-control-allow-headers': 'authorization, content-type', 'access-control-max-age': '86400' } });
  if (S2_DOORS[url.pathname] === 'POST' && env.FAUCET_ORIGIN) {
    if (request.method !== 'POST') return new Response('{"ok":false,"why":"POST"}', { status: 405, headers: { 'content-type': 'application/json', ...s2Cors } });
    const headers = new Headers({ 'content-type': 'application/json', origin: s2Origin || url.origin });
    if (request.headers.get('authorization')) headers.set('authorization', request.headers.get('authorization'));
    // THE CALLER'S ADDRESS, WITH THIS WORKER'S KEY (kanban #2995, as the faucet proxy below, #1434): without it the faucet counted every reporter
    // as the Worker's one egress address, and one stranger's 20 link codes (#2666's per-caller limit) refused everyone's for the hour
    headers.set('x-arena-ip', request.headers.get('cf-connecting-ip') || '');
    if (env.FAUCET_WORKER_KEY) headers.set('x-arena-worker', env.FAUCET_WORKER_KEY);
    const r = await fetch(`${env.FAUCET_ORIGIN}${url.pathname.slice('/api/faucet'.length)}`, { method: 'POST', headers, body: await request.text() });
    return new Response(r.body, { status: r.status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow', ...s2Cors } });
  }
  // SEASON 2 IN PUBLIC (kanban #2784, the owner 2026-11-15): /bounty/ reads the season's pot and the open-issues list as the stage does - GET only;
  // the open-issues list is kept 5 minutes at the edge (stale up to an hour) so a reader never waits on the faucet
  if ((url.pathname === '/api/faucet/feedback/season' || url.pathname === '/api/faucet/feedback/open-issues') && env.FAUCET_ORIGIN) {
    if (request.method !== 'GET') return new Response('{"ok":false,"why":"GET"}', { status: 405, headers: { 'content-type': 'application/json' } });
    const issues = url.pathname.endsWith('/open-issues'), key = new Request(`${url.origin}${url.pathname}`), cache = caches.default;
    if (issues) { const hit = await cache.match(key); if (hit) return hit; }
    const r = await fetch(`${env.FAUCET_ORIGIN}${url.pathname.slice('/api/faucet'.length)}`, { headers: { origin: url.origin } });
    const out = new Response(r.body, { status: r.status, headers: { 'content-type': 'application/json', 'cache-control': issues ? 'public, max-age=300, stale-while-revalidate=3600' : 'no-store', 'x-robots-tag': 'noindex, nofollow', 'access-control-allow-origin': '*' } });
    if (issues && r.status === 200 && ctx) ctx.waitUntil(cache.put(key, out.clone()));
    return out;
  }
  // THE PLAYERS' FAUCET AND THE TABLE WANTS (kanban #926): passed on to the faucet service, whose address is a secret of this Worker (FAUCET_ORIGIN), with the caller's address for its limits
  if (url.pathname === '/api/faucet/player' || url.pathname === '/api/faucet/opponent' || url.pathname === '/api/faucet/feedback' || url.pathname === '/api/faucet/feedback/mine' || url.pathname === '/api/faucet/feedback/screenshot' || url.pathname === '/api/faucet/feedback/rewards' || url.pathname === '/api/faucet/feedback/paid-log' || url.pathname === '/api/faucet/feedback/lnaddress' || url.pathname === '/api/faucet/feedback/node-check' || /^\/api\/faucet\/feedback\/dup\/[0-9a-f]{32}$/.test(url.pathname) || /^\/api\/faucet\/feedback\/admin\/(list|act|export\.csv|season|report\/[0-9a-f]{64}|node-check\/[0-9a-f]{64}|screenshot\/[0-9a-f]{64})$/.test(url.pathname) || /^\/api\/faucet\/lnurlw\/[0-9a-f]{64}(\/callback)?$/.test(url.pathname) || url.pathname === '/api/faucet/founding' || url.pathname === '/api/faucet/refill') {
    if (!env.FAUCET_ORIGIN) return new Response('{"ok":false,"why":"the faucet is off"}', { status: 503, headers: { 'content-type': 'application/json' } });
    const headers = new Headers({ 'content-type': 'application/json', 'x-arena-ip': request.headers.get('cf-connecting-ip') || '' });
    // THE FAUCET BELIEVES THAT ADDRESS ONLY WITH THIS WORKER'S KEY (audit 8, kanban #1434): x-arena-ip was taken from any caller, also straight
    // over the tunnel, so one machine could pass for many and empty the day's welcome pot
    if (env.FAUCET_WORKER_KEY) headers.set('x-arena-worker', env.FAUCET_WORKER_KEY);
    // "MY FEEDBACK" IS ASKED WITH THE PLAYER'S NIP-98 SIGN-IN (kanban #1342): that header, and only on that path
    if (url.pathname === '/api/faucet/feedback/mine' && request.headers.get('authorization')) headers.set('authorization', request.headers.get('authorization'));
    // THE REVIEW LIST'S ADMIN CODE (kanban #1342 section 4): that header, only on the admin paths
    if (url.pathname.startsWith('/api/faucet/feedback/admin/') && request.headers.get('x-arena-admin')) headers.set('x-arena-admin', request.headers.get('x-arena-admin'));
    const origin = request.headers.get('origin'); if (origin) headers.set('origin', origin);
    // A SCREENSHOT IS BYTES (kanban #1342): passed on as they came, with their own type; every other body is text
    if (url.pathname === '/api/faucet/feedback/screenshot') headers.set('content-type', request.headers.get('content-type') || 'application/octet-stream');
    return fetch(`${env.FAUCET_ORIGIN}${url.pathname.slice('/api/faucet'.length)}${url.search}`, { method: request.method, headers,
      body: request.method === 'POST' ? (url.pathname === '/api/faucet/feedback/screenshot' ? await request.arrayBuffer() : await request.text()) : undefined });
  }
  // THE ORANGE PILL RUN ROUND SERVICE (kanban #3248-#3250, #3256): /api/opr/* passed on to arena-opr, whose address is a secret of this Worker
  // (OPR_ORIGIN; unset: off), with the caller's address under this Worker's key (OPR_WORKER_KEY, as the faucet's #1434), the player's NIP-98
  // sign-in and, on the admin paths only, the admin code. GET and POST only; nothing is cached
  // CROSS-ORIGIN FOR THE TESTNET PAGE (kanban #3328): testnet.bitcoinarena.io (Pages) and its previews call it here, as they call the faucet; CORS for
  // those pages only (no cookie rides along: the sign-in is the player's NIP-98 header, the admin code a header)
  if (url.pathname.startsWith('/api/opr/')) {
    const oo = request.headers.get('origin') || '';
    const oprCors = /^https:\/\/(testnet|testnet-stage)\.bitcoinarena\.io$|^https:\/\/([a-z0-9-]+\.)?bitcoin-arena-site\.pages\.dev$/.test(oo) ? { 'access-control-allow-origin': oo, vary: 'origin' } : {};
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...oprCors, 'access-control-allow-methods': 'GET, POST', 'access-control-allow-headers': 'authorization, content-type, x-arena-admin', 'access-control-max-age': '86400' } });
    if (!env.OPR_ORIGIN) return new Response('{"ok":false,"why":"the round service is off"}', { status: 503, headers: { 'content-type': 'application/json', ...oprCors } });
    if (request.method !== 'GET' && request.method !== 'POST') return new Response('{"ok":false,"why":"GET or POST"}', { status: 405, headers: { 'content-type': 'application/json', ...oprCors } });
    const path = url.pathname.slice('/api/opr'.length);
    if (!/^\/[a-z0-9/_-]{1,80}$/.test(path)) return new Response('{"ok":false,"why":"no such route"}', { status: 404, headers: { 'content-type': 'application/json', ...oprCors } });
    const headers = new Headers({ 'content-type': 'application/json', 'x-arena-ip': request.headers.get('cf-connecting-ip') || '' });
    if (env.OPR_WORKER_KEY) headers.set('x-arena-worker', env.OPR_WORKER_KEY);
    if (request.headers.get('authorization')) headers.set('authorization', request.headers.get('authorization'));
    if (path.startsWith('/admin/') && request.headers.get('x-arena-admin')) headers.set('x-arena-admin', request.headers.get('x-arena-admin'));
    const r = await fetch(`${env.OPR_ORIGIN}${path}${url.search}`, { method: request.method, headers, body: request.method === 'POST' ? await request.text() : undefined });
    return new Response(r.body, { status: r.status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow', ...oprCors } });
  }
  // A PHONE'S BENCHMARK LINES (the page's ?bench=1): logged for wrangler tail and Workers Logs, stored only with the bench key, nothing served back
  if (url.pathname === '/__bench' && request.method === 'POST') {
    const body = (await request.text()).slice(0, 20000);
    console.log('[bench] ' + body);
    // KEPT, so a phone's run is not lost when no one is watching the log (the 01:45 gate found none)
    if (env.BENCH && benchKeyOk(url, env) && benchMayStore(request)) {
      const country = (request.cf && request.cf.country) || '';
      await env.BENCH.put(`bench:${new Date().toISOString()}:${crypto.randomUUID().slice(0, 8)}`, body,
        { expirationTtl: 30 * 24 * 3600, metadata: { country, ua: (request.headers.get('User-Agent') || '').slice(0, 120) } });
    }
    return new Response('ok', { headers: { 'Access-Control-Allow-Origin': '*' } });
  }
  // THE NEW HOMEPAGE BESIDE THE LIVE ONE (kanban #1197): next.bitcoinarena.io serves www/next at its root, kept out of search indexes until the owner
  // switches it; every other path (the API, NIP-05 above, the shared scripts, /night/, /security/) answers as on the live host
  if (url.hostname === 'next.bitcoinarena.io') {
    if (url.pathname === '/robots.txt') return new Response('User-agent: *\nDisallow: /\n', { headers: { 'Content-Type': 'text/plain' } });
    if (url.pathname === '/' || url.pathname === '/index.html') {
      const open = await env.ASSETS.fetch(new Request(new URL('/next/', url), request));
      const res = new Response(open.body, open);
      res.headers.set('X-Robots-Tag', 'noindex, nofollow');
      return res;
    }
  }
  if (url.pathname === '/robots.txt') return new Response('User-agent: *\nAllow: /\n', { headers: { 'Content-Type': 'text/plain' } });
  // chatgpt.bitcoin-arena.io (2026-10-08 23:17: so ChatGPT can read the page): the same files, kept out of search indexes
  if (url.hostname === 'chatgpt.bitcoin-arena.io' || url.hostname === 'chatgpt.bitcoinarena.io') {
    if (url.pathname === '/api/chain-nodes') return chainNodes(env, ctx);
    const open = await env.ASSETS.fetch(request);
    const res = new Response(open.body, open);
    res.headers.set('X-Robots-Tag', 'noindex, nofollow');
    return res;
  }
  // THE OLD LOGIN LINKS (the gate's form posted to /__login; ?password=... logged in from a link): to the page they named
  if (url.pathname === '/__login') return Response.redirect(url.origin + '/', 303);
  if (url.searchParams.has('password')) { url.searchParams.delete('password'); return Response.redirect(url.toString(), 301); }
  if (url.pathname === '/api/chain-nodes') return chainNodes(env, ctx);
  // THE HOMEPAGE'S VIDEOS IN BYTE RANGES (/media/) (kanban #1197): the asset store answers a Range request with the whole file (200), and Safari on an
  // iPhone plays an mp4 only from 206 partial answers - so the Worker cuts the asked range itself (the files are a few MB)
  if (url.pathname.startsWith('/media/') && /\.(mp4|webm)$/.test(url.pathname) && request.method === 'GET') {
    const whole = await env.ASSETS.fetch(new Request(url.toString(), { method: 'GET' }));
    if (!whole.ok) return whole;
    const buf = await whole.arrayBuffer(); const size = buf.byteLength;
    const headers = new Headers({ 'Content-Type': whole.headers.get('content-type') || 'application/octet-stream', 'Accept-Ranges': 'bytes', 'Cache-Control': 'public, max-age=3600' });
    const m = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('range') || '');
    if (!m) { headers.set('Content-Length', String(size)); return new Response(buf, { status: 200, headers }); }
    let start = m[1] === '' ? Math.max(0, size - Number(m[2])) : Number(m[1]);
    let end = m[1] === '' || m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
    if (!(start <= end) || start >= size) { headers.set('Content-Range', `bytes */${size}`); return new Response(null, { status: 416, headers }); }
    headers.set('Content-Range', `bytes ${start}-${end}/${size}`); headers.set('Content-Length', String(end - start + 1));
    return new Response(buf.slice(start, end + 1), { status: 206, headers });
  }
  const page = await env.ASSETS.fetch(request);
  // TESTNET NIGHT SWITCHED OFF: no page links to it
  if ((page.headers.get('content-type') || '').includes('text/html') && !(await nightOn(env))) return new HTMLRewriter().on('a[href="/night/"]', { element: (e) => e.remove() }).transform(page);
  return page;
}
};
