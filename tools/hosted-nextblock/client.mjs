#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// NEXT BLOCK AS A HOSTED CLIENT (kanban #3980, #3925 step 6, spec §25B.3, §25B.8): the one HTML file a node serves at GET /play/<round_id> for
// a Next Block round of protocol 40 or later, and the assets it loads by hash at GET /asset/<sha256> - the package v2 of #3975.
//
// THE CLIENT IS THE PINNED WEBGL BUILD, NOT A NEW ONE: the Unity build Next Block publishes (its release, pinned by tools/pin-app-webgl.mjs in
// src/arena-ui/apps/nextblock.webgl-pin.json) is not rebuilt. Its files become assets byte for byte - the loader, the wasm and the data as
// released (brotli .unityweb, unpacked by Unity's own loader), the framework unpacked (it runs from a script tag: the play policy allows no
// blob: script), the streamed catalogs and bundles - and beside them what the login page used to give the build in-page: the page bundle
// (arena-client.js: the session's client, the round's checks), the curve (arena-curve.js), the round's core (core-<hash>.js of the newest placed version, ruling #4409; the core
// Next Block's 2.0 version names), the committee's price (prices.js, kanban #4009) and the shell (shell.js) that reads the handoff and hands the
// bridge the round.
//
// THE HTML NAMES EVERY ASSET BY HASH ("/asset/<64 hex>", the reference #3975 reads) and nothing else: script tags with their integrity, the
// build's paths in one JSON block the shell routes Unity's fetches by. So the file is derived from this tree and the pin alone - its hash
// (the manifest's clients[], tools/manifest-v40.mjs) is known without the 35 MB build; the package needs the build's files beside it.
//
//     node tools/hosted-nextblock/client.mjs <webgl dir> <out dir>
//   <webgl dir>: the pinned release's files at their paths (Build/, ServerData/, StreamingAssets/, StreamingAssets-astc/), each held to the pin.
//   <out dir>: client.html, assets/<sha256>.<type>, hosted.json { client, assets: [{ hash, type, size, file }] } - a registration's
//   clientUrls and assets (packages/arena-node/src/plugins.js) read from it with registrationOf(<out dir>).
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from 'node:fs';
import { decodeManifest } from '../../packages/arena-protocol/src/manifest.js';
import { toHex as toHexP, fromHex as fromHexP } from '../../packages/arena-protocol/src/hash.js';
import { createHash } from 'node:crypto';
import { brotliDecompressSync } from 'node:zlib';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const sha = (b) => createHash('sha256').update(b).digest('hex');
const b64 = (hex) => Buffer.from(hex, 'hex').toString('base64');
export const PIN_FILE = 'src/arena-ui/apps/nextblock.webgl-pin.json';
/**
 * THE ROUND'S CORE THIS CLIENT PLAYS IS NOT HAND-PICKED (RULED #4409, comments 12823 + 12828): it is the core of the newest Next Block version
 * the app ships - the version 1.9 players play, the one Next Block's 2.0 version builds on (tools/manifest-v40.mjs parentOf) - and its browser
 * bundle src/arena-ui/core-<first 8>.js. Today v9 (core 7d197042, as v8's). A newer placed version moves it the same way; manifest-v40
 * refuses to build a body whose parent's core is not this one.
 */
async function newestPlacedCore(root = ROOT) {
  const dir = join(root, 'packages/nextblock/plugin');
  if (!existsSync(dir)) throw new Error('Next Block is not placed in this tree: run tools/fetch-apps.mjs');
  const byId = new Map();
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.js'))) {
    let mod; try { mod = await import(pathToFileURL(join(dir, f)).href); } catch { continue; }
    for (const [k, v] of Object.entries(mod)) if (/MANIFEST.*_HEX$/.test(k) && typeof v === 'string') {
      const m = decodeManifest(fromHexP(v));
      if (m.gameName === 'nextblock') byId.set(v, m);
    }
  }
  const ms = [...byId.values()].sort((a, b) => b.version - a.version);
  if (!ms.length) throw new Error('no Next Block manifest is placed: run tools/fetch-apps.mjs');
  const cores = [...ms[0].cores].map((c) => (Array.isArray(c) ? c[1] : c));
  if (cores.length !== 1) throw new Error(`Next Block version ${ms[0].version} names ${cores.length} cores: the hosted client carries one`);
  return toHexP(cores[0].hash);
}
export const CORE_HASH = await newestPlacedCore();
const TREE = Object.freeze({ client: 'src/arena-ui/arena-client.js', curve: 'src/arena-ui/arena-curve.js', core: `src/arena-ui/core-${CORE_HASH.slice(0, 8)}.js`,
  prices: 'tools/hosted-nextblock/prices.js', shell: 'tools/hosted-nextblock/shell.js' });
