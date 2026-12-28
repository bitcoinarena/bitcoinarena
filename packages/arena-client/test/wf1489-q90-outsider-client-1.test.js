// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q90 outsider-client 1: ONE SEAT'S GET /liquidations LIST IS CHECKED WHOLE.
// src/arena-ui/index.html claimLiquidations reads GET /liquidations of up to three lobby seats with r.json() (no byte bound) and keeps
// "at most 4 per seat and federation" - but no bound on how many federations one seat's list names. Every event goes to
// liquidationDoors (and presentNotes), which run standingLiquidation once per named federation over the whole list (a filter of
// every event per federation: quadratic) and eventStands on each event (one BIP-340 check per arbitration member key it names).
// One seat listing N made-up liquidations, each of its own federation and each carrying junk 128-hex signatures under the 7
// public testnet4 arbitration keys, costs the page N * 7 signature checks and N^2 filter steps on its one thread - on load and every
// 10 min. SAFE BEHAVIOUR: what one seat's list costs the page is bounded whatever its length.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { liquidationDoors, arbitrationOf } from '../src/liquidation-claim.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { threadMs } from '../../arena-node/test/thread-ms.js';

const hex64 = (i) => i.toString(16).padStart(64, '0');

// the page's own merge of one seat's answer (index.html claimLiquidations), reproduced: <= 4 rows per seat and federation, nothing else
function pageMerge(seatEvents) {
  const rows = new Map(), fromSeat = new Map();
  for (const ev of seatEvents) {
    if (!ev || !ev.event || ev.event.kind !== 'liquidation') continue;
    const k = String(ev.event.federation || '').toLowerCase(), n = fromSeat.get(k) || 0;
    if (n >= 4) continue;
    const id = JSON.stringify([ev.event, ev.signatures]);
    fromSeat.set(k, n + 1);
    if (!rows.has(id)) rows.set(id, ev);
  }
  return [...rows.values()];
}

test('one seat\'s padded /liquidations list costs the page a bounded number of signature checks', () => {
  const set = arbitrationOf('testnet4');
  assert.ok(set && set.keys.length >= 5, 'the testnet4 arbitration set');
  const N = 3000;
  const junkSig = 'ab'.repeat(64);
  const seat = [];
  for (let i = 0; i < N; i++) {
    seat.push({ event: { kind: 'liquidation', network: 'testnet4', federation: hex64(i + 1), status: 'claims open', halt: { height: 100000, proof: null },
      door: 'https://arb.example', firstMs: 1, atMs: 1 }, signatures: set.keys.map((key) => ({ key: typeof key === 'string' ? key.toLowerCase() : toHex(key), sig: junkSig })) });
  }
  const events = pageMerge(seat);
  assert.equal(events.length, N, 'the page keeps every made-up federation\'s row');
  let checks = 0;
  const verify = () => { checks += 1; return false; };
  const t0 = threadMs();
  const doors = liquidationDoors({ events, network: 'testnet4', verify });
  const ms = threadMs() - t0;
  assert.deepEqual(doors, []);
  console.log(`one seat's ${N} made-up liquidations: ${checks} signature checks, ${ms} ms of the page's thread (stub verify)`);
  assert.ok(checks <= 4096, `one seat's list of ${N} made-up liquidations cost the page ${checks} BIP-340 checks (each ~1 ms with a real curve)`);
});

test('with a real BIP-340 check, 1000 made-up liquidations from one seat hold the page thread for seconds', async () => {
  const { schnorr } = await import('@noble/curves/secp256k1.js');
  const set = arbitrationOf('testnet4');
  const N = 1000;
  const junkSig = 'ab'.repeat(64);
  const events = pageMerge(Array.from({ length: N }, (_, i) => ({ event: { kind: 'liquidation', network: 'testnet4', federation: hex64(i + 1), status: 'claims open',
    halt: { height: 100000, proof: null }, door: 'https://arb.example', firstMs: 1, atMs: 1 }, signatures: set.keys.map((key) => ({ key: toHex(key), sig: junkSig })) })));
  const verify = (sig, msg, key) => schnorr.verify(sig, msg, key);
  const t0 = threadMs();
  liquidationDoors({ events, network: 'testnet4', verify });
  const ms = threadMs() - t0;
  console.log(`one seat's ${N} made-up liquidations, real BIP-340 checks: ${ms} ms in one synchronous call`);
  assert.ok(ms < 1000, `one seat's ${N} made-up liquidations held the thread ${ms} ms in one synchronous call (the page runs it on load and every 10 min)`);
});
