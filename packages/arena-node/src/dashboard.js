// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// /Dashboard: WHAT THIS NODE EARNED, SPENT AND DID (2026-10-01 15:44/15:45, open list item 2 of 21:16).
//
// "Every node serves /Dashboard. An interactive page with charts. A node earns from the 5% node fee ... Each category has
// its own earnings, and totals for the day, the month, and the year. Categories: game/verify fee, settlement fee,
// guardian/custody fee, other earnings if any, Lightning costs, gateway costs, and absolute profit. Also: since when the
// node has been active, which rounds it checked and what it earned on each, which settlements it made, and which
// federations it is in."
//
// EVERY FIGURE IS READ FROM THIS NODE'S OWN STORE (and its census, through `poolsFor`) - nothing asked of a peer, nothing estimated:
//   - a round it checked: one in which it signed at least one player's result;
//   - its fee share in that round: §22A's table (`nodeFeeTable`) over the entries it signed a result for, its two pools
//     the round's signer nodes - the table the settlement claims the fee locks by; EARNED once this node's settlement of
//     the round is ACCEPTED (the fee locks were claimed), OWED before;
//   - the guardian/custody third, Lightning and gateway costs: the fee table pays two pools and this node holds no
//     Lightning channel and pays no gateway, so they are 0 - and said so, not hidden;
//   - A NODE THAT HOSTS AN LND AND A GATEWAY (2026-10-03 22:50: node 1 gateway A + LND 1, node 2 gateway B + LND 2;
//     plan accepted 2026-10-04) shows them in `hosts`, read by hosts.js on this machine: the LND's own figures, the fees its
//     own payments paid as the Lightning costs of the day / month / year, and the gateway's figures. Gateway costs stay 0
//     with the reason: the gateway is what charges; the node pays it nothing. `hosts` is null on a node that hosts neither.
import { decodeRoundContract, decodeEntryContract } from '../../arena-protocol/src/contracts.js';
import { decodePlayerResult, splitSignedResult } from '../../arena-protocol/src/result.js';
import { nodeFeeTable } from '../../arena-protocol/src/fee.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { runSliced, SEASON_ROUND_IDS_SQL } from './season-read.js';

const DAY = 86400000;
const hex = (b) => toHex(new Uint8Array(b));

const drained = (steps) => { for (;;) { const s = steps.next(); if (s.done) return s.value; } };

/**
 * THE ROUNDS WITH ENTRIES, newest first, PAGE BY PAGE (kanban #6104): in one statement it walked the whole rounds table by its key, on the loop.
 * Their ids come from the entries' index, DASHBOARD_IDS_PAGE at a time (SEASON_ROUND_IDS_SQL), each round by its key, and the sort keeps the ids'
 * order where two rounds were joined in the same millisecond, as the one statement did (test/dashboard-before-6104.mjs).
 */
const DASHBOARD_IDS_PAGE = 256;
function* roundRows(db) {
  const page = db.prepare(SEASON_ROUND_IDS_SQL), one = db.prepare('SELECT round_id, contract, opened_ms FROM rounds WHERE round_id = ?');
  const last = db.prepare('SELECT MAX(joined_ms) AS lastJoin FROM entries WHERE round_id = ?');
  const rows = [];
  let after = Buffer.alloc(0);
  for (;;) {
    const ids = page.all(after, DASHBOARD_IDS_PAGE);
    for (const { round_id: rid } of ids) { const r = one.get(rid); if (r) rows.push({ ...r, lastJoin: last.get(rid).lastJoin }); }
    yield;
    if (ids.length < DASHBOARD_IDS_PAGE) break;
    after = ids[ids.length - 1].round_id;
  }
  return rows.sort((a, b) => (a.lastJoin > b.lastJoin ? -1 : a.lastJoin < b.lastJoin ? 1 : 0));
}

/** The dashboard's figures, from `round` (a Round over this node's store) at `nowMs`. */
// `matchFor(roundIdBytes)`: a head-to-head round's match record (match.js) - its score shown with the round
export function dashboardData(round, opts = {}) {
  return drained(dashboardSteps(round, opts));
}
/** The same figures, in slices with the loop free between them (kanban #6104). Rounds read in different slices may be of different moments; each round's own figures are of one. */
export function dashboardDataSliced(round, opts = {}, { sliceMs } = {}) { return runSliced(dashboardSteps(round, opts), { sliceMs, label: 'dashboard built: figures' }); }

