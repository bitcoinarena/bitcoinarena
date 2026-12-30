// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE DAILY PLAY TEST, ONE PLAYER (kanban #5112, from #4892's game1.mjs): login page -> seat -> new wallet -> the game's tile -> join a seated
// open round of GAMENAME (free, or PAID=1) -> its hosted client. CLICKS: regexes of buttons pressed once each on the play page ("||" separated).
// RESULT mode (default): passes when the play page shows a signed result. LOADONLY=1 (a day round that runs to 24:00Z): passes when the hosted
// client read the round - the play page left "Reading the round from its nodes" and shows no protocol/refusal error - within MAXMIN.
// A PAID round passes only when the money is right too (kanban #6079, money.mjs); "pending": true when it is not in before the step's time is over.
// Last line: #5112 STEP {"ok", "step", "why", "round", "result", "shot", "money"}; exit 0 on a pass, 1 otherwise.
import { launch, player, log, text, shot, ctrls, webglOf, WEBGL_ARGS, netSummary, judgePlayed, signedResultOf, feedLines, BW_CAP } from './lib.mjs';
import { watchMoney, checkMoney } from './money-read.mjs';
import { roundsUrls, roundsFrom } from './views.mjs';
import { overAt } from './money.mjs';
import { driveSecond } from './second.mjs';
import { warmRoute } from './warm.mjs';
import { aheadPilot } from './ahead.mjs';
import { quiet } from './quiet.mjs';
import { tapper } from './tap.mjs';
import { steerRun, seatsInputs, steerProblems, noWinWhy, won, saysOf, saysLate, lateProblems, cutProblems, MIN_SCORE, WAY_B, WAY_LOSE } from './steer.mjs';
import { startLine } from './line.mjs';
import { readFileSync, writeFileSync, appendFileSync, renameSync } from 'node:fs';

