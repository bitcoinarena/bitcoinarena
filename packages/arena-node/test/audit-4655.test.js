// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4655, wf1489 run #4535 (reorg/gossip): a founding is drawn from the beacon block trigger_height + 1 the moment it is the tip (0 confirmations).
// A one-block reorg of that block gives the seats that draw after it another seed. A seat that drew before keeps its founding for good
// (current is keyed by kind:federation:height only, the beacon hash is never read again), so the seats split into two founding ids:
// each discards the other's codes (s.id !== current.founding.id) and the founding goes VOID at the window end.
// Safe behaviour: after the reorg every seat follows the chain's beacon - one founding id on all seats.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { taggedHash, toHex } from '../../arena-protocol/src/hash.js';
import { createFoundingSeat } from '../src/founding-seat.js';
import { setTagNetwork } from '../../arena-protocol/src/tag-switch.js';
setTagNetwork('testnet4');   // the tags its fixtures check are testnet4's: this process names its network (tag-switch.js, kanban #5012)

const key = (s) => { const secret = taggedHash('TEST/fseat', new TextEncoder().encode(s)); return { secret, pub: schnorr.getPublicKey(secret) }; };
const verify = (sig, m, k) => { try { return schnorr.verify(sig, m, k); } catch { return false; } };
const keys = Array.from({ length: 6 }, (_, i) => key(`n${i}`));
const entries = keys.map((k, i) => ({ pubkey: k.pub, txid: taggedHash('TEST/tx', Uint8Array.of(i)), vout: 0, bondSats: 1000000n,
  operator: `op${i}`, advert: { operatorId: `op${i}`, guardianCapable: true, guardianEndpoint: `wss://g${i}` } }));
const clocks = { abandonBlocks: 10, foundingWindow: 10 };

test('a reorg of the beacon block after a seat drew: every seat ends on the founding of the chain it now holds', async () => {
  const w = { tip: 201, branch: 'A' };
  const recs = [{ federation: 'aa'.repeat(32), status: 'DRAINING', height: 200 }];
  const seats = [];
  for (let i = 0; i < 2; i++) {
    const setup = { localParams: async () => `code-${i}`, addPeer: async () => {}, startDkg: async () => {}, invite: async () => null };
    seats.push(createFoundingSeat({ records: () => recs, entriesAt: async (h) => (h === 200 ? entries : null),
      // block 201 is the tip: its hash depends on which branch the chain holds now
      beaconAt: async (h) => (h > w.tip ? null : h === 201 ? taggedHash('TEST/block', new TextEncoder().encode(`201-${w.branch}`)) : taggedHash('TEST/block', Uint8Array.of(h & 255))),
      tip: async () => w.tip, guardianInSetup: async () => true, setup, nominal: 4, bondMinGuardian: 500000n, clocks, ownKey: keys[i].pub,
      sign: (h) => schnorr.sign(h, keys[i].secret), verify }));
  }
  const early = await seats[0].tick();                       // seat 0 draws on block 201 of branch A
  assert.equal(early.ok, true, early.why);
  const idA = seats[0].state().id;
  w.branch = 'B'; w.tip = 202;                                // block 201 taken back, 201' and 202 mined
  await seats[1].tick();                                      // seat 1 draws first now: branch B's beacon
  const idB = seats[1].state().id;
  assert.notEqual(idA, idB, 'another beacon, another founding id');
  await seats[0].tick();                                      // seat 0 ticks on the new chain
  assert.equal(seats[0].state().id, idB, `seat 0 still holds the founding of the block taken back (${idA.slice(0, 16)}) while seat 1 holds ${idB.slice(0, 16)}: the seats split and the founding goes void`);
});
