// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A SEAT DEALS ONCE PER KEY EPOCH, ALSO WHEN TWO OF ITS RUNS OVERLAP (kanban #5200). deal() checked `held.mine`, awaited a fresh random
// contribution and only then stored it, so two overlapping calls both dealt: two signed deals reached the peers, they logged "signed two
// different deals" and left the seat out of every Q, and a 2-of-2 committee never formed its claim key (PR #306 CI, 2 of 8 shards).
import { test } from 'node:test';
import { keyEpochSlotAt } from '../src/key-epochs.js';
import assert from 'node:assert/strict';

import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { feldmanGroup, tweakPoint } from '../src/curve.js';
import { encodeContribution } from '../../arena-protocol/src/dkg.js';
import { HOSTED } from './plugins/hosted.js';

const curve = { ...feldmanGroup, tweakPoint };

async function twoSeats() {
  const seats = [];
  for (let i = 0; i < 2; i++) seats.push(await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, funded: () => true, poolCurve: curve }));
  for (const s of seats) s.dkg.peers = seats.filter((o) => o !== s).map((o) => `http://127.0.0.1:${o.port}`);
  const nodes = seats.map((s) => s.round.pubkey);
  // every putEpoch that stores a seat's own deal
  const minePuts = seats.map((s) => {
    const puts = [];
    const put = s.round.putEpoch.bind(s.round);
    s.round.putEpoch = (row) => { if (row && row.mine) puts.push(Buffer.from(row.mine).toString('hex')); return put(row); };
    return puts;
  });
  return { seats, nodes, minePuts, close: () => Promise.all(seats.map((s) => s.close())) };
}

/** The lines console.log writes while `fn` runs. */
async function logsOf(fn) {
  const lines = [];
  const was = console.log;
  console.log = (...a) => { lines.push(a.join(' ')); was(...a); };
  try { await fn(); } finally { console.log = was; }
  return lines;
}

test('two overlapping deal() calls of one seat for one epoch make one deal', async () => {
  const c = await twoSeats();
  try {
    const [a] = c.seats;
    const [one, two] = await Promise.all([a.dkg.deal(c.nodes), a.dkg.deal(c.nodes)]);
    assert.equal(one.ok, true, one.why);
    assert.equal(two.ok, true, two.why);
    assert.equal(Buffer.from(encodeContribution(two.contribution)).toString('hex'), Buffer.from(encodeContribution(one.contribution)).toString('hex'),
      'the second call got another deal');
    assert.equal(c.minePuts[0].length, 1, 'the seat stored its own deal more than once');
    const after = await a.dkg.deal(c.nodes);
    assert.equal(after.again, true, 'a call after the deal is made reads the stored one');
    assert.equal(Buffer.from(encodeContribution(after.contribution)).toString('hex'), c.minePuts[0][0]);
    assert.equal(c.minePuts[0].length, 1);
  } finally { await c.close(); }
});

test('two overlapping run() calls of one seat: its peer holds one deal of it and logs no double deal', async () => {
  const c = await twoSeats();
  try {
    const [a, b] = c.seats;
    const lines = await logsOf(async () => {
      await b.dkg.run(c.nodes);                                       // b knows the epoch, so it takes a's deals
      await Promise.all([a.dkg.run(c.nodes), a.dkg.run(c.nodes)]);    // the fixture's run beside the seat's own claim-key loop
      await b.dkg.run(c.nodes);
      await a.dkg.run(c.nodes);
    });
    assert.deepEqual(lines.filter((l) => l.includes('signed two different deals')), []);
    assert.equal(c.minePuts[0].length, 1, 'seat a stored its own deal more than once');
    const ofA = b.round.contributionsOf(b.dkg.epochFor(c.nodes).epochId).filter((r) => Buffer.from(r.dealer).equals(Buffer.from(a.round.pubkey)));
    assert.equal(ofA.length, 1);
    assert.equal(Buffer.from(ofA[0].bytes).toString('hex'), c.minePuts[0][0], 'b holds another deal of a than a stored');
  } finally { await c.close(); }
});

// A SEAT'S TWO CLAIM-KEY LOOPS OF ONE EPOCH (kanban #7579): a loop is locked on the epoch it started with, but deal() takes the newest - so a
// loop of epoch 0 still running when the seat joins epoch 1 deals epoch 1 beside that epoch's own loop.
test('overlapping deal() calls share one deal per epoch: the members named in another order, and an epoch opened while the older one is dealt', async () => {
  const c = await twoSeats();
  try {
    const [a] = c.seats;
    const older = a.dkg.deal(c.nodes);                                            // epoch 0, in flight
    const slot = keyEpochSlotAt(Date.now());                                      // kanban #6202 (ruling 22024): only the running slot's epoch is read
    assert.equal(a.dkg.openKeyEpoch(c.nodes, slot.keyEpoch, slot.clockMs).ok, true);
    const newer = await Promise.all([a.dkg.deal([...c.nodes].reverse()), a.dkg.deal(c.nodes)]);   // the new loop and the old one's next run
    const bytes = newer.map((d) => Buffer.from(encodeContribution(d.contribution)).toString('hex'));
    assert.equal(bytes[1], bytes[0], 'two deals of one seat for the newer epoch');
    const [first, second] = [await older, newer[0]].map((d) => Buffer.from(d.contribution.epochId).toString('hex'));
    assert.notEqual(second, first, 'the newer epoch is dealt for itself, not answered with the older deal');
    assert.equal(c.minePuts[0].length, 2, 'one stored deal for each of the two epochs');
  } finally { await c.close(); }
});

test('a deal() that fails leaves nothing in flight: both overlapping callers get the failure and the next call deals', async () => {
  const c = await twoSeats();
  try {
    const [a] = c.seats;
    const random = a.dkg.random;
    let failed = false;
    a.dkg.random = (n) => { if (failed) return random(n); failed = true; throw new Error('random source failed'); };
    const both = await Promise.allSettled([a.dkg.deal(c.nodes), a.dkg.deal(c.nodes)]);
    assert.deepEqual(both.map((r) => r.reason?.message), ['random source failed', 'random source failed']);
    const next = await a.dkg.deal(c.nodes);
    assert.equal(next.ok, true, next.why);
    assert.equal(c.minePuts[0].length, 1);
  } finally { await c.close(); }
});

// no peer runs here: a peer's relay of this seat's signed deal would bring it back too, but only if a peer holds it and has not relayed it yet
test('a seat whose own deal was stored but not taken takes it on its next deal()', async () => {
  const c = await twoSeats();
  try {
    const [a] = c.seats;
    const remember = a.round.rememberContribution.bind(a.round);
    let failed = false;
    a.round.rememberContribution = (row) => { if (failed) return remember(row); failed = true; throw new Error('disk I/O error'); };
    await assert.rejects(a.dkg.deal(c.nodes), /disk I\/O error/);
    const next = await a.dkg.deal(c.nodes);
    assert.equal(next.again, true);
    const own = a.round.contributionsOf(a.dkg.epochFor(c.nodes).epochId).filter((r) => Buffer.from(r.dealer).equals(Buffer.from(a.round.pubkey)));
    assert.deepEqual(own.map((r) => Buffer.from(r.bytes).toString('hex')), c.minePuts[0]);
  } finally { await c.close(); }
});
