// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5399 (#1489 r41-find-hosting-3, fix of #4633 did not hold): an asset's `type` is signed by nobody, and every hosted game may list another
// game's public asset bytes under its own type. #4633 ranks the claims (TYPE_RANK: magic-checked binaries, then js, mjs, css, json, ...) so a
// generic txt/data/bin claim no longer displaces a page's type - but 'js' ranks above 'css' and 'json'. A hostile game whose client names an
// honest game's stylesheet (or JSON module) asset and lists it as `js` gets it served as text/javascript at /asset/<hash> on every seat hosting
// both; with x-content-type-options: nosniff the browser refuses the honest game's <link rel=stylesheet> (and a JSON module import needs
// application/json), so the honest game's hosted page breaks wherever the hostile game is installed.
// SAFE BEHAVIOUR: a game's asset is served under the type its own game lists for it whatever another game claims - a non-binary claim never
// turns a stylesheet or JSON file into a script.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { assetIndex, assetTypeOf } from '../src/hosted-client.js';

const sha = (b) => createHash('sha256').update(b).digest('hex');

test('#1489 r41-hosting-3: a hostile game\'s `js` claim does not serve an honest game\'s stylesheet or JSON as a script', () => {
  const dir = mkdtempSync(join(tmpdir(), 'r41-hosting-3-'));
  const css = Buffer.from('body{background:#111;color:#eee}.stake-confirm{display:block}');
  const json = Buffer.from('{"levels":[1,2,3]}');
  const files = {};
  for (const [name, b] of [['a.css', css], ['a.json', json]]) { writeFileSync(join(dir, name), b); files[name] = { hash: sha(b), url: pathToFileURL(join(dir, name)).href }; }
  const honest = { assets: new Map([[files['a.css'].hash, { ...files['a.css'], type: 'css' }], [files['a.json'].hash, { ...files['a.json'], type: 'json' }]]) };
  const hostile = { assets: new Map([[files['a.css'].hash, { ...files['a.css'], type: 'js' }], [files['a.json'].hash, { ...files['a.json'], type: 'js' }]]) };
  // honest alone: as listed
  const alone = assetIndex(() => [honest]);
  assert.equal(alone.file(files['a.css'].hash).type, 'text/css; charset=utf-8');
  assert.equal(alone.file(files['a.json'].hash).type, 'application/json');
  // both hosted, in either order
  for (const order of [[honest, hostile], [hostile, honest]]) {
    const idx = assetIndex(() => order);
    const c = idx.file(files['a.css'].hash), j = idx.file(files['a.json'].hash);
    console.log(`order ${order[0] === honest ? 'honest first' : 'hostile first'}: stylesheet served as ${c.type}, JSON served as ${j.type}`);
    assert.equal(c.type, 'text/css; charset=utf-8', 'the honest game\'s stylesheet is served as a script because another game claims it as js');
    assert.equal(j.type, 'application/json', 'the honest game\'s JSON is served as a script because another game claims it as js');
  }
});

test('#5399: what the browser asks for picks the type - a hostile css/json claim never breaks an honest script asked as a script', () => {
  const claims = new Set(['js', 'css', 'json']), head = Buffer.from('export const x = 1;');
  assert.equal(assetTypeOf(claims, head, 'script'), 'js');
  assert.equal(assetTypeOf(claims, head, 'worker'), 'js');
  assert.equal(assetTypeOf(claims, head, 'style'), 'css');
  assert.equal(assetTypeOf(claims, head, 'json'), 'json');
  assert.equal(assetTypeOf(claims, head, ''), 'css', 'no destination: never upgraded to a script');
  assert.equal(assetTypeOf(claims, head, 'hasOwnProperty'), 'css');
  assert.equal(assetTypeOf(new Set(['js']), head, 'style'), 'js', 'one game alone: its own type, as before');
  assert.equal(assetTypeOf(new Set(['js', 'txt']), head, 'style'), 'js', 'a generic claim still never displaces the page\'s type');
});
