#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE LOGIN PAGE IN A REAL CHROME (kanban #3999, #3930 step 7, spec §24C.3 (B), §24C.4, §24C.6): a place serving verify.html (with the
// bundle's strict policy as the build puts it) and a test app (index.html) that speaks arena-frame/1, and four nodes over https, each
// with the real sync service (arena-node sync-service.js), a release signed 2 of 3 by a test publisher, and PAGE_CHECKs the others signed
// (the fourth node's page found changed). Google Chrome, driven by Playwright, does what a player does:
//   the first-run question (the publisher's string pasted), the node list (random order, the changed page apart), a pick (checked: the bar),
//   a new wallet by name + PIN (24 words shown once), the app framed and booted with the seed and the pick's config, the wallet's data
//   kept encrypted, open-round -> the notice and the tab at <hoster>/play/<round>#<handoff> with the way back to this page;
//   a second browser (nothing stored) signs in on ANOTHER node by name + PIN and gets the same wallet; a wrong PIN opens nothing;
//   the changed node is stopped with the file and both hashes; on a path-style gateway no secret field is shown.
//
//     PLAYWRIGHT_DIR=<dir holding node_modules/playwright> node tools/release/verify-login-chrome.mjs [<out dir for screenshots>]
import { createRequire } from 'node:module';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, mkdirSync } from 'node:fs';
import https from 'node:https';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const imp = (p) => import(join(ROOT, p));
const { pageHashesText } = await imp('packages/arena-node/src/app-bundle.js');
const { bundleCsp, withPolicyMeta } = await imp('tools/release/page-bundle.mjs');
const pubs = await imp('packages/arena-installer/src/release-publishers.js');
const { createSyncService } = await imp('packages/arena-node/src/sync-service.js');
const S = await imp('packages/arena-client/src/sync-crypto.js');
const { encodePageCheck, pathHashOf, RESULT } = await imp('packages/arena-client/src/page-check.js');
const { handoffDecode } = await imp('packages/arena-client/src/handoff.js');
const { servedHeader, servedStands, SERVED_KIND } = await imp('packages/arena-protocol/src/served-sig.js');
const { appServedSubject } = await imp('packages/arena-node/src/page-checks.js');
const proofs = [];
let placeTampered = false;
const require = createRequire(join(process.env.PLAYWRIGHT_DIR || join(process.env.HOME, 'wf1489/smoke-pw'), 'package.json'));
const { chromium } = require('playwright');
const { schnorr } = await import('@noble/curves/secp256k1.js');
const OUT = process.argv[2] || mkdtempSync(join(tmpdir(), 'verify-login-'));
mkdirSync(OUT, { recursive: true });
const sha = (b) => createHash('sha256').update(b).digest('hex');
const hex = (b) => Buffer.from(b).toString('hex');

const certDir = mkdtempSync(join(tmpdir(), 'verify-cert-'));
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=localhost', '-days', '1', '-keyout', join(certDir, 'k.pem'), '-out', join(certDir, 'c.pem')], { stdio: 'ignore' });
const TLS = { key: readFileSync(join(certDir, 'k.pem')), cert: readFileSync(join(certDir, 'c.pem')) };
const serve = (handler) => new Promise((r) => { const s = https.createServer(TLS, handler); s.listen(0, '127.0.0.1', () => r({ s, port: s.address().port })); });

// the publisher in the player's list
const keys3 = [0, 1, 2].map(() => generateKeyPairSync('ed25519'));
const raw3 = keys3.map((k) => hex(k.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32)));
const PUB = { name: 'Test publisher 3999', genesis: { threshold: 2, keys: raw3 }, sources: ['https://pub.example/latest.json'] };
const PUB_STRING = pubs.publisherString(PUB);
const sigsOf = (b) => keys3.slice(0, 2).map((k, i) => `${raw3[i]} ${sign(null, b, k.privateKey).toString('base64')}`).join('\n') + '\n';

