// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A SEAT'S OWN WORD ON A PROOF (spec 5A.3B, RULED 2026-11-03, kanban #1065). A holder signs a start, and a node leaves a hold or stays, on this and on nothing a filer says. The arbiter's judges are the
// checks; this reads the complete proof, holds it to this seat's own census and chain, and answers three ways. `true` it holds. `false` it does not: the bytes are all there is to read, so a start on
// them really was false. `undefined` this seat cannot say yet, because it has no census there, no core or no beacon: a holder signs nothing and a node stays in its hold and waits.
//
// A replay costs a seat seconds and anyone can hand it bytes, so one proof is judged at a time, a verdict is kept by the hash, and a queue past `waiting` answers undefined.
import { namedClaims } from '../../arena-protocol/src/arena-lock.js';
import { decodeFraudProof, fraudProofHash, readEvidence } from '../../arena-protocol/src/slash.js';
import { decodeAbandonedProof, isAbandonedProof } from '../../arena-protocol/src/abandoned-slash.js';
import { decodeTheftProof, isTheftProof } from '../../arena-protocol/src/theft-slash.js';
import { decodeBoundProof, isBoundProof } from '../../arena-protocol/src/bound-slash.js';
import { decodeHaltAbandonedProof, isHaltAbandonedProof } from '../../arena-protocol/src/halt-abandoned-slash.js';
import { splitSignedRecord } from '../../arena-protocol/src/federation-record.js';
import { decodeEntryContract, decodeRoundContract, entryId as entryIdOf, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { heldGame } from '../../arena-protocol/src/game-registry.js';
import { isHeadToHead } from '../../arena-protocol/src/manifest.js';
import { LEGACY_GAME_FACTS } from '../../arena-protocol/src/legacy-game-facts.js';
import { judgeAuditProof, judgeDoubleProof, judgeNamedClaimProof, judgeProof, judgeReleaseProof, judgeRerunProof, judgeTableProof } from './arbiter.js';
import { NAMED_ROW_OFF_TABLE, NAMED_ROW_PAYEE, NAMED_ROW_FORFEIT } from '../../arena-protocol/src/named-claim-proof.js';
import { decodeSettlementTable } from '../../arena-protocol/src/settlement-ack.js';
import { takesAnyFederation } from '../../arena-protocol/src/constants.js';
import { slashHoldsOnClient } from '../../arena-protocol/src/client-slash.js';
import { isServedFileProof, decodeServedFileProof } from '../../arena-protocol/src/served-file.js';
import { schnorr } from './schnorr.js';

const verifyBip340 = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };

// A series round's id does not hash its contract (kanban #7216): a judge that is given nothing to hold one against says nothing about it
const noSeriesHere = async (contract) => (contract.seriesId ? { ok: undefined, why: 'this seat has no series to hold that contract against' } : { ok: true });

/**
 * `committeeOf(contract, rid)` -> { ok, committee[] of keys } or { ok: false, why }, its signer nodes; `censusOf(contract, rid)` -> { ok, entries } or { ok: false, why }; `coreOf(contract, rid)` the round's core, or
 * null where this seat does not host it; `beaconOf(contract, rid, entry, eid)` -> { ok, hash } or { ok: false, why }; `replayRunOf(rid, eid, core)` this seat's replay in its worker pool; `auditSetOf(contract, rid)` { eligible, total } who could audit the round, or null; `vrf` the secp256k1 ECVRF; `manifestOf(contract)` the round's game's manifest, or null; `clientOf(fid hex)` -> { fees(), txid(build) } this seat's own client of a federation, or null; `panelsOf(contract, rid)` -> { ok, panelA, panelB } of keys or { ok: false, why }; `holdBlocksOf(contract)`; `abandoned(bytes, beforeHeight)` -> { verdict, why } this seat's word on an abandonment's proof (federation-records.js abandonedVerdict); `theft(bytes, beforeHeight)` the same on a theft's proof (theftVerdict, kanban #1093 part 2); `claimRead(input)` the stake-lock tool's arena-claim-read over a named claim's sessions (offline), or null where none runs here (kanban #1044 B1); `lostForfeitOf(contract, rid, eid)` -> { allowed: true | false | null, why } whether a forfeit of that entry is one the protocol allows, by this seat's own record (forfeit.js lostForfeitAllowed, kanban #1044 row (b)); `bodyOf(input, build)` its arena-body, a level-1 proof (a)'s correct body rebuilt offline from the same sessions (stake-lock-port.js readBody), or null where none runs here; `payeesOf(contract, rid)` -> { nodeKeys, donationKeys, reserveKeys } who the round may pay (named-claim-payees.js), or null; `entriesOf(rid)` the round's Entry Contracts this seat holds, or null.
 * `runResultOf(contract, rid, entry id, run id)` -> the result of the round with that run id (arbiter.js resultOfRun), or null: which transcript an audited run was signed over.
 * `forfeitOf({ contract, roundId, entry, entryId, accused, committee, sharedWorld })` -> { verdict, why } on a signer of FORFEIT whom a replay contradicts (forfeit-reason.js
 * forfeitVerdict, kanban #6262), asked anew each time: a justification may come at any time before the slash is released.
 * `contractIs(contract, rid)` -> { ok, why } whether that contract is the round's (round-contract.js check), ok undefined where this seat cannot say.
 * Answers `judge(bytes)` -> { verdict, why }, and `judge.read(bytes)`, the cheap part, with no replay: { ok, kind, bond: { txid, vout }, roundId, contract, floorHeight, nodePubkey } or { ok: false, why }.
 */
