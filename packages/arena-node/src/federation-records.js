// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE FEDERATION RECORDS A SEAT SIGNS, GATHERS AND MIRRORS (spec §23A.4).
//
// The body is built from what every seat of a series reads the same: the census of the newest round it holds (the
// census nodes whose bond advertisements name the federation in guardian_of[]), at that round's census height - so seats
// on one series build byte-identical bodies and their signatures add up. A guardian is GONE when its own node says it is
// leaving (the owner's leave, owner-leave.js), signed with the node key beside its record signature. ABANDONED needs 2f + 1
// absence attestations for abandon_blocks (absences.js), or a bond the census read as spent; the record says nothing it cannot back.
//
// A seat that is a guardian signs the body (GET /federation-record); every seat gathers the guardians' signatures from
// their endpoints and, at the threshold, keeps the signed record and mirrors it at GET /federations. A record whose status
// is DRAINING, CRITICAL or CLOSED makes the federation draining at this seat (no new round names it).
//
// A GUARDIAN WHO SPENT HIS BOND WHILE SEATED is ABANDONED from that spend (spentGuardians, §23A.5, kanban #1054), read off the census, so no one has to attest it.
// WHAT AN ABANDONED ROW LEFT is listed for the arbitration set (abandonedSlashes, §23A.5, kanban #1059, #1062): the record is the filing, and an output left is slashed on an AbandonedProof, kept
// here by its hash for anyone to fetch and check, the slash long landed or not.
import { schnorr } from './schnorr.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { nodeBonds } from '../../arena-protocol/src/census.js';
import { abandonmentProof, bondSpentProof } from '../../arena-protocol/src/absence.js';
import { guardianSlashStands, scheduledDeparture } from '../../arena-protocol/src/federation-slash.js';
import { judgeAbandoned } from './arbiter.js';
import { guardianNodesOf, guardianCensus, pinnedThreshold, namesGuardian, configKeysOf, otherThanPinned } from '../../arena-protocol/src/known-federations.js';
import { abandonedRows, outputsLeft, encodeAbandonedProof, decodeAbandonedProof, abandonedProofId, startsByCensusKey } from '../../arena-protocol/src/abandoned-slash.js';
import { abandonedSlashPoint, networkOf, SUPPORTED_PROTOCOL_VERSIONS } from '../../arena-protocol/src/constants.js';
import { versionInForce } from '../../arena-protocol/src/version-in-force.js';   // kanban #5109
import { decodeBoundProof, encodeBoundProof, boundProofId, boundSlashStands } from '../../arena-protocol/src/bound-slash.js';
import { haltProof, haltObservationId, guardianHaltObservationId } from '../../arena-protocol/src/halt-proof.js';
import { decodeHaltAbandonedProof, encodeHaltAbandonedProof, haltAbandonedProofId, haltAbandonedSlashStands, haltSlashDue, recordOfAccused } from '../../arena-protocol/src/halt-abandoned-slash.js';
import { spentSetStands } from '../../arena-protocol/src/spent-set.js';
import { encodeTheftProof, decodeTheftProof, theftProofId, theftOutputs, theftSlashStands, theftTakes, sessionsShowMark, spendStands, theftVerifyInput } from '../../arena-protocol/src/theft-slash.js';
import { absenceHex, readAbsenceHex, departureHex, readDepartureHex, dueDeparture, emergencyHex, readEmergencyHex } from './absences.js';
import { emergencyEntryOf, emergencyDepartureStands, emergencyDepartureEffect, emergencyDepartureId } from '../../arena-protocol/src/emergency.js';
import { decodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { withConfigEndpoints } from './federation-endpoints.js';
import { ownKeysRefusal, THEFT_KEYS_PROVEN } from './broadcast-keys.js';   // kanban #8028
import { recordInviteSource, createInviteBuffer } from '../../arena-protocol/src/trusted-guardian-keys.js';
import { readInvite } from './invite.js';
import { answersUpTo } from './peer-read.js';   // kanban #2650
// kanban #3090/#3093
import { peerEndpointRefusal } from './address-book.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { buildFederationRecord, encodeFederationRecord, federationRecordId, joinSignedRecord, verifyFederationRecord, verifyFederationRecords,
  FEDERATION_STATUS, GONE, decodeFederationRecord, splitSignedRecord, guardianKeySet, highestVerified, recordStatusName, thresholdOf, loadReserveOf, statusFor, paysDrainShares, playerReserveOf, GATEWAY_FEE_MAX_REFERENCE, RESTRICTION_RANK, selfConsistentRestrictive,
  listsSignedGuardiansAt } from '../../arena-protocol/src/federation-record.js';
import { recordBand, bandOfRecord } from '../../arena-protocol/src/capacity.js';
import { roundsAfter } from './rounds-paged.js';

/**
 * The census nodes guarding `federationId`, as the record lists them. `keys` (optional, kanban #2603): the federation config's guardian
 * keys (`broadcast_public_keys`) - then only a node whose advert names one of them counts, one node per key and one key per node, in
 * census order (as federationIsBonded counts them): a bonded stranger whose advert claims the federation under a made-up key never
 * enters the body this seat builds, so it cannot lift the record's nominal past what the real guardians can sign.
 */
// A GUARDIAN'S NODE IS DIALED ONLY AT AN ENDPOINT THE SEAT'S ADDRESS BOOK TAKES (kanban #3090/#3093, a gap in #2856/#3082): `dialOf`
// (entry -> URL | null), when given, resolves `advertEndpoint` - a refused endpoint (a loopback/private host, a path, a query that swallows
// the door) becomes '' and is not dialed by gather, mirror or closedAtGuardians. Without it the advert is taken as it is (the body rows
// do not use advertEndpoint).
// ONLY THE GUARDIAN'S OWN SIGNED ENTRY (kanban #3801; on 2.0 protocol 42, #5109): `signedOnly` (listsSignedGuardiansAt the version in force
// at the body's census) leaves out every entry whose body its node did not sign (census.js `nodeSigned` false - a stranger's own bond to the guardian's
// key under another operator id), so neither its claim nor its bondTxid/vout, operatorId or guardianEndpoint reaches the body. Off, the
// rows are today's, byte for byte.
export function guardiansOf(census, federationId, keys = null, dialOf = null, signedOnly = false) {
  const fid = toHex(federationId);
  const wanted = keys ? guardianKeySet(keys) : null;
  const keysTaken = new Set();
  const out = [];
  const claims = (e) => ((e.advert && e.advert.guardianOf) || []).filter((x) => toHex(x.federationId) === fid && (!wanted || wanted.has(toHex(x.guardianKey))));
  // ONE ROW PER NODE, ITS BOND THE SUM OF ITS OUTPUTS (kanban #544): an added second output names the same guardian, not a second one;
  // the row's bond outpoint is the node's lowest
  for (const n of nodeBonds((census.entries || []).filter((e) => claims(e).length && !(signedOnly && e.nodeSigned === false)))) {
    const e = n.entry, g = wanted ? claims(e).find((x) => !keysTaken.has(toHex(x.guardianKey))) : e.advert.guardianOf.find((x) => toHex(x.federationId) === fid);
    if (!g) continue;
    if (wanted) keysTaken.add(toHex(g.guardianKey));
    out.push({ peerKey: g.guardianKey, nodePubkey: e.pubkey, operatorId: (e.advert && e.advert.operatorId) || '', bondTxid: e.txid, bondVout: e.vout,
      endpoint: (e.advert && e.advert.guardianEndpoint) || '', bondSats: typeof e.bondSats === 'bigint' ? n.bondSats : String(n.bondSats),
      outputs: n.outputs.map((o) => ({ bondSats: BigInt(o.bondSats), maturity: o.maturity })),   // each output's maturity: the lock (kanban #1093 part 7)
      advertEndpoint: dialAt(e, dialOf) });
  }
  return out;
}

function dialAt(e, dialOf) {
  const raw = (e.advert && e.advert.endpoint) || '';
  if (!dialOf || !raw) return raw;
  let at; try { at = dialOf(e); } catch { at = null; }
  return at ? String(at) : '';
}

/** A record's seated guardians (§23A.1: listed, not gone), by node key. */
export function seatedOf(record) {
  const gone = new Set((record.gone || []).map((g) => toHex(g.peerKey)));
  return (record.guardians || []).filter((g) => !gone.has(toHex(g.peerKey))).map((g) => g.nodePubkey);
}

/** The federations a census knows: every federation some census node guards. */
/** A seat with no round: the chain census this many blocks below the tip, at a multiple of CHAIN_BASIS_STEP. */
export const CHAIN_BASIS_LAG = 6;
export const CHAIN_BASIS_STEP = 6;

/** How many census seats one mirror pass asks for a record none of its guardians' nodes holds. */
export const MIRROR_PEERS = 8;
// THE RECORDS OF ONE FEDERATION ONE PEER'S ANSWER BRINGS (kanban #2620, feedback #049): a seat serves a few (its kept, the one beside, the held one)
export const MIRROR_ROWS_PER_ANSWER = 8;

/** A mirror pass reads the chain's census (censusAt) at most this many heights per peer answer, and this many in all (kanban #1818).
 * "In all" is the whole gather pass, every federation of it (kanban #2339): one bonded seat listing K made-up federation ids in its
 * advert's guardianOf made each of the K mirrors read MIRROR_CENSUS_PER_ANSWER heights - 2K a pass. And one guardian's node causes at
 * most MIRROR_CENSUS_PER_ANSWER new heights in the whole pass, across every federation it is asked for, so it cannot spend the pass's. */
export const MIRROR_CENSUS_PER_ANSWER = 2;
export const MIRROR_CENSUS_PER_PASS = 8;
/** A PASS IS NOT FREE TO START (kanban #2370, #2373, a45 refute 8 s3 of #1818/#2270/#2339): the census budget above is a pass's, and
 * GET /federations?fresh=1 started a pass for any caller - 51 asks from a stranger were 102 chain census derivations at 102 heights. A
 * pass asked for while one runs joins it (one budget for both), and an ask with minAgeMs (the public door) is answered by the last
 * pass while that one finished less than minAgeMs ago. */
export const GATHER_FRESH_MS = 30000;

/** GET /federation-record's named height (kanban #2270, the #1818 cost through the other door): a chain census read for a height a
 * gatherer names happens only for a federation this seat names an invite for, at a height no further below the tip than this, and at
 * most NAMED_CENSUS_BURST reads at once, refilled at NAMED_CENSUS_PER_MIN a minute. */
export const NAMED_CENSUS_BELOW_TIP = 288;
export const NAMED_CENSUS_BURST = 8;
export const NAMED_CENSUS_PER_MIN = 4;
/** THE SHARED CHAIN BASIS HEIGHTS NEED NO TOKEN (kanban #2348): a multiple of CHAIN_BASIS_STEP not above the tip and above
 * tip - CHAIN_BASIS_LAG - 2 * CHAIN_BASIS_STEP - the height a seat with no round names (chainAhead), its own or a gatherer's a block or a
 * step apart - is read once without the bucket, so a stranger who empties the bucket does not make the guardian refuse its gatherer
 * (the kanban #549 case). There are at most this many such heights at a tip; the bucket holds NAMED_CENSUS_BURST less these, so a burst
 * is still at most NAMED_CENSUS_BURST reads. */
export const NAMED_CENSUS_FREE_HEIGHTS = Math.ceil((CHAIN_BASIS_LAG + 2 * CHAIN_BASIS_STEP) / CHAIN_BASIS_STEP);
const NAMED_CENSUS_BUCKET = Math.max(1, NAMED_CENSUS_BURST - NAMED_CENSUS_FREE_HEIGHTS);

export function federationsOf(census) {
  const ids = new Map();
  for (const e of census.entries || []) for (const g of (e.advert && e.advert.guardianOf) || []) ids.set(toHex(g.federationId), g.federationId);
  return [...ids.values()];
}

/** The leave statement a node signs beside its record signature: (record id || 0x01 leaving | 0x00 staying). */
const leaveMessage = (id, leaving) => Uint8Array.from([...id, leaving ? 1 : 0]);

/**
 * A LEAVE STATEMENT HANDED ALONG (kanban #1157): the gatherer passes each leaving guardian's own signed word to every guardian seat it asks
 * to sign the body with that guardian gone, as `left=<peer key 33 hex><signature 64 hex>,...`. A guardian named gone with no statement,
 * notice, emergency request or attestation set is not signed gone.
 */
export const leftHex = (peerKey, leaveSig) => `${toHex(peerKey)}${String(leaveSig).toLowerCase()}`;
export function readLeftHex(s) {
  const x = String(s || '').toLowerCase();
  if (!/^[0-9a-f]{194}$/.test(x)) throw new Error('a leave statement is a peer key (33 bytes) and a signature (64 bytes), in hex');
  return { peerKey: x.slice(0, 66), signature: x.slice(66) };
}
/** Whether `sig` is `nodePubkey`'s signed word that it leaves, over the body whose id is `id`. */
export function leaveStands(sig, id, nodePubkey) {
  try { return schnorr.verify(fromHex(String(sig)), leaveMessage(id, true), nodePubkey) === true; } catch { return false; }
}

/**
 * THE STATUS ORDER AT ONE HEIGHT (kanban #1157): OPEN < DRAINING < CRITICAL < HALTED, worse to the right. CLOSED stands apart: it is final.
 * recordStep is the one transition of the record a seat keeps for a federation: `had` the kept { height, status } or null, `next` the
 * verified { height, status }, `from` 'gather' (this seat's own threshold of signatures), 'mirror' (a record another node serves) or 'restore'.
 *   older than kept                      -> refused
 *   same height, kept CLOSED, next not   -> refused (CLOSED is final, kanban #577)
 *   same height, from a mirror, worse    -> refused: a node serving a worse body at the height this seat holds moves nothing; the next
 *                                           height's record does, when a threshold signs it
 *   same height, from a mirror, better   -> refused too (kanban #1664, state audit #1489 federation-5): records of one height are signed
 *                                           hours apart (the census height is a day's), so a node that has not gathered since still serves
 *                                           the OLDER, better body - a seat whose own gather failed took it back over the CRITICAL/HALTED one
 *                                           its guardians signed later, cleared `draining` and the halt height. A mirror moves the status only
 *                                           at a newer height (or to CLOSED); this seat's own gather still may at the same height
 *   else                                 -> taken
 * Answers { take, why }.
 */
export const STATUS_RANK = Object.freeze({ OPEN: 0, DRAINING: 1, CRITICAL: 2, HALTED: 3 });
export function recordStep(had, next, from = 'gather') {
  if (!had) return { take: true, why: 'none kept' };
  if (had.height > next.height) return { take: false, why: `a record at ${next.height} is older than the one kept at ${had.height}` };
  if (had.height < next.height) return { take: true, why: 'newer' };
  if (had.status === 'CLOSED' && next.status !== 'CLOSED') return { take: false, why: 'the record kept at that height is CLOSED, and CLOSED is final' };
  if (from === 'mirror' && next.status !== 'CLOSED' && next.status !== had.status)
    return { take: false, why: `a mirrored ${next.status} record does not replace the ${had.status} one kept at the same height ${next.height}` };
  return { take: true, why: 'the same height' };
}

