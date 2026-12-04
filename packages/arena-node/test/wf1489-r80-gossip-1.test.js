// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 r80 gossip 1 (#4086, collusion and chains): ONE SEAT'S "HELD IT AT 0" COUNTS ONCE PER ROOT IT WAS PULLED AT.
// funding_held_claims is keyed (id, seat) with seat = the pulled base URL (server.js fundingBook pull: seat: String(base), base from networkSeats(),
// a census node's endpoint as the address book resolves it - its NEWEST signed announcement, any public origin with one path segment). decide()
// pulls again on every pass while any seat did not answer (kanban #2488, up to PULL_WAIT_MS = 6 h), and each pass's claims are kept for good.
// Chain: colluder D withholds its answer from the victim seat X (decide keeps re-pulling), colluder M answers atMs 0 for a signal signed after the
// end block and announces a new address (https://m.example/r1, /r2, ...) between passes. Each pass adds one more "early holder": B grows past 2 L
// (L = X itself + the honest late holders Y, Z) after 9 passes (L = X, Y, Z, D: B > 8), and the late 15th signal passes at X while the network's truth is 14.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { createFundingBook } from '../src/funding-book.js';
import { encodeFundingProposal, fundingProposalId, encodeFundingSignal, fundingSignalId } from '../../arena-protocol/src/funding.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const sk = (n) => { const b = new Uint8Array(32); b[0] = 1; b[30] = n >> 8; b[31] = n & 255; return b; };
const pk = (n) => schnorr.getPublicKey(sk(n));
const verify = (s, m, k) => schnorr.verify(s, m, k);
const hexOf = (bytes, id, n) => toHex(Uint8Array.from([...bytes, ...schnorr.sign(id, sk(n))]));
const NODES = Array.from({ length: 100 }, (_, i) => i + 1);
const P = { networkId: new Uint8Array(32).fill(7), author: pk(1), publishedHeight: 156800, amountSats: 250000n, lnurl: 'dev@bitcoin-arena.io', purpose: 'A second relay' };
const proposalHex = () => hexOf(encodeFundingProposal(P), fundingProposalId(P), 1);
const signalHex = (n, atHeight = 156850) => { const s = { proposalId: fundingProposalId(P), node: pk(n), atHeight }; return hexOf(encodeFundingSignal(s), fundingSignalId(s), n); };
const END = 157808;
const S16 = signalHex(16);

test('one colluding seat re-announcing its address between decide passes does not backdate a late signal', async () => {
  const clock = { now: 1_000_000 }, state = { tip: 157807 }, endBlock = { at: null }, seats = {};
  const mRoot = { n: 0 };            // M's announced root: the address book follows its newest announcement
  const dAnswers = { on: false };    // D withholds from X until it chooses to answer
  const make = (self) => createFundingBook({ db: openStore(':memory:'), verify, tip: async () => state.tip, now: () => clock.now,
    isBonded: (hex) => NODES.some((n) => toHex(pk(n)) === hex),
    activeAt: async (end) => ({ ok: true, nodes: NODES.map((n) => toHex(pk(n))), fromHeight: end - 432 }),
    endTimeAt: async (h) => (h === END ? endBlock.at : null),
    // server.js (kanban #4122): each pulled root mapped to the census key whose newest announcement it is - M's every root is M
    seatKeyOf: (u) => { const m = /^https:\/\/([a-z])\.example(\/|$)/.exec(String(u)); return m ? `key-${m[1]}` : null; },
    // server.js's pull: one row per network seat answer, seat = that seat's base URL; a seat that did not answer is in `missing`
    pull: async (pid) => {
      const missing = [], out = [];
      for (const [k, b] of Object.entries(seats)) {
        if (k === self) continue;
        if (k === 'd' && !dAnswers.on) { missing.push('https://d.example'); continue; }
        let items = b.itemsOf(pid).map((x) => ({ kind: x.kind, hex: x.hex, atMs: Number(x.atMs) }));
        let base = `https://${k}.example`;
        if (k === 'm') { items = items.map((x) => ({ ...x, atMs: 0 })); base = `https://m.example/r${mRoot.n}`; }
        out.push(...items.map((x) => ({ ...x, seat: base })));
      }
      out.missing = missing;
      return out;
    } });
  for (const k of ['x', 'y', 'z', 'm', 'd']) seats[k] = make(k);
  for (const b of Object.values(seats)) { await b.add('proposal', proposalHex()); for (let i = 1; i <= 14; i++) await b.add('signal', signalHex(i + 1)); }
  clock.now += 60_000; endBlock.at = clock.now + 1000; state.tip = END;
  // the 15th signal is signed and reaches EVERY seat after the end block's time
  clock.now += 5000; for (const b of Object.values(seats)) await b.add('signal', S16);
  clock.now += 600_000; state.tip = END + 10;
  // X's decide passes while D withholds; M re-announces between them
  for (let pass = 0; pass < 12; pass++) { mRoot.n = pass; const r = await seats.x.decide(); assert.equal(r.length, 0, 'decided while a seat was missing'); clock.now += 60_000; }
  dAnswers.on = true;
  const [o] = await seats.x.decide();
  const [oy] = await seats.y.decide();
  console.log(`  X ${o.state} ${o.supporters}; Y ${oy.state} ${oy.supporters}`);
  assert.deepEqual([o.state, o.supporters], [oy.state, oy.supporters], 'one colluding seat at 12 roots backdated the late signal at X: the period split');
  assert.equal(o.supporters, 14, 'the signal every seat first held after the end block counted at X');
});
