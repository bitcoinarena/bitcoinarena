// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5525 round 3: the round auditor reads each seat answer up to the largest an honest seat can send (audit-answers.js), not a picked
// cap. The widest honest GET /audit-run (85 MiB at committee 9) and /receipts of a 65,535-tick round (78 MiB) were cut at 8 and 16 MiB;
// they are read whole now, one byte past any ceiling is cut, and a bundle read ends at PEER_WAIT_MS plus its ceiling at BUNDLE_MIN_RATE.
// Every body is generated chunk by chunk as the auditor reads it, so the seat side never holds one whole.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { auditorNet } from '../src/round-auditor.js';
import { buildObjectionBundle } from '../src/objection-bundle.js';
import { PEER_WAIT_MS } from '../src/peer-read.js';
import { auditRunMaxBytes, canonicalMaxBytes, receiptsMaxBytes, replayTranscriptMaxBytes, BUNDLE_MIN_RATE } from '../../arena-protocol/src/audit-answers.js';
import { encodeEntryContract, decodeEntryContract, entryId, ENTRY_ITEMS_MAX } from '../../arena-protocol/src/contracts.js';
import { DONATION_SET_MAX_RECIPIENTS, donationSetId } from '../../arena-protocol/src/donation.js';
import { LOCK_SET_MAX_ENTRIES, LOCK_SET_MAX_SIGS } from '../../arena-protocol/src/lock-set.js';
import { RESULT_FRONT_BYTES, RESULT_SIGNATURE_BYTES } from '../../arena-protocol/src/result.js';
import { RERUN_HEAD_BYTES, RERUN_SIGNATURE_BYTES } from '../../arena-protocol/src/rerun.js';
import { SIGNED_FINAL_SIG_BYTES } from '../../arena-protocol/src/final-sig.js';
import { encodeCheckpointReceipt, receiptId, joinSignedReceipt, SIGNED_RECEIPT_BYTES } from '../../arena-protocol/src/receipt.js';
import { encodeTranscript, GENESIS } from '../../arena-protocol/src/transcript.js';
import { encodeCheckpoint, checkpointId, joinSigned, NO_PREVIOUS } from '../../arena-protocol/src/checkpoint.js';
import { encodeInputBatch, batchId } from '../../arena-protocol/src/batch.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { entryFeeMsat } from '../../arena-protocol/src/fee.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { assumeAssigned } from './assignment.js';
import { HOSTED } from './plugins/hosted.js';

const MiB = 1048576, U16_MAX = 0xffff;
const RUN = new Uint8Array(32).fill(0x11);   // the one run every signer's record of an entry names
const roundId = new Uint8Array(32).fill(0x35);
const committee = Array.from({ length: LOCK_SET_MAX_SIGS }, (_, i) => new Uint8Array(32).fill(0x60 + i));
const enc = new TextEncoder();

// THE WIDEST ENTRY (§0A.8): a donation outpoint for every key of both sets of DONATION_SET_MAX_RECIPIENTS, every optional tail
const point = fromHex('0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'), b32 = new Uint8Array(32).fill(3);
const outpoints = Array.from({ length: 2 * DONATION_SET_MAX_RECIPIENTS }, (_, i) => ({ txid: new Uint8Array(32).fill(i % 251), outIdx: BigInt(i) }));
const widest = (i) => ({
  roundId, playerPubkey: new Uint8Array(32).fill(i), sessionPubkey: b32, stakeCommitment: b32, stakeMsat: 10n ** 12n, feeMsat: 1n, donationMsat: 10n ** 11n,
  joinTick: 0, worldSecret: b32, vssSharesRef: b32, stakePoint: point, feePreimage: b32, stakeLockOutpoint: outpoints[0], feeLockOutpoint: outpoints[1],
  claimKeyAttestationRef: b32, donationOutpoints: outpoints, commit: b32, federationId: b32, operatorId: b32, frontendPk: point,
  items: Array.from({ length: ENTRY_ITEMS_MAX }, (_, k) => ({ itemId: String.fromCharCode(97 + k) + 'z'.repeat(31), purchaseId: b32, ownerSig: new Uint8Array(64) })),
  reserveOutpoint: outpoints[2], attempt: 255, copiedRunRule: b32, identityPubkey: b32, identitySig: new Uint8Array(64), bot: true,
});
const record = (n, entry, signer) => { const r = new Uint8Array(n).fill(signer + 1); r[1] = entry; return toHex(r); };

