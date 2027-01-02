// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
import { execFileSync, spawnSync } from 'node:child_process';
import { lstatSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import knownClients from '../../packages/arena-client/known-good-clients.json' with { type: 'json' };

const root = resolve(import.meta.dirname, '../..');
const pinned = new Set([
  ...Object.keys(knownClients.pinned),
  ...Object.values(knownClients.games).flatMap((game) =>
    Object.values(game).flatMap((version) => Object.keys(version))
  ),
]);

export function allowed(file) {
  const name = basename(file);
  if (pinned.has(name) || name.startsWith('vendor-') || /\.min\.[cm]?js$/.test(name)) return false;
  return /^(?:tools\/[^/]+\.[cm]?js|tools\/quality\/[^/]+\.js|packages\/arena-[^/]+\/(?:test\/[^/]+\.test\.[cm]?js|tools\/[^/]+\.[cm]?js))$/.test(
    file
  );
}

const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

export function formatFiles(files, mode, directory = root) {
  const paths = files.filter((file) => allowed(file) && lstatSync(resolve(directory, file)).isFile());
  if (!paths.length) return { status: 0, stdout: '', stderr: '' };

  const biome = resolve(import.meta.dirname, 'node_modules/@biomejs/biome/bin/biome');
  const args = ['format', '--config-path=' + resolve(directory, 'biome.json'), '--colors=off', '--reporter=concise'];
  if (mode === '--write') args.push('--write');
  const result = spawnSync(process.execPath, [biome, ...args, ...paths.map((file) => './' + file)], {
    cwd: directory,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  return result;
}

if (import.meta.main) {
  const [mode, ref = 'HEAD'] = process.argv.slice(2);
  if (!['--check', '--write'].includes(mode)) throw new Error('Expected --check or --write');
  const base = git('rev-parse', '--verify', '--end-of-options', ref + '^{commit}').trim();
  const added = git('diff', '--no-ext-diff', '--no-textconv', '-M', '--name-only', '-z', '--diff-filter=A', base, '--');
  const untracked = git('ls-files', '--others', '--exclude-standard', '-z');
  const files = [...new Set((added + untracked).split('\0'))].filter(Boolean);
  const result = formatFiles(files, mode);
  if (result.status !== 0) {
    const diagnostic = (result.stdout + result.stderr).replaceAll('::', ': :').replaceAll('##[', '# #[');
    console.error(diagnostic.trimEnd() || 'Biome did not finish.');
    process.exitCode = result.status ?? 1;
  }
}
