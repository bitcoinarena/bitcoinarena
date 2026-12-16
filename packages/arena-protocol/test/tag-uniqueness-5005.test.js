// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Regression test for kanban #5005: enforce unique TAG strings and TYPE_* bytes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import * as C from '../src/constants.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC_DIR = join(HERE, '..', 'src');
const require = createRequire(join(HERE, '..', 'package.json'));
const acorn = require('acorn');

test('#5005 assertUniqueTags throws on duplicate tag strings and TAG is frozen and unique', () => {
  assert.equal(typeof C.assertUniqueTags, 'function', 'constants.js must export assertUniqueTags');
  assert.throws(
    () => C.assertUniqueTags({ first: 'ARENA/v1/Dup', second: 'ARENA/v1/Dup' }),
    /duplicate tag/i,
    'duplicate tag strings must be rejected',
  );
  assert.throws(
    () => C.assertUniqueTags({ empty: '' }),
    /tag/i,
    'empty tag strings must be rejected',
  );
  assert.equal(Object.isFrozen(C.TAG), true, 'TAG must be frozen so no caller can mutate or collide it');
  assert.doesNotThrow(() => C.assertUniqueTags(C.TAG));
});

test('#5005 TYPE_* message bytes in constants.js are all unique', () => {
  const seen = new Map();
  for (const [k, v] of Object.entries(C)) {
    if (!k.startsWith('TYPE_')) continue;
    assert.ok(Number.isInteger(v) && v >= 0 && v <= 0xff, `${k} is a single type byte`);
    assert.equal(seen.has(v), false, `duplicate TYPE byte 0x${v.toString(16)} shared by ${seen.get(v)} and ${k}`);
    seen.set(v, k);
  }
  assert.ok(seen.size >= 80, `expected >= 80 TYPE_* constants, found ${seen.size}`);
});

test('#5005 no new duplicate ARENA/ or BLWP/ tag string literals across arena-protocol/src', () => {
  // Pre-existing wire-frozen shared literal: day-round.js:40 (sha256) and hosting-standing.js:262 (taggedHash)
  // both use 'ARENA/v1/Hoster' for §25B hoster ranking; cannot rename without changing wire hashes.
  const KNOWN_SHARED = new Set(['ARENA/v1/Hoster']);
  const seen = new Map();
  for (const f of readdirSync(SRC_DIR).filter((x) => x.endsWith('.js')).sort()) {
    const src = readFileSync(join(SRC_DIR, f), 'utf8');
    for (const tok of acorn.tokenizer(src, { ecmaVersion: 'latest', sourceType: 'module', locations: true })) {
      if (tok.type.label === 'string' && /^(?:ARENA|BLWP)\//.test(tok.value)) {
        if (!seen.has(tok.value)) seen.set(tok.value, []);
        seen.get(tok.value).push(`${f}:${tok.loc.start.line}`);
      }
    }
  }
  const unexpected = [];
  for (const [tag, locs] of seen) {
    if (locs.length > 1 && !KNOWN_SHARED.has(tag)) unexpected.push(`${tag} -> ${locs.join(', ')}`);
  }
  assert.deepEqual(unexpected, [], `unexpected duplicate tag strings: ${unexpected.join('; ')}`);
});
