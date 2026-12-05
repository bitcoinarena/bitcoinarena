// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4095 (state audit wf1489 sm1 census-1, spec ruling #4440 comment 13211): a paying round's claim key is live or VOID by the
// attempt it formed in, the same at every seat - not by the local moment each seat kept its share. Before, a member that signed attempt 0
// in the proposer's push but missed its second push (the t SIGNs) kept its share on its next run, past the cut-off (entry close - 30 s),
// and held the SAME key VOID that six seats held live: POST /lock refused at one seat, taken at the others. The rule counts from a fixed
// activation (CLAIM_KEY_ATTEMPT_CLOCK_FROM_MS, 2026-12-14 12:00Z) every seat names; before it the old rule holds.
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
const CUT = A.DKG_VOID_BEFORE_ENTRY_CLOSE_MS;
const FROM = A.CLAIM_KEY_ATTEMPT_CLOCK_FROM_MS ?? Date.UTC(2026, 11, 14, 12, 0, 0);
// server.js claimKeyVoid's verdict (the base before #4095 had only the local-time rule)
const formedLate = A.claimKeyFormedLate || (({ entryCloseMs, formedAtMs }) => formedAtMs !== null && formedAtMs >= entryCloseMs - CUT);

function committee(startMs) {
  const clock = { now: startMs };
  const dkgs = [];
  const net = { reach: () => true };
  const fetcherOf = (from) => async (url, o = {}) => {
    const u = new URL(url); const i = Number(u.hostname.slice(1)); const method = o.method || 'GET';
    if (!net.reach(from, i, u.pathname, method)) return new Response('no answer', { status: 503 });
    const d = dkgs[i];
    const epoch = fromHex(u.searchParams.get('epoch'));
    if (u.pathname === '/dkg' && method === 'POST') { const r = await d.accept(new Uint8Array(o.body)); return r.ok ? new Response('ok') : new Response(r.why, { status: 409 }); }
    if (u.pathname === '/dkg') { const held = d.round.epoch(epoch); return held && held.mine ? new Response(held.mine) : new Response('none', { status: 404 }); }
    if (u.pathname === '/dkg-attempts' && method === 'POST') { const a = await d.answerProposal(epoch, String(o.body)); return a.ok ? new Response(a.text) : new Response(a.why, { status: 409 }); }
    if (u.pathname === '/dkg-attempts') { const a = d.attemptsBytes(epoch); return a.ok ? new Response(a.text) : new Response(a.why, { status: 409 }); }
    if (u.pathname === '/dkg-agreement') { const a = d.agreementBytes(epoch); return a.ok ? new Response(a.bytes) : new Response(a.why, { status: 409 }); }
    return new Response('no such door', { status: 404 });
  };
  const opts = (i) => ({ curve, random: rand, fetcher: fetcherOf(i), qualified: true, deadlineMs: DEADLINE, windowMs: WINDOW, lateMs: LATE, now: () => clock.now });
  for (let i = 0; i < 7; i++) dkgs.push(new Dkg(new Round(openStore(':memory:'), () => clock.now), opts(i)));
  const nodes = dkgs.map((d) => d.round.pubkey);
  const byRank = nodes.map((k, i) => ({ h: toHex(k), i })).sort((a, b) => (a.h < b.h ? -1 : 1)).map((x) => x.i);
  const peersOf = (i) => dkgs.map((_, j) => `http://n${j}`).filter((_, j) => j !== i);
  return { clock, dkgs, net, nodes, byRank, peersOf, opts };
}

// a paying round: seating close now, the cut-off `cutAfterD` ms after D; X misses the proposer's second push and runs again after the cut-off
async function lateSeat(startMs, cutAfterD) {
  const c = committee(startMs);
  const { clock, dkgs, net, nodes, byRank, peersOf } = c;
  const seatingCloseMs = clock.now;
  const entryCloseMs = seatingCloseMs + DEADLINE + cutAfterD + CUT;
  const cutOff = entryCloseMs - CUT;
  const runOpts = () => ({ needed: 5, ...A.attemptTimingOf({ seatingCloseMs, entryCloseMs, begunAtMs: seatingCloseMs }) });
  const run = async (skip = new Set()) => { for (let i = 0; i < 7; i++) if (!skip.has(i)) await dkgs[i].run(nodes, peersOf(i), runOpts()); };
  await run(); await run();
  const X = byRank[6];
  const postsTo = new Map();
  net.reach = (from, to, door, method) => {
    if (door !== '/dkg-attempts') return true;
    if (from === X) return false;
    if (to === X && method === 'POST') { const n = (postsTo.get(from) || 0) + 1; postsTo.set(from, n); return n === 1; }
    return true;
  };
  clock.now = seatingCloseMs + DEADLINE;
  await run(new Set([X])); await run(new Set([X]));
  const epochId = dkgs[0].epochFor(nodes).epochId;
  assert.ok(dkgs[X].round.dkgAttempts(epochId).some((r) => r.kind === 'sign' && r.k === 0), 'X signed attempt 0 in the push');
  const early = [0, 1, 2, 3, 4, 5, 6].filter((i) => i !== X);
  for (const i of early) assert.ok(dkgs[i].signerNodeFor(nodes).ok, `seat ${i} keeps its share before the cut-off`);
  assert.equal(dkgs[X].signerNodeFor(nodes).ok, false, 'X has not kept its share yet');
  net.reach = () => true;
  clock.now = cutOff + 5000;
  assert.ok(clock.now < entryCloseMs);
  await dkgs[X].run(nodes, peersOf(X), runOpts());
  assert.ok(dkgs[X].signerNodeFor(nodes).ok, 'X keeps its share now');
  assert.equal(new Set(dkgs.map((d) => toHex(d.signerNodeFor(nodes).pool.groupPublicKey))).size, 1, 'one claim key at all seven');
  const verdict = (d) => (formedLate({ entryCloseMs, formedAtMs: d.formedAtMs(nodes),
    formedWindowEndMs: typeof d.formedWindowEndMs === 'function' ? d.formedWindowEndMs(nodes) : null }) ? 'VOID' : 'live');
  return { ...c, X, early, entryCloseMs, verdict };
}

