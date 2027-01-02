// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5414: the login page as the page in the address bar, the lobby a frame in it, the wallet frame a frame in the lobby - the frame asks the
// page on top for the wallet at once, without a tap. The real wallet-page.js against the real answering side (installPocket), windows stubbed.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { schnorr } from '@noble/curves/secp256k1.js';
import { installPocket } from '../src/verify-pocket.js';
import { WALLET_FRAME_PROTO, WALLET_MSG, pairedMessage, sealWallet, walletKeyOf } from '../src/wallet-frame.js';
import { phraseWalletEntries, walletSecretFor } from '../src/page-lock.js';
import { inviteFederationId } from '../src/federations.js';
import { toHex, fromHex, sha256 } from '../../arena-protocol/src/hash.js';
import { usedMarks } from '../src/wallet-point.js';
import { pageCurve } from '../src/page-curve.js';
import { readFileSync } from 'node:fs';
import { newShortWallet, phraseFromSeed, seedFromPhrase } from '../src/bip39.js';
import { derivedSeed } from '../nostr/nostr-login.js';
import { identitySecretFor } from '../../arena-protocol/src/player-key.js';
import { inviteForGuardians } from '../../arena-node/src/invite.js';

const LOGIN = 'https://arena-verify.github.io', OTHER = 'https://elsewhere.example', NODE = 'https://seat1.example', SEED = '09'.repeat(32), SEED2 = '0a'.repeat(32);
const NODES = [{ node: toHex(schnorr.getPublicKey(new Uint8Array(32).fill(1))), endpoint: NODE }];
const FED = inviteForGuardians(fromHex('c0'.repeat(32)), [{ peer: 0, url: 'wss://guardian.example' }]);
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
const until = async (what, ms = 2000) => { for (let i = 0; i < ms / 10; i++) { if (what()) return true; await wait(10); } return false; };
const dir = mkdtempSync(join(tmpdir(), 'arena-pair-top-'));
writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
// the lock client: each call is noted and refused at once. One that never answers keeps the turn of the reads (page-lock.js: one recovery at a time in a tab), which all frames of this process
// share: the wallet of every later case waited behind the first one's and was never opened. `lockHold`: a test's own promise the refusal waits for; the test releases it (kanban #8110)
writeFileSync(join(dir, 'blwp_lock_client.js'), 'globalThis.lockCalls = []; export const LockClient = new Proxy({}, { get: (_, k) => (...a) => { globalThis.lockCalls.push([k, ...a]); const no = () => globalThis.lockClientFake ? Promise.resolve(globalThis.lockClientFake) : Promise.reject(new Error("no guardian answers")); return globalThis.lockHold ? globalThis.lockHold.then(no) : no(); } });');
const plainEvery = globalThis.setInterval;
globalThis.setInterval = (f, ms, ...a) => (ms === 60000 ? 0 : plainEvery(f, ms, ...a));
// no relay is there: each says so at once. A silent one holds the first open of a wallet up for its whole reading time (3 s)
globalThis.WebSocket = class extends EventTarget { constructor() { super(); setTimeout(() => this.onerror && this.onerror(), 0); } close() {} send() {} };
// A FRAME PAIRED WITHOUT A FEDERATION LEAVES ONE REJECTION NOBODY WAITS FOR (wallet-page.js checked(): the look at the relay). A browser hands it to the page, which passes over all but a
// broken lock client; the test runner would end the test on it. This one alone is let by
const noFederation = [];
before(() => {
  const runner = process.listeners('unhandledRejection'); process.removeAllListeners('unhandledRejection');
  process.on('unhandledRejection', (e, p) => { if (e && e.message === 'no federation to open the wallet in yet') { noFederation.push(e); return; } for (const f of runner) f(e, p); });
});
globalThis.fetch = async () => new Response('no', { status: 404 });
after(() => { setTimeout(() => process.exit(process.exitCode || 0), 500).unref(); });

