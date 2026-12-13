// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4804 - wf20 c2-longrun-play-1 (LONG-RUNNING STATE): every run a seat could not sign at its close gets a close_holds row and an entry in
// server.js's in-memory `closing` Map (HOLDING, then SIGNED or a no-quorum outcome). Nothing ever removes either: the rows are read
// back whole at every start, and GET /closing - public, no round named - serialises the seat's whole lifetime of holds on its
// main thread on every request (and with a round named, still walks all of them).
//
// SAFE BEHAVIOUR: a hold that ended (SIGNED, or decided) long ago is not kept in the seat's memory for ever, and one stranger
// GET /closing is bounded - it does not answer (nor build) a lifetime of holds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
const opts = { funded: () => true };
import { COUNTER_GAME } from './cores/counter.js';
const HOSTED = [COUNTER_GAME];

// A seat a few months up: 40,000 runs that each once held at their close and were signed later (a peer down, a final mark held
// back, receipts late) - one row each, as holding() writes it.
const LIFETIME_HOLDS = 40000;
const DAY = 86400000;

test('audit-4804: holds that ended months ago are not kept for ever and GET /closing is bounded', async () => {
  const db = openStore(':memory:');
  const put = db.prepare('INSERT INTO close_holds (round_id, entry_id, state, attempts, since_ms, last_why, signed_ms) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const longAgo = Date.now() - 120 * DAY;
  db.exec('BEGIN');
  for (let i = 0; i < LIFETIME_HOLDS; i++) {
    put.run(randomBytes(32), randomBytes(32), i % 10 === 0 ? 'VOID' : 'SIGNED', 3, longAgo + i, 'a peer of the round did not answer its receipts: '.padEnd(200, 'x'), longAgo + i + 60000);
  }
  // a run still HOLDING since then, and one signed yesterday, are kept
  const held = randomBytes(32), recent = randomBytes(32);
  put.run(held, randomBytes(32), 'HOLDING', 400, longAgo, 'a peer is down', null);
  put.run(recent, randomBytes(32), 'SIGNED', 2, Date.now() - 2 * DAY, null, Date.now() - DAY);
  db.exec('COMMIT');
  const d = await serve(db, { plugins: HOSTED, port: 0, ...opts });
  try {
    const t0 = performance.now();
    const r = await fetch(`http://127.0.0.1:${d.port}/closing`);
    const body = await r.text();
    const ms = performance.now() - t0;
    const served = JSON.parse(body).length;
    console.log(`GET /closing (no round): ${served} records, ${body.length} bytes, ${ms.toFixed(0)} ms; close_holds rows kept: ${db.prepare('SELECT COUNT(*) n FROM close_holds').get().n}`);
    // one public request does not hand out (or build) a lifetime of holds
    assert.ok(body.length <= 1024 * 1024, `GET /closing answered ${body.length} bytes (${served} holds ended ~120 days ago) to one stranger request`);
    assert.ok(served <= 4096, `GET /closing served ${served} holds that ended ~120 days ago`);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM close_holds').get().n, 2, 'the ended holds are deleted from the store');
    const states = JSON.parse(body).map((s) => s.round).sort();
    assert.deepEqual(states, [held.toString('hex'), recent.toString('hex')].sort(), 'the HOLDING run and the recent one are kept');
    const one = await (await fetch(`http://127.0.0.1:${d.port}/closing?round=${held.toString('hex')}`)).json();
    assert.equal(one.length, 1); assert.equal(one[0].state, 'HOLDING');
  } finally { await d.close(); }
});
