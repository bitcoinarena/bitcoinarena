#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE PAGE BUNDLE, A TEST BUILD FOR A DEVNET (kanban #5126): the bundle testnet's seats serve (their app/ directory: PAGE-SHA256SUMS, SHA256SUMS
// and the files they list), with ONE change - the devnet's federation on the client's known-good list (arena-protocol known-federations.js
// KNOWN_GOOD_FEDERATIONS, compiled into arena-client.js): the lobby offers a paid round only in a federation it knows (index.html paysHere), so
// on a devnet every paid round - every Up or Down order - is left out. The sums are made again for the changed file and signed by a key made
// for the devnet (never a release key); the devnet's login page test build (devnet-login-page.mjs --dev-key) trusts that key alone. Never
// published, never served by a live seat: a devnet's seats serve it (ARENA_APP_DIR).
//
//   node tools/devnet-page-build.mjs <the live seats' app dir> <out dir> <devnet federation id, 64 hex> <key dir> [--as-testnet4]
// Writes <out dir> (a copy; the source is only read) and, once, <key dir>/devnet-page-key.pem (Ed25519) and .pub (64 hex). Prints the key and
// the bundle's new ids.
import { readFileSync, writeFileSync, existsSync, mkdirSync, cpSync } from 'node:fs';
import { createHash, generateKeyPairSync, createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { join } from 'node:path';

const [SRC, OUT, FED, KEYDIR] = process.argv.slice(2);
if (!SRC || !OUT || !/^[0-9a-f]{64}$/.test(String(FED || '')) || !KEYDIR) {
  console.error('devnet-page-build.mjs <app dir> <out dir> <federation id hex> <key dir>'); process.exit(2);
}
const sha = (b) => createHash('sha256').update(b).digest('hex');

// the devnet's page key (Ed25519), made once
mkdirSync(KEYDIR, { recursive: true });
const keyFile = join(KEYDIR, 'devnet-page-key.pem');
if (!existsSync(keyFile)) writeFileSync(keyFile, generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
const priv = createPrivateKey(readFileSync(keyFile));
const pubHex = createPublicKey(priv).export({ type: 'spki', format: 'der' }).subarray(-32).toString('hex');
writeFileSync(join(KEYDIR, 'devnet-page-key.pub'), pubHex + '\n');

cpSync(SRC, OUT, { recursive: true });
// THE ONE CHANGE: the devnet federation beside testnet4's, in the client's known-good list
const AT = "  '337ae01ad1e9bb35b5628faad3457e62d69d036efe8a34bcfc20cb31b42bb75e': Object.freeze({ name: 'Arena testnet4'";
const f = join(OUT, 'arena-client.js');
const js = readFileSync(f, 'utf8');
if (js.split(AT).length - 1 !== 1) throw new Error('arena-client.js: the known-good federation list is not where this build looks (want testnet4 A once): update the test build');
let out = js.replace(AT, `  '${FED}': Object.freeze({ name: 'Arena devnet (test build)', network: 'regtest', nominal: 7, threshold: 5 }),\n${AT}`);
// AND, WITH --as-testnet4 (kanban #5126): regtest's Arena-lock height as testnet4's (none), so the page locks as it does live - testnet4's
// NAMED_CLAIM_HEIGHT is null, regtest's 0; the seats take the same with ARENA_TEST_NAMED_CLAIM_HEIGHT set past the devnet's chain
if (process.argv.includes('--as-testnet4')) {
  const NC = 'const NAMED_CLAIM_HEIGHT = Object.freeze({ mainnet: 0, testnet4: null, regtest: 0, devnet: 0 });';
  if (out.split(NC).length - 1 !== 1) throw new Error('arena-client.js: NAMED_CLAIM_HEIGHT is not where this build looks: update the test build');
  out = out.replace(NC, 'const NAMED_CLAIM_HEIGHT = Object.freeze({ mainnet: 0, testnet4: null, regtest: null, devnet: 0 });');
}
writeFileSync(f, out);

// the sums again: the changed file's line in PAGE-SHA256SUMS, PAGE-SHA256SUMS's line in SHA256SUMS (its TESTNET-DEV-BUILD mark kept), signed
const built = readFileSync(f);   // a line of PAGE-SHA256SUMS: "<sha256>  <size>  <path>"
const pageSums = readFileSync(join(OUT, 'PAGE-SHA256SUMS'), 'utf8').split('\n').map((l) => (/^[0-9a-f]{64}  \d+  arena-client\.js$/.test(l) ? `${sha(built)}  ${built.length}  arena-client.js` : l)).join('\n');
if (!pageSums.includes(`${sha(built)}  ${built.length}  arena-client.js`)) throw new Error('PAGE-SHA256SUMS has no line for arena-client.js');
writeFileSync(join(OUT, 'PAGE-SHA256SUMS'), pageSums);
const sums = readFileSync(join(OUT, 'SHA256SUMS'), 'utf8').split('\n').map((l) => (/  PAGE-SHA256SUMS$/.test(l) ? `${sha(Buffer.from(pageSums))}  PAGE-SHA256SUMS` : l)).join('\n');
writeFileSync(join(OUT, 'SHA256SUMS'), sums);
writeFileSync(join(OUT, 'DEVNET-CHANGED'), 'arena-client.js\n');   // what the devnet login page serves from here (devnet-login-page.mjs); listed nowhere, never served by a seat
writeFileSync(join(OUT, 'SHA256SUMS.sigs'), `${pubHex} ${sign(null, Buffer.from(sums), priv).toString('base64')}\n`);
console.log(JSON.stringify({ step: 'devnet page build', out: OUT, federation: FED, devKey: pubHex, bundle: sha(Buffer.from(pageSums)), sums: sha(Buffer.from(sums)) }));
