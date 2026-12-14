// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4548 (audit wf20 c0-update-custody #1).
// wf20 c0-update-custody #1: a partly unpacked LND (tar stopped midway: disk full, reboot or kill during an update) is taken as
// "already installed" by every later install/update; the service is then pointed at a truncated binary and custody's LND never starts.
// Safe behaviour: an lnd binary that the installer did not finish unpacking (from the sha256-checked archive) is not reported as installed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LND_FILES, installLnd } from '../src/lnd.js';

test('a truncated lnd left by an interrupted unpack is not taken as the installed pinned LND', async () => {
  const home = mkdtempSync(join(tmpdir(), 'wf20-lnd-'));
  const f = LND_FILES['linux-x64'];
  const sub = f.file.replace(/\.(tar\.gz|zip)$/, '');
  mkdirSync(join(home, 'lnd-bin', sub), { recursive: true });
  // what a tar -xzf stopped part way through leaves: the first bytes of the ELF binary, nothing else (no lncli)
  writeFileSync(join(home, 'lnd-bin', sub, 'lnd'), Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0]));
  let fetched = 0;
  const fetcher = async () => { fetched++; return { status: 404, arrayBuffer: async () => Buffer.alloc(0) }; };
  const r = await installLnd({ home, platform: 'linux', arch: 'x64', fetcher, sh: async () => ({ ok: false, err: 'not run' }) });
  assert.ok(!(r.ok && r.already), `a half-unpacked lnd (8 bytes, no lncli) was reported as the installed pinned LND: ${JSON.stringify(r)}; fetched ${fetched} times`);
});

test('a complete pinned LND (lnd runs and names the pinned version, lncli beside it) is still taken as installed, nothing fetched', async () => {
  const home = mkdtempSync(join(tmpdir(), 'wf20-lnd-'));
  const sub = LND_FILES['linux-x64'].file.replace(/\.(tar\.gz|zip)$/, '');
  mkdirSync(join(home, 'lnd-bin', sub), { recursive: true });
  writeFileSync(join(home, 'lnd-bin', sub, 'lnd'), 'x');
  writeFileSync(join(home, 'lnd-bin', sub, 'lncli'), 'x');
  let fetched = 0;
  const fetcher = async () => { fetched++; return { status: 404, arrayBuffer: async () => Buffer.alloc(0) }; };
  const sh = async (cmd, args) => ({ ok: true, out: args[0] === '--version' ? 'lnd version 0.21.8-beta commit=v0.21.8-beta\n' : '', err: '' });
  const r = await installLnd({ home, platform: 'linux', arch: 'x64', fetcher, sh });
  assert.equal(r.ok && r.already, true, JSON.stringify(r));
  assert.equal(fetched, 0);
  // an lnd that runs but is another version is not the pinned one
  const other = await installLnd({ home, platform: 'linux', arch: 'x64', fetcher, sh: async () => ({ ok: true, out: 'lnd version 0.21.4-beta', err: '' }) });
  assert.ok(!(other.ok && other.already));
});
