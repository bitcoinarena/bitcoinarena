// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// wf20 f0-pat-donate-1: the #1337 cut rule ("a recipient's share is cut only with its own signature or the cold admin key") compares only
// the proposed INITIAL shareBps with the parent's. A vesting entry moves a share over time (vestedShares): the majority holder keeps dev b at
// 3333 bps as published but gives it vesting { targetBps: 0, days: 1 } - one day later dev b is paid 0. Safe: such a proposal waits for b.
import test from 'node:test';
import assert from 'node:assert/strict';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { donationProposalId, donationApprovalDigest, tallyDonationProposal } from '../src/donation-vote.js';
import { toHex } from '../src/hash.js';
import { donationSetId, vestedShares, VESTING_DAY_BLOCKS } from '../src/donation.js';

const sk = (n) => { const b = new Uint8Array(32); b[31] = n; b[0] = 1; return b; };
const pk = (n) => secp256k1.getPublicKey(sk(n), true);
const sign = (digest, n) => secp256k1.sign(digest, sk(n));
const verifySecp256k1 = (sig, digest, key) => secp256k1.verify(sig, digest, key);
const NET = new Uint8Array(32).fill(7);
const PARENT = [{ recipientPk: pk(1), shareBps: 6667, label: 'dev a' }, { recipientPk: pk(2), shareBps: 3333, label: 'dev b' }];
const propose = (recipients, by = 1) => {
  const p = { networkId: NET, serial: 4n, parentSetId: donationSetId(PARENT), proposer: pk(by), recipients };
  return { ...p, signature: sign(donationProposalId(p), by) };
};
const approval = (p, by, atHeight, accept = true) => {
  const a = { proposalId: donationProposalId(p), atHeight, accept, signer: pk(by) };
  return { ...a, signature: sign(donationApprovalDigest(a), by) };
};

test('audit-4836: a vesting entry that shrinks dev b to 0 is a cut and needs dev b (or the cold key), as a plain cut does', async () => {
  // dev b's share as published stays 3333; its vesting takes it to 0 after one day
  const shrinkB = propose([{ recipientPk: pk(1), shareBps: 6667, label: 'dev a' },
    { recipientPk: pk(2), shareBps: 3333, label: 'dev b', vesting: { targetBps: 0, startHeight: 1000, days: 1 } }]);
  const paid = vestedShares(shrinkB.recipients, 1000 + VESTING_DAY_BLOCKS).map((r) => r.shareBps);
  // dev a's own new key vests from 0 to 9000: dev b, never touched as published, is scaled into the 10 % rest
  const dilute = propose([{ recipientPk: pk(1), shareBps: 6667, label: 'dev a' }, { recipientPk: pk(2), shareBps: 3333, label: 'dev b' },
    { recipientPk: pk(3), shareBps: 0, label: 'dev a 2', vesting: { targetBps: 9000, startHeight: 1000, days: 1 } }]);
  const paid2 = vestedShares(dilute.recipients, 1000 + VESTING_DAY_BLOCKS).map((r) => r.shareBps);
  const t1 = await tallyDonationProposal({ proposal: shrinkB, approvals: [approval(shrinkB, 1, 100)], parent: PARENT, verifySecp256k1 });
  const t2 = await tallyDonationProposal({ proposal: dilute, approvals: [approval(dilute, 1, 100)], parent: PARENT, verifySecp256k1 });
  console.log('  MEASURED', JSON.stringify({ shrinkB: { state: t1.state, paidAfterADay: paid }, dilute: { state: t2.state, paidAfterADay: paid2 } }));
  assert.equal(paid[1], 0, 'dev b is paid nothing one day in');
  assert.ok(paid2[1] < 3333, 'dev b is paid less than its parent share one day in');
  assert.notEqual(t1.state, 'approved', 'dev a alone (66.67 %) cut dev b 3333 -> 0 through vesting, without dev b or the cold key');
  assert.notEqual(t2.state, 'approved', 'dev a alone diluted dev b 3333 -> ' + paid2[1] + ' through a vesting newcomer');
});

test('audit-4836: with dev b\'s own accept the vesting cut is approved; a parent\'s vesting set restated as it is needs no one else', async () => {
  const shrinkB = propose([{ recipientPk: pk(1), shareBps: 6667, label: 'dev a' },
    { recipientPk: pk(2), shareBps: 3333, label: 'dev b', vesting: { targetBps: 0, startHeight: 1000, days: 1 } }]);
  const t = await tallyDonationProposal({ proposal: shrinkB, approvals: [approval(shrinkB, 1, 100), approval(shrinkB, 2, 101)], parent: PARENT, verifySecp256k1 });
  assert.equal(t.state, 'approved');
  // a plain raise of dev b's share still needs only the majority
  const up = propose([{ recipientPk: pk(1), shareBps: 6000, label: 'dev a' }, { recipientPk: pk(2), shareBps: 4000, label: 'dev b' }]);
  assert.equal((await tallyDonationProposal({ proposal: up, approvals: [approval(up, 1, 100)], parent: PARENT, verifySecp256k1 })).state, 'approved');
  // a parent that already vests: restating it with a new label for dev a cuts no one; dropping the newcomer's growing entry cuts it
  const VP = [...PARENT, { recipientPk: pk(3), shareBps: 0, label: 'dev c', vesting: { targetBps: 1000, startHeight: 1000, days: 365 } }];
  const vp = (recipients) => { const x = { networkId: NET, serial: 5n, parentSetId: donationSetId(VP), proposer: pk(1), recipients }; return { ...x, signature: sign(donationProposalId(x), 1) }; };
  const same = vp([{ ...VP[0], label: 'dev a!' }, VP[1], VP[2]]);
  assert.equal((await tallyDonationProposal({ proposal: same, approvals: [approval(same, 1, 100)], parent: VP, verifySecp256k1 })).state, 'approved');
  const drop = vp([VP[0], VP[1]]);
  const td = await tallyDonationProposal({ proposal: drop, approvals: [approval(drop, 1, 100)], parent: VP, verifySecp256k1 });
  assert.equal(td.state, 'open');
  assert.deepEqual(td.cutWaiting, [toHex(pk(3))]);
});
