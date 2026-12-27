// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE GAME OPENS WHILE THE WALLET STILL OPENS (kanban #5990): a head-to-head game and a market make their entry inside the game, so the tap opens
// them at once. A hidden move asked there waits for the wallet, with words over the game, and nothing is locked once the round closes too soon; an
// order at a price is answered at once and placed by no one. The page's own lines are run here, on a clock the test moves.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const HTML = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const between = (from, to) => { const a = HTML.indexOf(from), b = HTML.indexOf(to, a + from.length); assert.ok(a > 0 && b > a, `the page has ${from.trim().slice(0, 60)}`); return HTML.slice(a, b); };
const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
const RID = 'r1';

/** A page with its wallet not yet open: the helpers, the confirm request handler and the act that makes a stake, on its own clock. */
function page({ closeIn = 120000, hosterWaits = false, acts = [], clock = { now: 1_000_000, timers: [] } } = {}) {
  const t0 = clock.now, said = [], answers = [];
  const window = { ARENA_LOBBY_ROWS: [{ id: RID, entryCloseMs: t0 + closeIn }], ARENA_HOSTER_WAITS: () => hosterWaits, ARENA_H2H_LEAD_MS: () => 15000, ARENA_CONFIRM_SEEN: [],
    ARENA_CONFIRM_ACTS: { stake: async (req) => { acts.push(['stake', req.id, clock.now - t0]); return { ok: true, result: { entry: 'e'.repeat(64) } }; }, order: async (req) => { acts.push(['order', req.id]); return { ok: true, result: { entry: 'f'.repeat(64) } }; } } };
  let box = null;
  const el = () => ({ style: {}, kids: [], setAttribute() {}, appendChild(c) { this.kids.push(c); if (c.id === 'arena-wallet-wait') box = c; }, remove() { if (box === this) box = null; },
    set textContent(v) { said.push(v); }, get textContent() { return ''; } });
  const document = { getElementById: () => box, createElement: el, body: el() };
  const Clock = { now: () => clock.now };
  const later = (f, ms) => clock.timers.push({ at: clock.now + ms, f, window });
  const fakes = { window, document, localStorage: { getItem: () => null, setItem() {} }, performance: { now: () => clock.now - t0 + 2000 }, setTimeout: later, Date: Clock, console: { log() {}, warn() {} } };
  const run = (body, more = {}) => new Function(...Object.keys(fakes), ...Object.keys(more), body)(...Object.values(fakes), ...Object.values(more));
  if (HTML.includes('    const WALLET_OPEN_GUESS_MS')) run(between('    const WALLET_OPEN_GUESS_MS', '    window.ARENA_HOSTED_READY = '));
  const C = { confirmCheck: ({ event }) => ({ ok: true, request: { ...event.data } }), confirmAnswer: (a) => a, confirmCostSats: (r) => (r.kind === 'order' ? 100 : r.stake), confirmWords: () => 'words',
    handoffRecordOf: () => ({ stake: 100 }), confirmStakeStarted: () => true, confirmAllowanceOf: () => null, confirmAllowanceCovers: () => false, confirmAllowanceSpend() {}, handoffRemember() {} };
  const onRequest = run(`let busy = false;\n${between('        const act = async (req) => {', "        if (framed && !emb) window.addEventListener('arena-confirm-in'")}\nreturn onRequest;`, {
    C, opener: 'the game', store: () => ({}), rid: RID, rec: { game: 'g' }, answer: (origin, a) => answers.push({ ...a, at: clock.now - t0 }), card: () => ({ querySelector: () => null }), game: () => ({}),
    gameWhenKnown: async () => ({ manifest: { outcomes: ['Up', 'Down'] } }), GAMES_WAIT_MS: 1000, feeOf: () => 100, titleOf: () => 'game', allowanceLines: () => [], allowanceButtons: () => [],
    workingCard: () => ({ stop() {} }), settleStake: async (r, o) => o, onScreen: () => false, close() {}, framed: true, notDone() {}, afterLock: () => null, askedAt: 0, emb: true, idle() {}, watchMove() {}, hiddenStake: (r) => r.kind === 'stake' && !!r.commit,
    frontendName: () => 'here' });
  const ask = (req) => { onRequest({ origin: 'o', source: 'the game', data: req }).catch((e) => { throw e; }); };
  const walletOpens = (sats = 3000, extra = {}) => { window.ARENA_WALLET_BALANCE = { sats, arriving: 0, merging: 0, moving: 0, pending: 0, parts: [], ...extra }; window.ARENA_WALLET_READ_AT = clock.now; };
  return { window, ask, answers, acts, said, walletOpens, shown: () => box, clock, t0 };
}
/** The clock goes on by `ms`; a page that was left (a reload) runs none of its timers. */
async function pass(p, ms) {
  const end = p.clock.now + ms;
  for (;;) {
    await flush();
    const due = p.clock.timers.filter((t) => t.at <= end && t.window === p.window).sort((a, b) => a.at - b.at)[0];
    if (!due) break;
    p.clock.timers.splice(p.clock.timers.indexOf(due), 1); p.clock.now = Math.max(p.clock.now, due.at); due.f();
  }
  p.clock.now = end; await flush();
}
const move = (id = 'a') => ({ id, kind: 'stake', stake: 100, commit: 'c'.repeat(64) });
const order = (id = 'o1') => ({ id, kind: 'order', side: 0, price: 600000, size: 165, expiry: 0 });

