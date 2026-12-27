// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4607 - wf20 c0-outsider-custody-3 (kanban #1489 run #4535): GET /exchange?federations=<ids> (server.js, public, no auth, no limit per caller)
// -> ecashExchange.offer(feds) -> port.ecashBalance() for each id. The ids are not de-duplicated (the home federation named 8 times is 8
// asks), offer() is not on the exchange's one-at-a-time queue, and stakeLockPort.ecashBalance runs one arena-stake-lock process
// `--mode balance --data-dir <dataDir>` on the SHARED WRITE directory - no server, no lane, no cache. stake-lock-port.js itself says a
// process there holds the client database every settle, lock check and send of the seat goes through ("NEVER ON THE SHARED WRITE
// DIRECTORY ... each settle waited on its flock until it was killed, and no book round ever settled"). So a stranger who only knows the
// public federation id makes the seat start as many tool processes on its write directory as it sends requests x 8, all at once.
// (Distinct from #4550, which is POST /exchange's serial queue: offer() never enters that queue.)
// Safe behaviour: strangers' GET /exchange asks put at most one balance run at a time on the write directory (or none: a read copy / cache).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, chmodSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stakeLockPort } from '../src/stake-lock-port.js';
import { createEcashExchange } from '../src/ecash-exchange.js';
import { DatabaseSync } from 'node:sqlite';

const HOME = 'aa'.repeat(32);

test('a stranger\'s GET /exchange asks do not start many concurrent tool runs on the seat\'s shared write directory', async () => {
  // a stand-in arena-stake-lock (ecashBalance spawns the real binary path, no spawnFn): each run lives 300 ms - a real one opens the
  // client database and reaches the guardians - and logs when it started and ended on which directory
  const dir = mkdtempSync(join(tmpdir(), 'audit-4607-'));
  const log = join(dir, 'runs.jsonl'), bin = join(dir, 'arena-stake-lock');
  writeFileSync(bin, `#!${process.execPath}
const a = process.argv.slice(2), fs = require('fs'), d = a[a.indexOf('--data-dir') + 1], s = Date.now();
setTimeout(() => { fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ d, s, e: Date.now() }) + '\\n'); console.log(JSON.stringify({ mode: 'balance', msat: '5000000' })); process.exit(0); }, 300);
`);
  chmodSync(bin, 0o755);
  const port = stakeLockPort({ bin, dataDir: '/seat/client', readDataDir: '/seat/client.read', serve: false });
  const ex = createEcashExchange({ trusted: () => true, db: new DatabaseSync(':memory:'), portOf: async (f) => (f === HOME ? port : null) });
  // what server.js passes: the comma list filtered to 64-hex ids, sliced to 8 - the same public id 8 times passes
  const feds = String(Array(8).fill(HOME).join(',')).split(',').filter((f) => /^[0-9a-f]{64}$/.test(f)).slice(0, 8);
  // 25 stranger requests at once
  const answers = await Promise.all(Array.from({ length: 25 }, () => ex.offer(feds)));
  assert.equal(answers[0].holds[HOME], '5000000');
  const runs = (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []).map((l) => JSON.parse(l)).filter((r) => r.d === '/seat/client');
  let most = 0;
  for (const r of runs) most = Math.max(most, runs.filter((x) => x.s <= r.s && x.e > r.s).length);
  console.log(`25 GET /exchange asks: ${runs.length} balance runs on the write directory, ${most} of them at once`);
  assert.ok(most <= 1, `${most} arena-stake-lock processes ran at once on the shared write directory for a stranger's GET /exchange`);
});
