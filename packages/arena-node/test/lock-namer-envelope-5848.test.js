// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5848 round 2, ruling 16890: a seat that verifies a lock asks the round's other seats who named it first (GET /lock-namer) and read the
// answer up to 64 KiB. The answer carries one entry and up to LOCK_NAMER_CLAIMS claimed entries in hex, so a seat holding one 4,096-outpoint
// entry answered 328,624 bytes and its word was dropped. The read now goes up to lockNamerMaxBytes(), and not one byte further.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { lockRound, lockAndPlay } from './lock-round-fixture.js';
import { b32 } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { lockFieldsToJson } from '../src/stake-lock-signer-node.js';
import { LOCK_NAMER_CLAIMS, lockNamerAnswer, lockNamerMaxBytes } from '../src/lock-namer-answer.js';
import { encodeEntryContract } from '../../arena-protocol/src/contracts.js';
import { entryMaxBytes } from '../../arena-protocol/src/audit-answers.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const player = (name, n) => ({ name, key: b32(n), worldSecret: new Uint8Array(32), ticks: 0, words: () => [0, 0, 0, 0, 0] });

test('the envelope is one entry and LOCK_NAMER_CLAIMS claimed entries at their widest, in hex, and the JSON around them', () => {
  const entries = (1 + LOCK_NAMER_CLAIMS) * 2 * entryMaxBytes();
  assert.ok(lockNamerMaxBytes() > entries && lockNamerMaxBytes() < entries + 4096, `${lockNamerMaxBytes()} bytes for ${entries} of entries`);
});

test('a seat reads a peer\'s GET /lock-namer whole at the envelope and keeps the claim it shows; one byte more is refused', { timeout: 240000 }, async () => {
  const w = await lockRound({ endMs: Math.max(testNow(), Date.now()) + 600000 });
  const asked = new Map();   // player key in hex -> how often the peer was asked for it
  const answers = new Map();   // player key in hex -> the body the peer sends
  const peer = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://peer');
    const body = url.pathname === '/lock-namer' ? answers.get(url.searchParams.get('player')) : null;
    if (!body) { res.writeHead(404); return res.end(); }
    asked.set(url.searchParams.get('player'), (asked.get(url.searchParams.get('player')) || 0) + 1);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.write(body);   // no content-length: the reader has to count
    res.end();
  });
  await new Promise((r) => peer.listen(0, '127.0.0.1', r));
  try {
    skipTo(Number(w.c.committeeTimeMs) + 20);
    const seat = w.nodes[0], base = `http://127.0.0.1:${seat.port}`;
    // each player's entry and claim reach both seats and no lock is handed; then the asking seat loses the claim, and only its peer can show it
    const enter = async (name, n, bytes) => {
      const p = await lockAndPlay(w, player(name, n), { only: [], noMarks: true });
      const sig = w.nodes[1].round.lockClaim(p.eid);
      assert.ok(sig, 'the other seat holds the claim');
      seat.round.db.prepare('DELETE FROM lock_claims WHERE entry_id = ?').run(Buffer.from(p.eid));
      assert.equal(seat.round.lockClaim(p.eid), null);
      const named = { entryId: p.eid, joinedMs: 1, bytes: encodeEntryContract(p.entry), sig };
      const said = JSON.stringify(lockNamerAnswer(named, [named], false));
      answers.set(toHex(p.entry.playerPubkey), Buffer.from(said.padEnd(bytes, ' ')));
      return p;
    };
    const whole = await enter('whole', 0x61, lockNamerMaxBytes()), past = await enter('past', 0x62, lockNamerMaxBytes() + 1);
    seat.verifier.peers = [`http://127.0.0.1:${peer.address().port}`];
    for (const p of [whole, past]) {
      const locked = await fetch(`${base}/lock?entry=${toHex(p.eid)}`, { method: 'POST', body: JSON.stringify(lockFieldsToJson(p.fields)) });
      assert.equal(locked.status, 201, await locked.text());
      assert.ok(asked.get(toHex(p.entry.playerPubkey)) >= 1, `the peer was asked for ${toHex(p.entry.playerPubkey)}`);
    }
    assert.deepEqual(seat.round.lockClaim(whole.eid), w.nodes[1].round.lockClaim(whole.eid), `an answer of ${lockNamerMaxBytes()} bytes was not read`);
    assert.equal(seat.round.lockClaim(past.eid), null, `an answer of ${lockNamerMaxBytes() + 1} bytes was read`);
  } finally { peer.closeAllConnections(); peer.close(); await w.close(); }
});
