// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7799: a browser check that was stopped from outside printed eleven reds, as if the page were broken. ci.yml's browser job runs when
// this file is among those the change can reach (tools/pr-tests.mjs browser): it names the check, and through it the page and the client.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CHECK = fileURLToPath(new URL('../tools/browser-check/check.mjs', import.meta.url));

test('stopped from outside, the check says so and ends with 124: neither green nor red, and no flow is called red', async () => {
  const at = mkdtempSync(join(tmpdir(), 'browser-check-')), browser = join(at, 'browser'), up = join(at, 'up'), result = join(at, 'result.json');
  writeFileSync(browser, `#!/bin/sh\n: > '${up}'\nexec sleep 60\n`, { mode: 0o755 });   // a browser that never gets ready: no flow can end by itself
  const run = spawn(process.execPath, [CHECK], { env: { ...process.env, CHROMIUM: browser, RESULT_FILE: result }, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    let said = '';
    for (const s of [run.stdout, run.stderr]) s.on('data', (d) => { said += d; });
    const ended = new Promise((r) => run.on('close', (code, signal) => r({ code, signal })));
    while (!existsSync(up)) { assert.equal(run.exitCode, null, said); await new Promise((r) => setTimeout(r, 20)); }
    run.kill('SIGTERM');
    assert.deepEqual(await ended, { code: 124, signal: null }, said);
    assert.match(said, /STOPPED by SIGTERM, no result/);
    assert.doesNotMatch(said, /RED|\d+ of \d+ green/);
    assert.equal(JSON.parse(readFileSync(result, 'utf8')).result, 'stopped');
  } finally { run.kill('SIGKILL'); rmSync(at, { recursive: true, force: true }); }
});
