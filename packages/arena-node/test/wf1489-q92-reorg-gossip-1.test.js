// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q92-reorg-gossip-1: a departure notice's anchor height, once read, is kept after the chain took its block back.
//
// absences.js keeps one notice per (federation, peer, node) with the anchor height this seat read (scanDepartures, POST /departure,
// the peer pull). A reorg that takes the anchor's block away is never noticed: the rescan of the newest blocks finds the same
// notice in its new block at a later height and offerDeparture refuses it ("had.postedAt >= d.postedAt" and a later anchor is not
// "anchoredBetter"), and nothing ever re-reads a held anchor. The seat keeps counting the notice from a block that is no longer on
// its chain, while a seat that only saw the new chain counts it from the new block (or not at all) - DEPARTED at one seat, not at
// the other: different federation record bodies and a founding triggered on a block the chain no longer holds.
//
// SAFE BEHAVIOUR: after the reorg, the seat that read the old block counts the notice exactly as a seat that only read the
// chain as it stands now.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { signDeparture, departureAnchorScript, departuresInBlock, DEPARTURE_ANCHOR_HEIGHT } from '../../arena-protocol/src/absence.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { createAbsences } from '../src/absences.js';
import { noticeTriggers } from '../src/founding-seat.js';

const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const FED = new Uint8Array(32).fill(0x3d);
const keys = Array.from({ length: 4 }, (_, i) => { const secret = new Uint8Array(32).fill(i + 91); return { secret, pub: schnorr.getPublicKey(secret) }; });
const peerOf = (i) => Uint8Array.from([2, ...new Uint8Array(32).fill(0xa0 + i)]);
const record = { federationId: FED, nominal: 4, threshold: 3, guardians: keys.map((k, i) => ({ peerKey: peerOf(i), nodePubkey: k.pub })) };
const held = [{ federation: toHex(FED), status: 'OPEN', record }];
const NOTICE = 432;
const GATE = DEPARTURE_ANCHOR_HEIGHT.testnet4;
const notice = ({ postedAt, leaveAfter, i = 0 }) => signDeparture({ federationId: FED, peerKey: peerOf(i), leaveAfterHeight: leaveAfter, postedAt, nodePubkey: keys[i].pub },
  (m) => schnorr.sign(m, keys[i].secret));

const u32le = (n) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
let coin = 0;
function rawTx(scripts) {
  const prev = new Array(32).fill(0); prev[0] = ++coin & 255; prev[1] = (coin >> 8) & 255;
  const b = [...u32le(2), 1, ...prev, ...u32le(0), 0, ...u32le(0xffffffff), scripts.length];
  for (const s of scripts) b.push(...new Array(8).fill(0), s.length, ...s);
  b.push(...u32le(0));
  return Uint8Array.from(b);
}
const txidOf = (raw) => toHex(Uint8Array.from(parseTransaction(raw).txid).reverse());

// A SEAT'S BITCOIND, with branches: a block's hash is its height and its branch number, so a reorg gives each height a new block
function chainOf(base) {
  let branch = 1;
  let blocks = new Map();
  let tip = base;
  const ensure = (h) => { if (!blocks.has(h)) blocks.set(h, { hash: toHex(Uint8Array.from([...u32le(h), ...new Array(28).fill(branch)])), txs: [rawTx([Uint8Array.from([0x51])])] }); return blocks.get(h); };
  const rawBlock = (h) => { const b = ensure(h); const parts = [new Uint8Array(80), Uint8Array.from([b.txs.length]), ...b.txs]; const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };
  return {
    put(raw, h) { ensure(h).txs.push(raw); if (h > tip) tip = h; return { txid: txidOf(raw), blockHash: ensure(h).hash }; },
    mineTo(h) { for (let x = tip + 1; x <= h; x++) ensure(x); tip = Math.max(tip, h); },
    // the blocks from `from` up are replaced by another branch's (the chain the network now follows)
    reorgFrom(from) { branch++; const kept = new Map([...blocks].filter(([h]) => h < from)); blocks = kept; tip = from - 1; },
    get tip() { return tip; },
    scanner() {
      return { tipHeight: async () => tip, blockHashAt: async (h) => (h <= tip ? ensure(h).hash : null),
        departuresAt: async (h, hash) => (hash === ensure(h).hash ? departuresInBlock(rawBlock(h), h) : []) };
    },
    // getrawtransaction <txid> true <blockhash>, answered only for a block on the main chain (main.js confirmedTx)
    confirmedTx: async (txid, blockHash) => { for (const [h, b] of blocks) if (h <= tip && b.hash === blockHash) { const t = b.txs.find((r) => txidOf(r) === txid); return t ? { raw: t, height: h } : null; } return null; },
  };
}
async function scanAll(seat, chain) {
  for (let i = 0; i < 64; i++) { const r = await seat.scanDepartures(chain.scanner()); if (r.to === null || r.to >= chain.tip) return; }
}

