// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// NO TWO ENDS OF ONE MARKET AT ONE SEAT (kanban #7117, ruling 19718 point 3), on seven real seats with three out over the deadline: two words take nothing (two of the
// four say, falsely, that they never held it - so few are left to prove it that the refund is signed);
// a seat that signed a share of a refund takes no outcome any more; a refund share asked for while the outcome is being taken is not signed. The market
// still settles, by the four seats and those that signed no refund.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { late7, untilTrue } from './late-outcome-fixture.js';
import { askCommit, shareAsk } from './seat-ask.js';
import { standing } from './lock-round-fixture.js';
import { wait } from './window-fixture.js';
import { decodePeerCommitment, encodeCommitments } from '../src/pool-wire.js';
import { toHex } from '../../arena-protocol/src/hash.js';

test('#7117 two words take nothing; a signed refund share and a late outcome exclude each other at one seat, in either order', { timeout: 165000 }, async () => {
  const w = await late7({ askerOut: true, mute: 2 });   // seat 6, which stays VOID here, is the first to combine: another seat takes its turn
  try {
    // TWO OF THE FOUR GAVE NO WORD (a word once given is kept by the others and counts, kanban #6118): two words, and the three seats stay VOID
    const shown = await Promise.all(w.nodes.slice(2, 4).map(async (d) => (await (await w.fetch(`http://127.0.0.1:${d.port}/outcome-held?round=${toHex(w.rid)}`)).json())));
    assert.deepEqual([...new Set(shown.flatMap((o) => [o.held.key, ...((o.carried || {}).words || []).map((x) => x.key)]))].sort(), w.nodes.slice(2, 4).map((d) => toHex(d.round.pubkey)).sort(), 'not two words');
    w.back();
    await wait(3000);
    assert.deepEqual((await w.markets()).slice(4), ['VOID', 'VOID', 'VOID'], 'an outcome was taken on two words');

    const loser = w.played[1], q = `round=${toHex(w.rid)}&entry=${toHex(loser.eid)}`;
    const commit = async (d) => { const r = await askCommit(d, w.nodes[0], w.rid, loser.eid, { fetcher: w.fetch }); assert.equal(r.status, 200, await r.clone().text()); return decodePeerCommitment(new Uint8Array(await r.arrayBuffer())); };
    const share = (d, list) => { const body = encodeCommitments(list); return w.fetch(`http://127.0.0.1:${d.port}/forfeit-share?${q}`, { method: 'POST', body, headers: shareAsk(w.nodes[0], w.rid, loser.eid, body) }); };
    // a list of five: three VOID seats' commitments, and two of them again under other ids
    const given = [];
    for (const d of w.nodes.slice(4)) given.push(await commit(d));
    const ids = new Set(given.map((c) => Number(c.id))), free = [1, 2, 3, 4, 5, 6, 7].filter((i) => !ids.has(i));
    const list = [...given, { ...given[0], id: free[0] }, { ...given[1], id: free[1] }].sort((a, b) => Number(a.id) - Number(b.id));

    // SEAT 6 SIGNS ITS SHARE OF THE REFUND
    const signed = await share(w.nodes[6], list);
    assert.equal(signed.status, 200, await signed.clone().text());
    assert.equal(w.nodes[6].round.lockFate(`${toHex(loser.outpoint.txid)}:${loser.outpoint.outIdx}`).state, 'RETURNING');

    // SEAT 5 IS ASKED FOR ITS SHARE, and takes the outcome while it rebuilds the lock
    const contractId = w.port.contractId.bind(w.port);
    let release, reached; const held = new Promise((r) => { release = r; }), waiting = new Promise((r) => { reached = r; });
    let hang = true;
    w.port.contractId = async (f) => { if (hang) { hang = false; reached(); await held; } return contractId(f); };
    const asked = share(w.nodes[5], list);
    await waiting;
    w.denies.clear();
    const took = await untilTrue(async () => (await w.markets())[5] === 'FINAL', 15000);
    release();
    const late = await asked;
    assert.ok(took, 'seat 5 did not take the outcome');
    assert.equal(late.status, 409, 'a refund share was signed after the outcome was taken');
    assert.match(await late.text(), /is not refunded at this signer node now/);
    assert.equal(w.nodes[5].round.db.prepare("SELECT COUNT(*) AS n FROM lock_fates WHERE state = 'RETURNING'").get().n, 0);

    assert.ok(await untilTrue(async () => (await standing(w.a, w)).state === 'ACCEPTED', 40000), 'the market did not settle');
    assert.deepEqual(await w.markets(), ['FINAL', 'FINAL', 'FINAL', 'FINAL', 'FINAL', 'FINAL', 'VOID'], 'the seat that signed a refund took the outcome');
  } finally { await w.close(); }
});
