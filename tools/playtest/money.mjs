// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE PLAY TEST READS THE MONEY (kanban #6079, after #6075): a paid run is green only when the round is FINAL and every player's wallet holds what the
// round must pay. Everything here is pure: money-read.mjs reads the wallets and the seats, this file decides. Amounts in msat are numbers.
//
// WHAT A ROUND MUST PAY. A player's order is `netMsat` (the stake lock) and `feeMsat` (the fee lock beside it):
//   Next Block, Rock Paper Scissors   DELIVERED: his net stake back and the losers' net stakes; alone: his net stake back (the stake less the fee).
//                                     FAILED: nothing when somebody won; his net stake back when nobody did.
//   Up or Down                        a pair of matched shares pays its value to the attested side; what an order did not spend comes back with the fee on
//                                     it. Both players together get the two stakes less the fee on what was spent.
export const GREEN = 'GREEN', RED = 'RED', PENDING = 'PENDING-MONEY';
export const SEATS_NEEDED = 5;
const sat = (msat) => `${Number((msat / 1000).toFixed(3))} sat`;
const sum = (xs) => xs.reduce((t, x) => t + x, 0);

// THE PAGE'S WORD THAT A ROUND IS OVER FOR THIS PLAYER (pure): where it stands in the text, or -1. It only ends the wait; what is right is the money's to say.
// "Your order is settled" (kanban #6075): what the page says of a market order when it does not know whether it won - part of it came back, shares of it
// were sold, or this browser no longer holds the order.
const OVER = /Result signed by \d+ node|You won|You lost|You win|You lose|Your order is settled|Your stake is back/i;
export const overAt = (text) => String(text || '').search(OVER);

/** One answer of the seats (pure): the group of at least `needed` seats that say the same settlement, else what they say. `answers`: GET /lock-settlement bodies. */
export function settlementOf(answers, needed = SEATS_NEEDED) {
  const by = new Map(), said = new Map();
  for (const a of answers) {
    const st = a && typeof a.state === 'string' ? a.state : 'no answer';
    said.set(st, (said.get(st) || 0) + 1);
    if (st !== 'ACCEPTED' || !a.moved || !Array.isArray(a.moved.payouts) || !Array.isArray(a.moved.claims)) continue;
    const of = (list, kind) => list.filter((x) => x && x.kind === kind).map((x) => Number(x.msat));
    const s = { stakesMsat: of(a.moved.claims, 'stake'), paidMsat: of(a.moved.payouts, 'qualifier') };
    const key = JSON.stringify([a.txid, s]);
    const g = by.get(key) || { accepted: true, ...s, seats: 0 };
    g.seats++; by.set(key, g);
  }
  const best = [...by.values()].sort((x, y) => y.seats - x.seats)[0];
  if (best && best.seats >= needed) return best;
  return { accepted: false, seats: best ? best.seats : 0, why: [...said].map(([k, n]) => `${n}x ${k}`).join(', ') || 'no seat asked' };
}
/** The word at least `needed` seats agree on, or null (pure). */
export function agreed(words, needed = SEATS_NEEDED) {
  const n = new Map(); for (const w of words) if (w !== null && w !== undefined) n.set(w, (n.get(w) || 0) + 1);
  const best = [...n].sort((x, y) => y[1] - x[1])[0];
  return best && best[1] >= needed ? best[0] : null;
}

