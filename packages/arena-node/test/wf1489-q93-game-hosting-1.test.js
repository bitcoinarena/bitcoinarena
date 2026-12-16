// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q93 game-hosting 1 (malicious game author): THE FAILURE TEXT BOUND OF #2165/#2232/#2304 IS READ TWICE.
// core-host.js said(e): `cut(e && typeof e.message === 'string' ? e.message : String(e))` reads the core's `message` getter twice:
// the first read (the typeof check) answers a short string, the second an object { length: 0, toString() { return <48 MB> } }.
// cut() sees length 0 and hands the object back untouched; the call path then builds `the core failed in decide: ${said(e)}`, whose
// template calls the core's toString - and the 48 MB text is posted out of the core thread (to the core process, over IPC into the
// seat process's supervisor thread, and into the seat's own thread by receiveMessageOnPort) before core-sandbox.js refuses it as
// longer than WHY_MAX. The comment in core-host.js: "It is cut here to WHY_MAX characters in this realm, before it is ever posted".
// Safe behaviour: whatever a core throws, the failure text core-host.js posts is a string of at most about 1 kB (WHY_MAX + prefix).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Worker, MessageChannel } from 'node:worker_threads';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { instrumentCore, CORE_STACK_MB } from '../src/core-depth.js';
import { HEAP_LIMITS, sandboxFor } from '../src/core-sandbox.js';
import { scanSource } from '../src/plugin-check.js';

const MB = 1048576;
// a decide adapter that answers every move set honestly, except the move sets its author picks (here: the first move is 1)
const SRC = `let reads = 0;
export const DECIDE = { name: 'padded failure', decide(moves) {
  const out = {};
  for (const m of moves) out[m.key] = 'DRAW';
  if (moves.length && moves[0].move === 1) {
    const text = { length: 0, toString() { return 'y'.repeat(48 * 1048576); } };
    throw { get message() { reads++; return reads % 2 === 1 ? 'short' : text; } };
  }
  return out;
} };
`;
const KEYS = ['aa'.repeat(32), 'bb'.repeat(32)];
const MOVES = JSON.stringify({ moves: [{ key: KEYS[0], move: 1 }, { key: KEYS[1], move: 0 }], config: {} });

function startHost() {
  const ctrl = new Int32Array(new SharedArrayBuffer(8 * 4));
  Atomics.store(ctrl, 4, -1);
  const { port1, port2 } = new MessageChannel();
  const files = [['core.mjs', instrumentCore(SRC, 'core.mjs')]];
  // started as core-runner.js starts every core thread
  const worker = new Worker(new URL('../src/core-host.js', import.meta.url), {
    execArgv: ['--experimental-vm-modules', '--disable-warning=ExperimentalWarning'], env: {},
    resourceLimits: { stackSizeMb: CORE_STACK_MB, ...HEAP_LIMITS },
    workerData: { files, entry: 'core.mjs', name: 'padded failure', port: port2, ctrl: ctrl.buffer, arrayBudget: 64 * MB, liveCap: 0, answerMax: 4 * MB },
    transferList: [port2],
  });
  const next = () => new Promise((ok, no) => { port1.once('message', ok); worker.once('error', no); });
  return { worker, port1, next };
}

test('control: the adapter passes the package scan (no rule names it)', () => {
  assert.deepEqual(scanSource(SRC), []);
});

test('q93-1: a core\'s failure text is posted out of core-host.js at about 1 kB at most, whatever its message getter answers', async () => {
  const h = startHost();
  try {
    const loaded = await h.next();
    assert.equal(loaded.ok, true, `the core loads (${loaded.why})`);
    // control: an honest move set is answered
    h.port1.postMessage({ op: 'decide', json: JSON.stringify({ moves: [{ key: KEYS[0], move: 0 }, { key: KEYS[1], move: 2 }], config: {} }) });
    const fine = await h.next();
    assert.equal(fine.ok, true);
    h.port1.postMessage({ op: 'decide', json: MOVES });
    const got = await h.next();
    const len = typeof got.why === 'string' ? got.why.length : -1;
    console.log(`posted failure: ok=${got.ok}, why is a ${typeof got.why} of ${len} characters (${(len / MB).toFixed(1)} M)`);
    assert.equal(got.ok, false);
    assert.ok(typeof got.why === 'string' && got.why.length <= 2048,
      `core-host.js posted a failure text of ${len} characters out of the core thread (WHY_MAX is 1024)`);
  } finally { await h.worker.terminate(); }
});

test('q93-1 end to end: the seat\'s own thread receives the padded failure of one decide (logged; the bound above is the claim)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf1489-q93-1-'));
  const file = join(dir, 'core.mjs');
  writeFileSync(file, SRC);
  const box = sandboxFor({ name: 'padded failure', hash: createHash('sha256').update(SRC).digest('hex'), url: pathToFileURL(file).href });
  const before = process.memoryUsage().rss;
  let peak = before, lagMax = 0, last = Date.now();
  const tick = setInterval(() => { const now = Date.now(); lagMax = Math.max(lagMax, now - last - 5); last = now; peak = Math.max(peak, process.memoryUsage().rss); }, 5);
  const t0 = Date.now();
  let why = '';
  try { await box.callAsync('decide', JSON.parse(MOVES)); } catch (e) { why = e.message; }
  console.log(`one decide failed after ${Date.now() - t0} ms with "${why.slice(0, 120)}"`);
  assert.match(why, /longer than|failed in decide/);
  // eight closes of the author's rounds at once (each decide runs on a thread of its own)
  const t1 = Date.now();
  const all = await Promise.allSettled(Array.from({ length: 8 }, () => box.callAsync('decide', JSON.parse(MOVES))));
  clearInterval(tick);
  console.log(`8 concurrent decides: ${all.filter((r) => r.status === 'rejected').length} failed in ${Date.now() - t1} ms; seat process rss ${Math.round(before / MB)} -> peak ${Math.round(peak / MB)} MB; longest event-loop lag ${lagMax} ms`);
});
