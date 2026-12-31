// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6074: seven real seats, each behind a front that can be cut, slowed or killed, and the real client - for the marks a seat misses.
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { WebSocketServer, WebSocket as WS } from 'ws';
import { ed25519 } from '@noble/curves/ed25519.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../../src/store.js';
import { serve } from '../../src/server.js';
const { Client } = await import(process.env.NB_CLIENT || '../../../arena-client/src/client.js');   // NB_CLIENT: another version's client, as the one of a package
import { entryId as entryIdOf, encodeRoundContract } from '../../../arena-protocol/src/contracts.js';
import { MIN_ENTRY_WINDOW_MS } from '../../../arena-protocol/src/constants.js';
import { NETWORK_ID_REGTEST } from '../../../arena-protocol/src/genesis-ids.js';
import { fromHex, toHex } from '../../../arena-protocol/src/hash.js';
import { TEST_FEDERATION_ID } from '../../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../../arena-protocol/src/test-donation-sets.js';
import { donationSetId as idOfDonationSet } from '../../../arena-protocol/src/donation.js';
import { assumeStakeSeen, assumeAssigned } from '../assignment.js';
import { CONFIGS, COUNTER_GAME, COUNTER as REAL } from '../cores/counter.js';
import { readFileSync } from 'node:fs';
import { CORE } from './latch-core-8094.js';
export { CORE };
const LURL = new URL('./latch-core-8094.js', import.meta.url);
const COUNTER = Object.freeze({ ...REAL, name: CORE.name, hash: createHash('sha256').update(readFileSync(LURL)).digest('hex'), url: LURL.href, adapter: CORE });
import { testGame } from '../plugins/sign.js';
import { decodeCheckpoint, splitSigned } from '../../../arena-protocol/src/checkpoint.js';
import { TYPE_CHECKPOINT } from '../../../arena-protocol/src/constants.js';
import { ticksForMs } from '../../../arena-protocol/src/tick.js';

const b32 = (n) => new Uint8Array(32).fill(n);
export const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
export const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const FUNDED = { funded: () => true, randomnessFor: () => ({ hash: b32(0xbe), height: 900005, timeMs: 900n }) };
const [LOW] = CONFIGS;
// the same core under a config of 6,000 ticks: a run long enough to be 25 s behind
export const LONG = (() => { const config = { end: 600, ticks: 6000 }; return { config, hash: createHash('sha256').update('counter-config:long-6074').digest() }; })();
export const LONG_GAME = testGame({ name: 'counter-long', cores: new Map([[COUNTER.hash, { ...COUNTER, configs: new Map([[LONG.hash.toString('hex'), LONG.config]]) }]]), runTicksMax: 6000 });
export const START = 500n + MIN_ENTRY_WINDOW_MS;
/** The first whole ms at which the round's clock reads tick `t`. */
export const msAt = (t) => { let ms = Math.floor((t * 50) / 3); while (Number(ticksForMs(BigInt(ms)).ticks) < t) ms++; return Number(START) + ms; };

