// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6731 (#6135): one node's malformed answer is left out, the others count.
// a22 g2s7x0-crypto-donate-1: ONE SEAT'S DONATION ROW WITH AN OBJECT THAT HAS NO USABLE toString STOPS EVERY DONOR PASS.
// wellFormedRow checks outpoint, federationId and amountMsat only. gatherDonations then sorts all rows by a.verifiedMs - b.verifiedMs outside
// the per-seat try, so verifiedMs {"toString":1} throws a TypeError out of gatherDonations; `item` as such an object throws in donationRecord.
// bin/arena-donor.mjs pass() catches neither, so no donation in any federation is redeemed, recovered or withdrawn, on each pass.
// Safe: a malformed row costs only itself; the donation the honest seats list is gathered, recorded and redeemed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newKey, gatherDonations, settleRead, readRecord } from '../src/donor.js';

const AT = 1791200000000;
const dev = newKey();
const FED = 'fe'.repeat(32);
const real = { outpoint: `${'ab'.repeat(32)}:0`, entryId: 'ee'.repeat(32), roundId: 'aa'.repeat(32), federationId: FED, amountMsat: '5000',
  contractId: 'c1', verifiedMs: AT, playerKey: 'e1'.repeat(32), senderOnContract: true };
const HOSTILE = 'http://hostile';
const seats = [HOSTILE, ...[1, 2, 3, 4, 5, 6].map((n) => `http://honest-${n}`)];
// answers travel as JSON text, as over HTTP; the hostile seat answers first
const seatFetch = (hostileRows) => async (url) => {
  const hostile = String(url).startsWith(HOSTILE);
  if (!hostile) await new Promise((ok) => setTimeout(ok, 10));
  return new Response(JSON.stringify({ donations: hostile ? hostileRows : [real] }));
};
async function onePass(hostileRows) {
  const got = await gatherDonations({ recipientPkHex: dev.recipientPkHex, seats, fetcher: seatFetch(hostileRows) });
  const path = join(mkdtempSync(join(tmpdir(), 'a22-g2s7x0-')), 'donations.jsonl');
  const fetcher = async (url) => (String(url).includes('coingecko') ? new Response(JSON.stringify({ prices: [[AT, 62000]] })) : new Response(JSON.stringify({ deleted: 1 })));
  const client = { refund: async (txid, out) => JSON.stringify(`${txid}:${out}` === real.outpoint ? { accepted: true, txid: 'cd' } : { accepted: false, stored_before: null }) };
  await settleRead({ path, donations: got.byFederation.get(FED), client, key: dev, seats, fetcher, now: () => AT + 1000 });
  return readRecord(path).map((r) => r.outpoint);
}

test('control: with the hostile seat answering nothing the donation is recorded', async () => {
  assert.deepEqual(await onePass([]), [real.outpoint]);
});

test('one seat\'s made-up row whose verifiedMs has no usable toString does not stop the donor\'s pass', async () => {
  const junk = { ...real, outpoint: `${'99'.repeat(32)}:0`, verifiedMs: { toString: 1 } };
  let recorded = null, err = null;
  try { recorded = await onePass([junk]); } catch (e) { err = e; }
  assert.equal(err && `${err.name}: ${err.message}`, null, 'the donor\'s whole pass threw on one seat\'s row, six honest seats list the real donation');
  assert.deepEqual(recorded, [real.outpoint]);
});

test('one seat\'s `item` with no usable toString on a real row does not stop the donor\'s pass', async () => {
  let recorded = null, err = null;
  try { recorded = await onePass([{ ...real, item: { toString: 1 } }]); } catch (e) { err = e; }
  assert.equal(err && `${err.name}: ${err.message}`, null, 'the donor\'s whole pass threw on one seat\'s item label');
  assert.deepEqual(recorded, [real.outpoint]);
});
