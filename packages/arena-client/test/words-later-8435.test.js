// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE WORDS, SEEN AGAIN (kanban #8435): a login remembered on this device shows its words again, after a question, never in a frame.
// The login page's own code is cut out of verify-page.js and run with a small DOM made from verify-page.html.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { rememberLogin, recallLogin, forgetLogin } from '../src/remember-login.js';
import { phraseFromSeed, seedFromPhrase, newShortWallet, wordsFor } from '../src/bip39.js';

const PAGE = readFileSync(new URL('../src/verify-page.js', import.meta.url), 'utf8');
const HTML = readFileSync(new URL('../src/verify-page.html', import.meta.url), 'utf8');
const cut = (from, to) => { const at = PAGE.indexOf(from), end = PAGE.indexOf(to, at); assert.ok(at > 0 && end > at, `${from} is in verify-page.js`); return PAGE.slice(at, end); };

const memKv = () => { const m = new Map(); return { get: async (k) => m.get(k), put: async (k, v) => { m.set(k, v); }, set: async (k, v) => { m.set(k, v); }, del: async (k) => { m.delete(k); }, delete: async (k) => { m.delete(k); }, map: m }; };

// one element: its class, its text, its children (a child moved elsewhere leaves its old place)
const node = (tag, id = '') => {
  const e = { tag, id, className: '', text: '', value: '', children: [], parent: null, onclick: null, dataset: {}, heard: [] };
  e.addEventListener = (t, f) => { if (t === 'click') e.heard.push(f); };
  Object.defineProperty(e, 'textContent', { get: () => e.text + e.children.map((c) => c.textContent).join(' '), set: (v) => { e.text = String(v); e.children = []; } });
  Object.defineProperty(e, 'firstChild', { get: () => e.children[0] || null });
  e.appendChild = (c) => { if (c.parent) c.parent.children = c.parent.children.filter((x) => x !== c); c.parent = e; e.children.push(c); return c; };
  e.append = (...cs) => cs.forEach((c) => e.appendChild(c));
  e.replaceChildren = (...cs) => { e.children = []; e.text = ''; cs.forEach((c) => e.appendChild(c)); };
  e.querySelectorAll = (sel) => { const out = []; const walk = (n) => { for (const c of n.children) { if (c.tag === sel) out.push(c); walk(c); } }; walk(e); return out; };
  return e;
};

