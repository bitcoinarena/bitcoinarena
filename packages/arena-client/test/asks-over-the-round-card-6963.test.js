// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// EVERY WINDOW THAT ASKS THE PLAYER SOMETHING WHILE THE ROUND'S CARD HAS NO BUTTON LIES OVER THAT CARD (kanban #6962, #6963): "Entering your round"
// (#arena-hosted) covers the whole window, and a question under it can not be answered. Read from the page's own style rules.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const BARE = 'body:has(> #arena-hosted.show):not(:has(> #arena-hosted.show button)) ';
const CARD = Number(/#arena-hosted \{ position: fixed;[^}]*?z-index: (\d+)/.exec(PAGE)[1]);
// id -> the level its rule gives it while the card has no button (undefined: none)
const LIFTED = new Map();
for (const line of PAGE.split('\n').map((x) => x.trim()).filter((x) => x.startsWith(BARE))) {
  const at = /z-index: (\d+) !important/.exec(line); if (!at) continue;
  for (const m of line.slice(BARE.length, line.indexOf('{')).matchAll(/#(arena-[a-z-]+)/g)) LIFTED.set(m[1], Number(at[1]));
}
const QUESTIONS = [...new Set([...PAGE.matchAll(/ARENA_ASK_IN_REACT\('(arena-[a-z-]+)'/g)].map((m) => m[1]))];

test('#6963 the questions of a join lie over the round\'s card, and over the money window', () => {
  assert.deepEqual(QUESTIONS.sort(), ['arena-fed-confirm', 'arena-warn-confirm'], 'another question box: lift it too');
  for (const id of ['arena-deposit', ...QUESTIONS, 'arena-open-move', 'arena-pocket-connect']) {
    assert.ok(PAGE.includes(`'${id}'`) || PAGE.includes(`id="${id}"`) || PAGE.includes(`#${id}`), `${id} is not in the page`);
    assert.ok(LIFTED.get(id) > CARD, `${id} lies under the round's card (${LIFTED.get(id)} against ${CARD})`);
  }
  for (const id of QUESTIONS) assert.ok(LIFTED.get(id) > LIFTED.get('arena-deposit'), `${id} lies under the deposit window`);
});
test('#6963 a card with a button stays on top: no rule lifts a window over it', () => {
  const lifting = PAGE.split('\n').filter((x) => /#arena-hosted\.show/.test(x) && /z-index/.test(x));
  assert.ok(lifting.length >= 2);
  for (const line of lifting) assert.ok(line.trim().startsWith(BARE), line.trim().slice(0, 120));
});
