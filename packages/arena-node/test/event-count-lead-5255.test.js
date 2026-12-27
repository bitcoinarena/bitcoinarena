// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5255, review findings 1 and 3: THE LEADER COUNTS A CANCEL'S OR SELL'S NAMES AS THE SIGNERS DO.
// lead() carries a cancel or sell only when enough proposals name it. From version 40 the signers count the distinct seats whose signed report
// names its id (#reportsShown); the leader counted the bodies it could process. Five reports named sell A and only two handed over its body,
// so the leader left A out and refused its own set: five names make A one the batch must carry. Below version 40 a repeated response from one
// seat, or a cancel body that does not verify, counted as one more holder. The leader carried an event too few seats held and the set missed
// the threshold. Harness of lone-sell-lead-5255.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { market, certifiedWith, B } from './order-batch-market-fixture.js';
import { skipTo } from './test-clock.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { proposalDigest } from '../src/order-batch.js';

test('kanban #5255 finding 1, version 40: the leader counts the names in the signed reports, once per seat, not the bodies it processed', { timeout: 300000 }, async (t) => {
  const m = await market(0x80, { protocolVersion: 40, marketKind: 'book' });
  const { take, withoutBodies, sell, cancel, P, Q } = m;
  try {
    await t.test('five reports name sell A and two hand over its body, seven name B and four hand over its body: both carried', async () => {
      const A = sell(P, 1), Bs = sell(P, 2);
      const r = await m.batch((L, o) => {
        take(A, [L, ...o.slice(0, 4)]); take(Bs, [L, ...o]);
        // A: L and o[0] hand over its body; o[1..3] name it only. B: L, o[3..5] hand over its body; o[0..2] name it only
        return { rewrite: new Map([[o[0], withoutBodies(Bs)], [o[1], withoutBodies(A, Bs)], [o[2], withoutBodies(A, Bs)], [o[3], withoutBodies(A)]]) };
      });
      certifiedWith(r, [A, Bs]);
    });
    await t.test('exactly three name a cancel, one hands over its body: carried', async () => {
      const C = cancel(Q[0]);
      const r = await m.batch((L, o) => { take(C, [L, o[0], o[1]]); return { rewrite: new Map([[o[0], withoutBodies(C)], [o[1], withoutBodies(C)]]) }; });
      certifiedWith(r, [C]);
    });
    await t.test('exactly two name a sell: not carried, and the batch is certified', async () => {
      const S = sell(P, 3), all = sell(P, 13);
      const r = await m.batch((L, o) => { take(S, [o[0], o[1]]); take(all, [L, ...o]); });
      certifiedWith(r, [all], [S]);
    });
    await t.test('two seats name a sell, one of them answers twice: still two, not carried', async () => {
      const S = sell(P, 4), all = sell(P, 14);
      const r = await m.batch((L, o) => { take(S, [L, o[0]]); take(all, [L, ...o]); return { repeat: [o[0]] }; });
      certifiedWith(r, [all], [S]);
    });
  } finally { await m.w.close(); }
});

test('kanban #5255 finding 3, below version 40: a seat counts once, and only with a copy that verifies', { timeout: 300000 }, async (t) => {
  const m = await market(0x90, {});
  const { w, take, sell, cancel, P, Q } = m;
  try {
    await t.test('needed - 1 holders of a sell: not carried; needed holders of a cancel: carried', async () => {
      const S = sell(P, 1), C = cancel(Q[0]);
      const r = await m.batch((L, o) => { take(S, [L, ...o.slice(0, w.needed - 2)]); take(C, [L, ...o.slice(0, w.needed - 1)]); });
      certifiedWith(r, [C], [S]);
    });
    await t.test('needed - 1 holders of a sell, one of them answers twice: not carried', async () => {
      const S = sell(P, 2), all = sell(P, 12);
      const r = await m.batch((L, o) => { take(S, [L, ...o.slice(0, w.needed - 2)]); take(all, [L, ...o]); return { repeat: [o[0]] }; });
      certifiedWith(r, [all], [S]);
    });
    await t.test('needed - 1 holders of a cancel, and one more seat hands over a copy its order\'s key did not sign: not carried', async () => {
      const C = cancel(Q[1]), forged = cancel(Q[1], ed25519.utils.randomSecretKey()), all = sell(P, 13);
      const r = await m.batch((L, o) => {
        take(C, [L, ...o.slice(0, w.needed - 2)]); take(all, [L, ...o]);
        return { rewrite: new Map([[o[w.needed - 2], (p) => ({ ...p, cancels: [...p.cancels, forged.body] })]]) };
      });
      certifiedWith(r, [all], [C]);
    });
  } finally { await m.w.close(); }
});

