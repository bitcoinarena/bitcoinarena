// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE WALLET FRAME'S PAGE, WRITTEN (kanban #4895): src/wallet-page.js bundled by esbuild into one iife, put inline into src/wallet-page.html,
// written to src/arena-ui/wallet.html - one file next to the login page (verify.html), held to the release's strict policy like it (the release
// build puts the policy first in <head>, its inline script by hash). ARENA_BUNDLE_OUT writes into another directory (the release build's
// freshness check), as bundle-verify.js.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';

const here = dirname(fileURLToPath(import.meta.url));
const out = process.env.ARENA_BUNDLE_OUT ? resolve(process.env.ARENA_BUNDLE_OUT, 'wallet.html') : resolve(here, '../../../src/arena-ui/wallet.html');
const bin = resolve(here, '../node_modules/esbuild/bin/esbuild');
const js = resolve(mkdtempSync(resolve(tmpdir(), 'wallet-page-')), 'wallet-page.js');
const r = spawnSync(bin, ['src/wallet-page.js', '--bundle', '--format=iife', '--platform=browser', '--target=es2022', '--minify', '--legal-comments=none',
  '--charset=utf8', '--preserve-symlinks', `--outfile=${js}`], { stdio: 'inherit', cwd: resolve(here, '..') });
if (r.error) { console.error(`bundle-wallet: cannot run ${bin}: ${r.error.message}`); process.exit(1); }
if (r.status) process.exit(r.status || 1);
const code = readFileSync(js, 'utf8').replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--').trimEnd();
const page = readFileSync(resolve(here, '../src/wallet-page.html'), 'utf8');
const MARK = '<script>/*@WALLET_PAGE_SCRIPT@*/</script>';
if (page.split(MARK).length !== 2) { console.error('bundle-wallet: the template must hold the script marker exactly once'); process.exit(1); }
writeFileSync(out, page.replace(MARK, () => `<script>${code}</script>`));
console.log(`wallet.html  ${(Buffer.byteLength(readFileSync(out)) / 1024).toFixed(1)} KB`);
