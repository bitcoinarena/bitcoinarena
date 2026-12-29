// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5219: SEATS THAT STILL WAIT FOR THE DAY'S LEVEL MAY NOT COST AN HONEST WINNER THE PRIZE. Seven seats, each its own store of one played round, their
// clocks one mocked clock from the objection on; the hold, the intake, the finality and the FINAL signatures are the seats' own code. Only a check's
// answer is given (what a seat with the level, or without it, answers) and the peers' asking is played as gatherFinal does it: 5 s, doubling to 5 min.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { resultFinality, finalSignatureNow } from '../src/finality.js';
import { withPendingObjection, objectionIntake } from '../src/server.js';
import { sevenSignerNodes, objectionBundleFor, object, b32, wait, WINDOW_MS } from './window-fixture.js';
import { Verifier } from '../src/verify.js';
import { testNow } from './test-clock.js';
import { roundEndMs } from '../../arena-protocol/src/first-mark.js';
import { splitSignedFinalSig, decodeFinalSig, finalSigFault } from '../../arena-protocol/src/final-sig.js';
import { encodeRerunResult, rerunResultId, joinSignedRerun, runOf } from '../../arena-protocol/src/rerun.js';
import { splitSignedResult, decodePlayerResult } from '../../arena-protocol/src/result.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const w = await sevenSignerNodes(WINDOW_MS, undefined, { endMs: testNow() + 4000 });
w.sign('agrees', () => ({}));
w.sign('dissents', (s) => ({ score: s.score + 1 }));     // five signed a score the run does not give
w.post('dissents');
const rid = w.rid, E = Number(roundEndMs(w.contract));
const bundle = (await objectionBundleFor(w, w.runs.dissents.eid)).bundle;
const mine = w.holder.round.results(rid, w.runs.dissents.eid).find((r) => toHex(r.nodePubkey) === toHex(w.holder.round.pubkey));
const honest = decodePlayerResult(splitSignedResult(mine.bytes).body);
const src = w.holder.round.db;
const tables = src.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all()
  .map(({ name, sql }) => ({ name, sql, rows: src.prepare(`SELECT * FROM "${name}"`).all() }));
const secrets = [w.holder.round.identity.secret, ...w.others], nodes = w.holder.round.signerNodes(rid);
await w.close();

