// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5848, ruling 16890: a seat reads a peer's entry up to entryReadBytes(), the widest entry the validator takes (4,096 donation
// outpoints, two sets of DONATION_SET_MAX_RECIPIENTS) rounded up to a power of two. A dead ENTRY_MAX_BYTES of 64 KiB named a cap no read
// used, while the reads took up to 4 or 8 MiB.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { ed25519 } from '@noble/curves/ed25519.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { lockSetEntryCheck } from '../src/lock-set-entry-check.js';
import { lockNamerMaxBytes } from '../src/lock-namer-answer.js';
import { HOSTED } from './plugins/hosted.js';
import { TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';
import { encodeRoundContract, roundId, encodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { DONATION_SET_MAX_RECIPIENTS, donationSetId } from '../../arena-protocol/src/donation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { entryMaxBytes, entryReadBytes } from '../../arena-protocol/src/audit-answers.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const round = {
  networkId: b32(0x4e), configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7, gameId: NEXTBLOCK_GAME_ID, simCoreHash: TRUCK_CORE_HASH,
  startTimeMs: 60500n, entryCloseMs: 2000n, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID,
  stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'], donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000, censusRoot: b32(2),
  committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash', stakeMsat: 0n, bondMinSats: 50000n, blockTicks: BLOCK_TICKS, exposureReference: 1000,
  corridorHalfWidth: 40, spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [b32(4)],
};
const rid = roundId(round);
const none = { txid: new Uint8Array(32), outIdx: 0n };
// a free entry naming a donation outpoint for every key of both sets: the 4,096 the validator takes
const donating = {
  roundId: rid, playerPubkey: b32(5), sessionPubkey: ed25519.getPublicKey(ed25519.utils.randomSecretKey()), stakeCommitment: b32(7), stakeMsat: 0n, feeMsat: 0n,
  donationMsat: 0n, joinTick: 0, worldSecret: b32(0x5e), vssSharesRef: new Uint8Array(32), stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32),
  stakeLockOutpoint: none, feeLockOutpoint: none, claimKeyAttestationRef: new Uint8Array(32),
  donationOutpoints: Array.from({ length: 2 * DONATION_SET_MAX_RECIPIENTS }, (_, i) => ({ txid: b32(i % 251), outIdx: BigInt(i) })),
};
const bytes = encodeEntryContract(donating), hex = toHex(entryId(donating));

test('the cap is the widest valid entry rounded up to a power of two: 256 KiB today', () => {
  assert.ok(bytes.length > 64 * 1024, `the entry under test is ${bytes.length} bytes, past the old 64 KiB`);
  assert.equal(entryReadBytes(), 256 * 1024);
  assert.ok(entryReadBytes() >= entryMaxBytes() && entryReadBytes() < 2 * entryMaxBytes());
});

test('the cap follows DONATION_SET_MAX_RECIPIENTS: twice the recipients, twice the cap', () => {
  const hooks = `import { registerHooks } from 'node:module';
    registerHooks({ load(url, context, next) { const r = next(url, context);
      return url.endsWith('/arena-protocol/src/donation.js') ? { ...r, source: String(r.source).replace('DONATION_SET_MAX_RECIPIENTS = 2048', 'DONATION_SET_MAX_RECIPIENTS = 4096') } : r; } });
    const { entryMaxBytes, entryReadBytes } = await import(${JSON.stringify(new URL('../../arena-protocol/src/audit-answers.js', import.meta.url).href)});
    console.log(JSON.stringify([entryMaxBytes(), entryReadBytes()]));`;
  const [max, cap] = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', hooks], { encoding: 'utf8' }));
  const withOutpoints = (n) => encodeEntryContract({ ...donating, donationOutpoints: donating.donationOutpoints.slice(0, n) }).length;
  assert.equal(max - entryMaxBytes(), 2 * DONATION_SET_MAX_RECIPIENTS * (withOutpoints(2) - withOutpoints(1)), 'the widest entry grew by one outpoint per new key');
  assert.equal(cap, 512 * 1024);
});

test('an entry naming 4,096 donation outpoints, posted to one seat, is handed on to every seat of the round over HTTP and held there', async () => {
  const seats = [];
  try {
    for (let i = 0; i < 3; i++) seats.push(await serve(openStore(), { plugins: HOSTED, port: 0, funded: () => true }));
    const urls = seats.map((d) => `http://127.0.0.1:${d.port}`);
    seats.forEach((d, i) => { d.verifier.peers = urls.filter((_, j) => j !== i); });
    for (const u of urls) assert.equal((await fetch(`${u}/round`, { method: 'POST', body: encodeRoundContract(round) })).status, 201);
    const posted = await fetch(`${urls[0]}/entry`, { method: 'POST', body: bytes });
    assert.equal(posted.status, 201, await posted.text());
    const until = Date.now() + 15000;
    while (Date.now() < until && !seats.every((d) => d.round.entry(entryId(donating)))) await new Promise((r) => setTimeout(r, 100));
    assert.deepEqual(seats.map((d) => !!d.round.entry(entryId(donating))), [true, true, true], 'every seat holds the entry');
    for (const u of urls.slice(1)) assert.equal(toHex(new Uint8Array(await (await fetch(`${u}/entry?id=${hex}`)).arrayBuffer())), toHex(bytes));
  } finally { for (const d of seats) await d.close(); }
});

test('an entry body one byte past the cap is cut off and refused at the door', async () => {
  const seat = await serve(openStore(), { plugins: HOSTED, port: 0, funded: () => true });
  try {
    const u = `http://127.0.0.1:${seat.port}`;
    assert.equal((await fetch(`${u}/round`, { method: 'POST', body: encodeRoundContract(round) })).status, 201);
    const said = await fetch(`${u}/entry`, { method: 'POST', body: new Uint8Array(entryReadBytes() + 1).fill(7) });
    assert.equal(said.status, 413, await said.text());
  } finally { await seat.close(); }
});

test('a peer\'s GET /entry is read whole up to the cap, and an endless answer is dropped at the first chunk past it', async () => {
  const CHUNK = 16384;
  const peer = http.createServer((req, res) => { res.writeHead(200); res.end(Buffer.from(bytes)); });
  await new Promise((r) => peer.listen(0, '127.0.0.1', r));
  const at = `http://127.0.0.1:${peer.address().port}`;
  const reads = (fetchFn) => lockSetEntryCheck({ round: { entry: () => null }, peersOf: () => [at], portOf: async () => null, ...(fetchFn ? { fetchFn } : {}) });
  try {
    assert.equal(await reads()(rid, round, hex), true, 'the 4,096-outpoint entry is read whole and is this round\'s');
  } finally { peer.closeAllConnections(); peer.close(); }
  // a peer that never ends: each chunk is made only when the reader asks for it, so `sent` is what the read took
  let sent = 0, dropped = false;
  const endless = async () => new Response(new ReadableStream({
    pull(c) { sent += CHUNK; c.enqueue(new Uint8Array(CHUNK).fill(7)); },
    cancel() { dropped = true; },
  }, { highWaterMark: 0 }));
  assert.equal(await reads(endless)(rid, round, hex), null, 'no entry was reached');
  assert.equal(sent, (Math.floor(entryReadBytes() / CHUNK) + 1) * CHUNK, 'the read took the first chunk past the cap and no more');
  assert.equal(dropped, true, 'the answer was dropped');
});

test('a seat holding the 4,096-outpoint entry under a named stake lock answers GET /lock-namer past 64 KiB and inside the envelope', async () => {
  const seat = await serve(openStore(), { plugins: HOSTED, port: 0, funded: () => true });
  try {
    const u = `http://127.0.0.1:${seat.port}`, naming = { ...donating, stakeLockOutpoint: { txid: b32(9), outIdx: 0n } };
    assert.equal((await fetch(`${u}/round`, { method: 'POST', body: encodeRoundContract(round) })).status, 201);
    const posted = await fetch(`${u}/entry`, { method: 'POST', body: encodeEntryContract(naming) });
    assert.equal(posted.status, 201, await posted.text());
    const said = await fetch(`${u}/lock-namer?kind=stake&outpoint=${toHex(b32(9))}:0&player=${toHex(naming.playerPubkey)}`);
    assert.equal(said.status, 200);
    const text = await said.text();
    assert.ok(text.length > 64 * 1024 && text.length <= lockNamerMaxBytes(), `the answer is ${text.length} bytes of ${lockNamerMaxBytes()}`);
    assert.equal(JSON.parse(text).bytes, toHex(encodeEntryContract(naming)));
  } finally { await seat.close(); }
});
