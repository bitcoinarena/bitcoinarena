// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE NODE THE PLAYER CHOSE, NO SEARCH (kanban #4531, the owner 2026-12-13 17:06Z on his phone at seat4's /site/: "Finding the nodes …"
// sat long - "er hat doch schon eine Node ausgewaehlt"). Measured in Chrome at 390 px, login page -> seat6 /site/ (tree f7abff687): the
// app asked /bootstrap of the handed-over nodes, learned 55 (quick tunnels, tailnet and tn4 paths the seats' answers still name) and the
// games step asked /games of all 55 and waited for three quarters of them - 25 of them dead. On a node's /site/ with the login page's list
// the lobby is now that node and the nodes the login page verified: nothing asked before the lobby; the census adds the rest later.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { lobbyQuery } from '../src/lobby.js';
import { pageFunction } from './page-script.js';

const PAGE = new URL('../../../src/arena-ui/index.html', import.meta.url);
const TEXT = readFileSync(PAGE, 'utf8');
const VIEW = `    const VIEW_ONLY_PARAMS = ['rps-demo', 'game', 'ref', 'feedback'];`;
const sliceOf = (head) => { const at = TEXT.indexOf(head); assert.ok(at >= 0, head); return TEXT.slice(at, TEXT.indexOf('\n    }\n', at) + 6); };
const k64 = (c) => c.repeat(64);
const json = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, headers: new Map(), text: async () => JSON.stringify(body), json: async () => body });

async function boot({ pathname, stored, search = '' }) {
  const asked = [];
  const store = new Map(stored ? [['arena.nodes.testnet.2', JSON.stringify(stored)]] : []);
  const window = { ARENA_BROWSER_STORE: () => ({ getItem: (k) => store.get(k) || null }), ARENA_BOOTSTRAP_HINTS: ['https://c1.example', 'https://c2.example'] };
  const fetch = async (u) => {
    asked.push(String(u));
    const host = new URL(u).origin;
    // every node's /bootstrap names dead quick-tunnel addresses besides
    return json({ node: k64(String(asked.length % 10)), operator: 'op' + host, nodes: ['https://dead-one.trycloudflare.com', 'https://dead-two.trycloudflare.com'] });
  };
  const { gatherHints: g, hintLobbySearch: h } = await import('../src/bootstrap.js');
  const ARENACLIENT = { gatherHints: g, hintLobbySearch: h, localHostName: () => false };
  const location = { search, hostname: 'seat6.testnet.bitcoinarena.io', pathname, protocol: 'https:', origin: 'https://seat6.testnet.bitcoinarena.io' };
  const run = pageFunction(PAGE, ['location', 'fetch', 'ARENACLIENT', 'window', 'console'], [VIEW, sliceOf('    function keptHints() {'), sliceOf('    async function bootSearch() {')],
    ' return bootSearch;')(location, fetch, ARENACLIENT, window, { log() {}, warn() {} });
  const s = await run();
  return { s, asked, window };
}
const HANDED = [{ endpoint: 'https://seat1.testnet.bitcoinarena.io', node: k64('1') }, { endpoint: 'https://mseat2.testnet.bitcoinarena.io', node: k64('2') },
  { endpoint: 'https://seat6.testnet.bitcoinarena.io', node: k64('6') }];

test('#4531 on a node\'s /site/ with the login page\'s list the lobby is that node and the handed-over nodes - nothing asked before it', async () => {
  const { s, asked, window } = await boot({ pathname: '/site/', stored: HANDED });
  assert.deepEqual(asked, [], 'no /bootstrap, no hint asked');
  assert.deepEqual(lobbyQuery(s).nodes, ['https://seat6.testnet.bitcoinarena.io', 'https://seat1.testnet.bitcoinarena.io', 'https://mseat2.testnet.bitcoinarena.io']);
  assert.deepEqual(window.ARENA_BOOTSTRAP.from, ['handover']);
});

test('#4531 elsewhere, or with no list handed over, the hints are asked as before', async () => {
  const root = await boot({ pathname: '/', stored: HANDED });
  assert.ok(root.asked.length > 0, 'the bare root asks the hints');
  const bare = await boot({ pathname: '/site/', stored: null });
  assert.ok(bare.asked.length > 0, 'a /site/ with nothing handed over asks the hints');
  const link = await boot({ pathname: '/site/', stored: HANDED, search: '?node=https://x.example,https://y.example' });
  assert.equal(link.s, null, 'a link that names its nodes is its own lobby');
  // junk in the kept list is not taken: no https, no key, a path
  const junk = await boot({ pathname: '/site/', stored: [{ endpoint: 'http://seat1.testnet.bitcoinarena.io', node: k64('1') }, { endpoint: 'https://seat2.testnet.bitcoinarena.io/x', node: k64('2') }, 'https://seat3.testnet.bitcoinarena.io'] });
  assert.ok(junk.asked.length > 0, 'nothing usable handed over: the hints, as before');
});
