// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// One round, held by one node.
//
// The ids are NOT this file's invention: a round is identified by
// `roundId(contract)` and an entry by `entryId(contract)`, both tagged hashes
// out of `arena-protocol`. The node stores what it is given and can prove what
// it stored, which is the whole of its job in M2.1 step 1.
//
// It does not step the core. There is no `step` in this package and no import
// of one; a round is a list of inputs until something verifies it, and that
// something is the checkpoints in step 3.
import { keptWords } from './late-outcome.js';   // kanban #6118
import { UNASSIGNED_ROUNDS, committeeTimeFrom } from './posted-ahead-refill.js';
import { durably, transact, RELAY_ROW_COST, FEDERATION_PROOF_KEEP_MS } from './store.js';
import { createInterner } from './intern.js';
import { indexRoundCensus } from './round-census.js';
import {
  encodeRoundContract, roundId, encodeEntryContract, entryId, decodeEntryContract,
  decodeRoundContract, roundWindowsAreValid, lastTickOfRun, sittingSeatsFitTheSlots } from '../../arena-protocol/src/contracts.js';
import { decodeInputBatch, batchTicks, batchId, splitSignedBatch } from '../../arena-protocol/src/batch.js';
import { tableAnchorOf } from '../../arena-protocol/src/known-game.js';
import { checkBatchPrices } from '../../arena-protocol/src/price-sample.js';
import { LATE_JOIN_LAST_ENTRY_MS, entryItemDigest } from '../../arena-protocol/src/contracts.js';
// SESSION-KEY SIGNATURES ARE VERIFIED PER RFC 8032, without ZIP-215's laxness (kanban #4321, ruling #4400): a malleated copy is refused at the door
const STRICT = Object.freeze({ zip215: false });
/** How long after a round's entry close an entry new to a seat is still taken (kanban #1216). */
export const ENTRY_CLOSE_GRACE_MS = 15000n;
import { LATE_JOIN_MS, seriesPublicationSigned } from '../../arena-protocol/src/series.js';
import { ticksForMs, msForTicks } from '../../arena-protocol/src/tick.js';
// kanban #2826: how far (2 price sample periods of 5 s) a live mark may lag this seat's clock for its run and still be receipted
export const MARK_LAG_TICKS = 600;
// GET /transcript keeps a built answer only for a chain of at least this many batches (kanban #4388): a shorter one is cheaper to build than to keep
export const HANDOVER_KEEP_FROM = 64;
import { worldSecretFits } from '../../arena-protocol/src/seed.js';
import { copiedRunApplies, COPIED_RUN_RULE_HASH, copiedRunRuleHashFor, copiedRunOf, copiedRunByReceipt, runInputs } from '../../arena-protocol/src/copied-run.js';   // §13D, kanban #3612, #4093
import { priceFrontJudged } from '../../arena-protocol/src/price-front-cutover.js';   // kanban #4093: the one 1.9.31 cut-over height (ruling #4355 VERSIONS)
import { encodeTranscript, decodeTranscript, transcriptHash, transcriptHashFor, checkTranscript, GENESIS, flatten, RUN_MAX_BATCH_BYTES } from '../../arena-protocol/src/transcript.js';
import {
  decodeCheckpoint, checkpointId, NO_PREVIOUS, splitSigned, encodeCheckpoint, joinSigned,
} from '../../arena-protocol/src/checkpoint.js';
import {
  encodeCheckpointReceipt, decodeCheckpointReceipt, receiptId,
  joinSignedReceipt, splitSignedReceipt, SIGNED_RECEIPT_BYTES,
} from '../../arena-protocol/src/receipt.js';
import { verifyEd25519Strict } from './ed25519.js';
import { schnorr } from './schnorr.js';
import { namedClaims, namedClaimKeys } from '../../arena-protocol/src/arena-lock.js';
import { signerSetKeys } from './named-settlement.js';
import { onCommitteeHere } from './committee-keys.js';
import { toHex, fromHex, sha256 } from '../../arena-protocol/src/hash.js';
import { requiresEntryProof, entryProofHolds, dayEntryPlayerHolds, pocketEntryHolds, playerSigOf } from '../../arena-protocol/src/entry-proof.js';
import { matchProofId } from '../../arena-protocol/src/match.js';   // kanban #4281: an entry's identity consent
import { namesNoDraw, mediansPrices, certifiesPrices, bindsHandout, runsPocketRule, FRONTEND_FEE_VERSION, ITEMS_VERSION, objectionWindowFits, STAKE_NOT_SEEN, timesByRoundClock, TWO_ZERO_VERSION } from '../../arena-protocol/src/constants.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { entryFeeBpsForRound, entryPaysReserves, roundSplit, RESERVES_NODE_FEE_BPS, entryGiftsInFee, giftsEntryExpected, giftsFeeBps, ROUND_SPLIT_BPS } from '../../arena-protocol/src/reserves.js';
import { roundSplitBps } from '../../arena-protocol/src/fee-proposal.js';
import { itemOf } from '../../arena-protocol/src/items.js';
import { itemPurchaseKept } from './item-purchase-seat.js';
import { readTranscript } from './transcript-read.js';
import { loadsRefusal } from './load-checks.js';
// 27A.7's node fee. The rate lives in one place and `genesis.js` writes it into
// the genesis parameters, so a round naming a config has committed to it.
import { feeMatchesEntry, feeBpsOf, entryFeeBpsOf, donationInFee, donationBpsOf, NODE_FEE_BPS } from '../../arena-protocol/src/fee.js';
import { PRICE_SCALE, TICK, SHARE_MSAT, MIN_SHARES, MIN_ORDER_MSAT, MAX_ORDER_MSAT } from '../../arena-protocol/src/order-book.js';
import { OPEN, CLOSED, nodeIdentity } from './store.js';
import { receiptsNeeded } from '../../arena-protocol/src/genesis.js';
import { decodeHandout } from '../../arena-protocol/src/handout.js';
import { refundKeyOf, lockFieldsFromJson } from '../../arena-protocol/src/stake-lock.js';
import { stakePointIsTheHandouts } from '../../arena-protocol/src/contracts.js';
import { encodeFraudProof, fraudProofHash } from '../../arena-protocol/src/slash.js';
import { decodeServedFileProof } from '../../arena-protocol/src/served-file.js';
import { lockClaimDigest, lockClaimKeyOf, LOCK_CLAIM_BYTES } from '../../arena-protocol/src/lock-claim.js';
import { firstMarkOutcome, startDeadlineOf, roundEndMs } from '../../arena-protocol/src/first-mark.js';
import { H2H_REVEAL_MIN_MS, marketOfRound } from '../../arena-protocol/src/manifest.js';
import { marketWindowOf, decodeAttestation, encodeAttestation, attestationBodyId } from '../../arena-protocol/src/attested.js';
import { isValueAttestationBytes, decodeValueAttestation, encodeValueAttestation, valueAttestationBodyId } from '../../arena-protocol/src/scalar.js';
import { KNOWN_GOOD_GAMES } from '../../arena-protocol/src/known-games.js';   // kanban #3924: fallback for stored rounds of a version no longer hosted
import { pluginForRound, hostedPlugins, runLengthFits, takeRunLength } from './plugins.js';
import { LOCK_SET_MAX_ENTRIES } from '../../arena-protocol/src/lock-set.js';   // spec ruling #5227 point 3: what a round can seat
import { POCKET_HEARD_SEATS, POCKET_HEARD_PER_SEAT } from '../../arena-protocol/src/pocket.js';   // spec ruling #5239 B; #5247
import { SERVED_FILE_WINDOW_MS, SLASH_CLAIM_WINDOW_MS } from '../../arena-protocol/src/served-file.js';
import { protocolMostOf } from './game-protocol-most.js';   // kanban #4912
import { dayRoundOf, dayEntryFits } from '../../arena-protocol/src/day-round.js';   // kanban #3990
import { chainIndex } from './finality.js';
import { withinTolerance } from '../../arena-protocol/src/window.js';
import { decodeRerunResult, splitSignedRerun } from '../../arena-protocol/src/rerun.js';
import { statesBefore } from './send-state.js';
import { invoiceOfAnother, keepInvoice, sendPayout } from './one-payout.js';

/** After a ticket expires: 30 days for its slash (served-file.js SERVED_FILE_WINDOW_MS), 30 for claims, and a day. A slash later than that asks a signer for the round. */
export const POCKET_ROUND_KEPT_MS = SERVED_FILE_WINDOW_MS + SLASH_CLAIM_WINDOW_MS + 24 * 3600 * 1000;
/** The most rounds one seat's gossip keeps here: about 1600 new rounds a day over the 68 days a mark runs. */
export const POCKET_ROUNDS_PER_SEAT = 100000;
/** The rounds whose committee was recorded since a count of them began (`seatedSince`, leave-rounds.js), up to so many: past it the count begins again. */
export const SEATED_SINCE_MOST = 50000;

/**
 * 5-of-7 unless the round's contract is the 2-slot test genesis.
 */
export const RECEIPTS_FOR_CANONICAL = receiptsNeeded(7);
// A LATE ENTRY'S JOIN TICK MAY TRAIL THE ROUND'S CLOCK BY THIS MUCH: the device's clock and the post.
export const LATE_ENTRY_TICK_SLACK_MS = 10000n;
// THE LOCKLESS ENTRIES A PAYING HEAD-TO-HEAD ROUND TAKES (kanban #1745): per player of its game, joined within the last minute
export const LOCKLESS_PER_SEAT = 3;
// THE ROWS THE PUBLIC GET /donations LISTS AT MOST, oldest first from its `since` (a client pages on with a later `since`). Only that
// listing is cut: donationsFor's other readers - the reserves, their funding caps, a payout's inputs, a move - read every row (kanban #3949)
export const DONATIONS_LISTED = 5000;
export const LOCKLESS_HOLD_MS = 60000;
// THE CAP'S REFUSAL, BY ITS CODE (kanban #2174, a44 refute of #1745): POST /entry reads it and holds the entry aside, unstored; when its lock is
// handed and the federation holds it, the entry is entered past the cap (enter's `stakeLockHeld`)
export const LOCKLESS_CAP = 'LOCKLESS_CAP';
// FULL PAID HEAD-TO-HEAD TABLE (kanban #3681, bypass of #1485): when a paid head-to-head table fills between a player's accepted handout and
// POST /entry (the 2-3 s federation lock window), POST /entry holds the entry aside on its accepted handout (or enters it directly if the
// held-aside map is full and the federation holds its lock), and POST /lock enters it with `stakeLockHeld` so seatedEntriesOf / certifiedSeats
// still seat only the game's `players` lowest entry ids (#2538, #3257) and the outside entry's stake and fee locks return at settlement (#1582, #2430)
export const H2H_FULL_LOCK = 'H2H_FULL_LOCK';
export const ENTRY_PROOF = 'ENTRY_PROOF';   // kanban #3824: an entry of a new-version round without its valid entry proof (POST /entry answers 400)

/**
 * A STORED ROUND THIS NETWORK CANNOT PARSE IS ABSENT (RULED 2026-09-22 22:59, §23.6): "a record
 * from before this ruling that carries the old value is not a round of this network and is neither
 * decoded, replayed, settled, listed nor counted; a node that holds such a record treats it as it treats
 * bytes that do not parse." So every read of the `rounds` table goes through this, and a row whose
 * contract does not decode - a past round of the withdrawn Lightning custody, custody byte 0 - is answered as no row at all.
 * Its bytes stay where they are: absent is not deleted, and nothing here writes to the store.
 */
// WHAT A STORED CONTRACT SAYS, READ ONCE PER CONTRACT (NODE-OPT-1648): every get() decoded the whole contract only to
// see that it parses, and a tick batch decoded it again for its blockTicks - on every batch from every player. Kept by
// the contract's bytes (a contract never changes), up to 8192; only these two answers leave, never the decoded object.
const contractFacts = new Map();
// EVERY NEXT BLOCK GAME ID (kanban #2991, gap in #2654/#2655): the truck core's fifth input word is the practice switch in every version, and
// the refusals compared against manifest v1 (495516ae) alone - the live v8 (b6f824f7) took practice ticks and player-declared liquidations in
// paid runs. EVERY NEXT BLOCK VERSION THIS SEAT HOSTS (kanban #2991, measured on the live tree 2026-11-20: its known-games.js did not list v8
// b6f824f7, the version it hosts): server.js names its hosted games here at start and at every install or update, and a Round names its own.
// FROM THE HOSTED MANIFESTS FIRST (kanban #3924 step 2, §25A.2: "everything a round needs comes from the signed manifest the nodes serve"),
// AND THE COMPILED KNOWN-GOOD TABLE KEPT AS A FALLBACK FOR IDS NOT HOSTED: a seat opens only rounds of games it hosts (pluginForRound) and is
// drawn only for games its advertisement lists, but Round.batch does not ask the plugin again - a round stored while its version was hosted
// stays open after that version leaves the apps list (removed at run time, or a restart with a shorter list; the 14 seats' lists differ,
// measured 12-19). Without the table that seat would take practice ticks its committee refuses. The union keeps every verdict as it was.
const NEXTBLOCK_GAME_HEXES = new Set(Object.entries(KNOWN_GOOD_GAMES).filter(([, g]) => g && g.name === 'nextblock').map(([id]) => id.toLowerCase()));
/** The Next Block game ids a staked round refuses practice ticks for (read by tests and the seat's checks). */
export const nextblockGameIds = () => [...NEXTBLOCK_GAME_HEXES].sort();
export function noteNextblockGames(hosted) {
  const known = NEXTBLOCK_GAME_HEXES.size;
  for (const [id, g] of hosted || []) {
    if (g && (g.name === 'nextblock' || (g.manifest && g.manifest.gameName === 'nextblock'))) NEXTBLOCK_GAME_HEXES.add(String(id).toLowerCase());
  }
  if (NEXTBLOCK_GAME_HEXES.size !== known) contractFacts.clear();   // a round read before its game was named would still take practice ticks
}
const factsOf = (contract) => {
  const key = Buffer.from(contract).toString('base64');
  let f = contractFacts.get(key);
  if (f === undefined) {
    try {
      const c = decodeRoundContract(new Uint8Array(contract));
      // kanban #2654: a staked Next Block round, where the truck core's practice word (input word 4) is a shield
      const staked = BigInt(c.stakeMsat || 0) > 0n;
      f = { blockTicks: c.blockTicks, practiceRefused: staked && NEXTBLOCK_GAME_HEXES.has(Buffer.from(c.gameId || []).toString('hex')) };
    } catch { f = null; }
    contractFacts.set(key, f);
    if (contractFacts.size > 8192) contractFacts.delete(contractFacts.keys().next().value);
  }
  return f;
};
const parses = (contract) => factsOf(contract) !== null;
// closed rounds read at a time (eachClosedRound, kanban #3238)
const CLOSED_PAGE = 512;
// A KEPT POCKET TICKET IS READ WHEN ITS NUMBERS READ BACK EXACTLY (kanban #7399): at most 2^53 - 1
const POCKET_ROW_READS = 'amount_msat <= 9007199254740991 AND expiry_ms <= 9007199254740991';
// a settlement's winners' shares as kept (lock_settlement_shares, lock_settlement_txids.shares); 'null' is a round's shares marked unknown (kanban #2277)
const sharesToJson = (shares) => JSON.stringify(shares.map((x) => ({ pubkey: Buffer.from(x.pubkey).toString('hex'), msat: String(x.msat) })));
const sharesFromJson = (json) => {
  const v = JSON.parse(json);
  return Array.isArray(v) ? v.map((x) => ({ pubkey: new Uint8Array(Buffer.from(x.pubkey, 'hex')), msat: BigInt(x.msat) })) : null;
};

function neededForRound(db, roundIdBytes) {
  const row = db.prepare('SELECT contract FROM rounds WHERE round_id = ?').get(roundIdBytes);
  if (!row || !parses(row.contract)) return RECEIPTS_FOR_CANONICAL;
  return receiptsNeeded(decodeRoundContract(new Uint8Array(row.contract)).gameVerifySlots);
}

const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
// WHAT TWO SERVED_FOREIGN_FILE PROOFS HAVE IN COMMON (kanban #6282, #7082): the node signed the tuple alone; the bond a proof names and the release files
// that travel with it are the sender's. `tuple` every signed field, `bond` the outpoint - null for bytes that are no such proof
const servedProofParts = (bytes) => {
  try {
    const p = decodeServedFileProof(new Uint8Array(bytes));
    return { signature: toHex(p.signature), tuple: JSON.stringify([toHex(p.nodePubkey), p.origin, p.path, toHex(p.bodyHash), toHex(p.releaseId), p.timeMs, toHex(p.signature)]), bond: `${toHex(p.bondTxid)}:${p.bondVout}` };
  } catch { return null; }
};

/**
 * A NODE'S SIGNATURE, BIP-340 under its one key (26's ruling). Answered rather
 * than thrown: a malformed key or signature is a refusal, and `schnorr.verify`
 * throws on both.
 */
const verifyNode = (signature, message, pubkey) => {
  try { return schnorr.verify(signature, message, pubkey); } catch { return false; }
};

/**
 * WHY A SEAT REFUSES THE IDENTITY AN ENTRY NAMES (kanban #4281, RULED #4434 comment 13145), or null: an identity only on a round of version 40 or
 * later, and only with that identity's consent - its signature over matchProofId(round id, the entry's round key, identity key). The season books
 * the entry to it, so no seat takes an identity whose key did not sign for this round and this round key. `asks` the round's decoded contract.
 */
function namesSignerKey(asks, key) {
  let keys; try { const { seatKeys, threshold } = namedClaimKeys(asks); keys = signerSetKeys(seatKeys, threshold); } catch { return false; }   // no signer set, no such key
  return keys.has(toHex(key.subarray(1)));
}
function entryIdentityRefusal(contract, asks) {
  if (!contract.identityPubkey) return null;
  if (!(Number(asks.protocolVersion) >= TWO_ZERO_VERSION))
    return `that entry names the identity it plays for, and a round takes one from protocol version ${TWO_ZERO_VERSION} on; this round runs ${asks.protocolVersion}`;
  const id = matchProofId({ roundId: new Uint8Array(contract.roundId), entryId: new Uint8Array(contract.playerPubkey), identityKey: new Uint8Array(contract.identityPubkey) });
  if (!verifyNode(contract.identitySig, id, contract.identityPubkey)) return 'that entry names an identity whose consent does not verify over this round and its round key';
  return null;
}

const sendRow = (r) => ({ entryId: new Uint8Array(r.entry_id), attempt: r.attempt, roundId: new Uint8Array(r.round_id),
  address: r.address, invoice: r.invoice, paymentHash: r.payment_hash, invoiceMsat: BigInt(r.invoice_msat), payoutMsat: BigInt(r.payout_msat),
  owedMsat: BigInt(r.owed_msat), gatewayUrl: r.gateway_url, gatewayPk: r.gateway_pk, expiration: BigInt(r.expiration),
  txid: r.txid, outIdx: r.out_idx === null ? null : Number(r.out_idx), preimage: r.preimage, state: r.state, why: r.why, donation: !!r.donation,
  ...(r.verify ? { verify: r.verify } : {}) });   // kanban #3828: a donation plan's LUD-21 verify URL

/** A transcript (transcript.js) frames each batch with a u16 length: no batch longer than this can be in one. */
export const TRANSCRIPT_BATCH_MAX_BYTES = 65535;

const namedBatchRow = (r) => ({ bodyId: r.body_id, txid: r.txid, signers: JSON.parse(r.signers), signatures: JSON.parse(r.signatures).map((x) => new Uint8Array(Buffer.from(x, 'hex'))),
  slots: JSON.parse(r.slots), madeMs: Number(r.made_ms) });

/** Foreign receipts kept (kanban #1274): at most this many, none older than a day. */
export const FOREIGN_RECEIPTS_KEPT = 4096;
// WHAT ONE PEER'S /evidence-blocks ANSWERS CAN ADD HERE, PER ENTRY (kanban #1883, #1914, #1489; notePulledEvidenceBlock):
// blocks per mark this seat holds itself (one per seat's tip a record was made at is the honest case), and records of
// marks only the peer named.
export const PULLED_BLOCKS_PER_MARK = 16;
export const PULLED_UNKNOWN_PER_PEER = 128;
// AND WHAT ONE PEER'S PAIRS CAN ADD HERE, PER ENTRY (kanban #2060, #1548, #1738, #1883, #1914, #1489; putForkPair and
// putFirstMarkPair with `peer`): new fork pairs, and new first-mark pairs, at most this many each. One pair is the proof.
export const PULLED_PAIRS_PER_PEER = 16;
export const FOREIGN_RECEIPTS_MAX_AGE_MS = 24 * 3600000;

// THE DOOR'S TIME OF A LOCK (kanban #1805, #1551 refute 0 s2, #1489): a finite time no later than now, else now - never a time after this seat's clock
const lockDoorMs = (atMs, now) => {
  const n = Math.floor(Number(now)), a = Math.floor(Number(atMs));
  return atMs === null || atMs === undefined || !Number.isFinite(a) || a > n ? n : a;
};
// REFUSED LOCKS RANKED (kanban #1881): largest amount first, ties to the lower outpoint - the same order at every seat for the same locks
function refusedAmountOf(r) { try { return BigInt(JSON.parse(r.fields).amountMsat); } catch { return 0n; } }
export function rankRefusedLocks(rows) {
  return [...rows].map((r) => ({ r, a: refusedAmountOf(r) }))
    .sort((x, y) => (x.a !== y.a ? (x.a > y.a ? -1 : 1) : (x.r.outpoint < y.r.outpoint ? -1 : x.r.outpoint > y.r.outpoint ? 1 : 0)))
    .map((x) => x.r);
}

/**
 * THE STORED ENTRY ROWS OF A ROUND THAT STILL DECODE (kanban #1889, #1489 v1-refute-3): [{ entryId, entry }] in the rows' order.
 * A row the current decoder refuses (taken by an older, looser build: an off-curve website key) is left out, never thrown, so one
 * such row cannot stop every read of its round. Each one left out is said once per process.
 */
const undecodableSaid = new Set();
export function decodedEntryRows(rows) {
  const out = [];
  for (const r of rows) {
    let entry;
    try { entry = decodeEntryContract(new Uint8Array(r.contract)); } catch (e) {
      const id = Buffer.from(r.entry_id).toString('hex');
      if (!undecodableSaid.has(id)) { undecodableSaid.add(id); console.warn(`[round] stored entry ${id.slice(0, 16)} no longer decodes, left out of its round: ${e.message}`); }
      continue;
    }
    out.push({ entryId: new Uint8Array(r.entry_id), entry });
  }
  return out;
}

// kanban #2256: the most final_sig_evidence rows one seat's FINALs leave per (round, entry) - see putFinalSig.
export const FINAL_SIG_EVIDENCE_PER_SIGNER = 4;

/**
 * A FIRST-MARK REFUSAL THE PLAYER CAUSED (kanban #2411, feedback #015 by Hexbox Tools): the mark's inputs never reached
 * this seat ("send the batches first", "names inputs this node has not seen") or it does not fit the chain the player
 * already started ("does not follow the chain head", "expected a tick after"). §13C's VOID is for a fault on the operator
 * side; a refusal the player brings about by sending a signed first mark without its batches is not one - kept, it turned
 * a walk-away (FORFEIT, stake claimed) into a refund the player chose (VOID), which §13C forbids. Such a refusal is never
 * kept (Round#putRefusedFirstMark) and never counted (verify.js #noQuorum), here or shown by a peer.
 */
// kanban #3868: bounds of the seat-local price-check memos (Round.refusedPriceBatches, Round.priceSigsStood)
const PRICE_MEMO_REFUSED = 1024;
const PRICE_MEMO_SIGS = 32768;
export const PLAYER_CAUSED_REFUSAL = /send the batches first|names inputs this node has not seen|does not follow the chain head|expected a tick after|behind this seat's clock for the run|behind the round's clock/;   // kanban #2826: a run played behind the clock
// kanban #4160 (audit #4138 q90-longrun-play-1): from 2026.0.39 the lag bound reads the ROUND's clock (#3704) - "... behind the round's clock
// ...: not receipted here" is the same player-caused refusal (a first mark held back in wall time), not an up seat's refusal of an on-time one
export const playerCausedRefusal = (why) => PLAYER_CAUSED_REFUSAL.test(String(why || ''));

// A PLAYER'S CLAIM ON THE LOCKS ITS ENTRY NAMES HOLDS (kanban #1897, #1938; protocol lock-claim.js): `bytes` are the entry, `entryIdBytes` its id,
// and `sig` the BIP-340 signature by its stake point over lockClaimDigest(id) - what only the holder of the stake preimage can make.
export function lockClaimHolds(bytes, entryIdBytes, sig) {
  let e;
  try { e = decodeEntryContract(bytes); } catch (err) { return { ok: false, why: `those bytes are not an entry: ${err.message}` }; }
  if (!(entryIdBytes instanceof Uint8Array) || entryIdBytes.length !== 32 || !same(entryId(e), entryIdBytes)) return { ok: false, why: 'those bytes are another entry than the one named' };
  if (!(sig instanceof Uint8Array) || sig.length !== LOCK_CLAIM_BYTES) return { ok: false, why: `a lock claim is a ${LOCK_CLAIM_BYTES}-byte BIP-340 signature` };
  const key = lockClaimKeyOf(e);
  if (!key || key.every((b) => b === 0)) return { ok: false, why: 'that entry names no stake point, so there is nothing to claim its locks with' };
  let ok = false;
  try { ok = schnorr.verify(sig, lockClaimDigest(entryIdBytes), key); } catch { ok = false; }
  return ok ? { ok: true } : { ok: false, why: 'that claim is not a signature by the entry\'s stake point over its id' };
}

// A REFUSED LOCK'S OWN ID (kanban #1881, #2029, #2056): H(handout id || "lock:" || outpoint) - server.js POST /refused-lock keeps every
// new lock under it; a row kept under the bare handout id (written before #1881, of_handout NULL or the handout's own id) has it too
export function refusedLockOwnId(handoutIdBytes, outpoint) {
  return sha256(new Uint8Array([...handoutIdBytes, ...new TextEncoder().encode(`lock:${outpoint}`)]));
}
const bareRefusedRow = (r) => !r.of_handout || Buffer.from(r.of_handout).equals(Buffer.from(r.handout_id));
const ownIdOfRow = (r) => (bareRefusedRow(r) ? refusedLockOwnId(new Uint8Array(r.handout_id), r.outpoint) : new Uint8Array(r.handout_id));

/** A transcript's batch list is a u16 (kanban #2805). */
const MAX_TRANSCRIPT_BATCHES = 65535;
// TICKLESS BATCHES BEFORE A RUN'S FIRST TICK (kanban #4177, audit #1489 q90 outsider-play-1): a transcript must begin with a ticked batch
// (transcriptBelongsToEntry), so an honest run sends none; the seat took up to 65,535, and one POST /first-mark handing thousands held its thread
// for seconds (each batch() reads the run's count and byte total: O(n^2)). A few are taken still; past these the chain is refused.
export const MAX_LEADING_TICKLESS_BATCHES = 64;

/** The handout rule from HANDOUT_BOUND_VERSION on (kanban #7523): why this one is refused, or null. */
export const handoutOwnerRefusal = (entry, handout, contract) => (bindsHandout(contract.protocolVersion) && !Buffer.from(handout.playerPubkey).equals(Buffer.from(entry.playerPubkey))
  ? 'that entry names a handout dealt under another player key' : null);

/** How many ticks a mark may lie behind the round's clock and still be receipted (#markLag; rounds of 2026.0.39 and later). */
export const markLagBound = (rc) => MARK_LAG_TICKS + startDeadlineOf(rc);
/**
 * THE LAST MOMENT A SEAT TAKES A FIRST MARK (kanban #7651), in ms: its tick may be the join tick plus the start deadline, and it may come
 * markLagBound ticks after that tick was due. The one place of that line: the mark door counts by its bound, the start door signs no walk-away
 * before it. They stood apart - the door signed at the deadline + 5 s (20 s after the join), the seats took a first mark until 40 s - and a player
 * who came between them was signed FORFEIT, or, with some doors signed and some not, by nobody: a VOID he could aim for.
 */
export const lastFirstMarkMs = (rc, joinTick) => Number(rc.startTimeMs) + Number(msForTicks(Number(joinTick) + startDeadlineOf(rc) + markLagBound(rc)).ms);

export class Round {
  /** How long openHeld trusts its last count of the open rows when this store wrote none (kanban #786). */
  static OPEN_HELD_MS = 250;
  /** How many closed rounds closedSince remembers (kanban #791). */
  static CLOSED_LOG = 4096;
  // kanban #1548: refused marks kept per entry (keepOffered) - the first 64, then at most 8 that contradict the chain.
  static OFFERED_KEEP = 64;
  static OFFERED_PROOF_KEEP = 8;
  static REFUSED_IDS_KEEP = 4096;   // kanban #3013: refused mark ids kept per entry (32 bytes each)
  static LAG_REFUSED_KEEP = 64;   // kanban #4606: marks refused for lag noted per entry (#noteLagRefused); past it the entry is refused from its first lag tick
  constructor(db, now = () => Date.now(), { plugins = [] } = {}) {
    this.db = db;
    this.now = now;
    // THE ROUND'S ONE CLAIM KEY (kanban #4490, #4461 ruling #4472 3): (roundIdBytes) -> the key its locks settle by (settlement.js roundLockKeyOf),
    // null for none / a round whose locks name their claims; the server sets it once its Dkg exists. A lock to another key takes no seat.
    this.lockKeyOf = null;
    this.seatedSince = null;   // round ids hex, while somebody counts them (leave-rounds.js)
    // A COUNT THAT MOVES WHENEVER A ROUND OPENS, CLOSES OR HAS ITS CONTRACT CHANGED (kanban #576): a caller that keeps what it read
    // of the open rounds reads them again only once this has moved
    this.openSeq = 0;
    // EACH OPEN ROUND'S CONTRACT, DECODED ONCE (kanban #742, test host seat 6 idle 2026-10-28: 46 MB/s allocated, 21 % of the seat in
    // the garbage collector; the committee draws, the listing, the attestor's `due`, the held/price/prune scans re-read and re-decoded
    // every one of ~11,400 open rounds' contracts each pass, past the 8,192-contract parse cache below). Round id hex -> the decoded
    // contract (null: it does not parse), kept only while the store holds the round OPEN: dropped at its close, when its contract is
    // rewritten, when it is deleted, and whenever the open list is read again. Callers share the object and never change it.
    this.contracts = new Map();
    this.interner = createInterner();      // a kept contract's equal values, one object (kanban #927)
    // THE OPEN IDS, read again only once a round opened, closed or was deleted (their count or newest row moved): the same id objects
    // are handed out again, so a caller keeps what it derived from them; `hexOf` is each one's hex
    this.openList = { key: null, ids: [] };
    this.closedSinceList = new Set();   // hex of the rounds this store closed since the open list was last read (kanban #791)
    this.closeSeq = 0;                  // how many rounds this store has closed, and the last CLOSED_LOG of them (closedSince)
    this.closedLog = [];
    this.hexOfId = new WeakMap();
    // THE GAMES THIS NODE HOSTS (§0A.4; M3 R1): a round is opened only on one of them, on a core installed for
    // it, and its run length is that core's.
    this.plugins = hostedPlugins(plugins);
    noteNextblockGames(this.plugins);   // kanban #3924: its own hosted Next Block versions, from their manifests
    // Read once, and made on the first ask if the file has none. A node that
    // could not sign would have to answer a checkpoint with something other
    // than a receipt, and there is no such answer.
    this.identity = nodeIdentity(db);
    // A REFUSED BATCH'S PRICES ARE NOT CHECKED AGAIN, AND A COMMITTEE SIGNATURE THAT STOOD IS NOT VERIFIED AGAIN (kanban #3868, audit
    // r40-attest-4): the #3302 skip covers only a batch the seat holds, so a player's own signed frame of ~90 good attestations and one junk
    // one was refused after ~600 schnorr checks on every copy (402.6 ms a 61.7 kB frame against 1.09 ms for junk). Seat-local memos only:
    // checkBatchPrices is a pure function of the batch, the round's contract and the seat's feed setting, so the answer is the same.
    this.delaysTold = new Set();   // runs whose arrival of inputs was logged (kanban #7002), at most 1,000 names
    this.refusedPriceBatches = new Map();   // batch id hex + feed flag -> why, at most PRICE_MEMO_REFUSED
    this.priceSigsStood = new Set();        // key|msg|sig hex of a schnorr check that held, at most PRICE_MEMO_SIGS
    // the moves of rows made ACCEPTED on a history txid before #1249, put right once at open (kanban #1275)
    try { const fixed = this.repairAcceptedMoves(); if (fixed) console.log(`#1275 [settlement] ${fixed} ACCEPTED row(s) had another txid's moves: rewritten from the history`); } catch { /* a store without those tables */ }
  }

  /**
   * WHAT THE CENSUS ASSIGNED FOR THIS ROUND, written once by whoever derived it.
   *
   * The keys are the census's, not a list off the contract: `contract.nodes`
   * is what a round's author wrote down, and letter 26's ruling is that the
   * assigned set is the only list that counts. Kept here so `takeReceipt` and
   * the verdict read the same answer instead of each deciding for itself.
   */
  recordSignerNodes(roundIdBytes, keys) {
    if (!Array.isArray(keys) || !keys.length)
      throw new Error('a round is assigned the keys the census gave, not none');
    const put = this.db.prepare('INSERT OR IGNORE INTO signer_nodes (round_id, pubkey) VALUES (?, ?)');
    for (const k of keys) {
      if (!(k instanceof Uint8Array) || k.length !== 32)
        throw new Error('a signer node is a 32-byte key');
      put.run(roundIdBytes, k);
    }
    if (this.seatedSince) { if (this.seatedSince.size >= SEATED_SINCE_MOST) this.seatedSince = null; else this.seatedSince.add(toHex(roundIdBytes)); }
    return keys.length;
  }

  /**
   * A V2 ROUND'S SEATS, WRITTEN IN BY THIS SEAT (2026.0.2RULED 2026-10-13: "Seats and the page work out
   * who serves from the census and the beacon ... Thresholds count the 7 seated nodes"). The contract names no draw; this
   * seat's own answer - the draw's first seats at the beacon, the certified seated set once the seating stands - goes into
   * its stored contract's `nodes` and into the signer nodes, so every count that reads them counts those seats. The round's
   * id does not move: a v2 id hashes the contract without `nodes`. A v1 round is never rewritten. Answers whether it changed.
   */
  seatDrawFree(roundIdBytes, keys) {
    const row = this.get(roundIdBytes);
    if (!row) return false;
    const c = decodeRoundContract(new Uint8Array(row.contract));
    if (!namesNoDraw(c)) return false;
    const want = [...keys].map((k) => toHex(k)).sort();
    const had = [...(c.nodes || [])].map((k) => toHex(k)).sort();
    const recorded = this.signerNodes(roundIdBytes).map((k) => toHex(k)).sort();
    if (want.join() === had.join() && want.join() === recorded.join()) return false;
    const bytes = encodeRoundContract({ ...c, nodes: keys });
    // ONE TRANSACTION FOR THE WRITE-IN (kanban #786, measured 2026-10-30 03:2xZ on second-host seat 3 over 60 s: 71 write-ins a minute, each an
    // UPDATE, a DELETE and ~6 INSERTs - 8 commits writing the same table and index pages into the WAL 8 times): one commit, unless the
    // caller already holds a transaction
    transact(this.db, () => {
      this.db.prepare('UPDATE rounds SET contract = ? WHERE round_id = ?').run(bytes, roundIdBytes);
      this.db.prepare('DELETE FROM signer_nodes WHERE round_id = ?').run(roundIdBytes);
      this.recordSignerNodes(roundIdBytes, keys);
    });
    this.contracts.delete(this.hexOf(roundIdBytes));
    this.openSeq++;
    return true;
  }

  /** The assigned keys, or an empty list if this node was never assigned that round. */
  signerNodes(roundIdBytes) {
    return this.db.prepare('SELECT pubkey FROM signer_nodes WHERE round_id = ? ORDER BY pubkey')
      .all(roundIdBytes).map((r) => new Uint8Array(r.pubkey));
  }

  /**
   * The stored rounds with no signer nodes whose committee time is `fromMs` (a BigInt) or later, as { round_id, contract } rows. The time is
   * read off the stored bytes first, so a round long past costs no look into signer_nodes and no row (kanban #5530). A contract too short to
   * hold it, or one that does not decode, may be among them or not: the caller decodes.
   */
  unassignedRounds(fromMs) {
    return this.db.prepare(UNASSIGNED_ROUNDS).all(committeeTimeFrom(fromMs), 0, Number.MAX_SAFE_INTEGER);
  }

  /** This node's public key, which is what a client checks a receipt against. */
  get pubkey() { return this.identity.pubkey; }

  /**
   * The receipt for a mark: made once, kept, and re-served ever after.
   *
   * `IMPLEMENTATION.md` gives the wire as `S -> C RECEIPT { checkpoint_hash,
   * received_at, node_sig }`, and section 10 says what it is FOR: it proves
   * the player committed to that state at approximately that real time. So a
   * re-sent mark must get the same time back, not a new one - two times for
   * one commitment is exactly the claim the receipt is supposed to make
   * unambiguous. The store is what makes that true rather than a promise.
   *
   * What is signed is the tagged `receiptId`, not the raw encoding, for the
   * reason every other signature in this protocol is: a signature over bytes
   * can be replayed as a signature over a different object that happens to
   * encode the same way.
   */
  receiptFor(id) {
    const kept = this.db.prepare(
      'SELECT bytes FROM receipts WHERE checkpoint_id = ? AND node_pubkey = ?')
      .get(id, this.identity.pubkey);
    if (kept) return new Uint8Array(kept.bytes);

    const r = {
      checkpointId: id,
      receivedAtMs: BigInt(this.now()),
      nodePubkey: this.identity.pubkey,
    };
    const bytes = joinSignedReceipt(
      encodeCheckpointReceipt(r), schnorr.sign(receiptId(r), this.identity.secret));
    this.db.prepare('INSERT INTO receipts (checkpoint_id, node_pubkey, bytes) VALUES (?, ?, ?)')
      .run(id, this.identity.pubkey, bytes);
    return bytes;
  }

  /**
   * A receipt from SOMEBODY ELSE, offered by a peer.
   *
   * Section 10's gossip is what makes a player's equivocation surface quickly
   * rather than at settlement, and section 13C counts a chain as canonical
   * when it carries receipts from at least five committee nodes - so a node
   * has to be able to hold receipts it did not issue.
   *
   * It is stored only after the same three checks a client makes, and for the
   * same reason: a receipt is evidence, and evidence taken on trust is not
   * evidence. The mark must be one this node holds, or there is nothing for
   * the receipt to be about and no contract to read a committee from; the
   * signer must be on THAT round's committee, which the node reads off the
   * round contract it already stores; and the signature must verify.
   *
   * A repeat is byte-identical and a no-op. A DIFFERENT receipt from the same
   * member for the same mark is that member contradicting itself, and it is
   * refused by name rather than stored beside the first.
   */
  /**
   * THIS VERY RECEIPT, BYTE FOR BYTE, ALREADY HELD (kanban #1569): the /play door asks before it takes one, so a public
   * receipt sent again and again starts no new replay - only a receipt that adds something can complete a run.
   */
  holdsReceipt(bytes) {
    if (!(bytes instanceof Uint8Array) || bytes.length !== SIGNED_RECEIPT_BYTES) return false;
    let r, body;
    try { body = splitSignedReceipt(bytes).body; r = decodeCheckpointReceipt(body); } catch { return false; }
    const row = this.db.prepare('SELECT bytes FROM receipts WHERE checkpoint_id = ? AND node_pubkey = ?').get(r.checkpointId, r.nodePubkey);
    // THE SAME RECEIPT RE-SIGNED IS THE SAME RECEIPT (kanban #2742, #1489 r6-play-11): BIP-340 takes fresh aux randomness, so a seat re-signing
    // its own receipt body made new bytes each time - not held by a byte compare, and every copy queued a whole-run replay (20 copies, 20
    // replays, 0 results). The body (one node's word on one checkpoint) is compared; its signature adds nothing a held one did not.
    if (!row) return false;
    try { return Buffer.from(splitSignedReceipt(new Uint8Array(row.bytes)).body).equals(Buffer.from(body)); } catch { return false; }
  }

  takeReceipt(bytes) {
    if (bytes.length !== SIGNED_RECEIPT_BYTES)
      throw new Error(`a signed receipt is ${SIGNED_RECEIPT_BYTES} bytes, got ${bytes.length}`);
    const { body, signature } = splitSignedReceipt(bytes);
    const r = decodeCheckpointReceipt(body);

    const mark = this.db.prepare(
      'SELECT round_id FROM checkpoints WHERE checkpoint_id = ?').get(r.checkpointId);
    if (!mark) {
      // KEPT, NOT DROPPED. This is 13B's divergence signal: a committee member
      // has receipted a mark this node never got, which is what a player
      // sending two chains to disjoint subsets looks like from here. The
      // signature is checked under the key the receipt names - the only check
      // available without a round to read a committee from - and it is filed
      // unattributed until the mark itself turns up.
      // A COMMITTEE MEMBER'S, NOT ANY KEY'S (kanban #3862, #1489 r30-play-2): #2151 gave carryReceipts this rule, the /play door had none -
      // a stranger signing 4096 receipts with fresh keys flushed every real one out (FOREIGN_RECEIPTS_KEPT). The mark's round is unknown
      // here, so the signer must be on the assigned committee of SOME round this seat holds; anyone else is refused before the verify.
      // kanban #4375, #7631: read from the small table of those keys (committee-keys.js), which outlives its rounds. While that is still being filled from
      // an older store a key it does not hold is no stranger yet: its receipt costs the verify, as before #3862
      if (onCommitteeHere(this.db, r.nodePubkey) === false)
        throw new Error(`the receipt from ${toHex(r.nodePubkey)} is signed by no committee member this node knows`);
      if (!verifyNode(signature, receiptId(r), r.nodePubkey))
        throw new Error(`the receipt from ${toHex(r.nodePubkey)} does not verify`);
      this.db.prepare(
        'INSERT OR IGNORE INTO foreign_receipts '
        + '(checkpoint_id, node_pubkey, bytes, seen_ms) VALUES (?, ?, ?, ?)')
        .run(r.checkpointId, r.nodePubkey, bytes, this.now());
      // AND NOT FOREVER, NOT WITHOUT BOUND (kanban #1274, audit 4 #1257 outsider-2): the receipt's key is any key that signs it, and its checkpoint
      // id any 32 bytes, so a /play client wrote a row per frame for as long as it liked - never pruned, every row served at GET /foreign-receipts.
      // At most FOREIGN_RECEIPTS_KEPT are kept, none older than a day; the oldest go first (measured live: 224 rows on seat A1)
      this.db.prepare('DELETE FROM foreign_receipts WHERE seen_ms < ?').run(Number(this.now()) - FOREIGN_RECEIPTS_MAX_AGE_MS);
      const over = this.db.prepare('SELECT COUNT(*) AS n FROM foreign_receipts').get().n - FOREIGN_RECEIPTS_KEPT;
      if (over > 0) this.db.prepare('DELETE FROM foreign_receipts WHERE rowid IN (SELECT rowid FROM foreign_receipts ORDER BY seen_ms LIMIT ?)').run(over);
      throw new Error('a receipt for a mark this node has not got');
    }

    // THE ASSIGNED KEYS, NOT THE CONTRACT'S LIST.
    //
    // `contract.nodes` is what a round's author wrote down; the committee is
    // what THE CENSUS ASSIGNED at `census_height` (26's ruling). A key on the
    // contract that the chain did not assign is a stranger, and a node that
    // was never assigned this round has no committee to check against - so it
    // refuses rather than falling back to the author's list, which is the back
    // door this replaces.
    const roundId = new Uint8Array(mark.round_id);
    const committee = this.signerNodes(roundId);
    if (!committee.length)
      throw new Error('this node has not been assigned that round, so it knows no committee for it');
    if (!committee.some((n) => same(n, r.nodePubkey)))
      throw new Error(
        `${toHex(r.nodePubkey)} is not on this round's committee`);

    // THE SAME RECEIPT AGAIN IS NOT VERIFIED AGAIN (2026-10-02, the join's 2-3 s: "Cut whatever is between the click and
    // the loaded round"): a close retried for a run held short of final re-took every peer's receipts each time, and each
    // signature verified on the loop - 0.8-1.1 s held at a time on testnet4 seats (close take receipts), every PLAY behind it
    // waiting. Byte for byte the one this node verified and stored, it is answered as stored; any other bytes for the same
    // mark and node go the whole way, so a second, different receipt is still checked and caught.
    const already = this.db.prepare('SELECT bytes FROM receipts WHERE checkpoint_id = ? AND node_pubkey = ?').get(r.checkpointId, r.nodePubkey);
    if (already && Buffer.from(already.bytes).equals(Buffer.from(bytes))) return 'held';

    let ok = false;
    ok = verifyNode(signature, receiptId(r), r.nodePubkey);
    if (!ok) throw new Error(`the receipt from ${toHex(r.nodePubkey)} does not verify`);

    const held = this.db.prepare(
      'SELECT bytes FROM receipts WHERE checkpoint_id = ? AND node_pubkey = ?')
      .get(r.checkpointId, r.nodePubkey);
    if (held) {
      // WHAT WAS SIGNED, not the signature over it. BIP-340 is randomised, so
      // one node signing one receipt twice produces two different signatures -
      // and comparing the signed BYTES called that "receipted differently",
      // which is an equivocation charge against a node that said the same
      // thing twice. Equivocation is two different BODIES; two signatures over
      // one body are two ways of saying it.
      const heldBody = splitSignedReceipt(new Uint8Array(held.bytes)).body;
      if (same(heldBody, body)) return 'held';
      throw new Error(
        `${toHex(r.nodePubkey)} has already receipted ${toHex(r.checkpointId)} differently`);
    }

    this.db.prepare('INSERT INTO receipts (checkpoint_id, node_pubkey, bytes) VALUES (?, ?, ?)')
      .run(r.checkpointId, r.nodePubkey, bytes);
    return 'held';
  }

  /**
   * Every receipt this node holds for an entry's marks, in tick order and then
   * by signer, as fixed-size records back to back - the same shape
   * `checkpoints` comes back in, so a reader cuts them apart without a framing
   * rule to agree on first.
   *
   * This is what a reconnecting client asks for. Its receipts are the only
   * thing it cannot rebuild by itself: it can recompute every mark it sent,
   * but not a signature over one.
   */
  receipts(roundId, entryId) {
    const rows = this.db.prepare(
      'SELECT r.bytes bytes FROM receipts r JOIN checkpoints c '
      + 'ON c.checkpoint_id = r.checkpoint_id '
      + 'WHERE c.round_id = ? AND c.entry_id = ? ORDER BY c.tick, r.node_pubkey')
      .all(roundId, entryId);
    const out = new Uint8Array(rows.length * SIGNED_RECEIPT_BYTES);
    rows.forEach((row, i) => out.set(new Uint8Array(row.bytes), i * SIGNED_RECEIPT_BYTES));
    return { count: rows.length, bytes: out };
  }

  /**
   * How many DIFFERENT committee members have receipted a mark.
   *
   * Section 13C: the canonical transcript is the longest chain carrying
   * receipts from at least five committee nodes. This counts; it does not
   * decide. Whether five is enough for a given round is the committee's
   * business and needs the other six nodes to exist, which is the next
   * sub-item and not this one.
   */
  receiptCount(checkpointId) {
    return this.db.prepare(
      'SELECT COUNT(DISTINCT node_pubkey) n FROM receipts WHERE checkpoint_id = ?')
      .get(checkpointId).n;
  }

  /** kanban #2550: did this node refuse this mark itself as one that does not follow the chain head (kept in offered_marks)? */
  refusedOfferedMark(checkpointIdBytes) {
    return !!this.db.prepare('SELECT 1 FROM offered_marks WHERE checkpoint_id = ? LIMIT 1').get(checkpointIdBytes)
      || !!this.db.prepare('SELECT 1 FROM refused_mark_ids WHERE checkpoint_id = ? LIMIT 1').get(checkpointIdBytes);   // kanban #3013
  }

  /**
   * Opens a round. Returns its id - the tagged hash of the contract.
   *
   * Opening the same contract twice is the SAME round, not a conflict: the id
   * is the hash of the contract, so a repeat cannot mean anything else. It
   * writes nothing and answers the same id, for the same reason a repeated
   * batch answers zero - a client that never learned whether its message
   * arrived is right to send it again, and a node that punishes that is
   * making the client guess.
   */
  /** Does the store hold this round (by id)? A read of one key - no contract decoded. */
  has(roundIdBytes) {
    if (!this.hasStmt) this.hasStmt = this.db.prepare('SELECT 1 FROM rounds WHERE round_id = ? LIMIT 1');
    return Boolean(this.hasStmt.get(roundIdBytes));
  }

  open(contract) {
    // A ROUND NOBODY CAN JOIN IS NOT A ROUND. 5A.5: entry opens when the
    // committee forms, and `start_time >= committee_time + min_entry_window`
    // is the time anybody has to use it. A contract that leaves none is
    // refused here rather than stored and discovered later by a player whose
    // entry can never be built.
    const windows = roundWindowsAreValid(contract);
    if (!windows.ok) throw new Error(windows.why);

    // AND A ROUND THAT SAYS A RUN IS SOME OTHER LENGTH IS NOT A SHORTER ROUND.
    // The simulator ends every run at its own BLOCK_TICKS whatever a contract
    // claims, so a contract naming a different number is a second clock: this
    // node would bound batches with one number while the run really ended at
    // another. Measured before this existed: 9000, 4500 and 1 were all
    // accepted here.
    // THE ROUND'S OWN CORE AND CONFIG say how long a run is (M3 R1 R3), not the truck's rules.
    const runs = pluginForRound(contract, this.plugins);
    if (!runs.ok) throw new Error(runs.why);
    // THE ROUND'S RUN LENGTH ON THE CORE IT NAMES (the 82/90 fork): any the core takes - the old core only its own. An
    // attested round (§0A.7a) has no core and no run, so no length to fit.
    if (!runs.attested && !runs.headToHead) {
      // kanban #3766: reuse the answer POST /round's runLengthFitsAsync already got instead of re-asking on the seat's thread
      const runLength = takeRunLength(contract, runs.core, runs.config, contract.blockTicks)
        ?? runLengthFits(runs.core, runs.config, contract.blockTicks);
      if (!runLength.ok) throw new Error(runLength.why);
    }
    // A HEAD-TO-HEAD ROUND HAS NO RUN: its end is its reveal deadline, which may lie no further from its entry
    // close than its game's reveal window
    // AND ITS OBJECTION WINDOW IS ITS GAME'S (§13A, RULED 2026-11-10, kanban #1398): a replayed game exactly 600 s; a head-to-head game 60 s
    // (5 s on a regtest) or 600 s
    { const regtest = contract.networkId instanceof Uint8Array && contract.networkId.length === NETWORK_ID_REGTEST.length && contract.networkId.every((b, i) => b === NETWORK_ID_REGTEST[i]);
      const fits = objectionWindowFits(contract.objectionWindowMs, { headToHead: !!runs.headToHead, regtest });
      if (!fits.ok) throw new Error(fits.why); }
    if (runs.headToHead) {
      const span = BigInt(roundEndMs(contract)) - contract.entryCloseMs;
      if (span < H2H_REVEAL_MIN_MS || span > runs.plugin.manifest.revealWindowMs)
        throw new Error(`that round gives its reveals ${span} ms after entry close; game "${runs.plugin.manifest.gameName}" allows ${H2H_REVEAL_MIN_MS} to ${runs.plugin.manifest.revealWindowMs}`);
    }

    // AND IT MAY NOT SEAT MORE SIGNER NODES THAN IT HAS SLOTS (§22A: "Not seven census slots when the round
    // is 2-of-2"). A fee lock is sized for the same seats the settlement pays, so a contract that names seven
    // seats on a two-slot round mints a lock divided seven ways and pays seats that never sat. Measured before
    // this line: `feeLockPays` read `contract.nodes` alone and answered `pays true, signerNodes 7` for exactly
    // that contract. Refused here, with the round, rather than found later in the settlement.
    const seats = sittingSeatsFitTheSlots(contract);
    if (!seats.ok) throw new Error(seats.why);

    const bytes = encodeRoundContract(contract);
    const id = roundId(contract);
    // ONE LATE DAY A GAME A DAY (kanban #4911, spec comment 14849 point 2): a testnet4 late day round (day-round.js lateDayFits) is refused while
    // this seat holds another late day round of the same game ending at the same midnight - asked only for a late round not held yet
    if (runs.day && runs.day.late && !this.has(id)) {
      const other = this.lateDayHeld(contract, runs.day);
      if (other) throw new Error(`a late day round of that game for ${new Date(Number(runs.day.startMs)).toISOString().slice(0, 10)} is already held (${other.slice(0, 16)}): one a game a day`);
    }
    // kanban #5836: the round's census root kept by its rowid with it (round-census.js), so the stall book reads a root's rounds by SQL
    const added = transact(this.db, () => {
      const a = this.db.prepare('INSERT OR IGNORE INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, ?, ?)')
        .run(id, bytes, OPEN, this.now());
      if (a.changes) indexRoundCensus(this.db, a.lastInsertRowid);
      return a;
    });
    if (added.changes) { this.openSeq++; this.openList.askedMs = 0; }   // this store's own write: the next openHeld asks at once
    return id;
  }

  /** Another late day round of `contract`'s game ending with `day` (kanban #4911) this seat holds: its id (hex), else null. Reads the rounds opened in the last 48 h that carry the game's id. */
  lateDayHeld(contract, day) {
    const own = toHex(roundId(contract)), gid = Buffer.from(contract.gameId), gidHex = toHex(contract.gameId);
    for (const r of this.db.prepare('SELECT round_id, contract FROM rounds WHERE opened_ms >= ?').iterate(this.now() - 2 * 86400000)) {
      if (Buffer.from(r.contract).indexOf(gid) < 0) continue;
      const h = toHex(new Uint8Array(r.round_id));
      if (h === own) continue;
      let c; try { c = decodeRoundContract(new Uint8Array(r.contract)); } catch { continue; }
      if (!(c.gameId instanceof Uint8Array) || toHex(c.gameId) !== gidHex) continue;
      const d = this.dayOf(c);
      // kanban #4912: a late round above the version its game's client speaks (04a7a92e: 41 over Orange Pill Run v3's 40) is no late day of the game
      if (d && d.late && d.endMs === day.endMs && !this.aboveGameMost(c)) return h;
    }
    return null;
  }

  /** Is the round written above the most its game version speaks (game-protocol-most.js, kanban #4502/#4912)? false when no most is known. */
  aboveGameMost(c) {
    const f = pluginForRound(c, this.plugins);
    const most = f && f.plugin && f.plugin.manifest ? protocolMostOf(f.plugin.manifest) : null;
    return Number.isInteger(most) && Number(c.protocolVersion) > most;
  }

  get(id) {
    const row = this.db.prepare('SELECT * FROM rounds WHERE round_id = ?').get(id);
    if (!row) return null;
    if (row.state === OPEN) return this.contractOf(id, row) ? row : null;
    return parses(row.contract) ? row : null;
  }

  /** A round id's hex, kept for the open list's id objects. */
  hexOf(id) {
    let h = this.hexOfId.get(id);
    if (h === undefined) { h = toHex(id); if (typeof id === 'object') this.hexOfId.set(id, h); }
    return h;
  }

  /**
   * A HELD ROUND'S CONTRACT, DECODED (kanban #742): once per open round, then the kept object; a closed round's is decoded on each
   * ask (nothing of it is kept). null for no such round, or a contract this network cannot parse. `row`: the round's row when the
   * caller already read it. The object is shared - read it, never change it.
   */
  contractOf(id, row = undefined) {
    const k = id instanceof Uint8Array ? this.hexOf(id) : null;
    if (k !== null && this.contracts.has(k)) return this.contracts.get(k);
    const r = row === undefined ? this.db.prepare('SELECT contract, state FROM rounds WHERE round_id = ?').get(id) : row;
    if (!r) return null;
    let c; try { c = decodeRoundContract(new Uint8Array(r.contract)); } catch { c = null; }
    if (k !== null && r.state === OPEN) this.contracts.set(k, c && this.interner.share(c));
    return c;
  }

  /** Lets go of what is kept of a round (deleted from the store). */
  forget(id) { if (id instanceof Uint8Array || typeof id === 'string') this.contracts.delete(typeof id === 'string' ? id : this.hexOf(id)); }

  /**
   * THE OPEN ROUNDS' IDS, KEPT (kanban #742): read again only once their count or newest row moved; the ids are the same objects
   * from one read to the next while their rounds stay open. What is kept of rounds no longer open is let go on each read.
   */
  openHeld() {
    // ASKED AT MOST EVERY OPEN_HELD_MS (kanban #786, a seat's 30 s profile 2026-10-29 01:1xZ: openHeld 5 % of the CPU, its COUNT over the
    // open rows run by every sweep and every listing): a round opened or closed in the last quarter second is seen on the next ask
    const nowMs = Date.now();
    // INSIDE A TRANSACTION EVERYTHING IS READ AND NOTHING KEPT (kanban #5233): a rollback would leave a list the table never held
    const inside = this.db.isTransaction, age = nowMs - (this.openList.askedMs || 0);
    if (inside) this.openList.key = null;
    if (this.openList.key !== null && age >= 0 && age < Round.OPEN_HELD_MS) return this.openList.ids;   // below 0: the clock was set back
    const q = this.db.prepare('SELECT count(*) AS n, max(rowid) AS m FROM rounds WHERE state = ?').get(OPEN);
    const key = `${q.n}:${q.m}`;
    // a newest row that was deleted gives its rowid to the next round: count and rowid alone would then show the old list as unmoved
    const idAt = (rowid) => { const r = this.db.prepare('SELECT lower(hex(round_id)) AS h FROM rounds WHERE rowid = ?').get(rowid); return r ? r.h : null; };
    if (this.openList.key !== null && this.openList.m !== null && idAt(this.openList.m) !== this.openList.newest) this.openList.key = null;
    if (this.openList.key === key) { this.openList.askedMs = nowMs; return this.openList.ids; }
    // ONLY ROUNDS ADDED, NONE CLOSED (the series writers open rounds all the time): the new rows appended, not the whole list read again
    // AND THE ROUNDS THIS STORE CLOSED, TAKEN OUT (kanban #791, allocation sampled 2026-10-30 02:3xZ on test host seat 6: openHeld 46 MB
    // in 30 s - an RPS grid closes a round every few seconds, and each close made the next ask read all ~24,000 open rows again): what
    // close() closed is dropped from the kept list. The count check stands: a round closed or deleted any other way reads the whole list.
    if (this.openList.key !== null && Number.isInteger(this.openList.m) && q.m >= this.openList.m) {
      const fresh = q.m > this.openList.m
        ? this.db.prepare('SELECT lower(hex(round_id)) AS h, opened_ms AS o FROM rounds WHERE state = ? AND rowid > ? ORDER BY opened_ms').all(OPEN, this.openList.m) : [];
      const gone = this.closedSinceList;
      const kept = gone.size ? this.openList.ids.filter((id) => !gone.has(this.hexOf(id))) : this.openList.ids;
      if (kept.length + fresh.length === q.n && (!fresh.length || fresh[0].o >= (this.openList.lastOpenedMs ?? -Infinity))) {
        const ids = kept === this.openList.ids ? kept.slice() : kept;
        for (const r of fresh) { const id = fromHex(r.h); this.hexOfId.set(id, r.h); ids.push(id); }
        this.closedSinceList = new Set();
        this.openList = { key, ids, m: q.m, newest: idAt(q.m), askedMs: nowMs, lastOpenedMs: fresh.length ? fresh[fresh.length - 1].o : this.openList.lastOpenedMs };
        return ids;
      }
    }
    this.closedSinceList = new Set();
    const had = new Map();
    for (const id of this.openList.ids) had.set(this.hexOf(id), id);
    const ids = [];
    let lastOpenedMs = null;
    for (const r of this.db.prepare('SELECT lower(hex(round_id)) AS h, opened_ms AS o FROM rounds WHERE state = ? ORDER BY opened_ms').all(OPEN)) {
      let id = had.get(r.h);
      if (!id) { id = fromHex(r.h); this.hexOfId.set(id, r.h); }
      ids.push(id); lastOpenedMs = r.o;
    }
    const open = new Set(ids.map((id) => this.hexOf(id)));
    for (const k of this.contracts.keys()) if (!open.has(k)) this.contracts.delete(k);
    this.openList = { key: inside ? null : key, ids, m: q.m, newest: idAt(q.m), askedMs: nowMs, lastOpenedMs };
    return ids;
  }

  /**
   * THE ROUNDS THIS STORE CLOSED SINCE `seq` (a closeSeq read earlier), as a Set of hex - or null when more were closed since than the
   * log keeps (kanban #791: a listing's kept scan drops them instead of being built again on every close).
   */
  closedSince(seq) {
    const n = this.closeSeq - seq;
    if (n <= 0) return new Set();
    if (n > this.closedLog.length) return null;
    return new Set(this.closedLog.slice(this.closedLog.length - n));
  }

  /** How many rounds the store held open at the last read of the open list (what per-round caches are bounded by). */
  get openCount() { return this.openList.ids.length; }

  /**
   * Takes an entry. Refused after the round is closed, and refused twice.
   * `accepted`: AN ENTRY THE ROUND HAS ACCEPTED (§17, kanban #1071), brought from a peer by entry-relay.js once the threshold of seats signed results naming
   * it. What only a door decides goes - the round being open, entry close, a table this seat thinks is full - and everything about the entry itself stays:
   * the stake, the fee, the handout, the commitment, every item's owner signature.
   */
  /** What was answered per round about a game this seat may not have hosted then (kanban #7586). */
  forgetGameAnswers() { this.dayKept = null; }

  /**
   * THE DAY ROUND A ROUND IS (kanban #3990): day-round.js dayRoundOf over the manifest of the game this seat hosts it under - its times,
   * run, attempts - or null for every other round (and for a round whose game this seat does not host). `c` decoded or its bytes.
   */
  dayOf(c) {
    let contract = c;
    if (c instanceof Uint8Array || Buffer.isBuffer(c)) {
      // kept per contract's bytes (a batch asks it for every frame), as factsOf keeps the run length
      const key = Buffer.from(c).toString('base64'), dayKept = this.dayKept || (this.dayKept = new Map());
      if (dayKept.has(key)) return dayKept.get(key);
      try { contract = decodeRoundContract(new Uint8Array(c)); } catch { contract = null; }
      const got = contract ? this.dayOf(contract) : null;
      dayKept.set(key, got);
      if (dayKept.size > 4096) dayKept.delete(dayKept.keys().next().value);
      return got;
    }
    if (!contract || !(contract.gameId instanceof Uint8Array)) return null;
    const plugin = this.plugins instanceof Map ? this.plugins.get(Buffer.from(contract.gameId).toString('hex')) : null;
    if (!plugin || !plugin.manifest) return null;
    const d = dayRoundOf(contract, plugin.manifest);
    return d && d.ok ? d.day : null;
  }

  enter(contract, { accepted = false, stakeLockHeld = false, proof = null } = {}) {
    const round = this.get(contract.roundId);
    if (!round) throw new Error('no such round');
    // THE ENTRY PROOF (kanban #3824, RULED 2026-11-28): a round of ENTRY_PROOF_VERSION or later takes an entry only with its session key's signature
    // over its id - before any other check, on every path (the door, the relay, an entry taken past the door); kept beside the entry
    const proven = this.#entryProven(contract, round, proof);
    if (round.state !== OPEN && !accepted) throw new Error('the round is closed');

    // AND NOT BEFORE THE COMMITTEE EXISTS. `entry_open_time == committee_time`
    // is 5A.5's own equality, and it is not a preference: 23.1 encrypts the
    // preimage shares TO the settlement committee, so an entry built earlier
    // would be encrypted to nobody. The lobby shows "committee: pending" until
    // then and offers no entry button; this is the same rule at the door,
    // where it cannot be skipped by a client that does not draw a lobby.
    const asks = decodeRoundContract(new Uint8Array(round.contract));
    // AN ENTRY NAMING THE WEBSITE THAT BROUGHT IT ONLY ON A ROUND OF 2026.0.9 OR LATER: its seats are then only
    // nodes that pay the website its 20% of the nodes' fee; on an older round the key would be a promise nobody keeps
    if (contract.frontendPk && !(asks.protocolVersion >= FRONTEND_FEE_VERSION))
      throw new Error(`that entry names the website that brought it, and a round pays a website from protocol version ${FRONTEND_FEE_VERSION} on; this round runs ${asks.protocolVersion}`);
    // NOT A KEY THE ROUND'S OWN SIGNERS SIGN UNDER (kanban #6398): no settlement paying it could be signed. Refused where the entry comes
    // in; one a peer already took (`accepted`) is left as it is, so that no two seats differ in the entries they hold
    if (!accepted && contract.frontendPk && namesSignerKey(asks, contract.frontendPk))
      throw new Error('that entry names as its website a key the signers of this round sign under: name another payout key');
    // NO CLAIM KEY IN A ROUND THAT LOCKS TO NAMED SEATS (kanban #7803): its locks name the seats' own keys, so there is no attestation to name.
    // An entry a peer already took, or one this seat holds, is left as it is: a round's members never change by this rule
    if (!accepted && asks.stakeMsat > 0n && namedClaims(asks) && contract.claimKeyAttestationRef.some((b) => b !== 0)
      && !this.db.prepare('SELECT 1 FROM entries WHERE entry_id = ?').get(Buffer.from(entryId(contract))))
      throw new Error('claimKeyAttestationRef must be 32 zero bytes: that round locks to its named seats and has no claim key');
    // THE IDENTITY AN ENTRY PLAYS FOR (kanban #4281, RULED #4434 comment 13145): only on a round of version 40 or later, and only with that identity's
    // consent over this round and this entry's round key - the season books the entry to it, so a seat takes no identity its key did not sign for
    { const why = entryIdentityRefusal(contract, asks); if (why) throw new Error(why); }
    // THE ITEMS AN ENTRY PLAYS WITH (protocol 10): only on a round of version 10 or later, each an item the round's game
    // sells, bought by this entry's player - a purchase this seat keeps (POST /item-purchase) of this game's developer and name, whose
    // buyer signed for this entry (the owner's key is the same in every round, the entry's is fresh per round, so the
    // proof is the buyer's BIP340 signature over contracts.js entryItemDigest(round, entry key, purchase))
    if (contract.items) {
      if (!(asks.protocolVersion >= ITEMS_VERSION))
        throw new Error(`that entry plays with items, and a round takes items from protocol version ${ITEMS_VERSION} on; this round runs ${asks.protocolVersion}`);
      const g = pluginForRound(asks, this.plugins);
      if (!g.ok) throw new Error(g.why);
      const m = g.plugin.manifest;
      for (const it of contract.items) {
        if (!itemOf(m, it.itemId)) throw new Error(`game "${m.gameName}" sells no item "${it.itemId}"`);
        const kept = itemPurchaseKept(this.db, toHex(it.purchaseId));
        if (!kept || kept.itemId !== it.itemId || kept.gameName !== m.gameName || kept.gameDev !== toHex(m.gameDevPubkey))
          throw new Error(`purchase ${toHex(it.purchaseId).slice(0, 16)} of "${it.itemId}" is not one this seat keeps for this game: hand it to POST /item-purchase first`);
        if (!verifyNode(it.ownerSig, entryItemDigest({ roundId: contract.roundId, playerPubkey: contract.playerPubkey, purchaseId: it.purchaseId }), fromHex(kept.player)))
          throw new Error(`the item "${it.itemId}" is not signed for this entry by its owner ${kept.player.slice(0, 16)} (entryItemDigest)`);
      }
    }
    // AND NOT A ROUND WHOSE OBJECTION WINDOW IS NOT 600 000 ms (§13A, WINDOW-10-SPEC): one opened before the rule is held,
    // never entered.
    const windows = roundWindowsAreValid(asks);
    if (!windows.ok && /objection window/.test(windows.why)) throw new Error(windows.why);
    const opensAt = asks.committeeTimeMs;
    const now = BigInt(this.now());
    if (now < opensAt && !accepted)
      throw new Error(
        `that round's committee forms at ${opensAt} and it is ${now}: entry opens then`);
    // AND NOT WHEN 45 s OR LESS OF THE ROUND'S RUN REMAIN (2026-10-04 14:30: "Join closes when 45 s
    // remain. A player who would have 45 s or less left must not enter and waits for the next round"). Every run of the
    // round ends at its start + 82 s (lastTickOfRun), so an entry new to this node is refused from start + 37 s on
    // (LATE_JOIN_LAST_ENTRY_MS): at that instant 45 s remain. This replaces the 15 s grace after entry_close (start + 45 s,
    // which let an entry in up to start + 60 s with 22 s left); the series bytes still say start + 45 s, the door is
    // stricter. The same entry posted again - a retry, a reload's resend, a peer's copy - is still taken.
    // Only a series round whose entry closes after its start (a late-join series): a round closing entry at its start keeps the
    // old door, where a join held to the start may land its entry a few seconds after it.
    // A late-join series closes entry exactly LATE_JOIN_MS after its start (series.js); a grid series names its
    // own window and keeps the old door, as its rounds had it when each was published alone.
    const lateJoin = asks.seriesId instanceof Uint8Array && typeof asks.entryCloseMs === 'bigint' && asks.entryCloseMs - asks.startTimeMs === LATE_JOIN_MS;
    if (lateJoin && !accepted && !this.db.prepare('SELECT 1 FROM entries WHERE entry_id = ?').get(Buffer.from(entryId(contract)))) {
      const lastEntry = asks.startTimeMs + LATE_JOIN_LAST_ENTRY_MS;
      if (now >= lastEntry)
        throw new Error(`that round's entry closed at ${lastEntry} (start + ${LATE_JOIN_LAST_ENTRY_MS} ms: 45 s or less of its run left) and it is ${now}`);
      // AND A LATE ENTRY JOINS WHERE THE ROUND IS ("A later join does not extend the round. The late joiner has
      // less time"): its join tick is no earlier than the round's ticks already gone, less LATE_ENTRY_TICK_SLACK_MS for
      // the device's clock and the post; its run is then blockTicks - joinTick and ends with the round's.
      if (now > asks.startTimeMs) {
        const gone = now - asks.startTimeMs > LATE_ENTRY_TICK_SLACK_MS ? ticksForMs(now - asks.startTimeMs - LATE_ENTRY_TICK_SLACK_MS).ticks : 0n;
        if (BigInt(contract.joinTick) < gone)
          throw new Error(`that entry joins at tick ${contract.joinTick}, and ${now - asks.startTimeMs} ms of the round have gone: `
            + `a late entry joins at tick ${gone} or later, and its run ends with the round's`);
      }
    }

    // NO ENTRY NEW TO THIS SEAT AFTER ITS ROUND'S ENTRY CLOSE, FOR EVERY GAME (kanban #1216, audit 3 #1210 CONSENSUS-1): a replayed game's grid round
    // took an entry new to a seat until the round closed, so a player could post an entry and its lock to 4 seats only, play there, and post it to a
    // 5th once the run had won (paid), or not (VOID: the stake back) - a free option in every paid round. ENTRY_CLOSE_GRACE_MS lets a join held to
    // the start land (measured over 7 days at the 7 fed A seats: of 7,608 paid entries the latest reached its seat 5 s after the entry close).
    // A late-join series has its own door above; an entry the round accepted (entry-relay) and the same entry posted again are still taken.
    const grace = this.entryCloseGraceMs === undefined ? null : this.entryCloseGraceMs;   // set by serve (main.js gives every seat ENTRY_CLOSE_GRACE_MS)
    if (grace !== null && !lateJoin && !accepted && now > asks.entryCloseMs + grace && !this.db.prepare('SELECT 1 FROM entries WHERE entry_id = ?').get(Buffer.from(entryId(contract))))
      throw new Error(`that round's entry closed at ${asks.entryCloseMs} (and ${grace} ms for a join on its way) and it is ${now}: an entry new to this seat is not taken`);

    // A DAY ROUND'S DOOR (kanban #3990, ruling 12010 items 2, 3, 5, 6): an entry new to this seat is one attempt - its index in range and not
    // one its player holds, its run after his previous run's end - taken from entry_open (and only once this seat holds the day's attested
    // level: `dayGate`, day-level.js entryOpen) until entry_close. The attempt and one-run-at-a-time rules hold for an accepted (relayed)
    // entry too, so every seat counts the same; the clock rules only at this seat's own door. The same entry posted again is still taken.
    { const day = this.dayOf(asks);
      if (day && !this.db.prepare('SELECT 1 FROM entries WHERE entry_id = ?').get(Buffer.from(entryId(contract)))) {
        if (contract.stakeMsat !== 0n) throw new Error('a day round is free: its entries stake nothing');
        // kanban #4601: AND ONLY WITH ITS ROUND KEY'S CONSENT - the attempts and one-run-at-a-time below count by player_pubkey, which the day board shows
        // to everyone; a stranger's free entry under a victim's round key (his own session key, the last entry tick) took the victim's day. On every
        // path, relayed copies too, so no seat counts an entry the round key did not sign for (entry-proof.js dayEntryPlayerHolds)
        if (requiresEntryProof(asks) && !dayEntryPlayerHolds({ entryId: entryId(contract), playerPubkey: contract.playerPubkey, proof: proven, verify: verifyNode }))
          throw Object.assign(new Error('a day round takes an entry only with its round key\'s consent: the entry proof is 128 bytes, the session key\'s signature '
            + 'then the round key\'s BIP340 signature over the entry id (ARENA/v1/DayEntryPlayer, kanban #4601)'), { code: ENTRY_PROOF });
        // kanban #4584: the player's own entries only (entriesOfKey, #4310), not every entry of the round decoded and filtered - a stranger's
        // free day-round entries (fresh keys all day) made each later door call, relayed copies included, grow with the day's entries.
        const held = this.entriesOfKey(contract.roundId, contract.playerPubkey)
          .map((r) => ({ attempt: r.entry.attempt, joinTick: r.entry.joinTick }));
        const fits = dayEntryFits({ day, entry: contract, held, nowMs: accepted ? day.entryOpenMs : now, slackMs: LATE_ENTRY_TICK_SLACK_MS });
        if (!fits.ok && !(accepted && /takes entries from|last entry was before|the round's clock is at/.test(fits.why))) throw new Error(fits.why);
        if (!accepted && typeof this.dayGate === 'function') { const g = this.dayGate(contract.roundId); if (g && g.ok === false) throw g.door ? Object.assign(new Error(g.why), { doorStatus: g.status }) : new Error(g.why); }
      } else if (!day && contract.attempt !== undefined && contract.attempt !== null) throw new Error('an attempt index belongs to an entry of a day round only');
    }

    // AND NO WORLD OF THE PLAYER'S OWN ON A SHARED-WORLD ROUND (2026-10-04: "the player chooses nothing about
    // the world"): under a config that makes one world per round (config v4) the entry's world secret must be 32 zero
    // bytes - the field is kept so every stored entry keeps its id, and a secret there could only be a player picking.
    // which configs share one world is the round's game's to say
    { const game = pluginForRound(asks, this.plugins);
      const fits = worldSecretFits(asks, contract.worldSecret, game.ok ? [...game.plugin.sharedWorld] : []); if (!fits.ok) throw new Error(fits.why);
      // AND THE COPIED-RUN RULE, ACCEPTED BEFORE STAKING (§13D, kanban #3615/#3612): an entry into a round written at protocol 39 or later
      // with a shared-world config names the rule's hash (as §13B binds equivocation_rule_hash); an entry into any other round names none,
      // so every entry keeps one encoding and a rule a round does not run is never signed for.
      { const governs = copiedRunApplies(asks, game.ok ? [...game.plugin.sharedWorld] : []);
        const named = contract.copiedRunRule instanceof Uint8Array;
        if (governs && !(named && Buffer.from(contract.copiedRunRule).equals(Buffer.from(copiedRunRuleHashFor(asks)))))
          throw new Error(`that round is a shared world at protocol ${asks.protocolVersion}: its entry names the copied-run rule (§13D) by its hash, and that one ${named ? 'names another' : 'names none'}`);
        if (!governs && named) throw new Error('that entry names the copied-run rule (§13D), and its round does not run it: only a shared-world round of protocol 39 or later does'); }
      // THE PICK (§0A.7a): an entry into an attested round backs one of its game's outcomes, by index; an entry
      // into a replayed round backs none - its result is its run
      const picked = contract.pick !== undefined && contract.pick !== null;
      if (game.ok && game.attested) {
        // A ROUND OF A TEMPLATE (feature 5) is picked among ITS OWN outcomes (contracts.js `event`), not the template's
        const outcomes = marketOfRound(game.plugin.manifest, asks).outcomes;
        if (!picked) throw new Error(`an entry into a round of attested game "${game.plugin.manifest.gameName}" backs one of its outcomes: it carries no pick`);
        if (contract.pick >= outcomes.length)
          throw new Error(`that entry picks outcome ${contract.pick}, out of range: game "${game.plugin.manifest.gameName}" has ${outcomes.length} outcomes (0 to ${outcomes.length - 1})`);
        // AND ONLY UNTIL THE ROUND'S ENTRY CLOSE (§0A.7a slice 2): the outcome may be taken from then on, so no pick after it
        if (typeof asks.entryCloseMs === 'bigint' && BigInt(this.now()) >= asks.entryCloseMs)
          throw new Error(`that round's entries closed at ${new Date(Number(asks.entryCloseMs)).toISOString()}: an attested round takes no pick after its entry close`);
        // AND NOT BEFORE ITS WINDOW OPENS (2026-10-11: "Der prediction market läuft immer z.B. zwischen 19:45 und 20:00.
        // Man darf davor und danach nicht am Markt teilnehmen und mit Wetten. Das ist die allgemeine Regel für prediction
        // markets"): a market on its game's period (attested.js marketWindowOf) takes a pick only from entry_close - period
        { const w = marketWindowOf(asks, game.plugin.manifest);
          if (w.ok && w.window && BigInt(this.now()) < w.window.startMs)
            throw new Error(`that market opens at ${new Date(Number(w.window.startMs)).toISOString()} and runs to ${new Date(Number(w.window.endMs)).toISOString()}: it takes no pick before its window`); }
        // AND NOT ONCE THE OUTCOME IS KNOWN HERE: a pick made after its attestation came is not a pick, it is a copy
        // (and a market on a game's held source result, feature 6 - its entries close before its source starts, so
        // this is the second guard)
        if (this.outcomeAttestations(contract.roundId).length || this.gameOutcomes(contract.roundId).length)
          throw new Error('that round\'s outcome is already attested at this signer node: it takes no pick after it');
        // A MARKET ORDER (comment 1127): a pick bought at a limit price on a two-outcome market - a whole cent,
        // at least 5 shares at its limit out of its stake less its fee, an expiry not past. A round is a book or a pool: it
        // takes orders or plain picks, never both, so its settlement is one or the other.
        const order = contract.limitPrice !== undefined && contract.limitPrice !== null;
        // ONLY ENTRIES BACKED BY A LOCK DECIDE IT (kanban #1270, audit 4 #1257 PLAYER-4): the door takes an entry before any lock is verified, so one
        // free plain pick with no lock behind it made a seat refuse every order of an Up/Down round - anyone could stop a market trading at no cost
        // (and a lockless order a pool's picks). An entry counts here once this seat has seen its stake
        // AND THE KIND IS THE CERTIFIED BATCHES' (§0A.7b, kanban #1411/#1417): a plain pick is refused once a certified batch holds an order here; an
        // order is taken while no batch is certified - a round that ends with none is a pool, and its orders' stakes come back
        // A ROUND THAT NAMES ITS KIND (kanban #1425, ruling #1417 for 2.0): the door refuses the other type outright, nothing inferred
        if (asks.marketKind === 'book' && !order) throw new Error('that round names itself an order book: it takes orders, not a plain pick');
        if (asks.marketKind === 'pool' && order) throw new Error('that round names itself a pool: it takes plain picks, not orders');
        if (!asks.marketKind && !order && typeof this.isBookRound === 'function' && this.isBookRound(contract.roundId))
          throw new Error('that round is an order book: it takes orders, not a plain pick');
        if (order) {
          // A SCALAR MARKET TRADES ITS TWO SIDES TOO (§0A.7e): a share is worth its side's part of a sat at the value
          // (book-ledger.js bookSettlement `scalar`); a round is still a book or a pool, never both
          if (outcomes.length !== 2) throw new Error(`the order book trades a two-outcome market, and game "${game.plugin.manifest.gameName}" has ${outcomes.length}`);
          const price = BigInt(contract.limitPrice);
          if (price < 1n || price >= PRICE_SCALE || price % TICK !== 0n)
            throw new Error(`a limit price is a whole cent below 1: ${contract.limitPrice} of ${PRICE_SCALE} is not`);
          const net = contract.stakeMsat - contract.feeMsat - contract.donationMsat;
          const shares = (net * PRICE_SCALE) / price / SHARE_MSAT;
          if (shares < MIN_SHARES) throw new Error(`an order buys at least ${MIN_SHARES} shares at its limit, and that one buys ${shares}`);
          if (contract.orderExpiryMs && contract.orderExpiryMs !== 0n && contract.orderExpiryMs <= BigInt(this.now()))
            throw new Error('that order\'s expiry has passed');
        }
      } else if (picked) throw new Error('that entry carries a pick, and its round is a replayed game\'s: its result is its run, not an outcome');
      // ONE ENTRY PER SESSION KEY, IN EVERY GAME (kanban #1479, feedback #007 by Hexbox Tools 2026-11-11 - one session key stood three times in a Rock Paper
      // Scissors round, rock, paper and scissors, and revealed only the winner; the owner 2026-11-11: "Auch bei allen anderen Spielen"): the same entry again - its
      // id - passes, as a resend after a reload does; another entry of the same session key in this round is refused. A client makes a new session key for every
      // entry (measured on seat 1: 7,326 entries of all games, no session key twice in a round), so only a forged second entry meets this. Entries a round
      // accepted and relayed are not touched.
      // BUT A SESSION KEY IS PUBLIC, AND AN ENTRY CARRIES NO SIGNATURE OF IT (kanban #1597, a bypass of #1479): GET /entry hands any entry's key to anyone,
      // so a copier who saw an honest entry at one seat posted an entry of his own naming the same key to a seat the honest one had not reached yet, and that
      // seat then refused the honest entry and every resend for good - fewer than the threshold of seats held it, and it was no member (§17). An earlier entry
      // of the key now holds it here only when it is more than the key's bare name: in a paying round only one backed by a lock at this seat (its stake seen
      // or its stake lock verified - what seats it, seatedEntriesOf), and in a free round only one that names the same player key - the same player entering
      // again, which is what #1479 saw. A lockless entry of another player that names the key shuts no one out; it can never play (every batch, mark,
      // reveal and address must be signed by the session key).
      // AND IN A PAYING ROUND TOO, ONLY ONE OF THE SAME PLAYER KEY (kanban #3825, a bypass of #1597): a lock proves only that someone paid, not that he owns
      // the key - the copier locked his own refundable stake and fee from his own player key, and the seat the copy reached first refused the honest entry
      // for good. An earlier entry holds the key only when it is backed by a lock (paying) AND names the same player key - a stake lock's refund key is
      // the entry's player key (stake-lock-signer-node.js), so a copier who also copies the player key pays the honest player. One player entering again
      // under one session key (#1479) is still refused; entries of other player keys are other players, as under fresh session keys (bypass-session-key-1).
      // READ BY THE PLAYER KEY, NOT THE WHOLE ROUND (kanban #4310, audit q92-outsider-entry-1): every entry of the round was decoded with its lock rows
      // for each door call, so a stranger's 5,000 free lockless entries in a paid round took the honest POST /entry from 0.95 ms to 32.5 ms. Only the
      // entries of this player key (entriesOfKey) are read; the seats (seatedEntriesOf) only when one of them names the same session key.
      // AND IN A FREE ROUND ONLY ONCE THE SESSION KEY HAS SIGNED FOR IT HERE (kanban #3682, a bypass of #1479 as #1597/#3825 left it): a player key is
      // as public as the session key - GET /entry hands both - so a copier who copied the player key too posted an entry of their own (their own preimage
      // and handout, another entry id) to a seat the honest free entry had not reached yet, and that seat refused the honest entry, its resends and the
      // relay's copy for good. A free round has no lock to tell them apart, and neither key is signed inside an entry, so an earlier free entry now
      // holds the key only once the key has signed something for it at this seat (sessionKeySigned: a batch, a mark, a payout address); before that
      // both are taken - the copy can never play. A player who enters again under a key that already played or named an address is still refused.
      if (!accepted) { const mine = entryId(contract);
        const twins = this.entriesOfKey(contract.roundId, contract.playerPubkey)
          .filter((x) => same(x.entry.sessionPubkey, contract.sessionPubkey) && !same(x.entryId, mine))
          .filter((x) => asks.stakeMsat !== 0n || this.sessionKeySigned(contract.roundId, x.entryId));
        const seatedIds = twins.length && asks.stakeMsat !== 0n ? new Set(this.seatedEntriesOf(contract.roundId, asks.stakeMsat).map((x) => toHex(x.entryId))) : null;
        if (twins.some((x) => !seatedIds || seatedIds.has(toHex(x.entryId))))
          throw new Error('that session key already has an entry in this round: one entry per session key'); }
      // THE HIDDEN MOVE: an entry into a head-to-head round names its commitment, before entry close, and the
      // round seats no more than its game's players; an entry into any other round names none
      const hidden = contract.commit !== undefined && contract.commit !== null;
      if (game.ok && game.headToHead) {
        const m = game.plugin.manifest;
        if (!hidden) throw new Error(`an entry into a round of head-to-head game "${m.gameName}" hides its move: it carries no commitment`);
        if (!accepted && typeof asks.entryCloseMs === 'bigint' && BigInt(this.now()) >= asks.entryCloseMs)
          throw new Error(`that round's entries closed at ${new Date(Number(asks.entryCloseMs)).toISOString()}: a head-to-head round takes no entry after it - the moves are being revealed`);
        // ONLY ENTRIES BACKED BY A LOCK TAKE A SEAT OF A PAYING ROUND (kanban #1437, audit 8 R3); which ones, the same at every seat: seatedEntriesOf (kanban #1588)
        const me = entryId(contract);   // seats counted by entry id (kanban #1479)
        // kanban #2691: a table is full only with entries whose stake is SEEN - one still waiting for its fee lock yields its seat (seatedEntriesOf)
        const seated = this.seatedEntriesOf(contract.roundId, asks.stakeMsat, { played: true }).filter((x) => !same(x.entryId, me)).length;
        if (seated >= m.players && !accepted) {
          // A PAID HEAD-TO-HEAD TABLE THAT FILLED AFTER THIS PLAYER'S HANDOUT (kanban #3681, bypass of #1485): two players both received 201 on
          // POST /handout (and passed the #3694 pre-lock recheck) while a seat was free, then both locked in the federation (2-3 s). The faster
          // filled the table; refusing the slower's POST /entry stranded its already-made stake and fee locks (POST /lock 404, no settlement forfeit).
          // On a paid round, tag the refusal with H2H_FULL_LOCK so POST /entry holds an entry with an accepted handout aside (or enters it once
          // the federation holds its own stake lock via `stakeLockHeld`). seatedEntriesOf / certifiedSeats still seat only the `players` lowest
          // entry ids (#2538, #3257), and the outside entry is signed VOID so both its stake and fee locks return at settlement (#1582, #2430).
          // Free rounds and entries with no accepted handout are still refused here.
          if (asks.stakeMsat === 0n) throw new Error(`that round already seats game "${m.gameName}"'s ${m.players} players`);
          if (!stakeLockHeld && !this.db.prepare('SELECT 1 FROM entries WHERE entry_id = ?').get(Buffer.from(me)))
            throw Object.assign(new Error(`that round already seats game "${m.gameName}"'s ${m.players} players`), { code: H2H_FULL_LOCK });
        }
        // AND A PAYING ROUND HOLDS ONLY A FEW ENTRIES NOBODY LOCKED A STAKE FOR (kanban #1745, audit #1489 r5 h2h-1): the door takes an entry before its
        // lock and the seats above count only locked ones, so a stranger with fresh keys and no sats filled a paid RPS round with 24 lockless entries -
        // each stored, relayed to every seat and signed VOID at the close. At most LOCKLESS_PER_SEAT x players of them joined in the last
        // LOCKLESS_HOLD_MS are taken; an older lockless entry no longer counts, so an honest player who is slow to lock never keeps the next one out.
        // The same entry posted again and an entry the round accepted (entry-relay) are still taken.
        // BUT NEVER AN ENTRY WHOSE OWN STAKE LOCK IS ALREADY MADE (kanban #2174, a44 refute of #1745): counted across the round, whoever posted them,
        // 6 free lockless entries from a stranger refused every honest player for a minute, again each minute - the paid round seated nobody. The
        // refusal carries LOCKLESS_CAP; POST /entry then holds the entry aside, unstored and unrelayed (server.js holdLockless), and POST /lock enters
        // it with `stakeLockHeld` once the federation holds its own stake lock - a flooder who hands no lock is never stored, a player who locked is seated.
        if (asks.stakeMsat > 0n && !accepted && !stakeLockHeld && !this.db.prepare('SELECT 1 FROM entries WHERE entry_id = ?').get(Buffer.from(me))) {
          const since = this.now() - LOCKLESS_HOLD_MS;
          const lockless = this.db.prepare('SELECT entry_id FROM entries WHERE round_id = ? AND joined_ms > ?').all(contract.roundId, since)
            .filter((r) => !this.stakeSeen(new Uint8Array(r.entry_id)) && !this.stakeLock(new Uint8Array(r.entry_id))).length;
          if (lockless >= LOCKLESS_PER_SEAT * m.players)
            throw Object.assign(new Error(`that round already holds ${lockless} entries with no stake lock: try again in a minute, or once your stake lock is made`), { code: LOCKLESS_CAP });
        }
      } else if (hidden) throw new Error('that entry hides a move, and its round is not a head-to-head game\'s');
    }

    // AND IT PAYS WHAT THIS ROUND ASKS - THE STAKE, AND THE FEE AND THE
    // DONATION OUT OF IT (22A: inclusive, never on top).
    //
    // Both against the CONTRACT and never against the entry's own story, which
    // is the whole of why this is two checks and not one. `feeMatchesEntry` is
    // self-referential: it compares the fee to the entry's OWN stake, and the
    // entry names both - so an entry claiming `stakeMsat: 0, feeMsat: 0`
    // satisfies it perfectly. Measured at the door before this existed: six of
    // six wrong fees taken, and four of four self-named stakes taken, every one
    // of the four "standing" under the rule.
    //
    // A ZERO STAKE IS NOT A SMALL ENTRY, IT IS A FREE ROUND PAID FROM OTHER
    // PLAYERS' MONEY. `custody.hold` issues the hold invoice for the entry's
    // net stake, so that player pays nothing; `winnings` pays `amountMsat -
    // net`, so their whole table row comes out of the pool.
    //
    // THE DONATION IS CHECKED HERE TOO. The player chooses it and nobody may
    // rewrite it (22A), but it comes out of the same commitment as the fee, so
    // an entry whose fee and donation come to more than the stake does not
    // stand. Measured before 6e: a 200000 msat donation on a 100000 stake was
    // taken, because nothing at the door looked at the donation.
    // A door that checked only the fee would look checked and still pass it.
    //
    // THE RATE IS NOT A NUMBER THIS FILE KNOWS. `entryFeeMsat` is 27A.7's
    // `node_fee_bps`, and `genesis.js` writes that into the genesis parameters
    // - so a round naming a config has already committed to the rate, and a
    // second copy here would be a second place for it to drift.
    const ownAmount = this.#checkStake(contract, asks);
    // THE ROUND'S GAME'S RATE: a market's own fee from its manifest - 0.5 % by default - and a game's the
    // network's; and a market's donation no more than its manifest's rate (0.5 % by default)
    const feeGame = pluginForRound(asks, this.plugins);
    // A MARKET'S DONATION IS IN ITS FEE LOCK, DUE AT RESOLUTION (2026-10-09): its entry's fee is node fee + donation
    // (entryFeeBpsOf, 1 % by default) and its donation field 0
    // ON PROTOCOL 11 A GAME'S ENTRY PAYS THE RESERVES (§27A.9): the nodes' fee is the mandatory 4 %, and its donation
    // field carries the developers' 4 % and the reserves' 2 % exactly, with its reserve lock named
    const reserves = entryPaysReserves(asks, feeGame.ok ? feeGame.plugin.manifest : null);
    // FROM PROTOCOL 27 (kanban #1486) the developers' 4 % and the reserves' 2 % ride in the fee lock beside the nodes' 4 %: the fee is the
    // whole 10 %, the donation 0, and no donation or reserve output is named - a refused entry gets them back with its stake
    // AT THE SPLIT IN FORCE AT THE ROUND'S CENSUS HEIGHT (`this.feesFor`, server.js: the fee set GET /fees?height= serves and the page reads) -
    // the one the seats' settlement splits it by (settlement.js giftsFor); today's split where no fee book is read
    const gifts = entryGiftsInFee(asks, feeGame.ok ? feeGame.plugin.manifest : null);
    const giftSplit = gifts ? (() => { const set = typeof this.feesFor === 'function' ? this.feesFor(asks) : null; return set ? roundSplitBps(set) : ROUND_SPLIT_BPS; })() : null;
    if (gifts) {
      const g = giftsEntryExpected({ entry: { ...contract, stakeMsat: ownAmount ? contract.stakeMsat : asks.stakeMsat }, split: giftSplit });
      if (!g.ok) throw new Error(g.why);
    }
    const feeBps = gifts ? giftsFeeBps(giftSplit) : reserves ? RESERVES_NODE_FEE_BPS : feeGame.ok ? entryFeeBpsOf(feeGame.plugin.manifest) : NODE_FEE_BPS;
    if (reserves) {
      const split = roundSplit(ownAmount ? contract.stakeMsat : asks.stakeMsat);
      const owed = split.protocolDevsMsat + split.gameDevsMsat + split.reservesMsat;
      if (contract.donationMsat !== owed)
        throw new Error(`on protocol version ${asks.protocolVersion} an entry pays the developers' 4 % and the reserves' 2 %: ${owed} msat, not ${contract.donationMsat}`);
      if (!contract.reserveOutpoint) throw new Error(`on protocol version ${asks.protocolVersion} an entry names its reserve lock`);
    }
    const fee = feeMatchesEntry({
      stakeMsat: ownAmount ? contract.stakeMsat : asks.stakeMsat, feeMsat: contract.feeMsat, donationMsat: contract.donationMsat,
    }, { feeBps, donationInFee: gifts || (feeGame.ok && donationInFee(feeGame.plugin.manifest)) });
    if (!fee.ok) throw new Error(fee.why);
    const donationCap = feeGame.ok ? donationBpsOf(feeGame.plugin.manifest) : null;
    if (donationCap !== null && contract.donationMsat > (asks.stakeMsat * BigInt(donationCap)) / 10000n)
      throw new Error(`that entry donates ${contract.donationMsat} msat, and game "${feeGame.plugin.manifest.gameName}" takes a donation of at most ${donationCap / 100}% of its ${asks.stakeMsat} msat stake`);
    // AND THE SHARES IT NAMES MUST BE SHARES THIS NODE CHECKED.
    //
    // 23.1: `vss_shares_ref` points at the published shares. An entry that
    // names a handout this node never accepted is an entry whose stake this
    // node could not settle - and the whole of letter 29 is that a dealer who
    // splits with two polynomials is caught HERE, at the door, rather than at
    // reconstruction when there is nothing left to do about it.
    //
    // 32 zero bytes means the entry publishes no shares, which is every entry
    // in M2 - there is no stake behind the preimage yet. That is accepted, and
    // it is not the same bytes as an entry that forgot the field, because the
    // field is in the signed id either way.
    const ref = contract.vssSharesRef;
    if (ref && !ref.every((b) => b === 0)) {
      const held = this.handout(ref);
      if (!held)
        throw new Error('that entry names shares this node has not accepted: '
          + 'publish the handout first, and it is refused if it is not one polynomial');
      if (!held.roundId.every((b, i) => b === contract.roundId[i]))
        throw new Error('that handout was published for another round');
      // AND THE SHARES OPEN TO THE ENTRY'S OWN STAKE POINT (§23.1 step 2, F1).
      // The door checked that the shares are ONE polynomial; this checks it is
      // the right one. Without it a player deals consistent shares of Q != P,
      // loses, watches reconstruction fail, and takes the stake back.
      const same = stakePointIsTheHandouts(contract, decodeHandout(new Uint8Array(held.bytes)));
      { const why = handoutOwnerRefusal(contract, decodeHandout(new Uint8Array(held.bytes)), asks); if (why) throw new Error(why); }   // kanban #7523
      if (!same.ok) throw new Error(same.why);
    }

    // Same as the round above: the id is the hash of the contract, so the same
    // entry sent twice is one player joining once.
    const id = entryId(contract);
    const joined = this.now();
    const put = this.db.prepare('INSERT OR IGNORE INTO entries (entry_id, round_id, contract, joined_ms) VALUES (?, ?, ?, ?)')
      .run(id, contract.roundId, encodeEntryContract(contract), joined);
    if (put.changes) { this.#noteLockNames(id, contract, joined); this.noteEntryIdentity(id, contract); }
    if (proven) this.#keepEntryProof(id, proven);
    return id;
  }

  // AN ORDER IN A PAID MARKET ROUND STAKES ITS OWN AMOUNT (order-book.js MIN_ORDER_MSAT .. MAX_ORDER_MSAT); every
  // other entry stakes exactly the round's. Answers whether the stake is the entry's own amount; throws when the round does not take it.
  #checkStake(contract, asks) {
    const ownAmount = contract.limitPrice !== undefined && contract.limitPrice !== null && asks.stakeMsat > 0n
      && (() => { const g = pluginForRound(asks, this.plugins); return g.ok && !!g.attested; })();
    if (ownAmount) {
      if (typeof contract.stakeMsat !== 'bigint' || contract.stakeMsat < MIN_ORDER_MSAT || contract.stakeMsat > MAX_ORDER_MSAT)
        throw new Error(`an order stakes ${MIN_ORDER_MSAT} to ${MAX_ORDER_MSAT} msat, and that one names ${contract.stakeMsat}`);
    } else if (contract.stakeMsat !== asks.stakeMsat)
      throw new Error(
        `that round asks a stake of ${asks.stakeMsat} msat and that entry names `
        + `${contract.stakeMsat}`);
    return ownAmount;
  }

  // kanban #3824: the proof this round needs, or null for a round of an earlier version (taken as before). Throws with code ENTRY_PROOF when it is missing or wrong.
  #entryProven(contract, roundRow, proof) {
    const asks = decodeRoundContract(new Uint8Array(roundRow.contract));
    if (!requiresEntryProof(asks)) return null;
    const id = entryId(contract);
    const pf = proof || this.entryProof(id);
    if (!entryProofHolds({ entryId: id, sessionPubkey: contract.sessionPubkey, proof: pf, verify: verifyEd25519Strict }))
      throw Object.assign(new Error(`that round (protocol ${asks.protocolVersion}) takes an entry only with its entry proof: the session key's signature over the entry id (ARENA/v1/EntryProof, kanban #3824)${pf ? ' - this one does not verify' : ' - none came with it'}`), { code: ENTRY_PROOF });
    const why = this.#pocketEntryRefusal(contract, asks, id, pf);
    if (why) throw Object.assign(new Error(why), { code: ENTRY_PROOF });
    return pf;
  }

  /**
   * WHY AN ENTRY PAID FROM A POCKET IS NOT TAKEN (kanban #6149, spec rulings 19753 and 19760), or null: this seat knows a ticket that names the entry's
   * player in this round, and the player's own signature is not beside it (entry-proof.js pocketEntryHolds). A signature that is there and does not
   * verify is refused with or without a ticket. No ticket known here: the entry is taken, and its lock is in no statement (pocket-locked.js).
   */
  #pocketEntryRefusal(contract, asks, id, proof) {
    if (!runsPocketRule(asks.protocolVersion) || !(BigInt(asks.stakeMsat || 0n) > 0n) || this.entrySignedByPlayer(id, contract.playerPubkey, proof)) return null;
    if (playerSigOf(proof)) return 'the player\'s signature over that entry does not verify (ARENA/v1/PocketEntry, kanban #6149)';
    return this.pocketTicketNames(contract.roundId, contract.playerPubkey) && !this.entrySignedByPlayer(id, contract.playerPubkey)
      ? 'your wallet at the login page did not sign this entry, and its stake comes from your wallet\'s pocket. A stake that is locked already goes back to your '
        + 'wallet when its lock runs out. This page may be too old: reload it before you join another round (ARENA/v1/PocketEntry, kanban #6149)' : null;
  }

  /** Did the player sign this entry himself? By the proof given, else by the one kept with it. */
  entrySignedByPlayer(entryIdBytes, playerPubkey, proof = this.entryProof(entryIdBytes)) {
    return pocketEntryHolds({ entryId: entryIdBytes, playerPubkey, sig: playerSigOf(proof), verify: verifyNode });
  }

  /**
   * WHY A HELD ENTRY'S LOCK IS NOT TAKEN (kanban #6149), or null: read right before the lock is written, as the ticket may have come after the entry.
   * With the ticket door's own check (lockedUnsigned) a seat never gives both a ticket and a lock without the player's signature, whichever comes first.
   */
  pocketLockRefusal(entryIdBytes, contract, asks) { return this.#pocketEntryRefusal(contract, asks, entryIdBytes, this.entryProof(entryIdBytes)); }

  /** Does this seat hold a lock of that player in that round that he did not sign for? */
  lockedUnsigned(roundIdBytes, playerPubkey) {
    return this.entriesOfKey(roundIdBytes, playerPubkey).some(({ entryId: id }) => (this.stakeLock(id) || this.feeLock(id)) && !this.entrySignedByPlayer(id, playerPubkey));
  }

  // a copy that came first without the player's signature gives way to the one that has it: anybody can hand an entry on without its tail
  #keepEntryProof(id, proof) {
    this.db.prepare('INSERT INTO entry_proofs (entry_id, proof) VALUES (?, ?) ON CONFLICT (entry_id) DO UPDATE SET proof = excluded.proof WHERE length(excluded.proof) > length(entry_proofs.proof)')
      .run(Buffer.from(id), Buffer.from(proof));
  }

  /** The entry proof kept with an entry (kanban #3824), 64 bytes, or null. */
  entryProof(entryIdBytes) {
    const row = this.db.prepare('SELECT proof FROM entry_proofs WHERE entry_id = ?').get(Buffer.from(entryIdBytes));
    return row ? new Uint8Array(row.proof) : null;
  }

  /**
   * AN ENTRY A CERTIFIED BATCH NAMES, BROUGHT FROM ANOTHER SEAT (kanban #620: round 42835aaa never settled - two seats had not received
   * one order's entry, refused the certified batch that carried it, and rebuilt another settlement than the rest). Kept only when its
   * bytes hash to the id the batch names (the id is the hash of the contract) and it is of a round this seat holds, open or closed:
   * the seats that certified the batch checked it at its door. Answers the id, or throws why not.
   */
  importEntry(bytes, idHex, { proof = null } = {}) {
    const contract = decodeEntryContract(new Uint8Array(bytes));
    const id = entryId(contract);
    if (Buffer.from(id).toString('hex') !== String(idHex).toLowerCase()) throw new Error('those bytes are another entry than the one named');
    const roundRow = this.get(contract.roundId);
    if (!roundRow) throw new Error('no such round');
    const proven = this.#entryProven(contract, roundRow, proof);   // kanban #3824: a peer's copy of an entry of a new-version round carries its proof too
    const asks = decodeRoundContract(new Uint8Array(roundRow.contract));
    { const why = entryIdentityRefusal(contract, asks); if (why) throw new Error(why); }   // kanban #4281
    { const held = contract.vssSharesRef ? this.handout(contract.vssSharesRef) : null;   // kanban #7523
      const why = held && handoutOwnerRefusal(contract, decodeHandout(new Uint8Array(held.bytes)), asks); if (why) throw new Error(why); }
    this.#checkStake(contract, asks);   // kanban #5941
    const joined = this.now();
    const put = this.db.prepare('INSERT OR IGNORE INTO entries (entry_id, round_id, contract, joined_ms) VALUES (?, ?, ?, ?)')
      .run(id, contract.roundId, encodeEntryContract(contract), joined);
    if (put.changes) { this.#noteLockNames(id, contract, joined); this.noteEntryIdentity(id, contract); }
    if (proven) this.#keepEntryProof(id, proven);
    return id;
  }

  // kanban #4489: the identity a version-40 entry names in its contract, kept beside it (roundsOfEntryIdentity); every entry insert calls it
  noteEntryIdentity(id, contract) {
    if (!(contract.identityPubkey instanceof Uint8Array) || contract.identityPubkey.length !== 32) return;
    this.db.prepare('INSERT OR IGNORE INTO entry_identities (entry_id, round_id, identity) VALUES (?, ?, ?)').run(Buffer.from(id), Buffer.from(contract.roundId), Buffer.from(contract.identityPubkey));
  }
  /** kanban #4489: the rounds whose entries name `identity` in their own contract (version 40): [{ roundId }]. */
  roundsOfEntryIdentity(identity) {
    return this.db.prepare('SELECT DISTINCT round_id FROM entry_identities WHERE identity = ?').all(Buffer.from(identity)).map((r) => ({ roundId: new Uint8Array(r.round_id) }));
  }

  // THE LOCK OUTPOINTS AN ENTRY NAMES, KEPT BESIDE IT (kanban #1692, #1758): read across every round by firstNamingOfLock
  #noteLockNames(id, contract, joined) {
    const ins = this.db.prepare('INSERT OR IGNORE INTO entry_lock_names (kind, outpoint, entry_id, player_pk, joined_ms) VALUES (?, ?, ?, ?, ?)');
    for (const [kind, o] of [['stake', contract.stakeLockOutpoint], ['fee', contract.feeLockOutpoint]]) {
      if (!o || !(o.txid instanceof Uint8Array) || o.txid.every((b) => b === 0)) continue;
      ins.run(kind, `${Buffer.from(o.txid).toString('hex')}:${o.outIdx}`, id, Buffer.from(contract.playerPubkey || new Uint8Array(0)), joined);
    }
  }

  /** When this round closed (ms), if it is closed and this seat holds no entry and no stake lock of it; else null (kanban #6654). */
  emptyClosedMs(roundIdBytes) {
    const r = this.db.prepare(`SELECT closed_ms AS at FROM rounds r WHERE round_id = ? AND state = ?
      AND NOT EXISTS (SELECT 1 FROM entries e WHERE e.round_id = r.round_id) AND NOT EXISTS (SELECT 1 FROM stake_locks l WHERE l.round_id = r.round_id)`).get(Buffer.from(roundIdBytes), CLOSED);
    return r && r.at !== null ? Number(r.at) : null;
  }

  /** Whether this seat knows of a player in the round: an entry it holds, or a handout, which comes before the entry (kanban #6917). */
  hasPlayer(roundIdBytes) {
    const id = Buffer.from(roundIdBytes);
    return !!this.db.prepare('SELECT 1 FROM entries WHERE round_id = ? LIMIT 1').get(id) || !!this.db.prepare('SELECT 1 FROM handouts WHERE round_id = ? LIMIT 1').get(id);
  }

  /**
   * Keeps a handout this node has ALREADY CHECKED.
   *
   * The check needs a group and this class carries no curve, exactly as the
   * protocol package does not - `server.js` brings one to the door. What is
   * kept here is the answer, and only a yes: a refused handout leaves nothing
   * behind for a second attempt to inherit.
   */
  rememberHandout({ id, roundId, bytes }) {
    const took = this.db.prepare(
      'INSERT OR IGNORE INTO handouts (handout_id, round_id, bytes, accepted_ms) VALUES (?, ?, ?, ?)')
      .run(id, roundId, bytes, this.now()).changes === 1;
    // kanban #3846: a round whose keys are already indexed takes the new row at its end (rowid order, as handoutsOf reads it)
    if (took) this.#keysIndexAdd(roundId, id, bytes);
    return id;
  }

  /**
   * THE HANDOUTS OF ONE ROUND BY THEIR A0 AND THEIR PLAYER'S REFUND KEY, DECODED ONCE (kanban #3846, audit r30 entry-1, #1605 regressed):
   * POST /refused-lock decoded every handout of the round per ask - a stranger's free loose handouts reach HANDOUTS_LOOSE_CEILING
   * (8192, #2136/#2481), 19.9 ms per unauthenticated ask with a made-up lock. Each handout is decoded once, when it is stored or when
   * the round is first asked for, and kept here as its id, A0 (hex), refund key (hex) and player key, in rowid order (the order
   * handoutsOf answers, so the first match stays the one it was). Only the rounds last asked for are kept (HANDOUT_KEYS_ROUNDS).
   * Memory only, nothing a seat agrees on: the same rows, the same matches, read without decoding.
   */
  #handoutKeys = new Map();
  static HANDOUT_KEYS_ROUNDS = 32;
  static #handoutKeyOf(id, bytes) {
    let d; try { d = decodeHandout(new Uint8Array(bytes)); } catch { return null; }
    let refund = null; try { refund = toHex(refundKeyOf(d.playerPubkey)); } catch { /* no refund key: matches no lock */ }
    return { id: new Uint8Array(id), a0: d.commitments && d.commitments[0] ? toHex(d.commitments[0]) : null, refund, playerPubkey: d.playerPubkey };
  }
  #keysIndexOf(roundIdBytes) {
    const key = toHex(roundIdBytes);
    let ix = this.#handoutKeys.get(key);
    if (ix) { this.#handoutKeys.delete(key); this.#handoutKeys.set(key, ix); return ix; }
    ix = { rows: [], at: new Map() };
    for (const r of this.db.prepare('SELECT handout_id, bytes FROM handouts WHERE round_id = ? ORDER BY rowid').all(Buffer.from(roundIdBytes))) {
      ix.at.set(toHex(r.handout_id), ix.rows.length); ix.rows.push(Round.#handoutKeyOf(r.handout_id, r.bytes));
    }
    this.#handoutKeys.set(key, ix);
    while (this.#handoutKeys.size > Round.HANDOUT_KEYS_ROUNDS) this.#handoutKeys.delete(this.#handoutKeys.keys().next().value);
    return ix;
  }
  #keysIndexAdd(roundIdBytes, id, bytes) {
    const ix = this.#handoutKeys.get(toHex(roundIdBytes));
    if (!ix || ix.at.has(toHex(id))) return;
    ix.at.set(toHex(id), ix.rows.length); ix.rows.push(Round.#handoutKeyOf(id, bytes));
  }
  #keysIndexReplace(roundIdBytes, oldId, id, bytes) {
    const ix = this.#handoutKeys.get(toHex(roundIdBytes));
    if (!ix) return;
    const i = ix.at.get(toHex(oldId));
    if (i === undefined) { this.#handoutKeys.delete(toHex(roundIdBytes)); return; }
    ix.at.delete(toHex(oldId)); ix.at.set(toHex(id), i); ix.rows[i] = Round.#handoutKeyOf(id, bytes);
  }

  /** kanban #3846: the round's handouts whose A0 is `a0Hex`, in handoutsOf's order: { id, a0, refund, playerPubkey } (decoded ones only). */
  handoutsWithA0(roundIdBytes, a0Hex) {
    return this.#keysIndexOf(roundIdBytes).rows.filter((h) => h && h.a0 !== null && h.a0 === a0Hex);
  }

  /** kanban #3846: the round's handouts whose player's refund key is `refundHex`, in handoutsOf's order (decoded ones only). */
  handoutsRefundingTo(roundIdBytes, refundHex) {
    return this.#keysIndexOf(roundIdBytes).rows.filter((h) => h && h.refund !== null && h.refund === refundHex);
  }

  /** An accepted handout by its id, or nothing. */
  handout(id) {
    const row = this.db.prepare('SELECT round_id, bytes FROM handouts WHERE handout_id = ?')
      .get(Buffer.from(id));
    if (!row) return null;
    return { roundId: new Uint8Array(row.round_id), bytes: new Uint8Array(row.bytes) };
  }

  /**
   * A PLAYER'S BATCH, SIGNED (kanban #1503, feedback #012 by Hexbox Tools): the only door a batch from outside comes in
   * by. The signature is over the batch's id under the SESSION key of the entry it names - read off the Entry Contract
   * this node stores, never off the frame - and it is checked before anything else, so a batch for somebody else's entry
   * never reaches the chain rule (measured before: an anonymous socket stored 120 ticks and a load as the victim, the
   * victim's own next batch no longer followed the chain head and its mark was refused - FORFEIT). Then `batch` as ever,
   * on the bare batch's bytes: what is stored, chained and served is unchanged.
   */
  signedBatch(bytes) {
    const { body, batch: b, id, signature } = splitSignedBatch(bytes);
    if (!this.get(b.roundId)) throw new Error('no such round');
    const contract = this.entry(b.entryId);
    if (!contract) throw new Error('no such entry');
    const sessionPubkey = decodeEntryContract(contract).sessionPubkey;
    let ok = false;
    try { ok = verifyEd25519Strict(signature, id, sessionPubkey); } catch { ok = false; }
    if (!ok) throw new Error('the batch\'s signature does not verify under the entry\'s session key');
    // AND THE SIGNATURE IS KEPT BESIDE THE BATCH (kanban #1567): a reloaded page re-publishes a batch only on its own
    // signature, verified under its own session key, and never signs one it did not record (GET /batch-signatures)
    return this.batch(body, new Uint8Array(signature));
  }

  /**
   * THE BATCHES A SIGNED MARK ENDORSES (kanban #1503): a first mark handed on by another seat (/first-mark) carries the
   * batches it commits to, bare - a seat stores no player signatures over them. They are taken only when the mark's
   * own signature verifies under its entry's session key and the batches are exactly that entry's chain from genesis
   * to the mark's inputChainHash: then the player signed them, through the mark. Anything else stores nothing.
   * Answers { ok, why } and stores the batches through `batch` when ok.
   */
  batchesEndorsedBy(markBytes, batchBytes, signatures = []) {
    let c; let signature;
    try { const s = splitSigned(markBytes); signature = s.signature; c = decodeCheckpoint(s.body); }
    catch (e) { return { ok: false, why: `that is not a signed mark: ${e.message}` }; }
    const contract = this.entry(c.entryId);
    if (!contract) return { ok: false, why: 'no such entry' };
    const e = decodeEntryContract(contract);
    if (!same(e.roundId, c.roundId)) return { ok: false, why: 'entry is not in this round' };
    let ok = false;
    try { ok = verifyEd25519Strict(signature, checkpointId(c), e.sessionPubkey); } catch { ok = false; }
    if (!ok) return { ok: false, why: 'the mark\'s signature does not verify under the entry\'s session key' };
    if (!batchBytes.length) return { ok: true, taken: 0 };
    // A MARK AND CHAIN HELD ALREADY ARE NOT TAKEN AGAIN (kanban #3956, audit play a9 r3-1, gap in #3302): a re-send of a held first mark
    // with its 6,001-batch chain decoded every batch, verified every handed signature and ran batch() on each - 9.3 s of the seat's thread
    // per 2 MB POST, as often as anyone re-sent it. When this seat holds the mark and its chain holds the batch the mark ends on, the batch
    // ids chain from genesis, so the stored chain up to it is the one the mark endorses: nothing handed can add to it. (A row taken bare
    // gets its signature from the player's own signed frame on /play, #1567.)
    if (this.holdsMark(checkpointId(c)) && (same(c.inputChainHash, GENESIS)
      || this.db.prepare('SELECT 1 FROM batches WHERE round_id = ? AND entry_id = ? AND batch_id = ?').get(c.roundId, c.entryId, c.inputChainHash)))
      return { ok: true, taken: 0, held: true };
    let prev = GENESIS;
    const bodies = [];
    const decoded = [];
    let leading = 0, ticked = false;
    for (const raw of batchBytes) {
      let b;
      try { b = decodeInputBatch(raw); } catch (x) { return { ok: false, why: `a batch will not decode: ${x.message}` }; }
      // kanban #4177: refused before any per-batch store work, not one batch() at a time
      if (!ticked && !b.ticks.length && ++leading > MAX_LEADING_TICKLESS_BATCHES)
        return { ok: false, why: `the batches handed on with the mark carry more than ${MAX_LEADING_TICKLESS_BATCHES} batches of no ticks before the run's first tick` };
      if (b.ticks.length) ticked = true;
      if (!same(b.entryId, c.entryId) || !same(b.roundId, c.roundId)) return { ok: false, why: 'a batch handed on with the mark is not the mark\'s entry\'s' };
      if (!same(b.previousHash, prev)) return { ok: false, why: 'the batches handed on with the mark are not one chain from its start' };
      prev = batchId(b);
      bodies.push(raw);
      decoded.push({ b, id: prev });   // kanban #5197: batch() takes them as decoded and hashed here, not a second time
    }
    if (!same(prev, c.inputChainHash)) return { ok: false, why: 'the batches handed on with the mark do not end at its input chain hash' };
    // EACH BATCH'S OWN SIGNATURE, WHEN THE HANDING SEAT HELD ONE (kanban #1567): kept only when it verifies under the same
    // session key over that batch's id - a wrong or missing one is dropped, never a reason to refuse the endorsed chain
    const sigOf = (i) => {
      let sig = null;
      try { sig = signatures && signatures[i] ? new Uint8Array(signatures[i]) : null; } catch { sig = null; }
      if (!sig || sig.length !== 64) return null;
      try { return verifyEd25519Strict(sig, decoded[i].id, e.sessionPubkey) ? sig : null; } catch { return null; }
    };
    // kanban #4688 (audit c0-outsider-play-1, gap in #4177): each batch() read the run's batch count and byte total afresh (COUNT(*), SUM over
    // every held batch), so one POST /first-mark endorsing 10,800 one-tick batches held the seat's thread 9.4 s (O(n^2)). They are read once
    // here and carried along the chain: every row stored below is counted into them, and nothing else writes this entry's batches meanwhile.
    // kanban #5197: with them the chain's head, the run's next tick and whether it has ticks yet - three reads per batch before, two of them
    // twice - read once and carried the same way (every batch stored below moves them as its row would)
    const last = this.db.prepare('SELECT MAX(seq) m FROM batches WHERE round_id = ? AND entry_id = ?').get(c.roundId, c.entryId).m;
    const run = { ...this.runBatchTotals(c.roundId, c.entryId), head: this.head(c.roundId, c.entryId), next: this.nextTick(c.roundId, c.entryId),
      ticked: !!this.db.prepare('SELECT 1 FROM ticks WHERE round_id = ? AND entry_id = ? LIMIT 1').get(c.roundId, c.entryId),
      seq: last === null ? -1 : Number(last) };
    // ONE COMMIT FOR THE CHAIN, NOT ONE PER BATCH (kanban #5197): each batch() was its own transaction - 10,800 commits for one POST. Each
    // batch still lands whole or not at all (its own savepoint), and one refused keeps the ones before it, as before.
    let taken = 0;
    try {
      transact(this.db, () => {
        for (let i = 0; i < bodies.length; i++) {
          this.db.exec('SAVEPOINT endorsed_batch');
          try { this.batch(bodies[i], sigOf(i), run, decoded[i]); this.db.exec('RELEASE endorsed_batch'); taken++; }
          catch { this.db.exec('ROLLBACK TO endorsed_batch'); this.db.exec('RELEASE endorsed_batch'); /* held already, or refused: the mark says which */ }
        }
      });
    } catch (x) { return { ok: false, why: `the batches handed on with the mark could not be stored: ${x.message}` }; }
    return { ok: true, taken };
  }

  /** How many batches, and how many bytes of them, this seat holds of a run (kanban #4688: carried by batchesEndorsedBy into batch). */
  runBatchTotals(roundIdBytes, entryIdBytes) {
    const r = this.db.prepare('SELECT COUNT(*) n, COALESCE(SUM(length(bytes)), 0) bytes FROM batches WHERE round_id = ? AND entry_id = ?').get(roundIdBytes, entryIdBytes);
    return { n: Number(r.n), bytes: Number(r.bytes) };
  }

  /**
   * Takes a batch. Returns how many ticks were new.
   *
   * A repeat writes nothing and is not an error: the player has no way to know
   * his message arrived, so re-sending is the correct thing for him to do and
   * the wrong thing for the node to punish. `INSERT OR IGNORE` against the
   * primary key is the whole mechanism.
   *
   * `signature`: the player's session-key signature over the batch's id, ALREADY VERIFIED by the caller (signedBatch,
   * batchesEndorsedBy) - kept beside the row for GET /batch-signatures (kanban #1567), and added to a row taken bare
   * before. The stored bytes, id and chain are the same either way.
   */
  batch(bytes, signature = null, run = null, known = null) {
    // NO BATCH A TRANSCRIPT CANNOT FRAME (measured live 2026-10-11 on round 6843f9fb: a 97,309-byte batch
    // was taken by all seven seats and every close then failed "u16 out of range" - the run could never be replayed)
    if (bytes.length > TRANSCRIPT_BATCH_MAX_BYTES)
      throw new Error(`a batch is at most ${TRANSCRIPT_BATCH_MAX_BYTES} bytes - a transcript frames each with a u16 length - and that one is ${bytes.length}: send its ticks as several batches`);
    // kanban #5197: `known` - this batch decoded and its id, by a caller that decoded these very bytes already (batchesEndorsedBy)
    const b = known ? known.b : decodeInputBatch(bytes);
    const round = this.get(b.roundId);
    if (!round) throw new Error('no such round');
    // AFTER THE CLOSE ONLY FOR A HELD-BACK FINAL MARK (ruled 2026-09-23): the batches that mark commits to - ticks
    // before its tick - and nothing else. Any other batch after the close is refused as ever.
    if (round.state !== OPEN) {
      const held = this.heldFinalAsk(b.entryId);
      if (!held || b.firstTick + b.ticks.length - 1 >= held.tick) throw new Error('the round is closed');
    }
    const entry = this.db.prepare('SELECT round_id FROM entries WHERE entry_id = ?').get(b.entryId);
    if (!entry) throw new Error('no such entry');
    if (!same(new Uint8Array(entry.round_id), b.roundId)) throw new Error('entry is not in this round');

    const put = this.db.prepare(
      'INSERT OR IGNORE INTO ticks (round_id, entry_id, tick, words) VALUES (?, ?, ?, ?)');
    const putLiq = this.db.prepare(
      'INSERT OR IGNORE INTO liquidations (round_id, entry_id, tick, size) VALUES (?, ?, ?, ?)');
    const putLoad = this.db.prepare(
      'INSERT OR IGNORE INTO loads (round_id, entry_id, tick, fee_sats, btc_hund, room) '
      + 'VALUES (?, ?, ?, ?, ?, ?)');
    const putSample = this.db.prepare(
      'INSERT OR IGNORE INTO samples (round_id, entry_id, tick, price) VALUES (?, ?, ?, ?)');
    const putTape = this.db.prepare(
      'INSERT OR IGNORE INTO tapes (round_id, entry_id, tick, prices) VALUES (?, ?, ?, ?)');

    // THE CHAIN, checked before anything is written. A batch that does not
    // name the head is not a late arrival to be sorted later - it belongs to
    // a different history, and storing it would make the transcript a bag
    // again. A repeat of the CURRENT head is still a no-op, because that is
    // the message a client re-sends when it never learned the first landed.
    const id = known ? known.id : batchId(b);
    const seen = this.db.prepare(
      'SELECT seq FROM batches WHERE round_id = ? AND entry_id = ? AND batch_id = ?')
      .get(b.roundId, b.entryId, id);
    const head = run && run.head ? run.head : this.head(b.roundId, b.entryId);
    // kanban #5197: the run's next tick, carried along an endorsed chain (batchesEndorsedBy) or read here
    const nextTick = () => (run && run.next !== undefined ? run.next : this.nextTick(b.roundId, b.entryId));
    if (!seen && !same(b.previousHash, head))
      throw new Error('the batch does not follow the chain head');

    // AND THE PRICES IT PLAYED, WHERE IT CARRIES THE COMMITTEE'S WORD ON THEM (§11): an attestation that
    // does not stand, or a sample that is not the attested price at its tick, refuses the batch - the player never
    // chooses the price. A batch with none is taken as before - unless this seat runs the committee's feed for the round
    // (`pricesRequired`, slice 3): then a bare sample or tape is the player choosing the price and is refused; a run with no
    // samples at all plays the seeded tape (front_mode = SIM) and stands.
    const requirePrices = !!(this.pricesRequired && this.pricesRequired(round.contract));
    // A HELD BATCH IS NOT PRICE-CHECKED AGAIN (kanban #3302, audit play-a5-2-1): its prices were checked when it was stored, and its id (the
    // tagged hash of its whole encoding, attestations included) fixes its bytes - a stranger replaying a public signed batch to /play ran one
    // schnorr verify per committee signature of every attestation on each copy (90.6 ms a 53.7 KB frame against 3.2 ms for junk)
    if (!seen && ((b.attests && b.attests.length) || (requirePrices && ((b.samples && b.samples.length) || (b.tapes && b.tapes.length))))) {
      // kanban #3868: the same refused batch (its id fixes every byte) is refused again without a signature check
      const memoKey = `${toHex(id)}:${requirePrices ? 1 : 0}`;
      const refused = this.refusedPriceBatches.get(memoKey);
      if (refused !== undefined) throw new Error(refused);
      const c = decodeRoundContract(new Uint8Array(round.contract));
      // kanban #3868: a signature that stood once stands again - a copy with one byte changed re-runs only the checks it changed
      const stood = this.priceSigsStood;
      // kanban #4329 (audit #4138 n90-fixbypass-attest-1, bypass of #3868): the memo keeps only signatures that stood, so junk signatures packed beside
      // good ones (kind 0/1, up to n tries per key) were verified again on every one-byte copy - 212 ms a 59 kB frame against 1.3 ms. A batch is the
      // player's own: after its first signature that does not verify, no further one is checked (a signature that stood before still stands), as
      // protocol 5's readingsStand stops at the first bad one.
      let failedOnce = false;
      const verify = (sig, msg, key) => {
        let k;
        try { k = `${toHex(key)}|${toHex(msg)}|${toHex(sig)}`; } catch { return false; }
        if (stood.has(k)) return true;
        if (failedOnce) return false;
        let ok = false;
        try { ok = schnorr.verify(sig, msg, key); } catch { ok = false; }
        if (!ok) failedOnce = true;
        if (ok) { stood.add(k); if (stood.size > PRICE_MEMO_SIGS) stood.delete(stood.values().next().value); }
        return ok;
      };
      // the ROUND's version picks the scheme: protocol 39+ requires committee-certified samples, protocol 5..38 plays medians of readings
      // ANY SET WHOSE CERTIFICATE STANDS IS TAKEN, WHATEVER LARGER ONE THIS SEAT KNOWS (RULED #7006 comment 19426, in place of #5228 point 3 at this
      // door; kanban #7715): "the largest known here" is each seat's own view, and one player's batch with a larger set held back until then made every
      // seat refuse the honest players' batches with the set they had been served - their runs ended there. A run still plays one set a tick: ticks
      // are only appended. (No `heldSize` is handed to checkBatchPrices, so its answer is the batch's and the contract's alone, as the memo above needs.)
      const prices = checkBatchPrices({ batch: b, roundId: b.roundId, committee: c.nodes, threshold: (() => { try { return receiptsNeeded(c.gameVerifySlots); } catch { return c.nodes.length; } })(),
        verify, require: requirePrices, median: mediansPrices(c), certified: certifiesPrices(c) });
      if (!prices.ok) {
        this.refusedPriceBatches.set(memoKey, prices.why);
        if (this.refusedPriceBatches.size > PRICE_MEMO_REFUSED) this.refusedPriceBatches.delete(this.refusedPriceBatches.keys().next().value);
        throw new Error(prices.why);
      }
    }

    // AND IT MUST NOT BE LONGER THAN THE ROUND. `blockTicks` is a field of
    // the contract this node already stores, so the ceiling comes from the
    // round the player signed up to rather than from a number invented here.
    // The transport already refuses a frame that could not decode at all;
    // this refuses one that decodes and still could not be honest.
    const blockTicks = factsOf(round.contract).blockTicks;
    // NO PRACTICE IN A PAID RUN (kanban #2654, audit #1489 r1-play-2): the truck core withholds every damage while the fifth input
    // word is set and still scores the run DELIVERED, so a modified client signing practice ticks could not lose a staked round.
    // The honest client never sends it in a signed run (b04de1f8a); a seat now refuses such a batch in a staked Next Block round.
    if (factsOf(round.contract).practiceRefused && b.ticks.some((w) => w && w.length > 4 && Number(w[4]) !== 0))
      throw new Error('a staked Next Block run takes no practice ticks (input word 4 must be 0)');
    // NO PLAYER-DECLARED LIQUIDATIONS IN A PAID RUN (kanban #2655, audit #1489 r1-play-1; the owner 2026-11-14 "1"): the client names each
    // strike's tick and size and nobody attests it, so a modified client cratered every tank near the front and won. Until the
    // committee attests liquidations (the To Do card for it), a staked Next Block run takes none; free rounds keep them.
    if (factsOf(round.contract).practiceRefused && (b.liquidations || []).some(([, size]) => Number(size) !== 0))
      throw new Error('a staked Next Block run takes no player-declared liquidations until the committee attests them');
    if (b.ticks.length > blockTicks)
      throw new Error(
        `a batch carries at most the round's ${blockTicks} ticks, got ${b.ticks.length}`);

    // AND THE RUN ITSELF ENDS. Bounding one batch bounded nothing: measured,
    // a player published 9600 ticks of a 9000-tick run in sixteen batches and
    // this node stored every one of them, then replayed all 9600. The core
    // ends a run at BLOCK_TICKS elapsed - 0.8's mission duration, counted from
    // that player's own first tick so a late joiner gets a whole run - so a
    // tick at or past `joinTick + BLOCK_TICKS` is an input for a run that is
    // over, whatever it ended as.
    //
    // Refused at intake, where the one party who can still fix it is listening,
    // rather than at hand-over with nobody left to ask.
    const joined = this.entry(b.entryId);
    if (joined) {
      const joinTick = decodeEntryContract(joined).joinTick;
      const last = lastTickOfRun(joinTick, blockTicks, this.dayOf(round.contract) !== null);   // a day round: the entry's own run (kanban #3990)
      const reaches = b.firstTick + b.ticks.length - 1;
      if (reaches > last)
        throw new Error(
          `that run ends at tick ${last} - the round's last of ${blockTicks}, joined at ${joinTick} - `
          + `and this batch reaches ${reaches}: inputs past the end are inputs for a run `
          + 'that is over');
    }

    // AND IT MUST NOT LEAVE A HOLE. The chain fixes the order of the batches;
    // this fixes the order of the ticks inside them, and it belongs HERE
    // rather than at hand-over. A node that stores a gap has accepted a
    // transcript it cannot later serve - measured: it took ticks 0..9 and then
    // 20..29, and `handOver` then threw "expected tick 10, got 20" with
    // nobody left to ask. Refusing at intake tells the one party who can still
    // fix it, and names the tick it is waiting for.
    const at = batchTicks(b);
    if (!seen && at.length) {
      const next = nextTick();
      if (at[0] !== next)
        throw new Error(`expected tick ${next}, got ${at[0]}`);
    }
    // NO TICKLESS BATCH ONCE THE RUN HAS TICKS, AND NO MORE BATCHES THAN A TRANSCRIPT CAN CARRY (kanban #2805, #1489 r21-play-1): checkTranscript
    // takes a batch of no ticks only before the first ticked one ("expected tick N, got undefined" after it), so one empty signed batch
    // after the first stored a link no seat could build a transcript over - no seat could replay or sign the run, a player's way to block
    // the result of a losing run. And a transcript's batch list is a u16: past 65,535 batches it cannot be encoded at all.
    if (!seen) {
      if (!at.length && (run && run.ticked !== undefined ? run.ticked : this.db.prepare('SELECT 1 FROM ticks WHERE round_id = ? AND entry_id = ? LIMIT 1').get(b.roundId, b.entryId)))
        throw new Error(`a batch of no ticks after the run's first ticks cannot be carried in its transcript: send it with the batch that reaches tick ${nextTick()}`);
      // kanban #4688: `run` - the run's count and byte total carried along an endorsed chain (batchesEndorsedBy) - read once, not per batch
      const held = run ? { n: run.n } : this.db.prepare('SELECT COUNT(*) n FROM batches WHERE round_id = ? AND entry_id = ?').get(b.roundId, b.entryId);
      // a batch of no ticks comes only before the run's first ticks (above): every batch held is one then
      if (!at.length && held && Number(held.n) >= MAX_LEADING_TICKLESS_BATCHES)
        throw new Error(`a run takes at most ${MAX_LEADING_TICKLESS_BATCHES} batches of no ticks before its first tick`);
      if (held && Number(held.n) >= MAX_TRANSCRIPT_BATCHES)
        throw new Error(`a run's transcript carries at most ${MAX_TRANSCRIPT_BATCHES} batches`);
      // AND NO MORE BYTES THAN A PEER OR A RESUMING PAGE CAN READ (kanban #3291, audit play-a5-1-1, high): one signed batch could repeat one
      // event thousands of times, 64 KiB a tick, and every copy was kept - 18 MB in 280 ticks, held the loop at every handOver.
      const size = run ? { n: run.bytes } : this.db.prepare('SELECT COALESCE(SUM(length(bytes)), 0) n FROM batches WHERE round_id = ? AND entry_id = ?').get(b.roundId, b.entryId);
      if (Number(size.n) + bytes.length > RUN_MAX_BATCH_BYTES)
        throw new Error(`a run's transcript carries at most ${RUN_MAX_BATCH_BYTES} bytes of batches`);
    }


    // AND THE LOAD IS ONE AN HONEST BED COULD HAVE DECLARED (kanban #1488): a room the parcels make, a fee for each of
    // them, no more than 20 BTC, at a tick this batch carries and before the truck was ever driven (load-checks.js).
    // A repeat of the head was checked when it first came.
    if (!seen && b.loads && b.loads.length) {
      // the next tick too (kanban #1740, #1800): a batch of no ticks carries its loads only at the next one
      const why = loadsRefusal(b, at, () => !!this.db.prepare(
        'SELECT 1 FROM ticks WHERE round_id = ? AND entry_id = ? AND substr(words, 1, 16) != zeroblob(16) LIMIT 1')
        .get(b.roundId, b.entryId), nextTick());
      if (why) throw new Error(why);
    }

    // AND EVERY OTHER EVENT AT A TICK THIS BATCH CARRIES, AS A LOAD IS (kanban #2689, audit #1489 r3-play-1, high): a liquidation, sample, tape
    // or attestation could name any tick - one the run played and the committee receipted a mark over long before - and the row landed there
    // (nothing stored at that tick yet): the seat's close replayed a past rewritten after its marks, and past the last carried mark the
    // canonical transcript did not hold it at all (the #1568 split). The honest client sends each with the batch that reaches its tick
    // (client.js publish: `at < through`, and its one tape at tick 0). A batch of no ticks carries them only at the next tick.
    if (!seen) {
      const next = nextTick();
      const first = b.firstTick, last = at.length ? at[at.length - 1] : b.firstTick;
      for (const [name, events] of [['liquidation', b.liquidations || []], ['sample', b.samples || []], ['tape', b.tapes || []], ['attestation', b.attests || []]]) {
        for (const ev of events) {
          const tick = Number(ev[0]);
          if (!at.length ? tick !== next || first !== next : (tick < first || tick > last))
            throw new Error(`the ${name} at tick ${tick} is not at a tick this batch carries (${at.length ? `${first} .. ${last}` : `the next tick, ${next}`}): an event goes out with the batch that reaches its tick`);
        }
      }
    }

    // AND ONE EVENT PER TICK, THE SAME IN THE TABLES AS IN THE BYTES (kanban #1568). The tables below keep the FIRST
    // liquidation, load, sample or tape at a tick (INSERT OR IGNORE); the batch bytes go unchanged into the canonical
    // transcript, whose flatten() and the core's eventsOf keep the LAST. Two different events at one tick - in one batch
    // or across two - made every seat replay one run and sign the hash of another, and an objection then held against
    // every honest seat. A second event at a tick is refused unless it is the very same event (a harmless repeat) in ANOTHER batch;
    // one batch carries at most one of a kind at a tick, the same one twice included (kanban #3291: one zero-size liquidation 8000
    // times in a batch, every copy kept in the stored bytes).
    if (!seen) {
      const kinds = [
        ['liquidation', b.liquidations || [], ([, size]) => String(size),
          'SELECT size FROM liquidations WHERE round_id = ? AND entry_id = ? AND tick = ?', (r) => String(r.size)],
        ['load', b.loads || [], ([, fee, btc, room]) => `${fee},${btc},${room === undefined ? null : room}`,
          'SELECT fee_sats, btc_hund, room FROM loads WHERE round_id = ? AND entry_id = ? AND tick = ?',
          (r) => `${r.fee_sats},${r.btc_hund},${r.room}`],
        ['sample', b.samples || [], ([, price]) => String(price),
          'SELECT price FROM samples WHERE round_id = ? AND entry_id = ? AND tick = ?', (r) => String(r.price)],
        ['tape', b.tapes || [], ([, ...prices]) => Buffer.from(new Int32Array(prices).buffer).toString('hex'),
          'SELECT prices FROM tapes WHERE round_id = ? AND entry_id = ? AND tick = ?',
          (r) => Buffer.from(r.prices).toString('hex')],
      ];
      for (const [name, events, keyOf, sql, storedKey] of kinds) {
        const mine = new Map();
        const stored = this.db.prepare(sql);
        for (const ev of events) {
          const tick = ev[0], key = keyOf(ev);
          if (mine.has(tick))
            throw new Error(mine.get(tick) !== key ? `that batch carries two different ${name}s at tick ${tick}: one event per tick`
              : `that batch carries the same ${name} twice at tick ${tick}: one event per tick`);
          mine.set(tick, key);
          const row = stored.get(b.roundId, b.entryId, tick);
          if (row && storedKey(row) !== key)
            throw new Error(`a different ${name} is already stored at tick ${tick}: one event per tick`);
        }
      }
    }

    // ONE COMMIT FOR THE WHOLE BATCH, not one per row (2026-09-17 19:15, the ghost lag). Every `run` outside a
    // transaction is its own commit, so a batch of six ticks with a sample and a tape cost seven disk syncs on the
    // thread that also pushes other players' trucks: measured live on the Daily, `batch stored` held the loop 24-46 ms
    // and the frames around it made stalls of 263-280 ms. The rows are the same rows and the checks above are
    // unchanged; what changes is that they land together, which is also what a batch means.
    // NOTHING HALF-STORED: a batch that threw leaves the store as it was, and the client is told, as before.
    let seqStored = null;
    const fresh = transact(this.db, () => {
      let stored = 0;
      for (let i = 0; i < b.ticks.length; i++) {
        const words = new Uint8Array(new Int32Array(b.ticks[i]).buffer);
        stored += put.run(b.roundId, b.entryId, at[i], words).changes;
      }
      // kanban #4570: the first time this seat held the run's inputs through this batch's last tick (the first arrival is kept)
      if (stored > 0 && at.length)
        this.db.prepare('INSERT OR IGNORE INTO input_arrivals (round_id, entry_id, last_tick, received_ms) VALUES (?, ?, ?, ?)')
          .run(Buffer.from(b.roundId), Buffer.from(b.entryId), Math.max(...at), Number(this.now()));
      for (const [tick, size] of b.liquidations) putLiq.run(b.roundId, b.entryId, tick, size);
      for (const [tick, fee, btc, room] of (b.loads || []))
        putLoad.run(b.roundId, b.entryId, tick, fee, btc, room === undefined ? null : room);
      for (const [tick, price] of (b.samples || []))
        putSample.run(b.roundId, b.entryId, tick, price);
      for (const [tick, ...prices] of (b.tapes || []))
        putTape.run(b.roundId, b.entryId, tick, new Uint8Array(new Int32Array(prices).buffer));

      if (!seen) {
        // THE NEXT SEQUENCE OFF THE LAST ONE, not off a count of them all: a count walks every batch this entry has
        // published, which by the end of a run is fifteen hundred rows, on the thread that also pushes other players'
        // trucks. The rows are only ever appended, so the last one's number plus one is the same number.
        // kanban #5197: or off the one carried along an endorsed chain (batchesEndorsedBy)
        const last = run && run.seq !== undefined ? run.seq : this.db.prepare(
          'SELECT MAX(seq) m FROM batches WHERE round_id = ? AND entry_id = ?').get(b.roundId, b.entryId).m;
        const n = last === null || last < 0 ? 0 : last + 1;
        seqStored = n;
        this.db.prepare(
          'INSERT INTO batches (round_id, entry_id, seq, batch_id, bytes, signature) VALUES (?, ?, ?, ?, ?, ?)')
          .run(b.roundId, b.entryId, n, id, bytes, signature);
      } else if (signature) {
        this.db.prepare('UPDATE batches SET signature = ? WHERE round_id = ? AND entry_id = ? AND batch_id = ? AND signature IS NULL')
          .run(signature, b.roundId, b.entryId, id);
      }
      return stored;
    });
    if (!seen && run) {   // kanban #4688, #5197: the carried totals, head and next tick follow the row just stored
      run.n += 1; run.bytes += bytes.length; run.head = id; run.seq = seqStored;
      if (at.length) { run.next = at[at.length - 1] + 1; run.ticked = true; }
    }
    return fresh;
  }

  /**
   * HAS THIS ENTRY'S SESSION KEY SIGNED ANYTHING FOR IT AT THIS SEAT (kanban #3682)? A batch (taken only through signedBatch or a mark that
   * endorses it, batchesEndorsedBy), a mark (kept in the chain or refused beside it - both only once their signature verified), or a payout
   * address with its signature. Not a reveal: it opens a commitment the entry itself named, and a copier makes their own commitment with only
   * the public key. Read by the /entry door: in a free round an earlier entry holds its session key only once this is true.
   */
  sessionKeySigned(roundIdBytes, entryIdBytes) {
    const rid = Buffer.from(roundIdBytes), eid = Buffer.from(entryIdBytes);
    return !!(this.db.prepare('SELECT 1 FROM batches WHERE round_id = ? AND entry_id = ? LIMIT 1').get(rid, eid)
      || this.db.prepare('SELECT 1 FROM checkpoints WHERE round_id = ? AND entry_id = ? LIMIT 1').get(rid, eid)
      || this.db.prepare('SELECT 1 FROM offered_marks WHERE round_id = ? AND entry_id = ? LIMIT 1').get(rid, eid)
      || this.db.prepare('SELECT 1 FROM payout_address WHERE entry_id = ? AND signature IS NOT NULL').get(eid));
  }

  /**
   * The tick this entry's next batch has to start at.
   *
   * Not zero when it has none yet: `joinTick` is a field of the entry
   * contract and a player who joined at tick 50 starts at 50. Reading it off
   * the stored contract rather than assuming a start means the node uses the
   * number the player already signed instead of one of its own.
   */
  nextTick(roundIdBytes, entryIdBytes) {
    const row = this.db.prepare(
      'SELECT MAX(tick) t FROM ticks WHERE round_id = ? AND entry_id = ?')
      .get(roundIdBytes, entryIdBytes);
    if (row && row.t !== null) return row.t + 1;
    const e = this.db.prepare('SELECT contract FROM entries WHERE entry_id = ?').get(entryIdBytes);
    return e ? decodeEntryContract(new Uint8Array(e.contract)).joinTick : 0;
  }

  /** The id of the last batch in the chain, or the genesis if there is none. */
  head(roundIdBytes, entryIdBytes) {
    const row = this.db.prepare(
      'SELECT batch_id FROM batches WHERE round_id = ? AND entry_id = ? ORDER BY seq DESC LIMIT 1')
      .get(roundIdBytes, entryIdBytes);
    return row ? new Uint8Array(row.batch_id) : GENESIS;
  }

  /**
   * A checkpoint in. Answers with this node's signed RECEIPT for it, whether
   * it was stored now or had already been stored; equivocation throws.
   *
   * It used to answer the words 'stored' and 'repeat'. Those said whether the
   * database had changed, which is the node's business and not the player's:
   * what a player needs back is evidence, and a receipt is evidence a third
   * party can check without asking this node anything. The two cases answer
   * the SAME bytes on purpose - a client that re-sends because it never
   * learned the first one landed is not in a different position from one that
   * did, and telling them apart would only invite them to be handled
   * differently.
   *
   * THE THREE CASES, and only the middle one is a judgement call the code
   * makes. Nothing at this key: store it. The SAME bytes again: a repeat,
   * answered like a repeated batch is, because re-sending is the right thing
   * for a client that never learned the first one landed. DIFFERENT bytes at
   * the same (round, entry, tick): that is section 13B, and the refusal names
   * both ids so the message itself is the proof rather than a report of one.
   *
   * The primary key would refuse the third case on its own - that is why it is
   * shaped that way - but the error would be SQLite's wording and would not
   * carry the other id. The key is still the guarantee; this only makes the
   * reason legible.
   *
   * The node does not check the state hash. It cannot: nothing here imports
   * the core, and that is deliberate - a daemon that recomputed the state
   * would be a second simulator, and then two of them could disagree.
   */
  /**
   * KEEP THE LOWEST VALID SIGNATURE OF A STORED MARK (kanban #4321, ruling #4400 B): `bytes` is the canonical signed mark, already verified
   * under the entry's session key, with the id of the mark stored at that tick. Replaced only when its signature is lower bytewise and this
   * seat has not yet signed a result for the entry. True when replaced.
   */
  lowerMarkSignature(roundId, entryId, tick, bytes) {
    const row = this.db.prepare('SELECT bytes FROM checkpoints WHERE round_id = ? AND entry_id = ? AND tick = ?').get(roundId, entryId, tick);
    if (!row) return false;
    const have = new Uint8Array(row.bytes);
    if (have.length !== bytes.length || same(have, bytes)) return false;
    const n = have.length;
    const a = have.subarray(n - 64), b = bytes.subarray(n - 64);
    if (!same(have.subarray(0, n - 64), bytes.subarray(0, n - 64))) return false;   // another body: not this rule's (equivocation is by id)
    let lower = false;
    for (let i = 0; i < 64; i++) { if (b[i] !== a[i]) { lower = b[i] < a[i]; break; } }
    if (!lower || this.hasResult(roundId, entryId, this.pubkey)) return false;
    this.db.prepare('UPDATE checkpoints SET bytes = ? WHERE round_id = ? AND entry_id = ? AND tick = ?').run(bytes, roundId, entryId, tick);
    return true;
  }

  /** A peer's copy of a mark this seat holds (kanban #4321, ruling #4400 B): checked under the session key (strict), then lowerMarkSignature. */
  offerMarkCopy(bytes) {
    let c, signature;
    try { ({ body: c, signature } = (() => { const x = splitSigned(bytes); return { body: decodeCheckpoint(x.body), signature: x.signature }; })()); } catch { return false; }
    const canon = joinSigned(encodeCheckpoint(c), signature);
    const e = this.db.prepare('SELECT contract FROM entries WHERE entry_id = ?').get(c.entryId);
    if (!e) return false;
    const at = this.db.prepare('SELECT checkpoint_id FROM checkpoints WHERE round_id = ? AND entry_id = ? AND tick = ?').get(c.roundId, c.entryId, c.tick);
    const id = checkpointId(c);
    if (!at || !same(new Uint8Array(at.checkpoint_id), id)) return false;
    if (this.hasResult(c.roundId, c.entryId, this.pubkey)) return false;   // kanban #4662: signed already - nothing to replace, no verify spent
    let ok = false;
    try { ok = verifyEd25519Strict(signature, id, decodeEntryContract(new Uint8Array(e.contract)).sessionPubkey); } catch { ok = false; }
    return ok && this.lowerMarkSignature(c.roundId, c.entryId, c.tick, canon);
  }

  // `live` (kanban #4275): the player's own /play frame - only its lag refusal is remembered. `carried` (kanban #7271): for a re-run after the close, a mark
  // the caller holds a threshold of verified receipts for - every check of the door but the two an honest seat's first result closed, and no receipt of its own
  checkpoint(bytes, { live = false, carried = false, resume = false } = {}) {
    // The wire record is the checkpoint and then the 64 bytes that sign its
    // id. A message of any other length is refused before anything is parsed,
    // which is also what refuses an unsigned mark: there is no shorter form
    // that means "no signature", so it cannot be omitted by accident.
    const { body, signature } = splitSigned(bytes);
    const c = decodeCheckpoint(body);
    // ONE MARK, ONE BYTE STRING (kanban #2446). decodeCheckpoint speaks every supported version, but checkpointId
    // re-encodes at PROTOCOL_VERSION - so a mark with only its version byte changed is the same mark by id and
    // signature, yet other bytes. Stored as received, two seats handed the two copies would put different bytes into
    // the transcript and sign different transcript hashes for one run (no result at the threshold: a §13C VOID the
    // player chose). From here on this node keeps, serves and compares only the canonical record: the encoding the
    // id is taken over, then the signature.
    bytes = joinSigned(encodeCheckpoint(c), signature);
    const round = this.get(c.roundId);
    if (!round) throw new Error('no such round');
    // AFTER THE CLOSE ONLY THE HELD-BACK FINAL MARK ITSELF, byte for byte (ruled 2026-09-23) - never another mark.
    // Byte for byte in the canonical encoding (kanban #2446): the held copy is put in that form too before comparing.
    if (carried && !resume && round.state === OPEN) throw new Error('the round is open: a carried mark is taken for a re-run only');
    if (carried && resume && round.state !== OPEN) throw new Error('the round is closed: no mark is taken for a resume');
    if (round.state !== OPEN && !carried) {
      const held = this.heldFinalAsk(c.entryId);
      let heldBytes = null;
      try { const h = splitSigned(new Uint8Array(held.mark)); heldBytes = joinSigned(encodeCheckpoint(decodeCheckpoint(h.body)), h.signature); }
      catch { heldBytes = null; }
      if (!heldBytes || !same(heldBytes, bytes)) throw new Error('the round is closed');
    }
    const entry = this.db.prepare('SELECT round_id, contract FROM entries WHERE entry_id = ?')
      .get(c.entryId);
    if (!entry) throw new Error('no such entry');
    if (!same(new Uint8Array(entry.round_id), c.roundId)) throw new Error('entry is not in this round');

    const id = checkpointId(c);

    // THE SIGNATURE, over the tagged id and under the SESSION key.
    //
    // The key is not sent with the mark and is not trusted from it: it is read
    // off the Entry Contract this node already stores, which the player's
    // long-term key certified when they joined. A mark that carried its own
    // key would prove only that whoever wrote it owned some key.
    //
    // The tagged id is signed rather than the raw encoding, so a signature
    // here cannot be replayed as a signature over a different object that
    // encodes to the same bytes.
    //
    // Checked BEFORE the chain and the tick, so an unsigned or forged mark
    // never reaches a rule that could store it, and the refusal names the
    // signature rather than whatever it collided with.
    const sessionPubkey = decodeEntryContract(new Uint8Array(entry.contract)).sessionPubkey;
    let ok = false;
    // THE PLAYER'S SESSION KEY IS STILL ED25519 and is not a node key: it
    // signs marks, it bonds nothing, and 26's one-key ruling is about
    // `node_pubkey`.
    try { ok = verifyEd25519Strict(signature, id, sessionPubkey); } catch { ok = false; }
    if (!ok) throw new Error('the signature does not verify under the entry\'s session key');

    // A FIRST MARK SIGNED AFTER join_tick + THE START DEADLINE IS FORFEIT (§15).
    //
    // The first mark is the one that chains to nothing. Its tick is the
    // player's own, under the entry's session key, so every signer node reads the same
    // number and no clock is consulted. Past the round's line it is the
    // player's own late start: refused - no receipt - and kept as the evidence
    // the entry is FORFEIT. Not ENTRY_VOID: a refund the player could choose by
    // starting late is one §13C forbids. In time, it goes on as any mark. A
    // player with no first mark is decided at the door (server.js door sweep, ALL-BUT-MIN-1727).
    if (same(c.previousHash, NO_PREVIOUS)) {
      const joined = decodeEntryContract(new Uint8Array(entry.contract));
      // AFTER THE DOOR (ALL-BUT-MIN-1727): this signer node already signed the entry FORFEIT because no first mark came
      // before its start window passed. A first mark now is that same late start - refused, kept as the evidence.
      if (!carried && this.hasResult(c.roundId, c.entryId, this.pubkey)) {
        const why = 'this signer node signed the entry FORFEIT at the door: no first mark came before its start window passed';
        this.putStartForfeit({ entryId: c.entryId, roundId: c.roundId, markTick: c.tick, lastTick: joined.joinTick, mark: bytes, why });
        throw new Error(`FORFEIT: ${why}`);
      }
      let decided;
      try {
        const rc = decodeRoundContract(new Uint8Array(round.contract));
        const origin = this.startWindowOrigin(c.entryId, joined, rc);
        decided = firstMarkOutcome({ joinTick: joined.joinTick, ...origin,
          deadlineTicks: startDeadlineOf(rc),
          firstMark: { tick: c.tick, previousHash: c.previousHash } });
      } catch (e) { throw new Error(`that first mark is refused: ${e.message}`); }
      if (decided.outcome) {
        this.putStartForfeit({ entryId: c.entryId, roundId: c.roundId, markTick: c.tick, lastTick: decided.lastTick, mark: bytes, why: decided.why });
        throw new Error(`FORFEIT: ${decided.why}`);
      }
    }

    const at = this.db.prepare(
      'SELECT checkpoint_id FROM checkpoints WHERE round_id = ? AND entry_id = ? AND tick = ?')
      .get(c.roundId, c.entryId, c.tick);
    if (at) {
      // ONE SIGNATURE PER MARK (kanban #4321, ruling #4400 B): Ed25519 lets a player sign one mark many times; a seat that holds two valid
      // signatures over one id keeps the lowest, bytewise, until it signs the run - so seats handed different copies converge on one
      // transcript hash. In an honest run (one signature per mark) nothing changes.
      if (same(new Uint8Array(at.checkpoint_id), id)) { this.lowerMarkSignature(c.roundId, c.entryId, c.tick, bytes); return carried ? null : this.receiptFor(id); }

      // KEPT, THEN REFUSED. The mark does not become a checkpoint and the
      // chain the committee carries is untouched - but the two signed marks
      // together are 13B's complete portable proof, and a node that refuses
      // the second and throws it away has destroyed the only thing that shows
      // what the player did. 13B: "Nodes MUST publish such a proof when they
      // hold one."
      const stored = this.db.prepare(
        'SELECT bytes FROM checkpoints WHERE round_id = ? AND entry_id = ? AND tick = ?')
        .get(c.roundId, c.entryId, c.tick);
      // whether a pair of this entry is held already, asked before this one is kept (kanban #6445)
      const known = this.db.prepare('SELECT 1 FROM equivocations WHERE round_id = ? AND entry_id = ? LIMIT 1').get(c.roundId, c.entryId);
      const kept = this.db.prepare(
        'INSERT OR IGNORE INTO equivocations '
        + '(round_id, entry_id, tick, stored_bytes, offered_bytes, seen_ms) '
        + 'VALUES (?, ?, ?, ?, ?, ?)')
        .run(c.roundId, c.entryId, c.tick, stored.bytes, bytes, this.now());
      // AND PUBLISHED (§25.2,: "equivocation proofs, objections - direct, AND any public broadcast channel"):
      // the first time this node holds a pair of this entry, whoever set `onEquivocation` (the server: the round's publication_relays[])
      // is handed both signed marks. A pair held already is not handed again, so relays that relay do not loop - and ONE PAIR PROVES THE
      // ENTRY'S FORK (kanban #6445): a player who signed a second mark at tick after tick had every seat dial every peer for each. Later pairs
      // are stored and served (GET /equivocation), not sent; a peer the first one did not reach pulls it there.
      if (!known && kept.changes && typeof this.onEquivocation === 'function') {
        try { this.onEquivocation({ roundId: c.roundId, entryId: c.entryId, tick: c.tick, stored: new Uint8Array(stored.bytes), offered: bytes }); }
        catch { /* publishing never undoes the keeping */ }
      }

      throw new Error(
        `equivocation at tick ${c.tick}: ${toHex(at.checkpoint_id)} already stored, `
        + `now ${toHex(id)}`);
    }

    // THE CHAIN, the same rule the batches follow. A `previousHash` nothing
    // ever compares is decoration: it would let a checkpoint be re-parented
    // onto a different history and still be accepted. The first one of a
    // round chains to thirty-two zero bytes. Naming anything that is not the
    // current head - including a parent the node has never stored - is
    // refused here, because only the head can be named.
    const head = this.checkpointHead(c.roundId, c.entryId);
    if (!same(c.previousHash, head.id)) {
      // AND THIS ONE IS KEPT TOO. A mark that names a parent which is not the
      // head is usually an honest client with a stale head - it is refused
      // either way and it does not join the chain. But it is ALSO what the
      // other limb of 13B looks like arriving here: a second chain, built on a
      // parent this node never made the head. Throwing it away destroyed the
      // record, exactly as the same-tick case used to. Whether it proves
      // anything is `provesEquivocation`'s answer, not this door's.
      this.keepOffered(c, id, bytes);
      throw new Error('the checkpoint does not follow the chain head');
    }

    // AND TIME RUNS ONE WAY. Naming the right parent is not enough: a mark at
    // tick 30 that chains onto the mark at tick 60 passed every check above
    // and was stored, and `GET /checkpoints` then handed back [30, 60] - the
    // chain saying one order and the ticks another. That is the re-parenting
    // defect `previousHash` exists to prevent, on the time axis instead of the
    // history axis, so it is refused the same way and with the same shape of
    // message the batch path uses.
    if (head.tick !== null && c.tick <= head.tick) {
      // AND THIS ONE IS KEPT TOO, the third door that used to throw the record
      // away. A mark at tick 30 naming the mark at 60 as its parent passes the
      // head check and dies here - and if the player later sends an honest
      // child of that same parent, those two name one parent and are a fork by
      // 13B's own rule, with the earlier record already gone. Same shape as the
      // two before it: a refusal that discards evidence, in a door no test
      // crossed.
      this.keepOffered(c, id, bytes);
      throw new Error(`expected a tick after ${head.tick}, got ${c.tick}`);
    }

    // AND THE INPUTS MUST BE ONES THIS NODE HAS. `inputChainHash` says which
    // inputs claim to have produced that state; unchecked it is the same
    // decoration `previousHash` would have been, and a checkpoint could name
    // a transcript nobody has.
    //
    // WHAT THIS DOES NOT CHECK, and cannot: that those inputs actually
    // produce that state. That needs a replayer, and nothing in this package
    // imports the core. The node checks it KNOWS the inputs named; proving
    // they lead there is verification, and it has its own stage.
    //
    // The batch head at the moment of arrival is not demanded - a batch
    // reaching past the mark may already be here - so what is required of the
    // NAME is that it is a batch the node holds for this entry, or the genesis.
    if (!same(c.inputChainHash, GENESIS)) {
      const known = this.db.prepare(
        'SELECT 1 k FROM batches WHERE round_id = ? AND entry_id = ? AND batch_id = ?')
        .get(c.roundId, c.entryId, c.inputChainHash);
      if (!known) throw new Error('the checkpoint names inputs this node has not seen');
    }

    // AND THE INPUTS NEVER GO BACK (kanban #2804, #1489 r21-play-2): the head above was checked only for being known, and GENESIS not at
    // all - a mark naming GENESIS (or an earlier batch) after a mark that named a later one was receipted, and the transcript every seat
    // then builds is refused by checkTranscript ("the mark commits to earlier inputs than the one before it"): no seat could replay or sign
    // the run, a player's way to block the result of a losing run. The same rule at the door: refused and kept as offered.
    if (head.tick !== null) {
      const parentRow = this.db.prepare('SELECT bytes FROM checkpoints WHERE round_id = ? AND entry_id = ? AND tick = ?').get(c.roundId, c.entryId, head.tick);
      if (parentRow) {
        const parent = decodeCheckpoint(splitSigned(new Uint8Array(parentRow.bytes)).body);
        const posOf = (h) => {
          if (same(h, GENESIS)) return -1;
          const r = this.db.prepare('SELECT seq FROM batches WHERE round_id = ? AND entry_id = ? AND batch_id = ?').get(c.roundId, c.entryId, h);
          return r ? Number(r.seq) : -1;
        };
        if (posOf(c.inputChainHash) < posOf(parent.inputChainHash)) {
          this.keepOffered(c, id, bytes);
          throw new Error('the checkpoint commits to earlier inputs than the mark before it');
        }
      }
    }

    // AND THE NODE HOLDS EVERY INPUT THAT STATE CAME FROM.
    //
    // A checkpoint at tick T is the core after T steps: it was produced by the
    // inputs of every tick before T. Measured 2026-09-10 on two real daemons:
    // a client that sent no batch at all got all four of its checkpoints
    // receipted by both - and on the Daily, daemon B held 0 ticks of runs it
    // had receipted. A receipt over a state whose inputs this node has never
    // seen is a signature on a claim. So the ticks before T must all be here
    // first (intake already refuses a hole, so "the next tick owed is at least
    // T" is the whole check). A mark sent ahead of its batch is refused, not
    // parked: the client sends it again once its inputs have landed.
    //
    // HOLDING IS NOT REPLAYING. This still does not show those inputs produce
    // that state - nothing in this package imports the core. That is the
    // next cut, and it is verification's.
    const owed = this.nextTick(c.roundId, c.entryId);
    if (c.tick > owed)
      throw new Error(
        `the checkpoint is at tick ${c.tick} and this node holds this run's inputs only `
        + `before tick ${owed}: send the batches first`);

    // NO RECEIPT FOR A RUN PLAYED BEHIND THE CLOCK (kanban #2826, #1489 r23-play-1): a mark's tick is the player's own, so a client
    // that started on time and then slowed its ticks played half a minute behind the round, steering with attested price samples
    // already in hand (§11: sample k is the price of round time). This seat's clock for the run starts at the first mark it holds
    // (its tick, its arrival here); a later mark more than MARK_LAG_TICKS behind that clock is not receipted here, and the receipt
    // threshold decides whether the run stands. Only a live mark of an open round: the held final mark after the close is not asked.
    //
    // AND FROM WHEN THE RUN COULD START, NOT ONLY FROM WHEN ITS FIRST MARK CAME (kanban #3568, audit play a7-1-1): the first mark's
    // arrival is a time the player picks. A client that held its tick-0 first mark back ~15-20 s - inside the tick-only start deadline
    // and the door's walk-away - had that hold-back added to the 600 ticks. So a staked run is also timed from its start origin: the
    // moment this seat saw the stake held (never before the round's start) at the tick the run is owed from then (the start window's
    // origin, §15: max(joinTick, the tick the player had reached)). The stricter of the two clocks decides. An honest client's ticks
    // run with the round's time from its join (the start window counts on that), so a slow first mark is a later tick, not a lag; an
    // entry with no stake seen here (a free round) keeps the first-mark clock alone.
    // FROM 2026.0.39 (RULED 2026-11-25, kanban #3704, audit #3680): ONE CLOCK, THE ROUND'S. Tick t is due at start_time + t x tick_ms; a mark
    // more than MARK_LAG_TICKS plus the start deadline behind it is not receipted - staked or free - and an entry whose stake this seat saw
    // only after its start deadline is ENTRY_VOID here and receipts nothing. Rounds below 39 keep the two clocks below.
    let rcNow = null; try { rcNow = decodeRoundContract(new Uint8Array(round.contract)); } catch { rcNow = null; }
    if (rcNow && timesByRoundClock(rcNow.protocolVersion)) {
      if (this.#lateStakeVoid(c.entryId))
        throw new Error('this signer node holds the entry ENTRY_VOID: its stake was seen held only after its start deadline on the round clock (2026.0.39)');
    }
    if (round.state === OPEN && !carried && (rcNow && timesByRoundClock(rcNow.protocolVersion) || head.tick !== null)) {
      const lag = this.#markLag(round, entry, c.roundId, c.entryId, c.tick, this.now());
      if (lag.behind > lag.bound) {
        if (live) this.#noteLagRefused(id, c);
        throw new Error(lag.roundClock
          ? `the mark at tick ${c.tick} is ${lag.behind} ticks behind the round's clock (more than ${MARK_LAG_TICKS} + the start deadline, ${lag.bound}): not receipted here`
          : `the mark at tick ${c.tick} is ${lag.behind} ticks behind this seat's clock for the run (more than ${MARK_LAG_TICKS}): not receipted here`);
      }
    }
    // AFTER THE CLOSE, THE HELD FINAL MARK IS TIMED BY ITS INPUTS' ARRIVAL HERE (kanban #4570, audit #4535 c0-pat-play-1): the #4275 memory
    // holds only a live /play refusal, so a player that sent the late tail's batches here but its late mark only to a colluding seat left
    // nothing remembered, and #peerFinalMark took that seat's mark at the close - a tail played ~30 s behind the clock, with attested prices
    // known, receipted and signed DELIVERED here. The mark at tick T could not have been played before this seat first held the inputs
    // through T-1, so the same lag rule as at the live door is applied at that time: when those inputs came too far behind, the mark is not
    // taken; with no arrival on record (inputs stored before this rule) it is not taken either - fail closed.
    if (round.state !== OPEN) {
      const late = carried ? this.inputsLagged(c.roundId, c.entryId, c.tick) : this.lateAtClose(id, c);
      if (late !== false) throw new Error(`the held final mark at tick ${c.tick} is not taken after the close: ${late}`);
    }
    // A MARK REFUSED HERE FOR LAG IS NEVER TAKEN LATER (kanban #4275, audit #4138): after the close the lag check does not run, so the
    // held-back final mark a colluding seat alone receipted - the run's tail played long behind the round clock, with attested prices
    // known - was taken here at the close (#peerFinalMark, #3213) and signed. A mark this seat refused live stays refused while the round is
    // open; after the close lateAtClose above decides (kanban #7641): that tail is told by when its inputs came, not by when the mark was offered
    if (round.state === OPEN && this.lagRefused(id, c)) throw new Error('this signer node refused that mark for lag while the round was open: it is not taken after the close');

    this.db.prepare(
      'INSERT INTO checkpoints (round_id, entry_id, tick, checkpoint_id, bytes, received_ms) '
      + 'VALUES (?, ?, ?, ?, ?, ?)')
      .run(c.roundId, c.entryId, c.tick, id, bytes, this.now());
    this.noteEvidenceBlock(c.roundId, c.entryId, id);
    if (round.state === OPEN && typeof this.onInputDelay === 'function') this.#tellInputDelay(rcNow, c, head.tick === null ? 0 : head.tick);
    return carried ? null : this.receiptFor(id);
  }

  /**
   * The last checkpoint in the chain: its id and its tick.
   *
   * The tick comes back with it because both are needed to accept the next
   * one - the id says which history it belongs to, the tick says it comes
   * after. `null` means there is none yet, and the id is then the genesis.
   */
  checkpointHead(roundIdBytes, entryIdBytes) {
    const row = this.db.prepare(
      'SELECT checkpoint_id, tick FROM checkpoints WHERE round_id = ? AND entry_id = ? '
      + 'ORDER BY tick DESC LIMIT 1')
      .get(roundIdBytes, entryIdBytes);
    return row
      ? { id: new Uint8Array(row.checkpoint_id), tick: row.tick }
      : { id: NO_PREVIOUS, tick: null };
  }

  /**
   * Every checkpoint for an entry, in tick order, as the bytes that arrived.
   *
   * Concatenated and nothing else: a signed mark carries no variable-length
   * field, so the stream is self-delimiting and a reader can cut it into
   * fixed-size records - 167 bytes of checkpoint and 64 of signature - without
   * a framing convention to agree on first.
   */
  checkpoints(roundIdBytes, entryIdBytes) {
    const rows = this.db.prepare(
      'SELECT bytes FROM checkpoints WHERE round_id = ? AND entry_id = ? ORDER BY tick')
      .all(roundIdBytes, entryIdBytes);
    const parts = rows.map((r) => new Uint8Array(r.bytes));
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) { out.set(p, at); at += p.length; }
    return { bytes: out, count: parts.length };
  }

  /**
   * The transcript as ONE object, in chain order: what a node hands over.
   *
   * Checked before it leaves, because a node that serves a broken chain has
   * made the next verifier's problem out of its own.
   */
  handOver(roundIdBytes, entryIdBytes) {
    // BUILT ONCE PER CHAIN, NOT PER ASK (kanban #2743, #1489 r6-play-12): GET /transcript is public, and a run cut into one-tick batches
    // (10,800 rows) cost a whole decode, check, encode and hash per request - 132 ms of the seat's thread each, 40 asks 2.8 s. The answer is
    // kept per entry with the chain's length and its head batch's id (the batches are hash-chained, so the head's id names the whole
    // chain); a chain that grew or was taken back and written again is built again.
    const key = `${toHex(roundIdBytes)}:${toHex(entryIdBytes)}`;
    const head = this.db.prepare('SELECT batch_id FROM batches WHERE round_id = ? AND entry_id = ? ORDER BY seq DESC LIMIT 1').get(roundIdBytes, entryIdBytes);
    const now = { n: this.db.prepare('SELECT COUNT(*) AS n FROM batches WHERE round_id = ? AND entry_id = ?').get(roundIdBytes, entryIdBytes).n, last: head ? toHex(new Uint8Array(head.batch_id)) : '' };
    // A PAIR WITH NO BATCHES TAKES NO KEY (kanban #3827, #1489 r40-play-1): any stranger may name any (round, entry) pair, and each
    // made-up one used to take one of the 256 keys and push a long run's answer out, so ~257 cheap asks bought a whole rebuild of it.
    // An empty chain costs nothing to build, so it is built per ask and never kept.
    // A SHORT CHAIN TAKES NO KEY EITHER, AND A FULL CACHE DROPS ITS SHORTEST (kanban #4388, audit play a10-3-1): real entries with one batch
    // each pushed a long run's answer out just the same (257 cheap asks, one whole rebuild). A chain under HANDOVER_KEEP_FROM batches costs
    // about a millisecond to build, so it is built per ask; when the 256 keys are full, the kept chain with the fewest batches goes first
    // (the oldest of those), so only longer runs can push a long run out.
    if (now.n < HANDOVER_KEEP_FROM) return this.#handOverBuilt(roundIdBytes, entryIdBytes);
    if (!this.handedOver) this.handedOver = new Map();
    const kept = this.handedOver.get(key);
    if (kept && kept.n === now.n && kept.last === now.last) return kept.out;
    const out = this.#handOverBuilt(roundIdBytes, entryIdBytes);
    this.handedOver.delete(key); this.handedOver.set(key, { n: now.n, last: now.last, out });
    if (this.handedOver.size > 256) {
      let drop = null, least = Infinity;
      for (const [k, v] of this.handedOver) if (v.n < least) { least = v.n; drop = k; }
      this.handedOver.delete(drop);
    }
    return out;
  }

  /**
   * WHAT A RUN'S PUBLIC ANSWERS ARE BUILT FROM, AS ONE KEY (kanban #3943): the batch chain's length and head batch id (its ticks,
   * liquidations, loads, samples and tapes are written with its batches only), the marks held and the receipts on them. Every one
   * of these tables only grows, so an unchanged key is an unchanged run. null when nothing of the run is held.
   */
  runState(roundIdBytes, entryIdBytes) {
    const head = this.db.prepare('SELECT batch_id FROM batches WHERE round_id = ? AND entry_id = ? ORDER BY seq DESC LIMIT 1').get(roundIdBytes, entryIdBytes);
    const n = this.db.prepare('SELECT COUNT(*) AS n FROM batches WHERE round_id = ? AND entry_id = ?').get(roundIdBytes, entryIdBytes).n;
    const marks = this.db.prepare('SELECT COUNT(*) AS n FROM checkpoints WHERE round_id = ? AND entry_id = ?').get(roundIdBytes, entryIdBytes).n;
    if (n === 0 && marks === 0) return null;
    const receipts = this.db.prepare('SELECT COUNT(*) AS n FROM receipts r JOIN checkpoints c ON c.checkpoint_id = r.checkpoint_id '
      + 'WHERE c.round_id = ? AND c.entry_id = ?').get(roundIdBytes, entryIdBytes).n;
    return `${n}:${head ? toHex(new Uint8Array(head.batch_id)) : ''}:${marks}:${receipts}`;
  }

  #handOverBuilt(roundIdBytes, entryIdBytes) {
    const rows = this.db.prepare(
      'SELECT bytes FROM batches WHERE round_id = ? AND entry_id = ? ORDER BY seq')
      .all(roundIdBytes, entryIdBytes);
    const t = {
      roundId: new Uint8Array(roundIdBytes),
      entryId: new Uint8Array(entryIdBytes),
      batches: rows.map((r) => decodeInputBatch(new Uint8Array(r.bytes))),

      // NO MARKS. This is the store's own copy, handed to a client that is
      // resuming, and the marks it needs travel on `/checkpoints` where the
      // client checks each one against the receipts it recovered - a node's
      // word for its own last mark is exactly what `resume` refuses to take.
      // An empty chain here is not a shortcut: it is the difference between
      // this object and the canonical one, and it shows in the hash.
      marks: [],
    };
    const ok = checkTranscript(t);
    if (!ok.ok)
      throw new Error(`the stored transcript is broken at ${ok.in} ${ok.at}: ${ok.why}`);
    return { bytes: encodeTranscript(t), hash: transcriptHash(t), ticks: ok.ticks };
  }

  /**
   * §13D COPIED RUN (kanban #3615, RULED 2026-11-24; #3612): the earlier entry this entry's run copies, `{ of (hex), words, why }`, or null.
   * Only on a round the rule governs (protocol 39 or later, a shared-world config: copied-run.js copiedRunApplies) - null on every other,
   * so those close, re-run and settle byte for byte as before. Read over the canonical transcripts this seat holds (§13C): this entry's
   * (`canonical` when the caller has it) and each earlier-joined entry's; an entry with none here is not compared. The close and the re-run
   * (verify.js), the objection door (server.js) and the settlement (settlement.js: never back to the copier) ask this one function.
   */
  copiedRun(roundIdBytes, entryIdBytes, canonical = null) {
    const row = this.get(roundIdBytes);
    if (!row) return null;
    const contract = decodeRoundContract(new Uint8Array(row.contract));
    const found = pluginForRound(contract, this.plugins);
    if (!found.ok || !found.plugin || !copiedRunApplies(contract, [...(found.plugin.sharedWorld || [])])) return null;
    const entries = this.entriesOf(roundIdBytes);
    const me = entries.find((e) => toHex(e.entryId) === toHex(entryIdBytes));
    if (!me) return null;
    if (!this.copiedRuns) this.copiedRuns = new Map();
    // ONE BUILD PER UNCHANGED RUN (kanban #4117, #1489 r70-play-2): POST /objection is public and asks this for any (round, entry), and the
    // close, re-run and settlement ask it per entry - each ask built the canonical transcript (§13C) of this entry and of every earlier one.
    // An earlier entry's run is kept with a cheap identity of what the transcript is chosen from (as handOver, #2743): its batch chain's length
    // and head id, its marks' count and last id, the receipts on its marks and the round's quorum; any change builds it again.
    // ONE CACHE PER ROUND (kanban #4710, gap in #4117): one global map of 256 keys that dropped its oldest key on a miss was FIFO - copiedRun
    // walks entriesOf in the same order on every ask, so in a round of more than 256 entries (free shared-world entries cost only keys) every
    // lookup missed and each 1-byte POST /objection rebuilt every run again. The runs are now held per round with no cap on entries (a round's
    // entries are bounded by its own rows); the rounds are kept most-recently-asked last and only the 64 least recently asked are dropped.
    if (!this.copiedRunOf) this.copiedRunOf = new Map();
    const roundKey = toHex(roundIdBytes);
    let runsOfRound = this.copiedRunOf.get(roundKey);
    if (runsOfRound) this.copiedRunOf.delete(roundKey);
    else runsOfRound = new Map();
    this.copiedRunOf.set(roundKey, runsOfRound);
    if (this.copiedRunOf.size > 64) this.copiedRunOf.delete(this.copiedRunOf.keys().next().value);
    const identity = (eid) => {
      const b = this.db.prepare('SELECT COUNT(*) AS n, (SELECT batch_id FROM batches WHERE round_id = ? AND entry_id = ? ORDER BY seq DESC LIMIT 1) AS last FROM batches WHERE round_id = ? AND entry_id = ?')
        .get(roundIdBytes, eid, roundIdBytes, eid);
      const m = this.db.prepare('SELECT COUNT(*) AS n, (SELECT checkpoint_id FROM checkpoints WHERE round_id = ? AND entry_id = ? ORDER BY tick DESC LIMIT 1) AS last FROM checkpoints WHERE round_id = ? AND entry_id = ?')
        .get(roundIdBytes, eid, roundIdBytes, eid);
      const r = this.db.prepare('SELECT COUNT(*) AS n FROM receipts WHERE checkpoint_id IN (SELECT checkpoint_id FROM checkpoints WHERE round_id = ? AND entry_id = ?)')
        .get(roundIdBytes, eid);
      return `${b.n}:${b.last ? toHex(new Uint8Array(b.last)) : ''}:${m.n}:${m.last ? toHex(new Uint8Array(m.last)) : ''}:${r.n}:${neededForRound(this.db, roundIdBytes)}`;
    };
    const runOfEntry = (e, given) => {
      if (given) return runOfTranscript(e, given);
      const key = toHex(e.entryId);
      const id = identity(e.entryId);
      const kept = runsOfRound.get(key);
      if (kept && kept.id === id) return kept.run;
      let t = null;
      try { t = this.canonicalTranscript(roundIdBytes, e.entryId); } catch { t = null; }
      const run = t ? runOfTranscript(e, t) : null;
      runsOfRound.set(key, { id, run });
      return run;
    };
    const runOfTranscript = (e, t) => {
      const key = `${toHex(roundIdBytes)}:${toHex(e.entryId)}:${toHex(t.hash)}`;
      let run = this.copiedRuns.get(key);
      if (!run) {
        try { run = runInputs(e.entry.joinTick, flatten(decodeTranscript(t.bytes))); } catch { return null; }
        this.copiedRuns.set(key, run);
        if (this.copiedRuns.size > 256) this.copiedRuns.delete(this.copiedRuns.keys().next().value);
      }
      return run;
    };
    const mine = runOfEntry(me, canonical);
    if (!mine) return null;
    // §13D AS AMENDED (kanban #4093, ruling #4355 part 2): a round at or above the 1.9.31 cut-over height (its census height, the #3903 one) is
    // judged by when this seat receipted each run's matched span, every other entry compared, earlier and later joiners alike; below it as before
    // 2.0 (ruling #4355 VERSIONS): a round of version 40 or later always, one of 39 at or above the 1.9.31 cut-over height
    if (Number(contract.protocolVersion) >= TWO_ZERO_VERSION || priceFrontJudged(contract)) {
      const all = [];
      for (const e of entries) {
        if (toHex(e.entryId) === toHex(entryIdBytes) || e.entry.joinTick === me.entry.joinTick) continue;
        const run = runOfEntry(e, null);
        if (run) all.push({ entryId: toHex(e.entryId), run });
      }
      const mark = this.db.prepare('SELECT received_ms FROM checkpoints WHERE round_id = ? AND entry_id = ? AND tick > ? ORDER BY tick ASC LIMIT 1');
      // kanban #4611: ordered by when this seat first HELD the matched inputs (the first arrival of the batch carrying the k-th change,
      // input_arrivals #4570), not only by the next covering mark. Marks come once a second, batches ten times: a seat that leaked an honest
      // page's batches let a copier that marks after every batch be receipted first and rule the honest player the copy. The earlier of the
      // two is taken (a store from before #4570 has marks only); the copier's inputs and marks both reach every seat after the victim's batch.
      const held = this.db.prepare('SELECT MIN(received_ms) AS ms FROM input_arrivals WHERE round_id = ? AND entry_id = ? AND last_tick >= ?');
      const receivedTick = (eidHex, run, k) => {
        const abs = run.joinTick + run.changes[k - 1][0];
        const r = mark.get(Buffer.from(roundIdBytes), Buffer.from(eidHex, 'hex'), abs);
        const h = held.get(Buffer.from(roundIdBytes), Buffer.from(eidHex, 'hex'), abs);
        const times = [r && r.received_ms, h && h.ms].filter((v) => v !== null && v !== undefined).map((v) => Number(v));
        if (!times.length) return null;
        const since = BigInt(Math.floor(Math.min(...times))) - BigInt(contract.startTimeMs);
        return since < 0n ? 0 : Number(ticksForMs(since).ticks);
      };
      return copiedRunByReceipt({ entryId: toHex(entryIdBytes), run: mine }, all, receivedTick);
    }
    const others = [];
    for (const e of entries) {
      if (toHex(e.entryId) === toHex(entryIdBytes) || !(e.entry.joinTick < me.entry.joinTick)) continue;
      const run = runOfEntry(e, null);
      if (run) others.push({ entryId: toHex(e.entryId), run });
    }
    return copiedRunOf(mine, others);
  }

  /**
   * THE CANONICAL TRANSCRIPT, section 13C.
   *
   * "For each player, the canonical transcript is the longest checkpoint chain
   * that carries receipts from at least 5 committee nodes, together with the
   * input batches whose hashes it commits to. All nodes replay that object, so
   * 'node A saw more than node B' cannot by itself produce disagreement."
   *
   * SELECTION, NOT SIMULATION. Nothing here replays anything and nothing here
   * imports the core - a daemon that recomputed the state would be a second
   * simulator, and then two of them could disagree, which is the whole thing
   * this protocol is built to avoid. What this does is choose: which marks the
   * committee has actually carried, and which inputs those marks commit to.
   *
   * LONGEST, so a chain that goes live and then falls short is not served
   * whole. The marks the committee carried are canonical and the ones after
   * them are not - and the answer says how many were left behind rather than
   * quietly handing over a shorter object as if it were everything.
   *
   * DISTINCT MEMBERS, not receipts: `receiptCount` counts different keys, so
   * five answers from one node are one node saying it five times.
   */
  canonicalTranscript(roundIdBytes, entryIdBytes) {
    const marks = this.db.prepare(
      'SELECT checkpoint_id, tick, bytes FROM checkpoints '
      + 'WHERE round_id = ? AND entry_id = ? ORDER BY tick')
      .all(roundIdBytes, entryIdBytes);
    if (!marks.length) throw new Error('no checkpoints for that entry');

    // The longest PREFIX every mark of which the committee has carried. A gap
    // ends it: a later mark that five members receipted is not canonical if
    // the mark it chains onto was never carried, because the chain is what
    // makes it mean anything.
    const need = neededForRound(this.db, roundIdBytes);
    let live = 0;
    while (live < marks.length
      && this.receiptCount(marks[live].checkpoint_id) >= need) live++;

    if (live === 0) {
      const held = this.receiptCount(marks[0].checkpoint_id);
      throw new Error(
        `no checkpoint of that entry is carried by ${need} committee `
        + `members: the first has ${held}`);
    }

    // AND THE INPUTS THOSE MARKS COMMIT TO. The last canonical mark names a
    // batch chain head, and the batches up to it are the ones it committed to;
    // anything after that head was never part of what the committee carried.
    const last = decodeCheckpoint(splitSigned(new Uint8Array(marks[live - 1].bytes)).body);
    const rows = this.db.prepare(
      'SELECT bytes FROM batches WHERE round_id = ? AND entry_id = ? ORDER BY seq')
      .all(roundIdBytes, entryIdBytes);

    const batches = [];
    let head = GENESIS;
    let found = toHex(last.inputChainHash) === toHex(GENESIS);
    for (const row of rows) {
      if (found) break;
      const b = decodeInputBatch(new Uint8Array(row.bytes));
      batches.push(b);
      head = batchId(b);
      if (toHex(head) === toHex(last.inputChainHash)) found = true;
    }
    if (!found)
      throw new Error(
        `the last carried checkpoint commits to input chain ${toHex(last.inputChainHash)}, `
        + 'which this node does not hold');

    // AND THE MARKS THEMSELVES GO IN THE OBJECT, not just their count in the
    // answer. §13C names the checkpoint chain FIRST and the batches second,
    // and for a while this served the second half only: two nodes carrying
    // different mark chains over one set of batches - even a node whose
    // player had committed to a different world at the last tick - handed
    // back one `transcriptHash`, so the committee signed results that were
    // indistinguishable by id. What every node replays has to include what
    // the replay is checked against.
    const t = {
      roundId: new Uint8Array(roundIdBytes),
      entryId: new Uint8Array(entryIdBytes),
      batches,
      marks: marks.slice(0, live).map((m) => new Uint8Array(m.bytes)),
    };
    const ok = checkTranscript(t);
    if (!ok.ok)
      throw new Error(`the carried transcript is broken at ${ok.in} ${ok.at}: ${ok.why}`);

    return {
      // WHICH RUN THIS IS, carried out with the digest. Without them a caller
      // holding a canonical transcript and an entry cannot check that the two
      // are the same run, and a result takes its player from the entry and its
      // hash from here - so a wrong pairing would sign one player's drive
      // under another's name.
      roundId: t.roundId,
      entryId: t.entryId,
      bytes: encodeTranscript(t),
      // kanban #4321 (ruling #4400 A): from version 40 over the marks' bodies, not the signatures this seat happens to hold
      hash: transcriptHashFor(t, (() => { try { const row = this.get(roundIdBytes); return row ? decodeRoundContract(new Uint8Array(row.contract)).protocolVersion : null; } catch { return null; } })()),
      ticks: ok.ticks,
      marks: ok.marks,
      dropped: marks.length - live,
      throughTick: ok.throughTick,
      // WHERE THE COMMITTED INPUTS END (kanban #3567): the tick after the last tick of the batches the last carried mark commits to
      // (null: none). A mark may name an earlier head than the ticks below its own tick, so this can be short of throughTick.
      inputsThroughTick: (() => { let end = null; for (const b of batches) { const at = batchTicks(b); if (at.length) end = at[at.length - 1] + 1; } return end; })(),
    };
  }

  /** Which inputs of a run this seat holds, as one word (kanban #7400): its batches by their chain head, and its highest tick. */
  inputsStamp(roundIdBytes, entryIdBytes) {
    const r = this.db.prepare('SELECT batch_id FROM batches WHERE round_id = ? AND entry_id = ? ORDER BY seq DESC LIMIT 1').get(roundIdBytes, entryIdBytes);
    return `${r ? toHex(new Uint8Array(r.batch_id)) : ''}:${this.heldInputTicks(roundIdBytes, entryIdBytes)}`;
  }

  /** Which marks of a run the committee carries here, as one word (kanban #7400): the last mark of canonicalTranscript's prefix, which names
   *  the whole chain before it. Changes exactly when the marks or batches canonicalTranscript takes do. */
  carriedStamp(roundIdBytes, entryIdBytes) {
    const need = neededForRound(this.db, roundIdBytes);
    let last = '';
    for (const m of this.db.prepare('SELECT checkpoint_id FROM checkpoints WHERE round_id = ? AND entry_id = ? ORDER BY tick').all(roundIdBytes, entryIdBytes)) {
      if (this.receiptCount(m.checkpoint_id) < need) break;
      last = toHex(new Uint8Array(m.checkpoint_id));
    }
    return last;
  }

  /**
   * 13B'S PROOF, IF THIS NODE HOLDS ONE.
   *
   * Two signed checkpoints for one `(round, entry, tick)` with different ids.
   * Anyone can check it: the ids differ, the tick is the same, and both
   * signatures verify under the entry's own session key. No replay, no
   * committee, no core - which is why it is the one part of the no-quorum rule
   * a single node can hold up on its own.
   *
   * Answered as the two records and nothing else; what a forfeit costs is
   * settlement, and this object is only the evidence for it.
   */
  equivocation(roundIdBytes, entryIdBytes) {
    const out = this.db.prepare(
      'SELECT tick, stored_bytes, offered_bytes, seen_ms FROM equivocations '
      + 'WHERE round_id = ? AND entry_id = ? ORDER BY tick')
      .all(roundIdBytes, entryIdBytes)
      .map((r) => ({
        how: 'two marks at one tick',
        tick: r.tick,
        stored: new Uint8Array(r.stored_bytes),
        offered: new Uint8Array(r.offered_bytes),
        seenMs: r.seen_ms,
      }));

    // AND THE FORK LIMB, which this node held and could not publish.
    //
    // A mark refused for not following the head sits in `offered_marks`; the
    // chain it contradicts sits in `checkpoints`. Both records were here and
    // the door answered 204, which is 13B's "nodes MUST publish such a proof
    // when they hold one" being false while every test passed - the same-tick
    // pair was measured through the door and the fork pair was measured
    // through `provesEquivocation`, and nothing crossed them.
    //
    // The pairing is the proof's own rule and not a new one: a stored mark at
    // the same TICK contradicts it, and a stored mark naming the same PARENT
    // is the other chain. Nothing here decides - `provesEquivocation` does -
    // and the bytes served are the same bytes a stranger already knows how to
    // check.
    const kept = this.db.prepare(
      'SELECT tick, checkpoint_id, bytes, seen_ms FROM offered_marks '
      + 'WHERE round_id = ? AND entry_id = ? ORDER BY tick')
      .all(roundIdBytes, entryIdBytes);
    if (kept.length) {
      for (const k of kept) {
        const offered = new Uint8Array(k.bytes);
        const mine = decodeCheckpoint(splitSigned(offered).body);
        const against = this.#storedMarkAt(roundIdBytes, entryIdBytes, k.tick) || this.#storedChildOf(roundIdBytes, entryIdBytes, mine.previousHash);
        if (!against) continue;                  // nothing of ours contradicts it
        if (same(against.id, new Uint8Array(k.checkpoint_id))) continue;   // the same mark
        out.push({
          how: against.tick === k.tick ? 'two marks at one tick' : 'two chains from one parent',
          tick: k.tick,
          stored: new Uint8Array(against.bytes),
          offered,
          seenMs: k.seen_ms,
        });
      }
    }
    // AND TWO FIRST MARKS (M3, the guard case's leftover): the first mark this
    // signer node holds and a DIFFERENT one it refused as a late start. Both chain to
    // nothing - one parent, two chains, 13B's second limb - and the pair is the
    // same portable proof `provesEquivocation` checks. Measured before: without
    // it both signer nodes recorded ENTRY_VOID for the player's own split start.
    const late = this.startForfeit(entryIdBytes);
    const heldFirst = this.firstMarkHeld(roundIdBytes, entryIdBytes);
    if (late && heldFirst && !same(late.mark, heldFirst))
      out.push({ how: 'two first marks, one of them late', tick: late.markTick, stored: heldFirst, offered: late.mark,
        seenMs: late.decidedMs });
    // AND TWO FIRST MARKS KEPT AS A PAIR (first_mark_pairs): this signer node holds
    // neither as a checkpoint - e.g. a peer's voided one and a different one sent here.
    for (const r of this.db.prepare('SELECT first_a, first_b, seen_ms FROM first_mark_pairs WHERE round_id = ? AND entry_id = ?')
      .all(roundIdBytes, entryIdBytes)) {
      const a = new Uint8Array(r.first_a);
      const b = new Uint8Array(r.first_b);
      const tickOf = (m) => decodeCheckpoint(splitSigned(m).body).tick;
      out.push({ how: 'two first marks', tick: Math.min(tickOf(a), tickOf(b)), stored: a, offered: b, seenMs: r.seen_ms });
    }
    // AND A FORK PAIR PULLED FROM A PEER (fork_pairs, §13B at any tick)
    for (const r of this.db.prepare('SELECT mark_a, mark_b, seen_ms, receipted FROM fork_pairs WHERE round_id = ? AND entry_id = ?')
      .all(roundIdBytes, entryIdBytes)) {
      const a = new Uint8Array(r.mark_a);
      const b = new Uint8Array(r.mark_b);
      const ca = decodeCheckpoint(splitSigned(a).body), cb = decodeCheckpoint(splitSigned(b).body);
      out.push({ how: ca.tick === cb.tick ? 'two marks at one tick' : 'two chains from one parent', tick: Math.min(ca.tick, cb.tick),
        stored: a, offered: b, seenMs: r.seen_ms, receipted: r.receipted === 1 });
    }
    return out.sort((a, b) => a.tick - b.tick);
  }

  /**
   * THE STORED MARK AT A TICK, AND THE STORED MARK NAMING A PARENT, EACH ONE INDEXED READ (kanban #4365, audit #4138 play a10-1-1, gap in #3741):
   * equivocation() decoded the entry's whole stored chain to pair its offered marks (10,800 marks: ~40 ms), and #3741 kept the decoded chain for
   * only 8 (round, entry) pairs - GET /equivocation rotating over 9 such entries decoded a whole chain on every ask. The stored chain is linear:
   * round.checkpoint stores a mark only when it names the head (the first names NO_PREVIOUS) at a later tick, so the mark naming a parent is
   * the first stored after that parent - read by the primary key (round, entry, tick) and checkpoints_by_id, and its own previousHash checked.
   * Same answer as the decoded chain: the mark at the tick, else the lowest-tick mark naming the same parent. Nothing is kept between asks.
   */
  #storedMarkAt(roundIdBytes, entryIdBytes, tick) {
    const r = this.db.prepare('SELECT tick, checkpoint_id, bytes FROM checkpoints WHERE round_id = ? AND entry_id = ? AND tick = ?')
      .get(roundIdBytes, entryIdBytes, tick);
    return r ? { tick: r.tick, id: new Uint8Array(r.checkpoint_id), bytes: new Uint8Array(r.bytes) } : null;
  }

  #storedChildOf(roundIdBytes, entryIdBytes, parent) {
    let after = -1;
    if (!same(parent, NO_PREVIOUS)) {
      // by checkpoints_by_id (the unary + keeps the planner off the (round, entry) prefix scan of every stored mark)
      const p = this.db.prepare('SELECT tick FROM checkpoints WHERE checkpoint_id = ? AND +round_id = ? AND +entry_id = ?')
        .get(parent, roundIdBytes, entryIdBytes);
      if (!p) return null;                       // a parent this node never stored: no stored mark names it
      after = p.tick;
    }
    const r = this.db.prepare('SELECT tick, checkpoint_id, bytes FROM checkpoints WHERE round_id = ? AND entry_id = ? AND tick > ? ORDER BY tick LIMIT 1')
      .get(roundIdBytes, entryIdBytes, after);
    if (!r) return null;
    const bytes = new Uint8Array(r.bytes);
    if (!same(decodeCheckpoint(splitSigned(bytes).body).previousHash, parent)) return null;
    return { tick: r.tick, id: new Uint8Array(r.checkpoint_id), bytes };
  }

  /**
   * KEEP A PEER'S PROOF OF A FORK AT ANY TICK (§13B "two different checkpoints for the same tick, or two chains that
   * diverge at any tick"): both signed by the entry's session key, one entry, different marks, and the same
   * tick or the same parent - the pair provesEquivocation checks. Anything else is not kept. Answers whether it is held.
   */
  /** Is this pair already kept, as a fork pair or a first-mark pair (each verified when it was stored)? */
  pairKept(entryIdBytes, a, b) {
    const [x, y] = Buffer.compare(Buffer.from(a), Buffer.from(b)) < 0 ? [a, b] : [b, a];
    if (this.db.prepare('SELECT 1 FROM fork_pairs WHERE entry_id = ? AND mark_a = ? AND mark_b = ?').get(entryIdBytes, x, y)) return true;
    return !!this.db.prepare('SELECT 1 FROM first_mark_pairs WHERE entry_id = ? AND ((first_a = ? AND first_b = ?) OR (first_a = ? AND first_b = ?))')
      .get(entryIdBytes, a, b, b, a);
  }

  putForkPair({ a, b, receipted = false, peer = null }) {
    let ca, cb;
    try { ca = this.playerSigned(a); cb = this.playerSigned(b); } catch { return false; }
    // ONE MARK IS ONE ID, NOT ONE BYTE STRING (kanban #2445): a mark with only its version byte changed decodes to the
    // same fields and the same checkpointId, and the player's signature still verifies - the same mark, never a pair.
    if (same(a, b) || same(checkpointId(ca), checkpointId(cb)) || !same(ca.entryId, cb.entryId) || !same(ca.roundId, cb.roundId)) return false;
    if (ca.tick !== cb.tick && !same(ca.previousHash, cb.previousHash)) return false;
    const [x, y] = Buffer.compare(Buffer.from(a), Buffer.from(b)) < 0 ? [a, b] : [b, a];
    // A PAIR PULLED FROM A PEER (`peer`, its address) IS KEPT WITHIN A BOUND PER PEER, AND ITS MARKS' RECORDS AS PULLED (kanban
    // #2060, #1548, #1738, #1883, #1914, #1489): before, every valid pair in a peer's /equivocation answer became a fork_pairs
    // row and two evidence_blocks rows as this seat's OWN records (served on, outside #1883's per-peer bound) - one committee
    // seat that holds a player's session key grew the entry's records at every honest seat without bound on every close
    // retry (300 pairs a pull: 900 fork_pairs and 1800 own evidence rows after three). A pair already held is merged.
    const held = this.db.prepare('SELECT 1 FROM fork_pairs WHERE entry_id = ? AND mark_a = ? AND mark_b = ?').get(ca.entryId, x, y);
    if (peer !== null && !held && !this.#pulledPairRoom('fork_pairs', ca.entryId, peer)) return false;
    // `receipted`: both marks were receipted by a seat - this seat's own chain and a peer's (GET /checkpoints). Kept as the
    // stronger of what any source said, so a pair first pulled unreceipted and then found in two chains counts. A pair
    // kept on this seat's own record stays its own.
    this.db.prepare('INSERT INTO fork_pairs (round_id, entry_id, mark_a, mark_b, seen_ms, receipted, pulled_from) VALUES (?, ?, ?, ?, ?, ?, ?) '
      + 'ON CONFLICT (entry_id, mark_a, mark_b) DO UPDATE SET receipted = MAX(receipted, excluded.receipted)'
      + (peer === null ? ', pulled_from = NULL' : ''))
      .run(ca.roundId, ca.entryId, x, y, this.now(), receipted ? 1 : 0, peer === null ? null : String(peer));
    this.#notePairEvidence(ca, peer);
    this.#notePairEvidence(cb, peer);
    return true;
  }

  /** Room for one more new pair from `peer` in `table` for this entry (PULLED_PAIRS_PER_PEER; kanban #2060). */
  #pulledPairRoom(table, entryIdBytes, peer) {
    return this.db.prepare(`SELECT COUNT(*) n FROM ${table} WHERE entry_id = ? AND pulled_from = ?`).get(entryIdBytes, String(peer)).n
      < PULLED_PAIRS_PER_PEER;
  }

  /** A kept pair's mark as evidence: this seat's own record, or (`peer`) a pulled one, within that peer's bound (kanban #2060). */
  #notePairEvidence(c, peer) {
    if (peer === null) return this.noteEvidenceBlock(c.roundId, c.entryId, checkpointId(c));
    const tip = this.tipOf(c.roundId);
    this.notePulledEvidenceBlock(c.entryId, checkpointId(c), tip && tip.length === 32 ? tip : new Uint8Array(32), undefined, peer);
  }

  /**
   * DOES THIS SIGNER NODE HOLD THE PROOF OF A FORK AT ANY TICK? (§13B) Two different marks of this entry, both
   * signed by its session key, at the same tick or from the same parent - checked here from this node's own store (its
   * stored and refused marks, and the pairs it pulled). The first-mark pair is one such fork and is answered too.
   * Returns `{ tick, how }` - the tick where the chains part - or null. `window` as provenTwoFirstMarks'.
   */
  provenFork(roundIdBytes, entryIdBytes, window = null) {
    for (const f of this.equivocation(roundIdBytes, entryIdBytes)) {
      try {
        const a = f.stored, b = f.offered;
        if (same(a, b)) continue;
        if (window && !(this.markCounts(entryIdBytes, a, window.chain, window.end) && this.markCounts(entryIdBytes, b, window.chain, window.end))) continue;
        // DECIDED ON THE MARKS' FIELDS FIRST, THE SIGNATURES ONLY FOR A PAIR THAT WOULD COUNT (measured live
        // 2026-10-06 on 0.0.2815, entry 0b68a08f): a page stuck on an old head sent 63 refused marks, every one a "second
        // child" of that head and none receipted; verifying both signatures of every pair, on every call, held a seat's one
        // thread at 100% for minutes and five seats never signed the entry. A pair that cannot prove a fork costs a decode.
        const da = decodeCheckpoint(splitSigned(a).body), db = decodeCheckpoint(splitSigned(b).body);
        if (same(checkpointId(da), checkpointId(db))) continue;   // one mark in two encodings (kanban #2445)
        if (!same(da.entryId, entryIdBytes) || !same(db.entryId, entryIdBytes)) continue;
        if (da.tick !== db.tick && !(same(da.previousHash, db.previousHash) && f.receipted === true)) continue;
        const ca = this.playerSigned(a), cb = this.playerSigned(b);
        if (!same(ca.entryId, entryIdBytes) || !same(cb.entryId, entryIdBytes)) continue;
        // TWO MARKS AT ONE TICK forfeit as ever. TWO CHAINS FROM ONE PARENT forfeit only when BOTH marks were receipted by a
        // seat (RULED 2026-10-05 (b)): a mark the seat refused for not following its head - a page stuck on an old
        // head, measured on testnet4 (ea63aa94: 13 marks after @1620 all naming @1560; c35157df: all naming @60) - was never
        // carried, splits no seats, and costs the player nothing. Two first marks are their own path (provenTwoFirstMarks).
        if (ca.tick === cb.tick) return { tick: ca.tick, how: f.how };
        if (same(ca.previousHash, cb.previousHash) && f.receipted === true) return { tick: Math.min(ca.tick, cb.tick), how: f.how };
      } catch { /* not the player's two marks */ }
    }
    return null;
  }

  /** §13B'S PROOF, AT ANY TICK: two first marks, or a fork at any later tick. */
  provenEquivocation(roundIdBytes, entryIdBytes, window = null) {
    return this.provenTwoFirstMarks(roundIdBytes, entryIdBytes, window) || this.provenFork(roundIdBytes, entryIdBytes, window) !== null;
  }

  /**
   * KEEP TWO FIRST MARKS AS THE PLAYER'S PROOF (§13B; M3.3-34, ruled 2026-09-12):
   * both signed by the entry's session key, both chaining to nothing, and not
   * the same mark - the pair provesEquivocation checks. Anything else is not
   * kept. Answers whether the pair is held here now.
   */
  putFirstMarkPair({ a, b, peer = null }) {
    let ca;
    let cb;
    try { ca = this.playerSigned(a); cb = this.playerSigned(b); } catch { return false; }
    // the same mark by id is not two first marks, whatever its bytes (kanban #2445: a stranger's version-byte copy)
    if (same(a, b) || same(checkpointId(ca), checkpointId(cb)) || !same(ca.entryId, cb.entryId) || !same(ca.roundId, cb.roundId)) return false;
    if (!same(ca.previousHash, NO_PREVIOUS) || !same(cb.previousHash, NO_PREVIOUS)) return false;
    const [x, y] = Buffer.compare(Buffer.from(a), Buffer.from(b)) < 0 ? [a, b] : [b, a];
    // A PAIR PULLED FROM A PEER (`peer`): within that peer's bound, its marks' records as pulled (kanban #2060, as putForkPair)
    const held = this.db.prepare('SELECT 1 FROM first_mark_pairs WHERE entry_id = ? AND first_a = ? AND first_b = ?').get(ca.entryId, x, y);
    if (peer !== null && !held && !this.#pulledPairRoom('first_mark_pairs', ca.entryId, peer)) return false;
    if (held) {
      if (peer === null) this.db.prepare('UPDATE first_mark_pairs SET pulled_from = NULL WHERE entry_id = ? AND first_a = ? AND first_b = ?').run(ca.entryId, x, y);
    } else {
      this.db.prepare('INSERT OR IGNORE INTO first_mark_pairs (round_id, entry_id, first_a, first_b, seen_ms, pulled_from) VALUES (?, ?, ?, ?, ?, ?)')
        .run(ca.roundId, ca.entryId, x, y, this.now(), peer === null ? null : String(peer));
    }
    this.#notePairEvidence(ca, peer);
    this.#notePairEvidence(cb, peer);
    return true;
  }

  /**
   * DOES THIS SIGNER NODE HOLD THE PROOF OF TWO FIRST MARKS? (§13B; M3.3-34) Two
   * different marks of this entry, both chaining to nothing, both signed by
   * its session key - checked here, synchronously, from this signer node's own store.
   * That pair forfeits the entry with no quorum, no replay and no window.
   */
  provenTwoFirstMarks(roundIdBytes, entryIdBytes, window = null) {
    const pairs = this.equivocation(roundIdBytes, entryIdBytes).map((f) => [f.stored, f.offered]);
    const voided = this.entryVoid(entryIdBytes);
    const late = this.startForfeit(entryIdBytes);
    if (voided && late) pairs.push([voided.firstMark, late.mark]);
    for (const [a, b] of pairs) {
      try {
        if (same(a, b)) continue;
        // IN A WINDOW (`window`: { chain, end }; RULED 2026-09-24): the pair counts only if both its marks do.
        if (window && !(this.markCounts(entryIdBytes, a, window.chain, window.end) && this.markCounts(entryIdBytes, b, window.chain, window.end))) continue;
        // two first marks only: the parents read before any signature is checked (as provenFork)
        const da = decodeCheckpoint(splitSigned(a).body), db = decodeCheckpoint(splitSigned(b).body);
        // ONE MARK IN TWO ENCODINGS IS NOT TWO FIRST MARKS (kanban #2445): compared by id, as provesEquivocation does
        if (same(checkpointId(da), checkpointId(db))) continue;
        if (!same(da.previousHash, NO_PREVIOUS) || !same(db.previousHash, NO_PREVIOUS)) continue;
        const ca = this.playerSigned(a);
        const cb = this.playerSigned(b);
        if (same(ca.entryId, entryIdBytes) && same(cb.entryId, entryIdBytes)
          && same(ca.previousHash, NO_PREVIOUS) && same(cb.previousHash, NO_PREVIOUS)) return true;
      } catch { /* not the player's two first marks */ }
    }
    return false;
  }

  /** Another signer node's sealed answer with its share of an entry's preimage, kept as it came. */
  putHeldShare({ entryId, signerNode, bytes }) {
    this.db.prepare('INSERT OR IGNORE INTO held_shares (entry_id, signer_node, answer, seen_ms) VALUES (?, ?, ?, ?)')
      .run(entryId, signerNode, bytes, this.now());
  }

  heldShares(entryIdBytes) {
    return this.db.prepare('SELECT answer FROM held_shares WHERE entry_id = ? ORDER BY signer_node').all(entryIdBytes)
      .map((r) => new Uint8Array(r.answer));
  }

  /**
   * The entry contract, as the player signed it.
   *
   * The session key is in it, and 13B's proof cannot be checked without one -
   * so a node that publishes the proof and not this has published something
   * nobody can verify.
   */
  entry(entryIdBytes) {
    const row = this.db.prepare('SELECT contract FROM entries WHERE entry_id = ?')
      .get(entryIdBytes);
    return row ? new Uint8Array(row.contract) : null;
  }

  /** Receipts this node holds for marks it has never seen. 13B's signal. */
  foreignReceipts() {
    return this.db.prepare(
      'SELECT checkpoint_id, node_pubkey, bytes, seen_ms FROM foreign_receipts '
      + 'ORDER BY seen_ms').all()
      .map((r) => ({
        checkpointId: new Uint8Array(r.checkpoint_id),
        nodePubkey: new Uint8Array(r.node_pubkey),
        bytes: new Uint8Array(r.bytes),
        seenMs: r.seen_ms,
      }));
  }

  /**
   * A signed mark this node refused, kept beside the chain it accepted.
   *
   * ONE PLACE, because there is more than one way to be refused and every one
   * of them used to destroy the record. It never joins the chain and it is not
   * a head; whether it proves anything is `equivocation`'s pairing and
   * `provesEquivocation`'s answer.
   */
  keepOffered(c, id, bytes) {
    // AND NOT WITHOUT BOUND (kanban #1548): the player holds its own session key, so every refused frame was one more
    // offered_marks row and one more evidence_blocks row at every seat, read back on every GET /equivocation, every
    // first mark at the door and every close. A fork needs one pair, not thousands. The first OFFERED_KEEP refused marks
    // of an entry are kept as before (one of them may pair with a mark the chain only takes later); past that only a mark
    // that already contradicts the stored chain (same tick, or a parent that has a child here) is kept, and only
    // OFFERED_PROOF_KEEP of those. The rest is refused without a write.
    // THE REFUSAL IS REMEMBERED PAST THE CAP (kanban #3013, audit play r1-1, measured 2026-11-19: from the 73rd stale mark of a stuck page on,
    // this seat refused and kept nothing; one seat listed that player-signed stale mark in its GET /checkpoints, the #2550 guard
    // (refusedOfferedMark) did not find it, and this seat signed an honest stuck page FORFEIT 0). Only its id, at most REFUSED_IDS_KEEP an entry.
    try {
      const ids = this.db.prepare('SELECT COUNT(*) n FROM refused_mark_ids WHERE round_id = ? AND entry_id = ?').get(c.roundId, c.entryId).n;
      if (ids < Round.REFUSED_IDS_KEEP) this.db.prepare('INSERT OR IGNORE INTO refused_mark_ids (checkpoint_id, round_id, entry_id) VALUES (?, ?, ?)').run(id, c.roundId, c.entryId);
    } catch { /* an older store without the table: the capped record below as before */ }
    const held = this.db.prepare('SELECT COUNT(*) n FROM offered_marks WHERE round_id = ? AND entry_id = ?')
      .get(c.roundId, c.entryId).n;
    if (held >= Round.OFFERED_KEEP) {
      if (held >= Round.OFFERED_KEEP + Round.OFFERED_PROOF_KEEP) return;
      const head = this.checkpointHead(c.roundId, c.entryId);
      const pairsNow = !!this.db.prepare(
        'SELECT 1 FROM checkpoints WHERE round_id = ? AND entry_id = ? AND tick = ? AND checkpoint_id != ?')
        .get(c.roundId, c.entryId, c.tick, id)
        || (head.tick !== null && !same(c.previousHash, head.id) && (same(c.previousHash, NO_PREVIOUS)
          || !!this.db.prepare('SELECT 1 FROM checkpoints WHERE round_id = ? AND entry_id = ? AND checkpoint_id = ?')
            .get(c.roundId, c.entryId, c.previousHash)));
      if (!pairsNow) return;
    }
    this.db.prepare(
      'INSERT OR IGNORE INTO offered_marks '
      + '(round_id, entry_id, tick, checkpoint_id, bytes, seen_ms) VALUES (?, ?, ?, ?, ?, ?)')
      .run(c.roundId, c.entryId, c.tick, id, bytes, this.now());
    this.noteEvidenceBlock(c.roundId, c.entryId, id);
  }

  /** Signed marks this node refused and kept, beside the chain it did accept. */
  offeredMarks(roundIdBytes, entryIdBytes) {
    return this.db.prepare(
      'SELECT tick, bytes FROM offered_marks WHERE round_id = ? AND entry_id = ? ORDER BY tick')
      .all(roundIdBytes, entryIdBytes)
      .map((r) => ({ tick: r.tick, bytes: new Uint8Array(r.bytes) }));
  }

  close(id) {
    const round = this.get(id);
    if (!round) throw new Error('no such round');
    if (round.state === CLOSED) return false;
    this.openList.askedMs = 0;
    this.db.prepare('UPDATE rounds SET state = ?, closed_ms = ? WHERE round_id = ?')
      .run(CLOSED, this.now(), id);
    this.contracts.delete(this.hexOf(id));
    if (this.db.isTransaction) this.openList.key = null;   // it may be rolled back: the next openHeld reads the table
    if (this.openList.key !== null) this.closedSinceList.add(this.hexOf(id));
    this.closeSeq++; this.closedLog.push(this.hexOf(id));
    if (this.closedLog.length > Round.CLOSED_LOG) this.closedLog.shift();
    this.openSeq++;
    return true;
  }

  /**
   * The transcript, in tick order: everything needed to replay the round and
   * nothing else. Absolute ticks, so a gap shows as a hole in the numbers
   * rather than as a shorter list nobody can size.
   */
  transcript(roundIdBytes, entryIdBytes) {
    return readTranscript(this.db, roundIdBytes, entryIdBytes);
  }


  /** The live tapes of a run, `[tick, p0 .. p63]`. */
  #tapes(roundIdBytes, entryIdBytes) {
    return this.db.prepare('SELECT tick, prices FROM tapes WHERE round_id = ? AND entry_id = ? ORDER BY tick')
      .all(roundIdBytes, entryIdBytes)
      .map((r) => [r.tick, ...new Int32Array(new Uint8Array(r.prices).slice().buffer)]);
  }

  /**
   * THE BATCHES AFTER ONE THIS NODE HAS ALREADY SEEN, by sequence.
   *
   * `handOver` reads and re-checks the WHOLE chain, which is right for a
   * client resuming and wrong for a picture of the newest six ticks: measured
   * at the end of a full 9000-tick round it walked 1500 batches per frame,
   * ten times a second, per watcher. The chain is append-only and every batch
   * was checked against the stored head on the way in, so a live watcher can
   * check the new ones and no others - once each, still all of them.
   */
  /** The longest batch held for a run, in bytes (0 for none). */
  largestBatch(roundIdBytes, entryIdBytes) {
    const r = this.db.prepare('SELECT max(length(bytes)) AS n FROM batches WHERE round_id = ? AND entry_id = ?').get(roundIdBytes, entryIdBytes);
    return (r && r.n) || 0;
  }

  batchesFrom(roundIdBytes, entryIdBytes, afterSeq = -1) {
    return this.db.prepare(
      'SELECT seq, bytes FROM batches WHERE round_id = ? AND entry_id = ? AND seq > ? ORDER BY seq')
      .all(roundIdBytes, entryIdBytes, afterSeq)
      .map((r) => ({ seq: r.seq, batch: decodeInputBatch(new Uint8Array(r.bytes)) }));
  }

  /**
   * THE TICKS FROM ONE POINT ON, for a run somebody is watching live.
   *
   * `transcript` reads the whole run, which is right for a replay that starts
   * at zero and wrong for a picture of the last six ticks: measured at tick
   * 3599 it cost 8.5 ms of the ~30 ms a live frame was spending on tables
   * rather than on simulation. The liquidations and the loads come whole
   * because there are a handful of them in a run, not thousands.
   */
  ticksFrom(roundIdBytes, entryIdBytes, from) {
    const ticks = this.db.prepare(
      'SELECT tick, words FROM ticks WHERE round_id = ? AND entry_id = ? AND tick >= ? ORDER BY tick')
      .all(roundIdBytes, entryIdBytes, from);
    const liq = this.db.prepare(
      'SELECT tick, size FROM liquidations WHERE round_id = ? AND entry_id = ? AND tick >= ? ORDER BY tick')
      .all(roundIdBytes, entryIdBytes, from);
    // THE LOADS COME WHOLE, and not from `from` on. A load is declared once at
    // roll-out - tick zero of the run - and a live watcher asking for the last
    // six ticks would get none of them and draw the truck at heat zero, which
    // is the fault letter 40 exists to close. There is a handful in a run.
    const loads = this.db.prepare(
      'SELECT tick, fee_sats, btc_hund, room FROM loads WHERE round_id = ? AND entry_id = ? ORDER BY tick')
      .all(roundIdBytes, entryIdBytes);
    // the price samples from `from` on, like the liquidations: each belongs to its own tick
    const samples = this.db.prepare(
      'SELECT tick, price FROM samples WHERE round_id = ? AND entry_id = ? AND tick >= ? ORDER BY tick')
      .all(roundIdBytes, entryIdBytes, from);
    return {
      // the tape comes whole, like the loads: it is handed over once, at the start
      tapes: this.#tapes(roundIdBytes, entryIdBytes),
      from,
      ticks: ticks.map((r) => ({ tick: r.tick, words: [...new Int32Array(new Uint8Array(r.words).buffer)] })),
      liquidations: liq.map((r) => [r.tick, r.size]),
      loads: loads.map((r) => (r.room === null || r.room === undefined ? [r.tick, r.fee_sats, r.btc_hund] : [r.tick, r.fee_sats, r.btc_hund, r.room])),
      samples: samples.map((r) => [r.tick, r.price]),
    };
  }

  /**
   * EVERY ENTRY OF A ROUND, so a daemon that has just closed one can find the
   * runs it must replay without being told what they are.
   */
  /**
   * EVERY ROUND THIS NODE HOLDS THAT IS STILL OPEN, for the lobby door (§25,
   * M3.3-34): the contract as stored and when this node opened it. A closed
   * round is nobody's lobby business.
   */
  /** The rounds this node has closed, the latest first (the /rounds page's finished list, ROUNDS-HTML-1617). */
  finishedRounds(limit = 200) {
    return this.db.prepare('SELECT round_id, contract, closed_ms FROM rounds WHERE state = ? ORDER BY closed_ms DESC LIMIT ?')
      .all(CLOSED, limit)
      .filter((r) => parses(r.contract))
      .map((r) => ({ roundId: new Uint8Array(r.round_id), contract: new Uint8Array(r.contract), closedMs: r.closed_ms }));
  }

  /**
   * THE OPEN ROUNDS' IDS ONLY, in the order they opened - no contract read (2026-10-02, the the test host's load: GET /rounds,
   * which every lobby asks of every node every few seconds, read all ~2,950 held contracts out of the store and decoded each
   * just to list ids it had already decoded and kept - ~24 % of an idle seat's loop while one round ran). A caller that
   * needs a contract it has not kept asks get(id).
   */
  openRoundIds() {
    return this.db.prepare('SELECT round_id FROM rounds WHERE state = ? ORDER BY opened_ms').all(OPEN).map((r) => new Uint8Array(r.round_id));
  }

  openRounds() {
    return this.db.prepare('SELECT round_id, contract, opened_ms FROM rounds WHERE state = ? ORDER BY opened_ms')
      .all(OPEN)
      .filter((r) => parses(r.contract))
      .map((r) => ({ roundId: new Uint8Array(r.round_id), contract: new Uint8Array(r.contract), openedMs: r.opened_ms }));
  }

  /**
   * How many PLAYERS joined at this node in a round, and how many of them it has taken ticks from.
   *
   * PLAYERS, NOT ENTRIES (2026-09-16 15:36: "after each successful run lobby says 1 joined then 2
   * then 3 as if he never left"). Every PLAY is a new entry, so one player's three runs counted three;
   * measured on the Daily, one round held 7 entries from 1 player key. An entry's player is the key in
   * its contract.
   */
  playersOf(roundIdBytes) {
    const ticked = new Set(this.db.prepare('SELECT DISTINCT entry_id FROM ticks WHERE round_id = ?')
      .all(roundIdBytes).map((r) => toHex(new Uint8Array(r.entry_id))));
    const joined = new Set(), playing = new Set();
    for (const r of this.db.prepare('SELECT entry_id, contract FROM entries WHERE round_id = ?').all(roundIdBytes)) {
      let player;
      try { player = toHex(decodeEntryContract(new Uint8Array(r.contract)).playerPubkey); } catch { continue; }
      joined.add(player);
      if (ticked.has(toHex(new Uint8Array(r.entry_id)))) playing.add(player);
    }
    return { joined: joined.size, playing: playing.size };
  }

  // A CANCELLED MARKET ENTRY IS NOT IN ITS ROUND: no table, no settlement, no count
  //
  // A STORED ENTRY THAT NO LONGER DECODES IS NOT IN ITS ROUND EITHER (kanban #1889, #1489 v1-refute-3): the decoder got stricter
  // (#1489 settle-2: a website key frontendPk must be a curve point), and a seat that took such an entry on the build before still
  // holds its bytes. Decoded unguarded, that one row threw for every read of its round - the settlement (entriesOnRecord, the
  // attested plan), the seating and the one-session-key check every new honest entry passes - so the round never settled and took
  // no new entry. Left out, as playersOf already does: it is played against nobody and claimed by no settlement, so its locks
  // expire back to its player by their own timelock, and the round settles for everyone else.
  entriesOf(roundIdBytes) {
    return decodedEntryRows(this.db.prepare(
      'SELECT entry_id, contract FROM entries WHERE round_id = ? AND entry_id NOT IN (SELECT entry_id FROM market_cancels) ORDER BY entry_id')
      .all(roundIdBytes));
  }

  /**
   * THE ROUND'S ENTRIES OF ONE PLAYER KEY (kanban #4310), as entriesOf answers them (entry id order, cancelled orders left out) - read by the key's
   * bytes in the stored contract (contracts.js encodeEntryContract: type u8, version u16, round id, then the player key - bytes 36..67, 1-based),
   * not by decoding every entry of the round: a stranger's thousands of free lockless entries no longer cost each door call.
   */
  entriesOfKey(roundIdBytes, playerPubkey) {
    return decodedEntryRows(this.db.prepare(
      'SELECT entry_id, contract FROM entries WHERE round_id = ? AND substr(contract, 36, 32) = ? AND entry_id NOT IN (SELECT entry_id FROM market_cancels) ORDER BY entry_id')
      .all(roundIdBytes, Buffer.from(playerPubkey)))
      .filter((x) => same(x.entry.playerPubkey, playerPubkey));
  }

  /**
   * THE ENTRIES THAT TAKE A SEAT OF A HEAD-TO-HEAD ROUND (kanban #1437, audit 8 R3): in a paying round only those backed by a lock here - its stake
   * seen, or its stake lock verified and waiting for its fee lock - since the /entry door takes an entry before any lock is verified, and two
   * lockless entries took both seats of a paying round at no cost. `stakeMsat` is the round's: a free round's every entry takes one, as before.
   *
   * `played` (kanban #1544): the entries the close plays and decides - its stake SEEN only, the set the settlement counts (settlement.js
   * entriesOnRecord). A stake lock still waiting for its fee lock holds its seat at the door but is played against nobody and signed VOID:
   * played, it lost into no settlement - its stake came back by refund and the honest winner was paid nothing (a free option).
   *
   * THE SAME SEATS AT EVERY SEAT (kanban #1588, state audit 2026-11-12 sm1-h2h-1): the seats were the first LOCKS to reach this seat, and locks
   * reach the seats in network order - seat 0 seated {A, B}, seat 1 {A, C}, each refused the other's lock as full, and at the close each waited
   * for a lock its own door refused: no seat signed anything, the winner A included. Now /lock keeps every valid lock (no "full" refusal; the
   * close fetches what is missing, server.js takeEntryParts), and a paying head-to-head round seats the game's `players` lock-backed entries
   * with the lowest entry ids (kanban #2538: not the order the entries were taken here - entries posted at the same moment reach the seats in
   * network order). A locked entry outside the seats is played against nobody and signed VOID: its lock is never claimed and comes back.
   */
  /** kanban #4490: (entryId) -> whether its stake or fee lock names another claim key than the round's (this.lockKeyOf); never, with no key. */
  #offKeyOf(roundIdBytes) {
    let key = null;
    try { key = typeof this.lockKeyOf === 'function' ? this.lockKeyOf(roundIdBytes) : null; } catch { key = null; }
    if (!(key instanceof Uint8Array)) return () => false;
    const kh = toHex(key);
    const off = (l) => { if (!l || !l.fields) return false; try { return toHex(lockFieldsFromJson(l.fields).claimPk) !== kh; } catch { return false; } };
    return (entryId) => off(this.stakeLock(entryId)) || off(typeof this.feeLock === 'function' ? this.feeLock(entryId) : null);
  }
  /** kanban #4490: the round's entries whose locks do not name another claim key than the round's (a lock set's view, server.js). */
  onKeyEntriesOf(roundIdBytes) { const offKey = this.#offKeyOf(roundIdBytes); return this.entriesOf(roundIdBytes).filter(({ entryId }) => !offKey(entryId)); }

  seatedEntriesOf(roundIdBytes, stakeMsat, { played = false } = {}) {
    const all = this.entriesOf(roundIdBytes);
    if (stakeMsat === 0n) return all;
    // BACKED BEFORE THE ENTRY CLOSE (kanban #1783, #1551 refute 0, #1489): from the close a head-to-head round's moves are public (GET /reveals), and
    // no door takes a lock new to it from then on (#1551). A lock or a seen stake this seat wrote only after the close - however it got here: a
    // patched door, an operator's hand, a lock pulled from one peer - backs no seat, or a player locked only once the revealed move let him win.
    // A lock repaired from peers keeps the time the round's threshold of seats took it (keepLockTimes). Only on a seat that keeps the lock close
    // (entryCloseGraceMs set, as every live seat's is).
    let close = null;
    if (this.entryCloseGraceMs !== null && this.entryCloseGraceMs !== undefined) {
      try { const row = this.get(roundIdBytes); close = row ? BigInt(decodeRoundContract(new Uint8Array(row.contract)).entryCloseMs) : null; } catch { close = null; }
    }
    const inTime = (ms) => close === null || (ms !== null && ms !== undefined && BigInt(Math.floor(Number(ms))) < close);
    // A STAKE LOCK STILL WAITING FOR ITS FEE LOCK SEATS NO ONE ONCE THE FEE DOOR IS SHUT (kanban #1861, #1551 refute c1551b-0, #1489): from the
    // close no fee lock new to a head-to-head seat is taken (#1551), and a stake counts only with its fee lock (pick a), so such an entry can never
    // be counted - it has no place in the settlement. Seated, it was played at no risk: when it lost, the honest winner was signed DELIVERED but no
    // loser's lock was claimed and nothing was paid (its stake came back by refund); when it won, it took the score. Now only a counted stake (seen
    // before the close) seats it, and the entry is VOID as a lockless one (#1437). A fee lock whose door time stands before the close but whose
    // federation answer comes back after it writes the stake seen at that door time (#1805, #1822), which seats the entry again.
    const feeDoorShut = close !== null && BigInt(Math.floor(Number(this.now()))) >= close;
    // AN ENTRY THIS SEAT DECIDED IS NO MEMBER TAKES NO SEAT (kanban #2281, #2536): an entry fewer seats than the threshold took is ENTRY_VOID
    // 'below-threshold' here (§17, server.js lookAtMembers), but it still counted among the lock-backed entries - with the lowest entry id it
    // took a seat here while the other seats seated the member whose lock it pushed out: two seat sets, no threshold result.
    const noMember = (entryId) => { const v = this.entryVoid(entryId); return !!v && v.evidenceKind === 'below-threshold'; };
    // A LOCK TO ANOTHER KEY THAN THE ROUND'S TAKES NO SEAT (kanban #4490, state audit sm1-h2h-1208-2; ruling #4472 3 "not in the game, not
    // claimed, back at expiry"): #4461 left it out of the settlement only, so it was seated, played and signed WIN/LOSS for an entry the round
    // never settles, and a valid third entry was VOID in its place
    const offKey = this.#offKeyOf(roundIdBytes);
    const locked = all.filter(({ entryId }) => { if (noMember(entryId) || offKey(entryId)) return false; const seen = this.stakeSeen(entryId), lock = this.stakeLock(entryId);
      return (!!seen && inTime(seen.seenMs)) || (!feeDoorShut && !!lock && inTime(lock.verifiedMs)); });
    // `played` (kanban #1544) keeps of the seats only the entries whose stake is SEEN - the seats themselves are the same as the door's (#1588)
    const playedOnly = (list) => played ? list.filter(({ entryId }) => !!this.stakeSeen(entryId)) : list;
    const players = this.#headToHeadPlayers(roundIdBytes);
    if (!players) return playedOnly(locked);
    // SEATED BY ENTRY ID, NOT BY THE ORDER THIS SEAT TOOK THE ENTRIES (kanban #2538, state audit 2026-11-12 sm2-h2h-3): #1588 seated the first
    // `players` lock-backed entries in this seat's insertion order (rowid), on the assumption that every seat took the entries in one order. Two
    // players tapping the same table at the same moment (or the RPS bot entering beside a player) post to all seats in parallel and the entry
    // relay hands each entry on 0.7-1.2 s later: seat 0 held [A, B, C], seat 1 [A, C, B], seat 0 seated {A, B} and seat 1 {A, C}, and no entry got
    // a threshold result - the round was never decided. No order a seat sees locally is the same at every seat; the entry id is. So the seats are
    // the `players` lowest entry ids among the lock-backed entries (`locked` is in entry id order, entriesOf): the same set at every seat that
    // holds the same entries and locks. An entry left outside is VOID and its lock comes back at settlement (#1582). The /entry door still refuses
    // a new entry once the round seats its players (#1437), so only entries that raced in before the seats filled compete for them.
    // A SEEN STAKE GOES BEFORE A STAKE LOCK STILL WAITING FOR ITS FEE LOCK (kanban #2691, audit #1489 r3-h2h-1): a stake lock alone held its seat
    // until the close with no limit, then seated nobody (#1861) - one cheap lock (its stake comes back as VOID) filled a paid table, the doors
    // refused the real second player ("that table is full") and the honest player's round was VOID. The seats are now the entries whose stake is
    // seen (stake and fee lock) by entry id, and only then those still waiting for a fee lock, by entry id - the same at every seat holding the
    // same locks; a real player who locks both parts takes the seat from a stake-only one
    const isSeen = ({ entryId }) => { const seen = this.stakeSeen(entryId); return !!seen && inTime(seen.seenMs); };
    const order = [...locked.filter(isSeen), ...locked.filter((x) => !isSeen(x))];
    const seated = new Set(order.slice(0, players).map(({ entryId }) => Buffer.from(entryId).toString('hex')));
    return playedOnly(locked.filter(({ entryId }) => seated.has(Buffer.from(entryId).toString('hex'))));   // answered in entry id order, as before
  }

  /** The game's players when the round is a hosted head-to-head game's, else null (kanban #1588). */
  // a round whose entries play no marks (head-to-head, attested market): kanban #3320
  #neverReceipted(roundIdBytes) {
    const row = this.get(roundIdBytes);
    if (!row) return false;
    try { const g = pluginForRound(decodeRoundContract(new Uint8Array(row.contract)), this.plugins); return !!(g.ok && (g.headToHead || g.attested)); }
    catch { return false; }
  }

  #headToHeadPlayers(roundIdBytes) {
    const row = this.get(roundIdBytes);
    if (!row) return null;
    let g;
    try { g = pluginForRound(decodeRoundContract(new Uint8Array(row.contract)), this.plugins); } catch { return null; }
    return g.ok && g.headToHead ? g.plugin.manifest.players : null;
  }

  /**
   * A LOCK TAKEN FROM PEERS PAST ITS ROUND'S LOCK CLOSE KEEPS THE TIME THE ROUND'S SEATS TOOK IT (kanban #1783): `ms` is the time at least the
   * round's threshold of its other seats said they verified it (GET /order-locks), which is before that close; the rows only ever move earlier.
   */
  keepLockTimes(entryIdBytes, ms) {
    const id = Buffer.from(entryIdBytes), at = Math.floor(Number(ms));
    this.db.prepare('UPDATE stake_locks SET verified_ms = ? WHERE entry_id = ? AND verified_ms > ?').run(at, id, at);
    this.db.prepare('UPDATE fee_locks SET verified_ms = ? WHERE entry_id = ? AND verified_ms > ?').run(at, id, at);
    this.db.prepare('UPDATE stake_seen SET seen_ms = ? WHERE entry_id = ? AND seen_ms > ?').run(at, id, at);
  }

  /**
   * KEEP A SIGNED RESULT. `bytes` is the protocol's signed record - the body
   * this node encoded and the signature over its id - stored whole, so what is
   * served later is what was signed and not a re-encoding of it.
   *
   * One signer node, one result: a node that signed twice would be equivocating, and
   * the primary key says so rather than keeping both.
   */
  putResult(roundIdBytes, entryIdBytes, nodePubkey, resultIdBytes, bytes) {
    return this.db.prepare(
      'INSERT OR IGNORE INTO results (round_id, entry_id, node_pubkey, result_id, bytes, seen_ms) '
      + 'VALUES (?, ?, ?, ?, ?, ?)')
      .run(roundIdBytes, entryIdBytes, nodePubkey, resultIdBytes, bytes, this.now()).changes;
  }

  /** The result this node keeps for one signer of a run, or null. */
  heldResult(roundIdBytes, entryIdBytes, nodePubkey) {
    const r = this.db.prepare('SELECT result_id, bytes FROM results WHERE round_id = ? AND entry_id = ? AND node_pubkey = ?')
      .get(roundIdBytes, entryIdBytes, nodePubkey);
    return r ? { resultId: new Uint8Array(r.result_id), bytes: new Uint8Array(r.bytes) } : null;
  }

  /** Which run a mark belongs to, so a receipt can say what it completed. */
  runOf(checkpointIdBytes) {
    const row = this.db.prepare(
      'SELECT round_id, entry_id FROM checkpoints WHERE checkpoint_id = ?').get(checkpointIdBytes);
    return row
      ? { roundId: new Uint8Array(row.round_id), entryId: new Uint8Array(row.entry_id) }
      : null;
  }

  /** Has this node already signed a result for that run? */
  hasResult(roundIdBytes, entryIdBytes, nodePubkey) {
    return !!this.db.prepare(
      'SELECT 1 FROM results WHERE round_id = ? AND entry_id = ? AND node_pubkey = ?')
      .get(roundIdBytes, entryIdBytes, nodePubkey);
  }

  // (NO HOLD STORE: putHold, dropHold, hold, holdsOf and holdsInState were the hold invoice's record of a stake - the
  // withdrawn Lightning custody's, §23.6; cut 2b RULED 2026-09-25. A store from before keeps its `holds` table, unread.)

  /**
   * 23.1 STEP 5, THIS NODE'S HALF: the stake was seen paid and held. Written
   * once, the first time Lightning showed it, so later play does not ask again.
   */
  /**
   * WHEN THE 900-TICK START WINDOW OPENS: the tick this node saw the stake HELD (§23.1 step 5).
   *
   * MEASURED on the live Daily before this existed: a paid browser join reached its first mark 4320 ticks
   * after `joinTick + 900`, and 3803 of those ticks - 88% - were the round's clock running while the player
   * waited to pay the invoice. Only 188 fell after the stake was held. So the window was expiring on money,
   * not on driving, and it forfeited a stake that had been paid.
   *
   * `stake_seen.seen_ms` is already written once, the first time Lightning showed the hold, so the origin is
   * read rather than invented. A round with no stake to wait for - a free round - has no such row, and its
   * join tick IS when it can drive: those keep the old origin exactly.
   */
  startWindowOrigin(entryIdBytes, joined, contract) {
    // FROM 2026.0.39 THE ROUND CLOCK AT THE JOIN TICK, never the stake-seen tick (RULED 2026-11-25, kanban #3704, #3680)
    if (contract && timesByRoundClock(contract.protocolVersion)) return { originTick: joined.joinTick, originName: 'join' };
    const reached = this.stakeSeenTick(entryIdBytes);
    if (reached === null) return { originTick: joined.joinTick, originName: 'join' };
    // never before the join: a stake cannot be held before the entry that names it
    return { originTick: Math.max(joined.joinTick, reached), originName: 'stake held' };
  }


  // `atMs` (kanban #1805): the time the seat's door took the lock that counts the stake, when a door did (stake-lock-signer-node.js); else now
  putStakeSeen({ entryId, paidMsat, atMs }) {
    // ONE COMMIT FOR THE STAKE SEEN AND ITS TICK (kanban #4942): a stop between them left the stake seen with no tick
    transact(this.db, () => {
      this.db.prepare('INSERT OR IGNORE INTO stake_seen (entry_id, paid_msat, seen_ms) VALUES (?, ?, ?)')
        .run(Buffer.from(entryId), String(paidMsat), lockDoorMs(atMs, this.now()));
      // AND THE TICK THE PLAYER HAD REACHED BY THEN, which is where §15's start window opens. Written in the
      // same breath and once, because it is a fact about this instant: any later reading would be a different
      // tick. The highest tick already RECEIVED - not one the client asserts - so it is pinned by the same
      // replay as the rest of the transcript. A player who has sent nothing yet gets 0, which is where its run
      // begins anyway, so nothing changes for a free round or for an entry that never played.
      let reached = 0;
      try {
        const last = this.db.prepare('SELECT bytes FROM batches WHERE entry_id = ? ORDER BY seq DESC LIMIT 1')
          .get(Buffer.from(entryId));
        if (last) {
          const b = decodeInputBatch(new Uint8Array(last.bytes));
          const ticks = batchTicks(b);
          if (ticks.length) reached = ticks[ticks.length - 1];
        }
      } catch { reached = 0; }
      this.db.prepare('INSERT OR IGNORE INTO stake_seen_tick (entry_id, tick, seen_ms) VALUES (?, ?, ?)')
        .run(Buffer.from(entryId), reached, this.now());
    });
    this.#lateStakeVoid(entryId);
  }

  /**
   * The last time on the round clock at which an entry's stake may be seen held here: a bigint in ms, or null where no start deadline holds for it
   * (no such entry or round, a version before 39, a free round, a round whose entries play no marks, or a contract that cannot be read).
   */
  stakeDeadlineMs(entryIdBytes) {
    try {
      const e = this.db.prepare('SELECT round_id, contract FROM entries WHERE entry_id = ?').get(Buffer.from(entryIdBytes));
      if (!e) return null;
      const roundId = new Uint8Array(e.round_id);
      const row = this.get(roundId);
      if (!row) return null;
      const rc = decodeRoundContract(new Uint8Array(row.contract));
      if (!timesByRoundClock(rc.protocolVersion) || !(rc.stakeMsat > 0n) || this.#neverReceipted(roundId)) return null;
      const joinTick = decodeEntryContract(new Uint8Array(e.contract)).joinTick;
      return rc.startTimeMs + msForTicks(Number(joinTick) + startDeadlineOf(rc)).ms;
    } catch { return null; }
  }

  /**
   * A STAKE SEEN HELD ONLY AFTER THE ENTRY'S START DEADLINE ON THE ROUND CLOCK IS ENTRY_VOID HERE (2026.0.39, RULED 2026-11-25, kanban #3704,
   * audit #3680): the deadline is start_time + (join_tick + start_deadline) x tick_ms; the seat's stake-seen time is the one stake_seen holds.
   * The run does not play behind everybody; the stake goes back by forfeit or expiry (§23.2). Only a staked round whose entries play marks
   * (a head-to-head or attested round has no start deadline), only from version 39. Answers whether it is that Void. Where this seat already signed
   * its own result for the entry, no Void is written and the answer is false; a Void written before stays.
   */
  #lateStakeVoid(entryIdBytes) {
    try {
      const seen = this.stakeSeen(entryIdBytes);
      if (!seen) return false;
      const deadlineMs = this.stakeDeadlineMs(entryIdBytes);
      if (deadlineMs === null || BigInt(seen.seenMs) <= deadlineMs) return false;
      if (!this.entryVoid(entryIdBytes)) {
        const e = this.db.prepare('SELECT round_id FROM entries WHERE entry_id = ?').get(Buffer.from(entryIdBytes));
        // NEVER BESIDE THIS SEAT'S OWN SIGNED RESULT: a lock repaired late (#7861) would let it sign the stake back, even for a signed loser
        if (this.hasResult(e.round_id, Buffer.from(entryIdBytes), this.pubkey)) return false;
        this.putEntryVoid({ entryId: Buffer.from(entryIdBytes), roundId: Buffer.from(e.round_id), firstMark: new Uint8Array(0), evidenceKind: 'late-stake',
          why: `the stake was seen held here at ${seen.seenMs}, after the entry's start deadline ${deadlineMs} on the round clock (2026.0.39)` });
      }
      return true;
    } catch { return false; }
  }

  /** The tick the player had reached when this node saw the stake held, or null if it never did. */
  stakeSeenTick(entryIdBytes) {
    const row = this.db.prepare('SELECT tick FROM stake_seen_tick WHERE entry_id = ?').get(Buffer.from(entryIdBytes));
    return row ? row.tick : null;
  }

  stakeSeen(entryIdBytes) {
    const row = this.db.prepare('SELECT paid_msat, seen_ms FROM stake_seen WHERE entry_id = ?')
      .get(Buffer.from(entryIdBytes));
    return row ? { paidMsat: BigInt(row.paid_msat), seenMs: row.seen_ms } : null;
  }

  /** The hold's HTLC expiry height, written once, when it was first seen paid (M3.3-30). */
  putHoldExpiry({ entryId, expiryHeight }) {
    this.db.prepare('INSERT OR IGNORE INTO hold_expiry (entry_id, expiry_height, seen_ms) VALUES (?, ?, ?)')
      .run(Buffer.from(entryId), expiryHeight, this.now());
  }

  holdExpiry(entryIdBytes) {
    const row = this.db.prepare('SELECT expiry_height FROM hold_expiry WHERE entry_id = ?')
      .get(Buffer.from(entryIdBytes));
    return row ? row.expiry_height : null;
  }

  /** When the invoice this node issued runs out unpaid - written once, at issue (M3.3-30). */
  putInvoiceExpiry({ entryId, expiresMs }) {
    this.db.prepare('INSERT OR IGNORE INTO invoice_expiry (entry_id, expires_ms) VALUES (?, ?)')
      .run(Buffer.from(entryId), expiresMs);
  }

  invoiceExpiry(entryIdBytes) {
    const row = this.db.prepare('SELECT expires_ms FROM invoice_expiry WHERE entry_id = ?')
      .get(Buffer.from(entryIdBytes));
    return row ? Number(row.expires_ms) : null;
  }

  /**
   * WHAT THIS NODE BELIEVES ABOUT A ROUND'S PAYOUT, and how it changed.
   *
   * One row per round, written before the spend leaves, the way a hold's
   * ACTING is. `txid` is null until a chain took it.
   */
  putPayout({ roundId, tableId, state, why, txid = null, raw = null,
    owedSats = null, owedCount = null }) {
    const had = this.db.prepare(
      'SELECT txid, raw, owed_sats, owed_count FROM payouts WHERE round_id = ?')
      .get(Buffer.from(roundId));
    this.db.prepare(
      'INSERT OR REPLACE INTO payouts (round_id, table_id, state, why, txid, raw, updated_ms, '
      + 'owed_sats, owed_count) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(Buffer.from(roundId), Buffer.from(tableId), state, why,
        txid ? Buffer.from(txid) : (had && had.txid) || null,
        raw ? Buffer.from(raw) : (had && had.raw) || null,
        this.now(),
        owedSats === null ? (had ? had.owed_sats : 0) : Number(owedSats),
        owedCount === null ? (had ? had.owed_count : 0) : Number(owedCount));
    return state;
  }

  payout(roundIdBytes) {
    const row = this.db.prepare(
      'SELECT table_id, state, why, txid, raw, updated_ms, owed_sats, owed_count '
      + 'FROM payouts WHERE round_id = ?')
      .get(Buffer.from(roundIdBytes));
    if (!row) return null;
    return {
      tableId: new Uint8Array(row.table_id),
      state: row.state,
      why: row.why,
      txid: row.txid ? new Uint8Array(row.txid) : null,
      raw: row.raw ? new Uint8Array(row.raw) : null,
      updatedMs: row.updated_ms,
      owedSats: BigInt(row.owed_sats || 0),
      owedCount: row.owed_count || 0,
    };
  }

  /**
   * THIS SIGNER NODE'S NONCE PAIR FOR A ROUND'S SPEND, KEPT WHERE A RESTART CANNOT
   * REACH IT.
   *
   * `PoolSigning` used a Map and letter 19 measured the cost: after a restart
   * five signer nodes minted fresh nonces for a spend they had already signed, which
   * is a second signature over the same input and a second txid. The row is
   * the memory now.
   *
   * Scalars in, scalars out - 32 big-endian bytes each, the ciphersuite's own
   * serialisation - so nothing here decides how a secret is written down.
   */
  putPoolNonce({ roundId, signerNodeId, sighash, hiding, binding, commitHiding, commitBinding,
    spentList = null, spentShare = null, attempt = 0 }) {
    this.db.prepare(
      'INSERT OR REPLACE INTO pool_nonces (round_id, signer_node_id, sighash, hiding, binding, '
      + 'commit_hiding, commit_binding, spent_list, spent_share, attempt, updated_ms) '
      + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(Buffer.from(roundId), String(signerNodeId), Buffer.from(sighash),
        hiding === null ? null : Buffer.from(hiding),
        binding === null ? null : Buffer.from(binding),
        Buffer.from(commitHiding), Buffer.from(commitBinding),
        spentList === null ? null : Buffer.from(spentList),
        spentShare === null ? null : Buffer.from(spentShare),
        attempt, this.now());
    return true;
  }

  /** What this signer node committed to for that round, or null if it committed to nothing. */
  poolNonce(roundIdBytes) {
    const row = this.db.prepare(
      'SELECT signer_node_id, sighash, hiding, binding, commit_hiding, commit_binding, '
      + 'spent_list, spent_share, attempt FROM pool_nonces WHERE round_id = ?')
      .get(Buffer.from(roundIdBytes));
    if (!row) return null;
    return {
      signerNodeId: row.signer_node_id,
      sighash: new Uint8Array(row.sighash),
      hiding: row.hiding ? new Uint8Array(row.hiding) : null,
      binding: row.binding ? new Uint8Array(row.binding) : null,
      commitHiding: new Uint8Array(row.commit_hiding),
      commitBinding: new Uint8Array(row.commit_binding),
      spentList: row.spent_list ? new Uint8Array(row.spent_list) : null,
      spentShare: row.spent_share ? new Uint8Array(row.spent_share) : null,
      attempt: Number(row.attempt || 0),
    };
  }

  /**
   * THE COMMITTEE'S OWN KEY, PER EPOCH (M3.3 item 14).
   *
   * `putEpoch` is a merge: the row is written when this signer node deals, again as
   * contributions arrive, and once more when the key is finished, and none of
   * those may wipe what the others put there. The share in particular is
   * written once and must survive every later touch.
   */
  putEpoch({ epochId, signerNodes, mine = null, share = null, signerNodeNo = null,
    groupPubkey = null, negated = null }) {
    const had = this.db.prepare(
      'SELECT mine, share, signer_node_no, group_pubkey, negated FROM dkg_epochs WHERE epoch_id = ?')
      .get(Buffer.from(epochId));
    const flat = new Uint8Array(signerNodes.length * 32);
    signerNodes.forEach((k, i) => flat.set(k, i * 32));
    // AN EPOCH'S OWN CONTRIBUTION IS ON THE DISK BEFORE IT IS HANDED OUT (kanban #1243)
    durably(this.db, () => this.db.prepare(
      'INSERT OR REPLACE INTO dkg_epochs (epoch_id, signer_nodes, mine, share, signer_node_no, '
      + 'group_pubkey, negated, updated_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(Buffer.from(epochId), Buffer.from(flat),
        mine ? Buffer.from(mine) : (had && had.mine) || null,
        share ? Buffer.from(share) : (had && had.share) || null,
        signerNodeNo === null ? (had ? had.signer_node_no : null) : signerNodeNo,
        groupPubkey ? Buffer.from(groupPubkey) : (had && had.group_pubkey) || null,
        negated === null ? (had ? had.negated : 0) : (negated ? 1 : 0),
        this.now()));
    return true;
  }

  /** The committee of the newest key this node holds a share of, or null. */
  latestSharedEpochSignerNodes() {
    const row = this.db.prepare(
      'SELECT signer_nodes FROM dkg_epochs WHERE share IS NOT NULL ORDER BY updated_ms DESC LIMIT 1').get();
    if (!row) return null;
    const flat = new Uint8Array(row.signer_nodes);
    const signerNodes = [];
    for (let at = 0; at < flat.length; at += 32) signerNodes.push(flat.slice(at, at + 32));
    return signerNodes;
  }

  /** What this node holds for an epoch, or null if it has never seen one. */
  epoch(epochIdBytes) {
    const row = this.db.prepare(
      'SELECT signer_nodes, mine, share, signer_node_no, group_pubkey, negated FROM dkg_epochs WHERE epoch_id = ?')
      .get(Buffer.from(epochIdBytes));
    if (!row) return null;
    const flat = new Uint8Array(row.signer_nodes);
    const signerNodes = [];
    for (let at = 0; at < flat.length; at += 32) signerNodes.push(flat.subarray(at, at + 32));
    return {
      signerNodes,
      mine: row.mine ? new Uint8Array(row.mine) : null,
      share: row.share ? new Uint8Array(row.share) : null,
      signerNodeNo: row.signer_node_no === null ? null : row.signer_node_no,
      groupPubkey: row.group_pubkey ? new Uint8Array(row.group_pubkey) : null,
      negated: !!row.negated,
    };
  }

  /**
   * ONE CONTRIBUTION PER DEALER PER EPOCH, and the primary key is the rule.
   *
   * A signer node that deals twice - after seeing everybody else's commitments - is
   * how the group key would be steered. `INSERT OR IGNORE` means the FIRST
   * deal stands and the second writes nothing, which is the same shape the
   * ticks already use for a repeat.
   */
  rememberContribution({ epochId, dealer, bytes }) {
    return this.db.prepare(
      'INSERT OR IGNORE INTO dkg_contributions (epoch_id, dealer, bytes, accepted_ms) '
      + 'VALUES (?, ?, ?, ?)')
      .run(Buffer.from(epochId), Buffer.from(dealer), Buffer.from(bytes), this.now()).changes > 0;
  }

  /**
   * A dealer's signed deal in the place of the one kept of it (kanban #7583, #7305): only over the deal `was` the caller read, and the deal and
   * its signature's row land together or not at all. True when the row changed.
   */
  replaceContribution({ epochId, dealer, was, bytes, sigText }) {
    return transact(this.db, () => {
      const changed = this.db.prepare('UPDATE dkg_contributions SET bytes = ?, accepted_ms = ? WHERE epoch_id = ? AND dealer = ? AND bytes = ?')
        .run(Buffer.from(bytes), this.now(), Buffer.from(epochId), Buffer.from(dealer), Buffer.from(was)).changes > 0;
      if (changed) {   // over the signature of a deal kept before (kanban #7305): beside another deal than its own it is refused by every member
        const kind = `dealsig-${toHex(dealer)}`;
        this.keepDkgAttempt(epochId, kind, 0, sigText);
        this.db.prepare('UPDATE dkg_attempts SET bytes = ? WHERE epoch_id = ? AND kind = ? AND k = 0').run(Buffer.from(String(sigText), 'utf8'), Buffer.from(epochId), kind);
      }
      return changed;
    }, { durable: true });   // on the disk like a signature kept beside a first deal (keepDkgAttempt)
  }

  /**
   * THE SET THIS NODE SIGNED FOR AN EPOCH (kanban #4051): written once - INSERT OR IGNORE - and the one kept is answered, so two
   * callers racing to sign two sets both get the first one back.
   */
  keepDkgSignedSet(epochIdBytes, bytes) {
    durably(this.db, () => this.db.prepare('INSERT OR IGNORE INTO dkg_signed_sets (epoch_id, bytes, at_ms) VALUES (?, ?, ?)')
      .run(Buffer.from(epochIdBytes), Buffer.from(bytes), this.now()));
    return this.dkgSignedSet(epochIdBytes);
  }

  /**
   * ONE OF THIS NODE'S ATTEMPT MESSAGES FOR AN EPOCH (kanban #4056): written once per (kind, k) - INSERT OR IGNORE - and the one kept is
   * answered. `kind` 'proposal' | 'sign' | 'abandon' (its own messages), 'seen' (a proposal it signed), 'formed', 'start' (its attempt clock).
   */
  keepDkgAttempt(epochIdBytes, kind, k, text) {
    durably(this.db, () => this.db.prepare('INSERT OR IGNORE INTO dkg_attempts (epoch_id, kind, k, bytes, at_ms) VALUES (?, ?, ?, ?, ?)')
      .run(Buffer.from(epochIdBytes), kind, k, Buffer.from(String(text), 'utf8'), this.now()));
    const row = this.db.prepare('SELECT bytes, at_ms FROM dkg_attempts WHERE epoch_id = ? AND kind = ? AND k = ?').get(Buffer.from(epochIdBytes), kind, k);
    return row ? Buffer.from(row.bytes).toString('utf8') : null;
  }

  /** Whether this node keeps its attempt message (kind, k) of an epoch (kanban #4067: one row by its key, not the epoch's every row). */
  hasDkgAttempt(epochIdBytes, kind, k) {
    return !!this.db.prepare('SELECT 1 FROM dkg_attempts WHERE epoch_id = ? AND kind = ? AND k = ?').get(Buffer.from(epochIdBytes), kind, k);
  }

  /** The highest attempt k of this node's messages of one kind for an epoch, or -1 (kanban #4067). */
  newestDkgAttempt(epochIdBytes, kind) {
    const row = this.db.prepare('SELECT max(k) AS k FROM dkg_attempts WHERE epoch_id = ? AND kind = ?').get(Buffer.from(epochIdBytes), kind);
    return row && row.k !== null && row.k !== undefined ? Number(row.k) : -1;
  }

  /** One of this node's attempt rows (kind, k) of an epoch: its text, or null (kanban #4082: asked by its key). */
  dkgAttempt(epochIdBytes, kind, k) {
    const row = this.db.prepare('SELECT bytes FROM dkg_attempts WHERE epoch_id = ? AND kind = ? AND k = ?').get(Buffer.from(epochIdBytes), kind, k);
    return row ? Buffer.from(row.bytes).toString('utf8') : null;
  }

  /** kanban #4450: the claim-key epochs (1, 2, ...) this node opened or joined for a committee base id: [{ epochId, keyEpoch, seatingCloseMs }], by number. */
  keyEpochRows(baseIdBytes) {
    return this.db.prepare('SELECT epoch_id, key_epoch, seating_close_ms FROM claim_key_epochs WHERE base_id = ? ORDER BY key_epoch')
      .all(Buffer.from(baseIdBytes)).map((r) => ({ epochId: new Uint8Array(r.epoch_id), keyEpoch: Number(r.key_epoch), seatingCloseMs: Number(r.seating_close_ms) }));
  }

  /** kanban #4450: one claim-key epoch row by its DKG epoch id: { baseId, keyEpoch, seatingCloseMs } or null. */
  keyEpochRow(epochIdBytes) {
    const r = this.db.prepare('SELECT base_id, key_epoch, seating_close_ms FROM claim_key_epochs WHERE epoch_id = ?').get(Buffer.from(epochIdBytes));
    return r ? { baseId: new Uint8Array(r.base_id), keyEpoch: Number(r.key_epoch), seatingCloseMs: Number(r.seating_close_ms) } : null;
  }

  /** kanban #4450: open (or join) a claim-key epoch - written once (INSERT OR IGNORE); answers the row kept. */
  putKeyEpoch({ epochId, baseId, keyEpoch, seatingCloseMs }) {
    durably(this.db, () => this.db.prepare('INSERT OR IGNORE INTO claim_key_epochs (epoch_id, base_id, key_epoch, seating_close_ms, opened_ms) VALUES (?, ?, ?, ?, ?)')
      .run(Buffer.from(epochId), Buffer.from(baseId), keyEpoch, Math.floor(seatingCloseMs), this.now()));
    return this.keyEpochRow(epochId);
  }

  /** kanban #6202: the claim keys of a committee this node holds no share of, by the epoch threshold members attested them under: [{ keyEpoch, key hex }]. */
  knownKeyEpochs(baseIdBytes) {
    return this.db.prepare("SELECT k, bytes FROM dkg_attempts WHERE epoch_id = ? AND kind = 'known' ORDER BY k").all(Buffer.from(baseIdBytes))
      .map((r) => ({ keyEpoch: Number(r.k), key: Buffer.from(r.bytes).toString('utf8') }));
  }

  /** kanban #6202: give a claim-key epoch's row the start of its slot (the caller checks that no key is kept for it). */
  setKeyEpochClock(epochIdBytes, seatingCloseMs) {
    return durably(this.db, () => this.db.prepare('UPDATE claim_key_epochs SET seating_close_ms = ? WHERE epoch_id = ? AND seating_close_ms <> ?')
      .run(Math.floor(seatingCloseMs), Buffer.from(epochIdBytes), Math.floor(seatingCloseMs)).changes > 0);
  }

  /** This node's row of one kind with the highest k for an epoch, { k, text, atMs } or null (kanban #4082: one row, by the key's index). */
  newestDkgAttemptRow(epochIdBytes, kind) {
    const row = this.db.prepare('SELECT k, bytes, at_ms FROM dkg_attempts WHERE epoch_id = ? AND kind = ? ORDER BY k DESC LIMIT 1').get(Buffer.from(epochIdBytes), kind);
    return row ? { k: Number(row.k), text: Buffer.from(row.bytes).toString('utf8'), atMs: Number(row.at_ms) } : null;
  }

  /**
   * This node's attempt messages (proposal, sign, abandon, seen) of an epoch from attempt `kMin` on: [{ kind, k, text, atMs }], by k
   * (kanban #4083: GET /dkg-attempts serves the last few attempts, never the epoch's whole history).
   */
  dkgAttemptsFrom(epochIdBytes, kMin) {
    const st = this.db.prepare('SELECT kind, k, bytes, at_ms FROM dkg_attempts WHERE epoch_id = ? AND kind = ? AND k >= ? ORDER BY k');
    const out = [];
    for (const kind of ['proposal', 'seen', 'sign', 'abandon'])
      for (const r of st.all(Buffer.from(epochIdBytes), kind, Math.max(0, Math.floor(kMin))))
        out.push({ kind: r.kind, k: Number(r.k), text: Buffer.from(r.bytes).toString('utf8'), atMs: Number(r.at_ms) });
    return out.sort((a, b) => a.k - b.k);
  }

  /** Every attempt message this node keeps for an epoch: [{ kind, k, text, atMs }], by k. */
  dkgAttempts(epochIdBytes) {
    return this.db.prepare('SELECT kind, k, bytes, at_ms FROM dkg_attempts WHERE epoch_id = ? ORDER BY k, kind').all(Buffer.from(epochIdBytes))
      .map((r) => ({ kind: r.kind, k: Number(r.k), text: Buffer.from(r.bytes).toString('utf8'), atMs: Number(r.at_ms) }));
  }

  /** The signed set this node keeps for an epoch, or null. */
  dkgSignedSet(epochIdBytes) {
    const row = this.db.prepare('SELECT bytes FROM dkg_signed_sets WHERE epoch_id = ?').get(Buffer.from(epochIdBytes));
    return row ? new Uint8Array(row.bytes) : null;
  }

  /** Every contribution this node accepted for an epoch, in dealer order. */
  /** This node's attempt rows of an epoch whose kind starts with `prefix` (kanban #4113: 'proof', 'evid-'): [{ kind, k, text }]. */
  dkgAttemptsOfKind(epochIdBytes, prefix) {
    return this.db.prepare("SELECT kind, k, bytes, at_ms FROM dkg_attempts WHERE epoch_id = ? AND kind >= ? AND kind < ? ORDER BY kind, k")
      .all(Buffer.from(epochIdBytes), prefix, prefix + '\uffff').map((r) => ({ kind: r.kind, k: Number(r.k), text: Buffer.from(r.bytes).toString('utf8'), atMs: Number(r.at_ms) }));
  }

  contributionsOf(epochIdBytes) {
    return this.db.prepare(
      'SELECT dealer, bytes FROM dkg_contributions WHERE epoch_id = ? ORDER BY dealer')
      .all(Buffer.from(epochIdBytes))
      .map((r) => ({ dealer: new Uint8Array(r.dealer), bytes: new Uint8Array(r.bytes) }));
  }

  /** Every payout this node was in the middle of, across every round. */
  payoutsInState(state) {
    return this.db.prepare('SELECT round_id FROM payouts WHERE state = ? ORDER BY round_id')
      .all(state)
      .map((r) => ({ roundId: new Uint8Array(r.round_id), ...this.payout(new Uint8Array(r.round_id)) }));
  }

  /** One signer node's signed posting of a run's transcript; one per signer node (P2). */
  putPosting(roundIdBytes, entryIdBytes, signerNodePubkey, bytes) {
    return this.db.prepare(
      'INSERT OR IGNORE INTO postings (round_id, entry_id, signer_node_pubkey, bytes, seen_ms) VALUES (?, ?, ?, ?, ?)')
      .run(roundIdBytes, entryIdBytes, signerNodePubkey, bytes, this.now()).changes;
  }

  /** Every signed posting this node holds for a run, its own included, with when each arrived. */
  postings(roundIdBytes, entryIdBytes) {
    return this.db.prepare(
      'SELECT signer_node_pubkey, bytes, seen_ms FROM postings WHERE round_id = ? AND entry_id = ? ORDER BY signer_node_pubkey')
      .all(roundIdBytes, entryIdBytes)
      .map((r) => ({ signerNodePubkey: new Uint8Array(r.signer_node_pubkey), bytes: new Uint8Array(r.bytes), seenMs: Number(r.seen_ms) }));
  }

  /**
   * One signer node's signed re-run of a suspended result; one per signer node (13A). A re-run counts only if signed
   * within 5 s of this seat's clock when it came (§13A, WINDOW-10-SPEC), so a fresh one that counts replaces a held one;
   * one that does not count is kept only where none is held.
   */
  putRerun(roundIdBytes, entryIdBytes, signerNodePubkey, bytes) {
    const now = this.now();
    const counted = (b, seen) => { try { return withinTolerance(decodeRerunResult(splitSignedRerun(b).body).signedAtMs, seen); } catch { return false; } };
    // A HELD ONE THAT COUNTED IS KEPT: a later copy - this seat's own, signed again for a peer - must not move its arrival.
    const held = this.db.prepare('SELECT bytes, seen_ms FROM reruns WHERE round_id = ? AND entry_id = ? AND signer_node_pubkey = ?')
      .get(roundIdBytes, entryIdBytes, signerNodePubkey);
    const replace = !!held && !counted(new Uint8Array(held.bytes), held.seen_ms) && counted(bytes, now);
    return this.db.prepare(
      `INSERT OR ${replace ? 'REPLACE' : 'IGNORE'} INTO reruns (round_id, entry_id, signer_node_pubkey, bytes, seen_ms) VALUES (?, ?, ?, ?, ?)`)
      .run(roundIdBytes, entryIdBytes, signerNodePubkey, bytes, now).changes;
  }

  /**
   * A SEAT'S FINAL SIGNATURE, AS IT ARRIVED (§13A, WINDOW-10-SPEC): `fault` is protocol finalSigFault's answer at this
   * seat's clock now. One that counts is kept (the latest per seat and run); one refused for its time is kept as
   * evidence against its signer; anything else is dropped. Returns 'kept', 'evidence', 'evidence-held' or 'refused'.
   * ONE EVIDENCE ROW PER SEAT AND ENTRY (kanban #2256, refute of #1817): final_sig_evidence is keyed by the bytes, so one
   * committee seat with no kept FINAL on a real entry signed any number of back-dated FINALs (invented runs, or one run
   * 1 ms apart) and every honest seat stored each as a new row and logged it - 400 of 400 measured, nothing reads or prunes
   * them. One row is already proof against the signer: at most FINAL_SIG_EVIDENCE_PER_SIGNER (4 - room for an early and a
   * time-off one, as window-10 measures) are stored per (round, entry, signer); a later one is not ('evidence-held',
   * answered as before and not logged again).
   */
  putFinalSig(roundIdBytes, entryIdBytes, x, bytes, fault, seenMs = this.now()) {
    if (!fault) {
      // THE FIRST FINAL OF A SIGNER IS KEPT, NEVER REPLACED (kanban #4159, audit #4138 q90-longrun-gossip-1): GET /final-sig signs FINAL at the
      // clock of the ask, and a stranger posting that fresh one back replaced the stored row with seen_ms = now - a round FINAL days ago counted
      // as served today in GET /served (item splits, the bounty's daily check, the funding signal). The first one seen dates the service.
      this.db.prepare('INSERT OR IGNORE INTO final_sigs (round_id, entry_id, run_id, signer_pubkey, bytes, seen_ms) VALUES (?, ?, ?, ?, ?, ?)')
        .run(roundIdBytes, entryIdBytes, x.runId, x.signerPubkey, bytes, seenMs);
      return 'kept';
    }
    if (fault.evidence && fault.x) {
      const put = this.db.prepare(
        `INSERT OR IGNORE INTO final_sig_evidence (round_id, entry_id, signer_pubkey, bytes, seen_ms, why) SELECT ?, ?, ?, ?, ?, ?
          WHERE (SELECT COUNT(*) FROM final_sig_evidence WHERE round_id = ? AND entry_id = ? AND signer_pubkey = ?) < ?`)
        .run(roundIdBytes, entryIdBytes, fault.x.signerPubkey, bytes, seenMs, fault.why, roundIdBytes, entryIdBytes, fault.x.signerPubkey,
          FINAL_SIG_EVIDENCE_PER_SIGNER);
      return put.changes ? 'evidence' : 'evidence-held';
    }
    return 'refused';
  }

  /** The FINAL signatures this seat holds on one run, each with when it came. */
  finalSigs(roundIdBytes, entryIdBytes, runIdBytes) {
    return this.db.prepare('SELECT signer_pubkey, bytes, seen_ms FROM final_sigs WHERE round_id = ? AND entry_id = ? AND run_id = ? ORDER BY signer_pubkey')
      .all(roundIdBytes, entryIdBytes, runIdBytes)
      .map((r) => ({ signerPubkey: new Uint8Array(r.signer_pubkey), bytes: new Uint8Array(r.bytes), seenMs: Number(r.seen_ms) }));
  }

  /** The seats whose FINAL signature on any entry of a round this seat holds, node keys hex (§5A.3 "Stalled in its rounds", kanban #1066). */
  finalSigners(roundIdBytes) {
    return this.db.prepare('SELECT DISTINCT signer_pubkey FROM final_sigs WHERE round_id = ?').all(Buffer.from(roundIdBytes)).map((r) => Buffer.from(r.signer_pubkey).toString('hex'));
  }

  /** Every FINAL signature this seat holds for one entry, on any run: GET /audit-run hands them on, the arbitration set reads what settled off them. */
  entryFinalSigs(roundIdBytes, entryIdBytes) {
    return this.db.prepare('SELECT bytes FROM final_sigs WHERE round_id = ? AND entry_id = ? ORDER BY run_id, signer_pubkey').all(roundIdBytes, entryIdBytes).map((r) => new Uint8Array(r.bytes));
  }

  /**
   * EVERY FINAL SIGNATURE THAT CAME BETWEEN TWO TIMES, by round (who served a round in the last 24 h): rows that
   * arrived in [fromMs, toMs + 5 s) - a FINAL counts only when signed within 5 s of its arrival, so its own time is then within the
   * window or just past it; the protocol's servedNodes reads the signed time itself.
   */
  // kanban #4020: a round's FINALs in key order (entry, run, signer), as finalSigRowsBetween reads them - ORDER BY round_id alone left their
  // order to the sort, and servedNodes reads a signer's first FINAL on a round
  finalSigsBetween(fromMs, toMs) {
    const byRound = new Map();
    for (const r of this.db.prepare('SELECT round_id, bytes FROM final_sigs WHERE seen_ms >= ? AND seen_ms < ? ORDER BY round_id, entry_id, run_id, signer_pubkey')
      .all(Number(fromMs) - 5000, Number(toMs) + 5000)) {
      const k = toHex(r.round_id);
      if (!byRound.has(k)) byRound.set(k, { roundId: new Uint8Array(r.round_id), finals: [] });
      byRound.get(k).finals.push(new Uint8Array(r.bytes));
    }
    return [...byRound.values()];
  }

  /**
   * THE FINAL ROWS THAT CAME IN [fromMs, toMs), each as it is kept (kanban #4020): GET /served's rounded read (server.js servedFinalsOf) -
   * its round, its key in final_sigs (entry, run and signer, one byte a character: `row`, ordered as the key), its bytes and when it came; in finalSigsBetween's order.
   */
  finalSigRowsBetween(fromMs, toMs) {
    let last = { rid: null };
    return this.db.prepare('SELECT round_id, entry_id, run_id, signer_pubkey, bytes, seen_ms FROM final_sigs WHERE seen_ms >= ? AND seen_ms < ? ORDER BY round_id, entry_id, run_id, signer_pubkey')
      .all(Number(fromMs), Number(toMs))
      .map((r) => {
        const rid = toHex(r.round_id);
        if (rid !== last.rid) last = { rid, roundId: new Uint8Array(r.round_id) };   // the rows of one round share its id
        return { roundId: last.roundId, rid: last.rid, row: Buffer.concat([r.entry_id, r.run_id, r.signer_pubkey]).toString('latin1'),
          bytes: new Uint8Array(r.bytes), seenMs: Number(r.seen_ms) };
      });
  }

  /**
   * EVERY OUTCOME ATTESTATION KEPT BETWEEN TWO TIMES, by round (kanban #3069): a market round settles on an attested outcome and never gets a
   * FINAL, so the node bounty check reads its committee's service from these. -> [{ roundId, attestations: [bytes] }]
   */
  attestationsBetween(fromMs, toMs) {
    const byRound = new Map();
    for (const r of this.db.prepare('SELECT round_id, bytes FROM outcome_attestations WHERE received_ms >= ? AND received_ms < ? ORDER BY round_id')
      .all(Number(fromMs), Number(toMs))) {
      const k = toHex(r.round_id);
      if (!byRound.has(k)) byRound.set(k, { roundId: new Uint8Array(r.round_id), attestations: [] });
      byRound.get(k).attestations.push(new Uint8Array(r.bytes));
    }
    return [...byRound.values()];
  }

  /** The FINAL signatures refused for their time (§13A rule 3), as evidence. */
  finalSigEvidence(roundIdBytes, entryIdBytes) {
    return this.db.prepare('SELECT signer_pubkey, bytes, seen_ms, why FROM final_sig_evidence WHERE round_id = ? AND entry_id = ? ORDER BY seen_ms')
      .all(roundIdBytes, entryIdBytes)
      .map((r) => ({ signerPubkey: new Uint8Array(r.signer_pubkey), bytes: new Uint8Array(r.bytes), seenMs: Number(r.seen_ms), why: r.why }));
  }

  /** Every signed re-run this node holds for a run, its own included. */
  reruns(roundIdBytes, entryIdBytes) {
    return this.db.prepare(
      'SELECT signer_node_pubkey, bytes, seen_ms FROM reruns WHERE round_id = ? AND entry_id = ? ORDER BY signer_node_pubkey')
      .all(roundIdBytes, entryIdBytes)
      .map((r) => ({ signerNodePubkey: new Uint8Array(r.signer_node_pubkey), bytes: new Uint8Array(r.bytes), seenMs: Number(r.seen_ms) }));
  }

  /** A slash proof this node filed, with its evidence; one per accused signer node per run. */
  putSlashProof(roundIdBytes, entryIdBytes, nodePubkey, proofId, bytes) {
    return this.db.prepare(
      'INSERT OR IGNORE INTO slash_proofs (round_id, entry_id, node_pubkey, proof_id, bytes, seen_ms) VALUES (?, ?, ?, ?, ?, ?)')
      .run(roundIdBytes, entryIdBytes, nodePubkey, proofId, bytes, this.now()).changes;
  }

  /** EVERY slash proof this node filed, newest first (the arbitration set's intake, GET /slashes). */
  allSlashProofs({ limit = 500 } = {}) {
    return this.db.prepare('SELECT round_id, entry_id, node_pubkey, proof_id, seen_ms FROM slash_proofs ORDER BY seen_ms DESC LIMIT ?').all(limit)
      .map((r) => ({ roundId: new Uint8Array(r.round_id), entryId: new Uint8Array(r.entry_id), nodePubkey: new Uint8Array(r.node_pubkey),
        proofId: new Uint8Array(r.proof_id), seenMs: Number(r.seen_ms) }));
  }

  /** Every slash proof this node filed for a run. */
  slashProofs(roundIdBytes, entryIdBytes) {
    return this.db.prepare(
      'SELECT node_pubkey, proof_id, bytes, seen_ms FROM slash_proofs WHERE round_id = ? AND entry_id = ? ORDER BY node_pubkey')
      .all(roundIdBytes, entryIdBytes)
      .map((r) => ({ nodePubkey: new Uint8Array(r.node_pubkey), proofId: new Uint8Array(r.proof_id),
        bytes: new Uint8Array(r.bytes), seenMs: Number(r.seen_ms) }));
  }

  /** A slash proof against one signer of an agreed re-run (slice C2c); one per signer, a second is ignored. */
  putRerunSlashProof(roundIdBytes, entryIdBytes, nodePubkey, proofId, bytes) {
    return this.db.prepare(
      'INSERT OR IGNORE INTO rerun_slash_proofs (round_id, entry_id, node_pubkey, proof_id, bytes, seen_ms) VALUES (?, ?, ?, ?, ?, ?)')
      .run(roundIdBytes, entryIdBytes, nodePubkey, proofId, bytes, this.now()).changes;
  }

  /** EVERY proof this node filed against a re-run's signers, newest first. */
  allRerunSlashProofs({ limit = 500 } = {}) {
    return this.db.prepare('SELECT proof_id, seen_ms FROM rerun_slash_proofs ORDER BY seen_ms DESC LIMIT ?').all(limit)
      .map((r) => ({ proofId: new Uint8Array(r.proof_id), seenMs: Number(r.seen_ms) }));
  }

  /** Every slash proof this node filed against the signers of a run's agreed re-run. */
  rerunSlashProofs(roundIdBytes, entryIdBytes) {
    return this.db.prepare(
      'SELECT node_pubkey, proof_id, bytes, seen_ms FROM rerun_slash_proofs WHERE round_id = ? AND entry_id = ? ORDER BY node_pubkey')
      .all(roundIdBytes, entryIdBytes)
      .map((r) => ({ nodePubkey: new Uint8Array(r.node_pubkey), proofId: new Uint8Array(r.proof_id),
        bytes: new Uint8Array(r.bytes), seenMs: Number(r.seen_ms) }));
  }

  /** A slash proof against a contradicted AUDIT (§13A.1, kanban #724, #725); one per auditor and round, a second is ignored. */
  putAuditSlashProof(roundIdBytes, entryIdBytes, nodePubkey, proofId, bytes) {
    return this.db.prepare(
      'INSERT OR IGNORE INTO audit_slash_proofs (round_id, node_pubkey, entry_id, proof_id, bytes, seen_ms) VALUES (?, ?, ?, ?, ?, ?)')
      .run(roundIdBytes, nodePubkey, entryIdBytes, proofId, bytes, this.now()).changes;
  }

  /** Every slash proof this node filed against a round's AUDITs, or all of them (newest first) for GET /slashes. */
  auditSlashProofs(roundIdBytes = null, { limit = 500 } = {}) {
    const rows = roundIdBytes
      ? this.db.prepare('SELECT round_id, node_pubkey, entry_id, proof_id, bytes, seen_ms FROM audit_slash_proofs WHERE round_id = ? ORDER BY node_pubkey').all(roundIdBytes)
      : this.db.prepare('SELECT round_id, node_pubkey, entry_id, proof_id, bytes, seen_ms FROM audit_slash_proofs ORDER BY seen_ms DESC LIMIT ?').all(limit);
    return rows.map((r) => ({ roundId: new Uint8Array(r.round_id), nodePubkey: new Uint8Array(r.node_pubkey), entryId: new Uint8Array(r.entry_id),
      proofId: new Uint8Array(r.proof_id), bytes: new Uint8Array(r.bytes), seenMs: Number(r.seen_ms) }));
  }

  /** A SECOND RESULT OF ONE SIGNER ABOUT ONE RUN, with the first (5A.3 row 1, kanban #986): kept once per (round, entry, node). */
  putDoubleResult(roundIdBytes, entryIdBytes, nodePubkey, first, second) {
    return this.db.prepare('INSERT OR IGNORE INTO double_results (round_id, entry_id, node_pubkey, first, second, seen_ms) VALUES (?, ?, ?, ?, ?, ?)')
      .run(roundIdBytes, entryIdBytes, nodePubkey, first, second, this.now()).changes;
  }

  /** The proof filed from a kept pair: once, so two passes publish it once. */
  fileDoubleResult(roundIdBytes, entryIdBytes, nodePubkey, proofId, bytes) {
    return this.db.prepare('UPDATE double_results SET proof_id = ?, bytes = ? WHERE round_id = ? AND entry_id = ? AND node_pubkey = ? AND proof_id IS NULL')
      .run(proofId, bytes, roundIdBytes, entryIdBytes, nodePubkey).changes;
  }

  /** Every pair kept for a run, filed or not. */
  doubleResults(roundIdBytes, entryIdBytes) {
    return this.db.prepare('SELECT node_pubkey, first, second, proof_id, bytes FROM double_results WHERE round_id = ? AND entry_id = ? ORDER BY node_pubkey')
      .all(roundIdBytes, entryIdBytes)
      .map((r) => ({ nodePubkey: new Uint8Array(r.node_pubkey), first: new Uint8Array(r.first), second: new Uint8Array(r.second),
        proofId: r.proof_id ? new Uint8Array(r.proof_id) : null, bytes: r.bytes ? new Uint8Array(r.bytes) : null }));
  }

  /** The runs with a pair not filed yet, seen since `sinceMs`: a pair that names no bond for that long stays kept, and unfiled. */
  unfiledDoubleResults(sinceMs) {
    return this.db.prepare('SELECT DISTINCT round_id, entry_id FROM double_results WHERE proof_id IS NULL AND seen_ms >= ?').all(sinceMs)
      .map((r) => ({ roundId: new Uint8Array(r.round_id), entryId: new Uint8Array(r.entry_id) }));
  }

  /** Every proof of two results this node filed for a round, or all of them (newest first) for GET /slashes. */
  doubleSlashProofs(roundIdBytes = null, { limit = 500 } = {}) {
    const rows = roundIdBytes
      ? this.db.prepare('SELECT round_id, entry_id, node_pubkey, proof_id, bytes, seen_ms FROM double_results WHERE round_id = ? AND proof_id IS NOT NULL ORDER BY node_pubkey').all(roundIdBytes)
      : this.db.prepare('SELECT round_id, entry_id, node_pubkey, proof_id, bytes, seen_ms FROM double_results WHERE proof_id IS NOT NULL ORDER BY seen_ms DESC LIMIT ?').all(limit);
    return rows.map((r) => ({ roundId: new Uint8Array(r.round_id), entryId: new Uint8Array(r.entry_id), nodePubkey: new Uint8Array(r.node_pubkey),
      proofId: new Uint8Array(r.proof_id), bytes: new Uint8Array(r.bytes), seenMs: Number(r.seen_ms) }));
  }

  /** A proof of a false table (§5A.3, kanban #1040): kept once by its id, so two passes publish it once. */
  fileTableProof(roundIdBytes, nodePubkey, proofId, bytes) {
    return this.db.prepare('INSERT OR IGNORE INTO table_slash_proofs (proof_id, round_id, node_pubkey, bytes, seen_ms) VALUES (?, ?, ?, ?, ?)')
      .run(proofId, roundIdBytes, nodePubkey, bytes, this.now()).changes;
  }

  /** Every proof of a false table this node filed for a round, or all of them (newest first) for GET /slashes. */
  tableSlashProofs(roundIdBytes = null, { limit = 500 } = {}) {
    const rows = roundIdBytes
      ? this.db.prepare('SELECT round_id, node_pubkey, proof_id, bytes, seen_ms FROM table_slash_proofs WHERE round_id = ? ORDER BY node_pubkey').all(roundIdBytes)
      : this.db.prepare('SELECT round_id, node_pubkey, proof_id, bytes, seen_ms FROM table_slash_proofs ORDER BY seen_ms DESC LIMIT ?').all(limit);
    return rows.map((r) => ({ roundId: new Uint8Array(r.round_id), nodePubkey: new Uint8Array(r.node_pubkey), proofId: new Uint8Array(r.proof_id), bytes: new Uint8Array(r.bytes), seenMs: Number(r.seen_ms) }));
  }

  /** A proof of a false client (§25B.7, kanban #3983): kept once by its id. */
  fileClientProof(roundIdBytes, nodePubkey, proofId, bytes) {
    return this.db.prepare('INSERT OR IGNORE INTO client_slash_proofs (proof_id, round_id, node_pubkey, bytes, seen_ms) VALUES (?, ?, ?, ?, ?)')
      .run(proofId, roundIdBytes, nodePubkey, bytes, this.now()).changes;
  }

  /** Every proof of a false client this node filed (newest first), for GET /slashes and the slash starter. */
  clientSlashProofs({ limit = 500 } = {}) {
    return this.db.prepare('SELECT round_id, node_pubkey, proof_id, bytes, seen_ms FROM client_slash_proofs ORDER BY seen_ms DESC LIMIT ?').all(limit)
      .map((r) => ({ roundId: new Uint8Array(r.round_id), nodePubkey: new Uint8Array(r.node_pubkey), proofId: new Uint8Array(r.proof_id), bytes: new Uint8Array(r.bytes), seenMs: Number(r.seen_ms) }));
  }

  /** A kept row out of that range (kanban #7399) is passed over by every read, left in the store and said once. */
  sayUnreadPocketRows() {
    if (this.pocketRowsSaid) return;
    this.pocketRowsSaid = true;
    const n = ['pocket_tickets', 'pocket_tickets_heard'].reduce((sum, table) => sum + Number(this.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE NOT (${POCKET_ROW_READS})`).get().n), 0);
    if (n) console.warn(`[pocket] ${n} kept ticket row(s) hold an expiry or amount past 2^53 - 1: left in the store, not counted or told`);
  }

  /**
   * POCKET TICKETS (kanban #4895): the unexpired ones this seat knows for `hoster` (every round), { id hex, amountMsat, round hex, player hex } -
   * the ones it signed and (spec ruling #5239 B, one global cap) the ones POCKET_HEARD_SEATS census seats told it they signed; each id once.
   */
  openPocketTickets(hoster, nowMs) {
    this.sayUnreadPocketRows();
    const row = (r) => ({ id: Buffer.from(r.id).toString('hex'), amountMsat: BigInt(r.amount_msat), round: Buffer.from(r.round_id).toString('hex'), player: Buffer.from(r.player).toString('hex') });
    // A ROW FROM BEFORE TICKETS SIGNED THEIR ISSUE TIME (issued_ms 0, a store that ran an earlier 42 candidate; cross-family review finding 4,
    // kanban #5247) can back no claim, so it holds no room either; nor does a heard row kept before gossip was checked against its round
    // (first_seat NULL)
    const out = this.db.prepare(`SELECT id, amount_msat, round_id, player FROM pocket_tickets WHERE hoster = ? AND expiry_ms > ? AND issued_ms > 0 AND ${POCKET_ROW_READS}`).all(hoster, nowMs).map(row);
    const have = new Set(out.map((o) => o.id));
    for (const r of this.db.prepare(`SELECT id, amount_msat, round_id, player, seats FROM pocket_tickets_heard WHERE hoster = ? AND expiry_ms > ? AND first_seat IS NOT NULL AND ${POCKET_ROW_READS}`).all(hoster, nowMs)) {
      let n = 0; try { n = JSON.parse(r.seats).length; } catch { n = 0; }
      const o = row(r);
      if (n >= POCKET_HEARD_SEATS && !have.has(o.id)) { have.add(o.id); out.push(o); }
    }
    return out;
  }

  /**
   * A TICKET ANOTHER CENSUS SEAT SIGNED (spec ruling #5239 B), judged by pocket-door.js: kept once per (hoster, id), the seat added to the ones
   * heard (at most 16 kept). { seats: how many distinct seats this seat heard, fresh: this seat was new for it }.
   */
  hearPocketTicket({ hoster, roundId, player, id, amountMsat, expiryMs, seat, playerSig = null }) {
    const nowMs = this.now();
    // synchronous (node:sqlite): no other ask runs between the read and the write
    return (() => {
      // HEARD ROWS STAY BOUNDED (review of #5227 finding 4, kanban #5247): expired rows go (at most once a minute), and one seat opens at most
      // POCKET_HEARD_PER_SEAT running rows - a census key alone cannot grow the table without end
      if (!(nowMs - (this.pocketHeardPrunedMs || 0) < 60000)) {
        this.pocketHeardPrunedMs = nowMs;
        try { this.db.prepare('DELETE FROM pocket_tickets_heard WHERE expiry_ms <= ? - CASE WHEN player_sig IS NULL THEN 0 ELSE ? END').run(nowMs, Number(ENTRY_CLOSE_GRACE_MS)); } catch { /* next time */ }
      }
      const got = this.db.prepare('SELECT seats FROM pocket_tickets_heard WHERE hoster = ? AND id = ?').get(hoster, id);
      let seats = []; try { seats = got ? JSON.parse(got.seats) : []; } catch { seats = []; }
      if (got && playerSig) this.db.prepare('UPDATE pocket_tickets_heard SET player_sig = ? WHERE hoster = ? AND id = ? AND player_sig IS NULL').run(playerSig, hoster, id);
      if (seats.includes(seat)) return { seats: seats.length, fresh: false };
      if (!got) {
        const n = Number(this.db.prepare('SELECT COUNT(*) AS n FROM pocket_tickets_heard WHERE first_seat = ? AND expiry_ms > ?').get(seat, nowMs).n);
        if (n >= POCKET_HEARD_PER_SEAT) return { seats: 0, fresh: false, full: true };
      }
      if (seats.length < 16) seats.push(seat);
      if (got) this.db.prepare('UPDATE pocket_tickets_heard SET seats = ? WHERE hoster = ? AND id = ?').run(JSON.stringify(seats), hoster, id);
      else this.db.prepare('INSERT INTO pocket_tickets_heard (hoster, id, round_id, player, amount_msat, expiry_ms, seats, heard_ms, first_seat, player_sig) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(hoster, id, roundId, player, String(amountMsat), Number(expiryMs), JSON.stringify(seats), nowMs, seat, playerSig);
      this.keepPocketRound(roundId, Number(expiryMs) + POCKET_ROUND_KEPT_MS, seat);
      return { seats: seats.length, fresh: true };
    })();
  }

  /** A claim of a heard ticket needs its round here (kanban #6149): kept, once held, until that ticket can no longer be claimed. */
  keepPocketRound(roundId, untilMs, seat) {
    if (this.db.prepare('UPDATE pocket_rounds SET until_ms = MAX(until_ms, ?) WHERE round_id = ?').run(untilMs, roundId).changes) return;
    if (Number(this.db.prepare('SELECT COUNT(*) AS n FROM pocket_rounds WHERE seat = ?').get(seat).n) >= POCKET_ROUNDS_PER_SEAT) return;
    this.db.prepare('INSERT INTO pocket_rounds (round_id, until_ms, seat) SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM rounds WHERE round_id = ?)').run(roundId, untilMs, seat, roundId);
  }

  /**
   * THE TICKETS THIS SEAT SIGNED THAT STILL RUN (spec ruling #5239: what it gossips again and the hosters its probe looks at, R2), longest
   * running first: [{ hoster, round, player, claimKey, id, amountMsat, expiryMs, issuedMs }] (bytes), every one (the re-gossip tells each until it
   * expires - review of #5227 finding 7, kanban #5247), or at most `limit`. A row from before issue times (issuedMs 0n) is listed as it is; the
   * re-gossip and the probe pass it over (cross-family review finding 4, kanban #5247).
   */
  ownOpenPocketTickets(nowMs, { limit = -1 } = {}) {
    this.sayUnreadPocketRows();
    return this.db.prepare(`SELECT hoster, round_id, player, claim_key, id, amount_msat, expiry_ms, issued_ms, player_sig FROM pocket_tickets WHERE expiry_ms > ? AND ${POCKET_ROW_READS} ORDER BY expiry_ms DESC LIMIT ?`).all(nowMs, limit)
      .map((r) => ({ hoster: new Uint8Array(r.hoster), round: new Uint8Array(r.round_id), player: new Uint8Array(r.player), claimKey: new Uint8Array(r.claim_key), id: new Uint8Array(r.id),
        amountMsat: BigInt(r.amount_msat), expiryMs: BigInt(r.expiry_ms), issuedMs: BigInt(r.issued_ms || 0), ...(r.player_sig && { playerSig: new Uint8Array(r.player_sig) }) }));
  }

  /**
   * THE HOSTERS OF THE TICKETS THIS SEAT SIGNED THAT STILL RUN (spec ruling #5239 R2; review of #5227 finding 7, kanban #5247): one row per hoster,
   * with the round of its longest running ticket - [{ hoster hex, round hex, expiryMs }], longest running first. No row cap: a hoster with short
   * tickets is never pushed out by 500 longer ones of other hosters.
   */
  ownOpenPocketHosters(nowMs) {
    this.sayUnreadPocketRows();
    return this.db.prepare(`SELECT hoster, round_id, MAX(expiry_ms) AS expiry_ms FROM pocket_tickets WHERE expiry_ms > ? AND issued_ms > 0 AND ${POCKET_ROW_READS} GROUP BY hoster ORDER BY expiry_ms DESC`).all(nowMs)
      .map((r) => ({ hoster: Buffer.from(r.hoster).toString('hex'), round: Buffer.from(r.round_id).toString('hex'), expiryMs: Number(r.expiry_ms) }));
  }

  /**
   * DOES A TICKET THIS SEAT KNOWS NAME THAT PLAYER IN THAT ROUND (kanban #6149)? One it signed, or one it heard with the player's own signature over it: on
   * a census seat's word alone two dishonest ones could keep a player who never had a pocket out of a round.
   */
  pocketTicketNames(roundIdBytes, player) {
    const rid = Buffer.from(roundIdBytes), key = Buffer.from(player);
    return !!(this.db.prepare('SELECT 1 FROM pocket_tickets WHERE round_id = ? AND player = ? LIMIT 1').get(rid, key)
      || this.db.prepare('SELECT 1 FROM pocket_tickets_heard WHERE round_id = ? AND player = ? AND player_sig IS NOT NULL LIMIT 1').get(rid, key));
  }

  /** The tickets this seat signed for one (round, player round key) (spec ruling #5227 point 2: one per entry), each with its ticket as JSON. */
  pocketTicketsOfRoundPlayer(roundId, player) {
    return this.db.prepare(`SELECT hoster, round_id, player, claim_key, id, amount_msat, expiry_ms, issued_ms FROM pocket_tickets WHERE round_id = ? AND player = ? AND issued_ms > 0 AND ${POCKET_ROW_READS}`).all(roundId, player)
      .map((r) => ({ id: Buffer.from(r.id).toString('hex'), ticket: { hoster: Buffer.from(r.hoster).toString('hex'), round: Buffer.from(r.round_id).toString('hex'),
        player: Buffer.from(r.player).toString('hex'), claimKey: Buffer.from(r.claim_key).toString('hex'), amountMsat: String(r.amount_msat), expiryMs: String(r.expiry_ms),
        issuedMs: String(r.issued_ms || 0) } }));
  }

  /**
   * THE ENTRIES A ROUND CAN STILL TAKE (spec ruling #5227 point 3): a head-to-head table its players minus the entries seated; any other round
   * what one lock set holds (LOCK_SET_MAX_ENTRIES) minus the entries it holds. Never below 0.
   */
  pocketRoomOf(roundIdBytes) {
    const row = this.get(roundIdBytes);
    if (!row) return 0;
    let c = null, g = null;
    try { c = decodeRoundContract(new Uint8Array(row.contract)); g = pluginForRound(c, this.plugins); } catch { g = null; }
    if (g && g.ok && g.headToHead && g.plugin && g.plugin.manifest && Number(g.plugin.manifest.players) > 0) {
      let seated = 0; try { seated = this.seatedEntriesOf(roundIdBytes, BigInt(c.stakeMsat || 0n)).length; } catch { seated = 0; }
      return Math.max(0, Number(g.plugin.manifest.players) - seated);
    }
    let held = 0; try { held = this.entriesOf(roundIdBytes).length; } catch { held = 0; }
    return Math.max(0, LOCK_SET_MAX_ENTRIES - held);
  }

  /**
   * THE ROUND'S WHOLE ENTRY CAPACITY (spec comment 15744 on #5227, kanban #5247): what bounds a hoster's open tickets of one round - a head-to-head
   * table its players, any other round what one lock set holds (LOCK_SET_MAX_ENTRIES). Fixed by the round contract, the same at every seat.
   */
  pocketCapacityOf(roundIdBytes) {
    const row = this.get(roundIdBytes);
    if (!row) return 0;
    let c = null, g = null;
    try { c = decodeRoundContract(new Uint8Array(row.contract)); g = pluginForRound(c, this.plugins); } catch { g = null; }
    if (g && g.ok && g.headToHead && g.plugin && g.plugin.manifest && Number(g.plugin.manifest.players) > 0) return Number(g.plugin.manifest.players);
    return LOCK_SET_MAX_ENTRIES;
  }

  /** THE TICKETS THIS SEAT SIGNED THAT NAME `claimKey` (kanban #4895, #4894): every one, expired too - a claim on a slash reaches 30 days back. */
  pocketTicketsByClaim(claimKey, { limit = 500 } = {}) {
    return this.db.prepare(`SELECT hoster, round_id, player, claim_key, id, amount_msat, expiry_ms, signed_ms, issued_ms FROM pocket_tickets WHERE claim_key = ? AND issued_ms > 0 AND ${POCKET_ROW_READS} ORDER BY signed_ms DESC LIMIT ?`).all(claimKey, limit)
      .map((r) => ({ hoster: new Uint8Array(r.hoster), round: new Uint8Array(r.round_id), player: new Uint8Array(r.player), claimKey: new Uint8Array(r.claim_key), id: new Uint8Array(r.id),
        amountMsat: BigInt(r.amount_msat), expiryMs: BigInt(r.expiry_ms), issuedMs: BigInt(r.issued_ms || 0), signedMs: Number(r.signed_ms) }));
  }

  /** Decide and keep in one step - synchronous, so no other ask runs between the sum and the row: `decide(open)` answers { ok, ... }; kept only when ok. */
  takePocketTicket({ hoster, roundId, player, claimKey, id, amountMsat, expiryMs, issuedMs = 0n, playerSig = null }, decide) {
    const nowMs = this.now();
    const d = decide(this.openPocketTickets(hoster, nowMs), { samePlayer: this.pocketTicketsOfRoundPlayer(roundId, player), capacityEntries: this.pocketCapacityOf(roundId) });
    // the same ticket asked again (a retry, a reload, another tab) is the row already there: kept once, its first signing time kept
    // `fresh` (spec ruling #5239 B): a row new here is gossiped to the census seats once
    if (d.ok) d.fresh = Number(this.db.prepare('INSERT OR IGNORE INTO pocket_tickets (hoster, round_id, player, claim_key, id, amount_msat, expiry_ms, signed_ms, issued_ms, player_sig) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(hoster, roundId, player, claimKey, id, String(amountMsat), Number(expiryMs), nowMs, Number(issuedMs), playerSig).changes) > 0;
    return d;
  }

  /** SERVED_FOREIGN_FILE (kanban #4894): a proof kept once by its id; `slashable` whether version 40 was in force (else recorded only). */
  fileServedFileProof(nodePubkey, proofId, bytes, signedMs, slashable) {
    return this.db.prepare('INSERT OR IGNORE INTO served_file_proofs (proof_id, node_pubkey, bytes, signed_ms, slashable, seen_ms) VALUES (?, ?, ?, ?, ?, ?)')
      .run(proofId, nodePubkey, bytes, signedMs, slashable ? 1 : 0, this.now()).changes;
  }

  /**
   * ONE PROOF PER SIGNED TUPLE (kanban #4894): the first kept stands (a report carries no payout, so two reports of a tuple differ only in
   * the release files that travel with them). -> { fresh, proofId }. The tuple row's `paid` column stays in the schema and is always 0
   * (kanban #5080: the abandoned reward design; nothing reads it).
   * BUT ONLY BYTES THAT CAN START THE SLASH STAND FOR IT (kanban #7082): when a later proof of the tuple is judged slashable (the bond it names is
   * the one the accused holds) and the kept one names another bond, the later one gets its own row and the tuple points at it: `raised`.
   */
  // WHOSE PROOFS ARE KEPT, AND HOW MUCH (kanban #6683): `most` = { node, all, since } - the rows this seat holds about one node signed after
  // `since` take at most `node` bytes, and the relay's slash share at most `all`; past either nothing is stored and `full` says which. The relay
  // copy names its accused, so it counts in the slash share and never in the transcripts'. A tuple held already brings back its own kept
  // bytes, never the newcomer's
  keepServedFileProof({ tupleSig, nodePubkey, proofId, bytes, signedMs, slashable, most = null }) {
    // ONE COMMIT (kanban #4932, #5082): the relay copy, the tuple and the proof row are written together - the tuple never names a proof
    // row (or a proof whose bytes the slash starter cannot read) that is not there
    return transact(this.db, () => {
      const accused = Buffer.from(nodePubkey);
      const had = this.db.prepare('SELECT proof_id FROM served_file_tuples WHERE tuple_sig = ?').get(tupleSig);
      if (had) {
        const held = this.servedFileProofById(had.proof_id);
        const kept = slashable && held ? servedProofParts(held.bytes) : null, now = kept ? servedProofParts(bytes) : null;
        // (a raised copy stands beside the kept one, so it is taken past the share too: one more row for a tuple that was within it)
        if (kept && now && kept.bond !== now.bond) {
          this.relayPut(proofId, bytes, { accused });
          this.fileServedFileProof(nodePubkey, proofId, bytes, signedMs, true);
          this.db.prepare('UPDATE served_file_proofs SET slashable = 1 WHERE proof_id = ?').run(proofId);
          this.db.prepare('UPDATE served_file_tuples SET proof_id = ? WHERE tuple_sig = ?').run(proofId, tupleSig);
          return { fresh: false, raised: true, proofId };
        }
        if (held) this.relayPut(Buffer.from(held.proofId), Buffer.from(held.bytes), { accused });
        // SLASHABLE IS JUDGED NOW (kanban #5082): a tuple first kept while it was only recorded (version 40 not yet in force) stands for the
        // slash once a later judgement finds it slashable - as on a seat that first saw it then; never lowered here (the starter re-judges)
        if (slashable) this.db.prepare('UPDATE served_file_proofs SET slashable = 1 WHERE proof_id = ? AND slashable = 0').run(had.proof_id);
        return { fresh: false, proofId: new Uint8Array(had.proof_id) };
      }
      if (most) {
        const cost = bytes.length + RELAY_ROW_COST;
        const ofNode = Number(this.db.prepare(`SELECT COALESCE(SUM(LENGTH(bytes) + ${RELAY_ROW_COST}), 0) AS n FROM served_file_proofs WHERE node_pubkey = ? AND signed_ms > ?`).get(accused, most.since).n);
        if (ofNode + cost > most.node) return { fresh: false, full: 'this seat keeps no more served-file proofs against that node: its share is full' };
        if (!this.relayHas(proofId) && this.relayedSlashBytes() + cost > most.all) return { fresh: false, full: 'this relay keeps no more slash proofs: their share of its store is full' };
      }
      this.relayPut(proofId, bytes, { accused });
      this.db.prepare('INSERT INTO served_file_tuples (tuple_sig, proof_id, paid) VALUES (?, ?, 0)').run(tupleSig, proofId);
      this.fileServedFileProof(nodePubkey, proofId, bytes, signedMs, slashable);
      return { fresh: true, proofId };
    });
  }

  /** Whether this seat knows that node key without a census: on a committee of a round it recorded, or named by a proof it keeps (kanban #6683). null: not known yet (committee-keys.js). */
  knowsNodeKey(pubkey) {
    const sat = onCommitteeHere(this.db, pubkey);
    return sat || (this.db.prepare('SELECT 1 FROM served_file_proofs WHERE node_pubkey = ? LIMIT 1').get(Buffer.from(pubkey)) ? true : sat);
  }

  /** Every SERVED_FOREIGN_FILE proof this node holds (newest first); `slashableOnly` the ones the slash starter files. */
  servedFileProofs({ limit = 500, slashableOnly = false } = {}) {
    return this.db.prepare(`SELECT node_pubkey, proof_id, bytes, signed_ms, slashable, seen_ms FROM served_file_proofs ${slashableOnly ? 'WHERE slashable = 1 ' : ''}ORDER BY seen_ms DESC LIMIT ?`).all(limit)
      .map((r) => ({ nodePubkey: new Uint8Array(r.node_pubkey), proofId: new Uint8Array(r.proof_id), bytes: new Uint8Array(r.bytes), signedMs: Number(r.signed_ms), slashable: r.slashable === 1, seenMs: Number(r.seen_ms) }));
  }

  /** One SERVED_FOREIGN_FILE proof by its id (kanban #5081: read by its key, never found among the newest N), or null. */
  servedFileProofById(proofId) {
    const r = this.db.prepare('SELECT node_pubkey, proof_id, bytes, signed_ms, slashable, seen_ms FROM served_file_proofs WHERE proof_id = ?').get(Buffer.from(proofId));
    return r ? { nodePubkey: new Uint8Array(r.node_pubkey), proofId: new Uint8Array(r.proof_id), bytes: new Uint8Array(r.bytes), signedMs: Number(r.signed_ms), slashable: r.slashable === 1, seenMs: Number(r.seen_ms) } : null;
  }

  /**
   * THE PROOF A START ON THE CHAIN NAMES, WHICHEVER COPY THIS SEAT KEPT (kanban #6282): the row under that id; else, when the bytes the relay holds
   * under it carry a tuple this seat judged and the bond its own kept copy names, that proof stands here too and gets its row, with the kept one's
   * word on `slashable`. The release files in it are signed by nobody and decide nothing. Asked only for the id of a start, so the rows stay few. Or null.
   */
  servedFileProofStarted(proofId) {
    const held = this.servedFileProofById(proofId);
    if (held && held.slashable) return held;
    const bytes = held ? held.bytes : this.relayGet(Buffer.from(proofId)), asked = bytes ? servedProofParts(bytes) : null;
    const t = asked ? this.db.prepare('SELECT proof_id FROM served_file_tuples WHERE tuple_sig = ?').get(asked.signature) : null;
    const kept = t ? this.servedFileProofById(t.proof_id) : null, own = kept ? servedProofParts(kept.bytes) : null;
    if (!own || own.tuple !== asked.tuple || own.bond !== asked.bond) return held;
    this.fileServedFileProof(kept.nodePubkey, Buffer.from(proofId), bytes, kept.signedMs, kept.slashable);
    if (kept.slashable) this.db.prepare('UPDATE served_file_proofs SET slashable = 1 WHERE proof_id = ?').run(Buffer.from(proofId));
    return this.servedFileProofById(proofId);
  }

  /** When this node last signed a page file (ms), or null. */
  servedFileLast() {
    const r = this.db.prepare('SELECT at_ms FROM served_file_last WHERE k = 1').get();
    return r ? Number(r.at_ms) : null;
  }

  /** It signed one now: kept at most once a minute. */
  markServedFile(atMs) {
    if (this._servedFileMark && atMs - this._servedFileMark < 60000) return;
    this._servedFileMark = atMs;
    this.db.prepare('INSERT INTO served_file_last (k, at_ms) VALUES (1, ?) ON CONFLICT(k) DO UPDATE SET at_ms = excluded.at_ms WHERE excluded.at_ms > at_ms').run(atMs);
  }

  /** A proof of a named claim's offence (§5A.3 rows (a), (b), kanban #1044 B1): kept once by its id. */
  fileNamedClaimProof(roundIdBytes, nodePubkey, row, proofId, bytes) {
    return this.db.prepare('INSERT OR IGNORE INTO named_claim_proofs (proof_id, round_id, node_pubkey, row, bytes, seen_ms) VALUES (?, ?, ?, ?, ?, ?)')
      .run(proofId, roundIdBytes, nodePubkey, row, bytes, this.now()).changes;
  }

  /** Every proof of a named claim this node filed for a round, or all of them (newest first). */
  namedClaimProofs(roundIdBytes = null, { limit = 500 } = {}) {
    const rows = roundIdBytes
      ? this.db.prepare('SELECT round_id, node_pubkey, row, proof_id, bytes, seen_ms FROM named_claim_proofs WHERE round_id = ? ORDER BY node_pubkey').all(roundIdBytes)
      : this.db.prepare('SELECT round_id, node_pubkey, row, proof_id, bytes, seen_ms FROM named_claim_proofs ORDER BY seen_ms DESC LIMIT ?').all(limit);
    return rows.map((r) => ({ roundId: new Uint8Array(r.round_id), nodePubkey: new Uint8Array(r.node_pubkey), row: Number(r.row), proofId: new Uint8Array(r.proof_id),
      bytes: new Uint8Array(r.bytes), seenMs: Number(r.seen_ms) }));
  }

  /** The finished-session count kept for this round in a federation (kanban #1044 B1): at POST /round or at its first verified lock (#1138 1), the lower stays. */
  keepFundingSessionFloor(roundIdBytes, federationHex, floor) {
    return this.db.prepare('INSERT INTO funding_session_floors (round_id, federation_id, floor) VALUES (?, ?, ?) '
      + 'ON CONFLICT (round_id, federation_id) DO UPDATE SET floor = MIN(floor, excluded.floor) WHERE excluded.floor < floor')
      .run(Buffer.from(roundIdBytes), String(federationHex).toLowerCase(), Number(floor)).changes;
  }

  fundingSessionFloor(roundIdBytes, federationHex) {
    const r = this.db.prepare('SELECT floor FROM funding_session_floors WHERE round_id = ? AND federation_id = ?').get(Buffer.from(roundIdBytes), String(federationHex).toLowerCase());
    return r ? Number(r.floor) : null;
  }

  markSettlementSuspect(roundIdBytes) {
    this.db.prepare('INSERT OR IGNORE INTO settlement_suspects (round_id, seen_ms) VALUES (?, ?)').run(Buffer.from(roundIdBytes), this.now());
  }

  /** The rounds marked since `sinceMs`. */
  settlementSuspects(sinceMs) {
    return this.db.prepare('SELECT round_id FROM settlement_suspects WHERE seen_ms >= ?').all(sinceMs).map((r) => new Uint8Array(r.round_id));
  }

  /** How many handouts this signer node keeps for one round (kanban #1605: the door bounds the ones no entry names). */
  handoutCount(roundIdBytes) {
    return this.db.prepare('SELECT COUNT(*) AS n FROM handouts WHERE round_id = ?').get(Buffer.from(roundIdBytes)).n;
  }

  /**
   * THE HANDOUTS OF ONE ROUND THAT NO ENTRY NAMES (kanban #2136, the #1489 a44 refute of #1605): `loose` counts the ones that may make room
   * for a new one, `oldest` is the oldest of those past `graceMs`, `oldestYoung` the oldest of all of them (null when none). Never loose, never
   * pushed out: one any entry here names (cancelled ones too: their settlement may still read it), one a kept refused-round lock stands on (its
   * player's return reads it), and one whose stake lock the federation was shown holding (kanban #2415, #2481: pinHandout - a real lock,
   * at the handout's A0 under the round's claim key, so a stranger's free junk can never be one).
   * A LOOSE HANDOUT YOUNGER THAN `graceMs` IS THE PLAYER'S OWN, ON ITS WAY TO ITS ENTRY (kanban #2415, #2481: the page posts the handout,
   * locks its stake - 2-20 s, measured - and only then posts the entry; #2136's oldest-first had a stranger's 256 junk posts in that gap push
   * it out, and the entry was refused with the stake already locked): `oldest` skips it.
   * NAMED BY INDEX (kanban #5500): an entry names its handout in its stored contract's vss_shares_ref (bytes 192..223, store.js
   * entries_by_round_shares), so each POST /handout - a relayed copy included - no longer decodes every entry of the round.
   */
  looseHandouts(roundIdBytes, { graceMs = 0 } = {}) {
    const rid = Buffer.from(roundIdBytes);
    const before = this.now() - Number(graceMs);
    let loose = 0, oldest = null, oldestYoung = null;
    for (const r of this.db.prepare(`SELECT h.handout_id, h.accepted_ms FROM handouts h WHERE h.round_id = ?
        AND NOT EXISTS (SELECT 1 FROM entries e WHERE e.round_id = h.round_id AND substr(e.contract, 192, 32) = h.handout_id)
        AND NOT EXISTS (SELECT 1 FROM refused_locks p WHERE p.handout_id = h.handout_id AND p.round_id = h.round_id)
        AND NOT EXISTS (SELECT 1 FROM handout_locks p WHERE p.handout_id = h.handout_id AND p.round_id = h.round_id)
        ORDER BY h.accepted_ms, h.rowid`).all(rid)) {
      loose++;
      if (oldestYoung === null) oldestYoung = new Uint8Array(r.handout_id);
      if (oldest === null && Number(r.accepted_ms) <= before) oldest = new Uint8Array(r.handout_id);
    }
    return { loose, oldest, oldestYoung };
  }

  /**
   * A HANDOUT WHOSE STAKE LOCK THE FEDERATION WAS SHOWN HOLDING (kanban #2415, #2481): the door checked the lock a client showed with it
   * (server.js stakeLockMadeFor - image A0, the player's refund key, the round's claim key, the contract at that outpoint). Such a handout
   * is never pushed out by another: its player's entry, or its refused-round return, reads it.
   * ONE LOCK PINS ONE HANDOUT (kanban #2644): `outpoint` ("txid:index") pins the first handout shown with it in this round and no other -
   * nothing ties a lock to one handout, and one lock shown with endless forged handouts (the same A0, fresh coefficients) pinned them all,
   * outside every cap. Answers whether this handout is pinned.
   */
  pinHandout(handoutIdBytes, roundIdBytes, outpoint) {
    const id = Buffer.from(handoutIdBytes), rid = Buffer.from(roundIdBytes);
    if (typeof outpoint !== 'string' || !outpoint) return false;
    return transact(this.db, () => {   // the outpoint and the pin in one commit (kanban #4932)
      this.db.prepare('INSERT OR IGNORE INTO handout_lock_outpoints (round_id, outpoint, handout_id) VALUES (?, ?, ?)').run(rid, outpoint, id);
      const first = this.db.prepare('SELECT handout_id FROM handout_lock_outpoints WHERE round_id = ? AND outpoint = ?').get(rid, outpoint);
      if (!first || !Buffer.from(first.handout_id).equals(id)) return false;
      this.db.prepare('INSERT OR IGNORE INTO handout_locks (handout_id, round_id, pinned_ms) VALUES (?, ?, ?)').run(id, rid, this.now());
      return true;
    });
  }

  /**
   * THE HANDOUT A STAKE LOCK PINNED (kanban #5385): the id (hex) of the handout `outpoint` ("txid:index") pinned in this round (pinHandout: the
   * door read that lock in the federation, at the handout's A0, the player's refund key, the round's claim key), or null.
   */
  handoutPinnedBy(roundIdBytes, outpoint) {
    if (typeof outpoint !== 'string' || !outpoint) return null;
    const r = this.db.prepare('SELECT o.handout_id FROM handout_lock_outpoints o JOIN handout_locks l ON l.handout_id = o.handout_id AND l.round_id = o.round_id WHERE o.round_id = ? AND o.outpoint = ?')
      .get(Buffer.from(roundIdBytes), outpoint);
    return r ? Buffer.from(r.handout_id).toString('hex') : null;
  }

  /**
   * A NEW HANDOUT TAKES THE ROW OF THE ROUND'S OLDEST LOOSE ONE (kanban #2136): the row is rewritten in place, so the round's store stays
   * bounded and nothing is dropped beside it. Answers whether the row was taken (false when that old one is gone or now named).
   */
  replaceHandout(oldId, { id, roundId, bytes }) {
    const took = this.db.prepare('UPDATE OR IGNORE handouts SET handout_id = ?, bytes = ?, accepted_ms = ? WHERE handout_id = ? AND round_id = ?')
      .run(Buffer.from(id), Buffer.from(bytes), this.now(), Buffer.from(oldId), Buffer.from(roundId)).changes === 1;
    // kanban #3846: the row keeps its rowid, so its indexed keys are replaced in place
    if (took) this.#keysIndexReplace(roundId, oldId, id, bytes);
    return took;
  }

  /** Every handout this signer node accepted for one round: its id and bytes. */
  handoutsOf(roundIdBytes) {
    return this.db.prepare('SELECT handout_id, bytes FROM handouts WHERE round_id = ?').all(Buffer.from(roundIdBytes))
      .map((r) => ({ id: new Uint8Array(r.handout_id), bytes: new Uint8Array(r.bytes) }));
  }

  /** §23.2 REFUSED: a lock for a round this signer node refuses, never entered, kept under an id of its own (`lockId`) and
   *  named as one of its handout's locks (`handoutId`; kanban #1489, #1669, #1735, #1881). The handout's A0, the player's refund key
   *  and the round's claim key are public, so anyone can lock 1 sat with them: no lock takes another's row, and a row never moves.
   *  `lockId` is H(handout id || "lock:" || outpoint) (server.js POST /refused-lock): it depends on the lock alone, never on which
   *  other locks this seat holds, so every seat that keeps a lock keeps it under the same id and their forfeits combine. */
  putRefusedLock({ lockId, handoutId, roundId, outpoint, fields, contractId }) {
    this.db.prepare('INSERT OR IGNORE INTO refused_locks (handout_id, round_id, outpoint, fields, contract_id, kept_ms, of_handout) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(Buffer.from(lockId || handoutId), Buffer.from(roundId), `${Buffer.from(outpoint.txid).toString('hex')}:${outpoint.outIdx}`,
        JSON.stringify(fields), contractId, this.now(), Buffer.from(handoutId));
  }

  /** Every lock kept for one handout (a row from before the of_handout column is its handout's own), each with the id it is kept under. */
  refusedLocksOfHandout(handoutIdBytes) {
    const h = Buffer.from(handoutIdBytes);
    return this.db.prepare('SELECT handout_id, round_id, outpoint, fields, contract_id, kept_ms FROM refused_locks WHERE of_handout = ? OR (handout_id = ? AND of_handout IS NULL)')
      .all(h, h).map((r) => ({ lockId: new Uint8Array(r.handout_id), roundId: new Uint8Array(r.round_id), outpoint: r.outpoint, fields: JSON.parse(r.fields),
        contractId: r.contract_id, keptMs: Number(r.kept_ms) }));
  }

  /** The refused lock kept under `idBytes`: its own id (H(handout || "lock:" || outpoint)), or a row from before kept under its
   *  handout's id. THE BARE HANDOUT ID IS ONLY AN ALIAS (kanban #1881): it names that handout's largest lock here (ties to the lower
   *  outpoint), for a page that still asks by it - two seats holding different locks may resolve it differently, so the page reads
   *  each lock's own id from GET /stake-lock and asks the forfeit by that. */
  refusedLock(idBytes, roundIdBytes = null) {
    const shape = (r) => ({ roundId: new Uint8Array(r.round_id), outpoint: r.outpoint, fields: JSON.parse(r.fields), contractId: r.contract_id, keptMs: Number(r.kept_ms) });
    const r = this.db.prepare('SELECT round_id, outpoint, fields, contract_id, kept_ms FROM refused_locks WHERE handout_id = ?').get(Buffer.from(idBytes));
    if (r) return shape(r);
    // A ROW FROM BEFORE #1881, BY THE LOCK'S OWN ID (kanban #2029, #2056): a seat that kept the player's lock before its upgrade
    // keeps it under the bare handout id, a seat handed it after keeps it under H(handout || "lock:" || outpoint). Found here
    // by that own id too, so one id gives the forfeit at every seat that keeps the lock - an upgrade never splits a committee.
    // Bounded: only the round's bare rows (one per handout at most, the bare handout id is the row's key), and never written again.
    if (roundIdBytes) {
      const want = Buffer.from(idBytes);
      const old = this.db.prepare('SELECT handout_id, of_handout, round_id, outpoint, fields, contract_id, kept_ms FROM refused_locks WHERE round_id = ? AND (of_handout IS NULL OR of_handout = handout_id)')
        .all(Buffer.from(roundIdBytes)).find((o) => Buffer.from(refusedLockOwnId(new Uint8Array(o.handout_id), o.outpoint)).equals(want));
      if (old) return shape(old);
    }
    const ranked = rankRefusedLocks(this.db.prepare('SELECT round_id, outpoint, fields, contract_id, kept_ms FROM refused_locks WHERE of_handout = ?').all(Buffer.from(idBytes)));
    return ranked.length ? shape(ranked[0]) : null;
  }

  /** The refused-round lock kept at an outpoint ("txid:idx"), any round (kanban #1639): such a lock stakes no entry. */
  refusedLockAt(outpointStr) {
    const r = this.db.prepare('SELECT handout_id, round_id FROM refused_locks WHERE outpoint = ?').get(String(outpointStr));
    return r ? { handoutId: new Uint8Array(r.handout_id), roundId: new Uint8Array(r.round_id) } : null;
  }

  /** The refused-round locks of one round that refund to `refundHex`, shaped as stakeLocksFor's (entryId = the lock's own id).
   *  BOUNDED AND IN A FIXED ORDER (kanban #1881): each handout's locks ranked largest first (ties to the lower outpoint), at most
   *  `perHandout` of each, listed rank by rank over the handouts - a flood of a stranger's smaller locks never pushes the player's
   *  own lock past what a page reads of one seat's answer (page-lock.js LOCKS_PER_SEAT). Every lock is listed under its own id
   *  (kanban #2029, #2056; a row from before #1881 too), and a handout's ONLY lock also under the handout's id, its alias, as a seat
   *  before #1881 lists it - so a committee of old and new seats still agrees on it, and a page that tries every id the seats name
   *  learns the own id from any seat that lists the lock, and finds it by that at every seat that keeps it. */
  refusedLocksFor(roundIdBytes, refundHex, { perHandout = Infinity } = {}) {
    const rows = this.db.prepare('SELECT handout_id, of_handout, outpoint, fields, contract_id FROM refused_locks WHERE round_id = ?')
      .all(Buffer.from(roundIdBytes))
      .filter((r) => { try { return String(JSON.parse(r.fields).refundPk).toLowerCase() === String(refundHex).toLowerCase(); } catch { return false; } });
    const byHandout = new Map();
    for (const r of rows) {
      const h = Buffer.from(r.of_handout || r.handout_id).toString('hex');
      if (!byHandout.has(h)) byHandout.set(h, []);
      byHandout.get(h).push(r);
    }
    const lists = [...byHandout.keys()].sort().map((h) => {
      const all = byHandout.get(h);
      // EACH LOCK UNDER ITS OWN ID, AND A LONE ONE UNDER THE ALIAS TOO (kanban #2029, #2056): listing a lone lock under the alias
      // only hid its own id - a stranger's 4 larger locks at another seat cut the player's lock from that seat's listing, the page
      // learned only the alias, and there the alias named a stranger's lock: no id combined. Now every seat that lists the lock
      // names its own id (a row from before #1881 too), and an old seat's alias still matches.
      return rankRefusedLocks(all).slice(0, perHandout).map((r) => {
        const own = toHex(ownIdOfRow(r));
        return { r, ids: all.length === 1 && own !== h ? [h, own] : [own] };
      });
    });
    const out = [];
    const most = Math.max(0, ...lists.map((l) => l.length));
    for (let i = 0; i < most; i++) for (const l of lists) if (i < l.length) {
      const { r, ids } = l[i];
      for (const id of ids) out.push({ entryId: id, outpoint: r.outpoint, fields: JSON.parse(r.fields), contractId: r.contract_id, refused: true });
    }
    return out;
  }

  /**
   * A stake lock this signer node verified: the handed contract (JSON), its id, its outpoint. `atMs` (kanban #1805): the time this seat's door
   * (POST /lock) took the request and checked the round's lock close, before the federation was asked; verified_ms keeps it, so a lock handed
   * in time is in time however long the federation took to answer. A lock that came another way (a repair from peers, a replayed order) has none: now.
   */
  putStakeLock({ entryId, roundId, outpoint, fields, contractId, atMs }) {
    // a lock handed again keeps its first time (kanban #1805): a page re-handing a held lock after the close does not move it past the close
    const at = lockDoorMs(atMs, this.now());
    this.db.prepare('INSERT OR REPLACE INTO stake_locks (entry_id, round_id, outpoint, fields, contract_id, verified_ms) VALUES (?, ?, ?, ?, ?, '
      + 'MIN(?, COALESCE((SELECT verified_ms FROM stake_locks WHERE entry_id = ?), ?)))')
      .run(Buffer.from(entryId), Buffer.from(roundId), `${Buffer.from(outpoint.txid).toString('hex')}:${outpoint.outIdx}`,
        JSON.stringify(fields), contractId, at, Buffer.from(entryId), at);
  }

  /**
   * THE ROUND A LOCK OR AN ENTRY BELONGS TO (feedback #018, kanban #2511): the round id its stake lock, its fee lock and its entry were written
   * under, as 64 hex each (null where this node holds none). The forfeit door returns a lock only through that round.
   */
  roundsOfEntry(entryIdBytes) {
    const e = Buffer.from(entryIdBytes);
    const one = (sql) => { const r = this.db.prepare(sql).get(e); return r && r.round_id ? Buffer.from(r.round_id).toString('hex') : null; };
    return { stake: one('SELECT round_id FROM stake_locks WHERE entry_id = ?'), fee: one('SELECT round_id FROM fee_locks WHERE entry_id = ?'),
      entry: one('SELECT round_id FROM entries WHERE entry_id = ?') };
  }
  /** kanban #4350: does a stake or fee lock of ANOTHER entry (any round) hold this contract id here? Its forfeit would cancel this one too. */
  // A FEE LOCK ALONE STAKES NOTHING (kanban #7819, as #6661 for the player key): an entry's fee lock counts here only beside its stake lock. A lock kept as refused
  // is not asked: only its return, once begun, shuts the others with its id out (returnBegun).
  contractIdHeldByAnother(contractId, entryIdBytes, exceptEntryId = null) {
    const id = String(contractId), e = Buffer.from(entryIdBytes), x = exceptEntryId ? Buffer.from(exceptEntryId) : e;
    return !!(this.db.prepare('SELECT 1 FROM stake_locks WHERE contract_id = ? AND entry_id != ? AND entry_id != ? LIMIT 1').get(id, e, x)
      || this.db.prepare('SELECT 1 FROM fee_locks f JOIN stake_locks s ON s.entry_id = f.entry_id WHERE f.contract_id = ? AND f.entry_id != ? AND f.entry_id != ? LIMIT 1').get(id, e, x));
  }
  /** kanban #7903: the entries contractIdHeldByAnother answers for, under the same conditions */
  contractIdHolders(contractId, entryIdBytes, exceptEntryId = null) {
    const id = String(contractId), e = Buffer.from(entryIdBytes), x = exceptEntryId ? Buffer.from(exceptEntryId) : e;
    return this.db.prepare('SELECT entry_id FROM stake_locks WHERE contract_id = ? AND entry_id != ? AND entry_id != ? '
      + 'UNION SELECT f.entry_id FROM fee_locks f JOIN stake_locks s ON s.entry_id = f.entry_id WHERE f.contract_id = ? AND f.entry_id != ? AND f.entry_id != ?')
      .all(id, e, x, id, e, x).map((r) => r.entry_id);
  }
  /** kanban #4772 (gap in #4350): does a lock at another outpoint than `outpointStr` that stakes an entry here hold this contract id? The return of one is a
   *  valid Cancel of the other. A fee lock stakes its entry only beside a stake lock (kanban #7819): else anybody's copy held back a counted fee's own return. */
  contractIdStakedElsewhere(contractId, outpointStr) {
    const id = String(contractId), op = String(outpointStr);
    return !!(this.db.prepare('SELECT 1 FROM stake_locks WHERE contract_id = ? AND outpoint != ? LIMIT 1').get(id, op)
      || this.db.prepare('SELECT 1 FROM fee_locks f JOIN stake_locks s ON s.entry_id = f.entry_id WHERE f.contract_id = ? AND f.outpoint != ? LIMIT 1').get(id, op));
  }
  /** Is the lock at that outpoint the fee lock of an entry with a stake lock here (kanban #7819)? */
  feeOfStakedAt({ txid, outIdx }) {
    return !!this.db.prepare('SELECT 1 FROM fee_locks f JOIN stake_locks s ON s.entry_id = f.entry_id WHERE f.outpoint = ? LIMIT 1').get(`${Buffer.from(txid).toString('hex')}:${outIdx}`);
  }
  /** Has this seat begun the return of the lock at `outpointStr`, or of any lock with its contract id (kanban #7819)? Its player may hold a Cancel of all of them. */
  returnBegun(contractId, outpointStr) {
    if ((this.lockFate(outpointStr) || {}).state === 'RETURNING') return true;
    return ['refused_locks', 'fee_locks', 'stake_locks'].some((t) => !!this.db.prepare(`SELECT 1 FROM ${t} l JOIN lock_fates f ON f.outpoint = l.outpoint WHERE l.contract_id = ? AND f.state = 'RETURNING' LIMIT 1`)
      .get(String(contractId)));
  }
  stakeLock(entryIdBytes) {
    const r = this.db.prepare('SELECT outpoint, fields, contract_id, verified_ms FROM stake_locks WHERE entry_id = ?').get(Buffer.from(entryIdBytes));
    return r ? { outpoint: r.outpoint, fields: JSON.parse(r.fields), contractId: r.contract_id, verifiedMs: Number(r.verified_ms) } : null;
  }

  /**
   * THE VERIFIED LOCKS OF ONE ROUND THAT REFUND TO `refundHex` (66 hex, the
   * lock's refund_pk): what a player who kept only their seed asks for to find
   * the lock to refund (W5a). Public, as every lock in the federation is.
   */
  stakeLocksFor(roundIdBytes, refundHex) {
    return this.db.prepare('SELECT entry_id, outpoint, fields, contract_id FROM stake_locks WHERE round_id = ?')
      .all(Buffer.from(roundIdBytes))
      .map((r) => ({ entryId: Buffer.from(r.entry_id).toString('hex'), outpoint: r.outpoint, fields: JSON.parse(r.fields), contractId: r.contract_id }))
      .filter((l) => String(l.fields.refundPk).toLowerCase() === String(refundHex).toLowerCase());
  }

  /** The committee's forfeit of a qualifier's lock, as this signer node keeps it (W5b). */
  /** §15: this signer node holds the entry FORFEIT for a late start - its first mark, kept whole, is after the line. */
  putStartForfeit({ entryId, roundId, markTick, lastTick, mark, why }) {
    this.db.prepare('INSERT OR IGNORE INTO start_forfeits (entry_id, round_id, mark_tick, last_tick, mark, why, decided_ms) '
      + 'VALUES (?, ?, ?, ?, ?, ?, ?)').run(entryId, roundId, markTick, lastTick, mark, why, this.now());
    // ONE EVIDENCE RECORD FOR THE KEPT LATE START, NOT ONE PER LATE FIRST MARK SENT (kanban #1883, #1914, #1738, #1489): the
    // table keeps one late first mark per entry, so only that mark is evidence here - as #1738 made of putRefusedFirstMark.
    // Before, every distinct late first mark the player sent (POST /first-mark, the /play socket, after the door FORFEIT
    // too) wrote one more evidence_blocks row at every seat, without bound. The kept mark sent again is still recorded.
    this.#noteKeptEvidence(roundId, entryId, mark, 'SELECT mark FROM start_forfeits WHERE entry_id = ?');
  }

  /** Record `mark` as evidence only when it is the mark `heldSql` (one row per entry, column `mark`) keeps for the entry. */
  #noteKeptEvidence(roundId, entryId, mark, heldSql) {
    const idOf = (m) => (m && m.length === 32 ? m : checkpointId(decodeCheckpoint(splitSigned(new Uint8Array(m)).body)));
    let isHeld = false;
    try {
      const held = this.db.prepare(heldSql).get(entryId);
      isHeld = !!held && !!held.mark && same(idOf(held.mark), idOf(mark));
    } catch { isHeld = false; }
    if (isHeld) this.noteEvidenceBlock(roundId, entryId, mark);
  }

  startForfeit(entryIdBytes) {
    const r = this.db.prepare('SELECT * FROM start_forfeits WHERE entry_id = ?').get(entryIdBytes);
    return r ? { roundId: new Uint8Array(r.round_id), markTick: r.mark_tick, lastTick: r.last_tick,
      mark: new Uint8Array(r.mark), why: r.why, decidedMs: r.decided_ms } : null;
  }

  /**
   * WHAT A QUALIFIER IS OWED OUT OF THE POOL, and how far it has got (§24A.2: "a payout contract to the
   * player's key; the client withdraws it over Lightning"). One row per qualifier: OWED when the money is
   * worked out, PAYING before the payment leaves, PAID when Lightning says it landed.
   */
  // (NO FEE HOLD STORE: putFeeHold, feeHold and feeHoldsOf were the §23.5 fee's hold invoice - the withdrawn Lightning
  // custody's record, RULED 2026-09-25. A store from before keeps its own table, unread.)

  putWinnings({ entryId, roundId, owedMsat, state, request = null, why, paidMs = null }) {
    this.db.prepare('INSERT INTO winnings (entry_id, round_id, owed_msat, state, request, why, owed_ms, paid_ms) '
      + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(entry_id) DO UPDATE SET '
      + 'owed_msat = excluded.owed_msat, state = excluded.state, request = COALESCE(excluded.request, winnings.request), '
      + 'why = excluded.why, paid_ms = COALESCE(excluded.paid_ms, winnings.paid_ms)')
      .run(Buffer.from(entryId), Buffer.from(roundId), Number(owedMsat), state, request, why, this.now(), paidMs);
  }

  winnings(entryIdBytes) {
    const r = this.db.prepare('SELECT * FROM winnings WHERE entry_id = ?').get(Buffer.from(entryIdBytes));
    return r ? { entryId: new Uint8Array(r.entry_id), roundId: new Uint8Array(r.round_id),
      owedMsat: BigInt(r.owed_msat), state: r.state, request: r.request, why: r.why,
      owedMs: Number(r.owed_ms), paidMs: r.paid_ms === null ? null : Number(r.paid_ms) } : null;
  }

  /**
   * WHERE A PLAYER'S WINNING GOES, NAMED ONCE AND KEPT (2026-09-21 13:54).
   *
   * "There is no Collect and no pasted invoice after the round." A Lightning address signed by the entry's
   * session key is a standing instruction, not a claim: it is written the moment the player names it -
   * before the round has settled, before anything is owed - so the settle pass can send the winning with
   * no page open. Measured before this: the address lived only in the tab's sessionStorage, the probe's
   * Chrome closed at DELIVERED, and the round reached FINAL owing 98000 msat with nobody left to ask.
   */
  putPayoutAddress({ entryId, roundId, address, signature = null }) {
    this.db.prepare('INSERT INTO payout_address (entry_id, round_id, address, named_ms, signature) VALUES (?, ?, ?, ?, ?) '
      + 'ON CONFLICT(entry_id) DO NOTHING')   // the first address stands
      .run(Buffer.from(entryId), Buffer.from(roundId), String(address), this.now(), signature ? Buffer.from(signature) : null);
  }

  payoutAddress(entryIdBytes) {
    const r = this.db.prepare('SELECT * FROM payout_address WHERE entry_id = ?').get(Buffer.from(entryIdBytes));
    return r ? { entryId: new Uint8Array(r.entry_id), roundId: new Uint8Array(r.round_id),
      address: r.address, namedMs: Number(r.named_ms), signature: r.signature ? new Uint8Array(r.signature) : null } : null;
  }

  /**
   * A winning's send plan, as this signer node checked it (protocol/winnings-send.js). One row per attempt. A DONATION
   * send (`donation`: a walk-away's 25% to one recipient of the round's donation set, RULED 2026-09-30) is kept in
   * donation_sends under its send id, since a recipient is no entry; every reader below reads both.
   */
  putSendPlan({ entryId, roundId, attempt = 0, address, invoice, paymentHash, invoiceMsat, payoutMsat, owedMsat, gatewayUrl, gatewayPk,
    expiration, state = 'PLANNED', why, donation = false, verify = '' }) {
    const now = this.now();
    keepInvoice(this.db, paymentHash, sendPayout(entryId));   // kanban #7012
    return this.db.prepare(`INSERT INTO ${donation ? 'donation_sends' : 'winnings_sends'} (entry_id, attempt, round_id, address, invoice, payment_hash, invoice_msat, payout_msat, `
      + 'owed_msat, gateway_url, gateway_pk, expiration, state, why, planned_ms, updated_ms, verify) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) '
      + 'ON CONFLICT(entry_id, attempt) DO NOTHING')
      .run(Buffer.from(entryId), attempt, Buffer.from(roundId), String(address), String(invoice), String(paymentHash).toLowerCase(),
        Number(invoiceMsat), Number(payoutMsat), Number(owedMsat), String(gatewayUrl), String(gatewayPk).toLowerCase(), Number(expiration),
        state, String(why), now, now, String(verify || '')).changes > 0;   // false: that (entry, attempt) was kept already, and the first row stands
  }

  /**
   * A KEPT RE-SEND GIVES WAY TO A LOWER ONE (kanban #1241, audit 3 FIXES-9: attempt 0's rule for attempt N+1): two seats on turn each kept their
   * own attempt N+1 and the peers split between them for good. A row still PLANNED (nothing signed on it, nothing funded) is replaced by a
   * seat's re-send whose payment hash is lower; true if it was.
   */
  replaceSendPlan({ entryId, attempt, invoice, paymentHash, invoiceMsat, payoutMsat, gatewayUrl, gatewayPk, expiration, why, donation = false, verify = '' }) {
    if (!(attempt > 0)) return false;
    keepInvoice(this.db, paymentHash, sendPayout(entryId));   // kanban #7012
    return this.db.prepare(`UPDATE ${donation ? 'donation_sends' : 'winnings_sends'} SET invoice = ?, payment_hash = ?, invoice_msat = ?, payout_msat = ?, gateway_url = ?, `
      + "gateway_pk = ?, expiration = ?, why = ?, updated_ms = ?, verify = ? WHERE entry_id = ? AND attempt = ? AND state = 'PLANNED' AND payment_hash > ?")
      .run(String(invoice), String(paymentHash).toLowerCase(), Number(invoiceMsat), Number(payoutMsat), String(gatewayUrl), String(gatewayPk).toLowerCase(),
        Number(expiration), String(why), this.now(), String(verify || ''), Buffer.from(entryId), attempt, String(paymentHash).toLowerCase()).changes > 0;
  }

  /**
   * Where a send stands: its contract (txid, output), its preimage once the gateway paid, and its state - MOVED ONLY AS send-state.js
   * ALLOWS (kanban #1154): a compare-and-set on the row's state, so a final row never moves and nothing jumps a step. True if it moved.
   */
  // `durable` (kanban #4948): the caller's word that this row is a write-ahead record - FUNDING before the guardians are handed the re-send,
  // SENDING before the gateway is asked (kanban #1154, #1243: a lost FUNDING row funded the send a second time); it commits at FULL
  markSend({ durable = false, ...args }) {
    return transact(this.db, () => this.#markSendRow(args), { durable });
  }

  #markSendRow({ entryId, attempt = 0, state, why, txid = null, outIdx = null, preimage = null }) {
    const from = statesBefore(state);
    if (!from.length) return false;
    let moved = 0;
    for (const table of ['winnings_sends', 'donation_sends'])
      moved += this.db.prepare(`UPDATE ${table} SET state = ?, why = ?, txid = COALESCE(?, txid), out_idx = COALESCE(?, out_idx), `
        + `preimage = COALESCE(?, preimage), updated_ms = ? WHERE entry_id = ? AND attempt = ? AND state IN (${from.map(() => '?').join(', ')})`)
        .run(state, String(why), txid, outIdx === null ? null : Number(outIdx), preimage, this.now(), Buffer.from(entryId), attempt, ...from).changes;
    return moved > 0;
  }

  /** A round's send rows, the winners' and the donation set's, in entry (send id) then attempt order. */
  sendRowsOf(roundIdBytes) {
    const rid = Buffer.from(roundIdBytes);
    return this.db.prepare('SELECT *, 0 AS donation FROM winnings_sends WHERE round_id = ? UNION ALL '
      + 'SELECT *, 1 AS donation FROM donation_sends WHERE round_id = ? ORDER BY entry_id, attempt').all(rid, rid);
  }

  /** Every attempt of every send of a round, in entry then attempt order. */
  sendAttemptsOf(roundIdBytes) {
    return this.sendRowsOf(roundIdBytes).map(sendRow);
  }

  /** kanban #4469: the UNREACHABLE words a kept held row of (round, entry) stood on - kept (an array), or dropped (null). */
  putHeldWords(roundIdBytes, entryIdBytes, words) {
    if (Array.isArray(words) && words.length) {
      this.db.prepare('INSERT INTO held_send_words (round_id, entry_id, words) VALUES (?, ?, ?) ON CONFLICT (round_id, entry_id) DO UPDATE SET words = excluded.words')
        .run(Buffer.from(roundIdBytes), Buffer.from(entryIdBytes), JSON.stringify(words));
    } else this.db.prepare('DELETE FROM held_send_words WHERE round_id = ? AND entry_id = ?').run(Buffer.from(roundIdBytes), Buffer.from(entryIdBytes));
  }
  heldWordsOf(roundIdBytes, entryIdBytes) {
    const r = this.db.prepare('SELECT words FROM held_send_words WHERE round_id = ? AND entry_id = ?').get(Buffer.from(roundIdBytes), Buffer.from(entryIdBytes));
    try { const w = r ? JSON.parse(r.words) : null; return Array.isArray(w) && w.length ? w : null; } catch { return null; }
  }

  /** Every send of a round, the latest attempt of each entry, in entry order. */
  sendPlansOf(roundIdBytes) {
    const latest = new Map();
    for (const r of this.sendRowsOf(roundIdBytes)) latest.set(Buffer.from(r.entry_id).toString('hex'), r);
    return [...latest.values()].map(sendRow);
  }

  /** Does that invoice belong to another payout than this send here (kanban #7012)? In a late settlement's scope: than the late send. */
  invoiceOfAnother(entryId, paymentHash) { return invoiceOfAnother(this.db, paymentHash, sendPayout(entryId, this.lateEntryId || null)); }

  /** A round's first send plans, dropped - only while every send of that round is still PLANNED (nothing went out). */
  dropPlannedSends(roundIdBytes) {
    const rid = Buffer.from(roundIdBytes);
    const moved = ['winnings_sends', 'donation_sends'].reduce((n, table) => n
      + this.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE round_id = ? AND (state != 'PLANNED' OR attempt != 0)`).get(rid).n, 0);
    if (moved) return 0;
    return ['winnings_sends', 'donation_sends'].reduce((n, table) => n
      + this.db.prepare(`DELETE FROM ${table} WHERE round_id = ? AND attempt = 0 AND state = 'PLANNED'`).run(rid).changes, 0);
  }

  /** Every round holding a send that is not PAID - what the winnings sweep visits. */
  roundsWithUnpaidSends() {
    const out = new Map();
    for (const r of this.db.prepare('SELECT round_id, entry_id, attempt, state FROM winnings_sends UNION ALL '
      + 'SELECT round_id, entry_id, attempt, state FROM donation_sends ORDER BY entry_id, attempt').all()) {
      const k = Buffer.from(r.entry_id).toString('hex');
      // AN EARLIER ATTEMPT PAID ENDS THE SEND (kanban #4104): its later re-send left unfunded is no unpaid send
      out.set(k, { roundId: new Uint8Array(r.round_id), state: out.has(k) && out.get(k).state === 'PAID' ? 'PAID' : r.state });
    }
    const rounds = new Map();
    for (const v of out.values()) if (v.state !== 'PAID') rounds.set(Buffer.from(v.roundId).toString('hex'), v.roundId);
    return [...rounds.values()];
  }

  winningsOf(roundIdBytes) {
    return this.db.prepare('SELECT entry_id FROM winnings WHERE round_id = ?').all(Buffer.from(roundIdBytes))
      .map((r) => this.winnings(new Uint8Array(r.entry_id)));
  }

  /** Whether this signer node stores that mark in an entry's chain. */
  /**
   * THE RUN'S FINAL MARK THIS SIGNER NODE HOLDS BACK ITS CLOSE FOR (ruled 2026-09-23): a mark a peer holds and this node
   * does not, over inputs this node is short of. While it is kept, the batch and checkpoint doors take, after the
   * close, only that mark's batches and then that mark; dropped when the run is signed or the settlement is combined.
   */
  putHeldFinalAsk({ roundId, entryId, mark, tick }) {
    this.db.prepare('INSERT INTO held_final_ask (entry_id, round_id, mark, tick, held_ms) VALUES (?, ?, ?, ?, ?) '
      + 'ON CONFLICT(entry_id) DO NOTHING').run(Buffer.from(entryId), Buffer.from(roundId), Buffer.from(mark), Number(tick), this.now());
  }

  heldFinalAsk(entryIdBytes) {
    const r = this.db.prepare('SELECT * FROM held_final_ask WHERE entry_id = ?').get(Buffer.from(entryIdBytes));
    return r ? { entryId: new Uint8Array(r.entry_id), roundId: new Uint8Array(r.round_id), mark: new Uint8Array(r.mark), tick: r.tick, heldMs: r.held_ms } : null;
  }

  dropHeldFinalAsk(entryIdBytes) {
    this.db.prepare('DELETE FROM held_final_ask WHERE entry_id = ?').run(Buffer.from(entryIdBytes));
  }

  /**
   * THE RUN'S FINAL MARK, HELD HERE AND NOT YET CARRIED: this node's last mark of the run, at the end of the inputs it
   * holds (so no input follows it - a mid-run mark never qualifies), with fewer receipts than the round needs. Its tick
   * and id, or null. What a signer node that holds the final mark's ask waits on before its close signs (ruled 2026-09-23).
   */
  pendingFinalMark(roundIdBytes, entryIdBytes) {
    const last = this.db.prepare('SELECT checkpoint_id, tick FROM checkpoints WHERE round_id = ? AND entry_id = ? ORDER BY tick DESC LIMIT 1')
      .get(Buffer.from(roundIdBytes), Buffer.from(entryIdBytes));
    if (!last) return null;
    if (last.tick !== this.heldInputTicks(roundIdBytes, entryIdBytes)) return null;
    const need = neededForRound(this.db, Buffer.from(roundIdBytes));
    const have = this.receiptCount(last.checkpoint_id);
    return have < need ? { tick: last.tick, receipts: have, need } : null;
  }

  /** The inputs this node holds for a run: one past its highest tick, 0 when none. */
  heldInputTicks(roundIdBytes, entryIdBytes) {
    const r = this.db.prepare('SELECT MAX(tick) AS t FROM ticks WHERE round_id = ? AND entry_id = ?').get(Buffer.from(roundIdBytes), Buffer.from(entryIdBytes));
    return r && r.t !== null ? r.t + 1 : 0;
  }

  /**
   * THE LAG RULE OF THE LIVE DOOR, read at `nowMs` (kanban #2826, #3568, #3704; factored out for #4570). From 2026.0.39 one clock, the
   * round's: { behind, bound: MARK_LAG_TICKS + the start deadline, roundClock: true }. Below 39 this seat's clocks for the run - from its
   * first mark here and from the stake seen held - the stricter deciding: { behind, bound: MARK_LAG_TICKS } (behind -Infinity with no clock yet).
   */
  #markLag(round, entry, roundIdBytes, entryIdBytes, tick, nowMs) {
    let rc = null; try { rc = decodeRoundContract(new Uint8Array(round.contract)); } catch { rc = null; }
    const now = BigInt(nowMs);
    if (rc && timesByRoundClock(rc.protocolVersion)) {
      const since = now - rc.startTimeMs;
      const behind = since > 0n ? Number(ticksForMs(since).ticks) - tick : 0;
      return { behind, bound: markLagBound(rc), roundClock: true };
    }
    const behindSince = (fromMs, fromTick) => {
      const since = now - BigInt(fromMs);
      return since > 0n ? Number(ticksForMs(since).ticks) - (tick - Number(fromTick)) : null;
    };
    const first = this.db.prepare('SELECT tick, received_ms FROM checkpoints WHERE round_id = ? AND entry_id = ? ORDER BY tick ASC LIMIT 1')
      .get(roundIdBytes, entryIdBytes);
    const clocks = [];
    if (first) clocks.push(behindSince(first.received_ms, first.tick));
    const held = this.db.prepare('SELECT tick, seen_ms FROM stake_seen_tick WHERE entry_id = ?').get(Buffer.from(entryIdBytes));
    if (held) {
      let startMs = null; let joinTick = null;
      try {
        startMs = rc ? rc.startTimeMs : null;
        joinTick = decodeEntryContract(new Uint8Array(entry.contract)).joinTick;
      } catch { startMs = null; }
      if (startMs !== null) {
        const originMs = BigInt(held.seen_ms) > startMs ? BigInt(held.seen_ms) : startMs;
        clocks.push(behindSince(originMs, Math.max(Number(joinTick), Number(held.tick))));
      }
    }
    const known = clocks.filter((x) => x !== null);
    return { behind: Math.max(...known, -Infinity), bound: MARK_LAG_TICKS, roundClock: false };
  }

  /** The arrival of inputs is counted and logged (kanban #7002): once a run, after the mark is stored; it never throws. */
  #tellInputDelay(rc, c, from) {
    try {
      const k = toHex(c.entryId);
      if (!rc || !timesByRoundClock(rc.protocolVersion) || this.delaysTold.has(k)) return;
      const d = this.inputDelay(rc, c.roundId, c.entryId, from, c.tick);
      if (!d) return;
      this.delaysTold.add(k); if (this.delaysTold.size > 1000) this.delaysTold.delete(this.delaysTold.values().next().value);
      this.onInputDelay({ entryId: c.entryId, tick: c.tick, ...d });
    } catch { /* a line for the log */ }
  }

  /** The arrival of the inputs of the ticks `from` to before `to`: { ticks, most }, the ticks counted and the greatest delay in ticks; null for none. */
  inputDelay(rc, roundIdBytes, entryIdBytes, from, to) {
    const bound = markLagBound(rc), rid = Buffer.from(roundIdBytes), eid = Buffer.from(entryIdBytes);
    const count = this.db.prepare('SELECT COUNT(*) n FROM ticks WHERE round_id = ? AND entry_id = ? AND tick BETWEEN ? AND ? AND words != zeroblob(20)');
    let at = from, ticks = 0, most = 0, open = null;   // `open`: neighbouring stretches are read as one
    const read = () => { if (open) ticks += Number(count.get(rid, eid, open[0], open[1]).n); open = null; };
    for (const r of this.db.prepare('SELECT last_tick, received_ms FROM input_arrivals WHERE round_id = ? AND entry_id = ? AND last_tick >= ? ORDER BY last_tick').iterate(rid, eid, from)) {
      if (at >= to) break;
      const since = BigInt(r.received_ms) - rc.startTimeMs, now = since > 0n ? Number(ticksForMs(since).ticks) : 0;
      const end = Math.min(Number(r.last_tick), to - 1, now - bound - 1);
      if (end >= at) { most = Math.max(most, now - at); if (open && open[1] === at - 1) open[1] = end; else { read(); open = [at, end]; } }
      at = Number(r.last_tick) + 1;
    }
    read();
    return ticks ? { ticks, most } : null;
  }

  /**
   * kanban #4570: were the inputs a mark at `tick` commits to (ticks before it) first held here too far behind the clock - the live door's
   * lag rule (#markLag) read at their arrival? false when they came in time; otherwise why (no arrival on record is not in time).
   */
  inputsLagged(roundIdBytes, entryIdBytes, tick) {
    const round = this.get(roundIdBytes);
    if (!round || tick <= 0) return false;
    const entry = this.db.prepare('SELECT contract FROM entries WHERE entry_id = ?').get(Buffer.from(entryIdBytes));
    if (!entry) return 'no such entry';
    const row = this.db.prepare('SELECT MIN(received_ms) AS ms FROM input_arrivals WHERE round_id = ? AND entry_id = ? AND last_tick >= ?')
      .get(Buffer.from(roundIdBytes), Buffer.from(entryIdBytes), tick - 1);
    if (!row || row.ms === null) return `no arrival of its inputs through tick ${tick - 1} is on record here`;
    const lag = this.#markLag(round, entry, roundIdBytes, entryIdBytes, tick, row.ms);
    return lag.behind > lag.bound ? `its inputs reached this seat ${lag.behind} ticks behind the clock (more than ${lag.bound})` : false;
  }

  /**
   * IS A HELD FINAL MARK TOO LATE TO BE TAKEN AFTER THE CLOSE (kanban #7641)? false when it counts, otherwise why. What this seat answered to the
   * mark while the round was open decides nothing: an honest player's page offered its end mark again after one slow seat had held it up, five
   * quick seats that held every input in time refused it for the time of that offer, and none took it from a peer afterwards - a won run was
   * signed as not delivered. The mark counts when the inputs it commits to came here within the limit (a batch once stored is never replaced, so
   * the run was played by then), or when enough seats vouch that it came to them within the limit: their receipts, which a seat gives only then.
   */
  lateAtClose(checkpointIdBytes, c) {
    const late = this.inputsLagged(c.roundId, c.entryId, c.tick);
    return late !== false && this.vouchedInTime(checkpointIdBytes, c.roundId) ? false : late;
  }

  /**
   * Do at least f + 1 seats of the round's committee hold that mark by their own receipt (kanban #7641)? f is how many may be missing at the
   * threshold (7 seats, 5 needed: 2), so one of them at least is honest - and never one receipt alone, as in a committee of two. Read from the
   * receipts kept for a mark this seat does not hold (takeReceipt verified each), this round's committee only.
   */
  vouchedInTime(checkpointIdBytes, roundIdBytes) {
    try {
      const committee = new Set(this.signerNodes(new Uint8Array(roundIdBytes)).map((k) => toHex(k)));
      const slots = decodeRoundContract(new Uint8Array(this.get(roundIdBytes).contract)).gameVerifySlots;
      const need = Math.max(2, Math.min(slots, committee.size) - receiptsNeeded(slots) + 1);
      const by = this.db.prepare('SELECT DISTINCT node_pubkey FROM foreign_receipts WHERE checkpoint_id = ?').all(Buffer.from(checkpointIdBytes));
      return by.filter((r) => committee.has(toHex(new Uint8Array(r.node_pubkey)))).length >= need;
    } catch { return false; }
  }

  /**
   * kanban #4275: did this seat refuse this mark for lag while its round was open? `c` (the decoded mark, optional) answers past the
   * per-entry bound too (kanban #4606): once LAG_REFUSED_KEEP marks of an entry are noted, any mark of that entry at or past the first tick
   * refused for lag counts as refused - the ids past the bound were not kept, so this fails closed (only that entry's own late tail).
   */
  lagRefused(checkpointIdBytes, c = null) {
    try {
      if (this.db.prepare('SELECT 1 k FROM lag_refused_marks WHERE checkpoint_id = ?').get(Buffer.from(checkpointIdBytes))) return true;
      if (!c || !c.roundId || !c.entryId || !Number.isInteger(c.tick)) return false;
      const r = this.db.prepare('SELECT COUNT(*) n, MIN(tick) t FROM lag_refused_marks WHERE round_id = ? AND entry_id = ?')
        .get(Buffer.from(c.roundId), Buffer.from(c.entryId));
      return !!r && r.n >= Round.LAG_REFUSED_KEEP && r.t !== null && c.tick >= r.t;
    } catch { return false; }
  }
  // NOT WITHOUT BOUND (kanban #4606, audit #4535 c0-longrun-play-1): the player holds its session key and picks the stateHash freely, so a
  // run behind the clock signed any number of distinct marks at ticks it holds inputs for, and each was one more row here, kept for good
  // (measured: 400 marks, 400 rows). The first LAG_REFUSED_KEEP of an entry are noted by id as before; past that nothing more is written,
  // and lagRefused(id, c) refuses the entry's marks from its first lag-refused tick on instead.
  #noteLagRefused(checkpointIdBytes, c) {
    try {
      const n = this.db.prepare('SELECT COUNT(*) n FROM lag_refused_marks WHERE round_id = ? AND entry_id = ?')
        .get(Buffer.from(c.roundId), Buffer.from(c.entryId)).n;
      if (n >= Round.LAG_REFUSED_KEEP) return;
      this.db.prepare('INSERT OR IGNORE INTO lag_refused_marks (checkpoint_id, round_id, refused_ms, entry_id, tick) VALUES (?, ?, ?, ?, ?)')
        .run(Buffer.from(checkpointIdBytes), Buffer.from(c.roundId), Number(this.now()), Buffer.from(c.entryId), c.tick);
    } catch { /* a note, never a refusal of its own */ }
  }
  holdsMark(checkpointIdBytes) {
    return !!this.db.prepare('SELECT 1 k FROM checkpoints WHERE checkpoint_id = ?').get(checkpointIdBytes);
  }

  /**
   * WHOSE MARK IS IT (kanban #2151, #1489 audit44 refute of #1636): 'entry' when this node holds the mark under that round and
   * entry, 'other' when it holds it under another, null when it does not hold it at all - one indexed read, no curve work, so
   * carryReceipts can tell a peer's record that is about this entry from one that is not before it verifies anything.
   */
  markOfEntry(roundIdBytes, entryIdBytes, checkpointIdBytes) {
    const rows = this.db.prepare('SELECT round_id, entry_id FROM checkpoints WHERE checkpoint_id = ?').all(checkpointIdBytes);
    if (!rows.length) return null;
    return rows.some((r) => same(new Uint8Array(r.round_id), roundIdBytes) && same(new Uint8Array(r.entry_id), entryIdBytes)) ? 'entry' : 'other';
  }

  /** This signer node's own receipt of a mark it holds, or null - never a new one. */
  ownReceipt(checkpointIdBytes) {
    const r = this.db.prepare('SELECT bytes FROM receipts WHERE checkpoint_id = ? AND node_pubkey = ?')
      .get(checkpointIdBytes, this.identity.pubkey);
    return r ? new Uint8Array(r.bytes) : null;
  }

  /** Every receipt this signer node holds of one mark, one per signer (§16's Void evidence, M3.3-34). */
  receiptsOfMark(checkpointIdBytes) {
    return this.db.prepare('SELECT bytes FROM receipts WHERE checkpoint_id = ? ORDER BY node_pubkey')
      .all(checkpointIdBytes).map((r) => new Uint8Array(r.bytes));
  }

  /** How many DIFFERENT joined members signed a receipt of that mark, among these - each checked here. Stores nothing. */
  receiptSigners(receipts, checkpointIdBytes, roundIdBytes) {
    // kanban #4331 (audit #4138 q93-collusion-play-2): every handed receipt was verified, so 12,000 junk records under one committee key held the
    // seat 9.3 s per POST /first-mark. A node counts once and is TRIED once - its key read from the body before any check - so a call costs at most
    // one verify per distinct key named (members only pass receiptVerifies' own checks).
    const signers = new Set(), tried = new Set();
    let members; try { members = new Set(this.signerNodes(roundIdBytes).map((n) => toHex(n))); } catch { return 0; }   // read once a call
    for (const bytes of receipts) {
      let key;
      try { const r = decodeCheckpointReceipt(splitSignedReceipt(bytes).body); if (!same(r.checkpointId, checkpointIdBytes)) continue; key = toHex(r.nodePubkey); } catch { continue; }
      if (!members.has(key) || tried.has(key)) continue;
      tried.add(key);
      if (this.receiptVerifies(bytes, checkpointIdBytes, roundIdBytes)) signers.add(key);
    }
    return signers.size;
  }

  /**
   * EACH BATCH'S SIGNATURE, in chain order (kanban #1567): 64 bytes per batch `handOver` serves, the player's session-key
   * signature over that batch's id, or 64 zero bytes where this seat took the batch bare. GET /batch-signatures.
   */
  batchSignatures(roundIdBytes, entryIdBytes) {
    const rows = this.db.prepare('SELECT signature FROM batches WHERE round_id = ? AND entry_id = ? ORDER BY seq')
      .all(roundIdBytes, entryIdBytes);
    const out = new Uint8Array(64 * rows.length);
    rows.forEach((r, i) => { if (r.signature && r.signature.length === 64) out.set(new Uint8Array(r.signature), 64 * i); });
    return out;
  }

  /** The signature kept beside one batch (kanban #1567), or null. */
  batchSignature(roundIdBytes, entryIdBytes, batchIdBytes) {
    const r = this.db.prepare('SELECT signature FROM batches WHERE round_id = ? AND entry_id = ? AND batch_id = ?')
      .get(roundIdBytes, entryIdBytes, batchIdBytes);
    return r && r.signature && r.signature.length === 64 ? new Uint8Array(r.signature) : null;
  }

  /**
   * An entry's batches in chain order through the one a mark names, each with the signature kept beside it (kanban #1567) or null - one
   * read, where a lookup per batch (decode, batchId, SELECT) held the seat's thread on a long chain (kanban #5197).
   */
  batchesThroughSigned(roundIdBytes, entryIdBytes, inputChainHash) {
    const batches = [], signatures = [];
    for (const r of this.db.prepare('SELECT batch_id, bytes, signature FROM batches WHERE round_id = ? AND entry_id = ? ORDER BY seq')
      .all(roundIdBytes, entryIdBytes)) {
      batches.push(new Uint8Array(r.bytes));
      signatures.push(r.signature && r.signature.length === 64 ? new Uint8Array(r.signature) : null);
      if (same(new Uint8Array(r.batch_id), inputChainHash)) return { batches, signatures };
    }
    return same(inputChainHash, GENESIS) ? { batches: [], signatures: [] } : { batches, signatures };
  }

  /** An entry's batches in chain order, through the one a mark names. */
  batchesThrough(roundIdBytes, entryIdBytes, inputChainHash) {
    const out = [];
    for (const r of this.db.prepare('SELECT batch_id, bytes FROM batches WHERE round_id = ? AND entry_id = ? ORDER BY seq')
      .all(roundIdBytes, entryIdBytes)) {
      out.push(new Uint8Array(r.bytes));
      if (same(new Uint8Array(r.batch_id), inputChainHash)) return out;
    }
    return same(inputChainHash, GENESIS) ? [] : out;
  }

  /** §16's evidence: what a peer answered when this signer node offered it the on-time first mark. */
  putFirstMarkOffer({ entryId, peer, answer }) {
    this.db.prepare(
      'INSERT INTO first_mark_offers (entry_id, peer, answer, at_ms, block_hash) VALUES (?, ?, ?, ?, ?) '
      + 'ON CONFLICT (entry_id, peer) DO UPDATE SET answer = excluded.answer, at_ms = excluded.at_ms, '
      // THE SAME ANSWER AGAIN keeps the block it was first recorded in: a refusal sits where it was first given.
      + 'block_hash = CASE WHEN first_mark_offers.answer = excluded.answer AND first_mark_offers.block_hash IS NOT NULL '
      + 'THEN first_mark_offers.block_hash ELSE excluded.block_hash END '
      + "WHERE first_mark_offers.answer != 'receipted'")
      .run(entryId, peer, answer, this.now(), this.#tipForEntry(entryId));
  }

  /** Each peer's answer to the offered first mark with the block this node recorded it in (null: none named). */
  firstMarkOfferBlocks(entryIdBytes) {
    const out = {};
    for (const r of this.db.prepare('SELECT peer, answer, block_hash, at_ms FROM first_mark_offers WHERE entry_id = ?').all(entryIdBytes))
      out[r.peer] = { answer: r.answer, block: r.block_hash ? new Uint8Array(r.block_hash) : null, atMs: r.at_ms };
    return out;
  }

  /**
   * §13C'S EVIDENCE NAMES ITS BLOCK (RULED 2026-09-24). THIS NODE'S TIP for a round, or null when it reads no chain
   * for it: the block an evidence record made now sits in.
   */
  tipOf(roundIdBytes) {
    const row = this.get(roundIdBytes);
    if (!row) return null;
    let contract;
    try { contract = decodeRoundContract(new Uint8Array(row.contract)); } catch { return null; }
    const chain = chainIndex(this, roundIdBytes, contract);
    return chain.ok ? chain.tipHash() : null;
  }

  #tipForEntry(entryIdBytes) {
    const e = this.db.prepare('SELECT round_id FROM entries WHERE entry_id = ?').get(entryIdBytes);
    return e ? this.tipOf(new Uint8Array(e.round_id)) : null;
  }

  /**
   * A RECORD OF A PLAYER'S MARK AS EVIDENCE, AND THE BLOCK IT SITS IN: this node's tip now, or (`blockHash`) the block a
   * peer named for its own record of that mark - kept as the peer named it. `mark` is the signed mark or its id. Every
   * record is kept; the mark is placed at the earliest of them. No block (no chain here): nothing is kept.
   */
  noteEvidenceBlock(roundIdBytes, entryIdBytes, mark, blockHash = undefined, seenMs = undefined) {
    let id = mark;
    if (mark && mark.length !== 32) {
      try { id = checkpointId(decodeCheckpoint(splitSigned(mark).body)); } catch { return; }
    }
    // THE BLOCK IS KEPT AS IT WAS NAMED, AND THE MOMENT THIS SEAT MADE THE RECORD with it (WINDOW-10-SPEC): the moment is what
    // counts now. A seat that reads no chain records the mark all the same, under no block.
    const named = blockHash === undefined ? this.tipOf(roundIdBytes) : blockHash;
    const block = named && named.length === 32 ? named : new Uint8Array(32);
    if (!id) return;
    // `seenMs`: the moment of the record (a pulled one: verify.js, never earlier than this seat's own record - kanban #3678); a
    // record held twice keeps the earlier time.
    const at = Number.isSafeInteger(seenMs) ? seenMs : this.now();
    // This seat's own record (pulled_from NULL), also where a peer's record of the same block was kept before.
    this.db.prepare('INSERT INTO evidence_blocks (entry_id, mark_id, block_hash, seen_ms) VALUES (?, ?, ?, ?) '
      + 'ON CONFLICT (entry_id, mark_id, block_hash) DO UPDATE SET seen_ms = MIN(COALESCE(seen_ms, excluded.seen_ms), excluded.seen_ms), pulled_from = NULL')
      .run(entryIdBytes, id, block, at);
  }

  /**
   * A PEER'S RECORD OF A MARK, PULLED AT A CLOSE (#pullEvidenceBlocks), KEPT WITHIN A BOUND PER PEER (kanban #1883, #1914,
   * #1548, #1738, #1489). A peer's GET /evidence-blocks answer is unsigned and names any ids: before, every { mark, block }
   * in it became a row here, so one committee seat answering made-up ids on every close retry and at the re-run window grew
   * any entry's evidence_blocks at every honest seat without bound (5000 ids a pull, 15000 rows after three), and the honest
   * seats served them on to each other. Now, per peer and entry: for a mark this seat holds a record of itself, at most
   * PULLED_BLOCKS_PER_MARK blocks; for any other mark (one a peer holds that this seat may pull as a pair next), at most
   * PULLED_UNKNOWN_PER_PEER rows in all. A record already here (same mark and block) is always merged - it adds no row.
   * The bound is per peer, so a lying seat fills only its own share and never an honest peer's. `peer` is its address.
   * Answers whether the record is kept.
   */
  notePulledEvidenceBlock(entryIdBytes, markId, blockHash, seenMs, peer) {
    if (!markId || markId.length !== 32 || !blockHash || blockHash.length !== 32) return false;
    const from = String(peer || '?');
    // A PEER'S WORD NEVER BACKDATES A MARK THIS SEAT RECORDED ITSELF (WINDOW-10-SPEC, kanban #3678, #1559): a peer's seenMs is
    // unsigned, and kept as named it let one seat answer seenMs: 1 and make a mark this seat recorded only after the decision
    // instant count in that window (merged MIN into this seat's own row, or a new row at 1). For a mark this seat holds a
    // record of itself, a pulled record is never earlier than this seat's own earliest record of it. A mark this seat never
    // held itself keeps the time its peer made the record (the late mark whose forward was lost, M3.3-34 path 2, ruled).
    const ownAt = this.db.prepare('SELECT MIN(seen_ms) t FROM evidence_blocks WHERE entry_id = ? AND mark_id = ? AND pulled_from IS NULL')
      .get(entryIdBytes, markId).t;
    let at = Number.isSafeInteger(seenMs) && seenMs >= 0 ? Math.min(seenMs, this.now()) : this.now();
    if (ownAt !== null && ownAt !== undefined && Number(ownAt) > at) at = Number(ownAt);
    const merge = this.db.prepare('UPDATE evidence_blocks SET seen_ms = MIN(COALESCE(seen_ms, ?), ?) '
      + 'WHERE entry_id = ? AND mark_id = ? AND block_hash = ?').run(at, at, entryIdBytes, markId, blockHash);
    if (merge.changes > 0) return true;
    const own = !!this.db.prepare('SELECT 1 FROM evidence_blocks WHERE entry_id = ? AND mark_id = ? AND pulled_from IS NULL LIMIT 1')
      .get(entryIdBytes, markId);
    if (own) {
      const n = this.db.prepare('SELECT COUNT(*) n FROM evidence_blocks WHERE entry_id = ? AND mark_id = ? AND pulled_from = ?')
        .get(entryIdBytes, markId, from).n;
      if (n >= PULLED_BLOCKS_PER_MARK) return false;
    } else {
      const n = this.db.prepare('SELECT COUNT(*) n FROM evidence_blocks e WHERE e.entry_id = ? AND e.pulled_from = ? AND NOT EXISTS '
        + '(SELECT 1 FROM evidence_blocks o WHERE o.entry_id = e.entry_id AND o.mark_id = e.mark_id AND o.pulled_from IS NULL)')
        .get(entryIdBytes, from).n;
      if (n >= PULLED_UNKNOWN_PER_PEER) return false;
    }
    this.db.prepare('INSERT OR IGNORE INTO evidence_blocks (entry_id, mark_id, block_hash, seen_ms, pulled_from) VALUES (?, ?, ?, ?, ?)')
      .run(entryIdBytes, markId, blockHash, at, from);
    return true;
  }

  /** This seat's own earliest record of a mark (pulled_from NULL), or null - a peer's time never comes before it (kanban #3678). */
  ownEvidenceAt(entryIdBytes, markId) {
    const t = this.db.prepare('SELECT MIN(seen_ms) t FROM evidence_blocks WHERE entry_id = ? AND mark_id = ? AND pulled_from IS NULL')
      .get(entryIdBytes, markId).t;
    return t === null || t === undefined ? null : Number(t);
  }

  /**
   * Every evidence record this node holds for an entry's marks: [{ markId, block }]. `served` (GET /evidence-blocks): only
   * the records of marks this seat holds a record of itself - its own and the blocks peers named for them - never a pulled
   * record of a mark only a peer named, so a peer's made-up ids are not handed on from seat to seat (kanban #1883, #1914).
   */
  evidenceBlocks(entryIdBytes, { served = false } = {}) {
    const sql = served
      ? 'SELECT mark_id, block_hash, seen_ms FROM evidence_blocks e WHERE e.entry_id = ? AND EXISTS '
        + '(SELECT 1 FROM evidence_blocks o WHERE o.entry_id = e.entry_id AND o.mark_id = e.mark_id AND o.pulled_from IS NULL)'
      : 'SELECT mark_id, block_hash, seen_ms FROM evidence_blocks WHERE entry_id = ?';
    return this.db.prepare(sql).all(entryIdBytes)
      .map((r) => ({ markId: new Uint8Array(r.mark_id), block: new Uint8Array(r.block_hash), seenMs: r.seen_ms }));
  }

  /**
   * DOES A MARK COUNT IN A WINDOW (RULED 2026-09-24)? Placed at the earliest block among this node's records of it that is
   * in `chain`, it counts when that block is strictly before `end` - the open is not a floor. A mark with no such record
   * counts nowhere. `mark` is the signed mark or its id.
   */
  markCounts(entryIdBytes, mark, chain, end) {
    let id = mark;
    if (mark && mark.length !== 32) {
      try { id = checkpointId(decodeCheckpoint(splitSigned(mark).body)); } catch { return false; }
    }
    // BY WHEN THIS SEAT HELD IT (§13A, WINDOW-10-SPEC): `end.untilMs`, the instant this seat decides - a record made here
    // before it counts; one made at or after it does not, whatever block it names.
    if (end && end.untilMs !== undefined) {
      const rows = this.db.prepare('SELECT seen_ms FROM evidence_blocks WHERE entry_id = ? AND mark_id = ?').all(entryIdBytes, id);
      return rows.some((r) => r.seen_ms === null || BigInt(r.seen_ms) < BigInt(end.untilMs));
    }
    const heights = this.db.prepare('SELECT block_hash FROM evidence_blocks WHERE entry_id = ? AND mark_id = ?').all(entryIdBytes, id)
      .map((r) => chain.heightOf(new Uint8Array(r.block_hash))).filter((h) => h !== null);
    return heights.length > 0 && Math.min(...heights) < end.height;
  }

  firstMarkOffers(entryIdBytes) {
    const out = {};
    for (const r of this.db.prepare('SELECT peer, answer FROM first_mark_offers WHERE entry_id = ?').all(entryIdBytes)) out[r.peer] = r.answer;
    return out;
  }

  /** §16: this signer node holds the entry ENTRY_VOID - an outage before the first financial tick. */
  /**
   * `learned` - HOW this signer node came to hold the Void (M3.3-34, ruled 2026-09-13):
   * 'own' (it held the first mark and decided the outage itself), 'player' (the
   * player's own catch-up reached it, with the Void signer nodes' receipts, on a /play socket
   * the entry's session key bound to itself), 'forward'
   * (another signer node handed it on), 'forfeit-ask' (the push a forfeit ask makes), 'play-unbound' (the same catch-up
   * bytes on a /play socket the entry's session key never bound to itself - anyone may replay them; kanban #3742).
   * Only 'own' and 'player' sign a lock refund without the proof pull reaching every other signer node (forfeit.js).
   * The first record stands.
   */
  putEntryVoid({ entryId, roundId, firstMark, evidenceKind, evidence = null, why, learned = 'own' }) {
    this.db.prepare('INSERT OR IGNORE INTO entry_voids (entry_id, round_id, first_mark, evidence_kind, evidence, why, decided_ms, learned) '
      + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(entryId, roundId, firstMark, evidenceKind, evidence, why, this.now(), learned);
    // The Void's first mark as kept (the first record stands): a later Void naming another first mark adds no evidence
    // row (kanban #1883, #1914 - the same bound as putStartForfeit's).
    this.#noteKeptEvidence(roundId, entryId, firstMark, 'SELECT first_mark AS mark FROM entry_voids WHERE entry_id = ?');
  }

  entryVoid(entryIdBytes) {
    const r = this.db.prepare('SELECT * FROM entry_voids WHERE entry_id = ?').get(entryIdBytes);
    return r ? { roundId: new Uint8Array(r.round_id), firstMark: new Uint8Array(r.first_mark), evidenceKind: r.evidence_kind,
      evidence: r.evidence ? new Uint8Array(r.evidence) : null, why: r.why, decidedMs: r.decided_ms, learned: r.learned || 'own' } : null;
  }

  /**
   * THE PLAYER'S TWO FIRST MARKS, AS THIS SIGNER NODE HOLDS THEM (§13B, §13C; ruled
   * 2026-09-12): a proof of equivocation here, or a late first mark kept for
   * FORFEIT that is not the on-time first mark this signer node voided or holds. Then
   * the entry is FORFEIT and never the outage refund - even when a real outage
   * made this signer node record ENTRY_VOID first; that record stays as history (§14).
   * ONLY WHAT PROVES (kanban #6618): any row of equivocation() counted, also the mark of a page stuck on an old head, which every seat refused and
   * which costs its player nothing (RULED 2026-10-05 (b), provenFork) - the refund after a real outage was refused, the entry listed FORFEIT, and
   * the round waited for a preimage nobody can open. The Void's first mark and a late one are such a pair too, by their ids (provenTwoFirstMarks).
   */
  twoFirstMarks(roundIdBytes, entryIdBytes) {
    return this.provenEquivocation(roundIdBytes, entryIdBytes);
  }

  /**
   * A FIRST MARK THIS SIGNER NODE, UP, REFUSED (M3.3-34, one-signer node refusal) - kept only
   * when it is the player's own (the entry's session key signs it), a first mark
   * of an entry joined here, on time (a late one is FORFEIT, first-mark.js), and
   * this signer node holds no first mark of that entry (a second one is 13B's, not a
   * refusal). Anything else is not kept: a forged or conflicting mark proves no
   * refusal. Answers whether it was kept.
   */
  putRefusedFirstMark({ bytes, why }) {
    if (playerCausedRefusal(why)) return false;   // kanban #2411: the player's own doing is no refusal by an up seat
    const c = this.onTimeFirstMark(bytes);
    if (!c || this.firstMarkHeld(c.roundId, c.entryId)) return false;
    const kept = this.db.prepare('INSERT OR IGNORE INTO refused_first_marks (entry_id, round_id, mark, why, at_ms) VALUES (?, ?, ?, ?, ?)')
      .run(c.entryId, c.roundId, bytes, String(why || 'refused').slice(0, 300), this.now()).changes > 0;
    // ONE EVIDENCE RECORD PER KEPT REFUSAL, NOT ONE PER MARK OFFERED (kanban #1738, #1548, #1489): the table keeps one
    // refused first mark per entry, so only that mark is evidence here. A different on-time first mark refused after it
    // is not kept and writes no evidence_blocks row either - as keepOffered refuses without a row once its cap is full.
    // Before, every distinct signed first mark the player sent (POST /first-mark, the /play socket) wrote one more row
    // for that entry at every seat, without bound. The kept mark offered again is still recorded (under the tip now).
    const id = checkpointId(c);
    let isHeld = kept;
    if (!kept) {
      const held = this.db.prepare('SELECT mark FROM refused_first_marks WHERE entry_id = ?').get(c.entryId);
      try { isHeld = !!held && same(checkpointId(decodeCheckpoint(splitSigned(new Uint8Array(held.mark)).body)), id); } catch { isHeld = false; }
    }
    if (isHeld) this.noteEvidenceBlock(c.roundId, c.entryId, id);
    return kept;
  }

  /**
   * THE PLAYER'S OWN ON-TIME FIRST MARK of an entry joined here, decoded - or
   * null: not a signed mark, not a first mark, not an entry of a round held
   * here, not signed by the entry's session key, or past the start line (a late
   * start is FORFEIT, first-mark.js). One check for a refusal kept here and a
   * refusal another signer node shows.
   */
  onTimeFirstMark(bytes) {
    let c; let signature;
    try { const s = splitSigned(bytes); signature = s.signature; c = decodeCheckpoint(s.body); } catch { return null; }
    if (!same(c.previousHash, NO_PREVIOUS)) return null;
    const entry = this.db.prepare('SELECT round_id, contract FROM entries WHERE entry_id = ?').get(c.entryId);
    if (!entry || !same(new Uint8Array(entry.round_id), c.roundId)) return null;
    const round = this.get(c.roundId);
    if (!round) return null;
    const joined = decodeEntryContract(new Uint8Array(entry.contract));
    let ok = false;
    try { ok = verifyEd25519Strict(signature, checkpointId(c), joined.sessionPubkey); } catch { ok = false; }
    if (!ok) return null;
    let decided;
    try {
      const rc2 = decodeRoundContract(new Uint8Array(round.contract));
      const origin2 = this.startWindowOrigin(c.entryId, joined, rc2);
      decided = firstMarkOutcome({ joinTick: joined.joinTick, ...origin2,
        deadlineTicks: startDeadlineOf(rc2),
        firstMark: { tick: c.tick, previousHash: c.previousHash } });
    } catch { return null; }
    return decided.outcome ? null : c;
  }

  /** Whether a kept refusal is a stake-not-seen one and this seat saw that stake before the round's end (kanban #2527). */
  #stakeRefusalMadeGood(entryIdBytes, row) {
    if (!String(row.why || '').startsWith(STAKE_NOT_SEEN)) return false;
    const seen = this.stakeSeen(entryIdBytes);
    if (!seen || seen.seenMs === null || seen.seenMs === undefined) return false;
    try {
      const held = this.get(new Uint8Array(row.round_id));
      return !!held && BigInt(seen.seenMs) < BigInt(roundEndMs(decodeRoundContract(new Uint8Array(held.contract))));
    } catch { return false; }
  }

  /** The on-time first mark this signer node, up, refused - or null. */
  refusedFirstMark(entryIdBytes) {
    const r = this.db.prepare('SELECT * FROM refused_first_marks WHERE entry_id = ?').get(entryIdBytes);
    // A ROW AN EARLIER BUILD KEPT FOR A REFUSAL THE PLAYER CAUSED (kanban #2411) is not served, nor read, as one
    if (r && playerCausedRefusal(r.why)) return null;
    // A STAKE-NOT-SEEN REFUSAL THIS SEAT MADE GOOD IN TIME (kanban #2527, the stake-not-seen variant of #2411): it saw the
    // stake before the round's end - from the client or the relay, which hands an entry's locks on (#1598) - so the mark sent
    // again would have been taken, as an honest client sends it ("a wait, said as one"). A player who leaves out POST /lock
    // here and sends the mark only here first must not turn its walk-away into VOID that way. A stake still unseen at the
    // round's end stays the operator side's refusal (§13C, M3.3-34).
    if (r && this.#stakeRefusalMadeGood(entryIdBytes, r)) return null;
    return r ? { roundId: new Uint8Array(r.round_id), mark: new Uint8Array(r.mark), why: r.why, atMs: r.at_ms } : null;
  }

  /** §13C's no-quorum outcome for an entry, decided here once: VOID or FORFEIT. */
  putNoQuorum({ entryId, roundId, outcome, why }) {
    return this.db.prepare('INSERT OR IGNORE INTO no_quorum (entry_id, round_id, outcome, why, decided_ms) VALUES (?, ?, ?, ?, ?)')
      .run(entryId, roundId, outcome, why, this.now()).changes;
  }

  /** How this seat's last settlement pass of a round stopped (§5A.3, protocol 26, kanban #1052). `silent`: node keys hex. */
  putSettlePass({ roundId, scope, step, silent }) {
    this.db.prepare('INSERT OR REPLACE INTO settle_passes (round_id, scope, step, silent, made_ms) VALUES (?, ?, ?, ?, ?)').run(Buffer.from(roundId), String(scope), step, JSON.stringify(silent), this.now());
  }
  settlePassesOf(roundIdBytes) {
    return this.db.prepare('SELECT scope, step, silent, made_ms FROM settle_passes WHERE round_id = ?').all(Buffer.from(roundIdBytes))
      .map((r) => ({ scope: r.scope, step: r.step, silent: JSON.parse(r.silent), madeMs: r.made_ms }));
  }

  /** The no-quorum outcome this signer node decided for an entry, or null. */
  noQuorum(entryIdBytes) {
    const r = this.db.prepare('SELECT * FROM no_quorum WHERE entry_id = ?').get(entryIdBytes);
    return r ? { roundId: new Uint8Array(r.round_id), outcome: r.outcome, why: r.why, decidedMs: r.decided_ms } : null;
  }

  /** A joined player's signed name record for a round (M3.3-34). A newer one replaces it; an older one does not. */
  // `identitySig` (kanban #1278, RULED #1276): the identity's own consent, checked at the door. A newer record naming the same identity keeps the proof held;
  // a proof for the record held (not newer) is still taken
  // `held` (kanban #3054): 1 or 2 when the record was carried because f + 1 of the round's seats serve it (verify.js carryNames); a new record is not yet held
  // `replace` (kanban #3345): the carry pass's pick of f + 1 held records replaces this seat's record of that player whatever its atMs
  putLobbyName({ roundId, playerPubkey, record, signature, atMs, identitySig = null, held = null, replace = false }) {
    const had = this.db.prepare('SELECT record, identity_sig, at_ms FROM lobby_names WHERE round_id = ? AND player_pubkey = ?').get(Buffer.from(roundId), Buffer.from(playerPubkey));
    const idOf = (b) => Buffer.from(b).subarray(64, 96).toString('hex');
    const sig = identitySig ? Buffer.from(identitySig) : null;
    if (replace && had && Buffer.from(had.record).equals(Buffer.from(record))) return false;
    if (replace && had) {
      const keep = sig || (had.identity_sig && idOf(had.record) === idOf(record) ? had.identity_sig : null);
      return this.db.prepare('UPDATE lobby_names SET record = ?, signature = ?, at_ms = ?, identity_sig = ?, held = ? WHERE round_id = ? AND player_pubkey = ?')
        .run(Buffer.from(record), Buffer.from(signature), Number(atMs), keep, held === 1 || held === 2 ? held : null, Buffer.from(roundId), Buffer.from(playerPubkey)).changes > 0;
    }
    if (had && !(Number(atMs) > Number(had.at_ms))) {
      if (sig && !had.identity_sig && idOf(had.record) === idOf(record))
        return this.db.prepare('UPDATE lobby_names SET identity_sig = ? WHERE round_id = ? AND player_pubkey = ?').run(sig, Buffer.from(roundId), Buffer.from(playerPubkey)).changes > 0;
      return false;
    }
    const keep = sig || (had && had.identity_sig && idOf(had.record) === idOf(record) ? had.identity_sig : null);
    return this.db.prepare('INSERT INTO lobby_names (round_id, player_pubkey, record, signature, at_ms, identity_sig, held) VALUES (?, ?, ?, ?, ?, ?, ?) '
      + 'ON CONFLICT (round_id, player_pubkey) DO UPDATE SET record = excluded.record, signature = excluded.signature, '
      + 'at_ms = excluded.at_ms, identity_sig = excluded.identity_sig, held = excluded.held WHERE excluded.at_ms > lobby_names.at_ms')
      .run(roundId, playerPubkey, record, signature, Number(atMs), keep, held === 1 || held === 2 ? held : null).changes > 0;
  }

  /** kanban #3054: the record of that player, if it is still these bytes, is held by f + 1 seats - `held` 1 (its bytes) or 2 (with consent). */
  markLobbyNameHeld(roundIdBytes, playerPubkeyBytes, recordBytes, held) {
    return this.db.prepare('UPDATE lobby_names SET held = ? WHERE round_id = ? AND player_pubkey = ? AND record = ? AND (held IS NULL OR held < ?)')
      .run(held, Buffer.from(roundIdBytes), Buffer.from(playerPubkeyBytes), Buffer.from(recordBytes), held).changes > 0;
  }

  /**
   * READY MARKS OVER A ROUND'S NAME RECORDS (RULED #4420, kanban #4176; version 40): a seat's mark (this seat's own or a peer's, verified by
   * verify.js carryNames) with the record, its round key's signature and, for a consented mark, the identity's consent. A mark stays; a second
   * copy of one seat's mark is not kept.
   */
  putNameReady({ roundId, record, signature, identitySig = null, consented, seat, readySig }) {
    return this.db.prepare('INSERT OR IGNORE INTO lobby_name_ready (round_id, record, consented, seat, ready_sig, signature, identity_sig, seen_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(Buffer.from(roundId), Buffer.from(record), consented ? 1 : 0, Buffer.from(seat), Buffer.from(readySig), Buffer.from(signature),
        consented && identitySig ? Buffer.from(identitySig) : null, Number(this.now())).changes > 0;
  }

  /** Every READY mark held for a round: [{ record, consented, seat, readySig, signature, identitySig }], in a fixed order. */
  nameReadyMarks(roundIdBytes) {
    return this.db.prepare('SELECT record, consented, seat, ready_sig, signature, identity_sig FROM lobby_name_ready WHERE round_id = ? ORDER BY record, consented, seat')
      .all(Buffer.from(roundIdBytes)).map((r) => ({ record: new Uint8Array(r.record), consented: r.consented === 1, seat: new Uint8Array(r.seat),
        readySig: new Uint8Array(r.ready_sig), signature: new Uint8Array(r.signature), identitySig: r.identity_sig ? new Uint8Array(r.identity_sig) : null }));
  }

  /** Every name record this signer node keeps for a round, as the players signed them. */
  lobbyNames(roundIdBytes) {
    return this.db.prepare('SELECT record, signature, identity_sig, held FROM lobby_names WHERE round_id = ? ORDER BY player_pubkey')
      .all(roundIdBytes).map((r) => ({ record: new Uint8Array(r.record), signature: new Uint8Array(r.signature), ...(r.identity_sig ? { identitySig: new Uint8Array(r.identity_sig) } : {}),
        held: r.held === null || r.held === undefined ? 0 : Number(r.held) }));
  }

  /**
   * THE ROUND'S SEATED SIGNER NODES' ADDRESSES, KEPT AT SEATING TIME (kanban #735, measured 2026-10-27: seat 1, restarted inside
   * round 2927d830's objection window, read no chain view for the round for ~15 min - "reads no signer node addresses: this node has
   * no chain view for that round" - so it gathered no FINAL signature from its peers while the other five held FINAL 6 of 6). When
   * the seating certificate stands here, each seated node's endpoint off the census advert held then is written per role; the
   * roster's answer stays first, and these are read when it has none. `peers`: [{ node (hex), endpoint (ws:// or http://) }].
   * A node with no endpoint is not written (an address is not guessed at). Written again, the row is replaced.
   */
  keepRoundPeers(roundIdBytes, role, peers) {
    const put = this.db.prepare('INSERT OR REPLACE INTO round_peers (round_id, role, node, endpoint) VALUES (?, ?, ?, ?)');
    let n = 0;
    for (const p of peers || []) {
      if (!p || !p.node || !p.endpoint) continue;
      put.run(Buffer.from(roundIdBytes), String(role), String(p.node).toLowerCase(), String(p.endpoint));
      n++;
    }
    return n;
  }

  /**
   * The seated signer nodes kept for a round and role: [{ node, endpoint }], [] where none were kept. A table's later round is
   * seated by its first round's certificate (known-game.js tableAnchorOf), so it reads what was kept for that round.
   */
  roundPeers(roundIdBytes, role) {
    const read = (rid) => this.db.prepare('SELECT node, endpoint FROM round_peers WHERE round_id = ? AND role = ? ORDER BY node')
      .all(Buffer.from(rid), String(role)).map((r) => ({ node: r.node, endpoint: r.endpoint }));
    const own = read(roundIdBytes);
    if (own.length) return own;
    let anchor = null;
    try { const row = this.get(roundIdBytes); const a = row ? tableAnchorOf(decodeRoundContract(new Uint8Array(row.contract))) : null; if (a && !a.first) anchor = a.anchorId; } catch { anchor = null; }
    return anchor ? read(anchor) : [];
  }

  /** The entry's first mark as this signer node stores it (the chain's first link), or null. */
  firstMarkHeld(roundIdBytes, entryIdBytes) {
    const r = this.db.prepare('SELECT bytes FROM checkpoints WHERE round_id = ? AND entry_id = ? ORDER BY tick LIMIT 1')
      .get(roundIdBytes, entryIdBytes);
    return r ? new Uint8Array(r.bytes) : null;
  }

  /** The entry's start line - join tick + the round's start deadline - and the round's threshold. */
  /** The rounds this node has closed. */
  closedRounds() { return [...this.eachClosedRound()]; }

  /**
   * THE CLOSED ROUNDS PAGE BY PAGE (kanban #3238, measured on a copy of a fed2 seat's store, ~600,000 closed rounds): closedRounds read
   * every closed round's contract at once - one native buffer per row, all alive together, then each decoded - and a seat's start
   * (server.js, the closes short of final) took its JS heap to 1.3 GB and malloc to 1.5 GB in the first 40 s. Both fell back to ~0.15 GB
   * after, but glibc keeps the high-water of its heap (a test-host seat's [heap] was 931 MB two minutes after start, and stays). Read
   * CLOSED_PAGE rows at a time, in the order they opened, each page a new statement run (no read held open between pages).
   */
  *eachClosedRound({ page = CLOSED_PAGE } = {}) { yield* this.#closedBy('opened_ms', null, page); }

  /**
   * ONE PAGED WALK FOR BOTH (kanban #5103): the closed rounds in `column` order (opened_ms or closed_ms, then round_id), CLOSED_PAGE rows a
   * statement; with `fromMs` only those at or after it. The column is one of the two fixed names, never caller text.
   */
  *#closedBy(column, fromMs, page) {
    if (column !== 'opened_ms' && column !== 'closed_ms') throw new Error(`closedBy: bad column ${column}`);
    const from = fromMs === null ? '' : ` AND ${column} >= ?`;
    let at = null;
    for (;;) {
      const rows = at === null
        ? this.db.prepare(`SELECT round_id, contract, ${column} FROM rounds WHERE state = ?${from} ORDER BY ${column}, round_id LIMIT ?`)
          .all(...(fromMs === null ? [CLOSED, page] : [CLOSED, fromMs, page]))
        // `>= ? AND (> ? OR round_id > ?)` is "after (ms, round_id)" with a bound the index can seek: as `> ? OR (= ? AND ...)` alone each page
        // read the index from its start (kanban #5530)
        : this.db.prepare(`SELECT round_id, contract, ${column} FROM rounds WHERE state = ? AND ${column} >= ? AND (${column} > ? OR round_id > ?) `
          + `ORDER BY ${column}, round_id LIMIT ?`).all(CLOSED, at.ms, at.ms, at.roundId, page);
      if (!rows.length) return;
      const last = rows[rows.length - 1];
      at = { ms: last[column], roundId: last.round_id };
      const full = rows.length === page;
      const ids = rows.filter((r) => parses(r.contract)).map((r) => new Uint8Array(r.round_id));
      rows.length = 0;
      yield* ids;
      if (!full) return;
    }
  }

  /**
   * THE CLOSED ROUNDS THAT CLOSED AT OR AFTER `closedMs` (kanban #4784), in the order they closed (the rounds_by_state_closed index), page by
   * page as eachClosedRound: a start that kept how far its last walk got reads only the rounds closed since.
   */
  *eachClosedRoundSince(closedMs, { page = CLOSED_PAGE } = {}) { yield* this.#closedBy('closed_ms', closedMs, page); }

  /**
   * WHAT A START WALKS AGAIN, GIVEN THE LAST WALK'S MARK (kanban #4784): the rounds that walk picked, still closed here, then every round closed
   * at or after its closedBefore (eachClosedRoundSince); a round may come twice - the walker skips the second.
   */
  *closedToResume({ closedBefore, picked = [] }) {
    for (const h of picked) {
      if (!/^[0-9a-f]{64}$/.test(String(h))) continue;
      const rid = fromHex(h), r = this.db.prepare('SELECT state FROM rounds WHERE round_id = ?').get(rid);
      if (r && r.state === CLOSED) yield rid;
    }
    yield* this.eachClosedRoundSince(closedBefore);
  }

  /** A mark a start kept of one of its passes (kanban #4784), parsed; null when none is kept or it does not parse. */
  startMark(name) {
    try { const r = this.db.prepare('SELECT value FROM start_marks WHERE name = ?').get(String(name)); return r ? JSON.parse(r.value) : null; } catch { return null; }
  }

  putStartMark(name, value) {
    this.db.prepare('INSERT OR REPLACE INTO start_marks (name, value) VALUES (?, ?)').run(String(name), JSON.stringify(value));
  }

  /** Where this signer node's close of a run stands (M3.3-34), kept across a restart. */
  putCloseHold({ roundId, entryId, state, attempts, sinceMs, lastWhy = null, signedMs = null }) {
    this.db.prepare('INSERT OR REPLACE INTO close_holds (round_id, entry_id, state, attempts, since_ms, last_why, signed_ms) '
      + 'VALUES (?, ?, ?, ?, ?, ?, ?)').run(roundId, entryId, state, attempts, sinceMs, lastWhy, signedMs);
  }

  /**
   * FORGET CLOSE STATES THAT ENDED LONG AGO (kanban #4804): a run that was SIGNED, or decided VOID/FORFEIT, before `beforeMs`
   * (its signedMs, else its sinceMs) is deleted - a HOLDING run is never. Answers how many rows went.
   */
  pruneCloseHolds(beforeMs) {
    return this.db.prepare("DELETE FROM close_holds WHERE state != 'HOLDING' AND COALESCE(signed_ms, since_ms) < ?").run(Number(beforeMs)).changes;
  }

  /** Every kept close state. */
  closeHolds() {
    return this.db.prepare('SELECT * FROM close_holds').all().map((r) => ({ roundId: new Uint8Array(r.round_id),
      entryId: new Uint8Array(r.entry_id), state: r.state, attempts: r.attempts, sinceMs: r.since_ms,
      lastWhy: r.last_why, signedMs: r.signed_ms }));
  }

  /** Keep the beacon this signer node's chain named for a round: the block, its height, its time. */
  // THE SAME BEACON AGAIN WRITES NOTHING (kanban #786, measured 2026-10-30 03:2xZ on second-host seat 3: 136 INSERT OR REPLACE a minute - the seat
  // keeps which beacons it wrote only in memory, so after each restart every held round's beacon was replaced by the same row): a row
  // that already says this block, height and time is left as it is. Answers whether anything was written.
  putBeacon(roundIdBytes, { hash, height, timeMs }) {
    // THE ONE IT REPLACES IS KEPT BESIDE IT (kanban #6143), read by a close whose run does not reproduce its receipted marks (verify.js #worldOf)
    const had = this.beaconOf(roundIdBytes);
    if (had && toHex(had.hash) !== toHex(hash)) this.db.prepare('INSERT OR IGNORE INTO round_beacons_left (round_id, hash, height, time_ms) VALUES (?, ?, ?, ?)')
      .run(roundIdBytes, had.hash, had.height, Number(had.timeMs));
    return this.db.prepare('INSERT INTO round_beacons (round_id, hash, height, time_ms) VALUES (?, ?, ?, ?) '
      + 'ON CONFLICT (round_id) DO UPDATE SET hash = excluded.hash, height = excluded.height, time_ms = excluded.time_ms '
      + 'WHERE round_beacons.hash IS NOT excluded.hash OR round_beacons.height IS NOT excluded.height OR round_beacons.time_ms IS NOT excluded.time_ms')
      .run(roundIdBytes, hash, height, Number(timeMs)).changes > 0;
  }

  /** The hashes of the beacons this seat named for a round before the one it names now, the newest block first (kanban #6143): none but after a reorg. */
  beaconsLeft(roundIdBytes, nowHash) {
    return this.db.prepare('SELECT hash FROM round_beacons_left WHERE round_id = ? AND hash IS NOT ? ORDER BY height DESC, hash LIMIT 4')
      .all(roundIdBytes, nowHash).map((r) => new Uint8Array(r.hash));
  }

  /** The beacon kept for a round, or nothing. */
  beaconOf(roundIdBytes) {
    const r = this.db.prepare('SELECT * FROM round_beacons WHERE round_id = ?').get(roundIdBytes);
    return r ? { hash: new Uint8Array(r.hash), height: r.height, timeMs: BigInt(r.time_ms) } : undefined;
  }

  /** The checkpoint ids this node holds for an entry, in tick order. */
  markIds(roundIdBytes, entryIdBytes) {
    return this.db.prepare('SELECT checkpoint_id FROM checkpoints WHERE round_id = ? AND entry_id = ? ORDER BY tick')
      .all(roundIdBytes, entryIdBytes).map((r) => new Uint8Array(r.checkpoint_id));
  }

  startLine(roundIdBytes, entryIdBytes) {
    const row = this.get(roundIdBytes);
    const e = this.db.prepare('SELECT contract FROM entries WHERE entry_id = ?').get(entryIdBytes);
    if (!row || !e) return null;
    const contract = decodeRoundContract(new Uint8Array(row.contract));
    return { lastTick: decodeEntryContract(new Uint8Array(e.contract)).joinTick + startDeadlineOf(contract),
      needed: receiptsNeeded(contract.gameVerifySlots), closed: row.state === CLOSED };
  }

  /** A mark the entry's own session key signed: decoded, or a throw. Checks nothing else. */
  playerSigned(bytes) {
    const { body, signature } = splitSigned(bytes);
    const c = decodeCheckpoint(body);
    const e = this.db.prepare('SELECT contract FROM entries WHERE entry_id = ?').get(c.entryId);
    if (!e) throw new Error('no such entry');
    let ok = false;
    try { ok = verifyEd25519Strict(signature, checkpointId(c), decodeEntryContract(new Uint8Array(e.contract)).sessionPubkey); } catch { ok = false; }
    if (!ok) throw new Error('that mark is not signed by the entry\'s session key');
    return c;
  }

  /** Is this a joined member's signed receipt of that mark? Stores nothing. */
  receiptVerifies(bytes, checkpointIdBytes, roundIdBytes) {
    try {
      const { body, signature } = splitSignedReceipt(bytes);
      const r = decodeCheckpointReceipt(body);
      if (!same(r.checkpointId, checkpointIdBytes)) return false;
      if (!this.signerNodes(roundIdBytes).some((n) => same(n, r.nodePubkey))) return false;
      return verifyNode(signature, receiptId(r), r.nodePubkey);
    } catch { return false; }
  }

  // `signers` (protocol 27, kanban #1044 B1): the seat indices a named forfeit names; `claimPk` then their KeyAgg (02 || x)
  putForfeit({ entryId, roundId, message, signature, claimPk, signers = null }) {
    // on the disk before the forfeit is handed on (kanban #4948)
    durably(this.db, () => this.db.prepare('INSERT OR IGNORE INTO forfeits (entry_id, round_id, message, signature, claim_pk, made_ms, signers) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(Buffer.from(entryId), Buffer.from(roundId), Buffer.from(message), Buffer.from(signature), Buffer.from(claimPk), this.now(), signers ? JSON.stringify(signers) : null));
  }

  /** A round's retry row (kanban #1186): { state, tries, nextAtHeight, why } or null. */
  settleRetry(roundIdBytes, scope = '') {
    const r = this.db.prepare('SELECT state, tries, next_at_height, why FROM settle_retries WHERE round_id = ? AND scope = ?').get(Buffer.from(roundIdBytes), String(scope));
    return r ? { state: r.state, tries: Number(r.tries), nextAtHeight: r.next_at_height === null ? null : Number(r.next_at_height), why: r.why } : null;
  }

  /** A retry row moved, compare-and-set on the state it was read in (`from`: null for none): true if it moved. */
  putSettleRetry({ roundId, scope = '', from = null, state, tries, nextAtHeight = null, why }) {
    const args = [String(state), Number(tries), nextAtHeight === null ? null : Number(nextAtHeight), String(why), this.now()];
    if (from === null)
      return this.db.prepare('INSERT OR IGNORE INTO settle_retries (state, tries, next_at_height, why, updated_ms, round_id, scope) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(...args, Buffer.from(roundId), String(scope)).changes > 0;
    return this.db.prepare('UPDATE settle_retries SET state = ?, tries = ?, next_at_height = ?, why = ?, updated_ms = ? WHERE round_id = ? AND scope = ? AND state = ?')
      .run(...args, Buffer.from(roundId), String(scope), String(from)).changes > 0;
  }

  /** The highest expiration (block height) of the round's stake locks this seat verified, or null with none (kanban #1186). */
  lastLockExpiration(roundIdBytes) {
    let most = null;
    for (const r of this.db.prepare('SELECT fields FROM stake_locks WHERE round_id = ?').all(Buffer.from(roundIdBytes))) {
      let e;
      try { e = Number(JSON.parse(r.fields).expiration); } catch { return null; }
      if (!Number.isSafeInteger(e)) return null;
      most = most === null ? e : Math.max(most, e);
    }
    return most;
  }

  /** What this seat committed a lock to (kanban #1184): { state, roundId, txid, why } or null. */
  lockFate(outpoint) {
    const r = this.db.prepare('SELECT round_id, state, txid, why FROM lock_fates WHERE outpoint = ?').get(String(outpoint));
    return r ? { state: r.state, roundId: new Uint8Array(r.round_id), txid: r.txid, why: r.why } : null;
  }

  /**
   * A lock's fate, written once (kanban #1184): true if this row is now the one held, i.e. it was written or it was already this state.
   * ALWAYS A WRITE-AHEAD RECORD (kanban #4948): every caller writes it before the ack, share or forfeit leaves this seat (forfeit.js
   * LOCK_FATE), so it commits at FULL - a CLAIMING row lost to a power loss let a forfeit of the same lock be signed.
   */
  putLockFate({ outpoint, roundId, state, txid = null, why }) {
    transact(this.db, () => this.db.prepare('INSERT OR IGNORE INTO lock_fates (outpoint, round_id, state, txid, why, made_ms) VALUES (?, ?, ?, ?, ?, ?)')
      .run(String(outpoint), Buffer.from(roundId), String(state), txid === null ? null : String(txid), String(why), this.now()), { durable: true });
    const held = this.lockFate(outpoint);
    return !!held && held.state === state;
  }

  /** Has this seat committed a lock of the round to a settlement that claims it (kanban #7533)? Written before any share leaves it. */
  locksClaimed(roundIdBytes) {
    return !!this.db.prepare("SELECT 1 FROM lock_fates WHERE round_id = ? AND state = 'CLAIMING' LIMIT 1").get(Buffer.from(roundIdBytes));
  }

  /**
   * EVERY OUTPOINT A SETTLEMENT OF THE ROUND CLAIMS, AS THIS SEAT KEPT IT (kanban #1184): the round's moves, every txid it signed or was handed
   * (lock_settlement_txids) and every federation's and late entry's (scoped_settlement_txids). A Set of "txid:idx".
   */
  claimedOutpointsOf(roundIdBytes) {
    const rid = Buffer.from(roundIdBytes);
    const out = new Set();
    const add = (claims) => { try { for (const c of JSON.parse(claims)) out.add(String(c)); } catch { /* a row with no claims list claims nothing */ } };
    for (const r of this.db.prepare('SELECT claims FROM lock_settlement_moves WHERE round_id = ?').all(rid)) add(r.claims);
    for (const r of this.db.prepare('SELECT claims FROM lock_settlement_txids WHERE round_id = ?').all(rid)) add(r.claims);
    for (const r of this.db.prepare('SELECT claims FROM scoped_settlement_txids WHERE round_id = ?').all(rid)) add(r.claims);
    return out;
  }

  forfeit(entryIdBytes) {
    const r = this.db.prepare('SELECT message, signature, claim_pk, made_ms, signers FROM forfeits WHERE entry_id = ?').get(Buffer.from(entryIdBytes));
    return r ? { message: new Uint8Array(r.message), signature: new Uint8Array(r.signature), claimPk: new Uint8Array(r.claim_pk), madeMs: Number(r.made_ms),
      ...(r.signers ? { signers: JSON.parse(r.signers) } : {}) } : null;
  }

  /** A fee lock this signer node verified (Pick A): the handed contract (JSON), its id, its outpoint. `atMs`: its door's time, as putStakeLock's (kanban #1805). */
  putFeeLock({ entryId, roundId, outpoint, fields, contractId, atMs }) {
    // a lock handed again keeps its first time (kanban #1805): a page re-handing a held lock after the close does not move it past the close
    const at = lockDoorMs(atMs, this.now());
    this.db.prepare('INSERT OR REPLACE INTO fee_locks (entry_id, round_id, outpoint, fields, contract_id, verified_ms) VALUES (?, ?, ?, ?, ?, '
      + 'MIN(?, COALESCE((SELECT verified_ms FROM fee_locks WHERE entry_id = ?), ?)))')
      .run(Buffer.from(entryId), Buffer.from(roundId), `${Buffer.from(outpoint.txid).toString('hex')}:${outpoint.outIdx}`,
        JSON.stringify(fields), contractId, at, Buffer.from(entryId), at);
  }

  feeLock(entryIdBytes) {
    const r = this.db.prepare('SELECT outpoint, fields, contract_id, verified_ms FROM fee_locks WHERE entry_id = ?').get(Buffer.from(entryIdBytes));
    return r ? { outpoint: r.outpoint, fields: JSON.parse(r.fields), contractId: r.contract_id, verifiedMs: Number(r.verified_ms) } : null;
  }

  /**
   * AN ENTRY'S LOCKS YIELD TO ANOTHER ENTRY OF ITS PLAYER KEY (kanban #2477, state audit 2026-11-12 sm1-entry-4): the one-key rule (#1215) kept the
   * entry whose lock came first at each seat, so two entries of one key whose locks crossed were staked one at one seat and the other at another,
   * and the round's settlement never formed. The key's entry is now the one with the lowest entry id among those whose locks the seat verified
   * (stake-lock-signer-node.js keyHolderYields); a seat that took the other one first lets it go here: its stake lock, fee lock, stake seen and
   * donation rows, in one transaction. Only while nothing was built on it yet: no lock fate of its locks, no settlement of the round, no result of
   * the entry signed here and no forfeit of it - otherwise false and nothing is changed (the later lock is then refused, as before).
   */
  /**
   * A STAKE A RUN WAS PLAYED ON (kanban #3223, state audit 2026-11-12 sm1-entry-2): yieldEntryLocks read lock fates, a settlement, a forfeit and
   * this seat's own result, not the run - so a lower entry of the same player key (a second device on the seed, a reload that PLAYs again, or
   * anyone dealing a handout under the player's public key with a lock to his refund key) took the stake of a run every seat had already seen
   * staked and receipted: the played run was unstaked at every seat, left out of the settlement, and its lock had no early return. A stake is
   * built on once it is seen here and a mark of its run holds a receipt (any committee member's - receipts travel to every seat, so the seats
   * read this alike, unlike this seat's own result): such an entry keeps the key, and the lower entry's lock is refused as before #2477.
   */
  // `peerStakedLower` (kanban #3369): a seat of the round holds the LOWER entry of this player key staked - see yieldEntryLocks
  stakePlayedOn(entryIdBytes, { peerStakedLower = false } = {}) {
    const eid = Buffer.from(entryIdBytes);
    if (!this.db.prepare('SELECT 1 FROM stake_seen WHERE entry_id = ?').get(eid)) return false;
    // A ROUND WITH NO RECEIPTS EVER (kanban #3320, audit entry r3-1, gap in #3223): a head-to-head entry (its move committed) and a market pick play
    // no marks, so no receipt ever held for them and a stranger's lower entry under the player's public key unstaked him at every seat up to the
    // close. In such a round a stake seen here is built on: it keeps the key, the lower entry's lock is refused as before #2477.
    const r = this.db.prepare('SELECT round_id FROM entries WHERE entry_id = ?').get(eid);
    // CROSSED LOCKS OF ONE KEY STILL MEET (kanban #3369, audit entry a6-3-1, the #2477 split brought back by #3320): two entries of one key whose
    // locks crossed (a reload mid-join, two devices) were staked one at one seat and the other at the other for good. When another seat of the
    // round answers that it holds the lower entry staked (GET /lock-namer `staked`), the lower one is the key's at this seat too, as #2477 wants;
    // a stranger's lower entry that no seat staked still takes nothing (#3320)
    if (r && this.#neverReceipted(r.round_id) && !peerStakedLower) return true;
    return !!this.db.prepare('SELECT 1 FROM entries e JOIN checkpoints c ON c.round_id = e.round_id AND c.entry_id = e.entry_id '
      + 'JOIN receipts r ON r.checkpoint_id = c.checkpoint_id WHERE e.entry_id = ? LIMIT 1').get(eid);
  }

  /**
   * AN ORDER IN A BATCH IS BUILT ON (kanban #3319, audit entry r3-2, gap in #2477/#3223): an order of a book plays no run, so stakePlayedOn never
   * held for it - a lower order of the same player key, its lock handed after the outcome was attested, let a filled losing order's locks go at
   * every seat, and the book's settlement never formed (the loser's stake back at expiry). An order this seat holds in a batch (certified, or
   * signed here and not yet declined) is built on: it keeps the key, the lower entry's lock is refused as before #2477.
   */
  orderInBatch(entryIdBytes) {
    try { return !!this.db.prepare('SELECT 1 FROM market_orders WHERE order_id = ? AND batch IS NOT NULL').get(Buffer.from(entryIdBytes).toString('hex')); }
    catch { return false; }   // a store with no order book
  }

  /** Is the entry's round being settled here, or did this seat sign its result? Then its locks stay (asked before a lock is let go, and as it is: kanban #7903). */
  entryBuiltOn(entryIdBytes, roundIdBytes) {
    const eid = Buffer.from(entryIdBytes), rid = Buffer.from(roundIdBytes);
    return !!this.db.prepare('SELECT 1 FROM lock_settlements WHERE round_id = ?').get(rid)
      || !!(this.identity && this.hasResult(rid, eid, Buffer.from(this.pubkey)));
  }

  yieldEntryLocks(entryIdBytes, roundIdBytes, { peerStakedLower = false } = {}) {
    const eid = Buffer.from(entryIdBytes), rid = Buffer.from(roundIdBytes);
    const outs = [this.stakeLock(eid), this.feeLock(eid)].filter(Boolean).map((l) => String(l.outpoint));
    if (outs.some((o) => this.lockFate(o))) return false;
    if (this.entryBuiltOn(eid, rid)) return false;
    if (this.db.prepare('SELECT 1 FROM forfeits WHERE entry_id = ?').get(eid)) return false;
    if (this.stakePlayedOn(eid, { peerStakedLower })) return false;
    if (this.orderInBatch(eid)) return false;   // kanban #3319
    transact(this.db, () => {
      for (const t of ['stake_seen', 'stake_seen_tick', 'stake_locks', 'fee_locks', 'donation_outputs'])
        this.db.prepare(`DELETE FROM ${t} WHERE entry_id = ?`).run(eid);
    });
    return true;
  }

  /** The round's one settlement of its losers' locks (W4): its intent, then where it stands. */
  putLockSettlement({ roundId, txid, message, signature, state, why }) {
    // A SUBMITTING ROW IS ON THE DISK BEFORE ITS SUBMIT (kanban #1243)
    const write = () => this.db.prepare('INSERT OR REPLACE INTO lock_settlements (round_id, txid, message, signature, state, why, made_ms) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(Buffer.from(roundId), String(txid), Buffer.from(message), Buffer.from(signature), state, why, this.now());
    const done = state === 'SUBMITTING' ? durably(this.db, write) : write();
    // ACCEPTED ON A TXID OF THE HISTORY CARRIES THAT TXID'S MOVES (kanban #1249, audit 2 SETTLEMENT-1): a row made ACCEPTED on another seat's landed
    // transaction (recordSubmit, the kept pass, recover) kept the moves of this seat's own txid - its claims, its payouts - so the own-claim guard,
    // the sends, the index of the landed outputs and the late splits all read a transaction that never landed
    if (state === 'ACCEPTED') {
      const m = this.lockSettlementMoves(roundId);
      if (!m || m.txid !== String(txid)) {
        const h = typeof this.settlementTxidsOf === 'function' ? this.settlementTxidsOf(roundId).find((x) => x.txid === String(txid)) : null;
        if (h && Array.isArray(h.claims)) this.#movesFromHistory(roundId, h);
      }
    }
    return done;
  }

  lockSettlement(roundIdBytes) {
    const r = this.db.prepare('SELECT txid, message, signature, state, why, made_ms FROM lock_settlements WHERE round_id = ?').get(Buffer.from(roundIdBytes));
    return r ? { txid: r.txid, message: new Uint8Array(r.message), signature: new Uint8Array(r.signature), state: r.state, why: r.why, madeMs: Number(r.made_ms) } : null;
  }

  /** The acks a settlement's signing stood on, and their table (kanban #1040). The row with the most acks stands: a retry never shortens it. */
  putSettlementAcks({ roundId, scope, txid, tableId, table, acks }) {
    const held = this.db.prepare('SELECT length(acks) AS n FROM settlement_acks WHERE round_id = ? AND scope = ? AND txid = ?').get(Buffer.from(roundId), scope, String(txid));
    if (held && Number(held.n) >= acks.length) return;
    // on the disk before this seat's share stands on them (kanban #4948)
    durably(this.db, () => this.db.prepare('INSERT OR REPLACE INTO settlement_acks (round_id, scope, txid, table_id, tbl, acks, made_ms) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(Buffer.from(roundId), scope, String(txid), Buffer.from(tableId), Buffer.from(table), Buffer.from(acks), this.now()));
  }

  /** The rounds this seat took an entry of since `sinceMs` (kanban #1044 B1: read again for a named claim's offence, acked or not). */
  entryRoundsSince(sinceMs) {
    return this.db.prepare('SELECT DISTINCT round_id FROM entries WHERE joined_ms >= ?').all(sinceMs).map((r) => new Uint8Array(r.round_id));
  }

  /** The rounds this seat kept acks of a settlement for since `sinceMs` (kanban #1044 B1: read again for a named claim's offence). */
  ackedRoundsSince(sinceMs) {
    return this.db.prepare('SELECT DISTINCT round_id FROM settlement_acks WHERE made_ms >= ?').all(sinceMs).map((r) => new Uint8Array(r.round_id));
  }

  settlementAcksOf(roundIdBytes, scope = null) {
    const rows = scope === null
      ? this.db.prepare('SELECT scope, txid, table_id, tbl, acks, made_ms FROM settlement_acks WHERE round_id = ? ORDER BY made_ms, txid').all(Buffer.from(roundIdBytes))
      : this.db.prepare('SELECT scope, txid, table_id, tbl, acks, made_ms FROM settlement_acks WHERE round_id = ? AND scope = ? ORDER BY made_ms, txid').all(Buffer.from(roundIdBytes), scope);
    return rows.map((r) => ({ scope: r.scope, txid: r.txid, tableId: new Uint8Array(r.table_id), table: new Uint8Array(r.tbl), acks: new Uint8Array(r.acks), madeMs: Number(r.made_ms) }));
  }

  /** One federation's settlement of a round that takes any federation (2026.0.3): the same row as a round's own. */
  putFedLockSettlement({ roundId, federation, txid, message, signature, state, why }) {
    // A SUBMITTING ROW IS ON THE DISK BEFORE ITS SUBMIT (kanban #1243)
    const write = () => this.db.prepare('INSERT OR REPLACE INTO fed_lock_settlements (round_id, federation_id, txid, message, signature, state, why, made_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(Buffer.from(roundId), String(federation).toLowerCase(), String(txid), Buffer.from(message), Buffer.from(signature), state, why, this.now());
    return state === 'SUBMITTING' ? durably(this.db, write) : write();
  }

  fedLockSettlement(roundIdBytes, federation) {
    const r = this.db.prepare('SELECT txid, message, signature, state, why, made_ms FROM fed_lock_settlements WHERE round_id = ? AND federation_id = ?')
      .get(Buffer.from(roundIdBytes), String(federation).toLowerCase());
    return r ? { federation: String(federation).toLowerCase(), txid: r.txid, message: new Uint8Array(r.message), signature: new Uint8Array(r.signature), state: r.state, why: r.why, madeMs: Number(r.made_ms) } : null;
  }

  /**
   * WHERE A ROUND'S SETTLEMENT STANDS, in one federation or in several (2026.0.3 step 6): the one row's state; for a round
   * that takes any federation ACCEPTED once every federation's transaction is, SUBMITTING while one is not; null with none.
   */
  settlementState(roundIdBytes) {
    const one = this.lockSettlement(roundIdBytes);
    if (one) return one.state;
    const feds = this.fedLockSettlementsOf(roundIdBytes);
    if (!feds.length) return null;
    // EVERY FEDERATION OF THE SPLIT, NOT ONLY THE ROWS THERE ARE (kanban #1576): a federation the split names with no row yet (its part never built) keeps it SUBMITTING
    const accepted = new Set(feds.filter((r) => r.state === 'ACCEPTED').map((r) => r.federation));
    // NO SPLIT KEPT AT ALL (kanban #2352, #1489 a44-refute-88-s2-1): a store from the build before #1576/#1838 holds federation rows and no split -
    // a federation never reached has no row there, so its rows alone cannot say the round is settled. It is SUBMITTING until a settlement
    // pass keeps the split (#settleFederations writes it from the plan before anything is signed)
    const split = this.fedLockSplitOf(roundIdBytes);
    return split.length && feds.every((r) => r.state === 'ACCEPTED') && split.every((f) => accepted.has(f)) ? 'ACCEPTED' : 'SUBMITTING';
  }

  /**
   * THE FEDERATIONS A ROUND'S SPLIT NAMES (kanban #1576), kept before anything is signed: the round is settled only once each holds an ACCEPTED row.
   * Never removed; a federation already kept is kept once.
   */
  putFedLockSplit(roundIdBytes, federations) {
    const have = new Set(this.fedLockSplitOf(roundIdBytes));
    const fresh = [...new Set(federations.map((f) => String(f).toLowerCase()))].filter((f) => !have.has(f));
    if (!fresh.length) return;
    const put = this.db.prepare('INSERT OR IGNORE INTO fed_lock_split (round_id, federation_id) VALUES (?, ?)');
    transact(this.db, () => { for (const f of fresh) put.run(Buffer.from(roundIdBytes), f); }, { durable: true });   // one commit (kanban #4932)
  }

  fedLockSplitOf(roundIdBytes) {
    return this.db.prepare('SELECT federation_id FROM fed_lock_split WHERE round_id = ? ORDER BY federation_id').all(Buffer.from(roundIdBytes)).map((r) => r.federation_id);
  }

  /** A series' proven publication fee (§5A.5): kept once; { txid, feeSats } or null. */
  // `replace` (kanban #4188): the publication this seat's chain now confirms first takes the place of one a reorg took back
  putSeriesPublication(seriesIdBytes, { txid, feeSats, tx = null, parents = null, replace = false }) {
    const how = replace ? 'INSERT OR REPLACE' : 'INSERT OR IGNORE';
    transact(this.db, () => {   // the publication and its proof in one commit (kanban #4932)
      if (replace) this.db.prepare('DELETE FROM series_publication_proofs WHERE series_id = ?').run(Buffer.from(seriesIdBytes));
      this.db.prepare(`${how} INTO series_publications (series_id, txid, fee_sats) VALUES (?, ?, ?)`).run(Buffer.from(seriesIdBytes), String(txid), String(feeSats));
      // THE PROOF KEPT TOO (kanban #2638): what another seat of the round pulls and checks itself - hex, the parents a JSON list
      if (typeof tx === 'string' && Array.isArray(parents))
        this.db.prepare(`${how} INTO series_publication_proofs (series_id, tx, parents) VALUES (?, ?, ?)`).run(Buffer.from(seriesIdBytes), tx, JSON.stringify(parents));
    });
  }

  /** A series' kept publication proof (kanban #2638): { tx, parents } hex, or null - a row kept before the proof was kept has none. */
  seriesPublicationProof(seriesIdBytes) {
    const r = this.db.prepare('SELECT tx, parents FROM series_publication_proofs WHERE series_id = ?').get(Buffer.from(seriesIdBytes));
    return r ? { tx: r.tx, parents: JSON.parse(r.parents) } : null;
  }

  /**
   * A VERSION-40 SERIES' SIGNED PUBLICATION PROOF (kanban #4284, ruling #4447): kept once a caller checked the creator's signature over
   * (series id, txid); at most 16 per series (only its creator can sign one, each for a transaction carrying its payload).
   */
  putSeriesPublicationSig(seriesIdBytes, txidHex, sig) {
    const sid = Buffer.from(seriesIdBytes);
    if (this.db.prepare('SELECT COUNT(*) AS n FROM series_publication_sigs WHERE series_id = ?').get(sid).n >= 16) return false;
    this.db.prepare('INSERT OR IGNORE INTO series_publication_sigs (series_id, txid, sig) VALUES (?, ?, ?)').run(sid, String(txidHex).toLowerCase(), Buffer.from(sig));
    return true;
  }
  seriesPublicationSigOf(seriesIdBytes, txidHex) {
    const r = this.db.prepare('SELECT sig FROM series_publication_sigs WHERE series_id = ? AND txid = ?').get(Buffer.from(seriesIdBytes), String(txidHex).toLowerCase());
    return r ? new Uint8Array(r.sig) : null;
  }
  seriesPublicationSigs(seriesIdBytes) {
    return this.db.prepare('SELECT txid, sig FROM series_publication_sigs WHERE series_id = ? ORDER BY txid').all(Buffer.from(seriesIdBytes)).map((r) => ({ txid: r.txid, sig: new Uint8Array(r.sig) }));
  }
  /** What findSeriesPublication's `signed` is for `contract` (series.js seriesPublicationSigned): null below 40 - the first carrier stands. */
  seriesPublicationRule(contract) {
    if (!seriesPublicationSigned(contract) || !(contract.seriesId instanceof Uint8Array)) return null;
    const sid = contract.seriesId;
    return (txidHex) => !!this.seriesPublicationSigOf(sid, txidHex);
  }

  seriesPublication(seriesIdBytes) {
    const r = this.db.prepare('SELECT txid, fee_sats FROM series_publications WHERE series_id = ?').get(Buffer.from(seriesIdBytes));
    return r ? { txid: r.txid, feeSats: BigInt(r.fee_sats) } : null;
  }

  /** A round's creator signature (§6): kept once, the first that stood; 64 bytes or null. */
  putCreatorSignature(roundIdBytes, signature) {
    this.db.prepare('INSERT OR IGNORE INTO round_creators (round_id, signature) VALUES (?, ?)').run(Buffer.from(roundIdBytes), Buffer.from(signature));
  }

  creatorSignature(roundIdBytes) {
    const r = this.db.prepare('SELECT signature FROM round_creators WHERE round_id = ?').get(Buffer.from(roundIdBytes));
    return r ? new Uint8Array(r.signature) : null;
  }

  /** Every federation's settlement row of a round (2026.0.3), in federation id order. */
  fedLockSettlementsOf(roundIdBytes) {
    return this.db.prepare('SELECT federation_id, txid, state, why, made_ms FROM fed_lock_settlements WHERE round_id = ? ORDER BY federation_id').all(Buffer.from(roundIdBytes))
      .map((r) => ({ federation: r.federation_id, txid: r.txid, state: r.state, why: r.why, madeMs: Number(r.made_ms) }));
  }

  /** Every round whose lock settlement this signer node holds in `state` (W6: SUBMITTING, asked again at start). */
  lockSettlementsIn(state) {
    return this.db.prepare('SELECT round_id FROM lock_settlements WHERE state = ? ORDER BY made_ms').all(state)
      .map((r) => new Uint8Array(r.round_id));
  }

  /**
   * THE CLOSED ROUNDS WITH A STAKE LOCK AND NO ACCEPTED SETTLEMENT HERE, closed between two times (kanban #803): what a settlement's
   * retry reads. A round that takes any federation counts until every row it holds is ACCEPTED, and every federation its split names
   * holds one (kanban #1576: a federation whose part was never built has no row and kept the round off this list).
   */
  closedLockRoundsUnsettled(fromMs, toMs) {
    // FROM THE LOCKS, NEVER FROM THE ROUNDS (kanban #927, measured 2026-11-01): left to choose, SQLite walked all 122,591 rounds with their contracts and held a seat's loop for 398 s, every minute. There are 4,736 locks
    return this.db.prepare(`SELECT r.round_id FROM (SELECT DISTINCT round_id FROM stake_locks) s CROSS JOIN rounds r ON r.round_id = s.round_id
      WHERE r.state = ? AND r.closed_ms >= ? AND r.closed_ms < ?
        AND NOT EXISTS (SELECT 1 FROM lock_settlements l WHERE l.round_id = r.round_id AND l.state = 'ACCEPTED')
        AND NOT EXISTS (SELECT 1 FROM settle_retries t WHERE t.round_id = r.round_id AND t.scope = '' AND t.state IN ('SETTLED', 'EXPIRED'))
        AND NOT (EXISTS (SELECT 1 FROM fed_lock_settlements f WHERE f.round_id = r.round_id)
          AND NOT EXISTS (SELECT 1 FROM fed_lock_settlements f WHERE f.round_id = r.round_id AND f.state <> 'ACCEPTED')
          AND EXISTS (SELECT 1 FROM fed_lock_split p WHERE p.round_id = r.round_id)   -- kanban #2352: no split kept (an old build's store): asked again
          AND NOT EXISTS (SELECT 1 FROM fed_lock_split p WHERE p.round_id = r.round_id AND NOT EXISTS
            (SELECT 1 FROM fed_lock_settlements f WHERE f.round_id = p.round_id AND f.federation_id = p.federation_id AND f.state = 'ACCEPTED')))`)
      .all(CLOSED, fromMs, toMs).map((r) => new Uint8Array(r.round_id));
  }

  /**
   * THE LANDED TXID'S MOVES AND ITS WINNERS' SHARES TOGETHER (kanban #2277, state audit 2026-11-12 sm9-settle-1): #1249 put back only the moves, so a row
   * made ACCEPTED on another txid of the history (the other asker's T0, after this seat's own rebuild T1 was kept while the row was SUBMITTING) kept T1's
   * stakeShares, and every late loser's stake was split by a transaction that never landed - another late settlement than the seats that kept T0's.
   * The history keeps each txid's shares now; a txid kept before it has none, and the round's shares are then marked unknown, to be derived from this
   * seat's own plan when the payout count matches (lateMessage, as #1240 does), never read from the other txid.
   */
  #movesFromHistory(roundId, h) {
    this.putLockSettlementMoves({ roundId, txid: h.txid, claims: h.claims, payouts: h.payouts });
    if (Array.isArray(h.shares)) this.putLockSettlementShares(roundId, h.shares);
    else if (this.db.prepare('SELECT 1 FROM lock_settlement_shares WHERE round_id = ?').get(Buffer.from(roundId)))
      this.db.prepare("UPDATE lock_settlement_shares SET shares = 'null' WHERE round_id = ?").run(Buffer.from(roundId));
  }

  /** What the signed settlement moves (W6): its claimed outpoints ("txid:idx") and its payout count. */
  putLockSettlementMoves({ roundId, txid, claims, payouts }) {
    this.db.prepare('INSERT OR REPLACE INTO lock_settlement_moves (round_id, txid, claims, payouts) VALUES (?, ?, ?, ?)')
      .run(Buffer.from(roundId), String(txid), JSON.stringify(claims), Number(payouts));
  }

  /** A settlement txid of the round (kanban #1171): kept once with what it moves; its signature filled in when it is known. */
  putSettlementTxid({ roundId, txid, message, signature = null, claims = null, payouts = null, shares = null }) {
    const had = this.db.prepare('SELECT 1 FROM lock_settlement_txids WHERE round_id = ? AND txid = ?').get(Buffer.from(roundId), String(txid));
    // AND THE WINNERS' SHARES IT PAYS (kanban #2277): what a row made ACCEPTED on this txid splits a late stake by
    const sharesJson = Array.isArray(shares) ? sharesToJson(shares) : null;
    if (!had) {
      if (claims === null || payouts === null) return;
      this.db.prepare('INSERT INTO lock_settlement_txids (round_id, txid, message, signature, claims, payouts, made_ms, shares) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(Buffer.from(roundId), String(txid), Buffer.from(message || new Uint8Array(0)), Buffer.from(signature || new Uint8Array(0)), JSON.stringify(claims), Number(payouts), this.now(), sharesJson);
    } else {
      if (signature && signature.length)
        this.db.prepare('UPDATE lock_settlement_txids SET signature = ? WHERE round_id = ? AND txid = ? AND length(signature) = 0').run(Buffer.from(signature), Buffer.from(roundId), String(txid));
      if (sharesJson !== null)
        this.db.prepare('UPDATE lock_settlement_txids SET shares = ? WHERE round_id = ? AND txid = ? AND shares IS NULL').run(sharesJson, Buffer.from(roundId), String(txid));
    }
  }

  /**
   * ROWS MADE ACCEPTED ON A HISTORY TXID BEFORE #1249 KEEP ANOTHER TXID'S MOVES (kanban #1275, audit 4 fixesB-4): once, at open, each ACCEPTED row whose
   * moves name another txid and whose own txid the history holds gets that txid's moves. Answers how many were repaired.
   */
  repairAcceptedMoves() {
    let n = 0;
    let rows = [];
    try {
      rows = this.db.prepare(`SELECT ls.round_id AS round_id, ls.txid AS txid FROM lock_settlements ls JOIN lock_settlement_moves mv ON mv.round_id = ls.round_id
        WHERE ls.state = 'ACCEPTED' AND mv.txid != ls.txid`).all();
    } catch { return 0; }
    for (const r of rows) {
      const h = this.settlementTxidsOf(r.round_id).find((x) => x.txid === String(r.txid));
      if (h && Array.isArray(h.claims)) { this.#movesFromHistory(new Uint8Array(r.round_id), h); n++; }
    }
    return n;
  }

  /** Where each payout output of a settlement txid sends (kanban #1988): [{ kind, paymentHash, donationId }] in output order, kept once per txid. */
  putSettlementPayoutKeys({ roundId, txid, payouts }) {
    this.db.prepare('INSERT OR IGNORE INTO lock_settlement_payout_keys (round_id, txid, payouts) VALUES (?, ?, ?)')
      .run(Buffer.from(roundId), String(txid), JSON.stringify(payouts));
  }

  /** What a settlement txid moves, as this seat signed or took it (kanban #4040): its planSummary, kept once per txid. */
  putSettlementSummary({ roundId, txid, summary, signed = false }) {
    // the one made from the plan that was signed stands over a rebuilt one, whichever came first (kanban #7027)
    this.db.prepare(`INSERT OR ${signed ? 'REPLACE' : 'IGNORE'} INTO lock_settlement_summaries (round_id, txid, summary) VALUES (?, ?, ?)`)
      .run(Buffer.from(roundId), String(txid), JSON.stringify(summary));
  }

  settlementSummary(roundIdBytes, txid) {
    const r = this.db.prepare('SELECT summary FROM lock_settlement_summaries WHERE round_id = ? AND txid = ?').get(Buffer.from(roundIdBytes), String(txid));
    return r ? JSON.parse(r.summary) : null;
  }

  settlementPayoutKeys(roundIdBytes, txid) {
    const r = this.db.prepare('SELECT payouts FROM lock_settlement_payout_keys WHERE round_id = ? AND txid = ?').get(Buffer.from(roundIdBytes), String(txid));
    return r ? JSON.parse(r.payouts) : null;
  }

  settlementTxidsOf(roundIdBytes) {
    return this.db.prepare('SELECT txid, message, signature, claims, payouts, shares FROM lock_settlement_txids WHERE round_id = ? ORDER BY made_ms').all(Buffer.from(roundIdBytes))
      .map((r) => ({ txid: r.txid, message: new Uint8Array(r.message), signature: new Uint8Array(r.signature), claims: JSON.parse(r.claims), payouts: Number(r.payouts),
        shares: r.shares == null ? null : sharesFromJson(r.shares) }));
  }

  /** A stake lock of the round read gone at the federation (kanban #1183): kept once, never removed. */
  putGoneStake({ roundId, outpoint, why }) {
    this.db.prepare('INSERT OR IGNORE INTO gone_stakes (round_id, outpoint, why, made_ms) VALUES (?, ?, ?, ?)').run(Buffer.from(roundId), String(outpoint), String(why), this.now());
  }

  goneStakesOf(roundIdBytes) {
    return this.db.prepare('SELECT outpoint FROM gone_stakes WHERE round_id = ?').all(Buffer.from(roundIdBytes)).map((r) => r.outpoint);
  }

  lockSettlementMoves(roundIdBytes) {
    const r = this.db.prepare('SELECT txid, claims, payouts FROM lock_settlement_moves WHERE round_id = ?').get(Buffer.from(roundIdBytes));
    return r ? { txid: r.txid, claims: JSON.parse(r.claims), payouts: Number(r.payouts) } : null;
  }

  /** A loser's lock left out of its round's settlement, with why (kanban #4323, ruling #4360 C): kept once. */
  putLockUnopened(roundIdBytes, pubkeyBytes, why) {
    this.db.prepare('INSERT OR IGNORE INTO lock_unopened (round_id, pubkey, why) VALUES (?, ?, ?)')
      .run(Buffer.from(roundIdBytes), Buffer.from(pubkeyBytes), String(why).slice(0, 500));
  }

  /** The locks left out of a round's settlement: Map player key hex -> why. */
  lockUnopened(roundIdBytes) {
    const rows = this.db.prepare('SELECT pubkey, why FROM lock_unopened WHERE round_id = ?').all(Buffer.from(roundIdBytes));
    return new Map(rows.map((r) => [Buffer.from(r.pubkey).toString('hex'), r.why]));
  }

  /** What the round's settlement paid each winner, in the table's order (slice C3b-1): [{ pubkey, msat }] or null. */
  putLockSettlementShares(roundIdBytes, shares) {
    this.db.prepare('INSERT OR REPLACE INTO lock_settlement_shares (round_id, shares) VALUES (?, ?)')
      .run(Buffer.from(roundIdBytes), sharesToJson(shares));
  }

  lockSettlementShares(roundIdBytes) {
    const r = this.db.prepare('SELECT shares FROM lock_settlement_shares WHERE round_id = ?').get(Buffer.from(roundIdBytes));
    return r ? sharesFromJson(r.shares) : null;
  }

  /** The round's kept shares were another txid's than the landed one, and the history held none of it (kanban #2277): derive, never read. */
  lockSettlementSharesUnknown(roundIdBytes) {
    const r = this.db.prepare('SELECT shares FROM lock_settlement_shares WHERE round_id = ?').get(Buffer.from(roundIdBytes));
    return !!r && r.shares === 'null';
  }

  /**
   * A protocol-27 settlement's batch (kanban #1044 B1): every batch kept once by (round, scope, txid), never replaced (kanban #1170); `standing` also
   * makes it the scope's batch (named_batches) - the caller decides that through namedBatchStep, never this store.
   */
  putNamedBatch({ roundId, scope = '', bodyId, txid, signers, signatures, slots, standing = true }) {
    const args = [Buffer.from(roundId), String(scope), String(bodyId), String(txid), JSON.stringify(signers), JSON.stringify(signatures.map((x) => Buffer.from(x).toString('hex'))),
      JSON.stringify(slots), this.now()];
    transact(this.db, () => {   // the history row and the standing one in one commit (kanban #4932)
      this.db.prepare('INSERT OR IGNORE INTO named_batch_txids (round_id, scope, body_id, txid, signers, signatures, slots, made_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(...args);
      if (standing) this.db.prepare('INSERT OR REPLACE INTO named_batches (round_id, scope, body_id, txid, signers, signatures, slots, made_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(...args);
    });
  }

  /** The batch the scope stands on (named_batches), or null. */
  namedBatch(roundIdBytes, scope = '') {
    const r = this.db.prepare('SELECT body_id, txid, signers, signatures, slots, made_ms FROM named_batches WHERE round_id = ? AND scope = ?').get(Buffer.from(roundIdBytes), String(scope));
    return r ? namedBatchRow(r) : null;
  }

  /** The scope's batch of one txid (kanban #1170): from every batch kept, else the standing one when it is that txid (kept before the history). */
  namedBatchOf(roundIdBytes, scope, txid) {
    const r = this.db.prepare('SELECT body_id, txid, signers, signatures, slots, made_ms FROM named_batch_txids WHERE round_id = ? AND scope = ? AND txid = ?')
      .get(Buffer.from(roundIdBytes), String(scope), String(txid));
    if (r) return namedBatchRow(r);
    const s = this.namedBatch(roundIdBytes, scope);
    return s && s.txid === String(txid) ? s : null;
  }

  /** Every batch of the scope kept, oldest first (kanban #1170). */
  namedBatchesOf(roundIdBytes, scope = '') {
    return this.db.prepare('SELECT body_id, txid, signers, signatures, slots, made_ms FROM named_batch_txids WHERE round_id = ? AND scope = ? ORDER BY made_ms, txid')
      .all(Buffer.from(roundIdBytes), String(scope)).map(namedBatchRow);
  }

  /** The kept batch of `txid` becomes the one the scope stands on (kanban #1170: the row moved onto that txid). False with no such batch kept. */
  standNamedBatch(roundIdBytes, scope, txid) {
    const b = this.namedBatchOf(roundIdBytes, scope, txid);
    if (!b) return false;
    this.db.prepare('INSERT OR REPLACE INTO named_batches (round_id, scope, body_id, txid, signers, signatures, slots, made_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(Buffer.from(roundIdBytes), String(scope), b.bodyId, b.txid, JSON.stringify(b.signers), JSON.stringify(b.signatures.map((x) => Buffer.from(x).toString('hex'))),
        JSON.stringify(b.slots), b.madeMs);
    return true;
  }

  /** A txid of a federation's or a late entry's settlement (kanban #1172), `scope` 'fed:<hex>' | 'late:<hex>': kept once with what it moves; its signature filled in. */
  putScopedSettlementTxid({ roundId, scope, txid, message, signature = null, claims = null, payouts = null }) {
    const had = this.db.prepare('SELECT 1 FROM scoped_settlement_txids WHERE round_id = ? AND scope = ? AND txid = ?').get(Buffer.from(roundId), String(scope), String(txid));
    if (!had) {
      if (claims === null || payouts === null) return;
      this.db.prepare('INSERT INTO scoped_settlement_txids (round_id, scope, txid, message, signature, claims, payouts, made_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(Buffer.from(roundId), String(scope), String(txid), Buffer.from(message || new Uint8Array(0)), Buffer.from(signature || new Uint8Array(0)), JSON.stringify(claims), Number(payouts), this.now());
    } else if (signature && signature.length) {
      this.db.prepare('UPDATE scoped_settlement_txids SET signature = ? WHERE round_id = ? AND scope = ? AND txid = ? AND length(signature) = 0')
        .run(Buffer.from(signature), Buffer.from(roundId), String(scope), String(txid));
    }
  }

  scopedSettlementTxidsOf(roundIdBytes, scope) {
    return this.db.prepare('SELECT txid, message, signature, claims, payouts FROM scoped_settlement_txids WHERE round_id = ? AND scope = ? ORDER BY made_ms, txid')
      .all(Buffer.from(roundIdBytes), String(scope))
      .map((r) => ({ txid: r.txid, message: new Uint8Array(r.message), signature: new Uint8Array(r.signature), claims: JSON.parse(r.claims), payouts: Number(r.payouts) }));
  }

  /** Every (round, federation) row in `state` (kanban #1172: SUBMITTING and REFUSED rows are asked again at start). */
  fedLockSettlementsIn(state) {
    return this.db.prepare('SELECT round_id, federation_id FROM fed_lock_settlements WHERE state = ? ORDER BY made_ms').all(state)
      .map((r) => ({ roundId: new Uint8Array(r.round_id), federation: r.federation_id }));
  }

  /** Every (round, late entry) row in `state` (kanban #1172). */
  lateLockSettlementsIn(state) {
    return this.db.prepare('SELECT round_id, entry_id FROM late_lock_settlements WHERE state = ? ORDER BY made_ms').all(state)
      .map((r) => ({ roundId: new Uint8Array(r.round_id), entryId: new Uint8Array(r.entry_id) }));
  }

  /** A late loser's second settlement (slice C3b-1): its intent, then where it stands. One per (round, entry). */
  putLateLockSettlement({ roundId, entryId, txid, message, signature, state, why }) {
    // A SUBMITTING ROW IS ON THE DISK BEFORE ITS SUBMIT (kanban #1243)
    const write = () => this.db.prepare('INSERT OR REPLACE INTO late_lock_settlements (round_id, entry_id, txid, message, signature, state, why, made_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(Buffer.from(roundId), Buffer.from(entryId), String(txid), Buffer.from(message), Buffer.from(signature), state, why, this.now());
    return state === 'SUBMITTING' ? durably(this.db, write) : write();
  }

  lateLockSettlement(roundIdBytes, entryIdBytes) {
    const r = this.db.prepare('SELECT txid, message, signature, state, why, made_ms FROM late_lock_settlements WHERE round_id = ? AND entry_id = ?')
      .get(Buffer.from(roundIdBytes), Buffer.from(entryIdBytes));
    return r ? { txid: r.txid, message: new Uint8Array(r.message), signature: new Uint8Array(r.signature), state: r.state, why: r.why, madeMs: Number(r.made_ms) } : null;
  }

  /**
   * THIS ROUND STORE, SEEN THROUGH ONE LATE SETTLEMENT'S SENDS (slice C3b-2a): the send-row methods `WinningsSend` uses
   * read and write late_winnings_sends for that (round, late entry); its settlement row is the late one; and a paid
   * late send records nothing in `winnings`, whose one row per entry is the first round's. Everything else is this store.
   */
  lateSendScope(lateEntryIdBytes) {
    const late = Buffer.from(lateEntryIdBytes);
    const base = this;
    const rowOf = (r) => ({ entryId: new Uint8Array(r.entry_id), attempt: r.attempt, roundId: new Uint8Array(r.round_id),
      address: r.address, invoice: r.invoice, paymentHash: r.payment_hash, invoiceMsat: BigInt(r.invoice_msat), payoutMsat: BigInt(r.payout_msat),
      owedMsat: BigInt(r.owed_msat), gatewayUrl: r.gateway_url, gatewayPk: r.gateway_pk, expiration: BigInt(r.expiration),
      txid: r.txid, outIdx: r.out_idx === null ? null : Number(r.out_idx), preimage: r.preimage, state: r.state, why: r.why });
    const all = (roundIdBytes) => base.db.prepare('SELECT * FROM late_winnings_sends WHERE round_id = ? AND late_entry_id = ? ORDER BY entry_id, attempt')
      .all(Buffer.from(roundIdBytes), late);
    return Object.assign(Object.create(base), {
      lateEntryId: new Uint8Array(late),
      replaceSendPlan({ roundId, entryId, attempt, invoice, paymentHash, invoiceMsat, payoutMsat, gatewayUrl, gatewayPk, expiration, why }) {
        if (!(attempt > 0)) return false;
        keepInvoice(base.db, paymentHash, sendPayout(entryId, late));
        return base.db.prepare('UPDATE late_winnings_sends SET invoice = ?, payment_hash = ?, invoice_msat = ?, payout_msat = ?, gateway_url = ?, gateway_pk = ?, '
          + "expiration = ?, why = ?, updated_ms = ? WHERE round_id = ? AND late_entry_id = ? AND entry_id = ? AND attempt = ? AND state = 'PLANNED' AND payment_hash > ?")
          .run(String(invoice), String(paymentHash).toLowerCase(), Number(invoiceMsat), Number(payoutMsat), String(gatewayUrl), String(gatewayPk).toLowerCase(),
            Number(expiration), String(why), base.now(), Buffer.from(roundId), late, Buffer.from(entryId), attempt, String(paymentHash).toLowerCase()).changes > 0;
      },
      putSendPlan({ entryId, roundId, attempt = 0, address, invoice, paymentHash, invoiceMsat, payoutMsat, owedMsat, gatewayUrl, gatewayPk,
        expiration, state = 'PLANNED', why }) {
        const now = base.now();
        keepInvoice(base.db, paymentHash, sendPayout(entryId, late));
        return base.db.prepare('INSERT INTO late_winnings_sends (round_id, late_entry_id, entry_id, attempt, address, invoice, payment_hash, invoice_msat, '
          + 'payout_msat, owed_msat, gateway_url, gateway_pk, expiration, state, why, planned_ms, updated_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) '
          + 'ON CONFLICT(round_id, late_entry_id, entry_id, attempt) DO NOTHING')
          .run(Buffer.from(roundId), late, Buffer.from(entryId), attempt, String(address), String(invoice), String(paymentHash).toLowerCase(),
            Number(invoiceMsat), Number(payoutMsat), Number(owedMsat), String(gatewayUrl), String(gatewayPk).toLowerCase(), Number(expiration),
            state, String(why), now, now).changes > 0;
      },
      // AS THE ROUND'S OWN (kanban #1154): a compare-and-set by send-state.js, true if it moved
      markSend({ entryId, attempt = 0, state, why, txid = null, outIdx = null, preimage = null, durable = false }) {
        const from = statesBefore(state);
        if (!from.length) return false;
        // a write-ahead record when the caller says so (kanban #1243, #4948)
        const write = () => base.db.prepare('UPDATE late_winnings_sends SET state = ?, why = ?, txid = COALESCE(?, txid), out_idx = COALESCE(?, out_idx), '
          + `preimage = COALESCE(?, preimage), updated_ms = ? WHERE late_entry_id = ? AND entry_id = ? AND attempt = ? AND state IN (${from.map(() => '?').join(', ')})`)
          .run(state, String(why), txid, outIdx === null ? null : Number(outIdx), preimage, base.now(), late, Buffer.from(entryId), attempt, ...from).changes > 0;
        return transact(base.db, write, { durable });
      },
      sendAttemptsOf(roundIdBytes) { return all(roundIdBytes).map(rowOf); },
      sendPlansOf(roundIdBytes) {
        const latest = new Map();
        for (const r of all(roundIdBytes)) latest.set(Buffer.from(r.entry_id).toString('hex'), r);
        return [...latest.values()].map(rowOf);
      },
      dropPlannedSends(roundIdBytes) {
        const rid = Buffer.from(roundIdBytes);
        const moved = base.db.prepare("SELECT COUNT(*) AS n FROM late_winnings_sends WHERE round_id = ? AND late_entry_id = ? AND (state != 'PLANNED' OR attempt != 0)")
          .get(rid, late).n;
        if (moved) return 0;
        return base.db.prepare("DELETE FROM late_winnings_sends WHERE round_id = ? AND late_entry_id = ? AND attempt = 0 AND state = 'PLANNED'").run(rid, late).changes;
      },
      putWinnings() { /* the first round's row stands; the late payment is its late_winnings_sends row */ },
      lockSettlement(roundIdBytes) { return base.lateLockSettlement(roundIdBytes, late); },
      // THE LATE ROW ONLY (kanban #2178): a late settlement is its one late_lock_settlements row. Without these two, a round that takes
      // any federation fell through to the round's own federation rows (all ACCEPTED before any late settlement exists), so a late plan
      // nothing had signed read ACCEPTED: never replaced by a lower plan, never dropped when stale, and contractFate's GONE check read them too.
      settlementState(roundIdBytes) { const s = base.lateLockSettlement(roundIdBytes, late); return s ? s.state : null; },
      fedLockSettlementsOf() { return []; },
    });
  }

  /** Every late settlement holding a send that is not PAID - what the late sweep visits for its sends. */
  lateSettlementsWithUnpaidSends() {
    const latest = new Map();
    for (const r of this.db.prepare('SELECT round_id, late_entry_id, entry_id, attempt, state FROM late_winnings_sends ORDER BY entry_id, attempt').all())
      latest.set(`${Buffer.from(r.round_id).toString('hex')}:${Buffer.from(r.late_entry_id).toString('hex')}:${Buffer.from(r.entry_id).toString('hex')}`, r);
    const out = new Map();
    for (const r of latest.values()) if (r.state !== 'PAID')
      out.set(`${Buffer.from(r.round_id).toString('hex')}:${Buffer.from(r.late_entry_id).toString('hex')}`,
        { roundId: new Uint8Array(r.round_id), entryId: new Uint8Array(r.late_entry_id) });
    return [...out.values()];
  }

  /**
   * THE LATE LOSERS TO ASK ABOUT (slice C3b-1): every objected entry of a round whose own settlement is ACCEPTED and
   * which holds no ACCEPTED second settlement. An entry is left out of the round's settlement only while an objection
   * holds it in its re-run window - or, past its bound, a no-quorum entry whose FINAL signatures came late (kanban #1038): those have
   * re-runs and no objection - so nothing else can be one. A round that takes any federation has no row of its own (kanban #1172): its settlement is
   * ACCEPTED once every federation's row is (settlementState), and its late losers are asked about from then.
   */
  lateSettlementCandidates() {
    return this.db.prepare(`SELECT o.round_id, o.entry_id FROM (SELECT round_id, entry_id FROM objections UNION SELECT round_id, entry_id FROM reruns) o
      LEFT JOIN late_lock_settlements l ON l.round_id = o.round_id AND l.entry_id = o.entry_id
      WHERE (l.state IS NULL OR l.state <> 'ACCEPTED')
        AND (EXISTS (SELECT 1 FROM lock_settlements s WHERE s.round_id = o.round_id AND s.state = 'ACCEPTED')
          OR (NOT EXISTS (SELECT 1 FROM lock_settlements s WHERE s.round_id = o.round_id)
            AND EXISTS (SELECT 1 FROM fed_lock_settlements f WHERE f.round_id = o.round_id)
            AND NOT EXISTS (SELECT 1 FROM fed_lock_settlements f WHERE f.round_id = o.round_id AND f.state <> 'ACCEPTED')
            AND EXISTS (SELECT 1 FROM fed_lock_split p WHERE p.round_id = o.round_id)
            AND NOT EXISTS (SELECT 1 FROM fed_lock_split p WHERE p.round_id = o.round_id AND NOT EXISTS
              (SELECT 1 FROM fed_lock_settlements f WHERE f.round_id = p.round_id AND f.federation_id = p.federation_id AND f.state = 'ACCEPTED'))))`).all()
      .map((r) => ({ roundId: new Uint8Array(r.round_id), entryId: new Uint8Array(r.entry_id) }));
  }

  /**
   * THE ROUNDS WHOSE LOCKS WERE SETTLED SINCE `sinceMs`, oldest first, with their locks' refund keys
   * (spec §24, 2026-09-14: a withdrawal claimed on another device). Public, as the
   * contract and the settlement are; nothing here names a player - the device derives its own
   * key per round from its seed and asks for it.
   */
  settledSince(sinceMs, limit = 500) {
    const refunds = this.db.prepare('SELECT fields FROM stake_locks WHERE round_id = ?');
    // THE NEWEST `limit` of the window (kanban #4200), still answered oldest first: past 500 a day the oldest were kept and every later
    // settlement - the rounds a player most likely still has to collect - fell out of the answer
    const settled = this.db.prepare('SELECT round_id, state, made_ms FROM lock_settlements WHERE made_ms >= ? ORDER BY made_ms DESC, round_id DESC LIMIT ?')
      .all(Number(sinceMs), limit);
    // AND THE ROUNDS CLOSED IN THE WINDOW WHOSE LOCKS NO SETTLEMENT OF THIS NODE MOVED (kanban #3791, feedback #554/#555/#570): a head-to-head
    // round nobody was played against is FINAL VOID and settles nothing (#2872: its stake comes back at once by forfeit), as does a VOID market
    // or an order that never filled - so it has no lock_settlements row, and this list never named it. Spec §24's scan is "for contracts not
    // yet redeemed", and these locks are such contracts: a page that does not keep the round's record finds them only here. Listed at its close
    // time (state 'NONE', no payouts) with the refund keys of the locks this node verified; a round that settles later is listed again by its
    // settlement's time. Together the newest `limit` rounds, oldest first.
    // AND A ROUND THAT TAKES ANY FEDERATION (kanban #5158): it has no lock_settlements row of its own - each federation's part is a
    // fed_lock_settlements row (putFedLockSettlement; nostr-results.js reads both) - so it was listed only as 'NONE' at its close and never at
    // its settlement. It is listed by its settlement's time (the newest of its federations' rows) and state (settlementState: ACCEPTED once
    // every federation's part is), as a one-federation round is by its own row; from its first row on it is no longer listed as 'NONE'
    const anyFed = this.db.prepare(`SELECT round_id, MAX(made_ms) AS made_ms FROM fed_lock_settlements f
      WHERE f.made_ms >= ? AND NOT EXISTS (SELECT 1 FROM lock_settlements l WHERE l.round_id = f.round_id)
      GROUP BY round_id ORDER BY made_ms DESC, round_id DESC LIMIT ?`).all(Number(sinceMs), limit)
      .map((x) => ({ round_id: x.round_id, state: this.settlementState(new Uint8Array(x.round_id)) || 'SUBMITTING', made_ms: x.made_ms }));
    // From the rounds that have a lock to the rounds, not the other way round (kanban #7017): most rounds a seat closes were never entered. CROSS JOIN keeps that order
    const unsettled = this.db.prepare(`SELECT r.round_id, 'NONE' AS state, r.closed_ms AS made_ms FROM (SELECT DISTINCT round_id FROM stake_locks) s CROSS JOIN rounds r ON r.round_id = s.round_id
      WHERE r.state = ? AND r.closed_ms >= ?
        AND NOT EXISTS (SELECT 1 FROM lock_settlements l WHERE l.round_id = r.round_id)
        AND NOT EXISTS (SELECT 1 FROM fed_lock_settlements f WHERE f.round_id = r.round_id)
      ORDER BY r.closed_ms DESC, r.round_id DESC LIMIT ?`).all(CLOSED, Number(sinceMs), limit);
    return [...settled, ...anyFed, ...unsettled].sort((a, b) => Number(b.made_ms) - Number(a.made_ms)).slice(0, limit).reverse()
      .map((x) => ({ roundId: new Uint8Array(x.round_id), state: x.state, madeMs: Number(x.made_ms),
        // THE REFUND KEYS OF THE LOCKS THIS SIGNER NODE VERIFIED - each a player key's, public in its entry.
        refunds: refunds.all(x.round_id).map((l) => String(JSON.parse(l.fields).refundPk).toLowerCase()) }));
  }

  /** Donation outputs this signer node verified for one entry (2026-10-03): kept, and indexed by recipient key. */
  putDonationOutputs(rows) {
    const put = this.db.prepare('INSERT OR REPLACE INTO donation_outputs (outpoint, entry_id, round_id, federation_id, recipient_pk, amount_msat, contract_id, verified_ms, sender_on_contract, image, item, parts, peer) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    for (const r of rows)
      put.run(`${Buffer.from(r.outpoint.txid).toString('hex')}:${r.outpoint.outIdx}`, Buffer.from(r.entryId), Buffer.from(r.roundId),
        Buffer.from(r.federationId), Buffer.from(r.recipientPk).toString('hex'), String(r.amountMsat), r.contractId, this.now(), r.senderOnContract ? 1 : 0,
        typeof r.image === 'string' ? r.image : null, typeof r.item === 'string' ? r.item.slice(0, 120) : null,
        Array.isArray(r.parts) && r.parts.length ? JSON.stringify(r.parts.slice(0, 500)) : null, r.peer ? 1 : 0);   // kanban #3844
  }

  /**
   * DERIVED RESERVE ROWS, KEPT ONCE (kanban #1156): a payout's change, refund, claim or winners' outputs. A row already kept at that
   * outpoint with the same federation, key, amount and contract is left as it is; one with other fields is never replaced - this throws,
   * and the payout step that asked for it is undone (reserve-payout.js transition).
   */
  putDonationOutputsOnce(rows) {
    const had = this.db.prepare('SELECT federation_id, recipient_pk, amount_msat, contract_id, peer FROM donation_outputs WHERE outpoint = ?');
    const fresh = [];
    for (const r of rows) {
      const o = `${Buffer.from(r.outpoint.txid).toString('hex')}:${r.outpoint.outIdx}`;
      const h = had.get(o);
      if (!h) { if (!fresh.some((x) => `${Buffer.from(x.outpoint.txid).toString('hex')}:${x.outpoint.outIdx}` === o)) fresh.push(r); continue; }
      // A PEER'S WORD GIVES WAY TO THIS SEAT'S OWN RECORD (kanban #4296, audit q93-seat-gossip-1): a seat that withheld its payout record listed the
      // payout's change outpoint on GET /reserves with a round and entry of its choosing; reservePeerPass kept it (peer = 1), and the real record
      // then threw here on every try - the payout stuck at PLANNED, its inputs held IN_FLIGHT for good. Only a row this seat made itself is never replaced
      if (!r.peer && Number(h.peer) === 1) { if (!fresh.some((x) => `${Buffer.from(x.outpoint.txid).toString('hex')}:${x.outpoint.outIdx}` === o)) fresh.push(r); continue; }
      const same = Buffer.from(h.federation_id).equals(Buffer.from(r.federationId)) && h.recipient_pk === Buffer.from(r.recipientPk).toString('hex')
        && String(h.amount_msat) === String(r.amountMsat) && h.contract_id === r.contractId;
      if (!same) throw new Error(`${o.slice(0, 16)}… is kept already with other fields: not replaced`);
      // kanban #3844: this seat's own payout record now vouches for a row a peer listed first - its round id is no longer only a peer's word
      if (!r.peer) this.db.prepare('UPDATE donation_outputs SET peer = 0 WHERE outpoint = ? AND peer = 1').run(o);
    }
    if (fresh.length) this.putDonationOutputs(fresh);
  }

  /** How many donation-key outputs of this round's settlement are indexed. */
  settlementDonationOutputs(roundIdBytes) {
    return this.db.prepare("SELECT COUNT(*) AS n FROM donation_outputs WHERE round_id = ? AND contract_id LIKE 'settlement:%'").get(Buffer.from(roundIdBytes)).n;
  }

  /**
   * A standing outcome attestation of an attested round (§0A.7a), kept once by the id of its signed body. Answers whether the body is new.
   * A LATER COPY OF THE SAME BODY ADDS ITS SIGNATURES (kanban #3131, #1489 r1120-4-s4, refute of #3069): the drawn seats combine on a
   * fixed 10 s pass, so in every round the 5th seat in pass phase combines exactly 5 words and its copy is kept first everywhere; the 6th
   * and 7th seats' fuller copy of the same body was ignored (INSERT OR IGNORE), and an honest drawn attestor late in that order never
   * showed in any kept bytes (the node bounty read it "0 signed rounds" forever). Now a copy over a body already kept merges into the
   * kept bytes: the kept signatures stay as they are, each key they lack is added (sorted by key, as combine writes them). Only a copy
   * whose bytes encode exactly this body id is merged. The caller holds only what stood (server.js holdOutcome: attestationStands /
   * valueAttestationStands check EVERY signature against the round's attestors), so the merged copy is signed by attestors alone, each
   * once - it still stands. The body, its id, the round's outcome and the received time do not change.
   * `receivedMs` is the time the round's state is decided by - another seat's, for one handed on across the deadline; `takenMs` (kanban #7117) is
   * always this seat's own clock at the taking, the only time it gives its signed word on (GET /outcome-held).
   */
  putOutcomeAttestation({ bodyId, roundId, outcome, observedAtMs, bytes, receivedMs = Date.now(), takenMs = this.now() }) {
    const fresh = this.db.prepare('INSERT OR IGNORE INTO outcome_attestations (body_id, round_id, outcome, observed_ms, bytes, received_ms, taken_ms) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(Buffer.from(bodyId), Buffer.from(roundId), outcome, Number(observedAtMs), Buffer.from(bytes), receivedMs, Math.floor(Number(takenMs))).changes === 1;
    if (!fresh) this.mergeAttestationSignatures(bodyId, bytes);
    return fresh;
  }

  /** A late taker's attestation (kanban #7117, game-market.js takeLateOutcome): counted at the proven time, a copy kept as evidence before moves to it. */
  putLateAttestation({ receivedMs, takenMs, ...a }) {
    if (!this.putOutcomeAttestation({ ...a, receivedMs, takenMs }))
      this.db.prepare('UPDATE outcome_attestations SET received_ms = ?, taken_ms = COALESCE(taken_ms, ?) WHERE body_id = ?').run(receivedMs, takenMs, Buffer.from(a.bodyId));
  }

  /** kanban #6118: other seats' signed words on a body held here, [{ key, takenMs, sig }], each checked by the caller; one a key, the first kept. */
  keepHeldWords(bodyId, words) {
    const row = this.db.prepare('SELECT words FROM outcome_attestations WHERE body_id = ?').get(Buffer.from(bodyId));
    if (!row) return;
    const kept = keptWords(row.words), more = words.filter((w) => !kept.some((k) => k.key === w.key));
    if (more.length) this.db.prepare('UPDATE outcome_attestations SET words = ? WHERE body_id = ?').run(JSON.stringify([...kept, ...more]), Buffer.from(bodyId));
  }

  /** kanban #6118: is a word of `key` (hex) kept on that body already? */
  heldWordKept(bodyId, key) {
    const row = this.db.prepare('SELECT words FROM outcome_attestations WHERE body_id = ?').get(Buffer.from(bodyId));
    return !!row && keptWords(row.words).some((k) => k.key === key);
  }

  /** kanban #3131: add the signatures of `bytes` (a copy over body `bodyId`) that the kept copy lacks. Answers how many were added. */
  mergeAttestationSignatures(bodyId, bytes) {
    const id = toHex(bodyId);
    const row = this.db.prepare('SELECT bytes FROM outcome_attestations WHERE body_id = ?').get(Buffer.from(bodyId));
    if (!row) return 0;
    const read = (b) => {
      try {
        const u = new Uint8Array(b), valued = isValueAttestationBytes(u);
        const a = valued ? decodeValueAttestation(u) : decodeAttestation(u);
        return toHex(valued ? valueAttestationBodyId(a) : attestationBodyId(a)) === id ? { a, valued } : null;
      } catch { return null; }
    };
    const kept = read(row.bytes), more = read(bytes);
    if (!kept || !more || kept.valued !== more.valued) return 0;
    const sigs = new Map(kept.a.signatures.map((s) => [toHex(s.key), s]));
    let added = 0;
    for (const s of more.a.signatures) { const k = toHex(s.key); if (!sigs.has(k)) { sigs.set(k, s); added++; } }
    if (!added) return 0;
    const signatures = [...sigs].sort((x, y) => (x[0] < y[0] ? -1 : 1)).map(([, s]) => s);
    const merged = kept.valued ? encodeValueAttestation({ ...kept.a, signatures }) : encodeAttestation({ ...kept.a, signatures });
    this.db.prepare('UPDATE outcome_attestations SET bytes = ? WHERE body_id = ?').run(Buffer.from(merged), Buffer.from(bodyId));
    return added;
  }

  /**
   * A MARKET ON A GAME'S STANDING OUTCOME (feature 6), kept once per (market round, source result): the evidence
   * an attestation's bytes are for an attested round - the source's RoundResult bytes, the committee signatures that made it
   * stand, the source contract. `outcome` 255 is a VOID (a refund, or a source that can never fit). Answers whether it is new.
   */
  putGameOutcome({ roundId, resultId, sourceRoundId, outcome, why = null, result, sigs, source, observedMs, receivedMs = Date.now() }) {
    return this.db.prepare('INSERT OR IGNORE INTO game_outcomes (round_id, result_id, source_round_id, outcome, why, result, sigs, source, observed_ms, received_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(Buffer.from(roundId), Buffer.from(resultId), Buffer.from(sourceRoundId), outcome, why, Buffer.from(result), JSON.stringify(sigs),
        Buffer.from(source), Number(observedMs), Number(receivedMs)).changes === 1;
  }

  /**
   * A MARKET ROUND'S PERSISTED STATE (kanban #1151, store.js market_states): { state, outcome?, value?, observedAtMs?, firstMs?,
   * finalAtMs?, reason?, why?, atMs } - or null: OPEN, nothing persisted yet.
   */
  marketState(roundIdBytes) {
    const r = this.db.prepare('SELECT state, outcome, value, observed_ms, first_ms, final_at_ms, reason, why, at_ms FROM market_states WHERE round_id = ?').get(Buffer.from(roundIdBytes));
    if (!r) return null;
    const out = { state: r.state, atMs: Number(r.at_ms) };
    if (r.outcome !== null) out.outcome = Number(r.outcome);
    if (r.value !== null) out.value = BigInt(r.value);
    if (r.observed_ms !== null) out.observedAtMs = BigInt(r.observed_ms);
    if (r.first_ms !== null) out.firstMs = Number(r.first_ms);
    if (r.final_at_ms !== null) out.finalAtMs = Number(r.final_at_ms);
    if (r.reason !== null) out.reason = r.reason;
    if (r.why !== null) out.why = r.why;
    return out;
  }

  /**
   * COMPARE-AND-SET a market round's state: `from` the state the caller read (null: no row, OPEN; 'ATTESTED' with the `fromFirstMs`
   * it read), `next` the state attested.js marketTransition answered. Answers true only if this write moved it; a row that moved
   * meanwhile, or a terminal one (never written again - the store's triggers refuse it too), answers false.
   */
  casMarketState(roundIdBytes, from, next, fromFirstMs = null) {
    if (from === 'FINAL' || from === 'VOID') return false;
    // ATTESTED BACK TO OPEN (kanban #3260, protocol 33): the value it stood on lost its standing when one of its signers turned out to have signed
    // another value too (attested.js withoutEquivocators). OPEN is no row; only an ATTESTED one is removed, a terminal one never (the trigger)
    if (next.state === 'OPEN') {
      if (from !== 'ATTESTED') return false;
      return this.db.prepare("DELETE FROM market_states WHERE round_id = ? AND state = 'ATTESTED' AND first_ms IS ?").run(Buffer.from(roundIdBytes), fromFirstMs).changes === 1;
    }
    const cols = [next.state, Number.isInteger(next.outcome) ? next.outcome : null, typeof next.value === 'bigint' ? String(next.value) : null,
      next.observedAtMs !== undefined && next.observedAtMs !== null ? Number(next.observedAtMs) : null,
      Number.isFinite(next.firstMs) ? next.firstMs : null, Number.isFinite(next.finalAtMs) ? next.finalAtMs : null,
      next.reason || null, next.why || null, Number.isFinite(next.atMs) ? next.atMs : this.now()];
    if (from === null || from === undefined || from === 'OPEN')
      return this.db.prepare('INSERT OR IGNORE INTO market_states (state, outcome, value, observed_ms, first_ms, final_at_ms, reason, why, at_ms, round_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(...cols, Buffer.from(roundIdBytes)).changes === 1;
    return this.db.prepare("UPDATE market_states SET state = ?, outcome = ?, value = ?, observed_ms = ?, first_ms = ?, final_at_ms = ?, reason = ?, why = ?, at_ms = ? WHERE round_id = ? AND state = 'ATTESTED' AND first_ms IS ?")
      .run(...cols, Buffer.from(roundIdBytes), fromFirstMs).changes === 1;
  }

  /**
   * THE ONE WAY OUT OF A VOID (ruling 19718, kanban #7117; game-market.js takeLateOutcome, inside its transaction): a market with no state here or
   * VOID by its deadline takes `next`, ATTESTED or FINAL, on an outcome proven held in time. Any other state is left alone (the store's trigger refuses it too).
   */
  takeLateMarketState(roundIdBytes, next) {
    if (next.state !== 'ATTESTED' && next.state !== 'FINAL') return false;
    if (!this.marketState(roundIdBytes)) return this.casMarketState(roundIdBytes, null, next);
    return this.db.prepare("UPDATE market_states SET state = ?, outcome = ?, value = ?, observed_ms = ?, first_ms = ?, final_at_ms = ?, reason = NULL, why = ?, at_ms = ? WHERE round_id = ? AND state = 'VOID' AND reason = 'deadline'")
      .run(next.state, Number.isInteger(next.outcome) ? next.outcome : null, typeof next.value === 'bigint' ? String(next.value) : null, Number(next.observedAtMs),
        next.firstMs, next.finalAtMs, 'taken after the deadline on the settlement seats\' signed words', Number.isFinite(next.atMs) ? next.atMs : this.now(), Buffer.from(roundIdBytes)).changes === 1;
  }

  /**
   * HAS THIS SEAT SIGNED A REFUND OF THE MARKET (ruling 19718 point 3): a lock of the round RETURNING here since its deadline `sinceMs`. A return that is
   * no refund of the market does not count: a lock the round refused (it stakes no entry of it), or one whose every entry in this round `apart(entryId)`
   * names (a cancelled one). Read by this round alone: another round's entry naming the same outpoint says nothing here.
   */
  marketRefundSigned(roundIdBytes, sinceMs, apart = () => false) {
    const rid = Buffer.from(roundIdBytes);
    return this.db.prepare("SELECT outpoint FROM lock_fates WHERE round_id = ? AND state = 'RETURNING' AND made_ms >= ?").all(rid, Number(sinceMs)).some(({ outpoint }) => {
      const of = this.db.prepare('SELECT entry_id FROM stake_locks WHERE outpoint = ? AND round_id = ? UNION SELECT entry_id FROM fee_locks WHERE outpoint = ? AND round_id = ?').all(outpoint, rid, outpoint, rid);
      if (!of.length) return !this.db.prepare('SELECT 1 FROM refused_locks WHERE outpoint = ? AND round_id = ?').get(outpoint, rid);
      return !of.every((e) => apart(new Uint8Array(e.entry_id)));
    });
  }

  /** The first expiration (block height) of the round's stake and fee locks, or null where one cannot be read or there is none (kanban #7117). */
  firstLockExpiration(roundIdBytes) {
    const rid = Buffer.from(roundIdBytes);
    const all = this.db.prepare('SELECT fields FROM stake_locks WHERE round_id = ? UNION ALL SELECT fields FROM fee_locks WHERE round_id = ?').all(rid, rid)
      .map((r) => { try { return Number(JSON.parse(r.fields).expiration); } catch { return NaN; } });
    return all.length && all.every(Number.isSafeInteger) ? Math.min(...all) : null;
  }

  /** The rounds with a stake lock here whose market has no state yet or is VOID by its deadline (kanban #7117: what may still be taken late). */
  lateOutcomeCandidates() {
    return this.db.prepare("SELECT DISTINCT s.round_id FROM stake_locks s LEFT JOIN market_states m ON m.round_id = s.round_id WHERE m.round_id IS NULL OR (m.state = 'VOID' AND m.reason = 'deadline')")
      .all().map((r) => new Uint8Array(r.round_id));
  }

  /** Every game outcome this seat holds for a market round, oldest first: [{ resultId, sourceRoundId, outcome, why, result, sigs, source, observedMs, receivedMs }]. */
  gameOutcomes(roundIdBytes) {
    return this.db.prepare('SELECT result_id, source_round_id, outcome, why, result, sigs, source, observed_ms, received_ms FROM game_outcomes WHERE round_id = ? ORDER BY received_ms, result_id')
      .all(Buffer.from(roundIdBytes)).map((r) => ({ resultId: new Uint8Array(r.result_id), sourceRoundId: new Uint8Array(r.source_round_id), outcome: Number(r.outcome),
        why: r.why, result: new Uint8Array(r.result), sigs: JSON.parse(r.sigs), source: new Uint8Array(r.source), observedMs: Number(r.observed_ms), receivedMs: Number(r.received_ms) }));
  }

  /** A market entry's cancel, kept once: its player's signature over cancelId. */
  putCancel({ roundId, entryId, signature, receivedMs = Date.now() }) {
    return this.db.prepare('INSERT OR IGNORE INTO market_cancels (entry_id, round_id, signature, received_ms) VALUES (?, ?, ?, ?)')
      .run(Buffer.from(entryId), Buffer.from(roundId), Buffer.from(signature), receivedMs).changes === 1;
  }

  /** A cancel this seat's player door took, to hand on to the round's other seats before `closeMs` (kanban #1875, #1950). Kept once. */
  putCancelHandOn({ roundId, entryId, closeMs }) {
    return this.db.prepare('INSERT OR IGNORE INTO market_cancel_handons (entry_id, round_id, close_ms, done) VALUES (?, ?, ?, 0)')
      .run(Buffer.from(entryId), Buffer.from(roundId), Number(closeMs)).changes === 1;
  }

  /** Every hand-on not yet done, with its cancel's signature: [{ roundId, entryId, closeMs, signature }]. */
  cancelHandOnsDue() {
    return this.db.prepare('SELECT h.entry_id, h.round_id, h.close_ms, c.signature FROM market_cancel_handons h JOIN (SELECT entry_id, signature FROM market_cancels UNION SELECT entry_id, signature FROM market_cancel_provisional WHERE entry_id NOT IN (SELECT entry_id FROM market_cancels)) c ON c.entry_id = h.entry_id WHERE h.done = 0 ORDER BY h.close_ms, h.entry_id')
      .all().map((r) => ({ entryId: new Uint8Array(r.entry_id), roundId: new Uint8Array(r.round_id), closeMs: Number(r.close_ms), signature: new Uint8Array(r.signature) }));
  }

  /** That hand-on is over: every peer holds the cancel, or the round's entry close came. */
  cancelHandOnDone(entryIdBytes) {
    this.db.prepare('UPDATE market_cancel_handons SET done = 1 WHERE entry_id = ?').run(Buffer.from(entryIdBytes));
  }

  cancelled(entryIdBytes) {
    return !!this.db.prepare('SELECT 1 FROM market_cancels WHERE entry_id = ?').get(Buffer.from(entryIdBytes));
  }

  /**
   * A PROVISIONAL MARKET CANCEL (RULED #4422/#4425, kanban #4181; version 40): taken in the last margin before the entry close on fewer than
   * f + 1 held listings. Kept once, apart from market_cancels: the entry stays in its round until 2f + 1 seats' READY marks make it stand.
   */
  putProvisionalCancel({ roundId, entryId, signature, receivedMs = Date.now() }) {
    return this.db.prepare('INSERT OR IGNORE INTO market_cancel_provisional (entry_id, round_id, signature, received_ms) VALUES (?, ?, ?, ?)')
      .run(Buffer.from(entryId), Buffer.from(roundId), Buffer.from(signature), Number(receivedMs)).changes === 1;
  }

  provisionalCancel(entryIdBytes) {
    return !!this.db.prepare('SELECT 1 FROM market_cancel_provisional WHERE entry_id = ?').get(Buffer.from(entryIdBytes));
  }

  /** Every provisional cancel of a round not (yet) standing here: [{ entryId, signature, receivedMs }]. */
  provisionalCancelsOf(roundIdBytes) {
    return this.db.prepare('SELECT entry_id, signature, received_ms FROM market_cancel_provisional WHERE round_id = ? AND entry_id NOT IN (SELECT entry_id FROM market_cancels) ORDER BY entry_id')
      .all(Buffer.from(roundIdBytes)).map((r) => ({ entryId: new Uint8Array(r.entry_id), signature: new Uint8Array(r.signature), receivedMs: Number(r.received_ms) }));
  }

  /** A seat's READY mark over a cancel (its own, or a peer's verified by cancel-ready.js). Kept once per (entry, seat). */
  putCancelReady({ roundId, entryId, seat, signature, readySig }) {
    return this.db.prepare('INSERT OR IGNORE INTO market_cancel_ready (round_id, entry_id, seat, signature, ready_sig, seen_ms) VALUES (?, ?, ?, ?, ?, ?)')
      .run(Buffer.from(roundId), Buffer.from(entryId), Buffer.from(seat), Buffer.from(signature), Buffer.from(readySig), Number(this.now())).changes === 1;
  }

  /** Whether this seat decided the round's provisional cancels (cancel-ready.js decideCancels): once only. */
  cancelsDecided(roundIdBytes) {
    return !!this.db.prepare('SELECT 1 FROM market_cancel_decided WHERE round_id = ?').get(Buffer.from(roundIdBytes));
  }

  markCancelsDecided(roundIdBytes, atMs) {
    this.db.prepare('INSERT OR IGNORE INTO market_cancel_decided (round_id, decided_ms) VALUES (?, ?)').run(Buffer.from(roundIdBytes), Number(atMs));
  }

  /** Every READY mark held for a round: [{ entryId, seat, signature, readySig }], in a fixed order. */
  cancelReadyMarks(roundIdBytes) {
    return this.db.prepare('SELECT entry_id, seat, signature, ready_sig FROM market_cancel_ready WHERE round_id = ? ORDER BY entry_id, seat')
      .all(Buffer.from(roundIdBytes)).map((r) => ({ entryId: new Uint8Array(r.entry_id), seat: new Uint8Array(r.seat), signature: new Uint8Array(r.signature), readySig: new Uint8Array(r.ready_sig) }));
  }

  /** Every cancel this seat holds for a round: [{ entryId, signature, receivedMs }]. */
  cancelsOf(roundIdBytes) {
    return this.db.prepare('SELECT entry_id, signature, received_ms FROM market_cancels WHERE round_id = ? ORDER BY entry_id')
      .all(Buffer.from(roundIdBytes)).map((r) => ({ entryId: new Uint8Array(r.entry_id), signature: new Uint8Array(r.signature), receivedMs: Number(r.received_ms) }));
  }

  /**
   * THE IDENTITY A PLAYER'S NAME RECORD NAMES IN A ROUND (kanban #1224): the record is signed by the entry's own round key and, since #1213,
   * fixed at the entry close - so a head-to-head reveal's identity is the player's only when it is this one. Hex, or null with no record held.
   */
  /** When this seat first took an entry of that player in that round (entries.joined_ms, this seat's clock), or null (kanban #1267). */
  joinedMsOfPlayer(roundIdBytes, playerPubkeyBytes) {
    const want = Buffer.from(playerPubkeyBytes).toString('hex');
    let at = null;
    for (const r of this.db.prepare('SELECT contract, joined_ms FROM entries WHERE round_id = ?').iterate(Buffer.from(roundIdBytes))) {
      let e; try { e = decodeEntryContract(new Uint8Array(r.contract)); } catch { continue; }
      if (Buffer.from(e.playerPubkey).toString('hex') === want && (at === null || Number(r.joined_ms) < at)) at = Number(r.joined_ms);
    }
    return at;
  }

  /** Every identity a name record of that round names (hex), for who sits at its table first (kanban #1645). */
  namedIdentitiesOfRound(roundIdBytes) {
    const out = new Set();
    for (const r of this.db.prepare('SELECT record FROM lobby_names WHERE round_id = ?').iterate(Buffer.from(roundIdBytes))) {
      const b = new Uint8Array(r.record);
      if (b.length >= 96) out.add(Buffer.from(b.subarray(64, 96)).toString('hex'));
    }
    return out;
  }

  namedIdentityOf(roundIdBytes, playerPubkeyBytes) {
    const r = this.db.prepare('SELECT record FROM lobby_names WHERE round_id = ? AND player_pubkey = ?').get(Buffer.from(roundIdBytes), Buffer.from(playerPubkeyBytes));
    if (!r) return null;
    // the record's layout (lobby-name.js encodeLobbyName): round id (32), player key (32), identity key (32), ...
    const b = new Uint8Array(r.record);
    return b.length >= 96 ? Buffer.from(b.subarray(64, 96)).toString('hex') : null;
  }

  /**
   * THE IDENTITY A PLAYER CONSENTED TO FOR A ROUND (kanban #1278; audit 5 #1401): the identity its name record names, only where that record carries
   * the identity's own signature (identity_sig) - taken at the join, before the entry close (#1213/#1263/#1267). Hex, or null.
   */
  consentedIdentityOf(roundIdBytes, playerPubkeyBytes) {
    const r = this.db.prepare('SELECT record, identity_sig FROM lobby_names WHERE round_id = ? AND player_pubkey = ?').get(Buffer.from(roundIdBytes), Buffer.from(playerPubkeyBytes));
    if (!r || !r.identity_sig) return null;
    const b = new Uint8Array(r.record);
    return b.length >= 96 ? Buffer.from(b.subarray(64, 96)).toString('hex') : null;
  }

  /**
   * THE ROUNDS A CONSENTED NAME RECORD NAMES AN IDENTITY IN (kanban #2167): [{ roundId, playerPubkey }] - held at the join, before the round's
   * reveals (and their h2h_identities rows) reach this seat, so a round still being decided here is seen as the round before in its match.
   */
  roundsNamingIdentity(identity) {
    return this.db.prepare('SELECT round_id, player_pubkey FROM lobby_names WHERE identity_sig IS NOT NULL AND substr(record, 65, 32) = ?').all(Buffer.from(identity))
      .map((r) => ({ roundId: new Uint8Array(r.round_id), playerPubkey: new Uint8Array(r.player_pubkey) }));
  }

  /** A head-to-head entry's identity, kept once: the key and its signature over matchProofId. */
  putIdentity({ roundId, entryId, identity, sig }) {
    return this.db.prepare('INSERT OR IGNORE INTO h2h_identities (entry_id, round_id, identity, sig) VALUES (?, ?, ?, ?)')
      .run(Buffer.from(entryId), Buffer.from(roundId), Buffer.from(identity), Buffer.from(sig)).changes === 1;
  }

  identityOf(entryIdBytes) {
    const r = this.db.prepare('SELECT identity, sig FROM h2h_identities WHERE entry_id = ?').get(Buffer.from(entryIdBytes));
    return r ? { identity: new Uint8Array(r.identity), sig: new Uint8Array(r.sig) } : null;
  }

  /** The rounds an identity named an entry in, newest entry first: [{ roundId, entryId }]. */
  roundsOfIdentity(identity) {
    return this.db.prepare('SELECT round_id, entry_id FROM h2h_identities WHERE identity = ?').all(Buffer.from(identity))
      .map((r) => ({ roundId: new Uint8Array(r.round_id), entryId: new Uint8Array(r.entry_id) }));
  }

  /**
   * The rounds an identity is a side of only through its consented name record (kanban #2280): the rounds whose lobby_names record, with the
   * identity's own signature, names it (record bytes 64..96, lobby-name.js) - a forfeiter sent no reveal, so h2h_identities holds no row for him
   * there, yet matchOf names his side by that record (#1401). [{ roundId }].
   */
  roundsOfConsentedIdentity(identity) {
    return this.db.prepare('SELECT DISTINCT round_id FROM lobby_names WHERE identity_sig IS NOT NULL AND length(record) >= 96 AND substr(record, 65, 32) = ?')
      .all(Buffer.from(identity)).map((r) => ({ roundId: new Uint8Array(r.round_id) }));
  }

  /** A head-to-head entry's stood reveal, kept once: a second for the same entry changes nothing. */
  // `proof` (kanban #4381): the session key's signature over the reveal (entry-proof.js revealProofDigest), kept and served on with it
  putReveal({ roundId, entryId, move, salt, receivedMs = Date.now(), proof = null }) {
    return this.db.prepare('INSERT OR IGNORE INTO head_to_head_reveals (round_id, entry_id, move, salt, received_ms, proof) VALUES (?, ?, ?, ?, ?, ?)')
      .run(Buffer.from(roundId), Buffer.from(entryId), move, Buffer.from(salt), receivedMs, proof instanceof Uint8Array ? Buffer.from(proof) : null).changes === 1;
  }

  /**
   * A HEAD-TO-HEAD ROUND'S ONE DECISION (kanban #2625): kept once - the first decision stands, a second changes nothing - and
   * read back as stored ({ results, reveals } as JSON), or null while the round is undecided here.
   */
  keepHeadToHeadDecision(roundIdBytes, decision) {
    this.db.prepare('INSERT OR IGNORE INTO head_to_head_decisions (round_id, decision) VALUES (?, ?)').run(Buffer.from(roundIdBytes), JSON.stringify(decision));
    return this.headToHeadDecision(roundIdBytes);
  }

  headToHeadDecision(roundIdBytes) {
    const r = this.db.prepare('SELECT decision FROM head_to_head_decisions WHERE round_id = ?').get(Buffer.from(roundIdBytes));
    return r ? JSON.parse(r.decision) : null;
  }

  /** Every reveal this seat holds for a round: [{ entryId, move, salt, receivedMs, proof (64 bytes or null, kanban #4381) }]. */
  revealsOf(roundIdBytes) {
    return this.db.prepare('SELECT entry_id, move, salt, received_ms, proof FROM head_to_head_reveals WHERE round_id = ? ORDER BY entry_id')
      .all(Buffer.from(roundIdBytes)).map((r) => ({ entryId: new Uint8Array(r.entry_id), move: Number(r.move), salt: new Uint8Array(r.salt), receivedMs: Number(r.received_ms),
        proof: r.proof ? new Uint8Array(r.proof) : null }));
  }

  /** Every standing attestation this seat holds for a round, oldest first. */
  outcomeAttestations(roundIdBytes) {
    return this.db.prepare('SELECT body_id, outcome, observed_ms, bytes, received_ms, taken_ms, words FROM outcome_attestations WHERE round_id = ? ORDER BY received_ms, body_id')
      .all(Buffer.from(roundIdBytes));
  }

  /** The backfill's counted tries at a round it could not rebuild: { tries, lastMs }, or null. */
  backfillTry(roundIdBytes) {
    const r = this.db.prepare('SELECT tries, last_ms FROM donation_backfill_tries WHERE round_id = ?').get(Buffer.from(roundIdBytes));
    return r ? { tries: Number(r.tries), lastMs: Number(r.last_ms) } : null;
  }

  putBackfillTry(roundIdBytes, tries, atMs) {
    this.db.prepare('INSERT OR REPLACE INTO donation_backfill_tries (round_id, tries, last_ms) VALUES (?, ?, ?)')
      .run(Buffer.from(roundIdBytes), Number(tries), Number(atMs));
  }

  /** The backfill's marker: a recovered settlement already passed over, so it is never asked again. */
  donationBackfilled(roundIdBytes) {
    return !!this.db.prepare('SELECT 1 FROM donation_backfill WHERE round_id = ?').get(Buffer.from(roundIdBytes));
  }

  markDonationBackfilled(roundIdBytes, { indexed = 0, why = null } = {}) {
    this.db.prepare('INSERT OR REPLACE INTO donation_backfill (round_id, indexed, why, made_ms) VALUES (?, ?, ?, ?)')
      .run(Buffer.from(roundIdBytes), Number(indexed), why, this.now());
  }

  /** The entry a verified donation output at this outpoint already pays for, or null: one output is one entry's. */
  donationOutputAt(outpoint) {
    const r = this.db.prepare('SELECT entry_id FROM donation_outputs WHERE outpoint = ?')
      .get(`${Buffer.from(outpoint.txid).toString('hex')}:${outpoint.outIdx}`);
    return r ? { entryId: new Uint8Array(r.entry_id) } : null;
  }

  /**
   * WHAT A RECIPIENT KEY WAS DONATED, oldest first (verified_ms, then outpoint), from `sinceMs`: every output this signer node verified
   * for it, or the first `limit` of them. EVERY ROW BY DEFAULT (kanban #3949, audit settle r2 #1): the read was cut at the oldest 5000, and
   * the reserve key's rows are never deleted (no one signs a read receipt with it), so past 5000 rows every newer reserve payment was left
   * out of GET /reserves, the funding caps, a payout's inputs and the moves - and once the oldest were spent the reserves read 0 for good.
   * Only the public GET /donations listing passes a limit (DONATIONS_LISTED).
   */
  donationsFor(recipientHex, sinceMs = 0, { limit = Infinity } = {}) {
    const cap = Number.isSafeInteger(limit) && limit > 0 ? limit : null;
    // READ ONCE PER CHANGE OF THE TABLE (kanban #576, measured on test host seat 1: GET /reserves - every seat asks every other every
    // 2 min - allocated ~218 MB/min here, each row's stored entry decoded again on every call): a recipient's whole list is kept until
    // a row is added, replaced or deleted (the table's newest rowid and its count), and handed out as a new array of the same rows
    const all = !(Number(sinceMs) > 0);
    const keptAs = `${String(recipientHex).toLowerCase()}${cap ? `|${cap}` : ''}`;   // a cut list is kept apart from the whole one
    if (all) {
      this._donationStamp ||= this.db.prepare('SELECT max(rowid) AS m, count(*) AS n FROM donation_outputs');
      const st = this._donationStamp.get(), tag = `${st.m}:${st.n}`;
      if (this._donationTag !== tag) { this._donationTag = tag; this._donationKept = new Map(); }
      const was = this._donationKept.get(keptAs);
      if (was) return was.slice();
    }
    // AND WHO SENT IT (2026-10-05): the entry's player key, read from the stored entry; whether that key
    // is also on the Fedimint contract (its payment image) or the contract carries the zero image of an older page.
    // kanban #4362 (audit #4138 settle a10-1-1): an entry's player key never changes, so it is read and decoded once per entry - a stranger's
    // ?since= read of a key with 5,000 rows decoded every row's stored entry again (90 ms a request on the seat's loop). At most 16,384 kept.
    this._donationPlayers ||= new Map();
    const playerOf = (entryId) => {
      const k = Buffer.from(entryId).toString('hex');
      if (this._donationPlayers.has(k)) return this._donationPlayers.get(k);
      const e = this.entry(entryId);
      let pk = null; try { pk = e ? Buffer.from(decodeEntryContract(e).playerPubkey).toString('hex') : null; } catch { pk = null; }
      if (e) { this._donationPlayers.set(k, pk); if (this._donationPlayers.size > 16384) this._donationPlayers.delete(this._donationPlayers.keys().next().value); }
      return pk;
    };
    const rows = this.db.prepare(`SELECT outpoint, entry_id, round_id, federation_id, amount_msat, contract_id, verified_ms, sender_on_contract, image, item, parts, peer FROM donation_outputs WHERE recipient_pk = ? AND verified_ms >= ? ORDER BY verified_ms, outpoint${cap ? ' LIMIT ?' : ''}`)
      .all(String(recipientHex).toLowerCase(), Math.max(0, Math.floor(Number(sinceMs) || 0)), ...(cap ? [cap] : []))
      .map((r) => ({ outpoint: r.outpoint, entryId: Buffer.from(r.entry_id).toString('hex'), roundId: Buffer.from(r.round_id).toString('hex'),
        federationId: Buffer.from(r.federation_id).toString('hex'), amountMsat: r.amount_msat, contractId: r.contract_id, verifiedMs: Number(r.verified_ms),
        playerKey: playerOf(new Uint8Array(r.entry_id)) || r.image || null, senderOnContract: r.sender_on_contract === 1, ...(r.item ? { item: r.item } : {}),
        ...(r.peer === 1 ? { peer: true } : {}),   // kanban #3844: only a peer vouched for its round id
        // a market's donation: each filled order's part (kanban #580)
        ...(r.parts ? (() => { try { return { parts: JSON.parse(r.parts) }; } catch { return {}; } })() : {}) }));
    // kanban #4362: a key with no rows is not kept (a stranger's made-up keys), and at most 4,096 keys are (the oldest kept goes first)
    if (all && rows.length) { this._donationKept.set(keptAs, rows); if (this._donationKept.size > 4096) this._donationKept.delete(this._donationKept.keys().next().value); }
    return all ? rows.slice() : rows;
  }

  /**
   * THE DEV HAS READ THEM (2026-10-05 08:15-08:17): the rows of these outpoints, for this recipient key
   * only, deleted entirely - round id, entry, sender, amount. The durable record is the dev client's. Answers how many went.
   */
  deleteDonationsRead(recipientHex, outpoints) {
    const del = this.db.prepare('DELETE FROM donation_outputs WHERE recipient_pk = ? AND outpoint = ?');
    let n = 0;
    for (const o of outpoints) n += del.run(String(recipientHex).toLowerCase(), String(o)).changes;
    return n;
  }

  /** The entry a verified fee lock at this outpoint already pays for, or null (never returned as refused). */
  feeLockAt(outpoint) {
    const r = this.db.prepare('SELECT entry_id FROM fee_locks WHERE outpoint = ?')
      .get(`${Buffer.from(outpoint.txid).toString('hex')}:${outpoint.outIdx}`);
    return r ? { entryId: new Uint8Array(r.entry_id) } : null;
  }

  /**
   * THE ENTRY THAT FIRST NAMED THIS LOCK OUTPOINT HERE (kanban #1489), IN ANY ROUND (kanban #1692, #1758): the earliest entry this seat took (by
   * joined_ms, then rowid) whose `kind` ('stake' | 'fee') lock outpoint is `outpoint` - in every round it holds, not only `roundIdBytes`: every round
   * on the same seats has the same claim key, so a copy of a player's entry into another round matched the player's lock as well. With
   * `playerPubkey`, only entries of that player key count: a lock's refund key is its entry's player key, so an entry of another key can never be
   * staked by it and does not take it from the player. Market-cancelled entries are skipped. Answers { entryId, joinedMs, bytes } or null.
   */
  // `fits(bytes)` (kanban #2069, #2088): when given, only entries it answers true for count - the signer drops namers that provably
  // cannot be the lock's own (another stake point than the lock commits to)
  firstNamingOfLock(roundIdBytes, kind, outpoint, playerPubkey = null, fits = null) {
    const field = kind === 'fee' ? 'feeLockOutpoint' : 'stakeLockOutpoint';
    const key = `${Buffer.from(outpoint.txid).toString('hex')}:${outpoint.outIdx}`;
    const ofKey = (pk) => !playerPubkey || Buffer.from(pk || new Uint8Array(0)).equals(Buffer.from(playerPubkey));
    let best = null;
    const consider = (entryIdBytes, joinedMs, rowid, bytes) => {
      if (typeof fits === 'function' && !fits(bytes, entryIdBytes, joinedMs, rowid)) return;
      if (best && (best.joinedMs < joinedMs || (best.joinedMs === joinedMs && best.rowid <= rowid))) return;
      best = { entryId: new Uint8Array(entryIdBytes), joinedMs, rowid, bytes };
    };
    // every round, by the index written as entries are kept
    for (const r of this.db.prepare(
      'SELECT n.entry_id, n.player_pk, e.joined_ms, e.rowid AS rid, e.contract FROM entry_lock_names n JOIN entries e ON e.entry_id = n.entry_id '
        + 'WHERE n.kind = ? AND n.outpoint = ? AND n.entry_id NOT IN (SELECT entry_id FROM market_cancels)').iterate(kind, key))
      if (ofKey(r.player_pk)) consider(r.entry_id, Number(r.joined_ms), Number(r.rid), new Uint8Array(r.contract));
    // and this round's own entries, which covers entries kept before the index existed
    if (roundIdBytes) {
      for (const r of this.db.prepare(
        'SELECT entry_id, contract, joined_ms, rowid AS rid FROM entries WHERE round_id = ? AND entry_id NOT IN (SELECT entry_id FROM market_cancels)')
        .iterate(roundIdBytes)) {
        // a stored row that no longer decodes names no lock (kanban #1889): it is not in its round (entriesOf)
        const [d] = decodedEntryRows([r]);
        if (!d) continue;
        const e = d.entry;
        const o = e[field];
        if (o && same(o.txid, outpoint.txid) && o.outIdx === outpoint.outIdx && ofKey(e.playerPubkey))
          consider(r.entry_id, Number(r.joined_ms), Number(r.rid), new Uint8Array(r.contract));
      }
    }
    return best ? { entryId: best.entryId, joinedMs: best.joinedMs, bytes: best.bytes } : null;
  }

  /**
   * EVERY ENTRY OF THIS ROUND NAMING THIS LOCK OUTPOINT HERE (kanban #4121): their ids, in the order this seat took them. Entries are unsigned,
   * so a stranger's copy of a player's entry (a fresh session key, every lock field the same) can come first; a door that acts for "the entry
   * the lock belongs to" asks about each, not only the first.
   */
  entriesNamingLock(roundIdBytes, kind, outpoint) {
    const seen = new Map();
    this.firstNamingOfLock(roundIdBytes, kind, outpoint, null, (bytes, eid, joinedMs, rowid) => {
      const k = Buffer.from(eid).toString('hex');
      if (!seen.has(k)) seen.set(k, { entryId: new Uint8Array(eid), joinedMs, rowid });
      return false;
    });
    const rid = Buffer.from(roundIdBytes).toString('hex');
    return [...seen.values()].filter((x) => { const e = this.entry(x.entryId); if (!e) return false; try { return Buffer.from(decodeEntryContract(new Uint8Array(e)).roundId).toString('hex') === rid; } catch { return false; } })
      .sort((a, b) => a.joinedMs - b.joinedMs || a.rowid - b.rowid).map((x) => x.entryId);
  }

  /** The id of the entry that first named this lock outpoint here, in any round (firstNamingOfLock), or null. */
  firstEntryNamingLock(roundIdBytes, kind, outpoint, playerPubkey = null) {
    const f = this.firstNamingOfLock(roundIdBytes, kind, outpoint, playerPubkey);
    return f ? f.entryId : null;
  }

  /**
   * KEEPS THE PLAYER'S CLAIM ON AN ENTRY'S LOCKS (kanban #1897, #1938; protocol lock-claim.js), once it is checked: `sig` is a BIP-340 signature by
   * the entry's stake point over lockClaimDigest(entry id). `bytes`: the entry's bytes when this seat does not hold it (a claim a peer showed).
   * Answers { ok, why }.
   */
  putLockClaim(entryIdBytes, sig, bytes = null) {
    const held = bytes || this.entry(entryIdBytes);
    if (!held) return { ok: false, why: 'this node holds no such entry' };
    const ok = lockClaimHolds(new Uint8Array(held), entryIdBytes, sig);
    if (!ok.ok) return ok;
    this.db.prepare('INSERT OR IGNORE INTO lock_claims (entry_id, sig) VALUES (?, ?)').run(Buffer.from(entryIdBytes), Buffer.from(sig));
    return { ok: true, why: 'the claim is the stake point\'s signature over that entry' };
  }

  /** The player's claim on this entry's locks, as kept (64 bytes), or null. */
  lockClaim(entryIdBytes) {
    const r = this.db.prepare('SELECT sig FROM lock_claims WHERE entry_id = ?').get(Buffer.from(entryIdBytes));
    return r ? new Uint8Array(r.sig) : null;
  }

  /**
   * THE CLAIMED ENTRIES NAMING THIS LOCK OUTPOINT HERE (kanban #1897, #1938): every entry this seat holds, in any round, of `playerPubkey`, whose
   * `kind` lock outpoint is `outpoint` and whose claim is kept - in the order this seat took them (joined_ms, then rowid). Market-cancelled entries
   * are skipped. Answers [{ entryId, joinedMs, bytes, sig }].
   */
  claimedNamingsOfLock(kind, outpoint, playerPubkey) {
    const key = `${Buffer.from(outpoint.txid).toString('hex')}:${outpoint.outIdx}`;
    const out = [];
    for (const r of this.db.prepare(
      'SELECT n.entry_id, n.player_pk, e.joined_ms, e.contract, c.sig FROM entry_lock_names n JOIN entries e ON e.entry_id = n.entry_id '
        + 'JOIN lock_claims c ON c.entry_id = n.entry_id WHERE n.kind = ? AND n.outpoint = ? AND n.entry_id NOT IN (SELECT entry_id FROM market_cancels) '
        + 'ORDER BY e.joined_ms, e.rowid').iterate(kind, key)) {
      if (playerPubkey && !Buffer.from(r.player_pk).equals(Buffer.from(playerPubkey))) continue;
      out.push({ entryId: new Uint8Array(r.entry_id), joinedMs: Number(r.joined_ms), bytes: new Uint8Array(r.contract), sig: new Uint8Array(r.sig) });
    }
    return out;
  }

  /**
   * EVERY ROUND THIS SEAT STORED A STAKE OR FEE LOCK AT THIS OUTPOINT FOR (kanban #2417, a44 refute of #1757/#2176): stake_locks and fee_locks
   * are this seat's own tables, so one outpoint can sit under entries of two rounds here (a player names his round-1 lock in a round-2 entry at
   * a seat that never stored it for round 1). Round ids as lowercase hex, distinct.
   */
  lockRoundsAt(outpointStr) {
    const o = String(outpointStr).toLowerCase();
    const rows = this.db.prepare('SELECT round_id FROM stake_locks WHERE lower(outpoint) = ? UNION SELECT round_id FROM fee_locks WHERE lower(outpoint) = ?').all(o, o);
    return [...new Set(rows.map((r) => Buffer.from(r.round_id).toString('hex')))];
  }

  /** The entry a verified lock at this outpoint already stakes, or null: one lock is one entry. */
  /**
   * THE ENTRY A LOCK STAKES HERE, AS THE REFUSED-ROUND RETURN OF ROUND `roundIdBytes` READS IT (kanban #4136, audit #1489 r51-entry-1): stakeLockAt,
   * except a stake held only by an entry of ANOTHER round that carries no lock claim (#1897: the stake point's own signature, which the page always
   * sends) and names the lock's image as its stake point, while a handout of this round has that A0 and refunds to the lock's refund key. Entries
   * are unsigned: a stranger copied a refused round's player's public A0 and key into a forged handout of a live round of the same committee,
   * posted a lockless entry naming the player's lock and handed its public fields to POST /lock - and the return was refused for good.
   * `fields`: the lock's decoded fields ({ paymentImage, refundPk }).
   */
  stakeLockHolding(outpoint, roundIdBytes, fields) {
    const at = this.stakeLockAt(outpoint);
    if (!at) return null;
    let e; try { e = decodeEntryContract(new Uint8Array(this.entry(at.entryId))); } catch { return at; }
    const img = (fields && fields.paymentImage) || {};
    if (!e || toHex(e.roundId) === toHex(roundIdBytes) || this.lockClaim(at.entryId)) return at;
    // A STAKE THIS SEAT COUNTS IS NEVER A STRANGER'S COPY (kanban #4750, audit #1489 wf20-c1-pat-entry-2): the lock claim is the player's own
    // optional word, not the proof the holder is the stake's owner - a player staked and counted in a live round without POST /lock-claim dealt a
    // handout of an older round of the same committee with his own A0 and had his live stake lock kept and forfeited as that round's refused lock
    if (this.stakeSeen(at.entryId)) return at;
    if (!(img.kind === 'point' && img.bytes instanceof Uint8Array && e.stakePoint && toHex(e.stakePoint) === toHex(img.bytes))) return at;
    let refund; try { refund = toHex(fields.refundPk); } catch { return at; }
    return this.handoutsWithA0(roundIdBytes, toHex(img.bytes)).some((h) => h.refund === refund) ? null : at;
  }

  stakeLockAt(outpoint) {
    const r = this.db.prepare('SELECT entry_id FROM stake_locks WHERE outpoint = ?')
      .get(`${Buffer.from(outpoint.txid).toString('hex')}:${outpoint.outIdx}`);
    return r ? { entryId: new Uint8Array(r.entry_id) } : null;
  }

  /**
   * THE COMPLETE PROOF OF A FILED RECORD (5A.3B, kanban #1065), kept here under H(fraud_proof) as a relay keeps one: the record, the round's contract and, where `entryIdBytes` names an entry, its contract
   * and the objection that held (`bundle`, by default the one against the first run). A row from before bundles were kept has none, and no checker can judge it. Answers { id, bytes }.
   */
  fraudProof(roundIdBytes, entryIdBytes, evidence, bundle = entryIdBytes ? this.objectionBundle(roundIdBytes, entryIdBytes) : null) {
    const row = this.get(roundIdBytes);
    const bytes = encodeFraudProof({ evidence, contract: new Uint8Array(row.contract), ...(entryIdBytes ? { entry: this.entry(entryIdBytes) || undefined } : {}), ...(bundle ? { bundle } : {}) });
    const id = fraudProofHash(bytes);
    this.relayPut(id, bytes);
    return { id, bytes };
  }

  /** A transcript kept as a relay, under the hash its bytes have (checked by the door). */
  // `of`: { entryId, roundId, named } of a transcript (kanban #1725, #1795): the door's caps per entry and per round count by them;
  // a copy taken again once a held result names it is marked named (it no longer counts against the unnamed caps)
  // `of.capped` (kanban #2388): a transcript the committee does not agree on, counted in the RELAY_CAPPED_MOST pool (relayedCappedBytes);
  // `of` given as a bare boolean is `capped` alone (the a45 #2388 call)
  relayPut(hashBytes, bytes, of = {}) {
    if (typeof of === 'boolean') of = { capped: of };
    // `of.accused` (kanban #1917): a slash proof's accused node - set on slash rows only, which then count in the slash share alone
    const ch = this.db.prepare('INSERT OR IGNORE INTO relayed (hash, bytes, seen_ms, entry_id, round_id, named, accused, capped) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(hashBytes, bytes, this.now(), of.entryId || null, of.roundId || null, of.named ? 1 : 0, of.accused || null, of.capped ? 1 : 0).changes;
    if (!ch && of.named) this.db.prepare('UPDATE relayed SET named = 1 WHERE hash = ?').run(hashBytes);
    return ch;
  }

  /**
   * A federation slash proof the federation records checked (server.js keepProof, kanban #1062), kept by its hash for as long as its
   * slash can be audited (kanban #4832): the relay prune leaves it until `kept_until`, FEDERATION_PROOF_KEEP_MS after it was kept here
   * last. Answers whether a new row was written.
   */
  keepFederationProof(hashBytes, bytes) {
    const until = Number(this.now()) + FEDERATION_PROOF_KEEP_MS;
    const ch = this.relayPut(hashBytes, bytes);
    this.db.prepare('UPDATE relayed SET kept_until = MAX(COALESCE(kept_until, 0), ?) WHERE hash = ?').run(until, hashBytes);
    return ch;
  }

  /** Whether a copy is kept under that hash already (the door takes it again without counting it twice). */
  relayHas(hashBytes) {
    return !!this.db.prepare('SELECT 1 FROM relayed WHERE hash = ?').get(hashBytes);
  }

  /**
   * The relayed bytes no held result names (kanban #1725, #1795): of one entry, of one round, or all of them (`{}`). Slash proofs
   * (no entry) are not among them.
   */
  // kanban #2055, #2073: every one of these counts a row's cost (LENGTH(bytes) + RELAY_ROW_COST, store.js relayRowCost), not its bytes
  // alone; the whole-pool totals are read from relayed_tally (kept by triggers), not summed over every row
  relayedUnnamedBytes({ entryId = null, roundId = null } = {}) {
    if (entryId) return Number(this.db.prepare(`SELECT COALESCE(SUM(LENGTH(bytes) + ${RELAY_ROW_COST}), 0) AS n FROM relayed WHERE entry_id = ? AND named = 0`).get(entryId).n);
    if (roundId) return Number(this.db.prepare(`SELECT COALESCE(SUM(LENGTH(bytes) + ${RELAY_ROW_COST}), 0) AS n FROM relayed WHERE round_id = ? AND named = 0 AND accused IS NULL`).get(roundId).n);   // kanban #1917: slash rows name a round too
    return this.#relayTally('unnamed');
  }

  #relayTally(k) {
    const row = this.db.prepare('SELECT n FROM relayed_tally WHERE k = ?').get(k);
    return row ? Number(row.n) : 0;
  }

  /**
   * The relayed slash proofs' bytes (kanban #1917, refute 2 of #1532): against one accused node in one round, or all of them (`{}`).
   * They have their own share of the pool (RELAY_SLASH_RESERVE), and transcripts count without them (relayedTranscriptBytes).
   */
  // `{ accused }` alone (kanban #2055, #2073): against that node over ALL rounds - the door's cap on what one node can park there
  relayedSlashBytes({ roundId = null, accused = null } = {}) {
    if (roundId && accused) return Number(this.db.prepare(`SELECT COALESCE(SUM(LENGTH(bytes) + ${RELAY_ROW_COST}), 0) AS n FROM relayed WHERE round_id = ? AND accused = ?`).get(roundId, accused).n);
    if (accused) return Number(this.db.prepare(`SELECT COALESCE(SUM(LENGTH(bytes) + ${RELAY_ROW_COST}), 0) AS n FROM relayed WHERE accused = ?`).get(accused).n);
    return this.#relayTally('slash');
  }

  /** The relayed bytes that are not slash proofs: transcripts and reveal records (kanban #1917). */
  relayedTranscriptBytes() {
    return this.#relayTally('transcript');   // kanban #2055, #2073
  }

  /** The bytes kept in the capped pool: transcripts the committee does not agree on (kanban #2388). */
  relayedCappedBytes() {
    return Number(this.db.prepare('SELECT COALESCE(SUM(LENGTH(bytes)), 0) AS n FROM relayed WHERE capped = 1').get().n);
  }

  /**
   * A SLASH PROOF KEPT AS A RELAY, AT MOST ONE PER SLOT (kanban #2248, a45 refute of #1816; #2344). `accused` is
   * round id || accused node || entry id || door (3 result, 4 re-run), or || player || door (1, 2) for a proof about no held entry (#2381). Returns 'kept', 'same' (this proof is already the one kept)
   * or 'other' (another proof about the same signed result is kept; nothing stored).
   */
  relaySlashPut(accused, proofId, bytes, of = {}) {
    const was = this.relaySlashOf(accused);
    if (was) return Buffer.from(was).equals(Buffer.from(proofId)) ? 'same' : 'other';
    transact(this.db, () => {
      this.db.prepare('INSERT INTO relayed_slash (accused, proof_id) VALUES (?, ?)').run(accused, proofId);
      this.relayPut(proofId, bytes, of);
    });
    return 'kept';
  }

  /**
   * A BETTER-HOLDING PROOF TAKES THE SLOT (kanban #2344): the slot named `accused` points at `proofId` instead of `wasId`, and its bytes are
   * kept beside the old ones, or in their stead when nobody can judge the old proof (`leaves`, kanban #7599). Returns 'kept', or 'other' when the slot no longer
   * names `wasId` (a racing PUT took it).
   */
  relaySlashReplace(accused, wasId, proofId, bytes, of = {}, { leaves = false } = {}) {
    return transact(this.db, () => {
      const n = this.db.prepare('UPDATE relayed_slash SET proof_id = ? WHERE accused = ? AND proof_id = ?').run(proofId, accused, wasId).changes;
      if (n && leaves) this.db.prepare('DELETE FROM relayed WHERE hash = ?').run(wasId);
      if (n) this.relayPut(proofId, bytes, of);
      return n ? 'kept' : 'other';
    });
  }

  /** Is that relayed row counted in this accused node's share? (One fetched for a start is in none.) */
  relaySlashIsOf(proofId, node) {
    return !!this.db.prepare('SELECT 1 FROM relayed WHERE hash = ? AND accused = ?').get(proofId, node);
  }

  /** Does another slot than `accused` name this relayed proof? (Its slot follows what this seat holds of the round, relaySlashPut.) */
  relaySlashElsewhere(accused, proofId) {
    return !!this.db.prepare('SELECT 1 FROM relayed_slash WHERE proof_id = ? AND accused <> ?').get(proofId, accused);
  }

  /** The id of the slash proof kept as a relay in this slot (relaySlashPut's key: round || accused node || player || door), or null. */
  relaySlashOf(accused) {
    const r = this.db.prepare('SELECT proof_id FROM relayed_slash WHERE accused = ?').get(accused);
    return r ? new Uint8Array(r.proof_id) : null;
  }

  /** The bytes this node keeps as a relay, all doors together (kanban #1532: the doors refuse past a cap). */
  relayedBytes() {
    return this.#relayTally('all');   // kanban #2055, #2073: rows' cost, kept by triggers
  }

  relayGet(hashBytes) {
    const row = this.db.prepare('SELECT bytes FROM relayed WHERE hash = ?').get(hashBytes);
    return row ? new Uint8Array(row.bytes) : null;
  }

  /** Every signed result this node holds for a run, its own included. */
  results(roundIdBytes, entryIdBytes) {
    return this.db.prepare(
      'SELECT node_pubkey, result_id, bytes, seen_ms FROM results '
      + 'WHERE round_id = ? AND entry_id = ? ORDER BY node_pubkey')
      .all(roundIdBytes, entryIdBytes)
      .map((r) => ({
        nodePubkey: new Uint8Array(r.node_pubkey),
        resultId: new Uint8Array(r.result_id),
        bytes: new Uint8Array(r.bytes),
        seenMs: r.seen_ms,
      }));
  }

  /**
   * RECORD AN OBJECTION AGAINST A RUN (13A intake only).
   *
   * What an objection COSTS and who may make one is the objection protocol and
   * is not decided here. What is decided here is that the node knows one
   * exists, because the replay queue puts objected runs first and a priority
   * nothing can ever set is a priority that does not exist.
   */
  object(roundIdBytes, entryIdBytes, blockHash = null, bundle = null, seenMs = null) {
    if (!this.get(roundIdBytes)) throw new Error('no such round');
    const e = this.db.prepare('SELECT round_id FROM entries WHERE entry_id = ?').get(entryIdBytes);
    if (!e) throw new Error('no such entry');
    if (!same(new Uint8Array(e.round_id), roundIdBytes)) throw new Error('entry is not in this round');
    return this.db.prepare(
      'INSERT OR IGNORE INTO objections (round_id, entry_id, seen_ms, block_hash, bundle) VALUES (?, ?, ?, ?, ?)')
      .run(roundIdBytes, entryIdBytes, seenMs ?? this.now(), blockHash ? Buffer.from(blockHash) : null, bundle ? Buffer.from(bundle) : null).changes === 1;
  }

  /** The block the objection against this run names (§13A, RULED 2026-09-24), or null. */
  objectedBlock(roundIdBytes, entryIdBytes) {
    const row = this.db.prepare('SELECT block_hash FROM objections WHERE round_id = ? AND entry_id = ?').get(roundIdBytes, entryIdBytes);
    return row && row.block_hash ? new Uint8Array(row.block_hash) : null;
  }

  /** Is there an objection against this run? */
  objected(roundIdBytes, entryIdBytes) {
    return !!this.db.prepare(
      'SELECT 1 FROM objections WHERE round_id = ? AND entry_id = ?')
      .get(roundIdBytes, entryIdBytes);
  }

  /**
   * THE BUNDLE THE OBJECTION AGAINST THIS RUN CARRIED (§13A): checked at the door before it was stored, so a
   * row that has one holds a replay that contradicts the signed result. Null for none, or for a row from before.
   */
  objectionBundle(roundIdBytes, entryIdBytes) {
    const row = this.db.prepare('SELECT bundle FROM objections WHERE round_id = ? AND entry_id = ?').get(roundIdBytes, entryIdBytes);
    return row && row.bundle ? new Uint8Array(row.bundle) : null;
  }

  /** And the one against the agreed re-run. */
  rerunObjectionBundle(roundIdBytes, entryIdBytes) {
    const row = this.db.prepare('SELECT bundle FROM rerun_objections WHERE round_id = ? AND entry_id = ?').get(roundIdBytes, entryIdBytes);
    return row && row.bundle ? new Uint8Array(row.bundle) : null;
  }

  /** When the objection against this run arrived here, or null if none did. */
  objectedAt(roundIdBytes, entryIdBytes) {
    const row = this.db.prepare(
      'SELECT seen_ms FROM objections WHERE round_id = ? AND entry_id = ?')
      .get(roundIdBytes, entryIdBytes);
    return row ? row.seen_ms : null;
  }

  /** An objection being checked (kanban #1173): kept at its arrival, before its replay runs. */
  // ONE ROW, COUNTED PER CHECK (kanban #1845, state audit 2026-11-12): two objections for one entry that reach this seat in the same millisecond share
  // one row (primary key round, entry, arrived_ms). The first check to answer - a cheap junk one, say - dropped that row while the other check was still
  // queued, and finalityStep then read no pending objection and kept FINAL past final_after: the in-time objection was re-dated late. Each check now
  // holds a count on its row and the row goes only when the last check holding it answered. The count lives with the process, as the checks do: a
  // restart clears every row (clearPendingObjections) and the count with them.
  _pendingObjectionKey(roundIdBytes, entryIdBytes, arrivedMs) {
    return `${Buffer.from(roundIdBytes).toString('hex')}:${Buffer.from(entryIdBytes).toString('hex')}:${Number(arrivedMs)}`;
  }

  putPendingObjection(roundIdBytes, entryIdBytes, arrivedMs) {
    if (!this._pendingObjectionRefs) this._pendingObjectionRefs = new Map();
    const k = this._pendingObjectionKey(roundIdBytes, entryIdBytes, arrivedMs);
    this._pendingObjectionRefs.set(k, (this._pendingObjectionRefs.get(k) || 0) + 1);
    this.db.prepare('INSERT OR IGNORE INTO pending_objections (round_id, entry_id, arrived_ms) VALUES (?, ?, ?)')
      .run(Buffer.from(roundIdBytes), Buffer.from(entryIdBytes), Number(arrivedMs));
  }

  /** Its check answered (taken or refused): the pending row goes once no other check of the same arrival still holds it (kanban #1845). */
  dropPendingObjection(roundIdBytes, entryIdBytes, arrivedMs) {
    const refs = this._pendingObjectionRefs;
    const k = this._pendingObjectionKey(roundIdBytes, entryIdBytes, arrivedMs);
    const n = refs ? (refs.get(k) || 0) - 1 : 0;
    if (n > 0) { refs.set(k, n); return; }
    if (refs) refs.delete(k);
    this.db.prepare('DELETE FROM pending_objections WHERE round_id = ? AND entry_id = ? AND arrived_ms = ?')
      .run(Buffer.from(roundIdBytes), Buffer.from(entryIdBytes), Number(arrivedMs));
  }

  /** The earliest arrival of an objection still being checked, no older than `sinceMs` - or null. */
  pendingObjectionAt(roundIdBytes, entryIdBytes, sinceMs = 0) {
    const r = this.db.prepare('SELECT MIN(arrived_ms) AS at FROM pending_objections WHERE round_id = ? AND entry_id = ? AND arrived_ms >= ?')
      .get(Buffer.from(roundIdBytes), Buffer.from(entryIdBytes), Number(sinceMs));
    return r && r.at !== null && r.at !== undefined ? Number(r.at) : null;
  }

  /** A restarted seat's checks are gone with its process: their pending rows go too (kanban #1173). Answers how many. */
  clearPendingObjections() { if (this._pendingObjectionRefs) this._pendingObjectionRefs.clear(); return this.db.prepare('DELETE FROM pending_objections').run().changes; }

  /** The entry FINAL at this seat (kanban #1173): kept once, the first that stood; true when this call kept it. */
  putEntryFinal({ roundId, entryId, runId, finalAfterMs, onRerun = false, atMs }) {
    return this.db.prepare('INSERT OR IGNORE INTO entry_finals (round_id, entry_id, run_id, final_after_ms, on_rerun, at_ms) VALUES (?, ?, ?, ?, ?, ?)')
      .run(Buffer.from(roundId), Buffer.from(entryId), String(runId), Number(finalAfterMs), onRerun ? 1 : 0, Number(atMs)).changes === 1;
  }

  entryFinal(roundIdBytes, entryIdBytes) {
    const r = this.db.prepare('SELECT run_id, final_after_ms, on_rerun, at_ms FROM entry_finals WHERE round_id = ? AND entry_id = ?')
      .get(Buffer.from(roundIdBytes), Buffer.from(entryIdBytes));
    return r ? { runId: r.run_id, finalAfterMs: Number(r.final_after_ms), onRerun: r.on_rerun === 1, atMs: Number(r.at_ms) } : null;
  }

  /**
   * RECORD THE OBJECTION AGAINST AN AGREED RE-RUN (§13A, slice C2b), the same intake as `object` for the second
   * window: one per entry, when it arrived here. Whether it is in time and holds is `resultFinality`'s to say.
   */
  objectRerun(roundIdBytes, entryIdBytes, blockHash = null, bundle = null, seenMs = null) {
    if (!this.get(roundIdBytes)) throw new Error('no such round');
    const e = this.db.prepare('SELECT round_id FROM entries WHERE entry_id = ?').get(entryIdBytes);
    if (!e) throw new Error('no such entry');
    if (!same(new Uint8Array(e.round_id), roundIdBytes)) throw new Error('entry is not in this round');
    return this.db.prepare(
      'INSERT OR IGNORE INTO rerun_objections (round_id, entry_id, seen_ms, block_hash, bundle) VALUES (?, ?, ?, ?, ?)')
      .run(roundIdBytes, entryIdBytes, seenMs ?? this.now(), blockHash ? Buffer.from(blockHash) : null, bundle ? Buffer.from(bundle) : null).changes === 1;
  }

  /** The block the objection against this run's agreed re-run names, or null. */
  rerunObjectedBlock(roundIdBytes, entryIdBytes) {
    const row = this.db.prepare('SELECT block_hash FROM rerun_objections WHERE round_id = ? AND entry_id = ?').get(roundIdBytes, entryIdBytes);
    return row && row.block_hash ? new Uint8Array(row.block_hash) : null;
  }

  /** When the objection against this run's agreed re-run arrived here, or null if none did. */
  rerunObjectedAt(roundIdBytes, entryIdBytes) {
    const row = this.db.prepare(
      'SELECT seen_ms FROM rerun_objections WHERE round_id = ? AND entry_id = ?')
      .get(roundIdBytes, entryIdBytes);
    return row ? row.seen_ms : null;
  }

  /** Which tick numbers are missing between the first and the last stored. */
  gaps(roundIdBytes, entryIdBytes) {
    const rows = this.db.prepare(
      'SELECT tick FROM ticks WHERE round_id = ? AND entry_id = ? ORDER BY tick').all(roundIdBytes, entryIdBytes);
    if (rows.length === 0) return [];
    const have = new Set(rows.map((r) => r.tick));
    const out = [];
    for (let t = rows[0].tick; t <= rows[rows.length - 1].tick; t++) if (!have.has(t)) out.push(t);
    return out;
  }
}
