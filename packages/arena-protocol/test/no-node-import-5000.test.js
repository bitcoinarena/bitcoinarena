// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5000 (review 1214, 07_protocol finding 2): trusted-guardian-keys.js imported readInvite from ../../arena-node/src/invite.js - the
// protocol, which browser bundles carry, reached back into the node. The invite parser is the protocol's (a pure bech32m reader and
// writer, src/invite.js); arena-node/src/invite.js re-exports it. No module of arena-protocol/src imports from another package's src.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

test('no module of arena-protocol/src imports from arena-node (or any other package)', () => {
  const dir = new URL('../src/', import.meta.url);
  const edges = [];
  for (const f of readdirSync(dir).filter((n) => /\.m?js$/.test(n))) {
    for (const m of readFileSync(new URL(f, dir), 'utf8').matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*)['"](\.\.\/\.\.\/[^'"]+)['"]/g)) edges.push(`${f} -> ${m[1]}`);
  }
  assert.deepEqual(edges, []);
});

test('the protocol\'s invite reader and the node\'s name for it are one', async () => {
  const p = await import('../src/invite.js');
  const n = await import('../../arena-node/src/invite.js');
  assert.equal(n.readInvite, p.readInvite);
  assert.equal(n.inviteForGuardians, p.inviteForGuardians);
  const id = new Uint8Array(32).fill(7);
  const inv = p.inviteForGuardians(id, [{ url: 'wss://g1.example/', peer: 0 }, { url: 'wss://g2.example/', peer: 1 }]);
  assert.deepEqual(p.readInvite(inv), { guardians: [{ url: 'wss://g1.example/', peer: 0 }, { url: 'wss://g2.example/', peer: 1 }], federationId: '07'.repeat(32) });
});
