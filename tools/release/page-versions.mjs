// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A CHANGED FILE IS ASKED BY A NAME NO CACHE HOLDS (kanban #7438): after a page swap the browser, or a cache in front of a node, still hands
// out the file of the page before under its old address, and the guard of a browser that already has the new list calls that a changed file.
// So wherever the new page asks for a file whose bytes differ from the live page's, the name carries "?v=" and the first 16 of the finished
// file's sha256. Written here, by the page build, never by hand; the guard reads the path without the query, so it is unchanged.
//   usage: node tools/release/page-versions.mjs <assembled page folder> <the live page's PAGE-SHA256SUMS>
// Rewrites the folder, its PAGE-SHA256SUMS and the first line of SHA256SUMS; it is signed after this. Fails when the names go in a circle, when a
// changed file is still asked for without its version, or when an inline script's hash is in no policy.
// Documents (.html) keep their names: they are opened by address, and a browser holds one for 5 minutes at most.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/** The login site's own documents: no guard stands before them, and they name files to compare lists, not to load them. */
const LOGIN_DOCS = new Set(['verify.html', 'login.html']);
/** The guard and its registrar stay byte for byte: the login page checks them, the guard does not judge them. */
const KEPT = new Set(['verify-sw.js', 'verify-sw.html']);
const TEXT = /\.(js|mjs|html?|css|json|webmanifest|svg)$/i;
const DOC = /\.html?$/i;
const LINE = /^([0-9a-f]{64}) {2}(\d+) {2}(.+)$/;
const hexOf = (b) => createHash('sha256').update(b).digest('hex');
const b64Of = (b) => createHash('sha256').update(b).digest('base64');
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const inline = (text) => [...text.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].map((m) => m[1]).filter((s) => s.trim());

/** Does the text literal `name`, written in `file`, ask for the listed file `target`? */
const asks = (file, name, target) => {
  if (name.startsWith('/site/')) return name.slice(6) === target;
  if (name.startsWith('/')) return name.slice(1) === target;
  if (path.posix.join(path.posix.dirname(file), name) === target) return true;
  return name === target && !target.includes('/');   // a root file's bare name behind a base address: ARENA + 'arena-client.js'
};
/** Every quoted name in `text` that asks for `target`: { at, quote, name, version }. */
const literals = (file, text, target) => {
  const re = new RegExp(`(['"\`])((?:[A-Za-z0-9_.\\-]*/)*${esc(path.posix.basename(target))})(\\?v=[0-9a-f]{16})?\\1`, 'g');
  return [...text.matchAll(re)].filter((m) => asks(file, m[2], target)).map((m) => ({ at: m.index, quote: m[1], name: m[2], version: m[3] ? m[3].slice(3) : null, length: m[0].length }));
};

/**
 * @param {Map<string, Buffer>} files every listed file of the new page
 * @param {Map<string, string>} live  path -> sha256 of the live page's list
 * @returns {{ files: Map<string, Buffer>, swaps: [string, string][], versioned: Map<string, string>, asked: string[] }}
 */
