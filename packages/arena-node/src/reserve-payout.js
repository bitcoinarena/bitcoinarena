// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE PAYOUT OF A PASSED FUNDING PROPOSAL FROM THE PROTOCOL RESERVES (§27A.9.3 "Payout"2026-10-17: "Accepted:
// the 5-of-7 LNURL payout you just wrote. Build that slice. No new fork.").
//
//   WHO SIGNS     the seven guardian seats of the federation that holds the reserves - its reserve key's DKG shares; any 5 of 7.
//                 The lowest-key guardian coordinates; the next takes over after 2 blocks of silence. The other seats do not sign:
//                 they check what they are told (a PAID record's preimage against the plan's invoice) and record it.
//   WHAT          one PAYOUT PLAN per proposal: the reserve outputs it spends (the coordinator's oldest first, no more than X plus
//                 fees needs), an invoice for exactly X sat from the proposal's LNURL, the lowest live gateway, the outgoing
//                 contract to that invoice (output 0) and one change output back to the reserve key (output 1). Every signer
//                 rebuilds it from its own records and refuses anything else. Two 5-of-7 signatures under the reserve key: the
//                 federation transaction's message (`settle`), and the invoice's consensus hash the gateway checks (`send`).
//   WHEN          that seat's own record has the vote decided passed; no payout record exists for the proposal; the federation's
//                 unspent reserves cover X plus the federation's and the gateway's fees.
//   STATES        PLANNED -> SENT (the transaction accepted) -> PAID (the preimage checked) | REFUNDED (the gateway did not pay: the
//                 expired contract spent back to the reserve key). SHORT: the reserves cannot cover it - nothing is paid, for good.
//                 One record per proposal on every seat; a second plan for a proposal is refused; a spent output is never planned again.
//                 Every write is one compare-and-set step along PAYOUT_NEXT (kanban #1156); a record from another seat is kept only signed
//                 by a guardian seat of the federation whose step it is, a SHORT only as this seat's reserves say it, a step past PLANNED
//                 only as the federation says it.
//                 A seat's own steps (kanban #1159): SUBMITTING and REFUNDING - the signed transaction or refund kept before it goes in, so
//                 a stop hands in the same one again; EXPIRED - no transaction PLAN_EXPIRY_BLOCKS after this seat first held the plan and every
//                 input unspent in the federation: its inputs are freed and the turn's guardian plans the next attempt (its own nonce).
//                 Only the turn's guardian opens a plan, by signed asks; a plan held goes on with any guardian, its window checked once.
//   NOT HERE      a re-try after a refund, a payout split over federations, giving up on an LNURL that stays silent.
//
// The transport is injected: `peers` are objects with commit / share (the seat's HTTP doors; direct calls in a test).
import { createPayoutStands, fundingPlanOf } from './reserve-payout-stands.js';
import { invoiceOfAnother, invoiceExpired, keepInvoice, keepInvoicesOfReserve, reservePayout } from './one-payout.js';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { schnorr } from './schnorr.js';
import { signShare340, aggregate340, nonceGenerate340, verifyShare340 } from '../../arena-protocol/src/frost-bip340.js';
import { sendableInvoiceMsat, lowestLiveGateway, sendPlanStands, proposedExpiration, payoutGateway, payoutDelta, gatewayUrlKey, verifyUrlRefusal, donationProofStands } from '../../arena-protocol/src/winnings-send.js';
import { GATEWAY_EPOCH_BLOCKS } from '../../arena-protocol/src/gateway-seats.js';
import { priceFrontCheckHeight } from '../../arena-protocol/src/price-front-cutover.js';
import { NETWORK_ID_REGTEST, NETWORK_ID_TESTNET4 } from '../../arena-protocol/src/genesis-ids.js';
import { GATEWAY_FEE_MAX_REFERENCE } from '../../arena-protocol/src/federation-record.js';
import { lnv2FeeMsat, largestPayoutMsat } from '../../arena-protocol/src/lock-settlement.js';
import { taggedHash, toHex, fromHex, sha256 } from '../../arena-protocol/src/hash.js';
import { lightningAddressEndpoint, payRequestStands, callbackFor, invoiceAnswersPayRequest } from '../../arena-protocol/src/lnurl-pay.js';
import { lnurlPublicFetch } from './public-fetch.js';
import { urlOfLnurl } from '../../arena-protocol/src/bech32.js';
import { decodeBolt11 } from '../../arena-protocol/src/bolt11.js';
import { moveSeedOf, moveSeedFor, moveIdOf } from './reserve-move.js';
import { leaderboardCap } from '../../arena-protocol/src/leaderboard-winners.js';
import { payeeOf } from './winnings-send.js';
import { winnersIdOf } from './leaderboard-freeze.js';
import { durably } from './store.js';
import { readJsonBounded } from './lnurl-read.js';
import { hostReach, hostOf, walletFetch } from './public-fetch.js';
import { commitmentPointsRefusal, commitmentListRefusal, MOST_COMMITMENTS } from './pool-wire.js';


/**
 * A LEADERBOARD PAYOUT'S MONEY: the inputs (reserve outputs) less their fees pay every winner's output and its fee; what is
 * left is the change back to the reserve key (largestPayoutMsat: it pays its own fee). `covers` false when the inputs fall short.
 */
export function leaderboardAmounts({ inputs, winners, fees }) {
  const total = inputs.reduce((t, x) => t + BigInt(x.amountMsat), 0n);
  const left = total - inputs.reduce((t, x) => t + lnv2FeeMsat(fees, BigInt(x.amountMsat)), 0n)
    - winners.reduce((t, w) => t + BigInt(w.msat) + lnv2FeeMsat(fees, BigInt(w.msat)), 0n);
  return { total, covers: left >= 0n, changeMsat: left > 0n ? largestPayoutMsat(fees, left) : 0n };
}

/**
 * THE PROPOSAL'S LNURL, ASKED AS THE WINNINGS SENDER ASKS AN ADDRESS (winnings-send.js): a Lightning address (LUD-16) or an LNURL
 * (LUD-01); the pay request (LUD-06), then the invoice for exactly `msat`, taken only when its amount and description hash stand.
 */
export function lnurlClient({ fetch: get, network = 'testnet4', timeoutMs = 15000, localHosts = [] } = {}) {
  // NEVER A HOST INSIDE THE SEAT'S NETWORK (kanban #2323, #2340, #2236, #1809, #1919): anyone may author a funding proposal (funding.js), and every
  // guardian seat fetches its LNURL and the callback - so each URL passes hostReach first (https on 443, no internal name, every resolved address
  // global), and the default fetcher is lnurlPublicFetch (a public name and resolved address checked in the connection's own lookup, redirects
  // checked hop by hop). `localHosts`: the operator's own "host[:port]" LNURL servers (ARENA_LNURL_LOCAL_HOSTS, server.js lnurlLocalHosts - the
  // devnet's http://127.0.0.1:<lnurl> payee), never a proposal author's pick, asked with the plain fetch.
  const locals = (localHosts || []).map((h) => String(h).toLowerCase());
  const isLocal = (u) => locals.includes(hostOf(u));
  const fetcher = get || ((u, o) => (isLocal(u) ? fetch(u, o) : lnurlPublicFetch(u, o)));
  const publicRefusal = async (u) => {
    if (isLocal(u)) return null;
    let reach; try { reach = await hostReach(u); } catch { reach = 'unresolved'; }
    return reach === 'internal' ? `${hostOf(u) || 'that URL'} is not a public HTTPS host, and a seat asks no host inside its own network for a proposal's LNURL` : null;
  };
  // read to at most LNURL_MAX_BYTES (kanban #1562): the proposal's LNURL is anyone's server
  const fetchJson = async (u) => readJsonBounded(await fetcher(u, { signal: AbortSignal.timeout(timeoutMs) }));
  const endpointOf = (address) => {
    if (/^lnurl1/i.test(String(address || ''))) { try { return { ok: true, url: urlOfLnurl(String(address).toLowerCase()) }; } catch (e) { return refuse(`that LNURL does not decode: ${e.message}`); } }
    const ep = lightningAddressEndpoint(address); return ep.ok ? { ok: true, url: ep.url } : refuse(ep.why);
  };
  async function payRequest(address, msat) {
    const ep = endpointOf(address);
    if (!ep.ok) return ep;
    const url = ep.url;
    const why = await publicRefusal(url);
    if (why) return refuse(why);
    let said; try { said = await fetchJson(url); } catch (e) { return refuse(`${url} did not answer: ${e.message}`, 503); }
    const pr = payRequestStands(said, msat);
    return pr.ok ? { ok: true, ...pr } : refuse(pr.why);
  }
  async function invoiceFor(address, msat) {
    const pr = await payRequest(address, msat);
    if (!pr.ok) return pr;
    const cb = callbackFor({ callback: pr.callback, amountMsat: msat });
    const why = await publicRefusal(cb);
    if (why) return refuse(`the LNURL's callback: ${why}`);
    let said; try { said = await fetchJson(cb); } catch (e) { return refuse(`the callback did not answer: ${e.message}`, 503); }
    const inv = invoiceAnswersPayRequest({ invoice: said && said.pr, amountMsat: msat, metadata: pr.metadata, network });
    if (!inv.ok) return refuse(inv.why);
    // kanban #4749: the LUD-21 verify URL the callback gave with it, if any - the plan carries it and every co-signer asks it (invoiceProof)
    const verify = said && typeof said.verify === 'string' && said.verify.length <= 2048 ? said.verify : null;
    return { ok: true, invoice: said.pr, paymentHash: toHex(inv.paymentHash), metadata: pr.metadata, ...(verify ? { verify } : {}) };
  }
  /**
   * THE ADDRESS'S OWN PROOF THAT IT ISSUED A PLAN'S INVOICE (kanban #4749, the #3828 rule for reserve payouts): signed by the address's node key
   * is no proof - on a shared or custodial node (LNbits, NWC make_invoice, a custodial wallet) every account's invoices carry that key and any
   * account mints one with the proposal's description hash, so one coordinating guardian seat paid a passed proposal's X sat to its own account
   * there. `verify` must be https on the LNURL endpoint's own host (verifyUrlRefusal), fetched here by this seat (no redirect, bounded, timed),
   * answering status OK, a `pr` byte-equal to the plan's invoice and the plan's payment hash (donationProofStands). { ok } or a refusal.
   */
  async function invoiceProof({ lnurl, verify, invoice, paymentHash }) {
    const ep = endpointOf(lnurl);
    if (!ep.ok) return ep;
    const bad = verifyUrlRefusal(verify, hostOf(ep.url));
    if (bad) return refuse(bad);
    const why = await publicRefusal(String(verify));
    if (why) return refuse(`the address's verify URL: ${why}`);
    let answer;
    try {
      const r = await fetcher(String(verify), { signal: AbortSignal.timeout(timeoutMs), redirect: 'error' });
      if (r && r.status >= 300 && r.status < 400) throw new Error(`it answered a redirect (${r.status}), and a proof is read on the address's own host only`);
      answer = await readJsonBounded(r);
    } catch (e) { return refuse(`the address's verify URL did not answer: ${e.message}`, 503); }
    const s = donationProofStands({ answer, invoice, paymentHash });
    return s.ok ? { ok: true } : refuse(s.why);
  }
  return { payRequest, invoiceFor, invoiceProof };
}

// SUBMITTING, REFUNDING and EXPIRED are this seat's own (kanban #1159): the signed transaction (or refund) kept before it is handed to the
// federation, and a plan that went nowhere in PLAN_EXPIRY_BLOCKS. No other seat is told them.
export const PAYOUT = Object.freeze({ PLANNED: 'PLANNED', SUBMITTING: 'SUBMITTING', SENT: 'SENT', REFUNDING: 'REFUNDING', PAID: 'PAID', REFUNDED: 'REFUNDED',
  SHORT: 'SHORT', CLAIMED: 'CLAIMED', EXPIRED: 'EXPIRED' });
/** The states a record from another seat may carry (kanban #1159): never a seat's own SUBMITTING, REFUNDING or EXPIRED. */
export const PAYOUT_SAID = Object.freeze([PAYOUT.PLANNED, PAYOUT.SENT, PAYOUT.PAID, PAYOUT.REFUNDED, PAYOUT.SHORT, PAYOUT.CLAIMED]);
/**
 * THE ONE TRANSITION TABLE (kanban #1156, #1159): from a state (NONE: no record yet) to the states it may go to, and no other. Every write
 * of a payout record is one compare-and-set step along it (`transition`); REFUNDED, SHORT and CLAIMED go nowhere, PAID only to CLAIMED (a
 * move). EXPIRED ends one attempt: the next attempt's PLANNED, or the expired plan's own transaction found landed after all.
 */
export const PAYOUT_NEXT = Object.freeze({
  NONE: [PAYOUT.PLANNED, PAYOUT.SENT, PAYOUT.PAID, PAYOUT.REFUNDED, PAYOUT.SHORT, PAYOUT.CLAIMED],
  [PAYOUT.PLANNED]: [PAYOUT.SUBMITTING, PAYOUT.SENT, PAYOUT.PAID, PAYOUT.REFUNDED, PAYOUT.CLAIMED, PAYOUT.EXPIRED],
  [PAYOUT.SUBMITTING]: [PAYOUT.SENT, PAYOUT.PAID, PAYOUT.REFUNDED, PAYOUT.CLAIMED, PAYOUT.EXPIRED],
  [PAYOUT.SENT]: [PAYOUT.REFUNDING, PAYOUT.PAID, PAYOUT.REFUNDED, PAYOUT.CLAIMED],
  [PAYOUT.REFUNDING]: [PAYOUT.REFUNDED, PAYOUT.PAID],
  [PAYOUT.PAID]: [PAYOUT.CLAIMED],
  [PAYOUT.EXPIRED]: [PAYOUT.PLANNED, PAYOUT.SENT, PAYOUT.PAID, PAYOUT.REFUNDED],
  [PAYOUT.REFUNDED]: [], [PAYOUT.SHORT]: [], [PAYOUT.CLAIMED]: [],
});
/**
 * THE STATES WRITTEN BEFORE SOMETHING LEAVES THIS SEAT (kanban #4948), on the disk before it does: PLANNED (the plan and its inputs) before a share of its
 * transaction, SUBMITTING and REFUNDING (the signed transaction) before the federation is handed it.
 */
const WRITE_AHEAD = new Set([PAYOUT.PLANNED, PAYOUT.SUBMITTING, PAYOUT.REFUNDING]);
/** A PLAN THAT WENT NOWHERE (kanban #1159): no transaction this many blocks after this seat first held it - its inputs are freed. */
export const PLAN_EXPIRY_BLOCKS = 12;
// kanban #8456: how long a reserve row is kept here before the guardians of another federation are taken to hold it too (a missed row is asked again within the hour)
export const STRAY_ROWS_MS = 24 * 3600 * 1000;
// kanban #8456: how long a plan this seat only heard holds a proposal for its federation (about three days), counted from the first such plan. Then the next
// federation that covers it pays
export const PAYER_WAIT_BLOCKS = 432;
/** A later epoch's gateway seating is read by a waiting payout this many blocks after it can be signed (the first block past the epoch, seatingEpochAt): the seats gather it every ten minutes (kanban #6968). */
export const SEATING_SETTLED_BLOCKS = 6;
const SEATING_SCAN_EPOCHS = 3700;   // about ten years, as winnings-send.js
/** A SIGNED ATTEMPT IS HANDED IN ONLY THIS MANY BLOCKS BEFORE ITS PLAN IS DUE TO EXPIRE (kanban #1229): after that the co-signers may have expired it. */
export const SUBMIT_CUTOFF_BLOCKS = 2;
/** NOT EXPIRED WHILE THE FEDERATION STANDS STILL (kanban #1354, audit 4 fixesA-5): a transaction handed in stays in the guardians' queue until a
 *  session decides it, so an attempt due to expire is expired only once the federation has run this many sessions after this seat first saw it
 *  due - and the federation's word is read again then. A stalled federation runs none: nothing expires, and no later attempt is signed while the
 *  first may still be taken (it paid twice: attempt 1 queued at a stalled federation, attempt 2 from other inputs). */
export const EXPIRE_AFTER_SESSIONS = 2;
export const canMove = (from, to) => (PAYOUT_NEXT[from || 'NONE'] || []).includes(to);
/** WHAT A PAYOUT RECORD'S SIGNATURE COVERS (kanban #1156): every field it carries, the seat that says it last. */
const RECORD_FIELDS = ['proposal', 'planId', 'federation', 'state', 'plan', 'txid', 'preimage', 'refundTxid', 'why', 'claimTxid', 'claimMsat', 'from'];
export const recordDigestOf = (rec) => taggedHash('ARENA/v1/ReservePayoutRecord', new TextEncoder().encode(JSON.stringify(RECORD_FIELDS.map((k) => (rec[k] === undefined ? null : rec[k])))));
export const TAKEOVER_BLOCKS = 2;
/** NO PLAN OF OURS IS LARGER THAN A TRANSACTION THE FEDERATION TAKES (kanban #7605): fedimint-core takes 50,000 bytes. An input is at least its outpoint (33)
 *  and its signature (64), an output at least its key (32) and an amount (1). A record over it is made up: refused when heard, before anything is read for it. */
export const TX_BYTES_MAX = 50000;
/** A HALTED or CLOSED federation is let go after this many blocks without one read that succeeded, and this many reads that failed (kanban #8594). */
export const GONE_BLOCKS = 144, GONE_READS = 3, GONE_GAP_BLOCKS = 12;
/** So many blocks after its contract's expiration a payout's transaction pays nobody any more: the gateway takes no contract that has run out (lnv2). An attempt
 *  the guardians stand behind holds its proposal until then, or until it can never land. */
export const RUN_OUT_BLOCKS = 24;
export const planFits = (plan) => { const n = (x) => (Array.isArray(x) ? x.length : 0); return n(plan.refunds) * 97 + n(plan.winners) * 33 <= TX_BYTES_MAX; };
/** What one pass reads for heard records: after this many reads the others wait for the next pass; of one record at most HEARD_OUTPUTS outputs a pass. */
export const HEARD_READS_PER_PASS = 128, HEARD_OUTPUTS = 64;
export const RESERVE_PAYOUT_SQL = `CREATE TABLE IF NOT EXISTS reserve_payouts (proposal TEXT PRIMARY KEY, plan_id TEXT, federation TEXT, state TEXT NOT NULL,
    plan TEXT, txid TEXT, preimage TEXT, refund_txid TEXT, why TEXT, updated_ms INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS reserve_payout_inputs (outpoint TEXT PRIMARY KEY, proposal TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS reserve_payout_signed (plan_id TEXT PRIMARY KEY, proposal TEXT NOT NULL, federation TEXT NOT NULL, attempt INTEGER NOT NULL, refunds TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS reserve_payout_gateways (proposal TEXT NOT NULL, attempt INTEGER NOT NULL, gateway_url TEXT NOT NULL, PRIMARY KEY (proposal, attempt, gateway_url));
  CREATE TABLE IF NOT EXISTS reserve_payout_checked (plan_hash TEXT PRIMARY KEY)`;   // kanban #4330 step 4

// (kanban #8594: the co-signers' word for an attempt is kept in reserve-payout-stands.js)
const refuse = (why, status = 422) => ({ ok: false, status, why });
const utf8 = (s) => new TextEncoder().encode(s);
const PLAN_KEYS = ['proposal', 'federation', 'reserveKey', 'lnurl', 'amountSats', 'invoiceMsat', 'contractMsat', 'changeMsat', 'refunds', 'invoice',
  'paymentHash', 'gatewayUrl', 'gatewayPk', 'expiration', 'nonce', 'kind', 'to', 'toKey', 'contractHex', 'decidableAt', 'seedTag'];
/** A plan's id: the tagged hash of its fields in one order - what a second plan for the same proposal is told apart by. A leaderboard
 *  plan's id names its winners list too (kanban #1153: `winnersId`, leaderboard-freeze.js winnersIdOf), so two lists are two plans. */
export const planIdOf = (plan) => toHex(taggedHash('ARENA/v1/ReservePayoutPlan', utf8(JSON.stringify([...PLAN_KEYS, ...(plan && plan.kind === 'leaderboard' ? ['winnersId'] : [])].map((k) => plan[k])))));
// ONE SPELLING of a plan, keys sorted: what a plan checked here is known by (kanban #7008)
const spelled = (plan) => JSON.stringify(plan, (k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((n) => [n, v[n]])) : v));
// A leaderboard plan's `winnersId` is its winners' and rounds' (kanban #7008); any other plan has no list
const listStands = (plan) => { if (!plan || plan.kind !== 'leaderboard') return true; try { return plan.winnersId === winnersIdOf(plan.proposal, plan.winners, plan.rounds); } catch { return false; } };
const LIST_NOT_ITS_ID = 'the plan\'s winners id is not its winners\' and rounds\'';
// What of a plan is signed (kanban #7008): two plans that agree in this are signed alike, whatever else either carries
const signedOf = (plan) => { try { return `${planIdOf(plan)}:${attemptOf(plan)}:${plan.kind === 'leaderboard' ? winnersIdOf(plan.proposal, plan.winners, plan.rounds) : ''}`; } catch { return null; } };
/** The transaction nonce, the proposal's own: every signer rebuilds the same transaction. 8 bytes, a federation transaction's
 *  nonce (kanban #326, measured 2026-10-22 on second-host seat 4: the 32-byte hash was refused, "--nonce is 8 bytes", so no move could start). */
export const payoutNonce = (proposalHex, kind = 'pay') => taggedHash('ARENA/v1/ReservePayoutNonce', utf8(`${kind}:${proposalHex}`)).subarray(0, 8);
/** A PLAN'S ATTEMPT (kanban #1159): 0 for the first plan of a proposal (no field: as before), n for the plan after n expired ones. */
export const attemptOf = (plan) => { const n = Number(plan && plan.attempt !== undefined ? plan.attempt : 0); return Number.isSafeInteger(n) && n >= 0 ? n : -1; };
/** The nonce of `kind` for that attempt: the first attempt's as before, a later one in its own `kind:attempt` domain - a new plan id. */
export const nonceOf = (proposalHex, attempt = 0, kind = 'pay') => payoutNonce(proposalHex, attempt > 0 ? `${kind}:${attempt}` : kind);
/** WHO MAY OPEN A PLAN AT A HEIGHT (kanban #1159): the guardian seat whose turn it is - each one for TAKEOVER_BLOCKS from `start`, in key order, round again. */
export const turnOf = (members, start, height) => (Number.isInteger(height) && Number.isInteger(start) && height >= start && members.length
  ? members[Math.floor((height - start) / TAKEOVER_BLOCKS) % members.length] : null);
const ASK_FIELDS = (a) => [a.ask, a.kind, a.planId, a.txid === undefined ? null : a.txid, a.list === undefined ? null : a.list, a.from];
/** WHAT A SIGNED ASK COVERS (kanban #1159): a commit or share asked of a guardian seat, by the guardian seat that asks it. */
export const askDigestOf = (a) => taggedHash('ARENA/v1/ReservePayoutAsk', new TextEncoder().encode(JSON.stringify(ASK_FIELDS(a))));
export const commitmentListOf = (commitments) => commitments.map((c) => `${c.id}:${toHex(c.hiding)}:${toHex(c.binding)}`).join('|');
const outpointOf = (s) => { const [txid, idx] = String(s).split(':'); return { txid: fromHex(txid), outIdx: BigInt(idx) }; };

/**
 * THE OUTGOING CONTRACT FOR AN INVOICE OF EXACTLY `invoiceMsat`: the smallest contract whose amount, less the gateway's own fee, is
 * that invoice (the rule sendPlanStands checks: sendableInvoiceMsat(contract) === invoice).
 */
export function contractForInvoice(invoiceMsat, fee) {
  const base = BigInt(fee && fee.baseMsat !== undefined ? fee.baseMsat : 0), ppm = BigInt(fee && fee.ppm !== undefined ? fee.ppm : 0);
  let c = invoiceMsat + base + (invoiceMsat * ppm + 999999n) / 1000000n;
  while (c > invoiceMsat && sendableInvoiceMsat(c - 1n, fee) >= invoiceMsat) c -= 1n;
  while (sendableInvoiceMsat(c, fee) < invoiceMsat) c += 1n;
  return c;
}

/**
 * THE MONEY OF A PLAN from a list of inputs (amounts in msat): the contract, its federation fee, and the change the rest buys back to
 * the reserve key (largestPayoutMsat: the change pays its own fee). `covers` false when the inputs do not reach contract + fee.
 */
export function payoutAmounts({ inputs, contractMsat, fees }) {
  const total = inputs.reduce((t, x) => t + BigInt(x.amountMsat), 0n);
  const contractFee = lnv2FeeMsat(fees, contractMsat);
  const rest = total - contractMsat - contractFee;
  return { total, contractFee, covers: rest >= 0n, changeMsat: rest > 0n ? largestPayoutMsat(fees, rest) : 0n };
}

