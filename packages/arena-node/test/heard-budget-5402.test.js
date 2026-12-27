// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5402: POST /heard stops reading a list after BAD_VERIFIES_PER_BATCH HEARDs whose signature does not verify
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { heartbeatAgent } from '../src/heartbeat-agent.js';

const hex = (b) => b.toString(16).padStart(2, '0').repeat(32);
// as Roster.heartbeatCommitteeFor answers: the slot's committee, the round's census keys and the ones it left out (a HEARD lists only those)
const rosterOf = (member) => ({ heartbeatCommitteeFor: () => ({ ok: true, committee: [{ pubkey: Uint8Array.from(Buffer.from(member, 'hex')) }], census: Array.from({ length: 202 }, (_, i) => hex(i)), leftOut: [] }) });
test('#5402 1024 junk HEARDs cost at most 8 verifies, then 422', () => {
  const member = hex(7);
  let verifies = 0;
  const agent = heartbeatAgent({
    round: { db: new DatabaseSync(':memory:'), pubkey: new Uint8Array(32).fill(5) },
    roster: rosterOf(member),
    sign: () => new Uint8Array(64), verify: () => { verifies++; return false; },
  });
  const list = Array.from({ length: 1024 }, (_, i) => ({ round: hex(1), slot: 0, node: member, heard: [hex(2 + (i % 200))], leftOut: [], signature: 'ab'.repeat(64) }));
  const r = agent.takeHeard(list);
  assert.equal(r.ok, false); assert.equal(r.status, 422);
  assert.ok(verifies <= 8, `${verifies} verifies`);
});
test('#5402 a list with good HEARDs is taken as before', () => {
  const member = hex(9);
  const agent = heartbeatAgent({
    round: { db: new DatabaseSync(':memory:'), pubkey: new Uint8Array(32).fill(5) },
    roster: rosterOf(member),
    sign: () => new Uint8Array(64), verify: () => true,
  });
  const r = agent.takeHeard([{ round: hex(1), slot: 0, node: member, heard: [hex(3)], leftOut: [], signature: 'cd'.repeat(64) }]);
  assert.equal(r.ok, true); assert.equal(r.taken, 1);
});
