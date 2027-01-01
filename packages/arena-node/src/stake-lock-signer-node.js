// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A SIGNER NODE VERIFIES THE PLAYER'S STAKE LOCK (v4.6.2 §23.1 step 5).
//
// "STAKE_COMMITTED is recorded once >=5 settlement nodes have VERIFIED the
// locks: the contract id at stake_lock_outpoint (and the fee lock's) equals
// the hash of a contract whose payment_image is the entry's stake_point,
// whose amount is the entry's net stake, whose claim_pk is the attested key,
// whose refund_pk is player_pubkey, and whose expiration is >= lock_height
// + stake_expiry_blocks", lock_height no more than 12 blocks below the height the
// seat verifies at. Seeing the lock is not enough: the player built it. (RULED
// 2026-09-24, option (a): lock_height is the federation-held expiration less 144 -
// the one checked below against blockCount + blocksLeft - and blockCount is the
// verify height handed to lockMatchesEntry.)
//
// This is one signer node's half. The player hands the signer node the contract it locked;
// the signer node asks the federation what it holds at the entry's outpoint (the
// stored contract id and the blocks left to its expiry), hashes the handed
// contract with the stock client's own rule, and requires the two to be one
// contract; then protocol stake-lock.js `lockMatchesEntry` checks every field
// against the entry. Only then is the stake seen - the same record the play
// gate reads, so a verified lock and a held HTLC open play the same way.
//
// THE FEDERATION IS A PORT, as Lightning is: `status(outpoint)` answers
// `{ blockCount, stored: { contractId, blocksLeft } | null }` and
// `contractId(fields)` the stock hash (arena-stake-lock, over the Rust client
// crates). The fee lock is not checked here: its claim hash and the §22A node
// slots wait on a ruling (PRIORITIES).
import { decodeEntryContract, decodeRoundContract, entryFederation } from '../../arena-protocol/src/contracts.js';
import { lockMatchesEntry, lockFieldsMatchEntry, lockFieldsFromJson, lockFieldsToJson } from '../../arena-protocol/src/stake-lock.js';
import { STAKE_EXPIRY_BLOCKS } from '../../arena-protocol/src/constants.js';
import { feeLockPays } from '../../arena-protocol/src/lock-settlement.js';
import { donationOutputsExpected } from '../../arena-protocol/src/donation.js';
import { reservesEntryExpected, paysReserves, giftsInFeeLock, entryGiftsInFee, giftsFeeBps, ROUND_SPLIT_BPS, entryFeeBpsForRound } from '../../arena-protocol/src/reserves.js';
import { namedClaims, namedClaimKeys, arenaLockContractId, arenaLockMatchesEntry, arenaLockValid, lockStallBlocks } from '../../arena-protocol/src/arena-lock.js';
import { networkOf, locksOutliveRound } from '../../arena-protocol/src/constants.js';
import { lockOutlivesRound } from '../../arena-protocol/src/lock-outlives.js';
import { toHex as hexOf } from '../../arena-protocol/src/hash.js';
import { claimReadInput } from '../../arena-protocol/src/named-claim-proof.js';
import { roundSplitBps } from '../../arena-protocol/src/fee-proposal.js';
import { pluginForRound } from './plugins.js';
import { transact } from './store.js';

/**
 * WHETHER THIS ROUND'S GATE MINTS FEE LOCKS (Pick b), by the federation's own fee rule
 * - the same arithmetic the page runs before it locks. Where it mints, a signer node takes no
 * entry without a fee lock and counts no stake whose fee lock it has not verified
 * (2026-09-14, pick (a): refuse at the door - measured before, one entry with no
 * fee lock made the round's one settlement refuse everybody: "an entry's fee lock was
 * never verified, so the fee cannot be claimed").
 */
// `split`: a protocol-27 round's split in force at its census height (kanban #1486)
export async function roundMintsFees({ contract, port, feeBps = undefined, split = undefined }) {
  if (!port || typeof port.fees !== 'function') return { mints: false, why: 'this signer node reads no federation fee rule' };
  const gate = feeLockPays({ contract, fees: await port.fees(), feeBps, split });
  return { mints: gate.pays, why: gate.why };
}

/**
 * A FEDERATION THAT CHARGES A BASE FEE TAKES MONEY THE OPERATOR DID NOT EARN.
 *
 * FEDERATION.md item 4, and 2026-09-15 07:44: "Fedimint base fee is 0 - run the federation with
 * `disable_base_fees`." §22A says it in the spec's own words: "The 2% stays. Fedimint's own base fees are 0:
 * the federation runs with `disable_base_fees`. Lightning `min_htlc` / routing is not a federation fee."
 *
 * A base fee comes out of EVERY input and output of the round's locks - the players' own pool - so it is not
 * a cost of the round, it is a deduction from the stake somebody already committed. The 2% node fee is
 * inclusive and goes to the round's sitting seats for work they did; a base fee goes to the federation for
 * nothing the round asked for, and the operator must not profit from it.
 *
 * `page-lock.js` already refuses to LOCK against such a federation. This is the same refusal on the node, so
 * a signer node does not sit a round whose stakes would be shaved on the way in and out.
 *
 * AN UNKNOWN RULE IS NOT A BASE FEE. A port that answers nothing is the "no fee rule known: no lock" case the
 * client already has - the round simply mints no fee lock - and is not turned into a refusal here.
 */
export function federationTakesNoBaseFee({ fees }) {
  if (!fees || typeof fees.baseMsat !== 'bigint')
    return { ok: true, why: 'no federation fee rule is known, so no base fee is claimed' };
  if (fees.baseMsat > 0n)
    return { ok: false, baseMsat: fees.baseMsat,
      why: `that round's federation charges a base fee of ${fees.baseMsat} msat on every input and output - `
        + 'a federation for BLWP runs with disable_base_fees (FEDERATION.md), and that fee would come out of '
        + 'the players\' own pool' };
  return { ok: true, why: 'that federation charges no base fee' };
}

const zero = (b) => !(b instanceof Uint8Array) || b.every((x) => x === 0);

// The contract a player hands over, as JSON - one encoding, in protocol, which
// the page's bundle writes with.
export { lockFieldsFromJson, lockFieldsToJson };

/**
 * A DONATION OUTPUT AS THE PLAYER'S LOCK TRANSACTION MAKES IT (2026-10-03, FEDERATION.md): a payout contract -
 * the zero hash image, expired from the start, claim and refund key both the recipient's - so only that key can spend
 * it, with `Refund`, at any time. The same shape the settlement pays a winner with (stake-lock main.rs settle).
 */
// THE SENDER ON THE CONTRACT (2026-10-05): `image` is the entry's 32-byte x-only player key, which a
// page from 0.0.2751 writes; zeros as before when none. Nobody holds a preimage of either, so the claim path stays dead and
// the recipient's Refund is the only spend (measured on a regtest federation: kept, redeemed at once).
export const donationContractFields = ({ recipientPk, amountMsat, image = new Uint8Array(32) }) => ({
  paymentImage: { kind: 'hash', bytes: image }, amountMsat, claimPk: recipientPk, refundPk: recipientPk, expiration: 0,
});

/**
 * ANOTHER ENTRY'S CLAIM ON AN OUTPUT, AS THIS SEAT CAN CHECK IT (kanban #2662, #1489 r2-settle-1; outside feedback #057): a row kept at an outpoint
 * blocks an entry only when the entry it names is held here and names that outpoint among its own donation outpoints. A row another seat listed
 * under a made-up entry (GET /reserves?all=1, taken by reservePeerPass after the federation confirmed the contract, not whose it is) refused the
 * real entry's lock at every seat that took it first - one seat stopped honest stakes. Such a row is no claim: the entry that names the outpoint
 * takes it over (putDonationOutputs replaces it).
 */
export function outputClaimedByAnother(round, taken, entryIdBytes, outpoint) {
  if (!taken || Buffer.from(taken.entryId).equals(Buffer.from(entryIdBytes))) return false;
  let other = null;
  try { const bytes = round.entry ? round.entry(taken.entryId) : null; other = bytes ? decodeEntryContract(bytes) : null; } catch { other = null; }
  if (!other) return keptGiftOrPurchase(round, taken.entryId);

  const same = (o) => o && Buffer.from(o.txid).equals(Buffer.from(outpoint.txid)) && BigInt(o.outIdx) === BigInt(outpoint.outIdx);
  return (other.donationOutpoints || []).some(same) || same(other.stakeLockOutpoint) || same(other.feeLockOutpoint);
}

/**
 * A ROW A KEPT GIFT OR A KEPT ITEM PURCHASE OWNS (kanban #4232, audit #4138; the reverse order of #2809): their rows are indexed under the
 * gift's or the purchase's id, which is no entry, so the outputs read as free and an entry's donation was taken over one payment already
 * credited as a gift (or an item's developer share). Such a row is a claim when this seat keeps that gift or purchase itself; a row a peer
 * listed (#2662/#3844) still names nothing kept here and blocks nothing.
 */
function keptGiftOrPurchase(round, ownerId) {
  const db = round && round.db;
  if (!db || !ownerId) return false;
  const id = Buffer.from(ownerId).toString('hex');
  for (const table of ['donation_gifts', 'item_purchases']) {
    try { if (db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(id)) return true; } catch { /* the table is not made yet: nothing kept */ }
  }
  return false;
}

/**
 * THE ENTRY'S DONATION OUTPUTS, CHECKED WITH THE FEDERATION (2026-10-03): for a round whose set pays keys, every
 * output `donationOutputsExpected` pairs - the federation holds, at that outpoint, the payout contract to that key for
 * exactly that share - and none already pays for another entry. Answers the rows to keep, or why the entry's donation
 * is not what its set says. An LNURL round answers none (and refuses outputs it does not name).
 */
export async function verifyDonationOutputs({ round, port, entry, entryIdBytes, recipients, federationId }) {
  if (!recipients) {
    if ((entry.donationOutpoints || []).length) return { ok: false, why: 'this signer node holds no donation set for that round, so it cannot check its donation outputs' };
    return { ok: true, rows: [] };
  }
  const want = donationOutputsExpected(entry, recipients);
  if (!want.ok) return { ok: false, why: `donation: ${want.why}` };
  if (!want.outputs.length) return { ok: true, rows: [] };
  if (!port) return { ok: false, why: 'this node reaches no federation, so it cannot verify a donation output' };
  const rows = [];
  for (const o of want.outputs) {
    const taken = round.donationOutputAt ? round.donationOutputAt(o.outpoint) : null;
    if (outputClaimedByAnother(round, taken, entryIdBytes, o.outpoint))   // kanban #2662: only a held entry that names the outpoint
      return { ok: false, why: 'that donation output already pays for another entry: one output is one entry\'s' };
    // EITHER THE ENTRY'S OWN PLAYER KEY AS THE IMAGE, OR ZEROS (pages already out); any other image is not this entry's
    const sender = entry.playerPubkey instanceof Uint8Array && entry.playerPubkey.length === 32 ? entry.playerPubkey : null;
    const [st, zeroId, keyedId] = await Promise.all([port.status(o.outpoint), port.contractId(donationContractFields(o)),
      sender ? port.contractId(donationContractFields({ ...o, image: sender })) : Promise.resolve(null)]);
    const at = `${Buffer.from(o.outpoint.txid).toString('hex').slice(0, 16)}…:${o.outpoint.outIdx}`;
    if (!st || !st.stored) return { ok: false, why: `donation: the federation holds nothing at ${at}` };
    const stored = String(st.stored.contractId);
    const senderOnContract = keyedId !== null && String(keyedId) === stored;
    if (!senderOnContract && String(zeroId) !== stored)
      return { ok: false, why: `donation: the output at ${at} is not ${o.amountMsat} msat to key ${Buffer.from(o.recipientPk).toString('hex').slice(0, 16)}…` };
    rows.push({ outpoint: o.outpoint, entryId: entryIdBytes, roundId: entry.roundId, federationId, recipientPk: o.recipientPk,
      amountMsat: o.amountMsat, contractId: stored, senderOnContract });
  }
  return { ok: true, rows };
}

