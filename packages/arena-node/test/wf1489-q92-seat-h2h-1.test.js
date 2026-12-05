// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 q92-seat-h2h 1 (angle: ONE MALICIOUS SEAT): ONE SEAT'S SIGNED, FLIPPED RESULT TIES THE HONEST SEAT'S OWN, AND THE TIE IS BROKEN BY
// node_pubkey ORDER - THE MATCH RECORD IS KEPT FLIPPED FOR GOOD.
// match.js agreedResult tallies every result the seat holds for an entry (its own and the peers' gathered ones) and takes the first of the
// highest count; round.results lists rows ORDER BY node_pubkey, so on a 1:1 tie the result of the seat with the lower key wins. An honest
// seat X that closes first holds its own result and, after its close gather, the one of a committee seat M that signed early (the other
// honest seats have signed nothing yet). M signs a result with the real reveal record (so gather ties it to the entry) and the outcome
// swapped. A page's GET /api/round-result at X then runs matchOf, which keeps the match record (INSERT OR IGNORE, signed by X) with the
// score the wrong way, and every later round of the match continues from it. A bonded seat chooses its key, so it sorts first everywhere.
// Invariant: a seat's kept match record never takes one other seat's word over its own verdict.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';
import { lockRound, lockAndPlay, closeRound } from './lock-round-fixture.js';
import { b32, wait } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { RPS, RPS_CORE_HASH, RPS_CONFIG_HASH, RPS_GAME_ID } from './plugins/rps/index.js';
import { matchProofId } from '../../arena-protocol/src/match.js';
import { encodeLobbyName } from '../../arena-protocol/src/lobby-name.js';
import { msForTicks } from '../../arena-protocol/src/tick.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { decodePlayerResult, splitSignedResult, joinSignedResult, encodePlayerResult, resultId } from '../../arena-protocol/src/result.js';

const START_DEADLINE = 300, BLOCK_TICKS = 600;
const SPAN_MS = Number(msForTicks(2 * START_DEADLINE + BLOCK_TICKS).ms);
const ROUND = { gameId: RPS_GAME_ID, simCoreHash: RPS_CORE_HASH, configHash: RPS_CONFIG_HASH, blockTicks: BLOCK_TICKS, startDeadlineTicks: START_DEADLINE };
const ROCK = 0, SCISSORS = 2;
const ident = () => { const secret = new Uint8Array(randomBytes(32)); return { secret, key: schnorr.getPublicKey(secret) }; };
const ALICE = ident(), BOB = ident();
let k = 0x90;
const player = () => ({ name: `p${k}`, key: b32(k++), worldSecret: new Uint8Array(32), ticks: 0, words: () => [0, 0, 0, 0, 0] });
const proof = (who, rid, eid) => ({ key: toHex(who.key), sig: toHex(schnorr.sign(matchProofId({ roundId: rid, entryId: eid, identityKey: who.key }), who.secret)) });
const reveal = (r, played, move, salt, identity) => Promise.all(r.nodes.map(async (d) => {
  const x = await fetch(`http://127.0.0.1:${d.port}/reveal?entry=${toHex(played.eid)}`, { method: 'POST', body: JSON.stringify({ move, salt: toHex(salt), identity }) });
  return x.status;
}));
const resultOf = (r, d) => fetch(`http://127.0.0.1:${d.port}/api/round-result?round=${toHex(r.rid)}`).then((x) => x.json());
const scoreOf = (m) => { if (!m) return null; const alice = m.identities.indexOf(toHex(ALICE.key)); return `${m.score[alice]}:${m.score[1 - alice]}`; };

