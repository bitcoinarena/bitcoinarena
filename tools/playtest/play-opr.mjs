// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ORANGE PILL RUN REALLY PLAYED (kanban #7007): the step was green when the client had read its round, with no key pressed. Now: login, a new wallet,
// the tile, the run played with the space bar to its end, a score above the round's least one, at least 5 of 7 seats holding it alike. The day's result is
// signed after the day ends, so the step ends PENDING and a later tick reads the signature off the seats' final day boards (judge.mjs dayVerdict).
// Last line: #5112 STEP {..., "facts": { entered, played: { ticks, score, outcome }, minScore, heldBy, signed }, "pendingDay"}; exit 1 (pending or red).
import { launch, player, log, text, shot, netSummary } from './lib.mjs';
import { SEATS } from './money-read.mjs';

const OUT = process.env.OUT, TILE = 'Orange Pill Run';
const verdict = { ok: false, step: 'start', why: null, round: null, result: null, shot: null };
const b = await launch();
try {
  verdict.step = 'login and new wallet';
  const A = await player(b, 'A', process.env.SEATA || 'seat2,seat4,seat7', OUT), p = A.p;
  await p.waitForTimeout(15000);
  verdict.step = 'game tile';
  const tile = p.locator('button.tile', { hasText: TILE }).first(); await tile.waitFor({ timeout: 120000 });
  let f = null;
  for (let i = 0; i < 2 && !f; i++) {
    await tile.click({ timeout: 90000 }).catch((e) => log('A', 'tile not clicked', String(e.message).slice(0, 120)));
    for (const end = Date.now() + 90000; Date.now() < end && !f;) { f = p.frames().find((x) => /\/play\/[0-9a-f]{64}/.test(x.url())) || null; if (!f) await p.waitForTimeout(200); }
  }
  if (!f) throw new Error('the game did not open from its tile');
  verdict.round = f.url().match(/\/play\/([0-9a-f]{64})/)[1]; log('A', 'PLAYS round', verdict.round.slice(0, 8));
  // the least score of this round, as the lobby lists it: a run at or below it wins nothing
  const minScore = await p.evaluate((rid) => { const r = (window.ARENA_LOBBY_ROWS || []).find((x) => x && x.id === rid), c = r && (r.contract || (r.raw && r.raw.contract)); return c && c.minScore !== undefined ? Number(c.minScore) : null; }, verdict.round).catch(() => null);
  verdict.step = 'play';
  const read = () => f.evaluate(() => { const t = (id) => { const e = document.getElementById(id); return e ? e.innerText.replace(/\s+/g, ' ') : ''; }; const o = window.ARENA_OPR_HOSTED || {}; return { playing: document.body.classList.contains('playing'), held: t('rEntry'), say: t('rSay'), run: o.run || null, local: o.local || null }; }).catch(() => null);
  let s = null;
  for (const end = Date.now() + 180000; Date.now() < end;) { s = await read(); if (s && s.playing) break; await p.waitForTimeout(200); }
  if (!s || !s.playing) throw new Error(`the run did not start: ${(await text(f)).slice(0, 200)}`);
  log('A', 'PLAYING'); await shot(p, OUT, 'running');
  // the keys as the game's own page hears them: a key that never arrives is no play
  await f.evaluate(() => { window.__heard = 0; addEventListener('keydown', (e) => { if (e.code === 'Space') window.__heard++; }, true); });
  let jumps = 0;
  for (const from = Date.now(); Date.now() - from < 240000;) {   // as a player would: the space bar down 90 to 260 ms, then on the ground for a moment
    await p.keyboard.down('Space'); await p.waitForTimeout(90 + Math.random() * 170); await p.keyboard.up('Space'); jumps++;
    await p.waitForTimeout(350 + Math.random() * 550); s = await read(); if (s && !s.playing && s.held) break;
  }
  for (const end = Date.now() + 180000; Date.now() < end && !(s && /\(\d+ agree\)/.test(s.say));) { await p.waitForTimeout(1000); s = await read(); }
  await p.waitForTimeout(8000); s = (await read()) || s; await shot(p, OUT, 'over');
  if (!s || !s.run || !s.local) throw new Error(`the run did not come to its end (${jumps} jumps)`);
  const keys = await f.evaluate(() => window.__heard || 0).catch(() => 0);
  log('A', 'RUN OVER', 'jumps', jumps, 'keys heard', keys, 'ticks', s.local.steps, 'score', s.local.score, s.local.outcome, '·', s.held, '·', s.say);
  verdict.step = 'seats';
  // the seats asked straight, not through the page: the run with his ticks, end and score
  let alike = 0, dayEndMs = null;
  for (const at of SEATS) {
    const board = await fetch(`${at}/day-board?round=${s.run.round}`, { signal: AbortSignal.timeout(20000) }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    if (!board) continue;
    if (!dayEndMs && board.day && Date.parse(board.day.end)) dayEndMs = Date.parse(board.day.end);
    const row = (board.runs || []).find((x) => x && x.entryId === s.run.entry);
    if (row && row.ticks > 0 && Number(row.score) === Number(s.local.score) && row.outcome === s.local.outcome) alike++;
  }
  verdict.facts = { entered: !!s.run.entry, played: { keys, ticks: s.local.steps, score: s.local.score, outcome: s.local.outcome }, minScore: minScore || 0, heldBy: alike, signed: false };
  verdict.result = `score ${s.local.score} ${s.local.outcome}, ${s.local.steps} ticks, held alike by ${alike} seats; least score of the round ${minScore === null ? 'not listed (above 0 asked)' : minScore}`;
  log('A', 'SEATS', verdict.result);
  if (keys < 3) verdict.why = `the space bar did not reach the game (${keys} of ${jumps} presses heard)`;
  else if (!(s.local.steps > 60)) verdict.why = `the run ended at once (${s.local.steps} ticks)`;
  else if (!(Number(s.local.score) > (minScore || 0))) verdict.why = `the score ${s.local.score} is not above the least one (${minScore || 0})`;
  else if (alike < 5) verdict.why = `only ${alike} seats hold the run with his ticks, end and score`;
  else if (!dayEndMs) verdict.why = 'no seat said when the day ends';
  else {
    verdict.pending = true; verdict.why = 'played; the day\'s result is signed after the day ends';
    verdict.pendingDay = { id: `opr-free-${s.run.round.slice(0, 8)}-${s.run.entry.slice(0, 8)}`, name: 'opr-free', round: s.run.round, entry: s.run.entry, score: s.local.score, outcome: s.local.outcome, dayEndMs, sinceMs: Date.now(), facts: { players: [{ round: verdict.round }] }, was: { facts: verdict.facts, result: verdict.result } };
  }
} catch (e) {
  verdict.why = `${verdict.step}: ${String(e.message || e).slice(0, 300)}`;
  try { for (const c of b.contexts()) for (const pg of c.pages()) verdict.shot = await shot(pg, OUT, 'fail'); } catch { /* no shot */ }
} finally { await b.close().catch(() => {}); }
try { verdict.bytes = netSummary(); log('BYTES', JSON.stringify(verdict.bytes)); } catch { /* not counted */ }
console.log(`#5112 STEP ${JSON.stringify(verdict)}`);
process.exit(verdict.ok ? 0 : 1);
