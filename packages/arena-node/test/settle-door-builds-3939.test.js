// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE SETTLE DOORS BUILD A ROUND'S PLAN ONE AT A TIME (kanban #3939, audit settle a9-1-1): each unsigned ask with a made-up federation, or for a round
// whose plan refuses, built the whole plan again. Asks wait for the next run together, and none is answered from a run that began before it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { moneyWriters } from './money-store-stub.js';
import { LockSettlement } from '../src/settlement.js';
import * as curve from '../src/curve.js';

const RID = new Uint8Array(32).fill(0x7c), SIG = new Uint8Array(64), REAL = 'aa'.repeat(32), OTHER = 'ab'.repeat(32);
const POINT = curve.pointFromScalar(7n);
const madeUp = () => randomBytes(32).toString('hex');
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/** A seat whose plan reads the round's facts, then works for `ms`, as the real one does. `facts.locks` 0: the plan refuses. */
function seat(facts, { anyFed = false, ms = 10, doorRunMostMs = undefined } = {}) {
  const round = { ...moneyWriters(), get: () => null, lockSettlement: () => null, fedLockSettlementsOf: () => [] };
  const s = new LockSettlement(round, { curve, random: (n) => new Uint8Array(randomBytes(n)), dkg: {}, stakeSecrets: { open: async () => ({ ok: true, preimage: new Uint8Array(32).fill(1) }) },
    port: { settle: async (a) => { seen.builds++; if (facts.hangs) await facts.hangs; if (facts.buildMs) await pause(facts.buildMs); return { message: 'cc'.repeat(32), txid: String(a.nonce[0]).padStart(2, '0').repeat(32) }; } }, now: () => Date.now(), doorRunMostMs });
  const seen = { plans: 0, working: 0, most: 0, workedMs: 0, builds: 0 };
  s.planOf = async () => {
    const locks = facts.locks, began = performance.now();
    seen.plans++; seen.working++; seen.most = Math.max(seen.most, seen.working);
    await pause(ms);
    seen.working--; seen.workedMs += performance.now() - began;
    if (facts.throws) throw new Error('the store is busy');
    if (!locks) return { ok: false, status: 409, why: 'no lock is claimed' };
    const plan = { claims: [], payouts: [], nonce: new Uint8Array(8).fill(locks) };
    return { ok: true, anyFed, claimPk: POINT, held: { signerNode: { id: 1, share: 9n } }, contract: { settlementSlots: 2, nodes: [new Uint8Array(32).fill(1), new Uint8Array(32).fill(2)] }, plan, lockEntry: new Map(),
      ...(anyFed ? { split: { settlements: [REAL, OTHER].map((federation) => ({ federation, ...plan })) } } : {}) };
  };
  return { s, seen };
}
/** The three doors, each asked `n` times at once. */
const askAll = (s, n, opts) => Promise.all(Array.from({ length: n }, () => [s.commit(RID, opts()), s.share(RID, [], opts()), s.take(RID, SIG, opts())]).flat());
const ofLocks = (n) => String(n).padStart(2, '0').repeat(32);

for (const anyFed of [true, false]) {
  test(`#3939 made-up federations in a round that takes ${anyFed ? 'any' : 'one'}: a burst at every door builds one plan`, async () => {
    const { s, seen } = seat({ locks: 1 }, { anyFed });
    const got = await askAll(s, 30, () => ({ federation: madeUp() }));
    for (const r of got) { assert.equal(r.ok, false); assert.match(r.why, anyFed ? /moves nothing in federation/ : /settles in its one federation/); }
    assert.equal(seen.plans, 1);
  });
}

test('#3939 a round whose plan refuses: a burst builds one plan, and the next ask after it is ready gets it', async () => {
  const facts = { locks: 0 }, { s, seen } = seat(facts);
  for (const r of await askAll(s, 30, () => ({}))) assert.match(r.why, /no lock is claimed/);
  assert.equal(seen.plans, 1);
  facts.locks = 1;
  assert.equal((await s.commit(RID)).ok, true);
});

