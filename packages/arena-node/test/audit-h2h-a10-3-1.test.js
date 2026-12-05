// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AUDIT h2h a10 r3-1: A COPIED COMMITMENT PLAYS THE OPPONENT'S MOVE. Role (a), a modified player client with its own stake.
// The commitment is H(round || entry KEY || move || salt), and the entry key is the entry's session key - a public field of the entry (GET /entry),
// which no signature in the entry binds to the player (round.js #1597/#3825: another player key may name it). The reveal door (POST /reveal) takes
// { move, salt } with no session-key signature, and revealStands checks only that it opens the entry's own commit. So a second player copies the
// victim's sessionPubkey and commit into their own entry (their own player key, their own stake and fee lock), and after the certified lock set reads the
// victim's move and salt from GET /reveals and posts them for their own entry: it stands. The copier's move is chosen after they saw the opponent's,
// which commit/reveal exists to rule out. In RPS the mirror is a sure DRAW (the copier never loses, the honest player can never win); in any
// head-to-head game whose decide rewards matching a move it is a sure WIN.
// Safe behaviour: a reveal that opens a commitment another entry of the round named first (or that is not signed by the entry's own session key)
// does not stand for the copy: the copy FORFEITS and the honest revealer is the lone revealer (DELIVERED 2), not held to a draw.
// FIXED ON 2.0 (kanban #4381, ruling #4439): from version 40 the entry proof (#3824) refuses a copy naming the victim's session key at the door
// (wf1489-bypass-session-key-4-3824), and every reveal carries the session key's signature over (round, entry, move, salt) - here a copy under its
// own session key naming the victim's commit cannot reveal, an unsigned reveal of a 40 round is refused, and the signed honest reveal decides.
// 1.9 (below 40): accepted as it is (forced draw in RPS only), release notes.
// NOTE: the fixture builds an entry from a session SECRET; with `noMarks` nothing signed by it is ever posted - only its public key goes into the
// entry, which is exactly what the copier reads from GET /entry. The copier's commit is checked below to be byte-equal to the one GET /entry serves.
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
import { ENTRY_PROOF_VERSION } from '../../arena-protocol/src/entry-proof.js';
import * as entryProofs from '../../arena-protocol/src/entry-proof.js';
// the reveal's digest (kanban #4381); none on a tree before it - the reveals below are then sent without a proof
const revealDigest = entryProofs.revealProofDigest || null;

const START_DEADLINE = 300, BLOCK_TICKS = 600;
const SPAN_MS = Number(msForTicks(2 * START_DEADLINE + BLOCK_TICKS).ms);
const ROUND = { gameId: RPS_GAME_ID, simCoreHash: RPS_CORE_HASH, configHash: RPS_CONFIG_HASH, blockTicks: BLOCK_TICKS, startDeadlineTicks: START_DEADLINE, protocolVersion: ENTRY_PROOF_VERSION };
const ROCK = 0;
let k = 0x31;
const player = () => ({ name: `p${k}`, key: b32(k++), worldSecret: new Uint8Array(32), ticks: 0, words: () => [0, 0, 0, 0, 0] });
const url = (d, path) => `http://127.0.0.1:${d.port}${path}`;
const outcomes = (nodes, w, eid) => nodes.map((d) => [...new Set(d.round.results(w.rid, eid).map((r) => { const p = decodePlayerResult(splitSignedResult(r.bytes).body); return `${p.outcome} ${p.score}`; }))].join('|'));

const proofOf = (session, rid, eid, move, salt) => (revealDigest ? toHex(ed25519.sign(revealDigest({ roundId: rid, entryId: eid, move, salt }), session)) : undefined);
const fromHex = (h) => new Uint8Array(Buffer.from(h, 'hex'));

