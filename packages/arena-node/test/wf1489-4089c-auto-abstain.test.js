// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4089 part 3, ruling #4402 3: THE NODE'S OWN ABSTAIN. From version 40 a bond has seen a bound proposal only by its keyed vote mined in the
// voting phase. A node that holds such a proposal and has not voted casts, by itself, an ABSTAIN keyed vote with seq 0 early in the phase, paid
// from its own wallet; the operator's own vote (seq 1 and up) replaces it; ARENA_AUTO_ABSTAIN=0 switches it off.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { createAutoAbstain, autoAbstainOn, AUTO_ABSTAIN_SEQ } from '../src/auto-abstain.js';
import { CHOICE, decodeVote, boundVotes, encodeVote, voteMessage } from '../../arena-protocol/src/ballot.js';
import { TWO_ZERO_VERSION } from '../../arena-protocol/src/constants.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const SK = b32(0x21), OTHER_SK = b32(0x22);
const PK = Uint8Array.from([2, ...schnorr.getPublicKey(SK)]);
const OTHER_PK = Uint8Array.from([2, ...schnorr.getPublicKey(OTHER_SK)]);
const ID = toHex(b32(0x7c));
const REC = { id: ID, networkId: toHex(b32(1)), publishedAt: 500, votingFrom: 510, votingUntil: 530, activationHeight: 540 };
const CENSUS = (versions = [TWO_ZERO_VERSION]) => [
  { pubkey: PK.subarray(1), outpoint: `${'aa'.repeat(32)}:0`, bondSats: 60000000n, protocolVersions: versions },
  { pubkey: OTHER_PK.subarray(1), outpoint: `${'bb'.repeat(32)}:0`, bondSats: 40000000n, protocolVersions: versions },
];
const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };

function node({ tip = 509, census = CENSUS(), voted = () => false, enabled = true, rec = REC } = {}) {
  const built = [], sent = [];
  let kept = null;
  const a = createAutoAbstain({ proposals: { list: () => [rec], keyed: () => true }, tipHeight: async () => tip, censusAt: async () => census,
    bondKey: PK, sign: (m) => schnorr.sign(m, SK), voted, enabled,
    wallet: { buildData: async (bytes) => { built.push(bytes); return { ok: true, hex: `00${toHex(bytes)}`, txid: 'cd'.repeat(32) }; }, send: async (hex) => { sent.push(hex); } },
    store: { read: () => kept, write: (v) => { kept = JSON.parse(JSON.stringify(v)); } } });
  return { a, built, sent, kept: () => kept, setTip: (t) => { tip = t; } };
}

test('#4089 part 3: a node that has not voted casts ABSTAIN seq 0 as the phase opens - a keyed vote every seat reads as this bond\'s sighting', async () => {
  const n = node();
  const out = await n.a.pass();
  assert.equal(out.length, 1, 'one vote cast');
  assert.equal(n.built.length, 1);
  const d = decodeVote(n.built[0]);
  assert.ok(d && d.keyed, 'an 80-byte keyed vote');
  assert.equal(d.choice, CHOICE.ABSTAIN);
  assert.equal(d.seq, AUTO_ABSTAIN_SEQ);
  assert.equal(n.sent.length, 1, 'sent from the node\'s wallet');
  // read as the tally reads it: the bond has seen the proposal (any choice counts)
  const seen = boundVotes({ proposalId: Uint8Array.from(Buffer.from(ID, 'hex')), census: CENSUS(), votes: [{ payload: n.built[0], height: 510, txid: 'cd'.repeat(32) }],
    from: REC.votingFrom, until: REC.votingUntil, verify, weightOf: (b) => BigInt(b.bondSats), keyed: true });
  assert.equal(seen.size, 1);
  assert.equal([...seen.values()][0].choice, CHOICE.ABSTAIN);
  // the operator's own vote, seq 1, replaces it (highest seq wins)
  const pid = Uint8Array.from(Buffer.from(ID, 'hex'));
  const yes = encodeVote({ proposalId: pid, choice: CHOICE.YES, signature: schnorr.sign(voteMessage(pid, CHOICE.YES, 1), SK), seq: 1, bondKey: PK });
  const both = boundVotes({ proposalId: pid, census: CENSUS(), votes: [{ payload: n.built[0], height: 510, txid: 'cd'.repeat(32) }, { payload: yes, height: 512, txid: 'ef'.repeat(32) }],
    from: REC.votingFrom, until: REC.votingUntil, verify, weightOf: (b) => BigInt(b.bondSats), keyed: true });
  assert.equal([...both.values()][0].choice, CHOICE.YES);
  // one vote per proposal, ever: the next pass sends the same bytes again, builds nothing new
  n.setTip(515);
  await n.a.pass();
  assert.equal(n.built.length, 1, 'never a second vote');
  assert.equal(n.sent.length, 2);
  assert.equal(n.sent[1], n.sent[0], 'the same bytes');
  // and a restart reads the record, builds nothing
  const again = createAutoAbstain({ proposals: { list: () => [REC], keyed: () => true }, tipHeight: async () => 516, censusAt: async () => CENSUS(), bondKey: PK,
    sign: (m) => schnorr.sign(m, SK), wallet: { buildData: async () => { throw new Error('built twice'); }, send: async () => {} }, store: { read: () => n.kept(), write: () => {} } });
  await again.pass();
});

test('#4089 part 3: nothing is cast when the operator voted, the switch is off, the phase is not open, below 40, or this node is not a bond of the census', async () => {
  for (const [why, n] of [
    ['the operator voted', node({ voted: (id) => id === ID })],
    ['ARENA_AUTO_ABSTAIN=0', node({ enabled: autoAbstainOn({ ARENA_AUTO_ABSTAIN: '0' }) })],
    ['before the phase', node({ tip: 508 })],
    ['after the phase', node({ tip: 529 })],
    ['version 40 not in force at its publication', node({ census: CENSUS([39]) })],
    ['not a bond of its census', node({ census: CENSUS().slice(1) })],
  ]) {
    await n.a.pass();
    assert.equal(n.built.length, 0, `${why}: nothing built`);
    assert.equal(n.sent.length, 0, `${why}: nothing sent`);
  }
  assert.equal(autoAbstainOn({}), true, 'on by default');
  assert.equal(autoAbstainOn({ ARENA_AUTO_ABSTAIN: 'off' }), false);
});
