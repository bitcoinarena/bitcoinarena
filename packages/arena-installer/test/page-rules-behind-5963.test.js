// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5963: the page swap compared numbers and versions, never the rule files page and seats share, and the page made a stake the seats
// refused. tools/release/page-rules-behind.mjs names each rule the seats have and the page lacks. Run here on a made-up repository.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const TOOL = fileURLToPath(new URL('../../../tools/release/page-rules-behind.mjs', import.meta.url));
const RULES = 'packages/arena-protocol/src', CLIENT = 'packages/arena-client/src';
const LIMITS = `export const A = 1;\n\nexport const B = 2;\n\nexport const C = 3;\n\nexport const D = 4;\n\nexport const MIN_BLOCKS = 1;\n`;
const STRICTER = LIMITS.replace('MIN_BLOCKS = 1', 'MIN_BLOCKS = 6');

/** A repository whose page takes in lock.js and, through it, limits.js; unused.js it does not take in. */
function repository() {
  const root = mkdtempSync(join(tmpdir(), 'page-rules-'));
  const git = (...args) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();
  const commit = (subject, files) => {
    for (const [path, text] of Object.entries(files)) { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); }
    git('add', '-A'); git('commit', '-qm', subject);
    return git('rev-parse', 'HEAD');
  };
  const at = (from) => git('checkout', '-q', '--detach', from);
  git('init', '-q');
  const base = commit('base', { [`${CLIENT}/stake.js`]: "import { lock } from '../../arena-protocol/src/lock.js';\nexport const stake = lock;\n",
    [`${RULES}/lock.js`]: "import { MIN_BLOCKS } from './limits.js';\nexport const lock = MIN_BLOCKS;\n",
    [`${RULES}/limits.js`]: LIMITS, [`${RULES}/unused.js`]: 'export const u = 1;\n' });
  const run = (page, seats, accept) => {
    const file = join(root, '.git', 'accept');
    if (accept !== undefined) writeFileSync(file, accept);
    const r = spawnSync(process.execPath, [TOOL, '--page', page, '--seats', seats, ...(accept === undefined ? [] : ['--accept', file])], { cwd: root, encoding: 'utf8', timeout: 60_000 });
    return { code: r.status, text: r.stdout + r.stderr };
  };
  return { git, commit, at, base, run };
}

test('a rule the seats have and the page lacks is named, until it is accepted by the seats\' file', () => {
  const r = repository();
  const seats = r.commit('Seats: at least 6 blocks (kanban #1)', { [`${RULES}/limits.js`]: STRICTER, [`${RULES}/unused.js`]: 'export const u = 2;\n',
    [`${CLIENT}/stake.js`]: "import { lock } from '../../arena-protocol/src/lock.js';\nexport const stake = lock + 0;\n" });
  const got = r.run(r.base, seats);
  assert.equal(got.code, 1, got.text);
  assert.ok(got.text.includes(`${RULES}/limits.js`), got.text);
  assert.ok(got.text.includes(seats.slice(0, 7)) && got.text.includes('Seats: at least 6 blocks (kanban #1)'), got.text);
  assert.ok(!got.text.includes('unused.js'), 'the page does not take that file in');
  assert.match(got.text, /arena-client\/src: 1 file differs/);

  const blob = r.git('rev-parse', `${seats}:${RULES}/limits.js`);
  const accepted = r.run(r.base, seats, `# what the page may lack\n\n${RULES}/limits.js ${blob} only the seats ask this (kanban #1)\n`);
  assert.equal(accepted.code, 0, accepted.text);
  assert.match(accepted.text, /accepted: only the seats ask this \(kanban #1\)/);
  // accepted for the file as it was: a later change of the seats asks again
  const later = r.commit('Seats: another rule (kanban #2)', { [`${RULES}/limits.js`]: `${STRICTER}export const MAX = 9;\n` });
  assert.equal(r.run(r.base, later, `${RULES}/limits.js ${blob} only the seats ask this (kanban #1)\n`).code, 1);
  for (const bad of [`${RULES}/limits.js ${blob}\n`, `${RULES}/limits.js ${blob} no card named\n`, `${RULES}/limits.js abc short hash (kanban #1)\n`]) {
    assert.equal(r.run(r.base, seats, bad).code, 2, bad);
  }
});

test('a patch the page has taken over, and a page that is ahead, stop nothing', () => {
  const r = repository();
  const seats = r.commit('Seats: at least 6 blocks (kanban #1)', { [`${RULES}/limits.js`]: STRICTER });
  r.at(r.base);
  r.commit('Page: its own change', { [`${CLIENT}/other.js`]: 'export const o = 1;\n' });
  r.git('cherry-pick', seats);
  const picked = r.git('rev-parse', 'HEAD');
  const got = r.run(picked, seats);
  assert.equal(got.code, 0, got.text);
  // the page went on from the rule: the seats' line is not there as it was, but the patch is
  const further = r.commit('Page: 8 blocks', { [`${RULES}/limits.js`]: LIMITS.replace('MIN_BLOCKS = 1', 'MIN_BLOCKS = 8') });
  const on = r.run(further, seats);
  assert.equal(on.code, 0, on.text);
  const ahead = r.run(further, r.base);
  assert.equal(ahead.code, 0, ahead.text);
});

test('a rule written in while a merge was resolved on the seats is named too', () => {
  const r = repository();
  const side = r.commit('side', { [`${CLIENT}/side.js`]: 'export const s = 1;\n' });
  r.at(r.base);
  r.commit('main', { [`${CLIENT}/main.js`]: 'export const m = 1;\n' });
  r.git('merge', '-q', '--no-commit', '--no-ff', side);
  const seats = r.commit('Merge with a rule (kanban #3)', { [`${RULES}/limits.js`]: STRICTER });
  const page = r.git('rev-parse', `${seats}^1`);
  const got = r.run(page, seats);
  assert.equal(got.code, 1, got.text);
  assert.ok(got.text.includes('Merge with a rule (kanban #3)'), got.text);
});

test('a commit that does not exist, or no page sources, is no pass', () => {
  const r = repository();
  assert.equal(r.run('0123456789abcdef0123456789abcdef01234567', r.base).code, 2);
  assert.equal(r.run(r.base, 'no-such-branch').code, 2);
  const empty = r.git('commit-tree', '-m', 'empty', r.git('hash-object', '-t', 'tree', '/dev/null'));
  assert.equal(r.run(empty, r.base).code, 2);
});
