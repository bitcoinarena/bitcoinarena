// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6515: the lobby makes a framed entry's stake and fee lock and keeps them under the FRAME's round key; only the frame can sign their refund.
// The lock's stored record goes from the tab's store to the frame's store by the frame's own ask ('pocket.lock'): right after the lock (with the
// round's contract) and again at each connect (by the round's id alone). A lock the seats do not name is then still found by the frame.
import './held-games-3967.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import * as PL from '../src/page-lock.js';
import { playerFor, stakeFor } from '../src/join.js';
import { pageCurve } from '../src/page-curve.js';
import { collectFramedRound, framedSawFinal, framedHold } from '../src/pocket-lobby.js';
import { walletFrameServer, walletFrameClient } from '../src/wallet-frame.js';
import { frameDues } from '../src/frame-dues.js';
import { TRUCK_V3_CONFIG_HASH, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { MIN_ENTRY_WINDOW_MS } from '../../arena-protocol/src/constants.js';
import { roundId, encodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { refundKeyOf, lockFieldsToJson } from '../../arena-protocol/src/stake-lock.js';
import { CORE_HASH } from '../../arena-node/tools/core-hash.mjs';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';

const b32 = (n) => new Uint8Array(32).fill(n);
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
const MAIN_SEED = b32(0x51);      // held by the wallet frame only
const SESSION_SEED = b32(0x52);   // the lobby tab's pocket seed
const CLAIM_SECRET = b32(0x77);
const CLAIM = Uint8Array.from([0x02, ...schnorr.getPublicKey(CLAIM_SECRET)]);
const STAKE_ID = 'c1'.repeat(32), FEE_ID = 'c2'.repeat(32), STAKE_TX = b32(0xd1), FEE_TX = b32(0xd2);
function store() {
  const m = new Map();
  return { get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null, getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); } };
}
const framedKey = playerFor({ ...round, id: rid }, { seed: MAIN_SEED, curve: pageCurve, order: 0 });
const refund = refundKeyOf(framedKey.pubkey);
const LOGIN = 'https://arena-verify.github.io', SEAT = 'https://seat1.example';
// the real frame server over the frame's store, asked by the real client: what takes the lock in is the page's own takeSavedLock
function frameOver(frameStore) {
  const keys = { roundKey: (r, order) => playerFor({ ...round, id: r }, { seed: MAIN_SEED, curve: pageCurve, order }) };
  const server = walletFrameServer({ nodes: [{ node: '01'.repeat(32), endpoint: SEAT }], parentOrigin: SEAT, wallet: {}, verify: () => false, committeeOf: async () => ({ ok: false }),
    keys, dues: frameDues({ storage: frameStore, player: 'aa'.repeat(32) }), takeLock: (o) => PL.takeSavedLock(frameStore, o) });
  let on;
  const win = { postMessage: (m) => { server.handle(m, SEAT).then((r) => on({ source: win, origin: LOGIN, data: r })); } };
  return walletFrameClient(win, `${LOGIN}/x`, { listen: (f) => { on = f; }, ms: 5000, longMs: 5000 });
}
const rawOf = (tabStore) => tabStore.getItem(tabStore.key(0));
const nodes = ['http://a.test', 'http://b.test'];
const J = (o, status = 200) => new Response(typeof o === 'string' ? o : JSON.stringify(o), { status });
const made = async () => {
  const stake = await stakeFor({ ...round, id: rid }, { signerNodes: [0x21, 0x22].map((n) => pageCurve.pointX(b32(n))), curve: pageCurve,
    random: (n) => new Uint8Array(n).fill(9), playerPubkey: framedKey.pubkey, needed: 2 });
  const fields = { paymentImage: { kind: 'point', bytes: stake.stakePoint }, amountMsat: 980000n, claimPk: CLAIM, refundPk: refund, expiration: 464 };
  const feeFields = { paymentImage: { kind: 'hash', bytes: b32(0x66) }, amountMsat: 20000n, claimPk: CLAIM, refundPk: refund, expiration: 464 };
  const keep = (s) => PL.saveLock(s, { roundId: rid, playerPubkey: framedKey.pubkey, stake, lock: { outpoint: { txid: STAKE_TX, outIdx: 0n }, fields,
    feeLock: { preimage: b32(0x67), outpoint: { txid: FEE_TX, outIdx: 0n }, fields: feeFields } } });
  return { fields, keep };
};
// the federation: both locks past their expiry unless spent
const federation = (spent = new Set()) => ({
  async lockStatus(txid) {
    if (spent.has(txid)) return JSON.stringify({ block_count: 464, stored: null });
    const id = txid === toHex(STAKE_TX) ? STAKE_ID : txid === toHex(FEE_TX) ? FEE_ID : null;
    return JSON.stringify({ block_count: 464, stored: id ? { contract_id: id, blocks_left: 0 } : null });
  },
  async withdrawableMsat() { return '0'; }, async balanceMsat() { return '0'; },
});
// `naming`: the seats name the stake lock (an entry they took); the settlement pays somebody else
const seats = (fields, naming, asked) => async (url, o) => {
  asked.push(`${(o && o.method) || 'GET'} ${new URL(url).pathname}`);
  if (url.includes('/lock-settlement')) return J({ state: 'ACCEPTED', txid: 'ef'.repeat(32), moved: { payouts: [] } });
  if (url.includes('/stake-lock')) return J(naming && url.includes(`refund=${toHex(refund)}`) ? [{ entryId: 'ee'.repeat(32), outpoint: `${toHex(STAKE_TX)}:0`, fields: lockFieldsToJson(fields) }] : []);
  if (url.includes('/forfeit')) return J('no forfeit here', 409);
  return J('no', 404);
};
// the three looks: the frame's (wallet-page.js collect: its seed, its own storage, no kept lock), the tab's (index.html roundAsk), and - the
// control - a player without the pocket, whose one tab has seed and record together
async function looks(naming, spent, handOver = true) {
  const { fields, keep } = await made(), asked = [];
  const tabStore = store(), frameStore = store(), plainStore = store(); keep(tabStore); keep(plainStore);
  const base = { round, roundId: rid, curve: pageCurve, nodes, fetcher: seats(fields, naming, asked), client: federation(spent), order: 0 };
  const control = await PL.lookOwed({ ...base, seed: MAIN_SEED, storage: plainStore });
  if (handOver) {
    const client = frameOver(frameStore), raw = rawOf(tabStore);
    assert.equal((await client.lock(toHex(encodeRoundContract(round)), 0, raw)).ok, true, 'the frame did not keep the lock');
    assert.equal((await client.lockOf(toHex(rid), raw)).ok, true, 'the frame did not take the lock again at the next connect');
  }
  asked.length = 0;
  const tab = await PL.lookOwed({ ...base, seed: SESSION_SEED, storage: tabStore });
  const frame = await PL.lookOwed({ ...base, seed: MAIN_SEED, storage: frameStore });
  return { control, tab, frame, asked, frameStore };
}

