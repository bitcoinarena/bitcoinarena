// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE PANEL "LOGIN WITH NOSTR" (kanban #7855): src/verify-nostr.js with the real login module, a relay and signers whose answers each case decides,
// and elements for exactly the ids the page's template has. Every case also holds the owner's rule of 2026-12-28 (`watch`): while a login runs its bar
// is on the screen, says what is going on and never goes back.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { WebSocketServer } from 'ws';
import { generateSecretKey, getPublicKey, finalizeEvent } from 'nostr-tools/pure';
import * as nip19 from 'nostr-tools/nip19';
import * as nip44 from 'nostr-tools/nip44';
import { SimplePool } from 'nostr-tools/pool';
import * as lib from '../nostr/nostr-login.js';
import { nostrFlow, nostrPanel, bunkerRefusal, nostrWords, qrPicture } from '../src/verify-nostr.js';

const { SEED_KIND, SEED_D, localSigner, derivedSeed } = lib;
const hex = (b) => Buffer.from(b).toString('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, what, ms = 8000) => { for (const t = Date.now(); Date.now() - t < ms; await sleep(10)) { const v = f(); if (v) return v; } assert.fail(`never came: ${what}`); };
const HOME = 'wss://home.test/';
const FAST = { maxWait: 700, recheck: 500, settle: 900 };

/** A relay with live subscriptions: keeps one event per author, kind and d; `onEvent(e)` may answer false (silence) or a string (refused). */
async function relay({ onEvent = () => true, silent = false } = {}) {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise((r) => wss.on('listening', r));
  const r = { url: `ws://127.0.0.1:${wss.address().port}`, got: [], kept: new Map(), subs: new Map() };
  const fits = (f, e) => (!f.kinds || f.kinds.includes(e.kind)) && (!f.authors || f.authors.includes(e.pubkey)) && (!f['#p'] || e.tags.some((t) => t[0] === 'p' && f['#p'].includes(t[1])));
  r.seeds = () => r.got.filter((e) => e.kind === SEED_KIND);
  r.live = (kind) => [...r.subs.values()].filter((s) => s.f.kinds.includes(kind)).length;
  wss.on('connection', (ws) => {
    const key = (id) => `${ws._socket.remotePort}:${id}`;
    ws.on('close', () => { for (const [k, s] of r.subs) if (s.ws === ws) r.subs.delete(k); });
    ws.on('message', async (m) => {
      const x = JSON.parse(String(m));
      if (x[0] === 'CLOSE') { r.subs.delete(key(x[1])); return; }
      if (x[0] === 'REQ') {
        if (silent) return;
        r.subs.set(key(x[1]), { ws, id: x[1], f: x[2] });
        if (x[2].limit !== 0) for (const e of r.kept.values()) if (fits(x[2], e)) ws.send(JSON.stringify(['EVENT', x[1], e]));
        ws.send(JSON.stringify(['EOSE', x[1]])); return;
      }
      if (x[0] !== 'EVENT') return;
      const e = x[1]; r.got.push(e);
      const a = await onEvent(e);
      if (a === false) return;
      if (typeof a === 'string') { ws.send(JSON.stringify(['OK', e.id, false, a])); return; }
      if (e.kind !== 24133) r.kept.set(`${e.pubkey}:${e.kind}`, e);
      ws.send(JSON.stringify(['OK', e.id, true, '']));
      for (const s of r.subs.values()) if (fits(s.f, e)) s.ws.send(JSON.stringify(['EVENT', s.id, e]));
    });
  });
  r.close = () => { for (const c of wss.clients) c.terminate(); return new Promise((ok) => wss.close(ok)); };
  return r;
}
/** The page's addresses are wss; here they lead to the relay of the case. */
const poolTo = (r) => { const p = new SimplePool(), real = p.ensureRelay.bind(p); p.ensureRelay = (u, o) => real(r.url, o); return p; };

/** A signer app (NIP-46) holding `secret`: `answer(method, params)` may answer undefined (its own answer), { error }, { auth } or false (silence). */
function signerApp(r, secret, answer = () => undefined) {
  const pub = getPublicKey(secret), pool = poolTo(r), own = localSigner(secret), app = { pub, asked: [], pool };
  const send = (to, o) => pool.publish([HOME], finalizeEvent({ kind: 24133, created_at: Math.floor(Date.now() / 1000), tags: [['p', to]], content: nip44.encrypt(JSON.stringify(o), nip44.getConversationKey(secret, to)) }, secret));
  pool.subscribe([HOME], { kinds: [24133], '#p': [pub] }, { onevent: async (e) => {
    const q = JSON.parse(nip44.decrypt(e.content, nip44.getConversationKey(secret, e.pubkey)));
    app.asked.push(q.method);
    const a = await answer(q.method, q.params);
    if (a === false) return;
    if (a && a.auth) { send(e.pubkey, { id: q.id, result: 'auth_url', error: a.auth }); return; }
    if (a && a.error) { send(e.pubkey, { id: q.id, result: '', error: a.error }); return; }
    const does = { connect: () => 'ack', get_public_key: () => pub, sign_event: async () => JSON.stringify(await own.signEvent(JSON.parse(q.params[0]))),
      nip44_encrypt: () => own.encrypt(q.params[0], q.params[1]), nip44_decrypt: () => own.decrypt(q.params[0], q.params[1]) };
    send(e.pubkey, { id: q.id, result: await does[q.method]() });
  } });
  app.scan = (uri) => { const u = new URL(uri); send(u.hostname || u.pathname.replace(/\//g, ''), { id: 'x', result: u.searchParams.get('secret') }); };
  app.link = `bunker://${pub}?relay=${encodeURIComponent(HOME)}&secret=abc`;
  return app;
}

const TEMPLATE = readFileSync(new URL('../src/verify-page.html', import.meta.url), 'utf8');
/** The panel on elements of the template's ids, with the page's progress window played; `ui.done` is what the page was handed. */
function panel(r, over = {}) {
  const els = new Map(), ui = { done: null, bar: { open: false, pct: 0, steps: [], fail: null }, texts: [], back: [], blind: 0, formShown: 0 };
  const $ = (id) => {
    assert.ok(TEMPLATE.includes(`id="${id}"`), `the template has no #${id}`);
    if (!els.has(id)) els.set(id, { className: '', value: '', attrs: {}, t: '', get textContent() { return this.t; }, set textContent(v) { this.t = v; ui.texts.push(v); },
      setAttribute(k, v) { this.attrs[k] = v; }, removeAttribute(k) { delete this.attrs[k]; } });
    return els.get(id);
  };
  const bar = {
    open: () => { Object.assign(ui.bar, { open: true, pct: 0, fail: null }); return { step: (x) => ui.bar.steps.push(x), fill: (p) => { if (p < ui.bar.pct) ui.back.push([ui.bar.pct, p]); ui.bar.pct = p; } }; },
    fail: (why) => { ui.bar.fail = why; ui.texts.push(why); }, close: () => { ui.bar.open = false; },
  };
  ui.flow = nostrPanel({ $, bar, pool: () => poolTo(r), relays: [HOME], signerRelays: [HOME], tickMs: 20, seedOptions: FAST, closed: () => { ui.formShown++; }, finish: (seed, made, more) => { ui.done = { seed: hex(seed), made }; ui.created = more.created; }, ...over });
  // the owner's rule, looked at from outside: a login that runs has its bar on the screen, with words, moving
  let blind = 0, lastPct = -1, still = 0; ui.still = 0;
  ui.eye = setInterval(() => {
    const at = ui.flow.state.at, bad = at === 'wait' && !(ui.bar.open && ui.bar.steps.length && ui.bar.fail === null);
    blind = bad ? blind + 25 : 0; ui.blind = Math.max(ui.blind, blind);
    still = at === 'wait' && ui.bar.pct === lastPct ? still + 25 : 0; lastPct = ui.bar.pct; ui.still = Math.max(ui.still, still);
  }, 25);
  ui.$ = $; ui.press = (id) => $(id).onclick(); ui.seen = (id) => $(id).className !== 'hidden';
  ui.end = () => { clearInterval(ui.eye); ui.flow.close(); };
  ui.press('nostr-go');
  return ui;
}
const held = (ui) => { assert.deepEqual(ui.back, [], 'the bar went back'); assert.ok(ui.blind < 500, `a wait of ${ui.blind} ms without the bar`); };
async function play(opts, fn, over) {
  const r = await relay(opts), apps = []; let ui;
  try { ui = panel(r, over); await fn(ui, r, (...a) => { const s = signerApp(r, ...a); apps.push(s); return s; }); held(ui); }
  finally { if (ui) ui.end(); for (const a of apps) a.pool.destroy(); await r.close(); }
}
const seedEvent = async (secret, seed) => { const s = localSigner(secret); return s.signEvent({ kind: SEED_KIND, created_at: 1000, tags: [['d', SEED_D]], content: await s.encrypt(s.pubkey, JSON.stringify({ v: 1, game: 'bitcoin-arena', seed })) }); };

test('nsec: a wallet made earlier opens; the key is gone from the field and in no text, log or store', async () => {
  const secret = generateSecretKey(), nsec = nip19.nsecEncode(secret), old = '7a'.repeat(32), logs = [], real = {};
  for (const k of ['log', 'warn', 'error', 'info']) { real[k] = console[k]; console[k] = (...a) => { logs.push(a.join(' ')); }; }
  try {
    await play({}, async (ui, r) => {
      const e = await seedEvent(secret, old); r.kept.set(`${e.pubkey}:${e.kind}`, e);
      ui.$('nostr-nsec').value = nsec; ui.press('nostr-nsec-go');
      assert.equal(ui.$('nostr-nsec').value, '');
      await until(() => ui.done, 'the wallet');
      assert.deepEqual(ui.done, { seed: old, made: false });
      assert.equal(ui.bar.open, true, 'the window stays for the page\'s own way on, as at a sign-in');
      assert.equal(ui.bar.steps.at(-1), 'Opening your wallet…');
      assert.equal(r.got.length, 0, 'nothing is published for a wallet that is there');
      for (const t of [...ui.texts, ...logs, JSON.stringify(ui.flow.state)]) assert.ok(!t.includes(nsec) && !t.includes(hex(secret)), 'the key was shown or logged');
    });
  } finally { Object.assign(console, real); }
});

test('nsec, first login: the wallet is made and counts as created, no words are offered (#8435), the bar runs through the settle wait', async () => {
  const secret = generateSecretKey();
  await play({}, async (ui) => {
    ui.$('nostr-nsec').value = nip19.nsecEncode(secret); ui.press('nostr-nsec-go');
    const p0 = await until(() => ui.bar.steps.includes('Making sure your account has only one wallet…') && ui.bar.pct, 'settle');
    await sleep(400); assert.ok(ui.bar.pct > p0, 'the bar stands still in the known wait');
    await until(() => ui.done, 'the wallet');
    assert.deepEqual(ui.done, { seed: hex(derivedSeed(secret)), made: false }); assert.equal(ui.created, true);
  }, { seedOptions: { ...FAST, settle: 900 } });
});

test('a wrong key, an npub: plain words, and Try again leads to the ways', async () => {
  await play({}, async (ui, r) => {
    for (const [v, re] of [['nsec1xyz', /starts with nsec1/], [nip19.npubEncode(getPublicKey(generateSecretKey())), /public key/]]) {
      ui.$('nostr-nsec').value = v; ui.press('nostr-nsec-go');
      assert.match(await until(() => ui.bar.fail, 'the refusal'), re);
      ui.flow.again(); assert.equal(ui.flow.state.at, 'choose'); assert.equal(ui.bar.open, false);
    }
    assert.equal(r.got.length, 0);
  });
});

test('a new account: its key is shown once, nothing is made before "I saved it", a failure goes on with the same key', async () => {
  let refuse = true;
  await play({ onEvent: () => (refuse ? 'blocked: no' : true) }, async (ui, r) => {
    ui.press('nostr-new');
    const nsec = ui.$('nostr-newkey').textContent; assert.match(nsec, /^nsec1/);
    assert.ok(ui.seen('nostr-key') && !ui.seen('nostr-ways')); await sleep(100); assert.equal(r.got.length, 0);
    ui.press('nostr-key-saved');
    assert.equal(ui.$('nostr-newkey').textContent, '', 'the key stays in the page');
    assert.match(await until(() => ui.bar.fail, 'the refusal'), /none was made/);
    refuse = false; ui.flow.again();
    await until(() => ui.done, 'the wallet');
    assert.deepEqual(ui.done, { seed: hex(derivedSeed(nip19.decode(nsec).data)), made: false }); assert.equal(ui.created, true);   // #8435
  });
});

test('signer app by QR: scanned, allowed, the wallet is made; the code is a picture and the link is the same', async () => {
  await play({}, async (ui, r, app) => {
    const a = app(generateSecretKey()); await until(() => r.live(24133) === 1, 'the app listens');
    ui.press('nostr-app');
    const uri = await until(() => ui.$('nostr-open').attrs.href, 'the link');
    assert.match(uri, /^nostrconnect:\/\/[0-9a-f]{64}\?/); assert.equal(ui.$('nostr-qr').attrs.src, qrPicture(uri));
    assert.match(ui.$('nostr-act-text').textContent, /^Scan this code/); assert.match(ui.$('nostr-left').textContent, /^[45]:\d\d left$/);
    await until(() => r.live(24133) === 2, 'the page listens'); a.scan(uri);
    await until(() => ui.done, 'the wallet');
    assert.equal(ui.done.made, false); assert.equal(ui.created, true); assert.equal(r.seeds()[0].pubkey, a.pub);   // #8435: every keeper of the list holds it
    assert.equal(ui.$('nostr-qr').attrs.src === undefined || !ui.seen('nostr-act'), true);
    await until(() => r.live(24133) === 1, 'the page let go of the signer');
  });
});

test('Back while the QR code waits: the page stops listening, a later scan does nothing', async () => {
  await play({}, async (ui, r, app) => {
    const a = app(generateSecretKey()); await until(() => r.live(24133) === 1, 'the app listens');
    ui.press('nostr-app'); const uri = await until(() => ui.$('nostr-open').attrs.href, 'the link'); await until(() => r.live(24133) === 2, 'the page listens');
    ui.press('nostr-stop');
    assert.equal(ui.bar.open, false); assert.equal(ui.flow.state.at, 'choose'); assert.equal(ui.$('nostr-open').attrs.href, undefined);
    await until(() => r.live(24133) === 1, 'the page stopped listening');
    a.scan(uri); await sleep(400);
    assert.deepEqual(a.asked, []); assert.equal(ui.done, null); assert.equal(r.seeds().length, 0); assert.equal(ui.bar.fail, null, 'Back is no error');
  });
});

for (const [when, hold] of [['connects', 'connect'], ['encrypts', 'nip44_encrypt'], ['signs', 'sign_event']]) test(`Back while the bunker ${when}: its late yes publishes no wallet`, async () => {
  let go; const gate = new Promise((r) => { go = r; });
  await play({}, async (ui, r, app) => {
    const a = app(generateSecretKey(), async (m) => { if (m === hold) await gate; }); await until(() => r.live(24133) === 1, 'the app listens');
    ui.$('nostr-bunker').value = a.link; ui.press('nostr-bunker-go');
    await until(() => a.asked.includes(hold), hold);
    ui.press('nostr-stop'); go(); await sleep(500);
    assert.equal(ui.done, null); assert.equal(r.seeds().length, 0); assert.equal(ui.flow.state.at, 'choose'); assert.equal(ui.bar.open, false);
    assert.equal(r.live(24133), 1, 'the page still listens to the signer'); assert.equal(a.asked.at(-1), hold, 'the signer was asked on after Back');
  });
});

test('bunker: its own page to allow the login is offered (https only), a no is a plain word, the signer\'s text is not shown', async () => {
  let n = 0;
  await play({}, async (ui, r, app) => {
    const a = app(generateSecretKey(), (m) => (m !== 'connect' ? undefined : ++n === 1 ? { auth: 'javascript:alert(1)' } : n === 2 ? { auth: 'https://signer.test/allow' } : { error: 'EVIL <b>text</b>' }));
    await until(() => r.live(24133) === 1, 'the app listens');
    ui.$('nostr-bunker').value = a.link;
    ui.press('nostr-bunker-go'); await until(() => n === 1, 'asked'); await sleep(200); assert.equal(ui.$('nostr-auth').attrs.href, undefined); ui.press('nostr-stop');
    ui.press('nostr-bunker-go'); assert.equal(await until(() => ui.$('nostr-auth').attrs.href, 'the page to allow it'), 'https://signer.test/allow'); ui.press('nostr-stop');
    ui.press('nostr-bunker-go'); assert.match(await until(() => ui.bar.fail, 'the refusal'), /signer said no/);
    assert.ok(!ui.texts.some((t) => t.includes('EVIL')));
  });
});

test('bunker addresses: only a key and one to four wss relays', () => {
  const k = 'ab'.repeat(32), q = (...u) => `bunker://${k}?${u.map((x) => `relay=${encodeURIComponent(x)}`).join('&')}&secret=1`;
  assert.equal(bunkerRefusal(q('wss://a.test')), null); assert.equal(bunkerRefusal(q(...'abcd'.split('').map((x) => `wss://${x}.test`))), null);
  for (const bad of ['', 'name@host.test', `bunker://${k}`, `bunker://${k}?secret=1`, 'bunker://ab?relay=wss://a.test', q('wss://a.test').replace('&secret', '&amp;secret'), q('ws://a.test'), q('https://a.test'), q('wss://u:p@a.test'), q('no'), q(...'abcde'.split('').map((x) => `wss://${x}.test`))]) assert.ok(bunkerRefusal(bad), bad);
});

test('bunker links as signer apps write them: the named relay and the secret reach the signer; a broken one is refused at once', async () => {
  const r = await relay(), secret = generateSecretKey(), params = [];
  const app = signerApp(r, secret, (method, p) => { if (method === 'connect') params.push(p[1]); return undefined; });
  // only the relay the link names answers here: a link whose relay is lost finds no signer
  const only = () => { const p = new SimplePool(), real = p.ensureRelay.bind(p); p.ensureRelay = (u, o) => (new URL(u).host === new URL(HOME).host ? real(r.url, o) : Promise.reject(new Error('no such relay'))); return p; };
  const at = `relay=${encodeURIComponent(HOME)}`;
  try {
    for (const [name, link, want] of [['a slash before the query', `bunker://${app.pub}/?${at}&secret=abc`, 'abc'], ['a key in capitals, other signs in the secret', `bunker://${app.pub.toUpperCase()}?${at}&secret=a~b+c,d`, 'a~b+c,d']]) {
      const pool = only();
      try {
        const s = await lib.bunkerSigner(link, { pool, signal: AbortSignal.timeout(4000) });
        assert.equal(s.pubkey, app.pub, name); assert.equal(params.at(-1), want, name); await s.close();
      } finally { pool.destroy(); }
    }
    const asked = app.asked.length;
    for (const bad of [`bunker://${app.pub}a?${at}&secret=abc`, `bunker://${app.pub}?${at}&amp;secret=abc`]) {
      const pool = only();
      try { await assert.rejects(lib.bunkerSigner(bad, { pool, signal: AbortSignal.timeout(4000) }), /not a bunker:\/\/ link/, bad); } finally { pool.destroy(); }
    }
    assert.equal(app.asked.length, asked, 'a broken link asked the signer');
  } finally { app.pool.destroy(); await r.close(); }
});

test('extension: missing, late, without NIP-44, saying no, switched to another account', async () => {
  const secret = generateSecretKey(), own = localSigner(secret), ext = { getPublicKey: async () => own.pubkey, signEvent: (e) => own.signEvent(e), nip44: { encrypt: own.encrypt, decrypt: own.decrypt } };
  const failing = async (nostr, re) => play({}, async (ui, r) => { if (nostr) globalThis.nostr = nostr; ui.press('nostr-ext'); assert.match(await until(() => ui.bar.fail, 'the refusal'), re); assert.equal(r.seeds().length, 0); });
  try {
    await failing(null, /No Nostr extension was found/);
    await failing({ ...ext, nip44: undefined, nip04: ext.nip44 }, /NIP-44/);
    await failing({ ...ext, getPublicKey: async () => { throw 'denied'; } }, /signer said no/);   // eslint-disable-line no-throw-literal
    await failing({ ...ext, signEvent: async () => { throw new Error('denied'); } }, /signer said no/);
    let asked = 0; const other = getPublicKey(generateSecretKey());
    await failing({ ...ext, getPublicKey: async () => (++asked > 1 ? other : own.pubkey) }, /Another account was chosen/);
    delete globalThis.nostr;
    await play({}, async (ui) => { ui.press('nostr-ext'); setTimeout(() => { globalThis.nostr = ext; }, 600); await until(() => ui.done, 'the wallet of a late extension'); assert.equal(ui.done.made, false); assert.equal(ui.created, true); });   // #8435: both keepers took it: no words
  } finally { delete globalThis.nostr; }
});

test('another wallet is open or remembered: asked first; no keeps it, yes opens this one, not knowing asks too', async () => {
  const secret = generateSecretKey();
  for (const known of [async () => true, async () => { throw new Error('store'); }]) await play({}, async (ui) => {
    const login = async () => { ui.$('nostr-nsec').value = nip19.nsecEncode(secret); ui.press('nostr-nsec-go'); await until(() => ui.flow.state.at === 'ask', 'the question'); assert.ok(ui.seen('nostr-ask') && !ui.bar.open); };
    await login(); ui.press('nostr-ask-no'); await sleep(50); assert.equal(ui.done, null); assert.equal(ui.flow.state.at, 'choose');
    await login(); ui.press('nostr-ask-yes'); await until(() => ui.done, 'the wallet'); assert.equal(ui.done.seed, hex(derivedSeed(secret)));
  }, { known });
});

test('time is up: said, and nothing goes on', async () => {
  await play({}, async (ui, r) => {
    ui.press('nostr-app'); assert.match(await until(() => ui.bar.fail, 'the end'), /did not confirm within 5 minutes/);
    await until(() => r.live(24133) === 0, 'the page stopped listening');
  }, { limitMs: 500 });
});

test('a silent relay is never "no wallet"', async () => {
  await play({ silent: true }, async (ui, r) => {
    ui.$('nostr-nsec').value = nip19.nsecEncode(generateSecretKey()); ui.press('nostr-nsec-go');
    assert.match(await until(() => ui.bar.fail, 'the refusal'), /did not answer/); assert.equal(r.got.length, 0);
  });
});

test('proof of work: the page stays alive, the clock stands still, the bar runs; Back ends it and nothing more is sent', async () => {
  const works = (n) => ({ onEvent: (e) => (e.kind !== SEED_KIND || e.tags.some((t) => t[0] === 'nonce') ? true : `pow: difficulty ${n} required`) });
  const login = (ui) => { ui.$('nostr-nsec').value = nip19.nsecEncode(generateSecretKey()); ui.press('nostr-nsec-go'); return until(() => ui.bar.steps.some((s) => /proof of work/.test(s)), 'the work'); };
  await play(works(28), async (ui, r) => {
    let gap = 0, last = Date.now(); const beat = setInterval(() => { gap = Math.max(gap, Date.now() - last); last = Date.now(); }, 5);
    await login(ui); await sleep(1500); clearInterval(beat);
    assert.ok(gap < 500, `the page stood still for ${gap} ms`); assert.equal(ui.flow.state.at, 'wait', 'the time limit cut the work'); assert.equal(ui.flow.state.left, null);
    ui.press('nostr-stop'); assert.equal(ui.bar.open, false); await sleep(300); assert.equal(r.seeds().length, 1); assert.equal(ui.done, null);
  }, { limitMs: 1300 });
  await play(works(12), async (ui, r) => { await login(ui); await until(() => ui.done, 'the wallet'); assert.equal(ui.done.made, false); assert.equal(ui.created, true); assert.equal(r.seeds().length, 2); assert.ok(lib.POW_MINE_MAX >= 12); });
});

test('the relay went silent before the wallet was sure: the next login finds it and it still counts as created', async () => {
  let went = false; const secret = generateSecretKey(), r = await relay({ onEvent: () => { went = true; return true; } }); let ui;
  const real = lib.seedFor; let first = true;
  try {
    ui = panel(r, { lib: { ...lib, seedFor: async (s, o) => { if (!first) return real(s, o); first = false; await real(s, o); throw new Error("your game's Nostr relay (x) stopped answering before your wallet was sure: try again"); } } });
    const login = () => { ui.$('nostr-nsec').value = nip19.nsecEncode(secret); ui.press('nostr-nsec-go'); };
    login(); assert.match(await until(() => ui.bar.fail, 'the refusal'), /if it was kept, it is found again/); assert.ok(went);
    login(); await until(() => ui.done, 'the wallet'); assert.deepEqual([ui.done.made, ui.created], [false, true]); held(ui);
  } finally { if (ui) ui.end(); await r.close(); }
});

test('a first login that broke off after publishing is still a new wallet on the next try, until the words are taken or the page is reloaded', async () => {
  const real = lib.seedFor, store = mapStore(), got = []; let ui, broken = 0;
  const seedFor = async (s, o) => { const w = await real(s, o); if (broken-- > 0) throw new Error("your game's Nostr relay (x) stopped answering before your wallet was sure: try again"); return w; };
  const r = await relay(), two = await oneKeeperRefuses(r), over = { ...two.over, store, lib: { ...asSigner(lib), seedFor }, finish: (seed, made, more) => got.push([made, more]) };
  const breakOff = async (secret) => { broken = 1; ui.$('nostr-nsec').value = nip19.nsecEncode(secret); ui.press('nostr-nsec-go'); await until(() => ui.bar.fail, 'the refusal'); };
  try {
    ui = panel(r, over); const a = generateSecretKey(); await breakOff(a);
    const [made, more] = await nsecLogin(ui, got, a); assert.deepEqual([made, more.created], [true, true]);
    assert.equal((await nsecLogin(ui, got, a))[1].created, true, 'not taken yet: still new');
    got.at(-1)[1].taken();
    const [then, after] = await nsecLogin(ui, got, a); assert.deepEqual([then, after.created], [false, false]);
    const b = generateSecretKey(); await breakOff(b); ui.end(); ui = panel(r, over);
    const [owed, reloaded] = await nsecLogin(ui, got, b); assert.deepEqual([owed, reloaded.created], [true, false]);
  } finally { if (ui) ui.end(); await r.close(); await two.second.close(); }
});
const mapStore = () => { const m = new Map(); return { m, get: (k) => m.get(k) ?? null, set: (k, v) => { m.set(k, v); }, del: (k) => { m.delete(k); } }; };
/** Logs in with `secret` on a panel; what the page was handed: [made, more]. */
async function nsecLogin(ui, got, secret) {
  const n = got.length; if (ui.flow.state.at === 'closed') ui.press('nostr-go');
  ui.$('nostr-nsec').value = nip19.nsecEncode(secret); ui.press('nostr-nsec-go'); await until(() => got.length > n, 'the wallet'); return got.at(-1);
}
/** WORDS THAT ARE OWED (#8435): a signer's account (no nsec gives its seed again) and two keepers of our own, of which the second refuses every event. */
const asSigner = (l) => ({ ...l, signerFromNsec: (n) => ({ ...localSigner(nip19.decode(n).data), secret: undefined, method: 'extension' }) });
async function oneKeeperRefuses(r) {
  const second = await relay({ onEvent: () => 'blocked: no' });
  return { second, over: { lib: asSigner(lib), relays: [HOME, HOME2], seedOptions: { ...FAST, keepers: [HOME, HOME2] },
    pool: () => { const p = new SimplePool(), real = p.ensureRelay.bind(p); p.ensureRelay = (u, o) => real(u.includes('second.test') ? second.url : r.url, o); return p; } } };
}
const handed = () => { const got = []; return { got, finish: (seed, made, more) => got.push([made, more]) }; };

test('only a wallet drawn in this login is handed on as unused: it starts at this point of the history and is not read back from its beginning', async () => {
  for (const [name, more, want] of [['a signer', { lib: asSigner(lib) }, [[true, true], [false, false]]], ['an nsec, whose wallet may have been used elsewhere', {}, [[true, false], [false, false]]]]) {
    const r = await relay(), secret = generateSecretKey(), { got, finish } = handed(); let ui;
    try {
      ui = panel(r, { ...more, store: mapStore(), finish });
      await nsecLogin(ui, got, secret); got[0][1].taken(); await nsecLogin(ui, got, secret);
      assert.deepEqual(got.map(([, m]) => [m.created, m.unused]), want, name);
    } finally { if (ui) ui.end(); await r.close(); }
  }
});

test('words not yet taken are offered again after a reload, then no more; only public keys are kept', async () => {
  const r = await relay(), secret = generateSecretKey(), store = mapStore(), { got, finish } = handed(), two = await oneKeeperRefuses(r); let ui;
  const reload = () => { if (ui) ui.end(); ui = panel(r, { ...two.over, store, finish }); return nsecLogin(ui, got, secret); };
  try {
    const [made, more] = await reload(); assert.equal(made, true); assert.equal(more.created, true);
    assert.deepEqual(JSON.parse(store.m.get('arena.verify.nostr-words')), [getPublicKey(secret)]);
    const [again, two] = await reload(); assert.equal(again, true, 'a reload lost the words'); assert.equal(two.created, false);
    two.taken(); assert.equal(store.m.has('arena.verify.nostr-words'), false);
    assert.equal((await reload())[0], false); held(ui);
    assert.deepEqual([...store.m].sort(), [['arena.verify.nostr-had', JSON.stringify([getPublicKey(secret)])], ['arena.verify.nostr-words-taken', JSON.stringify([getPublicKey(secret)])]]);
  } finally { if (ui) ui.end(); await r.close(); await two.second.close(); }
});
test('blocked storage: the words are still owed in this page', async () => {
  const no = () => { throw new Error('blocked'); }, secret = generateSecretKey(), { got, finish } = handed();
  const r = await relay(), two = await oneKeeperRefuses(r); let ui;
  try {
    ui = panel(r, { ...two.over, store: { get: no, set: no, del: no }, finish });
    assert.equal((await nsecLogin(ui, got, secret))[0], true);
    const [again, more] = await nsecLogin(ui, got, secret); assert.equal(again, true); more.taken();
    assert.equal((await nsecLogin(ui, got, secret))[0], false);
    held(ui);
  } finally { if (ui) ui.end(); await r.close(); await two.second.close(); }
});
test('a wallet found only on another relay offers its words; no to the replace question keeps them owed', async () => {
  const secret = generateSecretKey(), store = mapStore(), { got, finish } = handed(); let atHome = false, known = true;
  await play({}, async (ui) => {
    ui.$('nostr-nsec').value = nip19.nsecEncode(secret); ui.press('nostr-nsec-go'); await until(() => ui.flow.state.at === 'ask', 'the question'); ui.press('nostr-ask-no');
    assert.equal(got.length, 0); atHome = undefined; known = false;
    const [made, more] = await nsecLogin(ui, got, secret);
    assert.equal(made, true, 'the words are no longer offered'); assert.equal(more.created, false);
  }, { store, finish, known: async () => known, lib: { ...lib, seedFor: async () => ({ seed: derivedSeed(secret), created: false, atHome }) } });
});
/** `n` logins of one account on one page; the home relay never takes the seed another relay holds. What was offered each time. */
async function refusedHome(store, n, secret = generateSecretKey()) {
  const h = await relay({ onEvent: () => 'pow: difficulty 20 required' }), p = await relay(), pools = [], shown = []; let ok, no;
  p.kept.set(`${getPublicKey(secret)}:${SEED_KIND}`, await seedEvent(secret, 'aa'.repeat(32)));
  const flow = nostrFlow({ show: (s) => { if (s.at === 'failed') no(new Error(s.why)); }, store, relays: [h.url, p.url], seedOptions: FAST,
    pool: () => { const x = new SimplePool(); pools.push(x); return x; }, lib: { ...lib, signerFromNsec: () => ({ ...localSigner(secret), secret: undefined, method: 'extension' }) },
    finish: (seed, made, more) => { shown.push(made); more.taken(); ok(); } });
  try { for (let i = 0; i < n; i++) await new Promise((a, b) => { ok = a; no = b; flow.start('nsec', 'x'); }); return shown; }
  finally { flow.close(); for (const x of pools) x.destroy(); await h.close(); await p.close(); }
}
test('a home relay that never takes the seed: the words are offered until taken once, then not again on this browser', async () => {
  const store = mapStore(), secret = generateSecretKey(), pk = getPublicKey(secret);
  assert.deepEqual(await refusedHome(store, 3, secret), [true, false, false]);
  assert.deepEqual([...store.m.values()], [JSON.stringify([pk]), JSON.stringify([pk])], 'only the public key is kept, as seen and as taken (#8435)');
  assert.deepEqual(await refusedHome(store, 1, secret), [false], 'offered again after a reload');
  store.set('arena.verify.nostr-words', JSON.stringify([pk]));   // marked as owed: offered, taken or not
  assert.deepEqual(await refusedHome(store, 2, secret), [true, false]);
  const blocked = () => { throw new Error('blocked'); };
  assert.deepEqual(await refusedHome({ get: blocked, set: blocked, del: blocked }, 2), [true, false]);
});
test('the page says "created" only for a wallet that was made now', () => {
  const page = readFileSync(new URL('../src/verify-page.js', import.meta.url), 'utf8');
  const from = page.indexOf('const showWords = '), src = page.slice(from, page.indexOf("for (const id of ['name', 'pin'])", from));
  for (const [opts, created, how] of [[undefined, true, 'Account created.'], [{ created: false }, false, 'Opened with your Nostr account.']]) {
    const els = {}, said = []; let taken = 0;
    const $ = (id) => els[id] || (els[id] = { replaceChildren() {} });
    const run = new Function('$', 'say', 'el', 'setMode', 'signed', 'theWords', `let justCreated = false; ${src}; return { showWords, made: () => justCreated };`)(
      $, () => {}, () => ({}), () => {}, (s, h) => said.push(h), () => ({ words: ['a', 'b', 'c'], note: '' }));
    run.showWords(new Uint8Array(32), null, opts && { ...opts, taken: () => { taken++; } }); els['words-later'].onclick();
    assert.equal(run.made(), created, how); assert.deepEqual(said, [how]); assert.equal(taken, opts ? 1 : 0);
  }
});

test('the page: a Nostr login keeps the wallet link this device remembers for the same wallet; blocked storage leads back to the ways', async () => {
  const page = readFileSync(new URL('../src/verify-page.js', import.meta.url), 'utf8');
  const from = page.indexOf('  let nostrSteps = null'), src = page.slice(from, page.indexOf('  // 6. the app, in a frame', from));
  const mine = new Uint8Array(32).fill(1), other = new Uint8Array(32).fill(2);
  const wire = ({ own = null, remembered = null, typed = null, mode = null } = {}) => {
    const seen = { modes: [] };
    seen.page = new Function('nostrPanel', 'setMode', 'store', 'typedNwc', 'ownWallet', 'recallLogin', 'hex', `let nwc = null, nostrIn, seed = null, justCreated = false, how = null, newWalletMs = 0, seedMade = null, madeAgain = true; const rememberKv = {}, MODE_KEY = 'm', knowWords = () => {}, signed = (s, h) => { how = h; }, showWords = () => {}, closeSteps = () => {}, $ = () => ({}); ${src}; return { nwc: () => nwc, said: () => [justCreated, how], fresh: () => [newWalletMs > 0, seedMade, madeAgain] };`)(
      (o) => { seen.opts = o; }, (m) => seen.modes.push(m), { get: () => mode }, () => ({ uri: typed }), own, async () => remembered, hex);
    return seen;
  };
  const login = async (given) => { const w = wire(given); assert.equal(await w.opts.known(mine), !!(given.own || given.remembered) && hex((given.own || given.remembered).seed) !== hex(mine)); w.opts.finish(mine, false); return w.page.nwc(); };
  assert.equal(await login({ remembered: { seed: mine, nwc: 'kept' } }), 'kept', 'the remembered link is lost');
  assert.equal(await login({ own: { seed: mine, nwc: 'kept' } }), 'kept');
  assert.equal(await login({ remembered: { seed: other, nwc: 'theirs' } }), null, 'the link of another wallet');
  assert.equal(await login({ remembered: { seed: mine, nwc: 'kept' }, typed: 'typed' }), 'typed');
  for (const created of [true, false]) { const w = wire(); w.opts.finish(mine, false, { created }); assert.deepEqual(w.page.said(), [created, created ? 'Account created.' : 'Opened with your Nostr account.'], 'a new wallet whose words are not shown (#8435)'); }
  for (const unused of [true, false]) { const w = wire(); w.opts.finish(mine, false, { created: true, unused }); assert.deepEqual(w.page.fresh(), unused ? [true, mine, false] : [false, null, true], 'handed on as just made (#6019)'); }
  for (const [mode, shows] of [[null, 'choice'], ['create', 'create']]) { const w = wire({ mode }); w.opts.closed(); assert.deepEqual(w.modes, [shows]); }
});

test('no words of a relay or signer reach the player, and no key', () => {
  assert.ok(!nostrWords(new Error('your game seed is on the relays but did not decrypt (EVIL)')).includes('EVIL'));
  assert.ok(!nostrWords('EVIL', true).includes('EVIL')); assert.ok(!nostrWords(undefined).includes('undefined'));
});

test('the page: ended by log-out, node change and any other login; the wallet goes the way the words\' wallet goes', () => {
  const page = readFileSync(new URL('../src/verify-page.js', import.meta.url), 'utf8');
  for (const at of ['const logOut = async () => {\n', 'const changeNode = () => {', "$('back-to-list').onclick = () => {", 'const signed = async (s, how, unlocking = null, listed = null) => {\n']) { const i = page.indexOf(at); assert.ok(i > 0 && /^\s*if \(nostrIn\) nostrIn\.close\(\);/.test(page.slice(i + at.length)), at); }
  assert.match(page, /if \(made\) \{[^\n]*showWords\(s, null, more\); \} else signed\(s, /);
});

test('#8435: this browser saw the account\'s wallet before and no relay holds it now: a signer is refused in plain words, nothing published; an nsec opens its own again', async () => {
  for (const way of ['signer', 'nsec']) {
    const mem = new Map(), store = { get: (k) => mem.get(k) ?? null, set: (k, v) => mem.set(k, v), del: (k) => mem.delete(k) };
    const secret = generateSecretKey();
    await play({}, async (ui, r, app) => {
      const a = way === 'signer' ? app(secret) : null; if (a) await until(() => r.live(24133) === 1, 'the app listens');
      const login = () => { if (a) { ui.$('nostr-bunker').value = a.link; ui.press('nostr-bunker-go'); } else { ui.$('nostr-nsec').value = nip19.nsecEncode(secret); ui.press('nostr-nsec-go'); } };
      login(); await until(() => ui.done, 'the first wallet');
      assert.ok(mem.get('arena.verify.nostr-had').includes(getPublicKey(secret)));
      r.kept.clear(); const sent = r.seeds().length; ui.done = null; ui.press('nostr-go'); login();
      if (way === 'nsec') { await until(() => ui.bar.fail || ui.done, 'the answer'); assert.ok(!ui.bar.fail && ui.done, ui.bar.fail); assert.ok(mem.get('arena.verify.nostr-own').includes(getPublicKey(secret))); return; }
      assert.equal(await until(() => ui.bar.fail || ui.done, 'the answer'), 'Your wallet was not found on the Nostr relays. No new one was made. Try again later, or open your wallet with your words.');
      assert.equal(r.seeds().length, sent);
    }, { store });
  }
});

/** Home and a second keeper of our own, each at its own address; `fn` plays one login. */
const HOME2 = 'wss://second.test/';
async function twoRelays({ onSecond } = {}, fn) {
  const second = await relay(onSecond ? { onEvent: onSecond } : {});
  const both = (r) => { const p = new SimplePool(), real = p.ensureRelay.bind(p); p.ensureRelay = (u, o) => real(u.includes('second.test') ? second.url : r.url, o); return p; };
  const r0 = await relay(); let ui; const apps = [];
  try {
    ui = panel(r0, { pool: () => both(r0), relays: [HOME, HOME2], seedOptions: { ...FAST, keepers: [HOME, HOME2] } });
    await fn(ui, r0, second, (secret) => { const a = signerApp(r0, secret); apps.push(a); return a; });
    held(ui);
  } finally { if (ui) ui.end(); for (const a of apps) a.pool.destroy(); await r0.close(); await second.close(); }
}
const throughBunker = async (ui, r, a) => { await until(() => r.live(24133) === 1, 'the app listens'); ui.$('nostr-bunker').value = a.link; ui.press('nostr-bunker-go'); await until(() => ui.done, 'the wallet'); };

test('#8435: a new signer account that both keepers took: no words', async () => {
  await twoRelays({}, async (ui, r, second, app) => {
    await throughBunker(ui, r, app(generateSecretKey()));
    assert.equal(ui.done.made, false);
    assert.deepEqual([r.seeds().length, second.seeds().length], [1, 1]);
  });
});

test('#8435: a new signer account that the second keeper refuses: its words are shown', async () => {
  await twoRelays({ onSecond: () => 'blocked: no' }, async (ui, r, second, app) => {
    await throughBunker(ui, r, app(generateSecretKey()));
    assert.equal(ui.done.made, true);
  });
});

test('#8435: a new wallet of an nsec shows no words: the key gives the same seed again', async () => {
  await twoRelays({ onSecond: () => 'blocked: no' }, async (ui) => {
    const secret = generateSecretKey();
    ui.$('nostr-nsec').value = nip19.nsecEncode(secret); ui.press('nostr-nsec-go');
    await until(() => ui.done, 'the wallet');
    assert.deepEqual(ui.done, { seed: hex(derivedSeed(secret)), made: false });
  });
});