/**
 * WHAT AN ENTRY GIVES BESIDE ITS STAKE, CHECKED WITH THE FEDERATION: its donation outputs - and ON PROTOCOL 11 (§27A.9.2, kanban
 *) the developers' 4 % as any donation plus the reserves' 2 %, one output to the entry's federation's reserve key, checked
 * the same way (a payout contract to that key for exactly that amount) and kept beside them as a row for that key.
 */
// `split`: the round's split in force at its census height; unset, today's
export async function verifyEntryGifts({ round, port, entry, contract, entryIdBytes, recipients, reserveKey = null, federationId, split = undefined }) {
  if (!(paysReserves(contract) && entry.reserveOutpoint !== undefined))
    return verifyDonationOutputs({ round, port, entry, entryIdBytes, recipients, federationId });
  const want = reservesEntryExpected({ entry, recipients, reserveKey, ...(split ? { split } : {}) });
  if (!want.ok) return { ok: false, why: `reserves: ${want.why}` };
  const devs = await verifyDonationOutputs({ round, port, entry: { ...entry, donationMsat: entry.donationMsat - want.reserve.amountMsat },
    entryIdBytes, recipients, federationId });
  if (!devs.ok) return devs;
  const res = await verifyDonationOutputs({ round, port, entry: { ...entry, donationMsat: want.reserve.amountMsat, donationOutpoints: [want.reserve.outpoint] },
    entryIdBytes, recipients: [{ recipientPk: reserveKey, shareBps: 10000, label: 'protocol reserves' }], federationId });
  if (!res.ok) return { ok: false, why: res.why.replace(/^donation:/, 'reserves:') };
  return { ok: true, rows: [...devs.rows, ...res.rows.map((r) => ({ ...r, reserve: true }))] };
}

const lockNo = (no, why) => ({ ok: false, no, why });
/**
 * IS THIS A LOCK OF THE ROUND'S FORM, AND DOES THE FEDERATION HOLD EXACTLY IT (kanban #5181, #6252): what a seat asks of a lock no entry here has
 * staked. One way for both forms: a stock contract to the round's one claim key, an Arena lock to its settlement seats' keys in seat order, its
 * threshold and its round id. The form is read first and asks no federation; only its `heldAt(port, outpoint)` does, so a lock that can never fit costs
 * no question. Each answers { ok: true, ... } or { ok: false, no, why }, `no` naming the check. `claimKey()` the round's claim key at this seat,
 * `keyChanged()` why it is another than the lock's (a later key epoch), or null.
 */
export function roundLockForm({ contract, roundId, fields, claimKey, keyChanged = () => null }) {
  const arena = !!fields.arena;
  let arenaId = null;
  if (arena !== namedClaims(contract))
    return lockNo('form', arena ? 'that lock is an Arena lock, and this round locks to the stock contract to one claim key'
      : 'that lock is a stock contract to one claim key, and this round locks to an Arena lock');
  if (arena) {
    const { seatKeys, threshold } = namedClaimKeys(contract);
    if (hexOf(fields.roundId) !== hexOf(roundId)) return lockNo('round', 'that lock names another round than this one');
    if (fields.claimKeys.length !== seatKeys.length || fields.claimKeys.some((k, i) => hexOf(k) !== hexOf(seatKeys[i])))
      return lockNo('keys', 'that lock\'s claim keys are not this round\'s settlement seats in seat order');
    if (fields.threshold !== threshold) return lockNo('threshold', `that lock's threshold ${fields.threshold} is not the round's ${threshold}`);
    const valid = arenaLockValid(fields);   // the federation takes no other
    if (!valid.ok) return lockNo('fields', valid.why);
    try { arenaId = hexOf(arenaLockContractId(fields)); } catch (e) { return lockNo('fields', `that is not an Arena lock: ${e.message}`); }
  } else {
    const claimPk = claimKey();
    if (!(claimPk instanceof Uint8Array) || hexOf(claimPk) !== hexOf(fields.claimPk)) return lockNo('keys', keyChanged() || 'that lock names another claim key than this round\'s');
  }
  const heldAt = async (port, outpoint) => {
    if (arena && !port.arenaStatus) return lockNo('tool', 'this seat\'s federation tool reads no Arena lock');
    const [st, id] = arena ? [await port.arenaStatus(outpoint), arenaId] : await Promise.all([port.status(outpoint), port.contractId(fields)]);
    if (!st || !st.stored) return lockNo('none', 'the federation holds no lock at that outpoint: spent, or never made');
    if (String(id) !== String(st.stored.contractId)) return lockNo('other', 'the lock at that outpoint is not the contract handed over: its id is another');
    // the id hashes both heights, so a stock lock's sum is off only when a block came between the tool's two reads (kanban #2377): named apart, 'count'
    if (fields.expiration !== (arena ? st.stored.expiration : st.blockCount + st.stored.blocksLeft))
      return lockNo(arena ? 'expiration' : 'count', 'that contract\'s expiration is not the one the federation holds');
    if (arena && fields.fallbackAfter !== st.stored.fallbackAfter) return lockNo('fallback', 'that contract\'s fallback height is not the one the federation holds');
    return { ok: true, contractId: String(id) };
  };
  return { ok: true, heldAt };
}

/**
 * §23.1 STEP 5 FOR A PROTOCOL-27 ROUND (kanban #1044 B1): its locks are Arena locks. The federation must run the variant (`gate(contract, federation
 * hex)` -> null or why: a threshold of its guardians at LNv2 >= 1.100), hold at the outpoint exactly the contract handed over (its id, its expiration),
 * and the contract must name this round, its settlement seats in seat order and its threshold, beside every stock field. A stock contract handed
 * for such a round, or an Arena lock for an older one, is refused by name. Answers { ok, contractId, height } or { ok: false, why }.
 */
export async function arenaLockStands({ contract, entry, kind, fields, outpoint, port, gate = null, federationId }) {
  const named = namedClaims(contract);
  if (!named) return fields.arena ? { ok: false, why: `this round locks to the stock contract (protocol ${contract.protocolVersion}): that ${kind} lock is an Arena lock` } : null;
  if (!fields.arena) return { ok: false, why: `this round locks to an Arena lock (protocol 27): that ${kind} lock is a stock contract to one claim key` };
  // (kanban #2752) EVERY CHECK THAT NEEDS NO FEDERATION FIRST: the lock's fields against the entry at height 0 (the freshness check alone needs
  // the federation's height, below) - a hand-over that can never be the entry's lock asks the federation nothing
  { const { seatKeys, threshold } = namedClaimKeys(contract);
    let stall = null; try { stall = lockStallBlocks(networkOf(contract.networkId)); } catch { stall = null; }
    const pre = arenaLockMatchesEntry({ lock: fields, entry, kind, roundId: entry.roundId, seatKeys, threshold, height: 0, expiryBlocks: contract.stakeExpiryBlocks, stallBlocks: stall });
    if (!pre.ok) return pre; }
  if (gate) { const g = await gate(contract, hexOf(federationId)); if (g) return { ok: false, why: g }; }
  if (!port.arenaStatus) return { ok: false, why: 'this node\'s federation tool reads no Arena lock' };
  const st = await port.arenaStatus(outpoint);
  if (!st || !st.stored) return { ok: false, why: `the federation holds no Arena lock at the entry's ${kind}_lock_outpoint` };
  const id = hexOf(arenaLockContractId(fields));
  if (id !== String(st.stored.contractId)) return { ok: false, why: `the lock at that outpoint is not the ${kind} contract handed over: its id is another` };
  if (fields.expiration !== st.stored.expiration) return { ok: false, why: `that ${kind} contract's expiration is not the one the federation holds` };
  const { seatKeys, threshold } = namedClaimKeys(contract);
  if (fields.fallbackAfter !== st.stored.fallbackAfter) return { ok: false, why: `that ${kind} contract's fallback height is not the one the federation holds` };
  // its fallback height: the lock's block count plus the round's network's stall_blocks (spec §23.2, kanban #1281)
  let stallBlocks = null; try { stallBlocks = lockStallBlocks(networkOf(contract.networkId)); } catch { stallBlocks = null; }
  const m = arenaLockMatchesEntry({ lock: fields, entry, kind, roundId: entry.roundId, seatKeys, threshold, height: st.blockCount, expiryBlocks: contract.stakeExpiryBlocks, stallBlocks });
  return m.ok ? { ok: true, contractId: id, height: st.blockCount } : m;
}

/**
 * THE FILER'S LOWER BOUND: THE LOCK'S OWN FUNDING SESSION, FOUND WHEN THE LOCK IS VERIFIED (kanban #1044 B1, rulings #1138 1 (i), #1139 B). When this seat
 * verifies an Arena lock (§23.1 step 5) the lock's funding was accepted before, so it sits in a session no later than the one running now (the session
 * count c0); once a later session finished (the count above c0) this seat reads the federation's signed sessions back - the newest FUNDING_RECENT_SESSIONS,
 * then doubling (16, 32, ...) - until the stake-lock tool's offline reader names the lock's funding, and keeps THAT session as the bound for (round,
 * federation): the lower of what is stored and it, across restarts. The filer starts at the bound and never searches. A funding not found within
 * FUNDING_SEARCH_SESSIONS leaves the lock unread - no filing on it, nothing held against a seat - and is logged; so is a federation whose running session
 * does not finish within `maxWaitMs` (asked every `waitMs`). A failed read never fails the lock; the search runs beside the verification, not in its way.
 * `outpoint` the lock's. Answers the session kept, or null.
 */
