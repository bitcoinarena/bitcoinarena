// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A STRANGER'S 1-SAT LOCK UNDER THE PLAYER'S REFUND KEY HOLDS THE WINNER'S STAKE (wf1489 n90 fixbypass-entry-1; a way around #1238/#2029).
// #1238 dropped a seat's INVENTED lock (heldByGuardians: only locks the federation holds); #2029 lets one version of an outpoint fail while
// another stands. But redeemStake still throws when ANY other outpoint the seats name has no forfeit. Every field of such a lock is public
// (the handout's A0 via GET /handout, the player's refund key, the round's claim key): a stranger locks 1 sat with them and, past the close
// plus the unentered grace, hands it to ONE seat's POST /refused-lock - that seat keeps it (enteredWith is false: the player's entry names
// another outpoint) and lists it in GET /stake-lock under the player's refund key. Its forfeit takes the threshold, so it never comes.
// The safe behaviour: the player's own stake lock, whose forfeit every seat gives, is redeemed; the stranger's lock is left alone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redeemStake } from '../src/page-lock.js';
import { playerFor } from '../src/join.js';
import { refundKeyOf } from '../../arena-protocol/src/stake-lock.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { fromHex } from '../../arena-protocol/src/hash.js';
import { pageCurve } from '../src/page-curve.js';

const CLAIM = '0289369ed4db42ce14c953eb78dd1a9fa0c0e24e00763a65d9f8bebb6724e607d3';
// kanban #4322: the player's own refund key (since #4209 findLock keeps only locks under it; the stranger copies it, it is public)
const ROUND_ID = '422ecd2eedd4de65299010e17ae929aabbd59de032465932284aeff72e2c614a';
const ROUND = { federationId: new Uint8Array(32).fill(7), stakeMsat: 100000n, custody: 'FEDERATION' };
const SEED = new Uint8Array(32).fill(1);
const REFUND = toHex(refundKeyOf(playerFor({ ...ROUND, id: fromHex(ROUND_ID) }, { seed: SEED, curve: pageCurve }).pubkey));
const A0 = '02c00c84d8316cf3e9ab37c8d3a769148834957509e2439771385211a8d77b0c0d';
const REAL = { entryId: '60'.repeat(32), outpoint: `${'11'.repeat(32)}:0`,
  fields: { paymentImage: { kind: 'point', bytes: A0 }, amountMsat: '96000', claimPk: CLAIM, refundPk: REFUND, expiration: 155489 } };
// the stranger's: the same public A0, claim and refund keys, 1 sat, another outpoint - kept as refused at ONE seat only
const STRANGER = { entryId: '77'.repeat(32), outpoint: `${'22'.repeat(32)}:0`, refused: true,
  fields: { paymentImage: { kind: 'point', bytes: A0 }, amountMsat: '1000', claimPk: CLAIM, refundPk: REFUND, expiration: 160000 } };

test('one seat listing a stranger\'s real 1-sat lock under the player\'s refund key does not hold the player\'s own stake redeem', async () => {
  const roundId = fromHex(ROUND_ID);
  const fetcher = async (url) => {
    const seatA = url.startsWith('http://a.test');
    if (url.includes('/stake-lock')) return new Response(JSON.stringify(seatA ? [STRANGER, REAL] : [REAL]), { status: 200 });
    if (url.includes('/forfeit')) {
      if (url.includes(STRANGER.entryId)) return new Response('the forfeit gathered 1 of 2 commitments', { status: 409 });
      return new Response(JSON.stringify({ signature: 'ab'.repeat(64), claimPk: CLAIM }), { status: 200 });
    }
    return new Response('no', { status: 404 });
  };
  const redeemed = [];
  // the federation holds BOTH locks (both are real: the stranger paid 1 sat)
  const client = { async lockStatus() { return JSON.stringify({ block_count: 364, stored: { blocks_left: 100 } }); },
    async redeem(txid, idx, fieldsJson) {
      redeemed.push(`${txid.slice(0, 4)}:${idx}`);
      return JSON.stringify({ forfeit_verifies: true, accepted: true, amount_msat: Number(JSON.parse(fieldsJson).amountMsat) });
    } };
  const round = ROUND;
  let why = null;
  try { await redeemStake({ round, roundId, seed: SEED, curve: pageCurve, nodes: ['http://a.test', 'http://b.test'], fetcher, client }); }
  catch (e) { why = e.message; }
  console.log(`  FACTS: redeemed ${JSON.stringify(redeemed)}${why ? `; threw: ${why}` : ''}`);
  assert.deepEqual(redeemed, ['1111:0'], `the player's own 96 sat stake lock (forfeit given by every seat) was not redeemed: ${why}`);
});