/**
 * THE RESERVES A PAYMENT'S CAP IS READ AGAINST (§27A.9.5 rule 4), in sat: what is held now, with what this payment's own record took out of that put back. A plan marks
 * its inputs spent the moment it is written, so read without this a payment measures itself against reserves it has just set aside: measured on a devnet 2026-11-02, a
 * 20-sat payment from one 2 000-sat reserve output read "more than 10 % of the 0 sat reserves" on all seven seats once PLANNED, every seat refused it ("no passed
 * vote") and it stayed PLANNED. `own` is the payment's record, or nothing: PLANNED its inputs are still in the federation, SENT its change is already held again.
 */
export function heldBeforeOwnPayment(heldSats, own) {
  const held = BigInt(heldSats);
  // SUBMITTING is PLANNED until the federation says it took it, REFUNDING still SENT (kanban #1159)
  const before = own && (own.state === PAYOUT.PLANNED || own.state === PAYOUT.SUBMITTING), sent = own && (own.state === PAYOUT.SENT || own.state === PAYOUT.REFUNDING);
  if (!own || !own.plan || !(before || sent)) return held;
  const out = (own.plan.refunds || []).reduce((t, x) => t + BigInt(x.amountMsat), 0n) - (sent ? BigInt(own.plan.changeMsat || 0) : 0n);
  return held + out / 1000n;
}

/**
 * THE MOST A MOVE CAN CARRY, in whole sat: the largest invoice whose contract at the gateway's fee, and its federation fee, all the given
 * reserve outputs still cover (a drained federation's reserves move whole, less the fees).
 */
export function moveAmountSats(inputs, gwFee, fees) {
  const total = (inputs || []).reduce((t, x) => t + BigInt(x.amountMsat), 0n);
  let lo = 0n, hi = total / 1000n;
  const fits = (sat) => sat === 0n || payoutAmounts({ inputs, contractMsat: contractForInvoice(sat * 1000n, gwFee), fees }).covers;
  while (lo < hi) { const mid = (lo + hi + 1n) / 2n; if (fits(mid)) lo = mid; else hi = mid - 1n; }
  return lo;
}

/**
 * `db`; `me` this seat's node key (hex); `curve` and `random` for FROST; `passed()` -> [{ id, lnurl, amountSats, decidableAt }] the
 * proposals whose vote THIS seat decided passed; `guardians()` -> Map fedHex -> { members: [hex] sorted, key (33 bytes) or null,
 * signer { id, share } or null, needed, peers: [{ commit(body), share(body) }] }; `reserveRows(fedHex)` -> [{ outpoint, amountMsat,
 * verifiedMs }] under that federation's reserve key; `portOf(fedHex)`; `payRequest(lnurl, msat)` and `invoiceFor(lnurl, msat)` as
 * winnings-send.js; `network`; `keepRow(row)` a reserve row to keep (putDonationOutputs' shape); `broadcast(record)` to every seat.
 * `payeeFor(lnurl, msat)` -> { ok, payee } the node key of an invoice THIS seat fetched from the address for that amount (kanban #1154:
 * sendPlanStands takes a plan only when its invoice is signed by the same key); by default this seat's own `invoiceFor`, read by payeeOf.
 */
// `waiting()` -> [{ id, decidableAt }] every payment of a passed vote not cancelled, whatever holds it back now (kanban #6968); without it, `passed`.
// `leaderboards()` -> [{ id, federation (hex), amountSats, paymentHeight, decidableAt }] the leaderboard payouts whose vote passed here;
// `winners` the seat's winners book (leaderboard-freeze.js createWinnersBook, kanban #1153): its own frozen read of the season's SIGNED
// accounts, the list a plan carries checked against it, and that list persisted before this seat commits. A guardian peer's `winners(id)`
// is its GET /leaderboard-winners. With no book a leaderboard payout is never planned or signed.
const NO_WINNERS = { freeze: async () => ({ ok: false, why: 'this seat keeps no winners book' }), union: async () => ({ ok: false, why: 'this seat keeps no winners book' }),
  check: async () => ({ ok: false, status: 503, why: 'this seat keeps no winners book' }), plan: () => ({ ok: false, status: 503, why: 'this seat keeps no winners book' }) };
// `sign(digest)` this seat's node-key signature (BIP-340) over a 32-byte digest: every record it hands on is signed (kanban #1156); a seat
// without it hands on records nobody keeps. `keepRow` must keep a row once and throw on an outpoint kept with other fields: it runs inside
// the record's transition, and a throw undoes the whole step.
/**
 * RESERVES FOLLOW THE NETWORK THEY WERE PAID UNDER (§27A.8.5 RULED 2026-11-07, kanban #1336): "a reserve output carries the network_id it was paid
 * under, and guardian code releases it only for a proposal ratified by that network's census". A seat's funding votes are counted on its own
 * chain's census, so its payouts spend only rows whose round names this seat's network. `networkOfRound(roundHex)` -> the round's network id
 * (hex) or null. A row with no round (a payout's change, a move's claim: zero round id) was made by this network's own payout and stays; a row
 * whose round this seat cannot read is not spent - after a fork the ancestor's reserves are not the successor's to pay.
 *
 * UNREAD IS UNKNOWN, NOT FOREIGN (kanban #1409, audit 5 #1399): a seat holds the contracts of about half the rounds (those of its committees), but
 * it imports the verified reserve rows of all of them from its peers - so dropping every row whose round it cannot read made co-signers refuse
 * plans ("no unspent reserve output of this seat") and coordinators write a terminal SHORT though the federation held enough. Such a row is now
 * kept and marked `unknown: true`: this seat never picks it as a coordinator, takes it as a co-signer when the coordinator's plan names it (that
 * seat read its round), and never calls a payout SHORT while unknown rows could cover it. A row whose round names ANOTHER network is still dropped.
 */
export function reserveRowsOfNetwork(rows, networkHex, networkOfRound) {
  const want = String(networkHex || '').toLowerCase();
  if (!want) return [];
  const out = [];
  for (const r of rows || []) {
    const rid = String(r.roundId || '').toLowerCase();
    // kanban #3844 (audit #1489 r30-settle-1): a zero round id is this network's own change only when this seat derived the row itself (its own
    // payout record or verification). One a peer listed may be an ancestor network's output relabelled: at most `unknown`, never picked.
    if (!rid || /^0+$/.test(rid)) { out.push(r.peer ? { ...r, unknown: true } : r); continue; }
    let n = null; try { n = networkOfRound(rid); } catch { n = null; }
    if (typeof n !== 'string') out.push({ ...r, unknown: true });
    else if (n.toLowerCase() === want) out.push(r);
  }
  return out;
}

// A MOVE OF THE RESERVE IS HELD (kanban #6976): no guardian opens its plan or signs its transaction unless `movesOpen` (off unless a test
// network's seat sets ARENA_RESERVE_MOVES=1). A move whose transaction was accepted goes on to its end: paid, claimed or returned
export const MOVE_HELD = 'a move of the reserve waits: held by this release';

