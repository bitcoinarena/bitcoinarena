// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THIS NODE'S HALF OF MAKING THE COMMITTEE'S KEY, AND IT KEEPS ONE SHARE.
//
// M3.3 item 14. Measured before any of it (`dkg-dealer.test.js`): the dealing
// process held 7 of 7 shares, five of them interpolate to the group secret,
// and `trustedDealerSplit` had zero callers under any `src/` - so the dealer
// was whatever process started the seven daemons, and "no one of them can
// steal" held among the signers and not against that process.
//
// `arena-protocol/src/dkg.js` is the round: what a contribution is, what an epoch
// is, and the arithmetic of combining. THIS is the signer node - what it deals, what
// it accepts, what it writes down, and what it refuses. The split is the one
// `pool-signing.js` and `frost-bip340.js` already keep: the maths has no
// business knowing a database and the signer node has no business knowing a field.
//
// EVERY SECRET DIES WHERE IT IS MADE. The contribution's own secret is chosen,
// split, sealed and forgotten inside one function - it is never stored and
// never sent. What survives is one share per signer node, and this node keeps exactly
// the one addressed to it.
import {
  epochId, dealContribution, acceptContribution, openMyContribution,
  groupKeyOf, combineShares, encodeContribution, decodeContribution,
  contributionSetOf, encodeAgreement, agreementId, splitSignedAgreement, agreementHolds, confirmationId, contributionId,
} from '../../arena-protocol/src/dkg.js';
import {
  dealCensusKey, acceptCensusDeal, openCensusDeal, checkDealsBatched, makeCensusComplaint, censusComplaintHolds, censusSetId, censusRecordOf,
  censusRecordAgreed, combineCensusKey, encodeCensusDeal, decodeCensusDeal, checkReshareDeals,
} from '../../arena-protocol/src/census-dkg.js';
import { censusKeyRecordId } from '../../arena-protocol/src/census-key.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { scalarFrom32, scalarTo32, FIELD, shareOpensTo } from '../../arena-protocol/src/shares.js';
import { receiptsNeeded } from '../../arena-protocol/src/threshold.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const same = (a, b) => a instanceof Uint8Array && b instanceof Uint8Array
  && a.length === b.length && a.every((v, i) => v === b[i]);

/**
 * WHEN A CLAIM KEY'S RUN GOES AGAIN (kanban #791, measured 2026-10-30 01:3xZ on second-host seat 3: 232 keys ended "no key after" 30 to 5,878
 * runs, one a second, waiting for a committee member that never dealt). `said` is run()'s answer; `waitMs` the last wait, `had` the
 * contributions held at the last run short of some. With every contribution in (or no count at all) the next run is in `everyMs`; short
 * of one, a run that added a peer or a contribution goes back to `everyMs`, one that added nothing doubles the wait, up to `maxMs`.
 *
 * STUCK PAST THE COUNT BACKS OFF TOO (kanban #4054, measured 2026-12-01 on the Beelink seats: 1,350-4,200 GET /dkg-agreement a minute per seat,
 * 47-57 % CPU; the seat logs: "no key after 3944 runs - 4 of the 5 members of the qualified set have signed it", "no key after 1428 runs - 7 of
 * the committee's 7 signer nodes have contributed and no qualified set this node can sign was proposed yet"). Every contribution held but no
 * share was "no count" and ran every second until the entry closed, each run asking every peer. Now any run that kept no share is progress
 * only if it held more contributions or more signatures of its set (`agreeing`), or reached a peer; otherwise the wait doubles the same way.
 */
export function runAgainIn(said, { waitMs, had = -1, everyMs = 1000, maxMs = 30000 }) {
  if (!said || said.ok) return { waitMs: everyMs, had };
  const count = (typeof said.have === 'number' ? said.have : 0) + (typeof said.agreeing === 'number' ? said.agreeing : 0);
  const moved = (said.moved || 0) > 0 || count > had;
  const next = moved ? everyMs : Math.min(Math.max(waitMs, everyMs) * 2, maxMs);
  // A DEADLINE OR A PROPOSER'S TURN COMING (kanban #4051): the run is not later than it, however long nothing arrived
  if (Number.isFinite(said.nextInMs)) return { waitMs: Math.min(next, Math.max(everyMs, Math.ceil(said.nextInMs))), had: count };
  return { waitMs: next, had: count };
}

/**
 * THE CLAIM KEY FORMS AMONG THOSE WHO DID THEIR PART (kanban #4051, ruling #4050 comment 12366; measured by the #4044 paid RPS v15 canary:
 * 4 of 7 held the key - two outside members flapping or with a dead tunnel, one warming up - and the key needs every seated member).
 * The DKG starts among the seated set S. A member whose dealing or whose share confirmation is not held by the DKG deadline is left out;
 * the others finish among the qualified set Q if it has at least the threshold t (5) - a t-of-|Q| key, the threshold never lower. Q is
 * agreed the way a lock set is: the lowest-ranked member proposes Q, a seat countersigns only if it holds and verified every dealing of Q
 * and its own share, and it signs one set per epoch (kept on disk). The attestation of (round_id, claim_pk) is unchanged.
 * DKG_DEADLINE_MS from this node's first run of an epoch; each proposer after the first gets its turn DKG_PROPOSER_STEP_MS later.
 */
export const DKG_DEADLINE_MS = Number(process.env.ARENA_DKG_DEADLINE_MS || 20000);
export const DKG_PROPOSER_STEP_MS = Number(process.env.ARENA_DKG_PROPOSER_STEP_MS || 10000);
const setKeyOf = (held) => held.map((h) => `${toHex(h.dealer)}:${toHex(h.id)}`).join(',');

/**
 * EVERY ASK OF A PEER IS BOUNDED, IN TIME AND IN BYTES (kanban #2541, wf1489 r13 gossip-1): run() asked each peer of both committees
 * one after the other, POST /dkg, GET /dkg and GET /dkg-agreement, with no timeout - one seat that took the connection and never
 * finished its answer (or trickled it) held the run forever, the peers after it were never told or asked, no share was stored, and
 * makeClaimKey's attempt never scheduled another run. Now the peers are asked side by side, each ask is aborted after
 * DKG_ASK_MS, and an answer longer than DKG_ANSWER_MAX bytes is refused: a hung peer is passed by like a refusing one and asked
 * again on the next run.
 */
export const DKG_ASK_MS = 10000;
export const DKG_ANSWER_MAX = 1 << 20;

/** One fetch of one peer, aborted after `ms`; its body read in the same time and at most `max` bytes. */
export async function askPeer(fetcher, url, opts = {}, { ms = DKG_ASK_MS, max = DKG_ANSWER_MAX } = {}) {
  const ctl = new AbortController();
  let timer;
  const expired = new Promise((_, rej) => { timer = setTimeout(() => { ctl.abort(); rej(new Error(`no answer in ${ms} ms`)); }, ms); });
  if (timer.unref) timer.unref();
  const read = (async () => {
    const r = await (fetcher || fetch)(url, { ...opts, signal: ctl.signal });
    const chunks = []; let size = 0;
    if (r.body) {
      for await (const c of r.body) {
        size += c.length;
        if (size > max) { ctl.abort(); throw new Error(`an answer over ${max} bytes`); }
        chunks.push(c);
      }
    }
    const bytes = new Uint8Array(size); let at = 0;
    for (const c of chunks) { bytes.set(c, at); at += c.length; }
    return { ok: r.ok, status: r.status, bytes, text: () => Buffer.from(bytes).toString('utf8') };
  })();
  try { return await Promise.race([read, expired]); }
  finally { clearTimeout(timer); read.catch(() => {}); }
}

