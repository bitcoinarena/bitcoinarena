// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5989: the client bundle ships without its whole-line comments (more than half of its download). The code must be the same code: both
// builds are parsed and printed again without comments and white space, and the two prints are one string (a `//` line inside a template literal
// that the strip had taken would differ here).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { transformSync } from 'esbuild';

const build = (env) => {
  const out = mkdtempSync(join(tmpdir(), 'bundle-5989-'));
  execFileSync(process.execPath, [fileURLToPath(new URL('../tools/bundle.js', import.meta.url))], { env: { ...process.env, ...env, ARENA_BUNDLE_OUT: out } });
  return readFileSync(join(out, 'arena-client.js'), 'utf8');
};

test('#5989 the bundle without comment lines is the same code, and at most 60 % of the download', () => {
  const slim = build({}), full = build({ ARENA_BUNDLE_COMMENTS: '1' });
  const code = (s) => transformSync(s, { minifyWhitespace: true, legalComments: 'none', charset: 'utf8' }).code;
  assert.ok(code(slim) === code(full), 'the code differs');
  const a = gzipSync(slim).length, b = gzipSync(full).length;
  console.log(`# gzipped: ${a} bytes, with comments ${b}`);
  assert.ok(a < 0.6 * b, `${a} of ${b} bytes`);
});