// GET /audit-run as server.js writes it: LOCK_SET_MAX_ENTRIES widest entries, a front result and a re-run of every signer, FINALs on two runs
function* auditRun(entries = LOCK_SET_MAX_ENTRIES, past = 0) {
  yield enc.encode(`{"round":"${toHex(roundId)}","entries":[`);
  for (let i = 0; i < entries; i++) {
    const e = widest(i);
    yield enc.encode((i ? ',' : '') + JSON.stringify({ id: toHex(entryId(e)), entry: toHex(encodeEntryContract(e)),
      results: committee.map((_, s) => record(RESULT_FRONT_BYTES + RESULT_SIGNATURE_BYTES, i, s)),
      reruns: committee.map((_, s) => record(RERUN_HEAD_BYTES + RESULT_FRONT_BYTES + RERUN_SIGNATURE_BYTES, i, s)),
      finals: [...committee, ...committee].map((_, s) => record(SIGNED_FINAL_SIG_BYTES, i, s)) }));
  }
  yield enc.encode(']}\n' + ' '.repeat(past));
}
function* bytes(n, unit = new Uint8Array(MiB)) {
  for (let left = n; left > 0; left -= unit.length) yield left >= unit.length ? unit : unit.subarray(0, left);
}

// a seat answer whose body is generated as it is read; `sent` counts what the auditor pulled
function streamed(pieces, sent) {
  return new Response(new ReadableStream({
    pull(ctl) { const { done, value } = pieces.next(); if (done) ctl.close(); else { sent.n += value.length; ctl.enqueue(value); } },
  }));
}

// a run counts when a majority of the round's seats name it (kanban #6091): one seat's answer at five addresses, a majority of nine
const addresses = (host) => ['', '/.', '/./.', '/././.', '/./././.'].map((dots) => `${host}${dots}`);

function netFor({ blockTicks = U16_MAX, signers = committee, seats = addresses('https://seat.example'), answer, buildBundle = buildObjectionBundle, decodeEntry = decodeEntryContract, check }) {
  const logs = [];
  const net = auditorNet({
    seatsFor: () => seats, committeeFor: () => signers, contractOf: () => ({ protocolVersion: 40, blockTicks }), secret: new Uint8Array(32).fill(1),
    buildBundle, decodeEntry, entryIdOf: entryId,
    check: check ?? (async (_r, _e, _b, signedRunId) => ({ replayedRunId: toHex(signedRunId), replayed: {} })),
    agreedRunsOf: ({ entries: rows }) => ({ ok: true, runs: rows.map((x) => ({ entryId: x.entryId, runId: RUN })) }),
    decodeResult: () => ({ result: { outcome: 'DELIVERED', score: 1 }, runId: RUN }),
    fetcher: async (url, init = {}) => answer(new URL(url), init) ?? new Response('not here', { status: 404 }), log: (m) => logs.push(m) });
  return { net, logs };
}
const over = (logs) => logs.filter((m) => m.includes('answer over the protocol\'s largest honest size'));

test('kanban #5525: the widest honest /audit-run (256 entries of 4,096 donation outpoints, committee 9) is read whole; one byte more is cut', { timeout: 300000 }, async () => {
  const ceiling = auditRunMaxBytes(LOCK_SET_MAX_SIGS);
  for (const past of [0, 1]) {
    const sent = { n: 0 };
    let read = 0;
    const { net, logs } = netFor({ seats: ['https://seat.example'], decodeEntry: (b) => { read++; return decodeEntryContract(b); },
      answer: (u) => (u.pathname === '/audit-run' ? streamed(auditRun(LOCK_SET_MAX_ENTRIES, past), sent) : null) });
    await net.entriesFor(roundId);
    console.log('  MEASURED:', JSON.stringify({ past, ceiling, sentMiB: +(sent.n / MiB).toFixed(2), read }));
    if (!past) {
      assert.equal(sent.n, ceiling, 'the widest honest answer is exactly the derived ceiling');
      assert.equal(read, LOCK_SET_MAX_ENTRIES, 'every entry of the widest honest answer read');
      assert.deepEqual(over(logs), []);
    } else {
      assert.equal(read, 0, 'one byte past the ceiling: no answer');
      assert.equal(over(logs).length, 1, 'logged as over the largest honest size');
    }
  }
});

