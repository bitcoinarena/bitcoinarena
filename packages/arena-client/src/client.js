// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE PLAYER'S HALF OF THE PROTOCOL.
//
// The node is a store. It takes rounds, entries, batches and checkpoints and
// refuses the ones that break a rule, and it does not recompute any of them
// WHILE THE RUN IS ON: a daemon stepping the core alongside the player would
// be a second simulator, two engines each with its own idea of the present,
// and nothing to say which one is the game.
//
// So the state hash of a LIVE run has to come from HERE, off the same core the
// player is watching. That is the whole reason this file exists.
//
// After the run is over the node does replay it, in `arena-node/src/replay.js`
// and nowhere else - section 13 makes a result final when five of seven nodes
// agree, and a node that could not replay would be agreeing to whatever it was
// told. That is one simulator run twice over the same inputs, which is the
// only claim determinism ever made; it is not a second engine.
//
// WHAT IT IS NOT. It is not a simulator and it holds no rule: it never decides
// a score, a crater, a hit or a winner. It reads a hash the core produced,
// wraps it in the protocol's own encoding, signs it, and puts it on a socket.
// Every byte that crosses the wire is written by `arena-protocol` - there is
// no second encoder here, and there must never be one, because a wire format
// with two implementations is a wire format with two answers.
//
// WHAT IS INJECTED, AND WHY. The core and the signing function are handed in
// rather than imported. In a browser the core is the bundle already running in
// the page - the very object the game is drawing from - and the session key
// belongs to the run, not to this module; in a test the core is that same
// bundle loaded through `require`. Importing either here would give this file
// an opinion about which core the player is running, which is the one thing it
// must not have.
import { h2hSeatKey, h2hHostKey } from './head-to-head.js';   // kanban #4343
import {
  encodeCheckpoint, decodeCheckpoint, checkpointId, joinSigned, splitSigned,
  NO_PREVIOUS, SIGNED_CHECKPOINT_BYTES,
} from '../../arena-protocol/src/checkpoint.js';
import {
  encodeRoundContract, decodeRoundContract, encodeEntryContract, decodeEntryContract, roundId, entryId, lastTickOfRun,
} from '../../arena-protocol/src/contracts.js';
import {
  GENESIS, decodeTranscript, checkTranscript, transcriptBelongsToEntry, flatten,
} from '../../arena-protocol/src/transcript.js';
import { INPUTS_READ_HEADER, inputsReadHeader } from '../../arena-protocol/src/inputs-read.js';   // kanban #4093
import { batchId, batchTicks, signBatch, encodeInputBatch, joinSignedBatch, splitSignedBatch, SIGNED_BATCH_SIGNATURE_BYTES } from '../../arena-protocol/src/batch.js';
import { centsToTapeUnits } from '../../arena-protocol/src/price-sample.js';
import { fromHex, toHex, sha256 } from '../../arena-protocol/src/hash.js';
import { entryProofDigest, dayEntryPlayerDigest, ENTRY_PROOF_HEADER } from '../../arena-protocol/src/entry-proof.js';
import {
  decodeCheckpointReceipt, receiptId, splitSignedReceipt, SIGNED_RECEIPT_BYTES,
} from '../../arena-protocol/src/receipt.js';
// THE RULE A PLAYER CHECKS AN INVOICE WITH, IMPORTED AND NOT REWRITTEN.
//
// `server.js` says at its own /invoice door that this rule "lives on their
// side too", and until M3.2 item 5 it did not: zero callers here. A second
// formula in the client would be a second opinion about what the player owes,
// which is the one number they are about to part with money over.
import { parseConnection, payInvoice } from './nwc.js';
import { msForTicks } from '../../arena-protocol/src/tick.js';
import { STAKE_NOT_SEEN, START_DEADLINE_TICKS } from '../../arena-protocol/src/constants.js';
import { stakeSeenBy, settlementBy, settlementDecided, feeBpsForRound } from './join.js';
import { handLock, postLockClaim } from './page-lock.js';
import { invoiceQrSvg } from './qr.js';
import { decodeGhost } from '../../arena-protocol/src/ghost.js';
import { TYPE_GHOST } from '../../arena-protocol/src/constants.js';
import { playOwnerDigest } from '../../arena-protocol/src/play-owner.js';   // kanban #3764, #3799
import { discover } from './directory.js';
import { EntryVotes, TOOK, ENTRY_HOME_HEAD_MS } from './entry-elsewhere.js';   // kanban #7028
import { seatsOf } from './seat-identity.js';   // kanban #7630
import { bindsIdentity } from '../../arena-protocol/src/identity-proof.js';
import { READ_MS, readWithOneRetry, reasonUpTo } from './reread.js';   // reasonUpTo: kanban #4017
import { readJsonUpTo } from './item-buy.js';   // kanban #4017
import { NO_SHARES } from '../../arena-protocol/src/handout.js';
import { entryFeeMsat } from '../../arena-protocol/src/fee.js';
import { netStakeMsat } from '../../arena-protocol/src/payout.js';
// EVERY PEER READ OF A RESUME IS BOUNDED TOO (kanban #2720, #1489 r5-play-1): a mark list (GET /checkpoints), a transcript and its batch
// signatures were read whole with arrayBuffer() - one committee seat answering the player's own marks 20,000 times (9 MB) made 40,003
// session-key checks and held a reload 2 s (about 22 s per 100 MB), long enough to end the run as a stall. Each is read up to its cap
// (the stream cancelled past it); a mark list's copies cost no check, records of another round or entry none, and the loop yields.
const CHECKPOINTS_MAX_BYTES = 2 * 1024 * 1024, TRANSCRIPT_MAX_BYTES = 16 * 1024 * 1024, BATCH_SIGS_MAX_BYTES = 1024 * 1024;
async function bytesCapped(r, max) {
  const said = Number(r.headers && r.headers.get ? r.headers.get('content-length') : NaN);
  if (Number.isFinite(said) && said > max) { try { await r.body?.cancel(); } catch { /* gone */ } throw new Error(`${said} bytes is more than ${max}`); }
  if (!r.body || typeof r.body.getReader !== 'function') {   // a stand-in fetch with no body stream (tests); text() only: kanban #4027
    const b = typeof r.arrayBuffer === 'function' ? new Uint8Array(await r.arrayBuffer()) : new TextEncoder().encode(String(await r.text()));
    if (b.length > max) throw new Error(`${b.length} bytes is more than ${max}`); return b;
  }
  const reader = r.body.getReader(); const parts = []; let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > max) { try { await reader.cancel(); } catch { /* gone */ } throw new Error(`more than ${max} bytes`); }
    parts.push(value);
  }
  const out = new Uint8Array(n); let at = 0; for (const p of parts) { out.set(p, at); at += p.byteLength; }
  return out;
}
// ONE NODE'S GET /receipts ANSWER, AT MOST (kanban #2554): the seat's own cap on a peer body (#1550)
const RECEIPTS_MAX_BYTES = 16 * 1024 * 1024;
// THE HOME SEAT'S ANSWERS ARE BOUNDED AS A PEER'S ARE (kanban #4831, audit wf20-e0-page-play-1, gap in #2720): resume()'s and #homeForged's
// GET /transcript, #ownFrames' GET /batch-signatures, recoverReceipts' GET /receipts (without a content-length) and entryFor's/roundFor's
// contract were read whole with arrayBuffer() - one home seat (one seat of n) answering with an endless stream or a gzip bomb filled the
// tab before anything was checked, on every reconnect, refusal and reload. Each is now read with bytesCapped up to the cap its kind has;
// a contract is a few kilobytes, so CONTRACT_MAX_BYTES is far above any honest one.
const CONTRACT_MAX_BYTES = 1024 * 1024;
// AND EVERY OTHER ANSWER OF ONE SEAT THIS FILE READS (kanban #4027, follow-up of #4017 / #3945 / #3946): these were still read whole with
// r.arrayBuffer() or r.json() before their size was looked at, so one seat's gzip answer inflating to ~100 MB was held by the tab. Each is
// read up to its own bound (bytesCapped above, readJsonUpTo for JSON), set from the largest honest answer; over it = that seat did not
// answer. The home seat's /transcript, /batch-signatures, /checkpoints and /receipts take the caps the peers' answers already had (#2720,
// #2554). An answer that is one id (POST /round's and POST /entry's 201) is 32 bytes.
const ID_ANSWER_BYTES_MAX = 1024;
// a contract: the seat's own POST /entry body cap (server.js ENTRY_MAX_BYTES) and the round read's (join.js ROUND_ANSWER_MAX, #3848)
const ENTRY_ANSWER_BYTES_MAX = 64 * 1024;
const ROUND_CONTRACT_BYTES_MAX = 64 * 1024;
// GET /lock-settlement: a state, a txid and a reason, or one such row per federation the round takes (a few hundred bytes each)
const LOCK_SETTLEMENT_BYTES_MAX = 64 * 1024;
// a payee's LNURL pay request and its callback's invoice (LUD-06): the seats' own bound on the same reads (lnurl-read.js LNURL_MAX_BYTES)
const LNURL_ANSWER_BYTES_MAX = 64 * 1024;
// THE PLAYER'S DONATION (M3.2 6e): the split, the failure rule, the LNURL checks.
import { donationSetMatchesRound, splitDonation, donationAfterFailures, donationSetPaysKeys } from '../../arena-protocol/src/donation.js';
import { donationKeysForNetworkId } from '../../arena-protocol/src/donation-keys.js';
import { urlOfLnurl } from '../../arena-protocol/src/bech32.js';
import { payRequestStands, callbackFor, invoiceAnswersPayRequest } from '../../arena-protocol/src/lnurl-pay.js';
import { donationPaidRecord, noteDonationShare } from './donation-pay.js';

/**
 * A FEDERATION ROUND'S STAKE: THE INVOICE COMES FIRST (2026-09-11).
 *
 * Here, and not in join.js, because this is the file that asks a node what a
 * player pays (session-pay.test.js: one file quotes a player). V1's pool is a
 * federation, and an LNv2 invoice's secret belongs to its receiver - held by
 * the guardians threshold-wise, which is the job the player's dealt shares do
 * on a round without one. So no P is chosen and no handout is dealt: a node
 * asks the federation for the round's invoice (`GET /federation-invoice`),
 * and the entry commits to that invoice's hash, with `NO_SHARES` as its
 * shares reference. The amount must be the entry's net stake - the stake less
 * the 2% fee and the player's donation, `netStakeMsat` as at every other door -
 * or the committee's hold check refuses the entry. Measured before (M3.2 6e):
 * this asked for the stake less the fee only, so a 2% donor's entry was joined
 * on a 980000 msat invoice it could never be quoted (it holds 960000).
 */
// ONE SEAT'S /federation-invoice AND /stake ANSWERS ARE READ UP TO A BOUND (kanban #4017, follow-up of #3945 / #3946): both were read
// with r.text() whole, refusal or not - one seat's ~100 MB answer was held on every paid join and every stake watch. A refusal's reason
// is read to reasonUpTo's 4096 bytes. An honest invoice answer is one JSON line: the round id, a payment hash, an amount and a BOLT11
// request (a few hundred to ~2,000 characters with route hints): 64 KiB is over 25 times that. An honest /stake answer is ~130 bytes
// (an entry id, a state, an amount): 4 KiB is 30 times that. Over a bound = that seat did not answer.
export const FEDERATION_INVOICE_BYTES_MAX = 64 * 1024, STAKE_ANSWER_BYTES_MAX = 4 * 1024;
export async function federationStakeFor(round, { nodes, fetcher = fetch, donationMsat = 0n } = {}) {
  const stakeMsat = BigInt((round && round.stakeMsat) || 0n);
  if (!(stakeMsat > 0n)) throw new Error('a round that asks no stake has nothing to invoice');
  const want = netStakeMsat({ stakeMsat, feeMsat: entryFeeMsat(stakeMsat, feeBpsForRound(round)), donationMsat });
  const id = toHex(round.id);
  const refused = [];
  for (const node of nodes || []) {
    const base = String(node).replace(/\/+$/, '');
    try {
      const r = await readWithOneRetry(fetcher, `${base}/federation-invoice?round=${id}${donationMsat ? `&donation=${donationMsat}` : ''}`);
      if (!r.ok) { refused.push(`${base}: ${r.status} ${(await reasonUpTo(r)).trim()}`); continue; }   // kanban #4017: read to a bound
      const said = await readJsonUpTo(r, FEDERATION_INVOICE_BYTES_MAX);
      const hash = fromHex(String(said.paymentHash || ''));
      if (hash.length !== 32) { refused.push(`${base}: a payment hash is 32 bytes`); continue; }
      if (BigInt(said.amountMsat) !== want) {
        refused.push(`${base}: an invoice for ${said.amountMsat} msat, and this round's net stake is ${want}`);
        continue;
      }
      return { federation: true, stakeCommitment: hash, vssSharesRef: NO_SHARES,
        request: said.request, amountMsat: want, node: base };
    } catch (e) { refused.push(`${base}: ${e.message}`); }
  }
  throw new Error(`no node made this round's federation invoice: ${refused.join('; ') || 'no node to ask'}`);
}

/**
 * Five, out of the seven a committee has.
 *
 * Section 13C: the canonical transcript is "the longest checkpoint chain that
 * carries receipts from at least 5 committee nodes". It is a threshold and not
 * a preference - the point of it is that no smaller set of nodes can make a
 * mark count, so an operator cannot spend a short committee as a win.
 */
export const RECEIPTS_FOR_LIVE = 5;
/** How long a mark waits for the whole committee before enough of it will do (#quorumHoldsThrough): well inside the 900-tick first-mark window. */
export const MARK_QUORUM_WAIT_MS = 3000;

/** 2-of-2 on this build's test nets; 5-of-7 on a seven-signer node contract. */
export function receiptsForLive(contract) {
  const slots = contract?.gameVerifySlots ?? contract?.nodes?.length;
  if (slots === 2) return 2;
  return RECEIPTS_FOR_LIVE;
}

/**
 * A checkpoint over the state a core is holding, signed and ready for the wire.
 *
 * `core.hash(st)` is the only thing read out of the simulation, and it is read
 * rather than computed: this file could not produce that number if it wanted
 * to, which is the property that keeps the client a television.
 *
 * The tagged id is what gets signed, never the raw encoding - every other
 * object in this protocol is committed to through its tagged hash, and keeping
 * that means a signature here can never be replayed as a signature over some
 * other object that happens to encode to the same bytes.
 *
 * `previousHash` names the chain head, `NO_PREVIOUS` for the first mark of a
 * round; `inputChainHash` names the batches this state claims to come from,
 * `GENESIS` for a mark taken before any batch was sent, which the node allows
 * by name.
 */
export async function markState(core, st, {
  roundId, entryId, tick,
  previousHash = NO_PREVIOUS,
  inputChainHash = GENESIS,
}, sign) {
  // THE ONE CONVERSION, and it is the client's to make. The core answers in
  // HEX - `hash(st)` returns 64 characters, and the WebGL bridge writes those
  // same characters as ASCII into a caller's buffer - while the protocol's
  // field is thirty-two raw bytes. `fromHex` is the protocol's own, so the two
  // ends of this line agree by construction rather than by two spellings of
  // the same loop.
  return markHashed(core.hash(st), { roundId, entryId, tick, previousHash, inputChainHash }, sign);
}

/**
 * The same mark, from a hash that was already taken.
 *
 * Separated because a checkpoint says where the world was AT A TICK, and the
 * hash therefore has to be read at that tick - not when a queue gets round to
 * it. Whoever takes it early passes it here. It used to be smuggled through a
 * fake core object whose `hash` returned the string it had been handed, which
 * worked and read like a trick; this is the same thing said plainly.
 */
export async function markHashed(hex, {
  roundId, entryId, tick,
  previousHash = NO_PREVIOUS,
  inputChainHash = GENESIS,
}, sign) {
  // Checked rather than trusted: a core that answered anything but 64 hex
  // characters would otherwise be silently truncated or padded into a mark
  // that signs cleanly and commits to the wrong state.
  if (typeof hex !== 'string' || !/^[0-9a-f]{64}$/.test(hex))
    throw new Error(`the core did not answer a state hash: ${String(hex).slice(0, 80)}`);
  const stateHash = fromHex(hex);
  const c = { roundId, entryId, tick, stateHash, inputChainHash, previousHash };
  const id = checkpointId(c);
  // AWAITED, so the browser's own Ed25519 can be used.
  //
  // `crypto.subtle` is async and a vendored JS curve is not - and vendoring
  // one would put a signing implementation in the trust path of the thing
  // that pins money, which is the same objection `tools/bundle.js` records
  // about bundlers. Awaiting a value that is not a promise costs nothing, so
  // a synchronous signer still works exactly as it did.
  return { checkpoint: c, id, bytes: joinSigned(encodeCheckpoint(c), await sign(id)) };
}

/**
 * A player against one node: the two HTTP doors, the socket, and the mark.
 *
 * `fetch` and `WebSocket` are the platform's, in a browser and in Node alike,
 * so this carries no transport dependency of its own.
 */
function agrees(mine, theirs, what) {
  if (theirs.length !== mine.length || mine.some((b, i) => b !== theirs[i]))
    throw new Error(
      `the node calls this ${what} ${toHex(theirs)}, and its contract hashes to ${toHex(mine)}`);
  return mine;
}

/**
 * HOW LONG A CHECKPOINT WAITS FOR EVERY NODE TO HOLD ITS INPUTS, in ms.
 *
 * Longer than the reconnect backoff's 8 s ceiling, so a node that restarts
 * comes back inside it; short enough that a node which never comes back costs
 * a handful of the one-a-second marks, not the run's.
 */
export const MARK_INPUT_WAIT_MS = 10000;

/**
 * HOW MANY BATCHES A BEHIND PEER IS CAUGHT UP WITH AT ONCE.
 *
 * A mark at tick T waits until every committee node holds the inputs before T, so a peer that starts late
 * decides when the player's FIRST mark can go out - and §13B judges that mark against a 900-tick window.
 * Measured on the Daily, one paid entry per line, both seats through the same quick tunnels:
 *
 *   peer round trip                  65 ms (median of 2084)
 *   one batch                        6 ticks (BatchEvery, 10 Hz of a 60 Hz run)
 *   one batch per round trip         92 ticks/s against a player making 60 - a surplus of 32 ticks/s
 *   a seat 2280 ticks behind         71 s to close it, and the run's first mark went out at tick 5940
 *                                    of a window ending at 900: FORFEIT, on a player who paid in 10 s
 *
 * The backlog was never the transport's fault - it was spent waiting for one answer before asking the next
 * question. The frames on a socket are ORDERED, `sendPeer` matches answers to askers in the order they were
 * sent, and the node's own handler queues each frame behind the one before it ("every frame on a socket
 * waits for the one before it", server.js), so a window of them is taken in exactly the order one at a time
 * would have been. Nothing here relaxes what a node checks; it only stops making the client wait a round
 * trip per batch. 32 of them turn that 71 s into about 2 s, and a steady run - which has one new batch to
 * send - is byte for byte what it was.
 */
export const FEED_WINDOW = 32;
/** THE SAME FOR THE HOME SEAT WHEN IT IS BEHIND (kanban #6074): the first batch it lacks goes alone, then so many at a time. */
const HOME_WINDOW = 8;
const BEHIND_ANSWER = 'error the home seat is still being fed the batches it missed';
// A SEAT STILL TAKING THE HANDOUT IS ASKED AGAIN (kanban #828, 2026-11-02 04:05:41Z, both players of round a5fc9c2f): postHandout goes on once enough seats
// took it, the entry goes to one seat, and that seat's handout can still be on its way; its 400 ended the join with the stake already locked. 8 s; any other refusal stands.
// Answers { status, bytes }; each ask is bounded by ENTRY_ANSWER_MS (kanban #3596), and a seat silent past it throws.
export async function postEntry(url, body, { fetcher = (...a) => fetch(...a), tries = 16, waitMs = 500, answerMs = ENTRY_ANSWER_MS, headers = null } = {}) {
  for (let n = 0; ; n++) {
    const r = await entryAnswered(fetcher, url, body, answerMs, headers);
    if (r.status === 201) return r;
    // 5xx is the proxy of a seat that is gone, not the seat's word (kanban #6074): the join asks the other seats, as for silence
    if (r.status >= 500) throw new Error(`the node did not take the entry: its address answered ${r.status}`);
    const said = entryWords(r.bytes);
    // AND A SEAT WHOSE SEATING CERTIFICATE IS STILL ON ITS WAY (the owner's report 2026-11-10 08:54Z, round 0ff01991: the six seats had signed the seating,
    // the certificate reached them after the entry, which came 9 s before the close; the join ended with the stake locked) - asked again the same 8 s
    if (n + 1 >= tries || !/publish the handout first|that round is not seated yet/.test(said)) throw Object.assign(new Error(`the node refused the entry: ${said}`), { status: r.status });
    await new Promise((res) => setTimeout(res, waitMs));
  }
}


/** A peer that refused the entry is asked again after ENTRY_BACKOFF_MS, then twice as long each time, at most ENTRY_BACKOFF_MAX_MS. */
export const ENTRY_BACKOFF_MS = 2000;
export const ENTRY_BACKOFF_MAX_MS = 60000;

/**
 * THE WORD FOR NO CONNECTION, distinct from every word a node says.
 *
 * A node's own refusal arrives as `error ...`. A peer that could not be reached
 * - down, restarting, unroutable - never said anything, and counting it with
 * the refusals put "inputs refused 20" on the line for a daemon that was off.
 * A refusal and a disconnect decide different things (a node that says no is
 * a node that holds something else; one that is gone holds nothing yet), so
 * they are kept apart from the first place they could be confused.
 */
const CLOSED = 'closed: ';
// the home seat's answer while a reconnect resumes it (kanban #4717): a refusal by name, so the peers carry the batch
const RESUMING_ANSWER = 'error the home seat is being resumed: this batch goes to the peers now and to that seat after the resume';
// THE LINK WORD IS THIS CLIENT'S OWN (kanban #3167, wf1489 r1120b refute 12-1): a seat that answered 'closed: ...' as text on
// an open socket had its batch held and asked again for the rest of the run - no resume ran, the socket never closed - and the
// peers never got it. Only this client's own close handler and no-socket paths say CLOSED; a node's text that starts with it is
// that node's refusal and reaches the callers as one.
/** How long a peer seat's answer to a socket-binding step is waited for (kanban #3764, #3799). */
const BIND_WITHIN_MS = 5000;
const nodeSaid = (text) => (text.startsWith(CLOSED) ? `error ${text}` : text);

/**
 * HOW LONG A BATCH WAITS FOR ITS NODE'S ANSWER (kanban #3170, #3172, wf1489 r1120b refute 12-2/12-3): a home seat that kept
 * the socket open and stayed silent on a batch - or answered it with a frame the message handler routes away from the answer
 * queue, a TYPE_GHOST-led one - left that batch's waiter in `said` for good, publishing never settled and the peers stayed
 * at the ticks before it. A node answers a batch in milliseconds; one that has not in this long has refused it, and the
 * batch goes to the peers as any refusal does (#2515).
 */
export const BATCH_ANSWER_MS = 5000;

/**
 * HOW LONG A PEER'S FEED WAITS FOR THE ANSWER TO A BATCH (kanban #3214, wf1489 r1120b refute 12-s2-1): a peer seat that kept its
 * /play socket open and never answered a batch held its feed - and `awaitPeers`, which a batch the home seat refused waits on in
 * #carriedByPeers - for good: `publishing` never settled and the honest home seat got no tick after a first-batch stake wait (0 of
 * 135). A peer that has not answered in this long is read as gone: its link is dropped (every waiter on it hears CLOSED, so no later
 * answer is matched to the wrong batch) and the next batch or mark opens a new one.
 */
export const PEER_ANSWER_MS = BATCH_ANSWER_MS;

/** How long `finish` waits for the held ticks to go out before it ends the run anyway. */
const FINISH_WAIT_MS = 300;
/** How long a batch one seat has taken waits for the other seats' answers (kanban #6126). */
const PEERS_MORE_MS = 500;
/**
 * HOW FAR A RUN MAY BE BEHIND THE ROUND'S CLOCK (protocol 39, constants.js ROUND_CLOCK_VERSION): no seat takes a mark later than that. The seats' MARK_LAG_TICKS (the node's
 * round.js; a test holds this one to it) and the start deadline: 1,500 ticks, 25 s. So long a reloaded page asks for the part of the run only a seat that is away can show.
 */
export const MARK_LAG_TICKS = 600;
/** After this long a reloaded page starts no new try for that part, whatever the device's clock says (kanban #6126). */
const RELOAD_ASKS_MS = 60000;
/** ...and with no seat to be reached (kanban #6126): the player's own line is cut. As long as a mark may still be taken (1,500 ticks, 25 s) and a reconnect takes. */
const FINISH_CUT_MS = 35000;
// HOW OFTEN THE FINAL MARK IS OFFERED AGAIN to a signer node that has not receipted it - a cadence, not a timeout: the
// window is the ruled one (from the ask until the settlement is combined, or the page leaves), and nothing ends it early.
const FINAL_RELINK_EVERY_MS = 1000;
// THE MARKS A SEAT MISSED (kanban #6074): the first of them goes alone - a seat that will not take it says so once - and then this many at a time
const MARK_WINDOW = 8;
const MARK_BACKOFF_MAX_MS = 4000;
/**
 * A SEAT'S WORD THAT IT WILL NEVER TAKE THAT MARK (kanban #6074): it is too far behind the clock (MARK_LAG_TICKS + the start deadline: 1,500 ticks,
 * 25 s, and it only gets older), or the seat holds the entry as FORFEIT, ENTRY_VOID or forked. Every later mark hangs off the one refused.
 */
const MARK_NEVER = /ticks behind (?:the round's|this seat's) clock|refused that mark for lag|^error (?:that first mark is refused: )?FORFEIT|ENTRY_VOID|^error equivocation at tick/;
const MARK_OFF_CHAIN = /does not follow the chain head/;
/** THE FRAME WENT OUT AND NO ANSWER CAME (kanban #6074): that seat may hold it. A link that was down before is no such case. */
// An answer that began and broke off is no word either: the reads say it in their own words and keep the break as the cause (kanban #7690)
const brokeOff = (e) => !!e && (e instanceof TypeError || e.name === 'TimeoutError' || e.name === 'AbortError');
const notReached = (e) => brokeOff(e) || (!!e && brokeOff(e.cause));
const unheard = (a) => typeof a === 'string' && (a.startsWith(CLOSED) ? !/^closed: (?:there is )?no socket/.test(a) : a.startsWith('error the node did not answer'));
/** The core's own words for a run that is over (core rules/gate.js RUN_DELIVERED 1, RUN_WRECKED 2, RUN_MISSED 3), as they read off the state. */
const RUN_ENDING_WORDS = Object.freeze({ 1: 'DELIVERED', 2: 'WRECKED', 3: 'MISSED' });

// HOW LONG THE LOCKS ARE OFFERED TO THE SIGNER NODES IN THE BACKGROUND: past the start deadline (900 ticks, 15 s) a stake
// not yet seen voids the entry anyway; two minutes covers a join held to a round that starts later.
export const LOCK_HAND_MS = 120000;
const LOCK_ACCEPT_HEAD_MS = 3000;   // the lock client's acceptance first; the seats' own check after it

// ONE SEAT'S ANSWER TO POST /entry, BODY INCLUDED, WITHIN ENTRY_ANSWER_MS OR NOT AT ALL (kanban #3596, audit client a7-3-1): measured, one
// committee seat that took POST /entry and never answered held Client.join for good - joinOn's fetch had no deadline, join awaited every
// peer, so the stake lock was handed to no seat and the session never opened. A seat silent past the bound did not take the entry; the
// feed's 'no such entry' path offers it again. The market's submitPick bounds the same door (ENTRY_WAIT_MS).
export const ENTRY_ANSWER_MS = 15000;
/** kanban #3824: the header carrying an entry's proof, made by `sign` (the session key's async signer); null when there is no signer or it fails. */
// kanban #4601: `signPlayer` (the round key's BIP340 signer, a day round's entry only) appends the round key's consent - a day round takes no entry
// without it (entry-proof.js dayEntryPlayerDigest); null from it, or a throw, sends the session key's proof alone and the seats say why.
// kanban #6149: an entry paid from a pocket carries the round key's signature the same way (pocketEntryDigest); a throw with `stop` ends the join here,
// before the entry is out: `entryBytes` what the wallet frame reads before it signs.
export async function entryProofHeadersFor(entryIdBytes, sign, signPlayer = null, entryBytes = null) {
  if (typeof sign !== 'function') return null;
  try {
    const sig = await sign(entryProofDigest(entryIdBytes));
    if (!(sig && sig.length === 64)) return null;
    let tail = null;
    // kanban #4895: the entry id too - a wallet frame signs only the digest it makes itself
    if (typeof signPlayer === 'function') { try { const t = await signPlayer(dayEntryPlayerDigest(entryIdBytes), entryIdBytes, entryBytes); tail = t && t.length === 64 ? t : null; } catch (e) { if (e && e.stop) throw e; tail = null; } }
    return { [ENTRY_PROOF_HEADER]: toHex(sig) + (tail ? toHex(tail) : '') };
  } catch (e) { if (e && e.stop) throw e; return null; }
}
async function entryAnswered(fetcher, url, body, ms = ENTRY_ANSWER_MS, headers = null) {
  let timer;
  const late = new Promise((_, no) => { timer = setTimeout(() => no(new Error(`no answer to the entry within ${ms} ms`)), ms); });
  try {
    return await Promise.race([(async () => {
      const r = await fetcher(url, { method: 'POST', body, ...(headers ? { headers } : {}), signal: AbortSignal.timeout(ms) });
      // kanban #4027: a 201 is the entry's id, read up to ID_ANSWER_BYTES_MAX (over it = no answer); a refusal's words up to reasonUpTo's 4096
      const bytes = r.status === 201 ? await bytesCapped(r, ID_ANSWER_BYTES_MAX) : new TextEncoder().encode(await reasonUpTo(r));
      return { status: r.status, bytes };
    })(), late]);
  } finally { clearTimeout(timer); }
}
const entryWords = (bytes) => new TextDecoder().decode(bytes.subarray(0, 4096)).trim();

// THE HOME SEAT'S SILENCE IS NOT ITS REFUSAL (kanban #3673, state audit #1489 sm1-page-1, regression of #3596): the seat's door runs its
// federation checks (gateways, guardian bonds, fees) BEFORE round.enter and answers 201 after, so a seat slower than ENTRY_ANSWER_MS
// still took the entry - and relayed it to every seat - while join had thrown: the page said "Not joined", the stake lock stayed named in
// an entry every seat held (#1839) and was handed to none, and the entry was voided at the start deadline. A home seat that does not
// answer in time is asked GET /entry?id= (with the peers it relays to) until ENTRY_HELD_WAIT_MS: an entry a seat holds is a joined entry;
// only a seat's own refusal - or no seat holding it by then - ends the join.
export const ENTRY_HELD_WAIT_MS = 60000;
const ENTRY_HELD_EVERY_MS = 1000;
async function entryHeldAnywhere(mine, seats, { until, enough, fetcher = (...a) => fetch(...a) } = {}) {
  const id = toHex(mine), held = new Set(), reading = new Map();
  const read = async (seat) => {
    try {
      const r = await fetcher(`${String(seat).replace(/\/+$/, '')}/entry?id=${id}`, { signal: AbortSignal.timeout(ENTRY_ANSWER_MS) });
      if (r.status !== 200) return;
      agrees(mine, entryId(decodeEntryContract(await bytesCapped(r, ENTRY_ANSWER_BYTES_MAX))), 'entry');   // kanban #4027: read to a bound
      held.add(seat);
    } catch { /* not held, as far as this seat says */ }
  };
  while (Date.now() < until) {
    // a read that stalls holds up no other seat's next one (kanban #7028)
    const next = new Promise((res) => setTimeout(res, ENTRY_HELD_EVERY_MS));
    for (const s of seats) if (!held.has(s) && !reading.has(s)) reading.set(s, read(s).finally(() => reading.delete(s)));
    await Promise.race([Promise.all(reading.values()), next]);
    if (enough([...held])) return true;
    await next;
  }
  // a slow honest seat is heard out before the join is given up
  while (reading.size && !enough([...held])) await Promise.race(reading.values());
  return enough([...held]);
}

// HOW LONG THE JOIN WAITS for the play socket of a new home seat to open, and how long it asks who holds an entry three seats refuse and fewer
// say they took (kanban #7028: an honest seat that took it has relayed it by then)
const HOME_SOCKET_WAIT_MS = 3000;
const ENTRY_RELAYED_WAIT_MS = 3000;

// A SILENT HOME SEAT DOES NOT HOLD THE ROUND'S OPENING (kanban #7630: POST /round had no time limit, so a seat that took the connection and never answered held the player
// for ever, every later tap on the same request). An answer takes 1.4 s; after ROUND_HOME_HEAD_MS the round's other seats are asked beside it, and no seat has longer than
// ROUND_ANSWER_MS, its answer's body included.
export const ROUND_HOME_HEAD_MS = 5000, ROUND_ANSWER_MS = 10000;
const ROUND_SEAT_PROOF_MS = 3000;
const OPENED_ROUNDS = new Map();   // node and round -> { asked, atMs }
function roundOpenedAt(base, contract, mine) {
  const key = `${base}|${toHex(mine)}`;
  if (!OPENED_ROUNDS.has(key)) {
    const stop = new AbortController(); let timer;
    const late = new Promise((_, no) => { timer = setTimeout(() => { no(new Error(`the node did not take the round: no answer within ${ROUND_ANSWER_MS} ms`)); stop.abort(); }, ROUND_ANSWER_MS); });
    const asked = Promise.race([(async () => {
      // A SEAT THAT IS GONE IS NO REFUSAL (kanban #6074): the proxy or tunnel in front of a dead seat answers 5xx for it, or nothing comes back at all
      let r; try { r = await fetch(`${base}/round`, { method: 'POST', body: encodeRoundContract(contract), signal: stop.signal }); } catch (e) { throw new Error(`the node did not take the round: no answer (${(e && e.message) || e})`); }
      if (r.status >= 500) { try { await r.body?.cancel(); } catch { /* gone */ } throw new Error(`the node did not take the round: its address answered ${r.status}`); }
      if (r.status !== 201) throw new Error(`the node refused the round: ${(await reasonUpTo(r)).trim()}`);   // kanban #4017: read to a bound
      return agrees(mine, await bytesCapped(r, ID_ANSWER_BYTES_MAX), 'round');   // kanban #4027: read to a bound
    })(), late]).finally(() => clearTimeout(timer));
    OPENED_ROUNDS.set(key, { asked, atMs: Date.now() });
    asked.catch(() => OPENED_ROUNDS.delete(key));
  }
  return OPENED_ROUNDS.get(key);
}

