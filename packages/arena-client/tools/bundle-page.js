// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Shared esbuild page bundler (kanban #5098): bundles an entry module into one inline <script> inside an HTML template,
// written to src/arena-ui/<out> (or $ARENA_BUNDLE_OUT/<out> for freshness checks).
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';

const here = dirname(fileURLToPath(import.meta.url));
const pkg = resolve(here, '..');

export function bundlePage({ entry, template, mark, out, name = out.replace(/\.html$/, '') }) {
  const target = process.env.ARENA_BUNDLE_OUT ? resolve(process.env.ARENA_BUNDLE_OUT, out) : resolve(here, '../../../src/arena-ui', out);
  const bin = resolve(pkg, 'node_modules/esbuild/bin/esbuild');
  const dir = mkdtempSync(resolve(tmpdir(), `${name}-`));
  const js = resolve(dir, `${name}.js`);
  try {
    const r = spawnSync(bin, [entry, '--bundle', '--format=iife', '--platform=browser', '--target=es2022', '--minify', '--legal-comments=none',
      '--charset=utf8', '--preserve-symlinks', `--outfile=${js}`], { stdio: 'inherit', cwd: pkg });
    if (r.error) { console.error(`${name}: cannot run ${bin}: ${r.error.message}`); process.exit(1); }
    if (r.status) process.exit(r.status || 1);
    // nothing in the script may end its <script> element early
    const code = readFileSync(js, 'utf8').replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--').trimEnd();
    const page = readFileSync(resolve(pkg, template), 'utf8');
    if (page.split(mark).length !== 2) { console.error(`${name}: the template must hold the script marker exactly once`); process.exit(1); }
    writeFileSync(target, page.replace(mark, () => `<script>${code}</script>`));
    console.log(`${out}  ${(Buffer.byteLength(readFileSync(target)) / 1024).toFixed(1)} KB`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
