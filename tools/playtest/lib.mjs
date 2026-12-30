// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE DAILY PLAY TEST'S HELPERS (kanban #5112, from the #4892 playtest scripts): the login page as a player sees it (arena-verify login.html), a
// fresh wallet on a chosen seat, screenshots. Headless Chrome through playwright-core (PLAYWRIGHT_CORE: the path of its
// index.mjs, default the installed package). On a test machine only, never on the host the seats run on. Without it only the pure helpers work.
const { chromium } = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core').catch((e) => ({ chromium: { launch: () => { throw new Error(`playwright-core not found (set PLAYWRIGHT_CORE): ${e.message}`); } } }));
import { randomBytes } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';
import { decodeEntryContract, entryId } from '../../packages/arena-protocol/src/contracts.js';
import { writeFileSync as keepFile } from 'node:fs';
export const t0 = Date.now();
export const log = (...a) => console.log('#5112', new Date().toISOString().slice(11, 19) + 'Z', ((Date.now() - t0) / 1000).toFixed(0) + 's', ...a);
// kanban #5947: headless Chrome on the test machine had no WebGL ("Your browser does not support WebGL"), so Next Block's Unity build never
// loaded and the check passed on "client loaded". The flags the devnet runner uses (#5410) give it WebGL 2; CHROME_WEBGL_ARGS= (empty) takes them off.
export const WEBGL_ARGS = (process.env.CHROME_WEBGL_ARGS ?? '--use-angle=metal --ignore-gpu-blocklist').split(' ').filter(Boolean);
// 12-19: a test machine may reach some seat fronts over a private network; Chrome then asks for the local-network permission and a
// headless run is denied ("Permission was denied for this request to access the `local` address space") - players on the public net are not asked.
export const LNA_ARGS = (process.env.CHROME_LNA_ARGS ?? '--disable-features=LocalNetworkAccessChecks').split(' ').filter(Boolean);
export const launch = () => chromium.launch({ channel: 'chrome', headless: true, args: [...WEBGL_ARGS, ...LNA_ARGS, ...(process.env.CHROME_ARGS || '').split(' ').filter(Boolean)] });
/** kanban #5947: what WebGL this browser gives a page: { webgl2, renderer } */
export const webglOf = (p) => p.evaluate(() => { const g = document.createElement('canvas').getContext('webgl2'); if (!g) return { webgl2: false, renderer: null }; const d = g.getExtension('WEBGL_debug_renderer_info'); return { webgl2: true, renderer: String(d ? g.getParameter(d.UNMASKED_RENDERER_WEBGL) : g.getParameter(g.RENDERER)).slice(0, 120) }; }).catch((e) => ({ webgl2: false, renderer: null, why: String(e.message || e).slice(0, 120) }));
export const text = (p) => p.evaluate(() => document.body.innerText.replace(/\s+/g, ' ')).catch(() => '');
export const until = async (p, fn, ms, arg) => { for (const end = Date.now() + ms; Date.now() < end;) { if (await p.evaluate(fn, arg).catch(() => false)) return true; await p.waitForTimeout(500); } return false; };
export const untilText = async (p, re, ms) => { for (const end = Date.now() + ms; Date.now() < end;) { const t = await text(p); if (re.test(t)) return t; await p.waitForTimeout(1000); } return null; };
let shotN = 0;
export const shot = async (p, OUT, name) => { const f = `${OUT}/${String(++shotN).padStart(2, '0')}-${name}.png`; await p.screenshot({ path: f, fullPage: true }).catch(() => {}); log('SHOT', f); return f; };
export const ctrls = (p) => p.evaluate(() => [...document.querySelectorAll('button,a,input,select,[role=button]')].filter((e) => e.offsetParent).map((e) => `${e.tagName}#${e.id}.${String(e.className).slice(0, 30)}|${(e.innerText || e.value || e.placeholder || e.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ').slice(0, 50)}`).slice(0, 80)).catch(() => []);
let lastSeat = null;
// kanban #7007 #6975: every entry a test player posts, its public player key and entry id, kept in one file, so that the explorer can leave the
// test players out. Read off the page's own POST /entry: public values, nothing of the wallet
const botsSeen = new Set();
export function noteEntry(tag, body, file = process.env.PLAYTEST_BOTS || `${process.env.PLAYTEST_DIR || '.'}/bot-keys.jsonl`) {
  let e = null; try { e = decodeEntryContract(new Uint8Array(body)); } catch { return null; }
  const hex = (u) => Buffer.from(u).toString('hex'), line = { at: new Date().toISOString(), step: process.env.OUT ? process.env.OUT.split('/').pop() : null, tag, round: hex(e.roundId), player: hex(e.playerPubkey), entry: hex(entryId(e)) };
  if (botsSeen.has(line.entry)) return null;
  botsSeen.add(line.entry); try { appendFileSync(file, `${JSON.stringify(line)}\n`); } catch { return null; }
  return line;
}
// kanban #7007: what this browser sends to each node over its sockets and the last answer, so that a node holding half a run shows which side
// stopped. Frames are counted; of what is sent only a text frame's first word is kept (the rest can be a signature).
const feed = new Map();
function watchFeed(ctx, tag) {
  const clock = () => new Date().toISOString().slice(11, 19) + 'Z';
  const hook = (pg) => pg.on('websocket', (ws) => {
    let key; try { const u = new URL(ws.url()); key = `${tag} ${u.host.split('.')[0]}${u.pathname.replace(/[0-9a-f]{16,}/g, ':id')}`; } catch { return; }
    const r = feed.get(key) || { socks: 0, closed: 0, bin: 0, bytes: 0, words: {}, got: 0, sentAt: '-', gotAt: '-', last: '' }; feed.set(key, r); r.socks++;
    ws.on('framesent', (f) => { r.sentAt = clock(); if (typeof f.payload === 'string') { const w = f.payload.split(' ')[0].slice(0, 16); r.words[w] = (r.words[w] || 0) + 1; } else { r.bin++; r.bytes += f.payload.length; } });
    ws.on('framereceived', (f) => { r.got++; r.gotAt = clock(); if (typeof f.payload === 'string') r.last = f.payload.replace(/[0-9a-f]{32,}/g, ':hex').slice(0, 80); });
    ws.on('close', () => { r.closed++; });
  });
  ctx.pages().forEach(hook); ctx.on('page', hook);
}
export const feedLines = () => [...feed].filter(([k]) => !/guardian/.test(k)).map(([k, r]) => `${k}: sockets ${r.socks} closed ${r.closed}, sent ${r.bin} binary (${Math.round(r.bytes / 1024)} KB)${Object.entries(r.words).map(([w, n]) => ` ${w} x${n}`).join('')} last ${r.sentAt}, answers ${r.got} last ${r.gotAt} "${r.last}"`);