test('kanban #5255 re-review, below version 40: a cancel whose signature is not a hex string is not one more verified copy', { timeout: 300000 }, async (t) => {
  const m = await market(0xa0, {});
  const { w, take, sell, cancel, P, Q } = m;
  const unread = (C) => ({ ...C.body, signature: [C.body.signature] });   // String() of it is the valid signature
  try {
    await t.test('needed seats hand over a valid copy after the leader\'s own copy with signature [hex]: carried', async () => {
      const C = cancel(Q[0]), all = sell(P, 11);
      const r = await m.batch((L, o) => {
        take(C, [L, ...o.slice(0, w.needed)]); take(all, [L, ...o]);
        return { own: (p) => ({ ...p, cancels: [unread(C), ...p.cancels] }) };
      });
      certifiedWith(r, [C, all]);
    });
    await t.test('needed - 1 seats hold a cancel, and one more seat hands over a copy with signature [hex]: not carried', async () => {
      const C = cancel(Q[1]), all = sell(P, 12);
      const r = await m.batch((L, o) => {
        take(C, [L, ...o.slice(0, w.needed - 2)]); take(all, [L, ...o]);
        return { rewrite: new Map([[o[w.needed - 2], (p) => ({ ...p, cancels: [...p.cancels, unread(C)] })]]) };
      });
      certifiedWith(r, [all], [C]);
    });
  } finally { await m.w.close(); }
});

test('kanban #5255 re-review, version 40: a lapsed batch\'s cancel the threshold of reports name is carried, even when fewer hand over its body', { timeout: 300000 }, async () => {
  const m = await market(0xb0, { protocolVersion: 40, marketKind: 'book' });
  const { w, take, withoutBodies, sell, cancel, P, Q } = m;
  try {
    // batch j carries cancel C but reaches one other seat only: two signatures, never certified
    const C = cancel(Q[0]);
    let signers = [];
    const j = await m.batch((L, o) => { take(C, [L, ...o]); signers = [L, o[0]]; return { drop: o.slice(1).map((d) => [d, '/batch']) }; });
    assert.ok(j.a.certified !== true && j.carried === null, 'batch j was certified');
    assert.ok(signers.every((d) => d.orderBook.batchState(w.rid, j.k) === 'SIGNED'), 'batch j is not signed by its two');
    skipTo((j.k + 1) * B + 10000 + 50);
    // the five that did not sign j name C unbatched; four proposals hand over its body (the leader's own and three others). Two of them never
    // get the void ask: three declines are too few to void j, so past BATCH_LAPSE_MS it lapses
    const all = sell(P, 21);
    const r = await m.batch((L, o) => {
      take(all, [L, ...o]);
      const free = o.filter((d) => !signers.includes(d)), keep = free.slice(0, 3);
      return { rewrite: new Map(o.filter((d) => !keep.includes(d)).map((d) => [d, withoutBodies(C)])), drop: free.slice(0, 2).map((d) => [d, '/batch-void-ask']) };
    }, { avoid: signers });
    assert.ok(r.a.decided.some((d) => Number(d.k) === j.k && d.state === 'LAPSED'), `batch ${j.k} did not lapse: ${JSON.stringify(r.a.decided)}`);
    certifiedWith(r, [C, all]);
  } finally { await m.w.close(); }
});

