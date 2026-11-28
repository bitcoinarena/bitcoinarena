// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3936: an advertisement update the node wallet cannot pay is a red banner over every section of the owner area, with the address;
// the bond step names the fee reserve the bond leaves in the wallet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { OwnerArea } from '../dist/test/owner-area.mjs';

const base = { node: 'ab'.repeat(32), owner: 'cd'.repeat(32), claimedAtMs: Date.UTC(2026, 9, 21), guardian: false, how: 'words', games: [], hasDevs: false,
  onShowWords: () => [], onForget() {}, signManifest: () => ({}) };
const html = (p) => { const m = new OwnerArea({ ...base, ...p }); return renderToStaticMarkup(m.render()); };

test('the red banner: over every section, its words and the address with a copy button; none without alerts', () => {
  const addr = 'tb1pf8xjk4hssqpyrc87v78vnfhl6xc04k58sxn929xyecan5fjy3m0qxsm3qh';
  const h = html({ alerts: [{ title: 'Your node wallet cannot pay its advertisement update', says: 'Your node is not eligible for 90 % of the rounds until you send 10,000 sat to ' + addr, address: addr }] });
  const at = h.indexOf('alert-bad'), first = h.indexOf('<section');
  assert.ok(at > 0 && at < first, 'above the sections');
  assert.match(h, /<div class="card alert-bad" role="alert"><p class="err"><b>Your node wallet cannot pay its advertisement update<\/b>: Your node is not eligible for 90 % of the rounds/);
  assert.match(h, new RegExp(`<p class="mono">${addr} `));
  assert.doesNotMatch(html({}), /alert-bad/);
});

test('the owner page reads the standing for it every 5 minutes; the bond step names the fee reserve', () => {
  const page = readFileSync(new URL('../../arena-node/pages/owner.html', import.meta.url), 'utf8');
  assert.match(page, /unpaidWatch\(\); setInterval\(unpaidWatch, 300000\);/);
  assert.match(page, /need\('advert-unpaid', w \? 'bad'/);
  const steps = readFileSync(new URL('../src/installer/FinishSteps.jsx', import.meta.url), 'utf8');
  assert.match(steps, /updates: 'fee reserve'/);
});
