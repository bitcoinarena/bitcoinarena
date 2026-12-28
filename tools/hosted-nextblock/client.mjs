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
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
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

/**
 * THE LIBRARY IS BUILT FROM THESE SOURCES, OR NO PACKAGE (kanban #7561, a critic on v17: src/arena-ui/arena-client.js was of four days before, without one of client.js's changes since, and it was taken as it
 * lay; #5945 cost version 13 the same way). It is built anew by its own tool into a folder of its own and compared byte by byte; the two words are of the newest changes a run rests on (#6126, #6996),
 * so that a tool that builds from elsewhere is seen too. Throws, else answers the library's hash.
 */
export function libraryCheck(root = ROOT, bytes = readFileSync(join(root, TREE.client)), words = LIBRARY_WORDS) {
  const out = mkdtempSync(join(tmpdir(), 'nextblock-library-')), how = 'run packages/arena-client/tools/bundle.js and copy dist/arena-client.js to src/arena-ui/';
  execFileSync(process.execPath, [join(root, 'packages/arena-client/tools/bundle.js')], { env: { ...process.env, ARENA_BUNDLE_OUT: out }, stdio: ['ignore', 'ignore', 'inherit'] });
  const built = readFileSync(join(out, 'arena-client.js'));
  if (sha(built) !== sha(bytes)) throw new Error(`the library ${TREE.client} (${sha(bytes).slice(0, 16)}) is not what its sources make (${sha(built).slice(0, 16)}): ${how}`);
  for (const w of words) if (!bytes.includes(w)) throw new Error(`the library has not the words "${w}": it is not built from the sources of this version`);
  return sha(bytes);
}
export const LIBRARY_WORDS = Object.freeze(['did not come back in time', 'a merkle branch has at most']);

/** The tree's own assets of the client: { client, curve, core, prices, shell } each { path, hash, bytes }. */
export function treeAssets(root = ROOT) {
  const out = {};
  for (const [k, p] of Object.entries(TREE)) { const bytes = readFileSync(join(root, p)); out[k] = { path: p, hash: sha(bytes), bytes }; }
  return out;
}

/**
 * CODE AND DATA IN PARTS UNDER 8 MB, with something to spare (kanban #7566: WebKit keeps no bigger file, a tablet loaded 22 MB anew each round). The Unity files stay byte for byte; the package carries them cut,
 * and the shell puts them together (shell.js gather). The lobby loads a game's files by the "build" block of the client's page (prefetchListOf): it takes `loader`, `framework`, `code` and one of
 * `data` / `dataAstc`, four strings, and no more. So the parts are put under those names: what does not fit under the one name that goes by the device's format - the ends of both data files -
 * is loaded by every device, once (5.2 MB more on a tablet, 3.8 MB elsewhere). What the parts really are is said by "whole", which is what the shell reads.
 */