function* dashboardSteps(round, { nowMs = Date.now(), roundsShown = 200, poolsFor = null, hosts = null, apps = null, matchFor = null, devClient = null, devClients = null, reserveKeys = [], marketRows = [] } = {}) {
  const db = round.db;
  // WHAT EACH ROUND PAID THE PROTOCOL RESERVES: its rows under a federation's reserve key, as kept here
  const reserveKeyHexes = (reserveKeys || []).map((k) => String(k).toLowerCase());
  // READ ONCE, SUMMED PER ROUND (kanban #4049, measured on a copy of seat 7's store): asked per round, each ask walked every row of the reserve
  // keys (the index is by key, not by round) - 2,363 rounds x ~4,750 rows, ~0.9 s of every read, on the loop
  let reserveByRound = null;
  if (reserveKeyHexes.length) {
    reserveByRound = new Map();
    for (const x of db.prepare(`SELECT round_id, amount_msat FROM donation_outputs WHERE recipient_pk IN (${reserveKeyHexes.map(() => '?').join(', ')})`).all(...reserveKeyHexes)) {
      const k = hex(x.round_id); reserveByRound.set(k, (reserveByRound.get(k) || 0n) + BigInt(x.amount_msat));
    }
  }
  const me = hex(round.pubkey);
  const first = db.prepare('SELECT MIN(opened_ms) AS t FROM rounds').get();
  yield;
  // THE ROUNDS WITH ENTRIES, newest first: the only rounds a fee can come from
  const rows = yield* roundRows(db);
  const entriesIn = db.prepare('SELECT COUNT(entry_id) AS n FROM entries WHERE round_id = ?');
  const resultsOf = db.prepare('SELECT entry_id, bytes FROM results WHERE round_id = ? AND node_pubkey = ?');
  const entryOf = db.prepare('SELECT contract FROM entries WHERE entry_id = ?');
  const settlementOf = db.prepare('SELECT state, why, made_ms FROM lock_settlements WHERE round_id = ?');
  const rounds = [];
  const federations = new Map();
  for (const r of rows) {
    yield;   // between two rounds: everything of one round is read in one slice
    let contract;
    try { contract = decodeRoundContract(new Uint8Array(r.contract)); } catch { continue; }
    const count = entriesIn.get(r.round_id).n;
    if (!count) continue;   // pruned since its id was read
    const fed = contract.federationId ? hex(contract.federationId) : null;
    if (fed && contract.stakeMsat > 0n) {
      const f = federations.get(fed) || { federation: fed, firstMs: Number(contract.startTimeMs), lastMs: 0, rounds: 0 };
      f.firstMs = Math.min(f.firstMs, Number(contract.startTimeMs)); f.lastMs = Math.max(f.lastMs, Number(contract.startTimeMs)); f.rounds++;
      federations.set(fed, f);
    }
    const mine = resultsOf.all(r.round_id, Buffer.from(round.pubkey));
    const entries = [];
    for (const x of mine) {
      try {
        const res = decodePlayerResult(splitSignedResult(new Uint8Array(x.bytes)).body);
        const e = decodeEntryContract(new Uint8Array(entryOf.get(x.entry_id).contract));
        entries.push({ pubkey: e.playerPubkey, stakeMsat: e.stakeMsat, outcome: res.outcome });
      } catch { /* an unreadable row earns nothing */ }
    }
    let gameVerify = 0n; let settlement = 0n; let guardian = 0n;
    if (entries.length && contract.stakeMsat > 0n && Array.isArray(contract.nodes)) {
      try {
        // THE SAME POOLS THE SETTLEMENT PAYS BY (server: the census committees and the federation's guardians)
        let pools = { gameVerify: contract.nodes, settlement: contract.nodes, guardian: [] };
        try { if (poolsFor) pools = poolsFor(new Uint8Array(r.round_id), contract) || pools; } catch { /* the contract's own nodes */ }
        const all = [...pools.gameVerify, ...pools.settlement, ...(pools.guardian || [])];
        const table = nodeFeeTable({ contract, entries, pools, eligible: new Set(all.map(hex)) });
        for (const [k, msat] of table.signerNodes) {
          if (!k.endsWith(me)) continue;
          if (k.startsWith('gameVerify')) gameVerify += msat; else if (k.startsWith('guardian')) guardian += msat; else settlement += msat;
        }
      } catch { /* a round the table refuses earns nothing here */ }
    }
    const s = settlementOf.get(r.round_id);
    // THE ROUND'S GAME: its id, and the name this node hosts it under (none for a game it no longer hosts)
    const gameId = contract.gameId instanceof Uint8Array ? hex(contract.gameId) : null;
    const hostedAs = gameId && apps instanceof Map && apps.get(gameId);
    // ITS KIND ("which kind of game was played, and the score if that game supports it"): the manifest's result
    // type - a replayed game, a market (attested), a head-to-head game - and a head-to-head round's match score
    const rt = hostedAs && hostedAs.manifest ? hostedAs.manifest.resultType : null;
    const kind = rt === 1 ? 'game' : rt === 2 ? 'market' : rt === 3 ? 'head-to-head' : null;
    let score = null;
    if (rt === 3 && matchFor) { try { const m = matchFor(new Uint8Array(r.round_id)); if (m) score = { score: m.score, identities: m.identities.map((k) => k.slice(0, 8)), continued: !!m.previousRound }; } catch { score = null; } }
    rounds.push({ id: hex(r.round_id), game: gameId, gameName: hostedAs ? hostedAs.name : null, kind, score, startMs: Number(contract.startTimeMs), free: contract.stakeMsat === 0n,
      stakeMsat: String(contract.stakeMsat), entries: count, checked: mine.length,
      settlement: s ? { state: s.state, madeMs: Number(s.made_ms), why: String(s.why || '').slice(0, 160) } : null,
      earned: s && s.state === 'ACCEPTED', gameVerifyMsat: String(gameVerify), settlementMsat: String(settlement), guardianMsat: String(guardian),
      reservesMsat: reserveByRound ? String(reserveByRound.get(hex(r.round_id)) || 0n) : null });
  }
  yield;
  const checked = rounds.filter((r) => r.checked > 0);
  // TOTALS FOR THE DAY, THE MONTH, THE YEAR (UTC), earned only
  const zero = () => ({ gameVerifyMsat: 0n, settlementMsat: 0n, guardianMsat: 0n, otherMsat: 0n, lightningCostMsat: 0n, gatewayCostMsat: 0n });
  const now = new Date(nowMs);
  const dayStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const monthStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
  const yearStart = Date.UTC(now.getUTCFullYear(), 0, 1);
  // total: every earned round this seat holds, of any year (kanban #597: the health page's "total sats earned")
  const totals = { day: zero(), month: zero(), year: zero(), total: zero(), owed: zero() };
  const daily = new Map();
  for (const r of checked) {
    const add = (t) => { t.gameVerifyMsat += BigInt(r.gameVerifyMsat); t.settlementMsat += BigInt(r.settlementMsat); t.guardianMsat += BigInt(r.guardianMsat); };
    if (!r.earned) { add(totals.owed); continue; }
    const at = r.settlement.madeMs;
    if (at >= dayStart) add(totals.day);
    if (at >= monthStart) add(totals.month);
    if (at >= yearStart) add(totals.year);
    add(totals.total);
    const d = new Date(at).toISOString().slice(0, 10);
    const t = daily.get(d) || zero(); add(t); daily.set(d, t);
  }
  // THE MARKETS' NODE FEES (kanban #600): what each settled market round paid this seat (market-earnings.js), as "other" income - by its
  // settlement's time, in the day, month, year and total, and under its game
  const marketByGame = new Map();
  for (const m of marketRows || []) {
    const msat = BigInt(m.msat || 0n);
    if (msat <= 0n) continue;
    const at = Number(m.madeMs);
    const add = (t) => { t.otherMsat += msat; };
    if (at >= dayStart) add(totals.day);
    if (at >= monthStart) add(totals.month);
    if (at >= yearStart) add(totals.year);
    add(totals.total);
    const d = new Date(at).toISOString().slice(0, 10);
    const t = daily.get(d) || zero(); add(t); daily.set(d, t);
    const g = marketByGame.get(m.game) || { rounds: 0, earned: zero(), month: zero() };
    g.rounds++; add(g.earned); if (at >= monthStart) add(g.month); marketByGame.set(m.game, g);
  }
  // THE LIGHTNING COSTS OF A NODE THAT HOSTS AN LND: the fees its own payments paid, by when they were made
  const lnd = hosts && hosts.lnd && !hosts.lnd.error ? hosts.lnd : null;
  for (const p of (lnd && lnd.paymentFees) || []) {
    const fee = BigInt(p.feeMsat);
    if (p.atMs >= dayStart) totals.day.lightningCostMsat += fee;
    if (p.atMs >= monthStart) totals.month.lightningCostMsat += fee;
    if (p.atMs >= yearStart) totals.year.lightningCostMsat += fee;
  }
  const out = (t) => {
    const income = t.gameVerifyMsat + t.settlementMsat + t.guardianMsat + t.otherMsat;
    const costs = t.lightningCostMsat + t.gatewayCostMsat;
    return Object.fromEntries([...Object.entries(t).map(([k, v]) => [k, String(v)]), ['profitMsat', String(income - costs)]]);
  };
  const days = [];
  for (let d = 29; d >= 0; d--) {
    const key = new Date(dayStart - d * DAY).toISOString().slice(0, 10);
    days.push({ day: key, ...out(daily.get(key) || zero()) });
  }
  // EARNINGS PER GAME: every checked round's shares under its game - earned (settled ACCEPTED) and owed
  const perGame = new Map();
  for (const r of checked) {
    const g = perGame.get(r.game) || { game: r.game, name: r.gameName, rounds: 0, earned: zero(), month: zero(), owed: zero() };
    const add = (t) => { t.gameVerifyMsat += BigInt(r.gameVerifyMsat); t.settlementMsat += BigInt(r.settlementMsat); t.guardianMsat += BigInt(r.guardianMsat); };
    add(r.earned ? g.earned : g.owed);
    if (r.earned && r.settlement.madeMs >= monthStart) add(g.month);
    g.rounds++; perGame.set(r.game, g);
  }
  for (const [game, m] of marketByGame) {
    const hostedAs = apps instanceof Map && apps.get(game);
    const g = perGame.get(game) || { game, name: hostedAs ? hostedAs.name : null, rounds: 0, earned: zero(), month: zero(), owed: zero() };
    g.rounds += m.rounds; g.earned.otherMsat += m.earned.otherMsat; g.month.otherMsat += m.month.otherMsat;
    perGame.set(game, g);
  }
  const byGame = [...perGame.values()].map((g) => ({ game: g.game, name: g.name, rounds: g.rounds, earned: out(g.earned), month: out(g.month), owed: out(g.owed) }));
  const settlements = db.prepare('SELECT round_id, state, why, made_ms FROM lock_settlements ORDER BY made_ms DESC LIMIT 100').all()
    .map((s) => ({ round: hex(s.round_id), state: s.state, madeMs: Number(s.made_ms), why: String(s.why || '').slice(0, 200) }));
  const byState = {};
  for (const s of db.prepare('SELECT state, COUNT(*) AS n FROM lock_settlements GROUP BY state').all()) byState[s.state] = s.n;
  return {
    node: me, nowMs, sinceMs: first && first.t ? Number(first.t) : null,
    totals: { day: out(totals.day), month: out(totals.month), year: out(totals.year), total: out(totals.total), owed: out(totals.owed) },
    days, roundsChecked: checked.length, rounds: checked.slice(0, roundsShown), byGame,
    settlements, settlementsByState: byState, federations: [...federations.values()],
    notes: {
      guardian: 'the guardian third (§22A) goes to the census nodes guarding the round\'s federation; this node\'s share is shown when it guards it',
      lightning: hosts && hosts.lnd ? `this node hosts LND ${hosts.lnd.alias || '(not read: ' + (hosts.lnd.error || '?') + ')'}; its Lightning costs are the fees its own payments paid`
        : 'this node holds no Lightning channel',
      gateway: hosts && hosts.gateway ? `this node hosts gateway ${hosts.gateway.name}; gateway costs are 0: the gateway is what charges, the node pays it nothing`
        : 'this node pays no gateway',
    },
    hosts: hosts && (hosts.lnd || hosts.gateway) ? {
      lnd: hosts.lnd ? (() => { const { paymentFees, ...rest } = hosts.lnd;
        return { ...rest, paymentsWithFee: (paymentFees || []).length, paidFeesMsat: String((paymentFees || []).reduce((t, x) => t + BigInt(x.feeMsat), 0n)) }; })() : null,
      gateway: hosts.gateway || null,
    } : null,
    // A DEV CLIENT BESIDE THIS NODE (dev-client.js): what the donation recipient's client received, holds and withdrew
    devClient: devClient || null,
    devClients: devClients || null,
  };
}

