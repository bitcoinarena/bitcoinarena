// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4713 (wf20 c1-reorg-census-2): AN EARLY RESEAT'S "NO RESEAT" ON A DRAW BLOCK A REORG TOOK BACK (gap in #4464). evaluate() draws on block D at
// 0 confirmations. When that draw ends in no reseat ("the draw seats the members it would replace", or a failed draw), the trigger goes
// into `noop` and is never drawn again - dropReorged() checks only KEPT reseat records, so a one-block reorg of D that changes the seed is
// never followed: every seat on the canonical chain reseats the table, the seat that saw the orphaned block keeps the old (stalled) seating
// and never takes part in the new one, until it restarts. The safe behaviour: a "no reseat" verdict is held to the block it was drawn on,
// as a kept reseat is (#4464), and the trigger is drawn again on the block the chain holds now.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { createEarlyReseat } from '../src/early-reseat-seat.js';
import { toHex, taggedHash } from '../../arena-protocol/src/hash.js';
import { makeStalled, drawReseat, reseatSeed } from '../../arena-protocol/src/early-reseat.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';

const GAME = new Uint8Array(32).fill(0x3b);
const b32 = (n) => new Uint8Array(32).fill(n);
const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const ANCHOR = toHex(new Uint8Array(32).fill(0xa7));
const CONTRACT = {
  networkId: NETWORK_ID_REGTEST, configHash: b32(1), censusConfirmations: 1, gameVerifySlots: 7, settlementSlots: 7, protocolVersion: 2,
  gameId: GAME, simCoreHash: b32(9), committeeTimeMs: 0n, randomnessRule: 'bitcoin-block-hash', startTimeMs: 1n, entryCloseMs: 2n,
  objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT',
  federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
  donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000, censusRoot: b32(2),
  stakeMsat: 1000n, bondMinSats: 50000n, blockTicks: 4920, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
  timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [], roundIndex: 12,
};

test('a "no reseat" drawn on a block a reorg took back is drawn again on the block the chain holds (the seat reseats as every other seat does)', async () => {
  const secrets = Array.from({ length: 8 }, (_, i) => taggedHash('TEST/wf20-2', Uint8Array.of(i)));
  const pks = secrets.map((s) => schnorr.getPublicKey(s));
  const census = pks.map((k, i) => ({ txid: b32(0x80 + i), vout: 0, pubkey: k, bondSats: 50000n, height: 1, hostedGames: [GAME], roles: ['game', 'settlement'], spent: false }));
  // the table's seating: seven of the eight census nodes
  const members = pks.slice(0, 7).map(toHex).sort();
  const memberIdx = members.map((h) => pks.findIndex((k) => toHex(k) === h));
  const H = 102;
  // two candidate block hashes at H: one whose draw seats exactly the old seven, one whose draw seats the eighth node
  const hashOf = (n) => toHex(taggedHash('TEST/wf20-2/block', Uint8Array.of(n)));
  const same = (hash) => { const d = drawReseat({ entries: census, contract: CONTRACT, excluded: [], seed: reseatSeed(ANCHOR, H, hash) }); return d.ok && [...d.seated.settlement].sort().join() === members.join(); };
  let orphan = null, canonical = null;
  for (let n = 0; n < 256 && (orphan === null || canonical === null); n++) { const h = hashOf(n); if (same(h)) { if (orphan === null) orphan = h; } else if (canonical === null) canonical = h; }
  assert.ok(orphan && canonical, 'precondition: hashes found for both draws');

  const chain = { tip: H, hashAt: (h) => (h === H ? orphan : toHex(taggedHash('TEST/wf20-2/other', Uint8Array.of(h & 255)))) };
  const me = pks[0];
  const er = createEarlyReseat({ db: openStore(':memory:'), me, sign: (d) => schnorr.sign(d, secrets[0]), verify, fetcher: async () => new Response('', { status: 404 }),
    tipHeight: async () => chain.tip, blockHashAt: async (h) => (h <= chain.tip ? chain.hashAt(h) : null), censusEntriesAt: async () => census, log: () => {} });
  // three STALLED words (f+1 of 7) of the seating, signed at tip 100 (H = 102), absent none (an 'unattested' stall of a formed key)
  const words = memberIdx.slice(0, 3).map((i) => makeStalled({ anchor: ANCHOR, keyEpoch: 1, tip: 100, nodes: members, absent: [], signer: toHex(pks[i]) }, (d) => schnorr.sign(d, secrets[i])));
  const ctx = { anchorHex: ANCHOR, ownNodes: members, seriesId: b32(3), roundIndex: 12, drawn: [], slots: 7 };
  assert.equal(er.takeWords(words, ctx), 3);
  const first = await er.evaluate(ctx, CONTRACT);
  assert.equal(first.reseated, undefined, 'on the orphaned block the draw seats the same seven: no reseat (precondition)');
  assert.match(String(first.why), /no trigger/, `precondition: the trigger was drawn and set aside as no reseat (${JSON.stringify(first)})`);
  // a one-block reorg replaces block H; the chain grows
  chain.hashAt = (h) => (h === H ? canonical : toHex(taggedHash('TEST/wf20-2/other', Uint8Array.of(h & 255))));
  chain.tip = H + 1;
  // control: a seat that only saw the canonical chain reseats the table
  const other = createEarlyReseat({ db: openStore(':memory:'), me: pks[1], sign: (d) => schnorr.sign(d, secrets[1]), verify, fetcher: async () => new Response('', { status: 404 }),
    tipHeight: async () => chain.tip, blockHashAt: async (h) => (h <= chain.tip ? chain.hashAt(h) : null), censusEntriesAt: async () => census, log: () => {} });
  other.takeWords(words, ctx);
  const ctl = await other.evaluate(ctx, CONTRACT);
  assert.ok(ctl.reseated, `control: the canonical-chain seat reseats (${JSON.stringify(ctl)})`);
  const again = await er.evaluate(ctx, CONTRACT);
  assert.ok(again.reseated, `after the reorg of block ${H} the seat must draw again on the chain's block (every other seat reseats the table); it answered ${JSON.stringify(again)}`);
  assert.equal(again.reseated.blockHash, canonical);
});
