// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #7865: a seat that was away when an entry was handed on fetches it while entry is open (missed-entries.js), takes the run and signs.
// The round the two end-to-end files play (entry-missed-7865.test.js, entry-missed-late-7865.test.js).
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519.js';
import { lockRound, lockAndPlay, closeRound, untilSettled, proposerOf, standing } from './lock-round-fixture.js';
import { lockPort } from './lock-fixture.js';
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
const RUN = 2700;   // the winner's ticks, 90 s of the round: a mark sent 60 s after the start is in mid-run, its first marks long due

// seven seats of a replayed game's paid round; seat 6 holds the entry, and no lock door of its own answers while the locks are handed on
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
export async function run({ away, pv = 39, backAtMs = null }) {
  const port = lockPort(); port.moduleVersion = async () => ({ major: 1, minor: 100 });
  const w = await lockRound({ n: 7, leadMs: 600000, port, round: { protocolVersion: pv, committeeTimeMs: -89500n /* 90 s before the template's: three seats come back well before the close */, donationSetId: donationSetId(TEST_DONATION_SET_KEYS_REGTEST.recipients) }, serveOpts: { entryCloseGraceMs: ENTRY_CLOSE_GRACE_MS, doorSweepMs: 250, winningsEveryMs: 500, donationSets: [TEST_DONATION_SET_KEYS_REGTEST] } });
  const real = globalThis.fetch, all = [...w.nodes], here = all.slice(0, 7 - away), gone = all.slice(7 - away), ports = new Set(gone.map((d) => String(d.port)));
  let down = false, refused = 0; const log = [];
  globalThis.fetch = (url, ...a) => { const u = pathOf(url); if (down && ports.has(u.port)) { refused++; return Promise.reject(new Error('away')); } return real(url, ...a); };
  try {
    skipTo(Number(w.c.committeeTimeMs) + 20);
    const P = { ...WINNER, ticks: RUN };
    const loser = await lockAndPlay(w, LOSER, { address: true });
    assert.ok(await until(() => all.every((d) => d.round.entry(loser.eid) && d.round.stakeSeen(loser.eid)), 15000), 'every seat holds the first entry');
    down = away > 0; w.nodes = here;
    const a = await lockAndPlay(w, P, { only: here.map((_, i) => i), noMarks: true, address: true });
    w.nodes = all;
    if (away) for (let was = -1; refused === 0 || was !== refused;) { was = refused; await pause(6000); }
    await warmPlay(P, w.randomness);
    const start = Number(w.c.startTimeMs), dueMs = (t) => Number(msForTicks(BigInt(t)).ms), parts = partsOf(w, a, P), h = toHex(a.eid);
    const back = async (sent) => {
      down = false;
      for (const d of gone) {
        const askedMs = testNow();
        await d.pullOpenLocks();   // the seat's own look, as its timer makes it
        backs.push({ askedMs, doneMs: testNow(), entry: !!d.round.entry(a.eid) });
        log.push(`back@${testNow() - start} entry=${!!d.round.entry(a.eid)} stake=${!!d.round.stakeSeen(a.eid)}`);
        for (const p of sent) log.push(`${p.to}:${said(await say(d.port, p.batch))}/${said(await say(d.port, p.mark))}`);
      }
    };
    let isBack = !away; const sent = [], backs = [];
    if (away && backAtMs === null) { await back([]); isBack = true; }
    for (const p of parts) {
      if (!isBack && backAtMs !== null && backAtMs < dueMs(p.to)) { skipTo(start + backAtMs); await back(sent); isBack = true; }
      skipTo(start + dueMs(p.to));
      for (const d of isBack ? all : here) { const b = said(await say(d.port, p.batch)), m = said(await say(d.port, p.mark)); if (m !== 'receipt') log.push(`seat${all.indexOf(d)} ${p.to}:${b}/${m}`); }
      sent.push(p);
    }
    if (!isBack) await back(sent);
    skipTo(Math.max(start + dueMs(P.ticks), Number(w.c.entryCloseMs) + Number(ENTRY_CLOSE_GRACE_MS), Number(w.endMs)) + 1000);
    await closeRound(w).catch((e) => log.push('close: ' + e.message.slice(0, 200)));
    const own = (d, eid) => d.round.results(w.rid, eid).find((r) => toHex(r.nodePubkey) === toHex(d.round.pubkey));
    const late = backAtMs !== null && start + backAtMs >= Number(w.c.entryCloseMs);   // the four that hold the entry are no threshold
    await until(() => here.every((d) => own(d, a.eid)), 20000); if (!late) await until(() => all.every((d) => own(d, a.eid)), 8000);
    const signed = (eid) => all.map((d) => { const r = own(d, eid); return r ? decodePlayerResult(splitSignedResult(r.bytes).body).outcome : d.round.entryVoid(eid) ? 'VOID' : d.round.entry(eid) ? 'held' : 'no entry'; });
    await untilSettled(w, late ? 5000 : 40000).catch((e) => log.push('settle: ' + e.message.slice(0, 200)));
    const s = []; for (const d of all) s.push(await standing(d, w).then((x) => x.state).catch((e) => 'threw'));
    const p = await standing(proposerOf(w), w).catch((e) => ({ state: 'threw', why: e.message }));
    const got = gone.map((d) => !!d.round.entry(a.eid));
    console.log('  MEASURED #7865', JSON.stringify({ away, backAtMs, winner: signed(a.eid), standing: s, settlements: w.port.settlements.length, got, log: [...new Set(log)].slice(0, 8) }));
    return { backs, closeMs: Number(w.c.entryCloseMs), signed: signed(a.eid), states: s, proposer: p.state, got, settlements: w.port.settlements.length };
  } finally { globalThis.fetch = real; w.nodes = all; await w.close(); }
}

// every returned seat asked before the close itself (not the door's grace) and held the entry before it
export const inTime = (r, away) => {
  assert.equal(r.backs.length, away);
  for (const b of r.backs) assert.ok(b.askedMs < r.closeMs && b.doneMs < r.closeMs && b.entry, `asked ${b.askedMs - r.closeMs} ms, done ${b.doneMs - r.closeMs} ms from the close, entry held: ${b.entry}`);
};
export const paid = (r) => {
  assert.deepEqual(r.signed, Array(7).fill('DELIVERED'), 'every seat signs the winner');
  assert.equal(r.proposer, 'ACCEPTED');
  assert.equal(r.settlements, 1, 'one settlement');
};
