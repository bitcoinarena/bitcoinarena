// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// audit-4717 (kanban #4717, audit wf20-c1-page-play-2) (gap in #4262 variant b: the deadline went on the re-sent watch, not on the resume's reads).
// #4262 (b): a home seat that took the new /play socket and never answered the re-sent 'watch' held every later batch from every
// seat, because drain() returns `this.reconnecting` while a reconnect has a socket open ("it is resuming"). The fix gave the WATCH
// a deadline (#sendWithin). The resume itself - GET /transcript (readInputs: a signed read, then an unsigned one), /entry, /round,
// /checkpoints, /receipts - runs before the watch with only READ_MS = 30 s per read and no deadline of its own. So one home seat
// that takes the new socket and lets its GET /transcript hang keeps every signed batch from every honest seat for 60 s (two reads
// of 30 s), and as long as it likes by answering each read just inside 30 s and dropping the socket again after the resume - and
// the marks time out meanwhile, since no seat gets the inputs they come from. Same effect as #4262: the honest peers hold the run
// only as far as the tick that seat chose.
// SAFE BEHAVIOUR asserted here: while the home seat stalls the resume, the honest peer still gets the ticks the player records.
// (Rig: wf1489-q92-page-play-2's pass-through front over a real home seat, on the counter core.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { WebSocketServer, WebSocket as WS } from 'ws';
import { ed25519 } from '@noble/curves/ed25519.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../../arena-node/src/store.js';
import { serve } from '../../arena-node/src/server.js';
import { Client } from '../src/client.js';
import { entryId as entryIdOf, encodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { MIN_ENTRY_WINDOW_MS } from '../../arena-protocol/src/constants.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId as idOfDonationSet } from '../../arena-protocol/src/donation.js';
import { assumeStakeSeen } from '../../arena-node/test/assignment.js';
import { COUNTER, CONFIGS, COUNTER_GAME, COUNTER_GAME_ID } from '../../arena-node/test/cores/counter.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const FUNDED = { funded: () => true, randomnessFor: () => ({ hash: b32(0xbe), height: 900005, timeMs: 900n }) };
const [LOW] = CONFIGS;

/** The home seat: a real seat behind a front that passes every HTTP request and /play frame through - until `cut`. */
async function front(a) {
  const f = { cut: false, refused: 0 };
  const server = http.createServer(async (req, res) => {
    if (f.stall && req.method === 'GET' && req.url.startsWith('/transcript')) { f.stalled = (f.stalled || 0) + 1; return; }   // taken, never answered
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
    if (f.cut) { f.refused++; socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, (down) => {
      const up = new WS(`ws://127.0.0.1:${a.port}/play`);
      const waiting = [];
      let chain = new Promise((ok, no) => { up.once('open', ok); up.once('error', no); });
      up.on('message', (data, isBinary) => { const w = waiting.shift(); if (w) w({ data, isBinary }); });
      down.on('message', (data, isBinary) => {
        chain = chain.then(async () => {
          const answer = await new Promise((ok) => { waiting.push(ok); up.send(data, { binary: isBinary }); });
          down.send(answer.data, { binary: answer.isBinary });
        }).catch(() => {});
      });
      down.on('close', () => { try { up.close(); } catch { /* gone */ } });
      up.on('close', () => { try { down.close(); } catch { /* gone */ } });
    });
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  f.port = server.address().port;
  f.wss = wss;
  f.close = () => new Promise((ok) => { for (const c of wss.clients) c.terminate(); server.close(() => ok()); server.closeAllConnections?.(); });
  return f;
}

async function rig() {
  const a = await serve(openStore(':memory:'), { plugins: [COUNTER_GAME], port: 0, ...FUNDED });   // the home seat
  const b = await serve(openStore(':memory:'), { plugins: [COUNTER_GAME], port: 0, ...FUNDED });   // an honest peer
  const fr = await front(a);
  const session = ed25519.utils.randomSecretKey();
  const sign = (id) => ed25519.sign(id, session);
  const contract = {
    networkId: NETWORK_ID_REGTEST, configHash: LOW.hash, censusConfirmations: 6,
    gameVerifySlots: 2, settlementSlots: 2, gameId: COUNTER_GAME_ID, simCoreHash: fromHex(COUNTER.hash),
    committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash',
    startTimeMs: 500n + MIN_ENTRY_WINDOW_MS, entryCloseMs: 200000n,
    objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20,
    slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
    donationSetId: idOfDonationSet(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000,
    censusRoot: b32(2), stakeMsat: 0n, bondMinSats: 50000n, blockTicks: LOW.config.ticks,
    exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
    timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4,
    nodes: [a.round.pubkey, b.round.pubkey],
  };
  const client = new Client({ base: `http://127.0.0.1:${fr.port}`, core: COUNTER.adapter, sign, verify });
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
  client.sleep = (ms) => wait(Math.min(ms, 50));
  client.onDrop = () => { const p = client.reconnect(); if (p && p.catch) p.catch(() => {}); };   // what the page does on a drop
  return { a, b, fr, client, rid, eid };
}

let recorded = 0;
const race = (p, ms) => Promise.race([p, wait(ms)]);
async function drive(client, n) {
  for (let i = 0; i < n; i++) client.record([65536, (recorded++ % 4096), 0, 0, 0]);
  for (let i = 0; i < 40; i++) {
    const p = client.drain();
    if (p) { try { await race(p, 300); } catch { /* measured below */ } }
    await wait(20);
    if ((!client.hold.length && !client.publishing) || client.ended) break;
  }
}
const ticksAt = (node, rid, eid) => node.round.transcript(rid, eid).ticks.length;
async function settle(client, node, rid, eid, want) {
  for (let i = 0; i < 100; i++) { client.pumpPeers(); await wait(20); if (ticksAt(node, rid, eid) >= want) return; }
}
async function marksAt(node, rid, eid) {
  const r = await fetch(`http://127.0.0.1:${node.port}/checkpoints?round=${toHex(rid)}&entry=${toHex(eid)}`);
  await r.arrayBuffer();
  return Number(r.headers.get('x-checkpoints') || 0);
}
const HASH = '5a'.repeat(32);


test('audit-4717: a home seat that takes the new socket and stalls the resume\'s GET /transcript does not keep the signed batches from the honest peer', async () => {
  const { a, b, fr, client, rid, eid } = await rig();
  try {
    await drive(client, 30);
    await drive(client, 30);
    await settle(client, b, rid, eid, 60);
    assert.equal(ticksAt(b, rid, eid), 60, 'the honest peer holds the player\'s first 60 ticks');
    // THE HOME SEAT'S MOVE: the play socket closed; the new one is taken, and the resume's GET /transcript is never answered
    fr.stall = true;
    for (const c of fr.wss.clients) c.close();
    for (let i = 0; i < 200 && !(client.reconnecting && client.sock && client.sock.readyState === 1); i++) await wait(10);
    const t0 = Date.now();
    for (let k = 0; k < 4; k++) await drive(client, 15);
    for (let i = 0; i < 40 && Date.now() - t0 < 6000; i++) { await drive(client, 0); await settle(client, b, rid, eid, 120); }
    console.log('  FACTS:', JSON.stringify({ peerTicks: ticksAt(b, rid, eid), homeTicks: ticksAt(a, rid, eid), waitedMs: Date.now() - t0, transcriptReadsStalled: fr.stalled || 0,
      state: client.state, sockOpen: !!(client.sock && client.sock.readyState === 1), reconnecting: !!client.reconnecting, held: client.hold.length, ended: client.ended }));
    assert.equal(ticksAt(b, rid, eid), 120,
      `one home seat that stalls the resume keeps the player's signed ticks from every peer: the honest peer holds ${ticksAt(b, rid, eid)} of 120 after ${Date.now() - t0} ms (held ${client.hold.length})`);
  } finally { client.ended = true; client.close(); await fr.close(); await a.close(); await b.close(); }
});
