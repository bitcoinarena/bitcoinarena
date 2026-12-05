// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q93 outsider-gossip-1 (gap in #2752 / #2155): a stranger who knows a public entry id (GET /txs) and its verified lock fields
// (GET /order-locks, public) re-posts the IDENTICAL, already verified stake lock to POST /lock again and again. #2752 moved only the
// field checks before the federation question, so fields that ARE the entry's lock pass them: every replay asks the federation again
// (status, contract id, expiration, gifts, fee gate - the seat's one stake-lock lane) AND fans out to every peer seat of the round
// (GET /lock-namer per replay via namersAtPeers, and a lockTaken pass of GET /order-locks), all answered 201, with no limit.
// SAFE: a re-hand of a lock this seat already verified for the same entry, with the same fields, is answered from what is stored -
// no new federation question and no new peer asks per replay.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lockRound, lockAndPlay } from './lock-round-fixture.js';
import { LOSER } from './window-fixture.js';
import { lockFieldsToJson } from '../../arena-protocol/src/stake-lock.js';
import { toHex } from '../../arena-protocol/src/hash.js';

test('wf1489 q93 outsider-gossip-1: replaying a verified stake lock costs no federation questions and no peer fan-out', { timeout: 120000 }, async () => {
  const w = await lockRound({ endMs: Date.now() + 60000 });
  const realFetch = globalThis.fetch;
  try {
    const played = await lockAndPlay(w, LOSER, { noMarks: true });
    const d = w.a;
    await new Promise((ok) => setTimeout(ok, 2500));   // the honest pass of the lock relay is over
    const counts = { status: 0, contractId: 0, lockNamer: 0, orderLocks: 0 };
    const st = w.port.status.bind(w.port), cid = w.port.contractId.bind(w.port);
    w.port.status = async (...a) => { counts.status++; return st(...a); };
    w.port.contractId = async (...a) => { counts.contractId++; return cid(...a); };
    globalThis.fetch = (u, o) => {
      const s = String(u && u.url ? u.url : u);
      if (s.includes('/lock-namer')) counts.lockNamer++;
      if (s.includes('/order-locks')) counts.orderLocks++;
      return realFetch(u, o);
    };
    const N = 20;
    const said = new Map();
    const body = JSON.stringify(lockFieldsToJson(played.fields));
    for (let i = 0; i < N; i++) {
      const r = await realFetch(`http://127.0.0.1:${d.port}/lock?entry=${toHex(played.eid)}`, { method: 'POST', body });
      const k = `${r.status} ${(await r.text()).trim().slice(0, 70)}`;
      said.set(k, (said.get(k) || 0) + 1);
      await new Promise((ok) => setTimeout(ok, 120));
    }
    await new Promise((ok) => setTimeout(ok, 2500));   // let any lock pass the replays started run
    console.log('  MEASURED q93-outsider-gossip-1:', JSON.stringify({ replays: N, counts, answers: [...said] }));
    assert.ok(counts.status + counts.contractId <= 2,
      `${N} replays of one already verified lock asked the federation ${counts.status} status + ${counts.contractId} contract-id questions`);
    assert.ok(counts.lockNamer + counts.orderLocks <= 2,
      `${N} replays of one already verified lock made the seat ask its peers ${counts.lockNamer} GET /lock-namer + ${counts.orderLocks} GET /order-locks`);
  } finally { globalThis.fetch = realFetch; await w.close(); }
});
