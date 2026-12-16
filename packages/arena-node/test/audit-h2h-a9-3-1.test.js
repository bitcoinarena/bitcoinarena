// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// audit h2h-a9-3-1 (round 3, gap in #3861): BEFORE THE SEATS DECIDE, ONE LOCKLESS STRANGER ENTRY MAKES THE PAGE'S ARENA_GAME.result NULL, AND
// THE RPS CLIENT (index-v14.html refresh) NEVER REVEALS A MOVE KEPT ACROSS A RELOAD.
// The #3861 fix drops only rows signed VOID (voidOut) before validAnswer refuses a head-to-head answer of more than two players. During the
// reveal window nothing is signed yet, so every honest seat's GET /api/round-result lists three unsigned players (the stranger's lockless entry
// is in round.entriesOf), every answer is refused, result() answers null. The RPS client reveals only
// `if (held && entries.length >= players)` (rock-paper-scissors/client/index-v14.html:889), so after a reload (the hidden move is kept in the
// browser store for exactly this) it never posts the reveal: the honest player is FORFEIT and the opponent wins as lone revealer.
// SAFE: in the reveal window, with the honest pair seated, the page's result names both of them (what the client needs to reveal).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { lockRound, lockAndPlay } from './lock-round-fixture.js';
import { b32 } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { RPS, RPS_CORE_HASH, RPS_CONFIG_HASH, RPS_GAME_ID } from './plugins/rps/index.js';
import { msForTicks } from '../../arena-protocol/src/tick.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { pageFunction } from '../../arena-client/test/page-script.js';

const START_DEADLINE = 300, BLOCK_TICKS = 600;
const SPAN_MS = Number(msForTicks(2 * START_DEADLINE + BLOCK_TICKS).ms);
const ROUND = { gameId: RPS_GAME_ID, simCoreHash: RPS_CORE_HASH, configHash: RPS_CONFIG_HASH, blockTicks: BLOCK_TICKS, startDeadlineTicks: START_DEADLINE };
const ROCK = 0, PAPER = 1, SCISSORS = 2;
let k = 0x70;
const player = () => ({ name: `p${k}`, key: b32(k++), worldSecret: new Uint8Array(32), ticks: 0, words: () => [0, 0, 0, 0, 0] });
const salt = () => new Uint8Array(randomBytes(32));

const PAGE = new URL('../../../src/arena-ui/index.html', import.meta.url);
const CLIENT = new URL('../../rock-paper-scissors/client/index-v14.html', import.meta.url);
const SLICE = "async (id) => {\n          const h = readHidden().find((x) => x.roundIdHex === id);\n          // THE FIRST SECONDS AFTER THE CLOSE";
async function pageResult(roundIdHex, mineHex, answers) {
  const html = readFileSync(PAGE, 'utf8');
  const at = html.indexOf(SLICE); assert.ok(at > 0, 'the page holds ARENA_GAME.result');
  const endTxt = 'return best || none;\n        }';
  const body = html.slice(at, html.indexOf(endTxt, at) + endTxt.length);
  const nodes = Object.keys(answers);
  const fetchFn = async (url) => { const seat = String(url).split('/api/')[0]; const a = answers[seat]; if (a === undefined) return { ok: false, status: 503, json: async () => ({}) }; return { ok: true, status: 200, json: async () => a }; };
  const hidden = [{ roundIdHex, entryIdHex: mineHex, entryCloseMs: Date.now() - 60000, nodes }];
  const fn = pageFunction(PAGE, ['readHidden', 'resultsSeen', 'revealsSeen', 'game', 'provisional', 'saidProvisionally', 'checkSigned', 'fetch', 'AbortSignal', 'window'], body, '', 'return ');
  const result = fn(() => hidden, new Map(), new Map(), { manifest: { resultType: 3 } }, () => null, (id, p) => p, () => {}, fetchFn, { timeout: () => undefined }, {});
  return result(roundIdHex);
}

test('audit h2h-a9-3-1: a stranger\'s lockless entry keeps the reloaded RPS client from revealing in the reveal window', async () => {
  // the client's reveal gate this test feeds (index-v14.html refresh)
  assert.ok(readFileSync(CLIENT, 'utf8').includes('if (held && entries.length >= players && !revealing.has(id)) { revealing.add(id); A.reveal(id)'), 'the RPS client reveals only on a result naming the players');
  const w = await lockRound({ serveOpts: { plugins: [NEXTBLOCK, RPS] }, round: ROUND, minScore: 2, endMs: testNow() + SPAN_MS + 20000 });
  try {
    skipTo(Number(w.c.committeeTimeMs) + 20);
    // THE STRANGER: a handout and an entry at every seat, no stake lock anywhere, no sats
    await lockAndPlay(w, player(), { hidden: { move: PAPER, salt: salt() }, noMarks: true, only: [], stakeHeld: false, lockFirst: false });
    const alice = await lockAndPlay(w, player(), { hidden: { move: ROCK, salt: salt() }, noMarks: true });
    const bob = await lockAndPlay(w, player(), { hidden: { move: SCISSORS, salt: salt() }, noMarks: true });
    // the reveal window: entries closed, nothing decided or signed yet - Alice's tab was reloaded and its client reads the result to reveal
    skipTo(Number(w.c.entryCloseMs) + 500);
    const rid = toHex(w.rid);
    const answers = await Promise.all(w.nodes.map((d) => fetch(`http://127.0.0.1:${d.port}/api/round-result?round=${rid}`).then((x) => x.json())));
    const seatSaid = answers.map((j) => (j.players || []).map((p) => ({ e: p.entry.slice(0, 8), o: p.outcome, by: p.signedBy })));
    assert.ok(answers.every((j) => j.players.some((p) => p.entry === toHex(alice.eid)) && j.players.some((p) => p.entry === toHex(bob.eid))), `every seat holds both players: ${JSON.stringify(seatSaid)}`);
    // CONTROL: without the stranger's row the page names both players, and the client reveals
    const two = Object.fromEntries(answers.map((j, i) => [`http://s${i}`, { ...j, players: j.players.filter((p) => p.entry === toHex(alice.eid) || p.entry === toHex(bob.eid)) }]));
    const ctl = await pageResult(rid, toHex(alice.eid), two);
    assert.ok(ctl && Array.isArray(ctl.entries) && ctl.entries.length === 2, `control: the page names both players (${JSON.stringify(ctl)})`);
    const shown = await pageResult(rid, toHex(alice.eid), Object.fromEntries(answers.map((j, i) => [`http://s${i}`, j])));
    const entries = shown && Array.isArray(shown.entries) ? shown.entries : [];
    console.log('  FACTS:', JSON.stringify({ playersPerSeat: answers.map((j) => j.players.length), seatSaid, pageShows: shown }));
    assert.ok(shown && entries.length >= 2,
      `in the reveal window the page's result is ${shown === null ? 'null' : `${entries.length} entries`} (each seat lists ${answers.map((j) => j.players.length).join(' / ')} unsigned players): the RPS client's gate 'held && entries.length >= players' never calls A.reveal, Alice forfeits`);
  } finally { await w.close(); }
});
