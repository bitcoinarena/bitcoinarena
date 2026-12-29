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
import { isSignedBatchFrame, splitSignedBatch } from '../../arena-protocol/src/batch.js';
import { MIN_ENTRY_WINDOW_MS, STAKE_NOT_SEEN } from '../../arena-protocol/src/constants.js';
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
  const f = { said: null, http: null, answerMs: 0, dropAfter: 0 };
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
          if (isBinary && f.dropAfter > 0) { f.dropAfter--; down.close(); return; }   // taken, and the answer lost with the socket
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
  const x = { seats, fronts, home: fronts[0], client, rid, eid, words, session };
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

test('a batch the home seat took and answered late, then the socket went: the resume finds it there and takes nothing else out of the hold (#7465)', { timeout: 60000 }, async () => {
  const x = await rig();
  try {
    x.record(30); assert.notEqual(await x.goOn(() => x.has(0, 30) && x.has(1, 30) && !x.client.publishing, 5000), null);
    x.home.answerMs = 60000; x.fronts[1].answerMs = 2500;                        // both hold the batch at once and say so late
    x.record(15); x.drain();
    await wait(1300);                                                            // past the lead: the batch is with the peer too
    x.record(45);                                                                // and the player plays on
    x.home.drop();
    for (let i = 0; i < 400 && !x.client.resumedAt; i++) await wait(5);
    x.home.answerMs = 0; x.fronts[1].answerMs = 0;
    assert.notEqual(await x.goOn(() => x.client.ended || (x.has(0, 90) && x.has(1, 90)), 15000), null, `the seats hold ${x.held(0).length} and ${x.held(1).length} of 90`);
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

// THE SOCKET CLOSES ON A BATCH (kanban #6135, #7690): seven seats, the batch is out to the home seat and its answer never comes. Every other seat has every tick once and
// the mark at once, whether the home seat had stored the batch or not - and the same for the run's last ticks, where nobody plays on and nobody drains but `finish`.
const others = [1, 2, 3, 4, 5, 6];
/** Counts the batch frames each other seat is sent, by their bytes. */
const count = (x) => { const sent = new Map(); others.forEach((i) => { x.fronts[i].said = (m) => { if (isSignedBatchFrame(m)) { const k = `${i}:${toHex(m)}`; sent.set(k, (sent.get(k) || 0) + 1); } return undefined; }; }); return sent; };
for (const stored of [true, false])
  for (const last of [false, true])
    test(`the home seat's socket closes on a batch it ${stored ? 'stored' : 'never got'}, ${last ? "in the run's last second" : 'in mid-run'}: every other seat has every tick once and the mark in under 3 s`, { timeout: 60000 }, async () => {
      const x = await rig(6);
      try {
        x.record(30); assert.notEqual(await x.goOn(() => others.every((i) => x.has(i, 30)) && x.has(0, 30) && !x.client.publishing, 5000), null);
        let out = 0; const signed = new Set();
        const real = x.client.sign; x.client.sign = (id) => { signed.add(toHex(id)); return real(id); };
        x.home.said = (m) => { if (!isSignedBatchFrame(m)) return undefined; if (stored) x.seats[0].round.signedBatch(m); out++; return null; };   // taken, never answered
        const sent = count(x);
        x.record(15); x.drain();
        for (let i = 0; i < 400 && !out; i++) await wait(5);
        assert.equal(out, 1, 'the batch is out to the home seat');
        // the game asks for the mark or ends, and nothing drains from here on
        const done = last ? x.client.finish({ stateHash: toHex(b32(2)), tick: 45 }) : x.client.markNow(toHex(b32(1)), 45);
        done.catch(() => {});
        await x.fronts[0].close();
        const t0 = Date.now(), all = () => others.every((i) => x.has(i, 45) && x.marks(i).includes(45));
        while (Date.now() - t0 < 12000 && !all()) await wait(20);
        const ms = Date.now() - t0;
        console.log(`  FACTS closed/${stored ? 'stored' : 'never got'}/${last ? 'last' : 'mid'}: ticks ${others.map((i) => x.held(i).length)}, marks at 45 ${others.filter((i) => x.marks(i).includes(45)).length} of 6 after ${ms} ms, twice ${[...sent.values()].filter((n) => n > 1).length}`);
        assert.ok(all() && ms < 3000, `${others.map((i) => x.held(i).length)} ticks and ${others.filter((i) => x.marks(i).includes(45)).length} marks after ${ms} ms`);
        for (const i of others) x.right(i);
        assert.ok([...sent.values()].every((n) => n === 1), 'no seat was sent a frame twice');
        assert.ok(signed.size <= 2, `the batch and the mark were signed, nothing beside them (${signed.size})`);
        assert.notEqual(x.client.ending, 'VOID', x.client.endingReason);
      } finally { x.fronts[0].close = async () => {}; await x.close(); }
    });

test('a home seat that comes back holding the batch its socket closed on, while the others are asked for it: counted once, the run goes on at every seat', { timeout: 60000 }, async () => {
  for (const stored of [true, false]) {
    const x = await rig(6);
    try {
      x.record(30); assert.notEqual(await x.goOn(() => [0, ...others].every((i) => x.has(i, 30)) && !x.client.publishing, 5000), null);
      others.forEach((i) => { x.fronts[i].answerMs = 400; });                    // the reconnect resumes while the others have not answered yet
      let once = 0;
      x.home.said = (m) => { if (!isSignedBatchFrame(m) || once) return undefined; once++; if (stored) x.seats[0].round.signedBatch(m); setTimeout(x.home.drop, 20); return null; };
      x.record(15); x.drain(); await wait(100);
      x.record(45);
      assert.notEqual(await x.goOn(() => x.client.ended || [0, ...others].every((i) => x.has(i, 90)), 15000), null, `the seats hold ${[0, ...others].map((i) => x.held(i).length)} of 90`);
      assert.equal(once, 1); assert.equal(x.client.ended, false, x.client.endingReason);
      assert.equal(x.client.offered, 90); assert.equal(x.client.nextTick, 90);
      for (const i of [0, ...others]) x.right(i);
    } finally { await x.close(); }
  }
});

test('an ordinary run with every seat well: each seat is sent each batch once, and no list is read', { timeout: 60000 }, async () => {
  const x = await rig(6);
  try {
    const sent = count(x); let home = 0, reads = 0;
    x.home.said = (m) => { if (isSignedBatchFrame(m)) home++; return undefined; };
    for (const f of x.fronts) f.http = (req) => { if (req.url.startsWith('/transcript')) reads++; return false; };
    for (let n = 15; n <= 120; n += 15) { x.record(15); assert.notEqual(await x.goOn(() => [0, ...others].every((i) => x.has(i, n)) && !x.client.publishing, 5000), null); }
    console.log(`  FACTS ordinary: ${home} batches to the home seat, ${[...sent.values()].reduce((a, n) => a + n, 0)} to the six others, ${reads} transcript reads`);
    assert.equal(home, 8); assert.equal([...sent.values()].reduce((a, n) => a + n, 0), 48); assert.equal(sent.size, 48);
    assert.equal(reads, 0);
    for (const i of [0, ...others]) x.right(i);
  } finally { await x.close(); }
});

// THE HOME SEAT DIES ON THE VERY FIRST TICKS (kanban #7690)
const NOT_YET = `error ${STAKE_NOT_SEEN}: test`;
const holds = (x, n) => others.every((i) => x.has(i, n));
/** No two signed batches on one head, no two marks on one parent among the stored ones. */
function noForks(x) {
  const twice = (keys) => keys.length - new Set(keys).size, stored = new Set(x.seats.flatMap((_, i) => x.marks(i)));
  assert.equal(twice([...x.client.signedFrames.values()].map((b) => toHex(splitSignedBatch(b).batch.previousHash))), 0, 'one signed batch on a head');
  assert.equal(twice([...x.client.marks.values()].filter((m) => stored.has(m.tick)).map((m) => m.prev)), 0, 'one mark on a parent');
}

test('the socket closes on the first batch, the others still wait for the stake, the home seat is back and leaves its list open: the run goes on at the others', { timeout: 60000 }, async () => {
  const x = await rig(6);
  try {
    let stake = false;
    x.home.said = (m) => { if (!isSignedBatchFrame(m)) return undefined; x.home.said = null; x.home.http = (req) => req.url.startsWith('/transcript'); x.home.drop(); return null; };
    for (const f of x.fronts.slice(1)) f.said = (m) => (isSignedBatchFrame(m) && !stake ? NOT_YET : undefined);
    setTimeout(() => { stake = true; }, 1500);
    const send = x.client.sendPeer.bind(x.client); x.client.sendPeer = async (...a) => { await wait(100); return send(...a); };
    x.record(30);
    const took = await x.goOn(() => holds(x, 30), 20000);
    console.log(`  FACTS first batch closed: the others hold it after ${took} ms`);
    assert.ok(took !== null && took < 3500, `the others hold it after ${took} ms`);
    assert.equal(x.client.ended, false); noForks(x); for (const i of others) x.right(i);
  } finally { await x.close(); }
});

for (const [what, open] of [['every read', ['/']], ['its marks', ['/checkpoints', '/receipts']], ['the entry', ['/entry']]])
  test(`the socket closes before the first batch and the home seat, back, leaves ${what} open: the others get the first ticks in time`, { timeout: 60000 }, async () => {
    const x = await rig(6);
    try {
      x.home.http = (req) => req.method === 'GET' && open.some((u) => req.url.startsWith(u));
      x.home.drop(); await wait(300);
      x.record(30);
      const took = await x.goOn(() => holds(x, 30), 30000);
      console.log(`  FACTS closed before the first batch, ${what} open: ${took} ms`);
      assert.ok(took !== null && took < 8000, `the others hold it after ${took} ms`);
      noForks(x); for (const i of others) x.right(i);
    } finally { await x.close(); }
  });

test('every seat waits for the stake for 8 s and the home seat leaves its list open: one read at a time, none left after the run', { timeout: 60000 }, async () => {
  const x = await rig(6);
  try {
    let reads = 0, open = 0, most = 0, stake = false;
    x.home.http = (req, res) => { if (!req.url.startsWith('/transcript')) return false; reads++; open++; most = Math.max(most, open); res.on('close', () => { open--; }); return true; };
    for (const f of x.fronts) f.said = (m) => (isSignedBatchFrame(m) && !stake ? NOT_YET : undefined);
    x.record(30);
    await x.goOn(() => false, 8000);
    console.log(`  FACTS stake wait of 8 s: ${reads} reads, at most ${most} open`);
    assert.ok(reads >= 1 && reads <= 3, `${reads} reads`); assert.equal(most, 1); assert.equal(open, 1, 'one is open when the run ends');
    x.client.endRun('test'); await wait(300);
    assert.equal(open, 0, 'and is ended with it');
  } finally { await x.close(); }
});

test('a home seat silent from the first batch on: the first mark is carried inside the 15 s the seats take it', { timeout: 60000 }, async () => {
  const x = await rig(6);
  try {
    x.home.said = () => null; x.home.http = () => true;
    const t0 = Date.now(); let live = null, n = 0;
    while (Date.now() - t0 < 20000 && live === null) {
      if (n < 120) { x.record(6); n += 6; }
      x.drain();
      if (n >= 60 && !x.client.marking) { const p = x.client.markNow(toHex(b32(1)), n); if (p) p.then((r) => { if (r.live && live === null) live = Date.now() - t0; }, () => {}); }
      await wait(100);
    }
    console.log(`  FACTS silent home seat: first mark carried after ${live} ms`);
    assert.ok(live !== null && live < 15000, `after ${live} ms`); noForks(x);
  } finally { await x.close(); }
});

for (const ms of [5000, 20000])
  test(`every line dead for ${ms / 1000} s in mid-run: the run goes on by itself, every word once at its tick`, { timeout: 90000 }, async () => {
    const x = await rig(6);
    try {
      x.record(30); assert.notEqual(await x.goOn(() => x.has(0, 30) && holds(x, 30), 5000), null);
      for (const f of x.fronts) { f.said = () => null; f.http = (req) => { req.socket.destroy(); return true; }; f.drop(); }
      const t0 = Date.now(); while (Date.now() - t0 < ms) { if (x.words.length < 90) x.record(3); x.drain(); await wait(100); }
      for (const f of x.fronts) { f.said = null; f.http = null; f.drop(); }
      const took = await x.goOn(() => x.client.ended || (x.has(0, x.words.length) && holds(x, x.words.length)), 25000);
      console.log(`  FACTS all lines dead ${ms} ms: all seven hold ${x.words.length} ticks ${took} ms after`);
      assert.equal(x.client.ended, false, x.client.endingReason); assert.notEqual(took, null, `${x.seats.map((_, i) => x.held(i).length)}`);
      noForks(x); for (const i of [0, ...others]) x.right(i);
    } finally { await x.close(); }
  });

const rng = (a) => () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
for (const seed of [1, 2, 3])
  test(`random faults at every seat, seed ${seed}: no fork, and after the run's end every seat holds the whole run`, { timeout: 60000 }, async () => {
    const x = await rig(6), r = rng(seed * 7919), c = x.client;
    try {
      c.batchAnswerMs = 700; c.peerAnswerMs = 700;
      for (let i = 0; i < 60; i++) {
        x.record(2); x.drain();
        const n = x.words.length;
        if (n % 10 === 0) { const p = c.markNow(toHex(b32(n % 251)), n); if (p) p.catch(() => {}); }
        if (r() < 0.25) {
          const f = r() < 0.6 ? x.home : x.fronts[1 + Math.floor(r() * 6)], k = Math.floor(r() * 5), long = 200 + r() * 1800;
          if (k === 0) f.drop();
          if (k === 1) f.dropAfter = 1;
          if (k === 2) { f.said = () => null; setTimeout(() => { f.said = null; f.drop(); }, long); }
          if (k === 3) { f.answerMs = Math.floor(r() * 1200); setTimeout(() => { f.answerMs = 0; }, long); }
          if (k === 4) for (const g of x.fronts) if (r() < 0.8) g.dropAfter = 1;
        }
        await wait(100);
      }
      for (const f of x.fronts) { f.said = null; f.dropAfter = 0; f.answerMs = 0; }
      const before = x.seats.map((_, i) => x.held(i).length), t0 = Date.now();
      assert.equal(c.ended, false, c.endingReason);
      const done = c.finish({ stateHash: toHex(b32(251)), tick: 120 });
      while (Date.now() - t0 < 15000 && !x.seats.every((_, i) => x.has(i, 120))) await wait(50);
      await done;
      console.log(`  FACTS seed ${seed}: held ${before} at the end, all after ${Date.now() - t0} ms: ${x.seats.map((_, i) => x.held(i).length)}, final mark ${c.finalMarkSeats()} seats`);
      noForks(x); for (const i of [0, ...others]) { x.right(i); assert.equal(x.held(i).length, 120, `seat ${i}`); }
      assert.equal(c.ending, 'FINISHED');
    } finally { await x.close(); }
  });

test('the page is loaded again in mid-run at another seat while the home seat is dead: the run goes on from the last tick out, no place signed twice', { timeout: 60000 }, async () => {
  const x = await rig(6); let c = null;
  try {
    x.record(30); assert.notEqual(await x.goOn(() => x.has(0, 30) && holds(x, 30), 5000), null);
    x.home.said = () => null; x.home.http = (req) => { req.socket.destroy(); return true; }; x.home.drop();
    x.record(30); assert.notEqual(await x.goOn(() => holds(x, 60) && !x.client.publishing, 8000), null);
    x.client.gone = true; x.client.close();
    c = new Client({ base: `http://127.0.0.1:${x.fronts[1].port}`, core: COUNTER.adapter, sign: (id) => ed25519.sign(id, x.session), verify });
    c.deliverTo([0, 2, 3, 4, 5, 6].map((i) => `http://127.0.0.1:${x.fronts[i].port}`));
    const t0 = Date.now(); await c.connect();
    const back = await c.resumeAfterReload({ roundId: x.rid, entryId: x.eid, blockTicks: 120 });
    const took = Date.now() - t0;
    assert.equal(back.nextTick, 60);
    for (let i = 60; i < 120; i++) { const w = [65536, i, 0, 0, 0]; assert.ok(c.record(w)); x.words.push(w); }
    for (const t1 = Date.now(); Date.now() - t1 < 10000 && !holds(x, 120);) { const p = c.drain(); if (p && p.catch) p.catch(() => {}); await wait(50); }
    console.log(`  FACTS loaded again beside a dead home seat: the run is back after ${took} ms, the others hold ${others.map((i) => x.held(i).length)}`);
    assert.ok(took < 8000, `back after ${took} ms`); assert.equal(c.ended, false, c.endingReason);
    for (const i of others) { assert.equal(x.held(i).length, 120, `seat ${i}`); x.right(i); }
  } finally { if (c) { c.ended = true; c.close(); } await x.close(); }
});

for (const part of ['transcript', 'entry', 'round'])
  test(`every seat refuses the first batch for 2 s and the home seat begins to answer its ${part} and stops: the run is not over, the others get the ticks`, { timeout: 60000 }, async () => {
    const x = await rig(6), others = [1, 2, 3, 4, 5, 6];
    try {
      let begun = 0;
      for (const f of x.fronts) f.said = REFUSES;
      x.home.http = (req, res) => { if (!req.url.startsWith(`/${part}`)) return false; begun++; res.writeHead(200, { 'content-type': 'application/octet-stream' }); res.write(Buffer.from([1])); return true; };
      const t0 = Date.now(); let took = null; x.record(6);
      // looked at past the 5 s limit of that read: a run ended by it ends there
      while (Date.now() - t0 < 12000 && !x.client.ended) {
        x.drain(); await wait(50);
        if (Date.now() - t0 > 2000) for (const f of x.fronts) f.said = null;
        if (took === null && others.every((i) => x.held(i).length === 6)) took = Date.now() - t0;
      }
      assert.ok(begun > 0, `the ${part} was asked for`); assert.equal(x.client.ended, false, x.client.endingReason);
      assert.ok(took !== null && took < 9000, `the others hold them after ${took} ms`); for (const i of others) x.right(i);
    } finally { await x.close(); }
  });
