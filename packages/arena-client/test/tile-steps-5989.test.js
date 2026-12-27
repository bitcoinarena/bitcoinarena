// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5989: a tapped tile shows a bar of the steps its join has really done, not a turning ring.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextWindowWords as N } from '../src/handoff.js';
import { readFileSync as read5990 } from 'node:fs';
const PAGE5990 = read5990(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
import { readFileSync } from 'node:fs';
import { tileSteps, TILE_STEPS } from '../src/handoff.js';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const R = 'aa'.repeat(32), OTHER = 'bb'.repeat(32);

test('#5989 a step counts only once it is done, and only for the round tapped', () => {
  const at = (o) => tileSteps(o).done;
  assert.equal(at({}), 0);
  assert.equal(at({ tapped: R }), 1);
  assert.equal(at({ tapped: R, committee: OTHER }), 1, 'another round\'s committee is no step of this one');
  assert.equal(at({ tapped: R, committee: R, join: { round: R, state: 'joining', stage: '' } }), 2);
  assert.equal(at({ tapped: R, committee: R, join: { round: R, state: 'hosted', stage: 'handing the round to its node' } }), 2, 'no node found yet');
  assert.equal(at({ tapped: R, committee: R, join: { round: R, state: 'hosted', stage: 'hosted by node aabbccdd' } }), 3);
  assert.equal(at({ tapped: R, committee: R, join: { round: OTHER, state: 'hosted', stage: 'hosted by node aabbccdd' } }), 2);
  assert.deepEqual(tileSteps({}), { done: 0, of: TILE_STEPS.length, words: TILE_STEPS[0] });
});

test('#5989 the page draws the bar from those steps; the ring is gone', () => {
  assert.doesNotMatch(PAGE, /arena-tile-spin/);
  const f = PAGE.slice(PAGE.indexOf('function tileState(game,'), PAGE.indexOf('    function hostedGameLobby(game) {'));
  assert.match(f, /100 \* done \/ of/);
});
test('#5990 Up or Down tapped right before its window ends: the tile says how long the window lasts and that the next one starts by itself', () => {
  const t = 1800000000000; assert.equal(N(  [t + 36000, t + 936000, t - 5], t), 'This window closes in 40 s, too soon for an order. The next one starts by itself after that.'); assert.equal(N([t + 34900], t), 'This window closes in 35 s, too soon for an order. The next one starts by itself after that.');
  assert.equal(N([t - 1, t + 899000], t), 'The next window is opening. It starts by itself.'); assert.equal(N([], t), null); assert.equal(N(null, t), null);
  assert.match(PAGE5990, /wait: wait \? \(market && !\/wallet\|sats\/i\.test\(/, 'a wallet that is not ready says its own words');
});
test('#6910 a refusal that a tap cannot mend does not ask for one', async () => {
  const { tileWords } = await import('../src/handoff.js'), of = (note) => tileWords({ asked: true, note }).words; assert.equal(of('This browser does not keep the game\'s files. Open the game in a normal window, or free some storage and reload this page.'), 'This browser does not keep the game\'s files. Open the game in a normal window, or free some storage and reload this page.'); assert.match(of('the round is full'), /Tap to try again\.$/);
});

test('#6259 the tile\'s bar never stands empty: with no step done a stripe runs, from the first one on it shows the share', () => {
  const made = () => { const attrs = {}; return { attrs, kids: [], style: {}, dataset: {}, hidden: false, className: '', textContent: '', append(...n) { this.kids.push(...n); },
    get firstChild() { return this.kids[0]; }, get lastChild() { return this.kids[this.kids.length - 1]; }, remove() {},
    setAttribute: (k, v) => { attrs[k] = v; }, removeAttribute: (k) => { delete attrs[k]; } }; };
  const tile = made(); tile.classList = { toggle() {} }; tile.querySelector = () => tile.kids[0] || null;
  const made2 = () => { const e = made(); e.classList = { toggle() {} }; return e; };
  const tileState = new Function('tileOf', 'document', PAGE.slice(PAGE.indexOf('function tileState(game,'), PAGE.indexOf('    // THE GAME\'S SCRIPTS START WITH THE TAP')) + '\nreturn tileState;')(
    () => tile, { createElement: made2 });
  tileState({}, { words: 'Finding the open round', done: 0, of: 4, busy: true });
  const bar = tile.kids[0].lastChild;
  assert.deepEqual([bar.className, bar.attrs['aria-valuenow'], bar.firstChild.style.width, bar.hidden], ['arena-tile-bar unknown', undefined, '', false]);
  tileState({}, { words: 'Joining', done: 1, of: 4, busy: true });
  assert.deepEqual([bar.className, bar.attrs['aria-valuenow'], bar.firstChild.style.width], ['arena-tile-bar', '1', '25%']);
  assert.match(PAGE, /#arena-games \.arena-tile-bar\.unknown i \{ width: 30%; animation: arena-wait-run 1\.4s linear infinite; \}/);
});

test('#6259 a wait with no share has the running bar, a refusal none', () => {
  const made = () => { const attrs = {}; const e = { attrs, kids: [], style: {}, dataset: {}, hidden: false, className: '', textContent: '', append(...n) { this.kids.push(...n); },
    get firstChild() { return this.kids[0]; }, get lastChild() { return this.kids[this.kids.length - 1]; }, remove() {}, classList: { toggle() {} },
    setAttribute: (k, v) => { attrs[k] = v; }, removeAttribute: (k) => { delete attrs[k]; } }; return e; };
  const tile = made(); tile.querySelector = () => tile.kids[0] || null;
  const tileState = new Function('tileOf', 'document', PAGE.slice(PAGE.indexOf('function tileState(game,'), PAGE.indexOf('    // THE GAME\'S SCRIPTS START WITH THE TAP')) + '\nreturn tileState;')(() => tile, { createElement: made });
  tileState({}, { words: 'You join the next one by yourself.', done: null, of: 0, busy: true });
  const bar = tile.kids[0].lastChild;
  assert.deepEqual([bar.hidden, bar.className, bar.attrs['aria-valuenow'], bar.firstChild.style.width], [false, 'arena-tile-bar unknown', undefined, '']);
  tileState({}, { words: 'Could not start. Tap to try again.', done: null, of: 0, busy: false, bad: true }); assert.equal(bar.hidden, true);
});
