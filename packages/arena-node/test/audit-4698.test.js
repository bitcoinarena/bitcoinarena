// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf20 c1 outsider-custody 1: POST /exchange's hour cap (perHourMsat) is one pool for every caller and every direction. A stranger
// with ~1,000 sat of e-cash round-trips it through the seat (A -> B, the B notes handed back B -> A, ...): each leg is paid 1:1, so it
// costs him nothing but reissues, and after 20 legs the seat's hour is spent - every honest player's exchange is then refused 429
// for the rest of the hour (after the player already handed his notes over; he must take them back).
// kanban #4698. SAFE: one caller's round trips do not take the whole hour from every other player.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createEcashExchange } from '../src/ecash-exchange.js';

const A = 'aa'.repeat(32), B = 'bb'.repeat(32);
const B32 = '0123456789abcdefghijklmnopqrstuv';
// distinct decodable note strings
let k = 0;
const notes = (tag) => { k++; let s = 'fedimint'; let n = k * 7919 + tag.length; for (let i = 0; i < 40; i++) { s += B32[(n + i * 13) % 32]; n = Math.floor(n / 3) + i; } return s + B32[k % 32] + B32[Math.floor(k / 32) % 32] + B32[Math.floor(k / 1024) % 32]; };

function seat() {
  const bal = { [A]: 100_000_000n, [B]: 100_000_000n };
  const mk = (f) => ({
    ecashBalance: async () => bal[f],
    ecashReceive: async (e) => { const m = 1_000_000n; bal[f] += m; return { state: 'Success', msat: m, carriedMsat: m }; },
    ecashSend: async (m) => { bal[f] -= m; return { ecash: notes(`out-${f}`), msat: m }; },
    ecashSent: async () => ({ found: false }),
  });
  const ports = { [A]: mk(A), [B]: mk(B) };
  return createEcashExchange({ trusted: () => true, db: new DatabaseSync(':memory:'), portOf: async (f) => ports[f] || null });
}

test('a stranger\'s free round trips do not spend the seat\'s exchange hour for every honest player', async () => {
  const ex = seat();
  // the stranger: 1,000 sat of A, round-tripped through the seat
  let cur = notes('stranger'), from = A, to = B, legs = 0;
  for (let i = 0; i < 40; i++) {
    const r = await ex.exchange({ from, to, ecash: cur, amountMsat: '1000000' });
    if (!r.ok) break;
    legs++; cur = r.ecash; [from, to] = [to, from];
  }
  // what the stranger holds after: still 1,000 sat (1:1 each leg)
  assert.ok(legs >= 20, `the stranger made ${legs} legs`);
  // an honest player's 100 sat exchange now
  const honest = await ex.exchange({ from: A, to: B, ecash: notes('honest'), amountMsat: '100000' });
  assert.equal(honest.ok, true, `an honest player's exchange after a stranger's ${legs} free round-trip legs: ${honest.status} ${honest.why}`);
});

test('a one-way flow still spends the hour, and notes of one federation never offset payouts in another', async () => {
  const ex = seat();
  let n = 0;
  for (let i = 0; i < 25; i++) { const r = await ex.exchange({ from: A, to: B, ecash: notes(`oneway${i}`), amountMsat: '1000000' }); if (!r.ok) break; n++; }
  assert.equal(n, 20, 'twenty one-way 1,000 sat exchanges fill the 20,000 sat hour');
  const more = await ex.exchange({ from: A, to: B, ecash: notes('oneway-more'), amountMsat: '1000000' });
  assert.equal(more.status, 429);
  const o = await ex.offer([A, B]);
  assert.equal(o.hourLeftMsat, '0');
});
