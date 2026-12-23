// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHAT A PLAYER LOCKED IN A ROUND, AS THE ROUND'S SEATS SIGN IT (spec ruling 19517 on kanban #6149; model spec/tla/slash-locked). A seat says only what
// it verified with the federation itself. Seats of one round can have verified different things (an entry come late, a lock one could not verify), and
// a statement needs a threshold over ONE amount: so a seat that has less is shown the lock of one that has more, asks the federation itself, and signs
// the larger amount from then on. That ends only while the federation still holds the lock: a lock some seats never saw and that is gone leaves the
// claim waiting (docs/STATE-MACHINES.md names what that costs).
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { decodeRoundContract, decodeEntryContract, entryFederation } from '../../arena-protocol/src/contracts.js';
import { runsPocketRule, networkOf } from '../../arena-protocol/src/constants.js';
import { lockFieldsFromJson } from '../../arena-protocol/src/stake-lock.js';
import { namedClaimKeys, arenaLockContractId, arenaLockMatchesEntry, lockStallBlocks } from '../../arena-protocol/src/arena-lock.js';
import { pocketLockedDigest, pocketLockedStands } from '../../arena-protocol/src/pocket.js';

/** The locks shown to this seat that it checks with a federation at once, and how long it takes none again from a seat whose lock for that player failed. */
const SHOWN_AT_ONCE = 4, SHOWN_AGAIN_MS = 60000;
/** The amounts one gathering shows to the seats that signed less: two dishonest seats can name two that no federation holds. */
const SHOWN_AMOUNTS = 3;

const isHex = (x, bytes) => typeof x === 'string' && x.length === bytes * 2 && /^[0-9a-f]*$/.test(x);
const amountOf = (stake, fee) => [stake, fee].reduce((sum, f) => sum + (f ? BigInt(f.amountMsat) : 0n), 0n);

/**
 * `round` the seat's Round, `sign(digest)` its key, `portOf(federation id)` the federation's port or null, `verify(sig, digest, key)`.
 */
