// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THREE HOLDERS OF SEVEN, ONE OF THEM DEAD (kanban #6118): the price result reaches three seats in the last moments before the deadline and one of them dies for
// good. The two left have its signed word, so the four late seats take the outcome and the winner is paid. With two holders only the market stays unproven.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { late7, untilTrue } from './late-outcome-fixture.js';
import { standing } from './lock-round-fixture.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { outcomeHeldId } from '../../arena-protocol/src/outcome-held.js';
import { attestationBodyId, decodeAttestation } from '../../arena-protocol/src/attested.js';
import { refundKeyOf } from '../../arena-protocol/src/stake-lock.js';
import { toHex } from '../../arena-protocol/src/hash.js';

/** The six seats left take the outcome, the market settles and the winner is the one paid. */
async function sixPaid(w) {
  const at = w.nodes[0];
  const settled = await untilTrue(async () => (await standing(at, w)).state === 'ACCEPTED', 60000);
  const got = await standing(at, w), markets = await w.markets();
  console.log('  #6118 AFTER:', JSON.stringify({ markets, state: got.state, why: String(got.why || '').slice(0, 160) }));
  assert.ok(settled, `the market did not settle: ${got.state} - ${got.why}`);
  assert.deepEqual(markets, Array(6).fill('FINAL'));
  const rows = (await Promise.all(w.nodes.map((d) => standing(d, w)))).find((s) => s.moved && s.moved.payouts);
  const paid = rows.moved.payouts.filter((p) => p.kind === 'qualifier');
  assert.deepEqual(paid.map((p) => String(p.pk)), [toHex(refundKeyOf(w.played[0].entry.playerPubkey))], 'the winner was not the one paid');
  assert.ok(BigInt(paid[0].msat) > 900000n, `the winner was paid ${paid[0].msat} msat`);
}

test('#6118 three seats held the outcome in time and one of them is dead: the others take it and the winner is paid', { timeout: 165000 }, async () => {
  const w = await late7({ holders: 3 });
  try {
    assert.deepEqual(await w.markets(), ['FINAL', 'FINAL', 'FINAL', 'VOID', 'VOID', 'VOID', 'VOID']);
    const [dead] = w.nodes.splice(0, 1);
    w.down.add(String(dead.port));
    await dead.close();
    w.back();
    await sixPaid(w);
  } finally { await w.close(); }
});

test('#6118 two holders are no proof, however often their words are handed on', { timeout: 165000 }, async () => {
  const w = await late7({ holders: 2 });
  try {
    w.back();
    // every late seat has asked and been answered by both holders: each asks the seven's doors itself, so its refusal names the count
    const said = [], log = console.log;
    console.log = (...a) => { said.push(a.join(' ')); log(...a); };
    try { assert.ok(await untilTrue(async () => said.some((l) => l.includes('not taken late - 2 of the 3 settlement seats')), 40000), 'no late seat counted the two words'); } finally { console.log = log; }
    assert.deepEqual(await w.markets(), ['FINAL', 'FINAL', 'VOID', 'VOID', 'VOID', 'VOID', 'VOID']);
  } finally { await w.close(); }
});

test('#6118 a holder that dies as soon as it took the outcome, before any seat asked it: its word was sent, the winner is paid', { timeout: 165000 }, async () => {
  const w = await late7({ holders: 3, asked: false, dies: true });
  try {
    assert.deepEqual(await w.markets(), ['FINAL', 'FINAL', 'VOID', 'VOID', 'VOID', 'VOID']);
    w.back();
    await sixPaid(w);
  } finally { await w.close(); }
});

test('#6118 two dishonest seats of seven sign words for an outcome that came too late: it is not taken', { timeout: 165000 }, async () => {
  const w = await late7({ holders: 0 });
  try {
    const liars = w.nodes.slice(0, 2), honest = w.nodes.slice(2), body = attestationBodyId(decodeAttestation(w.bytes));
    const word = (d, takenMs = w.deadlineMs - 1000, by = d) => ({ key: toHex(d.round.pubkey), takenMs,
      sig: toHex(schnorr.sign(outcomeHeldId({ roundId: w.rid, bodyId: body, takenMs: BigInt(takenMs), deadlineMs: BigInt(w.deadlineMs) }), by.round.identity.secret)) });
    // their two true signatures, one in an honest seat's name, and an honest seat's own that is dated after the deadline
    const words = [...liars.map((d) => word(d)), word(honest[0], undefined, liars[0]), word(honest[1], w.deadlineMs)], attestation = toHex(w.bytes);
    for (const d of liars) w.answers.set(String(d.port), { round: toHex(w.rid), deadlineMs: String(w.deadlineMs), held: { attestation, ...word(d) }, none: null, against: [], carried: { attestation, words } });
    w.back();
    const said = [], log = console.log;
    console.log = (...a) => { said.push(a.join(' ')); log(...a); };
    try {
      for (const d of honest) for (const x of words) {
        const r = await w.fetch(`http://127.0.0.1:${d.port}/outcome?round=${toHex(w.rid)}`, { method: 'POST', body: w.bytes, headers: { 'x-arena-relayed': '1', 'x-arena-outcome-held': JSON.stringify(x) } });
        assert.equal(r.status, 409, 'an outcome posted after the deadline was taken');
      }
      assert.ok(await untilTrue(async () => said.some((l) => l.includes('not taken late - 2 of the 3 settlement seats')), 40000), 'no honest seat counted the two words');
    } finally { console.log = log; }
    assert.deepEqual((await w.markets()).slice(2), Array(5).fill('VOID'));
  } finally { await w.close(); }
});
