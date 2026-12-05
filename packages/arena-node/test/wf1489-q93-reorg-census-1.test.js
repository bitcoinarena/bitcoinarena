// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q93 reorg-census-1: A REORG THAT RE-MINES A BOUND PROPOSAL'S DEPOSIT A FEW BLOCKS LATER VOIDS EVERY IN-TIME SIGHTING TAKEN BEFORE IT.
// A seat that holds a bound proposal before its voting ended signs "held at <its tip>" (#2432/#2700 sighting). The proposal counts
// only once bonds holding a census majority signed such a sighting with publishedAt <= at < votingUntil (proposals.js vouch).
// After a reorg the deposit is usually re-mined in a later block (#1941 refind): add() takes the orphan again with the NEW
// publishedAt, carries the old sightings (`was.sightings`) and, because the record was seen before (`seenBefore`), never lets the
// seat sign again. Every sighting signed at a height below the new publication block is now "not in [publishedAt, votingUntil)" and
// is dropped; the seats that held the text in time cannot re-sign. The census majority is never reached, and the proposal is decided
// FAILED at activation-1 although every seat held it before voting began - the proposer loses the deposit, the ballot loses the vote.
// Worse, a seat whose record had already reached the majority keeps its `late.agreed` through the re-add (carried with was.late) and
// counts it, while a seat that had not yet pulled that sighting refuses it for good (at 200 < publishedAt 202): one chain, two outcomes.
// SAFE: a proposal every seat held in time (before the reorg) still reaches its census majority after its deposit is re-mined.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { createProposals, isLate } from '../src/proposals.js';
import { encodeConfigProposalBody, proposalBodyId, proposalId, CLASS, SCHEDULES, configHashOf } from '../../arena-protocol/src/ballot.js';
import { depositOutputsExpected, depositCommitmentScript, BALLOT_GENESIS } from '../../arena-protocol/src/ballot-chain.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const le = (n, bytes) => Uint8Array.from({ length: bytes }, (_, i) => Number((BigInt(n) >> BigInt(8 * i)) & 0xffn));
const tx = (outs) => Uint8Array.from([...le(2, 4), 1, ...new Uint8Array(32).fill(7), ...le(0, 4), 0, ...le(0xffffffff, 4),
  outs.length, ...outs.flatMap((o) => [...le(o.sats, 8), o.script.length, ...o.script]), ...le(0, 4)]);
const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const key = (b) => { const secret = new Uint8Array(32).fill(b); return { secret, pubkey: schnorr.getPublicKey(secret) }; };
const PROPOSER = key(0x61), H1 = key(0x62), H2 = key(0x63);
const pk = (i) => Uint8Array.from([0x02, ...schnorr.getPublicKey(new Uint8Array(32).fill(i))]);
const SET = [{ recipientPk: pk(2), shareBps: 6000, label: 'a' }, { recipientPk: pk(3), shareBps: 4000, label: 'b' }];
const NET = new Uint8Array(32).fill(0x4e);
const CENSUS = [{ pubkey: PROPOSER.pubkey, outpoint: 'aa:0', bondSats: 10000000n }, { pubkey: H1.pubkey, outpoint: 'bb:0', bondSats: 35000000n },
  { pubkey: H2.pubkey, outpoint: 'cc:0', bondSats: 30000000n }];
const OLD_HEIGHT = 200, NEW_HEIGHT = 202;                     // a two-block reorg puts the deposit (back from the mempool) two blocks later
const OLD_BLOCK = 'dd'.repeat(32), NEW_BLOCK = 'ee'.repeat(32);

function chain() {
  const want = depositOutputsExpected(1000, SET);
  const config = Uint8Array.of(9, 9, 9);
  const body0 = { networkId: NET, parent: BALLOT_GENESIS.configHash, configHash: configHashOf(config), config, class: CLASS.DESIGN, activationHeight: OLD_HEIGHT + 30, proposer: PROPOSER.pubkey };
  const raw = tx([...want.outputs.map((o) => ({ sats: o.sats, script: o.script })), { sats: 0, script: depositCommitmentScript(body0) }]);
  const p = { ...body0, depositTxid: Uint8Array.from(parseTransaction(raw).txid) };
  const signature = schnorr.sign(proposalBodyId(p), PROPOSER.secret);
  return { raw, txid: toHex(Uint8Array.from(p.depositTxid).reverse()), hex: toHex(Uint8Array.from([...encodeConfigProposalBody(p), ...signature])), id: toHex(proposalId({ ...p, signature })) };
}

