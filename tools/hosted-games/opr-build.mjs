#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ORANGE PILL RUN'S HOSTED SCRIPT (kanban #3991 part 2, #3926 step 6): tools/hosted-games/opr.js, the one game script of Orange Pill Run's
// hosted client (client.mjs GAMES['orange-pill-run']) - packages/orange-pill-run/client/src/hosted-run.js and every module it imports (the
// simulation and its core, the renderer, the frame clock, the sound, the rules, and the protocol's batch, mark, tick and threshold modules),
// each in its own function scope with its imports bound to the exports of the modules before it: the module wrapper of the game's own
// client/build.mjs, here for both quote styles and for imports over several lines. No bundler and nothing from npm.
//
// THE FILE IS IN THE TREE AND HELD TO ITS SOURCES: the client's hash (the manifest's clients[]) covers its bytes, so it is built once and kept
// - packages/arena-node/test/hosted-opr-3991.test.js checks that building it again from the tree gives the same bytes.
//     node tools/hosted-games/opr-build.mjs            writes tools/hosted-games/opr.js
//     node tools/hosted-games/opr-build.mjs --check    exits 1 when opr.js is not what the tree builds
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname, resolve, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const OPR_ENTRY = 'packages/orange-pill-run/client/src/hosted-run.js';
export const OPR_SCRIPT = 'tools/hosted-games/opr.js';
const IMPORT = /^import\s*\{([^}]*)\}\s*from\s*(["'])([^"']+)\2;?[ \t]*$/gm;
// a re-export (`export { a } from './x.js'`): bound as an import, its names exported by the module as Node reads them
const REEXPORT = /^export\s*\{([^}]*)\}\s*from\s*(["'])([^"']+)\2;?[ \t]*$/gm;
// the modules that touch the page when they load (the screen's own): their export names read from the text, the others asked of Node
const DOM = /\/orange-pill-run\/client\/src\/(?!hosted-plan\.js)/;

/** The modules, dependencies first: [{ id, file }]. */
function orderOf(root) {
  const order = [], seen = new Set();
  const visit = (file) => {
    if (seen.has(file)) return; seen.add(file);
    const src = readFileSync(file, 'utf8');
    for (const m of [...src.matchAll(IMPORT), ...src.matchAll(REEXPORT)]) {
      if (!m[3].startsWith('.')) throw new Error(`${relative(root, file)} imports ${m[3]}: only relative imports are bundled`);
      visit(resolve(dirname(file), m[3]));
    }
    order.push(file);
  };
  visit(join(root, OPR_ENTRY));
  return order.map((file) => ({ file, id: relative(root, file).split(sep).join('/') }));
}

async function exportNames(file, src) {
  if (!DOM.test(file.split(sep).join('/'))) return Object.keys(await import(pathToFileURL(file).href));
  const names = [];
  for (const m of src.matchAll(/^export\s+(?:async\s+)?(?:function\*?|const|let|class)\s+([A-Za-z_$][\w$]*)/gm)) names.push(m[1]);
  for (const m of src.matchAll(/^export\s*\{([^}]*)\};?/gm)) for (const n of m[1].split(',')) { const t = n.trim(); if (t) names.push(t.split(/\s+as\s+/).pop()); }
  return names;
}

// WHOLE-LINE COMMENTS STAY IN THE SOURCE (kanban #5989, as tools/bundle.js of the client; nodes send the scripts uncompressed and a game is to open in 2 s): a line that
// is nothing but a comment is dropped - no line with code on it is touched, nothing is renamed or shortened
function withoutCommentLines(text) {
  const kept = [];
  let block = false;
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (block) { if (t.endsWith('*/')) { block = false; continue; } if (!t.includes('*/')) continue; throw new Error(`opr-build: code after a comment's end: ${t.slice(0, 80)}`); }
    if (t.startsWith('//')) continue;
    if (t.startsWith('/*')) {
      const end = t.indexOf('*/', 2);
      if (end < 0) { block = true; continue; }
      if (end === t.length - 2) continue;
    }
    kept.push(line);
  }
  if (block) throw new Error('opr-build: a comment without an end');
  return kept.join('\n').replace(/\n{3,}/g, '\n\n');
}

/** THE SCRIPT'S BYTES, from the tree alone (the same tree gives the same bytes). */
export async function oprScript(root = ROOT) {
  const mods = orderOf(root);
  let body = '';
  for (const { file, id } of mods) {
    let src = readFileSync(file, 'utf8');
    const names = await exportNames(file, src);
    const bound = new Set();   // the names this module's imports bind: a re-export of one of them binds nothing again
    const bind = (reexport) => (_, list, q, spec) => {
      const dep = relative(root, resolve(dirname(file), spec)).split(sep).join('/');
      const pairs = list.split(',').map((s) => s.trim()).filter(Boolean).map((s) => s.split(/\s+as\s+/));
      const binds = pairs.filter(([a, b]) => !(reexport && bound.has(b || a))).map(([a, b]) => { bound.add(b || a); return b ? `${a}: ${b}` : a; });
      return binds.length ? `const { ${binds.join(', ')} } = __m[${JSON.stringify(dep)}];` : `/* re-exported: ${pairs.map((p) => p.join(' as ')).join(', ')} */`;
    };
    if (DOM.test(file.split(sep).join('/')) && REEXPORT.test(src)) throw new Error(`${id}: a re-export in a module whose names are read from its text`);
    REEXPORT.lastIndex = 0;
    src = src.replace(IMPORT, bind(false)).replace(REEXPORT, bind(true));
    if (/^\s*import[\s{*]/m.test(src)) throw new Error(`${id}: an import form this wrapper does not take`);
    if (/^export\s*\{[^}]*\}\s*from/m.test(src) || /^export\s+(\*|default)/m.test(src)) throw new Error(`${id}: an export form this wrapper does not take`);
    src = src.replace(/^export\s*\{[^}]*\};?[ \t]*$/gm, '').replace(/^export\s+(?=(?:async\s+)?(?:function|const|let|class)\b)/gm, '');
    if (/^\s*export\s/m.test(src)) throw new Error(`${id}: an export form this wrapper does not take`);
    body += `__m[${JSON.stringify(id)}] = (() => {\n${src}\nreturn { ${names.join(', ')} };\n})();\n`;
  }
  const list = mods.map(({ file, id }) => `//   ${createHash('sha256').update(readFileSync(file)).digest('hex').slice(0, 16)} ${id}`).join('\n');
  return Buffer.from(`// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Orange Pill Run, the hosted client's game script (kanban #3991). BUILT BY tools/hosted-games/opr-build.mjs - do not edit; build it again.
// Its modules (sha-256 of each source, first 16 hex):
${list}
(() => {
"use strict";
const __m = Object.create(null);
${withoutCommentLines(body)}})();
`, 'utf8');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const bytes = await oprScript();
  const file = join(ROOT, OPR_SCRIPT);
  if (process.argv.includes('--check')) {
    let held = null; try { held = readFileSync(file); } catch { held = null; }
    const same = !!held && held.equals(bytes);
    console.log(JSON.stringify({ file: OPR_SCRIPT, same, built: createHash('sha256').update(bytes).digest('hex') }));
    process.exit(same ? 0 : 1);
  }
  writeFileSync(file, bytes);
  console.log(JSON.stringify({ wrote: OPR_SCRIPT, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }));
}
