// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4987, #5069 (review 1214, 06_node-package-shape finding 4, 12_tests-repo finding 5): build-release.sh archived packages/arena-node
// whole and stripped only test/ - 217 tool files (numbered rehearsals, attack harnesses, canary scripts that ssh to an operator host, a
// plist with a home path), perf baselines, and 26 tools that import test/ and so could not start from the archive. The archive names the
// node's parts: src, pages, package.json, its lock, the stake-lock tool's source, and the tools a node runs or an operator is told to run
// (faucet-ecash.mjs, which exchange-liquidity.js spawns; guardian-recover.mjs, testnet4-advert-update.mjs, polymarket-adapter.mjs, which
// the node's own messages name) with what they import.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
function carriedFiles() {
  const sh = readFileSync(join(repo, 'tools/release/build-release.sh'), 'utf8');
  const lines = sh.split('\n'); const start = lines.findIndex((l) => l.startsWith('git -C "$ROOT" archive "$REF"'));
  let archive = '';
  for (let i = start; i < lines.length; i++) { archive += ` ${lines[i].replace(/\\$/, '')} `; if (!lines[i].endsWith('\\')) break; }
  const roots = archive.split(/\s+/).filter((w) => w.startsWith('packages/'));
  return new Set(execFileSync('git', ['ls-files', ...roots], { cwd: repo, encoding: 'utf8' }).split('\n').filter((f) => f && !/^packages\/(arena-node|arena-protocol|arena-installer|arena-sdk)\/test\//.test(f)));
}
// the tools a release carries: what src spawns, what the node's messages tell an operator to run
const RUN_TOOLS = ['faucet-ecash.mjs', 'guardian-recover.mjs', 'testnet4-advert-update.mjs', 'polymarket-adapter.mjs'];

test('the archive carries no arena-node perf baselines and no tool beyond the ones a node runs (and their imports)', () => {
  const node = [...carriedFiles()].filter((f) => f.startsWith('packages/arena-node/'));
  assert.deepEqual(node.filter((f) => f.startsWith('packages/arena-node/perf/')), []);
  const tools = node.filter((f) => f.startsWith('packages/arena-node/tools/') && !f.startsWith('packages/arena-node/tools/stake-lock/')).map((f) => f.slice('packages/arena-node/tools/'.length));
  assert.ok(tools.length <= 12, `tools in the archive: ${tools.length} (${tools.slice(0, 20).join(', ')}...)`);
  for (const t of RUN_TOOLS) assert.ok(tools.includes(t), t);
  for (const f of ['src/main.js', 'pages/owner.html', 'package.json', 'package-lock.json', 'tools/stake-lock/Cargo.toml']) assert.ok(node.includes(`packages/arena-node/${f}`), f);
});

test('every tool the archive carries starts: each relative import resolves inside the archive (none reaches test/)', () => {
  const carried = carriedFiles();
  const skip = /^packages\/(nextblock|rock-paper-scissors|btc-updown|hello-world)\//;   // the apps: fetched before a seat starts
  const todo = [...carried].filter((f) => /^packages\/arena-node\/tools\/[^/]+\.m?js$/.test(f));
  assert.ok(todo.length >= RUN_TOOLS.length);
  const seen = new Set(); const missing = [];
  while (todo.length) {
    const f = todo.pop(); if (seen.has(f)) continue; seen.add(f);
    if (!carried.has(f)) { missing.push(f); continue; }
    const src = readFileSync(join(repo, f), 'utf8').replace(/`(?:\\[\s\S]|\$\{[^}]*\}|[^`\\])*`/g, '``');
    for (const m of src.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|^\s*import\s+)['"](\.{1,2}\/[^'"]+\.m?js)['"]/gm)) {
      const to = join(f, '..', m[1]);
      if (!skip.test(to)) todo.push(to);
    }
  }
  assert.deepEqual(missing, [], 'modules a carried tool imports that the release does not carry');
});

test('src spawns no arena-node tool the archive does not carry', () => {
  const carried = carriedFiles();
  const files = execFileSync('git', ['ls-files', 'packages/arena-node/src'], { cwd: repo, encoding: 'utf8' }).split('\n').filter((f) => /\.m?js$/.test(f));
  const named = new Set();
  for (const f of files) for (const m of readFileSync(join(repo, f), 'utf8').matchAll(/'tools',\s*'([A-Za-z0-9_.-]+\.m?js)'/g)) named.add(m[1]);
  assert.ok(named.has('faucet-ecash.mjs'));
  assert.deepEqual([...named].filter((t) => !carried.has(`packages/arena-node/tools/${t}`)), []);
});
