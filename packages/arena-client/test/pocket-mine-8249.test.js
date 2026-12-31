// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #8249: the page's question before a paid press - may a stake be paid out of this tab's pocket?
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { startPocketLobby, NO_HOSTER_WORDS } from '../src/pocket-lobby.js';

const page = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const MINE = 'ab'.repeat(32), NEXT = 'cd'.repeat(32), PLAYER = '12'.repeat(32);
/** The page's function over a fake pocket module and fake storages. `writes`: every write to either storage.
 *  By default a signed-in pocket tab: `from` 'pocket', the wallet frame's two keys in the browser, no sign-in mark, no `out`. */
function lift({ pocket, player = PLAYER, phrase = MINE, list, from = 'pocket', frame = true, login = true, tabSignin, signin, note } = {}) {
  const at = page.match(/^( *)window\.ARENA_POCKET_MINE = async[\s\S]*?\n\1\};\n/m);
  assert.ok(at, 'the page has ARENA_POCKET_MINE');
  const writes = [], kept = list === undefined ? [{ hex: MINE, from: 'pocket', ...(player ? { player } : {}) }] : list;
  const store = (m) => ({ getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => writes.push([k, v]), removeItem: (k) => writes.push([k]) });
  const session = new Map([['arena.player.seed', phrase]]), local = new Map([['arena.seeds', JSON.stringify(kept)]]);
  if (from) session.set('arena.player.seed.from', from);
  if (tabSignin) session.set('arena.pocket.signin', tabSignin);
  if (frame) local.set('arena.wallet.frame', 'https://frame.example');
  if (login) local.set('arena.wallet.login', 'login');
  if (signin) local.set('arena.pocket.signin', signin);
  if (note) local.set('arena.pocket.player', note);
  const window = pocket ? { ARENA_POCKET: pocket } : {};
  new Function('window', 'sessionStorage', 'vault', at[0])(window, store(session), () => store(local));
  return { ask: window.ARENA_POCKET_MINE, writes, session };
}
/** `says(n)`: what `owns` answers at its n-th ask. */
function wallet({ connected = true, says = () => true } = {}) {
  const w = { readies: [], asks: [] };
  w.ready = async (ms) => { w.readies.push(ms); return connected ? { ok: true } : { ok: false, why: 'the wallet is not connected yet' }; };
  w.owns = (hex) => { w.asks.push(hex); return says(w.asks.length); };
  return w;
}

test('#8249 a pocket that names a player, the wallet frame never connects: not ok, the frame was asked, nothing written', async () => {
  const w = wallet({ connected: false }), p = lift({ pocket: w });
  assert.deepEqual(await p.ask(5, 5), { ok: false, why: 'the wallet is not connected yet' });
  assert.deepEqual([w.readies, w.asks, p.writes], [[5], [], []]);
});

test('#8249 connected and the pocket is this player\'s: ok at once', async () => {
  const w = wallet(), p = lift({ pocket: w });
  assert.deepEqual(await p.ask(5, 5), { ok: true });
  assert.deepEqual([w.asks, p.writes], [[MINE], []]);
});

test('#8249 connected, the wallet says so only at the third ask: ok', async () => {
  const w = wallet({ says: (n) => n >= 3 }), p = lift({ pocket: w });
  assert.deepEqual(await p.ask(5, 5000), { ok: true });
  assert.equal(w.asks.length, 3);
});

test('#8249 connected, the wallet never says so: not ok once the time is up', async () => {
  const w = wallet({ says: () => false }), p = lift({ pocket: w });
  assert.deepEqual(await p.ask(5, 1), { ok: false, why: 'the wallet has not said that this pocket is yours' });
  assert.deepEqual(p.writes, []);
});

test('#8249 the tab takes another phrase while it waits: not ok', async () => {
  let p; const w = wallet({ says: (n) => { if (n === 1) p.session.set('arena.player.seed', NEXT); return n > 1; } });
  p = lift({ pocket: w });
  assert.equal((await p.ask(5, 5000)).ok, false);
});

