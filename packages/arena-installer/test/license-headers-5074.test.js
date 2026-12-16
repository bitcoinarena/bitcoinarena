// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5074 (review 1214, 12_tests-repo finding 11): tools/license-headers.py --check exited 1 (537 files) and nothing ran it. Every
// source file it covers carries the header, and the check runs here (the release's test job runs the installer tests) - and it leaves out
// the files whose bytes are hashed into a game id or a pin: Orange Pill Run's core, hosted client and assets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../../../', import.meta.url));

test('every source file the licence tool covers carries the header (license-headers.py --check exits 0)', () => {
  const r = spawnSync('python3', ['tools/license-headers.py', '--check'], { cwd: repo, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test('the licence tool never touches a file whose bytes a game id or a pin hashes', () => {
  const src = spawnSync('python3', ['-c', `
import re
src = open('tools/license-headers.py').read()
m = re.search(r"EXCLUDE = re.compile\\(([\\s\\S]*?)\\)\\nKINDS", src)
EX = eval('re.compile(' + m.group(1) + ')')
for f in ['packages/orange-pill-run/src/sim/world.js', 'packages/orange-pill-run/client/src/main.js', 'tools/hosted-games/lib/arena-curve.js',
          'packages/orange-pill-run/hosted/assets/x.js', 'packages/orange-pill-run/hosted-v2/assets/x.js', 'packages/arena-installer/www/wizard.js']:
    assert EX.search(f), f
print('ok')
`], { cwd: repo, encoding: 'utf8' });
  assert.equal(src.status, 0, src.stdout + src.stderr);
  assert.match(src.stdout, /ok/);
});
