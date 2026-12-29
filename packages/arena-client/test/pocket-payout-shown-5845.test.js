// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5845 (devnet RPS pocket round 211cb9f3, 12-18): a winner whose entry went in under the wallet frame's round key read
// "No payout · No stake back: this tab keeps no lock for this round" the moment the round was final, the pending line went away, and the
// 1,800 sat came in only ~4 min later at the frame's next minute collect (its backoff 30 s x tries). The tab's own look runs on the session
// seed, which holds no key of a framed entry: its "none" is no answer for that round. Now the tab keeps the round open until the frame's
// collect answers, asks the frame at once when it sees the round final, and says the amount the frame credited.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { framedRoundOf, noteFramedRound, collectFramedRound, framedSawFinal, framedHold, FRAMED_AFTER_FINAL_ASKS } from '../src/pocket-lobby.js';
import * as PLB from '../src/pocket-lobby.js';
import { earlierLine } from '../src/stake-back-words.js';
import { walletFrameServer, WALLET_FRAME_PROTO } from '../src/wallet-frame.js';
import { encodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { contractFor } from '../../arena-node/test/window-fixture.js';

const RID = 'ab'.repeat(32);
const framedMap = () => ({ [`${RID}:0`]: { contractHex: '00', order: 0 }, [`${RID}:1`]: { contractHex: '01', order: 1 } });
const frame = (answers) => { const asked = []; return { asked, collect: async (c, o) => { asked.push([c, o]); return answers.shift() || { ok: true, collected: false }; } }; };

test('#5845 a framed round is found by its round and order', () => {
  const f = framedMap();
  assert.equal(framedRoundOf(f, RID, 0).contractHex, '00');
  assert.equal(framedRoundOf(f, RID.toUpperCase(), 1).contractHex, '01');
  assert.equal(framedRoundOf(f, RID, 2), null);
  assert.equal(framedRoundOf(null, RID, 0), null);
  assert.equal(framedRoundOf({ [`${RID}:0`]: 'x' }, RID, 0), null);
});

test('#6149 a join tried again keeps what the tab knows of the framed round: that its ticket was paid for', () => {
  const f = noteFramedRound(null, RID.toUpperCase(), 0, '00'), row = framedRoundOf(f, RID, 0);
  row.funded = true;
  assert.equal(noteFramedRound(f, RID, 0, '00'), f);
  assert.deepEqual(framedRoundOf(f, RID, 0), { contractHex: '00', order: 0, funded: true });
  assert.equal(framedRoundOf(f, RID, 0), row, 'the same row, which a collect may be waiting on');
  assert.deepEqual(framedRoundOf(noteFramedRound(f, RID, 1, '01'), RID, 1), { contractHex: '01', order: 1 }, 'another order of the round is its own');
});

test('#5845 the round is held open until the frame collects; final asks the frame at once, past its backoff; the amount is kept', async () => {
  const r = framedMap()[`${RID}:0`];
  const P = frame([{ ok: true, collected: false, why: 'nothing is owed yet' }, { ok: true, collected: true, creditedMsat: '1800000' }]);
  let now = 1000;
  await collectFramedRound(P, r, { nowMs: now });
  assert.equal(P.asked.length, 1);
  assert.equal(framedHold(r).state, 'hold', 'not collected yet: the tab keeps the round open and its pending line');
  // within the backoff nothing is asked
  now += 5000;
  assert.equal(await collectFramedRound(P, r, { nowMs: now }), null);
  assert.equal(P.asked.length, 1);
  // the tab's own look reads the round final: the backoff goes and the frame is asked on this look
  framedSawFinal(r);
  await collectFramedRound(P, r, { nowMs: now });
  assert.equal(P.asked.length, 2, 'asked at once when the round is final');
  const h = framedHold(r);
  assert.equal(h.state, 'collected');
  assert.equal(h.creditedMsat, 1800000n);
  assert.equal(r.done, true, 'the minute timer asks no more');
  assert.equal(await collectFramedRound(P, r, { nowMs: now + 600000 }), null);
});

test('#5845 a final answer of the frame with nothing collected releases the round (a lost round)', async () => {
  const r = framedMap()[`${RID}:0`];
  const P = frame([{ ok: true, collected: false, final: true, why: 'nothing owed' }]);
  framedSawFinal(r);
  await collectFramedRound(P, r, { nowMs: 0 });
  assert.equal(framedHold(r).state, 'released');
  assert.equal(r.done, true);
});

test('#5845 an older frame that never says final: released after a few asks past the final, still asked on its timer', async () => {
  const r = framedMap()[`${RID}:0`];
  const P = frame([]);
  let now = 0;
  await collectFramedRound(P, r, { nowMs: now });   // before final: no count toward the release
  framedSawFinal(r);
  for (let i = 0; i < FRAMED_AFTER_FINAL_ASKS; i++) {
    assert.equal(framedHold(r).state, 'hold');
    now += 700000;
    await collectFramedRound(P, r, { nowMs: now });
  }
  assert.equal(framedHold(r).state, 'released');
  assert.notEqual(r.done, true, 'a payout the frame still finds later is collected by its timer');
  // a refused or failing ask does not throw
  const bad = { collect: async () => { throw new Error('gone'); } };
  const r2 = framedMap()[`${RID}:1`];
  const got = await collectFramedRound(bad, r2, { nowMs: 0 });
  assert.equal(got.ok, false);
  assert.equal(framedHold(r2).state, 'hold');
});

test('#5845 two asks at once for one round go to the frame once', async () => {
  const r = framedMap()[`${RID}:0`];
  let release; const asked = [];
  const P = { collect: (c, o) => { asked.push([c, o]); return new Promise((res) => { release = () => res({ ok: true, collected: true, creditedMsat: '5' }); }); } };
  const a = collectFramedRound(P, r, { nowMs: 0 });
  const b = collectFramedRound(P, r, { nowMs: 0 });
  assert.equal(await b, null);
  release();
  await a;
  assert.equal(asked.length, 1);
  assert.equal(framedHold(r).state, 'collected');
});

test('#5845 the frame\'s collect says whether the round was final', async () => {
  const SEAT = 'https://seat1.testnet.example';
  const seats = [1, 2, 3, 4, 5, 6, 7].map((n) => new Uint8Array(32).fill(n));
  const contract = { ...contractFor(seats, 600000n, ['http://x']), protocolVersion: 42, stakeMsat: 100_000n };
  const hexContract = toHex(encodeRoundContract(contract));
  const mk = (got) => walletFrameServer({ nodes: [{ node: 'ab'.repeat(32), endpoint: SEAT }], parentOrigin: SEAT, wallet: { balanceMsat: async () => '0' },
    identity: { pubkey: new Uint8Array(32), sign: async () => new Uint8Array(64) }, committeeOf: async () => null, verify: () => false, collect: async () => got });
  const ask = (f) => f.handle({ proto: WALLET_FRAME_PROTO, id: 'x', ask: 'collect', args: { contract: hexContract, order: 0 } }, SEAT);
  const lost = await ask(mk({ collected: false, creditedMsat: 0n, why: 'nothing owed', final: true }));
  assert.equal(lost.ok, true); assert.equal(lost.collected, false); assert.equal(lost.final, true);
  const early = await ask(mk({ collected: false, creditedMsat: 0n, why: 'nothing is owed yet' }));
  assert.equal(early.final, false);
  const page = readFileSync(new URL('../src/wallet-page.js', import.meta.url), 'utf8');
  assert.match(page, /final: look\.final/, 'the login page\'s collect says whether its look was final');
});

test('#5845 the node page keeps a framed round open and shows what the frame credited', () => {
  const html = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
  // the minute timer runs the same per-round step
  assert.match(html, /window\.ARENA_POCKET_COLLECT = async[\s\S]{0,600}ARENACLIENT\.collectFramedRound\(/);
  // the newest and the older round paths ask the framed step before the tab's own collect and its "MARKED DONE"
  const newest = html.indexOf('const { look, held, LockClient: lcn } = await lookRound(newest);');
  assert.ok(newest > 0);
  const nf = html.indexOf('window.ARENA_FRAMED_LOOK(newest, look)', newest);
  assert.ok(nf > newest && nf < html.indexOf('ARENACLIENT.collectIntoPlayerWallet({ look, ...roundAsk(newest, lcn) })', newest), 'newest round: framed step first');
  const older = html.indexOf('const { look: lo, held: ho, LockClient: lco } = await lookRound(older);');
  const of = html.indexOf('window.ARENA_FRAMED_LOOK(older, lo)', older);
  assert.ok(older > 0 && of > older && of < html.indexOf('ARENACLIENT.collectIntoPlayerWallet({ look: lo, ...roundAsk(older, lco) })', older), 'older round: framed step first');
  // a held round returns before any markCollectDone; a collected one names the credited amount
  const fn = html.slice(html.indexOf('window.ARENA_FRAMED_LOOK = async'), html.indexOf('window.ARENA_FRAMED_LOOK = async') + 7000);
  assert.match(fn, /ARENACLIENT\.framedSawFinal\(/);
  assert.match(fn, /ARENACLIENT\.framedHold\(/);
  assert.match(fn, /markCollectDone\(/);
  assert.match(fn, /ARENA_ROUND_RESULT\(rec, Object\.assign\(\{\}, look, \{ payoutMsat: h\.creditedMsat/);
});

const HTML = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8'), cut = (a, b) => { const i = HTML.indexOf(a), e = HTML.indexOf(b, i); assert.ok(i > 0 && e > i, a); return HTML.slice(i, e); };
/** The page's own framed step and its result line; `answer` what the frame says to a collect. */
function page(answer, framed = { [`${RID}:0`]: { contractHex: '00', order: 0 } }) {
  const done = [], results = [], back = new Map(), win = { ARENA_POCKET: { state: { paired: true }, collect: async () => answer() }, ARENA_POCKET_FRAMED: framed, ARENA_COLLECT: { roundIdHex: RID }, ARENA_OWED: { payout: { state: 'none' } } };
  const C = { framedRoundOf, collectFramedRound, framedSawFinal, framedHold, backByItselfLine: PLB.backByItselfLine, earlierLine, roundEndMs: () => 0n, markCollectDone: (v, r, d) => { done.push(d.payout); return true; }, toHex: () => 'cc', encodeRoundContract: () => null };
  new Function('window', 'ARENACLIENT', 'collectNote', 'vault', 'stakeBack', 'backKey', 'sessionStorage', 'paintHistory',
    `const sats = (msat) => (BigInt(msat || 0) / 1000n).toLocaleString('en-US') + ' sat'; const big = (v) => { try { return BigInt(v || 0); } catch { return 0n; } }; ${cut('window.ARENA_ROUND_RESULT_LINE = ', 'window.ARENA_ROUND_RESULT = ')} ${cut('window.ARENA_FRAMED_LOOK = async', '    // the stake as lookOwed reads it')}`)(
    win, C, () => {}, () => ({}), back, (r) => `${r.roundIdHex}:${Number(r.order) || 0}`, { setItem() {} }, () => {});
  win.ARENA_ROUND_RESULT = (rec, look, credited) => results.push(win.ARENA_ROUND_RESULT_LINE(look, credited, null, null));
  win.ARENA_ROUND_SAY = (rec, line) => { if (!results.includes(line)) results.push(line); };
  return { win, done, results, back, look: (rec = {}) => win.ARENA_FRAMED_LOOK({ roundIdHex: RID, order: 0, ...rec }, { final: true, payout: { state: 'none' }, stake: { state: 'none' }, inTabMsat: 0n }) };
}
const paid = (payoutMsat, stakeMsat = '0', refundMsat = '0') => ({ payoutMsat, stakeMsat, refundMsat });
test('#6823 the frame does not answer, or its wallet is stopped: the round stays open, and no "No payout" stands anywhere', async () => {
  const p = page(() => ({ ok: false, why: 'the wallet did not answer' })); for (let i = 0; i < 9; i++) assert.equal(await p.look(), 'hold');
  assert.deepEqual([p.done, p.results, p.win.ARENA_OWED], [[], [], null]); assert.match(p.win.ARENA_COLLECT_LINE, /^What this round pays you goes into your wallet by itself/);
});
test('#6823 the frame had collected the payout by itself before the lobby asked: the winner reads that he won', async () => {
  const p = page(() => ({ ok: true, collected: false, creditedMsat: '0', final: true, open: false, paid: paid('180000') }));
  assert.equal(await p.look(), 'done'); assert.deepEqual(p.done, ['Payout 180 sat collected into your wallet']); assert.equal(p.win.ARENA_COLLECT_LINE, p.done[0]); assert.deepEqual(p.results, ['You won: 180 sat payout \u00b7 +180 sat into your wallet']);
});
test('#6823 a stake that came back is no win, a stake back before the winnings ends nothing, a lost round is released', async () => {
  const v = page(() => ({ ok: true, collected: true, creditedMsat: '90000', final: false, open: false, paid: paid('0', '0', '90000') })); assert.equal(await v.look(), 'done'); assert.doesNotMatch(v.results[0], /won/); assert.match(v.results[0], /90 sat lock came back/);
  const r = { contractHex: '00', order: 0 }, f = frame([{ ok: true, collected: true, creditedMsat: '90000', final: false, open: true, paid: paid('0', '90000') }, { ok: true, collected: true, creditedMsat: '90000', final: false, open: false, paid: paid('90000', '90000') }]);
  await collectFramedRound(f, r, { nowMs: 0 }); assert.equal(framedHold(r).state, 'hold'); await collectFramedRound(f, r, { nowMs: 15000 }); assert.equal(framedHold(r).payoutMsat, 90000n);
  const l = page(() => ({ ok: true, collected: false, creditedMsat: '0', final: true, open: false, paid: paid('0') })); assert.equal(await l.look(), 'released');
});
test('#6823 a tab opened later knows the round by its record; another round is the tab\'s own to judge', async () => {
  const a = () => ({ ok: true, collected: false, final: true, paid: paid('180000') }); assert.equal(await page(a, {}).look({ framed: true, contractHex: 'cc' }), 'done'); assert.equal(await page(a, {}).look(), null);
  const PL = await import('../src/page-lock.js'), m = new Map(), st = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; } };
  const seats = [1, 2, 3, 4, 5, 6, 7].map((n) => new Uint8Array(32).fill(n)), rec = { roundIdHex: RID, round: contractFor(seats, 600000n, ['http://x']), invite: 'fed1', nodes: [], seed: new Uint8Array(32).fill(5) };
  assert.equal(PL.saveCollect(st, { ...rec, framed: true }), true); assert.equal(PL.saveCollect(st, rec), true); assert.equal(PL.savedCollects(st, {})[0].framed, true, 'kept when the record is written again'); assert.equal(PL.savedCollects(st, {})[0].contractHex, toHex(encodeRoundContract(rec.round)), 'the contract as it was kept');
});
test('#6823 the pocket\'s rest is not said as the balance while the main wallet is not read', () => {
  const he = { textContent: '' }, win = { ArenaText: { say: (e, t) => { e.textContent = t; } }, ARENA_POCKET: {}, ARENA_POCKET_BALANCE: null, ARENA_WALLET_BALANCE: { sats: 20, pocketMain: null } };
  const paint = new Function('window', 'document', `${cut('window.ARENA_OPENING_SHORT = ', '    try { const k = lastKey(); const was')} return paintHeaderBalance;`)(win, { getElementById: () => he });
  const says = (o) => { Object.assign(win, o); paint(); return he.textContent; };
  assert.equal(says({}), 'Opening wallet \u2026'); assert.equal(says({ ARENA_POCKET_BALANCE: { ok: false, restoring: true } }), 'Restoring \u2026');
  assert.equal(says({ ARENA_POCKET_BALANCE: { ok: false, stopped: true, why: 'Your wallet could not be opened. Please reload the page.' } }), 'Wallet not open');
  assert.equal(says({ ARENA_WALLET_BALANCE: { sats: 9920, pocketMain: 9900 } }), '9,920 sat'); assert.equal(says({ ARENA_POCKET: null, ARENA_WALLET_BALANCE: { sats: 20 } }), '20 sat');
});
test('#6823 the frame is silent, restoring or stopped for as long as it likes after the final: the round waits for its answer, and the winner reads that he won', async () => {
  const none = [{ ok: false, why: 'the wallet did not answer' }, { ok: false, restoring: true, why: 'your wallet is being restored' }, { ok: false, why: 'not collected: no guardian answered' }, { ok: true, collected: false, final: false, open: true, paid: paid('0') }, null];
  const r = { contractHex: '00', order: 0 }; framedSawFinal(r); let now = 0;
  for (let i = 0; i < 250; i++) { now += 600_001; await collectFramedRound({ collect: async () => { const a = none[i % 5]; if (!a) throw new Error('gone'); return a; } }, r, { nowMs: now }); assert.equal(framedHold(r).state, 'hold', `ask ${i + 1}`); }
  r.nextMs = 0; const p = page(() => ({ ok: true, collected: true, creditedMsat: '180000', final: false, open: false, paid: paid('180000') }), { [`${RID}:0`]: r });
  assert.equal(await p.look(), 'done'); assert.deepEqual(p.results, ['You won: 180 sat payout \u00b7 +180 sat into your wallet']);
});
for (const [name, a, line, result] of [
  ['won', { collected: true, creditedMsat: '180000', open: false, paid: paid('180000') }, 'Payout 180 sat collected into your wallet', /^You won: 180 sat payout/],
  ['lost', { collected: false, creditedMsat: '0', final: true, open: false, lost: true, paid: paid('0') }, 'You lost this round: no payout, the stake went to the round\u2019s pool', /^You lost this round: no payout, the stake went to the round\u2019s pool$/],
  ['called off, the stake back by its expiry', { collected: true, creditedMsat: '100000', open: false, paid: paid('0', '0', '100000') }, 'Your stake of 100 sat came back', /^Your 100 sat lock came back/],
  ['called off, the stake handed back by the seats, seen after the frame had it', { collected: false, creditedMsat: '0', final: true, open: false, paid: paid('0', '100000') }, 'Your stake of 100 sat came back', /your 100 sat stake came back/i],
]) test(`#6823 the words of a round ${name}: in the panel, in the record and in the notice`, async () => {
  const p = page(() => ({ ok: true, ...a })); assert.equal(await p.look(), 'done'); assert.deepEqual([p.done, p.win.ARENA_COLLECT_LINE], [[line], line]); assert.equal(p.results.length, 1); assert.match(p.results[0], result); if (name !== 'won') assert.doesNotMatch(p.results[0] + line, /won|Payout \d/);
});
test('#6823 called off with no settlement ever: the stake back is said once no winnings can follow it, not never', async () => {
  const back = { ok: true, collected: true, creditedMsat: '100000', final: false, open: true, paid: paid('0', '100000') }, r = { contractHex: '00', order: 0 }, f = { collect: async () => back };
  await collectFramedRound(f, r, { nowMs: 1000 }); assert.equal(framedHold(r).state, 'hold'); Object.assign(back, { collected: false, creditedMsat: '0' }); await collectFramedRound(f, r, { nowMs: 500_000 }); assert.equal(framedHold(r).state, 'hold');
  await collectFramedRound(f, r, { nowMs: 601_000 }); assert.deepEqual([framedHold(r).state, framedHold(r).stakeMsat, framedHold(r).creditedMsat], ['collected', 100000n, 100000n]);
});
const BACK = { msat: '100000', block: 1831, now: 1690, blockSecs: 600 }, waits = (back) => ({ ok: true, collected: false, creditedMsat: '0', final: false, open: true, lost: false, paid: paid('0'), back });
test('#6892 a round called off: the player reads that his stake comes back by itself and when, in the panel, in the notice once and with the pending money', async () => {
  const p = page(() => waits(BACK)); p.win.ARENA_CALLED_OFF = new Set([`${RID}:0`]); assert.equal(await p.look(), 'hold'); assert.equal(await p.look(), 'hold');
  const line = 'This round was called off. Your stake of 100 sat comes back by itself in about 23h 30m (at block 1,831, now 1,690)'; assert.equal(p.win.ARENA_COLLECT_LINE, line); assert.deepEqual(p.results, [line]); assert.deepEqual(p.done, [], 'the record stays open');
  const row = p.back.get(`${RID}:0`); assert.deepEqual([row.rid, row.order, row.backMsat, row.payMsat, row.feeMsat], [RID, 0, 100000n, 0n, 0n], 'on the pending chip, a row as the chip adds them up (kanban #7032)'); assert.equal(p.win.ARENA_BACK_LINES.get(`${RID}:0`), line, 'and its line');
});
test('#6892 no result twenty minutes after the end: said with an if, and by the pace the chain really has; before that nothing of it', async () => {
  const p = page(() => waits({ ...BACK, blockSecs: 120 })); await p.look({ round: {} }); assert.equal(p.win.ARENA_COLLECT_LINE, 'This round has no result yet. If it stays without one, your stake of 100 sat comes back by itself in about 4h 42m (at block 1,831, now 1,690)'); assert.deepEqual(p.results, []);
  const e = page(() => waits(BACK)); await e.look(); assert.match(e.win.ARENA_COLLECT_LINE, /^What this round pays you/); assert.equal(e.back.size, 0);
});
test('#6892 the stake is back: the wait goes from the pending chip and the line; a made-up answer is no line', async () => {
  let a = waits(BACK); const p = page(() => a); p.win.ARENA_CALLED_OFF = new Set([`${RID}:0`]); await p.look(); a = { ok: true, collected: true, creditedMsat: '100000', final: false, open: false, paid: paid('0', '0', '100000'), back: null };
  p.win.ARENA_POCKET_FRAMED[`${RID}:0`].nextMs = 0; assert.equal(await p.look(), 'done'); assert.equal(p.back.size + p.win.ARENA_BACK_LINES.size, 0); assert.equal(p.win.ARENA_COLLECT_LINE, 'Your stake of 100 sat came back');
  for (const back of [{ ...BACK, msat: 'x' }, { ...BACK, block: 1e400 }, { ...BACK, blockSecs: 0 }, 'soon', {}]) { const q = page(() => waits(back)); q.win.ARENA_CALLED_OFF = new Set([`${RID}:0`]); await q.look(); assert.match(q.win.ARENA_COLLECT_LINE, /^What this round pays you/); }
});
test('#6892 collected on another device: said as that, not as won here, lost or still coming', async () => {
  for (const [what, line] of [['payout', 'You won: your payout of 180 sat was collected on another device of yours'], ['stake', 'Your stake of 180 sat came back on another device of yours']]) {
    const p = page(() => ({ ok: true, collected: false, creditedMsat: '0', final: what === 'payout', open: what !== 'payout', lost: false, paid: paid(what === 'payout' ? '180000' : '0'), back: null, elsewhere: { what, msat: '180000' } }));
    assert.equal(await p.look(), 'done'); assert.deepEqual([p.done, p.results, p.win.ARENA_COLLECT_LINE], [[line], [line], line]);
  }
});
test('#6892 rounds of another device: each is said once, a stake that waits stands on the pending chip until it is on its way, and the page asks only while nothing goes on', async () => {
  const { earlierLine } = await import('../src/stake-back-words.js'), said = [], back = new Map([['mine', 5n]]), win = { ARENA_ROUND_SAY: (rec, line, what) => { if (!said.some((x) => x[0] === what)) said.push([what, line]); }, ARENA_BACK_LINES: new Map([['mine', 'x']]) };
  new Function('window', 'ARENACLIENT', 'stakeBack', 'backKey', cut('window.ARENA_EARLIER_FOUND = ', '    // the stake as lookOwed reads it'))(win, { earlierLine }, back, (r) => `${r.roundIdHex}:${r.order}`);
  const w = { round: RID, order: 0, state: 'waiting', msat: '90000', back: BACK }, k = `earlier ${RID}:0`; win.ARENA_EARLIER_FOUND([w]); win.ARENA_EARLIER_FOUND([w]);
  assert.deepEqual(said, [['earlier-waiting', 'We found your stake of 90 sat of an earlier round. It comes back by itself in about 23h 30m (at block 1,831, now 1,690).']]); const at = back.get(k); assert.deepEqual([at.rid, at.order, at.backMsat, at.payMsat, at.feeMsat], [RID, 0, 90000n, 0n, 0n]);
  win.ARENA_EARLIER_FOUND([{ ...w, state: 'coming', back: null }]); assert.deepEqual(said[1], ['earlier-coming', 'We found 90 sat of an earlier round, they are on their way into your wallet.']); assert.deepEqual([[...back.keys()], [...win.ARENA_BACK_LINES.keys()]], [['mine'], ['mine']], 'the lines of this browser stay');
  const quiet = (o = {}, tile = null, own = false) => new Function('window', 'document', 'performance', 'touchedMs', `return (${cut('idle: () => document', ',\n          onEarlier').slice('idle: '.length)})()`)({ ...o }, { visibilityState: o.hidden ? 'hidden' : 'visible', body: { classList: { contains: () => own } }, querySelector: () => tile }, { now: () => o.age ?? 60000 }, o.touched || 0);
  assert.equal(quiet(), true); for (const [o, tile, own] of [[{ hidden: true }], [{ age: 5000 }], [{ touched: Date.now() - 1000 }], [{ ARENA_PLAY_FRAME_END: () => {} }], [{ ARENA_ORDER_BUSY_UNTIL: Date.now() + 5000 }], [{ ARENA_ROUND: {}, ARENA_STARTED: 1 }], [{ ARENA_OPR_IN_PLAY: () => true }], [{}, {}], [{}, null, true]]) assert.equal(quiet(o, tile, own), false, JSON.stringify(o));
});
test('#7032 the wallet bar adds up what the pocket writes: a called-off round of this tab and a waiting stake of another device, each once; without them nothing is due', async () => {
  const p = page(() => waits(BACK)), own = new Uint8Array(32).fill(1), OTHER = 'cd'.repeat(32), noted = []; p.win.ARENA_CALLED_OFF = new Set([`${RID}:0`]); p.win.ARENA_STAKE_BACK = p.back;
  const C = { toHex, fromHex: (h) => new Uint8Array(Buffer.from(h, 'hex')), savedCollects: () => noted, landedMsat: () => ({ stake: 0n, payout: 0n }), earlierLine };
  new Function('window', 'ARENACLIENT', 'vault', 'collectSeed', cut('window.ARENA_DUE_NOW = () => {', '      const st = lookThePending.st'))(p.win, C, () => ({}), () => own);
  const due = () => { const d = p.win.ARENA_DUE_NOW(); return [d.msat, Object.fromEntries(d.each), p.win.ARENA_PENDING_SATS]; };
  assert.deepEqual(due(), [0n, {}, 0]); assert.equal(await p.look({ seed: own }), 'hold'); assert.deepEqual(due(), [100000n, { [`${RID}:0`]: 100000n }, 100]);
  const found = { round: OTHER, order: 2, state: 'waiting', msat: '90000', back: BACK }; p.win.ARENA_EARLIER_FOUND([found]); p.win.ARENA_EARLIER_FOUND([found]); assert.deepEqual(due(), [190000n, { [`${RID}:0`]: 100000n, [`${OTHER}:2`]: 90000n }, 190]);
  noted.push({ roundIdHex: RID, order: 0, done: { payout: 'x' } }); assert.deepEqual(due(), [90000n, { [`${OTHER}:2`]: 90000n }, 90], 'a round marked done is not due'); p.win.ARENA_EARLIER_FOUND([]); assert.deepEqual(due(), [0n, {}, 0]);
});
test('#6892 the payout was collected on another device, the stake is still locked: the round stays open and the player reads when the stake comes', async () => {
  let a = { ok: true, collected: false, creditedMsat: '0', final: false, open: false, lost: false, paid: paid('0'), back: { ...BACK, msat: '90000' }, elsewhere: { what: 'payout', msat: '180000' }, stakeOpen: true, settled: true }; const p = page(() => a);
  assert.equal(await p.look(), 'hold'); assert.deepEqual(p.done, []); assert.equal(p.win.ARENA_COLLECT_LINE, 'Your stake of 90 sat comes back by itself in about 23h 30m (at block 1,831, now 1,690)');
  a = { ...a, collected: true, creditedMsat: '90000', paid: paid('0', '0', '90000'), back: null, elsewhere: null, stakeOpen: false, final: true }; p.win.ARENA_POCKET_FRAMED[`${RID}:0`].nextMs = 0; assert.equal(await p.look(), 'done'); assert.deepEqual(p.done, ['Your stake of 90 sat came back']);
});