test('#8249 a throw from the frame: not ok, with its words', async () => {
  const p = lift({ pocket: { ready: async () => { throw new Error('the frame is gone'); }, owns: () => true } });
  assert.deepEqual(await p.ask(5, 5), { ok: false, why: 'the frame is gone' });
});

test('#8249 a pocket that names nobody: ok, the frame is not asked; a phrase that is no pocket: ok, no module needed', async () => {
  for (const o of [{ player: null }, { player: 'x' }]) {
    const w = wallet({ connected: false }), p = lift({ ...o, pocket: w });
    assert.deepEqual(await p.ask(5, 5), { ok: true }, JSON.stringify(o));
    assert.deepEqual(w.readies, []);
  }
  for (const from of ['page', null]) assert.deepEqual(await lift({ from, phrase: NEXT }).ask(5, 5), { ok: true }, String(from));
});

const OUT = { ok: false, why: 'you are logged out in this browser: sign in again' };
const GONE = { ok: false, why: 'this pocket is not kept here: sign in again' };
const WAS_OUT = { ok: false, why: 'this pocket was logged out: sign in again to have its sats' };
/** Refused, the frame neither waited for nor asked, nothing written. */
async function refused(o, want) {
  const w = wallet(), p = lift({ pocket: w, ...o });
  assert.deepEqual(await p.ask(5, 5), want, JSON.stringify(o));
  assert.deepEqual([w.readies, w.asks, p.writes], [[], [], []], JSON.stringify(o));
}

test('#8261 logged out in this browser (the frame\'s keys are gone): not ok, the frame is not asked', async () => {
  for (const o of [{ frame: false, login: false }, { frame: false }, { login: false }, { login: false, player: null }]) await refused(o, OUT);
});

test('#8261 the tab has a sign-in mark, the browser none: not ok', async () => {
  for (const o of [{ tabSignin: '1' }, { tabSignin: '1', player: null }]) await refused(o, OUT);
  assert.deepEqual(await lift({ pocket: wallet(), tabSignin: '1', signin: '1' }).ask(5, 5), { ok: true });
});

test('#8261 a pocket tab without the pocket module: not ok', async () => {
  for (const o of [{ pocket: null }, { pocket: null, player: null }]) await refused(o, { ok: false, why: 'the wallet is not connected here: sign in again' });
});

test('#8261 the pocket\'s row is marked out, or there is no row of it: not ok', async () => {
  for (const player of [null, PLAYER]) await refused({ list: [{ hex: MINE, from: 'pocket', out: 1, ...(player ? { player } : {}) }] }, WAS_OUT);
  for (const o of [{ list: [] }, { list: [{ hex: MINE, from: 'page', player: PLAYER }] }, { phrase: NEXT }]) await refused(o, GONE);
});

test('#8261 a list that does not parse: not ok', async () => {
  const p = lift({ pocket: wallet(), list: 'x' }); // JSON.parse gives a string: no filter on it
  assert.equal((await p.ask(5, 5)).ok, false);
});

test('#8249 the frame connects after 30 s: ok, and `say` was called once', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const w = wallet(), said = [], p = lift({ pocket: w });
  w.ready = (ms) => { w.readies.push(ms); return new Promise((go) => setTimeout(() => go({ ok: true }), 30000)); };
  const going = p.ask(undefined, undefined, (x) => said.push(x));
  t.mock.timers.tick(999); assert.equal(said.length, 0);
  t.mock.timers.tick(1); assert.deepEqual(said, ['Waiting for your wallet to answer ...']);
  t.mock.timers.tick(29000);
  assert.deepEqual(await going, { ok: true });
  assert.deepEqual([w.readies, said.length, p.writes], [[90000], 1, []]);
});

test('#8249 connected at once: `say` is not called', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const said = [], p = lift({ pocket: wallet() });
  assert.deepEqual(await p.ask(undefined, undefined, (x) => said.push(x)), { ok: true });
  t.mock.timers.tick(5000);
  assert.deepEqual(said, []);
});

