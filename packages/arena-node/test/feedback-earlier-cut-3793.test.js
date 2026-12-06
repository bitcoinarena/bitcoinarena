// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #3793, FEEDBACK #539: the feedback admin's "Earlier reports by this player" showed each report's first 100 characters with no mark. A
// report quoting the Up/Down line "Placing your order … your sats are being moved into this game's federation - joining once they are there"
// read "... joining once they are t" and was triaged as the page cutting its own text mid-word (the page hands the line on whole). The line of
// the admin page is run against a report of that line: a cut is marked with "…", and the whole report is its tooltip.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const HTML = readFileSync(new URL('../../../src/website/www/feedback-admin/index.html', import.meta.url), 'utf8');
const LINE = HTML.split('\n').findIndex((l) => l.includes('Earlier reports by this player'));

function earlier(happened) {
  const lines = HTML.split('\n');
  let src = lines[LINE];
  for (let i = LINE + 1; i < lines.length && !/^\s*\$\('dlg'\)/.test(lines[i]); i++) src += '\n' + lines[i];
  const made = [];
  const el = (tag, props = {}) => { made.push(props); return props; };
  const d = { append: () => {} };
  new Function('j', 'd', 'el', 'when', src)({ earlier: [{ receivedMs: 0, state: 'closed', happened }] }, d, el, () => 'then');
  return made.find((p) => p.cls === 'dim');
}

test('feedback #539: a report longer than 100 characters is marked as cut, and its whole text is the tooltip', () => {
  const said = 'Placing your order … your sats are being moved into this game\'s federation - joining once they are there';
  const row = earlier(said);
  assert.equal(row.text, 'then · closed · Placing your order … your sats are being moved into this game\'s federation - joining once they are t…');
  assert.equal(row.title, said);
});

test('a short report is shown whole, with no mark', () => {
  assert.equal(earlier('the price differs').text, 'then · closed · the price differs');
});
