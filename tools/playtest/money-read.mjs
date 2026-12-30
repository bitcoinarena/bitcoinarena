// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHAT THE MONEY CHECK READS (kanban #6079): the wallet as the page itself shows it (window.ARENA_WALLET_BALANCE, every 3 s), the stake locks the page
// says it made, and the seats' public answers on the round. It clicks nothing. money.mjs decides.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { moneyVerdict, readingsOf, settlementOf, agreed, GREEN, PENDING } from './money.mjs';

export const SEATS = (process.env.PLAYTEST_SEATS || [1, 2, 3, 4, 5, 6, 7].flatMap((i) => [`https://seat${i}.testnet.bitcoinarena.io`, `https://mseat${i}.testnet.bitcoinarena.io`]).join(',')).split(',');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const within = (p, ms) => Promise.race([p, sleep(ms).then(() => null)]).catch(() => null);

/** A stake lock from the page's console (pure): `lock` { netMsat, feeMsat } announced, or `locked` true when it left the wallet, or null. */
export function lockLine(t) {
  const m = /stake lock: .*locking (\d+) msat \(and (\d+) msat of node fee/.exec(t);
  if (m) return { lock: { netMsat: Number(m[1]), feeMsat: Number(m[2]) } };
  return /\bstake locked at [0-9a-f]{8,}/.test(t) ? { locked: true } : null;
}
/** One reading of the page's balance (pure): { atMs, sats, coming } or null (no balance yet, or the one remembered from the last visit). */
export function sampleOf(b, atMs) {
  if (!b || b.last || !Number.isFinite(b.sats)) return null;
  const coming = Number(b.arriving || 0) + Number(b.merging || 0) + Number(b.moving || 0);
  return { atMs, sats: b.sats, coming: coming || (b.unread || b.pocketMain === null ? 1 : 0) };
}

/** Watch one player's wallet from now on: P.money = { samples, locks }, stopped by P.money.stop(). */
export function watchMoney(P, { everyMs = 3000 } = {}) {
  const M = { samples: [], locks: [], stop: () => clearInterval(timer) };
  let said = null, busy = false;
  const hear = (pg) => pg.on('console', (m) => { const l = lockLine(m.text()); if (!l) return; if (l.lock) said = l.lock; else if (said) { M.locks.push({ atMs: Date.now(), ...said }); said = null; } });
  P.ctx.pages().forEach(hear); P.ctx.on('page', hear);
  const timer = setInterval(async () => {
    if (busy) return; busy = true;
    try {
      for (const pg of P.ctx.pages()) {
        const b = await within(pg.evaluate(() => { const b = window.ARENA_WALLET_BALANCE; return b ? { sats: b.sats, arriving: b.arriving, merging: b.merging, moving: b.moving, unread: b.unread, last: b.last, pocketMain: b.pocketMain } : null; }), 5000);
        const s = sampleOf(b, Date.now()); if (!s) continue;
        const [x, y] = M.samples.slice(-2);   // equal readings in a row: the first and the last are kept
        if (x && y && x.sats === y.sats && y.sats === s.sats && !!x.coming === !!s.coming && !!y.coming === !!s.coming) M.samples.pop();
        M.samples.push(s); break;
      }
    } finally { busy = false; }
  }, everyMs);
  timer.unref?.();
  P.money = M; return M;
}

/** GET a seat's JSON; null when it does not answer or answers no JSON. */
const ask = async (url, fetchFn) => { try { const r = await fetchFn(url, { signal: AbortSignal.timeout(15000) }); return r.ok ? await r.json() : null; } catch { return null; } };
/** The seats' public word on a round's money: { settlements, attested, finality: { [entry]: state } }. */
export async function askSeats({ game, players }, { seats = SEATS, fetchFn = fetch } = {}) {
  const all = (path) => Promise.all(seats.map((s) => ask(`${s}${path}`, fetchFn)));
  const settlements = {}, finality = {}; let attested = null;
  for (const round of new Set(players.map((p) => p.round).filter(Boolean))) settlements[round] = settlementOf(await all(`/lock-settlement?round=${round}`));
  for (const entry of new Set(players.map((p) => p.entry).filter(Boolean))) finality[entry] = agreed((await all(`/settlement?entry=${entry}`)).map((a) => a && a.finality));
  if (game === 'updown' && players[0].round) attested = agreed((await all(`/outcome?round=${players[0].round}`)).map((a) => (a && a.final === true ? a.label : null)));
  return { settlements, attested, finality };
}
/** The facts with the seats' word put in. */
export async function withSeats(facts, opts) {
  const s = await askSeats(facts, opts);
  return { ...facts, settlements: s.settlements, attested: s.attested, players: facts.players.map((p) => ({ ...p, finality: (p.entry && s.finality[p.entry]) || null })) };
}

/**
 * THE MONEY OF A RUN WHOSE RESULT IS SEEN: read until it is right or wrong, at most until `untilMs`; then PENDING-MONEY.
 * `facts()` -> { game, players: [{ tag, P, round, entry, outcome, final, side }], sharesMsat, moves }, read again on every pass. -> { verdict, facts }
 */
export async function settleMoney({ facts, endMs, untilMs, log, everyMs = 15000, opts }) {
  let said = '';
  for (;;) {
    const f = await facts();
    const full = await withSeats({ ...f, players: f.players.map(({ P, ...p }) => ({ ...p, locks: P.money.locks.map((l) => ({ ...l })), ...readingsOf({ ...P.money, endMs }) })) }, opts);
    const verdict = moneyVerdict(full);
    if (verdict.why !== said) { said = verdict.why; log('MONEY', verdict.state, verdict.why); }
    if (verdict.state !== PENDING || Date.now() + everyMs > untilMs) return { verdict, facts: full };
    await sleep(everyMs);
  }
}

const T0 = Date.now();
/** Where the recovery words of a run's wallets wait for a later look, readable by the user only. */
export const wordsFile = (dir, item, tag) => join(dir, 'pending-money', `${String(item.id)}-${tag}.words`);
/**
 * The last part of a paid step: its `verdict` (ok: the result was seen) stays ok only when the money is right. The step's own time limit (STEP_S, less two
 * minutes) ends the wait: then verdict.pending is set, with what a later tick needs (verdict.pendingMoney), and the wallets' words are kept in PLAYTEST_DIR.
 */
export async function checkMoney({ verdict, name, facts, log }) {
  verdict.ok = false;   // until the money says so: an error on the way is no pass
  // kanban #7007: PLAYTEST_MONEY_MS cuts the wait short (the money stays PENDING and is looked at later with the kept wallet)
  const endMs = Date.now(), cap = Number(process.env.PLAYTEST_MONEY_MS || 0), untilMs = Math.min(cap ? endMs + cap : Infinity, process.env.STEP_S ? T0 + Number(process.env.STEP_S) * 1000 - 120000 : endMs + 15 * 60000);
  verdict.step = 'money';
  const first = (await facts()).players;
  const got = await settleMoney({ facts, endMs, untilMs, log });
  for (const { P } of first) P.money.stop();
  verdict.money = got.verdict; verdict.ok = got.verdict.state === GREEN;
  if (verdict.ok) return;
  verdict.why = got.verdict.why;
  if (got.verdict.state !== PENDING) return;
  verdict.pending = true;
  const { settlements: _s, attested: _a, ...keep } = got.facts;
  verdict.pendingMoney = { id: `${name}-${String(first[0].round).slice(0, 8)}`, name, sinceMs: endMs, facts: keep };
  if (process.env.PLAYTEST_DIR) for (const { P, tag } of first) if (P.words) {
    const f = wordsFile(process.env.PLAYTEST_DIR, verdict.pendingMoney, tag);
    mkdirSync(join(process.env.PLAYTEST_DIR, 'pending-money'), { recursive: true, mode: 0o700 }); writeFileSync(f, P.words, { mode: 0o600 });
  }
}
