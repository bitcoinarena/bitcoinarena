// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHAT A PLAYER LOCKED IN A ROUND, AS THE ROUND'S SEATS SIGN IT (spec ruling 19517 on kanban #6149; model spec/tla/slash-locked). A seat says only what
// it verified with the federation itself. Seats of one round can have verified different things (an entry come late, a lock one could not verify), and
// a statement needs a threshold over ONE amount: so a seat that has less is shown the lock of one that has more, asks the federation itself, and signs
// the larger amount from then on. That ends only while the federation still holds the lock: a lock some seats never saw and that is gone leaves the
// claim waiting (docs/STATE-MACHINES.md names what that costs).
// ONLY THE PLAYER'S OWN LOCK (spec rulings 19753 and 19760): anybody can lock money that refunds to a player's key. A lock counts here only where the
// player's round key signed its entry (entry-proof.js pocketEntryHolds), and a lock shown to another seat comes with that signature, and with the
// showing seat's own over the lock: whoever shows that seat's word again with another lock costs it nothing.
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { decodeRoundContract, decodeEntryContract, entryFederation, entryId as entryIdOf } from '../../arena-protocol/src/contracts.js';
import { pocketEntryHolds, playerSigOf } from '../../arena-protocol/src/entry-proof.js';
import { runsPocketRule, networkOf } from '../../arena-protocol/src/constants.js';
import { lockFieldsFromJson, lockFieldsMatchEntry } from '../../arena-protocol/src/stake-lock.js';
import { namedClaims, namedClaimKeys, arenaLockContractId, arenaLockMatchesEntry, lockStallBlocks } from '../../arena-protocol/src/arena-lock.js';
import { pocketLockedDigest, pocketLockedAskDigest, pocketLockShownDigest, pocketLockedStands } from '../../arena-protocol/src/pocket.js';
import { rateCallerOf } from './pocket-door.js';
import { POCKET_ROUND_KEPT_MS } from './round.js';

/**
 * The locks one seat shows that are checked with a federation at once, how many of its may fail in a minute, and how long it is not taken at its word
 * again for a player whose lock failed. Each is counted per showing seat, once it signed that lock, so one that makes locks up takes no lookup from
 * the others.
 */
const SHOWN_AT_ONCE = 4, SHOWN_FAIL_MOST = 60, SHOWN_AGAIN_MS = 60000;
/** What one seat of the census may ask here in a minute: a gathering asks a seat at most four times (SHOWN_AMOUNTS and one), and STATEMENTS_GAP_MS spaces them. */
export const SEAT_ASKS_PER_MINUTE = 1200;
/** An ask signed longer ago than this counts as a stranger's, and an address that sent so many badly signed ones has no more read in that minute. */
const ASK_FRESH_MS = 120000, BAD_ASKS_PER_MINUTE = 60;
/** The gap between two gatherings of one seat, how many run at once, and how long one goes on without a seat that did not answer in time. */
export const STATEMENTS_GAP_MS = 200;
const STATEMENTS_AT_ONCE = 8, SILENT_MS = 30000;
/** A seat that is busy is asked again after what it named, but no sooner than this. */
const BUSY_LEAST_MS = 5000;
/** The amounts one gathering shows to the seats that signed less: two dishonest seats can name two that no federation holds. */
const SHOWN_AMOUNTS = 3;

const isHex = (x, bytes) => typeof x === 'string' && x.length === bytes * 2 && /^[0-9a-f]*$/.test(x);
const amountOf = (stake, fee) => [stake, fee].reduce((sum, f) => sum + (f ? BigInt(f.amountMsat) : 0n), 0n);

/** So many a minute for each key: `left(key)` how long until it has one again (0: now), `take(key)` uses one. */
export function minuteBudget(most, { now = Date.now, keys = 4096 } = {}) {
  const used = new Map();
  const of = (key) => { const u = used.get(key); return u && now() - u.fromMs < 60000 ? u : null; };
  return {
    left(key) { const u = of(key); return u && u.n >= most ? u.fromMs + 60000 - now() : 0; },
    take(key) {
      const u = of(key);
      if (u) { u.n++; return; }
      used.delete(key);
      if (used.size >= keys) used.delete(used.keys().next().value);
      used.set(key, { fromMs: now(), n: 1 });
    },
  };
}

