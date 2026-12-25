// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5870 (found in the #5525 review): the arbiter's settledRunOf (server.js) read every round seat's GET /audit-run through the
// seat's peer door (answersUpTo, 8 MiB) and not at #5525's honest-size ceiling. The widest honest /audit-run (256 widest entries, committee
// 9) is 85 MiB, so an honest wide round was cut and that seat added nothing to how the round settled. settledRunOf now reads through the
// auditor's own reader (round-auditor.js auditRunFetch): the widest honest answer is read whole, one byte more is cut, and a seat that pads
// its answer is left at the ceiling. Every body is generated chunk by chunk as it is read, so the seat side never holds one whole.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { answersUpTo } from '../src/peer-read.js';
import { auditRunMaxBytes } from '../../arena-protocol/src/audit-answers.js';
import { encodeEntryContract, entryId, ENTRY_ITEMS_MAX } from '../../arena-protocol/src/contracts.js';
import { DONATION_SET_MAX_RECIPIENTS } from '../../arena-protocol/src/donation.js';
import { LOCK_SET_MAX_ENTRIES, LOCK_SET_MAX_SIGS } from '../../arena-protocol/src/lock-set.js';
import { RESULT_FRONT_BYTES, RESULT_SIGNATURE_BYTES } from '../../arena-protocol/src/result.js';
import { RERUN_HEAD_BYTES, RERUN_SIGNATURE_BYTES } from '../../arena-protocol/src/rerun.js';
import { SIGNED_FINAL_SIG_BYTES } from '../../arena-protocol/src/final-sig.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const MiB = 1048576;
const roundId = new Uint8Array(32).fill(0x58);
const committee = Array.from({ length: LOCK_SET_MAX_SIGS }, (_, i) => i);
const enc = new TextEncoder();
const src = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');

// THE WIDEST ENTRY (§0A.8), as in audit-5525-ceilings: a donation outpoint for every key of both sets, every optional tail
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

// GET /audit-run as server.js writes it, the widest honest one, then `past` bytes of padding
function* auditRun(past = 0) {
  yield enc.encode(`{"round":"${toHex(roundId)}","entries":[`);
  for (let i = 0; i < LOCK_SET_MAX_ENTRIES; i++) {
    const e = widest(i);
    yield enc.encode((i ? ',' : '') + JSON.stringify({ id: toHex(entryId(e)), entry: toHex(encodeEntryContract(e)),
      results: committee.map((s) => record(RESULT_FRONT_BYTES + RESULT_SIGNATURE_BYTES, i, s)),
      reruns: committee.map((s) => record(RERUN_HEAD_BYTES + RESULT_FRONT_BYTES + RERUN_SIGNATURE_BYTES, i, s)),
      finals: [...committee, ...committee].map((s) => record(SIGNED_FINAL_SIG_BYTES, i, s)) }));
  }
  yield enc.encode(']}\n');
  const pad = new Uint8Array(MiB).fill(0x20);
  for (let left = past; left > 0; left -= MiB) yield left >= MiB ? pad : pad.subarray(0, left);
}
const streamed = (pieces, sent) => new Response(new ReadableStream({
  pull(ctl) { const { done, value } = pieces.next(); if (done) ctl.close(); else { sent.n += value.length; ctl.enqueue(value); } },
}));

// the seat's peer door as server.js builds it (`const fetch = answersUpTo(...)`) over a stand-in seat
const doorTo = (past, sent) => answersUpTo(async () => streamed(auditRun(past), sent));
// settledRunOf's own read of one seat: the reader it builds over the door, then r.json()
async function settledRead(makeReader, past) {
  const sent = { n: 0 };
  const read = makeReader(doorTo(past, sent));
  try { const r = await read(`https://seat.example/audit-run?round=${toHex(roundId)}`, { signal: AbortSignal.timeout(120000) }); return { j: await r.json(), sent: sent.n }; }
  catch (e) { return { err: e, sent: sent.n }; }
}

test('kanban #5870: settledRunOf reads /audit-run through the auditor\'s honest-size reader, at the round seats\' count', () => {
  const body = src.slice(src.indexOf('const settledRunOf = async'), src.indexOf('const namedRoundSettledKept'));
  assert.ok(body.length > 0, 'settledRunOf found');
  assert.match(body, /auditRunFetch\(fetch, keys\.length\)/, 'the reader is auditRunFetch over the peer door, at the round seats\' count');
  assert.match(body, /await runFetch\(`\$\{u\}\/audit-run\?round=/, '/audit-run is read through that reader');
  assert.doesNotMatch(body, /await fetch\(`\$\{u\}\/audit-run/, 'no /audit-run read on the bare 8 MiB door');
});

test('kanban #5870: the widest honest /audit-run is read whole; one byte more and a padded seat are cut at the ceiling', { timeout: 300000 }, async () => {
  const ceiling = auditRunMaxBytes(committee.length);
  const { auditRunFetch } = await import('../src/round-auditor.js');
  // the base: settledRunOf read on the door alone
  const base = await settledRead((door) => door, 0);
  console.log('  MEASURED base (door only):', JSON.stringify({ ceiling, sentMiB: +(base.sent / MiB).toFixed(2), cut: base.err ? base.err.code : null }));
  assert.equal(typeof auditRunFetch, 'function', 'round-auditor.js exports the /audit-run reader settledRunOf uses');
  for (const past of [0, 1, 96 * MiB]) {
    const got = await settledRead((door) => auditRunFetch(door, committee.length), past);
    console.log('  MEASURED:', JSON.stringify({ past, ceiling, sentMiB: +(got.sent / MiB).toFixed(2), entries: got.j ? got.j.entries.length : null, cut: got.err ? got.err.code : null }));
    if (!past) {
      assert.equal(got.err, undefined, 'the widest honest answer is not refused');
      assert.equal(got.sent, ceiling, 'the widest honest answer is exactly the ceiling');
      assert.equal(got.j.entries.length, LOCK_SET_MAX_ENTRIES, 'every entry read');
    } else {
      assert.equal(got.err && got.err.code, 'ANSWER_TOO_LARGE', 'past the ceiling the seat is no answer');
      // the reader stops one chunk past the ceiling, and the stream has queued at most one chunk ahead of it
      assert.ok(got.sent <= ceiling + 2 * MiB, `pulled ${got.sent} B, no more than the ceiling, the cut chunk and the one queued ahead`);
    }
  }
});