/**
 * A PUSHED CONTRIBUTION IS NOT TAKEN; THE DEALER IS ASKED FOR IT (kanban #3852, wf1489 r20 gossip-3, measured on the MacBook: a stranger
 * who knows only the committee's public keys dealt a polynomial of its own "from" an honest member H and POSTed it to the other members
 * before H's own arrived - nothing in a contribution is signed by the key it names (the proof of knowledge is bound to the dealer's
 * signer node number, and the dealer picks its sealing key), dkg_contributions keeps the first one per dealer, so both seats held the
 * forged deal, H its own, and every agreement after refused "they differ on the deal of <H>": no claim key, paid rounds stalled).
 * Binding the deal to the dealer's key would change what seats sign; this changes only what this node keeps: a contribution is stored
 * when it is this node's own or was fetched from a committee peer's own GET /dkg (the peers of the committee's census run() was
 * given), never because somebody posted it. A post that checks out and is not held yet makes this node ask those peers now, once at a
 * time per epoch, so a push still arrives within the dealer's run; the post is taken when what the peers served is the same bytes, and
 * otherwise answered "asks the dealer" (server: 202, the dealer counts that peer as told) - a forged deal is never kept, the real one is.
 */
export const DKG_ASKS_DEALER = 'this node takes a contribution only from its dealer and asks it for this one';

export class Dkg {
  /**
   * `curve` is the group the daemon already injects everywhere else. `random`
   * makes the secrets; `peers` and `fetcher` are how a contribution reaches
   * the other signer nodes, injected the way `Payouts` injects them.
   */
  constructor(round, { curve, random, peers = [], fetcher = null, epochOf = epochId, thresholdOf = receiptsNeeded,
    qualified = false, deadlineMs = DKG_DEADLINE_MS, stepMs = DKG_PROPOSER_STEP_MS, now = () => Date.now() } = {}) {
    this.round = round;
    // A ROUND COMMITTEE'S KEY FORMS AMONG ITS QUALIFIED SET (kanban #4051): on for the round's claim key, off for a federation's reserve key
    this.qualified = qualified;
    this.deadlineMs = deadlineMs;
    this.stepMs = stepMs;
    this.now = now;
    this.started = new Map();             // epoch hex -> when this node first ran it (ms)
    this.atDeadline = new Map();          // epoch hex -> the dealers (hex) whose dealing this node held at its deadline
    // WHICH EPOCH A COMMITTEE IS: a round's by default; a federation's reserve key names its own (reserveEpochId)
    this.epochOf = epochOf;
    // ITS THRESHOLD: a round committee's by default; a federation's reserve key its guardian seats' own (guardianThreshold, kanban #397)
    this.thresholdOf = thresholdOf;
    this.curve = curve;
    this.random = random;
    this.peers = peers;
    this.fetcher = fetcher;
    this.openedKept = new Map();          // epoch:contribution bytes -> openMyContribution's answer (finish)
    // THE COMBINE AND THE SIGNED AGREEMENT, KEPT BY THE CONTRIBUTIONS THEY ARE MADE OF (kanban #786, profiled 2026-10-29 18:3xZ on two
    // test host seats: finish took 14-20 % of a seat's CPU - while a committee waits for its agreements, finish is asked every second and
    // combined the same contributions again (their proofs checked, the shares summed), and each peer's GET /dkg-agreement signed the same
    // set again); a different stored set makes them anew
    this.combinedKept = new Map();        // epoch + the stored contributions -> combineShares' answer
    this.agreementKept = new Map();       // epoch + the stored contributions -> { ok, bytes } signed
    // A PEER'S SIGNED AGREEMENT, CHECKED ONCE (kanban #786, profiled 2026-10-29 20:25Z on test host seat 1: agreementHolds took 6.5 % - each
    // second's finish verified every peer's same signature again): a signature check is a function of its bytes alone
    this.verifiedKept = new Map();        // signature:digest:key hex -> true / false
    // WHICH PEERS ARE DONE FOR AN EPOCH (kanban #791, measured 2026-10-30 01:3xZ on second-host seat 3: 25,000 /dkg requests served and
    // 39,000 sent a minute - a committee one member never deals to is run every second until its entry closes, up to 5,878 runs a
    // key, and every run posted this node's contribution to each peer again and fetched each peer's again): a peer that took this
    // node's contribution is not told again, a peer whose contribution this node holds is not asked again
    this.peersDone = new Map();           // epoch hex -> { told: Set of peer urls, got: Set of peer urls, peers: the committee's peer urls }
    this.pullsNow = new Map();            // epoch hex -> the pull a post started and has not finished (kanban #3852)
  }

  get canDeal() { return !!(this.curve && this.random && this.round.identity); }

  /** Which epoch a committee is, and this node's place in it. */
  epochFor(signerNodes) {
    let id;
    try { id = this.epochOf(signerNodes); }
    catch (e) { return { ok: false, why: e.message }; }
    const mine = this.round.pubkey;
    if (!signerNodes.some((k) => same(k, mine)))
      return { ok: false, why: 'this node is not on that committee, so it makes no key with it' };
    return { ok: true, epochId: id };
  }

  /**
   * THIS SIGNER NODE'S OWN DEAL, MADE ONCE PER EPOCH AND NEVER AGAIN.
   *
   * A restart must serve the SAME contribution to a peer that has already seen
   * it. Re-dealing would publish a second polynomial under a second id, and
   * the signer nodes that combined the first would be holding shares of a key nobody
   * else has - so the bytes are stored and handed back, and the secret behind
   * them is gone the moment they are made.
   *
   * SIGNER NODES ARE SORTED, because the signer node numbers are the x of the polynomial and
   * every signer node must use the same ones. `epochId` sorts to make its hash; this
   * sorts for the same reason and it is the same order.
   */
  async deal(signerNodes, { needed: given = null } = {}) {
    if (!this.canDeal) return { ok: false, why: 'this node cannot make key material' };
    const where = this.epochFor(signerNodes);
    if (!where.ok) return where;

    const held = this.round.epoch(where.epochId);
    if (held && held.mine)
      return { ok: true, contribution: decodeContribution(held.mine), again: true };

    // THE COMMITTEE'S OWN THRESHOLD (M3.3-28): 2 of 2, 5 of 7 - the rule the
    // stake follows (`receiptsNeeded`). One `needed` of 5 for every committee
    // this daemon was ever on refused a two-signer-node one outright - "a threshold of
    // 5 cannot be dealt to 2 signer nodes" - and its round's pool had no key at all.
    // OR THE ROUND'S OWN, when the caller names it (kanban #675, measured 2026-10-26 07:4xZ: a round naming 5 or 6 nodes for 7 slots got
    // "no key after 158 runs - no committee threshold for 6 slots", so no claim key and no entry): the threshold of its committee's
    // slots, which every signer node reads the same off the contract
    let needed = given;
    if (!(Number.isInteger(needed) && needed > 0)) {
      try { needed = this.thresholdOf(signerNodes.length); }
      catch (e) { return { ok: false, why: e.message }; }
    }
    if (needed > signerNodes.length) return { ok: false, why: `a threshold of ${needed} cannot be dealt to ${signerNodes.length} signer nodes` };

    const order = [...signerNodes].sort((a, b) => (toHex(a) < toHex(b) ? -1 : toHex(a) > toHex(b) ? 1 : 0));
    // A SECRET BELOW THE ORDER, or it is not a scalar of the group. The same
    // rule `stakeFor` follows, and the answer is another one rather than this
    // one reduced.
    let secret = this.random(32);
    for (let tries = 0; scalarFrom32(secret) >= FIELD || scalarFrom32(secret) === 0n; tries++) {
      if (tries > 8) return { ok: false, why: 'this randomness never produced a scalar of the group' };
      secret = this.random(32);
    }
    const ephemeralSecret = this.random(32);
    const dealt = await dealContribution({
      secret, signerNodes: order, epochId: where.epochId, from: this.round.pubkey,
      ephemeralSecret, ephemeralPubkey: this.curve.pointX(ephemeralSecret),
      coefficients: Array.from({ length: needed - 1 },
        () => scalarFrom32(this.random(32)) % FIELD),
      needed, curve: this.curve,
    });
    if (!dealt.ok) return dealt;

    this.round.putEpoch({ epochId: where.epochId, signerNodes: order, mine: encodeContribution(dealt.contribution) });
    // AND THIS SIGNER NODE ACCEPTS ITS OWN, so the combine below sees the whole
    // committee rather than everybody except itself.
    await this.take(encodeContribution(dealt.contribution));
    return { ok: true, contribution: dealt.contribution };
  }