/** The home seat: a real seat behind a front that passes every HTTP request and /play frame through - until `cut`. */
export async function front(a) {
  // `marks`: the tick of every mark that reached the seat; `gets`: every GET by its path; `dropMarks`: the line breaks whenever a mark is sent;
  // `loseAnswer`: the seat takes the mark, and the line breaks before its answer; `refuse`: these words for every mark, which never reaches the seat
  const f = { cut: false, dead: null, refused: 0, marks: [], gets: [] };
  // `frozen` / `mute`: promises (kanban #7645, a seat's process that stands still): every HTTP request / play frame and socket waits for it and is answered then; `waiting`: the requests that wait
  f.waiting = [];
  const server = http.createServer(async (req, res) => {
    if (f.frozen) { f.waiting.push(req.url.split('?')[0]); await f.frozen; if (req.destroyed) return; }   // given up meanwhile
    if (f.dead === '502') { res.writeHead(502); res.end('proxy: connect ECONNREFUSED'); return; }
    if (f.dead === 'silent' || f.dead === 'vanished') return;   // the connection is taken, no answer ever comes
    if (f.dead) { req.socket.destroy(); return; }
    if (f.half && req.url.startsWith('/transcript')) { f.halfAsked = (f.halfAsked || 0) + 1; res.writeHead(503); res.end('starting'); return; }   // just restarted
    if (f.stall && req.method === 'GET' && req.url.startsWith('/transcript')) { f.stalled = (f.stalled || 0) + 1; return; }   // taken, never answered
    if (req.method === 'GET') f.gets.push(req.url.split('?')[0]);
    const chunks = [];
    try { for await (const c of req) chunks.push(c); } catch { return; }   // the asker went away
    const body = Buffer.concat(chunks);
    try {
      const r = await fetch(`http://127.0.0.1:${a.port}${req.url}`, {
        method: req.method, headers: { 'content-type': req.headers['content-type'] || 'application/octet-stream', ...(req.headers['x-arena-inputs-read'] ? { 'x-arena-inputs-read': req.headers['x-arena-inputs-read'] } : {}) },   // #8094: the player's signed read reaches the seat, as through a real proxy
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
    if (f.mute) { f.mute.then(() => server.emit('upgrade', req, socket, head)); return; }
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
        if (f.mute) { const m = f.mute; chain = chain.then(() => m); }
        if (f.half) return;   // just restarted: the socket is taken, its questions are not answered yet
        if (f.dead === 'vanished') return;   // machine or tunnel gone: the socket still reads open, nothing is answered
        if (isBinary && data[0] === TYPE_CHECKPOINT) {
          if (f.dropMarks) { down.terminate(); return; }
          f.marks.push(decodeCheckpoint(splitSigned(new Uint8Array(data)).body).tick);
          if (f.loseAnswer) { chain = chain.then(async () => { await new Promise((ok) => { waiting.push(ok); up.send(data, { binary: isBinary }); }); down.terminate(); }).catch(() => {}); return; }
          if (f.refuse) { const no = f.refuse; chain = chain.then(() => down.send(no)); return; }
        }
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

// each rig's round is its own: the client posts a round once to an address, and the system may hand a later rig the port of an earlier one
let rigs = 0;

/**
 * Seven real seats and the real client. `clock` ({ ms }): the round runs at protocol 39 on that clock, which the test moves - tick t is due at
 * START + t x 50/3 ms, and a seat takes a mark up to 1,500 ticks behind it. Without it the round is one of protocol 1, 120 ticks long, on the real clock.
 */
export async function rig({ clock = null, length = null } = {}) {
  // `length`: a run of so many ticks that is DELIVERED at its last one and not before (kanban #7645)
  const own = length && (() => { const config = { target: 65536 * length, ticks: length }; return { config, hash: createHash('sha256').update(`counter-config:${config.target}:${length}`).digest() }; })();
  const seats = [], fronts = [], cfg = own || (clock ? LONG : LOW), game = own ? testGame({ name: 'counter-own', cores: new Map([[COUNTER.hash, { ...COUNTER, configs: new Map([[own.hash.toString('hex'), own.config]]) }]]), runTicksMax: length }) : clock ? LONG_GAME : COUNTER_GAME;
  for (let i = 0; i < 7; i++) { seats.push(await serve(openStore(':memory:'), { plugins: [game], port: 0, ...FUNDED, ...(clock ? { roundClock: () => clock.ms } : {}) })); fronts.push(await front(seats[i])); }
  const session = ed25519.utils.randomSecretKey();
  const sign = (id) => ed25519.sign(id, session);
  const contract = { ...(clock ? { protocolVersion: 39 } : {}),
    networkId: NETWORK_ID_REGTEST, configHash: cfg.hash, censusConfirmations: 6,
    gameVerifySlots: 7, settlementSlots: 7, gameId: game.gameId, simCoreHash: fromHex(COUNTER.hash),
    committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash',
    startTimeMs: START, entryCloseMs: 200000n,
    objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20,
    slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
    donationSetId: idOfDonationSet(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000,
    censusRoot: b32(++rigs), stakeMsat: 0n, bondMinSats: 50000n, blockTicks: cfg.config.ticks,
    exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
    timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4,
    nodes: seats.map((s) => s.round.pubkey),
  };
  const bases = fronts.map((f) => `http://127.0.0.1:${f.port}`);
  seats.forEach((s, i) => { s.verifier.peers = seats.filter((x, j) => j !== i).map((x) => `http://127.0.0.1:${x.port}`); });
  const client = new Client({ base: bases[0], core: COUNTER.adapter, sign, verify });
  client.deliverTo(bases.slice(1));
  const rid = await client.openRound(contract);
  for (const s of seats.slice(1)) { const r = await fetch(`http://127.0.0.1:${s.port}/round`, { method: 'POST', body: encodeRoundContract(contract) }); assert.ok(r.status === 201 || r.status === 200, `a peer took the round (${r.status})`); }
  for (const s of seats) assumeAssigned(s.round, rid, seats.map((x) => x.round.pubkey));
  const entry = {
    roundId: rid, playerPubkey: b32(5), sessionPubkey: ed25519.getPublicKey(session),
    stakeCommitment: b32(7), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n,
    joinTick: 0, worldSecret: b32(0x5e), vssSharesRef: new Uint8Array(32), stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32), stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, claimKeyAttestationRef: new Uint8Array(32),
  };
  const eid = await client.join(entry);
  assert.deepEqual(eid, entryIdOf(entry));
  for (const n of seats) { assert.ok(n.round.entry(eid), 'every seat holds the entry'); assumeStakeSeen(n.round, entry); }
  await client.connect();
  client.setRound({ roundId: rid, entryId: eid, blockTicks: contract.blockTicks });
  asPage(client);
  /** The tab is loaded again, now with seat `home` (another hosting seat, or the same): the page's own steps for a run that has begun. */
  const reload = async (old, home = 0) => {
    old.leftPage = true; old.ended = true; old.close(); await wait(100);
    const next = new Client({ base: bases[home], core: COUNTER.adapter, sign, verify });
    next.deliverTo(bases); await next.openRound(contract); await next.join(entry); await next.connect();
    await next.resumeAfterReload({ roundId: rid, entryId: eid, blockTicks: contract.blockTicks });
    return asPage(next);
  };
  const close = async (...clients) => {
    for (const c of clients) { c.ended = true; c.leftPage = true; try { c.close(); } catch { /* gone */ } }
    for (const f of fronts) await f.close(); for (const s of seats) await s.close();
  };
  return { seats, fronts, client, session, rid, eid, bases, contract, entry, reload, close };
}
function asPage(client) {
  client.sleep = (ms) => wait(Math.min(ms, 50));
  client.onDrop = () => { const p = client.reconnect(); if (p && p.catch) p.catch(() => {}); };   // what the page does on a drop
  return client;
}

let recorded = 0;
export async function drive(client, n) {
  for (let i = 0; i < n; i++) client.record([65536, (recorded++ % 4096), 0, 0, 0]);
  for (let i = 0; i < 100 && (client.hold.length || client.publishing); i++) { const p = client.drain(); if (p) await Promise.race([p.catch(() => {}), wait(300)]); else await wait(20); }
}
export const HASH = '5a'.repeat(32);
export const marksAt = async (s, rid, eid) => { const r = await fetch(`http://127.0.0.1:${s.port}/checkpoints?round=${toHex(rid)}&entry=${toHex(eid)}`); await r.arrayBuffer(); return Number(r.headers.get('x-checkpoints') || 0); };
export const cut = (f, on) => { f.cut = on; if (on) for (const c of f.wss.clients) c.terminate(); };
