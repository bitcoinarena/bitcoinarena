// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// PREPUB K-21..K-27 (kanban #4877), "predictable temp paths": two places put code they then load under the shared temp directory by a
// name anyone can guess - the donor's lock client (`<tmp>/arena-donor-lock-client-<pid>.mjs`, copied, then import()ed) and a seat without
// a plugins directory judging a game (`<tmp>/arena-judge-<seat key>`, game files written, then run). Another user of the machine could
// make that path first (a symlink, a directory of their own) and have their code run as the node. Now each is a fresh mkdtemp directory
// (0700, a random name).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

test('K-26 the donor copies its lock client into a fresh mkdtemp directory, not a guessable name in the temp directory', () => {
  const src = read('../../arena-donor/bin/arena-donor.mjs');
  const fn = src.slice(src.indexOf('async function lockClient()'), src.indexOf('async function lockClient()') + 1200);
  assert.ok(!/join\(tmpdir\(\), `arena-donor-lock-client-\$\{process\.pid\}\.mjs`\)/.test(fn), 'no pid-named file in the shared temp directory');
  assert.match(fn, /mkdtempSync\(join\(tmpdir\(\), 'arena-donor-'\)\)/);
});

test('K-26 a seat without a plugins directory judges in a mkdtemp directory of its own', () => {
  const src = read('../src/server.js');
  const at = src.indexOf('const judgeDir = ');
  const line = src.slice(at, src.indexOf('\n', at));
  assert.ok(!/arena-judge-\$\{toHex\(round\.pubkey\)/.test(line), line);
  assert.match(src.slice(at - 400, at + 400), /mkdtempSync\(joinPath\(os\.tmpdir\(\), 'arena-judge-'\)\)/);
});
