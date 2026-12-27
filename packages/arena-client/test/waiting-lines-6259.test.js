// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6259: every sentence with which the page says it waits gets a running line, wherever it stands; a shortened id and a label get none, and nothing that has its own bar.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const from = PAGE.indexOf('    (() => {\n      // THE WAITS BY NAME'), to = PAGE.indexOf('    // end of the waiting lines', from);

function run(body) {
  const window = {}; let seen = null;
  const document = { body };
  new Function('window', 'document', 'MutationObserver', PAGE.slice(from, to))(window, document, class { constructor(f) { seen = f; } observe() {} });
  return { window, mutate: (list) => seen(list) };
}
const el = (text, inOwnBar = false) => { const attrs = new Set(); const e = { nodeType: 1, childNodes: [{ nodeType: 3, nodeValue: text }], closest: () => (inOwnBar ? e : null), querySelectorAll: () => [],
  hasAttribute: (k) => attrs.has(k), toggleAttribute: (k, on) => { if (on) attrs.add(k); else attrs.delete(k); }, attrs }; return e; };

test('#6259 the page\'s waiting sentences are told from shortened ids and labels', () => {
  assert.ok(from > 0 && to > from, 'a waiting sentence outside a tile and the header stands still');
  const { window } = run(el(''));
  // every name stands in the page: a sentence renamed loses its line, and this says so
  const list = (n) => [...PAGE.slice(PAGE.indexOf(`const ${n} = [`)).split('];')[0].matchAll(/'([^']+)'/g)].map((m) => m[1].replace(/\s*\\u2026$/, ''));
  for (const n of [...list('WAITS'), ...list('WAITS_WITHIN')]) assert.ok(PAGE.split(n).length > 2, `no sentence of the page reads "${n}"`);
  for (const s of ['Asking the round\'s game nodes one by one, in the order the draw gave them …', 'Looking for the game\'s nodes … (try 2 of 5)', '1,000 test sats are on their way to your wallet …', 'Asking Alice’s Lightning address …',
    'Loading your wallet …', 'Reading your Nostr profile…', 'Opening your wallet and making the invoice … (the first time takes up to 20 s)', 'Waiting for your game …', 'One moment …',
    'Still looking for a game node of your round …', 'Locking your stake … ', 'Your wallet is made and kept on Nostr - opening it…', 'Room made, reading your wallet again …', 'When it is paid back is read from the chain …',
    'Rescanning… asking the seats', 'Asking the nodes …', 'Placing your order …', 'Sending …', 'Sending the screenshot …']) assert.ok(window.ARENA_WAITING_TEXT(s), s);
  for (const s of ['Takes for ever and then the …', 'Waiting… said my friend', 'node 3f2a9c1b…', 'This round is still open at node 3f2a9c1b…', 'More… (12)', 'Or paste another publisher\'s string (arena-publisher:…)', 'nostr+walletconnect://…', '…', 'Your stake is back.', 'You won: 198 sat payout', ''])
    assert.equal(window.ARENA_WAITING_TEXT(s), false, s);
});

test('#6259 a line is marked as it appears and unmarked when it changes; not one inside a place with its own bar', () => {
  const line = el('Loading your wallet …'), tile = el('Entering the round …', true), body = el('');
  body.querySelectorAll = () => [line, tile];
  const { mutate } = run(body);
  assert.deepEqual([line.attrs.has('data-waiting'), tile.attrs.has('data-waiting')], [true, false]);
  line.childNodes[0].nodeValue = 'Your wallet is open.';
  mutate([{ type: 'characterData', target: { parentElement: line } }]);
  assert.equal(line.attrs.has('data-waiting'), false);
  const added = el('Sending …');
  mutate([{ type: 'childList', target: body, addedNodes: [added] }]);
  assert.ok(added.attrs.has('data-waiting'));
  // the line is the element's own background: no box is added, nothing moves when a wait begins or ends
  assert.match(PAGE, /\[data-waiting\] \{ background-image: linear-gradient/);
  assert.doesNotMatch(PAGE, /\[data-waiting\]::after/);
  for (const own of ['#boot', 'button', '.fb-row', '.arena-tile-steps', '#arena-load', '.arena-wait']) assert.match(PAGE, new RegExp(`const OWN_BAR = '[^']*${own.replace('.', '\\.')}[,']`), own);
});
