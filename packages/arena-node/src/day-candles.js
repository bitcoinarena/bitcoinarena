// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A SEAT'S OWN READ OF A UTC DAY'S CANDLES (§25A.8, kanban #3988): the 48 thirty-minute BTC-USD candles of one finished UTC day, from
// the public price sources Orange Pill Run's old service read (packages/orange-pill-run/src/candles.mjs, kanban #3247) - Coinbase
// Advanced Trade (30 min), Coinbase Exchange (15 min merged in pairs), Kraken, Bitstamp - in that order, the first whose day is
// complete and sane. Every price in WHOLE CENTS, cut at the cent from the source's decimal (arena-protocol day-level.js centsOfDecimal).
// What a seat reads is only its own reading: the level is the committee's median of at least five such readings (day-level.js).
import { DAY_S, CANDLE_S, DAY_CANDLES, centsOfDecimal, checkDayCandles } from '../../arena-protocol/src/day-level.js';

const pick = (rows, start) => {
  const by = new Map();
  for (const r of rows) if (r && Number.isInteger(r[0]) && r[0] >= start && r[0] < start + DAY_S) by.set(r[0], r);
  return [...by.values()].sort((a, b) => a[0] - b[0]);
};
const row = (t, o, h, l, c) => [Number(t), centsOfDecimal(o), centsOfDecimal(h), centsOfDecimal(l), centsOfDecimal(c)];

async function getJson(fetcher, url, timeoutMs) {
  const r = await fetcher(url, { signal: AbortSignal.timeout(timeoutMs), headers: { accept: 'application/json', 'user-agent': 'arena-node/day-level' } });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

export const DAY_SOURCES = Object.freeze([
  { name: 'coinbase', async get(f, start, to) {
    const j = await getJson(f, `https://api.coinbase.com/api/v3/brokerage/market/products/BTC-USD/candles?start=${start}&end=${start + DAY_S - CANDLE_S}&granularity=THIRTY_MINUTE`, to);
    return pick((j.candles || []).map((c) => row(c.start, c.open, c.high, c.low, c.close)), start);
  } },
  { name: 'coinbase-exchange-15m', async get(f, start, to) {
    const iso = (s) => new Date(s * 1000).toISOString();
    const j = await getJson(f, `https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=900&start=${iso(start)}&end=${iso(start + DAY_S - 900)}`, to);
    if (!Array.isArray(j)) throw new Error('unexpected answer');
    const q = pick(j.map((c) => row(c[0], c[3], c[2], c[1], c[4])), start), by = new Map(q.map((c) => [c[0], c]));
    const out = [];
    for (let t = start; t < start + DAY_S; t += CANDLE_S) {
      const a = by.get(t), b = by.get(t + 900);
      if (a && b) out.push([t, a[1], Math.max(a[2], b[2]), Math.min(a[3], b[3]), b[4]]);
    }
    return out;
  } },
  { name: 'kraken', async get(f, start, to) {
    const j = await getJson(f, `https://api.kraken.com/0/public/OHLC?pair=XBTUSD&interval=30&since=${start - 1}`, to);
    if (j.error && j.error.length) throw new Error(String(j.error));
    const k = Object.keys(j.result || {}).find((x) => x !== 'last');
    return pick(((j.result || {})[k] || []).map((c) => row(c[0], c[1], c[2], c[3], c[4])), start);
  } },
  { name: 'bitstamp', async get(f, start, to) {
    const j = await getJson(f, `https://www.bitstamp.net/api/v2/ohlc/btcusd/?step=1800&limit=48&start=${start}`, to);
    return pick(((j.data && j.data.ohlc) || []).map((c) => row(c.timestamp, c.open, c.high, c.low, c.close)), start);
  } },
]);

/** readDayCandles(dayStartS) -> { source, candles } of the finished day; throws when no source gave the whole day. */
export async function readDayCandles(dayStartS, { fetcher = fetch, sources = DAY_SOURCES, timeoutMs = 15000, nowS = Math.floor(Date.now() / 1000) } = {}) {
  if (nowS < dayStartS + DAY_S) throw new Error('that day has not ended yet');
  const why = [];
  for (const src of sources) {
    try {
      const candles = await src.get(fetcher, dayStartS, timeoutMs);
      const bad = candles.length === DAY_CANDLES ? checkDayCandles(candles, dayStartS) : `${candles.length} of ${DAY_CANDLES} candles`;
      if (bad) throw new Error(bad);
      return { source: src.name, candles };
    } catch (e) { why.push(`${src.name}: ${e.message}`); }
  }
  throw new Error(`no source gave the whole day (${why.join('; ')})`);
}
