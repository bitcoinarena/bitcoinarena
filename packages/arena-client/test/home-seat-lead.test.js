// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHAT THE HOME SEAT DOES HOLDS NOTHING BACK FROM THE OTHER SEATS (kanban #7174, #6815, #7067, #7465, #7602; from the audit's own tests). A home
// seat that is behind is fed beside the run while the peers get the new batches; why it refused is read beside the run; the final mark is
// offered to every seat whatever the home seat answers; and a resume counts the batch that is on its way. Real seats on the counter core,
// each behind a front that passes everything through and can answer late. The honest path beside each: a seat that is only slow is named for
// nothing and ends with the whole run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { WebSocketServer, WebSocket as WS } from 'ws';
import { ed25519 } from '@noble/curves/ed25519.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../../arena-node/src/store.js';
import { serve } from '../../arena-node/src/server.js';
import { Client } from '../src/client.js';
import { encodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { isSignedBatchFrame } from '../../arena-protocol/src/batch.js';
import { MIN_ENTRY_WINDOW_MS } from '../../arena-protocol/src/constants.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId as idOfDonationSet } from '../../arena-protocol/src/donation.js';
import { assumeStakeSeen } from '../../arena-node/test/assignment.js';
import { COUNTER, CONFIGS, COUNTER_GAME, COUNTER_GAME_ID } from '../../arena-node/test/cores/counter.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const FUNDED = { funded: () => true, randomnessFor: () => ({ hash: b32(0xbe), height: 900005, timeMs: 900n }) };
const [LOW] = CONFIGS;

async function front(a) {
  const f = { said: null, http: null, answerMs: 0 };
  const server = http.createServer(async (req, res) => {
    if (f.http && await f.http(req, res)) return;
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
          const own = isBinary && f.said ? f.said(new Uint8Array(data)) : undefined;
          if (own === null) return;
          if (own !== undefined) { down.send(own); return; }
          const answer = await new Promise((ok) => { waiting.push(ok); up.send(data, { binary: isBinary }); });
          if (isBinary && f.answerMs) await wait(f.answerMs);
          down.send(answer.data, { binary: answer.isBinary });
        }).catch(() => {});
      });
      down.on('close', () => { try { up.close(); } catch { /* gone */ } });
      up.on('close', () => { try { down.close(); } catch { /* gone */ } });
    });
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  f.port = server.address().port;
  f.drop = () => { for (const c of wss.clients) c.close(); };
  f.close = () => new Promise((ok) => { for (const c of wss.clients) c.terminate(); server.close(() => ok()); server.closeAllConnections?.(); });
  return f;
}