export function createReservePayouts({ db, me, curve, random, passed, guardians, reserveRows, portOf, payRequest, invoiceFor, network = 'testnet',
  keepRow = () => {}, broadcast = () => {}, log = () => {}, now = () => Date.now(), moves = () => [], waiting = null, leaderboards = () => [], winners: winnersBook = NO_WINNERS,
  sign: signNode = null, heightNow = () => null, payeeFor = null, sessionsOf = undefined, seatedGatewaysOf = null, feeMaxOf = null, invoiceProof = null, movesOpen = false,
  stopped = () => false }) {   // kanban #8594: `stopped(fed)` - that federation stands HALTED or CLOSED by a record or proof that counts here
  db.exec(RESERVE_PAYOUT_SQL);
  keepInvoicesOfReserve(db);   // kanban #7012
  // THE SEATED GATEWAYS A RESERVE PAYOUT OR MOVE GOES THROUGH (kanban #4330 step 4, ruling #4359; as winnings-send.js seatedFor): a payout whose
  // start height (startOf: the vote's decision, a move's drain) is at or above the 1.9.31 cut-over (#4066) goes only through a gateway seated for
  // the federation (`seatedGatewaysOf(fedHex, epoch)`, server.js), in the order H(tag || payout id || seated node), read first in that height's
  // epoch. Below the cut-over: the lowest live key, as before.
  const netId = network === 'regtest' ? NETWORK_ID_REGTEST : network === 'testnet4' ? NETWORK_ID_TESTNET4 : null;
  const goesSeated = (h) => { const gate = priceFrontCheckHeight(netId); return gate !== null && Number.isInteger(h) && h >= gate; };
  const epochOfStart = (h) => Math.floor(h / GATEWAY_EPOCH_BLOCKS) - 1;
  const payoutIdOf = (pid) => (/^(?:[0-9a-f]{2})+$/i.test(String(pid)) ? fromHex(String(pid)) : sha256(new TextEncoder().encode(String(pid))));
  // 2.0 (ruling #4413): a seated gateway's fees are judged by the federation record's gatewayFeeMax (`feeMaxOf(fedHex)`), else GATEWAY_FEE_MAX_REFERENCE
  const feeMaxAt = (fed) => { let f = null; try { f = typeof feeMaxOf === 'function' ? feeMaxOf(String(fed).toLowerCase()) : null; } catch { f = null; } const m = f || GATEWAY_FEE_MAX_REFERENCE; return { baseMsat: BigInt(m.baseMsat), ppm: BigInt(m.ppm) }; };
  /**
   * THE SEATING ONE PAYOUT GOES BY, AND ITS FAILED SEATS (kanban #6968; ruling #4471 on #4359 4-5, as winnings-send.js payoutSeating): read in the epoch of
   * its start height, and where that epoch seats nobody who can carry it - none seated, the seating not held, or every seat failed it there - in the
   * next epoch that does. Before, only the first was read: a payout decided in an epoch without a gateway was HELD for good. Failure is judged per
   * epoch: a gateway seated again later may carry it. A LATER EPOCH COUNTS FROM SEATING_SETTLED_BLOCKS after its seating can be signed, by the
   * chain's height: the seats gather a seating minutes apart, and one that has it already would open a plan the others refuse.
   * undefined below the cut-over; { seated: [], failed: [] } where no epoch so far has a gateway for it: HELD, asked again.
   */
  const payoutSeating = (pid, fed, h, listed, attempt) => {
    if (!goesSeated(h)) return undefined;
    const e0 = epochOfStart(h), tip = tipNow(), held = new Map();
    const last = Number.isInteger(tip) ? Math.min(e0 + SEATING_SCAN_EPOCHS, epochOfStart(tip - SEATING_SETTLED_BLOCKS)) : e0;
    const seatingOf = (e) => { if (!held.has(e)) { let s = null; try { s = typeof seatedGatewaysOf === 'function' ? seatedGatewaysOf(String(fed).toLowerCase(), e) : null; } catch { s = null; } if (s === undefined) unread = true; held.set(e, Array.isArray(s) ? s : []); } return held.get(e); };
    // AN EPOCH WHOSE GATEWAYS ARE NOT READ YET IS NOT ONE WITHOUT A GATEWAY (kanban #6978): a seat just restarted would go on to a later epoch and name
    // another gateway than the others, and never come back from it. It waits (HELD) until it has read them
    let unread = false; const HOLD = { seated: [], failed: [] };
    const went = [];   // { key, at }: the gateway of each earlier attempt and the epoch it went in
    const failedIn = (e) => { const keys = new Set(went.filter((x) => x.at === e).map((x) => x.key)); return seatingOf(e).filter((x) => x && keys.has(gatewayUrlKey(x.url))).map((x) => String(x.node).toLowerCase()); };
    let base = e0;
    for (const r of db.prepare('SELECT gateway_url FROM reserve_payout_gateways WHERE proposal = ? AND attempt < ? ORDER BY attempt, gateway_url').all(String(pid), Number(attempt))) {
      const key = gatewayUrlKey(r.gateway_url);
      for (let e = base; e <= Math.max(e0, last); e++) {
        const own = seatingOf(e).find((x) => x && gatewayUrlKey(x.url) === key); if (unread) return HOLD;
        if (own && !failedIn(e).includes(String(own.node).toLowerCase())) { base = e; break; }
      }
      went.push({ key, at: base });
    }
    // never an epoch before the one the last attempt went in: its gateway, on the list again, would be taken for ever and booked elsewhere
    for (let e = base; e <= Math.max(e0, last); e++) {
      const seated = seatingOf(e); if (unread) return HOLD; if (!seated.length) continue;
      const failed = failedIn(e);
      if (payoutGateway({ payoutId: payoutIdOf(pid), seated, listed: listed || [], failed, feeMax: feeMaxAt(fed) })) return { seated, failed };
    }
    return { seated: [], failed: [] };
  };
  const gatewayOf = (pid, fed, h, listed, attempt) => {
    const by = payoutSeating(pid, fed, h, listed, attempt);
    return by === undefined ? lowestLiveGateway(listed || []) : payoutGateway({ payoutId: payoutIdOf(pid), seated: by.seated, listed: listed || [], failed: by.failed, feeMax: feeMaxAt(fed) });
  };
  // `sessionsOf(fedHex)`: { session } - the federation's session count as this seat last read it (server.js: the halts book); null when unread.
  // Not given (the tests before #1354): no session wait. The session first read when an attempt was due, per proposal and attempt, in memory -
  // a restart reads it again, which only waits longer.
  const dueAtSession = new Map();
  function sessionsPassed(pid, plan) {
    if (sessionsOf === undefined) return { ok: true };
    let s = null; try { s = sessionsOf(plan.federation); } catch { s = null; }
    const n = s && Number.isInteger(s.session) ? s.session : null;
    if (n === null) return { ok: false, why: 'the federation\'s session count is not read: an attempt is expired only after the federation ran sessions' };
    // THE COUNT STARTS AT A READING MADE AFTER THE ATTEMPT FELL DUE (kanban #4307, audit #4138 q93-longrun-settle-1): the first reading seen
    // once due may be old (the halts book is read every 10 min, and from its file after a restart): a stalled federation at session 45 read
    // as 40 expired attempt 1 at the next read (45 >= 40 + 2) though it ran no session after the hand-in, and once it took attempt 1 the
    // seats waited on attempt 2 for good. The reading at due time is only a marker; the count starts at the first reading that differs from it
    const key = `${pid}:${attemptOf(plan)}`;
    if (!dueAtSession.has(key)) dueAtSession.set(key, { first: n, from: null });
    const due = dueAtSession.get(key);
    if (due.from === null && n !== due.first) due.from = n;
    const from = due.from;
    if (from !== null && n >= from + EXPIRE_AFTER_SESSIONS) return { ok: true, from, at: n };
    return { ok: false, why: `due to expire at session ${from === null ? `after ${due.first} (no newer reading yet)` : from}: waits until the federation ran ${EXPIRE_AFTER_SESSIONS} sessions (now ${n}) - a transaction it holds is decided first` };
  }
  const ownPayee = payeeFor || (async (lnurl, msat) => {
    const inv = await invoiceFor(lnurl, msat);
    if (!inv || !inv.ok) return inv || refuse('no answer', 503);
    try { return { ok: true, payee: payeeOf(inv.invoice) }; } catch (e) { return refuse(`the address's own invoice names no payee: ${e.message}`); }
  });
  // A MOVE'S CLAIM (the drained-federation move): the destination's claim transaction and what it put under its reserve key
  for (const col of ['claim_txid', 'claim_msat']) if (!db.prepare('PRAGMA table_info(reserve_payouts)').all().some((c) => c.name === col)) db.exec(`ALTER TABLE reserve_payouts ADD COLUMN ${col} TEXT`);
  // kanban #1159: the height this seat first held the plan at, its attempt, and the signed transaction / refund kept before it is handed in
  for (const [col, type] of [['planned_at', 'INTEGER'], ['attempt', 'INTEGER'], ['submit_sig', 'TEXT'], ['refund_sig', 'TEXT']])
    if (!db.prepare('PRAGMA table_info(reserve_payouts)').all().some((c) => c.name === col)) db.exec(`ALTER TABLE reserve_payouts ADD COLUMN ${col} ${type}`);
  // kanban #1663: a store from before the fix may hold the inputs of a SUBMITTING attempt it expired at its cutoff - freed at open
  db.prepare(`DELETE FROM reserve_payout_inputs WHERE proposal IN (SELECT proposal FROM reserve_payouts WHERE state = 'EXPIRED')`).run();
  // kanban #7605: a signed attempt with its whole plan, so that its transaction is known when it lands late; `dead_by`: the other payout's transaction this
  // seat saw in the federation on one of its inputs. An attempt signed before this column has its plan only where it is still the kept one
  for (const col of ['plan', 'dead_by']) if (!db.prepare('PRAGMA table_info(reserve_payout_signed)').all().some((c) => c.name === col)) db.exec(`ALTER TABLE reserve_payout_signed ADD COLUMN ${col} TEXT`);
  db.exec('UPDATE reserve_payout_signed SET plan = (SELECT r.plan FROM reserve_payouts r WHERE r.plan_id = reserve_payout_signed.plan_id) WHERE plan IS NULL');
  // A MOVE ONCE CALLED FOR STAYS KNOWN: planned, its inputs count as spent and the drained federation's unspent reserves read 0, so the
  // records no longer list it - and its signing, sending and claiming must go on
  const knownMoves = new Map();
  // ...AND AFTER A RESTART (kanban #2095): knownMoves is memory only, and a seat holding the move PLANNED (its inputs in
  // reserve_payout_inputs) or further lists it no more - so the move is read back from this seat's own record of it. That row was
  // written only after this seat checked the plan against the move its records called for (commit, or learn's late check), so its
  // drained federation, destination, key and drain height are the ones that check saw
  const HELD = ['PLANNED', 'SUBMITTING', 'SENT', 'REFUNDING', 'PAID'];
  const heldMoveOf = (id) => {
    const r = db.prepare(`SELECT plan FROM reserve_payouts WHERE proposal = ? AND state IN (${HELD.map(() => '?').join(', ')})`).get(id, ...HELD);
    let p = null; try { p = r && r.plan ? JSON.parse(r.plan) : null; } catch { p = null; }
    if (!p || p.kind !== 'move' || p.proposal !== id) return null;
    return { id, from: p.federation, to: p.to, toKey: String(p.toKey).toLowerCase(), fromKey: String(p.reserveKey).toLowerCase(), decidableAt: Number(p.decidableAt) || 0 };
  };
  // THE MOVE UNDER WAY FOR A LISTED ONE (kanban #2435): the lowest sequence of its (X, destination) whose record here is not finished -
  // REFUNDED, SHORT or CLAIMED end a move, and reserves X still holds (the refund's return, an output that came later) move under the next
  // sequence. PAID is not finished: its claim comes first. Every seat derives the same from the records it keeps (they go round).
  const FINISHED_MOVE = new Set(['REFUNDED', 'SHORT', 'CLAIMED']);
  const currentMove = (m) => {
    for (let n = 0; ; n++) {
      const id = n ? moveIdOf(m.from, m.to, n) : m.id;
      const r = db.prepare('SELECT state FROM reserve_payouts WHERE proposal = ?').get(id);
      if (!r || !FINISHED_MOVE.has(r.state)) return n ? { ...m, id, seq: n } : m;
    }
  };
  const moveOf = (id) => {
    for (const x of moves() || []) { const c = currentMove(x); if (x.id === id || c.id === id) { const m = x.id === id ? x : c; knownMoves.set(id, m); return m; } }
    if (knownMoves.has(id)) return knownMoves.get(id);
    const h = heldMoveOf(id); if (h) knownMoves.set(id, h);   // kanban #2095: after a restart, from this seat's own row
    return h;
  };
  const fedOf = (kind, plan) => (kind === 'claim' ? plan.to : plan.federation);
  const keyOfKind = (kind, plan) => (kind === 'claim' ? plan.toKey : plan.reserveKey);
  // `${planId}:${kind}:${asker}` -> [{ message, hiding, binding, commitment, list, share }]: a nonce pair signs ONE list, once; a coordinator taking
  // over opens a new session, and gets a fresh pair - a used pair is never offered again (FROST: one nonce pair, one signature)
  const pairs = new Map();
  // kanban #1893, #1932: the pairs of one plan and kind are kept per guardian seat that asked them (askStands' from; this seat's own: me)
  const pairKey = (planId, kind, asker) => `${planId}:${kind}:${String(asker)}`;
  const rowOf = (pid) => db.prepare('SELECT * FROM reserve_payouts WHERE proposal = ?').get(pid) || null;
  const planOfRow = (r) => (r && r.plan ? JSON.parse(r.plan) : null);
  const spentBy = (outpoint) => { const r = db.prepare('SELECT proposal FROM reserve_payout_inputs WHERE outpoint = ?').get(outpoint); return r ? r.proposal : null; };
  const NOT_ITS_INVOICE = 'the plan\'s invoice belongs to another payout here: it needs one of its own';
  const notItsInvoice = (plan) => invoiceOfAnother(db, plan.paymentHash, reservePayout(plan.proposal));   // kanban #7012
  /**
   * THE ONE WRITE OF A PAYOUT RECORD (kanban #1156): `from` -> `to` along PAYOUT_NEXT, compare-and-set - the row must still be in `from`
   * (none for a new record) or nothing is written. In the same database step: `fields` (column names), the plan's inputs marked spent
   * (`plan`; an input another payout holds undoes the step) and the derived reserve rows (`rows`, keepRow). All of it or none of it.
   */
  const COLS = ['plan_id', 'federation', 'plan', 'txid', 'preimage', 'refund_txid', 'why', 'claim_txid', 'claim_msat', 'planned_at', 'attempt', 'submit_sig', 'refund_sig'];
  // `release`: the inputs this proposal held are freed first (kanban #1159: an expired plan, or the plan that replaces it)
  // `overShort` (kanban #2543): a SHORT that was only said, replaced by the payment record the federation confirms (learn)
  // `heard` (kanban #7012): a plan this seat neither checked nor found in the federation - its invoice is not kept as that payout's
  // `landed` (kanban #7605): the plan whose transaction (`fields.txid` or the row's) THIS seat saw in the federation. Its inputs are this payout's, also one a
  // payout that has no transaction yet had planned with, and no signed attempt of another payout over one of them can land any more
  function transition(pid, from, to, fields = {}, { plan = null, rows = [], release = false, overShort = false, heard = false, durable = true, landed = null } = {}) {
    if (!canMove(from, to) && !(overShort && from === PAYOUT.SHORT && SHORT_OVERRIDDEN_BY.has(to))) return refuse(`a payout does not go from ${from || 'no record'} to ${to}`, 409);
    const set = Object.fromEntries(Object.entries(fields).filter(([k, v]) => COLS.includes(k) && v !== undefined));
    const step = () => {
      db.exec('SAVEPOINT reserve_payout_step');
      try {
        // READ AGAIN WHERE THE PLAN IS WRITTEN (kanban #6425): its check waits on the federation and the payee's server, and a share may have gone out meanwhile
        if (to === PAYOUT.PLANNED && set.plan) { const c = signedConflict(JSON.parse(set.plan)); if (c) throw new Error(c.why); }
        if (!from) {
          const r = { ...Object.fromEntries(COLS.map((c) => [c, null])), ...set, proposal: pid, state: to, updated_ms: now() };
          const c = db.prepare(`INSERT OR IGNORE INTO reserve_payouts (proposal, plan_id, federation, state, plan, txid, preimage, refund_txid, why, updated_ms, claim_txid, claim_msat,
            planned_at, attempt, submit_sig, refund_sig)
            VALUES (@proposal, @plan_id, @federation, @state, @plan, @txid, @preimage, @refund_txid, @why, @updated_ms, @claim_txid, @claim_msat, @planned_at, @attempt, @submit_sig, @refund_sig)`).run(r);
          if (c.changes !== 1) throw new Error(`a record of that payout is kept already: not ${to} from nothing`);
        } else {
          const keys = Object.keys(set);
          const c = db.prepare(`UPDATE reserve_payouts SET state = @state, updated_ms = @updated_ms${keys.map((k) => `, ${k} = @${k}`).join('')} WHERE proposal = @proposal AND state = @from`)
            .run({ ...set, state: to, updated_ms: now(), proposal: pid, from });
          if (c.changes !== 1) throw new Error(`that payout is no longer ${from} here: not moved to ${to}`);
        }
        const planned = set.plan || (from && to !== PAYOUT.EXPIRED ? (rowOf(pid) || {}).plan : null), hash = planned && !heard ? JSON.parse(planned).paymentHash : null;
        if (hash) {
          if (to === PAYOUT.PLANNED && invoiceOfAnother(db, hash, reservePayout(pid))) throw new Error(NOT_ITS_INVOICE);
          keepInvoice(db, hash, reservePayout(pid));
        }
        if (release) db.prepare('DELETE FROM reserve_payout_inputs WHERE proposal = ?').run(pid);
        if (landed) tookInputs(pid, landed, String((rowOf(pid) || {}).txid || ''));
        if (plan) for (const x of plan.refunds || []) {
          const sb = spentBy(x.outpoint);
          if (sb && sb !== pid) throw new Error(`${String(x.outpoint).slice(0, 16)}… is spent by another payout`);
          db.prepare('INSERT OR IGNORE INTO reserve_payout_inputs (outpoint, proposal) VALUES (?, ?)').run(x.outpoint, pid);
        }
        for (const row of rows) keepRow(row);
        db.exec('RELEASE reserve_payout_step');
        return { ok: true, state: to };
      } catch (e) {
        db.exec('ROLLBACK TO reserve_payout_step'); db.exec('RELEASE reserve_payout_step');
        return refuse(e.message, 409);
      }
    };
    try { return durable && WRITE_AHEAD.has(to) ? durably(db, step) : step(); } catch (e) { return refuse(`that payout is not moved to ${to}, the store refused it: ${e.message}`, 503); }
  }
  // kanban #7605 (inside a transition's step): `plan`'s transaction `txid` is in the federation, so its inputs went there and nowhere else
  function tookInputs(pid, plan, txid) {
    for (const x of plan.refunds || []) {
      const sb = spentBy(x.outpoint), holder = sb && sb !== pid ? rowOf(sb) : null;
      if (saidPaidOnly(holder, x.outpoint, txid)) { neverPaid(holder, txid); continue; }
      if (holder && (holder.state === PAYOUT.PLANNED || holder.state === PAYOUT.SUBMITTING)) db.prepare('UPDATE reserve_payout_inputs SET proposal = ? WHERE outpoint = ?').run(pid, x.outpoint);
    }
    for (const a of othersOver(pid, plan)) db.prepare('UPDATE reserve_payout_signed SET dead_by = ? WHERE plan_id = ? AND dead_by IS NULL').run(txid, a.plan_id);
  }
  // PAID IN WORDS ONLY (kanban #7605, #7756): a tree before "accepted is not landed" booked a leaderboard payout PAID when one guardian had queued it. An output is
  // spent once, and this seat saw `txid` spend this one: the other transaction never landed, its winners are still to be paid
  const saidPaidOnly = (o, outpoint, txid) => !!(o && o.state === PAYOUT.PAID && o.txid && o.txid !== txid && (planOfRow(o) || {}).kind === 'leaderboard' && planOfRow(o).refunds.some((x) => x.outpoint === outpoint));
  // it goes back to EXPIRED for a next attempt, inside the landed payout's own step. Its change was booked as a reserve output nobody holds: no plan may take it.
  // Its winners' rows name outputs that never were and go in the same step (GET /donations served a winner the prize twice after the next attempt). Another seat's
  // PAID of that transaction brings none back: a heard PAID writes rows only once the federation shows an output of it (federationSays)
  function neverPaid(o, txid) {
    const plan = planOfRow(o), made = `${o.txid}:${plan.winners.length}`;
    db.prepare('UPDATE reserve_payouts SET state = ?, txid = NULL, submit_sig = NULL, why = ?, updated_ms = ? WHERE proposal = ?')
      .run(PAYOUT.EXPIRED, `booked paid, and another payout's transaction (${txid.slice(0, 16)}) took its input in the federation: it was never paid`, now(), o.proposal);
    db.prepare('DELETE FROM reserve_payout_inputs WHERE proposal = ?').run(o.proposal);
    db.prepare('INSERT OR REPLACE INTO reserve_payout_inputs (outpoint, proposal) VALUES (?, ?)').run(made, `never:${o.txid}`);
    const drop = db.prepare('DELETE FROM donation_outputs WHERE outpoint = ? AND contract_id = ?');
    plan.winners.forEach((_, i) => drop.run(`${o.txid}:${i}`, `leaderboard:${o.proposal}:${i}`));
    for (const a of db.prepare('SELECT plan_id, refunds FROM reserve_payout_signed WHERE dead_by IS NULL').all())
      if (JSON.parse(a.refunds).some((x) => x.outpoint === made)) db.prepare('UPDATE reserve_payout_signed SET dead_by = ? WHERE plan_id = ?').run(txid, a.plan_id);
    log(`[payout] ${o.proposal.slice(0, 16)}: EXPIRED - it was booked PAID (tx ${o.txid.slice(0, 16)}) and never landed; it is paid by the next attempt`);
  }
  // the signed attempts of other payouts that need one of `plan`'s inputs and are not known dead
  const othersOver = (pid, plan) => { const ins = new Set((plan.refunds || []).map((x) => x.outpoint));
    return db.prepare('SELECT plan_id, refunds FROM reserve_payout_signed WHERE proposal <> ? AND federation = ? AND dead_by IS NULL').all(String(pid), String(plan.federation))
      .filter((a) => JSON.parse(a.refunds).some((x) => ins.has(x.outpoint))); };
  /** What a step said, kept on the record without moving it (only while it is still in `state`). */
  const note = (pid, state, why) => db.prepare('UPDATE reserve_payouts SET why = ?, updated_ms = ? WHERE proposal = ? AND state = ?').run(why, now(), pid, state);
  // A RECORD HANDED ON, signed by this seat's node key (kanban #1156): the record the others keep, and who said it
  const signed = (rec) => { const r = { ...rec, from: me }; return signNode ? { ...r, sig: toHex(signNode(recordDigestOf(r))) } : r; };
  const say = (rec) => broadcast(signed(rec));
  // THE STATES A PASS LEAVES ALONE, and the fields a new attempt starts from (kanban #1159)
  const DONE = new Set([PAYOUT.PAID, PAYOUT.SHORT, PAYOUT.REFUNDED, PAYOUT.CLAIMED]);
  // THE PAYMENT RECORDS A SAID SHORTFALL GIVES WAY TO (kanban #2543): a transaction the federation took is what happened
  const SHORT_OVERRIDDEN_BY = new Set([PAYOUT.SENT, PAYOUT.PAID, PAYOUT.REFUNDED]);
  const FRESH = { txid: null, preimage: null, refund_txid: null, submit_sig: null, refund_sig: null, why: null, claim_txid: null, claim_msat: null };
  // THIS SEAT'S CHAIN HEIGHT (kanban #1159): what `heightNow` says, else the height its last pass ran at
  let lastHeight = null;
  let roundRan = false;   // kanban #6968: a pass at a known height with the guardian seats read - before it, what waits is not known here
  const tipNow = () => { let h = null; try { h = Number(heightNow()); } catch { h = null; } return Number.isInteger(h) && h > 0 ? h : lastHeight; };
  // `withUnknown` (kanban #1409): also the rows whose round this seat cannot read - a co-signer's check and the "could they cover it" test; a
  // coordinator picks from the rows it knows only
  const unspent = (fed, alsoBy = null, withUnknown = false) => (reserveRows(fed) || []).filter((r) => { if (r.unknown && !withUnknown) return false; const s = spentBy(r.outpoint); return !s || (alsoBy && s === alsoBy); })
    .sort((a, b) => (a.verifiedMs - b.verifiedMs) || (a.outpoint < b.outpoint ? -1 : 1));
  const unknownHeld = (fed) => unspent(fed, null, true).filter((r) => r.unknown);
  // ANOTHER PAYOUT IN FLIGHT HOLDS PART OF THE RESERVES (kanban #2333): a plan marks its WHOLE inputs spent while it waits for its signatures,
  // so unspent() leaves out far more than it will pay - its change comes back. A read that finds the reserves short while another payout of the
  // federation is PLANNED, SUBMITTING, SENT or REFUNDING is no shortfall: SHORT is terminal and broadcast, so it is not decided this pass, and
  // asked again once that payout landed or expired. The proposals whose in-flight records hold reserve rows of `fed`, other than `pid`
  const IN_FLIGHT = new Set([PAYOUT.PLANNED, PAYOUT.SUBMITTING, PAYOUT.SENT, PAYOUT.REFUNDING]);
  const othersInFlight = (fed, pid) => { const ids = new Set();
    for (const r of reserveRows(fed) || []) { const s = spentBy(r.outpoint); if (!s || s === pid || ids.has(s)) continue; const o = rowOf(s); if (o && IN_FLIGHT.has(o.state)) ids.add(s); }
    return [...ids]; };
  const inFlightWhy = (ids) => `another payout of that federation is in flight (${ids.map((x) => String(x).slice(0, 16)).join(', ')}) and holds its inputs`;
  const recordResent = new Set();
  const recordOf = (r) => ({ proposal: r.proposal, planId: r.plan_id, federation: r.federation, state: r.state, plan: planOfRow(r), txid: r.txid,
    preimage: r.preimage, refundTxid: r.refund_txid, why: r.why, claimTxid: r.claim_txid || null, claimMsat: r.claim_msat || null });
  // THE MOVE'S NEW RESERVE OUTPUT in the destination: its claim transaction's output 0, under the destination's reserve key
  const claimRowOf = (plan, txid, msat) => ({ outpoint: { txid: fromHex(txid), outIdx: 0n }, entryId: fromHex(plan.proposal), roundId: new Uint8Array(32),
    federationId: fromHex(plan.to), recipientPk: fromHex(plan.toKey), amountMsat: BigInt(msat), contractId: `move-claim:${plan.proposal}`, senderOnContract: false,
    item: `reserves moved from ${String(plan.federation).slice(0, 8)}` });
  const payoutsOf = (pr) => {
    const p = planOfRow(pr);
    // A LEADERBOARD PAYOUT: one payout contract per winner, to its identity's refund key, then the change
    if (p.kind === 'leaderboard') {
      const outs = p.winners.map((w) => ({ payoutPk: fromHex(w.payoutPk), msat: BigInt(w.msat) }));
      if (BigInt(p.changeMsat) > 0n) outs.push({ payoutPk: fromHex(p.reserveKey), msat: BigInt(p.changeMsat) });
      return outs;
    }
    const outs = [{ payoutPk: fromHex(p.reserveKey), msat: BigInt(p.contractMsat), sent: { paymentHash: p.paymentHash, gatewayPk: p.gatewayPk, expiration: BigInt(p.expiration) } }];
    if (BigInt(p.changeMsat) > 0n) outs.push({ payoutPk: fromHex(p.reserveKey), msat: BigInt(p.changeMsat) });
    return outs;
  };
  const changeRowOf = (plan, txid) => ({ outpoint: { txid: fromHex(txid), outIdx: plan.kind === 'leaderboard' ? BigInt(plan.winners.length) : 1n }, entryId: fromHex(plan.proposal), roundId: new Uint8Array(32),
    federationId: fromHex(plan.federation), recipientPk: fromHex(plan.reserveKey), amountMsat: BigInt(plan.changeMsat), contractId: `payout-change:${plan.proposal}`,
    senderOnContract: false, item: 'payout change' });

  // A WINNER'S OUTPUT, kept as a row under its key (GET /donations?key= serves it): its page collects it as a zap
  const winnerRowsOf = (plan, txid) => plan.winners.map((w, i) => ({ outpoint: { txid: fromHex(txid), outIdx: BigInt(i) }, entryId: fromHex(plan.proposal), roundId: new Uint8Array(32),
    federationId: fromHex(plan.federation), recipientPk: fromHex(w.payoutPk), amountMsat: BigInt(w.msat), contractId: `leaderboard:${plan.proposal}:${i}`,
    senderOnContract: false, item: 'leaderboard payout' }));
  // WHAT THE FEDERATION IS ASKED TO SIGN, rebuilt here from the plan: the transaction (`tx`), the gateway's auth (`auth`), or the
  // refund of an expired contract back to the reserve key (`refund`)
  async function messageFor(kind, plan, extra = {}) {
    if (kind === 'claim') {
      const to = await portOf(plan.to);
      if (!to) return null;
      const c = await to.claimIncoming({ contractHex: plan.contractHex, seed: moveSeedFor(plan), payoutPk: fromHex(plan.toKey), nonce: nonceOf(plan.proposal, attemptOf(plan), 'claim'), waitS: 30 });
      if (!c || !c.funded || !c.commitment || String(c.commitment.claim_pk).toLowerCase() !== String(plan.toKey).toLowerCase()) return null;
      return c.message ? fromHex(c.message) : null;
    }
    const port = await portOf(plan.federation);
    if (!port) return null;
    const key = fromHex(plan.reserveKey);
    if (kind === 'tx') {
      const tx = await port.settle({ claimPk: key, claims: [], refunds: plan.refunds.map((x) => ({ outpoint: outpointOf(x.outpoint), amountMsat: BigInt(x.amountMsat) })),
        payouts: payoutsOf({ plan: JSON.stringify(plan) }), nonce: fromHex(plan.nonce) });
      return tx && tx.message ? fromHex(tx.message) : null;
    }
    if (kind === 'auth') {
      if (!extra.txid) return null;
      const s = await port.send({ gateway: plan.gatewayUrl, outpoint: { txid: fromHex(extra.txid), outIdx: 0n }, paymentHash: plan.paymentHash, amountMsat: BigInt(plan.contractMsat),
        expiration: BigInt(plan.expiration), claimPk: plan.gatewayPk, refundPk: key, invoice: plan.invoice });
      return s && s.message ? s.message : null;
    }
    if (kind === 'refund') {
      if (!extra.txid) return null;
      const fees = await port.fees();
      const tx = await port.settle({ claimPk: key, claims: [], refunds: [{ outpoint: { txid: fromHex(extra.txid), outIdx: 0n }, amountMsat: BigInt(plan.contractMsat) }],
        payouts: [{ payoutPk: key, msat: largestPayoutMsat(fees, BigInt(plan.contractMsat)) }], nonce: nonceOf(plan.proposal, attemptOf(plan), 'refund') });
      return tx && tx.message ? fromHex(tx.message) : null;
    }
    return null;
  }

  /**
   * DOES A PLAN STAND HERE - a signer's own rebuild: the vote passed in its own record, its own key and share of that federation, no
   * other plan for the proposal, every input one of its own unspent reserve outputs at that amount, no more inputs than X plus fees
   * needs, the contract for exactly X sat at the lowest live gateway's fee, the change, the invoice (amount and description hash).
   */
  // `late`: a record past PLANNED (the federation accepted it, five signers agreed) - its structure is checked, not the invoice's
  // window, which has moved on since
  // A LATER ATTEMPT over a plan that expired here (kanban #1159): the one way a second plan of a proposal is taken
  // the gateway each attempt of a payout named, as this seat checked it (kanban #4330 step 4): a later attempt never goes back to its seat
  const noteGateway = (plan) => { try { db.prepare('INSERT OR IGNORE INTO reserve_payout_gateways (proposal, attempt, gateway_url) VALUES (?, ?, ?)').run(String(plan.proposal), attemptOf(plan), String(plan.gatewayUrl)); } catch { /* kept best-effort */ } };
  // THE PLANS THIS SEAT CHECKED IN FULL (kanban #7008): a kept plan that is not among them - told while this seat held no share, or kept before this table -
  // is checked like a first one before its transaction is signed
  const markOf = (plan) => toHex(sha256(utf8(spelled(plan))));
  const checkedHere = (plan) => !!db.prepare('SELECT 1 FROM reserve_payout_checked WHERE plan_hash = ?').get(markOf(plan));
  const markChecked = (plan) => db.prepare('INSERT OR IGNORE INTO reserve_payout_checked (plan_hash) VALUES (?)').run(markOf(plan));
  const laterAttempt = (had, plan) => had.state === PAYOUT.EXPIRED && attemptOf(plan) > attemptOf(planOfRow(had));
  // COULD THAT FEDERATION STILL PAY IT (kanban #8456), from this seat's own rows alone, so also of one it cannot read now: false only when all its reserve
  // rows together - unknown ones and those an unfinished payout holds too - are under the amount. No key here: not known, so it could
  const couldPay = (fed, g, v) => !g.key || (reserveRows(fed) || []).reduce((t, x) => { const s = spentBy(x.outpoint);
    return s && s !== v.id && !IN_FLIGHT.has((rowOf(s) || {}).state) ? t : t + BigInt(x.amountMsat); }, 0n) >= BigInt(v.amountSats) * 1000n;
  // THE FEDERATION A PROPOSAL IS BOUND TO (kanban #8456), or null: the one whose transaction of it this seat signed, else the one of the plan kept here. An
  // expired plan's transaction may have its signatures and land late, and only that federation's signers are held to its inputs (signedConflict): another
  // federation pays only once this one cannot (couldPay: an input of every attempt went to another payout), left the guardian seats, or the plan is a stray
  const strayOf = (plan) => `stray:${markOf(plan)}`;   // in reserve_payout_checked, never under the plain hash, which lets a plan be signed (kanban #7008)
  // the first plan of a federation this seat only heard for a proposal: `bound:<proposal>:<federation>:<height>:<ms>`, kept beside the strays. Later ones of it
  // do not begin the wait anew. ms 0: heard at a time not kept
  const firstHeard = (pid, fed) => { const k = `bound:${pid}:${fed}:`, x = db.prepare('SELECT plan_hash FROM reserve_payout_checked WHERE substr(plan_hash, 1, ?) = ?').get(k.length, k);
    if (!x) return null; const [h, ms] = x.plan_hash.slice(k.length).split(':').map(Number); return { h, ms }; };
  const noteHeard = (plan, ms) => { const h = tipNow(); if (Number.isInteger(h) && !firstHeard(plan.proposal, plan.federation))
    db.prepare('INSERT OR IGNORE INTO reserve_payout_checked (plan_hash) VALUES (?)').run(`bound:${plan.proposal}:${plan.federation}:${h}:${ms}`); };
  const funding = (plan) => !!plan && plan.kind !== 'move' && plan.kind !== 'leaderboard';
  const waitPast = (plan) => { const x = funding(plan) && !checkedHere(plan) ? firstHeard(plan.proposal, plan.federation) : null, h = tipNow(); return !!x && Number.isInteger(h) && h >= x.h + PAYER_WAIT_BLOCKS; };
  // that wait is over, and since then its federation was read and holds no payment by it: nothing this seat only heard of that federation holds the
  // proposal any more. One that cannot be read holds it without a limit, as in payerFor: it may have paid. `unpaid`: memory only, looked at again after a restart
  const unpaid = new Set(), unbuilt = new Map(), waitedOut = (plan) => waitPast(plan) && unpaid.has(markOf(plan));
  async function lookAfterWait(plan) {
    if (!waitPast(plan) || unpaid.has(markOf(plan))) return;
    const port = await portOf(plan.federation).catch(() => null);
    if (!port) return;
    try { if (!(await landedOf(port, plan, { strict: true }))) unpaid.add(markOf(plan)); }
    catch (e) {
      // not read: it holds. Read, but no transaction can be built of that plan, three passes long: nobody could have signed one
      if (!e || !e.unbuilt) return;
      const n = (unbuilt.get(markOf(plan)) || 0) + 1; unbuilt.set(markOf(plan), n);
      if (n >= 3) { unpaid.add(markOf(plan)); unbuilt.delete(markOf(plan)); }
    }
  }
  // kanban #8594: the attempts so many guardians of their federation stand behind that they may be signed, and the stopped federations that cannot be read: nothing waits for those
  const stands = createPayoutStands({ db, me, sign: signNode, broadcast, guardians, passed, tip: () => tipNow(), rules: { planIdOf, attemptOf, nonceOf, planFits, askDigestOf } });
  // ONE READ THAT FAILED IS NO END: a stopped federation that still works and could not be read once was let go, and its signed attempt landed beside the other's
  // payment. It is let go after GONE_BLOCKS blocks in which no read of it succeeded, GONE_READS at least. `gone`: it pays nothing more, a read of its gateways
  // counts too; `dark`: its ledger itself is not read, so what was signed there is not waited for either. Memory only, counted again after a start
  const gone = new Set(), dark = new Set(), ranOut = (plan) => Number.isInteger(tipNow()) && tipNow() >= Number(plan.expiration) + RUN_OUT_BLOCKS, unreadSince = { gone: new Map(), dark: new Map() };
  function countUnread(set, since, fed, read) {
    if (read) { since.delete(fed); set.delete(fed); return; }
    const h = tipNow(); if (!Number.isInteger(h)) return;
    let s = since.get(fed); if (!s || h - s.last > GONE_GAP_BLOCKS) s = { at: h, n: 0, last: null };   // nobody looked in between: counted anew
    if (s.last !== h) s.n++; s.last = h; since.set(fed, s); if (s.n >= GONE_READS && h - s.at >= GONE_BLOCKS) set.add(fed);
  }
  async function lookGone(fed) {
    const all = (v) => { countUnread(gone, unreadSince.gone, fed, v[0]); countUnread(dark, unreadSince.dark, fed, v[1]); };
    if (!stopped(fed)) { all([true, true]); return; }
    try { const port = await portOf(fed); if (!port) throw new Error('no port');
      const x = (reserveRows(fed) || [])[0], ok = (p, good = () => true) => Promise.resolve(p).then(good, () => false);
      const [fees, gws, status] = await Promise.all([ok(port.fees()), ok(port.gateways(), (x) => !!(x && x.gateways && x.gateways.length)), x ? ok(port.status(outpointOf(x.outpoint))) : null]);
      all([fees && gws && status !== false, status === null ? fees : status]); } catch { all([false, false]); }
  }
  // an input that another payout's landed transaction took: that attempt can never land
  const lostInput = (pid, plan) => plan.refunds.some((x) => { const s = spentBy(x.outpoint), o = s && s !== pid ? rowOf(s) : null; return !!(o && o.txid && o.state !== PAYOUT.EXPIRED); });
  // an input spent by something this seat has no record of: three passes one after another read that input gone and then, in this order, no transaction of the
  // attempt - it can never land. A pass that could not read begins the count anew; an input read there makes it hold again. Memory only, counted again after a start
  const spentReads = new Map(), SPENT_READS = 3, nowhere = (planId) => (spentReads.get(planId) || 0) >= SPENT_READS;
  async function inputGone(port, plan) { for (const x of plan.refunds) if (!(await port.status(outpointOf(x.outpoint))).stored) return true; return false; }
  async function lookSpent(pid) {
    for (const { plan } of stands.stoodOf(pid)) { const id = planIdOf(plan);
      try {
        const port = await portOf(plan.federation); if (!port || typeof port.sendClaimed !== 'function') throw new Error('not read');
        // run out by the federation's own count as well, which a consensus that stood still has behind the chain
        const over = ranOut(plan) && Number((await port.status(outpointOf(plan.refunds[0].outpoint))).blockCount) >= Number(plan.expiration);
        if (!(over || (await inputGone(port, plan))) || (await landedOf(port, plan, { strict: true }))) spentReads.delete(id);
        else spentReads.set(id, (spentReads.get(id) || 0) + 1);
      } catch { if (!nowhere(id)) spentReads.delete(id); }
    }
  }
  const stoodOf = (pid) => stands.stoodOf(pid).filter((x) => guardians().has(x.federation) && !(dark.has(x.federation) && ranOut(x.plan)) && !lostInput(pid, x.plan) && !nowhere(planIdOf(x.plan)));
  const stoodIn = (pid) => (stoodOf(pid)[0] || {}).federation || null;   // the lowest id, the same at every seat
  // its transaction, looked for here at every pass: the seat that hid the attempt hides the payment too
  async function lookStood(pid) {
    for (const { plan } of stands.stoodOf(pid)) {
      let r = rowOf(pid); if (r && ![PAYOUT.PLANNED, PAYOUT.SUBMITTING, PAYOUT.EXPIRED].includes(r.state)) return;
      if (r && r.plan_id === planIdOf(plan) && r.state !== PAYOUT.EXPIRED) continue;
      const port = await portOf(plan.federation).catch(() => null), txid = port && await landedOf(port, plan); if (!txid) continue;
      if (!rowOf(pid)) transition(pid, null, PAYOUT.PLANNED, { plan_id: planIdOf(plan), federation: plan.federation, plan: JSON.stringify(plan), planned_at: tipNow(), attempt: attemptOf(plan) }, { heard: true });
      r = rowOf(pid); if (r) landHere(r, plan, txid, 'its transaction is in the federation (its guardians said they signed it)');
    }
  }
  function binds(plan) {
    if (waitedOut(plan) || (plan && dark.has(plan.federation))) return false;
    const g = plan && plan.kind !== 'move' && plan.kind !== 'leaderboard' ? guardians().get(plan.federation) : null;
    if (!g || db.prepare('SELECT 1 FROM reserve_payout_checked WHERE plan_hash = ?').get(strayOf(plan))) return false;
    const v = (passed() || []).find((p) => p.id === plan.proposal);
    return !v || couldPay(plan.federation, g, v);
  }
  const signedIn = (pid) => (signedAttemptsOf(pid).filter((a) => !nowhere(a.plan_id)).at(-1) || {}).federation || null;   // let go at its own guardians as at every other seat
  const boundTo = (pid, r) => stoodIn(pid) || signedIn(pid) || (r && r.state === PAYOUT.EXPIRED && binds(planOfRow(r)) ? r.federation : null);
  // A STRAY PLAN (kanban #8456): one guardian at its turn can say a PLANNED no co-signer of its federation would sign, and the seats outside it would be bound
  // for good. It binds nothing where a lower federation covered the proposal with rows kept here a day before: its co-signers hold them too and refuse it
  // Judged again at every pass (ownRound), always by the rows kept a day before the plan was heard: a donation that came after it makes no stray
  async function markStray(plan) {
    const v = (passed() || []).find((p) => p.id === plan.proposal), lower = new Map([...guardians()].filter(([f]) => f < plan.federation));
    const x = firstHeard(plan.proposal, plan.federation);
    if (!v || !lower.size || !(await payerFor(v, lower, (x ? x.ms : now()) - STRAY_ROWS_MS)).payer) return;
    db.prepare('INSERT OR IGNORE INTO reserve_payout_checked (plan_hash) VALUES (?)').run(strayOf(plan));
  }
  // ONE PROPOSAL, ONE FEDERATION (kanban #8456): null, or why a funding plan waits - a federation before the plan's own (lower id) pays it, or may. Asked by
  // every co-signer of its own records. Only the lower ones: the plan's own inputs are booked to it already on a repeated ask
  async function otherPays(plan, v) {
    for (const x of stands.stoodOf(v.id)) await lookGone(x.federation);
    // the other federations are letting go of an attempt whose input is gone: no later one is signed until this seat has let go too
    for (const x of stoodOf(v.id)) if (x.federation === plan.federation && planIdOf(x.plan) !== planIdOf(plan)) {
      const port = await portOf(x.federation).catch(() => null);
      if (!port || await inputGone(port, x.plan).catch(() => true)) return refuse('an input of an earlier attempt of that payout is spent, or could not be read: asked again', 503);
    }
    const r = rowOf(v.id), bound = boundTo(v.id, r);
    if (bound && bound !== plan.federation) return refuse(`an earlier attempt of that payout in federation ${bound.slice(0, 8)} may still land: a later one pays from there`, 409);
    if (bound && (stoodIn(v.id) || signedIn(v.id) || checkedHere(planOfRow(r)))) return null;   // it was this federation's to pay when this seat checked it
    const lower = new Map([...guardians()].filter(([f]) => f < plan.federation));
    if (!lower.size) return null;
    const { payer, waits } = await payerFor(v, lower);
    if (payer) return refuse(`federation ${payer.slice(0, 8)} pays that proposal by this seat's records, not ${String(plan.federation).slice(0, 8)}`, 409);
    return waits.length ? refuse(`a federation before ${String(plan.federation).slice(0, 8)} may pay that proposal, asked again: ${waits.join('; ')}`, 503) : null;
  }
  async function planStands(plan, { late = false, evidence = [], landed = false } = {}) {
    if (!plan || typeof plan !== 'object') return refuse('no plan');
    if (plan.kind === 'leaderboard') return leaderboardPlanStands(plan, { late, evidence, landed });
    const isMove = plan.kind === 'move';
    // nothing is signed that the signers could not tell the others of (kanban #8594): a funding plan has its own fields and no other
    if (!isMove) { const own = fundingPlanOf(plan); if (!own || Object.keys(plan).some((k) => own[k] === undefined && k !== 'verify')) return refuse('not a funding plan: a field is missing, of another kind, or not a plan\'s'); }
    let vote = null;
    if (isMove && !movesOpen && !late) return refuse(MOVE_HELD, 409);
    if (isMove) {
      // A MOVE: this seat's own records call for it - the same drained federation, the same destination and its key
      const m = moveOf(plan.proposal);
      if (!m) return refuse('this seat\'s records call for no such move');
      if (m.from !== plan.federation || m.to !== plan.to || m.toKey !== String(plan.toKey).toLowerCase()) return refuse('the plan moves to another federation or key than this seat\'s records say');
      if (String(m.decidableAt) !== String(plan.decidableAt)) return refuse('the plan names another drain height than this seat\'s records');
    } else {
      vote = (passed() || []).find((p) => p.id === plan.proposal);
      if (!vote) return refuse('this seat has no passed vote for that proposal');
      if (vote.lnurl !== plan.lnurl || String(vote.amountSats) !== String(plan.amountSats)) return refuse('the plan pays another LNURL or amount than the proposal');
    }
    const g = guardians().get(plan.federation);
    if (!g || !g.key || toHex(g.key) !== plan.reserveKey) return refuse('the plan names another reserve key than this seat holds for that federation');
    const pid = planIdOf(plan);
    const had = rowOf(plan.proposal);
    if (had && had.plan_id !== pid && !late && !laterAttempt(had, plan)) return refuse(`a payout of that proposal is already ${had.state} here (plan ${String(had.plan_id || '-').slice(0, 16)}): no second plan`, 409);
    if (attemptOf(plan) < 0 || plan.nonce !== toHex(nonceOf(plan.proposal, attemptOf(plan)))) return refuse('the plan carries another nonce than the proposal\'s for its attempt');
    // A LATER ATTEMPT SPENDS THE INPUTS OF EVERY EARLIER ATTEMPT THIS SEAT SIGNED (kanban #4334, audit #4138): an attempt expires here while its
    // coordinator may still hold its threshold-signed transaction. A next attempt from other outputs let that withheld transaction land beside
    // it - one proposal funded twice. A seat that gave its share of an earlier attempt's transaction signs a later one only if it spends every
    // input of that attempt, in the same federation: the two transactions conflict and at most one lands. Any two thresholds share a signer.
    if (!landed) { const c = signedConflict(plan); if (c) return c; }   // the federation shows this one landed: the earlier attempt lost its inputs or never went
    if (vote && !late && !landed) { const o = await otherPays(plan, vote); if (o) return o; }
    const own = new Map((landed ? reserveRows(plan.federation) || [] : unspent(plan.federation, plan.proposal, true)).map((r) => [r.outpoint, r]));   // rows whose round this seat cannot read too (kanban #1409)
    const seen = new Set();
    for (const x of plan.refunds || []) {
      if (seen.has(x.outpoint)) return refuse('an input twice'); seen.add(x.outpoint);
      const sb = spentBy(x.outpoint);
      if (sb && sb !== plan.proposal && !landed) return refuse(`${x.outpoint.slice(0, 16)}… was spent by another payout`, 409);
      const r = own.get(x.outpoint);
      if (!r && sb !== plan.proposal) return refuse(`${x.outpoint.slice(0, 16)}… is no unspent reserve output of this seat`);
      if (r && String(r.amountMsat) !== String(x.amountMsat)) return refuse(`${x.outpoint.slice(0, 16)}… holds ${r.amountMsat} msat, not ${x.amountMsat}`);
    }
    const port = await portOf(plan.federation);
    if (!port) return refuse('this seat reaches no port into that federation', 503);
    // THE GATEWAY AND ITS FEE ARE READ ONCE, at the first commit (kanban #1159): a plan held or past PLANNED (`late`) is not refused
    // because the gateway or its fee moved since - its contract amount is the plan's
    const [fees, gws] = await Promise.all([port.fees(), late ? null : port.gateways()]);
    const h0 = startOf(plan);
    const gw = late ? null : gatewayOf(plan.proposal, plan.federation, h0, gws.gateways, attemptOf(plan));   // kanban #4330 step 4
    if (!late && !gw) return refuse(goesSeated(h0) ? 'HELD: no seated gateway that has not failed this payout is left on that federation; it waits'
      : 'this seat sees no live gateway on that federation', 503);
    const invoiceMsat = BigInt(plan.amountSats) * 1000n;
    if (String(plan.invoiceMsat) !== String(invoiceMsat)) return refuse('the invoice is not for exactly the proposal\'s amount');
    // a move takes all the reserves this seat holds unspent in the drained federation, less the fees: the amount is rebuilt here
    if (isMove && !late) {
      const most = moveAmountSats(unspent(plan.federation, plan.proposal), gw.sendFeeDefault, fees);
      if (String(most) !== String(plan.amountSats)) return refuse(`the move is ${plan.amountSats} sat, and the reserves this seat holds there move ${most} sat`);
    }
    let contractMsat;
    try { contractMsat = late ? BigInt(plan.contractMsat) : contractForInvoice(invoiceMsat, gw.sendFeeDefault); } catch { return refuse('the plan names no contract amount'); }
    if (contractMsat < invoiceMsat) return refuse('the contract is less than the invoice');
    if (String(plan.contractMsat) !== String(contractMsat)) return refuse(`the contract is ${plan.contractMsat} msat, and an invoice of ${invoiceMsat} at that gateway's fee needs ${contractMsat}`);
    const amounts = payoutAmounts({ inputs: plan.refunds, contractMsat, fees });
    if (!amounts.covers) return refuse('the inputs do not cover the contract and its fee');
    const lastIn = plan.refunds.length ? BigInt(plan.refunds[plan.refunds.length - 1].amountMsat) : 0n;
    if (plan.refunds.length > 1 && amounts.total - lastIn >= contractMsat + amounts.contractFee) return refuse('the plan spends more reserve outputs than X plus fees needs');
    // a move leaves nothing behind: what the whole sat and the fees leave over (under one sat) is no change output worth its fee
    const wantChange = isMove ? 0n : amounts.changeMsat;
    if (String(plan.changeMsat) !== String(wantChange)) return refuse(`the change is ${plan.changeMsat} msat, and those inputs leave ${wantChange}`);
    if (late) return { ok: true, planId: pid, signer: g };
    if (notItsInvoice(plan)) return refuse(NOT_ITS_INVOICE, 409);
    if (isMove) {
      // THE DESTINATION'S CONTRACT, read through this seat's own port into it: claimed only by the destination's reserve key, its
      // preimage the move's seed's, and the invoice for exactly that amount and that payment hash; the gateway and window as a payout's
      let d; try { d = decodeBolt11(plan.invoice); } catch (e) { return refuse(`that is no invoice: ${e.message}`); }
      if (d.amountMsat !== invoiceMsat || toHex(d.paymentHash) !== String(plan.paymentHash).toLowerCase()) return refuse('the invoice is not for that amount and payment hash');
      const to = await portOf(plan.to);
      if (!to) return refuse('this seat reaches no port into the destination', 503);
      let c; try { c = await to.claimIncoming({ contractHex: plan.contractHex, seed: moveSeedFor(plan), payoutPk: fromHex(plan.toKey), nonce: nonceOf(plan.proposal, attemptOf(plan), 'claim'), waitS: 0 }); }
      catch (e) { return refuse(`the destination's contract does not stand: ${e.message}`); }
      if (!c || !c.commitment || String(c.commitment.claim_pk).toLowerCase() !== String(plan.toKey).toLowerCase()) return refuse('the destination\'s contract is claimed by another key than its reserve key');
      if (String(c.commitment.payment_hash).toLowerCase() !== String(plan.paymentHash).toLowerCase()) return refuse('the destination\'s contract is for another payment hash than the invoice');
      if (String(plan.gatewayUrl) !== String(gw.url) || String(plan.gatewayPk).toLowerCase() !== String(gw.modulePublicKey).toLowerCase()) return refuse(gw.seatedNode ? 'the plan names another gateway than the seated payout gateway this seat orders first' : 'the plan names another gateway than the lowest live one');
      const exp = BigInt(plan.expiration), lo = BigInt(gws.height) + BigInt(gw.expirationDeltaMinimum), hi = BigInt(gws.height) + (gw.seatedNode ? payoutDelta(gw) : BigInt(gw.expirationDeltaDefault)) + 36n;
      if (exp < lo || exp > hi) return refuse(`the plan's expiration ${exp} is outside the gateway's window ${lo}..${hi}`);
      noteGateway(plan);
      return { ok: true, planId: pid, signer: g };
    }
    const pr = await payRequest(plan.lnurl, invoiceMsat);
    if (!pr.ok) return refuse(`the LNURL did not answer here: ${pr.why}`, 503);
    // WHO THE PLAN PAYS (kanban #1154, as the winnings sender checks it): an invoice of this seat's own from the address, for the same
    // amount - the plan's invoice must be signed by that invoice's node key, or anyone's invoice with the public description hash stands
    const said = await ownPayee(plan.lnurl, invoiceMsat);
    if (!said || !said.ok) return refuse(`this seat could not read the address's own invoice: ${said ? said.why : 'no answer'}`, 503);
    const st = sendPlanStands({ plan: { invoice: plan.invoice, paymentHash: plan.paymentHash, gatewayUrl: plan.gatewayUrl, gatewayPk: plan.gatewayPk, expiration: plan.expiration },
      payoutMsat: contractMsat, gateways: gws.gateways || [], height: gws.height, metadata: pr.metadata, network, payee: said.payee, payeeOf,
      ...(gw.seatedNode ? { ...payoutSeating(plan.proposal, plan.federation, h0, gws.gateways, attemptOf(plan)), payoutId: payoutIdOf(plan.proposal), feeMax: feeMaxAt(plan.federation) } : {}) });
    if (!st.ok) return refuse(st.why);
    { const t = invoiceExpired(plan.invoice, now()); if (t) return refuse(t); }   // kanban #7012
    // ONLY AN INVOICE THE PROPOSAL'S ADDRESS PROVES IT ISSUED (kanban #4749, the #3828 rule): amount, description hash and node key all
    // stood for the coordinating seat's own account on the address's shared or custodial node, and the reserves paid it. With `invoiceProof`
    // (server.js: lnurlClient's, every seat) the plan's LUD-21 `verify` is fetched here; no proof - no plan, no share: the payout waits (HELD).
    // `verify` is not in the plan id (PLAN_KEYS), so a plan's id and the signed transaction are the same as before.
    if (typeof invoiceProof === 'function') {
      let held; try { held = await invoiceProof({ lnurl: plan.lnurl, verify: plan.verify, invoice: plan.invoice, paymentHash: plan.paymentHash }); } catch (e) { held = refuse(e.message); }
      if (!held || !held.ok) return refuse(`HELD: no LUD-21 proof that the proposal's address issued the plan's invoice: ${held ? held.why : 'no answer'}`);
    }
    noteGateway(plan);
    return { ok: true, planId: pid, signer: g };
  }

  /**
   * DOES A LEADERBOARD PLAN STAND HERE - a signer's own rebuild: the vote passed in its own record and the payment height is
   * reached; its own key of that federation; no other plan for it; every input one of its own unspent reserve outputs at that amount and
   * no more of them than the payout needs; the winners exactly what the plan's signed rounds give, none of the rounds of this seat's own
   * frozen read left out (winners book `check`, kanban #1153); at most 10 % of that federation's reserves; the change as those inputs
   * leave it. `bind` in the answer: the list to persist (book `plan`) before this seat commits.
   */
  async function leaderboardPlanStands(plan, { late = false, evidence = [], landed = false } = {}) {
    const lb = (leaderboards() || []).find((x) => x.id === plan.proposal);
    if (!lb) return refuse('this seat has no passed leaderboard payout of that id');
    if (lb.federation !== plan.federation || String(lb.amountSats) !== String(plan.amountSats)) return refuse('the plan pays from another federation or another amount than the request');
    const g = guardians().get(plan.federation);
    if (!g || !g.key || toHex(g.key) !== plan.reserveKey) return refuse('the plan names another reserve key than this seat holds for that federation');
    const pid = planIdOf(plan);
    const had = rowOf(plan.proposal);
    if (had && had.plan_id !== pid && !late && !laterAttempt(had, plan)) return refuse(`a payout of that request is already ${had.state} here (plan ${String(had.plan_id || '-').slice(0, 16)}): no second plan`, 409);
    if (attemptOf(plan) < 0 || plan.nonce !== toHex(nonceOf(plan.proposal, attemptOf(plan)))) return refuse('the plan carries another nonce than the request\'s for its attempt');
    if (!Array.isArray(plan.winners) || !plan.winners.length) return refuse('a leaderboard payout pays at least one winner');
    if (!listStands(plan)) return refuse(LIST_NOT_ITS_ID, 422);
    if (!late) { const c = signedConflict(plan); if (c) return c; }   // kanban #6328: as a funding proposal's
    const own = new Map((landed ? reserveRows(plan.federation) || [] : unspent(plan.federation, plan.proposal, true)).map((r) => [r.outpoint, r]));   // rows whose round this seat cannot read too (kanban #1409)
    const seen = new Set();
    for (const x of plan.refunds || []) {
      if (seen.has(x.outpoint)) return refuse('an input twice'); seen.add(x.outpoint);
      const sb = spentBy(x.outpoint);
      if (sb && sb !== plan.proposal && !landed) return refuse(`${x.outpoint.slice(0, 16)}… was spent by another payout`, 409);
      const r = own.get(x.outpoint);
      if (!r && sb !== plan.proposal) return refuse(`${x.outpoint.slice(0, 16)}… is no unspent reserve output of this seat`);
      if (r && String(r.amountMsat) !== String(x.amountMsat)) return refuse(`${x.outpoint.slice(0, 16)}… holds ${r.amountMsat} msat, not ${x.amountMsat}`);
    }
    const port = await portOf(plan.federation);
    if (!port) return refuse('this seat reaches no port into that federation', 503);
    const fees = await port.fees();
    const amounts = leaderboardAmounts({ inputs: plan.refunds, winners: plan.winners, fees });
    if (!amounts.covers) return refuse('the inputs do not cover the winners and their fees');
    if (plan.refunds.length > 1 && leaderboardAmounts({ inputs: plan.refunds.slice(0, -1), winners: plan.winners, fees }).covers) return refuse('the plan spends more reserve outputs than the payout needs');
    if (String(plan.changeMsat) !== String(amounts.changeMsat)) return refuse(`the change is ${plan.changeMsat} msat, and those inputs leave ${amounts.changeMsat}`);
    const paid = plan.winners.reduce((t, w) => t + BigInt(w.msat), 0n);
    // AT MOST THE REQUEST (kanban #2656): a place no net-positive identity fills stays in the reserves (leaderboard-winners.js), so the
    // winners may be paid less than the request; which places are paid, and how much, is checked against this seat's own read below
    if (paid <= 0n || paid > BigInt(plan.amountSats) * 1000n) return refuse(`the winners are paid ${paid} msat, and the request is ${plan.amountSats} sat`);
    if (late) return { ok: true, planId: pid, signer: g };
    // THE 10 % CAP over the reserves this seat holds there now (the plan's own inputs counted)
    const held = unspent(plan.federation, plan.proposal).reduce((t, r) => t + BigInt(r.amountMsat), 0n) / 1000n;
    const cap = leaderboardCap({ amountSats: plan.amountSats, reservesSats: held });
    if (!cap.ok) return refuse(cap.why);
    // THE WINNERS: never read again here - the plan's list, checked against this seat's frozen read and the signed rounds it names
    const fetchPeers = async () => (await Promise.all((g.peers || []).map(async (p) => { try { return typeof p.winners === 'function' ? await p.winners(plan.proposal) : null; } catch { return null; } })))
      .filter((x) => x && Array.isArray(x.evidence)).map((x) => x.evidence);
    const w = await winnersBook.check(plan.proposal, plan, { evidence, fetch: fetchPeers });
    if (!w || !w.ok) return refuse(`the plan's winners do not stand here: ${w ? w.why : '?'}`, (w && w.status) || 422);
    return { ok: true, planId: pid, signer: g, bind: w.bind };
  }
  // A LEADERBOARD PLAN'S LIST, PERSISTED (winners FROZEN -> PLANNED) before anything is written or signed for it
  const bindWinners = (plan, st) => (plan && plan.kind === 'leaderboard' ? (st && st.bind ? winnersBook.plan(plan.proposal, st.bind) : refuse('no winners list to persist for that plan', 503)) : { ok: true });

  /**
   * A SIGNED ASK (kanban #1159): a commit or a share asked of this seat is signed by the guardian seat that asks it, a guardian seat of the
   * federation whose key signs. An outsider's plan opens nothing here.
   */
  function askStands(ask, fed) {
    if (typeof ask.from !== 'string' || !/^[0-9a-f]{64}$/.test(ask.from) || typeof ask.sig !== 'string' || !/^[0-9a-f]{128}$/.test(ask.sig))
      return refuse('an ask is signed by the guardian seat that asks it (from, sig)', 401);
    let good = false; try { good = schnorr.verify(fromHex(ask.sig), askDigestOf(ask), fromHex(ask.from)); } catch { good = false; }
    if (!good) return refuse('that ask\'s signature does not verify under its from key', 401);
    const g = typeof fed === 'string' ? guardians().get(fed) : null;
    if (!g || !(g.members || []).includes(ask.from)) return refuse(`${ask.from.slice(0, 16)}… is no guardian seat of that federation`, 403);
    return { ok: true, from: ask.from };
  }
  const askOf = (fields) => { const a = { ...fields, from: me }; return signNode ? { ...a, sig: toHex(signNode(askDigestOf(a))) } : a; };
  // THE HEIGHT A PAYOUT'S TURNS COUNT FROM: the vote's decision, a leaderboard's payment height (or its decision, the later), a move's drain
  function startOf(plan) {
    if (plan.kind === 'move') { const m = moveOf(plan.proposal); const h = Number(m ? m.decidableAt : plan.decidableAt); return Number.isInteger(h) ? h : null; }
    if (plan.kind === 'leaderboard') { const lb = (leaderboards() || []).find((x) => x.id === plan.proposal); return lb ? Math.max(Number(lb.paymentHeight), Number(lb.decidableAt)) : null; }
    const v = (passed() || []).find((p) => p.id === plan.proposal);
    return v && Number.isInteger(Number(v.decidableAt)) ? Number(v.decidableAt) : null;
  }
  /**
   * WHO OPENS A PLAN HERE (kanban #1159): only the guardian seat whose turn it is at this seat's height (turnOf; the turn before too, for a
   * seat a block behind). A plan this seat already holds goes on with any of its guardians; a plan that splits the signers expires.
   */
  function mayOpen(plan, from) {
    if (from === me) return { ok: true };
    const g = guardians().get(plan.federation);
    if (!g) return refuse('this seat holds no guardian set for that federation', 409);
    const h = tipNow(), start = startOf(plan);
    if (!Number.isInteger(h)) return refuse('this seat has read no chain height yet: it opens no plan', 503);
    if (!Number.isInteger(start)) return refuse('this seat holds no start height for that payout: it opens no plan', 409);
    const turns = [h, h + 1, h - TAKEOVER_BLOCKS].map((x) => turnOf(g.members || [], start, x));
    if (!turns.includes(from)) return refuse(`${from.slice(0, 16)}… is not the guardian seat whose turn it is to open a plan at height ${h}`, 409);
    return { ok: true };
  }
  // THE TRANSACTION OF `plan`, IF THE FEDERATION TOOK IT (kanban #7605), read through this seat's own port: the plan's inputs are gone and one of its own outputs
  // is held. The change first, it stays longest; a winner that has collected its output leaves the others. An outgoing contract the gateway has claimed is
  // proven by the preimage the guardians keep at that outpoint. Every read is an answer a threshold of the guardians gave alike (stake-lock status and
  // send-claimed: request_current_consensus), never one guardian's. null: not seen, asked again
  // `from`, `most`: only so many of its outputs are asked, from the `from`-th on (a heard record's look, lookAgain)
  // `strict`: what could not be read throws, instead of null
  async function landedOf(port, plan, { from = 0, most = Infinity, strict = false } = {}) {
    try {
      const first = (plan.refunds || [])[0]; if (!first) return null;
      if ((await port.status(outpointOf(first.outpoint))).stored) return null;
      const txid = await txidOfPlan(port, plan).catch((e) => { throw Object.assign(new Error(e && e.message), { unbuilt: true }); }); if (!txid) return null;
      const outs = payoutsOf({ plan: JSON.stringify(plan) }).length;
      for (let n = 0; n < Math.min(outs, most); n++) { const i = outs - 1 - ((from + n) % outs), s = await port.status({ txid: fromHex(txid), outIdx: BigInt(i) }); if (s && s.stored) return txid; }
      if (plan.kind !== 'leaderboard' && typeof port.sendClaimed === 'function') {
        const c = await port.sendClaimed({ txid: fromHex(txid), outIdx: 0n });
        if (c && c.claimed && c.preimage && toHex(sha256(c.preimage)) === String(plan.paymentHash).toLowerCase()) return txid;
      }
    } catch (e) { if (strict) throw e; /* not read: asked again */ }
    return null;
  }
  // this payout's own transaction, seen in the federation: the row goes to it, whichever attempt it was, with its outputs' rows, and the others are told
  function landHere(r, plan, txid, why) {
    const lb = plan.kind === 'leaderboard';
    const rows = [...(lb ? winnerRowsOf(plan, txid) : []), ...(BigInt(plan.changeMsat || 0) > 0n ? [changeRowOf(plan, txid)] : [])];
    const t = transition(r.proposal, r.state, lb ? PAYOUT.PAID : PAYOUT.SENT, { ...FRESH, txid, why, plan_id: planIdOf(plan), federation: plan.federation, plan: JSON.stringify(plan), attempt: attemptOf(plan) },
      { plan, rows, release: true, landed: plan });
    if (t.ok) { log(`[payout] ${r.proposal.slice(0, 16)}: ${t.state} - attempt ${attemptOf(plan)} is in the federation (tx ${txid.slice(0, 16)})`); say(recordOf(rowOf(r.proposal))); }
    return t;
  }
  // AN INPUT OF THE KEPT PLAN BELONGS TO ANOTHER PAYOUT: only tookInputs does that, after this seat saw the other transaction - this plan can never land
  const lostAnInput = (r) => (r.state === PAYOUT.PLANNED || r.state === PAYOUT.SUBMITTING) && ((planOfRow(r) || {}).refunds || []).some((x) => { const sb = spentBy(x.outpoint); return sb && sb !== r.proposal; });
  const expireLost = (r) => transition(r.proposal, r.state, PAYOUT.EXPIRED, { submit_sig: null, why: 'another payout\'s transaction took one of its inputs in the federation: it can no longer land' }, { release: true }).ok;
  // THE PLAN OF AN ATTEMPT SIGNED BEFORE ITS PLAN WAS KEPT (kanban #7605): a leaderboard payout's attempts differ in inputs, change and nonce only, so it is made
  // again out of the kept attempt's list - and believed only when its id, the hash of all of it, is the signed one. A proposal's attempt had an invoice of its
  // own, which is kept nowhere: said once
  const planLost = new Set();
  async function planAgain(a, r, port) {
    const kept = planOfRow(r);
    if (kept && kept.kind === 'leaderboard' && kept.federation === a.federation) {
      const { attempt: _, ...same } = kept, n = Number(a.attempt), refunds = JSON.parse(a.refunds);
      const plan = { ...same, refunds, changeMsat: String(leaderboardAmounts({ inputs: refunds, winners: kept.winners, fees: await port.fees() }).changeMsat), nonce: toHex(nonceOf(r.proposal, n)), ...(n ? { attempt: String(n) } : {}) };
      if (planIdOf(plan) === a.plan_id && listStands(plan)) { db.prepare('UPDATE reserve_payout_signed SET plan = ? WHERE plan_id = ? AND plan IS NULL').run(JSON.stringify(plan), a.plan_id); return plan; }
    }
    if (!planLost.has(a.plan_id)) { planLost.add(a.plan_id); log(`[payout] ${r.proposal.slice(0, 16)}: attempt ${a.attempt} was signed here before its plan was kept, and it cannot be made again: this seat cannot see whether it landed`); }
    return null;
  }
  /**
   * THE ATTEMPTS THIS SEAT SIGNED BEFORE THE KEPT ONE (kanban #7605), read before every pass on a payout with no transaction yet: one that landed late is the
   * payout - before, the kept attempt waited for a record only the seat that withheld the other could give. One whose input another payout's transaction took
   * binds no later attempt; that is this seat's own reading of the federation, never another seat's word. Returns the row as it is then.
   */
  async function earlierAttempts(pid) {
    const open = (r) => r && (r.state === PAYOUT.PLANNED || r.state === PAYOUT.SUBMITTING || r.state === PAYOUT.EXPIRED);
    let r = rowOf(pid); if (!open(r)) return r;
    if (lostAnInput(r)) { expireLost(r); r = rowOf(pid); }
    for (const a of db.prepare('SELECT plan_id, federation, attempt, refunds, plan FROM reserve_payout_signed WHERE proposal = ? AND dead_by IS NULL ORDER BY attempt').all(String(pid))) {
      if (a.plan_id === r.plan_id && r.state !== PAYOUT.EXPIRED) continue;   // the kept one goes its own way (submit, expireIfDue)
      const port = await portOf(a.federation); if (!port) continue;
      const plan = a.plan ? JSON.parse(a.plan) : await planAgain(a, r, port).catch(() => null), txid = plan && await landedOf(port, plan);
      r = rowOf(pid); if (!open(r)) return r;
      if (txid) { landHere(r, plan, txid, `attempt ${attemptOf(plan)} is in the federation (it landed late)`); return rowOf(pid); }
      for (const id of new Set(JSON.parse(a.refunds).map((x) => spentBy(x.outpoint)).filter((id) => id && id !== pid))) {
        const o = rowOf(id), theirs = o && o.txid && !open(o) ? planOfRow(o) : null, by = theirs && await landedOf(port, theirs);
        if (by && JSON.parse(a.refunds).some((x) => theirs.refunds.some((y) => y.outpoint === x.outpoint))) { db.prepare('UPDATE reserve_payout_signed SET dead_by = ? WHERE plan_id = ? AND dead_by IS NULL').run(by, a.plan_id); break; }
      }
      r = rowOf(pid); if (!open(r)) return r;
    }
    return r;
  }
  /**
   * PLANNED -> EXPIRED (kanban #1159): a plan this seat has held PLAN_EXPIRY_BLOCKS with no transaction. The federation is read first: a
   * transaction of the plan that landed (its output 0 held) moves it on instead; an input spent by anything keeps it PLANNED until the
   * record of that spend arrives. Only when every input is still unspent are they freed, and a later attempt may be planned.
   */
  async function expireIfDue(r) {
    const h = tipNow();
    if (r && lostAnInput(r)) return { expired: expireLost(r) };
    if (!r || r.state !== PAYOUT.PLANNED || !Number.isInteger(h)) return { expired: false };
    if (r.planned_at === null || r.planned_at === undefined) {
      db.prepare('UPDATE reserve_payouts SET planned_at = ? WHERE proposal = ? AND state = ? AND planned_at IS NULL').run(h, r.proposal, PAYOUT.PLANNED);
      return { expired: false };
    }
    if (h < Number(r.planned_at) + PLAN_EXPIRY_BLOCKS) return { expired: false };
    const plan = planOfRow(r);
    const port = plan && await portOf(plan.federation);
    if (funding(plan)) await lookGone(plan.federation);
    const over = waitedOut(plan) || (funding(plan) && dark.has(plan.federation) && !signedIn(r.proposal));   // kanban #8456, #8594
    if (!port && !over) return { expired: false, why: 'no port into that federation: a plan is expired only on the federation\'s word' };
    const st = async (o) => { try { return await port.status(o); } catch (e) { return { error: e.message }; } };
    const txid = port && await landedOf(port, plan);
    if (txid) return { expired: false, landed: landHere(r, plan, txid, 'its transaction is in the federation (read when it was due to expire)').ok };
    const strayOnly = plan.kind !== 'move' && plan.kind !== 'leaderboard' && !checkedHere(plan) && !binds(plan);
    if (!over) for (const x of plan.refunds || []) {
      const s = await st(outpointOf(x.outpoint));
      if (!s.error && !s.stored && strayOnly) continue;   // kanban #8456: no record of that spend will come
      if (s.error || !s.stored) {
        note(r.proposal, PAYOUT.PLANNED, s.error ? `due to expire, and the federation could not be read: ${s.error}` : `due to expire, and ${String(x.outpoint).slice(0, 16)}… is spent in the federation: it waits for the record of that spend`);
        return { expired: false };
      }
    }
    const w = over ? { ok: true } : sessionsPassed(r.proposal, plan);
    if (!w.ok) { note(r.proposal, PAYOUT.PLANNED, w.why); return { expired: false, why: w.why }; }
    const t = transition(r.proposal, PAYOUT.PLANNED, PAYOUT.EXPIRED, { why: `no transaction ${h - Number(r.planned_at)} blocks after it was planned here (height ${r.planned_at})${w.from !== undefined ? ` and ${w.at - w.from} federation sessions after it was due` : ''}: its inputs are free again` }, { release: true });
    if (t.ok) log(`[payout] ${r.proposal.slice(0, 16)}: EXPIRED - attempt ${attemptOf(plan)} went nowhere in ${PLAN_EXPIRY_BLOCKS} blocks; its inputs are free`);
    return { expired: t.ok };
  }

  // FROST, ROUND ONE: a commitment to the message of `kind` this seat rebuilt for that plan, for the guardian seat that asked it (signed)
  async function commit(body = {}) {
    const { plan, kind } = body || {};
    if (!plan || typeof plan !== 'object' || typeof plan.proposal !== 'string') return refuse('no plan');
    const txid = body.txid || null;
    const a = askStands({ ask: 'commit', kind: String(kind), planId: planIdOf(plan), txid, from: body.from, sig: body.sig }, fedOf(kind, plan));
    if (!a.ok) return a;
    return commitHere({ plan, kind, txid }, a.from);
  }
  // a commitment taken - and recorded as PLANNED - only once the plan stands here, and opened only by the turn's guardian (kanban #1159)
  async function commitHere({ plan, kind, txid = null }, asker) {
    if (kind === 'claim') return commitClaim({ plan }, asker);
    const done = rowOf(plan.proposal);
    // THE REFUSAL CARRIES THIS SEAT'S SIGNED RECORD (kanban #2330, state audit 2026-11-12): records are pushed once (broadcast, fire-and-forget);
    // a guardian that missed the SENT / PAID / REFUNDED one held its plan PLANNED (or SENT) for good and asked for a dead plan every turn. The
    // asker learns the record from the co-signer that refuses - checked as every record is (learn: signed by a guardian, the federation's word)
    const withRecord = (x) => (done && PAYOUT_SAID.includes(done.state) ? { ...x, record: signed(recordOf(done)) } : x);
    if (done && (done.state === PAYOUT.PAID || done.state === PAYOUT.REFUNDED || done.state === PAYOUT.SHORT || done.state === PAYOUT.CLAIMED)) return withRecord(refuse(`that payout is ${done.state} here: nothing more is signed`, 409));
    const held = !!(done && done.plan_id === planIdOf(plan) && done.state !== PAYOUT.EXPIRED);
    if (kind === 'tx' && held && done.state !== PAYOUT.PLANNED) return withRecord(refuse('that payout\'s transaction is accepted already: it is signed once', 409));
    if (plan.kind === 'move' && kind === 'tx' && !movesOpen) return withRecord(refuse(MOVE_HELD, 409));
    if (held && done.state === PAYOUT.PLANNED && (await expireIfDue(done)).expired) return refuse(`that plan expired here (no transaction in ${PLAN_EXPIRY_BLOCKS} blocks): nothing more is signed for it`, 409);
    let st;
    if (held) {
      // A REPEATED ASK (kanban #7008) is for what is kept here: refused unless it would be signed alike, and built from the kept record
      const kept = planOfRow(done);
      if (signedOf(plan) !== signedOf(kept)) return withRecord(refuse('that plan is not the one kept here under its id', 409));
      plan = kept;
      // and the transaction an auth or a refund names is that plan's own
      if (txid && (kind === 'auth' || kind === 'refund')) {
        let own = null;
        try { const port = await portOf(plan.federation); own = port ? await txidOfPlan(port, plan) : null; } catch { own = null; }
        if (!own) return refuse('this seat cannot rebuild that plan\'s transaction now: asked again', 503);
        if (String(txid).toLowerCase() !== String(own).toLowerCase()) return refuse('that is not the transaction of the plan kept here', 409);
      }
      // THE WINDOW ONCE (kanban #1159): a plan this seat holds is checked for its structure - not again for the invoice's, the gateway's
      // or the expiration's window, which move on while the signers are asked
      const short = kind !== 'tx' || checkedHere(plan);
      st = await planStands(plan, { late: short });
      if (!st.ok && kind === 'tx') return st;    // past PLANNED its inputs are spent: the auth and refund go on
      if (!short) { const b = bindWinners(plan, st); if (!b.ok) return b; markChecked(plan); }
      // kanban #7012: its invoice is kept, or found to be another payout's, before a share is given - also of a plan checked before the record was
      if (kind === 'tx' && plan.paymentHash) { keepInvoice(db, plan.paymentHash, reservePayout(plan.proposal)); if (notItsInvoice(plan)) return refuse(NOT_ITS_INVOICE, 409); }
    } else {
      if (kind !== 'tx') return refuse('this seat holds no such plan: a plan is opened by its transaction', 409);
      const o = mayOpen(plan, asker); if (!o.ok) return o;
      if (done && done.state === PAYOUT.PLANNED && attemptOf(plan) > attemptOf(planOfRow(done))) await expireIfDue(done);
      st = await planStands(plan);
      if (!st.ok) return st;
    }
    const g = guardians().get(plan.federation);
    if (!g || !g.signer) return refuse('this seat holds no share of that reserve key');
    if (!held) {
      const b = bindWinners(plan, st); if (!b.ok) return b;
      const cur = rowOf(plan.proposal);
      const t = transition(plan.proposal, cur ? cur.state : null, PAYOUT.PLANNED, { plan_id: planIdOf(plan), federation: plan.federation, plan: JSON.stringify(plan),
        planned_at: tipNow(), attempt: attemptOf(plan), txid: null, preimage: null, refund_txid: null, submit_sig: null, refund_sig: null, why: null }, { plan, release: !!cur });
      if (!t.ok) return t;
      markChecked(plan);
    }
    return pairFor(plan, kind, g, await messageFor(kind, plan, { txid }), asker);
  }
  // THE DESTINATION'S CLAIM OF A MOVE: only once the move is PAID here (its preimage checked) and only by a guardian of the destination,
  // over the claim its own port rebuilds into the destination's reserve key
  async function commitClaim({ plan }, asker) {
    const r = plan && rowOf(plan.proposal);
    if (!r || r.plan_id !== planIdOf(plan) || plan.kind !== 'move') return refuse('this seat keeps no such move');
    if (r.state === PAYOUT.CLAIMED) return refuse('that move is claimed already: it is signed once', 409);
    if (r.state !== PAYOUT.PAID) return refuse(`that move is ${r.state} here, not paid: nothing is claimed`, 409);
    if (signedOf(plan) !== signedOf(planOfRow(r))) return refuse('that plan is not the one kept here under its id', 409);
    plan = planOfRow(r);
    const g = guardians().get(plan.to);
    if (!g || !g.signer || !g.key || toHex(g.key) !== String(plan.toKey).toLowerCase()) return refuse('this seat holds no share of the destination\'s reserve key');
    return pairFor(plan, 'claim', g, await messageFor('claim', plan), asker);
  }
  // A NONCE PAIR PER ASKER (kanban #1893, #1932; refute of #1527/#1715): every guardian seat that asks a commitment gets a pair of its own,
  // kept under planId:kind:asker, and only that asker's share ask signs with it. Before, any guardian seat could ask the coordinator's (or
  // a peer's) pending pair and lock it to a list of its own making first, so the coordinator's own share - or an honest peer's - was refused
  // ("signed that message over another list") and the payout never paid. Another seat's ask now never touches a pair handed to someone else.
  function pairFor(plan, kind, g, message, asker) {
    if (!message) return refuse(`this seat cannot rebuild the ${kind} message`);
    const key = pairKey(planIdOf(plan), kind, asker);
    const kept = (pairs.get(key) || []).filter((p) => toHex(p.message) === toHex(message));
    let pair = kept.find((p) => p.share === null);
    if (!pair) {
      const hiding = nonceGenerate340(random(32), g.signer.share), binding = nonceGenerate340(random(32), g.signer.share);
      pair = { message, hiding, binding, list: null, share: null, commitment: { id: g.signer.id, hiding: curve.pointFromScalar(hiding), binding: curve.pointFromScalar(binding) } };
      pairs.set(key, [...kept, pair].slice(-8));
    }
    return { ok: true, commitment: pair.commitment };
  }
  // ROUND TWO: one share over that message for one commitment list, never a second list - asked by a guardian seat (signed, kanban #1159)
  async function share(body = {}) {
    const { planId, kind, commitments } = body || {};
    if (!Array.isArray(commitments)) return refuse('a share is asked over a commitment list');
    // no list longer than any committee is hashed or searched (kanban #2161, as #1672 at /settle-share)
    if (commitments.length > MOST_COMMITMENTS) return refuse(`${commitments.length} commitments, and no committee holds more than ${MOST_COMMITMENTS}`);
    const r = db.prepare('SELECT federation, plan FROM reserve_payouts WHERE plan_id = ?').get(String(planId));
    if (!r) return refuse('this seat keeps no such plan');
    const a = askStands({ ask: 'share', kind: String(kind), planId: String(planId), list: commitmentListOf(commitments), from: body.from, sig: body.sig }, kind === 'claim' ? JSON.parse(r.plan).to : r.federation);
    if (!a.ok) return a;
    return shareHere({ planId, kind, commitments }, a.from, { from: body.from, sig: body.sig, list: commitmentListOf(commitments) });
  }
  // kanban #4334: the plans whose transaction ('tx') this seat gave a share of - kept for good, read by planStands for every later attempt (but one that can no longer land, #7605)
  const signedAttemptsOf = (pid) => db.prepare('SELECT plan_id, federation, attempt, refunds FROM reserve_payout_signed WHERE proposal = ? AND dead_by IS NULL').all(String(pid))
    .map((x) => ({ planId: x.plan_id, federation: x.federation, attempt: Number(x.attempt), refunds: JSON.parse(x.refunds) }));
  // THE SHARES OF ONE PAYOUT NEVER STAND ON TWO TRANSACTIONS THAT CAN BOTH LAND (kanban #4334; a leaderboard payout too, #6328): null, or why `plan` waits.
  // A move is left out: it goes from one reserve key of the federations to another
  function signedConflict(plan) {
    if (plan.kind === 'move') return null;
    const ins = new Set((plan.refunds || []).map((x) => x.outpoint)), id = planIdOf(plan);
    for (const prev of signedAttemptsOf(plan.proposal)) {
      if (prev.attempt >= attemptOf(plan) || prev.planId === id) continue;
      if (prev.federation !== plan.federation) return refuse(`this seat signed attempt ${prev.attempt}'s transaction in another federation: a later attempt pays from that one`, 409);
      const left = prev.refunds.find((x) => !ins.has(x.outpoint));
      if (left) return refuse(`this seat signed attempt ${prev.attempt}'s transaction, which may still land: a later attempt spends its inputs too (${left.outpoint.slice(0, 16)}… is missing)`, 409);
    }
    return null;
  }
  // the inputs a later attempt starts from: those of every earlier attempt this seat signed
  const signedInputs = (pid, fed) => { const out = new Map(); for (const prev of signedAttemptsOf(pid)) if (prev.federation === fed) for (const x of prev.refunds) if (!out.has(x.outpoint)) out.set(x.outpoint, { outpoint: x.outpoint, amountMsat: String(x.amountMsat) }); return [...out.values()]; };
  async function shareHere({ planId, kind, commitments }, asker, asked = null) {
    const kept = pairs.get(pairKey(planId, kind, asker)) || [];
    if (!kept.length) return refuse(`this seat committed to no ${kind} of that plan`);
    const pair = kept.find((p) => commitments.some((c) => String(c.id) === String(p.commitment.id) && toHex(c.hiding) === toHex(p.commitment.hiding) && toHex(c.binding) === toHex(p.commitment.binding)));
    if (!pair) return refuse('that list does not carry this seat\'s commitment');
    const r = db.prepare('SELECT federation, plan, state FROM reserve_payouts WHERE plan_id = ?').get(planId);
    const g = r && guardians().get(kind === 'claim' ? JSON.parse(r.plan).to : r.federation);
    if (!g || !g.signer) return refuse('this seat holds no share of that reserve key');
    // THE FOURTH ROUND-TWO DOOR GETS THE #1672 BOUND (kanban #2161): a list longer than the federation (or than 2 * needed - 1 where its
    // members are not known), or naming an id twice, is refused before signShare340 - one guardian seat padding the list with thousands of
    // made-up commitments held every peer's loop for seconds.
    { const why = commitmentListRefusal(commitments, { needed: g.needed, nodes: g.members }); if (why) return refuse(why); }
    if (commitments.length < g.needed) return refuse(`${commitments.length} commitments, and the reserve key signs at ${g.needed}`);
    const list = commitments.map((c) => `${c.id}:${toHex(c.hiding)}:${toHex(c.binding)}`).join('|');
    if (pair.list && pair.list !== list) return refuse('this seat signed that message over another list');
    if (pair.share === null && kind === 'tx') {
      // AN EXPIRED PLAN GETS NO NEW SHARE (kanban #6425): the next attempt may be under check at this moment
      if (r.state === PAYOUT.EXPIRED) return refuse('that plan expired here: nothing more is signed for it', 409);
      const p = JSON.parse(r.plan), c = signedConflict(p);
      if (c) return c;
      const other = funding(p) ? stoodIn(p.proposal) : null;   // kanban #8594
      if (other && other !== p.federation) return refuse(`the guardians of federation ${other.slice(0, 8)} signed an attempt of that payout, which may still land`, 409);
      if (p.kind !== 'move') durably(db, () => db.prepare('INSERT OR IGNORE INTO reserve_payout_signed (plan_id, proposal, federation, attempt, refunds, plan) VALUES (?, ?, ?, ?, ?, ?)')
        .run(String(planId), String(p.proposal), String(r.federation), attemptOf(p), JSON.stringify((p.refunds || []).map((x) => ({ outpoint: x.outpoint, amountMsat: String(x.amountMsat) }))), String(r.plan)));
    }
    if (pair.share === null) { pair.share = signShare340({ id: g.signer.id, share: g.signer.share, groupPublicKey: g.key, nonces: { hiding: pair.hiding, binding: pair.binding }, message: pair.message, commitments, curve }); pair.list = list; }
    if (kind === 'tx') { const p = JSON.parse(r.plan); if (funding(p)) stands.signedHere(p, asked); }   // kanban #8594
    return { ok: true, share: pair.share };
  }
  // THE COORDINATOR'S SIGNATURE of `kind`: its own commitment and the peers', then their shares, aggregated and checked under the key.
  // ONE BAD GUARDIAN SEAT DOES NOT HOLD IT (kanban #1527, as settlement.js #withheld/#leaveOut): a peer that refuses its share, or gives
  // one its public share (g.publicShares, when this seat can make them) says it cannot be, is left off, and a new list over fresh nonces is
  // asked of the next peers in order until the threshold commits. A signature that does not verify with no public share to name the bad one
  // leaves each peer of that list off in turn. Bounded: at most one more list per peer.
  async function sign(plan, kind, extra = {}) {
    const g = guardians().get(fedOf(kind, plan));
    const peers = g.peers || [];
    const was = rowOf(plan.proposal);   // kanban #2330: a co-signer's record that moves this row ends the signing
    const planId = planIdOf(plan);
    let pub = null;
    try { pub = typeof g.publicShares === 'function' ? g.publicShares() : (g.publicShares || null); } catch { pub = null; }
    const left = new Set();   // peers left off this signature: a refused share, or one that does not stand
    let suspects = null, why = null;
    for (let turn = 0; turn <= peers.length + 1; turn++) {
      const tryOut = suspects && suspects.length ? suspects.shift() : null;
      const own = await commitHere({ plan, kind, txid: extra.txid || null }, me);
      if (!own.ok) return own;
      const ask = askOf({ ask: 'commit', kind, planId, txid: extra.txid || null });
      const signers = [{ peer: null, commitment: own.commitment }];
      // EACH GUARDIAN SEAT UNDER ITS OWN ID (kanban #2372, the #1807 guard of forfeit.js / settlement.js / winnings-send.js, signer-guard.js): a commit
      // answer went on the list under whatever id it named (server.js reads it as Number(j.commitment.id)), and one seat under another's id - or this
      // seat's - made shareHere's signShare340 throw ('two commitments for participant N are one commitment') before `left` dropped anyone, so every
      // pass asked the same peers and threw again. Now: an id that is not an integer of 1..members, this seat's own id, or nonces that are not
      // secp256k1 points leave that peer out; a second peer naming an id already on this list is set aside for this pass only - the first one signs,
      // and if it is the forger its share does not stand, it is left out, and the other is asked on the next pass.
      for (const peer of peers) {
        if (signers.length >= g.needed) break;
        if (left.has(peer) || peer === tryOut) continue;
        let r = null;
        try { r = await peer.commit({ plan, kind, ...extra, ...ask }); } catch { /* a peer down: the threshold decides */ }
        if (!r || !r.ok) {
          // a co-signer further along hands back its signed record (kanban #2330): kept here only as learn keeps any record
          if (r && r.record && typeof r.record === 'object' && r.record.proposal === plan.proposal) await learn(r.record).catch(() => null);
          continue;
        }
        // kanban #1715 (refute of #1527): a commitment is checked before it joins the list - a member id no other signer of this list holds,
        // two valid points - or that peer is left off like a bad share; it can never make this seat's own share throw
        const c = r.commitment, bad = commitmentFault(c, signers, g);
        // an id a peer of this list holds already: one of the two is lying, and the share round names which - the newcomer only waits this
        // turn (an honest peer asked second is not left off for good); this seat's own id, a non-member id or a bad point is left off
        if (bad === 'taken') { why = `a guardian seat's ${kind} commitment names an id another peer of the list holds`; continue; }
        if (bad) { left.add(peer); why = `a guardian seat's ${kind} commitment does not stand: ${bad}`; continue; }
        signers.push({ peer, commitment: { id: c.id, hiding: c.hiding, binding: c.binding } });
      }
      { const now = rowOf(plan.proposal);
        if (now && was && now.state !== was.state) return { ...refuse(`that payout is ${now.state} here now, as a co-signer's record says: the ${kind} is not signed`, 409), learned: true, state: now.state }; }
      if (signers.length < g.needed) return refuse(`${signers.length} of ${g.needed} guardian seats committed to the ${kind}${why ? ` (${why})` : ''}`, 503);
      const commitments = signers.map((x) => x.commitment).sort((a, b) => a.id - b.id);
      const shares = [];
      let spoilt = false;
      for (const x of signers) {
        let r;
        try {
          r = x.peer === null ? await shareHere({ planId, kind, commitments }, me)
            : await Promise.resolve(x.peer.share({ planId, kind, commitments, ...askOf({ ask: 'share', kind, planId, list: commitmentListOf(commitments) }) })).catch((e) => refuse(e.message));
        } catch (e) { r = refuse(`the ${kind} share could not be made: ${e && e.message}`); }
        if (x.peer === null && (!r || !r.ok)) return refuse(`a ${kind} share was refused: ${r ? r.why : '?'}`);
        const P = x.peer !== null && pub ? (pub instanceof Map ? pub.get(String(x.commitment.id)) : pub[x.commitment.id]) : null;
        let stands = false;
        // kanban #1715: whatever a peer supplied only spoils this turn, it never throws out of sign()
        try { stands = !!(r && r.ok && typeof r.share === 'bigint' && (x.peer === null || !pub || (P && verifyShare340({ id: x.commitment.id, share: r.share,
          publicShare: typeof P === 'string' ? fromHex(P) : P, groupPublicKey: g.key, message: pairMessage(planId, kind, own.commitment), commitments, curve })))); } catch { stands = false; }
        if (!stands) { left.add(x.peer); spoilt = true; why = `a ${kind} share was refused or does not stand: ${r && !r.ok ? r.why : 'a bad share'}`; continue; }
        shares.push(r.share);
      }
      if (spoilt) continue;
      const message = pairMessage(planId, kind, own.commitment);
      let signature = null;
      try { ({ signature } = aggregate340({ commitments, message, groupPublicKey: g.key, shares, curve })); } catch { signature = null; }
      let good = false; try { good = !!signature && schnorr.verify(signature, message, g.key.subarray(1)); } catch { good = false; }
      if (good) return { ok: true, signature };
      why = `the ${kind} signature does not verify under the reserve key`;
      if (pub) return refuse(why);   // every share stood: nothing to leave off
      if (!suspects) suspects = signers.filter((x) => x.peer !== null).map((x) => x.peer);
      if (!suspects.length) return refuse(why);
    }
    return refuse(why || `the ${kind} was not signed`);
  }
  // kanban #1715: why a peer's commitment cannot join this list (null when it can) - a positive integer id that is a member's
  // (1..members), held by no signer already in the list (this seat's own, another peer's), and hiding/binding two valid 33-byte points
  function commitmentFault(c, signers, g) {
    if (!c || typeof c !== 'object') return 'no commitment';
    const n = Array.isArray(g.members) && g.members.length ? g.members.length : null;
    if (!Number.isSafeInteger(c.id) || c.id < 1 || (n !== null && c.id > n)) return `id ${String(c.id).slice(0, 20)} is no member's`;
    const holder = signers.find((x) => x.commitment.id === c.id);
    if (holder && holder.peer === null) return `id ${c.id} is this seat's own`;
    if (holder) return 'taken';
    for (const k of ['hiding', 'binding']) {
      const b = c[k];
      if (!(b instanceof Uint8Array) || b.length !== 33) return `its ${k} is not a 33-byte point`;
      try { secp256k1.Point.fromBytes(b); } catch { return `its ${k} is not a point on the curve`; }
    }
    return null;
  }
  const pairMessage = (planId, kind, commitment) => (pairs.get(pairKey(planId, kind, me)) || []).find((p) => p.commitment === commitment).message;

  /**
   * WHO SAID A RECORD (kanban #1156): its `from` signed every field of it with its node key, and `from` is a guardian seat of the
   * federation whose step it is - the paying federation's, the destination's for a move's claim. Nobody else moves a record here.
   */
  function saidByGuardian(rec) {
    if (typeof rec.from !== 'string' || !/^[0-9a-f]{64}$/.test(rec.from) || typeof rec.sig !== 'string' || !/^[0-9a-f]{128}$/.test(rec.sig))
      return refuse('a payout record is signed by the guardian seat that says it (from, sig)', 401);
    let good = false; try { good = schnorr.verify(fromHex(rec.sig), recordDigestOf(rec), fromHex(rec.from)); } catch { good = false; }
    if (!good) return refuse('that record\'s signature does not verify under its from key', 401);
    const fed = rec.state === PAYOUT.CLAIMED ? rec.plan && rec.plan.to : rec.plan ? rec.plan.federation : rec.federation;
    const isGuardian = (f) => { const g = typeof f === 'string' ? guardians().get(f) : null; return !!(g && (g.members || []).includes(rec.from)); };
    // a move's PAID record is handed on by the destination's claimer too (kanban #326): the claim is its step next
    const handedOn = rec.state === PAYOUT.PAID && rec.plan && rec.plan.kind === 'move' && isGuardian(rec.plan.to);
    if (!isGuardian(fed) && !handedOn) return refuse(`${rec.from.slice(0, 16)}… is no guardian seat of the federation that record's step is for`, 403);
    if (rec.plan && rec.federation && rec.federation !== rec.plan.federation) return refuse('the record names another federation than its plan');
    return { ok: true, fed };
  }
  // WHICH FEDERATION PAYS A PASSED PROPOSAL, as this seat holds the reserves: the lowest federation id whose unspent reserves cover X
  // plus fees, or none (`needs` what each one holds and needs). `unread` (kanban #1259, audit 3 #1210 FIXES-21): the federations this pass could
  // not read - no reserve key (between epochs), no port, no live gateway, or a read that failed. Not one of them is "the reserves cannot cover it":
  // a SHORT is written only when `unread` is empty. `waits` (kanban #8456): those of them that may pay it all the same - while one is there, no federation
  // after it pays. Not the ones with too few guardians to sign, nor those whose rows here are under the amount (couldPay)
  // `before`: only rows kept here before that time count as cover (markStray)
  // kanban #8456: NO TIME LIMIT for a federation that cannot be read and may cover the proposal: it may have paid, or pay once it is back, and a seat that was
  // down holds no record of another federation's payment. The payment waits until it is read or leaves the census
  async function payerFor(v, feds, before = Infinity) {
    const needs = {}, unread = [], waits = [];
    for (const fed of [...feds.keys()].sort()) {
      const g = feds.get(fed), was = unread.length;
      await lookGone(fed);
      const payer = await readFed(v, fed, g, needs, unread, before);
      if (payer) return { payer, needs, unread, waits };
      if (unread.length > was && g.needed !== null && couldPay(fed, g, v) && !gone.has(fed) && !(stopped(fed) && !g.key)) waits.push(...unread.slice(was));
    }
    return { payer: null, needs, unread, waits };
  }
  // one federation of payerFor: its id when it pays, else null with what it holds in `needs` or why it was not read in `unread`
  async function readFed(v, fed, g, needs, unread, before) {
    if (!g.key) { unread.push(`${fed.slice(0, 8)} has no reserve key here now`); return null; }
    const port = await portOf(fed); if (!port) { unread.push(`${fed.slice(0, 8)}: no port into it`); return null; }
    let fees, gws;
    try { [fees, gws] = await Promise.all([port.fees(), port.gateways()]); } catch (e) { unread.push(`${fed.slice(0, 8)} did not answer: ${String(e && e.message || e).slice(0, 80)}`); return null; }
    const had = rowOf(v.id), next = had && had.plan ? attemptOf(planOfRow(had)) + 1 : 0;
    const gw = gatewayOf(v.id, fed, Number(v.decidableAt), (gws && gws.gateways) || [], next);   // kanban #4330 step 4
    if (!gw) { unread.push(`${fed.slice(0, 8)} has ${goesSeated(Number(v.decidableAt)) ? 'no seated gateway left for it (HELD)' : 'no live gateway now'}`); return null; }
    const contractMsat = contractForInvoice(BigInt(v.amountSats) * 1000n, gw.sendFeeDefault);
    const have = unspent(fed).filter((x) => before === Infinity || x.verifiedMs < before);
    const held = have.reduce((t, x) => t + BigInt(x.amountMsat), 0n);
    needs[fed] = { held: String(held), need: String(contractMsat + lnv2FeeMsat(fees, contractMsat)) };
    if (payAmountsCover(have, contractMsat, fees)) { if (g.needed !== null) return fed; unread.push(`${fed.slice(0, 8)} has too few guardians to sign now`); return null; }
    // rows whose round this seat cannot read (kanban #1409) might cover it: not a shortfall - another guardian's turn reads them
    if (unknownHeld(fed).length && payAmountsCover(unspent(fed, null, true), contractMsat, fees)) unread.push(`${fed.slice(0, 8)}: rows whose round this seat cannot read would cover it`);
    // another payout in flight holds whole inputs whose change comes back (kanban #2333): not a shortfall now either
    else { const busy = othersInFlight(fed, v.id); if (busy.length) unread.push(`${fed.slice(0, 8)}: ${inFlightWhy(busy)}`); }
    return null;
  }
  /**
   * A SHORTFALL ANOTHER SEAT SAID (kanban #1156): a seat that holds a share of a reserve key - one that would pay - keeps it only when
   * its own records come to the same: the vote passed here and no federation's reserves, as it holds them, cover it (a leaderboard
   * payout: over the cap, no winner, or not covered). A seat that pays nothing keeps the signed record as it was said.
   */
  async function shortStands(rec) {
    const feds = guardians();
    const lb = (leaderboards() || []).find((x) => x.id === rec.proposal);
    // A SEAT THAT PAYS NOTHING (kanban #2543): it keeps a shortfall only of a payout it knows - a passed vote, or a leaderboard payout of the
    // federation named. One guardian signed a SHORT for any id (one still in its vote too) and every non-signer seat kept it for good.
    if (![...feds.values()].some((g) => g && g.signer)) {
      if (lb) return rec.federation === lb.federation ? { ok: true } : refuse('that shortfall names another federation than the leaderboard payout');
      return (passed() || []).some((p) => p.id === rec.proposal) ? { ok: true } : refuse('this seat has no passed vote for that proposal: it keeps no shortfall of it', 409);
    }
    if (lb) {
      if (rec.federation !== lb.federation) return refuse('that shortfall names another federation than the leaderboard payout');
      const have = unspent(lb.federation);
      const heldSats = have.reduce((t, x) => t + BigInt(x.amountMsat), 0n) / 1000n;
      // a shortfall said while another payout held the inputs is not kept (kanban #2333): this seat asks again once that one landed
      const busy = othersInFlight(lb.federation, lb.id);
      if (!leaderboardCap({ amountSats: lb.amountSats, reservesSats: heldSats }).ok) return busy.length ? refuse(`this seat keeps no shortfall now: ${inFlightWhy(busy)}`, 503) : { ok: true };
      const port = await portOf(lb.federation);
      if (!port) return refuse('this seat reaches no port into that federation: it cannot recompute the shortfall', 503);
      const w = await winnersBook.union(lb.id, []);
      if (!w || !w.ok) return refuse(`this seat cannot read the season's winners: ${w ? w.why : '?'}`, 503);
      if (!w.winners.length) return { ok: true };
      const winners = w.winners.map((x) => ({ payoutPk: String(x.payoutPk).toLowerCase(), msat: String(x.msat) }));
      const fees = await port.fees();
      if (leaderboardAmounts({ inputs: have, winners, fees }).covers) return refuse('this seat\'s reserves there cover that leaderboard payout: no shortfall here', 409);
      return busy.length ? refuse(`this seat keeps no shortfall now: ${inFlightWhy(busy)}`, 503) : { ok: true };
    }
    const v = (passed() || []).find((p) => p.id === rec.proposal);
    if (!v) return refuse('this seat has no passed vote for that proposal: it keeps no shortfall of it', 409);
    const { payer, unread } = await payerFor(v, feds);
    // a shortfall this seat cannot recompute now (a federation it could not read) is not kept as said (kanban #1259)
    if (!payer && unread.length) return refuse(`this seat cannot read every federation now, so it keeps no shortfall: ${unread.join('; ')}`, 503);
    return payer ? refuse(`this seat's reserves in ${payer.slice(0, 8)} cover that payout: no shortfall here`, 409) : { ok: true };
  }
  // THE TRANSACTION A PLAN MAKES, rebuilt here without signing (the stake-lock tool's dry run): its id, or null
  async function txidOfPlan(port, plan, kind = 'tx', extra = {}) {
    let tx;
    if (kind === 'refund') {
      const fees = await port.fees();
      tx = await port.settle({ claimPk: fromHex(plan.reserveKey), claims: [], refunds: [{ outpoint: { txid: fromHex(extra.txid), outIdx: 0n }, amountMsat: BigInt(plan.contractMsat) }],
        payouts: [{ payoutPk: fromHex(plan.reserveKey), msat: largestPayoutMsat(fees, BigInt(plan.contractMsat)) }], nonce: nonceOf(plan.proposal, attemptOf(plan), 'refund') });
    } else {
      tx = await port.settle({ claimPk: fromHex(plan.reserveKey), claims: [], refunds: plan.refunds.map((x) => ({ outpoint: outpointOf(x.outpoint), amountMsat: BigInt(x.amountMsat) })),
        payouts: payoutsOf({ plan: JSON.stringify(plan) }), nonce: fromHex(plan.nonce) });
    }
    const id = tx && (tx.txid && tx.txid !== 'undefined' ? tx.txid : tx.message);
    return id ? String(id).toLowerCase() : null;
  }
  /**
   * WHAT THE FEDERATION SAYS OF A RECORD PAST PLANNED (kanban #1156), read through this seat's own port into it: the transaction the
   * record names is the one its plan makes, and the plan's inputs are spent; REFUNDED - the refund is the one the plan makes and the
   * contract is gone. A seat with no port into it books nothing and looks again (kanban #7756).
   */
  async function federationSays(rec) {
    if (rec.state === PAYOUT.PLANNED) return { ok: true };
    // A CLAIMED MOVE IS READ IN THE DESTINATION (kanban #2925, feedback #227): its claimTxid, claimMsat and preimage are the record
    // author's own bytes - one destination guardian could sign a made-up claim and every seat wrote a reserve row of it and closed the
    // move. It is believed only when the destination holds the claim's output, never above the invoice; a seat with no port into the
    // destination keeps the record pending (the move stays PAID here) and writes no row from it.
    if (rec.state === PAYOUT.CLAIMED) {
      let msat; try { msat = BigInt(rec.claimMsat); } catch { return refuse('a claimed move names its claim amount'); }
      if (msat <= 0n || msat > BigInt(rec.plan.invoiceMsat || 0)) return refuse('a claim is never more than the move\'s invoice');
      const to = await portOf(rec.plan.to);
      if (!to) return refuse('this seat has no port into the destination federation: the claim is kept pending', 503);
      let s; try { s = await to.status({ txid: fromHex(rec.claimTxid), outIdx: 0n }); } catch (e) { return refuse(`this seat cannot read the destination: ${e.message}`, 503); }
      if (!s || !s.stored) return refuse('the destination holds no such claim output: not CLAIMED', 409);
      // AND THAT OUTPUT IS THE MOVE'S CLAIM (kanban #3726): any contract the destination holds at output 0 passed the read above - a
      // guardian named a player's stake lock, every seat closed the move on it and the real incoming contract was never claimed. The
      // claim is rebuilt here from the plan's own incoming contract (its seed, the destination's reserve key, the claim nonce): its txid
      // and payout must be the record's
      let c; try { c = await to.claimIncoming({ contractHex: rec.plan.contractHex, seed: moveSeedFor(rec.plan), payoutPk: fromHex(rec.plan.toKey), nonce: nonceOf(rec.plan.proposal, attemptOf(rec.plan), 'claim'), waitS: 5 }); }
      catch (e) { return refuse(`this seat cannot rebuild the move's claim: ${e.message}`, 503); }
      if (!c || !c.funded) return refuse('the destination does not answer the move\'s incoming contract as funded: the claim is kept pending', 503);
      if (!c.commitment || String(c.commitment.claim_pk).toLowerCase() !== String(rec.plan.toKey).toLowerCase()
        || String(c.commitment.payment_hash).toLowerCase() !== String(rec.plan.paymentHash).toLowerCase()) return refuse('the move\'s incoming contract is not the plan\'s', 409);
      const claimTx = String(c.txid || c.message || '').toLowerCase();
      if (claimTx !== String(rec.claimTxid).toLowerCase()) return refuse('the record names another transaction than the move\'s claim: not CLAIMED', 409);
      if (!c.payout || String(c.payout.msat) !== String(msat)) return refuse('the record names another amount than the move\'s claim pays', 409);
      return { ok: true };
    }
    if (!/^[0-9a-f]{64}$/.test(String(rec.txid || ''))) return refuse(`a ${rec.state} record names its transaction`);
    if (!Array.isArray(rec.plan.refunds) || !rec.plan.refunds.length) return refuse('a plan spends at least one reserve output');
    const port = await portOf(rec.plan.federation);
    if (!port) return refuse('this seat has no port into the federation: the record is kept pending until it can look itself', 503);
    let built; try { built = await txidOfPlan(port, rec.plan); } catch (e) { return refuse(`this seat cannot rebuild that plan's transaction: ${e.message}`, 503); }
    if (built !== String(rec.txid).toLowerCase()) return refuse('the record names another transaction than its plan makes');
    const st = async (outpoint) => { try { return await port.status(outpoint); } catch (e) { return { error: e.message }; } };
    // THE PLAN'S INPUTS ARE SPENT in the federation (every one of them, kanban #3746 - the first alone let one guardian put a made-up
    // outpoint first and the federation's real, unspent reserves after it, and every seat with no share of the key read them spent): the
    // transaction went in. Not its output 0 - by the time a SENT arrives the gateway may have paid and spent the contract already
    for (const x of rec.plan.refunds) {
      const s = await st(outpointOf(x && x.outpoint));
      if (s.error) return refuse(`this seat cannot read the federation: ${s.error}`, 503);
      if (s.stored) return refuse(`the plan's inputs are unspent in the federation: not ${rec.state}`, 409);
    }
    if (rec.state === PAYOUT.REFUNDED) {
      if (!/^[0-9a-f]{64}$/.test(String(rec.refundTxid || ''))) return refuse('a refunded record names its refund');
      let back; try { back = await txidOfPlan(port, rec.plan, 'refund', { txid: rec.txid }); } catch (e) { return refuse(`this seat cannot rebuild the refund: ${e.message}`, 503); }
      if (back !== String(rec.refundTxid).toLowerCase()) return refuse('the record names another refund than its plan makes');
      const s = await st({ txid: fromHex(rec.txid), outIdx: 0n });
      if (s.error) return refuse(`this seat cannot read the federation: ${s.error}`, 503);
      if (s.stored) return refuse('the federation still holds the contract: not REFUNDED', 409);
      // AND THE REFUND WAS MADE (kanban #4171, audit #4138 q90-seat-gossip-1): a contract the gateway claimed is not held either, so one guardian's
      // signed REFUNDED over a PAID payout passed, ended the row for good (the real PAID refused) and booked a reserve row at a refund output that
      // was never made. Believed only while the federation holds the refund's output 0; otherwise the record is kept pending and asked again
      const r = await st({ txid: fromHex(rec.refundTxid), outIdx: 0n });
      if (r.error) return refuse(`this seat cannot read the federation: ${r.error}`, 503);
      if (!r.stored) return refuse('the federation holds no output of that refund: the REFUNDED record is kept pending', 503);
      return { ok: true, landed: true };   // the refund spends the payout's own output 0
    }
    // AND BY THIS TRANSACTION (kanban #7756): spent inputs say that some transaction took them. One guardian's PAID over an attempt that lost its inputs to
    // another transaction was believed by every seat, and its winners were never paid
    if (!(await landedOf(port, rec.plan))) return refuse(`the federation shows no output of that payout's transaction: the ${rec.state} record is kept pending`, 503);
    return { ok: true, landed: true };
  }
  // THE RECORDS THIS SEAT COULD NOT CONFIRM YET (kanban #7756): another seat's word is a reason to look, so it is looked at again every pass - one record a
  // guardian and plan, few a guardian, PLAN_EXPIRY_BLOCKS long; a plan kept here is read once more when it is due to expire. Anyone can post a signed record
  // again, so a full guardian's slots go to its newest payouts (this seat's own height of them, then the attempt), and an earlier step never replaces a later one
  const heardOf = new Map(), HEARD_PER_GUARDIAN = 4;
  const olderHeard = (a, b) => (a.start !== b.start ? a.start < b.start : a.rec.proposal === b.rec.proposal && attemptOf(a.rec.plan) < attemptOf(b.rec.plan));
  function keepHeard(rec) {
    const k = `${rec.from}:${rec.proposal}:${rec.planId}`, old = heardOf.get(k), start = startOf(rec.plan);
    if (old) { if (PAYOUT_SAID.indexOf(rec.state) > PAYOUT_SAID.indexOf(old.rec.state)) old.rec = rec; return; }
    const x = { rec, since: tipNow(), start: start === null ? -1 : start, at: 0 };
    const his = [...heardOf].filter(([, y]) => y.rec.from === rec.from);
    if (his.length >= HEARD_PER_GUARDIAN) {
      const [oldest, y] = his.reduce((m, z) => (olderHeard(z[1], m[1]) ? z : m));
      if (!olderHeard(y, x)) return;
      heardOf.delete(oldest);
    }
    heardOf.set(k, x);
  }
  // ONE LOOK (kanban #7605): an output held under the transaction the plan makes proves every input of it, so the inputs are read (learn) only once that is
  // seen: made-up inputs cost one read. Gives what it cost in reads, and whether the record is done with
  async function lookAt(x) {
    const { rec } = x, had = rowOf(rec.proposal);
    if (had && had.plan_id === rec.planId && !canMove(had.state, rec.state)) return { cost: 0, done: true };
    let cost = HEARD_OUTPUTS;                                             // a claim is rebuilt in the destination, with a wait: it counts as a full look
    if (rec.state !== PAYOUT.CLAIMED) {
      const port = await portOf(rec.plan.federation); if (!port) return { cost: 1, done: false };
      let seen;
      if (rec.state === PAYOUT.REFUNDED) { cost = 1; const s = await port.status({ txid: fromHex(String(rec.refundTxid)), outIdx: 0n }); seen = !!(s && s.stored); }
      else {
        const outs = payoutsOf({ plan: JSON.stringify(rec.plan) }).length, most = Math.min(outs, HEARD_OUTPUTS);
        cost = 1 + most; seen = !!(await landedOf(port, rec.plan, { from: x.at, most })); x.at = (x.at + most) % outs;
      }
      if (!seen) return { cost, done: false };
      cost += rec.plan.refunds.length;
    }
    const said = await learn(rec);
    return { cost, done: said.ok || (said.status !== 409 && said.status !== 503) };
  }
  async function lookAgain() {
    const h = tipNow();
    let left = HEARD_READS_PER_PASS;
    for (const [k, x] of [...heardOf]) {
      if (left <= 0) break;
      if (x.since === null) x.since = h;
      const l = await lookAt(x).catch(() => ({ cost: HEARD_OUTPUTS, done: false }));
      left -= l.cost; heardOf.delete(k);
      if (!l.done && !(Number.isInteger(h) && h >= x.since + PLAN_EXPIRY_BLOCKS)) heardOf.set(k, x);   // to the end: the next pass begins with those not looked at
    }
  }

  // A RECORD ANOTHER SEAT SENT (its broadcast): signed by a guardian seat of the federation whose step it is (kanban #1156), kept once per
  // proposal - a PAID one only with the preimage of the plan's invoice, a step past PLANNED only as the federation says it, a SHORT one
  // only as this seat's own records come to it - and moved only along PAYOUT_NEXT
  async function learn(rec) {
    if (rec && rec.cosigned) return stands.take(rec);   // kanban #8594
    if (!rec || typeof rec.proposal !== 'string' || !/^[0-9a-f]{64}$/.test(rec.proposal) || !PAYOUT_SAID.includes(rec.state)) return refuse('no payout record');
    const who = saidByGuardian(rec);
    if (!who.ok) return who;
    const said = rec;
    const had = rowOf(rec.proposal);
    if (rec.state === PAYOUT.SHORT) {
      if (had) return { ok: true, kept: had.state };
      const st = await shortStands(rec); if (!st.ok) return st;
      const t = transition(rec.proposal, null, PAYOUT.SHORT, { why: typeof rec.why === 'string' ? rec.why.slice(0, 500) : null, federation: who.fed });
      return t.ok ? { ok: true, kept: PAYOUT.SHORT } : t;
    }
    if (!rec.plan || typeof rec.plan !== 'object' || planIdOf(rec.plan) !== rec.planId) return refuse('the record\'s plan is not its id');
    if (attemptOf(rec.plan) < 0 || rec.plan.nonce !== toHex(nonceOf(rec.plan.proposal, attemptOf(rec.plan)))) return refuse('the record\'s plan carries another nonce than its attempt\'s');
    if (!planFits(rec.plan)) return refuse('the record\'s plan is larger than any transaction the federation takes', 413);
    if (!listStands(rec.plan)) return refuse(LIST_NOT_ITS_ID, 422);
    // inputs that do not read would end this seat's pass over every proposal (kanban #8456)
    if (!Array.isArray(rec.plan.refunds) || !rec.plan.refunds.every((x) => x && /^[0-9a-f]{64}:\d{1,9}$/.test(String(x.outpoint)) && /^\d{1,19}$/.test(String(x.amountMsat)))) return refuse('the record\'s plan names an input that is none');
    // A PLAN SPENDS ONLY ITS OWN FEDERATION'S RESERVES (kanban #1221, audit 2 #1204 RES-2): a record stands on a guardian of the federation
    // it names, and its inputs were locked by outpoint alone - a guardian of one federation named another's reserve outputs in a PLANNED of
    // its own, and every seat that is no signer of it read them spent for good. An input this seat holds as a reserve output of another
    // federation is refused; one it holds as none is not counted here either way.
    { const own = new Set((reserveRows(rec.plan.federation) || []).map((r) => String(r.outpoint)));
      for (const x of rec.plan.refunds || []) {
        const o = String(x && x.outpoint);
        if (own.has(o)) continue;
        for (const f of guardians().keys()) {
          if (f === rec.plan.federation) continue;
          if ((reserveRows(f) || []).some((r) => String(r.outpoint) === o)) return refuse(`input ${o.slice(0, 16)}… is a reserve output of federation ${String(f).slice(0, 8)} here, not of ${String(rec.plan.federation).slice(0, 8)}: a plan spends only its own federation's reserves`, 403);
        }
      } }
    let from = had ? had.state : null, release = false;
    // A SHORT THAT WAS ONLY SAID (kanban #2543): a guardian's signed shortfall is not the last word against the payment record the federation
    // confirms (federationSays below) - the coordinator's SENT/PAID/REFUNDED replaces it, its inputs are marked spent and its rows written
    const overShort = !!(had && had.state === PAYOUT.SHORT && !had.plan_id && SHORT_OVERRIDDEN_BY.has(rec.state));
    if (had && had.plan_id && had.plan_id !== rec.planId) {
      // ANOTHER PLAN OF THE PROPOSAL (kanban #1159): a later attempt over one that expired (here, or - a seat that pays nothing - on the
      // guardian's word), or the landed transaction of another attempt over one that went nowhere; never over a plan that went on
      const r = await mayReplace(had, rec);
      if (!r.ok) return r;
      from = r.from; release = true;
    }
    if (from && !canMove(from, rec.state) && !overShort) return { ok: true, kept: from };
    // the plan kept here stands (kanban #7008): a later record of the same id brings its state, not another plan
    if (had && had.plan_id === rec.planId && had.plan) rec = { ...rec, plan: planOfRow(had) };
    if (rec.state === PAYOUT.PLANNED && !(had && had.plan_id === rec.planId)) {
      // a PLANNED record opens the plan here: from the turn's guardian, where this seat can tell the turn (kanban #1159)
      const known = Number.isInteger(startOf(rec.plan)) && Number.isInteger(tipNow());
      const g0 = guardians().get(rec.plan.federation);
      if (known || (g0 && g0.signer)) { const o = mayOpen(rec.plan, rec.from); if (!o.ok) return o; }
    }
    if (rec.state === PAYOUT.PAID && rec.plan.kind !== 'leaderboard' && !(rec.preimage && toHex(sha256(fromHex(rec.preimage))) === rec.plan.paymentHash)) return refuse('that preimage is not the invoice\'s');
    if (rec.state === PAYOUT.CLAIMED && !(rec.plan.kind === 'move' && rec.claimTxid && rec.claimMsat && rec.preimage && toHex(sha256(fromHex(rec.preimage))) === rec.plan.paymentHash))
      return refuse('a claimed move names its claim and the payment\'s preimage');
    if (rec.state === PAYOUT.CLAIMED && !/^[0-9a-f]{64}$/.test(String(rec.claimTxid))) return refuse('a claimed move names its claim transaction');
    // A GUARDIAN OF THAT FEDERATION keeps a plan it was told about only when the plan stands on its own records: a forged plan
    // would otherwise hold the proposal's one place here and refuse the real one
    const g = guardians().get(rec.plan.federation);
    let checked = false;
    // ITS INPUTS BOOKED TO ANOTHER PAYOUT, or signed for one (kanban #7605): this seat reads in the federation itself whether the record's transaction took them
    let landed = false;
    if (rec.state !== PAYOUT.PLANNED && rec.state !== PAYOUT.CLAIMED && ((rec.plan.refunds || []).some((x) => { const sb = spentBy(x.outpoint); return sb && sb !== rec.proposal; }) || othersOver(rec.proposal, rec.plan).length || signedConflict(rec.plan))) {
      const port = await portOf(rec.plan.federation), id = port && await landedOf(port, rec.plan);
      landed = !!id && id === String(rec.txid).toLowerCase();
    }
    if (g && g.signer && !(had && had.plan_id === rec.planId)) {
      const st = await planStands(rec.plan, { late: rec.state !== PAYOUT.PLANNED, landed }); if (!st.ok) return st;
      if (rec.state === PAYOUT.PLANNED) { const b = bindWinners(rec.plan, st); if (!b.ok) return b; checked = true; }
    }
    const fs = await federationSays(rec);
    if (!fs.ok) { keepHeard(said); return fs; }
    landed = landed || !!fs.landed;
    // a plan not yet signed has no transaction, whatever its record names
    const unsigned = rec.state === PAYOUT.PLANNED;
    const txid = unsigned ? null : rec.txid || (had && had.txid) || null;
    // THE ROWS THE STEP MAKES, kept in the same step: the change, a leaderboard's winners, a move's claim, a refund's return
    const rows = [];
    if (txid && BigInt(rec.plan.changeMsat || 0) > 0n) {
      // A NON-SIGNER BOOKS THE CHANGE THE FEDERATION HOLDS (kanban #3746, RULED 2026-11-26): a plan of made-up inputs only marks no real
      // reserve spent, yet its change row was booked here - a phantom reserve row. A seat with no share of the key books the change only
      // when the federation holds that output now; a change already spent by a later payout is no reserve anyway, and its own record marks
      // it. The record itself is taken as before; a signer seat (planStands above) books as before
      const row = changeRowOf(rec.plan, txid);
      let keep = true;
      if (!(g && g.signer)) {
        const port = await portOf(rec.plan.federation);
        if (!port) return refuse('this seat has no port into the federation: the payout\'s change is not booked yet', 503);
        let s; try { s = await port.status(row.outpoint); } catch (e) { return refuse(`this seat cannot read the federation: ${e.message}`, 503); }
        keep = !!(s && s.stored);
      }
      if (keep) rows.push(row);
    }
    if (rec.state === PAYOUT.PAID && rec.plan.kind === 'leaderboard') rows.push(...winnerRowsOf(rec.plan, txid));
    if (rec.state === PAYOUT.CLAIMED) rows.push(claimRowOf(rec.plan, rec.claimTxid, rec.claimMsat));
    if (rec.state === PAYOUT.REFUNDED) {
      const port = await portOf(rec.plan.federation);
      if (port) { const back = largestPayoutMsat(await port.fees(), BigInt(rec.plan.contractMsat));
        rows.push({ ...changeRowOf(rec.plan, rec.refundTxid), outpoint: { txid: fromHex(rec.refundTxid), outIdx: 0n }, amountMsat: back, contractId: `payout-refund:${rec.proposal}`, item: 'payout refund' }); }
    }
    const same = had && had.plan_id === rec.planId;
    const t = transition(rec.proposal, from, rec.state, { plan_id: rec.planId, federation: rec.plan.federation, plan: JSON.stringify(rec.plan), txid: unsigned ? null : rec.txid || (same && had.txid) || null,
      preimage: unsigned ? null : rec.preimage || (same && had.preimage) || null, refund_txid: unsigned ? null : rec.refundTxid || null, why: typeof rec.why === 'string' ? rec.why.slice(0, 500) : null,
      claim_txid: rec.claimTxid || null, claim_msat: rec.claimMsat ? String(rec.claimMsat) : null, attempt: attemptOf(rec.plan),
      ...(same ? {} : { planned_at: tipNow() }) },
    // a seat that signs nothing for that federation rests nothing on the record: a guardian's made-up plans cost it no disk write each (kanban #4948)
    { plan: rec.plan, rows, release, overShort, landed: landed ? rec.plan : null, heard: !checked && unsigned, durable: !!(guardians().get(rec.plan.federation) || {}).signer });
    if (t.ok && checked) markChecked(rec.plan);
    if (t.ok && unsigned && !checked && !same && funding(rec.plan)) { noteHeard(rec.plan, now()); await markStray(rec.plan).catch(() => {}); }   // not read: it binds, and the next pass asks again
    return t.ok ? { ok: true, kept: rec.state } : t;
  }
  async function mayReplace(had, rec) {
    const held = planOfRow(had);
    if (rec.state === PAYOUT.PLANNED) {
      if (attemptOf(rec.plan) <= attemptOf(held)) return refuse('another plan of that proposal is kept here', 409);
      // the record of the federation it is bound to is not given up for a plan of another one (kanban #8456)
      const bound = stoodIn(had.proposal) || signedIn(had.proposal) || (binds(held) ? held.federation : null);
      if (bound && bound !== rec.plan.federation) return refuse(`an attempt of that payout in federation ${bound.slice(0, 8)} may still land: no plan of another one`, 409);
      // the wait for it is over, and another federation pays: one more heard plan does not begin it anew (kanban #8456)
      if (waitedOut(held) && !stoodIn(had.proposal)) { const v = (passed() || []).find((p) => p.id === had.proposal), payer = v && (await payerFor(v, guardians())).payer;
        if (payer && payer !== rec.plan.federation) return refuse(`federation ${payer.slice(0, 8)} pays that proposal now: ${PAYER_WAIT_BLOCKS} blocks passed without a payment from ${held.federation.slice(0, 8)}`, 409); }
      if (had.state === PAYOUT.EXPIRED) return { ok: true, from: PAYOUT.EXPIRED };
      if (had.state !== PAYOUT.PLANNED) return refuse(`that payout is ${had.state} here: no later attempt`, 409);
      const g = guardians().get(held.federation);
      if (g && g.signer) {
        const e = await expireIfDue(had);
        return e.expired ? { ok: true, from: PAYOUT.EXPIRED } : refuse('this seat\'s plan of that proposal has not expired here: no later attempt yet', 409);
      }
      // a seat that pays nothing frees the inputs on the guardian's signed word
      const t = transition(had.proposal, PAYOUT.PLANNED, PAYOUT.EXPIRED, { why: `attempt ${attemptOf(rec.plan)} was planned by ${rec.from.slice(0, 16)}…` }, { release: true });
      return t.ok ? { ok: true, from: PAYOUT.EXPIRED } : t;
    }
    if ((rec.state === PAYOUT.SENT || rec.state === PAYOUT.PAID || rec.state === PAYOUT.REFUNDED)
      && (had.state === PAYOUT.PLANNED || had.state === PAYOUT.SUBMITTING || had.state === PAYOUT.EXPIRED)) return { ok: true, from: had.state };
    return refuse('another plan of that proposal is kept here', 409);
  }

  /** THE COORDINATOR'S PASS, then what others said of theirs: after this seat's own payouts and votes, never before them (kanban #7756), and also when a
   *  federation that does not answer ends the pass: the prize of another federation is still shown. */
  async function round(o = {}) {
    try { return await ownRound(o); } finally { await lookAgain(); }
  }
  /** Plan, sign, submit, have the gateway pay - for every passed proposal whose turn this seat has. */
  async function ownRound({ height } = {}) {
    const out = [];
    if (Number.isInteger(height)) lastHeight = height;
    const feds = guardians();
    if (Number.isInteger(height) && feds.size) roundRan = true;
    out.push(...await moveRound({ height, feds }));
    out.push(...await leaderboardRound({ height, feds }));
    for (const v of passed() || []) {
      // kanban #8594: what this seat signed is said again, and what others' guardians signed is looked for in their federation
      { const o = rowOf(v.id); if (!o || !DONE.has(o.state)) {
        stands.sayAgain(db.prepare('SELECT plan FROM reserve_payout_signed WHERE proposal = ? AND dead_by IS NULL AND plan IS NOT NULL').all(v.id).map((x) => JSON.parse(x.plan)).filter(funding));
        for (const x of stands.stoodOf(v.id)) await lookGone(x.federation);
        if (o && funding(planOfRow(o))) await lookGone(o.federation);
        await lookStood(v.id); await lookSpent(v.id); } }
      let r = await earlierAttempts(v.id);   // kanban #7605
      if (r && DONE.has(r.state)) continue;
      // A PLAN ONLY HEARD HERE is judged again (kanban #8456); once the wait for it is over, its transaction is looked for before another federation pays
      if (r && (r.state === PAYOUT.PLANNED || r.state === PAYOUT.EXPIRED)) { const p = planOfRow(r);
        if (funding(p) && !checkedHere(p)) {
          await lookAfterWait(p);
          if (binds(p)) { noteHeard(p, 0); await markStray(p).catch(() => {}); }
          else if (r.state === PAYOUT.EXPIRED) { const port = await portOf(p.federation).catch(() => null), txid = port && await landedOf(port, p); if (txid) { landHere(r, p, txid, 'its transaction is in the federation (it landed late)'); r = rowOf(v.id); } }
        } }
      // A PLAN THAT WENT NOWHERE gives way (kanban #1159): expired here, its inputs freed, the turn's guardian plans the next attempt
      if (r && r.state === PAYOUT.PLANNED) { await expireIfDue(r); r = rowOf(v.id); if (DONE.has(r.state)) continue; }
      const live = !!(r && r.state !== PAYOUT.EXPIRED);
      const bound = live ? null : boundTo(v.id, r);   // kanban #8456
      // which federation pays: the one it is bound to, else the lowest federation id whose unspent reserves (as this seat holds them) cover X plus fees
      let payer = null, needs = {}, unread = [], waits = [];
      if (live) payer = r.federation;
      else ({ payer, needs, unread, waits } = await payerFor(v, bound && feds.has(bound) ? new Map([[bound, feds.get(bound)]]) : feds));
      const coordFed = payer || (bound && feds.has(bound) ? bound : null) || [...feds.keys()].filter((f) => feds.get(f).key).sort()[0];
      const g = coordFed && feds.get(coordFed);
      if (!g || !g.signer) continue;                                      // not a guardian of the paying federation: it only records
      const i = g.members.indexOf(me);
      if (i < 0 || !(Number.isInteger(height) && height >= v.decidableAt + TAKEOVER_BLOCKS * i)) continue;   // not this seat's turn yet
      // a plan is opened (or found short) only by the guardian seat whose turn it is now (kanban #1159); a plan held goes on with any
      if (!live && turnOf(g.members, Number(v.decidableAt), height) !== me) continue;
      if (r && !live && !payer) { out.push({ id: v.id, ok: false, why: 'its plan expired, and the reserves cannot pay it now' }); continue; }
      // A FEDERATION NOT READ THIS PASS IS NO SHORTFALL (kanban #1259, audit 3 FIXES-21): SHORT is terminal and broadcast, and was written on a passing
      // read (both gateways live:false for a block, the reserve key between epochs) - a payment the reserves could make, never made. Asked again next pass
      if (!payer && unread.length) { out.push({ id: v.id, ok: false, why: `not decided this pass, asked again: ${unread.join('; ')}` }); continue; }
      if (!live && payer && waits.length) { out.push({ id: v.id, ok: false, why: `not decided this pass, asked again: ${waits.join('; ')}` }); continue; }   // kanban #8456
      if (!r && !payer) {
        const why = `the reserves cannot pay ${v.amountSats} sat: ${Object.entries(needs).map(([f, n]) => `${f.slice(0, 8)} holds ${n.held} msat, needs ${n.need}`).join('; ') || 'no federation can be read'} (a payout over several federations is not built)`;
        const t = transition(v.id, null, PAYOUT.SHORT, { why, federation: coordFed });
        if (!t.ok) { out.push({ id: v.id, ...t }); continue; }
        say({ proposal: v.id, state: PAYOUT.SHORT, why, federation: coordFed });
        log(`[payout] ${v.id.slice(0, 16)}: SHORT - ${why}`); out.push({ id: v.id, state: PAYOUT.SHORT }); continue;
      }
      let plan = live ? planOfRow(r) : null;
      if (!plan) {
        const attempt = r ? attemptOf(planOfRow(r)) + 1 : 0;
        const port = await portOf(payer);
        const [fees, gws] = await Promise.all([port.fees(), port.gateways()]);
        const gw = gatewayOf(v.id, payer, Number(v.decidableAt), gws.gateways, attempt);   // kanban #4330 step 4
        if (!gw) { out.push({ id: v.id, ok: false, why: 'HELD: no seated gateway that has not failed this payout is left; asked again' }); continue; }
        const invoiceMsat = BigInt(v.amountSats) * 1000n;
        const contractMsat = contractForInvoice(invoiceMsat, gw.sendFeeDefault);
        const inputs = [];
        // kanban #4334: the inputs of every earlier attempt this seat signed first, so the signed transactions conflict (planStands)
        inputs.push(...signedInputs(v.id, payer));
        if (!payoutAmounts({ inputs, contractMsat, fees }).covers) for (const x of unspent(payer)) {
          if (inputs.some((y) => y.outpoint === x.outpoint)) continue;
          inputs.push({ outpoint: x.outpoint, amountMsat: String(x.amountMsat) }); if (payoutAmounts({ inputs, contractMsat, fees }).covers) break;
        }
        const inv = await invoiceFor(v.lnurl, invoiceMsat);
        if (!inv.ok) { log(`[payout] ${v.id.slice(0, 16)}: no invoice yet - ${inv.why}`); out.push({ id: v.id, ok: false, why: inv.why }); continue; }   // asked again next pass
        plan = { proposal: v.id, federation: payer, reserveKey: toHex(g.key), lnurl: v.lnurl, amountSats: String(v.amountSats), invoiceMsat: String(invoiceMsat),
          contractMsat: String(contractMsat), changeMsat: String(payoutAmounts({ inputs, contractMsat, fees }).changeMsat), refunds: inputs, invoice: inv.invoice,
          paymentHash: inv.paymentHash, gatewayUrl: gw.url, gatewayPk: String(gw.modulePublicKey).toLowerCase(), expiration: String(proposedExpiration(gws.height, gw)),
          nonce: toHex(nonceOf(v.id, attempt)), ...(attempt ? { attempt: String(attempt) } : {}), ...(inv.verify ? { verify: String(inv.verify) } : {}) };   // kanban #4749
        const st = await planStands(plan);
        if (!st.ok) { log(`[payout] ${v.id.slice(0, 16)}: own plan refused - ${st.why}`); out.push({ id: v.id, ...st }); continue; }
        const t = transition(v.id, r ? r.state : null, PAYOUT.PLANNED, { ...FRESH, plan_id: st.planId, federation: payer, plan: JSON.stringify(plan), planned_at: height, attempt }, { plan, release: !!r });
        if (!t.ok) { out.push({ id: v.id, ...t }); continue; }
        markChecked(plan);
        say(recordOf(rowOf(v.id)));
      }
      out.push({ id: v.id, ...(await advance(v.id, plan)) });
    }
    return out;
  }
  // THE LEADERBOARD PAYOUTS: from the payment height (and the vote decided) each guardian of the paying federation in
  // turn plans, signs and submits; PAID once the federation accepts the transaction - the winners' outputs are theirs then
  async function leaderboardRound({ height, feds }) {
    const out = [];
    for (const lb of leaderboards() || []) {
      let r = await earlierAttempts(lb.id);   // kanban #7605
      if (r && DONE.has(r.state)) continue;
      const g = feds.get(lb.federation);
      if (!g || !g.signer || !g.key) continue;
      const i = g.members.indexOf(me);
      const from = Math.max(Number(lb.paymentHeight), Number(lb.decidableAt));
      if (i < 0 || !(Number.isInteger(height) && height >= from + TAKEOVER_BLOCKS * i)) continue;
      if (r && r.state === PAYOUT.PLANNED) { await expireIfDue(r); r = rowOf(lb.id); if (DONE.has(r.state)) continue; }
      const live = !!(r && r.state !== PAYOUT.EXPIRED);
      if (!live && turnOf(g.members, from, height) !== me) continue;    // opened only on its turn (kanban #1159)
      let plan = live ? planOfRow(r) : null;
      if (!plan) {
        const attempt = r ? attemptOf(planOfRow(r)) + 1 : 0;
        const short = (why) => { if (r) return { id: lb.id, ok: false, why: `its plan expired, and now: ${why}` };
          const t = transition(lb.id, null, PAYOUT.SHORT, { why, federation: lb.federation }); if (!t.ok) return { id: lb.id, ...t };
          say({ proposal: lb.id, state: PAYOUT.SHORT, why, federation: lb.federation });
          log(`[leaderboard] ${lb.id.slice(0, 16)}: SHORT - ${why}`); return { id: lb.id, state: PAYOUT.SHORT, why }; };
        const port = await portOf(lb.federation); if (!port) continue;
        const fees = await port.fees();
        const have = unspent(lb.federation);
        const heldSats = have.reduce((t, x) => t + BigInt(x.amountMsat), 0n) / 1000n;
        // rows whose round this seat cannot read (kanban #1409): never a SHORT while they exist - asked again, and another guardian's turn reads them
        const unknownNow = unknownHeld(lb.federation).length;
        // another payout in flight holds whole inputs whose change comes back (kanban #2333): never a SHORT while it does - asked again next pass
        const busy = othersInFlight(lb.federation, lb.id);
        const undecided = () => unknownNow ? { id: lb.id, ok: false, why: `not decided this pass: ${unknownNow} reserve row(s) whose round this seat cannot read` }
          : busy.length ? { id: lb.id, ok: false, why: `not decided this pass: ${inFlightWhy(busy)}` } : null;
        const cap = leaderboardCap({ amountSats: lb.amountSats, reservesSats: heldSats });
        if (!cap.ok) { out.push(undecided() || short(cap.why)); continue; }
        // THE WINNERS (kanban #1153): this seat's own read frozen once, merged with every guardian peer's frozen evidence, so the plan
        // holds every signed round any co-signer counts; each co-signer checks that list on the evidence and persists it before it commits
        const theirs = (await Promise.all((g.peers || []).map(async (p) => { try { return typeof p.winners === 'function' ? await p.winners(lb.id) : null; } catch { return null; } })))
          .filter((x) => x && Array.isArray(x.evidence)).map((x) => x.evidence);
        const w = await winnersBook.union(lb.id, theirs);
        if (!w || !w.ok) { out.push({ id: lb.id, ok: false, why: w ? w.why : 'no winners read' }); continue; }   // read again next pass
        if (!w.winners.length) { out.push(short('the season names no identity to pay')); continue; }
        const winners = w.winners.map((x) => ({ player: x.player, payoutPk: String(x.payoutPk).toLowerCase(), msat: String(x.msat) }));
        const inputs = [];
        inputs.push(...signedInputs(lb.id, lb.federation));   // kanban #6328
        if (!leaderboardAmounts({ inputs, winners, fees }).covers) for (const x of have) {
          if (inputs.some((y) => y.outpoint === x.outpoint)) continue;
          inputs.push({ outpoint: x.outpoint, amountMsat: String(x.amountMsat) }); if (leaderboardAmounts({ inputs, winners, fees }).covers) break;
        }
        const amounts = leaderboardAmounts({ inputs, winners, fees });
        if (!amounts.covers) { out.push(undecided() || short(`the reserves there (${heldSats} sat) do not cover ${lb.amountSats} sat and the fees`)); continue; }
        plan = { kind: 'leaderboard', proposal: lb.id, federation: lb.federation, reserveKey: toHex(g.key), amountSats: String(lb.amountSats), winners,
          rounds: w.pairs, winnersId: w.winnersId, refunds: inputs, changeMsat: String(amounts.changeMsat), nonce: toHex(nonceOf(lb.id, attempt)), ...(attempt ? { attempt: String(attempt) } : {}) };
        const st = await planStands(plan, { evidence: w.evidence });
        if (!st.ok) { log(`[leaderboard] ${lb.id.slice(0, 16)}: own plan refused - ${st.why}`); out.push({ id: lb.id, ...st }); continue; }
        const b = bindWinners(plan, st);
        if (!b.ok) { log(`[leaderboard] ${lb.id.slice(0, 16)}: winners not persisted - ${b.why}`); out.push({ id: lb.id, ...b }); continue; }
        const t = transition(lb.id, r ? r.state : null, PAYOUT.PLANNED, { ...FRESH, plan_id: st.planId, federation: lb.federation, plan: JSON.stringify(plan), planned_at: height, attempt }, { plan, release: !!r });
        if (!t.ok) { out.push({ id: lb.id, ...t }); continue; }
        markChecked(plan);
        say(recordOf(rowOf(lb.id)));
      }
      const port = await portOf(plan.federation);
      if (!port) { out.push({ id: lb.id, ok: false, why: 'no port into that federation' }); continue; }
      const sub = await submit(lb.id, plan, port);
      if (!sub.ok) { out.push({ id: lb.id, ...sub }); continue; }
      const kept = rowOf(lb.id);
      if (kept.state === PAYOUT.PAID) log(`[leaderboard] ${lb.id.slice(0, 16)}: PAID ${plan.amountSats} sat to ${plan.winners.length} winner(s) (tx ${String(kept.txid).slice(0, 16)})`);
      out.push({ id: lb.id, ok: true, state: kept.state, txid: kept.txid });
    }
    return out;
  }
  const payAmountsCover = (have, contractMsat, fees) => payoutAmounts({ inputs: have, contractMsat, fees }).covers;

  // THE MOVES: each one the drained federation's guardians pay, then the destination's guardians claim
  let heldNow = [];
  async function moveRound({ height, feds }) {
    const out = [];
    const called = moves() || [];
    const ids = new Set(called.map((m) => m.id));
    heldNow = movesOpen ? [] : called.map((m) => ({ from: m.from, to: m.to, status: MOVE_HELD }));
    // a move PAID here is claimed by the destination's coordinator, whether or not the drained federation still lists it
    for (const r of db.prepare(`SELECT * FROM reserve_payouts WHERE state = 'PAID'`).all()) {
      const plan = planOfRow(r); if (!plan || plan.kind !== 'move') continue;
      const g = feds.get(plan.to); if (!g || !g.signer) continue;
      const i = g.members.indexOf(me);
      const from = Number(plan.decidableAt) || 0;   // the drain's height, as the plan names it (X's signers checked it)
      if (i < 0 || !(Number.isInteger(height) && height >= from + TAKEOVER_BLOCKS * (i + 1))) continue;
      // THE RECORD HANDED ON FIRST, once a process (kanban #326, measured 2026-10-22: four of A's seats restarted after the PAID
      // record went round and kept no such move - the claim stopped at "3 of 5 guardian seats committed")
      if (!recordResent.has(r.proposal)) { recordResent.add(r.proposal); say(recordOf(r)); }
      out.push({ id: r.proposal, ...(await claimMove(r.proposal, plan)) });
    }
    // the moves the records call for, and those under way here (planned or sent: no longer listed once their inputs are spent)
    const todo = new Map(called.map((x) => { const m = currentMove(x); knownMoves.set(m.id, m); return [m.id, m]; }));   // kanban #2435
    for (const r of db.prepare(`SELECT * FROM reserve_payouts WHERE state IN ('PLANNED', 'SUBMITTING', 'SENT', 'REFUNDING', 'EXPIRED')`).all()) {
      const p = planOfRow(r); if (!p || p.kind !== 'move' || todo.has(r.proposal)) continue;
      const m = moveOf(r.proposal) || { id: r.proposal, from: p.federation, to: p.to, toKey: p.toKey, fromKey: p.reserveKey, decidableAt: Number(p.decidableAt) || 0 };
      todo.set(r.proposal, m);
    }
    for (const m of todo.values()) {
      let r = await earlierAttempts(m.id);
      if (r && (DONE.has(r.state) || r.state === PAYOUT.PAID)) continue;
      const g = feds.get(m.from);
      if (!g || !g.signer || !g.key) continue;
      const i = g.members.indexOf(me);
      if (i < 0 || !(Number.isInteger(height) && height >= m.decidableAt + TAKEOVER_BLOCKS * i)) continue;
      if (r && r.state === PAYOUT.PLANNED) { await expireIfDue(r); r = rowOf(m.id); if (DONE.has(r.state) || r.state === PAYOUT.PAID) continue; }
      // held: nothing is opened, and a plan still PLANNED goes no further (it expires above and frees its inputs); a signature kept is handed in
      if (!movesOpen && (!r || r.state === PAYOUT.PLANNED || r.state === PAYOUT.EXPIRED)) { out.push({ id: m.id, ok: false, why: MOVE_HELD }); continue; }
      const live = !!(r && r.state !== PAYOUT.EXPIRED);
      if (!live && turnOf(g.members, Number(m.decidableAt), height) !== me) continue;    // opened only on its turn (kanban #1159)
      let plan = live ? planOfRow(r) : null;
      if (!plan) {
        const attempt = r ? attemptOf(planOfRow(r)) + 1 : 0;
        const port = await portOf(m.from), to = await portOf(m.to);
        // SAID, NOT SKIPPED (kanban #326, 2026-10-22: B's move to A stayed unplanned with every input right and nothing said)
        if (!port || !to) { out.push({ id: m.id, ok: false, why: `no federation port for ${!port ? 'the drained federation' : 'the destination'}` }); continue; }
        const [fees, gws] = await Promise.all([port.fees(), port.gateways()]);
        const gw = gatewayOf(m.id, m.from, Number(m.decidableAt), gws.gateways, attempt);   // kanban #4330 step 4
        if (!gw) { out.push({ id: m.id, ok: false, why: 'the drained federation has no live gateway to pay through' }); continue; }
        const have = unspent(m.from);
        const amountSats = moveAmountSats(have, gw.sendFeeDefault, fees);
        if (amountSats <= 0n) { out.push({ id: m.id, ok: false, why: 'the reserves there do not cover the fees of a move' }); continue; }
        const invoiceMsat = amountSats * 1000n;
        const contractMsat = contractForInvoice(invoiceMsat, gw.sendFeeDefault);
        const inputs = [];
        for (const x of have) { inputs.push({ outpoint: x.outpoint, amountMsat: String(x.amountMsat) }); if (payoutAmounts({ inputs, contractMsat, fees }).covers) break; }
        // the destination's invoice, through the lowest live gateway of the destination
        const tg = gatewayOf(m.id, m.to, Number(m.decidableAt), ((await to.gateways()) || {}).gateways || [], 0);   // kanban #4330 step 4: the destination's, seated too
        if (!tg) { out.push({ id: m.id, ok: false, why: 'the destination has no live gateway' }); continue; }
        const seedTag = toHex(random(8));   // this attempt's own payment hash (moveSeedFor)
        let inv; try { inv = await to.receiveToKey({ claimPk: fromHex(m.toKey), amountMsat: invoiceMsat, seed: moveSeedFor({ proposal: m.id, seedTag }), gateway: tg.url }); }
        catch (e) { out.push({ id: m.id, ok: false, why: `no invoice from the destination yet: ${e.message}` }); continue; }   // asked again next pass
        plan = { proposal: m.id, kind: 'move', decidableAt: String(m.decidableAt), federation: m.from, to: m.to, toKey: m.toKey, reserveKey: toHex(g.key), lnurl: `move:${m.to}`, amountSats: String(amountSats),
          invoiceMsat: String(invoiceMsat), contractMsat: String(contractMsat), changeMsat: '0', refunds: inputs,
          invoice: inv.invoice, paymentHash: String(inv.paymentHash).toLowerCase(), contractHex: inv.contractHex, gatewayUrl: gw.url,
          gatewayPk: String(gw.modulePublicKey).toLowerCase(), expiration: String(proposedExpiration(gws.height, gw)), nonce: toHex(nonceOf(m.id, attempt)), seedTag,
          ...(attempt ? { attempt: String(attempt) } : {}) };
        const st = await planStands(plan);
        if (!st.ok) { log(`[move] ${m.id.slice(0, 16)}: own plan refused - ${st.why}`); out.push({ id: m.id, ...st }); continue; }
        const t = transition(m.id, r ? r.state : null, PAYOUT.PLANNED, { ...FRESH, plan_id: st.planId, federation: m.from, plan: JSON.stringify(plan), planned_at: height, attempt }, { plan, release: !!r });
        if (!t.ok) { out.push({ id: m.id, ...t }); continue; }
        markChecked(plan);
        say(recordOf(rowOf(m.id)));
      }
      out.push({ id: m.id, ...(await advance(m.id, plan)) });
    }
    void ids;
    return out;
  }
  const holds = async (port, txid) => { try { const s = await port.status({ txid: fromHex(txid), outIdx: 0n }); return !!(s && s.stored); } catch { return false; } };
  async function claimMove(pid, plan) {
    const s = await sign(plan, 'claim');
    if (!s.ok) return s;
    const to = await portOf(plan.to);
    const c = await to.claimIncoming({ contractHex: plan.contractHex, seed: moveSeedFor(plan), payoutPk: fromHex(plan.toKey), nonce: nonceOf(pid, attemptOf(plan), 'claim'), signature: s.signature });
    // accepted is queued (kanban #7756): CLAIMED, and the reserve row, once the destination holds the claim's output, also one handed in on an earlier pass
    if (!(c && c.txid && await holds(to, c.txid))) return refuse(!c || !c.accepted ? `the destination's guardians refused the claim: ${c ? c.error : '?'}` : 'the claim is handed in, and the destination does not hold its output yet: looked at again next pass', 503);
    const msat = String(c.payout && c.payout.msat);
    const t = transition(pid, PAYOUT.PAID, PAYOUT.CLAIMED, { claim_txid: c.txid, claim_msat: msat, why: `claimed into ${msat} msat under the destination's reserve key` },
      { rows: [claimRowOf(plan, c.txid, msat)] });
    if (!t.ok) return t;
    say(recordOf(rowOf(pid)));
    log(`[move] ${pid.slice(0, 16)}: CLAIMED ${msat} msat in ${String(plan.to).slice(0, 8)} (tx ${String(c.txid).slice(0, 16)})`);
    return { ok: true, state: PAYOUT.CLAIMED };
  }

  // A SUBMITTING COORDINATOR ASKS FOR THE RECORD IT MISSED (kanban #4077, state audit 2026-11-12, sm1-settle-5): #2330's record-on-refusal
  // reached only a seat that asks a commit, and a SUBMITTING seat never does - it hands in its kept signature. When another seat carried the
  // same plan to SENT / PAID / REFUNDED while this one was down, its hand-in is refused for good (the inputs spent, output 0 the gateway's),
  // and past the cutoff it "waits for the record" that was broadcast once. It now asks each co-signer an auth commit over the plan's txid:
  // one further along refuses with its signed record, checked by learn as every record; an auth ask never opens a plan at a co-signer.
  async function recordFromCoSigners(pid, plan, txid) {
    const g = guardians().get(plan.federation);
    const was = rowOf(pid);
    for (const peer of (g && g.peers) || []) {
      let a = null;
      try { a = await peer.commit({ plan, kind: 'auth', txid, ...askOf({ ask: 'commit', kind: 'auth', planId: planIdOf(plan), txid }) }); } catch { a = null; }
      if (a && !a.ok && a.record && typeof a.record === 'object' && a.record.proposal === pid) await learn(a.record).catch(() => null);
      const now = rowOf(pid);
      if (now && was && now.state !== was.state) return { ok: true, state: now.state, learned: true };
    }
    return null;
  }
  /**
   * THE PLAN'S TRANSACTION INTO THE FEDERATION (kanban #1159): PLANNED -> SUBMITTING -> SENT (a leaderboard payout: PAID). Its id and the
   * 5-of-7 signature are persisted (SUBMITTING) before it is handed in, so a seat that stops between the hand-in and the record hands in the
   * same transaction again on its next pass - the federation answers an accepted transaction accepted - or finds its output 0 held.
   * `accepted` IS NOT LANDED (kanban #7605): one guardian validated and queued it, and another transaction over the same input may be ordered first. SENT or PAID,
   * the rows and the end of the attempts over its inputs come only when landedOf reads it in the federation; until then it stays SUBMITTING, read every pass.
   */
  async function submit(pid, plan, port) {
    let r = rowOf(pid);
    const before = r.state;
    if (r.state === PAYOUT.PLANNED) {
      const s = await sign(plan, 'tx');
      if (!s.ok) return s.learned ? { ok: true, state: s.state } : s;   // a co-signer's record moved it on (kanban #2330)
      let txid; try { txid = await txidOfPlan(port, plan); } catch (e) { return refuse(`this seat cannot rebuild the transaction it signed: ${e.message}`, 503); }
      if (!txid) return refuse('this seat cannot rebuild the transaction it signed', 503);
      const t = transition(pid, PAYOUT.PLANNED, PAYOUT.SUBMITTING, { txid, submit_sig: toHex(s.signature), why: 'signed by the reserve key; handed to the federation' });
      if (!t.ok) return t;
      r = rowOf(pid);
    }
    if (r.state !== PAYOUT.SUBMITTING) return { ok: true, state: r.state };
    if (before === PAYOUT.SUBMITTING && await landedOf(port, plan)) return booked(pid, plan, r);   // handed in on an earlier pass
    // NOT HANDED IN ONCE ITS PLAN IS DUE TO EXPIRE (kanban #1229, audit 3 #1210 FIXES-10): a coordinator that stopped came back and handed in a
    // signed attempt after its co-signers had expired it and a later attempt had paid from other inputs - a second contract nobody can
    // authorise or refund, or a leaderboard paid twice. Past PLAN_EXPIRY_BLOCKS - SUBMIT_CUTOFF_BLOCKS, with its output 0 not in the
    // federation, the attempt is EXPIRED and its signature dropped; one the federation took moves on as below.
    { const h = tipNow();
      if (Number.isInteger(h) && r.planned_at !== null && r.planned_at !== undefined && h >= Number(r.planned_at) + PLAN_EXPIRY_BLOCKS - SUBMIT_CUTOFF_BLOCKS) {
        let s0 = null; try { s0 = await port.status({ txid: fromHex(r.txid), outIdx: 0n }); } catch (e) { s0 = { error: e.message }; }
        if (s0 && s0.error) { note(pid, PAYOUT.SUBMITTING, `due to expire, and the federation could not be read: ${s0.error}`); return refuse('the federation could not be read: not handed in so late', 503); }
        if (!(s0 && s0.stored)) {
          // its output 0 gone may be a transaction taken and already paid out: an input spent by anything waits for the record, as expireIfDue
          for (const x of plan.refunds || []) {
            let si = null; try { si = await port.status(outpointOf(x.outpoint)); } catch (e) { si = { error: e.message }; }
            if (!si || si.error || !si.stored) {
              if (si && !si.error) { const got = await recordFromCoSigners(pid, plan, r.txid); if (got) return got; }   // kanban #4077
              note(pid, PAYOUT.SUBMITTING, si && si.error ? `due to expire, and the federation could not be read: ${si.error}` : `due to expire, and ${String(x.outpoint).slice(0, 16)}… is spent: waits for the record`); return refuse('due to expire with an input spent: not handed in, waits for the record', 409);
            }
          }
          // NOT HANDED IN AGAIN, AND NOT EXPIRED, UNTIL THE FEDERATION RAN SESSIONS (kanban #1354): an earlier hand-in may sit in its queue
          const w = sessionsPassed(pid, plan);
          if (!w.ok) { note(pid, PAYOUT.SUBMITTING, `${w.why}; not handed in again`); return refuse(w.why, 503); }
          // ITS INPUTS FREED WITH IT (kanban #1663): an EXPIRED record holds no input, as expireIfDue's PLANNED -> EXPIRED - kept, they read spent
          // at this seat and its next attempt here found "the reserves cannot pay it now"; a later attempt locks again what it plans
          const t = transition(pid, PAYOUT.SUBMITTING, PAYOUT.EXPIRED, { submit_sig: null, why: `signed at height ${r.planned_at}, not taken, and due to expire at ${h}: not handed in` }, { release: true });
          if (t.ok) log(`[payout] ${pid.slice(0, 16)}: EXPIRED - attempt ${attemptOf(plan)} signed but not taken before its plan was due to expire`);
          return t.ok ? { ok: true, state: PAYOUT.EXPIRED } : t;
        }
      } }
    let tx; try {
      tx = await port.settle({ claimPk: fromHex(plan.reserveKey), claims: [], refunds: plan.refunds.map((x) => ({ outpoint: outpointOf(x.outpoint), amountMsat: BigInt(x.amountMsat) })),
        payouts: payoutsOf(r), nonce: fromHex(plan.nonce), signature: fromHex(r.submit_sig) });
    } catch (e) { tx = { accepted: false, error: e.message }; }
    if (!(await landedOf(port, plan))) {
      if (tx && tx.accepted) {
        note(pid, PAYOUT.SUBMITTING, 'handed in, and not in the federation yet: looked at again next pass');
        return refuse('the payout is handed in, and the federation does not show it yet: looked at again next pass', 503);
      }
      // kanban #4077: refused and not landed as far as this seat reads - another seat may have carried this plan on; its record is asked for
      const got = await recordFromCoSigners(pid, plan, r.txid); if (got) return got;
      const why = `the guardians refused the payout: ${tx ? tx.error : '?'}`;
      note(pid, PAYOUT.SUBMITTING, `${why} - handed in again next pass`);
      return refuse(why);
    }
    return booked(pid, plan, r);
  }
  // SUBMITTING -> SENT (a leaderboard payout: PAID), only behind landedOf
  function booked(pid, plan, r) {
    const lb = plan.kind === 'leaderboard';
    const rows = [...(lb ? winnerRowsOf(plan, r.txid) : []), ...(BigInt(plan.changeMsat || 0) > 0n ? [changeRowOf(plan, r.txid)] : [])];
    const t = transition(pid, PAYOUT.SUBMITTING, lb ? PAYOUT.PAID : PAYOUT.SENT,
      { why: lb ? `${plan.winners.length} winner(s) paid ${plan.amountSats} sat in the federation` : 'the payout transaction is accepted; the gateway is asked' }, { rows, landed: plan });
    if (!t.ok) return t;
    say(recordOf(rowOf(pid)));
    return { ok: true, state: t.state };
  }
  /**
   * THE REFUND OF AN EXPIRED CONTRACT (kanban #1159): SENT -> REFUNDING -> REFUNDED, the refund's id and signature persisted before it is
   * handed in - handed in again after a stop, or found held at its output 0.
   */
  async function refund(pid, plan, port) {
    let r = rowOf(pid);
    const at = { txid: fromHex(r.txid), outIdx: 0n };
    if (r.state === PAYOUT.SENT) {
      const s = await sign(plan, 'refund', { txid: r.txid });
      if (!s.ok) return s.learned ? { ok: true, state: s.state } : s;   // kanban #2330
      let back; try { back = await txidOfPlan(port, plan, 'refund', { txid: r.txid }); } catch (e) { return refuse(`this seat cannot rebuild the refund it signed: ${e.message}`, 503); }
      if (!back) return refuse('this seat cannot rebuild the refund it signed', 503);
      const t = transition(pid, PAYOUT.SENT, PAYOUT.REFUNDING, { refund_txid: back, refund_sig: toHex(s.signature), why: 'the contract expired unpaid; its refund is handed to the federation' });
      if (!t.ok) return t;
      r = rowOf(pid);
    }
    if (r.state !== PAYOUT.REFUNDING) return { ok: true, state: r.state };
    const fees = await port.fees();
    const back = largestPayoutMsat(fees, BigInt(plan.contractMsat));
    let tx; try {
      tx = await port.settle({ claimPk: fromHex(plan.reserveKey), claims: [], refunds: [{ outpoint: at, amountMsat: BigInt(plan.contractMsat) }],
        payouts: [{ payoutPk: fromHex(plan.reserveKey), msat: back }], nonce: nonceOf(pid, attemptOf(plan), 'refund'), signature: fromHex(r.refund_sig) });
    } catch (e) { tx = { accepted: false, error: e.message }; }
    if (!(await holds(port, r.refund_txid))) {   // accepted is queued (kanban #7756)
      const why = tx && tx.accepted ? 'the refund is handed in, and the federation does not hold its output yet' : `the guardians refused the refund: ${tx ? tx.error : '?'}`;
      note(pid, PAYOUT.REFUNDING, `${why} - handed in again next pass`);
      return refuse(why, 503);
    }
    const t = transition(pid, PAYOUT.REFUNDING, PAYOUT.REFUNDED, { why: `the gateway did not pay; ${back} msat back to the reserve key` },
      { rows: [{ ...changeRowOf(plan, r.refund_txid), outpoint: { txid: fromHex(r.refund_txid), outIdx: 0n }, amountMsat: back, contractId: `payout-refund:${pid}`, item: 'payout refund' }] });
    if (!t.ok) return t;
    say(recordOf(rowOf(pid)));
    return { ok: true, state: PAYOUT.REFUNDED };
  }

  // PLANNED -> SUBMITTING -> SENT -> PAID, or REFUNDING -> REFUNDED when the gateway left the contract to expire
  async function advance(pid, plan) {
    const port = await portOf(plan.federation);
    if (!port) return refuse('this seat reaches no port into that federation', 503);
    const sub = await submit(pid, plan, port);
    if (!sub.ok) return sub;
    let r = rowOf(pid);
    if (r.state === PAYOUT.REFUNDING) return refund(pid, plan, port);
    if (r.state !== PAYOUT.SENT) return { ok: true, state: r.state };
    const at = { txid: fromHex(r.txid), outIdx: 0n };
    const st = await port.status(at);
    // the gateway did not pay before the contract expired: spent back to the reserve key, recorded REFUNDED (no re-try here)
    if (st && st.stored && st.stored.blocksLeft <= 0) return refund(pid, plan, port);
    const a = await sign(plan, 'auth', { txid: r.txid });
    if (!a.ok) return a.learned ? { ok: true, state: a.state } : a;   // kanban #2330: PAID or REFUNDED as a co-signer's record says
    const said = await port.send({ gateway: plan.gatewayUrl, outpoint: at, paymentHash: plan.paymentHash, amountMsat: BigInt(plan.contractMsat), expiration: BigInt(plan.expiration),
      claimPk: plan.gatewayPk, refundPk: fromHex(plan.reserveKey), invoice: plan.invoice, auth: a.signature });
    if (said && said.sent && said.preimage && toHex(sha256(said.preimage)) === plan.paymentHash) {
      const t = transition(pid, PAYOUT.SENT, PAYOUT.PAID, { preimage: toHex(said.preimage), why: `the gateway at ${plan.gatewayUrl} paid ${plan.amountSats} sat to ${plan.lnurl}; its preimage checked` });
      if (!t.ok) return t;
      say(recordOf(rowOf(pid)));
      log(`[payout] ${pid.slice(0, 16)}: PAID ${plan.amountSats} sat to ${plan.lnurl} (tx ${r.txid.slice(0, 16)})`);
      return { ok: true, state: PAYOUT.PAID };
    }
    note(pid, PAYOUT.SENT, `the gateway did not pay yet: ${(said && said.why) || 'no preimage'}`);
    return refuse(`the gateway did not pay yet: ${(said && said.why) || 'no preimage'}`, 503);
  }

  return {
    round, commit, share, learn, planStands, payoutsOfRecord: (rec) => payoutsOf({ plan: JSON.stringify(rec.plan) }),
    stateOf: (pid) => { const r = rowOf(pid); return r ? recordOf(r) : null; },
    /** The moves the records call for that are held here, for an operator: [{ from, to, status }]. */
    heldMoves: () => heldNow,
    movesOpen,
    // A MOVE'S seedTag IS NOT LISTED (kanban #4345, audit #4138): the move's incoming contract seed is taggedHash(move id : seedTag) and its preimage
    // sha256(seed); the move id is public, so a listed seedTag let any gateway or Lightning hop that saw the payment hash take the moved reserve
    // before the destination was funded. The tag travels only in the seats' own records (POST /reserve-payouts, learn); GET /reserve-payouts
    // and every other reader of this list get the plan without it
    list: () => db.prepare('SELECT * FROM reserve_payouts ORDER BY updated_ms DESC').all().map(recordOf)
      .map((x) => (x.plan && x.plan.seedTag !== undefined ? { ...x, plan: (({ seedTag, ...rest }) => rest)(x.plan) } : x)),
    spent: () => new Set(db.prepare('SELECT outpoint FROM reserve_payout_inputs').all().map((x) => x.outpoint)),
    /**
     * The first gateway epoch a payout or move still to be paid reads (its seatings are kept that long, server.js seatingKeepFrom); null: nothing
     * waits, or this seat guards no federation. undefined: NOT KNOWN YET (kanban #6968) - the census is unread, or no pass ran since the start; then
     * no seating may be deleted: a restart once dropped those a waiting payout goes by, 30 s before the first pass could name it. A member without a
     * signer at this moment (the reserve key between two epochs) keeps them too.
     */
    seatingFrom: () => {
      const feds = guardians();
      if (!roundRan || !feds.size) return undefined;
      if (![...feds.values()].some((g) => g && (g.members || []).includes(me))) return null;
      // a held move keeps no seating: it opens no plan, and one opened later reads the seating of a later epoch
      const kept = db.prepare("SELECT * FROM reserve_payouts WHERE state IN ('PLANNED', 'SUBMITTING', 'SENT', 'REFUNDING', 'EXPIRED')").all()
        .filter((r) => movesOpen || !['PLANNED', 'EXPIRED'].includes(r.state) || (planOfRow(r) || {}).kind !== 'move');
      const starts = [...((waiting || passed)() || []), ...(movesOpen ? moves() || [] : []), ...kept.map((r) => ({ id: r.proposal, decidableAt: startOf(planOfRow(r) || {}) }))]
        .filter((x) => x && Number.isInteger(Number(x.decidableAt)) && x.decidableAt !== null && goesSeated(Number(x.decidableAt)) && !DONE.has((rowOf(x.id) || {}).state)).map((x) => epochOfStart(Number(x.decidableAt)));
      return starts.length ? Math.min(...starts) : null;
    },
  };
}
