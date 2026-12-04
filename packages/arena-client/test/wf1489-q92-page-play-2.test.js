// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q92 page-play 2 (find only). ONE HOME SEAT THAT DROPS THE /play SOCKET AND TAKES NO NEW ONE keeps every later signed batch
// from every peer. #2515/#3036/#3167/#3172 made a home seat that REFUSES, answers junk or stays SILENT on an open socket unable to
// gate publishing: the batch goes to the peers. A CLOSED socket still gates it: drain() sends nothing while there is no socket or a
// reconnect is in flight ('nothing goes out while there is no socket' / 'while a reconnect is still resuming'), and reconnect()
// retries the same home seat for ever - there is no other way out to the peers. So a home seat that closes the socket at tick T and
// refuses every upgrade after it (its HTTP doors still answer) leaves the honest peers holding the first T ticks of the run for good,
// and the committee scores the stopped run. (The fixture is the r1120b-refute-12 one: a real home seat behind a pass-through front,
// and a real honest peer.)
// SAFE BEHAVIOUR asserted here: the honest peer ends up holding every tick the player signed.
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId as idOfDonationSet } from '../../arena-protocol/src/donation.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import { WebSocketServer, WebSocket as WS } from 'ws';
import { ed25519 } from '@noble/curves/ed25519.js';
import { schnorr } from '@noble/curves/secp256k1.js';

import { openStore } from '../../arena-node/src/store.js';
import { serve } from '../../arena-node/src/server.js';
import { Client } from '../src/client.js';
import { entryId as entryIdOf, encodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { MIN_ENTRY_WINDOW_MS, TYPE_SIGNED_INPUT_BATCH } from '../../arena-protocol/src/constants.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { assumeStakeSeen } from '../../arena-node/test/assignment.js';
import { HOSTED } from '../../arena-node/test/plugins/hosted.js';

const require = createRequire(import.meta.url);
const core = require('../../nextblock/dist/blwp-core.js');
const b32 = (n) => new Uint8Array(32).fill(n);
const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const FUNDED = { funded: () => true, randomnessFor: () => ({ hash: b32(0xbe), height: 900005, timeMs: 900n }) };
const HONEST = [45875, 22000, 0, 0, 0];

/**
 * THE MALICIOUS HOME SEAT: a real seat (`a`) behind a front that passes every HTTP request and /play frame through
 * unchanged - until `lie` is set; then it answers each signed input batch itself with `lie(bytes)` and keeps it from `a`.
 */
async function maliciousFront(a) {
  const front = { lie: null };
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);
    try {
      const r = await fetch(`http://127.0.0.1:${a.port}${req.url}`, {
        method: req.method, headers: { 'content-type': req.headers['content-type'] || 'application/octet-stream' },
        body: req.method === 'GET' || req.method === 'HEAD' ? undefined : body,
      });
      const out = Buffer.from(await r.arrayBuffer());
      const headers = {};
      r.headers.forEach((v, k) => { if (k !== 'content-length' && k !== 'transfer-encoding' && k !== 'connection') headers[k] = v; });
      res.writeHead(r.status, headers);
      res.end(out);
    } catch (e) { res.writeHead(502); res.end(String(e.message)); }
  });
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    if (front.cut) { front.refused = (front.refused || 0) + 1; socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, (down) => {
      const up = new WS(`ws://127.0.0.1:${a.port}/play`);
      const waiting = [];
      let chain = new Promise((ok, no) => { up.once('open', ok); up.once('error', no); });
      up.on('message', (data, isBinary) => {
        const w = waiting.shift();
        if (w) w({ data, isBinary });
      });
      down.on('message', (data, isBinary) => {
        chain = chain.then(async () => {
          const bytes = new Uint8Array(data);
          if (!isBinary && front.muteWatch && String(data).startsWith('watch ')) return;   // q92: a watch left unanswered
          if (isBinary && front.lie && bytes[0] === TYPE_SIGNED_INPUT_BATCH) {
            const said = front.lie(bytes);
            if (said === null) return;          // the seat says nothing at all
            down.send(said, { binary: typeof said !== 'string' });
            return;
          }
          const answer = await new Promise((ok) => { waiting.push(ok); up.send(data, { binary: isBinary }); });
          down.send(answer.data, { binary: answer.isBinary });
        }).catch(() => {});
      });
      down.on('close', () => { try { up.close(); } catch { /* gone */ } });
      up.on('close', () => { try { down.close(); } catch { /* gone */ } });
    });
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  front.port = server.address().port;
  front.wss = wss;
  front.close = () => new Promise((ok) => { for (const c of wss.clients) c.terminate(); server.close(() => ok()); server.closeAllConnections?.(); });
  return front;
}

