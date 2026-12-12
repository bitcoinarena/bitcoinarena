// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4734 (wf20 c1-game-attest-1) (malicious market author): a market with its own source whose reads stall (a listed wss host the socket
// read waits SOCKET_MS on, since a closed socket is never noticed) and whose code answers no outcome is run again on every pass,
// in line, before every other drawn round of the seat. SAFE: one market's source never holds another market's word back, and a
// socket that closed ends its read at once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DrawnAttestor } from '../src/drawn-attestor.js';
import { readSocket } from '../src/market-reader.js';

test('a hostile source market does not hold back the word of an honest market due in the same pass', async () => {
  const self = 'ab'.repeat(32);
  const hostile = new Uint8Array(32).fill(0xee), honest = new Uint8Array(32).fill(0x11);
  let hostileRuns = 0;
  const due = () => [
    { roundId: hostile, window: { startMs: 0n, endMs: 1000n }, source: { kind: 1, rule: 1, tag: 'hostile' }, outcomes: ['Yes', 'No'] },
    { roundId: honest, window: { startMs: 0n, endMs: 1000n }, source: { kind: 1, rule: 1, tag: 'honest' }, outcomes: ['Yes', 'No'] },
  ];
  const a = new DrawnAttestor({ verify: () => true, readPrice: async () => null, selfKey: self, sign: () => new Uint8Array(64).fill(1),
    attestorsFor: () => [self], peersFor: () => [], due, hold: async () => true, threshold: 2, now: () => 10000000,
    // the hostile market's reads take their whole time (stand-in: 3 s for 3 x 30 s socket reads) and its code answers no outcome
    runSource: async (source) => {
      if (source.tag === 'hostile') { hostileRuns++; await new Promise((r) => setTimeout(r, 3000)); return { ok: true, out: 'Maybe' }; }
      return { ok: true, out: 'Yes' };
    } });
  const p = a.pass();
  await new Promise((r) => setTimeout(r, 500));
  const honestWord = a.served(honest);
  await p;
  const p2 = a.pass(); await p2;
  console.log(`  honest word 0.5 s into the pass: ${honestWord ? 'signed' : 'NOT signed'}; hostile source runs after two passes: ${hostileRuns}`);
  assert.ok(honestWord, 'the honest market\'s word waited for the hostile market\'s source');
  assert.ok(hostileRuns <= 1, 'a source that answered no outcome was run again on the next pass');
});

test('a socket that closes at once ends its read at once, not after SOCKET_MS', async () => {
  class ClosingWS {
    constructor() { setTimeout(() => { this.onopen && this.onopen(); setTimeout(() => this.onclose && this.onclose({ code: 1000 }), 10); }, 10); }
    send() {} close() {}
  }
  const started = Date.now();
  const got = await Promise.race([
    readSocket({ url: 'wss://ws-feed.exchange.coinbase.com', subscribe: 'junk' }, { WS: ClosingWS, lookup: (h, o, done) => done(null) }).then(() => 'ended'),
    new Promise((r) => setTimeout(() => r('still waiting'), 3000)),
  ]);
  console.log(`  closed socket read: ${got} after ${Date.now() - started} ms`);
  assert.equal(got, 'ended', 'a closed socket holds the read (and the drawn attestor pass) for the full SOCKET_MS');
});
