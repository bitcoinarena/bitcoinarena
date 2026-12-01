// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3899: loaded into the round service by the harness's test only (node --import). Two stand-ins: the chart day's candles from the
// package's own fixture instead of the public price sources (Coinbase's answer format, so src/candles.mjs reads them as it reads Coinbase),
// and a clock the test can move on (STUB_CLOCK_FILE: milliseconds added to Date.now) so a 10-minute test round ends without 10 minutes.
import { readFileSync } from 'node:fs';

const fixture = JSON.parse(readFileSync(process.env.STUB_CANDLES, 'utf8'));
const realNow = Date.now.bind(Date);
let offset = 0, readAt = 0;
Date.now = () => {
  const t = realNow();
  if (t - readAt > 200) { readAt = t; try { offset = Number(readFileSync(process.env.STUB_CLOCK_FILE, 'utf8')) || 0; } catch { offset = 0; } }
  return t + offset;
};
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts) => {
  const u = new URL(String(url));
  if (u.hostname !== 'api.coinbase.com') return u.hostname.endsWith('.coinbase.com') || /kraken|bitstamp/.test(u.hostname) ? new Response('{}', { status: 503 }) : realFetch(url, opts);
  const start = Number(u.searchParams.get('start'));
  const day = fixture.days.find((d) => d.candles[0][0] === start);
  if (!day) return new Response('{}', { status: 404 });
  const candles = day.candles.map(([t, o, h, l, c]) => ({ start: String(t), open: String(o), high: String(h), low: String(l), close: String(c) })).reverse();
  return new Response(JSON.stringify({ candles }), { status: 200, headers: { 'content-type': 'application/json' } });
};
