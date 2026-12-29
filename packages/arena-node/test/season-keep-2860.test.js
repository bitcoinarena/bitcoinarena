// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #2860 (the owner's playtest 2026-11-15: RPS orders timed out at test-host load ~28): a seat's profile had seasonRounds + signSeason at ~9 %
// and GET /season-rounds and /season in its [lag] lines - every seat asks every other for its season rounds, and the 30 s keep re-read the store
// and signed every round twice a minute per query. Kept 5 minutes now: an ask 4 minutes later is the same bytes from the keep, one 6 minutes
// later is read and signed again. Date is moved with node:test's mock timers.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { execFile } from 'node:child_process';
import { ServerResponse } from 'node:http';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve } from '../src/server.js';
import { openStore } from '../src/store.js';
import { contractFor, b32, opts } from './window-fixture.js';
import { encodeRoundContract, encodeEntryContract, roundId, entryId } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { HOSTED, NEXTBLOCK_GAME_ID } from './plugins/hosted.js';
import { SEASON_ROUND_IDS_SQL } from '../src/season-read.js';

const SEATS = [b32(0x31), b32(0x32)];
const HOUR = 3600000;

// (fixture from wf1489-a45-refute-22-s1-1.test.js)
function writeFreeRound(round, n, startMs) {
  const db = round.db;
  const contract = { ...contractFor(SEATS, 3000n, ['wss://r.example']), gameId: NEXTBLOCK_GAME_ID, stakeMsat: 0n, startTimeMs: BigInt(startMs), censusHeight: 900000 + n };
  const rid = roundId(contract);
  db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 0, ?)').run(rid, encodeRoundContract(contract), 1);
  const e = { roundId: rid, playerPubkey: b32(0x51), sessionPubkey: b32(0x60), stakeCommitment: b32(0x70), stakeMsat: 0n,
    feeMsat: 0n, donationMsat: 0n, joinTick: 0, worldSecret: b32(0), vssSharesRef: b32(0x80),
    stakePoint: Uint8Array.from([2, ...b32(0x90)]), feePreimage: b32(0), stakeLockOutpoint: { txid: b32(0xa0), outIdx: 0n },
    feeLockOutpoint: { txid: b32(0), outIdx: 0n }, claimKeyAttestationRef: b32(0) };
  db.prepare('INSERT INTO entries (entry_id, round_id, contract, joined_ms) VALUES (?, ?, ?, ?)').run(entryId(e), rid, encodeEntryContract(e), 2);
}


test('#2860 GET /season-rounds and /season are kept 5 minutes: the same bytes 4 min later, read again after 6 min', async () => {
  const a = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, ...opts });
  try {
    const game = toHex(NEXTBLOCK_GAME_ID);
    const t0 = Date.now(), N = 300;
    a.round.db.exec('BEGIN');
    for (let n = 0; n < N; n++) writeFreeRound(a.round, n, t0 - 3 * 24 * HOUR + n * 60000);
    a.round.db.exec('COMMIT');
    const base = `http://127.0.0.1:${a.port}`;
    const get = async (path) => (await fetch(base + path)).text();
    const q = `/season-rounds?game=${game}&days=7`, qs = `/season?game=${game}&days=7`;
    const first = await get(q), firstS = await get(qs);
    // a round added after the first read: not in the kept answer while it is kept
    writeFreeRound(a.round, N + 1, t0 - HOUR);
    mock.timers.enable({ apis: ['Date'], now: t0 + 4 * 60000 });
    const rounds = (t) => JSON.stringify(JSON.parse(t).rounds);
    assert.equal(rounds(await get(q)), rounds(first), '4 minutes later: the same signed rounds, from the keep (the head names the asked window)');
    assert.equal(await get(qs), firstS);
    mock.timers.setTime(t0 + 6 * 60000);
    // kanban #3702: 6 minutes later the keep is answered at once and read and signed again behind the answer; the next ask carries the new round
    assert.equal(rounds(await get(q)), rounds(first), '6 minutes later: the kept rounds at once');
    // each ask past the door cache (DOOR_SLOW_CACHE_MS, 60 s); until the read behind the answer has signed its rounds the kept ones are the right answer
    let at = t0 + 6 * 60000, again;
    for (let i = 0; i < 20; i++) {
      mock.timers.setTime(at += 61000);
      again = await get(q);
      if (rounds(again) !== rounds(first)) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    assert.notEqual(rounds(again), rounds(first), 'read and signed again behind it (the new round is in it)');
    assert.equal(JSON.parse(again).rounds.length, JSON.parse(first).rounds.length + 1);
  } finally { mock.timers.reset(); await a.close?.(); }
});

