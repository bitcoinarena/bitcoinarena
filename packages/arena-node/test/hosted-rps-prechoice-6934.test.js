// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6934: ROCK PAPER SCISSORS' CLIENT CARRIES ITS OPTIONS AS DATA, for a page that may draw the choice before the game is there (spec comment 19108): one
// <script type="application/json" id="arena-prechoice"> inside the file the signed manifest names by hash, within the spec's limits and 6 KB packed, its ids the ones
// the client takes in the message arena-prechoice.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { clientHtml } from '../../../tools/hosted-games/client.mjs';

const T = clientHtml('rock-paper-scissors').toString('utf8');
const BLOCKS = [...T.matchAll(/<script type="application\/json" id="arena-prechoice">([\s\S]*?)<\/script>/g)].map((m) => m[1]);
const W = {}; new Function('window', readFileSync(new URL('../../../tools/hosted-games/rps.js', import.meta.url), 'utf8'))(W);
const picture = (uri, what) => {
  const m = /^data:image\/(png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(uri);
  assert.ok(m, `${what}: a png or webp as data, nothing to fetch`);
  assert.ok(uri.length <= 64 * 1024, `${what}: ${uri.length} bytes`);
  const b = Buffer.from(m[2], 'base64');
  assert.ok(m[1] === 'png' ? b.subarray(0, 4).toString('hex') === '89504e47' : b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP', `${what}: not a ${m[1]}`);
};

test('#6934 one data block, after every script the client loads, within 6 KB packed and the form\'s limits', () => {
  assert.equal(BLOCKS.length, 1);
  assert.equal(T.split('arena-prechoice"').length, 2, 'named once');
  assert.ok(T.indexOf('id="arena-prechoice"') > T.lastIndexOf('<script src='), 'no script waits for it');
  const text = BLOCKS[0];
  assert.ok(!text.includes('</'), 'nothing in it can end the element');
  assert.ok(Buffer.byteLength(text) <= 256 * 1024);
  assert.ok(gzipSync(text, { level: 9 }).length <= 6 * 1024, `${gzipSync(text, { level: 9 }).length} bytes packed`);
  const d = JSON.parse(text);
  assert.deepEqual(Object.keys(d).sort(), ['options', 'still', 'v'], 'no price, nothing else');
  assert.equal(d.v, 1);
  assert.ok(d.options.length >= 2 && d.options.length <= 8);
  for (const o of d.options) {
    assert.deepEqual(Object.keys(o).sort(), ['id', 'image', 'label']);
    assert.match(o.id, /^[\x21-\x7e]{1,32}$/);
    assert.ok(typeof o.label === 'string' && o.label.length >= 1 && o.label.length <= 40 && !/[<>&]/.test(o.label), o.label);
    picture(o.image, o.id);
  }
  picture(d.still, 'still');
});

test('#6934 the block\'s ids are the ones the client takes, under the game\'s own names', () => {
  const d = JSON.parse(BLOCKS[0]);
  assert.deepEqual(d.options.map((o) => o.id), W.ARENA_RPS.PICK_IDS);
  assert.deepEqual(d.options.map((o) => o.label), W.ARENA_RPS.MOVES);
});
