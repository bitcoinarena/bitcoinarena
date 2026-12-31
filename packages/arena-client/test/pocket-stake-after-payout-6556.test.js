// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6556: the first part the wallet frame collects (the payout) is not the end of a pocket round: the stake that still waits is asked for too,
// whether the frame names `stakeOpen` (today's wallet-page.js) or not (a login page of an older build: lobby and login page are two origins).
import './held-games-3967.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import * as PL from '../src/page-lock.js';
import { playerFor, stakeFor } from '../src/join.js';
import { pageCurve } from '../src/page-curve.js';
import { collectFramedRound, framedRefused, framedHold, FRAMED_OPEN_MAX_MS } from '../src/pocket-lobby.js';
import { TRUCK_V3_CONFIG_HASH, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { MIN_ENTRY_WINDOW_MS } from '../../arena-protocol/src/constants.js';
import { roundId, encodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { walletFrameServer, WALLET_FRAME_PROTO } from '../src/wallet-frame.js';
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
const nodes = ['http://a.test', 'http://b.test'];
const J = (o, status = 200) => new Response(typeof o === 'string' ? o : JSON.stringify(o), { status });

// the frame behind the real frame server: wallet-page.js' own look and its own `final`, the redeem itself stands in (what the look owes is spent)
function winner({ newer }) {
  const fields = { paymentImage: { kind: 'point', bytes: Uint8Array.from([0x03, ...b32(0x5e)]) }, amountMsat: 980000n, claimPk: CLAIM, refundPk: refund, expiration: 464 };
  const state = { forfeits: false }; const spent = new Set(), PAY_TX = 'ef'.repeat(32);
  const fetcher = async (url) => {
    if (url.includes('/lock-settlement')) return J({ state: 'ACCEPTED', txid: PAY_TX, moved: { payouts: [{ kind: 'qualifier', pk: toHex(refund), msat: '900000' }] } });
    if (url.includes('/stake-lock')) return J(url.includes(`refund=${toHex(refund)}`) ? [{ entryId: 'ee'.repeat(32), outpoint: `${toHex(STAKE_TX)}:0`, fields: lockFieldsToJson(fields) }] : []);
    if (url.includes('/forfeit')) return state.forfeits ? J({ signature: toHex(schnorr.sign(fromHex(STAKE_ID), CLAIM_SECRET)), contractId: STAKE_ID, claimPk: toHex(CLAIM) }) : J('1 of the 2 signer nodes committed', 409);
    return J('no', 404);
  };
  const client = { async lockStatus(txid) { return JSON.stringify({ block_count: 364, stored: spent.has(txid) ? null : { contract_id: STAKE_ID, blocks_left: 100 } }); },
    async withdrawableMsat() { return '0'; }, async balanceMsat() { return '0'; } };
  const looked = [];
  const collect = async ({ contract, roundId: id, order }) => {
    const look = await PL.lookOwed({ round: { ...contract, id }, roundId: id, seed: MAIN_SEED, curve: pageCurve, nodes, storage: null, order, fetcher, client });
    looked.push({ payout: look.payout.state, stake: look.stake.state, owed: look.owedMsat, final: look.final });
    if (look.payoutMsat > 0n) spent.add(PAY_TX);
    if (look.stakeMsat > 0n) spent.add(toHex(STAKE_TX));
    const got = { collected: look.owedMsat > 0n, creditedMsat: look.owedMsat, final: !!look.final };
    if (!newer) return got;
    // the newer fields, as wallet-page.js names them: what this round paid this key so far, the payout in the wallet, the stake lock still waiting
    const paid = { payoutMsat: spent.has(PAY_TX) ? '900000' : '0', stakeMsat: spent.has(toHex(STAKE_TX)) ? '980000' : '0', refundMsat: '0' };
    return { ...got, paid, payoutTaken: spent.has(PAY_TX), stakeOpen: !spent.has(toHex(STAKE_TX)), open: false };
  };
  const SEAT = 'https://seat1.testnet.example';
  const f = walletFrameServer({ nodes: [{ node: 'ab'.repeat(32), endpoint: SEAT }], parentOrigin: SEAT, wallet: { balanceMsat: async () => '0' },
    identity: { pubkey: b32(1), sign: async () => new Uint8Array(64) }, committeeOf: async () => null, verify: () => false, collect });
  const P = { collect: (contract, order) => f.handle({ proto: WALLET_FRAME_PROTO, id: 'x', ask: 'collect', args: { contract, order } }, SEAT) };
  return { P, state, spent, looked, row: { contractHex: toHex(encodeRoundContract(round)), order: 0 } };
}

for (const newer of [true, false]) {
  test(`#6556 a payout collected while the stake waits does not end the asking (${newer ? 'a frame that names stakeOpen' : 'an older frame'})`, async () => {
    const { P, state, spent, looked, row: r } = winner({ newer });
    let t = 1000, credited = 0n;
    const step = async () => { const got = await collectFramedRound(P, r, { nowMs: t }); if (got) { assert.equal(got.ok, true, got.why); credited += BigInt(got.creditedMsat || 0); } t += 700000; };
    await step();
    assert.deepEqual([looked[0].payout, looked[0].stake, looked[0].final], ['owed', 'waiting', false], 'precondition: the first look owes the payout, the stake waits, not final');
    assert.equal(credited, 900000n);
    assert.equal(!!r.done, false, 'the stake is still in its lock');
    const first = framedHold(r);
    assert.deepEqual([first.state, first.payoutMsat, first.stakeMsat], ['won', 900000n, 0n], 'said as won, the round kept open');
    state.forfeits = true;   // the seats' forfeit of the stake stands from the next minute on
    for (let i = 0; i < 30 && !r.done; i++) await step();
    assert.equal(spent.has(toHex(STAKE_TX)), true);
    assert.equal(credited, 1880000n);
    assert.equal(r.done, true, 'over once the frame says final or names the stake as done, at the latest after the late asks');
    const h = framedHold(r);
    assert.equal(h.state, 'collected');
    assert.equal(h.creditedMsat, 1880000n);
  });
}

const frame = (answers) => ({ collect: async () => answers.shift() || { ok: true, collected: false, final: false } });
const part = { ok: true, collected: true, creditedMsat: '900000', final: false };

test('#6556 an older frame that never says final: asked for two hours, then closed with what came', async () => {
  const r = { contractHex: '00', order: 0 }, P = frame([{ ...part }]);
  let t = 1000, asks = 0;
  while (!r.done && asks < 100) { await collectFramedRound(P, r, { nowMs: t }); asks++; t += 600000; }
  assert.equal(r.done, true);
  assert.ok(t - 1000 > FRAMED_OPEN_MAX_MS, 'not before the late limit');
  assert.deepEqual(framedHold(r), { state: 'collected', creditedMsat: 900000n });
});

test('#6556 an older frame: the stake collected later is added once, final ends it', async () => {
  const r = { contractHex: '00', order: 0 };
  const P = frame([{ ...part }, { ok: true, collected: false, final: false }, { ...part, creditedMsat: '980000', final: true }]);
  for (let t = 1000; t < 3000000; t += 700000) await collectFramedRound(P, r, { nowMs: t });
  assert.equal(r.done, true);
  assert.equal(framedHold(r).creditedMsat, 1880000n);
});

test('#6556 the stake of a refused entry is the end of it, and an answer without final closes as before', async () => {
  const refused = { contractHex: '00', order: 0 };
  framedRefused(refused, 1000);
  await collectFramedRound(frame([{ ...part }]), refused, { nowMs: 1000 });
  assert.equal(refused.done, true);
  const oldest = { contractHex: '00', order: 0 };
  await collectFramedRound(frame([{ ok: true, collected: true, creditedMsat: '900000' }]), oldest, { nowMs: 1000 });
  assert.equal(oldest.done, true);
});

test('#6556 a stake that came alone is not said as a payout while the round is asked on', async () => {
  const r = { contractHex: '00', order: 0 };
  await collectFramedRound(frame([{ ...part, paid: { payoutMsat: '0', stakeMsat: '900000', refundMsat: '0' }, stakeOpen: true }]), r, { nowMs: 1000 });
  assert.equal(!!r.done, false);
  assert.equal(framedHold(r).state, 'hold');
});

// A redeem of the OWED stake fails beside the payout: `paid` counts what is only owed too (wallet-page.js), so it names a stake that is still in its lock
const P = '180000', S = '90000';
const owedPaid = { payoutMsat: P, stakeMsat: S, refundMsat: '0' };
const owing = { ok: true, collected: true, creditedMsat: P, final: false, open: false, paid: owedPaid };
test('#6556 the owed stake\'s redeem failed and it comes later: a frame that names stakeOpen but not payoutTaken', async () => {
  const r = { contractHex: '00', order: 0 }, pocket = frame([{ ...owing, stakeOpen: true }, { ...owing, creditedMsat: S, stakeOpen: false }]);
  await collectFramedRound(pocket, r, { nowMs: 1000 });
  assert.equal(!!r.done, false, 'the stake is still in its lock');
  const first = framedHold(r);
  assert.deepEqual([first.state, first.creditedMsat], ['won', 180000n], 'only what came is said');
  await collectFramedRound(pocket, r, { nowMs: 800000 });
  assert.equal(r.done, true);
  const end = framedHold(r);
  assert.deepEqual([end.state, end.creditedMsat], ['collected', 270000n], 'the stake added once');
});

// A frame that names `paid` and no `stakeOpen`: it cannot say whether the stake is still locked, so the sats that arrived have to (kanban #6556)
test('#6556 the owed stake\'s redeem failed and it comes later: a frame that names paid and no stakeOpen', async () => {
  const r = { contractHex: '00', order: 0 }, pocket = frame([{ ...owing }, { ...owing, creditedMsat: S, final: true }]);
  await collectFramedRound(pocket, r, { nowMs: 1000 });
  assert.equal(!!r.done, false, 'the stake is still in its lock');
  const first = framedHold(r);
  assert.deepEqual([first.state, first.creditedMsat], ['won', 180000n], 'only what came is said');
  await collectFramedRound(pocket, r, { nowMs: 800000 });
  assert.equal(r.done, true);
  const end = framedHold(r);
  assert.deepEqual([end.state, end.creditedMsat], ['collected', 270000n], 'the stake added once');
});

test('#6556 a frame that names no stakeOpen: the round ends on the answer whose sats complete what paid names, not before', async () => {
  const r = { contractHex: '00', order: 0 }, pocket = frame([{ ...owing }, { ...owing, collected: false, creditedMsat: '0' }, { ...owing, creditedMsat: S }]);
  await collectFramedRound(pocket, r, { nowMs: 1000 });
  await collectFramedRound(pocket, r, { nowMs: 800000 });
  assert.equal(!!r.done, false, 'nothing of the stake has come');
  assert.equal(framedHold(r).creditedMsat, 180000n);
  await collectFramedRound(pocket, r, { nowMs: 1600000 });
  assert.equal(r.done, true);
  assert.equal(framedHold(r).creditedMsat, 270000n);
});

test('#6556 a frame that names no stakeOpen: payout and stake in one answer end the round', async () => {
  const r = { contractHex: '00', order: 0 };
  await collectFramedRound(frame([{ ...owing, creditedMsat: '270000' }]), r, { nowMs: 1000 });
  assert.equal(r.done, true);
  assert.equal(framedHold(r).creditedMsat, 270000n);
});

test('#6556 a frame that names no stakeOpen and no stake in paid (its lock waits): the payout alone ends nothing', async () => {
  const r = { contractHex: '00', order: 0 };
  await collectFramedRound(frame([{ ...owing, paid: { ...owedPaid, stakeMsat: '0' } }]), r, { nowMs: 1000 });
  assert.equal(!!r.done, false);
});

test('#6556 closed by the late limit with the stake never in: the sum said is what came, no stake', async () => {
  for (const more of [{ stakeOpen: true }, {}]) {
    const r = { contractHex: '00', order: 0 }, pocket = { collect: async () => ({ ...owing, ...more, collected: r.partMsat === undefined, creditedMsat: r.partMsat === undefined ? P : '0' }) };
    let t = 1000;
    for (let i = 0; i < 100 && !r.done; i++) { await collectFramedRound(pocket, r, { nowMs: t }); t += 600001; }
    assert.equal(r.done, true);
    assert.deepEqual(framedHold(r), { state: 'collected', creditedMsat: 180000n });
  }
});

// The stake first, the pot later, from a frame that names no `stakeOpen`: the sats of the answers that came before the payout count too
const lone = { ok: true, collected: true, creditedMsat: S, final: false, open: true, paid: { payoutMsat: '0', stakeMsat: S, refundMsat: '0' } };
const quiet = { collected: false, creditedMsat: '0' };
const both = { ...lone, open: false, paid: { payoutMsat: S, stakeMsat: S, refundMsat: '0' } };
const ask = async (r, answers, step = 700000) => { let t = r.t || 1000; for (const a of answers) { r.nextMs = 0; await collectFramedRound(frame([a]), r, { nowMs: t }); t += step; } r.t = t; return framedHold(r); };
test('#6556 no stakeOpen: the stake credited first, an answer with nothing, then the payout: covered, over', async () => {
  const r = { contractHex: '00', order: 0 };
  assert.equal((await ask(r, [lone, { ...lone, ...quiet }])).state, 'back', 'the stake came and is said');
  const end = await ask(r, [both]);
  assert.equal(r.done, true);
  assert.deepEqual([end.state, end.payoutMsat, end.creditedMsat], ['collected', 90000n, 90000n], 'the stake was said before and is not said again');
});

test('#6556 no stakeOpen: the stake first and its redeem failed: not said as back, neither alone nor beside the payout, until its sats came', async () => {
  const r = { contractHex: '00', order: 0 };
  const failed = { ...lone, ...quiet };
  assert.equal((await ask(r, [failed, failed, failed])).state, 'hold', 'only owed');
  const won = await ask(r, [both]);
  assert.equal(!!r.done, false);
  assert.deepEqual([won.state, won.payoutMsat, won.stakeMsat], ['won', 90000n, 0n]);
  const end = await ask(r, [both]);
  assert.equal(r.done, true);
  assert.deepEqual([end.payoutMsat, end.stakeMsat, end.creditedMsat], [90000n, 90000n, 180000n]);
});

test('#6556 no stakeOpen: a stake alone that no answer credited is closed after the late asks without being named', async () => {
  const r = { contractHex: '00', order: 0 }; let asks = 0;
  while (!r.done && asks++ < 100) { await ask(r, [{ ...lone, ...quiet }]); assert.notEqual(framedHold(r).state, 'back'); }
  assert.equal(r.done, true);
  assert.ok(asks > 10 && asks < 20, `the late limit of the stake's own hours, not twice: ${asks} asks`);
  assert.deepEqual(framedHold(r), { state: 'collected', creditedMsat: 0n });
});

test('#6556 no stakeOpen: a stake alone that brought less than it was (a federation fee) is closed with what came, never as a payout', async () => {
  const r = { contractHex: '00', order: 0 };
  await ask(r, [{ ...lone, creditedMsat: '89000' }]);
  for (let i = 0; i < 100 && !r.done; i++) await ask(r, [{ ...lone, ...quiet }]);
  const end = framedHold(r);
  assert.deepEqual([end.state, end.payoutMsat, end.stakeMsat, end.creditedMsat], ['collected', 0n, 89000n, 89000n]);
});

test('#6556 no stakeOpen: the frame took the payout unasked after the stake was credited: the payout is said with its own sum, final ends it', async () => {
  const r = { contractHex: '00', order: 0 };
  const pot = { ...both, ...quiet, paid: { payoutMsat: '60000', stakeMsat: S, refundMsat: '0' } };
  await ask(r, [lone]);
  await ask(r, [{ ...pot, collected: true }]);
  const won = framedHold(r);
  assert.deepEqual([won.state, won.payoutMsat], ['won', 60000n], 'not the stake\'s 90000');
  const end = await ask(r, [{ ...pot, final: true }]);
  assert.equal(r.done, true);
  assert.deepEqual([end.payoutMsat, end.stakeMsat, end.creditedMsat], [60000n, 90000n, 150000n]);
});

// A federation takes its fee from what it credits, and `paid` counts before it (kanban #6556)
const paidOf = (p, s) => ({ payoutMsat: String(p), stakeMsat: String(s), refundMsat: '0' });
const look = (o) => ({ ok: true, collected: false, creditedMsat: '0', final: false, open: false, ...o });
const got = (msat, p, s, o = {}) => look({ collected: true, creditedMsat: String(msat), paid: paidOf(p, s), ...o });
const nothing = (p, s, o = {}) => look({ paid: paidOf(p, s), ...o });
const row = () => ({ contractHex: '00', order: 0 });

test('#6556 a stake credited less the federation fee is said as back after ten minutes, not at the two-hour limit', async () => {
  const r = row();
  const h = await ask(r, [got(99000, 0, 100000, { open: true }), nothing(0, 100000, { open: true })]);
  assert.deepEqual([h.state, h.creditedMsat, !!r.done], ['back', 100000n, false]);
});

test('#6556 payout first, then the stake less its fee: over on the answer that brought the stake', async () => {
  const r = row();
  await ask(r, [got(178200, 180000, 100000)]);
  assert.equal(!!r.done, false);
  const h = await ask(r, [got(99000, 180000, 100000)]);
  assert.deepEqual([!!r.done, h.state, h.payoutMsat, h.stakeMsat], [true, 'collected', 180000n, 100000n]);
});

test('#6556 a pot many times the stake, credited alone less its fee: the stake is not said as come', async () => {
  const r = row();
  const h = await ask(r, [got(990000, 1000000, 100000), nothing(1000000, 100000)]);
  assert.deepEqual([h.state, h.payoutMsat, h.stakeMsat, !!r.done], ['won', 1000000n, 0n, false]);
});

test('#6556 a payout far under the stake, the stake credited alone less its fee: not closed with the payout', async () => {
  const r = row();
  const h = await ask(r, [got(99500, 10000, 100000), nothing(10000, 100000)]);
  assert.deepEqual([!!r.done, h.state === 'collected'], [false, false]);
});

test('#6556 control: the payout credited while the stake waits is named as the payout', async () => {
  for (const more of [{}, { stakeOpen: true }, { stakeOpen: true, payoutTaken: true }]) {
    const r = row();
    const h = await ask(r, [got(178200, 180000, 100000, more)]);
    assert.deepEqual([h.state, h.payoutMsat, h.stakeMsat, !!r.done], ['won', 180000n, 0n, false]);
  }
});

test('#6556 control: a frame that names stakeOpen and payoutTaken closes as before', async () => {
  const r = row();
  await ask(r, [got(178200, 180000, 100000, { stakeOpen: true, payoutTaken: true })]);
  const end = await ask(r, [got(99000, 180000, 100000, { stakeOpen: false, payoutTaken: true })]);
  assert.deepEqual([!!r.done, end.payoutMsat, end.stakeMsat, end.creditedMsat], [true, 180000n, 100000n, 280000n]);
});

// A pot that is only owed: the stake's credit reaches all that `paid` names, and this answer brought nothing (kanban #6556)
test('#6556 no stakeOpen: stake and fee lock credited, then a small pot only owed: not closed until the pot is in', async () => {
  const r = row();
  await ask(r, [got(100000, 0, 99000, { open: true })]);
  const owed = await ask(r, [nothing(9900, 99000)]);
  assert.deepEqual([!!r.done, r.collectedMsat, owed.state, owed.payoutMsat, owed.creditedMsat], [false, undefined, 'hold', undefined, undefined]);
  const end = await ask(r, [got(9900, 9900, 99000)]);
  assert.deepEqual([!!r.done, end.state, end.payoutMsat, end.stakeMsat, end.creditedMsat], [true, 'collected', 9900n, 99000n, 109900n]);
});

test('#6556 no stakeOpen: stake credited, then the pot and the fee lock only owed: not closed until the pot is in', async () => {
  const r = row();
  await ask(r, [got(99000, 0, 99000, { open: true })]);
  const owed = await ask(r, [nothing(80000, 1000)]);
  assert.deepEqual([!!r.done, r.collectedMsat, owed.state, owed.payoutMsat, owed.creditedMsat], [false, undefined, 'hold', undefined, undefined]);
  const end = await ask(r, [got(81000, 80000, 100000)]);
  assert.deepEqual([!!r.done, end.state, end.payoutMsat, end.stakeMsat, end.creditedMsat], [true, 'collected', 80000n, 100000n, 180000n]);
});