// kanban #7007: every ask for the wallet backup servers, with its answer and time - "0 sync servers" alone does not say which of them failed
function watchSync(ctx, tag) {
  const at = (r) => { try { const u = new URL(r.url()); return /^\/(.*\/)?sync(-servers|\/record)$/.test(u.pathname) ? `${u.host.split('.')[0]}${u.pathname}` : null; } catch { return null; } };
  ctx.on('requestfinished', async (r) => { const k = at(r); if (!k) return; const res = await r.response().catch(() => null); log(tag, 'SYNC', k, res ? res.status() : '-', `${Math.round(r.timing().responseEnd)}ms`); });
  ctx.on('requestfailed', (r) => { const k = at(r); if (k) log(tag, 'SYNC', k, 'failed', String((r.failure() || {}).errorText).slice(0, 60)); });
}
const watchEntries = (ctx, tag) => ctx.on('request', (r) => { try { if (r.method() === 'POST' && new URL(r.url()).pathname === '/entry') noteEntry(tag, r.postDataBuffer()); } catch { /* not ours to judge */ } });

// kanban #7007: a seat takes 20 new wallets a day from one address and every test shares it: each new one is written down, and the day's count said
function countWallet(seat, tag) {
  const file = `${process.env.PLAYTEST_DIR || '.'}/wallets-made.log`, day = new Date().toISOString().slice(0, 10);
  try {
    appendFileSync(file, `${new Date().toISOString()} ${seat} ${process.env.OUT ? process.env.OUT.split('/').pop() : '-'} ${tag}\n`);
    log(tag, 'new wallets today at', seat, String(readFileSync(file, 'utf8').split('\n').filter((l) => l.startsWith(day) && l.split(' ')[1] === seat).length), 'of 20 (this kit only)');
  } catch { /* counted by the next */ }
}
// a returning player waits for his wallet to be restored before he does anything; how long it took is a measurement of its own
async function restored(p, tag, ms = 600000) {
  const t0 = Date.now(), ok = await p.waitForFunction(() => !!window.ARENA_WALLET_BALANCE && !window.ARENA_WALLET_BALANCE.last, null, { timeout: ms, polling: 2000 }).then(() => true, () => false);
  log(tag, ok ? 'wallet restored in' : 'wallet NOT restored after', `${Math.round((Date.now() - t0) / 1000)} s`);
}

