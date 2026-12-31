// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE ARBITRATION SET, AS A SERVICE (spec 5A.3B "From proof to transaction" steps 1-5). Disjoint from every
// round committee and from settlement: it touches bonds only, never a player stake, a round or a result.
//
// Until this the seats FILED slash proofs (verify.js fileSlashProofs) and said what one would owe (slash-owing.js), and
// arbitration-tx.js could BUILD a path B spend - and nothing ever signed or posted one. Here:
//   1. INTAKE: a filed proof, its evidence (the accused node's own signed result), the objection bundle that held against
//      that result, the entry and the round - read from a seat, believed for nothing.
//   2. THE ONE JUDGEMENT, MADE HERE: the bundle is checked and REPLAYED again with the round's core under the round's
//      beacon (checkObjectionBundle, the function a seat's objection door runs) - it must contradict exactly the result
//      the proof names - and the accused's signature over that result is verified. Then slashHolds' comparisons:
//      committee member, same round/player/transcript, the bond the node's own advertisement names.
//   3. slash_height: at or below the tip, at or above the round's census height (slashHeightIsValid). What the bond pays is
//      §5A.3's rule v2 (RULED 2026-11-02, kanban #976): each player's real loss, once, the rest to the protocol reserves.
//   4. THE TRANSACTION: path B of the bond, nLockTime = slash_height, OP_RETURN = H(proof) || slash_height || hint,
//      one escrow output (arbitrationSpend). Each member signs the leaf's sighash on its own (BIP-342 CHECKSIGADD: k plain
//      BIP-340 signatures, no MuSig on this path).
//   5. Fewer than k signatures is never posted; k or more is checked by testmempoolaccept and only then broadcast.
//   An output an ABANDONED row of a federation record left (§23A.5, kanban #1059, #1062) comes this way from step 3: judgeAbandoned, buildAbandonedSlash, into the liquidation escrow, and step 6 is not
//   its: it waits there for the federation's end.
//   6. THE ESCROW SPENT (payOutSlash): one peg-in per federation, each loss a payout contract to its player, the rest a payout
//      contract to that federation's reserve key (§27A.9.2); what does not fit stays in the escrow until a federation has room.
import * as nodeFs from 'node:fs';
import { readBody, BODY_MOST, jsonUpTo } from './body-read.js';
// kanban #1592: the arbiter's MuSig doors take a few hundred bytes; 64 KiB is ample
const ARBITER_DOOR_MOST = 64 * 1024;
import { schnorr } from './schnorr.js';
import { genesisFor } from '../../arena-protocol/src/genesis.js';
import { taggedHash, toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { haltProof, haltQuorum, decodeHaltObservation, decodeGuardianHaltObservation, haltObservationId, guardianHaltObservationId } from '../../arena-protocol/src/halt-proof.js';
import { decodeSpentSet, spentNonceSet, newestSpentSet } from '../../arena-protocol/src/spent-set.js';
import { affectedSteps, realLossesSteps, slashHolds, slashHoldsOnRerun, splitRerunSlashEvidence, slashHeightIsValid, slashDistribution, splitSlashEvidence, REPLAY_CONTRADICTS, TWO_RESULTS,
  splitAuditSlashEvidence, slashHoldsOnAudit, AUDIT_CONTRADICTED, splitDoubleSlashEvidence, slashHoldsOnDoubleSign, splitTableSlashEvidence, slashHoldsOnTable, splitReleaseSlashEvidence, slashHoldsOnRelease, slashHoldsOnReleaseTable,
  namedClaimSteps, OFF_TABLE_CLAIM, FORFEIT_OF_LOST_ENTRY } from '../../arena-protocol/src/slash.js';
import { abandonedSlashStands, abandonedRows, abandonedProofId, decodeAbandonedProof } from '../../arena-protocol/src/abandoned-slash.js';
import { verifyFederationRecord, splitSignedRecord, thresholdOf } from '../../arena-protocol/src/federation-record.js';
import { guardianNodesOf, guardianCensus, pinnedThreshold, namesGuardian } from '../../arena-protocol/src/known-federations.js';
import { abandonedSlashPoint, networkOf } from '../../arena-protocol/src/constants.js';
import { decodeSettlementTable } from '../../arena-protocol/src/settlement-ack.js';
import { tableBuild } from '../../arena-protocol/src/settlement-rebuild.js';
import { splitNamedClaimEvidence, claimReadInput, slashHoldsOnNamedClaim, NAMED_ROW_OFF_TABLE, NAMED_ROW_PAYEE } from '../../arena-protocol/src/named-claim-proof.js';
import { leftTheRound, entryPayeeKeys } from '../../arena-protocol/src/named-claim-payees.js';
import { planEscrowSpend } from '../../arena-protocol/src/slash-reserves.js';
import { finalSigned, splitSignedFinalSig, decodeFinalSig } from '../../arena-protocol/src/final-sig.js';
import { splitSignedRerun, decodeRerunResult } from '../../arena-protocol/src/rerun.js';
import { decodeEntryContract, entryId as entryIdOf, entryFederation } from '../../arena-protocol/src/contracts.js';
import { windowsOf } from '../../arena-protocol/src/window.js';
import { liquidationSchedule } from '../../arena-protocol/src/federation-slash.js';
import { splitSignedResult, decodePlayerResult, resultId } from '../../arena-protocol/src/result.js';
import { arbitrationSpend, arbitrationSighash, arbitrationWitness, arbitrationTransaction, arbitrationCommitmentIn, escrowOutput, escrowSpend, escrowSplitSpend } from '../../arena-protocol/src/arbitration-tx.js';
import { refundKeyOf } from '../../arena-protocol/src/stake-lock.js';
import { bondOutputKey, bondInternalKey, slashLeaf, tapLeafHash, TAPLEAF_VERSION, controlBlockFor, bondMaturityOf } from '../../arena-protocol/src/bond-script.js';
import { decodeObjectionBundle } from '../../arena-protocol/src/objection.js';
import { transcriptHash, transcriptHashFor, decodeTranscript } from '../../arena-protocol/src/transcript.js';
import { checkObjectionBundle } from './objection-check.js';
import { resultOfAnother, runId, verifiedFinal } from './verdict.js';
import { entryForSlash } from './slash-owing.js';
import { REMAINDER_FEE_MARGIN_MSAT } from './liquidation-claims.js';
import { tweakPoint, combine, pointFromScalar } from './curve.js';
import { blocksOver, blockOfHash } from './chain-rpc.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { keyedPay, payoutOf, PAYOUT, runPayouts } from './keyed-payout.js';
import { nonceGen, bondSigningContext, bondPartialSign, MusigError } from './musig2.js';
import { pluginForRound, hostedPlugins, itemUnlocksOf } from './plugins.js';
import { breather, recordsIn } from './round-auditor.js';
import { AUDIT_RUN_MAX_RECORD_HEX } from '../../arena-protocol/src/audit-answers.js';
import { bodyBudget } from './body-budget.js';

// the arbiter's body limits (kanban #1724, #1794; see serveArbiter)
const ARBITER_CLAIM_MOST = 1024 * 1024;
// ALL ARBITER BODIES IN FLIGHT SHARE ONE BUDGET (kanban #1911, #1953): the limits above are per request, so 150 parallel unfinished
// claim bodies just under 1 MiB pinned ~150 MiB. 8 MiB together (ARENA_ARBITER_BODY_BUDGET), counted on bytes received, one address
// at most half, a small body always admitted from a reserve, a body silent for 10 s dropped (body-budget.js, as server.js)
const ARBITER_BODY_BUDGET = Math.max(ARBITER_CLAIM_MOST, Number(process.env.ARENA_ARBITER_BODY_BUDGET) > 0 ? Number(process.env.ARENA_ARBITER_BODY_BUDGET) : 8 * ARBITER_CLAIM_MOST);
const arbiterBodies = bodyBudget({ total: ARBITER_BODY_BUDGET, perAddress: Math.max(ARBITER_CLAIM_MOST, Math.floor(ARBITER_BODY_BUDGET / 2)), reserve: 1024 * 1024, smallMost: ARBITER_DOOR_MOST, defaultMax: ARBITER_CLAIM_MOST });
// a request not received whole within 30 s ends (ARENA_ARBITER_REQUEST_TIMEOUT_MS; Node's default is 300 s)
const ARBITER_REQUEST_MS = Number(process.env.ARENA_ARBITER_REQUEST_TIMEOUT_MS) > 0 ? Number(process.env.ARENA_ARBITER_REQUEST_TIMEOUT_MS) : 30000;

/** THE ROUND'S CORE, as a seat's verifier resolves it (verify.js #coreOf): its plugin's, with the round's world rule. */
export function coreForRound(contract, roundIdBytes, plugins) {
  const found = pluginForRound(contract, hostedPlugins(plugins));
  return found.ok ? { ...found.core, config: found.config, runTicks: found.runTicks, items: itemUnlocksOf(found.plugin),
    world: { configHash: contract.configHash, censusRoot: contract.censusRoot, roundId: new Uint8Array(roundIdBytes), sharedWorld: [...found.plugin.sharedWorld] } } : null;
}

/**
 * THE MEMBERS OF A TEST NETWORK'S ARBITRATION SET: on regtest and testnet4 the secrets are derivable by anyone, by design
 * (genesis-ids.js), so this service may hold all of them - each its own signer. Mainnet has no set: real keys held by
 * real people are a ruling, not a derivation, and this refuses rather than invents one.
 */
export function arbitrationMembers(network) {
  const chain = { regtest: 'bitcoin-regtest', testnet4: 'bitcoin-testnet4' }[network];
  if (!chain) throw new Error(`${network} has no arbitration set this service may hold`);
  const g = genesisFor(network);
  const members = [];
  for (let i = 0; i < g.arbitrationM; i++) {
    const secret = taggedHash('BLWP/v1/TestArbitration', new TextEncoder().encode(`${chain}:${i}`));
    members.push({ index: i, secret, key: schnorr.getPublicKey(secret) });
  }
  const want = g.arbitrationKeys.map(toHex).sort().join(',');
  if (members.map((m) => toHex(m.key)).sort().join(',') !== want) throw new Error(`the derived keys are not ${network}'s arbitration set`);
  return { members, keys: g.arbitrationKeys, k: g.arbitrationK, network };
}

/** This seat has no level of that day round yet (replay.js `notReady`): no verdict, neither slashed nor cleared - asked again (kanban #5219). */
const cannotSay = (checked) => ({ slashed: undefined, why: `that run cannot be replayed here yet: ${checked.why}` });

/**
 * THE JUDGEMENT. `evidence` is a seat's slash-proof record (proof || the accused's signed result); `bundle` the objection
 * that held against that result; `entry` its signed entry contract (decoded), `contract` the round's, `committee` its
 * signer nodes, `advert` the accused's census advertisement with `bond` its census outpoint, `core` the round's core,
 * `roundRandomness` the beacon hash. Answers { slashed, offence, bond, proof, playerPubkey, why }, and whoever holds the complete proof adds its hash as `proofId` for buildSlash.
 */
export async function judgeProof({ evidence, bundle, entry, entryId, contract, committee, advert, bondOutpoint, core, roundRandomness, replayRun }) {
  const no = (why) => ({ slashed: false, why });
  let proof, signedResult;
  try { ({ proof, signedResult } = splitSlashEvidence(evidence)); } catch (e) { return no(`not a slash proof record: ${e.message}`); }
  // THE ACCUSED'S OWN SIGNATURE over the result the proof names: evidence anybody could have written is no evidence
  let body;
  try {
    const s = splitSignedResult(signedResult);
    body = decodePlayerResult(s.body);
    if (!schnorr.verify(s.signature, resultId(body), body.nodePubkey)) return no('the result attached is not signed by the node it names');
  } catch (e) { return no(`the result attached does not read: ${e.message}`); }
  // THE REPLAY, AGAIN, HERE: the objection that held against exactly this result
  if (!(bundle instanceof Uint8Array) || !bundle.length) return no('no objection bundle to replay');
  // THE RUN, NOT THE SIGNER'S RECORD: an objection names the committee's run (a result with no signer), and the accused is
  // slashed for having signed THAT run - so its own result must be the run the objection contradicts
  let objected;
  try { objected = decodeObjectionBundle(bundle).objection.signedResultId; } catch (e) { return no(`that is not an objection bundle: ${e.message}`); }
  if (toHex(runId(body)) !== toHex(objected)) return no('the accused signed another run than the one the objection contradicts');
  const checked = await checkObjectionBundle({ bundle, roundId: proof.roundId, entryId, entry, contract, committee,
    signedResultId: objected, core, roundRandomness,
    verify: (sig, msg, key) => { try { return schnorr.verify(sig, msg, key); } catch { return false; } },
    ...(replayRun ? { replayRun } : {}) });
  if (checked.notReady) return cannotSay(checked);
  if (!checked.holds) return no(`the replay does not contradict that result: ${checked.why}`);
  let canonical;
  try { canonical = transcriptHashFor(decodeTranscript(decodeObjectionBundle(bundle).transcript), contract && contract.protocolVersion); } catch { canonical = null; }
  const held = slashHolds({ proof, signedResult, committee, canonicalTranscriptHash: canonical, replayDiffers: true,
    advert: advert ? { ...advert, bondTxid: bondOutpoint.txid, bondVout: bondOutpoint.vout } : null });
  if (!held.slashed) return no(held.why);
  return { slashed: true, offence: held.offence, bond: held.bond, proof, playerPubkey: proof.playerPubkey,
    accusedOutcome: body.outcome, signed: { outcome: body.outcome, score: body.score }, replayed: checked.replayed, contradictedRunId: toHex(objected), why: held.why };
}

/**
 * THE JUDGEMENT OF A PROOF AGAINST A RE-RUN SIGNER (§13A, slice C2c), as judgeProof judges a first result's: the second objection, the one that held against the agreed re-run, is REPLAYED here, and the
 * run it contradicts must be the one the accused signed. Then slashHoldsOnRerun's comparisons, on the accused's signed re-run. Answers what judgeProof answers.
 */
export async function judgeRerunProof({ evidence, bundle, entry, entryId, contract, committee, advert, bondOutpoint, core, roundRandomness, replayRun }) {
  const no = (why) => ({ slashed: false, why });
  let got;
  try { got = splitRerunSlashEvidence(evidence); } catch (e) { return no(`not a slash proof record against a re-run: ${e.message}`); }
  if (!(bundle instanceof Uint8Array) || !bundle.length) return no('no objection bundle to replay');
  let objected, canonical;
  try {
    const b = decodeObjectionBundle(bundle);
    objected = b.objection.signedResultId;
    canonical = transcriptHashFor(decodeTranscript(b.transcript), contract && contract.protocolVersion);   // kanban #4321
  } catch (e) { return no(`that is not an objection bundle: ${e.message}`); }
  const checked = await checkObjectionBundle({ bundle, roundId: got.proof.roundId, entryId, entry, contract, committee, signedResultId: objected, core, roundRandomness, verify: verifySchnorr,
    ...(replayRun ? { replayRun } : {}) });
  if (checked.notReady) return cannotSay(checked);
  if (!checked.holds) return no(`the replay does not contradict that re-run: ${checked.why}`);
  const held = slashHoldsOnRerun({ proof: got.proof, signedRerun: got.signedRerun, committee, canonicalTranscriptHash: canonical, agreedRunId: objected, replayDiffers: true, verify: verifySchnorr,
    advert: advert ? { ...advert, bondTxid: bondOutpoint.txid, bondVout: bondOutpoint.vout } : null });
  if (!held.slashed) return no(held.why);
  return { slashed: true, offence: held.offence, bond: held.bond, proof: got.proof, playerPubkey: got.proof.playerPubkey, replayed: checked.replayed, contradictedRunId: toHex(objected), why: held.why,
    accusedOutcome: decodeRerunResult(splitSignedRerun(got.signedRerun).body).result.outcome };
}

/**
 * THE JUDGEMENT OF A PROOF AGAINST A CONTRADICTED AUDIT (§13A.1, kanban #724, #725), as `judgeProof` judges a signed result: the
 * objection that held against the run the AUDIT vouched for is REPLAYED here under the round's core and beacon (checkObjectionBundle,
 * the seat's door), and then slashHoldsOnAudit's comparisons - the AUDIT the proof names, signed by its node, its VRF proof good and
 * the node drawn out of `eligible`/`total` (the round's census less its drawn nodes and its players, auditEligible), signed 30 s before
 * the window's close; its rows the results it vouched for, the proof's entry among them at the objected run; the bond its own
 * advertisement names. `vrf` is the secp256k1 ECVRF (vrf.js makeVrf). Answers what judgeProof answers, so buildSlash takes either.
 *
 * `accusedOutcome` in the answer of the three replay judges: the outcome the accused signed or vouched for. Where it is FORFEIT the replay alone convicts
 * nobody (kanban #6262): the caller asks forfeit-reason.js before it takes `slashed` for a verdict.
 *
 * THE TRANSCRIPT IS THE VOUCHED RUN'S OWN (kanban #6611): a first result and a re-run name the transcript they were signed over, an AUDIT only run
 * ids - so the bundle's transcript is held to the result with that run id. `resultOf(run id)` hands that result (resultOfRun over what the round's
 * seats serve; its own id proves it, whoever hands it) or null; with none the answer is { slashed: undefined, why }: nobody is judged on it.
 */
export async function judgeAuditProof({ evidence, bundle, entry, contract, committee, advert, bondOutpoint, core, roundRandomness, eligible, total, vrf, replayRun, resultOf = null }) {
  const no = (why) => ({ slashed: false, why });
  let got;
  try { got = splitAuditSlashEvidence(evidence); } catch (e) { return no(`not a slash proof record against an AUDIT: ${e.message}`); }
  const { proof } = got;
  if (!(bundle instanceof Uint8Array) || !bundle.length) return no('no objection bundle to replay');
  let objected, canonical;
  try {
    const b = decodeObjectionBundle(bundle);
    objected = b.objection.signedResultId;
    canonical = transcriptHashFor(decodeTranscript(b.transcript), contract && contract.protocolVersion);   // kanban #4321
  } catch (e) { return no(`that is not an objection bundle: ${e.message}`); }
  // THE REPLAY, AGAIN, HERE: the objection that held against exactly the run the AUDIT vouched for - of this round and this entry
  if (toHex(objected) !== toHex(proof.contradictedRunId)) return no('the objection contradicts another run than the one the AUDIT vouched for');
  let vouched = null; try { vouched = resultOf ? await resultOf(objected) : null; } catch { vouched = null; }
  if (vouched && toHex(runId(vouched)) !== toHex(objected)) vouched = null;
  if (vouched && toHex(vouched.transcriptHash) !== toHex(canonical))
    return no(`the transcript replayed (${toHex(canonical).slice(0, 16)}) is not the one the vouched run was signed over (${toHex(vouched.transcriptHash).slice(0, 16)})`);
  const checked = await checkObjectionBundle({ bundle, roundId: proof.roundId, entryId: proof.entryId, entry, contract, committee,
    signedResultId: objected, core, roundRandomness,
    verify: (sig, msg, key) => { try { return schnorr.verify(sig, msg, key); } catch { return false; } },
    ...(replayRun ? { replayRun } : {}) });
  if (checked.notReady) return cannotSay(checked);
  if (!checked.holds) return no(`the replay does not contradict that run: ${checked.why}`);
  let closeMs;
  try { closeMs = windowsOf(contract).closeMs; } catch (e) { return no(`the round names no window: ${e.message}`); }
  const held = slashHoldsOnAudit({ proof, audit: got.audit, signature: got.signature, rows: got.rows, entry, eligible, total, vrf,
    verify: (sig, msg, key) => { try { return schnorr.verify(sig, msg, key); } catch { return false; } },
    windowCloseMs: closeMs, canonicalTranscriptHash: canonical, objectedRunId: objected, replayDiffers: true, protocolVersion: contract.protocolVersion,   // kanban #3911: the AUDIT's length fits the round
    advert: advert ? { ...advert, bondTxid: bondOutpoint.txid, bondVout: bondOutpoint.vout } : null });
  if (!held.slashed) return no(held.why);
  if (!vouched) return { slashed: undefined, why: `no result with run id ${toHex(objected).slice(0, 16)} was found, so nothing says which transcript that run was signed over` };
  return { slashed: true, offence: held.offence, bond: held.bond, proof, playerPubkey: proof.playerPubkey,
    replayed: checked.replayed, contradictedRunId: toHex(objected), why: held.why, accusedOutcome: vouched.outcome };
}

/** The result with that run id among an entry's signed results and re-runs (bytes or hex, as GET /audit-run hands them), decoded, or null. */
export function resultOfRun({ results = [], reruns = [] }, runIdBytes) {
  const want = toHex(runIdBytes), bytesOf = (x) => (typeof x === 'string' ? fromHex(x) : new Uint8Array(x));
  const read = [...results.map((x) => () => decodePlayerResult(splitSignedResult(bytesOf(x)).body)), ...reruns.map((x) => () => decodeRerunResult(splitSignedRerun(bytesOf(x)).body).result)];
  for (const r of read) { try { const body = r(); if (toHex(runId(body)) === want) return body; } catch { /* not a result */ } }
  return null;
}

const verifySchnorr = (sig, msg, key) => { try { return schnorr.verify(sig, msg, key); } catch { return false; } };

/**
 * THE JUDGEMENT OF TWO RESULTS (5A.3 row 1, kanban #986). No replay and no objection: the two records beside the proof, each verified under
 * the accused's key, about one player of the round asked after and ONE transcript, the accused on the round's committee and the bond the one its
 * own advertisement names (slashHoldsOnDoubleSign). `roundIdBytes` is the round this arbiter read the committee for: a pair of another round
 * accuses nobody here. Answers what judgeProof answers, less the replay: a doubled result shows no loss (§5A.3), so buildSlash pays its bond
 * to the reserves unless an earlier proof of the round left a correction.
 */
export function judgeDoubleProof({ evidence, roundIdBytes, committee, advert, bondOutpoint }) {
  const no = (why) => ({ slashed: false, why });
  let got;
  try { got = splitDoubleSlashEvidence(evidence); } catch (e) { return no(`not a proof of two results: ${e.message}`); }
  if (toHex(got.proof.roundId) !== toHex(roundIdBytes)) return no('that pair is about another round');
  const held = slashHoldsOnDoubleSign({ proof: got.proof, signedResults: got.signedResults, committee, verify: verifySchnorr,
    advert: advert ? { ...advert, bondTxid: bondOutpoint.txid, bondVout: bondOutpoint.vout } : null });
  if (!held.slashed) return no(held.why);
  return { slashed: true, offence: held.offence, bond: held.bond, proof: got.proof, playerPubkey: got.proof.playerPubkey, why: held.why };
}

/**
 * GUILTY ONLY BY A SEATING THE ACCUSED SIGNED (kanban #7761). Nine are drawn and seven sit, so three that sat and two that never did are a threshold of the drawn. `over(seats)` is a judgement
 * that counts signatures over those keys. What does not hold over the drawn does not hold; what does must hold over the seats of one certificate too that the accused signed itself, and every
 * seat on a certificate signed it. `seatings()` -> the certificates held here, as lists of node keys. No other certificate takes that back: five guilty seats can make one of themselves at any
 * time, but not unsign the one they sat by. Without one this judge cannot say yet, for another may hold it.
 */
export function byWhoSat({ over, drawn, accused, seatings }) {
  const held = over(drawn);
  if (!held.slashed) return held;
  for (const seats of seatings()) {
    if (!seats.some((k) => toHex(k) === toHex(accused))) continue;
    const said = over(seats);
    if (said.slashed) return said;
  }
  return { slashed: undefined, why: 'by no seating certificate held here that the accused signed does this hold, so this seat cannot say yet' };
}

/**
 * THE JUDGEMENT OF A FALSE TABLE (§5A.3 table row, kanban #1040, #1043). No replay and no objection. The record carries the accused's ack, the threshold of acks, the table, the Entry
 * Contracts, each P and the FINAL records; the committee, the bond, the guardians' fee rule and the hash are this set's own. `txidOf(table, build)` is the stock client's hash, this set's
 * client of that federation, and `feesOf(federation hex)` its fee rule: no seat's word enters. Where the record shows no P the txid is not read, and the rest still is.
 */
export async function judgeTableProof({ evidence, roundIdBytes, contract, manifest = null, committee, seatings = () => [], advert, bondOutpoint, txidOf, feesOf = () => null }) {
  const no = (why) => ({ slashed: false, why });
  let got, table;
  try { got = splitTableSlashEvidence(evidence); table = decodeSettlementTable(got.table); } catch (e) { return no(`not a proof of a false table: ${e.message}`); }
  if (toHex(got.proof.roundId) !== toHex(roundIdBytes)) return no('that table is about another round');
  const shown = [...got.entries, ...got.finals.map((f) => f.entry)];
  const built = tableBuild({ table, entries: new Map(shown.map((e) => [toHex(entryIdOf(e)), e])), preimages: new Map(got.preimages.map((p) => [toHex(p.entryId), p.preimage])), pointOf: pointFromScalar });
  const rebuiltTxid = built.ok ? await txidOf(table, built.build) : null;
  const held = byWhoSat({ drawn: committee, accused: got.proof.nodePubkey, seatings, over: (seats) => slashHoldsOnTable({ proof: got.proof, signedAck: got.signedAck, acks: got.acks, table: got.table,
    entries: got.entries, finals: got.finals, contract, manifest, committee: seats, verify: verifySchnorr, rebuiltTxid, feesOf, own: got.own,
    advert: advert ? { ...advert, bondTxid: bondOutpoint.txid, bondVout: bondOutpoint.vout } : null }) });
  if (!held.slashed) return held;
  return { slashed: true, offence: held.offence, bond: held.bond, proof: got.proof, playerPubkey: got.proof.playerPubkey, why: held.why };
}

/**
 * THE JUDGEMENT OF A NAMED CLAIM (§5A.3 rows (a) and (b), protocol 27, kanban #1044 B1, rulings #1131 4, #1135 2). The proof's sessions are read OFFLINE by
 * `claimRead(input)` (the stake-lock tool's arena-claim-read: every session verified against the config's broadcast keys); for row (a) the shown table is
 * rebuilt into its body by tableBuild and `bodyOf(input, build)` - the judge's own tool, offline and without signers (stake-lock-port.js readBody: the
 * claimed locks' contracts from the proof's own sessions, since its claim spent them at the guardians). `claimRead` or `bodyOf` answering null is "cannot say";
 * `bodyOf` answering { ok: false, why } is a proof whose own bytes do not rebuild that body.
 */
export async function judgeNamedClaimProof({ evidence, roundIdBytes, contract, manifest = null, committee, advert, bondOutpoint, claimRead, bodyOf = async () => null, feesOf = () => null, payees = null, ownEntries = null, forfeitAllowed = null }) {
  const no = (why) => ({ slashed: false, why });
  let got;
  try { got = splitNamedClaimEvidence(evidence); } catch (e) { return no(`not a proof of a named claim: ${e.message}`); }
  if (toHex(got.proof.roundId) !== toHex(roundIdBytes)) return no('that claim is about another round');
  const read = await claimRead(claimReadInput({ config: got.config, firstSession: got.firstSession, sessions: got.sessions, roundId: roundIdBytes }));
  if (!read) return { slashed: undefined, why: 'no claim reader here: the stake-lock tool with arena-claim-read' };
  let rebuiltBodyId = null, bodyCannotSay = null, bodyRefused = null;
  if (got.row === NAMED_ROW_OFF_TABLE) {
    let table;
    try { table = decodeSettlementTable(got.table); } catch (e) { return no(`the table shown does not decode: ${e.message}`); }
    const shown = [...got.entries, ...got.finals.map((f) => f.entry)];
    const built = tableBuild({ table, entries: new Map(shown.map((e) => [toHex(entryIdOf(e)), e])), preimages: new Map(got.preimages.map((p) => [toHex(p.entryId), p.preimage])), pointOf: pointFromScalar });
    if (built.ok) {
      const body = await bodyOf(claimReadInput({ config: got.config, firstSession: got.firstSession, sessions: got.sessions }), built.build);
      if (!body) bodyCannotSay = 'no body rebuilder here: the stake-lock tool with arena-body';
      else if (body.ok) rebuiltBodyId = body.bodyId;
      else bodyRefused = body.why;
    } else bodyRefused = built.why;
  }
  const held = slashHoldsOnNamedClaim({ got, read, contract, committee, verify: verifySchnorr, feesOf, manifest, rebuiltBodyId, bodyCannotSay, bodyRefused, payees, ownEntries, forfeitAllowed,
    advert: advert ? { ...advert, bondTxid: bondOutpoint.txid, bondVout: bondOutpoint.vout } : null });
  if (held.slashed === undefined) return { slashed: undefined, why: held.why };
  if (!held.slashed) return no(held.why);
  // AND WHAT ITS LOSS RULE READS (RULED 2026-11-06, kanban #1146 B; slash.js namedClaimLosses): the accepted transaction's spends of the round's locks, and
  // for row (a) at level 1 the FINAL rows the proof showed exactly F, at level 2 what left the round
  const txid = toHex(got.proof.signedResultId).toLowerCase(), rid = toHex(roundIdBytes).toLowerCase();
  const spends = (read.spends || []).filter((s) => String(s.txid).toLowerCase() === txid && s.lock && String(s.lock.round_id).toLowerCase() === rid);
  const extra = { row: got.row, spends };
  if (got.row === NAMED_ROW_OFF_TABLE) {
    extra.truth = [];
    for (const f of got.finals || []) { try { const b = decodePlayerResult(splitSignedResult(f.signedResult).body); extra.truth.push({ pubkey: f.entry.playerPubkey, outcome: b.outcome, score: b.score }); } catch { /* not a result */ } }
  } else if (got.row === NAMED_ROW_PAYEE && payees) {
    Object.assign(extra, { payees, leftMsat: leftTheRound({ spends, entryKeys: entryPayeeKeys([...(ownEntries || []), ...got.entries]), payees }).msat });
  }
  return { slashed: true, offence: held.offence, bond: held.bond, proof: got.proof, playerPubkey: got.proof.playerPubkey, why: held.why, ...extra };
}

/**
 * THE JUDGEMENT OF A RELEASE (5A.3 template-3 rows, kanban #1065). The record names one row: with a table, a release that pays other than it; without, a release with no valid proof, `proofChecks` being
 * this reader's own word on the bytes the release committed to, as `replayDiffers` is for a replay. `panels` { panelA, panelB } of keys, redrawn by the reader and never read off the accuser; `holdBlocks` the network's.
 */
export function judgeReleaseProof({ evidence, panels, holdBlocks, proofChecks, advert, bondOutpoint }) {
  const no = (why) => ({ slashed: false, why });
  let got;
  try { got = splitReleaseSlashEvidence(evidence); } catch (e) { return no(`not a proof against a release: ${e.message}`); }
  const own = advert ? { ...advert, bondTxid: bondOutpoint.txid, bondVout: bondOutpoint.vout } : null;
  const held = got.table.length
    ? slashHoldsOnReleaseTable({ proof: got.proof, spend: got.release, prevouts: got.prevouts, table: got.table, advert: own, verify: verifySchnorr })
    : slashHoldsOnRelease({ proof: got.proof, release: got.release, prevouts: got.prevouts, panels, holdBlocks, fraudProof: got.fraudProof, proofChecks, advert: own, verify: verifySchnorr });
  if (!held.slashed) return no(held.why);
  return { slashed: true, offence: held.offence, bond: held.bond, proof: got.proof, why: held.why };
}

// hex as a seat writes it (toHex): whole bytes, lower case
const isHexText = (s) => typeof s === 'string' && s.length % 2 === 0 && !/[^0-9a-f]/.test(s);
// a record too long to be one is not gone through: recordsIn leaves it out
const isRecordText = (s) => typeof s === 'string' && (s.length > AUDIT_RUN_MAX_RECORD_HEX || isHexText(s));
function* isRecordList(a) {
  if (!Array.isArray(a)) return false;
  for (const s of a) { yield; if (!isRecordText(s)) return false; }
  return true;
}
// `steps` run to its end: at once, or with `inPieces` as a promise, the loop turning between them
const runSteps = (steps, inPieces) => {
  const step = () => { const s = steps.next(); return s.done ? s : null; };
  if (!inPieces) { let end; while (!(end = step())); return end.value; }
  const breathe = breather();
  return (async () => { let end; while (!(end = step())) await breathe(); return end.value; })();
};

// `rows` in the order of their ids, which are distinct: short runs sorted, then merged two by two
function* byIdSteps(rows) {
  const before = (a, b) => (a.id < b.id ? -1 : 1);
  let runs = [];
  for (let i = 0; i < rows.length; i += 1024) { yield; runs.push(rows.slice(i, i + 1024).sort(before)); }
  while (runs.length > 1) {
    const merged = [];
    for (let i = 0; i < runs.length; i += 2) {
      const [a, b = []] = [runs[i], runs[i + 1]], both = [];
      for (let x = 0, y = 0; x < a.length || y < b.length;) {
        if (both.length % 1024 === 0) yield;
        both.push(y >= b.length || (x < a.length && a[x].id < b[y].id) ? a[x++] : b[y++]);
      }
      merged.push(both);
    }
    runs = merged;
  }
  return runs[0] || [];
}

/**
 * ONE SEAT'S GET /audit-run, PARSED BEFORE IT MEETS ANOTHER'S (kanban #6096). Null when any part of it is not of the type a seat writes: that seat gave no answer.
 * A row whose bytes are not the entry of its id in this round, or are an entry nothing can be computed from (they do not encode again, or the fee and the donation
 * are above the stake), is not taken, and is counted in `left`, so it cannot stand in for that entry or stop the reading. So is a row of an id already taken.
 */
export const readAuditRun = (answer, roundId, inPieces) => runSteps(auditRunSteps(answer, roundId), inPieces);
function* auditRunSteps(answer, roundId) {
  if (!answer || !Array.isArray(answer.entries)) return null;
  const rid = toHex(roundId), entries = [], taken = new Set();
  let left = 0;
  for (const e of answer.entries) {
    yield;
    if (!e) return null;
    const { id, entry, results = [], reruns = [], finals = [] } = e;
    if (!isHexText(id) || !isHexText(entry) || !(yield* isRecordList(results)) || !(yield* isRecordList(reruns)) || !(yield* isRecordList(finals))) return null;
    if (taken.has(id)) { left++; continue; }
    try {
      const contract = decodeEntryContract(fromHex(entry));
      if (toHex(entryIdOf(contract)) !== id || toHex(contract.roundId) !== rid) { left++; continue; }
      entryForSlash(contract);
    } catch { left++; continue; }
    taken.add(id);
    entries.push({ id, entry, results, reruns, finals });
  }
  return { entries, left };
}

/**
 * THE SEATS' ANSWERS AS ONE ROUND (kanban #6109): `answers` [seat key hex, readAuditRun's or null] of each seat, gone through once, `seats` how many sit in the round, `maxResults`
 * results taken of one seat for one entry, and twice as many re-runs and FINALs (kanban #7530). The union of what they hand, and beside it who handed
 * what, for settledEntries to count. A seat that lists no entry at all is not heard: a reserve holds the round's contract and none of its entries.
 */
export const joinAuditRuns = (args, inPieces) => runSteps(joinSteps(args), inPieces);
function* joinSteps({ answers, seats, roundId, maxResults = Infinity }) {
  const rows = new Map(), votes = new Map(), heard = [], silent = [];
  for (const [seat, answer] of answers) {
    (answer?.entries.length ? heard : silent).push(seat);
    for (const e of answer?.entries || []) {
      yield;
      const vote = votes.get(e.id) || { listed: new Set(), results: new Map() };
      const row = rows.get(e.id) || { id: e.id, entry: e.entry, reruns: new Set(), finals: new Set() };
      rows.set(e.id, row); votes.set(e.id, vote);
      vote.listed.add(seat);
      for (const r of recordsIn(e.results, maxResults)) { vote.results.set(r, (vote.results.get(r) || new Set()).add(seat)); }
      for (const k of ['reruns', 'finals']) for (const x of recordsIn(e[k], 2 * maxResults)) row[k].add(x);
    }
  }
  const union = [];
  for (const e of rows.values()) { yield; rows.delete(e.id); union.push({ ...e, results: [...votes.get(e.id).results.keys()], reruns: [...e.reruns], finals: [...e.finals] }); }
  return { round: toHex(roundId), entries: yield* byIdSteps(union),
    seats: { needed: Math.floor(seats / 2) + 1, heard, silent, votes } };
}

/**
 * THE ROUND AS IT SETTLED, FROM A SEAT'S GET /audit-run, believed for nothing: each entry checked against its id, and each entry's run read off the
 * signatures. The run five seats signed FINAL is the one the round settled on (§13A: "FINAL takes 5 of 7 such signatures", and a settlement waits for it),
 * so a seat cannot say a run settled by saying so; with no FINAL shown it is the agreed first run, marked `finalProven: false`.
 *
 * WHOSE ENTRY IT IS, AND WHICH RUN IS ITS (kanban #6109): an entry id is the hash of bytes anyone can write and a signed result names no entry, so `run`
 * may be all the seats' answers (joinAuditRuns). An entry counts when more than half of the round's seats list it, or when five signed its run FINAL
 * (that signature names the entry); a run with no FINAL counts when more than half name it there and five signed it. Any other entry is `unsure`, the
 * text says why: a made-up one and an honest one few seats hold look the same here, so it is handed on and never dropped. Its run goes with it when
 * five signed that run and no entry that counts accounts for it: seats that lie cannot make such a run. Without it they show a run of the player's real
 * entry. An entry that counts with a run the seats do not settle is unsure too. Throws while no majority answers.
 * Answers [{ ...entryForSlash, entryId, federation, runId, outcome, score, finalProven, unsure }]; an entry with no agreed run has no outcome.
 * `spent`: the caller needs the rows of `run` no more, so each is let go once it is read (kanban #7530).
 */
export const settledEntries = (args, inPieces) => runSteps(settledSteps(args), inPieces);
function* settledSteps({ run, roundId, contract, committee, finalAfterMs, spent = false }) {
  const { entries, seats } = run && run.seats ? run : yield* joinSteps({ answers: new Map([['', yield* auditRunSteps(run, roundId)]]), seats: 1, roundId });
  if (!entries.length) return [];
  const { needed, heard, silent, votes } = seats;
  const names = (keys) => [...keys].map((k) => k.slice(0, 16)).join(', ') || 'none';
  if (heard.length < needed) throw new Error(`${heard.length} of the round's seats answer with its entries, ${needed} are needed: no answer from ${names(silent)}`);
  // true, false, or null while the silent seats could still tip it
  const counts = (by) => (by.size >= needed ? true : heard.length - by.size >= needed ? false : null);
  const sides = new Map();   // the text of who names a thing and who does not, one for every entry the same seats name (kanban #7530)
  const sidesOf = (by) => {
    const key = [...by].join();
    if (!sides.has(key)) sides.set(key, `${needed} are needed - with it ${names(by)}; without it ${names(heard.filter((k) => !by.has(k)))}; no answer from ${names(silent)}`);
    return sides.get(key);
  };
  const told = (id, by, what) => `entry ${id.slice(0, 16)}: ${by.size} seats ${what}, ${sidesOf(by)}`;
  const read = [], accounted = new Set(), none = new Map();
  for (const [i, e] of entries.entries()) {
    yield;
    // its bytes were held to its id by readAuditRun; the decoded entry is not kept, a long list of them fills the heap (kanban #7530)
    const x = decodeEntryContract(fromHex(e.entry)), eid = fromHex(e.id), vote = votes.get(e.id);
    if (spent) { entries[i] = null; votes.delete(e.id); }
    const results = new Map();    // run hex -> { outcome, score }
    const named = new Map();      // run hex -> { by: the seats naming it, records }, of the first runs alone
    for (const [hex, by] of vote.results) {
      const r = fromHex(hex);
      if (resultOfAnother(r, roundId, x.playerPubkey)) continue;
      try {
        const b = decodePlayerResult(splitSignedResult(r).body), k = toHex(runId(b));
        results.set(k, { outcome: b.outcome, score: b.score });
        const n = named.get(k) || { by: new Set(), records: [] };
        named.set(k, n);
        n.records.push(r);
        for (const seat of by) n.by.add(seat);
      } catch { /* not a result */ }
    }
    for (const r of e.reruns) { try { const b = decodeRerunResult(splitSignedRerun(fromHex(r)).body).result; results.set(toHex(runId(b)), { outcome: b.outcome, score: b.score }); } catch { /* not a re-run */ } }
    // WHEN A SEAT HELD A SIGNATURE IS ITS OWN WORD, so a FINAL counts here on its signed time alone: signed after the window's final_after
    const byRun = new Map();
    for (const f of e.finals) {
      try { const bytes = fromHex(f); const d = decodeFinalSig(splitSignedFinalSig(bytes).body); const k = toHex(d.runId); if (!byRun.has(k)) byRun.set(k, []); byRun.get(k).push({ bytes, seenMs: d.signedAtMs }); } catch { /* not a signature */ }
    }
    let settled = null, finalProven = false;
    for (const [k, list] of byRun) {
      if (!results.has(k)) continue;
      yield;
      if (finalSigned({ roundId, entryId: eid, runId: fromHex(k), records: list, committee, slots: contract.settlementSlots, finalAfterMs, verify: verifySchnorr }).ok) { settled = k; finalProven = true; }
    }
    const listed = finalProven || counts(vote.listed) === true;
    const player = toHex(x.playerPubkey), fed = entryFederation(contract, x);
    if (listed) for (const k of [settled, ...[...named].filter(([, n]) => counts(n.by)).map(([k]) => k)]) accounted.add(`${player}:${k}`);
    read.push({ id: e.id, owed: entryForSlash(x), federation: fed.ok ? toHex(fed.federationId) : null, player, by: vote.listed, results: results.size ? results : none, named: named.size ? named : none, settled, finalProven, listed });
  }
  const out = [];
  for (const [i, { id, owed, federation, player, by: listedBy, results, named, finalProven, listed, ...r }] of read.entries()) {
    yield;
    read[i] = null;   // let go as `out` grows
    let settled = r.settled, contested = null, doubt = null;
    for (const [k, { by, records }] of finalProven ? [] : named) {
      const said = listed ? counts(by) : false;
      if (said === false && accounted.has(`${player}:${k}`)) continue;
      yield;
      if (!verifiedFinal(records, { contract, signerNodes: committee }).final) continue;
      const why = told(id, by, `name its run ${k.slice(0, 16)}`);
      if (said && !settled) settled = k;
      else if (said === false) contested = { k, why };
      else doubt = { k, why };
    }
    const unsure = !listed ? told(id, listedBy, 'list it') : (doubt || (!settled && contested) || {}).why || null;
    if (unsure) settled = (doubt || contested || {}).k || null;
    out.push({ ...owed, entryId: id, federation, runId: settled, finalProven, unsure, ...(settled && results.has(settled) ? results.get(settled) : {}) });
  }
  return out;
}

const SLASH_HINT = 'arena';
/**
 * THE SLASHING TRANSACTION FOR A JUDGED PROOF, unsigned: its sighash and what its witness needs, and what it pays (§5A.3).
 * `bond` is { txid (internal order), vout, value (BigInt sat), script } as the chain holds it; `advert` the accused's (its template and maturity
 * rebuild the bond's tree); `entries` the round's as they settled (`settledEntries`); `signed` the contradicted run's { outcome, score } (kanban #975);
 * `truth` the corrections earlier proofs of this round made ([{ pubkey, outcome, score }]), `paid` what they pay (key hex -> msat): a late objection
 * adds its own. Only a run proven FINAL can have cost anybody: after an objection in time the result was corrected before any money moved.
 */
export function buildSlash({ verdict, bond, advert, contract, roundId, slashHeight, tipHeight, entries, signed = verdict.signed, truth = [], paid = new Map(), payoutShares = null, set, feeSats = 2000n, hint = new TextEncoder().encode(SLASH_HINT) }) {
  const h = slashHeightIsValid({ slashHeight, censusHeight: contract.censusHeight, tipHeight });
  if (!h.ok) return { ok: false, why: h.why };
  const pays = slashPays({ escrowSats: bond.value - feeSats, verdict, entries, contract, roundId, signed, truth, paid, payoutShares });
  if (!pays.ok) return pays;
  const spend = pathBSpend({ bond, advert, proofId: verdict.proofId, slashHeight, hint, set, feeSats });
  return spend.ok ? { ...spend, distribution: pays.distribution, truth: pays.truth } : spend;
}

export const bondKey = (bond) => `${bond.txid}:${bond.vout}`;
/** What a judged proof pays out of an escrow of `escrowSats`: its own slash's, or one another slash of the same bond left unpaid (kanban #6936). */
export function slashPays({ escrowSats, verdict, entries, contract, roundId, signed = verdict.signed, truth = [], paid = new Map(), payoutShares = null }) {
  const owed = slashLosses({ verdict, entries, contract, roundId, signed, truth, payoutShares });
  if (!owed.ok) return owed;
  try { return { ok: true, distribution: slashDistribution({ escrowSats, roundId, contract, losses: owed.losses, paid }), truth: owed.truth }; } catch (e) { return { ok: false, why: e.message }; }
}

async function medianTimeAt(rpc, height) {
  const at = Number((await rpc('getblockheader', [await rpc('getblockhash', [height])])).mediantime);
  if (!Number.isFinite(at)) throw new Error('the chain gives no median time');
  return at;
}
/** How long the escrow of a slash that paid nobody is held for a proof against the same bond that would pay players (kanban #6936): 30 days. */
export const SLASH_HOLD_S = 30 * 24 * 3600;
/**
 * WHEN THAT ENDS, by the chain's median time from the slash's own block, so neither a restart nor a lost state file moves it. Answers
 * { untilS, over }, or null while the slash `txid` has no confirmed, unspent escrow.
 */
export async function slashHold(rpc, txid) {
  const o = await rpc('gettxout', [txid, 1, false]);
  if (!o || !(o.confirmations >= 1)) return null;
  const tip = Number(await rpc('getblockcount'));
  const untilS = await medianTimeAt(rpc, tip - o.confirmations + 1) + SLASH_HOLD_S;
  return { untilS, over: await medianTimeAt(rpc, tip) >= untilS };
}

/** How far back this set's slashes are looked for: as long as an escrow is held, and five days in which an arbiter that was down still finds one unspent. */
export const SLASH_SCAN_S = SLASH_HOLD_S + 5 * 24 * 3600;
/** The newest blocks are read again each time, for another branch may replace them; what the blocks below them hold is kept. */
export const SLASH_SCAN_TOP = 100;
const SLASH_SCAN_STEP = 32;
/**
 * THE SLASHES OF THIS SET AS ITS CHAIN SHOWS THEM (kanban #6936): path B of a bond - a taproot script path through this set's slash leaf, so k members signed it - with
 * the commitment to its proof and this set's escrow. One into a federation's liquidation escrow (buildAbandonedSlash) is none: its hint names that federation.
 * `kept` { next, found } is the caller's state, written by `keep` after each step: a block below `next` is read once, and a stop goes on where it was.
 * `pruned({ from, first })`: the blocks from `from` up to `first` were to be read, and this node no longer has them.
 * Answers () -> bondKey -> { bond: { txid, vout }, proof, txid, slashHeight, escrowSats }, ids in display order.
 */
export function slashReader({ rpc, set, kept, keep = () => {}, pruned = () => {} }) {
  const escrow = escrowOutput({ arbitrationKeys: set.keys, k: set.k }, { tweakPoint, combine }), script = toHex(escrow.script), leaf = toHex(escrow.leafScript);
  const shown = (txid) => toHex([...txid].reverse());
  const slashIn = (raw) => {
    if (!Buffer.from(raw.buffer, raw.byteOffset, raw.length).includes(escrow.script)) return [];
    const t = parseTransaction(raw), c = arbitrationCommitmentIn(t.outputs), [input] = t.inputs, [spentBy, control] = t.witnesses[0]?.slice(-2) ?? [];
    // the last item is a control block. A v0 output's script could stand there too, with the leaf as mere data before it, but none that begins with this byte runs
    if (!control || (control[0] & 0xfe) !== TAPLEAF_VERSION) return [];
    if (!c || new TextDecoder().decode(c.hint) !== SLASH_HINT || toHex(spentBy) !== leaf || !t.outputs[1] || toHex(t.outputs[1].script) !== script) return [];
    return [{ bond: { txid: shown(input.previousTxid), vout: input.previousVout }, proof: toHex(c.proofId), txid: shown(t.txid), slashHeight: c.slashHeight, escrowSats: String(t.outputs[1].value) }];
  };
  const slashesOf = (block) => block.transactions.flatMap(slashIn);
  // by hash, and every height's hash asked each time: a block another branch replaced is out at once
  let newest = new Map();
  const readNewest = async (from, tip) => {
    const now = new Map(), hashes = await rpc.batch(Array.from({ length: tip - from + 1 }, (_, i) => ['getblockhash', [from + i]]));
    for (const hash of hashes) now.set(hash, newest.get(hash) ?? slashesOf(await blockOfHash(rpc, hash)));
    newest = now;
    return [...now.values()].flat();
  };
  // the first block of those days, by the median time, which never falls from one block to the next
  const start = async (tip) => {
    const afterS = await medianTimeAt(rpc, tip) - SLASH_SCAN_S;
    let low = 0, high = tip;
    while (low < high) { const mid = Math.floor((low + high) / 2); if (await medianTimeAt(rpc, mid) > afterS) high = mid; else low = mid + 1; }
    return low;
  };
  return async () => {
    const tip = Number(await rpc('getblockcount'));
    if (!(kept.next > tip - SLASH_SCAN_TOP)) {
      const first = Number((await rpc('getblockchaininfo', [])).pruneheight || 0), from = kept.next ?? await start(tip);
      if (first > from) pruned({ from, first });
      // where those days began is written at once: on a chain with fewer blocks than SLASH_SCAN_TOP no step below writes it, and a later start would begin later
      const fresh = kept.next === undefined;
      Object.assign(kept, { next: Math.max(first, from), found: kept.found || [] });
      if (fresh) keep();
    }
    while (kept.next <= tip - SLASH_SCAN_TOP) {
      const to = Math.min(tip - SLASH_SCAN_TOP, kept.next + SLASH_SCAN_STEP - 1);
      kept.found.push(...(await blocksOver(rpc, kept.next, to)).blocks.flatMap(slashesOf));
      kept.next = to + 1; keep();
    }
    return new Map([...kept.found, ...await readNewest(kept.next, tip)].map((x) => [bondKey(x.bond), x]));
  };
}

const isNamedClaim = (verdict) => verdict.offence === OFF_TABLE_CLAIM || verdict.offence === FORFEIT_OF_LOST_ENTRY;
/** Whether the round as it settled can show a loss at all (kanban #6109): a named claim's, or that of a run a replay contradicts. Every other offence pays no player. */
export const canOwe = (verdict) => isNamedClaim(verdict) || (verdict.offence !== TWO_RESULTS && !!verdict.replayed);

/**
 * A judged proof as an escrow's closing reads it, over `contracts`, those of the entries the round's first closing fixed, and of no others (spec ruling, #6134 comment 19744 A). What an
 * off-table claim took out of the round depends on whose keys are players' there; the judge reads that with the entries in this seat's own store, which are not every signer's.
 */
export const overEntries = (verdict, contracts) => (verdict.payees ? { ...verdict, leftMsat: leftTheRound({ spends: verdict.spends, entryKeys: entryPayeeKeys(contracts), payees: verdict.payees }).msat } : verdict);

/** A player may have two entries: one with a run goes first. */
export const runsFirst = (list) => [...list.filter((e) => e.outcome), ...list.filter((e) => !e.outcome)];
/** Player hex -> the entry a table or a closing names for them: the one with a run. */
export const chosenOf = (list, inPieces) => runSteps(chosenSteps(list), inPieces);
function* chosenSteps(list) {
  const chosen = new Map();
  for (const has of [false, true]) for (const e of list) { yield; if (!!e.outcome === has) chosen.set(toHex(e.playerPubkey), e); }
  return chosen;
}

/**
 * THE READING HANDED TO THE TABLE (kanban #6109), for a seat's table and the arbitration tool's (kanban #6136), here and nowhere else. `read` is settledEntries'
 * answer: its entries count, `unsure` ones may be an honest player's that few seats hold and are never taken as absent. One that can move money either way may be
 * hidden by another, so the table waits for each of them: it has a run, or the proof's rows or claims name its player, or it could be the lost entry itself. The
 * rest are compared. `owedBy(entries)` is asked once those waits are past: { ok: true, owedOf(list) - what a table of `list` owes, slashLosses' answer or a promise of it }, or
 * { ok: false, why }, a wait of the caller's own. Answers { ok: true, entries, owed, chosen (player hex -> the entry a table names) }, or { ok: false, why,
 * because - why each entry it waits for could matter }. `corrected`: an earlier proof of the round corrected a result, so a table can owe whatever this offence is.
 */
export async function tableReading({ verdict, read, owedBy, corrected = false }) {
  // every entry gone through in short pieces: `read` and `verdict` are the caller's own and change under none of them (kanban #7530)
  const breathe = breather();
  const where = async (list, keep) => { const out = []; for (const e of list) { await breathe(); if (keep(e)) out.push(e); } return out; };
  const firstRuns = async (list) => [...await where(list, (e) => e.outcome), ...await where(list, (e) => !e.outcome)];   // runsFirst
  // an offence that pays no player, with no correction to follow, asks for none of this: its table is empty whatever the entries are
  const unsure = canOwe(verdict) || corrected ? await where(read, (e) => e.unsure) : [], entries = await firstRuns(unsure.length ? await where(read, (e) => !e.unsure) : read);
  const waitsOn = (e, because) => ({ ok: false, why: `the losses depend on an entry few of the round's seats list - ${e.unsure}`, because });
  const short = (e) => e.entryId.slice(0, 16);
  const playerOf = (e) => toHex(e.playerPubkey), playersOf = async (list, keep) => { const players = new Set(); for (const e of list) { await breathe(); if (keep(e)) players.add(playerOf(e)); } return players; };
  const truth = new Set((verdict.truth || []).map((t) => toHex(t.pubkey))), claimed = new Set((verdict.spends || []).filter((s) => s.kind === 'claim').map((s) => String(s.lock.refund_pk).toLowerCase()));
  const paying = await playersOf(entries, (e) => e.activated), withRun = await playersOf(entries, (e) => e.outcome);
  const lost = verdict.offence === FORFEIT_OF_LOST_ENTRY ? toHex(verdict.playerPubkey) : null;
  const canMove = (e) => {
    const player = playerOf(e);
    if (e.runId) return 'it has a run';
    if (truth.has(player)) return 'the proof\'s rows name its player';
    if (player === lost && !withRun.has(player)) return 'it could be the lost entry';
    return claimed.has(toHex(refundKeyOf(e.playerPubkey))) && (truth.size > 0 || !paying.has(player)) ? 'the proof claims its player\'s lock' : null;
  };
  const because = [], open = await where(unsure, (e) => { const why = canMove(e); if (why) because.push(`${why} (${short(e)})`); return why; });
  if (open.length) return waitsOn(open[0], because.join(', '));
  const by = await owedBy(entries);
  if (!by.ok) return by;
  // WHAT A TABLE READS OF THE ENTRIES WITH NO RUN (kanban #7530): an entry with no run weighs there by its player's key, the first or the
  // last of a key deciding, and by there being one with a stake at all. So of a key the round or the proof names, the first and the last entry with a
  // stake and without one stand for those between; of all other keys together, the same. The proof's rows give a run to every entry of their players:
  // each of those is read. What was staked is read for a claim with such rows alone: there the first and the last of each stake stand
  const named = new Set([...withRun, ...(verdict.playerPubkey ? [toHex(verdict.playerPubkey)] : [])]);
  const byStake = verdict.offence === OFF_TABLE_CLAIM && truth.size > 0;
  const tableOf = async (list) => {
    const reads = new Set(), first = new Map(), last = new Map();
    for (const e of list) {
      await breathe();
      const player = playerOf(e);
      if (e.outcome || truth.has(player)) { reads.add(e); continue; }
      const k = `${named.has(player) || claimed.has(toHex(refundKeyOf(e.playerPubkey))) ? `${player}:${byStake ? `${e.stakeMsat}:${e.feeMsat}:${e.donationMsat}` : e.activated}` : e.activated}`;
      if (!first.has(k)) first.set(k, e);
      last.set(k, e);
    }
    for (const ends of [first, last]) for (const e of ends.values()) { await breathe(); reads.add(e); }
    return by.owedOf(await where(list, (e) => reads.has(e)));
  };
  const owed = await tableOf(entries);
  // One with a stake turns a forfeit's rule, whichever it is; one without only takes from its own player. So these two readings stand for every other
  const rowsOf = async (o, list) => { const named = await chosenOf(list, true); return o.ok ? [...o.losses].map(([k, v]) => `${k} ${v} ${named.get(k)?.entryId}`).sort().join() : o.why; };
  for (const taken of unsure.length ? [(e) => !e.activated, () => true] : []) {
    const more = await where(unsure, taken), list = await firstRuns(await where(read, (e) => !e.unsure || taken(e)));
    if (await rowsOf(await tableOf(list), list) !== await rowsOf(owed, entries)) return waitsOn(more[0], `the table is another one with the entries few seats list (${more.map(short).join(', ')})`);
  }
  return { ok: true, entries, owed, chosen: await chosenOf(entries, true) };
}

/**
 * WHO A JUDGED PROOF HARMED, AND BY HOW MUCH (§5A.3 real loss): the entries the offence names, against the round as it settled, with the truth the replay gave where the round
 * settled on the false run. Shared by path B here and a template-3 release or fallback (slash-release-run.js), so both pay one loss the same way. Answers { ok, losses (Map key hex ->
 * msat), truth } or { ok: false, why }. Only a run proven FINAL can have cost anybody: after an objection in time the result was corrected before any money moved.
 */
export const slashLosses = (args, inPieces) => runSteps(slashLossesSteps(args), inPieces);
function* slashLossesSteps({ verdict, entries, contract, roundId, signed = verdict.signed, truth = [], payoutShares = null, settled = true }) {
  // THE NAMED CLAIM'S ROWS (a) AND (b) (RULED 2026-11-06, kanban #1146 B): #976's rule on what the judge read of the transaction - one function for path B,
  // a template-3 release and its fallback. `settled` false: (b)'s round still has unsettled locks at the cap, each read as gone back to its player
  if (isNamedClaim(verdict)) {
    let got; try { got = yield* namedClaimSteps({ held: verdict, entries, roundId, minScore: contract.minScore, payoutShares, settled, protocolVersion: contract.protocolVersion }); } catch (e) { return { ok: false, why: e.message }; }
    return got.ok ? { ok: true, losses: got.losses, truth: [], level: got.level } : got;
  }
  const harmed = yield* affectedSteps({ offence: verdict.offence, playerPubkey: verdict.playerPubkey, entries, signed, replayed: verdict.replayed });
  if (!harmed.ok) return { ok: false, why: harmed.why };
  let named = null;
  for (const e of entries) { yield; if (toHex(e.playerPubkey) === toHex(verdict.playerPubkey)) { named = e; break; } }
  const settledOnFalse = !!(canOwe(verdict) && named && named.finalProven && named.runId === verdict.contradictedRunId);
  const correct = [...truth.filter((t) => toHex(t.pubkey) !== toHex(verdict.playerPubkey)), ...(settledOnFalse ? [{ pubkey: verdict.playerPubkey, outcome: verdict.replayed.outcome, score: verdict.replayed.score }] : [])];
  try { return { ok: true, losses: yield* realLossesSteps({ roundId, entries, truth: correct, affected: harmed.affected, minScore: contract.minScore, payoutShares, protocolVersion: contract.protocolVersion }), truth: correct }; }
  catch (e) { return { ok: false, why: e.message }; }
}

/** PATH B OF A BOND INTO THE ESCROW (5A.3B step 4): the output rebuilt from the node's advertisement and held to it, and the unsigned spend committing to `proofId`. */
function pathBSpend({ bond, advert, proofId, slashHeight, hint, set, feeSats }) {
  const maturity = bondMaturityOf(advert, { genesisMaturity: genesisFor(set.network).bondMaturity, network: set.network });
  if (!maturity.ok) return { ok: false, why: maturity.why };
  const nodeKey = advert.nodePubkey;
  const internalKey = bondInternalKey({ nodeKey, arbitrationKeys: set.keys }, { combine }).internalKey;
  const tree = bondOutputKey({ nodeKey, arbitrationKeys: set.keys, arbitrationK: set.k, bondMaturity: maturity.maturity, internalKey }, { tweakPoint, combine });
  if (!tree.ok) return { ok: false, why: tree.why };
  if (toHex(bond.script.subarray(2, 34)) !== toHex(tree.outputKey)) return { ok: false, why: 'that output is not the bond this node\'s advertisement builds' };
  const escrow = escrowOutput({ arbitrationKeys: set.keys, k: set.k }, { tweakPoint, combine });
  const built = arbitrationSpend({ bond, proofId, slashHeight, hint, feeSats, escrowScript: escrow.script });
  if (!built.ok) return built;
  const leaf = tapLeafHash(slashLeaf(set.keys, set.k));
  return { ok: true, built, leaf, sighash: arbitrationSighash(built, leaf), controlBlock: controlBlockFor('slash', tree).controlBlock };
}

/**
 * THE JUDGEMENT OF AN ABANDONMENT'S PROOF (§23A.5, RULED 2026-11-02, kanban #1058, #1059, #1062, #1065). `proofBytes`, the proof with the signed record in it, are what a seat handed over, believed
 * for nothing: the record is held to its threshold of bonded guardians against `census`, this reader's own entries at the record's height, it must be the proof's federation's,
 * and the row it holds must name the proof's node and proof_ref. Then abandonedSlashStands over
 * `bonds`, this reader's own census, with the network's ABANDONED_SLASH_HEIGHT or `from`. Answers { slashed, offence, proofId (the hash a slash commits to), proofRef, federation, node, output,
 * bondSpent, why }; a template-3 output comes back judged, for the census key's holders: path B is not this set's on such a bond.
 */
export function judgeAbandoned({ proofBytes, census, bonds, networkId, inviteFederationId, from = abandonedSlashPoint(networkOf(networkId)), guardianKeys = null, nodesOf = guardianNodesOf }) {
  const no = (why) => ({ slashed: false, why }), unsure = (why) => ({ slashed: undefined, why });
  let p; try { p = decodeAbandonedProof(proofBytes); } catch (e) { return no(`that is no proof of an abandonment: ${e.message}`); }
  let r; try { r = splitSignedRecord(p.record).record; } catch (e) { return no(`that record does not stand: ${e.message}`); }
  const listed = !!nodesOf(r.federationId), regtest = networkOf(networkId) === 'regtest';
  // an empty list is no keys, not a config that names none: it must end in "cannot say" below, not in "no" (on regtest it reads as before)
  const keys = !regtest && Array.isArray(guardianKeys) && !guardianKeys.length ? null : guardianKeys;
  const v = verifyFederationRecord(p.record, { census: guardianCensus(r.federationId, census, nodesOf), verify: verifySchnorr, inviteFederationId, networkId, guardianKeys: keys });
  if (!v.ok && !v.short) return no(`that record does not stand: ${v.why}`);
  if (toHex(r.federationId) !== toHex(p.federationId)) return no('that record is another federation\'s');
  const hex = (x) => (typeof x === 'string' ? x : toHex(x));
  const ask = (list) => abandonedSlashStands({ record: r, nodePubkey: p.nodePubkey, proofRef: p.proofRef, bonds: list, txid: toHex(p.txid), vout: p.vout, from });
  let stands = ask(bonds), ended = false;
  // the named output is of that node and already started or spent: the other checks are run on it as if it stood, and `ended` says it does not
  const gone = (b) => !!(b.hold || b.spent || b.spentBy) && hex(b.pubkey) === hex(p.nodePubkey) && hex(b.txid) === hex(p.txid) && b.vout === p.vout;
  if (!stands.ok && (bonds || []).some(gone)) {
    // its own spend stays readable as the row's proof, beside the output it is stripped from
    const spends = bonds.filter((b) => gone(b) && b.spentBy).map((b) => ({ ...b, txid: '', vout: -1, hold: undefined }));
    const again = ask([...bonds.map((b) => (gone(b) ? { ...b, hold: undefined, spent: undefined, spentBy: undefined } : b)), ...spends]);
    if (again.ok) { stands = again; ended = true; }
  }
  if (!stands.ok) return no(stands.why);
  if (!listed && !regtest) return unsure('no list of that federation\'s guardians is held here');
  if (!keys && !regtest) return unsure('this node holds no keys of that federation');
  // a listed federation's pinned threshold counts too: the record's nominal is its own word
  const need = pinnedThreshold(r.federationId, nodesOf), few = !v.ok ? v.why : need !== null && v.signers < need ? `${v.signers} of them signed it, and this federation needs ${need}` : null;
  if (few) return listed ? unsure(`its own guardians did not sign that record to the threshold: ${few}`) : no(`that record does not stand: ${few}`);
  // the accused's own word that it guards there (regtest too)
  const row = abandonedRows(r, from).find((x) => hex(x.nodePubkey) === hex(p.nodePubkey) && hex(x.proofRef) === hex(p.proofRef));
  // at the record's height or today (kanban #8028): an accused who drops the federation afterwards is still judged
  const named = [census, bonds].some((list) => namesGuardian(list, p.nodePubkey, r.federationId, row.peerKey));
  if (!named) return unsure('the accused does not name that federation with that guardian key in its own advert');
  // only the chain's word counts until vouchers are in force (ruling 23643)
  if (!stands.bondSpent) return unsure('that is a filed absence, no spend of the bond read on the chain: it slashes nobody until vouchers are in force');
  if (ended) return { slashed: false, ended: true, why: 'that output is started or spent already: nothing of it is left to slash' };
  return { slashed: true, offence: stands.kind, proofId: abandonedProofId(proofBytes), proofRef: toHex(stands.proofRef), sinceHeight: stands.sinceHeight, federation: toHex(r.federationId), node: toHex(stands.nodePubkey), output: stands.output, bondSpent: stands.bondSpent, why: stands.why };
}

/**
 * THE SLASH OF AN OUTPUT A ROW LEFT, unsigned: path B committing to the proof's hash, the federation in the hint, and the whole output less the fee into the liquidation escrow (§23A.5, as for
 * abandonment by absence). It waits there for the federation's end, so nothing here says who it pays. Answers what buildSlash does, less its distribution, so memberSign and assemble take it.
 */
export function buildAbandonedSlash({ verdict, bond, slashHeight, tipHeight, recordHeight, set, feeSats = 2000n }) {
  const h = slashHeightIsValid({ slashHeight, censusHeight: recordHeight, tipHeight });
  if (!h.ok) return { ok: false, why: h.why };
  return pathBSpend({ bond, advert: verdict.output.advert, proofId: verdict.proofId, slashHeight, hint: fromHex(verdict.federation), set, feeSats });
}

/**
 * AN ESCROW INTO ONE FEDERATION (§23A.5 step 4): the set's spend of an escrow output (`escrow`: { txid
 * (internal order), vout, value }) to the peg-in script `toScript`. The escrow must be the set's own escrowOutput; answers
 * the same shape as buildSlash, so memberSign and assemble take it as they take path B.
 */
export function buildEscrowPegin({ escrow, set, toScript, feeSats = 1000n }) {
  const out = escrowOutput({ arbitrationKeys: set.keys, k: set.k }, { tweakPoint, combine });
  if (escrow.script && toHex(escrow.script) !== toHex(out.script)) return { ok: false, why: 'that output is not this arbitration set\'s escrow' };
  const built = escrowSpend({ escrow: { ...escrow, script: out.script }, toScript, feeSats });
  if (!built.ok) return built;
  return { ok: true, built, leaf: out.leaf, sighash: arbitrationSighash(built, out.leaf), controlBlock: out.controlBlock, escrow: out };
}

// AFTER PATH B (§5A.3, §5A.3B step 5, §27A.9.2): once the slash is confirmed its escrow is spent by k of the set, one peg-in per federation, to a
// peg-in address of the arbiter's own client of that federation (`dirOf`, through the stake-lock tool `bin`), and claimed. Each player's loss is locked to
// refundKeyOf(their entry key), the key a settlement's payout names, so the page collects it the same way; the rest of that federation's claim is a
// payout contract to its reserve key, which enters as any reserve (`slash` in GET /reserves). What did not fit went back to the same escrow, and a later pass
// spends it when a federation has room. Each step is kept (`keep`, the service's state file) before the next, so a restart picks up where it stopped.
// `federations()` is the view planEscrowSpend reads, `rpc` the arbiter's own bitcoind.
export async function payOutSlash({ proof, v, set, rpc, keep = () => {}, say = () => {}, bin, dirOf, federations = async () => [], retired = [], feeSats = 1000n, pegInFeeSats = 1000n, env: runEnv = process.env, payee = (federation, key) => ({ key }) }) {
  if (!bin) return { why: 'no stake-lock tool here (ARENA_STAKE_LOCK_BIN)' };
  const { execFile } = await import('node:child_process');
  const run = (dir, args, timeoutMs = 120000) => new Promise((done) => execFile(bin, [...args, '--data-dir', dir], { timeout: timeoutMs, maxBuffer: 1 << 24, env: runEnv },
    (err, out) => { const line = String(out || '').split('\n').find((l) => l.startsWith('{')); done(line ? JSON.parse(line) : { error: String((err && err.message) || 'no answer').slice(0, 200) }); }));
  const escrow = escrowOutput({ arbitrationKeys: set.keys, k: set.k }, { tweakPoint, combine });
  v.stages = v.stages || [];
  let stage = v.stages[v.stages.length - 1];
  if (stage && stage.pending) {
    const r = await resumeIntent(rpc, stage.pending, stage.pending.input);
    if (!r.ok) { v.stages.pop(); keep(); return { why: `the recorded escrow spend is refused: ${r.why}` }; }
    delete stage.pending; keep();
    say({ proof: proof.slice(0, 16), escrowSpent: stage.txid, resumed: r.landed ? 'found' : r.inferred ? 'its input is spent' : 'sent again' });
  }
  if (!stage || stage.done) {
    const first = !stage;
    const out = first ? { txid: v.posted, vout: 1, sats: v.escrowSats } : stage.kept;
    if (!out) { v.settled = true; keep(); return { paid: (v.payouts || []).length, reserves: (v.reserves || []).length }; }
    const o = await rpc('gettxout', [out.txid, out.vout, false]).catch(() => null);
    if (!o || o.scriptPubKey.hex !== toHex(escrow.script) || BigInt(Math.round(o.value * 1e8)) !== BigInt(out.sats)) return { why: 'no unspent escrow of that amount (not seen yet, or spent)' };
    if (!(o.confirmations >= 1)) return { why: 'the escrow is not confirmed yet' };
    const plan = planEscrowSpend({ escrowSats: BigInt(out.sats), feeSats, pegInFeeSats, players: first ? v.players : [], federations: await federations(), retired });
    if (!plan.ok) return { why: plan.why };
    const pegIns = [];
    for (const p of plan.pegIns) {
      const dir = dirOf(p.federation);
      if (!dir) return { why: `no client of federation ${p.federation.slice(0, 16)} here` };
      const addr = await run(dir, ['--mode', 'pegin-address']);
      if (!addr.address) return { why: `no peg-in address: ${addr.error || JSON.stringify(addr)}` };
      // WHAT THE CLIENT HELD BEFORE THIS PEG-IN CAME (kanban #4781, as payOutLiquidation since #326): a legacy-wallet claim that went through
      // outside a recorded pass (a stop mid-claim, the tool ending at its timeout) is read as the rise over this mark, never more than the peg-in
      const bal = await run(dir, ['--mode', 'balance']);
      const mark = bal && bal.msat !== undefined && /^\d+$/.test(String(bal.msat)) ? { balanceBeforeMsat: String(bal.msat) } : {};
      pegIns.push({ federation: p.federation, reserveKey: p.reserveKey, sats: String(p.sats), playersMsat: String(p.playersMsat), address: addr.address, ...mark, script: fromHex((await rpc('validateaddress', [addr.address])).scriptPubKey) });
    }
    const payees = pegIns.map((p) => ({ script: p.script, sats: BigInt(p.sats), pays: `the peg-in of ${p.federation.slice(0, 16)}` }));
    if (plan.keptSats > 0n) payees.push({ script: escrow.script, sats: plan.keptSats, pays: 'what does not fit: the same escrow' });
    const built = escrowSplitSpend({ escrow: { txid: fromHex(out.txid).reverse(), vout: out.vout, value: BigInt(out.sats), script: escrow.script }, payees, feeSats });
    if (!built.ok) return { why: built.why };
    const slash = { built, sighash: arbitrationSighash(built, escrow.leaf), controlBlock: escrow.controlBlock };
    const signed = assemble({ slash, signatures: set.members.slice(0, set.k).map((m) => ({ key: m.key, sig: memberSign(m, slash.sighash) })), set });
    if (!signed.ok) return { why: signed.why };
    // THE STAGE IS RECORDED BEFORE ITS BROADCAST (kanban #1232): a lost answer left the escrow spent, no stage kept, and every later
    // pass "no unspent escrow" - the peg-ins never claimed. A pending stage is resumed by resumeIntent above.
    const txid = await txidOf(rpc, signed.hex);
    const stageOf = (t) => ({ txid: t, feeSats: String(feeSats), players: first, pegIns: pegIns.map(({ script, ...p }, i) => ({ ...p, vout: i })),
      kept: plan.keptSats > 0n ? { txid: t, vout: pegIns.length, sats: String(plan.keptSats) } : null });
    if (txid) { stage = { ...stageOf(txid), pending: { txid, hex: signed.hex, input: { txid: out.txid, vout: out.vout } } }; v.stages.push(stage); keep(); }
    const sent = await post(rpc, signed.hex);
    if (!sent.ok) { if (txid) { v.stages.pop(); keep(); } return { why: sent.why }; }
    if (txid) { delete stage.pending; keep(); } else { stage = stageOf(sent.txid); v.stages.push(stage); keep(); }
    say({ proof: proof.slice(0, 16), escrowSpent: sent.txid, pegIns: stage.pegIns.map((p) => ({ federation: p.federation.slice(0, 16), sats: p.sats })), keptSats: String(plan.keptSats) });
  }
  let waits = null;   // a federation whose reserve key waits (kanban #8032): the others are paid
  for (const p of stage.pegIns) {
    const dir = dirOf(p.federation);
    if (!dir) return { why: `no client of federation ${p.federation.slice(0, 16)} here` };
    if (!p.claimedMsat) {
      // THE CLAIM OF THIS STAGE'S OWN DEPOSIT (kanban #4781, the gap in #326 and #1093): it was read as the balance's rise during one pegin-claim.
      // A walletv2 client has one peg-in address, so one slash booked another's deposit (and paid it to the reserves) while the other waited
      // for good; a claim credited while the arbiter was stopped mid-claim was never seen. Now the deposit is named by its outpoint and sats and
      // a walletv2 answer must say what THAT outpoint was credited; the legacy wallet (one address per deposit) reads the rise, or the rise over
      // the mark kept before the escrow spend. Never more than the peg-in carried.
      const outpoint = `${stage.txid}:${p.vout}`;
      const cap = BigInt(p.sats) * 1000n;
      const c = await run(dir, ['--mode', 'pegin-claim', '--address', p.address, '--outpoint', outpoint, '--sats', String(p.sats), '--timeout-s', '840'], 900000);
      const int = (x) => (typeof x === 'number' && Number.isSafeInteger(x) && x >= 0) || (typeof x === 'string' && /^\d+$/.test(x)) ? BigInt(x) : null;
      let got = 0n;
      if (c.claimed_msat !== undefined && c.claimed_msat !== null) {
        if (c.outpoint && String(c.outpoint).toLowerCase() !== outpoint.toLowerCase()) return { why: `the tool claimed ${c.outpoint}, not ${outpoint}` };
        got = int(c.claimed_msat) ?? 0n;
      } else if (c.kind === 'walletv2') {
        return { why: 'this stake-lock tool claims a walletv2 peg-in by the balance, not by its outpoint: rebuild it (kanban #1093, #4781)' };
      } else {
        const before = int(c.balance_before_msat), after = int(c.balance_after_msat);
        got = before !== null && after !== null && after > before ? after - before : 0n;
        if (got <= 0n && p.balanceBeforeMsat !== undefined) {
          const b = await run(dir, ['--mode', 'balance']);
          const now = b ? int(b.msat) : null;
          const rose = now !== null ? now - BigInt(p.balanceBeforeMsat) : 0n;
          if (rose > 0n && rose <= cap) { got = rose; say({ proof: proof.slice(0, 16), federation: p.federation.slice(0, 16), claimedOutsideAPass: String(rose) }); }
        }
      }
      if (got <= 0n) return { why: `the peg-in is not claimed yet: ${c.error || JSON.stringify(c)}` };
      if (got > cap) return { why: `the tool answers ${got} msat claimed for a peg-in of ${p.sats} sats: not this deposit alone` };
      p.claimedMsat = String(got); keep();
    }
    if (p.paidTxid || p.paidNothing) continue;
    // THE LOSSES FIRST, WHOLE WHILE THE CLAIM CARRIES THEM, THE REST TO THE RESERVE KEY; a bond too short pays them pro rata and the next proof pays the rest
    const spendable = BigInt(p.claimedMsat) - REMAINDER_FEE_MARGIN_MSAT;
    const due = stage.players ? v.players.filter((x) => x.federation === p.federation) : [];
    const want = due.reduce((t, x) => t + BigInt(x.msat), 0n);
    const pays = due.map((x) => ({ x, key: toHex(refundKeyOf(fromHex(x.key))), msat: want <= spendable ? BigInt(x.msat) : (BigInt(x.msat) * (spendable > 0n ? spendable : 0n)) / want }));
    const rest = spendable - pays.reduce((t, x) => t + x.msat, 0n);
    // THE RESERVE KEY IS THE ONE `payee` ALLOWS (kanban #8032, reserve-payee.js): another one waits, this federation's one payout with it
    if (p.reserveKey && rest > 0n && !p.pay?.list) {
      const to = payee(p.federation, p.reserveKey);
      if (!to.key) { waits = to.why; continue; }
      p.reserveKey = to.key;
    }
    let toReserves = p.reserveKey && rest > 0n ? rest : 0n;
    const list = [...pays.map((x) => `${x.key}:${x.msat}`), ...(toReserves > 0n ? [`${p.reserveKey}:${toReserves}`] : [])];
    if (!list.length && payoutOf(p.pay) !== PAYOUT.ASKED) { p.paidTxid = null; p.paidNothing = true; keep(); continue; }
    // THE PAYOUT ONCE (kanban #1174, keyed-payout.js): ASKED - its key (the proof, the stage, the federation) and its list - written before the tool;
    // after a stop the recorded list is read back under its key (the pays below are taken from it), never paid twice
    if (!p.pay) p.pay = {};
    const asList = list.map((x) => { const [key, msat] = x.split(':'); return { key, msat }; });
    const got = await keyedPay({ rec: p.pay, save: keep, list: asList, key: `slash-arb:${proof}:${v.stages.length - 1}:${p.federation}`, ...runPayouts((args) => run(dir, args, 300000)) });
    if (!got.ok) return { why: `no payout transaction: ${got.why}`, held: !!got.held };
    if (p.pay.list) {   // what was paid is the recorded list (a pay after a stop pays it, not one worked out again)
      const at = new Map(p.pay.list.map((x) => [x.key.toLowerCase(), BigInt(x.msat)]));
      for (const x of pays) x.msat = at.get(x.key.toLowerCase()) ?? 0n;
      if (p.reserveKey) toReserves = at.get(String(p.reserveKey).toLowerCase()) ?? 0n;
    }
    const paid = { txid: got.txid, payouts: got.payouts };
    const rowOf = (key) => (paid.payouts || []).find((y) => String(y.refund_pk).toLowerCase() === key.toLowerCase());
    v.payouts = [...(v.payouts || []), ...pays.map(({ x, key, msat }) => { const y = rowOf(key); x.paidMsat = String(msat);
      return { round: x.round || v.round, entry: x.entry || v.entry, federation: p.federation, refundPk: key, msat: String(msat), txid: paid.txid, outIdx: y ? y.out_idx : null, contractId: y ? y.contract_id : null }; })];
    if (toReserves > 0n) { const y = rowOf(p.reserveKey); v.reserves = [...(v.reserves || []), { federation: p.federation, reserveKey: p.reserveKey, msat: String(toReserves), txid: paid.txid, outIdx: y ? y.out_idx : null, contractId: y ? y.contract_id : null }]; }
    p.paidTxid = paid.txid; keep();
    say({ proof: proof.slice(0, 16), federation: p.federation.slice(0, 16), paid: pays.length, reservesMsat: String(toReserves), txid: paid.txid });
  }
  if (waits) return { why: waits };
  stage.done = true;
  if (!stage.kept) v.settled = true;
  keep();
  return { paid: (v.payouts || []).length, reserves: (v.reserves || []).length };
}

/** One member's signature: its own key over the spend's sighash, nothing else. */
export const memberSign = (member, sighash) => schnorr.sign(sighash, member.secret);

/**
 * THE SIGNED TRANSACTION, ONLY FROM k VERIFIED SIGNATURES. `signatures` is [{ key, sig }]; each is checked against its
 * key and the sighash, and a key outside the set counts for nothing. Fewer than k: refused, nothing to post.
 */
export function assemble({ slash, signatures, set }) {
  const byKey = new Map();
  const members = new Set(set.keys.map(toHex));
  for (const { key, sig } of signatures) {
    const k = toHex(key);
    if (!members.has(k)) continue;
    let good = false; try { good = schnorr.verify(sig, slash.sighash, key); } catch { good = false; }
    if (good) byKey.set(k, sig);
  }
  if (byKey.size < set.k) return { ok: false, why: `${byKey.size} valid arbitration signatures, and path B needs ${set.k}: nothing is posted` };
  const w = arbitrationWitness({ arbitrationKeys: set.keys, k: set.k, signatures: byKey, controlBlock: slash.controlBlock });
  if (!w.ok) return w;
  const bytes = arbitrationTransaction(slash.built, w.witness);
  return { ok: true, hex: toHex(bytes), signers: byKey.size };
}

/**
 * A TRANSACTION THE ARBITER RECORDED BEFORE IT BROADCAST IT, FOUND (kanban #1232): in the mempool or a block (getrawtransaction), or its output
 * `vout` unspent in either (gettxout) - then it was posted, whatever answer its broadcast got. False when neither knows it.
 */
export async function intentLanded(rpc, txid, vout = 1) {
  try { if (await rpc('getrawtransaction', [txid])) return true; } catch { /* no txindex, or not there */ }
  try { if (await rpc('gettxout', [txid, vout, true])) return true; } catch { /* not there */ }
  return false;
}
/** WRITTEN WHOLE OR NOT AT ALL (kanban #1232): a temp file, synced, renamed over `path` - a stop mid-write leaves the last good file. */
export function writeJsonAtomic(path, value, { fs = null } = {}) {
  const f = fs || nodeFs;
  const tmp = `${path}.tmp`;
  f.writeFileSync(tmp, JSON.stringify(value, null, 1));
  try { const fd = f.openSync(tmp, 'r'); f.fsyncSync(fd); f.closeSync(fd); } catch { /* synced as the file system allows */ }
  f.renameSync(tmp, path);
}

/** TESTMEMPOOLACCEPT, THEN BROADCAST - never the other way: `rpc(method, params)` is the arbiter's own bitcoind. */
/**
 * THE SPENT SET A LIQUIDATION IS PAID AGAINST, FROM EVERY SEAT (kanban #1236, audit 2 #1204 RES-4): the arbiter took the first copy the
 * first seat listed, unchecked - a seat holding an older session (or none after a restart, or one serving an old signed copy) let notes
 * already redeemed in the federation be claimed and paid from the escrow. `listings` are the seats' GET /liquidations rows of one
 * federation. The record is the one most seats list (a seat can list a wrong one, not outvote the rest); every copy any seat lists is
 * checked against it (spentSetStands: of that federation, signed by one of its guardians) and the newest session signed wins
 * (newestSpentSet). Answers { spentNonces, session, signers } or { spentNonces: null, why }.
 */
export function spentSetFromSeats(listings, { verify, readRecord = (hex) => splitSignedRecord(fromHex(hex)).record, record: given = null, haltSession: verifiedHalt, seatCount = 0 }) {
  const votes = new Map();
  for (const l of listings || []) { const r = l && (l.record || l.haltRecord); if (typeof r === 'string' && r) votes.set(r, (votes.get(r) || 0) + 1); }
  const recHex = [...votes.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map((e) => e[0])[0] || null;
  // THE VERIFIED HALT RECORD, when the caller holds one (kanban #2617): the copies are checked against it, not against the one most listings name
  if (!given && !recHex) return { spentNonces: null, why: 'no seat lists the federation\'s record: no spent set can be checked' };
  let record = given; if (!record) { try { record = readRecord(recHex); } catch (e) { return { spentNonces: null, why: `the record the seats list does not read: ${e.message}` }; } }
  if (!record) return { spentNonces: null, why: 'the record the seats list does not read' };
  const copies = []; const seen = new Set();
  for (const l of listings || []) {
    for (const c of l && l.spentSet && Array.isArray(l.spentSet.copies) ? l.spentSet.copies : []) {
      const k = `${c && c.spentSet}:${c && c.signature}`; if (seen.has(k)) continue; seen.add(k);
      try { copies.push({ ...decodeSpentSet(fromHex(String(c.spentSet))), signature: fromHex(String(c.signature)) }); } catch { /* not a copy */ }
    }
  }
  // THE HALT'S BOUND (kanban #1262): the halt proof's session + 1
  // ... ONLY FROM A VERIFIED HALT PROOF OR A STRICT MAJORITY OF THE SEATS (kanban #4714, audit wf20 d1-collusion-halt-1): it was the session most of
  // the listings that carry one name, ties to the lowest - for a federation halted by a signed HALTED record (or a theft mark) every honest seat lists
  // haltProof: null, so one hostile seat's unsigned { session: 0 } set the bound to 1, every honest guardian copy (session 41) was refused, spentNonces
  // was null and notes the federation had redeemed were claimed and paid again from the escrow. Now `haltSession` (the session of a halt proof the
  // caller verified itself; null: none, no bound) is used as given; when the caller has none to give (undefined), a listed session bounds the set
  // only as a strict majority of max(seatCount, listings) seats list it - one seat, or a minority, moves nothing
  let haltSession = null;
  if (verifiedHalt !== undefined) haltSession = Number.isInteger(verifiedHalt) ? verifiedHalt : null;
  else {
    const halts = new Map(), n = Math.max(Number(seatCount) || 0, (listings || []).length);
    for (const l of listings || []) { const hs = l && l.haltProof && l.haltProof.session; if (Number.isInteger(hs)) halts.set(hs, (halts.get(hs) || 0) + 1); }
    const top = [...halts.entries()].find((e) => e[1] >= Math.floor(n / 2) + 1);
    if (top) haltSession = top[0];
  }
  const pick = newestSpentSet(copies, { record, verify, maxSession: Number.isInteger(haltSession) ? haltSession + 1 : null });
  return pick.copy ? { spentNonces: spentNonceSet(pick.copy), session: pick.session, signers: pick.signers } : { spentNonces: null, why: pick.why };
}

/**
 * IS THIS THE HALT A LIQUIDATION MAY COUNT FROM? (kanban #2617, feedback #046) `bytes` a signed record some seats list, believed for nothing.
 * It stands only as a HALTED record of `fid`, at or below this arbiter's `tip`, signed by thresholdOf(max(nominal, keys)) of the federation's
 * own guardians: `keys` its config's broadcast_public_keys (trusted-guardian-keys.js, or a config the arbiter holds), `census` this arbiter's
 * own census at the record's height (entries with pubkey and advert). No keys: refused - a record judged by counting alone loses to bonds
 * (#2599-#2615). Answers verifyFederationRecord's verdict, or { ok: false, why }.
 */
export function verifyHaltRecord(bytes, { fid, keys, census, tip, networkId = null, inviteFederationId, verify = verifySchnorr, nodesOf = guardianNodesOf }) {
  let r; try { r = splitSignedRecord(bytes).record; } catch (e) { return { ok: false, why: `it does not read: ${e.message}` }; }
  if (toHex(r.federationId) !== String(fid).toLowerCase()) return { ok: false, why: 'it is another federation\'s record' };
  if (!Number.isInteger(tip) || r.height > tip) return { ok: false, why: `its height ${r.height} is above this arbiter's tip ${tip}` };
  if (!Array.isArray(keys) || !keys.length) return { ok: false, why: 'this arbiter holds no guardian keys of that federation: no halt record can be checked' };
  if (!nodesOf(r.federationId) && networkOf(networkId) !== 'regtest') return { ok: false, why: 'no list of that federation\'s guardians is held here: no halt record can be checked' };
  // of a federation whose guardian nodes are held here, only their census entries count (kanban #8027): a census entry names its guardian key by its own word
  const v = verifyFederationRecord(bytes, { census: guardianCensus(r.federationId, census, nodesOf), verify, inviteFederationId, networkId, guardianKeys: keys });
  if (!v.ok) return v;
  const need = pinnedThreshold(r.federationId, nodesOf);
  if (need !== null && v.signers < need) return { ok: false, why: `${v.signers} of its pinned guardians signed it, and this federation needs ${need}` };
  if (v.status !== 'HALTED') return { ok: false, why: `it says ${v.status}, not HALTED` };
  return v;
}

// ONE SEAT'S GET /halt-observations IS READ UP TO A BOUND (kanban #6725): r.json() took any length. An honest answer is a row a census seat and a
// guardian, about 1 KB a row and a little over 1 MB at 1024 seats (census_key_shares_max); 8 MiB holds that six times over
export const HALT_ANSWER_MAX_BYTES = 8 * 1024 * 1024;
/** Every seat's GET /halt-observations answer for federation `fid`; a seat that does not answer, or sends more than the bound, names nothing. */
export async function haltAnswers(seats, fid, { fetch: get = fetch } = {}) {
  const one = async (s) => { try { return await jsonUpTo(await get(`${s}/halt-observations?federation=${fid}`, { signal: AbortSignal.timeout(15000) }), HALT_ANSWER_MAX_BYTES); } catch { return null; } };
  return (await Promise.all(seats.map(one))).filter(Boolean);
}

/**
 * A HALT PROOF, CHECKED HERE (RULED 2026-11-28 on kanban #3901 Q1). `said` every seat's GET /halt-observations answer ({ observations, guardianObservations } as hex
 * pairs), believed for nothing: each observation is decoded and its signature checked by haltProof itself; `record` the federation's newest record, verified here;
 * `censusSeats` the node keys of this arbiter's own census's active seats; `abandonBlocks` its clock. A session after the one a quorum halted at, named by a
 * census quorum of seats or f + 1 guardians, voids the halt (progress, §23A.5 step 2; kanban #4689). Answers { ok, haltHeight, record, proof } or { ok: false, why }.
 */
export function haltProofFromSeats({ said, record, censusSeats, abandonBlocks, verify = verifySchnorr }) {
  // SIGNED BEFORE CHOSEN (kanban #4624): each observation's signature is checked as it is decoded, before it may take a key or the widest span. One seat's
  // answer carried, for every other observer, an unsigned copy with a wider span (first_height 0): it displaced the honest signed observation, then failed
  // its check and was dropped, so the arbiter saw one seat and refused the halt every honest seat lists. Unsigned copies are now never kept; the first
  // signed copy of a key stays (the per-observer choice: kanban #4809 below)
  // AS MANY ROWS OF ONE ANSWER AS AN HONEST SEAT CAN HOLD, WITH ROOM (kanban #6725): a seat keeps one observation a census seat and one a guardian
  // (halts.js keep, keepG); 2 x + 8 of each, for a census or record that differs a little from this arbiter's. Rows past that are dropped from THAT
  // answer only. 4,096 rows of each kind were taken and each forged one checked, in one synchronous run (12 s); an exact copy is now checked once
  const rowsMost = (n) => 2 * n + 8;
  const mostSeatRows = rowsMost(new Set((censusSeats || []).map(toHex)).size), mostGuardianRows = rowsMost((record.guardians || []).length);
  const checked = new Set();
  const first = (k, o) => { const copy = `${k}:${toHex(o.signature)}`; if (checked.has(copy)) return false; checked.add(copy); return true; };
  const guardianKey = (o) => (record.guardians || []).find((g) => toHex(g.peerKey) === toHex(o.guardian))?.nodePubkey;
  const obs = new Map(), listedBy = new Map(), gobs = new Map(), gListedBy = new Map();
  for (const a of said || []) {
    const listed = new Set();
    for (const x of (a && Array.isArray(a.observations) ? a.observations : []).slice(0, mostSeatRows)) {
      try {
        const o = { ...decodeHaltObservation(fromHex(String(x.observation))), signature: fromHex(String(x.signature)) };
        const id = haltObservationId(o), k = toHex(id);
        if (!obs.has(k)) { if (!first(k, o) || !verify(o.signature, id, o.observer)) continue; obs.set(k, o); }
        if (!listed.has(k)) { listed.add(k); listedBy.set(k, (listedBy.get(k) || 0) + 1); }   // each seat's answer counts once per observation
      } catch { /* not one */ }
    }
    const listedG = new Set();
    for (const x of (a && Array.isArray(a.guardianObservations) ? a.guardianObservations : []).slice(0, mostGuardianRows)) {
      try {
        const o = { ...decodeGuardianHaltObservation(fromHex(String(x.observation))), signature: fromHex(String(x.signature)) };
        const id = guardianHaltObservationId(o), k = toHex(id), pk = guardianKey(o);
        if (!gobs.has(k)) { if (!pk || !first(k, o) || !verify(o.signature, id, pk)) continue; gobs.set(k, o); }
        if (!listedG.has(k)) { listedG.add(k); gListedBy.set(k, (gListedBy.get(k) || 0) + 1); }
      } catch { /* not one */ }
    }
  }
  // ONE PER SEAT AND SESSION, THE COPY THE MOST SEATS LIST (kanban #4809, audit wf20 d2-seat-halt-3): the arbiter kept the WIDEST signed span per observer
  // and session, the seats the NEWEST height (halts.js keep). One census seat signed two observations of the halted session: A (late first_height, newest
  // height) it POSTed to every seat, B (early first_height, wider span) it listed only in its own answer. Every honest seat proved with A, the arbiter with
  // B; the halt height moved by one honest value, the proof id differed and liquidationFromSeats refused the seats' halt proof on every pass. Neither
  // "widest" nor "newest" is safe here (a copy listed to the arbiter alone can be either); now the arbiter takes, per observer and session, the signed
  // copy the most seat answers list - what the seats hold - and only between equally listed copies the newest height (the seats' own rule), then the first
  const chosen = new Map();
  for (const [k, o] of obs) {
    const key = `${toHex(o.observer)}:${o.session}`, had = chosen.get(key), n = listedBy.get(k) || 0;
    if (!had || n > had.n || (n === had.n && o.height > had.o.height)) chosen.set(key, { o, n });
  }
  const observations = [...chosen.values()].map((c) => c.o);
  // AND ONE PER GUARDIAN AND SESSION, BY THE SAME RULE (kanban #6200): the newest view of every seat together counted, so one guardian's newer view
  // handed to one seat alone made another abandoned set here than the one the other seats list - another proof id, and no claim ever settled
  const chosenG = new Map();
  for (const [k, o] of gobs) {
    const key = `${toHex(o.guardian)}:${o.session}`, had = chosenG.get(key), n = gListedBy.get(k) || 0;
    if (!had || n > had.n || (n === had.n && o.height > had.o.height)) chosenG.set(key, { o, n });
  }
  const guardianObservations = [...chosenG.values()].map((c) => c.o);
  if (!observations.length) return { ok: false, why: 'no seat hands over a signed halt observation of that federation' };
  // A LATER SESSION VOIDS ONLY ON MORE THAN ONE SIGNER'S WORD (kanban #4689, the #1223 rule at the arbiter): the highest session ANY signed observation
  // named voided the halt, so one census seat's own observation at session 2^32-1, taken and listed by every seat, refused every seat halt proof for
  // good - no liquidation, no claim, no slash. Now only census seats' observations are read, each signer counts once (its highest session), and the
  // later session is the highest one a census quorum of seats (haltQuorum) - or f + 1 of the record's guardians - each name at or above
  const seats = new Set((censusSeats || []).map(toHex));
  const kthHighest = (bySigner, k) => { const v = [...bySigner.values()].sort((a, b) => b - a); return k >= 1 && v.length >= k ? v[k - 1] : null; };
  const seatTop = new Map(), guardianTop = new Map();
  for (const o of observations) { const k = toHex(o.observer); if (seats.has(k)) seatTop.set(k, Math.max(seatTop.get(k) ?? -1, o.session)); }
  for (const o of guardianObservations) { const k = toHex(o.guardian); guardianTop.set(k, Math.max(guardianTop.get(k) ?? -1, o.session)); }
  const nominal = Math.max(Number(record.nominal) || 0, (record.guardians || []).length);
  const laterBy = [kthHighest(seatTop, haltQuorum(seats.size)), kthHighest(guardianTop, nominal - thresholdOf(nominal) + 1)].filter((x) => x !== null);
  const laterSession = laterBy.length ? Math.max(...laterBy) : null;
  const p = haltProof(observations, { record, censusSeats, abandonBlocks, verify, laterSession, guardianObservations });
  if (!p.ok) return { ok: false, why: p.why };
  return { ok: true, haltHeight: p.haltHeight, record, proof: p };
}

/**
 * THE LIQUIDATION THE ARBITER SETTLES, FROM EVERY SEAT AND ITS OWN CHECKS (kanban #2617, feedback #046). It took the first seat's listing whole:
 * haltHeight, liquidatesAt, claimWindowCloses, lateClaimsUntil and haltRecord unchecked - one seat listed first moved the halt back, voided every
 * claim and named the remainder's payees through an unsigned record. Now:
 *   THE RECORD     the halt record a STRICT MAJORITY of the arbiter's `seatCount` seats list (which HALTED record starts the run is each seat's
 *                  history, not derivable here), and it must stand: `verifyHalt(bytes)` (verifyHaltRecord - HALTED, signed by the guardians
 *                  whose keys this arbiter holds). A halt proof alone (no record) is not settled here.
 *   THE CLOCKS     haltHeight is that record's height; liquidatesAt, the window, the late tail and the split are liquidationSchedule over this
 *                  arbiter's own `clocks` - nothing a seat says about them is read.
 *   FROZEN         `frozen` (the halt height kept at the first good pass): a later record at another height is refused, not followed.
 *   THE REST       the spent set checked against the verified record (spentSetFromSeats); the issued set only as a strict majority lists it.
 * Answers { ok: true, haltHeight, record (the verified record), haltRecord (hex), ... } or { ok: false, why } - the arbiter then settles nothing.
 */
/** A claims window with no end yet (kanban #4482): far past any chain height, a safe integer. */
export const OPEN_WINDOW = Number.MAX_SAFE_INTEGER;

export async function liquidationFromSeats(fidHex, listings, { seatCount, clocks, verifyHalt, verifyHaltProof = null, verifyTheft = null, reissueStoppedAt = null, verify = verifySchnorr, frozen = null }) {
  const fid = String(fidHex).toLowerCase();
  const rows = (listings || []).filter((l) => l && typeof l.federation === 'string' && l.federation.toLowerCase() === fid);
  if (!rows.length) return { ok: false, why: 'no seat lists that federation as liquidating' };
  const n = Math.max(Number(seatCount) || 0, rows.length);
  const need = Math.floor(n / 2) + 1;
  // A SIGNED HALTED RECORD, settled as before (kanban #2617)
  const fromRecord = async () => {
    const votes = new Map();
    for (const l of rows) { const h = typeof l.haltRecord === 'string' ? l.haltRecord.toLowerCase() : ''; if (h && /^[0-9a-f]+$/.test(h)) votes.set(h, (votes.get(h) || 0) + 1); }
    const [recHex, count] = [...votes.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0] || [null, 0];
    if (!recHex) return { ok: false, why: 'no seat lists a signed HALTED record of that federation' };
    if (count < need) return { ok: false, why: `the seats disagree on the halt record: the most listed one is listed by ${count} of ${n} seats, ${need} needed` };
    let v; try { v = await verifyHalt(fromHex(recHex)); } catch (e) { v = { ok: false, why: e.message }; }
    if (!v || !v.ok) return { ok: false, why: `the halt record ${count} of ${n} seats list does not stand: ${(v && v.why) || 'not verified'}` };
    return { ok: true, haltHeight: Number(v.record.height), record: v.record, haltRecord: recHex, signers: v.signers, count };
  };
  // OR THE SEATS' HALT PROOF (§23A.5 "How a halt is proven", RULED 2026-11-28 on kanban #3901 Q1): a federation that lost 2f + 1 signs no HALTED record, so a halt proof a
  // strict majority of the seats list is settled too - never on their word: `verifyHaltProof(rows)` checks it again on this arbiter's own census (halt-proof.js: a majority of
  // its active seats, never fewer than five, one S, each spanning abandon_blocks, no session after S) and answers { ok, haltHeight, record, proof } or why not
  const fromProof = async () => {
    if (typeof verifyHaltProof !== 'function') return { ok: false, why: 'this arbiter checks no halt proof' };
    const votes = new Map();
    for (const l of rows) { const id = l.haltProof && typeof l.haltProof.id === 'string' ? l.haltProof.id.toLowerCase() : ''; if (id) votes.set(id, (votes.get(id) || 0) + 1); }
    const [id, count] = [...votes.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0] || [null, 0];
    if (!id) return { ok: false, why: 'no seat lists a halt proof of that federation' };
    if (count < need) return { ok: false, why: `the seats disagree on the halt proof: the most listed one is listed by ${count} of ${n} seats, ${need} needed` };
    let v; try { v = await verifyHaltProof(rows); } catch (e) { v = { ok: false, why: e.message }; }
    if (!v || !v.ok) return { ok: false, why: `the halt proof ${count} of ${n} seats list does not stand on this arbiter's census: ${(v && v.why) || 'not verified'}` };
    if (toHex(v.proof.id) !== id) return { ok: false, why: 'this arbiter\'s own check makes another halt proof than the one the seats list' };
    return { ok: true, haltHeight: Number(v.haltHeight), record: v.record, proof: v.proof, count };
  };
  // OR A THEFT (RULED 2026-12-07 on kanban #4479 Q1): a federation robbed by 2f + 1 never signs its own halt and its sessions go on, so neither of the two
  // above ever stands. A strict majority of the seats listing the same CONFIRMED mark is the trigger only; `verifyTheft(fid, mark)` - this arbiter's own
  // re-check of the TheftProof (sessionsShowMark with theft-verify, spendStands on its own chain 6 deep) - decides, and answers { ok, markHeight } or why
  // not. The clocks count from the mark height, the theft spend's block. A mark this arbiter cannot re-check is not settled, however many seats list it
  const fromTheft = async () => {
    const votes = new Map(), marks = new Map();
    for (const l of rows) {
      const a = l.alarm && typeof l.alarm === 'object' && l.alarm.state === 'CONFIRMED' ? l.alarm : null;
      if (!a || !['unbacked-spend', 'inflation'].includes(a.kind)) continue;
      // kanban #6318: a seat's mark read by type, kept as read
      const mark = { kind: a.kind, txid: typeof a.txid === 'string' ? a.txid.toLowerCase() : null, session: Number.isInteger(a.session) ? a.session : null };
      const key = a.kind === 'unbacked-spend' ? `spend:${mark.txid || ''}` : `session:${mark.session}`;
      votes.set(key, (votes.get(key) || 0) + 1); if (!marks.has(key)) marks.set(key, mark);
    }
    const [key, count] = [...votes.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0] || [null, 0];
    if (!key) return { ok: false, why: 'no seat lists a confirmed theft mark of that federation' };
    if (count < need) return { ok: false, why: `the seats disagree on the theft mark: the most listed one is listed by ${count} of ${n} seats, ${need} needed` };
    if (typeof verifyTheft !== 'function') return { ok: false, why: 'this arbiter checks no theft proof' };
    const m = marks.get(key);
    let v; try { v = await verifyTheft(fid, { kind: m.kind, txid: m.txid ? String(m.txid).toLowerCase() : null, session: Number.isInteger(m.session) ? m.session : null }); } catch (e) { v = { ok: false, why: e.message }; }
    if (!v || !v.ok || !Number.isInteger(v.markHeight)) return { ok: false, why: `the theft mark ${count} of ${n} seats list does not stand on this arbiter's own check: ${(v && v.why) || 'not verified'}` };
    return { ok: true, haltHeight: v.markHeight, record: v.record || null, theft: { kind: m.kind, txid: m.txid || null, session: m.session ?? null, proof: v.proof || null }, capMsat: v.capMsat ?? null, capWhy: v.capWhy ?? null, count };
  };
  const byRecord = await fromRecord(), byProof = await fromProof(), byTheft = await fromTheft();
  if (!byRecord.ok && !byProof.ok && !byTheft.ok) return { ok: false, why: `${byRecord.why}; ${byProof.why}; ${byTheft.why}` };
  // MORE THAN ONE: the earliest halt height counts (the rulings of #3901 and #4479)
  // ... BEFORE THE FIRST GOOD PASS ONLY (kanban #4487, state audit sm1-settle-1208-2): once this arbiter froze a halt height (#2617) - claims taken,
  // the escrow pegged in - a halt the seats list later at an earlier height (a theft mark confirmed 6 deep after the record) does not move it:
  // the source at the frozen height goes on. Every later pass was refused "the seats now list a halt at ..." and nothing was paid again.
  const oks = [byRecord, byProof, byTheft].filter((x) => x.ok).sort((a, b) => a.haltHeight - b.haltHeight);
  // ... AND A HALT PROOF THAT MOVED STILL SETTLES AT THE FROZEN HEIGHT (kanban #4723, audit wf20-d1-longrun-halt-1): a proof's height is the need-th
  // smallest first_height of the CURRENT census's observers - a seat bonding in or out (need 5 -> 6) or one census seat re-signing its own observation
  // with another first_height moves it a block or more, and every later pass was refused for good: no claim paid, the escrow stuck. Once frozen, a
  // halt proof that still stands on this arbiter's own census (of the same session, when the frozen state names one) keeps the frozen height for the clocks
  const frozenAt = frozen && Number.isInteger(frozen.height) ? frozen.height : null;
  const proofHolds = frozenAt !== null && byProof.ok && !oks.some((x) => x.haltHeight === frozenAt)
    && (!Number.isInteger(frozen.session) || (byProof.proof && byProof.proof.session === frozen.session));
  if (proofHolds) { byProof.haltHeight = frozenAt; oks.sort((a, b) => a.haltHeight - b.haltHeight); }
  const pick = (frozenAt !== null && oks.find((x) => x.haltHeight === frozenAt)) || oks[0];
  const v = { record: pick.record, signers: byRecord.ok ? byRecord.signers : null };
  const recHex = byRecord.ok ? byRecord.haltRecord : null, count = pick.count;
  const haltHeight = pick.haltHeight;
  if (frozen && Number.isInteger(frozen.height) && frozen.height !== haltHeight)
    return { ok: false, why: `the seats now list a halt at ${haltHeight}; this arbiter counts from ${frozen.height} since its first pass` };
  const when0 = liquidationSchedule({ haltHeight, clocks });
  if (!when0.ok) return { ok: false, why: when0.why };
  // A ROBBED FEDERATION THAT STILL RUNS (RULED #4479 Q3, kanban #4482): its claims window is open from the mark while it reissues, and for the
  // normal window after it stops reissuing (`reissueStoppedAt`, the claims door's first refused reissue) or halts (a record or halt proof standing
  // beside the mark) - whichever ends later. Open, nothing closes and no remainder goes to the reserves: late claims stay open while it runs
  let when = when0, closeFrom = haltHeight, windowOpen = false;
  if (pick === byTheft) {
    const stops = [byRecord, byProof].filter((x) => x.ok).map((x) => x.haltHeight).concat(Number.isInteger(reissueStoppedAt) ? [reissueStoppedAt] : []);
    if (!stops.length) {
      windowOpen = true;
      when = { ...when0, claimWindowCloses: OPEN_WINDOW, lateClaimsUntil: OPEN_WINDOW, remainderSplitsAt: OPEN_WINDOW };
    } else {
      closeFrom = Math.max(haltHeight, Math.min(...stops));
      const after = liquidationSchedule({ haltHeight: closeFrom, clocks });
      if (after.ok) when = { ...when0, claimWindowCloses: Math.max(when0.claimWindowCloses, after.claimWindowCloses), lateClaimsUntil: Math.max(when0.lateClaimsUntil, after.lateClaimsUntil),
        remainderSplitsAt: Math.max(when0.remainderSplitsAt, after.remainderSplitsAt) };
    }
  }
  // the spent set's halt bound only from the halt proof this arbiter verified itself (kanban #4714); an arbiter that checks no halt proof falls back to a strict majority of its seats
  const ss = spentSetFromSeats(rows, { verify, record: v.record, seatCount: n, ...(typeof verifyHaltProof === 'function' ? { haltSession: byProof.ok && byProof.proof && Number.isInteger(byProof.proof.session) ? byProof.proof.session : null } : {}) });
  // the issued set (pending outputs): only as a strict majority of the seats list it, element for element
  const issuedVotes = new Map();
  for (const l of rows) if (Array.isArray(l.issuedHashes) && l.issuedHashes.every((h) => typeof h === 'string')) { const k = JSON.stringify(l.issuedHashes.map((h) => h.toLowerCase()).sort()); issuedVotes.set(k, (issuedVotes.get(k) || 0) + 1); }
  const [issuedKey, issuedCount] = [...issuedVotes.entries()].sort((a, b) => b[1] - a[1])[0] || [null, 0];
  // the halt proof the liquidation's event names (kanban #723), only as a strict majority of the seats list it
  const proofVotes = new Map();
  for (const l of rows) if (l.haltProof && typeof l.haltProof === 'object') { const k = JSON.stringify(l.haltProof); proofVotes.set(k, (proofVotes.get(k) || 0) + 1); }
  const [proofKey, proofCount] = [...proofVotes.entries()].sort((a, b) => b[1] - a[1])[0] || [null, 0];
  return { ok: true, federation: fid, haltHeight, haltRecord: recHex, record: v.record, haltSigners: v.signers, seatsAgree: count, seats: n,
    liquidatesAt: when.claimWindowOpens, claimWindowCloses: when.claimWindowCloses, lateClaimsUntil: when.lateClaimsUntil, remainderSplitsAt: when.remainderSplitsAt,
    spentNonces: ss.spentNonces, spentSetSession: ss.session ?? null, ...(ss.spentNonces === null ? { spentSetWhy: ss.why } : {}),
    issuedHashes: issuedKey && issuedCount >= need ? JSON.parse(issuedKey) : null, haltProof: proofKey && proofCount >= need ? JSON.parse(proofKey) : null,
    haltBy: pick === byTheft ? 'theft' : pick === byProof ? 'proof' : 'record', ...(pick === byProof && byProof.proof && Number.isInteger(byProof.proof.session) ? { haltSession: byProof.proof.session /* kanban #4723 */ } : {}), ...(pick === byTheft ? { theft: byTheft.theft, windowOpen, closeFrom, theftCapMsat: byTheft.capMsat ?? null /* kanban #4482 part 2 */, theftCapWhy: byTheft.capWhy ?? null /* kanban #4492 */ } : {}) };
}

/**
 * A RECORDED SPEND RESUMED (kanban #1232): `intent` { txid, hex } was kept before its broadcast, spending `input` { txid, vout }, an
 * output only this set signs. Found on the chain or in the mempool: posted. Its input spent: posted only when the recorded txid is its
 * spender (spentBy, kanban #4820) - else { ok: false, lost: true }.
 * Its input still unspent: the same bytes are sent again. Refused with the input unspent: { ok: false, drop: true } - built anew.
 */
export async function resumeIntent(rpc, intent, input, { fromHeight = null } = {}) {
  if (await intentLanded(rpc, intent.txid, 0)) return { ok: true, landed: true };
  // AN ERROR IS NOT "SPENT" (audit 5 #1403): a bitcoind still warming up (-28) or a timeout read as a spent input marked a slash posted that never
  // went out, and its intent was dropped for good - the bond never slashed. Only gettxout's own null (no such unspent output) is spent.
  let still;
  try { still = await rpc('gettxout', [input.txid, input.vout, true]); } catch (e) { return { ok: false, why: `the chain could not be read: ${String((e && e.message) || e).slice(0, 120)}` }; }
  if (!still) return spentBy(rpc, intent, input, { fromHeight });
  const sent = await post(rpc, intent.hex);
  return sent.ok ? { ok: true, again: true } : { ok: false, drop: true, why: sent.why };
}

/**
 * A SPENT INPUT IS THE RECORDED TRANSACTION ONLY WHEN IT IS SEEN AS ITS SPENDER (kanban #4820, audit 20 f0-reorg-halt-1): "only this set signs a
 * spend of it" stops holding once a bond is past maturity (path A, the node's own key), and an input whose own transaction a reorg took back
 * (a path B escrow) reads as spent too - both were booked as sent, the slash listed as posted with a txid on no chain. Now the spender is
 * looked up: the mempool's (gettxspendingprevout), else the recorded txid in the blocks from the tip down to `fromHeight` (at most
 * INTENT_SCAN_BLOCKS). Found: { ok: true, landed: true }. Spent by another, or not found: { ok: false, lost: true } - not sent again, not
 * counted as posted. A chain that cannot be read: { ok: false } as before.
 */
export const INTENT_SCAN_BLOCKS = 1008;
async function spentBy(rpc, intent, input, { fromHeight = null } = {}) {
  try {
    const [m] = await rpc('gettxspendingprevout', [[{ txid: input.txid, vout: input.vout }]]);
    if (m && m.spendingtxid) return m.spendingtxid === intent.txid ? { ok: true, landed: true }
      : { ok: false, lost: true, why: `its input is spent by ${String(m.spendingtxid).slice(0, 16)}, not by the recorded transaction` };
  } catch { /* an older bitcoind: the blocks below tell */ }
  try {
    const tip = Number(await rpc('getblockcount'));
    const low = Math.max(0, tip - INTENT_SCAN_BLOCKS + 1, Number.isInteger(fromHeight) ? fromHeight : 0);
    for (let h = tip; h >= low; h--) {
      const b = await rpc('getblock', [await rpc('getblockhash', [h]), 1]);
      if (b && Array.isArray(b.tx) && b.tx.includes(intent.txid)) return { ok: true, landed: true };
    }
    return { ok: false, lost: true, why: `its input is spent, but the recorded transaction is in none of blocks ${low}-${tip} (spent by another, or reorged out)` };
  } catch (e) { return { ok: false, why: `the chain could not be read: ${String((e && e.message) || e).slice(0, 120)}` }; }
}

/**
 * A KEPT SLASH INTENT, RESUMED (kanban #1357, audit 4 fixesA-3): `intent` { txid, hex, bond: { txid, vout }, slashHeight }. Answers
 *   { step: 'posted', why }   on the chain or in the mempool (its bond's spender), or its bytes sent again
 *   { step: 'lost', why }     its bond spent by another transaction, or the slash reorged out (kanban #4820): not posted, nothing rebuilt
 *   { step: 'wait', why }     refused, and younger than `rebuildBlocks` past its slash height: a node that lost it while its peers hold it
 *   { step: 'rebuild', why }  refused with its bond unspent, `rebuildBlocks` past its slash height: built anew
 * Never a new build while the first one may still confirm - a later tip gives another locktime and txid, and the escrow of the one that
 * confirmed was never paid out.
 */
export async function resumeSlashIntent(rpc, intent, { rebuildBlocks = 6 } = {}) {
  // the slash cannot confirm below its own height (its locktime): the blocks from there up are searched (kanban #4820)
  const fromHeight = Number.isInteger(Number(intent.slashHeight)) ? Math.max(0, Number(intent.slashHeight) - 1) : null;
  const r = await resumeIntent(rpc, intent, intent.bond, { fromHeight }).catch((e) => ({ ok: false, why: e.message }));
  if (r.ok) return { step: 'posted', why: r.landed ? 'its recorded slash is on the chain' : 'its recorded slash sent again' };
  if (r.lost) return { step: 'lost', why: r.why };
  const tip = await rpc('getblockcount').then(Number).catch(() => null);
  if (r.drop && tip !== null && tip >= Number(intent.slashHeight) + rebuildBlocks) return { step: 'rebuild', why: r.why };
  return { step: 'wait', why: r.why || 'no answer' };
}

/** The display txid of a signed transaction's hex, or null (kanban #1232). */
export async function txidOf(rpc, hex) { try { return String((await rpc('decoderawtransaction', [hex])).txid); } catch { return null; } }

export async function post(rpc, hex) {
  const [r] = await rpc('testmempoolaccept', [[hex]]);
  // SENT BEFORE (kanban #1232): the same bytes already in the mempool are this transaction posted, its answer lost
  if (r && !r.allowed && /txn-already-in-mempool|txn-already-known|txn-same-nonwitness-data-in-mempool/.test(String(r['reject-reason'] || ''))) return { ok: true, txid: r.txid, tested: r, again: true };
  if (!r || !r.allowed) return { ok: false, why: `the mempool refuses it: ${r && r['reject-reason']}`, tested: r };
  const txid = await rpc('sendrawtransaction', [hex]);
  return { ok: true, txid, tested: r };
}

// ---- the arbitration set's half of a cooperative key-path spend (POST /musig/nonce, /musig/partial) ----

/**
 * THE MEMBERS AS ONE MUSIG2 PARTY for a bond's key path (spec 5A.3B key path). A session is opened by a
 * coordinator with the bond's node key, its tree's tweak and the 32-byte sighash; each member draws its nonce pair here
 * and keeps its secret nonce, and signs once, only for the message the session was opened with. `allow(session)` is the
 * set's policy - which spends it agrees to (a release with no open proof against the node, a judged slash).
 *
 * ONE SESSION, ONE STATE (kanban #1194, the state machine audit of 2026-11-06): MUSIG_SESSION open (nonces drawn) -> signing (taken by one partial ask,
 * before any signature) -> closed (signed, refused or failed; the session and its secret nonces are dropped). Moved by musigSessionStep only, compare and set.
 * `allow` is asked at the nonce AND again at the partial, for the very spend the nonce was drawn for: a proof that arrives between the two calls stops the
 * signature. The secret nonces live in this process alone and are never written: a restart loses every open session, so no nonce can sign twice across one.
 */
export const MUSIG_SESSION = Object.freeze({ OPEN: 'open', SIGNING: 'signing', CLOSED: 'closed' });
const MUSIG_MOVES = Object.freeze({ [MUSIG_SESSION.OPEN]: [MUSIG_SESSION.SIGNING, MUSIG_SESSION.CLOSED], [MUSIG_SESSION.SIGNING]: [MUSIG_SESSION.CLOSED], [MUSIG_SESSION.CLOSED]: [] });
/** The session moved from `from` to `to`: false, nothing changed, unless it is in `from` now and MUSIG_MOVES allows it. */
export function musigSessionStep(s, from, to) {
  if (!s || s.state !== from || !MUSIG_MOVES[from].includes(to)) return false;
  s.state = to;
  return true;
}

// WHAT THE NONCE DOOR HOLDS IS BOUNDED (kanban #4325, audit #4138 n90-fixbypass-settle-1): POST /musig/nonce kept a session - 7 secret nonce pairs
// and the key aggregation, ~22 KB - for any caller and any made-up node key, until a partial took it: 1,500 opens of 368 KB cost +32.6 MB and were
// all still held. A session now lives at most MUSIG_SESSION_TTL_MS (a coordinator asks its partial within seconds), and past MUSIG_SESSIONS_MAX open
// ones the oldest is closed - its secret nonces dropped - before a new one opens.
export const MUSIG_SESSIONS_MAX = 256;
export const MUSIG_SESSION_TTL_MS = 10 * 60 * 1000;

export function musigParty({ set, allow = () => ({ ok: false, why: 'no spend is agreed to' }), now = () => Date.now() }) {
  const sessions = new Map();
  const ask = (s) => { try { const may = allow({ nodeKey: s.nodeKey, msg: s.msg, spend: s.spend }); return may && typeof may.ok === 'boolean' ? may : { ok: false, why: 'the policy gave no answer' }; } catch (e) { return { ok: false, why: `the policy could not be read: ${String(e.message || e).slice(0, 160)}` }; } };
  const close = (sessionId, s) => { musigSessionStep(s, s.state, MUSIG_SESSION.CLOSED); for (const d of s.drawn) d.secnonce = null; sessions.delete(sessionId); };
  return {
    nonce({ sessionId, nodeKey, tweak, msg, spend }) {
      const t = now();   // kanban #4325: expired sessions go first (Map order is opening order)
      for (const [id, s] of sessions) { if (t - s.atMs < MUSIG_SESSION_TTL_MS) break; close(id, s); }
      if (sessions.has(sessionId)) return { ok: false, why: 'that session is open already' };
      const may = ask({ nodeKey, msg, spend });
      if (!may.ok) return may;
      const bctx = bondSigningContext({ nodeKey, arbitrationKeys: set.keys, tweak });
      const drawn = set.members.map((m) => ({ m, ...nonceGen({ pk: Uint8Array.from([2, ...m.key]), sk: m.secret, msg }) }));
      while (sessions.size >= MUSIG_SESSIONS_MAX) { const [id, old] = sessions.entries().next().value; close(id, old); }   // kanban #4325
      sessions.set(sessionId, { state: MUSIG_SESSION.OPEN, nodeKey, spend: spend ?? null, bctx, msg, drawn, atMs: t });
      return { ok: true, outputKey: toHex(bctx.outputKey), pubnonces: drawn.map((d) => ({ member: toHex(d.m.key), pubnonce: toHex(d.pubnonce) })) };
    },
    partial({ sessionId, aggnonce }) {
      const s = sessions.get(sessionId);
      if (!s) return { ok: false, why: 'no such session' };
      if (!musigSessionStep(s, MUSIG_SESSION.OPEN, MUSIG_SESSION.SIGNING)) return { ok: false, why: 'that session signed already: a nonce is used once' };
      try {
        // THE POLICY AGAIN, NOW (kanban #1194): a proof against the node that arrived after the nonce refuses the signature
        const may = ask(s);
        if (!may.ok) return may;
        const psigs = s.drawn.map((d) => ({ member: toHex(d.m.key), psig: toHex(bondPartialSign(s.bctx, {
          who: s.bctx.inner.pks.findIndex((p) => toHex(p) === toHex(d.m.key)), sk: d.m.secret, secnonce: d.secnonce, aggnonce: fromHex(aggnonce), msg: s.msg })) }));
        return { ok: true, psigs };
      } catch (e) { return { ok: false, why: e instanceof MusigError ? e.message : String(e.message || e) }; } finally { close(sessionId, s); }
    },
  };
}

export { REPLAY_CONTRADICTS, AUDIT_CONTRADICTED };

/**
 * THE ARBITER'S DOORS: POST /musig/nonce { sessionId, nodeKey, tweak, msg, spend } -> the 7 members'
 * pubnonces; POST /musig/partial { sessionId, aggnonce } -> their partial signatures (each nonce used once); GET /status
 * -> the set and what it posted. `posted` is the arbiter loop's record of path B spends it broadcast.
 */
export async function serveArbiter({ set, allow, port = 0, host = '127.0.0.1', posted = [], payouts = () => [], claims = null, liquidationPayouts = () => [], theftHeld = () => [], escrowsHeld = () => null }) {
  const { createServer } = await import('node:http');
  const party = musigParty({ set, allow });
  // ALL ARBITER BODIES SHARE ONE BUDGET, COUNTED ON BYTES RECEIVED (kanban #1911, #1953; 2.0 port: body-read.js's readBody stays the
  // seat's): a refused body is answered (413 / 503) before its socket ends
  const readBody = async (req, max) => (await arbiterBodies.read(req, max)).toString('utf8');
  const server = createServer(async (req, res) => {
    arbiterBodies.attach(req, res);
    const answer = (code, body) => { res.writeHead(code, { 'content-type': 'application/json', 'access-control-allow-origin': '*' }); res.end(JSON.stringify(body)); };
    // kanban #1592 / #1469: a body past its limit was dropped and the request ended - answer 413 while the socket still takes it
    const tooBig = (e) => { if (!(e && (e.tooLarge || e.busy))) return false; try { res.setHeader('connection', 'close'); answer(e.tooLarge ? 413 : 503, { ok: false, why: e.message }); } catch { /* gone */ } return true; };   // busy: kanban #1911
    // kanban #3048: a target that is no URL (`GET //[`) threw in this async handler - an unhandled rejection ends the process
    let url; try { url = new URL(req.url, 'http://x'); } catch { return answer(400, { ok: false, why: 'that request target is no URL' }); }
    if (req.method === 'GET' && url.pathname === '/status')
      // kanban #4492 (RULED comment 13863 point 4): a proven theft whose cap is unread holds its escrow in the set's client, named here
      return answer(200, { network: set.network, k: set.k, members: set.members.map((m) => toHex(m.key)), posted, theftHeld: (() => { try { return theftHeld(); } catch { return []; } })(), 
        escrowsHeld: escrowsHeld(), ...(escrowsHeld() ? {} : { escrowsHeldWhy: 'not known yet: no pass has read this set\'s slashes off the chain' }) });
    // THE SLASH'S PAYOUTS: every share this set locked to a wronged player - round, entry, the player's refund
    // key, msat, and the pre-expired lock's outpoint - for one round with ?round=, else all; a page collects its own
    if (req.method === 'GET' && url.pathname === '/slash-payouts') {
      const round = String(url.searchParams.get('round') || '').toLowerCase();
      if (round && !/^[0-9a-f]{64}$/.test(round)) return answer(400, { ok: false, why: 'a round id, 32 bytes hex' });
      return answer(200, { network: set.network, payouts: payouts().filter((p) => !round || p.round === round) });
    }
    // A HALTED FEDERATION'S CLAIMS (§23A.5): the notes a client presents, and the table the window's end pays
    // THE CLAIMS PAID: each lock the set made to a claim's key - the halted federation, the federation it was paid in
    // (`into`), the key, msat, txid and out_idx - so a page collects its own by Refund, as a slash payout
    if (req.method === 'GET' && url.pathname === '/liquidation-payouts') {
      const fid = String(url.searchParams.get('federation') || '').toLowerCase();
      return answer(200, { network: set.network, payouts: liquidationPayouts().filter((p) => !fid || p.federation === fid) });
    }
    if (url.pathname === '/liquidation-claims' && claims) {
      if (req.method === 'GET') { const p = await claims.plan(url.searchParams.get('federation')); return answer(p.ok ? 200 : (p.status || 409), p); }
      if (req.method === 'POST') {
        let body; try { body = JSON.parse(Buffer.from(await readBody(req, Math.min(BODY_MOST, ARBITER_CLAIM_MOST))).toString('utf8')); } catch (e) { return tooBig(e) || answer(400, { ok: false, why: 'a JSON body' }); }   // a claim: 1 MiB at most (kanban #1724)
        // a pending-output claim (§23A.5 "Notes still in issuance at the halt") names `pending`; a note claim `ecash`
        const got = Array.isArray(body && body.pending) ? await claims.offerPending(body) : await claims.offer(body);
        return answer(got.ok ? 200 : (got.status || 409), got);
      }
    }
    if (req.method !== 'POST' || !['/musig/nonce', '/musig/partial'].includes(url.pathname)) return answer(404, { ok: false, why: 'no such door' });
    // kanban #1592 (bypass of #1469): a MuSig door's message is a few hundred bytes - 64 KiB at most, read before any check
    let body; try { body = JSON.parse(Buffer.from(await readBody(req, Math.min(BODY_MOST, ARBITER_DOOR_MOST))).toString('utf8')); } catch (e) { return tooBig(e) || answer(400, { ok: false, why: 'a JSON body' }); }
    if (!body || typeof body !== 'object') return answer(400, { ok: false, why: 'a JSON object' });   // kanban #1724
    if (url.pathname === '/musig/nonce') {
      const ok32 = (h) => /^[0-9a-f]{64}$/.test(String(h));
      if (!body.sessionId || !ok32(body.nodeKey) || !ok32(body.tweak) || !ok32(body.msg)) return answer(400, { ok: false, why: 'a session id, a node key, a tweak and a message (32 bytes each, hex)' });
      const r = party.nonce({ sessionId: String(body.sessionId), nodeKey: fromHex(body.nodeKey), tweak: fromHex(body.tweak), msg: fromHex(body.msg), spend: body.spend || null });
      return answer(r.ok ? 200 : 409, r);
    }
    const r = party.partial({ sessionId: String(body.sessionId), aggnonce: String(body.aggnonce || '') });
    return answer(r.ok ? 200 : 409, r);
  });
  server.requestTimeout = ARBITER_REQUEST_MS; server.headersTimeout = Math.min(server.headersTimeout || 60000, ARBITER_REQUEST_MS);   // kanban #1911, #1953
  await new Promise((r) => server.listen(port, host, r));
  return { port: server.address().port, server, close: () => new Promise((r) => server.close(r)) };
}
