// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3935: the owner page shows every game - hosted yes/no with its switch, drawn for it or why not - and the share of rounds it misses.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { HostedGames } from '../dist/test/hosted-games.mjs';

const games = [
  { name: 'rock-paper-scissors', title: 'Rock Paper Scissors', app: 'rock-paper-scissors', hosted: true, newest: 14, share: 0.906, eligible: false, why: 'served here up to v14, but the advertisement the census reads names only v1-v5' },
  { name: 'nextblock', title: 'Tick Tock, Next Block', app: 'nextblock', hosted: true, newest: 8, share: 0.052, eligible: true, why: 'named' },
  { name: 'btc-updown-15m', title: 'Bitcoin Up or Down', app: 'btc-updown', hosted: false, newest: null, share: 0.042, eligible: false, why: 'not hosted: you took it out (Apps, Hosted)' }];
const apps = [{ id: 'nextblock', title: 'Tick Tock, Next Block', hosted: true }, { id: 'btc-updown', title: 'Bitcoin Up or Down', hosted: false }, { id: 'rock-paper-scissors', title: 'Rock Paper Scissors', hosted: true }, { id: 'chess', title: 'Chess', hosted: true }];
const warnings = [{ game: 'rock-paper-scissors', share: 0.906, urgent: true, says: 'Rock Paper Scissors is 91 % of the network\'s open rounds and this node is left out of all of them' }];

test('#3935 every game with its share, Hosted and its switch, drawn for it or why not; the red warning names the share missed', () => {
  const html = renderToStaticMarkup(React.createElement(HostedGames, { initial: { loaded: true, games, apps, warnings } }));
  assert.match(html, /<p class="err"><b>Missing 91 % of the rounds<\/b>/);
  assert.equal((html.match(/class="game-row"/g) || []).length, 4, 'the three games and the app with no game read yet');
  assert.match(html, /Rock Paper Scissors<span class="sub"> v14<\/span><\/td><td>91 %<\/td><td>yes <button[^>]*>Take out<\/button>/);
  assert.match(html, /Bitcoin Up or Down<\/td><td>4 %<\/td><td>no <button[^>]*>Host<\/button>/);
  assert.match(html, /names only v1-v5/);
  assert.match(html, /Chess<\/td><td>-<\/td><td>yes/);
});

test('#3935 the switch posts a signed { app, hosted } to /owner/apps', async () => {
  const sent = [];
  const c = new HostedGames({ api: { get: async (p) => (p === '/owner/standing' ? { games, warnings } : { releaseApps: apps }),
    post: async (p, b) => { sent.push([p, b]); return { ok: true, changed: true, restarting: true, apps }; }, signed: async (k, a) => ({ k, a }) } });
  c.setState = (u) => { Object.assign(c.state, typeof u === 'function' ? u(c.state) : u); };
  await c.componentDidMount();
  assert.equal(c.state.games.length, 3);
  await c.toggle('btc-updown', true);
  assert.deepEqual(sent, [['/owner/apps', { k: 'apps', a: { app: 'btc-updown', hosted: true } }]]);
  assert.match(c.state.said, /restarts/);
});