  /**
   * TAKE SOMEBODY ELSE'S DEAL - AND OPEN THE ONE ENVELOPE ADDRESSED HERE.
   *
   * A contribution this signer node cannot open is not stored. That is the whole of
   * letter 29 in the committee's own key: a signer node that cut two polynomials
   * hands somebody a share that is not on the commitments it published, and
   * THAT signer node refuses it now, at the deal, rather than at a settlement months
   * later when there is nothing to be done.
   */
  async accept(bytes) {
    // THE POST /dkg DOOR (kanban #3852): checked as take() checks it, but not stored - unless held already, byte for byte
    return this.take(bytes, { pushed: true });
  }

  /** Whether a run of this Dkg named the peers of an epoch (hex), whom a post for it makes this node ask (kanban #3852). */
  asksFor(epochHex) { const d = this.peersDone.get(epochHex); return !!(d && d.peers); }

  /** Check, open and (unless `pushed`, kanban #3852) store a contribution: this node's own, or one fetched from its dealer. */
  async take(bytes, { pushed = false } = {}) {
    let c;
    try { c = decodeContribution(bytes); }
    catch (e) { return { ok: false, why: 'that is not a contribution: ' + e.message }; }

    // ONE THIS NODE HOLDS ALREADY, byte for byte, is not proven and opened again: every run of a peer posts
    // its contribution anew, and checking it each time was a third of a seat's processor at grid density
    const had = this.round.contributionsOf(c.epochId).find((r) => Buffer.compare(Buffer.from(r.bytes), Buffer.from(bytes)) === 0);
    if (had) return { ok: true, fresh: false, from: c.from };

    const shaped = acceptContribution(c, { curve: this.curve });
    if (!shaped.ok) return shaped;

    const held = this.round.epoch(c.epochId);
    if (!held)
      return { ok: false, why: 'this node knows no such epoch, so it is not making that key' };
    if (!held.signerNodes.some((k) => same(k, c.from)))
      return { ok: false, why: 'that contribution was dealt by somebody who is not on this committee' };

    const mine = await openMyContribution(c, {
      pubkey: this.round.pubkey, secret: this.round.identity.secret, curve: this.curve,
    });
    if (!mine.ok) return mine;
    // kanban #3852: a posted one is not kept in the dealer's name - this node fetches the dealer's own from the committee's peers
    if (pushed) {
      const id = toHex(c.epochId);
      const done = this.peersDone.get(id);
      if (done && done.peers) {
        let pulling = this.pullsNow.get(id);
        if (!pulling) {
          pulling = this.pull(id, done.peers, done).finally(() => this.pullsNow.delete(id));
          this.pullsNow.set(id, pulling);
        }
        await pulling;
        const now = this.round.contributionsOf(c.epochId).find((r) => Buffer.compare(Buffer.from(r.bytes), Buffer.from(bytes)) === 0);
        if (now) return { ok: true, fresh: false, from: c.from };
      }
      return { ok: false, asksDealer: true, from: c.from, why: DKG_ASKS_DEALER };
    }

    const fresh = this.round.rememberContribution({
      epochId: c.epochId, dealer: c.from, bytes: encodeContribution(c),
    });
    return { ok: true, fresh, signerNode: mine.signerNode, from: c.from };
  }

  /**
   * WHEN EVERY SIGNER NODE HAS DEALT, COMBINE - AND THE SHARE IS WRITTEN ONCE.
   *
   * A combine over a subset is a key that subset chose, so this refuses until
   * the whole committee has contributed. `combineShares` says so itself; this
   * is where the answer is kept.
   */
  /** The key of what an epoch's stored contributions make (combinedKept, agreementKept): the epoch and each contribution's bytes. */
  keptKeyOf(epochIdBytes, stored) {
    return `${toHex(epochIdBytes)}:${stored.map((r) => Buffer.from(r.bytes).toString('base64')).join(',')}`;
  }

  /** A kept answer, the oldest dropped past `cap` (256). */
  static keep(map, k, v, cap = 256) { map.set(k, v); if (map.size > cap) map.delete(map.keys().next().value); return v; }

