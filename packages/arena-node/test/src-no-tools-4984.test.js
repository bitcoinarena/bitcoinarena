// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4984 (review 1214, 06_node-package-shape finding 1): the owner page's add-bond on a live network ran through
// tools/regtest-bond.mjs (src/add-bond-wallet.js imported it three times), a file documented as a regtest helper - the one src -> tools
// edge, and the reason tools/ could not leave the release archive. The wallet RPC now lives in src/bond-wallet-rpc.js; tools/regtest-bond.mjs
// re-exports it for the harnesses. No module under src/ imports from tools/.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const filesUnder = (d) => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? filesUnder(p) : /\.(m?js)$/.test(n) ? [p] : []; });

test('no module under arena-node/src imports from arena-node/tools (static or dynamic)', () => {
  const edges = [];
  for (const f of filesUnder(SRC)) {
    const code = readFileSync(f, 'utf8');
    for (const m of code.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*)(['"])([^'"]+)\1/g)) {
      if (/(^|\/)tools\//.test(m[2]) && m[2].startsWith('.')) edges.push(`${f.slice(SRC.length)} -> ${m[2]}`);
    }
  }
  assert.deepEqual(edges, []);
});

test('the bond wallet RPC is one module in src, and tools/regtest-bond.mjs hands the harnesses the same functions', async () => {
  const src = await import('../src/bond-wallet-rpc.js');
  const tools = await import('../tools/regtest-bond.mjs');
  assert.equal(typeof src.regtest, 'function');
  assert.equal(typeof src.regtestOwnerSecret, 'function');
  assert.equal(typeof tools.regtest, 'function');
  assert.equal(tools.regtestOwnerSecret, src.regtestOwnerSecret);
});