// kanban #3702 (measured 2026-12-01 after the roll): Up/Down and RPS network boards differed between seats, RPS "answered by 7-11 of 17".
// Read from all 14 seats, 2,702 of 2,716 RPS rounds (90 days) and 2,620 of 2,666 Up/Down rounds (30 days) agree - the boards differed by
// which seats answered. A seat's GET /season-rounds read (the store, every round signed) held its loop 3-6 s on seat 7 and took 6-14 s from
// outside, past the asker's 8 s, whenever its 5-minute keep had run out. A keep past 5 minutes (within 30) is now answered at once and read
// again behind the answer. Here the store read is made slow (1.5 s) and counted: the ask 6 minutes later is answered from the keep before any
// read has started, and the next ask carries the round added since. Date is moved with node:test's mock timers.
test('#3702 a seat answers GET /season-rounds from its keep at once past 5 minutes, and reads again behind the answer', async () => {
  const a = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, ...opts });
  try {
    const game = toHex(NEXTBLOCK_GAME_ID);
    const t0 = Date.now(), N = 200;
    a.round.db.exec('BEGIN');
    for (let n = 0; n < N; n++) writeFreeRound(a.round, n, t0 - 3 * 24 * HOUR + n * 60000);
    a.round.db.exec('COMMIT');
    const base = `http://127.0.0.1:${a.port}`;
    const get = async (path) => { const t = Date.now(); const body = await (await fetch(base + path)).text(); return { body, ms: Date.now() - t }; };
    const q = `/season-rounds?game=${game}&days=7&page=1&after=`;
    const first = await get(q);
    // from here the store's season read is a busy seat's: 1.5 s of the loop each time
    let reads = 0;
    const prepare = a.round.db.prepare.bind(a.round.db);
    a.round.db.prepare = (sql) => { if (sql === SEASON_ROUND_IDS_SQL) { reads++; const until = performance.now() + 1500; while (performance.now() < until) { /* a slow store */ } } return prepare(sql); };
    writeFreeRound(a.round, N + 1, t0 - HOUR);
    mock.timers.enable({ apis: ['Date'], now: t0 + 6 * 60000 });
    const rounds = (t) => JSON.parse(t).rounds.map((x) => x.roundId);
    // asked from another process, as a peer asks: this test's own fetch shares the seat's loop, which the read behind the answer then holds
    // (into a file: through a pipe, curl would wait on this process's loop to take the body)
    const dir = mkdtempSync(join(tmpdir(), 'k3702-')); let nth = 0;
    const curl = (u) => new Promise((ok, no) => { const f = join(dir, `a${++nth}.json`);
      execFile('curl', ['-s', '-m', '20', '-o', f, '-w', '%{time_total}', u], (e, out) => { if (e) return no(e); ok({ body: readFileSync(f, 'utf8'), ms: Number(out) * 1000 }); }); });
    // how many reads had started when each answer had left: a read on the request, or one begun before the bytes are out, counts
    const readsAtEnd = [], end = ServerResponse.prototype.end;
    mock.method(ServerResponse.prototype, 'end', function (...args) { this.once('finish', () => readsAtEnd.push(reads)); return end.apply(this, args); });
    const stale = await curl(base + q);
    console.log(`#3702 6 min later: answered in ${stale.ms.toFixed(0)} ms (the store read takes 1500 ms), ${rounds(stale.body).length} rounds`);
    assert.deepEqual(readsAtEnd, [0], 'the answer had left before the store was read');
    assert.deepEqual(rounds(stale.body), rounds(first.body), 'the kept rounds');
    for (let i = 0; i < 100 && reads === 0; i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(reads, 1, 'read again behind the answer, once');
    // each ask past the door cache (DOOR_SLOW_CACHE_MS, 60 s); until the read has signed its rounds the kept ones are the right answer
    let at = t0 + 6 * 60000, next;
    for (let i = 0; i < 20; i++) {
      mock.timers.setTime(at += 61000);
      next = await curl(base + q);
      if (rounds(next.body).length > rounds(first.body).length) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    assert.equal(rounds(next.body).length, rounds(first.body).length + 1, 'the round added since is in it');
    assert.equal(reads, 1, 'no further read');
    // past SEASON_STALE_MS (30 min) nothing that old is handed on: read on the request
    mock.timers.setTime(at + 31 * 60000);
    await curl(base + q);
    assert.equal(reads, 2, 'a keep over 30 minutes old is read again before the answer');
  } finally { mock.restoreAll(); mock.timers.reset(); await a.close?.(); }
});