// kanban #7007, play test 3 (12-24): from the tap on the tile to the open game, with a picture of the loading bar, and which version's round opened
const OPEN = {
  'rps-paid': () => [...document.querySelectorAll('button')].some((x) => /Rock/.test(x.textContent) && !x.disabled),
  'rps-reload': () => [...document.querySelectorAll('button')].some((x) => /Rock/.test(x.textContent) && !x.disabled),
  'updown-paid': () => [...document.querySelectorAll('button')].some((x) => /Buy\s*(Up|Down)|▲|▼/.test(x.textContent) && !x.disabled),
  'opr-free': () => /Attempt\s*\d+\s*\/\s*\d+/.test(document.body.innerText),
  'nextblock-paid': () => !!window.unityInstance,
};
async function watchOpen(ctx, tag, OUT) {
  const step = String(process.env.OUT || OUT || '').split('/').pop(), open = OPEN[step];
  if (!open) return;
  await ctx.addInitScript(() => { addEventListener('click', (e) => { if (e.target && e.target.closest && e.target.closest('button.tile')) window.__tapAt = window.__tapAt || Date.now(); }, true); });
  let tapAt = null, bars = 0, busy = false, said = '';
  const timer = setInterval(async () => {
    if (busy) return; busy = true;
    try {
      for (const pg of ctx.pages()) {
        if (!tapAt) tapAt = await pg.evaluate(() => window.__tapAt || null).catch(() => null);
        if (!tapAt) continue;
        for (const f of pg.frames().filter((x) => /\/play\/[0-9a-f]{64}/.test(x.url()))) {
          const t = await f.evaluate(() => document.body.innerText.replace(/\s+/g, ' ')).catch(() => '');
          const bar = /\d+\s?%|\bMB\b|Loading/i.exec(t), isOpen = await f.evaluate(open).catch(() => false);
          if (bar && !isOpen && bars < 3 && bar[0] !== said) { said = bar[0]; bars++; log(tag, 'BAR', t.slice(Math.max(0, bar.index - 60), bar.index + 60)); await shot(pg, OUT, `${tag}-bar-${bars}`).catch(() => {}); }
          if (isOpen) {
            clearInterval(timer);
            const rid = /\/play\/([0-9a-f]{64})/.exec(f.url())[1];
            log(tag, 'OPEN', `${((Date.now() - tapAt) / 1000).toFixed(1)} s after the tap, round ${rid.slice(0, 8)}, bar seen ${bars}`);
            await shot(pg, OUT, `${tag}-open`).catch(() => {});
            const d = await fetch('https://seat1.testnet.bitcoinarena.io/rounds', { headers: { 'user-agent': 'curl/8.4' }, signal: AbortSignal.timeout(15000) }).then((r) => r.json()).catch(() => null);
            const g = d && (d.games || []).find((x) => (x.rounds || []).includes(rid));
            log(tag, 'VERSION', g ? `${g.name} ${String(g.id).slice(0, 8)}` : 'round not in the list any more');
            return;
          }
        }
      }
    } finally { busy = false; }
  }, 300);
  timer.unref?.();
}

