// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4081: "Send the update now" - the owner's press runs the address clock's pass at once (no 10-min wait after a failed try), posts
// once and says what came of it; a second press within a minute is refused with the wait.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nodeState } from '../../arena-installer/src/state.js';
import { followReach } from '../../arena-installer/src/reach-follow.js';
import { createUpdateNow, outcomeOf, PRESS_GAP_MS } from '../src/reach-update-now.js';

const OLD = 'https://dead-quick-tunnel.trycloudflare.com', NEW = 'https://node7.tail1234.ts.net';
const T0 = Date.parse('2026-12-07T12:00:00Z');

function node(refreshAnswer) {
  const home = mkdtempSync(join(tmpdir(), 'reach4081-'));
  const st = nodeState(home);
  // the update failed 2 min ago (the tunnel was broken): the clock would wait 8 more minutes
  st.save({ reach: { mode: 'tailscale', url: NEW }, bond: { txid: '77'.repeat(32), vout: 0 }, endpointUpdate: { endpoint: NEW, why: 'checked from outside first: not reached', atMs: T0 - 120000 } });
  const calls = [];
  const refresh = async ({ state }) => {
    calls.push(1);
    const r = refreshAnswer();
    // as the real refresh (change-roles.js refreshEndpoint): the address its advert names too - an update is on its way only while it is the newest (kanban #4497)
    if (r.ok) state.save({ advertEndpoint: NEW, endpointUpdate: { endpoint: NEW, txid: r.update.txid, atMs: T0 } });
    return r;
  };
  const pass = (o = {}) => followReach({ home, publicEndpoint: NEW, censusRead: true, ownEndpoints: [OLD], refresh, removeTunnel: async () => ({ ok: true }), nowMs: T0, ...o });
  return { home, calls, pass };
}

test('the press runs the pass at once, posts once and says sent; a second press within a minute is refused with the wait', async () => {
  const { home, calls, pass } = node(() => ({ ok: true, update: { txid: 'ab'.repeat(32) } }));
  await pass();
  assert.equal(calls.length, 0, 'the 10-min clock waits after a failed try');
  const u = createUpdateNow({ run: () => pass({ now: true }) });
  const r = await u.press(T0);
  assert.equal(r.status, 200);
  assert.equal(calls.length, 1, 'posted once');
  assert.equal(r.body.ok, true); assert.equal(r.body.sent, true); assert.equal(r.body.txid, 'ab'.repeat(32));
  assert.match(r.body.why, /sent; the network takes it about 12 blocks later/);
  assert.equal(JSON.parse(readFileSync(join(home, 'state.json'), 'utf8')).endpointUpdate.txid, 'ab'.repeat(32));
  const again = await u.press(T0 + 20000);
  assert.equal(again.status, 429);
  assert.equal(again.body.waitS, 40);
  assert.match(again.body.why, /try again in 40 s/);
  assert.equal(calls.length, 1, 'nothing run on the refused press');
  const later = await u.press(T0 + PRESS_GAP_MS);
  assert.equal(later.status, 200);
  assert.equal(calls.length, 1, 'an update on its way is not posted twice');
  assert.equal(later.body.sent, true); assert.equal(later.body.already, true);
});

test('refused: the reason comes back; nothing to send says why', async () => {
  const { calls, pass } = node(() => ({ ok: false, why: 'the node wallet has 0 sat, the update needs 1800' }));
  const r = await createUpdateNow({ run: () => pass({ now: true }) }).press(T0);
  assert.equal(calls.length, 1);
  assert.equal(r.status, 200); assert.equal(r.body.sent, false);
  assert.equal(r.body.why, 'the node wallet has 0 sat, the update needs 1800');
  assert.equal(outcomeOf({ did: [], view: { censusRead: true, censusNamesNew: true, bonded: true, update: null } }).why, 'the network has your current address already: no update needed');
  assert.match(outcomeOf({ did: [], view: { censusRead: true, bonded: false, update: null } }).why, /no bond yet/);
  assert.match(outcomeOf(null).why, /could not run the update now/);
  const thrown = await createUpdateNow({ run: async () => { throw new Error('x'); } }).press(T0);
  assert.equal(thrown.status, 200); assert.equal(thrown.body.sent, false);
});
