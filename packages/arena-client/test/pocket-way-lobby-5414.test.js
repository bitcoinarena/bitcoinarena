// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5414: the lobby draws the wallet frame's note and its way back beside the wallet's sats - the page's real lines.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
function page(win) {
  const made = [], node = () => { const n = { id: '', kids: [], textContent: '', hidden: false, disabled: false, append(...k) { for (const c of k) { c.up = n; n.kids.push(c); } }, remove() { n.up.kids = n.up.kids.filter((c) => c !== n); n.up = null; } }; made.push(n); return n; };
  const heads = ['arena-wallet-bar', 'arena-money'].map((id) => Object.assign(node(), { id }));
  const doc = { createElement: node, getElementById: (id) => made.find((n) => n.id === id && (heads.includes(n) || n.up)) || null };
  const a = src.indexOf('    window.ARENA_PAINT_POCKET_WAY = (() => {'), b = src.indexOf('\n    })();\n', a); assert.ok(a > 0 && b > a, 'the page draws the way');
  new Function('window', 'document', src.slice(a, b + 10))(win, doc);
  return { paint: () => win.ARENA_PAINT_POCKET_WAY(), boxes: () => heads.map((h) => h.kids[0] || null) };
}
const tick = () => new Promise((ok) => setImmediate(ok));
const wallet = (answer, way = { go: 'home', label: 'x' }) => {
  const asked = [], win = { ARENA_POCKET_BALANCE: { ok: true, note: 'These 500 sat lie in an earlier federation', way } };
  win.ARENA_POCKET = { mount: { client: { place: (go) => { asked.push(go); return answer(); } } }, read: async () => {} };
  return { win, asked };
};

test('#5414 the note and one button by `way`, in both heads; a double tap asks once, the bar runs, the refusal is shown in the frame\'s words', async () => {
  let done; const { win, asked } = wallet(() => new Promise((ok) => { done = ok; })), p = page(win); p.paint(); p.paint();
  for (const el of p.boxes()) { assert.equal(el.words.textContent, 'These 500 sat lie in an earlier federation'); assert.equal(el.btn.textContent, "Back to today's games"); assert.equal(el.bar.hidden, true); }
  const [el] = p.boxes(); el.btn.onclick(); el.btn.onclick();
  assert.deepEqual(asked, ['home']); assert.equal(el.btn.disabled, true); assert.equal(el.bar.hidden, false);
  done({ ok: false, why: 'Sats of your last entry are still on their way' }); await tick(); await tick();
  assert.equal(el.words.textContent, 'Sats of your last entry are still on their way'); assert.equal(el.btn.disabled, false); assert.equal(el.bar.hidden, true);
});
test('#5414 an earlier federation as `way`: "Show these sats", place gets it', async () => {
  const { win, asked } = wallet(async () => ({ ok: true }), { go: 'ab'.repeat(32), label: 'x' }), p = page(win); p.paint();
  assert.equal(p.boxes()[0].btn.textContent, 'Show these sats'); p.boxes()[0].btn.onclick(); await tick(); await tick();
  assert.deepEqual(asked, ['ab'.repeat(32)]); assert.equal(p.boxes()[0].words.textContent, 'Done');
});
test('#5414 no `way` (an older frame), no pocket: nothing is drawn, nothing asked', () => {
  const { win, asked } = wallet(async () => ({ ok: true }), undefined), p = page(win);
  win.ARENA_POCKET_BALANCE.way = undefined; p.paint(); assert.deepEqual(p.boxes(), [null, null]);
  win.ARENA_POCKET_BALANCE.way = { go: 'home' }; p.paint(); assert.ok(p.boxes()[0]);
  win.ARENA_POCKET = null; p.paint(); assert.deepEqual(p.boxes(), [null, null]); assert.deepEqual(asked, []);
});
test('#5414 each balance read of the frame paints it', () => {
  assert.match(src, /onBalance: \(b\) => \{ window\.ARENA_POCKET_BALANCE = b; if \(window\.ARENA_PAINT_POCKET_WAY\) window\.ARENA_PAINT_POCKET_WAY\(\);/);
});
