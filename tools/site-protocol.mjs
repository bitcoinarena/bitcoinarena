#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE WEBSITE'S PROTOCOL IS THE PROTOCOL (kanban #5030, review 1214 09_pages-website finding 4): the homepage's bond check (home.js,
// chain-nodes.js, games-check.js) ran a hand copy of 14 protocol modules last changed 2026-11-02 (constants.js 617 lines against 1,361) and
// a stale arena-curve.js. This writes src/website/www/js/protocol/ as byte copies of the arena-protocol/src modules the site imports and
// every module they import, and www/js/arena-curve.js as the client's built packages/arena-client/dist/arena-curve.js;
// arena-web/test/site-protocol-5030 fails when they differ.
//
//     node tools/site-protocol.mjs [--check]      --check: exit 1 naming each file that is not the copy
import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'packages/arena-protocol/src');
const OUT = join(ROOT, 'src/website/www/js/protocol');
const CURVE = ['packages/arena-client/dist/arena-curve.js', 'src/website/www/js/arena-curve.js'];

/** { file name: bytes } - every module the site's own scripts import from js/protocol/, and what those import. */
export function siteProtocol() {
  const site = join(ROOT, 'src/website');
  const roots = new Set();
  const scan = (dir) => { for (const n of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, n.name);
    if (n.isDirectory()) { if (n.name !== 'protocol' && n.name !== 'node_modules') scan(p); continue; }
    if (!/\.m?js$/.test(n.name)) continue;
    for (const m of readFileSync(p, 'utf8').matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*)['"](?:[^'"]*\/)?protocol\/([a-z0-9-]+\.js)['"]/g)) roots.add(m[1]);
  } };
  scan(site);
  const out = {}; const todo = [...roots];
  while (todo.length) {
    const f = todo.pop(); if (out[f]) continue;
    const bytes = readFileSync(join(SRC, f));
    out[f] = bytes;
    for (const m of bytes.toString('utf8').matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*)['"]\.\/([a-z0-9-]+\.js)['"]/g)) todo.push(m[1]);
  }
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const want = siteProtocol();
  const check = process.argv.includes('--check');
  const wrong = [];
  for (const [f, bytes] of Object.entries(want)) {
    const p = join(OUT, f);
    if (existsSync(p) && readFileSync(p).equals(bytes)) continue;
    if (check) wrong.push(`js/protocol/${f}`); else writeFileSync(p, bytes);
  }
  const curve = readFileSync(join(ROOT, CURVE[0]));
  if (!readFileSync(join(ROOT, CURVE[1])).equals(curve)) { if (check) wrong.push('js/arena-curve.js'); else writeFileSync(join(ROOT, CURVE[1]), curve); }
  const extra = readdirSync(OUT).filter((f) => !want[f]);
  if (check) { if (wrong.length || extra.length) { console.error(`not the copy: ${wrong.join(', ') || '-'}; not imported: ${extra.join(', ') || '-'}`); process.exit(1); } console.log(`${Object.keys(want).length} protocol modules and arena-curve.js are the copies`); }
  else console.log(`wrote ${Object.keys(want).length} protocol modules and arena-curve.js${extra.length ? `; not imported (left, move them out by hand): ${extra.join(', ')}` : ''}`);
}
