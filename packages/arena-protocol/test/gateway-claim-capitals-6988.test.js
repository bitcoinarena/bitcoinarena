// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6988: a peg-in still confirming whose transaction id its operator typed in capitals left the whole list of them out, and the health page showed none.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bareGatewayClaim } from '../src/gateway-claim.js';

test('#6988 a txid in capitals is kept, in small letters, and the other entries with it', () => {
  const claim = { node: 'ab'.repeat(32), signature: 'cd'.repeat(64), atMs: '1' };
  const pending = { pegIns: [{ txid: 'AB'.repeat(32), vout: 0, sats: '5000', confirmations: 3, finality: 10 }, { txid: 'cd'.repeat(32), vout: 1 }] };
  const got = bareGatewayClaim({ ...claim, pending }, { beside: true });
  assert.deepEqual(got.pending.pegIns.map((p) => [p.txid, p.vout]), [['ab'.repeat(32), 0], ['cd'.repeat(32), 1]]);
  assert.equal(bareGatewayClaim({ ...claim, pending: { pegIns: [{ txid: 'xy'.repeat(32), vout: 0 }] } }, { beside: true }).pending, undefined, 'what is no txid still is none');
});
