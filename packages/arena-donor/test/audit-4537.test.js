// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4537 (wf1489 a20 d0-seat-donate-1): the developer's donor (arena-donor gatherDonations) keeps the FIRST answering seat's /donations row per
// outpoint - the same gap #1557/#2696 closed in the page's collectZaps (every version kept and tried, most seats first). One seat that
// answers first with a real donation's outpoint under another federation id hides the version every honest seat lists; the donor asks
// that other federation, finds nothing there (stored_before null), files the outpoint as spent for good and receipts it to every seat,
// which delete their copy. Safe: the version the honest seats list is still offered for redeeming, and no seat's lone row files it spent.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gatherDonations, redeemAll, settleRead, readRecord, newKey } from '../src/donor.js';

const KEY = '02' + 'a1'.repeat(32);
const REAL_FED = 'fa'.repeat(32), OTHER_FED = 'fb'.repeat(32);
const OUT = `${'c3'.repeat(32)}:0`;
const row = (federationId, amountMsat) => ({ outpoint: OUT, federationId, amountMsat: String(amountMsat), contractId: 'x', playerKey: 'd4'.repeat(32), senderOnContract: true, verifiedMs: 10 });

test('one fast seat relisting a real donation under another federation does not hide the version two honest seats list', async () => {
  const fetcher = async (u) => {
    if (u.startsWith('http://evil')) return new Response(JSON.stringify({ donations: [row(OTHER_FED, 1334)] }), { status: 200 });
    await new Promise((r) => setTimeout(r, 30));   // the honest seats answer a moment later
    return new Response(JSON.stringify({ donations: [row(REAL_FED, 1334)] }), { status: 200 });
  };
  const got = await gatherDonations({ recipientPkHex: KEY, seats: ['http://evil', 'http://honest1', 'http://honest2'], fetcher });
  // what the donor then does with the evil version: the other federation holds nothing at that outpoint
  const other = { refund: async () => JSON.stringify({ accepted: false, stored_before: null }) };
  const r = await redeemAll({ client: other, donations: got.byFederation.get(OTHER_FED) || [], recipientPkHex: KEY, secretHex: '22'.repeat(32) });
  const inReal = (got.byFederation.get(REAL_FED) || []).some((d) => d.outpoint === OUT);
  assert.ok(inReal && !r.spent.some((d) => d.outpoint === OUT),
    `the real donation (listed in federation ${REAL_FED.slice(0, 8)} by 2 of 3 seats) is offered there: ${inReal}; one seat's row filed it spent (to be receipted and deleted at every seat): ${r.spent.some((d) => d.outpoint === OUT)}`);
});

test('one fast seat with a forged amount does not stand for a donation two honest seats list at its real amount', async () => {
  const fetcher = async (u) => {
    if (u.startsWith('http://evil')) return new Response(JSON.stringify({ donations: [row(REAL_FED, 1)] }), { status: 200 });
    await new Promise((r) => setTimeout(r, 30));
    return new Response(JSON.stringify({ donations: [row(REAL_FED, 1334)] }), { status: 200 });
  };
  const got = await gatherDonations({ recipientPkHex: KEY, seats: ['http://evil', 'http://honest1', 'http://honest2'], fetcher });
  const versions = (got.byFederation.get(REAL_FED) || []).filter((d) => d.outpoint === OUT).map((d) => String(d.amountMsat));
  assert.ok(versions.includes('1334'), `versions offered for the redeem: ${JSON.stringify(versions)} - the 1334 msat two seats list is gone, the redeem rebuilds a 1 msat contract and fails every pass`);
});

test('the whole pass: the forged version is neither recorded nor receipted; the honest version is redeemed, recorded and receipted', async () => {
  const dev = newKey();
  const seatsFetch = async (u) => {
    if (u.startsWith('http://evil')) return new Response(JSON.stringify({ donations: [row(OTHER_FED, 1334)] }), { status: 200 });
    await new Promise((r) => setTimeout(r, 30));
    return new Response(JSON.stringify({ donations: [row(REAL_FED, 1334)] }), { status: 200 });
  };
  const got = await gatherDonations({ recipientPkHex: dev.recipientPkHex, seats: ['http://evil', 'http://honest1', 'http://honest2'], fetcher: seatsFetch });
  const receipts = [];
  const fetcher = async (url, opts = {}) => {
    if (String(url).includes('coingecko')) return new Response(JSON.stringify({ prices: [[10, 50000]] }));
    receipts.push(JSON.parse(opts.body).outpoints);
    return new Response('{"deleted":1}');
  };
  const path = join(mkdtempSync(join(tmpdir(), 'donor-4537-')), 'donations.jsonl');
  const nothingThere = { refund: async () => JSON.stringify({ accepted: false, stored_before: null }) };
  const a = await settleRead({ path, donations: got.byFederation.get(OTHER_FED) || [], client: nothingThere, key: dev, seats: ['http://honest1'], fetcher });
  assert.deepEqual({ spent: a.spent.length, receipted: a.receipted, records: readRecord(path).length }, { spent: 0, receipted: 0, records: 0 });
  const holds = { refund: async () => JSON.stringify({ accepted: true, txid: 'ab' }) };
  const b = await settleRead({ path, donations: got.byFederation.get(REAL_FED) || [], client: holds, key: dev, seats: ['http://honest1'], fetcher });
  assert.equal(b.redeemed.length, 1);
  assert.deepEqual(readRecord(path).map((r) => [r.outpoint, r.federationId, r.amountMsat]), [[OUT, REAL_FED, '1334']]);
  assert.deepEqual(receipts, [[OUT]]);
});
