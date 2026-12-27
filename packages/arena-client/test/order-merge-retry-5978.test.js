// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A CONFIRMED ORDER REFUSED ONLY FOR MONEY STILL MERGING IN (kanban #5978, daily play test 2026-12-20, WebKit, Up or Down b2ed0cd1): player A's
// order was refused at 13:02:17Z "3,000 sat of your balance are still merging in from your other wallets in this browser and cannot be spent
// yet" - the welcome note not yet received (arena.ecash.pending.*). The money was in at 13:03:51Z and the window stayed open until 13:15Z, but
// the game asks only once, so A had no order. The page now marks that refusal where it is said (ARENA_JOIN_NOT_SPENDABLE), and the confirmation
// (confirmJoin in index.html) waits until nothing is merging in - no later than the round's close - and runs the join once more. Any other
// refusal stays final.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { notSpendableYet } from '../src/page-lock.js';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const R = 'cd'.repeat(32), G = 'ef'.repeat(32), E1 = 'e1'.repeat(32), FED = 'b1'.repeat(32);

// the page's spendable check (from its comment to the lap after it), run as the join runs it: the round's wallet holds `haveMsat`, the balance
// says `merging` sat still merging in (of them `held` in another tab); answers what it threw and what it marked
async function spendableCheck({ haveMsat = 0n, merging = 3000, held = 0 } = {}) {
  const a = PAGE.indexOf('          // NOT SPENDABLE YET IS SAID, NOT ASKED AS A DEPOSIT');
  const b = PAGE.indexOf("          lap('spendable check');", a);
  assert.ok(a > 0 && b > a, 'index.html has no spendable check before its lap');
  const w = {
    ARENA_WALLETS: new Map([[FED, { balanceMsat: async () => haveMsat }]]),
    ARENA_SUM_BALANCES: async () => {}, ARENA_WALLET_BALANCE: { merging, held },
    ARENA_MERGE_STATE: { [FED]: { state: 'merging', why: 'the welcome note is not received yet' } },
  };
  const named = { roundIdHex: R, round: { federationId: Uint8Array.from(Buffer.from(FED, 'hex')), stakeMsat: 100000n } };
  const run = new (Object.getPrototypeOf(async () => {}).constructor)('window', 'ARENACLIENT', 'named', 'donation', 'earlyDeposit', PAGE.slice(a, b));
  let threw = null;
  try { await run(w, { notSpendableYet }, named, { donationMsat: 0n }, null); } catch (e) { threw = e.message; }
  return { threw, marked: w.ARENA_JOIN_NOT_SPENDABLE };
}

// the confirmation acts (from their comment to openMoney), run as confirm-no-row-retry-5967.test.js runs them; the lobby's join is the test's:
// each call answers with the next of `answers` - 'merging' (refused as the lock catch says the spendable check's throw, marked as the check
// marks it), 'other' (refused for another reason) or 'ok' (the order submitted); the balance's merging drops to 0 after `mergedAfterMs`
function acts({ answers, mergedAfterMs = 1500, closeInMs = 600000, said }) {
  const a = PAGE.indexOf('    // A TOP-UP ASKED FROM A HOSTED ROUND');
  const b = PAGE.indexOf('    function openMoney(', a);
  assert.ok(a > 0 && b > a, 'index.html has no confirmJoin before openMoney');
  const loc = { pathname: '/', search: '' };
  const w = { console: { log() {}, warn() {}, error() {} }, sessionStorage: { getItem: () => null, setItem() {} } };
  w.window = w;
  const joins = [];
  const rows = [{ id: R, joinable: true, stakeSats: 100, entryCloseMs: Date.now() + closeInMs }];
  let mergedAt = null;
  w.ARENA_WALLET_BALANCE = { merging: 3000 };
  if (Number.isFinite(mergedAfterMs)) setTimeout(() => { w.ARENA_WALLET_BALANCE = { merging: 0 }; mergedAt = Date.now(); }, mergedAfterMs);
  Object.assign(w, {
    location: loc, URLSearchParams, Date, Promise, setTimeout, clearTimeout, setInterval, clearInterval, Object, JSON, String, Number, Array, Math,
    history: { state: null, replaceState: (s, t, u) => { const i = u.indexOf('?'); loc.search = i < 0 ? '' : u.slice(i); } },
    ARENACLIENT: { confirmOrderMost: () => 51 },
    openMoney: async () => ({ ok: true }),
    showTheLobbyIfOneWasNamed: async () => {
      w.ARENA_LOBBY_ACT = { join: (id) => {
        const chosen = w.ARENA_PICK_CHOSEN;
        const kind = answers[joins.length] || 'other';
        joins.push({ id, at: Date.now(), orderIndex: chosen && chosen.orderIndex, merging: w.ARENA_WALLET_BALANCE.merging });
        w.ARENA_JOIN_ANSWER = { ok: true, why: '', code: '', round: id };
        setTimeout(() => {
          if (kind === 'merging') {
            w.ARENA_JOIN_NOT_SPENDABLE = { round: id, mergingSat: 3000, said };
            w.ARENA_JOIN_REFUSED = 'this round\'s stake goes into a federation lock, and it was not made: ' + said.slice(0, 140) + '. Tap PLAY again.';
          } else if (kind === 'other') w.ARENA_JOIN_REFUSED = 'the seats refused the pick: that order\'s expiry has passed';
          else w.ARENA_PICKED = { round: id, entryIdHex: E1, pick: chosen.pick, state: 'placed', orderIndex: Number(chosen.orderIndex) || 0 };
        }, 20);
        return true;
      } };
      w.ARENA_LOBBY_ROWS = rows;
      return true;
    },
  });
  vm.createContext(w);
  vm.runInContext(PAGE.slice(a, b), w);
  w.showTheLobbyIfOneWasNamed();
  return { w, joins, mergedAt: () => mergedAt };
}
const req = { kind: 'order', round: R, side: 1, price: 50, size: 2, expiry: 0, costSats: 100 };
const settle = (p, ms) => Promise.race([p, new Promise((r) => setTimeout(() => r({ pending: true }), ms))]);
const plain = (x) => JSON.parse(JSON.stringify(x));

