// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6074 (devnet 2026-12-22, round 95576724): both players' runs ended VOID, "1683 ticks offered but 1712 published and 302 held".
// The home seat's socket goes and comes back while a batch is out at the other seats. resume() then counts what this client has accepted as
// nextTick + hold - and the words of the batch in flight are in neither. The answer to that batch puts them back into one of the two, the sum is
// that batch too large, and the next drain ends an honest run. The tab's own count was right all along.
// NB_CLIENT=<file> runs it against another build of the client (a hosted version's own copy), NB_BARE=1 without the shell's drivesOn (before v16).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { WebSocketServer, WebSocket as WS } from 'ws';
import { ed25519 } from '@noble/curves/ed25519.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../../arena-node/src/store.js';
import { serve } from '../../arena-node/src/server.js';
import { encodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { MIN_ENTRY_WINDOW_MS } from '../../arena-protocol/src/constants.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { batchId, splitSignedBatch } from '../../arena-protocol/src/batch.js';
import { TYPE_CHECKPOINT } from '../../arena-protocol/src/constants.js';
import { SIGNED_CHECKPOINT_BYTES, checkpointId, decodeCheckpoint, splitSigned } from '../../arena-protocol/src/checkpoint.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId as idOfDonationSet } from '../../arena-protocol/src/donation.js';
import { assumeStakeSeen } from '../../arena-node/test/assignment.js';
import { COUNTER, CONFIGS, COUNTER_GAME } from '../../arena-node/test/cores/counter.js';
import { LONG, LONG_GAME, START } from './marks-rig-6074.js';
import { fastClock } from './fast-clock.js';

fastClock({ stepMs: 25 });

const { Client } = process.env.NB_CLIENT ? createRequire(import.meta.url)(process.env.NB_CLIENT) : await import('../src/client.js');
const W = {}; new Function('window', 'globalThis', 'self', 'document', readFileSync(new URL('./fixtures/nextblock-shell-v16.js', import.meta.url), 'utf8'))(W, W, W, undefined);
const b32 = (n) => new Uint8Array(32).fill(n), HASH = '5a'.repeat(32), wait = (ms) => new Promise((r) => setTimeout(r, ms));
const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const FUNDED = { funded: () => true, randomnessFor: () => ({ hash: b32(0xbe), height: 900005, timeMs: 900n }) };
const [LOW] = CONFIGS;

/** A real seat behind a line: every answer on /play comes `f.slowMs` later; `f.mute`: the seat takes the frames, its answers are lost. */
async function line(a, slowMs = 0) {
  // `bps`: what the line carries a second; `batches`, `sent`, `got`: the first tick of every batch and the bytes that went over it
  const f = { slowMs, mute: false, down: false, cut: false, bps: 0, batches: [], sent: 0, got: 0, free: 0 };
  const later = (n, go) => { f.free = Math.max(f.free, Date.now()) + (f.bps ? n * 1000 / f.bps : 0); setTimeout(go, f.free - Date.now() + f.slowMs); };
  const server = http.createServer(async (req, res) => {
    if (f.silent) return;   // the connection is taken, no answer ever comes
    if (f.cut) { req.socket.destroy(); return; }   // the player's own line: no answer of anybody
    if (f.down) { res.writeHead(502); res.end(); return; }
    const chunks = []; for await (const c of req) chunks.push(c);
    try {
      const r = await fetch(`http://127.0.0.1:${a.port}${req.url}`, { method: req.method, headers: { 'content-type': 'application/octet-stream' }, body: req.method === 'GET' ? undefined : Buffer.concat(chunks) });
      const out = Buffer.from(await r.arrayBuffer()), headers = {};
      r.headers.forEach((v, k) => { if (!/^(content-length|transfer-encoding|connection)$/.test(k)) headers[k] = v; });
      await wait(f.slowMs); res.writeHead(r.status, headers); res.end(out);
    } catch (e) { res.writeHead(502); res.end(String(e.message)); }
  });
  const wss = new WebSocketServer({ noServer: true }), held = new Set(); server.on('connection', (x) => { held.add(x); x.on('close', () => held.delete(x)); });
  server.on('upgrade', (req, socket, head) => f.silent ? undefined : f.down || f.cut ? socket.destroy() : wss.handleUpgrade(req, socket, head, (down) => {
    const up = new WS(`ws://127.0.0.1:${a.port}/play`), open = new Promise((ok, no) => { up.once('open', ok); up.once('error', no); });
    open.catch(() => {}); up.on('error', () => {});
    down.on('message', (data, isBinary) => { f.sent += data.length; if (isBinary && data[0] !== TYPE_CHECKPOINT) try { f.batches.push(splitSignedBatch(new Uint8Array(data)).batch.firstTick); } catch { /* no batch */ } open.then(() => f.silent || up.send(data, { binary: isBinary }), () => {}); });
    up.on('message', (data, isBinary) => { f.got += data.length; if (!f.mute && !f.silent) later(data.length, () => { if (down.readyState === 1) down.send(data, { binary: isBinary }); }); });
    down.on('close', () => up.close()); up.on('close', () => down.close());
  }));
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  f.url = `http://127.0.0.1:${server.address().port}`;
  f.drop = () => { for (const c of wss.clients) c.terminate(); };
  f.close = () => new Promise((ok) => { f.drop(); server.close(() => ok()); for (const x of held) x.destroy(); server.closeAllConnections?.(); });
  return f;
}

let rigs = 0;   // each rig's round is its own, as in marks-rig-6074.js: a later rig may get the port of an earlier one
async function rig({ homeMs, peerMs, joinTick = 0, long = false, others = 1 }) {
  // `long`: 6,000 ticks at protocol 39 on the round's real clock, as live: a mark may be 1,500 ticks behind it (600 before 39)
  const game = long ? LONG_GAME : COUNTER_GAME, cfg = long ? LONG : LOW, clock = { from: 0 }, timed = long ? { roundClock: () => Number(START) + (clock.from ? Date.now() - clock.from : 0) } : {};
  const a = await serve(openStore(':memory:'), { plugins: [game], port: 0, ...FUNDED, ...timed });   // the home seat
  const b = await serve(openStore(':memory:'), { plugins: [game], port: 0, ...FUNDED, ...timed });   // another seat of the round
  const more = [], moreAt = [];   // the round's further seats, as far away as the other one
  for (let i = 1; i < others; i++) { more.push(await serve(openStore(':memory:'), { plugins: [game], port: 0, ...FUNDED, ...timed })); moreAt.push(await line(more.at(-1), peerMs)); }
  const home = await line(a, homeMs), peer = await line(b, peerMs), session = ed25519.utils.randomSecretKey();
  const contract = { ...(long ? { protocolVersion: 39 } : {}),
    networkId: NETWORK_ID_REGTEST, configHash: cfg.hash, censusConfirmations: 6,
    gameVerifySlots: others + 1, settlementSlots: others + 1, gameId: game.gameId, simCoreHash: fromHex(COUNTER.hash),
    committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash',
    startTimeMs: 500n + MIN_ENTRY_WINDOW_MS, entryCloseMs: 200000n,
    objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20,
    slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
    donationSetId: idOfDonationSet(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000,
    censusRoot: b32(++rigs), stakeMsat: 0n, bondMinSats: 50000n, blockTicks: cfg.config.ticks,
    exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
    timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4,
    nodes: [a, b, ...more].map((n) => n.round.pubkey),
  };
  const at = (one, other) => { const c = new Client({ base: one.url, core: COUNTER.adapter, sign: (id) => ed25519.sign(id, session), verify }); c.deliverTo([other.url, ...moreAt.map((m) => m.url)].filter((u) => u !== one.url)); return c; };
  const client = at(home, peer);
  const rid = await client.openRound(contract);
  for (const n of [b, ...more]) await fetch(`http://127.0.0.1:${n.port}/round`, { method: 'POST', body: encodeRoundContract(contract) });
  const zero = () => ({ txid: new Uint8Array(32), outIdx: 0n });
  const entry = { roundId: rid, playerPubkey: b32(5), sessionPubkey: ed25519.getPublicKey(session), stakeCommitment: b32(7), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n,
    joinTick, worldSecret: b32(0x5e), vssSharesRef: new Uint8Array(32), stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32), stakeLockOutpoint: zero(), feeLockOutpoint: zero(), claimKeyAttestationRef: new Uint8Array(32) };
  const eid = await client.join(entry);
  for (const n of [a, b, ...more]) { assert.ok(n.round.entry(eid), 'the seats hold the entry'); assumeStakeSeen(n.round, entry); }
  const open = async (c) => {
    if (!process.env.NB_BARE) W.NB_HOSTED.drivesOn(c);
    await c.connect();
    c.onDrop = () => { const p = c.reconnect({ roundId: rid, entryId: eid }); if (p && p.catch) p.catch(() => {}); };   // the bridge's
  };
  await open(client);
  client.setRound({ roundId: rid, entryId: eid, blockTicks: contract.blockTicks });
  const ticks = (n) => n.round.transcript(rid, eid).ticks;
  /** the marks a seat holds, as [tick, id, the mark before it] */
  const marks = async (n) => { const x = await fetch(`http://127.0.0.1:${n.port}/checkpoints?round=${toHex(rid)}&entry=${toHex(eid)}`), all = new Uint8Array(await x.arrayBuffer()), out = [];
    for (let i = 0; i < Number(x.headers.get('x-checkpoints') || 0); i++) { const c = decodeCheckpoint(splitSigned(all.subarray(i * SIGNED_CHECKPOINT_BYTES, (i + 1) * SIGNED_CHECKPOINT_BYTES)).body); out.push([c.tick, toHex(checkpointId(c)), toHex(c.previousHash)]); }
    return out; };
  /** The tab goes to the other seat's address (the next hoster): a new client on it takes the run back as after a reload. */
  const move = async (to = peer, other = home) => {
    const old = r.client; old.ended = true; old.close();
    const c = at(to, other); await c.openRound(contract); await c.join(entry);
    await open(c); await c.resumeAfterReload({ roundId: rid, entryId: eid, blockTicks: contract.blockTicks }); r.client = c;
  };
  const batches = (n) => n.round.batchesFrom(rid, eid).map((x) => toHex(batchId(x.batch)));
  const r = { clock, batches, lines: [home, peer, ...moreAt], seats: [a, b, ...more], a, b, home, peer, client, ticks, marks, move, close: async () => { r.client.ended = true; r.client.close(); for (const x of [home, peer, ...moreAt, a, b, ...more]) await x.close(); } };
  return r;
}

/** The built bridge's net.tick: record, then batches and marks only while `client.state` reads 'ready'. Ticks come by the clock, `burst` at a time. */
async function play(r, { from = 0, until = 120, hz = 60, burst = 1, final = false, settle = true, at = {} }) {
  const { client } = r, quiet = (p) => { if (p && p.catch) p.catch(() => {}); }, t0 = Date.now(); let seen = from; if (!r.clock.from) r.clock.from = t0;
  while (seen < until && !client.ended) {
    const due = Math.min(until, from + Math.floor((Date.now() - t0) * hz / 1000 / burst) * burst);
    while (seen < due && !client.ended) {
      client.record([65536, seen, 0, 0, 0]); seen++;   // each tick's words name their own tick
      if (at[seen]) at[seen](r);
      if (final && seen === until) { quiet(client.finish({ stateHash: HASH, tick: seen })); break; }   // the core said the run is over
      if (client.state !== 'ready') continue;
      if (seen % 6 === 0) quiet(client.drain());
      if (seen % 60 === 0) quiet(client.markNow(HASH, seen));
    }
    await wait(4);
  }
  if (!settle) return;
  for (let i = 0; i < 150 && !client.ended && (client.hold.length || client.publishing); i++) { if (client.state === 'ready') quiet(client.drain()); await wait(20); }
  for (let i = 0; i < 100 && r.ticks(r.b).length < until - from; i++) { client.pumpPeers(); await wait(20); }
}
/** every tick where it belongs: the words recorded for tick n stand at tick n */
const straight = (list, from) => { const x = list.findIndex((t, i) => t.tick !== from + i || t.words[1] !== from + i); return x < 0 ? 'straight' : `tick ${list[x].tick} holds the words of tick ${list[x].words[1]}`; };
const facts = (r, name) => console.log(`  FACTS ${name}: ${r.client.ended ? r.client.ending + ' ' + r.client.endingReason : 'runs'}; other seat ${r.ticks(r.b).length} ticks, home ${r.ticks(r.a).length}, drops ${r.client.drops}`);

for (const joinTick of [0, 48])
  test(`#6074 the home seat's socket drops once and comes back while a batch is out at the others (join tick ${joinTick}): the run goes on`, async () => {
    const r = await rig({ homeMs: 10, peerMs: 60, joinTick });
    try {
      await play(r, { from: joinTick, at: { [joinTick + 30]: () => r.home.drop() } });
      facts(r, `dropped once, join ${joinTick}`);
      assert.equal(r.client.drops, 1); assert.equal(r.client.endingReason || '', '');
      assert.equal(r.ticks(r.b).length, 120 - joinTick); assert.equal(straight(r.ticks(r.b), joinTick), 'straight');
    } finally { await r.close(); }
  });
test('#6074 the home seat took the batch, its answer was lost, and the socket drops while the others are asked: no tick is lost or moved', async () => {
  const r = await rig({ homeMs: 5, peerMs: 5 });
  try {
    r.client.batchAnswerMs = 300;
    await play(r, { hz: 30, at: { 30: () => { r.home.mute = true; r.peer.slowMs = 700; }, 54: () => { r.home.mute = false; r.home.drop(); }, 90: () => { r.peer.slowMs = 5; } } });
    facts(r, 'answer lost, then dropped');
    assert.equal(r.client.endingReason || '', '');
    assert.equal(straight(r.ticks(r.b), 0), 'straight'); assert.equal(r.ticks(r.b).length, 120);
  } finally { await r.close(); }
});
/** The run went on to its end: every tick at both seats where it belongs, the last mark at both, and one chain of marks. */
const whole = async (r) => {
  assert.doesNotMatch(r.client.endingReason || '', /ticks offered but/);
  const done = async () => r.client.ending && r.ticks(r.a).length === 120 && r.ticks(r.b).length === 120 && [await r.marks(r.a), await r.marks(r.b)].every((m) => m.some((x) => x[0] === 120));
  for (let i = 0; i < 300 && !(await done()); i++) await wait(20);
  const a = await r.marks(r.a), b = await r.marks(r.b);
  console.log(`    at the end: home ${r.ticks(r.a).length} ticks, marks ${a.map((m) => m[0])}; other ${r.ticks(r.b).length} ticks, marks ${b.map((m) => m[0])}; ${r.client.ending}`);
  for (const n of [r.a, r.b]) { assert.equal(r.ticks(n).length, 120); assert.equal(straight(r.ticks(n), 0), 'straight'); }
  assert.deepEqual(a, b); assert.equal(a.at(-1)[0], 120); assert.equal(new Set(a.map((m) => m[2])).size, a.length, 'one chain'); assert.equal(r.client.ending, 'FINISHED');
};
test('#6074 a drop with no batch out at the others: nothing changes', async () => {
  const r = await rig({ homeMs: 5, peerMs: 5 });
  try {
    // the game stands still for a moment (no ticks, so nothing is out) while the seat comes back
    await play(r, { until: 30 }); await wait(200); assert.equal(r.client.publishing, null); r.home.drop();
    for (let i = 0; i < 100 && !(r.client.drops === 1 && !r.client.reconnecting); i++) await wait(10);
    await play(r, { from: 30, final: true }); facts(r, 'no batch out'); await whole(r);
  } finally { await r.close(); }
});
test('#6074 two drops in a row, the second while the first is being mended', async () => {
  const r = await rig({ homeMs: 10, peerMs: 60 });
  try { await play(r, { final: true, at: { 30: () => r.home.drop(), 33: () => r.home.drop(), 80: () => r.home.drop() } }); facts(r, 'three drops'); assert.ok(r.client.drops >= 2); await whole(r); } finally { await r.close(); }
});
test('#6074 a drop, then the tab goes to another hosting seat, and that one drops too', async () => {
  const r = await rig({ homeMs: 10, peerMs: 40 });
  try {
    await play(r, { until: 66, at: { 30: () => r.home.drop() } }); assert.equal(r.client.endingReason || '', '');
    r.home.slowMs = 60; r.peer.slowMs = 10; await r.move(); assert.equal(r.client.nextTick, 66);
    await play(r, { from: 66, final: true, at: { 90: () => r.peer.drop() } }); facts(r, 'another hosting seat'); assert.equal(r.client.drops, 1); await whole(r);
  } finally { await r.close(); }
});
test('#6074 a drop right before the last mark: the whole run and its last mark are at both seats', async () => {
  const r = await rig({ homeMs: 10, peerMs: 60 });
  try { await play(r, { final: true, at: { 114: () => r.home.drop() } }); facts(r, 'before the last mark'); await whole(r); } finally { await r.close(); }
});
test('#6074 control: the same slow lines without a drop', async () => {
  const r = await rig({ homeMs: 10, peerMs: 60 });
  try { await play(r, { final: true }); facts(r, 'no drop'); assert.equal(r.client.drops, 0); await whole(r); } finally { await r.close(); }
});
// THE HOME SEAT IS BACK AFTER A WHILE AND FAR BEHIND: seven real seats, 100 ms away. The run goes on with the others, and the home seat is fed beside it.
const SEVEN = { homeMs: 100, peerMs: 100, long: true, others: 6 };
const away = (r, ms) => { r.home.down = true; r.home.drop(); if (ms) setTimeout(() => { r.home.down = false; }, ms); };
/** Five seats hold every tick where it belongs and the last mark; every seat holds one and the same chain of batches as far as it got, and one chain of marks. */
const ended = async (r, until, name, withinMs = 6000) => {
  const look = async () => Promise.all(r.seats.map(async (n) => ({ ticks: r.ticks(n).length, straight: straight(r.ticks(n), 0), marks: await r.marks(n) })));
  const t0 = Date.now(); let all, good; do { await wait(50); all = await look(); good = all.filter((x) => x.ticks === until && x.straight === 'straight' && x.marks.some((m) => m[0] === until)).length; } while (good < 5 && Date.now() - t0 < withinMs);
  console.log(`  FACTS ${name}: ${r.client.ending || 'runs'} ${r.client.endingReason || ''}; whole at ${good} seats ${Date.now() - t0} ms after the end; ticks ${all.map((x) => x.ticks)}; last marks ${all.map((x) => (x.marks.length ? x.marks.at(-1)[0] : 0))}`);
  const chains = r.seats.map((n) => r.batches(n)), longest = chains.reduce((a, b) => (b.length > a.length ? b : a));
  for (const c of chains) assert.deepEqual(c, longest.slice(0, c.length), 'one chain of batches');
  const marks = new Map(all.flatMap((x) => x.marks).map((m) => [m[1], m[2]])); assert.equal(new Set(marks.values()).size, marks.size, 'one chain of marks');
  assert.ok(good >= 5, `whole at ${good} seats`); return all;
};
test('#6074 the home seat is away for 10 s: the run ends well, and the home seat gets every batch', async () => {
  const r = await rig(SEVEN);
  try { await play(r, { until: 1200, final: true, at: { 90: () => away(r, 10000) } }); const all = await ended(r, 1200, 'away 10 s'); for (let i = 0; i < 100 && r.ticks(r.a).length < 1200; i++) await wait(50); assert.equal(r.ticks(r.a).length, 1200); assert.equal(all.length, 7); } finally { await r.close(); }
});
test('#6074 the home seat is away for 10 s and another seat is dead: the five others carry the run', async () => {
  const r = await rig(SEVEN);
  try { await play(r, { until: 1200, final: true, at: { 80: () => { r.lines[3].down = true; r.lines[3].drop(); }, 90: () => away(r, 10000) } }); await ended(r, 1200, 'away 10 s, one dead'); } finally { await r.close(); }
});
test('#6074 the home seat is away twice', async () => {
  const r = await rig(SEVEN);
  try { await play(r, { until: 1200, final: true, at: { 90: () => away(r, 5000), 600: () => away(r, 3000) } }); assert.ok(r.client.drops >= 2); await ended(r, 1200, 'away twice'); } finally { await r.close(); }
});
test('#6074 the home seat is back only after the run\'s end', async () => {
  const r = await rig(SEVEN);
  try { await play(r, { until: 480, final: true, at: { 90: () => away(r, 0) } }); r.home.down = false; await ended(r, 480, 'back after the end'); } finally { await r.close(); }
});
test('#6074 the page is loaded again while the home seat is behind', async () => {
  const r = await rig(SEVEN);
  try {
    await play(r, { until: 600, at: { 90: () => away(r, 0) } }); assert.ok(r.ticks(r.a).length < 100 && r.client.nextTick === 600); r.home.down = false;
    await r.move(r.home, r.peer); assert.equal(r.client.nextTick, 600); await play(r, { from: 600, until: 1200, final: true }); await ended(r, 1200, 'loaded again');
    for (let i = 0; i < 100 && r.ticks(r.a).length < 1200; i++) await wait(50); assert.equal(r.ticks(r.a).length, 1200);
  } finally { await r.close(); }
});
test('#6074 control: a slow line (150 ms, 300 KB/s), the home seat never away: every batch goes to every seat once', async () => {
  const r = await rig({ ...SEVEN, homeMs: 150, peerMs: 150 });
  try {
    for (const l of r.lines) l.bps = 300000;
    await play(r, { until: 600, final: true }); await ended(r, 600, 'slow line'); await wait(500);
    console.log(`    batches ${r.lines.map((l) => l.batches.length)}; bytes to the seats ${r.lines.map((l) => l.sent)}; back ${r.lines.map((l) => l.got)}`);
    for (const l of r.lines) { assert.equal(new Set(l.batches).size, l.batches.length, 'none twice'); assert.deepEqual(l.batches, r.lines[0].batches); }
  } finally { await r.close(); }
});
// THE PLAYER'S OWN LINE IS CUT (kanban #6126): every socket closes and nothing answers, all seven seats are healthy.
const cutLine = (r, ms) => { for (const l of r.lines) { l.cut = true; l.drop(); } setTimeout(() => { for (const l of r.lines) l.cut = false; }, ms); };
for (const [name, ms, at, until] of [['for 0.5 s', 500, 90, 300], ['for 6 s', 6000, 90, 900], ['for 1.5 s as the run ends', 1500, 296, 300], ['for 3 s before the first mark', 3000, 30, 480]])
  test(`#6126 the player's own line is cut ${name}: the run waits and goes on`, async () => {
    const r = await rig(SEVEN);
    try { await play(r, { until, final: true, at: { [at]: () => cutLine(r, ms) } }); await ended(r, until, `line cut ${name}`, 12000); } finally { await r.close(); }
  });
test('#6126 the player\'s own line is cut and the page is loaded again: the run goes on from what the seats hold', async () => {
  const r = await rig(SEVEN);
  try {
    await play(r, { until: 200, at: { 150: () => cutLine(r, 3000) }, settle: false }); await wait(2600); await r.move(r.home, r.peer);
    await play(r, { from: r.client.nextTick, until: 600, final: true }); await ended(r, 600, 'line cut, loaded again');
  } finally { await r.close(); }
});
for (const [name, back] of [['2 s before', 480], ['0.5 s before', 570], ['1 s after', 660]])
  test(`#6126 two other seats are dead and the own seat is back ${name} the run's end: it is the fifth`, async () => {
    const r = await rig(SEVEN);
    try {
      const gone = (l) => { l.down = true; l.drop(); };
      await play(r, { until: 600, final: true, at: { 80: () => { gone(r.lines[3]); gone(r.lines[4]); }, 300: () => away(r, (back - 300) * 1000 / 60) } });
      await ended(r, 600, `two dead, own seat back ${name} the end`, 12000);
    } finally { await r.close(); }
  });
for (const ms of [200, 1000, 3000])
  test(`#6126 two other seats are silent and the own seat is away for ${ms} ms: the run is carried by the five`, async () => {
    const r = await rig(SEVEN);
    try {
      await play(r, { until: 900, final: true, at: { 80: () => { r.lines[3].silent = true; r.lines[4].silent = true; }, 90: () => away(r, ms) } });
      await ended(r, 900, `two silent, own seat away ${ms} ms`, 12000);
    } finally { await r.close(); }
  });
// SWEEP=[[home ms, other seats ms, ms away, ticks a frame, 'own seat' | 'line' (all of them) | 'reload' (all, and the page loaded again)], ...]: seven seats, 12 runs each, one drop in each at another tick, driven on until after the
// seat is back. Well = 5 s after the run's end five seats hold every tick where it belongs and the last mark
test('#6074 sweep', { skip: !process.env.SWEEP }, async () => {
  for (const [homeMs, peerMs, awayMs = 0, burst = 1, how = 'own seat'] of JSON.parse(process.env.SWEEP)) {
    const until = awayMs > 15000 ? 2700 : awayMs > 5000 ? 1200 : awayMs > 1000 ? 360 : 240, ends = [];
    const one = async (i) => {
      const r = await rig({ homeMs, peerMs, long: true, others: 6 }), drop = () => { if (awayMs) { r.home.down = true; setTimeout(() => { r.home.down = false; }, awayMs); } r.home.drop(); };
      try {
        const from = Math.ceil((66 + i * 5) / burst) * burst;
        if (how === 'reload') { await play(r, { until: from + 30, at: { [from]: () => cutLine(r, awayMs) }, settle: false }); r.client.ended = true; await wait(awayMs - 400); await r.move(r.home, r.peer); await play(r, { from: r.client.nextTick, until, final: true }); }
        else await play(r, { burst, until, final: true, at: { [from]: how === 'line' ? () => cutLine(r, awayMs) : drop } });
        if (r.client.ending === 'VOID') return 'VOID';
        const good = async () => (await Promise.all(r.seats.map(async (n) => r.ticks(n).length === until && straight(r.ticks(n), 0) === 'straight' && (await r.marks(n)).some((m) => m[0] === until)))).filter(Boolean).length;
        const t0 = Date.now(); let n = 0; while (Date.now() - t0 < 5000 && (n = await good()) < 5) await wait(50);
        return n >= 5 ? 'well' : `at ${n} seats: ticks ${r.seats.map((x) => r.ticks(x).length)}, last marks ${(await Promise.all(r.seats.map((x) => r.marks(x)))).map((m) => (m.length ? m.at(-1)[0] : 0))} of ${until}`;
      } finally { await r.close(); }
    };
    for (let i = 0; i < 12; i += 4) ends.push(...await Promise.all([0, 1, 2, 3].map((k) => one(i + k))));
    const count = (w) => ends.filter((e) => e === w).length;
    console.log(`  SWEEP home ${homeMs} ms, others ${peerMs} ms, away ${awayMs} ms, ${how}: ${count('well')} well, ${count('VOID')} VOID of 12 ${[...new Set(ends.filter((e) => e !== 'well' && e !== 'VOID'))].slice(0, 3).join(' | ')}`);
  }
});