// the release the nodes serve
// the place: verify.html as the build makes it, and a test app that speaks arena-frame/1
const source = { 'verify.html': readFileSync(join(ROOT, 'src/arena-ui/verify.html')) };
const verifyHtml = withPolicyMeta(source, bundleCsp(source))['verify.html'];
const APP = `<!doctype html><html><head><title>test app</title></head><body><pre id=out>waiting</pre><script>
const P = 'arena-frame/1'; let boot = null;
const tell = (o) => parent.postMessage({ proto: P, ...o }, '*');
const hex = (b) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, '0')).join('');
addEventListener('message', async (e) => {
  if (e.source !== parent) return; const m = e.data; if (!m || m.proto !== P) return;
  if (m.t === 'boot') { boot = m; tell({ t: 'store-put', key: 'history', value: 'round 1 won', id: 1 }); }
  if (m.t === 'store-done' && m.id === 1) tell({ t: 'store-get', key: 'history', id: 2 });
  if (m.t === 'store-value' && m.id === 2) {
    const seedSha = hex(await crypto.subtle.digest('SHA-256', new Uint8Array(boot.wallet.seed.match(/../g).map((x) => parseInt(x, 16)))));
    let storage = 'none'; try { storage = typeof localStorage.getItem('x'); } catch (err) { storage = 'refused: ' + err.name; }
    document.getElementById('out').textContent = JSON.stringify({ seedSha, value: m.value, frontend_pk: boot.config.frontend_pk, node: boot.config.node, origin: String(self.origin), storage });
    if (location.hash !== '#stay' && !boot.stay) setTimeout(() => tell({ t: 'open-round', hoster: boot.config.endpoint, handoff: { v: 1, round: '11'.repeat(32), entry: null, game: '22'.repeat(32), client: '33'.repeat(32),
      session: '44'.repeat(48), committee: [{ node: boot.config.node, endpoint: boot.config.endpoint }], name: 'Test game', rank: 1, hoster: boot.config.node, expires: Date.now() + 3600e3, back: 'https://evil.example/' } }), 1500);
  }
});
tell({ t: 'ready' });
</script></body></html>`;
// the release IS the place's directory (ruling 12713 Q1: the page holds its own files to the picked release's list before the frame runs them)
const FILES = { 'verify.html': verifyHtml, 'index.html': APP, 'assets/a.js': 'a()\n' };
const list = pageHashesText({ csp: "default-src 'none'", files: FILES });
const bundle = sha(list);
const sums = Buffer.from(`${bundle}  PAGE-SHA256SUMS\n`);
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, POST, PUT', 'access-control-allow-headers': 'content-type', 'access-control-expose-headers': 'retry-after, x-arena-served' };

