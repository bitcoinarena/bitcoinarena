// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7116, #7470 (ruling 2026-12-29): in a paid head-to-head round the certified lock set decides who plays AND whose locks the settlement counts. Seven
// whole seats, protocol 42, stock locks (as testnet4 has them): some seats missed a player's locks, and one seat goes down after the moves.
process.env.ARENA_DONATION_NETWORK = process.env.ARENA_DONATION_NETWORK || 'regtest'; process.env.ARENA_TEST_NAMED_CLAIM_HEIGHT = '999999999';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { ed25519 } from '@noble/curves/ed25519.js';
import { lockRound, lockAndPlay, standing } from './lock-round-fixture.js';
import { lockPort } from './lock-fixture.js';
import { b32, say, wait } from './window-fixture.js';
import { holdClock, releaseClock, skipTo, testNow } from './test-clock.js';
import { askerOrder } from '../src/payout.js';
import { resultFinality } from '../src/finality.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { RPS, RPS_CORE_HASH, RPS_CONFIG_HASH, RPS_GAME_ID } from './plugins/rps/index.js';
import { decodePlayerResult, splitSignedResult } from '../../arena-protocol/src/result.js';
import { msForTicks } from '../../arena-protocol/src/tick.js';
import { roundEndMs } from '../../arena-protocol/src/first-mark.js';
import { windowsOf } from '../../arena-protocol/src/window.js';
import { sha256, toHex } from '../../arena-protocol/src/hash.js';
import { refundKeyOf, lockFieldsToJson } from '../../arena-protocol/src/stake-lock.js';
import { revealProofDigest } from '../../arena-protocol/src/entry-proof.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';

const START_DEADLINE = 300, BLOCK_TICKS = 600, ROCK = 0, PAPER = 1;
const SPAN_MS = Number(msForTicks(2 * START_DEADLINE + BLOCK_TICKS).ms);
const url = (d, path) => `http://127.0.0.1:${d.port}${path}`;
const until = async (ok, ms) => { for (const stop = Date.now() + ms; Date.now() < stop; await wait(100)) if (await ok()) return true; return !!(await ok()); };
const realFetch = globalThis.fetch;
let k = 0x51;
const player = () => ({ name: `p${k}`, key: b32(k++), worldSecret: new Uint8Array(32), ticks: 0, words: () => [0, 0, 0, 0, 0] });

