// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5414 #7978: A CALLED-OFF ROUND GIVES THE FEE BACK IN A BROWSER THAT NEVER SAW THE ROUND.
// The seats' GET /stake-lock names the stake lock only. The fee lock was known from the tab's saved lock alone, so a new browser (the same
// phrase, empty storage) got 90,000 of 100,000 msat. The seats name it as well: GET /entry?id= carries feeLockOutpoint, GET /order-locks?entry=
// carries the fee lock's fields.
import './held-games-3967.js';   // kanban #3967: the page has read its games (signed manifests, census listing)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import * as PL from '../src/page-lock.js';
import { playerFor, stakeFor } from '../src/join.js';
import { pageCurve } from '../src/page-curve.js';
import { TRUCK_V3_CONFIG_HASH } from '../../nextblock/plugin/nextblock.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { MIN_ENTRY_WINDOW_MS } from '../../arena-protocol/src/constants.js';
import { roundId, entryId, encodeEntryContract } from '../../arena-protocol/src/contracts.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { refundKeyOf, lockFieldsToJson } from '../../arena-protocol/src/stake-lock.js';
import { CORE_HASH } from '../../arena-node/tools/core-hash.mjs';
import { NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const INVITE = 'fed11qgqpw9thwvaz7te3xgmjuvpwxqhrzw' + 'q'.repeat(20);
const now = BigInt(Date.now());
const round = {
  networkId: NETWORK_ID_REGTEST, configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 1, gameVerifySlots: 2, settlementSlots: 2,
  gameId: NEXTBLOCK_GAME_ID, simCoreHash: CORE_HASH, startTimeMs: now + MIN_ENTRY_WINDOW_MS, entryCloseMs: now + MIN_ENTRY_WINDOW_MS + 600000n,
  objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID,
  stakeExpiryBlocks: 144, publicationRelays: ['http://127.0.0.1:9'], donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000,
  censusRoot: b32(2), committeeTimeMs: now - 1000n, randomnessRule: 'bitcoin-block-hash', stakeMsat: 1000000n,
  bondMinSats: 50000n, blockTicks: BLOCK_TICKS, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
  timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [b32(0x31), b32(0x32)],
};
const rid = roundId(round);
const seed = b32(0x51);
const CLAIM_SECRET = b32(0x77);
const CLAIM = Uint8Array.from([0x02, ...schnorr.getPublicKey(CLAIM_SECRET)]);
const STAKE_ID = 'c1'.repeat(32), FEE_ID = 'c2'.repeat(32), OTHER_ID = 'c3'.repeat(32);   // the contract ids the guardians hold
const TX = b32(0xd1), OTHER_TX = b32(0xd3);   // the player's one lock transaction: stake at :0, fee at :1
const STAKE_MSAT = 90000n, FEE_MSAT = 10000n;

function tab() {
  const m = new Map();
  return { get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null, getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); }, m };
}

