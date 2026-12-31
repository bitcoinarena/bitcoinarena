#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE ARBITRATION SET'S SERVICE (spec 5A.3B steps 1-5): unit arena-arbiter-<network>.
//
// Every ARENA_ARBITER_EVERY_MS (60 s) it asks each seat named in ARENA_ARBITER_SEATS for the slash proofs it filed (GET
// /slashes) and, for each one not handled yet:
//   - takes the complete proof by its hash (GET /slash/<hash>) from whichever listing seat hands it: the evidence, the objection
//     that held, the round and the entry are in it, and nothing the listing says beside the hash is used (kanban #6136);
//   - reads its own chain (its bitcoind): the round's beacon off the headers, the round's census and its committee
//     (deriveCensus + drawCommittee as a seat does, the census checked against the round's census_root), and the
//     accused's bond output itself;
//   - reads how the round settled from every node drawn for it (GET /audit-run, at the address its census entry or its own
//     signed announcement names, routed by ARENA_ROUTE_MAP as a seat's) and counts by node key (arbiter.js settledEntries):
//     it waits while too few answer, and a slash that can pay players waits for an entry few of them list. No node is asked where the
//     slash reads nothing of the round: a bond already spent, or an offence that pays no player with no correction to follow;
//   - judges the proof (arbiter.js judgeProof: the objection REPLAYED here under the round's core), builds path B at
//     slash_height = the tip, has 5 of its 7 members sign on their own, and posts it only after testmempoolaccept;
//   - pays it (§5A.3, rule v2): the proofs in ascending proof id, each loss once, the rest to the protocol reserves of the
//     federations with room, read from the seats (GET /federations, GET /reserves): what more than half of them say.
// A slash that pays nobody spends the bond another proof may pay players from: its escrow is held 30 days of the chain's median time from its block, whether or not
// such a proof is known, and a proof of that bond complete by then pays its players from it (kanban #6936, holdOf). GET /status lists the escrows held
// (`escrowsHeld`, null until a pass has read the chain); the log says each one once a day, and the end of its hold.
// The first proof of a bond that pays a player takes the whole escrow, as the first paying slash of a bond always did: a second one finds it paid.
// A loss is paid once. After the state file is lost or put back from a copy, this set's slashes of the last 35 days are found again on the chain. What stays:
//   L1  an escrow the lost state spent: its players are counted as paid. The set's own client of each federation is asked, and an alert names the players of those
//       where it shows no payout, with that client's answer
//   L2  a paying slash every mempool dropped is not sent again, as before #6936: each pass says that its escrow is not seen
//   L3  an escrow the lost state spent, whose proof cannot be read when another bond's is: that bond pays the loss again
//   L4  a slash older than those days, in a block a pruned node no longer has (said), or in one a reorg of over 100 blocks brought is not found: a proof
//       of its bond is closed as spent, and another bond pays that loss again
//   L5  a copy from between a slash's record and the mempool's refusal of it: the slash is sent, and pays a loss another bond paid since
//   L6  a slash whose proof no seat lists any more: its escrow stays held, with no end, until that proof is listed and read. WITHOUT THAT PROOF THE ESCROW IS NEVER
//       PAID OUT, neither to the players that slash owes nor to the reserves, and another proof of that bond that would pay players waits as long. No length of time
//       decides over it, and while the proof is missing no silence of the seats does. When the missing proof is listed at last after the 30 days, the waiting proof
//       of that bond gets the one pass in which it is read: if its round's seats do not answer then, the reserves get the escrow (kanban #7425). The log says the
//       escrow once a day and GET /status lists it, with what it waits for: start the seat that holds the proof
//   L7  a slash found again whose proof was read, could not be finished and is listed no more: the round's other paying slashes wait for it until it is listed and
//       finished, or until the next start
// A proof against a contradicted AUDIT (kanban #724, #725; GET /slashes `auditSlashes`, its record at GET /audit-slash-proofs) is judged
// the same way by arbiter.js judgeAuditProof - the objection replayed here, the AUDIT's signature and VRF draw checked against the round's
// census less its drawn nodes and its players (GET /audit-run) - and paid as every slash.
// The members' keys are the test network's derivable ones (genesis-ids.js); mainnet has no set and this refuses it.
// A proof of two results (5A.3 row 1, kanban #986; GET /slashes `doubleSlashes`, its record at GET /double-slash-proofs) is judged by arbiter.js
// judgeDoubleProof: both signatures, one run, the accused's committee seat and bond. Nothing is replayed, so it asks for no objection and no core.
// A proof of a false table (5A.3 table row, kanban #1040; GET /slashes `tableSlashes`, its record at GET /table-slash-proofs) is judged by arbiter.js judgeTableProof: the pair on its
// own bytes, the txid rebuilt by this set's client of the federation (ARENA_STAKE_LOCK_BIN, ARENA_ARBITER_CLIENT_DIRS): a proof with no client to read it waits.
// An output an ABANDONED row of a federation record left (§23A.5, kanban #1059, #1062; GET /slashes `abandonedSlashes`, its proof at GET /slashes?proof=<hash>) is judged by arbiter.js judgeAbandoned:
// the signatures of the record in the proof on this set's census, the row and the output on its chain. Path B on the proof's hash into the liquidation escrow, where it waits for the federation's end.
// Its doors (POST /musig/nonce, /musig/partial, GET /status) serve the cooperative key path: it agrees to a release
// only for a node no handled or open proof accuses.
// After each pass it publishes every liquidation and posted slash it keeps as a signed event (kanban #723, arbitration-events.js) to
// every seat of ARENA_ARBITER_SEATS and ARENA_ARBITER_PUBLISH (POST /liquidations/events), for the explorer to read from any seat.
//
//   ARENA_ARBITER_NETWORK=testnet4 ARENA_ARBITER_SEATS=https://seat-a,... ARENA_BITCOIND_URL=... ARENA_BITCOIND_COOKIE=...
//   ARENA_ARBITER_PORT=31290 ARENA_ARBITER_STATE=<file> node tools/arbiter.mjs [--once]
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1.js';
import { bitcoindRpc, blocksOver, blockCache, headersFrom, MAX_HEADERS } from '../src/chain-rpc.js';
import { arbitrationMembers, judgeProof, judgeAuditProof, judgeDoubleProof, judgeTableProof, judgeAbandoned, buildAbandonedSlash, buildSlash, slashPays, slashHold, slashReader, bondKey, readAuditRun, joinAuditRuns, settledEntries, slashLosses, tableReading, runsFirst, canOwe, memberSign, assemble, post, coreForRound, serveArbiter, payOutSlash, buildEscrowPegin, intentLanded, writeJsonAtomic, resumeIntent, resumeSlashIntent, txidOf, liquidationFromSeats, verifyHaltRecord, haltProofFromSeats, haltAnswers, resultOfRun } from '../src/arbiter.js';
import { wsClientConfig } from '../src/federation-endpoints.js';
import { createTrustedGuardianKeys, recordInviteSource } from '../../arena-protocol/src/trusted-guardian-keys.js';
import { configKeysOf, otherThanPinned } from '../../arena-protocol/src/known-federations.js';
import { createLiquidationClaims, payOutLiquidation, escrowCoverageMsat } from '../src/liquidation-claims.js';
import { liquidationEvent, slashEvent, stampEvent, signEvent, eventKey } from '../src/arbitration-events.js';
import { fedimintNoteValidator } from '../src/note-validate.js';
import { decodeSpentSet, spentNonceSet } from '../../arena-protocol/src/spent-set.js';
import { clocksFor } from '../../arena-protocol/src/federation-slash.js';
import { decodeTheftProof, theftProofId, theftVerifyInput, sessionsShowMark, spendStands, THEFT_VERIFY_MODE } from '../../arena-protocol/src/theft-slash.js';
import { ownKeysRefusal } from '../src/broadcast-keys.js';
import { theftCapMsat, inflationCapMsat } from '../src/theft-cap.js';
import { CARRIER_PAYOUT_FEE_MSAT, CARRIER_PEGIN_FEE_MSAT } from '../../arena-protocol/src/genesis.js';
import { windowsOf } from '../../arena-protocol/src/window.js';

import { bondSetFor } from '../src/curve.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { decodeRoundContract, decodeEntryContract, entryId as entryIdOf, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { splitTableSlashEvidence, fraudProofHash, decodeFraudProof, readEvidence } from '../../arena-protocol/src/slash.js';
import { checkAddressAnnouncement, newerAnnouncement, endpointOf, dialEntryOf } from '../../arena-protocol/src/address-announcement.js';
import { peerEndpointRefusal } from '../src/address-book.js';
import { auditRunFetch } from '../src/round-auditor.js';
import { parseRoutes, routed } from '../src/fetch-routes.js';
import { decodeSettlementTable } from '../../arena-protocol/src/settlement-ack.js';
import { takesAnyFederation } from '../../arena-protocol/src/constants.js';
import { stakeLockPort } from '../src/stake-lock-port.js';
import { reservePayee, setReserveKeys } from '../src/reserve-payee.js';
import { namedClaims } from '../../arena-protocol/src/arena-lock.js';
import { pluginForRound, hostedPlugins, payoutRuleOfRound } from '../src/plugins.js';
import { auditEligible } from '../../arena-protocol/src/auditor.js';
import { makeVrf, SUITE_SECP256K1_TAI } from '../../arena-protocol/src/vrf.js';
import { decodePlayerResult, splitSignedResult } from '../../arena-protocol/src/result.js';
import { runId } from '../src/verdict.js';
import { roundContractCheck, templateReader } from '../src/round-contract.js';
import { askForfeitReason, forfeitVerdict } from '../src/forfeit-reason.js';
import { deriveCensus, censusFirstBlock, chainCensusContract } from '../../arena-protocol/src/census.js';
import { bondsOf, startsByCensusKey, abandonedProofId, decodeAbandonedProof } from '../../arena-protocol/src/abandoned-slash.js';
import { splitSignedRecord } from '../../arena-protocol/src/federation-record.js';
import { readInvite } from '../src/invite.js';
import { checkListedHaltRecord } from '../src/halt-proof-record.js';
import { abandonedSlashPoint } from '../../arena-protocol/src/constants.js';
import { NETWORK_ID_REGTEST, NETWORK_ID_TESTNET4 } from '../../arena-protocol/src/genesis-ids.js';
import { beaconFromChain, committeeSeedFromBeacon } from '../../arena-protocol/src/beacon.js';
import { drawCommittee, slotsForRole } from '../../arena-protocol/src/sortition.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { refundKeyOf } from '../../arena-protocol/src/stake-lock.js';

const env = process.env;
const network = env.ARENA_ARBITER_NETWORK || 'regtest';
const set = arbitrationMembers(network);
// each seat once (kanban #2617): the halt is taken only as a strict majority of these list it, so one seat named twice would count twice
const seats = [...new Set(String(env.ARENA_ARBITER_SEATS || '').split(',').map((s) => s.trim().replace(/\/+$/, '')).filter(Boolean))];
const rpc = bitcoindRpc({ url: env.ARENA_BITCOIND_URL, cookiePath: env.ARENA_BITCOIND_COOKIE });
const statePath = env.ARENA_ARBITER_STATE || null;
const state = statePath && existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : { handled: {} };
// WRITTEN WHOLE OR NOT AT ALL (kanban #1232, audit 3 #1210 CRASH-1): a temp file, synced, renamed over the state - a stop mid-write leaves the
// last good state, never a truncated one the arbiter cannot start from
const keep = () => { if (statePath) writeJsonAtomic(statePath, state); };
if (!state.intents) state.intents = {};
// THE RESERVE KEY PAID (kanban #8032, reserve-payee.js): kept in the state on first use; ARENA_LIQ_PAY_RESERVE_KEY rules instead
const reserveKeysSet = setReserveKeys(env.ARENA_LIQ_PAY_RESERVE_KEY, env.ARENA_LIQ_PAY_FEDERATION);
const payee = (federation, named) => reservePayee({ federation, named, set: reserveKeysSet, kept: (state.reserveKeys = state.reserveKeys || {}), keep });
const say = (o) => console.log(`[arbiter] ${JSON.stringify(o)}`);
const cache = blockCache();
// THE AUDITORS' VRF (§13A.1): a proof against a contradicted AUDIT is judged on the AUDIT's own VRF proof (kanban #724, #725)
const auditVrf = makeVrf({ Point: secp256k1.Point, suite: SUITE_SECP256K1_TAI });
const LOOKBACK = Number(env.ARENA_ARBITER_LOOKBACK || 2100);
const verifySig = (sg, m, k) => { try { return schnorr.verify(sg, m, k); } catch { return false; } };

// A SERIES ROUND'S CONTRACT IS HELD TO ITS SERIES (kanban #7216, round-contract.js), read from any of the seats and proven by its own hash
const contractCheck = roundContractCheck({ fetchTemplate: templateReader({ seats: () => seats }) });

const get = async (url, as = 'json') => { const r = await fetch(url, { signal: AbortSignal.timeout(20000) }); if (!r.ok) throw new Error(`${url} answered ${r.status}`); return as === 'json' ? r.json() : new Uint8Array(await r.arrayBuffer()); };

// ON A REGTEST DEVNET THAT SLASHES, ITS CENSUS KEY 0 STANDS FROM HEIGHT 0 (kanban #3901): the seats count template-3 bonds under it (ARENA_CENSUS_KEY_0, as round-2of2.mjs's
// census does), and an arbiter that did not counted none of them - no census seat stood behind any halt observation. Regtest only
const STANDING = network === 'regtest' && env.ARENA_CENSUS_KEY_0
  ? { standingKeys: [{ epoch: 0, publicKey: fromHex(JSON.parse(readFileSync(env.ARENA_CENSUS_KEY_0, 'utf8')).publicKey), height: 0 }] } : {};
