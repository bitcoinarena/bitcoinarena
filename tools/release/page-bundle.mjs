#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE RELEASE'S FRONTEND BUNDLE, BUILT BY ONE COMMAND FROM ITS SOURCE TAG (kanban #3996, #3930 step 4, spec §24C.2, §24C.4, §24C.5):
//
//     node tools/release/page-bundle.mjs <out> --version <release version> [--ref <tag or commit>] [--cache <dir>]
//          [--publisher <id> --seq <n> --place <https address> [--place ...]]
//
// It takes the tracked files of the commit (git archive: nothing of a working tree), the apps at the commits apps.lock.json pins (each file
// checked against apps.files.json, as a node fetches them), Next Block's WebGL client as src/arena-ui/apps/nextblock.webgl-pin.json pins it
// (each file checked against its SHA-256), checks that the page's arena-client.js, blwp-core.js and arena-curve.js are the build of the
// commit's source, and assembles the page with tools/build-arena-page.mjs (the UI number is the release version). It writes:
//
//   <out>/app/                the bundle: every file PAGE-SHA256SUMS lists, at its path - the directory a node serves at /app/<bundle id>/,
//                             the main place serves at its fixed address and IPFS holds under the pointer's cid
//   <out>/PAGE-SHA256SUMS     "arena-page-hashes/1", "csp <header>", "<sha256>  <size>  <path>" per file sorted by path (also in app/)
//   <out>/PAGE-POINTER        with --publisher: "arena-page-pointer/1", publisher, version, seq, place..., cid, bundle (also in app/)
//   <out>/SHA256SUMS          its lines for PAGE-SHA256SUMS and PAGE-POINTER set (the others kept): so the publisher's threshold
//                             signatures of SHA256SUMS cover the list and the pointer, no new signature and no new key
//
// The same commit gives the same bytes on any machine: no time, host, user or path enters a file. No operator bytes are in a listed file
// (a node's own data is its unlisted /app-config.json). The csp line is the policy the bundle is served with, its inline code named by hash.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync, statSync, symlinkSync, realpathSync, rmSync } from 'node:fs';
import { join, dirname, relative, resolve } from 'node:path';
import { tmpdir, homedir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { pageHashesText, pagePointerText, parsePageHashes, PAGE_HASHES_FILE, PAGE_POINTER_FILE } from '../../packages/arena-node/src/app-bundle.js';
import { directoryCid } from './unixfs-cid.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const sha = (b) => createHash('sha256').update(b).digest('hex');
const b64sha = (s) => `'sha256-${createHash('sha256').update(Buffer.from(s, 'utf8')).digest('base64')}'`;
const walk = (dir) => readdirSync(dir).sort().flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? walk(p) : [p]; });
// what the page is assembled from, of the commit
const ARCHIVED = ['LICENSE', 'apps.lock.json', 'apps.files.json', 'src/arena-ui', 'tools/build-arena-page.mjs', 'packages/arena-client/src',
  'packages/arena-client/tools', 'packages/arena-client/dist', 'packages/arena-client/package.json', 'packages/arena-protocol/src', 'packages/arena-node/src'];

// THE POLICY (spec §24C.2 line 2): nothing but the bundle's own files and its inline code by hash; the network open (https/wss: the
// nodes, relays and gateways a player reaches are not known when the bundle is built); never a form, a base, or being framed.
// 'unsafe-eval': index.html runs the game core it checked by hash through new Function; blob: the WebGL loader runs the pinned client
// files it fetched and checked by hash from blob URLs (both measured in Chrome on the MacBook, kanban #3996; a question on the card).
const POLICY = (scripts, styles) => [
  `default-src 'none'`,
  `script-src 'self' blob: 'wasm-unsafe-eval' 'unsafe-eval' 'unsafe-hashes' ${scripts.join(' ')}`.trim(),
  `style-src 'self' 'unsafe-hashes' ${styles.join(' ')}`.trim(),
  `img-src 'self' data: blob: https:`, `font-src 'self' data:`, `media-src 'self' data: blob:`, `connect-src 'self' https: wss: data: blob:`,
  `worker-src 'self' blob:`, `manifest-src 'self'`, `frame-src 'self' https:`, `form-action 'none'`, `base-uri 'none'`, `frame-ancestors 'none'`,
].join('; ');

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };
const unescapeAttr = (s) => s.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (m, e) => (e[0] === '#'
  ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : (ENT[e.toLowerCase()] ?? m)));
