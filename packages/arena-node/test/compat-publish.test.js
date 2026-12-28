// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { publishIssues } from '../tools/compat-publish.mjs';
import { publish, start } from '../tools/compat-results.mjs';
import { run } from '../tools/compat-run.mjs';

test('triage creates one issue per product and updates it only for a changed failure', async () => {
  const issues = [], updates = [];
  const report = { date: '2026-11-17', works: [], skipped: [], reminders: [], ours: [{ name: 'Other', kind: 'NWC wallet', why: 'open login' }], failed: [{ name: 'Wallet', kind: 'NWC wallet', version: '1', failing: { get_info: 'timeout' } }] };
  const api = { list: async () => issues, create: async (row) => issues.push({ ...row, number: 1 }), update: async (n, body) => { updates.push(n); issues[0].body = body; } };
  await publishIssues(report, api);
  await publishIssues(report, api);
  assert.equal(issues.length, 1);
  assert.equal(updates.length, 0);
  report.failed[0].failing.get_info = 'refused';
  await publishIssues(report, api);
  await publishIssues(report, api);
  assert.deepEqual(updates, [1]);
  assert.match(issues[0].body, /report suspected product bugs to the team/);
  assert.doesNotMatch(issues[0].body, /Other/, 'what failed on our side stays out of a product\'s issue');
});

const FILE = 'src/website/www/compatibility/results.json';
const row = (name, version) => ({ name, kind: 'NWC wallet', version });
const text = (...rows) => `${JSON.stringify(rows, null, 1)}\n`;

/** A remote that refuses main, as the real one does, and shallow checkouts of it, as the workflow makes them. */
function repository() {
  const top = mkdtempSync(join(tmpdir(), 'compat-results-'));
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd: join(top, cwd), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const write = (cwd, content, file = FILE) => { mkdirSync(dirname(join(top, cwd, file)), { recursive: true }); writeFileSync(join(top, cwd, file), content); };
  const commit = (cwd) => { git(cwd, 'add', '-A'); git(cwd, 'commit', '-qm', 'x'); };
  git('.', 'init', '-q', '--bare', '-b', 'main', 'remote.git');
  git('.', 'init', '-q', '-b', 'main', 'seed');
  write('seed', text(row('A', '1'), row('B', '1')));
  commit('seed');
  git('seed', 'push', '-q', join(top, 'remote.git'), 'main');
  const hook = (script) => { writeFileSync(join(top, 'remote.git/hooks/update'), `#!/bin/sh\n[ "$1" != refs/heads/main ] || exit 1\n${script}`); chmodSync(join(top, 'remote.git/hooks/update'), 0o755); };
  hook('');
  let n = 0;
  const clone = (...args) => { const name = `c${++n}`; git('.', 'clone', '-q', ...args, `file://${join(top, 'remote.git')}`, name); return name; };
  return {
    hook, write,
    /** A night: the start step, then the rows the run leaves (none: it changed nothing). */
    night(...rows) { const job = clone('--depth=1'); start(join(top, job)); if (rows.length) write(job, text(...rows)); this.report(job); return job; },
    report(job, report = { ours: [] }) { write(job, JSON.stringify(report), 'compat-report/report.json'); },
    publish: (job) => publish(join(top, job), { check: () => {}, wait: 0 }),
    /** Somebody else's commit on the results branch. */
    hand(...rows) { const job = clone('-b', 'compatibility-results'); write(job, text(...rows)); commit(job); git(job, 'push', '-q', 'origin', 'HEAD'); },
    published: () => JSON.parse(git('remote.git', 'show', `compatibility-results:${FILE}`)).map((r) => `${r.name} ${r.version}`),
    tip: () => git('remote.git', 'rev-parse', 'compatibility-results'),
    files: () => git('remote.git', 'ls-tree', '-r', '--name-only', 'compatibility-results'),
    checkedOut: (job) => readFileSync(join(top, job, FILE), 'utf8'),
  };
}

test('nightly results: the branch is made with only the results, the next night starts from it, no change adds no commit', async () => {
  const repo = repository();
  await repo.publish(repo.night());
  assert.equal(repo.files(), FILE);
  await repo.publish(repo.night(row('A', '2'), row('B', '1')));
  const third = repo.night();
  assert.equal(repo.checkedOut(third), text(row('A', '2'), row('B', '1')));
  const tip = repo.tip();
  await repo.publish(third);
  assert.equal(repo.tip(), tip);
});

test('nightly results: a moved branch keeps its rows and takes the run\'s products as whole rows', async () => {
  const repo = repository();
  await repo.publish(repo.night());
  const job = repo.night(row('A', '2'), row('B', '1'), row('C', '1'));
  repo.hand(row('A', '1'), row('B', '9'));
  repo.hook('[ -e once ] || { touch once; exit 1; }\n');   // the first push loses a race
  await repo.publish(job);
  assert.deepEqual(repo.published(), ['A 2', 'B 9', 'C 1']);
});

test('nightly results: nothing is published over a product changed meanwhile, nor a list that lost or doubled one', async () => {
  const repo = repository();
  await repo.publish(repo.night());
  const late = repo.night(row('A', '2'), row('B', '1'));
  repo.hand(row('A', '3'), row('B', '1'));
  const tip = repo.tip();
  await assert.rejects(repo.publish(late), /A: changed on the branch/);
  await assert.rejects(repo.publish(repo.night(row('A', '4'))), /B: missing/);
  await assert.rejects(repo.publish(repo.night(row('A', '3'), row('B', '1'), row('B', '2'))), /two rows/);
  assert.equal(repo.tip(), tip);
});

test('nightly results: a product that failed on our side turns publishing red, after the other product\'s row is stored', async () => {
  const repo = repository();
  await repo.publish(repo.night());
  const job = repo.night();
  const got = await run({
    products: ['A', 'B'].map((name) => ({ name, kind: 'NWC wallet', check: 'nwc', secret: `COMPAT_${name}`, version: '2' })),
    results: JSON.parse(repo.checkedOut(job)), secrets: { COMPAT_A: 'pairing-A', COMPAT_B: 'pairing-B' }, versionOf: async () => '2',
    checkers: { nwc: async (secret, { asked }) => { if (secret === 'pairing-B') throw new Error('open login: no button'); asked(); return { get_info: 'ok' }; } },
  });
  repo.write(job, text(...got.results));
  repo.report(job, got.report);
  await assert.rejects(repo.publish(job), /Our check failed.*B \(run: open login: no button\)/);
  assert.deepEqual(repo.published(), ['A 2', 'B 1']);
});
