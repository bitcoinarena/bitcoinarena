// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A GAME LINK STILL READS THE SEATS ("?game=<name> still reads the seat list (today any parameter skips daily.json)"). Since kanban
// #3968 the seats are the bootstrap hints' (§25A.3), not daily.json's: index.html's bootSearch is lifted out of the page by its text and run as it is.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pageFunction } from './page-script.js';

const PAGE = new URL('../../../src/arena-ui/index.html', import.meta.url);
import { readFileSync } from 'node:fs';
const TEXT = readFileSync(PAGE, 'utf8');
const SRC = `    const VIEW_ONLY_PARAMS = ['rps-demo', 'game', 'ref', 'feedback'];`;
const FN = (head) => { const at = TEXT.indexOf(head); return TEXT.slice(at, TEXT.indexOf('\n    }\n', at) + 6); };
const lift = (search, hints = { nodes: ['https://a.example'], reached: [], operators: 0, enough: false, asked: 0 }) => {
  let asked = 0;
  const location = { search, hostname: 'testnet.example' };
  const fetch = async () => { throw new Error('the lobby fetched something itself'); };
  const ARENACLIENT = { gatherHints: async () => { asked++; return hints; }, hintLobbySearch: (n) => `?nodes=${n.join(',')}`, localHostName: () => false };
  const window = { ARENA_BROWSER_STORE: () => ({ getItem: () => null }) };
  const body = pageFunction(PAGE, ['location', 'fetch', 'ARENACLIENT', 'window', 'console'], [SRC, FN('    function keptHints() {'), FN('    async function bootSearch() {')], ' return bootSearch;');
  return { run: () => body(location, fetch, ARENACLIENT, window, { log() {}, warn() {} })(), asked: () => asked };
};

test('?game=<name> reads the hints\' seats, as the bare root and ?rps-demo do; a link naming its own lobby does not', async () => {
  for (const q of ['', '?game=rock-paper-scissors', '?game=672415c8', '?rps-demo=all']) {
    const l = lift(q);
    assert.equal(await l.run(), '?nodes=https://a.example', q || '(bare)');
    assert.equal(l.asked(), 1);
  }
  // and a referral link (kanban #678): /?game=rock-paper-scissors&ref=<key> found no seat
  const ref = lift('?game=rock-paper-scissors&ref=023a27deba6f71278b777a1ab70e441ba896d34c1d9a3c12e8fbb8a1ae1e9445f6');
  assert.equal(await ref.run(), '?nodes=https://a.example', 'a referral link');
  assert.equal(ref.asked(), 1);
  const own = lift('?node=https://b.example,https://c.example&game=nextblock');
  assert.equal(await own.run(), null, 'a link that names its nodes is its own lobby');
  assert.equal(own.asked(), 0);
});