export const PART_MAX = 7_900_000;
const CUT = Object.freeze({ loader: [['code', 0]], code: [['code', 1], ['dataAstc', 1]], framework: [['data', 1]], data: [['data', 0]], dataAstc: [['dataAstc', 0]] });
/** The parts of a build's { code, data, dataAstc } (bytes): { parts: { <name in "build">: { hash, bytes } }, whole: { code, data, dataAstc: { hash, bytes, from: [[part, start, end]] } } }. */
export function cutBuild(files) {
  const cut = (k, i) => files[k].subarray(i * PART_MAX, i ? undefined : PART_MAX), parts = {}, bodies = {}, from = { code: [], data: [], dataAstc: [] };
  for (const [name, pieces] of Object.entries(CUT)) {
    const body = Buffer.concat(pieces.map(([k, i]) => cut(k, i))); if (!body.length || body.length > PART_MAX) throw new Error(`the part "${name}" has ${body.length} bytes: at most ${PART_MAX}, and not none`);
    const hash = sha(body); let at = 0; parts[name] = { hash, bytes: body.length }; bodies[name] = body;
    for (const [k, i] of pieces) { const n = cut(k, i).length; from[k][i] = [hash, at, at + n]; at += n; }
  }
  const whole = Object.fromEntries(Object.entries(files).map(([k, b]) => [k, { hash: sha(b), bytes: b.length, from: from[k] }]));
  return { parts, whole, bodies };
}
/** The cut of the pinned build, by its code's hash: like FRAMEWORK_BYTES known without the build's files, and held to them when the package is built. */
export const PARTS = Object.freeze({ c9a6100a6e00edbbeb2232333eb3156af1ca9b32e3e77b1f4ccab75bb653c6ea: {
  parts: { loader: { hash: '18d3d5f250773f669845e9b439ed7873d8fd1a12126e91aa4bf78dac3fc1d294', bytes: 7900000 }, code: { hash: 'be5765272e6cf95f54b6921fddff958c93f33fb9ed5b701692ece758c544205e', bytes: 6331818 },
    framework: { hash: '20a10fb63f2f19508ca9dfa7c344e51ed84bbb9d606b75b30fec0094fca6a7e9', bytes: 5243077 }, data: { hash: '8dcff4aeec20ddaab84bfb0662aaeac67a33b83f758e29581a809d1df9523665', bytes: 7900000 },
    dataAstc: { hash: '952776be0bfd9a0ea4f40bc147bc1b64d6b4284a099e09b733399535eed2241d', bytes: 7900000 } },
  whole: { code: { hash: 'c9a6100a6e00edbbeb2232333eb3156af1ca9b32e3e77b1f4ccab75bb653c6ea', bytes: 10460611, from: [['18d3d5f250773f669845e9b439ed7873d8fd1a12126e91aa4bf78dac3fc1d294', 0, 7900000], ['be5765272e6cf95f54b6921fddff958c93f33fb9ed5b701692ece758c544205e', 0, 2560611]] },
    data: { hash: '588e795aedf1ff569fbeaaf9e903224d999be6ec514ccaea3fe32d46b5bca924', bytes: 13143077, from: [['8dcff4aeec20ddaab84bfb0662aaeac67a33b83f758e29581a809d1df9523665', 0, 7900000], ['20a10fb63f2f19508ca9dfa7c344e51ed84bbb9d606b75b30fec0094fca6a7e9', 0, 5243077]] },
    dataAstc: { hash: '9d0ffe2732eef9e3cc023b7c21dcf0bec1bad3a28269067a57df00b9ff29fed3', bytes: 11671207, from: [['952776be0bfd9a0ea4f40bc147bc1b64d6b4284a099e09b733399535eed2241d', 0, 7900000], ['be5765272e6cf95f54b6921fddff958c93f33fb9ed5b701692ece758c544205e', 2560611, 6331818]] } },
} });

// inside the JSON block: no "<" (so no end tag can be spelled), which in JSON appears only inside strings
const esc = (s) => String(s).replace(/</g, '\\u003c');

/**
 * THE PAGE'S LAST LINE (kanban #7561), inline, so it runs also when the seat died while the scripts came (the play policy allows inline code by its hash): the lobby that frames the page is
 * told whether all scripts are here. To the origin of the hand-over's way back and to no other: the shell has read it (NB_HOSTED.back); without the shell it stands in the address still, or
 * in what the tab kept. Never `broken` when the tab says that the run has begun (shell.js tellBroken). Not framed, a player with a missing script is told so.
 */
const TAIL = `(function(){var w=window,d=document,ok=!!(w.ARENACLIENT&&w.ARENA_CURVE&&w.NEXTBLOCK_CORE&&w.ARENA_PRICES&&w.createUnityInstance&&w.NB_HOSTED),r=/^\\/play\\/([0-9a-f]{64})$/.exec(location.pathname),b='';`
  + `if(!ok&&!(w.NB_HOSTED&&w.NB_HOSTED.state))d.getElementById('nb-say').textContent='A part of the game did not come. Load this page again.';`
  + `if(!r||!w.parent||w.parent===w)return;`
  + `try{b=w.NB_HOSTED&&w.NB_HOSTED.back||'';if(!b){var m=/[#&]arena-handoff=([A-Za-z0-9_-]+)/.exec(location.hash);b=new URL(JSON.parse(m?atob(m[1].replace(/-/g,'+').replace(/_/g,'/')):w.sessionStorage.getItem('arena.handoff.tab.'+r[1])).back).origin}}catch(e){b=''}`
  + `if(!/^https?:/.test(b))return;var m={type:'arena-hosted-up',v:1,round:r[1],state:ok?'here':'broken'};try{if(!ok&&w.sessionStorage.getItem('arena.handoff.begun.'+r[1])){m.state='up';m.stopped=true}}catch(e){}`
  + `w.parent.postMessage(m,b)})()`;

/**
 * THE CLIENT'S BYTES (deterministic: the same tree and pin give the same file). `frameworkBytes` the unpacked framework's length (Unity hands
 * its blob back by that length, shell.js); read from the pin's release when given, else the pin must say it - see FRAMEWORK_BYTES.
 */
