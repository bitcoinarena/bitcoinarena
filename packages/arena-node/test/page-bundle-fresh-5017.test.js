// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE RELEASE PAGE REBUILDS EVERY SCRIPT THE PAGE SERVES FROM SOURCE (kanban #5017): page-bundle.mjs kept its own list of the builds it
// compares, and it lacked arena-nostr.js (the Nostr login, #4141: once shipped stale), which the freshness test did check. A page whose
// login bundle was not the build of its commit could be bundled into a release unseen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, writeFileSync, symlinkSync, rmSync } from 'node:fs';
import { cpSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { freshness, ARCHIVED } from '../../../tools/release/page-bundle.mjs';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const UI = join(ROOT, 'src/arena-ui');

test('#5017 the release page finds this tree\'s login bundle the build of its source', () => {
  const nostr = freshness(ROOT).find((f) => f.name === 'arena-nostr.js');
  assert.equal(nostr?.ok, true, JSON.stringify(nostr));
});

test('#5017 the release page refuses a login bundle one byte off its build', () => {
  // the same source; the page's copy of arena-nostr.js differs by one byte, every other served file is this tree's
  const stage = mkdtempSync(join(tmpdir(), 'fresh-5017-'));
  try {
    symlinkSync(join(ROOT, 'packages'), join(stage, 'packages'));
    mkdirSync(join(stage, 'src/arena-ui'), { recursive: true });
    for (const f of readdirSync(UI)) if (f !== 'arena-nostr.js') symlinkSync(join(UI, f), join(stage, 'src/arena-ui', f));
    const bytes = readFileSync(join(UI, 'arena-nostr.js'));
    bytes[bytes.length - 1] ^= 1;
    writeFileSync(join(stage, 'src/arena-ui/arena-nostr.js'), bytes);
    const nostr = freshness(stage).find((f) => f.name === 'arena-nostr.js');
    // stale, not a build that failed (which reads false as well)
    assert.equal(nostr?.ok, false, JSON.stringify(nostr));
    assert.match(nostr.why, /is not the build of the commit's source/);
  } finally { rmSync(stage, { recursive: true, force: true }); }
});

test('#7855 the login bundle is built from what the release archives of the commit, not only from a whole tree', () => {
  // the release page rebuilds in a stage that holds the ARCHIVED paths alone; packages/arena-client/nostr was not among them
  const stage = mkdtempSync(join(tmpdir(), 'fresh-7855-'));
  const paths = ARCHIVED.filter((p) => /^packages\/arena-(client|protocol)\/|^src\/arena-ui$/.test(p));
  for (const f of execFileSync('git', ['-C', ROOT, 'ls-files', '-z', '--', ...paths], { encoding: 'utf8', maxBuffer: 1 << 28 }).split('\0').filter(Boolean)) {
    if (!existsSync(join(ROOT, f))) continue;
    mkdirSync(dirname(join(stage, f)), { recursive: true });
    cpSync(join(ROOT, f), join(stage, f));
  }
  symlinkSync(join(ROOT, 'packages/arena-client/node_modules'), join(stage, 'packages/arena-client/node_modules'));
  const nostr = freshness(stage).find((f) => f.name === 'arena-nostr.js');
  assert.equal(nostr?.ok, true, JSON.stringify(nostr));
});
