// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A ROUND UNDER THE WITHDRAWN CUSTODY IS NO ROUND HERE, PAST ROUNDS INCLUDED (RULED 2026-09-22 22:59).
//
// §23.6: "a record from before this ruling that carries the old value is not a round of this network and
// is neither decoded, replayed, settled, listed nor counted; a node that holds such a record treats it as
// it treats bytes that do not parse." Two doors to that: a byte-0 contract posted to `/round` is refused
// as bytes that do not parse - not a custody-specific 409 - and nothing of it is stored; and a store that
// already holds byte-0 rows, from before the ruling, answers them as absent after a restart, while the
// bytes stay where they are (absent, not deleted).
// A PAYING ROUND OPENS ONLY ON A SIGNER NODE THAT REACHES A FEDERATION (RULED 2026-09-25): this file's paying-round
// daemons get the lock fixture's port - the test federation, two gateways, zero base fee. Contracts unchanged.
import { lockPort, bondedChainSlot, bondedChainFor } from './lock-fixture.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { openStore, OPEN, CLOSED } from '../src/store.js';
import { serve } from '../src/server.js';
import { contractFor, opts, b32 } from './window-fixture.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { toHex, taggedHash } from '../../arena-protocol/src/hash.js';
import { TAG } from '../../arena-protocol/src/constants.js';
import { HOSTED } from './plugins/hosted.js';

/** The FEDERATION round's bytes with another custody byte - the byte just before federation_id on the wire. */
function underByte(c, byte) {
  const bytes = encodeRoundContract(c);
  const at = Buffer.from(bytes).toString('hex').indexOf(Buffer.from(c.federationId).toString('hex'));
  assert.ok(at > 0 && at % 2 === 0, 'the federation_id is not in the encoding');
  const old = Uint8Array.from(bytes);
  assert.equal(old[at / 2 - 1], 1, 'the custody byte of a FEDERATION round is not 1');
  old[at / 2 - 1] = byte;
  return old;
}

const count = (db) => db.prepare('SELECT COUNT(*) AS n FROM rounds').get().n;

// BYTE 0 IS BYTE 2 (RULED 2026-09-24, the enum slice's second cut): no door answers the withdrawn custody's byte any differently from a
// byte this network never had. A new paying round is FEDERATION, byte 1, and is taken; the same fields under another byte are bytes that
// do not parse.
test('POST /round takes a contract under byte 1 and refuses it under byte 0 and byte 2 as one and the same unparseable bytes: nothing stored, its id absent', async () => {
  // ON A CHAIN THAT BONDS THE ROUND'S TWO NODES (RULED 2026-09-25): the one daemon and a keyless placeholder, so the claim
  // key is claimKeyFor's. A node with a chain view checks every round's census; only censusRoot changes.
  const slot = bondedChainSlot(lockPort());
  const d = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, ...opts, stakeLocks: slot.port, chainFor: slot.chainFor, randomnessFor: slot.randomnessFor, claimKeyFor: () => new Uint8Array(33).fill(2) });
  try {
    const bonded = (c) => ({ ...c, censusRoot: bondedChainFor(c.nodes, c, slot, { endpoints: [`ws://127.0.0.1:${d.port}`] }).censusRoot });
    const c = bonded(contractFor([d.round.pubkey, b32(0x33)], 3000n, ['wss://r.example']));
    const post = async (body) => { const r = await fetch(`http://127.0.0.1:${d.port}/round`, { method: 'POST', body }); return [r.status, (await r.text()).trim()]; };
    const asked = async (id) => (await fetch(`http://127.0.0.1:${d.port}/round?id=${toHex(id)}`)).status;
    const [[s0, w0], [s2, w2]] = [await post(underByte(c, 0)), await post(underByte(c, 2))];
    const absent = [await asked(taggedHash(TAG.roundContract, underByte(c, 0))), await asked(taggedHash(TAG.roundContract, underByte(c, 2)))];
    const storedAfterRefusals = count(d.round.db);
    const [taken] = await post(encodeRoundContract(c));
    const oneAsked = await asked(roundId(c));
    console.log('  FACTS:', JSON.stringify({ byte0: [s0, w0], byte2: [s2, w2], absent, storedAfterRefusals, byte1: taken, byte1Id: oneAsked, stored: count(d.round.db) }));
    assert.deepEqual([s0, s2], [400, 400], 'a withdrawn byte was answered as something other than bytes that do not parse');
    assert.equal(w0, 'that is not a round this signer node opens: custody byte 0 is not a custody of this network: the one value is FEDERATION');
    assert.equal(w2, w0.replace('byte 0', 'byte 2'), 'the two bodies differ beyond the digit');
    for (const w of [w0, w2]) assert.equal(w.includes('THRESHOLD_LN'), false, `the refusal names the withdrawn custody: ${w}`);
    assert.deepEqual(absent, [404, 404], 'the id of the refused bytes is answered as a round');
    assert.equal(storedAfterRefusals, 0, 'something of either post was stored');
    assert.equal(taken, 201, 'the same contract under FEDERATION was not taken');
    assert.equal(oneAsked, 200);
    assert.equal(count(d.round.db), 1);
  } finally { await d.close(); }
});

