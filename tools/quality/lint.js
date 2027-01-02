// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { included, lint, ranges } from './rules.js';

process.chdir(import.meta.dirname + '/../../');
const git = (...args) => execFileSync('git', ['--literal-pathspecs', ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const base = git('rev-parse', '--verify', '--end-of-options', (process.argv[2] || 'HEAD') + '^{commit}').trim();
const diff = (...args) => git('diff', '--no-ext-diff', '--no-textconv', '--no-color', '-M', ...args);
const changes = diff('--name-status', '-z', '--diff-filter=AMR', base, '--').split('\0');
const files = new Map();
for (let i = 0; i < changes.length - 1;) {
  const status = changes[i++], original = changes[i++];
  const file = status.startsWith('R') ? changes[i++] : original;
  if (status !== 'R100') files.set(file, status === 'A' ? null : original);
}
for (const path of git('ls-files', '--others', '--exclude-standard', '-z').split('\0')) {
  if (path) files.set(path, null);
}

let errors = 0;
for (const [file, original] of files) {
  if (!included(file)) continue;
  if (!lstatSync(file).isFile()) continue;
  const changed = original ? ranges(diff('-U0', base, '--', ...new Set([original, file]))) : null;
  const messages = lint(file, readFileSync(file, 'utf8'), changed);
  for (const m of messages) {
    const line = JSON.stringify(file) + ':' + m.line + ':' + m.column + ' ' + (m.ruleId ?? 'parse') + ' ' + m.message;
    console.error(line.replaceAll('::', ': :').replaceAll('##[', '# #['));
    errors++;
  }
}
if (errors) process.exitCode = 1;
