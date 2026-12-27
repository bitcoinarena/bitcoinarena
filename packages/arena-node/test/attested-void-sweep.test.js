// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5959: a VOID market round was settled and logged again on every pass of the attested sweep, for weeks (server.js
// settleAttestedSoon). VOID is final, so it is settled and logged once per start of the seat. Its round stays in the sweep only for the
// hand-on duty (kanban #2423), which runs until the grace past its deadline.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve } from '../src/server.js';
import { openStore } from '../src/store.js';
import { DEADLINE_VOID_GRACE_MS } from '../src/game-market.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { encodeAttestation } from '../../arena-protocol/src/attested.js';
import { GAME_MARKET_VERSION } from '../../arena-protocol/src/constants.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { testAttestedGame, attestorSign } from './plugins/sign.js';
import { skipTo, testNow } from './test-clock.js';

process.env.ARENA_ATTESTED_SWEEP_MS = '100';

const b32 = (n) => new Uint8Array(32).fill(n);
const RESOLVE_MS = 60000, DEADLINE_AFTER_MS = 600000;
const MARKET = testAttestedGame({ name: 'btc-close-void-sweep', outcomes: ['above', 'between', 'below'], marketTerms: {
  nodeFeeBps: 50, donationBps: 50, question: 'Where does BTC/USD close?', resolveAfterCloseMs: BigInt(RESOLVE_MS),
  deadlineAfterResolveMs: BigInt(DEADLINE_AFTER_MS), sourceRule: 'median of three test feeds' } });
const [A0, A1, A2] = MARKET.attestors;

const contractOf = (nonce) => ({
  protocolVersion: GAME_MARKET_VERSION, networkId: b32(0x4e), configHash: b32(0), censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7,
  gameId: MARKET.registration.gameId, simCoreHash: b32(0), startTimeMs: 0n, entryCloseMs: BigInt(testNow() - RESOLVE_MS - 1000), objectionWindowMs: 600000n,
  custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: [],
  donationSetId: b32(0xd0), censusHeight: 964900, censusRoot: b32(nonce), committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash', stakeMsat: 0n,
  bondMinSats: 100000n, blockTicks: 9000, exposureReference: 12451840, corridorHalfWidth: 3014656, spawnFreeRadius: 1441792, timeFloor: 16384,
  timeCeil: 98304, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [],
});

const until = async (what, ok, ms = 10000) => {
  for (const stop = Date.now() + ms; !ok(); await new Promise((r) => setTimeout(r, 25))) assert.ok(Date.now() < stop, `timed out: ${what}`);
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const BOOT_PASS_MS = 1500;   // a seat starts its sweep again 1 s after its boot: waited out, so that pass cannot hide a lost round

// one seat at a time, on the store in `dir`, what it asks and how often its sweep reads the open rounds counted
const logged = [];
let seat, asked, passes;
const start = async (dir, opts = {}) => {
  seat = await serve(openStore(join(dir, 'seat.db')), { port: 0, plugins: [MARKET.registration], roundClock: testNow, ...opts });
  asked = new Map(); passes = 0; logged.length = 0;
  const settle = seat.settlements.settle.bind(seat.settlements);
  seat.settlements.settle = (rid) => { asked.set(toHex(rid), (asked.get(toHex(rid)) || 0) + 1); return settle(rid); };
  const prepare = seat.round.db.prepare.bind(seat.round.db);
  // a pass reads either every round holding an attestation, or the rounds marked since the last one (attested-rounds.js)
  seat.round.db.prepare = (sql) => {
    const st = prepare(sql), counted = (read) => (...a) => { passes++; return st[read](...a); };
    if (sql.startsWith('SELECT round_id FROM outcome_attestations UNION')) return { iterate: counted('iterate') };
    return sql.includes('FROM temp.arena_attested_marks WHERE rowid >') ? { all: counted('all') } : st;
  };
};
const times = (r) => asked.get(r.hex) || 0;
const voidLines = (r) => logged.filter((l) => l.startsWith(`[outcome] ${r.hex.slice(0, 16)} settlement: VOID`)).length;
const openRound = (nonce) => {
  const c = contractOf(nonce), rid = roundId(c);
  seat.round.db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 0, ?)').run(rid, encodeRoundContract(c), 1);
  return { c, rid, hex: toHex(rid), deadlineMs: Number(c.entryCloseMs) + RESOLVE_MS + DEADLINE_AFTER_MS };
};
const attest = async (r, outcome, by) => {
  const body = { roundId: r.rid, outcome, observedAtMs: r.c.entryCloseMs + BigInt(RESOLVE_MS) };
  const bytes = encodeAttestation({ ...body, signatures: by.map((a) => attestorSign(a, body)) });
  const res = await fetch(`http://127.0.0.1:${seat.port}/outcome?round=${r.hex}`, { method: 'POST', body: bytes });
  assert.equal(res.status, 201, await res.text());
  return Buffer.from(bytes).toString('hex');
};
const contradict = async (r) => { await attest(r, 0, [A0, A1]); await attest(r, 1, [A1, A2]); };
const seatDir = (t) => {
  t.mock.method(console, 'log', (line) => logged.push(String(line)));
  return mkdtempSync(join(tmpdir(), 'void-sweep-'));
};