test('a tap while the wallet code loads opens a game that enters inside; any other paid game still waits', () => {
  const window = { ARENA_WALLET_RESTORING: () => null }, MOVE_MARGIN_MS = 1000;
  new Function('window', 'MOVE_MARGIN_MS', between('    window.ARENA_HOSTED_READY = ', '    // A STAKE AND AN ORDER ASKED FROM A HOSTED ROUND'))(window, MOVE_MARGIN_MS);
  const row = { free: false, contract: { stakeMsat: 100000n, federationId: '' }, entryCloseMs: Date.now() + 120000 };
  assert.deepEqual(window.ARENA_HOSTED_READY({ id: 'x' }, row, { bal: undefined, entersInGame: true }), { go: true, why: '' });
  assert.equal(window.ARENA_HOSTED_READY({ id: 'x' }, row, { bal: undefined }).go, false);
  window.ARENA_WALLET_RESTORING = () => ({ words: 'Your wallet is being restored' });
  assert.equal(window.ARENA_HOSTED_READY({ id: 'x' }, row, { bal: undefined, entersInGame: true }).go, false, 'a wallet being restored still holds the tap (#6019)');
});

for (const late of [10000, 20000]) {
  test(`a move asked while the wallet opens ${late / 1000} s more is entered once, after it, with words over the game meanwhile`, async () => {
    const p = page(); p.ask(move()); await pass(p, 3000);
    assert.deepEqual(p.acts, [], 'nothing is made before the wallet'); assert.deepEqual(p.answers, []);
    assert.ok(p.shown(), 'words over the game'); assert.match(p.said.join(' '), /Your wallet is still opening, about \d+ s\. Your move goes in as soon as it is ready\./);
    await pass(p, late - 3000); p.walletOpens(); await pass(p, 2000);
    assert.equal(p.acts.length, 1); assert.ok(p.acts[0][2] >= late);
    assert.equal(p.answers.length, 1); assert.equal(p.answers[0].ok, true);
    assert.equal(p.shown(), null, 'the words are gone');
    await pass(p, 30000); assert.equal(p.acts.length, 1, 'once');
  });
}

test('the round closes while it waits: refused in words, nothing made - also when the wallet opens too late for the close', async () => {
  const p = page({ closeIn: 30000 }); p.ask(move()); await pass(p, 60000);
  assert.deepEqual(p.acts, []);
  assert.equal(p.answers.length, 1); assert.equal(p.answers[0].ok, false); assert.match(p.answers[0].why, /Your wallet took too long.*Nothing was placed/);
  assert.ok(p.answers[0].at <= 30000 - 18000 + 1000, 'refused while there is still time to see it');
  p.walletOpens(); await pass(p, 5000); assert.deepEqual(p.acts, [], 'not made later either');
  const q = page({ closeIn: 30000 }); q.ask(move()); await pass(q, 11000); q.walletOpens(); q.clock.now += 2000; await pass(q, 2000);
  assert.deepEqual(q.acts, [], 'open, but the close is too near now'); assert.equal(q.answers[0].ok, false);
});

test('an empty wallet is not waited for: the join says it, as before; sats still arriving are', async () => {
  const p = page(); p.walletOpens(0); p.ask(move()); await pass(p, 100);
  assert.equal(p.acts.length, 1); assert.equal(p.shown(), null);
  const q = page(); q.walletOpens(3000, { arriving: 3000 }); q.ask(move()); await pass(q, 4000);
  assert.deepEqual(q.acts, []); assert.match(q.said.join(' '), /Your sats are still arriving/);
  q.walletOpens(3000); await pass(q, 1000); assert.equal(q.acts.length, 1);
});

test('two taps: the second move is refused while the first waits, and one entry is made; an order is answered at once, both times, and none placed', async () => {
  const p = page(); p.ask(move('a')); await pass(p, 1000); p.ask(move('b')); await pass(p, 1000);
  assert.equal(p.answers.length, 1); assert.equal(p.answers[0].why, 'another request is being confirmed');
  p.walletOpens(); await pass(p, 2000); assert.deepEqual(p.acts.map((a) => a[1]), ['a']);
  const m = page(); m.ask(order('o1')); await pass(m, 10); m.ask(order('o2')); await pass(m, 10);
  assert.deepEqual(m.acts, []);
  assert.deepEqual(m.answers.map((a) => a.ok), [false, false]);
  for (const a of m.answers) { assert.match(a.why, /^Your wallet is still opening, about \d+ s\. Nothing was placed\.$/); assert.ok(a.at <= 20); }
  assert.ok(m.shown(), 'the words are over the game too');
  await pass(m, 6000); assert.equal(m.shown(), null, 'and go by themselves');
  m.walletOpens(); await pass(m, 60000); assert.deepEqual(m.acts, [], 'no order is kept to be placed later');
  m.ask(order('o3')); await pass(m, 10); assert.deepEqual(m.acts.map((a) => a[1]), ['o3']);
});

