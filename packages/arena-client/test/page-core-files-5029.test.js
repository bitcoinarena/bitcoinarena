// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5029 (review 1214, 09_pages-website finding 3): src/arena-ui/core-7d197042.js ships (the bundle puts it under legacy/) but
// index.html's ARENA_CORE_FILES did not name it, so ARENA_LOAD_CORE answered "this page carries no core 7d197042..." for a Next Block
// version 8 round below protocol 40 (known-games.js: version 8 plays core 7d197042) and the page refused it. Every core-<hash>.js the page
// ships is in ARENA_CORE_FILES under its full core hash, at its legacy/ path, with the SHA-256 of the file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';

const UI = new URL('../../../src/arena-ui/', import.meta.url);

test('every core-<hash>.js the page ships is a core ARENA_LOAD_CORE can load (its hash, path and file SHA-256)', () => {
  const html = readFileSync(new URL('index.html', UI), 'utf8');
  const start = html.indexOf('window.ARENA_CORE_FILES = {');
  assert.ok(start > 0);
  const block = html.slice(start, html.indexOf('window.ARENA_LOAD_CORE', start));
  const listed = Object.fromEntries([...block.matchAll(/'([0-9a-f]{64})':\s*\{\s*file:\s*'([^']+)',\s*sha256:\s*'([0-9a-f]{64})'\s*\}/g)].map((m) => [m[1], { file: m[2], sha256: m[3] }]));
  const known = readFileSync(new URL('../../../packages/arena-protocol/src/known-games.js', import.meta.url), 'utf8');
  for (const f of readdirSync(UI).filter((n) => /^core-[0-9a-f]{8}\.js$/.test(n))) {
    const short = f.slice(5, 13);
    const full = Object.keys(listed).find((h) => h.startsWith(short));
    assert.ok(full, `${f} ships but ARENA_CORE_FILES does not name a core ${short}...`);
    assert.ok(known.includes(full), `${full} is a core known-games.js names`);
    assert.equal(listed[full].file, `legacy/${f}`);
    assert.equal(listed[full].sha256, createHash('sha256').update(readFileSync(new URL(f, UI))).digest('hex'), `${f}'s SHA-256`);
  }
});