const OUT = process.env.OUT, NAME = process.env.GAMENAME, TILE = process.env.TILE, FREE = !process.env.PAID, LOADONLY = process.env.LOADONLY === '1';
const SEATS_API = process.env.ROUNDS_URL || 'https://seat3.testnet.bitcoinarena.io/rounds';
const ROUNDS_URLS = roundsUrls(SEATS_API, process.env.ROUNDS_FALLBACK ?? 'mseat1,seat1,mseat4');
const CLICKS = (process.env.CLICKS || '').split('||').filter(Boolean).map((s) => new RegExp(s));
const PLAYERB = process.env.PLAYERB === '1', CLICKSB = (process.env.CLICKSB || '').split('||').filter(Boolean).map((s) => new RegExp(s));   // kanban #5112: a second player on the other side
// kanban #5947 PLAYED=1 (Next Block): passes only when the game was really played and the committee signed a result for this player's entry -
// the browser has WebGL 2, the Unity build loaded, the hosted client said "playing" and sent ticks, the run ended ("Run over"), and the result
// the lobby page reads from the committee for this entry (its own handoffSignedResult, signatures checked) is final and DELIVERED. A FORFEIT, a
// VOID, "Not played" or no result in MAXMIN is a failure that says which of these was missing. "client loaded" (LOADONLY) proved none of it.
const PLAYED = process.env.PLAYED === '1';
// kanban #7004 STEER=1 (with PLAYED): the run is driven with the real keys and checked at every seat; LOSER=1: a second player pays into the same round and
// walks away, so that a win pays something. STEERLOG=<file>: the runs so far, for "nobody wins any more".
const STEER = PLAYED && process.env.STEER === '1', LOSER = STEER && process.env.LOSER === '1', STEERB = LOSER && process.env.STEERB === '1';
// kanban #7581: a game open with no core is written to alarm.log at once, for whoever waits on the run
const alarm = (tag, rid) => (s) => { try { appendFileSync(`${process.env.PLAYTEST_DIR || '.'}/alarm.log`, `${new Date().toISOString()} ${tag} no core state, round ${rid || '?'}, tick ${s.tick}\n`); } catch { /* the run says it too */ } log(tag, 'ALARM no core state, round', String(rid).slice(0, 8)); };
let firstPlayer = null;
let payer = null;   // the second player of a Next Block round, for the taps the result names
// kanban #7581: a turn on the test machine shared with another agent's browser: given back once both runs are over (moved aside, never removed)
let turnHeld = !!process.env.DRIVE_TURN;
const turnBack = () => { if (!turnHeld) return; turnHeld = false; try { renameSync(process.env.DRIVE_TURN, `${process.env.DRIVE_TURN}.done-${Math.floor(Date.now() / 1000)}`); log('TURN', 'given back'); } catch (e) { log('TURN', 'not given back:', e.message); } };
const warmed = {};
const QUEUE = { slots: process.env.QUEUE_SLOTS || '', mark: process.env.CASE_MARK || '' };
// kanban #7581: with AHEAD_CORE the first player is driven by the pilot that looks ahead (ahead.mjs)
const AHEAD = process.env.AHEAD_CORE ? await aheadPilot(process.env.AHEAD_CORE, { log }) : null;
let aFrame = null;   // the first player's game frame once his run is steered
// kanban #7010, by hand, with STEER=1: NBCASE=late: the game's files are held until LATE_S (25) after the round's start; NBCASE=cut: the line is cut for CUT_S (10) as the
// truck delivers, CUTMODE=silent (as a phone that loses its network) or torn. The verdict is only the case's own.
const CASE = STEER ? process.env.NBCASE || '' : '', bad7010 = { heldMs: 0, told: null, at: 0 };
const line = CASE === 'cut' ? await startLine() : null;
if (line) process.env.CHROME_ARGS = `${process.env.CHROME_ARGS || ''} --proxy-server=${line.url}`;
const played = { webgl: null, unity: false, playing: 0, ticks: 0, over: null, notPlayed: null, back: null, got: null };
// kanban #5947: a request that failed or was answered 4xx/5xx is logged with its address - "Failed to fetch" alone does not say which seat
let reqLogged = 0;
// only what the play page itself asked (the lobby's own 404 / 409 answers are its normal traffic and used the limit up in run 4)
const fromPlay = (pg, r) => { try { return /\/play\//.test(pg.url()) || /\/play\//.test(r.frame().url()); } catch { return false; } };
// owner 2026-12-20: what a tab downloads - requests and bytes per path, the top ones logged every 60 s (NET line)
const netUse = new Map(); let netT = 0;
const netCount = (r) => { try { const u = new URL(r.url()); const k = u.host.split('.')[0] + u.pathname.replace(/[0-9a-f]{16,}/g, ':id').slice(0, 60); const n = Number(r.headers()['content-length'] || 0); const v = netUse.get(k) || [0, 0]; v[0]++; v[1] += n; netUse.set(k, v); } catch { /* not counted */ }
  if (Date.now() - netT > 60000) { netT = Date.now(); const top = [...netUse].sort((x, y) => y[1][1] - x[1][1]).slice(0, 6).map(([k, [c, b]]) => `${k} ${c}x ${Math.round(b / 1024)}KB`); log('NET', top.join(' | ')); netUse.clear(); } };
const watchNet = (pg) => { pg.on('response', netCount); pg.on('requestfailed', (r) => { if (fromPlay(pg, r) && reqLogged++ < 120) log('REQFAIL', r.method(), r.url().slice(0, 170), (r.failure() || {}).errorText); }); pg.on('response', (r) => { if (r.status() >= 400 && fromPlay(pg, r.request()) && reqLogged++ < 120) log('HTTP', r.status(), r.request().method(), r.url().slice(0, 170)); });
  // the browser's own reason for a blocked request, from the play page only, each address once
  const said = new Set(); pg.on('console', (m) => { const t = m.text(); if (!/blocked by CORS|Refused to connect|Content Security Policy|the session proved/.test(t)) return; let at = ''; try { at = m.location().url || ''; } catch { at = ''; } if (!/\/play\//.test(pg.url()) && !/\/play\//.test(at)) return; const k = t.replace(/[?#][^' ]*/g, '').slice(0, 160); if (said.has(k) || said.size > 40) return; said.add(k); log('BROWSER', t.slice(0, 400)); }); };
const watchHosted = (pg) => { watchNet(pg); watchConsole(pg); };
const watchConsole = (pg) => pg.on('console', (m) => { const t = m.text(); if (/\[hosted\] Not played/.test(t) && !played.notPlayed) played.notPlayed = t.slice(0, 240); if (/back from round [0-9a-f]{8}/.test(t)) { played.back = t.slice(0, 240); log('BACK', played.back); }
  if (/\[hosted\] .*·\s*playing\b/.test(t) && !played.playing) { played.playing = Date.now(); log('PLAYING (console)', t.slice(0, 160)); }
  const mo = /\[hosted\] Run over \(([^)]*)\)/.exec(t); if (mo && !played.over) { played.over = `run over (${mo[1]})`; log('RUN OVER (console)', t.slice(0, 200)); } });
const BAD = /protocol version \d+|this build speaks|cannot read|refused|not hosted|does not decode/i;
const verdict = { ok: false, step: 'start', why: null, round: null, result: null, shot: null };
const b = await launch();
async function pickRound(minLeftMs) {
  for (let i = 0; i < Number(process.env.PICK_TRIES || 30); i++) {
    const { d, url, tried } = await roundsFrom(ROUNDS_URLS, { retryMs: 60000 }); const now = Number(d.nowMs);   // kanban #5209: an HTML answer is skipped, not fatal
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
/** kanban #5112: one player's join + play loop. v: its verdict; stop(): ends the loop (player B stops when A is decided). */
async function drive(P, clicks, v, stop = () => false, gate = null) {
  v.step = 'join';
  const kindSel = FREE ? '.arena-hosted-card[data-stake="0"]' : '.arena-hosted-card:not([data-stake="0"])';   // kanban #5122: the page picks the round of the kind tapped
  // a game whose only kind is free (Orange Pill Run's day) joined by itself when its tile was tapped (kanban #5121): no tap then
  const auto = /\/play\//.test(P.p.url()) || await P.p.evaluate(() => !!(window.ARENA_HOSTED_TAPPED || (window.ARENA_JOIN && window.ARENA_JOIN.state))).catch(() => true);   // already at its node's play page
  // kanban #5126: a market's tile joins by itself (no card): its frame or its tap is waited for beside the card
  let self = auto;
  for (const end = Date.now() + 240000; !self && Date.now() < end;) {
    if (await P.p.evaluate(() => !!(window.ARENA_HOSTED_TAPPED || document.getElementById('arena-play-frame'))).catch(() => false)) { self = true; break; }
    if (await P.p.locator(kindSel).first().isVisible().catch(() => false)) break;
    if (P.tile) await P.tile.step();   // kanban #7550: the tile's words, and a tap when it asks for one
    await P.p.waitForTimeout(500);
  }
  if (!self) { const card = P.p.locator(kindSel).first(); await card.waitFor({ timeout: 240000 }); const btn = card.locator('button.arena-hosted-join-btn');
    // kanban #5977: a market's tile joins by itself; its button then says Waiting or Starting and takes no click - the player waits too
    for (const until = Date.now() + 240000; ;) { const t = await btn.textContent({ timeout: 5000 }).catch(() => null); if (t === null || /Waiting|Starting/i.test(t)) { if (t !== null || P.p.isClosed() || /\/play\//.test(P.p.url()) || await P.p.evaluate(() => !!(window.ARENA_HOSTED_TAPPED || document.getElementById('arena-play-frame'))).catch(() => false)) { log(P.tag || '', 'joins by itself', String(t)); break; } } else { await btn.click({ timeout: 10000 }).then(() => { v.clicked = true; }, () => {}); if (v.clicked) break; } if (Date.now() > until) throw new Error('the join button never took a click'); await P.p.waitForTimeout(1000); } }
  await P.p.waitForTimeout(500); const picked = await P.p.evaluate(() => window.ARENA_HOSTED_TAPPED && window.ARENA_HOSTED_TAPPED.round).catch(() => null);
  log(P.tag, self ? 'joined by itself (its tile)' : 'clicked Play', 'the page picked', picked); if (picked) v.round = picked;
  v.step = 'play';
  const done = new Set(), last = {}; let confirmed = false, seenPlay = 0;
  for (const end = Date.now() + Number(process.env.MAXMIN || 25) * 60000; Date.now() < end && !v.ok && !stop();) {
    await P.p.waitForTimeout(3000);
    // kanban #5126: Up or Down from v30 and RPS from v18 play in a frame of the lobby's tab (#arena-play-frame), their stake and order asked
    // in an overlay of the lobby (#arena-confirm-yes): every page and every /play/ frame in it is looked at, the overlay confirmed
    for (const top of P.ctx.pages()) {
      if (!confirmed && await top.locator('#arena-confirm-yes:visible').count().catch(() => 0)) { await top.locator('#arena-confirm-yes:visible').click().catch(() => {}); confirmed = true; log(P.tag, 'CONFIRMED (overlay)'); }
      const lobbyTxt = await text(top);
      // kanban #5947: back in the lobby after the run - the signed result for this entry, read until it is final
      const lobby = PLAYED && (played.over || played.back) && v.playRound ? [top.mainFrame(), ...top.frames().filter((x) => x !== top.mainFrame())].find((x) => /\/site\//.test(x.url()) && !/\/play\//.test(x.url())) : null;
      if (lobby) {
        const g = await signedResultOf(lobby, v.playRound); const line = JSON.stringify(g);
        if (line !== played.gotLine) { played.gotLine = line; log(P.tag, 'SIGNED RESULT', line); }
        played.got = g;
        if (g && g.ok && g.final) {
          v.played = { ...played, gotLine: undefined }; v.shot = await shot(top, OUT, 'signed');
          if (STEER) { await played.drive; delete v.played.drive; v.played.steer = played.steer; }
          // kanban #6013: a played run that MISSED or WRECKED in the browser's own core is signed FAILED - correct, and proof the round was played and settled
          const j = judgePlayed(g, played);
          if (!j.ok) { v.why = j.why; throw Object.assign(new Error(v.why), { said: true }); }
          if (!(played.unity && played.playing && played.ticks > 0)) { v.why = `the committee signed ${g.outcome} but this browser never played: Unity loaded ${played.unity}, "playing" seen ${!!played.playing}, ticks ${played.ticks}`; throw Object.assign(new Error(v.why), { said: true }); }
          v.ok = true; v.result = `played: Unity loaded, ${played.ticks} ticks, ${played.over || 'back in the lobby'}; result ${g.outcome}${j.note ? ` (${j.note})` : ''} score ${g.score} signed by ${g.signers} nodes (final at ${g.needed}), ${g.how}`; break;
        }
        continue;
      }
      if (seenPlay && overAt(lobbyTxt) >= 0) { const i = overAt(lobbyTxt); v.ok = true; v.result = 'lobby: ' + lobbyTxt.slice(Math.max(0, i - 120), i + 200); v.shot = await shot(top, OUT, 'result'); break; }
    }
    if (v.ok) break;
    const views = P.ctx.pages().flatMap((pg) => [{ pg, f: pg }, ...pg.frames().filter((f) => f !== pg.mainFrame() && /\/play\//.test(f.url())).map((f) => ({ pg, f }))]);
    for (const { pg, f } of views) {
      const url = f === pg ? pg.url() : f.url(), txt = await text(f), key = url.slice(0, 50), norm = txt.replace(/\d/g, '#').slice(0, 300);
      if (last[key] !== norm) { last[key] = norm; log('PAGE', url.slice(0, 90), '::', txt.slice(0, 300)); }
      if (!/\/play\//.test(url)) { if (!confirmed && /confirm=/.test(url)) { const ok = pg.locator('button:visible', { hasText: /^\s*Confirm/ }).first(); if (await ok.count().catch(() => 0) && await ok.isEnabled().catch(() => false)) { await ok.click().catch(() => {}); confirmed = true; log(P.tag, 'CONFIRMED'); } } continue; }
      if (!seenPlay) { seenPlay = Date.now(); v.seenPlay = seenPlay; log(P.tag, 'PLAYCTRL', f === pg ? JSON.stringify(await ctrls(pg)).slice(0, 1000) : 'framed in the lobby tab'); }
      // kanban #5112: the round is the one in the play frame's url (a market tile joins the window's market by itself: no picked round)
      const inUrl = (url.match(/\/play\/([0-9a-f]{64})/) || [])[1]; if (inUrl && v.playRound !== inUrl) { v.playRound = inUrl; v.round = inUrl; log(P.tag, 'PLAYS round', inUrl); }
      if (PLAYED) {   // kanban #5947: the run itself, as the hosted client and its Unity build show it
        if (played.notPlayed || /Not played/i.test(txt)) { v.why = `the game was not played: ${(played.notPlayed || txt).slice(0, 240)}`; v.played = played; v.shot = await shot(pg, OUT, 'not-played'); throw Object.assign(new Error(v.why), { said: true }); }
        const u = await f.evaluate(() => { const U = window.unityInstance, M = U && U.Module, n = M && (M.arenaRunNet || M.arenaNet); return { unity: !!U, tick: n && n.client && Number.isInteger(n.client.nextTick) ? n.client.nextTick : 0 }; }).catch(() => null);
        if (u) { if (u.unity && !played.unity) { played.unity = true; log(P.tag, 'UNITY loaded'); } if (u.tick > played.ticks) played.ticks = u.tick; if (u.tick > 0 && !played.playing) { played.playing = Date.now(); log(P.tag, 'PLAYING (Unity ticks)', u.tick); } }
        if (!played.playing && /·\s*playing\b/.test(txt)) { played.playing = Date.now(); log(P.tag, 'PLAYING', txt.slice(0, 160)); await shot(pg, OUT, 'playing'); }
        if (STEER && u && u.unity && !played.drive) aFrame = f;
        if (STEER && u && u.unity && !played.drive) played.drive = steerRun({ pg, f, log: (...a) => log(P.tag, ...a), onNoCore: alarm(P.tag, v.playRound), ahead: AHEAD, onDoor: line ? () => { line.cut(Number(process.env.CUT_S || 10) * 1000, process.env.CUTMODE || 'silent'); log(P.tag, 'LINE CUT', JSON.stringify(line.cuts)); } : null }).then((x) => { quiet(QUEUE, false); played.steer = x; }, (e) => { quiet(QUEUE, false); played.steer = { why: `the driver failed: ${String(e.message || e).slice(0, 200)}` }; });
        if (STEER && u && u.unity && quiet(QUEUE, true)) log('QUEUE', 'held back for the drive');
        if (!STEER && played.playing && !played.over) { await f.locator('#canvas').focus().catch(() => {}); await pg.keyboard.press(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'Space'][Math.floor(Date.now() / 3000) % 4]).catch(() => {}); if (Date.now() - (played.tickLog || 0) > 30000) { played.tickLog = Date.now(); log(P.tag, 'TICKS', played.ticks, '::', txt.slice(0, 120)); } }
        const mo = /Run over \(([^)]*)\)[^.]*\.[^.]*\.?/.exec(txt); if (mo && !played.over) { played.over = `run over (${mo[1]})`; log(P.tag, 'RUN OVER', txt.slice(0, 200), 'ticks', played.ticks); await shot(pg, OUT, 'run-over'); }
      }
      if (BAD.test(txt)) { v.why = `the hosted client says: ${txt.slice(Math.max(0, txt.search(BAD) - 80), txt.search(BAD) + 160)}`; v.shot = await shot(pg, OUT, 'client-error'); throw Object.assign(new Error(v.why), { said: true }); }
      // kanban #5112 (player B): a market order waits 60 s for a counter-order, so neither player buys until both have the market read
      // (chance of Up shown, a Buy button enabled); then both click in the same pass. After GATE_MS (default 6 min) A goes alone.
      if (gate && !gate.open) {
        const goBtn = f.locator('button:visible', { hasText: /^\s*Buy (Up|Down)\s*$/ }).first();
        if (/chance of Up\s*\d+%/i.test(txt) && await goBtn.count().catch(() => 0) && await goBtn.isEnabled().catch(() => false)) { if (!gate.ready.has(P.tag)) { gate.ready.add(P.tag); log(P.tag, 'READY to buy; ready:', [...gate.ready].join(',')); } }
        if (gate.ready.size >= gate.n || Date.now() - gate.t0 > Number(process.env.GATE_MS || 360000)) { gate.open = true; log(P.tag, 'GATE open, ready:', [...gate.ready].join(',')); } else continue;
      }
      // kanban #5112 (2026-12-18 21:3xZ): a market order waits only 60 s for its batch, and under load the seats batched a round every 20-130 s
      // (round 9feccc5f: both orders tradable at 6 seats by 21:32:51Z, expired 21:33:31Z unbatched). LIMITLP=<cents>: each player places a
      // LIMIT order at that price that rests until the window's close (the client's "Expires: at the close"); Up + Down limits >= 100 cross.
      if (process.env.LIMITLP && !v.limitSet) {
        if (clicks[0] && !/^\^?\\s\*?\(?▲|Buy Up\$/.test(String(clicks[0].source))) {
          const side = f.locator('button:visible', { hasText: clicks[0] }).first();
          if (await side.count().catch(() => 0)) { await side.click().catch(() => {}); done.add(String(clicks[0])); log(P.tag, 'CLICKED side', clicks[0]); }
        }
        const gear = f.locator('button[aria-label="order type"]').first();
        if (!(await gear.count().catch(() => 0))) continue;
        await gear.click().catch(() => {}); await f.waitForTimeout(300);
        await f.locator('button[data-mode="limit"]').first().click().catch(() => {}); await f.waitForTimeout(300);
        await f.locator('#lp').first().fill(String(process.env.LIMITLP)).catch(() => {}); await f.waitForTimeout(300);
        // the same 165 shares a 100 sat market order at 60c bought (stake 100 sats with the 1 % fee)
        await f.locator('#sh').first().fill(String(process.env.LIMITSH || '165')).catch(() => {}); await f.waitForTimeout(300);
        const lp = await f.locator('#lp').first().inputValue().catch(() => null), exp = await f.locator('#exp').first().inputValue().catch(() => null);
        const sh = await f.locator('#sh').first().inputValue().catch(() => null);
        log(P.tag, 'LIMIT set: price', lp, 'shares', sh, 'expires', exp === '0' ? 'at the close' : exp);
        if (lp !== String(process.env.LIMITLP)) continue;
        v.limitSet = true;
      }
      // kanban #6040: after the limit is set, say every 30 s why the order button is not pressed (12-21 13:22Z: B set its limit and no order went for 8 min)
      if (v.limitSet && !done.has(String(clicks[clicks.length - 1])) && (!v.whyAt || Date.now() - v.whyAt > 30000)) {
        v.whyAt = Date.now();
        const go = f.locator('button:visible', { hasText: /^\s*Buy (Up|Down)\s*$/ }).first();
        const n = await go.count().catch(() => 0);
        const st = n ? `${(await go.innerText().catch(() => '?')).trim()} enabled=${await go.isEnabled().catch(() => '?')}` : 'no Buy button visible';
        const err = await f.locator('.err, [role="alert"], .error').allInnerTexts().catch(() => []);
        log(P.tag, '#6040 order button', st, 'err', JSON.stringify(err.map((x) => x.trim()).filter(Boolean)).slice(0, 200), 'page', String(txt).slice(0, 220).replace(/\s+/g, ' '));
      }
      for (const re of clicks) { if (done.has(String(re))) continue; const bt = f.locator('button:visible', { hasText: re }).first(); if (await bt.count().catch(() => 0) && await bt.isEnabled().catch(() => false)) { await bt.click().catch(() => {}); done.add(String(re)); log(P.tag, 'CLICKED', re); } }
      if (LOADONLY && Date.now() - seenPlay > 20000 && !/Reading the round from its nodes/i.test(txt)) { v.ok = true; v.result = `client loaded: ${txt.slice(0, 160)}`; v.shot = await shot(pg, OUT, 'loaded'); break; }
      if (overAt(txt) >= 0) { const i = overAt(txt); v.ok = true; v.result = txt.slice(Math.max(0, i - 120), i + 200); v.shot = await shot(pg, OUT, 'result'); break; }
    }
  }
}
/** kanban #7010: what the game's page asks of its files waits until LATE_S after its round's start; every page and frame is read for the word that the start is over. */
async function holdFiles(A) {
  const starts = new Map(), startOf = (id) => { if (!starts.has(id)) starts.set(id, roundsFrom(ROUNDS_URLS).then(({ d }) => { const r = d.rounds.find((x) => x.id === id); return r ? Date.parse(r.startTime) : null; }, () => null)); return starts.get(id); };
  await A.ctx.route(/\/asset\/[0-9a-f]{64}/, async (route) => {
    let at = ''; try { at = route.request().frame().url(); } catch { /* a worker's */ }
    const id = (at.match(/\/play\/([0-9a-f]{64})/) || [])[1], start = id ? await startOf(id) : null;
    if (start) { bad7010.at = start; const ms = start + Number(process.env.LATE_S || 25) * 1000 - Date.now(); if (ms > 0) { bad7010.heldMs = Math.max(bad7010.heldMs, ms); await new Promise((r) => setTimeout(r, ms)); } }
    await route.continue().catch(() => {});
  });
  bad7010.reads = setInterval(async () => { for (const pg of A.ctx.pages()) for (const f of pg.frames()) { const w = saysLate(await text(f)); if (w && !bad7010.told) { bad7010.told = w; log('A', 'SAYS HE IS LATE', w); } } }, 1000);
}
/** kanban #7004: the second player taps the tile, lets the page lock his stake, and closes the tab: a walk-away, whose stake the round's winner gets. -> his round */
async function payAndLeave(C, stay = false) {
  payer = C;
  // kanban #7550 (12-24): the second player taps at once, before his welcome sats and the price may be there, as an eager player does
  C.tile = tapper({ page: C.p, name: TILE, tag: 'C', log, priceMs: 0 }); await C.tile.first();
  for (const end = Date.now() + 420000; Date.now() < end;) {
    await C.p.waitForTimeout(1000);
    // kanban #7581: a refused stake leaves a screen with the way back only: as a player, back to the games and tap again
    if (!C.money.locks.length) { const back = C.p.getByRole('button', { name: 'Back to the games' }); if (/Could not start/.test(await text(C.p).catch(() => '')) && await back.isVisible().catch(() => false)) { log('C', 'could not start: back to the games'); await back.click().catch(() => {}); } }
    if (!C.money.locks.length && /\/site\//.test(C.p.url())) await C.tile.step();
    for (const top of C.ctx.pages()) if (await top.locator('#arena-confirm-yes:visible').count().catch(() => 0)) await top.locator('#arena-confirm-yes:visible').click().catch(() => {});
    const at = C.ctx.pages().flatMap((pg) => pg.frames()).map((f) => (f.url().match(/\/play\/([0-9a-f]{64})/) || [])[1]).find(Boolean);
    if (at && C.money.locks.length) { await C.p.waitForTimeout(8000); if (stay) return at; C.money.stop(); await C.ctx.close(); log('C', 'paid into round', at.slice(0, 8), 'and left'); return at; }
  }
  await shot(C.p, OUT, 'C-never-paid').catch(() => {}); log('C', 'never paid into a round'); C.money.stop(); await C.ctx.close(); return null;
}
/** kanban #7004: the driven run at every seat, the score, the player's words, and whether anybody still wins. */
async function judgeSteer(A, lostIn) {
  const got = played.got || {}, held = got.entry ? await seatsInputs(verdict.playRound, got.entry) : [];
  clearInterval(played.hears);
  // the lobby's line about the round comes with the money: while that is on its way its absence is no fault yet
  const bad = steerProblems({ steer: played.steer, got, held, says: played.says }).filter((x) => !(verdict.pending && /told the player nothing/.test(x))), run = { round: verdict.playRound, won: won({ got }), score: got.score ?? null, end: played.steer && played.steer.end, loser: !!lostIn && lostIn === verdict.playRound };
  verdict.steer = { ...run, says: played.says, seats: held.map((h) => `${h.seat} gas ${h.gas}/${h.ticks} samples ${h.samples.length}`), problems: bad };
  // a truck the kit never drove says nothing about the game: named first, and kept out of the runs without a win
  const kit = /^KIT RED/.test((played.steer && played.steer.why) || '');
  if (process.env.STEERLOG && !kit) {
    let h = []; try { h = JSON.parse(readFileSync(process.env.STEERLOG, 'utf8')); } catch { /* the first run */ }
    h.push({ at: Date.now(), ...run }); writeFileSync(process.env.STEERLOG, JSON.stringify(h.slice(-200))); const none = noWinWhy(h); if (none) bad.push(none);
  }
  log('STEER', run.won ? 'WON' : 'not won', JSON.stringify(verdict.steer));
  // the money's own verdict stays first; money still on its way stays pending, unless the run itself was wrong
  if (bad.length) { if (verdict.pending) bad.push(`and the money is not in yet: ${verdict.why}`); verdict.ok = false; verdict.pending = false; verdict.step = kit ? 'kit' : 'steer'; verdict.why = [kit ? played.steer.why : null, verdict.money && verdict.money.state === 'RED' ? verdict.money.why : null, ...bad.filter((x) => !kit || x !== played.steer.why)].filter(Boolean).join('; '); }
}
try {
  if (PLAYERB) {
    verdict.step = 'wait for a fresh window';
    const { d } = await roundsFrom(ROUNDS_URLS); const now = Number(d.nowMs) || Date.now();
    const open = d.rounds.filter((r) => r.game && r.game.name === NAME && r.free === FREE && r.entryOpen && Number(r.entryCloseMs) > now).sort((x, y) => Number(x.entryCloseMs) - Number(y.entryCloseMs));
    const left = open.length ? Number(open[0].entryCloseMs) - now : Infinity, need = Number(process.env.MINLEFT || 60000) + 180000;
    if (left < need) { log('current window closes in', Math.round(left / 1000), 's < ', need / 1000, 's: waiting for the next one'); await new Promise((r) => setTimeout(r, left + 20000)); }
  }
  verdict.step = 'login and new wallet';
  const pendingB = PLAYERB ? player(b, 'B', process.env.SEATB || 'seat5,seat7,seat1', OUT).then(async (B) => { if (!FREE) watchMoney(B); await B.p.waitForTimeout(15000); B.tile = tapper({ page: B.p, name: TILE, tag: 'B', log }); await B.tile.first().catch(async (e) => { log('B', 'NO TILE at', B.p.url().slice(0, 120), (await text(B.p).catch(() => 'no text')).slice(0, 900)); await shot(B.p, OUT, 'B-no-tile').catch(() => {}); throw e; }); await B.p.waitForTimeout(10000); return B; }) : Promise.resolve(null);
  pendingB.catch(() => {});   // answered where it is awaited: a B that fails first must not end the process before A's error is said
  // kanban #7581: with C_FIRST=1 the second player signs in and is ready before the first one begins, so that a thin line carries one sign-in at a time
  const second_ = () => player(b, 'C', process.env.SEATB || 'seat5,seat7,seat1', OUT).then((P) => { watchMoney(P); return P; });
  const early = LOSER && process.env.C_FIRST === '1' ? await second_() : null;
  const A = await player(b, 'A', process.env.SEATA || 'seat2,seat4,seat7', OUT); firstPlayer = A;
  const C = early || (LOSER ? await second_() : null);   // kanban #7004
  // kanban #7581: with WARM_DIR the game's files are there before the tap (warm.mjs)
  if (process.env.WARM_DIR) for (const [tag, P] of [['A', A], ['C', C]]) if (P) warmed[tag] = await warmRoute(P.ctx, process.env.WARM_DIR);
  if (CASE === 'late') await holdFiles(A);
  if (!FREE) watchMoney(A);   // kanban #6079: the wallet before the stake, after it and after the settlement
  if (PLAYED) {   // kanban #5947
    A.ctx.pages().forEach(watchHosted); A.ctx.on('page', watchHosted);
    for (let i = 0; i < 3 && !(played.webgl && played.webgl.webgl2); i++) { const wp = await A.ctx.newPage(); await wp.goto('about:blank').catch(() => {}); played.webgl = await webglOf(wp); await wp.close().catch(() => {}); }
    log('WEBGL', JSON.stringify(played.webgl), 'flags', WEBGL_ARGS.join(' '));
    if (!played.webgl.webgl2) { verdict.step = 'browser'; verdict.why = `the test browser has no WebGL 2 (flags: ${WEBGL_ARGS.join(' ') || 'none'}): the game cannot be played here - a harness fault, not the game's`; throw Object.assign(new Error(verdict.why), { said: true }); }
  }
  await A.p.waitForTimeout(15000);
  verdict.step = 'game tile';
  // kanban #7581: every run's record says what speed cap its pages ran under
  verdict.cap = BW_CAP > 0 ? `${BW_CAP / 1000} KB/s down` : 'none'; log('CAP', 'speed cap of the pages:', verdict.cap);
  // kanban #7581: with TAP_BEFORE_S the first tap is made that long before a start (a first opening of the game takes about a minute)
  const before = Number(process.env.TAP_BEFORE_S || 0) * 1000;
  if (before) {
    const { d } = await roundsFrom(ROUNDS_URLS), skew = Number(d.nowMs) - Date.now();
    const start = d.rounds.filter((r) => r.game && r.game.name === NAME && r.free === FREE).map((r) => Date.parse(r.startTime) - skew).filter((t) => t - Date.now() >= before).sort((a, b) => a - b)[0];
    if (start) { log('the tap waits for', before / 1000, 's before the start at', new Date(start).toISOString().slice(11, 19)); await A.p.waitForTimeout(start - Date.now() - before); }
  }
  A.tile = tapper({ page: A.p, name: TILE, tag: 'A', log, timeout: 240000 }); await A.tile.first();   // owner 12-21: longer limits await A.p.waitForTimeout(10000);
  // the lobby's line about the money stands for a minute only: listened to all the time, the last one is kept
  if (STEER) played.hears = setInterval(async () => { for (const pg of A.ctx.pages()) { const w = saysOf(await text(pg)); if (w && (played.over || played.back)) played.says = w; }
    for (const pg of (STEERB && payer ? payer.ctx.pages() : [])) { const w = saysOf(await text(pg)); if (w && (played.over || played.back)) payer.says = w; } }, 2000);
  // kanban #7007: with STEERB=1 the second player drives too (second.mjs); he stays a walk-away when the machine cannot hold both games
  const gaveUp = (e) => { log('C', 'gave up:', String(e.message || e).slice(0, 200)); return null; };
  const second = C && STEERB ? payAndLeave(C, true).then(async (at) => {
    if (!at) return null;
    log('C', 'in round', at.slice(0, 8));
    const got = await driveSecond({ ctx: C.ctx, aFrame: () => aFrame, log, onNoCore: alarm('C', at), way: process.env.SECOND_WRECK === '1' ? WAY_LOSE : WAY_B,
      ...(process.env.SECOND_WRECK === '1' ? { minFps: 20 } : {}) });   // one who loses by plan needs no smooth picture to do it
    if (!got.drove) { C.money.stop(); await C.ctx.close(); log('C', 'leaves:', got.why); }
    return { round: at, ...got };
  }).catch(gaveUp) : null;
  const lost = second ? second.then((x) => (x && !x.drove ? x.round : null)) : C ? payAndLeave(C).catch(gaveUp) : null;
  let secondOver = !second; if (second) second.then(() => { secondOver = true; });
  if (turnHeld) setInterval(() => { if (played.steer && secondOver) turnBack(); }, 2000).unref();
  verdict.step = 'pick a seated round';
  const r = await pickRound(Number(process.env.MINLEFT || 60000)); const rid = r.id.slice(0, 8);
  verdict.round = r.id;
  log('ROUND', r.id, 'start', r.startTime, 'end', r.endTime, 'free', r.free);
  // kanban #5112 (2026-12-18): Up or Down fills only against a counter-order (clearBatch: Up limit + Down limit >= the price scale); since v32
  // the client goes back to the lobby at the window's end, so A's result is the lobby's line ('You won' / 'You lost this round'), which a
  // filled order alone gets - an unfilled one says 'No payout this round: your 100 sat order came back in full'. B takes the other side.
  const B = await pendingB; A.tag = 'A'; if (B) B.tag = 'B';
  const vB = { ok: false, step: 'join', why: null, round: null };
  const gate = B ? { n: 2, ready: new Set(), open: false, t0: Date.now() } : null;
  await Promise.all([drive(A, CLICKS, verdict, () => false, gate), B ? drive(B, CLICKSB, vB, () => verdict.ok, gate).catch((e) => log('B', 'gave up:', String(e.message || e).slice(0, 200))) : null]);
  if (B) log('B', 'verdict', JSON.stringify(vB), 'same round as A:', !!vB.playRound && vB.playRound === verdict.playRound);
  // kanban #6079 (#6075): "You won" is read by the losing player of a market too - green is a FINAL round and the right money in every wallet
  // kanban #7581: a driven run that failed after its stake was locked still has its wallets read: the money is what a fault like that costs
  const was = verdict.ok ? null : verdict.why;
  if ((verdict.ok || (STEER && A.money && A.money.locks.length)) && !FREE && !LOADONLY) {
    const got = played.got || {}, ps = PLAYED ? [{ tag: 'A', P: A, round: verdict.playRound, entry: got.entry, outcome: got.outcome, score: got.score ?? null, final: got.final }]
      : [{ tag: 'A', P: A, round: verdict.playRound, side: 'Up' }, ...(B ? [{ tag: 'B', P: B, round: vB.playRound, side: 'Down' }] : [])];
    let lostIn = STEER ? await lost : null;
    const two = second ? await second : null;
    // kanban #7581: a second player whose truck never moved did not drive: a walk-away for the money, his loss said in the run
    if (two && two.drove && !(two.steer && two.steer.moved)) { log('C', 'NEVER DROVE', String(two.steer && two.steer.why).slice(0, 200)); lostIn = two.round; verdict.steerB = { round: two.round, fps: two.fps, neverDrove: true, why: two.steer && two.steer.why }; }
    else if (two && two.drove) {   // his result as the seats signed it, read in his lobby, and his money beside the first player's
      let g = null;
      for (const end = Date.now() + 360000; Date.now() < end; await new Promise((r) => setTimeout(r, 10000))) {
        const lobby = C.ctx.pages().flatMap((pg) => pg.frames()).find((f) => /\/site\//.test(f.url()) && !/\/play\//.test(f.url()));
        g = lobby ? await signedResultOf(lobby, two.round) : null; if (g && g.ok && g.final) break;
      }
      if (two.steer && two.steer.byPlan) { verdict.byPlan = 'the second player lost by plan (he wrecked on purpose)'; verdict.result = `${verdict.result || ''} · ${verdict.byPlan}`; log('C', 'LOST BY PLAN:', verdict.byPlan); }
      verdict.steerB = { ...(verdict.byPlan ? { lostByPlan: true } : {}), round: two.round, fps: two.fps, end: two.steer && two.steer.end, why: two.steer && two.steer.why, outcome: g && g.outcome, score: g && g.score, final: g && g.final };
      log('C', 'RESULT', JSON.stringify(verdict.steerB));
      ps.push({ tag: 'C', P: C, round: two.round, entry: g && g.entry, outcome: g && g.outcome, score: (g && g.score) ?? null, final: g && g.final });
    }
    await checkMoney({ verdict, name: PLAYED ? 'nextblock-paid' : 'updown-paid', log, facts: () => ({ game: PLAYED ? 'nextblock' : 'updown', players: ps, minScore: MIN_SCORE, ...(lostIn && lostIn === verdict.playRound ? { walkAway: true } : {}), sharesMsat: Number(process.env.LIMITSH || 165) * 1000 }) });
    if (!verdict.ok) verdict.shot = await shot(A.p, OUT, 'money');
    // kanban #7007: the lobby's sentence about the round may come after the money shows: listened to for two minutes more, and a picture then
    if (STEER) {
      for (const end = Date.now() + 120000; Date.now() < end && !(played.says && (!(two && two.drove) || (payer && payer.says))); ) await new Promise((r) => setTimeout(r, 2000));
      await shot(A.p, OUT, 'after-money').catch(() => {}); if (two && two.drove) await shot(C.p, OUT, 'after-money-C').catch(() => {});
    }
    if (STEER) await judgeSteer(A, lostIn);
    if (was) { verdict.ok = false; verdict.pending = false; verdict.why = [was, verdict.why].filter((x, i, all) => x && all.indexOf(x) === i).join('; '); }
  } else if (!verdict.ok) {
    if (PLAYED) { verdict.played = { ...played, gotLine: undefined }; verdict.why = verdict.why || (!verdict.seenPlay ? 'the play page never opened' : !played.unity ? 'the Unity build never loaded in the play page' : !played.playing ? 'the hosted client never said "playing" (no session with the seats)' : !played.over ? `the run did not end in time (ticks ${played.ticks})` : `the run ended (${played.over}, ${played.ticks} ticks) but no final signed result for this entry in time: ${JSON.stringify(played.got)}`); }
    verdict.why = verdict.why || (verdict.seenPlay ? (LOADONLY ? 'the hosted client did not read the round in time ("Reading the round from its nodes")' : 'no signed result in time') : 'the play page never opened');
    for (const pg of A.ctx.pages()) verdict.shot = await shot(pg, OUT, 'timeout');
  }
} catch (e) {
  if (!e.said) verdict.why = `${verdict.step}: ${String(e.message || e).slice(0, 300)}`;
  log('STOPPED', String(verdict.why).slice(0, 500));
} finally {
  if (CASE) {   // kanban #7010: the case's own verdict; the run's money and result stay beside it
    clearInterval(bad7010.reads); const bad = CASE === 'late' ? lateProblems({ heldMs: bad7010.heldMs, drove: played.ticks, outcome: played.got && played.got.outcome, told: bad7010.told }) : cutProblems({ steer: played.steer, cuts: line.cuts, got: played.got });
    verdict.case = { name: CASE, ok: !bad.length, problems: bad, told: bad7010.told, heldMs: bad7010.heldMs, cuts: line ? line.cuts : undefined, run: { ok: verdict.ok, why: verdict.why } };
    verdict.ok = !bad.length; verdict.why = bad.join('; ') || null; verdict.step = `case ${CASE}`; log('CASE', JSON.stringify(verdict.case));
  }
  await b.close().catch(() => {}); if (line) await line.close();
}
turnBack();
quiet(QUEUE, false);
for (const [tag, w] of Object.entries(warmed)) log(tag, 'WARM', `${w.n} game files served from the copy, ${(w.bytes / 1e6).toFixed(1)} MB`);
for (const l of feedLines()) log('FEED', l);
const taps = [firstPlayer && firstPlayer.tile ? `A ${firstPlayer.tile.taps}` : null, payer && payer.tile ? `C ${payer.tile.taps}` : null].filter(Boolean);
if (taps.length) { verdict.taps = taps.join(', '); verdict.result = `${verdict.result || ''} · taps ${verdict.taps}`; log('TAPS', verdict.taps); }
const stakes = [firstPlayer && firstPlayer.money ? `A ${firstPlayer.money.locks.length}` : null, payer && payer.money ? `C ${payer.money.locks.length}` : null].filter(Boolean);
if (stakes.length) { verdict.stakes = stakes.join(', '); log('STAKES', verdict.stakes); }
if (STEERB && payer) { verdict.saysB = payer.says || null; log('C', 'SAYS', payer.says || '(no sentence about the round was read)'); }
try { verdict.bytes = netSummary(); log('BYTES', JSON.stringify(verdict.bytes)); } catch { /* not counted */ }
delete verdict.played?.hears;
console.log(`#5112 STEP ${JSON.stringify(verdict)}`);
process.exit(verdict.ok ? 0 : 1);
