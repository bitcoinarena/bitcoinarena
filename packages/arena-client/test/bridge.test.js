// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE BYTES C# READS, DRIVEN HERE.
//
// `arena.jslib` is the file `node --test` cannot load, and that is not a small
// thing: the session's state word lived in it, was wrong on the socket-up VOID
// path, and survived an audit that was looking straight at it. The word has
// moved into the client where the other tests read it - and what is left here
// is the boundary itself, the three exports the game calls.
//
// So they are evaluated. The file is one `mergeInto(LibraryManager.library,
// {...})` call, which is an object literal: given a `mergeInto` that keeps
// what it is handed, every export becomes an ordinary function this file can
// call with a real `Client` behind it. Nothing is mocked that matters - the
// client is a real one against a real node, and what is stubbed is Emscripten.
// A FREE ROUND (RULED 2026-09-25): nothing this file asserts depends on the stake, and a paying round opens only
// on a signer node that reaches a federation now.
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH } from '../../nextblock/plugin/nextblock.js';
import { test } from 'node:test';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId as idOfDonationSet } from '../../arena-protocol/src/donation.js';
import assert from 'node:assert/strict';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { ed25519 } from '@noble/curves/ed25519.js';
import { schnorr } from '@noble/curves/secp256k1.js';

import { openStore } from '../../arena-node/src/store.js';
import { serve } from '../../arena-node/src/server.js';
import { Client } from '../src/client.js';

// The node fee is 27A.7's 2% of the stake, and the door checks it now
// (M3.3 item 20) - so a fixture carries the RULE rather than a number.
import { entryFeeMsat } from '../../arena-protocol/src/fee.js';
import { HOSTED } from '../../arena-node/test/plugins/hosted.js';
import { NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
const require = createRequire(import.meta.url);
const core = require('../../nextblock/dist/blwp-core.js');
const JSLIB = new URL('../../../.apps/arena-app-next-block/unity/Assets/Plugins/WebGL/arena.jslib', import.meta.url);

const b32 = (n) => new Uint8Array(32).fill(n);
const session = ed25519.utils.randomSecretKey();
const sign = (id) => ed25519.sign(id, session);
const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const FUNDED = { funded: () => true };

/** The exports, and the fake heap they write into. */
function bridge() {
  const Module = { HEAPU8: new Uint8Array(4096) };
  let library = null;
  const load = new Function(
    'mergeInto', 'LibraryManager', 'Module', 'UTF8ToString', 'window',
    readFileSync(JSLIB, 'utf8'));
  load((_target, obj) => { library = obj; }, { library: {} }, Module,
       () => '', { location: { search: '' } });
  const read = (fn, cap = 512) => {
    const n = fn(0, cap);
    return { n, text: Buffer.from(Module.HEAPU8.subarray(0, n)).toString('utf8') };
  };
  return { Module, library, read };
}

async function playing() {
  const node = await serve(openStore(), { plugins: HOSTED, port: 0, ...FUNDED });
  const client = new Client({ base: `http://127.0.0.1:${node.port}`, core, sign, verify });
  const rid = await client.openRound({
    networkId: b32(0x4e), configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7, gameId: NEXTBLOCK_GAME_ID, simCoreHash: TRUCK_CORE_HASH, startTimeMs: 60500n, entryCloseMs: 2000n, objectionWindowMs: 600000n,
    custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'], donationSetId: idOfDonationSet(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000, censusRoot: b32(2), committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash',
    stakeMsat: 0n, bondMinSats: 50000n, blockTicks: BLOCK_TICKS, exposureReference: 1000,
    corridorHalfWidth: 40, spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150,
    minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [node.round.pubkey],
  });
  const eid = await client.join({
    roundId: rid, playerPubkey: b32(5), sessionPubkey: ed25519.getPublicKey(session),
    stakeCommitment: b32(7), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n, joinTick: 0, worldSecret: b32(0x5e), vssSharesRef: new Uint8Array(32), stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32), stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, claimKeyAttestationRef: new Uint8Array(32),
  });
  await client.connect();
  client.setRound({ roundId: rid, entryId: eid, blockTicks: BLOCK_TICKS });
  return { node, client };
}

test('the bridge answers nothing at all before a session exists', () => {
  const { library, read } = bridge();
  assert.equal(library.ArenaNetEnded(), 0);
  assert.equal(read(library.ArenaNetEnding).n, 0, 'a run that never started has no ending');
  assert.equal(read(library.ArenaNetStatus).text, 'off');
});