/** What a skill round (Next Block, Rock Paper Scissors) must pay one player (pure): { okMsat: [amounts that are right] } or { bad }. */
// `walkAway`: a player of this round paid and left (kanban #7004): his stake is taken also when nobody won, and goes to no player then, to the signer
// nodes and the donation set (arena-protocol lock-action.js, a walk-away is never a refund). A run delivered under the round's `minScore` wins nothing
// either (payout.js isQualifier) and keeps its own stake; a score that is not known is not read as under it
export function skillMustPay({ outcome, score = null, minScore = 0, netMsat, settlement, walkAway = false }) {
  const pool = sum(settlement.stakesMsat), paid = settlement.paidMsat;
  const under = outcome === 'DELIVERED' && score !== null && score !== undefined && Number(score) < minScore;
  if (walkAway && (outcome === 'FAILED' || under) && !paid.length) return { okMsat: [netMsat] };
  if (pool > 0 && !paid.length) return { bad: `${sat(pool)} of lost stakes were taken and no player was paid` };
  if (sum(paid) !== pool) return { bad: `the losers' stakes are ${sat(pool)} and the winners were paid ${sat(sum(paid))}` };
  if (under) return { okMsat: [netMsat] };
  if (outcome === 'DELIVERED') return { okMsat: paid.length ? [...new Set(paid.map((x) => netMsat + x))] : [netMsat] };
  if (outcome === 'FAILED') return { okMsat: [paid.length ? 0 : netMsat] };
  return { bad: `the result is ${outcome || 'not known'}: not a played, settled run` };
}

/** Rock Paper Scissors, two players of one table (pure): null when the signed results fit the moves, else why not. Paper beats Rock. */
export function rpsPairWhy(players, moves) {
  const said = players.map((p) => `${p.tag} ${p.outcome}`).join(', ');
  const won = players.filter((p) => p.outcome === 'DELIVERED');
  if (won.length !== 1 || players.filter((p) => p.outcome === 'FAILED').length !== players.length - 1) return `one player must win and one lose; signed: ${said}`;
  const beats = { Paper: 'Rock', Rock: 'Scissors', Scissors: 'Paper' }, loser = players.find((p) => p !== won[0]);
  if (moves && moves[won[0].tag] && moves[loser.tag] && beats[moves[won[0].tag]] !== moves[loser.tag]) return `${moves[won[0].tag]} (${won[0].tag}) was signed the winner over ${moves[loser.tag]} (${loser.tag})`;
  return null;
}

/**
 * What an Up or Down round must pay the two players together (pure). `sharesMsat`: what the matched shares pay (1 sat a share). Cost of a complete set =
 * its value, so the two orders spent `sharesMsat` together and the fee is due on that part only. { totalMsat, winnerMinMsat, loserMaxMsat }.
 */
export function upDownMustPay({ players, sharesMsat }) {
  const stakes = sum(players.map((p) => p.netMsat + p.feeMsat)), net = sum(players.map((p) => p.netMsat)), fee = sum(players.map((p) => p.feeMsat));
  const totalMsat = stakes - (fee * sharesMsat) / net;
  return { totalMsat, winnerMinMsat: sharesMsat, loserMaxMsat: totalMsat - sharesMsat };
}

// ------------------------------------------------------------ the wallet

/**
 * THE THREE READINGS OF ONE PLAYER'S WALLET (pure). `samples`: [{ atMs, sats, coming }] in time order (`coming`: sats still arriving or moving, the total is
 * not settled then), `locks`: [{ atMs, netMsat, feeMsat }], one per stake that left the wallet, `endMs`: when the run's result was seen.
 * before: the highest settled reading up to the first stake (a move between federations before it costs part of it); staked: the last settled one between
 * the last stake and the result; after: the last settled one after it. null where there is none.
 */
export function readingsOf({ samples, locks, endMs }) {
  const calm = samples.filter((s) => Number.isFinite(s.sats) && !s.coming), first = locks.length ? locks[0].atMs : Infinity, lastLock = locks.length ? locks[locks.length - 1].atMs : Infinity;
  const b = calm.filter((s) => s.atMs <= first).map((s) => s.sats);
  const mid = calm.filter((s) => s.atMs > lastLock && s.atMs <= endMs), end = calm.filter((s) => s.atMs > endMs);
  return { beforeSat: b.length ? Math.max(...b) : null, stakedSat: mid.length ? mid[mid.length - 1].sats : null, afterSat: end.length ? end[end.length - 1].sats : null };
}

/** What came back to the wallet after the stake, in msat: { minMsat, maxMsat } (a wallet shows whole sats, so each reading is up to 1 sat low). */
const cameBack = (p) => { const m = (p.afterSat - p.beforeSat) * 1000 + sum(p.locks.map((l) => l.netMsat + l.feeMsat)); return { minMsat: m - 999, maxMsat: m + 999 }; };

