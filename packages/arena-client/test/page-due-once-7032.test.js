// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// EACH SAT ONCE (kanban #7032). After a paid Rock Paper Scissors round the winner read "990 sat, 270 pending" with 90 sat still to come: the
// seats' 180 (the winner's row holds his own 90 stake) and that stake again as "owed back". And a payout that had landed stayed pending until
// the next look. index.html's own lookThePayout and lookThePending run here; `bar()` is what the wallet bar says is pending when it reads the wallet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as lib from '../src/page-lock.js';
import { playerFor } from '../src/join.js';
import { pageCurve } from '../src/page-curve.js';
import { refundKeyOf } from '../../arena-protocol/src/stake-lock.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { pageFunction } from './page-script.js';
import { ArenaText, ArenaBits } from './arena-text.js';

const PAGE = new URL('../../../src/arena-ui/index.html', import.meta.url);
const HTML = readFileSync(PAGE, 'utf8');
const cut = (from, end) => { const a = HTML.indexOf(from); assert.ok(a > 0, `index.html holds ${from.slice(0, 40)}`); const b = HTML.indexOf(end, a); return HTML.slice(a, b + end.length); };
const PAYOUT = cut('    let payoutAskingSince = 0;', '\n      payoutAsking = false; payoutAskingSince = 0;\n      paintWallet();\n    }\n');
const PENDING = cut('    async function lookThePending() {', '\n      paintMoney();\n      } finally { st.busy = false; }\n    }\n');

const SEED = new Uint8Array(32).fill(1);
const WON = 'e4'.repeat(32), VOIDED = 'a7'.repeat(32);
const mine16 = (rid, order = 0) => toHex(refundKeyOf(playerFor({ id: fromHex(rid) }, { seed: SEED, curve: pageCurve, order }).pubkey)).slice(0, 16);

/** This browser's storage: the pending note of each entry, and the notes the collect writes as each leg of money lands. */
function browser() {
  const kept = new Map(), records = [];
  const vault = () => ({ get length() { return kept.size; }, key: (i) => [...kept.keys()][i], getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v), removeItem: (k) => kept.delete(k) });
  return {
    kept, records, vault,
    enter(rid, { twice = false } = {}) {
      records.push({ roundIdHex: rid, round: {}, seed: SEED, order: 0, done: null, own: true });
      const note = JSON.stringify({ roundIdHex: rid, entryIdHex: rid.slice(0, 2).repeat(32), seed: toHex(SEED), nodes: ['http://s1.test', 'http://s2.test', 'http://s3.test'], round: 'aa', invite: 'i', order: 0 });
      kept.set(`arena.pending.${rid}.${'1'.repeat(64)}`, note);
      if (twice) kept.set(`arena.pending.${rid}.${'2'.repeat(64)}`, note);
    },
    /** The payout (or the stake) of `rid` lands in the wallet: its note, as redeemPayout / returnStake write it. */
    lands(leg, rid, sat) { kept.set(`arena.${leg}.${rid}.${mine16(rid)}`, JSON.stringify({ amountMsat: String(BigInt(sat) * 1000n) })); },
  };
}

const now = Date.now();
const window_ = { windowOpenMs: String(now - 600000), windowCloseMs: String(now + 60000), provisional: false };
/** What every seat answers on /standing, per round. */
const SAYS = {
  [WON]: { kind: 'payout', state: 'PROVISIONALLY_FINAL', pendingMsat: '180000', ...window_ },   // the whole table row: own 90 and the loser's 90
  [VOIDED]: { kind: 'refund', state: 'VOID', pendingMsat: '90000', ...window_ },
};
const LOOKS = {
  [WON]: { payout: { state: 'owed', msat: 90000n }, stake: { state: 'owed', how: 'forfeit', msat: 90000n }, payoutMsat: 90000n, stakeMsat: 90000n, refundMsat: 0n, owedMsat: 180000n },
  [VOIDED]: { payout: { state: 'none' }, stake: { state: 'owed', how: 'forfeit', msat: 90000n }, payoutMsat: 0n, stakeMsat: 90000n, refundMsat: 0n, owedMsat: 90000n },
};

