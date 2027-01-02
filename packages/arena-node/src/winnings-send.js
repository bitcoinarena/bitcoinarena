// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WINNINGS ARE ALWAYS SENT, BY THE SIGNER NODES, ON A FEDERATION ROUND (2026-09-21 13:25: "winnings are always
// sent. There is no Collect"; ruled for FEDERATION 2026-09-23 - the refund key is the committee's, the gateway is the
// lowest live key, and an invoice is taken only if its amount and its LUD-06 description hash stand).
//
// The winner names a Lightning address once, signed with the entry's session key (POST /payout-address), and after
// that nothing of the player's runs. When the round settles, the coordinating signer node proposes one SEND PLAN per
// qualifier that named an address - the invoice fetched from that address for what the lowest-key gateway's own fee
// leaves of the payout, that gateway, and an expiration inside its window - and every other signer node checks it
// for itself (protocol/winnings-send.js `sendPlanStands`) before it rebuilds the settlement, which then pays each
// such qualifier by an outgoing contract to the invoice, refunding to the committee claim key. Once the guardians
// accept the settlement, the signer nodes sign the invoice's consensus hash with the claim key - the gateway pays
// only with that signature - and the gateway is asked to pay. The preimage it reveals is checked against the
// invoice's hash and kept on every signer node: one payment row each.
//
// Every message a signer node signs it rebuilds from its own store and its own tool first: no door takes a message.
//
// AND THE DONATION SET'S 25% OF A WALK-AWAY'S LOCK (RULED 2026-09-30, destination 1), sent the same way: one plan
// per recipient of the round's donation set, its invoice fetched from that recipient's LNURL, agreed by the seats,
// kept (donation_sends, under the send id `donationSendId`), signed, asked of the gateway, and re-sent if unpaid. A
// recipient has no key, so it is paid only by the send - there is no contract only its owner could move.
// A RECIPIENT THAT DOES NOT ANSWER (RULED 2026-09-30, hole 1 (a)) is planned HELD - a row with no invoice - and its
// share is settled into a pre-expired contract under the committee claim key; the proposer's sweep retries that same
// recipient, and once it answers, the held contract is spent (the re-send's refund) into the send to its invoice.
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { schnorr } from './schnorr.js';
import { lightningAddressEndpoint, payRequestStands, callbackFor, invoiceAnswersPayRequest } from '../../arena-protocol/src/lnurl-pay.js';
import { sendableInvoiceMsat, lowestLiveGateway, sendPlanStands, proposedExpiration, provesDonationInvoice, verifyUrlRefusal, donationProofStands, payoutGateway, gatewayUrlKey } from '../../arena-protocol/src/winnings-send.js';
import { priceFrontJudged } from '../../arena-protocol/src/price-front-cutover.js';
import { GATEWAY_EPOCH_BLOCKS } from '../../arena-protocol/src/gateway-seats.js';
import { GATEWAY_FEE_MAX_REFERENCE } from '../../arena-protocol/src/federation-record.js';
import { TWO_ZERO_VERSION } from '../../arena-protocol/src/constants.js';
// kanban #4459: how many epochs past a round's census epoch a HELD payout looks for a newer seating (about ten years of days)
const SEATING_SCAN_EPOCHS = 3700;
// kanban #4471: at most this many held payouts named at once (the oldest named first gives way)
const HELD_NAMED_MOST = 1000;
import { signShare340, aggregate340, nonceGenerate340 } from '../../arena-protocol/src/frost-bip340.js';
import { toHex, fromHex, sha256, taggedHash } from '../../arena-protocol/src/hash.js';
import { receiptsNeeded } from '../../arena-protocol/src/threshold.js';
import { decodeBolt11 } from '../../arena-protocol/src/bolt11.js';
import { textUpTo, binaryUpTo } from './peer-read.js';
// EVERY PEER ANSWER HERE IS READ UP TO A BOUND (kanban #2728, #1489 r5-gossip-2): a sealed share, a commitment or a share is ~100 bytes and a
// refusal one line, but they were read whole (arrayBuffer / text), bounded only in time - one seat answered GET /share with 64 MiB and every
// honest seat opening a stake buffered it, per open. Now PEER_SMALL_BYTES each, the stream cancelled past it (over it is a refusal).
const PEER_SMALL_BYTES = 64 * 1024;
const whyUpTo = async (r) => (r.body === undefined && typeof r.text === 'function' ? r.text() : textUpTo(r, PEER_SMALL_BYTES));
import { decodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { encodeCommitments, decodeCommitments, decodeShare, commitmentListRefusal, decodePeerCommitment, peerCommitmentRefusal, leftOffLast, committedIds, MOST_COMMITMENTS } from './pool-wire.js';
import { largestPayoutMsat, lnv2FeeMsat } from '../../arena-protocol/src/lock-settlement.js';
import { urlOfLnurl } from '../../arena-protocol/src/bech32.js';
import { stateOf } from './settlement-state.js';
import { namedClaimKeys } from '../../arena-protocol/src/arena-lock.js';
import { NamedNonces, aggregateBatch, encodeNamedCommitment, decodeNamedCommitment } from './named-settlement.js';
import { askPeers, askWithin, PEER_ASK_MS, PEER_GRACE_MS } from './peer-ask.js';
import { NoncePool, SignerLists, sharesRefused, BOUND_ELSEWHERE } from './nonce-pool.js';
import { sendHoldOn } from './test-named-offence.js';
import { invoicePayee } from '../../arena-protocol/src/bolt11.js';
import { SEND } from './send-state.js';
import { transact } from './store.js';
import { invoiceExpired } from './one-payout.js';
import { PLAN_ASK, sendPlanAskHeaders, checkSendPlanAsk, sendCommitAskBody } from './send-plan-ask.js';
import { readJsonBounded } from './lnurl-read.js';
import { misnamedSigners, spoiltShares } from './signer-guard.js';
import { lnurlPublicFetch, hostReach, hostOf } from './public-fetch.js';
import { TEST_DONATION_ENDPOINTS } from '../../arena-protocol/src/test-donation-sets.js';

/** WHO AN INVOICE PAYS (kanban #1154): the node key its BOLT11 signature recovers to, hex; throws if none. */
export const payeeOf = (invoice) => invoicePayee(invoice, (sig64, bit, digest) =>
  secp256k1.Signature.fromBytes(sig64, 'compact').addRecoveryBit(bit).recoverPublicKey(digest).toBytes(true));

/** How long an address's LNURL endpoint is waited for, at its pay request and at its callback each (kanban #1074): it is no seat, and fetch alone waits 300 s. */
export const LNURL_ASK_MS = 15000;

/** Where an address's pay request is: a Lightning address (LUD-16), or a donation recipient's LNURL (LUD-01). */
function payRequestUrl(address) {
  if (/^lnurl1/i.test(String(address || ''))) {
    try { return { ok: true, url: urlOfLnurl(String(address).toLowerCase()) }; } catch (e) { return { ok: false, why: `that LNURL does not decode: ${e.message}` }; }
  }
  return lightningAddressEndpoint(address);
}

const refuse = (why, status = 409) => ({ ok: false, status, why });
/**
 * A FAILED FETCH, IN FULL (kanban #1044): fetch says only "fetch failed" - the reason (ECONNREFUSED 127.0.0.1:18777, a reset, a timeout) is in its cause chain.
 * Every message and code down the chain, joined, so a held donation share says why it was held.
 */
export function fetchErrorText(e) {
  const out = [];
  for (let c = e, i = 0; c && i < 5; c = c.cause, i++) {
    const bits = [c.name && c.name !== 'Error' && c.name !== 'TypeError' ? c.name : '', c.message || (typeof c === 'string' ? c : ''), c.code || '',
      c.address ? `${c.address}${c.port ? `:${c.port}` : ''}` : ''].filter(Boolean);
    if (bits.length) out.push(bits.join(' '));
    if (Array.isArray(c.errors)) for (const x of c.errors.slice(0, 3)) out.push(fetchErrorText(x));
  }
  return out.join(' <- ') || String(e);
}
const PAID = SEND.PAID;
/** Where an attempt's contract stands at the federation (kanban #1186, contractFate). */
export const CONTRACT_FATE = Object.freeze({ LIVE: 'LIVE', EXPIRED: 'EXPIRED', GONE: 'GONE', NEVER: 'NEVER' });
// A send's nonce pairs: kept per asker, at most this many per asker and message (kanban #1806, #2237, #2308 - ported to 2.0, kanban #1489)
const PAIRS_PER_SEND = 256;
const commitmentKey = (c) => `${toHex(c.hiding)}:${toHex(c.binding)}`;
const listKey = (commitments) => commitments.map((c) => `${c.id}:${toHex(c.hiding)}:${toHex(c.binding)}`).sort().join('|');
const plain = (row) => ({ entry: toHex(row.entryId), attempt: row.attempt || 0, address: row.address, invoice: row.invoice,
  paymentHash: row.paymentHash, invoiceMsat: String(row.invoiceMsat), payoutMsat: String(row.payoutMsat), owedMsat: String(row.owedMsat),
  gatewayUrl: row.gatewayUrl, gatewayPk: row.gatewayPk, expiration: String(row.expiration), ...(row.verify ? { verify: String(row.verify) } : {}),   // kanban #3828: only when there is one, so older plans keep their ids
  ...(Array.isArray(row.unreachable) && !row.invoice ? { unreachable: row.unreachable } : {}) });   // kanban #4311: a version-40 held row's words (not in the plan's id)

/**
 * AN UNREACHABLE WORD (kanban #4311, ruling #4448 (b), version 40): a seat that asked a donation recipient for an invoice and got none it can use
 * signs, with its node key (BIP-340), that it could not reach it - over the round, the row's entry, the address, the attempt and the time.
 * A version-40 send plan may hold a donation row only with such words from f + 1 distinct seats of the round's committee (at least one honest
 * seat could not reach the recipient); then every seat takes the held row, even one that reaches the recipient itself, so no walk-away stalls.
 * One seat alone can no longer turn a reachable recipient's send HELD (audit #4138 q93-seat-faucet-1).
 */
export function unreachableWordDigest({ roundId, entryId, address, attempt = 0, at }) {
  const a = new TextEncoder().encode(String(address));
  const out = new Uint8Array(76 + a.length);
  out.set(roundId, 0); out.set(entryId, 32);
  const dv = new DataView(out.buffer); dv.setUint32(64, Number(attempt)); dv.setBigUint64(68, BigInt(at));
  out.set(a, 76);
  return taggedHash('arena/unreachable-donation', out);
}
export function signUnreachableWord({ roundId, entryId, address, attempt = 0, at, secret, pubkey }) {
  return { entry: toHex(entryId).toLowerCase(), node: toHex(pubkey).toLowerCase(), at: String(at),
    sig: toHex(schnorr.sign(unreachableWordDigest({ roundId, entryId, address, attempt, at }), secret)) };
}
/** The words that stand: by a seat of `seats` (hex), one per seat, each a valid signature over this row. Never throws. */
export function unreachableWordsStanding(words, { roundId, entryId, address, attempt = 0, seats }) {
  if (!Array.isArray(words)) return [];
  const seatSet = new Set((seats || []).map((k) => String(k).toLowerCase()));
  const seen = new Set(); const out = [];
  for (const w of words.slice(0, 4 * seatSet.size + 4)) {
    if (!w || typeof w !== 'object') continue;
    const word = (x) => (typeof x === 'string' || typeof x === 'number' ? String(x) : '');   // kanban #8441: an object's own toString threw out of the plan
    const node = word(w.node).toLowerCase(), sig = word(w.sig), at = word(w.at);
    if (!/^[0-9a-f]{64}$/.test(node) || !/^[0-9a-f]{128}$/i.test(sig) || !/^\d{1,16}$/.test(at)) continue;
    if (!seatSet.has(node) || seen.has(node)) continue;
    let good = false;
    try { good = schnorr.verify(fromHex(sig), unreachableWordDigest({ roundId, entryId, address, attempt, at }), fromHex(node)); } catch { good = false; }
    if (!good) continue;
    seen.add(node); out.push({ entry: toHex(entryId).toLowerCase(), node, at, sig: sig.toLowerCase() });
  }
  return out;
}
// how a seat's word, or the invoice it got from a recipient, rides on its refusal text (the asker's hold loop reads them back, kanban #4311)
const WORD_TAG = 'unreachable-word', ANSWERS_TAG = 'answers-here';
export function wordsInRefusals(refused) {
  const words = [], invoices = [];
  for (const x of refused || []) for (const m of String(x).matchAll(/\[(unreachable-word|answers-here) (\{[^\[\]]{1,4000}\})\]/g)) {
    let v; try { v = JSON.parse(m[2]); } catch { continue; }
    if (!v || typeof v !== 'object' || typeof v.entry !== 'string' || !/^[0-9a-f]{64}$/.test(v.entry)) continue;   // kanban #8441
    (m[1] === WORD_TAG ? words : invoices).push(v);
  }
  return { words, invoices };
}

export class WinningsSend {
  /**
   * @param round      the signer node's Round (payoutAddress, putSendPlan, sendPlansOf, markSend, putWinnings)
   * @param port       its stake-lock port (gateways, send)
   * @param lnurlFetch how an address's LNURL endpoint is fetched (a test hands its own). The default asks the PUBLIC internet only (kanban #1919):
   *   https on a public name and address, redirects checked hop by hop, .onion over http - a payout address naming 127.0.0.1 is never fetched
   * @param peersFor   (roundIdBytes) => [base URL] - the round's other settlement signer nodes
   */
  constructor({ round, port, curve, random, peersFor, fetcher, lnurlFetch = null, network = 'regtest', scopeParam = '', dkg = null,
    peerAskMs = PEER_ASK_MS, peerGraceMs = PEER_GRACE_MS, lnurlMs = LNURL_ASK_MS, localHosts = [], versionOf = null, seatedGatewaysOf = null, feeMaxOf = null, committeeOf = null }) {
    // `versionOf(roundId)`: the round's protocol version, when the caller knows it better than this seat's round row (kanban #3828's gate)
    this.versionOf = versionOf;
    // `seatedGatewaysOf(fid, epoch)`: the seated gateways this seat holds for a federation and epoch (server.js, kanban #4330 step 2), or null
    this.seatedGatewaysOf = seatedGatewaysOf;
    // `feeMaxOf(fid)`: the federation record's gatewayFeeMax, else GATEWAY_FEE_MAX_REFERENCE (ruling #4413 on 2.0) - the cap a seated payout gateway's fees are judged by
    this.feeMaxOf = feeMaxOf;
    this.heldPayouts = new Map();   // kanban #4471: the held payouts named on the owner page
    // `scopeParam`: A LATE SETTLEMENT'S SENDS (slice C3b-2a) - `&late=<entry>` on every signing and paid call to a peer,
    // so the peer answers from that late settlement's rows; empty for the round's own sends.
    // `dkg`: the public shares that name a seat whose share does not stand (kanban #1074); the bounds: how long a seat, and an LNURL endpoint, is waited for
    Object.assign(this, { round, port, curve, random, peersFor, fetcher, lnurlFetch, network, scopeParam, dkg, peerAskMs, peerGraceMs, lnurlMs });
    // `localHosts`: the operator's own "host[:port]" LNURL servers inside its network (a regtest harness's, ARENA_LNURL_LOCAL_HOSTS) - kanban #2236
    this.localHosts = (localHosts || []).map((h) => String(h).toLowerCase());
    // THE DEFAULT LNURL FETCH (kanban #1919, #2236): the PUBLIC internet only (lnurlPublicFetch: https on a public name and address, redirects checked
    // hop by hop, .onion over http); the operator's own local recipients (lnurlLocal, and their callbacks on the same hosts) by the process's fetch
    if (!this.lnurlFetch) this.lnurlFetch = (u, o) => (this.lnurlLocalHost(u) ? fetch(u, o) : lnurlPublicFetch(u, o));
    this.pairs = new Map();      // `${kind}:${round}:${entry}:${attempt}` -> a protocol-27 S member's named nonce for that signature
    // `${kind}:${round}:${entry}:${attempt}` -> the FROST pairs handed out for that signature, ONE PER ASK (nonce-pool.js, kanban #2011 - the forfeit's #1521
    // rule): one unspent pair handed to every asker let a stranger ask for it and at once spend it on a list of made-up commitments, and every
    // honest list was refused ("keeps no second pair") - the winner was never paid while he kept doing it
    this.pairHoldMs = 2 * (this.peerAskMs + this.peerGraceMs);
    this.noncePool = new NoncePool({ holdMs: () => this.pairHoldMs });
    // the pair keys a FROST share was given on (kanban #1629): a kept re-send that one was signed on is never replaced - the pool drops spent pairs
    this.signedKeys = new Set();
    this.lists = new SignerLists();   // a signing's query -> the peers left off its next list, and its poisoned lists (kanban #1074, #2011)
    this.rebuilt = new Map();    // an unsigned re-send transaction, by everything it is built from
    this.resendSaid = new Map(); // `${round}:${entry}` -> the last reason a re-send's invoice did not stand, as said (kanban #1044)
    this.heldWords = new Map();  // `${round}:${entry}` -> the UNREACHABLE words a kept version-40 held row stood on (kanban #4311)
    this.committeeOfFn = committeeOf;
  }

  /**
   * THE PORT OF THIS ROUND'S FEDERATION (RULED 2026-10-13: "Every node serves every federation"): a
   * router's own port for the round's federation, else the one port this node has, as before.
   */
  async portFor(roundIdBytes) {
    const p = this.port;
    if (!p || typeof p.forFederation !== 'function') return p;
    const row = this.round.get(roundIdBytes);
    if (!row) return p;
    const c = decodeRoundContract(new Uint8Array(row.contract));
    return (await p.forFederation(toHex(c.federationId))) || p;
  }

  /**
   * THE SEATED GATEWAYS A ROUND'S PAYOUTS GO THROUGH (kanban #4330 step 3, rulings #4359, #4413): for a round whose census height is at or above
   * the 1.9.31 cut-over (#4066), the gateways seated for its federation in the epoch of its census height - [] while this seat holds none,
   * so its payouts are HELD, never sent through an unseated gateway. undefined below the cut-over: the lowest live key, as before.
   */
  seatedFor(roundIdBytes) {
    const c = this.roundContractOf(roundIdBytes);
    // 2.0 (ruling #4359): every version-40 round too, beside the 1.9.31 cut-over
    if (!c || !(priceFrontJudged(c) || Number(c.protocolVersion) >= TWO_ZERO_VERSION)) return undefined;
    const s = typeof this.seatedGatewaysOf === 'function'
      ? this.seatedGatewaysOf(toHex(c.federationId), Math.floor(Number(c.censusHeight) / GATEWAY_EPOCH_BLOCKS) - 1) : null;
    return Array.isArray(s) ? s : [];
  }

  /** THE FEE CAP A SEATED PAYOUT GATEWAY IS JUDGED BY (ruling #4413, 2.0): the round's federation record's gatewayFeeMax, else GATEWAY_FEE_MAX_REFERENCE. */
  feeMaxFor(roundIdBytes) {
    const c = this.roundContractOf(roundIdBytes);
    let f = null;
    try { f = c && typeof this.feeMaxOf === 'function' ? this.feeMaxOf(toHex(c.federationId)) : null; } catch { f = null; }
    const m = f || GATEWAY_FEE_MAX_REFERENCE;
    return { baseMsat: BigInt(m.baseMsat), ppm: BigInt(m.ppm) };
  }

  /** The round's decoded contract, or null when this seat holds no such round. */
  roundContractOf(roundIdBytes) {
    const row = this.round.get(roundIdBytes);
    return row ? decodeRoundContract(new Uint8Array(row.contract)) : null;
  }

  /**
   * THE SEATING ONE PAYOUT GOES BY, AND ITS FAILED SEATS (kanban #4459, ruling #4471 on #4359 4-5): failure is judged PER EPOCH. Attempt 0 reads
   * the census epoch; attempt k+1 reads the gateway epoch of attempt k's expiration height (floor(h / 144) - 1, the census formula: the height its
   * contract became refundable, a fact every seat holds in the same row - never a seat's own tip), and never an epoch before the one attempt k
   * went in. A seat that failed the payout in epoch E is not asked again in E; in a later epoch that seats it again it is eligible like any seated
   * gateway (being seated again is the "it pays again" #2094 waited for). When every seat of the epoch read has failed it there, or this seat does
   * not hold that epoch, the next epoch whose seating is held is read. The order among the eligible is payoutGatewayOrder's H(payout id || node),
   * so every seat (and sendPlanStands) meets on the same gateway. No epoch with an eligible seat held: { seated: [], failed: [] }, the payout HELD.
   * { seated: undefined } below the cut-over.
   */
  payoutSeating(roundIdBytes, entryHex, listed, upTo = Infinity) {
    const seated = this.seatedFor(roundIdBytes);
    if (seated === undefined) return { seated, failed: [] };
    if (typeof this.seatedGatewaysOf !== 'function') return { seated, failed: this.failedSeats(roundIdBytes, entryHex, seated, upTo) };
    const c = this.roundContractOf(roundIdBytes);
    const fid = toHex(c.federationId), e0 = Math.floor(Number(c.censusHeight) / GATEWAY_EPOCH_BLOCKS) - 1;
    const held = new Map();
    const seatingOf = (e) => { if (!held.has(e)) { const s = this.seatedGatewaysOf(fid, e); held.set(e, Array.isArray(s) ? s : null); } return held.get(e); };
    const rows = this.round.sendAttemptsOf(roundIdBytes).filter((r) => toHex(r.entryId) === entryHex && r.attempt <= upTo && r.gatewayUrl)
      .sort((x, y) => Number(x.attempt) - Number(y.attempt));
    const went = [];   // { key, at }: each attempt's gateway URL key and the epoch it went in
    const failedIn = (e, s) => { const keys = new Set(went.filter((x) => x.at === e).map((x) => x.key));
      return s.filter((x) => x && keys.has(gatewayUrlKey(x.url))).map((x) => String(x.node).toLowerCase()); };
    let base = e0;
    for (const r of rows) {
      // the epoch attempt r went in: the first from its base whose seating seats its gateway and had not seen it fail there; none held - its base
      const key = gatewayUrlKey(r.gatewayUrl);
      let at = base;
      for (let e = base; e <= base + SEATING_SCAN_EPOCHS; e++) {
        const s = seatingOf(e); if (!s) continue;
        const own = s.find((x) => x && gatewayUrlKey(x.url) === key);
        if (own && !failedIn(e, s).includes(String(own.node).toLowerCase())) { at = e; break; }
      }
      went.push({ key, at });
      const ex = Number(r.expiration);
      base = Math.max(at, Number.isSafeInteger(ex) && ex > 0 ? Math.floor(ex / GATEWAY_EPOCH_BLOCKS) - 1 : at);
    }
    for (let e = base; e <= base + SEATING_SCAN_EPOCHS; e++) {
      const s = seatingOf(e); if (!s || !s.length) continue;
      const failed = failedIn(e, s);
      if (payoutGateway({ payoutId: fromHex(entryHex), seated: s, listed, failed, feeMax: this.feeMaxFor(roundIdBytes) })) return { seated: s, failed };
    }
    return { seated: [], failed: [] };
  }

  /** The seated nodes whose gateway an entry's attempts 0..upTo went through (ruling #4359 4: a failed gateway is judged by its seat, never its URL). */
  failedSeats(roundIdBytes, entryHex, seated, upTo = Infinity) {
    const urls = new Set(this.round.sendAttemptsOf(roundIdBytes).filter((r) => toHex(r.entryId) === entryHex && r.attempt <= upTo && r.gatewayUrl)
      .map((r) => gatewayUrlKey(r.gatewayUrl)));
    return (seated || []).filter((x) => x && urls.has(gatewayUrlKey(x.url))).map((x) => String(x.node).toLowerCase());
  }

  /** The address's LUD-06 pay request, as THIS signer node fetches it. Its answer, and the callback's, is read to at most
   *  LNURL_MAX_BYTES (kanban #1562): the address is the player's own server, asked by every seat of the committee at once. */
  async payRequest(address, amountMsat) {
    const ep = payRequestUrl(address);
    if (!ep.ok) return refuse(ep.why);
    // NEVER A HOST INSIDE THE SEAT'S NETWORK (kanban #2236, the #1809 guard of the faucet): the address is the player's pick, and every signer node
    // of the committee fetches it - so a host that is not on the public internet, by its name or by where it resolves, is never asked
    const local = this.lnurlLocal(ep.url);
    if (!local) { const why = await this.publicRefusal(ep.url); if (why) return refuse(why); }
    let said;
    try { said = await askWithin(async (signal) => readJsonBounded(await this.lnurlFetch(ep.url, { signal })), this.lnurlMs); } catch (e) { return refuse(`${ep.url} did not answer: ${fetchErrorText(e)}`); }
    const pr = payRequestStands(said, amountMsat);
    return pr.ok ? { ok: true, ...pr, local: local ? hostOf(ep.url) : null, endpoint: ep.url } : refuse(pr.why);
  }

  /** An LNURL the operator itself runs inside its network (kanban #2236): the test donation set's two recipients off mainnet, or a host the operator listed. */
  lnurlLocal(url) {
    if (!/^(bitcoin|mainnet)$/.test(String(this.network)) && TEST_DONATION_ENDPOINTS.includes(String(url))) return true;
    return this.localHosts.includes(hostOf(url));
  }

  /** A host the operator's own local recipients live on (kanban #2236): a listed host, or off mainnet a test donation recipient's host - fetched by the process's own fetch. */
  lnurlLocalHost(url) {
    const h = hostOf(url);
    if (!h) return false;
    if (this.localHosts.includes(h)) return true;
    return !/^(bitcoin|mainnet)$/.test(String(this.network)) && TEST_DONATION_ENDPOINTS.some((e) => hostOf(e) === h);
  }

  /** Why this URL is not fetched for a stranger (kanban #2236), or null: https on port 443 only, no internal name, every address it resolves to global. */
  async publicRefusal(url) {
    let reach;
    try { reach = await askWithin(() => hostReach(url), this.lnurlMs); } catch { reach = 'unresolved'; }
    return reach === 'internal' ? `${hostOf(url) || 'that URL'} is not a public HTTPS host, and a seat asks no host inside its own network for an address` : null;
  }

  /** Does this round send a donation share only on a proven invoice (kanban #3828)? By the round's own version. */
  provesDonations(roundIdBytes) {
    try {
      if (typeof this.versionOf === 'function') return provesDonationInvoice({ protocolVersion: this.versionOf(roundIdBytes) });
      const row = this.round.get(roundIdBytes);
      return !!row && provesDonationInvoice(decodeRoundContract(new Uint8Array(row.contract)));
    } catch { return false; }
  }

  /** Does a held donation row of this round need f + 1 seats' UNREACHABLE words (kanban #4311, ruling #4448 (b))? From version 40. */
  heldNeedsWords(roundIdBytes) {
    try {
      if (typeof this.versionOf === 'function') return Number(this.versionOf(roundIdBytes)) >= TWO_ZERO_VERSION;
      const row = this.round.get(roundIdBytes);
      return !!row && Number(decodeRoundContract(new Uint8Array(row.contract)).protocolVersion) >= TWO_ZERO_VERSION;
    } catch { return false; }
  }

  /** The round's committee (hex node keys) and f + 1 = seats - needed + 1 (as order-batch.js, kanban #4261); none known: no held row stands. */
  committeeOf(roundIdBytes) {
    try {
      if (typeof this.committeeOfFn === 'function') return this.committeeOfFn(roundIdBytes);
      const row = this.round.get(roundIdBytes);
      const c = decodeRoundContract(new Uint8Array(row.contract));
      const seats = c.nodes.map((k) => toHex(k).toLowerCase());
      return { seats, fPlusOne: seats.length - receiptsNeeded(c.settlementSlots || seats.length) + 1 };
    } catch { return { seats: [], fPlusOne: Infinity }; }
  }

  /** This seat's own UNREACHABLE word for a row, or null when it holds no node key. */
  ownWord(roundIdBytes, entryId, address) {
    const r = this.round;
    if (!r || !r.identity || !r.identity.secret || !r.pubkey) return null;
    return signUnreachableWord({ roundId: roundIdBytes, entryId, address, at: Date.now(), secret: r.identity.secret, pubkey: r.pubkey });
  }

  standingWords(roundIdBytes, entryId, address, words) {
    return unreachableWordsStanding(words, { roundId: roundIdBytes, entryId, address, seats: this.committeeOf(roundIdBytes).seats });
  }

  /** A version-40 refusal of a donation row carries what this seat saw: its own UNREACHABLE word, or the invoice it got (kanban #4311). */
  wordTail(roundIdBytes, entryId, address) {
    if (!this.heldNeedsWords(roundIdBytes)) return '';
    const w = this.ownWord(roundIdBytes, entryId, address);
    return w ? ` [${WORD_TAG} ${JSON.stringify(w)}]` : '';
  }

  /** A peer's invoice for a recipient this seat cannot reach, planned as its row (ruling #4448 4: liveness); its peers check it as any. */
  peerInvoice(handed, invoiceMsat) {
    try {
      const d = decodeBolt11(String(handed.invoice));
      if (d.amountMsat !== invoiceMsat) return refuse(`a peer's invoice is for ${d.amountMsat} msat, not ${invoiceMsat}`);
      return { ok: true, invoice: String(handed.invoice), paymentHash: toHex(d.paymentHash).toLowerCase(), ...(handed.verify ? { verify: String(handed.verify) } : {}) };
    } catch (e) { return refuse(`a peer's invoice does not decode: ${e.message}`); }
  }

  /** The words a kept held row stood on, in memory and in the store (kanban #4469: a restart served the row without them). */
  keepHeldWords(roundIdBytes, r) {
    const k = `${toHex(roundIdBytes)}:${toHex(r.entryId)}`;
    if (r.unreachable) this.heldWords.set(k, r.unreachable); else this.heldWords.delete(k);
    if (typeof this.round.putHeldWords === 'function') { try { this.round.putHeldWords(roundIdBytes, r.entryId, r.unreachable || null); } catch { /* kept in memory */ } }
  }

  /** The kept rows, each held one with the words it stood on. */
  withWords(roundIdBytes, rows) {
    return rows.map((r) => {
      // kanban #4469: read back from the store after a restart (the Map is this process's only)
      const w = !r.invoice && (this.heldWords.get(`${toHex(roundIdBytes)}:${toHex(r.entryId)}`)
        || (typeof this.round.heldWordsOf === 'function' ? this.round.heldWordsOf(roundIdBytes, r.entryId) : null));
      return w ? { ...r, unreachable: w } : r;
    });
  }

  /**
   * THE ADDRESS'S OWN PROOF OF AN INVOICE (kanban #3828, LUD-21): `verify` https on `endpoint`'s host, fetched by this seat itself (no redirect),
   * answering status OK and the same `pr`, of the plan's payment hash. { ok } or a refusal; never a guess.
   */
  async proofHolds({ endpoint, verify, invoice, paymentHash, settledOk = false }) {
    const bad = verifyUrlRefusal(verify, hostOf(endpoint));
    if (bad) return refuse(bad);
    if (!this.lnurlLocal(String(verify)) && !this.localHosts.includes(hostOf(verify))) { const why = await this.publicRefusal(String(verify)); if (why) return refuse(`the address's verify URL: ${why}`); }
    let answer;
    try {
      answer = await askWithin(async (signal) => {
        const r = await this.lnurlFetch(String(verify), { signal, redirect: 'error' });
        if (r && r.status >= 300 && r.status < 400) throw new Error(`it answered a redirect (${r.status}), and a proof is read on the address's own host only`);
        return readJsonBounded(r);
      }, this.lnurlMs);
    } catch (e) { return refuse(`the address's verify URL did not answer: ${fetchErrorText(e)}`); }
    const s = donationProofStands({ answer, invoice, paymentHash, settledOk });
    return s.ok ? { ok: true } : refuse(s.why);
  }

  /** Why no payout of `entryId` is planned on that invoice (kanban #7012), or null: it is another payout's here, or another row's of the same plan. */
  invoiceTaken(entryId, paymentHash, rows = []) {
    const hash = String(paymentHash || '').toLowerCase(), entry = toHex(entryId);
    if (!hash) return null;
    if (rows.some((r) => String(r.paymentHash || '').toLowerCase() === hash && toHex(r.entryId) !== entry)
      || (typeof this.round.invoiceOfAnother === 'function' && this.round.invoiceOfAnother(entryId, hash))) return 'that invoice belongs to another payout here: this one needs one of its own';
    return null;
  }

  /** Why an invoice, a peer's or this seat's own, cannot carry that payout when a plan is judged first (kanban #7012), or null: another payout's, or ended. */
  invoiceUnfit(entryId, { invoice, paymentHash }, rows = []) { return this.invoiceTaken(entryId, paymentHash, rows) || invoiceExpired(invoice, Date.now()); }

  /** The invoice for exactly `amountMsat`, checked by amount and LUD-06 description hash. `proof`: and proven by the address's LUD-21 verify (kanban #3828). */
  async invoiceFor(address, amountMsat, { proof = false } = {}) {
    const pr = await this.payRequest(address, amountMsat);
    if (!pr.ok) return pr;
    // ITS CALLBACK TOO (kanban #2236): an operator's own local recipient may call back on its own host; any other callback is https on a public host
    if (!(pr.local && (hostOf(pr.callback) === pr.local || this.localHosts.includes(hostOf(pr.callback))))) {
      const why = await this.publicRefusal(pr.callback);
      if (why) return refuse(`the address's callback: ${why}`);
    }
    let said;
    try { said = await askWithin(async (signal) => readJsonBounded(await this.lnurlFetch(callbackFor({ callback: pr.callback, amountMsat }), { signal })), this.lnurlMs); }
    catch (e) { return refuse(`the address's callback did not answer: ${fetchErrorText(e)}`); }
    const inv = invoiceAnswersPayRequest({ invoice: said && said.pr, amountMsat, metadata: pr.metadata, network: this.network });
    if (!inv.ok) return refuse(inv.why);
    let payee;
    try { payee = payeeOf(said.pr); } catch (e) { return refuse(`the address's own invoice names no payee: ${e.message}`); }
    if (proof) {
      const held = await this.proofHolds({ endpoint: pr.endpoint, verify: said.verify, invoice: said.pr, paymentHash: toHex(inv.paymentHash) });
      if (!held.ok) return refuse(`no LUD-21 proof for the address's invoice: ${held.why}`);
    }
    return { ok: true, invoice: said.pr, paymentHash: toHex(inv.paymentHash), metadata: pr.metadata, payee, endpoint: pr.endpoint, ...(proof ? { verify: String(said.verify) } : {}) };
  }

  /**
   * THE COORDINATOR'S PROPOSAL: one plan per qualifier of `base` whose entry named an address. Kept, and returned;
   * a round already planned is not planned again. A bad invoice is a refusal: no payout output is built on it.
   */
  // `hold`: donation addresses planned HELD without asking them - the seats' refusal named them unreachable there.
  // VERSION 40 (kanban #4311, ruling #4448 (b)): `hold` is not used; `words` (entry hex -> UNREACHABLE words the seats handed back) and `invoices`
  // (entry hex -> { invoice, verify } a seat got from a recipient this one cannot reach) decide instead: a donation row is held only on f + 1 words.
  async propose(roundIdBytes, base, { hold = new Set(), words = new Map(), invoices = new Map() } = {}) {
    this.dropIfStale(roundIdBytes, base);
    const kept = this.round.sendPlansOf(roundIdBytes);
    if (kept.length) return { ok: true, rows: this.withWords(roundIdBytes, kept) };
    const v40 = this.heldNeedsWords(roundIdBytes);
    const f1 = v40 ? this.committeeOf(roundIdBytes).fPlusOne : 0;
    const wanting = this.wanting(base);
    if (!wanting.length) return { ok: true, rows: [] };
    const g = await (await this.portFor(roundIdBytes)).gateways();
    const seated = this.seatedFor(roundIdBytes);
    const lowest = seated === undefined ? lowestLiveGateway(g.gateways) : null;
    if (seated === undefined && !lowest) return refuse('the round\'s federation has no live gateway to send the winnings through');
    const rows = [];
    const proves = this.provesDonations(roundIdBytes);   // kanban #3828: a donation share only on a proven invoice, else HELD
    for (const { entryId, payout, address, donation } of wanting) {
      // EACH PAYOUT ITS OWN SEATED GATEWAY (kanban #4330, ruling #4359 2): the first of H(tag || entry || seated node key); none left is HELD
      const by = seated === undefined ? null : this.payoutSeating(roundIdBytes, toHex(entryId), g.gateways, -1);   // kanban #4459
      const gw = seated === undefined ? lowest : payoutGateway({ payoutId: entryId, seated: by.seated, listed: g.gateways, failed: by.failed, feeMax: this.feeMaxFor(roundIdBytes) });
      if (!gw && !donation) return refuse('HELD: no gateway seated for the round\'s federation and epoch carries that payout here, and none unseated ever does');
      if (!gw) {
        rows.push({ entryId, roundId: roundIdBytes, attempt: 0, address, invoice: '', paymentHash: '', invoiceMsat: 0n, payoutMsat: payout.msat,
          owedMsat: payout.owedMsat, gatewayUrl: '', gatewayPk: '', expiration: 0n, donation: true, heldWhy: 'no seated gateway' });
        continue;
      }
      const invoiceMsat = sendableInvoiceMsat(payout.msat, gw.sendFeeDefault);
      if (invoiceMsat <= 0n) return refuse(`a payout of ${payout.msat} msat does not cover the gateway's own fee`);
      const eh = toHex(entryId);
      const given = v40 && donation ? this.standingWords(roundIdBytes, entryId, address, words.get(eh) || []) : [];
      let inv = v40 && donation && given.length >= f1 ? refuse(`${given.length} seats of the round could not reach it`)
        : !v40 && donation && hold.has(address) ? refuse('a seat could not reach it') : await this.invoiceFor(address, invoiceMsat, { proof: !!donation && proves });
      const own = (x) => { const t = x.ok ? this.invoiceUnfit(entryId, x, rows) : null; return t ? refuse(t) : x; };   // kanban #7012
      inv = own(inv);
      // VERSION 40: HELD ONLY ON f + 1 SEATS' WORDS (kanban #4311) - this seat's own among them when it cannot reach the recipient either; short of
      // them, a seat's invoice for the recipient is planned (its peers check it as any), else the row goes held with the words it has, and the seats
      // that cannot reach it answer with theirs
      let unreachable = null;
      if (!inv.ok && donation && v40) {
        const mine = given.length >= f1 ? null : this.ownWord(roundIdBytes, entryId, address);
        unreachable = this.standingWords(roundIdBytes, entryId, address, [...given, ...(mine ? [mine] : [])]);
        if (unreachable.length < f1 && invoices.has(eh)) {
          const peer = own(this.peerInvoice(invoices.get(eh), invoiceMsat));
          if (peer.ok) inv = peer;
        }
      }
      // A DONATION RECIPIENT THAT DOES NOT ANSWER IS HELD, not refused: the walk-away's settlement goes ahead.
      if (!inv.ok && donation) {
        rows.push({ entryId, roundId: roundIdBytes, attempt: 0, address, invoice: '', paymentHash: '', invoiceMsat: 0n, payoutMsat: payout.msat,
          owedMsat: payout.owedMsat, gatewayUrl: '', gatewayPk: '', expiration: 0n, donation: true, heldWhy: inv.why, ...(unreachable ? { unreachable } : {}) });
        continue;
      }
      if (!inv.ok) return refuse(`the ${donation ? 'donation recipient' : 'winner'}'s invoice does not stand, so no payout is built on it: ${inv.why}`);
      rows.push({ entryId, roundId: roundIdBytes, attempt: 0, address, invoice: inv.invoice, paymentHash: inv.paymentHash, invoiceMsat,
        payoutMsat: payout.msat, owedMsat: payout.owedMsat, gatewayUrl: gw.url, gatewayPk: gw.modulePublicKey,
        expiration: proposedExpiration(g.height, gw), donation: !!donation, ...(inv.verify ? { verify: inv.verify } : {}) });
    }
    for (const r of rows) this.round.putSendPlan({ ...r, why: r.heldWhy ? `held: the recipient did not answer (${String(r.heldWhy).slice(0, 400)})` : 'proposed by this signer node' });
    for (const r of rows) this.keepHeldWords(roundIdBytes, r);   // kanban #4469
    // EVERY HELD SHARE'S REASON, SAID WHOLE (kanban #1044: the row's why is overwritten by HELD, and the sweep's line is cut at 200)
    for (const r of rows) if (r.heldWhy) console.log(`[winnings] ${toHex(roundIdBytes).slice(0, 16)} donation share ${toHex(r.entryId).slice(0, 8)} held, ${r.address.slice(0, 24)}: ${r.heldWhy}`);
    return { ok: true, rows: this.withWords(roundIdBytes, this.round.sendPlansOf(roundIdBytes)) };
  }

  /**
   * A PEER'S CHECK of the coordinator's plans, each against this signer node's own payout, gateways, height and LNURL - and its own invoice
   * from the address, for the same amount, whose node key the plan's invoice must be signed by (kanban #1154). `from`: the hex node key of
   * the seat of the round that signed this plan (server.js checked it), or null when no seat's signature came with it.
   */
  // `settledOk` (kanban #7012): a plan more seats keep than may be wrong may be paid already when a seat that was away takes it
  // `mayGo` (kanban #7533, settlement.js runOutPlanStays): asked before a kept plan whose invoice has run out gives way to one that does not sort lower;
  // answers why it stays, or null
  async check(roundIdBytes, base, proposed, { from = null, settledOk = false, mayGo = null } = {}) {
    // A PLAN IS A LIST OF ROWS (kanban #4243, audit #4138): one seat's [null] threw out of every asker's settle pass for good
    if (!Array.isArray(proposed) || !proposed.every((p) => p && typeof p === 'object' && !Array.isArray(p))) return refuse('a send plan is a list of rows');
    // A FIRST PLAN IS ATTEMPT 0 (kanban #4326, audit #4138 n90-parsing-settle-1): its rows were stored with the attempt the proposer wrote, so one seat
    // posted the honest plan with attempt 1 on every row - phantom re-sends past checkResend's expiry check, which also blocked dropPlannedSends
    // for good. A re-send comes only through the re-send door; a row here naming another attempt is refused before anything is checked or kept.
    if (!proposed.every((p) => p.attempt === undefined || p.attempt === null || Number(p.attempt) === 0)) return refuse('a first send plan names attempt 0 only: a re-send is asked at the re-send door');
    // A PLAN ALREADY KEPT IS NOT REPLACED - the same plan again is taken, another is refused by name - with one
    // exception that makes two askers converge: while nothing of the round is settled or sent, a plan whose payment
    // hashes sort LOWER replaces the kept one. Measured on a 5-of-7 under M3.3-19's takeover: two askers each fetched
    // their own invoice, the peers split 4 and 2, and neither plan ever reached the five a signature needs.
    this.dropIfStale(roundIdBytes, base);
    const kept = this.round.sendAttemptsOf(roundIdBytes).filter((x) => x.attempt === 0);
    let ranOut = false;
    if (kept.length) {
      const same = kept.length === proposed.length && kept.every((k) => proposed.some((p) => String(p.entry) === toHex(k.entryId)
        && String(p.paymentHash).toLowerCase() === k.paymentHash && Number(p.attempt || 0) === k.attempt));
      if (same) return { ok: true, rows: kept };
      // A LOWER PLAN REPLACES THE KEPT ONE ONLY FROM A SEAT OF THE ROUND (kanban #1154): a planKey anyone can grind is no reason
      // to drop what this seat checked and kept
      // OR A PLAN WHOSE INVOICE HAS RUN OUT (kanban #7533): no other seat takes it any more, so where the seats that keep it are few and one more seat is
      // silent, the new plan stayed one signature short for as long as that seat was silent. It gives way to a plan of a seat of the round whose every row
      // stands here, once `mayGo` has read that the old one cannot have been signed (below, right before it is dropped)
      const lower = planKey(proposed) < planKey(kept);
      ranOut = !lower && !!mayGo && planRanOut(kept);
      if (!(from && (lower || ranOut) && this.replaceable(roundIdBytes)))
        return refuse(`this signer node keeps another send plan for that round, and does not replace it${from ? '' : ' with a plan no seat of the round signed'}`);
    }
    const wanting = new Map(this.wanting(base).map((w) => [toHex(w.entryId), w]));
    if (proposed.length !== wanting.size)
      return refuse(`the plan names ${proposed.length} winning(s) and this signer node's settlement owes ${wanting.size} to a named address`);
    const g = await (await this.portFor(roundIdBytes)).gateways();
    const rows = [];
    for (const p of proposed) {
      const w = wanting.get(String(p.entry));
      if (!w) return refuse(`the plan names entry ${String(p.entry).slice(0, 16)}, which this signer node does not owe to an address`);
      if (w.address !== p.address) return refuse('the plan names another address than the one this signer node holds for that entry');
      // A HELD DONATION SHARE: no invoice to check - only that it is this signer node's own share of that recipient.
      if (w.donation && !p.invoice) {
        if (String(p.payoutMsat) !== String(w.payout.msat)) return refuse(`a held donation share of ${p.payoutMsat} msat, and this signer node's is ${w.payout.msat}`);
        // VERSION 40: A HELD ROW STANDS ON f + 1 SEATS' UNREACHABLE WORDS, NOT ON THIS SEAT'S OWN VIEW (kanban #4311, ruling #4448 (b)) - taken then
        // even if this seat reaches the recipient; without them it is refused like a changed amount, and the refusal carries this seat's own
        // word, or the invoice the recipient gave it, so the asker can plan either. Below 40 as before (release notes, ruling #4448 (c)).
        let unreachable = null;
        if (this.heldNeedsWords(roundIdBytes)) {
          const f1 = this.committeeOf(roundIdBytes).fPlusOne;
          unreachable = this.standingWords(roundIdBytes, w.entryId, w.address, p.unreachable);
          if (unreachable.length < f1) return refuse(`a held donation share for ${w.address} carries UNREACHABLE words of ${unreachable.length} seat(s) of the round, and ${f1} are needed (kanban #4311)${await this.reachTail(roundIdBytes, w, g)}`);
        }
        rows.push({ entryId: w.entryId, roundId: roundIdBytes, attempt: 0, address: w.address, invoice: '', paymentHash: '', invoiceMsat: 0n,
          payoutMsat: w.payout.msat, owedMsat: w.payout.owedMsat, gatewayUrl: '', gatewayPk: '', expiration: 0n, donation: true, ...(unreachable ? { unreachable } : {}) });
        continue;
      }
      const { seated, failed } = this.payoutSeating(roundIdBytes, toHex(w.entryId), g.gateways, -1);   // kanban #4459: the proposer's seating
      const gw = seated === undefined ? lowestLiveGateway(g.gateways) : payoutGateway({ payoutId: w.entryId, seated, listed: g.gateways, failed, feeMax: this.feeMaxFor(roundIdBytes) });
      if (!gw) return refuse(seated === undefined ? 'this signer node sees no live gateway on the round\'s federation'
        : 'HELD: no gateway seated for the round\'s federation and epoch carries that payout here');
      // THIS SEAT'S OWN INVOICE FROM THE ADDRESS, FOR THE SAME AMOUNT (kanban #1154): its node key is who the address pays, and the
      // plan's invoice must be signed by that key - the description hash and the amount are public, and anyone can mint those
      const pr = await this.invoiceFor(w.address, sendableInvoiceMsat(w.payout.msat, gw.sendFeeDefault));
      // A DONATION RECIPIENT THIS SEAT CANNOT REACH is named, so the proposer can plan it HELD (hole 1 (a)): an invoice this
      // seat cannot check is not taken, and the walk-away's settlement is not left to stall into a refund.
      if (!pr.ok && w.donation) return refuse(`the donation recipient does not answer here: ${w.address} (${pr.why})${this.wordTail(roundIdBytes, w.entryId, w.address)}`);
      if (!pr.ok) return refuse(`this signer node could not read the address's own invoice: ${pr.why}`);
      const stands = sendPlanStands({ plan: p, payoutMsat: w.payout.msat, gateways: g.gateways, height: g.height, metadata: pr.metadata, network: this.network,
        payee: pr.payee, payeeOf, seated, payoutId: w.entryId, feeMax: this.feeMaxFor(roundIdBytes) });
      // A DONATION INVOICE THIS SEAT CANNOT CHECK IS NAMED THE SAME WAY (kanban #4118, audit #1489 r70-settle-1): an LNURL that answers each
      // seat with an invoice of another node key (a multi-node provider, or an operator on purpose) failed the payee check here, and only an
      // address that did not answer at all was named - the proposer never planned it HELD, and the walk-away's settlement never formed. Any
      // reason a donation row's invoice does not stand here now names the recipient, so it is planned HELD (hole 1 (a)); winners' rows as before.
      if (!stands.ok && w.donation) return refuse(`the donation recipient does not answer here: ${w.address} (its invoice does not stand here: ${stands.why})${await this.answeredTail(roundIdBytes, w, p, { gw, g, seated, pr })}`);
      if (!stands.ok) return refuse(`the send plan does not stand here: ${stands.why}`);
      // AN INVOICE OF ITS OWN (kanban #7012), not another payout's and not one long expired; a donation row named as above
      const taken = settledOk ? this.invoiceTaken(w.entryId, p.paymentHash, rows) : this.invoiceUnfit(w.entryId, p, rows);
      if (taken && w.donation) return refuse(`the donation recipient does not answer here: ${w.address} (${taken})${await this.answeredTail(roundIdBytes, w, p, { gw, g, seated, pr })}`);
      if (taken) return refuse(`the send plan does not stand here: ${taken}`);
      // AND THE ADDRESS'S OWN PROOF OF THE PLAN'S INVOICE (kanban #3828, from DONATION_PROOF_VERSION): fetched here, before this seat keeps or signs it - a
      // plan that fails it is never kept, so it replaces nothing; named as a recipient this seat cannot use, so the proposer plans the share HELD
      const proven = w.donation && this.provesDonations(roundIdBytes);
      if (proven) {
        const held = await this.proofHolds({ endpoint: pr.endpoint, verify: p.verify, invoice: p.invoice, paymentHash: p.paymentHash, settledOk });
        if (!held.ok) return refuse(`the donation recipient does not answer here: ${w.address} (no LUD-21 proof that it issued the plan's invoice: ${held.why})${await this.answeredTail(roundIdBytes, w, p, { gw, g, seated, pr })}`);
      }
      rows.push({ entryId: w.entryId, roundId: roundIdBytes, attempt: 0, address: w.address, invoice: p.invoice,
        paymentHash: p.paymentHash, invoiceMsat: stands.invoiceMsat, payoutMsat: w.payout.msat, owedMsat: w.payout.owedMsat,
        gatewayUrl: p.gatewayUrl, gatewayPk: p.gatewayPk, expiration: BigInt(p.expiration), donation: !!w.donation, ...(proven ? { verify: String(p.verify) } : {}) });
    }
    if (ranOut) {
      const stays = await mayGo(kept);
      if (stays) return refuse(`this signer node keeps another send plan for that round, its invoice run out, and does not replace it: ${stays}`);
      if (planKey(this.round.sendAttemptsOf(roundIdBytes).filter((x) => x.attempt === 0)) !== planKey(kept)) return refuse('this signer node\'s kept send plan moved on while that one was checked, and it is not replaced');
    }
    // and not taken for another payout while this plan's rows were read
    for (const r of rows) { const t = this.invoiceTaken(r.entryId, r.paymentHash); if (t) return refuse(`the send plan does not stand here: ${t}`); }
    // THE KEPT PLAN GIVES WAY ONLY ONCE EVERY ROW OF THE NEW ONE STOOD HERE - never dropped for a plan that is then refused
    // (and while it was checked - the LNURL asks wait - the settlement may have been signed: replaceable is asked again)
    if (kept.length && !(this.replaceable(roundIdBytes) && this.round.dropPlannedSends(roundIdBytes) > 0))
      return refuse('this signer node\'s kept send plan moved on while that one was checked, and it is not replaced');
    for (const r of rows) this.round.putSendPlan({ ...r, why: from ? `checked by this signer node, signed by seat ${String(from).slice(0, 16)}` : 'checked by this signer node' });
    for (const r of rows) this.keepHeldWords(roundIdBytes, r);   // kanban #4469
    // THE ROWS THAT STAND ARE THE ANSWER (a compare-and-set): another plan kept here while this one was checked is not this one, and
    // this seat signs no acceptance of a plan it does not keep
    const now = this.round.sendAttemptsOf(roundIdBytes).filter((x) => x.attempt === 0);
    if (planKey(now) !== planKey(rows)) return refuse('this signer node keeps another send plan for that round, kept while that one was checked');
    return { ok: true, rows: this.withWords(roundIdBytes, this.round.sendPlansOf(roundIdBytes)) };
  }

  /**
   * What a version-40 seat says to a held row short of words (kanban #4311): the recipient's invoice it got, for the asker to plan (ruling #4448 4),
   * or its own UNREACHABLE word.
   */
  async reachTail(roundIdBytes, w, g) {
    const { seated, failed } = this.payoutSeating(roundIdBytes, toHex(w.entryId), g.gateways, -1);   // kanban #4459
    const gw = seated === undefined ? lowestLiveGateway(g.gateways) : payoutGateway({ payoutId: w.entryId, seated, listed: g.gateways, failed, feeMax: this.feeMaxFor(roundIdBytes) });
    const pr = gw ? await this.invoiceFor(w.address, sendableInvoiceMsat(w.payout.msat, gw.sendFeeDefault), { proof: this.provesDonations(roundIdBytes) }) : refuse('no gateway');
    if (pr.ok && !this.invoiceUnfit(w.entryId, pr)) return ` [${ANSWERS_TAG} ${JSON.stringify({ entry: toHex(w.entryId).toLowerCase(), invoice: pr.invoice, ...(pr.verify ? { verify: pr.verify } : {}) })}]`;
    return this.wordTail(roundIdBytes, w.entryId, w.address);
  }

  /**
   * What a version-40 seat says when the recipient ANSWERED it and only the proposer's row failed here (kanban #4807, way around #4311): an
   * UNREACHABLE word was signed for every such refusal, so one seat sent a broken row (the recipient's real invoice with a wrong expiration or a
   * bad verify URL, or a garbage invoice), harvested the honest seats' words from their refusals and held a reachable recipient's share on them.
   * The word is signed only when the recipient is of no use here: this seat's own proven invoice, planned with its own gateway and expiration,
   * does not stand either - or the plan's invoice is proven the recipient's and stands in all but its payee (an LNURL that answers each seat
   * with another node key, kanban #4118). Else the refusal carries this seat's own invoice for the asker to plan, as reachTail does.
   */
  async answeredTail(roundIdBytes, w, p, { gw, g, seated, pr }) {
    if (!this.heldNeedsWords(roundIdBytes)) return '';
    const word = () => this.wordTail(roundIdBytes, w.entryId, w.address);
    const proof = this.provesDonations(roundIdBytes);
    const feeMax = this.feeMaxFor(roundIdBytes);
    const own = await this.invoiceFor(w.address, sendableInvoiceMsat(w.payout.msat, gw.sendFeeDefault), { proof });
    if (!own.ok || this.invoiceUnfit(w.entryId, own)) return word();   // kanban #7012: one it cannot be paid on is no answer
    const at = { gatewayUrl: gw.url, gatewayPk: gw.modulePublicKey, expiration: String(proposedExpiration(g.height, gw)) };
    const standsWith = (plan, payee) => sendPlanStands({ plan, payoutMsat: w.payout.msat, gateways: g.gateways, height: g.height, metadata: own.metadata,
      network: this.network, payee, payeeOf, seated, payoutId: w.entryId, feeMax });
    if (!standsWith({ invoice: own.invoice, paymentHash: own.paymentHash, ...at }, own.payee).ok) return word();
    let theirs = null;
    try { theirs = String(payeeOf(String(p.invoice))).toLowerCase(); } catch { theirs = null; }
    if (theirs && theirs !== String(own.payee).toLowerCase() && standsWith({ ...p, ...at }, theirs).ok
      && (!proof || (await this.proofHolds({ endpoint: pr.endpoint, verify: p.verify, invoice: p.invoice, paymentHash: p.paymentHash })).ok)) return word();
    return ` [${ANSWERS_TAG} ${JSON.stringify({ entry: toHex(w.entryId).toLowerCase(), invoice: own.invoice, ...(own.verify ? { verify: own.verify } : {}) })}]`;
  }

  /**
   * A KEPT PLAN THE PAYOUT NO LONGER MATCHES IS DROPPED - while nothing of the round was settled or sent. Its invoices
   * were sized for payouts this signer node no longer rebuilds (measured: the federation's fee rule changed between
   * the plan and the submit, and every rebuild was refused against the old amount, the round held SUBMITTING). Once
   * the settlement is ACCEPTED or a send went out, the kept plan is what the federation holds, and it stands.
   */
  dropIfStale(roundIdBytes, base) {
    const kept = this.round.sendAttemptsOf(roundIdBytes).filter((x) => x.attempt === 0);
    if (!kept.length) return false;
    // SIGNED IS SETTLED HERE TOO (kanban #1368, audit 2 #1204 SETTLEMENT-4): a SUBMITTING row's transaction may still land and pay this plan's
    // send contracts, so the plan stands as `replaceable` says. A round whose fee rule changed is no longer stuck by it: once every signed
    // txid was refused the row goes REFUSED, and there the plan drops as before.
    const state = stateOf(this.round, roundIdBytes);
    if (state === 'ACCEPTED' || state === 'SUBMITTING') return false;
    const wanting = new Map(this.wanting(base).map((w) => [toHex(w.entryId), w.payout.msat]));
    const same = kept.length === wanting.size && kept.every((k) => wanting.get(toHex(k.entryId)) === k.payoutMsat)
      && !kept.some((k) => this.invoiceTaken(k.entryId, k.paymentHash, kept));   // kanban #7012: nor one from before the record, on another payout's invoice
    if (same) return false;
    return this.round.dropPlannedSends(roundIdBytes) > 0;
  }

  /** Whether a kept first plan may still give way: nothing settled, nothing sent, no re-send made. */
  replaceable(roundIdBytes) {
    const settled = { state: stateOf(this.round, roundIdBytes) };
    // SIGNED IS SETTLED: a node that holds the combined settlement (SUBMITTING - it signed or was handed the signature -
    // or ACCEPTED) keeps the plan that settlement pays. Measured on 5 of 7: a later asker's lower plan replaced it at
    // three signer nodes after the combine, and the auth never reached its five ("3 of 5 signer nodes committed").
    if (settled && (settled.state === 'SUBMITTING' || settled.state === 'ACCEPTED')) return false;
    return this.round.sendAttemptsOf(roundIdBytes).every((r) => r.attempt === 0 && r.state === 'PLANNED');
  }

  /** The first plan this signer node keeps, as the peers' door hands it out (GET /settle-sends). */
  keptPlan(roundIdBytes) {
    return this.withWords(roundIdBytes, this.round.sendAttemptsOf(roundIdBytes).filter((x) => x.attempt === 0)).map(plain);
  }

  /** Every send the base plan wants: its qualifiers' to their named addresses, and its donation shares. */
  wanting(base) {
    return [...this.qualifiersWithAddress(base), ...this.donationsOf(base)].sort((a, b) => (toHex(a.entryId) < toHex(b.entryId) ? -1 : 1));
  }

  /** The donation shares of the base plan (a walk-away's 25%), each under its send id, with the recipient's LNURL. */
  donationsOf(base) {
    return base.plan.payouts.filter((p) => p.kind === 'donation' && p.donation)
      .map((p) => ({ entryId: p.donation.id, payout: p, address: p.donation.lnurl, donation: true }));
  }

  /**
   * Qualifier payouts of the base plan whose entry named an address, with that address - NONE since WINNINGS-AUTO (RULED
   * 2026-10-01): a qualifier is paid by its payout contract into its federation wallet, never by a Lightning send,
   * so no winner is planned a send (and none could be paid twice). Donation shares still are.
   */
  qualifiersWithAddress(base) {
    void base;
    return [];
  }

  // the former address path, kept for reading old plans
  qualifiersWithAddressBefore(base) {
    const out = [];
    for (const p of base.plan.payouts) {
      if (p.kind !== 'qualifier') continue;
      const entryId = base.entryOf.get(toHex(p.pubkey));
      const named = entryId && this.round.payoutAddress(entryId);
      if (named) out.push({ entryId, payout: p, address: named.address });
    }
    return out.sort((a, b) => (toHex(a.entryId) < toHex(b.entryId) ? -1 : 1));
  }

  /** The kept plans as `lockSettlement`'s `sends`, keyed by player key. */
  sendsFor(roundIdBytes, base, claimPk) {
    const byEntry = new Map([...base.entryOf.entries()].map(([pk, eid]) => [toHex(eid), pk]));
    const sends = new Map();
    // THE FIRST ATTEMPT ONLY: the settlement is what it was when it was signed; a re-send is its own transaction.
    for (const d of this.donationsOf(base)) byEntry.set(toHex(d.entryId), toHex(d.entryId));
    for (const r of this.round.sendAttemptsOf(roundIdBytes).filter((x) => x.attempt === 0)) {
      const pk = byEntry.get(toHex(r.entryId));
      if (pk) sends.set(pk, { paymentHash: r.paymentHash, gatewayPk: r.gatewayPk, refundPk: claimPk, expiration: r.expiration, payoutMsat: r.payoutMsat,
        held: r.donation && !r.invoice });
    }
    return sends;
  }

  /** What the committee signs for one send: the invoice's consensus hash, rebuilt by this signer node's own tool. */
  async authMessage(row, claimPk, roundIdBytes) {
    const said = await (await this.portFor(roundIdBytes)).send({ paymentHash: row.paymentHash, amountMsat: row.payoutMsat, expiration: row.expiration,
      claimPk: row.gatewayPk, refundPk: claimPk, invoice: row.invoice });
    return said.message;
  }

  rowOf(roundIdBytes, entryHex, attempt = null) {
    const rows = this.round.sendAttemptsOf(roundIdBytes).filter((r) => toHex(r.entryId) === entryHex);
    if (attempt === null) return rows.at(-1) || null;
    return rows.find((r) => r.attempt === Number(attempt)) || null;
  }

  /**
   * WHERE A SEND'S CONTRACT IS: the first attempt's in the settlement (its output, found by payment hash), a re-send's
   * in its own transaction (output 0), each rebuilt by this signer node - never taken from a peer.
   */
  async contractOf(roundIdBytes, row, built) {
    if (row.attempt === 0) {
      // A HELD DONATION SHARE's contract is the settlement's held output for that recipient's send id.
      const outIdx = !row.invoice
        ? built.plan.payouts.findIndex((p) => p.kind === 'held' && p.donation && toHex(p.donation.id) === toHex(row.entryId))
        : built.plan.payouts.findIndex((p) => p.sent && p.sent.paymentHash === row.paymentHash);
      return outIdx < 0 ? null : { txid: fromHex(built.txid), outIdx: BigInt(outIdx) };
    }
    const tx = await this.resendTx(roundIdBytes, row, built);
    return tx ? { txid: fromHex(tx.txid), outIdx: 0n } : null;
  }

  /**
   * THE RE-SEND OF AN EXPIRED WINNING (RULED 2026-09-23: "If the chosen gateway does not pay before expiry, the contract
   * returns to the signer nodes and they re-send through the other live gateway"): the previous attempt's contract,
   * spent by the committee's refund key, into one outgoing contract to the new attempt's invoice. The nonce is the
   * round's, the entry's and the attempt's, so every signer node rebuilds the same txid.
   */
  async resendTx(roundIdBytes, row, built, signature = null) {
    const prev = this.rowOf(roundIdBytes, toHex(row.entryId), row.attempt - 1);
    if (!prev) return null;
    const from = await this.contractOf(roundIdBytes, prev, built);
    if (!from) return null;
    const nonce = resendNonce({ roundId: roundIdBytes, lateEntryId: this.round.lateEntryId || null, entryId: row.entryId, attempt: row.attempt });
    // AN UNSIGNED REBUILD IS KEPT (NODE-OPT-1648): it is the same transaction every time - the nonce is the round's, the
    // entry's and the attempt's - yet every winnings sweep (once a minute, every seat) rebuilt it with a stock-client run
    // on the shared client directory for every held send: 48 `settle` runs a minute across seven idle testnet4 seats. A
    // signed one is a submission and always goes to the federation.
    const key = signature ? null : [toHex(roundIdBytes), toHex(row.entryId), row.attempt, built.txid, String(prev.payoutMsat),
      String(row.payoutMsat), row.paymentHash, row.gatewayPk, row.expiration, toHex(from.txid), String(from.outIdx)].join(':');
    if (key && this.rebuilt.has(key)) return this.rebuilt.get(key);
    const tx = await (await this.portFor(roundIdBytes)).settle({ claimPk: built.claimPk, claims: [], refunds: [{ outpoint: from, amountMsat: prev.payoutMsat }],
      payouts: [{ payoutPk: built.claimPk, msat: row.payoutMsat,
        sent: { paymentHash: row.paymentHash, gatewayPk: row.gatewayPk, expiration: row.expiration } }], nonce, signature });
    if (key && tx) {
      this.rebuilt.set(key, tx);
      if (this.rebuilt.size > 4096) this.rebuilt.delete(this.rebuilt.keys().next().value);
    }
    return tx;
  }

  /**
   * WHERE AN ATTEMPT'S CONTRACT STANDS AT THE FEDERATION (kanban #1186): one of CONTRACT_FATE. "Not stored" was read as "spent", so a contract no landed
   * transaction ever made (a re-send that never went in, a first send of a settlement that never landed) read as claimed and never expired. Now a
   * contract not stored is GONE (claimed by the gateway, or refunded) only when it is known to have been made - attempt 0 by its settlement's row
   * ACCEPTED on that txid here (#1171: only on what the guardians hold), attempt N by its re-send's input, attempt N-1's contract, no longer held -
   * and NEVER otherwise.
   */
  async contractFate(roundIdBytes, row, built) {
    const at = await this.contractOf(roundIdBytes, row, built);
    if (!at) return { fate: CONTRACT_FATE.NEVER, why: 'no contract for that attempt' };
    const port = await this.portFor(roundIdBytes);
    const st = await port.status(at);
    if (st.stored) return { fate: st.stored.blocksLeft <= 0 ? CONTRACT_FATE.EXPIRED : CONTRACT_FATE.LIVE, at, blocksLeft: st.stored.blocksLeft, height: st.blockCount };
    if (row.attempt === 0) {
      const s = typeof this.round.lockSettlement === 'function' ? this.round.lockSettlement(roundIdBytes) : null;
      // (a round that takes any federation: the federation's row whose transaction made it)
      const rows = s ? [s] : (typeof this.round.fedLockSettlementsOf === 'function' ? this.round.fedLockSettlementsOf(roundIdBytes) : []);
      return rows.some((x) => x.state === 'ACCEPTED' && String(x.txid) === toHex(at.txid))
        ? { fate: CONTRACT_FATE.GONE, at, why: 'the contract is no longer held: the gateway claimed it, or it was refunded' }
        : { fate: CONTRACT_FATE.NEVER, at, why: `the contract is not held, and its settlement ${toHex(at.txid).slice(0, 12)} is not ACCEPTED here: no landed transaction made it` };
    }
    const prev = this.rowOf(roundIdBytes, toHex(row.entryId), row.attempt - 1);
    const from = prev ? await this.contractOf(roundIdBytes, prev, built) : null;
    const input = from ? await port.status(from) : null;
    if (input && input.stored) return { fate: CONTRACT_FATE.NEVER, at, why: `the re-send's input, attempt ${row.attempt - 1}'s contract, is still held: the re-send never went in` };
    return { fate: CONTRACT_FATE.GONE, at, why: 'the contract is no longer held and its input is spent: the gateway claimed it, or it was refunded' };
  }

  /**
   * THE GATEWAY'S CLAIM OF AN ATTEMPT'S CONTRACT, READ FROM THE FEDERATION (kanban #4104, wf1489 sm1-settle-1): the preimage the guardians stored
   * when the gateway claimed `row`'s contract (port.sendClaimed, #1185), only when it opens `row`'s own invoice (sha256 of it is the payment hash);
   * null otherwise - a contract still held, refunded, never made, or a port that cannot read it. LNv2 lets a gateway claim until the refund is
   * taken, expiration or not, so a contract that is GONE may be a payment this seat never heard of: that is no expired contract.
   */
  async gatewayClaimed(roundIdBytes, row, built) {
    if (!row || !row.paymentHash) return null;
    const port = await this.portFor(roundIdBytes);
    if (!port || typeof port.sendClaimed !== 'function') return null;
    const at = await this.contractOf(roundIdBytes, row, built);
    if (!at) return null;
    const c = await port.sendClaimed(at).catch(() => null);
    if (!c || !c.claimed || !c.preimage) return null;
    const preimage = c.preimage instanceof Uint8Array ? c.preimage : fromHex(String(c.preimage));
    return toHex(sha256(preimage)) === String(row.paymentHash).toLowerCase() ? preimage : null;
  }

  /** Has this attempt's contract expired unpaid, as this signer node reads the federation? `spent` only for a contract that was made (contractFate). */
  async expired(roundIdBytes, row, built) {
    const f = await this.contractFate(roundIdBytes, row, built);
    if (f.fate === CONTRACT_FATE.GONE) return { expired: false, spent: true, fate: f.fate, why: f.why };
    if (f.fate === CONTRACT_FATE.NEVER) return { expired: false, never: true, fate: f.fate, why: f.why };
    return { expired: f.fate === CONTRACT_FATE.EXPIRED, fate: f.fate, blocksLeft: f.blocksLeft, height: f.height };
  }

  /**
   * The gateways the entry's attempts up to `upTo` used (every attempt when null). KANBAN #1629: a peer checking another seat's attempt N+1
   * counts only attempts <= N - its own kept attempt N+1 is the competitor, not an earlier attempt, and counting its gateway as used refused
   * every competing offer through the same next gateway, so the #1241 lower-hash replace below was never reached.
   */
  usedGateways(roundIdBytes, entryHex, upTo = null) {
    return new Set(this.round.sendAttemptsOf(roundIdBytes).filter((r) => toHex(r.entryId) === entryHex && (upTo === null || Number(r.attempt) <= upTo))
      .map((r) => r.gatewayUrl));
  }

  /** The next gateway: the lowest live key of the gateways the re-send may take (resendGateways). */
  // A round at or above the cut-over (kanban #4330, ruling #4359 4): the first seated gateway of the payout's order whose seat no attempt 0..upTo
  // went through - never back to a failed seat, by any URL; none left is HELD (null).
  nextGateway(roundIdBytes, entryHex, listed, upTo = Infinity, seated = this.seatedFor ? this.seatedFor(roundIdBytes) : undefined) {
    if (seated !== undefined) {
      const by = this.payoutSeating(roundIdBytes, entryHex, listed, upTo);   // kanban #4459
      return payoutGateway({ payoutId: fromHex(entryHex), seated: by.seated, listed, failed: by.failed, feeMax: this.feeMaxFor(roundIdBytes) });
    }
    return lowestLiveGateway(this.resendGateways(roundIdBytes, entryHex, listed, upTo));
  }

  /**
   * THE GATEWAYS A RE-SEND AFTER ATTEMPT `upTo` MAY TAKE: the live ones the entry's attempts 0..upTo did not use; once every live one
   * was used, the live ones whose last attempt for the entry is the oldest (kanban #2094: with a paying round's two gateways each letting
   * one attempt expire unpaid, "not used before" left none, and the share sat in an expired contract under the committee key for good,
   * though both gateways paid again). Each seat reads it from the same attempt rows, so the proposer (proposeResend) and the peers
   * (checkResend's sendPlanStands) meet on the same attempt N+1; attempt N+1 rows another seat offered are not counted.
   */
  resendGateways(roundIdBytes, entryHex, listed, upTo = Infinity) {
    const last = new Map();
    for (const r of this.round.sendAttemptsOf(roundIdBytes))
      if (toHex(r.entryId) === entryHex && r.attempt <= upTo && r.gatewayUrl) last.set(r.gatewayUrl, Math.max(last.get(r.gatewayUrl) ?? -1, r.attempt));
    const live = listed.filter((g) => g && g.live === true);
    const fresh = live.filter((g) => !last.has(g.url));
    if (fresh.length || !live.length) return fresh;
    const oldest = Math.min(...live.map((g) => last.get(g.url)));
    return live.filter((g) => last.get(g.url) === oldest);
  }

  /**
   * A HELD PAYOUT, NAMED (kanban #4471, ruling #4471 5): a re-send this seat could not propose - no seated gateway left that has not failed it in
   * the epoch read, or a remaining amount below one more attempt's fees - is kept by round and entry for the owner page (GET /owner/held-payouts)
   * until a re-send of it is proposed. Answers the refusal.
   */
  heldNamed(roundIdBytes, prev, why) {
    if (!this.heldPayouts) this.heldPayouts = new Map();
    const k = `${toHex(roundIdBytes)}:${toHex(prev.entryId)}`;
    if (!this.heldPayouts.has(k) && this.heldPayouts.size >= HELD_NAMED_MOST) this.heldPayouts.delete(this.heldPayouts.keys().next().value);
    this.heldPayouts.set(k, { round: toHex(roundIdBytes), entry: toHex(prev.entryId), donation: !!prev.donation, attempts: Number(prev.attempt) + 1,
      lastGateway: prev.gatewayUrl || null, payoutMsat: String(prev.payoutMsat), why, sinceMs: (this.heldPayouts.get(k) || {}).sinceMs || Date.now() });
    return refuse(why);
  }

  /** The held payouts this seat names (kanban #4471), oldest first. */
  heldList() { return [...(this.heldPayouts || new Map()).values()]; }

  /** The proposer's re-send plan for an expired attempt. */
  async proposeResend(roundIdBytes, prev, built) {
    const entryHex = toHex(prev.entryId);
    const g = await (await this.portFor(roundIdBytes)).gateways();
    const gw = this.nextGateway(roundIdBytes, entryHex, g.gateways, prev.attempt);
    if (!gw) return this.heldNamed(roundIdBytes, prev, this.seatedFor(roundIdBytes) !== undefined ? 'HELD: no seated gateway that has not failed this payout is left; it waits'
      : 'no other live gateway to re-send through; the winning waits for one');
    const fees = await (await this.portFor(roundIdBytes)).fees();
    const out = largestPayoutMsat(fees, prev.payoutMsat - lnv2FeeMsat(fees, prev.payoutMsat));
    const invoiceMsat = sendableInvoiceMsat(out, gw.sendFeeDefault);
    if (invoiceMsat <= 0n) return this.heldNamed(roundIdBytes, prev, 'HELD: the refunded winning does not cover the next gateway\'s fee (ruling #4471 5)');
    let inv = await this.invoiceFor(prev.address, invoiceMsat, { proof: !!prev.donation && this.provesDonations(roundIdBytes) });   // kanban #3828
    { const t = inv.ok ? this.invoiceUnfit(prev.entryId, inv) : null; if (t) inv = refuse(t); }   // kanban #7012
    if (!inv.ok) {
      // SAID WHOLE, ONCE PER CHANGE (kanban #1044): the proposer's sweep asks every pass
      const k = `${toHex(roundIdBytes)}:${entryHex}`;
      if (this.resendSaid.get(k) !== inv.why) { this.resendSaid.set(k, inv.why); console.log(`[winnings] ${toHex(roundIdBytes).slice(0, 16)} re-send of ${entryHex.slice(0, 8)} not proposed: ${inv.why}`); }
      return refuse(`the winner's invoice does not stand, so nothing is re-sent on it: ${inv.why}`);
    }
    const row = { entryId: prev.entryId, roundId: roundIdBytes, attempt: prev.attempt + 1, address: prev.address, invoice: inv.invoice,
      paymentHash: inv.paymentHash, invoiceMsat, payoutMsat: out, owedMsat: prev.owedMsat, gatewayUrl: gw.url, gatewayPk: gw.modulePublicKey,
      expiration: proposedExpiration(g.height, gw), donation: !!prev.donation, ...(inv.verify ? { verify: inv.verify } : {}) };
    if (this.heldPayouts) this.heldPayouts.delete(`${toHex(roundIdBytes)}:${entryHex}`);   // kanban #4471: no longer held
    this.round.putSendPlan({ ...row, why: prev.invoice ? `re-send proposed: attempt ${prev.attempt} expired unpaid through ${prev.gatewayUrl}`
      : 'a held donation share re-sent: the recipient answers' });
    // THE ROW THIS SEAT KEEPS IS THE ONE OFFERED (kanban #1241): another seat's attempt kept here first stands (or a lower one replaced it), and
    // offering this seat's fresh invoice beside it split the peers for good
    const kept = this.rowOf(roundIdBytes, entryHex, row.attempt);
    const offer = kept && kept.paymentHash !== String(row.paymentHash).toLowerCase() ? { ...kept, roundId: roundIdBytes, donation: !!prev.donation } : row;
    const refused = await this.offerResend(roundIdBytes, offer);
    return refused.length ? refuse(`a signer node did not take the re-send: ${refused.join('; ')}`) : { ok: true, row: this.rowOf(roundIdBytes, entryHex) };
  }

  /**
   * A RE-SEND HANDED TO THE PEERS, each checking it itself (`checkResend`); a peer that holds it already takes it again.
   * Offered again before an unfunded re-send is signed: a peer that refused it once - a held donation recipient it could
   * not yet reach - takes the same attempt once it can, instead of the re-send waiting on a row it never kept.
   */
  async offerResend(roundIdBytes, row) {
    // EVERY PEER AT ONCE, WITHIN THE BOUND (kanban #1074): each must take it, so there is no threshold; a hung one is named as one that refused
    const body = JSON.stringify(plain(row));
    // SIGNED BY THIS SEAT'S NODE KEY (kanban #1154): a peer takes a re-send only from a seat of the round
    const headers = sendPlanAskHeaders(this.round, { kind: PLAN_ASK.RESEND, roundId: roundIdBytes, lateEntryId: this.round.lateEntryId || null, body });
    const asked = await askPeers(this.peersFor(roundIdBytes), async (base, signal) => {
      const r = await this.fetcher(`${base}/resend-sends?round=${toHex(roundIdBytes)}${this.scopeParam}`, { method: 'POST', body, headers, signal });
      return r.ok ? null : String(await whyUpTo(r)).trim();
    }, { boundMs: this.peerAskMs });
    return asked.filter((x) => !('value' in x) || x.value !== null).map((x) => `${x.peer}: ${'value' in x ? x.value : x.error.message}`);
  }

  /**
   * A PEER'S CHECK of a re-send: the previous attempt expired here, the gateway is the next live key here, the invoice stands and pays
   * the node the address's own callback answers this seat with. `from`: the hex node key of the seat of the round that signed it
   * (server.js checked it) - a re-send from no seat is not taken (kanban #1154: attempt N+1 went to whoever posted first).
   */
  async checkResend(roundIdBytes, built, p, { from = null } = {}) {
    if (!from) return refuse('a re-send is taken only from a seat of the round, signed by its node key', 403);
    if (!p || typeof p !== 'object') return refuse('a re-send is a send plan', 400);
    let prev = this.rowOf(roundIdBytes, String(p.entry));
    if (!prev) return refuse('this signer node holds no send for that entry');
    // ANOTHER SEAT'S ATTEMPT N+1 KEPT HERE ALREADY, still PLANNED (kanban #1241): this one is checked against the attempt before it, and replaces
    // the kept one below when its hash is lower
    if (Number(p.attempt) === prev.attempt && prev.attempt > 0 && prev.state === 'PLANNED' && prev.paymentHash !== String(p.paymentHash).toLowerCase())
      prev = this.rowOf(roundIdBytes, String(p.entry), prev.attempt - 1) || prev;
    if (Number(p.attempt) !== prev.attempt + 1) {
      const same = this.rowOf(roundIdBytes, String(p.entry), Number(p.attempt));
      return same && same.paymentHash === String(p.paymentHash).toLowerCase() ? { ok: true } : refuse(`that is not the next attempt after ${prev.attempt}`);
    }
    const ex = await this.expired(roundIdBytes, prev, built);
    if (!ex.expired) return refuse(`attempt ${prev.attempt} has not expired here: ${ex.why || `${ex.blocksLeft} block(s) left`}`);
    const g = await (await this.portFor(roundIdBytes)).gateways();
    // ONLY ATTEMPTS UP TO prev COUNT (kanban #1629): a kept PLANNED attempt N+1 of another hash is what this offer competes with
    const gw = this.nextGateway(roundIdBytes, String(p.entry), g.gateways, prev.attempt);
    if (!gw) return refuse('this signer node sees no other live gateway');
    const fees = await (await this.portFor(roundIdBytes)).fees();
    const out = largestPayoutMsat(fees, prev.payoutMsat - lnv2FeeMsat(fees, prev.payoutMsat));
    const pr = await this.invoiceFor(prev.address, sendableInvoiceMsat(out, gw.sendFeeDefault));
    if (!pr.ok) return refuse(`this signer node could not read the address's own invoice: ${pr.why}`);
    // THE SAME GATEWAY RULE AS THE PROPOSER'S (kanban #2094): an unused live gateway, or once all were used the one used longest ago
    const { seated, failed } = this.payoutSeating(roundIdBytes, String(p.entry), g.gateways, prev.attempt);   // kanban #4459: the proposer's seating
    const stands = sendPlanStands({ plan: p, payoutMsat: out, height: g.height, metadata: pr.metadata, network: this.network, payee: pr.payee, payeeOf,
      ...(seated === undefined ? { gateways: this.resendGateways(roundIdBytes, String(p.entry), g.gateways, prev.attempt) }
        : { gateways: g.gateways, seated, payoutId: fromHex(String(p.entry)), failed, feeMax: this.feeMaxFor(roundIdBytes) }) });
    if (!stands.ok) return refuse(`the re-send does not stand here: ${stands.why}`);
    // kanban #3828: a donation re-send of a new-version round only on an invoice the address proves it issued, checked here
    const proven = !!prev.donation && this.provesDonations(roundIdBytes);
    if (proven) {
      const held = await this.proofHolds({ endpoint: pr.endpoint, verify: p.verify, invoice: p.invoice, paymentHash: p.paymentHash });
      if (!held.ok) return refuse(`no LUD-21 proof that the donation address issued the re-send's invoice: ${held.why}`);
    }
    { const t = this.invoiceUnfit(prev.entryId, p); if (t) return refuse(`the re-send does not stand here: ${t}`); }   // kanban #7012
    const verify = proven ? String(p.verify) : '';
    this.round.putSendPlan({ entryId: prev.entryId, roundId: roundIdBytes, attempt: prev.attempt + 1, address: prev.address, invoice: p.invoice,
      paymentHash: p.paymentHash, invoiceMsat: stands.invoiceMsat, payoutMsat: out, owedMsat: prev.owedMsat, gatewayUrl: p.gatewayUrl,
      gatewayPk: p.gatewayPk, expiration: BigInt(p.expiration), donation: !!prev.donation, verify, why: `re-send checked here: attempt ${prev.attempt} expired (signed by seat ${String(from).slice(0, 16)})` });
    // THE ROW THAT STANDS IS THE ANSWER: another seat's attempt N+1 kept a moment before is not this one, and this one is not taken
    let kept = this.rowOf(roundIdBytes, String(p.entry), prev.attempt + 1);
    // A LOWER RE-SEND REPLACES A KEPT ONE NOTHING WAS SIGNED ON YET (kanban #1241): the peers meet on the lowest hash any seat offered
    // ...and never one this seat already gave a share on (kanban #1629): a swap after signing could strand a funded attempt
    const signedOn = ['resend', 'auth'].some((k) => { const pk = `${k}:${toHex(roundIdBytes)}:${String(p.entry)}:${prev.attempt + 1}`; const x = this.pairs.get(pk); return !!(x && x.list) || this.signedKeys.has(pk); });
    if (kept && kept.paymentHash !== String(p.paymentHash).toLowerCase() && kept.state === 'PLANNED' && typeof this.round.replaceSendPlan === 'function'
      && String(p.paymentHash).toLowerCase() < kept.paymentHash && !signedOn) {
      this.pairs.delete(`resend:${toHex(roundIdBytes)}:${String(p.entry)}:${prev.attempt + 1}`);
      this.noncePool.drop(`resend:${toHex(roundIdBytes)}:${String(p.entry)}:${prev.attempt + 1}`);
      this.round.replaceSendPlan({ roundId: roundIdBytes, entryId: prev.entryId, attempt: prev.attempt + 1, invoice: p.invoice, paymentHash: p.paymentHash,
        invoiceMsat: stands.invoiceMsat, payoutMsat: out, gatewayUrl: p.gatewayUrl, gatewayPk: p.gatewayPk, expiration: BigInt(p.expiration), donation: !!prev.donation, verify,
        why: `re-send checked here: a lower attempt ${prev.attempt + 1} than the one kept (signed by seat ${String(from).slice(0, 16)})` });
      kept = this.rowOf(roundIdBytes, String(p.entry), prev.attempt + 1);
    }
    if (!kept || kept.paymentHash !== String(p.paymentHash).toLowerCase())
      return refuse(`this signer node keeps another attempt ${prev.attempt + 1} for that send, and does not replace it`);
    return { ok: true };
  }

  /** The message a kind of signature covers, rebuilt here: `auth` the invoice's hash, `resend` the re-send's txid. */
  async messageFor(kind, roundIdBytes, row, built) {
    if (kind === 'auth') return this.authMessage(row, built.claimPk, roundIdBytes);
    if (kind === 'resend') { const tx = await this.resendTx(roundIdBytes, row, built); return tx ? fromHex(tx.message) : null; }
    return null;
  }

  /** This seat's own node key, hex, or null when it holds none (a test's stub store). */
  ownKey() {
    const pk = this.round && this.round.pubkey;
    return this.round && this.round.identity && this.round.identity.secret && pk ? toHex(pk).toLowerCase() : null;
  }

  /**
   * A signed commit or share ask (kanban #2308, #2322): { ok, who } when a seat of the round signed these bytes - the round contract's nodes,
   * read from this seat's store as server.js reads them for every signed send ask (a stub store without one: the nodes `built` names).
   */
  askedBy(header, kind, roundIdBytes, built, body) {
    let seats = built && built.contract && Array.isArray(built.contract.nodes) ? built.contract.nodes : [];
    const row = this.round && typeof this.round.get === 'function' ? this.round.get(roundIdBytes) : null;
    if (row && row.contract) {
      try { seats = decodeRoundContract(new Uint8Array(row.contract)).nodes; } catch (e) { return { ok: false, why: `the round's contract does not decode: ${e.message}` }; }
    }
    return checkSendPlanAsk(header, { kind, roundId: roundIdBytes, lateEntryId: this.round.lateEntryId || null, body, seats });
  }

  /** ROUND ONE: this signer node's commitment for the message of `kind` it rebuilt. */
  async commit(roundIdBytes, entryHex, built, kind = 'auth', attempt = null, { hash = null, header = null, ask = null, at: askedAt = null, own = false } = {}) {
    const row = this.rowOf(roundIdBytes, entryHex, attempt);
    if (!row) return refuse('this signer node holds no send plan for that entry', 404);
    // A COMMITMENT ONLY TO THE PLAN THE ASKER SIGNS FOR - the settlement's own guard (settlement.js `commit`), here for a
    // send: a signer node keeping another plan would otherwise commit, and its share over its own invoice spoils the
    // combined auth for everyone (measured on 5 of 7: 5 nodes took one plan, 2 kept another, and 34 auths came back
    // "does not verify under the claim key"; the winner was never paid).
    if (hash && String(hash).toLowerCase() !== String(row.paymentHash).toLowerCase())
      return refuse('this signer node keeps another send plan for that winning: it commits to no other bytes', 409);
    // WHO ASKS (kanban #2308, #2322): this seat's own pass, a seat of the round signing the ask, or - an ask with no signature, as a seat on an
    // older build sends it - nobody named. Each asker draws from its own bucket below, and a pair is spent only on a list its own asker signs.
    const keptMs = 2 * this.peerAskMs + this.peerGraceMs;
    const now = Number(this.round.now());
    // A RE-SEND ATTEMPT IS SIGNED ONLY FOR A SEAT OF THE ROUND (kanban #2134, after #1629): a share given on a kept attempt N+1 bars the #1241
    // lower-hash replace, and an unsigned ask (anyone at the door) could set it - a stranger's commit and a share over a made-up list pinned
    // each seat's own attempt 1, so two seats that kept different ones never met on one hash and the re-send never reached the threshold.
    // Attempt N+1 exists only through /resend-sends, which takes it only from a seat of the round (#1154); attempt 0 keeps the unsigned bucket.
    // (a protocol-27 re-send is S's MuSig2 below, before this guard: its nonce is fresh per ask and spent only on exactly S's list, kanban #1806;
    // its own pass and its peers ask unsigned, so the guard here refused every S-only re-send, the seat's own commit included - kanban #3919)
    let asker = null;
    if (own) asker = this.ownKey();
    else if (header) {
      if (!/^[0-9a-f]{16,64}$/i.test(String(ask || '')) || !Number.isFinite(Number(askedAt)) || askedAt === null || askedAt === '')
        return refuse('a signed commit ask names its ask id and its time', 400);
      const by = this.askedBy(header, PLAN_ASK.COMMIT, roundIdBytes, built,
        sendCommitAskBody({ kind, entry: entryHex, attempt: row.attempt, hash: hash === null ? String(row.paymentHash) : String(hash), ask, at: askedAt }));
      if (!by.ok) return refuse(`this seat draws a nonce pair only for a seat of the round: ${by.why}`, 403);
      // A REPLAYED ASK IS ONLY ITS OWN PASS'S (the ask id below gives it the same pair); an old one is not taken at all
      if (Math.abs(now - Number(askedAt)) > keptMs) return refuse(`that commit ask is ${now - Number(askedAt)} ms from this seat's clock: ask again`, 409);
      asker = by.who;
    }
    const message = await this.messageFor(kind, roundIdBytes, row, built);
    if (!message) return refuse('this signer node cannot rebuild that message');
    const key = `${kind}:${toHex(roundIdBytes)}:${entryHex}:${row.attempt}`;
    if (built.named) return this.#commitNamed(built, key, message);   // protocol 27: S's MuSig2 nonces (2.0)
    if (row.attempt > 0 && !own && !header) return refuse('this signer node draws a nonce pair for a re-send only for a seat of the round: sign the ask', 403);
    // A FRESH PAIR FOR EVERY ASK (kanban #2011, the forfeit's #1521): a list from outside spends only the pair its own commit drew; a pair that signed a
    // list is spent (kanban #1074) and never signs another. A full pool refuses no commit (nonce-pool.js); `own` the pair of this seat's own signing.
    // ...AND THE CAP IS EACH ASKER'S OWN (kanban #2308, #2322): one shared cap let a stranger refill the door every keptMs (2 asks a second a
    // seat) and every commit - the asker's own one in sign() too - was refused for as long as it kept on. Now this seat's own pass, each seat
    // of the round that signs its ask (PLAN_ASK.COMMIT), and the unsigned asks together each have a bucket of PAIRS_PER_SEND: a stranger fills
    // only the unsigned one, a seat only its own. A signed pass's ask id gives a replay the same pair, so no one else can fill a seat's bucket.
    const askKey = asker !== null && !own && ask ? `${asker}:${String(ask).toLowerCase()}` : null;
    const again = this.noncePool.replayed(askKey);
    if (again && !again.list && toHex(again.message) === toHex(message)) return { ok: true, commitment: again.commitment, message };
    const hiding = nonceGenerate340(this.random(32), built.signerNode.share);
    const binding = nonceGenerate340(this.random(32), built.signerNode.share);
    const commitment = { id: built.signerNode.id, hiding: this.curve.pointFromScalar(hiding), binding: this.curve.pointFromScalar(binding) };
    // each asker's own pool (nonce-pool.js): this seat's own pass ('own'), a seat of the round by its signed ask, or every unsigned ask together ('')
    const kept = this.noncePool.add(key, { message, hiding, binding, commitment }, { own: !!own, asker: own ? 'own' : asker === null ? '' : asker, askKey });
    if (!kept.ok) return refuse(kept.why, kept.status);
    return { ok: true, commitment, message };
  }

  /** ROUND TWO: the share over the message this signer node rebuilt, for one commitment list, once. */
  async share(roundIdBytes, entryHex, built, commitments, kind = 'auth', attempt = null, { header = null, own: local = false } = {}) {
    const row = this.rowOf(roundIdBytes, entryHex, attempt);
    if (!row) return refuse('this signer node holds no send plan for that entry', 404);
    const message = await this.messageFor(kind, roundIdBytes, row, built);
    const pk = `${kind}:${toHex(roundIdBytes)}:${entryHex}:${row.attempt}`;
    if (built.named) {
      const pair = this.pairs.get(pk);
      if (!message || !pair || toHex(pair.message) !== toHex(message)) return refuse(`this signer node committed to no ${kind} of that send`);
      return this.#shareNamed(built, pair, commitments, kind);
    }
    if (!message || !this.noncePool.holds(pk)) return refuse(`this signer node committed to no ${kind} of that send`);
    // NO LIST LONGER THAN A COMMITTEE (kanban #1672, as at /settle-share): refused before any curve work
    { const why = commitmentListRefusal(commitments, { needed: built.needed, nodes: built.contract && built.contract.nodes }); if (why) return refuse(why); }
    // THE PAIR THE LIST NAMES (kanban #2011): the one whose commitment the list carries, of those this seat handed out for these bytes
    const own = commitments.find((c) => String(c.id) === String(built.signerNode.id));
    const found = own ? this.noncePool.get(pk, own) : null;
    const pair = found && toHex(found.message) === toHex(message) ? found : null;
    if (!pair) return refuse('that list does not carry this signer node\'s own commitment');
    // ONLY THE ASKER THAT DREW THE PAIR SPENDS IT (kanban #2308, #2322): a seat of the committee handed the asker's list re-posted it to every
    // other seat with only its own commitment swapped, each spent its pair on that list and refused the asker's ("keeps no second pair"), and
    // one seat of seven stopped the send for good. Now a list spends a pair only when the same asker signs it (PLAN_ASK.SHARE over the list's
    // bytes) - or, for a pair drawn by an unsigned ask (a seat on an older build), when the list is unsigned too, as before. Anyone else's
    // list, a peer seat's included, spends nothing.
    if (row.attempt > 0 && !local && !header) return refuse('this signer node signs a re-send only for a seat of the round: sign the ask', 403);   // kanban #2134
    // ONE NONCE UNDER TWO IDS IS NO LIST (kanban #2134): a commitment copied under other signers' ids is made up, and is never signed
    { const seen = new Set(); for (const c of commitments) { const k = `${toHex(c.hiding)}:${toHex(c.binding)}`; if (seen.has(k)) return refuse('that list carries one nonce under two ids'); seen.add(k); } }
    let by = null;
    if (!local && header) {
      const checked = this.askedBy(header, PLAN_ASK.SHARE, roundIdBytes, built, encodeCommitments(commitments));
      if (!checked.ok) return refuse(`this seat signs a list only for a seat of the round: ${checked.why}`, 403);
      by = checked.who;
    }
    if (local ? !pair.own : (pair.own || (pair.asker || null) !== by))
      return refuse('that list is not signed by the asker this signer node\'s nonce pair was drawn for: it spends nothing', 403);
    if (commitments.length < built.needed) return refuse(`${commitments.length} commitments, and this round's key signs at ${built.needed}`);
    const key = listKey(commitments);
    if (pair.list && pair.list !== key) return refuse(`this signer node signed that ${kind} over another list, and keeps no second pair`, BOUND_ELSEWHERE);
    if (pair.share === null) {
      // A SPENT PAIR KEEPS ITS LIST AND ITS SHARE, NEVER ITS NONCES (the forfeit's #1699)
      NoncePool.spend(pair, key, signShare340({ id: pair.commitment.id, share: built.signerNode.share, groupPublicKey: built.claimPk,
        nonces: { hiding: pair.hiding, binding: pair.binding }, message, commitments, curve: this.curve }));
      this.signedKeys.add(pk);
      if (this.signedKeys.size > 65536) this.signedKeys.delete(this.signedKeys.values().next().value);
    }
    return { ok: true, share: pair.share };
  }

  /**
   * The committee's signature of `kind` over one attempt, made here with the peers: every peer asked at once within a bound (kanban #1074 as #1061), and a
   * seat that gave no share, or one that does not stand, left off the next list while the threshold remains (as #1070), asked again at once.
   *
   * ONE SIGNING PER SEND AT A TIME (kanban #1489, #1910 - as settle() with #settling): two passes of this seat at once (settle() and the winnings
   * timer both reaching sendAll) shared its one slot at every peer (nonce-pairs.js), each with its own SELF commitment, so each peer signed the first
   * list and refused the other ("keeps no second pair"). A second signing of the same send while one runs waits for that one's answer.
   */
  async sign(roundIdBytes, row, built, kind) {
    const k = `${kind}:${toHex(roundIdBytes)}:${toHex(row.entryId)}:${row.attempt}:${String(row.paymentHash).toLowerCase()}`;
    if (this.#signing.has(k)) return this.#signing.get(k);
    const p = this.#signOnce(roundIdBytes, row, built, kind).finally(() => this.#signing.delete(k));
    this.#signing.set(k, p);
    return p;
  }
  #signing = new Map();    // `${kind}:${round}:${entry}:${attempt}:${hash}` -> the running signing's answer (kanban #1910)

  async #signOnce(roundIdBytes, row, built, kind) {
    const entryHex = toHex(row.entryId);
    const q = `round=${toHex(roundIdBytes)}&entry=${entryHex}&kind=${kind}&attempt=${row.attempt}&hash=${row.paymentHash}${this.scopeParam}`;
    if (built.named) return this.#signNamed(roundIdBytes, row, built, kind, q);
    this.lists.begin(q);
    for (;;) {
      const own = await this.commit(roundIdBytes, entryHex, built, kind, row.attempt, { own: true });
      if (!own.ok) return own;
      const message = own.message;
      // THIS PASS'S ASK, SIGNED BY THIS SEAT'S NODE KEY (kanban #2308, #2322): each peer keeps the pair it draws for this seat, in this seat's
      // own bucket, and spends it only on the list this seat signs
      // (a seat with no node key - a test's stub store - asks unsigned, the same bytes as before)
      let headers = {};
      let cq = q;
      if (this.ownKey()) {
        const ask = toHex(this.random(32)).slice(0, 32);
        const askedAt = Number(this.round.now());
        headers = sendPlanAskHeaders(this.round, { kind: PLAN_ASK.COMMIT, roundId: roundIdBytes, lateEntryId: this.round.lateEntryId || null,
          body: sendCommitAskBody({ kind, entry: entryHex, attempt: row.attempt, hash: String(row.paymentHash), ask, at: askedAt }) });   // the hash as the query carries it
        cq = `${q}&ask=${ask}&at=${askedAt}`;
      }
      const asked = await askPeers(this.peersFor(roundIdBytes), async (base, signal) => {
        const r = await this.fetcher(`${base}/send-commit?${cq}`, { method: 'POST', headers, signal });
        return r.ok ? { commitment: decodePeerCommitment(new Uint8Array(await binaryUpTo(r, PEER_SMALL_BYTES))) } : null;   // its nonces are points, or it is refused (kanban #2331, #2345)
      }, { boundMs: this.peerAskMs, graceMs: this.peerGraceMs, enough: built.needed - 1, counts: (x) => !!(x && x.commitment) });
      const signers = [{ base: null, commitment: own.commitment }];
      // A COMMITMENT UNDER ANOTHER SIGNER'S ID IS NOT LISTED (kanban #2402, #2471, as settlement.js #peerCommitments); one under an id a peer holds is
      // listed beside it (`contest`), and the share check decides which one stands (kanban #2402, a45-refute-3 s1-2)
      for (const { peer: base, value } of leftOffLast(asked, this.lists.withheld.get(q)))
        if (value && value.commitment && !peerCommitmentRefusal(value.commitment, signers, { contest: true })) signers.push({ base, commitment: value.commitment });
      if (committedIds(signers) < built.needed) return refuse(`${committedIds(signers)} of ${built.needed} signer nodes committed to the ${kind}`);
      const listed = this.lists.listed(q, signers, built.needed);
      const combined = await this.#gatherShares(roundIdBytes, entryHex, built, kind, row.attempt, q, message, listed);
      if (combined.ok) { this.lists.done(q); return combined; }
      // A SEAT THAT GAVE NO SHARE IS LEFT OUT; A LIST POISONED BY A LISTED SEAT (423) TRIES THE LISTS THAT LEAVE OUT WHO READ IT (nonce-pool.js, kanban #2011)
      if (!this.lists.again(q, combined, listed, built.needed, this.peersFor(roundIdBytes))) return combined;
    }
  }

  /**
   * S-ONLY SIGNING AFTER THE SETTLEMENT (protocol 27, kanban #1044 B1, ruling #1134 2): a held donation share's re-send and its send's auth are signed by the
   * settlement's signer set S - the key its refund names is KeyAgg(claim_keys[S]) - with BIP-327 MuSig2, one message a session. Only a member of S commits;
   * every member of S must sign, since no other set makes that key; a member of S gone for good leaves the share where it is (the written residual).
   * The commit door answers the seat's index and its public nonce pair; the share door is asked over the list of every member's (seat, pubnonce),
   * ascending - exactly S - and each nonce pair signs one list, once.
   */
  #namedSeat(built) {
    const { seatKeys, threshold } = namedClaimKeys(built.contract);
    const seat = seatKeys.findIndex((k) => toHex(k) === toHex(this.round.pubkey));
    return { seatKeys, threshold, seat, signers: built.signers || [] };
  }

  #commitNamed(built, key, message) {
    const { seat, signers } = this.#namedSeat(built);
    if (seat < 0 || !signers.includes(seat)) return refuse('this seat is not in the signer set S of that settlement: only S signs under its key');
    // A FRESH NONCE FOR EVERY ASK (kanban #1806, 2.0's signer-set path too): /send-commit and /send-share answer anyone, so one unspent nonce
    // handed to every asker could be spent by a stranger on a list of made-up nonces for the other members of S, and the honest list was refused
    // here. Each ask draws its own, kept by its public nonce; a share spends only the one its own list carries; at most PAIRS_PER_SEND per message.
    let at = this.pairs.get(key);
    if (!at || !at.named || toHex(at.message) !== toHex(message)) { at = { named: true, message, held: new Map() }; this.pairs.set(key, at); }
    const pair = { list: null, partial: null,
      nonces: new NamedNonces({ count: 1, secret: this.round.identity.secret, myKey: this.round.pubkey, rand: this.random }) };
    at.held.set(toHex(pair.nonces.pubnonces[0]), pair);
    while (at.held.size > PAIRS_PER_SEND) at.held.delete(at.held.keys().next().value);
    return { ok: true, named: true, seat, pubnonces: pair.nonces.pubnonces, wire: encodeNamedResendCommit(seat, pair.nonces.pubnonces), message };
  }

  #shareNamed(built, at, members, kind) {
    const { seatKeys, threshold, seat, signers } = this.#namedSeat(built);
    if (!at.named) return refuse(`this signer node committed to no ${kind} of that send under S`);
    if (!Array.isArray(members) || members.length !== signers.length || members.some((m, i) => m.seat !== signers[i]))
      return refuse(`that list is not the signer set S (${signers.join(', ')}) of the settlement`);
    const own = members.find((m) => m.seat === seat);
    // THE NONCE THIS LIST CARRIES, AND NO OTHER (kanban #1806)
    const pair = own && Array.isArray(own.pubnonces) && own.pubnonces.length === 1 ? at.held.get(toHex(own.pubnonces[0])) : null;
    if (!pair) return refuse('that list does not carry this seat\'s own nonces');
    const key = members.map((m) => `${m.seat}:${toHex(m.pubnonces[0] || new Uint8Array(0))}`).join('|');
    if (pair.list && pair.list !== key) return refuse(`this seat signed that ${kind} over another list, and keeps no second nonce`);
    if (members.some((m) => m.pubnonces.length !== 1)) return refuse('a member of that list commits to another number of nonces');
    if (pair.partial === null) {
      pair.partial = pair.nonces.sign({ claimKeys: seatKeys, threshold, signers, pubnoncesBySigner: members.map((m) => m.pubnonces), messages: [at.message] })[0];
      pair.list = key;
    }
    return { ok: true, named: true, partial: pair.partial, wire: pair.partial };
  }

  async #signNamed(roundIdBytes, row, built, kind, q) {
    const entryHex = toHex(row.entryId);
    const { signers } = this.#namedSeat(built);
    if (!signers.length) return refuse('the settlement names no signer set S');
    const message = await this.messageFor(kind, roundIdBytes, row, built);
    if (!message) return refuse('this signer node cannot rebuild that message');
    // A SEAT BYTE IS SELF-DECLARED (kanban #4583): /send-commit answers carry no proof of whose seat they are, so a peer outside S could answer first under
    // a member's seat (e.g. forwarding that member's own commit) and then refuse the share, holding the re-send for good. A base whose claimed seat gave no
    // standing partial is withheld for this signing and the commit round is asked again with fresh nonces, so the member itself (asked directly) is listed.
    // Bounded: each pass withholds at least one more base, at most one pass per peer.
    const withheld = new Set();
    const bases = this.peersFor(roundIdBytes);
    for (let pass = 0; ; pass++) {
      const got = await this.#signNamedPass(roundIdBytes, row, built, kind, q, entryHex, message, bases.filter((b) => !withheld.has(b)));
      if (got.ok || !got.badBases || !got.badBases.length || pass >= bases.length) { delete got.badBases; return got; }
      const before = withheld.size;
      for (const b of got.badBases) withheld.add(b);
      if (withheld.size === before) { delete got.badBases; return got; }
    }
  }

  async #signNamedPass(roundIdBytes, row, built, kind, q, entryHex, message, bases) {
    const { seatKeys, threshold, seat, signers } = this.#namedSeat(built);
    const members = new Map();
    let mineKey = null;
    if (signers.includes(seat)) {
      const own = await this.commit(roundIdBytes, entryHex, built, kind, row.attempt);
      if (!own.ok) return own;
      members.set(seat, { seat, pubnonces: own.pubnonces, base: null });
      mineKey = `${kind}:${toHex(roundIdBytes)}:${entryHex}:${row.attempt}`;
    }
    const asked = await askPeers(bases, async (base, signal) => {
      const r = await this.fetcher(`${base}/send-commit?${q}`, { method: 'POST', signal });
      return r.ok ? decodeNamedResendCommit(new Uint8Array(await r.arrayBuffer())) : null;
    }, { boundMs: this.peerAskMs, graceMs: this.peerGraceMs, enough: signers.length - members.size, counts: (x) => !!(x && x.pubnonces) });
    for (const { peer: base, value } of asked) {
      if (value && signers.includes(value.seat) && !members.has(value.seat) && value.pubnonces.length === 1) members.set(value.seat, { ...value, base });
    }
    const missing = signers.filter((i) => !members.has(i));
    // A MEMBER OF S GONE: no other set makes S's key, so the share stays where it is until it answers (ruling #1134 2's residual)
    if (missing.length) return { ...refuse(`seat(s) ${missing.join(', ')} of the signer set S did not commit to the ${kind}: only S signs under its key, and the share stays held`), held: true };
    const list = signers.map((i) => members.get(i));
    const body = encodeNamedResendList(list);
    const partials = new Map();
    if (mineKey) {
      const mine = await this.share(roundIdBytes, entryHex, built, list, kind, row.attempt);
      if (!mine.ok) return mine;
      partials.set(seat, mine.partial);
    }
    const peers = list.filter((x) => x.base !== null);
    const got = await askPeers(peers.map((x) => x.base), async (base, signal) => {
      const r = await this.fetcher(`${base}/send-share?${q}&named=1`, { method: 'POST', body, signal });
      if (!r.ok) return { why: (await r.text()).trim() };
      return { partial: new Uint8Array(await r.arrayBuffer()) };
    }, { boundMs: this.peerAskMs });
    got.forEach(({ value }, i) => { if (value && value.partial && value.partial.length === 32) partials.set(peers[i].seat, value.partial); });
    const agg = aggregateBatch({ claimKeys: seatKeys, threshold, signers, messages: [message], pubnoncesBySigner: list.map((x) => x.pubnonces),
      partialsBySigner: signers.map((i) => (partials.has(i) ? [partials.get(i)] : null)) });
    if (!agg.ok) return { ...refuse(`the ${kind} under S was not made: ${agg.why} (seat(s) ${agg.bad.join(', ')})`), held: true,
      badBases: list.filter((x) => x.base !== null && agg.bad.includes(x.seat)).map((x) => x.base) };   // kanban #4583
    const signature = agg.signatures[0];
    if (!schnorr.verify(signature, message, built.claimPk.subarray(1))) return refuse(`the ${kind} signature does not verify under the signer set's key`);
    return { ok: true, signature };
  }

  /**
   * ROUND TWO, BEHIND THE #1807 GUARD (kanban #2369, #2372; settlement.js #gatherShares): each peer under its own id, checked before any share is asked.
   * A peer that answered /send-commit under this seat's id, or under one outside the committee, is withheld at once; of two naming one id only the first
   * stays on this list and the others are set aside for this pass. A list that still fails with no seat named names the kept claimants, and a list
   * that throws (signShare340, aggregate340) is a refusal, never an abort - before, one seat under another's id made this seat's own share refuse
   * ('names a participant twice') with nobody withheld, and every pass of the winner's auth stopped the same way.
   */
  async #gatherShares(roundIdBytes, entryHex, built, kind, attempt, q, message, signers) {
    const misnamed = misnamedSigners(signers, built.contract && built.contract.nodes);
    if (misnamed.out.length) return { ...refuse(`${misnamed.out[0]} committed under an id that is not its own on this ${kind} list`), withheld: misnamed.out };
    const list = misnamed.aside.length ? signers.filter((s) => !misnamed.aside.includes(s.base)) : signers;
    let got;
    try { got = await this.#gatherChecked(roundIdBytes, entryHex, built, kind, attempt, q, message, list); }
    catch (e) { got = { ...refuse(`the ${kind} list could not be signed: ${e.message}`, 500), withheld: [] }; }
    if (!got.ok && misnamed.kept.length && !(got.withheld && got.withheld.length)) got = { ...got, withheld: misnamed.kept };
    return got;
  }

  /** ROUND TWO: every seat on the list gives its share, all at once within the bound; a refusal names in `withheld` the seats that gave none or whose share does not stand. */
  async #gatherChecked(roundIdBytes, entryHex, built, kind, attempt, q, message, signers) {
    const commitments = signers.map((x) => x.commitment).sort((x, y) => x.id - y.id);
    const mine = await this.share(roundIdBytes, entryHex, built, commitments, kind, attempt, { own: true });
    if (!mine.ok) return mine;
    const body = encodeCommitments(commitments);
    // SIGNED BY THIS SEAT (kanban #2308, #2322): the list spends only the pairs this seat's own commit asks drew
    const headers = sendPlanAskHeaders(this.round, { kind: PLAN_ASK.SHARE, roundId: roundIdBytes, lateEntryId: this.round.lateEntryId || null, body });
    const peers = signers.filter((x) => x.base !== null);
    const asked = await askPeers(peers.map((x) => x.base), async (base, signal) => {
      const r = await this.fetcher(`${base}/send-share?${q}`, { method: 'POST', body, headers, signal });
      if (!r.ok) return { status: r.status, why: String(await whyUpTo(r)).trim() };
      return { share: decodeShare(new Uint8Array(await binaryUpTo(r, PEER_SMALL_BYTES))) };
    }, { boundMs: this.peerAskMs });
    // A PAIR SPENT ON ANOTHER LIST (kanban #2011, the forfeit's #1699): `poisoned`, and the seat refusing is not at fault
    const failed = sharesRefused(asked, `${kind} share`);
    if (failed) return failed;
    const shares = [mine.share, ...asked.map((x) => x.value.share)];
    const { signature } = aggregate340({ commitments, message, groupPublicKey: built.claimPk, shares, curve: this.curve });
    if (schnorr.verify(signature, message, built.claimPk.subarray(1))) return { ok: true, signature };
    const held = this.dkg && this.dkg.publicSharesFor && built.contract ? this.dkg.publicSharesFor(built.contract.nodes, { claimPk: built.claimPk }) : null;   // kanban #4450
    // an id with no public share, or a check that throws, does not stand (signer-guard.js spoiltShares, kanban #2369)
    const spoilt = spoiltShares({ signers: peers, shares: asked.map((x) => x.value.share), held, m: { claimPk: built.claimPk, message }, commitments, curve: this.curve });
    return { ...refuse(`the ${kind} signature does not verify under the claim key`), withheld: spoilt.map((x) => x.base) };
  }

  /**
   * THE PRESIGNED REFUND (c) OF AN EXPIRED SEND, SUBMITTED (protocol 27, rulings #1134 2, #1135 2, #1136): the send contract at `at` by Refund into
   * the pre-expired payout to the qualifier's key from the batch, under the signature S made before the settlement went in.
   */
  async submitRefund(roundIdBytes, row, built, at) {
    const slot = built.batch.slots.findIndex((s) => s.kind === 'refund' && s.outIdx === Number(at.outIdx));
    if (slot < 0) return refuse('the batch holds no refund (c) for that send');
    const r = built.batch.slots[slot];
    const said = await (await this.portFor(roundIdBytes)).arenaSendRefund({ send: at, amountMsat: row.payoutMsat, refundPk: built.claimPk,
      qualifierPk: fromHex(r.qualifierPk), signature: built.batch.signatures[slot] });
    if (String(said.txid) !== String(r.txid)) return refuse(`the refund rebuilt here is ${String(said.txid).slice(0, 16)}, not the signed ${String(r.txid).slice(0, 16)}`);
    if (!said.accepted) return refuse(`the guardians refused the refund (c): ${said.error}`);
    this.round.markSend({ entryId: row.entryId, attempt: row.attempt, state: SEND.REFUNDED, txid: String(r.txid), outIdx: 0,
      why: 'the send expired unpaid: its presigned refund (c) put the winnings in the qualifier\'s own payout contract' });
    return { ok: true, state: 'REFUNDED', refund: String(r.txid) };
  }

  /** A preimage a peer reports: kept only if it is the invoice's own (sha256 of it is the payment hash). */
  paid(roundIdBytes, entryHex, preimage) {
    const row = this.round.sendAttemptsOf(roundIdBytes).filter((r) => toHex(r.entryId) === entryHex)
      .find((r) => r.paymentHash === toHex(sha256(preimage)));
    if (!row) return refuse('that preimage is not the invoice of any send this signer node holds for that entry');
    if (!this.keepPaid(row, preimage, 'the gateway paid the winner\'s invoice; its preimage checked here')) return refuse(`that send is ${this.rowOf(row.roundId, entryHex, row.attempt)?.state || 'gone'} here, not one that ends PAID`);
    return { ok: true };
  }

  // THE SEND ROW AND THE WINNINGS ROW IN ONE COMMIT (kanban #4954): a stop between them left the winnings unpaid for good. True when the send
  // is PAID here after it (moved now, or already PAID: the winnings row is then repaired); false, and nothing written, for a send this seat
  // holds in another final state (review of #4954: a REFUNDED send never gets PAID winnings beside it)
  keepPaid(row, preimage, why) {
    return transact(this.round.db, () => {
      if (this.round.markSend({ entryId: row.entryId, attempt: row.attempt, state: PAID, why, preimage: toHex(preimage) }) === false
        && this.rowOf(row.roundId, toHex(row.entryId), row.attempt)?.state !== PAID) return false;
      // A DONATION SEND IS NO PLAYER'S WINNING: its PAID row is all that is kept.
      if (row.donation) return true;
      this.round.putWinnings({ entryId: row.entryId, roundId: row.roundId, owedMsat: row.owedMsat, state: PAID, request: row.invoice,
        why, paidMs: this.round.now() });
      return true;
    });
  }

  /**
   * THE GATEWAY'S CLAIM ENDS A SEND PAID (kanban #4104): `row`'s own contract (own) or attempt N-1's (before), claimed at the federation with a
   * preimage that opens that attempt's invoice, marks that attempt PAID through keepPaid and tells the peers; true if one was. Only a GONE
   * contract with no such claim (a refund) may move a re-send on.
   */
  async #paidByClaim(roundIdBytes, row, built, out, { own = true, before = true } = {}) {
    const entryHex = toHex(row.entryId);
    const prev = before && row.attempt > 0 ? this.rowOf(roundIdBytes, entryHex, row.attempt - 1) : null;
    for (const r of [own ? row : null, prev]) {
      if (!r) continue;
      const preimage = await this.gatewayClaimed(roundIdBytes, r, built);
      if (!preimage) continue;
      if (!this.keepPaid(r, preimage, `the gateway at ${r.gatewayUrl} claimed attempt ${r.attempt}'s contract at the federation; its preimage checked`)) {
        out.push({ entry: entryHex, attempt: r.attempt, ok: false, why: `the gateway claimed this attempt, but its send is ${this.rowOf(roundIdBytes, entryHex, r.attempt)?.state || 'gone'} here: not marked PAID` });
        return true;
      }
      const paidHeaders = sendPlanAskHeaders(this.round, { kind: PLAN_ASK.PAID, roundId: roundIdBytes, lateEntryId: this.round.lateEntryId || null, body: preimage });
      await askPeers(this.peersFor(roundIdBytes), (base, signal) => this.fetcher(`${base}/winnings-paid?round=${toHex(roundIdBytes)}&entry=${entryHex}${this.scopeParam}`,
        { method: 'POST', body: preimage, headers: paidHeaders, signal }), { boundMs: this.peerAskMs, graceMs: this.peerGraceMs, enough: 0 });
      out.push({ entry: entryHex, attempt: r.attempt, ok: true, state: PAID, preimage: toHex(preimage), gateway: r.gatewayUrl, claimed: true });
      return true;
    }
    return false;
  }

  /**
   * EVERY WINNING OF A SETTLED ROUND, CARRIED TO PAID - run by the round's proposer only (the others answer). For each
   * entry's latest attempt: a re-send not yet funded is funded (the committee signs its txid and it is submitted); a
   * funded one is signed over its invoice and asked of its gateway; one that did not pay and has EXPIRED is re-sent
   * through the next live gateway. A PAID winning is left alone, and a gateway asked twice answers its one payment.
   * ONE PASS PER ROUND AT A TIME (kanban #1910): settle() and the winnings timer both reach it for one round; a second pass while one runs waits for
   * that one's answer, so the two never sign, mark or re-send the same rows side by side.
   */
  async sendAll(roundIdBytes, built) {
    const k = toHex(roundIdBytes);
    if (this.#sending.has(k)) return this.#sending.get(k);
    const p = this.#sendAllOnce(roundIdBytes, built).finally(() => this.#sending.delete(k));
    this.#sending.set(k, p);
    return p;
  }
  #sending = new Map();    // round id hex -> the running pass's answer (kanban #1910)

  async #sendAllOnce(roundIdBytes, built) {
    const out = [];
    for (const row of this.round.sendPlansOf(roundIdBytes)) {
      const entryHex = toHex(row.entryId);
      if (row.state === PAID) { out.push({ entry: entryHex, attempt: row.attempt, state: PAID, already: true }); continue; }
      if (row.state === SEND.REFUNDED) { out.push({ entry: entryHex, attempt: row.attempt, state: SEND.REFUNDED, already: true }); continue; }
      // AN EARLIER ATTEMPT PAID ENDS THE SEND (kanban #4104): a re-send not yet funded or still FUNDING is left as it stands, never moved to SENDING
      if (row.attempt > 0 && row.state !== SEND.SENDING) {
        const paidBefore = this.round.sendAttemptsOf(roundIdBytes).find((r) => toHex(r.entryId) === entryHex && r.attempt < row.attempt && r.state === PAID);
        if (paidBefore) { out.push({ entry: entryHex, attempt: paidBefore.attempt, state: PAID, already: true }); continue; }
      }
      // A HELD DONATION SHARE: kept under the committee key, and the same recipient asked again - once it answers, the
      // re-send spends the held contract into the send to its invoice (the next pass funds and pays it).
      // A PROTOCOL-27 QUALIFIER'S SEND IS NEVER RE-SENT (its refund (c) is): only a donation's held share or re-send is signed by S after the settlement
      if (built.named && !row.donation && row.attempt > 0) {
        out.push({ entry: entryHex, attempt: row.attempt, ok: false, why: 'a protocol-27 qualifier\'s send is not re-sent: its presigned refund (c) is submitted' });
        continue;
      }
      if (!row.invoice) {
        const at = await this.contractOf(roundIdBytes, row, built);
        if (!at) { out.push({ entry: entryHex, attempt: row.attempt, ok: false, why: 'no held contract for this share' }); continue; }
        if (!row.txid) this.round.markSend({ entryId: row.entryId, attempt: 0, state: SEND.HELD, txid: toHex(at.txid), outIdx: Number(at.outIdx),
          why: 'the recipient did not answer: its share is held under the committee key for a retry to the same address' });
        const re = await this.proposeResend(roundIdBytes, this.rowOf(roundIdBytes, entryHex, 0), built);
        out.push({ entry: entryHex, attempt: row.attempt, ok: false, held: true, resend: re.ok ? re.row.attempt : re.why });
        continue;
      }
      if (row.attempt > 0 && (!row.txid || row.state === SEND.FUNDING)) {
        // A RE-SEND SUBMITTED BEFORE (kanban #1186): FUNDING carries its txid, so the federation is asked first - a contract made by it, or its input
        // spent, is not submitted again; only one whose input is still held (it never went in) is
        if (row.state === SEND.FUNDING && row.txid) {
          const f = await this.contractFate(roundIdBytes, row, built);
          // A GONE INPUT MAY BE THE GATEWAY'S LATE CLAIM OF ATTEMPT N, NOT THE RE-SEND (kanban #4104): the claim is read first - attempt N (or this
          // attempt's own contract, claimed) ends PAID, and this attempt is never marked SENDING over a contract that was never made
          if (f.fate === CONTRACT_FATE.GONE && await this.#paidByClaim(roundIdBytes, row, built, out)) continue;
          if (f.fate !== CONTRACT_FATE.NEVER) {
            if (this.round.markSend({ entryId: row.entryId, attempt: row.attempt, state: SEND.SENDING, txid: row.txid, outIdx: 0, durable: true,
              why: `the re-send ${String(row.txid).slice(0, 12)} went in before (${f.fate}): not submitted again` }) !== false) row.state = SEND.SENDING;
          }
        }
      }
      if (row.attempt > 0 && row.state !== SEND.SENDING && (!row.txid || row.state === SEND.FUNDING)) {
        // THE RE-SEND'S INPUT CLAIMED BY ITS GATEWAY MEANWHILE (kanban #4104): attempt N paid the recipient late; nothing is signed or funded
        const before = this.rowOf(roundIdBytes, entryHex, row.attempt - 1);
        if (before && (await this.contractFate(roundIdBytes, before, built)).fate === CONTRACT_FATE.GONE
          && await this.#paidByClaim(roundIdBytes, row, built, out, { own: false })) continue;
        await this.offerResend(roundIdBytes, row);
        const s = await this.sign(roundIdBytes, row, built, 'resend');
        if (!s.ok) { out.push({ entry: entryHex, attempt: row.attempt, ...s }); continue; }
        // FUNDING, WITH THE RE-SEND'S TXID, IS ON DISK BEFORE THE GUARDIANS ARE HANDED THE RE-SEND (kanban #1154, #1186): the txid is the unsigned
        // rebuild's - the nonce is the round's, the entry's and the attempt's, so it is the same transaction every time
        const unsigned = await this.resendTx(roundIdBytes, row, built);
        if (!unsigned || !unsigned.txid) { out.push({ entry: entryHex, attempt: row.attempt, ok: false, why: 'the re-send does not rebuild here' }); continue; }
        if (this.round.markSend({ entryId: row.entryId, attempt: row.attempt, state: SEND.FUNDING, txid: String(unsigned.txid), outIdx: 0, durable: true,
          why: `the re-send is signed and handed to the guardians: attempt ${row.attempt - 1} refunded into a contract through ${row.gatewayUrl}` }) === false) {
          out.push({ entry: entryHex, attempt: row.attempt, ok: false, why: `this send is ${row.state} here, not one a re-send is funded from` }); continue;
        }
        const tx = await this.resendTx(roundIdBytes, row, built, s.signature);
        if (!tx.accepted) { out.push({ entry: entryHex, attempt: row.attempt, ok: false, why: `the guardians refused the re-send: ${tx.error}` }); continue; }
        // a SENDING the row refuses (another writer ended it during the awaits above) stops here: the gateway is not asked (review of #4948)
        if (this.round.markSend({ entryId: row.entryId, attempt: row.attempt, state: SEND.SENDING, txid: tx.txid, outIdx: 0, durable: true,
          why: `re-sent: the expired attempt refunded to the committee and funded into a contract through ${row.gatewayUrl}` }) === false) {
          out.push({ entry: entryHex, attempt: row.attempt, ok: false, why: `this send is ${this.rowOf(roundIdBytes, entryHex, row.attempt)?.state || 'gone'} here, and the gateway is not asked` }); continue;
        }
        row.state = SEND.SENDING;
      }
      const at = await this.contractOf(roundIdBytes, row, built);
      if (!at) { out.push({ entry: entryHex, attempt: row.attempt, ok: false, why: 'no contract for this attempt' }); continue; }
      // SENDING IS ON DISK BEFORE THE GATEWAY IS ASKED (kanban #1154): a row that does not move there (a final one) is not sent
      if (row.state !== SEND.SENDING && this.round.markSend({ entryId: row.entryId, attempt: row.attempt, state: SEND.SENDING, durable: true,
        txid: row.txid ? null : toHex(at.txid), outIdx: row.txid ? null : Number(at.outIdx),
        why: 'the settlement is accepted; the committee signs the invoice and the gateway is asked' }) === false) {
        out.push({ entry: entryHex, attempt: row.attempt, ok: false, why: `this send is ${row.state} here, and the gateway is not asked` }); continue;
      }
      // THE REGTEST FAULT (test-named-offence.js `send-hold`, off by default): a qualifier's send left unasked, so it expires unpaid, and its refund (c) left
      // to anyone else (ruling #1134 2: "after a failed send, anyone submits (c)")
      if (built.named && !row.donation && sendHoldOn(roundIdBytes)) { out.push({ entry: entryHex, attempt: row.attempt, ok: false, why: 'test switch: this seat holds the send and its refund (c) (send-hold)' }); continue; }
      // PROTOCOL 27 (ruling #1134 2): the auth was signed by S in the settlement's batch, before the submit - never by a key signed after it
      // (a donation's re-send is S's own send after the settlement: its auth is signed by S now, at the S-only doors)
      const a = built.named && row.attempt === 0 ? presignedAuth(built, row) : await this.sign(roundIdBytes, row, built, 'auth');
      if (!a.ok) { out.push({ entry: entryHex, attempt: row.attempt, ...a }); continue; }
      const said = await (await this.portFor(roundIdBytes)).send({ gateway: row.gatewayUrl, outpoint: at, paymentHash: row.paymentHash, amountMsat: row.payoutMsat,
        expiration: row.expiration, claimPk: row.gatewayPk, refundPk: built.claimPk, invoice: row.invoice, auth: a.signature });
      if (said.sent && said.preimage && toHex(sha256(said.preimage)) === row.paymentHash) {
        if (!this.keepPaid(row, said.preimage, `the gateway at ${row.gatewayUrl} paid the winner's invoice; its preimage checked`)) {
          out.push({ entry: entryHex, attempt: row.attempt, ok: false, why: `the gateway paid, but this send is ${this.rowOf(roundIdBytes, entryHex, row.attempt)?.state || 'gone'} here: not marked PAID` }); continue;
        }
        // EVERY PEER AT ONCE, WITHIN THE BOUND (kanban #1074): a peer that misses it asks again
        // SIGNED BY THIS SEAT'S NODE KEY (kanban #1185): a peer keeps a preimage only from a seat of the round
        const paidHeaders = sendPlanAskHeaders(this.round, { kind: PLAN_ASK.PAID, roundId: roundIdBytes, lateEntryId: this.round.lateEntryId || null, body: said.preimage });
        await askPeers(this.peersFor(roundIdBytes), (base, signal) => this.fetcher(`${base}/winnings-paid?round=${toHex(roundIdBytes)}&entry=${entryHex}${this.scopeParam}`,
          { method: 'POST', body: said.preimage, headers: paidHeaders, signal }), { boundMs: this.peerAskMs, graceMs: this.peerGraceMs, enough: 0 });
        out.push({ entry: entryHex, attempt: row.attempt, ok: true, state: PAID, preimage: toHex(said.preimage), gateway: row.gatewayUrl });
        continue;
      }
      this.round.markSend({ entryId: row.entryId, attempt: row.attempt, state: SEND.SENDING, why: `the gateway did not pay: ${said.why || 'no preimage'}` });
      const ex = await this.expired(roundIdBytes, row, built);
      // A SPENT CONTRACT THE GATEWAY CLAIMED IS PAID (kanban #4104), whatever the gateway answered this pass
      if (ex.spent && await this.#paidByClaim(roundIdBytes, row, built, out, { before: false })) continue;
      if (!ex.expired) { out.push({ entry: entryHex, attempt: row.attempt, ok: false, why: said.why, blocksLeft: ex.blocksLeft }); continue; }
      // PROTOCOL 27: A FAILED SEND TO A QUALIFIER IS NOT RE-SENT (ruling #1134 2): its presigned refund (c) is submitted and the winnings land in the
      // qualifier's own payout contract. Anyone may submit it; the seat whose turn it is does, once the send expired.
      if (built.named && !row.donation) { out.push({ entry: entryHex, attempt: row.attempt, ...(await this.submitRefund(roundIdBytes, row, built, at)) }); continue; }
      const re = await this.proposeResend(roundIdBytes, row, built);
      out.push({ entry: entryHex, attempt: row.attempt, ok: false, expired: true, resend: re.ok ? re.row.attempt : re.why });
    }
    return out;
  }
}

export { plain as sendPlanToJson };

/** The auth S presigned for a send of a protocol-27 settlement, from the batch the seats kept: { ok, signature } or a refusal. */
export function presignedAuth(built, row) {
  const k = built.batch.slots.findIndex((s) => s.kind === 'auth' && String(s.paymentHash).toLowerCase() === String(row.paymentHash).toLowerCase());
  return k < 0 ? refuse('the settlement\'s batch holds no auth for that send') : { ok: true, signature: built.batch.signatures[k] };
}

/**
 * A RE-SEND'S NONCE: the round's, the entry's and the attempt's, so every signer node rebuilds the same txid - and, for a
 * late settlement's send (slice C3b-2b), its late entry's too, under its own tag, so a late re-send of a winner's attempt
 * 1 never shares a nonce with that winner's first-round attempt 1.
 */
export function resendNonce({ roundId, lateEntryId = null, entryId, attempt }) {
  const tag = new TextEncoder().encode(lateEntryId ? 'blwp late winnings resend v1' : 'blwp winnings resend v1');
  return sha256(new Uint8Array([...tag, ...roundId, ...(lateEntryId || []), ...entryId,
    (attempt >>> 24) & 255, (attempt >>> 16) & 255, (attempt >>> 8) & 255, attempt & 255])).subarray(0, 8);
}

/** Has an invoice of that plan run out (one-payout.js: its end and INVOICE_CLOCK_MARGIN_MS more)? One is enough: no seat takes a plan with it anew. */
export function planRanOut(rows, nowMs = Date.now()) {
  return rows.some((r) => { try { return !!r.invoice && !!invoiceExpired(r.invoice, nowMs); } catch { return false; } });
}

/**
 * A plan's order key: its payment hashes, sorted and joined. Two plans for one round compare by it.
 * A HELD ROW SORTS BELOW EVERY INVOICE, AND MORE HELD ROWS LOWER (kanban #1782, wf1489 sm2-settle-2): a held row has no
 * payment hash (''), and joined as '' the all-held plan's key was ':' (0x3a) - ABOVE every plan whose lowest hash starts
 * with 0-9. Hole 1 (a)'s plan with the unreachable recipients held then never replaced the first plan at the seats that
 * kept it (check, adoptPeerPlan: only a lower key does), the seats that cannot reach the recipient refused the first one,
 * and the walk-away never settled. A held row now counts as '!' (0x21, below '0' and ':'; never a hex hash), so the plan
 * the unreachable seats can take is the one every seat gives way to. Equal plans keep equal keys.
 */
/** Rows planKey can order: objects whose payment hash is a text ('' or none while held). What another seat sends is read only so (kanban #4243, #8441): one field of another type threw out of planKey. */
export const isSendPlan = (rows) => Array.isArray(rows) && rows.every((r) => r && typeof r === 'object' && !Array.isArray(r) && (r.paymentHash == null || typeof r.paymentHash === 'string'));

export function planKey(rows) {
  return rows.map((r) => String(r.paymentHash).toLowerCase() || '!').sort().join(':');
}

/** A member of S at the re-send commit door (protocol 27): u8 seat index, then its public nonces (u16 k, k x 66 bytes). */
export const encodeNamedResendCommit = (seat, pubnonces) => Uint8Array.from([seat, ...encodeNamedCommitment(pubnonces)]);
// kanban #7485: a re-send signs one message, so every member holds ONE nonce pair - read off the length fields, before any point is decoded
export const NAMED_RESEND_MEMBER_BYTES = 1 + 2 + 66;
export function decodeNamedResendCommit(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length !== NAMED_RESEND_MEMBER_BYTES || bytes[1] !== 0 || bytes[2] !== 1) throw new Error('a re-send commit is a seat index and one nonce pair');
  return { seat: bytes[0], pubnonces: decodeNamedCommitment(bytes.subarray(1)) };
}
/** The list the re-send share door is asked over: u8 n, then per member u8 seat, u16 k and k public nonces - exactly S, ascending. */
export function encodeNamedResendList(members) {
  const parts = [Uint8Array.of(members.length), ...members.flatMap((m) => [Uint8Array.of(m.seat), encodeNamedCommitment(m.pubnonces)])];
  const out = new Uint8Array(parts.reduce((t, p) => t + p.length, 0)); let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
export function decodeNamedResendList(bytes, members = MOST_COMMITMENTS) {
  const out = []; let at = 1;
  const n = bytes[0];
  if (!(n <= members)) throw new Error(`a re-send list names at most ${members} members`);
  for (let i = 0; i < n; i++) {
    const seat = bytes[at]; const k = (bytes[at + 1] << 8) | bytes[at + 2];
    if (k !== 1) throw new Error('a member of that list commits to another number of nonces');
    const end = at + 3 + 66 * k;
    if (end > bytes.length) throw new Error('the re-send list ends early');
    out.push({ seat, pubnonces: decodeNamedCommitment(bytes.subarray(at + 1, end)) });
    at = end;
  }
  if (at !== bytes.length) throw new Error('the re-send list runs on');
  return out;
}