// kanban #8261, after the second critic: somebody else signed in since this tab; and the payers that did not ask at all
const OTHER = '34'.repeat(32), A = '0a'.repeat(32), OLD = '11'.repeat(32), OURS = 'https://arena-verify.github.io';
const storageOf = (o = {}) => { const m = new Map(Object.entries(o)); return { m, get length() { return m.size; }, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), key: (i) => [...m.keys()][i] ?? null }; };
const keys = (seeds, more = {}) => storageOf({ 'arena.wallet.frame': `${OURS}/wallet.html`, 'arena.wallet.login': `${OURS}/login.html`, 'arena.seeds': JSON.stringify(seeds), ...more });
const tabOf = (more = {}) => storageOf({ 'arena.player.seed': OLD, 'arena.player.seed.from': 'pocket', ...more });
/** The page's function over the real pocket module's answers. */
const mine = (local, session, pocket) => { const at = page.match(/^( *)window\.ARENA_POCKET_MINE = async[\s\S]*?\n\1\};\n/m); assert.ok(at); const window = { ARENA_POCKET: pocket }; new Function('window', 'sessionStorage', 'vault', at[0])(window, session, () => local); return window.ARENA_POCKET_MINE; };
const lobby = (local, session, player) => startPocketLobby({ win: { location: { reload: () => {} } }, doc: {}, session, local, curveOf: () => null,
  mount: () => ({ client: { hello: async () => ({ ok: true, player }), balance: async () => ({ ok: false }), key: async () => ({ ok: true }) }, state: { paired: true }, ready: Promise.resolve() }) });

test('#8261 A\'s tab stays open, A logs out elsewhere, B signs in: A\'s old tab pays nothing', async () => {
  const local = keys([{ hex: OLD, from: 'pocket', player: A }], { 'arena.pocket.signin': 'signA' }), session = tabOf({ 'arena.pocket.signin': 'signA' });
  const p = lobby(local, session, A); await new Promise((r) => setTimeout(r, 30));
  try {
    const ask = mine(local, session, p);
    assert.equal((await ask(50, 50)).ok, true, 'control: signed in, his own pocket pays');
    for (const k of ['arena.wallet.frame', 'arena.wallet.login', 'arena.pocket.signin']) local.removeItem(k);
    assert.equal((await ask(50, 50)).ok, false, 'control: logged out, nothing is paid');
    local.setItem('arena.wallet.frame', `${OURS}/wallet.html`); local.setItem('arena.wallet.login', `${OURS}/login.html`); local.setItem('arena.pocket.signin', 'signB');
    const r = await ask(50, 50);
    assert.deepEqual(r, { ok: false, why: 'this browser was signed in again after this tab: sign in here again' });
  } finally { p.stop(); }
});

test('#8261 the same player signed in again in another tab (the browser\'s note names him): his older tab pays', async () => {
  for (const o of [{ tabSignin: '1', signin: '2', note: PLAYER }, { signin: '2', note: PLAYER }, { note: PLAYER.toUpperCase() }]) {
    const w = wallet(), p = lift({ pocket: w, ...o });
    assert.deepEqual(await p.ask(5, 5), { ok: true }, JSON.stringify(o));
    assert.deepEqual([w.asks, p.writes], [[MINE], []]);
  }
  assert.deepEqual(await lift({ pocket: wallet(), player: null, note: OTHER, tabSignin: '1', signin: '2' }).ask(5, 5), { ok: true }, 'a pocket that names nobody stays as it was');
});

test('#8261 the browser\'s note names another player, the tab has no sign-in mark: not ok, the frame is not asked', async () => {
  for (const o of [{ note: OTHER }, { note: OTHER, signin: '2' }, { note: OTHER, tabSignin: '1', signin: '1' }]) await refused(o, { ok: false, why: 'another player is signed in in this browser: sign in again to use this pocket' });
});

