#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THREE.JS FOR ROCK PAPER SCISSORS' HOSTED CLIENT (kanban #5122): lib/three-0.160.0.js is three.js r160's own minified build
// (three@0.160.0 build/three.module.min.js, sha-256 3e690ac7... - the build the in-page client v14 pinned) made a classic script: its one
// `export{local as Name, ...}` becomes `window.THREE = Object.freeze({ Name: local, ... })`, and the whole is wrapped in a function so none of
// its names reaches the page's global scope. The play policy loads scripts only by <script src="/asset/<sha256>"> (hosted-client.js), and
// the client's other scripts are classic ones, so the module is not imported. Nothing else of the bytes changes; the output is pinned by hash
// in client.mjs (LIBS_RPS). Rebuild (the same bytes again):
//     npm pack three@0.160.0 && tar xzf three-0.160.0.tgz
//     node tools/hosted-games/three-classic.mjs package/build/three.module.min.js tools/hosted-games/lib/three-0.160.0.js
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const THREE_MODULE_SHA256 = '3e690ac7d180b0aadf0891bea39eec643e29e2d3e75c99b18689518665f69ba6';
const sha = (b) => createHash('sha256').update(b).digest('hex');

/** The classic script for the module's bytes (refused unless they are the pinned r160 build). */
export function classicOf(moduleBytes) {
  if (sha(moduleBytes) !== THREE_MODULE_SHA256) throw new Error('not three@0.160.0 build/three.module.min.js');
  const src = Buffer.from(moduleBytes).toString('utf8');
  const m = /export\{([^}]*)\};?\s*$/.exec(src);
  if (!m || src.indexOf('export{') !== m.index || /\bimport\b\s*[{*"']/.test(src.slice(0, m.index).replace(/\/\*[\s\S]*?\*\//, ''))) {
    throw new Error('three.js: expected one trailing export list and no import');
  }
  const pairs = m[1].split(',').map((x) => x.trim()).filter(Boolean).map((x) => {
    const p = /^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/.exec(x);
    if (!p) throw new Error(`three.js: unread export ${x}`);
    return `${p[2] || p[1]}:${p[1]}`;
  });
  return Buffer.from(`/* three.js r160 (MIT, Copyright 2010-2023 Three.js Authors), build/three.module.min.js ${THREE_MODULE_SHA256.slice(0, 16)} made a classic script for the hosted client (kanban #5122) */\n`
    + `(function(){'use strict';\n${src.slice(0, m.index)}\nwindow.THREE=Object.freeze({${pairs.join(',')}});\n})();\n`, 'utf8');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [inp, out] = process.argv.slice(2);
  if (!inp || !out) { console.error('usage: three-classic.mjs <three.module.min.js> <out.js>'); process.exit(2); }
  const b = classicOf(readFileSync(inp));
  writeFileSync(out, b);
  console.log(JSON.stringify({ out, bytes: b.length, sha256: sha(b) }));
}