/**
 * WHOSE ASK IT IS at POST /pocket-locked: a census seat's own, signed for this seat, has a budget by its key; any other counts by its address (`stranger`,
 * an address limiter). `isSeat(key hex)`. -> { ok } or { ok: false, againMs }
 */
export function createAskDoor({ me, isSeat, stranger, verify, now = Date.now }) {
  const seats = minuteBudget(SEAT_ASKS_PER_MINUTE, { now }), bad = minuteBudget(BAD_ASKS_PER_MINUTE, { now });
  return function admits(address, o) {
    const who = rateCallerOf(address);
    const a = o?.asker, seat = String(a?.seat || '').toLowerCase();
    if (a && !bad.left(who) && isHex(seat, 32) && isHex(a.sig, 64) && isHex(o.round, 32) && isHex(o.player, 32) && Number.isSafeInteger(a.atMs) && Math.abs(now() - a.atMs) <= ASK_FRESH_MS && isSeat(seat)) {
      if (verify(fromHex(a.sig), pocketLockedAskDigest({ to: me, round: o.round, player: o.player, atMs: a.atMs }), fromHex(seat))) {
        const againMs = seats.left(seat);
        if (!againMs) seats.take(seat);
        return againMs ? { ok: false, againMs } : { ok: true };
      }
      bad.take(who);
    }
    return stranger.allow(address) ? { ok: true } : { ok: false, againMs: 60000 };
  };
}

/**
 * `round` the seat's Round, `sign(digest)` its key, `portOf(federation id)` the federation's port or null, `verify(sig, digest, key)`, `claimKeyOf(contract,
 * key)` the round's claim key at this seat if `key` is one of its committee's, else null (a round on stock locks).
 */
