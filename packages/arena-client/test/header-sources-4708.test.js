// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4708 (live 2026-12-12 05:4xZ): a free NB v11 Play was refused "no proven endpoint: no chain: only 0 of 4 providers gave a chain" - the
// four header sources drawn at random from the lobby's 59 nodes were all quick tunnels (*.trycloudflare.com) that no longer resolve. The draw
// takes a node at a stable address first; a quick tunnel only when there are too few others.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { headerSources, isBuiltIn, KNOWN_SOURCES_ASKED } from '../src/headers.js';

// kanban #7064: a draw holds two built-in sources beside the listed ones; `listed` is the draw without them, in the same order
const listed = (got) => got.filter((u) => !isBuiltIn(u));
const builtIn = (got) => got.length - listed(got).length;

const quick = Array.from({ length: 40 }, (_, i) => `https://dead-tunnel-${i}.trycloudflare.com`);
const seats = Array.from({ length: 7 }, (_, i) => `https://seat${i + 1}.testnet.example.org`);

const lan = ['http://10.0.0.65:8001', 'http://127.0.0.1:8002', 'https://seat-host.tail0000aa.ts.net/guardian-3', 'http://10.0.0.5:9000', 'http://172.20.1.1:80'];
test('#4708 header sources: public stable addresses first, then quick tunnels, private and tailnet addresses last', () => {
  for (let k = 0; k < 50; k++) {
    const got = headerSources([...quick, ...lan, ...seats].sort(() => Math.random() - 0.5));
    assert.ok(listed(got).every((u) => seats.includes(u)), `drew ${got.join(', ')}`);
    assert.equal(builtIn(got), KNOWN_SOURCES_ASKED);
    assert.equal(got.length, 4);
  }
  const onlyLanAndOne = headerSources([...lan, seats[0]]);
  assert.equal(listed(onlyLanAndOne)[0], seats[0]);
  assert.equal(builtIn(onlyLanAndOne), KNOWN_SOURCES_ASKED);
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

// kanban #4708 (owner's playtest 2026-12-12 ~09:53 local, arena-verify.github.io): "only 0 of 4 providers gave a chain ...; the other 41 seat(s):
// only 1 of 41" - the four drawn were dead tunnels at public names, the seats came only in the rest, 41 reads at once, each aborted at 10 s.
import { preferHeaderSources, QUICK_TUNNEL } from '../src/headers.js';
import { agreedChainFor, HEADER_TURNS } from '../src/committee.js';
import { NETWORK_ID_TESTNET4 } from '../../arena-protocol/src/genesis-ids.js';

const deadPublic = ['https://gone-overjoyed-banjo.ngrok-free.dev', 'https://vicyl-2a04.free.pinggy.net', 'https://923cd820c36914.app.lhr.life', 'https://x.loca.lt'];
const tailnet = Array.from({ length: 14 }, (_, i) => `wss://seat-host.tail0000aa.ts.net/guardian-${i + 1}`);

test('#4708 every quick tunnel service and tailnet names are left out when two other sources are there', () => {
  for (const u of deadPublic) assert.ok(QUICK_TUNNEL.test(new URL(u).hostname), u);
  for (let k = 0; k < 50; k++) {
    const got = headerSources([...deadPublic, ...quick, ...tailnet, ...seats.slice(0, 2)].sort(() => Math.random() - 0.5), { prefer: new Set() });
    assert.deepEqual(listed(got).sort(), seats.slice(0, 2).sort(), `drew ${got.join(', ')}`);
    assert.equal(builtIn(got), KNOWN_SOURCES_ASKED);
  }
  // a devnet of local nodes: nothing else there, so they are kept
  assert.equal(headerSources(lan, { prefer: new Set() }).length >= 2, true);
});

test('#4708 the addresses this page verified a node key at are asked first', () => {
  const other = Array.from({ length: 20 }, (_, i) => `https://node${i}.example.net`);
  preferHeaderSources(seats.slice(3, 7).map((endpoint) => ({ endpoint })));
  try {
    for (let k = 0; k < 50; k++) {
      const got = headerSources([...other, ...seats].sort(() => Math.random() - 0.5));
      // two of the four places go to the built-in ones; the other two are verified ones, never one of the twenty others
      assert.equal(listed(got).length, 2, `drew ${got.join(', ')}`);
      assert.ok(listed(got).every((u) => seats.slice(3, 7).includes(u)), `drew ${got.join(', ')}`);
      assert.equal(builtIn(got), KNOWN_SOURCES_ASKED);
    }
  } finally { preferHeaderSources([]); }
});

test('#4708 after the first four fail, the other seats are asked a few at a time, never all at once', async () => {
  let open = 0, most = 0, asked = 0;
  const fetcher = async () => { asked++; open++; most = Math.max(most, open); await new Promise((r) => setTimeout(r, 5)); open--; throw new Error('down'); };
  const nodes = Array.from({ length: 40 }, (_, i) => `https://s${i}.example.org`);
  const contract = { networkId: NETWORK_ID_TESTNET4, censusHeight: 100, committeeTimeMs: 1n };
  const got = await agreedChainFor(contract, nodes, { fetcher, nowMs: Date.now() + 1e9 });
  assert.equal(got.ok, false);
  assert.ok(most <= 8, `${most} header reads at once`);   // one turn of four (a read may retry once)
  assert.ok(asked >= 4 * (1 + HEADER_TURNS) && asked <= 2 * 4 * (1 + HEADER_TURNS), `${asked} reads`);
});
