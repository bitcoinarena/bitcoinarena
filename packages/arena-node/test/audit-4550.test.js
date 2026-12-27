// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4550 (audit 2.0 wf20 c0-longrun-custody 1): POST /exchange from a stranger with made-up e-cash that DECODES (any "fedimint" + base32 chars) is not
// bounded: each distinct string writes a new ecash_exchanges row (RECEIVING, then REFUSED, never pruned) and asks the seat's tool
// (a lock-client process) to reissue it, one after the other on ONE unbounded queue. Over days of uptime a stranger with no money
// grows the table without end, and any burst of junk queued before an honest player's exchange makes that player wait behind every
// junk tool run. SAFE: a stranger who holds no notes cannot grow the seat's exchange table without bound, and cannot hold an honest
// exchange behind an unbounded queue of junk.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { createEcashExchange } from '../src/ecash-exchange.js';

const A = 'aa'.repeat(32), B = 'bb'.repeat(32);
const B32 = '0123456789abcdefghijklmnopqrstuv';
const junk = () => 'fedimint' + [...randomBytes(48)].map((x) => B32[x & 31]).join('');
const HONEST = 'fedimintq'.padEnd(60, 'a');

function seat({ toolMs = 0 } = {}) {
  const db = new DatabaseSync(':memory:');
  let toolRuns = 0;
  const wait = () => new Promise((r) => setTimeout(r, toolMs));
  const ports = {
    [A]: { ecashBalance: async () => 0n, ecashSend: async () => { throw new Error('no'); },
      // the lock-client: made-up notes are not this federation's -> Invalid; the honest notes reissue
      ecashReceive: async (e) => { toolRuns++; await wait(); return e === HONEST ? { state: 'Success', msat: 100_000n, carriedMsat: 100_000n } : { state: 'Invalid', why: 'not notes of this federation' }; } },
    [B]: { ecashReceive: async () => ({ state: 'Rejected' }), ecashBalance: async () => 10_000_000n,
      ecashSend: async (m) => ({ ecash: `fedimintb${m}`, msat: m }), ecashSent: async () => ({ found: false }) },
  };
  const ex = createEcashExchange({ trusted: () => true, db, portOf: async (f) => ports[f] || null });
  return { ex, db, runs: () => toolRuns };
}

test('a stranger\'s made-up e-cash does not grow the exchange table without bound', async () => {
  const { ex, db, runs } = seat();
  const N = 3000;
  for (let i = 0; i < N; i++) {
    const r = await ex.exchange({ from: A, to: B, ecash: junk(), amountMsat: '1000' });
    assert.equal(r.ok, false);
  }
  const rows = db.prepare('SELECT COUNT(*) AS n FROM ecash_exchanges').get().n;
  console.log(`after ${N} junk exchanges from one stranger: ${rows} rows kept, ${runs()} tool runs (reissue processes)`);
  assert.ok(rows <= 1000, `the exchange table grew to ${rows} rows from ${N} made-up strings: no bound, never pruned`);
  assert.ok(runs() <= 1000, `${runs()} reissue tool runs spent on a stranger's made-up strings`);
});

test('an honest exchange is not held behind an unbounded queue of junk', async () => {
  const { ex } = seat({ toolMs: 5 });
  const burst = [];
  // the stranger posts from his network, the honest player from hers (server.js passes the asker's network as `source`)
  for (let i = 0; i < 400; i++) burst.push(ex.exchange({ from: A, to: B, ecash: junk(), amountMsat: '1000', source: '203.0.113.7' }));
  const t0 = Date.now();
  const r = await ex.exchange({ from: A, to: B, ecash: HONEST, amountMsat: '100000', source: '198.51.100.2' });
  const waited = Date.now() - t0;
  const answers = await Promise.all(burst);
  assert.ok(answers.filter((x) => x.status === 429).length >= 300, 'the stranger\'s burst beyond his waiting cap is answered 429 at the door');
  console.log(`honest exchange answered after ${waited} ms behind 400 queued junk exchanges (tool 5 ms a run; a real lock-client run takes seconds)`);
  assert.equal(r.ok, true, r.why);
  assert.ok(waited < 500, `the honest exchange waited ${waited} ms behind a stranger's junk queue (with a seconds-long real tool: hours)`);
});