test('q92-1: a notice whose anchor block the chain took back is counted from the block the chain holds now, as a seat that only saw the new chain counts it', async () => {
  const A = GATE + 500;
  const chain = chainOf(A - 5);
  // the leaver's notice, leave_after exactly departure_notice after its anchor at A
  const d = notice({ postedAt: A - 1, leaveAfter: A + NOTICE });
  const tx = rawTx([departureAnchorScript(d)]);
  chain.put(tx, A);
  chain.mineTo(A + 1);
  const seat = createAbsences({ verify, confirmedTx: chain.confirmedTx, anchorGate: GATE });
  await scanAll(seat, chain);
  assert.equal(seat.departureNotices()[0].anchor.height, A, 'the seat read the anchor in block A');

  // A REORG: blocks A and A + 1 leave the chain; the same anchor transaction confirms again three blocks later
  chain.reorgFrom(A);
  chain.mineTo(A + 2);
  chain.put(tx, A + 3);
  chain.mineTo(A + 5);
  assert.equal(await chain.confirmedTx(txidOf(tx), seat.departureNotices()[0].anchor.blockHash), null, 'the block the seat holds the anchor in is no longer on the chain');
  await scanAll(seat, chain);                 // the seat's own minute pass, rescanning the newest blocks

  // a seat that only ever read the chain as it is now
  const fresh = createAbsences({ verify, confirmedTx: chain.confirmedTx, anchorGate: GATE });
  await scanAll(fresh, chain);
  assert.equal(fresh.departureNotices()[0].anchor.height, A + 3);

  const at = A + NOTICE;
  const mine = seat.departureFor(record, peerOf(0), NOTICE, at);
  const theirs = fresh.departureFor(record, peerOf(0), NOTICE, at);
  const trig = (s) => noticeTriggers({ held, notices: s.departureNotices(), departureNotice: NOTICE, verify, gate: GATE, tip: A + 5 }).map((x) => x.height);
  console.log(`after the reorg: seat holds anchor height ${seat.departureNotices()[0].anchor.height} (block ${seat.departureNotices()[0].anchor.blockHash.slice(0, 16)}), fresh seat ${fresh.departureNotices()[0].anchor.height}; departureFor at ${at}: seat ${mine.ok} (${mine.why || 'DEPARTED'}), fresh ${theirs.ok} (${theirs.why || 'DEPARTED'}); founding triggers: seat ${JSON.stringify(trig(seat))}, fresh ${JSON.stringify(trig(fresh))}`);
  assert.equal(seat.departureNotices()[0].anchor.height, A + 3, 'the held anchor follows the chain: the notice is counted from the block that holds it now');
  assert.equal(mine.ok, theirs.ok, 'both seats agree whether the guardian DEPARTED at A + 432');
  assert.deepEqual(trig(seat), trig(fresh), 'both seats trigger the founding at the same height');
});

test('q92-1b: an anchor whose block left the chain and that never confirms again no longer counts', async () => {
  const A = GATE + 900;
  const chain = chainOf(A - 5);
  const d = notice({ postedAt: A - 1, leaveAfter: A + NOTICE + 10, i: 1 });
  chain.put(rawTx([departureAnchorScript(d)]), A);
  chain.mineTo(A + 1);
  const seat = createAbsences({ verify, confirmedTx: chain.confirmedTx, anchorGate: GATE });
  await scanAll(seat, chain);
  assert.equal(seat.departureNotices()[0].anchor.height, A);
  // the branch is lost and the anchor transaction is not in the chain that won (its input spent by another)
  chain.reorgFrom(A);
  chain.mineTo(A + 8);
  await scanAll(seat, chain);
  const due = seat.departureFor(record, peerOf(1), NOTICE, A + NOTICE + 10);
  const trig = noticeTriggers({ held, notices: seat.departureNotices(), departureNotice: NOTICE, verify, gate: GATE, tip: A + 8 });
  console.log(`anchor gone from the chain: seat still holds height ${seat.departureNotices()[0].anchor && seat.departureNotices()[0].anchor.height}; departureFor ${due.ok}; founding triggers ${JSON.stringify(trig.map((x) => x.height))}`);
  assert.equal(due.ok, false, 'no anchor on this seat\'s chain: the notice does not count');
  assert.equal(trig.length, 0, 'no founding is triggered from a block the chain does not hold');
});
