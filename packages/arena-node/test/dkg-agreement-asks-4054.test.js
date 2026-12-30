// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A CLAIM KEY STUCK WAITING FOR SIGNATURES DOES NOT ASK EVERY PEER EVERY SECOND (kanban #4054).
//
// Measured 2026-12-01 on the seat host's seats (all on c5d0dd3a9): 1,350-4,200 GET /dkg-agreement a minute per seat, 47-57 % CPU. The seat logs
// name the senders: the seats' own claim-key runs that never finish - "no key after 3944 runs - 4 of the 5 members of the qualified set have
// signed it" and "no key after 1428 runs - 7 of the committee's 7 signer nodes have contributed and no qualified set this node can sign was
// proposed yet". Neither answer carried a short count, so runAgainIn ran them every second until their entry closed, and every run asked
// every peer of the committee for its signed set again - also the peers whose signed set it already held, which never changes (a seat signs
// one set per epoch, kept on disk). Now a peer's verified signed set is asked once, and a run that moved nothing backs off to 30 s (to the
// next proposer's turn at most). What a seat signs or keeps is unchanged.
//
// kanban #4056 (ruling #4055): the signed sets are gone - a round committee's key is agreed by numbered attempts, each seat serving its own
// messages at GET /dkg-attempts. The ask rule is measured on that door now: one ask per peer per run, no GET /dkg-agreement at all, and a
// run that moved nothing backs off, never past the next attempt's window.
// kanban #7820: the member whose turn it is to propose also asks each peer for its ABANDON of the attempt before, once a run, until it can propose.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { Dkg, runAgainIn } from '../src/dkg.js';
import { feldmanGroup, tweakPoint } from '../src/curve.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';

const curve = { ...feldmanGroup, tweakPoint };
const rand = (n) => new Uint8Array(randomBytes(n));
const DEADLINE = 20000, STEP = 10000;
const K5 = { needed: 5 };

/** `kinds[i]`: 'new', or 'mute' (deals and confirms, but never answers GET /dkg-agreement without kind=confirm: its signature never comes). */
function committee(kinds) {
  const clock = { now: 1_000_000 };
  const dkgs = [];
  const asks = [];                        // { from, to, kind } of every ask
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
      // the member signs its deal (kanban #4090, ruling #4353 1): only a signed deal names its dealer into an attempt's Q (ruling #4358 A)
      return held && held.mine ? new Response(held.mine, { headers: { 'x-arena-deal-sig': d.dealSigHex(epoch, toHex(d.round.pubkey)) } }) : new Response('none', { status: 404 });
    }
    if (u.pathname === '/dkg-attempts') {
      const abandon = u.searchParams.get('abandon');
      asks.push({ from, to: i, kind: method === 'POST' ? 'push' : abandon !== null ? `abandon ${abandon}` : 'attempts' });
      if (kinds[i] === 'mute') return new Response('no answer', { status: 503 });
      if (method === 'POST') { const a = await d.answerProposal(epoch, String(opts.body)); return a.ok ? new Response(a.text) : new Response(a.why, { status: 409 }); }
      const a = d.attemptsBytes(epoch, { abandon });
      return a.ok ? new Response(a.text) : new Response(a.why, { status: 409 });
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
  // in the order of their keys, the order in which the members take turns: member i proposes attempt i
  const rounds = kinds.map(() => new Round(openStore(':memory:'))).sort((a, b) => (toHex(a.pubkey) < toHex(b.pubkey) ? -1 : 1));
  rounds.forEach((round, i) => dkgs.push(new Dkg(round, { curve, random: rand, fetcher: fetcherOf(i), qualified: true,
    deadlineMs: DEADLINE, stepMs: STEP, now: () => clock.now })));
  const nodes = dkgs.map((d) => d.round.pubkey);
  const peersOf = (i) => dkgs.map((_, j) => `http://n${j}`).filter((_, j) => j !== i);
  return { dkgs, nodes, peersOf, clock, asks, kinds };
}

// eight runs reach attempt 2 at most, so of these only member 1 has a turn in them
for (const [name, kinds, me, turn] of [['no turn of its own', 'nnnnmmm', 3, false], ['its turn, the live members signed the attempt before', 'nnnnmmm', 1, true], ['its turn after a silent proposer', 'mnnnnmm', 1, true]])
  test(`a stuck committee (4 of 7 answer, ${name}): a run asks each peer for each thing once, never GET /dkg-agreement, and backs off between windows`, async () => {
    const c = committee([...kinds].map((x) => (x === 'm' ? 'mute' : 'new'))), all = c.kinds.map((_, i) => i), live = all.filter((i) => c.kinds[i] === 'new');
    for (const i of all) await c.dkgs[i].run(c.nodes, c.peersOf(i), K5);
    c.clock.now += DEADLINE + 1000;
    // the silent three dealt and are gone from here on (a seat whose door is shut but which still runs could propose a Q of 5 and push it)
    for (const i of live) await c.dkgs[i].run(c.nodes, c.peersOf(i), K5);
    let w = { waitMs: 1000 }, said;
    const waits = [], runs = [];
    for (let k = 0; k < 8; k++) {
      const before = c.asks.length;
      said = await c.dkgs[me].run(c.nodes, c.peersOf(me), K5);
      const mine = c.asks.slice(before).filter((a) => a.from === me);
      runs.push(all.filter((j) => j !== me).map((j) => mine.filter((a) => a.to === j).map((a) => a.kind).join('+')));
      w = runAgainIn(said, w); waits.push(w.waitMs);
      c.clock.now += w.waitMs;
    }
    assert.equal(said.ok, false);
    console.log(`  FACTS: member ${me}, asks per run ${runs.map((r) => [...new Set(r)].join(' | ')).join(', ')}; waits ${waits.join(',')}`);
    // on its turn also the ABANDON of the attempt before, and once it can propose, its proposal; nothing twice, and no GET /dkg-agreement
    for (const asked of runs.flat()) assert.match(asked, turn ? /^attempts(\+abandon \d+(\+push)?)?$/ : /^attempts$/, 'one ask per peer per run');
    assert.equal(runs.flat().some((x) => x.includes('abandon')), turn, 'only the member whose turn it is asks for ABANDONs');
    assert.ok(waits.every((x) => x <= 20000), 'never later than the next attempt window');
    assert.ok(waits.some((x) => x > 1000), 'a run that moved nothing waits longer');
    // the three answer again: a later attempt names them and the key forms
    c.kinds.fill('new');
    for (let r = 0; r < 12 && !said.ok; r++) {
      for (const i of all) said = await c.dkgs[i].run(c.nodes, c.peersOf(i), K5);
      said = await c.dkgs[me].run(c.nodes, c.peersOf(me), K5);
      c.clock.now += 5000;
    }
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
