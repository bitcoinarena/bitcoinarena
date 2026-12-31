// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE PAGE READS THE COMMITTEE'S PRICE ONLY FOR A RUN ON ITS OWN CORE (kanban #6020). Measured live: one Up or Down round
// downloaded 964 MB in 26 min - the page's price block polled every seat every 2 s with since= pinned back (no in-page core
// ever took a sample), ~86 KB per answer. A game played in its own client reads its prices itself; the page block then reads
// nothing, and a join of such a round stops the block's earlier reads.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pageFunction } from './page-script.js';
import * as F from './entry-before-lock-fixture.mjs';
import { join, RID } from './page-join-fixture.mjs';
import { centsToTapeUnits } from '../../arena-protocol/src/price-sample.js';

const PAGE = new URL('../../../src/arena-ui/index.html', import.meta.url);
const HTML = readFileSync(PAGE, 'utf8');
const from = '    (function () {\n      var P = window.ARENA_PRICES';
const at = HTML.indexOf(from);
const BLOCK = HTML.slice(at, HTML.indexOf('\n    })();\n', at) + '\n    })();\n'.length);

function rig() {
  const asked = []; const timers = new Set(); let id = 0;
  const window = { ARENA_CORES: {} };
  const fetch = async (u) => { asked.push(String(u)); return { ok: true, status: 200, json: async () => ({ samples: [], tape: null }) }; };
  const setInterval = (fn) => { const t = ++id; timers.add(t); return t; };
  const clearInterval = (t) => { timers.delete(t); };
  pageFunction(PAGE, ['window', 'ARENACLIENT', 'fetch', 'setInterval', 'clearInterval', 'console', 'AbortSignal'], BLOCK)(
    window, { centsToTapeUnits }, fetch, setInterval, clearInterval, { log: () => {} }, { timeout: () => undefined });
  return { P: window.ARENA_PRICES, asked, timers };
}
const settle = () => new Promise((r) => setTimeout(r, 5));

test('#6020: a join of a round without a page core stops the price reads of the round before', async () => {
  const { P, asked, timers } = rig();
  P.watch('ab'.repeat(32), ['http://seat1', 'http://seat2']); await settle();
  assert.equal(timers.size, 1);
  const n = asked.length;
  P.watch(null, []); await settle();
  assert.equal(timers.size, 0, 'no price timer left running');
  assert.equal(asked.length, n, 'nothing more read');
  assert.equal(P.round, null);
});

test('#6020: the join starts the price reads only for a run on the page\'s own core', async () => {
  // the page's own join over a round of protocol 39, played in this page, and one of 42, played at its nodes
  for (const [protocolVersion, reads] of [[39, RID], [42, null]]) {
    const watched = [], round = F.roundOf('tally', { ...F.WAYS.run.more, named: true, protocolVersion });
    const got = await join('run', { round, on: { core: () => {}, read: (window) => { window.ARENA_PRICES = { watch: (id) => watched.push(id) }; } } });
    assert.equal(got.threw, null); assert.deepEqual(watched, [reads], `protocol ${protocolVersion}`);
  }
});