const TYPE_OF = (path) => (/\.js$/.test(path) ? 'js' : /\.json$/.test(path) ? 'json' : /\.unityweb$/.test(path) ? 'unityweb' : /\.(hash|xml|txt)$/.test(path) ? 'txt' : 'bin');
// the build's files a client loads (the pin also names build.txt and textures.json, which only the login page's own deploy reads)
const LOADED = /^(Build|ServerData|StreamingAssets|StreamingAssets-astc)\//;

/** The pin, and the build's files named in it: { pin, loader, framework, code, data, dataAstc } (each { path, hash }), and every streamed file. */
export function buildOf(root = ROOT) {
  const pin = JSON.parse(readFileSync(join(root, PIN_FILE), 'utf8'));
  const files = Object.entries(pin.files);
  const one = (re) => { const f = files.filter(([p]) => re.test(p)); if (f.length !== 1) throw new Error(`the pin names ${f.length} files like ${re}, not one`); return f[0]; };
  const [lp, lf] = one(/^Build\/[^/]+\.loader\.js$/), [fp, ff] = one(/^Build\/[^/]+\.framework\.js\.unityweb$/), [cp, cf] = one(/^Build\/[^/]+\.wasm\.unityweb$/);
  const [dp, df] = one(/^Build\/[^/]+(?<!-astc)\.data\.unityweb$/), [ap, af] = one(/^Build\/[^/]+-astc\.data\.unityweb$/);
  if (!ff.unpackedSha256) throw new Error('the pin names no unpacked hash for the framework');
  const streamed = files.filter(([p]) => LOADED.test(p) && !p.startsWith('Build/')).map(([path, f]) => ({ path, hash: f.sha256, type: TYPE_OF(path) }));
  return { pin, loader: { path: lp, hash: lf.sha256 }, framework: { path: fp, hash: ff.unpackedSha256, packed: ff.sha256 }, code: { path: cp, hash: cf.sha256 },
    data: { path: dp, hash: df.sha256 }, dataAstc: { path: ap, hash: af.sha256 }, streamed };
}

/** The tree's own assets of the client: { client, curve, core, prices, shell } each { path, hash, bytes }. */
export function treeAssets(root = ROOT) {
  const out = {};
  for (const [k, p] of Object.entries(TREE)) { const bytes = readFileSync(join(root, p)); out[k] = { path: p, hash: sha(bytes), bytes }; }
  return out;
}

// inside the JSON block: no "<" (so no end tag can be spelled), which in JSON appears only inside strings
const esc = (s) => String(s).replace(/</g, '\\u003c');

/**
 * THE CLIENT'S BYTES (deterministic: the same tree and pin give the same file). `frameworkBytes` the unpacked framework's length (Unity hands
 * its blob back by that length, shell.js); read from the pin's release when given, else the pin must say it - see FRAMEWORK_BYTES.
 */
export function clientHtml(root = ROOT) {
  const b = buildOf(root), t = treeAssets(root);
  const paths = {};
  for (const f of b.streamed) paths[f.path] = `/asset/${f.hash}`;
  const files = { product: { company: 'Bitcoin Arena', name: b.pin.title, version: b.pin.productVersion }, core: CORE_HASH,
    build: { loader: `/asset/${b.loader.hash}`, framework: `/asset/${b.framework.hash}`, frameworkBytes: FRAMEWORK_BYTES[b.framework.hash] ?? null,
      code: `/asset/${b.code.hash}`, data: `/asset/${b.data.hash}`, dataAstc: `/asset/${b.dataAstc.hash}` }, paths };
  if (!Number.isSafeInteger(files.build.frameworkBytes)) throw new Error(`the framework ${b.framework.hash.slice(0, 16)} has no known length: add it to FRAMEWORK_BYTES`);
  const tag = (a) => `<script src="/asset/${a.hash}" integrity="sha256-${b64(a.hash)}"></script>`;
  return Buffer.from(`<!doctype html>
<!-- SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0 -->
<!-- Next Block, the hosted client (kanban #3980): built by tools/hosted-nextblock/client.mjs from the pinned WebGL build ${b.pin.release}. -->
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="referrer" content="no-referrer">
<title>${b.pin.title}</title>
<style>html,body{margin:0;height:100%;background:#0d1117;color:#e8eaed;font:14px system-ui,sans-serif;overflow:hidden}
#canvas{width:100%;height:100%;display:block}
#nb-say{position:fixed;left:12px;right:12px;bottom:10px;opacity:.8;pointer-events:none}#nb-say.bad{color:#ff8a80;opacity:1}</style>
</head>
<body>
<canvas id="canvas" tabindex="-1"></canvas>
<div id="nb-say">Loading ${b.pin.title} …</div>
<script id="nb-files" type="application/json">${esc(JSON.stringify(files))}</script>
${tag(t.curve)}
${tag(t.client)}
${tag(t.core)}
${tag(t.prices)}
${tag(b.loader)}
${tag(t.shell)}
</body>
</html>
`, 'utf8');
}
/** The unpacked framework's length by its hash (the pin names hashes only; the length is what Unity's loader blob is told apart by). */
export const FRAMEWORK_BYTES = Object.freeze({ '44f76e28b4bca2b215b5e08859e039d1f35dd60ada49301614cbff41e896ce64': 519693 });