  async finish(signerNodes, peers = this.peers) {
    const where = this.epochFor(signerNodes);
    if (!where.ok) return where;
    const held = this.round.epoch(where.epochId);
    if (!held) return { ok: false, why: 'this node has dealt nothing for that committee' };
    if (held.share)
      return {
        ok: true, already: true, signerNode: held.signerNodeNo,
        groupPublicKey: held.groupPubkey, negated: held.negated,
      };
    if (this.qualifiedEpoch(where.epochId, held)) return this.finishQualified(where.epochId, held, peers);

    const stored = this.round.contributionsOf(where.epochId);
    const contributions = stored.map((r) => decodeContribution(r.bytes));
    if (contributions.length !== held.signerNodes.length)
      return {
        ok: false, have: contributions.length, of: held.signerNodes.length,
        why: `${contributions.length} of the committee's ${held.signerNodes.length} signer nodes have `
          + 'contributed, and a key a subset chose is a key that subset can steer',
      };

    // EACH CONTRIBUTION OPENED ONCE: a finish that waits for the committee's agreements is asked again every
    // second, and opening every contribution again each time was most of a seat's processor at grid density. Kept by the
    // contribution's own bytes, so a different contribution is opened as before.
    const opened = [];
    for (const [i, c] of contributions.entries()) {
      const k = `${toHex(where.epochId)}:${Buffer.from(stored[i].bytes).toString('base64')}`;
      let one = this.openedKept.get(k);
      if (!one) {
        one = await openMyContribution(c, {
          pubkey: this.round.pubkey, secret: this.round.identity.secret, curve: this.curve,
        });
        if (one.ok) { this.openedKept.set(k, one); if (this.openedKept.size > 4096) this.openedKept.delete(this.openedKept.keys().next().value); }
      }
      if (!one.ok) return { ok: false, why: `a stored contribution no longer opens: ${one.why}` };
      opened.push(one);
    }

    const kk = this.keptKeyOf(where.epochId, stored);
    const combined = this.combinedKept.get(kk) || combineShares({
      opened, signerNodes: held.signerNodes, contributions, curve: this.curve,
    });
    if (!combined.ok) return combined;
    Dkg.keep(this.combinedKept, kk, combined);

    // AND EVERY SIGNER NODE COMBINED THE SAME SET, or this one keeps nothing.
    // Measured without it: a dealer sent two valid contributions to two halves
    // of a 5-of-7 committee and the honest signer nodes finished on two keys and two
    // pool addresses. Each signer node signs the set it holds; a share is written only
    // when every signer node of the committee has signed the same one.
    const own = this.agreementBytes(where.epochId);
    if (!own.ok) return own;
    const statements = [splitSignedAgreement(own.bytes)];
    // THE SAME PEERS THE CONTRIBUTIONS CAME FROM. Measured: a run handed the
    // committee's census peers exchanged both contributions and then asked
    // nobody for their agreement - "1 of the committee's 2 signer nodes have said which
    // contributions they combined" - because this read the daemon-wide list.
    // each peer asked side by side and bounded (kanban #2541)
    const answers = await Promise.allSettled(peers.map((peer) =>
      askPeer(this.fetcher, `${peer.replace(/\/+$/, '')}/dkg-agreement?epoch=${toHex(where.epochId)}`)));
    for (const a of answers) {
      try {
        if (a.status !== 'fulfilled' || !a.value.ok) continue;
        statements.push(splitSignedAgreement(a.value.bytes));
      } catch { /* a signer node that does not answer is waited for, by name */ }
    }
    const agreed = agreementHolds({
      epochId: where.epochId, signerNodes: held.signerNodes, statements,
      verify: (sig, digest, key) => {
        const k = `${toHex(sig)}:${toHex(digest)}:${toHex(key)}`;
        const was = this.verifiedKept.get(k);
        return was !== undefined ? was : Dkg.keep(this.verifiedKept, k, schnorr.verify(sig, digest, key), 4096);
      },
    });
    if (!agreed.ok) return { ok: false, why: agreed.why, agreeing: statements.length };   // kanban #4054: progress for runAgainIn

    this.round.putEpoch({
      epochId: where.epochId, signerNodes: held.signerNodes,
      share: scalarTo32(combined.share), signerNodeNo: combined.signerNode,
      groupPubkey: combined.groupPublicKey, negated: combined.negated,
    });
    return {
      ok: true, signerNode: combined.signerNode,
      groupPublicKey: combined.groupPublicKey, negated: combined.negated,
    };
  }

  /**
   * WHICH CONTRIBUTIONS THIS SIGNER NODE COMBINED FOR AN EPOCH, SIGNED BY ITS OWN KEY.
   * Only once it holds one from every signer node: before that it has combined nothing
   * and says so rather than signing a partial set.
   */
  agreementBytes(epochIdBytes) {
    const held = this.round.epoch(epochIdBytes);
    if (!held) return { ok: false, why: 'this node has dealt nothing for that committee' };
    // kanban #4051: the one set this node signed for the epoch; the whole committee's, signed on the ask, only before its deadline
    if (this.qualifiedEpoch(epochIdBytes, held)) {
      const kept = this.round.dkgSignedSet(epochIdBytes);
      if (kept) return { ok: true, bytes: kept };
      // kanban #4054: past its deadline this node signs no set on an ask, so the answer needs no read of the contributions
      if (this.pastDeadline(toHex(epochIdBytes))) return { ok: false, why: 'this node has signed no set for its key yet, and its DKG deadline has passed' };
      const all = this.round.contributionsOf(epochIdBytes);
      if (all.length === held.signerNodes.length && !this.pastDeadline(toHex(epochIdBytes)))
        return { ok: true, bytes: this.signSet(epochIdBytes, all.map((r) => decodeContribution(r.bytes))) };
      return { ok: false, why: `this node holds ${all.length} of the committee's ${held.signerNodes.length} contributions and has signed no set for its key yet` };
    }
    const stored = this.round.contributionsOf(epochIdBytes);
    if (stored.length !== held.signerNodes.length)
      return { ok: false, why: `this node holds ${stored.length} of the committee's ${held.signerNodes.length} contributions and has combined nothing yet` };
    const kk = this.keptKeyOf(epochIdBytes, stored);
    const was = this.agreementKept.get(kk);
    if (was) return was;
    const agreement = {
      epochId: epochIdBytes, signerNode: this.round.pubkey,
      held: contributionSetOf(stored.map((r) => decodeContribution(r.bytes))),
    };
    const body = encodeAgreement(agreement);
    const signature = schnorr.sign(agreementId(agreement), this.round.identity.secret);
    const bytes = new Uint8Array(body.length + signature.length);
    bytes.set(body, 0); bytes.set(signature, body.length);
    return Dkg.keep(this.agreementKept, kk, { ok: true, bytes });
  }

  /**
   * EVERY SIGNER NODE'S PUBLIC SHARE OF THE COMMITTEE'S KEY, from the commitments this
   * signer node stored - public data every signer node holds - so a payout can check one
   * signer's share against what that signer must have. Y_j is the sum, over
   * every dealer's polynomial, of A_k * j^k; negated with the key when the key
   * came out odd, as the secret shares were.
   */
  publicSharesFor(signerNodes) {
    const where = this.epochFor(signerNodes);
    if (!where.ok) return where;
    const held = this.round.epoch(where.epochId);
    if (!held || !held.share) return { ok: false, why: 'this node holds no share of that committee\'s key yet' };
    // ONLY THE QUALIFIED SET'S DEALINGS make the key (kanban #4051): a left-out member's dealing, held or not, is in no share
    const q = this.qualifiedDealers(where.epochId, held);
    const contributions = this.round.contributionsOf(where.epochId).map((r) => decodeContribution(r.bytes))
      .filter((c) => !q || q.has(toHex(c.from)));
    const shares = new Map();
    for (let j = 1; j <= held.signerNodes.length; j++) {
      const terms = [];
      for (const c of contributions) {
        let x = 1n;
        for (const A of c.commitments) { terms.push({ point: A, coefficient: x }); x = (x * BigInt(j)) % FIELD; }
      }
      let P = this.curve.combinePoints(terms);
      if (held.negated) P = this.curve.combinePoints([{ point: P, coefficient: FIELD - 1n }]);
      shares.set(String(j), P);
    }
    return { ok: true, shares };
  }

  /** Whether an epoch's key forms among its qualified set (kanban #4051): a round committee's, on a `qualified` Dkg, threshold over half. */
  qualifiedEpoch(epochIdBytes, held) {
    if (!this.qualified || !held || !held.mine) return false;
    try { if (toHex(this.epochOf(held.signerNodes)) !== toHex(epochIdBytes)) return false; } catch { return false; }
    let t;
    try { t = decodeContribution(held.mine).commitments.length; } catch { return false; }
    // TWO SETS CAN NEVER BOTH GATHER t SIGNATURES only when t is over half of S: each seat signs one set
    return 2 * t > held.signerNodes.length;
  }