export function versionNames(files, live) {
  const out = new Map(files), texts = [...files.keys()].filter((f) => TEXT.test(f) && !LOGIN_DOCS.has(f) && !KEPT.has(f));
  const read = (f) => out.get(f).toString('utf8');
  const targets = new Set([...files.keys()].filter((f) => !DOC.test(f) && !KEPT.has(f) && live.has(f) && live.get(f) !== hexOf(files.get(f))));
  const names = (f) => [...targets].filter((t) => literals(f, read(f), t).length);
  // a file that names a changed one changes too: its own askers must then ask past the caches as well
  for (let grew = true; grew;) {
    grew = false;
    for (const f of texts) if (!DOC.test(f) && !targets.has(f) && live.has(f) && names(f).length) { targets.add(f); grew = true; }
  }
  const order = [], state = new Map(), trail = [];
  const visit = (f) => {
    if (state.get(f) === 'done') return;
    if (state.get(f) === 'open') throw new Error(`page-versions: the names go in a circle: ${[...trail.slice(trail.indexOf(f)), f].join(' -> ')}`);
    state.set(f, 'open'); trail.push(f);
    if (texts.includes(f)) for (const t of names(f)) visit(t);
    trail.pop(); state.set(f, 'done'); order.push(f);
  };
  for (const t of [...targets].sort()) visit(t);

  const swaps = [], versioned = new Map(), asked = [];
  const rewrite = (f) => {
    const before = out.get(f);
    let text = before.toString('utf8');
    for (const t of targets) {
      if (t === f) continue;
      const found = literals(f, text, t);
      if (!found.length) continue;
      if (!versioned.has(t)) throw new Error(`page-versions: ${f} asks for ${t}, whose version is not settled yet`);
      for (const l of found.reverse()) text = text.slice(0, l.at) + `${l.quote}${l.name}?v=${versioned.get(t)}${l.quote}` + text.slice(l.at + l.length);
      asked.push(`${f} -> ${t}`);
    }
    for (const [o, n] of swaps) text = text.split(o).join(n);   // a pinned tag of a file rewritten before
    const after = Buffer.from(text, 'utf8');
    if (!after.equals(before)) {
      out.set(f, after);
      swaps.push([b64Of(before), b64Of(after)]);
      if (DOC.test(f)) { const had = inline(before.toString('utf8')), has = inline(text); had.forEach((s, i) => { if (s !== has[i]) swaps.push([b64Of(s), b64Of(has[i])]); }); }
    }
  };
  for (const f of order) { if (texts.includes(f)) rewrite(f); versioned.set(f, hexOf(out.get(f)).slice(0, 16)); }
  for (const f of texts) if (!targets.has(f) && !DOC.test(f)) rewrite(f);
  for (const f of texts) if (DOC.test(f)) rewrite(f);
  // policies and pinned tags of every document, whichever file it was that changed
  for (const f of texts) if (DOC.test(f)) { let text = read(f); for (const [o, n] of swaps) text = text.split(o).join(n); out.set(f, Buffer.from(text, 'utf8')); }

  // nothing asks for a changed file without its version
  for (const [t, v] of versioned) {
    if (hexOf(out.get(t)).slice(0, 16) !== v) throw new Error(`page-versions: ${t} changed after its version was written`);
    const bare = new RegExp(`(?:(?:src|href)\\s*=\\s*|url\\(\\s*)${esc(path.posix.basename(t))}(?![A-Za-z0-9_.\\-?])`);
    for (const f of texts) {
      const text = read(f);
      const wrong = literals(f, text, t).find((l) => l.version !== v);
      if (wrong || bare.test(text)) throw new Error(`page-versions: ${f} asks for ${t} without its version`);
    }
  }
  return { files: out, swaps, versioned, asked };
}

/** The folder rewritten, its lists with it. */
export function versionPage(dir, liveSums) {
  const at = (f) => path.join(dir, f);
  const lines = readFileSync(at('PAGE-SHA256SUMS'), 'utf8').split('\n');
  const listed = lines.map((l) => LINE.exec(l)).filter(Boolean).map((m) => m[3]);
  const live = new Map(readFileSync(liveSums, 'utf8').split('\n').map((l) => LINE.exec(l)).filter(Boolean).map((m) => [m[3], m[1]]));
  const files = new Map(listed.map((f) => [f, readFileSync(at(f))]));
  const made = versionNames(files, live);
  for (const [f, b] of made.files) if (!b.equals(files.get(f))) writeFileSync(at(f), b);
  const next = lines.map((l) => {
    const m = LINE.exec(l);
    if (m) { const b = made.files.get(m[3]); return `${hexOf(b)}  ${b.length}  ${m[3]}`; }
    let out = l; for (const [o, n] of made.swaps) out = out.split(o).join(n);
    return out;
  });
  const text = next.join('\n');
  writeFileSync(at('PAGE-SHA256SUMS'), text);
  const sums = readFileSync(at('SHA256SUMS'), 'utf8').split('\n');
  sums[0] = `${hexOf(Buffer.from(text, 'utf8'))}  PAGE-SHA256SUMS`;
  writeFileSync(at('SHA256SUMS'), sums.join('\n'));
  const policy = next.filter((l) => /^csp/.test(l)).join(' ');
  for (const [f, b] of made.files) if (DOC.test(f) && !LOGIN_DOCS.has(f)) {
    for (const s of inline(b.toString('utf8'))) if (!policy.includes(`sha256-${b64Of(s)}`) && !b.toString('utf8').includes(`sha256-${b64Of(s)}`)) throw new Error(`page-versions: an inline script of ${f} is in no policy`);
  }
  return made;
}

if (process.argv[1] && import.meta.url === new URL(`file://${path.resolve(process.argv[1])}`).href) {
  const [dir, liveSums] = process.argv.slice(2);
  if (!dir || !liveSums) { console.error('usage: node tools/release/page-versions.mjs <page folder> <the live PAGE-SHA256SUMS>'); process.exit(2); }
  const made = versionPage(dir, liveSums);
  for (const [f, v] of made.versioned) console.log(`version ${v}  ${f}`);
  for (const a of made.asked) console.log(`asked by ${a}`);
  console.log(`page-versions: ${made.versioned.size} changed files, ${made.asked.length} asking places`);
}