test('a pocket entry the seats refused (table already full): its stake and fee lock are owed back past their expiry', async () => {
  const { control, tab, frame, asked, frameStore } = await looks(false);
  assert.equal(control.owedMsat, 1000000n, 'control: without the pocket the whole 1,000 sat is owed back');
  // the frame's collect answer as wallet-page.js makes it, into the lobby's own step
  const P = { collect: async () => { const got = await PL.collectIntoPlayerWallet({ look: frame, round, roundId: rid, seed: MAIN_SEED, curve: pageCurve, storage: frameStore, nodes, order: 0 });
    return { ok: true, collected: !!got.collected, creditedMsat: String(got.creditedMsat), final: !!frame.final }; } };
  const r = { contractHex: '00', order: 0 }; framedSawFinal(r); await collectFramedRound(P, r, { nowMs: 1 });
  console.log('  FACTS refused:', JSON.stringify({ control: String(control.owedMsat), tab: `${tab.stake.state} ${tab.owedMsat}`, frame: `${frame.stake.state} ${frame.owedMsat} final=${frame.final}`,
    lobby: framedHold(r).state, done: !!r.done, nothingOwed: !!r.nothingOwed, handedToSeats: asked.filter((x) => x.startsWith('POST')).length }));
  assert.equal(frame.final, false, 'a lock still in the federation is never final');
  assert.equal(tab.owedMsat + frame.owedMsat, 1000000n,
    `980 sat stake + 20 sat fee lie in the federation past their expiry under the frame's key; tab and frame together find ${tab.owedMsat + frame.owedMsat} msat owed (frame final=${frame.final}, lobby done=${!!r.done})`);
});

test('a pocket entry whose stake came back: its fee lock still in the federation is owed too', async () => {
  const { control, tab, frame } = await looks(true, new Set([toHex(STAKE_TX)]));
  console.log('  FACTS fee:', JSON.stringify({ control: `${control.stake.state} ${control.owedMsat}`, tab: `${tab.stake.state} ${tab.owedMsat}`, frame: `${frame.stake.state} ${frame.owedMsat} final=${frame.final}` }));
  assert.equal(control.owedMsat, 20000n, 'control: without the pocket the fee lock is owed back');
  assert.equal(frame.final, false, 'a lock still in the federation is never final');
  assert.equal(tab.owedMsat + frame.owedMsat, 20000n, `the 20 sat fee lock is still held past its expiry; tab and frame find ${tab.owedMsat + frame.owedMsat} msat owed (frame final=${frame.final})`);
});

// NOT CURED, AS IT IS TODAY: a lock that never reaches the frame (the tab closed before the first hand-over and never came back) and that no seat
// names is found by nobody - the frame reads the round as final. This case states that behaviour; it is not the wanted one.
test('without the hand-over (today): a refused entry\'s locks are found by neither side, and the frame reads final', async () => {
  const { tab, frame } = await looks(false, undefined, false);
  assert.equal(tab.owedMsat + frame.owedMsat, 0n);
  assert.equal(frame.final, true);
});
