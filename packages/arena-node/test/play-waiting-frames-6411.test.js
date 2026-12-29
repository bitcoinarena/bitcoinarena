// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6411: what one /play socket leaves waiting in the seat while a frame before it is still being answered (a first mark asked about at
// the peers). The socket is paused past a small queue; nothing is dropped, and every frame is answered in its turn once the queue drains.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import v8 from 'node:v8';
import vm from 'node:vm';
import { WebSocket } from 'ws';
import { ed25519 } from '@noble/curves/ed25519.js';
import { COUNTER, COUNTER_HASH } from './cores/counter.js';
import { testGame } from './plugins/sign.js';
import { assumeStakeSeen } from './assignment.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { encodeRoundContract, encodeEntryContract } from '../../arena-protocol/src/contracts.js';
import { encodeCheckpoint, checkpointId, joinSigned, NO_PREVIOUS } from '../../arena-protocol/src/checkpoint.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';

const MiB = 1048576, TICKS = 10800, START_MS = 60500;
const CONFIG = { target: 1000, ticks: TICKS };
const CONFIG_HASH = createHash('sha256').update(`counter-config:${CONFIG.target}:${CONFIG.ticks}`).digest();
const GAME = testGame({ name: 'long-counter', cores: new Map([[COUNTER_HASH, Object.freeze({ ...COUNTER, configs: new Map([[CONFIG_HASH.toString('hex'), CONFIG]]) })]]), runTicksMax: TICKS });
const b32 = (n) => new Uint8Array(32).fill(n);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const contract = {
  networkId: b32(0x4e), configHash: new Uint8Array(CONFIG_HASH), censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7, gameId: GAME.gameId, simCoreHash: Buffer.from(COUNTER_HASH, 'hex'),
  startTimeMs: BigInt(START_MS), entryCloseMs: 2000n, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID,
  stakeExpiryBlocks: 144, publicationRelays: [], donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients),
  censusHeight: 900000, censusRoot: b32(2), committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash', stakeMsat: 0n, bondMinSats: 50000n, blockTicks: TICKS,
  exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [b32(4)],
};
v8.setFlagsFromString('--expose-gc');
const collect = vm.runInNewContext('gc');
const buffers = async () => { for (let i = 0; i < 3; i++) { collect(); await wait(30); } return process.memoryUsage().arrayBuffers; };
// What is held once nothing moves any more: `sent` and the buffers stood still for five readings in a row, `done` or not
const settled = async (sent, done) => {
  for (let was = -1, mem = -1, same = 0, stop = Date.now() + 20000; ; await wait(200)) {
    const now = sent(), held = await buffers();
    same = done() && now === was && Math.abs(held - mem) < MiB / 4 ? same + 1 : 0;
    was = now; mem = held;
    if (same === 5) return held;
    assert.ok(Date.now() < stop, `setup: still moving after 20 s, ${now} frames sent, ${(held / MiB).toFixed(1)} MiB`);
  }
};
// The seat gives one peer 1.5 s; it asks them in turn, so a mark can wait this many times as long
const PEERS = 30;

