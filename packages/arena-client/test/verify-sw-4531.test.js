// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4531: the node-origin guard (src/arena-ui/verify-sw.js) serves a /site/ file only when its bytes are the signed list's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, webcrypto } from 'node:crypto';
import vm from 'node:vm';
import { schnorr } from '@noble/curves/secp256k1.js';
import { servedFileHeader } from '../../arena-protocol/src/served-file.js';

const SRC = readFileSync(new URL('../../../src/arena-ui/verify-sw.js', import.meta.url));
const sha = (b) => createHash('sha256').update(b).digest('hex');
const enc = new TextEncoder();
// kanban #4894: the node signs every /site/ answer (x-arena-served-file); the guard serves nothing unsigned
const NODE_SECRET = Uint8Array.from(Buffer.alloc(32, 5));
const NODE = Buffer.from(schnorr.getPublicKey(NODE_SECRET)).toString('hex');
const signedHeader = (path, bytes) => servedFileHeader({ origin: 'https://node.example', path, bodyHash: Buffer.from(sha(bytes), 'hex'), releaseId: Buffer.alloc(32, 1),
  timeMs: Date.now(), nodeKey: schnorr.getPublicKey(NODE_SECRET), sign: (d) => schnorr.sign(d, NODE_SECRET) });

/** The guard in a fake worker scope at https://node.example/site/; `net` path -> bytes the "node" serves. */
function guard(net, csp = "default-src 'none'") {
  const store = new Map();
  const caches = { open: async () => ({ match: async (k) => (store.has(k) ? new Response(store.get(k)[0], { headers: store.get(k)[1] }) : undefined), put: async (k, r) => { store.set(k, [await r.text(), [...r.headers]]); } }) };
  const told = [];
  const self = { ARENA_SW_TEST: true, location: { href: 'https://node.example/site/verify-sw.js', origin: 'https://node.example' }, registration: { scope: 'https://node.example/site/' },
    clients: { matchAll: async () => [{ postMessage: (m) => told.push(m) }] }, addEventListener: () => {} };
  const fetchFn = async (req) => {
    const u = new URL(typeof req === 'string' ? req : req.url);
    const b = net.get(u.pathname.replace('/site/', '') || 'index.html');
    return b ? new Response(b, { status: 200, headers: { 'content-type': 'text/html', ...(csp === null ? {} : { 'content-security-policy': csp }), 'x-arena-served-file': signedHeader(`/site/${u.pathname.replace('/site/', '') || 'index.html'}`, b) } }) : new Response('no', { status: 404 });
  };
  const ctx = vm.createContext({ self, caches, crypto: webcrypto, fetch: fetchFn, Request, Response, Headers, URL, TextEncoder, TextDecoder, atob, DataView, BigInt, Uint8Array, Array, Number, String, Math, Date, JSON, module: { exports: null }, decodeURIComponent });
  vm.runInContext(SRC.toString(), ctx);
  return { sw: ctx.module.exports, told, fetchFn, caches };
}
const listOf = (files) => ['arena-page-hashes/1', "csp default-src 'none'", ...Object.entries(files).map(([p, b]) => `${sha(b)}  ${b.length}  ${p}`)].join('\n') + '\n';
const req = (path, nav = false) => ({ url: `https://node.example/site/${path}`, mode: nav ? 'navigate' : 'cors', destination: nav ? 'document' : 'script' });

