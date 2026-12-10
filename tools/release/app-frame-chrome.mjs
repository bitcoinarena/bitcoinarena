#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE REAL APP IN THE LOGIN PAGE'S FRAME, IN A REAL CHROME (kanban #4406, #3930; ruling 12713 Q6): src/arena-ui served at one origin, a
// parent at another that frames its index.html as verify.html does (sandbox="allow-scripts" and nothing else) and answers arena-frame/1
// as verify.html does (boot { config, wallet: { seed } }, store-get/put/del over its own store, open-round, sign-out). Google Chrome,
// driven by Playwright, with every request off this machine refused (no live seat is asked):
//   index.html as a tab of its own shows nothing but "Open your login page" and runs no app script;
//   framed, the app boots with the page's seed (its origin opaque, the browser's storage not its own) and runs;
//   what it keeps reaches the page's store, never the seed; a reloaded frame gets it back; open-round and sign-out reach the page.
//
//     PLAYWRIGHT_DIR=<dir holding node_modules/playwright> node tools/release/app-frame-chrome.mjs [<out dir for screenshots>]
// kanban #4507: UI_DIR=<a built bundle's app/> serves that instead of src/arena-ui (its CSP hashes are the built ones); SLOWIDX=1 sends
// index.html in 64 KiB pieces 60 ms apart and SLOW=<ms> holds each legacy/*.js that long - a real network's order: the boot comes
// before the first document has loaded. The DOC line says how much of the app the frame holds (the whole index.html is ~1.25 MB).
import { createRequire } from 'node:module';
import { readFileSync, existsSync, statSync, mkdirSync } from 'node:fs';
import http from 'node:http';
import { join, dirname, normalize, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const UI = process.env.UI_DIR || join(ROOT, 'src/arena-ui');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const require = createRequire(join(process.env.PLAYWRIGHT_DIR || join(process.env.HOME, 'wf1489/smoke-pw'), 'package.json'));
const { chromium } = require('playwright');
const OUT = process.argv[2] || null;
if (OUT) mkdirSync(OUT, { recursive: true });
const SEED = '5e'.repeat(32);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.json': 'application/json',
  '.png': 'image/png', '.webp': 'image/webp', '.ico': 'image/x-icon', '.svg': 'image/svg+xml' };
const serve = (handler) => new Promise((r) => { const s = http.createServer(handler); s.listen(0, '127.0.0.1', () => r({ s, port: s.address().port })); });

// the app's directory, as a place serves it
const app = await serve(async (req, res) => {
  const p = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^\/+/, '') || 'index.html';
  // legacy/ is the bundle's directory for the old files (tools/release/page-bundle.mjs); in the source tree the cores sit at the top
  const f = existsSync(join(UI, p)) || !p.startsWith('legacy/') ? join(UI, p) : join(UI, p.slice(7));
  if (!f.startsWith(UI) || !existsSync(f) || !statSync(f).isFile()) { res.writeHead(404, { 'access-control-allow-origin': '*' }); return res.end(); }
  res.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream', 'access-control-allow-origin': '*' });
  const body = readFileSync(f);
  if (process.env.SLOWIDX && p === 'index.html') { for (let i = 0; i < body.length; i += 65536) { res.write(body.subarray(i, i + 65536)); await sleep(60); } return res.end(); }
  if (process.env.SLOW && p.startsWith('legacy/') && p.endsWith('.js')) await sleep(Number(process.env.SLOW));
  res.end(body);
});
const APP = `http://127.0.0.1:${app.port}/index.html`;
// the login page's part: a parent of another origin (localhost) that frames the app and answers it as verify.html does
const PARENT = `<!doctype html><html><head><title>login page stand-in</title></head><body><div id=app></div><script>
const P = 'arena-frame/1', store = new Map(); window.LOG = []; window.STORE = store; let frame = null;
window.startApp = () => { frame = document.createElement('iframe'); frame.setAttribute('sandbox', 'allow-scripts'); frame.style.width = '1200px'; frame.style.height = '800px';
  frame.src = ${JSON.stringify(APP)}; document.getElementById('app').replaceChildren(frame); window.T0 = Date.now(); };
addEventListener('message', (ev) => {
  if (!frame || ev.source !== frame.contentWindow) return;
  const m = ev.data; if (!m || typeof m !== 'object' || m.proto !== P) return;
  window.LOG.push({ t: m.t, key: m.key, at: Date.now() - window.T0, value: typeof m.value === 'string' ? m.value.length : undefined, hoster: m.hoster, round: m.handoff && m.handoff.round });
  const reply = (o) => frame.contentWindow.postMessage({ proto: P, ...o }, '*');
  if (m.t === 'ready') reply({ t: 'boot', config: { format: 'arena-app-config/1', node: 'ab'.repeat(32), endpoint: 'https://node.example', operator_id: 'op-1', frontend_pk: '02' + 'ab'.repeat(32) }, wallet: { seed: ${JSON.stringify(SEED)} } });
  else if (m.t === 'store-get') reply({ t: 'store-value', key: m.key, value: store.has(m.key) ? store.get(m.key) : null, id: m.id ?? null });
  else if (m.t === 'store-put') { store.set(m.key, m.value); reply({ t: 'store-done', key: m.key, ok: true, id: m.id ?? null }); }
  else if (m.t === 'store-del') { store.delete(m.key); reply({ t: 'store-done', key: m.key, ok: true, id: m.id ?? null }); }
  else if (m.t === 'sign-out') { frame.remove(); frame = null; window.SIGNED_OUT = true; }
});
</script></body></html>`;
const parent = await serve((req, res) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(PARENT); });
const PARENT_URL = `http://localhost:${parent.port}/`;