// four nodes, each with its own sync service and operator
const N = 4;
const nodes = [];
for (let i = 0; i < N; i++) {
  const secret = Uint8Array.from(Buffer.alloc(32, 90 + i));
  const node = { pubkey: schnorr.getPublicKey(secret), secret };
  const svc = createSyncService({ db: new DatabaseSync(':memory:'), oprf: S.oprfKeyPair({ seed: Uint8Array.from(Buffer.alloc(32, 30 + i)) }), node });
  nodes.push({ i, secret, key: hex(node.pubkey), svc, operator: `op-${i + 1}`, checks: [] });
}
const readBody = (req) => new Promise((r) => { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => r(Buffer.concat(c))); });
for (const n of nodes) {
  n.server = await serve(async (req, res) => {
    const u = new URL(req.url, 'https://x');
    if (req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end(); }
    const send = (b, t = 'text/plain', status = 200, h = {}) => { res.writeHead(status, { 'content-type': t, ...CORS, ...h }); res.end(b); };
    const json = (o, status = 200, h = {}) => send(JSON.stringify(o), 'application/json', status, h);
    if (u.pathname === '/identity') return send(Buffer.from(n.key, 'hex'), 'application/octet-stream');
    if (u.pathname === '/bootstrap') return json({ node: n.key, operator: n.operator, nodes: nodes.map((m) => ({ node: m.key, endpoint: m.base, operator: m.operator })) });
    if (u.pathname === '/release/running') return json({ node: n.key, version: '2026.2.0', bundle });
    if (u.pathname === '/app-config.json') return json({ format: 'arena-app-config/1', node: n.key, endpoint: n.base, operator_id: n.operator, frontend_pk: `02${n.key}` });
    if (u.pathname === '/release/sums') return send(sums);
    if (u.pathname === '/release/sums.sigs') return send(sigsOf(sums));
    if (u.pathname === '/release/page-hashes') return send(list);
    if (u.pathname === '/page-checks') return json({ checks: (nodes.find((m) => m.key === u.searchParams.get('node')) || { checks: [] }).checks.map((c) => ({ check: c })) });
    if (u.pathname === '/sync-servers') return json({ servers: nodes.map((m) => { const inf = m.svc.info().body; return { node: m.key, operatorId: m.operator, bondSats: '100000', censusSince: 1, endpoint: m.base, oprfPub: inf.oprfPub, announce: inf.announce }; }) });
    if (u.pathname.startsWith('/sync/')) {
      const b = req.method === 'GET' ? null : await readBody(req).then((x) => { try { return JSON.parse(x.toString('utf8')); } catch { return null; } });
      const r = req.method === 'GET' && u.pathname === '/sync/info' ? n.svc.info() : req.method === 'GET' && u.pathname === '/sync/record' ? n.svc.record(u.searchParams.get('id'))
        : req.method === 'POST' && u.pathname === '/sync/eval' ? n.svc.evaluate(b, '127.0.0.1') : req.method === 'POST' && u.pathname === '/sync/open' ? n.svc.open(b)
          : req.method === 'PUT' && u.pathname === '/sync/record' ? n.svc.put(b, '127.0.0.1') : req.method === 'POST' && u.pathname === '/sync/unlock' ? n.svc.unlock(b)
            : req.method === 'POST' && u.pathname === '/sync/forget' ? n.svc.forget(b) : { status: 404, body: { why: 'no such door' } };
      return json(r.body, r.status, r.headers || {});
    }
    const m = /^\/app\/([0-9a-f]{64})\/(.+)$/.exec(u.pathname);
    if (m && m[1] === bundle && FILES[decodeURIComponent(m[2])] !== undefined) {
      const p = decodeURIComponent(m[2]); const body = Buffer.from(n.i === N - 1 && p === 'assets/a.js' ? 'changed()\n' : FILES[p]);
      // every /app/ answer signed as a node signs it (x-arena-served kind 3) - the changed one too: the proof the page hands on
      const served = servedHeader({ kind: SERVED_KIND.APP, subject: appServedSubject(bundle, p), bodyHash: Buffer.from(sha(body), 'hex'), time: Math.floor(Date.now() / 1000), nodeKey: Buffer.from(n.key, 'hex'), sign: (d) => schnorr.sign(d, n.secret) });
      return send(body, 'application/octet-stream', 200, { 'x-arena-served': served, 'access-control-expose-headers': 'x-arena-served' });
    }
    if (u.pathname === '/served-proof' && req.method === 'POST') { const b = await readBody(req); try { proofs.push({ at: n.i, ...JSON.parse(b.toString('utf8')) }); } catch { /* not one */ } return json({ ok: true }); }
    if (u.pathname.startsWith('/play/')) return send(`<!doctype html><title>hosted by ${n.key.slice(0, 8)}</title><p>hosted round</p>`, 'text/html');
    res.writeHead(404, CORS); res.end();
  });
  n.base = `https://127.0.0.1:${n.server.port}`;
}
// each node checked by the three others: matches, except the last node's page, found changed
const now = Date.now();
for (const n of nodes) for (const c of nodes) if (c !== n) n.checks.push(hex(encodePageCheck({ subject: Buffer.from(n.key, 'hex'), checker: Buffer.from(c.key, 'hex'), bundle: Buffer.from(bundle, 'hex'),
  result: n.i === N - 1 ? RESULT.MISMATCH : RESULT.MATCH, pathHash: pathHashOf('assets/a.js'), bodyHash: Buffer.from(sha(n.i === N - 1 ? 'changed()\n' : 'a()\n'), 'hex'), atMs: now - 60e3 }, c.secret)));