// `handedTo`: the seats (asker order) the second player's locks reach, `firstTo`: the first player's (null: every seat), `late`: only after the entry close; `naming`: seats whose view names its entry anyway;
// `noFee`: a round whose gate mints no fee lock, every seat stays up and the last of each seat's peers hands a fee lock nobody owes;
// `before({ S, w, port, winner })`: run right before the round's end
async function story(handedTo, { firstTo = null, late = false, naming = [], noFee = false, before = async () => {} } = {}) {
  const port = lockPort(); port.moduleVersion = async () => ({ major: 1, minor: 100 }); if (noFee) port.feeRule = null;
  const w = await lockRound({ n: 7, port, minScore: 2, endMs: testNow() + SPAN_MS + 4000,
    serveOpts: { plugins: [NEXTBLOCK, RPS], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], finality: { everyMs: 500 }, audit: { h2hEveryMs: 0, everyMs: 0 } },
    round: { gameId: RPS_GAME_ID, simCoreHash: RPS_CORE_HASH, configHash: RPS_CONFIG_HASH, blockTicks: BLOCK_TICKS, startDeadlineTicks: START_DEADLINE,
      objectionWindowMs: 5000n, donationSetId: donationSetId(TEST_DONATION_SET_KEYS_REGTEST.recipients), protocolVersion: 42 } });
  try {
    // the seats in the round's asker order (settlement.js turn): the first combines, the last goes down later
    const S = askerOrder(w.rid, w.nodes.map((d) => d.round.pubkey).sort((x, y) => (toHex(x) < toHex(y) ? -1 : 1))).order.map((key) => w.nodes.find((d) => toHex(d.round.pubkey) === toHex(key)));
    const six = S.slice(0, 6), last = S[6], rid = toHex(w.rid);
    const endMs = Number(roundEndMs(w.c)), closeMs = Number(w.c.entryCloseMs), win = windowsOf(w.c);
    skipTo(Number(w.c.committeeTimeMs) + 20);
    const enter = async (move, more) => { const session = ed25519.utils.randomSecretKey(), salt = new Uint8Array(randomBytes(32)), who = player();
      const p = await lockAndPlay(w, who, { session, hidden: { move, salt }, noMarks: true, address: true, feeLock: !noFee, ...more });
      return { ...p, who, body: { move, salt: toHex(salt), proof: toHex(ed25519.sign(revealProofDigest({ roundId: w.rid, entryId: p.eid, move, salt }), session)) } }; };
    const winner = await enter(PAPER, firstTo ? { only: [] } : {});
    const loser = await enter(ROCK, { only: [] });                 // its entry is at every seat, its locks are made and handed to nobody yet
    const lid = toHex(loser.eid);
    const hand = (p, to) => Promise.all(to.map(async (i) => { const said = [];
      const fee = { paymentImage: { kind: 'hash', bytes: sha256(p.entry.feePreimage) }, amountMsat: p.entry.feeMsat, claimPk: w.claimPk, refundPk: refundKeyOf(p.who.key), expiration: p.fields.expiration };
      for (const [door, f] of noFee ? [['lock', p.fields]] : [['lock', p.fields], ['fee-lock', fee]]) { const r = await fetch(url(S[i], `/${door}?entry=${toHex(p.eid)}`), { method: 'POST', body: JSON.stringify(lockFieldsToJson(f)) }); await r.text(); said.push(r.status); }
      return said.join('/'); }));
    await wait(2500);                                              // the entries' own hand-on has run
    for (const i of naming) { const view = S[i].lockSets.viewOf; S[i].lockSets.viewOf = (r, c) => [...new Set([...view(r, c), firstTo ? toHex(winner.eid) : lid])].sort(); }
    const moves = async () => { const said = [];   // what the seats answer to a move now
      for (const d of w.nodes) { const r = await fetch(url(d, `/reveal?entry=${toHex(winner.eid)}`), { method: 'POST', body: JSON.stringify(winner.body) }); await r.text();
        const shown = await (await fetch(url(d, `/reveals?round=${rid}`))).json(); said.push([r.status, shown.reveals.length]); }
      return said; };
    holdClock();                                                   // however slow the machine: the locks are handed in on their side of the close, and the moves asked before the set can be certified (kanban #7793)
    skipTo(late ? closeMs + 5 : closeMs - 2000);
    const handed = (await Promise.all([hand(loser, handedTo), hand(winner, firstTo || [])])).flat();
    const beforeClose = testNow() < closeMs;
    if (!late) skipTo(closeMs + 20);
    const early = await moves();
    releaseClock();
    let ls; await until(async () => { ls = await Promise.all(w.nodes.map(async (d) => (await fetch(url(d, `/lock-set?round=${rid}`))).json())); return ls.every((s) => s.certificate); }, 9000);
    const certified = six.map((d) => { const c = d.lockSets.certified(w.rid); return c ? c.entries.map(String).includes(lid) && c.entries.length : null; });
    skipTo(closeMs + 5100);
    const revealed = [];
    for (const p of [winner, loser]) revealed.push(await Promise.all(w.nodes.map(async (d) => { const r = await fetch(url(d, `/reveal?entry=${toHex(p.eid)}`), { method: 'POST', body: JSON.stringify(p.body) }); await r.text(); return r.status; })));
    const odd = w.nodes[6]; if (noFee) odd.round.feeLock = () => ({ fields: '{"claimPk":1}', verifiedMs: 0 });
    if (!noFee) await last.close();                                            // one seat goes down after the moves
    await before({ S, w, port, winner });
    skipTo(endMs + 100);
    for (const d of six) say(d.port, `close ${rid}`).catch(() => {});
    const own = (d, p) => d.round.results(w.rid, p.eid).map((r) => decodePlayerResult(splitSignedResult(r.bytes).body)).filter((x) => toHex(x.nodePubkey) === toHex(d.round.pubkey)).map((x) => `${x.outcome} ${x.score}`)[0] || null;
    const fin = (p) => six.map((d) => { try { return resultFinality(d.round, w.rid, p.eid).state; } catch (e) { return e.message; } });
    await until(() => six.every((d) => own(d, winner) && own(d, loser) && d.round.results(w.rid, winner.eid).length >= w.needed && d.round.results(w.rid, loser.eid).length >= w.needed), 20000);
    const signed = { winner: six.map((d) => own(d, winner)), loser: six.map((d) => own(d, loser)) };
    // both runs published at every seat before the clock passes the deadline of the postings: 1.5 s were too short on a busy runner (kanban #7793)
    await until(() => six.every((d) => [winner, loser].every((p) => d.round.postings(w.rid, p.eid).length >= w.needed)), 20000);
    skipTo(Math.max(Number(win.finalAfterMs), endMs + 605000) + 300);   // no auditor sits in this round: the 600 s window, FINAL from end + 605 s
    await until(() => [...fin(winner), ...fin(loser)].every((s) => s === 'FINAL'), 12000);
    const final = { winner: fin(winner), loser: fin(loser) };
    // up to 28 s, the clock moved on so a silent seat's turn to combine passes to the next (not with noFee: that case asserts nothing about the settlement)
    let states = [];
    const read = async () => { states = await Promise.all(six.map(async (d) => { const s = await standing(d, w); return { state: s.state, why: String(s.why || '').slice(0, 170) }; })); return states.some((s) => s.state === 'ACCEPTED'); };
    for (const stop = Date.now() + 28000; !noFee && Date.now() < stop && !(await read()); ) { await wait(2000); skipTo(testNow() + 30000); }
    const asked = states.some((s) => s.state === 'ACCEPTED') ? null : await six[0].settlements.settle(w.rid).then((g) => ({ ok: g.ok, state: g.state, why: String(g.why || '').slice(0, 700) }), (e) => ({ threw: e.message }));
    const plans = await Promise.all(six.map(async (d) => { try { const r = d.settlements.entriesOnRecord(w.rid, w.c); return r.ok ? r.entries.length : r.why; } catch (e) { return e.message; } }));
    const facts = { handed, beforeClose, early, certified, revealed, locksHeld: six.map((d) => !!d.round.stakeSeen(loser.eid)), firstHeld: six.map((d) => !!d.round.stakeSeen(winner.eid)), signed, final, entriesInSettlement: plans, states, asked, odd: six.indexOf(odd) };
    return facts;
  } finally { releaseClock(); globalThis.fetch = realFetch; try { await w.close(); } catch { /* the last seat is closed already */ } }
}
const noMoveYet = (f) => assert.ok(f.early.every(([status, shown]) => status === 409 && shown === 0), `no seat takes or shows a move before it holds the certified set: ${JSON.stringify(f.early)}`);

