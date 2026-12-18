#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE LOGIN PAGE, A TEST BUILD FOR A DEVNET (kanban #5126): the live login page (arena-verify login.html, byte for byte but one constant) served
// on 127.0.0.1, so a browser logs in to a devnet's seats as a player logs in to testnet's - and the seats then serve the real page bundle
// (their ARENA_APP_DIR, the same bundle and signed sums testnet's seats serve).
//
// THE CHANGES (two constants): the network the login page plays. Its build names testnet4 (Bt.network, the testnet network id), and a node's release
// stands on a testnet test build (SHA256SUMS signed by release key 2 alone, its TESTNET-DEV-BUILD line) only when the node's chain is that
// network - on a regtest devnet every node is "Stopped: no publisher in your list signed the release this node runs". This build names the
// regtest network id instead; and, given the devnet page key (devnet-page-build.mjs), that key as the test build's signer in place of release
// key 2 (the devnet's bundle names the devnet federation, so it is not testnet's signed bundle). Nothing else in the page is touched. It is never published and never served by a seat: it is served here,
// on 127.0.0.1 only, for a test browser.
//
//   node tools/devnet-login-page.mjs <the live login page's directory (an arena-verify checkout)> [port, default 14290] [seat url,...] [devnet page key, 64 hex] [devnet bundle dir]
// Prints the login link (net=testnet, each seat a &node=).
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, extname, normalize } from 'node:path';
import { createHash } from 'node:crypto';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const [DIR, portArg, seatsArg, devKeyArg, devAppArg] = process.argv.slice(2);
const DEV_KEY = /^[0-9a-f]{64}$/.test(String(devKeyArg || '')) ? devKeyArg : null;
// THE DEVNET BUNDLE'S OWN FILES (devnet-page-build.mjs, its out dir): the login page checks a node's release against the files of its own origin
// ("runs another release than this page"), so each file the devnet build changed (arena-client.js) is served from there; every other file stays
// the live page's
const DEV_APP = devAppArg && existsSync(join(devAppArg, 'DEVNET-CHANGED')) ? devAppArg : null;
const CHANGED = new Set(DEV_APP ? readFileSync(join(DEV_APP, 'DEVNET-CHANGED'), 'utf8').split('\n').filter((x) => /^[\w.-]+$/.test(x)) : []);
if (!DIR || !existsSync(join(DIR, 'login.html'))) { console.error('devnet-login-page.mjs <dir holding login.html> [port] [seat,...]'); process.exit(2); }
const PORT = Number(portArg || 14290);
const SEATS = String(seatsArg || '').split(',').filter(Boolean);

/** The live page's login.html with its network constant set to regtest's id - exactly one place, else nothing is served. */
export function devnetLogin(html, devKey = null) {
  // the minifier's names change from build to build (He/Bt/Bn on the 12-16 page, Ye/Ht/Kn on the protocol 42 bundle, kanban #5411): each form
  // is found by its shape, once, then changed as a fixed string
  const once = (re, what) => { const m = [...html.matchAll(re)]; if (m.length !== 1) throw new Error(`login.html names its ${what} ${m.length} times in the form this build changes (want 1): the test build needs updating`); return m[0][0]; };
  const from = once(/network:Array\.from\([\w$]+,e=>e\.toString\(16\)\.padStart\(2,"0"\)\)\.join\(""\)/g, 'network');
  // AND, NAMED (devnet-page-build.mjs): the devnet's page key instead of release key 2 as the test build's one signer
  const keysFrom = devKey ? once(/[\w$]+=Object\.freeze\(\{keys:Object\.freeze\(\[[\w$]+\.genesis\.keys\[1\]\]\)/g, 'test-build key') : null;
  const n = html.split(from).length - 1;
  if (n !== 1) throw new Error(`login.html names its network ${n} times in the form this build changes (want 1): the test build needs updating`);
  // the inline script that holds it is allowed by its hash (the page's own CSP): the changed script's hash takes the old one's place
  const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].filter((m) => m[1].includes(from));
  if (scripts.length !== 1) throw new Error(`the network constant is in ${scripts.length} inline scripts (want 1)`);
  const b64 = (t) => createHash('sha256').update(t, 'utf8').digest('base64');
  const before = scripts[0][1];
  let after = before.replace(from, `network:"${toHex(NETWORK_ID_REGTEST)}"`);
  if (devKey) { if (!before.includes(keysFrom)) throw new Error('the test-build key is not in the script that names the network'); after = after.replace(keysFrom, `${keysFrom.split('=')[0]}=Object.freeze({keys:Object.freeze(["${devKey}"])`); }
  const oldHash = `'sha256-${b64(before)}'`;
  if (html.split(oldHash).length - 1 !== 1) throw new Error('the page\'s policy does not name that script\'s hash once: the test build needs updating');
  return html.replace(before, () => after).replace(oldHash, `'sha256-${b64(after)}'`);
}

const live = readFileSync(join(DIR, 'login.html'), 'utf8');
const test = Buffer.from(devnetLogin(live, DEV_KEY));
const sha = (b) => createHash('sha256').update(b).digest('hex');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json', '.md': 'text/plain; charset=utf-8' };
createServer((q, s) => {
  const u = new URL(q.url, 'http://x');
  const rel = normalize(decodeURIComponent(u.pathname)).replace(/^(\.\.[/\\])+/, '');
  if (rel === '/login.html') { s.writeHead(200, { 'content-type': TYPES['.html'], 'cache-control': 'no-store' }); return s.end(test); }
  let f = CHANGED.has(rel.slice(1)) ? join(DEV_APP, rel) : join(DIR, rel);
  if (existsSync(f) && statSync(f).isDirectory()) f = join(f, 'index.html');
  if (!existsSync(f)) { s.writeHead(404, { 'content-type': 'text/plain' }); return s.end('not found'); }
  s.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' });
  s.end(readFileSync(f));
}).listen(PORT, '127.0.0.1', () => console.log(JSON.stringify({ step: 'login page (devnet test build)', at: `http://127.0.0.1:${PORT}/login.html`,
  live: sha(Buffer.from(live)), test: sha(test), network: toHex(NETWORK_ID_REGTEST), devKey: DEV_KEY, fromDevnetBundle: [...CHANGED],
  link: `http://127.0.0.1:${PORT}/login.html?net=testnet${SEATS.map((x) => `&node=${encodeURIComponent(x)}`).join('')}` })));