// THE POOLS KEPT, AND READ OFF THE LOOP (kanban #4049, measured 2026-11-30): every GET /dashboard.json asked the census committees of
// every paying round this seat signed a result in - on seat 7 ~2,360 rounds, each a census derivation past the roster's bounded caches -
// and held the loop 7-18 s per call (6.4-18.5 s, 76 calls in 7 h: the owner page reads it every 5 min); on a copy of its store 95 % of
// the handler was dashboardPools -> committeeFor -> censusFor. A round's committees cannot change once drawn (its census root is in the
// contract, its seed is the beacon's, its seating is certified), so a drawn answer is kept per round; one that is not drawn yet (no
// chain view, no beacon) is never kept and is asked again on the next read, as before. The answer bytes are the same.
// A ROUND'S GUARDIAN POOL IS NOT FIXED (§23A.6: a draining predecessor's guardians are paid until its record closes; the seated ones are the
// record store's), so it is asked on every read, from the part of the census it reads, kept with the committees.
// `poolsOf(rid, contract)` -> { pools, final, ...kept }; `fresh(rid, contract, kept)` -> the pools of a kept round on this read.
export function keptPools(poolsOf, { fresh = (rid, contract, got) => got.pools, max = 50000 } = {}) {
  const kept = new Map();
  const poolsFor = (rid, contract) => {
    const k = hex(rid);
    const had = kept.get(k);
    if (had) return fresh(rid, contract, had);
    const got = poolsOf(rid, contract);
    if (!got) return null;
    if (got.final) { kept.set(k, got); if (kept.size > max) kept.delete(kept.keys().next().value); }
    return got.pools;
  };
  poolsFor.has = (rid) => kept.has(hex(rid));
  poolsFor.size = () => kept.size;
  return poolsFor;
}

