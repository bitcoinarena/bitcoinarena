// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE SIGNERS OF A CORRECT SETTLEMENT ARE NOT GUILTY, THE SIGNERS OF A FALSE ONE ARE (§5A.3 row (a); kanban #6225, #6609, #6641, #6700).
// The settlement is the seats' own planner's (lock-settlement.js, the gifts from LockSettlement.giftsFor); who the round may pay is read by server.js
// namedPayeesFor itself, cut out of the source; the filer is LockSettlement.fileNamedClaimProofs, the judge createProofJudge. The stake-lock tool's two
// answers (the sessions read, the body id) are stand-ins: a body id is a hash of all the body holds.
import { test } from 'node:test';
import { unwritten } from './settlement-writers.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1.js';
import * as curve from '../src/curve.js';
import { LockSettlement } from '../src/settlement.js';
import { createProofJudge } from '../src/proof-judge.js';
import { payeeReserveKeysAt } from '../src/reserve-key-cache.js';
import { encodeRoundContract, roundId as roundIdOf, entryId } from '../../arena-protocol/src/contracts.js';
import { encodeSettlementTable, settlementTableId, planTableBuild } from '../../arena-protocol/src/settlement-ack.js';
import { encodePlayerResult, joinSignedResult, resultId } from '../../arena-protocol/src/result.js';
import { runOf } from '../../arena-protocol/src/rerun.js';
import { signFinalSig } from '../../arena-protocol/src/final-sig.js';
import { windowsOf } from '../../arena-protocol/src/window.js';
import { computePayoutTable, netStakeMsat } from '../../arena-protocol/src/payout.js';
import { lockSettlement, lateLockSettlement, attestedLockSettlement } from '../../arena-protocol/src/lock-settlement.js';
import { claimPayees } from '../../arena-protocol/src/named-claim-payees.js';
import { payoutRuleForRound, marketOfRound } from '../../arena-protocol/src/manifest.js';
import { joinNamedClaimEvidence, namedClaimProofBody, NAMED_ROW_OFF_TABLE, NAMED_ROW_PAYEE } from '../../arena-protocol/src/named-claim-proof.js';
import { encodeFraudProof, encodeSlashProof } from '../../arena-protocol/src/slash.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { marketRates } from '../src/order-batch.js';
import { donationInFee } from '../../arena-protocol/src/fee.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { takesAnyFederation } from '../../arena-protocol/src/constants.js';
import { CLOCKS as FEDERATION_CLOCKS } from '../../arena-protocol/src/federation-slash.js';
import { NEXTBLOCK_GAME_ID, NEXTBLOCK_MANIFEST } from '../../nextblock/plugin/nextblock.js';
import { toHex, fromHex, sha256 } from '../../arena-protocol/src/hash.js';
import { refundKeyOf } from '../../arena-protocol/src/stake-lock.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const point = (n) => secp256k1.getPublicKey(b32(n), true);
const xonly = (n) => point(n).slice(1);
const FEES = { ppm: 1000n, baseMsat: 100n };
const oneKey = (recipientPk, label) => [{ recipientPk, shareBps: 10000, label }];
const NETWORK_SET = oneKey(point(0x51), 'protocol devs'), GAME_SET = oneKey(point(0x52), 'the game\'s author');
const RESERVE_KEY = point(0x53), STRANGER = point(0x54);
const seats = [1, 2, 3, 4, 5, 6, 7].map((n) => { const secret = b32(0x40 + n); return { secret, pubkey: schnorr.getPublicKey(secret) }; });
const committee = seats.map((s) => s.pubkey), xhex = (s) => toHex(s.pubkey);
const contract = {
  protocolVersion: 40, networkId: NETWORK_ID_REGTEST, configHash: b32(0x43), censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7, gameId: NEXTBLOCK_GAME_ID,
  simCoreHash: b32(1), startTimeMs: 60500n, entryCloseMs: 2000n, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT',
  federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: [], donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000,
  censusRoot: b32(2), committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash', stakeMsat: 100000n, bondMinSats: 50000n, blockTicks: 600, exposureReference: 1000,
  corridorHalfWidth: 40, spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 100, rankNumerator: 3, rankDenominator: 4, nodes: committee,
};
const RID = roundIdOf(contract), FID = toHex(TEST_FEDERATION_ID);
const rule = payoutRuleForRound(contract, NEXTBLOCK_MANIFEST);
const { finalAfterMs } = windowsOf(contract);
const SETTLEMENT_TX = 'dd'.repeat(32), LATE_TX = 'cc'.repeat(32), AGG = 'ab'.repeat(32);
const op = (o) => `${toHex(o.txid)}:${String(o.outIdx)}`;
const adverts = new Map(seats.map((x, i) => [xhex(x), { nodePubkey: x.pubkey, bondTxid: b32(0x90 + i), bondVout: i }]));

// THE TOOL'S BODY ID, standing in: the same hash whether read off a table's build or off the accepted transaction
const bodyHash = (claims, payouts, nonce) => toHex(sha256(new TextEncoder().encode(JSON.stringify([claims.sort(), payouts.map((p) => p.join(':')).sort(), nonce]))));

const WON = ['DELIVERED', 900], SECOND = ['DELIVERED', 500], LOST = ['FAILED', 0], WALKED = ['FORFEIT', 0, { atTheDoor: true }];

/**
 * A round of players with these results. `keys` their player keys where a test picks one; `sites` the website key an entry names; `gameSet` the game's own
 * donation set, null for a game this seat does not host. Answers the planner's settlements, and what the seats' filer and judge say of an accepted one.
 */