/** One called-off round: the player's locks, the seats' answers and the federation. `kept`: the browser has the saved lock. */
async function world({ kept = false, expired = false, forfeits = true, feeLock = true, feeSpent = false, stakeHeld = true } = {}) {
  const player = playerFor({ ...round, id: rid }, { seed, curve: pageCurve });
  const refund = refundKeyOf(player.pubkey);
  const stake = await stakeFor({ ...round, id: rid }, { signerNodes: [0x21, 0x22].map((n) => pageCurve.pointX(b32(n))), curve: pageCurve,
    random: (n) => new Uint8Array(n).fill(9), playerPubkey: player.pubkey, needed: 2 });
  const fields = { paymentImage: { kind: 'point', bytes: stake.stakePoint }, amountMsat: STAKE_MSAT, claimPk: CLAIM, refundPk: refund, expiration: 464 };
  const feeFields = { paymentImage: { kind: 'hash', bytes: b32(0x66) }, amountMsat: FEE_MSAT, claimPk: CLAIM, refundPk: refund, expiration: 464 };
  const entry = { roundId: rid, playerPubkey: player.pubkey, sessionPubkey: b32(0x41), stakeCommitment: b32(0x42), stakeMsat: STAKE_MSAT,
    feeMsat: FEE_MSAT, donationMsat: 0n, joinTick: 0, worldSecret: b32(0x43), vssSharesRef: b32(0x44), stakePoint: stake.stakePoint,
    feePreimage: b32(feeLock ? 0x67 : 0), stakeLockOutpoint: { txid: TX, outIdx: 0n },
    feeLockOutpoint: feeLock ? { txid: TX, outIdx: 1n } : { txid: new Uint8Array(32), outIdx: 0n }, claimKeyAttestationRef: b32(0x45) };
  const id = toHex(entryId(entry));
  const storage = tab();
  if (kept) PL.saveLock(storage, { roundId: rid, playerPubkey: player.pubkey, stake, lock: { outpoint: { txid: TX, outIdx: 0n }, fields,
    ...(feeLock ? { feeLock: { preimage: b32(0x67), outpoint: { txid: TX, outIdx: 1n }, fields: feeFields } } : {}) } });

  const w = { asks: [], entryBytes: encodeEntryContract(entry), id, feeFields, fields, refund, down: false, forfeits };
  const ok = (j) => new Response(JSON.stringify(j), { status: 200 });
  const signed = (cid) => ok({ signature: toHex(schnorr.sign(fromHex(cid), CLAIM_SECRET)), contractId: cid, claimPk: toHex(CLAIM) });
  w.fetcher = async (url) => {
    w.asks.push(url);
    if (url.includes('/lock-settlement')) return ok({ state: 'NONE' });
    if (url.includes('/stake-lock')) return ok(url.includes(`refund=${toHex(refund)}`) && stakeHeld
      ? [{ entryId: id, outpoint: `${toHex(TX)}:0`, fields: lockFieldsToJson(fields) }] : []);
    if (url.includes('/order-locks')) {
      if (w.down) return new Response('busy', { status: 503 });
      return ok({ entry: id, stake: lockFieldsToJson(fields), fee: lockFieldsToJson(feeLock ? feeFields : fields) });
    }
    if (url.includes('/entry?')) {
      if (w.down) return new Response('busy', { status: 503 });
      return url.includes(id) ? new Response(w.entryBytes, { status: 200 }) : new Response('no', { status: 404 });
    }
    if (url.includes('/forfeit')) {
      if (!w.forfeits) return new Response('the round still takes entries', { status: 409 });
      return signed(url.includes('lock=fee') ? FEE_ID : STAKE_ID);
    }
    return new Response('no', { status: 404 });
  };
  const spent = new Set(feeSpent ? [`${toHex(TX)}:1`] : []);
  const left = expired ? 0 : 100;
  const held = { [`${toHex(TX)}:0`]: STAKE_ID, ...(feeLock ? { [`${toHex(TX)}:1`]: FEE_ID } : {}), [`${toHex(OTHER_TX)}:1`]: OTHER_ID };
  w.got = 0n;
  const take = (txid, outIdx, f) => { spent.add(`${txid}:${outIdx}`); const msat = BigInt(JSON.parse(f).amountMsat); w.got += msat;
    return JSON.stringify({ accepted: true, amount_msat: Number(msat) }); };
  w.client = {
    async lockStatus(txid, outIdx) {
      const at = `${txid}:${outIdx}`;
      if (!held[at] || spent.has(at)) return JSON.stringify({ block_count: 464, stored: null });
      return JSON.stringify({ block_count: 464 - left, stored: { contract_id: held[at], blocks_left: left } });
    },
    async redeem(txid, outIdx, f) { return take(txid, outIdx, f); },
    async refund(txid, outIdx, f) { return take(txid, outIdx, f); },
    async withdrawableMsat() { return '0'; }, async balanceMsat() { return '0'; },
  };
  // the lock client's own contract id of a stock lock's fields: which fields were taken is told by their amount and refund key
  w.LockClient = { outgoingContractId: (json) => { const f = JSON.parse(json);
    if (f.refundPk !== lockFieldsToJson(fields).refundPk) return OTHER_ID;
    return BigInt(f.amountMsat) === FEE_MSAT ? FEE_ID : STAKE_ID; } };
  w.spent = spent;
  w.ask = { round, roundId: rid, invite: INVITE, seed, curve: pageCurve, storage, nodes: ['http://a.test', 'http://b.test'],
    fetcher: (url, o) => w.fetcher(url, o), client: w.client, LockClient: w.LockClient };
  return w;
}

/** The page's passes: look, then collect what is owed, until a look owes nothing (at most four). */
async function passes(w) {
  let look;
  for (let i = 0; i < 4; i++) {
    look = await PL.lookOwed(w.ask);
    if (!(look.owedMsat > 0n)) break;
    await PL.collectOwed({ look, ...w.ask });
  }
  return look;
}
/** Nothing left to collect. (The payout stays open: a called-off round has no settlement, so the look as a whole is not `final`.) */
const done = (look) => { assert.equal(look.owedMsat, 0n); assert.ok(['collected', 'gone'].includes(look.stake.state), `stake ${look.stake.state}`); };
const open = (look) => { assert.equal(look.final, false); assert.equal(look.stake.state, 'waiting'); assert.equal(look.stake.fee, true); };
const namedAsks = (w) => w.asks.filter((u) => u.includes('/order-locks') || u.includes('/entry?')).length;

test('a new browser, the round called off: stake and fee come back, 100,000 msat', async () => {
  const w = await world();
  const look = await passes(w);
  assert.equal(String(w.got), '100000');
  done(look);
});

test('the browser that has the saved lock: 100,000 msat, and the seats are not asked for the fee lock', async () => {
  const w = await world({ kept: true });
  const look = await passes(w);
  assert.equal(String(w.got), '100000');
  done(look);
  assert.equal(namedAsks(w), 0);
});