export const FUNDING_SEARCH_SESSIONS = 1024;
export const FUNDING_RECENT_SESSIONS = 8;
const searching = new Map();
// ONCE PER LOCK, ONE READ AT A TIME (measured 2026-11-05 on the #1044 devnet: a lock is verified again and again - at entry, at every refresh of its
// standing - and each verification started its own read-back, 9-17 session exports at once and a test laptop load of 150). A lock searched in this process is
// not searched again; the exports of every search run one after another through `lane`, the waits for a session to finish beside it
const searched = new Set();
let lane = Promise.resolve();
// ONE SESSION COUNT PER FEDERATION AT A TIME, KEPT `COUNT_KEEP_MS` (measured the same day: every lock's wait asked its own count every 20 s, seven seats x four
// locks of a round - 28 tool runs a 20 s, each a second of CPU)
const COUNT_KEEP_MS = 15000;
// ONE EXPORT OF A RANGE SERVES EVERY LOCK SEARCHING IT (the same day: the four locks of a round at seven seats each exported the same 8, 16, ... sessions):
// the fundings a read named, by (federation, from, count), the last few kept
const rangesRead = new Map();
const counts = new Map();
const countOf = (port, fid, now, keepMs = COUNT_KEEP_MS) => {
  const kept = counts.get(fid);
  if (kept && (kept.pending || now() - kept.at < keepMs)) return kept.value;
  const value = Promise.resolve().then(() => port.sessionCount()).then((c) => Number(c));
  const entry = { at: now(), value, pending: true };
  counts.set(fid, entry);
  value.then(() => { entry.pending = false; entry.at = now(); }, () => { counts.delete(fid); });
  return value;
};
/** ONE SESSION READ AT A TIME IN THIS SEAT: the funding searches and the filer's reads (settlement.js) queue on the same lane. */
export function inSessionLane(fn) { const turn = lane.then(fn); lane = turn.catch(() => {}); return turn; }
/** For tests: forget which locks were searched. */
export function forgetLockSearches() { searched.clear(); searching.clear(); counts.clear(); rangesRead.clear(); }
export function keepLockSessionFloor({ round, port, roundId, federationId, outpoint, waitMs = 20000, maxWaitMs = 3600000, countKeepMs = COUNT_KEEP_MS, now = () => Date.now(), log = (l) => console.log(l), sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  if (!round.keepFundingSessionFloor || !round.fundingSessionFloor || !port || typeof port.sessionCount !== 'function'
    || typeof port.sessionExport !== 'function' || typeof port.arenaClaimRead !== 'function' || !outpoint || !(outpoint.txid instanceof Uint8Array)) return Promise.resolve(null);
  const fid = hexOf(federationId);
  const want = `${hexOf(outpoint.txid)}:${String(outpoint.outIdx)}`;
  const key = `${hexOf(roundId)}:${fid}:${hexOf(outpoint.txid)}`;
  if (searching.has(key)) return searching.get(key);
  if (searched.has(key)) return Promise.resolve(null);
  searched.add(key);
  const foundIn = async (from, count) => {
    const rangeKey = `${fid}:${from}:${count}`;
    let fundings = rangesRead.get(rangeKey);
    if (!fundings) {
      const ex = await port.sessionExport({ from });
      const read = await port.arenaClaimRead(claimReadInput({ config: ex.config, firstSession: ex.firstSession, sessions: ex.sessions }));
      fundings = new Map(((read && read.fundings) || []).map((x) => [String(x.outpoint).toLowerCase(), Number(x.session)]));
      rangesRead.set(rangeKey, fundings);
      if (rangesRead.size > 64) rangesRead.delete(rangesRead.keys().next().value);
    }
    return fundings.has(want) ? fundings.get(want) : null;
  };
  const run = (async () => {
    try {
      const count0 = Number(await countOf(port, fid, now, countKeepMs));
      if (!Number.isInteger(count0)) return null;
      // THE SESSION THE FUNDING SITS IN FINISHES FIRST (measured on the #1044 devnet 2026-11-05: sessions of ~4 min, and a search that gave up after 2 min
      // logged every lock of the round "not within 1024 sessions")
      let count = count0;
      for (const until = now() + maxWaitMs; count <= count0;) {
        if (now() > until) { log(`[slash] ${hexOf(roundId).slice(0, 16)}: no session of federation ${fid.slice(0, 16)} finished after ${count0} within ${Math.round(maxWaitMs / 60000)} min: the funding of lock ${want.slice(0, 20)} is not read, nothing is filed on it`); return null; }
        await sleep(waitMs);
        const c = Number(await countOf(port, fid, now, countKeepMs));
        if (Number.isInteger(c)) count = c;
      }
      const readBack = async () => {
        let found = null;
        for (let step = FUNDING_RECENT_SESSIONS; found === null && step <= FUNDING_SEARCH_SESSIONS; step *= 2) {
          found = await foundIn(Math.max(0, count - step), count);
          if (count - step <= 0) break;
        }
        return found;
      };
      const at = await inSessionLane(readBack);
      if (at === null) { log(`[slash] ${hexOf(roundId).slice(0, 16)}: the funding of lock ${want.slice(0, 20)} is not within ${FUNDING_SEARCH_SESSIONS} sessions of federation ${fid.slice(0, 16)}: that lock is unread, nothing is filed on it`); return null; }
      round.keepFundingSessionFloor(roundId, fid, at);
      return at;
    } catch { return null; }
  })();
  searching.set(key, run);
  run.finally(() => searching.delete(key));
  return run;
}

// (NO "HEAD-TO-HEAD FULL" REFUSAL AT /lock, kanban #1588: it refused the lock that would seat one player more HERE, and two seats that saw two
// locks in different orders seated different players and then waited forever for the lock each refused. A valid lock is kept; who is seated is
// round.js seatedEntriesOf's rule - the game's players among the lock-backed entries, the lowest entry ids (kanban #2538), not their locks' order -
// so crossing locks and crossing entries seat the same players at every seat. The /entry door still refuses a new entry once the round seats its players, kanban #1437.)

// A LOCK PULLED FROM A PEER BEFORE ITS ROUND'S LOCK CLOSE AND ANSWERED AFTER IT IS NOT KEPT (kanban #7861): `tooLate` is read right before the writes.
// Kept, its row carried a time past the close, and the threshold's time was taken only for a lock not held at all
const ANSWERED_LATE = 'the federation answered after the lock close of its round';

/**
 * Another entry of the same player key in this round holding a verified lock here (kanban #1215).
 * EITHER KIND BLOCKS EITHER KIND (kanban #1640, state audit 2026-11-12 sm2-entry-3): the check was per kind, so a page that reloaded between its
 * stake lock and its fee lock and PLAYed again under the same player key (join.js playerFor) had entry B's fee lock taken beside entry A's stake
 * lock - then B's stake lock and A's resent fee lock were both refused, neither entry was ever seen, and all four locks waited for their expiry.
 * The key's stake and fee locks now stand on one entry: the entry whose lock (of either kind) stood first owns the key, the other's are refused
 * at the door. `kind` stays for the callers' wording.
 * A FEE LOCK ALONE IS NO HOLD ON A KEY (kanban #6661): a player's key is public, so a stranger put a fee lock alone - 5,000 msat against a stake of
 * 100,000 - under it, for an entry with a lower id, and every seat let the honest player's stake go; his own locks were refused as long as that one
 * stood. Now only an entry with a stake lock keeps others out or takes the key; a fee lock alone stands beside, and its entry takes the key with its
 * stake lock if it is the lower one - so two entries of one player whose locks crossed still meet on that one at every seat (#1640, #2477).
 */
function otherStakedUnderKey(round, entry, entryIdBytes, kind, { yieldNow = false, peerStakedLower = false, except = null, inLockSet = null } = {}) {
  if (typeof round.entriesOf !== 'function') return false;
  const lockOfs = [round.stakeLock, round.feeLock].filter((f) => typeof f === 'function');
  if (!lockOfs.length) return false;
  const me = Buffer.from(entryIdBytes), key = Buffer.from(entry.playerPubkey);
  // `except`: the holder claimTakesBack lets go at the write (kanban #3808) - not yet gone while the lock is verified, and not a second holder
  // kanban #4310: only the entries of this player key are read (round.entriesOfKey), not every entry of the round per junk POST /lock
  const ofKey = typeof round.entriesOfKey === 'function' ? round.entriesOfKey(entry.roundId, entry.playerPubkey) : round.entriesOf(entry.roundId);
  const holders = ofKey.filter((x) => !Buffer.from(x.entryId).equals(me) && Buffer.from(x.entry.playerPubkey).equals(key)
    && !(except && Buffer.from(x.entryId).equals(Buffer.from(except)))
    && lockOfs.some((lockOf) => !!lockOf.call(round, x.entryId)));
  if (!holders.length) return false;
  const seen = (x) => typeof round.stakeSeen !== 'function' || !!round.stakeSeen(x.entryId);
  const staked = holders.filter((x) => (round.stakeLock && !!round.stakeLock(x.entryId)) || seen(x));   // kanban #6661
  // THE KEY'S ENTRY IS THE SAME AT EVERY SEAT (kanban #2477, state audit 2026-11-12 sm1-entry-4): first come per seat was each seat's own arrival
  // order, so two entries of one key (a reload mid-join, the seed on two devices, or on purpose) whose locks crossed were staked one at one seat and
  // the other at another - each seat built another settlement and the round never settled. The entry with the lowest entry id among those whose
  // locks a seat verified owns the key, at every seat alike: a later lock of a lower entry takes the key from a higher one this seat holds (its
  // rows let go, round.yieldEntryLocks, only while nothing was built on them), a lock of a higher entry is refused as before. `yieldNow`: at the
  // write, with no await before it - the holder's rows go now; before the federation is asked only whether they could.
  const outside = outsideSetOf(inLockSet, hexOf(entryIdBytes));
  const passedOver = (x) => !!outside && outside(hexOf(x.entryId));   // kanban #7903
  const lower = (x) => passedOver(x) || Buffer.compare(me, Buffer.from(x.entryId)) < 0;
  const by = (x) => ({ peerStakedLower: passedOver(x) || peerStakedLower });
  const keeps = (id) => keptByItsSet(round, hexOf(id), entry.roundId);
  if (staked.some((x) => keeps(x.entryId) && !keeps(entryIdBytes))) return true;   // kanban #7903
  if (staked.length && (typeof round.yieldEntryLocks !== 'function' || !staked.every(lower))) return true;
  if (!yieldNow) return !staked.every((x) => yieldable(round, x.entryId, entry.roundId, by(x)));
  if (kind === 'fee' && !(round.stakeLock && round.stakeLock(entryIdBytes))) return false;
  if (!staked.every((x) => round.yieldEntryLocks(x.entryId, entry.roundId, by(x)))) return true;
  // a higher entry's fee lock alone goes too, as before; one that cannot go stands for nothing
  if (typeof round.yieldEntryLocks === 'function') for (const x of holders) if (!staked.includes(x) && lower(x)) round.yieldEntryLocks(x.entryId, entry.roundId, by(x));
  return false;
}

// whether a held entry's locks could still be let go (round.yieldEntryLocks' conditions, read without writing)
// kanban #3369: whether other seats of the round answered that they hold this entry staked (namersAtPeers' `staked`, which server.js sets
// only when f + 1 distinct seats of the round say so - never one seat's unsigned word, kanban #3566)
const stakedAtPeer = (namers, entryIdBytes) => (namers || []).some((p) => p && p.staked === true && p.entryId && Buffer.from(p.entryId).equals(Buffer.from(entryIdBytes)));
function yieldable(round, entryIdBytes, roundIdBytes, { peerStakedLower = false } = {}) {
  const outs = [round.stakeLock(entryIdBytes), round.feeLock ? round.feeLock(entryIdBytes) : null].filter(Boolean).map((l) => String(l.outpoint));
  if (typeof round.lockFate === 'function' && outs.some((o) => round.lockFate(o))) return false;
  if (typeof round.forfeit === 'function' && round.forfeit(entryIdBytes)) return false;
  if (typeof round.stakePlayedOn === 'function' && round.stakePlayedOn(entryIdBytes, { peerStakedLower })) return false;   // a run played on it (kanban #3223)
  if (typeof round.orderInBatch === 'function' && round.orderInBatch(entryIdBytes)) return false;   // an order in a batch (kanban #3319)
  if (typeof round.entryBuiltOn === 'function' && round.entryBuiltOn(entryIdBytes, roundIdBytes)) return false;   // else one holder went before the next was refused (kanban #7903)
  return true;
}

// THE LOCK BELONGS TO THE ENTRY THAT NAMED IT FIRST (kanban #1489, attack audit): an entry carries no player signature and a lock is not bound to its
// entry id, so anyone who saw a player's entry posted a copy under a session key of his own and handed the player's own lock fields (all public or
// derivable) for the copy before the player's /lock landed: the player's stake and fee backed an entry the copier plays and names the payout address
// of, and the player's own lock was refused. A lock is verified only for the entry that named its outpoint first; a later entry naming the same
// outpoint (a copy, or a reload's second entry) is refused, as a second hand-over of one lock was before.
// FIRST IN ANY ROUND, AND FIRST AT ANY SEAT OF THE ROUND (kanban #1692, #1758): "first" was read per round and per seat. A copy into ANOTHER round
// on the same seats (same claim key) was the first in its round; and a copy posted to the seats the page had not reached yet (the page posts to
// its own seat first, the relay waits 700-1200 ms) was the first there. Now the first is read over every round this seat holds (Round.firstNamingOfLock)
// and, when `namersAtPeers` is given, over what the round's other seats answer for the same outpoint (GET /lock-namer, each answer checked against
// the entry's own bytes). Only entries of the entry's own player key count - the lock's refund key is that key, so no other entry could ever be
// staked by it.
// A PEER'S TIME NEVER PICKS THE WINNER (kanban #1897, #1938, #1489 refute of 05194518e): "the entry any seat took earliest" compared each
// seat's own clock - an honest seat 1.5 s behind made a stranger's copy the first at every seat, and one dishonest seat that answered GET
// /lock-namer with a backdated copy turned every honest seat: the player was robbed, not only refused. Now:
// - THE PLAYER'S CLAIM DECIDES (protocol lock-claim.js): a BIP-340 signature by the entry's stake point over its id, which only the holder of
//   the stake preimage can make - never a copier. When this seat holds, or any seat of the round shows (each claim checked here against the
//   entry's bytes and the signature), a claim for an entry of this player key naming this outpoint, the lock goes only to a claimed entry, and
//   among the player's own claimed entries to the one this seat took first. A peer can show a claim, never forge one.
// - WITHOUT ANY CLAIM (a page from before the claim): this seat's own first namer stands, and a peer's answer can only REFUSE - a peer naming
//   another entry first is a conflict, and the entry is refused; it never makes another entry the first. A dishonest seat can refuse, not rob.
// A CLAIM COUNTS ONLY FOR THE LOCK IT CAN BE THE PLAYER'S FOR (kanban #2069, #2088, #1489 refute of ce2708047): the claim is signed by the
// entry's OWN stake point, and the copier picks that point himself - a copy with his own stake point P' (his own handout under the player's
// key), the player's stake and fee lock outpoints and F carried a valid claim by p', and the claimed branch handed it the player's fee lock
// (bound to H(F), the refund key and the amount only) at a seat it reached first, and - when the player sent no claim (an older page, the tools)
// - at EVERY seat. So a claimed entry counts for a lock outpoint only when its stake point is the one that lock commits to:
// - a STAKE lock commits to the stake point itself (its payment image is the entry's stake point, lockMatchesEntry): only entries with the
//   stake point of the entry being checked count - a copy under another stake point could never be staked by that lock;
// - a FEE lock commits to no point, so it is anchored by the entry's stake lock: a claimed entry counts only when this seat holds a verified
//   stake lock at its stake outpoint for an entry of the same stake point. An unanchored claim (no stake lock here yet) is ignored, and the
//   first-namer rule below decides - a claim never outranks an earlier unclaimed namer it cannot be anchored to.
// The same test drops namers that provably cannot be the lock's own from the first-namer rule (a stake namer of another stake point; a fee
// namer whose stake outpoint this seat holds staked under another stake point). No protocol rule changes.
// (kanban #2069) a stake point as hex, '' for none - 2.0 already imports toHex as hexOf, so this one has its own name
const pointHexOf = (b) => (b instanceof Uint8Array ? Buffer.from(b).toString('hex') : '');
function decodedOf(x) {
  if (!x) return null;
  if (x.entry && typeof x.entry === 'object' && !(x.entry instanceof Uint8Array)) return x.entry;
  try { return x.bytes ? decodeEntryContract(new Uint8Array(x.bytes)) : null; } catch { return null; }
}
// the entry whose stake lock this seat holds at `e`'s stake outpoint (decoded), or null when it holds none
function stakeHolderAt(round, e) {
  const o = e && e.stakeLockOutpoint;
  if (!o || zero(o.txid) || typeof round.stakeLockAt !== 'function') return null;
  const at = round.stakeLockAt(o);
  if (!at) return null;
  const held = typeof round.entry === 'function' ? round.entry(at.entryId) : null;
  if (!held) return null;
  try { return decodeEntryContract(new Uint8Array(held)); } catch { return null; }
}
// the stake point the stake lock this seat holds at `e`'s stake outpoint was verified for, or null when it holds none
function stakePointLockedAt(round, e) {
  const h = stakeHolderAt(round, e);
  return h ? pointHexOf(h.stakePoint) : null;
}
// does a claim by `e` count for this lock (see above)
// THE ANCHOR IS A STAKE LOCK OF THE CLAIMED ENTRY'S OWN PLAYER (kanban #3875, #1489 attack audit r40 entry-1): "an entry of the same stake
// point" was met by the attacker's OWN staked entry A (his key k_a, his stake point P', his own stake lock): a copy C of the victim's entry
// (victim's key, F, fee outpoint) naming P' and A's stake outpoint, with a claim by p', fitted the victim's fee lock and took it at every
// seat - the victim's own stake lock was then refused ("another entry of that player key is already staked"). A stake lock is refundable
// only to its entry's player key, so it anchors a fee claim only when the entry holding it is of the claimed entry's player key too (the
// claimed entry itself, or a same-key copy its claim takes the stake lock back from, #1603) and of its stake point.
function claimFits(round, entry, kind, e) {
  if (!e || zero(e.stakePoint)) return false;
  if (kind === 'stake') return pointHexOf(e.stakePoint) === pointHexOf(entry.stakePoint);
  const h = stakeHolderAt(round, e);
  return !!h && pointHexOf(h.stakePoint) === pointHexOf(e.stakePoint) && pointHexOf(h.playerPubkey) === pointHexOf(e.playerPubkey);
}
// can `e` provably never be this lock's own entry
function provablyNotTheLocks(round, entry, kind, e) {
  if (!e) return false;
  if (kind === 'stake') return !zero(entry.stakePoint) && pointHexOf(e.stakePoint) !== pointHexOf(entry.stakePoint);
  const locked = stakePointLockedAt(round, e);
  return !!locked && locked !== pointHexOf(e.stakePoint);
}
function claimedHere(round, entry, kind, outpoint) {
  if (typeof round.claimedNamingsOfLock !== 'function') return [];
  return round.claimedNamingsOfLock(kind, outpoint, entry.playerPubkey).filter((c) => claimFits(round, entry, kind, decodedOf(c)));
}
function claimedNamers(round, entry, kind, outpoint, atPeers) {
  const ids = new Set();
  for (const c of claimedHere(round, entry, kind, outpoint)) ids.add(Buffer.from(c.entryId).toString('hex'));
  for (const p of atPeers || []) for (const c of (p && p.claimed) || []) {
    if (!c || !c.entryId) continue;
    const e = decodedOf(c) || (typeof round.entry === 'function' && round.entry(c.entryId) ? decodeEntryContract(new Uint8Array(round.entry(c.entryId))) : null);
    if (claimFits(round, entry, kind, e)) ids.add(Buffer.from(c.entryId).toString('hex'));
  }
  return ids;
}
// THE CERTIFIED LOCK SET DECIDES BETWEEN TWO NAMERS (kanban #7903): `inLockSet(entryIdHex)` is given when the round's certified set names the entry. For such an entry, another
// entry counts as an earlier namer only when the set names it too. Answers that test, or null where the set says nothing.
const outsideSetOf = (inLockSet, me) => (typeof inLockSet === 'function' && inLockSet(me) ? (id) => !inLockSet(id) : null);
// CLAIMS OF ENTRIES OUTSIDE THE SET ARE NOT COUNTED FOR A NAMED ENTRY (kanban #7903), but for the entry of another round that this seat holds the lock for and that round's set
// keeps (keptByItsSet). Answers which claimed entry ids count.
const keptByItsSet = (round, entryIdHex, roundId) => typeof round.lockSetKeeps === 'function' && round.lockSetKeeps(roundId, entryIdHex) === true;
function claimsThatCount(round, entry, kind, outpoint, inLockSet, me) {
  const outside = outsideSetOf(inLockSet, me);
  if (!outside) return () => true;
  const at = kind === 'stake' ? round.stakeLockAt?.(outpoint) : round.feeLockAt?.(outpoint);
  const held = at && typeof round.entry === 'function' ? round.entry(at.entryId) : null;
  let kept = null;
  try {
    const heldRound = held ? decodeEntryContract(new Uint8Array(held)).roundId : null;
    if (heldRound && hexOf(heldRound) !== hexOf(entry.roundId) && keptByItsSet(round, hexOf(at.entryId), heldRound)) kept = hexOf(at.entryId);
  } catch { kept = null; }
  return (id) => !outside(id) || id === kept;
}
function namedFirstByAnother(round, entry, entryIdBytes, kind, outpoint, atPeers = [], inLockSet = null) {
  const me = Buffer.from(entryIdBytes).toString('hex');
  const counts = claimsThatCount(round, entry, kind, outpoint, inLockSet, me);
  const claimed = [...claimedNamers(round, entry, kind, outpoint, atPeers)].filter(counts);
  if (claimed.length) {
    if (!claimed.includes(me)) return true;
    // the player's own claimed entries (a reload's second entry): the one this seat took first
    const here = claimedHere(round, entry, kind, outpoint).map((c) => Buffer.from(c.entryId).toString('hex')).filter(counts);
    return here.length > 0 && here[0] !== me;
  }
  const notIt = (x) => provablyNotTheLocks(round, entry, kind, decodedOf(x));
  const outside = outsideSetOf(inLockSet, me);
  const passedOver = (id) => !!outside && outside(Buffer.from(id).toString('hex'));   // kanban #7903
  let first = null;
  if (typeof round.firstNamingOfLock === 'function') {
    const f = round.firstNamingOfLock(entry.roundId, kind, outpoint, entry.playerPubkey, (bytes, id) => !passedOver(id) && !notIt({ bytes }));
    first = f ? f.entryId : null;
  } else if (typeof round.firstEntryNamingLock === 'function') first = round.firstEntryNamingLock(entry.roundId, kind, outpoint);
  if (first && Buffer.from(first).toString('hex') !== me && !passedOver(first)) return true;
  for (const p of atPeers || []) if (p && p.entryId && Buffer.from(p.entryId).toString('hex') !== me && !passedOver(p.entryId) && !notIt(p)) return true;
  return false;
}
// A CLAIMED ENTRY TAKES ITS LOCK BACK FROM AN UNCLAIMED COPY (kanban #1603, #2536 - the #1897 claim rule at the write): the page posts its entry
// and its claim to its home seat first and waits for the answer, so the home seat (or anyone who read the entry first) posts a copy under its own
// session key to the other seats with the player's own lock fields before the player's entry and claim get there. With no claim anywhere yet the
// copy was the first namer, its lock was verified and kept, and the player's own lock - claimed a moment later - was refused for good ("already
// stakes another entry"): the player's stake backed an entry whose session key the copier holds. The claim decides who the lock is for, so a lock
// held by an entry of the same player key that this seat holds NO fitting claim for is let go (round.yieldEntryLocks: its stake and fee locks and
// donation rows, only while nothing was built on them) when the claimed entry hands that lock. Only this seat's own claims count here.
// A REFUSED HAND-OVER LETS NOTHING GO (kanban #3808, #1489 state audit 2026-11-27 sm1-entry-5): the holder's rows went at the FIRST guard of
// verifyStakeLock, before the federation was asked and before lockFieldsMatchEntry. A stranger's copy of a staked entry - the player's key and
// lock outpoints, his own handout and stake point P', his own claim by p' - was "claimed" (claimFits reads the asker's own stake point) and the
// honest holder (claim under P) was not: its stake lock, fee lock, seen and donation rows went at every seat, then the copy was refused (the
// lock's image is P). Now (1) a STAKE lock is taken back only by an entry of the holder's own stake point - the holder's lock was verified
// with its stake point as payment image, so an asker of another point can never be that lock's entry; with the points equal, a fitting claim of
// the holder keeps it (the check above); (2) `yieldNow` false only asks whether the holder could be let go (a read, like yieldable): the
// stake lock's rows go at verifyStakeLock's last re-check, with no await before the write, after every check passed.
// SO DOES AN ENTRY THE CERTIFIED SET NAMES, FROM ONE IT DOES NOT (kanban #7903): with no claim that counts here (claimsThatCount), a lock held by
// an entry outside the set is let go to the entry the set names, by the same rules (the player key, the stake point, nothing built on it; a
// stake seen in a round with no receipts is nothing built on it then, kanban #7903). A hold its own round's set keeps is let go to nobody.
function claimTakesBack(round, entry, entryIdBytes, kind, outpoint, heldBy, { yieldNow = true, inLockSet = null } = {}) {
  if (!heldBy || typeof round.yieldEntryLocks !== 'function' || typeof round.entry !== 'function') return false;
  const me = hexOf(entryIdBytes);
  const claimed = claimedHere(round, entry, kind, outpoint).map((c) => hexOf(c.entryId)).filter(claimsThatCount(round, entry, kind, outpoint, inLockSet, me));
  // a claim of the named entry changes nothing of how the holder's stake is read (kanban #7903)
  const passedOver = !!outsideSetOf(inLockSet, me)?.(hexOf(heldBy));
  const bySet = !claimed.length && passedOver;
  if ((!bySet && !claimed.includes(me)) || claimed.includes(hexOf(heldBy))) return false;
  const held = round.entry(heldBy);
  let e; try { e = held ? decodeEntryContract(new Uint8Array(held)) : null; } catch { e = null; }
  if (!e || !Buffer.from(e.playerPubkey).equals(Buffer.from(entry.playerPubkey))) return false;
  if (keptByItsSet(round, hexOf(heldBy), e.roundId)) return false;   // kanban #7903, whoever asks
  if (kind === 'stake' && (zero(entry.stakePoint) || hexOf(e.stakePoint) !== hexOf(entry.stakePoint))) return false;   // kanban #3808 (1)
  if (!yieldable(round, heldBy, e.roundId, { peerStakedLower: passedOver })) return false;
  if (!yieldNow) return true;   // kanban #3808 (2)
  return round.yieldEntryLocks(heldBy, e.roundId, { peerStakedLower: passedOver });
}

// ONE CONTRACT ID, ONE LOCK - BUT NOT AGAINST AN ENTRY THE CERTIFIED SET NAMES, FOR ITS OWN PLAYER'S SECOND ENTRY (kanban #7903): for a named asker, the
// entries holding `id` here are let go when each is of the same player key, not kept by the set of its round, and nothing is built on it. The lock that
// then stands here keeps the return of theirs held back (round.contractIdStakedElsewhere). A read: null refuses as #4350 does, else what the caller
// lets go at its write.
function idHoldersToLetGo(round, entry, entryIdBytes, id, except, inLockSet) {
  if (typeof round.contractIdHeldByAnother !== 'function' || !round.contractIdHeldByAnother(id, entryIdBytes, except)) return [];
  if (!outsideSetOf(inLockSet, hexOf(entryIdBytes)) || typeof round.contractIdHolders !== 'function' || typeof round.yieldEntryLocks !== 'function') return null;
  const out = [];
  for (const holder of round.contractIdHolders(id, entryIdBytes, except)) {
    let e; try { const held = round.entry(holder); e = held ? decodeEntryContract(new Uint8Array(held)) : null; } catch { e = null; }
    if (!e || !Buffer.from(e.playerPubkey).equals(Buffer.from(entry.playerPubkey))) return null;
    if (keptByItsSet(round, hexOf(holder), e.roundId) || !yieldable(round, holder, e.roundId, { peerStakedLower: true })) return null;
    out.push({ holder, roundId: e.roundId });
  }
  return out;
}
const letIdHoldersGo = (round, holders) => holders.every((h) => round.yieldEntryLocks(h.holder, h.roundId, { peerStakedLower: true }));

// what the round's other seats answer for this outpoint; never fatal - a seat that does not answer adds nothing
async function askNamers(namersAtPeers, entry, kind, outpoint) {
  if (typeof namersAtPeers !== 'function') return [];
  try { const got = await namersAtPeers({ kind, outpoint, entry }); return Array.isArray(got) ? got : []; } catch { return []; }
}

// A LOCK WHOSE RETURN THIS SEAT HAS BEGUN STAKES NOTHING (kanban #1639, #7819): its player may hold a Cancel of it, and a return is a signature over the contract
// id alone, so of every lock with that id. RETURNING is on disk before a share leaves (#1184), and this is read in the step that writes the stake. A lock only
// kept as refused is not gone: its fields are public the moment it is made, so anybody can have it, or a second one with its id, kept before the player's entry
// comes (#4229, #7453). And the entry's OTHER lock that waits for this one is counted with it (#4750), so it is asked the same.
function returnBegunHere(round, id, outpoint, entryIdBytes, kind) {
  const other = kind === 'fee' ? round.stakeLock(entryIdBytes) : round.feeLock ? round.feeLock(entryIdBytes) : null;
  if (round.returnBegun(id, `${Buffer.from(outpoint.txid).toString('hex')}:${outpoint.outIdx}`)) return 'this signer node signed a forfeit of that lock back to its player: it stakes no entry (kanban #1639)';
  if (other && round.returnBegun(other.contractId, other.outpoint)) return `the ${kind === 'fee' ? 'stake' : 'fee'} lock of that entry is not counted here: this signer node signed a forfeit of it back to its player (kanban #1639, #4750)`;
  return null;
}

// THE DOOR'S TIME, KEPT ONLY IF THE FEDERATION ANSWERED IN TIME (kanban #1822, #1551 refute 0 s3, #1489): read right after the federation's answer
// that found the lock. Past `untilMs` the lock may have been put on the federation only after a move was public: undefined, so the row takes now.
// AND ONLY WHILE THIS SEAT HOLDS NO OTHER ENTRY'S MOVE (kanban #1846, #1847, #1551 refute 0 s4): the honest page posts its reveal to EVERY committee
// seat at the close (arena-client head-to-head.js revealMove), so one colluding seat had the move at close + 0 whatever GET /reveals held back,
// and a lock submitted then still came back by the time bound. The reveal reaches the honest seats at the same moment, so a seat that already holds
// another entry's reveal of the round when the answer comes back cannot tell that lock from one put on the federation after the move was known:
// the door time is dropped. A slow federation read is no longer what drops it (an honest lock answered 1.3 s after the close, before any move
// arrived, keeps it); `untilMs` is now the close + H2H_REVEAL_HOLD_MS, the moment an honest seat serves the moves itself.
// Returns { atMs, dropped }: `dropped` when a door time was given and is not kept (the door then says the lock seats no one).
function doorTimeKept(round, atMs, untilMs, entry, entryIdBytes) {
  if (atMs === undefined || atMs === null || untilMs === undefined || untilMs === null) return { atMs, dropped: false };
  const late = Math.floor(Number(round.now())) > Number(untilMs);
  const me = Buffer.from(entryIdBytes);
  const moveHeld = typeof round.revealsOf === 'function' && round.revealsOf(entry.roundId).some((r) => !Buffer.from(r.entryId).equals(me));
  return late || moveHeld ? { atMs: undefined, dropped: true } : { atMs, dropped: false };
}

// THE CONTRACT ID'S FAILURE IS MARKED AS ONE OF THE HANDED FIELDS (kanban #2335, a45 refute of #2255): the stock client hashes the fields the
// player - or a peer seat relaying them - handed over, and exits non-zero on a key that is no public key. The status read asks the federation
// about the entry's own outpoint, which the hander does not choose. A caller that must tell its own trouble from the hander's reads `ofFields`.
const contractIdOfFields = (port, fields) => Promise.resolve().then(() => port.contractId(fields)).catch((e) => {
  throw Object.assign(new Error(e && e.message ? e.message : String(e)), { ofFields: true });
});

// AN EXPIRATION READ THAT STRADDLED A BLOCK (kanban #2377, a45 refute 14 of #1823 / #2255): the stock client's status mode asks the guardians
// twice - block_count, then stored_at (blocks_left) - so a block between the two reads answers block_count + blocks_left one short of the
// contract's real expiration. The contract id hashes the expiration with the rest of the contract, so when it equals the id the federation
// holds at the entry's outpoint, the handed expiration IS the stored one and a mismatch is this seat's read, not the hander's fields. Read
// the status once more; if it still does not add up, answer the mismatch marked `readStraddle` (the caller's own trouble, as the federation
// not being asked is) - never a lock that passes.
const expirationOf = async (port, outpoint, st, fields) => {
  if (fields.expiration === st.blockCount + st.stored.blocksLeft) return { st, ok: true };
  let again = null;
  try { again = await port.status(outpoint); } catch { again = null; }
  if (again && again.stored && String(again.stored.contractId) === String(st.stored.contractId)
    && fields.expiration === again.blockCount + again.stored.blocksLeft) return { st: again, ok: true };
  return { st, ok: false };
};

/**
 * A STOCK LOCK AT THE FEDERATION, EXISTENCE AND FIELDS ONLY (kanban #7116, rulings #4428 / #4431 (d)): the other half of arenaLockStands, which answers
 * null for a round on the stock contract. The contract at the entry's outpoint is the one handed over (its id hashes every field), its fields are the
 * entry's, and the federation still holds it unexpired. No freshness: the caller has a threshold of signed views as the evidence of the time.
 * Answers { ok: true, contractId, height }, { ok: false, why }, or null when this seat could not tell (no claim key here, a read across a block).
 */
export async function stockLockStands({ contract, entry, kind, fields, outpoint, port, claimPk }) {
  if (!(claimPk instanceof Uint8Array)) return null;
  const expiryBlocks = contract.stakeExpiryBlocks;
  const pre = lockFieldsMatchEntry({ lock: fields, entry, kind, claimPk, expiryBlocks });
  if (!pre.ok) return pre;
  const [st, id] = await Promise.all([port.status(outpoint), contractIdOfFields(port, fields)]);
  if (!st || !st.stored) return { ok: false, why: `the federation holds no lock at the entry's ${kind}_lock_outpoint` };
  if (String(id) !== String(st.stored.contractId)) return { ok: false, why: `the lock at that outpoint is not the ${kind} contract handed over: its id is another` };
  const ex = await expirationOf(port, outpoint, st, fields);
  if (!ex.ok) return null;
  const at = heightToCheckAt(ex.st, fields, contract, true);
  if (!at.ok) return { ok: false, why: `that ${kind} lock has expired at the federation` };
  return { ok: true, contractId: String(id), height: ex.st.blockCount };
}

// `timing` (kanban #605): an object the caller reads afterwards - ms spent asking the federation, checking gifts and reading the fee gate
// A LOCK A CERTIFIED BATCH ALREADY NAMES IS NOT VERIFIED FOR THE FIRST TIME HERE (kanban #1992, state audit 2026-11-12): a seat that caught up
// more than 12 blocks after an order was locked replayed it (order-batch.js replayOrder), and the first-verification freshness rule refused its
// locks for good - it held the certified batch without them and built another settlement than the seats that hold it. The threshold already
// verified that lock in time; `certified` (set only by replayOrder, for an order of a batch whose certificate this seat checked) checks every
// field with the federation as before but asks freshness at the lock's own height, and refuses a lock the federation no longer holds unexpired.
function heightToCheckAt(st, fields, contract, certified) {
  if (!certified) return { ok: true, height: st.blockCount };
  const lockHeight = fields.expiration - (contract.stakeExpiryBlocks ?? STAKE_EXPIRY_BLOCKS);
  // kanban #3039: `expired` is this seat's own federation read, given only for a lock that matches the entry (the callers check it at the lock's
  // own height first) - the only refusal a replay takes for good (order-batch.js #replay); a peer naming some other expired lock is refused plainly
  if (!(Number(st.stored.blocksLeft) >= 1)) return { ok: false, expired: true, height: Math.max(0, lockHeight), why: 'that lock has expired at the federation: a replayed order needs a lock still held' };
  return { ok: true, height: Math.max(0, Math.min(st.blockCount, lockHeight)) };
}

export async function verifyStakeLock({ round, port, entryIdBytes, fields, claimPk, donationRecipients = null, reserveKey = null, split = undefined, timing = {}, namedGate = null, atMs = undefined, namersAtPeers = null, atUntilMs = undefined, certified = false, inLockSet = null, tooLate = null }) {
  // `atMs` (kanban #1805): the time the seat's door took this lock and checked its round's lock close, before any await - kept as the lock's verified_ms
  // (round.putStakeLock), so a head-to-head lock handed before the close seats its entry however long the federation takes. Omitted (a repair, a replay): now.
  // `atUntilMs` (kanban #1822, #1551 refute 0 s3): the last moment the federation's answer may come back and `atMs` still count (server.js
  // H2H_DOOR_TIME_KEPT_MS, a head-to-head round's) - an answer after it is after a move may be public, and the lock keeps the answer time; so does
  // an answer that comes back once this seat holds another entry's reveal of the round (kanban #1846). `doorTimeDropped` in the answer then.
  const stored = round.entry(entryIdBytes);
  if (!stored) return { ok: false, why: 'this node holds no such entry' };
  const entry = decodeEntryContract(stored);
  if (entry.stakeMsat === 0n) return { ok: false, why: 'that entry takes no stake, so there is no lock to verify' };
  const row = round.get(entry.roundId);
  if (!row) return { ok: false, why: 'this node holds no such round' };
  const contract = decodeRoundContract(new Uint8Array(row.contract));
  // THE ENTRY'S FEDERATION (2026.0.3): the one it names on a round that takes any, else the round's (entryFederation)
  const fed = entryFederation(contract, entry);
  if (!fed.ok) return { ok: false, why: fed.why.replace('its stake is not a lock', 'its stake is not a lock') };
  if (!port) return { ok: false, why: 'this node reaches no federation, so it cannot verify a stake lock' };
  const outpoint = entry.stakeLockOutpoint;
  if (!outpoint || zero(outpoint.txid)) return { ok: false, why: 'that entry names no stake lock outpoint' };
  // A STAKE LOCK IS CLAIMED WITH THE P ITS SHARES OPEN (kanban #3047, audit entry r4-1 #1): measured, an entry with vssSharesRef all zero
  // and a real stake point was taken at POST /entry, its lock verified here (201) and seen at every seat; when it lost, settlement could
  // not open its P ("that entry published no shares") and refused the WHOLE round - the winner never paid, the loser's lock back at
  // expiry. Every claim of a stake lock opens P (settlement.js), so a lock is counted only for an entry whose handout this seat holds.
  if (!entry.vssSharesRef || entry.vssSharesRef.every((b) => b === 0))
    return { ok: false, why: 'that entry published no shares, so no seat could open its stake point to claim the lock: a staked entry names its handout' };
  if (typeof round.handout === 'function' && !round.handout(entry.vssSharesRef))
    return { ok: false, why: 'this node accepted no handout for that entry, so it could not open its stake point to claim the lock: publish the handout first' };
  // ONE LOCK IS ONE ENTRY. A lock this signer node already counted for another entry
  // cannot stake a second: two signer nodes on one stake is one signer node played free.
  // kanban #3808: only whether a claimed entry could take it back - the holder's rows go at the last re-check, never for a refused hand-over
  const taken = round.stakeLockAt ? round.stakeLockAt(outpoint) : null;
  const takesBack = !!taken && !Buffer.from(taken.entryId).equals(Buffer.from(entryIdBytes));
  if (takesBack && !claimTakesBack(round, entry, entryIdBytes, 'stake', outpoint, taken.entryId, { yieldNow: false, inLockSet }))
    return { ok: false, why: 'that stake lock already stakes another entry in this round: one lock is one entry' };
  const backFrom = takesBack ? taken.entryId : null;
  const stakeNamedFirstWhy = 'that stake lock outpoint was named first by another entry (in this round or another, at this seat or another of the round): '
    + 'a lock stakes the entry that named it first (kanban #1489, #1692, #1758)';
  // this seat's own answer at once; the other seats' is asked beside the federation below
  if (typeof namersAtPeers !== 'function' && namedFirstByAnother(round, entry, entryIdBytes, 'stake', outpoint, [], inLockSet)) return { ok: false, why: stakeNamedFirstWhy };
  // ONE STAKED ENTRY PER PLAYER KEY IN A ROUND (kanban #1215, audit 3 #1210 MONEY-1): the settlement keys every lock by its entry's player
  // key, so a second staked entry under one key took the first one's place in the plan - a loser could make his own lock unclaimable,
  // void the round's settlement and take a lost stake back, or have one lock claimed twice
  // kanban #3369: before the seats are asked, a holder kept only by the no-receipts rule (#3320) does not refuse yet - the answer below decides
  if (otherStakedUnderKey(round, entry, entryIdBytes, 'stake', { peerStakedLower: true, except: backFrom, inLockSet }))
    return { ok: false, why: 'another entry of that player key is already staked in this round: one player key stakes one entry' };
  // FIELDS THAT CAN NEVER BE THE ENTRY'S LOCK COST NO FEDERATION QUESTION (kanban #2752, #1489 r7-entry-2): checked here, before the
  // federation is asked (the height check alone waits for its answer, in lockMatchesEntry below)
  // (2.0) a stock lock on a stock round here; an Arena lock's own height-free check runs first in arenaLockStands
  if (claimPk instanceof Uint8Array && !namedClaims(contract) && !fields.arena) { const pre = lockFieldsMatchEntry({ lock: fields, entry, kind: 'stake', claimPk, expiryBlocks: contract.stakeExpiryBlocks }); if (!pre.ok) return pre; }

  let t = Date.now();
  // the round's other seats asked beside the federation (kanban #1692, #1758)
  const stakeNamersAsked = askNamers(namersAtPeers, entry, 'stake', outpoint);
  // PROTOCOL 27: AN ARENA LOCK, checked as arenaLockStands says; null for a round on the stock contract
  const arena = await arenaLockStands({ contract, entry, kind: 'stake', fields, outpoint, port, gate: namedGate, federationId: fed.federationId });
  let st, id, doorTimeDropped = false;
  if (arena) {
    if (!arena.ok) return arena;
    ({ atMs, dropped: doorTimeDropped } = doorTimeKept(round, atMs, atUntilMs, entry, entryIdBytes));   // the arena lock's answer came back now (kanban #1822, #1846)
    timing.statusMs = Date.now() - t;
    id = arena.contractId; st = { blockCount: arena.height };
    keepLockSessionFloor({ round, port, roundId: entry.roundId, federationId: fed.federationId, outpoint });
  } else {
  // THE FEDERATION'S WORD AND THE CONTRACT'S ID ASKED TOGETHER (2026-10-02: "stake/fee verification of 5 of 7
  // confirmations must also be much faster"): two stock-client runs, one after the other before.
  [st, id] = await Promise.all([port.status(outpoint), contractIdOfFields(port, fields)]);
  timing.statusMs = Date.now() - t;
  if (!st || !st.stored) return { ok: false, why: 'the federation holds no lock at the entry\'s stake_lock_outpoint' };
  ({ atMs, dropped: doorTimeDropped } = doorTimeKept(round, atMs, atUntilMs, entry, entryIdBytes));   // read when the answer that found the lock came back (kanban #1822, #1846)
  if (String(id) !== String(st.stored.contractId))
    return { ok: false, why: 'the lock at that outpoint is not the contract handed over: its id is another' };
  { const ex = await expirationOf(port, outpoint, st, fields);
    if (!ex.ok) return { ok: false, why: 'that contract\'s expiration is not the one the federation holds', readStraddle: true };
    st = ex.st; }
  if (!(claimPk instanceof Uint8Array)) return { ok: false, why: 'this signer node holds no claim key for that round' };

  const at = heightToCheckAt(st, fields, contract, certified);
  if (!at.ok && !at.expired) return at;
  const matches = lockMatchesEntry({ lock: fields, entry, kind: 'stake', claimPk, height: at.height, expiryBlocks: contract.stakeExpiryBlocks });
  if (!matches.ok) return matches;
  if (!at.ok) return at;   // kanban #3039: expired, and the entry's own lock
  }
  { const early = runsOutFirst({ round, contract, fields, height: st.blockCount, kind: 'stake', certified }); if (early) return early; }
  const stakeNamers = await stakeNamersAsked;
  if (namedFirstByAnother(round, entry, entryIdBytes, 'stake', outpoint, stakeNamers, inLockSet)) return { ok: false, why: stakeNamedFirstWhy };

  // AND ITS DONATION, IN THE SAME TRANSACTION (2026-10-03): a stake whose donation outputs are wrong or missing is
  // not counted - nothing is kept for it, and the lock may be handed over again.
  t = Date.now();
  const donated = await verifyEntryGifts({ round, port, entry, contract, entryIdBytes, recipients: donationRecipients, reserveKey, federationId: fed.federationId, split });
  timing.giftsMs = Date.now() - t;
  if (!donated.ok) return donated;

  // THE FEE GATE IS READ BEFORE THE RE-CHECKS, NOT AFTER THE WRITE (kanban #3608, #1489 sm1-entry-1): it awaits the federation's fee rule
  // (port.fees). Read between putStakeLock and putStakeSeen, a lower entry of the same player key verified during that await let this
  // entry's rows go (yieldEntryLocks, kanban #2477), and this entry was then written SEEN with no stake lock beside the lower one - two
  // counted entries of one key (#1215), one with no lock the settlement could claim. Now no await stands between the last re-check and
  // the writes.
  // A PROTOCOL-27 GAME ROUND'S FEE LOCK HOLDS THE WHOLE 10 % (kanban #1486): the gate is sized on it, as the door's and the page's are
  t = Date.now();
  const gateManifest = (() => { const g = round.plugins ? pluginForRound(contract, round.plugins) : null; return g && g.ok ? g.plugin.manifest : null; })();
  const gifted = giftsInFeeLock(contract) && entryGiftsInFee(contract, gateManifest);
  // at the split in force at its census height (round.feesFor, the fee set GET /fees?height= serves), as the door and the settlement read it
  const giftSplit = gifted ? (typeof round.feesFor === 'function' && round.feesFor(contract) ? roundSplitBps(round.feesFor(contract)) : ROUND_SPLIT_BPS) : undefined;
  // THE DOOR'S RATE (kanban #4255, audit #4138): POST /entry sizes this gate with the game's own rate (entryFeeBpsForRound), this one used the
  // default node rate - a market whose terms name a 0 % fee took every entry with no fee lock at the door, and here every stake lock then
  // waited for a fee lock of 0 msat that can never be handed: no stake of that market was ever counted. Both now read one rate.
  const gate = await roundMintsFees({ contract, port, ...(gifted ? { feeBps: giftsFeeBps(giftSplit), split: giftSplit } : gateManifest ? { feeBps: entryFeeBpsForRound(contract, gateManifest) } : {}) });
  timing.gateMs = Date.now() - t;

  // ONE LOCK IS ONE ENTRY, AGAIN AT THE WRITE (kanban #1214, audit 3 #1210 CONC-1): the check above was read before the federation was
  // asked, and two hand-overs of one lock for two entries at the same moment both passed it - one lock staked two entries. Read again
  // here, with no await between this read and the write below.
  { const now = round.stakeLockAt ? round.stakeLockAt(outpoint) : null;
    const nowBack = !!now && !Buffer.from(now.entryId).equals(Buffer.from(entryIdBytes));
    // kanban #3808: the holder a claimed entry takes the lock back from is asked again (a read) here, let go only after every re-check below
    if (nowBack && !claimTakesBack(round, entry, entryIdBytes, 'stake', outpoint, now.entryId, { yieldNow: false, inLockSet }))
      return { ok: false, why: 'that stake lock already stakes another entry in this round: one lock is one entry' };
    if (namedFirstByAnother(round, entry, entryIdBytes, 'stake', outpoint, stakeNamers, inLockSet)) return { ok: false, why: stakeNamedFirstWhy };
    const back = returnBegunHere(round, id, outpoint, entryIdBytes, 'stake');
    if (back) return { ok: false, why: back };
    // ONE CONTRACT ID IS ONE LOCK (kanban #4350, audit #4138): a forfeit is the claim key's signature over the contract id alone, and the claim key
    // is the committee's in every round it seats - a player who made two locks with equal fields (same stake point, amount, refund key, expiration)
    // in two rounds had round 1's return as a valid Cancel of his round-2 lock
    const idHolders = idHoldersToLetGo(round, entry, entryIdBytes, id, nowBack ? now.entryId : null, inLockSet);
    if (!idHolders) return { ok: false, why: 'a lock with that contract id already stakes another entry at this signer node: its forfeit would cancel this lock too (one contract id, one lock - kanban #4350)' };
    // the fee lock that waits for this stake is counted with it, and until now it kept nobody out: its contract id is asked too (kanban #7819)
    { const fee = round.feeLock ? round.feeLock(entryIdBytes) : null;
      const feeIdHolders = fee ? idHoldersToLetGo(round, entry, entryIdBytes, fee.contractId, nowBack ? now.entryId : null, inLockSet) : [];
      if (!feeIdHolders)
        return { ok: false, why: 'the fee lock of that entry is not counted here: a lock with its contract id already stakes another entry at this signer node (one contract id, one lock - kanban #4350)' };
      idHolders.push(...feeIdHolders); }
    // ONE DONATION OUTPUT IS ONE ENTRY'S, AGAIN AT THE WRITE (kanban #2092): verifyDonationOutputs read donationOutputAt before the
    // federation was asked, so two hand-overs of two entries naming the same donation outputs, in flight together, both passed - one
    // entry played on the other's donation, and its rows (INSERT OR REPLACE) relabelled the first entry's. Read again here, and the rows
    // are kept only now, after every re-check passed: a hand-over refused here keeps nothing.
    for (const r of donated.rows) {
      const held = round.donationOutputAt ? round.donationOutputAt(r.outpoint) : null;
      if (outputClaimedByAnother(round, held, entryIdBytes, r.outpoint))   // kanban #2662
        return { ok: false, why: 'that donation output already pays for another entry: one output is one entry\'s' };
    }
    if (typeof round.pocketLockRefusal === 'function') { const why = round.pocketLockRefusal(entryIdBytes, entry, contract); if (why) return { ok: false, why }; }   // kanban #6149
    if (tooLate?.()) return { ok: false, askedLate: true, why: ANSWERED_LATE };   // kanban #7861, before the first write
    const backNow = nowBack ? now.entryId : null;
    if (otherStakedUnderKey(round, entry, entryIdBytes, 'stake', { peerStakedLower: stakedAtPeer(stakeNamers, entryIdBytes), except: backNow, inLockSet }))
      return { ok: false, why: 'another entry of that player key is already staked in this round: one player key stakes one entry' };
    // the writes, no await between them and the reads above: the other holders of the contract id (kanban #7903), the taken-back holder's rows (kanban
    // #3808), then any other the key's lower entry takes (#2477)
    if (!letIdHoldersGo(round, idHolders)) return { ok: false, why: 'a lock with that contract id already stakes another entry at this signer node: its forfeit would cancel this lock too (one contract id, one lock - kanban #4350)' };
    if (backNow && !claimTakesBack(round, entry, entryIdBytes, 'stake', outpoint, backNow, { inLockSet }))
      return { ok: false, why: 'that stake lock already stakes another entry in this round: one lock is one entry' };
    if (otherStakedUnderKey(round, entry, entryIdBytes, 'stake', { yieldNow: true, peerStakedLower: stakedAtPeer(stakeNamers, entryIdBytes), except: backNow, inLockSet }))   // last: it may let another entry's rows go (kanban #2477)
      return { ok: false, why: 'another entry of that player key is already staked in this round: one player key stakes one entry' }; }
  if (donated.rows.length && round.putDonationOutputs) round.putDonationOutputs(donated.rows);
  // IN A ROUND WHOSE GATE MINTS, THE STAKE COUNTS ONLY WITH ITS FEE LOCK (pick a): kept,
  // verified, and not seen - no play, no place in the settlement - until the fee lock is. (The gate was read above, before the re-checks.)
  const waits = gate.mints && !(round.feeLock && round.feeLock(entryIdBytes));
  // THE LOCK AND ITS COUNTED ROW IN ONE COMMIT (kanban #5179): a stop between them, in a round that mints no fee lock, left a lock every
  // repeat POST /lock answered "already verified here" and nothing ever counted
  transact(round.db, () => {
    round.putStakeLock({ entryId: entryIdBytes, roundId: entry.roundId, outpoint, fields: lockFieldsToJson(fields), contractId: String(id), atMs });
    if (!waits) round.putStakeSeen({ entryId: entryIdBytes, paidMsat: fields.amountMsat, atMs });
  });
  if (waits) return { ok: true, contractId: String(id), paidMsat: fields.amountMsat, height: st.blockCount, waitsForFeeLock: true, doorTimeDropped };
  return { ok: true, contractId: String(id), paidMsat: fields.amountMsat, height: st.blockCount, doorTimeDropped };
}

/**
 * A LOCK HANDED OVER FOR A GAME ROUND LASTS UNTIL ITS SETTLEMENT (kanban #7411), for rounds of LOCK_OUTLIVES_ROUND_VERSION: a lock that does not last that long is refused.
 * A lock the certified set names is judged by the set. null, or the refusal.
 */
const runsOutFirst = ({ round, contract, fields, height, kind, certified }) => {
  if (certified || !locksOutliveRound(contract.protocolVersion)) return null;
  const game = round.plugins ? pluginForRound(contract, round.plugins) : null;
  if (game && game.ok && game.plugin.manifest && game.plugin.manifest.marketTerms) return null;
  const lasts = lockOutlivesRound(contract, { blocksLeft: fields.expiration - height, nowMs: round.now() });
  return lasts.ok ? null : { ok: false, why: `that ${kind} lock ${lasts.why}. Enter this round later` };
};

/**
 * A SIGNER NODE VERIFIES THE PLAYER'S FEE LOCK (Pick A, 2026-09-14; §23.1 step 5
 * "and the fee lock's"; F5): the entry's 2% node fee, locked to H(F) with F in
 * the entry, the round's claim key and the player's refund key - checked field
 * by field against the entry as the stake lock is. It is claimed for the round's
 * sitting signer nodes in the one settlement, whatever the result.
 */
export async function verifyFeeLock({ round, port, entryIdBytes, fields, claimPk, namedGate = null, atMs = undefined, namersAtPeers = null, atUntilMs = undefined, certified = false, inLockSet = null, tooLate = null }) {   // `atMs`, `atUntilMs`: as verifyStakeLock's (kanban #1805, #1822)
  const stored = round.entry(entryIdBytes);
  if (!stored) return { ok: false, why: 'this node holds no such entry' };
  const entry = decodeEntryContract(stored);
  if (entry.feeMsat === 0n) return { ok: false, why: 'that entry owes no fee, so there is no fee lock to verify' };
  const row = round.get(entry.roundId);
  if (!row) return { ok: false, why: 'this node holds no such round' };
  const contract = decodeRoundContract(new Uint8Array(row.contract));
  // THE ENTRY'S FEDERATION (2026.0.3): the one it names on a round that takes any, else the round's (entryFederation)
  const fed = entryFederation(contract, entry);
  if (!fed.ok) return { ok: false, why: fed.why.replace('its stake is not a lock', 'its fee is not a lock') };
  if (!port) return { ok: false, why: 'this node reaches no federation, so it cannot verify a fee lock' };
  const outpoint = entry.feeLockOutpoint;
  if (!outpoint || zero(outpoint.txid)) return { ok: false, why: 'that entry names no fee lock outpoint' };
  if (zero(entry.feePreimage)) return { ok: false, why: 'that entry hands over no F, so its fee lock could never be claimed' };
  // ONE FEE LOCK IS ONE ENTRY TOO (kanban #1214): no fee lock was checked against another entry at all
  // kanban #1603: a claimed entry takes its fee lock back from an unclaimed copy. Kanban #3876 (#3808's gap on the fee path): this first guard
  // only ASKS whether it could (yieldNow false, a read) - the holder's rows go at the last re-check below, with no await before putFeeLock, so a
  // hand-over refused anywhere on the way (lockFieldsMatchEntry, the federation, H(F)) lets nothing go
  const feeHolder = () => { const t = round.feeLockAt ? round.feeLockAt(outpoint) : null; return t && !Buffer.from(t.entryId).equals(Buffer.from(entryIdBytes)) ? t.entryId : null; };
  const feeTaken = () => { const h = feeHolder(); return !!h && !claimTakesBack(round, entry, entryIdBytes, 'fee', outpoint, h, { yieldNow: false, inLockSet }); };
  if (feeTaken()) return { ok: false, why: 'that fee lock already pays the fee of another entry in this round: one lock is one entry' };
  const feeBackFrom = feeHolder();
  const feeNamedFirstWhy = 'that fee lock outpoint was named first by another entry (in this round or another, at this seat or another of the round): '
    + 'a lock pays for the entry that named it first (kanban #1489, #1692, #1758)';
  if (typeof namersAtPeers !== 'function' && namedFirstByAnother(round, entry, entryIdBytes, 'fee', outpoint, [], inLockSet)) return { ok: false, why: feeNamedFirstWhy };
  if (otherStakedUnderKey(round, entry, entryIdBytes, 'fee', { peerStakedLower: true, except: feeBackFrom, inLockSet }))   // kanban #3369, as for the stake
    return { ok: false, why: 'another entry of that player key already has a fee lock in this round: one player key, one fee lock (kanban #1215)' };
  // (kanban #2752) fields that can never be the entry's fee lock cost no federation question (a stock lock here; an Arena lock in arenaLockStands)
  if (claimPk instanceof Uint8Array && !namedClaims(contract) && !fields.arena) { const pre = lockFieldsMatchEntry({ lock: fields, entry, kind: 'fee', claimPk, expiryBlocks: contract.stakeExpiryBlocks }); if (!pre.ok) return pre; }
  const feeNamersAsked = askNamers(namersAtPeers, entry, 'fee', outpoint);   // beside the federation (kanban #1692, #1758)
  const arena = await arenaLockStands({ contract, entry, kind: 'fee', fields, outpoint, port, gate: namedGate, federationId: fed.federationId });
  let st, id, doorTimeDropped = false;
  if (arena) {
    if (!arena.ok) return arena;
    ({ atMs, dropped: doorTimeDropped } = doorTimeKept(round, atMs, atUntilMs, entry, entryIdBytes));   // the arena lock's answer came back now (kanban #1822, #1846)
    id = arena.contractId; st = { blockCount: arena.height };
    keepLockSessionFloor({ round, port, roundId: entry.roundId, federationId: fed.federationId, outpoint });
  } else {
  [st, id] = await Promise.all([port.status(outpoint), contractIdOfFields(port, fields)]);
  if (!st || !st.stored) return { ok: false, why: 'the federation holds no lock at the entry\'s fee_lock_outpoint' };
  ({ atMs, dropped: doorTimeDropped } = doorTimeKept(round, atMs, atUntilMs, entry, entryIdBytes));   // (kanban #1822, #1846)

  if (String(id) !== String(st.stored.contractId))
    return { ok: false, why: 'the lock at that outpoint is not the fee contract handed over: its id is another' };
  { const ex = await expirationOf(port, outpoint, st, fields);
    if (!ex.ok) return { ok: false, why: 'that fee contract\'s expiration is not the one the federation holds', readStraddle: true };
    st = ex.st; }
  if (!(claimPk instanceof Uint8Array)) return { ok: false, why: 'this signer node holds no claim key for that round' };
  const at = heightToCheckAt(st, fields, contract, certified);
  if (!at.ok && !at.expired) return at;
  const matches = lockMatchesEntry({ lock: fields, entry, kind: 'fee', claimPk, height: at.height, expiryBlocks: contract.stakeExpiryBlocks });
  if (!matches.ok) return matches;
  if (!at.ok) return at;   // kanban #3039: expired, and the entry's own lock
  }
  { const early = runsOutFirst({ round, contract, fields, height: st.blockCount, kind: 'fee', certified }); if (early) return early; }
  const feeNamers = await feeNamersAsked;
  if (namedFirstByAnother(round, entry, entryIdBytes, 'fee', outpoint, feeNamers, inLockSet)) return { ok: false, why: feeNamedFirstWhy };
  if (feeTaken()) return { ok: false, why: 'that fee lock already pays the fee of another entry in this round: one lock is one entry' };
  { const back = returnBegunHere(round, id, outpoint, entryIdBytes, 'fee'); if (back) return { ok: false, why: back }; }
  const idHolders = idHoldersToLetGo(round, entry, entryIdBytes, id, feeHolder(), inLockSet);   // kanban #4350, #4772: a refused round's kept lock too
  // kanban #7903: a fee lock alone stakes nothing and would hold no return back, so it lets nobody go
  if (!idHolders || (idHolders.length && !round.stakeLock(entryIdBytes))) return { ok: false, why: 'a lock with that contract id already stakes another entry at this signer node: its forfeit would cancel this lock too (one contract id, one lock - kanban #4350)' };
  if (namedFirstByAnother(round, entry, entryIdBytes, 'fee', outpoint, feeNamers, inLockSet)) return { ok: false, why: feeNamedFirstWhy };
  if (typeof round.pocketLockRefusal === 'function') { const why = round.pocketLockRefusal(entryIdBytes, entry, contract); if (why) return { ok: false, why }; }   // kanban #6149
  if (tooLate?.()) return { ok: false, askedLate: true, why: ANSWERED_LATE };   // kanban #7861, before the first write
  const feeBackNow = feeHolder();
  if (otherStakedUnderKey(round, entry, entryIdBytes, 'fee', { peerStakedLower: stakedAtPeer(feeNamers, entryIdBytes), except: feeBackNow, inLockSet }))
    return { ok: false, why: 'another entry of that player key already has a fee lock in this round: one player key, one fee lock (kanban #1215)' };
  // the writes, no await between them and the reads above: the other holders of the contract id (kanban #7903), the taken-back holder's rows (kanban
  // #3876), then any other the key's lower entry takes (#2477)
  if (!letIdHoldersGo(round, idHolders)) return { ok: false, why: 'a lock with that contract id already stakes another entry at this signer node: its forfeit would cancel this lock too (one contract id, one lock - kanban #4350)' };
  if (feeBackNow && !claimTakesBack(round, entry, entryIdBytes, 'fee', outpoint, feeBackNow, { inLockSet }))
    return { ok: false, why: 'that fee lock already pays the fee of another entry in this round: one lock is one entry' };
  if (otherStakedUnderKey(round, entry, entryIdBytes, 'fee', { yieldNow: true, peerStakedLower: stakedAtPeer(feeNamers, entryIdBytes), except: feeBackNow, inLockSet }))   // last: it may let another entry's rows go (kanban #2477)
    return { ok: false, why: 'another entry of that player key already has a fee lock in this round: one player key, one fee lock (kanban #1215)' };
  // THE FEE LOCK AND THE WAITING STAKE'S COUNTED ROW IN ONE COMMIT (kanban #5386, as #5179 on the stake path): a stop between them left
  // both locks held, every repeat POST /fee-lock and /lock answered "already verified here", and the stake never counted
  transact(round.db, () => {
    round.putFeeLock({ entryId: entryIdBytes, roundId: entry.roundId, outpoint, fields: lockFieldsToJson(fields), contractId: String(id), atMs });
    // AND A STAKE LOCK ALREADY VERIFIED AND WAITING FOR THIS ONE IS COUNTED NOW (pick a).
    const staked = round.stakeLock ? round.stakeLock(entryIdBytes) : null;
    // seen when both locks are held: the later of the two door times (kanban #1805)
    if (staked && !round.stakeSeen(entryIdBytes)) round.putStakeSeen({ entryId: entryIdBytes, paidMsat: lockFieldsFromJson(staked.fields).amountMsat,
      atMs: atMs === undefined || atMs === null ? undefined : Math.max(Number(atMs), Number(staked.verifiedMs) || 0) });
  });
  return { ok: true, contractId: String(id), feeMsat: fields.amountMsat, height: st.blockCount, doorTimeDropped };
}
