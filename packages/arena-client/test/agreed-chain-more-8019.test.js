// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #8019: a join whose drawn built-in nodes are down asks the built-in nodes it did not draw, once, before it refuses.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { BITCOIN_MAINNET_GENESIS_HEADER, blockHashOf } from '../../arena-protocol/src/chain.js';
import { hash256 } from '../../arena-protocol/src/tx.js';
import { blockOf } from '../../arena-protocol/tools/bond.js';
import { discover } from '../src/directory.js';
import { agreedChainFor } from '../src/committee.js';
import * as H from '../src/headers.js';
import { BOOTSTRAP_HINTS } from '../src/bootstrap-hints-compiled.js';

/** The mainnet genesis header and `n` mined on it: a chain under the anchor a page holds, another for another seed. */
function chainOf(n, seed, from = [BITCOIN_MAINNET_GENESIS_HEADER]) {
  const out = [...from];
  for (let i = 0; i < n; i++) out.push(blockOf(hash256, [new Uint8Array(32).fill((seed + i) & 0xff)], { previous: blockHashOf(out.at(-1)) }).header);
  return out;
}
const X = chainOf(12, 1), Y = chainOf(14, 100);
const BUILT = BOOTSTRAP_HINTS.map((h) => h.endpoint);
const OTHER = ['https://o1.example', 'https://o2.example'];
let network = 0;

/** A page's read: `drawn` are the sources join.js drew, `up` maps an address to the chain it serves (any other is down). */
async function join(drawn, up, { pageRead = true, proved, known = [] } = {}) {
  H.forgetAgreedChains(); H.setKnownSources(known);
  const networkId = new Uint8Array(32).fill(++network), calls = new Map(), turns = [];
  const provider = (u) => Object.assign(async () => {
    calls.set(u, (calls.get(u) || 0) + 1);
    if (!up.has(u)) throw new Error('down');
    return up.get(u);
  }, { tag: H.headerSourceKey(u) });
  const moreHeaders = (asked) => {
    const more = H.builtInUnasked([], new Set(asked.map(H.headerSourceKey)));
    turns.push(more.length);
    return more.map((u) => provider(BUILT.find((b) => H.headerSourceKey(b) === H.headerSourceKey(u))));
  };
  const bonds = [Object.assign(async () => { throw new Error('no bond in this test'); }, { tag: 'https://bond.example' })];
  const got = await discover({ headers: drawn.map(provider), bonds, committee: [], networkId, pageRead, moreHeaders, proved });
  const kept = H.keptAgreedChain(H.agreedChainKey(networkId), { maxAgeMs: 60000 });
  return { why: got.why, calls, turns, blocks: kept ? kept.chain.headers.length : 0, asked: (u) => calls.get(u) || 0 };
}
const serving = (chain, ...list) => new Map(list.map((u) => [u, chain]));

test('#8019 every built-in node drawn is down, others not drawn are up: the chain is agreed and the join goes on to the bond', async () => {
  const r = await join([BUILT[0], BUILT[1], ...OTHER], serving(X, BUILT[2], BUILT[3], ...OTHER));
  assert.match(r.why, /^no bond: /, r.why);
  assert.equal(r.blocks, X.length);
  assert.deepEqual(r.turns, [BUILT.length - 2]);
  assert.equal(r.asked(BUILT[0]), 1, 'a drawn built-in node that failed is not asked again');
});

test('#8019 every built-in node is down: refused, after one more turn and no more', async () => {
  const r = await join([BUILT[0], BUILT[1], ...OTHER], serving(X, ...OTHER));
  assert.match(r.why, /^no chain: no node this page knows confirmed the chain.*; the other 12 built-in nodes: /, r.why);
  assert.deepEqual(r.turns, [BUILT.length - 2]);
  for (const u of BUILT) assert.equal(r.asked(u), 1, u);
  for (const u of OTHER) assert.equal(r.asked(u), 2, u);
});

test('#8019 every built-in node is down: two nodes this device keeps confirm no chain, in the second read either', async () => {
  const r = await join([BUILT[0], BUILT[1], ...OTHER], serving(Y, ...OTHER), { known: OTHER });
  assert.match(r.why, /^no chain: /, r.why);
  assert.equal(r.blocks, 0);
});

test('#8019 a built-in node of the first read that said another chain still counts against the ones asked later', async () => {
  const up = new Map([[BUILT[0], X], [BUILT[2], Y], [OTHER[0], Y]]);
  const r = await join([BUILT[0], BUILT[1], OTHER[0]], up);
  assert.match(r.why, /^no chain: /, r.why);
  assert.deepEqual(r.turns, [BUILT.length - 2]);
  assert.equal(r.asked(BUILT[0]), 1, 'its answer is weighed again, not asked again');
});

test('#8019 one built-in node against one built-in node: refused by the join as by the round\'s committee', async () => {
  const up = new Map([[BUILT[0], X], [BUILT[2], Y]]);
  const r = await join([BUILT[0], BUILT[1]], up);
  H.forgetAgreedChains(); H.setKnownSources([]);
  const committee = await agreedChainFor({ networkId: new Uint8Array(32).fill(200), censusHeight: 1n, committeeTimeMs: 0n }, OTHER, {
    fetcher: async (url) => {
      const chain = up.get(new URL(url).origin);
      if (!chain) throw new Error('down');
      return new Response(Buffer.concat(chain.map((h) => Buffer.from(h))));
    },
  });
  assert.equal(committee.ok, false);
  assert.match(r.why, /^no chain: /, r.why);
});

test('#8019 a read cut short asks the other built-in nodes and takes their longer chain', async () => {
  const longer = chainOf(3, 40, X);
  // one built-in node behind, the rest at the tip: blocks it lacks need more than half of all sources asked (headers.js, kanban #4628)
  const up = serving(longer, ...BUILT.slice(1), ...OTHER).set(BUILT[0], X);
  const r = await join([BUILT[0], ...OTHER], up);
  assert.match(r.why, /^no bond: /, r.why);
  assert.equal(r.blocks, longer.length);
});

test('#8019 the read after a kept chain that does not carry the bond asks the other built-in nodes too', async () => {
  const r = await join([BUILT[0], BUILT[1], ...OTHER], serving(X, BUILT[2], BUILT[3], ...OTHER), { proved: { ok: true, headers: X } });
  assert.deepEqual(r.turns, [BUILT.length - 2]);
  assert.equal(r.blocks, X.length);
});

test('#8019 a first read that is fine asks nobody more', async () => {
  const r = await join([BUILT[0], BUILT[1], ...OTHER], serving(X, BUILT[0], BUILT[1], ...OTHER));
  assert.match(r.why, /^no bond: /, r.why);
  assert.deepEqual(r.turns, []);
  assert.equal(r.calls.size, 4);
  for (const n of r.calls.values()) assert.equal(n, 1);
});

test('#8019 without pageRead (seats, tests, devnet clients) nobody more is asked', async () => {
  const r = await join([BUILT[0], BUILT[1], ...OTHER], serving(X, BUILT[2], BUILT[3]), { pageRead: false });
  assert.match(r.why, /^no chain: /, r.why);
  assert.deepEqual(r.turns, []);
  assert.equal(r.calls.size, 4);
});
