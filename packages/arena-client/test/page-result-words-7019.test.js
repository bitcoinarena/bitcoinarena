// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7019 (live 2026-12-23): the loser of a market order who got a part back read "You won: 33 sat payout". "Won" is said only when more comes back than was put in;
// less reads "You lost. 33 of your 100 sat come back.", the same "Your stake is back.". For every game that can pay a part.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const HTML = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const from = HTML.indexOf('window.ARENA_ORDER_OF = '), e = HTML.indexOf('\n    })();', HTML.indexOf('window.ARENA_ROUND_RESULT = ', from));
function page({ picks = [], taken = null } = {}) {
  const said = [], el = { set textContent(v) {}, appendChild(row) { if (!said.includes(row.textContent)) said.push(row.textContent); } };
  const window = { ARENA_ENTRY_TAKEN: () => taken, ARENA_BROWSER_STORE: () => ({ setItem() {} }), sessionStorage: { getItem: (k) => (k === 'arena.market.picks' ? JSON.stringify(picks) : null) } };
  const document = { getElementById: () => el, createElement: () => ({ setAttribute() {}, appendChild() {} }) };
  new Function('window', 'document', 'setTimeout', 'clearTimeout', 'console', `const sats = (msat) => (BigInt(msat || 0) / 1000n).toLocaleString('en-US') + ' sat';
    const big = (v) => { try { return BigInt(v || 0); } catch { return 0n; } }; const donationWords = () => 'donation'; const said = new Set(); ${HTML.slice(from, e)}`)(window, document, () => 1, () => {}, { log() {}, error(x) { throw new Error(x); } });
  return { window, say: (rec, look, got) => { window.ARENA_ROUND_RESULT(rec, look, got); return (said.pop() || '').replace(/^Round [0-9a-f]{8}: /, ''); } };
}
const ROUND = '7019aaaa' + '0'.repeat(56), ORDER = { own: true, order: 0, roundIdHex: ROUND, round: { marketKind: 'book' } }, GAME = { own: true, order: 0, roundIdHex: ROUND };
const pick = (stakeMsat = '100000') => ({ roundIdHex: ROUND, pick: 0, stakeMsat, order: { index: 0, sells: [] } });
const LOCKS = { entryMsat: 100000n, lockMsat: 90000n, feeMsat: 4000n, donationMsat: 6000n };
const paid = (msat) => [{ final: true, payoutMsat: msat, stakeMsat: 0n, refundMsat: 0n, payout: {}, stake: {} }, msat];

test('#7019 an order: a part back is lost, the same is the stake back, more is won', () => {
  const p = page({ picks: [pick()] });
  assert.equal(p.say(ORDER, ...paid(33334n)), 'You lost. 33 of your 100 sat come back.');
  assert.equal(p.say(ORDER, ...paid(100000n)), 'Your stake is back.');
  assert.equal(page({ picks: [pick()] }).say(ORDER, ...paid(165000n)), 'You won: 165 sat payout · +165 sat into your wallet');
});
test('#7019 an order that won at 99 cents and brings a little less than it cost is not said as lost', () => {
  // 99 sat of shares and the 1 sat fee lock: the winning side gets what it cost, less the fee on it and a rounding
  const p = page({ picks: [pick()], taken: { entryMsat: 100000n, lockMsat: 99000n, feeMsat: 1000n, donationMsat: 0n } });
  assert.equal(p.say(ORDER, ...paid(99990n)), 'Your order is settled: 99 sat of its 100 sat came back · +99 sat into your wallet');
  assert.equal(page({ picks: [pick()] }).say(ORDER, ...paid(91000n)), 'Your order is settled: 91 sat of its 100 sat came back · +91 sat into your wallet', 'without the record\'s locks: nine tenths is the least');
});
test('#7019 an order with shares sold, or one this browser knows nothing of, says only what came back', () => {
  const sold = { ...pick(), order: { index: 0, sells: [{ id: 's' }] } };
  assert.equal(page({ picks: [sold] }).say(ORDER, ...paid(33334n)), 'Your order is settled: 33 sat of its 100 sat came back · +33 sat into your wallet');
  assert.equal(page().say(ORDER, ...paid(33334n)), 'Your order is settled: 33 sat came back · +33 sat into your wallet');
});
test('#7019 another game: a prize is a prize, also one that does not cover fee and gift', () => {
  assert.equal(page({ taken: LOCKS }).say(GAME, ...paid(5000n)), 'You won: 5 sat payout · +5 sat into your wallet');
  assert.equal(page({ taken: LOCKS }).say(GAME, ...paid(90000n)), 'You won: 90 sat payout · +90 sat into your wallet');
});
test('#7019 the lobby line of a framed order says the same words', () => {
  const at = HTML.indexOf("      const say = (m) => (m / 1000n)"), end = HTML.indexOf('      line1(line);', at);
  assert.ok(at > 0 && end > at);
  const line = (h, rec, window) => new Function('h', 'rec', 'window', `${HTML.slice(at, end)}return line;`)(h, rec, window);
  const w = page({ picks: [pick()] }).window;
  const h = (payoutMsat) => ({ state: 'collected', payoutMsat, stakeMsat: 0n, refundMsat: 0n, creditedMsat: payoutMsat });
  assert.equal(line(h(33334n), ORDER, w), 'You lost. 33 of your 100 sat come back.');
  assert.equal(line(h(100000n), ORDER, w), 'Your stake is back.');
  assert.equal(line(h(99990n), ORDER, w), 'Your order is settled: 99 sat of its 100 sat came back');
  assert.equal(line(h(165000n), ORDER, w), 'Payout 165 sat collected into your wallet');
  assert.equal(line(h(33334n), GAME, page().window), 'Payout 33 sat collected into your wallet', 'no order: as before');
});
test('#7019 a new tab, a market whose contract does not name its kind: never "You won" for a part back', () => {
  const ROUND_7019 = { gameId: new Uint8Array(32).fill(7) }, REC = { own: true, order: 0, roundIdHex: ROUND, round: ROUND_7019 };
  const tab = (marketForRound, taken = LOCKS) => { const p = page({ taken }); p.window.ARENACLIENT = { marketForRound }; return p; };
  const market = (r) => (r === ROUND_7019 ? { gameId: '07' } : null);
  assert.equal(tab(market).say(REC, ...paid(33334n)), 'Your order is settled: 33 sat of its 100 sat came back · +33 sat into your wallet');
  assert.equal(tab(market).say(REC, ...paid(100000n)), 'Your stake is back.');
  assert.equal(tab(market).say(REC, ...paid(165000n)), 'You won: 165 sat payout · +165 sat into your wallet');
  assert.equal(tab(market, null).say(REC, ...paid(33334n)), 'Your order is settled: 33 sat came back · +33 sat into your wallet', 'what went in is not known');
  assert.equal(tab(() => null).say(REC, ...paid(33334n)), 'You won: 33 sat payout · +33 sat into your wallet', 'no market: a prize stays a prize');
  assert.equal(tab(() => { throw new Error('no such game'); }).say(REC, ...paid(33334n)), 'You won: 33 sat payout · +33 sat into your wallet');
});