for (const [label, extra, keyBase] of [['below version 40', {}, 0xc0], ['version 40', { protocolVersion: 40, marketKind: 'book' }, 0xd0]]) {
  test(`kanban #6363, ${label}: a proposal the signers refuse is left out of the set, and the batch is certified`, { timeout: 300000 }, async (t) => {
    const m = await market(keyBase, extra);
    const { take, sell, P } = m;
    const bad = {
      'a signature that does not verify': (p) => ({ ...p, signature: '11'.repeat(64) }),
      'another seat\'s name': (p, other) => ({ ...p, seat: toHex(other.orderBook.round.pubkey) }),
      ...(extra.protocolVersion ? { 'no events': ({ events, ...p }) => p } : {}),
    };
    let nonce = 0;
    try {
      for (const [name, spoil] of Object.entries(bad)) await t.test(name, async () => {
        const S = sell(P, ++nonce);
        let read = 0;
        const r = await m.batch((L, o, k) => {
          take(S, [L, ...o]);
          // not the leader of k-1: under another's name it does not say that it leads no k-1, and k is skipped once (ruling 15957)
          const [spoiled, other] = o.filter((d) => d !== m.leaderOf(k - 1));
          return { rewrite: new Map([[spoiled, (p) => { read++; return spoil(p, other); }]]) };
        });
        assert.ok(read > 0, 'the leader never read the spoiled proposal');
        certifiedWith(r, [S]);
      });
    } finally { await m.w.close(); }
  });
}

test('kanban #7140, version 40: one seat naming a validly signed cancel alone stops no honest leader, three in a row', { timeout: 300000 }, async () => {
  const m = await market(0xe0, { protocolVersion: 40, marketKind: 'book' });
  const { w, take, sell, cancel, P, Q } = m;
  try {
    const lone = cancel(Q[0]), F = w.nodes[0], leaders = new Set();
    take(lone, [F]);
    for (let i = 1; i <= 3; i++) {
      const S = sell(P, i);
      const r = await m.batch((L, o) => { take(S, [L, ...o]); }, { avoid: [F, ...leaders] });
      leaders.add(r.L);
      assert.ok(F.orderBook.proposal(w.rid, r.k + 1).events.includes(lone.id), 'the seat no longer names its lone cancel');
      certifiedWith(r, [S], [lone]);
    }
    assert.equal(leaders.size, 3);
  } finally { await m.w.close(); }
});

test('kanban #6500, version 40: signed proposals of made-up order ids do not make the set larger than a peer takes', { timeout: 300000 }, async (t) => {
  const m = await market(0xf0, { protocolVersion: 40, marketKind: 'book' });
  const { w, take, sell, P } = m;
  const MADE_UP = Array.from({ length: 120000 }, (_, i) => i.toString(16).padStart(64, '0'));
  const padded = (d) => (p) => {
    const orders = [...p.orders, ...MADE_UP];
    return { ...p, orders, signature: toHex(schnorr.sign(proposalDigest(w.rid, p.k, orders, p.events), d.orderBook.round.identity.secret)) };
  };
  try {
    for (const seats of [1, 2]) await t.test(`${seats} of 7 seats`, async () => {
      const S = sell(P, seats);
      const r = await m.batch((L, o) => { take(S, [L, ...o]); return { rewrite: new Map(o.slice(0, seats).map((d) => [d, padded(d)])) }; });
      certifiedWith(r, [S]);
    });
    await t.test('seats that list the same many orders are all carried', async () => {
      const S = sell(P, 3), listed = (d) => (p) => {
        const orders = [...p.orders, ...MADE_UP.slice(0, 9500)];
        return { ...p, orders, signature: toHex(schnorr.sign(proposalDigest(w.rid, p.k, orders, p.events), d.orderBook.round.identity.secret)) };
      };
      // the seats of this process share one address's room for bodies: the set is read as it is sent
      const seats = new Set();
      await m.batch((L, o) => {
        const { fetcher } = L.orderBook;
        L.orderBook.fetcher = (u, x) => { if (/\/batch\?/.test(u)) for (const p of JSON.parse(x.body).reports) seats.add(p.seat); return fetcher(u, x); };
        take(S, [L, ...o]);
        return { rewrite: new Map(o.map((d) => [d, listed(d)])), own: listed(L), after: () => { L.orderBook.fetcher = fetcher; } };
      });
      assert.equal(seats.size, 7);
    });
  } finally { await m.w.close(); }
});
