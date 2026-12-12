// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4846 (prepub D-01): ws 8.21.3 carries GHSA-37g9-w4hg-h9qr (memory exhaustion through unbounded automatic pongs) and the node
// runs a public WebSocketServer (/play, /guardian-p2p) with automatic pongs on. Every place that decides which ws a node or a release
// gets - each package.json, each lock file, the release build and the release workflow - names ws 8.23.0 or newer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

const REPO = new URL('../../../', import.meta.url);
const read = (p) => readFileSync(new URL(p, REPO), 'utf8');
const atLeast = (v, min) => {
  const a = String(v).replace(/^[\^~]/, '').split('.').map(Number), b = min.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return true;
};
const MIN = '8.23.0';

for (const pkg of ['arena-node', 'arena-client', 'arena-installer']) {
  test(`D-01 ${pkg}: package.json and its lock file name ws >= ${MIN}`, () => {
    const j = JSON.parse(read(`packages/${pkg}/package.json`));
    const range = (j.dependencies || {}).ws || (j.devDependencies || {}).ws;
    if (!range) return;   // a package that does not use ws
    assert.ok(atLeast(range, MIN), `${pkg}/package.json: ws ${range}`);
    const lockPath = `packages/${pkg}/package-lock.json`;
    assert.ok(existsSync(new URL(lockPath, REPO)), `${lockPath} exists`);
    const lock = JSON.parse(read(lockPath));
    const v = lock.packages['node_modules/ws'] && lock.packages['node_modules/ws'].version;
    assert.ok(v && atLeast(v, MIN), `${lockPath}: ws ${v}`);
  });
}

test(`D-01 the release build and the release workflow install no ws below ${MIN}`, () => {
  for (const f of ['tools/release/build-release.sh', '.github/workflows/release.yml']) {
    for (const m of read(f).matchAll(/\bws@(\d+\.\d+\.\d+)/g)) assert.ok(atLeast(m[1], MIN), `${f} installs ws@${m[1]}`);
  }
});