/** The census of a round's contract at `height`, from this arbiter's own blocks, with its entries' adverts. */
async function censusAt(contract, height, from = Math.max(0, height - LOOKBACK)) {
  const tip = Number(await rpc('getblockcount'));
  const view = await blocksOver(rpc, from, Math.min(tip, height), { cache });
  const byTxid = new Map();
  for (const b of view.blocks) for (const raw of b.transactions || []) { try { byTxid.set(toHex(parseTransaction(raw).txid), raw); } catch { /* */ } }
  const c = deriveCensus(view, { contract: { ...contract, censusHeight: height }, bond: { ...bondSetFor(network), ...STANDING },
    resolve: (e) => { const raw = byTxid.get(toHex(e.txid)); return raw ? { transaction: raw } : null; },
    verifyUpdate: (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } } });
  return { ...c, tip, view };
}

// AN OUTPUT AN ABANDONED ROW LEFT (§23A.5, RULED 2026-11-02, kanban #1058, #1059, #1062). The seat names the row (GET /slashes `abandonedSlashes`) and serves its AbandonedProof by hash at the same door.
// The bytes are believed for nothing: the proof must hash to the name, the signed record beside it (kanban #1064) is held to its threshold on this set's own census at its height, and the row and the
// output are read on this set's own census at the tip, by the same window a seat's chain census has. Path B commits to that hash, with the federation in the hint, into the liquidation escrow, and it
// stays there: `heldFor` keeps the pay-out below off it. Every seat is handed the proof and the record first: seats serving them is what makes a proof retrievable once the chain commits to it. A refusal is never
// kept as handled: the row is named by what a seat said, so a false one must not stand in for the true one a seat hands later. A template-3 output is the census key's holders', named and left.
const chainNetworkId = { regtest: NETWORK_ID_REGTEST, testnet4: NETWORK_ID_TESTNET4 }[network];
const chainContract = (height) => chainCensusContract({ networkId: chainNetworkId, height, bondMinSats: BigInt(env.ARENA_LOWEST_BOND_MIN_SATS || 50000) });
const censusRead = (height) => censusAt(chainContract(height), height, censusFirstBlock(height, network));
// a harness names its own point on regtest, as ARENA_CENSUS_KEY_FIRST_HEIGHT; a live network's is the release's
const abandonedFrom = network === 'regtest' && env.ARENA_ABANDONED_SLASH_HEIGHT ? Number(env.ARENA_ABANDONED_SLASH_HEIGHT) : abandonedSlashPoint(network);
async function handleAbandoned(seat, s) {
  const proofBytes = await get(`${seat}/slashes?proof=${s.proof}`, 'bytes');
  if (toHex(abandonedProofId(proofBytes)) !== s.proof) return { done: false, why: 'the seat lists that proof and hands other bytes' };
  const signed = decodeAbandonedProof(proofBytes).record, { height: recordHeight, federationId } = splitSignedRecord(signed).record;
  const atRecord = await censusRead(recordHeight);
  if (!atRecord.ok) return { done: false, why: `no census at the record: ${atRecord.why}` };
  const now = await censusRead(atRecord.tip);
  if (!now.ok) return { done: false, why: `no census at the tip: ${now.why}` };
  // the federation's own config keys (kanban #8027, ruling 23927): none held is "cannot say", asked again the next pass
  const guardianKeys = await guardianKeysFor(toHex(federationId), [recordInviteSource(signed, verifySig)]);
  const verdict = judgeAbandoned({ proofBytes, census: atRecord.entries, bonds: bondsOf(now), networkId: chainNetworkId, from: abandonedFrom, guardianKeys,
    inviteFederationId: (inv) => fromHex(readInvite(inv).federationId) });
  // only true builds and signs (kanban #8027): undefined is "cannot say", asked again the next pass
  if (verdict.slashed !== true) return { done: false, why: `${verdict.slashed === undefined ? 'cannot say' : 'not slashed'}: ${verdict.why}` };
  if (startsByCensusKey(verdict.output.template)) return { done: false, why: 'a template-3 output: the census key\'s holders start it on its presig' };
  const displayTxid = toHex(fromHex(verdict.output.txid).reverse());
  const out = await rpc('gettxout', [displayTxid, verdict.output.vout, true]);
  if (!out) return { done: true, why: 'that output is spent already: nothing left to slash' };
  const bond = { txid: fromHex(verdict.output.txid), vout: verdict.output.vout, value: BigInt(Math.round(out.value * 1e8)), script: fromHex(out.scriptPubKey.hex) };
  const slash = buildAbandonedSlash({ verdict, bond, slashHeight: now.tip, tipHeight: now.tip, recordHeight, set, feeSats: PATH_B_FEE_SATS });
  if (!slash.ok) return { done: false, why: slash.why };
  const tx = assemble({ slash, signatures: set.members.slice(0, set.k).map((m) => ({ key: m.key, sig: memberSign(m, slash.sighash) })), set });
  if (!tx.ok) return { done: false, why: tx.why };
  const handed = await Promise.all(seats.map((u) => fetch(`${u}/slash/${s.proof}`, { method: 'PUT', body: proofBytes, signal: AbortSignal.timeout(20000) }).then((r) => r.ok, () => false)));
  if (!handed.some(Boolean)) return { done: false, why: 'no seat took the proof, so nothing commits to it' };
  // RECORDED BEFORE THE BROADCAST (kanban #1232), as handle() below: a lost answer left the bond spent and this pass's "nothing left to
  // slash" kept without the escrow it holds
  const kept = { offence: verdict.offence, slashHeight: now.tip, signers: tx.signers, node: verdict.node, heldFor: verdict.federation, proofRef: verdict.proofRef,
    bondSpent: verdict.bondSpent, outpoint: `${verdict.output.txid}:${verdict.output.vout}`, bondSats: String(bond.value), escrowSats: String(slash.built.amounts.escrow), proofHeldBy: handed.filter(Boolean).length };
  let intentTxid = null; try { intentTxid = (await rpc('decoderawtransaction', [tx.hex])).txid; } catch { intentTxid = null; }
  // its bytes and the output it spends kept too (kanban #1357): a node that lost it sends them again, never a rebuild at another locktime
  if (intentTxid) { state.intents[s.proof] = { txid: intentTxid, hex: tx.hex, bond: { txid: displayTxid, vout: verdict.output.vout }, ...kept, atMs: Date.now() }; keep(); }
  const sent = await post(rpc, tx.hex);
  return sent.ok ? { done: true, posted: sent.txid, ...kept } : { done: false, why: sent.why };
}

// WHERE EACH DRAWN NODE SAYS IT IS, over its census endpoint: its newest announcement under its own signature, as any seat hands it
async function announcedFor(keys) {
  const announced = new Map();
  await Promise.all(seats.map(async (seat) => {
    try {
      const rows = (await get(`${seat}/address-announcements`)).announcements;
      // a seat's address book holds one row a node, so only the first for each is checked: a long list costs one signature a node
      for (const key of keys) {
        const a = rows.find((x) => x && x.node === key);
        if (a && checkAddressAnnouncement(a, { verify: verifySig }).ok) announced.set(key, newerAnnouncement(announced.get(key), a));
      }
    } catch { /* that seat hands none */ }
  }));
  return announced;
}

// HOW THE ROUND SETTLED, AS EVERY NODE DRAWN FOR IT SAYS (kanban #6136), as a seat reads it for its own table: each node key is asked once, at the
// address the chain or its own signature names, so one node is one voice however many addresses answer as it
async function settledRunOf(contract, rid, census, drawn, seated) {
  const announced = await announcedFor(drawn);
  // a drawn node names its own address, so it is read as a seat reads it: no further than the largest honest answer, and no redirect followed
  const runFetch = auditRunFetch(fetch, drawn.length), routes = parseRoutes(env.ARENA_ROUTE_MAP);
  const answers = new Map(await Promise.all(drawn.map(async (key) => {
    try {
      const at = endpointOf(dialEntryOf(census, key), announced);
      if (!at || peerEndpointRefusal(at, { localOk: network === 'regtest' })) return [key, null];
      const url = at.replace(/^ws/, 'http').replace(/(?<!\/)\/+$/, '').replace(/\/guardian$/, '');
      const r = await runFetch(routed(`${url}/audit-run?round=${toHex(rid)}`, routes), { signal: AbortSignal.timeout(20000) });
      return [key, r.ok ? readAuditRun(await r.json(), rid) : null];
    } catch { return [key, null]; }
  })));
  // `empty`: every node drawn answers and none lists an entry, so that is the round and not silence
  return { ...joinAuditRuns({ answers, seats: seated, roundId: rid, maxResults: drawn.length }), empty: [...answers.values()].every((a) => a && !a.entries.length && !a.left) };
}

/** The complete proof named `name`, from whichever of the seats that list it hands the bytes that hash to it. */
async function proofOf(name, listers) {
  let why;
  for (const [seat, row] of listers) {
    try {
      const bytes = await get(`${seat}/slash/${name}`, 'bytes');
      if (toHex(fraudProofHash(bytes)) === name) return { bytes, row };
      why = 'the seat lists that proof and hands other bytes';
    } catch (e) { why = e.message; }
  }
  return { why };
}

// A SLASH THAT PAID NOBODY, AND A PROOF OF THE SAME BOND THAT PAYS PLAYERS (kanban #6936). The first is posted at once, whatever waits: held back, a proof the
// accused makes for a player of its own would hold it for ever. Its escrow is one output of this set and no transaction says whom it pays, so it is held 30 days
// (holdOf), and a proof complete in that time pays its players from it as if it had spent the bond itself.
let onChain = new Map();       // bondKey -> the slash of this set that spent that bond (arbiter.js slashReader)
const unsettled = new Map();   // a slash that may pay players this state does not count yet, on the chain and not read again or sent and not answered -> { round, spent: its escrow is }
/** The slash this state holds that took `bond` and paid no player of its own: { name, v }, or null. */
function slashOn(bond) {
  const key = bondKey(bond);   // a row an older arbiter kept names no bond until checkPosted has seen its slash
  const [name, v] = Object.entries(state.handled).find(([, x]) => x.posted && (x.bond ? bondKey(x.bond) === key : x.posted === onChain.get(key)?.txid)) || [];
  return v && !v.heldFor && (!v.players?.length || v.claim) ? { name, v } : null;
}

