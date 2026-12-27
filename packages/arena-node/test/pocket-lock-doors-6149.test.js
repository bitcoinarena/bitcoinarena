// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6149: the stake door and the fee door ask the round whether an entry's lock may be taken (round.js pocketLockRefusal) right before they write it.
// When the round says no is pocket-entry-6149.test.js. And one paid entry through real seats: its two signatures from POST /entry to every table that names it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { lockRound, lockAndPlay } from './lock-round-fixture.js';
import { b32, wait } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { testAttestedGame } from './plugins/sign.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { UP_DOWN_OUTCOMES } from '../../arena-protocol/src/up-down.js';
import { YES } from '../../arena-protocol/src/order-book.js';
import { ENTRY_PROOF_HEADER, pocketEntryDigest } from '../../arena-protocol/src/entry-proof.js';
import { pocketCapMsat, pocketTicketId, pocketTicketToJson } from '../../arena-protocol/src/pocket.js';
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

test('#6149 a paid entry of a player with a ticket: refused at the door without his signature, and with it in every table of every seat, its locks too', { timeout: 170000 }, async () => {
  // the round of 42 keeps the fixture's stock locks (arena-lock.js: a regtest harness's own height)
  Object.assign(process.env, { ARENA_DONATION_NETWORK: 'regtest', ARENA_TEST_NAMED_CLAIM_HEIGHT: '999999999' });
  const market = testAttestedGame({ name: 'btc-updown-15m-pocket-6149', outcomes: [...UP_DOWN_OUTCOMES] });
  const w = await lockRound({ n: 3, stakeMsat: 10_000n, endMs: Date.now() + 1800000,
    round: { gameId: market.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(TEST_DONATION_SET_KEYS_REGTEST.recipients), entryCloseMs: 900000n, protocolVersion: 42, marketKind: 'pool' },
    serveOpts: { plugins: [NEXTBLOCK, market.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchTimer: false } });
  try {
    skipTo(Number(w.c.committeeTimeMs) + 100);
    const secret = sha256(new TextEncoder().encode('ARENA/test/pocket-doors-6149')), player = { ...who, key: schnorr.getPublicKey(secret) };
    const ticket = { hoster: w.c.nodes[2], round: w.rid, player: player.key, claimKey: schnorr.getPublicKey(b32(0x62)), amountMsat: pocketCapMsat(w.c), expiryMs: w.c.entryCloseMs, issuedMs: BigInt(w.nodes[0].round.now()) };
    const ask = JSON.stringify({ ticket: pocketTicketToJson(ticket), playerSig: toHex(schnorr.sign(pocketTicketId(ticket), secret)) });
    for (const d of w.nodes) { const r = await fetch(`http://127.0.0.1:${d.port}/pocket-ticket`, { method: 'POST', body: ask }); assert.equal(r.status, 200, await r.text()); }
    const signedBy = (key) => (session, eid) => Uint8Array.from([...session, ...schnorr.sign(pocketEntryDigest(eid), key)]);
    const enter = (proof, more = {}) => lockAndPlay(w, player, { noMarks: true, pick: YES, proof, ...more });
    await assert.rejects(enter('sign'), /did not sign this entry/);
    await assert.rejects(enter(signedBy(b32(0x63))), /does not verify/);
    assert.deepEqual(w.nodes.map((d) => d.round.entriesOf(w.rid).length), [0, 0, 0], 'neither left a row');
    // the third seat gets nothing from the player: what it holds, the others handed on
    const { eid } = await enter(signedBy(secret), { unreached: [2] });
    const third = w.nodes[2].round;
    for (const until = Date.now() + 15000; Date.now() < until && !(third.entry(eid) && third.stakeLock(eid) && third.feeLock(eid));) await wait(100);
    for (const [i, { round, port }] of w.nodes.entries()) {
      const rows = (sql) => round.db.prepare(sql).all(Buffer.from(eid));
      assert.deepEqual(rows('SELECT round_id FROM entries WHERE entry_id = ?').map((r) => toHex(r.round_id)), [toHex(w.rid)], `seat ${i}: entries`);
      assert.deepEqual(rows('SELECT player_pk FROM entry_lock_names WHERE entry_id = ?').map((r) => toHex(r.player_pk)), [toHex(player.key), toHex(player.key)], `seat ${i}: the stake lock and the fee lock it names`);
      assert.deepEqual(rows('SELECT length(proof) AS n FROM entry_proofs WHERE entry_id = ?').map((r) => r.n), [128], `seat ${i}: both signatures`);
      assert.equal(round.entrySignedByPlayer(eid, player.key), true, `seat ${i}`);
      assert.ok(round.stakeLock(eid) && round.feeLock(eid), `seat ${i}: both locks`);
      const served = await fetch(`http://127.0.0.1:${port}/entry?id=${toHex(eid)}`);
      assert.equal(served.headers.get(ENTRY_PROOF_HEADER), toHex(round.entryProof(eid)), `seat ${i} serves the entry with both`);
    }
    // WHAT HE LOCKED, SAID BY A SEAT THAT NEVER HELD THE LOCKS (kanban #6677): shown by one that does, it asks the federation itself, for stock locks too
    third.stakeLock = third.feeLock = () => null;
    skipTo(Number(w.c.entryCloseMs) + Number(third.entryCloseGraceMs || 0) + 1000);
    const word = async (i, shown) => (await fetch(`http://127.0.0.1:${w.nodes[i].port}/pocket-locked`, { method: 'POST', body: JSON.stringify({ round: toHex(w.rid), player: toHex(player.key), ...(shown && { shown }) }) })).json();
    const has = await word(0), status = w.port.status;
    assert.ok(has.ok && BigInt(has.amountMsat) > 0n && has.lock && !has.lock.stake.arena, `setup: ${JSON.stringify(has).slice(0, 200)}`);
    assert.equal((await word(2)).amountMsat, '0');
    w.port.status = async (o) => ({ ...(await status(o)), stored: null });
    assert.equal((await word(2, has)).amountMsat, '0', 'a lock the federation does not hold counts for nothing');
    w.port.status = status;
    skipTo(testNow() + 61000);   // the seat that showed it is taken at its word again
    assert.equal((await word(2, has)).amountMsat, has.amountMsat, 'the same amount, so a threshold can stand over it');
  } finally { await w.close(); }
});