const JS_TYPES = new Set(['', 'text/javascript', 'module', 'application/javascript']);
// one pass, first match at each place wins: a comment outside a script, a script (raw text: a "<!--" in it is code), a style, a tag
const HTML_TOKEN = /<!--[\s\S]*?-->|<script\b([^>]*)>([\s\S]*?)<\/script\s*>|<style\b[^>]*>([\s\S]*?)<\/style\s*>|<[a-z][^>]*>/gi;
const ATTR = /\s(on[a-z]+|style)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;

/**
 * The inline code of the bundle's HTML files, as CSP hash sources: every <script> without src whose type runs, every event handler
 * attribute (on...="..."), every <style> block and every style="..." attribute. Answers { scripts, styles }, each sorted, each once.
 * `jsFiles`: the bundle's scripts, whose HTML string literals put style="..." attributes into the page (a literal value only).
 */
export function inlineHashes(htmlFiles, jsFiles = []) {
  const scripts = new Set(), styles = new Set();
  for (const html of htmlFiles) {
    for (const m of String(html).replace(/\r\n?/g, '\n').matchAll(HTML_TOKEN)) {
      if (m[0].startsWith('<!--')) continue;
      if (m[2] !== undefined) {
        const type = ((/\btype\s*=\s*["']?([^"'\s>]+)/i.exec(m[1]) || [])[1] || '').toLowerCase();
        if (!/\bsrc\s*=/i.test(m[1]) && JS_TYPES.has(type)) scripts.add(b64sha(m[2]));
        continue;
      }
      if (m[3] !== undefined) { styles.add(b64sha(m[3])); continue; }
      for (const a of m[0].matchAll(ATTR)) (a[1].toLowerCase() === 'style' ? styles : scripts).add(b64sha(unescapeAttr(a[2] ?? a[3])));
    }
  }
  for (const js of jsFiles) for (const a of String(js).matchAll(/\sstyle="([^"'\\+<>{}$]*)"/g)) styles.add(b64sha(unescapeAttr(a[1])));
  return { scripts: [...scripts].sort(), styles: [...styles].sort() };
}

/** The csp line of a bundle given as { path: bytes }. */
export function bundleCsp(files) {
  const of = (re) => Object.entries(files).filter(([p]) => re.test(p)).map(([, b]) => Buffer.from(b).toString('utf8'));
  const h = inlineHashes(of(/\.html?$/i), of(/\.m?js$/i));
  return POLICY(h.scripts, h.styles);
}

/** SHA256SUMS with the lines of `named` ({ file name: bytes }) set: an old line of the same name replaced, the others kept in order. */
export function sumsWith(sums, named) {
  const keep = String(sums || '').split('\n').filter((l) => l && !Object.keys(named).some((n) => new RegExp(`^[0-9a-f]{64} [ *]${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`).test(l)));
  return keep.concat(Object.entries(named).map(([n, b]) => `${sha(b)}  ${n}`)).join('\n') + '\n';
}

/** Every file of the page directory `dir` as { path: bytes }, paths with "/" (a PAGE-SHA256SUMS/PAGE-POINTER there is not the page's). */
export function readBundle(dir) {
  const out = {};
  for (const p of walk(dir)) { const rel = relative(dir, p).split(/[\\/]/).join('/'); if (rel !== PAGE_HASHES_FILE && rel !== PAGE_POINTER_FILE) out[rel] = readFileSync(p); }
  return out;
}

/** The pinned WebGL client into `cache`/<release>/: each file present with its SHA-256, the others downloaded from the app's release. */
async function clientOf(pin, cache) {
  const dir = join(cache, 'webgl', pin.release);
  for (const [rel, f] of Object.entries(pin.files)) {
    const at = join(dir, rel);
    if (existsSync(at) && sha(readFileSync(at)) === f.sha256) continue;
    // an asset's name is its path with "/" as "__" (tools/pin-app-webgl.mjs)
    const url = `https://github.com/${pin.repo}/releases/download/${encodeURIComponent(pin.release)}/${encodeURIComponent(rel.split('/').join('__'))}`;
    let b = null, why = '';
    for (let i = 0; i < 3 && !b; i++) {
      try { const r = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(300000) }); if (r.status !== 200) { why = `answered ${r.status}`; continue; } b = Buffer.from(await r.arrayBuffer()); }
      catch (e) { why = e.message; }
    }
    if (!b) throw new Error(`${rel} of ${pin.release}: ${url} ${why}`);
    if (sha(b) !== f.sha256) throw new Error(`${rel} of ${pin.release} downloaded with SHA-256 ${sha(b).slice(0, 16)}..., not the pinned ${f.sha256.slice(0, 16)}...: refused`);
    mkdirSync(dirname(at), { recursive: true });
    writeFileSync(at, b);
  }
  return dir;
}

/** Each page script that is a build of the source, rebuilt from the stage and compared: [{ name, ok, why }]; the curve needs esbuild. */
function freshness(stage) {
  const out = [];
  const tmp = mkdtempSync(join(tmpdir(), 'page-fresh-'));
  const builds = [
    ['arena-client.js', 'packages/arena-client/tools/bundle.js', null],
    ['arena-curve.js', 'packages/arena-client/tools/bundle-curve.js', 'packages/arena-client/node_modules/esbuild/bin/esbuild'],
    ['blwp-core.js', 'packages/nextblock/tools/bundle.js', null],
  ];
  try {
    for (const [name, tool, needs] of builds) {
      if (!existsSync(join(stage, tool))) { out.push({ name, ok: false, why: `${tool} is not in the source` }); continue; }
      if (needs && !existsSync(join(stage, needs))) { out.push({ name, ok: null, why: `not rebuilt: ${needs} is not installed (npm ci in packages/arena-client)` }); continue; }
      const r = spawnSync(process.execPath, [join(stage, tool)], { env: { ...process.env, ARENA_BUNDLE_OUT: tmp }, encoding: 'utf8' });
      if (r.status !== 0 || !existsSync(join(tmp, name))) { out.push({ name, ok: false, why: `${tool} failed: ${(r.stderr || r.stdout || '').trim().slice(-300)}` }); continue; }
      const same = Buffer.compare(readFileSync(join(tmp, name)), readFileSync(join(stage, 'src/arena-ui', name))) === 0;
      out.push({ name, ok: same, why: same ? 'the build of the source' : `src/arena-ui/${name} is not the build of the commit's source` });
    }
  } finally { rmSync(tmp, { recursive: true, force: true }); }
  return out;
}

export async function buildBundle({ out, version, ref = 'HEAD', cache = join(homedir(), '.cache', 'arena-page-bundle'), publisher = null, seq = null, places = [], log = console.log }) {
  if (!/^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$/.test(String(version || ''))) throw new Error('--version <release version> is needed');
  if (publisher !== null && (!/^[0-9a-f]{64}$/.test(publisher) || !Number.isSafeInteger(seq) || seq < 0 || !places.length)) throw new Error('a pointer needs --publisher <64 hex>, --seq <n> and at least one --place <https address>');
  const app = join(out, 'app');
  if (existsSync(app)) throw new Error(`${app} exists: a bundle is built once, into a fresh directory`);
  const commit = execFileSync('git', ['-C', ROOT, 'rev-parse', '--verify', `${ref}^{commit}`], { encoding: 'utf8' }).trim();
  // its real path: a tool run from it checks process.argv[1] against its own URL, and macOS's tmpdir is a link (/var -> /private/var)
  const stage = realpathSync(mkdtempSync(join(tmpdir(), 'page-bundle-')));
  try {
    // 1. the commit's tracked files
    const tar = execFileSync('git', ['-C', ROOT, 'archive', commit, ...ARCHIVED], { maxBuffer: 1 << 30 });
    execFileSync('tar', ['-x', '-C', stage], { input: tar, maxBuffer: 1 << 30 });
    // the curve's esbuild: this checkout's install, if it has one (the stage has no node_modules)
    const mods = join(ROOT, 'packages/arena-client/node_modules');
    if (existsSync(join(mods, 'esbuild/bin/esbuild')) && !existsSync(join(stage, 'packages/arena-client/node_modules'))) symlinkSync(mods, join(stage, 'packages/arena-client/node_modules'));
    // 2. the apps at their pinned commits, every file checked (as a node takes them)
    const { ensureApps } = await import(pathToFileURL(join(stage, 'packages/arena-node/src/app-fetch.js')).href);
    const apps = await ensureApps({ release: stage, home: cache, log });
    if (!apps.ok) throw new Error(`the apps could not be fetched: ${apps.why}`);
    // 3. the scripts that decide money are the build of this source
    const fresh = freshness(stage);
    for (const f of fresh) log(`  ${f.name}: ${f.ok === null ? 'NOT CHECKED' : f.ok ? 'ok' : 'STALE'} - ${f.why}`);
    if (fresh.some((f) => f.ok === false)) throw new Error(`the page is not the build of ${commit.slice(0, 12)}: ${fresh.filter((f) => f.ok === false).map((f) => f.why).join('; ')}`);
    // 4. the pinned client, then the page as build-arena-page assembles it
    const pin = JSON.parse(readFileSync(join(stage, 'src/arena-ui/apps/nextblock.webgl-pin.json'), 'utf8'));
    const client = await clientOf(pin, cache);
    const page = join(stage, '.page');
    const r = spawnSync(process.execPath, [join(stage, 'tools/build-arena-page.mjs'), page, '--ui', version, '--client', client], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`build-arena-page failed: ${(r.stderr || r.stdout || '').trim().slice(-600)}`);
    log(`  ${r.stdout.trim()}`);
    // 5. the list, its csp, the directory's CID, the pointer
    const files = readBundle(page);
    const csp = bundleCsp(files);
    const list = pageHashesText({ csp, files });
    const bundle = sha(list);
    const { cid } = directoryCid(files);
    const pointer = publisher !== null ? pagePointerText({ publisher, version, seq, places, cid, bundle }) : null;
    mkdirSync(app, { recursive: true });
    for (const [p, b] of Object.entries(files)) { mkdirSync(dirname(join(app, ...p.split('/'))), { recursive: true }); writeFileSync(join(app, ...p.split('/')), b); }
    writeFileSync(join(app, PAGE_HASHES_FILE), list); writeFileSync(join(out, PAGE_HASHES_FILE), list);
    const named = { [PAGE_HASHES_FILE]: list };
    if (pointer) { writeFileSync(join(app, PAGE_POINTER_FILE), pointer); writeFileSync(join(out, PAGE_POINTER_FILE), pointer); named[PAGE_POINTER_FILE] = pointer; }
    const sumsAt = join(out, 'SHA256SUMS');
    writeFileSync(sumsAt, sumsWith(existsSync(sumsAt) ? readFileSync(sumsAt, 'utf8') : '', named));
    const bytes = Object.values(files).reduce((s, b) => s + b.length, 0);
    parsePageHashes(list);
    return { commit, version, bundle, cid, files: Object.keys(files).length, bytes, pointer: pointer ? sha(pointer) : null, fresh };
  } finally { rmSync(stage, { recursive: true, force: true }); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const opt = (k) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : null; };
  const all = (k) => args.flatMap((a, i) => (a === `--${k}` ? [args[i + 1]] : []));
  const out = args[0];
  if (!out || out.startsWith('--') || !opt('version')) {
    console.error('usage: page-bundle.mjs <out> --version <release version> [--ref <tag>] [--cache <dir>] [--publisher <id> --seq <n> --place <https address>...]');
    process.exit(2);
  }
  try {
    const r = await buildBundle({ out: resolve(out), version: opt('version'), ref: opt('ref') || 'HEAD', cache: opt('cache') ? resolve(opt('cache')) : undefined,
      publisher: opt('publisher'), seq: opt('seq') === null ? null : Number(opt('seq')), places: all('place') });
    console.log(`bundle ${r.bundle} (${r.files} files, ${r.bytes} bytes) of ${r.commit.slice(0, 12)}, version ${r.version}; cid ${r.cid}${r.pointer ? `; PAGE-POINTER ${r.pointer}` : ''}`);
  } catch (e) { console.error(`page-bundle: ${e.message}`); process.exit(1); }
}
