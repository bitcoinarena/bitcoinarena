// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 n90-race-gossip-1: THE LOCK-SET VIEW IS MADE WHILE AN IN-TIME LOCK IS STILL AT THE FEDERATION.
//
// POST /lock and POST /fee-lock read the door's time before any await (kanban #1805) and keep it as the lock's verified_ms when the
// federation answers by the close + H2H_DOOR_TIME_KEPT_MS (kanban #1822, #1846): the door answers 201 and the stake is SEEN before the
// close. But the lock-set timer (every 100 ms from the close) makes this seat's own view at the first step after the close, from the
// stakes seen at that instant, and keeps it once (lock_set_views, INSERT OR IGNORE, kanban #3572). A lock handed before the close whose
// federation answer lands a few hundred ms after it is seen-before-close at every seat, yet in no seat's view: the certified set leaves
// the entry out, it is never played, and the player was told "stake lock verified".
//
// SAFE: an entry whose stake every seat holds as seen before the close (its door answered 201, no door time dropped) is in the
// certified lock set - or the door does not answer 201 for it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { lockRound, lockAndPlay } from './lock-round-fixture.js';
import { b32, wait } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { RPS, RPS_CORE_HASH, RPS_CONFIG_HASH, RPS_GAME_ID } from './plugins/rps/index.js';
import { msForTicks } from '../../arena-protocol/src/tick.js';
import { toHex, sha256 } from '../../arena-protocol/src/hash.js';
import { LOCK_SET_VERSION } from '../../arena-protocol/src/constants.js';
import { lockFieldsToJson } from '../../arena-protocol/src/stake-lock.js';

const START_DEADLINE = 300, BLOCK_TICKS = 600;
const SPAN_MS = Number(msForTicks(2 * START_DEADLINE + BLOCK_TICKS).ms);
const ROUND = { gameId: RPS_GAME_ID, simCoreHash: RPS_CORE_HASH, configHash: RPS_CONFIG_HASH, blockTicks: BLOCK_TICKS, startDeadlineTicks: START_DEADLINE, protocolVersion: LOCK_SET_VERSION };
const ROCK = 0, SCISSORS = 2;
let k = 0x60;
const player = () => ({ name: `p${k}`, key: b32(k++), worldSecret: new Uint8Array(32), ticks: 0, words: () => [0, 0, 0, 0, 0] });
const salt = () => new Uint8Array(randomBytes(32));
const url = (d, path) => `http://127.0.0.1:${d.port}${path}`;
const lockSetAt = async (d, w) => (await fetch(url(d, `/lock-set?round=${toHex(w.rid)}`))).json();

test('n90-race-gossip-1: a stake lock handed before the close and answered by the federation 600 ms after it is seen before the close at every seat of a 5-of-7, and its entry is in the certified lock set', async () => {
  const w = await lockRound({ n: 7, serveOpts: { plugins: [NEXTBLOCK, RPS], closeAtEnd: { everyMs: 250 } }, round: ROUND, minScore: 2, endMs: testNow() + SPAN_MS + 40000 });
  try {
    skipTo(Number(w.c.committeeTimeMs) + 20);
    // the first player: entry and locks well before the close
    const a = await lockAndPlay(w, player(), { hidden: { move: ROCK, salt: salt() }, noMarks: true });
    // the second player: handout and entry posted before the close, its locks not handed yet (the page posts the entry, then the locks)
    const b = await lockAndPlay(w, player(), { hidden: { move: SCISSORS, salt: salt() }, noMarks: true, only: [], lockFirst: false });
    const close = Number(w.c.entryCloseMs);
    // THE FEDERATION IS A LITTLE SLOW for b's locks (live: a lock takes 0.2-2.7 s): its status answer comes 900 ms after it is asked
    const slowOps = new Set([`${toHex(b.outpoint.txid)}:${b.outpoint.outIdx}`, `${toHex(b.feeOutpoint.txid)}:${b.feeOutpoint.outIdx}`]);
    const status = w.port.status.bind(w.port);
    w.port.status = async (op) => { const got = await status(op); if (slowOps.has(`${toHex(op.txid)}:${op.outIdx}`)) await wait(900); return got; };
    // 300 ms before the close the player hands both locks to both seats
    skipTo(close - 300);
    const feeFields = { paymentImage: { kind: 'hash', bytes: sha256(b.entry.feePreimage) }, amountMsat: b.entry.feeMsat, claimPk: b.fields.claimPk,
      refundPk: b.fields.refundPk, expiration: b.fields.expiration };
    const post = async (d, door, f) => { const s = await fetch(url(d, `/${door}?entry=${toHex(b.eid)}`), { method: 'POST', body: JSON.stringify(lockFieldsToJson(f)) });
      return { status: s.status, why: (await s.text()).slice(0, 160), at: testNow() - close }; };
    const handed = await Promise.all(w.nodes.map(async (d) => {
      const [stake, fee] = await Promise.all([post(d, 'lock', b.fields), post(d, 'fee-lock', feeFields)]);
      return { stake, fee };
    }));
    const seen = w.nodes.map((d) => { const s = d.round.stakeSeen(b.eid); return s ? Number(s.seenMs) - close : null; });
    const lockRows = w.nodes.map((d) => { const l = d.round.stakeLock(b.eid); return l ? Number(l.verifiedMs ?? l.verified_ms) - close : null; });
    // the certificate forms inside the window
    const until = Date.now() + 6000;
    let sets;
    for (;;) {
      sets = await Promise.all(w.nodes.map((d) => lockSetAt(d, w)));
      if (sets.every((s) => s.certificate) || Date.now() > until) break;
      await wait(50);
    }
    const views = sets.map((s, i) => { const v = (s.views || []).find((x) => x.key === toHex(w.nodes[i].round.pubkey)); return v ? { atMs: v.atMs - close, n: v.entries.length, namesB: v.entries.includes(toHex(b.eid)) } : null; });
    console.log('  FACTS (n90-race-gossip-1):', JSON.stringify({ handed, seenMsAfterClose: seen, lockVerifiedAfterClose: lockRows, views,
      certified: sets.map((s) => ({ at: s.certifiedAtMs && s.certifiedAtMs - close, entries: s.entries })), a: toHex(a.eid).slice(0, 16), b: toHex(b.eid).slice(0, 16) }));
    // the precondition: the door took the lock in time (201, its door time kept) and the stake counts as seen before the close everywhere
    for (const h of handed) { assert.equal(h.stake.status, 201, `the stake lock door did not take the lock: ${JSON.stringify(h)}`); assert.equal(h.fee.status, 201, `the fee lock door did not take the lock: ${JSON.stringify(h)}`); }
    for (const s of seen) assert.ok(s !== null && s < 0, `the stake is not seen before the close at a seat: ${JSON.stringify(seen)}`);
    for (const s of sets) assert.ok(s.certificate, 'no certificate formed');
    // THE SAFE BEHAVIOUR: an entry seen before the close at every seat is in the certified lock set
    for (const s of sets) assert.ok(s.entries.includes(toHex(b.eid)), `the in-time locked entry is not in the certified lock set (views: ${JSON.stringify(views)})`);
  } finally { await w.close(); }
});
