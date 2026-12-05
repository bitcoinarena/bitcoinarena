// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// STATE AUDIT (#1489 sm1-node-21, kanban #4086): since #3814 the owner's Stop of the own guardian is kept across a seat restart - and it
// takes the guardian-next (the successor federation's founded guardian) down with it for good. startNode starts the next only when the own
// guardian runs (node-start.js:90 `plan.next && guardian.running`), and exitWatch starts a next again only beside a running own guardian
// (:214). Before #3814 a restart started the stopped own guardian again, so the coupling never showed; now an owner who stops the old
// (draining) federation's guardian loses the successor's guardian at the next restart (an auto update, a crash): not started, never
// started again, though its "at boot" switch is on and nothing stopped it. The successor federation runs one guardian short.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, chmodSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from '../src/store.js';
import { startNode, holdsGuardianKey } from '../src/node-start.js';
import { serviceSettings } from '../src/service-settings.js';

const port = (from) => new Promise((resolve) => {
  const s = createServer();
  s.once('error', () => resolve(port(from + 7)));
  s.listen(from, '127.0.0.1', () => s.close(() => resolve(from)));
});
function standInSeen(dir) {
  const bin = join(dir, 'bin'); mkdirSync(bin);
  const seen = join(dir, 'fedimintd-seen');
  writeFileSync(join(bin, 'fedimintd'), `#!/bin/sh\necho "$FM_DATA_DIR" >> ${seen}\nexec sleep 30\n`);
  chmodSync(join(bin, 'fedimintd'), 0o755);
  const cookie = join(dir, '.cookie'); writeFileSync(cookie, '__cookie__:sekrit');
  return { seen, chain: (extra) => ({ bitcoindUrl: 'http://127.0.0.1:48332', cookiePath: cookie, call: async () => ({ chain: 'regtest' }),
    env: { PATH: `${bin}:/usr/bin:/bin`, ...extra }, tailscale: null, log: () => {} }) };
}
function founded(storePath, d) {
  mkdirSync(`${storePath}${d}`, { recursive: true });
  writeFileSync(`${storePath}${d}/private.json`, JSON.stringify({ broadcast_sk: 'x' }));
  writeFileSync(`${storePath}${d}/consensus.json`, JSON.stringify({ broadcast_public_keys: {} }));
}
const startsOf = (f, d) => (existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n').filter((l) => l === d).length : 0);

test('#4100 (sm1-node-21): the owner\'s kept Stop of the old guardian does not take the successor\'s guardian-next down at the next restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf1489-sm1-node-21-'));
  const { seen, chain } = standInSeen(dir);
  const path = join(dir, 'g.db');
  founded(path, '.guardian'); founded(path, '.guardian-next');   // a keyed guardian and its founded successor's guardian-next
  assert.equal(holdsGuardianKey(path, '.guardian-next'), true);
  const p = await port(24411);
  const n = await startNode({ db: openStore(path), path }, { port: p }, chain({}));
  try {
    assert.deepEqual([n.guardianRunning, n.guardianNextRunning], [true, true], 'both run at start');
    // THE OWNER STOPS THE OLD FEDERATION'S GUARDIAN (owner page) - nothing is said about the guardian-next
    assert.deepEqual(await n.guardianControl.stop(), { ok: true });
  } finally { await n.close(); }
  const db2 = openStore(path);
  assert.equal(serviceSettings(db2).stoppedByOwner('guardian'), true, 'the Stop is kept (#3814)');
  assert.equal(serviceSettings(db2).stoppedByOwner('guardian-next'), false, 'the guardian-next was never stopped');
  assert.equal(serviceSettings(db2).atBoot('guardian-next'), true, 'its "at boot" switch is on');
  // THE SEAT RESTARTS (an auto update, a crash)
  const p2 = await port(24511);
  const m = await startNode({ db: db2, path }, { port: p2 }, chain({}));
  try {
    console.log(`sm1-node-21: after the restart: guardian running=${m.guardianRunning}, guardian-next running=${m.guardianNextRunning}; guardian-next fedimintd starts=${startsOf(seen, `${path}.guardian-next`)}`);
    assert.equal(m.guardianRunning, false, 'the owner\'s Stop holds for the own guardian');
    assert.equal(m.guardianNextRunning, true, 'the successor federation\'s guardian-next is not started after the restart: the owner\'s Stop of the OTHER guardian took it down for good');
  } finally { await m.close(); }
});