export function clientHtml(root = ROOT) {
  const b = buildOf(root), t = treeAssets(root);
  const paths = {};
  for (const f of b.streamed) paths[f.path] = `/asset/${f.hash}`;
  const cut = PARTS[b.code.hash]; if (!cut || ['code', 'data', 'dataAstc'].some((k) => cut.whole[k].hash !== b[k].hash)) throw new Error('the parts of this build are not known: add them to PARTS (cutBuild)');
  // the framework before "build": the lobby takes the first "framework" it reads for the one that runs from the play page's own address (nearOf)
  const files = { product: { company: 'Bitcoin Arena', name: b.pin.title, version: b.pin.productVersion }, core: CORE_HASH,
    framework: `/asset/${b.framework.hash}`, frameworkBytes: FRAMEWORK_BYTES[b.framework.hash] ?? null,
    build: Object.fromEntries(Object.keys(CUT).map((k) => [k, `/asset/${cut.parts[k].hash}`])),
    whole: cut.whole, partBytes: Object.fromEntries(Object.values(cut.parts).map((x) => [x.hash, x.bytes])), paths };
  if (!Number.isSafeInteger(files.frameworkBytes)) throw new Error(`the framework ${b.framework.hash.slice(0, 16)} has no known length: add it to FRAMEWORK_BYTES`);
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
#nb-say{position:fixed;left:12px;right:12px;bottom:10px;opacity:.8;pointer-events:none}#nb-say.bad{color:#ff8a80;opacity:1}#nb-say.off{display:none}
#nb-wait{position:fixed;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;box-sizing:border-box;padding:24px 24px 64px;text-align:center;background:#0d1117;touch-action:none;user-select:none;-webkit-user-select:none}
#nb-title{max-width:30em;font-size:clamp(20px,4.5vw,34px);font-weight:700;line-height:1.3;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}#nb-wait.bad #nb-title{color:#ff8a80}
#nb-text{max-width:36em;margin-top:12px;font-size:clamp(15px,2.6vw,19px);line-height:1.45;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}#nb-text:empty{display:none}
#nb-bar{width:min(420px,80vw);height:8px;margin-top:22px;border-radius:4px;overflow:hidden;background:#222a38}#nb-fill{width:3%;height:100%;background:#f7931a;transition:width .2s linear}
#nb-wait.bad+#nb-say,#nb-wait.alone+#nb-say{display:none}#nb-back{display:none;margin-top:22px;padding:12px 24px;border:1px solid #f7931a;border-radius:12px;background:none;color:#f7931a;font:600 16px system-ui,sans-serif;touch-action:manipulation;cursor:pointer}
#nb-mb{min-height:1.4em;margin-top:8px;color:#9aa3b8;font-variant-numeric:tabular-nums}</style>
</head>
<body>
<canvas id="canvas" tabindex="-1"></canvas>
<div id="nb-wait"><div id="nb-title" role="status">Loading Next Block …</div><div id="nb-text"></div><div id="nb-bar" role="progressbar" aria-label="Loading Next Block"><div id="nb-fill"></div></div><div id="nb-mb"></div><button id="nb-back" type="button">Back to the lobby</button></div>
<div id="nb-say"></div>
<script id="nb-files" type="application/json">${esc(JSON.stringify(files))}</script>
${tag(t.curve)}
${tag(t.client)}
${tag(t.core)}
${tag(t.prices)}
${tag(b.loader)}
${tag(t.shell)}
<script>${TAIL}</script>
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
  libraryCheck(root);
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
  const big = Object.fromEntries(['code', 'data', 'dataAstc'].map((k) => [k, read(b[k].path)])), cut = cutBuild(big);
  for (const k of Object.keys(big)) if (cut.whole[k].hash !== b[k].hash) throw new Error(`${b[k].path} is not the pinned file (sha-256 ${cut.whole[k].hash.slice(0, 16)}, the pin ${b[k].hash.slice(0, 16)})`);
  if (JSON.stringify([cut.parts, cut.whole]) !== JSON.stringify([PARTS[b.code.hash].parts, PARTS[b.code.hash].whole])) throw new Error('the build is cut into other parts than PARTS says');
  for (const [k, x] of Object.entries(cut.parts)) put(x.hash, 'bin', cut.bodies[k], `the part "${k}"`);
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