// `last`: every other proof of the pass has been looked at
async function handle(name, listers, last = false) {
  // THE COMPLETE PROOF BY ITS HASH (kanban #1065): the bytes that hash to the name a seat listed are the proof, whoever hands them. Everything a seat could say about the round is in them
  const { bytes: proofBytes, row, why } = await proofOf(name, listers);
  if (!proofBytes) return { done: false, why };
  const { evidence, contract: contractBytes, entry: entryBytes, bundle } = decodeFraudProof(proofBytes);
  // WHAT THE PROOF IS ABOUT IS READ OFF ITS BYTES (kanban #6136): the list a seat names it in, and the fields beside it, are that seat's word
  const { kind, proof } = readEvidence(evidence);
  const node = toHex(proof.nodePubkey);
  const contract = decodeRoundContract(contractBytes);
  const rid = roundIdOf(contract), round = toHex(rid);
  if (toHex(proof.roundId) !== round) return { done: false, why: 'the contract in that proof is not the round it accuses in' };
  { const its = await contractCheck.check(contract, rid); if (!its.ok) return { done: its.ok === false, why: `the contract in that proof: ${its.why}` }; }
  // A PROOF AGAINST A CONTRADICTED AUDIT (kanban #724, #725): its own record (GET /audit-slash-proofs), judged by judgeAuditProof
  const audit = kind === 'audit';
  // A PROOF OF TWO RESULTS (kanban #986): its own record (GET /double-slash-proofs), judged by judgeDoubleProof on the signatures alone
  const double = kind === 'double';
  // A PROOF OF A FALSE TABLE (kanban #1040): its own record (GET /table-slash-proofs), judged by judgeTableProof
  const falseTable = kind === 'table';
  const entry = falseTable || double || !entryBytes.length ? null : decodeEntryContract(entryBytes);
  const eid = entry ? entryIdOf(entry) : null;
  // the entry the slash is told under; a proof of two results or of a false table carries none, so the listing's is kept
  const toldEntry = audit ? toHex(proof.entryId) : eid ? toHex(eid) : row.entry || null;
  // THE ROUND'S CENSUS AND COMMITTEE, FROM THIS ARBITER'S OWN CHAIN
  const census = await censusAt(contract, contract.censusHeight);
  if (!census.ok) return { done: false, why: `no census: ${census.why}` };
  if (toHex(census.root) !== toHex(contract.censusRoot)) return { done: true, why: 'the round names another census root than the chain gives: not this set\'s to slash on' };
  // headers alone, from the census on: a proof may come 30 days after its round (kanban #6936). The first median time takes eleven of them
  const beacon = beaconFromChain(contract, await headersFrom(rpc, { from: Math.max(0, contract.censusHeight - 20), count: MAX_HEADERS }));
  if (!beacon.ok) return { done: false, why: `no beacon: ${beacon.why}` };
  const seeded = committeeSeedFromBeacon(contract, { roundId: rid, randomness: beacon.hash, height: beacon.height, timeMs: beacon.timeMs });
  if (!seeded.ok) return { done: false, why: seeded.why };
  // every node drawn for the round, and those of them the draw seats
  const drawn = new Set(), sitting = new Set();
  for (const role of ['game', 'settlement']) {
    drawCommittee({ entries: census.entries, contract, role, committeeSeed: seeded.seed }).forEach((e, i) => {
      drawn.add(toHex(e.pubkey));
      if (i < slotsForRole(contract, role)) sitting.add(toHex(e.pubkey));
    });
  }
  const committee = [...sitting].map(fromHex);
  const accused = census.entries.find((e) => toHex(e.pubkey) === node);
  if (!accused) return { done: true, why: 'the accused is not in the round\'s census' };
  // THE BOND AS THE CHAIN HOLDS IT NOW, read before any node is asked: a spent one ends the proof
  const bondAt = { txid: toHex([...accused.txid].reverse()), vout: accused.vout };
  const out = await rpc('gettxout', [bondAt.txid, bondAt.vout, false]);
  let taken = slashOn(bondAt);
  // spent by a block this pass has not read: a state lost with that slash in the mempool would close its proofs for good
  if (!taken && !out && !onChain.has(bondKey(bondAt))) { onChain = await slashesOnChain(); taken = slashOn(bondAt); }
  const seen = taken || out ? null : onChain.get(bondKey(bondAt));
  const own = seen?.proof === name ? seen : null;
  const ownSpent = !!own && !(await rpc('gettxout', [own.txid, 1, true]));
  if (own) unsettled.set(name, { round, spent: ownSpent });
  // ONE LOSS, ONCE, WHERE THIS STATE DOES NOT KNOW WHAT A SLASH PAID (kanban #6936): one on the chain from before a lost state file, or one sent and not answered. Its
  // proof is read first, and of those on the chain the ones whose escrow is spent before the others: what they owe is counted as paid. This proof's own slash with its
  // escrow unspent waits for the spent ones and the recorded ones alone, or two found on the chain would wait for each other. A recorded one waits for none: each
  // pass resumes it before any proof is read (resumeKept)
  const unread = seen && !own && !state.handled[seen.proof];
  const uncounted = () => [...unsettled].find(([id, x]) => id !== name && x.round === round && (!own || x.spent || state.intents[id]));
  if (!last && !ownSpent && !taken?.v.gone && (own || unread || uncounted() || Object.values(state.handled).some((v) => v.gone && !v.claim && !v.players?.length))) return { later: true };
  if (unread) return { done: false, node, why: `the bond was taken by the slash of proof ${seen.proof}, which this state does not hold. That proof is read first: this one waits until a seat lists it and it is read to its end, for ever if none does` };
  if (!taken && !own && !out) return { done: true, why: 'the bond is spent already' };
  if (taken?.v.claim) return { done: true, why: `the bond is spent already: the escrow of slash ${taken.name.slice(0, 16)} is claimed for the players of proof ${taken.v.claim.slice(0, 16)}` };
  if (taken?.v.stages?.length) return taken.v.stages[0].pending ? { done: false, node, why: `the escrow of slash ${taken.name.slice(0, 16)} is being spent` }
    : { done: true, why: `the bond is spent already, and the escrow of slash ${taken.name.slice(0, 16)} was paid out before this proof was complete` };
  const core = double || falseTable ? null : coreForRound(contract, rid, await hostedApps());
  // THE ROUND'S ENTRIES AND RESULTS, OFF EVERY DRAWN NODE'S GET /audit-run, checked against their own entry ids: a slash pays whoever the
  // false result harmed, and that takes the whole field (kanban #975)
  const readRound = async () => {
    const run = await settledRunOf(contract, rid, census.entries, [...drawn], sitting.size);
    if (!run.entries.length && !run.empty) throw new Error(`0 of the round's seats answer with its entries, ${run.seats.needed} are needed`);
    // AS THE ROUND SETTLED (§5A.3's real loss): each entry's run off the signatures
    const read = settledEntries({ run, roundId: rid, contract, committee: [...drawn].map(fromHex), finalAfterMs: windowsOf(contract).finalAfterMs });
    return { run, entries: runsFirst(read) };
  };
  // an AUDIT is judged against who played, so its round is read before the judge
  let heard = audit ? await readRound() : null;
  let verdict;
  if (falseTable) {
    const found = pluginForRound(contract, await hostedApps());
    if (!found.ok) return { done: false, why: `no manifest for that round: ${found.why}` };
    const record = splitTableSlashEvidence(evidence);
    const table = decodeSettlementTable(record.table);
    const any = takesAnyFederation(contract);
    const named = any ? [...record.entries, ...record.finals.map((f) => f.entry)].map((e) => toHex(e.federationId || new Uint8Array(32))) : [toHex(contract.federationId)];
    const fees = new Map();
    for (const fid of new Set(named)) {
      const port = portOf(fid);
      if (!port) return { done: false, why: `this set holds no client of federation ${fid.slice(0, 16)}, so it cannot read that table` };
      fees.set(fid, await port.feesRead());
    }
    const home = any ? toHex(table.federationId) : toHex(contract.federationId);
    verdict = await judgeTableProof({ evidence, roundIdBytes: rid, contract, manifest: found.plugin.manifest, committee, advert: accused.advert, bondOutpoint: { txid: accused.txid, vout: accused.vout },
      feesOf: (fid) => fees.get(fid) || null, txidOf: async (_table, build) => (namedClaims(contract)
        ? fromHex((await portOf(home).arenaSettle({ claims: build.claims, payouts: build.payouts, nonce: build.nonce })).bodyId)
        : fromHex((await portOf(home).settle(build)).txid)) });
    if (verdict.slashed === undefined) return { done: false, why: verdict.why };
  } else if (double) {
    verdict = judgeDoubleProof({ evidence, roundIdBytes: rid, committee, advert: accused.advert, bondOutpoint: { txid: accused.txid, vout: accused.vout } });
  } else if (audit) {
    // WHO COULD AUDIT THE ROUND, FROM THIS ARBITER'S OWN CENSUS (§13A.1): its census less every node drawn for its roles; its players'
    // keys out of the eligible set and still in W, as a seat's door takes them
    const set = auditEligible({ entries: census.entries, bondMinSats: BigInt(contract.bondMinSats || 50000n), drawn: committee.map(toHex) });
    // an entry few nodes list makes nobody a player: it would take the accused auditor out of the eligible set and close its proof for good
    const playerKeys = new Set(heard.entries.filter((e) => !e.unsure).map((e) => toHex(e.playerPubkey)));
    const eligible = new Map([...set.eligible].filter(([key]) => !playerKeys.has(key)));
    verdict = await judgeAuditProof({ evidence, bundle, entry, contract, committee, advert: accused.advert,
      bondOutpoint: { txid: accused.txid, vout: accused.vout }, core, roundRandomness: beacon.hash, eligible, total: set.total, vrf: auditVrf,
      resultOf: (id) => resultOfRun(heard.run.entries.find((e) => e.id === toldEntry) || {}, id) });
    if (verdict.slashed === undefined) return { done: false, why: verdict.why };
  } else {
    verdict = await judgeProof({ evidence, bundle, entry, entryId: eid, contract, committee, advert: accused.advert,
      bondOutpoint: { txid: accused.txid, vout: accused.vout }, core, roundRandomness: beacon.hash });
  }
  if (!verdict.slashed) return { done: true, why: `not slashed: ${verdict.why}` };
  // A SIGNER OF FORFEIT IS NOT CONVICTED BY A REPLAY ALONE (kanban #6262): the round's seats are asked for the reason, or for their word that they hold none
  if (verdict.accusedOutcome === 'FORFEIT') {
    const sharedWorld = (core && core.world && core.world.sharedWorld) || [], urlOf = new Map(census.entries.filter((e) => e.advert && e.advert.endpoint).map((e) => [toHex(e.pubkey), e.advert.endpoint.replace(/^ws/, 'http').replace(/\/guardian$/, '')]));
    const v = await forfeitVerdict({ contract, own: () => [], check: null, asked: () => askForfeitReason({ seats: committee.map((k) => ({ key: toHex(k), url: urlOf.get(toHex(k)) || null })), accused: accused.pubkey, roundId: rid, entryId: eid, contract, committee, sharedWorld }) });
    if (v.verdict !== true) return { done: v.verdict === false, why: `${v.verdict === false ? 'not slashed: ' : ''}${v.why}` };
  }
  verdict.proofId = fraudProofHash(proofBytes);
  const bond = out && { txid: accused.txid, vout: accused.vout, value: BigInt(Math.round(out.value * 1e8)), script: fromHex(out.scriptPubKey.hex) };
  // AN AUDIT'S PROOF NAMES A RUN, NOT A SIGNED RESULT: that run's outcome and score come off the round's results for the entry
  let signed = verdict.signed;
  if (audit) {
    for (const r of heard.run.entries.find((e) => e.id === toldEntry)?.results || []) {
      try { const b = decodePlayerResult(splitSignedResult(fromHex(r)).body); if (toHex(runId(b)) === toHex(verdict.proof.contradictedRunId)) signed = { outcome: b.outcome, score: b.score }; } catch { /* not a result */ }
    }
  }
  // ONE LOSS, ONCE (§5A.3): what the earlier proofs of this round paid and corrected
  // an escrow may pay the players of another round's proof, so each player's row says its round (kanban #6936)
  const before = Object.values(state.handled);
  const paid = new Map();
  for (const v of before) for (const p of v.players || []) if ((p.round || v.round) === round) paid.set(p.key, (paid.get(p.key) || 0n) + BigInt(p.paidMsat ?? p.msat ?? 0));
  const truth = before.filter((v) => v.round === round).flatMap((v) => (v.truth || []).map((t) => ({ pubkey: fromHex(t.key), outcome: t.outcome, score: t.score })));
  // AN OFFENCE THAT PAYS NO PLAYER, with no correction of the round to follow, waits for no node: all the slash asks of the entries is one of the
  // accused's player, which is handed to it as the judge named it (kanban #6136)
  const pays = canOwe(verdict) || truth.length;
  if (taken && !pays) return { done: true, why: 'the bond is spent already' };
  if (pays) heard ||= await readRound();
  // AN EARLIER PROOF CORRECTED THE ROUND, so an empty list from every node is not the round: paying nobody waits for one that lists it
  if (truth.length && heard.run.empty) return { done: false, why: 'every node drawn for the round answers and none lists an entry, yet an earlier proof of the round corrected one' };
  const rule = payoutRuleOfRound(contract, await hostedApps());
  if (!rule.ok) return { done: false, why: rule.why };
  let entries = pays ? heard.entries : [{ playerPubkey: verdict.playerPubkey }], chosen = null;
  // AN ENTRY FEW NODES LIST MAY BE MADE UP OR AN HONEST PLAYER'S (kanban #6136): it is waited for only where it could matter, as a seat's table does, by the
  // first proof of a round and by a later one, whose losses are read with the results the earlier ones corrected
  if (pays) {
    const got = await tableReading({ verdict, read: entries, corrected: truth.length > 0, owedBy: () => ({ ok: true,
      owedOf: (list) => slashLosses({ verdict, entries: list, contract, roundId: rid, signed, truth, payoutShares: rule.payoutShares }) }) });
    if (!got.ok) return { done: false, why: `${got.why}; it could matter: ${got.because}` };
    ({ entries, chosen } = got);
  }
  const asked = { verdict, contract, roundId: rid, entries, signed, truth, paid, payoutShares: rule.payoutShares };
  const slash = taken || own ? slashPays({ ...asked, escrowSats: BigInt((own || taken.v).escrowSats) })
    : buildSlash({ ...asked, bond, advert: accused.advert, slashHeight: census.tip, tipHeight: census.tip, set, feeSats: PATH_B_FEE_SATS });
  if (!slash.ok) return { done: false, why: heard?.run.empty ? `every node drawn for the round answers and none lists an entry: ${slash.why}` : slash.why };
  // WHAT THE ESCROW OWES, kept with the slash: the step after (payOut) pays it through the federations
  const byKey = chosen || new Map([...entries].reverse().map((e) => [toHex(e.playerPubkey), e]));
  const players = [...slash.distribution.players].map(([key, msat]) => ({ key, msat: String(msat), entry: byKey.get(key).entryId, federation: byKey.get(key).federation }));
  const corrections = slash.truth.map((t) => ({ key: toHex(t.pubkey), outcome: t.outcome, score: t.score }));
  const owes = { players, playersMsat: String(slash.distribution.playersMsat), reservesMsat: String(slash.distribution.reservesMsat), shortMsat: String(slash.distribution.shortMsat) };
  if (players.length && !taken?.v.gone && !ownSpent && uncounted()) return { done: false, node, why: `slash ${uncounted()[0].slice(0, 16)} of the round is not settled here yet: what it pays is not known` };
  if (own) {
    return { done: true, posted: own.txid, offence: verdict.offence, slashHeight: own.slashHeight, signers: set.k, node, round, entry: toldEntry, bond: bondAt,
      bondSats: String(accused.bondSats), escrowSats: own.escrowSats, ...owes, truth: corrections,
      ...(!ownSpent ? {} : { gone: true, why: 'this state did not hold that slash, and its escrow is spent: its players are counted as paid' }) };
  }
  if (taken) return payFrom(taken, { name, node, round, entry: toldEntry, offence: verdict.offence, owes, truth: corrections });
  // EACH MEMBER SIGNS ON ITS OWN; k OF THEM ARE ENOUGH, AND THE REST ARE NOT ASKED
  const signatures = set.members.slice(0, set.k).map((m) => ({ key: m.key, sig: memberSign(m, slash.sighash) }));
  const tx = assemble({ slash, signatures, set });
  if (!tx.ok) return { done: false, why: tx.why };
  // THE SLASH IS RECORDED BEFORE IT IS BROADCAST (kanban #1232, audit 3 #1210 CRASH-1): a lost answer (bitcoind restarted, the unit stopped)
  // left nothing kept, and once the slash confirmed the next pass read the spent bond as "nothing to do" - its escrow never paid out. The
  // intent names its txid; a pass that finds that transaction on the chain or in the mempool takes it as posted.
  const kept = { offence: verdict.offence, slashHeight: census.tip, signers: tx.signers, node, round, entry: toldEntry, bond: bondAt,
    bondSats: String(bond.value), escrowSats: String(slash.built.amounts.escrow), ...owes, truth: corrections };
  let intentTxid = null; try { intentTxid = (await rpc('decoderawtransaction', [tx.hex])).txid; } catch { intentTxid = null; }
  // ITS BYTES AND THE BOND IT SPENDS KEPT TOO (kanban #1357, audit 4 fixesA-3): a pass whose node lost the slash sends these bytes again - built
  // anew at a later tip it had another locktime and txid, the first one confirmed from the peers' mempools, and its escrow was never paid out
  if (intentTxid) { state.intents[name] = { txid: intentTxid, hex: tx.hex, ...kept, atMs: Date.now() }; keep(); }
  if (players.length) unsettled.set(name, { round, spent: false });
  const sent = await post(rpc, tx.hex);
  if (sent.ok) return { done: true, posted: sent.txid, ...kept };
  // REFUSED, so nobody has it: the other proofs of the round do not wait for it (kanban #6936)
  unsettled.delete(name); delete state.intents[name]; keep();
  return { done: false, why: sent.why };
}

