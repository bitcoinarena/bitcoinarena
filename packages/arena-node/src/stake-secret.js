// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// FIVE SIGNER NODES, AND ONLY FIVE SIGNER NODES, CAN OPEN A STAKE.
//
// 23.4: a loser's stake lock is claimed with its stake secret, reconstructed "from at
// least 5" sealed stake-secret shares - a point lock's secret, not a Lightning preimage (ruled 2026-09-28:
// this file was preimage.js, the class Preimages). Everything that sentence needs existed before this
// file and none of it ran: `reconstruct` and `openStake` had zero callers, and
// the one thing that ever produced 32 bytes for a settle handed them over
// directly. This is what asks.
//
// WHY IT IS A DOOR AND NOT A TABLE LOOKUP. Each signer node holds ONE share, sealed
// to its own key, and never writes the opened value down. So reconstruction is
// a conversation: a signer node opens its own, asks the others, and stops the moment
// it has five. A node that could do it alone would be the custody this letter
// exists to end.
//
// TWO CONDITIONS ON ANSWERING, AND THEY ARE THE WHOLE SAFETY OF IT:
//
//   the asker is a signer node   `round.signer nodes` is the census's list, not the
//                         contract's, so a stranger cannot make itself one by
//                         asking
//   the lock is claimed   FINAL, and an outcome 23.2 claims (lock-action.js). A
//                         DELIVERED run's lock RETURNS - its stake secret must never
//                         be released, because releasing it lets anyone claim
//                         the lock and take the player's stake
//
// AND THE ANSWER IS SEALED TO THE ASKER, with a fresh one-time key, exactly as
// the handout was. The two checks together are what makes this sound without a
// signature: claiming another signer node's key gets you an envelope only that signer node
// can open, and not claiming one gets you refused.
import { reconstruct, shareOpensTo, SHARES_NEEDED } from '../../arena-protocol/src/shares.js';
import { bindsHandout } from '../../arena-protocol/src/constants.js';
import { openMyShare, decodeHandout } from '../../arena-protocol/src/handout.js';
import { sealShare, openShare } from '../../arena-protocol/src/seal.js';

import { isQualifier } from '../../arena-protocol/src/payout.js';
import { lockAction, CLAIM } from '../../arena-protocol/src/lock-action.js';
import { resultFinality, settledResult, finalRerunResult } from './finality.js';
import { FINAL } from '../../arena-protocol/src/objection.js';
import { decodeRoundContract, decodeEntryContract, stakePointIsTheHandouts } from '../../arena-protocol/src/contracts.js';
import { toHex, sha256 } from '../../arena-protocol/src/hash.js';
import { marketStateOf, attestedTable } from './game-market.js';
import { isScalar } from '../../arena-protocol/src/manifest.js';
import { pluginForRound } from './plugins.js';
import { askPeers } from './peer-ask.js';
import { windowsOf } from '../../arena-protocol/src/window.js';
import { GATHER_DEADLINE_MS } from './settlement.js';

/** Past the round's deadline G = final_after + 30 min (ruling #4408), the settlement's own #pastG. */
function pastG(contract, nowMs) {
  try { return BigInt(Math.floor(Number(nowMs))) >= windowsOf(contract).finalAfterMs + GATHER_DEADLINE_MS; } catch { return false; }
}
import { textUpTo, binaryUpTo } from './peer-read.js';
// EVERY PEER ANSWER HERE IS READ UP TO A BOUND (kanban #2728, #1489 r5-gossip-2): a sealed share, a commitment or a share is ~100 bytes and a
// refusal one line, but they were read whole (arrayBuffer / text), bounded only in time - one seat answered GET /share with 64 MiB and every
// honest seat opening a stake buffered it, per open. Now PEER_SMALL_BYTES each, the stream cancelled past it (over it is a refusal).
const PEER_SMALL_BYTES = 64 * 1024;
const whyUpTo = async (r) => (r.body === undefined && typeof r.text === 'function' ? r.text() : textUpTo(r, PEER_SMALL_BYTES));

