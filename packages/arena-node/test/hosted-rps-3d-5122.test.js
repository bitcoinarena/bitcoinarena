// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ROCK PAPER SCISSORS' 3D TABLE IN THE HOSTED CLIENT (kanban #5122, owner playtest 2026-12-15: "no 3D hands any more"): the client of v18 loads
// three.js r160 as its own pinned asset and v14's stage before its game script; three.js sets window.THREE and nothing else global; the stage
// refuses without WebGL (the client then plays with its plain buttons); the moves keep their ids and glyphs; the client reads protocol 40.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { createHash } from 'node:crypto';
import { GAMES, LIBS_RPS, clientHtml, scriptsOf } from '../../../tools/hosted-games/client.mjs';

const ROOT = new URL('../../../', import.meta.url).pathname;
const sha = (b) => createHash('sha256').update(b).digest('hex');

test('#5122 the RPS client loads three.js (pinned) and the 3D table between the hosted part and its game script; Up or Down does not', () => {
  assert.deepEqual(scriptsOf('rock-paper-scissors').map((s) => s.key), ['curve', 'client', 'hosted', 'three', 'stage', 'game']);
  const three = LIBS_RPS.find((l) => l[0] === 'three');
  assert.equal(sha(readFileSync(join(ROOT, three[1]))), three[2], 'three.js is the pinned build');
  assert.deepEqual(scriptsOf('btc-updown-15m').map((s) => s.key), ['curve', 'client', 'hosted', 'view', 'market', 'game']);   // kanban #5126: no three.js; 1.9's view
  const html = clientHtml('rock-paper-scissors').toString('utf8');
  for (const id of ['stagehost', 'moves', 'move-0', 'move-1', 'move-2', 'mine', 'theirs', 'verdict', 'say', 'back', 'stake', 'clock']) assert.match(html, new RegExp(`id="${id}"`), id);
  for (const g of ['✊', '✋', '✌️']) assert.ok(html.includes(g), `the plain glyph ${g} stays for a device without WebGL`);
  assert.equal(GAMES['rock-paper-scissors'].libs, LIBS_RPS);
});

test('#5122 three.js as a classic script: window.THREE (r160, frozen) and no other global name', () => {
  const W = {}, ctx = { window: W };
  runInNewContext(readFileSync(join(ROOT, 'tools/hosted-games/lib/three-0.160.0.js'), 'utf8'), ctx);
  assert.equal(W.THREE.REVISION, '160');
  for (const k of ['WebGLRenderer', 'Scene', 'PerspectiveCamera', 'ShaderMaterial', 'GLSL3', 'CanvasTexture']) assert.ok(W.THREE[k], k);
  assert.ok(Object.isFrozen(W.THREE));
  assert.deepEqual(Object.keys(ctx).sort(), ['window'], 'nothing else reaches the global scope');
});

test('#5122 the stage: create() refuses without WebGL or without three.js, so the client keeps its plain buttons', () => {
  const src = readFileSync(join(ROOT, 'tools/hosted-games/rps-stage.js'), 'utf8');
  assert.doesNotMatch(src, /https?:\/\/|import\(|fetch\(|eval\(|new Function/, 'nothing loaded from elsewhere, no code from strings');
  const noGl = { window: {}, document: { createElement: () => ({ getContext: () => null }) } };
  runInNewContext(src, noGl);
  assert.throws(() => noGl.window.ARENA_RPS_STAGE.create(), /no WebGL/);
  const noThree = { window: {}, document: { createElement: () => ({ getContext: () => ({}) }) } };
  runInNewContext(src, noThree);
  assert.throws(() => noThree.window.ARENA_RPS_STAGE.create(), /three\.js is not loaded/);
});

test('#5122 the game script draws on the stage only if it came up, and waits for the drawn strike before the words', () => {
  const src = readFileSync(join(ROOT, 'tools/hosted-games/rps.js'), 'utf8');
  assert.match(src, /try \{\s*if \(W\.ARENA_RPS_STAGE\)/);
  assert.match(src, /catch \(e\) \{ stage = null;/);
  assert.match(src, /stage\.strikeIn\(\) <= 0\.05/);
  // the pure parts are unchanged (a sandbox without a document runs nothing else)
  const W = {}; runInNewContext(src, { window: W, TextEncoder, URL, globalThis: W });
  assert.equal(W.ARENA_RPS.verdict(0, 2), 'win');
  assert.equal(W.ARENA_RPS.verdict(2, 0), 'loss');
});