/** A complete proof's players paid from the escrow `taken` left unpaid, as its own slash would have paid them (kanban #6936). Both rows go in one write. */
async function payFrom({ name: slash, v }, { name, node, round, entry, offence, owes, truth }) {
  const players = owes.players.map((p) => ({ ...p, round }));
  if (v.gone) {
    if (players.length) v.claim = name;
    return { done: true, node, round, players, truth, why: `the escrow of slash ${slash.slice(0, 16)} was spent and this state does not say for whom: these players are counted as paid` };
  }
  if (!players.length) return { done: true, why: 'the bond is spent already, and this proof owes no player' };
  if (!(await rpc('gettxout', [v.posted, 1, true]))) return { done: false, node, why: `the escrow of slash ${slash.slice(0, 16)} is not seen on the chain` };
  Object.assign(v, owes, { players, claim: name });
  const paid = { done: true, paidFrom: slash, offence, node, round, entry, playersMsat: owes.playersMsat, truth };
  state.handled[name] = { at: Date.now(), ...paid }; keep();
  return paid;
}

// WHERE A SLASH'S RESERVES MAY GO (§27A.9.2), as the seats say it: only what more than half of those that answered name alike, so no single seat can
// name a key of its own. Every OPEN federation with its load and reserve key; loads move with the chain, so a pass where they differ waits for the next.
async function federationView() {
  const votes = new Map();
  let answered = 0;
  await Promise.all(seats.map(async (seat) => {
    try {
      const [feds, res] = await Promise.all([get(`${seat}/federations`), get(`${seat}/reserves`)]);
      const keys = new Map((res.federations || []).map((f) => [f.federationId, f.reserveKey || f.key || null]));
      for (const f of feds.federations || []) {
        const row = { federation: f.federation, status: f.status, reserveSats: String(f.reserveSats || 0), exposureCapSats: String(f.exposureCapSats || 0), reserveKey: keys.get(f.federation) || null };
        const k = JSON.stringify(row);
        votes.set(k, { row, n: (votes.get(k) ? votes.get(k).n : 0) + 1 });
      }
      answered += 1;
    } catch (e) { say({ seat, federations: e.message }); }
  }));
  return [...votes.values()].filter((x) => x.n * 2 > answered).map((x) => x.row);
}

const clientDirs = new Map(String(env.ARENA_ARBITER_CLIENT_DIRS || '').split(',').map((x) => x.trim()).filter(Boolean).map((x) => x.split('=')).filter((x) => x.length === 2).map(([k, d]) => [k.toLowerCase(), d]));
const PATH_B_FEE_SATS = BigInt(env.ARENA_ARBITER_PATH_B_FEE_SATS || 2000);
// THIS SET'S OWN CLIENT OF A FEDERATION (a false table's txid and fee rule): the stock tool on the client folder named for it, read only
const ports = new Map();
const portOf = (fid) => {
  const dir = clientDirs.get(fid) || env.ARENA_ARBITER_CLIENT_DIR || null;
  if (!dir || !env.ARENA_STAKE_LOCK_BIN) return null;
  if (!ports.has(dir)) ports.set(dir, stakeLockPort({ bin: env.ARENA_STAKE_LOCK_BIN, dataDir: dir }));
  return ports.get(dir);
};
// THIS SET'S OWN CLIENT OF A SAFE FEDERATION A CARRIER PAID INTO (kanban #4740): the one named for it, else ARENA_LIQ_PAY_DIR when that is its client, else
// ARENA_ARBITER_CLIENT_DIR - read only, to check each carried payout row before it is served (learnCarrierPayouts)
const carrierPortOf = (fid) => {
  const liqPay = String(env.ARENA_LIQ_PAY_FEDERATION || '').toLowerCase() === fid ? env.ARENA_LIQ_PAY_DIR : null;
  const dir = clientDirs.get(fid) || liqPay || env.ARENA_ARBITER_CLIENT_DIR || null;
  if (!dir || !env.ARENA_STAKE_LOCK_BIN) return null;
  if (!ports.has(dir)) ports.set(dir, stakeLockPort({ bin: env.ARENA_STAKE_LOCK_BIN, dataDir: dir }));
  return ports.get(dir);
};
// AFTER PATH B (§5A.3B step 5): the escrow into the federations, claimed, each loss and each reserve part paid (arbiter.js payOutSlash, through
// ARENA_STAKE_LOCK_BIN on this set's clients: ARENA_ARBITER_CLIENT_DIRS=<federation hex>=<dir>,..., or the one client ARENA_ARBITER_CLIENT_DIR);
// ARENA_ARBITER_RETIRED names the federations a ruling closed to new peg-ins
const payOut = (proof, v) => payOutSlash({ proof, v, set, rpc, keep, say, bin: env.ARENA_STAKE_LOCK_BIN, dirOf: (fid) => clientDirs.get(fid) || env.ARENA_ARBITER_CLIENT_DIR || null,
  payee,
  federations: federationView, retired: String(env.ARENA_ARBITER_RETIRED || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean),
  feeSats: BigInt(env.ARENA_ARBITER_FEE_SATS || 1000), pegInFeeSats: BigInt(env.ARENA_ARBITER_PEGIN_FEE_SATS || 1000) });

let games = null;
async function loadApps() {
  if (games) return games;
  const list = String(env.ARENA_APPS || '').split(',').filter(Boolean);
  games = [];
  for (const p of list) { const m = await import(p); games.push(m.GAME || Object.values(m).find((v) => v && v.gameId && v.manifest)); }
  return games;
}

// The games, checked once: each check loads every core of every game, about 1 s of processor (kanban #7727). One that was left out is asked again.
let hosted = null;
async function hostedApps() {
  if (hosted) return hosted;
  const got = hostedPlugins(await loadApps());
  if (!got.refused.length) hosted = got;
  return got;
}

// THE TABLE PAID (§23A.5 step 4): once a liquidating federation's claim window has closed, its escrow into the set's
// client of a SAFE federation (ARENA_LIQ_PAY_DIR, through ARENA_STAKE_LOCK_BIN) and each note's payout locked to its key
async function payLiquidations() {
  if (!claims || !env.ARENA_LIQ_PAY_DIR || !env.ARENA_STAKE_LOCK_BIN) return;
  const { execFile } = await import('node:child_process');
  const run = (args) => new Promise((done) => execFile(env.ARENA_STAKE_LOCK_BIN, [...args, '--data-dir', env.ARENA_LIQ_PAY_DIR], { timeout: 900000, maxBuffer: 1 << 24 },
    // the tool's own words when it fails: its last lines (stderr), not the start of the command line, which alone filled the 200 characters
    (err, out, errOut) => { const line = String(out || '').split('\n').find((l) => l.startsWith('{')); done(line ? JSON.parse(line) : { error: String((errOut && String(errOut).trim()) || (err && err.message) || 'no answer').slice(-400) }); }));
  state.liquidations = state.liquidations || {};
  for (const [fid, at] of liqEscrows) {
    const v = state.liquidations[fid] = state.liquidations[fid] || {};
    const [txid, vout] = at.split(':');
    const spendEscrow = async (address, record = () => {}) => {
      const o = await rpc('gettxout', [txid, Number(vout), false]);
      if (!o) return { why: 'the escrow output is spent or unknown' };
      const toScript = fromHex((await rpc('validateaddress', [address])).scriptPubKey);
      const spend = buildEscrowPegin({ escrow: { txid: fromHex(txid).reverse(), vout: Number(vout), value: BigInt(Math.round(Number(o.value) * 1e8)) }, set, toScript,
        feeSats: BigInt(env.ARENA_ARBITER_FEE_SATS || 1000) });
      if (!spend.ok) return { why: spend.why };
      const signed = assemble({ slash: spend, signatures: set.members.slice(0, set.k).map((m) => ({ key: m.key, sig: memberSign(m, spend.sighash) })), set });
      if (!signed.ok) return { why: signed.why };
      const sats = String(BigInt(Math.round(Number(o.value) * 1e8)));
      // kept before the broadcast (kanban #1232)
      const t = await txidOf(rpc, signed.hex); if (t) record({ txid: t, hex: signed.hex, input: { txid, vout: Number(vout) }, sats });
      // with the escrow's amount (kanban #723: the liquidation's event names it), read before it is spent
      return { ...(await post(rpc, signed.hex)), sats };
    };
    // THE REMAINDER GOES TO THE PROTOCOL RESERVES (§5A.3, §23A.5): it is e-cash in the safe federation by now, so that federation's reserve key
    const remainderPayees = async (fidHex, msat) => {
      const into = String(env.ARENA_LIQ_PAY_FEDERATION || '').toLowerCase();
      const f = (await federationView()).find((x) => x.federation === into);
      const to = payee(into, f && f.reserveKey);
      if (!to.key) throw new Error(`${to.why}: the remainder waits`);
      return [{ key: to.key, msat, part: 'reserves' }];
    };
    // THE HALT AS THE SEATS LISTED IT, kept once (kanban #723): the liquidation's event says it after the seats forget the federation
    if (!v.halt) { try { const l = await claims.liquidation(fid); if (l) { v.halt = haltOfListing(l); keep(); } } catch { /* next pass */ } }
    let r; try { r = await payOutLiquidation({ fid, v, claims, height: async () => Number(await rpc('getblockcount')), run, spendEscrow, remainderPayees, keep, say, resume: (i) => resumeIntent(rpc, i, i.input) }); } catch (e) { r = { why: e.message }; }
    if (r.why) say({ liquidation: fid.slice(0, 16), waits: r.why });
  }
}

