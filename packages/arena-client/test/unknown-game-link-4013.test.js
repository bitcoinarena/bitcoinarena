// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4013 (feedback #617): ?game=orange-pill names no game of the nodes; the page fell through to the games screen with no word, the address
// still naming the game and the stage still on "Found the game's nodes ... loading the game". The page's chooseTheGame calls unknownGameNamed for a
// named game it did not find; unknownGameNamed, run on a small fake page, says which name, drops game= and clears the stage.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const HTML = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const CHOOSE = HTML.slice(HTML.indexOf('    async function chooseTheGame(nodes) {'), HTML.indexOf('if (!game && tiles.length > 1) {', HTML.indexOf('    async function chooseTheGame(nodes) {')));

test('chooseTheGame hands a named game it did not find to unknownGameNamed', () => {
  assert.match(CHOOSE, /if \(named && !game\) unknownGameNamed\(named\);\s*\n\s*if \(!game && tiles\.length === 1\)/);
});

test('unknownGameNamed says the name, drops game= and clears the stage', () => {
  const a = HTML.indexOf('    function unknownGameNamed(named) {'); assert.ok(a > 0, 'index.html holds unknownGameNamed');
  const SRC = HTML.slice(a, HTML.indexOf('\n    }\n', a) + 6);
  const said = new Map(); const stage = { id: 'stage' }, why = { id: 'why' };
  const doc = { title: 'Orange Pill', getElementById: (id) => (id === 'stage' ? stage : null), querySelector: (s) => (s === '#arena-games .why' ? why : null) };
  const loc = { search: '?game=orange-pill&x=1', pathname: '/', hash: '' }; let replaced = null;
  const win = { ArenaText: { say: (el, t) => said.set(el.id, t) } };
  new Function('window', 'document', 'location', 'history', 'console', `${SRC}\nunknownGameNamed('orange-pill');`)(win, doc, loc, { state: null, replaceState: (s, t, u) => { replaced = u; } }, { log() {} });
  assert.equal(replaced, '/?x=1');
  assert.equal(said.get('stage'), '');
  assert.match(said.get('why'), /No game called "orange-pill" is on the nodes/);
  assert.equal(doc.title, 'Bitcoin Arena');
});
