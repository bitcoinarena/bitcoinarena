// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5844, spec ruling 16873: a peer signs a set of batch k posted to POST /batch only while its own clock is at or before k's limit
// D = cutoff(k) + min(maxLag, n x interval), whoever posts it. The #4080 late signature on a void ask is a separate path and still signs after D.
// At 500 ms with three seats D is cutoff + 1500, before cutoff + maxLag (2000), where peers signed until now; with seven it is cutoff + maxLag.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { skipTo } from './test-clock.js';
import { YES } from '../../arena-protocol/src/order-book.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { world } from './batch-skip-fixture.js';
import { setOf } from './batch-last-slot-fixture.js';

const B = 500;

// f run with seat d's clock held at `at`
async function heldAt(d, at, f) {
  skipTo(at);
  const now = d.orderBook.now;
  d.orderBook.now = () => at;
  try { return await f(); } finally { d.orderBook.now = now; }
}

async function post(w, d, record) {
  const r = await fetch(`http://127.0.0.1:${d.port}/batch?round=${toHex(w.rid)}`, { method: 'POST', body: JSON.stringify(record) });
  const body = (await r.text()).trim();
  return { status: r.status, why: r.status === 201 ? null : body };
}

const postAt = (w, d, at, record) => heldAt(d, at, () => post(w, d, record));

async function setUp(n) {
  const f = await world({ n, B });
  const O = await f.order(0, YES, 52000n);
  const k = Math.floor(f.received(O) / B) + 1;
  const L = f.leaderOf(k), cutoff = L.orderBook.cutoffOf(k);
  const D = cutoff + Math.min(L.orderBook.maxLagMs, n * B);
  const peers = f.w.nodes.filter((d) => d !== L);
  const held = () => f.states(k).filter((x, i) => f.w.nodes[i] !== L);
  return { ...f, O, k, L, cutoff, D, peers, held, refusal: new RegExp(`no later than ${D - cutoff} ms after its cutoff`) };
}

// three seats: D and D + 1 here, D - 1 in the lead's test below (two peers a round)
for (const [n, offsets, signed] of [[3, [0, 1], 'D'], [7, [-1, 0, 1], 'D - 1 and D']]) {
  test(`#5844 (${n} seats): a peer signs k's set posted at ${signed} and refuses it at D + 1; the #4080 late signature still signs it after D`, { timeout: 170000 }, async () => {
    const { w, k, L, cutoff, D, O, peers, held, refusal } = await setUp(n);
    try {
      if (n === 7) assert.equal(D - cutoff, L.orderBook.maxLagMs, 'seven seats at 500 ms: D is not cutoff + maxLag');
      else assert.ok(D - cutoff < L.orderBook.maxLagMs, 'setup: D is not before cutoff + maxLag');
      const record = setOf(w, k, L, [O]);
      const got = [];
      for (const [i, x] of offsets.entries()) got.push({ at: D + x - cutoff, ...(await postAt(w, peers[i], D + x, record)) });
      console.log(`  MEASURED #5844 ${n} seats:`, JSON.stringify({ limitMs: D - cutoff, maxLagMs: L.orderBook.maxLagMs, got }));
      const late = got.pop(), last = peers[got.length];
      for (const g of got) assert.equal(g.status, 201, `the peer did not sign k ${g.at} ms after its cutoff: ${g.why}`);
      assert.equal(late.status, 409, 'the peer signed k at D + 1');
      assert.match(late.why, refusal);
      const ask = { ...L.orderBook.voidAskFor(w.rid, k, record), record, sigs: [] };
      const a = await heldAt(last, D + 1, () => last.orderBook.voidAsk(w.rid, k, ask));
      assert.ok(a.ok && a.signed, `the #4080 late signature did not sign k after D: ${a.why}`);
      assert.deepEqual(held(), peers.map((d, i) => (i < offsets.length ? 'SIGNED' : 'ABSENT')));
    } finally { await w.close(); }
  });
}

test('#5844 (3 seats): the set of a lead that ended unsigned, posted by another seat, signs at D - 1 and is refused at D + 1', { timeout: 170000 }, async () => {
  const { w, k, L, cutoff, D, peers, held, refusal } = await setUp(3);
  try {
    const sent = [], orig = L.orderBook.fetcher;
    L.orderBook.fetcher = async (u, o) => {
      const path = new URL(String(u)).pathname;
      if (path === '/batch') sent.push(JSON.parse(o.body));
      if (path === '/batch' || path === '/batch-void-ask') throw new Error('offline');
      return orig(u, o);
    };
    skipTo(cutoff + 100);
    const lead = await L.orderBook.lead(w.rid, k);
    L.orderBook.fetcher = orig;
    assert.notEqual(lead.certified, true, `setup: k's lead certified k: ${JSON.stringify(lead).slice(0, 200)}`);
    assert.equal(sent[0]?.k, String(k), 'setup: the lead posted no set of k');
    assert.deepEqual(held(), ['ABSENT', 'ABSENT'], 'setup: a peer holds something of k');
    const before = await postAt(w, peers[0], D - 1, sent[0]), after = await postAt(w, peers[1], D + 1, sent[0]);
    console.log('  MEASURED #5844 unsigned lead:', JSON.stringify({ lead: { ok: lead.ok, certified: lead.certified, why: lead.why }, limitMs: D - cutoff, before, after }));
    assert.equal(before.status, 201, `the lead's set did not sign at D - 1: ${before.why}`);
    assert.equal(after.status, 409, 'another seat\'s post of the lead\'s set signed at D + 1');
    assert.match(after.why, refusal);
  } finally { await w.close(); }
});