// as much of IndexedDB as remember-login.js asks of it. `gate`: while `gate.hold` is set, no transaction of the database `gate.db` ends before it (`gate.waiting` counts those that wait)
function memoryIdb(gate = {}) {
  const dbs = new Map();
  const later = (make) => { const q = {}; setTimeout(() => { q.result = make(q); q.onsuccess && q.onsuccess(); }, 0); return q; };
  return { open: (name) => later((q) => {
    const isNew = !dbs.has(name); if (isNew) dbs.set(name, new Map()); const rows = dbs.get(name);
    const store = { get: (k) => later(() => rows.get(k)), put: (v, k) => later(() => { rows.set(k, v); return k; }), delete: (k) => later(() => { rows.delete(k); }) };
    const db = { objectStoreNames: { contains: () => !isNew }, createObjectStore: () => store, close() {},
      transaction: () => { const tx = { objectStore: () => store }; setTimeout(() => setTimeout(async () => { if (gate.hold && name === gate.db) { gate.waiting++; await gate.hold; } tx.oncomplete && tx.oncomplete(); }, 0), 0); return tx; } };
    if (isNew) { q.result = db; q.onupgradeneeded && q.onupgradeneeded(); }
    return db;
  }) };
}
let tabs = 0;
// one load of the wallet frame. `top`: the origin of the page in the address bar; `flat`: that page is the lobby itself (today's way); `alone`: not framed at all
async function open({ top: topOrigin = LOGIN, signedIn = SEED, flat = false, alone = false, opener = null, answers = true, idb = false, held = false, federation = FED, browser = null } = {}) {
  const heard = [], told = [], toTop = [], store = new Map(), waiting = [];
  const frame = { top: null, parent: null, addEventListener: (n, f) => { if (n === 'message') heard.push(f); } };
  const deliver = async (origin, source, data) => { globalThis.window = frame; for (const f of heard) await f({ origin, source, data }); };
  const parent = { opener: null, postMessage: (m) => told.push(m) };
  // the page on top: the real answering side of the login page. A browser delivers a message only where the target origin is the window's own
  const atTop = [];
  const top = flat ? parent : { opener: null, postMessage: (m, target) => { toTop.push({ m, target }); if (target !== topOrigin || !answers) return; if (held) { waiting.push(m); return; }
    setTimeout(() => { for (const f of atTop) f({ origin: LOGIN, data: m, source: { postMessage: (a, t) => { if (t === LOGIN) setTimeout(() => deliver(topOrigin, top, a), 0); } } }); }, 0); } };
  const login = installPocket({ win: { location: new URL(`${topOrigin}/verify.html?pocket=1`), addEventListener: (n, f) => { if (n === 'message') atTop.push(f); }, document: browser ? browser.doc : { cookie: '' }, opener: null },
    on: true, way: 'stage', pairing: () => (signedIn ? { seedHex: signedIn, nwc: null, nodes: NODES, federation } : null) });
  if (opener) top.opener = opener;
  frame.parent = alone ? frame : parent; frame.top = alone ? frame : top;
  globalThis.localStorage = { getItem: (k) => (globalThis.pocketRows && k.startsWith('arena.wallet.pockets.') ? globalThis.pocketRows : store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); }, removeItem: (k) => { store.delete(k); }, key: (i) => [...store.keys()][i] ?? null, get length() { return store.size; } };
  globalThis.document = { cookie: '', referrer: '', addEventListener() {}, getElementById: () => ({}) };
  globalThis.location = { origin: LOGIN, hostname: 'localhost', href: pathToFileURL(join(dir, 'wallet.html')).href, ancestorOrigins: alone ? [] : [NODE, ...(flat ? [] : [topOrigin])], reload() {} };
  globalThis.window = frame;
  globalThis.indexedDB = browser ? browser.idb : idb ? memoryIdb() : undefined;   // the frame keeps the wallet key in it
  await import(`../src/wallet-page.js?pair=${++tabs}`);
  assert.ok(await until(() => alone || told.some((m) => m.fresh)), 'the frame came up');
  await wait(50);
  const paired = () => told.filter((m) => m.paired === true);
  const ask = () => toTop.find((x) => x.m.ask === 'pair');
  // the frame's ask, held back until the test lets the login page answer it (`held`), with what that page knows by then; the answer is handled to its end when this returns
  const letAnswer = async () => { assert.ok(await until(() => waiting.length === 1), 'the frame asked'); const m = waiting.shift(), given = [];
    for (const f of atTop) f({ origin: LOGIN, data: m, source: { postMessage: (a, t) => { if (t === LOGIN) given.push(a); } } }); assert.equal(given.length, 1); await deliver(topOrigin, top, given[0]); };
  const askFrame = async (id, what) => { await deliver(NODE, parent, { proto: WALLET_FRAME_PROTO, id, ask: what }); return told.find((m) => m.id === id); };
  return { told, toTop, top, parent, deliver, paired, ask, login, store, letAnswer, askFrame };
}
const answer = (nonce, seed = SEED) => pairedMessage({ seedHex: seed, nwc: null, nodes: NODES, federation: FED }, nonce);

