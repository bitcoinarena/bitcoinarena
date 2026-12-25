// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5858 (page n8e, #5412): the page's confirmation calls ARENACLIENT.ownEntrySeated and ARENACLIENT.joinSaidRoundFull, guarded, so a bundle
// that does not hand them out skips the own-entry lookup without a word. Both must be in the bundle's returned object, and the page copy must equal dist.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const dist = readFileSync(new URL('../dist/arena-client.js', import.meta.url), 'utf8');
const page = readFileSync(new URL('../../../src/arena-ui/arena-client.js', import.meta.url), 'utf8');

test('#5858 the client bundle hands the page ownEntrySeated and joinSaidRoundFull', () => {
  const ret = dist.slice(dist.lastIndexOf('\nreturn {'));
  assert.match(ret, /ownEntrySeated: ownEntrySeated/);
  assert.match(ret, /joinSaidRoundFull: joinSaidRoundFull/);
  assert.equal(page, dist, 'src/arena-ui/arena-client.js is the dist bundle');
});
