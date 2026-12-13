// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4789 (audit wf20 c2-pat-faucet-3) (P5, gap in #2697 - the #3823/#3366/#3860 pattern at the explorer): GET /api/tx/<64 hex> for an id D1 does not hold
// (or any id with ?fresh) asks every seat GET /tx?id= at once. #2697 bounds it per caller - ipKey, one IPv6 /64 - at LIVE_READS_PER_MIN (5) a
// minute, with no bound for the caller's network and none for all callers together. A stranger with one ordinary IPv6 /48 (65,536 /64s) is
// 65,536 callers: each fresh /64 gets 5 live fan-outs a minute, so his loop of made-up ids is multiplied onto every seat without limit again.
// (The faucet's own doors count a /48 and a /24 since #2539, #3366, #3823, #3860.)
// Safe: one IPv6 /48 gets a bounded number of live seat reads a minute, not 5 per /64 it holds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../../../src/website/explorer/worker.js';

const MIG = new URL('../../../src/website/explorer/migrations/', import.meta.url);
function store() {
  const db = new DatabaseSync(':memory:');
  for (const f of readdirSync(MIG).sort()) db.exec(readFileSync(new URL(f, MIG), 'utf8'));
  const prepare = (sql) => { const st = { b: [], bind: (...b) => { st.b = b; return st; }, all: async () => ({ results: db.prepare(sql).all(...st.b) }),
    first: async () => db.prepare(sql).get(...st.b) ?? null, run: async () => db.prepare(sql).run(...st.b) }; return st; };
  return { env: { DB: { prepare, batch: async (l) => { for (const s of l) await s.run(); } }, EXPLORER: { get: async () => null, put: async () => {} }, UMAMI_SEND: 'off' } };
}

test('wf20 c2-pat-faucet-3: one IPv6 /48\'s requests for made-up ids are not multiplied onto the seats without bound', async () => {
  const { env } = store();
  const real = globalThis.fetch;
  let seatReads = 0, liveFanouts = 0;
  globalThis.fetch = async (url) => { if (String(url).includes('/tx?id=')) seatReads++; return new Response(JSON.stringify({ known: false }), { status: 404 }); };
  const NETS = 200, PER = 5;   // 200 /64s of 2001:db8:77::/48, five made-up ids each
  try {
    for (let s = 0; s < NETS; s++) {
      const ip = `2001:db8:77:${s.toString(16)}::1`;
      for (let i = 0; i < PER; i++) {
        const before = seatReads;
        const id = (0x700000 + s * PER + i).toString(16).padStart(64, '0');
        const r = await worker.fetch(new Request(`https://explorer.bitcoinarena.io/api/tx/${id}`, { headers: { 'cf-connecting-ip': ip } }), env, { waitUntil: () => {} });
        await r.text();
        if (seatReads > before) liveFanouts++;
      }
    }
  } finally { globalThis.fetch = real; }
  const seats = seatReads / Math.max(1, liveFanouts);
  console.log('  MEASURED:', JSON.stringify({ requests: NETS * PER, fromOne48: true, liveFanouts, seatReads, seatsPerFanout: seats }));
  assert.ok(liveFanouts <= 50, `${NETS} /64s of one /48 made ${liveFanouts} live fan-outs (${seatReads} seat reads) in one minute; one /64 alone gets 5`);
});
