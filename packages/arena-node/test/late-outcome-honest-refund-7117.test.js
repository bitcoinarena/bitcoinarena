// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AN HONEST REFUND IS HELD NO LONGER THAN BEFORE (kanban #7117): a market no outcome was ever attested for. Its refund needs five seats, so with two seats down
// each of the five hears four others say they held nothing, and signs at the first ask. With three down no refund could form anyway; they say "ask again" until
// the locks come near their end, when nothing can be taken any more and nothing is held.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { late7 } from './late-outcome-fixture.js';
import { askCommit } from './seat-ask.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const url = (w, d, door, e, lock = '') => `http://127.0.0.1:${d.port}/${door}?round=${toHex(w.rid)}&entry=${toHex(e.eid)}${lock}`;

test('#7117 no outcome ever, two seats down: every stake and fee comes back at the first ask', { timeout: 165000 }, async () => {
  const w = await late7({ attested: false });
  try {
    for (const d of w.nodes.slice(5)) w.down.add(String(d.port));
    w.back();
    const t0 = Date.now();
    for (const e of w.played) for (const lock of ['', '&lock=fee']) { const r = await w.fetch(url(w, w.nodes[0], 'forfeit', e, lock)); assert.equal(r.status, 200, await r.text()); }
    console.log(`  #7117 two stakes and two fees back in ${Date.now() - t0} ms`);
  } finally { await w.close(); }
});

test('#7117 three seats down: "ask again", and from 6 blocks before the locks\' expiry nothing is held', { timeout: 165000 }, async () => {
  const w = await late7({ attested: false });
  try {
    for (const d of w.nodes.slice(4)) w.down.add(String(d.port));
    w.back();
    const [e] = w.played, ask = async () => Promise.all(w.nodes.slice(0, 4).map(async (d) => (await askCommit(d, w.nodes[0], w.rid, e.eid, { fetcher: w.fetch })).status));
    assert.deepEqual(await ask(), [503, 503, 503, 503]);
    w.port.height = Number(e.fields.expiration) - 6;
    await new Promise((r) => setTimeout(r, 1100));   // the pause between two asks for a refund
    assert.deepEqual(await ask(), [200, 200, 200, 200]);
  } finally { await w.close(); }
});

// TWO DISHONEST SEATS HOLD NO REFUND UP (kanban #7765): five honest seats say, signed, that they held nothing; the two others answer with a held word nobody signed
for (const [what, held] of [["naming honest seats' keys", (w, i) => ({ attestation: toHex(w.bytes), takenMs: w.deadlineMs - 1000, key: toHex(w.nodes[i].round.pubkey), sig: '00'.repeat(64) })],
  ['with a key that is no text', () => ({ attestation: '00', takenMs: 1, key: { toString: 1 }, sig: '' })]])
  test(`#7765 two dishonest seats answer with a held word ${what}: the five others sign the refund at the first ask`, { timeout: 165000 }, async () => {
    const w = await late7({ attested: false });
    try {
      for (const [i, d] of w.nodes.slice(5).entries()) w.answers.set(String(d.port), { round: toHex(w.rid), deadlineMs: String(w.deadlineMs), held: held(w, i), none: null, against: [] });
      w.back();
      const [e] = w.played;
      assert.deepEqual(await Promise.all(w.nodes.slice(0, 5).map(async (d) => (await askCommit(d, w.nodes[0], w.rid, e.eid, { fetcher: w.fetch })).status)), [200, 200, 200, 200, 200]);
    } finally { await w.close(); }
  });
