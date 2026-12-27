// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE DASHBOARD'S FIGURES AS THEY WERE READ IN ONE PIECE (dashboard.js before kanban #6104), word for word: dashboard-sliced-6104.test.js holds the sliced read to them byte for byte.
// Not part of the node. When the figures change on purpose, this file and that comparison go.
import { decodeRoundContract, decodeEntryContract } from '../../arena-protocol/src/contracts.js';
import { decodePlayerResult, splitSignedResult } from '../../arena-protocol/src/result.js';
import { nodeFeeTable } from '../../arena-protocol/src/fee.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const DAY = 86400000;
const hex = (b) => toHex(new Uint8Array(b));

/** The dashboard's figures, from `round` (a Round over this node's store) at `nowMs`. */
// `matchFor(roundIdBytes)`: a head-to-head round's match record (match.js) - its score shown with the round
export function dashboardData(round, { nowMs = Date.now(), roundsShown = 200, poolsFor = null, hosts = null, apps = null, matchFor = null, devClient = null, devClients = null, reserveKeys = [], marketRows = [] } = {}) {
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
  // THE ROUNDS WITH ENTRIES, newest first: the only rounds a fee can come from
  const rows = db.prepare(`SELECT r.round_id, r.contract, r.opened_ms, COUNT(e.entry_id) AS n, MAX(e.joined_ms) AS lastJoin
    FROM rounds r JOIN entries e ON e.round_id = r.round_id GROUP BY r.round_id ORDER BY lastJoin DESC`).all();
  const resultsOf = db.prepare('SELECT entry_id, bytes FROM results WHERE round_id = ? AND node_pubkey = ?');
  const entryOf = db.prepare('SELECT contract FROM entries WHERE entry_id = ?');
  const settlementOf = db.prepare('SELECT state, why, made_ms FROM lock_settlements WHERE round_id = ?');
  const rounds = [];
  const federations = new Map();
  for (const r of rows) {
    let contract;
    try { contract = decodeRoundContract(new Uint8Array(r.contract)); } catch { continue; }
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
      stakeMsat: String(contract.stakeMsat), entries: r.n, checked: mine.length,
      settlement: s ? { state: s.state, madeMs: Number(s.made_ms), why: String(s.why || '').slice(0, 160) } : null,
      earned: s && s.state === 'ACCEPTED', gameVerifyMsat: String(gameVerify), settlementMsat: String(settlement), guardianMsat: String(guardian),
      reservesMsat: reserveByRound ? String(reserveByRound.get(hex(r.round_id)) || 0n) : null });
  }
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
