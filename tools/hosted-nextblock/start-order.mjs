#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE BUILT NEXT BLOCK IN A REAL BROWSER, WITH ITS FILES AND ITS ROUND COMING IN EITHER ORDER (kanban #6074, live round efb1699d: Unity up before the round was read, no core, FORFEIT).
// The package's own page, shell, Unity build and core; only the seats are a stand-in inside the page (the round, the entry, a session that counts what the bridge hands it).
//     PLAYWRIGHT_CORE=<path to its index.mjs> node tools/hosted-nextblock/start-order.mjs <hosted-v<N> folder> [case ...]
// Cases: fast (files at once, the round 8 s later), late1, late3 (1 and 3 s later), slow (the round at once, the data file 8 s later), refused (the round's read fails), reloadfast, reloadslow
// (the tab loaded again in mid-run, 1 s after the round's start: the bridge takes a run back only then), silent, reloadsilent (the first seat takes every connection and never answers; the round is read by the library's own joinFromQuery). BROWSER=webkit for WebKit.
// slow<N>, ahead<N>: the device's clock N seconds behind or ahead of the seats' (slow40, ahead40, ahead600, or any number); jump: right at the load, 10 minutes ahead 3 s into the run.
// sleep: 4 s after the load, before the start, the device sleeps 40 s (its count of ms stands still) and wakes without network for 5 s; sleepold: the same, and one seat's answer to the ask from
// before the sleep comes 4 s after the network; lateanswers: a right clock, and every answer about the time takes 8 s.
// aheadlate: 40 s ahead, and no seat says a time until 5 s into the run (which began too early): the correction comes in mid-run, and the ticks and marks must go on,
// ahead600mute, reload600mute: 10 minutes ahead, and the first ask for the time fails, at the first load or at the reload in mid-run: the run must begin, or be taken back.
// aheadwait: 40 s ahead, the time comes only while the game waits for the start: the run begins with the round; aheadsoon: the same with the start, by the
// device's clock, already over. For aheadlate:
// with no second countdown (the game shows one whenever the page's time lies before the start).
// nomodels: the detailed models (ServerData/, 33 MB, fetched one after the other once the game is up) never come: the run begins, its marks go on for 45 s, and the tab stays where it is.
// Every case that plays also has a time: a mark is refused 1,500 ticks (25 s) behind the round's clock.
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodeRoundContract, roundId } from '../../packages/arena-protocol/src/contracts.js';
import { fromHex, toHex } from '../../packages/arena-protocol/src/hash.js';
import { identityAtDigest, identityUrlKey } from '../../packages/arena-protocol/src/identity-proof.js';
import { schnorr } from '@noble/curves/secp256k1.js';
const [dir, ...want] = process.argv.slice(2), pw = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const hosted = JSON.parse(readFileSync(join(dir, 'hosted.json'), 'utf8')), byHash = new Map(hosted.assets.map((a) => [a.hash, a])), html = readFileSync(join(dir, 'client.html'));
const files = JSON.parse(/<script id="nb-files"[^>]*>(.*?)<\/script>/s.exec(html)[1]), dataHash = [files.build.data, files.build.dataAstc].map((x) => x.split('/').at(-1)), TYPE = { js: 'text/javascript', json: 'application/json' };
// a round's real bytes, so that the library's own read (the answer's hash is the round's id) takes them
const contractHex = /CONTRACT_HEX = '([0-9a-f]+)'/.exec(readFileSync(new URL('../../packages/arena-client/test/page-collect-other-seeds.test.js', import.meta.url), 'utf8'))[1], R = toHex(roundId(decodeRoundContract(fromHex(contractHex))));
const secrets = [1, 2, 3, 4, 5, 6, 7].map((n) => new Uint8Array(32).fill(n)), nodes = secrets.map((x) => toHex(schnorr.getPublicKey(x)));
const models = new Set(Object.entries(files.paths).filter(([p]) => p.startsWith('ServerData/')).map(([, a]) => a.split('/').at(-1)));
let dataMs = 0, noModels = false, modelsAsked = 0; const server = createServer(async (req, res) => {
  const p = new URL(req.url, 'http://x').pathname, a = byHash.get(p.split('/').at(-1));
  if (p.startsWith('/play/')) { res.writeHead(200, { 'content-type': 'text/html' }); res.end(html); return; }
  // a seat's own answer to GET /identity?nonce=&url= (server.js): its clock, signed over the asker's nonce
  if (p.startsWith('/seat-identity/')) { const q = new URL(req.url, 'http://x').searchParams, i = Number(p.split('/')[2]) - 1, time = Math.floor((Date.now() + Number(q.get('slept') || 0)) / 1000), url = identityUrlKey(q.get('url'));
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ node: nodes[i], nonce: q.get('nonce'), url, time, urlSig: toHex(schnorr.sign(identityAtDigest(fromHex(q.get('nonce')), url, time), secrets[i])) })); return; }
  if (!a) { res.writeHead(404); res.end(); return; }
  if (models.has(a.hash)) { modelsAsked++; if (noModels) return; }
  if (dataHash.includes(a.hash) && dataMs) await new Promise((ok) => setTimeout(ok, dataMs));
  res.writeHead(200, { 'content-type': TYPE[a.type] || 'application/octet-stream', 'cache-control': 'public, max-age=31536000, immutable' }); res.end(readFileSync(join(dir, a.file)));
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok)); const base = `http://127.0.0.1:${server.address().port}`;
/** Runs in the page before any of its scripts: the seats' side. */
function seats({ core, readMs, refuse, silent, startIn, R, contractHex, nodes, off, jump, sleep, old, slowly, mute }) {
  // THE DEVICE'S CLOCK, off by `off`; the seats' side below goes by the right one, also after a reload, when this runs twice in one page
  const D = window.RIGHT_DATE || (window.RIGHT_DATE = window.Date); let slept = 0, away = false; const now = () => D.now() + slept; let shift = off || 0; if (sleep) setTimeout(() => { slept = sleep; away = true; setTimeout(() => { away = false; }, 5000); }, 4000); window.Date = class Date extends D { constructor(...a) { if (a.length) super(...a); else super(now() + shift); } static now() { return now() + shift; } }; window.JUMP = () => { shift += jump || 0; };
  const E = 'cd'.repeat(32), T = (window.TOLD = { ticks: 0, drains: 0, marks: [], lags: [], resumed: 0, hashes: [] }), wait = (ms) => new Promise((ok) => setTimeout(ok, ms)), again = !!sessionStorage.getItem('arena.handoff.' + R) || window.SEEN > 0;
  if (!sessionStorage.getItem('start')) sessionStorage.setItem('start', String(now() + startIn)); const start = Number(sessionStorage.getItem('start'));
  let real; Object.defineProperty(window, 'ARENACLIENT', { configurable: true, get: () => real, set: (C) => {
    real = C; const hers = C.joinFromQuery; const hex = (x) => C.fromHex(x), round = { startTimeMs: BigInt(start), blockTicks: 4920, entryCloseMs: 0n, simCoreHash: hex(core), nodes: [] }, entry = { roundId: hex(R), joinTick: 0, stakeMsat: 100000n, sessionPubkey: null };
    const bonds = [1, 2, 3].map((n) => ({ nbNode: `n${n}` })), committee = [1, 2, 3, 4, 5, 6, 7].map((n) => ({ node: nodes[n - 1], endpoint: `https://s${n}.example` }));
    const h = { round: R, entry: E, game: 'g', session: '302e020100300506032b657004220420' + '11'.repeat(32), hoster: nodes[0], rank: 1, committee, expires: start + 82000 + 3600000, name: 'player', back: location.origin };
    Object.assign(C, { handoffDecode: (f, o) => ((o && o.nowMs !== undefined ? o.nowMs : Date.now()) > h.expires ? { ok: false, why: 'the handoff has expired: the round is over' } : { ok: true, handoff: h }), handoffEncode: () => 'arena-handoff=x', handoffHosterFetch: async () => { T.moved = (T.moved || 0) + 1; throw new Error('no other hoster here'); }, roundId: () => hex(R), entryId: () => hex(E), roundCoreHex: () => core, roundEndMs: () => start + 90000,
      sharesNeededFor: () => 5, runTicksForEntry: (j, n) => n - j, fetchGames: async () => { await wait(readMs); if (refuse) throw new Error('no seat of the round answered'); return { games: [{ id: 'g' }] }; },
      joinFromQuery: async (q) => ({ ...(silent ? await hers(q) : {}), round, nodes: committee.map((c) => c.endpoint), advert: {}, chain: { headers: [{}, {}], bonds } }), decodeEntryContract: () => entry, worldSeedFor: async () => ({ seedWord: 12345, slot: 0, agreed: 7, randomness: hex(R) }),
      watchGhosts: () => null, secureTranscript: async () => ({ safe: false, holders: [], need: 5, why: 'a stand-in' }), handoffReturnUrl: () => location.href,
      catchUpCore: (k, st, t) => { let n = 0; for (const b of t.batches) for (const w of b.ticks) { k.step(st, ...w, 0); n++; } return n; } });
    C.Client.at = async (d, { core: k }) => ({ base: 'https://s1.example', homeNode: 'n1', state: 'ready', peers: [], publishing: null, joinedEntry: entry, get offered() { return T.ticks; }, get nextTick() { return T.ticks; }, held: 0, marksSent: 0, async connectFirst() { return this; }, async openRound() { return hex(R); }, async join() { return hex(E); },
      setRound() { T.begun = now(); T.startedLate = now() - start; T.begunAt = now(); }, async resumeAfterReload() { T.resumed = now(); return { nextTick: 60, batches: 1, receipts: 5, live: true, witnessed: 5, transcript: { batches: [{ ticks: Array.from({ length: 60 }, () => [0, 0, 0, 0, 0]) }] } }; }, runOver: () => false, record() { if (!T.begun && !T.resumed) return false; T.ticks++; if (jump && T.ticks === 180) window.JUMP(); return true; }, drain() { T.drains++; return null; },
      markNow(x, tick) { if (!T.begun && !T.resumed) return null; T.marks.push(tick); T.lags.push(now() - start - tick * 1000 / 60); T.hashes.push(String(x).slice(0, 16)); return null; }, coreWord: () => null, submitTape() {}, submitLoad() {}, submitSample() {}, status: () => 'a stand-in', endingLine: () => '', over: false, ended: false, close() {}, reconnect: async () => null, watch: async () => 'watching 0', leave() {} });
    // the entry names the session's key: read off the handoff's as the shell does
    entry.sessionPubkey = new Uint8Array(32); crypto.subtle.importKey('pkcs8', hex(h.session), { name: 'Ed25519' }, true, ['sign']).then((k) => crypto.subtle.exportKey('jwk', k)).then((j) => { entry.sessionPubkey = Uint8Array.from(atob(j.x.replace(/-/g, '+').replace(/_/g, '/') + '='), (c) => c.charCodeAt(0)); });
  } });
  const f0 = window.fetch.bind(window); window.fetch = (u, o) => { const s = String((u && u.url) || u), m = /^https:\/\/s\d\.example(\/[a-z-]*)/.exec(s); if (!m) return f0(u, o);
    if (silent && s.startsWith('https://s1.') && m[1] !== '/bond') return new Promise((ok, no) => { const g = o && o.signal; if (g) g.addEventListener('abort', () => no(g.reason)); });
    if (m[1] === '/census') return Promise.resolve(new Response('{"entries":[]}'));
    if (m[1] === '/round') return Promise.resolve(new Response(real.fromHex(contractHex)));
    if (m[1] === '/entry') return Promise.resolve(new Response(new Uint8Array([1]))); if (away) return Promise.reject(new TypeError('Failed to fetch'));
    if (m[1] === '/identity' && mute && (mute === true ? !(T.ticks > 300) : performance.now() < mute)) return Promise.resolve(new Response('', { status: 503 }));
    if (m[1] === '/identity') { const got = f0(`/seat-identity/${s[9]}${new URL(s).search}&slept=${slept}`); return slowly ? got.then((x) => wait(slowly).then(() => x)) : old && s[9] === '7' && !slept ? got.then((x) => wait(13000).then(() => x)) : got; }
    // a seat takes the read's signature within 5 minutes of its own clock (inputs-read.js)
    if (m[1] === '/transcript' && Math.abs(Number(String((o && o.headers || {})['x-arena-inputs-read']).split(':')[1]) - now()) > 300000) return Promise.resolve(new Response('', { status: 403 }));
    if (m[1] === '/transcript') return Promise.resolve(new Response('', { headers: { 'x-ticks': again ? '60' : '0' } })); if (m[1] === '/hosting') return Promise.resolve(new Response('ok')); return Promise.resolve(new Response('', { status: 404 })); };
}
const CASES = { fast: { readMs: 8000, data: 0 }, late1: { readMs: 1000, data: 0 }, late3: { readMs: 3000, data: 0 }, silent: { readMs: 0, data: 0, silent: true, startIn: 3000 }, slow40: { off: -40000 }, ahead40: { off: 40000 }, ahead600: { off: 600000 }, jump: { jump: 600000, marks: 6 }, sleep: { sleep: 40000, startIn: 60000 }, ahead600mute: { off: 600000, mute: 1500 }, aheadwait: { off: 40000, mute: 8000, startIn: 60000 }, aheadsoon: { off: 40000, mute: 3000, startIn: 25000 }, reload600mute: { off: 600000, mute: 1500, reload: true }, nomodels: { nomodels: true, marks: 45, readMs: 0, data: 0, startIn: 8000 }, aheadlate: { off: 40000, mute: true, marks: 20 }, sleepold: { sleep: 40000, old: true, startIn: 60000 }, lateanswers: { slowly: 8000, startIn: 20000 }, reloadsilent: { readMs: 0, data: 0, silent: true, reload: true }, slow: { readMs: 0, data: 8000 }, refused: { readMs: 5000, data: 0, refuse: true }, reloadfast: { readMs: 8000, data: 0, reload: true }, reloadslow: { readMs: 0, data: 8000, reload: true } };
const b = process.env.BROWSER === 'webkit' ? await pw.webkit.launch({ headless: true }) : await pw.chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=metal', '--ignore-gpu-blocklist'] }); let bad = 0;
for (const x of want) { const m = /^(slow|ahead)(\d+)$/.exec(x); if (m && !CASES[x]) CASES[x] = { off: (m[1] === 'slow' ? -1000 : 1000) * Number(m[2]) }; }
for (const k of Object.values(CASES)) if (k.off || k.jump || k.sleep || k.slowly) Object.assign(k, { readMs: 0, data: 0, startIn: k.startIn || (k.reload ? 12000 : k.mute === true ? 30000 : 8000), exact: k.mute !== true && !k.reload });
for (const [name, k] of Object.entries(CASES)) { if (want.length && !want.includes(name)) continue;
  const ctx = await b.newContext({ viewport: { width: 900, height: 600 } }), p = await ctx.newPage(), said = [], t0 = Date.now(); dataMs = k.reload ? 0 : k.data; noModels = !!k.nomodels; modelsAsked = 0;
  p.on('console', (m) => said.push(`${((Date.now() - t0) / 1000).toFixed(1)}s ${m.text().slice(0, 200)}`)); p.on('pageerror', (e) => said.push(`PAGEERROR ${String(e).slice(0, 200)}`));
  const inject = (readMs, silent, mute) => p.addInitScript(seats, { core: files.core, readMs, refuse: k.refuse, silent, startIn: k.startIn || (k.reload ? 12000 : 20000), R, contractHex, nodes, off: k.off, jump: k.jump, sleep: k.sleep, old: k.old, slowly: k.slowly, mute });
  if (k.reload) { await p.addInitScript(() => { window.SEEN = Number(sessionStorage.getItem('loads') || 0); sessionStorage.setItem('loads', String(window.SEEN + 1)); }); await inject(0, false); } else await inject(k.readMs, k.silent, k.mute);
  await p.goto(`${base}/play/${R}#x`); const until = async (f, ms, x) => { const e = Date.now() + ms; while (Date.now() < e) { if (await p.evaluate(f, x).catch(() => false)) return true; await p.waitForTimeout(100); } return false; };
  if (k.reload) { await until(() => window.TOLD && window.TOLD.marks.length >= 1, 60000); await until(() => Date.now() > Number(sessionStorage.getItem('start')) + 1000, 60000); dataMs = k.data; await inject(k.readMs, k.silent, k.mute); await p.reload(); }
  await until(k.refuse ? () => false : (n) => window.TOLD && window.TOLD.marks.length >= n, k.refuse ? 20000 : 75000, k.marks || 2);
  // the line at the bottom says "playing" once the round has begun (v15's stands at "loading 100 %")
  const window0 = (x) => x.told.begunAt && Date.now() > x.told.begunAt + 1000; const o = await p.evaluate(async () => ({ told: window.TOLD, startsIn: window.ARENA_ROUND ? Number(window.ARENA_ROUND.startTimeMs) - Date.now() : null, library: !window.NB_HOSTED.seatsClock || ['verifyIdentityAt', 'certifiedPriceSampleId', 'certifiedPriceTapeId', 'sharesNeededFor', 'toHex'].every((f) => typeof window.ARENACLIENT[f] === 'function'), census: !window.NB_HOSTED.jsonHeard || await window.NB_HOSTED.jsonHeard(new Response('{"entries":["é"]}'), () => {}).then((j) => j.entries[0] === 'é', () => false), unity: !!window.unityInstance, core: !!(window.unityInstance && window.unityInstance.Module.arenaCore), line: document.getElementById('nb-say').textContent })), noCore = said.filter((x) => /core bundle not loaded|no core answered/.test(x)).length;
  const ok = !noCore && o.library && o.census && (!k.nomodels || (!o.told.moved && modelsAsked > 0)) && (k.mute !== true || o.startsIn <= 0) && (k.refuse || k.mute === true || !window0(o) || / · playing$/.test(o.line)) && (k.refuse ? !o.unity && /^Not played: no seat of the round answered/.test(o.line) : o.core && o.told.marks.length >= 2 && new Set(o.told.hashes).size >= 2 && o.told.lags[0] < 25000 && (!k.exact || Math.abs(o.told.startedLate) < 2500) && o.told.lags.every((x) => (k.mute === true || x > -2500) && x < 25000) && o.told.marks.length >= (k.marks || 2) && (!k.reload || o.told.resumed > 0)); if (!ok) bad++;
  console.log(`${ok ? 'GREEN' : 'RED  '} ${name}: Unity up ${o.unity}, core ${o.core}, "no core" said ${noCore} times, ticks driven ${o.told.ticks}, marks at ${o.told.marks.slice(0, k.marks || 3)}, the first ${(o.told.lags[0] / 1000).toFixed(1)} s behind the clock${o.told.startedLate === undefined ? '' : `, the run began ${(o.told.startedLate / 1000).toFixed(1)} s after the round`}${k.mute ? `, the page's time ${(-o.startsIn / 1000).toFixed(1)} s after the start` : ''}${k.nomodels ? `, models asked for ${modelsAsked} times, tab moved ${o.told.moved || 0} times` : ''}${k.reload ? `, taken back ${o.told.resumed > 0}` : ''}; the page says: ${o.line}`);
  for (const x of said.filter((y) => /Unity is up|bonds from|core bundle|no core|waiting for the round|Not played|resumed at|run began|PAGEERROR|world seed|session:|clock is|clock stays/.test(y))) console.log(`      ${x}`); await ctx.close(); }
await b.close(); server.close(); process.exit(bad ? 1 : 0);