  pastDeadline(idHex) {
    const at = this.started.get(idHex);
    return at !== undefined && this.now() >= at + this.deadlineMs;
  }

  /** The dealers (hex) of the set this node signed for a qualified epoch, or null (no set, or not such an epoch). */
  qualifiedDealers(epochIdBytes, held = this.round.epoch(epochIdBytes)) {
    if (!this.qualifiedEpoch(epochIdBytes, held)) return null;
    const kept = this.round.dkgSignedSet(epochIdBytes);
    if (!kept) return null;
    try { return new Set(splitSignedAgreement(kept).agreement.held.map((h) => toHex(h.dealer))); } catch { return null; }
  }

  /**
   * WHO MADE THE KEY THIS NODE HOLDS (kanban #4051): `qualified` the members of Q, `leftOut` the seated members outside it - they hold no share
   * of the claim key and earn no settlement share of the round's fee. null while this node holds no share, or for a key every member made.
   */
  qualifiedFor(signerNodes) {
    const where = this.epochFor(signerNodes);
    if (!where.ok) return null;
    const held = this.round.epoch(where.epochId);
    if (!held || !held.share) return null;
    const q = this.qualifiedDealers(where.epochId, held);
    if (!q) return null;
    const leftOut = held.signerNodes.filter((k) => !q.has(toHex(k)));
    if (!leftOut.length) return null;
    return { qualified: held.signerNodes.filter((k) => q.has(toHex(k))), leftOut };
  }

  /** Sign `contributions`' set as THE set of an epoch, once: the set kept first is answered (kanban #4051). */
  signSet(epochIdBytes, contributions) {
    const agreement = { epochId: epochIdBytes, signerNode: this.round.pubkey, held: contributionSetOf(contributions) };
    const body = encodeAgreement(agreement);
    const signature = schnorr.sign(agreementId(agreement), this.round.identity.secret);
    const bytes = new Uint8Array(body.length + signature.length);
    bytes.set(body, 0); bytes.set(signature, body.length);
    return this.round.keepDkgSignedSet(epochIdBytes, bytes);
  }

  /**
   * THIS NODE'S SHARE CONFIRMATION (kanban #4051): the set of dealings it holds - each opened to its own share when it was taken - signed under
   * the confirmation tag, which is never counted as a signed set. Only once its own dealing is among them.
   */
  confirmationBytes(epochIdBytes) {
    const held = this.round.epoch(epochIdBytes);
    if (!held || !held.mine) return { ok: false, why: 'this node has dealt nothing for that committee' };
    const stored = this.round.contributionsOf(epochIdBytes);
    if (!stored.some((r) => same(r.dealer, this.round.pubkey))) return { ok: false, why: 'this node holds not even its own dealing' };
    const kk = `confirm:${this.keptKeyOf(epochIdBytes, stored)}`;
    const was = this.agreementKept.get(kk);
    if (was) return was;
    const agreement = { epochId: epochIdBytes, signerNode: this.round.pubkey, held: contributionSetOf(stored.map((r) => decodeContribution(r.bytes))) };
    const body = encodeAgreement(agreement);
    const signature = schnorr.sign(confirmationId(agreement), this.round.identity.secret);
    const bytes = new Uint8Array(body.length + signature.length);
    bytes.set(body, 0); bytes.set(signature, body.length);
    return Dkg.keep(this.agreementKept, kk, { ok: true, bytes });
  }

  verifyKept(sig, digest, key) {
    const k = `${toHex(sig)}:${toHex(digest)}:${toHex(key)}`;
    const was = this.verifiedKept.get(k);
    if (was !== undefined) return was;
    let good = false;
    try { good = schnorr.verify(sig, digest, key); } catch { good = false; }
    return Dkg.keep(this.verifiedKept, k, good, 4096);
  }