const seatOf = (secret) => {
  const round = new Round(openStore(':memory:'));
  round.db.exec('PRAGMA foreign_keys = OFF');
  for (const { name, sql, rows } of tables) for (const row of rows) {
    round.db.exec(sql.replace(/^CREATE TABLE (?!IF NOT)/i, 'CREATE TABLE IF NOT EXISTS '));   // the few a daemon adds itself
    const cols = Object.keys(row);
    round.db.prepare(`INSERT OR REPLACE INTO "${name}" (${cols.map((c) => `"${c}"`).join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...Object.values(row));
  }
  Object.defineProperty(round, 'pubkey', { value: schnorr.getPublicKey(secret) });
  Object.assign(round, { signerNodes: () => nodes, now: () => Date.now() });
  return { round, secret, sign: (d) => schnorr.sign(d, secret), next: 0, waitMs: 0 };
};
const sleep = () => new Promise((go) => setImmediate(go));

/** One objection at `at` s, `missing` seats without the level for good; every seat's state at `until` s, and when each signed FINAL and was FINAL. */
async function played({ name, missing, at, until, holds = false }) {
  const eid = w.runs[name].eid;
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: E + at * 1000 });
  try {
    const seats = secrets.map(seatOf);
    const run = resultFinality(seats[0].round, rid, eid).runId;
    seats.forEach((s, i) => {
      const arrived = s.round.now();
      s.answer = withPendingObjection(s.round, rid, eid, arrived, async () => {
        if (i >= 7 - missing) return { holds: false, notReady: true, why: 'no level' };
        return holds ? { holds: true, taken: objectionIntake(s.round, rid, eid, null, bundle, arrived, run) } : { holds: false, why: 'the replay agrees with the signed result' };
      }).then((a) => { s.answeredAt = (Date.now() - E) / 1000; return a; });
    });
    await sleep();
    for (let t = at; t <= until; t += 5, mock.timers.tick(5000), await sleep()) for (const s of seats) {
      const f = resultFinality(s.round, rid, eid);
      s.states = s.states || []; if (s.states.at(-1)?.[1] !== f.state) s.states.push([t, f.state, f.runId]);
      if (f.state === 'SUSPENDED' && !f.pendingObjection && !s.reran) {          // the re-run a seat with the level signs
        s.reran = true;
        const x = { contradictedRunId: fromHex(String(run)), signedAtMs: BigInt(s.round.now()), result: { ...honest, nodePubkey: s.round.pubkey } };
        const bytes = joinSignedRerun(encodeRerunResult(x), s.sign(rerunResultId(x)));
        for (const o of seats) o.round.putRerun(rid, eid, s.round.pubkey, bytes);
      }
      if (f.state === 'FINAL' || !f.signable || Date.now() < s.next) continue;
      s.signedAt = s.signedAt ?? t;
      const before = f.finalSigs.signed;
      for (const o of [s, ...seats]) {
        const bytes = finalSignatureNow(o.round, rid, eid, o.sign);
        if (!bytes) continue;
        const x = decodeFinalSig(splitSignedFinalSig(bytes).body), seenMs = s.round.now();
        s.round.putFinalSig(rid, eid, x, bytes, finalSigFault({ bytes, seenMs }, { roundId: rid, entryId: eid, runId: f.signable.runId, committee: nodes,
          finalAfterMs: f.finalAfterMs, verify: (g, m, k) => schnorr.verify(g, m, k) }), seenMs);
      }
      s.waitMs = !s.waitMs || resultFinality(s.round, rid, eid).finalSigs?.signed > before ? 5000 : Math.min(s.waitMs * 2, 300000);
      s.next = Date.now() + s.waitMs;
    }
    const end = seats.map((s) => resultFinality(s.round, rid, eid));
    console.log(`  RES ${name} missing=${missing} at=${at}: ${seats.map((s) => `${s.states.map(([t, x]) => `${t}:${String(x).slice(0, 5)}`).join('>')}/signed ${s.signedAt ?? '-'}/answered ${s.answeredAt ?? '-'}`).join(' | ')}`);
    return { seats, end, run };
  } finally { mock.timers.reset(); }
}

for (const missing of [2, 3, 4]) for (const at of [100, 305, 590, 800])
  test(`#5219 the honest winner: ${missing} of 7 seats without the level, an objection at ${at} s - FINAL on every seat`, async () => {
    const { seats, end } = await played({ name: 'agrees', missing, at, until: 1600 });
    assert.deepEqual(end.map((f) => f.state), Array(7).fill('FINAL'));
    if (at < 605) for (const s of seats) assert.ok(s.answeredAt <= 905, `held until ${s.answeredAt} s`);
  });

const theRun = toHex(runOf(honest));
for (const missing of [2, 3, 4]) for (const at of [100, 590])
  test(`#5219 a TRUE objection still wins: ${missing} of 7 without the level, at ${at} s - the false score is FINAL nowhere`, async () => {
    const { seats, end, run } = await played({ name: 'dissents', missing, at, until: 1900, holds: true });
    for (const s of seats) for (const [, state, id] of s.states) assert.ok(state !== 'FINAL' || String(id) !== String(run), 'the false score went FINAL');
    if (missing === 2) assert.deepEqual(end.slice(0, 5).map((f) => [f.state, String(f.runId)]), Array(5).fill(['FINAL', theRun]));
  });

test('#5219 an objection to an agreed re-run holds it into half the time the round waits for its FINAL, no longer', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: E + 1790000 });
  try {
    const { round } = seatOf(secrets[6]); let done = null;
    withPendingObjection(round, rid, w.runs.agrees.eid, round.now(), async () => ({ holds: false, notReady: true })).then(() => { done = (Date.now() - E) / 1000; });
    for (let k = 0; k < 200 && done === null; k++) { await sleep(); mock.timers.tick(5000); }
    assert.ok(done >= 1805 && done <= 1840, `ended at ${done} s`);
  } finally { mock.timers.reset(); }
});

