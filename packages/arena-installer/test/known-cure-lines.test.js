// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// tools/known-cure.mjs lists what the other lines changed and the base has not: by file, function, test and card, on a made-up repository.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const TOOL = fileURLToPath(new URL('../../../tools/known-cure.mjs', import.meta.url));

// the class under cure: `deal` and `take` with their bodies, and a call of `deal` that is no definition of it
const dkg = ({ deal = 'return 1;', take = 'return 2;', other = 'this.deal(1);' } = {}) => [
  'export class Dkg {',
  '  async deal(peers, {',
  '    needed = 2,',
  '  } = {}) {',
  `    ${deal}`,
  '  }',
  '  take(bytes) {',
  `    ${take}`,
  '  }',
  '  other() {',
  `    ${other}`,
  '  }',
  '}',
  '',
].join('\n');

function madeUp() {
  const repo = mkdtempSync(join(tmpdir(), 'known-cure-'));
  let day = 0;
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'code', GIT_AUTHOR_EMAIL: 'code@example.invalid', GIT_COMMITTER_NAME: 'code', GIT_COMMITTER_EMAIL: 'code@example.invalid' };
  const git = (...args) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8' }).trim();
  const commit = (subject, files) => {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(repo, path)), { recursive: true });
      writeFileSync(join(repo, path), text);
    }
    env.GIT_AUTHOR_DATE = env.GIT_COMMITTER_DATE = `2026-01-${String(++day).padStart(2, '0')}T12:00:00Z`;
    git('add', '-A');
    git('commit', '-q', '-m', subject);
    return git('rev-parse', '--short=10', 'HEAD');
  };
  const on = (branch, from) => git('switch', '-q', '-c', branch, from);
  git('init', '-q', '-b', 'work');
  commit('The base (kanban #11)', { 'src/dkg.js': dkg(), 'src/quiet.js': 'export const quiet = 1;\n', 'test/gossip.test.js': '// 1\n' });
  const c = {};
  on('integration/wave-9', 'work');
  c.deal = commit('deal is single-flight (kanban #11)', { 'src/dkg.js': dkg({ deal: 'return 10;' }) });
  c.take = commit('take keeps a signed deal (kanban #12)', { 'src/dkg.js': dkg({ deal: 'return 10;', take: 'return 20;' }), 'test/gossip.test.js': '// 2\n' });
  c.after = commit('take, after a restart too (kanban #12)', { 'src/dkg.js': dkg({ deal: 'return 10;', take: 'return 21;' }) });
  c.faster = commit('A faster test (kanban #13)', { 'test/gossip.test.js': '// 3\n' });
  c.unrelated = commit('Something else (kanban #13)', { 'src/dkg.js': dkg({ deal: 'return 10;', take: 'return 21;', other: 'this.deal(2);' }) });
  // the same cure carried to another branch: one cure, listed once
  on('backlog/carried', 'work');
  git('cherry-pick', c.deal);
  c.carried = git('rev-parse', '--short=10', 'HEAD');
  on('private/idea', 'work');
  commit('deal, on a branch that is no line (kanban #99)', { 'src/dkg.js': dkg({ deal: 'return 99;' }) });
  on('elsewhere', 'work');
  c.interim = commit('deal refuses an empty set (kanban #14)', { 'src/dkg.js': dkg({ deal: 'return 14;' }) });
  git('update-ref', 'refs/remotes/origin/interim-1', 'HEAD');
  git('switch', '-q', 'work');
  git('branch', '-q', '-D', 'elsewhere');
  return { repo, env, c };
}

test('known-cure lists the commits of the other lines the base does not have, by file, function, test and card', (t) => {
  const { repo, env, c } = madeUp();
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const runIn = (cwd, ...args) => spawnSync(process.execPath, [TOOL, ...args], { cwd, env, encoding: 'utf8' });
  const run = (...args) => runIn(repo, ...args);
  const listed = (...args) => {
    const r = run(...args);
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trimEnd().split('\n').map((l) => l.replace(/^(\S+) 2026-01-\d\d /, '$1 '));
  };
  const line = {
    deal: `${c.deal} #11 integration/wave-9 deal is single-flight (kanban #11)`,
    take: `${c.take} #12 integration/wave-9 take keeps a signed deal (kanban #12)`,
    after: `${c.after} #12 integration/wave-9 take, after a restart too (kanban #12)`,
    faster: `${c.faster} #13 integration/wave-9 A faster test (kanban #13)`,
    unrelated: `${c.unrelated} #13 integration/wave-9 Something else (kanban #13)`,
    interim: `${c.interim} #14 interim-1 deal refuses an empty set (kanban #14)`,
  };
  // newest first; the call in other() is no change of deal, and the base's own #11 and the private branch are never there
  assert.deepEqual(listed('dkg.js', 'deal'), [line.interim, line.deal]);
  assert.deepEqual(listed('deal'), [line.interim, line.deal]);
  assert.deepEqual(listed('src/dkg.js:take'), [line.after, line.take]);
  assert.deepEqual(listed('dkg.js'), [line.interim, line.unrelated, line.after, line.take, line.deal]);
  // the test: what touched it, and the rest of the card of the commit that cured code too - not of the test-only one
  assert.deepEqual(listed('gossip'), [line.faster, `${line.after} (same card)`, line.take]);
  assert.deepEqual(listed('#12'), [line.after, line.take]);
  // against a base that has the original, the copy is still a commit the base does not have
  assert.deepEqual(listed('--base', 'integration/wave-9', 'dkg.js', 'deal'), [line.interim, `${c.carried} #11 backlog/carried deal is single-flight (kanban #11)`]);
  assert.deepEqual(listed('quiet.js'), ['none']);
  assert.deepEqual(listed('404'), ['none']);
  assert.match(run('404').stderr, /no proof.*only in a merge.*after the last fetch in this worktree \(never here\)/, '"none" says what it cannot see');
  assert.equal(run('dkg.js', 'deal').stderr, '');
  assert.equal(runIn(join(repo, 'src'), 'deal').stdout, run('deal').stdout, 'the same from a folder below');
  for (const args of [['dkg.js', 'nothing'], ['nowhere.js']]) {
    const r = run(...args);
    assert.equal(r.status, 2, `${args.join(' ')}: a name that is nowhere is not "none"`);
    assert.equal(r.stdout, '');
  }
});
