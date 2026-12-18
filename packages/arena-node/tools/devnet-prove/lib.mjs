// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE DEVNET PLAY TEST'S HELPERS (kanban #5126): the login page (devnet test build) -> a seat -> a new wallet -> the seat's /site/ lobby, in Chrome or
// WebKit. Live hosts are blocked in the context (nothing of this run reaches testnet); the devnet's own certificate is accepted in this context only.
// PLAYWRIGHT_CORE: the playwright-core module to load (a path to its index.mjs, or the package name); DEVNET_BASE_PORT, DEVNET_TLS_OFFSET and
// DEVNET_LOGIN_PORT as the devnet and its login page were started with.
import { randomBytes } from 'node:crypto';
import { devnetPorts } from '../devnet-plan.mjs';
const pw = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core');
export const PLAN = devnetPorts(Number(process.env.DEVNET_BASE_PORT || 24000));
const TLS_OFFSET = Number(process.env.DEVNET_TLS_OFFSET || 100);
export const t0 = Date.now();
export const log = (...a) => console.log(new Date().toISOString().slice(11, 19) + 'Z', ((Date.now() - t0) / 1000).toFixed(0) + 's', ...a);
// DEVNET_SEATS (kanban #5411): the login link names only these seats (comma list of https fronts) - e.g. the one seat on another page bundle
export const SEATS = process.env.DEVNET_SEATS ? process.env.DEVNET_SEATS.split(',').filter(Boolean) : PLAN.nodes.map((p) => `https://127.0.0.1:${p + TLS_OFFSET}`);
// DEVNET_LOGIN_ORIGIN (kanban #5411): the login page at another origin, e.g. https://127.0.0.1:<front> behind the devnet TLS front - its wallet
// frame sits inside the https lobby, where an http login origin is mixed content
export const LOGIN = `${process.env.DEVNET_LOGIN_ORIGIN || `http://127.0.0.1:${process.env.DEVNET_LOGIN_PORT || PLAN.base + 290}`}/login.html?net=testnet${process.env.DEVNET_LOGIN_EXTRA || ''}` + SEATS.map((n) => '&node=' + encodeURIComponent(n)).join('');
export const text = (p) => p.evaluate(() => document.body.innerText.replace(/\s+/g, ' ')).catch(() => '');
export const ctrls = (p) => p.evaluate(() => [...document.querySelectorAll('button,a,input,select,[role=button]')].filter((e) => e.offsetParent)
  .map((e) => `${e.tagName}#${e.id}.${String(e.className).slice(0, 30)}|${(e.innerText || e.value || e.placeholder || '').replace(/\s+/g, ' ').slice(0, 40)}`)).catch(() => []);
let shotN = 0;
export const shot = async (p, OUT, name) => { const f = `${OUT}/${String(++shotN).padStart(2, '0')}-${name}.png`; await p.screenshot({ path: f, fullPage: false }).catch(() => {}); log('SHOT', f); return f; };

export async function browser(engine) {
  return engine === 'chromium' ? pw.chromium.launch({ channel: 'chrome', headless: true, args: ['--ignore-certificate-errors'] }) : pw.webkit.launch({ headless: true });
}