test('#6411: frames behind a waiting first mark pause the socket, and every one of them is still answered in turn', { timeout: 100000 }, async () => {
  const node = await serve(openStore(), { plugins: [GAME], port: 0, funded: () => true, roundClock: () => START_MS + 1000 });
  // the peer keeps every /entry-void ask until the test lets it answer
  let asks = 0, answering = false;
  const kept = [], none = (res) => { res.writeHead(404); res.end('none'); };
  const answer = () => { answering = true; kept.splice(0).forEach(none); };
  const peer = createServer((req, res) => {
    req.resume();
    if (!(req.url || '').includes('/entry-void')) return none(res);
    if (req.url.startsWith('/0/')) asks++;
    if (answering) none(res); else kept.push(res);
  });
  await new Promise((r) => peer.listen(0, '127.0.0.1', r));
  const socks = [];
  try {
    const post = async (path, body) => new Uint8Array(await (await fetch(`http://127.0.0.1:${node.port}${path}`, { method: 'POST', body })).arrayBuffer());
    const rid = await post('/round', encodeRoundContract(contract));
    assert.equal(rid.length, 32, `setup: the round: ${Buffer.from(rid)}`);
    // each waiting mark has its own entry: a peer's answer about an entry is kept for a second, so a second mark of it is not asked about (kanban #7724)
    let players = 6;
    const enter = async () => {
      const session = ed25519.utils.randomSecretKey();
      const e = { roundId: rid, playerPubkey: b32(players++), sessionPubkey: ed25519.getPublicKey(session), stakeCommitment: b32(7), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n, joinTick: 0, worldSecret: b32(0x5e),
        vssSharesRef: new Uint8Array(32), stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32), stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n },
        feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, claimKeyAttestationRef: new Uint8Array(32) };
      const eid = await post('/entry', encodeEntryContract(e));
      assert.equal(eid.length, 32, `setup: the free entry: ${Buffer.from(eid)}`);
      assumeStakeSeen(node.round, e);
      return (hash) => { const c = { roundId: rid, entryId: eid, tick: 0, stateHash: hash, inputChainHash: b32(9), previousHash: NO_PREVIOUS }; return joinSigned(encodeCheckpoint(c), ed25519.sign(checkpointId(c), session)); };
    };
    const marks = [await enter(), await enter(), await enter()];
    node.verifier.peers = Array.from({ length: PEERS }, (_, i) => `http://127.0.0.1:${peer.address().port}/${i}`);
    const open = async () => { const ws = new WebSocket(`ws://127.0.0.1:${node.port}/play`); socks.push(ws); await new Promise((r, j) => { ws.on('open', r); ws.on('error', j); }); return ws; };

    // 64 MiB each time: frames no door here can take (their bytes are let go, the socket is read on), and frames of a size it takes (kept, so the socket is paused)
    let hash = 100;
    for (const [FRAMES, size, paused] of [[64, MiB, false], [1024, MiB / 16, true]]) {
      const junk = Buffer.alloc(size, 0xff), flooder = await open(), before = await buffers();
      let sent = 0, answered = 0;
      flooder.on('message', () => { answered++; });
      answering = false;
      flooder.send(marks[hash - 100](b32(hash++)));
      const flood = (async () => { for (let i = 0; i < FRAMES && flooder.readyState === 1; i++) { await new Promise((r) => flooder.send(junk, () => r())); sent++; } })();
      const held = (await settled(() => sent, () => asks === hash - 100 && (paused || sent === FRAMES))) - before, sentWhileWaiting = sent, answeredWhileWaiting = answered;
      assert.equal(asks, hash - 100, 'setup: the first mark is asked about at the peer');
      assert.equal(answeredWhileWaiting, 0, 'setup: the mark is still waiting');
      assert.ok(held < 16 * MiB, `the seat holds ${(held / MiB).toFixed(1)} MiB behind one waiting mark, frames of ${size}`);
      if (paused) assert.ok(sentWhileWaiting < FRAMES, 'the socket is not read on while its queue is full');
      answer();
      await flood;
      for (const stop = Date.now() + 30000; answered < FRAMES + 1 && Date.now() < stop; await wait(20));
      assert.equal(answered, FRAMES + 1, 'every frame is answered');
    }

    // the honest path: many small frames behind a waiting mark, all answered, in order
    const player = await open();
    const got = [];
    player.on('message', (d, bin) => got.push(bin ? 'mark' : d.toString().split(' ')[0]));
    const SMALL = 400;
    answering = false;
    player.send(marks[2](b32(hash)));
    for (let i = 0; i < SMALL; i++) player.send(i === SMALL - 1 ? 'hello' : 'nonce');
    await settled(() => player.bufferedAmount, () => asks === 3);
    assert.equal(got.length, 0, 'setup: the mark is still waiting');
    answer();
    for (const stop = Date.now() + 30000; got.length < SMALL + 1 && Date.now() < stop; await wait(20));
    assert.equal(asks, 3, 'setup: this mark waited at the peer too');
    assert.equal(got.length, SMALL + 1, 'every frame is answered');
    assert.equal(got.filter((x) => x === 'nonce').length, SMALL - 1);
    assert.equal(got[SMALL], 'error', 'the last frame is answered last');
  } finally {
    for (const ws of socks) ws.terminate();
    peer.closeAllConnections(); await new Promise((r) => peer.close(r));
    await node.close();
  }
});