// kanban #8415: the popup's list may be older than the sealed wallet's, which names the node typed by its address (the node this frame stands in)
test('#8415 a popup pairing with an older list and a sealed wallet that has the typed node: the frame has it as its hoster', async () => {
  const key = 'b7'.repeat(32), typed = { node: 'cc'.repeat(32), endpoint: NODE, keep: true }, older = [{ node: NODES[0].node, endpoint: 'https://seat2.example' }];
  const t = await open({ signedIn: null });
  await t.deliver(NODE, t.parent, { proto: WALLET_FRAME_PROTO, t: WALLET_MSG.sealed, sealed: await sealWallet(key, { seed: SEED, nwc: null, nodes: [typed], federation: FED }), login: LOGIN });
  await t.deliver(LOGIN, {}, { ...pairedMessage({ seedHex: SEED, nwc: null, nodes: older, federation: FED }), walletKey: key });   // the pairing popup
  assert.ok(await until(() => t.paired().length === 1), 'the frame paired');
  assert.equal(t.paired()[0].hoster, typed.node);
});

test('#5414 framed in a node framed in the login page: paired from the top, without a tap', async () => {
  const t = await open();
  assert.ok(await until(() => t.paired().length === 1), 'the frame paired');
  assert.equal(t.paired()[0].how, 'top');
  assert.equal(t.ask().target, LOGIN);
  assert.match(t.ask().m.nonce, /^[0-9a-f]{32}$/);
  assert.equal(t.told.some((m) => m.needsTap), false);
});

test('#5414 another origin on top: the ask is delivered to nobody and nothing pairs', async () => {
  const t = await open({ top: OTHER });
  await wait(100);
  assert.deepEqual(t.toTop.map((x) => x.target), [LOGIN], 'the only message to the top page names our own origin');
  assert.equal(t.paired().length, 0);
  // that page answers all the same, with the nonce it cannot have read: its origin is not ours
  await t.deliver(OTHER, t.top, answer(t.ask().m.nonce));
  assert.equal(t.paired().length, 0);
});

test('#5414 the answer of the top page: a wrong or missing nonce, a wrong origin and a wrong source are refused', async () => {
  const t = await open({ answers: false });
  const nonce = t.ask().m.nonce;
  await t.deliver(LOGIN, t.top, answer('00'.repeat(16)));
  await t.deliver(LOGIN, t.top, answer(undefined));
  await t.deliver(OTHER, t.top, answer(nonce));
  await t.deliver(LOGIN, {}, answer(nonce));
  await t.deliver(LOGIN, t.parent, answer(nonce));
  assert.equal(t.paired().length, 0, 'none of them pairs the frame');
  await t.deliver(LOGIN, t.top, answer(nonce));
  assert.equal(t.paired().length, 1);
});

test('#5414 nobody signed in on top: no wallet; the next load of the frame asks again', async () => {
  const a = await open({ signedIn: null });
  await wait(100);
  assert.equal(a.paired().length, 0);
  const b = await open();
  assert.ok(await until(() => b.paired().length === 1));
  assert.notEqual(a.ask().m.nonce, b.ask().m.nonce);
});

test('#5414 an answer that comes after the frame was paired another way changes nothing', async () => {
  const t = await open({ answers: false });
  await t.deliver(LOGIN, {}, answer(undefined, SEED));   // the pairing popup
  assert.equal(t.paired().length, 1);
  await t.deliver(LOGIN, t.top, answer(t.ask().m.nonce, SEED));
  await t.deliver(LOGIN, t.top, answer(t.ask().m.nonce, SEED2));
  assert.equal(t.paired().length, 1);
  assert.equal(t.paired()[0].how, 'popup');
});

test('#5414 today\'s way is unchanged: the lobby on top is asked nothing, a login tab that opened it is asked and answers without a nonce', async () => {
  const asked = [];
  const t = await open({ flat: true, opener: { postMessage: (m, target) => asked.push({ m, target }) } });
  assert.equal(t.told.some((m) => m.ask === 'pair'), false, 'nothing is asked of the lobby');
  assert.deepEqual(asked.map((x) => [x.m.ask, x.target]), [['pair', LOGIN]]);
  await t.deliver(LOGIN, {}, answer(undefined));
  assert.equal(t.paired().length, 1);
});

test('#5414 the wallet page opened by itself asks no window above it', async () => {
  const t = await open({ alone: true });
  assert.equal(t.toTop.length, 0);
});

