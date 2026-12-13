// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4853 (prepub H-06): the release workflow's test job was red on a fresh checkout. Its first step ran
// `rm packages/arena-node/node_modules`, a path no longer tracked (kanban #739), so the step failed before anything was installed; and
// the installer's tests had no node_modules of their own (nor arena-client's sources they import), so every file that reaches
// @noble/curves, bcryptjs or ws failed - ws was not even declared by the installer, whose own-chain-api test imports it. Now the step
// removes only what is there (rm -f), gives the installer and arena-client arena-node's node_modules exactly as the release build does
// (build-release.sh links them), and every third-party package an installer source, binary or test imports is declared and locked.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const REPO = new URL('../../../', import.meta.url);
const read = (p) => readFileSync(new URL(p, REPO), 'utf8');
const PKG = new URL('../', import.meta.url).pathname;
const walk = (d) => (existsSync(d) ? readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : /\.m?js$/.test(n) ? [p] : []; }) : []);
const OWN = /^(arena-|blwp-|btc-updown|nextblock|rock-paper-scissors|hello-world|arena:)/;

// the release workflow's test job, comments dropped, continued lines joined
const testJob = () => {
  const y = read('.github/workflows/release.yml').replace(/\\\n/g, ' ');
  const job = y.slice(y.indexOf('\n  test:'), y.indexOf('\n  build:'));
  assert.ok(job.length > 20, 'release.yml has a test job before the build job');
  return job.split('\n').map((l) => l.replace(/(^|\s)#.*$/, '')).join('\n');
};

test('H-06 the release test job removes no path a fresh checkout lacks (rm -f)', () => {
  const rms = [...testJob().matchAll(/(?:^|[\s;&|(])rm\s+([^\n;&|)]*)/g)];
  for (const m of rms) assert.match(m[1], /(^|\s)-[a-zA-Z]*f/, `release.yml test job: "rm ${m[1].trim()}" fails when the path is absent`);
});

test('H-06 the installer tests in the release job have dependencies: installer and arena-client get arena-node\'s node_modules first', () => {
  const job = testJob();
  const at = job.indexOf('name: installer tests');
  assert.ok(at > 0, 'the release test job runs the installer tests');
  const before = job.slice(0, at);
  assert.match(before, /cd packages\/arena-node && npm ci\b/, 'arena-node is installed from its lock file');
  for (const p of ['arena-installer', 'arena-client'])
    assert.match(before, new RegExp(`ln -s[fn]* \\.\\./arena-node/node_modules packages/${p}/node_modules`), `${p} gets arena-node's node_modules before the installer tests`);
});

test('H-06 every third-party package an installer source, binary or test imports is declared, locked, and in arena-node\'s lock', () => {
  const j = JSON.parse(read('packages/arena-installer/package.json'));
  const declared = { ...j.dependencies, ...j.devDependencies };
  const lock = JSON.parse(read('packages/arena-installer/package-lock.json')).packages;
  const nodeLock = JSON.parse(read('packages/arena-node/package-lock.json')).packages;
  const used = new Set();
  for (const f of ['src', 'bin', 'test', 'tools'].flatMap((d) => walk(join(PKG, d))))
    for (const m of readFileSync(f, 'utf8').matchAll(/(?:\bfrom\s+|\bimport\(\s*)(['"])([@a-z0-9][^'"\s]*)\1/g)) {
      if (/^node:/.test(m[2])) continue;
      const name = m[2].startsWith('@') ? m[2].split('/').slice(0, 2).join('/') : m[2].split('/')[0];
      if (!OWN.test(name)) used.add(name);
    }
  assert.ok(used.has('ws'), 'the scan sees the ws import of test/own-chain-api.test.js');
  for (const name of used) {
    assert.ok(declared[name], `arena-installer imports ${name} without declaring it`);
    assert.ok(lock[`node_modules/${name}`], `arena-installer's lock holds ${name}`);
    assert.equal(lock[`node_modules/${name}`].version, (nodeLock[`node_modules/${name}`] || {}).version, `${name}: the version arena-node's node_modules (the one CI links) has`);
  }
});
