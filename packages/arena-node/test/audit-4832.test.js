// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4832 (wf20 f0-longrun-halt #2): a federation slash proof kept by keepProof (server.js, kanban #1062) names no round, so the hourly
// relay prune (kanban #1917) deleted it RELAY_NO_WINDOW_DAYS (7) after it was built - while the mainnet drain (~28 d) and liquidation claim
// window (~90 d) that pay from its escrow still ran. SAFE: kept until FEDERATION_PROOF_KEEP_MS; a stranger's relayed row with no round still
// goes after 7 days; a row from before the column gets its horizon at open.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore, FEDERATION_PROOF_KEEP_MS } from '../src/store.js';
import { Round } from '../src/round.js';
import { pruneRelayed, DAY_MS } from '../src/transcript-prune.js';
import { encodeAbandonedProof, abandonedProofId, decodeAbandonedProof } from '../../arena-protocol/src/abandoned-slash.js';

const r = (n) => new Uint8Array(randomBytes(n));
const proof = () => { const bytes = encodeAbandonedProof({ federationId: r(32), nodePubkey: r(32), proofRef: r(32), txid: r(32), vout: 0, record: r(400) }); return { id: Buffer.from(abandonedProofId(bytes)), bytes }; };

test('a federation abandonment proof kept by keepProof survives the relay prune past its drain and claim window', () => {
  const db = openStore(':memory:');
  let t = 1_800_000_000_000;
  const round = new Round(db, () => t);
  const { id, bytes } = proof();
  round.keepFederationProof(id, bytes);                        // server.js keepProof(id, bytes), as wired now
  const loose = r(300); const looseId = Buffer.from(r(32));
  round.relayPut(looseId, loose);                               // a row of no round, not a kept proof
  t += 8 * DAY_MS;
  const p = pruneRelayed({ db, nowMs: Number(round.now()) });
  const held = round.relayGet(id);
  let decodes = false; try { decodeAbandonedProof(held); decodes = true; } catch { decodes = false; }
  console.log('  MEASURED:', JSON.stringify({ deleted: p.deleted, heldAfter8Days: !!held, decodes }));
  assert.ok(held && decodes, 'the proof a federation slash commits to is still held 8 days later');
  assert.equal(round.relayGet(looseId), null, 'a row of no round that is no kept proof still goes after 7 days');
  t += 120 * DAY_MS;                                            // past the mainnet drain + liquidation claim window
  pruneRelayed({ db, nowMs: Number(round.now()) });
  assert.ok(round.relayGet(id), 'still held 128 days after it was kept');
  t = 1_800_000_000_000 + FEDERATION_PROOF_KEEP_MS;
  pruneRelayed({ db, nowMs: Number(round.now()) });
  assert.equal(round.relayGet(id), null, 'never kept for good: gone at its horizon');
});

test('a proof kept before the kept_until column gets its horizon when the store opens again', () => {
  const dir = mkdtempSync(join(tmpdir(), 'audit-4832-')), path = join(dir, 'node.db');
  try {
    const db = openStore(path);
    const t = 1_800_000_000_000;
    const round = new Round(db, () => t);
    const { id, bytes } = proof();
    round.relayPut(id, bytes);                                  // as the old keepProof wrote it
    db.exec('ALTER TABLE relayed DROP COLUMN kept_until');
    db.close();
    const db2 = openStore(path);
    assert.equal(Number(db2.prepare('SELECT kept_until FROM relayed WHERE hash = ?').get(id).kept_until), t + FEDERATION_PROOF_KEEP_MS);
    db2.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
