// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4854 (prepub H-07): a node started without a database named made round.db in the working directory - inside the repository for
// anyone running it from a checkout - and .gitignore left databases, keys, seed.hex, arena.conf, editors' folders, target/ and coverage
// trackable. Safe now: no database named -> one outside the checkout (an existing ./round.db kept where it is), and those paths are ignored.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// the repository's .gitignore, judged by git itself in a fresh repository of its own (a test copy may have no .git)
const scratch = mkdtempSync(join(tmpdir(), 'prepub-h07-'));
execFileSync('git', ['init', '-q', scratch]);
copyFileSync(fileURLToPath(new URL('../../../.gitignore', import.meta.url)), join(scratch, '.gitignore'));
const ignored = (p) => { try { execFileSync('git', ['-C', scratch, 'check-ignore', '--no-index', '-q', p]); return true; } catch { return false; } };

test('#4854 H-07 the node\'s default database is not created in the working directory (a checkout); an existing one is kept', async () => {
  const main = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  assert.doesNotMatch(main, /process\.argv\[3\] \|\| 'round\.db'/, 'main.js still defaults to ./round.db');
  const { defaultDbPath } = await import('../src/db-path.js');
  const none = () => false;
  const fresh = defaultDbPath({ arg: undefined, env: {}, cwd: '/src/checkout', home: '/home/op', exists: none });
  assert.equal(fresh.path, '/home/op/.local/share/bitcoin-arena/round.db');
  assert.equal(fresh.dir, '/home/op/.local/share/bitcoin-arena');
  assert.ok(!fresh.path.startsWith('/src/checkout'));
  assert.equal(defaultDbPath({ env: { XDG_DATA_HOME: '/x' }, cwd: '/c', home: '/h', exists: none }).path, '/x/bitcoin-arena/round.db');
  assert.equal(defaultDbPath({ env: { ARENA_DATA_DIR: '/d' }, cwd: '/c', home: '/h', exists: none }).path, '/d/round.db');
  // an existing install's database stays where it is
  const kept = defaultDbPath({ env: { ARENA_DATA_DIR: '/d' }, cwd: '/c', home: '/h', exists: (p) => p === '/c/round.db' });
  assert.deepEqual(kept, { path: 'round.db', dir: null, kept: true });
  // a named database (run.js, every installed seat; :memory: in the tests) is used as named
  assert.equal(defaultDbPath({ arg: ':memory:', env: {}, cwd: '/c', home: '/h', exists: () => true }).path, ':memory:');
});

test('#4854 H-07 .gitignore keeps databases, keys, seed.hex, arena.conf, editor folders, target/ and coverage out; the public release key stays trackable', () => {
  for (const p of ['round.db', 'packages/arena-node/round.db', 'round.db-wal', 'round.db.sync-key', 'round.db.owner.json', 'x.sqlite', 'seed.hex', 'a/seed.hex',
    'arena.conf', 'tls.pem', 'node.key', '.idea/workspace.xml', '.vscode/settings.json', 'packages/arena-node/tools/stake-lock/target/debug/x', 'coverage/lcov.info', '.nyc_output/x.json'])
    assert.ok(ignored(p), `${p} is trackable`);
  assert.ok(!ignored('deploy/release/arena-release-key.pub.pem'), 'the public release key must stay tracked');
  assert.ok(!ignored('packages/arena-node/src/db-path.js'));
});