/** `peers` honest seats beside the home seat, each behind its front. */
async function rig(peers = 1) {
  const seats = [], fronts = [];
  for (let i = 0; i <= peers; i++) { seats.push(await serve(openStore(':memory:'), { plugins: [COUNTER_GAME], port: 0, ...FUNDED })); fronts.push(await front(seats[i])); }
  const session = ed25519.utils.randomSecretKey();
  const contract = {
    networkId: NETWORK_ID_REGTEST, configHash: LOW.hash, censusConfirmations: 6, gameVerifySlots: seats.length, settlementSlots: seats.length,
    gameId: COUNTER_GAME_ID, simCoreHash: fromHex(COUNTER.hash), committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash',
    startTimeMs: 500n + MIN_ENTRY_WINDOW_MS, entryCloseMs: 200000n, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20,
    slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
    donationSetId: idOfDonationSet(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000, censusRoot: b32(2), stakeMsat: 0n, bondMinSats: 50000n,
    blockTicks: LOW.config.ticks, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1,
    rankNumerator: 3, rankDenominator: 4, nodes: seats.map((s) => s.round.pubkey),
  };
  const client = new Client({ base: `http://127.0.0.1:${fronts[0].port}`, core: COUNTER.adapter, sign: (id) => ed25519.sign(id, session), verify });
  client.deliverTo(fronts.slice(1).map((f) => `http://127.0.0.1:${f.port}`));
  const rid = await client.openRound(contract);
  for (const s of seats.slice(1)) {
    const r = await fetch(`http://127.0.0.1:${s.port}/round`, { method: 'POST', body: encodeRoundContract(contract) });
    assert.ok(r.status === 201 || r.status === 200, `the peer took the round (${r.status})`);
  }
  const zero = new Uint8Array(32), none = { txid: zero, outIdx: 0n };
  const entry = { roundId: rid, playerPubkey: b32(5), sessionPubkey: ed25519.getPublicKey(session), stakeCommitment: b32(7), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n,
    joinTick: 0, worldSecret: b32(0x5e), vssSharesRef: zero, stakePoint: new Uint8Array(33), feePreimage: zero, stakeLockOutpoint: none, feeLockOutpoint: none, claimKeyAttestationRef: zero };
  const eid = await client.join(entry);
  for (const s of seats) { assert.ok(s.round.entry(eid), 'every seat holds the entry'); assumeStakeSeen(s.round, entry); }
  await client.connect();
  client.setRound({ roundId: rid, entryId: eid, blockTicks: contract.blockTicks });
  client.sleep = (ms) => wait(Math.min(ms, 50));
  client.onDrop = () => { const p = client.reconnect(); if (p && p.catch) p.catch(() => {}); };   // what the page does on a drop
  const words = [];
  const x = { seats, fronts, home: fronts[0], client, rid, eid, words };
  x.record = (n) => { for (let i = 0; i < n; i++) { const w = [65536, words.length % 4096, 0, 0, 0]; if (client.record(w)) words.push(w); } };
  x.drain = () => { const p = client.drain(); if (p && p.catch) p.catch(() => {}); };
  x.held = (i) => seats[i].round.transcript(rid, eid).ticks;
  x.has = (i, n) => x.held(i).length >= n;
  x.marks = (i) => seats[i].round.db.prepare('SELECT tick FROM checkpoints WHERE round_id = ? AND entry_id = ? ORDER BY tick').all(rid, eid).map((m) => Number(m.tick));
  // the page's loop: it drains ten times a second until `ok` or `ms` is over; answers the ms it took, or null
  x.goOn = async (ok, ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (ok()) return Date.now() - t0; x.drain(); await wait(50); } return ok() ? Date.now() - t0 : null; };
  // every seat's ticks are the ones the player recorded, each at its own tick
  x.right = (i) => assert.deepEqual(x.held(i).map((t) => [t.tick, ...t.words]), words.slice(0, x.held(i).length).map((w, t) => [t, ...w]), `seat ${i} holds the recorded words, each at its own tick`);
  x.close = async () => { client.ended = true; client.close(); for (const f of fronts) await f.close(); for (const s of seats) await s.close(); };
  return x;
}
const REFUSES = (m) => (isSignedBatchFrame(m) ? 'error no' : undefined);

test('a home seat that refused batches and then answers each inside the deadline: the peer gets every new batch meanwhile, the seat is fed on (#7174)', { timeout: 60000 }, async () => {
  const x = await rig();
  try {
    x.record(12); assert.notEqual(await x.goOn(() => x.has(0, 12) && x.has(1, 12), 5000), null);
    x.home.said = REFUSES;
    for (let i = 0; i < 8; i++) { x.record(6); assert.notEqual(await x.goOn(() => x.has(1, x.words.length) && !x.client.publishing, 5000), null); }
    const lacks = x.client.published.length - x.client.homeHolds;
    assert.ok(lacks >= 8, `the home seat lacks what it refused (${lacks})`);
    x.home.said = null; x.home.answerMs = 1500;                                  // from here it takes everything, late: 12 s for the backlog
    x.record(60);
    const took = await x.goOn(() => x.has(1, x.words.length), 9000);
    assert.ok(took !== null && took < 6000, `the peer holds ${x.held(1).length} of ${x.words.length} ticks after ${took} ms`);
    assert.ok(!x.has(0, x.words.length), 'and the home seat was still behind then');
    // the honest path: it is fed to the end, in order, and named for nothing it did not do
    x.home.answerMs = 100;
    assert.notEqual(await x.goOn(() => x.has(0, x.words.length), 20000), null, `the home seat holds ${x.held(0).length} of ${x.words.length}`);
    x.right(0); x.right(1);
    assert.equal(x.client.homeFault, null); assert.equal(x.client.ended, false);
  } finally { await x.close(); }
});

test('an honest seat that takes 1.5 s an answer from the first batch on ends with the whole run and its marks (#7174)', { timeout: 60000 }, async () => {
  const x = await rig();
  try {
    x.home.answerMs = 1500;
    for (let i = 0; i < 20; i++) { x.record(6); x.drain(); await wait(100); }
    const took = await x.goOn(() => x.has(1, 120), 4000);
    assert.ok(took !== null, `the peer holds ${x.held(1).length} of 120`);
    assert.notEqual(await x.goOn(() => x.has(0, 120), 30000), null, `the slow seat holds ${x.held(0).length} of 120`);
    x.right(0); x.right(1);
    x.home.answerMs = 0;
    const done = await x.client.finish({ stateHash: toHex(b32(3)), tick: 120 });
    assert.ok(done.mark);
    assert.notEqual(await x.goOn(() => x.marks(0).includes(120) && x.marks(1).includes(120), 8000), null, 'both seats hold the final mark');
    assert.equal(x.client.homeFault, null); assert.equal(x.client.ending, 'FINISHED');
  } finally { await x.close(); }
});