// the bundle's reads for one entry, the /audit-run answer of one small entry first
const small = (i = 1) => { const e = { ...widest(i), donationOutpoints: [] }; return { e, id: entryId(e) }; };
function* oneEntry() {
  const { e, id } = small();
  yield enc.encode(JSON.stringify({ round: toHex(roundId), entries: [{ id: toHex(id), entry: toHex(encodeEntryContract(e)),
    results: committee.map((_, s) => record(RESULT_FRONT_BYTES + RESULT_SIGNATURE_BYTES, 1, s)), reruns: [], finals: [] }] }));
}

test('kanban #5525: /receipts of a 65,535-tick round at committee 9 (78 MiB) is read whole into the objection bundle', { timeout: 300000 }, async () => {
  const ceiling = receiptsMaxBytes(U16_MAX, LOCK_SET_MAX_SIGS), { id } = small();
  const signed = new Uint8Array(SIGNED_RECEIPT_BYTES);
  signed.set(encodeCheckpointReceipt({ checkpointId: b32, receivedAtMs: 1n, nodePubkey: committee[0] }));
  const unit = new Uint8Array(7000 * SIGNED_RECEIPT_BYTES);
  for (let at = 0; at < unit.length; at += SIGNED_RECEIPT_BYTES) unit.set(signed, at);
  const sent = { n: 0 };
  let bundleBytes = 0;
  const { net, logs } = netFor({
    answer: (u) => ({ '/audit-run': () => streamed(oneEntry(), { n: 0 }),
      '/canonical': () => new Response(encodeTranscript({ roundId, entryId: id, batches: [], marks: [] })),
      '/replay/transcript': () => Response.json({ ticks: [], liquidations: [], loads: [], samples: [], tapes: [] }),
      '/receipts': () => streamed(bytes(ceiling, unit), sent) })[u.pathname]?.(),
    check: async (_r, _e, bundle, signedRunId) => { bundleBytes = bundle.length; return { replayedRunId: toHex(signedRunId), replayed: {} }; } });
  assert.ok(await net.entriesFor(roundId));
  const replayed = await net.replay(roundId, id);
  console.log('  MEASURED:', JSON.stringify({ ceiling, sentMiB: +(sent.n / MiB).toFixed(2), bundleMiB: +(bundleBytes / MiB).toFixed(2) }));
  assert.equal(sent.n, ceiling);
  assert.ok(replayed, 'the entry replayed from the whole bundle');
  assert.ok(bundleBytes > ceiling, 'every receipt in the bundle');
  assert.deepEqual(over(logs), []);
});

test('kanban #5525: each bundle part is read up to its ceiling for the round, and cut one byte past it', { timeout: 120000 }, async () => {
  const blockTicks = 100, { id } = small();
  const ceilings = { '/canonical': canonicalMaxBytes(blockTicks), '/receipts': receiptsMaxBytes(blockTicks, LOCK_SET_MAX_SIGS),
    '/replay/transcript': replayTranscriptMaxBytes(blockTicks) };
  for (const [path, ceiling] of Object.entries(ceilings)) {
    for (const past of [0, 1]) {
      const sent = { n: 0 };
      const { net, logs } = netFor({ blockTicks,
        answer: (u) => (u.pathname === '/audit-run' ? streamed(oneEntry(), { n: 0 }) : u.pathname === path ? streamed(bytes(ceiling + past), sent) : null),
        buildBundle: async ({ base, fetcher }) => ({ bundle: new Uint8Array(await (await fetcher(`${base}${path}?round=${toHex(roundId)}`)).arrayBuffer()) }) });
      await net.entriesFor(roundId);
      const got = await net.replay(roundId, id).then(() => 'read', (e) => e.code);
      console.log('  MEASURED:', JSON.stringify({ path, ceiling, past, got, sent: sent.n }));
      assert.equal(got, past ? 'ANSWER_TOO_LARGE' : 'read', `${path} at its ceiling + ${past}`);
      assert.equal(over(logs).length, 5 * past, `${path}: logged as over the largest honest size at each address`);
    }
  }
});

