// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5101: "the lower list hash stands" (#4891 rules 3 and 4) is one order, stated once: seating ids compare as their bytes do.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seatingId, seatingIdBelow, leadsSeating } from '../src/seating.js';
import { toHex } from '../src/hash.js';

test('#5101 seatingIdBelow orders seating ids as their bytes', () => {
  const ids = Array.from({ length: 64 }, (_, i) => seatingId({ roundId: new Uint8Array(32).fill(i), role: 'game', seated: [new Uint8Array(32).fill(255 - i)] }));
  for (const a of ids) for (const b of ids) {
    const bytes = Buffer.compare(Buffer.from(a), Buffer.from(b)) < 0;
    assert.equal(seatingIdBelow(toHex(a), toHex(b)), bytes, `${toHex(a).slice(0, 8)} vs ${toHex(b).slice(0, 8)}`);
  }
  assert.equal(seatingIdBelow('0f'.repeat(32), 'f0'.repeat(32)), true, 'a nibble order that a numeric or uppercase compare would also give');
  assert.equal(seatingIdBelow('09'.repeat(32), '0a'.repeat(32)), true, '9 before a: lowercase hex, as bytes');
});

test('#5101 leadsSeating: more signers lead, a tie goes to the lower list hash, anything leads nothing', () => {
  const lo = '00'.repeat(32), hi = 'ff'.repeat(32);
  assert.equal(leadsSeating({ id: hi, n: 1 }, null), true);
  assert.equal(leadsSeating({ id: hi, n: 3 }, { id: lo, n: 2 }), true, 'more signers');
  assert.equal(leadsSeating({ id: lo, n: 2 }, { id: hi, n: 3 }), false, 'fewer signers, a lower hash or not');
  assert.equal(leadsSeating({ id: lo, n: 2 }, { id: hi, n: 2 }), true, 'a tie: the lower hash');
  assert.equal(leadsSeating({ id: hi, n: 2 }, { id: lo, n: 2 }), false);
  assert.equal(leadsSeating({ id: lo, n: 2 }, { id: lo, n: 2 }), false, 'the same list does not lead itself');
});
