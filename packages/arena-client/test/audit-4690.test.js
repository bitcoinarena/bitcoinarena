// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4690 (audit wf20-c1-page-play-1).
// wf20-c1-page-play-1 (gap in #4262: the fix covers the batches, not the marks).
// #4262 ruled that a home seat which closes the player's /play socket and refuses every new upgrade must not gate publishing:
// drain() now sends the held batches to the peers while the home socket is down. But markNow() still returns at once while
// `!this.sock` ("marksSkipped"), and so does the final mark finish() sends (markNow(..., { final: true })) - and the waited-mark
// path answers `skippedNoSocket`. So one home seat (1 of n) that closes the socket and refuses upgrades - its HTTP doors
// still answering - keeps EVERY later checkpoint, the first mark and the final mark included, from every honest seat: the
// peers hold the player's inputs but no mark over them. A run whose first mark never reaches a seat is FORFEIT at the
// first-mark window; a DELIVERED run whose final mark never reaches one closes on its previous mark. The #4262 card's own
// effect line said "no mark can follow"; only the batch half was fixed.
// SAFE BEHAVIOUR asserted here: a mark (and the final mark) whose inputs the honest peer holds reaches that peer while the
// home seat refuses the socket - the peer stores it.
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

async function cutHome(fr, client) {
  fr.cut = true;                                   // the home seat refuses every new /play socket (HTTP still answers) ...
  for (const c of fr.wss.clients) c.close();       // ... and closes the one the player has
  for (let i = 0; i < 100 && client.sock; i++) await wait(10);
}

test('audit-4690-a: the first mark reaches the honest peer while the home seat refuses the /play socket', async () => {
  const { a, b, fr, client, rid, eid } = await rig();
  try {
    await cutHome(fr, client);
    await drive(client, 30);
    await drive(client, 30);
    await settle(client, b, rid, eid, 60);
    assert.equal(ticksAt(b, rid, eid), 60, 'the #4262 fix holds: the honest peer holds the player\'s 60 signed ticks');
    const m = await race(client.markNow(HASH, 60), 8000);
    await wait(200);
    const peerMarks = await marksAt(b, rid, eid);
    console.log('  FACTS:', JSON.stringify({ peerTicks: ticksAt(b, rid, eid), peerMarks, mark: m ? { answer: m.answer, skippedNoSocket: !!m.skippedNoSocket } : null,
      marksSkipped: client.marksSkipped, upgradesRefused: fr.refused, state: client.state, ended: client.ended }));
    assert.ok(peerMarks >= 1,
      `one home seat that refuses the socket keeps the run's first mark from every honest seat: the peer holds the 60 ticks and ${peerMarks} marks (skipped ${client.marksSkipped})`);
  } finally { client.ended = true; client.close(); await fr.close(); await a.close(); await b.close(); }
});

test('audit-4690-b: the final mark (finish) reaches the honest peer while the home seat refuses the /play socket', async () => {
  const { a, b, fr, client, rid, eid } = await rig();
  try {
    await drive(client, 30);
    const first = await race(client.markNow(HASH, 30), 8000);
    assert.ok(first && first.live, `a mark at tick 30 went live on both seats before the cut (${first && first.answer})`);
    const before = await marksAt(b, rid, eid);
    await cutHome(fr, client);
    await drive(client, 30);
    await settle(client, b, rid, eid, 60);
    assert.equal(ticksAt(b, rid, eid), 60, 'the honest peer holds every tick the player signed');
    const done = await race(client.finish({ stateHash: '6b'.repeat(32), tick: 60, why: 'the core said DELIVERED at tick 60' }), 10000);
    await wait(200);
    const after = await marksAt(b, rid, eid);
    console.log('  FACTS:', JSON.stringify({ peerTicks: ticksAt(b, rid, eid), peerMarksBefore: before, peerMarksAfter: after,
      finalMark: done && done.mark ? { answer: done.mark.answer, skippedNoSocket: !!done.mark.skippedNoSocket } : done && done.mark, ending: client.ending }));
    assert.ok(after > before,
      `one home seat that refuses the socket keeps the DELIVERED run's final mark from every honest seat: the peer holds ${after} marks, as before the cut (${before})`);
  } finally { client.ended = true; client.close(); await fr.close(); await a.close(); await b.close(); }
});
