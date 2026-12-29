// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3793 (feedback #541, #615): the Orange Pill Run lobby tile said '1 rounds' next to its players; the node games' tiles say '1 round'
// (title '1 live round'). The page's own setChip/fillOprChips, run on small fake chips.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const HTML = readFileSync(new URL('../../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const a = HTML.indexOf('              const setChip = (x, n, word'); assert.ok(a > 0, 'index.html holds the OPR setChip');
const b = HTML.indexOf("setChip(ch[1]", a); const end = HTML.indexOf('};', b) + 2;
const SRC = HTML.slice(a, end);
const chip = () => { const w = { textContent: '' }; const attrs = {}; return { w, attrs, title: '', textContent: '', querySelector: (s) => (s === '.word' ? w : null),
  appendChild() {}, setAttribute: (k, v) => { attrs[k] = v; }, classList: { toggle() {} } }; };
const fill = new Function('document', `${SRC}\nreturn fillOprChips;`)({ createTextNode: (t) => ({ t }) });

test('one open round and one player read singular, as the node tiles', () => {
  const ch = [chip(), chip()]; fill(ch, { players: 1, phase: 'open' });
  assert.equal(ch[0].w.textContent, ' player'); assert.equal(ch[0].title, '1 player');
  assert.equal(ch[1].w.textContent, ' round'); assert.equal(ch[1].title, '1 live round'); assert.equal(ch[1].attrs['aria-label'], '1 live round');
});
test('seven players and no open round read plural', () => {
  const ch = [chip(), chip()]; fill(ch, { players: 7, phase: 'closed' });
  assert.equal(ch[0].w.textContent, ' players'); assert.equal(ch[1].w.textContent, ' rounds'); assert.equal(ch[1].title, '0 live rounds');
});
