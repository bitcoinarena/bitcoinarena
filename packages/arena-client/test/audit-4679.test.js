// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A WAY AROUND #4209 (and #1238) FOR ARENA LOCKS (kanban #4679, wf20 d1-page-settle-2): #4209 keeps only the locks a seat names under this player's refund
// key - but the refund key read is the one in the fields THE SEAT wrote. heldByGuardians then checks a stock lock's computed contract id
// against the id the guardians hold at its outpoint, and skips that check for an Arena lock (protocol 27+, every 2.0 round): it is kept when
// ANYTHING is stored there. So ONE seat names any other stored Arena lock's outpoint (another player's, from its own records) with fields
// rewritten to this winner's refund key - free, no lock of its own. lookOwed counts it as one of the winner's held locks, asks its forfeit,
// which can never verify (the stored id is another contract's), and reads the winner's whole stake 'waiting' until that foreign lock's
// expiry; then 'owed by refund' of a contract whose refund key is not the player's, refused by the guardians on every pass.
// The safe behaviour: a named Arena lock whose fields' contract id is not the one the guardians hold at its outpoint is not this player's
// lock; the winner's own stake reads owed by forfeit, its amount alone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lookOwed } from '../src/page-lock.js';
import { playerFor } from '../src/join.js';
import { refundKeyOf } from '../../arena-protocol/src/stake-lock.js';
import { arenaLockContractId, arenaLockFieldsFromJson } from '../../arena-protocol/src/arena-lock.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { pageCurve } from '../src/page-curve.js';

const ROUND_ID = '422ecd2eedd4de65299010e17ae929aabbd59de032465932284aeff72e2c614a';
const ROUND = { federationId: new Uint8Array(32).fill(7), stakeMsat: 100000n, custody: 'FEDERATION' };
const SEED = new Uint8Array(32).fill(1);
const REFUND = toHex(refundKeyOf(playerFor({ ...ROUND, id: fromHex(ROUND_ID) }, { seed: SEED, curve: pageCurve }).pubkey));
const A0 = '02c00c84d8316cf3e9ab37c8d3a769148834957509e2439771385211a8d77b0c0d';
const K = ['79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798', 'c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5'];
const arena = (amountMsat, expiration, refundPk) => ({ paymentImage: { kind: 'point', bytes: A0 }, amountMsat, expiration, fallbackAfter: expiration - 10,
  roundId: ROUND_ID, claimKeys: K, threshold: 2, refundPk });
const REAL = { entryId: '60'.repeat(32), outpoint: `${'11'.repeat(32)}:0`, fields: arena('96000', 155489, REFUND) };
// ANOTHER player's real Arena lock outpoint, named by ONE seat with its fields rewritten to this winner's refund key
const FOREIGN_TRUE = arena('5000000', 170000, '02' + '33'.repeat(32));
const FOREIGN = { entryId: '77'.repeat(32), outpoint: `${'22'.repeat(32)}:0`, fields: { ...FOREIGN_TRUE, refundPk: REFUND } };
const idOf = (j) => toHex(arenaLockContractId(arenaLockFieldsFromJson(j)));

