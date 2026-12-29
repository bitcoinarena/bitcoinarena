// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6259 (measured on a test network 12-23, fresh browser, 500 KB/s: Up or Down showed the header and nothing else for about 9 s between the lobby and the game): a
// bar and words stand under the game's frame from the moment it is there, until the game has drawn itself, loaded or spoken.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const from = PAGE.indexOf('const frameCover = (name) => {'), to = PAGE.indexOf('let unbar = () => {}, uncover', from);

function doc() {
  const all = [], classes = new Set();
  const make = () => { const e = { id: '', kids: [], attrs: {}, textContent: '', className: '', appendChild(n) { this.kids.push(n); }, setAttribute(k, v) { this.attrs[k] = v; }, remove() { const i = all.indexOf(this); if (i >= 0) all.splice(i, 1); } }; return e; };
  const document = { createElement: make, getElementById: (id) => all.find((e) => e.id === id) || null, body: { appendChild: (e) => { all.push(e); } },
    documentElement: { classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c) } } };
  return { document, all, classes };
}

test('#6259 words and a running bar from the moment the frame is there; gone when the game is, and an old one\'s end does not take the new one', () => {
  assert.ok(from > 0 && to > from, 'the page draws nothing while the game\'s document loads');
  const d = doc();
  const frameCover = new Function('document', `${PAGE.slice(from, to)}return frameCover;`)(d.document);
  const off = frameCover('Bitcoin Up or Down');
  const [box] = d.all, [words, track] = box.kids;
  assert.deepEqual([box.id, words.textContent, track.className, track.attrs.role, track.kids.length], ['arena-frame-cover', 'Loading Bitcoin Up or Down …', 't', 'progressbar', 1]);
  assert.ok(d.classes.has('arena-frame-cover'), 'the frame is see-through while it lies there');
  off(); assert.equal(d.all.length, 0); assert.ok(!d.classes.has('arena-frame-cover'));
  const first = frameCover(''); assert.equal(d.all[0].kids[0].textContent, 'Loading your game …');
  const second = frameCover('Rock Paper Scissors'); assert.equal(d.all.length, 1);
  first(); assert.equal(d.all.length, 1, 'the earlier frame\'s end'); second(); assert.equal(d.all.length, 0);
});

test('#6259 the frame\'s load, its first word and leaving it take the bar away; under the frame, above the lobby', () => {
  assert.match(PAGE, /const done = \(\) => \{ uncover\(\); unbar\(\);/);
  assert.match(PAGE, /if \(event\.source === f\.contentWindow\) uncover\(\);/);
  assert.match(PAGE, /another address: the game's \*\/ \} uncover\(\); loaded = true; watch\.loaded\(\); setTimeout\(/);
  const z = (sel) => Number(new RegExp(`${sel} \\{[^}]*z-index: (\\d+)`).exec(PAGE)[1]);
  assert.ok(z('#arena-frame-cover') < z('#arena-play-frame'));
  assert.match(PAGE, /html\.arena-frame-cover #arena-play-frame, html\.arena-frame-cover #arena-play-wrap \{ background: transparent; \}/);
});

test('#6259 a game that does not come: the cover goes before the words are shown; back by the bar takes it too; it never catches a tap', () => {
  assert.match(PAGE, /window\.ARENA_PLAY_FRAME_END\(\);\s*card\('Your game did not load'/);
  assert.match(PAGE, /const leave = \(\) => \{[\s\S]{0,200}?done\(\);/);
  assert.match(PAGE, /#arena-frame-cover \{[^}]*pointer-events: none;/);
});
