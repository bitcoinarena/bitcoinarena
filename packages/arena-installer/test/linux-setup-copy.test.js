// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE LINUX .DEB'S SETUP FOR A NORMAL USER: the .deb puts the release under /opt, owned by root, and the installer writes into its release
// (the apps, packages/<app>.fetching): "The apps could not be downloaded" (EACCES). The setup now copies a release it cannot write into the
// node's home and starts it from there. Driven here with the real script, a read-only stand-in for /opt and a stub release.
// Beside it: the release workflow's fresh-install smoke expects the wizard's first step as state.js has it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, symlinkSync, readFileSync, readdirSync, existsSync, lstatSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { STEPS } from '../src/state.js';

const ROOT = resolve(fileURLToPath(import.meta.url), '../../../..');
const SETUP = join(ROOT, 'tools/release/pkg/linux/bitcoin-arena-node-setup');

// the stub installer does what made the real one fail: it writes a folder into the release it was started from
const INSTALLER = `import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const release = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
try { mkdirSync(release + '/packages/app.fetching', { recursive: true }); writeFileSync(release + '/packages/app.fetching/x', 'x'); }
catch (e) { console.error('The apps could not be downloaded: ' + e.message); process.exit(1); }
console.log('release ' + release);
console.log('http://127.0.0.1:1/?t=stub-token');
`;

const script = (file, body) => { writeFileSync(file, `#!/bin/sh\n${body}\n`); chmodSync(file, 0o755); };
const mode = (dir, m) => {
  if (m & 0o200) chmodSync(dir, m);
  for (const e of readdirSync(dir)) { const p = join(dir, e); if (lstatSync(p).isDirectory()) mode(p, m); }
  if (!(m & 0o200)) chmodSync(dir, m);
};

function machine() {
  const top = mkdtempSync(join(tmpdir(), 'deb-setup-'));
  const opt = join(top, 'opt'), home = join(top, 'home'), bin = join(top, 'bin');
  for (const d of [opt, home, bin]) mkdirSync(d);
  // no browser is opened; `tail -f --pid` (GNU's alone) only prints the log, every other tail is the system's
  script(join(bin, 'xdg-open'), 'exit 0');
  script(join(bin, 'tail'), 'if [ "$3" = -f ]; then exec cat "$4"; fi\nPATH=/usr/bin:/bin exec tail "$@"');
  const put = (name) => {
    const r = join(opt, name);
    for (const d of ['runtime', 'packages/arena-installer/bin']) mkdirSync(join(r, d), { recursive: true });
    symlinkSync(process.execPath, join(r, 'runtime/node'));
    writeFileSync(join(r, 'packages/arena-installer/bin/arena-install.mjs'), INSTALLER);
    return r;
  };
  const start = () => spawnSync('sh', [SETUP], { encoding: 'utf8', timeout: 60000,
    env: { PATH: `${bin}:${process.env.PATH}`, HOME: home, ARENA_SETUP_OPT: opt } });
  const releases = join(home, '.bitcoinarena', 'releases');
  return { top, opt, home, bin, put, start, releases, lock: () => mode(opt, 0o555), unlock: () => mode(opt, 0o755) };
}
const startedFrom = (r) => (r.stdout.match(/^release (.+)$/m) || [])[1] || '';
const NAME = 'bitcoin-arena-node-2026.2.0-linux-x64';
// the stand-in for /opt is locked with file modes: root would write through them