test('#3939 strangers who never stop asking keep a seat busy with a bounded part of its time, one plan of a kind at a time', async () => {
  const { s, seen } = seat({ locks: 0 }, { ms: 20 });
  const began = performance.now(), until = began + 1500, asks = [];
  while (performance.now() < until) { asks.push(s.commit(RID, { federation: madeUp() }), s.commit(RID)); await pause(2); }
  const took = performance.now() - began;
  await Promise.all(asks);
  assert.ok(asks.length > 100);
  assert.equal(seen.most, 2, 'one for the federations of the round, one for its build');
  assert.ok(seen.workedMs < took * 0.55, `${Math.round(seen.workedMs)} ms of plans in ${Math.round(took)} ms`);
});

for (const [what, opts, anyFed] of [['the round', {}, false], ['a federation of it', { federation: REAL }, true]]) for (const before of [0, 1]) {
  test(`#3939 an ask for ${what} after a new lock never gets the plan that began before it, though a stranger's run ${before ? 'kept its build' : 'refused'} meanwhile`, async () => {
    const facts = { locks: before }, { s, seen } = seat(facts, { anyFed, ms: 30 });
    const txid = async (ask) => { const m = await ask; return m.ok ? [...s.built.values()].at(-1).txid : m.why; };
    const stranger = txid(s.commit(RID, opts));
    while (!seen.working) await pause(1);
    facts.locks = 2;
    const honest = txid(s.commit(RID, opts));
    // (his ask for a federation has two runs, the second may see the new lock)
    if (!anyFed) assert.match(await stranger, before ? /^01/ : /no lock is claimed/, 'who asked before gets the answer of then');
    await stranger;
    assert.equal(await honest, ofLocks(2));
    assert.equal(await txid(s.commit(RID, opts)), ofLocks(2));
  });
}

test('#3939 the seat\'s own pass waits for no stranger', async () => {
  const facts = { locks: 0 }, { s, seen } = seat(facts, { ms: 30 });
  const strangers = [s.commit(RID), s.commit(RID, { federation: madeUp() })];
  while (!seen.working) await pause(1);
  facts.locks = 1;
  const before = seen.plans, own = await s.commit(RID, { own: true });
  assert.equal(own.ok, true, own.why);
  assert.ok(seen.plans > before, 'it built a plan of its own');
  await Promise.all(strangers);
});

test('#3939 a build that throws reaches those who asked for it, and the next ask builds again', async () => {
  const facts = { locks: 1, throws: true }, { s } = seat(facts);
  for (const r of await Promise.allSettled([s.commit(RID), s.commit(RID)])) assert.match(String(r.reason), /the store is busy/);
  facts.throws = false;
  assert.equal((await s.commit(RID)).ok, true);
});

for (const [what, opts, anyFed] of [['the round', {}, false], ['a federation of it', { federation: REAL }, true]]) {
  test(`#3939 strangers who never stop asking for ${what} do not have a finished build made again and again`, async () => {
    const { s, seen } = seat({ locks: 1, buildMs: 120 }, { anyFed, ms: 5 });
    const until = performance.now() + 1500, asks = [];
    while (performance.now() < until) { asks.push(s.commit(RID, opts)); await pause(5); }
    for (const r of await Promise.all(asks)) assert.equal(r.ok, true, r.why);
    assert.ok(seen.builds <= 2, `${seen.builds} builds`);
  });
}