/** One page load over that storage: nothing kept in memory from an earlier one. */
function page(b, { collect = null } = {}) {
  const said = [], els = {};
  const document = { getElementById: (id) => (els[id] = els[id] || { textContent: '', parentNode: { title: '' } }) };
  const window = { ArenaText, ArenaBits, sessionStorage: { getItem: () => null }, ARENA_WALLET_BALANCE: { sats: 900, pending: 0 }, ARENA_CURVE: pageCurve,
    ARENA_PAYOUT_WHEN: (w) => said.push(w) };
  const ARENACLIENT = {
    savedCollects: () => b.records, roundLocks: () => true, owedToLine: () => 'line', toHex, fromHex, landedMsat: lib.landedMsat,
    markCollectDone: () => false, collectIntoPlayerWallet: async () => { if (collect) return collect(); throw new Error('the legs land by hand in this test'); },
    collectState: () => ({ state: 'open', why: '' }),
    pendingWindowLine: lib.pendingWindowLine, payoutWhenWords: lib.payoutWhenWords, savedLockExpiration: lib.savedLockExpiration,
    collectWithin: lib.collectWithin, COLLECT_RECORD_MS: lib.COLLECT_RECORD_MS,
  };
  let at = null;   // the record the next look is of
  const fetcher = async (url) => { const rid = Object.keys(SAYS).find((r) => String(url).includes(`entry=${r.slice(0, 2).repeat(32)}`)); const x = rid && (typeof SAYS[rid] === 'function' ? SAYS[rid](String(url)) : SAYS[rid]); return { ok: !!x, json: async () => x }; };
  const fns = pageFunction(PAGE, ['window', 'document', 'vault', 'ARENACLIENT', 'lookRound', 'roundAsk', 'newestKept', 'collectSeed', 'collectNote', 'lookSaid',
    'paintWallet', 'paintHistory', 'paintMoney', 'payoutAsking', 'fetch', 'keptRecords', 'withRecordPhrase', 'collectFailed', 'collectHeld', 'performance', 'pendingTip'], [PAYOUT, PENDING],
  'return { lookThePayout, lookThePending };')(
    window, document, b.vault, ARENACLIENT, async () => ({ look: LOOKS[at.roundIdHex], held: true, LockClient: 'LC' }), () => ({}), () => at, () => SEED, () => {}, () => '',
    () => {}, () => {}, () => {}, false, fetcher, () => ({ collectable: [at], uncollectable: [] }), (r, fn) => fn(), new Map(), new Set(), { now: () => 60000 }, () => ({ tipHeight: null }));
  return {
    window, said,
    async look(rid) { at = b.records.find((r) => r.roundIdHex === rid); await fns.lookThePayout(); },
    async pend() { await fns.lookThePending(); return window.ARENA_PENDING_SATS; },
    bar: () => (window.ARENA_DUE_NOW ? Number(window.ARENA_DUE_NOW().msat / 1000n) : window.ARENA_PENDING_SATS),
  };
}

test('a win whose payout and stake land one after the other: 180, 90, nothing - never the stake twice', async () => {
  const b = browser(); b.enter(WON);
  const p = page(b);
  await p.look(WON);
  assert.equal(await p.pend(), 180, 'result signed: 900 in the wallet, 180 to come (the case read 270)');
  assert.match(p.said.at(-1), /^Your 180 sat come at /);
  b.lands('payout', WON, 90);
  assert.equal(p.bar(), 90, 'the payout is in the wallet at 990: only the stake is to come, at the same read');
  assert.equal(await p.pend(), 90);
  assert.match(p.said.at(-1), /^Your 90 sat come at /);
  b.lands('stakeback', WON, 90);
  assert.equal(p.bar(), 0, '1,080 in the wallet, nothing pending, though the seats still say 180');
  assert.equal(await p.pend(), 0);
  assert.equal(p.said.at(-1), '');
});

test('the stake back first, then the payout', async () => {
  const b = browser(); b.enter(WON);
  const p = page(b);
  await p.look(WON); await p.pend();
  b.lands('stakeback', WON, 90);
  assert.equal(p.bar(), 90);
  b.lands('payout', WON, 90);
  assert.equal(p.bar(), 0);
});

test('a voided round: the stake is due once, again after a reload and its look, and gone once it has landed', async () => {
  const b = browser(); b.enter(VOIDED);
  const p = page(b);
  await p.look(VOIDED);
  assert.equal(await p.pend(), 90);
  const again = page(b);   // reload: nothing is claimed before a look has read the federation
  assert.equal(await again.pend(), 0);
  await again.look(VOIDED);
  assert.equal(await again.pend(), 90);
  b.lands('stakeback', VOIDED, 90);
  assert.equal(again.bar(), 0);
  assert.equal(await again.pend(), 0);
});

test('two rounds at once, a win and a voided one, each sat once at every step', async () => {
  const b = browser(); b.enter(WON); b.enter(VOIDED);
  const p = page(b);
  await p.look(WON); await p.look(VOIDED);
  assert.equal(await p.pend(), 270);
  b.lands('payout', WON, 90);
  assert.equal(p.bar(), 180);
  b.lands('stakeback', WON, 90);
  assert.equal(p.bar(), 90);
  b.lands('stakeback', VOIDED, 90);
  assert.equal(p.bar(), 0);
});

test('a reload between the two legs: what landed is read from the notes, 90 to come', async () => {
  const b = browser(); b.enter(WON);
  const first = page(b);
  await first.look(WON); await first.pend();
  b.lands('payout', WON, 90);
  const p = page(b);
  assert.equal(await p.pend(), 90, 'before any look of the new page');
  await p.look(WON);
  assert.equal(await p.pend(), 90, 'and after it');
});

test('a pending note kept twice for one entry counts once, and a round done counts nothing', async () => {
  const b = browser(); b.enter(WON, { twice: true });
  const p = page(b);
  await p.look(WON);
  assert.equal(await p.pend(), 180);
  b.records[0].done = { payout: 'collected' };
  assert.equal(p.bar(), 0);
});