export function createPocketLocked({ round, sign, portOf, verify, fetchFn = fetch, now = Date.now, askMs = 5000 }) {
  const me = toHex(round.pubkey);
  const checking = new Set(), failed = new Map();   // "round:player" being checked; "round:player:seat" -> when what that seat showed last failed

  /** The most this seat verified for that player in that round, and the entry and locks it rests on (none where another seat showed them). */
  function verified(rid, player) {
    let best = { msat: 0n };
    for (const { entryId } of round.entriesOfKey(rid, player)) {
      const stake = round.stakeLock(entryId)?.fields ?? null, fee = round.feeLock(entryId)?.fields ?? null, msat = amountOf(stake, fee);
      if (msat > best.msat) best = { msat, lock: { entry: toHex(round.entry(entryId)), stake, fee } };
    }
    const row = round.db.prepare('SELECT amount_msat FROM pocket_locks_shown WHERE round_id = ? AND player = ?').get(rid, player);
    return row && BigInt(row.amount_msat) > best.msat ? { msat: BigInt(row.amount_msat) } : best;
  }

  /** Whether the federation holds the locks shown, and they are that player's in that round: as verifyStakeLock, but for how fresh a lock is. */
  async function holds(contract, rid, player, { lock, amountMsat }) {
    const entry = decodeEntryContract(fromHex(lock.entry));
    if (toHex(entry.roundId) !== toHex(rid) || toHex(entry.playerPubkey) !== toHex(player)) return false;
    const { seatKeys, threshold } = namedClaimKeys(contract), fed = entryFederation(contract, entry);
    const locks = [['stake', lock.stake, entry.stakeLockOutpoint], ['fee', lock.fee, entry.feeLockOutpoint]].filter(([, fields]) => fields)
      .map(([kind, fields, outpoint]) => ({ kind, outpoint, fields: lockFieldsFromJson(fields) }));
    if (!fed.ok || String(locks.reduce((sum, l) => sum + l.fields.amountMsat, 0n)) !== amountMsat) return false;
    const stallBlocks = lockStallBlocks(networkOf(contract.networkId));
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
    if (checking.has(key) || checking.size >= SHOWN_AT_ONCE || now() - failed.get(from) < SHOWN_AGAIN_MS) return;
    // only another seat of the round has a lock looked up at the federation, so no stranger does
    if (seat === me || !contract.nodes.some((k) => toHex(k) === seat) || !isHex(shown.sig, 64) || !/^\d{1,19}$/.test(String(shown.amountMsat)) || !shown.lock) return;
    if (!verify(fromHex(shown.sig), pocketLockedDigest({ networkId: contract.networkId, round: rid, player, amountMsat: shown.amountMsat }), fromHex(seat))) return;
    checking.add(key);
    let good = false;
    try { good = await holds(contract, rid, player, shown); } catch { good = false; } finally { checking.delete(key); }
    if (good) {
      round.db.prepare('INSERT INTO pocket_locks_shown (round_id, player, amount_msat) VALUES (?, ?, ?) ON CONFLICT (round_id, player) DO UPDATE SET amount_msat = excluded.amount_msat').run(rid, player, String(shown.amountMsat));
      return;
    }
    if (failed.size >= 4096) failed.delete(failed.keys().next().value);
    failed.set(from, now());
  }

  /**
   * POST /pocket-locked { round, player, shown? }: this seat's word on what that player locked. `shown` another seat's word with its lock: a seat that
   * has less asks the federation first. { status, body: { ok, seat, amountMsat, sig, lock? } or { ok: false, why, untilMs? } }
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
    const amountMsat = String(own.msat);
    return { status: 200, body: { ok: true, seat: me, amountMsat, sig: toHex(sign(pocketLockedDigest({ networkId: contract.networkId, round: rid, player, amountMsat }))), ...(own.lock && { lock: own.lock }) } };
  }

  /**
   * The statement with the largest amount the round's seats sign now. `t` { round, player, hoster (hex), networkId, seats (keys), need }, `bases` seat hex ->
   * its address. -> { amountMsat, sigs } or null
   */
  async function gather(t, bases) {
    const about = { networkId: t.networkId, round: t.round, player: t.player, hoster: t.hoster, seats: t.seats, need: t.need, verify };
    const seats = [...new Set(t.seats.map((k) => toHex(k)))].filter((k) => k !== t.hoster && (k === me || bases.get(k)));
    const words = new Map(), said = new Map();   // seat -> its last word; amount -> every seat's signature over it
    const ask = async (seat, shown) => {
      try {
        const o = { round: t.round, player: t.player, ...(shown && { shown }) };
        const got = seat === me ? (await word(o)).body : await (await fetchFn(`${bases.get(seat)}/pocket-locked`, { method: 'POST', body: JSON.stringify(o), signal: AbortSignal.timeout(shown ? 4 * askMs : askMs) })).json();
        if (!got.ok || !/^\d{1,19}$/.test(String(got.amountMsat)) || !verify(fromHex(String(got.sig)), pocketLockedDigest({ ...about, amountMsat: got.amountMsat }), fromHex(seat))) return;
        words.set(seat, { ...got, seat });
        said.set(got.amountMsat, [...(said.get(got.amountMsat) || []), { seat, sig: got.sig }]);
      } catch { /* a silent seat */ }
    };
    const best = () => {
      const stand = [...said].map(([amountMsat, sigs]) => pocketLockedStands({ amountMsat, sigs }, about)).filter((s) => s.ok).sort((a, b) => (BigInt(a.amountMsat) > BigInt(b.amountMsat) ? -1 : 1));
      return stand.length ? { amountMsat: stand[0].amountMsat, sigs: stand[0].sigs } : null;
    };
    await Promise.all(seats.map((s) => ask(s)));
    const larger = (a, b) => BigInt(a.amountMsat) > BigInt(b?.amountMsat ?? -1);
    const shown = new Set();
    for (const w of [...words.values()].filter((x) => x.lock).sort((a, b) => (larger(a, b) ? -1 : 1))) {
      const have = best();
      if (shown.has(w.amountMsat) || shown.size >= SHOWN_AMOUNTS || (have && !larger(w, have))) continue;
      shown.add(w.amountMsat);
      await Promise.all(seats.filter((s) => larger(w, words.get(s))).map((s) => ask(s, { seat: w.seat, amountMsat: w.amountMsat, sig: w.sig, lock: w.lock })));
    }
    return best();
  }

  return { word, gather, verifiedMsat: (rid, player) => verified(rid, player).msat };
}

/**
 * WHO GATHERS A STATEMENT AGAIN, AND WHEN: `seek(proof hex, ticket id)` -> null once there is nothing left to gather, or the earliest time to try again.
 * A minute after the first try, then twice as long each time up to an hour, at most eight at once.
 */
export function createStatementSeeker({ seek, firstMs = 60000, mostMs = 3600000, now = Date.now }) {
  const due = new Map();   // ticket id -> { proofHex, atMs, tries, busy }
  let busy = 0, stopped = false;
  async function run(id, d) {
    d.busy = true; busy++;
    const next = await Promise.resolve(seek(d.proofHex, id)).catch(() => 0);
    busy--; d.busy = false;
    if (next === null) due.delete(id);
    else { d.atMs = Math.max(next, now() + Math.min(mostMs, firstMs * 2 ** d.tries)); d.tries = next > now() ? 0 : d.tries + 1; }
    kick();
  }
  function kick() {
    if (stopped) return;
    for (const [id, d] of due) { if (busy >= 8) return; if (!d.busy && d.atMs <= now()) run(id, d); }
  }
  const timer = setInterval(kick, Math.min(5000, firstMs));
  if (timer.unref) timer.unref();
  return {
    want(proofHex, id) { if (!due.has(id)) due.set(id, { proofHex, atMs: now(), tries: 0, busy: false }); kick(); },
    stop() { stopped = true; clearInterval(timer); },
  };
}