test('#8261 a logged-out pocket tab loaded again (no frame, so no module): the withdraw box does not open on the pocket', () => {
  const found = /if \((which === 'withdraw' && .*?)\) \{ let a = ''/.exec(page); assert.ok(found, 'openMoney has the pocket stop');
  const session = tabOf(), local = storageOf({ 'arena.seeds': JSON.stringify([{ hex: OLD, from: 'pocket', out: 1 }]) });
  const p = startPocketLobby({ session, local }); assert.equal(p, null, 'control: no module without the frame\'s keys');
  const stops = (which, s) => new Function('which', 'window', 'sessionStorage', 'return !!(' + found[1] + ')')(which, { ARENA_POCKET: p }, s);
  assert.equal(stops('withdraw', session), true, 'the pocket stop of openMoney lets the withdraw go on: ' + found[1]);
  assert.deepEqual([stops('deposit', session), stops('withdraw', storageOf())], [false, false]);
});

// The three payers, each lifted from the page. `run(tab)` presses it once; `sent` holds what went on towards money
const SEND = /send: (async \(\{ amountMsat, invoice, onStep \}\) => window\.ARENA_MONEY_OUT\([\s\S]*?),\n +say: \(text\)/;
const MOVE = /^( *)move: (async \(\{ from, to, amountMsat, onStep \}\)[\s\S]*?\n\1\}\)),\n/m;
const WITHDRAW = /^( *)window\.ARENA_WITHDRAW = async function[\s\S]*?\n\1\};\n/m;
const lifted = (src, scope) => new Function(...Object.keys(scope), src)(...Object.values(scope));
const PAYERS = {
  'the money box\'s send': (scope) => lifted('return ' + SEND.exec(page)[1], scope)({ amountMsat: 1000, invoice: 'lnbc1' }),
  'the move': (scope) => lifted('return ' + MOVE.exec(page)[2], scope)({ from: 'f1', to: 'f2', amountMsat: 1000 }),
  'the round\'s Withdraw': (scope) => { lifted(WITHDRAW.exec(page)[0], scope); return scope.window.ARENA_WITHDRAW(null); },
};
function press(name, { from = 'pocket', pocket, answer, meanwhile }) {
  const sent = [], asks = [], session = storageOf(from ? { 'arena.player.seed.from': from } : {});
  const window = { ARENA_MONEY_OUT: (run) => run(), ...(pocket ? { ARENA_POCKET: {} } : {}) };
  if (answer) window.ARENA_POCKET_MINE = async (...ms) => { asks.push(ms); if (meanwhile) meanwhile(window); return answer; };
  const scope = { window, sessionStorage: session, ctx: {}, lockClient: async () => null, vault: () => null, seed: 's', inviteOf: (f) => f,
    refusedNow: async () => null, newestKept: () => ({ roundIdHex: 'r' }), wallet: null, roundWallet: async () => { sent.push('round wallet'); return null; },
    ARENACLIENT: { withdrawPlayerWallet: async () => { sent.push('withdraw'); return { ok: true }; }, movePlayerWallet: async () => { sent.push('move'); return { ok: true }; } } };
  return PAYERS[name](scope).then((r) => ({ r, sent, asks }));
}
for (const name of Object.keys(PAYERS)) {
  test('#8261 ' + name + ': a pocket tab asks whose pocket it is and sends nothing when the answer is no', async () => {
    const no = { ok: false, why: 'this pocket was logged out' };
    for (const tab of [{}, { pocket: true }, { pocket: true, from: null }]) {
      const got = await press(name, { ...tab, answer: no });
      assert.deepEqual([got.r, got.sent, got.asks], [{ ok: false, why: 'nothing was paid now: this pocket was logged out' }, [], [[15000, 15000]]], JSON.stringify(tab));
    }
    const blind = await press(name, {});
    assert.deepEqual([blind.r, blind.sent], [{ ok: false, why: 'nothing was paid now: this page cannot ask whose pocket this is' }, []]);
    const yes = await press(name, { answer: { ok: true } });
    assert.deepEqual([yes.sent.length, yes.asks.length], [1, 1], 'control: his own pocket pays');
    const plain = await press(name, { from: 'page', answer: no });
    assert.deepEqual([plain.sent.length, plain.asks.length], [1, 0], 'a tab that is no pocket is asked nothing');
  });
}

