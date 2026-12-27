// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4658 (audit wf20 c0-outsider-custody-2, kanban #1489 run #4535): GET /exchange?federations=<8 made-up ids> (server.js, public, no limit per caller)
// hands each id to ecashExchange.offer -> portOf -> stakeLocks.forFederation (federationPorts, stake-lock-port.js). A federation this seat
// holds no record of is answered null - after `whyNot.set(fid, '...no signed record...')`, a Map nothing ever deletes from or bounds.
// POST /exchange with a made-up `from`/`to` does the same. So every stranger request adds up to 8 rows that live as long as the seat process:
// a loop of requests with fresh ids grows the seat's heap without end (P5). Safe behaviour: the reasons kept for federations the seat
// cannot reach are bounded (a stranger's ids never grow seat memory past a fixed number of rows).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { federationPorts } from '../src/stake-lock-port.js';
import { createEcashExchange } from '../src/ecash-exchange.js';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';

const A = 'aa'.repeat(32);
const home = { async guardians() { return { federationId: Uint8Array.from(Buffer.from(A, 'hex')), keys: [], threshold: 1 }; }, async ecashBalance() { return 0n; }, close() {} };

test('a stranger\'s made-up federation ids at GET /exchange do not grow the seat\'s memory without bound', async () => {
  const ports = federationPorts({ home, bin: 'lock', baseDir: '/x/federations', inviteOf: () => null, exists: () => false,
    runJoin: async () => { throw new Error('no join in this test'); } });
  const ex = createEcashExchange({ trusted: () => true, db: new DatabaseSync(':memory:'), portOf: (f) => ports.forFederation(f) });
  const asked = [];
  // 2,500 stranger requests, 8 fresh ids each (what server.js passes: /^[0-9a-f]{64}$/, at most 8)
  for (let i = 0; i < 2500; i++) {
    const feds = Array.from({ length: 8 }, () => randomBytes(32).toString('hex'));
    asked.push(...feds);
    await ex.offer(feds);
  }
  const kept = asked.filter((f) => ports.whyNot(f) !== null).length;
  console.log(`${asked.length} made-up federation ids asked at GET /exchange: ${kept} reasons still held in whyNot`);
  assert.ok(kept <= 1024, `the seat holds ${kept} rows for made-up federation ids a stranger named - no bound`);
});