// THE CARRIERS' PAYOUTS (kanban #1093): a guardian bond's census-key escrow pays each claim through a carrier seat in a safe federation, and that lock
// was listed nowhere a page reads - GET /liquidation-payouts named only what this set paid itself, so a player paid at face from a guardian's bond
// never collected it. Each seat lists where it carried (GET /liquidations escrows[].carried[].payouts); a row is kept only for a claim this set
// accepted, to that claim's key, at most its face. A seat's false row costs the page one failed refund (liquidation-claim.js, kanban #2328 cap).
// ONE SEAT'S ROW NO LONGER DECIDES A PAYOUT (kanban #4740, audit #4535 d1-pat-halt-3): the first row any seat listed per outpoint was kept for good,
// with the msat and `into` that seat wrote - a seat listed ahead of the carrier copied its real outpoint with face-1 msat, the arbiter served that,
// the page's refund was refused and the player's guardian-bond payout was never collected; a seat could also add rows for made-up txids every pass.
// Now each row is checked in this set's own client of the federation it names (carrierPortOf): the contract stored at that outpoint must be the
// refund the page will make - that msat to that claim's key - and the first row that holds is kept; a row that does not is never served. Where this
// set reads no client of that federation, a claim's row is served only while it is the one row every seat listing that claim names (a contested
// claim waits; such a row is decided again every pass it is listed, so a row kept before this change is dropped once contested). At most
// CARRIED_ROWS_PER_CLAIM rows of one claim are read from one seat a pass, and a refused row is asked again only after CARRIED_RECHECK_MS.
async function learnCarrierPayouts() {
  if (!claims) return;
  state.carried = state.carried || {};
  const before = JSON.stringify(state.carried);
  const listed = new Map();   // fid -> nonce -> Map(row key -> row): every distinct row the seats list this pass
  for (const seat of seats) {
    let j; try { j = await get(`${seat}/liquidations`); } catch { continue; }
    const perClaim = new Map();   // fid|nonce -> rows read from this seat
    for (const l of j && Array.isArray(j.liquidations) ? j.liquidations : []) {
      const fid = l && typeof l.federation === 'string' ? l.federation.toLowerCase() : '';
      if (!/^[0-9a-f]{64}$/.test(fid) || !Array.isArray(l.escrows)) continue;
      const accepted = new Map(claims.claimed(fid).map((c) => [String(c.nonce).toLowerCase(), c]));
      if (!accepted.size) continue;
      // kanban #6318: a row is read by type
      const list = (x) => (Array.isArray(x) ? x : []), strings = (...x) => x.every((y) => typeof y === 'string');
      for (const e of l.escrows) for (const c of list(e && e.carried)) for (const p of list(c && c.payouts)) {
        if (!p || !strings(p.nonce, p.payoutPk, p.txid, c.into)) { say({ carried: fid.slice(0, 16), leftOut: 'a row with a field of another type', seat: seats.indexOf(seat) }); continue; }
        const nonce = p.nonce.toLowerCase();
        const a = accepted.get(nonce);
        if (!a || String(a.payoutPk).toLowerCase() !== p.payoutPk.toLowerCase()) continue;
        let msat; try { msat = BigInt(String(p.msat)); } catch { continue; }
        if (msat <= 0n || msat > BigInt(a.amountMsat)) continue;
        if (!/^[0-9a-f]{64}$/.test(String(p.txid)) || !Number.isInteger(p.outIdx) || p.outIdx < 0 || !/^[0-9a-f]{64}$/.test(String(c.into).toLowerCase())) continue;
        const n = perClaim.get(`${fid}|${nonce}`) || 0;
        if (n >= CARRIED_ROWS_PER_CLAIM) continue;
        perClaim.set(`${fid}|${nonce}`, n + 1);
        const r = { payoutPk: String(p.payoutPk).toLowerCase(), msat: String(msat), txid: String(p.txid), outIdx: p.outIdx, into: String(c.into).toLowerCase(), nonce, part: 'claim', carrier: seat };
        const byNonce = listed.get(fid) || listed.set(fid, new Map()).get(fid);
        const rows = byNonce.get(nonce) || byNonce.set(nonce, new Map()).get(nonce);
        const k = `${r.txid}:${r.outIdx}|${r.msat}|${r.into}|${r.payoutPk}`;
        if (!rows.has(k)) rows.set(k, r);
      }
    }
  }
  for (const [fid, byNonce] of listed) {
    const kept = state.carried[fid] = state.carried[fid] || {};
    for (const [nonce, rows] of byNonce) {
      let held = Object.values(kept).some((x) => x.nonce === nonce && x.checked);
      const open = [];
      for (const r of rows.values()) {
        const at = `${r.txid}:${r.outIdx}`;
        if (kept[at] && kept[at].checked) continue;   // the first row the federation held at that outpoint stands
        const ok = await carriedRowHolds(r);
        if (ok === true) { kept[at] = { ...r, checked: true }; held = true; } else if (ok === null) open.push(r);
      }
      // unchecked rows of this claim: decided again on this pass's listing - served only while one row is all the seats name for it
      for (const [at, x] of Object.entries(kept)) if (x.nonce === nonce && !x.checked) delete kept[at];
      if (!held && rows.size === 1 && open.length === 1) { const r = open[0], at = `${r.txid}:${r.outIdx}`; if (!kept[at]) kept[at] = r; }
    }
  }
  if (JSON.stringify(state.carried) !== before) keep();
}

// kanban #4740: a carried row checked in this set's client of the federation it names (learnCarrierPayouts, above)
const CARRIED_ROWS_PER_CLAIM = 4, CARRIED_RECHECK_MS = 600000;
const carriedRefused = new Map();   // kanban #4740: row -> when the federation refused it
async function carriedRowHolds(r) {
  const port = carrierPortOf(r.into);
  if (!port) return null;   // no client of that federation here
  const k = `${r.into}|${r.txid}:${r.outIdx}|${r.msat}|${r.payoutPk}`;
  const t = carriedRefused.get(k); if (t && Date.now() - t < CARRIED_RECHECK_MS) return false;
  let holds;
  try {
    const pk = fromHex(r.payoutPk);
    const [st, id] = await Promise.all([port.status({ txid: fromHex(r.txid), outIdx: BigInt(r.outIdx) }),
      port.contractId({ paymentImage: { kind: 'hash', bytes: new Uint8Array(32) }, amountMsat: BigInt(r.msat), claimPk: pk, refundPk: pk, expiration: 0 })]);
    holds = !!(st && st.stored) && String(st.stored.contractId) === String(id);
  } catch (e) { say({ carriedPayout: `${r.txid.slice(0, 16)}:${r.outIdx}`, unread: String(e.message).slice(0, 200) }); return null; }
  if (holds) return true;
  if (carriedRefused.size >= 4096) carriedRefused.clear();
  carriedRefused.set(k, Date.now());
  return false;
}

// THIS ARBITER'S OWN RE-CHECK OF A THEFT (RULED 2026-12-07 on kanban #4479 Q1): a TheftProof of that federation that a seat lists (GET /slashes theftSlashes, its
// bytes at GET /slashes?proof=), naming the mark the seats confirmed; its sessions verified by this arbiter's own stake-lock tool (theft-verify, sessionsShowMark)
// and, for an unbacked spend, the spend read on this arbiter's own chain 6 deep (spendStands). Kept once verified: the seats stop listing a theft row once its
// bond is started. Answers { ok, markHeight, proof } - the spend's block height - or why not.
const runTheftVerify = (input) => new Promise((done) => {
  if (!env.ARENA_STAKE_LOCK_BIN) { done(null); return; }
  import('node:child_process').then(({ spawn }) => {
    let out = ''; const c = spawn(env.ARENA_STAKE_LOCK_BIN, ['--mode', THEFT_VERIFY_MODE], { stdio: ['pipe', 'pipe', 'ignore'] });
    const t = setTimeout(() => { try { c.kill('SIGKILL'); } catch { /* gone */ } }, 600000);
    c.stdout.on('data', (b) => { out += b; }); c.on('error', () => { clearTimeout(t); done(null); });
    c.on('close', () => { clearTimeout(t); const l = String(out).trim().split('\n').reverse().find((x) => x.startsWith('{')); try { done(l ? JSON.parse(l) : null); } catch { done(null); } });
    c.stdin.end(JSON.stringify(input));
  }, () => done(null));
});
// EVERY PASS, EVERY CONFIRMED MARK A STRICT MAJORITY OF THE SEATS LIST IS RE-CHECKED while its proof is listed (kanban #4479), and kept once it stands
async function learnTheftMarks() {
  const votes = new Map();
  for (const seat of seats) {
    let j; try { j = await get(`${seat}/liquidations`); } catch { continue; }
    for (const l of (j && j.liquidations) || []) {
      const a = l && l.alarm; if (!a || a.state !== 'CONFIRMED' || a.kind !== 'unbacked-spend') continue;
      const k = `${String(l.federation).toLowerCase()}|${String(a.txid).toLowerCase()}`; votes.set(k, (votes.get(k) || 0) + 1);
    }
  }
  for (const [k, c] of votes) {
    if (c < Math.floor(seats.length / 2) + 1) continue;
    const [fid, txid] = k.split('|');
    if (state.theftChecked && state.theftChecked[fid] && state.theftChecked[fid].key === `spend:${txid}`) continue;
    const v = await verifyTheft(fid, { kind: 'unbacked-spend', txid, session: null });
    if (!v.ok) say({ theft: fid.slice(0, 16), waits: v.why });
  }
}
// THE CAP OF A ROBBED FEDERATION (kanban #4482 part 2): its outstanding e-cash at the end of the first signed session at or after the mark, read from the
// sessions this set's own client of it exports (0 .. the proof's last session) with its own theft-verify; null until it can be read
const heldEscrowMsat = new Map();   // kanban #4492: fid -> the escrows available at its last pass, named with a held cap
const capWhy = new Map();   // kanban #4492: fid -> why its cap is not read (named on the plan, terminal after the window)
// AN INFLATION'S CAP (kanban #4492, RULED comment 13863): at the end of the session before the inflation session (lastSession, the proof's mark), by
// session - never by a height; one that cannot be read is said by name (capWhy), the escrow held
async function capOf(fid, markHeight, lastSession, kind = null) {
  capWhy.delete(fid);
  const dir = liqClients.get(fid);
  if (!dir || !env.ARENA_STAKE_LOCK_BIN || !Number.isInteger(lastSession)) return null;
  const { spawnSync } = await import('node:child_process');
  const out = `${dir}/theft-cap-sessions.json`;
  const r = spawnSync(env.ARENA_STAKE_LOCK_BIN, ['--mode', 'session-export', '--data-dir', dir, '--from', '0', '--to', String(lastSession), '--out', out], { encoding: 'utf8', timeout: 600000 });
  let ex = null; try { ex = JSON.parse(readFileSync(out, 'utf8')); } catch { ex = null; }
  if (!ex || !Array.isArray(ex.sessions) || ex.sessions.length !== lastSession + 1) { say({ theft: fid.slice(0, 16), cap: `the sessions were not exported: ${String(r.stderr || '').trim().slice(-200)}` }); return null; }
  const c = kind === 'inflation' ? await inflationCapMsat({ federationId: fid, config: ex.config, sessions: ex.sessions, inflationSession: lastSession, verify: runTheftVerify })
    : await theftCapMsat({ federationId: fid, config: ex.config, sessions: ex.sessions, markHeight, verify: runTheftVerify });
  if (!c.ok) { say({ theft: fid.slice(0, 16), cap: c.why }); capWhy.set(fid, c.why); return null; }
  say({ theft: fid.slice(0, 16), capMsat: String(c.capMsat), session: c.session, coversHeight: c.coversHeight, issued: c.issuedMsat, redeemed: c.redeemedMsat });
  return String(c.capMsat);
}
// THE GUARDIAN-BOND ESCROWS AVAILABLE (kanban #4482 part 2): each census-key escrow chain the seats list, at its first spend's value, less the carrier's margin
// (payout and peg-in parts) and a fee allowance - what the escrows can pay claims at most. Null while none is counted
const ESCROW_FEE_ALLOWANCE_MSAT = 10_000_000n;
// EVERY CHAIN ANY PASS SAW (kanban #4496, state audit sm1-federation-41): read from the seats that answered one pass only, a seat slow in the pass
// after the close dropped its chain, the payout was pro-rated on half the escrows and the paid notes are final - short for good. `kept` (state, per
// federation: chain -> what each seat named) holds every seat's word of every pass; a pass adds to it and never takes a chain away.
// ONE SEAT'S LISTING CANNOT EMPTY A CHAIN (kanban #4529), AND ITS WORD ALONE NAMES NONE (kanban #7368: a chain only one seat named had no vote against
// it and was summed as sent). A chain counts at the first value a strict majority of the `seatCount` seats name for it, each seat once (kanban #4709),
// over every pass: at its lowest listed seq, whole seq >= 0 and whole sats >= 0. A chain the seats not yet `heard` could still carry to a majority leaves
// the sum unread (null); one they could not is left out with a line, and the others count. A seat names at most ESCROW_CHAINS_PER_SEAT chains
const ESCROW_CHAINS_PER_SEAT = 64;
function escrowsAvailableOf(listings, kept = null, seatCount = (listings || []).length, heard = seatCount, note = () => {}) {
  const valid = (e) => !!e && Number.isSafeInteger(e.seq) && e.seq >= 0 && (typeof e.sats === 'string' || typeof e.sats === 'number') && /^[0-9]{1,16}$/.test(String(e.sats));
  const nameOfChain = (e) => { const k = e && (e.start || e.escrow); return typeof k === 'string' && /^[0-9a-f]{64}(:[0-9]{1,5})?$/i.test(k) ? k : null; };
  const book = new Map(Object.entries(kept || {}).filter(([, e]) => e && e.by).map(([k, e]) => [k, { ...e.by }]));
  (listings || []).forEach((l, i) => {
    const seat = String((l && l.seat) ?? `#${i}`);
    const mine = new Map();
    for (const e of Array.isArray(l && l.escrows) ? l.escrows : []) {
      const k = nameOfChain(e);
      if (!k || !valid(e)) continue;
      const had = mine.get(k); if (!had || e.seq < had.seq) mine.set(k, e);
    }
    let held = [...book.values()].filter((by) => by[seat]).length;
    for (const [k, e] of mine) {
      if (!book.get(k)?.[seat]) { if (held >= ESCROW_CHAINS_PER_SEAT) continue; held += 1; }
      if (!book.has(k)) book.set(k, {});
      book.get(k)[seat] = [e.seq, String(e.sats)];
    }
  });
  const need = Math.floor(seatCount / 2) + 1;
  const first = new Map();
  let open = false;
  for (const [k, by] of book) {
    if (kept) kept[k] = { start: k, by };
    const votes = new Map();
    for (const [seq, sats] of Object.values(by)) { const v = votes.get(`${seq}/${sats}`) || { n: 0, sats }; v.n += 1; votes.set(`${seq}/${sats}`, v); }
    const best = [...votes.values()].sort((x, y) => y.n - x.n)[0];
    if (best.n >= need) { first.set(k, best); continue; }
    if (best.n + (seatCount - heard) >= need) open = true;
    note({ escrowChain: k.slice(0, 16), notCounted: `${best.n} of ${seatCount} seats name it` });
  }
  if (open) return null;
  if (!first.size) return null;
  const net = CARRIER_PEGIN_FEE_MSAT[network] !== undefined ? network : 'regtest';
  const margin = CARRIER_PAYOUT_FEE_MSAT[net] + CARRIER_PEGIN_FEE_MSAT[net] + ESCROW_FEE_ALLOWANCE_MSAT;
  let sum = 0n;
  for (const e of first.values()) { const v = BigInt(e.sats) * 1000n - margin; if (v > 0n) sum += v; }
  // a sum of 0 from listings is none read (kanban #7368): as a payable it sent the whole escrow to the reserves over the unpaid claims
  return sum > 0n ? String(sum) : null;
}
const THEFT_IDS_PER_SEAT = 64, THEFT_READ_MS = 180000;     // kanban #4763: bounds of one pass's TheftProof reads
async function verifyTheft(fid, mark) {
  const key = mark.kind === 'unbacked-spend' ? `spend:${mark.txid}` : `session:${mark.session}`;
  state.theftChecked = state.theftChecked || {};
  const held = state.theftChecked[fid];
  if (held && held.key === key) {
    if (held.capMsat === undefined || held.capMsat === null) { const c = await capOf(fid, held.markHeight, held.lastSession, mark.kind); if (c !== null) { held.capMsat = c; keep(); } }
    return { ok: true, markHeight: held.markHeight, proof: held.proof, capMsat: held.capMsat ?? null, capWhy: held.capMsat == null ? capWhy.get(fid) || null : null };
  }
  // kanban #4763: every seat that lists an id is kept (id -> [seats]), not only the first - one hostile seat listed ahead of the honest ones that
  // lists the honest proof's id and serves junk (or stalls) at GET /slashes?proof=<id> no longer hides the copies the other seats hold. The bytes
  // must hash to the listed id before they are read; a seat counts at most THEFT_IDS_PER_SEAT well-formed ids of that federation, ids listed by
  // more seats are read first, and the reads of one pass stop after THEFT_READ_MS (the rest next pass), so made-up ids cannot stall the pass
  const ids = new Map();
  for (const seat of seats) {
    try {
      const j = await get(`${seat}/slashes`); let n = 0;
      for (const r of [...(j.theftSlashes || []), ...(j.theftProofs || [])]) {
        if (n >= THEFT_IDS_PER_SEAT) break;
        const id = String(r && r.proof).toLowerCase();
        if (String(r && r.federation).toLowerCase() !== fid || !/^[0-9a-f]{64}$/.test(id)) continue;
        const at = ids.get(id) || []; if (at.includes(seat)) continue;
        at.push(seat); ids.set(id, at); n++;
      }
    } catch { /* next seat */ }
  }
  if (!ids.size) return { ok: false, why: 'no seat lists a TheftProof of that federation yet' };
  let why = 'no TheftProof of that mark';
  const until = Date.now() + THEFT_READ_MS;
  for (const [id, at] of [...ids].sort((a, b) => b[1].length - a[1].length)) {
    let p = null;
    for (const seat of at) {
      if (Date.now() > until) return { ok: false, why: `${why} (the TheftProof reads of this pass ran out of time)` };
      try {
        const bytes = await get(`${seat}/slashes?proof=${id}`, 'bytes');
        if (toHex(theftProofId(bytes)) !== id) throw new Error('those bytes are not the proof that id names');
        p = decodeTheftProof(bytes); break;
      } catch (e) { why = `proof ${id.slice(0, 16)} not read: ${e.message}`; }
    }
    if (!p) continue;
    if (toHex(p.federationId) !== fid || p.mark.kind !== mark.kind) { why = 'a listed proof names another federation or mark'; continue; }
    if (mark.kind === 'unbacked-spend' && toHex(p.mark.spendTxid) !== mark.txid) { why = 'a listed proof names another spend'; continue; }
    let spendHeight = null, spend = null;
    if (mark.kind === 'unbacked-spend') {
      let tx = null; try { tx = await rpc('getrawtransaction', [mark.txid, true]); } catch { tx = null; }
      const confirmations = tx && Number.isInteger(tx.confirmations) ? tx.confirmations : null;
      spend = spendStands(p, { confirmations });
      if (!spend.ok) { why = `the spend on this arbiter's chain: ${spend.why}`; continue; }
      try { spendHeight = Number((await rpc('getblockheader', [tx.blockhash])).height); } catch { spendHeight = null; }
      if (!Number.isInteger(spendHeight)) { why = 'the spend\'s block was not read on this arbiter\'s chain'; continue; }
    }
    const v = await runTheftVerify(theftVerifyInput(p));
    if (!v || v.mode !== THEFT_VERIFY_MODE) { why = 'this arbiter\'s stake-lock tool verifies no theft proof'; continue; }
    const shown = sessionsShowMark(p, v, { spendHeight });
    if (!shown.ok) { why = `the sessions: ${shown.why}`; continue; }
    // verified with the federation's own keys, not only with those of the config in the proof (kanban #8028)
    let from = null; try { from = recordInviteSource(p.record, verifySig); } catch { from = null; }
    const other = ownKeysRefusal(v, await guardianKeysFor(fid, [from]));
    if (other) { why = other; continue; }
    // kanban #4492 (RULED comment 13863 point 1): an inflation's mark height is its session's consensus height, as the verified sessions 0..mark say it
    const markHeight = mark.kind === 'unbacked-spend' ? spendHeight : (Number.isInteger(v.coversHeight) ? v.coversHeight : Number(p.mark.height));
    const capMsat = await capOf(fid, markHeight, p.mark.session, mark.kind);
    state.theftChecked[fid] = { key, markHeight, proof: id, why: shown.why, lastSession: p.mark.session, capMsat, atMs: Date.now() }; keep();
    say({ theft: fid.slice(0, 16), verified: shown.why, markHeight, proof: id.slice(0, 16), capMsat });
    return { ok: true, markHeight, proof: id, capMsat, capWhy: capMsat === null ? capWhy.get(fid) || null : null };
  }
  return { ok: false, why };
}