test('#8261 the round\'s Withdraw: one that started while the pocket was asked is not started a second time', async () => {
  const got = await press('the round\'s Withdraw', { answer: { ok: true }, meanwhile: (window) => { window.ARENA_WITHDRAWING = true; } });
  assert.deepEqual([got.r, got.sent], [{ ok: false, why: 'a withdraw is already running in this tab' }, []]);
});

// kanban #8261, the third critic: the sign-in that is not noted yet, the wait for the frame, and the second press
const AGAIN = { ok: false, why: 'this browser was signed in again after this tab: sign in here again' };
test('#8261 a tab without a sign-in mark, the browser has one and nobody is noted yet: not ok, the frame is not asked', async () => {
  for (const o of [{ signin: '2' }, { signin: '2', note: '' }]) await refused(o, AGAIN);
});

test('#8261 control: no sign-in mark in the tab or in the browser, nobody noted: the frame is asked and says yes: ok', async () => {
  const w = wallet(), p = lift({ pocket: w });
  assert.deepEqual(await p.ask(5, 5), { ok: true });
  assert.deepEqual([w.readies, w.asks, p.writes], [[5], [MINE], []]);
});

/** A's marked pocket tab, A noted. `meanwhile(local)` happens while the frame is waited for, once in `ready`, once before `owns` first says yes. */
async function duringTheWait(meanwhile, want) {
  for (const at of ['ready', 'owns']) {
    const local = keys([{ hex: OLD, from: 'pocket', player: A }], { 'arena.pocket.signin': 'signA', 'arena.pocket.player': A });
    let asks = 0;
    const pocket = { ready: async () => { if (at === 'ready') meanwhile(local); return { ok: true }; }, owns: () => { if (at === 'ready') return true; if (++asks === 1) return false; meanwhile(local); return true; } };
    assert.deepEqual(await mine(local, tabOf({ 'arena.pocket.signin': 'signA' }), pocket)(5, 5000), want, 'changed during ' + at);
  }
}
test('#8261 another player is noted while the frame is waited for: not ok', async () => {
  await duringTheWait((local) => { local.setItem('arena.pocket.signin', 'signB'); local.setItem('arena.pocket.player', OTHER); },
    { ok: false, why: 'another player is signed in in this browser: sign in again to use this pocket' });
});

test('#8261 the pocket\'s row is marked out while the frame is waited for: not ok', async () => {
  await duringTheWait((local) => local.setItem('arena.seeds', JSON.stringify([{ hex: OLD, from: 'pocket', player: A, out: 1 }])), WAS_OUT);
});

test('#8261 logged out elsewhere while the frame is waited for: not ok', async () => {
  await duringTheWait((local) => { for (const k of ['arena.wallet.frame', 'arena.wallet.login', 'arena.pocket.signin', 'arena.pocket.player']) local.removeItem(k); }, OUT);
});

const RUNNING = 'a withdraw is already running in this tab';
/** The round's Withdraw alone: each press that goes on reaches `roundWallet` once, which answers `wallets()` (nothing: another tab has it). */
function withdraw({ from = 'pocket', mine: answer = () => ({ ok: true }), wallets = async () => null } = {}) {
  const got = { n: 0 };
  const window = { ARENA_POCKET_MINE: () => new Promise((go) => setTimeout(() => go(answer()), 20)) };
  lifted(WITHDRAW.exec(page)[0], { window, sessionStorage: storageOf({ 'arena.player.seed.from': from }), newestKept: () => ({ roundIdHex: 'r' }), wallet: null,
    roundWallet: async () => { got.n++; return wallets(); }, ARENACLIENT: {} });
  got.press = () => window.ARENA_WITHDRAW(null);
  return got;
}
for (const [tab, from] of [['a pocket tab', 'pocket'], ['a plain tab', 'page']]) {
  test('#8261 two presses of Withdraw at the same moment in ' + tab + ': one goes on', async () => {
    const w = withdraw({ from });
    const [first, second] = await Promise.all([w.press(), w.press()]);
    assert.deepEqual([w.n, second.why], [1, RUNNING]);
    assert.match(first.why, /open in another tab/);
  });
}