/** Does the wallet hold `mustMsat` (pure)? `moveFeeMsat`: what moving the stake between federations may have cost him (5 sat measured for a 100 sat stake). */
export function walletSays(p, mustMsat, moveFeeMsat) {
  const c = cameBack(p);
  if (c.maxMsat + moveFeeMsat < mustMsat) return 'less';
  return c.minMsat > mustMsat ? 'more' : 'ok';
}

// ------------------------------------------------------------ the decision

/**
 * THE VERDICT ON A PAID RUN'S MONEY (pure).
 * `game` 'nextblock' | 'rps' | 'updown'; `players` [{ tag, round, entry, outcome, final (the result signed by enough nodes), finality (the seats' word on it),
 * side (Up or Down), locks, beforeSat, stakedSat, afterSat }]; `settlements` { [round]: settlementOf }, `attested` 'Up' | 'Down' | null (final only),
 * `sharesMsat`, `moves`, `overdue`: the time a payout may take is over - what is missing then is red, not pending.
 * -> { state: GREEN | PENDING | RED, why, players: [{ tag, round, entry, beforeSat, stakedSat, afterSat, mustMsat }] }
 */
export function moneyVerdict({ game, players, settlements, attested = null, sharesMsat = 0, moves = null, walkAway = false, minScore = 0, overdue = false, moveFeeMsat = 6000 }) {
  const must = {};
  const view = () => players.map((p) => ({ tag: p.tag, round: p.round, entry: p.entry || null, beforeSat: p.beforeSat, stakedSat: p.stakedSat, afterSat: p.afterSat, ...(must[p.tag] === undefined ? {} : { mustMsat: must[p.tag] }) }));
  const say = (state, why) => ({ state, why, players: view() });
  const named = players.map((p) => `${p.tag} round ${String(p.round).slice(0, 8)} entry ${p.entry ? String(p.entry).slice(0, 8) : 'not known'}`).join(', ');
  const later = (why) => say(overdue ? RED : PENDING, `${overdue ? 'the money is overdue' : PENDING}: ${why} (${named})`);
  const red = (why) => say(RED, `the money is wrong: ${why} (${named})`);

  for (const p of players) {
    if (!p.round || !p.locks || !p.locks.length) return red(`${p.tag}'s wallet never locked a stake for the round`);
    if (['VOID', 'ENTRY_VOID', 'FORFEIT'].includes(p.finality)) return red(`the seats hold ${p.tag}'s result ${p.finality}, not FINAL`);
  }
  if (game === 'rps' && players.length === 2 && players[0].round === players[1].round && players.every((p) => p.outcome)) {
    const why = rpsPairWhy(players, moves); if (why) return red(why);
  }
  for (const p of players) {
    const s = settlements[p.round];
    if (game !== 'updown') {
      if (p.outcome && !['DELIVERED', 'FAILED'].includes(p.outcome)) return red(`${p.tag}'s signed result is ${p.outcome}`);
      if (!p.outcome || !p.final) return later(`${p.tag}'s result is not signed by enough nodes yet`);
      if (p.entry ? p.finality !== 'FINAL' : !(s && s.accepted)) return later(`${p.tag}'s result is not FINAL at the seats yet`);
    }
    if (!s || !s.accepted) return later(`the seats have not settled the round yet (${s ? s.why : 'not asked'})`);
  }
  // what each player must get
  const ok = {};
  if (game === 'updown') {
    if (players.length !== 2 || players[0].round !== players[1].round) return red('the two players were not in the same market');
    if (!attested) return later('the side that won is not attested as final yet');
    const [w, l] = attested === players[0].side ? players : [players[1], players[0]];
    if (w.side !== attested) return red(`the attested side is ${attested} and no player held it`);
    const m = upDownMustPay({ players: players.map((p) => p.locks[p.locks.length - 1]), sharesMsat }), s = settlements[w.round];
    const paid = [...s.paidMsat].sort((x, y) => y - x);
    if (s.stakesMsat.length < 2) return red(`only ${s.stakesMsat.length} of the two orders was filled`);
    if (s.stakesMsat.length === 2) {   // nobody else in the market: both payouts together are known to the msat
      if (Math.abs(sum(paid) - m.totalMsat) > 2) return red(`the settlement pays ${sat(sum(paid))} and the two orders must get ${sat(m.totalMsat)} together`);
      if (paid[0] < m.winnerMinMsat) return red(`the attested side ${attested} must get at least ${sat(m.winnerMinMsat)} and the largest payout is ${sat(paid[0] || 0)}`);
      ok[w.tag] = [paid[0]]; ok[l.tag] = [paid[1] || 0];
    } else {   // other traders filled part of it: the winner's shares still pay their value, the loser gets no more than what he did not spend
      const mine = (min, max) => paid.filter((x) => x >= min && x <= max);
      ok[w.tag] = mine(m.winnerMinMsat, Infinity); ok[l.tag] = [0, ...mine(0, l.locks[l.locks.length - 1].netMsat + l.locks[l.locks.length - 1].feeMsat)];
      if (!ok[w.tag].length) return red(`the attested side ${attested} must get at least ${sat(m.winnerMinMsat)} and no payout is that large`);
    }
  } else {
    for (const p of players) {
      const lock = p.locks[p.locks.length - 1], m = skillMustPay({ outcome: p.outcome, score: p.score, minScore, netMsat: lock.netMsat, settlement: settlements[p.round], walkAway });
      if (m.bad) return red(`${p.tag}: ${m.bad}`);
      ok[p.tag] = m.okMsat;
    }
  }
  // and does his wallet hold it; an earlier stake of this run (a round he did not play) must be back whole
  let wait = null;
  for (const p of players) {
    const extra = sum(p.locks.slice(0, -1).map((l) => l.netMsat + l.feeMsat)), amounts = ok[p.tag].map((x) => x + extra);
    must[p.tag] = amounts.length === 1 ? amounts[0] : amounts;
    const want = amounts.map(sat).join(' or ') + (extra ? ` (${sat(extra)} of it an earlier stake of this run)` : '');
    if (p.beforeSat === null) return later(`${p.tag}'s wallet was not read before the stake`);
    if (p.afterSat === null) { wait ||= `${p.tag}'s wallet was not read after the settlement, it must get ${want}`; continue; }
    const says = amounts.map((x) => walletSays(p, x, moveFeeMsat));
    if (says.includes('ok')) continue;
    const line = `${p.tag} had ${p.beforeSat} sat before the stake, ${p.stakedSat ?? '?'} after it and ${p.afterSat} now; the round must pay ${want}`;
    if (says.every((x) => x === 'more')) return red(`${line} - more than that came`);
    wait ||= line;
  }
  if (wait) return later(wait);
  const short = (p) => { const x = Math.round((Math.min(...[].concat(must[p.tag])) - cameBack(p).maxMsat) / 1000); return x > 0 ? ` (${x} sat less: the move of the stake between federations)` : ''; };
  return say(GREEN, players.map((p) => `${p.tag} ${p.beforeSat} -> ${p.stakedSat ?? '?'} -> ${p.afterSat} sat, paid ${[].concat(must[p.tag]).map(sat).join(' or ')}${short(p)}`).join('; '));
}

// ------------------------------------------------------------ rounds whose money is looked at again by a later tick

/** A kept record's verdict after another look (pure): { done, ok, why, item }. `maxMs`: how long a payout may take from the end of the run. */
export function recheck(item, verdict, nowMs) {
  const next = { ...item, looks: (item.looks || 0) + 1, why: verdict.why, lookedMs: nowMs };
  if (verdict.state === PENDING) return { done: false, ok: false, why: verdict.why, item: next };
  return { done: true, ok: verdict.state === GREEN, why: verdict.why, item: next };
}
/** Is a wallet worth opening (pure)? Only when the seats' part is through and the readings of the wallets are all that is missing. */
export function needsWallets(facts) {
  const v = moneyVerdict({ ...facts, overdue: false, players: facts.players.map((p) => ({ ...p, beforeSat: p.beforeSat ?? 0, afterSat: null })) });
  return v.state === PENDING && /was not read after the settlement/.test(v.why);
}
