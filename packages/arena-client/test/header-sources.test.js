// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE CHAIN FROM A FEW SOURCES, NOT FROM EVERY SEAT (2026-10-16: "Lower the amount of concurrent connections
// and network load"; measured on preview UI 153: every PLAY read /headers (218800 bytes) from all 14 seats at once, and a busy tab
// had none of the 14 inside 10 s - "no chain: only 0 of 14 providers gave a chain")
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { headerSources, HEADER_SOURCES_ASKED } from '../src/join.js';
import { isBuiltIn, KNOWN_SOURCES_ASKED } from '../src/headers.js';

// kanban #7064: a draw holds two built-in sources beside the listed ones; `listed` is the draw without them, in the same order
const listed = (got) => got.filter((u) => !isBuiltIn(u));
const builtIn = (got) => got.length - listed(got).length;
const seats = [...Array.from({ length: 7 }, (_, i) => `https://tn4.example/guardian-${i + 1}`), ...Array.from({ length: 7 }, (_, i) => `https://tn4.example/fed2-${i + 1}/`)];

test('a join asks HEADER_SOURCES_ASKED distinct sources of the fourteen, not all of them', () => {
  const got = headerSources(seats);
  assert.equal(HEADER_SOURCES_ASKED, 4);
  assert.equal(got.length, 4);
  assert.equal(new Set(got).size, 4);
  assert.equal(builtIn(got), KNOWN_SOURCES_ASKED);
  assert.equal(listed(got).length, 2);
  for (const u of listed(got)) assert.ok(seats.includes(u));
});
test('picked at random, so the pages spread over the seats', () => {
  const seen = new Set();
  for (let k = 0; k < 200; k++) for (const u of listed(headerSources(seats))) seen.add(u);
  assert.equal(seen.size, 14, 'every seat is asked by some page');
});
test('one source listed twice counts once; never fewer than the two a chain needs', () => {
  const two = headerSources(['https://a.example/x', 'https://a.example/x/', 'https://b.example/y'], { random: () => 0 });
  assert.equal(listed(two).length, 2);
  // a list shorter than a full draw costs two reads more: the two built-in ones (kanban #7064)
  assert.equal(builtIn(two), KNOWN_SOURCES_ASKED);
  assert.equal(two.length, 4);
  assert.equal(headerSources(seats.slice(0, 3), { n: 1 }).length, 2);
});
