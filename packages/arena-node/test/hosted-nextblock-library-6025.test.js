// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE NEXT BLOCK HOSTED CLIENT FREEZES THE CURRENT LIBRARY (kanban #6025, the regression list docs/regression/next-block.md). A hosted client
// carries its own copy of the client library (src/arena-ui/arena-client.js, an asset named by hash), so a fix made in the library later never
// reaches its players. Two versions were lost that way:
//   #5945  v13's signed client carried the library from before #5538 (the seat door of the bond's creation, not of its advert update):
//          devnet 2026-12-19 "Not played: the seats refused the session: Failed to fetch".
//   #6023  v12/v13's library c644a5ed reads /headers with one 10 s timer for the whole read, no progress re-arm (#5373), no delta (#5378),
//          committee and door read at once: live 2026-12-20 at 300 and 500 KB/s "only 0 of 4 providers gave a chain".
// This check holds a candidate's hosted client to the tree: its library is the bundle built from this tree's sources (bundle-fresh holds
// that bundle to the sources), and that bundle carries each of those fixes; its shell carries #6014. NB_HOSTED_DIR=<a built package> also
// holds the built package's files to the same bytes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { clientHtml, treeAssets, libraryCheck, buildPackage } from '../../../tools/hosted-nextblock/client.mjs';

const ROOT = new URL('../../../', import.meta.url).pathname;
const sha = (b) => createHash('sha256').update(b).digest('hex');
// the libraries of the versions that went out stale (#5945: v13 03464721; #6023: v12/v13 live c644a5ed)
const STALE = ['03464721', 'c644a5ed'];

test('#6025 the hosted client names the library built from this tree, not a stale copy', () => {
  const t = treeAssets(), html = clientHtml().toString('utf8');
  const dist = readFileSync(join(ROOT, 'packages/arena-client/dist/arena-client.js'));
  assert.equal(t.client.hash, sha(dist), 'src/arena-ui/arena-client.js is the bundle tools/bundle.js wrote (copy dist after a rebuild)');
  assert.ok(html.includes(`/asset/${t.client.hash}`), 'the client html loads that library by its hash');
  for (const s of STALE) assert.ok(!t.client.hash.startsWith(s), `the library is the stale ${s}`);
});

test('#6025 the frozen library carries the door of #5538 and the chain read of #5373, #5378 and #6023', () => {
  const lib = treeAssets().client.bytes.toString('utf8');
  const has = (what, card) => assert.ok(lib.includes(what), `${card}: the library has no ${what}`);
  has('updateOfNativeBond', '#5538/#5945 (the door an advert update names)');
  has('HEADER_READ_CAP_MS', '#5373 (the wait re-armed at every part of the answer)');
  has('get.delta = true', '#5378 (only the headers past the kept chain)');
  has('agreedChainOnce', '#6023 (one whole read of a chain at a time)');
  has('agreedReads', '#6023');
});

test('#6025 the shell counts a late joiner\'s run from its join tick (#6014)', () => {
  assert.ok(treeAssets().shell.bytes.toString('utf8').includes('runTicksOf'), '#6014: the shell hands secureTranscript the run length from the join');
});

test('#6025 a built package holds the same bytes (NB_HOSTED_DIR)', { skip: !process.env.NB_HOSTED_DIR && 'NB_HOSTED_DIR not set' }, () => {
  const dir = process.env.NB_HOSTED_DIR, hosted = JSON.parse(readFileSync(join(dir, 'hosted.json'), 'utf8'));
  const html = readFileSync(join(dir, 'client.html'));
  assert.equal(sha(html), hosted.client);
  assert.ok(html.equals(clientHtml()), 'the package\'s client.html is the one this tree builds');
  const t = treeAssets();
  for (const k of ['client', 'shell', 'curve', 'core', 'prices']) {
    const a = hosted.assets.find((x) => x.hash === t[k].hash);
    assert.ok(a, `the package carries the tree's ${k} (${t[k].hash.slice(0, 8)})`);
    assert.ok(existsSync(join(dir, a.file)) && sha(readFileSync(join(dir, a.file))) === a.hash, `${a.file} holds its hash`);
  }
  for (const a of hosted.assets) assert.ok(!STALE.some((s) => a.hash.startsWith(s)), `the package carries the stale library ${a.hash.slice(0, 8)}`);
});

test('#7561 the package is not built with a library that is older than its sources', () => {
  const lib = readFileSync(join(ROOT, 'src/arena-ui/arena-client.js')); assert.equal(libraryCheck(), sha(lib));
  assert.throws(() => libraryCheck(undefined, Buffer.concat([lib, Buffer.from('\n')])), /is not what its sources make/); assert.throws(() => libraryCheck(undefined, lib, ['a word of tomorrow']), /has not the words/);
  assert.throws(() => buildPackage('/no/such/build', '/no/such/out', join(ROOT, 'no-such-tree')), /no-such-tree\/src\/arena-ui\/arena-client\.js/, 'and the package build asks first');
});
