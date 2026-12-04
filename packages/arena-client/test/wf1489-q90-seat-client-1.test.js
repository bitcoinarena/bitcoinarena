// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q90 seat-client #1 (P4, the #1523 class reopened by the #3351 host bar): the round's committee is 7 seats; 6 of them sit behind one
// public host (as the live seats do: https://tn4.../guardian-N) and ONE bonded seat runs on its own host. countRandomness's host bar (kanban
// #3351) needs the beacon from MORE THAN HALF OF THE VOTING HOSTS: 1 of 2 hosts. So that one seat - answering its own 32 bytes, a 409 or
// nothing at all - makes worldSeedFor's read (committee known, after the stake is locked) a refusal for every round it sits on.
// SAFE: six of seven committee seats naming one beacon is the round's randomness; one seat of seven cannot stop the world seed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchRandomness } from '../src/join.js';

const GOOD = new Uint8Array(32).fill(0x42);
const BAD = new Uint8Array(32).fill(0x66);
const HONEST = [1, 2, 3, 4, 5, 6].map((n) => `https://tn4.example/guardian-${n}`);
const LONE = 'https://lone-seat.example';
const ok = (b) => ({ ok: true, status: 200, headers: { get: () => '1000' }, arrayBuffer: async () => b.buffer.slice(0), text: async () => '' });
const conflict = () => ({ ok: false, status: 409, headers: { get: () => null }, arrayBuffer: async () => new ArrayBuffer(0), text: async () => 'no beacon read yet' });

for (const [name, lone] of [['answers its own 32 bytes', async () => ok(BAD)], ['answers 409', async () => conflict()],
  ['does not answer', async () => { throw new Error('connect timeout'); }]]) {
  test(`wf1489 q90 seat-client #1: one committee seat on its own host that ${name} does not stop the world seed six seats agree on`, async () => {
    const fetcher = async (url) => (String(url).startsWith(LONE) ? lone() : ok(GOOD));
    let got = null, why = null;
    try { got = await fetchRandomness('ab'.repeat(32), [...HONEST, LONE], { fetcher, committee: 7 }); } catch (e) { why = e.message; }
    console.log('  FACTS q90 seat-client #1:', JSON.stringify({ name, took: got ? Buffer.from(got.randomness).toString('hex').slice(0, 8) : null, agreed: got && got.agreed, refused: why && why.slice(0, 140) }));
    assert.ok(got && Buffer.from(got.randomness).equals(Buffer.from(GOOD)),
      `6 of 7 committee seats name the beacon, yet the read was refused: ${why}`);
  });
}