// THE ORDER OF THE TWO MESSAGES (kanban #5414): the login page's answer and the lobby's sealed wallet, whichever arrives first. Both are the login page's own (installPocket), whose
// signed-in wallet names no federation: only the sealing (prepare) knows it. The answer is held back by the test, so the order is the same in every run. Each case has a federation and
// a wallet of its own: a call of the lock client with that invite can come from this one frame only
let made = 0;
const aCase = () => { const b = (0x20 + ++made).toString(16); return { seed: b.repeat(32), fed: inviteForGuardians(fromHex(b.repeat(32)), [{ peer: 0, url: 'wss://guardian.example' }]) }; };
const openHeld = (seed) => open({ signedIn: seed, held: true, idb: true, federation: null });
const handSealed = (t) => { const h = t.login.handover(); assert.ok(h.walletSealed); return t.deliver(NODE, t.parent, { proto: WALLET_FRAME_PROTO, t: WALLET_MSG.sealed, sealed: h.walletSealed, login: `${LOGIN}/verify.html` }); };
const sealing = async (t, more) => assert.equal((await t.login.prepare(more)).ok, true);
const calls = () => globalThis.lockCalls || [];
const openedIn = (invite) => calls().some((c) => c.includes(invite));
// what the lobby is told of the balance: never the words of this fault (no guardian is there, so it is no number either)
const balanceSaid = async (t) => { const a = await t.askFrame(9, 'balance'); assert.ok(a, 'the balance ask was answered'); return JSON.stringify(a); };
const newHere = (t) => [...t.store.keys()].some((k) => k.endsWith('.elsewhere'));

test('#5414 the answer first, the sealed wallet second: the wallet opens in the federation the sealing named, started once', async () => {
  const { seed, fed } = aCase(), t = await openHeld(seed);
  await sealing(t, { federation: fed });
  await t.letAnswer();
  assert.deepEqual(t.paired().map((m) => m.how), ['top']);
  assert.ok(await until(() => openedIn(fed)), 'opened by the answer alone');
  assert.doesNotMatch(await balanceSaid(t), /no federation/);
  await handSealed(t);
  assert.equal(t.paired().length, 1, 'the sealed wallet starts nothing again');
});

test('#5414 the sealed wallet first, the answer second: opened in its federation, started once', async () => {
  const { seed, fed } = aCase(), t = await openHeld(seed);
  await sealing(t, { federation: fed });
  await handSealed(t);
  assert.equal(t.paired().length, 0, 'nothing here opens it yet');
  assert.equal(openedIn(fed), false);
  await t.letAnswer();
  assert.ok(await until(() => openedIn(fed)));
  await handSealed(t);
  assert.deepEqual(t.paired().map((m) => m.how), ['top']);
});

test('#5414 an answer that names no federation first, then the sealed wallet with one: the wallet opens in it, started again once', async () => {
  const { seed, fed } = aCase(), t = await openHeld(seed), before = noFederation.length;
  await sealing(t);   // at the sign-in (verify-page.js signed): the wallet key is made, the federation is not known yet. The pairing popup answers like this too
  await t.letAnswer();
  assert.deepEqual(t.paired().map((m) => m.how), ['top']);
  assert.ok(await until(() => noFederation.length > before), 'it runs without a federation');
  assert.equal(openedIn(fed), false);
  await sealing(t, { federation: fed });
  await handSealed(t);
  assert.ok(await until(() => openedIn(fed)), 'the federation of the sealed wallet was opened');
  assert.doesNotMatch(await balanceSaid(t), /no federation/);
  await handSealed(t);   // the lobby hands it over again after every pairing
  assert.deepEqual(t.paired().map((m) => m.how), ['top', 'kept-key']);
});

test('#5414 a wallet with a pocket that runs without a federation takes the sealed one: the pocket is still there', async () => {
  const { seed, fed } = aCase(), round = 'ab'.repeat(32), t = await openHeld(seed);
  globalThis.pocketRows = JSON.stringify([{ round, amountMsat: '21000', state: 'funded', paidMsat: '0', closeMs: Date.now() + 3600000 }]);
  await sealing(t);
  try { await t.letAnswer(); } finally { globalThis.pocketRows = null; }   // from here on only the running frame knows of it
  await sealing(t, { federation: fed });
  await handSealed(t);
  assert.ok(await until(() => openedIn(fed)));
  const reply = await t.askFrame(7, 'pockets');
  assert.equal(reply.ok, true);
  assert.ok(JSON.stringify(reply).includes(round), 'the pocket of the wallet that ran before');
});

