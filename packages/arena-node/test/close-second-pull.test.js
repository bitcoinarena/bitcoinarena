// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// A CLOSE THAT IS STILL ASKING ITS PEERS WHILE A SECOND PULL FOR THE SAME ENTRY STORES WHAT IT FOUND (kanban #8051): the close writes the ending
// once, so it has to write what it would have written alone. One seat of seven, its peers answered here: four hold the player's two first marks
// and the times they came, one holds nothing, one is down. The second pull runs start to end at the point each case names.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { Verifier } from '../src/verify.js';
import { resultFinality, holdsRun } from '../src/finality.js';
import { b32, opts } from './window-fixture.js';
import { testNow } from './test-clock.js';
import { decodeCheckpoint, checkpointId, splitSigned } from '../../arena-protocol/src/checkpoint.js';
import { encodeCheckpointReceipt, receiptId, joinSignedReceipt } from '../../arena-protocol/src/receipt.js';
import { roundEndMs } from '../../arena-protocol/src/first-mark.js';
import { COUNTER_GAME } from './cores/counter.js';
import { enteredRound } from './entered-round-fixture.js';

const HOLDERS = [1, 2, 3, 4], DOWN = 6;

/**
 * `pull`: how the second pull runs. 'at the ask': start to end while the close waits for its own first answer about the pair; 'after the ask': the
 * close got no answer about the pair, the pull runs start to end at its next asks; 'outlasts': the close gets no answer about the pair, and the
 * pull, open all along, gets its answers when nobody has anything left to ask; 'unanswered': as before, and it gets none until its own time limit.
 * `door`: how the seat comes to decide. 'unreached': a peer is down; 'refused': all answer and this seat refused the first mark in time;
 * 'short': enough peers say they decided without a quorum; 'evidence': the peers' evidence is read for the ending at the re-run window's end.
 * `by`: which door's pull the second one is. `lateThird`: a late start is recorded here and a third first mark came too late, so the seat holds a
 * pair that does not count.
 */