// `successorOf(fidHex)`: the successor this seat was told of (hex) or null; `closedOf(fidHex)`: whether the drain is over
// (§23A.6 steps 2 and 4) - both read into the body every guardian seat builds the same way
// kanban #2650 (a bypass of #2637): the default fetcher is the capped one - every GET /federations, /federation-record answer from a
// guardian or census seat is read to at most PEER_ANSWER_BYTES (8 MiB), not buffered and parsed whole whatever its size
export function federationRecords({ round, roster, inviteFor, networkId, leavingAtMs = () => null, fetcher = answersUpTo((...a) => globalThis.fetch(...a)), nowMs = () => Date.now(), newest = null,
  // `playerHeldOf(fidHex)`: { ok, sats: [bigint] } - the gateways' proved e-cash this seat counts (its gateway watch: each paid seat's held
  // lock, heldLockCounted), or { ok: false }; null: this seat names no player reserve (kanban #1322)
  playerHeldOf = null,
  // `successionReasonOf(fidHex)`: { kind: NOMINAL_CHANGE | LISTED_UPGRADE, ref } - why its guardians called the succession (kanban #1321), or null
  successionReasonOf = () => null,
  successorOf = () => null, closedOf = () => false, retiringOf = () => false, reserveOf = null, absences = null, abandonBlocks = null, departureNotice = null,
  // THE GUARDIANS' ADDRESSES FROM THE FEDERATION'S OWN CONFIGURATION (federation-endpoints.js): async (fidHex) -> Map(peer key
  // hex -> API URL) | null; a guardian it names takes that endpoint into the body, one it does not keeps its advert's
  endpointsOf = null,
  // THE CENSUS AT A RECORD'S OWN HEIGHT (measured live 2026-10-15): async (height) -> census entries | null, from this seat's
  // chain (main.js ballot.censusEntriesAt). A seat whose basis is an older census than the record's (node 15: 156388, B's record at
  // 156538, its guardians' current keys in the newer census) checks a mirrored record against the census the record names
  censusAt = null,
  // WHAT ENDED THE BONDS OF THAT CENSUS (§23A.5, kanban #1054): async (height) -> [{ pubkey, txid, vout, spentBy: { txid, height } }], the census's own exclusions (main.js ballot.censusSpendsAt)
  spendsAt = null,
  // EVERY OUTPUT THAT CENSUS READ, THE UNDER-THE-FLOOR ONES AMONG THEM (§23A.5, kanban #1059): async (height) -> its entries and exclusions (main.js ballot.censusBondsAt), for what an ABANDONED row left
  bondsAt = null,
  // THE CHAIN'S TIP: async () -> height, for the census a seat that holds no round builds and checks records from
  chainTip = null,
  // THE CHAIN'S CENSUS FIRST: a seat that runs no series - federation T2's relay seats hold 8 old rounds, census 156768
  // with 14 nodes, before T2's own bonds, so they never built T2's record - takes the chain's census before any held round's
  chainFirst = false,
  // THE RECORDS OUTLIVE A RESTART (kanban #552/#557, 2026-10-20: "Federation 337ae01a is missing now" - a seat held its records in
  // memory only, and after a roll of all seats the first gathering found too few of A's guardians up to sign): `store` { load() ->
  // [{ federation, record hex }], save(federation, record hex) }; restore() checks each saved record against the census at its own
  // height before it is kept again, as a mirrored one is
  store = null,
  // A RECORD NONE OF ITS GUARDIANS' NODES HOLDS (kanban #326, measured 2026-10-21 22:3xZ): T2's census guardians are the T nodes,
  // whose seats hold no T2 record, while T2's own seats do - every other seat logged "none of its guardians holds a record" and
  // never observed T2's halt. `peerSeats` () -> [base URL]: the census seats this seat reads; MIRROR_PEERS of them, in turn,
  // are asked too. A record from anywhere stands only as it stands against this seat's census.
  peerSeats = () => [],
  // THE HEIGHT RECORDS NAME THEIR CAPACITY BAND FROM (capacity.js CAPACITY_BAND_HEIGHT, §23A.3a, kanban #997); null: never
  bandFrom = null,
  // AN ABANDONMENT'S PROOF KEPT BY ITS HASH (§23A.5, kanban #1062): (id, bytes) kept, and (id) -> the bytes or null. A row leaves the listing once its output is spent, and the proof must outlive that
  keepProof = null, proofOf = null,
  // THE FIRST since_height A ROW MOVES MONEY FROM (constants.js ABANDONED_SLASH_HEIGHT); a harness names its own
  abandonedFrom = networkId ? abandonedSlashPoint(networkOf(networkId)) : null,
  nodesOf = guardianNodesOf,               // the guardian nodes of a federation, held here (kanban #8027)
  keysHeldOf = configKeysOf,               // and its config keys (kanban #8027)
  theftKeysProven = THEFT_KEYS_PROVEN,     // false: no theft is judged or kept outside regtest (kanban #8028)
  // A GUARDIAN'S BOND STAYS LOCKED WHILE IT SERVES (kanban #1093 part 7, ruling #1104): { from, drainBlocks, bondMinGuardian } - a body at or
  // above `from` counts in its cap only bonds maturing past its height + drain_blocks (federation-record.js BOND_LOCK_HEIGHT); null: never
  bondLock = null,
  // A RESERVE ALARM (kanban #1093 part 5, ruling #1106): (fid hex) -> { kind: 'inflation' | 'unbacked-spend', session?, txid?, height, ... } | null,
  // a mark of theft this seat saw in the federation's signed history; listed with the record, so every client stops depositing at once
  alarmOf = () => null,
  // A THEFT'S EVIDENCE, AS ITS PROOF CARRIES IT (kanban #1093 part 2, ruling #1109 X): async (fid hex, alarm) -> { mark, config, firstSession, sessions, reserve?, spendTx? } | null - the
  // signed sessions as consensus bytes (from 0 up to an inflation's session; from the reserve outpoint's creation up to an unbacked spend), read by the stake-lock tool
  theftEvidenceOf = async () => null,
  // THE CHECKER'S OWN VERIFIER OF THOSE BYTES: async (theft-slash.js theftVerifyInput) -> the tool's `theft-verify` line, or undefined where this seat runs none;
  // and its chain: async (txid display hex) -> confirmations | null
  verifySessions = async () => undefined, txConfirmations = async () => null,
  // THE ADDRESS BOOK'S RESOLVER (kanban #3090/#3093): entry -> the URL to dial | null (server.js addressBook.endpointOf). A guardian's census
  // endpoint is dialed only through it; without one, only an advert endpoint peerEndpointRefusal takes (`localOk`: a regtest network,
  // ARENA_LOCAL_SEATS=1, or given) - never the raw advert
  endpointOf = null, localOk = null,
  // THE FEDERATION'S OWN GUARDIAN KEYS (kanban #2603): async (fidHex) -> [33-byte key] | null, its config's broadcast_public_keys when
  // this seat holds that config (server.js: its own guardian's client.json, else the stake-lock client of a federation it joined). Every
  // record this seat builds lists only census nodes advertising one of them, and every record it verifies is held to them
  // (verifyFederationRecord guardianKeys). Null: no config here - a record is then held to its own threshold, nothing else
  guardianKeysOf = null }) {
  // kanban #3090/#3093: where a guardian's node is dialed - the address book's word, else only an endpoint peerEndpointRefusal takes
  const localNow = () => (localOk == null ? process.env.ARENA_LOCAL_SEATS === '1' || !networkId || toHex(networkId) === toHex(NETWORK_ID_REGTEST)
    : (typeof localOk === 'function' ? !!localOk() : !!localOk));
  const dialOf = typeof endpointOf === 'function' ? endpointOf
    : (e) => { const at = (e && e.advert && e.advert.endpoint) || ''; return at && !peerEndpointRefusal(at, { localOk: localNow() }) ? at : null; };
  // the keys once read, by federation id hex: a federation's config keys do not change (a successor is another federation)
  const keysKnown = new Map();
  const otherKeysSaid = new Set();
  // the keys this seat has for a federation without asking anybody: those read or held before, else a listed federation's held ones (kanban #8027)
  function keysNow(fid) {
    const known = keysKnown.get(fid);
    if (known) return known;
    const k = keysHeldOf(fid)?.map(fromHex);
    if (!k || !guardianKeySet(k)) return null;
    keysKnown.set(fid, k); dropUnkeyed(fid, k);
    return k;
  }
  // THE INVITES THIS SEAT HAS SEEN IN A FEDERATION'S RECORDS (kanban #2609): where the trusted key fetch asks, for a federation this seat
  // names no invite for. Any record's invite, a stranger's too - the fetch takes keys only from a config whose endpoints hash to the id and a
  // threshold of those endpoints agree on, so a made-up invite gets nothing.
  // NOT FIRST COME (kanban #2618, feedback #047): the first 8 were kept for good, and eight strangers' junk invites noted first kept the seat
  // keyless. Each record's invite goes to the fetch with the node keys whose signatures over the record verify (recordInviteSource); the
  // fetch's book (trusted-guardian-keys.js) bounds them per signer, evicts an invite that fails the id check and asks this seat's own invite
  // and the kept record's first. Here they wait only until the next keysFor hands them over.
  // UNDER THE BOOK'S RULES HERE TOO (kanban #2620, feedback #049): this wait was a first-come list of 64 - one stranger answering with 64
  // single-signer fillers, each with its own junk invite, filled it before the genuine HALTED record was noted, and the genuine invite never
  // reached the book. It is now the book's own buffer (createInviteBuffer: per signer, bounded, the most crowded signers' entry given up),
  // and one peer's answer brings at most MIRROR_ROWS_PER_ANSWER records of a federation
  const invitesSeen = new Map();             // fid -> createInviteBuffer()
  const inviteVerify = (sg, m, key) => { try { return schnorr.verify(sg, m, key); } catch { return false; } };
  function noteInvite(fid, bytes) {
    let inv = null; try { inv = decodeFederationRecord(splitSignedRecord(bytes).body).invite; } catch { inv = null; }
    if (typeof inv !== 'string' || !inv) return;
    if (!invitesSeen.has(fid)) invitesSeen.set(fid, createInviteBuffer());
    const m = invitesSeen.get(fid);
    if (m.has(inv)) return;
    const src = recordInviteSource(bytes, inviteVerify);
    if (src) m.admit(src);
  }
  // where the key fetch asks: this seat's own invite, the kept record's, and those seen since the last read, which are handed over once
  function invitesFor(fid) {
    const invites = [];
    try { const i = inviteFor(fid); if (i) invites.push(String(i)); } catch { /* none */ }
    { const k = kept.get(fid); if (k && k.record && k.record.invite) invites.push(String(k.record.invite)); }
    { const m = invitesSeen.get(fid); if (m) invites.push(...m.take()); }
    invitesSeen.delete(fid);
    return invites;
  }
  // a listed federation's keys are still read elsewhere, behind the answer and only to say that they differ: nobody waits for it
  function readOtherKeys(fid, pinned) {
    const invites = invitesFor(fid);
    if (typeof guardianKeysOf !== 'function') return;
    let read; try { read = guardianKeysOf(fid, { invites }); } catch { return; }
    Promise.resolve(read).then((k) => {
      if (otherThanPinned(pinned, k) && !otherKeysSaid.has(fid)) { otherKeysSaid.add(fid); console.log(`federation ${fid.slice(0, 16)}: the guardian keys read for it differ from the ones held here; the held ones are used`); }
    }).catch(() => {});
  }
  async function keysFor(fidHex) {
    const fid = String(fidHex).toLowerCase();
    // A LISTED FEDERATION'S KEYS ARE HELD HERE (kanban #8027, ruling 23962): answered at once, whatever is read or not read elsewhere
    const pinned = keysHeldOf(fid);
    if (pinned) { readOtherKeys(fid, pinned); return keysNow(fid); }
    if (typeof guardianKeysOf !== 'function') return null;
    const invites = invitesFor(fid);
    let k = null; try { k = await guardianKeysOf(fid, { invites }); } catch { k = null; }
    if (Array.isArray(k) && guardianKeySet(k)) { const first = !keysKnown.has(fid); keysKnown.set(fid, k); if (first) dropUnkeyed(fid, k); return k; }
    return keysKnown.get(fid) || null;
  }
  // THE GUARDIAN BOND LOCK IS ON AT THIS BODY'S HEIGHT (#1104's line; #1318's departure on schedule rides on it)
  const lockOn = (b) => !!(bondLock && Number.isInteger(bondLock.from) && b.height >= bondLock.from);
  // A LISTED FEDERATION'S RECORD IS READ ON ITS OWN GUARDIAN NODES' CENSUS ENTRIES ONLY, AND TO ITS PINNED THRESHOLD (kanban #8022).
  const bytesOfId = (fid) => (fid instanceof Uint8Array ? fid : fromHex(String(fid)));
  const ownCensus = (fid, census) => guardianCensus(bytesOfId(fid), census, nodesOf);
  const toPinned = (fid, v) => {
    const need = pinnedThreshold(bytesOfId(fid), nodesOf);
    if (need === null || !v) return v;
    if (v.ok && v.signers < need) return { ok: false, short: true, why: `${v.signers} of them signed it, and this federation needs ${need}` };
    if (v.self && v.self.signers < need) { const { self, ...rest } = v; return rest; }
    return v;
  };
  const verifyOwn = (fid, bytes, opts) => toPinned(fid, verifyFederationRecord(bytes, { ...opts, census: ownCensus(fid, opts.census) }));
  // WHAT WAS KEPT WITHOUT KEYS IS JUDGED AGAIN WHEN THEY COME (kanban #2618, feedback #047): a seat that mirrored the strangers' forgery while it
  // held no keys kept it (OPEN at genuine + 7), and the genuine HALTED record below that height could never replace it once the keys came. The
  // first time this seat holds a federation's keys, the kept record - and the one beside it, and the held one - is checked against its own
  // guardian list under those keys (every signer a guardian whose key is the config's, the threshold signed); one that fails is dropped, with
  // its draining word and halt start, so the next pass keeps what stands under the keys
  function dropUnkeyed(fid, keys) {
    const sv = (sg, m, key) => { try { return schnorr.verify(sg, m, key); } catch { return false; } };
    const ifid = (inv) => { const f = readInvite(inv).federationId; return f ? fromHex(f) : null; };
    const stands = (bytes) => {
      try {
        const r = decodeFederationRecord(splitSignedRecord(bytes).body);
        const own = r.guardians.map((g) => ({ pubkey: g.nodePubkey, advert: { guardianOf: [{ federationId: r.federationId, guardianKey: g.peerKey }] } }));
        return verifyOwn(fid, bytes, { census: own, verify: sv, inviteFederationId: ifid, guardianKeys: keys }).ok;
      } catch { return false; }
    };
    const k = kept.get(fid);
    if (k && k.bytes && !stands(k.bytes)) { kept.delete(fid); draining.delete(fid); halted.delete(fid); }
    for (const m of [beside, holding]) { const x = m.get(fid); if (x && x.bytes && !stands(x.bytes)) m.delete(fid); }
  }
  // THE CHAIN TIP A RECORD'S HEIGHT IS BOUNDED BY (kanban #2604): null when this seat reads none
  async function tipNow() {
    if (typeof chainTip !== 'function') return null;
    try { const t = Number(await chainTip()); return Number.isInteger(t) && t >= 0 ? t : null; } catch { return null; }
  }
  /**
   * A FEDERATION'S RECORDS JUDGED TOGETHER (kanban #2604, feedback #038): `items` [{ bytes, census }] the records of `fidHex` this seat sees at
   * once, with the record it keeps as context - so without the config no record stands on its own nominal (verifyFederationRecords), and none
   * above the tip. One verdict per item. 2.0: `ownBand` (default) holds each record to this seat's band height (bandFrom), as gather and mirror
   * always did; false leaves the network's own (restoreNow, a proof's record). `net`: the network the record must be of (a proof's record).
   */
  function judge(fidHex, items, { keys = null, tip = null, census = null, inviteFederationId, ownBand = true, net = null, own = true } = {}) {
    const k = kept.get(String(fidHex).toLowerCase());
    const context = k && k.bytes ? [{ bytes: k.bytes, census: census || (items[0] && items[0].census) || [], context: true }] : [];
    const sv = (sg, m, key) => { try { return schnorr.verify(sg, m, key); } catch { return false; } };
    const all = [...items, ...context].map((x) => (own ? { ...x, census: ownCensus(fidHex, x.census) } : x));
    return verifyFederationRecords(all, { verify: sv, inviteFederationId, networkId: net, bandPoint: ownBand ? bandFrom : undefined, guardianKeys: keys, tip }).slice(0, items.length)
      .map((v) => (own ? toPinned(fidHex, v) : v));
  }
  const kept = new Map();                    // federation id hex -> { bytes, record, status, height, signers, atMs }
  const beside = new Map();                  // federation id hex -> a newer, less restrictive keyless record held beside the kept one (#2613)
  const holding = new Map();                 // federation id hex -> a restrictive keyless record served for the page's hold only (#2615)
  const draining = new Map();                // federation id hex -> status name
  // THE HALT A LIQUIDATION COUNTS FROM (§23A.5): the lowest-height signed HALTED record of the run of HALTED records
  // this seat holds - kept with its bytes, so anyone checks it - and forgotten once a newer record is not HALTED (a recovery)
  const halted = new Map();                  // federation id hex -> { height, bytes }
  // EVERY RECORD BY ITS HEIGHT TOO (kanban #559/#543, §23A.3a: the pressure weights read "the federation record in force at" the round's
  // census height, which may be older than the newest): each verified record kept per federation and height, in memory and the store
  const history = new Map();                 // fid -> Map(height -> record)
  // ONE RESERVE IN FORCE AT ONE HEIGHT (kanban #2314): the first record kept at a height keeps its place in the history against a later
  // one naming another reserve - a same-height record with the same reserve (a status move, CLOSED) still replaces it
  const remember = (fid, rec) => { if (!history.has(fid)) history.set(fid, new Map());
    const was = history.get(fid).get(Number(rec.height));
    if (was && String(was.reserveSats) !== String(rec.reserveSats)) return;
    history.get(fid).set(Number(rec.height), rec);
    // the store keeps the first body of a height, but not over a stored row that does not count (kanban #8022): the rows are read first
    if (store && store.saveAt) { historyOf(fid); try { store.saveAt(fid, Number(rec.height), rec.__hex, uncounted.delete(`${fid}:${Number(rec.height)}`)); } catch { /* in memory */ } } };
  /** Did at least `need` of `nodes` (hex) sign this record? Each counts once. */
  const signedBy = (bytes, nodes, need) => {
    const s = splitSignedRecord(bytes), id = federationRecordId(s.record), by = new Set();
    for (const sig of s.signatures) {
      const k = toHex(sig.nodePubkey);
      try { if (nodes.includes(k) && schnorr.verify(sig.signature, id, sig.nodePubkey)) by.add(k); } catch { /* not a signature */ }
    }
    return by.size >= need;
  };
  // A STORED ROW OF A LISTED FEDERATION COUNTS ONLY WITH THE PINNED THRESHOLD OF ITS OWN NODES' SIGNATURES (kanban #8022): a row saved before was
  // not read so. No census is asked. One that does not count is not remembered, so it is not in the way of the genuine record of its height
  const signedToPinned = (fid, bytes) => {
    const nodes = nodesOf(bytesOfId(fid));
    return !nodes || signedBy(bytes, nodes, pinnedThreshold(bytesOfId(fid), nodesOf));
  };
  // the history of `fid` with the store's rows read in once, those in memory kept as they are
  const historyRead = new Set();
  const uncounted = new Set();               // `${fid}:${height}` of a stored row that does not count (kanban #8022): the next record kept there replaces it
  const historyOf = (fid) => {
    if (!historyRead.has(fid) && store && store.loadAt) {
      historyRead.add(fid);
      try { for (const r of store.loadAt(fid) || []) {
        try {
          const bytes = fromHex(r.record), rec = decodeFederationRecord(splitSignedRecord(bytes).body);
          if (toHex(rec.federationId) !== fid || !signedToPinned(fid, bytes)) { uncounted.add(`${fid}:${Number(r.height)}`); continue; }
          if (history.has(fid) && history.get(fid).has(Number(r.height))) continue;
          remember(fid, Object.assign(Object.create(null), rec, { __hex: r.record }));
        } catch { uncounted.add(`${fid}:${Number(r.height)}`); }
      } } catch { /* none */ }
    }
    return history.get(fid) || null;
  };
  // THE HALT START OUTLIVES A RESTART (kanban #1578, state audit 2026-11-12): the store keeps only the newest record per federation, and
  // restore() keep()s that one, so a restarted seat counted the halt - and every liquidation clock (liquidatesAt, claim window, late-claim
  // tail, remainder split) - from the NEWEST HALTED record, while a seat that did not restart counted from the first: two seats, two clocks
  // for one halt. The run's start is read back from the record history (saveAt/loadAt): from the kept HALTED record down, height by
  // height, while the record is HALTED - the lowest of that run
  const haltStartOf = (fid, height, bytes) => {
    let start = { height, bytes };
    const m = historyOf(fid);
    if (m) for (const h of [...m.keys()].filter((x) => x < height).sort((a, b) => b - a)) {
      const rec = m.get(h);
      if (Number(rec.status) !== FEDERATION_STATUS.HALTED || !rec.__hex) break;
      start = { height: h, bytes: fromHex(rec.__hex) };
    }
    return start;
  };
  // THE RESERVE IS FIXED PER RECORD HEIGHT (kanban #2314, state audit 2026-11-12: seat A gathered census height H with the guardians'
  // reserve at 150000 sat, a peg-in landed, seat B's own timer gathered the same H at 300000 - both signed by all 7 - and recordAt(H), the
  // pressure weights of every round at census H, differed between the signer seats, so their fee tables and settlements did too): the
  // first reserve this seat signs or keeps at a (federation, height) is the one it names and signs there again; a body naming another
  // is refused. A fresh reading goes into the next height's record.
  const fixedReserve = new Map();            // `${fid}:${height}` -> reserve sat (bigint)
  const reserveFixedAt = (fid, height) => {
    if (!Number.isInteger(height)) return null;
    const f = String(fid).toLowerCase();
    if (fixedReserve.has(`${f}:${height}`)) return fixedReserve.get(`${f}:${height}`);
    const m = historyOf(f); const rec = m && m.get(height);
    return rec && rec.reserveSats !== undefined ? BigInt(rec.reserveSats) : null;
  };
  const fixReserve = (fid, height, sats) => {
    if (!Number.isInteger(height)) return;
    const k = `${String(fid).toLowerCase()}:${height}`;
    if (fixedReserve.has(k)) return;
    fixedReserve.set(k, BigInt(sats));
    while (fixedReserve.size > 512) fixedReserve.delete(fixedReserve.keys().next().value);
  };
  function keep(fid, bytes, v, from = 'gather') {
    // A CLOSED RECORD IS FINAL (kanban #577, measured 2026-10-22 on federation 89ce310e: n495-1 held it CLOSED with 7 of 10 signatures, set its
    // guardian aside, and every other seat kept the OPEN record of the same height - one guardian fewer, they could never sign the closed
    // body again): at the same height a record that is not CLOSED never replaces one that is
    // AND A MIRROR NEVER WORSENS THE STATUS AT ONE HEIGHT (kanban #1157): recordStep. An older record still goes into the history, as
    // before; one refused at the kept height does not overwrite that height's
    // A RECORD IS KEPT ONLY UNDER THE FEDERATION IT NAMES (kanban #2467, #2503, a44 refute of #1684): a seat's mirror filed a verified row
    // under the peer's `federation` label, so one guardian node of B (or one census peer) listing federation A's genuine newer OPEN record
    // under B's id made B OPEN at the mirroring seat - recordOf, inviteOf, GET /federations and every guard reading the kept status - and
    // store.save(B, A's bytes) made it outlive a restart, the true older record of B refused as older. Every path (gather, mirror,
    // restore, restoreNow) comes through here: a record naming another federation than its key is refused, a stored one included
    try { if (!v || !v.record || toHex(v.record.federationId) !== String(fid).toLowerCase()) return false; } catch { return false; }
    const had = kept.get(fid);
    // A KEYLESS SEAT NEVER LOOSENS WHAT IT KEEPS (kanban #2613, feedback #042): a seat that holds no config keys for the federation cannot
    // tell its guardians from bonded strangers - 8 of them signing their own OPEN record (nominal 11, genuine + 1) made the genuine 7 of 7
    // HALTED one need 8, and the seat kept the OPEN one: halt start gone, GET /liquidations and the exchange's halted check passing. A record
    // judged without keys (v.keyed === false) that is less restrictive (RESTRICTION_RANK) than the kept one at or above its height does not
    // replace it: it is held beside it (served by GET /federations next to the kept one, so a client sees both and its restrictive-word hold
    // applies) and the kept record, its halt start and the draining gate stay. A record judged with the config keys decides as before.
    if (v.keyed === false && had && v.record.height >= had.height && toHex(bytes) !== toHex(had.bytes)
      && (RESTRICTION_RANK[v.status] ?? 0) < (RESTRICTION_RANK[had.status] ?? 0)) {
      const a = beside.get(fid);
      if (!a || a.height < v.record.height) beside.set(fid, { bytes, record: v.record, status: v.status, height: v.record.height, signers: v.signers, atMs: nowMs() });
      return false;
    }
    // THOSE WHO CLOSED IT ARE THE ONES WHO OPEN IT (kanban #8022): over a kept record that is not OPEN, an OPEN one counts only when the nodes named in the kept record signed it to
    // that record's threshold. Another one is held beside it.
    if (had && v.status === 'OPEN' && had.status !== 'OPEN' && !nodesOf(bytesOfId(fid)) && !signedBy(bytes, had.record.guardians.map((g) => toHex(g.nodePubkey)), thresholdOf(had.record.nominal))) {
      const a = beside.get(fid);
      if (v.record.height >= had.height && (!a || a.height < v.record.height)) beside.set(fid, { bytes, record: v.record, status: v.status, height: v.record.height, signers: v.signers, atMs: nowMs() });
      return false;
    }
    const step = recordStep(had ? { height: had.height, status: had.status } : null, { height: v.record.height, status: v.status }, from);
    // A LATE OLDER RECORD NEVER REPLACES A HEIGHT THE HISTORY HOLDS (kanban #2466, audit44 refute 67 s2-2): it is refused as a take, and the
    // store keeps the first body at a height (INSERT OR IGNORE) - so in memory it went over a held OPEN@1003 and moved the running seat's halt
    // start down to 1000 while a restart read 1006. Only a height not held yet is filled in from it
    const late = !!(had && had.height > v.record.height) && !((historyOf(fid) || new Map()).has(Number(v.record.height)));
    if (step.take || late) remember(fid, Object.assign(Object.create(null), v.record, { __hex: toHex(bytes), __status: v.status }));
    // ONE DERIVATION FOR THE RUNNING SEAT AND THE RESTART (kanban #2172, #1763/#1578 refuted in audit44): an older record that
    // arrives after a newer one (a lagging guardian, a mirror) changes the history the run is read from - an older HALTED one
    // moves the start down, an older recovery cuts the run - and a restart reads exactly that history. The halt start is
    // therefore always haltStartOf the kept HALTED record, never a value only this process saw
    if (late && had.status === 'HALTED') halted.set(fid, haltStartOf(fid, had.height, had.bytes));
    if (!step.take) return false;
    kept.set(fid, { bytes, record: v.record, status: v.status, height: v.record.height, signers: v.signers, atMs: nowMs() });
    { const a = beside.get(fid); if (a && a.height <= v.record.height) beside.delete(fid); }
    if (store) { try { store.save(fid, toHex(bytes)); } catch { /* kept in memory */ } }
    if (['DRAINING', 'CRITICAL', 'CLOSED', 'HALTED'].includes(v.status)) draining.set(fid, v.status); else draining.delete(fid);
    if (v.status !== 'HALTED') halted.delete(fid);
    else halted.set(fid, haltStartOf(fid, v.record.height, bytes));   // kanban #2172: history-based, as a restart derives it
    return true;
  }

  // ROUNDS BY CENSUS HEIGHT, each read once (measured on testnet4 2026-10-12: a seat holds thousands of rounds,
  // and reading them all at every ask held the loop 3-6 s per GET /federation-record) - AND NEWEST FIRST, only as far as a basis
  // is found (measured 2026-10-14: the first GET /federation-record after a start read and decoded all 86,607 stored
  // rounds, 66 MB of contracts, holding the seat's loop 4.9-9.7 s; the census it wants is a recent round's, among the newest rows)
  const byHeight = new Map();                // census height -> [{ rid, contract }]
  const CHUNK = 500, MAX_CHUNKS = 4;
  let highRow = null, lowRow = null, exhausted = false;
  const keepRow = (r) => {
    let c; try { c = decodeRoundContract(new Uint8Array(r.contract)); } catch { return; }
    if (!byHeight.has(c.censusHeight)) byHeight.set(c.censusHeight, []);
    const at = byHeight.get(c.censusHeight);
    if (at.length < 4) at.push({ rid: new Uint8Array(r.round_id), contract: c });
  };
  /** The rows stored since the last read (none on the first: that starts at the top and reads down, `older`). */
  const newer = () => {
    if (highRow === null) {
      const top = round.db.prepare('SELECT max(rowid) AS m FROM rounds').get();
      highRow = top && top.m !== null ? Number(top.m) : 0; lowRow = highRow + 1;
      return;
    }
    for (const r of roundsAfter(round.db, 'rowid, round_id, contract', highRow)   /* kanban #3904: a page at a time */) { highRow = r.rowid; keepRow(r); }
  };
  /** The next CHUNK rows below the lowest read so far, newest first. */
  const older = () => {
    if (exhausted) return;
    const rows = round.db.prepare('SELECT rowid, round_id, contract FROM rounds WHERE rowid < ? ORDER BY rowid DESC LIMIT ?').all(lowRow, CHUNK);
    for (const r of rows) { lowRow = r.rowid; keepRow(r); }
    if (rows.length < CHUNK) exhausted = true;
  };
  /**
   * THE CENSUS A RECORD IS BUILT FROM, and its height. Without `atHeight`: the newest held round whose census this seat can
   * read. With it (a gathering seat names its height): a held round at exactly that census height - so every
   * guardian seat builds the gatherer's body, never one of its own. Measured live before: seats 2-7 of testnet4 each took
   * their own newest round, a round posted ahead whose census they could not read yet ("this node has no chain view for
   * that round"), and no record ever had more than 1 signature of the 5 it needs.
   */
  // A SEAT THAT HOLDS NO ROUND READS THE CENSUS OFF ITS OWN CHAIN (measured on the test host 2026-10-18: the seven new seats and
  // the three installer nodes held no round - "this seat holds no round, so it reads no census" - so no federation record, no seated
  // guardians, no gateway seats, ever, on a node that runs no series). The height is shared: the tip less CHAIN_BASIS_LAG, down to a
  // multiple of CHAIN_BASIS_STEP, so a federation's seats name the same one; a gatherer's named height is read too. Read ahead by
  // gatherAll (the census read is async, basis is not) and kept; only when no held round gives a basis, so a seat of a series is as it was.
  const chainCensus = new Map();             // height -> { entries, spends } once read; null while reading
  const bondsRead = new Map();               // height -> what bondsAt answered, the newest few
  const chainCensusAt = async (h) => {
    const entries = await censusAt(h);
    if (!Array.isArray(entries) || !entries.length) return null;
    let spends = []; if (typeof spendsAt === 'function') { try { spends = (await spendsAt(h)) || []; } catch { spends = []; } }
    return { entries, spends };
  };
  let chainHeight = null;
  let lastTip = null;                        // the tip last read (kanban #2348: which heights are the shared basis heights)
  const freeHeight = (h, t = lastTip) => Number.isFinite(t) && h % CHAIN_BASIS_STEP === 0 && h <= t
    && h > t - CHAIN_BASIS_LAG - 2 * CHAIN_BASIS_STEP;
  // at most 8 heights kept; a shared basis height is evicted last, so named odd heights do not push it out (kanban #2348)
  const trimChainCensus = () => {
    while (chainCensus.size > 8) {
      let k = null; for (const x of chainCensus.keys()) if (!freeHeight(x)) { k = x; break; }
      chainCensus.delete(k === null ? chainCensus.keys().next().value : k);
    }
  };
  const readChainCensus = (h) => {
    if (typeof censusAt !== 'function' || !Number.isInteger(h) || h < 0 || chainCensus.has(h)) return;
    chainCensus.set(h, null);
    chainCensusAt(h).then((c) => { if (c) chainCensus.set(h, c); else chainCensus.delete(h); }, () => chainCensus.delete(h));
    trimChainCensus();
  };
  async function chainAhead() {
    if (typeof chainTip !== 'function' || typeof censusAt !== 'function') return;
    let t = null; try { t = Number(await chainTip()); } catch { t = null; }
    if (!Number.isFinite(t)) return;
    lastTip = t;
    const h = Math.floor((t - CHAIN_BASIS_LAG) / CHAIN_BASIS_STEP) * CHAIN_BASIS_STEP;
    if (!chainCensus.get(h)) { try { const c = await chainCensusAt(h); if (c) chainCensus.set(h, c); } catch { /* the next pass */ } }
    if (chainCensus.get(h)) chainHeight = h;
  }
  // A NAMED HEIGHT NOT READ YET IS READ BEFORE THE ANSWER (kanban #549, measured 2026-10-20 07:37Z: right after a restart every guardian
  // seat of 4dc88be7 answered its gatherer "this seat holds no round with census height 157086" - the read had only been started - so
  // the record waited for the next pass); a held round's census still comes first, and a height already read is not read again
  // A STRANGER'S NAMED HEIGHT IS NO CHAIN READ (kanban #2270, a45 refute of #1818): GET /federation-record takes any 64-hex id and any
  // height from anyone, and each censusAt is a walk over ~2,017 blocks plus a census_kept row. So the chain is read for a named height
  // only for a federation this seat names an invite for, at a height not above the tip and at most NAMED_CENSUS_BELOW_TIP below it, and
  // within a token bucket shared by the door (NAMED_CENSUS_BURST, NAMED_CENSUS_PER_MIN). Otherwise the answer is the one before: the
  // basis without that census ("this seat holds no round with census height n").
  // THE GATHERER'S HEIGHT IS NOT IN THE STRANGER'S BUCKET (kanban #2348, a45 refute 8 s2): the bucket was one for the whole door, so a
  // stranger's 8 asks near the tip emptied it and the guardian refused its own gatherer's named height again. A shared chain basis height
  // (freeHeight: what a seat with no round names) is read once a tip without a token; only the other heights spend the bucket, which
  // holds NAMED_CENSUS_BURST less those, so a burst is still at most NAMED_CENSUS_BURST reads.
  let namedTokens = NAMED_CENSUS_BUCKET, namedAt = nowMs();
  const freeTried = new Set();               // shared basis heights read without a token (each once; a failed one then takes a token)
  const namedToken = () => {
    const now = nowMs();
    namedTokens = Math.min(NAMED_CENSUS_BUCKET, namedTokens + Math.max(0, now - namedAt) * NAMED_CENSUS_PER_MIN / 60000); namedAt = now;
    if (namedTokens < 1) return false;
    namedTokens -= 1; return true;
  };
  async function chainReady(atHeight, fidHex = null) {
    if (atHeight === null || typeof censusAt !== 'function' || !Number.isInteger(atHeight) || atHeight < 0 || chainCensus.get(atHeight)) return;
    if (roundBasis(atHeight).ok) return;
    let invite = null; try { invite = fidHex === null ? null : inviteFor(String(fidHex).toLowerCase()); } catch { invite = null; }
    if (!invite) return;
    let free = false;
    if (typeof chainTip === 'function') {
      let t = null; try { t = Number(await chainTip()); } catch { t = null; }
      if (!Number.isFinite(t) || atHeight > t || atHeight < t - NAMED_CENSUS_BELOW_TIP) return;
      lastTip = t;
      if (freeHeight(atHeight, t) && !freeTried.has(atHeight)) {
        free = true; freeTried.add(atHeight);
        for (const x of freeTried) if (!freeHeight(x, t)) freeTried.delete(x);
      }
    }
    if (!free && !namedToken()) return;
    try { const c = await chainCensusAt(atHeight); if (c) chainCensus.set(atHeight, c); } catch { /* answered below as before */ }
    trimChainCensus();
  }
  function chainBasis(atHeight) {
    const h = atHeight !== null ? atHeight : chainHeight;
    if (h === null) return null;
    const c = chainCensus.get(h);
    // a named height is read only by chainReady, under its gates (kanban #2270); the read ahead here is for this seat's own height
    if (!c) { if (atHeight === null) readChainCensus(h); return null; }
    return { ok: true, census: { ok: true, entries: c.entries, spends: c.spends }, height: h, networkId, fromChain: true };
  }
  function basis(atHeight = null) {
    if (chainFirst) { const cb = chainBasis(atHeight); if (cb) return cb; }
    const b = roundBasis(atHeight);
    if (b.ok) return b;
    return chainBasis(atHeight) || b;
  }
  // A FEDERATION THE BASIS DOES NOT NAME IS READ FROM THE CHAIN'S CENSUS (kanban #549, 2026-10-20 ~06:55Z: "federation shows as
  // draining on b18947f085d4 but no new federation is created ... This needs to be fixed automatically each time a federation is shown as
  // draining, it may not be a manual step"): measured, every round the seats held named a census frozen before the successor's guardian
  // adverts (confirmed ~157,071), so no seat's basis named 4dc88be7 and its guardians never gathered its record. Per federation: the
  // basis when its census names it, else the chain's census when that does - with no setting, for a successor and any new federation
  const namesFed = (b, fidHex) => !!(b && b.ok) && federationsOf(b.census).some((f) => toHex(f) === String(fidHex).toLowerCase());
  function basisFor(fidHex, atHeight = null) {
    const b = basis(atHeight);
    if (namesFed(b, fidHex)) return b;
    const cb = chainBasis(atHeight);
    return namesFed(cb, fidHex) ? cb : b;
  }
  // THE GUARDIANS OF A BASIS (kanban #3801; on 2.0 protocol 42, kanban #5109 ruling 14897): the body, the mirror, closedAtGuardians and
  // censusGuardians read one list, so where the basis's census has 42 in force (version-in-force.js over its entries, the same census every
  // guardian builds the body from) every one of them leaves a stranger's unsigned entry out together; at 40/41 the rows are today's
  const signedOnlySaid = new WeakMap();
  const signedOnlyAt = (b) => {
    const c = b && b.census;
    if (!c || typeof c !== 'object') return false;
    if (!signedOnlySaid.has(c)) {
      let v = null;
      try { v = versionInForce(c.entries || [], { network: networkOf(b.networkId || networkId), versions: SUPPORTED_PROTOCOL_VERSIONS }).version; } catch { v = null; }
      signedOnlySaid.set(c, listsSignedGuardiansAt(v));
    }
    return signedOnlySaid.get(c);
  };
  // the list stands before the keys are given out (kanban #8022): a node not on it takes no guardian's key, whatever stands first in the census
  const guardiansAt = (b, federationId, keys, dial = dialOf) => guardiansOf({ ...b.census, entries: ownCensus(federationId, b.census.entries) }, federationId, keys, dial, signedOnlyAt(b));
  function roundBasis(atHeight = null) {
    if (newest) {
      const best = newest();
      if (!best) return { ok: false, why: 'this seat holds no round, so it reads no census' };
      if (atHeight !== null && best.contract.censusHeight !== atHeight) return { ok: false, why: `this seat holds no round with census height ${atHeight}` };
      const census = roster.censusFor(best.rid);
      return census.ok ? { ok: true, census, height: best.contract.censusHeight, networkId: best.contract.networkId } : census;
    }
    newer();
    if (!byHeight.size) older();
    const tried = new Set();
    let why = null, chunks = 0;
    for (;;) {
      const heights = atHeight !== null ? (byHeight.has(atHeight) ? [atHeight] : []) : [...byHeight.keys()].sort((a, b) => b - a).slice(0, 64);
      for (const h of heights) {
        if (tried.has(h)) continue;
        tried.add(h);
        for (const x of byHeight.get(h) || []) {
          const census = roster.censusFor(x.rid);
          // A CENSUS THAT HOLDS NO NODE IS NO BASIS (the owner's playtest 2026-10-13 07:42: "No federation info"): the
          // first v2 grids carried an empty census (fixed in e8f039d8), and as the highest census height they hid every record
          if (census.ok && (census.entries || []).length) return { ok: true, census, height: h, networkId: x.contract.networkId };
          why = census.ok ? `the census at height ${h} holds no node` : census.why;
          // A SEAT STILL READING ITS CHAIN (measured 2026-10-14 12:32Z, the first call 37 s after a start: every census answered
          // "still reading", and reading older rows for one held the loop 4.6 s to a 404) - older rows cannot help: said at once
          if (!census.ok && /still reading its chain view/.test(String(census.why))) return { ok: false, why: census.why };
        }
      }
      // older rows only while nothing read so far gives a basis - at most MAX_CHUNKS a call, and not past 64 heights tried
      if (exhausted || chunks >= MAX_CHUNKS || (atHeight === null && tried.size >= 64)) break;
      older(); chunks++;
    }
    if (atHeight !== null) return { ok: false, why: why ? `census height ${atHeight}: ${why}` : `this seat holds no round with census height ${atHeight}` };
    return { ok: false, why: why || 'this seat holds no round, so it reads no census' };
  }

  // THE RECORD IN FORCE AT A HEIGHT: the newest this seat verified at or below it (null when it holds none)
  // (historyRead, historyOf above: the federations whose stored history is in memory, shared with the halt start, kanban #1578)
  function recordAt(fid, height) {
    const f = String(fid).toLowerCase(); let m = history.get(f);
    // THE STORED HISTORY ONCE PER FEDERATION, NOT ONLY WHEN NONE IS IN MEMORY (kanban #993): after a restart restore() remembers the newest
    // record alone, and every older height then answered null - a round's census height, or a founding's trigger_height - 12
    if (!historyRead.has(f)) m = historyOf(f);
    if (!m) return null;
    let best = null; for (const [h, rec] of m) if (h <= Number(height) && (!best || h > best.height)) best = rec;
    return best;
  }
  /**
   * THE BAND A NEW RECORD KEEPS ITS GAP FROM (§23A.3a, kanban #997/#1028): the band of the previous record, the highest verified one below this
   * record's height. A body must come out byte for byte at every guardian, so they agree on it before signing: each asks the federation's other
   * guardians for theirs (GET /federation-records-at), takes what the gatherer hands along (`previous`, signed hex), checks each at threshold
   * and uses the highest. A threshold of the guardians, itself among them, must answer, since a record needs that many signers. A guardian that
   * cannot say does not sign this round, and the next step catches up. Answers { ok, was, hex }; `was` null below bandFrom: no band in the body.
   */
  const prevAsked = new Map();               // 'fid:height' -> { atMs, hexes, answered }: one ask a minute, a gather signs each body twice
  async function askPrevious(fidHex, b) {
    const k = `${fidHex}:${b.height}`, had = prevAsked.get(k);
    if (had && nowMs() - had.atMs < 60000) return had;
    const me = toHex(round.pubkey), guardians = guardiansAt(b, fromHex(fidHex), null, null);   // kanban #5109: the body's own list
    const others = guardians.filter((g) => toHex(g.nodePubkey) !== me).map((g) => String(g.advertEndpoint || '').replace(/^ws(s?):/, 'http$1:').replace(/(?<!\/)\/+$/, '')).filter(Boolean);
    // ONE GUARDIAN'S ANSWER IS AT MOST MIRROR_ROWS_PER_ANSWER RECORDS (kanban #4648, as the /federations mirror #1818): the answer is the
    // record in force below one height, and `from` remembers which guardian sent each, so wasFor bounds the chain reads one guardian causes
    const hexes = new Set(), from = new Map(); let answered = 1;
    await Promise.all(others.map(async (base) => {
      try {
        const r = await fetcher(`${base}/federation-records-at?height=${b.height - 1}&federations=${fidHex}`, { signal: AbortSignal.timeout(3000) });
        if (!r.ok) return;
        answered++;
        const rows = ((await r.json()) || {}).records;
        for (const x of (Array.isArray(rows) ? rows : []).filter((x) => x && String(x.federation).toLowerCase() === fidHex && x.record).slice(0, MIRROR_ROWS_PER_ANSWER)) {
          const hex = String(x.record).toLowerCase(); hexes.add(hex);
          if (!from.has(hex)) from.set(hex, new Set()); from.get(hex).add(base);
        }
      } catch { /* out of reach */ }
    }));
    const got = { atMs: nowMs(), hexes, from, answered, of: guardians.length };
    prevAsked.set(k, got);
    while (prevAsked.size > 16) prevAsked.delete(prevAsked.keys().next().value);
    return got;
  }
  // A STRANGER'S `previous` IS NO CHAIN READ PER MADE-UP HEIGHT (kanban #4632, bypass of #2270/#1818): GET /federation-record hands
  // ?previous= from anyone to wasFor, and a record that does not verify against the basis census made the seat derive the chain's census
  // at the record's own, unsigned height - one walk over ~2,017 blocks plus a census_kept row per new height, with no bucket. A height
  // already read (chainCensus, or kept here) is free; a new one spends a token of the same bucket chainReady uses (namedToken), so a burst
  // is at most NAMED_CENSUS_BURST reads. Without a token the census is "not read" and this guardian does not sign, as before (fail closed).
  const prevCensus = new Map();              // height -> promise of the census entries read for a record below, the newest 16
  const previousCensusAt = (h) => {
    if (!Number.isInteger(h) || h < 0) return null;
    const c = chainCensus.get(h);
    if (c) return Promise.resolve(c.entries);
    if (prevCensus.has(h)) return prevCensus.get(h);
    if (!namedToken()) return null;
    const p = Promise.resolve().then(() => censusAt(h)).catch(() => null)
      .then((e) => { if (!e) prevCensus.delete(h); return e || null; });
    prevCensus.set(h, p);
    while (prevCensus.size > 16) prevCensus.delete(prevCensus.keys().next().value);
    return p;
  };
  async function wasFor(fidHex, b, previous = null, inviteFederationId = null) {
    if (!Number.isInteger(bandFrom) || b.height < bandFrom) return { ok: true, was: null, hex: null };
    const fid = String(fidHex).toLowerCase(), rows = [], own = recordAt(fid, b.height - 1);
    if (own) rows.push({ record: own, status: recordStatusName(own), hex: own.__hex });
    const asked = await askPrevious(fid, b);
    if (asked.answered < thresholdOf(asked.of)) return { ok: false, why: `${asked.answered} of ${asked.of} guardians answered with their records below ${b.height}: this guardian does not sign this round` };
    const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
    const keys = await keysFor(fid);
    // EVERY RECORD BELOW THIS HEIGHT, JUDGED TOGETHER (kanban #2604): each with the census it stands against (this basis's, else its own height's)
    // ONE FELLOW GUARDIAN'S ANSWER IS NOT A LIST OF CHAIN READS (kanban #4648, the mirror rule of #1818/#2339): a record that does not stand
    // against this basis's census goes to the chain only if it first stands against its own guardian list (every signature and the
    // threshold, bonds not: cheap) - junk signed by a stranger is dropped with no read, and no longer keeps this guardian from signing.
    // Newest first, at most MIRROR_CENSUS_PER_ANSWER new heights per answer of the guardians that sent it; past that the record is dropped, as the
    // mirror drops it. A height already read is free. The gatherer's `previous` keeps the bucket of #4632 and fails closed as before.
    const items = [], later = [];
    const spent = asked.spent || (asked.spent = new Map());   // guardian base -> new heights read for its answer (the ask, a minute)
    const isNew = (h) => !chainCensus.has(h) && !prevCensus.has(h);
    const prevHex = previous ? String(previous).toLowerCase() : null;
    for (const hex of new Set([...asked.hexes, ...(prevHex ? [prevHex] : [])])) {
      let bytes, r; try { bytes = fromHex(hex); r = splitSignedRecord(bytes).record; } catch { continue; }
      if (toHex(r.federationId) !== fid || r.height >= b.height || !inviteFederationId) continue;
      let v; try { v = verifyOwn(fid, bytes, { census: b.census.entries, verify, inviteFederationId, bandPoint: bandFrom, guardianKeys: keys }); } catch (e) { v = { ok: false, why: e.message }; }
      if (v.ok || typeof censusAt !== 'function') { items.push({ bytes, census: b.census.entries, hex }); continue; }
      if (hex !== prevHex) {
        const own = (Array.isArray(r.guardians) ? r.guardians : []).map((g) => ({ pubkey: g.nodePubkey, advert: { guardianOf: [{ federationId: r.federationId, guardianKey: g.peerKey }] } }));
        let self = { ok: false }; try { self = verifyOwn(fid, bytes, { census: own, verify, inviteFederationId, bandPoint: bandFrom, guardianKeys: keys }); } catch { self = { ok: false }; }
        if (!self.ok || !Number.isInteger(r.height)) continue;
      }
      later.push({ bytes, r, hex });
    }
    later.sort((p, q) => q.r.height - p.r.height);
    for (const { bytes, r, hex } of later) {
      if (hex !== prevHex && isNew(r.height)) {
        const base = [...(asked.from?.get(hex) || [])].find((x) => (spent.get(x) || 0) < MIRROR_CENSUS_PER_ANSWER);
        if (base === undefined) continue;    // its guardians spent their reads: dropped, as the mirror drops it
        spent.set(base, (spent.get(base) || 0) + 1);
      }
      const read = previousCensusAt(r.height);
      const entries = read ? await read : null;
      if (!entries) return { ok: false, why: `the census at ${r.height} is not read, so a record below ${b.height} cannot be checked: this guardian does not sign this round` };
      items.push({ bytes, census: entries, hex });
    }
    if (items.length) {
      const verdicts = judge(fid, items.map((x) => ({ bytes: x.bytes, census: x.census })), { inviteFederationId, keys, tip: await tipNow(), census: b.census.entries });
      items.forEach((x, i) => { if (verdicts[i].ok) rows.push({ ...verdicts[i], hex: x.hex }); });
      // AND THE REFUSED RESTRICTIVE RECORD ITS OWN THRESHOLD SIGNED (kanban #2614, as the mirror): without keys it is read beside the pick
      if (!keys) {
        const pick = highestVerified(verdicts.filter((v) => v.ok));
        const r = pick ? selfConsistentRestrictive(verdicts, pick) : null;
        // a hold is not a halt (kanban #2615): it sets the band only when its signers reach thresholdOf(the pick's signers)
        if (r && r.v.signers >= thresholdOf(pick.signers)) rows.push({ ...r.v, hex: items[r.index].hex });
      }
    }
    // A KEYLESS SEAT NEVER LOOSENS THE BAND IT READS BELOW THIS HEIGHT (kanban #2613, as keep()): without the config keys a newer record that is
    // less restrictive (RESTRICTION_RANK) than one before it - strangers' OPEN over a genuine HALTED - does not set the band; with keys the highest
    const rankOf = (x) => RESTRICTION_RANK[x.status || recordStatusName(x.record)] ?? 0;
    let best;
    if (keys) best = highestVerified(rows);
    else {
      best = null;
      for (const x of [...rows].sort((p, q) => p.record.height - q.record.height)) {
        if (best && rankOf(x) < rankOf(best)) continue;
        best = best && rankOf(x) === rankOf(best) && x.record.height === best.record.height ? highestVerified([best, x]) : x;
      }
    }
    return { ok: true, was: best ? bandOfRecord(best.record) : 'CALM', hex: best ? best.hex || null : null };
  }

  /**
   * A GUARDIAN WHO SPENT HIS BOND WHILE SEATED (§23A.5, kanban #1054: "the census sees it"). The census at this basis has dropped him, so without this his row would just go: the federation's
   * nominal would shrink and nobody would be gone, with its cap resting on the bonds left as if he had never sat. The record in force below this height says who sat. A node of it that this
   * census no longer holds, and whose bond the census read as spent, stays listed and goes ABANDONED from that spend, under its txid: a seat reads the chain's own answer, so nothing is asked
   * of anyone and every seat on this census writes the same row. Still bonded by another output is still seated: the census says so, and the cap follows the sum. A notice served out first is
   * no offence: guardianSlashStands says DEPARTED, and his row goes as any departed node's does. A row once ABANDONED this way stays, after the spend has left the census's window too.
   * Answers [{ row, gone }].
   */
  function spentGuardians(b, federationId) {
    const fid = toHex(federationId);
    const held = recordAt(fid, b.height - 1);
    if (!held || recordStatusName(held) === 'CLOSED') return [];
    const here = new Set(guardiansAt(b, federationId, null, null).map((g) => toHex(g.nodePubkey)));   // kanban #5109: the body's own list
    const spends = b.census.spends || (b.census.excluded || []).filter((x) => x.spentBy);
    const out = [];
    for (const g of held.guardians) {
      if (here.has(toHex(g.nodePubkey))) continue;
      const row = { ...g, bondSats: 0n };
      const before = (held.gone || []).find((x) => toHex(x.peerKey) === toHex(g.peerKey));
      if (before) { if (before.kind === GONE.ABANDONED) out.push({ row, gone: before }); continue; }
      const mine = spends.filter((x) => x.pubkey && toHex(x.pubkey) === toHex(g.nodePubkey) && x.spentBy).sort((x, y) => y.spentBy.height - x.spentBy.height)[0];
      if (!mine) continue;
      const proof = bondSpentProof({ peerKey: g.peerKey, spent: mine.spentBy });
      const d = absences && Number.isInteger(departureNotice) ? absences.departureFor(held, g.peerKey, departureNotice, b.height) : { ok: false };
      // A SPEND AT THE BOND'S MATURITY IS A DEPARTURE ON SCHEDULE (#1318), while the guardian bond lock is on (#1104's line, BOND_LOCK_HEIGHT)
      const scheduled = lockOn(b) ? scheduledDeparture({ maturity: mine.advert && Number.isInteger(mine.advert.bondMaturityHeight) ? mine.advert.bondMaturityHeight : mine.maturity, departureNotice }) : null;
      const stands = guardianSlashStands({ proof, departure: d.ok ? { ok: true, peerKey: g.peerKey, leaveAfterHeight: d.notice.leaveAfterHeight } : null, scheduled });
      if (stands.ok && stands.slash) out.push({ row, gone: { peerKey: g.peerKey, sinceHeight: proof.sinceHeight, kind: GONE.ABANDONED, proofRef: proof.id } });
    }
    return out;
  }

  /**
   * THE SLASHES THE RECORDS FILED (§23A.5, RULED 2026-11-02, kanban #1058, #1059): one row per output an ABANDONED row of a kept record left, read off the chain's census at the shared basis
   * height, for the arbitration set's intake (GET /slashes). No row, no read: a seat whose records name nobody ABANDONED pays nothing here. The output's spent state is the census's, and the
   * set reads its own chain before it acts. `proof` is the hash of that output's AbandonedProof (§23A.5, kanban #1062, #1065), with this seat's copy of the record in it, and it is kept under that hash:
   * abandonedProof serves it, at the door that lists it. One output is listed under the first proof built for it: a later record holding the row would only be another proof of one offence. Answers [{ federation, node, peer, proof, proofRef, since, recordHeight, txid, vout, sats, template }].
   */
  async function abandonedSlashes() {
    const rows = [...kept.entries()].flatMap(([federation, k]) => abandonedRows(k.record, abandonedFrom).map((r) => ({ federation, height: k.height, bytes: k.bytes, r })));
    if (!rows.length) return [];
    const h = await bondsAtBasis();
    if (h === null) return [];
    return rows.flatMap(({ federation, height, bytes, r }) => outputsLeft(bondsRead.get(h), r.nodePubkey, r.sinceHeight).map((o) => {
      const name = `${toHex(r.nodePubkey)}:${toHex(r.proofRef)}:${o.txid}:${o.vout}`;
      if (!proofListed.has(name)) { const proof = encodeAbandonedProof({ federationId: fromHex(federation), nodePubkey: r.nodePubkey, proofRef: r.proofRef, txid: fromHex(o.txid), vout: o.vout, record: bytes }), made = toHex(abandonedProofId(proof)); proofListed.set(name, made); keptProof(made, proof); }
      const id = proofListed.get(name);
      return { federation, node: toHex(r.nodePubkey), peer: toHex(r.peerKey), proof: id, proofRef: toHex(r.proofRef), since: r.sinceHeight, recordHeight: height, txid: o.txid, vout: o.vout, sats: String(o.sats), template: o.template };
    }));
  }
  /** The census's bonds at the shared basis height (the tip less CHAIN_BASIS_LAG, down to a CHAIN_BASIS_STEP), read once and kept in `bondsRead`: that height, or null where none is read. */
  async function bondsAtBasis() {
    if (typeof bondsAt !== 'function' || typeof chainTip !== 'function') return null;
    const h = Math.floor((Number(await chainTip()) - CHAIN_BASIS_LAG) / CHAIN_BASIS_STEP) * CHAIN_BASIS_STEP;
    if (!bondsRead.has(h)) {
      const got = await bondsAt(h);
      if (!Array.isArray(got)) return null;
      bondsRead.set(h, got);
      while (bondsRead.size > 2) bondsRead.delete(bondsRead.keys().next().value);
    }
    return h;
  }

  /**
   * THE SLASHES A MARK OF THEFT FILES (kanban #1093 part 2, rulings #1106, #1109): for every federation with a standing alarm in THIS seat's own book (`alarmOf`), every template-3 bond output
   * of every guardian its newest kept record still seats (theftTakes: a DEPARTED one is not taken), read off the census at the shared basis height. Each output's TheftProof (theft-slash.js)
   * carries that record and the whole evidence (`theftEvidenceOf`: the signed sessions, the config, the spend), and is kept under its hash for anyone to fetch, as an abandonment's is; one
   * output is listed under the first proof built for it. No alarm, no read; no evidence, nothing listed. Answers [{ federation, node, proof, kind, markHeight, recordHeight, txid, vout, sats, template }].
   */
  // ONE THEFT PROOF PER FEDERATION, LISTED AFTER ITS BONDS ARE STARTED (kanban #4479): the theft rows go once each bond's slash starts, and the
  // arbitration set re-checks a TheftProof before it settles any claim - it fetched none, the rows were gone ("no seat lists a TheftProof")
  const theftProofIds = new Map();
  const theftSaidKeys = new Set();
  const theftSaid = (key, line) => { if (theftSaidKeys.has(key)) return; theftSaidKeys.add(key); console.log(line); };
  const evidenceHeld = new Map();           // fid -> the evidence read once for its alarm
  const evidenceMark = new Map();           // fid -> the mark that evidence was read for (kanban #1176)
  async function theftSlashes() {
    // kanban #1176: only a CONFIRMED alarm (seated nodes signed the same mark) files slashes; a RAISED one stops deposits only. The evidence
    // is read once per mark: an alarm withdrawn and raised again on another spend reads its own
    const marked = [...kept.entries()].flatMap(([federation, k]) => { const alarm = alarmOf(federation); return alarm && k.record && alarm.state === 'CONFIRMED' ? [{ federation, k, alarm }] : []; });
    for (const f of [...evidenceHeld.keys()]) { const a = alarmOf(f); if (!a || evidenceMark.get(f) !== `${a.kind}:${a.txid || a.session}`) { evidenceHeld.delete(f); evidenceMark.delete(f); } }
    if (!marked.length) return [];
    const h = await bondsAtBasis();
    // A CONFIRMED THEFT THAT FILES NOTHING SAYS WHY, once per reason (kanban #4480: the devnet theft's seats were silent)
    if (h === null) { theftSaid('basis', '[theft] no census bonds read at the basis height yet: no theft slash listed'); return []; }
    const out = [];
    for (const { federation, k, alarm } of marked) {
      const owed = theftTakes(k.record).flatMap((node) => theftOutputs(bondsRead.get(h), node, h).map((o) => ({ node, o })));
      if (!owed.length) { theftSaid(`owed:${federation}:${h}`, `[theft] ${federation.slice(0, 16)}: no template-3 bond output of its ${theftTakes(k.record).length} seated guardian(s) at basis ${h} (${(bondsRead.get(h) || []).length} bonds read)`); continue; }
      if (!evidenceHeld.has(federation)) { let ev = null; try { ev = await theftEvidenceOf(federation, alarm); } catch { ev = null; } if (!ev) continue; evidenceHeld.set(federation, ev); evidenceMark.set(federation, `${alarm.kind}:${alarm.txid || alarm.session}`); }
      const ev = evidenceHeld.get(federation);
      for (const { node, o } of owed) {
        const name = `theft:${federation}:${toHex(node)}:${o.txid}:${o.vout}`;
        if (!proofListed.has(name)) {
          const proof = encodeTheftProof({ federationId: fromHex(federation), nodePubkey: node, txid: fromHex(o.txid), vout: o.vout, record: k.bytes, ...ev }), made = toHex(theftProofId(proof));
          proofListed.set(name, made); keptProof(made, proof);
          if (!theftProofIds.has(federation)) theftProofIds.set(federation, made);
        }
        out.push({ federation, node: toHex(node), proof: proofListed.get(name), kind: ev.mark.kind, markHeight: ev.mark.height, recordHeight: k.height, txid: o.txid, vout: o.vout, sats: String(o.sats), template: o.template });
      }
    }
    return out;
  }
  /**
   * THE SLASHES A COPY ABOVE THE HALT'S BOUND FILES (kanban #1269, §5A.3, RULED #1262): `cases` [{ federation, copy, observations }] (liquidations.js aboveBound, halts.js observationsOf) -
   * for each, every template-3 output of the copy's signer read off the census at the shared basis height, under its BoundProof (the newest kept record, the copy, the
   * observations), kept under its hash for anyone to fetch. A signer the record does not seat files nothing. Answers [{ federation, node, proof, session, txid, vout, sats, template }].
   */
  async function boundSlashes(cases = []) {
    if (!cases.length) return [];
    const h = await bondsAtBasis();
    if (h === null) return [];
    const out = [];
    for (const { federation, copy, observations } of cases) {
      const k = kept.get(String(federation).toLowerCase());
      if (!k || !k.record || !k.bytes || !theftTakes(k.record).some((x) => toHex(x) === toHex(copy.signer)) || !(observations || []).length) continue;
      for (const o of theftOutputs(bondsRead.get(h), copy.signer, h)) {
        const name = `bound:${federation}:${toHex(copy.signer)}:${copy.session}:${o.txid}:${o.vout}`;
        if (!proofListed.has(name)) {
          const proof = encodeBoundProof({ federationId: fromHex(federation), nodePubkey: copy.signer, txid: fromHex(o.txid), vout: o.vout, record: k.bytes, copy, observations }), made = toHex(boundProofId(proof));
          proofListed.set(name, made); keptProof(made, proof);
        }
        out.push({ federation, node: toHex(copy.signer), proof: proofListed.get(name), session: copy.session, recordHeight: k.height, txid: o.txid, vout: o.vout, sats: String(o.sats), template: o.template });
      }
    }
    return out;
  }
  /** The bytes of a TheftProof by its hash, or null. */
  const theftProof = (id) => {
    const held = proofsHeld.get(id), bytes = held instanceof Uint8Array ? held : proofOf ? proofOf(id) : null;
    try { decodeTheftProof(bytes); return bytes; } catch { return null; }
  };
  /** The signed record a proof carries, held to this seat's census at its own height: { ok, record } or { ok: false, status, wait, why }. */
  async function recordStands(record, inviteFederationId) {
    let height, fid, fidBytes; try { const r = splitSignedRecord(record).record; height = r.height; fidBytes = r.federationId; fid = toHex(fidBytes); } catch (e) { return { ok: false, status: 400, why: e.message }; }
    const entries = typeof censusAt === 'function' ? await Promise.resolve().then(() => censusAt(height)).catch(() => null) : null;
    if (!entries) return { ok: false, status: 503, wait: true, why: `the census at ${height} is not read here` };
    // judged with the record this seat keeps of that federation, and below the tip (kanban #2604): without the config no record stands on its own nominal
    // ONLY THE FEDERATION'S OWN GUARDIAN NODES SIGN FOR IT, to its pinned threshold (kanban #8027, #8028): a census entry says by its own word which
    // guardian it is. No list of them held here: no word, but on regtest
    const listed = !!nodesOf(fidBytes);
    if (!listed && networkOf(networkId) !== 'regtest') return { ok: false, status: 503, wait: true, why: 'no list of that federation\'s guardians is held here' };
    const keys = await keysFor(fid), tip = await tipNow();
    const by = (own) => judge(fid, [{ bytes: record, census: entries }], { inviteFederationId, keys, tip, net: networkId, ownBand: false, own })[0];
    const v = by(true);
    if (v.ok) return { ok: true, record: v.record };
    // signed to the threshold by others than its guardians, or by too few of them: that is not "no", it is "cannot say"
    if (listed && (v.short || by(false).ok)) return { ok: false, status: 409, wait: true, why: `its own guardians did not sign that record to the threshold: ${v.why}` };
    return { ok: false, status: 409, why: `that record does not stand: ${v.why}` };
  }
  // ---- WHAT A HANDED PROOF MUST CARRY BEFORE IT IS KEPT (kanban #6571): it is kept 180 days, so nothing a stranger made up may be in it. The record
  // stands (recordStands), and here: every signature row behind it, the output it names, and the signatures of what it claims.
  const signed = (sig, msg, key) => { try { return schnorr.verify(sig, msg, key); } catch { return false; } };
  const seatsFor = async (recordBytes) => {
    const at = await Promise.resolve().then(() => censusAt(splitSignedRecord(recordBytes).record.height)).catch(() => null), b = basis();
    return [...(at || []), ...((b && b.ok && b.census.entries) || [])].map((e) => e.pubkey).filter(Boolean);
  };
  /** Every signature row of the record is over it, of a census seat or a guardian it lists, each once. */
  async function rowsStand(recordBytes) {
    const x = splitSignedRecord(recordBytes), id = federationRecordId(x.record), seen = new Set();
    const known = new Set([...(await seatsFor(recordBytes)), ...x.record.guardians.map((g) => g.nodePubkey)].map((k) => toHex(k)));
    return x.signatures.every((r) => { const k = toHex(r.nodePubkey); if (!known.has(k) || seen.has(k)) return false; seen.add(k); return signed(r.signature, id, r.nodePubkey); });
  }
  /** Every halt observation is signed by a census seat (a guardian's by that guardian), none twice. */
  async function observationsStand(record, recordBytes, observations, guardianObservations = []) {
    const seats = new Set((await seatsFor(recordBytes)).map((k) => toHex(k))), seen = new Set();
    const node = new Map(record.guardians.map((g) => [toHex(g.peerKey), g.nodePubkey]));
    const one = (id, who, sig, key) => { const k = `${who}:${toHex(id)}`; if (seen.has(k)) return false; seen.add(k); return signed(sig, id, key); };
    try {
      return observations.every((o) => seats.has(toHex(o.observer)) && one(haltObservationId(o), toHex(o.observer), o.signature, o.observer))
        && guardianObservations.every((o) => node.has(toHex(o.guardian)) && one(guardianHaltObservationId(o), toHex(o.guardian), o.signature, node.get(toHex(o.guardian))));
    } catch { return false; }
  }
  /** `txid:vout` as a bond output of that node, spent or not, on this seat's chain now or at the record's height. null: not read here. */
  async function bondKnown(recordBytes, nodePubkey, txid, vout) {
    if (typeof bondsAt !== 'function' || typeof chainTip !== 'function') return null;
    const hex = (x) => (typeof x === 'string' ? x.toLowerCase() : toHex(x)), node = toHex(nodePubkey), want = toHex(txid);
    let read = false;
    for (const height of [splitSignedRecord(recordBytes).record.height, null]) {
      const bonds = await Promise.resolve().then(async () => bondsAt(height ?? Number(await chainTip()))).catch(() => null);
      if (!Array.isArray(bonds)) continue;
      read = true;
      if (bonds.some((b) => hex(b.pubkey || (b.advert && b.advert.nodePubkey) || '') === node && hex(b.txid) === want && b.vout === vout)) return true;
    }
    return read ? false : null;
  }
  /** The refusal of a proof for its record's rows or its output, or null. */
  async function proofRefusal(p) {
    if (!(await rowsStand(p.record))) return { ok: false, status: 409, why: 'that record carries a signature row that does not stand' };
    const known = await bondKnown(p.record, p.nodePubkey, p.txid, p.vout);
    if (known === null) return { ok: false, status: 503, wait: true, why: 'this seat reads no bonds from its chain yet' };
    return known ? null : { ok: false, status: 409, why: 'that proof names no bond output of that node' };
  }
  // a theft's sessions are verified by a tool run: one at a time, a few waiting - past that the sender asks again
  let sessionChecks = Promise.resolve(), sessionChecksWaiting = 0;
  async function sessionsOfProof(p) {
    if (sessionChecksWaiting >= 8) return null;
    sessionChecksWaiting++;
    const run = sessionChecks.then(() => verifySessions(theftVerifyInput(p))).catch(() => undefined);
    sessionChecks = run;
    try { return await run; } finally { sessionChecksWaiting--; }
  }
  // THE ACCUSED SAYS IT TOO (kanban #8028): a record is its signers' word on who its guardians are
  const UNNAMED = 'the accused does not name that federation with that guardian key in its own advert';
  const rowKey = (record, node) => ((record && record.guardians) || []).find((g) => toHex(g.nodePubkey) === toHex(node))?.peerKey;
  const THEFT_UNPROVEN = 'this node judges no theft proof yet: the keys it was verified with are not compared by a proven way';
  const theftOff = () => !theftKeysProven && networkOf(networkId) !== 'regtest';
  /** Named in the accused's advert at one of `heights` (null: now). NEVER a height the filer chose, such as that of the record in his proof (kanban #8028). */
  async function namesItself(p, record, heights) {
    for (const height of heights) {
      const bonds = await Promise.resolve().then(async () => bondsAt(height ?? Number(await chainTip()))).catch(() => null);
      if (namesGuardian(bonds, p.nodePubkey, p.federationId, rowKey(record, p.nodePubkey))) return true;
    }
    return false;
  }
  /** For a theft: now, or at the newest record THIS seat holds and that stands, so that a thief who edits his advert afterwards stays named. */
  async function theftHeights(fid, inviteFederationId) {
    const k = kept.get(fid);
    return k && k.bytes && (await recordStands(k.bytes, inviteFederationId)).ok ? [null, Number(k.height)] : [null];
  }
  /** A THEFT'S PROOF HANDED TO THIS SEAT (PUT /slash/<id>): kept when the bytes hash to that id, the record in them stands here, is the proof's federation's, and seats the node. */
  async function takeTheftProof(id, bytes, inviteFederationId) {
    let p;
    try { if (toHex(theftProofId(bytes)) !== id) return { ok: false, status: 409, why: 'those bytes are not the proof that hash names' }; p = decodeTheftProof(bytes); } catch (e) { return { ok: false, status: 400, why: e.message }; }
    if (theftOff()) return { ok: false, status: 409, why: THEFT_UNPROVEN };
    const st = await recordStands(p.record, inviteFederationId);
    if (!st.ok) return st;
    if (toHex(st.record.federationId) !== toHex(p.federationId)) return { ok: false, status: 409, why: 'that record is another federation\'s' };
    if (!theftTakes(st.record).some((k) => toHex(k) === toHex(p.nodePubkey))) return { ok: false, status: 409, why: 'that record does not seat that node as a guardian' };
    const refusal = await proofRefusal(p);
    if (refusal) return refusal;
    if (!(await namesItself(p, st.record, await theftHeights(toHex(p.federationId), inviteFederationId)))) return { ok: false, status: 409, why: UNNAMED };
    // the sessions against the federation's own keys (kanban #6571): what the mark says of them is judged later (theftVerdict)
    const v = await sessionsOfProof(p);
    if (!v) return { ok: false, status: 503, wait: true, why: 'this seat cannot verify signed sessions now' };
    if (v.federationMatches !== true || (v.unverified || []).length || v.sessions !== p.sessions.length || v.verified !== p.sessions.length)
      return { ok: false, status: 409, why: 'the sessions of that proof do not verify for that federation' };
    // and verified with the federation's own keys, not only with those of the config in the proof (kanban #8028)
    const own = await keysFor(toHex(p.federationId)), other = ownKeysRefusal(v, own);
    if (other) return own ? { ok: false, status: 409, why: other } : { ok: false, status: 503, wait: true, why: other };
    keptProof(id, bytes);
    return { ok: true, status: 201 };
  }
  /**
   * THIS SEAT'S OWN WORD ON A THEFT'S PROOF (kanban #1093 part 2, ruling #1109 X: the bytes are judged, never a live read nor this seat's alarm book). The record in it on this seat's census, the
   * node seated by it and by the newest record held here, the output that node's unspent template-3 bond output on this seat's chain, an unbacked spend 6 deep here and spending the reserve
   * outpoint, and the signed sessions re-verified by this seat's own verifier (`verifySessions`). Undefined where this seat cannot say yet (no census, no verifier, the spend not deep enough),
   * so a hold's return is never taken on a guess. `beforeHeight` where the bond was started already: the output is read at the block before the start. Answers { verdict, why }.
   */
  async function theftVerdict(bytes, inviteFederationId, beforeHeight = null) {
    let p; try { p = decodeTheftProof(bytes); } catch (e) { return { verdict: false, why: `that is no proof of a theft: ${e.message}` }; }
    if (theftOff()) return { verdict: undefined, why: THEFT_UNPROVEN };
    const st = await recordStands(p.record, inviteFederationId);
    if (!st.ok) return { verdict: st.wait ? undefined : false, why: st.why };
    if (typeof bondsAt !== 'function' || typeof chainTip !== 'function') return { verdict: undefined, why: 'this seat reads no census from its chain' };
    const at = beforeHeight === null ? Number(await chainTip()) : beforeHeight;
    const bonds = await Promise.resolve().then(() => bondsAt(at)).catch(() => null);
    if (!Array.isArray(bonds)) return { verdict: undefined, why: `the bonds at ${at} are not read here` };
    const base = { record: st.record, newest: newestHeld(toHex(p.federationId)), proof: p, bonds, atHeight: at };
    // the cheap checks first: a record or an output that does not stand needs no verifier
    const pre = theftSlashStands({ ...base, shown: { ok: true, why: '' }, spend: { ok: true } });
    if (pre.verdict !== true) return { verdict: pre.verdict, why: pre.why };
    if (!(await namesItself(p, st.record, await theftHeights(toHex(p.federationId), inviteFederationId)))) return { verdict: undefined, why: UNNAMED };
    let spend = null, spendHeight = null;
    if (p.mark.kind === 'unbacked-spend') {
      let conf = null; try { conf = await txConfirmations(toHex(p.mark.spendTxid)); } catch { conf = null; }
      spend = spendStands(p, { confirmations: Number.isInteger(conf) ? conf : null });
      if (Number.isInteger(conf)) spendHeight = Number(await chainTip()) - conf + 1;
    }
    let shown;
    if (!spend || spend.ok) {
      let v; try { v = await verifySessions(theftVerifyInput(p)); } catch { v = undefined; }
      // other keys than the federation's own, or none to compare with: no word, neither way (kanban #8028)
      if (v && v.federationMatches === true) { const other = ownKeysRefusal(v, await keysFor(toHex(p.federationId))); if (other) return { verdict: undefined, why: other }; }
      shown = v === undefined || v === null ? undefined : sessionsShowMark(p, v, { spendHeight });
    }
    const got = theftSlashStands({ ...base, shown, spend });
    return { verdict: got.verdict, why: got.why };
  }
  /** A BOUND PROOF HANDED TO THIS SEAT (PUT /slash/<id>, kanban #1269): kept when the bytes hash to that id, the record in them stands here, is the proof's federation's, and seats the node. */
  async function takeBoundProof(id, bytes, inviteFederationId) {
    let p;
    try { if (toHex(boundProofId(bytes)) !== id) return { ok: false, status: 409, why: 'those bytes are not the proof that hash names' }; p = decodeBoundProof(bytes); } catch (e) { return { ok: false, status: 400, why: e.message }; }
    const st = await recordStands(p.record, inviteFederationId);
    if (!st.ok) return st;
    if (toHex(st.record.federationId) !== toHex(p.federationId)) return { ok: false, status: 409, why: 'that record is another federation\'s' };
    if (!theftTakes(st.record).some((k) => toHex(k) === toHex(p.nodePubkey))) return { ok: false, status: 409, why: 'that record does not seat that node as a guardian' };
    // THE COPY AND THE HALT ARE SIGNED BEFORE THE BYTES ARE KEPT (kanban #6571), as for a halt's abandonment (#4827); a later session is weighed in boundVerdict
    if (toHex(p.copy.signer) !== toHex(p.nodePubkey) || !spentSetStands(p.copy, { record: st.record, verify: signed }).ok) return { ok: false, status: 409, why: 'the copy is not the signed word of that guardian' };
    const seats = (() => { const b = basis(); return b && b.ok ? (b.census.entries || []).map((e) => e.pubkey).filter(Boolean) : []; })();
    if (!seats.length || !Number.isInteger(abandonBlocks)) return { ok: false, status: 503, wait: true, why: 'this seat holds no census to weigh the halt observations on' };
    if (p.observations.length > 2 * seats.length + 8) return { ok: false, status: 413, why: 'more halt observations than the census seats sign' };
    const halt = haltProof(p.observations, { record: st.record, censusSeats: seats, abandonBlocks, verify: signed });
    if (!halt.ok) return { ok: false, status: 409, why: `no halt proven: ${halt.why}` };
    if (!(await observationsStand(st.record, p.record, p.observations))) return { ok: false, status: 409, why: 'an observation in that proof is not a census seat\'s signed word' };
    const refusal = await proofRefusal(p);
    if (refusal) return refusal;
    keptProof(id, bytes);
    return { ok: true, status: 201 };
  }
  /**
   * THIS SEAT'S OWN WORD ON A BOUND PROOF (kanban #1269, §5A.3, RULED #1262): the record in it on this seat's census, the copy the accused signed, a halt proof made of the observations on this
   * seat's census seats and voided by any later session this seat knows of (`laterSessionOf(fid)`, kanban #4649), the copy above its bound, and the accused's template-3
   * output on this seat's chain. Undefined where this seat cannot say yet (no census, no bonds read).
   */
  async function boundVerdict(bytes, inviteFederationId, beforeHeight = null, laterSessionOf = () => null) {
    let p; try { p = decodeBoundProof(bytes); } catch (e) { return { verdict: false, why: `that is no proof of a copy above the halt's bound: ${e.message}` }; }
    const st = await recordStands(p.record, inviteFederationId);
    if (!st.ok) return { verdict: st.wait ? undefined : false, why: st.why };
    if (typeof bondsAt !== 'function' || typeof chainTip !== 'function' || !Number.isInteger(abandonBlocks)) return { verdict: undefined, why: 'this seat reads no census from its chain' };
    const at = beforeHeight === null ? Number(await chainTip()) : beforeHeight;
    const bonds = await Promise.resolve().then(() => bondsAt(at)).catch(() => null);
    if (!Array.isArray(bonds)) return { verdict: undefined, why: `the bonds at ${at} are not read here` };
    const seats = (() => { const b = basis(); return b.ok ? (b.census.entries || []).map((e) => e.pubkey).filter(Boolean) : []; })();
    if (!seats.length) return { verdict: undefined, why: 'this seat holds no census to weigh the halt observations on' };
    // A STALL THE FEDERATION WENT ON FROM IS NO HALT TO SLASH ON (kanban #4649): the filer picks the observations, so a recovered stall at session 10 made an honest
    // guardian's copy at session 40 'above the bound'. Like haltAbandonedVerdict, any later session this seat saw (`laterSessionOf(fid)`, halts.seen) voids the halt
    let later = null; try { later = laterSessionOf(toHex(p.federationId)); } catch { later = null; }
    const got = boundSlashStands({ record: st.record, proof: p, verify: (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } }, censusSeats: seats, abandonBlocks,
      laterSession: Number.isInteger(later) ? later : null, bonds, atHeight: at });
    return { verdict: got.verdict, why: got.why };
  }
  /**
   * THE SLASHES A PROVEN HALT FILES (§23A.5 step 3, RULED 2026-11-28 on kanban #3901 Q2): `cases` [{ federation, halt, observations, guardianObservations }]
   * (halts.js proofOf, observationsOf, the guardians' kept ones) - for every guardian of the newest kept record the halt proof names ABANDONED, each output of its
   * node left from before the halt height, read off the census at the shared basis height, under its HaltAbandonedProof (the record, the observations), kept
   * under its hash for anyone to fetch. Template 3 only: the census key's holders start it. Answers [{ federation, node, peer, proof, session, since, txid, vout, sats, template }].
   */
  async function haltAbandonedSlashes(cases = []) {
    if (!cases.length || !Number.isInteger(abandonedFrom)) return [];
    const h = await bondsAtBasis();
    if (h === null) return [];
    let tip = null; try { tip = Number(await chainTip()); } catch { tip = null; }
    const out = [];
    for (const { federation, halt, observations, guardianObservations } of cases) {
      const k = kept.get(String(federation).toLowerCase());
      if (!k || !k.record || !k.bytes || !halt || !(observations || []).length || halt.haltHeight < abandonedFrom) continue;
      // NOT BEFORE THE GUARDIANS HAD THEIR TIME TO SIGN (haltSlashDue): who is slashed is read from their own signed observations
      if (!haltSlashDue({ tip, haltHeight: halt.haltHeight, abandonBlocks })) continue;
      for (const peer of halt.abandoned || []) {
        const g = (k.record.guardians || []).find((x) => toHex(x.peerKey) === toHex(peer));
        if (!g) continue;
        for (const o of outputsLeft(bondsRead.get(h), g.nodePubkey, halt.haltHeight)) {
          if (!startsByCensusKey(o.template)) continue;
          const name = `halt:${federation}:${toHex(halt.id)}:${o.txid}:${o.vout}`;
          if (!proofListed.has(name)) {
            const proof = encodeHaltAbandonedProof({ federationId: fromHex(federation), nodePubkey: g.nodePubkey, txid: fromHex(o.txid), vout: o.vout, record: k.bytes,
              observations, guardianObservations: guardianObservations || [] }), made = toHex(haltAbandonedProofId(proof));
            proofListed.set(name, made); keptProof(made, proof);
          }
          out.push({ federation, node: toHex(g.nodePubkey), peer: toHex(peer), proof: proofListed.get(name), session: halt.session, since: halt.haltHeight, recordHeight: k.height,
            txid: o.txid, vout: o.vout, sats: String(o.sats), template: o.template });
        }
      }
    }
    return out;
  }
  /** The newest record this seat holds of a federation, with its height, or null. */
  const newestHeld = (fid) => { const held = kept.get(fid); return held && held.record ? { ...held.record, height: held.height } : null; };
  /** Every record this seat holds of a federation, the stored history read in. */
  const recordsHeld = (fid) => { const now = newestHeld(fid), m = historyOf(fid); return [...(m ? m.values() : []), ...(now ? [now] : [])]; };
  /** A HALT'S ABANDONMENT PROOF HANDED TO THIS SEAT (PUT /slash/<id>, kanban #3901): kept when the bytes hash to that id, the record in them stands here, is the proof's federation's, and seats the node. */
  async function takeHaltAbandonedProof(id, bytes, inviteFederationId) {
    let p;
    try { if (toHex(haltAbandonedProofId(bytes)) !== id) return { ok: false, status: 409, why: 'those bytes are not the proof that hash names' }; p = decodeHaltAbandonedProof(bytes); } catch (e) { return { ok: false, status: 400, why: e.message }; }
    const st = await recordStands(p.record, inviteFederationId);
    if (!st.ok) return st;
    if (toHex(st.record.federationId) !== toHex(p.federationId)) return { ok: false, status: 409, why: 'that record is another federation\'s' };
    // THE OBSERVATIONS ARE VERIFIED BEFORE THE BYTES ARE KEPT (kanban #4827, audit wf20 e0-longrun-custody 2): any federation's public record
    // seating the node was enough, so a stranger wrapped it with made-up observations and txid:vout into any number of distinct ids, each up to
    // the body limit, all relayed under the 'transcript' tally until honest transcripts got 507 (#1532/#1816 again). Now the observations, at
    // most two per census seat and two per guardian, must make a halt proof on this seat's census seats that names that guardian ABANDONED,
    // at or above the abandoned-slash height - what no stranger can sign. A later session still voids it in haltAbandonedVerdict, not here
    const seats = (() => { const b = basis(); return b && b.ok ? (b.census.entries || []).map((e) => e.pubkey).filter(Boolean) : []; })();
    if (!seats.length || !Number.isInteger(abandonBlocks)) return { ok: false, status: 503, wait: true, why: 'this seat holds no census to weigh the halt observations on' };
    if (p.observations.length > 2 * seats.length + 8 || p.guardianObservations.length > 2 * (st.record.guardians || []).length + 8)
      return { ok: false, status: 413, why: 'more halt observations than the census seats and the guardians sign' };
    const read = (record) => haltProof(p.observations, { record, censusSeats: seats, abandonBlocks, verify: (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } },
      guardianObservations: p.guardianObservations });
    let halt = read(st.record);
    if (!halt.ok) return { ok: false, status: 409, why: `no halt proven: ${halt.why}` };
    // whose guardian it was, by the records held here as in the verdict below (kanban #7448)
    const of = recordOfAccused({ records: [...recordsHeld(toHex(p.federationId)), st.record], nodePubkey: p.nodePubkey, windowStart: halt.haltHeight - abandonBlocks });
    if (!of.record) return { ok: false, status: 409, why: of.why };
    if (of.record !== st.record) halt = read(of.record);
    const seat = of.record.guardians.find((g) => toHex(g.nodePubkey) === toHex(p.nodePubkey));
    if (!halt.abandoned.some((k) => toHex(k) === toHex(seat.peerKey))) return { ok: false, status: 409, why: 'the halt proof does not name that guardian ABANDONED' };
    if (!Number.isInteger(abandonedFrom) || halt.haltHeight < abandonedFrom) return { ok: false, status: 409, why: `a halt at ${halt.haltHeight} is below this network's abandoned-slash height` };
    // and nothing beside what made it (kanban #6571)
    if (!(await observationsStand(st.record, p.record, p.observations, p.guardianObservations))) return { ok: false, status: 409, why: 'an observation in that proof is not a signed word of a seat or a guardian' };
    const refusal = await proofRefusal(p);
    if (refusal) return refusal;
    if (!(await namesItself(p, of.record, [halt.haltHeight - abandonBlocks]))) return { ok: false, status: 409, why: UNNAMED };
    keptProof(id, bytes);
    return { ok: true, status: 201 };
  }
  /**
   * THIS SEAT'S OWN WORD ON A HALT'S ABANDONMENT PROOF (kanban #3901, RULED Q2): the record in it on this seat's census, a halt proof made of its observations on this seat's
   * census seats and voided by any later session this seat knows of (`laterSessionOf(fid)`), the accused named ABANDONED by it, and the accused's template-3 output
   * left from before the halt height on this seat's chain. Undefined where this seat cannot say yet. Answers { verdict, why }.
   */
  async function haltAbandonedVerdict(bytes, inviteFederationId, beforeHeight = null, laterSessionOf = () => null, guardianObservationsOf = null) {
    let p; try { p = decodeHaltAbandonedProof(bytes); } catch (e) { return { verdict: false, why: `that is no proof of a guardian a halt left abandoned: ${e.message}` }; }
    const st = await recordStands(p.record, inviteFederationId);
    if (!st.ok) return { verdict: st.wait ? undefined : false, why: st.why };
    if (typeof bondsAt !== 'function' || typeof chainTip !== 'function' || !Number.isInteger(abandonBlocks)) return { verdict: undefined, why: 'this seat reads no census from its chain' };
    const at = beforeHeight === null ? Number(await chainTip()) : beforeHeight;
    const bonds = await Promise.resolve().then(() => bondsAt(at)).catch(() => null);
    if (!Array.isArray(bonds)) return { verdict: undefined, why: `the bonds at ${at} are not read here` };
    const seats = (() => { const b = basis(); return b.ok ? (b.census.entries || []).map((e) => e.pubkey).filter(Boolean) : []; })();
    if (!seats.length) return { verdict: undefined, why: 'this seat holds no census to weigh the halt observations on' };
    let later = null; try { later = laterSessionOf(toHex(p.federationId)); } catch { later = null; }
    // THIS SEAT'S OWN GUARDIAN OBSERVATIONS COUNT, AND ONLY ONCE THE GUARDIANS HAD THEIR TIME (kanban #4605): the filer picked which guardians' signatures
    // went in, and only the filer held itself to haltSlashDue. A seat that keeps no guardian observations cannot say who answered: undefined, never true
    if (typeof guardianObservationsOf !== 'function') return { verdict: undefined, why: 'this seat keeps no guardian halt observations to weigh the proof against' };
    let mine; try { mine = guardianObservationsOf(toHex(p.federationId)); } catch { mine = null; }
    if (!Array.isArray(mine)) return { verdict: undefined, why: 'this seat cannot read its guardian halt observations yet' };
    // WHO LEFT THE FEDERATION IS SAID BY THE RECORDS HELD HERE (kanban #7448), not by the one the filer packed: a seat that holds none cannot say
    const held = recordsHeld(toHex(p.federationId));
    if (!held.length) return { verdict: undefined, why: 'this seat holds no record of that federation to read its departures from' };
    const got = haltAbandonedSlashStands({ record: st.record, held, proof: p, verify: (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } }, censusSeats: seats, abandonBlocks,
      laterSession: Number.isInteger(later) ? later : null, bonds, from: abandonedFrom, guardianObservations: mine });
    if (got.verdict === true && !haltSlashDue({ tip: at, haltHeight: got.halt.haltHeight, abandonBlocks }))
      return { verdict: undefined, why: `the guardians have until ${got.halt.haltHeight + 2 * abandonBlocks} to sign their halt observations (height ${at} here)` };
    if (got.verdict === true) {
      const of = recordOfAccused({ records: [...held, st.record], nodePubkey: p.nodePubkey, windowStart: got.halt.haltHeight - abandonBlocks });
      if (!(await namesItself(p, of.record, [got.halt.haltHeight - abandonBlocks]))) return { verdict: undefined, why: UNNAMED };
    }
    return { verdict: got.verdict, why: got.why };
  }
  const proofListed = new Map();             // the output and the row -> the hash this seat lists it under
  const proofsHeld = new Map();              // id hex -> bytes, what no store keeps; with a store only so each is written once
  // kanban #4832: a proof memoized as written whose row the store no longer has (pruned past its horizon) is written again, not taken for held
  const keptProof = (id, bytes) => { if (proofsHeld.has(id) && (proofsHeld.get(id) !== true || !proofOf || proofOf(id))) return; proofsHeld.set(id, keepProof ? true : bytes); if (keepProof) { try { keepProof(id, bytes); } catch { proofsHeld.delete(id); } } };
  /** The bytes of an AbandonedProof by its hash, or null. The relay store keeps other things under other ids, and those are no proof of an abandonment. */
  const abandonedProof = (id) => {
    const held = proofsHeld.get(id), bytes = held instanceof Uint8Array ? held : proofOf ? proofOf(id) : null;
    try { decodeAbandonedProof(bytes); return bytes; } catch { return null; }
  };

  /**
   * A PROOF HANDED TO THIS SEAT (PUT /slash/<id>): the set hands it to every seat, so that the proof a slash commits to can be fetched from any of them. The bytes are what they hash to. Kept when
   * they hash to that id and the record in them stands on the census at its height, as a mirrored record is checked, is the proof's federation's, and its row names the proof's node and proof_ref.
   * Answers { ok, status, why }.
   */
  async function takeAbandonedProof(id, bytes, inviteFederationId) {
    let p, record, height;
    try { if (toHex(abandonedProofId(bytes)) !== id) return { ok: false, status: 409, why: 'those bytes are not the proof that hash names' }; p = decodeAbandonedProof(bytes); record = p.record; height = splitSignedRecord(record).record.height; } catch (e) { return { ok: false, status: 400, why: e.message }; }
    const entries = typeof censusAt === 'function' ? await Promise.resolve().then(() => censusAt(height)).catch(() => null) : null;
    if (!entries) return { ok: false, status: 503, why: `the census at ${height} is not read here` };
    // judged with the record this seat keeps of that federation, and below the tip (kanban #2604)
    const [v] = judge(toHex(p.federationId), [{ bytes: record, census: entries }], { inviteFederationId, keys: await keysFor(toHex(p.federationId)), tip: await tipNow(), net: networkId, ownBand: false });
    if (!v.ok) return { ok: false, status: 409, why: `that record does not stand: ${v.why}` };
    if (toHex(v.record.federationId) !== toHex(p.federationId)) return { ok: false, status: 409, why: 'that record is another federation\'s' };
    if (!abandonedRows(v.record, abandonedFrom).some((r) => toHex(r.nodePubkey) === toHex(p.nodePubkey) && toHex(r.proofRef) === toHex(p.proofRef))) return { ok: false, status: 409, why: 'that record has no such ABANDONED row' };
    const said = await abandonedVerdict(bytes, inviteFederationId);
    if (said.verdict !== true && !said.ended) return { ok: false, status: said.unread ? 503 : 409, why: said.why };
    const refusal = await proofRefusal(p);
    if (refusal) return refusal;
    keptProof(id, bytes);
    return { ok: true, status: 201 };
  }

  /**
   * THIS SEAT'S OWN WORD ON AN ABANDONMENT'S PROOF (§23A.5, 5A.3B, kanban #1065): the record in it on the census at its height, the row and the output on this seat's chain, as the arbitration set judges one.
   * `beforeHeight` where the bond was started already: the output is read at the block before the start, since a started output is no output left. Answers { verdict: true | false | undefined, why }.
   */
  async function abandonedVerdict(bytes, inviteFederationId, beforeHeight = null) {
    let p, height;
    try { p = decodeAbandonedProof(bytes); height = splitSignedRecord(p.record).record.height; } catch (e) { return { verdict: false, why: `that is no proof of an abandonment: ${e.message}` }; }
    if (typeof censusAt !== 'function' || typeof bondsAt !== 'function' || typeof chainTip !== 'function') return { verdict: undefined, unread: true, why: 'this seat reads no census from its chain' };
    const entries = await Promise.resolve().then(() => censusAt(height)).catch(() => null);
    if (!entries) return { verdict: undefined, unread: true, why: `the census at ${height} is not read here` };
    const at = beforeHeight === null ? Number(await chainTip()) : beforeHeight;
    const bonds = await Promise.resolve().then(() => bondsAt(at)).catch(() => null);
    if (!Array.isArray(bonds)) return { verdict: undefined, unread: true, why: `the bonds at ${at} are not read here` };
    const v = judgeAbandoned({ proofBytes: bytes, census: entries, bonds, networkId, inviteFederationId, from: abandonedFrom, guardianKeys: await keysFor(toHex(p.federationId)), nodesOf });
    return { verdict: v.slashed, why: v.why, ...(v.ended ? { ended: true } : {}) };
  }

  /**
   * WHO CONFIRMS A PREDECESSOR (kanban #8454): a succession seats the old federation's seated guardians first (founding.js, SEATED FIRST), so a genuine
   * predecessor's record carries the signatures of f + 1 of the successor's own guardians - at least one honest one, who read the reserve
   * itself. A record that only lists them, or that up to f of them signed, is a stranger's word: it is passed over as if it were not there. A
   * listed federation's record is kept only to its pinned threshold (#8022) and needs no more.
   */
  const confirmersOf = (rows) => ({ nodes: new Set(rows.map((g) => toHex(g.nodePubkey))), need: rows.length - thresholdOf(rows.length) + 1 });
  const signedOnce = new WeakMap();          // record -> Map(node hex -> whether its signature on that record is good): each is checked once
  function confirmedBy(predFid, rec, bytes, { nodes, need }) {
    if (nodesOf(bytesOfId(predFid))) return true;
    try {
      const s = splitSignedRecord(bytes), by = new Set();
      if (!signedOnce.has(rec)) signedOnce.set(rec, new Map());
      const seen = signedOnce.get(rec);
      let id = null;
      for (const sig of s.signatures) {
        const k = toHex(sig.nodePubkey);
        if (!nodes.has(k)) continue;
        if (!seen.has(k)) { let good = false; try { good = schnorr.verify(sig.signature, id || (id = federationRecordId(s.record)), sig.nodePubkey); } catch { /* not a signature */ } seen.set(k, good); }
        if (seen.get(k)) by.add(k);
      }
      return by.size >= need;
    } catch { return false; }
  }
  /** The newest confirmed record of `predFid` at or below `height` (recordAt, a stranger's record passed over), or null. */
  function confirmedAt(predFid, height, mine) {
    recordAt(predFid, height);   // the stored history is read in
    const m = history.get(String(predFid).toLowerCase());
    for (const h of m ? [...m.keys()].filter((x) => x <= Number(height)).sort((x, y) => y - x) : []) {
      const rec = m.get(h);
      if (rec.__hex && confirmedBy(predFid, rec, fromHex(rec.__hex), mine)) return rec;
    }
    return null;
  }

  /** The body for one federation from a basis, with `gone` - the guardians whose nodes said they are leaving. */
  // A CONSENT TO RETIRE IS ONE MORE BODY, NOT THE ONLY ONE (kanban #1665, state audit 2026-11-12): `retire` false builds the plain body
  // a seat whose owner consented also signs, so three consents of the five needed no longer leave every body short of a threshold
  function bodyFor(b, federationId, gone = [], reserveSats = 0n, eps = null, was = null, player = null, keys = null, retire = true) {
    const fid = toHex(federationId);
    const invite = inviteFor(fid);
    if (!invite) return { ok: false, why: 'this seat names no invite for that federation' };
    const guardians = withConfigEndpoints(guardiansAt(b, federationId, keys), eps, toHex);
    if (!guardians.length) return { ok: false, why: 'no census node guards that federation' };
    const succ = successorOf(fid);
    const spent = spentGuardians(b, federationId);
    const rows = [...guardians, ...spent.map((x) => x.row)];
    const lock = lockOn(b) ? { drainBlocks: bondLock.drainBlocks, bondMinGuardian: bondLock.bondMinGuardian } : null;
    // ITS PREDECESSOR, WHILE NOT CLOSED (§23A.6 RULED 2026-11-07, kanban #1298/#1321): the kept record naming this federation its successor - its
    // reserve and its seated guardians, so a bond both name counts once in this cap
    let predecessor = null;
    // (its record in force below this record's height, so every signer reads the same figures)
    // ONLY A CONFIRMED ONE (kanban #8454): a record naming this federation its successor is anybody's word until this federation's own guardians signed it
    const mine = confirmersOf(rows);
    for (const [predFid, k] of kept) {
      if (!k.record || !k.record.successorId || toHex(k.record.successorId) !== String(fid).toLowerCase()) continue;
      if (!confirmedBy(predFid, k.record, k.bytes, mine)) continue;
      const rec = confirmedAt(predFid, b.height - 1, mine) || k.record;
      predecessor = { reserveSats: rec.reserveSats, closed: recordStatusName(rec) === 'CLOSED', nodeKeys: seatedOf(rec).map((key) => toHex(key)) };
      break;
    }
    // A RETIREMENT CLOSES ONLY AN EMPTY FEDERATION (kanban #1980): the owners' consents were checked against an empty audit and reserve 0
    // when given, and are kept for good - money paid in before the next gather (an empty federation has load 0, so new rounds and first
    // deposits go there) would be closed in by a CLOSED record no seat watches, moves or liquidates. The retirement body is built only
    // while the reserve this body names (read from the guardians, checked by every signer against its own reading) is 0; otherwise the
    // normal OPEN body, and the retirement goes on once the federation is empty again
    const retiring = !succ && retiringOf(fid) && BigInt(reserveSats || 0n) === 0n;
    const r = buildFederationRecord({ federationId, networkId: b.networkId || networkId, invite, nominal: rows.length, guardians: rows, gone: [...gone, ...spent.map((x) => x.gone)], height: b.height, reserveSats, bondLock: lock, predecessor,
      ...(succ ? { successorId: fromHex(succ), closed: !!closedOf(fid) } : retire && retiring ? { closed: true } : {}) });   // retiringOf: federation-retire.js; `retire` false: the plain body (kanban #1665)
    // the band read against the players' money when a player reserve is named (§23A.3a: load, the bands ... read it), else the reserve
    if (was !== null) r.capacityBand = recordBand({ reserveSats: player !== null && player !== undefined ? BigInt(player) : reserveSats, exposureCapSats: r.exposureCapSats, was });
    // THE PLAYERS' MONEY (§23A.3a RULED 2026-11-07, kanban #1322): with a band, the reference gateway fee cap and the player reserve named,
    // in the record's order (band, cap, player reserve); none named: the record as before
    if (r.capacityBand !== undefined && player !== null && player !== undefined) { r.gatewayFeeMax = { ...GATEWAY_FEE_MAX_REFERENCE }; r.playerReserveSats = BigInt(player); }
    // THE SUCCESSION'S REASON (§23A.6 RULED 2026-11-07, kanban #1321), after the player reserve: a DRAINING body naming its successor names why
    // its guardians called it, when this seat was told; none told: a guardian-called succession pays no drain shares
    if (r.playerReserveSats !== undefined && succ && r.status === FEDERATION_STATUS.DRAINING) { const why = successionReasonOf(fid); if (why) r.successionReason = why; }
    return { ok: true, record: r, guardians };
  }

  // whether this seat builds a federation's body CLOSED by its owner's consent to retire (no successor named: §23A.6 decides then)
  const retiringHere = (fidHex) => !successorOf(String(fidHex).toLowerCase()) && !!retiringOf(String(fidHex).toLowerCase());
  const epsFor = async (fidHex) => { if (!endpointsOf) return null; try { return await endpointsOf(String(fidHex).toLowerCase()); } catch { return null; } };

  /** THIS SEAT'S SIGNATURE (GET /federation-record): only a guardian of the federation signs, over the body it builds. */
  // THE RESERVE IN THE BODY (§23A.3): the gatherer reads it from the guardians (`reserveOf`, a threshold of them
  // naming one sum) and names it; a seat signs a body naming a reserve only when its own reading is the same
  async function reserveFor(federationIdHex, guardians, named = null, height = null) {
    // kanban #2314: a height whose reserve this seat already signed or kept names that one, and signs no other
    const fixed = reserveFixedAt(federationIdHex, height);
    if (fixed !== null) {
      if (named !== null && BigInt(named) !== fixed) return { ok: false, why: `this seat signed a reserve of ${fixed} sat at height ${height}, not ${named}` };
      return { ok: true, reserveSats: fixed };
    }
    if (!reserveOf) return named === null || BigInt(named) === 0n ? { ok: true, reserveSats: 0n } : { ok: false, why: 'this seat reads no reserve, so it signs none' };
    const r = await reserveOf(federationIdHex, guardians);
    if (!r.ok) return { ok: false, why: `the reserve: ${r.why}` };
    if (named !== null && r.reserveSats !== BigInt(named)) return { ok: false, why: `this seat reads a reserve of ${r.reserveSats} sat, not ${named}` };
    return { ok: true, reserveSats: r.reserveSats };
  }
  // THE PLAYER RESERVE IN THE BODY (kanban #1322): reserve less the gateways' proved e-cash this seat counts. The gatherer names its figure;
  // a seat signs it only on its own same figure (as the reserve); none named: none in the body
  async function playerFor(federationIdHex, reserveSats, named = null, gatherer = false) {
    if (!gatherer && (named === null || named === undefined)) return { ok: true, player: null };
    if (!playerHeldOf) return gatherer ? { ok: true, player: null } : { ok: false, why: 'this seat counts no gateway e-cash, so it signs no player reserve' };
    let h = null; try { h = await playerHeldOf(federationIdHex); } catch (e) { h = { ok: false, why: e.message }; }
    if (!h || !h.ok) return gatherer ? { ok: true, player: null } : { ok: false, why: `the gateways' e-cash: ${(h && h.why) || 'not read'}` };
    const player = playerReserveOf({ reserveSats, gatewayHeldSats: h.sats || [] });
    if (!gatherer && player !== BigInt(named)) return { ok: false, why: `this seat reads a player reserve of ${player} sat, not ${named}` };
    return { ok: true, player };
  }
  async function mySignature(federationIdHex, atHeight = null, reserveNamed = null, { previous = null, inviteFederationId = null, player: playerNamed = null } = {}) {
    await chainReady(atHeight, federationIdHex);
    const b = basisFor(federationIdHex, atHeight);
    if (!b.ok) return b;
    const prior = await wasFor(federationIdHex, b, previous, inviteFederationId);
    if (!prior.ok) return prior;
    const was = prior.was;
    const eps = await epsFor(federationIdHex);
    const keys = await keysFor(federationIdHex);
    const first = bodyFor(b, fromHex(federationIdHex), [], 0n, eps, null, null, keys);
    if (!first.ok) return first;
    // ONLY A GUARDIAN OF THE FEDERATION READS ITS RESERVE FOR A SIGNATURE (kanban #3594): the guardian set does not depend on the reserve,
    // so a seat that does not guard it says so before it dials any guardian - a stranger's GET /federation-record never makes it read one
    if (!first.guardians.some((g) => toHex(g.nodePubkey) === toHex(round.pubkey))) return { ok: false, why: 'this node does not guard that federation' };
    const res = await reserveFor(federationIdHex, first.guardians, reserveNamed, b.height);
    if (!res.ok) return res;
    const pl = await playerFor(federationIdHex, res.reserveSats, playerNamed);
    if (!pl.ok) return pl;
    const built = bodyFor(b, fromHex(federationIdHex), [], res.reserveSats, eps, was, pl.player, keys);
    if (!built.guardians.some((g) => toHex(g.nodePubkey) === toHex(round.pubkey))) return { ok: false, why: 'this node does not guard that federation' };
    fixReserve(federationIdHex, b.height, res.reserveSats);
    const leaving = leavingAtMs() !== null;
    const id = federationRecordId(built.record);
    // kanban #1665: a seat whose owner consented to retire signs the plain body too (`alt`), and its leave statement is over the plain
    // body's id, the one every guardian seat builds whether its owner consented or not
    const open = retiringHere(federationIdHex) ? bodyFor(b, fromHex(federationIdHex), [], res.reserveSats, eps, was, pl.player, keys, false) : built;
    const openId = federationRecordId(open.record);
    return { ok: true, height: b.height, nodePubkey: toHex(round.pubkey), body: toHex(encodeFederationRecord(built.record)),
      signature: toHex(schnorr.sign(id, round.identity.secret)), leaving, leaveSig: toHex(schnorr.sign(leaveMessage(openId, leaving), round.identity.secret)),
      ...(open !== built ? { alt: { body: toHex(encodeFederationRecord(open.record)), signature: toHex(schnorr.sign(openId, round.identity.secret)) } } : {}) };
  }

  /** GATHER: every guardian's signature for the federation; the gone are the ones whose own signed word says leaving. */
  async function gather(federationId, inviteFederationId) {
    const b = basisFor(toHex(federationId));
    if (!b.ok) return b;
    const eps = await epsFor(toHex(federationId));
    const keys = await keysFor(toHex(federationId));
    const first = bodyFor(b, federationId, [], 0n, eps, null, null, keys);
    if (!first.ok) return first;
    // THE RESERVE, read once here and named to every guardian seat, each of which signs only on its own same reading
    const res = await reserveFor(toHex(federationId), first.guardians, null, b.height);
    if (!res.ok) return res;
    const reserveSats = res.reserveSats;
    const prior = await wasFor(toHex(federationId), b, null, inviteFederationId);
    if (!prior.ok) return prior;
    const pl = await playerFor(toHex(federationId), reserveSats, null, true);
    const was = prior.was, handed = (prior.hex ? `&previous=${prior.hex}` : '') + (pl.player !== null ? `&player=${pl.player}` : '');
    // the plain body is never the CLOSED one (kanban #1665): the leave statements are over its id at every guardian seat
    const plain = bodyFor(b, federationId, [], reserveSats, eps, was, pl.player, keys, false);
    const retiring = retiringHere(toHex(federationId));
    const asked = await Promise.all(plain.guardians.map(async (g) => {
      const base = String(g.advertEndpoint || '').replace(/^ws(s?):/, 'http$1:').replace(/(?<!\/)\/+$/, '');
      if (toHex(g.nodePubkey) === toHex(round.pubkey)) return { g, said: await mySignature(toHex(federationId), null, reserveSats, { previous: prior.hex, inviteFederationId, player: pl.player }) };
      if (!base) return { g, said: null };   // kanban #3090/#3093: an endpoint the address book refuses is not dialed
      try { const r = await fetcher(`${base}/federation-record?federation=${toHex(federationId)}&height=${b.height}&reserve=${reserveSats}${handed}`, { signal: AbortSignal.timeout(8000) }); return { g, said: r.ok ? await r.json() : null }; }
      catch { return { g, said: null }; }
    }));
    // WHO SAYS IT IS LEAVING, each by its own key over the plain body's id
    const plainId = federationRecordId(plain.record);
    const gone = [];
    // ... and the statements themselves go along on the second ask (kanban #1157): a guardian seat signs one gone only on its own word
    const left = [];
    for (const { g, said } of asked) {
      if (!said || !said.ok || !said.leaving) continue;
      if (leaveStands(said.leaveSig, plainId, g.nodePubkey)) { gone.push({ peerKey: g.peerKey, sinceHeight: b.height, kind: GONE.DEPARTED, proofRef: plainId }); left.push(leftHex(g.peerKey, said.leaveSig)); }
    }
    // WHO IS PROVEN ABANDONED (§23A.4): 2f + 1 guardians' absence attestations this seat holds, for at least
    // abandon_blocks - gone ABANDONED since the proof's height, under the proof's id; the attestations go along on the second
    // ask, so every guardian seat checks exactly that set
    // AND WHO GAVE NOTICE (§23A.5): a standing departure notice due at this height - DEPARTED from its leave_after, under its id
    // BOTH HELD for one guardian (FEDERATION.md rehearsal 14): "a departure that stops serving before its leave_after"
    // is abandonment (§23A.5) - the proof wins when the absence it attests began before the notice's leave_after
    // AND WHOSE OWNER TOOK IT OUT IN TIME (§23A.5a): DEPARTED from the request's posted_at, before the proof is weighed
    const departed = [];
    const absent = [];
    const emergent = [];
    const seatedBase = seatedOf(plain.record).length, emRanks = emergencyRanks(absences && absences.emergencyFor
      ? plain.guardians.filter((g) => !gone.some((x) => toHex(x.peerKey) === toHex(g.peerKey))).map((g) => absences.emergencyFor(g.nodePubkey)) : []);
    if (absences) for (const g of plain.guardians) {
      if (gone.some((x) => toHex(x.peerKey) === toHex(g.peerKey))) continue;
      const d = Number.isInteger(departureNotice) ? absences.departureFor(plain.record, g.peerKey, departureNotice, b.height) : { ok: false };
      const p = Number.isInteger(abandonBlocks) ? absences.proofFor(plain.record, g.peerKey, abandonBlocks) : { ok: false };
      const em = absences.emergencyFor ? absences.emergencyFor(g.nodePubkey) : null;
      const out = emergencyDeparted(b, g, em, p, em ? { rank: emRanks.get(toHex(g.nodePubkey)) ?? 0, seatedBase, nominal: plain.record.nominal } : null);
      if (out) { gone.push(out); emergent.push(em); continue; }
      // THE BOND'S MATURITY IS A STANDING NOTICE (#1318): absent from its maturity on, the guardian departed on schedule (while the bond lock is on)
      const scheduled = lockOn(b) ? scheduledDeparture({ outputs: g.outputs, departureNotice }) : null;
      const stands = p.ok ? guardianSlashStands({ proof: p, departure: d.ok ? { ok: true, peerKey: g.peerKey, leaveAfterHeight: d.sinceHeight } : null, scheduled }) : null;
      if (stands && stands.ok && stands.slash) { gone.push({ peerKey: g.peerKey, sinceHeight: p.sinceHeight, kind: GONE.ABANDONED, proofRef: p.id }); absent.push(...p.attestations); }
      else if (d.ok) { gone.push({ peerKey: g.peerKey, sinceHeight: d.sinceHeight, kind: GONE.DEPARTED, proofRef: d.id }); departed.push(d.notice); }
      else if (stands && stands.ok && stands.onSchedule) { gone.push({ peerKey: g.peerKey, sinceHeight: p.sinceHeight, kind: GONE.DEPARTED, proofRef: p.id }); absent.push(...p.attestations); }
    }
    // THE BODY WITH THEM GONE, and the signatures over exactly it: a guardian's signature counts for the body it signed,
    // so with anyone gone every seat signs again - the leave statements move the body, and the seat asks once more
    // THE BODIES TRIED (kanban #1665): this seat's own - CLOSED while its owner consents to retire - and then, for a consenting seat, the
    // plain one, which every guardian seat signs (a consenting one as its `alt`): a retirement short of its threshold leaves the federation
    // recorded as it is - a guardian gone is DRAINING - instead of no body ever reaching a threshold. A seat whose owner did not consent
    // tries the plain body only, as before
    const finals = [bodyFor(b, federationId, gone, reserveSats, eps, was, pl.player, keys), ...(retiring ? [bodyFor(b, federationId, gone, reserveSats, eps, was, pl.player, keys, false)] : [])];
    let answers = asked;
    if (gone.length) {
      answers = await Promise.all(plain.guardians.map(async (g) => {
        if (toHex(g.nodePubkey) === toHex(round.pubkey)) return { g, said: signBody(finals[0].record, finals[1] ? finals[1].record : null) };
        const base = String(g.advertEndpoint || '').replace(/^ws(s?):/, 'http$1:').replace(/(?<!\/)\/+$/, '');
        if (!base) return { g, said: null };   // kanban #3090/#3093
        try { const r = await fetcher(`${base}/federation-record?federation=${toHex(federationId)}&height=${b.height}&reserve=${reserveSats}${handed}&gone=${gone.map((x) => toHex(x.peerKey)).join(',')}${absent.length ? `&absent=${absent.map(absenceHex).join(',')}` : ''}${departed.length ? `&departed=${departed.map(departureHex).join(',')}` : ''}${emergent.length ? `&emergency=${emergent.map(emergencyHex).join(',')}` : ''}${left.length ? `&left=${left.join(',')}` : ''}`, { signal: AbortSignal.timeout(8000) }); return { g, said: r.ok ? await r.json() : null }; }
        catch { return { g, said: null }; }
      }));
    }
    let failed = null;
    for (const final of finals) {
      const finalBytes = encodeFederationRecord(final.record);
      const id = federationRecordId(final.record);
      const signatures = [];
      for (const { g, said } of answers) {
        if (!said || !said.ok) continue;
        const over = said.body === toHex(finalBytes) ? said.signature : said.alt && said.alt.body === toHex(finalBytes) ? said.alt.signature : null;
        if (!over) continue;
        let good = false; try { good = schnorr.verify(fromHex(over), id, g.nodePubkey); } catch { good = false; }
        if (good) signatures.push({ nodePubkey: g.nodePubkey, signature: fromHex(over) });
      }
      const signed = joinSignedRecord(finalBytes, signatures);
      const [v] = judge(toHex(federationId), [{ bytes: signed, census: b.census.entries }], { inviteFederationId, keys, tip: await tipNow() });
      if (!v.ok) { failed = failed || { ok: false, why: v.why, signatures: signatures.length, of: plain.guardians.length }; continue; }
      keep(toHex(federationId), signed, v);
      return { ok: true, status: v.status, signers: v.signers, height: v.record.height, gone: gone.length, of: plain.guardians.length };
    }
    return failed;
  }

  /** MIRROR: the newest signed record of `federationId` its guardians' nodes hold, checked against this seat's census `b`. */
  // THE RECORDS BEFORE THE FIRST ANSWER (kanban #1765, state audit 2026-11-12): restore() runs 20 s after start, and until then a seat
  // that held a federation HALTED, CRITICAL or DRAINING answered as if it held no record of it - no draining gate, no liquidation
  // guard on POST /exchange (#1244), GET /federations and /liquidations empty. restoreNow() reads the saved records synchronously,
  // each against its own guardian list (every signature and the threshold, as the restore below falls back to), before the doors
  // open; such a record is provisional, and restore() checks it against the census again at 20 s
  const provisional = new Set();             // federation id hex restored by restoreNow, not yet checked against a census
  function restoreNow(inviteFederationId) {
    if (!store || typeof store.loadNow !== 'function') return { restored: 0 };
    let rows = []; try { rows = store.loadNow() || []; } catch { rows = []; }
    const verify = (s2, m, k) => { try { return schnorr.verify(s2, m, k); } catch { return false; } };
    let restored = 0;
    for (const row of rows) {
      const fid = String(row.federation).toLowerCase();
      if (kept.has(fid)) continue;
      try {
        const bytes = fromHex(String(row.record));
        const r = decodeFederationRecord(splitSignedRecord(bytes).body);
        const own = r.guardians.map((g) => ({ pubkey: g.nodePubkey, advert: { guardianOf: [{ federationId: r.federationId, guardianKey: g.peerKey }] } }));
        const [v] = judge(fid, [{ bytes, census: own }], { inviteFederationId, keys: keysNow(fid), ownBand: false });
        if (v.ok && keep(fid, bytes, v, 'restore')) { provisional.add(fid); restored++; }
      } catch { /* restored at 20 s, or gathered again */ }
    }
    return { restored, of: rows.length };
  }
  async function restore(inviteFederationId) {
    if (!store) return { restored: 0 };
    let rows = []; try { rows = (await store.load()) || []; } catch { rows = []; }
    const verify = (s2, m, k) => { try { return schnorr.verify(s2, m, k); } catch { return false; } };
    let restored = 0;
    for (const r of rows) {
      const fid = String(r.federation).toLowerCase();
      // a record restoreNow read back from its own guardian list is checked against the census here (kanban #1765)
      const recheck = provisional.has(fid) && kept.has(fid) && toHex(kept.get(fid).bytes) === String(r.record).toLowerCase();
      provisional.delete(fid);
      if (kept.has(fid) && !recheck) continue;
      try {
        const bytes = fromHex(String(r.record));
        const h = decodeFederationRecord(splitSignedRecord(bytes).body).height;
        const b = basisFor(fid);
        const keys = await keysFor(fid);
        const tip = await tipNow();
        let v = b && b.ok ? judge(fid, [{ bytes, census: b.census.entries }], { inviteFederationId, keys, tip })[0] : { ok: false };
        if (!v.ok && typeof censusAt === 'function') {
          const entries = await Promise.race([Promise.resolve(censusAt(h)).catch(() => null), new Promise((ok) => setTimeout(() => ok(null), 5000))]);
          if (entries) v = judge(fid, [{ bytes, census: entries }], { inviteFederationId, keys, tip })[0];
        }
        // NO CENSUS YET (2026-10-20: "It is also not reading the federations at all reliably so everything gateway related is never
        // shown" - measured 12:48Z: six test host seats restarted one by one under load 18 held no record for minutes, their chain view not
        // built at the 20 s restore, and gathering asked guardians that had restarted too): a record this seat kept was checked in full
        // when it was kept, so it is read back against its own guardian list - every signature and the threshold checked again, the
        // guardians' bonds not; the next gathering, with the census, checks it in full and replaces it
        if (!v.ok) {
          const r = decodeFederationRecord(splitSignedRecord(bytes).body);
          const own = r.guardians.map((g) => ({ pubkey: g.nodePubkey, advert: { guardianOf: [{ federationId: r.federationId, guardianKey: g.peerKey }] } }));
          v = judge(fid, [{ bytes, census: own }], { inviteFederationId, keys, tip })[0];
        }
        if (v.ok) { keep(fid, bytes, v); restored++; }
      } catch { /* not restored: gathered again */ }
    }
    return { restored, of: rows.length };
  }
  const peerTurns = new Map();               // federation id hex -> passes asked: where its next pass starts in peerSeats()
  // pass: one per gather pass (gatherAll), shared by every federation mirrored in it (kanban #2339) - kept: record height -> its census
  // (one read per height in a pass); byBase: guardian node -> new heights its answers made this pass read
  async function mirror(federationId, b, inviteFederationId, pass = { kept: new Map(), byBase: new Map() }) {
    const fid = toHex(federationId);
    const censusKept = pass.kept;
    let keys = await keysFor(fid);
    const guardians = guardiansAt(b, federationId, keys);
    if (!guardians.length) return { ok: false, why: 'no census node guards that federation' };
    const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
    let best = null; let why = 'none of its guardians holds a record';
    const bases = guardians.map((g) => String(g.advertEndpoint || '').replace(/^ws(s?):/, 'http$1:').replace(/(?<!\/)\/+$/, '')).filter(Boolean);
    const ask = (list) => Promise.all(list.map(async (base) => {
      try {
        const r = await fetcher(`${base}/federations`, { signal: AbortSignal.timeout(8000) });
        if (!r.ok) return;
        const j = await r.json();
        // ONE PEER'S ANSWER IS NOT A LIST OF CHAIN READS (kanban #1818, #2339): a record's height is its own, unsigned word, and censusAt derives
        // a whole census from bitcoind (kept 3 days) - one guardian listing the federation at 2,000 made-up heights cost 2,000 derivations
        // a pass. A record that does not stand against this seat's census goes to the chain only if it first stands against its own
        // guardian list (every signature and the threshold, bonds not: cheap, and junk with no signatures stops here), newest first, at
        // most MIRROR_CENSUS_PER_ANSWER heights from one guardian node in the whole gather pass and MIRROR_CENSUS_PER_PASS in the pass
        const mine = (Array.isArray(j.federations) ? j.federations : []).filter((x) => x && String(x.federation).toLowerCase() === fid).slice(0, MIRROR_ROWS_PER_ANSWER);
        const later = [];
        for (const x of mine) {
          // the row's own record must name this federation, not only its label (kanban #2467, #2503)
          let named = null; try { named = toHex(decodeFederationRecord(splitSignedRecord(fromHex(String(x.record))).body).federationId); } catch { named = null; }
          if (named !== fid) { why = 'a peer listed a record of another federation under this one'; continue; }
          let v; try { v = verifyOwn(fid, fromHex(String(x.record)), { census: b.census.entries, verify, inviteFederationId, bandPoint: bandFrom, guardianKeys: keys }); } catch (e) { v = { ok: false, why: e.message }; }
          if (!v.ok && typeof censusAt === 'function') {
            let rec = null; try { rec = decodeFederationRecord(splitSignedRecord(fromHex(String(x.record))).body); } catch { rec = null; }
            if (rec && Number.isInteger(rec.height) && Array.isArray(rec.guardians)) {
              const own = rec.guardians.map((g) => ({ pubkey: g.nodePubkey, advert: { guardianOf: [{ federationId: rec.federationId, guardianKey: g.peerKey }] } }));
              let self = { ok: false }; try { self = verifyOwn(fid, fromHex(String(x.record)), { census: own, verify, inviteFederationId, bandPoint: bandFrom, guardianKeys: keys }); } catch { self = { ok: false }; }
              if (self.ok) { later.push({ x, h: rec.height }); continue; }
            }
          }
          cand(x, b.census.entries);
        }
        later.sort((p, q) => q.h - p.h);
        for (const { x, h } of later) {
          let v = { ok: false, why: 'its census was not read: too many record heights in one answer' }; let used = null;
          const reads = pass.byBase.get(base) || 0;   // this node's new heights in the whole pass, every federation (kanban #2339)
          if (censusKept.has(h) || (reads < MIRROR_CENSUS_PER_ANSWER && censusKept.size < MIRROR_CENSUS_PER_PASS)) {
            if (!censusKept.has(h)) { censusKept.set(h, Promise.resolve(censusAt(h)).catch(() => null)); pass.byBase.set(base, reads + 1); }
            const entries = await censusKept.get(h);
            used = entries || null;
            if (!entries) v = { ok: false, why: 'no census at that record height' };
          }
          if (used) cand(x, used); else why = v.why;
        }
      } catch { /* the next guardian */ }
    }));
    // EVERY RECORD OF THE FEDERATION THIS MIRROR SEES, JUDGED TOGETHER (kanban #2604): each with the census it stands against
    const cands = [];
    function cand(x, census) { let bytes = null; try { bytes = fromHex(String(x.record)); } catch { return; } noteInvite(fid, bytes); cands.push({ x, bytes, census }); }
    // AND THE RESTRICTIVE RECORD THE PICK WOULD DROP (kanban #2614, feedback #043): a keyless seat with no record of F yet mirrored the genuine
    // 7 of 7 HALTED record and eight strangers' OPEN one (nominal 11) in one pass; the genuine one was refused (it needs 8), the forgery picked,
    // and with nothing kept the #2613 guard had nothing to hold. A refused record signed by its own threshold, more restrictive than the pick and
    // signed by more than f of the larger set (selfConsistentRestrictive), is kept first - with its halt start - and the pick goes beside it
    // A HOLD IS NOT A HALT (kanban #2615, feedback #044): three bonded strangers' own HALTED record (nominal 3, all three signing) passed the
    // #2614 rule beside a genuine 7 of 7 OPEN one, and a keyless seat kept it - halt start, haltOf, GET /liquidations, the draining gate, the
    // exchange's halted check - and kept it after the strangers went silent. A refused restrictive record takes those effects only when its
    // signers reach thresholdOf(the pick's signers): the bar a record of the pick's size clears to stand. The genuine 7 of 7 HALTED one under
    // eight strangers' OPEN (#042/#043) has 7 >= thresholdOf(8) = 6; the three strangers under the genuine 7 of 7 OPEN have 3 < 5. Below the
    // bar it is only HELD: served beside the kept record so the page's restrictive-word hold applies (#2605/#2611), nothing else - and dropped
    // once no one serves it and a newer record is kept
    let restrict = null, hold = null;
    async function settle() {
      best = null; restrict = null; hold = null;
      if (!cands.length) return;
      // the records' invites are known now: a seat that had no keys for the federation asks the trusted fetch before it judges (kanban #2609)
      if (!keys) keys = await keysFor(fid);
      const verdicts = judge(fid, cands.map((c) => ({ bytes: c.bytes, census: c.census })), { inviteFederationId, keys, tip: await tipNow(), census: b.census.entries });
      cands.forEach((c, i) => take(c.x, verdicts[i]));
      if (!keys && best) {
        const r = selfConsistentRestrictive(verdicts, best.v);
        if (r) {
          const it = { bytes: cands[r.index].bytes, v: r.v };
          if (r.v.signers >= thresholdOf(best.v.signers)) restrict = it; else hold = it;
        }
      }
    }
    function take(x, v) {
      if (!v.ok) { why = v.why; return; }
      // the newest; at the same height a CLOSED one (final - see keep), else the better status (kanban #1157: one node serving a worse body
      // at a height others serve better does not set the pick)
      const sameH = best && v.record.height === best.v.record.height;
      if (!best || v.record.height > best.v.record.height || (sameH && v.status === 'CLOSED' && best.v.status !== 'CLOSED')
        || (sameH && best.v.status !== 'CLOSED' && v.status !== 'CLOSED' && (STATUS_RANK[v.status] ?? 0) < (STATUS_RANK[best.v.status] ?? 0))) best = { v, bytes: fromHex(String(x.record)) };
    }
    await ask(bases);
    await settle();
    if (!best) {
      let others = []; try { others = [...new Set((peerSeats() || []).map((u) => String(u).replace(/(?<!\/)\/+$/, '')))].filter((u) => !bases.includes(u)); } catch { others = []; }
      if (others.length) {
        const turn = peerTurns.get(fid) || 0; peerTurns.set(fid, turn + 1);
        const from = (turn * MIRROR_PEERS) % others.length;
        await ask([...others.slice(from), ...others.slice(0, from)].slice(0, MIRROR_PEERS));
        await settle();
        if (!best) why = `${why}, nor ${Math.min(MIRROR_PEERS, others.length)} of the census seats asked`;
      }
    }
    if (!best) return { ok: false, why, mirrored: false };
    if (restrict) keep(fid, restrict.bytes, restrict.v, 'mirror');
    const kept0 = keep(fid, best.bytes, best.v, 'mirror');
    if (hold) holding.set(fid, { bytes: hold.bytes, record: hold.v.record, status: hold.v.status, height: hold.v.record.height, signers: hold.v.signers });
    else if (holding.has(fid)) {
      const h = holding.get(fid), k = kept.get(fid);
      if (!cands.some((c) => toHex(c.bytes) === toHex(h.bytes)) && k && k.height > h.height) holding.delete(fid);
    }
    if (!kept0) { const k = kept.get(fid); return { ok: true, mirrored: false, status: k.status, signers: k.signers, height: k.height, why: recordStep(k, { height: best.v.record.height, status: best.v.status }, 'mirror').why }; }
    return { ok: true, mirrored: true, status: best.v.status, signers: best.v.signers, height: best.v.record.height };
  }

  // THE OWNER'S EMERGENCY DEPARTURE OF A GUARDIAN (§23A.5a, protocol 17): a leave request `d` that stands against the census this record
  // is built on (the node's advertisement names its emergency key, posted at or before the record's height) and arrived before
  // abandon_blocks from the guardian's last seen height (`proof`, the absence attestations held about it, when they make one) is
  // DEPARTED from its posted_at under its id, the bond untouched; a late one changes nothing (the absence is abandonment)
  const emergencyVerify = (sg, m, k) => { try { return schnorr.verify(sg, m, k); } catch { return false; } };
  // FREE ONLY WHILE THE FEDERATION STAYS OPEN (§23A.5a RULED 2026-11-07, kanban #1294/#1320): "A request that takes the federation to CRITICAL or
  // below ... reads as ABANDONED whatever key signed it: the bond pays." `order` { rank, seatedBase, nominal }: this request's place among the
  // body's emergencies (posted_at, then node key), the seated before them, the nominal - it leaves seatedBase - (rank + 1) seated
  function emergencyDeparted(b, g, d, proof, order = null) {
    if (!d || !Number.isInteger(abandonBlocks)) return null;
    const entry = emergencyEntryOf(b.census.entries, g.nodePubkey);
    const st = emergencyDepartureStands(d, { advert: entry && entry.advert, tip: b.height, verify: emergencyVerify });
    if (!st.ok) return null;
    const eff = emergencyDepartureEffect(st, { guardian: true, lastSeenHeight: proof && proof.ok ? proof.sinceHeight : null, abandonBlocks });
    if (!eff.departed) return null;
    // the band it leaves: CRITICAL or HALTED reads ABANDONED (the ruling's "to CRITICAL or below"); OPEN or DRAINING stays a free departure
    const stillOpen = !order || !['CRITICAL', 'HALTED'].includes(statusFor({ nominal: order.nominal, seated: Math.max(0, order.seatedBase - (order.rank + 1)) }).status);
    return { peerKey: g.peerKey, sinceHeight: d.postedAt, kind: stillOpen ? GONE.DEPARTED : GONE.ABANDONED, proofRef: emergencyDepartureId(d) };
  }
  /** The body's emergencies in one order every seat takes: posted_at, then node key. Answers node key hex -> rank. */
  const emergencyRanks = (reqs) => new Map([...reqs].filter(Boolean).sort((x, y) => (Number(x.postedAt) - Number(y.postedAt)) || (toHex(x.nodePubkey) < toHex(y.nodePubkey) ? -1 : 1))
    .map((d, i) => [toHex(d.nodePubkey), i]));

  /** A body this seat builds anyway (with the gone it was told), signed: the second ask of `gather`. */
  // `open`: the plain body too, while this seat's owner consents to retire (kanban #1665), signed as `alt`
  function signBody(record, open = null) {
    const id = federationRecordId(record);
    const alt = open ? { alt: { body: toHex(encodeFederationRecord(open)), signature: toHex(schnorr.sign(federationRecordId(open), round.identity.secret)) } } : {};
    return { ok: true, nodePubkey: toHex(round.pubkey), body: toHex(encodeFederationRecord(record)), signature: toHex(schnorr.sign(id, round.identity.secret)), ...alt };
  }

  /** GET /federation-record with `gone` named: the same body with those peer keys gone, signed - if they are its guardians. */
  // A GUARDIAN IS SIGNED GONE ONLY ON A PROOF THIS SEAT CHECKS (kanban #1157): its own signed leave statement over this seat's plain body
  // (`left`), a standing notice, an emergency request this seat took itself, or 2f + 1 absence attestations for abandon_blocks - never on
  // the gatherer's word alone. And THIS SEAT'S OWN GUARDIAN by a leave statement only while this node is leaving: never by one it does not
  // stand behind now. Its owner's notice or emergency request, and 2f + 1 attestations (a threshold of observers), stand for it as for any
  async function mySignatureWithGone(federationIdHex, goneHex, atHeight = null, reserveNamed = null, absentHex = [], departedHex = [], emergencyHexes = [], { previous = null, inviteFederationId = null, left = [], player: playerNamed = null } = {}) {
    await chainReady(atHeight, federationIdHex);
    const b = basisFor(federationIdHex, atHeight);
    if (!b.ok) return b;
    const prior = await wasFor(federationIdHex, b, previous, inviteFederationId);
    if (!prior.ok) return prior;
    const was = prior.was;
    const eps = await epsFor(federationIdHex);
    const keys = await keysFor(federationIdHex);
    const first = bodyFor(b, fromHex(federationIdHex), [], 0n, eps, null, null, keys);
    if (!first.ok) return first;
    // ONLY A GUARDIAN OF THE FEDERATION READS ITS RESERVE FOR A SIGNATURE (kanban #3594): the guardian set does not depend on the reserve,
    // so a seat that does not guard it says so before it dials any guardian - a stranger's GET /federation-record never makes it read one
    if (!first.guardians.some((g) => toHex(g.nodePubkey) === toHex(round.pubkey))) return { ok: false, why: 'this node does not guard that federation' };
    const res = await reserveFor(federationIdHex, first.guardians, reserveNamed, b.height);
    if (!res.ok) return res;
    const pl = await playerFor(federationIdHex, res.reserveSats, playerNamed);
    if (!pl.ok) return pl;
    // the plain body, never the CLOSED one: the leave statements are over its id (kanban #1665)
    const plain = bodyFor(b, fromHex(federationIdHex), [], res.reserveSats, eps, was, pl.player, keys, false);
    if (!plain.guardians.some((g) => toHex(g.nodePubkey) === toHex(round.pubkey))) return { ok: false, why: 'this node does not guard that federation' };
    fixReserve(federationIdHex, b.height, res.reserveSats);   // kanban #2314
    const listedKeys = new Set(plain.guardians.map((g) => toHex(g.peerKey)));
    if (!goneHex.every((k) => listedKeys.has(k))) return { ok: false, why: 'that names a guardian this federation does not have' };
    const plainId = federationRecordId(plain.record);
    // a peer the attestations handed along are about is ABANDONED - only if they prove it to this seat, on its own record
    let absent; let notices;
    let requests; let statements;
    try { absent = absentHex.map(readAbsenceHex); notices = departedHex.map(readDepartureHex); requests = emergencyHexes.map(readEmergencyHex); statements = (left || []).map(readLeftHex); } catch (e) { return { ok: false, why: e.message }; }
    const me = toHex(round.pubkey);
    const sv = (sg, m, k) => { try { return schnorr.verify(sg, m, k); } catch { return false; } };
    const gone = [];
    const signRanks = emergencyRanks(requests);
    // THIS SEAT'S OWN REQUEST FOR A GUARDIAN (kanban #7143), ranked among the handed ones and those it holds itself; in time against the newest height it was
    // seen at, by the attestations handed along (`p`) or by its own
    const heldRequest = (g) => (absences && absences.emergencyFor ? absences.emergencyFor(g.nodePubkey) : null);
    const heldRanks = emergencyRanks(plain.guardians.filter((x) => goneHex.includes(toHex(x.peerKey)))
      .map((x) => requests.find((d) => toHex(d.nodePubkey) === toHex(x.nodePubkey)) || heldRequest(x)));
    const heldInTime = (g, p) => { const req = heldRequest(g); if (!req) return false;
      const own = absences.proofFor(plain.record, g.peerKey, abandonBlocks);
      const out = emergencyDeparted(b, g, req, own.ok && own.sinceHeight > p.sinceHeight ? own : p, { rank: heldRanks.get(toHex(g.nodePubkey)) ?? 0, seatedBase: seatedOf(plain.record).length, nominal: plain.record.nominal }); return !!out && out.kind === GONE.DEPARTED; };
    for (const g of plain.guardians.filter((x) => goneHex.includes(toHex(x.peerKey)))) {
      // an owner's leave request handed along for this guardian's node (§23A.5a): DEPARTED from its posted_at - only if it stands here
      // and arrived in time against the absence attestations this seat holds itself
      // ... and only one this seat took itself, fresh (emergency.js EMERGENCY_FRESH_BLOCKS): a handed request it never held could be dated back
      const handed = requests.find((d) => toHex(d.nodePubkey) === toHex(g.nodePubkey));
      const mine = handed && absences && absences.emergencyFor ? absences.emergencyFor(g.nodePubkey) : null;
      if (handed && !(mine && mine.postedAt === handed.postedAt)) return { ok: false, why: 'that emergency departure is not one this seat took itself' };
      const req = mine;
      if (req) {
        const own = absences && Number.isInteger(abandonBlocks) ? absences.proofFor(plain.record, g.peerKey, abandonBlocks) : { ok: false };
        const out = emergencyDeparted(b, g, req, own, { rank: signRanks.get(toHex(g.nodePubkey)) ?? 0, seatedBase: seatedOf(plain.record).length, nominal: plain.record.nominal });
        if (!out) return { ok: false, why: 'that emergency departure does not stand here, or came after abandon_blocks' };
        gone.push(out); continue;
      }
      // a notice handed along for this peer: DEPARTED from its leave_after - only if it stands here and is due at this height
      if (notices.some((d) => toHex(d.peerKey) === toHex(g.peerKey))) {
        if (!Number.isInteger(departureNotice)) return { ok: false, why: 'this seat runs no departure_notice clock' };
        // EACH ANCHOR READ ON THIS SEAT'S OWN CHAIN (kanban #2608): the height a handed notice counts from is never the gatherer's word
        const mine = await Promise.all(notices.filter((d) => toHex(d.peerKey) === toHex(g.peerKey))
          .map((d) => (absences && typeof absences.anchorDeparture === 'function' ? absences.anchorDeparture(d) : { ...d, anchor: undefined })));
        const d = dueDeparture(mine, { record: plain.record, peerKey: g.peerKey, departureNotice, height: b.height, verify: sv, gate: absences ? absences.anchorGate ?? null : null });
        if (!d.ok) return { ok: false, why: `that departure does not stand here: ${d.why}` };
        gone.push({ peerKey: g.peerKey, sinceHeight: d.sinceHeight, kind: GONE.DEPARTED, proofRef: d.id }); continue;
      }
      const self = toHex(g.nodePubkey) === me;
      // its own word that it leaves, over exactly the plain body this seat built: DEPARTED from this height, under that body's id
      const said = statements.find((x) => x.peerKey === toHex(g.peerKey));
      if (said) {
        if (!leaveStands(said.signature, plainId, g.nodePubkey)) return { ok: false, why: `the leave statement of guardian ${toHex(g.peerKey).slice(0, 16)} is not its node's signature over this body` };
        if (self && leavingAtMs() === null) return { ok: false, why: 'this node is not leaving: it does not sign itself gone' };
        gone.push({ peerKey: g.peerKey, sinceHeight: b.height, kind: GONE.DEPARTED, proofRef: plainId }); continue;
      }
      const about = absent.filter((a) => toHex(a.peerKey) === toHex(g.peerKey));
      if (!about.length) return { ok: false, why: `guardian ${toHex(g.peerKey).slice(0, 16)} is named gone with no proof: no leave statement, notice, emergency request or absence attestations` };
      if (!Number.isInteger(abandonBlocks)) return { ok: false, why: 'this seat runs no abandon_blocks clock' };
      const p = abandonmentProof(about, { record: plain.record, peerKey: g.peerKey, abandonBlocks, verify: (sg, m, k) => { try { return schnorr.verify(sg, m, k); } catch { return false; } } });
      if (!p.ok) return { ok: false, why: `that abandonment does not stand here: ${p.why}` };
      // AN ABSENCE FROM THE BOND'S MATURITY ON IS A DEPARTURE ON SCHEDULE (#1318), judged here as the gatherer judged it
      const onTime = lockOn(b) ? guardianSlashStands({ proof: p, scheduled: scheduledDeparture({ outputs: g.outputs, departureNotice }) }) : null;
      // NOT SIGNED ABANDONED OVER WHAT THIS SEAT HOLDS ITSELF (kanban #7143): the owner's request in time, or a due notice served out, frees the bond - and the
      // gatherer's leaving it out does not make an absence of it. The seats that hold it sign it DEPARTED when it is handed along
      if (!(onTime && onTime.onSchedule)) {
        if (heldInTime(g, p)) return { ok: false, why: `this seat holds an emergency departure of guardian ${toHex(g.peerKey).slice(0, 16)}, posted in time: it is not signed abandoned` };
        const d = absences && Number.isInteger(departureNotice) ? absences.departureFor(plain.record, g.peerKey, departureNotice, b.height) : { ok: false };
        if (d.ok && !guardianSlashStands({ proof: p, departure: { ok: true, peerKey: g.peerKey, leaveAfterHeight: d.sinceHeight } }).slash)
          return { ok: false, why: `this seat holds a due departure notice of guardian ${toHex(g.peerKey).slice(0, 16)}, served out: it is not signed abandoned` };
      }
      gone.push({ peerKey: g.peerKey, sinceHeight: p.sinceHeight, kind: onTime && onTime.onSchedule ? GONE.DEPARTED : GONE.ABANDONED, proofRef: p.id });
    }
    return signBody(bodyFor(b, fromHex(federationIdHex), gone, res.reserveSats, eps, was, pl.player, keys).record,
      retiringHere(federationIdHex) ? bodyFor(b, fromHex(federationIdHex), gone, res.reserveSats, eps, was, pl.player, keys, false).record : null);
  }

  // one gather pass (gatherAll starts it): kanban #2370 - never two at once, and the public door's no more often than GATHER_FRESH_MS
  const passes = { running: null, last: null, doneAt: 0 };
  // ONLY WHAT A CENSUS STILL NAMES IS SERVED (kanban #2977, feedback #325): restore() keeps a saved record that stood against the census at its
  // own height, so after a restart a seat served a federation no current census names (fed2-1: e45f06ef, OPEN at 158964, reserve 0) and the
  // page was offered an OPEN federation the rest of the network did not list. The last gather pass that read a census names the set served.
  let censusNamed = null;
  async function gatherPass(inviteFederationId) {
    await chainAhead();
    const b = basis();
    // every federation the basis names AND every one only the chain's census names (kanban #549: a successor named after the
    // rounds' census was frozen), each read from the basis that names it
    const cb = chainBasis(null);
    const feds = new Map();
    for (const x of [b, cb]) if (x && x.ok) for (const f of federationsOf(x.census)) if (!feds.has(toHex(f))) feds.set(toHex(f), f);
    if ((b && b.ok) || (cb && cb.ok)) censusNamed = new Set(feds.keys());
    if (!feds.size) return [b.ok ? { ok: false, why: 'no census this seat reads names a federation' } : b];
    const out = [];
    const pass = { kept: new Map(), byBase: new Map() };   // the chain census reads of this whole pass (kanban #2339)
    // A FEDERATION THIS SEAT HAS NO INVITE FOR IS MIRRORED, NOT SKIPPED (2026-10-12: "Make it happen
    // automatically so we don't have to update nodes, it needs to find federations"): its guardians' own nodes - their bond
    // adverts' endpoints in this census - are asked for its signed record, which stands only against this seat's census
    // AND A GATHER THAT FAILS IS MIRRORED TOO (measured live 2026-10-15): a seat that holds a federation's invite but
    // whose own basis is another census height than its guardians' (node 15: newest readable round at 156388, B's guardians sign
    // at 156538) gathered "0 of its bonded guardians signed it" every pass and never held B's record; the record its guardians keep
    // stands against this seat's census all the same
    for (const fid of feds.values()) {
      try {
        let got = inviteFor(toHex(fid)) ? await gather(fid, inviteFederationId) : null;
        if (!got || got.ok === false) { const m = await mirror(fid, basisFor(toHex(fid)), inviteFederationId, pass); got = m.ok || !got ? { ...m, ...(got ? { gathered: got.why } : {}) } : got; }
        out.push({ federation: toHex(fid), ...got });
      } catch (e) { out.push({ federation: toHex(fid), ok: false, why: e.message }); }
    }
    return out;
  }

  const api = {
    mySignature, mySignatureWithGone, gather, restore, restoreNow,
    gatherAll(inviteFederationId, { minAgeMs = 0 } = {}) {
      if (passes.running) return passes.running;
      if (minAgeMs > 0 && passes.doneAt && nowMs() - passes.doneAt < minAgeMs) return Promise.resolve(passes.last || []);
      passes.running = gatherPass(inviteFederationId).then((out) => { passes.last = out; return out; })
        .finally(() => { passes.doneAt = nowMs(); passes.running = null; });
      return passes.running;
    },
    /** WHAT GET /federations SERVES (kanban #2613): every kept record, and beside it a newer, less restrictive one this seat judged without
     * the config keys and did not keep - so a client reads both words. One row more per such federation; list() stays one row each. */
    served() {
      const named = (f) => !censusNamed || censusNamed.has(String(f).toLowerCase());
      const out = api.list().filter((x) => named(x.federation));
      for (const [federation, a] of [...holding].map(([f, h]) => [f, { ...h, held: true }]).concat([...beside])) {
        if (!kept.has(federation) || !named(federation) || out.some((x) => x.federation === federation && x.record === toHex(a.bytes))) continue;
        out.push({ federation, status: a.status, height: a.height, signers: a.signers, record: toHex(a.bytes), ...(a.held ? { held: true } : { beside: true }),
          ...(a.record ? { reserveSats: String(a.record.reserveSats), exposureCapSats: String(a.record.exposureCapSats),
            load: a.record.exposureCapSats > 0n ? Number((a.record.reserveSats * 10000n) / a.record.exposureCapSats) / 10000 : null } : {}) });
      }
      return out;
    },
    /** The restrictive keyless record served for the page's hold only - no halt, no gate (kanban #2615) - or null. */
    heldOf: (fidHex) => { const h = holding.get(String(fidHex).toLowerCase()); return h ? { record: h.record, status: h.status, height: h.height } : null; },
    /** The newer, less restrictive keyless record held beside the kept one, or null (kanban #2613). */
    besideOf: (fidHex) => { const a = beside.get(String(fidHex).toLowerCase()); return a ? { record: a.record, status: a.status, height: a.height } : null; },
    list: () => [...kept.entries()].map(([federation, k]) => ({ federation, status: k.status, height: k.height, signers: k.signers, record: toHex(k.bytes),
      // ITS FIRST HEIGHT HERE (§23A.2 RULED 2026-11-07, kanban #1297/#1323): the oldest record this seat holds of it - a client sends no first deposit
      // to a federation younger than drain_blocks, and reads its age as the median of the seats' answers
      ...((() => { try { recordAt(federation, 0); const m = history.get(String(federation).toLowerCase()); return m && m.size ? { firstHeight: Math.min(...m.keys()) } : {}; } catch { return {}; } })()),
      ...((() => { let a = null; try { a = alarmOf(federation); } catch { a = null; } return a ? { alarm: a } : {}; })()),
      // THE LOAD (§23A.3): the signed record's reserve over its signed exposure cap
      ...(k.record ? { reserveSats: String(k.record.reserveSats), exposureCapSats: String(k.record.exposureCapSats),
        ...(k.record.playerReserveSats !== undefined && k.record.playerReserveSats !== null ? { playerReserveSats: String(k.record.playerReserveSats) } : {}),
        load: k.record.exposureCapSats > 0n ? Number((loadReserveOf(k.record) * 10000n) / k.record.exposureCapSats) / 10000 : null } : {}),
      // the successor's guardian pool takes this drain's seated guardians (predecessorGuardians), shown with the record
      ...(k.record && k.record.successorId && k.record.successorId.some((x) => x) ? { successor: toHex(k.record.successorId) } : {}) })),
    draining: (fidHex) => draining.get(fidHex) || null,
    /** THE INVITE A FEDERATION'S SIGNED RECORD CARRIES: how this node joins a federation it did not found. */
    inviteOf: (fidHex) => { const k = kept.get(String(fidHex).toLowerCase()); return k && k.record && k.record.invite ? String(k.record.invite) : null; },
    /** The kept record of a federation ({ record, status, height }) and, while it is HALTED, the halt it counts from. */
    /** THE ACTIVE SEATS OF THIS SEAT'S CENSUS, by node key (halts.js): who may observe a halt. */
    censusKeys: () => { const b = basis(); return b.ok ? (b.census.entries || []).map((e) => e.pubkey).filter(Boolean) : []; },
    /** THE CENSUS THIS SEAT READS, its entries and height (GET /roles), or why none. */
    censusNow: () => { const b = basis(); return b.ok ? { ok: true, height: b.height, entries: b.census.entries || [] } : { ok: false, why: b.why }; },
    abandonedSlashes, abandonedProof, takeAbandonedProof, abandonedVerdict, theftSlashes, theftProofsListed: () => [...theftProofIds.entries()].map(([federation, proof]) => ({ federation, proof })), theftProof, takeTheftProof, theftVerdict, takeBoundProof, boundVerdict, boundSlashes, haltAbandonedSlashes, takeHaltAbandonedProof, haltAbandonedVerdict,
    recordOf: (fidHex) => { const k = kept.get(String(fidHex).toLowerCase()); return k ? { record: k.record, status: k.status, height: k.height, bytes: k.bytes } : null; },
    /** The kept record's status where this seat holds the pinned node list of that federation and its threshold signed exactly those bytes, else null (kanban
     *  #8594): without the list the kept record may be one strangers signed. */
    pinnedStatusOf: (fidHex) => { const fid = String(fidHex).toLowerCase(), k = kept.get(fid); return k && nodesOf(bytesOfId(fid)) && signedToPinned(fid, k.bytes) ? k.status : null; },
    /**
     * HOW MANY OF A FEDERATION'S GUARDIAN SEATS HOLD ITS RECORD CLOSED (kanban #577, measured 2026-10-22 on 89ce310e: the first guardian to
     * hold the CLOSED record set its guardian aside at once, and the others, one guardian short, could never close it): each guardian's
     * node asked (GET /federations) - { closed, of }. A retiring guardian is set aside only once a threshold of them hold it closed.
     */
    async closedAtGuardians(fidHex) {
      const fid = String(fidHex).toLowerCase();
      const b = basisFor(fid);
      if (!b || !b.ok) return { closed: 0, of: 0, why: (b && b.why) || 'no census' };
      const guardians = guardiansAt(b, fromHex(fid), await keysFor(fid));
      const answers = await Promise.all(guardians.map(async (g) => {
        const base = String(g.advertEndpoint || '').replace(/^ws(s?):/, 'http$1:').replace(/(?<!\/)\/+$/, '');
        if (toHex(g.nodePubkey) === toHex(round.pubkey)) { const k = kept.get(fid); return !!k && k.status === 'CLOSED'; }
        if (!base) return false;   // kanban #3090/#3093: not dialed
        try {
          const r = await fetcher(`${base}/federations`, { signal: AbortSignal.timeout(8000) });
          if (!r.ok) return false;
          return ((await r.json()).federations || []).some((x) => String(x.federation).toLowerCase() === fid && x.status === 'CLOSED');
        } catch { return false; }
      }));
      return { closed: answers.filter(Boolean).length, of: guardians.length };
    },
    haltOf: (fidHex) => halted.get(String(fidHex).toLowerCase()) || null,
    haltedFederations: () => [...halted.keys()],
    // THE DRAIN IS PAID (§23A.6 step 5): the seated guardians of every federation whose verified record says
    // DRAINING and names `fidHex` as its successor - not gone, by node key. A CLOSED predecessor names nobody. One that fell to
    // CRITICAL while draining is still drained by its seated guardians, and paid ("until its record is CLOSED"); a HALTED one
    // serves nothing
    // THE FEDERATION'S SEATED GUARDIANS, BY NODE KEY (§22A v4.6.4 from SEATED_GUARDIAN_VERSION): its newest record's
    // guardians that are not gone (§23A.1); null when this seat holds no record of it (the census rule then stands)
    // THE NEWEST CENSUS THIS SEAT READS (kanban #552: an operator's new advertisement counts once its update is in the chain's census, not
    // only when the rounds' census moves past it, a day later): the chain's when read, else the basis's
    censusNewest() { const cb = chainBasis(null); if (cb && cb.ok) return cb.census.entries || []; const b = basis(); return b.ok ? b.census.entries || [] : []; },
    // and with its height (GET /roles, kanban #560: every seat answers the same census - the chain's at the same step - not its newest round's)
    recordAt,
    censusNewestAt() { const cb = chainBasis(null); return cb && cb.ok ? { height: cb.height, entries: cb.census.entries || [] } : null; },
    // THE FEDERATION'S GUARDIANS BY THE CENSUS (kanban #552): node keys hex of the census that names it (the held round's, else the chain's) -
    // what stands before this seat holds its record (seatedGuardians is null then; "the census rule then stands")
    censusGuardians(fidHex) {
      try { const b = basisFor(String(fidHex).toLowerCase()); return b && b.ok ? guardiansAt(b, fromHex(String(fidHex)), keysNow(String(fidHex).toLowerCase()), null).map((g) => toHex(g.nodePubkey)) : []; } catch { return []; }
    },
    seatedGuardians(fidHex) {
      const k = kept.get(String(fidHex).toLowerCase());
      if (!k || !k.record) return null;
      return seatedOf(k.record);
    },
    // DRAIN SHARES ONLY INSIDE drain_blocks (§23A.6 RULED 2026-11-07, kanban #1309/#1321): "paid only for rounds with census_height < draining_height +
    // drain_blocks; after that the predecessor reads as CLOSED for pay" - draining_height its first DRAINING record held here; with no census height
    // or drain_blocks given, as before
    drainingHeight(predFid) {
      const f = predFid instanceof Uint8Array ? toHex(predFid) : String(predFid).toLowerCase();
      recordAt(f, 0);
      const m = history.get(f);
      let h = null;
      if (m) for (const [at, rec] of m) if (recordStatusName(rec) === 'DRAINING' && (h === null || at < h)) h = at;
      return h;
    },
    predecessorGuardians(fidHex, censusHeight = null, drainBlocks = null) {
      const out = [];
      for (const [predFid, k] of kept) {
        if (!['DRAINING', 'CRITICAL'].includes(k.status) || !k.record || toHex(k.record.successorId) !== String(fidHex).toLowerCase()) continue;
        // A GUARDIAN-CALLED SUCCESSION THAT NAMES NO REASON PAYS NO DRAIN SHARES (§23A.6 RULED 2026-11-07, kanban #1309/#1321)
        if (!paysDrainShares(k.record)) continue;
        if (Number.isInteger(censusHeight) && Number.isInteger(drainBlocks)) {
          const dh = this.drainingHeight(predFid);
          if (dh !== null && censusHeight >= dh + drainBlocks) continue;
        }
        const gone = new Set((k.record.gone || []).map((g) => toHex(g.peerKey)));
        for (const g of k.record.guardians || []) if (!gone.has(toHex(g.peerKey))) out.push(g.nodePubkey);
      }
      return out;
    },
    // THE GUARDIANS A ROUND MAY HAVE PAID, FOR THE NAMED-CLAIM PAYEE CHECK (kanban #4883, audit f0-collusion-settle 1): the seated guardians of
    // every record of the federation from the one in force at the round's census height up to the newest, and the seated guardians of every
    // predecessor record of that span that drained into it (DRAINING or CRITICAL, paying drain shares, inside drain_blocks) - by node key. A
    // settlement is paid by the record in force when it was planned; a guardian that left the record since (or a predecessor that closed) is
    // still a key the round may have paid, so a later level-2 pass does not file its honest signers. Never throws; [] when none is held.
    guardiansSeatedSince(fidHex, censusHeight, drainBlocks = null) {
      const out = [];
      try {
        const f = String(fidHex).toLowerCase(), H = Number(censusHeight);
        if (!Number.isInteger(H)) return out;
        const recordsSince = (id) => {
          recordAt(id, 0);
          const m = history.get(id), from = recordAt(id, H), fromH = from ? Number(from.height) : -Infinity;
          const recs = m ? [...m].filter(([h]) => h >= fromH).map(([, r]) => r) : [];
          const k = kept.get(id); if (k && k.record) recs.push(k.record);
          return recs;
        };
        for (const rec of recordsSince(f)) out.push(...seatedOf(rec));
        for (const pred of new Set([...kept.keys(), ...history.keys()])) {
          if (pred === f) continue;
          if (Number.isInteger(drainBlocks)) { const dh = api.drainingHeight(pred); if (dh !== null && H >= dh + drainBlocks) continue; }
          for (const rec of recordsSince(pred)) {
            if (!['DRAINING', 'CRITICAL'].includes(recordStatusName(rec)) || !rec.successorId || toHex(rec.successorId) !== f || !paysDrainShares(rec)) continue;
            out.push(...seatedOf(rec));
          }
        }
      } catch { /* what was read so far */ }
      return out;
    },
    FEDERATION_STATUS,
  };
  return api;
}
