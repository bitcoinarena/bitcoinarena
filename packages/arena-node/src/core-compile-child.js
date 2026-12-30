// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// The child core-compile-apart.js starts (kanban #3389, #7809): on stdin { files: [[rel, source], ...], budget, v40 }. A thread of its own
// prepares each file (core-depth.js instrumentCore); then this thread compiles the prepared text as a module in an empty context, code
// generation off, as core-host.js does, and never links or evaluates it. On stdout two lines: { prepared: [text, ...] } and COMPILED, or the
// core's own compile error (the core thread names it); or one line, { refused: why }. A heap overrun ends this process alone.
// The preparing has a thread so that it neither shares the heap the compile is measured against nor runs on a main thread's small stack: how
// deep a source may nest is then what a replay worker's stack holds.
import vm from 'node:vm';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { instrumentCore } from './core-depth.js';

const REFUSED_MAX = 4096;   // a refusal may name a part of the source, of any length

if (isMainThread) {
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (c) => { input += c; });
  process.stdin.on('end', () => {
    const worker = new Worker(new URL(import.meta.url), { workerData: JSON.parse(input) });
    input = '';
    worker.once('error', (e) => { process.stderr.write(`${String(e && e.message)}\n`); process.exitCode = 1; });
    worker.once('message', ({ files, answer }) => {
      process.stdout.write(answer);
      if (files) process.stdout.write(`\n${compiled(files)}\n`);
    });
  });
} else {
  const { files, budget, v40 } = workerData;
  const answer = (o) => Buffer.from(JSON.stringify(o));
  let prepared;
  try { prepared = files.map(([rel, text]) => [rel, instrumentCore(text, rel, budget, { v40 })]); } catch (e) { parentPort.postMessage({ answer: answer({ refused: String(e && e.message).slice(0, REFUSED_MAX) }) }); }
  if (prepared) parentPort.postMessage({ files: prepared, answer: answer({ prepared: prepared.map(([, text]) => text) }) });
}

function compiled(files) {
  const context = vm.createContext({}, { codeGeneration: { strings: false, wasm: false } });
  try {
    for (const [rel, text] of files) new vm.SourceTextModule(text, { context, identifier: `core:/${rel}` });
    return 'COMPILED';
  } catch (e) { return `COMPILE-ERROR ${JSON.stringify(String(e && e.message).slice(0, 200))}`; }
}