test('#1489 q92-seat-h2h-1: one seat\'s flipped result does not set the match record an honest seat keeps', async () => {
  const w = await lockRound({ serveOpts: { plugins: [NEXTBLOCK, RPS] }, round: ROUND, minScore: 2, endMs: testNow() + SPAN_MS + 40000 });
  try {
    skipTo(Number(w.c.committeeTimeMs) + 20);
    const sa = new Uint8Array(randomBytes(32)), sb = new Uint8Array(randomBytes(32));
    const a = await lockAndPlay(w, player(), { hidden: { move: ROCK, salt: sa }, noMarks: true, address: true });
    const b = await lockAndPlay(w, player(), { hidden: { move: SCISSORS, salt: sb }, noMarks: true, address: true });
    for (const d of w.nodes) for (const [played, who] of [[a, ALICE], [b, BOB]]) {
      const pk = d.round.entriesOf(w.rid).find((x) => toHex(x.entryId) === toHex(played.eid)).entry.playerPubkey;
      d.round.putLobbyName({ roundId: w.rid, playerPubkey: pk, record: encodeLobbyName({ roundId: w.rid, playerPubkey: pk, identityPubkey: who.key, atMs: 1n }), signature: new Uint8Array(64), identitySig: new Uint8Array(64), atMs: 1n });
    }
    skipTo(Number(w.c.entryCloseMs) + 500);
    await reveal(w, a, ROCK, sa, proof(ALICE, w.rid, a.eid));
    await reveal(w, b, SCISSORS, sb, proof(BOB, w.rid, b.eid));
    // X: the honest seat whose key sorts after the other; M: the other seat, the attacker (a bonded seat picks a key that sorts low)
    const [M, X] = [w.a, w.b].sort((p, q) => (toHex(p.round.pubkey) < toHex(q.round.pubkey) ? -1 : 1));
    // X closes first and signs Alice WIN (rock beats scissors), Bob LOSS
    await closeRound({ ...w, nodes: [X] }, { window: false });
    for (let i = 0; i < 40 && !(X.round.results(w.rid, a.eid).length && X.round.results(w.rid, b.eid).length); i++) await wait(100);
    // M signs, over the same reveal records, the two outcomes swapped, and serves them at GET /results (its own store)
    for (const [played, flipTo] of [[a, { outcome: 'FAILED', score: 0 }], [b, { outcome: 'DELIVERED', score: 2 }]]) {
      const own = X.round.results(w.rid, played.eid).find((r) => toHex(r.nodePubkey) === toHex(X.round.pubkey));
      const r = { ...decodePlayerResult(splitSignedResult(own.bytes).body), ...flipTo, nodePubkey: M.round.pubkey };
      const id = resultId(r);
      M.round.putResult(w.rid, played.eid, M.round.pubkey, id, joinSignedResult(encodePlayerResult(r), schnorr.sign(id, M.round.identity.secret)));
    }
    // X's gather reads its peer M (the honest others have signed nothing yet): every check passes - committee key, signature, the reveal record
    await X.verifier.gather(w.rid, a.eid);
    await X.verifier.gather(w.rid, b.eid);
    // a page reads the round at X (the RPS client asks the first seat every second): the match record is kept now
    const got = await resultOf(w, X);
    const aRow = got.players.find((p) => p.entry === toHex(a.eid));
    console.log('  FACTS q92-seat-h2h-1:', JSON.stringify({ M: toHex(M.round.pubkey).slice(0, 8), X: toHex(X.round.pubkey).slice(0, 8),
      heldAtX: X.round.results(w.rid, a.eid).length, aliceShownAtX: aRow && `${aRow.outcome}:${aRow.score}`, matchAtX: scoreOf(got.match) }));
    assert.ok(got.match, 'X keeps a match record for the round');
    assert.deepEqual({ aliceShownAtX: aRow && `${aRow.outcome}:${aRow.score}`, matchAtX: scoreOf(got.match) }, { aliceShownAtX: 'DELIVERED:2', matchAtX: '1:0' },
      'X shows and keeps the round X itself decided (Alice\'s rock beat Bob\'s scissors), not the one seat M\'s flipped word');
  } finally { await w.close(); }
});