const haltOfListing = (l) => ({ height: Number(l.haltHeight), proof: l.haltProof ? { session: l.haltProof.session, observers: l.haltProof.observers,
  abandoned: l.haltProof.abandoned || [], id: l.haltProof.id } : null });

// THE SET'S EVENTS, PUBLISHED (kanban #723, the owner 2026-10-27: liquidations and slashes in the explorer as their own events, with every payout and
// its transaction): after each pass every liquidation and every posted slash this set keeps is said as an event (arbitration-events.js), signed
// by k members, and posted to every seat (POST /liquidations/events) - ARENA_ARBITER_SEATS and ARENA_ARBITER_PUBLISH - when it changed or
// a seat has not taken it within PUBLISH_AGAIN_MS; the seats hand it on to each other and list it at GET /liquidations
const PUBLISH_AGAIN_MS = Number(env.ARENA_ARBITER_PUBLISH_AGAIN_MS || 1800000);
const publishTo = [...new Set([...seats, ...String(env.ARENA_ARBITER_PUBLISH || '').split(',').map((x) => x.trim().replace(/\/+$/, '')).filter(Boolean)])];
const postedTo = new Map();            // seat -> Map(event key -> { hash, at })
function arbiterEvents() {
  const out = [];
  const into = String(env.ARENA_LIQ_PAY_FEDERATION || '').toLowerCase() || null;
  // THE SET'S OWN CLAIMS DOOR, said in the signed event (kanban #1148): ARENA_ARBITER_DOOR, the public URL its /liquidation-claims answers at.
  // A page presents a player's notes only at a door the set signed - a seat's ARENA_LIQUIDATION_CLAIMS is its operator's word, not the set's
  const door = String(env.ARENA_ARBITER_DOOR || '').trim().replace(/\/+$/, '') || null;
  state.events = state.events || {};
  let changed = false;
  for (const [fid, v] of Object.entries(state.liquidations || {})) {
    const body = liquidationEvent({ network, fid, v, claims: claims ? claims.claimed(fid) : [], escrowAt: liqEscrows.get(fid) || null, into, door });
    const kept = state.events[`liquidation:${fid}`] = state.events[`liquidation:${fid}`] || {};
    const s1 = stampEvent(body, kept); changed = changed || s1.changed; out.push(s1.event);
  }
  for (const [proof, v] of Object.entries(state.handled || {})) {
    if (!v.posted || v.gone) continue;   // `gone`: the seats may hold the event of before the state file was lost, which says more
    const body = slashEvent({ network, proof, v });
    const kept = state.events[`slash:${proof}`] = state.events[`slash:${proof}`] || {};
    if (!Number.isFinite(kept.firstMs) && Number.isFinite(v.at)) kept.firstMs = v.at;
    const s1 = stampEvent(body, kept); changed = changed || s1.changed; out.push(s1.event);
  }
  if (changed) keep();
  return out;
}
async function publishEvents() {
  const events = arbiterEvents();
  if (!events.length || !publishTo.length) return;
  const signed = events.map((e) => ({ key: eventKey(e), hash: String(e.atMs), said: signEvent(e, set, memberSign) }));
  let sent = 0;
  await Promise.all(publishTo.map(async (seat) => {
    const mine = postedTo.get(seat) || new Map(); postedTo.set(seat, mine);
    for (const x of signed) {
      const had = mine.get(x.key);
      if (had && had.hash === x.hash && Date.now() - had.at < PUBLISH_AGAIN_MS) continue;
      try {
        const r = await fetch(`${seat}/liquidations/events`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(x.said), signal: AbortSignal.timeout(15000) });
        if (r.ok) { mine.set(x.key, { hash: x.hash, at: Date.now() }); sent++; }
      } catch { /* that seat next pass */ }
    }
  }));
  if (sent) say({ eventsPublished: sent, events: signed.length, seats: publishTo.length });
}

/** A kept intent of an abandoned output's slash, refused with that output unspent, is built anew only this many blocks after its slash height (kanban #1357). */
const INTENT_REBUILD_BLOCKS = 6;
/**
 * A SLASH RECORDED BEFORE ITS BROADCAST (kanban #1232), RESUMED (kanban #1357): true when the pass is done with it for now - posted (on the
 * chain, in the mempool, its bond spent, or its bytes sent again) or waiting (no answer, or an abandoned output's refused and younger than
 * INTENT_REBUILD_BLOCKS). false: built anew. A proof's slash that is refused is built anew at once, in its proof's turn: should the refused one
 * confirm from a peer after all, checkPosted finds it (kanban #6936).
 * An intent an older arbiter kept (a txid alone) is read as before.
 */
async function resumeKept(seat, s, kind) {
  const intent = state.intents[s.proof];
  if (!intent) return false;
  const posted = (why) => {
    const { atMs: _a, txid: _t, hex: _h, ...rest } = intent;
    state.handled[s.proof] = { at: Date.now(), done: true, posted: intent.txid, ...rest };
    delete state.intents[s.proof]; keep();
    say({ seat, [kind === 'abandoned' ? 'abandoned' : 'proof']: s.proof.slice(0, 16), node: String(s.node || '').slice(0, 16), posted: intent.txid, why });
    return true;
  };
  if (!(intent.hex && intent.bond)) return (await intentLanded(rpc, intent.txid, 1)) ? posted('its recorded slash is on the chain') : false;
  const r = await resumeSlashIntent(rpc, intent, { rebuildBlocks: kind === 'slash' ? 0 : INTENT_REBUILD_BLOCKS });
  if (r.step !== 'wait') unsettled.delete(s.proof);
  if (r.step === 'posted') return posted(r.why);
  // ITS BOND SPENT BY ANOTHER, OR THE SLASH REORGED OUT (kanban #4820): never booked as posted; kept, and the operator told every pass
  // unless a slash that paid nobody took the bond, or this proof's own from before a lost state file: handled as such (kanban #6936)
  if (r.step === 'lost' && kind === 'slash' && (slashOn(intent.bond) || onChain.get(bondKey(intent.bond))?.proof === s.proof)) { delete state.intents[s.proof]; keep(); return false; }
  if (r.step === 'lost') {
    // ANOTHER SLASH RECORDED HERE TOOK THE BOND AND IS NOT BOOKED YET: a peer may still mine this one in its place, so its players are counted this pass as well, and
    // no other proof pays them meanwhile. A bond a stranger's transaction took is not waited for: nothing would end that wait
    const rivals = Object.entries(state.intents).filter(([id, x]) => id !== s.proof && x.bond && bondKey(x.bond) === bondKey(intent.bond));
    if (intent.players?.length) for (const [, x] of rivals) if (await intentLanded(rpc, x.txid, 1)) unsettled.set(s.proof, { round: intent.round, spent: false });
    say({ seat, proof: s.proof.slice(0, 16), alert: `its recorded slash ${intent.txid.slice(0, 16)} is not on the chain: ${r.why}` });
    return true;
  }
  if (r.step === 'wait') { if (intent.players?.length) unsettled.set(s.proof, { round: intent.round, spent: false }); say({ seat, proof: s.proof.slice(0, 16), waiting: `its recorded slash ${intent.txid.slice(0, 16)} is not taken (${r.why}): sent again next pass` }); return true; }
  delete state.intents[s.proof]; keep();
  return false;
}
// A LISTING IS ITS SEAT'S WORD: a row is copied into its known form before anything reads or prints it (kanban #6136) - every hex field 64
// characters or absent, `since` a whole number, and a row that names no proof is no row
const HEX_FIELDS = ['proof', 'node', 'entry', 'proofRef'];
const listedRows = (list) => (Array.isArray(list) ? list : []).flatMap((x) => {
  const row = {};
  for (const k of HEX_FIELDS) if (typeof x?.[k] === 'string' && /^[0-9a-f]{64}$/.test(x[k])) row[k] = x[k];
  if (Number.isSafeInteger(x?.since)) row.since = x.since;
  return row.proof ? [row] : [];
});
const slashesOnChain = slashReader({ rpc, set, kept: state.slashes ||= {}, keep,
  pruned: ({ from, first }) => say({ alert: `this node has pruned blocks ${from} to ${first - 1}: a slash of this set in them that this state does not hold is not found` }) });
