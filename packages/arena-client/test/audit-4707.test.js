// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4707 (wf1489 a20 d1-longrun-client-1): A PAID GIFT / ZAP WHOSE RECORD NO TWO SEATS KEPT IS HANDED ONLY TO THE SEAT URLS OF THE DAY IT WAS PAID.
// giftDonation / zapPlayer keep the paid record under arena.gift.<donor16>.<to>.<sat> with `seats` frozen at payment time (rec.seats).
// Every later press of the same gift (same target, same amount) and every page load (resendPaidRecords) hands the body ONLY to rec.seats -
// the seats the page names now are never asked. After a long pause the seat URLs of that day are gone (quick tunnels change on every
// restart, seats leave the census): the record never reaches two seats, the recipient never learns of the payout contract (the donor's
// sats sit in it uncollected), and the donor's same-amount gift to that target is dead for good ("handed again, never paid again").
// Safe: a kept record is handed to the seats the page names now as well, so it is kept once two current seats keep it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '../../arena-node/node_modules/@noble/curves/secp256k1.js';
import { zapPlayer } from '../src/donation-gift-page.js';
import { resendPaidRecords } from '../src/item-buy.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const SECRET = b32(0x77), donor = { pubkey: schnorr.getPublicKey(SECRET), sign: (m) => schnorr.sign(m, SECRET) };
const TXID = 'ab'.repeat(32);
const wallet = () => {
  const paid = [];
  return { paid,
    paySubmit: async (j) => { paid.push(JSON.parse(j)); return JSON.stringify({ txid: TXID, outputs: [] }); },
    lockAccepted: async () => JSON.stringify({ donations: paid[paid.length - 1].map((o, i) => ({ out_idx: i, recipient_pk: o.pk, amount_msat: o.msat, ids_match: true })) }) };
};
const memStorage = () => {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k),
    key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; }, _m: m };
};
const DAY1 = ['https://old-1.trycloudflare.com', 'https://old-2.trycloudflare.com'];
const NOW = ['https://seat-1.example', 'https://seat-2.example', 'https://seat-3.example'];
const net = (posted) => async (u, o) => {
  const h = new URL(u).host;
  if ((o && o.method) === 'POST') posted.push(h);
  if (h.startsWith('old-')) throw new Error('fetch failed: getaddrinfo ENOTFOUND');   // the day-1 tunnel names are gone
  return new Response('{}', { status: 201 });                                         // today's seats keep what they get
};

test('audit-4707: a paid zap kept from an earlier day reaches the seats the page names now', async () => {
  const storage = memStorage(), w = wallet(), player = schnorr.getPublicKey(b32(0x42));
  // day 1: paid, but the seats of that day were restarting - no seat kept the record
  const posted1 = [];
  const first = await zapPlayer({ player, sat: 100, wallet: w, federationId: 'fe'.repeat(32), donor, seats: DAY1, fetch: net(posted1), storage, nowMs: () => 1792240000000 });
  assert.equal(w.paid.length, 1, 'the zap was paid on day 1');
  assert.equal(first.ok, false, 'no day-1 seat kept it');
  // days later: the page loads (resendPaidRecords) and the player presses the same zap again, with today's seats
  const posted2 = [];
  const resent = await resendPaidRecords({ storage, fetch: net(posted2) });
  const again = await zapPlayer({ player, sat: 100, wallet: w, federationId: 'fe'.repeat(32), donor, seats: NOW, fetch: net(posted2), storage, nowMs: () => 1792240000000 + 5 * 86400e3 });
  console.log('  resend:', JSON.stringify(resent));
  console.log('  second press:', JSON.stringify({ ok: again.ok, step: again.step, why: again.why }));
  console.log('  POSTs after the pause went to:', JSON.stringify(posted2));
  assert.equal(w.paid.length, 1, 'never paid twice');
  const today = posted2.filter((h) => NOW.some((s) => new URL(s).host === h));
  assert.ok(today.length >= 2, `the paid record was handed only to the day-1 seat URLs (${[...new Set(posted2)].join(', ')}); today's seats ${NOW.join(', ')} were never asked - the recipient never learns of the zap and this zap button stays dead`);
  assert.equal(again.ok, true, 'kept by two of today\'s seats');
});

test('audit-4707: a page load hands a kept paid record to the seats the page names now and drops it once two keep it', async () => {
  const storage = memStorage(), w = wallet(), player = schnorr.getPublicKey(b32(0x43));
  const first = await zapPlayer({ player, sat: 100, wallet: w, federationId: 'fe'.repeat(32), donor, seats: DAY1, fetch: net([]), storage, nowMs: () => 1792240000000 });
  assert.equal(first.ok, false, 'no day-1 seat kept it');
  const before = storage.length;
  assert.ok(before >= 1, 'the paid record is kept');
  const posted = [];
  const said = await resendPaidRecords({ storage, fetch: net(posted), seats: NOW });
  assert.equal(said.length, 1);
  assert.equal(said[0].ok, true, `kept by today's seats: ${said[0].why}`);
  assert.ok(posted.filter((h) => h.startsWith('seat-')).length >= 2, 'today\'s seats were asked');
  assert.equal((await resendPaidRecords({ storage, fetch: net([]), seats: NOW })).length, 0, 'the kept record is dropped');
  assert.equal(w.paid.length, 1, 'never paid twice');
});