test('#4531 guard: configured by the signed list, serves the signed bytes; other bytes, unlisted files and an unconfigured browser are stopped', async () => {
  const files = { 'index.html': enc.encode('<p>app</p>'), 'arena-client.js': enc.encode('x=1'), 'verify-sw.js': SRC };
  const net = new Map(Object.entries(files));
  const { sw, told } = guard(net);
  // before any configuration nothing is served
  // (kanban #5129: a navigation gets no node file but the way through the login page; a file load is refused)
  const none = await sw.answer(req('index.html', true));
  assert.equal(none.headers.get('x-arena-sw'), 'relogin'); assert.match(await none.text(), /Open it through the login page/);
  assert.equal((await sw.answer(req('index.html'))).status, 409);
  // a configuration that names another guard is refused
  await assert.rejects(sw.configure({ list: listOf(files), selfHash: sha(enc.encode('other')), node: NODE }), /not the ones the login page checked/);
  const ok = await sw.configure({ list: listOf(files), release: '2026.2.0-rc.5', selfHash: sha(SRC), node: NODE });
  assert.equal(ok.t, 'arena-sw-ready'); assert.equal(ok.files, 3);
  const a = await sw.answer(req('', true));   // the directory itself is index.html
  assert.equal(a.status, 200); assert.equal(a.headers.get('x-arena-sw'), 'verified'); assert.equal(await a.text(), '<p>app</p>');
  assert.equal(a.headers.get('content-security-policy'), "default-src 'none'", 'the node\'s policy kept');
  // the node changes a file: stopped, a navigation gets the red page, the open pages are told
  net.set('arena-client.js', enc.encode('x=2'));
  const b = await sw.answer(req('arena-client.js'));
  assert.equal(b.status, 409); assert.equal(b.headers.get('x-arena-sw'), 'stopped');
  // kanban #4531: a file verified before is served from this browser's copy (hashed again) - the node's other bytes never reach the page
  net.set('index.html', enc.encode('<p>evil</p>'));
  const c = await sw.answer(req('index.html', true));
  assert.equal(c.status, 200); assert.equal(c.headers.get('x-arena-sw'), 'verified-kept'); assert.equal(await c.text(), '<p>app</p>');
  // and one not kept yet is stopped as before
  const c2 = await sw.answer(req('index.html', true), { files: false });
  assert.equal(c2.status, 409); assert.match(await c2.text(), /not in its signed Bitcoin Arena release/);
  assert.ok(told.some((m) => m.t === 'arena-sw-stop' && m.path === 'arena-client.js'));
  // a file the list does not name
  net.set('extra.js', enc.encode('y'));
  assert.equal((await sw.answer(req('extra.js'))).status, 409);
});

test('#4531 guard: a changed guard script is not installed', async () => {
  const files = { 'index.html': enc.encode('<p>app</p>'), 'verify-sw.js': SRC };
  const net = new Map(Object.entries(files));
  const { sw } = guard(net);
  assert.equal(await sw.installCheck(), true, 'first install: nothing named yet');
  await sw.configure({ list: listOf(files), selfHash: sha(SRC), node: NODE });
  assert.equal(await sw.installCheck(), true, 'the same bytes');
  net.set('verify-sw.js', Buffer.concat([SRC, enc.encode('\n// changed')]));
  await assert.rejects(sw.installCheck(), /changed guard refused/);
});

test('#4531 guard: a kept copy is served without the network, and a tampered copy is refetched', async () => {
  const files = { 'index.html': enc.encode('<p>app</p>'), 'verify-sw.js': SRC };
  const net = new Map(Object.entries(files));
  const g = guard(net);
  let asked = 0; const counting = async (r) => { asked++; return g.fetchFn(r); };
  await g.sw.configure({ list: listOf(files), selfHash: sha(SRC), node: NODE });
  const a = await g.sw.answer(req('index.html', true), { fetcher: counting });
  assert.equal(a.headers.get('x-arena-sw'), 'verified'); assert.equal(asked, 1);
  const b = await g.sw.answer(req('index.html', true), { fetcher: counting });
  assert.equal(b.headers.get('x-arena-sw'), 'verified-kept'); assert.equal(asked, 1, 'no network for a kept file');
  // another page of this origin writes other bytes under the file's key: hashed, refused, fetched again from the node
  const cache = await g.caches.open('arena-verify-files');
  await cache.put(`/site/__sha256/${sha(files['index.html'])}`, new Response('<p>poison</p>'));
  const c = await g.sw.answer(req('index.html', true), { fetcher: counting });
  assert.equal(await c.text(), '<p>app</p>'); assert.equal(asked, 2);
});

