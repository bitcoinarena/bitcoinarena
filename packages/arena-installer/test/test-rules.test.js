// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7772: tools/test-rules.py, the notes CI prints on slow or chance-red patterns in new tests. The texts of the cases are in
// test-rules-cases.json, so that the tool does not name them when it reads a change to this file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const tool = fileURLToPath(new URL('../../../tools/test-rules.py', import.meta.url));
const cases = JSON.parse(readFileSync(new URL('./test-rules-cases.json', import.meta.url), 'utf8'));

/** The value of a Python expression over the tool's functions (`t`) and `given`. */
const ask = (expression, given) => JSON.parse(execFileSync('python3', ['-B', '-c', `
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location('test_rules', sys.argv[1])
t = importlib.util.module_from_spec(spec)
spec.loader.exec_module(t)
given = json.load(sys.stdin)
print(json.dumps(${expression}))`, tool], { input: JSON.stringify(given), encoding: 'utf8' }));

const answers = ask(`[t.line_notes('+++ b/' + c['file'] + '\\n@@ -0,0 +1 @@\\n+' + c['add'], lambda path: c['add']) for c in given]`,
  cases.map((c) => ({ file: 'packages/a/test/x.test.js', ...c })));
for (const [i, c] of cases.entries()) {
  test(`${c.rule}: ${c.change ? 'to change' : c.look ? 'to look at' : 'no note'}`, () => {
    const named = ([notes, part]) => (part ? notes.length === 1 && notes[0].includes(part) : !notes.length);
    const [change, look] = answers[i];
    assert.ok(named([change, c.change]) && named([look, c.look]), JSON.stringify(answers[i]));
  });
}

test('a new test file with most of its lines in another one is a repeat, one with half of them is not', () => {
  const lines = (from, n) => Array.from({ length: n }, (_, i) => `step(${from + i});`);
  const others = { 'a/old.test.js': lines(0, 20) };
  const [most, half] = ask(`[t.file_note('a/new.test.js', x, {k: set(v) for k, v in given['others'].items()}) for x in given['texts']]`,
    { others, texts: [lines(5, 20).join('\n'), lines(10, 20).join('\n')] });
  assert.deepEqual(most, [true, 'a/new.test.js is new; 75% of its lines are in old.test.js: extend that one']);
  assert.deepEqual(half, [false, 'a/new.test.js is new; 50% of its lines are in old.test.js']);
});

test('two commits in, the notes with file and line out, exit 0', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'test-rules-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: dir });
  const commit = (files) => {
    for (const [f, text] of Object.entries(files)) { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), text); }
    git('add', '.');
    git('commit', '-qm', 'x');
  };
  const wait = cases.find((c) => c.rule === 'a fixed wait').add;
  git('init', '-q');
  commit({ 'p/test/old.test.js': 'one();\n' });
  commit({ 'p/test/old.test.js': `one();\n${wait}\n`, 'p/test/new.test.js': 'one();\ntwo();\n' });
  assert.equal(execFileSync('python3', [tool, 'HEAD^1', 'HEAD'], { cwd: dir, encoding: 'utf8' }), [
    'look: p/test/new.test.js is new; 50% of its lines are in old.test.js',
    'change: p/test/old.test.js:2 waits a fixed 1_500 ms: wait for the event, or move the clock',
    'test-rules: 1 to change, 1 to look at, in 2 changed files\n'].join('\n'));
});
export const planted = () => new Promise((resolve) => setTimeout(resolve, 1500));
