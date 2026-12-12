// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4586 (audit wf20 d0-pat-donate-2, P4): ONE SEAT THAT NEVER FINISHES ITS ANSWER HELD THE DEVELOPER'S DONOR FOR EVER.
// gatherDonations asked every seat with Promise.all and no deadline, no byte cap on r.json(); settleRead's POST /donations/read
// likewise. A seat that does not answer within the deadline, or answers more than the cap, is now named unanswered.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newKey, gatherDonations, settleRead } from '../src/donor.js';

const dev = newKey();
const FED = 'fe'.repeat(32);
const real = { outpoint: `${'ab'.repeat(32)}:0`, federationId: FED, amountMsat: '5000', verifiedMs: 1 };
const stalled = () => new Promise((res) => { const t = setTimeout(() => res('stalled'), 60000); t.unref(); });

test('a seat that never finishes its /donations answer does not hold the donor: the others are gathered within a deadline', async () => {
  const fetcher = (url, opts = {}) => {
    if (url.startsWith('http://honest')) return Promise.resolve(new Response(JSON.stringify({ donations: [real] })));
    // the hostile seat: answers only when the caller gives up (its signal aborts); otherwise never
    return new Promise((_res, rej) => { if (opts.signal) opts.signal.addEventListener('abort', () => rej(new Error('aborted'))); });
  };
  const got = await Promise.race([gatherDonations({ recipientPkHex: dev.recipientPkHex, seats: ['http://honest-1', 'http://honest-2', 'http://hostile'], fetcher, timeoutMs: 300 }), stalled()]);
  assert.notEqual(got, 'stalled', 'gatherDonations waited 60 s on one seat that never answers (no deadline)');
  assert.equal(got.total, 1);
  assert.equal(got.unanswered.length, 1);
});

test('a seat whose fetch ignores the signal still ends at the deadline; an oversized body is cut at the byte cap', async () => {
  const fetcher = (url) => {
    if (url.startsWith('http://honest')) return Promise.resolve(new Response(JSON.stringify({ donations: [real] })));
    if (url.startsWith('http://deaf')) return new Promise(() => {});
    // an oversized body: 8 MiB of whitespace before a valid answer (an endless one would only grow the test's own memory unfixed)
    const chunk = new Uint8Array(1024 * 1024).fill(32);
    let sent = 0;
    return Promise.resolve(new Response(new ReadableStream({ pull(c) {
      if (sent++ < 8) c.enqueue(chunk); else { c.enqueue(new TextEncoder().encode(JSON.stringify({ donations: [real] }))); c.close(); }
    } })));
  };
  const got = await Promise.race([gatherDonations({ recipientPkHex: dev.recipientPkHex, seats: ['http://honest-1', 'http://deaf', 'http://endless'], fetcher, timeoutMs: 5000 }), stalled()]);
  assert.notEqual(got, 'stalled');
  assert.equal(got.total, 1);
  assert.equal(got.unanswered.length, 2);
  assert.ok(got.unanswered.some((u) => u.startsWith('http://endless') && /over/.test(u)), got.unanswered.join('; '));
});

test('settleRead: one seat that never answers POST /donations/read does not hold the receipt to the others', async () => {
  const receipted = [];
  const fetcher = (url, opts = {}) => {
    if (String(url).includes('coingecko')) return Promise.resolve(new Response(JSON.stringify({ prices: [[1, 50000]] })));
    if (url.startsWith('http://hostile')) return new Promise(() => {});
    receipted.push(url);
    return Promise.resolve(new Response('{"deleted":1}'));
  };
  const path = join(mkdtempSync(join(tmpdir(), 'donor-4586-')), 'donations.jsonl');
  const client = { refund: async () => JSON.stringify({ accepted: true, txid: 'ab' }) };
  const r = await Promise.race([settleRead({ path, donations: [{ ...real, seats: 2 }], client, key: dev, seats: ['http://honest-1', 'http://hostile'], fetcher, timeoutMs: 300 }), stalled()]);
  assert.notEqual(r, 'stalled', 'settleRead waited 60 s on one seat that never answers its receipt');
  assert.equal(r.receipted, 1);
  assert.equal(receipted.length, 1);
  assert.ok(r.answers.some((a) => a.seat === 'http://hostile' && /no answer/.test(a.why)));
});