// THE LOBBY MAY STAND IN THE LOGIN PAGE'S FRAME (kanban #5414): the guard names the login page's origin in index.html's frame-ancestors, in no other file
const LOGIN = 'https://arena-verify.github.io';
const NODE_CSP = "default-src 'none'; script-src 'self' 'sha256-abc='; frame-ancestors 'none'; base-uri 'none'";
const FRAMED_CSP = `default-src 'none'; script-src 'self' 'sha256-abc='; frame-ancestors ${LOGIN}; base-uri 'none'`;
// `staged`: the login page said the lobby stands in its frame (verify-sw.html, kanban #8110)
async function configured(back, csp = NODE_CSP, staged = undefined) {
  const files = { 'index.html': enc.encode('<p>app</p>'), 'arena-client.js': enc.encode('x=1'), 'play.html': enc.encode('<p>play</p>'), 'verify-sw.js': SRC };
  const g = guard(new Map(Object.entries(files)), csp);
  const conf = (b) => g.sw.configure({ list: listOf(files), selfHash: sha(SRC), node: NODE, back: b, ...(staged === undefined ? {} : { staged }) });
  await conf(back);
  const policy = async (path, nav = true) => (await g.sw.answer(req(path, nav))).headers.get('content-security-policy');
  return { ...g, conf, policy };
}

test('#5414 guard: index.html, also as the directory, may be framed by the login page alone - every other directive and file as they came', async () => {
  const g = await configured(`${LOGIN}/login.html?net=testnet`, NODE_CSP, true);
  assert.equal(await g.policy(''), FRAMED_CSP, 'the directory, fetched');
  const kept = await g.sw.answer(req('index.html', true));
  assert.equal(kept.headers.get('x-arena-sw'), 'verified-kept');
  assert.equal(kept.headers.get('content-security-policy'), FRAMED_CSP, 'the kept copy');
  assert.equal(await g.policy('?returned=ab'), FRAMED_CSP);
  assert.equal(await g.policy('play.html'), NODE_CSP);
  assert.equal(await g.policy('arena-client.js', false), NODE_CSP);
  // the kept copy holds the node's own header: a configuration that names no login page serves it as it came
  await g.conf('https://evil.example/login.html');
  assert.equal(await g.policy('index.html'), NODE_CSP);
});

test('#5414 guard: no login page of ours named - the node\'s frame-ancestors \'none\' stays', async () => {
  for (const back of ['https://evil.example/login.html', 'https://arena-verify.github.io.evil.example/login.html', 'https://localhost:8443/login.html', undefined]) {
    const g = await configured(back, NODE_CSP, true);
    assert.equal(await g.policy('index.html'), NODE_CSP, String(back));
  }
});

test('#5414 guard: a policy without frame-ancestors gets the login page\'s; no policy at all gets that alone', async () => {
  const a = await configured(`${LOGIN}/login.html`, "default-src 'none'", true);
  assert.equal(await a.policy('index.html'), `default-src 'none'; frame-ancestors ${LOGIN}`);
  assert.equal(await a.policy('play.html'), "default-src 'none'");
  const b = await configured(`${LOGIN}/login.html`, null, true);
  assert.equal(await b.policy('index.html'), `frame-ancestors ${LOGIN}`);
});

test('#8110 guard: a lobby that is the page on top keeps the node\'s frame-ancestors none, byte for byte', async () => {
  for (const staged of [undefined, false, 'true', 1]) {
    const g = await configured(`${LOGIN}/login.html?net=testnet`, NODE_CSP, staged);
    assert.equal(await g.policy(''), NODE_CSP, `the directory, fetched, staged ${staged}`);
    const kept = await g.sw.answer(req('index.html', true));
    assert.equal(kept.headers.get('x-arena-sw'), 'verified-kept');
    assert.equal(kept.headers.get('content-security-policy'), NODE_CSP, 'the kept copy');
    assert.equal(await g.policy('?returned=ab'), NODE_CSP);
  }
});

test('#8110 guard: staged in the frame of another origin - the node\'s frame-ancestors stays', async () => {
  const g = await configured('https://evil.example/login.html', NODE_CSP, true);
  assert.equal(await g.policy(''), NODE_CSP);
  assert.equal(await g.policy('?returned=ab'), NODE_CSP);
});

