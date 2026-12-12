// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4708 (live 2026-12-12 05:4xZ): a free NB v11 Play was refused "no proven endpoint: no chain: only 0 of 4 providers gave a chain" - the
// four header sources drawn at random from the lobby's 59 nodes were all quick tunnels (*.trycloudflare.com) that no longer resolve. The draw
// takes a node at a stable address first; a quick tunnel only when there are too few others.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { headerSources } from '../src/headers.js';

const quick = Array.from({ length: 40 }, (_, i) => `https://dead-tunnel-${i}.trycloudflare.com`);
const seats = Array.from({ length: 7 }, (_, i) => `https://seat${i + 1}.testnet.example.org`);

const lan = ['http://192.168.1.65:31221', 'http://127.0.0.1:31231', 'https://beelink.tail1723e2.ts.net/guardian-3', 'http://10.0.0.5:9000', 'http://172.20.1.1:80'];
test('#4708 header sources: public stable addresses first, then quick tunnels, private and tailnet addresses last', () => {
  for (let k = 0; k < 50; k++) {
    const got = headerSources([...quick, ...lan, ...seats].sort(() => Math.random() - 0.5));
    assert.ok(got.every((u) => seats.includes(u)), `drew ${got.join(', ')}`);
  }
  const onlyLanAndOne = headerSources([...lan, seats[0]]);
  assert.equal(onlyLanAndOne[0], seats[0]);
});

test('#4708 header sources: nodes at stable addresses before quick tunnels, whatever the draw', () => {
  for (let k = 0; k < 50; k++) {
    const got = headerSources([...quick, ...seats].sort(() => Math.random() - 0.5));
    assert.ok(got.length >= 2);
    assert.ok(got.every((u) => !/trycloudflare\.com/.test(u)), `drew a quick tunnel while ${seats.length} seats were there: ${got.join(', ')}`);
  }
  // only quick tunnels and one seat: the seat and quick tunnels to make up the count
  const few = headerSources([...quick.slice(0, 5), seats[0]]);
  assert.ok(few.includes(seats[0]));
  assert.ok(few.length >= 2);
});