test('a live run tells the game nothing has ended', async () => {
  // the bridge first: a bridge that cannot load must not leave a node and a client open, which held the test process for good (kanban #3919)
  const { Module, library, read } = bridge();
  const { node, client } = await playing();
  try {
    Module.arenaNet = { seen: 120, client, error: '' };
    assert.equal(library.ArenaNetEnded(), 0, 'a live run was reported as over');
    const e = read(library.ArenaNetEnding);
    assert.equal(e.n, 0);
    assert.equal(Module.HEAPU8[0], 0, 'and it must leave a terminated empty string');
    assert.match(read(library.ArenaNetStatus).text, /^ready /);
  } finally { client.close(); await node.close(); }
});

/**
 * THE SIGNAL THE GAME ACTS ON, on the path the fault actually takes.
 *
 * The hold fills with the socket still up, `endRun` says VOID, and the close
 * listener returns at its first line because the run is over rather than
 * dropped. Before this, nothing downstream heard: the page kept its own word
 * and only learned `ended` when a reconnect gave up, so a player went on
 * steering a round that could not be settled.
 */
test('a socket-up VOID reaches the bytes C# reads', async () => {
  // the bridge first: a bridge that cannot load must not leave a node and a client open, which held the test process for good (kanban #3919)
  const { Module, library, read } = bridge();
  const { node, client } = await playing();
  try {
    Module.arenaNet = { seen: BLOCK_TICKS + 1, client, error: '' };
    // TWICE THE ROUND, so the hold fills whatever the round's length is. It
    // was 1200 against a 600-tick round; a round is the core's 9000 now,
    // because a node refuses any other, and a fixed 1200 would no longer fill
    // anything - the test would assert the run had ended when it had not.
    for (let i = 0; i < 2 * BLOCK_TICKS; i++) client.record([45875, 0, 0, 0, 0]);
    assert.equal(client.ended, true, 'the hold should have filled');

    assert.equal(library.ArenaNetEnded(), 1, 'the game was never told the run had ended');

    const e = read(library.ArenaNetEnding);
    assert.match(e.text, /^VOID a tick was dropped at \d+/, 'the word and the reason, both');
    assert.equal(Module.HEAPU8[e.n], 0, 'and it is a terminated string');
    assert.equal(e.text.includes('DELIVERED') || e.text.includes('FAILED'), false,
      'the bridge must repeat the client\'s word, not choose one');

    const line = read(library.ArenaNetStatus).text;
    assert.equal(line.split(' ')[0], 'ended', `the panel still said: ${line}`);
    assert.equal(/(^| )ready( |$)/.test(line), false, `ready printed beside a VOID: ${line}`);
    assert.match(line, /VOID a tick was dropped/);
  } finally { client.close(); await node.close(); }
});

test('the page prints its own word only while there is no client to have one', () => {
  const { Module, library, read } = bridge();
  Module.arenaNet = { seen: 0, client: null, state: 'error', error: 'the node refused the round' };
  const line = read(library.ArenaNetStatus).text;
  assert.equal(line.split(' ')[0], 'error');
  assert.match(line, /\(the node refused the round\)/);
  // A SESSION THE NODE REFUSED IS OVER (arena.jslib, 2026-09-26, the 21:13 case): nothing is live, so the game's running
  // mark ends and the lobby comes back - it was "not ended" before that patch
  assert.equal(library.ArenaNetEnded(), 1, 'a session the node refused is over');
});

// THE GAME'S TICKS PAST THE RUN'S END ARE NOT INPUTS. `net.tick` is built inside the
// session start, behind the network, so its first lines are read here: the Client's
// `runOver()` is asked before anything is recorded, drained or marked. Measured live
// before (round 5): an idle page recorded to tick 9113 of a run ending at 8999, the
// signer node refused the batch, and the page's run ended VOID.
test('the page\'s tick loop asks whether the run is over before it records a tick', () => {
  const src = readFileSync(JSLIB, 'utf8');
  const at = src.indexOf('net.tick = function (words) {');
  assert.ok(at > 0, 'the page no longer has its tick loop where this reads it');
  const body = src.slice(at, src.indexOf('\n    };', at));
  const asked = body.indexOf('net.client.runOver()');
  const recorded = body.indexOf('net.client.record(words)');
  assert.ok(asked > 0, `the tick loop never asks whether the run is over: ${body.replace(/\s+/g, ' ').slice(0, 200)}`);
  assert.ok(asked < recorded, 'the tick loop records before it asks');
});