export function createPocketLocked({ round, sign, portOf, verify, claimKeyOf = () => null, fetchFn = fetch, now = Date.now, askMs = 5000 }) {
  const me = toHex(round.pubkey);
  // "round:player" being checked -> the seat that showed it; "round:player:seat" -> when what that seat showed last failed; each seat's failures of a minute
  const checking = new Map(), failed = new Map(), failures = minuteBudget(SHOWN_FAIL_MOST, { now });
  const silent = new Map();   // seat -> when it last did not answer in time

  /** The most this seat verified of what that player himself locked in that round, and the entry, his signature and the locks it rests on (none where another seat showed them). */
  function verified(rid, player) {
    let best = { msat: 0n };
    for (const { entryId } of round.entriesOfKey(rid, player)) {
      const stake = round.stakeLock(entryId)?.fields ?? null, fee = round.feeLock(entryId)?.fields ?? null, msat = amountOf(stake, fee);
      if (msat > best.msat && round.entrySignedByPlayer(entryId, player)) best = { msat, lock: { entry: toHex(round.entry(entryId)), playerSig: toHex(playerSigOf(round.entryProof(entryId))), stake, fee } };
    }
    const row = round.db.prepare('SELECT amount_msat FROM pocket_locks_shown WHERE round_id = ? AND player = ?').get(rid, player);
    return row && BigInt(row.amount_msat) > best.msat ? { msat: BigInt(row.amount_msat) } : best;
  }

  /** Whether the federation holds the locks shown, and that player signed for them in that round: as verifyStakeLock, but for how fresh a lock is. */
  async function holds(contract, rid, player, { lock, amountMsat }) {
    const entry = decodeEntryContract(fromHex(lock.entry));
    if (toHex(entry.roundId) !== toHex(rid) || toHex(entry.playerPubkey) !== toHex(player)) return false;
    if (!isHex(lock.playerSig, 64) || !pocketEntryHolds({ entryId: entryIdOf(entry), playerPubkey: player, sig: fromHex(lock.playerSig), verify })) return false;
    const fed = entryFederation(contract, entry);
    const locks = [['stake', lock.stake, entry.stakeLockOutpoint], ['fee', lock.fee, entry.feeLockOutpoint]].filter(([, fields]) => fields)
      .map(([kind, fields, outpoint]) => ({ kind, outpoint, fields: lockFieldsFromJson(fields) }));
    if (!fed.ok || String(locks.reduce((sum, l) => sum + l.fields.amountMsat, 0n)) !== amountMsat) return false;
    // A ROUND ON STOCK LOCKS (kanban #6677; testnet4 has no others): the claim key is the committee's own, and the federation tells what it holds by its id
    if (!namedClaims(contract)) {
      if (!locks.every(({ kind, fields }) => !fields.arena && lockFieldsMatchEntry({ lock: fields, entry, kind, claimPk: claimKeyOf(contract, fields.claimPk), expiryBlocks: contract.stakeExpiryBlocks }).ok)) return false;
      const port = await portOf(fed.federationId);
      for (const { fields, outpoint } of locks) {
        const [st, id] = await Promise.all([port.status(outpoint), port.contractId(fields)]);
        if (!st?.stored || String(st.stored.contractId) !== String(id)) return false;
      }
      return true;
    }
    const { seatKeys, threshold } = namedClaimKeys(contract), stallBlocks = lockStallBlocks(networkOf(contract.networkId));
    for (const { kind, fields } of locks)
      if (!fields.arena || !arenaLockMatchesEntry({ lock: fields, entry, kind, roundId: rid, seatKeys, threshold, height: 0, expiryBlocks: contract.stakeExpiryBlocks, stallBlocks }).ok) return false;
    const port = await portOf(fed.federationId);
    for (const { fields, outpoint } of locks) {
      const st = await port.arenaStatus(outpoint);
      if (String(st?.stored?.contractId) !== toHex(arenaLockContractId(fields))) return false;
    }
    return true;
  }

  async function takeShown(contract, rid, player, shown) {
    const seat = String(shown.seat || ''), key = `${toHex(rid)}:${toHex(player)}`, from = `${key}:${seat}`;
    if (checking.has(key) || now() - failed.get(from) < SHOWN_AGAIN_MS || failures.left(seat)) return;
    if ([...checking.values()].filter((s) => s === seat).length >= SHOWN_AT_ONCE) return;
    // only another seat of the round has a lock looked up at the federation, so no stranger does
    if (seat === me || !contract.nodes.some((k) => toHex(k) === seat) || !isHex(shown.sig, 64) || !/^\d{1,19}$/.test(String(shown.amountMsat)) || !shown.lock) return;
    const about = { networkId: contract.networkId, round: rid, player, amountMsat: shown.amountMsat };
    if (!isHex(shown.lockSig, 64) || !verify(fromHex(shown.sig), pocketLockedDigest(about), fromHex(seat)) || !verify(fromHex(shown.lockSig), pocketLockShownDigest({ ...about, lock: shown.lock }), fromHex(seat))) return;
    checking.set(key, seat);
    let good = false;
    try { good = await holds(contract, rid, player, shown); } catch { good = false; } finally { checking.delete(key); }
    if (good) {
      // this row may be all this seat knows of that player in a round nobody entered here: the round stays as long as a claim of a ticket of now can come (kanban #6563)
      round.keepPocketRound(rid, now() + POCKET_ROUND_KEPT_MS, seat);
      round.db.prepare('INSERT INTO pocket_locks_shown (round_id, player, amount_msat) VALUES (?, ?, ?) ON CONFLICT (round_id, player) DO UPDATE SET amount_msat = excluded.amount_msat').run(rid, player, String(shown.amountMsat));
      return;
    }
    if (failed.size >= 4096) failed.delete(failed.keys().next().value);
    failed.set(from, now());
    failures.take(seat);
  }

  /**
   * POST /pocket-locked { round, player, shown? }: this seat's word on what that player locked. `shown` another seat's word with its lock: a seat that
   * has less asks the federation first. { status, body: { ok, seat, amountMsat, sig, lock?, lockSig? } or { ok: false, why, untilMs? } }
   */
  async function word(o) {
    if (!isHex(o?.round, 32) || !isHex(o?.player, 32)) return { status: 400, body: { ok: false, why: 'JSON { round, player (64 hex each), shown? }' } };
    const rid = fromHex(o.round), player = fromHex(o.player), row = round.get(rid);
    const contract = row ? decodeRoundContract(new Uint8Array(row.contract)) : null;
    if (!contract || !runsPocketRule(contract.protocolVersion) || !(contract.nodes || []).some((k) => toHex(k) === me)) return { status: 409, body: { ok: false, why: 'this seat does not sit on that round' } };
    const untilMs = Number(contract.entryCloseMs) + Number(round.entryCloseGraceMs ?? 0);
    if (now() <= untilMs) return { status: 409, body: { ok: false, untilMs, why: 'that round still takes locks: what was locked is signed after its entry close' } };
    let own = verified(rid, player);
    if (o.shown && /^\d{1,19}$/.test(String(o.shown.amountMsat)) && BigInt(o.shown.amountMsat) > own.msat) { await takeShown(contract, rid, player, o.shown); own = verified(rid, player); }
    const about = { networkId: contract.networkId, round: rid, player, amountMsat: String(own.msat) };
    return { status: 200, body: { ok: true, seat: me, amountMsat: about.amountMsat, sig: toHex(sign(pocketLockedDigest(about))),
      ...(own.lock && { lock: own.lock, lockSig: toHex(sign(pocketLockShownDigest({ ...about, lock: own.lock }))) }) } };
  }

  /**
   * The statement with the largest amount the round's seats sign now. `t` { round, player, hoster (hex), networkId, seatings: [{ nodes, need, seating? }] },
   * `bases` seat hex -> its address. Every seat of any seating is asked, and it stands where one seating bears it.
   * -> { locked: { amountMsat, sigs, seating? } or null, againMs? }: `againMs` where a seat was too busy to answer
   */
  async function gather(t, bases) {
    const about = { networkId: t.networkId, round: t.round, player: t.player, hoster: t.hoster, verify };
    const seats = [...new Set(t.seatings.flatMap((s) => s.nodes.map((k) => (typeof k === 'string' ? k : toHex(k)))))]
      .filter((k) => k !== t.hoster && (k === me || (bases.get(k) && !(now() - silent.get(k) < SILENT_MS))));
    const words = new Map(), said = new Map();   // seat -> its last word; amount -> every seat's signature over it
    let againMs = 0;
    const answer = async (seat, o, waitMs) => {
      if (seat === me) return (await word(o)).body;
      const atMs = Math.floor(now()), sig = toHex(sign(pocketLockedAskDigest({ to: seat, round: t.round, player: t.player, atMs })));
      const r = await fetchFn(`${bases.get(seat)}/pocket-locked`, { method: 'POST', body: JSON.stringify({ ...o, asker: { seat: me, atMs, sig } }), signal: AbortSignal.timeout(waitMs) });
      const got = await r.json();
      silent.delete(seat);
      // busy is no answer and no silence: it says when to come back
      if (r.status === 429) againMs = Math.max(againMs, BUSY_LEAST_MS, Math.min(Number(got.againMs) || 0, 60000));
      return got;
    };
    const ask = async (seat, shown) => {
      try {
        const got = await answer(seat, { round: t.round, player: t.player, ...(shown && { shown }) }, shown ? 4 * askMs : askMs);
        if (!got.ok || !/^\d{1,19}$/.test(String(got.amountMsat)) || !verify(fromHex(String(got.sig)), pocketLockedDigest({ ...about, amountMsat: got.amountMsat }), fromHex(seat))) return;
        words.set(seat, { ...got, seat });
        said.set(got.amountMsat, [...(said.get(got.amountMsat) || []), { seat, sig: got.sig }]);
      } catch (e) { if (e?.name === 'TimeoutError' && !shown) silent.set(seat, now()); }
    };
    const best = () => {
      const stand = [...said].flatMap(([amountMsat, sigs]) => t.seatings.map(({ nodes, need, seating }) => ({ ...pocketLockedStands({ amountMsat, sigs }, { ...about, seats: nodes, need }), seating })))
        .filter((s) => s.ok).sort((a, b) => (BigInt(a.amountMsat) > BigInt(b.amountMsat) ? -1 : 1));
      return stand.length ? { amountMsat: stand[0].amountMsat, sigs: stand[0].sigs, ...(stand[0].seating && { seating: stand[0].seating }) } : null;
    };
    await Promise.all(seats.map((s) => ask(s)));
    const larger = (a, b) => BigInt(a.amountMsat) > BigInt(b?.amountMsat ?? -1);
    const shown = new Set();
    for (const w of [...words.values()].filter((x) => x.lock).sort((a, b) => (larger(a, b) ? -1 : 1))) {
      const have = best();
      if (shown.has(w.amountMsat) || shown.size >= SHOWN_AMOUNTS || (have && !larger(w, have))) continue;
      shown.add(w.amountMsat);
      await Promise.all(seats.filter((s) => larger(w, words.get(s))).map((s) => ask(s, { seat: w.seat, amountMsat: w.amountMsat, sig: w.sig, lock: w.lock, lockSig: w.lockSig })));
    }
    return { locked: best(), ...(againMs && { againMs }) };
  }

  return { word, gather, verifiedMsat: (rid, player) => verified(rid, player).msat };
}