/** signer node u16, the answering node's one-time key, and the share sealed to the asker. */
// HOW LONG ONE SEAT IS WAITED FOR ITS SHARE (kanban #1061). The peers are asked in turn, so two hung seats cost twice this, inside the POST bound of whoever is waiting for this seat.
const SHARE_ASK_MS = 15000;
export const SEALED_ANSWER_BYTES = 2 + 32 + 48;

export const encodeShareAnswer = ({ signerNode, ephemeralPubkey, sealed }) => {
  const out = new Uint8Array(SEALED_ANSWER_BYTES);
  out[0] = (signerNode >> 8) & 0xff;
  out[1] = signerNode & 0xff;
  out.set(ephemeralPubkey, 2);
  out.set(sealed, 34);
  return out;
};

export function decodeShareAnswer(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length !== SEALED_ANSWER_BYTES)
    throw new Error(`a sealed share answer is ${SEALED_ANSWER_BYTES} bytes`);
  return {
    signerNode: (bytes[0] << 8) | bytes[1],
    ephemeralPubkey: bytes.subarray(2, 34),
    sealed: bytes.subarray(34),
  };
}

/** An order (§0A.7b): an entry with a limit price; every other entry is a plain pick. */
const isOrderEntry = (e) => e.limitPrice !== undefined && e.limitPrice !== null;

export class StakeSecrets {
  constructor(round, { curve, peers = [], fetcher = fetch, random, peersFor = null, bookStanding = null, isBook = null, shareAskMs = SHARE_ASK_MS } = {}) {
    this.shareAskMs = shareAskMs;
    // AN ORDER OF AN ORDER BOOK (comment 1127): the book's word on it - filled or not
    this.bookStanding = bookStanding;
    // rid -> whether the round is an order book (order-batch.js isBook, as forfeit.js takes it; kanban #1594)
    this.isBook = isBook;
    // WHAT AN ENTRY'S SHARES OPEN TO, KEPT (kanban #587, measured 2026-10-23 on an idle seat: ECDH in openShare/openMyShare 4.5 % of
    // its main thread - every settle pass and every peer's GET /share opened the same envelopes again): an entry's handout and its
    // dealt shares never change, so this node's own opened share, and a stake secret once reconstructed and checked against the
    // entry's commitment, are kept per entry - at most KEPT_ENTRIES each, the oldest dropped first. A failed open is not kept.
    this.mineKept = new Map();
    this.openedKept = new Map();
    this.offeredKept = new Map();   // entry id hex -> a P a peer's settlement plan carried, checked here (kanban #4323, ruling #4408)
    this.round = round;
    this.curve = curve;
    this.peers = peers;
    // THE ROUND'S OWN SETTLEMENT SIGNER NODES, when the operator named none - the
    // census's addresses, as the receipt pull reads them. Measured before: the
    // loser's settle said "1 of 5 shares" with no peer in the reason, because
    // the real launchers pass no `peers` and this asked nobody.
    this.peersFor = peersFor;
    this.fetch = fetcher;
    this.random = random;
  }

  /** Who to ask for a share of one round's stake: a given list, else the census's. */
  peersOf(roundIdBytes) {
    if (this.peers && this.peers.length) return this.peers;
    if (typeof this.peersFor !== 'function') return [];
    try { return this.peersFor(roundIdBytes) || []; } catch { return []; }
  }

  /** The handout an entry names, decoded, or a refusal that says which is missing. */
  handoutOf(entryIdBytes) {
    const stored = this.round.entry(entryIdBytes);
    if (!stored) return { ok: false, why: 'this node holds no such entry' };
    const entry = decodeEntryContract(stored);
    if (!entry.vssSharesRef || entry.vssSharesRef.every((b) => b === 0))
      return { ok: false, why: 'that entry published no shares, so there is nothing to reconstruct' };
    const held = this.round.handout(entry.vssSharesRef);
    if (!held) return { ok: false, why: 'this node accepted no handout for that entry' };
    const handout = decodeHandout(held.bytes);
    const row = this.round.get(entry.roundId);
    const bound = !!row && bindsHandout(decodeRoundContract(new Uint8Array(row.contract)).protocolVersion);
    if (bound && toHex(handout.playerPubkey) !== toHex(entry.playerPubkey)) return { ok: false, why: 'that entry names a handout dealt under another player key' };   // kanban #7523
    return { ok: true, entry, handout, bound };
  }

