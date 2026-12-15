// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5122: a hosted round's page says its want once (ARENA_HOSTED_LOOK) and the faucet keeps it 12 s; the player's stake comes 20-40 s
// later. The test opponent keeps reading a wanted round until its entry closes, so the bot still comes once the player's lock is at a seat.
// The owner (2026-12-15, "Nur bezahlte Runden RPS"): the bot joins paid rounds only - a free round is never entered.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { opponentWant, opponentWants, OPPONENT_WANT_MS } from '../src/faucet.js';
import { tablesToRead, WATCH_FIRST_MS, WATCH_MOST } from '../src/opponent-trigger.js';

const R = (n) => n.toString(16).padStart(64, '0');

test('a round wanted once is still read after the faucet forgot it, until its entry closes', () => {
  const wants = new Map(), watched = new Map(), t0 = 1_000_000;
  opponentWant(wants, R(1), t0);
  assert.deepEqual(tablesToRead({ wants: opponentWants(wants, t0 + 100), watched, nowMs: t0 + 100 }).map((w) => w.round), [R(1)]);
  // the page said it once: 12 s later the faucet lists nothing - the bot (before #5122) read nothing either
  const later = t0 + OPPONENT_WANT_MS + 20000;
  assert.deepEqual(opponentWants(wants, later), []);
  assert.deepEqual(tablesToRead({ wants: opponentWants(wants, later), watched, nowMs: later }).map((w) => w.round), [R(1)]);
  // its contract read: watched up to its own entry close, not a moment longer
  watched.get(R(1)).untilMs = t0 + 60000;
  assert.deepEqual(tablesToRead({ wants: [], watched, nowMs: t0 + 59999 }).map((w) => w.round), [R(1)]);
  assert.deepEqual(tablesToRead({ wants: [], watched, nowMs: t0 + 60000 }), []);
  assert.equal(watched.size, 0);
});

test('a round whose contract never reads is dropped after WATCH_FIRST_MS; fresh wants come first and once; at most WATCH_MOST kept', () => {
  const watched = new Map(), t0 = 5_000_000;
  tablesToRead({ wants: [{ round: R(2) }, { round: 'not a round' }], watched, nowMs: t0 });
  assert.deepEqual([...watched.keys()], [R(2)]);
  const rows = tablesToRead({ wants: [{ round: R(3), tapped: true }], watched, nowMs: t0 + 1000 });
  assert.deepEqual(rows.map((w) => w.round), [R(3), R(2)]);
  const again = tablesToRead({ wants: [{ round: R(2), tapped: true }], watched, nowMs: t0 + 2000 });
  assert.deepEqual(again.map((w) => w.round), [R(2), R(3)]);
  assert.equal(watched.get(R(2)).row.tapped, true);   // the newest row is the one kept
  assert.deepEqual(tablesToRead({ wants: [], watched, nowMs: t0 + WATCH_FIRST_MS + 1 }).map((w) => w.round), [R(3)]);
  const many = Array.from({ length: WATCH_MOST + 5 }, (_, i) => ({ round: R(100 + i) }));
  tablesToRead({ wants: many, watched, nowMs: t0 + 3000 });
  assert.ok(watched.size <= WATCH_MOST);
});

test('the bot reads its tables through tablesToRead and watches a round to its own close', () => {
  const src = readFileSync(new URL('../tools/rps-opponent.mjs', import.meta.url), 'utf8');
  assert.match(src, /const wants = tablesToRead\(\{ wants: /);
  assert.match(src, /x\.untilMs = Number\(k\.c\.entryCloseMs\)/);
});

test('paid rounds only: a free round is skipped before any entry decision and enter() refuses one (the owner: "Nur bezahlte Runden RPS")', async () => {
  const trigger = await import('../src/opponent-trigger.js');
  assert.equal(trigger.freeBotMayEnter, undefined);
  const src = readFileSync(new URL('../tools/rps-opponent.mjs', import.meta.url), 'utf8');
  const skip = src.indexOf('if (BigInt(k.c.stakeMsat) === 0n) { watched.delete(w.round); continue; }');
  const tap = src.indexOf("go(w, k, 'a known player tapped')"), ask = src.indexOf('/api/round-result?round=');
  assert.ok(skip > 0 && skip < tap && skip < ask, 'a free round is left before the tap path and the seats are asked');
  assert.match(src, /if \(BigInt\(c\.stakeMsat\) === 0n\) return \{ ok: false, why: 'a free round: the bot plays paid rounds only' \};/);
  assert.doesNotMatch(src, /enterFree|freeBotMayEnter|const entry = free \?/);
});

test('the bot sends the entry proof a round of protocol 40 requires (measured: every seat refused its entry without it)', () => {
  const src = readFileSync(new URL('../tools/rps-opponent.mjs', import.meta.url), 'utf8');
  assert.match(src, /const proofHeader = \{ \[ENTRY_PROOF_HEADER\]: toHex\(ed25519\.sign\(entryProofDigest\(eid\), session\)\) \};/);
  assert.match(src, /body: encodeEntryContract\(entry\), headers: proofHeader \}/);
});

test('the bot plays Rock Paper Scissors only: a want of another hosted game is skipped (measured: it locked for an Up or Down round)', async () => {
  const { gameIdsNamed } = await import('../src/opponent-trigger.js');
  const games = [{ name: 'rock-paper-scissors', id: 'F'.repeat(64) }, { name: 'rock-paper-scissors', id: 'a'.repeat(64) }, { name: 'btc-updown-15m', id: 'b'.repeat(64) },
    { name: 'rock-paper-scissors', id: 'short' }, null];
  assert.deepEqual(gameIdsNamed(games), ['f'.repeat(64), 'a'.repeat(64)]);
  assert.deepEqual(gameIdsNamed(undefined), []);
  const src = readFileSync(new URL('../tools/rps-opponent.mjs', import.meta.url), 'utf8');
  const skip = src.indexOf('if (!rpsGames.has(toHex(k.c.gameId))) { watched.delete(w.round); continue; }'), ask = src.indexOf('/api/round-result?round=');
  assert.ok(skip > 0 && ask > skip, 'the game is checked before any entry decision');
});
