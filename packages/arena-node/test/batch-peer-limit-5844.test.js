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

const postAt = (w, d, at, record) => heldAt(d, at, async () => {
  const r = await fetch(`http://127.0.0.1:${d.port}/batch?round=${toHex(w.rid)}`, { method: 'POST', body: JSON.stringify(record) });
  const body = (await r.text()).trim();
  return { status: r.status, why: r.status === 201 ? null : body };
});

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
