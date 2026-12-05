// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 r51 gossip-1: POST /dkg-attempts (answerProposal) runs finishAttempts with the pushed bundle as the ONLY bundle, and its
// self-declared, unsigned `from` makes the member "answered" (ruling 4). A stranger's one push {from: <a member that is down>} before the
// proposer's own run makes the honest proposer put the down member in Q - and sign it. Safe: a 3-member committee (t = 2) with one member
// down forms its claim key between the two live members, a stranger's push or not.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { Dkg } from '../src/dkg.js';
import * as A from '../src/dkg-attempts.js';
import { feldmanGroup, tweakPoint } from '../src/curve.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';

const curve = { ...feldmanGroup, tweakPoint };
const rand = (n) => new Uint8Array(randomBytes(n));
const DEADLINE = 30000, WINDOW = 20000, LATE = 10000;

function committee(size = 3) {
  const clock = { now: 1_000_000 };
  const dkgs = [];
  const dead = new Set();
  const fetcherOf = () => async (url, o = {}) => {
    const u = new URL(url); const i = Number(u.hostname.slice(1)); const method = o.method || 'GET';
    if (dead.has(i)) return new Response('no answer', { status: 503 });
    const d = dkgs[i];
    const epoch = fromHex(u.searchParams.get('epoch'));
    if (u.pathname === '/dkg' && method === 'POST') {
      const r = await d.accept(new Uint8Array(o.body));
      return r.ok ? new Response('ok') : new Response(r.why, { status: r.asksDealer ? 202 : 409 });
    }
    if (u.pathname === '/dkg') {
      const held = d.round.epoch(epoch);
      // the member signs its deal (kanban #4090, ruling #4353 1): since #4251 (e2080779f, ruling #4358 A) only a signed deal names its dealer
      // into an attempt's Q - unsigned, no attempt formed and the control itself was red (kanban #3919)
      return held && held.mine ? new Response(held.mine, { headers: { 'x-arena-deal-sig': d.dealSigHex(epoch, toHex(d.round.pubkey)) } }) : new Response('none', { status: 404 });
    }
    if (u.pathname === '/dkg-attempts' && method === 'POST') {
      const a = await d.answerProposal(epoch, String(o.body));
      return a.ok ? new Response(a.text) : new Response(a.why, { status: 409 });
    }
    if (u.pathname === '/dkg-attempts') {
      const a = d.attemptsBytes(epoch, { abandon: u.searchParams.has('abandon') ? u.searchParams.get('abandon') : null });
      return a.ok ? new Response(a.text) : new Response(a.why, { status: 409 });
    }
    return new Response('no such door', { status: 404 });
  };
  for (let i = 0; i < size; i++) dkgs.push(new Dkg(new Round(openStore(':memory:')), { curve, random: rand, fetcher: fetcherOf(i), qualified: true,
    deadlineMs: DEADLINE, windowMs: WINDOW, lateMs: LATE, now: () => clock.now }));
  const nodes = dkgs.map((d) => d.round.pubkey);
  const peersOf = (i) => dkgs.map((_, j) => `http://n${j}`).filter((_, j) => j !== i);
  const said = [];
  const optsOf = { needed: 2, seatingCloseMs: clock.now + 60000 };
  const runOne = async (i) => { if (!dead.has(i)) said[i] = await dkgs[i].run(nodes, peersOf(i), optsOf); };
  const runAll = async () => { for (let i = 0; i < size; i++) await runOne(i); };
  const epoch = () => dkgs[0].epochFor(nodes).epochId;
  const indexOf = (key) => nodes.findIndex((k) => toHex(k) === toHex(key));
  return { dkgs, nodes, clock, dead, runOne, runAll, said, epoch, indexOf, D: optsOf.seatingCloseMs + DEADLINE };
}
const holders = (c) => c.dkgs.filter((d, i) => !c.dead.has(i) && d.signerNodeFor(c.nodes).ok).length;

async function play(attack) {
  const c = committee();
  await c.runAll(); await c.runAll();                        // all three dealt before D
  const S = c.dkgs[0].round.epoch(c.epoch()).signerNodes;
  const down = c.indexOf(A.proposerOf(S, 2));                // the proposer of attempt 2 goes down after dealing
  c.dead.add(down);
  for (let k = 0; k < 8 && holders(c) < 2; k++) {
    c.clock.now = c.D + A.attemptStartMs(k, WINDOW) + 500;
    const P = c.indexOf(A.proposerOf(S, k));
    if (attack && P !== down) {
      const H = [0, 1, 2].find((i) => i !== P && i !== down);
      await c.runOne(H);                                    // H abandons k-1 in its run of window k
      // THE STRANGER: H's public ABANDON(k-1) (the proof), and `from` = the member that is down
      const hb = JSON.parse(c.dkgs[H].attemptsBytes(c.epoch()).text);
      const msgs = hb.messages.filter((m) => { const x = A.decodeAttemptMessage(m); return x.kind === 'abandon' && x.k === k - 1; });
      const push = JSON.stringify({ from: toHex(c.nodes[down]), messages: msgs, dealings: [] });
      await c.dkgs[P].answerProposal(c.epoch(), push);
    }
    for (let s = 0; s < 4; s++) { await c.runAll(); await c.runAll(); c.clock.now += 3000; }
  }
  return { c, down };
}

test('control: one member of three down, the two live members form the claim key', async () => {
  const { c } = await play(false);
  assert.equal(holders(c), 2);
});

test('a stranger\'s POST /dkg-attempts naming a down member as `from` does not keep the two live members from their claim key', async () => {
  const { c, down } = await play(true);
  const why = c.said.filter((s, i) => i !== down && s && !s.ok).map((s) => s.why)[0];
  assert.equal(holders(c), 2, `both live members hold the claim key after 8 attempts (got ${holders(c)}; ${why})`);
});