const results = [];
const step = (name, ok, detail = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` - ${detail}` : ''}`); };
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
// nothing leaves this machine: the app's calls to seats, relays and sites are refused
let refused = 0;
await ctx.route('**/*', (r) => { const h = new URL(r.request().url()).hostname; if (h === '127.0.0.1' || h === 'localhost') return r.continue(); refused++; return r.abort(); });
try {
  // BASELINE=1: the app as a tab of its own, as it ran before #4406 (run on a tree without it): the page errors it has there anyway
  if (process.env.BASELINE) {
    const p0 = await ctx.newPage(); const errs = []; p0.on('pageerror', (e) => errs.push(String(e.message || e).slice(0, 200)));
    await p0.goto(APP, { waitUntil: 'load' }); await p0.waitForTimeout(8000);
    console.log(`baseline page errors: ${errs.length}${errs.length ? ' - ' + [...new Set(errs)].slice(0, 6).join(' | ') : ''}; requests off this machine refused: ${refused}`);
    await browser.close(); app.s.close(); parent.s.close(); process.exit(0);
  }
  // 1. a tab of its own
  const p1 = await ctx.newPage();
  await p1.goto(APP, { waitUntil: 'load' });
  await p1.waitForTimeout(1500);
  const t1 = await p1.evaluate(() => ({ text: document.body.innerText.trim(), inputs: document.querySelectorAll('input, textarea').length, client: typeof window.ARENACLIENT, frame: typeof window.ARENA_FRAME }));
  step('index.html opened as a tab: nothing but "Open your login page", no field, no app script', t1.text === 'Open your login page' && t1.inputs === 0 && t1.client === 'undefined' && t1.frame === 'undefined', JSON.stringify(t1));
  if (OUT) await p1.screenshot({ path: join(OUT, '1-top-level.png') });
  await p1.close();

  // 2. framed by the login page's stand-in
  const p2 = await ctx.newPage();
  const errors = [];
  p2.on('pageerror', (e) => errors.push(String(e.message || e).slice(0, 200)));
  await p2.goto(PARENT_URL, { waitUntil: 'load' });
  await p2.evaluate(() => window.startApp());
  // kanban #4507: the app may add its referral query (utm_source) to its address - the frame is found by its path
  const appFrame = async () => { for (let i = 0; i < 200; i++) { const f = p2.frames().find((x) => x.url().split("?")[0] === APP); if (f) return f; await p2.waitForTimeout(100); } return null; };
  let f = await appFrame();
  const ranIn = async (fr, ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { if (await fr.evaluate(() => typeof window.ARENACLIENT === 'object' && !!window.ARENA_FRAME && document.readyState === 'complete')) return Date.now() - t0; } catch { /* navigating */ } await p2.waitForTimeout(200); } return -1; };
  const ran = f ? await ranIn(f, 60000) : -1;
  if (f) console.log('DOC', JSON.stringify(await f.evaluate(() => ({ len: document.documentElement.outerHTML.length, scripts: document.scripts.length, last: (document.scripts[document.scripts.length - 1] || {}).outerHTML?.slice(0, 120), stage: (document.getElementById('stage') || {}).textContent }))));
  const s2 = f ? await f.evaluate(() => {
    let own = 'none'; try { indexedDB.open('x'); own = 'open'; } catch (e) { own = 'refused: ' + e.name; }
    let seed = null; try { seed = Array.from(window.ARENACLIENT.tabSeed({ storage: sessionStorage, random: () => { throw new Error('minted'); } }), (b) => b.toString(16).padStart(2, '0')).join(''); } catch (e) { seed = 'error: ' + e.message; }
    return { origin: String(self.origin), own, seed, config: window.ARENA_FRAME.config.operator_id, locks: typeof navigator.locks, nav: !!document.querySelector('nav, #arena-nav, .arena-nav'), title: document.title, scripts: document.scripts.length };
  }) : null;
  step('framed: the app booted and ran (ARENACLIENT, document complete)', ran >= 0, `${ran} ms after the frame was found; ${JSON.stringify(s2)}`);
  step('framed: an opaque origin, the browser\'s own storage refused to it (IndexedDB: SecurityError)', !!s2 && s2.origin === 'null' && /^refused: SecurityError/.test(s2.own));
  step('framed: the app\'s wallet seed is the one the page booted it with', !!s2 && s2.seed === SEED, s2 && s2.seed);
  step('framed: the page\'s config reached the app', !!s2 && s2.config === 'op-1');
  if (OUT) await p2.screenshot({ path: join(OUT, '2-framed.png') });
  // what the app keeps reaches the page's store - never the seed
  await p2.waitForTimeout(7000);   // as long as the baseline looks
  await f.evaluate(() => localStorage.setItem('arena.test.4406', 'kept by the page'));
  await p2.waitForTimeout(1000);
  const st = await p2.evaluate((seed) => { const all = [...window.STORE.entries()]; return { n: all.length, index: window.STORE.has('arena-frame.index'), seed: all.some(([k, v]) => String(v).includes(seed) || k.includes(seed)),
    keys: Object.keys(JSON.parse(window.STORE.get('arena-frame.index') || '{"slots":{}}').slots), log: window.LOG.slice(0, 4) }; }, SEED);
  step('the app\'s keys are in the page\'s store, with the index', st.index && st.keys.includes('arena.test.4406'), `${st.n} entries; keys ${st.keys.slice(0, 12).join(', ')}${st.keys.length > 12 ? ', …' : ''}`);
  step('the seed never reached the page\'s store (no value, no key holds it; no arena.seeds / arena.player.seed*)', !st.seed && !st.keys.some((k) => /^arena\.(seeds$|player\.seed)/.test(k)));
  // a reloaded frame gets them back
  const before = await p2.evaluate(() => window.LOG.filter((x) => x.t === 'ready').length);
  await f.evaluate(() => location.reload());
  await p2.waitForTimeout(500);
  f = await appFrame();
  const ran2 = f ? await ranIn(f, 60000) : -1;
  const back = f ? await f.evaluate(() => localStorage.getItem('arena.test.4406')) : null;
  const readies = await p2.evaluate(() => window.LOG.filter((x) => x.t === 'ready').length);
  step('a reloaded frame asks again, is booted again and finds what it kept', ran2 >= 0 && back === 'kept by the page' && readies > before, `ran after ${ran2} ms; ${JSON.stringify(back)}`);
  // open-round and sign-out reach the page
  await f.evaluate(() => window.ARENA_FRAME.openRound('https://node.example', { v: 1, round: '11'.repeat(32) }));
  await p2.waitForTimeout(500);
  const or = await p2.evaluate(() => window.LOG.filter((x) => x.t === 'open-round').at(-1) || null);
  step('open-round reaches the page with the hoster and the handoff', !!or && or.hoster === 'https://node.example' && or.round === '11'.repeat(32));
  await f.evaluate(() => window.ARENA_FRAME.signOut());
  await p2.waitForTimeout(500);
  step('sign-out reaches the page (the frame is gone)', await p2.evaluate(() => !!window.SIGNED_OUT));
  console.log(`page errors in the frame: ${errors.length}${errors.length ? ' - ' + [...new Set(errors)].slice(0, 6).join(' | ') : ''}; requests off this machine refused: ${refused}`);
} finally {
  await browser.close(); app.s.close(); parent.s.close();
}
const bad = results.filter((r) => !r.ok);
console.log(`${results.length - bad.length}/${results.length}`);
process.exit(bad.length ? 1 : 0);
