// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// RPS v16's FROZEN CLIENT CANNOT SIGN ITS REVEAL (kanban #4885, live 2026-12-13 05:44Z): two players of a version-40 round of Rock Paper Scissors v16
// (8842175c...) revealed through the signed hosted client, whose frozen library sends a bare { move, salt } (#4736); every seat answered 403 and
// both entries FORFEITed. The 12-14 days were posted with v16 before v17 could be. A round of a game named in UNSIGNED_REVEAL_GAMES takes an
// unsigned reveal at the door and carries it from a peer, as a round below 40; a reveal that carries a proof is still held to it; the copy attack
// stays closed by the entry proof and the session-key-bound commitment; a round of any other game is unchanged (audit-h2h-a10-3-1).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { ed25519 } from '@noble/curves/ed25519.js';
import { lockRound, lockAndPlay, closeRound } from './lock-round-fixture.js';
import { lockPort } from './lock-fixture.js';
import { b32, wait } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { RPS, RPS_CORE_HASH, RPS_CONFIG_HASH, RPS_GAME_ID } from './plugins/rps/index.js';
import { decodePlayerResult, splitSignedResult } from '../../arena-protocol/src/result.js';
import { decodeEntryContract } from '../../arena-protocol/src/contracts.js';
import { msForTicks } from '../../arena-protocol/src/tick.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { ENTRY_PROOF_VERSION, revealProofNeeded, UNSIGNED_REVEAL_GAMES } from '../../arena-protocol/src/entry-proof.js';

const START_DEADLINE = 300, BLOCK_TICKS = 600;
const SPAN_MS = Number(msForTicks(2 * START_DEADLINE + BLOCK_TICKS).ms);
const ROUND = { gameId: RPS_GAME_ID, simCoreHash: RPS_CORE_HASH, configHash: RPS_CONFIG_HASH, blockTicks: BLOCK_TICKS, startDeadlineTicks: START_DEADLINE, protocolVersion: ENTRY_PROOF_VERSION };
const ROCK = 0, SCISSORS = 2;
let k = 0x51;
const player = () => ({ name: `p${k}`, key: b32(k++), worldSecret: new Uint8Array(32), ticks: 0, words: () => [0, 0, 0, 0, 0] });
const url = (d, path) => `http://127.0.0.1:${d.port}${path}`;
const outcomes = (nodes, w, eid) => nodes.map((d) => [...new Set(d.round.results(w.rid, eid).map((r) => { const p = decodePlayerResult(splitSignedResult(r.bytes).body); return `${p.outcome} ${p.score}`; }))].join('|'));

test('#4885 the rule: only a listed game\'s round of 40 skips the proof, and only when none is given', () => {
  const v16 = new Uint8Array(Buffer.from(UNSIGNED_REVEAL_GAMES[0], 'hex'));
  assert.equal(UNSIGNED_REVEAL_GAMES[0], '8842175c7ff0a02d32f20686f50fc847f5d1dba2dd55729eca45c0d78f138ccf', 'RPS v16, the signed game id');
  assert.equal(revealProofNeeded({ protocolVersion: 40, gameId: v16 }, undefined), false);
  assert.equal(revealProofNeeded({ protocolVersion: 40, gameId: v16 }, null), false);
  assert.equal(revealProofNeeded({ protocolVersion: 40, gameId: v16 }, 'ab'), true, 'a proof given is held to');
  assert.equal(revealProofNeeded({ protocolVersion: 40, gameId: new Uint8Array(32).fill(1) }, undefined), true, 'any other game: signed');
  assert.equal(revealProofNeeded({ protocolVersion: 39, gameId: new Uint8Array(32).fill(1) }, undefined), false, 'below 40 as before');
});

test('#4885 a listed game\'s round of 40: both bare reveals stand (one at one seat only, carried), the winner wins, no FORFEIT; the copy still cannot reveal', { timeout: 110000 }, async () => {
  const port = lockPort(); port.moduleVersion = async () => ({ major: 1, minor: 100 });
  const w = await lockRound({ n: 7, port, stakeMsat: 0n, serveOpts: { plugins: [NEXTBLOCK, RPS], closeAtEnd: { everyMs: 250 }, unsignedRevealGames: [toHex(RPS_GAME_ID)] }, round: ROUND, minScore: 2, endMs: testNow() + SPAN_MS + 40000 });
  try {
    skipTo(Number(w.c.committeeTimeMs) + 20);
    const aSession = ed25519.utils.randomSecretKey(), aSalt = new Uint8Array(randomBytes(32));
    const a = await lockAndPlay(w, player(), { session: aSession, hidden: { move: ROCK, salt: aSalt }, noMarks: true, only: [], feeLock: false });
    const bSession = ed25519.utils.randomSecretKey(), bSalt = new Uint8Array(randomBytes(32));
    const b = await lockAndPlay(w, player(), { session: bSession, hidden: { move: SCISSORS, salt: bSalt }, noMarks: true, only: [], feeLock: false });
    const served = decodeEntryContract(new Uint8Array(await (await fetch(url(w.nodes[0], `/entry?id=${toHex(a.eid)}`))).arrayBuffer()));
    skipTo(Number(w.c.entryCloseMs) + 50);
    const post = async (d, eid, body) => { const r = await fetch(url(d, `/reveal?entry=${toHex(eid)}`), { method: 'POST', body: JSON.stringify(body) }); return `${r.status} ${r.status >= 300 ? (await r.text()).slice(0, 90) : ''}`.trim(); };
    // a proof given is still checked: one by another key is refused
    const wrongKey = await post(w.nodes[0], a.eid, { move: ROCK, salt: toHex(aSalt), proof: toHex(ed25519.sign(new Uint8Array(32), bSession)) });
    // A reveals bare at ONE seat only (the others carry it from its GET /reveals); B bare at every seat
    const ar = await post(w.nodes[0], a.eid, { move: ROCK, salt: toHex(aSalt) });
    const br = await Promise.all(w.nodes.map((d) => post(d, b.eid, { move: SCISSORS, salt: toHex(bSalt) })));
    // B's own reveal of A's move and salt for B's entry does not open B's commitment (it binds B's session key)
    const copy = await post(w.nodes[1], b.eid, { move: ROCK, salt: toHex(aSalt) });
    await closeRound(w);
    let got;
    for (const until = Date.now() + 25000; Date.now() < until; await wait(250)) {
      got = { a: outcomes(w.nodes, w, a.eid), b: outcomes(w.nodes, w, b.eid) };
      if ([...got.a, ...got.b].every((x) => x)) break;
    }
    console.log('  FACTS:', JSON.stringify({ wrongKey, ar, br, copy, servedCommitIsA: toHex(served.commit) === toHex(a.entry.commit), results: got }));
    assert.match(wrongKey, /^403/, `a reveal with another key's proof was taken: ${wrongKey}`);
    assert.match(ar, /^20[01]/, `A's bare reveal was refused: ${ar}`);
    for (const s of br) assert.match(s, /^20[01]/, `B's bare reveal was refused: ${JSON.stringify(br)}`);
    assert.ok(!/^20[01]/.test(copy), `a seat took A's move and salt as B's reveal: ${copy}`);
    for (const per of got.a) assert.match(per, /^DELIVERED/, `A (rock) did not win at every seat: ${JSON.stringify(got)}`);
    for (const per of [...got.a, ...got.b]) assert.ok(!/FORFEIT/.test(per), `an entry FORFEITed: ${JSON.stringify(got)}`);
    assert.notDeepEqual(got.a, got.b, 'rock beats scissors: A and B are not booked alike');
  } finally { await w.close(); }
});