/**
 * IS THIS THE SESSION KEY'S SIGNATURE (kanban #1567): Ed25519 through the platform's own WebCrypto - the browser's, the
 * one the page's session key signs with, and Node's - so the bundle still carries no curve of its own. A page or a test
 * may hand its own as `verifySession`. Answers false for anything it cannot check.
 */
const SESSION_KEYS = new Map();
export async function verifySessionSignature(signature, message, publicKey) {
  const subtle = globalThis.crypto && globalThis.crypto.subtle;
  if (!subtle) return false;
  try {
    const hex = toHex(publicKey);
    let key = SESSION_KEYS.get(hex);
    if (!key) { key = await subtle.importKey('raw', publicKey, { name: 'Ed25519' }, false, ['verify']); SESSION_KEYS.set(hex, key); }
    return !!(await subtle.verify({ name: 'Ed25519' }, key, signature, message));
  } catch { return false; }
}

/**
 * THE CORE STEPPED THROUGH A TRANSCRIPT, as a seat replays it (arena-node replay.js, core adapter eventsOf): each tick's
 * tape, load, sample and liquidation BEFORE that tick, then its five words. The page's core after a reload is then the
 * state its marks were hashed from, and the run goes on from the tick the node is owed. `core` is the page's sim
 * (step(st, w0..w4), submitTape/Load/Sample/Liquidation(st, ...)). Answers the next tick.
 */
export function catchUpCore(core, st, transcript) {
  const f = flatten(transcript);
  const at = (rows) => new Map(rows.map(([i, ...v]) => [i, v]));
  const tapes = at(f.tapes), loads = at(f.loads), samples = at(f.samples), due = at(f.liquidations);
  for (let i = 0; i < f.ticks.length; i++) {
    if (tapes.has(i)) core.submitTape(st, tapes.get(i));
    if (loads.has(i)) core.submitLoad(st, ...loads.get(i));
    if (samples.has(i)) core.submitSample(st, samples.get(i)[0]);
    if (due.has(i) && core.submitLiquidation) core.submitLiquidation(st, due.get(i)[0]);
    const w = f.ticks[i];
    core.step(st, w[0], w[1], w[2], w[3], w[4]);
  }
  return f.firstTick + f.ticks.length;
}

/**
 * joinsOf's `seats` from a round's draw (kanban #5990): `rows` its committee at the addresses the lobby reaches ([{ node, origin, endpoint }], ARENA_HOSTERS_OF), `committees` the drawn
 * keys (hex) of each committee whose word the round needs. null when one of them is not known: then the entry is waited for as before.
 */
export function roundSeatsOf(rows, committees) {
  if (!Array.isArray(committees) || !committees.length || committees.some((c) => !Array.isArray(c) || !c.length)) return null;
  const at = new Map((rows || []).map((r) => [String(r.node).toLowerCase(), [...new Set([r.origin, r.endpoint].filter(Boolean).map((u) => String(u).replace(/^ws/, 'http').replace(/\/+$/, '')))]]));
  return committees.map((c) => { const keys = [...new Set(c.map((k) => String(k).toLowerCase()))], n = keys.length;
    return { need: n === 7 ? JOINED_ENOUGH : n === 2 ? 2 : Math.floor((2 * n) / 3) + 1, of: keys.map((node) => ({ node, bases: at.get(node) || [] })) }; });
}

/** A round's result needs this many of its seven seats; a free entry held by as many is not kept waiting for a silent one longer than JOIN_GRACE_MS. */
export const JOINED_ENOUGH = 5, JOIN_GRACE_MS = 1500;
/** How long the first seat of a free entry is waited for alone (kanban #7690); a seat answers in 0.1 s. */
export const HOME_QUIET_MS = 400;
/**
 * THE ENTRY AT THE OTHER SEATS: every one is asked at once. Done when all answered, or `needed` took it. A free entry has no such number (Infinity) and waited for the last seat
 * of all: measured on the live seats 2026-12-22 13:24Z, one silent seat held an Orange Pill Run start for 15 s (kanban #5986). It is done JOIN_GRACE_MS after JOINED_ENOUGH took
 * it; the asks still open go on (fetch keepalive), and their answers land in the same list.
 * AND AT ONCE WHEN THE ROUND'S OWN SEATS HOLD IT (kanban #5990, measured 2026-12-22 15:30Z: 13 of 14 nodes had taken an Orange Pill Run entry after 0.1 s, the start waited 0.7 s
 * more for the last): `seats`, the round's drawn committees as [{ need, of: [{ node, bases }] }]. Once `need` different seats of every one of them took it - the number their
 * signatures need, counted by key, so neither a node outside the round nor one seat's second address counts - nobody else is waited for. The count above stays for the rest.
 * `seatsLater`: a promise of `seats` where the committee is still being drawn as the entry goes out (kanban #7690, measured on a new device: all had it after 0.2 s, the start then
 * stood the whole JOIN_GRACE_MS); what was taken by then counts the same way.
 */
export function joinsOf({ peers, joinOn, needed = Infinity, homeTook = 1, keep = () => {}, graceMs = JOIN_GRACE_MS, enough = JOINED_ENOUGH, seats = null, seatsLater = null, homeSeat = null, takers = null, ceilingMs = 0 }) {
  const joins = peers.map((base) => ({ base, ok: false, why: 'no answer yet', pending: true }));
  keep(joins);
  if (!peers.length) return Promise.resolve(joins);
  return new Promise((done) => {
    let answered = 0, took = homeTook, timer = null;   // the home seat took it (0: an unseated home seat refused it, kanban #5956)
    let ceiling = null;
    const end = () => { clearTimeout(timer); clearTimeout(ceiling); joins.roundHolds = roundHolds(); done(joins); };
    let keyAt; const held = new Set(homeTook && homeSeat ? [homeSeat] : []), known = () => { keyAt = new Map((seats || []).flatMap((c) => c.of.flatMap((x) => x.bases.map((b) => [b, x.node])))); }; known();
    const roundHolds = () => needed === Infinity && !!seats && seats.length > 0 && seats.every((c) => c.need > 0 && c.of.filter((x) => held.has(x.node)).length >= c.need);
    if (!seats && seatsLater) seatsLater.then((s) => { if (!s) return; seats = s; known(); for (const j of joins) if (j.ok && keyAt.has(j.base)) held.add(keyAt.get(j.base)); if (roundHolds()) end(); }, () => {});
    peers.forEach((base, i) => joinOn(base).then((j) => {
      joins[i] = j; answered++; if (j.ok) { took++; if (keyAt.has(base)) held.add(keyAt.get(base)); }
      if (answered === peers.length || (takers?.() ?? took) >= needed || roundHolds()) end();
      else if (needed === Infinity && took >= enough && timer === null) timer = setTimeout(end, graceMs);
    }));
    if (ceilingMs) ceiling = setTimeout(end, ceilingMs);
  });
}

export class Client {
  /**
   * A client that reaches a node because Bitcoin says where it is, AND because
   * this round's own contract says that node is one of its committee.
   *
   * The one door the game uses, and everything it refuses it refuses HERE -
   * before the round is opened, before an entry is joined, before a single
   * batch of section 11 input is published. That ordering is the whole point.
   * A proven advertisement for a node with no standing in this round used to
   * be caught at the first receipt, which is one round trip too late: by then
   * the entry contract and the opening batches are on a stranger's disk, and
   * section 11 makes publishing the client's duty, not something it can take
   * back.
   *
   * Asynchronous because the last check is a signature and the browser's
   * Ed25519 is asynchronous. `verify` is injected for the same reason it is
   * injected everywhere else here: the curve belongs to whoever runs the
   * client. The constructor below still takes a bare `base`, because tests and
   * the node's own fixtures talk to a process on localhost that has no bond
   * and never will - and a test that wants the real door calls this one.
   */
  static async at(discovery, { core, sign, signPlayer, verify, verifySession, contract, roundIdGiven, stakeLock, localOk }) {
    if (!contract || !contract.nodes)
      throw new Error('no round contract, so there is no committee to check against');

    // WHICH ROUND, AND WHO SAYS SO. This is checked before anything else,
    // because everything else is checked AGAINST it.
    //
    // Section 25.1 step 1 is "a link, QR, copied round_id - carries nothing",
    // and the "carries nothing" is the point: the id is all the player has,
    // and it is enough, because every id in this protocol is the tagged hash
    // OF the object. So the contract the page hands over must hash to the id
    // the player was given, or it is a different round.
    //
    // Without this the committee check below is circular. The page writes the
    // contract, so the page writes `nodes`, so the page chooses the committee
    // its own advertisement then satisfies - with a real bond, a real merkle
    // proof and a real signature, every one of which would pass. Binding the
    // id costs one hash and makes the whole door mean something: change a
    // single node in that list and the contract hashes to something else.
    //
    // Required, not optional. A player who arrived with no id has nothing to
    // check and there is no safe way to guess one.
    if (!(roundIdGiven instanceof Uint8Array) || roundIdGiven.length !== 32)
      throw new Error('no round id from the player, so there is nothing to '
        + 'check the page\'s contract against');
    const named = roundId(contract);
    if (toHex(named) !== toHex(roundIdGiven))
      throw new Error(`the page offered round ${toHex(named)}, which is not `
        + `the round ${toHex(roundIdGiven)} you were given`);

    // THE CHAIN AND THE BOND ARE ASKED FOR, NEVER ACCEPTED. A ready-made chain
    // or a ready-made proof is refused here rather than verified, because
    // verifying a pair somebody else chose proves only that they agree with
    // each other. This is the door; the library below it will still check
    // anything it is handed, and that is exactly why the door must not hand it
    // what the page said.
    for (const handed of ['chain', 'chains', 'transaction', 'branch', 'position']) {
      if (discovery[handed] !== undefined)
        throw new Error(`the ${handed} must come from a provider, not from whoever `
          + 'opened the page: two things that agree with each other are not Bitcoin');
    }

    // THE ANCHOR FOLLOWS THE ROUND'S NETWORK, read off the contract the round id was just checked against
    // kanban #3125: `localOk` - the caller's (the page: served from a local host), never the discovery's; see directory.js isSocketAddress
    let seen = await discover({ ...discovery, committee: contract.nodes, networkId: contract.networkId, localOk });
    // THE HOME SEAT IS A SEATED ONE (kanban #5956, play test 2026-12-19 21:46Z, Next Block round 328a70e5: 9 drawn, 7 seated; the first bond
    // that proved was a drawn seat the seating left out, the entry went to it alone and it refused it 16 times - "publish the handout first",
    // the handout being dealt to the seated seven - and the join ended with no seated seat holding the entry). `contract.nodes` is the DRAWN
    // committee, so the advert check above passes for an unseated seat. Given the seated keys (`discovery.seated`, the settlement seats the
    // handout is dealt to), a proven endpoint outside them is set aside and the next bond is proved, until a seated one is found; when no
    // bond is a seated seat's, the first proven endpoint stays as before (`homeSeated` false says so: join asks it once and goes on to the others, entry-elsewhere.js).
    const seatedHex = Array.isArray(discovery.seated) && discovery.seated.length
      ? new Set(discovery.seated.map((k) => (typeof k === 'string' ? k.toLowerCase() : toHex(k.key || k)))) : null;
    if (seen.ok && seatedHex && !seatedHex.has(toHex(seen.nodePubkey))) {
      let left = [...(discovery.bonds || [])], tried = seen;
      while (tried.ok && !seatedHex.has(toHex(tried.nodePubkey)) && Number.isInteger(tried.fromBond) && left.length > 1) {
        left = left.filter((_, i) => i !== tried.fromBond);
        tried = await discover({ ...discovery, bonds: left, committee: contract.nodes, networkId: contract.networkId, localOk });
      }
      if (tried.ok && seatedHex.has(toHex(tried.nodePubkey))) seen = tried;
    }
    // WHICH PROVIDER, AND WHY (M3.3-27): `discover` hands back each provider's
    // own refusal, and the door used to drop it - the rehearsal's flake read
    // "only 1 of 2 providers gave a chain" and nothing more.
    if (!seen.ok)
      throw Object.assign(new Error(`no proven endpoint: ${seen.why}`
        + (seen.refused ? ` (${seen.refused})` : '')), { refused: seen.refused, clear: seen.clear === true });   // kanban #6656: a clear no, not a time-out

    // 5A.1 ends the body with "signature - by node_pubkey over all of the
    // above". The tagged id is what is signed, as everywhere else in this
    // protocol, so a signature here can never be replayed as a signature over
    // some other object that happens to encode to the same bytes. Weaker than
    // the bond output's commitment - which already binds this body to money on
    // chain - but it is what says the key the advertisement NAMES is the key
    // that wrote it, and it is listed.
    if (!await verify(seen.signature, seen.advertId, seen.nodePubkey))
      throw new Error(`the advertisement for ${toHex(seen.nodePubkey)} `
        + 'is not signed by the node it names');
    // A CARRIED BOND: its ancestor advertisement and its re-affirmation are signed by the same key, or the
    // endpoint its update names is not that bond's
    for (const c of seen.checks || []) {
      if (!await verify(c.signature, c.message, c.key))
        throw new Error(`${c.what} for ${toHex(c.key)} is not signed by that node`);
    }

    const client = new Client({
      base: seen.endpoint.replace(/^ws/, 'http'), core, sign, verify, ...(verifySession ? { verifySession } : {}),
    });
    // kanban #5956: whether the home seat is one of the seated keys handed (null: none handed, nothing known)
    client.homeKey = toHex(seen.nodePubkey);
    client.seatedKeys = seatedHex ? [...seatedHex] : null;   // kanban #7630
    client.homeSeated = seatedHex ? seatedHex.has(toHex(seen.nodePubkey)) : null;
    if (typeof signPlayer === 'function') client.signPlayer = signPlayer;   // kanban #4601: a day round's entry carries its round key's consent
    // THE CHAIN THIS CALL PROVED, carried on the client so the page can open its NEXT round from it rather than
    // proving the same headers again at a boundary where a starved tab misses the ten seconds (2026-09-18).
    client.provedChain = seen.chain || null;
    client.reusedChain = !!seen.reusedChain;
    // AND EVERY OTHER COMMITTEE NODE, for the checkpoints. Section 10: "a
    // checkpoint is accepted when enough nodes receive it"; section 11: "the
    // client periodically sends batches and checkpoints". The proven endpoint is
    // one node, and the rest arrive as `discovery.nodes` - handed in by the
    // page's own wrapper of this call, from the same list the bridge already
    // asks for the round's randomness; nothing in here reads the page. They
    // need no proof of their own because they are DELIVERY addresses, not
    // trust: an entry and a checkpoint are public, and a receipt only counts
    // once it verifies under a key the round's own contract names. A page that
    // lies here can make a checkpoint fail to go live, never make one live.
    client.deliverTo(discovery.nodes || []);
    // THE PLAYER'S STAKE LOCK, made by the page before the entry was built
    // (W1b), handed to the signer nodes by `join` once they hold the entry.
    if (stakeLock) client.stakeLock = stakeLock;
    return client;
  }

  /**
   * WHERE ELSE A CHECKPOINT GOES: every committee node's base, less this one.
   *
   * Measured 2026-09-10 on the Daily's 2-of-2: every checkpoint reached daemon A
   * alone, B held not even the entry, `receiptsForLive` is 2 there - so the
   * first checkpoint never went live, the head never moved, and every later one
   * was refused as "not following the chain head". 1 stored on A, 0 on B.
   */
  deliverTo(bases) {
    const norm = (u) => String(u).replace(/^ws/, 'http').replace(/\/+$/, '');
    const mine = norm(this.base);
    this.peers = [...new Set((bases || []).map(norm))].filter((b) => b && b !== mine);
    return this.peers;
  }

  constructor({ base, core, sign, verify, verifySession = verifySessionSignature }) {
    this.base = base;
    this.core = core;
    this.sign = sign;
    // THE SESSION KEY'S CURVE, to tell a batch this client signed from one a seat wrote into its own store (kanban #1567).
    // `verify` is the seats' curve (receipts, adverts); this one is the session key's.
    this.verifySession = verifySession;
    // EVERY FRAME THIS CLIENT SIGNED, by batch id (kanban #1567): the only frames it ever publishes again. A resume used to
    // sign whatever the home seat served past `published`, so a seat that appended a forged batch to its own store and
    // refused the next one had the player's own client sign the forgery and feed it to the whole committee.
    this.signedFrames = new Map();
    // A SEAT THAT SERVED THIS ENTRY A BATCH THIS CLIENT NEVER SIGNED: { base, firstTick, why }, null while none has
    this.nodeFault = null;
    this.homeFault = null;
    // Verifying is injected for the same reason signing is: the curve belongs
    // to whoever runs the client, and this file should not decide it.
    this.verify = verify;
    this.sock = null;
    this.connectingSock = null;  // the newest connect() not yet open: the only one that may become `sock` (kanban #2213)
    this.head = NO_PREVIOUS;      // the mark chain head this client has published
    // WHO HAS WITNESSED WHAT. Mark id -> the distinct committee keys that have
    // receipted it. A Set because five receipts from one node is one node
    // saying the same thing five times, and 13C counts NODES.
    this.witnesses = new Map();
    this.batchHead = GENESIS;     // and the input chain's, which is a separate chain
    // EVERY HEAD THE INPUT CHAIN TOOK, with the tick it reaches (kanban #3758): { through, id } in chain order, appended only
    // where batchHead moves on (a batch the peers only might take is not here) and rebuilt from the served chain on resume.
    // A mark names the one that reaches its tick - see `#inputHeadThrough`.
    this.inputHeads = [];
    // WHETHER THIS CLIENT'S OWN INPUTS ARE LANDING. A run whose batches are
    // refused looks exactly like a healthy one from outside - the socket is
    // up and the player is driving - so the fact is counted and the node's
    // own sentence is kept for whoever draws the page.
    this.refusals = 0;
    // Batches answered "stake not seen" - a wallet still paying, not a refusal.
    this.stakeWaits = 0;
    this.stakeWhy = null;
    // How many settlement signer nodes have seen this entry's stake held (23.1 step 5).
    // `stakeCommitted` is a label: it gates nothing. NOT `stakeSeen`, which is a method of this class - a
    // field of that name once hid it and every call threw "this.stakeSeen is not a function".
    this.stakeCount = null;
    this.stakeCommitted = false;
    this.stakePolls = 0;
    this.stakeWatchStopped = false;
    this.stakeWatch = null;         // the running count, so a second start joins it
    // AND WHERE THE STAKE STANDS AFTER THE RUN (MF item 14), asked once it is
    // committed and until every signer node has moved the hold.
    this.settlement = null;
    this.settlementWatch = null;
    this.settlementPolls = 0;
    this.settlementOver = false;
    this.refusedWhy = null;
    this.refusedAt = null;
    this.resynced = false;
    this.recovering = null;
    this.nextTick = 0;            // the tick the node is owed next
    this.loads = [];              // [tick, feeSats, btcHundredths], not yet published
    this.samples = [];            // [tick, price], the live price samples not yet published
    this.tapes = [];              // [tick, p0 .. p63], the live tape not yet published
    this.attests = [];            // [tick, kind, cents, sigs], the committee's word on a sample (0) or the tape (1) (§11)
    this.nodes = [];              // the committee, off the round's own contract
    this.gameVerifySlots = 7;
    this.hold = [];               // ticks waiting to go out
    this.held = 0;
    this.dropped = 0;
    this.maxHold = 0;
    this.chunk = 600;
    this.batchesSent = 0;
    this.marksSent = 0;
    this.marksSkipped = 0;
    // WHAT BECAME OF EACH CHECKPOINT ON THE COMMITTEE. `marksSent` counts a
    // receipt from this client's own node, as it always has; `marksAccepted`
    // counts checkpoints that went LIVE (enough committee nodes receipted
    // them, so the head moved on); `marksRefused` counts checkpoints any node
    // refused, and the node's own words are kept. A refusal was counted as
    // nothing at all, which is how "sent 1, skipped 0" hid three refused.
    this.marksAccepted = 0;
    this.marksRefused = 0;
    this.marksRefusedWhy = null;
    this.peers = [];              // the other committee nodes' bases
    this.peerLinks = new Map();   // base -> { sock, said, opening }
    this.peerJoins = [];
    this.homeKey = null;           // the home seat's key, once Client.at proved it
    this.lockSeats = null;         // kanban #7627: the round's drawn committees at every address known, [[{ node, at }]] (setLockSeats)
    this.roundSeatsLater = null;   // kanban #7690: the same, where they are still being drawn as the entry goes out
    this.roundSeats = null;        // kanban #5990: a free round's drawn committees (roundSeatsOf), so its entry waits for them alone
    this.seatedKeys = null;        // kanban #7630: the seated keys Client.at was handed (hex)
    this.entryOut = false;         // kanban #7630: an entry has gone out from here: from then on only the join moves the home seat (#7028)
    this.homeSeated = null;        // kanban #5956: whether the home seat is one of the seated keys Client.at was handed (null: not known)
    // THE RUN'S INPUTS, FOR THE OTHER COMMITTEE NODES. Measured 2026-09-10 on
    // the Daily: with checkpoints reaching both daemons, B held 0 ticks of
    // either run (A: 588 and 630) - B was receipting runs it could not replay.
    // Every batch this client's node took is kept here, and each peer is fed
    // them in order from where it last answered.
    this.published = [];          // { bytes, through } per accepted batch
    this.peerFeeds = new Map();   // base -> { next, ticks, refused, why, running }
    this.batchesInterrupted = 0;  // own socket closed with a batch in flight (not a refusal)
    this.batchesLandedUnheard = 0; // batches the node took whose answer was lost
    this.peerBatchesRefused = 0;  // a peer node SAID NO to a batch
    this.peerInputsClosed = 0;    // a batch could not reach a peer at all
    this.peerDowns = 0;           // times a peer went from answering to unreachable
    this.marksUnreached = 0;      // marks some peer never received (not refusals)
    this.marksUnreachedWhy = null;
    this.inputWaiters = [];       // marks waiting for every node to hold their inputs
    this.marksWaited = 0;
    this.markWaitMs = MARK_INPUT_WAIT_MS;
    this.markWaiting = null;      // the tick of the mark now waiting for its inputs
    this.marksTimedOut = 0;       // marks never sent: a node did not hold their inputs in time
    this.marksTimedOutWhy = null;
    this.pendingLink = null;      // { id, bytes, tick }: stored by some node, not carried by the committee
    // EVERY MARK OF THE RUN, AND WHERE EACH SEAT STANDS IN THEM (kanban #6074), as `published` and `peerFeeds` are for the batches. Measured before: two
    // seats away for one mark, back at once, refused every mark after it - it went to no seat again once five had it - and with one more seat dead
    // nothing was carried any more.
    this.marks = new Map();       // id (hex) -> { id, bytes, tick, prev }, prev the id (hex) of the mark before it
    this.markFeeds = new Map();   // base -> { at: the newest mark that seat holds (hex; undefined: not known), out, running, ... }
    this.marksCaughtUp = 0;       // marks a seat had missed and took later
    this.marksOut = 0;            // seats that refused a mark of the run for good: asked for no mark any more
    this.marksHeadRecovered = 0;  // heads read back from the nodes after a mark neither carried nor pending
    this.marksRelinked = 0;       // pending links re-sent until the committee carried them
    this.publishing = null;
    this.marking = null;
    this.said = [];
    this.batchAnswerMs = BATCH_ANSWER_MS;
    this.batchesUnanswered = 0;   // batches the home node did not answer within batchAnswerMs (kanban #3170, #3172)
    this.peerAnswerMs = PEER_ANSWER_MS;
    this.peersUnanswered = 0;     // peer links dropped for a batch unanswered within peerAnswerMs (kanban #3214)
    this.homeHolds = 0;           // how many of `published` the home seat holds; the rest the peers carried (kanban #3215)
    this.tabDropped = 0;          // how many of `published` are out of the tab's storage again: five seats hold them (kanban #6126)
    this.homeFeeding = null;      // the one feed of what the home seat missed that is running (kanban #6074)
    this.nobodyReached = false;   // the last batch reached no seat at all: the player's own line (kanban #6126)
    this.carrying = null;         // where in `published` the batch stands that the peers are asked for and nobody has taken yet
    this.homeCaughtUp = 0;        // batches the peers carried that were fed back to the home seat afterwards (kanban #3215)

    // WHAT ARRIVES UNASKED. A GHOSTS frame is not an answer to anything: the
    // node pushes it when somebody else's truck moves, so it cannot go into
    // the queue that pairs replies with requests. Measured before this
    // existed: every message went to `said.shift()`, so a picture arriving
    // while a batch was in flight WAS the answer to that batch - the client
    // read "the node stored N ticks" off 147 bytes of somebody's truck, and
    // the real answer then went to the next request, and so on for the rest
    // of the run. One socket, two kinds, and the type byte says which - the
    // same rule the node applies to what comes the other way.
    this.ghosts = 0;
    this.onGhost = null;
    // WHAT THIS CLIENT ASKED TO BE SHOWN, remembered so a reconnect can ask
    // again. The node keys subscribers BY CONNECTION and a reconnect is a new
    // one, so without this a player who dropped for two seconds came back
    // publishing and blind for the rest of the run - no error and no counter,
    // the pictures just stopped.
    this.watchingWhat = null;
    this.rewatched = 0;

    // THE RECONNECT, which used to live in the jslib where nothing could
    // measure it. `reconnecting` is the one in flight; `drops`, `tries` and
    // `backoff` are what a status line reads. `sleep` and `now` are injected
    // for the same reason `sign` is: a test that had to wait eight real
    // seconds to see the cap would not be run.
    // THE SESSION'S ONE WORD, and it lives here rather than in the page.
    //
    // `opening` until a socket is up, `ready` while one is, `dropped` while
    // the loop is trying, `ended` once the run is over and never anything
    // again. It was the page's before: the page learned `ended` only when
    // `reconnect` answered null, which is the socket-DOWN path - so a VOID
    // that happened with the socket still up (a slow node filling the hold)
    // left the page printing `ready` beside the run's own ENDED VOID. Two
    // words about one session, and the first is the one a reader trusts.
    // Here there is one word, and `node --test` can load the file it is in.
    this.state = 'opening';
    this.reconnecting = null;
    // whether a reconnect's resume (its reads, the re-sent watch) is running on the new socket (kanban #4717): with peers and a chain of
    // this tab's own, batches go to the peers meanwhile and the home seat is fed them after it (#homeCatchUp)
    this.resuming = false;
    this.counting = false;        // `resume` counts what was offered, sent and held: nothing goes out (kanban #6074)
    this.drops = 0;
    this.tries = 0;
    this.backoff = 0;
    this.resumedAt = null;
    this.sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  }

  /**
   * Opens a round, and does NOT take the node's word for what it is called.
   *
   * An id here is the tagged hash of a contract the client itself wrote, so
   * the client can compute it and has no reason to be told it. Taking the
   * answer instead would mean every mark of the round is filed under an id
   * the player cannot show belongs to their own contract - and the whole
   * point of this protocol is that a node is not trusted. The node's answer
   * is still read, and it is read as AGREEMENT: if it names something else,
   * that is a disagreement about which round this is and there is nothing to
   * play until it is settled.
   */
  async openRound(contract) {
    // The committee is in the contract the client itself wrote, so the key a
    // receipt must carry is known before a single mark is sent - no census,
    // no directory, nothing taken on a node's word.
    this.nodes = [...contract.nodes];
    this.boundIdentity = bindsIdentity(contract.protocolVersion);
    this.gameVerifySlots = contract.gameVerifySlots || this.nodes.length;
    if (Number.isInteger(contract.startDeadlineTicks)) this.startDeadlineTicks = contract.startDeadlineTicks;
    const mine = roundId(contract);
    // THE NODE'S ANSWER FOR THIS ROUND IS KEPT FOR THE PAGE (2026-10-02, the join's 2-3 s): POST /round took 1.4 s
    // of a paid join after the stake was locked, and the page can ask it at the click, beside the lock. Kept per node
    // and round, the promise itself; a refusal is not kept, so the session then asks afresh and is told why.
    const { asked, atMs } = roundOpenedAt(this.base, contract, mine);
    if (this.entryOut || !this.peers.length || typeof this.verify !== 'function') return asked;
    let timer;
    const quiet = await Promise.race([asked.then(() => false, () => false), new Promise((res) => { timer = setTimeout(res, Math.max(0, atMs + ROUND_HOME_HEAD_MS - Date.now()), true); })]);
    clearTimeout(timer);
    if (!quiet) return asked;
    // THE NEXT SEAT IN THE SAME TAP (kanban #7630), also with the stake locked: no entry has gone out from here yet, the lock names an entry and no seat, and an entry sent again is
    // the same bytes. The first word that opens the round decides; the silent seat stays among those everything is handed to. Its refusal in words stands
    const next = this.#roundAtNextSeat(contract, mine);
    const first = await Promise.race([asked.then(() => null), next.then((seat) => seat || asked.then(() => null))].map((p) => p.catch(async (e) => {
      if (/^the node refused the round/.test(String(e && e.message))) throw e;
      const seat = await next; if (!seat) throw e; return seat;
    })));
    if (first && !this.entryOut) {
      const was = this.base;
      this.base = first.url; this.homeKey = first.key; this.homeSeated = this.seatedKeys ? true : null;
      this.deliverTo([was, ...this.peers]);
      this.#socketFollowsHome();   // not waited for: the run is not set yet, and join() comes first
    }
    return mine;
  }

