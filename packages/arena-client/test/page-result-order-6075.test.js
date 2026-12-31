// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6075 (live 2026-12-22, round f89e387b): two market orders of 165 shares, limit 60. The settlement paid the winner 165,000 msat and the loser 33,334
// msat, the part of his order the match never spent - and the page told the loser "You won: 33 sat payout". What an order gets back is not a win.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { bookSettlement } from '../../arena-protocol/src/book-ledger.js';
import { lostWords } from '../src/stakes.js';

const HTML = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const a = HTML.indexOf('window.ARENA_ROUND_RESULT_LINE = '), from = HTML.indexOf('window.ARENA_ORDER_OF = ') >= 0 ? HTML.indexOf('window.ARENA_ORDER_OF = ') : a, e = HTML.indexOf('\n    })();', HTML.indexOf('window.ARENA_ROUND_RESULT = ', a));
/** The page's own functions, the orders this browser keeps, and every line the notice was given. `taken`: the record's own locks. */
function page({ picks = [], taken = null } = {}) {
  const said = [], el = { set textContent(v) {}, appendChild(row) { if (!said.includes(row.textContent)) said.push(row.textContent); } };
  const window = { ARENA_ENTRY_TAKEN: () => taken, ARENA_BROWSER_STORE: () => ({ setItem() {} }), sessionStorage: { getItem: (k) => (k === 'arena.market.picks' ? JSON.stringify(picks) : null) } };
  const document = { getElementById: () => el, createElement: () => ({ setAttribute() {}, appendChild() {} }) };
  new Function('window', 'document', 'setTimeout', 'clearTimeout', 'console', 'ARENACLIENT', `const sats = (msat) => (BigInt(msat || 0) / 1000n).toLocaleString('en-US') + ' sat';
    const big = (v) => { try { return BigInt(v || 0); } catch { return 0n; } }; const donationWords = () => 'donation'; const said = new Set(); ${HTML.slice(from, e)}`)(window, document, () => 1, () => {}, { log() {}, error(x) { throw new Error(x); } }, { lostWords });
  return { say: (rec, look, got) => { window.ARENA_ROUND_RESULT(rec, look, got); return (said.pop() || '').replace(/^Round [0-9a-f]{8}: /, ''); } };
}
const ROUND = 'f89e387b' + '0'.repeat(56), REC = { own: true, order: 0, roundIdHex: ROUND, round: { marketKind: 'book' } };
const pick = (o = {}) => ({ roundIdHex: ROUND, pick: 0, stakeMsat: '100000', order: { index: 0, sells: [], ...o } });
const LOCKS = { entryMsat: 100000n, lockMsat: 99000n, feeMsat: 1000n, donationMsat: 0n };
// as the wallet frame's collect hands it on (ARENA_FRAMED_LOOK): the credited sum as the payout, no stake beside it
const paid = (msat) => [{ final: true, payoutMsat: msat, stakeMsat: 0n, refundMsat: 0n, payout: {}, stake: {} }, msat];

test('#6075 the loser reads that he lost and what came back; the winner that he won', () => {
  for (const taken of [LOCKS, null]) {
    const p = page({ picks: [pick()], taken });
    assert.equal(p.say(REC, ...paid(33334n)), 'You lost. 33 of your 100 sat come back.');
    assert.equal(p.say(REC, ...paid(165000n)), 'You won: 165 sat payout · +165 sat into your wallet');
  }
});
test('#7814 a lost round with another stake beside the played one: the notice says that it is lost, and apart from it what comes back', () => {
  const look = (stake) => ({ final: true, payoutMsat: 0n, stakeMsat: 0n, refundMsat: 0n, payout: { state: 'none' }, stake: { lostBeside: true, msat: 90000n, ...stake } }), LOST = /^You lost this round: no payout, the stake went to the round\u2019s pool\. Another stake of 90 sat, which the round did not take, /;
  const p = page({ picks: [pick()], taken: LOCKS }), waits = p.say(REC, look({ state: 'locked' }), 0n), back = p.say(REC, look({ state: 'collected' }), 90000n);
  assert.match(waits, LOST); assert.match(waits, /comes back to your wallet/); assert.match(back, LOST); assert.match(back, /came back to your wallet/);
});
test('#6075 an order that matched nobody, one with shares sold, and one this browser no longer holds: only what came back is said', () => {
  assert.equal(page({ picks: [pick()], taken: LOCKS }).say(REC, ...paid(100000n)), 'Your stake is back.');
  assert.equal(page({ picks: [pick({ sells: [{ id: 's' }] })], taken: LOCKS }).say(REC, ...paid(40000n)), 'Your order is settled: 40 sat of its 100 sat came back · +40 sat into your wallet');
  assert.equal(page({ taken: LOCKS }).say(REC, ...paid(33334n)), 'Your order is settled: 33 sat of its 100 sat came back · +33 sat into your wallet');
});
test('#6075 another game\'s win stays a win, also one smaller than its stake', () => {
  assert.equal(page({ taken: LOCKS }).say({ own: true, order: 0, roundIdHex: ROUND }, ...paid(90000n)), 'You won: 90 sat payout · +90 sat into your wallet');
});
test('#6075 the rule holds for every settled book: a winning order is never said as lost, a losing one never as won', () => {
  let seed = 11; const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  for (let i = 0; i < 2000; i++) {
    const c = BigInt(1 + rnd(99)), shares = BigInt(1 + rnd(5000)) * 1000n, up = (shares * c) / 100n, down = shares - up; if (up === 0n || down === 0n) continue;
    const fee = (x) => (x + 99n) / 100n, row = (entry, cost, sh) => { const N = cost + BigInt(rnd(3)) * cost, F = fee(N); return [entry, { entry, N, F, cost, buyFee: fee(cost), shares: sh, sellDebt: 0n, sellFee: 0n }]; };
    const positions = new Map([row('aa', up, [shares, 0n]), row('bb', down, [0n, shares])]);
    for (const { entry, stakeMsat: N, feeMsat: F, outMsat, winMsat } of bookSettlement({ positions, outcome: 0 }).claimed) {
      if (outMsat === 0n) continue;
      const line = page({ picks: [pick()], taken: { entryMsat: N + F, lockMsat: N, feeMsat: F, donationMsat: 0n } }).say(REC, ...paid(outMsat));
      assert.doesNotMatch(line, winMsat > 0n ? /^You lost/ : /^You won/, `${entry} ${c}c N ${N} F ${F} out ${outMsat} win ${winMsat}: ${line}`);
    }
  }
});
test('#6075 the wallet history: an order\'s round reads "Order settled", another game\'s "Winnings"', () => {
  const x = HTML.indexOf('const ORDER_ROUND = '), y = HTML.indexOf('const WHAT = (r, sat) => '), z = HTML.indexOf(" : r.kind === 'donation'", y);
  assert.ok(x > 0 && x < y, 'the history has no word for an order');
  const what = (picks) => new Function('window', `${HTML.slice(x, z)} : '';\nreturn WHAT;`)({ sessionStorage: { getItem: () => JSON.stringify(picks) } });
  assert.equal(what([pick()])({ kind: 'winnings', round: ROUND }, '33'), 'Order settled \u00b7 round f89e387b');
  assert.equal(what([])({ kind: 'winnings', round: ROUND }, '33'), 'Winnings \u00b7 round f89e387b');
});