test('audit h2h a10 r3-1 (version 40): a copy under its own session key naming the victim\'s commit cannot reveal the victim\'s move; reveals are session-key signed', { timeout: 110000 }, async () => {
  // a FREE round of 40 (a paid one needs the named-claim lock this fixture does not make); the reveal door is the same for both. A federation whose
  // guardians run the Arena lock (LNv2 1.100), as a round of 40 asks of it
  const port = lockPort(); port.moduleVersion = async () => ({ major: 1, minor: 100 });
  const w = await lockRound({ n: 7, port, stakeMsat: 0n, serveOpts: { plugins: [NEXTBLOCK, RPS], closeAtEnd: { everyMs: 250 } }, round: ROUND, minScore: 2, endMs: testNow() + SPAN_MS + 40000 });
  try {
    skipTo(Number(w.c.committeeTimeMs) + 20);
    // THE HONEST PLAYER: rock, under a fresh session key (its entry proof signed)
    const victimSession = ed25519.utils.randomSecretKey(), victimSalt = new Uint8Array(randomBytes(32));
    const v = await lockAndPlay(w, player(), { session: victimSession, hidden: { move: ROCK, salt: victimSalt }, noMarks: true, only: [], feeLock: false });
    const served = decodeEntryContract(new Uint8Array(await (await fetch(url(w.nodes[0], `/entry?id=${toHex(v.eid)}`))).arrayBuffer()));
    // THE COPIER: their own player key, stake and fee lock, their OWN session key (the victim's cannot be proven at the door from 40) - and the victim's commit
    const copierSession = ed25519.utils.randomSecretKey();
    const a = await lockAndPlay(w, player(), { session: copierSession, commit: served.commit, noMarks: true, only: [], feeLock: false });
    assert.equal(toHex(a.entry.commit), toHex(served.commit), 'the copy names the commit GET /entry serves');
    assert.notEqual(toHex(a.entry.sessionPubkey), toHex(served.sessionPubkey), 'under its own session key');
    skipTo(Number(w.c.entryCloseMs) + 50);
    const post = async (d, eid, body) => { const r = await fetch(url(d, `/reveal?entry=${toHex(eid)}`), { method: 'POST', body: JSON.stringify(body) }); return `${r.status} ${r.status >= 300 ? (await r.text()).slice(0, 90) : ''}`.trim(); };
    // an UNSIGNED reveal of a 40 round is refused, even the honest one
    const bare = await post(w.nodes[0], v.eid, { move: ROCK, salt: toHex(victimSalt) });
    // a reveal signed by another key is refused
    const wrongKey = await post(w.nodes[0], v.eid, { move: ROCK, salt: toHex(victimSalt), proof: proofOf(copierSession, w.rid, v.eid, ROCK, victimSalt) });
    // the honest player's signed reveal, at every seat
    const vr = await Promise.all(w.nodes.map((d) => post(d, v.eid, { move: ROCK, salt: toHex(victimSalt), proof: proofOf(victimSession, w.rid, v.eid, ROCK, victimSalt) })));
    // the copier reads the victim's move and salt and posts them for their own entry, signed by their own key
    const pub = await (await fetch(url(w.nodes[0], `/reveals?round=${toHex(w.rid)}`))).json();
    const seen = (pub.reveals || []).find((r) => r.entry === toHex(v.eid));
    assert.ok(seen, 'the victim\'s reveal is public');
    const ar = await Promise.all(w.nodes.map((d) => post(d, a.eid, { move: seen.move, salt: seen.salt, proof: proofOf(copierSession, w.rid, a.eid, seen.move, fromHex(seen.salt)) })));
    await closeRound(w);
    let got;
    for (const until = Date.now() + 20000; Date.now() < until; await wait(250)) {
      got = { victim: outcomes(w.nodes, w, v.eid), copier: outcomes(w.nodes, w, a.eid) };
      if ([...got.victim, ...got.copier].every((x) => x)) break;
    }
    console.log('  FACTS:', JSON.stringify({ bare, wrongKey, victimReveal: vr, servedProof: !!seen.proof, copierReveal: ar, results: got }));
    assert.match(bare, /^403/, `an unsigned reveal of a version-40 round was taken: ${bare}`);
    assert.match(wrongKey, /^403/, `a reveal signed by another key was taken: ${wrongKey}`);
    for (const s of vr) assert.match(s, /^20[01]/, `the honest signed reveal was refused: ${JSON.stringify(vr)}`);
    assert.equal(seen.proof, proofOf(victimSession, w.rid, v.eid, ROCK, victimSalt), 'GET /reveals serves the reveal\'s session-key signature');
    for (const s of ar) assert.ok(!/^20[01]/.test(s), `a seat took the victim's move and salt as the copy's reveal: ${JSON.stringify(ar)}`);
    for (const per of got.victim) assert.equal(per, 'DELIVERED 2', `the honest revealer was not the round's winner: ${JSON.stringify(got)}`);
  } finally { await w.close(); }
});