// WHAT THIS STATE HOLDS AS POSTED, HELD TO THE CHAIN (kanban #6936): a slash the mempool dropped may still confirm from a peer's, so the bond may go to another
// slash of this set than the one kept, or to the same proof's other transaction. A row the chain does not bear out is taken back, and its proof is read again.
// The first time, for a state file older than what this arbiter did: an escrow's spend is recorded before it is sent, so one spent with no stage kept was spent later
let compared = false;
async function checkPosted() {
  for (const [name, v] of Object.entries(state.handled)) {
    if (!v.posted || v.heldFor || v.settled || v.gone || v.stages?.length) continue;
    const seen = v.bond ? onChain.get(bondKey(v.bond)) : [...onChain.values()].find((x) => x.txid === v.posted);   // a row an older arbiter kept names no bond
    if (seen?.proof === name) {
      if (seen.txid !== v.posted || !v.bond) { Object.assign(v, { bond: seen.bond, posted: seen.txid, slashHeight: seen.slashHeight, escrowSats: seen.escrowSats }); keep(); }
      if (!compared && !(await rpc('gettxout', [v.posted, 1, true]))) { v.gone = true; keep(); }
      continue;
    }
    // a slash that pays its own players and is lost stays as it was before #6936: said by the pay-out each pass
    const lost = !seen && v.bond && (!v.players?.length || v.claim) && !(await rpc('gettxout', [v.posted, 1, true])) && await rpc('gettxout', [v.bond.txid, v.bond.vout, true]);
    if (!seen && !lost) continue;
    delete state.handled[name]; if (v.claim) delete state.handled[v.claim]; keep();
    say({ proof: name.slice(0, 16), slash: v.posted, why: seen ? `slash ${seen.txid.slice(0, 16)} took that bond: this proof is read again` : 'in no block and not in the mempool, and its bond is free: this proof is read again' });
  }
  compared = true;
}
const saidAt = new Map();
/** Whether `what` is to be said now: the first time, and once a day after it. */
const due = (what) => Date.now() - (saidAt.get(what) ?? 0) >= 24 * 3600 * 1000 && !!saidAt.set(what, Date.now());
// THE ESCROW OF A SLASH THAT PAID NOBODY IS HELD (kanban #6936), whether a proof waits for it or none is known: the accused lists its own first. The end of the
// hold ends no claim: until the escrow is spent a complete proof is still paid from it
let escrowsHeld = null;
async function holdOf(proof, v) {
  if (v.players?.length || v.stages?.length) return null;
  const held = { slash: proof, sats: v.escrowSats };
  try {
    const hold = await slashHold(rpc, v.posted);
    // unconfirmed is held too: a block between this read and the pay-out's would otherwise pay the reserves
    if (!hold) return { ...held, until: null, why: 'its escrow has no confirmation yet, or is spent' };
    if (!hold.over) return { ...held, until: new Date(hold.untilS * 1000).toISOString() };
  } catch (e) { return { ...held, until: null, why: e.message }; }
  if (due(`end ${proof}`)) say({ escrowHoldEnded: held });
  return null;
}
// AN ESCROW SPENT BY A STATE THIS ARBITER LOST (kanban #6936): its own client of the federation still knows what it paid under that slash's name (payOutSlash's key).
// A client or a tool that cannot say is not a yes. A payout the tool knows as accepted and does not find is one: the guardians drop a contract its player collected,
// and a share paid in part is another contract than the one asked for
const ACCEPTED = /the payout transaction \S+ was accepted, and \d+ of its \d+ payouts were found/;
async function sayGone(proof, v) {
  const players = (v.claim ? state.handled[v.claim] : v)?.players || [];
  if (!due(`gone ${proof} ${players.length}`)) return;
  const unpaid = new Map(); let shown = true;
  for (const federation of new Set(players.map((p) => p.federation))) {
    const list = players.filter((p) => p.federation === federation).map((p) => ({ key: toHex(refundKeyOf(fromHex(p.key))), msat: p.msat })), port = portOf(federation);
    try {
      if (!port) throw new Error('this set has no client of that federation');
      const r = await port.payoutsSent(list, `slash-arb:${proof}:0:${federation}`);
      if (!r.found) unpaid.set(federation, r.rejected ? `the guardians refused that payout: ${r.why}` : 'it made no payout for that slash');
    } catch (e) { if (ACCEPTED.test(e.message)) shown = false; else unpaid.set(federation, e.message); }
  }
  const paid = players.length > 0 && !unpaid.size;
  if (paid) { v.settled = true; keep(); }
  say({ proof: proof.slice(0, 16), ...(paid && shown ? { paidBefore: players.length, why: 'its escrow was spent by a state this arbiter lost, and its client shows the players paid' }
    : paid ? { payoutAccepted: true, why: 'its escrow was spent by a state this arbiter lost. Its client had the payout for that slash accepted and no longer finds all of these players\' shares in it: '
      + 'collected, paid in part, or paid out before their proof came. Nothing more is owed from it' }
    : players.length ? { alert: 'its escrow is spent, and neither this state nor its client shows these players paid: they may be unpaid, and nobody is paid from it again',
      client: Object.fromEntries(unpaid), players: players.filter((p) => unpaid.has(p.federation)).map(({ key, msat, federation }) => ({ key, msat, federation })) }
      : { alert: 'its escrow is spent and this state does not say for whom: no proof it holds is owed from it, and nobody is paid from it again' }) });
}
async function pass() {
  await learnGuardianKeys().catch((e) => say({ guardianKeysError: e.message }));
  await payLiquidations().catch((e) => say({ liquidationsError: e.message }));
  await learnCarrierPayouts().catch((e) => say({ carrierPayoutsError: e.message }));
  await learnTheftMarks().catch((e) => say({ theftMarksError: e.message }));
  // EVERY RECORDED SLASH BEFORE ANY PROOF IS READ (kanban #6936): one sent before a stop owes its players already, and a proof read ahead of it would pay them again
  const resting = new Set(), recorded = Object.entries(state.intents).filter(([, x]) => !x.heldFor);
  let chainRead = true;
  const unreadable = (e) => { chainRead = false; say({ chain: e.message }); };
  await slashesOnChain().then((x) => { onChain = x; }).catch(unreadable);
  for (const [name, x] of recorded) if (await resumeKept(undefined, { proof: name, node: x.node }, 'slash')) resting.add(name);
  if (chainRead) await checkPosted().catch(unreadable);
  // THE PROOFS OF A ROUND IN ASCENDING PROOF ID (§5A.3): the first pays each loss, a later one only what is still owed
  // every seat that lists a proof is kept beside it: one that then hands nothing usable does not stand in for the rest (kanban #6136)
  const found = new Map(), abandoned = [];
  for (const seat of seats) {
    try {
      const list = await get(`${seat}/slashes`);
      for (const s of [list.slashes, list.auditSlashes, list.doubleSlashes, list.tableSlashes].flatMap(listedRows)) {
        if (state.handled[s.proof]) continue;
        const listers = found.get(s.proof) || found.set(s.proof, new Map()).get(s.proof);
        listers.set(seat, s);
      }
      // AN OUTPUT AN ABANDONED ROW LEFT (kanban #1059): each seat's own listing, so one seat's false row cannot stand in for another's true one; its node gets no release meanwhile
      // and a row from before the network's point moves no money, so it holds no release either (kanban #1062)
      for (const s of listedRows(list.abandonedSlashes).filter((x) => x.node && x.proofRef)) { if (abandonedFrom === null || !(s.since >= abandonedFrom)) continue; open.add(s.node); if (!state.handled[s.proof]) abandoned.push({ seat, s }); }
    } catch (e) { say({ seat, refused: e.message }); }
  }
  for (const { seat, s } of abandoned.sort((a, b) => (a.s.proof < b.s.proof ? -1 : 1))) {
    if (state.handled[s.proof]) continue;
    if (await resumeKept(seat, s, 'abandoned')) continue;
    let r; try { r = await handleAbandoned(seat, s); } catch (e) { r = { done: false, why: e.message }; }
    say({ seat, proof: s.proof.slice(0, 16), node: s.node.slice(0, 16), abandoned: s.proofRef.slice(0, 16), ...r });
    if (r.done) { state.handled[s.proof] = { at: Date.now(), ...r }; delete state.intents[s.proof]; keep(); }
  }
  if (!chainRead) found.clear();
  // the proof of a slash on the chain that this state lost is read again first (kanban #6936)
  const lost = new Set([...onChain.values()].map((x) => x.proof));
  const queue = [...found].sort(([a], [b]) => lost.has(b) - lost.has(a) || (a < b ? -1 : 1));
  for (const [name, listers, last] of queue) {
    const [seat, s] = listers.entries().next().value;
    if (resting.has(name)) continue;
    let r; try { r = await handle(name, listers, last); } catch (e) { r = { done: false, why: e.message }; }
    if (r.later) { queue.push([name, listers, true]); continue; }
    say({ seat, proof: name.slice(0, 16), node: (r.node || s.node || '').slice(0, 16), ...r });
    // the offence the published event names (kanban #1000, #986): what the judgement found, in `r`, never read off the list a proof came from
    if (r.done) { state.handled[name] = { at: Date.now(), ...r }; delete state.intents[name]; unsettled.delete(name); keep(); }
  }
  const held = [];
  for (const [proof, v] of Object.entries(state.handled)) {
    if (!v.posted || !v.escrowSats || v.settled || v.heldFor) continue;
    if (v.gone) { await sayGone(proof, v); continue; }
    const hold = await holdOf(proof, v);
    if (hold) { held.push(hold); if (due(`held ${proof} ${hold.until}`)) say({ escrowHeld: hold }); continue; }
    let r; try { r = await payOut(proof, v); } catch (e) { r = { why: e.message }; }
    if (r.why) say({ proof: proof.slice(0, 16), payouts: r.why });
  }
  // one on the chain that this state does not hold is known too: its proof is paid from it once a seat lists it, and until then nobody is. No time and no silence
  // of the seats ends that: what would be taken up unread may owe players
  if (chainRead) {
    const sent = new Set(Object.values(state.handled).map((v) => v.posted));
    for (const x of onChain.values()) {
      if (sent.has(x.txid) || !(await rpc('gettxout', [x.txid, 1, true]).catch(() => true))) continue;
      const listed = found.has(x.proof) || !!state.intents[x.proof];
      held.push({ slash: x.proof, sats: x.escrowSats, until: null, why: listed
        ? 'this state does not hold that slash as posted. A seat lists its proof, or a slash of it is recorded here with no answer yet, and the proof is not read to its end: the escrow is held meanwhile'
        : 'this state does not hold that slash, and no seat that answers lists its proof. The escrow stays held until that proof is listed and read to its end: without it the escrow is never paid out, '
          + 'and another proof of that bond waits as long. Start the seat that holds the proof' });
      if (due(`held ${x.proof} ${listed}`)) say({ escrowHeld: held.at(-1) });
    }
    escrowsHeld = held;
  }
  await publishEvents().catch((e) => say({ eventsError: e.message }));
}
// THE SLASH'S PAYOUTS (GET /slash-payouts?round=), for a page to collect its player's: each a pre-expired lock at txid:outIdx
const payouts = () => Object.values(state.handled).flatMap((v) => v.payouts || []);

const posted = () => Object.entries(state.handled).filter(([, v]) => v.posted).map(([proof, v]) => ({ proof, txid: v.posted, slashHeight: v.slashHeight, ...(v.heldFor ? { heldFor: v.heldFor, proofRef: v.proofRef } : {}) }));
// A RELEASE ONLY FOR A NODE NO HANDLED OR OPEN PROOF ACCUSES
const open = new Set();
const allow = ({ nodeKey }) => (open.has(toHex(nodeKey)) || Object.values(state.handled).some((v) => v.node === toHex(nodeKey))
  ? { ok: false, why: 'a slash proof against this node is open or was posted' } : { ok: true });
