// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// wf1489 n91 fixbypass 1: bypass of kanban #3360 (the final mark's catch-up ends on one seat's unsigned "combined").
// #3360 counts #combined() over the client's bases [home, ...peers] - one vote per URL. The peers come from the join link's
// node list (Client.at -> deliverTo(discovery.nodes), index.html window.ARENA_NODES = the link's nodes), and deliverTo
// only strips a trailing slash: one box named under extra paths in the link is several "seats" here (the trick #2709,
// #3307, #3351, #3753 closed at the other doors). The home seat named under two more paths beside the honest peer makes
// its unsigned {"state":"ACCEPTED"} a majority, and the catch-up stops before the peer that is behind receipts the final mark.
// SAFE: addresses of one host count once (or are bound to distinct committee keys); the honest peer still receipts the mark.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '../src/client.js';
import { splitSigned, decodeCheckpoint, checkpointId } from '../../arena-protocol/src/checkpoint.js';
import { encodeCheckpointReceipt, joinSignedReceipt } from '../../arena-protocol/src/receipt.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const A = b32(0xa1), B = b32(0xb2);
const HOME = 'http://seat-a.example';
const PEER = 'http://seat-b.example';
const receipt = (bytes, node) => joinSignedReceipt(encodeCheckpointReceipt({ checkpointId: checkpointId(decodeCheckpoint(splitSigned(bytes).body)), receivedAtMs: 1n, nodePubkey: node }), new Uint8Array(64));

test('the home seat named under extra paths in the link does not outvote the honest peer on "combined"', async () => {
  const c = new Client({ base: HOME, core: {}, sign: async () => new Uint8Array(64), verify: () => true });
  c.nodes = [A, B];
  c.gameVerifySlots = 2;
  // the link's node list: both seats, plus the home seat's box under two more paths
  c.deliverTo([HOME, PEER, `${HOME}/x`, `${HOME}/y`]);
  for (const p of c.peers) c.peerFeed(p).ticks = 1_000_000;
  c.where = { roundId: b32(0x31), entryId: b32(0x32) };
  c.nextTick = 1000; c.sock = { readyState: 1, send() {}, close() {} };   // the home seat is there and holds the inputs (kanban #7561: one that is not is fed first)
  let toB = 0;
  c.send = async (bytes) => receipt(bytes, A);
  c.sendPeer = async (base, bytes) => (base !== PEER ? 'error no such entry'
    : (++toB < 3 ? 'error expected a tick after 994: that seat does not hold the inputs yet' : receipt(bytes, B)));
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => (String(url).includes('/lock-settlement')
    ? new Response(String(url).startsWith(PEER) ? '{"state":"NONE"}' : '{"state":"ACCEPTED"}') : real(url));
  try {
    const sent = await c.mark('ab'.repeat(32), { roundId: b32(0x31), entryId: b32(0x32), tick: 1000, final: true });
    assert.equal(sent.live, false);
    const why = await Promise.race([c.catchingUp, new Promise((r) => setTimeout(() => r('timeout'), 6000))]);
    assert.equal(why, 'receipted', `the final mark's catch-up ended as '${why}' after ${c.finalRelinks} re-offer(s), peers ${JSON.stringify(c.peers)}: seat B holds ${c.witnessed(sent.id) - 1} receipt of it`);
    assert.equal(c.witnessed(sent.id), 2);
  } finally { globalThis.fetch = real; c.close(); }
});