  /**
   * FINISH AMONG THE QUALIFIED SET (kanban #4051, ruling #4050 comment 12366).
   *
   * Before this node's deadline: holding every member's dealing, it signs the whole committee's set (as before, so a committee where all
   * dealt forms the same key, and seats on the old code still finish with it). From its deadline: the members whose dealing it held then,
   * by rank (the committee's sorted order), are the proposers - the k-th one's turn comes k * stepMs after the deadline. In its turn a
   * proposer signs Q: the members whose dealing it holds and whose share confirmation covers all of Q; a seat countersigns the set of the
   * lowest-ranked proposer whose turn has come if it holds every dealing of that set with the same id and is in it. Each seat signs one set
   * per epoch. A share is kept once t members of the set signed it - and two sets can never both reach t, as t is over half of S.
   */
  async finishQualified(epochIdBytes, held, peers) {
    const id = toHex(epochIdBytes);
    const now = this.now();
    if (!this.started.has(id)) Dkg.keep(this.started, id, now, 4096);
    const start = this.started.get(id);
    const past = now >= start + this.deadlineMs;
    const S = held.signerNodes;
    const n = S.length;
    const t = decodeContribution(held.mine).commitments.length;
    const meHex = toHex(this.round.pubkey);
    const members = new Set(S.map(toHex));
    const stored = this.round.contributionsOf(epochIdBytes);
    const decoded = stored.map((r) => decodeContribution(r.bytes));
    const idOf = new Map(decoded.map((c) => [toHex(c.from), toHex(contributionId(c))]));
    if (past && !this.atDeadline.has(id)) Dkg.keep(this.atDeadline, id, new Set(idOf.keys()), 4096);

    let signed = this.round.dkgSignedSet(epochIdBytes);
    if (!signed && stored.length === n && !past) signed = this.signSet(epochIdBytes, decoded);

    // EVERY MEMBER'S SIGNED SET: this node's and each peer's, asked side by side and bounded (kanban #2541)
    const sets = new Map();               // signer hex -> { key, held }
    const takeSet = (st) => {
      const a = st && st.agreement;
      if (!a || !same(a.epochId, epochIdBytes) || !members.has(toHex(a.signerNode))) return;
      if (!this.verifyKept(st.signature, agreementId(a), a.signerNode)) return;
      sets.set(toHex(a.signerNode), { key: setKeyOf(a.held), held: a.held });
      return true;
    };
    if (signed) takeSet(splitSignedAgreement(signed));
    const ask = (q, to = peers) => Promise.allSettled(to.map((peer) =>
      askPeer(this.fetcher, `${peer.replace(/\/+$/, '')}/dkg-agreement?epoch=${id}${q}`)));
    // A PEER'S SIGNED SET IS ASKED FOR ONCE (kanban #4054): a seat signs one set per epoch and keeps it, so the set a peer answered and that
    // verified is the one it will answer again; each run took it again from every peer, one ask per peer a second for as long as the key
    // waited. The answers kept here are read as if asked; only the peers that have not answered with one are asked.
    const done = this.peersDone.get(id) || Dkg.keep(this.peersDone, id, { told: new Set(), got: new Set() }, 4096);
    if (!done.sets) done.sets = new Map();   // peer url -> the signed set bytes it answered
    for (const bytes of done.sets.values()) takeSet(splitSignedAgreement(bytes));
    const toAsk = peers.filter((peer) => !done.sets.has(peer));
    for (const [i, a] of (await ask('', toAsk)).entries()) {
      try { if (a.status === 'fulfilled' && a.value.ok && takeSet(splitSignedAgreement(a.value.bytes))) done.sets.set(toAsk[i], a.value.bytes); } catch { /* waited for, by name */ }
    }

    // A SET THIS NODE MAY SIGN: S members only, at least t, itself among them, every dealing held with the same id, one degree for all
    const signable = (heldSet) => {
      const dealers = heldSet.map((h) => toHex(h.dealer));
      if (dealers.length < t || !dealers.includes(meHex) || dealers.some((d) => !members.has(d))) return false;
      if (heldSet.some((h) => idOf.get(toHex(h.dealer)) !== toHex(h.id))) return false;
      return decoded.filter((c) => dealers.includes(toHex(c.from))).every((c) => c.commitments.length === t);
    };
    let turnInMs = null;
    if (!signed && past) {
      const snap = this.atDeadline.get(id);
      const order = S.map(toHex).filter((h) => snap.has(h));
      const turnsPassed = Math.floor((now - start - this.deadlineMs) / this.stepMs);
      for (const [k, who] of order.entries()) {
        if (k > turnsPassed) { turnInMs = start + this.deadlineMs + k * this.stepMs - now; break; }
        if (who === meHex) {
          const q = await this.proposeQ(epochIdBytes, { order, idOf, decoded, sets, t, ask });
          if (q) { signed = this.signSet(epochIdBytes, decoded.filter((c) => q.includes(toHex(c.from)))); takeSet(splitSignedAgreement(signed)); }
          break;
        }
        const said = sets.get(who);
        if (!said) continue;              // a proposer that said nothing: the next one's turn comes
        if (signable(said.held)) { signed = this.signSet(epochIdBytes, decoded.filter((c) => said.held.some((h) => same(h.dealer, c.from)))); takeSet(splitSignedAgreement(signed)); }
        break;                            // a lower-ranked proposal this node cannot sign: it signs no other
      }
    }

    if (!signed) {
      const nextInMs = past ? (turnInMs === null ? this.stepMs : turnInMs) : start + this.deadlineMs - now;
      return { ok: false, have: stored.length, of: n, nextInMs,
        why: past ? `${stored.length} of the committee's ${n} signer nodes have contributed and no qualified set this node can sign was proposed yet`
          : `${stored.length} of the committee's ${n} signer nodes have contributed; this node waits for the rest until its DKG deadline` };
    }

    const mineSet = splitSignedAgreement(signed).agreement.held;
    const key = setKeyOf(mineSet);
    const q = new Set(mineSet.map((h) => toHex(h.dealer)));
    const agreeing = [...sets.entries()].filter(([who, x]) => x.key === key && q.has(who)).length;
    if (agreeing < t) {
      // THE SAME WORDS AS THE WHOLE COMMITTEE'S CHECK when two members hold two deals of one dealer (dkg-equivocation.test.js)
      const mine = new Map(mineSet.map((h) => [toHex(h.dealer), toHex(h.id)]));
      const differ = new Set();
      for (const x of sets.values()) for (const h of x.held) { const m = mine.get(toHex(h.dealer)); if (m !== undefined && m !== toHex(h.id)) differ.add(toHex(h.dealer).slice(0, 16)); }
      if (differ.size)
        return { ok: false, why: `the signer nodes hold different contribution sets - they differ on the deal of ${[...differ].join(', ')}: `
          + 'a dealer sent different contributions to different signer nodes, and combining would split the committee onto different keys' };
      return { ok: false, have: stored.length, of: n, agreeing,   // kanban #4054: the count runAgainIn backs off on
        why: `${agreeing} of the ${q.size} members of the qualified set have signed it, and ${t} must before a share is kept` };
    }

    const qContributions = decoded.filter((c) => q.has(toHex(c.from)));
    const qStored = stored.filter((r) => q.has(toHex(r.dealer)));
    const opened = [];
    for (const [i, c] of qContributions.entries()) {
      const k = `${id}:${Buffer.from(qStored[i].bytes).toString('base64')}`;
      let one = this.openedKept.get(k);
      if (!one) {
        one = await openMyContribution(c, { pubkey: this.round.pubkey, secret: this.round.identity.secret, curve: this.curve });
        if (one.ok) Dkg.keep(this.openedKept, k, one, 4096);
      }
      if (!one.ok) return { ok: false, why: `a stored contribution no longer opens: ${one.why}` };
      opened.push(one);
    }
    const combined = combineShares({ opened, signerNodes: S.filter((k) => q.has(toHex(k))), contributions: qContributions, curve: this.curve });
    if (!combined.ok) return combined;
    this.round.putEpoch({
      epochId: epochIdBytes, signerNodes: S,
      share: scalarTo32(combined.share), signerNodeNo: combined.signerNode,
      groupPubkey: combined.groupPublicKey, negated: combined.negated,
    });
    if (q.size < n) console.log(`[claim-key] ${id.slice(0, 16)}: the key formed among ${q.size} of the committee's ${n} (threshold ${t}); left out: `
      + S.filter((k) => !q.has(toHex(k))).map((k) => toHex(k).slice(0, 16)).join(', '));
    return { ok: true, signerNode: combined.signerNode, groupPublicKey: combined.groupPublicKey, negated: combined.negated, qualified: q.size, of: n };
  }

  /**
   * THE PROPOSER'S Q (kanban #4051): the members whose dealing it held at its deadline, less every member whose share confirmation - its signed
   * set or its confirmation - does not cover all of Q, until nothing changes. null when that leaves fewer than t or not this node.
   */
  async proposeQ(epochIdBytes, { order, idOf, decoded, sets, t, ask }) {
    const meHex = toHex(this.round.pubkey);
    const covers = new Map();             // member hex -> Map(dealer hex -> contribution id hex) it confirmed
    covers.set(meHex, idOf);
    for (const [who, x] of sets) covers.set(who, new Map(x.held.map((h) => [toHex(h.dealer), toHex(h.id)])));
    for (const a of await ask('&kind=confirm')) {
      try {
        if (a.status !== 'fulfilled' || !a.value.ok) continue;
        const st = splitSignedAgreement(a.value.bytes);
        const c = st.agreement;
        const who = toHex(c.signerNode);
        if (!same(c.epochId, epochIdBytes) || who === meHex || !order.includes(who)) continue;
        // a confirmation, or a seat on the old code's agreement over the whole committee
        if (!this.verifyKept(st.signature, confirmationId(c), c.signerNode) && !this.verifyKept(st.signature, agreementId(c), c.signerNode)) continue;
        const m = new Map(c.held.map((h) => [toHex(h.dealer), toHex(h.id)]));
        const had = covers.get(who);
        if (!had || m.size > had.size) covers.set(who, m);
      } catch { /* a member that does not answer is left out */ }
    }
    let q = order.filter((h) => idOf.has(h));
    for (let changed = true; changed;) {
      changed = false;
      const keep = q.filter((m) => { const c = covers.get(m); return !!c && q.every((d) => c.get(d) === idOf.get(d)); });
      if (keep.length !== q.length) { q = keep; changed = true; }
    }
    if (q.length < t || !q.includes(meHex)) return null;
    if (decoded.filter((c) => q.includes(toHex(c.from))).some((c) => c.commitments.length !== t)) return null;
    return q;
  }

