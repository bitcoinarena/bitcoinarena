// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4714 (audit wf20 d1-collusion-halt 1): the arbiter's halt bound for the spent set (kanban #1262) is the session of the haltProof the MOST seats list,
// counted only over seats that list one. A federation halted by a signed HALTED record (or a theft mark) has no halt proof: every honest seat
// lists haltProof: null. One hostile seat listing { haltProof: { session: 0 } } is then the plurality, the bound becomes 1, every honest
// guardian copy (session 41) is refused as "above the halt's bound", spentNonces is null - and the claims door accepts and pays notes the
// consensus already redeemed (a colluding player's spent notes are paid from the escrow, honest holders run short).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { spentSetFromSeats, liquidationFromSeats } from '../src/arbiter.js';
import { signSpentSet, encodeSpentSet } from '../../arena-protocol/src/spent-set.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const FED = new Uint8Array(32).fill(0x37);
const guardians = Array.from({ length: 7 }, (_, i) => { const secret = new Uint8Array(32).fill(i + 1); return { secret, nodePubkey: schnorr.getPublicKey(secret) }; });
const RECORD = { federationId: FED, height: 1000, guardians: guardians.map(({ nodePubkey }) => ({ nodePubkey })) };
const readRecord = () => RECORD;
const nonce = (i) => Uint8Array.from([2, ...new Uint8Array(32).fill(i)]);
const said = (g, session, ids) => { const c = signSpentSet({ federationId: FED, session, nonces: ids.map(nonce), signer: g.nodePubkey }, (m) => schnorr.sign(m, g.secret));
  return { spentSet: toHex(encodeSpentSet(c)), signature: toHex(c.signature) }; };
const honestCopies = [0, 1, 2, 3].map((i) => said(guardians[i], 41, [1, 2, 3]));
const honest = () => ({ federation: toHex(FED), record: 'good', haltRecord: 'aa', haltProof: null, spentSet: { copies: honestCopies } });
const hostile = () => ({ federation: toHex(FED), record: 'good', haltRecord: 'aa', haltProof: { session: 0 }, spentSet: null });

test('one seat\'s made-up haltProof.session does not set the spent set\'s bound of a record-halted federation (spentSetFromSeats)', () => {
  const clean = spentSetFromSeats([honest(), honest(), honest(), honest(), honest(), honest()], { verify, readRecord });
  const got = spentSetFromSeats([honest(), honest(), honest(), honest(), honest(), honest(), hostile()], { verify, readRecord });
  console.log('  MEASURED:', JSON.stringify({ clean: [clean.session, clean.spentNonces && clean.spentNonces.length], withOneHostileSeat: [got.session ?? null, got.spentNonces, got.why] }));
  assert.equal(clean.session, 41);
  assert.ok(Array.isArray(got.spentNonces), `six honest seats list four guardians' copies at 41, yet: ${got.why}`);
  assert.ok(got.spentNonces.includes(toHex(nonce(3))), 'a note the consensus redeemed must stay unclaimable');
});

test('the liquidation the arbiter settles keeps the spent set when one seat of seven lists a made-up halt proof', async () => {
  const clocks = { abandonBlocks: 144, liquidationClaimBlocks: 13140 };
  const verifyHalt = async () => ({ ok: true, record: RECORD, signers: 5 });
  const liq = await liquidationFromSeats(toHex(FED), [honest(), honest(), honest(), honest(), honest(), honest(), hostile()], { seatCount: 7, clocks, verifyHalt, verify });
  console.log('  MEASURED liquidation:', JSON.stringify({ ok: liq.ok, why: liq.why, haltBy: liq.haltBy, spentNonces: liq.spentNonces, spentSetWhy: liq.spentSetWhy }));
  assert.equal(liq.ok, true, liq.why);
  assert.ok(Array.isArray(liq.spentNonces), `the claims door would take already-redeemed notes: ${liq.spentSetWhy}`);
});