// #5363: THE DOOR WHILE THE LEVEL IS MISSING. The holder's own POST /objection, check and intake; only the check's answer is `notReady` until the level comes.
// Four objections first (`junk` names each one's key and claimed score), then another key's true one.
async function atTheDoor(t, junk, { bySeat = false } = {}) {
  const d = await sevenSignerNodes(WINDOW_MS, undefined, { endMs: testNow() + 4000 });
  const real = Verifier.prototype.checkObjection;
  let level = false, asked = 0;
  t.mock.method(Verifier.prototype, 'checkObjection', async function (...a) {
    if (level) return real.apply(this, a);
    asked++; return { holds: false, notReady: true, why: 'no level' };
  });
  try {
    d.sign('dissents', (s) => ({ score: s.score + 1 }));
    d.post('dissents');
    const eid = d.runs.dissents.eid, round = d.holder.round;
    const wrong = resultFinality(round, d.rid, eid).runId;
    const sent = [];
    const send = async (opts) => {
      const was = asked, one = { status: null };
      one.done = object(d, eid, undefined, opts).then((r) => (one.status = r.status));
      sent.push(one);
      while (asked === was && one.status === null) await wait(10);
      await wait(100);   // one turned away is answered here; a waiting one is not
      return one;
    };
    const score = decodePlayerResult(splitSignedResult(round.results(d.rid, eid).find((r) => toHex(r.nodePubkey) === toHex(round.pubkey)).bytes).body);
    for (const j of junk) await send({ objectorSecret: b32(j.key), ...(j.score ? { claimed: { outcome: score.outcome, score: j.score } } : {}) });
    const truth = await send({ objectorSecret: bySeat ? d.others[0] : b32(0x72) });
    const early = sent.map((s) => s.status);
    level = true;
    await Promise.all(sent.map((s) => s.done));
    const later = resultFinality(round, d.rid, eid, { now: Number(round.now()) + 700_000 });   // past final_after and the re-run's deadline
    console.log(`  RES #5363 ${junk.map((j) => `${j.key}/${j.score}`).join(' ')}: ${early.join(',')} true ${truth.status}, later ${later.state} on ${String(later.runId) === String(wrong) ? 'the false run' : 'another run or none'}`);
    return { early, truth: truth.status, objected: !!round.objected(d.rid, eid), later, wrong };
  } finally { await d.close(); }
}
const counted = (got) => {
  assert.equal(got.truth, 201, 'the true objection was not heard');
  assert.ok(got.objected, 'nothing is objected');
  assert.equal(got.later.state, 'SUSPENDED', 'the false score would go FINAL');
};

test('#5363 four copies of one objection take one place: a different true one waits and counts', async (t) => {
  const got = await atTheDoor(t, Array(4).fill({ key: 0x71, score: 991 }));
  counted(got);
  assert.deepEqual(got.early, [null, 503, 503, 503, null]);
});

test('#5363 four made-up claims of one objector take one place: another\'s true one waits and counts', async (t) => {
  const got = await atTheDoor(t, [991, 992, 993, 994].map((score) => ({ key: 0x71, score })));
  counted(got);
  assert.deepEqual(got.early, [null, 503, 503, 503, null]);
});

test('#5363 one objection alone waits for the level and counts, as before', async (t) => {
  const got = await atTheDoor(t, []);
  assert.deepEqual(got.early, [null]);
  counted(got);
});

test('#5363 the bound stays four an entry: four keys fill it, a fifth is turned away', async (t) => {
  const got = await atTheDoor(t, [0x73, 0x74, 0x75, 0x76].map((key) => ({ key, score: 991 })));
  assert.deepEqual(got.early, [null, null, null, null, 503]);
  assert.equal(got.truth, 503);
});

test('#5363 four free keys fill the four places: a seat drawn for the round has one of its own, its true objection waits and counts', async (t) => {
  const got = await atTheDoor(t, [0x73, 0x74, 0x75, 0x76].map((key) => ({ key, score: 991 })), { bySeat: true });
  assert.deepEqual(got.early, [null, null, null, null, null]);
  counted(got);
});
