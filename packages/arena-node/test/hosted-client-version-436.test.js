// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #436: after a reload the game could not be loaded - the page held one client file and checked it against another version's manifest. A hosted version is
// served by the seat that hosts it: the file whose bytes its own manifest names, whichever versions lie beside it, and never another one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { clientOf } from '../src/hosted-client.js';

const urls = ['updown.js', 'updown-v30.js', 'hosted.js'].map((f) => new URL(`../../../tools/hosted-games/${f}`, import.meta.url).href), sha = (u) => createHash('sha256').update(readFileSync(new URL(u))).digest();
test('#436 each version gets the client its own manifest names, on every load; none is taken for another', () => {
  for (const u of urls) for (let load = 0; load < 2; load++) {
    const got = clientOf({ manifest: { clients: [new Uint8Array(sha(u))] }, clientUrls: urls }); assert.equal(got.ok, true); assert.equal(got.hash, sha(u).toString('hex'));
  }
  assert.equal(clientOf({ manifest: { clients: [new Uint8Array(32).fill(1)] }, clientUrls: urls }).ok, false);
});
