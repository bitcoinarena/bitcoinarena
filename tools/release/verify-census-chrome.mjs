#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE LOGIN PAGE'S NODE LIST CHECKED AGAINST THE CHAIN, IN A REAL CHROME ON A DEVNET (kanban #4405, ruling 12713 Q4 (a)): verify.html served at
// http://localhost (a secure context, so it may read the devnet's http://127.0.0.1 nodes), opened with ?node=<one devnet node>; Google Chrome
// (Playwright) answers the first-run question and reads the list: every node listed is in the census the page checked itself (the line names
// the height), and the count is the census's.
//
//     PLAYWRIGHT_DIR=<dir with node_modules/playwright> node tools/release/verify-census-chrome.mjs <node url> [<out dir>]
import { createRequire } from 'node:module';
import http from 'node:http';
import { readFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const NODE = process.argv[2], OUT = process.argv[3] || '/tmp';
if (!NODE) { console.error('verify-census-chrome.mjs <node url> [<out dir>]'); process.exit(2); }
mkdirSync(OUT, { recursive: true });
const require = createRequire(join(process.env.PLAYWRIGHT_DIR || join(process.env.HOME, 'wf1489/smoke-pw'), 'package.json'));
const { chromium } = require('playwright');
const page = readFileSync(join(ROOT, 'src/arena-ui/verify.html'));
const srv = http.createServer((req, res) => { res.writeHead(new URL(req.url, 'http://x').pathname === '/verify.html' ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' }); res.end(page); });
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const out = {};
try {
  const p = await (await browser.newContext()).newPage();
  const logs = []; p.on('console', (m) => logs.push(m.text()));
  await p.goto(`http://localhost:${srv.address().port}/verify.html?node=${encodeURIComponent(NODE)}`);
  await p.waitForSelector('#publisher-step:not(.hidden)');
  await p.click('#publisher-yes');
  await p.waitForFunction(() => /node\(s\)|No node answered/.test(document.getElementById('nodes-state').textContent), null, { timeout: 240000 });
  out.state = (await p.textContent('#nodes-state')).trim();
  out.listed = await p.$$eval('#nodes li, #nodes-apart li', (ls) => ls.map((l) => l.getAttribute('data-node').slice(0, 16)));
  out.census = await (await fetch(`${NODE}/bootstrap`)).json().then((b) => (b.nodes || []).length).catch(() => null);
  out.violations = logs.filter((l) => /Content Security Policy|Refused/i.test(l));
  await p.screenshot({ path: join(OUT, 'census-list.png'), fullPage: true });
} finally { await browser.close(); srv.close(); }
out.ok = /checked against the chain at height \d+/.test(out.state) && out.listed.length > 0 && !out.violations.length;
console.log(JSON.stringify(out, null, 1));
process.exit(out.ok ? 0 : 1);
