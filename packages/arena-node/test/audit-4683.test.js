// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4683 (wf20 d1-pat-donate-1): ONE SEAT'S ORDERED, GAPPED GET /donation-ballots LIST FREEZES A DIFFERENT validFrom AT THE SEAT THAT PULLS IT.
// The #2797 fix keeps the outcome a tally first decided (state AND validFrom) and reads the proposal from those rows for good. A pulling
// seat adds a peer's approvals in the peer's own order, so a hostile peer that lists a late accept and leaves out the early one makes the
// pulling seat decide 'approved' at the late height first; the early approval, pulled from an honest seat a moment later, is then
// "a row that would change the outcome" and is never read. Safe behaviour: two seats holding the same signed rows answer the same
// approved set with the same validFrom, whatever order or peer the rows came from.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { createDonationBallots } from '../src/donation-ballots.js';
import { encodeDonationProposal, donationProposalId, encodeDonationApproval, donationApprovalDigest } from '../../arena-protocol/src/donation-vote.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const sk = (n) => { const b = new Uint8Array(32); b[31] = n; b[0] = 2; return b; };
const pk = (n) => secp256k1.getPublicKey(sk(n), true);
const NET = new Uint8Array(32).fill(5);
// three developers: A 40 %, B 20 %, C 40 %
const ROOT = { networkId: NET, serial: 3n, validFrom: 50, recipients: [{ recipientPk: pk(1), shareBps: 4000, label: 'dev a' }, { recipientPk: pk(2), shareBps: 2000, label: 'dev b' }, { recipientPk: pk(3), shareBps: 4000, label: 'dev c' }], signature: new Uint8Array(64) };
const verifySecp256k1 = (s, d, k) => { try { return secp256k1.verify(s, d, k); } catch { return false; } };
// a proposal that cuts nobody's share (adds dev d out of the others' growth is not needed: same shares, one more key would cut; keep it equal)
const p = { networkId: NET, serial: 4n, parentSetId: donationSetId(ROOT.recipients), proposer: pk(1),
  recipients: [{ recipientPk: pk(1), shareBps: 4000, label: 'dev a' }, { recipientPk: pk(2), shareBps: 2000, label: 'dev b' }, { recipientPk: pk(3), shareBps: 4000, label: 'dev c 2' }] };
const pHex = toHex(encodeDonationProposal(p)) + toHex(secp256k1.sign(donationProposalId(p), sk(1)));
const appr = (by, h) => { const a = { proposalId: donationProposalId(p), atHeight: h, accept: true, signer: pk(by) };
  return toHex(encodeDonationApproval(a)) + toHex(secp256k1.sign(donationApprovalDigest(a), sk(by))); };

test('a hostile peer\'s ordered list (late accept first, early accept left out) freezes a later validFrom at the pulling seat for good', async () => {
  const A100 = appr(1, 100), B101 = appr(2, 101), C140 = appr(3, 140);
  // THE HONEST SEAT: the votes as they were signed - A at 100, B at 101 (approved, in force from 102), then C's late accept at 140
  const hdb = new DatabaseSync(':memory:');
  const honest = createDonationBallots({ db: hdb, knownSets: () => [ROOT], verifySecp256k1 });
  assert.equal((await honest.add('proposal', pHex)).ok, true);
  await honest.add('approval', A100); await honest.add('approval', B101); await honest.add('approval', C140);
  assert.equal(honest.approved().length, 1);
  assert.equal(honest.approved()[0].validFrom, 102, 'the honest seat: approved by A@100 + B@101, in force from 102');
  const honestList = honest.list();

  // THE PULLING SEAT (new, or back after the vote): first the hostile peer's list - the same signed objects, C's accept first, A's left out
  const pdb = new DatabaseSync(':memory:');
  const pulled = createDonationBallots({ db: pdb, knownSets: () => [ROOT], verifySecp256k1 });
  const hostile = honestList.map((x) => ({ ...x, approvals: [C140, B101] }));
  await pulled.pull(hostile);
  // then every honest seat's full list
  await pulled.pull(honestList);
  await pulled.retally();

  // both seats now hold exactly the same signed rows
  const rowsOf = (db) => db.prepare('SELECT kind, hex FROM donation_ballots ORDER BY hex').all().map((r) => `${r.kind}:${r.hex}`);
  assert.deepEqual(rowsOf(pdb), rowsOf(hdb), 'the two seats store the same proposal and approvals');
  assert.equal(pulled.approved().length, 1);
  // SAFE: the same rows give the same set in force from the same height
  assert.equal(pulled.approved()[0].validFrom, honest.approved()[0].validFrom,
    `same signed rows, different validFrom: honest ${honest.approved()[0].validFrom}, pulling seat ${pulled.approved()[0].validFrom}`);
});
