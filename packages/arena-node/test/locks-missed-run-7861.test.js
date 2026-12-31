// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #7861: a seat that was away while an entry's stake was paid, back in time, gets the locks from the other seats, takes the run sent
// again and signs the same result as they do. locks-missed-7861.test.js holds the locks; here the run is sent and the signed results compared.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519.js';
import { lockRound, lockAndPlay, closeRound, untilSettled, proposerOf, standing } from './lock-round-fixture.js';
import { b32, say, playFor, warmPlay, loaded, bedFrom, WINNER, LOSER, GENESIS_HASH } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { ENTRY_CLOSE_GRACE_MS } from '../src/round.js';
import { signedBatchOf, batchId } from '../../arena-protocol/src/batch.js';
import { encodeCheckpoint, checkpointId, joinSigned, NO_PREVIOUS } from '../../arena-protocol/src/checkpoint.js';
import { SIGNED_RECEIPT_BYTES } from '../../arena-protocol/src/receipt.js';
import { decodePlayerResult, splitSignedResult } from '../../arena-protocol/src/result.js';
import { msForTicks } from '../../arena-protocol/src/tick.js';
import { seedWordForEntry } from '../../arena-protocol/src/seed.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { init, step } from '../../nextblock/src/sim.js';
import { hash as stateHash } from '../../nextblock/src/state.js';

const pause = (ms) => new Promise((go) => setTimeout(go, ms));
const until = async (ok, ms) => { const stop = Date.now() + ms; while (Date.now() < stop && !ok()) await pause(100); return ok(); };
const pathOf = (url) => new URL(String(url && url.url ? url.url : url));
const LOCK_DOORS = ['/lock', '/fee-lock', '/order-locks'];
const RUN = 2700;   // the winner's ticks, 90 s of the round: a mark sent 60 s after the start is in mid-run, its first marks long due

// seven seats of a replayed game's paid round; seat 6 holds the entry, and no lock door of its own answers while the locks are handed on
async function missed(round) {
  const w = await lockRound({ n: 7, leadMs: 600000, round: { ...round, donationSetId: donationSetId(TEST_DONATION_SET_KEYS_REGTEST.recipients) }, serveOpts: { entryCloseGraceMs: ENTRY_CLOSE_GRACE_MS, doorSweepMs: 250, winningsEveryMs: 500, donationSets: [TEST_DONATION_SET_KEYS_REGTEST] } });
  const real = globalThis.fetch, port = String(w.nodes[6].port);
  const net = { down: true, noPull: false, refused: 0 };
  globalThis.fetch = (url, ...a) => {
    const u = pathOf(url);
    if (net.down && u.port === port && LOCK_DOORS.includes(u.pathname)) { net.refused++; return Promise.reject(new Error('away')); }
    // the counter case: only the seat that lacks a lock asks GET /order-locks, so with these unanswered its pull brings nothing
    if (net.noPull && u.pathname === '/order-locks') return Promise.reject(new Error('no pull'));
    return real(url, ...a);
  };
  const close = async () => { globalThis.fetch = real; await w.close(); };
  try {
    skipTo(Number(w.c.committeeTimeMs) + 20);
    const P = { ...WINNER, ticks: RUN };
    // the winner first, sent below on the round's clock; then a loser, whose run seats 0-5 take with its entry: its stake is what is paid
    const a = await lockAndPlay(w, P, { only: [0, 1, 2, 3, 4, 5], noMarks: true, address: true });
    const loser = await lockAndPlay(w, LOSER, { only: [0, 1, 2, 3, 4, 5], address: true });
    // the hand-on ran and gave up: its asks stand still for 6 s
    for (let was = -1; net.refused === 0 || was !== net.refused;) { was = net.refused; await pause(6000); }
    assert.equal(!!w.nodes[6].round.stakeSeen(a.eid), false, 'the seat that was away missed the locks');
    await warmPlay(P, w.randomness);
    return { w, a, loser, P, net, close };
  } catch (e) { await close(); throw e; }
}

// the run of entry `a` in batches, a signed mark after each: tick 60, then every 600 ticks, then the end
function partsOf(w, a, P) {
  const play = playFor(P, w.randomness), sign = (id) => ed25519.sign(id, a.session);
  const ends = [60];
  while (ends.at(-1) + 600 < P.ticks) ends.push(ends.at(-1) + 600);
  ends.push(P.ticks);
  const st = loaded(init(seedWordForEntry(a.entry, w.randomness)));
  let from = 0, before = GENESIS_HASH, previous = NO_PREVIOUS;
  return ends.map((to) => {
    const batch = { roundId: w.rid, entryId: a.eid, previousHash: before, firstTick: from,
      ticks: Array.from({ length: to - from }, (_, t) => play.words(from + t)), liquidations: [], loads: from === 0 ? bedFrom(0) : [] };
    for (let t = from; t < to; t++) step(st, ...play.words(t));
    const mark = { roundId: w.rid, entryId: a.eid, tick: to, stateHash: Uint8Array.from(stateHash(st).match(/../g).map((x) => parseInt(x, 16))),
      inputChainHash: batchId(batch), previousHash: previous, sessionPubkey: ed25519.getPublicKey(a.session) };
    from = to; before = batchId(batch); previous = checkpointId(mark);
    return { to, batch: signedBatchOf(batch, sign), mark: joinSigned(encodeCheckpoint(mark), sign(checkpointId(mark))) };
  });
}
const said = (x) => (x instanceof Uint8Array ? (x.length === SIGNED_RECEIPT_BYTES ? 'receipt' : `${x.length} bytes`) : String(x).slice(0, 110));

