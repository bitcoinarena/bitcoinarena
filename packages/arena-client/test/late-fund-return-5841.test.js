// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5841: a pocket.fund answered after the lobby gave up is handed straight back with its very notes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { walletFrameClient, WALLET_FRAME_PROTO } from '../src/wallet-frame.js';

const TRUSTED = 'https://arena-verify.github.io';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('#5841 a late pocket.fund answer with notes is returned at once; a late answer without notes is not', async () => {
  let on = null; const posted = []; const returned = [];
  const frame = { postMessage: (m) => posted.push(m) };
  const c = walletFrameClient(frame, `${TRUSTED}/login.html`, { listen: (f) => { on = f; }, ms: 20, longMs: 40, onLateReturn: (round, r) => returned.push({ round, r }) });
  const session = 'ab'.repeat(32);
  assert.equal((await c.fund({ contract: '00', session })).why, 'the wallet did not answer');
  on({ source: frame, origin: TRUSTED, data: { proto: WALLET_FRAME_PROTO, id: posted[0].id, ok: true, round: 'cd'.repeat(32), ecash: 'notes1' } });
  assert.equal(posted.length, 2, 'the late notes are handed back');
  assert.equal(posted[1].ask, 'pocket.return');
  assert.deepEqual(posted[1].args, { round: 'cd'.repeat(32), ecash: 'notes1', session });
  on({ source: frame, origin: TRUSTED, data: { proto: WALLET_FRAME_PROTO, id: posted[1].id, ok: true } });
  await sleep(5);
  assert.deepEqual(returned, [{ round: 'cd'.repeat(32), r: { proto: WALLET_FRAME_PROTO, id: posted[1].id, ok: true } }]);
  // a second late copy of the same answer does nothing more
  on({ source: frame, origin: TRUSTED, data: { proto: WALLET_FRAME_PROTO, id: posted[0].id, ok: true, round: 'cd'.repeat(32), ecash: 'notes1' } });
  assert.equal(posted.length, 2);
  // a refused fund answered late moves nothing
  await c.fund({ contract: '00', session });
  on({ source: frame, origin: TRUSTED, data: { proto: WALLET_FRAME_PROTO, id: posted[2].id, ok: false, why: 'x' } });
  assert.equal(posted.length, 3);
  // a late answer of a plain read is ignored
  await c.balance();
  on({ source: frame, origin: TRUSTED, data: { proto: WALLET_FRAME_PROTO, id: posted[3].id, ok: true, ecash: 'n', round: 'ee' } });
  assert.equal(posted.length, 4);
});