// THE ROUNDS WHOSE POOLS dashboardData ASKS: a paying round with entries, its contract naming nodes, in which this seat signed a result -
// ordered by what their census is read from (network, height, series), so the roster's bounded census cache serves neighbours in a row
export function poolRounds(round) {
  return drained(poolRoundsSteps(round));
}
function* poolRoundsSteps(round) {
  const db = round.db;
  const mine = new Set(db.prepare('SELECT DISTINCT round_id FROM results WHERE node_pubkey = ?').all(Buffer.from(round.pubkey)).map((x) => hex(x.round_id)));
  const out = [];
  yield;
  for (const r of db.prepare('SELECT r.round_id, r.contract FROM rounds r WHERE r.round_id IN (SELECT DISTINCT round_id FROM entries)').all()) {
    yield;
    if (!mine.has(hex(r.round_id))) continue;
    let contract;
    try { contract = decodeRoundContract(new Uint8Array(r.contract)); } catch { continue; }
    if (!(contract.stakeMsat > 0n) || !Array.isArray(contract.nodes)) continue;
    const series = contract.seriesId instanceof Uint8Array ? hex(contract.seriesId) : '';
    out.push({ rid: new Uint8Array(r.round_id), contract, key: `${contract.networkId ? hex(contract.networkId) : ''}:${String(contract.censusHeight).padStart(12, '0')}:${series}` });
  }
  return out.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

// EVERY POOL NOT KEPT YET, ASKED IN SLICES OF AT MOST `sliceMs` ON THE LOOP (one census derivation is the smallest step), yielding between
// slices so the seat's other doors and timers run; `poolsFor` a keptPools. Resolves with how many it asked.
export async function warmPools(round, poolsFor, { sliceMs = 25 } = {}) {
  const named = { sliceMs, label: 'dashboard built: pools' };
  return runSliced(askPoolsSteps(await runSliced(poolRoundsSteps(round), named), poolsFor), named);
}
function* askPoolsSteps(todo, poolsFor) {
  let asked = 0;
  for (const { rid, contract } of todo) {
    if (poolsFor.has(rid)) continue;
    try { poolsFor(rid, contract); } catch { /* dashboardData falls back to the contract's own nodes, as before */ }
    asked++;
    yield;
  }
  return asked;
}

/** The page: one HTML document that reads /dashboard.json and hands it to the React dashboard beside it (/dashboard/react.js, kanban #564: no fall backs). */
export function dashboardHtml() {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Bitcoin Arena · Node Dashboard</title><style>
:root{--bg:#0f1218;--card:#171c25;--line:#2a3140;--text:#e6e9ef;--dim:#8b93a3;--gv:#f2a93b;--st:#4fa3ff;--gd:#9b7bff;--ok:#3fbf7f;--bad:#e25c5c}
@media (prefers-color-scheme: light){:root:not([data-theme="dark"]){--bg:#f5f6f8;--card:#fff;--line:#dde1e7;--text:#1b2230;--dim:#5d6676}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:14px/1.45 system-ui,sans-serif;padding:16px;max-width:1100px;margin:auto}
h1{font-size:20px;margin:0 0 4px}h2{font-size:15px;margin:22px 0 8px;color:var(--dim);text-transform:uppercase;letter-spacing:.05em}
.sub{color:var(--dim);margin-bottom:14px;word-break:break-all}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:12px}.card h3{margin:0 0 8px;font-size:13px;color:var(--dim)}
.row{display:flex;flex-wrap:wrap;justify-content:space-between;gap:0 8px;padding:2px 0}.row b{font-variant-numeric:tabular-nums;white-space:nowrap;margin-left:auto}.notes{color:var(--dim);word-break:normal;overflow-wrap:anywhere}.notes p{margin:0 0 6px}
svg{width:100%;height:auto;display:block}table{width:100%;border-collapse:collapse;font-size:12.5px}th,td{text-align:left;padding:5px 6px;border-bottom:1px solid var(--line);vertical-align:top}
th{color:var(--dim);font-weight:600}.ok{color:var(--ok)}.bad{color:var(--bad)}.warn{color:#d9a400}.scroll{overflow-x:auto}
.legend span{display:inline-block;margin-right:12px;color:var(--dim)}tr.rr{cursor:pointer}tr.rr:hover td{background:rgba(127,127,127,.08)}tr.pl>td{background:rgba(127,127,127,.05);padding:6px 6px 10px 22px}tr.pl table{font-size:12px}a{color:var(--st)}.legend i{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:4px;vertical-align:-1px}
/* THE MODERN PAGE (kanban #566): what the React page draws - cards that size to their content, stat tiles, a period switch, tables that fit */
.dash h1{font-size:22px;font-weight:750}.dash h2{font-size:12px;letter-spacing:.07em;margin:26px 0 10px}.dash code{font-family:ui-monospace,monospace;font-size:12.5px}
.dash-head{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;margin-bottom:18px}.dash-head .sub{margin:2px 0 0}
.note-strip{display:flex;flex-wrap:wrap;gap:6px 22px;margin:10px 2px 0;font-size:13px;color:var(--dim)}.note-strip b{color:var(--text,#e6edf3);font-weight:600;margin-right:4px}
.note-rows{display:grid;grid-template-columns:max-content 1fr;gap:8px 16px;margin:8px 0 0;font-size:13.5px}.note-rows dt{color:var(--dim);font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:.06em;padding-top:2px}.note-rows dd{margin:0}
.dash-head h1{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:0}.dash-facts{display:flex;flex-wrap:wrap;gap:8px;margin:10px 0 0}
.fact{display:inline-flex;align-items:center;gap:8px;padding:6px 12px;border:1px solid var(--line);border-radius:999px;background:var(--card);font-size:13px;max-width:100%}
.fact-k{color:var(--dim);font-size:10.5px;font-weight:600;text-transform:uppercase;letter-spacing:.07em}.fact .dim{color:var(--dim)}
.fact-copy{border:0;background:transparent;color:var(--st);font:600 12px system-ui;padding:0;cursor:pointer}.fact-copy:hover{text-decoration:underline}
.copy-ic{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;border-radius:6px;color:var(--dim)}.copy-ic:hover{background:rgba(127,127,127,.18);color:inherit;text-decoration:none}
.btn{display:inline-block;padding:8px 14px;border:1px solid var(--line);border-radius:10px;background:var(--card);color:var(--text);text-decoration:none;font-weight:600}
.seg{display:inline-flex;background:var(--card);border:1px solid var(--line);border-radius:12px;padding:3px;margin:0 0 12px}
.seg button{border:0;background:transparent;color:var(--dim);font:600 13px system-ui;padding:7px 14px;border-radius:9px;cursor:pointer}.seg button.on{background:var(--bg);color:var(--text);box-shadow:0 0 0 1px var(--line) inset}
.stats{display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:12px;margin:0 0 10px}
.stat{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:14px 16px;display:flex;flex-direction:column;gap:4px;min-width:0}
.stat.wide{grid-column:span 2}.stat>span{color:var(--dim);font-size:11px;text-transform:uppercase;letter-spacing:.07em;font-weight:700}
.stat>b{font-size:22px;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}.stat>small{color:var(--dim);font-size:12.5px;overflow-wrap:anywhere}
.split{display:flex;height:8px;border-radius:4px;overflow:hidden;gap:2px;margin:6px 0 2px}.split i{display:block}
.split-legend{display:flex;flex-wrap:wrap;gap:4px 14px}.split-legend i,.legend i{display:inline-block;width:9px;height:9px;border-radius:2px;margin-right:5px;vertical-align:0}
.dash .card{border-radius:14px;padding:16px 18px;min-width:0}.dash .card h3{font-size:14px;color:var(--text);margin:0}
.card-head{display:flex;justify-content:space-between;align-items:baseline;gap:8px;margin:0 0 10px}
.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(320px,100%),1fr));gap:12px;align-items:start}
/* a dev client's card takes the row: its stat cards side by side, its table at full width (in a column of 320 px the dates were cut) */
.cards>.card.dev{grid-column:1/-1}
.kv .row{padding:7px 0;border-bottom:1px solid color-mix(in srgb,var(--line) 70%,transparent);flex-wrap:nowrap;gap:12px}.kv .row:last-child{border:0}
.kv .row span{color:var(--dim);min-width:0}.kv .row b{white-space:normal;text-align:right;overflow-wrap:anywhere}
.tbl{width:100%;border-collapse:collapse;font-size:13px}.tbl th{color:var(--dim);font-weight:600;font-size:11.5px;text-transform:uppercase;letter-spacing:.05em}
.tbl th,.tbl td{padding:7px 8px;border-bottom:1px solid color-mix(in srgb,var(--line) 70%,transparent)}.tbl .n{text-align:right;font-variant-numeric:tabular-nums}.nowrap{white-space:nowrap}
.chart-head{display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;margin:0 0 6px}.chart-days{display:flex;justify-content:space-between;margin-top:4px;font-size:11px;color:var(--dim)}.chart .sub{margin:0}
/* NO TRACK WIDER THAN ITS SCREEN (kanban #836: 320 px columns made the page 336 px wide at 320, whatever #805 said): a table scrolls in its card */
.two{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(320px,100%),1fr));gap:12px}.two>*{min-width:0}.two h2{margin-top:26px}
@media (max-width:560px){.stat.wide{grid-column:auto}.cards{grid-template-columns:1fr}}
/* the setup's progress (kanban #635), as tiles (playtest 2026-10-25: "make this more pretty") */.founding-wait{padding:18px 20px;margin-top:12px}.founding-wait p{margin:10px 0 0;line-height:1.5}.founding-wait .dim{color:var(--dim,#8b949e)}.setup-status{padding:18px 20px}
.setup-hide{float:right;border:0;background:transparent;color:var(--st);font:600 12.5px system-ui;padding:8px 4px;cursor:pointer}.setup-hide:hover{text-decoration:underline}
.founding-n.ok{color:#3fb950}
.pegin-card{padding:18px 20px}.pegin-card .dim{color:var(--dim);margin:10px 0 0}
.founding-count{display:flex;align-items:baseline;gap:12px;margin:4px 0 10px}.founding-n{font-size:40px;font-weight:800;line-height:1;font-variant-numeric:tabular-nums;color:#d9a400}.founding-l{color:var(--dim);font-size:14px}.setup-head{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:10px}.setup-head h3{margin:0}.setup-pill{font:600 12px system-ui;padding:3px 10px;border-radius:999px;white-space:nowrap}.setup-pill.ok{background:rgba(63,185,80,.15);color:#3fb950}.setup-pill.wait{background:rgba(210,153,34,.15);color:#d29922}.setup-pill.bad{background:rgba(248,81,73,.15);color:#f85149}.setup-total{height:6px;border-radius:3px;background:rgba(127,127,127,.18);overflow:hidden;margin-bottom:14px}.setup-total>i{display:block;height:100%;border-radius:3px;background:linear-gradient(90deg,#3fb950,#56d364)}.setup-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(280px,100%),1fr));gap:10px}.setup-step{min-width:0;display:flex;gap:12px;align-items:flex-start;padding:12px 14px;border-radius:12px;border:1px solid rgba(127,127,127,.2);background:rgba(127,127,127,.06)}.setup-step.s-bad{border-color:rgba(248,81,73,.55)}.setup-ic{flex:0 0 26px;height:26px;border-radius:50%;display:grid;place-items:center;font-weight:700;font-size:14px}.s-ok .setup-ic{background:rgba(63,185,80,.18);color:#3fb950}.s-wait .setup-ic{background:rgba(210,153,34,.18);color:#d29922}.s-later .setup-ic{background:rgba(139,148,158,.18);color:#8b949e}.s-bad .setup-ic{background:rgba(248,81,73,.18);color:#f85149}.setup-body{display:flex;flex-direction:column;gap:3px;min-width:0}.setup-body b{font-size:14px}.setup-text{font-size:13px;line-height:1.4;color:#8b949e;overflow-wrap:anywhere}.setup-step .bar{height:5px;border-radius:3px;background:rgba(127,127,127,.18);overflow:hidden;margin-top:6px;max-width:none}.setup-step .bar>i{display:block;height:100%;background:#d29922}.setup-tip{margin:12px 0 0;font-size:12px;color:#8b949e}h1 .ver{font:600 13px system-ui;color:#8b949e;border:1px solid rgba(127,127,127,.35);border-radius:999px;padding:2px 10px;vertical-align:middle;margin-left:8px}.setup-ready{display:flex;align-items:baseline;gap:10px;flex-wrap:wrap;margin:2px 0 12px}.setup-ready-n{font:700 30px/1.1 system-ui;color:#d29922}.setup-ready-l{font-size:14px;color:#8b949e}.setup-body{flex:1}.setup-eta{margin-left:auto;padding-top:2px;font:600 12px system-ui;color:#d29922;white-space:nowrap}
</style></head><body>
<div id="app"></div>
<footer class="build"><span id="build"></span><span class="social"><a href="https://x.com/bitcoinarena_io" target="_blank" rel="noopener noreferrer" aria-label="Bitcoin Arena on X" title="X"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M18.901 1.153h3.68l-8.04 9.19L24 22.846h-7.406l-5.8-7.584-6.638 7.584H.474l8.6-9.83L0 1.154h7.594l5.243 6.932ZM17.61 20.644h2.039L6.486 3.24H4.298Z"/></svg></a><a href="https://discord.gg/9zZbASZyue" target="_blank" rel="noopener noreferrer" aria-label="Bitcoin Arena on Discord" title="Discord"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M20.317 4.37a19.79 19.79 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.211.375-.445.865-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.74 19.74 0 0 0 3.677 4.37a.07.07 0 0 0-.032.028C.533 9.046-.32 13.58.099 18.058a.082.082 0 0 0 .031.056 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028c.462-.63.873-1.295 1.226-1.994a.076.076 0 0 0-.042-.106 13.1 13.1 0 0 1-1.872-.892.077.077 0 0 1-.008-.128c.126-.094.252-.192.372-.291a.074.074 0 0 1 .078-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.009c.12.099.246.198.373.292a.077.077 0 0 1-.007.127 12.3 12.3 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.363 1.225 1.993a.076.076 0 0 0 .084.028 19.84 19.84 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.03ZM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.095 2.157 2.42 0 1.333-.956 2.418-2.157 2.418Zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.095 2.157 2.42 0 1.333-.946 2.418-2.157 2.418Z"/></svg></a><a href="https://t.me/bitcoinarena_io" target="_blank" rel="noopener noreferrer" aria-label="Bitcoin Arena on Telegram" title="Telegram"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M11.944 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0a12 12 0 0 0-.056 0Zm4.962 7.224c.1-.002.321.023.465.14a.506.506 0 0 1 .171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.14-5.061 3.345-.48.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-1.627 4.476-1.635Z"/></svg></a><a href="https://github.com/bitcoinarena" target="_blank" rel="noopener noreferrer" aria-label="Bitcoin Arena on GitHub" title="GitHub"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12"/></svg></a></span></footer>
<script type="module">
// THE PAGE IS REACT'S (kanban #564, 2026-10-21: "Delete the old html code of those components you have ported, no fall backs"): the
// bundle beside it (/dashboard/react.js, packages/arena-web/src/dashboard) draws all of it; this script reads and hands in what it draws
import './dashboard/react.js';
const json=async(u)=>{const r=await fetch(u,{cache:'no-store'});if(!r.ok)throw new Error('HTTP '+r.status);return r.json()};
const opt=(u)=>json(u).catch(()=>null);
// THE ROUNDS ARE CLICKABLE (2026-10-03 22:25, plan accepted 2026-10-04): an opened row reads this node's own api/round-result, relative
// (so /guardian-N/ works); the liquidity card (§23A.10) and the capacity plea when this node has them
const readResult=(id)=>json('api/round-result?round='+encodeURIComponent(id));
let shown=false;
// the setup's progress (kanban #635): Bitcoin Core's background sync, the bond's and the peg-in's confirmations; its uptime (kanban #756, GET /uptime)
async function load(){let D;try{const [d,liq,cap,setup,up]=await Promise.all([json('dashboard.json'),opt('liquidity-claim?quiet=1'),opt('capacity?node=me'),opt('setup-status'),opt('uptime')]);D={...d,liquidity:liq,capacity:(cap&&cap.plea)||null,setup,uptime:up}}
catch(e){if(shown)return;D={error:e.message}}
shown=shown||!D.error;window.ArenaDashboard.draw(document.getElementById('app'),D,readResult)}
load();setInterval(()=>{if(!document.hidden)load()},60000);
// THE OWNER'S KEY FROM THE INSTALLER (playtest 2026-10-25: "Der Installer soll sich mit meiner Seed schon einloggen so dass ich das nicht
// extra wieder machen muss"): opened by the installer's last button with #owner-handoff, this page asks its opener for the key - window to
// window, never in a URL - and keeps it where the owner page reads it (owner.html STORE / NSTORE, per node address), so it opens logged in
if(location.hash==='#owner-handoff'&&window.opener){const base=location.pathname.replace(/\\/[Dd]ashboard\\/?$/,'');
addEventListener('message',(e)=>{const d=e.data;if(e.source!==window.opener||!d||d.type!=='arena-owner-key')return;
// ONLY FROM THE INSTALLER ON THIS MACHINE, AND NEVER OVER A KEY ALREADY KEPT (kanban #2935, feedback #264 - the owner page's guards of #1433): any
// site that opened this page with #owner-handoff could replace the owner keys this browser keeps
if(!/^http:\\/\\/(127\\.0\\.0\\.1|localhost|\\[::1\\])(:\\d+)?$/.test(String(e.origin||'')))return;
const keep=(k,v)=>{if(!localStorage.getItem(k))localStorage.setItem(k,v)};
// kanban #4860 (prepub K-03): the owner key and developer key the words derive (kind owner), never the master seed
try{if(d.kind==='owner'&&/^[0-9a-f]{64}$/.test(String(d.secret||'')))keep('arena-owner-nostr:'+base,JSON.stringify({how:'owner',secret:d.secret,...(/^[0-9a-f]{64}$/.test(String(d.dev||''))?{dev:d.dev}:{})}));
else if(d.kind==='nsec'&&/^[0-9a-f]{64}$/.test(d.secret))keep('arena-owner-nostr:'+base,JSON.stringify({how:'nsec',secret:d.secret}))}catch{}
history.replaceState(null,'',location.pathname+location.search)});
window.opener.postMessage({type:'arena-owner-ready'},'*')}
// THE RELEASE IN THE FOOTER (kanban #662), the release alone, no build commit (#753, 2026-10-28: "I want UI xxx still there"):
// from the node's public owner/version; beside Bitcoin Arena on X, Discord, Telegram and GitHub (#749)
fetch(location.pathname.replace(/\\/[Dd]ashboard\\/?$/,'')+'/owner/version',{cache:'no-store'}).then((r)=>r.json()).then((v)=>{if(v&&v.version)document.getElementById('build').textContent='Bitcoin Arena '+v.version}).catch(()=>{});
</script><style>footer.build{max-width:1100px;margin:28px auto 18px;padding:0 16px;color:var(--dim);font-size:12px;text-align:center}footer.build .social{display:inline-flex;gap:8px;vertical-align:middle}footer.build #build:not(:empty){margin-right:16px}footer.build .social a{display:inline-grid;place-items:center;width:26px;height:26px;border-radius:6px;color:var(--dim)}footer.build .social a:hover,footer.build .social a:focus-visible{color:#f7931a}footer.build .social svg{display:block;width:15px;height:15px;fill:currentColor}</style></body></html>`;
}
