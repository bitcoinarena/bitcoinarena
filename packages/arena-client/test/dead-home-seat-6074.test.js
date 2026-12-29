// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6074 (devnet 2026-12-22, round 1dc7670a): the seat that hosts a run is killed for good. For about a minute nothing of the run went to any other seat;
// every tick went out only once the run was over. Three ways a dead seat looks from the browser: its proxy answers 502, nothing answers, it takes nothing.
// (Rig: audit-4717's front over a real home seat, on the counter core.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { WebSocketServer, WebSocket as WS } from 'ws';
import { ed25519 } from '@noble/curves/ed25519.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../../arena-node/src/store.js';
import { serve } from '../../arena-node/src/server.js';
import { Client } from '../src/client.js';
import { entryId as entryIdOf, encodeRoundContract, decodeRoundContract, decodeEntryContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { identityBoundDigest, identityHostKey } from '../../arena-protocol/src/identity-proof.js';
import { identityProofDigest } from '../src/seat-identity.js';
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
  const f = { cut: false, dead: null, refused: 0 };
  const server = http.createServer(async (req, res) => {
    if (f.dead === '502') { res.writeHead(502); res.end('proxy: connect ECONNREFUSED'); return; }
    if (f.dead === 'silent' || f.dead === 'vanished') return;   // the connection is taken, no answer ever comes
    if (f.dead) { req.socket.destroy(); return; }
    if (f.half && req.url.startsWith('/transcript')) { f.halfAsked = (f.halfAsked || 0) + 1; res.writeHead(503); res.end('starting'); return; }   // just restarted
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
  const open = new Set(); server.on('connection', (x) => { open.add(x); x.on('close', () => open.delete(x)); });
  server.on('upgrade', (req, socket, head) => {
    if (f.dead === '502') { f.refused++; socket.write('HTTP/1.1 502 Bad Gateway\r\ncontent-length: 0\r\nconnection: close\r\n\r\n'); socket.destroy(); return; }
    if (f.dead === 'silent' || f.noSocket) { f.refused++; return; }
    if (f.openMs) { const ms = f.openMs; f.openMs = 0; setTimeout(() => server.emit('upgrade', req, socket, head), ms); return; }   // a slow line: this one opens late
    if (f.dead || f.cut) { f.refused++; socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, (down) => {
      const up = new WS(`ws://127.0.0.1:${a.port}/play`);
      up.on('error', () => {});   // the seat behind it is killed while this one still connects: the rig's own socket, not the client's
      const waiting = [];
      let chain = new Promise((ok, no) => { up.once('open', ok); up.once('error', no); });
      chain.catch(() => {});   // killed before it was open and before anything was said: nobody waits for it
      up.on('message', (data, isBinary) => { const w = waiting.shift(); if (w) w({ data, isBinary }); });
      down.on('message', (data, isBinary) => {
        if (f.half) return;   // just restarted: the socket is taken, its questions are not answered yet
        if (f.dead === 'vanished') return;   // machine or tunnel gone: the socket still reads open, nothing is answered
        chain = chain.then(async () => {
          const answer = await new Promise((ok) => { waiting.push(ok); up.send(data, { binary: isBinary }); });
          if (f.slowMs) await wait(f.slowMs);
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
  f.close = () => new Promise((ok) => { for (const c of wss.clients) c.terminate(); for (const x of open) x.destroy(); server.close(() => ok()); server.closeAllConnections?.(); });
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



// THE BUILT GAME'S BRIDGE (net.tick of the pinned Unity framework): it records, then sends batches and marks ONLY while `client.state` reads 'ready'. The hosted shell's
// drivesOn (tools/hosted-nextblock/shell.js) is what lets it go on; NB_BARE=1 runs the same without it.
const W = {}; new Function('window', 'globalThis', 'self', 'document', readFileSync(new URL('./fixtures/nextblock-shell-v16.js', import.meta.url), 'utf8'))(W, W, W, undefined);
function bridge(client) {
  if (!process.env.NB_BARE) W.NB_HOSTED.drivesOn(client);
  let seen = 0; const quiet = (p) => { if (p && p.catch) p.catch(() => {}); };
  return { tick(n = 1) { for (let i = 0; i < n; i++) { client.record([65536, (recorded++ % 4096), 0, 0, 0]); seen++; if (client.state !== 'ready') continue; if (seen % 6 === 0) quiet(client.drain()); if (seen % 60 === 0) quiet(client.markNow(HASH, seen)); } }, get seen() { return seen; } };
}
for (const how of ['502', 'broken', 'silent'])
  for (const before of [30, 0])
    test(`#6074 the hosting seat dies ${before ? 'in mid-run' : 'while the run waits for its start'} (${how}): the other seat gets ticks and the first mark while the player still drives`, async () => {
      const { a, b, fr, client, rid, eid } = await rig();
      try {
        const net = bridge(client);
        if (before) { net.tick(before); await settle(client, b, rid, eid, before); assert.equal(ticksAt(b, rid, eid), before); }
        fr.dead = how; for (const c of fr.wss.clients) c.terminate(); await a.close(); await wait(150);
        const t0 = Date.now(); let first = null, mark = null;
        while (Date.now() - t0 < 20000 && (mark === null || ticksAt(b, rid, eid) < 120)) {
          if (net.seen < 120) net.tick(6);
          await wait(100); if (first === null && ticksAt(b, rid, eid) > before) first = Date.now() - t0;
          if (mark === null && await marksAt(b, rid, eid) > 0) mark = Date.now() - t0;
        }
        console.log(`  FACTS ${how}/${before}: other seat ${ticksAt(b, rid, eid)} of 120 ticks, first after ${first} ms, first mark after ${mark} ms, state ${client.state}, link ${client.linkState}`);
        assert.ok(first !== null && first < 5000, `the other seat got nothing for ${first ?? Date.now() - t0} ms`);
        assert.ok(mark !== null && mark < 15000, 'the first mark never reached the other seat: a late start, the run is refused');
        assert.equal(ticksAt(b, rid, eid), 120);
      } finally { client.ended = true; client.close(); await fr.close(); await b.close(); try { await a.close(); } catch { /* down */ } }
    });
for (const before of [30, 0])
  test(`#6090 the hosting seat's machine vanishes behind an open socket, ${before ? 'in mid-run' : 'before the start'}: noticed, and the first mark is in time`, async () => {
    const { a, b, fr, client, rid, eid } = await rig(); let stop = () => {};
    try {
      const net = bridge(client);
      const alive = () => fetch(`http://127.0.0.1:${fr.port}/hosting/ready`, { signal: AbortSignal.timeout(2000) }).then((x) => x.status < 500);
      if (!process.env.NB_BARE) stop = W.NB_HOSTED.watchHome(client, { lateMs: 2000, everyMs: 250, alive });
      if (before) { net.tick(before); await settle(client, b, rid, eid, before); }
      fr.dead = 'vanished'; await wait(100);
      const t0 = Date.now(); let mark = null;
      while (Date.now() - t0 < 24000 && (mark === null || ticksAt(b, rid, eid) < 120)) { if (net.seen < 120) net.tick(3); await wait(400);   // the rig's round is 120 ticks long: spread over some 12 s, so the player still drives when the seat is found gone, as in a run
        if (mark === null && await marksAt(b, rid, eid) > 0) mark = Date.now() - t0; }
      console.log(`  FACTS vanished/${before}: other seat ${ticksAt(b, rid, eid)} of 120 ticks, first mark after ${mark} ms, link ${client.linkState}, drops ${client.drops}, ${client.endingReason || 'runs'}`);
      assert.ok(mark !== null && mark < 12000, `the first mark came after ${mark} ms: a start is refused 15 s after its tick`);
      assert.equal(ticksAt(b, rid, eid), 120);
    } finally { stop(); client.ended = true; client.close(); await fr.close(); await b.close(); try { await a.close(); } catch { /* down */ } }
  });
test('#6090 a living seat on a slow line is never taken for a vanished one', async () => {
  const { a, b, fr, client, rid, eid } = await rig(); let stop = () => {};
  try {
    const net = bridge(client);
    stop = W.NB_HOSTED.watchHome(client, { lateMs: 2000, everyMs: 250, alive: () => fetch(`http://127.0.0.1:${fr.port}/hosting/ready`, { signal: AbortSignal.timeout(2000) }).then((x) => x.status < 500) });
    fr.slowMs = 3500; for (let i = 0; i < 100; i++) { net.tick(1); await wait(100); }
    assert.equal(client.drops, 0); assert.equal(client.linkState, 'ready');
  } finally { stop(); client.ended = true; client.close(); await fr.close(); await b.close(); await a.close(); }
});
// THE SEAT IS HALF BACK: HTTP answers, no socket ever opens. The real rig, the shell's own wait, the library's own reconnect.
const halfBack = async (slowOpen) => {
  const { a, b, fr, client, rid, eid } = await rig(); let calls = 0;
  try {
    const net = bridge(client); const where = { roundId: rid, entryId: eid };
    for (let i = 0; i < 50 && client.said.length; i++) await wait(20);
    assert.equal(client.said.length, 0); const sk = client.sock; client.sock = null; sk.close(); client.state = 'opening'; await wait(50);   // the rig opened one; the page has none yet
    client.onDrop = () => { calls++; client.reconnect(where); };
    if (slowOpen) fr.openMs = slowOpen; else fr.noSocket = true;
    const t0 = Date.now(), alive = () => fetch(`http://127.0.0.1:${fr.port}/hosting/ready`, { signal: AbortSignal.timeout(2000) }).then((x) => x.status < 500);
    const o = { firstMs: 500, everyMs: 500, alive, withoutAt: t0 + 2500 }; if (!process.env.NB_BARE) o.without = () => client.startWithoutHome();
    let why = null; await W.NB_HOSTED.connectWhileAlive(() => client.connectFirst({ untilMs: t0 + 9000, attemptMs: 10000 }), o).catch((e) => { why = e.message; });
    const began = Date.now() - t0; let mark = null; const t1 = Date.now();
    while (!why && Date.now() - t1 < 14000 && (mark === null || ticksAt(b, rid, eid) < 120)) { if (net.seen < 120) net.tick(6); else { const p = client.drain(); if (p && p.catch) p.catch(() => {}); } await wait(200); if (mark === null && await marksAt(b, rid, eid) > 0) mark = Date.now() - t1; }
    console.log(`  FACTS half back/${slowOpen || 'never'}: began after ${began} ms${why ? ' REFUSED ' + why : ''}, other seat ${ticksAt(b, rid, eid)} of 120 ticks, first mark ${mark} ms, link ${client.linkState}, drops ${client.drops}`);
    return { why, began, mark, ticks: ticksAt(b, rid, eid), home: ticksAt(a, rid, eid), calls, link: client.linkState, drops: client.drops };
  } finally { client.ended = true; client.close(); await fr.close(); await b.close(); try { await a.close(); } catch { /* down */ } }
};
test('#6090 the hosting seat answers and opens no socket: the run starts on time with the other seats', async () => {
  const r = await halfBack(0); assert.equal(r.why, null); assert.ok(r.began < 4000, `began after ${r.began} ms`); assert.ok(r.mark !== null && r.mark < 12000, `first mark ${r.mark}`); assert.equal(r.ticks, 120); assert.equal(r.calls, 1);
});
test('#6090 a socket that opens late, before the start: waited for, nothing dropped', async () => {
  const r = await halfBack(1500); assert.equal(r.why, null); assert.ok(r.began >= 1400 && r.began < 2500); assert.equal(r.drops, 0); assert.equal(r.link, 'ready'); assert.equal(r.ticks, 120); assert.equal(r.home, 120);
});
test('#6090 a socket that opens after the start: the run has begun, and the hosting seat is fed when it is there', async () => {
  const r = await halfBack(4000); assert.equal(r.why, null); assert.ok(r.began < 4000); assert.equal(r.ticks, 120); assert.ok(r.mark !== null && r.mark < 12000);
});
test('#6090 a hosting seat that comes back in two steps: no answer goes to the wrong question afterwards', async () => {
  const { a, b, fr, client, rid, eid } = await rig();
  try {
    const net = bridge(client); net.tick(30); await settle(client, b, rid, eid, 30);
    fr.half = true; for (const c of fr.wss.clients) c.terminate();
    for (let i = 0; i < 100 && (fr.halfAsked || 0) < 3; i++) { if (net.seen < 60) net.tick(6); await wait(50); }
    assert.ok(fr.halfAsked >= 3, 'it was tried while half back'); fr.half = false;
    const t0 = Date.now(); while (Date.now() - t0 < 8000 && (ticksAt(b, rid, eid) < 120 || ticksAt(a, rid, eid) < 120)) { if (net.seen < 120) net.tick(6); else { const p = client.drain(); if (p && p.catch) p.catch(() => {}); } await wait(100); }
    console.log(`  FACTS two steps: ${Date.now() - t0} ms, home ${ticksAt(a, rid, eid)}, other ${ticksAt(b, rid, eid)}, unanswered ${client.batchesUnanswered}, link ${client.linkState}, open questions ${client.said.length}`);
    assert.equal(ticksAt(b, rid, eid), 120); assert.equal(ticksAt(a, rid, eid), 120); assert.equal(client.batchesUnanswered, 0);
  } finally { client.ended = true; client.close(); await fr.close(); await b.close(); try { await a.close(); } catch { /* down */ } }
});

// kanban #7630: THE HOME SEAT TAKES THE CONNECTION FOR POST /round AND NEVER ANSWERS. Small seats over real HTTP: each proves its key at GET /identity (bound to its host, as
// a round of 34+ asks), takes a round and an entry. `silent`: nothing is answered at all; `body`: the answer's head comes, its body never; `delayMs`: a slow one.
let seatSecrets = 0x60;
async function smallSeat(how = {}) {
  const secret = b32(++seatSecrets), key = schnorr.getPublicKey(secret), s = { key, rounds: 0, entries: [], ...how };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x'), chunks = []; for await (const c of req) chunks.push(c);
    const body = new Uint8Array(Buffer.concat(chunks)), isRound = req.method === 'POST' && url.pathname === '/round';
    if (isRound) s.rounds++;
    if (s.silent) return;
    if (url.pathname === '/identity') {
      const nonce = fromHex(url.searchParams.get('nonce')), at = identityHostKey(req.headers.host), by = s.provesAs || secret;
      res.end(JSON.stringify({ node: toHex(schnorr.getPublicKey(by)), sig: toHex(schnorr.sign(identityProofDigest(nonce), by)), at, atSig: toHex(schnorr.sign(identityBoundDigest(nonce, at), by)) })); return;
    }
    if (s.delayMs) await wait(s.delayMs);
    if (isRound && s.status) { res.writeHead(s.status); res.end('no'); return; }
    if (isRound) { res.writeHead(201); if (s.body) { res.write(Buffer.from([1, 2, 3])); return; } res.end(Buffer.from(roundIdOf(decodeRoundContract(body)))); return; }
    if (req.method === 'POST' && url.pathname === '/entry') { const id = entryIdOf(decodeEntryContract(body)); s.entries.push(toHex(id)); res.writeHead(201); res.end(Buffer.from(id)); return; }
    res.writeHead(404); res.end();
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  s.secret = secret; s.url = `http://127.0.0.1:${server.address().port}`;
  s.close = () => new Promise((ok) => { server.close(() => ok()); server.closeAllConnections(); });
  return s;
}
let roundsMade = 0;
const contractOf = (keys, more = {}) => ({
  networkId: NETWORK_ID_REGTEST, configHash: LOW.hash, censusConfirmations: 6, gameVerifySlots: 2, settlementSlots: 2, gameId: COUNTER_GAME_ID, simCoreHash: fromHex(COUNTER.hash),
  committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash', startTimeMs: 500n + MIN_ENTRY_WINDOW_MS, entryCloseMs: 200000n + BigInt(++roundsMade), objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20,
  slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'], donationSetId: idOfDonationSet(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000,
  censusRoot: b32(2), stakeMsat: 0n, bondMinSats: 50000n, blockTicks: LOW.config.ticks, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4,
  nodes: keys, protocolVersion: 42, ...more });
const session7630 = ed25519.utils.randomSecretKey();
function playerAt(home, others) {
  const c = new Client({ base: home.url, core: COUNTER.adapter, sign: (id) => ed25519.sign(id, session7630), verify });
  c.homeKey = toHex(home.key); c.deliverTo(others.map((x) => x.url)); return c;
}
/** { ok } | { why } | { held: true }, and the time it took: a join that is held must not hold the test. */
async function opened(client, contract, atMost = 19000) {
  const t0 = Date.now(); let timer;
  const got = await Promise.race([client.openRound(contract).then((id) => ({ id }), (e) => ({ why: e.message })), new Promise((r) => { timer = setTimeout(r, atMost, { held: true }); })]);
  clearTimeout(timer); return { ...got, ms: Date.now() - t0 };
}
const table = async (hows, run) => { const seats = []; try { for (const h of hows) seats.push(await smallSeat(h)); await run(seats); } finally { for (const s of seats) await s.close(); } };

for (const [what, how] of [['never answers', { silent: true }], ['begins its answer and stops', { body: true }]])
  test(`#7630 the home seat ${what}: the round is opened at the next seat in the same tap, with one lock and one entry`, async () => table([how, {}, {}], async (seats) => {
    const [home, ...others] = seats, contract = contractOf(seats.map((x) => x.key)), client = playerAt(home, others);
    let named = 0; const lock = Object.freeze({ onNamed: () => { named++; } }); client.stakeLock = lock;
    const got = await opened(client, contract);
    assert.ok(got.id, `not opened: ${JSON.stringify(got)}`); assert.ok(got.ms < 9000, `${got.ms} ms`);
    const at = others.find((x) => x.url === client.base);
    assert.ok(at, 'the new home seat is one of the others'); assert.equal(client.homeKey, toHex(at.key)); assert.ok(client.peers.includes(home.url), 'the silent seat is still handed everything');
    assert.equal(client.stakeLock, lock); assert.equal(named, 0, 'opening a round names no lock');
    client.stakeLock = null; home.silent = home.body = false;   // the entry itself: the same bytes at every seat, the late one included
    const entry = { roundId: got.id, playerPubkey: b32(5), sessionPubkey: ed25519.getPublicKey(session7630), stakeCommitment: b32(7), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n, joinTick: 0, worldSecret: b32(0x5e),
      vssSharesRef: new Uint8Array(32), stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32), stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, claimKeyAttestationRef: new Uint8Array(32) };
    const id = toHex(await client.join(entry));
    for (const s of seats) assert.deepEqual([...new Set(s.entries)], [id]);
  }));
for (const protocolVersion of [42, 1]) test(`#7630 all seats but one are silent: that one opens the round (protocol ${protocolVersion})`, async () => table([{ silent: true }, { silent: true }, { silent: true }, {}], async (seats) => {
  const client = playerAt(seats[0], seats.slice(1)), got = await opened(client, contractOf(seats.map((x) => x.key), { protocolVersion }));
  assert.ok(got.id, JSON.stringify(got)); assert.equal(client.base, seats[3].url); assert.ok(got.ms < 9000, `${got.ms} ms`);
}));
test('#7630 every seat is silent: told no within seconds, and the next tap asks afresh', async () => table([{ silent: true }, { silent: true }], async (seats) => {
  const contract = contractOf(seats.map((x) => x.key)), client = playerAt(seats[0], [seats[1]]), got = await opened(client, contract);
  assert.match(String(got.why), /^the node did not take the round: no answer/); assert.ok(got.ms < 16000, `${got.ms} ms`); assert.equal(client.base, seats[0].url);
  seats[0].silent = false; const again = await opened(playerAt(seats[0], [seats[1]]), contract);
  assert.ok(again.id, JSON.stringify(again)); assert.equal(seats[0].rounds, 2);
}));
test('#7630 two taps: both go on at the next seat, the silent one is asked once', async () => table([{ silent: true }, {}], async (seats) => {
  const contract = contractOf(seats.map((x) => x.key)), one = playerAt(seats[0], [seats[1]]), two = playerAt(seats[0], [seats[1]]);
  const first = opened(one, contract); await wait(2000); const second = await opened(two, contract);
  assert.ok((await first).id && second.id); assert.equal(one.base, seats[1].url); assert.equal(two.base, seats[1].url);
  assert.ok(second.ms < 7000, `the second tap waits only what is left: ${second.ms} ms`); assert.equal(seats[0].rounds, 1); assert.equal(seats[1].rounds, 1);
}));
test('#7630 a slow line, nothing broken: the home seat stays and nobody else is asked', async () => table([{ delayMs: 3500 }, { delayMs: 3500 }, { delayMs: 3500 }], async (seats) => {
  const client = playerAt(seats[0], seats.slice(1)), got = await opened(client, contractOf(seats.map((x) => x.key)));
  assert.ok(got.id); assert.equal(client.base, seats[0].url); assert.deepEqual(seats.map((x) => x.rounds), [1, 0, 0]);
}));
test('#7630 a busy home seat that answers after the others were asked, before any of them, stays the home seat', async () => table([{ delayMs: 6500 }, { delayMs: 6500 }], async (seats) => {
  const client = playerAt(seats[0], [seats[1]]), got = await opened(client, contractOf(seats.map((x) => x.key)));
  assert.ok(got.id); assert.equal(client.base, seats[0].url); assert.equal(seats[1].rounds, 1, 'the other was asked beside it');
}));
test('#7630 only a seat of the round is the next one: no stranger, no seat left out of the seating, not the silent seat under a second address', async () => table([{ silent: true }, {}, {}, {}], async (seats) => {
  const [home, stranger, leftOut, second] = seats; second.provesAs = home.secret;
  const client = playerAt(home, [stranger, leftOut, second]); client.seatedKeys = [toHex(home.key)];
  const got = await opened(client, contractOf([home.key, leftOut.key]));
  assert.match(String(got.why), /no answer/); assert.equal(client.base, home.url); assert.deepEqual(seats.slice(1).map((x) => x.rounds), [0, 0, 0]);
}));
test('#7630 a home seat that is gone (503) or refuses (409) ends it at once, as before', async () => {
  for (const [status, words] of [[503, /its address answered 503/], [409, /^the node refused the round: no/]]) await table([{ status }, {}], async (seats) => {
    const got = await opened(playerAt(seats[0], [seats[1]]), contractOf(seats.map((x) => x.key))); assert.match(String(got.why), words); assert.ok(got.ms < 3000); assert.equal(seats[1].rounds, 0); });
});
test('#7630 #7028 an entry has gone out: opening the round again does not move the home seat, only the join does', async () => table([{ silent: true }, {}], async (seats) => {
  const client = playerAt(seats[0], [seats[1]]); client.entryOut = true;
  const got = await opened(client, contractOf(seats.map((x) => x.key)));
  assert.match(String(got.why), /no answer/); assert.equal(client.base, seats[0].url); assert.equal(seats[1].rounds, 0);
}));
