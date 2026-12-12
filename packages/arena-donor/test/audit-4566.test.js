// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4566 (audit wf20 d0-pat-donate-1, P4/P1): ONE SEAT'S `parts` ON A DONATION ROW STOPS THE DEVELOPER'S WHOLE DONOR PASS.
// gatherDonations lets any seat add `parts` to a row the other seats listed without them (`if (!was.parts && ...) was.parts = d.parts`),
// unchecked. settleRead -> donationRecord -> marketParts runs BigInt(x.feeMsat) over them: a part whose feeMsat is not a number throws,
// settleRead rejects, and bin/arena-donor.mjs's pass() aborts before any redeem, receipt, unclaimed recovery or withdrawal - every pass.
// Safe behaviour: a malformed seat-supplied part never stops the pass; the honest donation two seats list is recorded and redeemed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newKey, gatherDonations, settleRead, readRecord, donationRecord } from '../src/donor.js';

const AT = 1791200000000;
const dev = newKey();
const FED = 'fe'.repeat(32);
const real = { outpoint: `${'ab'.repeat(32)}:0`, entryId: 'ee'.repeat(32), roundId: 'aa'.repeat(32), federationId: FED, amountMsat: '5000',
  contractId: 'c1', verifiedMs: AT, playerKey: 'e1d969e9b0788cd4bdd39cf6b3f994e88efa52b001538d83881fddf0bbf67e3a', senderOnContract: true };

test('one seat adding junk `parts` to an honestly listed donation does not stop the donor from recording and redeeming it', async () => {
  const answers = {
    'http://honest-1': { donations: [real] },
    'http://honest-2': { donations: [real] },
    'http://hostile': { donations: [{ ...real, parts: [{ entryId: 'x', playerPubkey: 'y', feeMsat: 'not-a-number' }] }] },
  };
  const seatFetch = async (url) => { const s = Object.keys(answers).find((k) => url.startsWith(k)); return new Response(JSON.stringify(answers[s])); };
  const got = await gatherDonations({ recipientPkHex: dev.recipientPkHex, seats: Object.keys(answers), fetcher: seatFetch });
  const donations = got.byFederation.get(FED);
  assert.equal(donations.length, 1);

  const dir = mkdtempSync(join(tmpdir(), 'wf20-d0-1-'));
  const path = join(dir, 'donations.jsonl');
  const fetcher = async (url) => {
    if (String(url).includes('coingecko')) return new Response(JSON.stringify({ prices: [[AT, 62000]] }));
    return new Response(JSON.stringify({ deleted: 1 }));
  };
  const refunds = [];
  const client = { refund: async (txid, out) => { refunds.push(`${txid}:${out}`); return JSON.stringify({ accepted: true, txid: 'cd' }); } };
  let r, err = null;
  try { r = await settleRead({ path, donations, client, key: dev, seats: Object.keys(answers), fetcher, now: () => AT + 1000 }); } catch (e) { err = e; }
  assert.equal(err, null, `the donor's pass threw on one seat's parts: ${err && err.message}`);
  assert.deepEqual(refunds, [real.outpoint], 'the honest donation was not redeemed');
  assert.deepEqual(readRecord(path).map((x) => x.outpoint), [real.outpoint]);
  assert.equal(r.redeemed.length, 1);
});

test('kanban #4566: junk parts from the first seat are dropped, a later seat\'s well-formed parts are kept and recorded', async () => {
  const good = [{ entryId: 'e2'.repeat(32), playerPubkey: 'd4'.repeat(32), feeMsat: '30' }, { entryId: 'e3'.repeat(32), playerPubkey: 'd5'.repeat(32), feeMsat: '10' }];
  const answers = {
    'http://hostile': { donations: [{ ...real, parts: [null] }] },
    'http://honest-1': { donations: [{ ...real, parts: good }] },
    'http://honest-2': { donations: [real] },
  };
  const order = Object.keys(answers);
  const seatFetch = async (url) => {
    const s = order.find((k) => url.startsWith(k));
    if (s !== 'http://hostile') await new Promise((ok) => setTimeout(ok, 5));
    return new Response(JSON.stringify(answers[s]));
  };
  const got = await gatherDonations({ recipientPkHex: dev.recipientPkHex, seats: order, fetcher: seatFetch });
  const [row] = got.byFederation.get(FED);
  assert.equal(row.seats, 3);
  assert.deepEqual(row.parts, good);
  const rec = donationRecord(row, { usd: 1, eur: 1, priceAtMs: {}, provider: 'x' });
  assert.deepEqual(rec.parts.map((p) => p.msat), ['3750', '1250']);
  // a record built from a row carrying malformed parts leaves the parts out instead of throwing
  const bad = donationRecord({ ...real, parts: [{ feeMsat: 'not-a-number' }] }, { usd: 1, eur: 1, priceAtMs: {}, provider: 'x' });
  assert.equal(bad.parts, undefined);
  assert.equal(bad.outpoint, real.outpoint);
});