test('#4095 after the switch: X keeps its share past the cut-off and holds the key live like the six others - after a restart too', async () => {
  const c = await lateSeat(FROM + 3600000, 22000);      // attempt 0's window [D, D + 20 s) ends by the cut-off D + 22 s
  const verdicts = c.dkgs.map((d, i) => `${i}:${c.verdict(d)}`);
  assert.deepEqual(new Set(c.dkgs.map(c.verdict)), new Set(['live']), `every seat holds the round's key live: ${verdicts.join(' ')}`);
  // X restarts after the cut-off: a fresh Dkg on its store reads the same attempt and the same clock
  const again = new Dkg(c.dkgs[c.X].round, c.opts(c.X));
  assert.equal(c.verdict(again), 'live', 'X after a restart: live');
});

test('#4095 after the switch: no attempt is begun whose window ends after the cut-off; no key - VOID at every seat', async () => {
  const c = committee(FROM + 3600000);
  const { clock, dkgs, nodes, peersOf } = c;
  const seatingCloseMs = clock.now;
  const entryCloseMs = seatingCloseMs + DEADLINE + 10000 + CUT;     // the cut-off D + 10 s: attempt 0 could not end by it
  const timing = A.attemptTimingOf({ seatingCloseMs, entryCloseMs, begunAtMs: seatingCloseMs });
  assert.equal(timing.windowsEndByMs, entryCloseMs - CUT, 'the round is under the attempt clock');
  const said = [];
  for (const at of [seatingCloseMs, seatingCloseMs, seatingCloseMs + DEADLINE, seatingCloseMs + DEADLINE + 1000, seatingCloseMs + DEADLINE + 9000]) {
    clock.now = at;
    for (let i = 0; i < 7; i++) said[i] = await dkgs[i].run(nodes, peersOf(i), { needed: 5, ...timing });
  }
  const epochId = dkgs[0].epochFor(nodes).epochId;
  for (const [i, d] of dkgs.entries()) {
    const rows = d.round.dkgAttempts(epochId).filter((r) => r.kind === 'proposal' || r.kind === 'sign');
    assert.equal(rows.length, 0, `seat ${i} proposed or signed nothing: ${rows.map((r) => `${r.kind}(${r.k})`).join(', ')}`);
    assert.equal(d.signerNodeFor(nodes).ok, false, `seat ${i} holds no key`);
    assert.equal(said[i].void, true, `seat ${i} says VOID`);
  }
  // the attempt gate: attempt 0 ends D + 20 s; allowed for a cut-off at D + 20 s, not D + 19.999 s
  assert.equal(A.attemptAllowed(0, 0, 20000, WINDOW), true);
  assert.equal(A.attemptAllowed(0, 0, 19999, WINDOW), false);
  // a key formed in no allowed attempt is VOID; one formed in an allowed attempt is live whatever the local time
  assert.equal(A.claimKeyFormedLate({ entryCloseMs: FROM + 100000, formedAtMs: FROM + 99000, formedWindowEndMs: FROM + 70000 }), false);
  assert.equal(A.claimKeyFormedLate({ entryCloseMs: FROM + 100000, formedAtMs: FROM + 1000, formedWindowEndMs: FROM + 70001 }), true);
});

test('#4095 before the switch: the old rule (the seat that kept its share past the cut-off holds the key VOID), so a mixed roll never splits', async () => {
  const c = await lateSeat(FROM - 86400000, 22000);
  assert.equal(c.verdict(c.dkgs[c.X]), 'VOID', 'X: VOID by its local write time, as every seat on the old code decides');
  for (const i of c.early) assert.equal(c.verdict(c.dkgs[i]), 'live', `seat ${i}: live`);
  assert.equal(A.attemptTimingOf({ seatingCloseMs: 1000, entryCloseMs: FROM - 1, begunAtMs: 2000 }).windowsEndByMs, undefined, 'no attempt clock before it');
  // the env moves the instant (the same at every seat)
  assert.equal(A.claimKeyAttemptClockFromMs({ ARENA_CLAIM_KEY_ATTEMPT_CLOCK_FROM_MS: '5' }), 5);
  assert.equal(A.claimKeyAttemptClockFromMs({}), Date.UTC(2026, 11, 14, 12, 0, 0));
});
