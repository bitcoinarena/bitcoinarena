// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4851 (prepub D-06): the installer had no lock file and the release build and the release workflow installed with
// --no-package-lock, so transitive dependencies floated, nothing checked an integrity hash and install scripts ran. Now every package the
// release installs from has a committed lock file whose every entry carries an npm registry URL and a sha512 integrity, the installer's
// lock names the same versions as arena-node's (the release links the installer's node_modules to arena-node's), and every npm install in
// the release build and in CI is an `npm ci --ignore-scripts` from a lock file.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';

const REPO = new URL('../../../', import.meta.url);
const read = (p) => readFileSync(new URL(p, REPO), 'utf8');
const lockOf = (pkg) => JSON.parse(read(`packages/${pkg}/package-lock.json`));

for (const pkg of ['arena-installer', 'arena-node', 'arena-web']) {
  test(`D-06 ${pkg}: a lock file that matches package.json, every entry pinned by registry URL and sha512`, () => {
    assert.ok(existsSync(new URL(`packages/${pkg}/package-lock.json`, REPO)), `packages/${pkg}/package-lock.json exists`);
    const j = JSON.parse(read(`packages/${pkg}/package.json`)), lock = lockOf(pkg);
    assert.equal(lock.lockfileVersion, 3);
    const root = lock.packages[''];
    assert.deepEqual(root.dependencies || {}, j.dependencies || {}, `${pkg}: lock root dependencies = package.json`);
    assert.deepEqual(root.devDependencies || {}, j.devDependencies || {}, `${pkg}: lock root devDependencies = package.json`);
    for (const name of Object.keys({ ...j.dependencies, ...j.devDependencies })) assert.ok(lock.packages[`node_modules/${name}`], `${pkg}: ${name} locked`);
    for (const [k, v] of Object.entries(lock.packages)) {
      if (!k) continue;
      assert.match(v.resolved || '', /^https:\/\/registry\.npmjs\.org\//, `${pkg}: ${k} resolved from the npm registry`);
      assert.match(v.integrity || '', /^sha512-[A-Za-z0-9+/]+={0,2}$/, `${pkg}: ${k} has a sha512 integrity`);
      for (const dep of Object.keys(v.dependencies || {})) {
        const parts = k.split('/node_modules/');
        let found = false;
        for (let i = parts.length; i > 0 && !found; i--) found = !!lock.packages[`${parts.slice(0, i).join('/node_modules/')}/node_modules/${dep}`];
        found = found || !!lock.packages[`node_modules/${dep}`];
        assert.ok(found, `${pkg}: ${k} needs ${dep}, which the lock holds`);
      }
    }
  });
}

test('D-06 the installer resolves the same versions as arena-node (the release gives it arena-node\'s node_modules)', () => {
  const inst = lockOf('arena-installer').packages, node = lockOf('arena-node').packages;
  for (const [k, v] of Object.entries(inst)) {
    if (!k) continue;
    assert.ok(node[k], `arena-node locks ${k} too`);
    assert.equal(v.version, node[k].version, `${k}: installer ${v.version}, arena-node ${node[k].version}`);
    assert.equal(v.integrity, node[k].integrity, `${k}: the same integrity`);
  }
});

test('D-06 the release build and every workflow install only from a lock file and run no install script', () => {
  const files = ['tools/release/build-release.sh',
    ...readdirSync(new URL('.github/workflows/', REPO)).filter((f) => /\.ya?ml$/.test(f)).map((f) => `.github/workflows/${f}`)];
  let seen = 0;
  for (const f of files) {
    // a command continued with a trailing backslash is one command
    const text = read(f).replace(/\\\n/g, ' ');
    for (const line of text.split('\n')) {
      const code = line.replace(/(^|\s)#.*$/, '');
      if (!/\bnpm\s+(install|i|ci|add)\b/.test(code)) continue;
      seen++;
      assert.doesNotMatch(code, /--no-package-lock/, `${f}: ${code.trim()}`);
      // the release build and the release workflow install from a lock file; core.yml (no package of its own) installs one
      // dependency-free package at an exact version
      if (f === '.github/workflows/core.yml') assert.match(code, /\bacorn@\d+\.\d+\.\d+(\s|$)/, `${f}: an exact version: ${code.trim()}`);
      else assert.match(code, /\bnpm\s+ci\b/, `${f}: installs from the lock file (npm ci): ${code.trim()}`);
      assert.match(code, /--ignore-scripts\b/, `${f}: runs no install script: ${code.trim()}`);
    }
  }
  assert.ok(seen >= 3, `the release build and the release workflow install their dependencies (${seen} npm commands seen)`);
});