// the winner's locks are at four seats, a fifth names the entry and goes down; the two that lack them keep the stake as a refused round's (kanban #4229)
const keptAsRefused = async ({ S, w, port, winner }) => { const contractId = await port.contractId(winner.fields);
  for (const i of [4, 5]) S[i].round.putRefusedLock({ lockId: new Uint8Array(randomBytes(32)), handoutId: winner.entry.vssSharesRef, roundId: w.rid, outpoint: winner.outpoint, fields: lockFieldsToJson(winner.fields), contractId }); };
// ...or at their first look one seat hands another lock and the other holders are not reached
const wrongAtFirst = async ({ S, winner }) => { const left = new Map(S.slice(0, 4).map((d) => [String(d.port), 2]));
  globalThis.fetch = async (u, o) => { const at = new URL(String(u && u.url ? u.url : u)), n = left.get(at.port);
    if (!(n > 0) || at.pathname !== '/order-locks' || at.searchParams.get('entry') !== toHex(winner.eid)) return realFetch(u, o);
    left.set(at.port, n - 1);
    if (at.port !== String(S[0].port)) throw new Error('not reached');
    const said = await (await realFetch(u, o)).json(); said.stake.amountMsat = String(BigInt(said.stake.amountMsat) - 1n);
    return new Response(JSON.stringify(said), { headers: { 'content-type': 'application/json' } }); }; };