const place = await serve((req, res) => {
  const p = new URL(req.url, 'https://x').pathname;
  if (p === '/verify.html' || /^\/ipfs\/bafy[a-z0-9]+\/verify\.html$/.test(p)) { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(verifyHtml); }
  if (p === '/index.html') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(placeTampered ? APP.replace('test app', 'test app, changed') : APP); }
  if (p === '/assets/a.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); return res.end(FILES['assets/a.js']); }
  res.writeHead(404); res.end();
});
const PLACE = `https://localhost:${place.port}`;

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--ignore-certificate-errors'] });
const out = { steps: [] };
const violations = [];
const step = (name, ok, detail = null) => { out.steps.push({ name, ok: !!ok, detail }); };
const watch = (page, tag) => page.on('console', (m) => { if (/Content Security Policy|Refused/i.test(m.text())) violations.push(`${tag}: ${m.text()}`); });
const answerPublisher = async (page) => {
  await page.waitForSelector('#publisher-step:not(.hidden)');
  await page.fill('#publisher-string', PUB_STRING);
  await page.click('#publisher-add');
  await page.waitForFunction(() => document.querySelectorAll('#nodes li').length >= 3, null, { timeout: 30000 });
};
const order = (page) => page.$$eval('#nodes li', (ls) => ls.map((l) => l.getAttribute('data-node').slice(0, 8)));
const appResult = async (page) => {
  const frame = await (await page.waitForSelector('#app iframe')).contentFrame();
  await frame.waitForFunction(() => document.getElementById('out').textContent.startsWith('{'), null, { timeout: 30000 });
  return JSON.parse(await frame.textContent('#out'));
};
try {
  // ---- browser 1: first visit, pick node 2, create a wallet, the app, a round ----
  const ctx1 = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 900, height: 900 } });
  const p1 = await ctx1.newPage(); watch(p1, 'b1');
  await p1.goto(`${PLACE}/verify.html?node=${encodeURIComponent(nodes[0].base)}`);
  await answerPublisher(p1);
  const listed = await order(p1);
  const apart = await p1.$$eval('#nodes-apart li', (ls) => ls.map((l) => l.getAttribute('data-node').slice(0, 8)));
  const lines = await p1.$$eval('#nodes li .page', (ls) => ls.map((l) => l.textContent));
  step('node list: 3 listed, the changed page apart', listed.length === 3 && apart.length === 1 && apart[0] === nodes[3].key.slice(0, 8), { listed, apart, lines });
  await p1.screenshot({ path: join(OUT, '1-node-list.png'), fullPage: true });
  const orders = new Set([listed.join(',')]);
  for (let k = 0; k < 5; k++) { await p1.reload(); await p1.waitForFunction(() => document.querySelectorAll('#nodes li').length >= 3, null, { timeout: 30000 }); orders.add((await order(p1)).join(',')); }
  step('random order, drawn anew at every visit', orders.size > 1, { orders: [...orders] });
  // the changed node: stopped with the file and both hashes, no name or PIN taken
  await p1.click(`#nodes-apart li[data-node="${nodes[3].key}"] button`);
  await p1.waitForFunction(() => /Stopped/.test(document.getElementById('signin-state').textContent), null, { timeout: 30000 });
  const stopped = await p1.textContent('#signin-state');
  step('a changed page stops the pick, names the file and both hashes', /assets\/a\.js: expected [0-9a-f]{16}…, got [0-9a-f]{16}…/.test(stopped) && await p1.$eval('#signin-form', (e) => e.className === 'hidden'), stopped);
  // ruling 12713 Q5: the node's signed wrong answer goes to the other census seats as a proof they can check
  await p1.waitForFunction(() => /as a proof/.test(document.getElementById('check-step').textContent), null, { timeout: 30000 }).catch(() => {});
  const p0 = proofs[0];
  const proofOk = !!p0 && servedStands(p0.header, { kind: SERVED_KIND.APP, subject: appServedSubject(bundle, p0.path), bodyHash: Buffer.from(p0.bodyHash, 'hex'), node: Buffer.from(nodes[3].key, 'hex'), verify: (sg, m, k) => schnorr.verify(sg, m, k) }).ok;
  step('the signed wrong answer is handed to the other seats as a proof that stands', proofOk && !proofs.some((x) => x.at === 3) && sha(p0.pageHashes) === bundle,
    { seats: proofs.map((x) => x.at + 1), path: p0 && p0.path, said: await p1.textContent('#check-step') });
  await p1.click('#back-to-list');
  await p1.waitForFunction(() => document.querySelectorAll('#nodes li').length >= 3, null, { timeout: 30000 });
  await p1.click(`#nodes li[data-node="${nodes[1].key}"] button`);
  await p1.waitForSelector('#signin-form:not(.hidden)', { timeout: 30000 });
  const bar = (await p1.textContent('#bar')).replace(/\s+/g, ' ').trim();
  step('the bar: node, operator, release, publisher, files verified, time', bar.includes(nodes[1].base) && bar.includes('op-2') && bar.includes('2026.2.0 of Test publisher 3999') && /3 files verified/.test(bar), bar);
  step('the list says it is not yet checked against the chain (ruling 12713 Q4)', /not yet checked against the chain/.test(await p1.textContent('#nodes-state')), null);
  await p1.fill('#name', 'alice3999'); await p1.fill('#pin', '482913');
  await p1.click('#create');
  await p1.waitForSelector('#words-box:not(.hidden)', { timeout: 30000 });
  const words = (await p1.textContent('#words')).trim().split(/\s+/);
  step('a new wallet: 24 words shown once', words.length === 24, words.length);
  await p1.screenshot({ path: join(OUT, '2-created.png'), fullPage: true });
  await p1.click('#words-done');
  const a1 = await appResult(p1);
  step('the app booted in its frame: the wallet data kept, the pick\'s payout key, no storage of its own', a1.value === 'round 1 won' && a1.frontend_pk === `02${nodes[1].key}` && a1.origin === 'null' && /refused/.test(a1.storage), a1);
  await p1.screenshot({ path: join(OUT, '3-app.png'), fullPage: true });
  const notice = await (await p1.waitForSelector('#notice:not(.hidden)', { timeout: 15000 })).textContent();
  await p1.waitForURL(/\/play\//, { timeout: 15000 });
  const h = handoffDecode(new URL(p1.url()).hash);
  step('open-round: the page\'s notice, the tab at <hoster>/play/<round>#<handoff>, the way back is this page', p1.url().startsWith(`${nodes[1].base}/play/${'11'.repeat(32)}#arena-handoff=`) && h.ok && h.handoff.back === `${PLACE}/verify.html` && /hosted by node/.test(notice), { url: p1.url().slice(0, 120), back: h.ok ? h.handoff.back : h.why, notice });
  await ctx1.close();
  // ---- browser 2, nothing stored: another node, the same wallet by name + PIN ----
  const ctx2 = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 900, height: 900 } });
  const p2 = await ctx2.newPage(); watch(p2, 'b2');
  await p2.goto(`${PLACE}/verify.html?node=${encodeURIComponent(nodes[2].base)}`);
  await answerPublisher(p2);
  await p2.click(`#nodes li[data-node="${nodes[2].key}"] button`);
  await p2.waitForSelector('#signin-form:not(.hidden)', { timeout: 30000 });
  await p2.fill('#name', 'alice3999'); await p2.fill('#pin', '000000');
  await p2.click('#signin');
  await p2.waitForFunction(() => /wrong|no wallet/i.test(document.getElementById('signin-state').textContent), null, { timeout: 30000 });
  step('a wrong PIN opens nothing', true, await p2.textContent('#signin-state'));
  await p2.fill('#pin', '482913');
  await p2.click('#signin');
  const a2 = await appResult(p2);
  step('another browser, another node: the same wallet by name + PIN', a2.seedSha === a1.seedSha && a2.frontend_pk === `02${nodes[2].key}`, { seedSha: a2.seedSha.slice(0, 16), same: a2.seedSha === a1.seedSha, frontend_pk: a2.frontend_pk.slice(0, 18) });
  await ctx2.close();
  // ---- browser 4, nothing stored: the 24 words alone open the same wallet (the path that trusts nobody) ----
  const ctx4 = await browser.newContext({ ignoreHTTPSErrors: true });
  const p4 = await ctx4.newPage(); watch(p4, 'b4');
  await p4.goto(`${PLACE}/verify.html?node=${encodeURIComponent(nodes[0].base)}`);
  await answerPublisher(p4);
  await p4.click(`#nodes li[data-node="${nodes[0].key}"] button`);
  await p4.waitForSelector('#signin-form:not(.hidden)', { timeout: 30000 });
  // kanban #4415: a second tab of the same browser, ready at the sign-in form before the first opens the wallet
  const p4b = await ctx4.newPage(); watch(p4b, 'b4b');
  await p4b.goto(`${PLACE}/verify.html?node=${encodeURIComponent(nodes[0].base)}`);
  await p4b.waitForFunction(() => document.querySelectorAll('#nodes li').length >= 3, null, { timeout: 30000 });
  await p4b.click(`#nodes li[data-node="${nodes[0].key}"] button`);
  await p4b.waitForSelector('#signin-form:not(.hidden)', { timeout: 30000 });
  await p4.fill('#words-in', words.join(' '));
  await p4.click('#words-go');
  const a4 = await appResult(p4);
  step('the 24 words open the same wallet', a4.seedSha === a1.seedSha, { same: a4.seedSha === a1.seedSha });
  // the same wallet in the second tab while the first runs its app: told so, no app framed (kanban #4415)
  await p4b.fill('#words-in', words.join(' '));
  await p4b.click('#words-go');
  await p4b.waitForFunction(() => /open in another tab/.test(document.getElementById('notice').textContent), null, { timeout: 15000 }).catch(() => {});
  const busy = { notice: await p4b.textContent('#notice'), frames: (await p4b.$$('#app iframe')).length, firstStillIn: (await p4.$$('#app iframe')).length === 1 && p4.url().includes('/verify.html') };
  await p4b.waitForTimeout(500);
  busy.framesLater = (await p4b.$$('#app iframe')).length;
  if (OUT) await p4b.screenshot({ path: join(OUT, '4-same-wallet-second-tab.png'), fullPage: true });
  step('#4415 two tabs, one wallet: the second is told "open in another tab" and frames no app while the first runs it',
    /open in another tab/.test(busy.notice) && busy.frames === 0 && busy.framesLater === 0 && busy.firstStillIn, busy);
  // the first tab leaves for its round (its lock goes with it): the waiting tab now opens the wallet
  await p4.waitForURL(/\/play\//, { timeout: 15000 });
  const a4b = await appResult(p4b);
  step('#4415 when the first tab lets go, the waiting tab opens the same wallet', a4b.seedSha === a1.seedSha && !/open in another tab/.test(await p4b.textContent('#notice')), { same: a4b.seedSha === a1.seedSha });
  await ctx4.close();
  // ---- the page's own directory holds another app than the release: nothing runs (ruling 12713 Q1) ----
  placeTampered = true;
  const ctx5 = await browser.newContext({ ignoreHTTPSErrors: true });
  const p5 = await ctx5.newPage(); watch(p5, 'b5');
  await p5.goto(`${PLACE}/verify.html?node=${encodeURIComponent(nodes[0].base)}`);
  await answerPublisher(p5);
  await p5.click(`#nodes li[data-node="${nodes[0].key}"] button`);
  await p5.waitForSelector('#signin-form:not(.hidden)', { timeout: 30000 });
  await p5.fill('#words-in', words.join(' '));
  await p5.click('#words-go');
  await p5.waitForFunction(() => /Not started/.test(document.getElementById('notice').textContent), null, { timeout: 30000 });
  step('own directory holds another index.html than the release: the app is not started', !(await p5.$('#app iframe')), (await p5.textContent('#notice')).slice(0, 200));
  await ctx5.close(); placeTampered = false;
  // ---- a path-style gateway: no secret field ----
  const ctx3 = await browser.newContext({ ignoreHTTPSErrors: true });
  const p3 = await ctx3.newPage(); watch(p3, 'b3');
  await p3.goto(`${PLACE}/ipfs/bafy${'a'.repeat(52)}/verify.html?node=${encodeURIComponent(nodes[0].base)}`);
  await answerPublisher(p3);
  await p3.click(`#nodes li[data-node="${nodes[0].key}"] button`);
  await p3.waitForFunction(() => /one origin/.test(document.getElementById('signin-state').textContent), null, { timeout: 30000 });
  step('path-style gateway: the pick is checked, no name or PIN field shown', await p3.$eval('#signin-form', (e) => e.className === 'hidden'), await p3.textContent('#signin-state'));
  await ctx3.close();
} catch (e) { step('run', false, String(e && e.stack || e).slice(0, 800)); }
finally { await browser.close(); place.s.close(); for (const n of nodes) n.server.s.close(); }
out.violations = violations;
console.log(JSON.stringify(out, null, 1));
process.exit(out.steps.every((s) => s.ok) && !violations.length ? 0 : 1);
