// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE TABLE'S RESEATS ARE WAITED FOR ONLY WHILE THEY CAN MATTER (kanban #5195): one silent seat held every committee check of a table's round for the
// whole time limit of GET /reseat, though the other seats had already said that no reseat stands.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toHex } from '../../arena-protocol/src/hash.js';
import { keyFor } from '../../arena-node/test/curve.js';
import { earlyReseatOf, forgetReseats } from '../src/committee.js';
import { pageCurve } from '../src/page-curve.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const NODES = Array.from({ length: 14 }, (_, i) => `https://s${i}.example`);
const settled = async () => { for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r)); return 'waiting'; };
/** GET /reseat of a table asked of 14 seats: `say(i, reseats)` is seat i's answer; `ended` the seats whose read was ended. A reseat of 7 settlement seats stands on 5 signatures. */
function reseat(slots = 7) {
  const held = NODES.map(() => { let give; const p = new Promise((r) => { give = r; }); return { p, give }; }), ended = [];
  const fetcher = (url, { signal }) => { const i = Number(new URL(url).host.match(/^s(\d+)/)[1]);
    return Promise.race([held[i].p, new Promise((_, no) => signal.addEventListener('abort', () => { ended.push(i); no(signal.reason); }))]); };
  forgetReseats();
  const asked = earlyReseatOf({ anchorHex: 'aa'.repeat(32), contract: { settlementSlots: slots, gameVerifySlots: slots }, nodes: NODES, fetcher, verify: pageCurve.verify, base: [b32(1)], drawn: [b32(1)] });
  return { say: (i, reseats = []) => held[i].give(Response.json({ node: toHex(keyFor(i + 1)), reseats })), now: () => Promise.race([asked, settled()]), ended };
}

test('no early reseat is said once the seats still to answer are too few to sign one, and their reads are ended', async () => {
  const r = reseat();
  for (let i = 0; i < 9; i++) r.say(i);
  assert.equal(await r.now(), 'waiting', 'five seats could still hand a reseat that stands');
  r.say(9);
  assert.equal(await r.now(), null);
  assert.deepEqual(r.ended.slice(-4), [10, 11, 12, 13]);
});

test('a reseat any seat names is waited for whole', async () => {
  const r = reseat();
  for (let i = 0; i < 13; i++) r.say(i, i ? [] : [{ scope: 0 }]);
  assert.equal(await r.now(), 'waiting');
  r.say(13);
  assert.equal(await r.now(), null);
});

test('a committee size with no threshold of its own has every answer waited for', async () => {
  const r = reseat(5);
  for (let i = 0; i < 13; i++) r.say(i);
  assert.equal(await r.now(), 'waiting');
  r.say(13);
  assert.equal(await r.now(), null);
});