/** A player: a fresh context, the login page, seat `seatIdx` of the list, a new wallet; resolves at the seat's /site/. */
export async function player(b, tag, OUT, { seatIdx = 0 } = {}) {
  // DEVNET_BYPASS_CSP=1: the page's policy is not enforced in this context - for a devnet whose guardians answer on ws://127.0.0.1, which the
  // page's connect-src (https: wss:) refuses; the CSP violations are counted all the same. A devnet up with DEVNET_GUARDIAN_WSS=1 needs no bypass
  // (its guardians are named at wss fronts) - and WebKit needs that devnet: it refuses ws:// from an https:// page as mixed content
  const ctx = await b.newContext({ viewport: { width: 1100, height: 900 }, ignoreHTTPSErrors: true, ...(process.env.DEVNET_BYPASS_CSP === '1' ? { bypassCSP: true } : {}) });
  const out = { ctx, tag, newPages: [], blocked: 0, csp: [] };
  await ctx.route(/bitcoinarena\.io|bitcoin-arena\.io|arena-verify\.github\.io/, (r) => { out.blocked++; return r.abort(); });
  const p = await ctx.newPage(); out.p = p;
  if (process.env.DEVNET_NETLOG === '1') { p.on('requestfailed', (r) => log(tag, 'REQFAIL', r.url().slice(0, 140), r.failure() && r.failure().errorText));
    p.on('console', (m) => { if (m.type() === 'error' && !/Content Security|favicon/.test(m.text())) log(tag, 'CONSOLE-ERR', m.text().slice(0, 300)); }); }
  ctx.on('page', (np) => { if (np !== p) { out.newPages.push(np.url()); log(tag, 'NEW PAGE', np.url().slice(0, 120)); } });
  if (process.env.DEVNET_ALLCONSOLE === '1') p.on('console', (m) => { const t = m.text(); if (!/Content Security Policy/.test(t)) log(tag, 'ALL', m.type(), t.slice(0, 400)); });
  p.on('console', (m) => { const t = m.text(); if (/Content Security Policy/.test(t)) out.csp.push(t.slice(0, 160));
    if (/census checked/.test(t)) out.census = t;
    if (/\[hosted\]|\[faucet\]|refus|forfeit|void|#5126|#4531 .*census|order|cancel|error|gateway|tried|deposit|invoice|lightning/i.test(t) && !/Content Security|Password field|favicon/.test(t)) log(tag, 'console', t.slice(0, 220)); });
  // THE HAND-OVER (kanban #5411, #5086): the login page's hand-over to the seat's /site/verify-sw.html#arena-handover=..., caught as the tab goes
  // there - with the pocket on it must carry no seed and no wallet connection (spec 16263 cond. 1). Only its shape is logged, never a value.
  p.on('framenavigated', (f) => {
    if (f !== p.mainFrame() || out.handover) return;
    const m = /#arena-handover=([^]*)$/.exec(f.url()); if (!m) return;
    try {
      const h = JSON.parse(decodeURIComponent(m[1])), s = JSON.stringify(h);
      out.handover = { keys: Object.keys(h).sort(), seed: 'seed' in h || 'seedHex' in h, nwc: 'nwc' in h || /nostr\+walletconnect/i.test(s), pocket: Object.keys(h).filter((k) => /pocket|sealed|frame/i.test(k)),
        wallet: h.wallet === undefined ? null : (typeof h.wallet === 'object' ? Object.keys(h.wallet) : typeof h.wallet), hex64: (s.match(/\b[0-9a-f]{64}\b/g) || []).length, bytes: s.length };
      log(tag, 'HANDOVER', JSON.stringify(out.handover));
    } catch (e) { out.handover = { error: e.message }; log(tag, 'HANDOVER unreadable', e.message); }
  });
  await p.goto(LOGIN);
  await p.locator('#trust-yes').click({ timeout: 60000 });
  await p.locator('button.use').first().waitFor({ timeout: 120000 });
  for (let i = 0; i < 90 && !out.census; i++) await p.waitForTimeout(1000);   // the census checked against the chain first: the network the page reads
  log(tag, 'census', out.census || 'not checked in 90 s');
  // a row whose check is done (✓), the seatIdx-th of them - a row still checking ("…") stops at "no publisher in your list"
  let idx = -1;
  for (let i = 0; i < 40 && idx < 0; i++) {
    const rows = await p.evaluate(() => [...document.querySelectorAll('button.use')].map((b) => { let e = b; for (let k = 0; k < 4 && e.parentElement && !/✓|…/.test(e.innerText.slice(0, 3)); k++) e = e.parentElement; return e.innerText.replace(/\s+/g, ' ').slice(0, 80); }));
    const ok = rows.map((t, k) => (/^✓/.test(t) ? k : -1)).filter((k) => k >= 0);
    // DEVNET_HOME (kanban #5411): the ready row whose text names this (e.g. a seat's port) - the home base on another page bundle
    if (process.env.DEVNET_HOME) { const k = ok.find((j) => rows[j].includes(process.env.DEVNET_HOME)); if (k !== undefined) idx = k; else { if (i === 39) log(tag, 'rows', JSON.stringify(rows)); await p.waitForTimeout(1500); } continue; }
    if (ok.length > seatIdx) idx = ok[seatIdx]; else await p.waitForTimeout(1500);
  }
  if (idx < 0) idx = seatIdx;
  log(tag, 'home base row', idx);
  await p.locator('button.use').nth(idx).click({ timeout: 30000 });
  for (let i = 0, last = ''; i < 60 && !(await p.locator('#choose-create').isVisible().catch(() => false)); i++) {
    const t = (await text(p)).replace(/Home base — the node.*$/, '').slice(0, 500); if (t !== last) { last = t; log(tag, 'after use', t); } await p.waitForTimeout(2000); }
  await p.locator('#choose-create').click({ timeout: 10000 }).catch(async (e) => { await shot(p, OUT, tag + '-no-create'); throw e; });
  const user = 'dn' + randomBytes(4).toString('hex'), pin = randomBytes(9).toString('base64url');
  await p.fill('#name', user); await p.fill('#pin', pin);
  const tc = Date.now(); await p.locator('#create').click(); log(tag, 'create clicked', user);
  let last = '';
  for (const end = Date.now() + 300000; Date.now() < end;) {
    if (/\/site\//.test(p.url())) break;
    if (await p.locator('#words-later').isVisible().catch(() => false)) { await shot(p, OUT, tag + '-words'); await p.locator('#words-later').click().catch(() => {}); log(tag, 'Verify later'); }
    const t = (await text(p)).replace(/Home base — the node.*$/, '').slice(0, 600); if (t !== last) { last = t; log(tag, 'create step', t.slice(100, 600)); }
    await p.waitForTimeout(2000);
  }
  if (!/\/site\//.test(p.url())) { await shot(p, OUT, tag + '-create-stuck'); throw new Error(tag + ' create did not reach /site/: ' + last); }
  out.createS = Math.round((Date.now() - tc) / 1000);
  log(tag, 'at', p.url().slice(0, 90), out.createS + ' s after create');
  return Object.assign(out, { user });
}
