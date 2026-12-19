// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5951: on 2026-12-19 the one venue the seats read (Coinbase Exchange) was in a scheduled maintenance and answered 503 on every seat;
// no seat read a price, no outcome was attested and every Up/Down round went VOID. A seat now asks the next venue when one fails.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { venueReading, VENUES, bitstampTickerCents, krakenTradeCents, coinbaseReading } from '../src/price-feed.js';

const at = 'Sat, 19 Dec 2026 16:30:00 GMT';
const json = (o) => new Response(JSON.stringify(o), { headers: { date: at } });
const cb = { price: '47151.65', time: '2026-12-19T16:29:59.500Z', bid: '47151.60', ask: '47151.70' };
const bs = { last: '47151.65', timestamp: '1797697799', bid: '47151.65', ask: '47151.66' };
const kr = { error: [], result: { XXBTZUSD: [['47151.70000', '0.0027', 1797697799.5, 's', 'l', '', 1]], last: '1' } };
const venue = (down) => async (u) => {
  const host = new URL(u).host;
  if (down.includes(host)) return new Response('{"message":"Coinbase Exchange is currently under maintenance."}', { status: 503 });
  if (host === 'api.exchange.coinbase.com') return json(cb);
  if (host === 'www.bitstamp.net') return json(bs);
  if (host === 'api.kraken.com') return json(kr);
  throw new Error('no such venue ' + host);
};

test('kanban #5951: the first venue is read when it answers, and named', async () => {
  const r = await venueReading(venue([]));
  assert.equal(r.venue, 'coinbase');
  assert.equal(r.cents, 4_715_165);
  assert.deepEqual(VENUES.map((v) => v.name), ['coinbase', 'bitstamp', 'kraken']);
});

test('kanban #5951: Coinbase answering 503 (its maintenance) - the reading comes from Bitstamp, in the same shape', async () => {
  const r = await venueReading(venue(['api.exchange.coinbase.com']));
  assert.equal(r.venue, 'bitstamp');
  assert.deepEqual({ ...r, venue: undefined }, { cents: 4_715_165, atMs: 1797697799000, answerMs: Date.parse(at), bid: 4_715_165, ask: 4_715_166, venue: undefined });
});

test('kanban #5951: Coinbase and Bitstamp down - Kraken\'s last trade', async () => {
  const r = await venueReading(venue(['api.exchange.coinbase.com', 'www.bitstamp.net']));
  assert.equal(r.venue, 'kraken');
  assert.equal(r.cents, 4_715_170);
  assert.equal(r.atMs, 1797697799500);
});

test('kanban #5951: every venue down - one error naming each failure (the moment has no reading, as before)', async () => {
  await assert.rejects(venueReading(venue(['api.exchange.coinbase.com', 'www.bitstamp.net', 'api.kraken.com'])),
    /coinbase: the ticker answered 503; bitstamp: the ticker answered 503; kraken: the ticker answered 503/);
});

test('kanban #5951: the venues share the one time budget - a slow first venue leaves the rest less, none past it', async () => {
  let t = 0; const asked = [];
  const venues = [{ name: 'a', read: async (f, o) => { asked.push(['a', o.timeoutMs]); t += 2000; throw new Error('timeout'); } },
    { name: 'b', read: async (f, o) => { asked.push(['b', o.timeoutMs]); t += 400; throw new Error('timeout'); } },
    { name: 'c', read: async (f, o) => { asked.push(['c', o.timeoutMs]); return { cents: 1, atMs: 1 }; } }];
  await assert.rejects(venueReading(null, { timeoutMs: 2500, venues, clock: () => t }), /a: timeout; b: timeout; c: no time left/);
  assert.deepEqual(asked, [['a', 2500], ['b', 500]]);
});

test('kanban #5951: a stale or wrong answer is not a failed request - Kraken errors and empty answers are refused clearly', async () => {
  await assert.rejects(krakenTradeCents(async () => json({ error: ['EService:Unavailable'], result: {} })), /the ticker answered EService:Unavailable/);
  await assert.rejects(bitstampTickerCents(async () => json({ last: 'x', timestamp: '1' })), /no price/);
  // the Coinbase-only reader of ruling #2781 is kept as it was
  await assert.rejects(coinbaseReading(venue(['api.exchange.coinbase.com'])), /the ticker answered 503/);
});
