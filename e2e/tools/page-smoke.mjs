// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE PAGE SMOKE BEFORE A PAGE GOES LIVE (kanban #4041; the deploy smoke of the 11-28 roll, kept in the repo): a preview or the live page against the
// live seats in one headless Chrome - a fresh wallet gets its welcome from the faucet, every node game opens with its rounds, the owner page,
// and the Orange Pill Run records a run in today's round.
//
// THE WELCOME, BY ITS OWN SIGNAL (kanban #4041): the UI 767 and 768 smokes said "no faucet credit" while the faucet paid a fresh wallet in 2 s.
// The old smoke opened the three games first - which makes the tab's wallet seed - and only then looked for "Create a new wallet", which was
// no longer there; it clicked nothing, the page never asked the faucet (no row in its book), and the balance it waited for stayed 0. The
// welcome is given only to a wallet made by that button (index.html create: arena.welcome.pending) and is asked as e-cash once the lobby
// names its federation. So the welcome step runs first, in a browser context of its own: it waits for the button and the lobby's
// federation, clicks, and waits for the page's own word - "[faucet] welcome e-cash: Success" (the federation took the note) - and the balance holding the welcome. A fail
// names the step that did not come: no button, the faucet not asked, the faucet's answer, or the e-cash kept and not received.
//
//   BASE=https://<preview>.pages.dev [OUT=dir] [PLAYWRIGHT=<node_modules/playwright-core>] [CHROME=<chrome binary>] [ONLY=welcome] [NOOPR=1]
//   node e2e/tools/page-smoke.mjs        exit 0: SMOKE PASS, 1: SMOKE FAIL n
import { createRequire } from 'node:module';
import fs from 'node:fs';