// A HALTED FEDERATION'S CLAIMS (§23A.5): ARENA_LIQ_CLIENTS=<federation hex>=<fedimint-cli data dir>,... - a client of
// each federation this set joined while it was OPEN, to check presented notes offline; ARENA_LIQ_ESCROWS=<federation hex>=<txid>:<vout>,...
// - the escrow output its slashes paid; the claims kept in ARENA_LIQ_CLAIMS_FILE; the halt and the spent set read from the seats
const pairs = (v) => new Map(String(v || '').split(',').map((x) => x.trim()).filter(Boolean).map((x) => x.split('=')).filter((x) => x.length === 2).map(([k, v2]) => [k.toLowerCase(), v2]));
const liqClients = pairs(env.ARENA_LIQ_CLIENTS); const liqEscrows = pairs(env.ARENA_LIQ_ESCROWS);
const liqClocks = clocksFor(network === 'testnet4' ? 'testnet4' : network).clocks;
// THE FEDERATION'S OWN GUARDIAN KEYS (kanban #2617, #2609): the config a threshold of its guardians answer alike at the endpoints its id commits
// to (trusted-guardian-keys.js), kept in the state once agreed - a halted federation may no longer answer, so they are learned each pass while
// it still does (learnGuardianKeys) and the kept ones are read after
const trustedKeys = createTrustedGuardianKeys({ fetcher: (url) => wsClientConfig(url, { timeoutMs: 6000 }), timeoutMs: 6500 });
async function guardianKeysFor(fid, invites = []) {
  state.guardianKeys = state.guardianKeys || {};
  const had = state.guardianKeys[fid];
  // a listed federation's keys are held in the release (kanban #8027, ruling 23962): answered without asking anybody; other kept ones are dropped
  const pinned = configKeysOf(fid);
  if (pinned) {
    if (otherThanPinned(pinned, had)) { delete state.guardianKeys[fid]; keep(); say({ guardianKeys: fid.slice(0, 16), note: 'the kept keys differ from the ones held here; the held ones are used' }); }
    return pinned.map((h) => fromHex(h));
  }
  if (Array.isArray(had) && had.length) return had.map((h) => fromHex(h));
  let k = null; try { k = await trustedKeys.of(fid, invites.filter(Boolean)); } catch { k = null; }
  if (!Array.isArray(k) || !k.length) return null;
  state.guardianKeys[fid] = k; keep();
  return k.map((h) => fromHex(h));
}
async function learnGuardianKeys() {
  for (const fid of liqClients.keys()) {
    if (configKeysOf(fid) || (state.guardianKeys && state.guardianKeys[fid])) continue;
    const invites = new Map();
    for (const s of seats) {
      let j; try { j = await get(`${s}/federations`); } catch { continue; }
      for (const f of j.federations || []) {
        if (String(f.federation || '').toLowerCase() !== fid || typeof f.record !== 'string') continue;
        // with the node keys whose signatures over the record verify (kanban #2618, feedback #047): the fetch bounds record invites per signer
        // and evicts one that fails the id check - never the first 8 for good
        try { const src = recordInviteSource(fromHex(f.record), verifySig); if (src && !invites.has(src.invite)) invites.set(src.invite, src); } catch { /* not a record */ }
      }
    }
    const k = await guardianKeysFor(fid, [...invites.values()]);
    say({ liquidationKeys: fid.slice(0, 16), held: !!k });
  }
}
const inviteFederationId = (invite) => { const f = readInvite(invite).federationId; return f ? fromHex(f) : null; };
// A HALT RECORD CHECKED HERE (kanban #2617): HALTED, of the federation, at or below this arbiter's tip, signed by its own guardians (their keys),
// each signer a node of this arbiter's own census at the record's height
async function verifyHalt(fid, bytes) {
  let r; try { r = splitSignedRecord(bytes).record; } catch (e) { return { ok: false, why: e.message }; }
  // the presented record's invite is its author's: a record source, charged to its verified signers (kanban #2618)
  const keys = await guardianKeysFor(fid, [recordInviteSource(bytes, verifySig)]);
  if (!keys) return { ok: false, why: 'this arbiter holds no guardian keys of that federation (no threshold of its guardians answered one config)' };
  // the census from this set's own chain (censusRead: the chain census contract, no seat's round as a template)
  const census = await censusRead(r.height);
  if (!census.ok) return { ok: false, why: `no census at ${r.height}: ${census.why}` };
  return verifyHaltRecord(bytes, { fid, keys, census: census.entries, tip: census.tip, networkId: chainNetworkId || null, inviteFederationId });
}
// A HALT PROOF CHECKED HERE (RULED 2026-11-28 on kanban #3901 Q1): the newest record a strict majority of the seats list, signed by the federation's own guardians on this
// arbiter's census at its height; every seat's halt observations (GET /halt-observations) weighed on this arbiter's census at its tip - its active seats, never fewer than five
async function verifyHaltProof(fid, rows) {
  const v = await checkListedHaltRecord(fid, rows, { seatCount: seats.length, keysOf: (bytes) => guardianKeysFor(fid, [recordInviteSource(bytes, verifySig)]), censusAt: censusRead,
    inviteFederationId, networkId: chainNetworkId || null, verify: (sg, m, k) => { try { return schnorr.verify(sg, m, k); } catch { return false; } } });
  if (!v.ok) return v;
  const tip = Number(await rpc('getblockcount'));
  const now = await censusRead(tip);
  if (!now.ok) return { ok: false, why: `no census at the tip: ${now.why}` };
  const said = await haltAnswers(seats, fid);
  return haltProofFromSeats({ said, record: v.record, censusSeats: (now.entries || []).map((e) => e.pubkey).filter(Boolean), abandonBlocks: liqClocks.abandonBlocks,
    verify: (sg, m, k) => { try { return schnorr.verify(sg, m, k); } catch { return false; } } });
}
let claims = null;
if (liqClients.size) {
  const claimsFile = env.ARENA_LIQ_CLAIMS_FILE || null;
  // A CLAIM TAKES ITS NOTES (kanban #1253): reissued into this set's client of the federation (ARENA_LIQ_REISSUE=1 until measured on a federation);
  // a CLI that cannot reach the federation is "offline", a refusal is the federation's own answer
  const reissueInto = env.ARENA_LIQ_REISSUE === '1' ? async (fid, ecash) => {
    const dir = liqClients.get(fid); if (!dir) return { ok: false, offline: true, why: 'this set holds no client of that federation' };
    const { execFile } = await import('node:child_process');
    return new Promise((done) => execFile(env.ARENA_FEDIMINT_CLI || 'fedimint-cli', ['--data-dir', dir, 'reissue', ecash], { timeout: 120000, maxBuffer: 1 << 24 },
      (err, out, errOut) => {
        if (!err) return done({ ok: true });
        const text = `${(errOut && String(errOut)) || ''} ${err.message || ''}`;
        done({ ok: false, offline: !!err.killed || /timed out|connect|unreachable|ECONNREFUSED|no peer/i.test(text), why: text.trim().slice(-200) });
      }));
  } : null;
  claims = createLiquidationClaims({
    // A ROBBED FEDERATION STOPS REISSUING (kanban #4482): the first height the door's reissue went unanswered, kept; a later reissue that lands clears it
    take: async (fid, ecash) => {
      let t; try { t = await reissueInto(fid, ecash); } catch (e) { t = { ok: false, offline: true, why: e.message }; }
      state.reissueStopped = state.reissueStopped || {};
      // ANY ANSWER OF THE FEDERATION IS A REISSUING ONE (kanban #4491): a reissue that timed out but landed is refused as spent when presented
      // again - the federation answered, so it runs; only `ok` cleared the stop, and one timeout closed the window of a running federation
      if (t && (t.ok || !t.offline)) { if (state.reissueStopped[fid] !== undefined) { delete state.reissueStopped[fid]; keep(); } }
      else if (t && t.offline && state.reissueStopped[fid] === undefined) { try { state.reissueStopped[fid] = Number(await rpc('getblockcount')); keep(); } catch { /* next claim */ } }
      return t;
    },
    validate: fedimintNoteValidator({ cli: env.ARENA_FEDIMINT_CLI || 'fedimint-cli', dataDirFor: (fid) => liqClients.get(fid) || null, home: env.ARENA_FEDIMINT_HOME || env.HOME }),
    // EVERY SEAT, EVERY COPY CHECKED (kanban #1236, audit 2 RES-4): the first copy any seat listed was taken unchecked
    // NOTHING OF IT FROM THE FIRST SEAT (kanban #2617, feedback #046): the listing was listings[0] whole - its halt height, clocks and halt record
    // unchecked, so one seat listed first voided every claim. liquidationFromSeats: the halt record a strict majority of the seats list, verified
    // against the federation's guardian keys and this arbiter's own census; the clocks computed here
    liquidationOf: async (fid) => {
      const answered = new Set();
      const listings = (await Promise.all(seats.map(async (s) => {
        try { const j = await (await fetch(`${s}/liquidations`, { signal: AbortSignal.timeout(15000) })).json(); answered.add(s); const x = (j.liquidations || []).find((y) => y.federation === fid); return x ? { ...x, seat: s } : null; } catch { return null; }
      }))).filter(Boolean);
      if (!listings.length) return null;
      state.liquidationHalts = state.liquidationHalts || {};
      const got = await liquidationFromSeats(fid, listings, { seatCount: seats.length, clocks: liqClocks, verifyHalt: (bytes) => verifyHalt(fid, bytes), verifyHaltProof: (rows) => verifyHaltProof(fid, rows), verifyTheft, reissueStoppedAt: (state.reissueStopped || {})[fid] ?? null,
        frozen: state.liquidationHalts[fid] || null });
      if (!got.ok) { say({ liquidation: fid.slice(0, 16), refused: got.why }); return got; }
      // kanban #4482 part 2; #4496: every chain any pass listed (kept), and only once a strict majority of the seats has answered in some pass
      if (got.haltBy === 'theft') {
        state.theftEscrows = state.theftEscrows || {};
        const t = state.theftEscrows[fid] = state.theftEscrows[fid] || { chains: {}, answered: [] };
        t.answered = [...new Set([...t.answered, ...answered])];
        const avail = escrowsAvailableOf(listings, t.chains, seats.length, t.answered.length, (o) => say({ theft: fid.slice(0, 16), ...o }));
        keep();
        got.escrowsAvailableMsat = t.answered.length >= Math.floor(seats.length / 2) + 1 ? avail : null;
        if (avail !== null) heldEscrowMsat.set(fid, avail);
      }
      if (!state.liquidationHalts[fid]) { state.liquidationHalts[fid] = { height: got.haltHeight, record: got.haltRecord, ...(Number.isInteger(got.haltSession) ? { session: got.haltSession } : {}) /* kanban #4723 */, atMs: Date.now() }; keep(); }
      if (got.spentNonces === null) say({ liquidation: fid.slice(0, 16), spentSet: got.spentSetWhy });
      return got;
    },
    height: async () => Number(await rpc('getblockcount')),
    // ONCE SPENT, WHAT THIS SET HOLDS FOR THE TABLE (kanban #1247): the claimed amount, not the spent output's 0
    escrowMsatOf: async (fid) => {
      const v = state.liquidations && state.liquidations[fid];
      if (v && v.escrowTxid) return escrowCoverageMsat(v, 0n);
      const at = liqEscrows.get(fid); if (!at) return 0n;
      const [txid, vout] = at.split(':');
      const o = await rpc('gettxout', [txid, Number(vout), false]);
      return o ? BigInt(Math.round(Number(o.value) * 1e8)) * 1000n : 0n;
    },
    clocks: liqClocks,
    load: () => { try { return claimsFile ? JSON.parse(readFileSync(claimsFile, 'utf8')) : []; } catch { return []; } },
    // written whole or not at all (kanban #1352): a torn file was read as no claims - with `take`, notes already taken
    save: (rows) => { if (claimsFile) writeJsonAtomic(claimsFile, rows); },
  });
}
// the paid claims' locks, from the state each pass keeps (ARENA_LIQ_PAY_FEDERATION: the safe federation ARENA_LIQ_PAY_DIR is a client of)
const liquidationPayouts = () => Object.entries(state.liquidations || {}).flatMap(([fid, v]) => (v.payouts || []).concat(v.remainderPayouts || [])
  .map((p) => ({ federation: fid, into: String(env.ARENA_LIQ_PAY_FEDERATION || '').toLowerCase(), ...p })))
  .concat(Object.entries(state.carried || {}).flatMap(([fid, m]) => Object.values(m).map((p) => ({ federation: fid, ...p }))));   // kanban #1093
// EVERY REFUSED NOTE KEPT with its reason (kanban #723: the liquidation's event says the claims accepted and refused), at most 500 a federation
const keepRefused = (body, got) => {
  const fid = String(body && body.federation || '').toLowerCase();
  if (!got || !Array.isArray(got.refused) || !got.refused.length || !/^[0-9a-f]{64}$/.test(fid)) return got;
  state.liquidations = state.liquidations || {};
  const v = state.liquidations[fid] = state.liquidations[fid] || {};
  v.refused = [...(v.refused || []), ...got.refused.map((r) => ({ nonce: r.nonce || r.request || null, why: r.why, height: got.height ?? null }))].slice(-500); keep();
  return got;
};
const claimsDoor = claims ? { ...claims, offer: async (b) => keepRefused(b, await claims.offer(b)), offerPending: async (b) => keepRefused(b, await claims.offerPending(b)) } : null;
const doors = await serveArbiter({ set, allow, port: Number(env.ARENA_ARBITER_PORT || 31290), posted: posted(), payouts, claims: claimsDoor, liquidationPayouts, escrowsHeld: () => escrowsHeld,
  theftHeld: () => [...capWhy].map(([federation, why]) => ({ federation, why, escrowMsat: heldEscrowMsat.get(federation) ?? null })) });   // kanban #4492: an escrow held while a theft's cap is unread
say({ up: doors.port, network, seats: seats.length, members: set.members.length, k: set.k });
await pass();
if (process.argv.includes('--once')) { await doors.close(); process.exit(0); }
// ONE PASS AT A TIME (kanban #326 rehearsal 17, measured 2026-10-26 19:12Z on the test host: a pass waits up to 840 s for its peg-in claim,
// the timer started one every 60 s, and 15 `pegin-claim` runs held the same client folder at once - each one failed on the other's lock,
// 2,824 times since 10-24): a pass still running skips the tick
let passing = false;
setInterval(() => {
  if (passing) return;
  passing = true;
  pass().catch((e) => say({ error: e.message })).finally(() => { passing = false; });
}, Number(env.ARENA_ARBITER_EVERY_MS || 60000));
