#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
/*
 * kanban #7801: the nightly results live on the branch compatibility-results, which holds only results.json.
 *   node tools/compat-results.mjs start     before the check: take the branch's file, keep a copy of what the run starts from
 *   node tools/compat-results.mjs publish   after it: put the products this run changed on the branch's file of now, as whole rows
 * publish then fails when the report names a check that failed on our side (kanban #7827): the run is red, the other rows are stored.
 * Both run at the repository root. A results file is never merged line by line, and nothing is forced.
 * With GH_TOKEN set, git gets it from the environment, never from the command line.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual as same } from 'node:util';
import { withRow } from './compat-check.mjs';

const FILE = 'src/website/www/compatibility/results.json';
const BRANCH = 'refs/heads/compatibility-results';
const START = 'compat-report/start.json';
const REPORT = 'compat-report/report.json';
const PAGE_TEST = 'packages/arena-client/test/compatibility-page.test.js';
const BOT = { NAME: 'github-actions[bot]', EMAIL: '41898282+github-actions[bot]@users.noreply.github.com' };

function environment() {
  const env = { ...process.env };
  for (const who of ['AUTHOR', 'COMMITTER']) for (const [k, v] of Object.entries(BOT)) env[`GIT_${who}_${k}`] = v;
  if (env.GH_TOKEN) {
    const basic = Buffer.from(`x-access-token:${env.GH_TOKEN}`).toString('base64');
    console.log(`::add-mask::${basic}`);
    Object.assign(env, { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.extraheader', GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}` });
  }
  return env;
}

function gitIn(cwd) {
  const env = environment();
  return (args, input) => execFileSync('git', args, { cwd, env, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
}

/** The branch's newest commit, or null when there is no branch. A remote that does not answer throws. */
function branchHead(git) {
  try { git(['ls-remote', '--exit-code', 'origin', BRANCH]); } catch (e) { if (e.status === 2) return null; throw e; }
  git(['fetch', '-q', 'origin', BRANCH]);
  return git(['rev-parse', 'FETCH_HEAD']).trim();
}

function byProduct(text) {
  const list = JSON.parse(text);
  if (!Array.isArray(list)) throw new Error('results.json is not a list');
  const rows = new Map(list.map((r) => [`${r.kind}\n${r.name}`, r]));
  if (rows.size !== list.length) throw new Error('two rows of one product');
  return rows;
}

/**
 * The text to publish. `start` is what the run started from, `mine` what it left, `theirs` the branch's file now (null: no branch).
 * A run adds and replaces rows, never removes one; a product that both the run and somebody else changed is refused.
 */
export function mergeResults(start, mine, theirs) {
  const before = byProduct(start), after = byProduct(mine);
  for (const [k, row] of before) if (!after.has(k)) throw new Error(`${row.name}: missing from the run's results`);
  if (theirs === null) return mine;
  const now = byProduct(theirs);
  let list = [...now.values()], changed = false;
  for (const [k, row] of after) {
    if (same(row, before.get(k)) || same(row, now.get(k))) continue;
    if (!same(now.get(k), before.get(k))) throw new Error(`${row.name}: changed on the branch while this run measured it`);
    list = withRow(list, row);
    changed = true;
  }
  return changed ? `${JSON.stringify(list, null, 1)}\n` : theirs;
}

export function start(cwd) {
  const git = gitIn(cwd);
  const head = branchHead(git);
  if (head) writeFileSync(join(cwd, FILE), git(['show', `${head}:${FILE}`]));
  mkdirSync(join(cwd, 'compat-report'), { recursive: true });
  copyFileSync(join(cwd, FILE), join(cwd, START));
}

const pageTest = (cwd) => execFileSync(process.execPath, ['--test', PAGE_TEST], { cwd, stdio: 'inherit' });

export async function publish(cwd, options) {
  await store(cwd, options);
  const { ours } = JSON.parse(readFileSync(join(cwd, REPORT), 'utf8'));
  if (ours.length) throw new Error(`Our check failed, not the product; its row is unchanged. ${ours.map((x) => `${x.name} (${x.why})`).join(' | ')}`);
}

async function store(cwd, { check = pageTest, wait = 5000 } = {}) {
  const git = gitIn(cwd);
  const began = readFileSync(join(cwd, START), 'utf8');
  const mine = readFileSync(join(cwd, FILE), 'utf8');
  for (let attempt = 1; ; attempt++) {
    const head = branchHead(git);
    const theirs = head && git(['show', `${head}:${FILE}`]);
    const text = mergeResults(began, mine, theirs);
    if (text === theirs) return;
    writeFileSync(join(cwd, FILE), text);
    check(cwd);
    // a tree with this one file, built from nothing: whatever else is in the checkout cannot come along
    let id = git(['hash-object', '-w', '--stdin'], text).trim(), entry = '100644 blob';
    for (const part of FILE.split('/').reverse()) {
      id = git(['mktree'], `${entry} ${id}\t${part}\n`).trim();
      entry = '040000 tree';
    }
    const commit = git(['commit-tree', id, ...(head ? ['-p', head] : []), '-m', 'Compatibility results from the nightly check']).trim();
    try {
      git(['push', '-q', 'origin', `${commit}:${BRANCH}`]);
      return;
    } catch (e) {
      if (attempt === 3) throw e;
      await new Promise((done) => setTimeout(done, wait));
    }
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const command = { start, publish }[process.argv[2]];
  if (!command) throw new Error('usage: compat-results.mjs start|publish');
  await command(process.cwd());
}