function roundOf(outcomes, { keys = {}, sites = {}, gameSet = GAME_SET, fields = {}, lockSeats = {}, signers = {} } = {}) {
  const E = outcomes.map((_, i) => ({
    roundId: RID, playerPubkey: keys[i] || xonly(0x61 + i), sessionPubkey: b32(0x0b), stakeCommitment: b32(0x0c), stakeMsat: 100000n, feeMsat: 10000n, donationMsat: 0n, joinTick: 0,
    worldSecret: b32(i + 1), vssSharesRef: new Uint8Array(32), stakePoint: point(0x11 + i), feePreimage: b32(0x21 + i), stakeLockOutpoint: { txid: b32(0x31 + i), outIdx: 0n },
    feeLockOutpoint: { txid: b32(0x31 + i), outIdx: 1n }, claimKeyAttestationRef: new Uint8Array(32), ...(sites[i] ? { frontendPk: sites[i] } : {}), ...(fields[i] || {}),
  }));
  const namedBy = new Map();   // a lock is its first entry's
  E.forEach((e, i) => [e.stakeLockOutpoint, e.feeLockOutpoint].map(op).filter((k) => !namedBy.has(k)).forEach((k) => namedBy.set(k, (lockSeats[i] || committee).map(toHex))));
  const EID = E.map((e) => entryId(e));
  const all = E.map((_, i) => i);
  const rowsOf = (idx) => idx.map((i) => ({ entryId: EID[i], pubkey: E[i].playerPubkey, outcome: outcomes[i][0], score: outcomes[i][1], stakeMsat: 100000n, feeMsat: 10000n, donationMsat: 0n,
    ...(sites[i] ? { frontendPk: sites[i] } : {}), ...(outcomes[i][2] || {}) }));
  const lockOf = (i) => ({ outpoint: E[i].stakeLockOutpoint, amountMsat: netStakeMsat(E[i]), refundPk: refundKeyOf(E[i].playerPubkey) });
  const feeLockOf = (i) => ({ outpoint: E[i].feeLockOutpoint, amountMsat: 10000n, preimage: E[i].feePreimage });
  const byKey = (idx, f) => new Map(idx.map((i) => [toHex(E[i].playerPubkey), f(i)]));
  const signerNodes = { gameVerify: committee, settlement: committee };

  // server.js namedPayeesFor, the source's own text, over the settlement's own giftsFor
  const round = {
    now: () => Date.now(), pubkey: seats[0].pubkey, plugins: [], signerNodes: () => committee, settlementState: () => 'ACCEPTED',
    get: (rid) => (toHex(rid) === toHex(RID) ? { contract: encodeRoundContract(contract) } : null),
    settlementAcksOf: () => [], entriesOf: () => E.map((entry, i) => ({ entryId: EID[i], entry })), results: () => [], entryFinalSigs: () => [], entryVoid: () => null,
    fundingSessionFloor: (_rid, fid) => (fid === FID ? 3 : null),
    fraudProof: (_rid, _eid, evidence) => { const bytes = Uint8Array.from([0x43, ...evidence]); return { id: sha256(bytes), bytes }; },
    namedClaimProofs: () => [],
    // the writes a LockSettlement asks its round for (#4947): this test settles nothing over it
    ...unwritten,
  };
  let spendsNow = [];
  const claimRead = async (input) => ({ mode: 'arena-claim-read', federation_id: FID, first_session: input.firstSession, sessions: input.sessions.length, unverified: [], spends: spendsNow });
  const port = { sessionCount: async () => 7, arenaClaimRead: claimRead, fees: async () => FEES,
    sessionExport: async ({ from }) => ({ federationId: FID, config: Uint8Array.from([9]), firstSession: from, sessions: [Uint8Array.from([1]), Uint8Array.from([2])] }) };
  const donationTargetFor = () => (gameSet ? { ok: true, target: { network: NETWORK_SET, game: gameSet } } : { ok: false, why: 'this node holds no donation set of that round\'s game' });
  const settlements = new LockSettlement(round, { port, curve, donationTargetFor, reserveKeyFor: async () => RESERVE_KEY, stakeSecrets: { open: async () => ({ ok: false, why: 'not opened here' }) }, fetcher: async () => ({ ok: true }) });
  const src = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
  const from = src.indexOf('const namedPayeesFor = async (contract, rid) => {'), to = src.indexOf('settlements.payeesFor = namedPayeesFor;');
  assert.ok(from > 0 && to > from, 'server.js namedPayeesFor is where it was');
  const scope = {
    settlements: { signerNodesFor: () => signerNodes, portForFederation: async () => port, giftsFor: (c) => settlements.giftsFor(c) },
    auditSetFor: () => ({ eligible: new Map() }), fedRecords: null, FEDERATION_CLOCKS, chain: 'regtest', refundKeyOf, toHex, fromHex,
    donationSetFor: () => ({ ok: true, set: { recipients: NETWORK_SET } }), takesAnyFederation, round, reserveKeyFor: async () => RESERVE_KEY, payeeReserveKeysAt,
    reserveEpochAtRound: () => 'e1', reserveEpochOf: () => 'e1', reserveKeys_: { keyOfEpoch: () => null }, orderBook: { ledger: () => ({ ok: false, why: 'not a market' }) },
    hosted: new Map(gameSet ? [[toHex(NEXTBLOCK_GAME_ID), { donationSet: gameSet }]] : []),
  };
  const payeesFor = new Function(...Object.keys(scope), `${src.slice(from, to)}\nreturn namedPayeesFor;`)(...Object.values(scope));
  settlements.payeesFor = payeesFor;
  const judgeWith = (over = {}) => createProofJudge({ committeeOf: () => ({ ok: true, committee }), coreOf: () => null, beaconOf: () => ({ ok: false }), replayRunOf: () => null,
    censusOf: () => ({ ok: true, entries: seats.map((x, i) => ({ pubkey: x.pubkey, txid: b32(0x90 + i), vout: i, advert: {} })) }), manifestOf: () => NEXTBLOCK_MANIFEST,
    clientOf: async () => ({ fees: async () => FEES }), claimRead, payeesOf: payeesFor, entriesOf: () => E,
    bodyOf: async (_input, build) => (new Set(build.claims.map((c) => namedBy.get(op(c.outpoint)).join())).size > 1 ? { ok: false, why: 'the locks name different claim keys or thresholds' } : { ok: true, bodyId: bodyHash(build.claims.map((c) => `${op(c.outpoint)}:${c.amountMsat}`), build.payouts.map((p) => [toHex(p.payoutPk), p.msat]), toHex(build.nonce)) }), ...over });

  /** The seats' own settlement of the entries `idx`: with `gifts` false no fee locks were minted; `unopened` the losers whose P nobody could open. */
  async function settle(idx = all, { fee = true, unopened = [] } = {}) {
    const g = fee ? await settlements.giftsFor(contract) : null;
    if (g) assert.equal(g.ok, true, g.why);
    const plan = lockSettlement({ roundId: RID, entries: rowsOf(idx), minScore: contract.minScore, payoutShares: rule.payoutShares, fees: FEES, contract, signerNodes,
      donationSet: { recipients: NETWORK_SET }, locks: byKey(idx, lockOf), unopened: byKey(unopened, () => 'P not opened'), ...(fee ? { feeLocks: byKey(idx, feeLockOf), gifts: g.gifts } : {}) });
    assert.equal(plan.ok, true, plan.why);
    return plan;
  }
  /** The accepted transaction of `plan`, as the stake-lock tool reads it back: seats 1..5 its named signers; `change` its outputs, `claim` its claims. */
  function accepted(plan, { txid = SETTLEMENT_TX, change = (o) => o, claim = (c) => c, over = {} } = {}) {
    const owner = new Map(E.flatMap((e) => [[op(e.stakeLockOutpoint), e], [op(e.feeLockOutpoint), e]]));
    const claims = claim(plan.claims.map((c) => ({ outpoint: c.outpoint, amountMsat: c.amountMsat, kind: c.kind })));
    const outputs = change(plan.payouts.map((p) => ({ kind: 'outgoing', claim_pk: toHex(p.payoutPk), refund_pk: toHex(p.payoutPk), amount_msat: Number(p.msat) }))).map((o, i) => ({ ...o, out_idx: i }));
    const body_id = bodyHash(claims.map((c) => `${op(c.outpoint)}:${c.amountMsat}`), outputs.map((o) => [o.refund_pk, o.amount_msat, ...(o.claim_pk === o.refund_pk ? [] : [o.claim_pk])]), toHex(plan.nonce));
    return claims.map((c) => ({ session: 4, txid, outpoint: op(c.outpoint), kind: 'claim', signers: [0, 1, 2, 3, 4], named_keys: seats.slice(0, 5).map(xhex), one_signer_set: true, body_id, agg_key: AGG, outputs,
      lock: { round_id: toHex(RID), claim_keys: namedBy.get(op(c.outpoint)), amount_msat: Number(c.amountMsat), refund_pk: toHex(refundKeyOf(owner.get(op(c.outpoint)).playerPubkey)), payment_image: c.kind === 'fee' ? { hash: '00' } : { point: '02' } }, ...over }));
  }
  /** One honest seat's timed pass over what the federation accepted, and every filed level-2 proof judged. */
  async function levelTwo(spends) {
    spendsNow = spends;
    const filed = [];
    round.fileNamedClaimProof = (_rid, who, row, _id, bytes) => { filed.push({ who: toHex(who), row, bytes }); return 1; };
    const s = new LockSettlement(round, { port, curve, payeesFor, stakeSecrets: { open: async () => ({ ok: false, why: 'not opened here' }) }, fetcher: async () => ({ ok: true }) });
    const report = await s.fileNamedClaimProofs(RID, { advertOf: (k) => adverts.get(k) || null });
    assert.equal((report.level2 || []).length, new Set(spends.map((x) => x.txid)).size, `every claim was read at level 2: ${report.refused.join('; ')}`);
    const judge = judgeWith(), verdicts = [];
    for (const f of filed.filter((x) => x.row === NAMED_ROW_PAYEE)) verdicts.push(await judge(encodeFraudProof({ evidence: f.bytes, contract: encodeRoundContract(contract) })));
    return { filed: verdicts.length, guilty: verdicts.filter((v) => v.verdict === true).length, why: report.level2.map((x) => x.why).filter(Boolean).join('; '),
      left: verdicts.map((v) => String((v.held || {}).leftMsat)), unread: report.level2.flatMap((x) => x.unread) };
  }

  /** Every run FINAL: a signed result and five FINAL signatures, each made once. */
  const signed = new Map(), once = (key, make) => { if (!signed.has(key)) signed.set(key, make()); return signed.get(key); };
  const finalOf = (i, [outcome, score] = outcomes[i], by = signers[i] || seats.slice(0, 5)) => {
    const body = { roundId: RID, playerPubkey: E[i].playerPubkey, outcome, score, transcriptHash: b32(0x44 + i), simCoreHash: b32(1), nodePubkey: committee[0] };
    return { entry: E[i], signedResult: joinSignedResult(encodePlayerResult(body), schnorr.sign(resultId(body), seats[0].secret)),
      finalSigs: by.map((s) => once(`${i}:${outcome}:${score}:${xhex(s)}`, () => signFinalSig({ roundId: RID, entryId: EID[i], runId: runOf(body), signerPubkey: s.pubkey, signedAtMs: finalAfterMs + 1n }, (d) => schnorr.sign(d, s.secret)))) };
  };
  /** A table over the entries `idx`, made from `plan`, whose payouts `lines` may change: whoever files it, nobody signed it. */
  function tableOf(plan, idx, lines = (p) => p) {
    const f = computePayoutTable({ roundId: RID, entries: rowsOf(idx), minScore: contract.minScore, payoutShares: rule.payoutShares, protocolVersion: 40 });
    const ids = byKey(all, (i) => EID[i]), built = planTableBuild(plan, (c) => ids.get(toHex(c.pubkey)));
    return { roundId: RID, claimPk: new Uint8Array(33), nonce: built.nonce, claims: built.claims, payouts: lines(built.payouts),
      rows: f.activated.map((e, k) => ({ entryId: e.entryId, pubkey: e.pubkey, amountMsat: f.table[k].amountMsat, outcome: e.outcome, score: e.score })) };
  }
  /** The judge's word on a row (a) proof against seat 2 that shows `table` over the entries `idx`, the federation having accepted `spends`; `moreFinals` [entry, result, signers] beside their own. */
  async function levelOne(table, idx, spends, { txid = SETTLEMENT_TX, moreFinals = [], ...over } = {}) {
    spendsNow = spends;
    const proof = namedClaimProofBody({ row: NAMED_ROW_OFF_TABLE, roundId: RID, accused: committee[1], spendTxid: txid, tableId: settlementTableId(table), advert: adverts.get(xhex(seats[1])) });
    const record = joinNamedClaimEvidence(encodeSlashProof(proof), { row: NAMED_ROW_OFF_TABLE, config: Uint8Array.from([9]), firstSession: 3, sessions: [Uint8Array.from([1]), Uint8Array.from([2])],
      table: encodeSettlementTable(table), entries: idx.map((i) => E[i]), preimages: idx.map((i) => ({ entryId: EID[i], preimage: b32(0x11 + i) })), finals: [...idx.map((i) => finalOf(i)), ...moreFinals.map((x) => finalOf(...x))] });
    return judgeWith(over)(encodeFraudProof({ evidence: record, contract: encodeRoundContract(contract) }));
  }
  const late = async (i, main) => {
    const g = await settlements.giftsFor(contract);
    const plan = lateLockSettlement({ roundId: RID, entryId: EID[i], entry: rowsOf([i])[0], lock: lockOf(i), feeLock: feeLockOf(i), shares: main.stakeShares, winnerLocks: byKey(all, lockOf), fees: FEES, signerNodes, contract, gifts: g.gifts });
    assert.equal(plan.ok, true, plan.why);
    return plan;
  };
  return { E, all, settle, accepted, levelTwo, tableOf, levelOne, late, refund: (i) => toHex(refundKeyOf(E[i].playerPubkey)) };
}

