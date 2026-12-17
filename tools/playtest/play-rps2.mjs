// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE DAILY PLAY TEST, ROCK PAPER SCISSORS WITH TWO PLAYERS (kanban #5112, from #4892's rps2.mjs): two fresh wallets on two seats join the same
// seated round (free, or PAID=1 with the test credit a new wallet gets), Rock against Paper, until both see the signed result.
// Last line: #5112 STEP {...}; exit 0 when both players saw "Result signed by N nodes", 1 otherwise.
import { launch, player, log, text, shot } from './lib.mjs';
import { playViews, roundsUrls, roundsFrom } from './views.mjs';

const OUT = process.env.OUT, NAME = process.env.GAMENAME || 'rock-paper-scissors', FREE = !process.env.PAID;
const SEATS_API = process.env.ROUNDS_URL || 'https://seat3.testnet.bitcoinarena.io/rounds';
const ROUNDS_URLS = roundsUrls(SEATS_API, process.env.ROUNDS_FALLBACK ?? 'mseat1,seat1,mseat4');
const BAD = /protocol version \d+|this build speaks|cannot read|refused|not hosted/i;
const verdict = { ok: false, step: 'start', why: null, round: null, result: null, shot: null };
const b = await launch();
async function pickRound(minLeftMs) {
  for (let i = 0; i < Number(process.env.PICK_TRIES || 40); i++) {
    const { d, url, tried } = await roundsFrom(ROUNDS_URLS); const now = Number(d.nowMs);   // kanban #5209: an HTML answer is skipped, not fatal
    if (tried.length) log('rounds list from', url, 'after', tried.join(' | '));
    const c = d.rounds.filter((r) => r.game && r.game.name === NAME && r.free === FREE && r.entryOpen && r.committee && r.committee.seated && r.committee.seated.game && Number(r.entryCloseMs) - now > minLeftMs)
      .sort((x, y) => Number(x.entryCloseMs) - Number(y.entryCloseMs));
    log('candidates', c.length);
    if (c.length) return c[0];
    await new Promise((r) => setTimeout(r, 15000));
  }
  throw new Error(`no seated open ${FREE ? 'free' : 'paid'} round of ${NAME} listed`);
}
try {
  verdict.step = 'login and new wallets';
  const A = await player(b, 'A', process.env.SEATA || 'seat3,seat2', OUT), B = await player(b, 'B', process.env.SEATB || 'seat5,seat7,seat1', OUT); globalThis.__A = A; globalThis.__B = B;
  verdict.step = 'game tile';
  // kanban #5112: two players meet - no bot (the page asks the RPS bot at every tap when 'Let bots join' is on; it took the second seat before B, 08:46Z)
  for (const P of [A, B]) await P.p.evaluate(() => window.ARENA_BROWSER_STORE().setItem('arena.bots', 'off')).catch(() => {});
  for (const P of [A, B]) { await P.p.waitForTimeout(15000); await P.p.locator('button.tile', { hasText: 'Rock Paper Scissors' }).first().click({ timeout: 90000 }); }
  await A.p.waitForTimeout(15000);
  verdict.step = 'pick a seated round';
  const r = await pickRound(Number(process.env.MINLEFT || 75000)); const rid = r.id.slice(0, 8);
  verdict.round = r.id; log('ROUND', r.id, 'start', r.startTime, 'free', r.free);
  verdict.step = 'join';
  const kindSel = FREE ? '.arena-hosted-card[data-stake="0"]' : '.arena-hosted-card:not([data-stake="0"])';   // kanban #5122: the page picks the round of the kind tapped
  for (const P of [A, B]) {
    const card = P.p.locator(kindSel).first();
    await card.waitFor({ timeout: 90000 }); await card.locator('button.arena-hosted-join-btn').click();
    await P.p.waitForTimeout(500); const t = await P.p.evaluate(() => window.ARENA_HOSTED_TAPPED && window.ARENA_HOSTED_TAPPED.round).catch(() => null);
    log(P.tag, 'clicked Play, the page picked', t); if (t) verdict.round = t;
  }
  verdict.step = 'play';
  const moves = { A: 'Rock', B: 'Paper' }, moved = {}, confirmed = {}, result = {}, last = {};
  for (const end = Date.now() + Number(process.env.MAXMIN || 15) * 60000; Date.now() < end;) {
    await A.p.waitForTimeout(2500);
    // kanban #5209: the hosted client plays in a frame of the lobby's tab (#5126/#5131) - its /play/ frame is looked at beside the tabs
    for (const P of [A, B]) for (const pg of [...P.ctx.pages(), ...playViews(P.ctx.pages()).filter((v) => !P.ctx.pages().includes(v))]) {
      const tab = typeof pg.page === 'function' ? pg.page() : pg;
      const url = pg.url(); const txt = await text(pg);
      const key = P.tag + url.slice(0, 60); const snip = url.slice(0, 90) + ' :: ' + txt.slice(0, 260);
      if (last[key] !== snip) { last[key] = snip; log(P.tag, 'PAGE', snip); }
      if (/\/play\//.test(url) && BAD.test(txt)) { verdict.why = `${P.tag}'s hosted client says: ${txt.slice(Math.max(0, txt.search(BAD) - 80), txt.search(BAD) + 160)}`; verdict.shot = await shot(tab, OUT, `${P.tag}-client-error`); throw Object.assign(new Error(verdict.why), { said: true }); }
      if (!moved[P.tag] && /\/play\//.test(url) && /Pick your move/.test(txt)) { const btn = pg.locator('button', { hasText: new RegExp(moves[P.tag]) }).first(); if (await btn.count().catch(() => 0) && await btn.isVisible().catch(() => false) && await btn.isEnabled().catch(() => false)) { await btn.click().catch(() => {}); moved[P.tag] = Date.now(); log(P.tag, 'MOVED', moves[P.tag]); } }
      if (!confirmed[P.tag]) { const ok = pg.locator('button', { hasText: /^\s*(Confirm|Pay|Enter|Stake|Lock)/ }).first(); if (await ok.count().catch(() => 0) && await ok.isVisible().catch(() => false) && await ok.isEnabled().catch(() => false)) { await ok.click().catch(() => {}); confirmed[P.tag] = Date.now(); log(P.tag, 'CONFIRMED'); } }
      if (!result[P.tag] && /Result signed by \d+ node/i.test(txt)) { const i = txt.search(/Result signed by/i); result[P.tag] = txt.slice(Math.max(0, i - 120), i + 120); log(P.tag, 'RESULT', result[P.tag]); verdict.shot = await shot(tab, OUT, P.tag + '-result'); }
    }
    if (result.A && result.B) break;
  }
  verdict.ok = !!(result.A && result.B);
  verdict.result = `A: ${result.A || '-'} | B: ${result.B || '-'}`;
  if (!verdict.ok) { verdict.why = `no signed result for ${['A', 'B'].filter((t) => !result[t]).join(' and ')} in time (moved: ${Object.keys(moved).join(',') || 'none'})`; for (const P of [A, B]) for (const pg of P.ctx.pages()) verdict.shot = await shot(pg, OUT, P.tag + '-timeout'); }
} catch (e) {
  try { for (const P of [globalThis.__A, globalThis.__B].filter(Boolean)) for (const pg of P.ctx.pages()) { verdict.shot = await shot(pg, OUT, P.tag + '-fail'); log(P.tag, 'AT FAIL', pg.url().slice(0, 90), (await text(pg)).slice(0, 400)); } } catch { /* no shot */ }
  if (!e.said) verdict.why = `${verdict.step}: ${String(e.message || e).slice(0, 300)}`;
} finally { await b.close().catch(() => {}); }
console.log(`#5112 STEP ${JSON.stringify(verdict)}`);
process.exit(verdict.ok ? 0 : 1);