  /**
   * WHAT THIS SIGNER NODE HOLDS, in the shape `PoolSigning` already takes.
   *
   * `{ id, share }` is what a signer node was HANDED before this letter, by whoever
   * started it. It is what the signer node MADE now, and nothing else about the
   * signing changes - which is the point: item 17's two rounds, item 13's
   * pool output and item 10's arithmetic all carry on, over key material
   * nobody dealt.
   */
  signerNodeFor(signerNodes) {
    const where = this.epochFor(signerNodes);
    if (!where.ok) return where;
    const held = this.round.epoch(where.epochId);
    if (!held || !held.share)
      return { ok: false, why: 'this node has no share of that committee\'s key yet' };
    return {
      ok: true,
      signerNode: { id: held.signerNodeNo, share: scalarFrom32(held.share) },
      pool: { groupPublicKey: held.groupPubkey },
    };
  }

  /** One ask of one peer, and a refusal is an answer rather than a throw. */
  async tell(url, bytes) {
    try {
      const r = await askPeer(this.fetcher, url, { method: 'POST', body: bytes });   // bounded (kanban #2541)
      // kanban #3852: a peer that will ask this node for its contribution has been told (202; a 409 saying so from a peer that maps every refusal to 409)
      if (!r.ok && r.text().trim().startsWith(DKG_ASKS_DEALER)) return { ok: true };
      if (!r.ok) return { ok: false, why: `${r.status} ${r.text().trim()}` };
      return { ok: true };
    } catch (e) { return { ok: false, why: e.message }; }
  }

  /**
   * ASK EACH PEER NOT YET HEARD FROM FOR ITS OWN CONTRIBUTION: fetched side by side and bounded (kanban #2541), each answer then taken
   * in turn. What a committee peer's GET /dkg serves is the one way a contribution of another dealer is stored (kanban #3852).
   */
  async pull(id, peers, done) {
    const got = []; const refused = [];
    const toAsk = peers.filter((peer) => !done.got.has(peer));
    const fetched = await Promise.allSettled(toAsk.map((peer) => askPeer(this.fetcher, `${peer.replace(/\/+$/, '')}/dkg?epoch=${id}`)));
    for (const [i, a] of fetched.entries()) {
      const peer = toAsk[i];
      try {
        if (a.status !== 'fulfilled') throw a.reason;
        const r = a.value;
        if (!r.ok) { refused.push(`${peer}: ${r.status} ${r.text().trim()}`); continue; }
        const took = await this.take(r.bytes);    // fetched from the peer's own GET /dkg: kept (kanban #3852)
        if (took.ok) { got.push(peer); done.got.add(peer); } else refused.push(`${peer}: ${took.why}`);
      } catch (e) { refused.push(`${peer}: ${e.message}`); }
    }
    return { got, refused };
  }

  /**
   * DEAL, TELL EVERYBODY, AND ASK FOR THEIRS.
   *
   * Both directions, because a signer node that only pushed would depend on every
   * peer being up at the moment it dealt, and a signer node that only pulled would
   * never start. Running it twice is harmless: the deal is made once and the
   * contributions are keyed by dealer.
   */
  async run(signerNodes, peers = this.peers, opts = {}) {
    const dealt = await this.deal(signerNodes, opts);
    if (!dealt.ok) return dealt;
    const bytes = encodeContribution(dealt.contribution);
    const id = toHex(dealt.contribution.epochId);
    if (!this.started.has(id)) Dkg.keep(this.started, id, this.now(), 4096);   // the DKG deadline counts from here (kanban #4051)

    // THE PEERS OF THIS COMMITTEE, when the caller names them: a daemon on many
    // rounds has one committee per round, read from each round's own census.
    const done = this.peersDone.get(id) || Dkg.keep(this.peersDone, id, { told: new Set(), got: new Set() }, 4096);
    done.peers = peers;                   // whom a post for this epoch makes this node ask (kanban #3852)
    const told = [];
    const refused = [];
    // every peer told side by side, so one that never answers holds nobody else up (kanban #2541)
    const toTell = peers.filter((peer) => !done.told.has(peer));
    const tellings = await Promise.all(toTell.map((peer) => this.tell(`${peer.replace(/\/+$/, '')}/dkg?epoch=${id}`, bytes)));
    for (const [i, said] of tellings.entries()) {
      const peer = toTell[i];
      if (said.ok) { told.push(peer); done.told.add(peer); } else refused.push(`${peer}: ${said.why}`);
    }

    // AND ASK FOR THEIRS. A peer serves its own contribution for an epoch, so
    // this fills in whatever did not arrive by being pushed.
    const pulled = await this.pull(id, peers, done);
    const got = pulled.got;
    refused.push(...pulled.refused);

    const finished = await this.finish(signerNodes, peers);
    // `told` / `got`: the peers that hold this node's contribution / whose contribution this node holds, all runs together;
    // `moved`: how many of them this run added
    return { ok: finished.ok, told: done.told.size, got: done.got.size, moved: told.length + got.length, refused, ...finished };
  }
}

/**
 * THE CENSUS KEY, ONE NODE'S SIDE (spec 5A.3B, kanban #972). Beside `Dkg` and sharing nothing of its store: a round's claim key runs as ever. One
 * node, one run: it deals once, takes others' deals, complains of a bad one, signs the CensusKeyRecord of the deals it holds, and keeps its shares
 * when holders of the threshold signed one record.
 *
 * `run` is { runId, networkId, epoch, censusHeight, holders, total, threshold, needed }, and for a reshare also { reshare: { dealers, oldThreshold, xs, oldCommitments, groupPublicKey } }:
 * `dealers` the old nodes of censusRunId's list as holders of the old key, all of whom must deal. `part` is this node's own, when it deals.
 * The caller keeps censusKeyWindow: deals in the first half, `statement` from the midpoint, on every valid deal held then.
 * These messages reach no route of the daemon yet.
 */
export class CensusDkg {
  constructor({ key, secret, run, curve, random, part = null }) {
    Object.assign(this, { key, secret, run, curve, random, part });
    this.me = run.holders.find((h) => h.key === toHex(key)) || null;
    this.dealers = run.reshare ? run.reshare.dealers : run.holders;
    this.deals = new Map();      // dealer hex -> { bytes, deal, shares }
    this.bad = new Map();        // dealer hex -> why
  }

  /** This node's deal, made once. A reshare deals its part of the key, a keygen a fresh secret. */
  async deal() {
    if (this.own) return { ok: true, bytes: this.own };
    const { runId, holders, needed, reshare } = this.run;
    if (reshare && this.part === null) return { ok: false, why: 'a reshare deals the node\'s part of the key, and none was given' };
    const scalar = () => { for (;;) { const v = scalarFrom32(this.random(32)); if (v > 0n && v < FIELD) return v; } };
    const made = await dealCensusKey({ holders, dealers: this.dealers, runId, from: this.key, needed, secret: scalarTo32(reshare ? this.part : scalar()),
      coefficients: Array.from({ length: needed - 1 }, scalar), ephemeralSecret: scalarTo32(scalar()), proofNonce: scalar(), curve: this.curve });
    if (!made.ok) return made;
    this.own = encodeCensusDeal(made.deal);
    return { ok: true, bytes: this.own };
  }

