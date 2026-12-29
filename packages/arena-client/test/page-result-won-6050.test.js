// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6050 (devnet 2026-12-22, round 3fd9b457): a Next Block winner's stake came back 5 s before his winnings. The page said "No payout this round: your
// 90 sat stake came back" while the payout was still waiting, and dropped "You won" as a repeat: the same 90,000 msat for the same round.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const HTML = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const a = HTML.indexOf('window.ARENA_ROUND_RESULT_LINE = '), b = HTML.indexOf('window.ARENA_ROUND_RESULT = ', a), e = HTML.indexOf('\n    })();', b);
/** The page's own two functions with a notice element that keeps every line it was given. */
function page() {
  const said = [], el = { set textContent(v) {}, appendChild(row) { if (!said.includes(row.textContent)) said.push(row.textContent); } };
  const window = { ARENA_ENTRY_TAKEN: () => null, ARENA_BROWSER_STORE: () => ({ setItem() {} }) };
  const document = { getElementById: () => el, createElement: () => ({ setAttribute() {}, appendChild() {} }) };
  new Function('window', 'document', 'setTimeout', 'clearTimeout', 'console', `const sats = (msat) => (BigInt(msat || 0) / 1000n).toLocaleString('en-US') + ' sat';
    const big = (v) => { try { return BigInt(v || 0); } catch { return 0n; } }; const said = new Set(); ${HTML.slice(a, e)}`)(window, document, () => 1, () => {}, { log() {}, error(x) { throw new Error(x); } });
  return { window, said };
}
const REC = { own: true, order: 0, roundIdHex: '3fd9b457' + '0'.repeat(56) };

test('#6050 the stake first, the winnings of the same sum after it: no "No payout", and "You won" is said', () => {
  const p = page();
  p.window.ARENA_ROUND_RESULT(REC, { stakeMsat: '90000', stake: { state: 'forfeit' }, payout: { state: 'waiting', why: 'no seat holds an accepted settlement yet' } }, 90000n);
  p.window.ARENA_ROUND_RESULT(REC, { payoutMsat: '90000', payout: { state: 'collected' }, stake: { state: 'collected' } }, 90000n);
  assert.deepEqual(p.said, ['Round 3fd9b457: Your 90 sat stake came back \u00b7 +90 sat into your wallet', 'Round 3fd9b457: You won: 90 sat payout \u00b7 +90 sat into your wallet']);
  p.window.ARENA_ROUND_RESULT(REC, { payoutMsat: '90000', payout: { state: 'collected' }, stake: {} }, 90000n);
  assert.equal(p.said.length, 2, 'the win is said once');
});
test('#6050 a payout decided as none is said as before', () => {
  const p = page();
  p.window.ARENA_ROUND_RESULT(REC, { stakeMsat: '90000', stake: {}, payout: { state: 'none' } }, 90000n);
  assert.deepEqual(p.said, ['Round 3fd9b457: No payout this round: your 90 sat stake came back \u00b7 +90 sat into your wallet']);
});