test('a release the user cannot write is copied into the node\'s home and the installer starts from the copy', () => {
  const m = machine();
  const rel = m.put(NAME);
  m.lock();
  try {
    const r = m.start();
    assert.match(r.stdout, /\?t=stub-token/, `no one-time link: ${r.stdout}${r.stderr}`);
    const copy = join(m.releases, NAME);
    assert.ok(startedFrom(r).endsWith(join('.bitcoinarena', 'releases', NAME)), `started from ${startedFrom(r)}`);
    assert.ok(existsSync(join(copy, 'packages/app.fetching/x')), 'the installer wrote into its own release folder');
    assert.ok(!existsSync(join(rel, 'packages/app.fetching')), 'the release under /opt is untouched');
    assert.equal(lstatSync(join(m.home, '.bitcoinarena')).mode & 0o077, 0, 'the home it made is the owner\'s alone');

    // a second start takes the finished copy
    writeFileSync(join(copy, 'first-copy'), '1');
    const again = m.start();
    assert.match(again.stdout, /\?t=stub-token/, again.stdout + again.stderr);
    assert.equal(startedFrom(again), startedFrom(r));
    assert.ok(existsSync(join(copy, 'first-copy')), 'the same copy, not a new one');
    assert.deepEqual(readdirSync(m.releases), [NAME]);

    // a newer .deb is copied beside
    m.unlock();
    const next = 'bitcoin-arena-node-2026.3.0-linux-x64';
    m.put(next);
    m.lock();
    const newer = m.start();
    assert.ok(startedFrom(newer).endsWith(next), newer.stdout + newer.stderr);
    assert.deepEqual(readdirSync(m.releases).sort(), [NAME, next]);
  } finally { m.unlock(); }
});

test('a copy that fails is said in plain words and never taken for a whole one', () => {
  const m = machine();
  m.put(NAME);
  m.lock();
  try {
    // a disk that fills up in the middle of the copy
    script(join(m.bin, 'cp'), 'for a; do d=$a; done\nmkdir -p "$d/runtime"\necho "cp: write error: No space left on device" >&2\nexit 1');
    const r = m.start();
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /could not copy its files.*disk is full/s);
    assert.match(r.stderr, /No space left on device/);
    assert.ok(!existsSync(join(m.releases, NAME)), 'no release folder from half a copy');

    // still full: the same side folder again, no second half copy
    assert.equal(m.start().status, 1);
    assert.deepEqual(readdirSync(m.releases), [`.${NAME}.copying`]);
  } finally { m.unlock(); }
});

test('a half copy left by a start that was cut off is not used', () => {
  const m = machine();
  m.put(NAME);
  m.lock();
  try {
    // half an installer, read-only as the copy under /opt was
    const left = join(m.releases, `.${NAME}.copying`);
    mkdirSync(join(left, 'packages/arena-installer/bin'), { recursive: true });
    writeFileSync(join(left, 'packages/arena-installer/bin/arena-install.mjs'), 'half a fi', { mode: 0o444 });
    mode(left, 0o555);
    const r = m.start();
    assert.match(r.stdout, /\?t=stub-token/, r.stdout + r.stderr);
    assert.ok(startedFrom(r).endsWith(join('releases', NAME)), `started from ${startedFrom(r)}`);
    assert.deepEqual(readdirSync(m.releases), [NAME], 'the half copy was completed and renamed');
  } finally { m.unlock(); }
});

test('a release the user can write is started where it is', () => {
  const m = machine();
  const rel = m.put(NAME);
  const r = m.start();
  assert.match(r.stdout, /\?t=stub-token/, r.stdout + r.stderr);
  assert.ok(startedFrom(r).endsWith(join('opt', NAME)), `started from ${startedFrom(r)}`);
  assert.ok(existsSync(join(rel, 'packages/app.fetching/x')));
  assert.ok(!existsSync(m.releases), 'nothing copied');
});

test('release.yml\'s fresh install expects the wizard\'s first step, on every system', () => {
  const yml = readFileSync(join(ROOT, '.github/workflows/release.yml'), 'utf8');
  const expected = [...yml.matchAll(/"step":"([a-z]+)"/g)].map((x) => x[1]);
  assert.equal(expected.length, 2, 'the Linux/macOS smoke and the Windows smoke');
  assert.deepEqual(expected, [STEPS[0], STEPS[0]]);
});

test('#8394 the .deb gives every user the right to read the whole release before it is packed', () => {
  const text = readFileSync(new URL('../../../tools/release/package.sh', import.meta.url), 'utf8');
  const unpacked = text.indexOf('tar -xzf "$OUT/$R.tar.gz" -C "$P/opt/bitcoin-arena-node"'), readable = text.indexOf('chmod -R a+rX "$P/opt/bitcoin-arena-node"'), packed = text.indexOf('dpkg-deb', unpacked);
  assert.ok(unpacked > 0 && readable > unpacked && packed > readable);
});
