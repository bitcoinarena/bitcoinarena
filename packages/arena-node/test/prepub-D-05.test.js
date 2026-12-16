// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Prepub D-05 (kanban #4850): the GitHub workflows can no longer be hijacked through a rewritten action tag, an
// attacker-chosen input or ref name spliced into a shell script, a token every job may write with, or checkout
// credentials left on disk for later steps. Read as text (no YAML dependency): every workflow in .github/workflows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '.github', 'workflows');
const files = readdirSync(DIR).filter((f) => /\.ya?ml$/.test(f));
const read = (f) => readFileSync(join(DIR, f), 'utf8').split('\n');
const indent = (l) => l.length - l.trimStart().length;

test('there are workflows to check', () => assert.ok(files.length >= 1));

for (const f of files) {
  const lines = read(f);

  test(`${f}: every action is pinned by a full commit SHA, not a tag`, () => {
    for (const l of lines) {
      const m = l.match(/^\s*(?:-\s*)?uses:\s*([^\s#]+)/);
      if (!m) continue;
      if (m[1].startsWith('./')) continue;
      assert.match(m[1], /@[0-9a-f]{40}$/, `${f}: ${l.trim()}`);
    }
  });

  test(`${f}: the default token is read-only; write is granted per job`, () => {
    const i = lines.findIndex((l) => /^permissions:/.test(l));
    assert.ok(i >= 0, `${f} has no top-level permissions`);
    const block = [lines[i]];
    for (let j = i + 1; j < lines.length && (lines[j] === '' || indent(lines[j]) > 0); j++) block.push(lines[j]);
    assert.ok(!/write|write-all/.test(block.join('\n')), `${f} top-level permissions: ${block.join(' ')}`);
  });

  test(`${f}: checkout does not leave its credentials for later steps`, () => {
    lines.forEach((l, i) => {
      if (!/uses:\s*actions\/checkout@/.test(l)) return;
      const base = indent(l.replace(/-\s*/, (s) => ' '.repeat(s.length)));
      let ok = false;
      for (let j = i + 1; j < lines.length && (lines[j] === '' || indent(lines[j]) >= base); j++) {
        if (indent(lines[j]) === base && /^\s*-/.test(lines[j])) break;
        if (/^\s*persist-credentials:\s*false\b/.test(lines[j])) ok = true;
      }
      assert.ok(ok, `${f}:${i + 1} checkout without persist-credentials: false`);
    });
  });

  test(`${f}: no expression is spliced into a run script (inputs pass through env:)`, () => {
    lines.forEach((l, i) => {
      const m = l.match(/^(\s*)(?:-\s*)?run:\s*(.*)$/);
      if (!m) return;
      if (m[2] && !/^[|>]/.test(m[2])) {
        assert.ok(!m[2].includes('${{'), `${f}:${i + 1} ${l.trim()}`);
        return;
      }
      const base = indent(l);
      for (let j = i + 1; j < lines.length && (lines[j].trim() === '' || indent(lines[j]) > base); j++) {
        assert.ok(!lines[j].includes('${{'), `${f}:${j + 1} ${lines[j].trim()}`);
      }
    });
  });
}
