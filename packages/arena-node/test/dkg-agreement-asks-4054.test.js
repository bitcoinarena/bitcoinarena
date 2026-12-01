// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A CLAIM KEY STUCK WAITING FOR SIGNATURES DOES NOT ASK EVERY PEER EVERY SECOND (kanban #4054).
//
// Measured 2026-12-01 on the Beelink seats (all on c5d0dd3a9): 1,350-4,200 GET /dkg-agreement a minute per seat, 47-57 % CPU. The seat logs
// name the senders: the seats' own claim-key runs that never finish - "no key after 3944 runs - 4 of the 5 members of the qualified set have
// signed it" and "no key after 1428 runs - 7 of the committee's 7 signer nodes have contributed and no qualified set this node can sign was
// proposed yet". Neither answer carried a short count, so runAgainIn ran them every second until their entry closed, and every run asked
// every peer of the committee for its signed set again - also the peers whose signed set it already held, which never changes (a seat signs
// one set per epoch, kept on disk). Now a peer's verified signed set is asked once, and a run that moved nothing backs off to 30 s (to the
// next proposer's turn at most). What a seat signs or keeps is unchanged.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { Dkg, runAgainIn } from '../src/dkg.js';
import { feldmanGroup, tweakPoint } from '../src/curve.js';
import { fromHex } from '../../arena-protocol/src/hash.js';

const curve = { ...feldmanGroup, tweakPoint };
const rand = (n) => new Uint8Array(randomBytes(n));
const DEADLINE = 20000, STEP = 10000;
const K5 = { needed: 5 };

/** `kinds[i]`: 'new', or 'mute' (deals and confirms, but never answers GET /dkg-agreement without kind=confirm: its signature never comes). */
function committee(kinds) {
  const clock = { now: 1_000_000 };
  const dkgs = [];
  const asks = [];                        // { from, to, kind } of every GET /dkg-agreement
  const fetcherOf = (from) => async (url, opts = {}) => {
    const u = new URL(url); const i = Number(u.hostname.slice(1)); const method = opts.method || 'GET';
    const d = dkgs[i];
    const epoch = fromHex(u.searchParams.get('epoch'));
    if (u.pathname === '/dkg' && method === 'POST') {
      const r = await d.accept(new Uint8Array(opts.body));
      return r.ok ? new Response('ok') : new Response(r.why, { status: r.asksDealer ? 202 : 409 });
    }
    if (u.pathname === '/dkg') {
      const held = d.round.epoch(epoch);
      return held && held.mine ? new Response(held.mine) : new Response('none', { status: 404 });
    }
    if (u.pathname === '/dkg-agreement') {
      const kind = u.searchParams.get('kind') || 'set';
      asks.push({ from, to: i, kind });
      if (kind === 'confirm') { const a = d.confirmationBytes(epoch); return a.ok ? new Response(a.bytes) : new Response(a.why, { status: 409 }); }
      if (kinds[i] === 'mute') return new Response('no answer', { status: 503 });
      const a = d.agreementBytes(epoch);
      return a.ok ? new Response(a.bytes) : new Response(a.why, { status: 409 });
    }
    return new Response('no such door', { status: 404 });
  };
  kinds.forEach((_, i) => dkgs.push(new Dkg(new Round(openStore(':memory:')), { curve, random: rand, fetcher: fetcherOf(i), qualified: true,
    deadlineMs: DEADLINE, stepMs: STEP, now: () => clock.now })));
  const nodes = dkgs.map((d) => d.round.pubkey);
  const peersOf = (i) => dkgs.map((_, j) => `http://n${j}`).filter((_, j) => j !== i);
  return { dkgs, nodes, peersOf, clock, asks, kinds };
}

test('a run waiting for signatures asks a peer for its signed set once, and backs off to 30 s while none arrives', async () => {
  // 7 deal; 3 of them never answer with their signed set: member 0 signs the whole committee's set, 3 peers sign it too, 4 < 5
  const c = committee(['new', 'new', 'new', 'new', 'mute', 'mute', 'mute']);
  for (let i = 0; i < 7; i++) await c.dkgs[i].run(c.nodes, c.peersOf(i), K5);
  for (let i = 0; i < 7; i++) await c.dkgs[i].run(c.nodes, c.peersOf(i), K5);
  let w = { waitMs: 1000 };
  const before = c.asks.length;
  const waits = [];
  let said;
  for (let k = 0; k < 8; k++) {
    said = await c.dkgs[0].run(c.nodes, c.peersOf(0), K5);
    w = runAgainIn(said, w); waits.push(w.waitMs);
    c.clock.now += w.waitMs;
  }
  assert.equal(said.ok, false);
  assert.match(said.why, /4 of the 7 members of the qualified set have signed it/);
  const mine = c.asks.slice(before).filter((a) => a.from === 0 && a.kind === 'set');
  const per = [1, 2, 3, 4, 5, 6].map((j) => mine.filter((a) => a.to === j).length);
  console.log(`  FACTS: 8 runs of member 0: GET /dkg-agreement per peer ${per.join(',')}; waits ${waits.join(',')}`);
  assert.deepEqual(per.slice(0, 3), [0, 0, 0], 'a peer whose signed set is held is not asked again');
  assert.ok(per.slice(3).every((n) => n === 8), 'a peer whose set is missing is asked on each run');
  assert.deepEqual(waits.slice(-3), [30000, 30000, 30000], 'nothing moved: the wait grows to 30 s');

  // one of them answers at last: the next run takes its set at once and the key forms
  c.kinds[4] = 'new';
  said = await c.dkgs[0].run(c.nodes, c.peersOf(0), K5);
  assert.equal(said.ok, true, said.why);
});

test('runAgainIn: every contribution in but no set to sign yet, or signatures missing, backs off; progress goes back to 1 s', () => {
  // n of n held, no proposal this node can sign: the next proposer's turn caps the wait
  let w = runAgainIn({ ok: false, have: 7, of: 7, moved: 0, nextInMs: 10000 }, { waitMs: 1000, had: 7 });
  assert.equal(w.waitMs, 2000);
  w = runAgainIn({ ok: false, have: 7, of: 7, moved: 0, nextInMs: 10000 }, { waitMs: 8000, had: 7 });
  assert.equal(w.waitMs, 10000, 'not later than the next turn');
  // signatures: a new one is progress
  assert.equal(runAgainIn({ ok: false, have: 7, of: 7, agreeing: 4, moved: 0 }, { waitMs: 16000, had: 11 }).waitMs, 30000);
  assert.equal(runAgainIn({ ok: false, have: 7, of: 7, agreeing: 5, moved: 0 }, { waitMs: 16000, had: 11 }).waitMs, 1000);
  // done: no wait matters, 1 s as before
  assert.equal(runAgainIn({ ok: true }, { waitMs: 16000, had: 11 }).waitMs, 1000);
});
