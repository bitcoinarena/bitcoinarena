// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A MARKET IN THE PAGE (§0A.7a; 2026-10-07, decisions A and B of plan 777): the pick sheet's
// model, the pick handed to the seats, the outcome checked by the page itself, and the lines the lobby draws.
//
// - The sheet (#arena-pick in index.html) is drawn from `pickSheet`: one button per outcome, the stake, the 5% fee line and
//   the 0-5% donation line. Outcome labels and attestor keys come from the page's PINNED known-games list (`marketOf`),
//   never from a node; a market the page does not pin is read from its signed manifest (GET /game-manifest, checked to hash
//   to the round's game id) and staked on only after the second confirmation (§0A.6) - `needsConfirm`.
// - A pick plays no run: the page hands the entry and its locks to the seats itself (`submitPick`), no session opens, and
//   the join ends in state `picked` - Unity does not take it over.
// - The outcome is the seats' GET /outcome, but believed only once its attestation verifies against the attestors the page
//   pinned (`checkAttestation`, Ed25519 through WebCrypto); otherwise it is shown as unverified and nothing is concluded.
import { stakeOf, SERIES_LINE_BYTES_MAX } from './join.js';
import { reasonUpTo, lineUpTo } from './reread.js';   // kanban #3946, #4017
import { decodeManifest, encodeManifest, gameIdOf, isAttested, isScalar, isGameMarket, RESULT_TYPE } from '../../arena-protocol/src/manifest.js';
import { heldGame } from '../../arena-protocol/src/game-registry.js';
import { decodeValueAttestation, isValueAttestationBytes, valueAttestationBodyId, valueAttestationStands, scalarPayoutTable } from '../../arena-protocol/src/scalar.js';
import { gameMarketResolution } from '../../arena-protocol/src/game-market.js';
import { seriesId, seriesRoundCheck } from '../../arena-protocol/src/series.js';
import { parseSeriesLine } from '../../arena-protocol/src/series-line.js';
import { decodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { decodeAttestation, attestationStands, attestationBodyId, marketWindowOf, pariMutuelTable } from '../../arena-protocol/src/attested.js';
import { marketOf, feeOfKnownGame, periodOfKnownGame } from '../../arena-protocol/src/known-game.js';
import { entryFeeMsat, feeBpsOf, donationBpsOf } from '../../arena-protocol/src/fee.js';
import { termsOfKnownGame } from '../../arena-protocol/src/known-game.js';
import { encodeEntryContract, entryId, decodeEntryContract } from '../../arena-protocol/src/contracts.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { handLock, postLockClaim } from './page-lock.js';
import { cancelId, sellId, PRICE_SCALE } from '../../arena-protocol/src/order-book.js';
import { bookSettlement } from '../../arena-protocol/src/book-ledger.js';

const sats = (msat) => (Number(BigInt(msat)) / 1000).toLocaleString('en-US', { maximumFractionDigits: 3 });

/**
 * THE MARKET A ROUND PLAYS, as this page may stake on it: pinned (`known: true`), or - for a game the page does not pin -
 * from the manifest a seat served, only if that manifest IS the round's game (its id) and is attested; `needsConfirm` then.
 * null for a round that is not a market.
 */
export function marketForRound(round, { manifestBytes = null } = {}) {
  if (!round || !(round.gameId instanceof Uint8Array)) return null;
  // LISTED BY THE CENSUS (§25A.2, kanban #3967) takes stakes as a pinned market did; a held market the census does not list needs the
  // player's second confirmation, as one only its seat served
  const held = marketOf(round.gameId);
  const pinned = held && held.known === true ? held : null;
  if (!manifestBytes && held && !pinned) manifestBytes = encodeManifest(heldGame(round.gameId).manifest);
  // ITS FEE: a market's own, from its manifest, or the market default 0.5 % + 0.5 %
  // AND ITS TERMS: resolution delay and void deadline - what its rounds' lock span is checked by (lock-expiry.js)
  // AND ITS GRID (kanban #1852, #1515): its round period and the round's own entry close, so its outcome is believed only when observed
  // at that round's window end (marketWindowOf) - as the seats hold it
  const grid = { periodMs: pinned ? periodOfKnownGame(round.gameId) : 0n, ...(typeof round.entryCloseMs === 'bigint' ? { roundCloseMs: round.entryCloseMs } : {}) };
  if (pinned) return marketAsRoundAsks({ ...pinned, needsConfirm: false, fee: feeOfKnownGame(round.gameId), terms: termsOfKnownGame(round.gameId), ...grid }, round);
  if (!manifestBytes) return null;
  let m;
  try { m = decodeManifest(manifestBytes instanceof Uint8Array ? manifestBytes : fromHex(String(manifestBytes))); } catch { return null; }
  if (toHex(gameIdOf(m)) !== toHex(round.gameId) || !isAttested(m)) return null;
  return marketAsRoundAsks({ gameId: toHex(round.gameId), name: m.gameName, known: false, needsConfirm: true, outcomes: [...m.outcomes],
    attestors: m.attestors.map(toHex), threshold: m.attestThreshold, devKey: toHex(m.gameDevPubkey), networks: [],
    ...(m.attestDraw ? { attestDraw: { ...m.attestDraw } } : {}),
    fee: { nodeBps: feeBpsOf(m), donationBps: donationBpsOf(m) }, terms: m.marketTerms || null,
    // A SCALAR MARKET'S BOUNDS (protocol 7) and A MARKET ON A GAME'S SOURCE (protocol 6),: what its lines say and
    // what its outcome is checked by - the decoded manifest kept beside them for that check
    ...(isScalar(m) ? { scalar: { low: m.scalar.low, high: m.scalar.high, unit: m.scalar.unit } } : {}),
    ...(isGameMarket(m) ? { gameSource: { sourceGameId: toHex(m.gameSource.sourceGameId), mapping: [...m.gameSource.mapping] } } : {}),
    manifest: m, ...grid, periodMs: m.roundPeriodMs }, round);
}

/**
 * OBSERVED AT THIS ROUND'S WINDOW END? (kanban #1852, the page's half of #1515): a market on a period is attested at the end of the
 * round's own window (observed_at = the window's end, its terms; attestor.js and drawn-attestor.js sign window.endMs), and the seats
 * hold no other (server.js holdOutcome). One seat that listed the round with a shifted close made the fixed attestors sign ANOTHER
 * window's outcome; a seat that lies hands it to the page as ATTESTED and final - believed only at the round's own window end.
 * `entryCloseMs`: the round's, from its contract the page read (never the seats' word). null when it stands, else why not.
 */
function windowRefusal(observedAtMs, market, entryCloseMs) {
  const period = market && typeof market.periodMs === 'bigint' ? market.periodMs : 0n;
  if (period <= 0n) return null;
  const close = entryCloseMs ?? market.roundCloseMs;
  if (close === undefined || close === null) return 'this market runs on a grid, and this page has no entry close of this round to check its window against: the outcome is shown unverified';
  const w = marketWindowOf({ entryCloseMs: BigInt(close) }, { roundPeriodMs: period, gameName: market.name });
  if (!w.ok) return w.why;
  if (BigInt(observedAtMs) !== w.window.endMs)
    return `observed at another moment than this round's window end: that attestation says ${new Date(Number(observedAtMs)).toISOString()}, and this round's window ends at ${new Date(Number(w.window.endMs)).toISOString()} - it is the outcome of another window`;
  return null;
}
const windowOf = (market) => (market && typeof market.periodMs === 'bigint' && market.periodMs > 0n ? 'checked' : 'none');

/**
 * A ROUND OF A MARKET TEMPLATE ASKS ITS OWN QUESTION (feature 5): its labels, its question and its resolution time
 * are the round's signed contract's (`event`), the attestors, threshold and fees the template's - so the pick sheet, the
 * attestation check and the lock span read the round's. Any other round: the market as it is.
 */
function marketAsRoundAsks(market, round) {
  if (!market || !round || !round.event) return market;
  const ev = round.event;
  return { ...market, outcomes: [...ev.outcomes], question: ev.question, resolveAtMs: ev.resolveAtMs,
    terms: market.terms ? { ...market.terms, resolveAfterCloseMs: ev.resolveAtMs - round.entryCloseMs } : market.terms,
    // A ROUND OF A SCALAR TEMPLATE (2026.0.8) is paid between ITS bounds, in the template's unit
    ...(market.scalar && ev.scalar ? { scalar: { low: ev.scalar.low, high: ev.scalar.high, unit: market.scalar.unit } } : {}) };
}

/**
 * THE PICK SHEET: the market's outcomes as buttons, and what a pick costs out of the stake - the fee (5%, §0A.8), the
 * donation (0-5%, the player's own setting) and the net stake that is at risk. An unpinned market carries the second
 * confirmation's words: its developer key and manifest id.
 */
// `contract`: the round's (its stake is read here, so the page names no contract field); `stakeMsat` instead, for a caller with no
// contract at hand.
export function pickSheet({ market, contract = null, stakeMsat = contract ? contract.stakeMsat : 0n }) {
  const stake = BigInt(stakeMsat);
  // THE MARKET'S OWN RATES: its node fee and its donation (0.5 % + 0.5 % by default), DUE WHEN THE PICK FILLS -
  // at entry close (2026-10-09): they sit in the fee lock beside the stake, are paid out when the market resolves from
  // winners and losers alike, and come back whole on a cancel before entry close, a VOID or a market nobody picked right
  const rates = market.fee || { nodeBps: 50, donationBps: 50 };
  const fee = entryFeeMsat(stake, rates.nodeBps + rates.donationBps);
  const pct = (bps) => `${(bps / 100).toFixed(bps % 100 ? (bps % 10 ? 2 : 1) : 0)}%`;
  const net = stake - fee;
  return {
    title: `${market.name} - pick one`,
    outcomes: market.outcomes.map((label, index) => ({ index, label })),
    lines: {
      stake: `stake ${sats(stake)} sats`,
      fee: `fees ${pct(rates.nodeBps + rates.donationBps)}: ${sats(fee)} sats - ${pct(rates.nodeBps)} nodes + ${pct(rates.donationBps)} donation `
        + `(half to the protocol devs, half to ${market.name}'s dev), due once your pick is in at entry close - cancel before that costs nothing; `
        + 'back in full if the market is void or nobody picked right',
      net: `at risk on your pick: ${sats(net)} sats`,
    },
    stakeMsat: stake, feeMsat: fee, donationMsat: 0n, netMsat: net,
    attestors: market.attestDraw ? `outcome by ${market.attestDraw.threshold} of ${market.attestDraw.count} nodes drawn for each round`
      : `outcome by ${market.threshold} of ${market.attestors.length} attestors named by ${market.name}'s dev`,
    confirm: market.needsConfirm
      ? `${market.name} is not on this page's list of known markets. Its developer key is ${market.devKey.slice(0, 16)}… and its manifest ${market.gameId.slice(0, 16)}…; `
        + 'only its attestors decide the outcome. Stake on it anyway?'
      : null,
  };
}

/**
 * HAND A PICK TO THE ROUND'S SEATS (no session, no run): the entry to every seat, then its stake lock and fee lock as the
 * client hands them (`handLock`). Answers each seat's word and the entry id.
 */
// `onEntries` (measured on the paid regtest stack: a paid head-to-head tap was counted only after the guardians
// accepted its lock and the 7 seats had each checked it - 6.5 s median at load 30-47; the seats had taken the entry at ~2.8 s):
// called with { entryId, entries } as soon as the seats answered the entry, while the locks are handed after it
// `onSubmitted({ entryId, node })` (kanban #601): once, as soon as the first seat took the entry - the order is the player's from then on
// `handedOut` (postHandout's `posted`): a seat's entry is posted once that seat answered its handout - one slow seat is not waited on by the others
// `stakeLock.handForMs`: how long the background hands the locks again to a seat that has not taken them (LOCK_HAND_MS_PICK when not
// named); a later `stakeLock.handUntilMs` still carries it on
// `proof` (kanban #3824): the entry proof as hex - the session key's signature over entryProofDigest(entry id) - sent beside the entry to every seat
// `placedSeats` (kanban #6087): how many seats must hold the entry and both locks before it is placed. An order: orderPlacedSeats - with one of seven it never
// traded, and when the tab was closed then its stake waited for its lock's expiry. Fewer so far: ok false, `placing` says later whether it came to that many
export const orderPlacedSeats = (nodes) => Math.floor((Math.max(1, nodes) - 1) / 3) + 1;   // f + 1: one of them is honest
// `stopped()` (kanban #7814): was the order given up meanwhile? Asked right before each thing that is sent of it, its entry and its locks, to every seat and every time
export async function submitPick({ entry, stakeLock, nodes, fetcher = fetch, onEntries = null, onSubmitted = null, handedOut = null, proof = null, placedSeats = 1, onHolding = null, seatKey = null, stopped = () => false }) {
  const eid = entryId(entry);
  const bytes = encodeEntryContract(entry);
  // EVERY SEAT AT ONCE; what each answered kept as it comes (`entriesNow`), all of them in `entriesAll`
  const entriesNow = nodes.map((node) => ({ node, status: null, why: 'not answered yet' }));
  let submittedSaid = false;
  const entryPs = nodes.map(async (node, i) => {
    let x;
    try {
      if (handedOut && handedOut.get(node)) await handedOut.get(node);
      if (stopped()) throw new Error(GIVEN_UP);
      const r = await fetcher(`${String(node).replace(/\/+$/, '')}/entry`, { method: 'POST', body: bytes, ...(proof ? { headers: { 'x-arena-entry-proof': String(proof) } } : {}), signal: AbortSignal.timeout(ENTRY_WAIT_MS) });
      x = { node, status: r.status, why: r.status === 201 ? null : (await reasonUpTo(r)).trim() };   // kanban #3946: read to a bound
      // the player's claim on the entry's locks, beside it (kanban #1897, #1938): no copy of the entry can take them
      if (r.status === 201 && stakeLock && typeof stakeLock.claimFor === 'function') postLockClaim({ node, entryId: eid, claimFor: stakeLock.claimFor, fetcher });   // never throws; not waited on
    } catch (e) { x = { node, status: 0, why: e.message }; }
    entriesNow[i] = x;
    if (x.status === 201 && onSubmitted && !submittedSaid) { submittedSaid = true; try { onSubmitted({ entryId: toHex(eid), node }); } catch { /* the caller's own fault */ } }
    return x;
  });
  const entriesAll = Promise.all(entryPs);
  if (onEntries) entriesAll.then((entries) => { try { onEntries({ entryId: toHex(eid), entries }); } catch { /* the caller's own fault */ } });
  if (!stakeLock) {
    const entries = await entriesAll;
    const took = entries.filter((x) => x.status === 201);
    if (!took.length) return { ok: false, entryId: toHex(eid), entries, why: entries.map((x) => `${x.node}: ${x.why}`).join('; ') };
    return { ok: took.length === nodes.length, entryId: toHex(eid), entries, lock: null, feeLock: null };
  }
  // THE LOCKS ONCE THE GUARDIANS ACCEPTED THEM, AND AGAIN TO A SEAT THAT REFUSED (measured on the regtest market
  // stack): handed once, at once, while the federation was still accepting the lock, every seat that looked first refused it
  // and none was asked again - so the order was tradable nowhere (a batch needs 5 seats holding its locks).
  // NEVER WAITED ON FOREVER (playtest 2026-10-23 ~21:00Z, "I placed an order that never finishes": a federation that does not decide on the
  // lock left the page at "placing …" for good): after `acceptWaitMs` the order is refused by name. A lock accepted later is the wallet's
  // still - an expired lock no seat used comes back as a refund (page-lock expiredBack).
  const acceptWaitMs = Number(stakeLock.acceptWaitMs) || ACCEPT_WAIT_MS;
  // A SEAT THAT VERIFIED THE STAKE LOCK IS THE FEDERATION'S WORD TOO (playtest 2026-10-24 21:32Z, b2b7ced1 "Still not placed": the
  // guardians accepted the lock at once, but the phone's lock client had 4 of 7 guardian sockets open - Safari opens one socket to a
  // host at a time, and ~30 queued behind a dead one - so it never heard the threshold, and the page held the locks back for good):
  // after ACCEPT_HEAD_MS the locks go to the seats anyway, and a seat answers 201 only once a threshold of guardians holds the lock as built
  let seatSaw = () => {};
  const seatSawIt = new Promise((r) => { seatSaw = r; });
  const accepted = (async () => {
    if (!(stakeLock.accepted && typeof stakeLock.accepted.then === 'function')) return;
    let timer;
    try {
      await Promise.race([stakeLock.accepted, seatSawIt, new Promise((_, no) => { timer = setTimeout(() => no(new Error(`the federation did not decide on it within ${Math.round(acceptWaitMs / 1000)} s`)), acceptWaitMs); })]);
    } finally { clearTimeout(timer); }
  })();
  let decided = false;
  accepted.then(() => { decided = true; }, () => { decided = true; });
  const kinds = [{ door: 'lock', fields: stakeLock.fields }, ...(stakeLock.feeLock ? [{ door: 'fee-lock', fields: stakeLock.feeLock.fields }] : [])];
  const tookLock = new Map(kinds.map((k) => [k.door, new Set()]));
  const said = {};
  let committedSaid = false;
  const handTo = async (left) => {
    if (stopped()) return;
    await Promise.all(kinds.map(async (k) => {
      const to = left.filter((n) => !tookLock.get(k.door).has(n));
      if (!to.length) return;
      const r = await handLock({ entryId: eid, fields: k.fields, nodes: to, needed: 0, fetcher, door: k.door });
      for (const x of r.said) if (x.status === 201) tookLock.get(k.door).add(x.node);
      said[k.door] = { committed: tookLock.get(k.door).size, needed: nodes.length, said: r.said };
    }));
    if (tookLock.get('lock').size) seatSaw();
    // kanban #5374: how many seats hold the locks now, the fee lock too (kanban #7814), for a caller that answers "entered" only on the seats' holding them
    const both = nodes.filter(holds).length;
    if (typeof stakeLock.onHeld === 'function') { try { stakeLock.onHeld(both); } catch { /* the caller's own fault */ } }
    // THE PAGE TOLD ONCE ENOUGH SEATS HOLD THE LOCKS (kanban #593, playtest 2026-10-23: a market order never said so -
    // the game's client does (client.js) - so the page's lock record never named its entry: every order's stake row read
    // "not entered", and no pending note was kept for its winnings)
    if (!committedSaid && typeof stakeLock.onCommitted === 'function' && both >= Math.max(1, Number(stakeLock.needed) || 1)) {
      committedSaid = true;
      try { stakeLock.onCommitted(eid); } catch { /* the page's bookkeeping, not the seats' */ }
    }
    if (onHolding) { try { onHolding(held()); } catch { /* the caller's own fault */ } }
    if (held() >= placedSeats) enough(true);
  };
  // `seatKey(node)`: which seat of the round an address is, null when it runs another round's - only those count, each once
  const held = () => (seatKey ? new Set(nodes.filter(holds).map(seatKey).filter(Boolean)).size : nodes.filter(holds).length);
  let enough = () => {};
  const enoughHeld = new Promise((r) => { enough = r; });
  const holds = (n) => kinds.every((k) => tookLock.get(k.door).has(n));
  // PLACED ONCE ONE SEAT HOLDS IT (2026-10-23 ~19:15Z, "Ja, nach 1 Seat"; "Der lock wird immernoch refunded wenn es keine 5
  // bestätigen"): the order counts as placed as soon as the federation accepted its lock and the first seat holds its entry and its
  // locks - the money is in the lock, and no seat can say so without it. The other seats get theirs in the background (`handing`); an order
  // fewer than 5 seats hold never trades, and its lock comes back as an unfilled order's does. Each seat's own chain: its entry, then -
  // once the lock is accepted - its locks.
  const chains = entryPs.map((p) => p.then(async (x) => {
    if (x.status !== 201) return null;
    await accepted;
    await handTo([x.node]);
    return holds(x.node) ? x.node : null;
  }).catch(() => null));
  // the seats asked while the lock client is still waiting: every seat that holds the entry, each ACCEPT_ASK_MS
  if (stakeLock.accepted && typeof stakeLock.accepted.then === 'function') {
    (async () => {
      await new Promise((r) => setTimeout(r, Number(stakeLock.acceptHeadMs) || ACCEPT_HEAD_MS));
      while (!decided) {
        const holding = entriesNow.filter((x) => x && x.status === 201).map((x) => x.node);
        if (holding.length) await handTo(holding).catch(() => {});
        if (decided) break;
        await new Promise((r) => setTimeout(r, Number(stakeLock.acceptAskMs) || ACCEPT_ASK_MS));
      }
    })();
  }
  const first = await Promise.race([enoughHeld, Promise.all(chains)]).then(() => (held() >= placedSeats ? nodes.find(holds) : null));
  let refusedWhy = null;
  try { await accepted; } catch (e) { refusedWhy = `the stake lock was not accepted: ${e.message}`; }
  const handing = (async () => {
    await Promise.all(chains);
    const took = (await entriesAll).filter((x) => x.status === 201).map((x) => x.node);
    if (refusedWhy || !took.length) return said;
    const until = Math.max(Date.now() + (Number(stakeLock.handForMs) || LOCK_HAND_MS_PICK), Number(stakeLock.handUntilMs || 0));
    for (let pause = 1000; Date.now() < until && kinds.some((k) => tookLock.get(k.door).size < took.length); pause = Math.min(pause * 2, 15000)) {
      await new Promise((r) => setTimeout(r, pause));
      await handTo(took);
    }
    return said;
  })();
  if (refusedWhy) return { ok: false, entryId: toHex(eid), entries: await entriesAll, why: refusedWhy };
  if (!first) {
    const entries = await entriesAll;
    if (!entries.some((x) => x.status === 201)) return { ok: false, entryId: toHex(eid), entries, why: entries.map((x) => `${x.node}: ${x.why}`).join('; ') };
    return { ok: false, entryId: toHex(eid), entries, lock: said.lock || null, feeLock: said['fee-lock'] || null, handing,
      placing: Promise.race([enoughHeld, handing]).then(() => held() >= placedSeats && !stopped(), () => false),
      why: `${held() || 'no'} seat${held() > 1 ? 's hold' : ' holds'} the order's locks yet: they are handed again in the background` };
  }
  return { ok: true, entryId: toHex(eid), entries: entriesNow.slice(), first, lock: said.lock || null, feeLock: said['fee-lock'] || null, handing, entriesAll };
}
const GIVEN_UP = 'this order was said to be not placed, and it is not sent any more';
const LOCK_HAND_MS_PICK = 120000;
const ACCEPT_HEAD_MS = 3000;   // the lock client's own word first; after this the seats are asked too
const ACCEPT_ASK_MS = 1500;
const ACCEPT_WAIT_MS = 60000;   // the federation's word on an order's lock (measured: 0.4-2.6 s; 15.5 s the slowest seen)
export const ENTRY_WAIT_MS = 20000;    // one seat's answer to the entry; a cancelled order that no book shows is waited for as long

/**
 * THE TAB'S RECORD OF A PICK (what the lobby's market lines are made of): its round, entry and pick, its market's game, its
 * stake and entry close as the round's contract says them, and the signer nodes to ask for its outcome.
 */
export function pickRecord({ roundIdHex, entryIdHex, pick, round, nodes, confirmed = false }) {
  return { roundIdHex, entryIdHex, pick, gameId: toHex(round.gameId), stakeMsat: String(stakeOf(round)), entryCloseMs: String(round.entryCloseMs),
    // a market on a game's round names its source round (feature 6): its outcome is that round's signed result
    ...(round.sourceRoundId instanceof Uint8Array ? { sourceRoundIdHex: toHex(round.sourceRoundId) } : {}),
    // a template's round asks its own question - and a scalar template's names its own bounds (2026.0.8): kept with the pick, so its
    // lines say the round's, not the template's
    ...(round.event ? { event: { question: round.event.question, outcomes: [...round.event.outcomes], resolveAtMs: String(round.event.resolveAtMs),
      ...(round.event.scalar ? { scalar: { low: String(round.event.scalar.low), high: String(round.event.scalar.high) } } : {}) } } : {}),
    nodes: [...nodes], confirmed: !!confirmed };
}

/** The round a kept pick names, as marketForRound reads it: its game, its entry close and - for a template's round - its question. */
export function roundOfPick(p) {
  const ev = p && p.event;
  return { gameId: fromHex(String(p.gameId)), entryCloseMs: BigInt(p.entryCloseMs),
    ...(ev ? { event: { question: ev.question, outcomes: [...ev.outcomes], resolveAtMs: BigInt(ev.resolveAtMs),
      ...(ev.scalar ? { scalar: { low: BigInt(ev.scalar.low), high: BigInt(ev.scalar.high) } } : {}) } } : {}) };
}

/** Ed25519 through the browser's WebCrypto; null where the browser cannot (the attestation is then shown unverified). */
export async function webCryptoEd25519(signature, message, key) {
  const subtle = globalThis.crypto && globalThis.crypto.subtle;
  if (!subtle) return null;
  try {
    const k = await subtle.importKey('raw', key, { name: 'Ed25519' }, false, ['verify']);
    return await subtle.verify({ name: 'Ed25519' }, k, signature, message);
  } catch { return null; }
}

/**
 * THE SIGNATURES THIS PAGE CHECKS (kanban #1616): at most one per attestor. A list longer than the attestor set is not checked at
 * all - attestationStands / valueAttestationStands refuse it on its length (#1546) - and of a shorter one only the keys the set
 * names, each key:signature once. One seat's GET /outcome padded to the u16 limit (65,535 signatures) made every player's market
 * page run 65,535 WebCrypto verifications each 10 s re-read. Fills `said`; null when the verifier cannot answer.
 */
async function checkSignaturesOnce(signatures, attestors, digest, verifyFn, said) {
  const sigs = signatures || [];
  const named = new Set((attestors || []).map((k) => (typeof k === 'string' ? k.toLowerCase() : toHex(k))));
  if (sigs.length > named.size) return false;
  for (const s of sigs) {
    const id = `${toHex(s.key)}:${toHex(s.signature)}`;
    if (!named.has(toHex(s.key)) || said.has(id)) continue;
    const v = await verifyFn(s.signature, digest, s.key);
    if (v === null) return null;
    said.set(id, v === true);
  }
  return true;
}

/**
 * IS THE SEATS' OUTCOME THE ATTESTORS'? The attestation's own bytes (GET /outcome), checked against the market this page
 * pinned (or confirmed): its round, an outcome in range, the threshold of distinct named attestors, every signature good.
 * `verify(signature, digest, key)` may be async (WebCrypto); a verifier that cannot answer leaves it `unverifiable`.
 */
export async function checkAttestation({ attestationHex, market, roundIdHex, verify = webCryptoEd25519, drawn = null, verifySchnorr = null, entryCloseMs = null }) {
  let a;
  try { a = decodeAttestation(fromHex(String(attestationHex))); } catch (e) { return { verified: false, why: `not an attestation: ${e.message}` }; }
  // OF THIS ROUND'S WINDOW (kanban #1852): a market on a period, only at its round's own window end
  const off = windowRefusal(a.observedAtMs, market, entryCloseMs);
  if (off) return { verified: false, why: off };
  // A MARKET WHOSE ATTESTORS ARE DRAWN PER ROUND (kanban #630): checked against the round's 7 drawn node keys this page derived from the
  // census (client-committee.js attestors), BIP-340 - with none derived, it is shown unverified, never believed on a seat's word
  const draws = !!(market && market.attestDraw);
  // A MARKET WITH NO ATTESTOR THRESHOLD (kanban #4196): zero signatures never stand
  if (!draws && !(Number.isInteger(Number(market && market.threshold)) && Number(market.threshold) >= 1))
    return { verified: false, why: 'this market names no attestor threshold: no attestation of it is believed' };
  if (draws && !(Array.isArray(drawn) && drawn.length === market.attestDraw.count && typeof verifySchnorr === 'function'))
    return { verified: false, unverifiable: true, why: 'this market draws its attestors per round, and this page has not derived this round\'s 7 yet: the outcome is shown unverified' };
  const digest = attestationBodyId(a);
  const said = new Map();
  const r = await checkSignaturesOnce(a.signatures, draws ? drawn : market.attestors, digest, draws ? verifySchnorr : verify, said);
  if (r === null) return { verified: false, unverifiable: true, why: 'this browser cannot check Ed25519 signatures: the outcome is shown unverified' };
  const manifest = { gameName: market.name, resultType: RESULT_TYPE.ATTESTED, outcomes: market.outcomes,
    attestors: draws ? [] : market.attestors.map((k) => fromHex(k)), attestThreshold: draws ? 0 : market.threshold, ...(draws ? { attestDraw: market.attestDraw } : {}) };
  const stands = attestationStands(a, { manifest, roundIdBytes: fromHex(roundIdHex), ...(draws ? { drawn } : {}),
    verify: (sig, _d, key) => said.get(`${toHex(key)}:${toHex(sig)}`) === true });
  return stands.ok ? { verified: true, outcome: stands.outcome, label: stands.label, why: stands.why, window: windowOf(market) } : { verified: false, why: stands.why };
}

/**
 * A MARKET OUTCOME, CHECKED BY THIS PAGE (the market lines of protocols 6 and 7), whatever its kind - the seats'
 * GET /outcome answer `o`, the pick's `market` (marketForRound's), its round id:
 * - an outcome attestation: checkAttestation, against the attestors the page pinned or the player confirmed;
 * - a VALUE attestation (a scalar market, type 0x2a): its attestors' signatures (Ed25519, `verify`) and threshold, for this
 *   round, against the manifest's attestors - answers the value, and where it is paid (clamped to the bounds);
 * - a market on a game's source result: the source round's RoundResult, signed by ITS settlement committee - which
 *   `sourceCommittee(sourceRoundIdHex, sourceContract)` derives on this page (clientCommittee), never the seats' list - at its
 *   own threshold, mapped by the manifest. A source round of a SERIES (Tick Tock's are) - whose id does not hash its contract -
 *   is first checked as its series derives it: `sourceSeries(seriesIdHex)` hands the series' template (fetchSeriesTemplate:
 *   from any seat, believed only once it hashes to that id), and the contract must be its round byte for byte.
 * `{ verified, outcome, label, value, refund, why }`; never throws.
 */
export async function checkMarketOutcome({ outcome: o, market, roundIdHex, sourceRoundIdHex = null, entryCloseMs = null,
  sourceCommittee = null, sourceSeries: sourceSeries_ = null, verify = webCryptoEd25519, verifySchnorr = null, roundAttestors = null }) {
  try {
    if (o && o.gameOutcome && market && market.gameSource) {
      const g = o.gameOutcome;
      if (g.void) return { verified: false, why: `the seats hold it VOID: ${g.why || 'its source round refunds it'} (not checked here)` };
      let source;
      try { source = decodeRoundContract(fromHex(String(g.sourceContract))); } catch (e) { return { verified: false, why: `the source contract does not decode: ${e.message}` }; }
      // THE PICK'S SOURCE ROUND FIRST, BY ITS HASH (kanban #4254, audit #4138 q92-page-attest-1): one seat's made-up source contract made the page
      // fetch a series template and derive a whole committee (headers, census of every seat) on every 10 s pass before gameMarketFitsSource
      // compared the ids. A contract that is not the pick's source round (roundId: H(series_id || i) for a series round) is refused at once
      const want = String(sourceRoundIdHex || g.source || '').toLowerCase();
      let sid = null;
      try { sid = toHex(roundId(source)); } catch { /* refused below */ }
      if (!sid || sid !== want || String(g.source || '').toLowerCase() !== want)
        return { verified: false, why: `that answer's source round ${String(sid || g.source || '').slice(0, 16)} is not the pick's source round ${want.slice(0, 16)}` };
      let sourceSeries = null;
      if (source.seriesId !== undefined && source.seriesId !== null) {
        const sid = toHex(source.seriesId);
        const t = typeof sourceSeries_ === 'function' ? await sourceSeries_(sid) : null;
        if (!t || !t.ok) return { verified: false, why: `its source is round ${source.roundIndex} of series ${sid.slice(0, 8)}, and ${t && t.why ? t.why : 'no series template was found to check it'}` };
        const sc = seriesRoundCheck(source, [t.template]);
        if (!sc.ok) return { verified: false, why: `its source round: ${sc.why}` };
        sourceSeries = [t.template];
      }
      if (typeof sourceCommittee !== 'function' || typeof verifySchnorr !== 'function') return { verified: false, why: 'this page cannot derive the source round\'s committee' };
      const committee = await sourceCommittee(String(g.source), source);
      if (!committee || !committee.length) return { verified: false, why: 'this page could not derive the source round\'s committee from the chain' };
      const r = gameMarketResolution({ market: { sourceRoundId: fromHex(String(sourceRoundIdHex || g.source)), entryCloseMs: BigInt(entryCloseMs ?? o.entryCloseMs) },
        manifest: market.manifest, source, result: { roundId: fromHex(String(g.source)), openCents: Number(g.openCents), closeCents: Number(g.closeCents) },
        sigs: g.sigs, committee, verify: verifySchnorr, sourceSeries });
      if (!r.ok) return { verified: false, why: r.why };
      return r.refund ? { verified: true, refund: true, value: r.value, why: r.why }
        : { verified: true, outcome: r.outcome, label: r.label, value: r.value, signers: r.signers, threshold: r.threshold, why: r.why };
    }
    // A MARKET ON A GAME (kanban #4196) is settled only by its source round's result above: an outcome attestation one seat hands
    // for it instead (no attestors, threshold 0) is never a verified result
    if (market && market.gameSource) return { verified: false, why: 'a market on a game is settled by its source round\'s signed result, and the seats handed none' };
    if (o && o.attestation && market && market.scalar && isValueAttestationBytes(fromHex(String(o.attestation)))) {
      let a;
      try { a = decodeValueAttestation(fromHex(String(o.attestation))); } catch (e) { return { verified: false, why: `not a value attestation: ${e.message}` }; }
      // A VALUE OF THIS ROUND'S WINDOW (kanban #1852), as an outcome's
      const off = windowRefusal(a.observedAtMs, market, entryCloseMs);
      if (off) return { verified: false, why: off };
      const digest = valueAttestationBodyId(a);
      const said = new Map();
      const r = await checkSignaturesOnce(a.signatures, (market.manifest && market.manifest.attestors) || market.attestors || [], digest, verify, said);
      if (r === null) return { verified: false, unverifiable: true, why: 'this browser cannot check Ed25519 signatures: the value is shown unverified' };
      // clamped to the bounds THIS round is paid between - a scalar template's round names its own (2026.0.8)
      const st = valueAttestationStands(a, { manifest: { ...market.manifest, scalar: market.scalar }, roundIdBytes: fromHex(roundIdHex),
        verify: (sig, _d, key) => said.get(`${toHex(key)}:${toHex(sig)}`) === true });
      return st.ok ? { verified: true, value: st.value, clamped: st.clamped, why: st.why, window: windowOf(market) } : { verified: false, why: st.why };
    }
    // a market whose attestors are drawn: the round's 7 as this page derives them (committee.js roundAttestors)
    const drawn = market && market.attestDraw && typeof roundAttestors === 'function' ? await roundAttestors(roundIdHex) : null;
    if (o && o.attestation) return await checkAttestation({ attestationHex: o.attestation, market, roundIdHex, verify, drawn, verifySchnorr, entryCloseMs });
    return { verified: false, why: 'the seats handed no evidence for it' };
  } catch (e) { return { verified: false, why: e.message }; }
}

/**
 * A SERIES' TEMPLATE FROM THE SEATS: each of `nodes` asked GET /series-template?id= in turn; a line is believed only
 * once the template it carries hashes to `seriesIdHex` (series.js seriesId over the template, its period and its count) - so no
 * seat can hand another series. `{ ok, template, from }` or `{ ok: false, why }`.
 */
export async function fetchSeriesTemplate({ seriesIdHex, nodes = [], fetcher = fetch, timeout = null } = {}) {
  const want = String(seriesIdHex || '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(want)) return { ok: false, why: 'that is not a series id' };
  const refused = [];
  for (const n of nodes) {
    const base = String(n).replace(/\/+$/, '');
    try {
      const r = await fetcher(`${base}/series-template?id=${want}`, timeout ? { signal: timeout(8000) } : {});
      if (!r.ok) { refused.push(`${base}: ${r.status}`); continue; }
      // kanban #4017: one seat's line read up to join.js SERIES_LINE_BYTES_MAX (its reasons there), not whole; over it = no answer
      const t = parseSeriesLine(await lineUpTo(r, SERIES_LINE_BYTES_MAX));
      if (toHex(seriesId(t)) !== want) { refused.push(`${base}: its template is another series`); continue; }
      return { ok: true, template: t, from: base };
    } catch (e) { refused.push(`${base}: ${e.message}`); }
  }
  return { ok: false, why: `no seat handed series ${want.slice(0, 8)}'s template (${refused.slice(0, 3).join('; ') || 'no seat to ask'})` };
}

/** A scalar value in its unit: "8,300,000 USD cents" -> "83,000.00 USD" for cents, else the number and its unit. */
export function scalarValueLine(value, unit) {
  const v = BigInt(value);
  const u = String(unit || '');
  const m = u.match(/^(.*?)\s*cents$/i);
  if (m) {
    const neg = v < 0n, a = neg ? -v : v;
    return `${neg ? '-' : ''}${(a / 100n).toLocaleString('en-US')}.${String(a % 100n).padStart(2, '0')} ${m[1] || ''}`.trim();
  }
  return `${v.toLocaleString('en-US')} ${u}`.trim();
}

/**
 * THE ORDERS KEPT OUT OF SIGHT WHILE THEIR RESULT IS READ: of the lines (marketLines), the entries still 'waiting' or 'unknown'
 * whose order is
 *   - one whose window closed before this page loaded (`loadedMs`) and whose round's outcome this page has not asked for yet
 *     (`read`: the round ids asked at least once) - 2026-10-20 23:13 local, phone, UI 269: "At page load it shows waiting
 *     for result, then it disappears" - his two orders of 20:45-21:00, settled and paid two hours before, were listed under
 *     My orders as "waiting for the result" until the page's first outcome read, 10 s after load, moved them to History;
 *   - or, as before (2026-10-17, UI 211), an order read back from the seats whose window closed more than 10 min ago, for its
 *     first minute after it was read back.
 * An order whose window closes while the page is open is never hidden: its "waiting for the result" is true.
 */
export function quietOrders({ picks, lines, read = new Set(), loadedMs = 0, nowMs = Date.now() }) {
  const quiet = new Set(picks.filter((p) => p.order && Number(p.entryCloseMs) < nowMs && (
    (Number(p.entryCloseMs) < loadedMs && !read.has(p.roundIdHex))
    || (p.order.restored && nowMs > Number(p.entryCloseMs) + 600000 && nowMs - Number(p.order.placedMs || 0) < 60000))).map((p) => p.entryIdHex));
  return new Set(lines.filter((l) => quiet.has(l.entry) && (l.state === 'waiting' || l.state === 'unknown')).map((l) => l.entry));
}

/**
 * A SEAT'S SETTLEMENT TABLE, REBUILT ON THE PAGE (kanban #1615; #2153, #2221, #2299, #2354): from the table's own rows (entry id, pick,
 * stake, fee, donation) and what this page verified - the outcome, or a scalar market's value between its bounds - by the protocol's
 * own rule (attested.js pariMutuelTable, scalar.js scalarPayoutTable), then held against the seat's table: this pick's row (its pick,
 * won, net and payout) and the table's refunded and losing pool must be the rebuilt ones exactly. { ok, table, row } with BigInt
 * amounts, or { ok: false, why }. Which entries a seat counts (the stakes it saw) stays its word; what each is paid does not.
 */
function rebuildTable({ table, check, market, entryIdHex, pick, stakeMsat = null, order = false }) {
  if (!table || !Array.isArray(table.rows)) return { ok: false, why: 'no table' };
  const msat = (v) => (typeof v === 'bigint' ? (v >= 0n ? v : null) : typeof v === 'string' && /^\d{1,30}$/.test(v) ? BigInt(v)
    : Number.isSafeInteger(v) && v >= 0 ? BigInt(v) : null);
  const entries = [];
  const seen = new Set();
  for (const r of table.rows) {
    if (!r || typeof r.entryId !== 'string' || !/^[0-9a-f]{64}$/.test(r.entryId) || seen.has(r.entryId)) return { ok: false, why: 'a row names no entry, or one twice' };
    seen.add(r.entryId);
    const e = { entryId: r.entryId, stakeMsat: msat(r.stakeMsat), feeMsat: msat(r.feeMsat), donationMsat: msat(r.donationMsat), pick: r.pick };
    if (e.stakeMsat === null || e.feeMsat === null || e.donationMsat === null || !Number.isInteger(e.pick)) return { ok: false, why: 'a row lacks its stake, fee, donation or pick' };
    entries.push(e);
  }
  let t;
  try {
    if (market.scalar) {
      if (typeof check.value !== 'bigint' && !(typeof check.value === 'string' && /^-?\d+$/.test(check.value))) return { ok: false, why: 'no verified value' };
      t = scalarPayoutTable({ entries, value: BigInt(check.value), bounds: { low: BigInt(market.scalar.low), high: BigInt(market.scalar.high) } });
    } else {
      if (!Number.isInteger(check.outcome)) return { ok: false, why: 'no verified outcome' };
      t = pariMutuelTable({ entries, outcome: check.outcome });
    }
  } catch (e) { return { ok: false, why: `the table cannot be rebuilt: ${e.message}` }; }
  const want = String(entryIdHex || '').toLowerCase();
  const row = t.rows.find((r) => r.entryId === want);
  const theirs = table.rows.find((r) => r.entryId === want);
  if (!row || !theirs) return { ok: false, why: 'this pick is not in the rebuilt table' };
  if (row.pick !== Number(pick)) return { ok: false, why: 'the table names another pick for this entry' };
  // THIS PICK'S STAKE IS THE ROUND CONTRACT'S, NOT THE SEAT'S ROW (kanban #2542, refute of #1615/#1644): the page knows what it staked;
  // a row that stakes more - or, for a pick that is not an order (filled in part), anything else - is the seat's word, never a result
  if (stakeMsat !== null) {
    const mineStake = BigInt(stakeMsat);
    if (order ? row.stakeMsat > mineStake : row.stakeMsat !== mineStake) return { ok: false, why: 'the table stakes this pick other than its round contract' };
  }
  // AND THIS PICK'S FEE IS THE MARKET'S RULE, NOT THE SEAT'S ROW (kanban #4552, gap in #2542): a market entry's fee is entryFeeMsat of its
  // stake at the market's node fee + donation (pickSheet's rule, the seats' door's) and its donation 0 - it rides in the fee lock. One
  // seat's row with fee 0 (or stake - 1 msat), the rest rebuilt to match, showed a larger (or a vanished) win as verified
  const rates = market.fee || { nodeBps: 50, donationBps: 50 };
  let owed = null;
  try { owed = entryFeeMsat(row.stakeMsat, rates.nodeBps + rates.donationBps); } catch { /* a rate no entry can pay: refused below */ }
  if (owed === null || row.feeMsat !== owed || row.donationMsat !== 0n)
    return { ok: false, why: `the table charges this pick ${row.feeMsat} msat fee and ${row.donationMsat} msat donation, its market ${owed} and 0` };
  if (theirs.won !== row.won || msat(theirs.netMsat) !== row.netMsat || msat(theirs.payoutMsat) !== row.payoutMsat) return { ok: false, why: 'this pick\'s row is not the one the verified outcome pays' };
  if (table.refunded !== t.refunded) return { ok: false, why: 'its refund is not the one the verified outcome makes' };
  if (!market.scalar && msat(table.losingPoolMsat) !== t.losingPoolMsat) return { ok: false, why: 'its losing pool is not its rows\' own' };
  return { ok: true, table: t, row };
}

/**
 * THE LOBBY'S MARKET LINES (Unity draws them under the round rows, kind 'market'): for each pick this page made, the pick
 * while its round is open, then the outcome as the page checked it, and what it means for this pick.
 * `picks`: [{ roundIdHex, entryIdHex, market, pick, stakeMsat, entryCloseMs }]; `outcomes`: Map roundIdHex -> the seats'
 * GET /outcome answer with `check` (checkAttestation's) added.
 */
export function marketLines({ picks, outcomes = new Map(), nowMs = Date.now() }) {
  const lines = [];
  const left = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };
  for (const p of picks) {
    const label = p.market.outcomes[p.pick];
    const head = `${p.market.name} ${p.roundIdHex.slice(0, 8)}`;
    const o = outcomes.get(p.roundIdHex);
    // EACH LINE ALSO SAID AS DATA (2026-10-17: "This looks pretty bad, make it prettier and more structured"): its
    // round and entry, the pick, the stake, the window's close and a state - a client draws its own row from these; the text stays
    const at = (state, more = {}) => ({ kind: 'market', round: p.roundIdHex, entry: p.entryIdHex || null, pick: p.pick, label, stakeMsat: String(p.stakeMsat),
      entryCloseMs: Number(p.entryCloseMs), state,
      // WHEN THE RESULT IS FINAL (2026-10-17: "show there if it's still pending (10 minute delay)"): the seats'
      // finality of an attested outcome and its time, so a client counts the objection window down on every result, won or lost
      ...(o && o.state === 'ATTESTED' ? { final: !!o.final, finalAtMs: Number(o.finalAtMs) || null } : {}), ...more });
    // A REFUND IS IN TRANSIT UNTIL THIS BROWSER CREDITED IT (kanban #3009): `stakeBack` false - the order's collect record still open
    const refundRow = (msat, said) => (p.stakeBack === false
      ? { ...at('refund in transit', { backMsat: String(msat), final: false, finalAtMs: null }), text: `${said}: its ${sats(msat)} sats are on their way back - in your wallet once this page collects them` }
      : null);
    // AN ORDER THE PAGE SAID WAS NOT PLACED, WITH ITS STAKE LOCKED (kanban #4036, feedback #625 after #3601): the page kept the pick under
    // `notPlaced` (why) instead of dropping it, so a reload still shows it. Until a result of the seats says otherwise its sats are in flight -
    // 'refund in transit' until this browser credited the stake back (`stakeBack` true: 'refunded'), never an open order or one waiting for good
    const notPlaced = typeof p.notPlaced === 'string' && p.notPlaced ? p.notPlaced : null;
    const notPlacedRow = () => (p.stakeBack === true
      ? { ...at('refunded', { backMsat: String(p.stakeMsat), final: true }), text: `${head}: order not placed (${notPlaced}) · its ${sats(p.stakeMsat)} sats came back` }
      : { ...at('refund in transit', { backMsat: String(p.stakeMsat), final: false, finalAtMs: null }), text: `${head}: order not placed (${notPlaced}) · its ${sats(p.stakeMsat)} sats are on their way back - in your wallet once this page collects them` });
    if (notPlaced && (nowMs < Number(p.entryCloseMs) || !o || o.state === 'OPEN')) { lines.push(notPlacedRow()); continue; }
    if (nowMs < Number(p.entryCloseMs)) {
      lines.push({ ...at('open'), text: `${p.market.name}: you picked '${label}' · ${sats(p.stakeMsat)} sats · closes in ${left(Number(p.entryCloseMs) - nowMs)}` });
      continue;
    }
    if (!o || o.state === 'OPEN') {
      // what decides it: a market on a game waits for its source round's signed result, any other for its attestors
      const by = p.market.gameSource ? `source round ${String(p.sourceRoundIdHex || '').slice(0, 8)}'s signed result`
        : `${p.market.threshold} of ${p.market.attestors.length} attestors${p.market.scalar ? ' to sign the value' : ''}`;
      lines.push({ ...at('waiting'), text: `${head}: you picked '${label}' · waiting for ${by}` });
      continue;
    }
    if (o.state === 'VOID') {
      // A SEAT'S BARE "VOID" IS NOT THE RESULT BEFORE THE RULE ALLOWS IT (kanban #2719, #1489 r5-attest-1): an attested market is VOID only by its
      // deadline (attested.js marketVoided; a contradiction is DISPUTED), and the answer carries no evidence - one seat answering VOID (with
      // the pick's row, so market-page.js kept it) turned a winner's line into "every stake comes back". The page checks the deadline on its
      // own clock: entry close + the terms' resolution delay + deadline; before it, or for a market with no deadline, it is unverified.
      // A MARKET ON A GAME TOO (kanban #4146, audit #4138 q90-page-settle-1): the guard ran only for attested markets, and one seat's bare VOID
      // (gameOutcome.void, no source result, "not checked here") was drawn final and made a winner's order refund-only. Its VOID stands only as
      // a refund this page verified over the source round's signed result (check.refund), or past the deadline on this page's own clock.
      if (!(p.market.gameSource && o.check && o.check.verified === true && o.check.refund === true)) {
        const t = p.market.terms;
        const deadline = t && t.resolveAfterCloseMs != null && t.deadlineAfterResolveMs != null
          ? Number(p.entryCloseMs) + Number(t.resolveAfterCloseMs) + Number(t.deadlineAfterResolveMs) : null;
        if (deadline === null || nowMs < deadline) {
          lines.push({ ...at('unverified'), text: `${head}: a seat says VOID - UNVERIFIED (${deadline === null ? 'this market has no deadline that could void it' : `its deadline is in ${left(deadline - nowMs)}`})` });
          continue;
        }
      }
      // A VOID SHOWN IS DECIDED (kanban #2903, feedback #147): past its deadline or a source round's refund - the row is final, not pending for good
      // kanban #3009: a VOID round's stake is in transit too until this browser credited it (measured: round 7758c770 VOID, one stake back, one not)
      if (p.stakeBack === false) { lines.push(refundRow(p.stakeMsat, `${head}: VOID - ${o.why || 'its source round refunds it'}`)); continue; }
      lines.push({ ...at('void', { final: true }), text: `${head}: VOID - ${o.why || 'its source round refunds it'} · every stake comes back` });
      continue;
    }
    if (o.state === 'DISPUTED') {
      // A SEAT'S BARE "DISPUTED" IS NOT THE RESULT EITHER (kanban #3346, audit attest-a6-1-1; gap in #2719): the answer carries no proof this page
      // checks, and one seat's DISPUTED with the honest table copied in replaced a verified winner's line with "nothing is paid". As for VOID: only
      // what this page verified itself (check.disputed), or past the market's deadline on its own clock; before that it is unverified
      if (!(o.check && o.check.verified === true && o.check.disputed === true)) {   // a market on a game too (kanban #4146)
        const t = p.market.terms;
        const deadline = t && t.resolveAfterCloseMs != null && t.deadlineAfterResolveMs != null
          ? Number(p.entryCloseMs) + Number(t.resolveAfterCloseMs) + Number(t.deadlineAfterResolveMs) : null;
        if (deadline === null || nowMs < deadline) {
          lines.push({ ...at('unverified'), text: `${head}: a seat says DISPUTED - UNVERIFIED (${deadline === null ? 'this market has no deadline' : `its deadline is in ${left(deadline - nowMs)}`})` });
          continue;
        }
      }
      // a contradiction is decided too: nothing is paid, every stake comes back at expiry - final (kanban #2903)
      lines.push({ ...at('disputed', { final: true }), text: `${head}: the attestors contradicted themselves, nothing is paid; your stake comes back at expiry` });
      continue;
    }
    const check = o.check || { verified: false, why: 'not checked yet' };
    if (!check.verified) {
      lines.push({ ...at('unverified'), text: `${head}: the seats say '${o.label}' - UNVERIFIED (${check.why})` });
      continue;
    }
    const row = o.table && o.table.rows ? o.table.rows.find((r) => r.entryId === p.entryIdHex) : null;
    // WHAT WAS SIGNED, as this page checked it: a scalar market's value and where it pays, a market on a game's source result,
    // else the attestors' outcome
    const signed = p.market.scalar ? `value ${scalarValueLine(check.value, p.market.scalar.unit)}${check.clamped !== undefined && check.clamped !== check.value ? ` (paid as ${scalarValueLine(check.clamped, p.market.scalar.unit)})` : ''} between ${scalarValueLine(p.market.scalar.low, p.market.scalar.unit)} and ${scalarValueLine(p.market.scalar.high, p.market.scalar.unit)} (${p.market.threshold} of ${p.market.attestors.length} attestors, verified)`
      : p.market.gameSource ? `'${check.label}' (source round ${String(p.sourceRoundIdHex || '').slice(0, 8)} ended ${check.value}, signed by its committee, verified)`
        : `'${check.label}' (${p.market.threshold} of ${p.market.attestors.length} attestors, verified)`;
    // AN ORDER THAT MATCHED NOBODY (measured 2026-10-17: two 14:00 orders held 0 shares and 0 cost in their round's
    // book on every seat, and the settlement table - filled positions only - had no row for them, so they stayed "waiting"): the page
    // read its position from the book after the close (`unfilled`); its stake comes back whole
    // THE BOOK SAID IT MATCHED NOBODY (kanban #3549, feedback #395): two seats' empty positions after the verified outcome - market-page.js keeps
    // that as a book claim of the whole stake, `unfilled`. The seats' table may still hold a row for the order (beside another unmatched one on the
    // other side), and the claim's +0 read as "Up won · +0" in Past orders; the stake came back whole, so it is a refund, P&L 0, with or without a row
    const bookUnfilled = !p.market.scalar && p.order && p.bookClaim && p.bookClaim.unfilled === true && BigInt(p.bookClaim.outMsat) === BigInt(p.stakeMsat);
    if (bookUnfilled) { lines.push({ ...at('refunded', { backMsat: String(p.stakeMsat) }), text: `${head}: ${signed} · your order matched nobody: its ${sats(p.stakeMsat)} sats come back whole` }); continue; }
    // NOT REFUNDED BEFORE IT IS IN THE WALLET (kanban #3009, feedback #347: "refunded ±0 final" 30 min while the 100 sat were still at the seats;
    // measured 2026-11-19: the row said refunded at 06:04Z, the collect credited the stake at 06:06Z): `stakeBack` false - this browser's collect
    // record of the order is still open - says the refund is on its way, not final; true (credited) or unknown (no record here) as before
    if (!row && p.unfilled && p.stakeBack === false) { lines.push(refundRow(p.stakeMsat, `${head}: ${signed} · your order matched nobody`)); continue; }
    if (!row && p.unfilled) { lines.push({ ...at('refunded', { backMsat: String(p.stakeMsat) }), text: `${head}: ${signed} · your order matched nobody: its ${sats(p.stakeMsat)} sats come back whole` }); continue; }
    if (!row && notPlaced) { lines.push(notPlacedRow()); continue; }
    if (!row) { lines.push({ ...at('unknown'), text: `${head}: ${signed} · your pick is not in the seats' table` }); continue; }
    // WON OR LOST, AND HOW MUCH, IS THE VERIFIED OUTCOME'S, NOT A SEAT'S TABLE (kanban #1615; #2153, #2221, #2299, #2354): `check` is
    // what this page verified, `o.table` is one seat's word. The page builds the table again from the table's own rows (each
    // entry's pick, stake, fee and donation) and the outcome - or a scalar market's value - it verified, by the same protocol rule the
    // seats use (pariMutuelTable / scalarPayoutTable), and reads won, payout, net, refunded and the losing pool from ITS table only.
    // A seat's table that differs from it in any of these - a truthy non-boolean `won`, a forged payout, a refund no rule makes, a
    // scalar share the value does not pay - or that cannot be rebuilt is shown as unverified, never as a result.
    const rebuilt = rebuildTable({ table: o.table, check, market: p.market, entryIdHex: p.entryIdHex, pick: p.pick, stakeMsat: p.stakeMsat, order: !!p.order });
    if (!rebuilt.ok) {
      lines.push({ ...at('unverified'), text: `${head}: ${signed} · the seats' table contradicts the verified outcome: what this pick is paid is UNVERIFIED (${rebuilt.why})` });
      continue;
    }
    const mine = rebuilt.row;
    // AN ORDER BOOK'S ORDER IS PAID BY THE BOOK, NOT BY THE PARI-MUTUEL TABLE (kanban #2902, feedback #140): an Up/Down round settles
    // by book-ledger bookSettlement - its shares at the outcome, less what its sells owe, plus its unspent budget - so its result and
    // its gain or loss are the book's (`p.bookClaim`, bookClaimOf over the seats' books, read by the page once the outcome is verified).
    // The table above still decides that the outcome is verified; with sells the pick's side alone no longer says won or lost
    if (!p.market.scalar && p.bookClaim && BigInt(p.stakeMsat) > 0n) {
      const put = BigInt(p.stakeMsat), out = BigInt(p.bookClaim.outMsat);
      lines.push({ ...at('settled', { payoutMsat: String(out), netMsat: String(put) }), text: `${head}: ${signed} · the book pays ${sats(out)} of your ${sats(put)} sats · ${out >= put ? `+${sats(out - put)}` : `-${sats(put - out)}`}${o.final ? '' : ' (final after the objection window)'}` });
      continue;
    }
    const won = mine.won;
    const net = mine.netMsat;
    const pay = mine.payoutMsat;
    // A FREE ROUND: nothing staked, so the pick was right or wrong and nothing more
    if (BigInt(p.stakeMsat) === 0n) lines.push({ ...at(won ? 'right' : 'wrong'), text: `${head}: ${signed} · ${won ? 'your pick was right' : 'your pick was wrong'} (free round)` });
    else if (rebuilt.table.refunded && p.stakeBack === false) lines.push(refundRow(net, `${head}: ${signed} · nobody picked it`));
    else if (rebuilt.table.refunded) lines.push({ ...at('refunded', { backMsat: String(net) }), text: `${head}: ${signed} · nobody picked it: your ${sats(net)} sats come back` });
    // NOBODY ON THE OTHER SIDE (measured live 2026-10-13: the first paid Up/Down window, one order alone, read "you won
    // 0 sats" while the seats claimed nothing - an order nobody took the other side of fills nothing, and its lock comes back whole)
    else if (!p.market.scalar && won && rebuilt.table.losingPoolMsat === 0n && p.stakeBack === false) lines.push(refundRow(mine.stakeMsat, `${head}: ${signed} · nobody took the other side`));
    else if (!p.market.scalar && won && rebuilt.table.losingPoolMsat === 0n) lines.push({ ...at('refunded', { backMsat: String(mine.stakeMsat) }), text: `${head}: ${signed} · nobody took the other side: your ${sats(mine.stakeMsat)} sats come back whole when the lock expires` });
    // AN ORDER IS WON OR LOST BY ITS BOOK, NEVER BY THE PARI-MUTUEL TABLE (kanban #3549, feedback #395): with the book not read (no seat answered
    // it, or not yet) the table's row said "Down won · -99 sats · final" for an order that matched nobody and came back whole. Until the book is
    // read the order's pay is unverified - not closed, not counted in the totals
    else if (!p.market.scalar && p.order) lines.push({ ...at('unverified'), text: `${head}: ${signed} · what this order is paid is the book's, and its book is not read yet` });
    // A SCALAR SIDE IS PAID ITS SHARE, not all or nothing: what came back, and the gain or the loss
    else if (p.market.scalar) lines.push({ ...at('settled', { payoutMsat: String(pay), netMsat: String(net) }), text: `${head}: ${signed} · '${label}' gets ${sats(pay)} of your ${sats(net)} sats · ${pay >= net ? `+${sats(pay - net)}` : `-${sats(net - pay)}`}${o.final ? '' : ' (final after the objection window)'}` });
    else if (won) lines.push({ ...at('won', { gainMsat: String(pay - net), payoutMsat: String(pay) }), text: `${head}: ${signed} · you won ${sats(pay - net)} sats${o.final ? '' : ' (final after the objection window)'}` });
    else lines.push({ ...at('lost', { lostMsat: String(net) }), text: `${head}: ${signed} · you lost ${sats(net)} sats` });
  }
  return lines;
}

/**
 * WHAT AN ORDER BOOK PAYS ONE ORDER (kanban #2902, feedback #140): `books` the seats' GET /book answers for the round, `outcome` the
 * verified outcome (0 / 1), `entryIdHex` the order and `stakeMsat` its whole lock (N + F). Each answer's positions settled by the
 * protocol's own bookSettlement; the order's gain is its winnings less its buys' cost and fee and its sells' debt and fee (an
 * answer carries no N or F - they only add the unspent budget back, which is no gain). Only an answer at least two seats gave,
 * byte for byte, and the most often given, counts: { outMsat, gainMsat } (outMsat = stake + gain), or null.
 */
export function bookClaimOf({ books, outcome, entryIdHex, stakeMsat }) {
  if (outcome !== 0 && outcome !== 1) return null;
  const said = new Map();
  for (const b of books || []) {
    const rows = b && Array.isArray(b.positions) ? b.positions : null;
    if (!rows || !rows.some((x) => x && x.entry === entryIdHex)) continue;
    const key = JSON.stringify(rows);
    said.set(key, (said.get(key) || 0) + 1);
  }
  const [best] = [...said.entries()].sort((a, b) => b[1] - a[1]);
  if (!best || best[1] < 2 || [...said.values()].filter((n) => n === best[1]).length > 1) return null;
  try {
    const positions = new Map(JSON.parse(best[0]).map((x) => {
      const cost = BigInt(x.cost), buyFee = BigInt(x.buyFee || 0);
      return [x.entry, { entry: x.entry, outcome: Number(x.outcome), N: cost, F: buyFee, cost, buyFee, shares: x.shares.map((v) => BigInt(v)),
        sellDebt: BigInt(x.sellDebt || 0), sellFee: BigInt(x.sellFee || 0) }];
    }));
    const row = bookSettlement({ positions, outcome }).claimed.find((r) => r.entry === entryIdHex);
    if (!row) return null;
    const me = positions.get(entryIdHex);
    const gain = row.outMsat - me.cost - me.buyFee;
    return { outMsat: String(BigInt(stakeMsat) + gain), gainMsat: String(gain) };
  } catch { return null; }
}

// AN ORDER'S OWN MESSAGES: what its session key signs to cancel it, or to sell its shares back, before the
// market resolves (protocol order-book.js) - here so the page's bundle carries them (the bundle takes no import aliases)
export function orderCancelId({ roundId, entryId }) { return cancelId({ roundId, entryId }); }
export function orderSellId({ roundId, entryId, outcome, price, sharesMsat, nonce }) { return sellId({ roundId, entryId, outcome, price, sharesMsat, nonce }); }
/** The order book's price scale: a limit price of PRICE_SCALE is certainty (1 sat per share). */
export const ORDER_PRICE_SCALE = Number(PRICE_SCALE);

/**
 * MY ORDERS, FROM THE SEATS (2026-10-17: "When I reload the page my open orders are gone and still no closed
 * orders"; "Have the open orders from the nodes not from local storage"): of a round's entries as its signer seats hold them
 * (`entries`: [{ idHex, bytes }], from GET /book's positions and resting buys, each fetched by GET /entry), the ones whose player key
 * is one this wallet makes for that round - `keys`: Map(player key hex -> order index), playerFor(round, seed, order) - read back
 * as orders: [{ entryIdHex, orderIndex, pick, limitPrice, orderExpiryMs, stakeMsat }]. An entry that does not decode, or is checked
 * under another id than the one it was asked by, is skipped.
 */
export function myOrdersFromEntries({ entries, keys }) {
  const out = [];
  for (const { idHex, bytes } of entries || []) {
    let e;
    try { e = decodeEntryContract(bytes); } catch { continue; }
    if (toHex(entryId(e)) !== String(idHex).toLowerCase()) continue;
    const order = keys.get(toHex(e.playerPubkey));
    if (order === undefined || e.limitPrice === undefined) continue;
    out.push({ entryIdHex: toHex(entryId(e)), orderIndex: order, pick: e.pick, limitPrice: Number(e.limitPrice), orderExpiryMs: String(e.orderExpiryMs || 0n), stakeMsat: String(e.stakeMsat) });
  }
  return out;
}
