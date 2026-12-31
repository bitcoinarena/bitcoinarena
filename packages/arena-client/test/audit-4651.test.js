// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4651 - GAP IN THE #4322 FIX (wf20 d1-page-settle-1): #4322 made redeemStake redeem every outpoint that has a forfeit and leave a stranger's
// 1-sat lock (listed by ONE seat under the player's public refund key) 'waiting'. But redeemStake is only reached when lookOwed says the stake
// is owed by forfeit - and lookOwed still asks "A FORFEIT FOR EVERY LOCK HELD": the stranger's lock, which never gets a forfeit, makes the
// whole stake 'waiting' until the stranger's chosen expiry. stakeMsat stays 0, collectOwed never calls returnStake, and the winner's own
// stake - whose forfeit every seat gives - stays in its lock.
// The safe behaviour: the look reads the player's own stake as owed by forfeit (stakeMsat > 0), as redeemStake would redeem it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lookOwed, collectOwed, collectState } from '../src/page-lock.js';
import { playerFor } from '../src/join.js';
import { refundKeyOf } from '../../arena-protocol/src/stake-lock.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { pageCurve } from '../src/page-curve.js';

const CLAIM = '0289369ed4db42ce14c953eb78dd1a9fa0c0e24e00763a65d9f8bebb6724e607d3';
const ROUND_ID = '422ecd2eedd4de65299010e17ae929aabbd59de032465932284aeff72e2c614a';
const ROUND = { federationId: new Uint8Array(32).fill(7), stakeMsat: 100000n, custody: 'FEDERATION' };
const SEED = new Uint8Array(32).fill(1);
const REFUND = toHex(refundKeyOf(playerFor({ ...ROUND, id: fromHex(ROUND_ID) }, { seed: SEED, curve: pageCurve }).pubkey));
const A0 = '02c00c84d8316cf3e9ab37c8d3a769148834957509e2439771385211a8d77b0c0d';
const REAL = { entryId: '60'.repeat(32), outpoint: `${'11'.repeat(32)}:0`,
  fields: { paymentImage: { kind: 'point', bytes: A0 }, amountMsat: '96000', claimPk: CLAIM, refundPk: REFUND, expiration: 155489 } };
// the stranger's (or the hostile seat's own) 1-sat lock under the same public keys, far expiry, listed by ONE seat only
const STRANGER = { entryId: '77'.repeat(32), outpoint: `${'22'.repeat(32)}:0`, refused: true,
  fields: { paymentImage: { kind: 'point', bytes: A0 }, amountMsat: '1000', claimPk: CLAIM, refundPk: REFUND, expiration: 900000 } };

test('one seat listing a 1-sat lock under the winner\'s refund key does not keep the look from owing the winner\'s own stake by forfeit', async () => {
  const roundId = fromHex(ROUND_ID);
  const fetcher = async (url) => {
    const seatA = url.startsWith('http://a.test');
    if (url.includes('/lock-settlement')) return new Response(JSON.stringify({ state: 'ACCEPTED', txid: 'cd'.repeat(32), moved: { payouts: [] } }), { status: 200 });
    if (url.includes('/stake-lock')) return new Response(JSON.stringify(seatA ? [STRANGER, REAL] : [REAL]), { status: 200 });
    if (url.includes('/forfeit')) {
      if (url.includes(STRANGER.entryId)) return new Response('the forfeit gathered 1 of 2 commitments', { status: 409 });
      return new Response(JSON.stringify({ signature: 'ab'.repeat(64), claimPk: CLAIM }), { status: 200 });
    }
    return new Response('no', { status: 404 });
  };
  const redeemed = [];
  // the federation holds BOTH locks (both are real), neither past its expiry
  const client = { async lockStatus() { return JSON.stringify({ block_count: 364, stored: { blocks_left: 100 } }); },
    async redeem(txid, idx, fieldsJson) {
      redeemed.push(`${txid.slice(0, 4)}:${idx}`);
      return JSON.stringify({ forfeit_verifies: true, accepted: true, amount_msat: Number(JSON.parse(fieldsJson).amountMsat) });
    } };
  const ask = { round: ROUND, roundId, seed: SEED, curve: pageCurve, nodes: ['http://a.test', 'http://b.test'], fetcher };
  const look = await lookOwed({ ...ask, client });
  const got = await collectOwed({ look, client, ...ask });
  console.log(`  FACTS: stake ${JSON.stringify({ ...look.stake, msat: String(look.stake.msat) })}; stakeMsat ${look.stakeMsat}; redeemed ${JSON.stringify(redeemed)}; collect stake ${got.stake ? 'asked' : 'never asked'}`);
  assert.ok(look.stakeMsat > 0n, `the winner's own 96 sat stake (forfeit given by every seat) reads '${look.stake.state}' - the collect never redeems it until the 1-sat lock's expiry`);
  assert.deepEqual(redeemed, ['1111:0']);
  // the 1-sat lock is not counted in the stake owed by forfeit, and while it is still stored under this seed's refund key the record stays open
  assert.equal(look.stakeMsat, 96000n);
  assert.equal(got.stake.final, false);
  assert.equal(collectState({ ...look, inTabMsat: 0n }, { got }).state, 'open');
});