const HONEST = { filed: 0, guilty: 0, why: '', left: [], unread: [] };
const to = (key) => ({ claim_pk: toHex(key), refund_pk: toHex(key) });
const paidTo = (key) => (o) => o.refund_pk === (typeof key === 'string' ? key : toHex(key));

// ---- LEVEL 2: who is paid

test('#6609 a game with its own developer key: the played round\'s settlement pays it, and none of its signers is filed or held', async () => {
  const r = roundOf([WON, LOST]);
  const plan = await r.settle();
  assert.ok(plan.payouts.some((p) => toHex(p.payoutPk) === toHex(GAME_SET[0].recipientPk)), 'the settlement pays the game\'s own key');
  assert.deepEqual(await r.levelTwo(r.accepted(plan)), HONEST);
});

test('#6609 the signers stay guilty who pay a stranger the developers\' part, or the game\'s key more than that part', async () => {
  const r = roundOf([WON, LOST]);
  const plan = await r.settle(), dev = GAME_SET[0].recipientPk;
  const stranger = await r.levelTwo(r.accepted(plan, { change: (o) => o.map((x) => (paidTo(dev)(x) ? { ...x, ...to(STRANGER) } : x)) }));
  assert.deepEqual([stranger.filed, stranger.guilty], [4, 4]);
  assert.match(stranger.why, /a key the round may not pay/);
  // the winner's payout to the game's key: a key on the list, far over its part of the fee locks
  const won = Number(plan.payouts.find((p) => p.kind === 'qualifier').msat);
  const taken = await r.levelTwo(r.accepted(plan, { change: (o) => o.map((x) => (paidTo(r.refund(0))(x) ? { ...x, ...to(dev) } : x)) }));
  assert.deepEqual([taken.filed, taken.guilty], [4, 4]);
  // (no winner is paid in it, so a walk-away's remainder counts for it too: the bound is the loosest that holds)
  const [, paid, most] = /are paid (\d+) msat, and the developers' part of the fee locks .*give them at most (\d+)/.exec(taken.why);
  assert.ok(Number(paid) >= won && taken.left.every((x) => x === String(paid - most)), `what left the round is what they got above it: ${taken.left[0]}`);
  // half of it, the winner paid the rest: no remainder room beside a winner
  const half = await r.levelTwo(r.accepted(plan, { change: (o) => [...o.map((x) => (paidTo(r.refund(0))(x) ? { ...x, amount_msat: x.amount_msat - 40000 } : x)), { kind: 'outgoing', ...to(dev), amount_msat: 40000 }] }));
  assert.deepEqual([half.filed, half.guilty], [4, 4]);
  assert.match(half.why, /the developers' part of the fee locks gives them at most 8000/);
});

test('#6609 a seat that does not know the game\'s keys leaves them unread, and files nothing', async () => {
  const r = roundOf([WON, LOST]);
  const blind = roundOf([WON, LOST], { gameSet: null });
  const said = await blind.levelTwo(r.accepted(await r.settle()));
  assert.deepEqual([said.filed, said.guilty], [0, 0]);
  assert.equal(said.unread.length, 1);
  // nor where the game's key is a losing player's too, in a round nobody won: the seats' shares are not over a cap for a key this seat cannot read
  const dev = xonly(0x52), own = { keys: { 1: dev } };
  const walked = roundOf([WALKED, LOST], { ...own, gameSet: oneKey(refundKeyOf(dev), 'author') });
  const blinder = await roundOf([WALKED, LOST], { ...own, gameSet: null }).levelTwo(walked.accepted(await walked.settle()));
  assert.deepEqual([blinder.filed, blinder.guilty, blinder.unread.length], [0, 0, 1]);
});

test('#6641 a walk-away nobody wins over, with fee locks: the donation sets get its 25 % and the developers\' part, and no signer is held', async () => {
  for (const gameSet of [NETWORK_SET, GAME_SET]) for (const outcomes of [[WALKED], [WALKED, LOST], [WALKED, WALKED, LOST]]) {
    const r = roundOf(outcomes, { gameSet });
    const plan = await r.settle();
    assert.ok(plan.remainder && plan.feeClaims.length === outcomes.length, 'one transaction claims the walk-away\'s stake and every fee lock');
    assert.deepEqual(await r.levelTwo(r.accepted(plan)), HONEST);
  }
});

// AN ATTESTED MARKET THAT IS NO TWO-OUTCOME BOOK (kanban #6641 F1): no book's ledger names its rates or its game's keys, and giftsFor answers no gifts for it
async function threeWay({ hosts = true, manifestHosted = true, sides = ['home', 'draw', 'away'], sites = {}, audited = false } = {}) {
  const gameId = b32(0x77), c = { ...contract, gameId, marketKind: 'pool', configHash: b32(0), simCoreHash: b32(0) }, rid = roundIdOf(c);
  const manifest = { gameName: 'three-way', resultType: 2, outcomes: sides, marketTerms: { nodeFeeBps: 50, donationBps: 50 } };
  const E = [0, 1, 2].map((i) => ({ entryId: toHex(b32(0x81 + i)), pubkey: xonly(0x61 + i), stakeMsat: 1000000n, feeMsat: 10000n, donationMsat: 0n, feePreimage: b32(0x21 + i), ...(sites[i] ? { frontendPk: sites[i] } : {}) }));
  const by = (f) => new Map(E.map((e, i) => [toHex(e.pubkey), f(e, i)]));
  const out = (i, o) => ({ txid: b32(0x31 + i), outIdx: o });
  const locks = by((e, i) => ({ outpoint: out(i, 0n), amountMsat: netStakeMsat(e), refundPk: refundKeyOf(e.pubkey) }));
  const feeLocks = by((e, i) => ({ outpoint: out(i, 1n), amountMsat: e.feeMsat, preimage: e.feePreimage }));
  const signerNodes = { gameVerify: committee, settlement: committee, ...(audited ? { auditReserveKey: RESERVE_KEY } : {}) };
  const plan = attestedLockSettlement({ roundId: rid, table: { rows: E.map((e, i) => ({ entryId: e.entryId, won: i === 0, netMsat: netStakeMsat(e), payoutMsat: i === 0 ? 3n * netStakeMsat(e) : 0n })) }, entries: E, locks, feeLocks, fees: FEES,
    signerNodes, contract: c, feeBps: 50, donation: { recipients: { network: NETWORK_SET, game: GAME_SET } } });
  assert.equal(plan.ok, true, plan.why);
  const round = { plugins: new Map([[toHex(gameId), { gameId, manifest }]]), entriesOf: () => E.map((entry) => ({ entryId: fromHex(entry.entryId), entry })), ...unwritten };
  const settlements = new LockSettlement(round, { curve, donationTargetFor: () => ({ ok: true, target: { network: NETWORK_SET, game: GAME_SET } }), reserveKeyFor: async () => RESERVE_KEY });
  assert.deepEqual(await settlements.giftsFor(c), { ok: true, gifts: null }, 'the settlement reads no gifts for a market');
  const src = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
  const from = src.indexOf('const namedPayeesFor = async (contract, rid) => {'), to = src.indexOf('settlements.payeesFor = namedPayeesFor;');
  const scope = {
    settlements: { signerNodesFor: () => signerNodes, portForFederation: async () => ({ fees: async () => FEES }), giftsFor: (x) => settlements.giftsFor(x), feesFor: null },
    auditSetFor: () => ({ eligible: new Map() }), fedRecords: null, FEDERATION_CLOCKS, chain: 'regtest', refundKeyOf, toHex, fromHex,
    donationSetFor: () => ({ ok: true, set: { recipients: NETWORK_SET } }), takesAnyFederation, round, reserveKeyFor: async () => RESERVE_KEY, payeeReserveKeysAt,
    reserveEpochAtRound: () => 'e1', reserveEpochOf: () => 'e1', reserveKeys_: { keyOfEpoch: () => null }, orderBook: { ledger: () => ({ ok: false, why: 'the order book trades a two-outcome market (Up / Down)' }) },
    hosted: new Map(hosts ? [[toHex(gameId), { donationSet: GAME_SET, ...(manifestHosted ? { manifest } : {}) }]] : []),
    marketRates, donationInFee, marketOfRound, feesFor: () => null,
  };
  const payees = await new Function(...Object.keys(scope), `${src.slice(from, to)}\nreturn namedPayeesFor;`)(...Object.values(scope))(c, rid);
  const outputs = plan.payouts.map((p, i) => ({ kind: 'outgoing', claim_pk: toHex(p.payoutPk), refund_pk: toHex(p.payoutPk), amount_msat: Number(p.msat), out_idx: i }));
  const spends = plan.claims.map((x) => ({ outputs, agg_key: AGG, lock: { amount_msat: Number(x.amountMsat), refund_pk: toHex(refundKeyOf(x.pubkey || E[0].pubkey)), payment_image: x.kind === 'fee' ? { hash: '00' } : { point: '02' } } }));
  const entryKeys = new Set(E.map((e) => toHex(refundKeyOf(e.pubkey))));
  const keys = Object.keys(sites).length ? { players: entryKeys, sites: new Set(Object.values(sites).map((k) => toHex(k))) } : entryKeys;
  const feesHeld = plan.claims.filter((x) => x.kind === 'fee').reduce((s, x) => s + Number(x.amountMsat), 0);
  return { payees, plan, outputs, feesHeld, said: (change = (o) => o) => claimPayees({ spends: spends.map((s) => ({ ...s, outputs: change(s.outputs) })), entryKeys: keys, payees }) };
}

test('#6641 an honest settlement of a three-outcome market, its donation share paid from the fee locks, is not an off-table claim', async () => {
  const r = await threeWay();
  assert.ok(r.outputs.some((o) => o.refund_pk === toHex(GAME_SET[0].recipientPk)), 'the settlement pays the game\'s own key');
  assert.deepEqual(r.said(), { false: false, unread: [] }, r.said().why);
  // a stranger paid the game's share stays false
  const bad = r.said((o) => o.map((x) => (x.refund_pk === toHex(GAME_SET[0].recipientPk) ? { ...x, claim_pk: toHex(STRANGER), refund_pk: toHex(STRANGER) } : x)));
  assert.equal(bad.false, true);
});

test('#6641 the signers of a three-outcome market stay guilty who pay the losers\' stakes to the market\'s donation keys', async () => {
  const r = await threeWay();
  const dev = GAME_SET[0].recipientPk, winner = toHex(refundKeyOf(xonly(0x61)));
  // under half of the pot, taken from the winner: the donation of a pool market is its fee locks' alone
  const taken = 900000;
  assert.ok(r.outputs.some((o) => o.refund_pk === winner && o.amount_msat > taken));
  const said = r.said((o) => [...o.map((x) => (x.refund_pk === winner ? { ...x, amount_msat: x.amount_msat - taken } : x)), { kind: 'outgoing', ...to(dev), amount_msat: taken, out_idx: o.length }]);
  assert.equal(said.false, true, 'the losers\' stakes left the round as donation');
});

test('#6641 a three-outcome market nobody won has no walk-away remainder: a seat paid the losers\' stakes is off the table', async () => {
  const r = await threeWay();
  const winner = toHex(refundKeyOf(xonly(0x61))), seat = refundKeyOf(committee[2]);
  assert.ok(r.payees.nodeKeys.has(toHex(seat)));
  // no player is paid, and under 75 % of the pot goes to a seat: a game round's walk-away would give the seats that, a pool market never
  assert.ok(r.outputs.some((o) => o.refund_pk === winner && o.amount_msat > 1400000));
  const said = r.said((o) => o.map((x) => (x.refund_pk === winner ? { ...x, amount_msat: 1400000, ...to(seat) } : x)));
  assert.equal(said.false, true, 'the losers\' stakes left the round in the node row');
  assert.match(said.why, /node row/);
});

// ALL THAT IS NOT THE WINNERS' FITS IN THE FEE LOCKS (#6641): `moved` takes msat off the winner's line and pays it to each [key, msat] of `to_`
const WINNER = () => toHex(refundKeyOf(xonly(0x61)));
const moved = (to_) => (o) => [...o.map((x) => (x.refund_pk === WINNER() ? { ...x, amount_msat: x.amount_msat - to_.reduce((s, [, m]) => s + m, 0) } : x)),
  ...to_.map(([key, m], i) => ({ kind: 'outgoing', ...to(key), amount_msat: m, out_idx: o.length + i }))];
const paid = (r, key) => r.outputs.filter(paidTo(key)).reduce((s, o) => s + o.amount_msat, 0);
const WEBSITE = point(0x55);
const EXCESS = /more than the fee locks/;

test('#6641 a three-outcome market\'s node row and donation together stay within its fee locks, not each within them', async () => {
  const r = await threeWay();
  const seat = refundKeyOf(committee[2]), dev = GAME_SET[0].recipientPk;
  const nodes = r.outputs.filter((o) => r.payees.nodeKeys.has(o.refund_pk)).reduce((s, o) => s + o.amount_msat, 0);
  const donated = paid(r, NETWORK_SET[0].recipientPk) + paid(r, dev);
  const said = r.said(moved([[seat, r.feesHeld - nodes], [dev, r.feesHeld - donated]]));
  assert.equal(said.false, true, 'the node row and the donation each hold the whole fee: the losers\' stakes paid one of them');
  assert.match(said.why, EXCESS);
});

test('#6641 the signers of a three-outcome market stay guilty who pay the losers\' stakes to a website of one entry', async () => {
  const r = await threeWay({ sites: { 1: WEBSITE } });
  assert.ok(paid(r, WEBSITE) > 0, 'the settlement pays the website');
  const said = r.said(moved([[WEBSITE, 900000]]));
  assert.equal(said.false, true, 'the losers\' stakes left the round as a website\'s share');
  assert.match(said.why, EXCESS);
});

test('#6641 the signers of a three-outcome market stay guilty who pay the losers\' stakes to the reserves', async () => {
  const r = await threeWay();
  assert.ok(r.payees.reserveKeys.has(toHex(RESERVE_KEY)));
  const said = r.said(moved([[RESERVE_KEY, 900000]]));
  assert.equal(said.false, true, 'the losers\' stakes left the round to the reserves');
  assert.match(said.why, EXCESS);
});

test('#6641 the signers of a three-outcome market stay guilty who pay the losers\' stakes to the signer set\'s own key', async () => {
  const r = await threeWay();
  const own = fromHex(`02${AGG}`);
  const said = r.said(moved([[own, 900000]]));
  assert.equal(said.false, true, 'the losers\' stakes stayed with the signer set');
  assert.match(said.why, EXCESS);
});

test('#6641 the signers of a three-outcome market stay guilty who send the losers\' stakes away with the signer set\'s key only as the way back', async () => {
  const r = await threeWay();
  const said = r.said((o) => moved([[STRANGER, 900000]])(o).map((x) => (x.refund_pk === toHex(STRANGER) ? { ...x, refund_pk: `02${AGG}` } : x)));
  assert.equal(said.false, true, 'the losers\' stakes left the round as a send');
  assert.match(said.why, EXCESS);
});

test('#6641 an honest three-outcome settlement with a website and the reserves\' part keeps all but the winner\'s within its fee locks', async () => {
  const r = await threeWay({ sites: { 0: WEBSITE, 1: WEBSITE }, audited: true });
  assert.ok(paid(r, WINNER()) > 0 && paid(r, WEBSITE) > 0 && paid(r, RESERVE_KEY) > 0, 'a winner, a website and the reserves are paid');
  assert.equal(r.outputs.filter((o) => o.refund_pk.slice(2) === AGG).length, 0);
  assert.ok(r.outputs.filter((o) => o.refund_pk !== WINNER()).reduce((s, o) => s + o.amount_msat, 0) <= r.feesHeld);
  assert.deepEqual(r.said(), { false: false, unread: [] }, r.said().why);
});

test('#6641 with the reserve key unread, a three-outcome market\'s stakes paid to a website or left with the signer set are unread, never clean', async () => {
  for (const to of [WEBSITE, fromHex(`02${AGG}`)]) {
    const r = await threeWay({ sites: { 1: WEBSITE } });
    r.payees.reserveKeys = null;
    const said = r.said(moved([[to, 900000]]));
    assert.equal(said.false, false, said.why);
    assert.match(said.unread.join(' '), /cannot be judged/);
  }
});

test('#6641 only a market of three or more outcomes is read as a pool here: two may be a book whose ledger this seat does not read', async () => {
  assert.equal((await threeWay()).payees.market.pool, true);
  assert.equal((await threeWay({ sides: ['up', 'down'] })).payees.market.pool, false);
});

test('#6641 a seat that cannot read a market\'s game keys or rates leaves them unread, and calls nothing false', async () => {
  for (const how of [{ hosts: false }, { manifestHosted: false }]) {
    const r = await threeWay(how);
    assert.equal(r.payees.gameDonationKeys, null, JSON.stringify(how));
    assert.equal(r.said().false, false, r.said().why);
  }
});

test('#6641 the signers stay guilty who pay the donation set more than both parts, or the seats more than theirs', async () => {
  const r = roundOf([WALKED, LOST]);
  const plan = await r.settle();
  const some = 5000, seat = refundKeyOf(committee[2]);
  const more = (key) => (o) => { const at = o.findIndex(paidTo(key)); assert.ok(at >= 0); return o.map((x, i) => (i === at ? { ...x, amount_msat: x.amount_msat + some } : x)); };
  const donated = await r.levelTwo(r.accepted(plan, { change: more(NETWORK_SET[0].recipientPk) }));
  assert.deepEqual([donated.filed, donated.guilty], [4, 4]);
  assert.match(donated.why, /and a walk-away's remainder give them at most/);
  const seated = await r.levelTwo(r.accepted(plan, { change: (o) => [...o, { kind: 'outgoing', ...to(seat), amount_msat: 20000 }] }));
  assert.deepEqual([seated.filed, seated.guilty], [4, 4]);
  assert.match(seated.why, /the node row is paid/);
});

test('#6700 a walk-away round where a player\'s key is a seat\'s, a donation recipient\'s or a website\'s: its settlement holds nothing against its signers', async () => {
  const dev = xonly(0x52);
  for (const [name, outcomes, over] of [
    ['a seat walks away under its node key', [WALKED, LOST], { keys: { 0: committee[6] } }],
    ['a seat loses under its node key', [WALKED, LOST], { keys: { 1: committee[6] } }],
    ['the game\'s developer key is a losing player\'s', [WALKED, LOST], { keys: { 1: dev }, gameSet: oneKey(refundKeyOf(dev), 'author') }],
    ['the website\'s key is a losing player\'s', [WALKED, LOST], { keys: { 1: dev }, sites: { 0: refundKeyOf(dev) } }],
  ]) {
    const r = roundOf(outcomes, over);
    const plan = await r.settle();
    assert.ok(plan.remainder, name);
    assert.deepEqual(await r.levelTwo(r.accepted(plan)), HONEST, name);
    // and without fee locks, the remainder alone
    if (!over.sites) assert.deepEqual(await r.levelTwo(r.accepted(await r.settle(r.all, { fee: false }))), HONEST, `${name}, no fee locks`);
  }
});

test('#6700 the signers stay guilty who pay that seat more than the node row holds in either reading', async () => {
  // the seat's own key is a player's: read as the player's, the others' shares have no remainder room; read as the seat's, the row is over
  const r = roundOf([WALKED, LOST], { keys: { 0: committee[6] } });
  const plan = await r.settle();
  const gives = await r.levelTwo(r.accepted(plan, { change: (o) => o.map((x) => (paidTo(refundKeyOf(committee[6]))(x) && x.amount_msat > 5000 ? { ...x, amount_msat: x.amount_msat + 20000 } : x)) }));
  assert.deepEqual([gives.filed, gives.guilty], [4, 4]);
  assert.match(gives.why, /the node row is paid/);
});

// ---- LEVEL 1: the shown table is the filer's word

const PLAYED = [WON, SECOND, LOST, ['FORFEIT', 0]];

test('#6225 the round\'s own settlement against the table it was built from is the rebuild of it', async () => {
  const r = roundOf(PLAYED), plan = await r.settle();
  const said = await r.levelOne(r.tableOf(plan, r.all), r.all, r.accepted(plan));
  assert.equal(said.verdict, false, said.why);
  assert.match(said.why, /is the rebuild of the correct table/);
});

test('#6225 a table nobody signed - another key in a fee line, an entry of the round left out - makes no signer of the round\'s settlement guilty', async () => {
  const r = roundOf(PLAYED), plan = await r.settle(), honest = r.accepted(plan);
  const seat = toHex(refundKeyOf(committee[0]));
  const said = await r.levelOne(r.tableOf(plan, r.all, (ps) => ps.map((p) => (toHex(p.payoutPk) === seat ? { ...p, payoutPk: STRANGER } : p))), r.all, honest);
  assert.equal(said.verdict, false, said.why);
  assert.match(said.why, /no FINAL shows it false/);
  // a judge that cannot read who else the round pays says so, and holds nobody
  const blind = await r.levelOne(r.tableOf(plan, r.all, (ps) => ps.map((p) => (toHex(p.payoutPk) === seat ? { ...p, payoutPk: STRANGER } : p))), r.all, honest, { payeesOf: async () => null });
  assert.equal(blind.verdict, undefined, blind.why);
  for (const some of [[0, 1, 2], [0, 1, 3], [0, 2, 3], [1, 2, 3]]) {
    const less = await r.levelOne(r.tableOf(await r.settle(some), some), some, honest);
    assert.equal(less.verdict, undefined, `${some}: ${less.why}`);
    assert.match(less.why, /whose entry is not shown FINAL/);
  }
});

test('#6225 what the seats may leave out of a settlement makes them not guilty: a lost entry\'s lock that did not open, an entry in its re-run window, the late one settled alone', async () => {
  const r = roundOf(PLAYED), whole = r.tableOf(await r.settle(), r.all);
  const unopened = await r.levelOne(whole, r.all, r.accepted(await r.settle(r.all, { unopened: [2] })));
  assert.equal(unopened.verdict, false, unopened.why);
  // the second qualifier left out: cannot be told from one still in its window
  const without = await r.levelOne(whole, r.all, r.accepted(await r.settle([0, 2, 3])));
  assert.equal(without.verdict, undefined, without.why);
  assert.match(without.why, /re-run window/);
  // a lost entry left out, then settled in its own transaction by the shares of the first
  const main = await r.settle([0, 1, 2]), after = await r.late(3, main);
  const both = [...r.accepted(main), ...r.accepted(after, { txid: LATE_TX })];
  for (const txid of [SETTLEMENT_TX, LATE_TX]) { const said = await r.levelOne(whole, r.all, both, { txid }); assert.equal(said.verdict, false, `${txid.slice(0, 2)}: ${said.why}`); }
  // the first settlement not among the sessions shown: cannot be read
  const alone = await r.levelOne(whole, r.all, r.accepted(after, { txid: LATE_TX }), { txid: LATE_TX });
  assert.equal(alone.verdict, undefined, alone.why);
});

test('#6225 the same without fee locks: the settlement and the late one are read by whom they pay', async () => {
  const r = roundOf(PLAYED), whole = r.tableOf(await r.settle(), r.all);
  const said = await r.levelOne(whole, r.all, r.accepted(await r.settle(r.all, { fee: false })));
  assert.equal(said.verdict, false, said.why);
  const one = await r.levelOne(whole, r.all, r.accepted(await r.settle([0, 1, 2], { fee: false })));
  assert.equal(one.verdict, false, one.why);
  // the winner left out, the second one paid as the only one: cannot be told from a winner still in his window; a stranger paid in his place is false
  const second = await r.settle([1, 2, 3], { fee: false });
  const without = await r.levelOne(whole, r.all, r.accepted(second));
  assert.equal(without.verdict, undefined, without.why);
  const stranger = await r.levelOne(whole, r.all, r.accepted(second, { change: (o) => o.map((x) => ({ ...x, ...to(STRANGER) })) }));
  assert.equal(stranger.verdict, true, stranger.why);
});

test('#6225 a seat plays its own round: what it wins and what it is paid as a seat are told apart', async () => {
  const r = roundOf(PLAYED, { keys: { 0: committee[6] } }), plan = await r.settle();
  const table = r.tableOf(plan, r.all, (ps) => ps.map((p) => (toHex(p.payoutPk) === toHex(RESERVE_KEY) ? { ...p, payoutPk: STRANGER } : p)));
  const said = await r.levelOne(table, r.all, r.accepted(plan));
  assert.equal(said.verdict, false, said.why);
});

test('#6225 the signers of a truly false settlement stay guilty, each way', async () => {
  const r = roundOf(PLAYED), plan = await r.settle(), whole = r.tableOf(plan, r.all);
  const first = paidTo(r.refund(0));
  const swap = (is, f) => ({ change: (o) => o.map((x) => (is(x) ? f(x) : x)) });
  const stake = (i) => ({ outpoint: r.E[i].stakeLockOutpoint, amountMsat: 90000n, kind: 'stake' });
  const cases = [
    ['the winner\'s payout to a stranger', swap(first, (x) => ({ ...x, ...to(STRANGER) })), /pay .* and it does not/],
    ['the winner paid one msat less', swap(first, (x) => ({ ...x, amount_msat: x.amount_msat - 1 })), /pay .* and it does not/],
    ['the winner paid by a contract somebody else claims', swap(first, (x) => ({ ...x, claim_pk: toHex(STRANGER) })), /pay .* and it does not/],
    ['the winner\'s payout to the other qualifier', swap(first, (x) => ({ ...x, ...to(refundKeyOf(r.E[1].playerPubkey)) })), /pay .* and it does not/],
    ['a lost player paid', { change: (o) => [...o, { kind: 'outgoing', ...to(refundKeyOf(r.E[2].playerPubkey)), amount_msat: 1000 }] }, /a player it owes nothing/],
    ['a seat\'s fee share to a stranger', swap(paidTo(refundKeyOf(committee[0])), (x) => ({ ...x, ...to(STRANGER) })), /a key the round may not pay/],
    ['the reserves\' part to a seat, over the fee locks', { change: (o) => [...o, { kind: 'outgoing', ...to(refundKeyOf(committee[0])), amount_msat: 40000 }] }, /the node row is paid/],
    ['a qualifier\'s stake claimed', { claim: (c) => [...c, stake(1)] }, /qualified and its stake lock is claimed/],
    ['its claims name different signer sets', { over: { one_signer_set: false, body_id: null } }, /different signer sets/],
  ];
  for (const [name, how, why] of cases) {
    const said = await r.levelOne(whole, r.all, r.accepted(plan, how));
    assert.equal(said.verdict, true, `${name}: ${said.why}`);
    assert.match(said.why, why, name);
  }
  // what the FINALs decide is held at a judge that reads no payees too
  const blind = await r.levelOne(whole, r.all, r.accepted(plan, cases[0][1]), { payeesOf: async () => null });
  assert.equal(blind.verdict, true, blind.why);
});

test('#6225 the signers stay guilty who take a lost stake nobody won, or a late one from the winners', async () => {
  const none = roundOf([WALKED, LOST]), plan = await none.settle();
  // (a table of a round nobody won pays the walk-away's remainder; its own rows are F's)
  const said = await none.levelOne(none.tableOf(plan, none.all), none.all, none.accepted(plan, { claim: (c) => [...c, { outpoint: none.E[1].stakeLockOutpoint, amountMsat: 90000n, kind: 'stake' }] }));
  assert.equal(said.verdict, true, said.why);
  assert.match(said.why, /nobody it settles qualified/);
  // one lost entry, no fee locks: nothing says it was settled late when none of the round's winners is paid
  const two = roundOf([WON, LOST]), bare = await two.settle(two.all, { fee: false });
  const gone = await two.levelOne(two.tableOf(await two.settle(), two.all), two.all, two.accepted(bare, { change: (o) => o.map((x) => ({ ...x, ...to(STRANGER) })) }));
  assert.equal(gone.verdict, true, gone.why);
  const r = roundOf(PLAYED), whole = r.tableOf(await r.settle(), r.all), main = await r.settle([0, 1, 3]), after = await r.late(2, main);
  const both = [...r.accepted(main), ...r.accepted(after, { txid: LATE_TX, change: (o) => o.map((x) => (paidTo(r.refund(0))(x) ? { ...x, ...to(STRANGER) } : x)) })];
  const late = await r.levelOne(whole, r.all, both, { txid: LATE_TX });
  assert.equal(late.verdict, true, late.why);
});

const people = (from, n) => Array.from({ length: n }, (_, i) => { const secret = b32(from + i); return { secret, pubkey: schnorr.getPublicKey(secret) }; }), keysOf = (list) => list.map((x) => x.pubkey);
const spares = people(0x48, 2), outsiders = people(0x55, 7), drawn = [...committee, ...keysOf(spares)];   // two drawn who never sat, and seven keys of one stranger
const byNine = { committeeOf: () => ({ ok: true, committee: drawn }) };
const steal = (r) => ({ claim: (c) => [...c, { outpoint: r.E[0].stakeLockOutpoint, amountMsat: 90000n, kind: 'stake' }] });   // a winner's stake
const divert = (r) => ({ change: (o) => o.map((x) => (paidTo(r.refund(0))(x) ? { ...x, ...to(STRANGER) } : x)) });          // a winner's pay
const naming = (keys) => (s) => ({ ...s, lock: { ...s.lock, claim_keys: keys.map(toHex) } });
/** The verdicts of the judge, and of one that counts every node drawn: as before #7761, and as this one does over locks that name them all. */
const twoJudges = async (r, table, idx, spends, moreFinals = []) => [await r.levelOne(table, idx, spends, { ...byNine, moreFinals }), await r.levelOne(table, idx, spends.map(naming(drawn)), { ...byNine, moreFinals })];

test('#7761 guilty only by the FINALs of all drawn and by those of the seats that the claim\'s own locks name: no attacker convicts an honest seat, and the five stay guilty', async () => {
  const FIVE = [...committee.slice(1, 6), ...keysOf(spares)], mixed = [...seats.slice(0, 3), ...spares];
  const onlyStake = (r) => ({ claim: () => [{ outpoint: r.E[0].stakeLockOutpoint, amountMsat: 90000n, kind: 'stake' }] });
  const beside = (claim_keys, over = {}) => (spends) => { const x = { ...spends[0], outpoint: `${'ee'.repeat(32)}:0`, lock: { ...spends[0].lock, claim_keys: claim_keys.map(toHex), ...over } }; return [x, ...spends]; };
  const own2 = { lockSeats: { 2: FIVE } }, short = [0, 1, 3], otherRound = { round_id: 'ab'.repeat(32) };
  const every = { signers: Object.fromEntries([0, 1, 2, 3, 4].map((i) => [i, mixed])) };
  // entry 4 is the stranger's, signed FINAL by the stranger's own keys; `fee(i)` a player's fee lock named as its own
  const stranger = (fields = {}, lockSeats = outsiders) => ({ fields: { 4: fields }, lockSeats: { 4: keysOf(lockSeats) }, signers: { 4: outsiders.slice(0, 5) } });
  const lockOfPlayer = (i, outIdx) => ({ txid: b32(0x31 + i), outIdx }), fee = (i) => ({ feeLockOutpoint: lockOfPlayer(i, 1n), feePreimage: b32(0x21 + i) });
  const real = [0, 1, 2, 3], all5 = [...real, 4], forged = { lockSeats: Object.fromEntries(real.map((i) => [i, [committee[1], ...keysOf(outsiders).slice(1)]])), signers: Object.fromEntries(real.map((i) => [i, outsiders.slice(1, 6)])) };
  // three who sat, two who never did and the guardians, whose locks name the three, the accused and strangers
  const three = [0, 2, 3].map((i) => seats[i]), joined = { lockSeats: Object.fromEntries(real.map((i) => [i, keysOf([seats[1], ...three, ...outsiders.slice(0, 3)])])), signers: Object.fromEntries(real.map((i) => [i, [...three, ...spares, ...outsiders.slice(0, 2)]])) };
  for (const [name, verdict, { more = [], opts, how = () => ({}), settled = real, shown = settled, also = (x) => x }] of [
    ['five who sat steal a winner\'s stake', true, { how: steal }],
    ['five who sat pay a winner\'s money to a stranger', true, { how: divert }],
    ['the round\'s own settlement', false, {}],
    ['five with an entry of their own, whose lock names two who never sat, steal', false, { opts: own2, how: steal }],   // no honest seat lets that entry into its table
    ['five with an entry of their own pay a stranger', false, { opts: own2, how: divert }],
    ['five with an entry of their own steal, that entry not in the table', true, { opts: own2, how: steal, shown: short }],
    ['five with an entry of their own pay a stranger, that entry not in the table', undefined, { opts: own2, how: divert, shown: short }],
    ['five hold back the FINALs of an entry and pay a stranger', undefined, { how: divert, shown: short }],
    ['an honest settlement in a round with such an entry', false, { opts: own2 }],
    ['five spend a lock beside the table that names others, and steal', true, { how: steal, also: beside(FIVE) }],
    ['five spend a lock beside the table that names others, and steal, and one lock of the claim is not read (#6641)', undefined, { how: steal, also: (x) => [...beside(FIVE)(x), { ...x[0], outpoint: `${'0e'.repeat(32)}:0`, lock: null, named_keys: null }] }],
    ['five spend a lock beside the table that names others, and pay a stranger', undefined, { how: divert, also: beside(FIVE) }],
    ['five spend a lock beside the table that names the seats, and pay a stranger', undefined, { how: divert, also: beside(committee) }],
    ['five spend a lock of another round too, and steal', true, { how: steal, also: beside(FIVE, otherRound) }],
    ['five spend a lock of another round too, and pay a stranger', true, { how: divert, also: beside(FIVE, otherRound) }],
    ['an honest settlement and a lock of another round in one claim', false, { also: beside(committee, otherRound) }],
    ['five take only a lock that the table does not claim', false, { how: onlyStake }],   // read by whom it pays (level 2)
    ['three who sat and two who never did sign other FINALs: the accused is honest', false, { opts: every, how: steal }],
    ['three who sat and two who never did, and an entry whose lock names the two', false, { opts: { ...every, lockSeats: { 2: [...committee.slice(0, 3), ...FIVE.slice(1, 3), ...keysOf(spares)] } }, how: steal }],
    ['the guardians write the claim and locks that name the accused and six keys of their own, which sign the FINALs', false, { opts: forged, how: divert }],
    ['three who sat, two who never did and the guardians, whose locks name the three and strangers: neither count may borrow from the other', false, { opts: joined, how: divert }],
    ['a stranger\'s winner on locks of its own, beside the round\'s entries', false, { more: [WON], opts: stranger(), shown: all5 }],
    ['a stranger\'s winner alone, with a player\'s fee lock', false, { more: [WON], opts: stranger(fee(0)), shown: [4] }],
    ['a stranger\'s winner with a player\'s fee lock, beside the others', false, { more: [WON], opts: stranger(fee(0)), shown: [1, 2, 3, 4] }],
    ['a stranger\'s winner on a lock that names the seats, with a player\'s fee lock', false, { more: [WON], opts: stranger(fee(0), seats), shown: [1, 2, 3, 4] }],
    ['a stranger\'s walk-away with a player\'s stake lock', false, { more: [WALKED], opts: stranger({ stakeLockOutpoint: lockOfPlayer(0, 0n), stakePoint: point(0x11) }), shown: [4] }],
    ['a stranger\'s loser with a player\'s fee lock, beside the winners', false, { more: [LOST], opts: stranger(fee(3)), shown: [0, 1, 2, 4] }],
  ]) {
    const r = roundOf([...PLAYED, ...more], opts), spends = also(r.accepted(await r.settle(settled), how(r)));
    const [said, before] = await twoJudges(r, r.tableOf(await r.settle(shown), shown), shown, spends);
    assert.equal(said.verdict, verdict, `${name}: ${said.why}`);
    assert.ok(said.verdict !== true || before.verdict === true, `${name}: guilty only since the locks are asked`);
  }
});

test('#7761 a FINAL that speaks for the accused is not left out: three who sat and two who never did signed it, and nobody is guilty by it either', async () => {
  const r = roundOf([WON, LOST, WON, LOST]), shown = [0, 1, 3], mixed = [...seats.slice(0, 3), ...spares], short = await r.settle(shown, { fee: false }), whole = await r.settle(r.all, { fee: false });
  const told = await twoJudges(r, r.tableOf(await r.settle(shown), shown), shown, r.accepted(await r.settle(shown), divert(r)), [[0, LOST, mixed]]);
  assert.deepEqual(told.map((x) => x.verdict), [false, false], `a second FINAL of one entry: ${told[0].why}`);
  const paid = await twoJudges(r, r.tableOf(short, shown), shown, r.accepted(whole), [[2, WON, mixed]]);
  assert.deepEqual(paid.map((x) => x.verdict), [false, false], `one more winner, whom the claim pays: ${paid[0].why}`);
});

test('#7761 whoever this judge finds guilty, one that counts every node drawn finds guilty too: any mixture of locks and FINALs', async () => {
  let seed = 7761;
  const below = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n; };
  const some = (list, n) => { const from = [...list], out = []; while (out.length < n && from.length) out.push(...from.splice(below(from.length), 1)); return out; };
  const sat = seats, everybody = [...sat, ...spares, ...outsiders], signers = {}, r = roundOf([WON, LOST, WON, LOST], { signers }), shown = [0, 1, 3];
  const plan = await r.settle(shown), table = r.tableOf(plan, shown), whole = r.accepted(await r.settle(r.all, { fee: false }));   // `whole` settles one more winner, takes no fee
  const claims = [r.accepted(plan), whole, r.accepted(plan, steal(r)), r.accepted(plan, divert(r))], seen = { both: 0, cleared: 0, neither: 0, strangers: 0, spoken: 0 };
  for (let n = 0; n < 300; n++) {
    const kind = [0, 1, 1, 2, 2, 3, 3, 3][below(8)], pools = [sat, [...sat, ...spares], everybody, [sat[1], ...outsiders.slice(1)]], own = [0, 0, 1, 2, 3][below(5)], names = keysOf(some(pools[own], 7));
    for (const i of shown) signers[i] = some(own === 3 ? outsiders : pools[[0, 0, 1, 2][below(4)]], 5 + below(5));
    const more = [[], [], [[0, LOST, some(pools[1], 5)]], [[2, WON, some(pools[1], 5)]]][below(4)], beside = below(3) ? [] : [{ ...claims[2][0], outpoint: `${'ee'.repeat(32)}:0` }].map(naming(keysOf(some(everybody, 7))));
    const spends = [...beside, ...claims[kind].map(naming(names))];
    const [now, before] = await twoJudges(r, table, shown, spends, more), places = (list) => list.map((x) => everybody.indexOf(x));
    const what = JSON.stringify({ n, kind, names: names.map((k) => everybody.findIndex((x) => x.pubkey === k)), signers: shown.map((i) => places(signers[i])), more: more.map(([i, , by]) => [i, places(by)]), beside: beside.length });
    assert.ok(now.verdict !== true || before.verdict === true, `guilty only here: ${what}: ${now.why}`);
    const inLock = (x) => names.includes(x.pubkey), five = (list, may) => list.filter(may).length >= 5;
    // and it lets nobody go but where a row has no five FINALs of the drawn that the locks name
    assert.ok(more.length || before.verdict !== true || (now.verdict === true) === shown.every((i) => five(signers[i], (x) => inLock(x) && drawn.includes(x.pubkey))), `let go: ${what}: ${now.why}`);
    if (kind > 1 && !beside.length && before.verdict !== true && shown.every((i) => five(signers[i], inLock))) seen.strangers += 1;
    if (more.length && before.verdict !== true && !five(more[0][2], inLock)) seen.spoken += 1;
    seen[now.verdict === true ? 'both' : before.verdict === true ? 'cleared' : 'neither'] += 1;
  }
  assert.ok(Math.min(...Object.values(seen)) >= 15, `each kind came up: ${JSON.stringify(seen)}`);
});

test('#7761 a claim reader that does not say whom a lock names: the judge cannot say', async () => {
  const r = roundOf(PLAYED), plan = await r.settle(), spends = r.accepted(plan, { change: (o) => o.map((x) => (paidTo(r.refund(0))(x) ? { ...x, ...to(STRANGER) } : x)) });
  for (const s of spends) delete s.lock.claim_keys;
  const said = await r.levelOne(r.tableOf(plan, r.all), r.all, spends);
  assert.equal(said.verdict, undefined, said.why);
  assert.match(said.why, /does not say which seats a lock names/);
});