test('#5414 a sealed federation the wallet does not take starts it again once, not with every hand-over', async () => {
  const { seed } = aCase(), t = await openHeld(seed);
  await sealing(t);
  await t.letAnswer();
  await sealing(t, { federation: 'no-invite' });
  for (let i = 0; i < 3; i++) await handSealed(t);
  assert.equal(t.paired().length, 2);
});

test('#5414 the answer first, for a wallet this browser is new to: that is noted from the answer alone', async () => {
  const { seed, fed } = aCase(), t = await openHeld(seed);
  await sealing(t, { federation: fed, elsewhere: true });
  await t.letAnswer();
  assert.equal(newHere(t), true);
  const known = aCase(), u = await openHeld(known.seed);
  await sealing(u, { federation: known.fed });
  await u.letAnswer();
  assert.equal(u.paired().length, 1);
  assert.equal(newHere(u), false, 'not for one it knows');
});

// TWO TABS OF ONE BROWSER, TWO ACCOUNTS, ONE NODE (kanban #8110): the wallet key and the frame's kept keys are the browser's, and so is the one sealed wallet at the node: the last sign-in's.
// Tab 1 (account A) loads its lobby again after tab 2 signed in as B: the lobby hands it B's sealed wallet, the login page on top of tab 1 still holds A
let askedNo = 100;   // askFrame finds the first answer to an id: each ask has its own
const playerOf = async (t) => { const a = await t.askFrame(++askedNo, 'hello'); assert.ok(a && a.ok, 'the frame answers'); return a.player; };
async function twoTabs() {
  const A = aCase(), B = aCase(), browser = { doc: { cookie: '' }, idb: memoryIdb() }, tab = (seed) => open({ signedIn: seed, held: true, browser, federation: null });
  const first = await tab(A.seed); await sealing(first); await first.letAnswer();
  const a = await playerOf(first);
  const two = await tab(B.seed); await sealing(two); await two.letAnswer();   // without a federation: a call with B's invite below comes from tab 1 only
  const b = await playerOf(two); assert.notEqual(a, b);
  await sealing(two, { federation: B.fed });
  const t = await tab(A.seed); await sealing(t, { federation: A.fed });
  return { A, B, a, b, t, handB: () => handSealed({ login: two.login, deliver: t.deliver, parent: t.parent }) };
}

test('#8110 two tabs, two accounts: the top answers first, then the node hands the other account\'s sealed wallet: this tab stays on its own', async () => {
  const { A, B, a, t, handB } = await twoTabs();
  await t.letAnswer();
  assert.equal(await playerOf(t), a);
  await handB(); await handB();   // the lobby hands it over again after every pairing
  await wait(100);
  assert.equal(await playerOf(t), a, 'the wallet of the one signed in here');
  assert.deepEqual(t.paired().map((m) => m.how), ['top']);
  assert.ok(await until(() => openedIn(A.fed)));
  assert.equal(openedIn(B.fed), false, 'the other account\'s wallet was not opened here');
});

test('#8110 two tabs, two accounts: the other account\'s sealed wallet first, then the top answers: this tab goes to its own and stays', async () => {
  const { A, a, b, t, handB } = await twoTabs();
  await handB();
  assert.equal(await playerOf(t), b, 'the sealed wallet opened: the action ran');
  await t.letAnswer();
  await handB();
  await wait(100);
  assert.equal(await playerOf(t), a, 'the wallet of the one signed in here');
  assert.deepEqual(t.paired().map((m) => m.how), ['kept-key', 'top']);
  assert.ok(await until(() => openedIn(A.fed)));
});

// THE WORD "MADE JUST NOW" IN THE ANSWER OF THE PAGE ON TOP (kanban #8110): the answer may come before the sealed wallet, and the frame decides about the read-back at once
const seen = (t, seed) => ({ opened: t.store.has('arena.frame.opened.' + seed.slice(0, 16)), recover: t.store.has('arena.recover.' + toHex(sha256(fromHex(seed))).slice(0, 16)) });
const NEITHER = { opened: false, recover: false }, BOTH = { opened: true, recover: true };
const answerFirst = async (...sealings) => {
  const { seed, fed } = aCase(), t = await openHeld(seed);
  for (const more of sealings) await sealing(t, { federation: fed, ...more });
  await t.letAnswer();
  assert.ok(await until(() => openedIn(fed)), 'opened by the answer alone');
  return { t, seed };
};

