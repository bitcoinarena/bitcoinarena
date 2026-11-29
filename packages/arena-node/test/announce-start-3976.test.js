// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A SIGNED ADDRESS ANNOUNCEMENT AT START AND AT EVERY ADDRESS CHANGE (kanban #3976, #3925 step 2, spec §25.3, §25B.2, §25B.9: "a restarted quick
// tunnel is back in the rank within a minute"). Two real seats on a regtest census: node A restarts over its own store under a new address and
// census seat B holds the new one within seconds; and a start whose first push reached no seat (A's census not read yet) is tried again, not
// left to the 10-minute clock.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { announceAtStart, ANNOUNCE_START_AT_MS } from '../src/address-book.js';

const entry = (pub, endpoint) => ({ pubkey: pub, advert: { endpoint, timestamp: 0 } });
const hexOf = (b) => Buffer.from(b).toString('hex');
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const seat = (db, census, publicEndpoint = null) => serve(db, { port: 0, ...(publicEndpoint ? { publicEndpoint } : {}), chain: 'bitcoin-regtest', chainTip: async () => 300,
  ballot: { censusEntriesAt: async () => census() } });
async function heldAt(base, node, endpoint, mostMs) {
  const t0 = Date.now();
  while (Date.now() - t0 < mostMs) {
    try {
      const b = await (await fetch(`${base}/address-announcements?node=${node}`)).json();
      if ((b.announcements || []).some((a) => a.node === node && a.endpoint === endpoint)) return Date.now() - t0;
    } catch { /* again */ }
    await sleep(250);
  }
  return null;
}

test('#3976 a node restarted under a new address is held there by a census seat within a minute', { timeout: 120000 }, async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'announce-3976-')), 'a.db');
  let list = [];
  const b = await seat(openStore(':memory:'), () => list);
  const B = `http://127.0.0.1:${b.port}`;
  let a = await seat(openStore(file), () => list, 'https://first-name.trycloudflare.com');
  const node = hexOf(a.round.pubkey);
  list = [entry(a.round.pubkey, 'https://advertised.example'), entry(b.round.pubkey, B)];
  try {
    const first = await heldAt(B, node, 'https://first-name.trycloudflare.com', 60000);
    assert.ok(first !== null, 'the first address reached seat B');
    await a.close();
    const restartAt = Date.now();
    a = await seat(openStore(file), () => list, 'https://second-name.trycloudflare.com');
    assert.equal(hexOf(a.round.pubkey), node, 'the same node key');
    const second = await heldAt(B, node, 'https://second-name.trycloudflare.com', 60000);
    console.log(`first address held after ${first} ms; the new one ${Date.now() - restartAt} ms after the restart`);
    assert.ok(second !== null, 'the new address reached seat B within a minute');
    const held = (await (await fetch(`${B}/address-announcements?node=${node}`)).json()).announcements.filter((x) => x.node === node);
    assert.deepEqual(held.map((x) => x.endpoint), ['https://second-name.trycloudflare.com'], 'the old one replaced');
  } finally { await a.close(); await b.close(); }
});

test('#3976 a start whose first push reached no seat tries again: held within a minute, not at the 10-minute clock', { timeout: 120000 }, async () => {
  let bList = [], aList = [];
  const b = await seat(openStore(':memory:'), () => bList);
  const B = `http://127.0.0.1:${b.port}`;
  const a = await seat(openStore(':memory:'), () => aList, 'https://late-census.trycloudflare.com');
  const node = hexOf(a.round.pubkey);
  bList = [entry(a.round.pubkey, 'https://advertised.example'), entry(b.round.pubkey, B)];
  try {
    await sleep(ANNOUNCE_START_AT_MS[0] + 2500);   // A's push at 5 s went nowhere: its census named no seat yet
    assert.equal(await heldAt(B, node, 'https://late-census.trycloudflare.com', 500), null, 'not held yet');
    aList = bList;
    const ms = await heldAt(B, node, 'https://late-census.trycloudflare.com', 60000);
    console.log(`held ${ms} ms after A's census named seat B`);
    assert.ok(ms !== null, 'the start tried again and seat B holds the address');
  } finally { await a.close(); await b.close(); }
});

test('#3976 announceAtStart: tries at each offset until a seat took it, at most five times, and stops', async () => {
  const run = async (answers) => {
    const at = [], timers = [];
    let i = 0;
    const s = announceAtStart({ announce: async () => answers[i++] ?? null, setTimer: (f, ms) => { timers.push([f, ms]); return timers.length; }, clearTimer: () => {} });
    let t = 0;
    while (timers.length) { const [f, ms] = timers.shift(); t += ms; at.push(t); await f(); }
    s.stop();
    return at;
  };
  assert.deepEqual(await run([]), [5000, 15000, 30000, 50000, 80000], 'nobody took it: five tries');
  assert.deepEqual(await run([{ took: 0 }, { took: 2 }]), [5000, 15000], 'stops once a seat took it');
  assert.deepEqual(await run([{ took: 1 }]), [5000]);
  let n = 0;
  const s = announceAtStart({ announce: async () => { n++; return null; }, atMs: [20, 40] });
  s.stop();
  await sleep(80);
  assert.equal(n, 0, 'stopped before the first try: nothing sent');
});