test('#5959 a VOID round is settled and logged once, again once after a restart, and leaves the sweep when its hand-on duty ends', async (t) => {
  const dir = seatDir(t);
  const handed = [];
  const peer = createServer((req, res) => { const got = []; req.on('data', (d) => got.push(d)); req.on('end', () => { handed.push(Buffer.concat(got).toString('hex')); res.end(); }); });
  await new Promise((r) => peer.listen(0, '127.0.0.1', r));
  const passesOnceIdle = async () => {
    await sleep(BOOT_PASS_MS);
    const at = passes;
    await sleep(500);
    return passes - at;
  };

  try {
    await start(dir);
    const old = openRound(1);
    await contradict(old);
    await until('the old round is answered VOID', () => voidLines(old) > 0);
    const askedAtVoid = times(old), passesAtVoid = passes;
    await until('the sweep goes on while its hand-on is due', () => passes >= passesAtVoid + 3);
    skipTo(old.deadlineMs + 1000);   // past the deadline, inside its grace
    const passesAtDeadline = passes;
    await until('the sweep goes on through the grace past the deadline', () => passes >= passesAtDeadline + 3);
    skipTo(old.deadlineMs + DEADLINE_VOID_GRACE_MS + 1000);
    const passesPastDeadline = await passesOnceIdle();
    assert.deepEqual({ askedAgain: times(old) - askedAtVoid, logged: voidLines(old), passes: passesPastDeadline },
      { askedAgain: 0, logged: 1, passes: 0 }, 'a VOID round was settled or logged again, or kept the sweep running past its deadline');
    await seat.close();

    await start(dir);
    await until('the restarted seat settles the old VOID round', () => times(old) > 0);
    const passesAfterRestart = await passesOnceIdle();
    assert.deepEqual({ asked: times(old), logged: voidLines(old), passes: passesAfterRestart }, { asked: 1, logged: 1, passes: 0 },
      'after a restart a VOID round was not settled and logged once, or kept the sweep running');

    // beside a round held in its objection window (asked on every pass), and a VOID one whose deadline has not passed
    const held = openRound(2), disputed = openRound(3);
    await attest(held, 0, [A0, A1]);
    await contradict(disputed);
    await until('five passes over the held round', () => times(held) >= 5);
    assert.deepEqual([times(disputed), voidLines(disputed), times(old)], [1, 1, 1], 'a VOID round was settled or logged again');

    seat.dkg.peers = [`http://127.0.0.1:${peer.address().port}`];
    const late = await attest(disputed, 2, [A0, A2]);
    await until('the VOID round still hands on what it holds before its deadline', () => handed.includes(late));
    const before = times(held);
    await until('two more passes', () => times(held) >= before + 2);
    assert.equal(times(disputed), 1, 'a VOID round was settled again for its hand-on');
  } finally {
    await seat.close();
    peer.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('#5959 an outcome that arrives while the pass that would stop the sweep is waiting is still settled', async (t) => {
  const dir = seatDir(t);
  let chainRead = null;
  const chain = Promise.withResolvers();
  try {
    await start(dir, { chainTip: async () => { await chainRead; return 965000; } });
    await sleep(BOOT_PASS_MS);
    const old = openRound(1);
    await contradict(old);
    await until('the old round is answered VOID', () => voidLines(old) > 0);

    chainRead = chain.promise;
    await sleep(500);
    const passesWhileWaiting = passes;
    await sleep(300);
    assert.equal(passes, passesWhileWaiting, 'the sweep is not waiting on its chain read');
    skipTo(old.deadlineMs + DEADLINE_VOID_GRACE_MS + 1000);
    const fresh = openRound(2);
    await attest(fresh, 0, [A0, A1]);
    chain.resolve();

    await until('the round that arrived during that pass is asked, and again on the next', () => times(fresh) >= 2);
  } finally {
    chain.resolve();
    await seat.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
