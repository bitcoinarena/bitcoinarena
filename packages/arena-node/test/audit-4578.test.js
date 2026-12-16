// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4578 (wf20 c0-collusion-census 1a): two colluding seated members sign STALLED words with a self-declared tip of ~2^32. With
// one honest word they were the canonical f+1 (lowest signer keys), H = their tip, and every honest seat waited for block H for ever.
// SAFE: a word whose tip lies past this seat's chain (more than STALLED_TIP_AHEAD) does not count - the honest words trigger, H stays near
// the chain, and a waiting group does not stop the seat from trying the next one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { createEarlyReseat } from '../src/early-reseat-seat.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { makeStalled, reseatTrigger } from '../../arena-protocol/src/early-reseat.js';

const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const ANCHOR = toHex(new Uint8Array(32).fill(0xa7));
const TIP = 170000;

function members() {
  const secrets = Array.from({ length: 7 }, () => schnorr.utils.randomSecretKey());
  return secrets.map((s) => ({ s, pk: toHex(schnorr.getPublicKey(s)) })).sort((a, b) => (a.pk < b.pk ? -1 : 1));
}
const word = (m, nodes, keyEpoch, tip, absent = []) => makeStalled({ anchor: ANCHOR, scope: 0, keyEpoch, tip, nodes, absent, signer: m.pk }, (d) => schnorr.sign(d, m.s));

function seat(me, nodes) {
  const db = openStore(':memory:');
  const er = createEarlyReseat({ db, me: Buffer.from(me.pk, 'hex'), sign: (d) => schnorr.sign(d, me.s), verify,
    tipHeight: async () => TIP, blockHashAt: async () => 'ab'.repeat(32), censusEntriesAt: async () => [], log: () => {} });
  const ctx = { anchorHex: ANCHOR, seriesId: null, roundIndex: 0, ownNodes: nodes, drawn: [], slots: 7 };
  return { er, ctx };
}

test('audit-4578: colluders\' far-future STALLED tips do not set H - the honest words trigger near the chain', async () => {
  const ms = members();
  const nodes = ms.map((m) => m.pk);
  const [c1, c2, h1, h2, h3] = ms;
  const { er, ctx } = seat(ms[6], nodes);
  er.takeWords([word(c1, nodes, 1, 0xfffffff0), word(c2, nodes, 1, 0xfffffff0), word(h1, nodes, 1, TIP)], ctx);
  // the raw trigger over every held word is what the colluders aimed at
  assert.equal(reseatTrigger(er.wordsOf(ANCHOR), { anchor: ANCHOR, scope: 0, nodes, verify }).H, 4294967280);
  let e = await er.evaluate(ctx, { protocolVersion: 40, networkId: new Uint8Array(32) });
  assert.ok(!(e.waiting && e.H > TIP + 12), `the seat waits for block ${e.H} on its tip ${TIP}: ${JSON.stringify(e)}`);
  // the other honest members' words come in: the trigger stands at the chain's next grid block
  er.takeWords([word(h2, nodes, 1, TIP), word(h3, nodes, 1, TIP - 2)], ctx);
  e = await er.evaluate(ctx, { protocolVersion: 40, networkId: new Uint8Array(32) });
  assert.equal(e.waiting, true, JSON.stringify(e));
  assert.equal(e.H, 170004, `honest f+1 words at the tip: H is the next block of the grid (${JSON.stringify(e)})`);
});

test('audit-4578: honest words a few blocks ahead of this seat still count - the seat waits for their H', async () => {
  const ms = members();
  const nodes = ms.map((m) => m.pk);
  const { er, ctx } = seat(ms[6], nodes);
  er.takeWords([0, 1, 2].map((i) => word(ms[i], nodes, 1, TIP + 4)), ctx);
  const e = await er.evaluate(ctx, { protocolVersion: 40, networkId: new Uint8Array(32) });
  assert.equal(e.waiting, true, JSON.stringify(e));
  assert.equal(e.H, Math.ceil((TIP + 4) / 6) * 6);
});
