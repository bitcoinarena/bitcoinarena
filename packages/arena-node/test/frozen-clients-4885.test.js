// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4885 (live 2-player RPS v16 2026-12-13 05:44Z: both players revealed, the seats answered 403, "Result signed by 7 nodes: forfeit"):
// a hosted client is pinned by its manifest, so a fix merged into tools/hosted-games after a version was signed never reaches its players.
// RPS v16's client sends the reveal without the session key's proof (#4736); the client this tree builds carries it - and its hash is a new
// version's (v17). The same for Up or Down v28 (#4769) and Orange Pill Run v2 (#4773 #4760 #4670 #4546 #4629).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = new URL('../../../', import.meta.url).pathname;
const assetsOf = (dir) => readdirSync(join(ROOT, dir, 'assets')).map((f) => readFileSync(join(ROOT, dir, 'assets', f), 'utf8'));

test('#4885 the live RPS v16 client reveals without the session key proof; the tree\'s RPS client carries it', async () => {
  const v16 = assetsOf('packages/rock-paper-scissors/hosted-v16');
  assert.ok(!v16.some((t) => /RevealProof|revealProof/.test(t)), 'v16 already carries the reveal proof');
  assert.match(readFileSync(join(ROOT, 'tools/hosted-games/rps.js'), 'utf8'), /revealProof|RevealProof/);
  const { clientHash } = await import(join(ROOT, 'tools/hosted-games/client.mjs'));
  const v16client = JSON.parse(readFileSync(join(ROOT, 'packages/rock-paper-scissors/hosted-v16/hosted.json'), 'utf8')).client;
  assert.notEqual(clientHash('rock-paper-scissors'), v16client, 'the tree\'s RPS client is v16\'s: no new version needed');
});

test('#4885 Up or Down and Orange Pill Run: the tree\'s clients are not the signed versions\' (their fixes need v29 / v3)', async () => {
  const { clientHash } = await import(join(ROOT, 'tools/hosted-games/client.mjs'));
  const signed = (pkg, v) => JSON.parse(readFileSync(join(ROOT, `packages/${pkg}/hosted-v${v}/hosted.json`), 'utf8')).client;
  assert.notEqual(clientHash('btc-updown-15m'), signed('btc-updown', 28));
  assert.notEqual(clientHash('orange-pill-run'), signed('orange-pill-run', 2));
});
