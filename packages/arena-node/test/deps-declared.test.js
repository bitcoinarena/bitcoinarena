// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// EVERY PACKAGE THE NODE AND THE INSTALLER IMPORT IS DECLARED (kanban #570): gateway.js imported bcryptjs and the seat @noble/hashes while
// neither package.json named them - the release workflow installs them by name, so releases had them, but a tree set up from the
// package.json files did not: /owner/services could not load the installer's services and answered its fallback. Each third-party import
// of src/ and bin/ must be in that package's dependencies; the installer's node_modules is the node's (a link), so the node declares
// the installer's too, at the versions release.yml installs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const PKG = new URL('../../', import.meta.url).pathname;
const walk = (d) => (existsSync(d) ? readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : /\.(m?js)$/.test(n) ? [p] : []; }) : []);
const importsOf = (pkg) => {
  const out = new Set();
  for (const f of [...walk(join(PKG, pkg, 'src')), ...walk(join(PKG, pkg, 'bin'))])
    // a module specifier only: a name after `from ` or `import(`, never a word "from" inside a string
    for (const m of readFileSync(f, 'utf8').matchAll(/(?:\bfrom\s+|\bimport\(\s*)(['"])([@a-z0-9][^'"\s]*)\1/g)) {
      if (/^node:/.test(m[2])) continue;
      out.add(m[2].startsWith('@') ? m[2].split('/').slice(0, 2).join('/') : m[2].split('/')[0]);
    }
  return out;
};
const declared = (pkg) => new Set(Object.keys(JSON.parse(readFileSync(join(PKG, pkg, 'package.json'), 'utf8')).dependencies || {}));
// OPTIONAL IMPORTS (kanban #2915): loaded lazily and switched off when absent, never installed by the release - the faucet's Telegram
// reader (telegram-userbot.js: "telegram reader off: the telegram package is not installed")
const OPTIONAL = new Set(['telegram']);
const OWN = /^(arena-|blwp-|btc-updown|nextblock|rock-paper-scissors|hello-world|arena:)/;

for (const pkg of ['arena-node', 'arena-installer']) {
  test(`${pkg}: every third-party import is in its package.json`, () => {
    const missing = [...importsOf(pkg)].filter((m) => !OWN.test(m) && !OPTIONAL.has(m) && !declared(pkg).has(m));
    assert.deepEqual(missing, [], `${pkg} imports ${missing.join(', ')} without declaring it`);
  });
}

test('the node declares what the installer imports (the installer\'s node_modules is the node\'s), at the versions the release installs', () => {
  const node = declared('arena-node');
  for (const m of importsOf('arena-installer')) if (!OWN.test(m)) assert.ok(node.has(m), `arena-node does not declare ${m}, which the installer imports`);
  // kanban #4851 (prepub D-06): release.yml installs with npm ci from arena-node's package-lock.json, so the lock file names the versions
  const release = readFileSync(new URL('../../../.github/workflows/release.yml', import.meta.url), 'utf8');
  assert.match(release, /cd packages\/arena-node && npm ci --omit=dev\b/, 'release.yml installs arena-node from its lock file');
  const lock = JSON.parse(readFileSync(join(PKG, 'arena-node', 'package-lock.json'), 'utf8')).packages;
  const deps = JSON.parse(readFileSync(join(PKG, 'arena-node', 'package.json'), 'utf8')).dependencies;
  for (const [name, range] of Object.entries(deps)) assert.equal((lock[`node_modules/${name}`] || {}).version, range.replace(/^\^/, ''), `the lock release.yml installs from has ${name} at ${range}`);
});