test('#8110 guard: the mark of a staged lobby is kept across a refresh of the release, and no mark appears by one', async () => {
  const key = await webcrypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const pub = Buffer.from(await webcrypto.subtle.exportKey('raw', key.publicKey)).toString('hex');
  for (const staged of [true, undefined]) {
    const files = { 'index.html': enc.encode('<p>app</p>'), 'verify-sw.js': SRC };
    const net = new Map(Object.entries(files));
    const g = guard(net, NODE_CSP);
    await g.sw.configure({ list: listOf(files), selfHash: sha(SRC), node: NODE, back: `${LOGIN}/login.html`, trust: { keys: [pub], threshold: 1 }, ...(staged ? { staged } : {}) });
    const next = { 'index.html': enc.encode('<p>new</p>'), 'verify-sw.js': SRC };
    const list = enc.encode(listOf(next)), sums = enc.encode(`${sha(list)}  PAGE-SHA256SUMS\n`);
    const sigs = enc.encode(`${pub} ${Buffer.from(await webcrypto.subtle.sign({ name: 'Ed25519' }, key.privateKey, sums)).toString('base64')}\n`);
    for (const [k, b] of Object.entries(next)) net.set(k, b);
    const release = { '/release/sums': sums, '/release/sums.sigs': sigs, '/release/page-hashes': list };
    const fetcher = async (r) => { const p = new URL(r.url).pathname; return release[p] ? new Response(release[p]) : g.fetchFn(r); };
    const a = await g.sw.answer(req('index.html', true), { fetcher, files: false });
    assert.equal(await a.text(), '<p>new</p>', 'the newer release was taken');
    assert.equal(a.headers.get('content-security-policy'), staged ? FRAMED_CSP : NODE_CSP);
    const b = await g.sw.answer(req('index.html', true), { fetcher, files: false });
    assert.equal(b.headers.get('content-security-policy'), staged ? FRAMED_CSP : NODE_CSP, 'and from the kept configuration');
  }
});

