// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A SEAT STARTS FROM THE LINUX PACKAGE ITSELF (kanban #3896): 2026.2.0-rc.2 carried only arena-donor/src/manifest-sign.js, and every seat
// rolled onto it needed packages/arena-donor copied from git - main.js imports arena-donor/src/donor.js and runs bin/arena-donor.mjs on a
// node given ARENA_DEV_WASM_PKG, as the seats are. This test takes a built archive (ARENA_PACKAGE=<...linux-x64.tar.gz>), unpacks it
// into a fresh directory and starts its packages/arena-node/src/main.js as a seat is started (ARENA_DEV_WASM_PKG set, no checkout
// beside it) far enough to answer GET /identity. The package's own runtime/node runs it on Linux; elsewhere (the test machine) this node
// runs the package's code - its dependencies are JavaScript only. Without ARENA_PACKAGE it is skipped: it is a release step.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PKG = process.env.ARENA_PACKAGE;

test('a seat started from the unpacked Linux package answers /identity (kanban #3896)', { skip: !PKG && 'no ARENA_PACKAGE', timeout: 90_000 }, async () => {
  assert.match(PKG, /linux-x64\.tar\.gz$/, 'ARENA_PACKAGE names the linux-x64 archive');
  const dir = mkdtempSync(join(tmpdir(), 'pkg-start-3896-'));
  execFileSync('tar', ['xzf', PKG, '-C', dir]);
  const [top] = readdirSync(dir); const root = join(dir, top);
  for (const f of ['packages/arena-donor/src/donor.js', 'packages/arena-donor/bin/arena-donor.mjs', 'packages/arena-donor/package.json',
    'packages/arena-node/src/main.js', 'COMMIT']) assert.ok(existsSync(join(root, f)), `the package carries ${f}`);
  const nodeBin = process.platform === 'linux' && existsSync(join(root, 'runtime/node')) ? join(root, 'runtime/node') : process.execPath;
  const state = join(dir, 'state'); mkdirSync(state); mkdirSync(join(dir, 'wasm'));
  const child = spawn(nodeBin, ['src/main.js', '0', join(state, 'node.db')], { cwd: join(root, 'packages/arena-node'),
    env: { PATH: '/usr/bin:/bin', HOME: state, ARENA_BITCOIND_URL: '', ARENA_BITCOIND_COOKIE: '', ARENA_STAKE_LOCK_BIN: '',
      ARENA_FEDERATION_CLIENT_DIR: '', ARENA_APPS: '', ARENA_DONATION_NETWORK: 'testnet4', ARENA_DEV_WASM_PKG: join(dir, 'wasm'), ARENA_DEV_CLIENTS_ROOT: join(state, 'dev-clients') },
    stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '', err = '';
  child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { err += d; });
  const exited = new Promise((r) => child.on('exit', (code) => r(code)));
  try {
    const port = await Promise.race([
      new Promise((resolve) => { const t = setInterval(() => { const m = /arena-node on http:\/\/[^:]+:(\d+)/.exec(out); if (m) { clearInterval(t); resolve(Number(m[1])); } }, 50); }),
      exited.then((code) => { throw new Error(`main.js from the package exited ${code}: ${err.trim().split('\n').slice(-3).join(' | ')}`); }),
    ]);
    const res = await fetch(`http://127.0.0.1:${port}/identity`);
    assert.equal(res.status, 200);
    assert.equal((await res.arrayBuffer()).byteLength, 32, 'the identity is the node key, 32 bytes');
  } finally { child.kill('SIGTERM'); await exited; }
});
