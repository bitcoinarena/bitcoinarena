// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// strip-names.mjs <in.wasm> <out.wasm>: the same file without its name and producers sections (kanban #6019: 5.4 MB plain, 0.33 MB packed). Every other byte is copied as it is. Not a second
// wasm-bindgen run with its --remove flags: two runs over one input order the functions differently, and the file kept with the names would not fit the page's crash addresses.
import { readFileSync, writeFileSync } from 'node:fs';
const [from, to] = process.argv.slice(2), b = readFileSync(from), keep = [b.subarray(0, 8)]; let o = 8, code = 0, first = 0;
const leb = () => { let r = 0, s = 0, x; do { x = b[o++]; r += (x & 127) * 2 ** s; s += 7; } while (x & 128); return r; };
while (o < b.length) {
  const at = o, id = b[o++], n = leb(), body = o; let name = ''; if (id === 0) { const l = leb(); name = b.subarray(o, o + l).toString(); } o = body + n;
  if (id === 10) code = at; if (name === 'name' || name === 'producers') first ||= at; else keep.push(b.subarray(at, o));
}
if (!code || !first || first < code || o !== b.length) throw new Error('not a wasm whose names lie behind its code: a crash address would move');
const out = Buffer.concat(keep); if (!WebAssembly.validate(out)) throw new Error('not a wasm any more'); writeFileSync(to, out); console.log(`${b.length} -> ${out.length} bytes`);