// kanban #7680: after Rescan, Withdraw, another tab or an earlier page nothing is owed any more - and the page said nothing. One row per round stays until closed.
/** The page with a store, a tab seed and a results element whose rows can be read and closed; a second page() on the same store is a reload. */
function screen({ store = new Map(), seed = 'aa', full = false } = {}) {
  const node = () => ({ kids: [], textContent: '', setAttribute() {}, appendChild(k) { this.kids.push(k); }, onclick: null });
  const box = { kids: [], set textContent(v) { this.kids = []; }, appendChild(k) { this.kids.push(k); } };
  const tab = { seed, saved: [] };
  const window = { ARENA_ENTRY_TAKEN: () => null, sessionStorage: {},
    ARENA_BROWSER_STORE: () => ({ getItem: (k) => store.get(k) ?? null, setItem: (k, v) => { if (full) throw new Error('full'); store.set(k, v); } }),
    ARENACLIENT: { tabSeed: () => tab.seed, toHex: (x) => x, itemsKeyFor: (s) => ({ pubkey: 'pub-' + s }), roundEndMs: (round) => round.endMs, savedCollects: () => tab.saved } };
  new Function('window', 'document', 'setTimeout', 'clearTimeout', 'console', `const sats = (msat) => (BigInt(msat || 0) / 1000n).toLocaleString('en-US') + ' sat';
    const big = (v) => { try { return BigInt(v || 0); } catch { return 0n; } }; ${HTML.slice(a, e)}`)(window, { getElementById: () => box, createElement: node }, () => 1, () => {}, { log() {}, error(x) { throw new Error(x); } });
  return { window, store, tab, rows: () => box.kids.map((k) => k.textContent), close: (i) => box.kids[i].onclick() };
}
const OTHER_REC = { own: true, order: 0, roundIdHex: 'beef0000' + '0'.repeat(56) };
const STAKE_NOTED = { final: true, stakeMsat: 0n, stake: { state: 'collected', msat: 90000n }, payout: { state: 'none' }, payoutMsat: 0n };
const WON_NOTED = { final: true, stakeMsat: 0n, stake: {}, payout: { state: 'collected', msat: 180000n }, payoutMsat: 0n };
const STAKE_LINE = 'Round 3fd9b457: No payout this round: your 90 sat stake came back', WON_LINE = 'Round 3fd9b457: You won: 180 sat payout';

test('#7680 collected before this look, all owed 0: the note says what came back', () => {
  const lost = screen(); lost.window.ARENA_ROUND_RESULT(REC, STAKE_NOTED, 0n);
  assert.deepEqual(lost.rows(), [STAKE_LINE]);
  const won = screen(); won.window.ARENA_ROUND_RESULT(REC, WON_NOTED, 0n);
  assert.deepEqual(won.rows(), [WON_LINE]);
});
test('#7680 one row per round: ten looks, two rounds, the stake first and the winnings second', () => {
  const p = screen();
  for (let i = 0; i < 10; i++) p.window.ARENA_ROUND_RESULT(REC, STAKE_NOTED, 0n);
  assert.deepEqual(p.rows(), [STAKE_LINE]);
  p.window.ARENA_ROUND_RESULT(OTHER_REC, WON_NOTED, 0n);
  assert.deepEqual(p.rows(), [STAKE_LINE, 'Round beef0000: You won: 180 sat payout']);
  p.window.ARENA_ROUND_RESULT(REC, WON_NOTED, 0n);
  assert.deepEqual(p.rows(), ['Round beef0000: You won: 180 sat payout', WON_LINE], 'the later sentence takes the row');
});
test('#7680 a later look that says only a part keeps the row; at most three rows are shown', () => {
  const p = screen(), both = { ...WON_NOTED, stake: { state: 'collected', msat: 90000n } };
  p.window.ARENA_ROUND_RESULT(REC, both, 270000n);
  const said = p.rows();
  p.window.ARENA_ROUND_RESULT(REC, both, 0n);
  p.window.ARENA_ROUND_RESULT(REC, WON_NOTED, 0n);
  assert.deepEqual(p.rows(), said);
  for (const n of [1, 2, 3]) p.window.ARENA_ROUND_RESULT({ ...REC, roundIdHex: String(n).repeat(64) }, WON_NOTED, 0n);
  assert.deepEqual(p.rows().map((r) => r.slice(0, 14)), ['Round 11111111', 'Round 22222222', 'Round 33333333']);
});
test('#7680 a reload shows the row again; closed stays closed, also after a reload; a part not named before opens it', () => {
  const p = screen(); p.window.ARENA_ROUND_RESULT(REC, STAKE_NOTED, 0n);
  const q = screen({ store: p.store });
  assert.deepEqual(q.rows(), [STAKE_LINE]);
  q.close(0);
  q.window.ARENA_ROUND_RESULT(REC, STAKE_NOTED, 0n);
  assert.deepEqual(q.rows(), []);
  const r = screen({ store: p.store });
  assert.deepEqual(r.rows(), []);
  r.window.ARENA_ROUND_RESULT(REC, WON_NOTED, 0n);
  assert.deepEqual(r.rows(), [WON_LINE]);
});
test('#7680 another player\'s row is not shown, and no seed is kept', () => {
  const p = screen({ seed: 'aa' }); p.window.ARENA_ROUND_RESULT(REC, STAKE_NOTED, 0n);
  assert.deepEqual(screen({ store: p.store, seed: 'bb' }).rows(), []);
  assert.deepEqual(screen({ store: p.store, seed: 'aa' }).rows(), [STAKE_LINE]);
  assert.deepEqual(JSON.parse(p.store.get('arena.result.rows')).map((x) => x.o), ['pub-aa']);
});
test('#7680 a full store: the line is still shown', () => {
  const p = screen({ full: true }); p.window.ARENA_ROUND_RESULT(REC, STAKE_NOTED, 0n); p.window.ARENA_ROUND_RESULT(OTHER_REC, WON_NOTED, 0n);
  assert.deepEqual(p.rows(), [STAKE_LINE, 'Round beef0000: You won: 180 sat payout']);
  assert.equal(p.store.size, 0);
});

