// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// NO CLASS DEFINES A METHOD TWICE (kanban #6149): the later one wins without a word, and `node --check` passes it. Round had two `playerSigned`, so
// every paid entry of a protocol 42 round was refused.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGES = fileURLToPath(new URL('../../', import.meta.url));

/** The methods a source defines twice in one class ("line 12: name, first at line 3"), and how many it defines in all. */
function methodsTwice(source) {
  const twice = [];
  let indent = null, seen = null, count = 0;
  source.split('\n').forEach((line, i) => {
    const opens = /^(\s*)(?:export )?(?:default )?(?:(?:const|let) \w+ = |return )?class\b.*\{\s*$/.exec(line);
    if (indent === null) { if (opens) { indent = opens[1]; seen = new Map(); } return; }
    if (line.startsWith(`${indent}}`)) { indent = null; return; }
    if (!line.startsWith(`${indent}  `)) return;
    const m = /^(static )?(?:async )?(get |set )?\*?(#?[\w$]+)\(/.exec(line.slice(indent.length + 2));
    if (!m) return;
    count++;
    const name = `${m[1] || ''}${m[2] || ''}${m[3]}`;
    if (seen.has(name)) twice.push(`line ${i + 1}: ${name}, first at line ${seen.get(name)}`);
    seen.set(name, i + 1);
  });
  return { twice, count };
}

test('a method defined twice is found, and a getter beside its setter or a static of the same name is not one', () => {
  const lines = ['export class A {', '  one(a, b = f(a)) {', '    if (a) {', '    }', '  }', '  get size() { return 1; }', '  set size(n) { }', '  static one() { }', '  async one(', '    a) {', '  }', '}', 'class B {', '  one() { }', '}'];
  assert.deepEqual(methodsTwice(lines.join('\n')), { twice: ['line 9: one, first at line 2'], count: 6 });
});

test('no class of packages/*/src defines a method twice', () => {
  const twice = [];
  let count = 0;
  for (const pkg of fs.readdirSync(PACKAGES)) {
    const src = path.join(PACKAGES, pkg, 'src');
    if (!fs.existsSync(src)) continue;
    for (const file of fs.readdirSync(src, { recursive: true }).filter((f) => /\.m?js$/.test(f) && !f.includes('node_modules'))) {
      const found = methodsTwice(fs.readFileSync(path.join(src, file), 'utf8'));
      count += found.count;
      twice.push(...found.twice.map((t) => `packages/${pkg}/src/${file} ${t}`));
    }
  }
  assert.ok(count > 1000, `the search still reads the classes: ${count} methods`);
  assert.deepEqual(twice, []);
});