for (const [what, opts, anyFed] of [['the round', {}, false], ['a federation of it', { federation: REAL }, true]]) {
  const txidThen = (s, ask) => ask.then((m) => (m.ok ? [...s.built.values()].at(-1).txid : m.why));
  test(`#3939 a run for ${what} that never ends holds the asks behind it no longer than its bound, and what it keeps when it ends late does not stand`, async () => {
    let answer;
    const facts = { locks: 1, hangs: new Promise((go) => { answer = go; }) }, { s, seen } = seat(facts, { anyFed, doorRunMostMs: 200 });
    const hung = s.commit(RID, opts);
    while (!seen.builds) await pause(1);
    Object.assign(facts, { hangs: null, locks: 2 });
    const began = performance.now();
    assert.equal(await txidThen(s, s.commit(RID, opts)), ofLocks(2));
    assert.ok(performance.now() - began < 2500, `${Math.round(performance.now() - began)} ms`);
    answer();
    assert.equal((await hung).ok, true, 'who asked first gets his answer when it comes');
    await pause(5);
    assert.equal(await txidThen(s, s.commit(RID, opts)), ofLocks(2));
  });
  test(`#3939 an ask for ${what} that comes while others wait for a newer build waits for it with them`, async () => {
    const facts = { locks: 1, buildMs: 30 }, { s, seen } = seat(facts, { anyFed });
    const stranger = s.commit(RID, opts);
    while (!seen.builds) await pause(1);
    facts.locks = 2;
    const second = txidThen(s, s.commit(RID, opts));
    await stranger;
    assert.deepEqual([await txidThen(s, s.commit(RID, opts)), await second, seen.builds], [ofLocks(2), ofLocks(2), 2]);
  });
}

test('#3939 a federation that takes longer than the bound for every build still gets its settlement kept', async () => {
  const { s, seen } = seat({ locks: 1, buildMs: 250 }, { doorRunMostMs: 60 });
  assert.equal((await s.commit(RID)).ok, true);
  assert.equal((await s.commit(RID)).ok, true);
  assert.equal(seen.builds, 1);
});

test('#3939 a kept build answers after the bound when the newer one hangs', async () => {
  const facts = { locks: 1 }, { s, seen } = seat(facts, { ms: 30, doorRunMostMs: 200 });
  const first = s.commit(RID);
  while (!seen.working) await pause(1);
  s.commit(RID).catch(() => {});   // waits for the run that hangs
  await first;
  Object.assign(facts, { locks: 2, hangs: new Promise(() => {}) });
  while (seen.builds < 2) await pause(1);
  const began = performance.now();
  assert.equal((await s.commit(RID)).ok, true);
  assert.ok(performance.now() - began < 1000);
});

test('#3939 what the seat\'s own pass has built answers at once while a stranger\'s run hangs', async () => {
  const facts = { locks: 1, hangs: new Promise(() => {}) }, { s, seen } = seat(facts, { doorRunMostMs: 2000 });
  s.commit(RID).catch(() => {});
  while (!seen.builds) await pause(1);
  s.commit(RID).catch(() => {});
  facts.hangs = null;
  assert.equal((await s.commit(RID, { own: true })).ok, true);
  const began = performance.now();
  assert.equal((await s.commit(RID)).ok, true);
  assert.ok(performance.now() - began < 1000);
});

test('#3939 a newer build that throws leaves the kept one standing for who asked meanwhile', async () => {
  const facts = { locks: 1 }, { s, seen } = seat(facts, { ms: 30 });
  const first = s.commit(RID);
  while (!seen.working) await pause(1);
  const second = s.commit(RID);
  await first;
  facts.throws = true;
  const third = s.commit(RID);
  await assert.rejects(second, /the store is busy/);
  assert.equal((await third).ok, true);
});

test('#3939 a run that ends late beside a later one does not put its older build before who asks then', async () => {
  const answers = [], held = () => new Promise((go) => { answers.push(go); });
  const facts = { locks: 1, hangs: held() }, { s, seen } = seat(facts, { doorRunMostMs: 200 });
  const first = s.commit(RID);
  while (!seen.builds) await pause(1);
  Object.assign(facts, { locks: 2, hangs: held() });
  const second = s.commit(RID);
  while (seen.builds < 2) await pause(1);
  answers[0]();
  await first;
  const third = s.commit(RID).then(() => [...s.built.values()].at(-1).txid);
  await pause(20);
  answers[1]();
  await second;
  assert.equal(await third, ofLocks(2));
});