async function closeWith({ pull = null, marksCame = 'in time', door = 'unreached', by = 'pullFirstMarkProof', lateThird = false }) {
  const clock = { ms: testNow() };
  const round = new Round(openStore(':memory:'), () => clock.ms, { plugins: [COUNTER_GAME] });
  const { rid, eid, signed, pair, times, decidedFrom, cameAt } = enteredRound(round, clock, marksCame);
  if (door === 'refused') { clock.ms = cameAt; assert.equal(round.putRefusedFirstMark({ bytes: signed[0], why: 'refused here' }), true); }
  if (lateThird) {
    clock.ms = cameAt;
    round.noteEvidenceBlock(rid, eid, signed[0]);
    round.putStartForfeit({ entryId: eid, roundId: rid, markTick: 0, lastTick: 0, mark: signed[0], why: 'late start' });
  }

  const verifier = new Verifier(round, { plugins: [COUNTER_GAME], randomnessFor: opts.randomnessFor, peers: [1, 2, 3, 4, 5, 6].map((i) => `http://seat-${i}.test`),
    pool: { submit: async () => ({ ok: false, why: 'no ticks' }) } });
  const openAll = pull === 'outlasts' || pull === 'unanswered';
  let second = null, secondOver = false, asks = 0, pairAsks = 0;
  const start2 = () => { second = Promise.resolve().then(() => verifier[by](rid, eid)).finally(() => { secondOver = true; }); return second; };
  const nobodyAsks = async () => { for (let was = -1; was !== asks;) { was = asks; for (let i = 0; i < 50; i++) await new Promise((ok) => { setImmediate(ok); }); } };
  const net = globalThis.fetch;
  globalThis.fetch = async (url, { signal } = {}) => {
    const { hostname, pathname } = new URL(url), seat = Number(hostname.match(/\d+/)[0]);
    asks++;
    if (seat === DOWN && door === 'unreached') throw new Error('no answer');
    if (pathname === '/equivocation') {
      const ofPull = openAll ? pairAsks++ < 5 + (door === 'unreached' ? 0 : 1) : !!second;
      if (pull === 'at the ask' && !second) await start2();
      if (openAll && ofPull) {
        if (pull === 'unanswered') return new Promise((_, no) => { signal.addEventListener('abort', () => no(signal.reason)); });
        await nobodyAsks();
      } else if (pull && pull !== 'at the ask' && !ofPull) throw new Error('no answer');
      return HOLDERS.includes(seat) ? new Response(pair) : new Response(null, { status: 404 });
    }
    if (pathname === '/results' && pull === 'after the ask' && !second) await start2();
    if (pathname === '/receipts') return new Response(new Uint8Array(0));
    if (HOLDERS.includes(seat) && pathname === '/evidence-blocks') return new Response(times);
    return new Response(null, { status: 404 });
  };
  try {
    clock.ms = decidedFrom + (door === 'evidence' ? 600000 : 0) + 2000;   // past the window that door decides after
    round.close(rid);
    if (lateThird) assert.equal(round.putFirstMarkPair({ a: signed[0], b: signed[2] }), true);
    if (openAll) start2();
    if (openAll) await new Promise((ok) => { setImmediate(ok); });
    const said = door === 'short' ? await verifier.shortPastWindow(rid, eid, { noQuorumPeers: [1, 2, 3].map((peer) => ({ peer })) })
      : door === 'evidence' ? await verifier.pullEvidence(rid, eid) : await verifier.retryClose(rid, eid);
    const openAtTheEnd = !!second && !secondOver;
    const secondFound = second ? await second : null;
    return { outcome: round.noQuorum(eid)?.outcome ?? null, holdsPair: round.provenTwoFirstMarks(rid, eid), secondFound, openAtTheEnd, why: said?.why,
      inTime: round.provenEquivocation(rid, eid, { chain: null, end: { untilMs: BigInt(decidedFrom) } }) };
  } finally { globalThis.fetch = net; }
}
const FORFEIT = { outcome: 'FORFEIT', holdsPair: true }, VOID = { outcome: 'VOID', holdsPair: true };
const short = ({ outcome, holdsPair }) => ({ outcome, holdsPair });

test('a close alone finds the pair and its times at the peers and writes FORFEIT', async () => {
  const r = await closeWith({});
  assert.deepEqual(short(r), FORFEIT, r.why);
});

test('a second pull that stores the pair while the close asks for it does not change the ending', async () => {
  const r = await closeWith({ pull: 'at the ask' });
  assert.equal(r.secondFound, true, 'the second pull did not run');
  assert.deepEqual(short(r), FORFEIT, r.why);
});

test('a second pull that stores the pair after the close asked in vain, before it writes, is read too', async () => {
  const r = await closeWith({ pull: 'after the ask' });
  assert.equal(r.secondFound, true, 'the second pull did not run');
  assert.deepEqual(short(r), FORFEIT, r.why);
});

for (const door of ['unreached', 'refused', 'short', 'evidence']) test(`a second pull still open when the seat has asked everything is waited for (${door})`, async () => {
  const r = await closeWith({ pull: 'outlasts', door });
  assert.equal(r.secondFound, true, 'the second pull did not run');
  assert.equal(r.openAtTheEnd, false, 'the seat went on while the pull was open');
  if (door !== 'evidence') assert.deepEqual(short(r), FORFEIT, r.why);
  else assert.equal(r.inTime, true, 'the pair the pull brought stands without the times it came');   // the watch writes that door's ending
});

test('the pull for the evidence at the re-run window\'s end is an open pull too: a close waits for it', async () => {
  const r = await closeWith({ pull: 'outlasts', by: 'pullEvidence' });
  assert.equal(r.openAtTheEnd, false, 'the ending was written while the pull was open');
  assert.deepEqual(short(r), FORFEIT, r.why);
});

test('the evidence at the re-run window\'s end holds the peers\' pair and its times beside a pair held too late', async () => {
  const r = await closeWith({ door: 'evidence', lateThird: true });
  assert.equal(r.inTime, true, 'the pair at the peers does not count here');
});

