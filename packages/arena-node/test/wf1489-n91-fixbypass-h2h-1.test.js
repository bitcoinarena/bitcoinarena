// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 attack n91 (fix bypass, h2h-1): ON A ONE-HOST SEAT LIST, ONE SEAT ALONE SETS THE SIGNED HEAD-TO-HEAD VERDICT THE PAGE SHOWS.
// #1673 / #1825 / #2329: no seat alone says the signed result - every listed seat votes, one vote per host, and a host's vote is the answer most
// of its addresses give. #3829 found that on a one-host list (the live seats: tn4.../guardian-1..7) one seat alone made the shown opponent move
// in revealsOfRound, and fixed it there only (two listed addresses must name a move). ARENA_GAME.result keeps the per-host vote, and validAnswer
// (#2241) turns an honest answer that lists more than two unsigned players into null - and a null answer is no address's vote inside hostVote.
// In the reveal window an honest seat lists every entry it holds, so one lockless entry (anyone may post one, #1745; the colluding seat itself)
// makes every honest answer null, and the colluding seat's answer is the host's vote by itself: with agree = 1 its made-up signed verdict
// (Alice FAILED, Bob DELIVERED, signedBy 5) is what the page returns as the seats' signed result.
// SAFE: with the honest seats' answers in hand, one seat of a one-host list does not set the signed verdict the page shows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { lockRound, lockAndPlay } from './lock-round-fixture.js';
import { b32, wait } from './window-fixture.js';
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
const reveal = (w, p, move, s) => Promise.all(w.nodes.map((d) => fetch(`http://127.0.0.1:${d.port}/reveal?entry=${toHex(p.eid)}`,
  { method: 'POST', body: JSON.stringify({ move, salt: toHex(s) }) }).then((x) => x.status)));

const PAGE = new URL('../../../src/arena-ui/index.html', import.meta.url);
const SLICE = "async (id) => {\n          const h = readHidden().find((x) => x.roundIdHex === id);\n          // THE FIRST SECONDS AFTER THE CLOSE";
async function pageResult(roundIdHex, mineHex, answers) {
  const fs = await import('node:fs');
  const html = fs.readFileSync(PAGE, 'utf8');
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

test('wf1489-n91-fixbypass-h2h-1: one seat of a one-host list sets the signed head-to-head verdict the page shows', async () => {
  const w = await lockRound({ serveOpts: { plugins: [NEXTBLOCK, RPS] }, round: ROUND, minScore: 2, endMs: testNow() + SPAN_MS + 60000 });
  try {
    console.log('  CLOCK:', JSON.stringify({ now: testNow(), committee: Number(w.c.committeeTimeMs), close: Number(w.c.entryCloseMs) }));
    skipTo(Math.max(testNow(), Number(w.c.committeeTimeMs) + 20));
    const sa = salt(), sb = salt();
    // the colluder's lockless entry at every seat (no stake lock, no sats)
    await lockAndPlay(w, player(), { hidden: { move: PAPER, salt: salt() }, noMarks: true, only: [], stakeHeld: false, lockFirst: false });
    const alice = await lockAndPlay(w, player(), { hidden: { move: ROCK, salt: sa }, noMarks: true });
    const bob = await lockAndPlay(w, player(), { hidden: { move: SCISSORS, salt: sb }, noMarks: true });
    skipTo(Number(w.c.entryCloseMs) + 500);
    await reveal(w, alice, ROCK, sa);
    await reveal(w, bob, SCISSORS, sb);
    // THE REVEAL WINDOW, BEFORE THE DECIDE: what the honest seats answer GET /api/round-result with now
    const rid = toHex(w.rid);
    let honest;
    for (let i = 0; i < 20; i++) {
      honest = await Promise.all(w.nodes.map((d) => fetch(`http://127.0.0.1:${d.port}/api/round-result?round=${rid}`).then((x) => x.json())));
      if (honest.every((j) => (j.players || []).some((p) => p.entry === toHex(alice.eid)) && (j.players || []).some((p) => p.entry === toHex(bob.eid)))) break;
      await wait(150);
    }
    const A = toHex(alice.eid), B = toHex(bob.eid);
    // THE COLLUDING SEAT (guardian-3 of the same tunnel host): the pair, with a made-up signed verdict against Alice
    const forged = { ...honest[0], players: [
      { ...honest[0].players.find((p) => p.entry === A), outcome: 'FAILED', score: 0, signedBy: 5 },
      { ...honest[0].players.find((p) => p.entry === B), outcome: 'DELIVERED', score: 2, signedBy: 5 }] };
    const host = 'https://tn4.example';
    // CONTROL: the same honest answers without the third row - the two honest addresses outvote the colluder, no signed loss is shown
    const two = (j) => ({ ...j, players: j.players.filter((p) => p.entry === A || p.entry === B) });
    const ctl = await pageResult(rid, A, { [`${host}/guardian-1`]: two(honest[0]), [`${host}/guardian-2`]: two(honest[1]), [`${host}/guardian-3`]: forged });
    const ctlMe = ctl && Array.isArray(ctl.entries) ? ctl.entries.find((e) => e.entry === A) : null;
    assert.ok(!(ctlMe && ctlMe.outcome === 'FAILED' && ctlMe.signedBy > 0), `control: two honest addresses outvote the colluder (${JSON.stringify(ctlMe)})`);
    const shown = await pageResult(rid, A, { [`${host}/guardian-1`]: honest[0], [`${host}/guardian-2`]: honest[1], [`${host}/guardian-3`]: forged });
    const me = shown && Array.isArray(shown.entries) ? shown.entries.find((e) => e.entry === A) : null;
    console.log('  FACTS:', JSON.stringify({ honestPlayersPerSeat: honest.map((j) => j.players.length), honestSaid: honest.map((j) => j.players.map((p) => [p.entry.slice(0, 8), p.outcome, p.signedBy])),
      pageShows: shown ? (shown.entries || []).map((e) => [e.entry.slice(0, 8), e.outcome, e.score, e.signedBy]) : shown }));
    assert.ok(!(me && me.outcome === 'FAILED' && me.signedBy > 0),
      `the page shows Alice ${me ? `${me.outcome} ${me.score} signedBy ${me.signedBy}` : 'nothing'} as the seats' SIGNED verdict, on the word of guardian-3 alone `
      + `(the two honest seats list ${honest.map((j) => j.players.length).join(' / ')} unsigned players, rock beats scissors: Alice won)`);
  } finally { await w.close(); }
});
