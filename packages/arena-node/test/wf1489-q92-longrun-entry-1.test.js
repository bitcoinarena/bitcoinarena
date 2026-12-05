// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q92 longrun-entry 1 (LONG-RUNNING STATE: a store a stranger grows to a full disk).
// server.js wraps settlements.commit / share / take so that each one that answers ok writes a row into tx_round_events (tx-record.js
// keepRound: "the same thing said again in a row is kept once"). POST /settle-commit and POST /settle-share answer anybody (the unsigned
// bucket, #1494's fix): a stranger draws a pair, posts a list carrying it, draws again, ... - the two "what"s alternate, so EVERY request
// keeps one more row, kept 14 days (KEEP_MS), with no bound per round. At a few hundred requests a second that is gigabytes a day on the
// seat's one store (a full disk stops every door), and GET /tx of any order of that round serves every row.
// The seat's settlement bytes are stubbed (message), as the settlement tests do: in production they are the plan of any round the seat settles.
// SAFE: a stranger's commit/share loop adds a bounded number of rows to one round's record.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { encodeCommitments, decodeCommitments } from '../src/settlement.js';
import * as curve from '../src/curve.js';
import { evenGroupSecret } from '../../arena-protocol/src/frost-bip340.js';
import { trustedDealerSplit } from '../../arena-protocol/src/frost.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { HOSTED } from './plugins/hosted.js';
import { opts } from './window-fixture.js';

const RID = new Uint8Array(32).fill(0x92);
const MSG = new Uint8Array(32).fill(0x93);
const GROUP = evenGroupSecret(0x9292n, curve);
const DEAL = trustedDealerSplit({ secret: GROUP.secret, max: 3, min: 2, coefficients: [7n], curve });
const N = 150;

test('wf1489 q92 longrun-entry 1: a stranger alternating /settle-commit and /settle-share grows tx_round_events without bound', { timeout: 120000 }, async () => {
  const d = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, ...opts });
  try {
    const me = DEAL.shares[0];
    const bytes = { ok: true, txid: toHex(MSG), message: MSG, claimPk: DEAL.groupPublicKey, needed: 2, claims: [], nodes: [new Uint8Array(32), new Uint8Array(32), new Uint8Array(32)],
      contract: { nodes: [] }, plan: { payouts: [], claims: [], nonce: new Uint8Array(32), stakeShares: [] }, signerNode: { id: me.id, share: me.share } };
    d.settlements.message = async () => bytes;   // a round this seat settles (its rebuilt bytes)
    const base = `http://127.0.0.1:${d.port}`, q = `round=${toHex(RID)}`;
    const other = { id: DEAL.shares[1].id, hiding: curve.pointFromScalar(1234n), binding: curve.pointFromScalar(5678n) };   // made up
    const statuses = {};
    for (let i = 0; i < N; i++) {
      const c = await fetch(`${base}/settle-commit?${q}`, { method: 'POST' });
      statuses[`commit${c.status}`] = (statuses[`commit${c.status}`] || 0) + 1;
      if (!c.ok) { await c.text(); continue; }
      const own = decodeCommitments(new Uint8Array(await c.arrayBuffer()))[0];
      const list = [own, other].sort((a, b) => a.id - b.id);
      const s = await fetch(`${base}/settle-share?${q}`, { method: 'POST', body: encodeCommitments(list) });
      statuses[`share${s.status}`] = (statuses[`share${s.status}`] || 0) + 1;
      await s.arrayBuffer();
      await new Promise((r) => setTimeout(r, 2));
    }
    const rows = d.round.db.prepare('SELECT COUNT(*) AS n FROM tx_round_events WHERE round = ?').get(toHex(RID)).n;
    console.log('MEASURED', JSON.stringify({ requests: 2 * N, statuses, tx_round_events_rows: rows }));
    assert.ok(rows <= 16, `${rows} tx_round_events rows kept (14 days) for one round from ${2 * N} unauthenticated requests`);
  } finally { await d.close(); }
});
