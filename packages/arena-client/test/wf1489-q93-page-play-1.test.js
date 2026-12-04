// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q93-page-play-1 (attacker audit, angle: the player page against ONE malicious seat).
//
// #3214 bounded a peer seat's answer to a batch (PEER_ANSWER_MS): "a peer that has not answered in that many ms is read as
// gone". The deadline is only started once the peer's /play socket is OPEN - sendPeer() first awaits peerLink(base), whose
// `opening` promise settles only on the socket's 'open' or 'error' event and has no deadline of its own. ONE committee seat
// whose advertised endpoint takes the TCP connection and never answers the WebSocket upgrade keeps that promise pending:
// its feed never ends, awaitPeers() never returns, and #carriedByPeers (reached on any home refusal - including an honest
// home seat's 'stake not seen' to the first batch, #3177) holds batch() for good. Publishing never settles and the honest
// peer that already counted the stake gets no tick.
//
// SAFE BEHAVIOUR asserted here: a peer whose socket never opens is bounded like a silent open one - the batch the honest
// home seat answered with a stake wait is carried by the honest peer and batch() returns.
// CONTROL (passes on 9481286c8): the same peer as an OPEN socket that never answers (the #3214 case).
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId as idOfDonationSet } from '../../arena-protocol/src/donation.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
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
 * THE HONEST HOME SEAT WHOSE STAKE VIEW LAGS (the #3177/#3214 state): a real seat (`a`) behind a pass-through front that
 * answers the FIRST signed batch 'stake not seen' (as an honest seat answers before its stake read lands) and passes every
 * later frame through unchanged - so the client's catch-up hands `a` that batch again afterwards.
 */
async function laggingHome(a) {
  const front = { stakeWaits: 1 };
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
    wss.handleUpgrade(req, socket, head, (down) => {
      const up = new WS(`ws://127.0.0.1:${a.port}/play`);
      const waiting = [];
      let chain = new Promise((ok, no) => { up.once('open', ok); up.once('error', no); });
      up.on('message', (data, isBinary) => { const w = waiting.shift(); if (w) w({ data, isBinary }); });
      down.on('message', (data, isBinary) => {
        chain = chain.then(async () => {
          const bytes = new Uint8Array(data);
          if (isBinary && front.stakeWaits > 0 && bytes[0] === TYPE_SIGNED_INPUT_BATCH) {
            front.stakeWaits--;
            down.send('error stake not seen: its stake lock has not been verified by this signer node (§23.1 step 5)');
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
  front.close = () => new Promise((ok) => { for (const c of wss.clients) c.terminate(); server.close(() => ok()); server.closeAllConnections?.(); });
  return front;
}

/** THE HOSTILE PEER SEAT, as a raw TCP listener: takes the connection and never answers the WebSocket upgrade. */
async function upgradeNeverAnswered() {
  const socks = new Set();
  const server = net.createServer((s) => { socks.add(s); s.on('error', () => {}); s.on('data', () => {}); });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  return { port: server.address().port, close: () => new Promise((ok) => { for (const s of socks) s.destroy(); server.close(() => ok()); }) };
}

/** CONTROL: the hostile peer seat as an OPEN socket that never answers a frame (#3214's case, bounded since). */
async function openButSilent() {
  const server = http.createServer((req, res) => { res.writeHead(404); res.end(); });
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => wss.handleUpgrade(req, socket, head, (ws) => { ws.on('message', () => {}); }));
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  return { port: server.address().port, close: () => new Promise((ok) => { for (const c of wss.clients) c.terminate(); server.close(() => ok()); server.closeAllConnections?.(); }) };
}

async function rig(hostile) {
  const a = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, ...FUNDED });   // the honest home seat
  const b = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, ...FUNDED });   // an honest peer seat
  const front = await laggingHome(a);
  const c = await hostile();                                                                // the ONE hostile peer seat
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
  client.peerAnswerMs = 1500;   // the #3214 bound, shortened for the test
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
  for (const n of [a, b]) { assert.ok(n.round.entry(eid), 'both honest seats hold the entry'); assumeStakeSeen(n.round, entry); }
  // the hostile seat is one more committee peer the page delivers to (its endpoint is its own advert's)
  client.deliverTo([`http://127.0.0.1:${b.port}`, `http://127.0.0.1:${c.port}`]);
  await client.connect();
  client.setRound({ roundId: rid, entryId: eid, blockTicks: contract.blockTicks });
  return { a, b, c, front, client, rid, eid };
}

const ticksAt = (node, rid, eid) => node.round.transcript(rid, eid).ticks;

for (const [name, hostile, control] of [
  ['a peer seat that takes the TCP connection and never answers the WebSocket upgrade', upgradeNeverAnswered, false],
  ['control: a peer seat whose socket opens and never answers a frame (#3214)', openButSilent, true],
]) {
  test(`wf1489-q93-page-play-1: ${name} does not hold publishing once the honest home seat waits on the stake`, async () => {
    const { a, b, c, front, client, rid, eid } = await rig(hostile);
    try {
      for (let i = 0; i < 30; i++) client.record([HONEST[0], HONEST[1] + i, 0, 0, 0]);
      const p = client.drain();
      const settled = await Promise.race([Promise.resolve(p).then(() => 'settled', () => 'settled'), wait(15000).then(() => 'STILL WAITING')]);
      for (let i = 0; i < 50 && ticksAt(b, rid, eid).length < 30; i++) await wait(20);
      // and the run goes on: 30 more ticks are recorded and drained (the home seat now passes everything through)
      for (let i = 30; i < 60; i++) client.record([HONEST[0], HONEST[1] + i, 0, 0, 0]);
      const q = client.drain();
      await Promise.race([Promise.resolve(q).catch(() => {}), wait(4000)]);
      for (let i = 0; i < 50 && ticksAt(b, rid, eid).length < 60; i++) { client.pumpPeers(); await wait(20); }
      assert.equal(settled, 'settled',
        `one hostile peer seat holds the player's publishing: the batch the honest home seat answered with a stake wait is still `
        + `in flight 15 s later (publishing ${!!client.publishing}; of 60 recorded ticks the honest peer holds ${ticksAt(b, rid, eid).length}, `
        + `the honest home seat ${ticksAt(a, rid, eid).length}; held on the page ${client.hold.length}; peersUnanswered ${client.peersUnanswered})`);
      assert.equal(ticksAt(b, rid, eid).length, 60, `the honest peer carries the run (${ticksAt(b, rid, eid).length} of 60)`);
      void control;
    } finally { client.close(); await front.close(); await c.close(); await a.close(); await b.close(); }
  });
}
