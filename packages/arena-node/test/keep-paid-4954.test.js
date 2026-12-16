// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE SEND ROW AND THE WINNINGS ROW AGREE (kanban #4954): keepPaid marks the send PAID and the winnings row PAID. In two autocommits a stop
// between them left the winnings unpaid for good (the next pass skips a PAID send). Two checks: a throw between the writes in this
// process, and a child process killed with SIGKILL between them on a real sqlite file, which is then opened again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { WinningsSend } from '../src/winnings-send.js';
import { HOSTED } from './plugins/hosted.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const RID = b32(0x11), E1 = b32(0x21);
const PREIMAGE = b32(0x41);

function seeded(path) {
  const now = 1_790_000_000_000;
  const round = new Round(openStore(path), () => now, { plugins: HOSTED });
  round.db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 0, ?)').run(Buffer.from(RID), Buffer.from('round'), now);
  round.db.prepare('INSERT INTO entries (entry_id, round_id, contract, joined_ms) VALUES (?, ?, ?, ?)').run(Buffer.from(E1), Buffer.from(RID), Buffer.from('entry'), now);
  round.putWinnings({ entryId: E1, roundId: RID, owedMsat: 98000n, state: 'OWED', why: 'the round is FINAL' });
  round.putSendPlan({ entryId: E1, roundId: RID, attempt: 0, address: 'winner@example.com', invoice: 'lntbs1invoice', paymentHash: 'ab'.repeat(32),
    invoiceMsat: 98000n, payoutMsat: 98000n, owedMsat: 98000n, gatewayUrl: 'https://gw.example/', gatewayPk: '02' + 'cd'.repeat(32), expiration: 700,
    why: 'the winner\'s invoice stands' });
  return round;
}
const states = (round) => ({ send: round.sendAttemptsOf(RID)[0].state, winnings: round.winnings(E1).state });
const agree = ({ send, winnings }) => (send === 'PAID') === (winnings === 'PAID');

test('#4954 keepPaid: a throw at the winnings row leaves the send unpaid too', () => {
  const round = seeded(':memory:');
  round.db.exec(`CREATE TRIGGER fail_winnings BEFORE UPDATE ON winnings BEGIN SELECT RAISE(ABORT, 'injected between the writes'); END`);
  const row = round.sendAttemptsOf(RID)[0];
  assert.throws(() => new WinningsSend({ round }).keepPaid(row, PREIMAGE, 'the gateway paid'), /injected/);
  assert.deepEqual(states(round), { send: 'PLANNED', winnings: 'OWED' }, 'the send row rolled back with the winnings row');
  round.db.exec('DROP TRIGGER fail_winnings');
  new WinningsSend({ round }).keepPaid(row, PREIMAGE, 'the gateway paid');
  assert.deepEqual(states(round), { send: 'PAID', winnings: 'PAID' });
});

// review of B1 (Codex): keepPaid ignored a refused PAID move, so a send already REFUNDED here got PAID winnings beside it
test('#4954 keepPaid: a REFUNDED send stays REFUNDED and its winnings OWED; a send already PAID has its winnings repaired', () => {
  const round = seeded(':memory:');
  const row = round.sendAttemptsOf(RID)[0];
  assert.equal(round.markSend({ entryId: E1, attempt: 0, state: 'SENDING', why: 'asked' }), true);
  assert.equal(round.markSend({ entryId: E1, attempt: 0, state: 'REFUNDED', why: 'expired unpaid, refund (c) accepted' }), true);
  assert.equal(new WinningsSend({ round }).keepPaid(row, PREIMAGE, 'a stale row reports a preimage'), false);
  assert.deepEqual(states(round), { send: 'REFUNDED', winnings: 'OWED' });
  const r2 = seeded(':memory:');
  const row2 = r2.sendAttemptsOf(RID)[0];
  assert.equal(r2.markSend({ entryId: E1, attempt: 0, state: 'PAID', why: 'paid before a stop', preimage: '41'.repeat(32) }), true);
  assert.deepEqual(states(r2), { send: 'PAID', winnings: 'OWED' }, 'the state a stop between two autocommits left behind');
  assert.equal(new WinningsSend({ round: r2 }).keepPaid(row2, PREIMAGE, 'the preimage again'), true);
  assert.deepEqual(states(r2), { send: 'PAID', winnings: 'PAID' });
});

// THE CHILD: keepPaid on the store file, held between its two writes until the parent kills it
const CHILD = `
  import { writeSync } from 'node:fs';
  const [store, round, ws, hosted] = await Promise.all(${JSON.stringify(['../src/store.js', '../src/round.js', '../src/winnings-send.js', './plugins/hosted.js'].map((p) => new URL(p, import.meta.url).href))}.map((u) => import(u)));
  const r = new round.Round(store.openStore(process.argv[1]), () => 1_790_000_000_000, { plugins: hosted.HOSTED });
  const put = r.putWinnings.bind(r);
  r.putWinnings = () => { writeSync(1, 'between\\n'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0); put(); };
  new ws.WinningsSend({ round: r }).keepPaid(r.sendAttemptsOf(new Uint8Array(32).fill(0x11))[0], new Uint8Array(32).fill(0x41), 'the gateway paid');
`;

test('#4954 keepPaid: a seat killed with SIGKILL between the two writes reopens with the send row and the winnings row agreeing', async () => {
  const path = join(mkdtempSync(join(tmpdir(), 'keep-paid-4954-')), 'node.db');
  seeded(path).db.close();
  const child = spawn(process.execPath, ['--input-type=module', '-e', CHILD, path], { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((resolve, reject) => {
    child.stdout.on('data', (d) => { if (String(d).includes('between')) resolve(); });
    child.on('exit', (code) => reject(new Error(`the child exited (${code}) before it reached the second write`)));
  });
  const gone = new Promise((resolve) => child.on('exit', (code, signal) => resolve(signal)));
  child.kill('SIGKILL');
  assert.equal(await gone, 'SIGKILL');
  const after = states(new Round(openStore(path), () => 1_790_000_000_000, { plugins: HOSTED }));
  assert.ok(agree(after), `send ${after.send}, winnings ${after.winnings}: they must agree after the kill`);
  assert.deepEqual(after, { send: 'PLANNED', winnings: 'OWED' }, 'the unfinished transaction is gone whole');
});
