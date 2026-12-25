// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Each case of watch-fails*.test.js and close-fails*.test.js is a process of its own (watch-fails-child.js), of timer-fails*.test.js too (timer-fails-child.js): a test runner's handler would hold the
// rejection that ends a seat.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const run = (child, name) => new Promise((done) => {
  execFile(process.execPath, [fileURLToPath(new URL(child, import.meta.url)), name], { timeout: 100000, maxBuffer: 1 << 26 }, (e, out, err) => {
    const line = out.split('\n').find((l) => l.startsWith('RESULT '));
    const said = err.split('\n'), last = said.findLastIndex((l) => /Error/.test(l));
    done({ exit: e ? e.code ?? e.signal : 0, ...(line ? JSON.parse(line.slice(7)) : { died: said.slice(last, last + 3).join('\n') }) });   // the fault and where it was thrown
  });
});

/** `list(check)` names the cases, two at a time (three starved each other on two cores): `check(name, holds)` runs one and hands `holds` its exit code and what it measured. */
export const eachInItsProcess = (title, list, child = './watch-fails-child.js') => test(title, { concurrency: 2 }, async (t) => {
  const cases = [];
  list((name, holds) => cases.push(t.test(name, async () => holds(await run(child, name)))));
  await Promise.all(cases);
});

/** An honest round beside rounds that never close is paid within a turn of its own fault being over. */
export const paidBesideBroken = ({ ms, broken, ...got }) => {
  assert.deepEqual(got, { exit: 0, before: 0, paid: true });
  assert.ok(ms < 4000, `paid ${ms} ms after its fault was over: a turn is 1 s`);
  assert.ok(broken.every((n) => n >= 43 && n <= 110), `${broken} closes of the 43`);
};
