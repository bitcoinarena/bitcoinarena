// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE PLAY PAGE REACHES ITS COMMITTEE WHERE THE SEATS ANSWER (kanban #4888, measured 2026-12-13 in Chrome on the second host: a paid Rock Paper
// Scissors round hosted at mseat4 said "Not played: no seat of the round serves the game the handoff names" - the play page's connect-src
// named only the census adverts, all one tailnet Funnel host, while the round's seats answer at their announced public addresses).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { playCsp } from '../src/hosted-client.js';

const SRC = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');

test('#4888 GET /play/ takes its peers from playPeersOf: the census adverts and every member\'s announced address', () => {
  assert.match(SRC, /peersOf: \(\) => playPeersOf\(rid\),/);
  const fn = SRC.slice(SRC.indexOf('function playPeersOf(rid)'), SRC.indexOf('function playPeersOf(rid)') + 900);
  assert.match(fn, /if \(e\.advert && e\.advert\.endpoint\) out\.add/);
  assert.match(fn, /const a = announced && announced\.get\(toHex\(e\.pubkey\)\);/);
});

test('#4888 the play policy names every peer origin, advert and announced', () => {
  const csp = playCsp({ origin: 'https://mseat4.testnet.bitcoinarena.io', client: Buffer.from('<html></html>'),
    peers: ['wss://seat-host.tail0000aa.ts.net/guardian-1', 'wss://seat1.testnet.bitcoinarena.io', 'wss://mseat2.testnet.bitcoinarena.io'] });
  const connect = csp.split('; ').find((d) => d.startsWith('connect-src'));
  for (const o of ['https://seat1.testnet.bitcoinarena.io', 'wss://seat1.testnet.bitcoinarena.io', 'https://mseat2.testnet.bitcoinarena.io', 'https://seat-host.tail0000aa.ts.net', 'https://mseat4.testnet.bitcoinarena.io'])
    assert.ok(connect.includes(o), `${o} in ${connect}`);
});