/** The page's own collect steps of Rescan and of Withdraw, run with a collect that succeeds; answers what was handed to the result. */
const AsyncFunction = (async () => {}).constructor;
const cut = (from, to) => { const x = HTML.indexOf(from), y = HTML.indexOf(to, x); assert.ok(x > 0 && y > x, from); return HTML.slice(x, y); };
async function collectStep(code, look, done = []) {
  const told = [], window = { ARENA_ROUND_RESULT: (rec, l, got) => told.push([rec.roundIdHex, l === look, got]), ARENA_LOST_ALL: async () => '' };
  const ARENACLIENT = { lookOwed: async () => look, collectIntoPlayerWallet: async () => ({ collected: true, creditedMsat: 90000n }), markCollectDone: () => true, owedToLine: () => '' };
  await new AsyncFunction('window', 'ARENACLIENT', 'look', 'r', 'console', 'wasDone', `const roundAsk = () => ({}), refundedBack = () => {}, vault = () => ({}), stakeBack = new Set(), backKey = () => '', rows = [], name = '', sat = String, ask = {}, own = {}, LockClient = null, paintWallet = () => {};
    let collected = 0n; ${code}`)(window, ARENACLIENT, look, REC, { log() {} }, new Set(done));
  return told;
}
test('#7680 Rescan says what it collected, and a finished round with nothing left to collect', async () => {
  const code = cut('              if (look.owedMsat > 0n) {', "              } else if (look.stake && look.stake.state === 'waiting'") + '}';
  assert.deepEqual(await collectStep(code, { owedMsat: 90000n }), [[REC.roundIdHex, true, 90000n]]);
  assert.deepEqual(await collectStep(code, { owedMsat: 0n, final: true, inTabMsat: 0n }), [[REC.roundIdHex, true, 0n]]);
  // one finished before this Rescan: nothing new, no row; money it brings after all is said
  const was = [REC.roundIdHex + '.' + (Number(REC.order) || 0) + '.'];
  assert.deepEqual(await collectStep(code, { owedMsat: 0n, final: true, inTabMsat: 0n }, was), []);
  assert.deepEqual(await collectStep(code, { owedMsat: 90000n }, was), [[REC.roundIdHex, true, 90000n]]);
  const marks = cut("const v = vault(), wasDone = new Set();", '        await settleTheUnanswered(true);');
  const kept = new Map([['a', { roundIdHex: 'aa', done: {}, order: 2 }], ['a2', { roundIdHex: 'aa', done: {}, order: 2, seed: '77' }], ['b', { roundIdHex: 'bb', done: null }], ['c', { roundIdHex: 'cc', done: {}, t: 1 }]].map(([k, r]) => ['arena.collect.' + k, JSON.stringify(r)]));
  const box = { get length() { return kept.size; }, key: (i) => [...kept.keys()][i], getItem: (k) => kept.get(k), setItem: (k, x) => kept.set(k, x) };
  assert.deepEqual([...new Function('vault', `${marks}; return wasDone;`)(() => box)], ['aa.2.', 'aa.2.77'], 'per phrase: what was done before its mark is taken off');
  assert.equal(JSON.parse(kept.get('arena.collect.a')).done, null);
});
test('#7680 Withdraw says what it collected', async () => {
  const code = cut('        const lookNow = await ARENACLIENT.lookOwed(', '        // E-CASH AN OLDER BUILD');
  assert.deepEqual(await collectStep(code, { payoutMsat: 90000n, stakeMsat: 0n, refundMsat: 0n }), [[REC.roundIdHex, true, 90000n]]);
});