test('a reload while it waits: the page left made nothing, and the game asking again in the new one makes one entry', async () => {
  const acts = [], clock = { now: 1_000_000, timers: [] };
  const old = page({ acts, clock }); old.ask(move()); await pass(old, 5000); assert.deepEqual(acts, []);
  const fresh = page({ acts, clock }); fresh.ask(move()); await pass(fresh, 5000); fresh.walletOpens(); await pass(fresh, 2000);
  assert.equal(acts.length, 1);
  assert.equal(fresh.answers.length, 1); assert.deepEqual(old.answers, []);
});

test('an entry already out before a reload is not held back by the wallet', async () => {
  const p = page({ hosterWaits: true }); p.ask(move()); await pass(p, 100);
  assert.equal(p.acts.length, 1); assert.equal(p.shown(), null);
});

const table = (p) => { p.window.ARENA_PLAY_FRAME_AT = { round: RID }; return p; };

test('back to the lobby while the move waits: nothing is made, said so at once, and the words go', async () => {
  const p = table(page()); p.ask(move()); await pass(p, 5000);
  p.window.ARENA_PLAY_FRAME_AT = null; await pass(p, 600);
  assert.equal(p.answers.length, 1); assert.equal(p.answers[0].ok, false); assert.match(p.answers[0].why, /^You left the table\. Nothing was placed/);
  assert.equal(p.shown(), null, 'no words over the lobby');
  p.walletOpens(); await pass(p, 5000); assert.deepEqual(p.acts, []);
});

test('he left table 1 and moved at table 2 while the wallet opened: one entry, table 2\'s', async () => {
  const acts = [], clock = { now: 1_000_000, timers: [] }, one = table(page({ acts, clock })); one.ask(move('table 1')); await pass(one, 5000);
  one.window.ARENA_PLAY_FRAME_AT = null; const two = table(page({ acts, clock })); two.ask(move('table 2')); await pass(two, 3000);
  one.walletOpens(); two.walletOpens(); await pass(one, 1000); await pass(two, 1000);
  assert.deepEqual(acts.map((a) => a[1]), ['table 2']);
});

test('another table in the frame, the same one opened again, or the page left: the waiting move ends', async () => {
  for (const [what, away] of [['another table', (w) => { w.ARENA_PLAY_FRAME_AT = { round: 'r2' }; }], ['the same table anew', (w) => { w.ARENA_PLAY_FRAME_AT = { round: RID }; }], ['the page left', (w) => { w.ARENA_PAGE_LEFT = 1; }]]) {
    const p = table(page()); p.ask(move()); await pass(p, 2000); away(p.window); await pass(p, 600); p.walletOpens(); await pass(p, 2000);
    assert.deepEqual(p.acts, [], what); assert.equal(p.answers[0].ok, false, what);
  }
});

test('the table is looked at again right before the lock, with nothing waited for between', async () => {
  const p = table(page()); p.walletOpens(); p.ask(move()); await pass(p, 100);
  assert.equal(p.acts.length, 1);
  assert.equal(p.window.ARENA_STAKE_TABLE.round, RID); assert.equal(p.window.ARENA_STAKE_TABLE.left(), null);
  p.window.ARENA_PLAY_FRAME_AT = null; assert.match(p.window.ARENA_STAKE_TABLE.left(), /Nothing was placed/);
  const at = HTML.indexOf('const t = window.ARENA_STAKE_TABLE, no = t && t.round === named.roundIdHex ? t.left() : null; if (no) throw new Error(no);');
  const lock = HTML.indexOf('const made = await ARENACLIENT.lockStake(', at);
  assert.ok(at > 0 && lock > at, 'the look stands before the lock');
  assert.doesNotMatch(HTML.slice(at, lock).replace(/\/\/.*$/gm, ''), /\bawait\b/);
});

test('winnings still owed are not sats on their way: an empty wallet is told at once that it holds too few', async () => {
  const p = page(); p.walletOpens(0, { pending: 5000 }); p.ask(move()); await pass(p, 100);
  assert.equal(p.acts.length, 1, 'the join says it'); assert.equal(p.shown(), null); assert.deepEqual(p.said, []);
  const m = page(); m.walletOpens(0, { pending: 5000 }); m.ask(order()); await pass(m, 100);
  assert.equal(m.acts.length, 1); assert.equal(m.window.ARENA_WALLET_CANNOT_YET(100), null);
  m.walletOpens(100, { arriving: 100, pending: 5000 }); assert.match(m.window.ARENA_WALLET_CANNOT_YET(100).words, /still arriving/);
});