// f run with seat d's clock passing D: its first `atD` readings are D, later ones D + 1. acceptSynced (POST /batch too) reads it three
// times before it signs, the last in accept's own check: the set is checked at D and its signature comes at D + 1. Each test also signs
// once with every reading at D (atD = Infinity) and pins that it took 4 readings, so an added reading moves the gap and fails loudly
async function passingD(d, D, f, atD = 3) {
  skipTo(D);
  const now = d.orderBook.now;
  let reads = 0;
  d.orderBook.now = () => (++reads <= atD ? D : D + 1);
  try { return { got: await f(), reads }; } finally { d.orderBook.now = now; }
}

const batchRow = (w, d, k) => d.round.db.prepare('SELECT own_sig FROM market_batches WHERE round_id = ? AND k = ?').get(Buffer.from(w.rid), k);

test('#5844 (3 seats): a set checked at D whose signature would come at D + 1 is refused with no signature, directly and over POST /batch', { timeout: 170000 }, async () => {
  const { w, k, L, cutoff, D, O, peers, held, refusal } = await setUp(3);
  try {
    const record = setOf(w, k, L, [O]);
    const { got: direct } = await passingD(peers[0], D, () => peers[0].orderBook.acceptSynced(w.rid, record));
    const { got: posted } = await passingD(peers[1], D, () => post(w, peers[1], record));
    console.log('  MEASURED #5844 clock passing D:', JSON.stringify({ limitMs: D - cutoff, direct: { ok: direct.ok, why: direct.why, storedAtMs: direct.storedAtMs }, posted }));
    assert.equal(direct.ok, false, `acceptSynced signed k at D + 1 (stored ${direct.storedAtMs - cutoff} ms after the cutoff)`);
    assert.match(direct.why, refusal);
    assert.equal(posted.status, 409, 'POST /batch signed k at D + 1');
    assert.match(posted.why, refusal);
    assert.deepEqual(held(), ['ABSENT', 'ABSENT']);
    assert.deepEqual(peers.map((d) => batchRow(w, d, k)), [undefined, undefined], 'a peer holds a row of k');
    const control = await passingD(peers[0], D, () => peers[0].orderBook.acceptSynced(w.rid, record), Infinity);
    assert.ok(control.got.ok, `control: the set was not signed with every reading at D: ${control.got.why}`);
    assert.equal(control.reads, 4, 'control: signing at D no longer takes 4 clock readings - passingD\'s 3 readings at D must follow');
  } finally { await w.close(); }
});

test('#5844 (3 seats): a seat holding k\'s certificate and no signature of its own signs k\'s set again at D, not once its clock passes D after the check', { timeout: 170000 }, async () => {
  const { w, k, L, cutoff, D, peers, refusal } = await setUp(3);
  try {
    const [, away] = peers, sent = [], orig = L.orderBook.fetcher;
    L.orderBook.fetcher = async (u, o) => {
      const url = new URL(String(u));
      if (url.pathname === '/batch') sent.push(JSON.parse(o.body));
      if (url.pathname === '/batch' && url.port === String(away.port)) throw new Error('offline');
      return orig(u, o);
    };
    skipTo(cutoff + 100);
    const lead = await L.orderBook.lead(w.rid, k);
    L.orderBook.fetcher = orig;
    assert.equal(lead.certified, true, `setup: k's lead did not certify k: ${JSON.stringify(lead).slice(0, 200)}`);
    assert.equal(away.orderBook.batchState(w.rid, k), 'CERTIFIED', 'setup: the seat away from the lead does not hold k\'s certificate');
    assert.equal(batchRow(w, away, k)?.own_sig, null, 'setup: the seat away from the lead signed k');
    const { got: past } = await passingD(away, D, () => away.orderBook.acceptSynced(w.rid, sent[0]));
    const { got: at, reads } = await passingD(away, D, () => away.orderBook.acceptSynced(w.rid, sent[0]), Infinity);
    assert.equal(reads, 4, 'control: the re-sign at D no longer takes 4 clock readings - passingD\'s 3 readings at D must follow');
    console.log('  MEASURED #5844 certificate re-sign:', JSON.stringify({ limitMs: D - cutoff, at: { ok: at.ok, fresh: at.fresh, why: at.why }, past: { ok: past.ok, why: past.why } }));
    assert.ok(at.ok && at.fresh === false && at.signature, `the certified set was not signed again at D: ${at.why}`);
    assert.equal(past.ok, false, 'the certified set checked at D was signed again at D + 1');
    assert.match(past.why, refusal);
  } finally { await w.close(); }
});
