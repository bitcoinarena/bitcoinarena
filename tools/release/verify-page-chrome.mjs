#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE VERIFY PAGE IN A REAL CHROME (kanban #3998, #3930 step 6, spec §24C.3 (A)): three https origins on this machine - the place that serves
// verify.html (with the bundle's strict policy put in as the build puts it), a node serving a release signed 2 of 3 by a test publisher,
// and a node's page that frames verify.html#check and sends it its files - and Google Chrome driven by Playwright. Measured: an honest
// node's page "match", an outdated release (a newer signed offer) "outdated" with the newest named, another publisher's build
// "foreign-publisher", a changed file "mismatch" with the file and both hashes, the sentence that it proves nothing against an operator who
// wants to deceive, and no policy violation.
//
//     PLAYWRIGHT_DIR=<dir holding node_modules/playwright> node tools/release/verify-page-chrome.mjs [<out dir for screenshots>]
import { createRequire } from 'node:module';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, mkdirSync } from 'node:fs';
import https from 'node:https';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const { pageHashesText, pagePointerText } = await import(join(ROOT, 'packages/arena-node/src/app-bundle.js'));
const { bundleCsp, withPolicyMeta } = await import(join(ROOT, 'tools/release/page-bundle.mjs'));
const pubs = await import(join(ROOT, 'packages/arena-installer/src/release-publishers.js'));
const require = createRequire(join(process.env.PLAYWRIGHT_DIR || join(process.env.HOME, 'wf1489/smoke-pw'), 'package.json'));
const { chromium } = require('playwright');
const OUT = process.argv[2] || mkdtempSync(join(tmpdir(), 'verify-chrome-'));
mkdirSync(OUT, { recursive: true });
const sha = (b) => createHash('sha256').update(b).digest('hex');

// a self-signed certificate for 127.0.0.1 and localhost (Chrome is told to accept it)
const certDir = mkdtempSync(join(tmpdir(), 'verify-cert-'));
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=localhost', '-days', '1', '-keyout', join(certDir, 'k.pem'), '-out', join(certDir, 'c.pem')], { stdio: 'ignore' });
const TLS = { key: readFileSync(join(certDir, 'k.pem')), cert: readFileSync(join(certDir, 'c.pem')) };
const serve = (handler) => new Promise((r) => { const s = https.createServer(TLS, handler); s.listen(0, '127.0.0.1', () => r({ s, port: s.address().port })); });

