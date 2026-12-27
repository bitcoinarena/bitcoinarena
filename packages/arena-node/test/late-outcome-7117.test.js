// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THREE SEATS DOWN OVER A MARKET'S DEADLINE (kanban #7117, ruling 19718): seven real seats, a market with two picks, its outcome attested in time
// at four of them. The other three saw nothing by the deadline and hold it VOID: no five seats settle it and no five refund it. Back again they take
// the outcome on the attestation and the four's signed words, five sign the settlement and the winner is paid the loser's stake.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { late7, untilTrue } from './late-outcome-fixture.js';
import { standing } from './lock-round-fixture.js';
import { refundKeyOf } from '../../arena-protocol/src/stake-lock.js';
import { toHex } from '../../arena-protocol/src/hash.js';

test('#7117 three seats of seven down over the deadline take the outcome when they are back: the market settles and the winner is paid', { timeout: 165000 }, async () => {
  const w = await late7();
  try {
    assert.deepEqual(await w.markets(), ['FINAL', 'FINAL', 'FINAL', 'FINAL', 'VOID', 'VOID', 'VOID'], 'the three seats did not miss the outcome');
    const before = await standing(w.a, w);
    assert.notEqual(before.state, 'ACCEPTED');
    w.back();
    const settled = await untilTrue(async () => (await standing(w.a, w)).state === 'ACCEPTED', 40000);
    const got = await standing(w.a, w), markets = await w.markets();
    console.log('  #7117 AFTER:', JSON.stringify({ markets, state: got.state, why: String(got.why || '').slice(0, 160) }));
    assert.ok(settled, `the market did not settle: ${got.state} - ${got.why}`);
    assert.deepEqual(markets, Array(7).fill('FINAL'));
    const [winner, loser] = w.played;
    assert.equal((await w.port.status(loser.outpoint)).stored, null, 'the losing stake lock was not claimed');
    assert.ok((await w.port.status(winner.outpoint)).stored, 'the winner\'s own stake lock was claimed');
    const rows = (await Promise.all(w.nodes.map((d) => standing(d, w)))).find((s) => s.moved && s.moved.payouts);
    const paid = rows.moved.payouts.filter((p) => p.kind === 'qualifier');
    assert.deepEqual(paid.map((p) => String(p.pk)), [toHex(refundKeyOf(winner.entry.playerPubkey))], 'the winner was not the one paid');
    assert.ok(BigInt(paid[0].msat) > 900000n, `the winner was paid ${paid[0].msat} msat`);
    // A SEAT THAT TOOK IT LATE GIVES NO WORD THAT IT HELD IT IN TIME, one that held it does
    const words = await Promise.all(w.nodes.map(async (d) => !!(await (await w.fetch(`http://127.0.0.1:${d.port}/outcome-held?round=${toHex(w.rid)}`)).json()).held));
    assert.deepEqual(words, [true, true, true, true, false, false, false]);
    // and its return door gives the loser nothing back
    const back = await w.fetch(`http://127.0.0.1:${w.nodes[6].port}/forfeit?round=${toHex(w.rid)}&entry=${toHex(loser.eid)}`);
    assert.equal(back.status, 409);
  } finally { await w.close(); }
});
