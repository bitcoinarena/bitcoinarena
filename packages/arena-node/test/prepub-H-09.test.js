// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE FAULT-INJECTION HOOKS ARE REGTEST ONLY (pre-release audit H-09, kanban #4856). A seat started with ARENA_TEST_DISSENT_ENTRY,
// ARENA_TEST_DISSENT_FILE or ARENA_TEST_LATE_POSTING_* on testnet4 (or with no network named) signed wrong results or posted late for the
// named entry. Now only a node started with ARENA_DONATION_NETWORK=regtest - every harness that arms them - reads them at all.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const E = 'aa'.repeat(32);
const probe = (env) => JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', `
  const m = await import(${JSON.stringify(new URL('../src/test-dissent.js', import.meta.url).href)});
  const a = new Uint8Array(32).fill(0xaa);
  console.log(JSON.stringify({ named: m.testDissentEntry, dissents: m.dissentsOn(a), first: m.dissentsFirstOn(a), fail: m.dissentsFailOn(a),
    blind: m.auditsBlindOn(a), late: m.postsLateOn(a) }));`], { env: { ...process.env, ARENA_DONATION_NETWORK: '', ARENA_TEST_DISSENT_ENTRY: '',
  ARENA_TEST_DISSENT_FILE: '', ARENA_TEST_DISSENT_FIRST: '', ARENA_TEST_LATE_POSTING_ENTRY: '', ARENA_TEST_LATE_POSTING_FILE: '', ...env } }).toString());

const OFF = { named: null, dissents: false, first: false, fail: false, blind: false, late: false };

test('armed by the environment on testnet4 or with no network named, every hook stays off', () => {
  for (const net of ['testnet4', '']) {
    const got = probe({ ARENA_DONATION_NETWORK: net, ARENA_TEST_DISSENT_ENTRY: E, ARENA_TEST_DISSENT_FIRST: '1', ARENA_TEST_LATE_POSTING_ENTRY: E });
    console.log('  FACTS (env, %s):', net || 'unset', JSON.stringify(got));
    assert.deepEqual(got, OFF);
  }
});

test('armed by files on testnet4, every hook stays off', () => {
  const dir = mkdtempSync(join(tmpdir(), 'h09-'));
  for (const word of ['fail', 'first', 'blind']) {
    const f = join(dir, `d-${word}.txt`), l = join(dir, 'late.txt');
    writeFileSync(f, `${E} ${word}\n`); writeFileSync(l, `${E}\n`);
    const got = probe({ ARENA_DONATION_NETWORK: 'testnet4', ARENA_TEST_DISSENT_FILE: f, ARENA_TEST_LATE_POSTING_FILE: l });
    console.log('  FACTS (file %s):', word, JSON.stringify(got));
    assert.deepEqual(got, OFF);
  }
});

test('on regtest the harnesses still arm them', () => {
  const dir = mkdtempSync(join(tmpdir(), 'h09-'));
  const f = join(dir, 'd.txt'), l = join(dir, 'late.txt');
  writeFileSync(f, `${E} fail\n`); writeFileSync(l, `${E}\n`);
  const byFile = probe({ ARENA_DONATION_NETWORK: 'regtest', ARENA_TEST_DISSENT_FILE: f, ARENA_TEST_LATE_POSTING_FILE: l });
  const byEnv = probe({ ARENA_DONATION_NETWORK: 'regtest', ARENA_TEST_DISSENT_ENTRY: E, ARENA_TEST_DISSENT_FIRST: '1' });
  console.log('  FACTS (regtest):', JSON.stringify({ byFile, byEnv }));
  assert.deepEqual(byFile, { named: null, dissents: true, first: false, fail: true, blind: false, late: true });
  assert.deepEqual(byEnv, { named: E, dissents: true, first: true, fail: false, blind: false, late: false });
});