// two publishers: the one in the player's list, and another
const publisher = (name) => {
  const keys = [0, 1, 2].map(() => generateKeyPairSync('ed25519'));
  const raw = keys.map((k) => k.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex'));
  const entry = pubs.entryOf({ name, genesis: { threshold: 2, keys: raw }, sources: ['https://pub.example/latest.json'] });
  return { entry, sigs: (bytes, n = 2) => keys.slice(0, n).map((k, i) => `${raw[i]} ${sign(null, bytes, k.privateKey).toString('base64')}`).join('\n') + '\n',
    sig1: (bytes) => sign(null, bytes, keys[2].privateKey).toString('base64') };
};
const TRUSTED = publisher('Test publisher 3998'), OTHER = publisher('Someone else');

// the release a node serves
const FILES = { 'verify.html': '<!doctype html><html><head><title>v</title></head><body>v</body></html>', 'index.html': '<!doctype html><html><head><title>a</title></head><body>a</body></html>',
  'assets/a.js': 'console.log("a")\n', 'assets/b.css': 'body{margin:0}\n' };
const list = pageHashesText({ csp: "default-src 'none'", files: FILES });
const bundle = sha(list);
const pointer = pagePointerText({ publisher: TRUSTED.entry.id, version: '2026.2.0', seq: 7, places: ['https://arena-verify.github.io/'], cid: `b${'a'.repeat(58)}`, bundle });
const sums = Buffer.from(`${bundle}  PAGE-SHA256SUMS\n${sha(pointer)}  PAGE-POINTER\n${sha('node')}  arena-node.tar.gz\n`);
const state = { signer: TRUSTED, latest: '2026.2.0' };
const CORS = { 'access-control-allow-origin': '*' };
const node = await serve((req, res) => {
  const u = new URL(req.url, 'https://x');
  const send = (b, t = 'text/plain') => { res.writeHead(200, { 'content-type': t, ...CORS }); res.end(b); };
  if (u.pathname === '/release/running') return send(JSON.stringify({ version: '2026.2.0', publisher: state.signer.entry.id, bundle }), 'application/json');
  if (u.pathname === '/release/sums') return send(sums);
  if (u.pathname === '/release/sums.sigs') return send(state.signer.sigs(sums));
  if (u.pathname === '/release/page-hashes') return send(list);
  if (u.pathname === '/release/pointer' && u.searchParams.get('publisher') === TRUSTED.entry.id) return send(pointer);
  const offer = Buffer.from(JSON.stringify({ version: state.latest, commit: 'c' }));
  if (u.pathname === '/release/latest.json') return send(offer, 'application/json');
  if (u.pathname === '/release/latest.json.sig') return send(state.signer.sig1(offer));
  const m = /^\/app\/[0-9a-f]{64}\/(.+)$/.exec(u.pathname);
  if (m && FILES[m[1]] !== undefined) return send(FILES[m[1]]);
  res.writeHead(404, CORS); res.end();
});
// the place: verify.html with the bundle's strict policy as its first <head> element, as page-bundle.mjs builds it
const source = { 'verify.html': readFileSync(join(ROOT, 'src/arena-ui/verify.html')) };
const verifyHtml = withPolicyMeta(source, bundleCsp(source))['verify.html'];
const place = await serve((req, res) => {
  if (new URL(req.url, 'https://x').pathname !== '/verify.html') { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(verifyHtml);
});
const NODE = `https://127.0.0.1:${node.port}`, CHECKER = `https://localhost:${place.port}/verify.html#check`;
// a node's page: frames the checker, sends it the files it runs (tampered on ?tamper=1), shows the answer
const pageHtml = (tamper) => `<!doctype html><html><head><title>node page</title></head><body><iframe id=f src="${CHECKER}" width=700 height=420></iframe><script type=module>
const b64 = (s) => btoa(unescape(encodeURIComponent(s)));
let ready = false, files = null, sent = false;
const send = () => { if (!ready || !files || sent) return; sent = true; document.getElementById('f').contentWindow.postMessage({ t: 'arena-check/1', node: '${NODE}', running: { version: '2026.2.0', publisher: null, sums: null, bundle: '${bundle}' }, files }, '*'); };
addEventListener('message', (e) => {
  if (e.data && e.data.t === 'arena-check-ready/1') { ready = true; send(); }
  if (e.data && e.data.t === 'arena-check-result/1') window.__result = e.data;
});
const got = [];
for (const p of ['verify.html', 'index.html', 'assets/a.js', 'assets/b.css']) got.push({ path: p, bytes: b64(await (await fetch('${NODE}/app/${bundle}/' + p)).text()) });
${tamper ? "got[2].bytes = b64('console.log(\"changed\")\\n');" : ''}
files = got; send();
</script></body></html>`;
const parent = await serve((req, res) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(pageHtml(new URL(req.url, 'https://x').searchParams.get('tamper') === '1')); });

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--ignore-certificate-errors'] });
const ctx = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 760, height: 480 } });
const violations = [];
const out = {};
try {
  // the player's list holds the test publisher (the first-run question's answer, kept at the verify page's origin)
  const setup = await ctx.newPage();
  setup.on('console', (m) => { if (/Content Security Policy|Refused/i.test(m.text())) violations.push(m.text()); });
  await setup.goto(`https://localhost:${place.port}/verify.html`);
  await setup.evaluate((j) => localStorage.setItem('arena.verify.publishers', j), JSON.stringify({ format: pubs.PUBLISHERS_FORMAT, follow: null, auto_update: false, publishers: [TRUSTED.entry] }));
  out.homeText = (await setup.textContent('body')).replace(/\s+/g, ' ').trim().slice(0, 200);
  await setup.close();
  const run = async (name, { tamper = false } = {}) => {
    const page = await ctx.newPage();
    const logs = [];
    page.on('console', (m) => { logs.push(m.text()); if (/Content Security Policy|Refused/i.test(m.text())) violations.push(`${name}: ${m.text()}`); });
    page.on('pageerror', (e) => logs.push(`pageerror ${e.message}`));
    await page.goto(`https://127.0.0.1:${parent.port}/?tamper=${tamper ? 1 : 0}`);
    try { await page.waitForFunction(() => window.__result, null, { timeout: 30000 }); }
    catch (e) { const fr = page.frames().map((f) => f.url()); throw new Error(`${name}: no answer in 30 s; frames ${fr.join(', ')}; console ${logs.join(' | ').slice(0, 1500)}`); }
    const r = await page.evaluate(() => window.__result);
    const frame = page.frames().find((f) => f.url().startsWith(`https://localhost:${place.port}/`));
    const shown = (await frame.textContent('#check')).replace(/\s+/g, ' ').trim();
    await page.screenshot({ path: join(OUT, `${name}.png`) });
    await page.close();
    out[name] = { result: r.result, release: r.release, newest: r.newest, files: r.files, why: r.why || null, shown };
  };
  await run('honest');
  state.latest = '2026.2.1'; await run('outdated'); state.latest = '2026.2.0';
  state.signer = OTHER; await run('foreign'); state.signer = TRUSTED;
  await run('changed-file', { tamper: true });
} finally { await browser.close(); for (const x of [node, place, parent]) x.s.close(); }
const sentence = 'This checked the code this page sent. It finds mistakes - an outdated or broken page, another publisher\'s build. It cannot detect an operator who wants to deceive you. To sign in, use Verify & sign in.';
const expect = { honest: 'match', outdated: 'outdated', foreign: 'foreign-publisher', 'changed-file': 'mismatch' };
const verdicts = Object.entries(expect).map(([k, v]) => ({ case: k, want: v, got: out[k].result, sentence: out[k].shown.includes(sentence), ok: out[k].result === v && out[k].shown.includes(sentence) }));
console.log(JSON.stringify({ chrome: true, out: OUT, verdicts, details: out, violations }, null, 1));
process.exit(verdicts.every((v) => v.ok) && !violations.length ? 0 : 1);