const FIVE = [0, 1, 2, 3, 6], ALL = [0, 1, 2, 3, 4, 5, 6], FOUR = { firstTo: [0, 1, 2, 3], naming: [6] };
for (const [name, handedTo, more] of [['two seats missed one player\'s locks', FIVE, {}], ['three seats each missed one player\'s locks', FIVE, { firstTo: [0, 1, 2, 4, 5, 6] }],
  ['two seats missed the winner\'s locks and keep the stake as refused', ALL, { ...FOUR, before: keptAsRefused }], ['two seats missed the winner\'s locks and are handed a wrong one first', ALL, { ...FOUR, before: wrongAtFirst }]])
  test(`${name}: the set is certified, they take the locks after the close, and the round is paid`, { timeout: 100000 }, async () => {
    const f = await story(handedTo, more);
    assert.ok(f.beforeClose && f.handed.every((s) => s === '201/201'), `setup: before the close ${f.beforeClose}, handed ${JSON.stringify(f.handed)}`);
    noMoveYet(f);
    assert.deepEqual(f.certified, [2, 2, 2, 2, 2, 2], 'every seat certified both entries');
    assert.deepEqual(f.signed, { winner: Array(6).fill('DELIVERED 2'), loser: Array(6).fill('FAILED 0') });
    assert.deepEqual([f.locksHeld, f.firstHeld], [Array(6).fill(true), Array(6).fill(true)], 'every seat holds the locks of the entries that played');
    assert.deepEqual(f.entriesInSettlement, Array(6).fill(2), 'every seat builds the same settlement');
    assert.ok(f.states.some((s) => s.state === 'ACCEPTED'), `settled: ${JSON.stringify(f.states)} ${JSON.stringify(f.asked)}`);
  });

test('no fee lock owed: one peer that hands one anyway keeps no seat from signing', { timeout: 100000 }, async () => {
  const f = await story([0, 1, 2, 3, 4, 5, 6], { noFee: true });
  assert.ok(f.beforeClose && f.handed.every((s) => s === '201'), `setup: before the close ${f.beforeClose}, handed ${JSON.stringify(f.handed)}`);
  const others = (list) => list.filter((_, i) => i !== f.odd);
  assert.ok(others(f.certified).every((n) => n === 2), JSON.stringify(f.certified));
  assert.ok(others(f.signed.winner).every((s) => s === 'DELIVERED 2') && others(f.signed.loser).every((s) => s === 'FAILED 0'), JSON.stringify(f.signed));
});

test('locks handed over only after the close count nowhere, also when two views name the entry', { timeout: 100000 }, async () => {
  const f = await story([0, 1, 2, 3, 4, 5, 6], { late: true, naming: [5, 6] });
  assert.ok(!f.beforeClose && f.handed.every((s) => !s.startsWith('201')), `no door takes them: before the close ${f.beforeClose}, handed ${JSON.stringify(f.handed)}`);
  noMoveYet(f);
  assert.ok(f.certified.every((n) => n !== 2 && !n), `the entry is in no certified set: ${JSON.stringify(f.certified)}`);
  assert.deepEqual(f.locksHeld, Array(6).fill(false), 'no seat takes the locks from a peer later');
  assert.ok(f.signed.loser.every((s) => /^VOID/.test(String(s))), `it is not played: ${JSON.stringify(f.signed)}`);
  assert.ok(f.entriesInSettlement.every((n) => n === 1), `only the first player's stake is in the settlement: ${JSON.stringify(f.entriesInSettlement)}`);
});
