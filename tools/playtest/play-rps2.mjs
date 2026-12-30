// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE DAILY PLAY TEST, ROCK PAPER SCISSORS WITH TWO PLAYERS (kanban #5112, from #4892's rps2.mjs): two fresh wallets on two seats join the same
// seated round (free, or PAID=1 with the test credit a new wallet gets), Rock against Paper, until both see the signed result.
// A PAID table passes only when one won, one lost and both wallets hold the right money (kanban #6079, money.mjs).
// Last line: #5112 STEP {...}; exit 0 on a pass, 1 otherwise.
import { launch, player, log, text, shot, netSummary, signedResultOf } from './lib.mjs';
import { watchMoney, checkMoney } from './money-read.mjs';
import { playViews, roundsUrls, roundsFrom } from './views.mjs';

const OUT = process.env.OUT, NAME = process.env.GAMENAME || 'rock-paper-scissors', FREE = !process.env.PAID;
// kanban #7007 RELOAD=1 (the line rps-reload): A reloads the lobby between his stake and the reveal; his entry must still be there and, with Paper against
// Rock, he must win - so his money is the proof that the reload kept it
const RELOAD = process.env.RELOAD === '1';
const entryOf = (pg, rid) => pg.evaluate((r) => { const rec = window.ARENACLIENT && window.ARENACLIENT.handoffRecordOf && window.ARENACLIENT.handoffRecordOf(window.ARENA_BROWSER_STORE(), r); return (rec && rec.entry) || null; }, rid).catch(() => null);
const SEATS_API = process.env.ROUNDS_URL || 'https://seat3.testnet.bitcoinarena.io/rounds';
const ROUNDS_URLS = roundsUrls(SEATS_API, process.env.ROUNDS_FALLBACK ?? 'mseat1,seat1,mseat4');
const BAD = /protocol version \d+|this build speaks|cannot read|refused|not hosted/i;
const verdict = { ok: false, step: 'start', why: null, round: null, result: null, shot: null };
const b = await launch();
async function pickRound(minLeftMs) {
  for (let i = 0; i < Number(process.env.PICK_TRIES || 40); i++) {
    const { d, url, tried } = await roundsFrom(ROUNDS_URLS, { retryMs: 60000 }); const now = Number(d.nowMs);   // kanban #5209: an HTML answer is skipped, not fatal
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
  if (!FREE) for (const P of [A, B]) watchMoney(P);
  verdict.step = 'game tile';
  // kanban #5112: two players meet - no bot (the page asks the RPS bot at every tap when 'Let bots join' is on; it took the second seat before B, 08:46Z)
  for (const P of [A, B]) await P.p.evaluate(() => window.ARENA_BROWSER_STORE().setItem('arena.bots', 'off')).catch(() => {});
  // BOTH TAPS INSIDE ONE ROUND'S WINDOW (2026-12-22 15:39Z: 13 s apart, across the minute's edge, two players sat in two rounds, nobody met, both stakes came back, the test was red): a tap
  // takes the first round with 120 s left; wait until that one stays the first for 25 s more, then both tap at once
  await A.p.waitForTimeout(15000);
  for (const until = Date.now() + 90000; Date.now() < until;) { const got = await roundsFrom(ROUNDS_URLS).catch(() => null); if (!got) break; const now = Number(got.d.nowMs), left = got.d.rounds.filter((r) => r.game && r.game.name === NAME && r.free === FREE && r.entryOpen).map((r) => Number(r.entryCloseMs) - now - 120000).filter((x) => x > 0).sort((x, y) => x - y)[0];
    if (left > 25000) { log('both tap now, the round they take stays the first one for', Math.round(left / 1000) + ' s'); break; } await A.p.waitForTimeout(3000); }
  for (const P of [A, B]) { await P.p.locator('button.tile', { hasText: 'Rock Paper Scissors' }).first().click({ timeout: 90000 }); }
  await A.p.waitForTimeout(15000);
  verdict.step = 'pick a seated round';
  const r = await pickRound(Number(process.env.MINLEFT || 75000)); const rid = r.id.slice(0, 8);
  verdict.round = r.id; log('ROUND', r.id, 'start', r.startTime, 'free', r.free);
  verdict.step = 'join';
  const kindSel = FREE ? '.arena-hosted-card[data-stake="0"]' : '.arena-hosted-card:not([data-stake="0"])';   // kanban #5122: the page picks the round of the kind tapped
  const lastTap = {};   // kanban #5379: when each player last tapped Play
  for (const P of [A, B]) {
    const card = P.p.locator(kindSel).first();
    // kanban #5988: the tile starts the game itself, no card in between; the older page's card is tapped where it still comes
    let byTile = false; for (const until = Date.now() + 90000; Date.now() < until;) { byTile = await P.p.evaluate(() => !!(window.ARENA_HOSTED_TAPPED || document.getElementById('arena-play-frame'))).catch(() => false); if (byTile || await card.isVisible().catch(() => false)) break; await P.p.waitForTimeout(300); }
    if (byTile) log(P.tag, 'started from the tile, no page in between'); else await card.locator('button.arena-hosted-join-btn').click();
    await P.p.waitForTimeout(500); const t = await P.p.evaluate(() => window.ARENA_HOSTED_TAPPED && window.ARENA_HOSTED_TAPPED.round).catch(() => null);
    log(P.tag, 'clicked Play, the page picked', t); if (t) verdict.round = t;
    lastTap[P.tag] = Date.now();
  }
  verdict.step = 'play';
  const moves = RELOAD ? { A: 'Paper', B: 'Rock' } : { A: 'Rock', B: 'Paper' }, moved = {}, confirmed = {}, result = {}, last = {}, rounds = {};
  for (const end = Date.now() + Number(process.env.MAXMIN || 15) * 60000; Date.now() < end;) {
    await A.p.waitForTimeout(2500);
    // kanban #5379 (daily 2026-12-17 22:58Z: B's card said "No round of this kind is open right now - try again in a moment", every 100 sat table
    // full, new rounds opened every minute and B never tapped again): a player taps Play again, every ~20 s, until this step's time limit -
    // not while the page itself waits for the next round ("Waiting…", page n5)
    for (const P of [A, B]) {
      // kanban #6035 (daily 2026-12-21 10:58Z): Play was tapped before the welcome e-cash arrived; the stake then sat in another federation, the
      // round closed in 80 s (< the 90 s move) and the page refused the stake in words (#5118: "join round .. from the lobby instead"). A player
      // taps Play again; the test did not and waited 15 min. A refused stake is forgotten and Play tapped again after 20 s.
      if (!result[P.tag] && (P.p.__notAsked || 0) > (lastTap[P.tag] || 0) && Date.now() - P.p.__notAsked > 20000) {
        delete moved[P.tag]; delete confirmed[P.tag]; lastTap[P.tag] = Date.now();
        const card = P.p.locator(kindSel).first();
        await card.locator('button.arena-hosted-join-btn').click({ timeout: 5000 }).catch(() => {});
        await P.p.waitForTimeout(500); const t = await P.p.evaluate(() => window.ARENA_HOSTED_TAPPED && window.ARENA_HOSTED_TAPPED.round).catch(() => null);
        log(P.tag, '#6035 the stake was refused (not asked) - tapped Play again, the page picked', t); if (t) verdict.round = t;
        continue;
      }
      if (moved[P.tag] || result[P.tag] || Date.now() - (lastTap[P.tag] || 0) < 20000) continue;
      const card = P.p.locator(kindSel).first();
      if (!(await card.count().catch(() => 0))) continue;   // no card of the kind drawn: nothing to tap
      const said = await card.locator('.arena-hosted-said').innerText({ timeout: 2000 }).catch(() => '');
      const btn = card.locator('button.arena-hosted-join-btn'), label = await btn.innerText({ timeout: 2000 }).catch(() => '');
      if (!/No round of this kind is open/i.test(said) || /Waiting/i.test(label)) continue;
      lastTap[P.tag] = Date.now();
      await btn.click({ timeout: 5000 }).catch(() => {});
      await P.p.waitForTimeout(500); const t = await P.p.evaluate(() => window.ARENA_HOSTED_TAPPED && window.ARENA_HOSTED_TAPPED.round).catch(() => null);
      log(P.tag, '#5379 no round of the kind was open - tapped Play again, the page picked', t); if (t) verdict.round = t;
    }
    // kanban #5209: the hosted client plays in a frame of the lobby's tab (#5126/#5131) - its /play/ frame is looked at beside the tabs
    for (const P of [A, B]) for (const pg of [...P.ctx.pages(), ...playViews(P.ctx.pages()).filter((v) => !P.ctx.pages().includes(v))]) {
      const tab = typeof pg.page === 'function' ? pg.page() : pg;
      const url = pg.url(); const txt = await text(pg);
      const key = P.tag + url.slice(0, 60); const snip = url.slice(0, 90) + ' :: ' + txt.slice(0, 260);
      if (last[key] !== snip) { last[key] = snip; log(P.tag, 'PAGE', snip); }
      const inUrl = (url.match(/\/play\/([0-9a-f]{64})/) || [])[1]; if (inUrl && !result[P.tag]) rounds[P.tag] = inUrl;   // kanban #6079: the table he sits at
      if (/\/play\//.test(url) && BAD.test(txt)) { verdict.why = `${P.tag}'s hosted client says: ${txt.slice(Math.max(0, txt.search(BAD) - 80), txt.search(BAD) + 160)}`; verdict.shot = await shot(tab, OUT, `${P.tag}-client-error`); throw Object.assign(new Error(verdict.why), { said: true }); }
      if (!moved[P.tag] && /\/play\//.test(url) && /Pick your move/.test(txt)) { const btn = pg.locator('button', { hasText: new RegExp(moves[P.tag]) }).first(); if (await btn.count().catch(() => 0) && await btn.isVisible().catch(() => false) && await btn.isEnabled().catch(() => false)) { await btn.click().catch(() => {}); moved[P.tag] = Date.now(); log(P.tag, 'MOVED', moves[P.tag]); } }
      if (!confirmed[P.tag]) { const ok = pg.locator('button', { hasText: /^\s*(Confirm|Pay|Enter|Stake|Lock)/ }).first(); if (await ok.count().catch(() => 0) && await ok.isVisible().catch(() => false) && await ok.isEnabled().catch(() => false)) { await ok.click().catch(() => {}); confirmed[P.tag] = Date.now(); log(P.tag, 'CONFIRMED'); } }
      if (!result[P.tag] && /Result signed by \d+ node/i.test(txt)) { const i = txt.search(/Result signed by/i); result[P.tag] = txt.slice(Math.max(0, i - 120), i + 120); log(P.tag, 'RESULT', result[P.tag]); verdict.shot = await shot(tab, OUT, P.tag + '-result'); }
    }
    // kanban #7007: the reload, once, when A's stake is locked and his move made and no result stands yet
    if (RELOAD && !verdict.reload && moved.A && !result.A && rounds.A && A.money && A.money.locks.length && Date.now() - moved.A > 3000) {
      const lobby = A.ctx.pages().find((x) => /\/site\//.test(x.url()));
      if (lobby) {
        // the table's close, from the lobby's row or a seat's list: a reload after it proves nothing about a move still hidden
        let closeMs = await lobby.evaluate((r) => { const x = (window.ARENA_LOBBY_ROWS || []).find((y) => y && y.id === r); return (x && Number(x.entryCloseMs)) || null; }, rounds.A).catch(() => null);
        if (!closeMs) closeMs = await roundsFrom(ROUNDS_URLS).then(({ d }) => Number((d.rounds.find((x) => x.id === rounds.A) || {}).entryCloseMs) || null, () => null);
        const entryBefore = await entryOf(lobby, rounds.A);
        verdict.reload = { atMs: Date.now(), closeMs, entryBefore, entryAfter: null };
        log('A', 'RELOADS THE LOBBY');
        await lobby.reload({ waitUntil: 'domcontentloaded', timeout: 90000 }).catch((e) => log('A', 'reload', String(e.message).slice(0, 80)));
        for (const end = Date.now() + 90000; Date.now() < end && !verdict.reload.entryAfter;) { await lobby.waitForTimeout(2000); verdict.reload.entryAfter = await entryOf(lobby, rounds.A); }
        log('A', 'ENTRY AFTER THE RELOAD', String(verdict.reload.entryAfter).slice(0, 8), 'before', String(verdict.reload.entryBefore).slice(0, 8));
      }
    }
    // after a reload the game's frame is gone: A's result is read from the committee, with the page's own reader
    if (verdict.reload && !result.A) { const lobby = A.ctx.pages().find((x) => /\/site\//.test(x.url())), g = lobby && await signedResultOf(lobby, rounds.A); if (g && g.ok && g.final) { result.A = `signed ${g.outcome} by ${g.signers} nodes (read after the reload)`; log('A', 'RESULT', result.A); verdict.shot = await shot(lobby, OUT, 'A-result'); } }
    if (result.A && result.B) break;
  }
  verdict.ok = !!(result.A && result.B);
  verdict.moved = { A: !!moved.A, B: !!moved.B };   // kanban #7007: PLAYED asks for both choices
  // kanban #6905: two rounds without an opponent are no proof - Rock against Paper has a winner and a loser, at one table
  if (verdict.ok) { const v = ['A', 'B'].filter((t) => /void/i.test(result[t])); if (v.length) { verdict.ok = false; verdict.why = `the two players did not meet or the round had no winner: void for ${v.join(' and ')}`; } }
  // kanban #5988 (critic of n9o): back from the game the tiles must take a tap again - no busy tile once the game's frame is gone
  if (verdict.ok) for (const P of [A, B]) { let st = null; for (const until = Date.now() + 60000; Date.now() < until;) { st = await P.p.evaluate(() => ({ frame: !!document.getElementById('arena-play-frame'), tiles: document.querySelectorAll('#arena-games button.tile').length, busy: [...document.querySelectorAll('#arena-games button.tile.arena-tile-busy')].map((t) => t.innerText.replace(/\s+/g, ' ').slice(0, 120)) })).catch((e) => ({ err: String(e).slice(0, 80) })); if (!st.frame && st.busy && !st.busy.length) break; await P.p.waitForTimeout(2000); }
    log(P.tag, 'BACK IN THE LOBBY', JSON.stringify(st)); if (!(st && !st.frame && st.busy && !st.busy.length)) { verdict.ok = false; verdict.why = P.tag + ' is back but the lobby is not free: ' + JSON.stringify(st); } }
  verdict.result = `A: ${result.A || '-'} | B: ${result.B || '-'}`;
  if (verdict.ok && !FREE) {   // kanban #6079: a signed result alone was green, also VOID for both (nothing played, nobody paid)
    const signed = {};
    await checkMoney({ verdict, name: RELOAD ? 'rps-reload' : 'rps-paid', log, facts: async () => {
      const players = [];
      for (const P of [A, B]) {
        const said = /Result signed by (\d+) nodes?: (\w+)/i.exec(result[P.tag]), lobby = P.ctx.pages().find((x) => /\/site\//.test(x.url()));
        if (!(signed[P.tag] && signed[P.tag].final) && lobby && rounds[P.tag]) { const g = await signedResultOf(lobby, rounds[P.tag]); if (g && (g.ok || !signed[P.tag])) signed[P.tag] = g; }
        const g = signed[P.tag];
        players.push({ tag: P.tag, P, round: rounds[P.tag], entry: (g && g.entry) || null, outcome: g && g.ok ? g.outcome : said ? said[2].toUpperCase() : null, final: g && g.ok ? g.final : !!said && Number(said[1]) >= 5 });
      }
      return { game: 'rps', players, moves: { A: moved.A && moves.A, B: moved.B && moves.B } };
    } });
    if (!verdict.ok) for (const P of [A, B]) verdict.shot = await shot(P.p, OUT, `${P.tag}-money`);
  } else if (!verdict.ok && !verdict.why) { verdict.why = `no signed result for ${['A', 'B'].filter((t) => !result[t]).join(' and ')} in time (moved: ${Object.keys(moved).join(',') || 'none'})`; for (const P of [A, B]) for (const pg of P.ctx.pages()) verdict.shot = await shot(pg, OUT, P.tag + '-timeout'); }
} catch (e) {
  try { for (const P of [globalThis.__A, globalThis.__B].filter(Boolean)) for (const pg of P.ctx.pages()) { verdict.shot = await shot(pg, OUT, P.tag + '-fail'); log(P.tag, 'AT FAIL', pg.url().slice(0, 90), (await text(pg)).slice(0, 400)); } } catch { /* no shot */ }
  if (!e.said) verdict.why = `${verdict.step}: ${String(e.message || e).slice(0, 300)}`;
} finally { await b.close().catch(() => {}); }
try { verdict.bytes = netSummary(); log('BYTES', JSON.stringify(verdict.bytes)); } catch { /* not counted */ }
console.log(`#5112 STEP ${JSON.stringify(verdict)}`);
process.exit(verdict.ok ? 0 : 1);
