// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4708 (live 2026-12-12 08:3xZ, Chrome on a test machine via arena-verify.github.io): the app framed by the login page on its own directory
// said "bootstrap: 0 node(s) of 0 operator(s) answered, 42 known" and "no games answered after 8 tries" - a fresh browser keeps no nodes,
// the compiled hints are tunnels and tailnet names that browser cannot reach, and the page's own origin serves no /bootstrap. The node the
// login page picked and checked (its app-config, handed in the boot) is the app's first hint.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { hintOf } from '../src/bootstrap.js';

const html = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const at = html.indexOf('function keptHints()');
const body = html.slice(at, html.indexOf('\n    }\n', at) + 6);
const kept = (win, location = { pathname: '/index.html', protocol: 'https:', origin: 'https://login.example' }) => vm.runInNewContext(`(() => { ${body} return keptHints(); })()`, { window: win, JSON, Array, String, location });
const store = (o = {}) => () => ({ getItem: (k) => o[k] ?? null });

test('#4708 the framed app asks the login page\'s picked node first', () => {
  assert.ok(at > 0);
  const out = kept({ ARENA_BROWSER_STORE: store(), ARENA_FRAME: { config: { endpoint: 'wss://seat6.testnet.bitcoinarena.io', node: 'ab'.repeat(32) } } });
  assert.equal(out.length, 1);
  const h = hintOf(out[0]);
  assert.equal(h && h.endpoint, 'https://seat6.testnet.bitcoinarena.io');
  assert.equal(h.node, 'ab'.repeat(32));
});

test('#4708 kept nodes still count; no frame, no extra hint', () => {
  const out = kept({ ARENA_BROWSER_STORE: store({ 'arena.nodes.lobby.2': JSON.stringify(['https://seat1.testnet.bitcoinarena.io']) }) });
  assert.equal(JSON.stringify(out), JSON.stringify(['https://seat1.testnet.bitcoinarena.io']));
  const both = kept({ ARENA_BROWSER_STORE: store({ 'arena.nodes.lobby.2': JSON.stringify(['https://seat1.testnet.bitcoinarena.io']) }), ARENA_FRAME: { config: { endpoint: 'wss://seat6.testnet.bitcoinarena.io' } } });
  assert.equal(both.length, 2);
});

test('#4708 on a node\'s own /site/ the node itself is a hint', () => {
  const out = kept({ ARENA_BROWSER_STORE: store() }, { pathname: '/site/', protocol: 'https:', origin: 'https://seat6.testnet.bitcoinarena.io' });
  assert.equal(JSON.stringify(out), JSON.stringify(['https://seat6.testnet.bitcoinarena.io']));
});
