// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A TEMP HOME LINKS NOTHING OUTSIDE ITS TEMP ROOT (kanban #4069): on a Mac the command's links went to /opt/homebrew/bin and
// /usr/local/bin whenever the environment named any HOME - a test's temp folder too, so the update test left bitcoinarena/arenanode in the
// the test machine's real /opt/homebrew/bin (#4068). Those shared folders are for the real user's home only; any other home gets <home>/.local/bin.
// No pathDirs given here: the guard in writeCommand alone. Meaningful on a macOS host (elsewhere the shared folders are never offered).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeCommand, writeLaunchers } from '../src/launchers.js';

const SHARED = ['/opt/homebrew/bin', '/usr/local/bin'];
const ourLinks = () => SHARED.flatMap((d) => {
  let n = []; try { n = readdirSync(d); } catch { n = []; }
  return n.filter((f) => /^(arenanode|bitcoinarena)/.test(f)).map((f) => { let to = null; try { to = readlinkSync(join(d, f)); } catch { to = null; } return `${d}/${f} -> ${to}`; });
}).sort();
const inside = (root, l) => l === null || l.startsWith(root);

test('the command written for a temp HOME on a Mac links only into that home, never into /opt/homebrew/bin or /usr/local/bin (kanban #4069)', () => {
  const root = mkdtempSync(join(tmpdir(), 'arena-4069-cmd-'));
  const H = join(root, 'user'), home = join(root, 'bitcoinarena');
  const before = ourLinks();
  const c = writeCommand({ home, release: join(root, 'release'), node: process.execPath, platform: 'darwin', env: { HOME: H, PATH: '/usr/bin:/bin' } });
  assert.deepEqual(ourLinks(), before, 'the shared folders untouched');
  assert.ok(c.file.startsWith(root), c.file);
  assert.ok(inside(root, c.link) && inside(root, c.legacy.link), JSON.stringify(c));
  if (process.platform === 'darwin') assert.equal(c.dir, join(H, '.local', 'bin'), 'the temp home\'s own folder');
});

test('the launcher install with a release (the wizard\'s path) for a temp HOME on a Mac links nothing outside the temp root (kanban #4069)', () => {
  const root = mkdtempSync(join(tmpdir(), 'arena-4069-launch-'));
  const H = join(root, 'user'), home = join(root, 'bitcoinarena'), apps = join(root, 'Applications');
  const s = { reach: { mode: 'quick', url: 'https://x.trycloudflare.com' }, core: { networks: { testnet4: {} } } };
  const before = ourLinks();
  const l = writeLaunchers({ home, s, ownerUrl: 'https://x.trycloudflare.com/Dashboard/owner', platform: 'darwin', env: { HOME: H, PATH: '/usr/bin:/bin' }, applicationsDir: apps, release: join(root, 'release') });
  assert.deepEqual(ourLinks(), before, 'the shared folders untouched');
  assert.ok(l.command && !l.command.why, JSON.stringify(l.command));
  assert.ok(inside(root, l.command.link) && inside(root, l.command.legacy.link), JSON.stringify(l.command));
});