export function createProofJudge({ contractIs = noSeriesHere, runResultOf = async () => null, forfeitOf = async () => ({ verdict: undefined, why: 'this seat asks nobody why a seat signed FORFEIT' }), committeeOf, seatingsOf = () => [], censusOf, coreOf, coreFetch = async () => null, manifestFetch = async () => null, recordClientOf = async () => null, beaconOf, replayRunOf, auditSetOf = () => null, vrf = null, manifestOf = () => null, clientOf = async () => null, panelsOf = () => ({ ok: false, why: 'no panels here' }), holdBlocksOf = () => null, abandoned = async () => ({ verdict: undefined, why: 'this seat reads no federation records' }), theft = async () => ({ verdict: undefined, why: 'this seat audits no federation' }), bound = async () => ({ verdict: undefined, why: 'this seat reads no federation records' }), haltAbandoned = async () => ({ verdict: undefined, why: 'this seat reads no federation records' }), servedFile = async () => ({ verdict: undefined, why: 'this seat judges no SERVED_FOREIGN_FILE proofs' }), claimRead = async () => null, bodyOf = async () => null, lostForfeitOf = () => ({ allowed: null, why: 'this seat reads no forfeit record' }), payeesOf = async () => null, entriesOf = () => null, waiting = 32, kept = 256 }) {
  /** Everything that needs no chain: the bytes read as a proof, and the contract in them is the round the proof names. */
  function read(bytes) {
    if (isAbandonedProof(bytes)) {
      try { const p = decodeAbandonedProof(bytes); return { ok: true, kind: 'abandoned', roundId: null, contract: null, federationId: p.federationId, nodePubkey: p.nodePubkey, bond: { txid: p.txid, vout: p.vout }, floorHeight: splitSignedRecord(p.record).record.height }; }
      catch (e) { return { ok: false, why: `those bytes are no proof: ${e.message}` }; }
    }
    // A GUARDIAN A PROVEN HALT LEFT ABANDONED (kanban #3901, RULED Q2): an abandonment as the liquidation escrow reads it - no round, the federation, the bond output, the record's height the floor
    if (isHaltAbandonedProof(bytes)) {
      try { const p = decodeHaltAbandonedProof(bytes); return { ok: true, kind: 'abandoned', halt: true, roundId: null, contract: null, federationId: p.federationId, nodePubkey: p.nodePubkey, bond: { txid: p.txid, vout: p.vout }, floorHeight: splitSignedRecord(p.record).record.height }; }
      catch (e) { return { ok: false, why: `those bytes are no proof: ${e.message}` }; }
    }
    // A COPY ABOVE THE HALT'S BOUND (kanban #1269): no round either; the guardian's bond output, the record's height the floor
    if (isBoundProof(bytes)) {
      try { const p = decodeBoundProof(bytes); return { ok: true, kind: 'bound', roundId: null, contract: null, nodePubkey: p.nodePubkey, bond: { txid: p.txid, vout: p.vout }, floorHeight: splitSignedRecord(p.record).record.height }; }
      catch (e) { return { ok: false, why: `those bytes are no proof: ${e.message}` }; }
    }
    // A THEFT (kanban #1093 part 2): no round either; the guardian's bond output, and the record's height is the floor a start's slash height stands on
    if (isTheftProof(bytes)) {
      try { const p = decodeTheftProof(bytes); return { ok: true, kind: 'theft', roundId: null, contract: null, nodePubkey: p.nodePubkey, bond: { txid: p.txid, vout: p.vout }, floorHeight: splitSignedRecord(p.record).record.height, federationId: p.federationId, mark: p.mark }; }
      catch (e) { return { ok: false, why: `those bytes are no proof: ${e.message}` }; }
    }
    // SERVED_FOREIGN_FILE (kanban #4894, ruling 14786): no round; the accused's bond output; no floor height of its own
    if (isServedFileProof(bytes)) {
      try { const p = decodeServedFileProof(bytes); return { ok: true, kind: 'served-file', roundId: null, contract: null, nodePubkey: p.nodePubkey, bond: { txid: p.bondTxid, vout: p.bondVout }, floorHeight: 0, timeMs: p.timeMs }; }
      catch (e) { return { ok: false, why: `those bytes are no proof: ${e.message}` }; }
    }
    let complete, got, contract;
    try { complete = decodeFraudProof(bytes); got = readEvidence(complete.evidence); } catch (e) { return { ok: false, why: `those bytes are no proof: ${e.message}` }; }
    try { contract = decodeRoundContract(complete.contract); } catch (e) { return { ok: false, why: `the proof holds no contract: ${e.message}` }; }
    if (toHex(roundIdOf(contract)) !== toHex(got.proof.roundId)) return { ok: false, why: 'the contract in that proof is not the round it names' };
    return { ok: true, kind: got.kind, complete, got, contract, roundId: got.proof.roundId, nodePubkey: got.proof.nodePubkey, bond: { txid: got.proof.bondTxid, vout: got.proof.bondVout }, floorHeight: contract.censusHeight };
  }

  /** A replay's or an AUDIT's: the entry in the proof, and the core and the beacon it runs under. */
  // A HOLDER JUDGES WHETHER OR NOT IT HOSTS THE GAME (§5A.3B RULED 2026-11-07, kanban #1303/#1326): the core by the proof's sim_wasm_hash, fetched
  // from a seat that hosts it and checked (`coreFetch`), and a read-only federation client from the public FederationRecord (`recordClientOf`);
  // "does not host the game" is no reason to sign nothing
  async function replayInputs(r) {
    let entry;
    try { entry = decodeEntryContract(r.complete.entry); } catch (e) { return { verdict: false, why: `the proof holds no entry: ${e.message}` }; }
    const eid = entryIdOf(entry);
    let core = coreOf(r.contract, r.roundId);
    if (!core) { try { core = await coreFetch(r.contract, r.roundId); } catch { core = null; } }
    if (!core) return { verdict: undefined, why: 'this seat could not fetch that round\'s core by its sim_wasm_hash from any seat that hosts it' };
    const beacon = beaconOf(r.contract, r.roundId, entry, eid);
    if (!beacon.ok) return { verdict: undefined, why: `no beacon to replay under: ${beacon.why}` };
    return { entry, eid, core, roundRandomness: beacon.hash, replayRun: replayRunOf(r.roundId, eid, core) };
  }

  const manifestFor = async (contract) => { const m = manifestOf(contract); if (m) return m; try { return (await manifestFetch(contract)) || null; } catch { return null; } };
  const clientFor = async (fid) => { const c = await clientOf(fid); if (c) return c; try { return (await recordClientOf(fid)) || null; } catch { return null; } };
  /** Null where the proof's contract is the round's, else what the judge says at once. A proof that names no round (inside a release) is none of these kinds. */
  async function ofItsRound(r) {
    if (!r.contract) return { verdict: undefined, why: 'a proof that names no round is not judged here' };
    const its = await contractIs(r.contract, r.roundId);
    if (its.ok === undefined) return { verdict: undefined, why: its.why };
    return its.ok ? null : { verdict: false, why: `the contract in that proof is not the round's: ${its.why}` };
  }
  // whether this seat knows how that game seats its rounds: a held manifest, or the frozen table (known-game.js factsOf)
  const factsKnown = (gameId) => !!(heldGame(gameId) || LEGACY_GAME_FACTS[toHex(gameId)]);
  // Whether a round's committee and panels can be drawn here: a table's later round needs its game's manifest, fetched first where this seat has none.
  // The registry is asked, not the answer: a fetched manifest the round does not fit is held too
  const waits = (contract) => !!contract.seriesId && contract.roundIndex > 0 && !factsKnown(contract.gameId);
  const ready = async (contract) => {
    if (waits(contract)) await manifestFor(contract);
    return !waits(contract);
  };
  const UNFETCHED = 'this seat could not fetch that round\'s game manifest from any seat that hosts it, and its committee is drawn by it';
  // WHETHER THAT ROUND'S GAME IS HEAD-TO-HEAD (kanban #7760): its manifest's result type, hosted or held; null where this seat holds none (the frozen table of
  // the games of before 2.0 does not say it). `ready` is not enough: a first round, and a round of no series, is drawn with no manifest
  const headToHead = (contract) => { const m = manifestOf(contract) || heldGame(contract.gameId)?.manifest; return m ? isHeadToHead(m) : null; };
  async function fresh(bytes, depth = 0, started = false) {
    const r = read(bytes);
    if (!r.ok) return { verdict: false, why: r.why };
    // THE CONTRACT IS THE ROUND'S, WHOLE, BEFORE ANY KIND IS JUDGED ON IT (kanban #7216): `read` held it to the round's id, and a series round's id
    // is H(series_id || index). Every kind below reads it - the score floor, the clocks, the slots, the core's config - or draws its committee on it
    const its = await ofItsRound(r);
    if (its) return its;
    // A TABLE'S LATER ROUNDS DRAW ON ITS FIRST (kanban #7746, known-game.js tableAnchorOf), and only the manifest says that a game seats tables: a seat
    // that does not host the game holds it before anything is drawn
    if (!(await ready(r.contract))) return { verdict: undefined, why: UNFETCHED };
    const seats = committeeOf(r.contract, r.roundId);
    if (!seats.ok) return { verdict: undefined, why: `that round's committee cannot be read yet: ${seats.why}` };
    const census = censusOf(r.contract, r.roundId);
    if (!census.ok) return { verdict: undefined, why: `that round's census cannot be read yet: ${census.why}` };
    const e = census.entries.find((x) => toHex(x.pubkey) === toHex(r.nodePubkey) && toHex(x.txid) === toHex(r.bond.txid) && x.vout === r.bond.vout) || null;
    // the advert with its bond as the census holds it: a bond transaction's own advert names its txid as zeros ("this transaction"), kanban #972
    const on = { committee: seats.committee, advert: e ? { ...e.advert, nodePubkey: e.pubkey, bondTxid: e.txid, bondVout: e.vout } : null, bondOutpoint: e ? { txid: e.txid, vout: e.vout } : null };
    const { evidence, bundle } = r.complete;
    let held, forfeit = null;
    const onForfeit = (x, inputs) => { if (x.slashed && x.accusedOutcome === 'FORFEIT') forfeit = { contract: r.contract, roundId: r.roundId, entry: inputs.entry, entryId: inputs.eid, accused: r.nodePubkey, committee: seats.committee,
      sharedWorld: (inputs.core.world && inputs.core.world.sharedWorld) || [] }; };
    if (r.kind === 'double') held = judgeDoubleProof({ evidence, roundIdBytes: r.roundId, ...on });
    else if (r.kind === 'result' || r.kind === 'rerun') {
      const inputs = await replayInputs(r);
      if (inputs.verdict !== undefined || !inputs.entry) return inputs;
      const given = { evidence, bundle, entry: inputs.entry, entryId: inputs.eid, contract: r.contract, core: inputs.core, roundRandomness: inputs.roundRandomness, replayRun: inputs.replayRun, ...on };
      held = await (r.kind === 'rerun' ? judgeRerunProof(given) : judgeProof(given));
      if (held.slashed === undefined) return { verdict: undefined, why: held.why };
      onForfeit(held, inputs);
    } else if (r.kind === 'audit') {
      const inputs = await replayInputs(r);
      if (inputs.verdict !== undefined || !inputs.entry) return inputs;
      if (toHex(inputs.eid) !== toHex(r.got.proof.entryId)) return { verdict: false, why: 'the entry in that proof is not the one it names' };
      // THE DRAW BELOW COMES AFTER A WAIT (kanban #7759): the manifest `ready` held may have been let go while the core was fetched
      if (waits(r.contract)) return { verdict: undefined, why: UNFETCHED };
      const set = auditSetOf(r.contract, r.roundId);
      if (!set) return { verdict: undefined, why: 'this seat cannot read who could audit that round yet' };
      held = await judgeAuditProof({ evidence, bundle, entry: inputs.entry, contract: r.contract, core: inputs.core, roundRandomness: inputs.roundRandomness, replayRun: inputs.replayRun, eligible: set.eligible, total: set.total, vrf,
        resultOf: (id) => runResultOf(r.contract, r.roundId, inputs.eid, id), ...on });
      if (held.slashed === undefined) return { verdict: undefined, why: held.why };
      onForfeit(held, inputs);
    } else if (r.kind === 'table') {
      // ITS OWN CLIENT, ITS OWN FEE RULE AND ITS OWN HASH: no seat's word enters, and a seat with no client of a federation the table names cannot say
      const manifest = await manifestFor(r.contract);
      if (!manifest) return { verdict: undefined, why: 'this seat could not fetch that round\'s game manifest from any seat that hosts it' };
      let table; try { table = decodeSettlementTable(r.got.table); } catch (e) { return { verdict: false, why: `not a proof of a false table: ${e.message}` }; }
      const any = takesAnyFederation(r.contract);
      const named = any ? [...r.got.entries, ...r.got.finals.map((f) => f.entry)].map((x) => toHex(x.federationId || new Uint8Array(32))) : [toHex(r.contract.federationId)];
      const home = any ? toHex(table.federationId) : toHex(r.contract.federationId), fees = new Map();
      for (const fid of new Set([...named, home])) {
        const client = await clientFor(fid);
        if (!client) return { verdict: undefined, why: `this seat holds no client of federation ${fid.slice(0, 16)} and could not read one from its record` };
        fees.set(fid, await client.fees());
      }
      const hashing = await clientFor(home);
      held = await judgeTableProof({ evidence, roundIdBytes: r.roundId, contract: r.contract, manifest, feesOf: (fid) => fees.get(fid) || null, txidOf: (_t, build) => (namedClaims(r.contract) ? hashing.bodyId(build) : hashing.txid(build)), seatings: () => (started ? [seats.committee] : seatingsOf(r.contract, r.roundId)), ...on });
      if (held.slashed === undefined) return { verdict: undefined, why: held.why };
    } else if (r.kind === 'named') {
      // A NAMED CLAIM (§5A.3 rows (a), (b), kanban #1044 B1): the sessions replayed offline by this seat's own tool; row (a)'s correct body rebuilt by the same tool, offline and without signers
      const manifest = await manifestFor(r.contract);
      // ROW (a) AT LEVEL 1 (measured 2026-11-05, round a8e68cb6): a proof exists only once its claim spent the round's locks, so its correct body is not
      // rebuilt through the guardians ("the guardians hold no Arena lock") but offline by `bodyOf`, from the lock contracts the proof's own sessions funded
      if (r.got.row === NAMED_ROW_OFF_TABLE && !manifest) return { verdict: undefined, why: 'this seat could not fetch that round\'s game manifest from any seat that hosts it' };
      let table = null;
      if (r.got.row === NAMED_ROW_OFF_TABLE) { try { table = decodeSettlementTable(r.got.table); } catch (e) { return { verdict: false, why: `not a proof of a named claim: ${e.message}` }; } }
      const fees = new Map();
      if (table) {
        const any = takesAnyFederation(r.contract);
        const named = any ? [...r.got.entries, ...r.got.finals.map((f) => f.entry)].map((x) => toHex(x.federationId || new Uint8Array(32))) : [toHex(r.contract.federationId)];
        const home = table.federationId.some((x) => x) ? toHex(table.federationId) : toHex(r.contract.federationId);
        for (const fid of new Set([...named, home])) {
          const client = await clientOf(fid);
          if (!client) return { verdict: undefined, why: `this seat holds no client of federation ${fid.slice(0, 16)}` };
          fees.set(fid, await client.fees());
        }
      }
      // LEVEL 2 (rulings #1138 2, #1140): who the round may pay, from this seat's own bytes, and the entries it holds of the round
      // (row (a) at level 1 too, kanban #6225: what the FINALs do not decide of that transaction is read against the same payees)
      const readsPayees = r.got.row === NAMED_ROW_PAYEE || r.got.row === NAMED_ROW_OFF_TABLE;
      // THE PAYEES ARE DRAWN AFTER A WAIT TOO (kanban #7759): with the manifest let go meanwhile another committee is drawn, and an honest payout reads as one the round may not pay
      if (readsPayees && waits(r.contract)) return { verdict: undefined, why: UNFETCHED };
      const level2 = readsPayees ? { payees: await payeesOf(r.contract, r.roundId), ownEntries: entriesOf(r.roundId) } : {};
      // ROW (b): this seat's own reading of whether that forfeit is one the protocol allows (forfeit.js lostForfeitAllowed) - an allowed one is false, never a slash
      if (r.got.row === NAMED_ROW_FORFEIT) { try { level2.forfeitAllowed = lostForfeitOf(r.contract, r.roundId, entryIdOf(r.got.entry)); } catch (e) { return { verdict: false, why: `the entry does not encode: ${e.message}` }; } }
      const named = await judgeNamedClaimProof({ evidence, roundIdBytes: r.roundId, contract: r.contract, manifest, claimRead, feesOf: (fid) => fees.get(fid) || null, ...level2,
        bodyOf, ...on });
      if (named.slashed === undefined) return { verdict: undefined, why: named.why };
      held = named;
    } else if (r.kind === 'release') {
      // THE BYTES IT COMMITTED TO ARE JUDGED AS ANY PROOF, on this seat's own word, and a release on bytes this seat cannot say about slashes nobody yet
      const panels = panelsOf(r.contract, r.roundId);
      if (!panels.ok) return { verdict: undefined, why: `that round's panels cannot be read yet: ${panels.why}` };
      let proofChecks;
      if (r.got.fraudProof.length && !r.got.table.length) {
        if (depth > 0) return { verdict: undefined, why: 'a release on a proof against a release is not read further' };
        let nested = await fresh(r.got.fraudProof, depth + 1);
        // A JUSTIFICATION MAY COME AFTER THE RELEASE WAS SIGNED (kanban #6262): that a FORFEIT is cleared now does not say its signers knew it, so they are not judged on it
        if (nested.forfeit) { const now = await settled(nested); nested = now.verdict === true ? now : { verdict: undefined, why: `a FORFEIT's proof, and what is known of it now need not have been known then: ${now.why}` }; }
        if (nested.verdict === undefined) return { verdict: undefined, why: `the proof that release committed to cannot be judged yet: ${nested.why}` };
        proofChecks = nested.verdict;
      }
      held = judgeReleaseProof({ evidence, panels, holdBlocks: holdBlocksOf(r.contract), proofChecks, advert: on.advert, bondOutpoint: on.bondOutpoint });
    } else if (r.kind === 'client') {
      // A FALSE CLIENT (§25B.7, protocol 41, kanban #3983): the node's serving signature against the round's own game manifest - no replay, no seat's word
      const manifest = await manifestFor(r.contract);
      if (!manifest) return { verdict: undefined, why: 'this seat could not fetch that round\'s game manifest from any seat that hosts it' };
      held = slashHoldsOnClient({ proof: r.got.proof, contract: r.contract, clients: manifest.clients || [], advert: on.advert, verify: verifyBip340 });
    } else return { verdict: undefined, why: 'this seat cannot judge that kind of proof yet' };
    // AND WHAT IT HELD: the offence, the player and the runs, which a release's table reads its losses from (slash-release-run.js)
    return { verdict: !!held.slashed, why: held.why, ...(held.slashed ? { held } : {}), ...(forfeit ? { forfeit } : {}) };
  }

  /** A replay's word on a signer of FORFEIT, held to the rules' own reasons for one (kanban #6262); every other verdict as it is. Outside the queue: it asks seats. */
  const forfeits = new Map();              // `${round}:${entry}` -> what such a verdict was asked on, the last 256: whose justification this seat takes in
  async function settled(got) {
    if (!got.forfeit) return got;
    const f = got.forfeit, key = `${toHex(f.roundId)}:${toHex(f.entryId)}`;
    forfeits.delete(key); forfeits.set(key, f); if (forfeits.size > 256) forfeits.delete(forfeits.keys().next().value);
    let v; try { v = await forfeitOf(f); } catch (e) { v = { verdict: undefined, why: e.message }; }
    return v.verdict === true ? { verdict: true, why: `${got.why}; ${v.why}`, held: got.held } : { verdict: v.verdict, why: v.why };
  }

  const verdicts = new Map();
  // ONE PROOF IS ONE PLACE IN THE QUEUE (kanban #1187): every holder's commit reaches this judge, and the same bytes asked again while their replay runs wait on that replay
  // instead of taking another place, so a filer repeating one request cannot fill the queue and leave an honest start's proof answered undefined
  const judging = new Map();
  let tail = Promise.resolve(), queued = 0;
  async function judge(bytes, { startHeight = null } = {}) {
    const started = startHeight !== null;
    // AN ABANDONMENT IS READ OFF THE CHAIN AS IT STANDS: no replay, and its answer moves with the output, so it is kept nowhere
    if (isAbandonedProof(bytes)) return abandoned(bytes, startHeight === null ? null : startHeight - 1);
    // A THEFT LIKEWISE: this seat's own alarm book and its own chain, kept nowhere
    if (isTheftProof(bytes)) return theft(bytes, startHeight === null ? null : startHeight - 1);
    // A COPY ABOVE THE HALT'S BOUND (kanban #1269) likewise: the copy, the halt observations and this seat's census and chain
    if (isBoundProof(bytes)) return bound(bytes, startHeight === null ? null : startHeight - 1);
    // A HALT'S ABANDONMENT (kanban #3901) likewise: the halt observations, the record and this seat's census and chain
    if (isHaltAbandonedProof(bytes)) return haltAbandoned(bytes, startHeight === null ? null : startHeight - 1);
    // SERVED_FOREIGN_FILE (kanban #4894): the tuple, the release lists and this seat's census and version in force, kept nowhere (the window moves)
    if (isServedFileProof(bytes)) return servedFile(bytes);
    const id = `${toHex(fraudProofHash(bytes))}${started ? ':started' : ''}`, had = verdicts.get(id);
    // the replay is kept, the FORFEIT's reasons are asked again; a justification, once seen, is kept too
    const settle = async (got) => { if (!got.forfeit) return got; const v = await settled(got); if (v.verdict === false) verdicts.set(id, v); return v; };
    if (had) return settle(had);
    if (judging.has(id)) return judging.get(id);
    const keep = (got) => { if (got.verdict !== undefined) { verdicts.set(id, got); if (verdicts.size > kept) verdicts.delete(verdicts.keys().next().value); } return got; };
    const enter = () => {
      if (queued >= waiting) return { verdict: undefined, why: 'this seat has too many proofs to judge just now' };
      queued += 1;
      const turn = tail.then(() => verdicts.get(id) || fresh(bytes, 0, started));
      tail = turn.catch(() => null);
      return turn.then(keep, (e) => ({ verdict: undefined, why: e.message })).finally(() => { queued -= 1; });
    };
    // THE SEATS ARE ASKED ABOUT A SERIES BEFORE THE QUEUE (kanban #7216): one proof is judged at a time, and one that names a series nobody knows held the
    // others for the whole ask. What the ask found is kept, so the check in `fresh` costs nothing
    const r = read(bytes), asks = r.ok && r.contract && r.contract.seriesId;
    // AND FOR THE GAME'S MANIFEST (kanban #7759): asked before the queue too; `fresh` looks again right before the draw
    const inTurn = () => (waits(r.contract) ? ready(r.contract).then((ok) => (ok ? enter() : { verdict: undefined, why: UNFETCHED })) : enter());
    const answer = asks ? ofItsRound(r).then((its) => (its ? keep(its) : inTurn())).catch((e) => ({ verdict: undefined, why: e.message })) : enter();
    if (typeof answer.then !== 'function') return answer;
    const done = answer.then(settle).finally(() => judging.delete(id));
    judging.set(id, done);
    return done;
  }
  judge.queued = () => queued;
  judge.forfeitAsked = (roundHex, entryHex) => forfeits.get(`${roundHex}:${entryHex}`) || null;
  judge.read = read;
  judge.ready = ready;   // what a desk awaits before it draws a round's panels or seats itself (slash-release-run.js)
  judge.waits = waits;   // whether `ready` would still have to fetch for that round
  judge.ofItsRound = ofItsRound;   // asked by a desk before it lets a stranger's request cause that fetch (slash-start-run.js)
  judge.headToHead = headToHead;
  judge.askHeadToHead = async (contract) => { await manifestFor(contract); return headToHead(contract); };
  return judge;
}

/** `roundRules` of a round's proofs of entry (slash-held-run.js): the keys drawn for it, `judge`'s word on whether its game is head-to-head, and `ask` to fetch what it lacks for that. */
export const roundRulesOf = (judge, committeeOf) => (contract, rid) => ({ committee: committeeOf(contract, rid), headToHead: judge.headToHead(contract), ask: () => judge.askHeadToHead(contract) });
