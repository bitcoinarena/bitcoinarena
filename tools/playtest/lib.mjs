// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE DAILY PLAY TEST'S HELPERS (kanban #5112, from the #4892 playtest scripts): the login page as a player sees it (arena-verify login.html), a
// fresh wallet on a chosen seat, screenshots. Headless Chrome through playwright-core (the canary's install: PLAYWRIGHT_CORE, default
// ~/arena-canary/node_modules/playwright-core/index.mjs). A separate test machine only, never the seat host.
const { chromium } = await import(process.env.PLAYWRIGHT_CORE || `${process.env.HOME}/arena-canary/node_modules/playwright-core/index.mjs`);
import { randomBytes } from 'node:crypto';
export const t0 = Date.now();
export const log = (...a) => console.log('#5112', new Date().toISOString().slice(11, 19) + 'Z', ((Date.now() - t0) / 1000).toFixed(0) + 's', ...a);
export const launch = () => chromium.launch({ channel: 'chrome', headless: true, args: (process.env.CHROME_ARGS || '').split(' ').filter(Boolean) });
export const text = (p) => p.evaluate(() => document.body.innerText.replace(/\s+/g, ' ')).catch(() => '');
export const until = async (p, fn, ms, arg) => { for (const end = Date.now() + ms; Date.now() < end;) { if (await p.evaluate(fn, arg).catch(() => false)) return true; await p.waitForTimeout(500); } return false; };
export const untilText = async (p, re, ms) => { for (const end = Date.now() + ms; Date.now() < end;) { const t = await text(p); if (re.test(t)) return t; await p.waitForTimeout(1000); } return null; };
let shotN = 0;
export const shot = async (p, OUT, name) => { const f = `${OUT}/${String(++shotN).padStart(2, '0')}-${name}.png`; await p.screenshot({ path: f, fullPage: true }).catch(() => {}); log('SHOT', f); return f; };
export const ctrls = (p) => p.evaluate(() => [...document.querySelectorAll('button,a,input,select,[role=button]')].filter((e) => e.offsetParent).map((e) => `${e.tagName}#${e.id}.${String(e.className).slice(0, 30)}|${(e.innerText || e.value || e.placeholder || e.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ').slice(0, 50)}`).slice(0, 80)).catch(() => []);
let lastSeat = null;
export async function player(b, tag, seat, OUT) {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 } });
  const p = await ctx.newPage();
  ctx.on('page', (np) => { log(tag, 'NEW PAGE', np.url().slice(0, 120)); np.on('console', (m) => { if (/\[hosted\]|refus|error/i.test(m.text())) log(tag, 'popup console', m.text().slice(0, 220)); }); });
  // kanban #4901: the welcome's fate ([faucet]) and the wallet's federation logged too - a paid step that waits for a deposit says why
  p.on('console', (m) => { if (/\[hosted\]|\[faucet\]|refus|census|#4892|forfeit|void|federation for the handover|player wallet not opened|player wallet:|join step|exchange into|#5118/i.test(m.text())) log(tag, 'console', m.text().slice(0, 220)); });
  await p.goto('https://arena-verify.github.io/login.html?net=testnet', { waitUntil: 'load' });
  await p.locator('#trust-yes').click({ timeout: 60000 });
  await p.locator('li.pickrow').nth(2).waitFor({ timeout: 60000 }); await p.waitForTimeout(3000);
  await p.locator('#nodes-more').click({ timeout: 10000 }).catch(() => {}); await p.waitForTimeout(1500);
  const rows = await p.evaluate(() => [...document.querySelectorAll('li.pickrow')].map((li) => [li.textContent.replace(/\s+/g, ' ').trim(), !!li.offsetParent]));
  let idx = -1; for (const sx of seat.split(',')) { idx = rows.findIndex(([t]) => new RegExp('^[^a-z]*' + sx + '(\\D|\\d+ ms)').test(t) && !/↻/.test(t)); if (idx >= 0) { seat = sx; break; } }
  log(tag, 'pick index', idx, seat, JSON.stringify(rows.map(([t]) => t.slice(0, 24))).slice(0, 500));
  // kanban #5112: a named seat updating (a roll) or not listed: the first seat the page shows ready (✓), another than the last player's
  if (idx < 0) { idx = rows.findIndex(([t, vis]) => /^✓/.test(t) && !/Updating/.test(t) && !(lastSeat && new RegExp('^✓' + lastSeat + '(\\D|\\d+ ms)').test(t))); if (idx >= 0) { seat = (rows[idx][0].match(/m?seat\d/) || ['?'])[0]; log(tag, 'named seats not ready, took', seat); } }
  if (idx < 0) throw new Error('no seat ready in the login page list: ' + rows.map(([t]) => t.slice(0, 18)).join(' / '));
  lastSeat = seat;
  await p.locator('li.pickrow').nth(idx).locator('button.use').click({ timeout: 30000 });
  // kanban #4901: the screen shown instead of the sign-in, kept (the 19:02Z failure left no screenshot)
  await p.locator('#choose-create').click({ timeout: 60000 }).catch(async (e) => { await shot(p, OUT, tag + '-no-signin'); log(tag, 'no sign-in:', (await text(p)).slice(0, 400)); throw e; });
  const user = 't5112' + randomBytes(4).toString('hex'), pw = randomBytes(9).toString('base64url');
  await p.fill('#name', user); await p.fill('#pin', pw);
  const tc = Date.now(); await p.locator('#create').click(); log(tag, 'create clicked', seat, user);
  for (const end = Date.now() + 240000; Date.now() < end;) {
    if (/\/site\//.test(p.url())) break;
    if (await p.locator('#words-later').isVisible().catch(() => false)) { await shot(p, OUT, tag + '-words'); await p.locator('#words-later').click().catch(() => {}); log(tag, 'clicked Verify later'); }
    // whatever the create flow shows next (words, confirm): log it once per change
    const t = (await text(p)).replace(/Home base — the node.*$/, '').slice(0, 900); if (t !== p._lt) { p._lt = t; log(tag, 'create step', p.url().slice(0, 80), t.slice(150)); }
    await p.waitForTimeout(2000);
  }
  if (!/\/site\//.test(p.url())) { await shot(p, OUT, tag + '-create-stuck'); throw new Error(tag + ' create did not reach /site/ in 240 s: ' + p._lt); }
  log(tag, 'at', p.url().slice(0, 90), ((Date.now() - tc) / 1000).toFixed(0) + 's after create');
  return { ctx, p, tag, user };
}