// kanban #7565: between the signed result and the money nobody said anything
const PAST = { ...REC, round: { endMs: 1 } }, PLAYED = { ...REC, round: { endMs: Date.now() + 3_600_000 } };
const UNSETTLED = { final: false, settled: false, payout: { state: 'waiting' }, stake: { state: 'waiting', how: 'forfeit', msat: 90000n } };
const SETTLED = { final: false, settled: true, payout: { state: 'none' }, stake: { state: 'waiting', how: 'forfeit', msat: 90000n } };
const OVER_LINE = 'Round 3fd9b457: Round over. Waiting for the result.', IN_LINE = 'Round 3fd9b457: Result is in: no payout for you. Waiting for the nodes about your stake.';

test('#7565 waiting then result is one row with the result; a waiting look after it leaves the result', () => {
  const p = screen(); p.window.ARENA_ROUND_WAIT(PLAYED, UNSETTLED);
  assert.deepEqual(p.rows(), [], 'the round is played');
  p.window.ARENA_ROUND_WAIT({ ...REC, round: null }, UNSETTLED); p.window.ARENA_ROUND_WAIT({ ...PAST, own: false }, UNSETTLED);
  assert.deepEqual(p.rows(), []);
  p.window.ARENA_ROUND_WAIT(PAST, UNSETTLED);
  assert.deepEqual(p.rows(), [OVER_LINE]);
  p.window.ARENA_ROUND_WAIT(PAST, SETTLED);
  assert.deepEqual(p.rows(), [IN_LINE]);
  assert.deepEqual(screen({ store: p.store }).rows(), [IN_LINE], 'kept over a reload');
  p.window.ARENA_ROUND_RESULT(PAST, STAKE_NOTED, 0n);
  assert.deepEqual(p.rows(), [STAKE_LINE]);
  p.window.ARENA_ROUND_WAIT(PAST, SETTLED);
  assert.deepEqual(p.rows(), [STAKE_LINE]);
});

test('#7565 three rounds that wait hide no result: a win stays in sight, a waiting row makes room', () => {
  const p = screen(); p.window.ARENA_ROUND_RESULT(OTHER_REC, WON_NOTED, 0n);
  for (const n of [1, 2, 3]) p.window.ARENA_ROUND_WAIT({ ...PAST, roundIdHex: String(n).repeat(64) }, UNSETTLED);
  assert.equal(p.rows().length, 3); assert.equal(p.rows()[2], 'Round beef0000: You won: 180 sat payout');
});

test('#7565 a closed waiting row stays closed for the same words, and the result is shown all the same', () => {
  const p = screen(); p.window.ARENA_ROUND_WAIT(PAST, UNSETTLED); p.close(0);
  p.window.ARENA_ROUND_WAIT(PAST, UNSETTLED);
  assert.deepEqual(p.rows(), []);
  p.window.ARENA_ROUND_WAIT(PAST, SETTLED);
  assert.deepEqual(p.rows(), [IN_LINE], 'other words');
  p.close(0); p.window.ARENA_ROUND_RESULT(PAST, STAKE_NOTED, 0n);
  assert.deepEqual(p.rows(), [STAKE_LINE]);
});