  /** Take a deal. Its envelopes are opened now; whether they lie on its polynomial is `check`'s, in one batch. */
  async accept(bytes) {
    let deal;
    try { deal = decodeCensusDeal(bytes); } catch (e) { return { ok: false, why: e.message }; }
    const who = toHex(deal.from);
    if (this.deals.has(who)) return { ok: Buffer.compare(Buffer.from(this.deals.get(who).bytes), Buffer.from(bytes)) === 0, why: 'that node dealt twice', from: who };
    const { runId, holders, needed } = this.run;
    const shaped = acceptCensusDeal(deal, { holders, dealers: this.dealers, runId, needed, curve: this.curve });
    if (!shaped.ok) { this.bad.set(who, shaped.why); return shaped; }
    const opened = this.me ? await openCensusDeal(deal, { ids: this.me.ids, secret: this.secret, curve: this.curve }) : { ok: true, shares: [] };
    this.deals.set(who, { bytes, deal, shares: opened.ok ? opened.shares : null, unopened: opened.ok ? null : opened.x });
    return { ok: true, from: who };
  }

  /** Check what is held in one batch. Answers the complaints to publish, one for each bad deal, and drops those deals. */
  check() {
    const complaints = [];
    const complain = (deal, x) => {
      complaints.push(makeCensusComplaint({ deal, x, secret: this.secret, nonce: scalarFrom32(this.random(32)) % FIELD, curve: this.curve }));
      this.bad.set(toHex(deal.from), `a bad share at x ${x}`);
      this.deals.delete(toHex(deal.from));
    };
    for (const held of [...this.deals.values()]) if (held.unopened) complain(held.deal, held.unopened);
    let checks = 0;
    if (this.me) {
      const seen = checkDealsBatched({ opened: [...this.deals.values()].map((h) => ({ deal: h.deal, shares: h.shares })), random: this.random, curve: this.curve });
      checks = seen.checks;
      for (const deal of seen.bad) {
        // the batch names the deal; a complaint has to name the x, so this node's shares of it are checked one by one
        const held = this.deals.get(toHex(deal.from));
        const wrong = held.shares.find((s) => !shareOpensTo({ signerNode: s.x, value: s.value }, { commitments: deal.commitments, curve: this.curve }).ok);
        complain(deal, wrong.x);
      }
    }
    const { reshare } = this.run;
    if (reshare && this.deals.size) {
      const idsOf = new Map(reshare.dealers.map((h) => [h.key, h.ids]));
      const parts = checkReshareDeals({ deals: [...this.deals.values()].map((h) => ({ deal: h.deal, ids: idsOf.get(toHex(h.deal.from)) })), xs: reshare.xs,
        oldCommitments: reshare.oldCommitments, groupPublicKey: reshare.groupPublicKey, random: this.random, curve: this.curve, complete: this.deals.size === reshare.dealers.length });
      if (!parts.ok) {
        for (const deal of parts.bad) { this.bad.set(toHex(deal.from), 'a reshare deal that is not its dealer\'s part'); this.deals.delete(toHex(deal.from)); }
        return { ok: false, complaints, checks, why: parts.why || 'a reshare deal is not its dealer\'s part: the run goes again without it' };
      }
    }
    return { ok: !complaints.length, complaints, checks };
  }

  /** A reshare's deal set is whole and its parts add up to the key, or this node signs nothing and keeps nothing of it. */
  reshareHolds() {
    const { reshare } = this.run;
    if (this.deals.size !== reshare.dealers.length) return { ok: false, why: `${this.deals.size} of the ${reshare.dealers.length} dealers of that reshare dealt: each part is a term over exactly that set, so the run fails` };
    const idsOf = new Map(reshare.dealers.map((h) => [h.key, h.ids]));
    const parts = checkReshareDeals({ deals: [...this.deals.values()].map((h) => ({ deal: h.deal, ids: idsOf.get(toHex(h.deal.from)) })), xs: reshare.xs, oldCommitments: reshare.oldCommitments,
      groupPublicKey: reshare.groupPublicKey, random: this.random, curve: this.curve });
    return parts.ok ? parts : { ok: false, why: parts.why || 'a reshare deal is not its dealer\'s part' };
  }

  /** A proven complaint from anyone drops the deal here too, so every honest node signs one set. */
  async hearComplaint(complaint) {
    const held = this.deals.get(toHex(complaint.dealer));
    if (!held) return { ok: false, why: 'this node holds no such deal' };
    const proven = await censusComplaintHolds({ complaint, deal: held.deal, holders: this.run.holders, curve: this.curve });
    if (proven.ok) { this.bad.set(toHex(complaint.dealer), proven.why); this.deals.delete(toHex(complaint.dealer)); }
    return proven;
  }

  /** The CensusKeyRecord of the deals this node holds, from public data: its transcript hash is the run and that set. Null with no deals. */
  record() {
    const { runId, networkId, epoch, censusHeight, total, threshold, reshare } = this.run;
    const deals = [...this.deals.values()].map((h) => h.deal);
    if (!deals.length) return null;
    const key = reshare ? { ok: true, groupPublicKey: reshare.groupPublicKey } : groupKeyOf(deals.map((d) => ({ commitments: [d.commitments[0]] })), this.curve);
    if (!key.ok) return null;
    return censusRecordOf({ networkId, epoch, censusHeight, runId, setId: censusSetId(deals), groupPublicKey: key.groupPublicKey, total, threshold });
  }

  /** This node's signature on that record. It says one record, once: a second is what names an equivocator. */
  statement() {
    if (this.said) return this.said;
    const record = this.record();
    if (!record) return null;
    const recordId = censusKeyRecordId(record);
    this.said = { node: this.key, recordId, signature: schnorr.sign(recordId, this.secret) };
    return this.said;
  }

  /** Keep the shares, once `statements` show holders of the threshold on the record of the deals this node holds. Absent nodes stop nothing, in a keygen. */
  finish(statements) {
    const { holders, threshold, reshare } = this.run;
    const agreed = censusRecordAgreed({ holders, threshold, statements: statements.filter(Boolean), verify: (sig, digest, key) => schnorr.verify(sig, digest, key) });
    if (!agreed.ok) return agreed;
    const held = [...this.deals.values()];
    const record = this.record();
    if (!record || toHex(censusKeyRecordId(record)) !== toHex(agreed.recordId)) return { ok: false, why: 'the agreed record is not the deals this node holds: fetch the rest from any holder' };
    if (reshare && held.length !== reshare.dealers.length) return { ok: false, why: `${held.length} of the ${reshare.dealers.length} dealers of that reshare dealt: each part is a term over exactly that set, so the run goes again without the absent` };
    const key = combineCensusKey({ opened: held.map((h) => ({ deal: h.deal, shares: h.shares })), holders: this.dealers, threshold: reshare ? reshare.oldThreshold : threshold, curve: this.curve });
    if (!key.ok) return key;
    if (reshare && toHex(key.groupPublicKey) !== toHex(reshare.groupPublicKey)) return { ok: false, why: 'the parts of that reshare do not add up to the key' };
    return { ...key, record, recordId: agreed.recordId, have: agreed.have, equivocated: agreed.equivocated };
  }
}