test('a pair held here that came too late does not keep the seat from asking for the times of the pair its peers hold', async () => {
  const r = await closeWith({ door: 'answered', lateThird: true });
  assert.deepEqual(short(r), FORFEIT, r.why);
});

test('a second pull that no peer answers holds the ending up to its own time limit and no longer', async () => {
  const r = await closeWith({ pull: 'unanswered' });
  assert.equal(r.secondFound, false, 'the second pull was answered');
  assert.equal(r.openAtTheEnd, false, 'the ending was written while the pull was open');
  assert.deepEqual(short(r), { outcome: 'VOID', holdsPair: false }, r.why);
});

test('two first marks that every peer recorded after the window still do not count, with a second pull and without', async () => {
  for (const pull of [null, 'at the ask', 'after the ask', 'outlasts']) {
    const r = await closeWith({ pull, marksCame: 'late' });
    assert.deepEqual(short(r), VOID, `${pull}: ${r.why}`);
  }
});

/**
 * AT THE RE-RUN WINDOW'S END an entry with a run and no quorum is read, the peers' evidence is asked for, and it is read again (server.js
 * noQuorumStep). This seat holds one of the two marks with one receipt. `before`: it had the pair and its times already, as the peers had.
 */
async function rerunEnding({ before, marksCame = 'in time' }) {
  const clock = { ms: testNow() };
  const round = new Round(openStore(':memory:'), () => clock.ms, { plugins: [COUNTER_GAME] });
  const { c, rid, eid, signed, start, times, pair } = enteredRound(round, clock, marksCame);
  clock.ms = Number(start) + 50;
  round.checkpoint(signed[0]);
  const r = { checkpointId: checkpointId(decodeCheckpoint(splitSigned(signed[0]).body)), nodePubkey: schnorr.getPublicKey(b32(0x41)), receivedAtMs: BigInt(clock.ms) };
  round.takeReceipt(joinSignedReceipt(encodeCheckpointReceipt(r), schnorr.sign(receiptId(r), b32(0x41))));
  if (before) { clock.ms = Number(start) + 100; assert.equal(round.putFirstMarkPair({ a: signed[0], b: signed[1] }), true); }
  const verifier = new Verifier(round, { plugins: [COUNTER_GAME], randomnessFor: opts.randomnessFor, peers: [1, 2, 3, 4].map((i) => `http://seat-${i}.test`), pool: {} });
  const net = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const { pathname } = new URL(url);
    return pathname === '/equivocation' ? new Response(pair) : pathname === '/evidence-blocks' ? new Response(times) : new Response(null, { status: 404 });
  };
  try {
    clock.ms = Number(roundEndMs(c)) + 1207000;
    const first = resultFinality(round, rid, eid);
    await verifier.pullEvidence(rid, eid);
    const now = resultFinality(round, rid, eid);
    return { hasRun: holdsRun(round, rid, eid), first: first.state, holdsPair: round.provenTwoFirstMarks(rid, eid), now: now.state, noQuorum: now.noQuorum === true, why: now.why };
  } finally { globalThis.fetch = net; }
}

test('at the re-run window\'s end a seat that learns the pair only from its peers ends the entry as one that had it in time', async () => {
  const had = await rerunEnding({ before: true }), learns = await rerunEnding({ before: false });
  assert.deepEqual([had.hasRun, had.now, had.noQuorum], [true, 'FORFEIT', true], had.why);
  assert.deepEqual([learns.hasRun, learns.first, learns.holdsPair, learns.noQuorum], [true, 'VOID', true, true], learns.why);
  assert.equal(learns.now, had.now, learns.why);
});

test('at the re-run window\'s end a pair the peers recorded after it still ends the entry VOID', async () => {
  const r = await rerunEnding({ before: false, marksCame: 'late' });
  assert.deepEqual([r.hasRun, r.holdsPair, r.now], [true, true, 'VOID'], r.why);
});
