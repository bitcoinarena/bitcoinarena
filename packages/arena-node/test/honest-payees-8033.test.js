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

import { reserveKeyCache } from '../src/reserve-key-cache.js';
import { reserveMembersOf } from '../src/reserve-members.js';
import { guardianThreshold } from '../../arena-protocol/src/threshold.js';
import { reserveEpochId } from '../../arena-protocol/src/dkg.js';
// what record this seat holds: at the round's census height (at) and now (now); JUDGE the same for the judging seat
let HELD = { at: 'genuine', now: 'genuine' }, JUDGE = null;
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
 * donation set, null for a game this seat does not host; `fields` an entry's own; `lockSeats` whom its locks name; `signers` who signed its FINALs. Answers the planner's settlements, and what the seats' filer and judge say of an accepted one.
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
  const FORGED_KEY = point(0x55);
  const nodeOf = (n) => ({ pubkey: xonly(n), advert: { guardianOf: [{ federationId: TEST_FEDERATION_ID, guardianKey: point(n + 1) }] } });
  const genuine = [1, 2, 3, 4, 5, 6, 7].map((i) => nodeOf(0x70 + 2 * i)), strangers = [1, 2, 3, 4, 5].map((i) => nodeOf(0x90 + 2 * i));
  const recordOfKind = (k) => ({ guardians: (k === 'forged' ? strangers : genuine).map((e) => ({ nodePubkey: e.pubkey, peerKey: e.advert.guardianOf[0].guardianKey })) });
  const both = [...genuine, ...strangers], isStranger = (u) => strangers.some((e) => u.includes(toHex(e.pubkey)));
  const rFrom = src.indexOf('const reserveGuardians = () => {'), rTo = src.indexOf('const reserveRound = async () => {');
  assert.ok(rFrom > 0 && rTo > rFrom);
  const rs = { fedRecords: { censusNow: () => ({ ok: true, entries: both }), recordOf: () => ({ record: recordOfKind(HELD.now) }), recordAt: () => recordOfKind(HELD.at) },
    // the built-in list names the genuine nodes; the seats' code calls it without a list of its own
    reserveMembersOf: (es, o) => reserveMembersOf(es, { ...o, nodesOf: () => genuine.map((e) => toHex(e.pubkey)) }), peerEndpointsOf: (es) => es.map((e) => 'http://' + toHex(e.pubkey)), round: { pubkey: seats[0].pubkey, db: null }, guardianThreshold, process: { env: {} }, reserveKeyCache, toHex, fromHex,
    reserveEpochId, sortedKeys: (ks) => [...ks].sort((a, b) => (toHex(a) < toHex(b) ? -1 : 1)), roster: { censusFor: () => ({ ok: true, entries: both }) }, reserveDkgOf: () => ({ signerNodeFor: () => ({ ok: false }) }),
    fetch: async (u) => ({ federations: [{ federationId: FID, key: toHex(isStranger(u) ? FORGED_KEY : RESERVE_KEY) }] }), readJsonCapped: async (r) => r, PEER_STATE_ANSWER_MAX_BYTES: 1 };
  Object.assign(scope, new Function(...Object.keys(rs), `${src.slice(rFrom, rTo)}\nreturn { reserveKeyFor, reserveEpochAtRound, reserveEpochOf, reserveKeys_ };`)(...Object.values(rs)));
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
    const filerHeld = HELD; if (JUDGE) HELD = JUDGE;
    const judge = judgeWith(), verdicts = [];
    for (const f of filed.filter((x) => x.row === NAMED_ROW_PAYEE)) verdicts.push(await judge(encodeFraudProof({ evidence: f.bytes, contract: encodeRoundContract(contract) })));
    HELD = filerHeld;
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


const G = { at: 'genuine', now: 'genuine' }, F = { at: 'forged', now: 'forged' };
for (const [name, filer, judging] of [
  ['1 control: the reserve key is the listed nodes\' whatever record is held', G, G],
  ['2 the reserve key is the listed nodes\' whatever record is held', F, G],
  ['3 the reserve key is the listed nodes\' whatever record is held', F, F],
]) test('#8033 ' + name, async () => {
  HELD = filer; JUDGE = judging;
  const r = roundOf([WON, LOST]), plan = await r.settle();
  assert.ok(plan.payouts.some((p) => toHex(p.payoutPk) === toHex(RESERVE_KEY)), 'the settlement pays the genuine reserve key');
  const said = await r.levelTwo(r.accepted(plan));
  console.log('#8033 ' + name + ' -> ' + JSON.stringify(said));
  assert.deepEqual(said, HONEST);
});
test('#8033 4 the reserve key is the listed nodes\' whatever record is held', async () => {
  JUDGE = null; HELD = G;
  const r = roundOf([WON, LOST]), plan = await r.settle();
  assert.deepEqual(await r.levelTwo(r.accepted(plan)), HONEST);
  HELD = { at: 'genuine', now: 'forged' };
  const said = await r.levelTwo(r.accepted(plan));
  console.log('#8033 4 -> ' + JSON.stringify(said));
  assert.deepEqual(said, HONEST);
});