test('#8110 the answer first, the sealed wallet second, for a wallet made just now: it is not marked for a read-back', async () => {
  const { t, seed } = await answerFirst({ made: Date.now() });
  assert.deepEqual(seen(t, seed), NEITHER);
  await handSealed(t);
  assert.deepEqual(seen(t, seed), NEITHER);
});

test('#8110 the sealed wallet first, the answer second, for a wallet made just now: not marked', async () => {
  const { seed, fed } = aCase(), t = await openHeld(seed);
  await sealing(t, { federation: fed, made: Date.now() });
  await handSealed(t);
  await t.letAnswer();
  assert.ok(await until(() => openedIn(fed)));
  assert.deepEqual(seen(t, seed), NEITHER);
});

test('#8110 the answer first, a wallet not made now: marked for the read-back', async () => {
  for (const more of [{}, { made: Date.now() - 180000 }]) {
    const { t, seed } = await answerFirst(more);
    assert.deepEqual(seen(t, seed), BOTH, JSON.stringify(more));
  }
});

test('#8110 the next sealing without the mark: the answer names none, the wallet is marked for the read-back', async () => {
  const { t, seed } = await answerFirst({ made: Date.now() }, {});
  assert.deepEqual(seen(t, seed), BOTH);
});

// A SECOND START OF THE SAME WALLET (kanban #8110; Safari, measured: 25 ms after the first): the lobby's sealed wallet names other nodes than the answer of the page on top. `body` runs with the
// first open under way (`hold`: its lock client answers only after `release`), or refused already
const twoStarts = async ({ made, hold = true }, body) => {
  const { seed, fed } = aCase(), browser = { doc: { cookie: '' }, idb: memoryIdb() }; let release = () => {};
  if (hold) globalThis.lockHold = new Promise((ok) => { release = () => { globalThis.lockHold = null; ok(); }; });
  try {
    const t = await open({ signedIn: seed, held: true, browser, federation: null });
    await sealing(t, { federation: fed, made });
    await t.letAnswer();
    assert.ok(await until(() => openedIn(fed)), 'the first open is under way');
    await wait(50);
    const first = seen(t, seed);
    // what the open keeps first: one row of this wallet's store
    const id = inviteFederationId(fed), idHex = toHex(id), secret = walletSecretFor(fromHex(seed), id);
    t.store.set(`arena.walletdb.${idHex.slice(0, 16)}.${toHex(sha256(secret)).slice(0, 16)}.x`, '00');
    assert.ok(phraseWalletEntries(globalThis.localStorage, seed, idHex) > 0, 'the row counts as kept');
    const again = async () => {
      const sealed = await sealWallet(walletKeyOf(browser.doc.cookie), { seed, nwc: null, nodes: [], federation: fed, made });
      await t.deliver(NODE, t.parent, { proto: WALLET_FRAME_PROTO, t: WALLET_MSG.sealed, sealed, login: `${LOGIN}/verify.html` });
      assert.ok(await until(() => t.paired().some((m) => m.how === 'kept-key')), 'started a second time');
      await wait(100);
    };
    await body({ t, first, again, release, now: () => seen(t, seed) });
  } finally {
    const n = calls().length; release();
    if (hold) { await until(() => calls().length > n); await wait(50); }   // the refused open has settled: the turn is free for the next case
  }
};

test('#8110 a second start while the first open as new is under way: not marked for a read-back', async () => {
  await twoStarts({ made: Date.now() }, async ({ first, again, now }) => {
    assert.deepEqual(first, NEITHER, 'the first start opens it as new');
    await again();
    assert.deepEqual(now(), NEITHER);
  });
});

test('#8110 the first open as new FAILS while the second start waits for it: the second is marked for the read-back', async () => {
  await twoStarts({ made: Date.now() }, async ({ first, again, release, now }) => {
    assert.deepEqual(first, NEITHER);
    await again();
    release();
    assert.ok(await until(() => now().recover), 'read in full, as after any open that failed');
    assert.deepEqual(now(), BOTH);
  });
});

test('#8110 a second start of a wallet not made now: marked for the read-back from the first start on', async () => {
  await twoStarts({ made: Date.now() - 180000 }, async ({ first, again, now }) => {
    assert.deepEqual(first, BOTH);
    await again();
    assert.deepEqual(now(), BOTH);
  });
});

test('#8110 a second start after the first open as new has failed: marked for the read-back', async () => {
  await twoStarts({ made: Date.now(), hold: false }, async ({ first, again, now }) => {
    assert.deepEqual(first, NEITHER);
    await again();
    assert.ok(await until(() => now().recover));
    assert.deepEqual(now(), BOTH);
  });
});