// a bundle part's deadline: PEER_WAIT_MS and its ceiling at BUNDLE_MIN_RATE
const deadlineOf = (ceiling) => PEER_WAIT_MS + Math.ceil((ceiling * 1000) / BUNDLE_MIN_RATE);
const readsReceipts = async ({ base, fetcher }) => ({ bundle: new Uint8Array(await (await fetcher(`${base}/receipts?round=${toHex(roundId)}`)).arrayBuffer()) });
async function timedReplay(net, id) {
  await net.entriesFor(roundId);
  const t0 = Date.now(), watchdog = new Promise((resolve) => setTimeout(() => resolve('still waiting'), 30000).unref());
  const replayed = await Promise.race([net.replay(roundId, id), watchdog]);
  return { replayed, took: Date.now() - t0 };
}

test('kanban #5525: a seat that drips a bundle part is left at its deadline and the next seat hands it', { timeout: 60000 }, async () => {
  const blockTicks = 100, { id } = small(), deadline = deadlineOf(receiptsMaxBytes(blockTicks, LOCK_SET_MAX_SIGS));
  const { net } = netFor({ blockTicks, seats: ['https://slow.example', ...addresses('https://quick.example').slice(0, 4)], buildBundle: readsReceipts,
    answer: (u, init) => {
      if (u.pathname === '/audit-run') return streamed(oneEntry(), { n: 0 });
      if (u.host !== 'slow.example') return new Response(new Uint8Array(8));
      return new Response(new ReadableStream({
        start(ctl) { ctl.enqueue(new Uint8Array(1)); init?.signal?.addEventListener('abort', () => ctl.error(init.signal.reason), { once: true }); } }));
    } });
  const { replayed, took } = await timedReplay(net, id);
  console.log('  MEASURED:', JSON.stringify({ took, deadline }));
  assert.ok(replayed && replayed !== 'still waiting', `replayed from the second seat (${replayed})`);
  assert.ok(took >= deadline - 50 && took < deadline + 2000, `the slow seat was left after ${took} ms, its deadline ${deadline} ms`);
});

test('kanban #5525: an honest bundle part at 2 MiB/s, longer than PEER_WAIT_MS, is read whole within its scaled deadline', { timeout: 60000 }, async () => {
  const blockTicks = 6700, { id } = small(), ceiling = receiptsMaxBytes(blockTicks, LOCK_SET_MAX_SIGS), deadline = deadlineOf(ceiling);
  const chunk = 128 * 1024, everyMs = (chunk * 1000) / (2 * MiB), sent = { n: 0 };
  const { net, logs } = netFor({ blockTicks, buildBundle: readsReceipts,
    answer: (u, init) => {
      if (u.pathname === '/audit-run') return streamed(oneEntry(), { n: 0 });
      const left = bytes(ceiling, new Uint8Array(chunk));
      return new Response(new ReadableStream({   // as fetch does, the body errors when the read's signal aborts
        start(ctl) { init?.signal?.addEventListener('abort', () => ctl.error(init.signal.reason), { once: true }); },
        async pull(ctl) {
          await new Promise((resolve) => setTimeout(resolve, everyMs));
          const { done, value } = left.next();
          if (done) ctl.close(); else { sent.n += value.length; ctl.enqueue(value); }
        } }));
    } });
  const { replayed, took } = await timedReplay(net, id);
  console.log('  MEASURED:', JSON.stringify({ ceiling, took, PEER_WAIT_MS, deadline, sent: sent.n }));
  assert.ok(replayed && replayed !== 'still waiting', `read whole (${replayed}; ${logs.join(' | ')})`);
  assert.equal(sent.n, ceiling);
  assert.ok(took > PEER_WAIT_MS, `it took ${took} ms, longer than a flat ${PEER_WAIT_MS} ms deadline allows`);
  assert.ok(took < deadline, `within its ${deadline} ms deadline`);
});