// A STORED BYTE-0 ROUND IS NEVER LISTED, READ, REPLAYED, SETTLED OR COUNTED (§23.6, past rounds included), and its bytes stay where they
// are (absent, not deleted). BEFORE THE RULING a node that ran under the old decoder kept such rows open and closed, beside a FEDERATION
// round: written straight into the table, as that node's store holds them.
test('a restart on a store holding byte-0 and byte-2 rows answers every one as absent and alike: unlisted, unread, unsettled, uncounted, their bytes kept', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'arena-withdrawn-'));
  const path = join(dir, 'node.db');
  try {
    const first = openStore(path);
    const fed = contractFor([b32(0x11), b32(0x33)], 3000n, ['wss://r.example']);
    const put = first.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, ?, ?)');
    put.run(roundId(fed), encodeRoundContract(fed), OPEN, 1);
    const rows = [];
    for (const [byte, state, served] of [[0, OPEN, 31], [0, CLOSED, 32], [2, OPEN, 33], [2, CLOSED, 34]]) {
      const bytes = underByte({ ...fed, slashMinimumServed: served }, byte);
      const id = taggedHash(TAG.roundContract, bytes);
      put.run(id, bytes, state, served);
      rows.push({ byte, state, id });
    }
    const stored = (db) => db.prepare('SELECT round_id, contract FROM rounds ORDER BY opened_ms').all().map((r) => [toHex(r.round_id), toHex(r.contract)]);
    const before = stored(first);
    first.close();
    // RESTARTED ON THAT STORE under this decoder. Starting at all is part of the claim: a close-resume or a listing that decoded the old
    // rows would throw here.
    const d = await serve(openStore(path), { plugins: HOSTED, port: 0, ...opts });
    try {
      const lobby = await (await fetch(`http://127.0.0.1:${d.port}/rounds`)).text();
      const settled = await (await fetch(`http://127.0.0.1:${d.port}/settled?since=0`)).json();
      const open = d.round.openRounds().map((r) => toHex(r.roundId));
      const closed = d.round.closedRounds().map(toHex);
      const answers = [];
      for (const r of rows) {
        const hex = toHex(r.id);
        answers.push({
          byte: r.byte, state: r.state,
          lobby: lobby.includes(hex),
          get: (await fetch(`http://127.0.0.1:${d.port}/round?id=${hex}`)).status,
          read: d.round.get(r.id),
          settle: await d.settlements.settle(r.id),
          close: await d.verifier.retryClose(r.id, b32(1)),
        });
      }
      const fedAsked = (await fetch(`http://127.0.0.1:${d.port}/round?id=${toHex(roundId(fed))}`)).status;
      console.log('  FACTS:', JSON.stringify({ answers, settledRounds: settled.rounds.length, open: open.length, closed: closed.length, fedAsked, rowsAfter: count(d.round.db) }));
      const shape = ({ lobby: l, get, read, settle, close }) => JSON.stringify({ l, get, read, settle: settle.why, close: close.why });
      assert.deepEqual(open, [toHex(roundId(fed))], 'a withdrawn-byte round is listed as open');
      assert.deepEqual(closed, [], 'a withdrawn-byte round is listed as closed');
      for (const a of answers) {
        assert.equal(a.lobby, false, `the lobby lists the byte-${a.byte} ${a.state} round`);
        assert.equal(a.get, 404);
        assert.equal(a.read, null);
        assert.equal(a.settle.ok, false); assert.match(a.settle.why, /no such round/);
        assert.equal(a.close.stored, false); assert.match(a.close.why, /no such round/);
        assert.equal(shape(a), shape(answers[0]), 'a byte-0 row and a byte-2 row are answered differently');
      }
      assert.equal(settled.rounds.length, 0, '/settled counts a withdrawn-byte round');
      assert.equal(fedAsked, 200);
      // ABSENT, NOT DELETED: every row and every byte is where it was.
      assert.deepEqual(stored(d.round.db), before, 'the store was written to');
    } finally { await d.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