const req = createRequire(import.meta.url);
const { chromium } = req(process.env.PLAYWRIGHT || 'playwright-core');
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const BASE = String(process.env.BASE || '').replace(/\/+$/, '');
if (!/^https?:\/\//.test(BASE)) { console.error('BASE=<page url> is needed'); process.exit(2); }
const OUT = process.env.OUT || 'page-smoke-shots'; fs.mkdirSync(OUT, { recursive: true });
/** The welcome the faucet gives (arena-client FAUCET_GRANTS.welcome.sats); the page's own number is read when it is there. */
const WELCOME_SATS = Number(process.env.WELCOME_SATS || 3000);
const t0 = Date.now(), at = () => ((Date.now() - t0) / 1000).toFixed(0) + 's';
let fails = 0; const bad = (m) => { fails++; console.log(at(), 'FAIL', m); };

/** The welcome of a fresh wallet: { ok, step, ms, sats, faucet, lines } - `step` names the first one that did not come. */
export async function welcomeStep(browser, { base = BASE, out = OUT, buttonMs = 90000, lobbyMs = 90000, paidMs = 120000 } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const page = await ctx.newPage(); const lines = []; const faucet = [];
  page.on('console', (m) => { const t = m.text(); if (/^\[faucet\]/.test(t)) lines.push(t.slice(0, 200)); });
  page.on('response', async (r) => { if (!/\/api\/faucet\//.test(r.url())) return; let body = ''; try { body = (await r.text()).slice(0, 300); } catch { /* streamed */ }
    faucet.push({ status: r.status(), body: body.replace(/"ecash":"[^"]+"/, '"ecash":"…"') }); });
  const res = { ok: false, step: null, ms: null, sats: null, faucet, lines };
  try {
    await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
    const button = page.getByText('Create a new wallet', { exact: false }).first();
    try { await button.waitFor({ state: 'visible', timeout: buttonMs }); } catch { res.step = 'no "Create a new wallet" on a fresh browser'; return res; }
    // the welcome is asked for the lobby's federation; a click before the lobby names it makes the wallet and asks nothing (index.html welcomeSats)
    try { await page.waitForFunction(() => !!(window.ARENA_LEDGER_LOBBY && window.ARENA_LEDGER_LOBBY.federation), null, { timeout: lobbyMs }); }
    catch { res.step = 'the lobby named no federation'; return res; }
    const want = await page.evaluate((d) => { try { return Number(window.ARENACLIENT.FAUCET_GRANTS.welcome.sats) || d; } catch { return d; } }, WELCOME_SATS);
    await button.click({ timeout: 20000 }); const tc = Date.now();
    for (;;) {
      const s = await page.evaluate(() => ({ sats: window.ARENA_WALLET_BALANCE ? Number(window.ARENA_WALLET_BALANCE.sats) || 0 : 0, asking: !!window.ARENA_WELCOME_ASKING }));
      res.sats = s.sats;
      const received = lines.some((l) => /^\[faucet\] welcome e-cash: (Success|AlreadyReceived)\b/.test(l));
      if (received && s.sats >= want) { res.ok = true; res.ms = Date.now() - tc; break; }
      if (Date.now() - tc > paidMs) {
        res.step = !faucet.length ? 'the page did not ask the faucet'
          : !faucet.some((f) => f.status === 200) ? 'the faucet answered ' + faucet.map((f) => f.status + ' ' + f.body.slice(0, 120)).join(' | ')
            : !lines.some((l) => /welcome e-cash kept/.test(l)) ? 'the faucet answered but no e-cash was kept'
              : !received ? 'the welcome e-cash was kept and not received' : `the balance holds ${s.sats} sats, not the ${want} of the welcome`;
        break;
      }
      await page.waitForTimeout(1000);
    }
    return res;
  } finally { try { await page.screenshot({ path: `${out}/welcome.png` }); } catch { /* closed */ } await ctx.close(); }
}

async function main() {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const w = await welcomeStep(browser);
    console.log(at(), 'welcome', JSON.stringify({ ok: w.ok, step: w.step, ms: w.ms, sats: w.sats, faucet: w.faucet.map((f) => f.status), lines: w.lines.slice(-3) }));
    if (!w.ok) bad('welcome: ' + w.step); else console.log(at(), `welcome received in ${(w.ms / 1000).toFixed(1)} s, balance ${w.sats} sats`);
    if (process.env.ONLY === 'welcome') return;
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
    const page = await ctx.newPage(); const errs = [];
    page.on('pageerror', (e) => errs.push(String(e).slice(0, 160)));
    await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
    const ui = await page.evaluate(() => (document.getElementById('boot-build') || {}).textContent);
    console.log(at(), 'root', ui, 'arena-client', await page.evaluate(async () => { const b = await (await fetch('/arena-client.js')).arrayBuffer(); const h = await crypto.subtle.digest('SHA-256', b); return [...new Uint8Array(h)].slice(0, 4).map((x) => x.toString(16).padStart(2, '0')).join(''); }));
    for (const g of ['nextblock', 'rock-paper-scissors', 'btc-updown-15m']) {
      await page.goto(BASE + '/?game=' + g, { waitUntil: 'domcontentloaded' });
      let s = null;
      for (let i = 0; i < 40; i++) { await page.waitForTimeout(3000);
        s = await page.evaluate(() => ({ game: window.ARENA_GAME ? (window.ARENA_GAME.id || window.ARENA_GAME.gameId || 'set') : null, ids: (window.ARENA_GAME_IDS || []).map((x) => String(x).slice(0, 8)),
          rows: (window.ARENA_LOBBY_ROWS || []).length, broken: /cannot be loaded/.test(document.body.innerText), frame: !!document.getElementById('arena-client'), unity: !!window.ARENA_UNITY || !!document.querySelector('canvas#unity-canvas, #unity-container canvas') }));
        if (s.broken || (s.rows > 0 && (s.frame || s.unity) && (s.game || s.unity))) break; }
      console.log(at(), g, JSON.stringify({ ...s, ids: s.ids.length }));
      await page.screenshot({ path: `${OUT}/${g}.png` });
      if (s.broken || !(s.frame || s.unity)) bad(g + ' did not open'); else if (!s.rows) bad(g + ' lists no round');
    }
    { const o = await ctx.newPage(); const oe = []; o.on('pageerror', (e) => oe.push(String(e).slice(0, 120))); await o.goto(BASE + '/owner/', { waitUntil: 'domcontentloaded' }); await o.waitForTimeout(8000);
      const has = await o.evaluate(async () => (await (await fetch(location.href, { cache: 'no-store' })).text()).includes('Check my node'));
      console.log(at(), 'owner page has Check my node:', has, 'errors', oe.length, JSON.stringify(oe.slice(0, 3))); await o.screenshot({ path: `${OUT}/owner.png` });
      if (!has) bad('owner page lacks Check my node'); await o.close(); }
    console.log(at(), 'page errors', errs.length, JSON.stringify(errs.slice(0, 5)));
    if (process.env.NOOPR) return;
    // Orange Pill Run: a run in today's round
    const p2 = await ctx.newPage(); await p2.goto(BASE + '/?game=orange-pill-run', { waitUntil: 'domcontentloaded' });
    await p2.waitForSelector('#arena-client', { timeout: 60000 }); const f = await (await p2.$('#arena-client')).contentFrame();
    await f.waitForSelector('#startBtn', { timeout: 60000 }); console.log(at(), 'OPR loaded');
    const st = async () => p2.evaluate(() => { const o = window.ARENA_OPR, fw = document.getElementById('arena-client').contentWindow; return { bal: o && o.balance(), button: fw.OPR && fw.OPR.intro && fw.OPR.intro.button }; });
    let s2; for (let i = 0; i < 40; i++) { s2 = await st(); if (s2.button && !s2.button.disabled) break; await p2.waitForTimeout(3000); }
    console.log(at(), 'OPR', JSON.stringify(s2));
    if (!s2.button || s2.button.disabled) { bad('OPR play button disabled'); return; }
    await f.click('#startBtn'); await f.waitForFunction(() => window.OPR.state().running, null, { timeout: 30000 }); console.log(at(), 'OPR run started');
    for (let i = 0; i < 400; i++) { const r = await f.evaluate(() => window.OPR.state()); if (!r.running) break;
      await p2.keyboard.down('Space'); await p2.waitForTimeout(120 + (i * 37) % 160); await p2.keyboard.up('Space'); await p2.waitForTimeout(250 + (i * 53) % 400); }
    let r; for (let i = 0; i < 40; i++) { r = await f.evaluate(() => window.OPR.result); if (r && (r.entryKind === 'paid' || r.entryKind === 'not-paid' || r.entryKind === 'free') && !r.sending) break; await p2.waitForTimeout(3000); }
    console.log(at(), 'OPR result', JSON.stringify(r).slice(0, 400)); await p2.screenshot({ path: `${OUT}/opr-result.png` });
    if (!r || r.sending) bad('OPR run not recorded');
  } finally { await browser.close(); console.log(at(), fails ? `SMOKE FAIL ${fails}` : 'SMOKE PASS'); }
}
if (import.meta.url === `file://${process.argv[1]}`) main().then(() => process.exit(fails ? 1 : 0), (e) => { console.log(at(), 'SMOKE FAIL', e && e.stack || e); process.exit(1); });