/** The client's sha256 (hex): what Next Block's 2.0 manifest names in clients[]. */
export const clientHash = (root = ROOT) => sha(clientHtml(root));

/**
 * THE PACKAGE'S FILES: the client and every asset it names, each held to its hash, written to `out` (assets/<hash>.<type>) with hosted.json.
 * `webgl` the release's files at their paths. Answers { client, assets: [{ hash, type, size, file }] }.
 */
export function buildPackage(webgl, out, root = ROOT) {
  const b = buildOf(root), t = treeAssets(root), html = clientHtml(root);
  mkdirSync(join(out, 'assets'), { recursive: true });
  const assets = [];
  const put = (hash, type, bytes, what) => {
    if (sha(bytes) !== hash) throw new Error(`${what} is not the pinned file (sha-256 ${sha(bytes).slice(0, 16)}, the pin ${hash.slice(0, 16)})`);
    const file = `assets/${hash}.${type}`;
    writeFileSync(join(out, file), bytes);
    assets.push({ hash, type, size: bytes.length, file });
  };
  const read = (p) => { const f = join(webgl, p); if (!existsSync(f)) throw new Error(`the build's ${p} is not in ${webgl}`); return readFileSync(f); };
  for (const k of ['client', 'curve', 'core', 'prices', 'shell']) put(t[k].hash, 'js', t[k].bytes, t[k].path);
  put(b.loader.hash, 'js', read(b.loader.path), b.loader.path);
  { const packed = read(b.framework.path); if (sha(packed) !== b.framework.packed) throw new Error(`${b.framework.path} is not the pinned file`);
    const fw = brotliDecompressSync(packed); if (fw.length !== FRAMEWORK_BYTES[b.framework.hash]) throw new Error('the framework unpacks to another length than FRAMEWORK_BYTES says');
    put(b.framework.hash, 'js', fw, `${b.framework.path} (unpacked)`); }
  for (const k of ['code', 'data', 'dataAstc']) put(b[k].hash, 'unityweb', read(b[k].path), b[k].path);
  const seen = new Set(assets.map((a) => a.hash));
  for (const f of b.streamed) { if (seen.has(f.hash)) continue; seen.add(f.hash); put(f.hash, f.type, read(f.path), f.path); }
  writeFileSync(join(out, 'client.html'), html);
  const hosted = { client: sha(html), release: b.pin.release, assets };
  writeFileSync(join(out, 'hosted.json'), JSON.stringify(hosted, null, 1) + '\n');
  return hosted;
}

/** A registration's clientUrls and assets from a built package (plugins.js: each read and hashed again at the node's start). */
export function registrationOf(out) {
  const dir = resolve(out), hosted = JSON.parse(readFileSync(join(dir, 'hosted.json'), 'utf8'));
  return { clientUrls: [pathToFileURL(join(dir, 'client.html')).href],
    assets: hosted.assets.map((a) => ({ url: pathToFileURL(join(dir, a.file)).href, type: a.type, hash: a.hash })) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [webgl, out] = process.argv.slice(2);
  if (!webgl || !out) { console.log(JSON.stringify({ client: clientHash() })); process.exit(0); }
  const p = buildPackage(resolve(webgl), resolve(out));
  console.log(JSON.stringify({ client: p.client, release: p.release, assets: p.assets.length, bytes: p.assets.reduce((n, a) => n + a.size, 0), out: resolve(out) }));
}
