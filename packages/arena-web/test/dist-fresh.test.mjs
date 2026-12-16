// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE BUNDLES A RELEASE SHIPS ARE THE BUILD OF THIS SOURCE (kanban #564, 2026-10-21: "pack the release"): every page script
// packages/arena-web builds - the node's owner screens, dashboard, rounds and "my node is offline" pages, the installer's steps, the Arena
// page's one bundle, its health and proposals views - is built again here with esbuild into a folder of its own (tools/build.mjs,
// ARENA_WEB_OUT) and must be byte for byte what dist/ and the pages' own copies hold. A view changed without its build fails here, not
// on a node.
import { test } from 'node:test';
import { buildSync } from 'esbuild';
import { bundleRefusals } from '../../../tools/release/page-bundle.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const repo = join(root, '../..');
const read = (p) => readFileSync(p);

test('every bundle in dist/ and every copy beside its page is the build of this source', () => {
  const out = mkdtempSync(join(tmpdir(), 'arena-web-fresh-'));
  try {
    execFileSync(process.execPath, [join(root, 'tools/build.mjs')], { cwd: root, env: { ...process.env, ARENA_WEB_OUT: out }, stdio: 'pipe' });
    const built = readdirSync(out).sort();
    const tracked = ['arena.css', 'dashboard.js', 'emergency.js', 'explorer.js', 'health.js', 'owner-page.html', 'owner.js', 'proposals.js', 'rounds.js', 'site.js'];
    assert.deepEqual(built, [...tracked, 'arena.js', 'wizard.js'].sort(), 'account for every build output');
    const stale = [];
    const same = (shipped, f) => { if (!read(shipped).equals(read(join(out, f)))) stale.push(`${shipped.slice(repo.length + 1)} (${f})`); };
    // what the node and its release read from dist/ (tracked there)
    for (const f of tracked) same(join(root, 'dist', f), f);
    // the copies each page carries beside itself
    same(join(repo, 'src/arena-ui/site-react.js'), 'site.js');
    same(join(repo, 'src/website/explorer/www/explorer.js'), 'explorer.js');
    same(join(repo, 'src/arena-ui/arena-react.js'), 'arena.js');
    same(join(repo, 'src/arena-ui/health/react.js'), 'health.js');
    same(join(repo, 'src/arena-ui/proposals/react.js'), 'proposals.js');
    same(join(repo, 'src/arena-ui/offline/react.js'), 'emergency.js');
    same(join(repo, 'packages/arena-installer/www/wizard.js'), 'wizard.js');
    assert.deepEqual(stale, [], 'not rebuilt: run node packages/arena-web/tools/build.mjs ');
  } finally { rmSync(out, { recursive: true, force: true }); }
});

// #5036: the /games page has its own entry point outside arena-web.
test('games-check.js is the minified ESM build of the website checks', () => {
  const { outputFiles } = buildSync({ entryPoints: [join(repo, 'src/website/games-check.js')], bundle: true, format: 'esm', minify: true, write: false });
  assert.ok(read(join(repo, 'src/website/www/js/games-check.js')).equals(outputFiles[0].contents), 'rebuild as documented in src/website/games-check.js');
});

test('the assembled page must carry the service worker verbatim from the source commit', () => {
  const worker = read(join(repo, 'src/arena-ui/verify-sw.js'));
  assert.deepEqual(bundleRefusals({ 'verify-sw.js': worker }, worker), []);
  for (const files of [{}, { 'verify-sw.js': Buffer.from('stale') }])
    assert.match(bundleRefusals(files, worker).join(' '), /verify-sw\.js/);
});