test('#7565 a waiting row goes when its look is final or its record is done, by whatever path', () => {
  const final = screen(); final.window.ARENA_ROUND_WAIT(PAST, SETTLED);
  final.window.ARENA_ROUND_WAIT(PAST, { ...SETTLED, final: true, stake: { state: 'gone' } });
  assert.deepEqual(final.rows(), []);
  const done = screen(); done.window.ARENA_ROUND_WAIT(PAST, SETTLED); done.window.ARENA_ROUND_WAIT({ ...PAST, done: {} }, SETTLED);
  assert.deepEqual(done.rows(), []);
  const elsewhere = screen(); elsewhere.window.ARENA_ROUND_WAIT(PAST, SETTLED);
  elsewhere.tab.saved = [{ roundIdHex: REC.roundIdHex, order: 1, done: {} }, { ...REC, done: null }];
  assert.deepEqual(screen({ store: elsewhere.store }).rows(), [IN_LINE], 'another order done, this one open');
  const later = screen({ store: elsewhere.store }); later.tab.saved = [{ ...REC, done: { tabMsat: '0' } }];
  later.window.ARENA_ROUND_RESULT(OTHER_REC, WON_NOTED, 0n);
  assert.deepEqual(later.rows(), ['Round beef0000: You won: 180 sat payout']);
  assert.deepEqual(screen({ store: elsewhere.store }).rows(), ['Round beef0000: You won: 180 sat payout'], 'taken out of the store');
});

test('#7565 both record paths say the wait when nothing was collected, and only then', async () => {
  const paths = [
    ['lo', cut('          const co = await ARENACLIENT.collectIntoPlayerWallet({ look: lo,', '          } else if (lo.final && lo.inTabMsat === 0n) {') + '}'],
    ['look', cut('          const c = await ARENACLIENT.collectIntoPlayerWallet({ look, ...roundAsk(newest', '        if (!look) { /* looked at in the other tab */ }').replace(/\}\s*$/, '')],
  ];
  for (const [name, code] of paths) for (const collected of [false, true]) {
    const waited = [], look = { owedMsat: 0n }, window = { ARENA_ROUND_WAIT: (rec, l) => waited.push([rec, l === look]) };
    const ARENACLIENT = { collectIntoPlayerWallet: async () => ({ collected, creditedMsat: 0n }), markCollectDone: () => true, owedToLine: () => '' };
    await new AsyncFunction('window', 'ARENACLIENT', name, 'older', 'newest', 'console', `const roundAsk = () => ({}), refundedBack = () => {}, vault = () => ({}), stakeBack = new Set(), backKey = () => '', collectNote = () => {}, paintHistory = () => {}, lco = null, lcn = null;
      ${code}`)(window, ARENACLIENT, look, REC, REC, { log() {} });
    assert.deepEqual(waited, collected ? [] : [[REC, true]], name);
  }
});
// kanban #6892: the words of a stake that comes back by itself name the block of now, so each look has new ones
test('#6892 a closed line about a stake that comes back stays closed at the next block; that the money is on its way or in is said', async () => {
  const { earlierLine } = await import('../src/stake-back-words.js'), { backByItselfLine } = await import('../src/pocket-lobby.js'), at = (now) => ({ msat: '100000', block: 1831, now, blockSecs: 600 });
  for (const [what, words] of [['back', (now) => backByItselfLine(at(now), true)], ['earlier-waiting', (now) => earlierLine({ round: REC.roundIdHex, order: 0, state: 'waiting', msat: '100000', back: at(now) })]]) {
    const p = screen(), say = (now, q = p) => q.window.ARENA_ROUND_SAY(REC, words(now), what), row = (line) => ['Round 3fd9b457: ' + line];
    assert.notEqual(words(1690), words(1691)); say(1690); assert.deepEqual(p.rows(), row(words(1690))); say(1691); assert.deepEqual(p.rows(), row(words(1691)), 'an open row follows the block');
    p.close(0); say(1691); say(1692); assert.deepEqual(p.rows(), [], `${what}: closed stays closed`); const q = screen({ store: p.store }); say(1693, q); assert.deepEqual(q.rows(), [], 'also after a reload');
    p.window.ARENA_ROUND_SAY({ ...REC, order: 1 }, words(1692), what); assert.deepEqual(p.rows(), row(words(1692)), 'another order of the round has its own row'); p.close(0);
    if (what === 'earlier-waiting') { const line = earlierLine({ round: REC.roundIdHex, order: 0, state: 'coming', msat: '100000', back: null }); p.window.ARENA_ROUND_SAY(REC, line, 'earlier-coming'); assert.deepEqual(p.rows(), row(line)); p.close(0); }
    p.window.ARENA_ROUND_SAY(REC, 'Your stake of 100 sat came back', 'stake'); assert.deepEqual(p.rows(), row('Your stake of 100 sat came back'));
  }
});
