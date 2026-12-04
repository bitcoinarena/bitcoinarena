// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 r80 h2h-1: TWO COLLUDING SEATS' UNSIGNED "I DO NOT HOLD IT" VOIDS THE WINNER'S CERTIFIED ENTRY AT EVERY HONEST SEAT.
// Roles: two seats of 7 (5 and 6) and a colluding player A. Protocol 33 (certified lock set). The honest player B's entry missed one honest
// seat (seat 4: down or refusing while B entered - the attacker picks a round where that happened). Both players lock well before the close;
// the lock set {A, B} is certified by the threshold. After the reveals - so the colluders already know A lost - seats 5 and 6 answer
// GET /api/round-result without B. membersKnown -> lookAtMembers counts an unsigned view as a lacking seat: B is "lacked" by 3 > slots - needed
// = 2, so every honest seat holding B records it ENTRY_VOID below-threshold (and seat 4 never takes it). The h2h decide then plays only A: fewer
// entries than players, every entry VOID - the loser's stake comes back and the winner is not paid.
// Safe behaviour: an entry the round's certified lock set names (threshold-signed) is not voided on two seats' unsigned views; B is played,
// the honest seats sign B's WIN (5 of 7, the threshold, without the colluders). Control (no lie): all 7 seats sign B DELIVERED 2, A FAILED.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { lockRound, lockAndPlay, closeRound } from './lock-round-fixture.js';
import { b32, wait } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { RPS, RPS_CORE_HASH, RPS_CONFIG_HASH, RPS_GAME_ID } from './plugins/rps/index.js';
import { decodePlayerResult, splitSignedResult } from '../../arena-protocol/src/result.js';
import { msForTicks } from '../../arena-protocol/src/tick.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { DISJOINT_RULES_VERSION } from '../../arena-protocol/src/constants.js';

const START_DEADLINE = 300, BLOCK_TICKS = 600;
const SPAN_MS = Number(msForTicks(2 * START_DEADLINE + BLOCK_TICKS).ms);
const ROUND = { gameId: RPS_GAME_ID, simCoreHash: RPS_CORE_HASH, configHash: RPS_CONFIG_HASH, blockTicks: BLOCK_TICKS, startDeadlineTicks: START_DEADLINE, protocolVersion: DISJOINT_RULES_VERSION };
const ROCK = 0, SCISSORS = 2;
const player = (name, k) => ({ name, key: b32(k), worldSecret: new Uint8Array(32), ticks: 0, words: () => [0, 0, 0, 0, 0] });
const signed = (d, w, eid) => d.round.results(w.rid, eid).filter((r) => toHex(r.nodePubkey) === toHex(d.round.pubkey))
  .map((r) => { const p = decodePlayerResult(splitSignedResult(r.bytes).body); return `${p.outcome} ${p.score}`; });
const reveal = (w, played, move, salt, seats) => Promise.all(seats.map((d) => fetch(`http://127.0.0.1:${d.port}/reveal?entry=${toHex(played.eid)}`,
  { method: 'POST', body: JSON.stringify({ move, salt: toHex(salt) }) }).then((r) => r.status)));
const shutDoor = (d, playerKey) => {
  const real = d.round.enter;
  d.round.enter = function (contract, ...more) {
    if (!more.length && toHex(contract.playerPubkey) === toHex(playerKey)) throw new Error('entry refused: seat busy');
    return real.call(this, contract, ...more);
  };
};
const lockSetAt = async (d, w) => (await fetch(`http://127.0.0.1:${d.port}/lock-set?round=${toHex(w.rid)}`)).json();

test('wf1489-r80-h2h-1: two colluding seats hide the winner from their GET /api/round-result and every honest seat voids his certified entry', { timeout: 115000 }, async () => {
  const w = await lockRound({ n: 7, serveOpts: { plugins: [NEXTBLOCK, RPS], closeAtEnd: { everyMs: 250 } }, round: ROUND, minScore: 2, endMs: testNow() + SPAN_MS + 40000 });
  try {
    skipTo(Number(w.c.committeeTimeMs) + 20);
    const sa = new Uint8Array(randomBytes(32)), sb = new Uint8Array(randomBytes(32));
    const a = await lockAndPlay(w, player('colluder', 0x71), { hidden: { move: SCISSORS, salt: sa }, noMarks: true, address: true });
    shutDoor(w.nodes[4], b32(0x72));
    const b = await lockAndPlay(w, player('honest', 0x72), { hidden: { move: ROCK, salt: sb }, noMarks: true, address: true, unreached: [4] });
    await wait(2500);
    const close = Number(w.c.entryCloseMs);
    skipTo(close + 1);
    const until = Date.now() + 9000;
    let sets = [];
    for (;;) { sets = await Promise.all(w.nodes.map((d) => lockSetAt(d, w))); if (sets.filter((s) => s.certificate).length >= 5 || Date.now() > until) break; await wait(100); }
    const cert = sets.find((s) => s.certificate && s.entries);
    assert.ok(cert && cert.entries.includes(toHex(b.eid)) && cert.entries.includes(toHex(a.eid)), `precondition: {A, B} certified - ${JSON.stringify(sets.map((s) => s.entries || s.void || null))}`);
    skipTo(close + 600);
    // the colluding seats leave B out of their GET /api/round-result (their own store's entry list). Set before the reveals (kanban #4130): the
    // last reveal closes the round at once, so a lie set after it raced the honest seats' membership look; A's reveal already tells them A's move
    for (const d of [w.nodes[5], w.nodes[6]]) {
      const real = d.round.entriesOf.bind(d.round);
      d.round.entriesOf = (rid, ...more) => real(rid, ...more).filter(({ entryId }) => toHex(entryId) !== toHex(b.eid));
    }
    console.log('  reveal A', (await reveal(w, a, SCISSORS, sa, w.nodes)).join(','), 'reveal B', (await reveal(w, b, ROCK, sb, w.nodes)).join(','));
    await closeRound(w);
    const facts = w.nodes.map((d, i) => { const v = d.round.entryVoid(b.eid); return { seat: i, b: signed(d, w, b.eid), a: signed(d, w, a.eid), bVoid: v ? v.evidenceKind : null }; });
    console.log('  FACTS:', JSON.stringify(facts));
    const voidedAtHonest = facts.slice(0, 4).filter((f) => f.bVoid === 'below-threshold').map((f) => f.seat);
    assert.deepEqual(voidedAtHonest, [], `honest seats ${voidedAtHonest} voided B's certified entry on two colluding seats' unsigned views`);
    const winners = facts.filter((f) => f.b.includes('DELIVERED 2')).length;
    assert.ok(winners >= 5, `only ${winners} of 7 seats signed B's WIN (DELIVERED 2): the round A lost goes VOID and A's stake comes back`);
  } finally { await w.close(); }
});
