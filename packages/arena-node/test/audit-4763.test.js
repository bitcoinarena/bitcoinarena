// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4763 (wf1489 run #4535, d1-pat-halt-1): tools/arbiter.mjs verifyTheft read each TheftProof id only from the FIRST seat that listed it.
// One hostile seat listed ahead of the honest ones lists the honest proof's id and serves junk at GET /slashes?proof=<id>: the honest copies the
// six other seats hold were never read and the robbed federation's liquidation by theft never settled. It could also list thousands of made-up
// ids, each read serially. Safe: an id one seat fails to serve is read from another seat that lists it, bytes must hash to the id, ids per seat
// are capped and ids listed by more seats are read first.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { broadcastKeysHash, ownKeysRefusal } from '../src/broadcast-keys.js';

const src = readFileSync(new URL('../tools/arbiter.mjs', import.meta.url), 'utf8');
const from = src.indexOf('async function verifyTheft'), to = src.indexOf('const haltOfListing');
assert.ok(from > 0 && to > from, 'verifyTheft found in tools/arbiter.mjs');

const FID = '39'.repeat(32), SPEND = 'ee'.repeat(32), PROOF_ID = 'ab'.repeat(32), MODE = 'theft-verify';
const toHex = (b) => Buffer.from(b).toString('hex');
const HONEST = { federationId: Buffer.from(FID, 'hex'), mark: { kind: 'unbacked-spend', spendTxid: Buffer.from(SPEND, 'hex'), session: 7 } };
// the stubbed bytes: 'good' hashes to PROOF_ID and decodes; 'junk' hashes to something else
const theftProofId = (b) => Buffer.from(b === 'good' ? PROOF_ID : 'cd'.repeat(32), 'hex');

const KEYS = [1, 2, 3, 4].map((i) => Uint8Array.from([2, ...new Uint8Array(32).fill(i)]));   // the federation's own keys, held by the arbiter (kanban #8028)

function build(seats, get) {
  const decodeTheftProof = (b) => { if (b !== 'good') throw new Error('not a TheftProof'); return HONEST; };
  const rpc = async (m) => m === 'getrawtransaction' ? { confirmations: 10, blockhash: '00'.repeat(32) } : { height: 352 };
  return new Function('state', 'seats', 'get', 'decodeTheftProof', 'theftProofId', 'toHex', 'rpc', 'spendStands', 'runTheftVerify', 'theftVerifyInput',
    'THEFT_VERIFY_MODE', 'sessionsShowMark', 'capOf', 'keep', 'say', 'capWhy', 'THEFT_IDS_PER_SEAT', 'THEFT_READ_MS', 'recordInviteSource', 'verifySig', 'guardianKeysFor', 'ownKeysRefusal', `${src.slice(from, to)}\nreturn verifyTheft;`)(
    {}, seats, get, decodeTheftProof, theftProofId, toHex, rpc, () => ({ ok: true }), async () => ({ mode: MODE, broadcastKeysHash: broadcastKeysHash(KEYS) }), () => ({}), MODE,
    () => ({ ok: true, why: 'shown' }), async () => null, () => {}, () => {}, new Map(), 64, 180000, () => null, () => true, async () => KEYS, ownKeysRefusal);
}
const seats = ['http://hostile', ...Array.from({ length: 6 }, (_, i) => `http://honest${i}`)];

test('kanban #4763: one seat listed first that serves junk for the honest TheftProof id does not block the theft liquidation', async () => {
  const get = async (url) => {
    if (url.endsWith('/slashes')) return { theftProofs: [{ federation: FID, proof: PROOF_ID }] };
    if (url.includes('/slashes?proof=')) return url.startsWith('http://hostile') ? 'junk' : 'good';
    throw new Error('unexpected ' + url);
  };
  const v = await build(seats, get)(FID, { kind: 'unbacked-spend', txid: SPEND, session: null });
  console.log('  MEASURED audit-4763 junk-first:', JSON.stringify(v));
  assert.equal(v.ok, true, `six honest seats hold the TheftProof, one seat listed first blocks it: ${v.why}`);
  assert.equal(v.markHeight, 352);
  assert.equal(v.proof, PROOF_ID);
});

test('kanban #4763: a seat listing thousands of made-up ids does not make the arbiter read them all before the honest proof', async () => {
  let reads = 0;
  const fake = Array.from({ length: 5000 }, (_, i) => ({ federation: FID, proof: i.toString(16).padStart(64, '0') }));
  const get = async (url) => {
    if (url.endsWith('/slashes')) return { theftProofs: url.startsWith('http://hostile') ? [...fake, { federation: FID, proof: PROOF_ID }] : [{ federation: FID, proof: PROOF_ID }] };
    if (url.includes('/slashes?proof=')) { reads++; return url.startsWith('http://hostile') ? 'junk' : 'good'; }
    throw new Error('unexpected ' + url);
  };
  const v = await build(seats, get)(FID, { kind: 'unbacked-spend', txid: SPEND, session: null });
  console.log('  MEASURED audit-4763 made-up ids:', JSON.stringify(v), 'reads', reads);
  assert.equal(v.ok, true, v.why);
  assert.ok(reads <= 2, `the honest id, listed by seven seats, is read first: ${reads} reads`);
});