test('#5414 guard and page hold the same list of login origins', () => {
  const list = (text, re) => { const m = re.exec(text); assert.ok(m, String(re)); return m[1].split(',').map((s) => s.trim()).sort(); };
  const page = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
  assert.deepEqual(list(SRC.toString(), /const LOGINS = \[([^\]]*)\];/), list(page, /return \[('https:[^\]]*)\]\.indexOf\(x\.origin\)/));
});

// THE GUARD'S OWN PAGES IN THE LOGIN PAGE'S FRAME (kanban #5414): the login page is the page on top - the way back goes there, never into the frame
const ASK = { t: 'arena-stage/1', ask: 'login', why: 'guard' };
const OK = { t: 'arena-stage-answer/1', ask: 'login', ok: true };
/** The relogin page's inline script in a made window: `framed` it stands in another page's frame, `last` the brake's stamp; wait() runs the made timers. */
async function wayBack({ back = `${LOGIN}/login.html?net=testnet`, framed = true, last = 0, now = 1_000_000 } = {}) {
  const page = await guard(new Map()).sw.answer(req('', true));
  assert.equal(page.headers.get('x-arena-sw'), 'relogin');
  const script = /<script>([\s\S]*?)<\/script>/.exec(await page.text())[1];
  const went = [], sent = [], links = [], timers = new Map(), heard = [], ss = new Map(last ? [['arena.relogin.guard.at', String(last)]] : []);
  const sentence = { hidden: true, append: (...n) => links.push(...n.filter((x) => typeof x === 'object')) };
  const window = { addEventListener: (type, f) => { if (type === 'message') heard.push(f); } };
  window.parent = framed ? { postMessage: (m, to) => sent.push([JSON.parse(JSON.stringify(m)), to]) } : window;
  let timer = 0;
  vm.runInContext(script, vm.createContext({ window, location: { replace: (u) => went.push(u) }, document: { getElementById: () => sentence, createElement: () => ({ style: {} }) },
    localStorage: { getItem: (k) => (k === 'arena.login.back' ? back : null) }, sessionStorage: { getItem: (k) => (ss.has(k) ? ss.get(k) : null), setItem: (k, v) => ss.set(k, v) },
    setTimeout: (f) => { timers.set(++timer, f); return timer; }, clearTimeout: (id) => timers.delete(id), Date: { now: () => now }, URL }));
  const wait = () => { for (const [id, f] of [...timers]) { timers.delete(id); f(); } };
  const say = (data, origin = LOGIN, source = window.parent) => { for (const f of heard) f({ data, origin, source }); };
  const topLinks = () => links.map((a) => [a.href, a.target]);
  return { back, went, sent, sentence, topLinks, ss, wait, say };
}

test('#5414 guard, framed: a lost list asks the login page on top for the sign-in and never loads it inside the frame', async () => {
  const p = await wayBack();
  assert.deepEqual(p.sent, [[ASK, LOGIN]]);
  assert.deepEqual(p.went, []);
  assert.equal(p.ss.get('arena.relogin.guard.at'), '1000000', 'the brake is set');
  p.say(OK);
  p.wait();
  assert.equal(p.sentence.hidden, true, 'answered: the login page takes the frame away');
  assert.deepEqual(p.topLinks(), []);
});

test('#5414 guard, framed: no answer of the login page - the sentence and a link that opens it as the page', async () => {
  const p = await wayBack();
  // none of these is the login page's yes
  p.say(OK, 'https://node.example');
  p.say(OK, LOGIN, {});
  p.say({ ...OK, ok: false, why: 'reason' });
  p.say(null);
  assert.equal(p.sentence.hidden, true, 'still waiting');
  p.wait();
  assert.equal(p.sentence.hidden, false);
  assert.deepEqual(p.topLinks(), [[p.back, '_top']]);
  assert.deepEqual(p.went, []);
});

test('#5414 guard, framed, asked less than a minute ago: no message - the sentence and the link at once', async () => {
  const p = await wayBack({ last: 1_000_000 - 30_000 });
  assert.deepEqual(p.sent, []);
  assert.deepEqual(p.went, []);
  assert.equal(p.sentence.hidden, false);
  assert.deepEqual(p.topLinks(), [[p.back, '_top']]);
});

test('#5414 guard, as the top page: the login page replaces it as before, no message', async () => {
  const p = await wayBack({ framed: false });
  assert.deepEqual(p.went, [p.back]);
  assert.deepEqual(p.sent, []);
  p.wait();
  assert.equal(p.sentence.hidden, true);
});

test('#5414 guard: a kept address of another origin is neither told, loaded nor linked, framed or not', async () => {
  for (const framed of [true, false]) {
    for (const back of ['https://evil.example/login.html', `${LOGIN}.evil.example/login.html`, 'javascript:alert(1)', '']) {
      const p = await wayBack({ back, framed });
      p.wait();
      assert.deepEqual([p.sent, p.went, p.topLinks()], [[], [], []], `${framed} ${back}`);
      assert.equal(p.sentence.hidden, false);
    }
  }
});

test('#5414 guard: the login page\'s link on the stopped and on the no-answer page opens as the page, not inside the frame', async () => {
  const back = `${LOGIN}/login.html`;
  const files = { 'index.html': enc.encode('<p>app</p>'), 'verify-sw.js': SRC };
  const net = new Map(Object.entries(files));
  const { sw } = guard(net);
  await sw.configure({ list: listOf(files), selfHash: sha(SRC), node: NODE, back });
  const down = await sw.answer(req('index.html', true), { fetcher: async () => new Response('x', { status: 502 }) });
  assert.equal(down.headers.get('x-arena-sw'), 'unreachable');
  assert.match(await down.text(), /<a [^>]*href="https:\/\/arena-verify\.github\.io\/login\.html" target="_top">Open the login page<\/a>/);
  net.set('index.html', enc.encode('<p>evil</p>'));
  const stopped = await sw.answer(req('index.html', true));
  assert.equal(stopped.headers.get('x-arena-sw'), 'stopped');
  assert.match(await stopped.text(), /<a [^>]*href="https:\/\/arena-verify\.github\.io\/login\.html#arena-evidence=[^"]*" target="_top">Back to the login page<\/a>/);
});