/** `LOOKS[rid]` as `look` for the length of `fn`. */
async function looking(rid, look, fn) { const was = LOOKS[rid]; LOOKS[rid] = look; try { await fn(); } finally { LOOKS[rid] = was; } }
const nothing = { payoutMsat: 0n, stakeMsat: 0n, refundMsat: 0n, owedMsat: 0n };

test('a round never settled: stake and fee lock come back at the expiry without a note - nothing stays pending, before or after a reload', async () => {
  const b = browser(); b.enter(VOIDED);
  const p = page(b);
  await looking(VOIDED, { ...nothing, payout: { state: 'waiting' }, stake: { state: 'owed', how: 'refund', msat: 100000n } }, () => p.look(VOIDED));
  assert.equal(await p.pend(), 100);
  await looking(VOIDED, { ...nothing, payout: { state: 'waiting' }, stake: { state: 'gone', how: 'refund', msat: 100000n } }, () => p.look(VOIDED));
  assert.equal(await p.pend(), 0, 'the seats still say a refund; it is in the wallet');
  assert.equal(await page(b).pend(), 0);
});

test('the collect that refunds every lock clears the stake at once', async () => {
  const b = browser(); b.enter(VOIDED);
  let refunds = false;
  const p = page(b, { collect: async () => (refunds ? { collected: true, creditedMsat: 100000n, got: { refund: { ok: true } } } : { collected: false, why: 'not yet' }) });
  const owed = { ...nothing, owedMsat: 100000n, payout: { state: 'waiting' }, stake: { state: 'owed', how: 'refund', msat: 100000n } };
  await looking(VOIDED, owed, () => p.look(VOIDED));
  assert.equal(await p.pend(), 100, 'owed back and not yet collected: on the pending chip');
  refunds = true;
  await looking(VOIDED, owed, () => p.look(VOIDED));
  assert.equal(p.bar(), 0, 'in the wallet: not pending at the next read of the wallet, before the next look at the seats');
});

test('a round the collect wrote done is neither due nor named in the winner\'s time (kanban #6956)', async () => {
  const b = browser(); b.enter(WON);
  const p = page(b);
  await p.look(WON);
  assert.equal(await p.pend(), 180);
  assert.match(p.said.at(-1), /^Your 180 sat come at /);
  b.records[0].done = { payout: 'collected', stake: null };
  assert.equal(await p.pend(), 0, 'the seats still say 180');
  assert.equal(p.said.at(-1), '');
});

test('the payout lands while the look is still being read: 90 to come, not 180', async () => {
  const b = browser(); b.enter(WON);
  const p = page(b);
  await p.look(WON); await p.pend();
  b.lands('payout', WON, 90);
  await p.look(WON);   // this look was read before the payout landed: both legs owed
  assert.equal(await p.pend(), 90);
});

test('the stake is back and the fee lock is held while the seats do not agree on the settlement: the payout and the fee are both said', async () => {
  const b = browser(); b.enter(WON);
  const p = page(b);
  await p.look(WON); await p.pend();
  b.lands('stakeback', WON, 90);
  await looking(WON, { ...nothing, payout: { state: 'waiting' }, stake: { state: 'waiting', how: 'forfeit', fee: true, msat: 10000n } }, () => p.look(WON));
  assert.equal(await p.pend(), 100);
});

test('one seat alone naming a refund adds nothing', async () => {
  const was = SAYS[VOIDED], b = browser(); b.enter(VOIDED);
  const p = page(b);
  try {
    SAYS[VOIDED] = (url) => (url.includes('s1.test') ? { ...was, pendingMsat: '21000000000' } : null);
    assert.equal(await p.pend(), 0);
  } finally { SAYS[VOIDED] = was; }
});

test('landedMsat: this seed\'s and this order\'s notes, every federation\'s payout and the stake', () => {
  const b = browser(), rid = fromHex(WON), own = mine16(WON);
  const put = (k, sat) => b.kept.set(k, JSON.stringify({ amountMsat: String(sat * 1000) }));
  put(`arena.payout.${WON}.${own}`, 90);
  put(`arena.payout.${WON}.${own}.${'ab'.repeat(8)}`, 40);   // another federation's
  put(`arena.stakeback.${WON}.${own}`, 90);
  put(`arena.payout.${WON}.${own}.o1`, 7);                    // another order's
  put(`arena.payout.${WON}.${'0'.repeat(16)}`, 1000);          // another key's
  put(`arena.payout.${VOIDED}.${own}`, 1000);                  // another round's
  b.kept.set(`arena.stakeback.${WON}.${own}.${'cd'.repeat(8)}`, 'not json');
  const at = (order) => lib.landedMsat(b.vault(), { roundId: rid, seed: SEED, curve: pageCurve, order });
  assert.deepEqual(at(0), { stake: 90000n, payout: 130000n });
  assert.deepEqual(at(1), { stake: 0n, payout: 0n }, 'order 1 has its own key');
  put(`arena.payout.${WON}.${mine16(WON, 1)}.o1`, 5);
  assert.deepEqual(at(1), { stake: 0n, payout: 5000n });
});