// A real seat's store: a 3-tick round of seven signers, marks at ticks 0 (the genesis) to 3, each receipted by all seven
function threeTickRound() {
  const r = new Round(openStore(), () => 1234, { plugins: HOSTED });
  const peers = Array.from({ length: 6 }, () => ed25519.utils.randomSecretKey());
  const nodes = [r.pubkey, ...peers.map((k) => schnorr.getPublicKey(k))];
  const c = {
    networkId: new Uint8Array(32).fill(0x4e), configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7,
    gameId: NEXTBLOCK_GAME_ID, simCoreHash: TRUCK_CORE_HASH, startTimeMs: 60500n, entryCloseMs: 2000n, objectionWindowMs: 600000n,
    custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144,
    publicationRelays: ['wss://r.example'], donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000,
    censusRoot: new Uint8Array(32).fill(2), committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash', stakeMsat: 100000n, bondMinSats: 50000n,
    blockTicks: 3, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1,
    rankNumerator: 3, rankDenominator: 4, nodes,
  };
  const rid = r.open(c);
  assumeAssigned(r, rid, nodes);
  const session = ed25519.utils.randomSecretKey(), z = new Uint8Array(32);
  const eid = r.enter({ roundId: rid, playerPubkey: new Uint8Array(32).fill(5), sessionPubkey: ed25519.getPublicKey(session),
    stakeCommitment: new Uint8Array(32).fill(7), stakeMsat: 100000n, feeMsat: entryFeeMsat(100000n), donationMsat: 0n, joinTick: 0,
    worldSecret: new Uint8Array(32).fill(0x5e), vssSharesRef: z, stakePoint: new Uint8Array(33), feePreimage: z,
    stakeLockOutpoint: { txid: z, outIdx: 0n }, feeLockOutpoint: { txid: z, outIdx: 0n }, claimKeyAttestationRef: z });
  let previousHash = NO_PREVIOUS;
  const mark = (tick, inputChainHash) => {
    const m = { roundId: rid, entryId: eid, tick, stateHash: new Uint8Array(32).fill(0x40 + tick), inputChainHash, previousHash };
    r.checkpoint(joinSigned(encodeCheckpoint(m), ed25519.sign(checkpointId(m), session)));
    previousHash = checkpointId(m);
    for (const k of peers) {
      const rec = { checkpointId: previousHash, receivedAtMs: 1788770000000n, nodePubkey: schnorr.getPublicKey(k) };
      r.takeReceipt(joinSignedReceipt(encodeCheckpointReceipt(rec), schnorr.sign(receiptId(rec), k)));
    }
  };
  mark(0, GENESIS);
  const b = { roundId: rid, entryId: eid, previousHash: GENESIS, firstTick: 0, ticks: [0, 1, 2].map((i) => [65536, i, 0, 0, 0]), liquidations: [] };
  r.batch(encodeInputBatch(b));
  for (const tick of [1, 2, 3]) mark(tick, batchId(b));
  return { r, rid, eid, nodes };
}

test('kanban #5525: a 3-tick round has 4 marks (the genesis at tick 0) and its 28 receipts are read whole; one byte more is cut', async () => {
  const { r, rid, eid, nodes } = threeTickRound(), held = r.receipts(rid, eid).bytes;
  assert.equal(r.canonicalTranscript(rid, eid).marks, 4);
  assert.equal(held.length, 4 * nodes.length * SIGNED_RECEIPT_BYTES);
  for (const past of [0, 1]) {
    const { net, logs } = netFor({ blockTicks: 3, signers: nodes, buildBundle: readsReceipts,
      answer: (u) => (u.pathname === '/audit-run' ? streamed(oneEntry(), { n: 0 }) : new Response(new Uint8Array([...held, ...Array(past).fill(0)]))) });
    await net.entriesFor(roundId);
    const got = await net.replay(roundId, small().id).then(() => 'read', (e) => e.code);
    console.log('  MEASURED:', JSON.stringify({ bytes: held.length + past, ceiling: receiptsMaxBytes(3, nodes.length), got }));
    assert.equal(got, past ? 'ANSWER_TOO_LARGE' : 'read');
    assert.equal(over(logs).length, 5 * past);
  }
  assert.equal(held.length, receiptsMaxBytes(3, nodes.length), 'the honest answer is exactly the ceiling');
});
