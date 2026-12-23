// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Each case of watch-fails.test.js and close-fails.test.js is a process of its own (watch-fails-child.js): a test runner's handler would hold the
// rejection that ends a seat.
import { test } from 'node:test';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const CHILD = fileURLToPath(new URL('./watch-fails-child.js', import.meta.url));
const run = (name) => new Promise((done) => {
  execFile(process.execPath, [CHILD, name], { timeout: 100000, maxBuffer: 1 << 26 }, (e, out, err) => {
    const line = out.split('\n').find((l) => l.startsWith('RESULT '));
    done({ exit: e ? e.code ?? e.signal : 0, ...(line ? JSON.parse(line.slice(7)) : { died: err.split('\n').filter((l) => /Error/.test(l)).slice(-1)[0] }) });
  });
});

/** `list(check)` names the cases, three at a time: `check(name, holds)` runs one and hands `holds` its exit code and what it measured. */
export const eachInItsProcess = (title, list) => test(title, { concurrency: 3 }, async (t) => {
  const cases = [];
  list((name, holds) => cases.push(t.test(name, async () => holds(await run(name)))));
  await Promise.all(cases);
});