test('#5978 the spendable check marks a refusal whose only reason is money still merging in', async () => {
  const { threw, marked } = await spendableCheck({ merging: 3000 });
  assert.match(String(threw), /^3,000 sat of your balance are still merging in from your other wallets in this browser and cannot be spent yet/);
  assert.ok(marked, 'the merging-only refusal is marked for the confirmation');
  assert.equal(marked.round, R);
  assert.equal(marked.said, threw);
});

test('#5978 money held by another tab of this browser is not marked: its refusal stays final', async () => {
  const { threw, marked } = await spendableCheck({ merging: 3000, held: 3000 });
  assert.match(String(threw), /held in this browser's other tab/);
  assert.equal(marked || null, null);
});

test('#5978 an order refused only for money merging in -> waited until it is in, joined once more and placed', async () => {
  const said = (await spendableCheck({ merging: 3000 })).threw;
  const { w, joins, mergedAt } = acts({ answers: ['merging', 'ok'], mergedAfterMs: 1500, said });
  const r = await settle(w.ARENA_CONFIRM_ACTS.order(req, { game: G, index: 0 }), 8000);
  assert.deepEqual(plain(r), { ok: true, result: { entry: E1 } });
  assert.equal(joins.length, 2, 'the join ran twice');
  assert.ok(mergedAt() !== null && joins[1].at >= mergedAt(), 'the second join waited until nothing was merging in');
  assert.equal(joins[1].merging, 0);
  assert.equal(joins[1].orderIndex, joins[0].orderIndex, 'the join run again is the same order, under its own number');
});

test('#5978 still merging in at the round\'s close -> the refusal stands, no second join', async () => {
  const said = (await spendableCheck({ merging: 3000 })).threw;
  const { w, joins } = acts({ answers: ['merging', 'ok'], mergedAfterMs: Infinity, closeInMs: 5000, said });
  const r = await settle(w.ARENA_CONFIRM_ACTS.order(req, { game: G, index: 0 }), 8000);
  assert.equal(r.pending, undefined, 'answered by the close, not left waiting');
  assert.equal(r.ok, false);
  assert.match(r.why, /still merging in/);
  assert.equal(joins.length, 1);
});

test('#5978 any other refusal is said at once, not tried again', async () => {
  const said = (await spendableCheck({ merging: 3000 })).threw;
  const { w, joins } = acts({ answers: ['other', 'ok'], said });
  const r = await settle(w.ARENA_CONFIRM_ACTS.order(req, { game: G, index: 0 }), 1500);
  assert.deepEqual(plain(r), { ok: false, why: 'the seats refused the pick: that order\'s expiry has passed' });
  assert.equal(joins.length, 1);
});
