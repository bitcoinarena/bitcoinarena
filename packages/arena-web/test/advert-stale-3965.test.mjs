// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3965: the owner area's banners - the stale advertisement red with "Refresh now", the wallet below the fee reserve yellow with the
// address, the stopped updater yellow - read from GET /owner/standing every 5 min.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { OwnerArea } from '../dist/test/owner-area.mjs';

const base = { node: 'ab'.repeat(32), owner: 'cd'.repeat(32), claimedAtMs: Date.UTC(2026, 9, 21), guardian: false, how: 'words', games: [], hasDevs: false,
  onShowWords: () => [], onForget() {}, signManifest: () => ({}) };
const html = (p) => { const m = new OwnerArea({ ...base, ...p }); return renderToStaticMarkup(m.render()); };

test('red with a Refresh now button; yellow with the address; the answer under it', () => {
  const h = html({ alerts: [
    { title: 'Your node\'s advertisement is stale', says: 'it does not name Rock Paper Scissors', action: { label: 'Refresh now', run() {} }, said: 'Sent: ab.' },
    { title: 'Your node wallet is below its fee reserve', says: 'Your node wallet holds 5,000 sat', address: 'tb1qdep', level: 'warn' }] });
  assert.match(h, /<div class="card alert-bad" role="alert"><p class="err"><b>Your node&#x27;s advertisement is stale<\/b>: it does not name Rock Paper Scissors<\/p><p><button>Refresh now<\/button><\/p><p class="sub">Sent: ab\.<\/p><\/div>/);
  assert.match(h, /<div class="card alert-warn" role="alert"><p><b>Your node wallet is below its fee reserve<\/b>/);
  assert.match(h, /<p class="mono">tb1qdep /);
  assert.match(html({ alerts: [{ title: 't', says: 's', action: { label: 'Refresh now', run() {}, busy: true } }] }), /<button disabled="">Refreshing…<\/button>/);
});

test('the owner page builds the banners from the standing and posts the signed refresh', () => {
  const page = readFileSync(new URL('../../arena-node/pages/owner.html', import.meta.url), 'utf8');
  assert.match(page, /await post\('\/owner\/advert-refresh', signed\('advert-refresh', \{\}\)\)/);
  assert.match(page, /stale = st && st\.advertStale, funds = st && st\.advertFunds, upd = st && st\.autoUpdate/);
  assert.match(page, /action: \{ label: 'Refresh now', run: advertRefreshNow, busy: refreshBusy \}/);
  assert.match(page, /\.alert-warn\{/);
  assert.match(page, /unpaidWatch\(\); setInterval\(unpaidWatch, 300000\);/);
});
