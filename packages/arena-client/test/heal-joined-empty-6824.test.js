// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6824: A WALLET THAT WAS JOINED EMPTY AFTER A READ-BACK THAT NEVER GOT GOING (#6780) IS READ BACK, once, at a quiet moment. It is known by the copy kept when its store was emptied and
// by the lock client's own word that it is a new wallet. The lock client below is the real one's outline; row 31 has the bytes the shipped client writes (measured 2026-12-22).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { AsyncLocalStorage } from 'node:async_hooks';
import { pageCurve } from '../src/page-curve.js';
import { identitySecretFor } from '../../arena-protocol/src/player-key.js';
import { openPlayerWallet, walletStoreFor, walletSecretFor, setElsewhereSettleMs, healDue, healNote, healWallet, walletRestoring, restoringWords, HEAL_WORDS, HEAL_AGAIN_MS } from '../src/page-lock.js';

setElsewhereSettleMs(5);
// EACH PAGE KEEPS ITS OWN STORAGE: a wallet page goes on looking for thirty seconds after its test is over (its own timers). With one `localStorage` for the file, the page of an earlier test looked into the
// storage of the running one, found the read-back owed there and began it itself, in its stand-in wallet that never ends, holding the read-back's lock: "60 min" in one run of seven (measured 2026-12-28)
const pageStorage = new AsyncLocalStorage(); Object.defineProperty(globalThis, 'localStorage', { get: () => pageStorage.getStore(), configurable: true });
// the relay (kanban #7593): it answers at once and keeps nothing; no test asks the real one. `known`: this copy has looked before, and nobody else used the wallet - these tests are about other reasons to read
globalThis.WebSocket = class extends EventTarget { constructor() { super(); setTimeout(() => this.onopen && this.onopen(), 0); } close() {} send(t) { const m = JSON.parse(t); setTimeout(() => this.onmessage && this.onmessage({ data: JSON.stringify(m[0] === 'REQ' ? ['EOSE', m[1]] : ['OK', m[1].id, true, '']) }), 0); } };
const known = (s) => s.setItem(`arena.wallet.seen.${hex(pageCurve.pointX(identitySecretFor(seed))).slice(0, 16)}.${hex(fed).slice(0, 16)}`, 'none');
// a federation on the list: the wallet page takes no other one from a login page (kanban #7351)
const fed = new Uint8Array(Buffer.from('337ae01ad1e9bb35b5628faad3457e62d69d036efe8a34bcfc20cb31b42bb75e', 'hex')), seed = new Uint8Array(32).fill(0x24), secret = walletSecretFor(seed, fed), INVITE = 'fed11qgqpw9thwvaz7te3xgmjuvpwxqhrzw' + 'q'.repeat(20), hex = (b) => Buffer.from(b).toString('hex');
const FRESH = '01020000', FRESH_PENDING = '00020000', RECOVER_PENDING = '0003010100', RECOVERED = '01020100', wait = (ms) => new Promise((r) => setTimeout(r, ms)), realNow = Date.now.bind(Date); let shift = 0; Date.now = () => realNow() + shift;
const tab = () => { const m = new Map(); return { m, get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null, getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); } }; };
/** The federation holds the notes `all` for this seed; this browser's wallet holds `here`, says `state`, and `old` is the copy kept beside it. */
function world({ all = { aa01: 3000, aa02: 500 }, here = {}, state = FRESH, old = [['2f', 'c0'], ['aa01', 'bb8']], pays = false } = {}) {
  const W = { recover: 'ok', reads: 0, s: tab() }, get = (st, k) => new Map(JSON.parse(st.entries())).get(k), name = () => W.s.key(0).split('.').slice(2, 4).join('.');
  const client = (st) => ({ issuingDetail: async () => { if (W.whileAsked) await W.whileAsked(); return W.issuing ? '[{"txid":"ab"}]' : '[]'; }, withdrawableMsat: async () => '400', withdraw: () => new Promise((ok, no) => { W.withdrawn = ok; W.failed = no; if (pays) st.put('a1ff77', '00'); }), gatewayFees: () => new Promise(() => {}), balanceMsat: async () => String(JSON.parse(st.entries()).filter(([k]) => /^aa/.test(k)).reduce((n, [, v]) => n + parseInt(v, 16), 0)) });
  const fill = (st) => { for (const [k, v] of Object.entries(all)) st.put(k, v.toString(16)); st.put('31', RECOVERED); return client(st); };
  W.LC = { join: async (i, f, x, st) => { if (get(st, '31') === RECOVER_PENDING) { W.resumed = (W.resumed || 0) + 1; return fill(st); } if (get(st, '2f') === undefined) { W.empty = true; st.put('2f', 'c0'); st.put('31', FRESH); } return client(st); },
    recover: async (i, f, x, st) => { W.reads++; if (W.recover === 'refuse') throw new Error('no guardian answered'); st.put('2f', 'c0'); st.put('31', RECOVER_PENDING); if (W.recover === 'half') return new Promise(() => {}); return fill(st); } };
  const st = walletStoreFor(W.s, fed, secret); st.entries(); st.put('2f', 'c0'); if (state) st.put('31', state); for (const [k, v] of Object.entries(here)) st.put(k, v.toString(16));
  W.put = (k, v) => { const x = walletStoreFor(W.s, fed, secret); x.entries(); x.put(k, v); };
  if (old) W.s.setItem(`arena.walletstale.${name()}`, JSON.stringify({ atMs: 1, rows: old }));
  W.open = async (n) => (n ? await import(`../src/page-lock.js?reload-6824-${n}`) : { openPlayerWallet }).openPlayerWallet({ federationId: fed, invite: INVITE, seed, LockClient: W.LC, storage: W.s, joinWaitMs: 2000 });
  W.heal = async (c, o = {}) => healWallet(c, { storage: W.s, seed, federationId: fed, ...o }); W.due = (o) => healDue(W.s, seed, fed, o); W.copies = () => [...W.s.m.keys()].filter((k) => k.startsWith('arena.walletstale.')); return W;
}