async function rig() {
  const a = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, ...FUNDED });   // the home seat
  const b = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, ...FUNDED });   // an honest peer
  const front = await maliciousFront(a);
  const session = ed25519.utils.randomSecretKey();
  const sign = (id) => ed25519.sign(id, session);
  const contract = {
    networkId: NETWORK_ID_REGTEST, configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 6,
    gameVerifySlots: 2, settlementSlots: 2, gameId: NEXTBLOCK_GAME_ID, simCoreHash: TRUCK_CORE_HASH,
    committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash',
    startTimeMs: 500n + MIN_ENTRY_WINDOW_MS, entryCloseMs: 200000n,
    objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20,
    slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'], donationSetId: idOfDonationSet(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000,
    censusRoot: b32(2), stakeMsat: 0n, bondMinSats: 50000n, blockTicks: BLOCK_TICKS,
    exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
    timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4,
    nodes: [a.round.pubkey, b.round.pubkey],
  };
  const client = new Client({ base: `http://127.0.0.1:${front.port}`, core, sign, verify });
  client.deliverTo([`http://127.0.0.1:${b.port}`]);
  const rid = await client.openRound(contract);
  const r = await fetch(`http://127.0.0.1:${b.port}/round`, { method: 'POST', body: encodeRoundContract(contract) });
  assert.ok(r.status === 201 || r.status === 200, `the peer took the round (${r.status})`);
  const entry = {
    roundId: rid, playerPubkey: b32(5), sessionPubkey: ed25519.getPublicKey(session),
    stakeCommitment: b32(7), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n,
    joinTick: 0, worldSecret: b32(0x5e), vssSharesRef: new Uint8Array(32), stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32), stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, claimKeyAttestationRef: new Uint8Array(32),
  };
  const eid = await client.join(entry);
  assert.deepEqual(eid, entryIdOf(entry));
  for (const n of [a, b]) { assert.ok(n.round.entry(eid), 'both seats hold the entry'); assumeStakeSeen(n.round, entry); }
  await client.connect();
  client.setRound({ roundId: rid, entryId: eid, blockTicks: contract.blockTicks });
  return { a, b, front, client, rid, eid };
}

let recorded = 0;
const race = (p, ms) => Promise.race([p, wait(ms)]);
async function drive(client, n) {
  for (let i = 0; i < n; i++) client.record([HONEST[0], HONEST[1] + (recorded++ % 4096), 0, 0, 0]);
  for (let i = 0; i < 60; i++) {
    const p = client.drain();
    if (p) { try { await race(p, 300); } catch { /* the refusal is the measurement */ } }
    if (client.recovering) { try { await race(client.recovering, 300); } catch { /* named on the client */ } }
    await wait(3);
    if ((!client.hold.length && !client.publishing) || client.ended) break;
  }
}
const ticksAt = (node, rid, eid) => node.round.transcript(rid, eid).ticks;
async function settle(client, node, rid, eid, want) {
  for (let i = 0; i < 100; i++) {
    client.pumpPeers();
    await wait(20);
    if (ticksAt(node, rid, eid).length >= want) return;
  }
}
async function driveShort(client, n) {
  for (let i = 0; i < n; i++) client.record([HONEST[0], HONEST[1] + (recorded++ % 4096), 0, 0, 0]);
  for (let i = 0; i < 8; i++) {
    const p = client.drain();
    if (p) { try { await race(p, 300); } catch { /* the refusal is the measurement */ } }
    await wait(20);
    if (!client.hold.length || client.ended) break;
  }
}
const say = (c) => `(client ended=${c.ended} ${c.endingReason || ''}; held ${c.hold.length}; publishing ${!!c.publishing}; stakeWaits ${c.stakeWaits}; interrupted ${c.batchesInterrupted})`;


