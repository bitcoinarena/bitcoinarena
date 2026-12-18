// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE RELEASE PAGE REBUILDS EVERY SCRIPT THE PAGE SERVES FROM SOURCE (kanban #5017): page-bundle.mjs kept its own list of the builds it
// compares, and it lacked arena-nostr.js (the Nostr login, #4141: once shipped stale), which the freshness test did check. A page whose
// login bundle was not the build of its commit could be bundled into a release unseen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { freshness } from '../../../tools/release/page-bundle.mjs';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));

test('#5017 the release page compares arena-nostr.js with its build, as the freshness test does', () => {
  const nostr = freshness(ROOT).find((f) => f.name === 'arena-nostr.js');
  assert.equal(nostr?.ok, true, JSON.stringify(nostr));
});