// the page's elements with an id, nested and classed as verify-page.html has them
const dom = () => {
  const ids = new Map(), root = node('body'), stack = [root];
  const VOID = new Set(['input', 'br', 'img', 'meta', 'link', 'hr']);
  const body = HTML.slice(HTML.indexOf('<body')).replace(/<script[\s\S]*?<\/script>/g, '').replace(/<!--[\s\S]*?-->/g, '');
  for (const m of body.matchAll(/<(\/?)([a-z0-9]+)((?:[^>"]|"[^"]*")*)>([^<]*)/g)) {
    const [, close, tag, attrs, text] = m;
    if (tag === 'body') continue;
    if (close) { for (let i = stack.length - 1; i > 0; i--) if (stack[i].tag === tag) { stack.length = i; break; } continue; }
    const id = (attrs.match(/\bid="([^"]*)"/) || [])[1] || '';
    const e = node(tag, id); e.className = (attrs.match(/\bclass="([^"]*)"/) || [])[1] || ''; e.text = text.trim();
    stack[stack.length - 1].appendChild(e);
    if (id) ids.set(id, e);
    if (!VOID.has(tag) && !attrs.endsWith('/')) stack.push(e);
  }
  return { ids, root };
};

const hexOfSeed = (b) => Buffer.from(b).toString('hex');
const page = async ({ remembered = true, framed = false, search = '' } = {}) => {
  const { ids, root } = dom(), kv = memKv(), wallet = newShortWallet(), calls = [], docOn = {}, winOn = {}, timers = [];
  if (remembered) await rememberLogin(kv, { seed: wallet.seed, nwc: null });
  const window_ = { addEventListener: (t, f) => { winOn[t] = f; } }; window_.top = framed ? {} : window_;
  const document_ = { hidden: false, addEventListener: (t, f) => { docOn[t] = f; } };
  const clock = { now: 1000 };
  const names = {
    $: (id) => ids.get(id) || null,
    el: (tag, props = {}, ...kids) => { const e = node(tag); for (const [k, v] of Object.entries(props)) { if (k === 'text') e.textContent = v; else if (k === 'cls') e.className = v; else if (k === 'data-i') e.dataset.i = v; } e.append(...kids); return e; },
    say: (id, t) => { ids.get(id).textContent = t; },
    hex: (b) => Buffer.from(b).toString('hex'), phraseFromSeed, seedFromPhrase, wordsFor, recallLogin, forgetLogin, rememberKv: kv,
    rememberedP: recallLogin(kv), window: window_, document: document_, navigator: { clipboard: { writeText: async (t) => { calls.push(['copy', t]); } } }, crypto,
    Date: { now: () => clock.now }, setTimeout: (f, ms) => { timers.push({ f, ms }); return timers.length; }, clearTimeout: (n) => { if (n && timers[n - 1]) timers[n - 1].f = null; },
    rememberLogin, pocket: null, redirectMode: false, checked: null, goNodeSite: () => calls.push(['node']), runApp: () => calls.push(['run']),
    idbKv: () => memKv(), location: { search, origin: 'https://l.example', pathname: '/', assign: (u) => calls.push(['assign', u]) }, picked: null, store: { get: () => null }, CHOSEN_KEY: 'c', toNode: () => calls.push(['toNode']), fetch: async () => { calls.push(['fetch']); return { ok: false }; },
  };
  const code = `let seed = null, nwc = null, ownWallet = null, nostrIn = null, seedMade = null, newWalletMs = 0;
    const wordsMade = new Map();
    ${cut('  let closeMyWords = () => {};', '\n')}
    ${cut('  const show = (id) => ', '\n')}
    ${cut('  const logOut = async () => {', "  for (const id of ['bar-logout'")}
    ${cut('  // WHAT IS KNOWN OF A WALLET', '  // "Change node"')}
    ${cut('  function fillWords(', "  for (const id of ['name', 'pin'])")}
    ${cut('  const signed = async (s, how', 'goNodeSite(); else runApp();')}goNodeSite(); else runApp(); };
    for (const id of ['bar-logout', 'nodes-logout']) $(id).onclick = logOut;
    return { show, close: () => closeMyWords(), signed, knowWords, drop: () => { seed = null; } };`;
  const api = new Function(...Object.keys(names), code)(...Object.values(names));
  await names.rememberedP; await new Promise((r) => setImmediate(r));
  const $ = names.$;
  const shown = () => $('words').children.map((li) => li.children[1].textContent);
  const tap = async (id) => { assert.ok($(id).onclick, `${id} answers a tap`); for (const f of $(id).heard) f(); await $(id).onclick(); };
  const open = async () => { await tap('my-words'); await tap('my-words-yes'); };
  const visibility = (hidden) => { document_.hidden = hidden; docOn.visibilitychange(); };
  // a sign-in on this page, through the page's own signed(); then back to the list, where the button is
  const signIn = async (w, { keep = true, derived = false } = {}) => { $('remember').checked = keep; if (derived) api.knowWords(w.seed, { derived: true }); await api.signed(w.seed, 'Signed in.'); api.show('nodes-step'); };
  return { $, api, signIn, kv, wallet, calls, winOn, timers, clock, shown, tap, open, visibility, root };
};
const seen = (p, words) => words.every((w) => p.$('words').textContent.split(/\s+/).includes(w));

test('the button shows only with a remembered login', async () => {
  assert.equal((await page()).$('my-words').className, 'link');
  assert.equal((await page({ remembered: false })).$('my-words').className, 'hidden');
});

test('never in a frame', async () => { assert.equal((await page({ framed: true })).$('my-words').className, 'hidden'); });

test('the words come only after the question, and are the remembered seed\'s', async () => {
  const p = await page();
  await p.tap('my-words');
  assert.equal(p.$('my-words-ask').className, '');
  assert.match(p.$('my-words-ask').textContent, /Anyone who sees these words can take your sats\. Is nobody looking at your screen\?.*Show them.*Back/s);
  assert.deepEqual(p.shown(), []);
  await p.tap('my-words-no');
  assert.equal(p.$('my-words-ask').className, 'hidden'); assert.deepEqual(p.shown(), []);
  await p.open();
  const words = p.shown();
  assert.equal(words.length, 24);
  assert.deepEqual(words, phraseFromSeed(p.wallet.seed).phrase.split(' '));
  assert.deepEqual([...seedFromPhrase(words.join(' ')).seed], [...p.wallet.seed], 'they open the same wallet as its 12 words');
  assert.equal(p.$('words-title').textContent, 'Your 24 words');
  assert.equal(p.$('words-later').textContent, 'Close');
  assert.doesNotMatch(p.$('words-sub').textContent, /see them again/);
  assert.equal(p.$('words-box').parent.id, 'my-words-at', 'beside the button, on the step the player is on');
  await p.tap('words-copy');
  assert.deepEqual(p.calls, [['copy', words.join(' ')]]);
  assert.equal([...p.kv.map.values()].some((v) => JSON.stringify(v).includes(words.join(' '))), false, 'never kept');
});

const gone = (p, words) => {
  assert.equal(p.$('words-box').className, 'hidden'); assert.deepEqual(p.shown(), []); assert.deepEqual(p.$('words-ask').children, []);
  assert.equal(seen(p, words), false);
  assert.equal(p.$('words-copy').onclick, null);
  assert.equal(p.$('words-box').parent.id, 'signin-form', 'back where a new wallet finds it');
  assert.equal(p.$('words-later').textContent, 'Verify later');
  assert.match(p.$('words-sub').textContent, /see them again on this login page/);
};

test('Close empties the list and signs nobody in', async () => {
  const p = await page(); await p.open(); const words = p.shown();
  await p.tap('words-later');
  gone(p, words); assert.deepEqual(p.calls, []); assert.equal(p.$('my-words').className, 'link');
});

test('the check of three words: a wrong one is named, a right one closes, nobody is signed in', async () => {
  const p = await page(); await p.open(); const words = p.shown();
  await p.tap('words-done');
  assert.deepEqual(p.shown(), []);
  assert.equal(p.$('words-later2').textContent, 'Close');
  const inputs = p.$('words-ask').querySelectorAll('input'); assert.equal(inputs.length, 3);
  await p.tap('words-check'); assert.match(p.$('words-why').textContent, /does not match/);
  for (const x of inputs) x.value = words[Number(x.dataset.i)];
  await p.tap('words-check');
  gone(p, words); assert.deepEqual(p.calls, []); assert.equal(p.$('words-why').textContent, '');
});

test('hidden for more than 60 s: the words are gone; a short look away keeps them', async () => {
  const p = await page(); await p.open(); const words = p.shown();
  p.visibility(true); p.clock.now += 59000; p.visibility(false);
  assert.equal(p.shown().length, 24);
  p.visibility(true); p.clock.now += 61000; p.visibility(false);
  gone(p, words);
  await p.open(); p.visibility(true);
  const t = p.timers.filter((x) => x.f).pop(); assert.equal(t.ms, 60000); t.f();
  gone(p, words);
});

test('left: the page hidden for good, or another step, takes the words out', async () => {
  const p = await page(); await p.open(); const words = p.shown();
  p.winOn.pagehide(); gone(p, words);
  await p.open(); p.api.show('signin-step'); gone(p, words);
  await p.open(); p.api.show('nodes-step'); assert.equal(p.shown().length, 24, 'the list that comes in late leaves them');
});

test('closed while the device is still read: nothing is shown', async () => {
  const p = await page(); await p.tap('my-words');
  const later = p.$('my-words-yes').onclick(); p.api.close(); await later;
  assert.deepEqual(p.shown(), []);
});

test('forgotten in another tab: no words, no button', async () => {
  const p = await page(); await forgetLogin(p.kv); await p.open();
  assert.deepEqual(p.shown(), []); assert.equal(p.$('my-words').className, 'hidden');
});

test('after a log out no button and no words', async () => {
  const p = await page(); await p.open(); const words = p.shown();
  await p.tap('nodes-logout');
  gone(p, words); assert.equal(p.$('my-words').className, 'hidden');
  assert.equal(await recallLogin(p.kv), null);
});

test('a wallet that is being opened is another step of the page: no words there, and the button sits on the list step alone', async () => {
  const p = await page(); await p.open(); const words = p.shown();
  p.api.show('app-step'); gone(p, words);
  let n = p.$('my-words'); while (n && n.id !== 'nodes-step') n = n.parent;
  assert.ok(n, 'the button is on the list step');
});

test('the lobby says where the words are, with the names the page has', () => {
  const lobby = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
  assert.ok(lobby.includes(`window.alert('Your words are on your login page. Open it, press "Change" at the top, then "Show my words". It shows the wallet kept on this device: if you signed in with "Keep me signed in" off, sign in there again with it ticked first.')`));
  assert.match(HTML, /<button id="bar-change"[^>]*>Change<\/button>/);
  assert.match(HTML, /<button id="my-words"[^>]*>Show my words<\/button>/);
});

// ---- #8435: the same words later as at first ----
const remembered = async (p, record) => { await rememberLogin(p.kv, record); await p.open(); return p.shown(); };
test('#8435: a remembered login with its entropy shows the 12; kept again without entropy it is the old record: 24 with the sentence', async () => {
  const p = await page();
  assert.deepEqual(await remembered(p, { seed: p.wallet.seed, entropy: Buffer.from(p.wallet.entropy).toString('hex') }), p.wallet.words);
  assert.equal(p.$('words-title').textContent, 'Your 12 words');
  const old = await page();
  await old.open();
  assert.equal(old.shown().length, 24);
  assert.match(old.$('words-sub').textContent, /^This wallet was made with an older version\./);
  assert.equal(hexOfSeed(seedFromPhrase(old.shown()).seed), hexOfSeed(old.wallet.seed));
});
test('#8435: an entropy that gives another seed is not kept, and an nsec\'s wallet shows no words but the sentence', async () => {
  const p = await page();
  assert.equal((await remembered(p, { seed: p.wallet.seed, entropy: '11'.repeat(16) })).length, 24);
  assert.equal((await recallLogin(p.kv)).entropy, null);
  const n = await page();
  assert.deepEqual(await remembered(n, { seed: n.wallet.seed, derived: true }), []);
  assert.equal(n.$('words-title').textContent, 'Your backup');
  assert.match(n.$('words-sub').textContent, /Nostr secret key \(nsec\)/);
  assert.equal(n.$('words-copy').className, 'hidden');
  assert.equal(n.$('words-done').className, 'hidden');
});

// ---- #8435: the words shown are those of the wallet the player is in ----
const twenty4 = (w) => phraseFromSeed(w.seed).phrase.split(' ');
test('#8435: B remembered, A signed in with the box off: A\'s words, named as the signed-in wallet, and the other one is mentioned', async () => {
  const p = await page(), a = newShortWallet();
  await p.signIn(a, { keep: false });
  assert.equal(p.$('my-words').className, 'link');
  await p.open();
  assert.deepEqual(p.shown(), twenty4(a));
  assert.equal(p.$('words-whose').textContent, 'The wallet you are signed in to. Another wallet is remembered on this device.');
  assert.equal(hexOfSeed((await recallLogin(p.kv)).seed), hexOfSeed(p.wallet.seed), 'looking changes nothing that is kept');
});

test('#8435: nothing remembered, A signed in: the button is there and shows A; not after the sign-out', async () => {
  const p = await page({ remembered: false }), a = newShortWallet();
  await p.signIn(a, { keep: false });
  assert.equal(p.$('my-words').className, 'link');
  await p.open();
  assert.deepEqual(p.shown(), twenty4(a));
  assert.equal(p.$('words-whose').textContent, 'The wallet you are signed in to.');
  await p.tap('words-later');
  assert.equal(p.$('words-whose').textContent, '');
  p.api.drop(); p.api.show('signin-step'); p.api.show('nodes-step');
  assert.equal(p.$('my-words').className, 'hidden');
});

test('#8435: A signed in and remembered: one line, no other wallet', async () => {
  const p = await page(), a = newShortWallet();
  await p.signIn(a); await p.open();
  assert.deepEqual(p.shown(), twenty4(a));
  assert.equal(p.$('words-whose').textContent, 'The wallet you are signed in to.');
});

test('#8435: nobody signed in: the remembered one, named as such', async () => {
  const p = await page(); await p.open();
  assert.deepEqual(p.shown(), twenty4(p.wallet));
  assert.match(p.$('words-whose').textContent, /^The wallet remembered on this device\. If you signed in without 'Keep me signed in', your words are others/);
});

test('#8435: a wallet opened by an nsec: no words, the sentence about the nsec', async () => {
  const p = await page(), a = newShortWallet();
  await p.signIn(a, { keep: false, derived: true }); await p.open();
  assert.deepEqual(p.shown(), []);
  assert.match(p.$('words-sub').textContent, /nsec/);
});

test('#8435: never in a frame, also when signed in', async () => {
  const p = await page({ framed: true });
  await p.signIn(newShortWallet(), { keep: false });
  assert.equal(p.$('my-words').className, 'hidden');
});