test('a home seat that refuses a batch and leaves GET /transcript unanswered: the peer gets the batch at once (#6815)', { timeout: 60000 }, async () => {
  const x = await rig();
  try {
    x.record(60); assert.notEqual(await x.goOn(() => x.has(1, 60), 5000), null);
    let reads = 0;
    x.home.said = REFUSES;
    x.home.http = (req) => { if (req.url.startsWith('/transcript')) { reads++; return true; } return false; };
    x.record(60);
    const took = await x.goOn(() => x.has(1, 120), 20000);
    assert.ok(reads > 0, 'the reason was asked for');
    assert.ok(took !== null && took < 5000, `the peer waited ${took} ms for the batch`);
    x.right(1);
  } finally { await x.close(); }
});

for (const lost of [false, true])
  test(`the run's final mark reaches every honest seat when the home seat ${lost ? 'drops the socket' : 'refuses it'} (#7067)`, { timeout: 60000 }, async () => {
    const x = await rig(6);
    try {
      x.record(30); assert.notEqual(await x.goOn(() => [1, 2, 3, 4, 5, 6].every((i) => x.has(i, 30)), 5000), null);
      assert.equal((await x.client.markNow(toHex(b32(1)), 30)).live, true, 'the first mark is carried');
      // the peers are an ordinary way off: the last batch has not reached them when the mark goes out
      const real = x.client.sendPeer.bind(x.client);
      x.client.sendPeer = async (...a) => { await wait(60); return real(...a); };
      x.home.said = (m) => { if (isSignedBatchFrame(m)) return undefined; if (lost) { x.home.drop(); return null; } return 'error a rule of this seat'; };
      x.record(30);
      await x.client.finish({ stateHash: toHex(b32(2)), tick: 60 });
      const got = () => [1, 2, 3, 4, 5, 6].filter((i) => x.marks(i).includes(60)).length;
      await x.goOn(() => got() === 6, 8000);
      assert.equal(got(), 6, `${got()} of 6 honest seats hold the final mark`);
    } finally { await x.close(); }
  });

test('a resume that ends while a batch is on its way to a peer counts that batch: the run goes on, every word at its tick (#7465)', { timeout: 60000 }, async () => {
  const x = await rig();
  try {
    x.record(60); assert.notEqual(await x.goOn(() => x.has(0, 60) && x.has(1, 60) && !x.client.publishing, 5000), null);
    let open; const gate = new Promise((r) => { open = r; }); let asked = 0;
    x.fronts[1].answerMs = 400;
    x.home.http = async (req) => { if (req.url.startsWith('/transcript')) { asked++; await gate; } return false; };
    x.home.drop();
    assert.notEqual(await x.goOn(() => x.client.resuming && asked > 0, 5000), null, 'the reconnect resumes');
    x.record(15); x.drain();
    for (let i = 0; i < 200 && !(x.client.publishing && x.client.published.length > 1 && x.client.nextTick === 60); i++) await wait(2);
    assert.ok(x.client.publishing && x.client.nextTick === 60, 'the batch is on its way');
    open();
    for (let i = 0; i < 200 && x.client.resuming; i++) await wait(5);
    x.fronts[1].answerMs = 0;
    for (let i = 0; i < 3; i++) { x.record(15); x.drain(); await wait(100); }
    assert.notEqual(await x.goOn(() => x.client.ended || (x.has(0, 120) && x.has(1, 120)), 8000), null, `the seats hold ${x.held(0).length} and ${x.held(1).length} of 120`);
    assert.equal(x.client.ended, false, x.client.endingReason);
    x.right(0); x.right(1);
  } finally { await x.close(); }
});

test('a home seat that answers "0" to a batch holds it: the words go out once, each at its tick (#7602)', { timeout: 60000 }, async () => {
  const x = await rig();
  try {
    x.record(30); assert.notEqual(await x.goOn(() => x.has(0, 30) && x.has(1, 30) && !x.client.publishing, 5000), null);
    let zero = 0;
    x.home.said = (m) => { if (!isSignedBatchFrame(m) || zero) return undefined; zero++; x.seats[0].round.signedBatch(m); return '0'; };
    x.record(15); x.drain(); await wait(300);
    x.record(45);
    assert.notEqual(await x.goOn(() => x.client.ended || (x.has(0, 90) && x.has(1, 90)), 8000), null, `the seats hold ${x.held(0).length} and ${x.held(1).length} of 90`);
    assert.equal(zero, 1); assert.equal(x.client.ended, false, x.client.endingReason);
    x.right(0); x.right(1);
    assert.equal(x.client.offered, 90);
  } finally { await x.close(); }
});