test('one seat naming another player\'s stored Arena lock under the winner\'s refund key does not hold the winner\'s stake', async () => {
  const roundId = fromHex(ROUND_ID);
  const fetcher = async (url) => {
    const seatA = url.startsWith('http://a.test');
    if (url.includes('/lock-settlement')) return new Response(JSON.stringify({ state: 'ACCEPTED', txid: 'cd'.repeat(32), moved: { payouts: [] } }), { status: 200 });
    if (url.includes('/stake-lock')) return new Response(JSON.stringify(seatA ? [FOREIGN, REAL] : [REAL]), { status: 200 });
    if (url.includes('/forfeit')) {
      if (url.includes(FOREIGN.entryId)) return new Response(JSON.stringify({ signature: 'ef'.repeat(64), signers: [0, 1] }), { status: 200 });
      return new Response(JSON.stringify({ signature: 'ab'.repeat(64), signers: [0, 1] }), { status: 200 });
    }
    return new Response('no', { status: 404 });
  };
  // the federation holds both: the real lock under its own id, the foreign outpoint under the FOREIGN contract's true id
  const stored = { [`${'11'.repeat(32)}:0`]: { contract_id: idOf(REAL.fields), blocks_left: 100 }, [`${'22'.repeat(32)}:0`]: { contract_id: idOf(FOREIGN_TRUE), blocks_left: 20000 } };
  const client = { async arenaLockStatus(txid, i) { return JSON.stringify({ block_count: 150000, stored: stored[`${txid}:${i}`] || null }); },
    async lockStatus() { return JSON.stringify({ block_count: 364, stored: null }); } };
  // the seats' MuSig forfeit is taken as verifying (its signature is not what this test is about); the stored-id check stands
  const curve = { ...pageCurve, verify: () => true };
  const look = await lookOwed({ round: ROUND, roundId, seed: SEED, curve, nodes: ['http://a.test', 'http://b.test'], fetcher, client });
  console.log(`  FACTS: stake ${JSON.stringify({ ...look.stake, msat: String(look.stake.msat) })}; stakeMsat ${look.stakeMsat}`);
  assert.equal(look.stake.state, 'owed', `the winner's own stake (forfeit verifying) reads '${look.stake.state}' because one seat named a foreign Arena lock`);
  assert.equal(look.stakeMsat, 96000n);
  // the foreign outpoint is not this winner's lock at all: not listed as waiting either (kanban #4679)
  assert.equal(look.stake.waiting, undefined, 'the foreign Arena lock is still listed among the winner\'s waiting locks');
  assert.equal(look.stake.msat, 96000n);
});

test('a loser\'s expired own lock comes back by refund, not held waiting by a foreign Arena lock one seat names (kanban #4679)', async () => {
  const roundId = fromHex(ROUND_ID);
  const fetcher = async (url) => {
    const seatA = url.startsWith('http://a.test');
    if (url.includes('/lock-settlement')) return new Response(JSON.stringify({ state: 'ACCEPTED', txid: 'cd'.repeat(32), moved: { payouts: [] } }), { status: 200 });
    if (url.includes('/stake-lock')) return new Response(JSON.stringify(seatA ? [FOREIGN, REAL] : [REAL]), { status: 200 });
    if (url.includes('/forfeit')) return new Response('no forfeit: that run is VOID with score 0', { status: 409 });
    return new Response('no', { status: 404 });
  };
  // the player's own lock is past its expiry; the foreign one is far from it
  const stored = { [`${'11'.repeat(32)}:0`]: { contract_id: idOf(REAL.fields), blocks_left: 0 }, [`${'22'.repeat(32)}:0`]: { contract_id: idOf(FOREIGN_TRUE), blocks_left: 20000 } };
  const client = { async arenaLockStatus(txid, i) { return JSON.stringify({ block_count: 160000, stored: stored[`${txid}:${i}`] || null }); },
    async lockStatus() { return JSON.stringify({ block_count: 364, stored: null }); } };
  const look = await lookOwed({ round: ROUND, roundId, seed: SEED, curve: pageCurve, nodes: ['http://a.test', 'http://b.test'], fetcher, client });
  console.log(`  FACTS: stake ${look.stake.state} ${look.stake.how || ''} ${String(look.stake.msat)}`);
  assert.equal(look.stake.state, 'owed', `the player's expired own lock reads '${look.stake.state}' because one seat named a foreign Arena lock`);
  assert.equal(look.stake.how, 'refund');
  assert.equal(look.stake.msat, 96000n);
  assert.deepEqual(look.stake.locks.map((l) => `${toHex(l.outpoint.txid)}:${l.outpoint.outIdx}`), [`${'11'.repeat(32)}:0`]);
});
