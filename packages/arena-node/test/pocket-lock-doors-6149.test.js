// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6149: the stake door and the fee door ask the round whether an entry's lock may be taken (round.js pocketLockRefusal) right before they write it.
// When the round says no is pocket-entry-6149.test.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lockRound, lockAndPlay } from './lock-round-fixture.js';
import { b32 } from './window-fixture.js';
import { skipTo } from './test-clock.js';
import { lockFieldsToJson } from '../../arena-protocol/src/stake-lock.js';
import { toHex, sha256 } from '../../arena-protocol/src/hash.js';

const who = { name: 'p6149', key: b32(0x61), worldSecret: new Uint8Array(32), ticks: 0, words: () => [0, 0, 0, 0, 0] };

test('#6149 neither a stake lock nor a fee lock is kept while the round refuses the entry\'s lock, and both are once it does not', { timeout: 120000 }, async () => {
  const w = await lockRound({});
  try {
    skipTo(Number(w.c.committeeTimeMs) + 20);
    const played = await lockAndPlay(w, who, { feeLock: true, noMarks: true, only: [] }), { round, port } = w.nodes[0];
    const fee = { ...played.fields, paymentImage: { kind: 'hash', bytes: sha256(played.entry.feePreimage) }, amountMsat: played.entry.feeMsat };
    const post = async (door, fields) => { const r = await fetch(`http://127.0.0.1:${port}/${door}?entry=${toHex(played.eid)}`, { method: 'POST', body: JSON.stringify(lockFieldsToJson(fields)) }); return { status: r.status, said: await r.text() }; };
    const why = 'the player did not sign this entry', real = round.pocketLockRefusal, asked = [];
    round.pocketLockRefusal = (id) => { asked.push(toHex(id)); return why; };
    for (const [door, fields] of [['lock', played.fields], ['fee-lock', fee]]) {
      const got = await post(door, fields);
      assert.notEqual(got.status, 201, door);
      assert.ok(got.said.includes(why), `${door}: ${got.said.slice(0, 200)}`);
    }
    assert.deepEqual([...new Set(asked)], [toHex(played.eid)]);
    assert.deepEqual([round.stakeLock(played.eid), round.feeLock(played.eid)], [null, null]);
    round.pocketLockRefusal = real;
    for (const [door, fields] of [['lock', played.fields], ['fee-lock', fee]]) { const got = await post(door, fields); assert.equal(got.status, 201, `${door}: ${got.said.slice(0, 200)}`); }
  } finally { await w.close(); }
});