test('a new browser, both locks past their expiry: refund of stake and fee, 100,000 msat', async () => {
  const w = await world({ expired: true, forfeits: false });
  const look = await passes(w);
  assert.equal(String(w.got), '100000');
  done(look);
});

test('a stranger\'s fee lock offered by one node is refused, the honest node\'s is taken', async () => {
  const w = await world();
  const honest = w.fetcher;
  const stranger = { ...w.feeFields, refundPk: refundKeyOf(pageCurve.pointX(b32(0x99))) };
  w.fetcher = async (url, o) => (url.startsWith('http://a.test/order-locks')
    ? new Response(JSON.stringify({ entry: w.id, stake: lockFieldsToJson(w.fields), fee: lockFieldsToJson(stranger) }), { status: 200 })
    : honest(url, o));
  await passes(w);
  assert.equal(String(w.got), '100000');
});

test('a node answering another entry under the id asked takes nothing with it', async () => {
  const w = await world();
  const honest = w.fetcher;
  const other = w.entryBytes.slice(); other[other.length - 1] ^= 1;
  w.fetcher = async (url, o) => (url.startsWith('http://a.test/entry?') ? new Response(other, { status: 200 }) : honest(url, o));
  await passes(w);
  assert.equal(String(w.got), '100000');
});

test('a node that takes the ask for the entry and never answers holds nothing up: the other node\'s entry is enough', { timeout: 10000 }, async () => {
  const w = await world();
  const honest = w.fetcher;
  w.fetcher = (url, o) => (url.startsWith('http://a.test/entry?') ? new Promise(() => {}) : honest(url, o));
  const look = await passes(w);
  assert.equal(String(w.got), '100000');
  done(look);
});

test('a lock the seats name as refused has no entry of its own: it does not keep the look open', async () => {
  const w = await world();
  const honest = w.fetcher, REFUSED = 'ef'.repeat(32);
  w.fetcher = async (url, o) => {
    const r = await honest(url, o);
    if (!url.includes('/stake-lock') || !r.ok) return r;
    return new Response(JSON.stringify([...(await r.json()), { entryId: REFUSED, outpoint: `${toHex(OTHER_TX)}:0`, fields: lockFieldsToJson(w.fields), refused: true }]), { status: 200 });
  };
  await passes(w);
  assert.equal(String(w.got), '100000');
  assert.equal(w.asks.filter((u) => u.includes('/entry?') && u.includes(REFUSED)).length, 0);
});

test('the fee forfeit not given yet: waiting, never final', async () => {
  const w = await world();
  const honest = w.fetcher;
  w.fetcher = async (url, o) => (url.includes('lock=fee') ? new Response('not yet', { status: 409 }) : honest(url, o));
  const look = await passes(w);
  assert.equal(String(w.got), '90000');
  open(look);
});

test('no node names the fee lock: waiting, not final; once they answer it is collected', async () => {
  const w = await world();
  w.down = true;
  const look = await passes(w);
  assert.equal(String(w.got), '90000');
  open(look);
  w.down = false;
  const after = await passes(w);
  assert.equal(String(w.got), '100000');
  done(after);
});

test('the fee lock already spent at the federation: nothing owed, final', async () => {
  const w = await world({ feeSpent: true });
  const look = await passes(w);
  assert.equal(String(w.got), '90000');
  done(look);
});

test('a round without a fee lock: the stake comes back and the look is final', async () => {
  const w = await world({ feeLock: false });
  const look = await passes(w);
  assert.equal(String(w.got), '90000');
  done(look);
});

test('only strangers answer for the fee lock (another key, other amounts): nothing of theirs is taken, the look stays open', async () => {
  const w = await world();
  const honest = w.fetcher;
  const offered = [{ ...w.feeFields, refundPk: refundKeyOf(pageCurve.pointX(b32(0x99))) }, { ...w.feeFields, amountMsat: 10001n }];
  w.fetcher = async (url, o) => (url.includes('/order-locks')
    ? new Response(JSON.stringify({ entry: w.id, fee: lockFieldsToJson(offered[url.startsWith('http://a.test') ? 0 : 1]) }), { status: 200 })
    : honest(url, o));
  const look = await passes(w);
  assert.equal(String(w.got), '90000');
  open(look);
});

test('a won round already collected: the look asks the fee lock once per node, finds it spent and asks nothing to be redeemed', async () => {
  const w = await world({ feeSpent: true });
  await passes(w);
  const before = w.got;
  w.asks.length = 0;
  done(await PL.lookOwed(w.ask));
  assert.equal(w.got, before);
  assert.equal(w.asks.filter((u) => u.includes('/order-locks')).length, 2);
  assert.equal(w.asks.filter((u) => u.includes('lock=fee')).length, 0);
});
