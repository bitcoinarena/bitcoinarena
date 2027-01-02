// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { allowed, formatFiles } from './format.js';

const file = 'packages/arena-node/test/example.test.js';

test('only handwritten tests and tools are eligible', () => {
  for (const path of [
    file,
    'packages/arena-web/test/example.test.mjs',
    'tools/example.mjs',
    'tools/quality/format.js',
    'packages/arena-node/tools/example.js',
  ]) {
    assert.equal(allowed(path), true, path);
  }
  for (const path of [
    'packages/arena-client/dist/bundle.js',
    'packages/arena-node/src/main.js',
    'packages/arena-node/test/plugins/rps/index.js',
    'packages/arena-node/test/fixtures/example.test.js',
    'packages/arena-node/test/mock.js',
    'packages/arena-client/tools/vendor-example.js',
    'tools/hosted-games/lib/arena-client.js',
    'tools/client.min.js',
    'tools/quality/node_modules/test.js',
    'src/arena-ui/arena-client.js',
  ]) {
    assert.equal(allowed(path), false, path);
  }
});

test('write applies the agreed style and preserves game versions and pinned clients', () => {
  const directory = mkdtempSync(join(tmpdir(), 'arena-format-'));
  copyFileSync(new URL('../../biome.json', import.meta.url), join(directory, 'biome.json'));
  const dirty = 'function f(){return "ok"}';
  const cases = [
    [file, "function f() {\n  return 'ok';\n}\n"],
    ['tools/hosted-games/rps/v16/index.js', dirty],
    ['packages/arena-node/test/plugins/rps/v16/index.js', dirty],
    ['tools/versions/rps-16.js', dirty],
    ['tools/arena-client.js', dirty],
    ['tools/blwp-core.js', dirty],
    ['tools/test-vectors/vector.js', dirty],
    ['tools/hosted-nextblock/shell.js', dirty],
  ];
  for (const [name] of cases) {
    const path = join(directory, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, dirty);
  }
  const paths = cases.map(([name]) => name);
  const check = formatFiles(paths, '--check', directory);
  assert.equal(check.status, 1);
  assert.match(check.stdout + check.stderr, /example\.test\.js/);
  const write = formatFiles(paths, '--write', directory);
  assert.equal(write.status, 0, write.stdout + write.stderr);
  for (const [name, expected] of cases) assert.equal(readFileSync(join(directory, name), 'utf8'), expected, name);
  assert.equal(formatFiles(paths, '--check', directory).status, 0);
});