function seat(c, signer, tipRef, where) {
  return createProposals({ bindHeightFor: () => 0,
    // the deposit is in the block this seat's chain holds now: the old block before the reorg, the new one after
    confirmedTx: async (t, b) => (t === c.txid && b === where.block ? { raw: c.raw, height: where.height } : null),
    recipientsFor: () => SET, lowestBondMinSatsFor: () => 100000n, verify, schedule: SCHEDULES.regtest,
    historyFor: () => [{ configHash: BALLOT_GENESIS.configHash, config: null, since: 0, by: null }], censusAt: async () => CENSUS,
    store: { read: () => [], write: () => {} }, tipHeight: async () => tipRef.tip,
    seenSigner: { pubkey: signer.pubkey, sign: (m) => schnorr.sign(m, signer.secret) } });
}

test('a bound proposal both honest seats held before its voting still counts after a reorg re-mines its deposit two blocks later', async () => {
  const c = chain();
  const tip = { tip: OLD_HEIGHT };
  const where = { block: OLD_BLOCK, height: OLD_HEIGHT };
  const A = seat(c, H1, tip, where), B = seat(c, H2, tip, where);
  // BOTH SEATS HOLD IT AT ONCE, at the block it confirmed in (review of 1 block: voting 201..206) - each signs "held at 200"
  assert.equal((await A.add({ proposal: c.hex, blockHash: OLD_BLOCK })).status, 201);
  assert.equal((await B.add({ proposal: c.hex, blockHash: OLD_BLOCK })).status, 201);
  // THE CHAIN REORGANISES before the peer pull: the deposit goes back to the mempool and is mined again at 202
  where.block = NEW_BLOCK; where.height = NEW_HEIGHT; tip.tip = NEW_HEIGHT + 1;
  assert.ok(A.orphan(c.id, { at: tip.tip }) && B.orphan(c.id, { at: tip.tip }), 'both seats orphan it (ballot-tally followReorgs)');
  // ballot-tally's #1941 refind hands the new block to add() at each seat
  const a2 = await A.add({ proposal: c.hex, blockHash: NEW_BLOCK }, { own: true });
  const b2 = await B.add({ proposal: c.hex, blockHash: NEW_BLOCK }, { own: true });
  assert.equal(a2.status, 201); assert.equal(b2.status, 201);
  // and the honest peer pull, both ways, a few times
  for (let i = 0; i < 2; i++) { await A.pull(B.list()); await B.pull(A.list()); }
  const ra = A.list().find((x) => x.id === c.id), rb = B.list().find((x) => x.id === c.id);
  console.log('  SEAT A:', JSON.stringify({ publishedAt: ra.publishedAt, votingFrom: ra.votingFrom, votingUntil: ra.votingUntil, sightings: (ra.sightings || []).map((s) => s.at), late: isLate(ra), agreed: !!(ra.late && ra.late.agreed) }));
  console.log('  SEAT B:', JSON.stringify({ publishedAt: rb.publishedAt, sightings: (rb.sightings || []).map((s) => s.at), late: isLate(rb), agreed: !!(rb.late && rb.late.agreed) }));
  // H1 + H2 hold 65 of the 65 non-proposer weight and both held the text before voting began: it must count, and alike at both seats
  assert.equal(isLate(ra), isLate(rb), 'two seats on one chain must agree whether the proposal counts');
  assert.equal(isLate(ra), false, 'seat A: the census majority that held it in time must still count it after the deposit was re-mined');
  assert.equal(isLate(rb), false, 'seat B: the census majority that held it in time must still count it after the deposit was re-mined');
});