  // The first other seat of the round that proved its key (GET /identity) and opened the round, { url, key }, or null. Of the seated keys where Client.at was handed them. A round
  // whose proofs name the host asked (34+) is posted to each as its proof comes; below it a relayed key shows only once all have answered (seatsOf)
  #roundAtNextSeat(contract, mine) {
    const keys = this.seatedKeys || this.nodes, bound = this.boundIdentity, posted = new Set();
    return new Promise((ok) => {
      let open = 1; const end = () => { if (!--open) ok(null); };
      const ask = (url, key) => { if (key === this.homeKey || posted.has(url)) return; posted.add(url); open++; roundOpenedAt(url, contract, mine).asked.then(() => ok({ url, key }), end); };
      seatsOf(this.peers, { keys, verify: this.verify, fetcher: (...a) => fetch(...a), bound, ms: ROUND_SEAT_PROOF_MS, ask: true, onProven: bound ? ask : null })
        .then((seats) => { for (const s of seats) if (s.key) for (const u of s.urls) ask(u, s.key); }).catch(() => {}).then(end);
    });
  }

  /**
   * Joins it. The entry contract carries the session key the marks are signed
   * with, and its id is checked the same way and for the same reason.
   */
  async join(entry) {
    const mine = entryId(entry);
    // THE ENTRY PROOF (kanban #3824): the session key - the one this client signs the marks with - signs the entry id; sent for every round
    // (a seat of an older round ignores the header, a round of ENTRY_PROOF_VERSION or later takes no entry without it). Before the lock is named in the
    // entry: a wallet frame that does not sign it (kanban #6149) leaves the lock free for a try again
    this.entryProofHeaders = await entryProofHeadersFor(mine, this.sign, this.signPlayer || null, encodeEntryContract(entry));   // kanban #4601: and the round key's, given one
    // THE ENTRY THE STAKE LOCK IS NAMED IN, KEPT BEFORE THE ENTRY GOES OUT (kanban #1162): a lock already named in another entry throws here,
    // and this entry is not sent - the seats that took the first refuse the lock under any other
    if (this.stakeLock && typeof this.stakeLock.onNamed === 'function') await this.stakeLock.onNamed(mine, encodeEntryContract(entry), this.entryProofHeaders ? this.entryProofHeaders[ENTRY_PROOF_HEADER].slice(128) : undefined);   // with the player's signature, '' without one
    this.entryOut = true;   // kanban #7630
    this.lockClaimed = [];
    this.claimedAt = new Set();
    const votes = new EntryVotes(async (seat, tries) => {
      await this.#postTo(seat, entry, tries);
      if (!this.claimedAt.has(seat)) this.#claimAt(seat, mine);
    });
    // a refusal says whether every seat the entry went to gave one (`nowhere`): only then may the page say that no seat has it. An entry that went to all
    // seats at once hears each of them out for ENTRY_HOME_HEAD_MS from then on
    const hearUntil = this.stakeLock ? Date.now() + ENTRY_HOME_HEAD_MS : 0;
    const refused = async (e) => { throw Object.assign(e, { nowhere: await votes.refusedByAll(Math.max(0, hearUntil - Date.now())) }); };
    let socket = null;
    // A SILENT FIRST SEAT DOES NOT HOLD A FREE ENTRY (kanban #7690, measured in starts of 3.4 and 7.1 s of Orange Pill Run: 1.9 and 3.7 s were this one seat's answer, then all others
    // took the entry within 0.1 s): after HOME_QUIET_MS the same bytes go to the others too, and it is joined once the round's own drawn seats hold it as its result needs (joinsOf).
    // Only for a round whose seats the page drew and that stakes nothing (`roundSeats`, no lock); with too few of them the votes below decide, as for any entry: each seat's post is the one
    // made here, and the time the home seat was waited for counts
    let waitedMs = 0;
    if (this.roundSeats && !this.stakeLock && this.homeSeated !== false && Array.isArray(this.peers) && this.peers.length) {
      const home = votes.ask(this.base), answered = home.then(() => null, () => null);   // `answered`: read below, or not needed any more
      if (await Promise.race([answered.then(() => false), this.sleep(HOME_QUIET_MS).then(() => true)])) {
        this.joinedEntry = entry;
        const began = Date.now(), first = await Promise.race([this.#joinPeers(Infinity, votes, 0), answered, this.sleep(ENTRY_HOME_HEAD_MS - HOME_QUIET_MS).then(() => null)]);
        if (first && first.roundHolds) { this.playerPubkey = entry.playerPubkey; this.lockClaimed = []; return mine; }
        waitedMs = HOME_QUIET_MS + Date.now() - began;
      }
    }
    try {
      const seat = await votes.take({ home: this.base, homeTries: this.homeSeated === false ? 1 : undefined, others: this.peers, keys: this.nodes, verify: this.verify, bound: this.boundIdentity, fetcher: (...a) => fetch(...a), atOnce: !!this.stakeLock, waitedMs });
      // A SEAT THAT TOOK IT WHEN THE HOME SEAT DID NOT IS THE HOME SEAT FROM HERE (kanban #7028)
      if (seat !== this.base) {
        const was = this.base;
        this.base = seat;
        this.homeKey = null;   // the new home seat's key is not the one Client.at proved: joinsOf counts no key for it
        this.deliverTo([was, ...this.peers]);
        socket = this.#socketFollowsHome();
      }
    } catch (e) {
      // a seat's own refusal stands; silence is asked about (kanban #3673)
      if (!e.unheard && /^the node refused the entry/.test(String(e && e.message))) return refused(e);
      // no other seat to ask: a home seat that named another entry has said what it has
      if (!this.peers.length && /^the node calls this entry /.test(String(e && e.message))) throw e;
      if (!(await entryHeldAnywhere(mine, [this.base, ...this.peers], { until: Date.now() + ENTRY_HELD_WAIT_MS, enough: votes.heldBy(e.agreed) }))) return refused(e);
    }

    // WHO THIS CLIENT JOINED, kept for the ghost field. A reload keeps the
    // player's key (sessionStorage) and draws a NEW entry, so the signer node this tab
    // held before the reload is still in the round, frozen - and it is this
    // player. A field that knew only its entry id kept it as somebody else:
    // measured 2026-09-10, each tab held its own pre-reload signer node as an "other",
    // and the chip named it because its frozen run had gone furthest.
    this.playerPubkey = entry.playerPubkey;

    // THE PLAYER'S CLAIM ON THE ENTRY'S LOCKS beside it (kanban #1897, #1938): what binds the stake and fee lock to this entry and no copy
    // (not waited on: it never throws, and the join's time is the player's - `lockClaimed` holds each seat's answer to come). A seat gets it as soon as
    // it took the entry; here the home seat whose answer was lost
    if (!this.claimedAt.has(this.base)) this.#claimAt(this.base, mine);

    // AND ON EVERY OTHER COMMITTEE NODE, or it refuses this entry's checkpoints
    // as "no such entry" - measured: daemon B answered 404 for every Daily signer node.
    // A node that will not take it is written down, not thrown: this node took
    // the entry, and the run can still be played.
    this.joinedEntry = entry;
    // NOT WAITED ON PAST WHAT THE ROUND NEEDS (kanban #3596): each peer's answer is bounded (ENTRY_ANSWER_MS), and once the home seat and
    // the peers that took the entry are the `needed` seats of the round's stake lock, join goes on - a peer still answering lands in
    // `peerJoins` when it does, and the lock hand-off below asks every seat again until each took the lock. Without a stake lock (no
    // count to go by) every peer's bounded answer is waited for, as before.
    await this.#joinPeers(this.stakeLock && Number(this.stakeLock.needed) > 0 ? Number(this.stakeLock.needed) : Infinity, votes, votes.said.get(this.base)?.voice === TOOK ? 1 : 0);
    // A JOIN THREE SEATS REFUSE AND FEWER THAN THREE BEAR OUT IS NONE (kanban #7028): their reason is thrown
    const against = votes.against();
    if (against && !(await entryHeldAnywhere(mine, votes.seats.flatMap((s) => s.urls), { until: Date.now() + ENTRY_RELAYED_WAIT_MS, enough: votes.heldBy(true) }))) return refused(against);

    // AND THE STAKE LOCK GOES TO EVERY SIGNER NODE NOW THAT THE ENTRY IS THERE (§23.1
    // step 5, W1b). A signer node verifies it in the federation and only then counts
    // the stake; before the entry is joined it has nothing to check it against.
    // The count is kept, not thrown: the round is joined either way, and the
    // stake is committed or not by the signer nodes' own answers.
    if (this.stakeLock) {
      // THE LOCKS GO TO THE SIGNER NODES IN THE BACKGROUND (JOIN-TIME, 2026-10-02: "Join click to the round actually
      // loaded: 2 to 3 seconds at most"; ruled the same day: the stake is confirmed in the background - the signer nodes hold
      // a player's ticks until they have seen it, and an unconfirmed stake by the start deadline voids the entry). The
      // session opens now. The stake lock and the fee lock go to every node at once, and a node that did not take one yet
      // (the federation still accepting the lock, a node slow to answer) is asked again until `needed` took each, or
      // LOCK_HAND_MS passes. `lockHanding` is the whole of it, for a caller that wants to wait.
      this.lockHanding = this.#handLocksUntilTaken(mine);
    }
    await socket;
    return mine;
  }

  // THE PLAY SOCKET GOES WHERE THE HOME SEAT GOES (kanban #7028): the page opens it beside the join (connectFirst), so it is open, or opening,
  // to the seat that was home. The run is not set yet (setRound follows the join), so that socket has carried nothing of it.
  async #socketFollowsHome() {
    if (this.connectingSock) return this.connectingSock.close();   // connect() carries the same attempt to the new seat
    const old = this.sock;
    if (!old) return;
    this.sock = null;
    for (const w of this.said.splice(0)) w(`${CLOSED}the home seat changed`);
    old.close();
    const again = this.connectFirst().then(() => { if (this.watchingWhat) this.watch(this.watchingWhat.round, this.watchingWhat.entry); }).catch(() => {});   // asked for while it was opening
    await Promise.race([again, this.sleep(HOME_SOCKET_WAIT_MS)]);
  }

  // every other seat at once (joinsOf), its post the one EntryVotes has made or makes now; with a full table the takers are counted by seat (kanban #7028),
  // and a seat that keeps saying it is not ready is asked again for longer than ENTRY_ANSWER_MS: the join does not wait for that
  #joinPeers(needed, votes, homeTook = 1) {
    return joinsOf({ peers: this.peers, joinOn: (base) => this.joinOn(base, votes.ask(base, 1)), needed, homeTook, keep: (joins) => { this.peerJoins = joins; }, seats: this.roundSeats, seatsLater: this.roundSeatsLater, homeSeat: this.homeKey,
      takers: () => (votes.full ? votes.of(TOOK).length : null), ceilingMs: ENTRY_ANSWER_MS });
  }

  async #handLocksUntilTaken(mine) {
    const nodes = [this.base, ...this.peers];
    // A LOCK STILL BEING ACCEPTED (OPEN-LIST-2140 item 3: the entry goes out on the lock's submission) is handed over the
    // moment the guardians accept it - measured on 0.0.2498, the backoff's first tries fell before acceptance and the one
    // that took landed late: the 5th of 7 signer nodes verified 3.5 s after PLAY. A lock refused there is handed to nobody.
    // NOT WAITED ON PAST LOCK_ACCEPT_HEAD_MS (playtest 2026-10-24, b2b7ced1: a lock client with too few guardian sockets open never hears the
    // acceptance): the seats are asked from then on - each verifies the lock with the guardians itself - and a refusal stops the handing
    let refused = false;
    if (this.stakeLock.accepted && typeof this.stakeLock.accepted.then === 'function') {
      const first = await Promise.race([this.stakeLock.accepted.then(() => 'yes', () => 'no'), this.sleep(LOCK_ACCEPT_HEAD_MS).then(() => 'late')]);
      if (first === 'no') return { lock: null, feeLock: null };
      if (first === 'late') this.stakeLock.accepted.catch(() => { refused = true; });
    }
    const needed = this.stakeLock.needed;
    const kinds = [{ door: 'lock', fields: this.stakeLock.fields, key: 'lockHanded' }];
    if (this.stakeLock.feeLock) kinds.push({ door: 'fee-lock', fields: this.stakeLock.feeLock.fields, key: 'feeLockHanded' });
    const took = this.lockTook = new Map(kinds.map((k) => [k.door, new Set()]));
    const unheard = this.lockUnheard = new Set(kinds.flatMap((k) => nodes.map((n) => `${k.door} ${n}`)));
    // A MARKET ORDER'S LOCKS ARE HANDED UNTIL ITS ROUND'S ENTRY CLOSES (measured on the regtest stack: three
    // seats refused a stake lock while the federation was still accepting it, the 120 s ran out, and the order sat at 4 of 7
    // seats - a batch needs 5 signers, each holding the order's locks - so it never traded): `handUntilMs` from the page
    const until = Math.max(Date.now() + LOCK_HAND_MS, Number(this.stakeLock.handUntilMs || 0));
    this.lockSettled = () => {
      if (this.lockCommittedSaid || !this.locksHeld() || typeof this.stakeLock.onCommitted !== 'function') return;
      this.lockCommittedSaid = true;
      try { this.stakeLock.onCommitted(mine); } catch { /* the page's bookkeeping, not the signer node's */ }
    };
    // EACH SEAT AT ITS OWN PACE (kanban #7627, live round cbe03ac4: one seat answered after 30.1 s, every other one had the stake at once, the game came late and a delivered run
    // was signed FORFEIT): a seat's answer counts when it comes, and one that hangs holds back neither the count nor the next ask of the others
    await Promise.all(kinds.flatMap((k) => { let pass = 0, said = []; return nodes.map(async (node) => {
      for (let pause = 300, n = 1; ; pause = Math.min(pause * 2, 3000), n++) {
        const r = await handLock({ entryId: mine, fields: k.fields, nodes: [node], needed: 0, door: k.door });
        if (r.committed) took.get(k.door).add(node);
        unheard.delete(`${k.door} ${node}`);
        if (n > pass) { pass = n; said = []; }
        if (n === pass) said.push(...r.said);
        this[k.key] = { ok: took.get(k.door).size >= needed, committed: took.get(k.door).size, needed, said };
        this.lockSettled();
        if (r.committed || refused || Date.now() >= until) return;
        await this.sleep(pause);
      }
    }); }));
    return { lock: this.lockHanded, feeLock: this.feeLockHanded };
  }

  /**
   * DO ENOUGH SEATS HOLD THIS ENTRY'S LOCKS TO GO TO THE GAME (kanban #7627)? The needed ones of every committee of the round (`lockSeats`, [[{ node, at: [address] }]]), counted by key, each
   * with the stake lock and the fee lock: a seat counts no stake before its fee lock is there (server.js waitsForFeeLock). An address that is no seat of the round, or a seat's second one,
   * never counts. The round's seats not known here: once every address has answered, as many as needed with both locks.
   */
  locksHeld() {
    const doors = this.lockTook ? [...this.lockTook.values()] : [], needed = Number(this.stakeLock && this.stakeLock.needed) || 1;
    if (!doors.length) return false;
    if (Array.isArray(this.lockSeats) && this.lockSeats.length && this.lockSeats.every((c) => c.filter((x) => doors.every((d) => x.at.some((u) => d.has(u)))).length >= needed)) return true;
    return !this.lockUnheard.size && [...this.lockTook.get('lock')].filter((u) => doors.every((d) => d.has(u))).length >= needed;
  }

  /** The round's drawn committees, once the page knows them (ARENA_ENTRY_SEATS). */
  setLockSeats(seats) { this.lockSeats = seats; if (this.lockSettled) this.lockSettled(); }

  /**
   * A /play SOCKET SHOWN TO BE THE PLAYER'S (kanban #3764, #3799, follow-up of #3742): a seat keeps a Void learned on a socket as the player's
   * only when the entry's session key signed that socket's nonce (playOwnerDigest over the seat's key, the nonce and the entry id) - every
   * other copy of the same public bytes is 'play-unbound' and waits for the full reach. So once the client knows its entry, each socket asks
   * `nonce`, signs it with the session key and sends `player <entry> <signature>`, once per socket and entry. A seat on an older build
   * answers 'error unknown text message' to both, which changes nothing; a failure is never fatal to the run.
   */
  /**
   * One binding frame on the home socket, answered in order like send() - but not through send(): the binding is no publish, so it takes
   * no place in what paces and watches the publishes (one batch in flight, backpressure.test.js), and it is two short frames per socket.
   */
  #sayOn(sock, message) {
    if (!sock || sock !== this.sock || sock.readyState !== 1) return Promise.resolve('error there is no socket');
    return new Promise((r) => { this.said.push(r); sock.send(message); });
  }

  /**
   * One binding frame on a peer socket, answered in order like sendPeer() - but not through sendPeer(): the binding is no publish, so it
   * takes no place in what paces or watches peer publishes (final-mark-catchup.test.js) and stays on that exact socket.
   */
  #sayPeerOn(link, sock, base, message, within = BIND_WITHIN_MS) {
    if (!link || !sock || link.sock !== sock || sock.readyState !== 1) return Promise.resolve(`${CLOSED}no socket to ${base}`);
    return new Promise((r) => {
      if (!within) { link.said.push(r); sock.send(message); return; }
      let timer = null;
      const waiter = (a) => { if (timer) clearTimeout(timer); r(a); };
      timer = setTimeout(() => {
        timer = null;
        if (!link.said.includes(waiter)) return;
        const waiting = link.said;
        link.said = [];
        if (link.sock === sock) link.sock = null;
        this.peersUnanswered++;
        for (const w of waiting) w(`${CLOSED}the node at ${base} did not answer within ${within} ms`);
        try { sock.close(); } catch { /* already going */ }
      }, within);
      link.said.push(waiter);
      sock.send(message);
    });
  }

  #bindSocket(sock, say) {
    const w = this.where;
    if (!w || !sock) return null;
    if (!this.boundSockets) this.boundSockets = new WeakMap();
    const eh = toHex(w.entryId);
    if (this.boundSockets.get(sock) === eh) return null;
    this.boundSockets.set(sock, eh);
    return (async () => {
      try {
        const a = String(await say('nonce'));
        const m = /^nonce ([0-9a-f]{64}) ([0-9a-f]{64})$/.exec(a.trim());
        if (!m) return false;
        const sig = await this.sign(playOwnerDigest({ seatPubkey: fromHex(m[2]), nonce: fromHex(m[1]), entryId: w.entryId }));
        const r = String(await say(`player ${eh} ${toHex(sig)}`));
        const ok = r.trim() === `player ${eh}`;
        if (!ok && this.boundSockets.get(sock) === eh) this.boundSockets.delete(sock);
        return ok;
      } catch { if (this.boundSockets.get(sock) === eh) this.boundSockets.delete(sock); return false; }
    })();
  }

  /** A socket to another committee node, for checkpoints only. */
  peerLink(base) {
    if (this.gone) return Promise.resolve({ sock: null, said: [], opening: null });
    const had = this.peerLinks.get(base);
    if (had && had.sock && had.sock.readyState === 1) return Promise.resolve(had);
    if (had && had.opening) return had.opening;
    const link = { sock: null, said: [], opening: null };
    link.opening = new Promise((resolve) => {
      const sock = new WebSocket(`${base.replace(/^http/, 'ws')}/play`);
      sock.binaryType = 'arraybuffer';
      sock.addEventListener('message', (e) => {
        const waiting = link.said.shift();
        if (waiting) waiting(typeof e.data === 'string' ? nodeSaid(e.data) : new Uint8Array(e.data));
      });
      // THE UPGRADE HAS A DEADLINE TOO (kanban #4297, audit #4138; a bypass of #3214): a peer that takes the TCP connection and never answers the
      // WebSocket upgrade held sendPeer before its `within` timer was armed - #feed, awaitPeers, mark and finish waited for good (a browser
      // socket has no handshake deadline). Past peerAnswerMs the half-open socket is closed and the link answers with no socket (CLOSED)
      let gaveUp = false;
      const deadline = setTimeout(() => { gaveUp = true; link.opening = null; resolve(link); try { sock.close(); } catch { /* going */ } }, this.peerAnswerMs);
      sock.addEventListener('open', () => { clearTimeout(deadline); if (gaveUp) { try { sock.close(); } catch { /* going */ } return; }
        link.sock = sock; link.opening = null; resolve(link); this.#bindSocket(sock, (m) => this.#sayPeerOn(link, sock, base, m, BIND_WITHIN_MS)); });   // kanban #3764/#3799 with #4297's deadline
      sock.addEventListener('error', () => { clearTimeout(deadline); link.opening = null; resolve(link); });
      sock.addEventListener('close', () => {
        const waiting = link.said; link.said = [];
        for (const w of waiting) w(`${CLOSED}the socket to ${base} closed`);
        if (link.sock === sock) link.sock = null;
      });
    });
    this.peerLinks.set(base, link);
    return link.opening;
  }

  /**
   * One message to another committee node, answered the way `send` answers. With `within` (the feed's batches, kanban #3214) a
   * peer that has not answered in that many ms is read as gone: the link is dropped and every waiter on it hears CLOSED.
   */
  async sendPeer(base, message, within = 0) {
    if (this.gone) return `${CLOSED}no socket, the page is on its way out`;
    const link = await this.peerLink(base);
    if (!link.sock || link.sock.readyState !== 1) return `${CLOSED}no socket to ${base}`;
    return new Promise((r) => {
      if (!within) { link.said.push(r); link.sock.send(message); return; }
      let timer = null;
      const waiter = (a) => { if (timer) clearTimeout(timer); r(a); };
      timer = setTimeout(() => {
        timer = null;
        if (!link.said.includes(waiter)) return;
        const sock = link.sock;
        const waiting = link.said;
        link.said = [];
        link.sock = null;
        this.peersUnanswered++;
        for (const w of waiting) w(`${CLOSED}the node at ${base} did not answer within ${within} ms`);
        try { if (sock) sock.close(); } catch { /* already going */ }
      }, within);
      link.said.push(waiter);
      link.sock.send(message);
    });
  }

  /** The entry to one seat: its answer, or a throw; a 201 that is not this entry's id is no answer (kanban #7028). */
  async #postTo(seat, entry, tries) {
    // another seat's post goes on when the lobby's page is left (keepalive, kanban #5986): joinsOf does not wait for every answer
    const fetcher = seat === this.base ? undefined : (u, o) => fetch(u, { ...o, keepalive: true });
    const a = await postEntry(`${seat}/entry`, encodeEntryContract(entry), { headers: this.entryProofHeaders || null, tries, fetcher });   // with its proof (#3824)
    return agrees(entryId(entry), a.bytes, 'entry');
  }

  /** The player's claim on the entry's locks (kanban #1897, #1938) to one seat that has the entry. */
  #claimAt(seat, id) {
    if (!this.stakeLock || typeof this.stakeLock.claimFor !== 'function') return;
    (this.claimedAt = this.claimedAt || new Set()).add(seat);
    (this.lockClaimed = this.lockClaimed || []).push(postLockClaim({ node: seat, entryId: id, claimFor: this.stakeLock.claimFor }));
  }

  /** Signer nodes this client's entry on one other committee node; `posted`: its post already under way (EntryVotes). */
  async joinOn(base, posted = null) {
    try {
      await (posted || this.#postTo(base, this.joinedEntry, 1));   // bounded (kanban #3596)
      if (!posted || !this.claimedAt?.has(base)) this.#claimAt(base, entryId(this.joinedEntry));   // posted: it was found holding the entry, its own answer lost
      return { base, ok: true, why: null };
    } catch (e) { return { base, ok: false, why: String(e.message).replace(/^the node refused the entry: /, '') }; }
  }

  /**
   * THE SAME INPUTS TO EVERY OTHER COMMITTEE NODE. Section 11: "the client
   * periodically sends batches and checkpoints" - both, to the committee.
   *
   * Each peer is fed the batches this client's node took, IN ORDER, from the
   * first one it has not answered: the node refuses a batch that does not
   * follow its own chain head, so a peer that missed one is caught up rather
   * than skipped past. A repeat is answered "0" and is not an error, so a
   * retry costs nothing. A refusal stops that peer's feed until the next batch
   * or checkpoint tries again, and is counted with the node's own words. The
   * node's answer to a batch is a count of new ticks and is not signed - there
   * is no batch receipt in the protocol to verify - so what is checked is that
   * the answer IS a count, from that node, for that batch.
   */
  pumpPeers() {
    for (const base of this.peers) this.#feed(base);
  }

  /** The clock the peer feeds read (a test sets its own). */
  now() { return Date.now(); }

  peerFeed(base) {
    let f = this.peerFeeds.get(base);
    if (!f) {
      f = { base, next: 0, ticks: 0, refused: 0, closed: 0, down: false, downs: 0,
        why: null, running: null, again: false };
      this.peerFeeds.set(base, f);
    }
    return f;
  }

  #feed(base) {
    const f = this.peerFeed(base);
    if (f.running) { f.again = true; return f.running; }
    // A PEER THAT REFUSED THE ENTRY IS LEFT ALONE UNTIL ITS BACKOFF IS OVER (2026-10-16: "Lower the amount of
    // concurrent connections and network load"): measured on live UI 154, three peers that answer the entry 400 were sent every
    // batch and the entry again at each one - a refused POST /entry every 1-2 s for the whole round
    if (f.entryBackoffUntil && this.now() < f.entryBackoffUntil) return Promise.resolve();
    f.running = (async () => {
      do {
        f.again = false;
        while (f.next < this.published.length) {
          // ASKED AS A WINDOW, READ AS A QUEUE (`FEED_WINDOW`). The frames go out back to back and the
          // answers are read in the order they were asked for, which is the order the node takes them in.
          // A steady run has one batch to send and this is one frame, as before; a peer that is behind
          // stops costing a round trip per batch of it.
          // ONE FRAME to a peer that refused the entry: its answer says whether it holds it now; the window once it does
          const window = this.published.slice(f.next, f.next + (f.entryRefused && f.entryBackoffUntil ? 1 : FEED_WINDOW));
          // each answered within peerAnswerMs: a silent peer is a dropped link, not a feed held for good (kanban #3214)
          const asked = window.map((one) => ({ one, said: this.sendPeer(base, one.bytes, this.peerAnswerMs) }));
          // EVERY ANSWER IS READ, INCLUDING THE ONES AFTER A REFUSAL. They are already on the wire, and a
          // promise nobody reads would leave `sendPeer`'s queue matching the next batch to this one's
          // answer. `stop` is what the old `return` said: the feed ends at the first batch that did not
          // land, `f.next` stays on it, and the next batch or mark asks again from exactly there.
          let stop = null;
          for (const { one, said } of asked) {
            const a = await said;
            if (stop) continue;
            // NO CONNECTION IS NOT A NO: counted as closed, and as one drop per
            // time the peer went away, never as a refusal. The feed stops and
            // the next batch or mark tries again, exactly as it did.
            if (typeof a === 'string' && a.startsWith(CLOSED)) {
              f.closed++;
              this.peerInputsClosed++;
              if (!f.down) { f.down = true; f.downs++; this.peerDowns++; }
              f.why = a;
              stop = 'closed';
              continue;
            }
            // A PEER THAT HAS NOT SEEN THE STAKE YET is waiting too: the feed
            // stops uncounted and the next batch or mark asks it again.
            if (typeof a === 'string' && a.startsWith(`error ${STAKE_NOT_SEEN}`)) {
              f.why = a;
              stop = 'waiting';
              continue;
            }
            if (typeof a !== 'string' || !/^[0-9]+$/.test(a)) {
              f.refused++;
              this.peerBatchesRefused++;
              f.why = typeof a === 'string' ? a : `${a.length} bytes where a tick count was due`;
              stop = /no such entry/.test(f.why) ? 'no entry' : 'refused';
              continue;
            }
            f.down = false;
            f.next++;
            f.ticks = one.through;
            this.#wakeMarks();
          }
          // A NODE THAT LOST THE SIGNER NODE IS GIVEN IT AGAIN; the next feed retries.
          if (stop === 'no entry' && this.joinedEntry) {
            const j = await this.joinOn(base);
            if (j.ok) { f.entryBackoffMs = 0; f.entryBackoffUntil = 0; }
            else {
              // refused: asked again after 2 s, then twice as long each time, at most ENTRY_BACKOFF_MAX_MS
              f.entryBackoffMs = Math.min(ENTRY_BACKOFF_MAX_MS, f.entryBackoffMs ? f.entryBackoffMs * 2 : ENTRY_BACKOFF_MS);
              f.entryBackoffUntil = this.now() + f.entryBackoffMs;
              f.entryRefused = (f.entryRefused || 0) + 1;
              f.why = `the entry refused: ${j.why}`;
            }
          }
          if (stop) return;
        }
      } while (f.again);
    })().finally(() => { f.running = null; });
    return f.running;
  }

  /**
   * THE FINAL MARK, RE-OFFERED (ruled 2026-09-23): the same object - its parent and tick the ones `finish` asked - to
   * every signer node that has not receipted it, feed first, once a second, from the ask until every signer node
   * holds it, the page leaves, or the round's settlement is combined. Never a second mark; never after the combine.
   */
  async #catchUpFinal() {
    if (this.catchingUp) return this.catchingUp;
    this.catchingUp = (async () => {
      for (;;) {
        const link = this.finalLink;
        if (!link || this.leftPage) return 'left';
        if (this.witnessed(link.id) >= this.nodes.length) return 'receipted';
        if (await this.#combined()) return 'combined';
        try {
          const got = await this.#relink(link);
          // WHAT A SIGNER NODE THAT HAS NOT RECEIPTED IT SAID, kept for the status line and a reader.
          this.finalRelinkWhy = [...got.refused, ...got.unreached].join('; ') || null;
        } catch (e) { this.finalRelinkWhy = e.message; }
        this.finalRelinks = (this.finalRelinks || 0) + 1;
        if (this.witnessed(link.id) >= this.nodes.length) return 'receipted';
        // kanban #6074: every seat has it or will never take it, so nobody is left to ask
        { const all = [this.base, ...this.peers].map((b) => this.markFeed(b)); if (all.some((f) => f.out) && all.every((f) => f.out || f.at === toHex(link.id))) return 'the rest will not take it'; }
        await new Promise((r) => { const t = setTimeout(r, FINAL_RELINK_EVERY_MS); if (t.unref) t.unref(); });
      }
    })().then((why) => { this.finalCatchUp = why; this.catchingUp = null; return why; });
    return this.catchingUp;
  }

  /** Whether the round's settlement is combined, as this client's own node answers it (none for a free round). */
  // NOT ON ONE SEAT'S WORD (kanban #3360, audit play-a6-2-1, high): the home seat answering an unsigned {"state":"ACCEPTED"} as the run
  // finished ended the catch-up before its first re-offer - a peer one feed behind never got the final mark, and the honest DELIVERED run
  // closed on the previous carried mark. Now more than half of the committee's seats this client reads (its node and its peers) must say so.
  // ONE VOTE PER HOST (kanban #4343, audit #4138 n91-fixbypass-client-1, bypass of #3360): one seat listed under extra paths or another letter case
  // of its host was as many voters. Each address is asked once (h2hSeatKey); a host's addresses settle among themselves (most of them, as #3753's
  // seatsByHost), and more than half of the hosts must say combined - on a round whose seats all sit on one host, as before, most addresses.
  async #combined() {
    const bases = [...new Map([this.base, ...(this.peers || [])].map((b) => [h2hSeatKey(b), b])).values()];
    const said = await Promise.all(bases.map(async (base) => {
      try {
        const r = await fetch(`${base}/lock-settlement?round=${toHex(this.where.roundId)}`, { signal: AbortSignal.timeout(4000) });
        if (!r.ok) return false;
        const s = await readJsonUpTo(r, LOCK_SETTLEMENT_BYTES_MAX);   // kanban #4027: read to a bound
        return !!s && (s.state === 'SUBMITTING' || s.state === 'ACCEPTED');
      } catch { return false; }
    }));
    const hosts = new Map();
    bases.forEach((b, i) => { const k = h2hHostKey(b), h = hosts.get(k) || { yes: 0, n: 0 }; h.n++; if (said[i]) h.yes++; hosts.set(k, h); });
    const yes = [...hosts.values()].filter((h) => h.yes * 2 > h.n).length;
    if (hosts.size === 1) return said.filter(Boolean).length * 2 > bases.length;
    return yes * 2 > hosts.size;
  }

  /** Every peer's feed settled - for tests and for measuring the lag. */
  async awaitPeers() {
    for (;;) {
      const running = [...this.peerFeeds.values()].map((f) => f.running).filter(Boolean);
      if (!running.length) return;
      await Promise.all(running.map((p) => p.catch(() => {})));
    }
  }

  /** How far each peer holds this run's inputs, against this client's node. */
  peerBatches() {
    return [...this.peerFeeds.values()].map(({ base, ticks, refused, closed, down, downs, why }) =>
      ({ base, ticks, lag: this.nextTick - ticks, refused, closed, down, downs, why }));
  }

  /** Has every committee node answered that it holds this run's inputs before `tick`? */
  /**
   * THE INPUT HEAD A MARK AT `tick` NAMES (kanban #3758): the first batch of this client's chain that reaches the tick, so the
   * replay that mark commits to runs through every input before it (#3567 ends a close there). Not the newest head: a batch
   * past the mark may not have reached a peer yet, and a seat refuses a mark naming inputs it has not seen. The mark waits until
   * the peers hold every tick before it, so they hold this one. No batch yet (a mark at the join tick): GENESIS.
   */
  #inputHeadThrough(tick) {
    for (const h of this.inputHeads) if (h.through >= tick) return h.id;
    return this.inputHeads.length ? this.inputHeads[this.inputHeads.length - 1].id : GENESIS;
  }

  #holdsThrough(tick) {
    if (this.nextTick < tick) return false;
    for (const base of this.peers) if (this.peerFeed(base).ticks < tick) return false;
    return true;
  }

  /**
   * ENOUGH OF THE COMMITTEE HOLDS THEM (kanban #827, measured 2026-10-31 12:48Z, round d1d3701c: five of six signers held both players' inputs, the sixth's
   * stake-lock read stalled two minutes, every first mark waited for it and both runs were FORFEIT at the 900-tick window). A mark needs RECEIPTS_FOR_LIVE
   * receipts to count, so that many holders can carry it: after MARK_QUORUM_WAIT_MS it goes without the rest, who stay on the feed and take the later marks.
   */
  #quorumHoldsThrough(tick) {
    const size = this.peers.length + 1;
    const need = size <= 2 ? size : Math.min(RECEIPTS_FOR_LIVE, size);
    if (size === need || this.nextTick < tick) return false;
    let held = 1;
    for (const base of this.peers) if (this.peerFeed(base).ticks >= tick) held++;
    return held >= need;
  }

  /** A mark's end, counted. */
  #marked(r, tick) {
    if (r.timedOut) {
      this.marksTimedOut++;
      this.marksTimedOutWhy = `tick ${tick}: ${r.behind.join('; ')}`;
    }
    if (r.skippedForLink || r.skippedNoSocket) this.marksSkipped++;
    if (r.answer === 'receipted') this.marksSent++;
    if (r.live) this.marksAccepted++;
    if (r.refused && r.refused.length) { this.marksRefused++; this.marksRefusedWhy = r.refused.join('; '); }
    if (r.unreached && r.unreached.length) {
      this.marksUnreached++;
      this.marksUnreachedWhy = r.unreached.join('; ');
    }
    this.marking = null;
    return r;
  }

  /**
   * THE RUN'S FIRST MARK (kanban #7645, live round f5825a85: three seats stood still around the start; each try waited 10 s, was sent to nobody, and the next one had its own tick: 60, 720, 1380,
   * and past 900 it is FORFEIT). It goes out as every mark: when every seat holds its inputs, or five of them after MARK_QUORUM_WAIT_MS. Until then each due mark is kept, unsigned, none past the start
   * deadline, and the newest that five hold is signed and sent, once: a seat takes a mark for 25 s from its tick, so the newest still reaches the seats that come back late. NOT TO FEWER: five carry a mark.
   * (The home seat counts as holding what it was sent, as for every mark, #quorumHoldsThrough: away itself, it makes that four.)
   */
  #firstMark(stateHash, tick, inputChainHash, where) {
    const joined = this.joinedEntry && Number.isInteger(this.joinedEntry.joinTick) ? this.joinedEntry.joinTick : 0;
    const w = this.firstWait = { marks: [{ stateHash, tick }], last: joined + (this.startDeadlineTicks ?? START_DEADLINE_TICKS), look: () => {} }, since = Date.now(); let seen = null, moved = 0;
    const pick = () => {
      // what every seat holds, at once; after the wait what five hold: one seat that stops at an old tick does not draw the choice back to it (found by a critic)
      const held = w.marks.filter((m) => this.#holdsThrough(m.tick) || (Date.now() - since >= MARK_QUORUM_WAIT_MS && this.#quorumHoldsThrough(m.tick)));
      if (!held.length) return null;
      if (Date.now() - since < 2 * MARK_QUORUM_WAIT_MS) return held[0];   // as ever, the one that has waited, while the wait is an ordinary one
      // SEATS THAT WAKE TAKE THE RUN IN ORDER (found by the tables): for a moment tick 60 is the newest five hold, 26 s old and refused by all. So not while that moves on, unless it is as good as the newest there is
      const best = held.at(-1);
      if (best !== seen) { seen = best; moved = Date.now(); }
      return w.marks.at(-1).tick - best.tick <= 60 || Date.now() - moved >= 1000 ? best : null;
    };
    return new Promise((resolve, reject) => {
      let n = 0;
      const t = setInterval(() => {
        // after the run's end no new batch feeds a seat that comes back: it is fed from here
        if (this.finishing && ++n % 4 === 0) for (const b of this.peers) if (this.peerFeed(b).ticks < w.last && !this.peerFeed(b).running) this.#feed(b).catch(() => { /* asked again */ });
        w.look();
      }, 250);
      if (t.unref) t.unref();
      w.look = () => {
        const gone = this.firstWait !== w || this.leftPage || this.ending === 'VOID', m = gone ? null : pick();
        if (!gone && !m) return;
        clearInterval(t); w.look = () => {}; if (this.firstWait === w) this.firstWait = null; this.markWaiting = null;
        if (gone) { resolve(null); return; }
        if (!this.#holdsThrough(m.tick)) this.marksWithoutEvery = (this.marksWithoutEvery || 0) + 1;
        this.marking = this.mark(m.stateHash, { roundId: where.roundId, entryId: where.entryId, tick: m.tick, inputChainHash: inputChainHash || this.#inputHeadThrough(m.tick) })
          .then((r) => this.#marked(r, m.tick)).catch((e) => { this.marking = null; throw e; });
        this.marking.then(resolve, reject);
      };
      w.look();
      if (this.firstWait === w) { this.marksWaited++; this.markWaiting = tick; const d = this.drain(); if (d && d.catch) d.catch(() => {}); }
    });
  }

  /** Which committee nodes do not yet hold the inputs before `tick`, and how far they got. */
  #behind(tick) {
    const out = [];
    if (this.nextTick < tick) out.push(`${this.base} holds inputs before tick ${this.nextTick}`);
    for (const base of this.peers) {
      const f = this.peerFeed(base);
      if (f.ticks < tick)
        out.push(`${base} holds inputs before tick ${f.ticks}${f.why ? ` (${f.why})` : ''}`);
    }
    return out;
  }

  /**
   * THE PENDING LINK AGAIN, THE SAME BYTES, TO EVERY NODE.
   *
   * A node that already stored it answers with the receipt it issued (a repeat
   * writes nothing and is not an error); a node that missed it stores it now.
   * Each receipt is checked the way every receipt is, and when the committee
   * carries it `readReceipt` moves the head onto it.
   */
  async #relink(link = this.pendingLink) {
    // FEED FIRST, FOR THE FINAL MARK (ruled 2026-09-23): a peer behind on the inputs that mark commits to is fed from
    // the first batch it never answered - its feed restarts here, not only on a new batch that will never come - and
    // is offered the same mark only once it holds them. Nothing past the mark's tick exists to send: recording stopped.
    // EACH SEAT ON ITS OWN (kanban #7561, a red model run): all of them were fed before any was offered the mark, so one with a 2 s round trip that lacked the whole run kept the end mark from four
    // seats that were ready, past the 25 s it is taken in. Those that hold the inputs are asked now, each other one as soon as it does (#endBeside).
    // A SEAT THAT LACKS MARKS BEFORE THIS ONE GETS THOSE FIRST, on its own feed (kanban #6074); the others are asked as ever
    const mark = this.#keepMark(link.bytes);
    const all = link.final ? this.#endBeside(mark) : [this.base, ...this.peers];
    const bases = all.filter((b) => this.#nextInLine(b, mark));
    const behind = all.filter((b) => !bases.includes(b));
    for (const b of behind) this.#feedMarks(b, mark);
    // EACH ANSWER WITHIN ITS DEADLINE (kanban #4150, audit #4138): a home seat that keeps its socket open and stops answering held this
    // relink - and with it the final mark - for good; the batches had their deadline (#3170/#3172), the marks did not
    const answers = await Promise.all(bases.map((b) => this.#sendMark(b, link.bytes)));
    const refused = [];
    const unreached = [];
    answers.forEach((a, i) => {
      if (typeof a === 'string') {
        (a.startsWith(CLOSED) ? unreached : refused).push(`${bases[i]}: ${a}`);
        return;
      }
      try { this.readReceipt(a, link.id); this.#tookMark(bases[i], mark); } catch (e) { refused.push(`${bases[i]}: ${e.message}`); }
    });
    this.#afterMarkAnswers(bases, answers, mark);
    await this.#untilCarried(mark, all);
    for (const b of behind) this.#saidBehind(b, mark, refused, unreached);
    const live = this.live(link.id);
    if (live) this.#headTo(link.id);
    if (live && this.pendingLink && this.pendingLink.id === link.id) { this.pendingLink = null; this.marksRelinked++; }
    // kept only because a seat might have been about to store it (kanban #6074): each such seat has said no, so nobody holds it and the next mark takes its place
    else if (this.pendingLink === link && (link.onItsWay || link.unheard) && this.witnessed(link.id) === 0 && !this.#mayBeHeld(mark)
      && (link.onItsWay || []).every((f) => !f.running && f.at !== mark.key && f.why && !f.why.startsWith(CLOSED))) this.pendingLink = null;
    return { live, refused, unreached, tick: link.tick, witnessed: this.witnessed(link.id) };
  }

  /**
   * THE END MARK TO THE SEATS THAT LACK INPUTS: each is given them, then the mark, beside all others and once at a time. Answers the seats that hold them now.
   * THE HOME SEAT TOO (kanban #6126): with two other seats dead it is the fifth, and after the run's end nothing else gives it the last batches.
   */
  #endBeside(mark) {
    if (!this.peers.length) return [this.base];
    const all = [this.base, ...this.peers], ready = all.filter((b) => this.#inputsAt(b) >= mark.tick && !(b === this.base && this.#homeDown()));
    for (const b of all) {
      const f = this.markFeed(b);
      if (ready.includes(b) || f.ending || f.out) continue;
      f.ending = (b === this.base ? this.#homeAgain() : this.#feed(b)).then(() => (this.#inputsAt(b) >= mark.tick ? this.#feedMarks(b, mark) : null)).catch(() => { /* asked again in a second */ }).finally(() => { f.ending = null; });
    }
    return ready;
  }

  /** A mark of this run kept for the seats that will miss it (kanban #6074): { id, bytes, tick, prev }. The same mark again changes nothing. */
  #keepMark(bytes) {
    const c = decodeCheckpoint(splitSigned(bytes).body);
    const id = checkpointId(c);
    const key = toHex(id);
    let m = this.marks.get(key);
    if (!m) { m = { id, key, bytes, tick: c.tick, prev: toHex(c.previousHash), unheard: new Set() }; this.marks.set(key, m); }
    return m;
  }

  markFeed(base) {
    let f = this.markFeeds.get(base);
    if (!f) { f = { base, at: toHex(NO_PREVIOUS), out: null, why: null, running: null, tip: null, strikes: 0, backoffMs: 0, askAgainAt: 0 }; this.markFeeds.set(base, f); }
    return f;
  }

  /** One mark to one seat: the home seat on its own socket, any other on its link. `n`: its place among those sent at once, each waits for the ones before. */
  #sendMark(base, bytes, n = 1) {
    return base === this.base ? (n === 1 ? this.#sendHome(bytes) : this.#sendHome(bytes, this.batchAnswerMs * n)) : this.sendPeer(base, bytes, this.peerAnswerMs * n);
  }

  /** What a seat said to `mark`: nothing (it may hold it), that it will not take it, or its receipt. */
  #heard(base, mark, a) {
    if (unheard(a)) { mark.unheard.add(base); mark.left = true; return; }
    if (typeof a === 'string' && a.startsWith(CLOSED)) return;   // not asked: what is known of it stands
    mark.unheard.delete(base); mark.left = true;
  }

  /**
   * MAY A SEAT HOLD `mark` UNHEARD? THEN NO OTHER MARK EVER TAKES ITS PLACE (kanban #6074, #6126): two on one parent are the player's own fork, signed FORFEIT. Not even
   * when too few seats are left to carry it: until each such seat has answered, the run goes on without a new mark and counts up to its last carried one.
   */
  #mayBeHeld(mark) { return mark.unheard.size > 0 || this.#onlyFirst(mark); }
  /**
   * A FIRST MARK THAT HAS LEFT THIS PAGE STAYS THE ONLY ONE (kanban #7611, live round 0d4e8102: the line was gone for 24 s at the start, every seat refused the first mark as too late, the next one was signed
   * with no parent too, and all seven seats kept the two as the player's own fork). A seat that refuses a first mark keeps it all the same, so it is only ever offered again as it is.
   */
  #onlyFirst(mark) { return !!mark.left && mark.prev === toHex(NO_PREVIOUS); }
  /** Has this run's first mark been refused for good by so many seats that it can not be carried any more? The run then does not count, whatever is sent. */
  firstMarkTooLate() {
    const link = this.pendingLink, mark = link && this.marks.get(toHex(link.id)), all = [this.base, ...this.peers];
    return !!mark && this.#onlyFirst(mark) && all.filter((b) => !this.markFeed(b).out).length < receiptsForLive({ gameVerifySlots: this.gameVerifySlots, nodes: this.nodes });
  }

  /** That seat holds `mark` now, and with it every mark before it: a seat takes a mark only on top of the one before. */
  #tookMark(base, mark) {
    const f = this.markFeed(base);
    const had = this.marks.get(f.at);
    if (!had || had.tick < mark.tick) f.at = mark.key;
    f.strikes = 0; f.backoffMs = 0; f.askAgainAt = 0; f.why = null;
  }

  /** The marks a seat lacks on the way to `mark`, in order; null when its place in this chain is not known. */
  #marksLacked(f, mark) {
    const out = [];
    for (let m = mark; m; m = this.marks.get(m.prev)) {
      if (m.key === f.at) return out.reverse();
      out.push(m);
      if (m.prev === f.at) return out.reverse();
    }
    return null;
  }

  /** Is `mark` the very next one that seat needs (or its place not known)? Then it is asked at once, as ever: one frame, one answer. */
  #nextInLine(base, mark) {
    const f = this.markFeed(base);
    if (f.out || f.running || this.now() < f.askAgainAt) return false;
    const lacked = this.#marksLacked(f, mark);
    return !lacked || lacked.length <= 1;
  }

  /** How far that seat holds this run's inputs: a mark past them is not offered yet. */
  #inputsAt(base) {
    if (base !== this.base) return this.peerFeed(base).ticks;
    if (this.homeHolds > 0) return this.published[this.homeHolds - 1].through;
    return this.published.length ? 0 : this.nextTick;
  }

  /**
   * THE MARKS ONE SEAT MISSED, IN ORDER, UP TO THE NEWEST (kanban #6074) - beside the run: no other seat waits for it, and a seat that is still at it when the
   * next mark comes gets that one here too. It ends at the newest mark, at an answer that is no receipt (the next mark asks again from there), or for
   * good when the seat says it will never take the mark that is next (MARK_NEVER).
   */
  #feedMarks(base, mark) {
    const f = this.markFeed(base);
    if (f.out) return null;
    f.tip = mark;
    if (f.running) return f.running;
    if (this.now() < f.askAgainAt) return null;
    f.running = (async () => {
      let took = false;
      while (!f.out && !this.leftPage) {
        const tip = f.tip;
        if (f.at === tip.key) return;
        let lacked = this.#marksLacked(f, tip);
        if (!lacked) {
          if (!(await this.#readMarkPlace(f))) { this.#askLater(f); return; }
          lacked = this.#marksLacked(f, tip);
          if (!lacked) { this.#neverAgain(f, tip, 'it holds a mark that is not in this chain'); return; }
        }
        const held = this.#inputsAt(base);
        const ready = lacked.filter((m) => m.tick <= held).slice(0, took ? MARK_WINDOW : 1);
        if (!ready.length) { f.why = `${CLOSED}it holds the inputs before tick ${held} only`; return; }
        const asked = ready.map((m, i) => ({ m, said: this.#sendMark(base, m.bytes, i + 1) }));
        let stop = null;
        for (const { m, said } of asked) {
          const a = await said;   // every answer is read, also the ones after a refusal: they are on the wire already (#feed)
          this.#heard(base, m, a);
          if (stop) continue;
          try {
            if (typeof a === 'string') stop = { m, a };
            else { f.receipt = this.readReceipt(a, m.id); this.#tookMark(base, m); took = true; if (m.key !== tip.key) this.marksCaughtUp++; }
          } catch (e) { stop = { m, a: `error ${e.message}` }; }
        }
        if (stop && !this.#markRefused(f, stop.m, stop.a)) return;
      }
    })().catch((e) => { f.why = `error ${e.message}`; this.#askLater(f); }).finally(() => { f.running = null; });
    return f.running;
  }

  /** What a seat's refusal of a mark means for the marks after it. Answers whether to go on asking now (its place is read again first). */
  #markRefused(f, mark, answer) {
    f.why = answer;
    if (answer.startsWith(CLOSED)) return false;
    // FOR GOOD ONLY WHEN THE RUN CANNOT GO ON WITHOUT THAT MARK: some seat holds it. One no seat took is not of the chain, the next has another tick - but a first mark has no next (#onlyFirst).
    if (MARK_NEVER.test(answer) && (this.witnessed(mark.id) > 0 || this.#onlyFirst(mark))) { this.#neverAgain(f, mark, answer); return false; }
    if (!MARK_OFF_CHAIN.test(answer)) { if (++f.strikes > 1) this.#askLater(f); return false; }
    f.at = undefined;                               // it stands elsewhere than this client thought: its own list says where
    if (++f.strikes > 2) { this.#askLater(f); return false; }
    return true;
  }
  #neverAgain(f, mark, why) { f.out = { tick: mark.tick, why }; f.why = why; this.marksOut++; }
  #askLater(f) {
    f.backoffMs = f.backoffMs ? MARK_BACKOFF_MAX_MS : ENTRY_BACKOFF_MS;   // short: the mark it lacks is too old for it after 25 s
    f.askAgainAt = this.now() + f.backoffMs;
  }

  /** Which mark a seat holds as its newest, read off its own list (GET /checkpoints, public). True when it answered. */
  async #readMarkPlace(f) {
    if (!this.where) return false;
    try {
      const r = await fetch(`${f.base}/checkpoints?round=${toHex(this.where.roundId)}&entry=${toHex(this.where.entryId)}`, { signal: AbortSignal.timeout(this.peerAnswerMs) });
      if (!r.ok) { try { await r.body?.cancel(); } catch { /* gone */ } return false; }
      const b = await bytesCapped(r, CHECKPOINTS_MAX_BYTES);
      let newest = null;
      for (let at = 0; at + SIGNED_CHECKPOINT_BYTES <= b.length; at += SIGNED_CHECKPOINT_BYTES) {
        const m = decodeCheckpoint(splitSigned(b.subarray(at, at + SIGNED_CHECKPOINT_BYTES)).body);
        if (toHex(m.roundId) === toHex(this.where.roundId) && toHex(m.entryId) === toHex(this.where.entryId) && (!newest || m.tick > newest.tick)) newest = m;
      }
      f.at = newest ? toHex(checkpointId(newest)) : toHex(NO_PREVIOUS);
      return true;
    } catch { return false; }
  }

  /** The answers of the seats asked for `mark` itself: one that stands elsewhere is caught up, one that never takes it is asked no more. */
  #afterMarkAnswers(bases, answers, mark) {
    bases.forEach((b, i) => {
      const a = answers[i];
      this.#heard(b, mark, a);
      if (typeof a !== 'string') return;
      const f = this.markFeed(b);
      f.why = a;
      if (a.startsWith(CLOSED)) return;
      if (MARK_NEVER.test(a) && (this.witnessed(mark.id) > 0 || this.#onlyFirst(mark))) this.#neverAgain(f, mark, a);
      else if (MARK_OFF_CHAIN.test(a) && this.witnessed(mark.id) > 0) { f.at = undefined; f.strikes++; this.#feedMarks(b, mark); }
    });
  }

  /** A mark five seats have not receipted waits for the seats still being caught up, within one answer's time; a carried one waits for nobody. */
  async #untilCarried(mark, bases) {
    const until = Date.now() + this.peerAnswerMs;
    while (!this.live(mark.id)) {
      const running = bases.map((b) => this.markFeed(b)).filter((f) => f.running && f.at !== mark.key).map((f) => f.running);
      const left = until - Date.now();
      if (!running.length || left <= 0) return;
      let t; await Promise.race([...running, new Promise((r) => { t = setTimeout(r, Math.min(left, 100)); })]); clearTimeout(t);
    }
  }

  /** What a seat behind on the marks said, beside the answers of the others. */
  #saidBehind(base, mark, refused, unreached) {
    const f = this.markFeed(base);
    if (f.at === mark.key || f.out) return;
    const why = f.running ? `${CLOSED}still taking the marks before it` : f.why || `${CLOSED}asked again later`;
    (why.startsWith(CLOSED) ? unreached : refused).push(`${base}: ${why}`);
  }

  /** Sends every waiting mark whose inputs every node now holds. */
  #wakeMarks() {
    if (this.firstWait) this.firstWait.look();
    if (!this.inputWaiters.length) return;
    const still = [];
    for (const w of this.inputWaiters) {
      if (w.final ? this.nextTick >= w.tick : this.#holdsThrough(w.tick)) { clearTimeout(w.timer); clearInterval(w.quorum); w.resolve(true); } else still.push(w);
    }
    this.inputWaiters = still;
  }

  /**
   * The play socket. One connection carries both kinds - the first byte is the
   * protocol's type - so there is no second socket and no envelope.
   *
   * Answers are matched to sends in order, which is what the node does: it
   * replies to each message on the same socket in the order they arrive.
   */
  connect() {
    return new Promise((resolve, reject) => {
      const base = this.base;
      const sock = new WebSocket(`${base.replace(/^http/, 'ws')}/play`);
      // THE HOME SEAT CHANGED WHILE THIS ONE WAS OPENING (kanban #7028): the same attempt goes to the new seat
      const moved = () => {
        if (base === this.base || this.connectingSock !== sock) return false;
        this.connect().then(resolve, reject);
        return true;
      };
      // ONE ATTEMPT AT A TIME (kanban #2213): the newest connect() is the only socket that may become `this.sock`. An
      // attempt connectFirst gave up on (timed out before 'open') is closed by it through `connectingSock`, and if it opens
      // anyway it is closed at once - it never takes the place of the socket connectFirst answered with, so one socket
      // feeds `said` and every reply goes to its own send.
      this.connectingSock = sock;
      // Binary arrives as a Blob otherwise, and `new Uint8Array(blob)` is
      // silently EMPTY rather than an error - measured: a 139-byte receipt
      // read back as a zero-length array and the reply was never understood.
      sock.binaryType = 'arraybuffer';
      sock.addEventListener('error', (e) => { if (!moved()) reject(new Error(e.message || 'socket error')); });
      sock.addEventListener('message', (e) => {
        if (typeof e.data !== 'string') {
          const bytes = new Uint8Array(e.data);
          // A PICTURE IS NOT A REPLY. Everything else binary that comes back -
          // a receipt for a mark - is, so the test is the type byte and not
          // "is it binary": a client that routed all bytes to a handler would
          // lose its receipts instead of its answers.
          if (bytes[0] === TYPE_GHOST) return this.takeGhost(bytes);
          const waitingForBytes = this.said.shift();
          if (waitingForBytes) waitingForBytes(bytes);
          return undefined;
        }
        const waiting = this.said.shift();
        if (waiting) waiting(nodeSaid(e.data));
        return undefined;
      });
      sock.addEventListener('open', () => {
        if (this.connectingSock !== sock) {             // superseded or given up on (kanban #2213)
          try { sock.close(); } catch { /* gone */ }
          reject(new Error('a superseded socket opened'));
          return;
        }
        this.connectingSock = null;
        this.sock = sock;
        if (!this.ended) this.state = 'ready';
        resolve(this);
        this.#bindSocket(sock, (m) => this.#sayOn(sock, m));   // kanban #3764, #3799: show the seat this socket is the player's
      });

      // A DROPPED SOCKET IS NOT AN ERROR, it is the normal thing that happens
      // to a socket. Everything still waiting for an answer is told so by
      // name, or it would wait for one that can no longer arrive - a publish
      // that never settles stops the queue behind it for the rest of the run.
      sock.addEventListener('close', () => { if (!moved()) this.#lost(sock, 'the socket closed'); });
    });
  }

  /** The socket to this client's own node is gone: everything that waits on it is told, and the page reconnects. */
  #lost(sock, why) {
    if (this.ended) return;                         // the run is over, not dropped
    if (this.sock !== sock) return;                 // already replaced
    this.sock = null;
    const waiting = this.said;
    this.said = [];
    // NOT A REFUSAL: the node said nothing. Answered with the CLOSED word,
    // so the batch and the mark that were waiting know it was the link.
    for (const w of waiting) w(`${CLOSED}${why}`);
    this.drops++;
    this.state = 'dropped';
    if (this.onDrop) this.onDrop();
  }

  /**
   * A SOCKET GIVEN UP ON AFTER A FAILED TRY TAKES ITS WAITERS WITH IT (kanban #6090): its close handler no longer sees it as `this.sock`, so a question still open on
   * it (the bind's nonce) stayed at the head of `said`, and on the next socket every answer went to the question before it.
   */
  #letGo() {
    const sk = this.sock; if (!sk) return;
    this.sock = null;
    const waiting = this.said; this.said = [];
    for (const w of waiting) w(`${CLOSED}the socket was given up`);
    try { sk.close(); } catch { /* gone */ }
  }

  /**
   * THE HOME SEAT VANISHED WITHOUT CLOSING ITS SOCKET (kanban #6090, measured by a critic: its machine or tunnel gone, the socket still reads open; the other seats
   * got the first ticks after 11 s and the first mark after 21 s, later than a start may be). Called by the page once it has PROOF that the seat is not there -
   * never on slowness alone. The browser would wait for a closing handshake nobody answers, so it counts as closed at once.
   */
  homeVanished() {
    const sock = this.sock;
    if (!sock || this.ended || !this.peers.length) return false;
    this.#lost(sock, 'its seat vanished');
    try { sock.close(); } catch { /* gone */ }
    return true;
  }

  /**
   * THE RUN STARTS WITHOUT ITS OWN SEAT'S SOCKET (kanban #6090, read by a critic: a seat half back after a restart answers HTTP and never opens a socket; the page gave
   * up a joined entry every seat held). From here on it is an ordinary drop: `onDrop` reconnects in the background, for as long as it takes, and the other seats get the
   * batches and marks meanwhile. Only with peers, only before the first socket. -> whether it took over
   */
  startWithoutHome() {
    if (this.sock || this.ended || this.homeLater || !this.peers.length) return false;
    this.homeLater = true;
    const sk = this.connectingSock; this.connectingSock = null;
    this.drops++; this.state = 'dropped';
    try { if (sk) sk.close(); } catch { /* gone */ }
    if (this.onDrop) this.onDrop();
    return true;
  }

  /**
   * THE FIRST SOCKET, TRIED UNTIL IT OPENS OR THE ROUND CANNOT USE IT (PRIORITIES 2026-10-02 12:13, the owner's playtest):
   * the entry was posted to all 7 signer nodes and the stake locked, but the one socket the page then opened failed while
   * the test host stalled - "Not joined ... socket error" - and the page gave up a join every node held; no first mark
   * came, and the door signed FORFEIT. A refused join is a refusal; a socket that did not open is the link, so it is
   * tried again with the same backoff `reconnect` uses (1 s doubling to 8 s), each attempt given `attemptMs`, until
   * `untilMs` (the page passes the round's start plus a few seconds, inside the first-mark deadline).
   */
  async connectFirst({ untilMs = Infinity, attemptMs = 10000, now = () => Date.now() } = {}) {
    let backoff = 0;
    this.firstTries = 0;
    for (;;) {
      if (this.homeLater) throw new Error('the run starts without its own seat');
      this.firstTries++;
      try {
        let timer = null;
        try {
          return await Promise.race([this.connect(), new Promise((_, no) => { timer = setTimeout(() => no(new Error('socket did not open in ' + attemptMs + ' ms')), attemptMs); })]);
        } finally { clearTimeout(timer); }
      } catch (e) {
        if (this.homeLater) throw e;   // startWithoutHome took over: the socket now being tried is reconnect's
        this.error = String(e.message || e);
        this.#letGo();
        // The attempt that has not opened is not `this.sock`: close it too, or it opens later beside the next (kanban #2213).
        if (this.connectingSock) { const sk = this.connectingSock; this.connectingSock = null; try { sk.close(); } catch { /* gone */ } }
        backoff = backoff ? Math.min(backoff * 2, 8000) : 1000;
        if (this.ended || this.leftPage || now() + backoff >= untilMs) throw new Error(`${this.error} (${this.firstTries} tries)`);
        await this.sleep(backoff);
      }
    }
  }

  /**
   * THE SOCKET CAME BACK, OR IT DID NOT YET.
   *
   * This loop was in `blwp.jslib`, which is the one file the JS suites cannot
   * reach - so the rule that decides whether a dropped player keeps their run
   * had no test at all, while the hold and the drain beside it had a file of
   * their own. It is here now and the page calls it, so there is one set of
   * rules instead of two that look alike.
   *
   * ONE IN FLIGHT, whatever the drop rate. A second caller gets the promise
   * the first is already waiting on: two loops would open two sockets, and the
   * `close` handler on the losing one would fire a third.
   *
   * IT KEEPS TRYING, with a backoff, and that is deliberate. One attempt was
   * the whole of it once, and a node still restarting at that moment left the
   * session finished - every tick and every mark after it unpublished, which
   * §11 is blunt about the cost of. A two-second restart must not end a run.
   *
   * AND IT STOPS WHEN THE RUN HAS ENDED. `endRun` has already said VOID on
   * the publish path; a loop that went on reconnecting would hand the page a
   * live socket for a run with no honest transcript, and the page would show
   * `ready`. Nothing here decides an outcome - it only declines to re-open a
   * door on a run that is over.
   */
  reconnect(where = this.where) {
    if (this.ended || this.gone) return null;
    if (this.reconnecting) return this.reconnecting;
    if (!where) throw new Error('no round to reconnect to: setRound was never called');

    this.tries = 0;
    this.backoff = 0;
    this.reconnecting = (async () => {
      // Checked EVERY time round, not once on the way in: a run can end while
      // this is asleep - the game keeps handing over ticks, and the tick that
      // will not fit the hold ends it.
      while (!this.ended && !this.gone) {
        this.tries++;
        try {
          await this.connect();
          this.counted = false;
          this.resuming = true;
          const r = await this.resume(where);
          // AND ASK TO BE SHOWN THE OTHERS AGAIN. Third of the three things a
          // reconnect owes a run: a socket, the tick to carry on from, and the
          // subscription the old connection took with it.
          if (this.watchingWhat) {
            // WITHIN A DEADLINE (kanban #4262 variant b): a home seat that took the new socket and never answered the watch held this reconnect -
            // and with it every later batch - for good
            const said = await this.#sendWithin(
              `watch ${toHex(this.watchingWhat.round)} ${toHex(this.watchingWhat.entry)}`, this.batchAnswerMs);
            if (/^watching /.test(said)) this.rewatched++;
            else this.error = `the subscription did not come back: ${said}`;
          }
          // AND THE SOCKET MUST STILL BE THERE (measured 2026-10-03 21:38:50Z, paid round 8bed315a: the new socket closed
          // while this was resuming; its close found this reconnect in flight, so the onDrop it fired got this same promise
          // back and started nothing, the resume answered from the CLOSED words, and the run was called ready with no socket
          // under it - nothing ever closed again, nothing reconnected, and all 1469 ticks stayed held). Round again instead.
          if (!this.sock || this.sock.readyState !== 1) throw new Error('the socket closed while the run was resuming');
          this.resuming = false;
          this.resumedAt = r.nextTick;
          this.backoff = 0;
          this.state = 'ready';
          // and the home seat is fed what the peers carried while it was gone (kanban #4262), not only at the next batch
          // AND NOBODY WAITS FOR THAT (kanban #6074, seven real seats at 100 ms, the home seat back after 10 s: 0 of 12 runs ended well): `reconnecting` held every
          // new batch from every seat until the home seat had some 100 missed ones, a round trip each
          this.#homeCatchUp().catch(() => { /* the next batch asks again */ });
          return r;
        } catch (e) {
          this.resuming = false;
          this.error = String(e.message || e);
          this.state = this.ended ? 'ended' : 'dropped';
          this.#letGo();
          this.backoff = this.backoff ? Math.min(this.backoff * 2, 8000) : 1000;
          await this.sleep(this.backoff);
        }
      }
      return null;
    })().finally(() => { this.reconnecting = null; });

    return this.reconnecting;
  }

  /**
   * ONE PICTURE IN. Decoded here so a page never sees bytes, counted so a
   * status line can say the world is populated, and handed on if anybody is
   * listening. A frame nobody listens for is dropped rather than queued: it is
   * a 5 Hz picture of a truck that has already moved, and a backlog of them is
   * worse than none.
   *
   * NOTHING HERE IS AN INPUT. 0.10: another player's truck is a picture, never
   * an input to my simulation. This client hands it to a renderer and to
   * nothing else.
   */
  takeGhost(bytes) {
    let ghost;
    try { ghost = decodeGhost(bytes); }
    catch { this.badGhosts = (this.badGhosts || 0) + 1; return; }
    this.ghosts++;
    if (this.onGhost) this.onGhost(ghost);
  }

  /**
   * SUBSCRIBE: tell the node which round and entry this is, and be shown the
   * others. The answer is `watching N` and the N frames follow it, which is
   * why they cannot share the answer queue.
   */
  watch(round, entry) {
    this.watchingWhat = { round, entry };
    return this.send(`watch ${toHex(round)} ${toHex(entry)}`);
  }

  send(message) {
    // Answered rather than thrown, and in the same shape a refusal takes, so
    // a caller that already handles "the node said no" handles this too. A
    // throw here would escape the publish queue and take the run with it.
    if (this.gone || !this.sock || this.sock.readyState !== 1)
      return Promise.resolve('error there is no socket');
    return new Promise((r) => { this.said.push(r); this.sock.send(message); });
  }

  /** Whether this client's own /play socket is down (closed, or not open yet). */
  #homeDown() { return !this.sock || this.sock.readyState !== 1; }

  /** `work`, waited for at most `ms` (kanban #6074); it goes on by itself, its end is not needed. */
  async #within(work, ms) {
    let timer; const late = new Promise((ok) => { timer = setTimeout(ok, ms); });
    try { await Promise.race([Promise.resolve(work).catch(() => false), late]); } finally { clearTimeout(timer); }
  }

  /**
   * A MARK TO THE HOME SEAT (kanban #4690): within batchAnswerMs on an open socket; with none, the home seat is `unreached` (CLOSED) -
   * it never got the mark and refused nothing - and is offered it again, the same bytes, once it is back (#relink / #catchUpFinal).
   */
  async #sendHome(message, within = this.batchAnswerMs) {
    const a = await this.#sendWithin(message, within);
    return a === 'error there is no socket' && this.#homeDown() ? `${CLOSED}there is no socket to this client's own node` : a;
  }

  /**
   * `send`, answered within `ms` (kanban #3170, #3172): the answer, the close word, or - when neither came in time - a
   * refusal naming the silence. The waiter that timed out is taken out of `said`, so the answers to what was sent after it
   * (the marks that share this socket) still go to their own sends. A node that answers the batch later still would shift
   * them by one; an honest seat answers in milliseconds, so a seat this far behind is one whose answers already decide
   * nothing alone - every batch that times out goes to the peers, and a mark whose answer is not a receipt is refused.
   */
  #sendWithin(message, ms) {
    // THROUGH send() (kanban #3216): one door for every frame on the socket, so whatever paces or watches send() paces this too
    // (backpressure.test: batches sent beside it were never counted and a second publish ran while one was on a slow link). The
    // waiter send() queued is taken out of `said` when the time is up, so later answers still reach their own sends.
    const before = this.said.length;
    const sent = this.send(message);
    const waiter = this.said.length > before ? this.said[this.said.length - 1] : null;
    let timer;
    const late = new Promise((r) => { timer = setTimeout(() => {
      const i = waiter ? this.said.indexOf(waiter) : -1;
      if (i >= 0) this.said.splice(i, 1);
      this.batchesUnanswered++;
      r(`error the node did not answer the batch within ${ms} ms`);
    }, ms); });
    return Promise.race([sent, late]).finally(() => clearTimeout(timer));
  }

  /**
   * Commits to where the world is, at a tick, and remembers the head.
   *
   * The head is advanced only when the node says it STORED the mark. A client
   * that moved its own head on a refusal would chain the next one onto a
   * parent nobody has, and every mark after it would be refused for a reason
   * that had nothing to do with it.
   */
  /** A mark from a hash already taken - see `markHashed`. */
  async mark(hex, { roundId, entryId, tick, inputChainHash = GENESIS, final = false }) {
    const built = await markHashed(hex, {
      roundId, entryId, tick, previousHash: this.head, inputChainHash,
    }, this.sign);
    // TO EVERY COMMITTEE NODE AT ONCE, and each receipt checked on its own.
    // `readReceipt` counts the signer and moves the head only when the mark is
    // LIVE, so the next checkpoint names this one exactly when enough of the
    // committee holds it - on the Daily's 2-of-2, both.
    // A MARK'S ANSWERS EACH WITHIN ITS DEADLINE (kanban #4150, audit #4138): a home seat that keeps its /play socket open and stops answering
    // held the first mark after its silence for good - the receipts of the six honest peers were never read, `marking` stayed set, every later
    // mark was skipped and finish() never sent the final mark. A silent node's answer is now a refusal by name after batchAnswerMs (home) or
    // peerAnswerMs (a peer), as a batch's is, and the peers' receipts carry the mark.
    // A SEAT THAT LACKS EARLIER MARKS GETS THEM FIRST, ON ITS OWN FEED (kanban #6074): this one waits for it only while it is not carried
    const kept = this.#keepMark(built.bytes);
    this.#lastMarkInTab(entryId, built.bytes);
    this.#dropBatchesHeld();
    // A FINAL MARK GOES ONLY TO THE SEATS THAT HOLD ITS INPUTS; the others get those first, each on its own, then the mark
    const all = final ? this.#endBeside(kept) : [this.base, ...this.peers];
    const direct = all.filter((b) => this.#nextInLine(b, kept));
    const behind = all.filter((b) => !direct.includes(b));
    for (const b of behind) this.#feedMarks(b, kept);
    const answers = await Promise.all(direct.map((b) => this.#sendMark(b, built.bytes)));
    const homeAsked = direct[0] === this.base;
    const answer = homeAsked ? answers[0] : `${CLOSED}this client's own node is still taking the marks before it`;
    const peersAsked = homeAsked ? direct.slice(1) : direct;
    const theirs = homeAsked ? answers.slice(1) : answers;
    // A PEER THAT NEVER GOT IT IS `unreached`, NOT `refused` - see CLOSED.
    const refused = [];
    const unreached = [];
    peersAsked.forEach((base, i) => {
      const a = theirs[i];
      if (typeof a === 'string') { (a.startsWith(CLOSED) ? unreached : refused).push(`${base}: ${a}`); return; }
      try { this.readReceipt(a, built.id); this.#tookMark(base, kept); } catch (e) { refused.push(`${base}: ${e.message}`); }
    });
    let receipt = null;
    if (!homeAsked) { /* read below, with the others that were behind */ }
    else if (typeof answer === 'string')
      (answer.startsWith(CLOSED) ? unreached : refused).unshift(`${this.base}: ${answer}`);
    // THIS CLIENT'S OWN NODE'S RECEIPT IS CHECKED AS A PEER'S IS: one that fails the check is a refusal named
    // by its node, not an exception that loses the whole mark - measured in the 0.0.2815 control, a throw here left the
    // mark stored at every seat and nothing on this side to say so.
    else {
      try { receipt = this.readReceipt(answer, built.id); this.#tookMark(this.base, kept); } catch (e) { refused.unshift(`${this.base}: ${e.message}`); }
    }
    this.#afterMarkAnswers(direct, answers, kept);
    await this.#untilCarried(kept, all);
    for (const b of behind) this.#saidBehind(b, kept, refused, unreached);
    if (!homeAsked && this.markFeed(this.base).at === kept.key) receipt = this.markFeed(this.base).receipt || null;
    const live = this.live(built.id);
    // a seat still being fed may store this mark in a moment: no other mark may take its place meanwhile
    const onItsWay = all.map((b) => this.markFeed(b)).filter((f) => f.running && f.tip === kept);

    // A MARK SOME NODE STORED AND THE COMMITTEE DID NOT CARRY IS KEPT.
    //
    // Measured 2026-09-10 on two real daemons: B went down after it held the
    // inputs for tick 60, mark 60 reached A alone and never went live, and the
    // head stayed put - so the next mark named the old head. A refused it and
    // KEPT it: the second child of one parent, 13B's fork proof, published
    // against an honest player (/equivocation 200). B, which never had mark
    // 60, stored the new one, and the two daemons held two chains. So a mark
    // any node holds is remembered until the committee carries it, and no new
    // mark goes out before then - see `markNow`.
    if (live) { this.#headTo(built.id); this.pendingLink = null; }
    else if (this.witnessed(built.id) > 0) this.pendingLink = { id: built.id, bytes: built.bytes, tick, final };
    else if (onItsWay.length) this.pendingLink = { id: built.id, bytes: built.bytes, tick, final, onItsWay };
    else if (this.#mayBeHeld(kept)) this.pendingLink = { id: built.id, bytes: built.bytes, tick, final, unheard: true, first: this.#onlyFirst(kept) };
    // THE FINAL MARK IS RE-OFFERED UNTIL EVERY SIGNER NODE HAS RECEIPTED IT - five of seven ends the ask, not the
    // catch-up of a signer node still behind on its inputs - or the page leaves, or the settlement is combined.
    // NOR IS IT LOST WHEN NOBODY WAS ASKED (kanban #6074): the home seat has the last ticks first, the others' answers are on their way, so it alone is asked - and one
    // that takes no mark any more (25 s behind, `out`) left the final mark at no seat, for good
    if (final && (this.witnessed(built.id) > 0 || onItsWay.length || kept.unheard.size || unreached.length || all.length <= this.peers.length)) {
      this.finalLink = { id: built.id, bytes: built.bytes, tick, final: true };
      if (this.witnessed(built.id) < this.nodes.length) this.#catchUpFinal();
    }
    return { ...built, answer: receipt ? 'receipted' : answer, receipt, refused, unreached, live, sentTo: all.length };
  }

  async checkpoint(st, { roundId, entryId, tick, inputChainHash = GENESIS }) {
    const mark = await markHashed(this.core.hash(st), {
      roundId, entryId, tick, previousHash: this.head, inputChainHash,
    }, this.sign);
    const kept = this.#keepMark(mark.bytes);
    const answer = await this.send(mark.bytes);

    // A REFUSAL IS A STRING AND STAYS ONE. The node names its reasons -
    // "equivocation at tick 60", "expected a tick after 60" - and a client
    // that turned them into an exception would lose the name.
    if (typeof answer === 'string') return { ...mark, answer, receipt: null };

    const receipt = this.readReceipt(answer, mark.id);
    this.#tookMark(this.base, kept);
    return { ...mark, answer: 'receipted', receipt };
  }

  /**
   * The node's answer to a mark, checked rather than believed.
   *
   * A receipt is the only thing the player gets back that is worth anything
   * later: section 12 puts `receipts[]` in the round record, and section 13B's
   * equivocation proof is built out of signed objects, not out of a node
   * having said a word once. So every part of it is checked here, and each
   * way it can be wrong is refused BY NAME - a receipt for another mark, a
   * key that is not on this round's committee, and a signature that does not
   * verify are three different failures and a client that reported them as
   * one would be hiding which.
   *
   * The head moves only after all three pass. It used to move on the word
   * 'stored'; a client that advanced its chain on an answer it had not
   * checked would be chaining onto a commitment nobody has promised to hold.
   */
  readReceipt(bytes, markId) {
    if (bytes.length !== SIGNED_RECEIPT_BYTES)
      throw new Error(`a receipt is ${SIGNED_RECEIPT_BYTES} bytes, the node sent ${bytes.length}`);
    const { body, signature } = splitSignedReceipt(bytes);
    const r = decodeCheckpointReceipt(body);

    if (toHex(r.checkpointId) !== toHex(markId))
      throw new Error(
        `the receipt is for ${toHex(r.checkpointId)}, and the mark just sent was ${toHex(markId)}`);

    if (!this.nodes.some((n) => toHex(n) === toHex(r.nodePubkey)))
      throw new Error(
        `the receipt is signed by ${toHex(r.nodePubkey)}, which is not on this round's committee`);

    if (!this.verify(signature, receiptId(r), r.nodePubkey))
      throw new Error(
        `the receipt from ${toHex(r.nodePubkey)} does not verify under its own key`);

    // THE HEAD MOVES ON LIVE, NOT ON THE FIRST RECEIPT.
    //
    // It used to move here, on one verified receipt out of seven - which was
    // true as far as it went and thinner than it sounded. Section 13C counts
    // FIVE committee nodes before a checkpoint chain is canonical, so between
    // one and four a mark is PENDING: witnessed by somebody, carried by
    // nobody. Chaining the next mark onto a parent that four nodes have never
    // agreed to would build a run on a link that cannot be canonical, and the
    // operator of a short committee could then be paid for it.
    //
    // Pending is not failed. Nothing here voids a run or loses it for the
    // player: what happens to a run whose marks never reach five is the
    // no-quorum rule, it decides FORFEIT against VOID, and it is settlement
    // rather than a client.
    this.witness(r);
    // AND NEVER BACK (kanban #6074): a seat that is caught up receipts marks the run is long past; the next mark on one of those would be a second child
    const m = this.marks.get(toHex(markId)), h = this.marks.get(toHex(this.head));
    if (this.live(markId) && !(m && h && m.tick < h.tick)) this.head = markId;
    return r;
  }

  /**
   * THE HEAD GOES WITH A CARRIED MARK, WHICHEVER WAY ITS RECEIPTS CAME, AND NEVER BACK (kanban #6126, 15 of 808 random runs with heavy faults): a resume read the fifth
   * receipt of the mark that was waited for. It was carried then and no longer waited for, the head stayed on the mark before it, and the next mark was its second child:
   * the player's own fork, signed FORFEIT. The same for a resume whose slow reads end when the run is marks further on.
   */
  #headTo(id) {
    const m = this.marks.get(toHex(id)), h = this.marks.get(toHex(this.head));
    if (!(m && h && m.tick < h.tick)) this.head = id;
  }

  /** Records one verified receipt against its mark, and answers the count. */
  witness(r) {
    const id = toHex(r.checkpointId);
    const seen = this.witnesses.get(id) || new Set();
    seen.add(toHex(r.nodePubkey));
    this.witnesses.set(id, seen);
    return seen.size;
  }

  /** How many DISTINCT committee members have receipted this mark. */
  witnessed(markId) {
    const seen = this.witnesses.get(toHex(markId));
    return seen ? seen.size : 0;
  }

  /** Is this mark carried by enough of the committee to be worth anything? */
  live(markId) {
    return this.witnessed(markId) >= receiptsForLive({
      gameVerifySlots: this.gameVerifySlots,
      nodes: this.nodes,
    });
  }

  /**
   * The receipts this node holds for a round, checked the same way as the ones
   * that came back live.
   *
   * This is what a client asks for after a reconnect. It can recompute every
   * mark it ever sent, because it built them; it cannot rebuild a signature
   * over one, so the receipts are the only part of its own round it has to
   * fetch. Verified rather than trusted for the same reason as before: a
   * receipt taken on a node's word is not evidence of anything.
   */
  // `marks` (kanban #4264, audit #4138, bypass of #2554): the checkpoint ids (hex) of this entry the caller knows - a receipt over any other
  // id is skipped unverified. One committee seat signed, with its own key, receipts over ~120,000 made-up ids in one 16 MiB answer: every
  // (mark, signer) was new and every signature valid, so the page verified each (~3 min a resume, nothing published meanwhile). Without
  // `marks` every receipt is read, as before (a direct recovery; carriedHead, the resume's path, always names them).
  async recoverReceipts({ roundId, entryId }, base = this.base, { marks = null } = {}) {
    const known = marks instanceof Set ? marks : null;
    const r = await this.#get(
      `${base}/receipts?round=${toHex(roundId)}&entry=${toHex(entryId)}`);
    if (!r.ok) throw new Error(`the node refused the receipts: ${(await reasonUpTo(r)).trim()}`);   // kanban #4017: read to a bound
    // BOUNDED IN WORK ON THE PAGE TOO (kanban #2554, refute of #1636 - the seat's carryReceipts has the same bounds): one seat's
    // answer is read up to RECEIPTS_MAX_BYTES, each (mark, signer) is verified once - a copy of a receipt already taken costs no
    // signature check - and the loop gives the page's thread back every 64 records, so one committee seat answering its own
    // valid receipt thousands of times cannot hold the page on a resume
    // kanban #4831: streamed up to the cap, a missing content-length no longer means a whole read
    let bytes;
    try { bytes = await bytesCapped(r, RECEIPTS_MAX_BYTES); }
    catch (e) { throw new Error(`${e.message} - receipts more than one node's answer may be`); }
    if (bytes.length % SIGNED_RECEIPT_BYTES !== 0)
      throw new Error(
        `${bytes.length} bytes is not a whole number of ${SIGNED_RECEIPT_BYTES}-byte receipts`);

    const out = [];
    const taken = new Set();
    for (let at = 0, n = 0; at < bytes.length; at += SIGNED_RECEIPT_BYTES, n += 1) {
      if (n > 0 && n % 64 === 0) await new Promise((ok) => setTimeout(ok, 0));
      const one = bytes.subarray(at, at + SIGNED_RECEIPT_BYTES);
      const { body, signature } = splitSignedReceipt(one);
      const rec = decodeCheckpointReceipt(body);
      if (known && !known.has(toHex(rec.checkpointId))) continue;   // kanban #4264: not a mark of this entry here
      const key = `${toHex(rec.checkpointId)}:${toHex(rec.nodePubkey)}`;
      if (taken.has(key)) continue;
      taken.add(key);
      if (!this.nodes.some((n) => toHex(n) === toHex(rec.nodePubkey)))
        throw new Error(
          `a receipt signed by ${toHex(rec.nodePubkey)}, which is not on this round's committee`);
      if (!this.verify(signature, receiptId(rec), rec.nodePubkey))
        throw new Error(
          `the receipt from ${toHex(rec.nodePubkey)} does not verify under its own key`);
      this.witness(rec);
      out.push({ receipt: rec, bytes: one });
    }
    return out;
  }

  /**
   * Publishes a stretch of inputs.
   *
   * Section 11: inputs are hash-chained, and the client keeps its own copy -
   * "publishing is the client's duty, and unpublished inputs cost the player
   * the run". So the chain head and the next due tick live here, and the node
   * is never asked to remember them on the client's behalf.
   *
   * `ticks` is five Q16.16 words each, exactly what the core's `step` takes.
   * Nothing is computed from them here; they are carried.
   */
  async batch(ticks, { roundId, entryId, liquidations = [], loads = [], samples = [], tapes = [], attests = [], again = null }) {
    // THE SAME SIGNED FRAME AGAIN, NEVER A SECOND ONE ON THE SAME HEAD (kanban #3696/#3697, bypass audit 3): `again` is a
    // frame this client signed and sent on this head whose answer was lost or was a stake wait. Measured before: the
    // client signed a second, longer batch on the same previousHash (474 B, then 2574 B, both at firstTick 0); a home seat
    // that kept the first handed it to the honest peer, which took it (first one wins) and refused the player's real
    // chain - home 120 ticks, peer 15 for good. Whoever holds the first frame now holds the start of the real chain.
    if (again) return this.#batchFrame(again.b, again.bytes);
    const b = {
      roundId, entryId,
      previousHash: this.batchHead,
      firstTick: this.nextTick,
      ticks,
      liquidations,
      loads,
      samples,
      tapes,
      ...(attests.length ? { attests } : {}),
    };
    // SIGNED BY THE SESSION KEY, as every mark is (kanban #1503, feedback #012): a seat takes no unsigned batch, so
    // nobody who only knows this entry's public id can write ticks or a load into it. The same signed frame goes to
    // every peer below.
    const bytes = await signBatch(b, this.sign);
    this.#keepBatchInTab(b, bytes);
    return this.#batchFrame(b, bytes);
  }

  async #batchFrame(b, bytes) {
    const { roundId, entryId, ticks } = b;
    // KEPT BEFORE IT GOES OUT (kanban #1567): a batch the node took whose answer was lost is still this client's own
    this.signedFrames.set(toHex(batchId(b)), bytes);
    // THE HOME SEAT IS FED WHAT THE PEERS CARRIED WITHOUT IT FIRST (kanban #3215, wf1489 r1120b refute 12-s2-2): an honest home seat
    // whose stake view was one batch behind answered the first batch 'stake not seen', the peer took it, the chain head moved past a
    // batch the home seat never got, and every later batch was answered 'does not follow the chain head' and carried by the peer
    // again - the honest home seat held 0 of 120 ticks, and on a 2-seat committee no mark could go live. Its answer to the first
    // batch it still lacks stands for this one: a seat that still refuses is asked nothing more and the batch goes to the peers.
    // NOT TO A HOME SEAT THAT IS BEING RESUMED (kanban #4717): its answer is a refusal by name, the peers carry the batch, and the seat gets
    // it after the resume (#homeCatchUp in reconnect) - nor is its transcript read for a forgery then (#homeForged), the read it stalls.
    const resuming = !!(this.resuming && this.peers.length);
    // NOR DOES ANY SEAT WAIT FOR ONE THAT IS FAR BEHIND (kanban #6074): it is fed beside the run, in order, and has the turn before the others again once it lacks one at most
    const aside = !resuming && this.peers.length > 0 && this.published.length - this.homeHolds > 1;
    if (aside) this.#homeCatchUp().catch(() => { /* the next batch asks again */ });
    const behind = resuming ? RESUMING_ANSWER : aside ? this.homeRefusedWhy || BEHIND_ANSWER : await this.#homeCatchUp();
    const homeGone = this.#homeDown();
    const answer = behind !== null ? behind : await this.#sendWithin(bytes, this.batchAnswerMs);

    // The node answers how many ticks were NEW. A refusal is a named string
    // and the chain must not move on one, the same rule the marks follow.
    if (typeof answer !== 'string' || !/^[0-9]+$/.test(answer)) {
      // ONE SEAT DOES NOT GATE PUBLISHING (kanban #2515, audit r12): the home seat is one seat of the committee. Measured
      // before: a home seat that answered "the batch does not follow the chain head" from tick 60 had this client resync
      // once and end its run, and the honest peer kept 60 of the player's 180 signed ticks - the round FAILED on one
      // seat's word. A refusal (not a dropped socket, not a stake still on its way) is now put to the other seats: the
      // same signed frame, after the ones before it, and if enough of them to carry a mark take it - every other seat
      // when the committee is smaller than that - it is published and the chain moves on. A batch the peers refuse too
      // is refused, and the resync below still decides.
      // NOT ONLY A TEXT REFUSAL (kanban #3036, audit play r3-1, measured 2026-11-19: a home seat that answered every batch from tick 60
      // with 'error stake not seen: ...' for a stake it had already counted, or with a binary frame, kept the honest peer at 60 of 120
      // ticks - the words held and asked again for the rest of the run, or the run ended). A binary answer is a refusal, and so is
      // 'stake not seen' once that seat has taken a batch of this run: the stake it counted then is no stake still on its way.
      // AND A STAKE WAIT FROM THE FIRST BATCH ON IS OFFERED TO THE PEERS TOO (kanban #3177, wf1489 r1120b refute 12-4): a home
      // seat that answered 'stake not seen' to every batch of the run, for a stake the other seats had counted, kept every tick
      // from them (0 of 120 after 360 waits) - the published.length gate read its first answer as a stake still on its way.
      // The peers' own stake view decides: enough of them take the batch and it is published; they answer 'stake not seen'
      // too and it stays the wait it was.
      // AND IT IS THEIR WAIT THAT COUNTS THEN, NOT THE HOME SEAT'S OTHER WORDS (kanban #6676): a peer that waits for the stake has
      // not judged the batch, so the home seat's refusal alone ends no run - the frame is held and asked again, as for any stake wait
      // A SOCKET THAT CLOSED ON THE BATCH IS NO REASON TO HOLD IT (kanban #6135, #7690): it went back into the hold until somebody drained again, and by then the
      // first mark was late. The peers get it at once, the same signed frame: a seat that holds it already answers "0" and stores nothing, and a resume that finds it
      // in the home seat's store waits for this answer before it counts (#settled), so it is counted once
      const closed = typeof answer === 'string' && answer.startsWith(CLOSED);
      // WHY THE HOME SEAT REFUSED IS READ BESIDE THE RUN (kanban #6815): the read only names a fault, and a seat that leaves it open held the batch for as long. A seat that is gone,
      // resuming or behind refused nothing, so there is nothing to find in its store (kanban #6074, devnet 2026-12-22, round 1dc7670a: this read waited READ_MS twice for a killed seat).
      // ONE THAT GAVE NO ANSWER AT ALL (the player's own line may be gone, kanban #7611, #7726) is waited for once more: sent at once on a dead line, the batch was lost at every seat and the first mark came after the start door
      if (this.peers.length && !closed && !resuming && !aside && !this.#homeDown()) {
        const read = this.#homeForged(roundId, entryId).catch(() => { /* it names a fault, no more */ });
        if (unheard(answer)) await this.#within(read, this.batchAnswerMs);
      }
      const carried = this.peers.length > 0
          && await this.#carriedByPeers(bytes, b.firstTick + ticks.length);
      if (carried === true) {
        this.batchHead = batchId(b);
        this.nextTick = b.firstTick + ticks.length;
        this.inputHeads.push({ through: this.nextTick, id: this.batchHead });
        if (!closed) this.homeRefusals = (this.homeRefusals || 0) + 1;
        const why = typeof answer === 'string' ? answer : 'the node answered the batch with a binary frame, not a tick count';
        if (!closed) this.homeRefusedWhy = why;   // a closed link is no refusal: the reason of one that follows is still read
        this.#wakeMarks();
        // A FEED THAT RAN WHILE THIS BATCH WAS WITH THE PEERS STOPPED BEFORE IT (`carrying`, kanban #3919): a reconnect's resume, mostly. Without a later batch
        // nothing fed the home seat again, and it lacked the run's last ticks. A resume that has not counted yet feeds it itself
        if ((closed || resuming || aside) && (!this.resuming || this.counted)) this.#homeCatchUp().catch(() => { /* the next batch asks again */ });
        return { batch: b, bytes, answer: why, accepted: ticks.length, homeRefused: why };
      }
      // NOBODY REACHED IS NOBODY'S REFUSAL (kanban #6126, seven healthy seats, the player's own line cut for 0.5 s: "error there is no socket" was counted as a
      // refusal, the resync could not read the home seat either, and the run ended VOID). Without a word of the home seat, a peer's word counts; without any,
      // the batch is held as after any dropped link and goes out again, the same bytes, when a seat is there
      if (this.peers.length && (resuming || aside || homeGone || unheard(answer))) {
        const word = this.peers.map((base) => this.peerFeed(base).why).find((w) => w && !w.startsWith(CLOSED));
        this.nobodyReached = !word;
        return { batch: b, bytes, answer: carried || word || `${CLOSED}no seat of the round was reached` };
      }
      return { batch: b, bytes, answer: carried || answer };
    }
    this.batchHead = batchId(b);
    this.nextTick = b.firstTick + ticks.length;
    this.inputHeads.push({ through: this.nextTick, id: this.batchHead });
    this.homeRefusedWhy = null;
    // AND THE SAME BYTES GO TO EVERY OTHER COMMITTEE NODE, in the order this
    // node took them - see `pumpPeers`. Every batch is KEPT, peers or not: a
    // node refuses a batch that does not follow its own head, so a peer that
    // arrives late can only be caught up from the run's first batch. A whole
    // run is at most blockTicks x 20 bytes of words.
    this.published.push({ bytes, through: this.nextTick });
    this.homeHolds = this.published.length;
    if (this.peers.length) this.pumpPeers();
    this.#wakeMarks();
    // 0 IS NO REFUSAL (kanban #7602): a seat says so for a frame it holds already, one that was sent twice; every refusal is a named string. The chain has moved on and the batch is published above, so
    // its words are taken - read as refused they went out a second time, and the run replayed as another one
    return { batch: b, bytes, answer, accepted: Number(answer) || ticks.length };
  }

  /**
   * THE BATCHES THE PEERS CARRIED WITHOUT THE HOME SEAT, FED TO IT IN ORDER (kanban #3215): null once it holds every one, or its
   * answer to the first it did not take. The same signed frames, never a fresh signature.
   */
  async #homeCatchUp() {
    if (!this.homeFeeding) this.homeFeeding = this.#feedHome().finally(() => { this.homeFeeding = null; });
    return this.homeFeeding;
  }

  /**
   * What another seat adds to a resume, waited for as long as for any answer of it (kanban #6126): two silent seats held it for READ_MS, 30 s, and by then the
   * home seat was too far behind to take a mark. After a reload this tab does not know its own marks: there a slow list is waited for as before.
   */
  async #fromPeer(base, work, none = undefined) {
    const read = work.catch(() => none);
    if (this.reloading) return !this.ahead || this.ahead.answered.has(base) ? read : Promise.race([read, this.ahead.limit.then(() => none)]);
    let timer; try { return await Promise.race([read, new Promise((ok) => { timer = setTimeout(() => ok(none), this.peerAnswerMs); })]); } finally { clearTimeout(timer); }
  }

  /**
   * AFTER A RELOAD EVERY SEAT IS ASKED FOR ALL OF ITS LISTS AT ONCE (kanban #6126): one silent seat cost 30 s for each of four reads in turn, 120 s, and by then no seat took a
   * mark of the run any more. Once five seats have given theirs, and 5 s after the start, a seat that has not is not waited for: a carried mark is in the others' lists,
   * and one it may hold alone is this tab's own last one (#lastMarkInTab).
   */
  #askAllAtOnce({ roundId, entryId }) {
    const q = `round=${toHex(roundId)}&entry=${toHex(entryId)}`, start = Date.now(), need = Math.min(RECEIPTS_FOR_LIVE, this.peers.length + 1);
    const ac = new AbortController(), timer = setTimeout(() => ac.abort(), READ_MS), signal = ac.signal;
    let pass; const ahead = { reads: new Map(), answered: new Set(), limit: new Promise((ok) => { pass = ok; }), stop: () => { clearTimeout(timer); ac.abort(); } };   // a try's reads end with it
    for (const base of this.peers) {
      const reads = [[`${base}/transcript?${q}`, (u) => this.readInputs(u, roundId, entryId, signal)], [`${base}/receipts?${q}`], [`${base}/checkpoints?${q}`]].map(([u, ask = (x) => readWithOneRetry(fetch, x, { signal })]) => {
        const r = ask(u); r.catch(() => { /* read where it is used */ }); ahead.reads.set(u, r); return r;
      });
      Promise.all(reads).then(() => {
        ahead.answered.add(base);
        if (ahead.answered.size + 1 === need) setTimeout(pass, Math.max(0, this.peerAnswerMs - (Date.now() - start)));   // + 1: the home seat, which the resume itself reads
      }, () => { /* it refuses connections: known at once, nothing to wait for */ });
    }
    this.ahead = ahead;
  }

  /** A GET of the resume: the one already asked at the reload, else asked now. */
  #get(url, ask = (u) => readWithOneRetry(fetch, u)) {
    const r = this.ahead && this.ahead.reads.get(url);
    if (r) { this.ahead.reads.delete(url); return r; }
    return ask(url);
  }

  /**
   * WHAT IS SIGNED FOR A PLACE IS IN THE TAB'S STORAGE BEFORE IT IS SENT, AND AFTER A RELOAD THAT PLACE IS ONLY EVER SENT AGAIN, BYTE FOR BYTE (kanban #6126): a seat that is away
   * at the reload may be the only one that holds this tab's last mark or batches, and another in the same place is the player's own fork. Of the marks the last one is
   * kept (one is out at a time), of the batches those five seats do not hold yet: any five heard after the reload show the rest. Without a tab storage: the lists alone.
   */
  #lastMarkInTab(entryId, bytes = null) {
    const slot = `arena.mark.${toHex(entryId)}`, tab = globalThis.sessionStorage;
    if (!bytes) { try { return fromHex(tab.getItem(slot) || ''); } catch { return null; } }
    // A FULL STORAGE COSTS THE OLDEST BATCH NOTES, NOT THE MARK'S (kanban #6126): two marks in one place forfeit the entry
    for (;;) {
      try { tab.setItem(slot, toHex(bytes)); return null; } catch { /* full */ }
      try {
        const old = this.#batchNotes(entryId).sort((x, y) => x.tick - y.tick)[0];
        if (!old) return null;
        tab.removeItem(old.key);
      } catch { return null; }
    }
  }
  /** The names of the batch notes of an entry: [{ key, tick }]. */
  #batchNotes(entryId) {
    const tab = globalThis.sessionStorage, slot = `arena.batch.${toHex(entryId)}.`, out = [];
    for (let i = 0; i < tab.length; i++) { const key = tab.key(i); if (key.startsWith(slot)) out.push({ key, tick: Number(key.slice(slot.length)) }); }
    return out;
  }
  #keepBatchInTab(b, bytes) {
    try { globalThis.sessionStorage.setItem(`arena.batch.${toHex(b.entryId)}.${b.firstTick}`, toHex(bytes)); } catch { /* no tab storage */ }
  }
  #dropBatchesHeld() {
    const held = [this.homeHolds, ...this.peers.map((base) => this.peerFeed(base).next)].sort((x, y) => y - x)[Math.min(RECEIPTS_FOR_LIVE, this.peers.length + 1) - 1];
    for (; this.tabDropped < held; this.tabDropped++) {
      try { globalThis.sessionStorage.removeItem(`arena.batch.${toHex(this.where.entryId)}.${splitSignedBatch(this.published[this.tabDropped].bytes).batch.firstTick}`); } catch { return; }
    }
  }
  /** The batches this tab signed that go on from the chain `t` the seats showed, in order: [{ b, bytes }]. A note that is not this run's, or damaged, is left out alone. */
  async #batchesInTab(entry, roundId, entryId, t, round) {
    const left = new Map(); let notes = [];
    try { notes = this.#batchNotes(entryId); } catch { return []; }
    for (const { key } of notes) {
      try {
        const bytes = fromHex(globalThis.sessionStorage.getItem(key)), { batch: b, id, signature } = splitSignedBatch(bytes);
        if (toHex(b.roundId) !== toHex(roundId) || toHex(b.entryId) !== toHex(entryId) || !(await this.verifySession(signature, id, entry.sessionPubkey))) continue;
        left.set(toHex(b.previousHash), { b, bytes });
      } catch { /* damaged */ }
    }
    const out = []; let head = t.batches.length ? batchId(t.batches.at(-1)) : GENESIS, next = t.batches.length ? batchTicks(t.batches.at(-1)).at(-1) + 1 : entry.joinTick;
    for (let one; (one = left.get(toHex(head))); head = batchId(one.b), next = batchTicks(one.b).at(-1) + 1) { left.delete(toHex(head)); out.push(one); }
    // signed here further on, and neither a seat heard nor a note shows what stands before it: that place has a signature too, so nothing is signed until a seat shows it
    const signed = Math.max(...[...left.values()].map((x) => batchTicks(x.b).at(-1) + 1), 0);
    if (signed > next) {
      const last = Number(round.startTimeMs) + Number(msForTicks(signed + MARK_LAG_TICKS + (round.startDeadlineTicks ?? START_DEADLINE_TICKS)).ms);
      throw Object.assign(new Error('a node that is away holds a part of your run no other node has: waiting for it'), { gap: true, last });
    }
    return out;
  }

  /** After the run's end (kanban #6126): `reconnect` stops there, so the home seat's socket is opened once more for what it lacks. Nothing is read back or signed. */
  async #homeAgain() {
    if (this.leftPage || this.ending === 'VOID' || !this.peers.length) return;
    if (this.#homeDown()) {
      if (this.reconnecting) return;
      this.#letGo();
      await this.#within(this.connect(), this.peerAnswerMs);
    }
    if (!this.#homeDown()) await this.#homeCatchUp().catch(() => { /* asked again in a second */ });
  }

  /** One at a time runs (`homeFeeding`). A batch no seat has taken yet is not fed: it may still be taken back out of `published`. */
  async #feedHome() {
    for (let took = false; ;) {
      const from = this.homeHolds, till = this.carrying === null ? this.published.length : this.carrying;
      if (from >= till) return null;
      const asked = this.published.slice(from, Math.min(till, from + (took ? HOME_WINDOW : 1))).map((one, i) => this.#sendWithin(one.bytes, this.batchAnswerMs * (i + 1)));
      let no = null, at = from;
      for (const said of asked) {
        const a = await said;   // every answer is read, also the ones after a refusal: they are on the wire already (#feed)
        if (no !== null) continue;
        if (typeof a !== 'string' || !/^[0-9]+$/.test(a)) { no = a; continue; }
        if (this.homeHolds === at) { this.homeHolds++; this.homeCaughtUp++; }
        at++; took = true;
      }
      if (no !== null) return no;
    }
  }

  /**
   * WHY THE HOME SEAT REFUSES, READ ONCE PER STRETCH OF REFUSALS (kanban #2515 beside #1567): a home seat that wrote a
   * batch this client never signed into its own store is named on `homeFault` (that seat is not trusted with this run).
   * Nothing served is adopted or signed here.
   * IT NO LONGER ENDS THE RUN (kanban #3002, audit play r3-1a, measured 2026-11-18: a home seat that wrote ONE unsigned tick onto its
   * own head and refused the next signed batch had this check end the run as a node fault - the client stopped publishing and the
   * honest peer kept 60 of 180 signed ticks, the #2515 effect at the seat's chosen tick). The forgery is that one seat's; the peers
   * are offered only frames this client signed itself, and they decide whether the run goes on. Answers true when it named one.
   */
  #homeForged(roundId, entryId) {
    // ONE READ AT A TIME, ENDED AFTER batchAnswerMs AND WITH THE RUN (kanban #6815): hardly anybody waits for it, so every drain of a stake wait started one more
    // (measured: 158 in 8 s, 157 of them left open by the seat). A second caller gets the read under way
    if (this.homeRefusedWhy || this.ended) return Promise.resolve(false);
    if (this.forgedRead) return this.forgedRead.done;
    const read = this.forgedRead = new AbortController(), timer = setTimeout(() => read.abort(), this.batchAnswerMs);
    read.done = this.#readForged(roundId, entryId, read.signal).finally(() => { clearTimeout(timer); this.forgedRead = null; });
    return read.done;
  }

  async #readForged(roundId, entryId, signal) {
    try {
      const r = await this.readInputs(`${this.base}/transcript?round=${toHex(roundId)}&entry=${toHex(entryId)}`, roundId, entryId, signal);
      if (!r.ok) return false;
      const t = decodeTranscript(await bytesCapped(r, TRANSCRIPT_MAX_BYTES));   // kanban #4831: bounded
      if (toHex(t.roundId) !== toHex(roundId) || toHex(t.entryId) !== toHex(entryId)) return false;
      if (signal.aborted || t.batches.every((x) => this.signedFrames.has(toHex(batchId(x))))) return false;
      await this.#ownFrames(t, await this.entryFor(entryId, signal), roundId, entryId, { end: false });
      return false;
    } catch (e) { return e.nodeFault === true; }
  }

  /**
   * A BATCH THE HOME SEAT REFUSED, OFFERED TO THE PEERS (kanban #2515): queued behind every batch before it, fed, and kept
   * when enough peers took it. Otherwise it is taken back out of the queue and no feed is left pointing past it. Answers true when
   * it is kept; else a peer's own 'stake not seen' when one that never took a batch of this run waits for the stake (kanban #6676:
   * a peer that has taken one has seen it), else false.
   */
  async #carriedByPeers(bytes, through) {
    const at = this.published.length;
    this.published.push({ bytes, through });
    this.carrying = at;
    try {
      this.pumpPeers();
      // A SILENT SEAT DOES NOT HOLD THE NEXT BATCH (kanban #6126): one that took it decides, the others have a moment more and go on with their own feeds
      let all = false; const every = this.awaitPeers().finally(() => { all = true; });
      while (!all && !this.peers.some((base) => this.peerFeed(base).next > at)) await this.#within(every, 25);
      if (!all) await this.#within(every, PEERS_MORE_MS);
    } finally { this.carrying = null; }
    const took = this.peers.filter((base) => this.peerFeed(base).next > at).length;
    // ONE SEAT THAT TOOK IT IS ENOUGH TO KEEP IT (kanban #3711, spec ruling 2026-11-25 on the rest of #3696): once any seat
    // holds a batch on a head the client never signs a second one there - two signed batches on one previousHash are a §13B
    // fork. It stays on the chain, is resent as it is to the home seat (#homeCatchUp) and every seat (their feeds), and the
    // run goes on on top of it; a home seat that refuses its content keeps that view, and §13C settles the split at the close.
    // Measured before: one peer of two took it, it was spliced out, and the run ended as a node fault at the resume.
    if (took >= 1) return true;
    this.published.splice(at, 1);
    for (const base of this.peers) { const f = this.peerFeed(base); if (f.next > at) f.next = at; }
    const waits = this.peers.map((base) => this.peerFeed(base)).find((f) => f.next === 0 && String(f.why).startsWith(`error ${STAKE_NOT_SEEN}`));
    return waits ? waits.why : false;
  }

  // NO `invoice()` AND NO `payStake()` (§23.6, RULED 2026-09-22 22:59). They quoted a joined player the
  // hold invoice their entry named and paid it through the wallet - the withdrawn Lightning custody's stake-in, gone with it.
  // A lock round's stake is locked in the federation by `page-lock.js`, and the page already refused
  // to reach either of these for a lock round or a free one, which is every round that can exist now.

  /**
   * PAY THE ENTRY'S DONATION TO THE SET, SHARE BY SHARE. Takes an entry and a
   * set; there is no argument an invoice could arrive in.
   *
   * ONCE PER PLAYER PER ROUND, ACROSS A RELOAD, when handed the tab's
   * `storage`: every share is noted there before the wallet is asked, and a
   * share already noted is never asked again - a reload over a kept lock
   * reports what was paid and left unpaid, and sends nothing.
   */
  async payDonation(entry, set, { round, connection, curve, fetcher = (u) => fetch(u), log, random, storage, payWith = null, ...options } = {}) {
    const none = { paid: [], failed: [], unknown: [], paidMsat: 0n, asked: 0 };
    if (!entry || typeof entry.donationMsat !== 'bigint') return { ok: false, ...none, why: 'there is no entry whose donation to pay' };
    if (entry.donationMsat === 0n) return { ok: true, ...none, why: 'this entry donates nothing, so nothing is paid' };
    // A SET OF KEYS IS PAID IN THE LOCK TRANSACTION, not here (2026-10-03, FEDERATION.md): nothing to send over Lightning
    if (set && donationSetPaysKeys(set.recipients))
      return { ok: true, ...none, paidMsat: entry.donationMsat, inLock: true, why: 'paid in the federation, in the same transaction as the stake' };
    // NOT BEFORE THE SIGNER NODES HOLD THE STAKE (M3.2 6e, §22A): the donation is part of
    // one wallet commitment, counted over financially activated entries only.
    // Measured before: a joined entry whose stake nobody had seen paid 2000 msat
    // to the recipients - a player who never paid the stake had donated anyway.
    // `stakeCommitted` is the settlement signer nodes' own count (`watchStake`), not
    // this page's memory of having paid.
    if (this.stakeCommitted !== true)
      return { ok: false, ...none, why: 'the stake is not in yet: no seat has counted it, so no donation leaves the wallet' };
    if (!set || !Array.isArray(set.recipients)) return { ok: false, ...none, why: 'there is no donation set to pay' };
    if (round) {
      const named = donationSetMatchesRound(round, set.recipients);
      if (!named.ok) return { ok: false, ...none, why: named.why };
    }
    // THE PLAYER WALLET PAYS IT (2026-10-01: "donation is paid by the player as well"): `payWith(invoice)` -
    // the federation player wallet's own send - in place of a wallet connection; each share's invoice is still the
    // recipient's own, checked against its pay request, as below.
    const where = payWith ? { ok: true } : (typeof connection === 'string' ? parseConnection(connection) : connection);
    if (!where || !where.ok) return { ok: false, ...none, why: (where && where.why) || 'there is no wallet connection to pay the donation with' };
    if (!payWith && (!curve || typeof curve.ecdhShared !== 'function' || typeof curve.signSchnorr !== 'function'))
      return { ok: false, ...none, why: 'talking to a wallet needs a curve, and none was injected' };
    const split = splitDonation({ donationMsat: entry.donationMsat, recipients: set.recipients });
    if (!split.owed) return { ok: false, ...none, why: split.why };
    const network = round && donationKeysForNetworkId(round.networkId) ? donationKeysForNetworkId(round.networkId).network : null;
    const comment = entry.playerPubkey instanceof Uint8Array ? toHex(entry.playerPubkey) : '';
    const whose = storage ? { roundId: entry.roundId || (this.where && this.where.roundId), playerPubkey: entry.playerPubkey } : null;
    if (whose && !(whose.roundId instanceof Uint8Array && whose.roundId.length === 32
      && whose.playerPubkey instanceof Uint8Array && whose.playerPubkey.length === 32))
      return { ok: false, ...none, why: 'the entry names no round and player to keep the donation\'s record under' };
    const noted = whose ? donationPaidRecord(storage, whose) : null;

    const paid = [];
    const failed = [];
    const unknown = [];
    let kept = 0;
    for (const share of split.shares) {
      if (share.amountMsat === 0n) continue;
      // ALREADY NOTED: paid, unpaid, or asked when the tab went away. Never asked again.
      const before = noted && noted.shares[share.lnurl];
      if (before) {
        kept++;
        const at = { lnurl: share.lnurl, amountMsat: BigInt(before.amountMsat), kept: true };
        if (before.state === 'paid') paid.push({ ...at, url: before.url });
        else if (before.state === 'unpaid') failed.push({ ...at, why: before.why });
        else unknown.push({ ...at, why: 'this tab asked its wallet for it before a reload and never heard the answer, so it is not asked again' });
        continue;
      }
      const note = (n) => (whose ? noteDonationShare(storage, whose, share.lnurl, { amountMsat: share.amountMsat, ...n }) : true);
      const unpaid = (why) => { failed.push({ lnurl: share.lnurl, amountMsat: share.amountMsat, why }); note({ state: 'unpaid', why }); };
      let url;
      try { url = urlOfLnurl(share.lnurl); } catch (e) { unpaid(`that recipient is no LNURL: ${e.message}`); continue; }
      let asks;
      try { asks = payRequestStands(await readJsonUpTo(await fetcher(url), LNURL_ANSWER_BYTES_MAX), share.amountMsat); }   // kanban #4027: to a bound
      catch (e) { unpaid(`the recipient's endpoint did not answer: ${e.message}`); continue; }
      if (!asks.ok) { unpaid(asks.why); continue; }
      let answer;
      try { answer = await readJsonUpTo(await fetcher(callbackFor({ callback: asks.callback, amountMsat: share.amountMsat, comment, commentAllowed: asks.commentAllowed })), LNURL_ANSWER_BYTES_MAX); }
      catch (e) { unpaid(`the recipient's callback did not answer: ${e.message}`); continue; }
      if (answer && answer.status === 'ERROR') { unpaid(`the recipient refused: ${String(answer.reason || '').slice(0, 120)}`); continue; }
      const fits = invoiceAnswersPayRequest({ invoice: answer && answer.pr, amountMsat: share.amountMsat, metadata: asks.metadata, network });
      if (!fits.ok) { unpaid(fits.why); continue; }
      // NOTED BEFORE THE WALLET IS ASKED: a tab that cannot keep the note does
      // not ask, because a reload would ask again.
      if (!note({ state: 'asked' })) { unpaid('this tab could not keep a record of the payment, so the wallet is not asked - a reload would ask it again'); continue; }
      let wallet;
      if (payWith) { try { wallet = await payWith(answer.pr); } catch (e) { wallet = { ok: false, why: String((e && e.message) || e) }; } }
      else wallet = await payInvoice(where, answer.pr, {
        curve, random: random || ((n) => crypto.getRandomValues(new Uint8Array(n))), ...options,
      });
      // A PAYMENT WHOSE OUTCOME THE WALLET LEFT UNKNOWN (kanban #3693: it said paid with a preimage that is not the
      // invoice's) is neither paid nor unpaid: it stays noted as asked, so a reload reports it unknown and never asks again.
      if (!wallet.ok && wallet.unknown) { unknown.push({ lnurl: share.lnurl, amountMsat: share.amountMsat, why: `the wallet's answer does not show it paid: ${wallet.why}` }); continue; }
      if (!wallet.ok) { unpaid(`the wallet did not pay it: ${wallet.why}`); continue; }
      if (typeof wallet.preimage === 'string' && /^[0-9a-f]{64}$/i.test(wallet.preimage)
        && toHex(sha256(fromHex(wallet.preimage.toLowerCase()))) !== toHex(fits.paymentHash)) {
        unknown.push({ lnurl: share.lnurl, amountMsat: share.amountMsat, why: 'the wallet said it paid, and its preimage is not the invoice\'s' });
        continue;
      }
      paid.push({ lnurl: share.lnurl, url, amountMsat: share.amountMsat, paymentHash: fits.paymentHash, preimage: wallet.preimage });
      note({ state: 'paid', url });
      if (log && typeof log.record === 'function') log.record({ amountMsat: share.amountMsat, paymentHash: fits.paymentHash, roundId: entry.roundId || (this.where && this.where.roundId), kind: 'donation' });
    }
    const after = donationAfterFailures({ shares: split.shares.filter((s) => s.amountMsat > 0n), failed: failed.map((f) => f.lnurl) });
    const sum = (list) => list.reduce((t, p) => t + p.amountMsat, 0n);
    return { ok: failed.length === 0 && unknown.length === 0, paid, failed, unknown, paidMsat: sum(paid),
      unpaidMsat: after.unpaidMsat, unknownMsat: sum(unknown), kept, asked: paid.length - paid.filter((p) => p.kept).length,
      why: unknown.length ? `${unknown.length} share(s) asked of the wallet before a reload, outcome unknown; ${after.why}` : after.why };
  }

  /**
   * COUNT THE SETTLEMENT SIGNER NODES THAT HAVE SEEN THIS STAKE HELD, until enough
   * have (23.1 step 5). Asked lightly - once every `everyMs` - and stopped the
   * moment N >= T, or when the run ends or this client closes.
   *
   * THE COUNT IS A LABEL AND NOTHING WAITS ON IT. The player drives the whole
   * time: ticks a node has not seen the stake for are held and sent once it
   * has (the late-payer path), and every node refuses its own receipt until it
   * has seen the hold. `stakeCommitted` says what the committee has seen; it
   * does not decide what the player may do.
   */
  //
  // ONE WATCH AT A TIME. The page starts it from the signer node and again after a
  // payment; a second start returns the watch already running rather than
  // polling every signer node twice.
  watchStake({ signerNodes, nodes, contract, everyMs = 2000, settlementEveryMs = 5000, fetcher } = {}) {
    if (this.stakeWatch) return this.stakeWatch;
    // A COUNT THAT IS OVER STAYS OVER. Committed, the run ended, or this client
    // closed: the last count is handed back and no node is asked. The chip
    // paints every 500 ms, and this is what stops it restarting a finished
    // count - a rule here, where the suite runs it, not only in index.html.
    // Measured before: a second call after committed polled every signer node again.
    if (this.stakeCommitted || this.ended || this.stakeWatchStopped)
      return Promise.resolve(this.stakeCount);
    const eid = (this.where && this.where.entryId) || (this.joinedEntry && entryId(this.joinedEntry));
    if (!eid) return Promise.reject(new Error('there is no entry to count: join first'));
    this.stakeWatch = (async () => {
      for (;;) {
        const s = await stakeSeenBy({ entryId: eid, signerNodes, nodes, contract, ...(fetcher ? { fetcher } : {}) });
        this.stakePolls++;
        this.stakeCount = s;
        this.stakeCommitted = s.committed;
        // COMMITTED IS WHERE THE NEXT WAIT BEGINS: the run, the close, the
        // objection window, the settle. The signer nodes are asked about that now.
        if (s.committed && !this.stakeWatchStopped)
          this.watchSettlement({ signerNodes, nodes, everyMs: settlementEveryMs, ...(fetcher ? { fetcher } : {}) })
            .catch(() => { /* a stake with no signer node to ask has nothing to say */ });
        if (s.committed || this.ended || this.stakeWatchStopped) return s;
        await new Promise((r) => setTimeout(r, everyMs));
        if (this.ended || this.stakeWatchStopped) return this.stakeCount;
      }
    })().finally(() => { this.stakeWatch = null; });
    return this.stakeWatch;
  }

  /**
   * WHERE THIS ENTRY'S STAKE STANDS, asked of every settlement signer node (MF item
   * 14): "the player is waiting on other people's machines and must be told
   * so, with the refund path visible the whole time". Started once the stake
   * is committed, asked every `everyMs`, and stopped when every signer node that
   * answers has moved the hold (settled, handed back, expired) or this client
   * closes. The answer rides on `stakeCount`, which is what the page already
   * hands the chip, so the chip says it with no new wiring.
   */
  watchSettlement({ signerNodes, nodes, everyMs = 5000, fetcher } = {}) {
    if (this.settlementWatch) return this.settlementWatch;
    if (this.settlementOver || this.stakeWatchStopped) return Promise.resolve(this.settlement);
    const eid = (this.where && this.where.entryId) || (this.joinedEntry && entryId(this.joinedEntry));
    if (!eid) return Promise.reject(new Error('there is no entry to ask about: join first'));
    this.settlementWatch = (async () => {
      for (;;) {
        const s = await settlementBy({ entryId: eid, signerNodes, nodes, ...(fetcher ? { fetcher } : {}) });
        this.settlementPolls++;
        this.settlement = s;
        this.stakeCount = { ...(this.stakeCount || {}), settlement: s };
        if (settlementDecided(s)) { this.settlementOver = true; return s; }
        if (this.stakeWatchStopped) return s;
        await new Promise((r) => setTimeout(r, everyMs));
        if (this.stakeWatchStopped) return this.settlement;
      }
    })().finally(() => { this.settlementWatch = null; });
    return this.settlementWatch;
  }

  /**
   * HAS THE NODE SEEN THIS ENTRY'S STAKE HELD? `GET /stake` (23.1 step 5).
   * An answer, never a throw: `{ ok, state, paidMsat }` or `{ ok: false, why }`.
   */
  async stakeSeen(eid) {
    try {
      const r = await readWithOneRetry(fetch, `${this.base}/stake?entry=${toHex(eid)}`);
      if (!r.ok) return { ok: false, status: r.status, why: (await reasonUpTo(r)).trim() };   // kanban #4017: read to a bound
      const said = await readJsonUpTo(r, STAKE_ANSWER_BYTES_MAX);
      return { ok: true, state: said.state, paidMsat: BigInt(said.paidMsat) };
    } catch (e) {
      return { ok: false, why: `the node would not say whether it saw the stake: ${e.message}` };
    }
  }

  /**
   * WHERE THE NODE GOT TO, after a socket dropped.
   *
   * The daemon never asks for a retransmission - publishing is the client's
   * duty - so what a reconnecting client needs is not its batches back but
   * the two numbers that let it carry on: the next tick this node is owed and
   * the chain head to hang it off. Both are in the transcript it already
   * serves, and the marks' head is in the checkpoints beside it.
   *
   * Checked, not taken. The node checks the chain before serving, and that is
   * exactly why the client must check it again: a client that resumed from a
   * head a node made up would build every later batch onto a history nobody
   * has, and would only find out at settlement.
   *
   * There is no signature to check here, and none is invented: an `InputBatch`
   * carries none in this protocol - the chain hash is its integrity - so the
   * checks that apply are that the transcript is for the round and entry this
   * client asked about, that the chain is unbroken, and that the records are
   * whole.
   */
  /**
   * This entry's own contract, fetched and then checked against its id.
   *
   * The id IS the hash of the bytes, so this needs no trust: a node that hands
   * back another entry, or the same one with a friendlier `joinTick`, does not
   * hash to what was asked for. 25.1's rule about chain providers is the same
   * rule - a provider may omit, and it may not forge.
   */
  /**
   * THE PLAYER'S OWN READ OF ITS INPUTS, SIGNED (kanban #4093, ruling #4355 part 1): while a shared-world round runs, the seats answer an entry's
   * inputs (GET /transcript) only to a request signed by that entry's session key. The key is the entry's (entryFor, kept per entry); a read
   * that cannot be signed goes unsigned, as before.
   */
  async inputsReadInit(roundId, entryId, signal = null) {
    try {
      if (!this.sessionKeyOf) this.sessionKeyOf = new Map();
      const k = toHex(entryId);
      if (!this.sessionKeyOf.has(k)) this.sessionKeyOf.set(k, (await this.entryFor(entryId, signal)).sessionPubkey);
      const value = await inputsReadHeader({ roundId, entryId, signer: this.sessionKeyOf.get(k), sign: this.sign });
      return { headers: { [INPUTS_READ_HEADER]: value } };
    } catch { return undefined; }
  }

  /**
   * A READ OF AN ENTRY'S INPUTS, signed when it can be (kanban #4093) - and unsigned again when the signed one cannot reach the seat at all:
   * a seat on code older than #4093 does not allow the x-arena-inputs-read header in its CORS answer, so the browser refuses the signed
   * request before it is sent (measured live 2026-12-04 19:23Z: the page with the signing bundle and seats on 36f315331 - the canary's
   * transcript reads failed and its round timed out). A seat that answers (any status) is taken at its word.
   */
  async readInputs(url, roundId, entryId, signal = null) {
    const init = await this.inputsReadInit(roundId, entryId, signal), stop = signal ? { signal } : undefined;
    if (!init) return readWithOneRetry(fetch, url, stop);
    try { return await readWithOneRetry(fetch, url, { ...init, ...stop }); }
    catch (e) { if (signal && signal.aborted) throw e; return readWithOneRetry(fetch, url, stop); }
  }

  async entryFor(id, signal = null) {
    const r = await readWithOneRetry(fetch, `${this.base}/entry?id=${toHex(id)}`, signal ? { signal } : undefined);
    if (!r.ok) throw new Error(`the node has no entry ${toHex(id)}: ${(await reasonUpTo(r)).trim()}`);   // kanban #4017: read to a bound

    const bytes = await bytesCapped(r, ENTRY_ANSWER_BYTES_MAX).catch((e) => { throw new Error(`the node's answer for entry ${toHex(id)}: ${e.message}`, { cause: e }); });   // kanban #4027
    let entry;
    try { entry = decodeEntryContract(bytes); }
    catch (e) { throw new Error(`that entry will not decode: ${e.message}`); }

    if (toHex(entryId(entry)) !== toHex(id))
      throw new Error(
        `the node returned entry ${toHex(entryId(entry))} for ${toHex(id)}, `
        + 'so that is not the contract this player signed');
    return entry;
  }

  /**
   * THE ROUND, BY ITS ID, CHECKED AS `entryFor` CHECKS AN ENTRY: its id is the hash of its bytes, so a
   * node that returned another round - or this one with another run length - fails the comparison.
   * What it answers is read, not trusted. (M3 R1 R3: a run's length is its round's, and a client that
   * reconnects before it was told the round still has to know it.)
   */
  async roundFor(id, signal = null) {
    const r = await readWithOneRetry(fetch, `${this.base}/round?id=${toHex(id)}`, signal ? { signal } : undefined);
    if (!r.ok) throw new Error(`the node has no round ${toHex(id)}: ${(await reasonUpTo(r)).trim()}`);   // kanban #4017: read to a bound
    const bytes = await bytesCapped(r, ROUND_CONTRACT_BYTES_MAX).catch((e) => { throw new Error(`the node's answer for round ${toHex(id)}: ${e.message}`, { cause: e }); });   // kanban #4027
    let round;
    try { round = decodeRoundContract(bytes); }
    catch (e) { throw new Error(`that round will not decode: ${e.message}`); }
    if (toHex(roundId(round)) !== toHex(id))
      throw new Error(`the node returned round ${toHex(roundId(round))} for ${toHex(id)}, so that is not the round this player entered`);
    return round;
  }

  /** No batch is out, and `drain` sends none until `resume` has counted (`counting`, kanban #6074). The words of a batch nobody took are held again. */
  async #settled() {
    do {
      this.counting = true;
      if (this.publishing) { try { await this.publishing; } catch { /* its words are back in the hold */ } }
    } while (this.publishing);
  }

  async resume({ roundId, entryId }) {
    this.counting = false;   // one that failed half way holds nothing back
    // A RUN THAT ENDED STAYS ENDED, and a socket coming back does not undo it.
    //
    // `endRun` said VOID on the publish path: the hold filled, a tick was
    // dropped, and no transcript from there can be replayed. This used to
    // answer such a client with a tick number and a chain head anyway, and the
    // page read that as a healthy session - status `ready`, the player still
    // driving, every later tick silently discarded and nobody told. That is a
    // disconnect working as an escape hatch, and in the operator's favour: a
    // link the operator owns ends the run and the client shows no sign of it.
    //
    // Refused by name and with NO NUMBERS. This decides nothing - the outcome
    // was decided where the fault happened - it only declines to re-animate it.
    if (this.ended)
      throw new Error(
        `this run ended ${this.ending}: ${this.endingReason} - a socket coming `
        + 'back does not resume it');

    // BEFORE THE FIRST BATCH IS OUT NOTHING ELSE CARRIES THE RUN (kanban #6103): `drain` waits for this read, and a home seat that opened the socket and left it unanswered held the first mark of the run past its
    // time for up to a minute. As long as for a batch, then the read is ended, the socket let go, and the other seats take the run. Not for a page loaded again: its numbers come from here alone
    // A batch that is only on offer (`carrying`) is not out yet (kanban #7690): counted as one, it took the limit away, the peers waited for the stake, and no seat got a tick for 40 s
    const out = this.carrying === null ? this.published.length : this.carrying;
    const limit = !this.reloading && !out && this.peers.length ? AbortSignal.timeout(this.batchAnswerMs) : null;
    const r = await this.readInputs(
      `${this.base}/transcript?round=${toHex(roundId)}&entry=${toHex(entryId)}`, roundId, entryId, limit);
    if (!r.ok) throw new Error(`the node refused the transcript: ${(await reasonUpTo(r)).trim()}`);   // kanban #4017: read to a bound

    const bytes = await bytesCapped(r, TRANSCRIPT_MAX_BYTES).catch((e) => { throw new Error(`the node's transcript: ${e.message}`, { cause: e }); });   // kanban #4027
    let t;
    try { t = decodeTranscript(bytes); }
    catch (e) { throw new Error(`the transcript will not decode: ${e.message}`); }

    if (toHex(t.roundId) !== toHex(roundId) || toHex(t.entryId) !== toHex(entryId))
      throw new Error(
        `the transcript is for round ${toHex(t.roundId)} entry ${toHex(t.entryId)}, `
        + `and this client asked about ${toHex(roundId)} ${toHex(entryId)}`);

    const ok = checkTranscript(t);
    if (!ok.ok) throw new Error(`the transcript is broken at ${ok.in} ${ok.at}: ${ok.why}`);

    // AND IT BEGINS WHERE THIS PLAYER JOINED, which for a late entrant is not
    // tick zero.
    //
    // 0.8: "late join is a normal feature, not merely reconnect", and section
    // 7: "late joins simply add more Entry Contracts". So the tick a run
    // starts at is in the entry the player signed, and this line used to fall
    // back to 0 when the node returned an empty transcript - a player who
    // joined at 50 and reconnected before publishing anything would have
    // resumed numbering from 0, and every batch after that would be the inputs
    // of one tick carrying the number of another.
    //
    // THE ENTRY IS FETCHED AND THEN HASHED, not taken on the node's word: its
    // id is the hash of its bytes, so a node that returned somebody else's
    // entry - or an edited one with a friendlier join tick - fails the
    // comparison. Nothing here trusts the answer; it checks it.
    const entry = await this.entryFor(entryId, limit);
    // AND IT ENDS WHERE ITS ROUND'S RUN ENDS: the run length off the round, fetched and hashed like the
    // entry (M3 R1 R3) - a reconnect may come before the page was told the round (setRound).
    const round = await this.roundFor(roundId, limit);
    const belongs = transcriptBelongsToEntry(t, entry, round.blockTicks);
    if (!belongs.ok && t.batches.length)
      throw new Error(`the transcript is not this entry's run: ${belongs.why}`);

    // EVERY SERVED BATCH IS ONE THIS CLIENT SIGNED, or none of it is taken (kanban #1567, feedback #013 by Hexbox Tools).
    // Measured before: a home seat appended 120 forged ticks to its own store and refused the player's next batch; this
    // resume signed the forgery and fed it to the honest peer, which stored it as the player's, and the player's real
    // inputs went on 120 ticks late. Nothing served is signed here - ever.
    // A HOME SEAT THAT SERVES A BATCH THIS CLIENT NEVER SIGNED, WHILE THIS TAB HOLDS ITS OWN CHAIN, IS THAT SEAT'S FAULT ALONE (kanban #4202,
    // audit #4138; the #3002 rule for #homeForged): one forged batch and a dropped socket ended the honest run at the reconnect. With
    // `published` held here, the seat is named on `homeFault`, nothing it served is taken, nothing rewinds, and the peers carry the run.
    let frames;
    try { frames = await this.#ownFrames(t, entry, roundId, entryId, { end: !this.published.length }); }
    catch (e) {
      if (!(e && e.nodeFault && this.published.length && this.homeFault)) throw e;
      let same = 0;
      while (same < Math.min(t.batches.length, this.published.length)
        && toHex(batchId(t.batches[same])) === toHex(splitSignedBatch(this.published[same].bytes).id)) same++;
      this.homeHolds = Math.min(this.homeHolds, same);
      const { adopted, receipts, headWithheld } = await this.carriedHead({ roundId, entryId });
      if (adopted) this.#headTo(adopted);
      const kept = headWithheld ? this.head : adopted;
      return { ticks: ok.ticks, batches: t.batches.length, nextTick: this.nextTick, batchHead: this.batchHead, head: this.head, receipts,
        homeFault: this.homeFault, live: kept !== null, witnessed: kept ? this.witnessed(kept) : 0, transcript: t };
    }
    // AND IT IS NOT SHORTER THAN WHAT THIS PLAYER ALREADY PUBLISHED (kanban #2410, feedback #014 by Hexbox Tools). Every
    // served batch being the player's is not enough: a home seat that cut its store back to a prefix of the player's own
    // batches served a chain that verifies, the resume rewound nextTick/batchHead to it and the client signed a second
    // batch on a previousHash it had already built on - an equivocation the honest peers, holding the longer chain,
    // refuse forever. Measured before: after 60 ticks the seat cut to 30, the client re-signed ticks 30..59 on the old
    // head with the inputs recorded for 60..89. So the served chain must carry every batch this client published, in
    // order (`published`, this tab), and no committee peer may hold a longer chain the player signed (after a reload,
    // when `published` is empty). Either way it is that seat's fault, and nothing is signed again on an old head.
    // A HOME SEAT SHORT OF ONLY WHAT THE PEERS CARRIED IS NO FAULT (kanban #3343, audit play-a6-1-1, high): after #2515/#3215 a batch the
    // home seat refused and the peers took is published here and not held there (homeHolds) - the designed state. A home seat that refused
    // one batch and then dropped the socket had this resume read that as a rewind and end the honest run (the peer kept 120 of 180 ticks).
    // A served chain that is a prefix of `published` and holds at least what that seat took is kept as it is: nothing rewinds, the chain
    // goes on from `published`, and #homeCatchUp feeds the seat the rest. A fork, or less than the seat itself took, is still its fault.
    // A CUT OR FORKED CHAIN FROM A HOME SEAT THAT TOOK `published` IS THAT SEAT'S FAULT ALONE TOO (kanban #4590, audit wf20-c0-page-play-1, high):
    // a home seat that acked every batch, then cut its store back to a prefix of the player's batches and dropped the socket, had this resume
    // end the honest run (#2410's endRun) at a tick the seat chose - the peers kept only what came before the drop. The #4202 ruling now covers
    // it: the seat is named on `homeFault`, it is counted as holding only the common prefix, nothing rewinds or is signed again, and
    // #homeCatchUp and the peers' feeds carry the run on from `published`.
    const carried = this.#notBehindPublished(t);
    if (carried === 'homeFault') {
      const { adopted, receipts, headWithheld } = await this.carriedHead({ roundId, entryId });
      if (adopted) this.#headTo(adopted);
      const kept = headWithheld ? this.head : adopted;
      return { ticks: ok.ticks, batches: t.batches.length, nextTick: this.nextTick, batchHead: this.batchHead, head: this.head, receipts,
        homeFault: this.homeFault, live: kept !== null, witnessed: kept ? this.witnessed(kept) : 0, transcript: t };
    }
    let homeCount = null;
    let carried2 = carried;
    // NOTHING IS OUT WHILE THE TWO NUMBERS ARE COUNTED (kanban #6074, devnet 2026-12-22, round 95576724): the peers get batches while a reconnect
    // resumes, and the words of one still out are neither in `nextTick` nor in `hold` - the sum below was that batch short and the next drain ended
    // both players' honest runs. So its answer is waited for (a seat has peerAnswerMs for it) and the next one goes out after the count. From
    // #settled to the count nothing here waits for the network.
    if (carried) await this.#settled();
    if (!carried) {
      const publishedAt = this.published.length;
      let longer = await this.#notBehindPeers(t, entry, roundId, entryId);
      await this.#settled();
      // A BATCH THE PEERS TOOK WHILE THIS READ WAS OUT (kanban #4717: drain() no longer waits for a reconnect's resume) is checked against
      // the served chain again: one past it keeps this tab's numbers (the #3343 rule) - never a rewind onto a head already built on.
      if (this.published.length !== publishedAt) {
        carried2 = this.#notBehindPublished(t);
        if (carried2 === 'homeFault') {
          this.counting = false;
          const { adopted, receipts, headWithheld } = await this.carriedHead({ roundId, entryId });
          if (adopted) this.#headTo(adopted);
          const kept = headWithheld ? this.head : adopted;
          return { ticks: ok.ticks, batches: t.batches.length, nextTick: this.nextTick, batchHead: this.batchHead, head: this.head, receipts,
            homeFault: this.homeFault, live: kept !== null, witnessed: kept ? this.witnessed(kept) : 0, transcript: t };
        }
        if (carried2) longer = null;
      }
      // A PEER'S LONGER CHAIN THAT EXTENDS THE HOME SEAT'S IS THE PLAYER'S RUN (kanban #4202, audit #4138, q91-2b): after a reload `published`
      // is empty, and the designed #2515/#3215 state - the home seat refused a batch, the peers carried it - was read as the home seat's
      // fault and ended the run. A peer chain every batch of which verifies under this entry's session key, with the home chain a prefix
      // of it, is taken as this client's own (its frames as the player signed them); the home seat is fed the rest (#homeCatchUp).
      if (longer) { homeCount = t.batches.length; t = longer.t; frames = longer.frames; }
    }

    if (this.reloading) {
      const own = await this.#batchesInTab(entry, roundId, entryId, t, round);
      if (own.length) { homeCount ??= t.batches.length; t = { ...t, batches: [...t.batches, ...own.map((x) => x.b)] }; frames = [...frames, ...own.map((x) => x.bytes)]; for (const x of own) this.signedFrames.set(toHex(batchId(x.b)), x.bytes); }
    }
    const before = this.nextTick;
    const last = t.batches[t.batches.length - 1];
    if (!carried2) {
      this.batchHead = last ? batchId(last) : GENESIS;
      this.nextTick = last ? batchTicks(last).at(-1) + 1 : entry.joinTick;
      // (kanban #3758) the heads rebuilt from the served chain; a carried chain (#3343) keeps the ones this tab took, as batchHead does
      { let through = entry.joinTick; this.inputHeads = t.batches.map((b) => { const at = batchTicks(b); if (at.length) through = at.at(-1) + 1; return { through, id: batchId(b) }; }); }
    }

    // THE NODE MAY ALREADY HOLD WHAT THIS CLIENT STILL HOLDS: a batch it took
    // whose answer never arrived. Those words are published, so they leave the
    // hold here - or the next batch would carry them again at the node's next
    // tick. Measured before this: the node took ticks 60..89, the answer was
    // lost, and after the resume tick 90 held the input recorded for 60 - the
    // node ended up with 150 ticks for 120 recorded. Its loads leave with them.
    const landed = this.nextTick - before;
    if (landed > 0 && landed <= this.hold.length) {
      this.hold = this.hold.slice(landed);
      this.held = this.hold.length;
      this.loads = this.loads.filter(([at]) => at >= this.nextTick);
      this.samples = this.samples.filter(([at]) => at >= this.nextTick);
      this.tapes = this.tapes.filter(([at]) => at >= this.nextTick);
      this.attests = this.attests.filter(([at]) => at >= this.nextTick);
      this.batchesLandedUnheard++;
    }
    // AND THE PEERS ARE FED WHAT THIS NODE TOOK, including a batch whose answer
    // was lost, in the node's own order - a peer missing one refuses the rest.
    // THE FRAMES THIS CLIENT SIGNED, as it signed them (kanban #1567) - never a fresh signature over what a seat served.
    for (let i = this.published.length; i < t.batches.length; i++) {
      const b = t.batches[i];
      this.published.push({ bytes: frames[i], through: batchTicks(b).at(-1) + 1 });
    }
    this.homeHolds = homeCount === null ? t.batches.length : homeCount;

    // AND THE COUNT OF WHAT THIS CLIENT HAS ACCEPTED IS RECONCILED WITH IT.
    //
    // `offered` exists so that `nextTick + held` can be checked against it
    // before a batch goes out. A resume moves `nextTick` to whatever the node
    // is owed, so the count has to move with it or the very next drain would
    // read as a client that had lost a tick and would end the run for it.
    this.offered = this.nextTick + this.hold.length;
    this.counting = false;
    this.counted = true;    // the numbers stand: `drain` waits for none of the reads below (kanban #7690)
    // the home seat is fed from here on, not after the reads below (kanban #6126): its marks may be 25 s late at most
    if (this.peers.length) this.#homeCatchUp().catch(() => { /* the next batch asks again */ });

    // AND THE MARKS' HEAD, which is the other chain and was lost the same way -
    // but it is NOT taken from the node's last mark.
    //
    // That is what this used to do, and it was the 5-of-7 rule standing in one
    // function and missing in the next: after a drop the client adopted
    // whatever the node held, on that node's word alone. A run that lost its
    // socket was then chaining onto a mark four committee members had never
    // seen, and the operator of a short committee was paid for it.
    //
    // So the marks are walked NEWEST FIRST and the first one that five
    // distinct committee keys have receipted becomes the head. The receipts
    // are the ones just recovered, each verified here; a duplicate signer
    // cannot inflate the count and a receipt that fails its mark, the
    // committee or its signature never reached the count at all.
    const { adopted, receipts, headWithheld } = await this.carriedHead({ roundId, entryId });
    if (adopted) this.#headTo(adopted);
    // a home seat whose list left this client's live head out (kanban #1732): the head is kept, and it is still live
    const kept = headWithheld ? this.head : adopted;

    return { ticks: ok.ticks, batches: t.batches.length, nextTick: this.nextTick,
             batchHead: this.batchHead, head: this.head, receipts, ...(headWithheld ? { headWithheld: true } : {}),
             live: kept !== null, witnessed: kept ? this.witnessed(kept) : 0, transcript: t };
  }

  /**
   * THIS CLIENT'S OWN SIGNED FRAME FOR EVERY BATCH A SEAT SERVED (kanban #1567), in the transcript's order: the frame it
   * signed and kept, or - after a reload, when it kept nothing - the seat's copy of its signature (GET /batch-signatures),
   * VERIFIED under this entry's session key. A served batch with neither is not this player's: the seat that served it
   * wrote it itself. That is a node fault, named on `nodeFault`; the run ends there (VOID, the seat's fault, never the
   * player's) and nothing of it is signed or handed to a peer.
   */
  async #ownFrames(t, entry, roundId, entryId, { end = true } = {}) {
    const frames = new Array(t.batches.length);
    const missing = [];
    t.batches.forEach((b, i) => {
      const kept = this.signedFrames.get(toHex(batchId(b)));
      if (kept) frames[i] = kept; else missing.push(i);
    });
    if (!missing.length) return frames;
    let sigs = null;
    let asked = null;
    try {
      const r = await readWithOneRetry(fetch, `${this.base}/batch-signatures?round=${toHex(roundId)}&entry=${toHex(entryId)}`);
      if (r.ok) sigs = await bytesCapped(r, BATCH_SIGS_MAX_BYTES);   // kanban #4831: bounded as a peer's (#2720)
      else asked = `it answered ${r.status} for the batches' signatures`;
    } catch (e) { asked = `it would not hand over the batches' signatures: ${e.message}`; }
    const W = SIGNED_BATCH_SIGNATURE_BYTES;
    for (const i of missing) {
      const b = t.batches[i];
      const id = batchId(b);
      const sig = sigs && sigs.length >= (i + 1) * W ? sigs.slice(i * W, (i + 1) * W) : null;
      if (sig && sig.some((x) => x !== 0) && await this.verifySession(sig, id, entry.sessionPubkey)) {
        frames[i] = joinSignedBatch(encodeInputBatch(b), sig);
        this.signedFrames.set(toHex(id), frames[i]);
        continue;
      }
      const ticks = batchTicks(b);
      const why = `the node at ${this.base} serves a batch at ticks ${b.firstTick}..${ticks.length ? ticks.at(-1) : b.firstTick} `
        + `as this entry's that this client never signed (${sig ? 'its signature does not verify under the session key' : (asked || 'no signature beside it')}) `
        + '- it is not signed or published again, and that node is not trusted with this run';
      if (!end) { this.homeFault = { base: this.base, firstTick: b.firstTick, batch: i, why }; throw Object.assign(new Error(why), { nodeFault: true }); }
      this.nodeFault = { base: this.base, firstTick: b.firstTick, batch: i, why };
      this.endRun(`node fault: ${why}`);
      throw Object.assign(new Error(why), { nodeFault: true });
    }
    return frames;
  }

  /** A seat whose served chain is behind the player's own (kanban #2410): named on `nodeFault`, the run ends, thrown. */
  #servedBehind(t, why) {
    this.nodeFault = { base: this.base, firstTick: null, batch: t.batches.length, why };
    this.endRun(`node fault: ${why}`);
    throw Object.assign(new Error(why), { nodeFault: true });
  }

  /** The served chain carries every batch this client published, in order (kanban #2410); a shorter or forked one is the seat's fault -
   *  except one short of only the batches the peers carried without it (kanban #3343): answers true then, false when it carries them all.
   *  The seat's fault no longer ends the run (kanban #4590, the #4202 ruling): it is named on `homeFault`, `homeHolds` drops to the common
   *  prefix, and 'homeFault' is answered - nothing rewinds and nothing is signed again. */
  #notBehindPublished(t) {
    for (let i = 0; i < this.published.length; i++) {
      const mine = splitSignedBatch(this.published[i].bytes).id;
      const served = t.batches[i];
      if (served && toHex(batchId(served)) === toHex(mine)) continue;
      // short of only the batches the peers carried without it (kanban #3343): answered true, nothing rewinds
      if (!served && i === t.batches.length && i >= this.homeHolds) return true;
      const why = `the node at ${this.base} serves ${t.batches.length} batches for this entry, `
        + (served ? `and its batch ${i} is not the one this client published there` : `shorter than the ${this.published.length} this client already published`)
        + ' - this client does not rewind and sign again on an older head, and that node is not trusted with this run';
      this.homeFault = { base: this.base, firstTick: served ? served.firstTick : null, batch: i, why };
      this.homeHolds = Math.min(this.homeHolds, i);   // kanban #4590: the batches before `i` are the seat's; #homeCatchUp feeds it the rest
      return 'homeFault';
    }
    return false;
  }

  /**
   * NO COMMITTEE PEER HOLDS A LONGER CHAIN THE PLAYER SIGNED (kanban #2410): the reload's check, when this tab published
   * nothing yet. A peer is fed a batch only after the home seat took it, so a peer whose chain is longer than the home
   * seat's, ending in a batch whose signature verifies under this entry's session key, shows the home seat dropped
   * batches the player published. A peer that is down, behind, or serves something that does not verify shows nothing.
   */
  async #notBehindPeers(t, entry, roundId, entryId) {
    const n = t.batches.length;
    const shown = await Promise.all((this.peers || []).map((base) => this.#fromPeer(base, (async () => {
      try {
        const q = `round=${toHex(roundId)}&entry=${toHex(entryId)}`;
        const r = await this.#get(`${base}/transcript?${q}`, (u) => this.readInputs(u, roundId, entryId));
        if (!r.ok) return null;
        const pt = decodeTranscript(await bytesCapped(r, TRANSCRIPT_MAX_BYTES));   // kanban #2720: bounded
        if (pt.batches.length <= n || toHex(pt.roundId) !== toHex(roundId) || toHex(pt.entryId) !== toHex(entryId)) return null;
        if (!checkTranscript(pt).ok) return null;
        const s = await readWithOneRetry(fetch, `${base}/batch-signatures?${q}`);
        if (!s.ok) return null;
        const sigs = await bytesCapped(s, BATCH_SIGS_MAX_BYTES);   // kanban #2720: bounded
        const W = SIGNED_BATCH_SIGNATURE_BYTES;
        const k = pt.batches.length - 1;
        if (sigs.length < (k + 1) * W) return null;
        const sig = sigs.slice(k * W, (k + 1) * W);
        if (!sig.some((x) => x !== 0) || !(await this.verifySession(sig, batchId(pt.batches[k]), entry.sessionPubkey))) return null;
        // kanban #4202: adoptable when the home chain is a prefix of it and every batch of it verifies under the session key
        let frames = null;
        const prefix = t.batches.every((b, i) => toHex(batchId(b)) === toHex(batchId(pt.batches[i])));
        if (prefix) {
          frames = [];
          for (let i = 0; i < pt.batches.length; i++) {
            const si = sigs.slice(i * W, (i + 1) * W);
            if (!si.some((x) => x !== 0) || !(await this.verifySession(si, batchId(pt.batches[i]), entry.sessionPubkey))) { frames = null; break; }
            frames.push(joinSignedBatch(encodeInputBatch(pt.batches[i]), si));
          }
        }
        return { base, batches: pt.batches.length, t: pt, frames };
      } catch { return null; }
    })(), null)));
    const adoptable = shown.filter((x) => x && x.frames).sort((x, y) => y.batches - x.batches)[0];   // the longest: a shorter one would be gone on from twice (kanban #6126)
    if (adoptable) {
      for (let i = 0; i < adoptable.t.batches.length; i++) this.signedFrames.set(toHex(batchId(adoptable.t.batches[i])), adoptable.frames[i]);
      return adoptable;
    }
    const longer = shown.find(Boolean);
    if (!longer) return null;
    this.#servedBehind(t, `the node at ${this.base} serves ${n} batches for this entry, shorter than the ${longer.batches} `
      + `this player signed that the committee node at ${longer.base} holds - this client does not rewind and sign again `
      + 'on an older head, and that node is not trusted with this run');
  }

  /**
   * THE NEWEST MARK THE COMMITTEE CARRIES, READ BACK FROM THE NODES: this node's marks, newest first, and the first one
   * that five distinct committee keys have receipted - the receipts recovered from this node and from every peer, each
   * verified. Used by `resume` after a drop or a reload, and by `markNow` when a mark was neither carried nor pending
   *. Moves nothing itself; answers `{ adopted, receipts }`.
   */
  async carriedHead({ roundId, entryId }) {
    // THE MARKS FIRST (kanban #4264): the receipts below are verified only for marks of this entry - the ones this node lists for it, this
    // client's own head and the marks it already holds witnesses for
    const c = await readWithOneRetry(fetch,
      `${this.base}/checkpoints?round=${toHex(roundId)}&entry=${toHex(entryId)}`);
    // kanban #4800: read up to the mark list's cap, as every peer list is (#2720)
    const cb = await bytesCapped(c, CHECKPOINTS_MAX_BYTES);
    if (cb.length % SIGNED_CHECKPOINT_BYTES !== 0)
      throw new Error(
        `${cb.length} bytes is not a whole number of ${SIGNED_CHECKPOINT_BYTES}-byte marks`);
    const wanted = new Set([...this.witnesses.keys(), ...(this.head ? [toHex(this.head)] : [])]);
    // ONLY THIS PLAYER'S OWN SIGNED MARKS OPEN RECEIPT VERIFICATION (kanban #4800, gap in #4264): the list is one seat's word, read with
    // no signature check, so a hostile home seat listed N made-up UNSIGNED marks of this round and entry and answered /receipts with N
    // receipts over exactly those ids, each validly signed by its own key - every one was verified (~120,000 checks, ~2 min per resume,
    // nothing published meanwhile). A listed mark now counts only when its signature verifies under this entry's session key (the key
    // kept per entry, as inputsReadInit keeps it); copies cost no check, and the loop yields. A seat cannot write such a mark.
    let sessionKey = null;
    try {
      if (!this.sessionKeyOf) this.sessionKeyOf = new Map();
      const k = toHex(entryId);
      if (!this.sessionKeyOf.has(k)) this.sessionKeyOf.set(k, (await this.entryFor(entryId)).sessionPubkey);
      sessionKey = this.sessionKeyOf.get(k);
    } catch { sessionKey = null; }   // no entry to check against: no listed mark is taken, only this client's own
    const seenRec = new Set();
    for (let at = 0, n = 0; at < cb.length; at += SIGNED_CHECKPOINT_BYTES, n += 1) {
      if (n > 0 && n % 64 === 0) await new Promise((ok) => setTimeout(ok, 0));
      try {
        const rec = cb.subarray(at, at + SIGNED_CHECKPOINT_BYTES);
        const key = toHex(rec);
        if (seenRec.has(key)) continue;
        seenRec.add(key);
        const { body, signature } = splitSigned(rec);
        const m = decodeCheckpoint(body);
        if (toHex(m.roundId) !== toHex(roundId) || toHex(m.entryId) !== toHex(entryId)) continue;
        const id = checkpointId(m);
        if (wanted.has(toHex(id))) continue;
        if (!sessionKey || !signature.some((x) => x !== 0) || !(await this.verifySession(signature, id, sessionKey))) continue;
        wanted.add(toHex(id));
      } catch { /* read again below, where it throws as before */ }
    }
    const marks = await this.recoverReceipts({ roundId, entryId }, this.base, { marks: wanted });
    // AND EACH COMMITTEE PEER'S OWN RECEIPTS (2026-10-03, the reload in a running round): every node receipts a
    // mark to the client that sent it, so after a RELOAD the newest mark's receipts were in the closed tab - measured on
    // 0.0.2493, all 7 seats held mark 120 with one receipt each (their own), this node's /receipts showed 1, the resume
    // adopted mark 60 and every later mark was refused "does not follow the chain head". Each peer's receipts are
    // verified one by one exactly as this node's, so the 5-of-7 rule is the same; a peer that does not answer adds none.
    const fromPeers = await Promise.all((this.peers || []).map((base) =>
      this.#fromPeer(base, this.recoverReceipts({ roundId, entryId }, base, { marks: wanted }), [])));
    // A SEAT SERVES RECEIPTS ONLY OF MARKS IT HOLDS (kanban #6074): one whose answer to a mark was lost is not fed that mark again
    [marks, ...fromPeers].forEach((had, i) => {
      const f = this.markFeed(i ? this.peers[i - 1] : this.base);
      for (const { receipt } of had) { const m = this.marks.get(toHex(receipt.checkpointId)), at = this.marks.get(f.at); if (m && (!at || at.tick < m.tick)) f.at = m.key; }
    });
    for (const more of fromPeers) marks.push(...more);

    // AND IF NONE OF THEM IS LIVE, THE HEAD STAYS WHERE THIS CLIENT CAN PROVE
    // IT BELONGS. Not the node's last mark, and not a refusal either: a
    // disconnect is not an escape hatch, and a slow committee must still be
    // able to carry the run. What comes after that head is published again,
    // which is what lets the committee catch up.
    //
    // AND NEVER BEHIND A HEAD THIS CLIENT ALREADY HOLDS AS LIVE (kanban #1732). The list is one seat's word: a home seat
    // that leaves its newest carried marks out of /checkpoints made the walk adopt an older live mark, and the next mark
    // the player signed was a second child of a parent that already had a carried child - "two chains from one parent",
    // which every honest seat signs FORFEIT. So when this client's own head is live (its own verified witnesses), the
    // walk stops AT that head: only a mark served after it may be adopted, and a list that leaves the live head out
    // moves nothing (`headWithheld`) - the head stays where this client can prove it belongs.
    // IN TICK ORDER, NOT THE LIST'S (feedback #032): the walk below picks the newest live mark and the #1732 floor is a place in
    // this list, so a home seat that served every mark newest first ([M1, M0]) - omitting nothing, forging nothing - made the walk
    // land on M0 and the next mark a second child of it (FORFEIT). The marks are put in order by their own ticks here, and only
    // this round's and this entry's count; a list with two marks at one tick is not one chain, and is taken in its own order.
    const listed = [];
    for (let at = 0; at < cb.length; at += SIGNED_CHECKPOINT_BYTES) {
      const m = decodeCheckpoint(splitSigned(cb.subarray(at, at + SIGNED_CHECKPOINT_BYTES)).body);
      if (toHex(m.roundId) !== toHex(roundId) || toHex(m.entryId) !== toHex(entryId)) continue;
      listed.push({ id: checkpointId(m), tick: m.tick, at });
    }
    listed.sort((x, y) => x.tick - y.tick || x.at - y.at);
    const ids = listed.map((x) => x.id);
    const headHex = toHex(this.head);
    const headLive = headHex !== toHex(NO_PREVIOUS) && this.live(this.head);
    let floor = 0;
    if (headLive) {
      floor = ids.findIndex((id) => toHex(id) === headHex);
      if (floor < 0) return { adopted: null, receipts: marks.length, headWithheld: true };
    }
    let adopted = null;
    for (let i = ids.length - 1; i >= floor; i--) {
      if (this.live(ids[i])) { adopted = ids[i]; break; }
    }
    // AND AFTER A RELOAD TOO (feedback #020, kanban #1732): a reloaded tab has no head of its own, so the floor above is
    // not there, and a home seat that left its newest carried mark out of the list made the fresh client adopt an older
    // live mark and sign a second child of it - FORFEIT. AND NOT ONLY A LIVE ONE (feedback #027): the home seat that also
    // withholds its own receipt leaves that mark short of live, yet it is still this player's signed mark, and a child of
    // its parent is still a fork. So after a reload every committee peer's list is read too, each mark checked against
    // this entry's session key (a seat cannot write one), and the head is never behind the newest signed mark any list
    // holds: it becomes that mark. A mark some committee member receipted that no list holds cannot be placed: the run
    // ends as the home seat's fault (VOID), never a mark signed on a guess.
    if (!headLive) {
      const listed = new Set(ids.map(toHex));
      const ticks = new Map(ids.map((id, k) => [toHex(id), null]));
      const signedOf = new Map();   // a listed mark's own signed bytes, to send it again when it is adopted short of live (#034)
      let entry = null;
      try { entry = await this.entryFor(entryId); } catch { entry = null; }
      const withheld = new Set();   // signed marks a peer lists and the home list leaves out
      const places = new Map();   // base -> the newest mark its list holds (kanban #6074): where that seat's feed goes on from
      const readList = async (base, home) => {
        const r = await this.#get(`${base}/checkpoints?round=${toHex(roundId)}&entry=${toHex(entryId)}`);
        if (!r.ok) { try { await r.body?.cancel(); } catch { /* gone */ } return; }
        const b = await bytesCapped(r, CHECKPOINTS_MAX_BYTES);   // kanban #2720: bounded
        if (b.length % SIGNED_CHECKPOINT_BYTES !== 0) return;
        const seen = new Set();   // kanban #2720: a copy of a record already read costs no check
        let newestHere = null;
        for (let at = 0, n = 0; at < b.length; at += SIGNED_CHECKPOINT_BYTES, n += 1) {
          if (n > 0 && n % 64 === 0) await new Promise((ok) => setTimeout(ok, 0));
          const rec = b.subarray(at, at + SIGNED_CHECKPOINT_BYTES);
          const k = toHex(rec);
          if (seen.has(k)) continue;
          seen.add(k);
          const { body, signature } = splitSigned(rec);
          const m = decodeCheckpoint(body);
          if (toHex(m.roundId) !== toHex(roundId) || toHex(m.entryId) !== toHex(entryId)) continue;   // another round's or entry's: no check
          const id = checkpointId(m);
          if (!entry || !(await this.verifySession(signature, id, entry.sessionPubkey))) continue;   // not this player's
          ticks.set(toHex(id), m.tick);
          if (!signedOf.has(toHex(id))) signedOf.set(toHex(id), b.slice(at, at + SIGNED_CHECKPOINT_BYTES));
          const kept = this.#keepMark(signedOf.get(toHex(id)));
          if (!newestHere || kept.tick > newestHere.tick) newestHere = kept;
          if (!home && !listed.has(toHex(id))) withheld.add(toHex(id));
        }
        places.set(base, newestHere);
      };
      await readList(this.base, true).catch(() => {});
      await Promise.all((this.peers || []).map((base) => this.#fromPeer(base, readList(base, false))));
      // WHERE EACH SEAT STANDS, FOR A TAB THAT WAS RELOADED (kanban #6074): the marks are the seats' copies, checked above, so a seat that missed one before
      // the reload is fed it from here as before it. A seat whose list did not come: its place is asked when it refuses the next mark.
      for (const base of [this.base, ...(this.peers || [])]) {
        const f = this.markFeed(base), has = places.get(base), at = this.marks.get(f.at);
        if (has) { if (!at || at.tick < has.tick) f.at = has.key; } else if (!places.has(base) && !at && this.marks.size) f.at = undefined;
      }
      // NO RUN ENDS ON RECEIPTS ALONE (feedback #029, #030): a receipt names a checkpoint id and nothing else - no round, no
      // entry, no proof the mark is this player's - and every seat serves its receipts to anyone, so one seat could add receipts
      // over random bytes (#029) or GENUINE ones of another entry's carried mark (#030) and end every reloaded run on the honest
      // home seat's name. A receipted id that no list holds as a mark under this entry's session key is not this player's to
      // place: it is ignored. A withheld mark of this player is caught by the signed peer lists above (#027), which need no receipt.
      const at = (id) => ticks.get(id) ?? -1;
      let newest = null;
      // AND AFTER EVERY RELOAD (feedback #033): one seat that leaves only its OWN receipt for the newest mark out of /receipts kept
      // it under the live threshold - every list complete and in order, nothing withheld - and the walk took the older live mark,
      // whose next child forks the carried one (FORFEIT). A reloaded client takes the newest mark signed under its session key that
      // any list holds, live or not: a child of an older parent is a fork either way, and the lists show the committee holds it.
      // AND ON EVERY RESUME AFTER IT (kanban #2584): a head this client holds that is not live is the newest signed mark a reload
      // took (#033) - nothing else moves the head onto a mark short of live. The same seat closing the socket made the same-tab
      // resume walk back to the older live mark (FORFEIT); so a held head that is not live is treated as a reload's.
      const heldNotLive = headHex !== toHex(NO_PREVIOUS);
      if (withheld.size || this.reloading || heldNotLive) for (const [id, tick] of ticks) if (tick !== null && (newest === null || tick > at(newest))) newest = id;
      // THE RUN WENT ON WHILE THE LISTS WERE READ (kanban #6126): its own head and the mark it waits for are newer than anything read here
      if (!this.reloading && (toHex(this.head) !== headHex || (this.pendingLink && (newest === null || this.pendingLink.tick > at(newest))))) return { adopted: null, receipts: marks.length, headWithheld: true };
      const now = adopted ? toHex(adopted) : null;
      if (newest !== null && newest !== now && at(newest) > (now ? at(now) : -1)) adopted = fromHex(newest);
      // AND A HEAD TAKEN SHORT OF LIVE IS SENT AGAIN (feedback #034): a reload loses pendingLink, so a mark one seat stored and
      // another never got (a blip) was adopted and never offered again - every later mark "stored but not carried", the run
      // stalled for good with every seat honest. It is this client's pending link now: #relink offers it to the committee again.
      if (adopted && !this.live(adopted) && signedOf.has(toHex(adopted)))
        this.pendingLink = { id: adopted, bytes: signedOf.get(toHex(adopted)), tick: at(toHex(adopted)), final: false };
      // this tab's own last mark, newer than any a list shows: a silent seat may hold it. It was sent only once the mark before it was carried, so that one is the head,
      // and it goes out again before any other - every seat may hold it until that seat has answered
      if (this.reloading) {
        const bytes = this.#lastMarkInTab(entryId);
        if (bytes && bytes.length === SIGNED_CHECKPOINT_BYTES) {
          let c = null; try { const { body, signature } = splitSigned(bytes); c = decodeCheckpoint(body); if (!entry || !(await this.verifySession(signature, checkpointId(c), entry.sessionPubkey))) c = null; } catch { c = null; }   // damaged, or not this player's
          if (c && toHex(c.roundId) === toHex(roundId) && toHex(c.entryId) === toHex(entryId) && !ticks.has(toHex(checkpointId(c))) && [...ticks.values()].every((t) => t === null || t < c.tick)) {
            const own = this.#keepMark(bytes);
            for (const base of [this.base, ...(this.peers || [])]) own.unheard.add(base); own.left = true;
            this.pendingLink = { id: own.id, bytes, tick: own.tick, final: false, unheard: true };
            adopted = c.previousHash;
          }
        }
      }
    }
    return { adopted, receipts: marks.length };
  }

  /**
   * A RUN TAKEN BACK AFTER THE TAB WAS RELOADED (2026-10-03: "a reload after the round has started ... That run
   * must not be lost"). The same entry and session key (the page kept both); this client is new and knows nothing of the
   * run, so it is told the round and then resumes from what the node holds - its input chain, its next tick and the newest
   * mark five committee members carried. NOTHING IS RECORDED UNTIL THAT IS DONE: the game ticks through the fetches, and a
   * tick recorded at this client's 0 would be published as the input of a tick the node already holds. The caller steps
   * its core through the returned transcript (`catchUpCore`) before it records again.
   */
  async resumeAfterReload({ roundId, entryId, blockTicks }) {
    this.setRound({ roundId, entryId, blockTicks });
    const where = this.where;
    this.where = null;
    this.reloading = true;   // carriedHead: a reload never falls behind the newest signed mark (feedback #033)
    const words = 'the node that holds the missing part of your run did not come back in time: your run counts up to its last checkpoint five nodes hold';
    let last = Infinity;   // when this run can go on at the latest, once a gap has named its place
    // TOO LATE ONLY WHEN THE CLOCK AND THE TIME SINCE THE RELOAD BOTH SAY SO (kanban #6126, found by a critic): `last` is the round's time read off the device's clock, and one that is
    // 30 s fast gave up a run that could be saved. The time gone by is counted by itself; with a slow clock no new try starts after RELOAD_ASKS_MS (one under way ends by its own limits)
    const began = performance.now(), gone = () => performance.now() - began, within = Number(msForTicks(MARK_LAG_TICKS + START_DEADLINE_TICKS).ms);
    try {
      for (;;) {
        if (this.ahead) this.ahead.stop();
        this.#askAllAtOnce(where);
        try {
          const r = await this.resume(where);
          if (Date.now() > last && this.onWait) this.onWait(words, true);   // taken back, too late by the clock alone: said, never thrown away
          return r;
        } catch (e) {
          // A SEAT THAT IS AWAY HOLDS WHAT STANDS BEFORE THIS TAB'S OWN LAST BATCHES (kanban #6126): asked again until it is back. The built bridge takes this call's no for good
          // and the player read "Not played", so the asking is here - as long as a seat may still take a mark of the run
          if (!(e && e.gap) || this.ended || this.leftPage) throw e;
          last = e.last;
          if ((Date.now() > last && gone() >= within) || gone() >= RELOAD_ASKS_MS) throw new Error(words);
          if (this.onWait) this.onWait(e.message);
          await this.sleep(1500);
        }
      }
    } finally { this.where = where; this.reloading = false; if (this.ahead) this.ahead.stop(); this.ahead = null; }
  }

  /**
   * Which round this client is playing, and how long it is.
   *
   * `blockTicks` is the round's own length, off the contract, and it is the
   * only bound on the hold that means anything: inputs for more ticks than the
   * round HAS are inputs for a round that is over. The node already refuses a
   * batch longer than it, so the number comes from the contract rather than
   * from taste.
   */
  setRound({ roundId, entryId, blockTicks }) {
    // ANOTHER ENTRY'S RUN STARTS WITH NONE OF THIS ONE'S FRAMES (kanban #1567); the same entry again keeps them
    if (this.signedEntry !== toHex(entryId)) { this.signedFrames = new Map(); this.marks = new Map(); this.markFeeds = new Map(); this.signedEntry = toHex(entryId); }
    this.nodeFault = null;
    this.homeFault = null;
    this.where = { roundId, entryId };
    // kanban #3764, #3799: every socket already open is bound to this entry too (a socket opened before the round was set)
    if (this.sock) { const s = this.sock; this.#bindSocket(s, (m) => this.#sayOn(s, m)); }
    for (const [base, link] of this.peerLinks) if (link && link.sock) { const s = link.sock; this.#bindSocket(s, (m) => this.#sayPeerOn(link, s, base, m, BIND_WITHIN_MS)); }
    // A LATE ENTRY'S FIRST TICK IS ITS JOIN TICK: the round's tick it joined at, so its run ends with the round's.
    // An entry at tick 0 starts where it always did.
    const joinTick = this.joinedEntry && Number.isInteger(this.joinedEntry.joinTick) ? this.joinedEntry.joinTick : 0;
    if (joinTick > 0) this.nextTick = joinTick;
    this.maxHold = blockTicks | 0;
    this.chunk = Math.min(600, this.maxHold || 600);
    this.hold = [];
    this.held = 0;
    this.loads = [];
    this.samples = [];
    this.tapes = [];
    this.attests = [];
    this.dropped = 0;
    this.batchesSent = 0;
    this.marksSent = 0;
    this.marksSkipped = 0;
    this.marksAccepted = 0;
    this.marksRefused = 0;
    this.marksRefusedWhy = null;
    this.published = [];
    this.inputHeads = [];
    this.homeHolds = 0;
    this.peerFeeds = new Map();
    this.batchesInterrupted = 0;
    this.batchesLandedUnheard = 0;
    this.peerBatchesRefused = 0;
    this.peerInputsClosed = 0;
    this.peerDowns = 0;
    this.marksUnreached = 0;
    this.marksUnreachedWhy = null;
    for (const w of this.inputWaiters) { clearTimeout(w.timer); clearInterval(w.quorum); }
    this.inputWaiters = [];
    this.marksWaited = 0;
    this.markWaiting = null;
    this.marksTimedOut = 0;
    this.marksTimedOutWhy = null;
    this.pendingLink = null;
    this.firstWait = null;
    this.marksRelinked = 0;
    this.marksHeadRecovered = 0;
    this.marksCaughtUp = 0;
    this.publishing = null;
    this.marking = null;
    // FROM THE JOIN TICK TOO (measured live on 0.0.2727, round f9857c83: a late entry at tick 1750 VOIDed on its first
    // batch - "2 ticks offered but 1750 published and 2 held" - because nextTick began at the join tick and this at 0).
    this.offered = joinTick;
    this.ended = false;
    this.ending = null;
    this.endingReason = '';
  }

  /**
   * THE RUN HAS NO HONEST TRANSCRIPT, so it ends here.
   *
   * Not a defeat and not a delivery: this is a publish-path failure, and the
   * spec's word for a fault that is not the player's is VOID. A slow node that
   * filled the hold must not become a house win, and a player must not be able
   * to use a drop as a way out of a run that was going badly - the round simply
   * has no transcript anybody can replay, and that is what is said.
   *
   * Everything outbound stops. A client that cannot be honest about which tick
   * carried which input should say so rather than keep publishing a stream
   * that reads as a valid round and is not one.
   */
  endRun(reason) {
    if (this.ended) return;
    this.ended = true;
    this.ending = 'VOID';
    this.endingReason = reason;
    if (this.forgedRead) this.forgedRead.abort();

    // SAID BEFORE THE SOCKET IS CLOSED, and that ordering is the whole point.
    // The `close` listener returns at its first line once `ended` is set - the
    // run is over, not dropped - so nothing downstream would ever hear about a
    // VOID that happened while the socket was still up. The word is set and
    // the hook fires here, on the path the fault actually took.
    this.state = 'ended';
    if (this.onEnd) this.onEnd(this.ending, this.endingReason);

    if (this.sock) { const s = this.sock; this.sock = null; try { s.close(); } catch { /* gone */ } }
  }

  /**
   * THE CORE SAID THE RUN IS OVER, AND THE RUN STOPS THERE (2026-09-15 16:14).
   *
   * Measured before this, replaying every run a signer node held: each truck that drove into
   * the miner's mouth was DELIVERED in the core and signed so 2 of 2 - and its page went on
   * recording 620 to 5319 more ticks (10-89 s), the truck parked at the tunnel's back wall, the
   * HUD still counting metres to the drop-off, the round never over for the player.
   *
   * NOTHING HERE DECIDES THAT. The caller hands over the core's own word and the state hash at
   * the tick it said it; this stops taking ticks, puts every tick it holds on the wire, sends the
   * last checkpoint at that tick, and closes. Nothing is sent after. The word is FINISHED, not
   * the outcome: what the run came to is the replay's to say, from the ticks that went out.
   */
  finish({ stateHash = null, tick = 0, why = 'the core ended the run' } = {}) {
    if (this.ended) return Promise.resolve(null);
    if (this.finishing) return this.finishing;
    this.finishWhy = why;
    this.finishing = (async () => {
      const deadline = Date.now() + FINISH_WAIT_MS;
      const cutUntil = Date.now() + FINISH_CUT_MS;
      while (!this.ended && (this.hold.length || this.publishing) && Date.now() < (this.nobodyReached ? cutUntil : deadline)) {
        const p = this.drain();
        if (p && p.then) { try { await p; } catch { /* the drain names its own fault */ } }
        else await new Promise((r) => setTimeout(r, 25));
        if (this.nobodyReached) await new Promise((r) => setTimeout(r, 100));
      }
      await this.awaitPublishes();
      let mark = null;
      // THE RUN'S FINAL MARK (ruled 2026-09-23): sent to the nodes that already hold its inputs, not held for every
      // peer - it has no successor, so no second child of its parent can follow it. See `markNow` and `#catchUpFinal`.
      // AND THE LAST TICKS GO ON GOING OUT WHILE IT WAITS FOR THEM (kanban #6126, found by a critic): the page asks for no batch any more after the core's word, and
      // a drain that met a resume counting, or a batch that took longer than the wait above, was never asked again - the last ticks and the mark reached no seat
      const pump = setInterval(() => { if (this.hold.length && !this.publishing) { const p = this.drain(); if (p && p.catch) p.catch(() => {}); } }, 100);
      try { if (!this.ended && stateHash) mark = await this.markNow(stateHash, tick, null, { final: true }); } catch { mark = null; } finally { clearInterval(pump); }
      // THE MARK BEFORE IT STILL SHORT OF FIVE (kanban #6074): the final mark goes out once that one is carried - it was never sent, and the run ended there
      if (!this.ended && mark && mark.skippedForLink) this.#finalAfterLink(stateHash, tick, this.where);
      const unsent = this.hold.length;
      if (!this.ended) {
        this.ended = true;
        if (this.forgedRead) this.forgedRead.abort();
        this.ending = 'FINISHED';
        this.endingReason = unsent ? `${why}; ${unsent} tick(s) could not be sent` : why;
        this.state = 'ended';
        if (this.onEnd) this.onEnd(this.ending, this.endingReason);
        // AND THE SOCKET STAYS UP, FOR WATCHING (2026-09-18 19:30: "spectate after a round: no action in the
        // world, as if no longer connected to the nodes").
        //
        // This used to close here, and it is the only connection a page has: a player who pressed SPECTATE after
        // their run saw a world with nothing in it, because every other truck reaches them over this socket. Nothing
        // is SENT after a run ends - `ended` refuses every record, drain and mark above - so keeping the line open
        // cannot publish a tick past the end, which is what the closing was for. The page closes it itself when it
        // leaves the round: `close()`, which the bridge calls when another round is joined.
      }
      return { unsent, mark };
    })();
    return this.finishing;
  }

  /**
   * THE FINAL MARK BEHIND ONE THAT IS NOT CARRIED YET (kanban #6074): that one is offered once a second as every pending mark is, and once five seats have it
   * the final mark is sent on top of it. Ends when it is out, the page leaves, the settlement is combined, or too few seats are left that can take a mark.
   */
  async #finalAfterLink(stateHash, tick, where) {
    for (;;) {
      await new Promise((r) => { const t = setTimeout(r, FINAL_RELINK_EVERY_MS); if (t.unref) t.unref(); });
      const link = this.pendingLink;
      if (this.leftPage || this.finalLink) return;
      if (this.firstWait || this.marking) continue;   // the first mark goes before it (kanban #7645)
      if ([this.base, ...this.peers].filter((b) => !this.markFeed(b).out).length < receiptsForLive({ gameVerifySlots: this.gameVerifySlots, nodes: this.nodes })) return;
      try {
        if (await this.#combined()) return;
        if (link && !this.live(link.id)) await this.#homeAgain();   // it may be the fifth (kanban #6126)
        // no link any more: every seat has said no to that mark, nobody holds it, and the final mark takes its place (kanban #6126)
        if (link && !this.live(link.id) && !(await this.#relink(link)).live && this.pendingLink) continue;
        if (link && this.live(link.id)) this.#headTo(link.id);
        this.pendingLink = null;
        if (this.leftPage) return;
        await this.mark(stateHash, { roundId: where.roundId, entryId: where.entryId, tick, inputChainHash: this.#inputHeadThrough(tick), final: true });
        return;
      } catch (e) { this.finalRelinkWhy = e.message; }
    }
  }

  /** HOW MANY SEATS HAVE RECEIPTED THE RUN'S FINAL MARK (kanban #6074), each receipt checked here: under five the run counts only up to its last carried mark. */
  finalMarkSeats() { return this.finalLink ? this.witnessed(this.finalLink.id) : 0; }

  /**
   * WHETHER THE RUN IS OVER FOR THE GAME: ended, or the core's word taken and the last of it on its
   * way (`finish`). Measured live on the Daily (0.0.1334): the lobby came back 2241 ms after the
   * core said DELIVERED, because the game was told only once the final publish had landed - the
   * held batches and the last checkpoint, one round trip each through the tunnels at 450-500 ms.
   * Nothing is recorded from the moment of the word, so the game is told then; the wire finishes
   * on its own, and `ended` still says when it has.
   */
  get over() { return this.ended || !!this.finishing; }

  /**
   * THE CORE'S WORD FOR THIS RUN, handed over after every tick: the state word (the core's own
   * RUN_* value) and the hash at that tick. On DELIVERED the run finishes; anything else is left
   * alone. Nothing is worked out here - the word is read, not computed.
   *
   * ONLY FOR A RUN THIS CLIENT HAS BEEN TOLD IT IS PLAYING (`setRound`, the same step that puts the
   * page's core into the round's world). Measured live (0.0.1342, the second PLAY in one tab): the
   * page had the new client a few seconds before the core entered the new round, the bridge read the
   * old core - still DELIVERED from the first run - and finished the new run at tick 1.
   */
  coreWord({ state, stateHash = null, tick = 0 } = {}) {
    if (!this.where || this.ended || this.finishing) return null;
    // DELIVERED, WRECKED AND MISSED ALL LATCH IN THE CORE (2026-09-15: "end the run here too,
    // same client path") - a run that has an outcome is over, whichever it is.
    const word = RUN_ENDING_WORDS[state | 0];
    if (!word) return null;
    return this.finish({ stateHash, tick, why: `the core said ${word} at tick ${tick}` });
  }

  /** The ending, as the game reads it: FINISHING while the last of the run goes out, then the word it ended with. */
  endingLine() {
    if (this.ended) return `${this.ending} ${this.endingReason || ''}`.trim();
    if (this.finishing) return `FINISHING ${this.finishWhy || ''}`.trim();
    return '';
  }

  /**
   * One tick's five words, kept until they can go out.
   *
   * Ticks are the transcript, so they are never thrown away while there is
   * room: unpublished inputs cannot be replayed and cost the player the run.
   * Past the round's own length they are counted rather than kept, because a
   * hold longer than the round is inputs for a round that has ended - and a
   * count is what makes a stall visible instead of silent.
   */
  /**
   * WHAT WENT ON THE BED, AT THE TICK IT WAS DECLARED.
   *
   * Heat used to be a host write straight into the core - `BlwpSetHeat` - in
   * no batch, no mark and no transcript, so a committee replaying the run and
   * every ghost it drew walked a world the war was hunting less hard than it
   * hunted the player. The LOAD travels instead of the answer: two integers a
   * host honestly knows, and the core's own rule decides what they cost.
   *
   * Held against the tick the run has reached, and published with the batch
   * that covers that tick - a load that went out ahead of its own ticks would
   * name a tick the node has not been given yet.
   *
   * Refused once the run has ended, like every other outbound thing here.
   */
  submitLoad(feeSats, btcHundredths, roomUsed) {
    if (this.ended || !this.where) return false;
    // AND THE ROOM THE BED TAKES when the page has one (2026-10-04 08:54: the cargo factor C is the bed fill), so
    // the signer nodes' replay sets the same C; a load without one crosses as before
    const room = roomUsed === undefined || roomUsed === null ? [] : [roomUsed | 0];
    this.loads.push([this.offered, feeSats | 0, btcHundredths | 0, ...room]);
    return true;
  }

  /**
   * A LIVE PRICE SAMPLE the page handed its core before the tick it is about to record (2026-09-17 16:01: the chart
   * was frozen because nothing ever did). It moves the tape, so it goes into the transcript beside that tick, published
   * with the batch that covers it, exactly as a load is. Refused once the run has ended.
   */
  submitSample(price) {
    if (this.ended || !this.where) return false;
    this.samples.push([this.offered, price | 0]);
    return true;
  }

  /**
   * THE COMMITTEE'S PRICE (§11): a sample the seats signed for `tick`, in cents, with their signatures
   * ([key, sig]). It must be applied at exactly that tick - the run is at it now (`offered`) - and goes into the transcript
   * in the tape's unit beside its attestation, which every seat checks. Refused at any other tick, or once the run ended.
   */
  submitAttestedSample({ tick, priceCents, sigs, readings, certSigs }) {
    if (this.ended || !this.where || tick !== this.offered) return false;
    this.samples.push([tick, centsToTapeUnits(priceCents)]);
    // PROTOCOL 39 (kanban #3864): committee-certified sample (kind 4: readings + threshold certSigs)
    // PROTOCOL 5..38: the median and the seats' own signed readings it is the median of ([key, cents, sig]), kind 2
    this.attests.push(certSigs ? [tick, 4, priceCents, readings, certSigs] : readings ? [tick, 2, priceCents, readings] : [tick, 0, priceCents, sigs]);
    return true;
  }

  /** THE COMMITTEE'S TAPE: the 64 signed prices before the start, in cents, with their signatures - at tick `tick`. */
  submitAttestedTape({ tick, prices, sigs, readings, certSigs }) {
    if (this.ended || !this.where || tick !== this.offered || !prices || prices.length !== 64) return false;
    this.tapes.push([tick, ...prices.map(centsToTapeUnits)]);
    // protocol 39 (kanban #3864): committee-certified tape (kind 5); protocol 5..38: per-position medians (kind 3)
    this.attests.push(certSigs ? [tick, 5, prices.slice(), readings, certSigs] : readings ? [tick, 3, prices.slice(), readings] : [tick, 1, prices.slice(), sigs]);
    return true;
  }

  /** THE LIVE TAPE the page handed its core (64 prices, oldest first), published with the batch covering its tick. */
  submitTape(prices) {
    if (this.ended || !this.where || !prices || prices.length !== 64) return false;
    this.tapes.push([this.offered, ...Array.from(prices, (p) => p | 0)]);
    return true;
  }

  /**
   * WHETHER THIS RUN HAS REACHED ITS LAST TICK - the signer node's own line,
   * `lastTickOfRun(joinTick)`, and not a number of this file's. The game keeps
   * stepping after a run ends; those ticks are not inputs of the run, and a
   * batch that carries them is refused whole by every signer node. Measured live
   * (round 5, an idle page): recorded to 9113 of a run ending at 8999, refused
   * twice, and the run ended VOID - "inputs past the end". The page's tick loop
   * asks this before it records, drains or marks.
   */
  runOver() {
    if (!this.where || !(this.maxHold > 0)) return false;
    const join = this.joinedEntry && Number.isInteger(this.joinedEntry.joinTick) ? this.joinedEntry.joinTick : 0;
    return this.nextTick + this.hold.length > lastTickOfRun(join, this.maxHold);
  }

  record(words) {
    if (this.ended) return false;
    // AND NOT ONCE THE CORE HAS ENDED THE RUN: `finish` is putting the last of it on the wire.
    if (this.finishing) return false;

    // A CLIENT THAT HAS NOT BEEN TOLD WHICH ROUND IT IS PLAYING IS NOT
    // HOLDING A TRANSCRIPT, and must not end a run it never began.
    //
    // Found in a browser and only findable there. `Client.at` resolves before
    // `setRound` does - opening a round, joining it and connecting are three
    // more round trips - and the game is already ticking at 60 Hz through all
    // of them. So `record` ran against a client whose `maxHold` was still the
    // constructor's 0 and whose `offered` was undefined: the first tick of
    // every session read as a dropped one and VOIDed the run before a byte
    // had been published. `a tick was dropped at NaN: the hold was full at 0`.
    //
    // It was there before any of this door was, and it was invisible: nothing
    // was told, so the page carried on looking healthy while the client had
    // quietly given up. It shows now because a VOID stops the truck, which is
    // what makes this the bug a green suite could not have shown.
    //
    // Refused rather than held: the round these ticks would belong to does not
    // exist yet, and the entry's `joinTick` is what says where a player's
    // transcript begins.
    if (!this.where) return false;

    this.offered++;
    if (this.hold.length >= this.maxHold) {
      // THE FIRST DROPPED TICK ENDS THE RUN. It used to be counted and the
      // publishing carried on, and that was the fault: `batch` numbers a batch
      // by a COUNT of published ticks, so from the first drop onward the chain
      // says 600, 601, 602 while those words are the inputs from tick 1800 -
      // a stream that looks continuous while skipping inputs, which a verifier
      // would replay into a different world than the player was in.
      this.dropped++;
      this.endRun(`a tick was dropped at ${this.offered}: the hold was full at `
        + `${this.maxHold}, so no transcript from here can be replayed`);
      return false;
    }
    this.hold.push(words);
    this.held = this.hold.length;
    return true;
  }

  /**
   * Publish what is held, ONE batch at a time.
   *
   * The old shape appended a link to a promise chain on every sixth tick
   * whether or not the one before had finished, so a slow node grew a queue
   * nobody watched - and the `bufferedAmount` check sat inside a link, which
   * defers work without bounding anything. One in flight means there is no
   * queue to grow: what is not sent yet is simply still held, where it is
   * counted.
   */
  drain() {
    // A DRAIN THAT FINDS A BATCH IN FLIGHT IS OWED, NOT DROPPED (2026-09-17 19:15: "updates only every 300-600 ms").
    // The page drains every sixth tick; a slot that found the last batch unanswered used to wait for the next slot, so
    // any link slower than 100 ms round trip halved the pictures - measured through a proxy holding 80 ms each way:
    // 5.0 pictures a second, 200 ms apart, 167 ms old on arrival. The answer now sends what is held at once.
    if (this.publishing && !this.ended) this.drainOwed = true;
    if (this.ended || this.publishing || !this.hold.length || !this.where) return this.publishing;
    this.drainOwed = false;
    // NOTHING GOES OUT WHILE THE TWO NUMBERS ARE BEING RE-READ. A batch built
    // from the old `nextTick` while `resume` is replacing it is the refusal
    // again, one tick later.
    // AND THE SAME WHILE A RECONNECT IS STILL RESUMING: its new socket is open -
    // `state` ready - before `resume` has read where the node is. Measured live
    // on the Daily (2026-09-15 12:21Z, a free round through a quick tunnel): the
    // page drained in that window, a batch went out from the pre-drop tick and
    // head, the node refused it, and the run ended at tick 180 with ticks stored
    // that the client never counted.
    if (this.recovering) return this.recovering;
    if (this.counting) return null;   // `resume` counts: the next slot sends (kanban #6074)
    // ONE HOME SEAT DOES NOT GATE PUBLISHING, A CLOSED SOCKET EITHER (kanban #4262, audit #4138; #2515/#3036/#3167/#3172 covered a refusal
    // or silence on an OPEN socket): a home seat that closed the /play socket and refused every upgrade - or took the new socket and never
    // answered the re-sent watch - held every later tick from every seat: drain() sent nothing while there was no socket or a reconnect was
    // in flight, and the honest peers kept the run as stopped at the tick that seat chose. With peers, the held words go out now as signed
    // batches: the home seat's answer ('there is no socket', or silence past batchAnswerMs) is a refusal, the peers carry the batch (#2515),
    // and #homeCatchUp feeds the home seat once it answers again. Without peers this client waits for its one seat, as before.
    const homeDown = !this.sock || this.sock.readyState !== 1;
    // while a reconnect has a socket open it is resuming (re-reading nextTick): nothing goes out then; between its tries there is no socket
    // NOR DOES A RESUME THE HOME SEAT STALLS (kanban #4717, audit wf20-c1-page-play-2; #4262 put a deadline only on the re-sent watch): a
    // home seat that took the new socket and left the resume's GET /transcript unanswered (READ_MS a read, a signed one then an unsigned
    // one) held every batch from every seat for 60 s a try, and for as long as it liked by answering just inside READ_MS - measured: the
    // honest peer held 60 of 120 ticks after 51.6 s. With peers and a chain this tab published itself, the resume no longer gates: the
    // batches go on this tab's own nextTick/batchHead to the peers only (#batchFrame answers for the home seat), and the resume does not
    // rewind onto what it read before they went (it re-checks `published` after its last read). Without peers or with nothing published
    // yet (a reload's numbers come from the resume), this client waits for the resume as before.
    // OR WITH A FIRST BATCH THIS TAB HAS SIGNED (`unanswered`, kanban #7690): its place is taken, and what goes out is the same frame again
    const resumeFree = this.resuming && this.peers.length && (this.published.length || this.unanswered || this.counted);
    if (this.reconnecting && (!homeDown || !this.peers.length) && !resumeFree) return this.reconnecting;

    // AND NOTHING GOES OUT WHILE THERE IS NO SOCKET. Without this the words
    // were sliced out of the hold, handed to a `send` that answered `error
    // there is no socket`, and concatenated back - 550 of those in a 3000-tick
    // outage, and `held` read up to `chunk` short the whole time because the
    // rows were in a doomed promise rather than in the hold. A status line
    // that under-reports a hold is the one number a stalled player has.
    if (homeDown && !this.peers.length) return null;

    // AND THE NUMBERS MUST AGREE BEFORE ANYTHING LEAVES.
    //
    // A batch goes out as `firstTick: nextTick`, so every tick this client has
    // ever accepted is either published or still held: `nextTick + held` has to
    // equal what was offered. If it does not, a tick went missing somewhere
    // and the next batch would put the wrong words at the wrong tick. The
    // first drop already ends the run; this is the second line, and it catches
    // any other way the two could part.
    if (this.nextTick + this.hold.length !== this.offered) {
      this.endRun(`${this.offered} ticks offered but ${this.nextTick} published and `
        + `${this.hold.length} held: a batch here would name ticks it does not carry`);
      return null;
    }
    if (this.sock && this.sock.bufferedAmount > 262144) return null;

    // A FRAME ALREADY SIGNED ON THIS HEAD GOES OUT AGAIN AS IT WAS (kanban #3696/#3697): its words, loads, samples, tapes and
    // attests were put back at the front of what is held, so exactly as many of each are taken out again, and the same bytes
    // are sent - the words held since wait for the next batch. A head that moved (resume found the seat took it) drops it.
    const pending = this.unanswered;
    const again = pending && toHex(pending.b.previousHash) === toHex(this.batchHead) && pending.b.firstTick === this.nextTick
      && this.hold.length >= pending.b.ticks.length ? pending : null;
    if (!again) this.unanswered = null;
    const take = (list, n) => [list.slice(0, n), list.slice(n)];
    const words = again ? this.hold.slice(0, again.b.ticks.length) : this.hold.slice(0, this.chunk);
    this.hold = this.hold.slice(words.length);
    this.held = this.hold.length;
    let loads, samples, tapes, attests;
    if (again) {
      [loads, this.loads] = take(this.loads, (again.b.loads || []).length);
      [samples, this.samples] = take(this.samples, (again.b.samples || []).length);
      [tapes, this.tapes] = take(this.tapes, (again.b.tapes || []).length);
      [attests, this.attests] = take(this.attests, (again.b.attests || []).length);
    } else {

    // THE LOADS THIS BATCH COVERS, and no others. A load names an absolute
    // tick and the node checks it against the ticks the batch carries, so one
    // declared while these words were still held goes out with them and one
    // declared after waits for the batch that reaches it.
    const through = this.nextTick + words.length;
    loads = this.loads.filter(([at]) => at < through);
    const later = this.loads.filter(([at]) => at >= through);
    this.loads = later;
    samples = this.samples.filter(([at]) => at < through);
    this.samples = this.samples.filter(([at]) => at >= through);
    tapes = this.tapes.filter(([at]) => at < through).slice(0, 1);
    this.tapes = this.tapes.filter((t) => !tapes.includes(t));
    // the committee's word on the samples and the tape this batch carries, and on nothing else (§11)
    attests = this.attests.filter(([at, kind]) => (kind === 0 || kind === 2 || kind === 4 ? samples : tapes).some((x) => x[0] === at));
    this.attests = this.attests.filter((a) => !attests.includes(a));
    }

    this.publishing = this.batch(words, { ...this.where, loads, samples, tapes, attests, again }).then((r) => {
      this.unanswered = null;
      if (r.accepted) {
        this.batchesSent++;
        this.nobodyReached = false;
        // PUBLISHING AGAIN IS NEWS TOO. A run that recovered must stop
        // reporting a refusal, or the page shows a fault that has been over
        // for minutes.
        this.refusedWhy = null;
        this.resynced = false;
      } else {
        // A refused batch is not a published one, and dropping it would leave
        // a hole the node will not accept across - the run would end at the
        // gap. The loads go back with the ticks they were sliced out beside:
        // a load left behind here would be a run whose replay is hunted at
        // zero from the tick the refusal happened at.
        this.hold = words.concat(this.hold); this.held = this.hold.length;
        this.loads = loads.concat(this.loads);
        this.samples = samples.concat(this.samples);
        this.tapes = tapes.concat(this.tapes);
        this.attests = attests.concat(this.attests);
        if (typeof r.answer === 'string' && r.answer.startsWith(CLOSED)) {
          // THE LINK WENT WITH THE BATCH IN FLIGHT. The node refused nothing,
          // so this is not a refusal and does not resync towards VOID -
          // measured before this: two such drops, and an honest run ended
          // "VOID: the node refuses this run's inputs ... error the socket
          // closed". The words are held; the reconnect reads where the node
          // is (`resume`, which drops any the node did take) and the next
          // drain sends the rest.
          this.batchesInterrupted++;
          this.unanswered = { b: r.batch, bytes: r.bytes };   // kanban #3696: sent again as it is, not signed again
        } else if (typeof r.answer === 'string' && r.answer.startsWith(`error ${STAKE_NOT_SEEN}`)) {
          // THE STAKE IS STILL ON ITS WAY (23.1 step 5). Measured before this:
          // a player paying at wallet speed had the first batch answered "not
          // paid", resynced, got the same again, and the run ended VOID. The
          // words are held and the next drain asks again; a stake never paid
          // ends the run when the hold is full, which is that rule's job.
          this.stakeWaits++;
          this.stakeWhy = r.answer;
          this.unanswered = { b: r.batch, bytes: r.bytes };   // kanban #3697: the stake wait asks with the same frame again
        } else {
          this.refusals++;
          this.refusedWhy = typeof r.answer === 'string' ? r.answer : 'the node did not say';
          this.refusedAt = this.nextTick;
          // AN ORDINARY REFUSAL KEEPS THE FRAME TOO (kanban #3822, bypass of #1503): the frame left this client, so whoever
          // was sent it may hold it. Measured before: a home seat kept batch A and answered 'error the batch breaks a rule of
          // this seat', each peer refused A once, the resync found nothing, and the next drain signed a second batch B (774 B
          // vs 474 B) on the same previousHash; the seat then handed the kept A to both honest peers, which took it and
          // refused the player's real chain - peers 15 of 135 ticks for good. The next drain now sends A again as it is
          // (a head the resync found moved drops it), and a seat that still refuses it after the resync ends the run.
          this.unanswered = { b: r.batch, bytes: r.bytes };
          this.#afterRefusal(r);
        }
      }
      this.publishing = null;
      // A MARK IS WAITING ON TICKS STILL HELD, OR A SLOT WAS MISSED WHILE THIS BATCH WAS IN FLIGHT: carry on draining now
      // rather than on the page's next call, so the mark goes as soon as it can and the pictures keep the page's cadence.
      if (((this.inputWaiters.length && !this.nobodyReached) || (this.drainOwed && r.accepted)) && this.hold.length) {
        const d = this.drain();
        if (d && d.catch) d.catch(() => {});
      }
      return r;
    }).catch((e) => {
      this.hold = words.concat(this.hold);
      this.held = this.hold.length;
      this.loads = loads.concat(this.loads);
      this.samples = samples.concat(this.samples);
      this.tapes = tapes.concat(this.tapes);
      this.attests = attests.concat(this.attests);
      this.publishing = null;
      throw e;
    });
    return this.publishing;
  }

  /**
   * A BATCH THE NODE WOULD NOT TAKE IS RESYNCED ONCE, AND THEN IT ENDS THE RUN.
   *
   * Measured before this existed: a refusal put the words back at the head of
   * the hold and changed nothing else, so the very next `drain` sent the SAME
   * batch, and a node refusing for a reason that does not go away - "expected
   * tick 4242, got 4300", "the batch does not follow the chain head" - was
   * asked the same question for the rest of the round. The socket stayed up,
   * the player kept driving, `nextTick` never moved again, and every watcher's
   * picture of that truck froze at the last tick that landed. That is the 16:08
   * two-Chrome report: P1 in the field, P2's ghost still at P1's bay, tick
   * stuck at 4241, chip saying play and two players the whole time.
   *
   * So a refusal is treated as what it is - a disagreement about where this
   * run is - and the two numbers that could be wrong are re-read from the node
   * ONCE. `resume` is the same door a reconnect uses and it checks what it is
   * given rather than adopting it. If the next batch is refused after that,
   * the disagreement is not about the numbers and the run ends with the node's
   * own words: a player whose inputs nobody stores is not driving a round, and
   * saying so is the difference between a lost run and a lost run nobody knew
   * about.
   */
  #afterRefusal(r) {
    if (this.ended || !this.where) return;
    if (this.resynced) {
      this.endRun(`the node refuses this run's inputs at tick ${this.nextTick}: `
        + `${this.refusedWhy} - and it still refused after resyncing, so this `
        + 'client cannot publish and nothing from here can be replayed');
      return;
    }
    this.resynced = true;
    this.recovering = this.resume({ roundId: this.where.roundId, entryId: this.where.entryId })
      .then(() => { this.recovering = null; })
      .catch((e) => {
        this.recovering = null;
        // it could not be asked (kanban #6126): that is the line, not its word. The next refusal asks again
        if (this.peers.length && (notReached(e) || this.#homeDown())) { this.resynced = false; return; }
        this.endRun(`the node refuses this run's inputs at tick ${this.nextTick}: `
          + `${this.refusedWhy} - and it would not say where the run is: ${e.message}`);
      });
    void r;
  }

  /**
   * A mark for a tick, or a count that one was missed.
   *
   * A checkpoint says where the world WAS at a tick. One that could not go out
   * while its moment passed is not that moment any more, so it is skipped
   * rather than queued behind the traffic - which is also what stops a slow
   * link turning into a flood of marks the instant it clears. Ticks are the
   * opposite and are never dropped while there is room: they are the
   * transcript.
   */
  markNow(stateHash, tick, inputChainHash = null, { final = false } = {}) {
    // A PEER WHOSE FEED STOPPED ON A REFUSAL IS TRIED AGAIN once a second,
    // here, so a peer that was briefly down catches up without a batch of its own.
    this.pumpPeers();
    // A mark after the run has ended would commit to a world whose inputs
    // nobody can produce - it names a tick the transcript cannot reach.
    if (this.ended) return null;
    // A mark needs a socket for the same reason a batch does, and one that
    // cannot go out while its moment passes is skipped - which is what the
    // count is for. Counted rather than silently dropped, so an outage is
    // visible in the same number a slow link is.
    // ONE HOME SEAT DOES NOT GATE THE MARKS EITHER (kanban #4690, audit wf20-c1-page-play-1, the marks half of #4262): a home seat that
    // closed the /play socket and refused every upgrade kept every later mark - the first and the final one too - from every honest seat,
    // which held the inputs and no checkpoint over them (FORFEIT at the first-mark window, or a DELIVERED run closed on its previous mark).
    // With peers the mark goes to them now, the home seat's answer counted unreached (CLOSED); a mark not carried stays the pending link
    // and is offered to the home seat again, the same bytes, once it is back (#relink / #catchUpFinal). Without peers: skipped, as before.
    // THE FIRST MARK IS NOT OUT YET (#firstMark): this one is kept beside it, past the start deadline it is none. A run that ends in time sends its end mark as the first; one that ends later, after it
    if (this.firstWait) {
      const w = this.firstWait;
      if (final && tick <= w.last) { this.firstWait = null; w.look(); }
      else {
        if (!final && tick <= w.last) w.marks.push({ stateHash, tick });
        this.marksSkipped++; w.look();
        return final ? { answer: 'skipped: the first mark is not at five seats yet', skippedForLink: true, refused: [], live: false, receipt: null } : null;
      }
    }
    if (this.marking || !this.where || (this.#homeDown() && !this.peers.length)) {
      this.marksSkipped++;
      return null;
    }
    // NOT BEFORE EVERY NODE HOLDS THE INPUTS IT COMES FROM. A node refuses a
    // checkpoint at tick T until it holds every input before T, and when the
    // mark is taken the last of those are still in the hold. So the mark waits
    // - the hold is pushed out now, not on the page's next drain - until this
    // client's node has taken them AND every other committee node has
    // answered that it holds them; then it goes. A mark cannot race its
    // batches and be refused for it, and a node that is behind is caught up
    // from the first batch before it is asked to sign anything.
    //
    // AND NOT FOR EVER. A node that never catches up - stopped, unreachable,
    // refusing - held the mark, and with it every later mark (skipped while
    // one waits) and `awaitPublishes`, which never returned. So the wait is
    // bounded by `markWaitMs`, and when it passes the mark is SENT TO NOBODY.
    // That is failing closed: sent to the nodes that do hold the inputs, it
    // would be stored there and not where the rest could agree, and the next
    // link would name a head the rest of the committee never had. The mark is
    // counted ("timed out N", naming who was behind and how far), the head
    // stays where every node has it, and the next mark tries again.
    // THE RUN'S FINAL MARK IS THE ONE EXCEPTION (ruled 2026-09-23): it waits only for this client's own node to hold its
    // inputs and goes to the nodes that hold them. Every other mark keeps the all-peers wait above and its timeout - it
    // exists so two marks cannot name the same parent, and a final mark has no successor to be that second child. A
    // peer that is behind is caught up afterwards, feed first, on the re-offer of this same mark (`#catchUpFinal`).
    const where = this.where;
    if (!final && !this.pendingLink && toHex(this.head) === toHex(NO_PREVIOUS) && this.peers.length) return this.#firstMark(stateHash, tick, inputChainHash, where);
    const holds = () => (final ? this.nextTick >= tick : this.#holdsThrough(tick));
    const ready = holds() ? true : new Promise((resolve) => {
      const w = { tick, final, resolve };
      w.timer = setTimeout(() => {
        clearInterval(w.quorum);
        this.inputWaiters = this.inputWaiters.filter((x) => x !== w);
        resolve(false);
      }, this.markWaitMs);
      if (w.timer && w.timer.unref) w.timer.unref();
      const since = Date.now();
      w.quorum = setInterval(() => {
        if (Date.now() - since < MARK_QUORUM_WAIT_MS || !this.#quorumHoldsThrough(tick)) return;
        clearInterval(w.quorum); clearTimeout(w.timer);
        this.inputWaiters = this.inputWaiters.filter((x) => x !== w);
        this.marksWithoutEvery = (this.marksWithoutEvery || 0) + 1;
        resolve(true);
      }, 250);
      if (w.quorum && w.quorum.unref) w.quorum.unref();
      this.inputWaiters.push(w);
    });
    if (ready !== true) {
      this.marksWaited++;
      this.markWaiting = tick;
      const d = this.drain();
      if (d && d.catch) d.catch(() => {});
    }
    this.marking = Promise.resolve(ready).then(async (held) => {
      this.markWaiting = null;
      // the page was left while it waited (kanban #6126): it still went out over new sockets, beside the marks of the page loaded after it
      if (this.leftPage) return { answer: `${CLOSED}the page was left`, skippedNoSocket: true, refused: [], unreached: [], live: false, receipt: null };
      if (held) {
        // THE PLAYER'S OWN LINK MAY HAVE GONE WHILE THE MARK WAITED - the peers
        // are fed without it, so they can catch up and wake the mark with no
        // socket to this client's own node. Measured before this: the send
        // answered "error there is no socket", it was counted as a REFUSAL,
        // and the mark went to B alone and sat there pending. A mark that
        // cannot reach its own node is skipped and counted, the same rule as
        // when it is taken; nothing is sent to anybody.
        // With peers it goes to them (kanban #4690) - only a client with no peer skips here.
        if (this.#homeDown() && !this.peers.length) {
          return {
            answer: `${CLOSED}the link to this client's own node went while the mark at tick ${tick} waited`,
            skippedNoSocket: true, refused: [], unreached: [], live: false, receipt: null,
          };
        }
        // AND NEVER A SECOND CHILD OF ONE PARENT. If a mark some node stored
        // was not carried, it goes again first; a new mark chains onto it once
        // it is live. If it still is not, the new mark is NOT sent - it would
        // name the head before the pending link, which the node holding that
        // link reads as a fork - and it is counted as skipped.
        // a seat that was caught up meanwhile (kanban #6074) may have been the one it still needed
        if (this.pendingLink && this.live(this.pendingLink.id)) { this.#headTo(this.pendingLink.id); this.pendingLink = null; this.marksRelinked++; }
        if (this.pendingLink) {
          const again = await this.#relink();
          if (this.leftPage) return { answer: `${CLOSED}the page was left`, skippedNoSocket: true, refused: [], unreached: [], live: false, receipt: null };
          if (!again.live) {
            return {
              answer: `skipped: the checkpoint at tick ${again.tick} is stored but not carried, `
                + 'and a new one would name the head before it',
              skippedForLink: true, relinkRefused: again.refused, refused: [], live: false, receipt: null,
            };
          }
        }
        // THE INPUTS IT COMES FROM, NAMED (kanban #3758, ruled 2026-11-25: the client sends the real head): a mark naming GENESIS commits
        // to no batch, and since #3567 a seat replays a close only through the inputs the last carried mark committed to - a run of GENESIS
        // marks was cut back to its join tick and no seat could sign it. Read here, after the wait, so it is a head the peers now hold.
        const r = await this.mark(stateHash, {
          roundId: where.roundId, entryId: where.entryId, tick, inputChainHash: inputChainHash || this.#inputHeadThrough(tick), final,
        });
        // A MARK NEITHER CARRIED NOR PENDING, AND REFUSED SOMEWHERE, MAY STILL BE THE SEATS' HEAD. Measured
        // live: all 7 seats stored and receipted a mark (testnet4 ea63aa94 @1620; the control on 0.0.2815, entry 0b68a08f,
        // @1140) while this client counted none of the answers, so it set no pending link, kept the mark before as its
        // head, and every later mark named that old parent - refused at every seat "does not follow the chain head", and
        // the rest of the run (63 s in the control) was never carried. So the head is read back from the nodes, as after a
        // drop: the newest mark five committee keys receipted (`carriedHead`) - the next mark chains onto it.
        if (!r.live && (!this.pendingLink || this.pendingLink.first) && r.refused && r.refused.length && !final) {
          try {
            const { adopted } = await this.carriedHead(where);
            if (adopted && toHex(adopted) !== toHex(this.head)) { if (this.pendingLink && this.pendingLink.first && this.live(adopted)) this.pendingLink = null; this.head = adopted; this.marksHeadRecovered++; r.headRecovered = toHex(adopted); }
          } catch (e) { r.headRecoverFailed = e.message; }
        }
        return r;
      }
      return {
        answer: `timed out after ${this.markWaitMs} ms waiting for the inputs before tick ${tick}`,
        timedOut: true, behind: this.#behind(tick), refused: [], live: false, receipt: null,
      };
    }).then((r) => this.#marked(r, tick)).catch((e) => { this.marking = null; throw e; });
    return this.marking;
  }

  /**
   * THE ONE LINE A DEBUG PANEL READS, built here rather than in the page.
   *
   * It was assembled in `blwp.jslib`, which is the file `node --test` cannot
   * load - and that is exactly how it came to print the page's `ready` beside
   * this run's own `ENDED VOID`, and survive an audit saying so. A line built
   * where it can be loaded is a line a test can read the first word of.
   *
   * `seen` is the game's tick counter and comes from the caller: the client
   * counts what it published, not what the renderer drew.
   */
  status(seen = 0) {
    return `${this.state} batches ${this.batchesSent} marks ${this.marksSent}`
      + ` tick ${seen} held ${this.held}`
      + (this.dropped ? ` dropped ${this.dropped}` : '')
      + (this.marksSkipped ? ` skipped ${this.marksSkipped}` : '')
      + (this.peers.length ? ` accepted ${this.marksAccepted}` : '')
      + (this.marksRefused ? ` refused ${this.marksRefused}` : '')
      + (this.marksUnreached ? ` unreached ${this.marksUnreached}` : '')
      + (this.peerBatchesRefused ? ` inputs refused ${this.peerBatchesRefused}` : '')
      + (this.peerDowns ? ` peer drops ${this.peerDowns}` : '')
      + (this.markWaiting !== null ? ` waiting ${this.markWaiting}` : '')
      + (this.marksTimedOut ? ` timed out ${this.marksTimedOut}` : '')
      + (this.pendingLink ? ` pending link ${this.pendingLink.tick}` : '')
      + (this.marksHeadRecovered ? ` head read back ${this.marksHeadRecovered}` : '')
      + (this.marksRelinked ? ` relinked ${this.marksRelinked}` : '')
      + (this.marksCaughtUp ? ` caught up ${this.marksCaughtUp}` : '')
      + (this.marksOut ? ` seats without marks ${this.marksOut}` : '')
      + (this.drops ? ` drops ${this.drops} tries ${this.tries} resumed ${this.resumedAt}` : '')
      + (this.batchesInterrupted ? ` interrupted ${this.batchesInterrupted}` : '')
      + (this.ended ? ` ${this.ending} ${this.endingReason}` : '');
  }

  /**
   * WAITS FOR WHATEVER IS ON THE WIRE - the batch and the mark in flight.
   *
   * IT WAS CALLED `settle` AND IT SETTLES NOTHING. 9.4's settle is a stake
   * moving on Lightning after a round is final, decided by the committee from
   * the core's own outcome word; this awaits two promises so a caller can read
   * `status()` without racing it. Two things with one name, and the name
   * belonged to the other one - it is the fourth word of M3.2 item 5, and a
   * reader coming to the session flow would find this.
   */
  async awaitPublishes() {
    while (this.publishing || this.marking) {
      try { await Promise.all([this.publishing, this.marking]); } catch { /* named elsewhere */ }
    }
  }

  /**
   * THE PAGE GOES TO ANOTHER ADDRESS (kanban #6126): from here on nothing of this run leaves the tab any more, also nothing signed already and waiting. What the tab keeps can be
   * copied for the next page then, and stays all there is. For good: unlike `close`, no `connect` opens it again.
   */
  leave() { this.gone = true; this.close(); }

  close() {
    this.stakeWatchStopped = true;
    this.leftPage = true;              // the page left: the final mark is not re-offered any more
    if (this.forgedRead) this.forgedRead.abort();
    if (this.sock) this.sock.close();
    if (this.connectingSock) { const s = this.connectingSock; this.connectingSock = null; s.close(); }
    for (const link of this.peerLinks.values()) if (link.sock) link.sock.close();
  }
}
