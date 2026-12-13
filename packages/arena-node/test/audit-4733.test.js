// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4733 - wf20 c1-outsider-nostr #1 (gap in #2847/#3600): the proof-of-work gate of a nearly full pool asks work only of an author that holds
// nothing in that pool ("seenHere"). Kind 30078 is parameterized replaceable, so a key that holds ONE seed may write any number of
// further 30078 events under NEW `d` values (up to its author quota: 500 events / 4 MB) - each one GROWS the pool, and none pays work.
// A stranger with a handful of keys, each with one free seed written while the pool was below 90 %, fills the last 10 % and refills
// every seat an honest newcomer takes, for free, forever; every newcomer (a signer login's only seed) must mine the maximum difficulty
// (the page mines up to 28 bits on its one thread, ~10 min) while the filler never mines at all.
// Safe: an author that GROWS a nearly full pool (a new event, not a replacement of its own) pays the work an unseen author pays;
// replacing its own seed stays free.
import test from 'node:test';
import assert from 'node:assert/strict';
import { startRelay, leadingZeroBits } from '../src/nostr-relay.js';
import { key, ev, publish } from './_r22-common.mjs';

// an UNMINED event (under 4 leading zero bits)
const unmined = (k, o) => { for (let at = o.at; ; at -= 1000) { const e = ev(k, { ...o, at }); if (leadingZeroBits(e.id) < 4) return e; } };

test('wf20 c1-outsider-nostr #1: keys holding one seed grow a nearly full seed pool with new-d 30078 events and never pay the work', async () => {
  const r = await startRelay({ port: 0, limits: { seedEvents: 40, powBase: 8, powMax: 10 }, pow: true });
  const socks = [];
  try {
    const t0 = Math.floor(Date.now() / 1000) - 1000;
    // 4 stranger keys, one free seed each (the pool is empty: no work asked)
    const keys = [key(), key(), key(), key()];
    const first = await publish(r.port, keys.map((k, i) => ev(k, { kind: 30078, at: t0 + i, tags: [['d', 'bitcoin-arena/seed']], content: 'junk' })), socks);
    assert.ok(first.every((m) => m[2] === true));
    // they grow the pool under new d values, unmined, to 40 of 40
    const grow = [];
    for (let j = 0; j < 9; j++) for (const k of keys) grow.push(unmined(k, { kind: 30078, at: t0 + 10 + j, tags: [['d', `junk-${j}`]], content: 'junk' }));
    const oks = await publish(r.port, grow, socks);
    // the writes made while the pool was already past 90 % (its 37th seed on)
    const pricey = oks.slice(37 - keys.length);   // before.n >= 37 of 40: past POW_FILL
    const freeWhenPriced = pricey.filter((m) => m[2] === true).length;
    // a fresh key (a newcomer) IS asked for the work now
    const [fresh] = await publish(r.port, [unmined(key(), { kind: 30078, at: t0 + 50, tags: [['d', 'bitcoin-arena/seed']], content: 'sealed' })], socks);
    console.log(`  FACTS: ${oks.filter((m) => m[2] === true).length} of ${oks.length} unmined new-d seeds kept; ${freeWhenPriced} of ${pricey.length} written with the pool past 90 % paid no work; a newcomer's unmined seed: ${JSON.stringify(fresh.slice(2))}`);
    assert.match(String(fresh[3]), /^pow:/, 'the gate asks a newcomer for work (precondition)');
    assert.equal(freeWhenPriced, 0, 'an author growing a nearly full seed pool with a new d pays the same work a newcomer pays');
  } finally { for (const w of socks) w.terminate(); await r.close(); }
});