// seats 0-5 get every part when its last tick is due on the round's clock; seat 6 is back `backAtMs` after the start (null: after the last mark,
// before the close), is then sent everything from the first and goes on live. Returns what every seat signed itself.
async function play(m, backAtMs, label) {
  const { w, a, P, net } = m, d6 = w.nodes[6], start = Number(w.c.startTimeMs);
  const parts = partsOf(w, a, P), dueMs = (t) => Number(msForTicks(BigInt(t)).ms);
  const answers = [];                          // seat 6's, as "tick:batch/mark"
  const send6 = async (p) => answers.push(`${p.to}:${said(await say(d6.port, p.batch))}/${said(await say(d6.port, p.mark))}`);
  let back = false, sent = 0;
  const comeBack = async () => {
    net.down = false;
    await d6.pullRoundLocks(w.rid);
    back = true;
    answers.push(`back@${testNow() - start}ms stakeSeen=${!!d6.round.stakeSeen(a.eid)}`);
    for (const p of parts.slice(0, sent)) await send6(p);
    const late = [];
    for (const x of m.loser.late) late.push(said(await say(d6.port, x)));
    answers.push(`loser:${late.join('/')}`);
  };
  for (const p of parts) {
    if (!back && backAtMs !== null && backAtMs < dueMs(p.to)) { skipTo(start + backAtMs); await comeBack(); }
    skipTo(start + dueMs(p.to));
    for (const d of w.nodes.slice(0, 6)) {
      const batch = said(await say(d.port, p.batch)), mark = said(await say(d.port, p.mark));
      assert.equal(mark, 'receipt', `seat ${w.nodes.indexOf(d)} refused the mark at tick ${p.to}: ${batch} / ${mark}`);
    }
    sent++;
    await send6(p);
    // the proof that seat 6 was really asked while it was away
    if (!back && sent === 1) assert.match(answers[0], /^60:error .*stake/i, 'seat 6 takes no run while it lacks the lock');
  }
  if (!back) await comeBack();
  const t0 = Date.now(), took = [];
  const lap = (name) => took.push(`${name}+${Math.round((Date.now() - t0) / 1000)}s`);
  skipTo(Math.max(start + dueMs(P.ticks), Number(w.c.entryCloseMs) + Number(ENTRY_CLOSE_GRACE_MS), Number(w.endMs)) + 1000);
  await closeRound(w);
  lap('closed');
  const own = (d) => d.round.results(w.rid, a.eid).find((r) => toHex(r.nodePubkey) === toHex(d.round.pubkey));
  await until(() => w.nodes.slice(0, 6).every(own), 20000);
  await until(() => own(d6), 3000);
  const signedOf = (eid) => w.nodes.map((d) => {
    const r = d.round.results(w.rid, eid).find((x) => toHex(x.nodePubkey) === toHex(d.round.pubkey));
    if (!r) return d.round.entryVoid(eid) ? 'VOID' : 'none';
    const x = decodePlayerResult(splitSignedResult(r.bytes).body);
    return `${x.outcome} ${x.score} ${toHex(x.transcriptHash).slice(0, 16)}`;
  });
  const signed = signedOf(a.eid), lost = signedOf(m.loser.eid);
  console.log(`  MEASURED #7861 ${label} loser:`, JSON.stringify(lost));
  lap('signed');
  await untilSettled(w, 40000);
  const settled = await standing(proposerOf(w), w);
  lap('settled');
  console.log(`  MEASURED #7861 ${label} after the run:`, took.join(' '));
  console.log(`  MEASURED #7861 ${label}:`, JSON.stringify({ seat6: signed[6], others: [...new Set(signed.slice(0, 6))], void6: d6.round.entryVoid(a.eid)?.evidenceKind ?? null, settled: `${settled.state} ${String(settled.why ?? '').slice(0, 200)}`, paid: w.port.settlements.length }));
  console.log(`  MEASURED #7861 ${label} answers of seat 6:`, JSON.stringify(answers));
  return { signed, settled };
}

async function caseOf(round, backAtMs, label, { noPull = false } = {}) {
  const m = await missed(round);
  try {
    m.net.noPull = noPull;
    return await play(m, backAtMs, label);
  } finally { await m.close(); }
}
// the six that were there sign one delivered run
const sixAgree = (signed) => {
  assert.equal(new Set(signed.slice(0, 6)).size, 1, `seats 0-5 differ: ${JSON.stringify(signed)}`);
  assert.match(signed[0], /^DELIVERED /i, 'the player delivered');
};

test('#7861 protocol 39: a seat back 19 s into the run signs the same result as the six that were there, and the player is paid', async () => {
  const { signed, settled } = await caseOf({ protocolVersion: 39 }, 19000, 'A2 p39');
  sixAgree(signed);
  assert.equal(signed[6], signed[0]);
  assert.equal(settled.state, 'ACCEPTED', settled.why);
});
