// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4032 (feedback #624, UI 765): ALONE AT A ROCK PAPER SCISSORS TABLE WITH NOTHING PICKED, THE PAGE SAYS THAT THE MOVE STARTS THE ROUND
// AND DRAWS NO LOOPING COUNTDOWN. The table opens a new round every 8 s and nobody comes before this player picks (the opponent is called by
// the tap), so the client's "Waiting for other players..." and its Pick clock running 0:10 -> 0:02 and back, for ever, misled. index.html's
// aloneCalm, lifted, on a fake frame document: alone with the move buttons open -> body[data-arena-alone-idle], the clock hidden by its style,
// the new line in the presence card; a tap (buttons disabled) or an opponent at the table -> the client's own view again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pageFunction } from './page-script.js';

const PAGE = new URL('../../../src/arena-ui/index.html', import.meta.url);
const HTML = readFileSync(PAGE, 'utf8');
const START = '      function aloneCalm(fr) {';
const at = HTML.indexOf(START);
const SLICE = at < 0 ? null : HTML.slice(at, HTML.indexOf('\n      }\n', at) + 8);

// the few DOM calls aloneCalm makes, on a frame document whose client draws `view`
function frameDoc() {
  const view = { alone: true, buttonsOpen: true };
  const attrs = new Set(), head = [], byId = new Map();
  const mk = (tag) => ({ tagName: tag, className: '', textContent: '', id: '' });
  const box = { kids: [], appendChild(n) { this.kids.push(n); return n; },
    querySelector(sel) { return sel === 'small.arena-alone-note' ? this.kids.find((k) => k.className === 'arena-alone-note') || null : null; } };
  const small = { tagName: 'SMALL', parentNode: box, textContent: 'Waiting for other players...' };
  box.kids.push(small);
  const alone = { querySelector: (sel) => (sel === 'small' ? small : null) };
  const d = {
    head: { appendChild(n) { head.push(n); if (n.id) byId.set(n.id, n); return n; } },
    body: { hasAttribute: (a) => attrs.has(a), toggleAttribute: (a, on) => { if (on) attrs.add(a); else attrs.delete(a); } },
    getElementById: (id) => byId.get(id) || null,
    createElement: mk,
    querySelector: (sel) => {
      if (sel === '.presence.alone') return view.alone ? alone : null;
      if (sel === '.moves button:not([disabled])') return view.buttonsOpen ? {} : null;
      throw new Error('unexpected selector ' + sel);
    },
  };
  let observed = null;
  const contentWindow = { MutationObserver: class { constructor(cb) { this.cb = cb; } observe(target, opts) { observed = { target, opts, cb: this.cb }; } } };
  return { fr: { contentDocument: d, contentWindow }, view, attrs, head, box, redraw: () => observed.cb([]), observed: () => observed };
}

test('#4032 the page hands every head-to-head client frame to aloneCalm at its load', () => {
  assert.ok(SLICE, 'index.html has no aloneCalm: alone at an RPS table the client says "Waiting for other players" under a countdown that loops 0:10 -> 0:02 for ever');
  assert.match(HTML, /if \(game\.manifest && game\.manifest\.resultType === 3\) aloneCalm\(frame\);/);
});

test('#4032 alone with nothing picked: the move starts the round, no countdown; a tap or an opponent gives the client its view back', () => {
  assert.ok(SLICE, 'index.html has no aloneCalm');
  const window = { ARENA_OPPONENT_URL: 'https://bot.example/tap', ARENA_BOTS_ON: () => true };
  const aloneCalm = pageFunction(PAGE, ['window', 'MutationObserver', 'setInterval'], [SLICE], 'return aloneCalm;')(window, undefined, () => { throw new Error('no interval: the frame has an observer'); });
  const f = frameDoc();
  aloneCalm(f.fr);
  // the style: the clock not drawn and the client's own line replaced, only under the attribute
  assert.equal(f.head.length, 1);
  const css = f.head[0].textContent;
  assert.match(css, /body\[data-arena-alone-idle\] \.clock\{visibility:hidden!important\}/);
  assert.match(css, /body\[data-arena-alone-idle\] \.presence\.alone small:not\(\.arena-alone-note\)\{display:none!important\}/);
  assert.match(css, /^small\.arena-alone-note\{display:none\}/, 'the note is not shown outside the alone-and-idle state');
  // alone, buttons open
  assert.ok(f.attrs.has('data-arena-alone-idle'), 'alone with the move buttons open is the calm waiting state');
  const note = f.box.kids.find((k) => k.className === 'arena-alone-note');
  assert.ok(note, 'the presence card has the page\'s line');
  assert.equal(note.textContent, 'Your move starts the round: pick one and an opponent joins. No move, no stake.');
  const o = f.observed();
  assert.ok(o && o.opts.subtree && o.opts.childList, 'the client\'s every redraw is looked at');
  // eight seconds on, the table's next round: the client redraws, still alone - one note, the same state
  f.redraw();
  assert.equal(f.box.kids.filter((k) => k.className === 'arena-alone-note').length, 1);
  assert.ok(f.attrs.has('data-arena-alone-idle'));
  // the tap: the buttons are held, the round's clock runs again
  f.view.buttonsOpen = false; f.redraw();
  assert.ok(!f.attrs.has('data-arena-alone-idle'), 'after a pick the round\'s countdown is the client\'s again');
  // the next round, buttons open again, and an opponent at the table
  f.view.buttonsOpen = true; f.redraw();
  assert.ok(f.attrs.has('data-arena-alone-idle'));
  f.view.alone = false; f.redraw();
  assert.ok(!f.attrs.has('data-arena-alone-idle'), 'with an opponent here the client\'s countdown is shown');
  // a second load of the same frame document adds nothing
  aloneCalm(f.fr);
  assert.equal(f.head.length, 1);
  // with the Test bot off, no opponent is promised
  const g = frameDoc();
  const off = pageFunction(PAGE, ['window', 'MutationObserver', 'setInterval'], [SLICE], 'return aloneCalm;')({ ARENA_OPPONENT_URL: 'x', ARENA_BOTS_ON: () => false }, undefined, () => {});
  off(g.fr);
  assert.equal(g.box.kids.find((k) => k.className === 'arena-alone-note').textContent, 'Your move starts the round: pick one, and another player picks in the same round. No move, no stake.');
});
