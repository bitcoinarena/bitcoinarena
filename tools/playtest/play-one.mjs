// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE DAILY PLAY TEST, ONE PLAYER (kanban #5112, from #4892's game1.mjs): login page -> seat -> new wallet -> the game's tile -> join a seated
// open round of GAMENAME (free, or PAID=1) -> its hosted client. CLICKS: regexes of buttons pressed once each on the play page ("||" separated).
// RESULT mode (default): passes when the play page shows a signed result. LOADONLY=1 (a day round that runs to 24:00Z): passes when the hosted
// client read the round - the play page left "Reading the round from its nodes" and shows no protocol/refusal error - within MAXMIN.
// Last line: #5112 STEP {"ok", "step", "why", "round", "result", "shot"}; exit 0 on a pass, 1 otherwise.
import { launch, player, log, text, shot, ctrls } from './lib.mjs';
import { roundsUrls, roundsFrom } from './views.mjs';

const OUT = process.env.OUT, NAME = process.env.GAMENAME, TILE = process.env.TILE, FREE = !process.env.PAID, LOADONLY = process.env.LOADONLY === '1';
const SEATS_API = process.env.ROUNDS_URL || 'https://seat3.testnet.bitcoinarena.io/rounds';
const ROUNDS_URLS = roundsUrls(SEATS_API, process.env.ROUNDS_FALLBACK ?? 'mseat1,seat1,mseat4');
const CLICKS = (process.env.CLICKS || '').split('||').filter(Boolean).map((s) => new RegExp(s));
const BAD = /protocol version \d+|this build speaks|cannot read|refused|not hosted|does not decode/i;
const verdict = { ok: false, step: 'start', why: null, round: null, result: null, shot: null };
const b = await launch();
async function pickRound(minLeftMs) {
  for (let i = 0; i < Number(process.env.PICK_TRIES || 30); i++) {
    const { d, url, tried } = await roundsFrom(ROUNDS_URLS); const now = Number(d.nowMs);   // kanban #5209: an HTML answer is skipped, not fatal
    if (tried.length) log('rounds list from', url, 'after', tried.join(' | '));
    const all = d.rounds.filter((r) => r.game && r.game.name === NAME);
    const c = all.filter((r) => r.free === FREE && r.entryOpen && r.committee && r.committee.seated && r.committee.seated.game && Number(r.entryCloseMs) - now > minLeftMs)
      .sort((x, y) => Number(x.entryCloseMs) - Number(y.entryCloseMs));
    log('rounds of', NAME, all.length, 'candidates', c.length);
    if (c.length) return c[0];
    await new Promise((r) => setTimeout(r, 20000));
  }
  throw new Error(`no seated open ${FREE ? 'free' : 'paid'} round of ${NAME} listed`);
}
try {
  verdict.step = 'login and new wallet';
  const A = await player(b, 'A', process.env.SEATA || 'seat2,seat4,seat7', OUT);
  await A.p.waitForTimeout(15000);
  verdict.step = 'game tile';
  await A.p.locator('button.tile', { hasText: TILE }).first().click({ timeout: 90000 }); await A.p.waitForTimeout(10000);
  verdict.step = 'pick a seated round';
  const r = await pickRound(Number(process.env.MINLEFT || 60000)); const rid = r.id.slice(0, 8);
  verdict.round = r.id;
  log('ROUND', r.id, 'start', r.startTime, 'end', r.endTime, 'free', r.free);
  verdict.step = 'join';
  const kindSel = FREE ? '.arena-hosted-card[data-stake="0"]' : '.arena-hosted-card:not([data-stake="0"])';   // kanban #5122: the page picks the round of the kind tapped
  // a game whose only kind is free (Orange Pill Run's day) joined by itself when its tile was tapped (kanban #5121): no tap then
  const auto = /\/play\//.test(A.p.url()) || await A.p.evaluate(() => !!(window.ARENA_HOSTED_TAPPED || (window.ARENA_JOIN && window.ARENA_JOIN.state))).catch(() => true);   // already at its node's play page
  // kanban #5126: a market's tile joins by itself (no card): its frame or its tap is waited for beside the card
  let self = auto;
  for (const end = Date.now() + 120000; !self && Date.now() < end;) {
    if (await A.p.evaluate(() => !!(window.ARENA_HOSTED_TAPPED || document.getElementById('arena-play-frame'))).catch(() => false)) { self = true; break; }
    if (await A.p.locator(kindSel).first().isVisible().catch(() => false)) break;
    await A.p.waitForTimeout(500);
  }
  if (!self) { const card = A.p.locator(kindSel).first(); await card.waitFor({ timeout: 120000 }); await card.locator('button.arena-hosted-join-btn').click(); }
  await A.p.waitForTimeout(500); const picked = await A.p.evaluate(() => window.ARENA_HOSTED_TAPPED && window.ARENA_HOSTED_TAPPED.round).catch(() => null);
  log(self ? 'joined by itself (its tile)' : 'clicked Play', 'the page picked', picked); if (picked) verdict.round = picked;
  verdict.step = 'play';
  const done = new Set(), last = {}; let confirmed = false, seenPlay = 0;
  for (const end = Date.now() + Number(process.env.MAXMIN || 25) * 60000; Date.now() < end && !verdict.ok;) {
    await A.p.waitForTimeout(3000);
    // kanban #5126: Up or Down from v30 and RPS from v18 play in a frame of the lobby's tab (#arena-play-frame), their stake and order asked
    // in an overlay of the lobby (#arena-confirm-yes): every page and every /play/ frame in it is looked at, the overlay confirmed
    for (const top of A.ctx.pages()) {
      if (!confirmed && await top.locator('#arena-confirm-yes:visible').count().catch(() => 0)) { await top.locator('#arena-confirm-yes:visible').click().catch(() => {}); confirmed = true; log('CONFIRMED (overlay)'); }
      const lobbyTxt = await text(top);
      if (seenPlay && /Result signed by \d+ node|You won|You lost|You win|You lose/i.test(lobbyTxt)) { const i = lobbyTxt.search(/Result signed by|You w|You l/i); verdict.ok = true; verdict.result = 'lobby: ' + lobbyTxt.slice(Math.max(0, i - 120), i + 200); verdict.shot = await shot(top, OUT, 'result'); break; }
    }
    if (verdict.ok) break;
    const views = A.ctx.pages().flatMap((pg) => [{ pg, f: pg }, ...pg.frames().filter((f) => f !== pg.mainFrame() && /\/play\//.test(f.url())).map((f) => ({ pg, f }))]);
    for (const { pg, f } of views) {
      const url = f === pg ? pg.url() : f.url(), txt = await text(f), key = url.slice(0, 50), norm = txt.replace(/\d/g, '#').slice(0, 300);
      if (last[key] !== norm) { last[key] = norm; log('PAGE', url.slice(0, 90), '::', txt.slice(0, 300)); }
      if (!/\/play\//.test(url)) { if (!confirmed && /confirm=/.test(url)) { const ok = pg.locator('button:visible', { hasText: /^\s*Confirm/ }).first(); if (await ok.count().catch(() => 0) && await ok.isEnabled().catch(() => false)) { await ok.click().catch(() => {}); confirmed = true; log('CONFIRMED'); } } continue; }
      if (!seenPlay) { seenPlay = Date.now(); log('PLAYCTRL', f === pg ? JSON.stringify(await ctrls(pg)).slice(0, 1000) : 'framed in the lobby tab'); }
      if (BAD.test(txt)) { verdict.why = `the hosted client says: ${txt.slice(Math.max(0, txt.search(BAD) - 80), txt.search(BAD) + 160)}`; verdict.shot = await shot(pg, OUT, 'client-error'); throw Object.assign(new Error(verdict.why), { said: true }); }
      for (const re of CLICKS) { if (done.has(String(re))) continue; const bt = f.locator('button:visible', { hasText: re }).first(); if (await bt.count().catch(() => 0) && await bt.isEnabled().catch(() => false)) { await bt.click().catch(() => {}); done.add(String(re)); log('CLICKED', re); } }
      if (LOADONLY && Date.now() - seenPlay > 20000 && !/Reading the round from its nodes/i.test(txt)) { verdict.ok = true; verdict.result = `client loaded: ${txt.slice(0, 160)}`; verdict.shot = await shot(pg, OUT, 'loaded'); break; }
      if (/Result signed by \d+ node|You won|You lost|You win|You lose/i.test(txt)) { const i = txt.search(/Result signed by|You w|You l/i); verdict.ok = true; verdict.result = txt.slice(Math.max(0, i - 120), i + 200); verdict.shot = await shot(pg, OUT, 'result'); break; }
    }
  }
  if (!verdict.ok) {
    verdict.why = verdict.why || (seenPlay ? (LOADONLY ? 'the hosted client did not read the round in time ("Reading the round from its nodes")' : 'no signed result in time') : 'the play page never opened');
    for (const pg of A.ctx.pages()) verdict.shot = await shot(pg, OUT, 'timeout');
  }
} catch (e) {
  if (!e.said) verdict.why = `${verdict.step}: ${String(e.message || e).slice(0, 300)}`;
} finally { await b.close().catch(() => {}); }
console.log(`#5112 STEP ${JSON.stringify(verdict)}`);
process.exit(verdict.ok ? 0 : 1);