/**
 * WHO GATHERS A STATEMENT AGAIN, AND WHEN: `seek(proof hex, ticket id)` -> null once there is nothing left to gather, the earliest time to try again, or
 * { againMs } where a seat was busy: then after that, and twice as long each time in a row it is. Else a minute after the first try, then twice as long
 * each time. Neither wait is over an hour.
 * One starts every STATEMENTS_GAP_MS at most, so a seat's asks stay under what every other seat gives it (SEAT_ASKS_PER_MINUTE).
 */
export function createStatementSeeker({ seek, firstMs = 60000, mostMs = 3600000, gapMs = STATEMENTS_GAP_MS, now = Date.now }) {
  const due = new Map();   // proof and ticket id -> { proofHex, id, atMs, tries, putOff, busy }
  let busy = 0, stopped = false, startedMs = -Infinity, soon = null;
  async function run(key, d) {
    d.busy = true; busy++;
    const next = await Promise.resolve(seek(d.proofHex, d.id)).catch(() => 0);
    busy--; d.busy = false;
    if (next === null) due.delete(key);
    else if (next.againMs) d.atMs = now() + Math.min(mostMs, next.againMs * 2 ** d.putOff++);
    else { d.atMs = Math.max(next, now() + Math.min(mostMs, firstMs * 2 ** d.tries)); d.tries = next > now() ? 0 : d.tries + 1; d.putOff = 0; }
    kick();
  }
  function kick() {
    if (stopped || soon || busy >= STATEMENTS_AT_ONCE) return;
    for (const [key, d] of due) {
      if (d.busy || d.atMs > now()) continue;
      const waitMs = startedMs + gapMs - now();
      if (waitMs > 0) { soon = setTimeout(() => { soon = null; kick(); }, waitMs); if (soon.unref) soon.unref(); return; }
      startedMs = now();
      run(key, d);
      if (busy >= STATEMENTS_AT_ONCE) return;
    }
  }
  const timer = setInterval(kick, Math.min(5000, firstMs));
  if (timer.unref) timer.unref();
  return {
    want(proofHex, id) { const key = `${proofHex} ${id}`; if (!due.has(key)) due.set(key, { proofHex, id, atMs: now(), tries: 0, putOff: 0, busy: false }); kick(); },
    stop() { stopped = true; clearInterval(timer); clearTimeout(soon); },
  };
}
