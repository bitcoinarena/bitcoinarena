// kanban #3061: the card's test
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// audit nostr r4-2 #1: every new EVENT the relay takes (any non-ephemeral kind, pool full or not, PoW on or off) first runs
//   const ids = identities();                                        // a new Set of every standing identity
//   const standingJson = JSON.stringify([...new Set([...keepList, ...ids])]);   // and all of them as one JSON string
// (nostr-relay.js:658-659). The work is linear in the number of identities with standing (tools/nostr-relay.mjs readStanding: every counted
// identity of 90 days of the host's seats, and #3034's free-round identities), on the relay's one event loop, paid for each frame a stranger
// sends with a fresh key. SAFE: one write costs about the same whether 100,000 identities have standing or none.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { startRelay } from '../src/nostr-relay.js';
import { key, ev, open, ask } from './_r22-common.mjs';

const N = 100000;
/** The standing set as the host hands it out; `passes` counts how often it was read from end to end. */
class CountedSet extends Set {
  passes = 0;
  [Symbol.iterator]() { this.passes++; return super[Symbol.iterator](); }
}

test('audit nostr r4-2 #1: a write costs no more with 100,000 standing identities than with none', async (t) => {
  const standing = new CountedSet(Array.from({ length: N }, () => randomBytes(32).toString('hex')));
  let written = 0;   // how often a list of all of them was made JSON
  const stringify = JSON.stringify;
  t.mock.method(JSON, 'stringify', (v, ...rest) => { if (Array.isArray(v) && v.length >= N) written++; return stringify(v, ...rest); });
  const r = await startRelay({ port: 0, dbPath: ':memory:', standing: () => standing, pow: true });
  const ws = await open(r.port);
  try {
    const t0 = Math.floor(Date.now() / 1000) - 1000;
    const next = Array.from({ length: 50 }, (_, i) => ev(key(), { kind: 0, at: t0 + i, content: '{}' }));
    const costs = [];
    let used;   // this thread's processor time from the first write's answer on
    for (const e of next) { const [ok] = await ask(ws, ['EVENT', e], (m) => m[0] === 'OK'); assert.equal(ok[2], true, ok[3]); costs.push([standing.passes, written]); used ??= process.threadCpuUsage(); }
    const spent = process.threadCpuUsage(used), msPerWrite = (spent.user + spent.system) / 1000 / (next.length - 1);
    console.log(`processor time per write: ${msPerWrite.toFixed(2)} ms`);
    console.log(`after the first of ${next.length} writes [passes over the set, times made JSON]: ${costs[0]}, after the last: ${costs.at(-1)}`);
    assert.ok(costs[0][0] >= 1 && costs[0][1] >= 1, 'the relay never read the standing set: nothing was counted');
    assert.deepEqual(costs.at(-1), costs[0], 'each write copies the whole standing set into a new Set and one JSON string on the relay\'s event loop');
    // and by any other way of reading them: 0.6 to 1.1 ms measured, on a loaded machine too, and 55 ms with a copy of the set in each write
    assert.ok(msPerWrite < 8, `a write used ${msPerWrite.toFixed(2)} ms of processor time with ${N} standing identities`);
  } finally { ws.terminate(); await r.close(); }
});