// BOTH HAND-OVERS AT ONCE (kanban #8110; Safari, measured: a start by the top's answer, a second by the sealed wallet 31 ms after it). The frame's own keep of the login is held back, so that
// each of the two has found no wallet running and waits there; then both go on
test('#8110 the answer from the top and the sealed wallet arrive together: the wallet is started once', async () => {
  const { seed, fed } = aCase(), gate = { db: 'arena-wallet-frame', waiting: 0 }, browser = { doc: { cookie: '' }, idb: memoryIdb(gate) };
  const t = await open({ signedIn: seed, held: true, browser, federation: null });
  await sealing(t, { federation: fed });
  globalThis.document.cookie = browser.doc.cookie;   // this browser lets the frame read the wallet key's cookie
  let release; gate.hold = new Promise((ok) => { release = ok; });
  const top = t.letAnswer(), lobby = handSealed(t);
  assert.ok(await until(() => gate.waiting === 2), 'both hand-overs are past the first look');
  assert.equal(t.paired().length, 0, 'no wallet runs yet');
  gate.hold = null; release(); await top; await lobby;
  assert.ok(await until(() => openedIn(fed)), 'the wallet was opened');
  await wait(100);
  assert.equal(t.paired().length, 1, `started once, not by ${t.paired().map((m) => m.how).join(' and ')}`);
});

// A RELAY THAT KEEPS WHAT IS SENT TO IT AND A LOCK CLIENT WHOSE JOIN SUCCEEDS once `release` is called (kanban #8110): the open as new ends well. `second`: the lobby hands its sealed
// wallet while that open is under way. `between`: run after both starts have asked the relay, before the open ends
const good = async (second, between = async () => {}) => {
  const Sock = globalThis.WebSocket, kept = new Map();
  const Relay = class extends EventTarget {
    constructor() { super(); setTimeout(() => this.onopen && this.onopen(), 0); }
    close() {}
    send(x) { const m = JSON.parse(x), say = (...r) => setTimeout(() => this.onmessage && this.onmessage({ data: JSON.stringify(r) }), 1), of = (e) => `${e.pubkey} ${e.tags.find((t) => t[0] === 'd')?.[1]}`;
      if (m[0] === 'EVENT') { kept.set(of(m[1]), m[1]); say('OK', m[1].id, true, ''); return; }
      if (m[0] !== 'REQ') return;
      const e = kept.get(`${m[2].authors?.[0]} ${m[2]['#d']?.[0]}`); if (e) say('EVENT', m[1], e); setTimeout(() => say('EOSE', m[1]), 2); }
  };
  globalThis.WebSocket = Relay;
  const recovered = []; globalThis.lockClientFake = new Proxy({}, { get: (_, k) => (k === 'then' ? undefined : async () => { if (k === 'recoverAfresh') recovered.push(1); return k === 'issuingDetail' ? '[]' : k === 'guardians' ? '{}' : '0'; }) });
  const { seed, fed } = aCase(), browser = { doc: { cookie: '' }, idb: memoryIdb() }; let release; globalThis.lockHold = new Promise((ok) => { release = () => { globalThis.lockHold = null; ok(); }; });
  try {
    const made = Date.now(), t = await open({ signedIn: seed, held: true, browser, federation: null });
    await sealing(t, { federation: fed, made }); await t.letAnswer(); assert.ok(await until(() => openedIn(fed)));
    if (second) { const sealed = await sealWallet(walletKeyOf(browser.doc.cookie), { seed, nwc: null, nodes: [], federation: fed, made }); await t.deliver(NODE, t.parent, { proto: WALLET_FRAME_PROTO, t: WALLET_MSG.sealed, sealed, login: `${LOGIN}/verify.html` }); assert.ok(await until(() => t.paired().length === 2)); }
    await wait(400);   // the relay has answered, the open is still under way (a real one takes seconds)
    const id = inviteFederationId(fed); t.store.set(`arena.walletdb.${toHex(id).slice(0, 16)}.${toHex(sha256(walletSecretFor(fromHex(seed), id))).slice(0, 16)}.x`, '00');
    await between({ seed, id, Relay });
    release(); await until(() => seen(t, seed).opened, 4000);
    let doubted = false; for (let i = 0; i < 60; i++) { doubted ||= [...t.store.keys()].some((k) => k.startsWith('arena.wallet.recheck.')); await wait(10); }
    return { starts: t.paired().length, ...seen(t, seed), doubted, recovered: recovered.length };
  } finally { release(); globalThis.WebSocket = Sock; globalThis.lockClientFake = null; }
};
test('#8110 one start of a wallet made just now, opened as new: not read back', async () => {
  const r = await good(false);
  assert.ok(r.opened); assert.equal(r.doubted || r.recovered > 0, false, JSON.stringify(r));
});
test('#8110 a second start waits for the open as new that succeeds: not read back either', async () => {
  const r = await good(true);
  assert.equal(r.starts, 2); assert.ok(r.opened); assert.equal(r.doubted || r.recovered > 0, false, JSON.stringify(r));
});
test("#8110 another copy's mark appears after both starts have looked: the second start is marked for the read-back", async () => {
  const r = await good(true, async ({ seed, id, Relay }) => {
    assert.ok(await usedMarks({ curve: pageCurve, WebSocketImpl: Relay }).save({ secret: walletSecretFor(fromHex(seed), id), federation: toHex(id), copy: '02'.repeat(16) }), "the other copy's mark is kept");
  });
  assert.equal(r.starts, 2); assert.ok(r.doubted, JSON.stringify(r));
});