test('#6824 a wallet joined empty is read back: the old sats and the ones that came in since; its present rows are kept beside the old copy; it happens once', async () => {
  for (const state of [FRESH, FRESH_PENDING, null]) {
    const W = world({ here: { aa02: 500 }, state }), c = await W.open(), old = W.s.getItem(W.copies()[0]); assert.equal(await c.balanceMsat(), '500'); assert.equal(await W.heal(c), true, String(state)); assert.equal(await c.balanceMsat(), '3500');
    assert.equal(W.reads, 1); assert.equal(W.copies().length, 2); assert.equal(W.s.getItem(W.copies()[0]), old, 'the old copy as it was'); assert.match(W.s.getItem(W.copies()[1]), /aa02/); assert.ok(!W.empty);
    shift += 2 * HEAL_AGAIN_MS; assert.equal(await W.heal(c), false); assert.equal(await W.heal(await W.open(`once-${state}`)), false); assert.equal(W.reads, 1, 'once');
  }
});
test('#6824 nothing happens to an honest wallet: one that was read back, or is being; a new one without an old copy; one whose old copy is of #4904', async () => {
  for (const o of [{ state: RECOVERED }, { state: RECOVER_PENDING }, { old: null }]) assert.equal(world({ here: { aa02: 500 }, ...o }).due(), false, JSON.stringify(o));
  const W = world({ old: null }); W.s.setItem(`arena.walletstale.${W.s.key(0).split('.').slice(2, 4).join('.')}.joined`, '{}'); assert.equal(W.due(), false);
});
test('#6824 not while an invoice is open, something of the wallet is under way, a paid round is open or owed, or the page is busy: the wallet stays as it is, and a try that did not begin does not cost the day', async () => {
  const W = world({ here: { aa02: 500 } }), c = await W.open(), no = async (what, o) => { assert.equal(await W.heal(c, o).catch(() => 'refused') === true, false, what); assert.equal(W.reads, 0, what); assert.equal(await c.balanceMsat(), '500', what); };
  W.s.setItem(`arena.deposit.pending.${hex(fed)}.op1`, JSON.stringify([{ operation: 'op1' }])); await no('an open invoice'); W.s.removeItem(`arena.deposit.pending.${hex(fed)}.op1`);
  W.put('a1ff01', '00'); await no('a state machine that runs'); { const x = walletStoreFor(W.s, fed, secret); x.entries(); x.remove('a1ff01'); }
  await no('the page is busy', { idle: () => false }); W.issuing = true; await no('notes being issued'); W.issuing = false;
  const { saveCollect } = await import('../src/page-lock.js'), { contractFor } = await import('../../arena-node/test/window-fixture.js'), { roundId } = await import('../../arena-protocol/src/contracts.js');
  const round = { ...contractFor([1, 2, 3, 4, 5, 6, 7].map((n) => new Uint8Array(32).fill(n)), 600000n, ['http://x']), stakeMsat: 100000n, entryCloseMs: BigInt(Date.now() + 60000) };
  assert.notEqual(saveCollect(W.s, { roundIdHex: hex(roundId(round)), round, invite: INVITE, nodes: ['https://s.example'], seed }), false); await no('a paid round'); shift += 47 * 3600000; await no('its payout may still be owed'); shift += 2 * 3600000;
  assert.equal(await W.heal(c), true); assert.equal(await c.balanceMsat(), '3500');
});
test('#6824 not while a call of the wallet runs, also one that began while the read-back was still waiting, nor when the page got busy meanwhile: nothing is emptied, and the day is not used up', async () => {
  const W = world({ here: { aa02: 500 } }), c = await W.open(); let quiet = true; const no = async (what) => { await assert.rejects(W.heal(c, { idle: () => quiet }), /not read back now: something is going on/, what); assert.equal(W.reads, 0, what); assert.equal(W.copies().length, 1, what); };
  c.gatewayFees().catch(() => {});   // a read that never ends holds nothing up
  const tapped = c.withdraw('lnbc1', '1000'); await wait(5); await no('a withdrawal that asks its gateway: nothing of it is written yet'); W.failed(new Error('no route')); await tapped.catch(() => {});
  W.whileAsked = async () => { W.whileAsked = null; c.withdraw('lnbc2', '1000').catch(() => {}); await wait(5); }; await no('a withdrawal tapped during the wait'); W.withdrawn('paid'); await wait(5);
  W.whileAsked = async () => { W.whileAsked = null; quiet = false; }; await no('a join during the wait'); quiet = true;
  W.whileAsked = async () => { W.whileAsked = null; W.put('a1ff02', '00'); }; await assert.rejects(W.heal(c), /a payment of it is still under way/); { const x = walletStoreFor(W.s, fed, secret); x.entries(); x.remove('a1ff02'); }
  assert.equal(await W.heal(c), true); assert.equal(await c.balanceMsat(), '3500'); assert.ok(!W.empty);
});
test('#6824 e-cash of this federation on its way, and an invoice of this phrase, hold it up; another federation\'s, another account\'s, evidence, and an invoice long run out do not', async () => {
  const f = hex(fed), g = '99'.repeat(32), W = world(), at = (k, r) => { W.s.setItem(k, typeof r === 'string' ? r : JSON.stringify(r)); const d = W.due(); W.s.removeItem(k); return d; };
  for (const rec of [{ v: 3, state: 'kept', fed: f }, { v: 3, state: 'intent', fed: f.slice(0, 16) }, { v: 3, state: 'handed' }, 'not json']) assert.equal(at('arena.ecash.pending.1', rec), false, JSON.stringify(rec));
  for (const rec of [{ v: 3, state: 'handed', from: f, to: g }, { v: 3, state: 'answered', from: g, to: f }]) assert.equal(at('arena.ecash.exchange.1', rec), false, JSON.stringify(rec));
  for (const [k, rec] of [['pending', { v: 3, state: 'kept', fed: g }], ['pending', { v: 3, state: 'short', fed: f }], ['exchange', { v: 3, state: 'refused', from: f, to: g }], ['exchange', { v: 3, state: 'handed', from: g, to: '88'.repeat(32) }]]) assert.equal(at(`arena.ecash.${k}.1`, rec), true, JSON.stringify(rec));
  const inv = (p) => at(`arena.deposit.pending.${f}.op1`, [{ operation: 'op1', ...p }]), mine = hex(seed).slice(0, 16), now = Date.now();
  assert.deepEqual([inv({ atMs: now, phrase16: mine }), inv({ atMs: now }), inv({}), inv({ atMs: now, phrase16: 'ab'.repeat(8) }), inv({ atMs: now - 49 * 3600000, phrase16: mine })], [false, false, false, true, true]);
  W.s.setItem(`arena.deposit.pending.${f}.op1`, JSON.stringify([{ operation: 'op1' }])); assert.equal(W.due({ invoices: false }), true); const c = await W.open(); assert.equal(await W.heal(c, { invoices: false }), true, 'and all the way through');
});
test('#6824 three days due and not done: the wallet says so, with the reason; never before, never for another wallet, and not once it is done', async () => {
  const W = world(), note = (o) => healNote(W.s, seed, fed, o), c = await W.open(); assert.equal(note(), null); W.put('a1ff01', '00'); shift += 3 * 86400000 - 60000; assert.equal(note(), null); shift += 120000; assert.match(note(), /has to be checked again.*it waits because a payment of it is still under way/);
  { const x = walletStoreFor(W.s, fed, secret); x.entries(); x.remove('a1ff01'); } assert.match(note({ idle: false }), /leave this page open and untouched/); assert.equal(await W.heal(c), true); shift += 9 * 86400000; assert.equal(note(), null);
  const H = world({ state: RECOVERED }); assert.equal(healNote(H.s, seed, fed), null); shift += 9 * 86400000; assert.equal(healNote(H.s, seed, fed), null);
});
test('#6824 broken off half way: the next page goes on with it, says the words meanwhile, and does not begin again; refused before it began: owed, and read on the next look', async () => {
  const W = world({ here: { aa02: 500 } }), c = await W.open(); W.recover = 'half'; W.heal(c).catch(() => {}); await wait(30); const r = walletRestoring(W.s, seed, fed); assert.equal(r.heal, true); assert.equal(restoringWords(r), HEAL_WORDS);
  assert.equal(restoringWords({ heal: true, percent: 40 }), `${HEAL_WORDS} (40 % read)`); assert.match(restoringWords({ percent: 40 }), /being restored on this device: 40 % read/);
  W.recover = 'ok'; const d = await W.open('half'); assert.equal(await d.balanceMsat(), '3500'); await wait(5); assert.deepEqual([W.reads, W.resumed], [1, 1], 'gone on with, not read again'); assert.equal(walletRestoring(W.s, seed, fed), null);
  const X = world({ here: { aa02: 500 } }), e = await X.open(); X.recover = 'refuse'; await assert.rejects(X.heal(e), /no guardian answered/); assert.equal(X.due(), false); X.recover = 'ok'; assert.equal(await e.balanceMsat(), '3500'); assert.ok(!X.empty);
});
test('#6824 a full storage: nothing is emptied, one try a day, and neither a mark nor a pile of copies is left', async () => {
  for (const full of [/^arena\.walletstale\./, /^arena\.wallet\.(recovering|healing)\./]) {
    const W = world({ here: { aa02: 500 } }), c = await W.open(), set = W.s.setItem; W.s.setItem = (k, v) => { if (full.test(k)) throw new Error('QuotaExceededError'); set(k, v); };
    for (let day = 0; day < 4; day++) { await assert.rejects(W.heal(c), /Quota/); assert.equal(await W.heal(c), false, 'once a day'); shift += HEAL_AGAIN_MS - 60000; assert.equal(W.due(), false); shift += 120000; }
    assert.equal(await c.balanceMsat(), '500'); assert.equal(W.copies().length, 1); assert.equal(walletRestoring(W.s, seed, fed), null, 'no mark'); W.s.setItem = set; assert.equal(await W.heal(c), true);
  }
});
test('#6824 #6019 the order: the relay is asked first, with the store full and unmarked, then the wait for money being issued, then the last look; from the mark to the empty store nothing is waited for - healing, and an ordinary read-back', async () => {
  for (const heal of [true, false]) {
    const W = world({ here: { aa02: 500 }, state: heal ? FRESH : RECOVERED }), steps = [], now = () => { const r = new Set(JSON.parse(walletStoreFor(W.s, fed, secret).entries()).map(([k]) => k)); return `${r.has('2f') ? 'full' : 'empty'}${[...W.s.m.keys()].some((k) => k.startsWith('arena.wallet.recovering.')) ? ' marked' : ''}`; };
    let whileRelay = null; W.whileAsked = async () => { steps.push(`issuing: ${now()}`); };
    const set = W.s.setItem, remove = W.s.removeItem; let tick = 0, marked = null, emptied = null; W.s.setItem = (k, v) => { if (k.startsWith('arena.wallet.recovering.')) { marked = tick; queueMicrotask(() => { tick++; }); } set(k, v); }; W.s.removeItem = (k) => { remove(k); if (emptied === null && /^arena\.walletdb\./.test(k)) emptied = tick; };
    const L = await import(`../src/page-lock.js?reload-6824-order-${heal}`); L.setElsewhereSettleMs(5); L.useRestorePoints({ load: async () => { steps.push(`relay: ${now()}`); if (whileRelay) await whileRelay(); await wait(5); return { heard: false, point: null }; }, save: async () => false });
    const go = async (w) => (heal ? healWallet(w, { storage: W.s, seed, federationId: fed }) : w.recoverAfresh()); const w = await L.openPlayerWallet({ federationId: fed, invite: INVITE, seed, LockClient: { ...W.LC }, storage: { ...W.s, get length() { return W.s.m.size; }, setItem: (...x) => W.s.setItem(...x), removeItem: (...x) => W.s.removeItem(...x) }, joinWaitMs: 2000 }); steps.length = 0;
    if (heal) { whileRelay = async () => { whileRelay = null; w.withdraw('lnbc', '1').catch(() => {}); }; await assert.rejects(go(w), /something is going on/, 'a payment that began while the relay was asked'); assert.equal(W.reads, 0); W.withdrawn('paid'); await wait(5); steps.length = 0; marked = emptied = null; }
    await go(w); assert.deepEqual(steps.slice(0, 2), ['relay: full', 'issuing: full']); assert.equal(marked, emptied, 'the mark and the empty store in one step'); assert.notEqual(emptied, null); assert.equal(W.reads, 1); assert.equal(await w.balanceMsat(), '3500');
  }
});
test('#6824 the lobby reads its own wallets back at a quiet moment and says so; with the wallet in the frame it leaves them', async () => {
  const src = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8'), a = src.indexOf('    let healing = false, lastTap'), code = src.slice(a, src.indexOf('    setInterval(() => { window.ARENA_HEAL_WALLETS', a)); assert.ok(a > 0);
  const run = async (win, { taps = 0, game = null, afterMs = 200000 } = {}) => { const asked = [], said = [], on = [], w = { ARENA_WALLETS: new Map([['aa', 'client']]), ARENA_BROWSER_STORE: () => 'store', ARENA_WALLET_RESTORING: () => ({ heal: true, words: 'words' }), ARENA_MONEY_ALERT: { coming: (x) => said.push(x), notComing: () => said.push('') }, ARENA_SUM_BALANCES: async () => said.push('sum'), ...win };
    new Function('window', 'ARENACLIENT', 'walletSeed', 'document', code)(w, { fromHex: (x) => x, healNote: (st, sd, f, o) => `note ${f} ${o.idle}`, healWallet: async (c, o) => { asked.push([c, o.storage, o.seed, o.federationId]); return o.idle(); } }, () => 'seed', { addEventListener: (n, f) => on.push(f), getElementById: (id) => (id === game ? {} : null) });
    shift += afterMs; for (let i = 0; i < taps; i++) on[0](); await w.ARENA_HEAL_WALLETS(); return { asked, said, note: w.ARENA_HEAL_NOTE }; };
  assert.deepEqual(await run({}), { asked: [['client', 'store', 'seed', 'aa']], said: ['', 'sum'], note: 'note aa true' });
  for (const [win, o] of [[{ ARENA_JOIN: { state: 'joining' } }], [{ ARENA_PRESSES_OPEN: { size: 1 } }], [{ ARENA_ORDER_BUSY_UNTIL: Date.now() + 9e6 }], [{ ARENA_OPR_IN_PLAY: () => true }], [{}, { game: 'arena-play-frame' }], [{}, { game: 'arena-client' }], [{}, { taps: 1 }], [{}, { afterMs: 60000 }]]) assert.deepEqual((await run(win, o)).said, [], JSON.stringify([win, o]));
  assert.deepEqual((await run({ ARENA_POCKET: {} })).asked, []);
  assert.deepEqual((await run({ unityInstance: {} })).said, ['', 'sum'], 'Next Block runs in a page of its own: a leftover of it here is no open game');
});
test('#6824 the player\'s own wallet page: no lobby says it is quiet there, so it does, after three minutes without a tap; it shows the words and the note, and the balance after', async () => {
  const W = world({ here: { aa02: 500 } }), s = W.s, set = (k, value) => Object.defineProperty(globalThis, k, { value, configurable: true, writable: true }), made = [], every = [], taps = [], heard = [], { inviteForGuardians } = await import('../../arena-node/src/invite.js'), real = globalThis.setInterval;
  s.setItem('arena.wallet.invite', inviteForGuardians(fed, [{ url: 'wss://g.example/', peer: 0 }])); s.setItem(`arena.frame.opened.${hex(seed).slice(0, 16)}`, '1'); known(s); pageStorage.enterWith(s); set('location', { origin: 'https://login.example', hostname: 'localhost', href: 'https://login.example/wallet.html' });
  set('document', { cookie: '', referrer: '', addEventListener: (n, f, late) => { if (late === true) taps.push(f); }, getElementById: () => null, body: { appendChild() {} }, createElement: () => { const e = { style: {}, appendChild() {} }; made.push(e); return e; } });
  const win = { opener: null, addEventListener: (t, f) => { if (t === 'message') heard.push(f); } }; win.top = win; win.parent = win; set('window', win); globalThis.setInterval = (f, ms) => { every.push([ms, f]); return 0; };
  let sat = 500, go = null, reads = 0; const page = await import('../src/wallet-page.js');
  page.useFrameHooks({ openWallet: async () => ({ balanceMsat: async () => String(sat * 1000), recoverAfresh: async (heal) => { assert.equal(heal.idle(), true); reads++; await new Promise((r) => { go = r; }); W.put('31', RECOVERED); sat = 3500; } }) }); await wait(50);
  for (const f of heard) await f({ origin: 'https://login.example', source: null, data: { proto: 'arena-wallet/1', t: 'paired', seed: hex(seed), nodes: [], federation: s.getItem('arena.wallet.invite') } }); globalThis.setInterval = real; await wait(30);
  const tick = async (ms) => { shift += ms; for (const [e, f] of every) if (e === 20000) f(); for (const [e, f] of every) if (e === 60000) f(); await wait(60); }, shown = () => made.map((e) => String(e.textContent || '')).join(' | ');
  assert.ok(taps.length >= 2); await tick(100000); assert.equal(reads, 0, 'not yet'); taps[0](); await tick(100000); assert.equal(reads, 0, 'tapped meanwhile'); assert.match(shown(), /Balance: 500 sat/);
  await tick(100000); assert.equal(reads, 1); for (const [e, f] of every) if (e === 20000) f(); assert.ok(shown().includes(HEAL_WORDS)); go(); await wait(60); await tick(20000); assert.ok(!shown().includes(HEAL_WORDS)); assert.match(shown(), /Balance: 3500 sat/); assert.equal(reads, 1);
  W.put('31', FRESH); W.put('a1ff01', '00'); await tick(4 * 86400000); await tick(4 * 86400000); assert.match(shown(), /has to be checked again.*a payment of it is still under way/);
});

// kanban #6019: "Balance too low? Read everything", and the look after another device's full read, asked for a read-back with no word and emptied a wallet whose withdrawal was running
const rowsOf = (W) => JSON.parse(walletStoreFor(W.s, fed, secret).entries()).map(([k]) => String(k)), take = (W, k) => { const x = walletStoreFor(W.s, fed, secret); x.entries(); x.remove(k); };
test('#6019 whoever asks: no read-back while a payment of the wallet is under way, an invoice is open, notes are being issued or a call of it runs; it says why, and is done once that is over', async () => {
  const W = world({ here: { aa02: 500 }, state: RECOVERED }), c = await W.open(), no = async (why, ask) => { await assert.rejects(c.recoverAfresh(ask), why); assert.equal(W.reads, 0); assert.equal(await c.balanceMsat(), '500'); };
  W.put('a1ff01', '00'); await no(/not read back now: a payment of it is still under way/); await no(/still under way/, { invoices: false, rounds: false }); take(W, 'a1ff01');
  W.s.setItem(`arena.deposit.pending.${hex(fed)}.op1`, JSON.stringify([{ operation: 'op1' }])); await no(/an invoice of it is still open/); W.s.removeItem(`arena.deposit.pending.${hex(fed)}.op1`);
  W.issuing = true; await no(/money is still arriving/); W.issuing = false; const tapped = c.withdraw('lnbc1', '1'); await no(/something is going on/); W.withdrawn('paid'); await tapped; await wait(2); await no(/something is going on/, { idle: () => false });
  await c.recoverAfresh(); assert.equal(await c.balanceMsat(), '3500'); assert.equal(W.reads, 1);
});
test('#6019 the copy set aside: no later one is written over one that holds a running payment out, and they do not pile up; an ordinary one is replaced', async () => {
  const OP = '15'.repeat(32), pay = `a1${OP}0000fd0213${OP}c93725060100`, W = world({ here: { aa02: 500 }, state: RECOVERED, old: [['2f', 'c0'], [pay, '07']] }), c = await W.open(), first = W.s.getItem(W.copies()[0]);
  for (let i = 0; i < 4; i++) { shift += 1000; await c.recoverAfresh(); } assert.equal(W.reads, 4); assert.equal(W.copies().length, 2); assert.equal(W.s.getItem(W.copies()[0]), first); assert.match(W.copies()[1], /\.after$/);
  const V = world({ here: { aa02: 500 }, state: RECOVERED, old: [['2f', 'c0'], ['a1ff05', '07']] }), d = await V.open(); await d.recoverAfresh(); assert.equal(V.copies().length, 1); assert.match(V.s.getItem(V.copies()[0]), /aa02/);
});
test('#6019 a read-back that began and failed: asked for again in the same page it is read, though the mark is there', async () => {
  const W = world({ here: { aa02: 500 }, state: RECOVERED }), c = await W.open(); W.recover = 'refuse'; await assert.rejects(c.recoverAfresh(), /no guardian answered/); assert.ok([...W.s.m.keys()].some((k) => k.startsWith('arena.wallet.recovering.'))); W.recover = 'ok'; await c.recoverAfresh({ invoices: false, rounds: false }); assert.equal(await c.balanceMsat(), '3500');
});
test('#6019 the player\'s own wallet page: a withdrawal is under way and he taps "Read everything": nothing is emptied, he is told why, and tapped again after it is through it is read', async () => {
  const W = world({ here: { aa02: 500 }, state: RECOVERED, pays: true }), s = W.s, set = (k, value) => Object.defineProperty(globalThis, k, { value, configurable: true, writable: true }), made = [], every = [], taps = [], heard = [], { inviteForGuardians } = await import('../../arena-node/src/invite.js'), real = globalThis.setInterval;
  s.setItem('arena.wallet.invite', inviteForGuardians(fed, [{ url: 'wss://g.example/', peer: 0 }])); s.setItem(`arena.frame.opened.${hex(seed).slice(0, 16)}`, '1'); known(s); pageStorage.enterWith(s); set('location', { origin: 'https://login.example', hostname: 'localhost', href: 'https://login.example/wallet.html' });
  set('document', { cookie: '', referrer: '', addEventListener: (n, f, late) => { if (late === true) taps.push(f); }, getElementById: () => null, body: { appendChild() {} }, createElement: () => { const e = { style: {}, appendChild() {} }; made.push(e); return e; } });
  const win = { opener: null, addEventListener: (t, f) => { if (t === 'message') heard.push(f); } }; win.top = win; win.parent = win; set('window', win); globalThis.setInterval = (f, ms) => { every.push([ms, f]); return 0; };
  let ended = null; const page = await import('../src/wallet-page.js?own-6019');
  // the real openPlayerWallet and freshWallet over the stand-in lock client; its withdraw writes the running step the real one writes (a1) and ends only when the test says so
  page.useFrameHooks({ openWallet: async () => { const c = await W.open(); return c; } });
  await wait(50);
  for (const f of heard) await f({ origin: 'https://login.example', source: null, data: { proto: 'arena-wallet/1', t: 'paired', seed: hex(seed), nodes: [], federation: s.getItem('arena.wallet.invite') } }); globalThis.setInterval = real; await wait(30);

  const by = (t) => made.find((e) => String(e.textContent || '') === t), all = by('Balance too low? Read everything'), go = by('Withdraw'), inv = made.find((e) => 'placeholder' in e), says = () => made.map((e) => String(e.textContent || '')).join(' | '); assert.ok(all && go && inv);
  inv.value = 'lnbc1'; go.onclick(); await wait(50); assert.ok(rowsOf(W).includes('a1ff77'), 'the payment runs'); await all.onclick(); assert.ok(rowsOf(W).includes('a1ff77')); assert.equal(W.reads, 0); assert.match(says(), /Not done: a payment of it is still under way\. Try again when that is through\./);
  assert.ok([...s.m.keys()].some((k) => k.startsWith('arena.wallet.fullread.')), 'asked for stays'); take(W, 'a1ff77'); await all.onclick(); assert.match(says(), /Not done: your wallet is busy, for example with a withdrawal\. Try again/); assert.equal(W.reads, 0);
  W.withdrawn(JSON.stringify({ state: 'Success' })); await wait(30); await all.onclick(); assert.equal(W.reads, 1, says()); assert.match(says(), /Done: this is your full balance/); assert.ok(![...s.m.keys()].some((k) => k.startsWith('arena.wallet.recheck')), 'nothing left to do');
});
test('#6019 #6824 a healing read-back that began and failed, in a page that stays open: it is asked for again by the page itself, within a quarter of an hour, and read', async () => {
  const W = world({ here: { aa02: 500 }, state: FRESH }), s = W.s, set = (k, value) => Object.defineProperty(globalThis, k, { value, configurable: true, writable: true }), made = [], every = [], taps = [], heard = [], { inviteForGuardians } = await import('../../arena-node/src/invite.js'), real = globalThis.setInterval;
  s.setItem('arena.wallet.invite', inviteForGuardians(fed, [{ url: 'wss://g.example/', peer: 0 }])); s.setItem(`arena.frame.opened.${hex(seed).slice(0, 16)}`, '1'); known(s); pageStorage.enterWith(s); set('location', { origin: 'https://login.example', hostname: 'localhost', href: 'https://login.example/wallet.html' });
  set('document', { cookie: '', referrer: '', addEventListener: (n, f, late) => { if (late === true) taps.push(f); }, getElementById: () => null, body: { appendChild() {} }, createElement: () => { const e = { style: {}, appendChild() {} }; made.push(e); return e; } });
  const win = { opener: null, addEventListener: (t, f) => { if (t === 'message') heard.push(f); } }; win.top = win; win.parent = win; set('window', win); globalThis.setInterval = (f, ms) => { every.push([ms, f]); return 0; };
  let ended = null; const page = await import('../src/wallet-page.js?heal-6019');
  // the real openPlayerWallet and freshWallet over the stand-in lock client; its withdraw writes the running step the real one writes (a1) and ends only when the test says so
  page.useFrameHooks({ openWallet: async () => { const c = await W.open(); return c; } });
  await wait(50);
  for (const f of heard) await f({ origin: 'https://login.example', source: null, data: { proto: 'arena-wallet/1', t: 'paired', seed: hex(seed), nodes: [], federation: s.getItem('arena.wallet.invite') } }); globalThis.setInterval = real; await wait(30);


  // a minute of the page's clock is 300 ms here: a read-back takes some 0.2 s of real time whatever that clock says, and at 8 ms a minute it was counted as 15 to 34 of them (measured, kanban #6951)
  const tick = async () => { shift += 60000; for (const [ms, f] of every) if (ms === 20000 || ms === 60000) f(); await wait(300); }, owed = () => [...s.m.keys()].some((k) => k.startsWith('arena.wallet.recovering.'));
  W.recover = 'refuse'; for (let i = 0; i < 30 && !W.reads; i++) await tick(); await wait(50); assert.ok(W.reads >= 1); assert.ok(owed()); W.recover = 'ok'; let n = 0; while (n < 60 && owed()) { await tick(); n++; } assert.ok(n <= 15, `${n} min`); await wait(20);
  assert.ok(rowsOf(W).includes('aa01') && rowsOf(W).includes('aa02')); assert.ok(![...s.m.keys()].some((k) => /arena\.wallet\.(recheck|healing)/.test(k)));
});
test('#6019 the wallet page: sats that are in the wallet some seconds after it was opened are shown without a tap (a wallet read back on a new device said 0 sat)', async () => {
  const W = world({ here: {}, state: RECOVERED }), s = W.s, set = (k, value) => Object.defineProperty(globalThis, k, { value, configurable: true, writable: true }), made = [], every = [], taps = [], heard = [], { inviteForGuardians } = await import('../../arena-node/src/invite.js'), real = globalThis.setInterval;
  s.setItem('arena.wallet.invite', inviteForGuardians(fed, [{ url: 'wss://g.example/', peer: 0 }])); s.setItem(`arena.frame.opened.${hex(seed).slice(0, 16)}`, '1'); known(s); pageStorage.enterWith(s); set('location', { origin: 'https://login.example', hostname: 'localhost', href: 'https://login.example/wallet.html' });
  set('document', { cookie: '', referrer: '', addEventListener: (n, f, late) => { if (late === true) taps.push(f); }, getElementById: () => null, body: { appendChild() {} }, createElement: () => { const e = { style: {}, appendChild() {} }; made.push(e); return e; } });
  const win = { opener: null, addEventListener: (t, f) => { if (t === 'message') heard.push(f); } }; win.top = win; win.parent = win; set('window', win); globalThis.setInterval = (f, ms) => { every.push([ms, f]); return 0; };
  let ended = null; const page = await import('../src/wallet-page.js?shows-6019');
  // the real openPlayerWallet and freshWallet over the stand-in lock client; its withdraw writes the running step the real one writes (a1) and ends only when the test says so
  page.useFrameHooks({ openWallet: async () => { const c = await W.open(); return c; } });
  await wait(50);
  for (const f of heard) await f({ origin: 'https://login.example', source: null, data: { proto: 'arena-wallet/1', t: 'paired', seed: hex(seed), nodes: [], federation: s.getItem('arena.wallet.invite') } }); globalThis.setInterval = real; await wait(30);


  const shows = () => made.map((e) => String(e.textContent || '')).filter((t) => /^(Balance: |Reading your balance)/.test(t)).join(' | '), look = async () => { for (const [ms, f] of every) if (ms === 20000) f(); await wait(10); };
  assert.equal(shows(), 'Reading your balance\u2026', 'not 0 while the notes may still come'); W.put('aa05', (300000).toString(16)); await wait(2100); assert.equal(shows(), 'Balance: 300 sat', 'within two seconds');
  take(W, 'aa05'); shift += 31000; await look(); assert.equal(shows(), 'Balance: 0 sat', 'an empty wallet says so after half a minute'); W.put('aa06', (20000).toString(16)); await look(); assert.equal(shows(), 'Balance: 20 sat', 'and later sats at the next look');
});
