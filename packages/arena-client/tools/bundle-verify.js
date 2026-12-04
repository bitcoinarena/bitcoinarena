// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE VERIFY PAGE, WRITTEN (kanban #3999, #3930 step 7, spec §24C.3): src/verify-page.js bundled by esbuild into one iife, put inline into
// src/verify-page.html in place of its one script's marker, written to src/arena-ui/verify.html - one self-contained file that loads nothing
// (its script and style go by hash under the bundle's strict policy). ARENA_BUNDLE_OUT writes into another directory, so the release
// build (tools/release/page-bundle.mjs freshness) can rebuild it and compare with what is committed.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';

const here = dirname(fileURLToPath(import.meta.url));
const out = process.env.ARENA_BUNDLE_OUT ? resolve(process.env.ARENA_BUNDLE_OUT, 'verify.html') : resolve(here, '../../../src/arena-ui/verify.html');
const bin = resolve(here, '../node_modules/esbuild/bin/esbuild');
const js = resolve(mkdtempSync(resolve(tmpdir(), 'verify-page-')), 'verify-page.js');
const r = spawnSync(bin, ['src/verify-page.js', '--bundle', '--format=iife', '--platform=browser', '--target=es2022', '--minify', '--legal-comments=none',
  '--charset=utf8', '--preserve-symlinks', `--outfile=${js}`], { stdio: 'inherit', cwd: resolve(here, '..') });
if (r.error) { console.error(`bundle-verify: cannot run ${bin}: ${r.error.message}`); process.exit(1); }
if (r.status) process.exit(r.status || 1);
// nothing in the script may end its <script> element early
const code = readFileSync(js, 'utf8').replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--').trimEnd();
const page = readFileSync(resolve(here, '../src/verify-page.html'), 'utf8');
const MARK = '<script>/*@VERIFY_PAGE_SCRIPT@*/</script>';
if (page.split(MARK).length !== 2) { console.error('bundle-verify: the template must hold the script marker exactly once'); process.exit(1); }
writeFileSync(out, page.replace(MARK, () => `<script>${code}</script>`));
console.log(`verify.html  ${(Buffer.byteLength(readFileSync(out)) / 1024).toFixed(1)} KB`);