test('#8261 control: a Withdraw that ends before it collects leaves the next press free', async () => {
  const answers = [{ ok: false, why: 'no' }];
  const refusedOnce = withdraw({ mine: () => answers.shift() || { ok: true } });
  assert.equal((await refusedOnce.press()).why, 'nothing was paid now: no');
  await refusedOnce.press(); await refusedOnce.press();
  assert.equal(refusedOnce.n, 2, 'after the pocket\'s refusal, and after a round wallet held elsewhere');
  for (const from of ['pocket', 'page']) {
    const threw = withdraw({ from, wallets: async () => { throw new Error('boom'); } });
    await assert.rejects(threw.press(), /boom/); await assert.rejects(threw.press(), /boom/);
    assert.equal(threw.n, 2, 'after a throw of roundWallet');
  }
});

// kanban #8415: a row that names no player, and a frame that is connected and names no node for this page: it refuses the session key, which is asked after the lock
const lobbyFor8415 = (state, ready = Promise.resolve()) => { const p = startPocketLobby({ win: {}, doc: {}, session: tabOf(), local: keys([]), mount: () => ({ client: {}, state, ready }) }); p.stop(); return p; };
test('#8415 an unnamed row, the frame connected and naming no node: not ok before any lock, in the words for it', async () => {
  const p = lift({ player: null, pocket: lobbyFor8415({ paired: true, hoster: null }) });
  assert.deepEqual(await p.ask(5, 5), { ok: false, why: NO_HOSTER_WORDS });
  assert.deepEqual(p.writes, []);
});
test('#8415 an unnamed row, a slow or unconnected frame: goes on as today', async () => {
  for (const state of [{ paired: false, hoster: null }, { paired: false, needsTap: true }, { paired: false, stopped: 'x' }]) {
    const p = lift({ player: null, pocket: lobbyFor8415(state, new Promise(() => {})) });
    assert.deepEqual(await p.ask(20, 5), { ok: true }, JSON.stringify(state));
  }
  const gone = lift({ player: null, pocket: { ready: async () => { throw new Error('the frame is gone'); }, owns: () => true } });
  assert.deepEqual(await gone.ask(5, 5), { ok: true });
});
// kanban #8415: the check waits for nothing where the frame is not connected (the key is asked after the lock in any case); a connected one that names no node refuses
const asked8415 = (frame) => { const calls = []; return { calls, pocket: { ...frame, ready: (ms) => { calls.push(ms); return frame.ready(ms); } } }; };
test('#8415 an unnamed row, the frame not connected yet: ok at once, not waited for; connected and naming no node: refused; naming one, or saying no such field: ok at once', async () => {
  const late = asked8415(lobbyFor8415({ paired: false }, new Promise(() => {})));
  assert.deepEqual(await lift({ player: null, pocket: late.pocket }).ask(200, 5), { ok: true });
  assert.deepEqual(late.calls, []);
  const none = asked8415(lobbyFor8415({ paired: true, hoster: null }));
  assert.deepEqual(await lift({ player: null, pocket: none.pocket }).ask(5, 5), { ok: false, why: NO_HOSTER_WORDS });
  assert.deepEqual(none.calls, [5]);
  for (const s of [{ paired: true, hoster: 'aa'.repeat(32) }, { paired: true }]) {
    const has = asked8415(lobbyFor8415(s));
    assert.deepEqual(await lift({ player: null, pocket: has.pocket }).ask(5, 5), { ok: true }, JSON.stringify(s));
    assert.deepEqual(has.calls, []);
  }
});
test('#8415 an unnamed row, logged out elsewhere while the frame is waited for: not ok', async () => {
  let gone, named = false;   // the one wait of such a row: a connected frame that names no node yet, its newer list arriving during the wait
  const p = lift({ player: null, login: true, pocket: { ready: async () => { gone(); named = true; return { ok: true }; }, owns: () => true, hosterKnown: () => named } });
  gone = () => p.session.set('arena.pocket.signin', 'x');
  assert.equal((await p.ask(5, 5)).ok, false);
});