  /**
   * THIS NODE'S OWN SHARE, re-opened from the sealed handout every time.
   *
   * It is never stored opened, so a stolen database is a pile of envelopes -
   * and there is no cache to go stale, because the envelope is the truth.
   */
  async mine(entryIdBytes) {
    const k = toHex(entryIdBytes);
    const had = this.mineKept.get(k);
    if (had) return had;
    const found = this.handoutOf(entryIdBytes);
    if (!found.ok) return found;
    const got = await openMyShare(found.handout, {
      pubkey: this.round.pubkey, secret: this.round.identity.secret, curve: this.curve, bound: found.bound,
    });
    if (got.ok) keep(this.mineKept, k, got);
    return got;
  }

  /** Whether the round is an order book (§0A.7b): the server's isBook, or - without one - the book's own word on a plain pick of it
   *  (order-batch.js standing names a plain pick wrongType exactly in a book). A round with no plain pick counts no pool entry either way. */
  #roundIsBook(roundIdBytes) {
    if (typeof this.isBook === 'function') return !!this.isBook(roundIdBytes);
    if (!this.bookStanding) return false;
    return this.round.entriesOf(roundIdBytes).some(({ entryId, entry }) => !isOrderEntry(entry)
      && !!(this.bookStanding(roundIdBytes, entryId) || {}).wrongType);
  }

  /**
   * MAY THIS NODE HAND ITS SHARE TO A SIGNER NODE? 23.4's conditions, and no others.
   *
   * The outcome is the CORE'S, read off the result this node signed, and what
   * it means is `payout.js`'s table rather than a comparison written here.
   */
  mayRelease(roundIdBytes, entryIdBytes) {
    const may = this.#mayBeClaimed(roundIdBytes, entryIdBytes);
    // NO STAKE, NO SECRET (kanban #7523, #7315): a share is handed out only for an entry whose stake this seat has seen
    if (may.ok && typeof this.round.stakeSeen === 'function' && !this.round.stakeSeen(entryIdBytes)) return { ok: false, why: 'this seat has seen no stake of that entry: there is nothing to claim, and no share of it is handed out' };
    return may;
  }

  #mayBeClaimed(roundIdBytes, entryIdBytes) {
    const row = this.round.get(roundIdBytes);
    if (!row) return { ok: false, why: 'no such round' };
    // AN ATTESTED ROUND (§0A.7a): no run, no result - the share of a LOSING PICK is handed out once the
    // round's outcome is final (600 s after its first standing attestation, no contradiction), and only when somebody picked
    // the outcome (else every stake comes back and none is claimed). A winning pick's share never: its lock is its own.
    { const contract = decodeRoundContract(new Uint8Array(row.contract));
      const found = this.round.plugins ? pluginForRound(contract, this.round.plugins) : null;
      if (found && found.ok && found.attested) {
        // (a market on a game's held source result counts as its attestation would: feature 6, heldOutcomes) - FINAL as the round's
        // PERSISTED state (kanban #1151, game-market.js marketStateOf), so no share is handed out before FINAL is stored, nor after a VOID
        const f = marketStateOf(this.round, roundIdBytes, { contract, manifest: found.plugin.manifest, nowMs: this.round.now ? this.round.now() : Date.now() });
        if (!f.final) return { ok: false, why: `no share of an attested round is handed out before its outcome is final (${f.state}${f.finalAtMs ? `, final at ${new Date(f.finalAtMs).toISOString()}` : ''})` };
        // AN ORDER (comment 1127, the owner's "(a)"): every FILLED order's lock is claimed whole at settlement, winners' too - their
        // winnings, a seller's proceeds and every unfilled rest are paid out of it; an unfilled order's lock comes back whole.
        // READ BEFORE THE SCALAR TABLE (kanban #1593): a scalar market's book (§0A.7e) settles by #bookPlan, which claims every filled
        // order - the pool's scalar table below withheld a filled order it called "won" (the settlement never formed) and handed out an
        // unfilled order it called "lost". One rule decides both the claim and the share: the table runs only for a pool.
        const book = this.bookStanding ? this.bookStanding(roundIdBytes, entryIdBytes) : null;
        if (book && book.book) {
          // FROM G A LAPSED BATCH HOLDS NO SHARE (kanban #5162, measured 2026-12-16 on testnet4 round 5016441f): a batch signed by 4 of 7 lapsed,
          // no seat may sign it late, and the four seats holding it refused this share for good - the settlement, which passes a lapsed batch
          // over (#bookPlan), never gathered the loser's P. From G = final_after + 30 min (ruling #4408) the share follows the settlement's
          // own reading of the book; before G, and at the return door (forfeit.js), a lapsed batch still holds the order as before (#4493).
          if (book.inPending && !(book.lapsedOnly && pastG(contract, this.round.now ? this.round.now() : Date.now())))
            return { ok: false, why: 'that order is in a batch not decided yet: no share of it is handed out' };
          if (!book.filled) return { ok: false, why: 'that order never filled: its lock comes back whole, and its stake secret stays sealed' };
          return { ok: true, outcome: 'FILLED_ORDER' };
        }
        // A SCALAR MARKET (feature 8): a lock is claimed when its entry gets back less than its net stake - by the table
        // the settlement pays (game-market.js attestedTable over the entries whose stake this seat saw), and only then
        // ONLY IN A POOL, AND OVER THE POOL'S ENTRIES (kanban #1594, after #1436): #attestedPlan and forfeit #marketRefund count only the
        // round's kind (§0A.7b) - a pool's plain picks; an order in a pool is no entry of it and comes back whole (wrongType). This door
        // counted every entry whose stake it saw, orders too: a plain pick the settlement claims could come out 'won' here, its share was
        // withheld, its P never opened and the settlement never formed. A scalar BOOK falls through to the book's door below (#bookPlan
        // claims exactly the filled orders, scalar or not); a plain pick in a book is refused there by its wrongType.
        if (isScalar(found.plugin.manifest) && !this.#roundIsBook(roundIdBytes)) {
          const asked = this.round.entry(entryIdBytes);
          if (asked && isOrderEntry(decodeEntryContract(asked)))
            return { ok: false, why: 'an order in a round that ended a pool (§0A.7b): not an entry of that round, its stake comes back - its stake secret stays sealed' };
          const counted = this.round.entriesOf(roundIdBytes).filter(({ entryId }) => !this.round.stakeSeen || this.round.stakeSeen(entryId))
            .filter(({ entry: e }) => !isOrderEntry(e))
            .map(({ entryId, entry: e }) => ({ entryId, stakeMsat: e.stakeMsat, feeMsat: e.feeMsat, donationMsat: e.donationMsat, pick: e.pick }));
          let t;
          try { t = attestedTable(found.plugin.manifest, counted, f, contract); } catch (e) { return { ok: false, why: `no scalar table for that round: ${e.message}` }; }
          if (t.refunded) return { ok: false, why: `${t.why}: no stake secret is handed out` };
          const mine = t.rows.find((r) => r.entryId === toHex(entryIdBytes));
          if (!mine) return { ok: false, why: 'that entry is not in the round\'s table: its stake was not seen here' };
          if (mine.won) return { ok: false, why: 'that entry gets back at least its stake: its lock is its own, and its stake secret stays sealed' };
          return { ok: true, outcome: 'SCALAR_CLAIMED' };
        }
        const stored = this.round.entry(entryIdBytes);
        if (!stored) return { ok: false, why: 'this node holds no such entry' };
        const entry = decodeEntryContract(stored);
        if (book && book.wrongType) return { ok: false, why: `${book.wrongType}: its stake secret stays sealed` };
        // THE ROUND'S KIND NOT DECIDED HERE (kanban #1666): a batch holding orders is pending - once certified the round is a book and this
        // plain pick's stake comes back whole, so no share of it is handed out before that batch is decided
        if (book && book.kindPending) return { ok: false, why: `batch ${book.kindPending[0]} of the book is not decided at this seat, so neither is the round's kind: its stake secret stays sealed` };
        if (entry.pick === f.outcome) return { ok: false, why: 'that entry picked the outcome: its lock is its own, and its stake secret stays sealed' };
        const anyWinner = this.round.entriesOf(roundIdBytes).some(({ entryId, entry: e }) => e.pick === f.outcome && (e.limitPrice === undefined || e.limitPrice === null)
          && (!this.round.stakeSeen || this.round.stakeSeen(entryId)));
        if (!anyWinner) return { ok: false, why: 'nobody picked the outcome: every stake comes back, and no stake secret is handed out' };
        return { ok: true, outcome: 'LOST_PICK' };
      } }
    const held = this.round.results(roundIdBytes, entryIdBytes);
    // A NO-QUORUM FORFEIT (§13C; M3.3-34, ruled 2026-09-13, path 3): no run was
    // carried, so there is no result to read - this signer node's own no-quorum record,
    // written only after the result window with the player's equivocation
    // proven, says FORFEIT, and a FORFEIT's lock is claimed into the settlement (23.2).
    // Measured before: "this node has replayed nothing for that run" at both
    // signer nodes, so the hold could never settle and expired to the player.
    // A PROOF OF TWO FIRST MARKS - OR OF A FORK AT ANY LATER TICK (§13B) - HELD HERE RELEASES FIRST - even over a result
    // this signer node signed before it held the proof: §13B forfeits the entry whatever
    // run was signed. Measured before on 5 of 7: signer nodes that had signed FAILED
    // (never final) refused, too few shares opened, the hold expired to the player.
    if (typeof this.round.provenEquivocation === 'function' && this.round.provenEquivocation(roundIdBytes, entryIdBytes))
      return { ok: true, outcome: 'FORFEIT', proven: true };
    const nq = !held.length && typeof this.round.noQuorum === 'function' ? this.round.noQuorum(entryIdBytes) : null;
    if (nq && nq.outcome === 'FORFEIT') return { ok: true, outcome: 'FORFEIT', noQuorum: true };
    // AND ON A PROOF THIS SIGNER NODE HOLDS ITSELF (M3.3-34, a signer node that stays down):
    // two different first marks signed by the entry's own session key - §13B's
    // portable proof, which forfeits with no quorum, no replay and no window.
    // Released while the signer nodes are up, so a signer node that goes down later cannot
    // hand the stake back by staying down. Measured before: A held the proof,
    // B went down, "1 of 2 shares" - the hold stayed in flight to expire back.
    if (!held.length && typeof this.round.provenEquivocation === 'function'
      && this.round.provenEquivocation(roundIdBytes, entryIdBytes)) return { ok: true, outcome: 'FORFEIT', proven: true };
    // A SEAT THAT SIGNED ONLY THE RE-RUN (kanban #1038): it was out at the close, and its re-run helped make the entry FINAL
    if (!held.length && !finalRerunResult(this.round, roundIdBytes, entryIdBytes)) return { ok: false, why: 'this node has replayed nothing for that run' };

    // FINAL, NOT MERELY AGREED (M3.3-32): the threshold makes a run
    // PROVISIONALLY_FINAL, and a share handed out inside the objection window
    // settles a stake an objection could still have kept - measured, a seven
    // signer node run gave its share up before its window closed.
    const standing = resultFinality(this.round, roundIdBytes, entryIdBytes);
    if (standing.state !== FINAL)
      return { ok: false, state: standing.state,
        why: `no share is handed out before the result is final: ${standing.why}`
          + `${standing.objection ? `; the objection filed against it: ${standing.objection}` : ''}` };

    // THIS NODE'S OWN RESULT, not whichever arrived first. A peer's record is
    // a peer's claim; what this node is willing to act on is what it replayed.
    // AND THE AGREED RE-RUN'S ONCE THE RUN IS FINAL ON ONE (§13A, kanban #1049): that is the run that stands.
    const result = settledResult(this.round, roundIdBytes, entryIdBytes, standing);
    if (!result) return { ok: false, why: 'this node signed no result for that run, so it releases nothing' };
    // A QUALIFIER IS DELIVERED AND AT THE SCORE (§18), the payout table's own
    // rule - not the word Delivered alone. A Delivered run below it still
    // returns its lock (`lockAction`): its stake was never at risk.
    const said = lockAction({
      outcome: result.outcome, qualifies: isQualifier(result, decodeRoundContract(new Uint8Array(row.contract)).minScore),
      state: 'FINAL', shares: SHARES_NEEDED, signatures: SHARES_NEEDED,
    });
    if (said.action !== CLAIM)
      return {
        ok: false,
        why: `that run is ${result.outcome}, whose lock ${said.action === 'RETURN' ? 'returns to its player' : 'expires back to its player'}: `
          + 'releasing its stake secret would let anyone claim a lock that has to go back to its player',
      };
    return { ok: true, outcome: result.outcome };
  }

  /**
   * ANSWER ONE SIGNER NODE, sealed to that signer node.
   *
   * A fresh one-time key per answer, so two askers never share a secret and
   * the same share handed to two signer nodes is two different envelopes.
   */
  async answer({ roundId, entryId, asker }) {
    if (!(asker instanceof Uint8Array) || asker.length !== 32)
      return { ok: false, why: 'a share is asked for by a signer node, and that is not a key' };
    const signerNodes = this.round.signerNodes(roundId).map(toHex);
    if (!signerNodes.includes(toHex(asker)))
      return { ok: false, why: 'that key is not a signer node of this round, and a share is not a public thing' };

    const may = this.mayRelease(roundId, entryId);
    if (!may.ok) return may;

    const mine = await this.mine(entryId);
    if (!mine.ok) return mine;

    const ephemeralSecret = this.random(32);
    const sealed = await sealShare({
      value: mine.share.value, signerNode: mine.share.signerNode, signerNodePubkey: asker,
      ephemeralSecret, curve: this.curve,
    });
    return {
      ok: true,
      answer: { signerNode: mine.share.signerNode, ephemeralPubkey: this.curve.pointX(ephemeralSecret), sealed },
    };
  }

  /**
   * A LOSER'S P CARRIED BY ANOTHER SEAT'S PLAN (kanban #4323, ruling #4408 3): from final_after + 30 min the settlement plan carries each claimed
   * loser's opened P, and any seat checks it itself - no shares needed. Kept only when it opens the lock the entry names: P*G == the stake point
   * for a point-locked stake (ruling #4360 A), else sha256(P) == the entry's H(P). { ok } or a refusal.
   */
  offer({ entryId, preimage }) {
    if (!(preimage instanceof Uint8Array) || preimage.length !== 32) return { ok: false, why: 'a stake secret is 32 bytes' };
    const k = toHex(entryId);
    if (this.offeredKept.has(k)) return { ok: true, kept: true };
    const found = this.handoutOf(entryId);
    if (!found.ok) return found;
    if (stakePointIsTheHandouts(found.entry, found.handout).ok) {
      let at = null;
      try { at = this.curve && typeof this.curve.pointFromScalar === 'function' ? this.curve.pointFromScalar(BigInt('0x' + toHex(preimage))) : null; } catch { at = null; }
      if (!(at instanceof Uint8Array) || toHex(at) !== toHex(found.entry.stakePoint)) return { ok: false, why: 'that P is not the scalar of the entry\'s stake point' };
    } else if (!(found.entry.stakeCommitment instanceof Uint8Array) || toHex(sha256(preimage)) !== toHex(found.entry.stakeCommitment)) {
      return { ok: false, why: 'that P is not the preimage the entry committed to' };
    }
    keep(this.offeredKept, k, { ok: true, preimage: Uint8Array.from(preimage), held: 0, offered: true });
    return { ok: true };
  }

  /**
   * THE 32 BYTES, OR A REFUSAL THAT SAYS HOW MANY SHORT IT WAS.
   *
   * Own share first, then the peers, and it STOPS at the threshold: asking a
   * sixth signer node for a secret five already reconstructed is spreading it for
   * nothing. SO THE PEERS ARE ASKED ONE AT A TIME, each within a bound (kanban #1061):
   * a share released is not taken back, and a seat that does not answer is passed over.
   */
  async open({ roundId, entryId, needed = SHARES_NEEDED }) {
    const opened = this.openedKept.get(`${toHex(entryId)}:${needed}`);
    if (opened) return opened;
    { const offered = this.offeredKept.get(toHex(entryId)); if (offered) return offered; }
    const found = this.handoutOf(entryId);
    if (!found.ok) return found;

    const bySignerNode = new Map();
    const mine = await this.mine(entryId);
    if (mine.ok) bySignerNode.set(mine.share.signerNode, mine.share);

    // THE ENVELOPES OTHER SIGNER NODES SEALED TO THIS ONE, KEPT (M3.3-34): opened here
    // as they are opened from a peer, so a signer node that released its share and then
    // went down cannot hand the stake back by staying down.
    const kept = typeof this.round.heldShares === 'function' ? this.round.heldShares(entryId) : [];
    for (const raw of kept) {
      if (bySignerNode.size >= needed) break;
      try {
        const back = decodeShareAnswer(raw);
        if (bySignerNode.has(back.signerNode)) continue;
        const opened = await openShare({
          sealed: back.sealed, signerNode: back.signerNode, secret: this.round.identity.secret,
          ephemeralPubkey: back.ephemeralPubkey, curve: this.curve,
        });
        if (!opened.ok) continue;
        const share = { signerNode: back.signerNode, value: opened.share.value };
        // A KEPT ENVELOPE IS CHECKED AS A FRESH ONE IS (kanban #1756): one kept before this check existed, off the polynomial, counts for nothing.
        if (!shareOpensTo(share, { commitments: found.handout.commitments, curve: this.curve }).ok) continue;
        bySignerNode.set(back.signerNode, share);
      } catch { /* not an envelope this signer node can open */ }
    }

    let refused = 0;
    const why = [];
    for (const peer of this.peersOf(roundId)) {
      if (bySignerNode.size >= needed) break;
      try {
        // `proof=1`: this signer node holds the proof of two first marks - the asked signer node
        // pulls and checks it itself before it refuses (never on this word alone).
        const proven = typeof this.round.provenEquivocation === 'function' && this.round.provenEquivocation(roundId, entryId);
        const url = `${peer}/share?round=${toHex(roundId)}&entry=${toHex(entryId)}`
          + `&signer node=${toHex(this.round.pubkey)}${proven ? '&proof=1' : ''}`;
        const [asked] = await askPeers([peer], async (_, signal) => {
          const got = await this.fetch(url, { signal });
          return got.ok ? { raw: new Uint8Array(await binaryUpTo(got, PEER_SMALL_BYTES)) } : { refusal: await whyUpTo(got) };
        }, { boundMs: this.shareAskMs });
        if (asked.error) throw asked.error;
        if (!asked.value.raw) { refused++; why.push(`${peer}: ${asked.value.refusal}`); continue; }
        const { raw } = asked.value;
        const back = decodeShareAnswer(raw);
        const opened = await openShare({
          sealed: back.sealed, signerNode: back.signerNode, secret: this.round.identity.secret,
          ephemeralPubkey: back.ephemeralPubkey, curve: this.curve,
        });
        if (!opened.ok) { refused++; why.push(`${peer}: ${opened.why}`); continue; }
        // A PEER'S SHARE IS CHECKED AGAINST THE HANDOUT'S FELDMAN COMMITMENTS BEFORE IT COUNTS (kanban #1756). The envelope is sealed
        // under a one-time key the PEER chose, so opening it proves nothing about the value, and the index is the answer's own word:
        // measured before, one seat answering its index with a made-up value made reconstruct() fail, the honest peers after it were
        // never asked and the bad share was kept and read first on every later open - the loser's stake never opened. Now a share off
        // the published polynomial is refused and the next peer is asked, an index already held is never replaced, and only a
        // verified share is kept.
        if (bySignerNode.has(back.signerNode)) { refused++; why.push(`${peer}: signer node ${back.signerNode}'s share is already held`); continue; }
        const share = { signerNode: back.signerNode, value: opened.share.value };
        const onPolynomial = shareOpensTo(share, { commitments: found.handout.commitments, curve: this.curve });
        if (!onPolynomial.ok) { refused++; why.push(`${peer}: ${onPolynomial.why}`); continue; }
        bySignerNode.set(back.signerNode, share);
        if (typeof this.round.putHeldShare === 'function') this.round.putHeldShare({ entryId, signerNode: back.signerNode, bytes: raw });
      } catch (e) { refused++; why.push(`${peer}: ${e.message}`); }
    }

    if (bySignerNode.size < needed)
      return {
        ok: false, held: bySignerNode.size, refused,
        why: `${bySignerNode.size} of ${needed} shares: a stake nobody can open stays in flight`
          + (why.length ? ` (${why.join('; ')})` : ''),
      };

    // AND IT HAS TO BE THE STAKE SECRET THE ENTRY NAMES. A dealer who committed to
    // one secret and hashed another is caught HERE - five signer nodes open it, the
    // hash does not match, and nothing is claimed. The lock expires and the
    // player is refunded, so the cheat gains nothing and needs no proof system.
    // A STAKE LOCKED TO ITS POINT IS OPENED BY THE POINT, NOT BY H(P) (kanban #4323, audit #4138): every share above is on the published
    // polynomial and its constant term's commitment A0 is the entry's stake point (stakePointIsTheHandouts) - the point the lock pays to - so
    // `needed` of them rebuild exactly that scalar. stakeCommitment is the player's own word beside it: a loser who wrote a random H(P) there
    // made reconstruct refuse, P was never opened and the whole round's settlement was refused. For such an entry the H(P) check is not asked.
    const byPoint = stakePointIsTheHandouts(found.entry, found.handout).ok;
    let preimage;
    try {
      preimage = reconstruct([...bySignerNode.values()].slice(0, needed),
        { needed, ...(byPoint ? {} : { stakeCommitment: found.entry.stakeCommitment }) });
    } catch (e) {
      // DEFINITIVE (kanban #4323, ruling #4360 C): every share here is on the published polynomial, so any `needed` of them rebuild the same
      // secret at every seat - this refusal is the same everywhere, and the settlement leaves this loser's lock out instead of refusing the round
      return { ok: false, definitive: true, held: bySignerNode.size, why: `those shares do not open that stake: ${e.message}` };
    }
    // THE OPENING OF A POINT-LOCKED STAKE IS P WITH P*G = THE STAKE POINT (ruling #4360 A, comment 12677): checked here, not assumed
    if (byPoint) {
      let at = null;
      try { at = this.curve && typeof this.curve.pointFromScalar === 'function' ? this.curve.pointFromScalar(BigInt('0x' + toHex(preimage))) : null; } catch { at = null; }
      if (!(at instanceof Uint8Array) || toHex(at) !== toHex(found.entry.stakePoint))
        return { ok: false, definitive: true, held: bySignerNode.size, why: 'those shares do not open that stake: the rebuilt P is not the scalar of the entry\'s stake point' };
    }
    const done = { ok: true, preimage, held: bySignerNode.size, signerNodes: [...bySignerNode.keys()] };
    keep(this.openedKept, `${toHex(entryId)}:${needed}`, done);
    return done;
  }
}

const KEPT_ENTRIES = 20000;
function keep(map, k, v) {
  map.set(k, v);
  if (map.size > KEPT_ENTRIES) map.delete(map.keys().next().value);
}