test('wf1489-q92-page-play-2: a home seat that closes the play socket and refuses every new one does not keep the signed batches from the honest peer', async () => {
  const { a, b, front, client, rid, eid } = await rig();
  client.onDrop = () => { const r = client.reconnect(); if (r && r.catch) r.catch(() => {}); };   // what the page does on a drop
  try {
    await drive(client, 30);
    await drive(client, 30);
    await settle(client, b, rid, eid, 60);
    assert.equal(ticksAt(b, rid, eid).length, 60, 'the honest peer holds the player\'s first 60 ticks');
    // THE HOME SEAT'S MOVE: the play socket closed, and no new one taken (every other door still answers)
    front.cut = true;
    for (const c of front.wss.clients) c.close();
    await wait(200);
    for (let k = 0; k < 4; k++) await driveShort(client, 15);
    await settle(client, b, rid, eid, 120);
    console.log('  FACTS:', JSON.stringify({ peerTicks: ticksAt(b, rid, eid).length, homeTicks: ticksAt(a, rid, eid).length, upgradesRefused: front.refused || 0,
      state: client.state, drops: client.drops, held: client.hold.length, ended: client.ended, published: client.published.length }));
    assert.equal(ticksAt(b, rid, eid).length, 120,
      `one home seat that closed the socket keeps the player's signed ticks from every peer: the honest peer holds ${ticksAt(b, rid, eid).length} of 120 ${say(client)}`);
  } finally { client.ended = true; client.close(); await front.close(); await a.close(); await b.close(); }
});

// THE SAME GATE WITH THE SOCKET BACK AND EVERY DOOR ANSWERING: reconnect() re-sends 'watch' with plain send() (no deadline), and
// drain() returns `this.reconnecting` until that answer comes. One home seat that takes the new socket, serves the resume, and
// leaves only the 'watch' unanswered keeps every later batch from every peer the same way.
test('wf1489-q92-page-play-2b: a home seat that takes the new socket but never answers the re-sent watch does not keep the signed batches from the honest peer', async () => {
  const { a, b, front, client, rid, eid } = await rig();
  client.onDrop = () => { const r = client.reconnect(); if (r && r.catch) r.catch(() => {}); };
  try {
    const w = await client.watch(rid, eid);
    assert.match(String(w), /^watching /, 'the page watches its round, as it does');
    await drive(client, 30);
    await drive(client, 30);
    await settle(client, b, rid, eid, 60);
    assert.equal(ticksAt(b, rid, eid).length, 60, 'the honest peer holds the player\'s first 60 ticks');
    front.muteWatch = true;
    for (const c of front.wss.clients) c.close();
    await wait(1500);
    for (let k = 0; k < 4; k++) await driveShort(client, 15);
    await settle(client, b, rid, eid, 120);
    console.log('  FACTS:', JSON.stringify({ peerTicks: ticksAt(b, rid, eid).length, homeTicks: ticksAt(a, rid, eid).length,
      state: client.state, sockOpen: !!(client.sock && client.sock.readyState === 1), reconnecting: !!client.reconnecting, held: client.hold.length, ended: client.ended }));
    assert.equal(ticksAt(b, rid, eid).length, 120,
      `one home seat that leaves the re-sent watch unanswered keeps the player's signed ticks from every peer: the honest peer holds ${ticksAt(b, rid, eid).length} of 120 ${say(client)}`);
  } finally { client.ended = true; client.close(); await front.close(); await a.close(); await b.close(); }
});