export async function player(b, tag, seat, OUT) {
  // kanban #6029 (owner 2026-12-21): every run was a new empty browser - all files loaded
  // again, no returning player tested. PLAYTEST_PROFILE=<dir> keeps one profile per player tag (cache, guard, wallet store); unset: a first visit
  const ctx = process.env.PLAYTEST_PROFILE ? await chromium.launchPersistentContext(`${process.env.PLAYTEST_PROFILE}/${tag}`, { channel: 'chrome', headless: true, args: [...WEBGL_ARGS, ...LNA_ARGS], viewport: { width: 390, height: 844 } })
    : await b.newContext({ viewport: { width: 390, height: 844 } });
  // kanban #7557: a preview lays a built page's files over the nodes' own (a module loaded with --import sets this)
  if (globalThis.ROUTE_HOOK) await globalThis.ROUTE_HOOK(ctx);
  watchEntries(ctx, tag);
  watchFeed(ctx, tag);
  watchSync(ctx, tag);
  if (process.env.WATCH_OPEN) await watchOpen(ctx, tag, OUT);
  const p = await ctx.newPage();
  await capPage(p); ctx.on('page', (np) => { capPage(np); });
  ctx.on('page', (np) => { log(tag, 'NEW PAGE', np.url().slice(0, 120)); np.on("console", (m) => { if (/day board|\[hosted\]|refus|error/i.test(m.text())) log(tag, 'popup console', m.text().slice(0, 220)); }); });
  // kanban #4901: the welcome's fate ([faucet]) and the wallet's federation logged too - a paid step that waits for a deposit says why
  // #5112 12-21: a refused wallet backup save showed no node - every refused or failed POST of the login and the lobby is logged (40 at most)
  let posts = 0; p.on("response", (r) => { try { if (r.request().method() === "POST" && r.status() >= 400 && posts++ < 40) { const u = r.url().slice(0, 160), st = r.status(); r.text().then((t) => log(tag, "POSTFAIL", st, u, "::", String(t).slice(0, 300)), () => log(tag, "POSTFAIL", st, u)); } } catch {} }); /* #5112: the refusal text too (12-21 13:22Z two 503s on /exchange with no reason) */
  p.on("requestfailed", (r) => { try { if (r.method() === "POST" && posts++ < 40) log(tag, "POSTFAIL", (r.failure() || {}).errorText || "failed", r.url().slice(0, 160)); } catch {} });
  p.on("console", (m) => { if (/\[hosted\] not asked/.test(m.text())) p.__notAsked = Date.now(); });   // kanban #6035: a stake the page refused (#5118) - the player taps Play again
  p.on("console", (m) => { if (/day board|\[hosted\]|\[faucet\]|refus|census|#4892|forfeit|void|federation for the handover|player wallet not opened|player wallet:|join step|exchange into|stake lock|#5369|#5379|#6019|locked too slowly|TIMED|#5186|sync server/i.test(m.text())) log(tag, "console", m.text().slice(0, /day board/.test(m.text()) ? 900 : 220)); });
  await p.goto('https://arena-verify.github.io/login.html?net=testnet', { waitUntil: 'load' });
  await p.locator('#trust-yes').click({ timeout: 60000 });
  await p.locator('li.pickrow').nth(2).waitFor({ timeout: 120000 }); await p.waitForTimeout(3000);   // kanban #6049: 60 s was too short on the slow link (16:53Z)
  await p.locator('#nodes-more').click({ timeout: 10000 }).catch(() => {}); await p.waitForTimeout(1500);
  const rows = await p.evaluate(() => [...document.querySelectorAll('li.pickrow')].map((li) => [li.textContent.replace(/\s+/g, ' ').trim(), !!li.offsetParent, li.dataset.node || '']));
  let idx = -1; for (const sx of seat.split(',')) { idx = rows.findIndex(([t]) => new RegExp('^[^a-z]*' + sx + '(\\D|\\d+ ms)').test(t) && !/↻/.test(t)); if (idx >= 0) { seat = sx; break; } }
  log(tag, 'pick index', idx, seat, JSON.stringify(rows.map(([t]) => t.slice(0, 24))).slice(0, 500));
  // kanban #5112: a named seat updating (a roll) or not listed: the first seat the page shows ready (✓), another than the last player's
  if (idx < 0) { idx = rows.findIndex(([t, vis]) => /^✓/.test(t) && !/Updating/.test(t) && !(lastSeat && new RegExp('^✓' + lastSeat + '(\\D|\\d+ ms)').test(t))); if (idx >= 0) { seat = (rows[idx][0].match(/m?seat\d/) || ['?'])[0]; log(tag, 'named seats not ready, took', seat); } }
  if (idx < 0) throw new Error('no seat ready in the login page list: ' + rows.map(([t]) => t.slice(0, 18)).join(' / '));
  lastSeat = seat;
  // kanban #6049: the list re-sorts as pings land (arrange()), so the row is clicked by its node, not by its index; the census check can take 28 s on the slow link
  await (rows[idx][2] ? p.locator(`li.pickrow[data-node="${rows[idx][2]}"] button.use`) : p.locator('li.pickrow').nth(idx).locator('button.use')).click({ timeout: 60000 });
  // kanban #4901: the screen shown instead of the sign-in, kept (the 19:02Z failure left no screenshot)
  if (process.env['WORDS_' + tag] || process.env.WORDS) {   // kanban #5121b: no new wallet (the address's sync limit is used up today) - open with recovery words
    await p.locator('#choose-create').waitFor({ timeout: 60000 }).catch(async () => { await shot(p, OUT, tag + '-no-choice'); log(tag, 'no choice:', (await text(p)).slice(0, 500)); }); await p.locator('#choose-create').click({ timeout: 30000 });
    await p.waitForTimeout(1500); await p.evaluate((w) => { const d = document.getElementById('restore'); if (d) d.open = true; document.getElementById('words-in').value = w; document.getElementById('words-go').click(); }, process.env['WORDS_' + tag] || process.env.WORDS); log(tag, 'opened with words', seat);
    for (const end = Date.now() + 120000; Date.now() < end && !/\/site\//.test(p.url());) await p.waitForTimeout(1000);
    if (!/\/site\//.test(p.url())) { await shot(p, OUT, tag + '-words-stuck'); throw new Error(tag + ' words did not reach /site/ in 120 s'); }
    await restored(p, tag);
    await fundFromFaucet(p, tag);
    return { ctx, p, tag, user: 'words', words: process.env['WORDS_' + tag] || process.env.WORDS };
  }
  await p.locator('#choose-create').click({ timeout: 60000 }).catch(async (e) => { await shot(p, OUT, tag + '-no-signin'); log(tag, 'no sign-in:', (await text(p)).slice(0, 400)); throw e; });
  const user = 't5112' + randomBytes(4).toString('hex'), pw = randomBytes(9).toString('base64url');
  await p.fill('#name', user); await p.fill('#pin', pw);
  let words = null;   // kanban #6079: held in memory only, written down when this run's money is looked at again later
  const tc = Date.now(); await p.locator('#create').click(); log(tag, 'create clicked', seat, user); countWallet(seat, tag);
  for (const end = Date.now() + 240000; Date.now() < end;) {
    if (/\/site\//.test(p.url())) break;
    // kanban #5993: a new wallet's words kept for the next runs (KEEP_WORDS_<tag> = file), so they open it instead of making and filling a new one
    if (await p.locator('#words-later').isVisible().catch(() => false)) {
      const ws = wordsOf(await p.locator('#words li').allInnerTexts().catch(() => []));
      if (ws.length >= 12) words = ws.join(' ');
      if (process.env['KEEP_WORDS_' + tag] && ws.length >= 12) { keepFile(process.env['KEEP_WORDS_' + tag], ws.join(' '), { mode: 0o600 }); log(tag, 'kept this wallet for the next runs'); }
    }
    if (await p.locator('#words-later').isVisible().catch(() => false)) { await shot(p, OUT, tag + '-words'); await p.locator('#words-later').click().catch(() => {}); log(tag, 'clicked Verify later'); }
    // whatever the create flow shows next (words, confirm): log it once per change
    const t = (await text(p)).replace(/Home base — the node.*$/, '').slice(0, 900); if (t !== p._lt) { p._lt = t; log(tag, 'create step', p.url().slice(0, 80), t.slice(150)); }
    await p.waitForTimeout(tag === 'C' ? 200 : 2000);   // kanban #7550: the second player of Next Block taps as soon as his tile is there
  }
  if (!/\/site\//.test(p.url())) { await shot(p, OUT, tag + '-create-stuck'); throw new Error(tag + ' create did not reach /site/ in 240 s: ' + p._lt); }
  log(tag, 'at', p.url().slice(0, 90), ((Date.now() - tc) / 1000).toFixed(0) + 's after create');
  return { ctx, p, tag, user, words, pw };
}

// kanban #5121: the recovery-words wallet is shared with other agents - topped up from the faucet ("Get 300 sats") right before each paid step
export async function fundFromFaucet(p, tag) {
  if (process.env.FUND === '0') return;
  const bal = async () => { const t = await p.locator('body').innerText().catch(() => ''); const m = /([\d,]+)\s*sat\b/.exec(t); return m ? Number(m[1].replace(/,/g, '')) : null; };
  await p.waitForTimeout(8000); let before = await bal();
  // 12-21 (#6051 preview): a wallet still opening shows no balance; the top-up was asked anyway and its window stayed over the tiles (#arena-ov-scrim)
  for (const end = Date.now() + 90000; before === null && Date.now() < end;) { await p.waitForTimeout(3000); before = await bal(); }
  if (process.env.MINBAL && before !== null && before >= Number(process.env.MINBAL)) { log(tag, `wallet has ${before} sat, no faucet needed`); return; }   // kanban #5993
  // a wallet that shows no balance yet is no empty wallet: no top-up (its window closes by its x only and lay over the tiles); the page waits for it itself
  if (before === null) { log(tag, 'the wallet shows no balance after 90 s: no top-up asked, the game is opened as it is'); return; }
  const btn = p.locator('#arena-foot-topup'); await btn.waitFor({ state: 'attached', timeout: 60000 }).catch(() => {});
  await btn.click({ force: true, timeout: 15000 }).catch(async () => { await p.evaluate(() => { const x = document.getElementById('arena-foot-topup'); if (x) x.click(); }).catch(() => {}); });
  let after = before;
  for (const end = Date.now() + 120000; Date.now() < end; ) { await p.waitForTimeout(3000); after = await bal(); if (after !== null && before !== null && after > before) break; }
  if (await p.locator('#arena-ov-scrim').isVisible().catch(() => false)) {   // the window closed as a player does: Escape, else a tap beside it
    await p.keyboard.press('Escape').catch(() => {}); await p.waitForTimeout(500);
    if (await p.locator('#arena-ov-scrim').isVisible().catch(() => false)) await p.locator('#arena-ov-scrim').click({ position: { x: 5, y: 5 }, timeout: 5000 }).catch(() => {});
    // a window that waits for a wallet still restoring takes neither (12-23 16:34Z, live): its own × does
    if (await p.locator('#arena-ov-scrim').isVisible().catch(() => false)) await p.locator('#arena-deposit .dep-close').first().click({ timeout: 5000 }).catch(() => {});
    log(tag, 'top-up window closed:', !(await p.locator('#arena-ov-scrim').isVisible().catch(() => false)));
  }
  log(tag, '#5121 faucet', 'before', before, 'after', after, after > before ? 'funded' : 'NOT funded');
}

// kanban #5993: the list items carry their number ("1marble" in innerText); keep the bare word only
export function wordsOf(items) { return items.map((w) => String(w).trim().replace(/^\d+[.)]?\s*/, '')).filter(Boolean); }

// kanban #6013: the verdict on a final signed Next Block result. DELIVERED passes; FAILED passes only when this browser's own core ended the
// run MISSED or WRECKED (the committee agrees with the client); FORFEIT, VOID or a FAILED without the core's word stay red.
export function judgePlayed(g, played) {
  if (g.outcome === 'DELIVERED') return { ok: true };
  const core = /core said (MISSED|WRECKED)/.exec(played.over || '');
  if (g.outcome === 'FAILED' && core && played.ticks > 0) return { ok: true, note: `the core said ${core[1]} at tick ${played.ticks}; the committee agrees` };
  return { ok: false, why: `the round was played to tick ${played.ticks} but the committee signed ${g.outcome} for this entry (${g.signers} nodes), not a played result` };
}

// owner 2026-12-20: the test browsers share their link with others and must never take all of it - every page of a test
// player is held to PLAYTEST_BW_CAP bytes/s down (default 300 KB/s) and half of it up, by the browser's own network throttle.
export const BW_CAP = Number(process.env.PLAYTEST_BW_CAP || 300000);
export function capOf(cap = BW_CAP) { return { offline: false, latency: 0, downloadThroughput: cap, uploadThroughput: Math.round(cap / 2) }; }
// kanban #6024 (owner 2026-12-20: a game must not need megabytes): every byte a test page downloads, counted by the browser itself
// (encoded bytes of every finished request + every websocket frame), per source, for the run's verdict
export const NET = { http: 0, ws: 0, by: new Map() };
export function netKey(url) { try { const u = new URL(url); return u.host.split('.')[0] + u.pathname.replace(/[0-9a-f]{16,}/g, ':id').replace(/\/assets\/[^/]+$/, '/assets/*').slice(0, 50) + (u.pathname === '/headers' ? (u.searchParams.has('from') ? '?from' : ' full') : ''); } /* kanban #6024: a whole-chain read apart from a delta read */ catch { return 'other'; } }
export function netAdd(acc, key, n, ws = false) { if (!(n > 0)) return; if (ws) acc.ws += n; else acc.http += n; acc.by.set(key, (acc.by.get(key) || 0) + n); }
export function netSummary(acc = NET, top = 6) {
  const kb = (n) => Math.round(n / 1024);
  return { totalKB: kb(acc.http + acc.ws), httpKB: kb(acc.http), wsKB: kb(acc.ws), top: [...acc.by].sort((x, y) => y[1] - x[1]).slice(0, top).map(([k, n]) => `${k} ${kb(n)}KB`),
    // kanban #6020: the same bytes by path over all seats
    paths: [...[...acc.by].reduce((m, [k, n]) => { const w = k.replace(/^[^/ ]+/, String()); return m.set(w, (m.get(w) || 0) + n); }, new Map())].sort((x, y) => y[1] - x[1]).slice(0, 12).map(([k, n]) => `${k} ${kb(n)}KB`) };
}
export async function capPage(pg) {
  try {
    const s = await pg.context().newCDPSession(pg); await s.send('Network.enable');
    if (BW_CAP > 0) await s.send('Network.emulateNetworkConditions', capOf());
    const urls = new Map(), wsUrls = new Map();
    s.on('Network.requestWillBeSent', (e) => urls.set(e.requestId, e.request.url));
    s.on('Network.loadingFinished', (e) => { netAdd(NET, netKey(urls.get(e.requestId) || ''), e.encodedDataLength); urls.delete(e.requestId); });
    s.on('Network.webSocketCreated', (e) => wsUrls.set(e.requestId, e.url));
    s.on('Network.webSocketFrameReceived', (e) => netAdd(NET, 'ws:' + netKey((wsUrls.get(e.requestId) || '').replace(/^ws/, 'http')), ((e.response && e.response.payloadData) || '').length, true));
  } catch { /* a closed page */ }
}
/** kanban #5947: this entry's result as the committee signed it, read in the lobby page with the page's own reader (never the game's word) */
export const signedResultOf = (pg, rid) => pg.evaluate(async (rid) => {
  const C = window.ARENACLIENT, cv = window.ARENA_CURVE, seen = window.ARENA_HANDOFF_RETURNED && window.ARENA_HANDOFF_RETURNED.round === rid ? window.ARENA_HANDOFF_RETURNED.got : null;
  const flat = (g, how) => (g ? { ok: !!g.ok, why: g.why || null, final: !!g.final, outcome: g.outcome === undefined ? null : String(g.outcome), score: g.score === undefined ? null : String(g.score), signers: (g.signers || []).length, needed: g.needed === undefined ? null : Number(g.needed), how } : null);
  try {
    if (!C || !cv || !C.handoffRecordOf || !C.handoffSignedResult) return flat(seen, 'the lobby\'s one read') || { ok: false, why: 'this page has no result reader' };
    const rec = C.handoffRecordOf(window.ARENA_BROWSER_STORE(), rid);
    if (!rec || !rec.entry) return flat(seen, 'the lobby\'s one read') || { ok: false, why: 'the page holds no entry for this round' };
    const committee = (rec.hosters || []).filter((x) => x.endpoint).map((x) => ({ node: x.node, endpoint: window.ARENA_VIA_ALT ? window.ARENA_VIA_ALT(x.endpoint) : x.endpoint }));
    const verify = (s, m, k) => { try { return !!cv.verify(s, m, k); } catch { return false; } };
    const g = flat(await C.handoffSignedResult({ roundId: rid, entryId: rec.entry, committee, verify }), 'read from ' + committee.length + ' committee nodes');
    return { ...g, entry: rec.entry };
  } catch (e) { return flat(seen, 'the lobby\'s one read') || { ok: false, why: String(e && e.message ? e.message : e).slice(0, 200) }; }
}, rid).catch((e) => ({ ok: false, why: 'not read: ' + String(e.message || e).slice(0, 120) }));