// THE OLD WAY, BOTH HAND-OVERS WAITING (kanban #8110): the opener's answer names no federation, the sealed wallet beside it does; both are past the first look before either starts the wallet
test('#8110 old way (login tab as opener), answer without federation beside the sealed wallet: the wallet has its federation', async () => {
  const { seed, fed } = aCase(), gate = { db: 'arena-wallet-frame', waiting: 0 }, browser = { doc: { cookie: '' }, idb: memoryIdb(gate) };
  const t = await open({ signedIn: seed, held: true, browser, federation: null, flat: true, opener: { postMessage() {} } });
  await sealing(t);   // signed in: key made, no federation named yet
  const plainAnswer = pairedMessage({ seedHex: seed, nwc: null, nodes: NODES, federation: null }, null);
  await sealing(t, { federation: fed });
  globalThis.document.cookie = browser.doc.cookie;
  let release; gate.hold = new Promise((ok) => { release = ok; });
  const answered = t.deliver(LOGIN, {}, plainAnswer);
  assert.ok(await until(() => gate.waiting === 1), 'the answer waits in its keep');
  const lobby = handSealed(t);
  assert.ok(await until(() => gate.waiting === 2), 'the sealed one waits too');
  assert.equal(t.paired().length, 0);
  gate.hold = null; release(); await answered; await lobby;
  await handSealed(t); await wait(150);   // the lobby answers wantsSealed of every start
  await handSealed(t); await wait(150);
  const said = await balanceSaid(t);
  assert.doesNotMatch(said, /no federation/); assert.ok(openedIn(fed), 'the wallet was opened in the sealed federation');
});

// kanban #8379: the login page names the player of a pocket (verify-page.js, `pocketPlayer`) and the wallet frame says who he is at its hello. Were they two keys, no pocket would be its own player's
test('#8379 the player the login page names is the one the wallet frame says: a wallet made now, one opened with its 12 or 24 words, a Nostr login', async () => {
  const PAGE = readFileSync(new URL('../src/verify-page.js', import.meta.url), 'utf8'), says = /pocketPlayer: (hex\(pageCurve\.pointX\(identitySecretFor\(who\)\)\))/.exec(PAGE);
  assert.ok(says, 'verify-page.js names the player');
  const named = new Function('who', 'pageCurve', 'identitySecretFor', 'hex', `return ${says[1]};`);
  const made = newShortWallet(), long = seedFromPhrase(phraseFromSeed(fromHex('5c'.repeat(32))).phrase), short = seedFromPhrase(made.phrase);
  assert.ok(long.ok && short.ok); assert.deepEqual(toHex(short.seed), toHex(made.seed));
  const seen = new Set();
  for (const [how, seed] of [['made now', made.seed], ['24 words', long.seed], ['Nostr', await derivedSeed(fromHex('5d'.repeat(32)))]]) {
    const t = await open({ signedIn: toHex(seed) });
    assert.ok(await until(() => t.paired().length === 1), `${how}: the frame paired`);
    const hello = await t.askFrame(8379, 'hello');
    assert.ok(hello && hello.ok, `${how}: ${JSON.stringify(hello)}`); assert.match(hello.player, /^[0-9a-f]{64}$/);
    assert.equal(named(seed, pageCurve, identitySecretFor, toHex), hello.player, how); seen.add(hello.player);
  }
  assert.equal(seen.size, 3);
});
