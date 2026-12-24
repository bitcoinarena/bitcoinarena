// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHICH CLAIM A PAYOUT LIST MUST CARRY WHERE THE HOLDERS CANNOT JUDGE IT ALIKE (kanban #6149; model spec/tla/slash-disputed). A ticket can stand at one
// honest holder and be unreadable at another (a round seated by an early reseat shows no certificate), and each would refuse the other's whole list.
// So a holder that judged a claim says so with its key, and the words of holders with enough shares to sign the payout decide it for everyone: with
// them a holder takes a claim it cannot judge itself, and without them nobody insists on it. They are the same shares that could sign any payout, so
// nothing is paid on fewer than before; and a claim every honest holder can judge always finds them, so no asker can leave it out.
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { slashClaimWordDigest } from '../../arena-protocol/src/served-file.js';

/** The most words of one claim that are read. */
const WORDS_READ = 256;
/** How long who holds the census key is kept, and how long one that did not answer in time is asked nothing. */
const BEARERS_MS = 60000, SILENT_MS = 30000;

/**
 * `me` this seat's key hex, `sign(digest)`, `verify(sig, digest, key)`; `bearersOf(proof hex)` -> [{ shares: Map(node hex -> shares), need }] for each census
 * key that holds money of the slash, empty where it is not read here; `basesOf(proof hex)` -> Map(node hex -> address); `post(base, body, signal)` -> the
 * answer of POST /slash-claim there.
 */
export function createClaimWords({ me, sign, verify, bearersOf, basesOf, post, now = Date.now, askMs = 8000 }) {
  const bearers = new Map(), silent = new Map(), asking = new Map();
  const digestOf = (proofHex, id, lockedMsat) => slashClaimWordDigest({ slashId: proofHex, ticketId: id, lockedMsat });
  const enough = (keys, words) => keys.some((k) => words.reduce((n, w) => n + (k.shares.get(w.seat) || 0), 0) >= k.need);
  const word = (proofHex, id, lockedMsat) => ({ seat: me, sig: toHex(sign(digestOf(proofHex, id, lockedMsat))) });

  async function keysOf(proofHex) {
    const had = bearers.get(proofHex);
    if (had && now() - had.atMs < BEARERS_MS) return had.keys;
    const keys = await bearersOf(proofHex);
    if (keys.length) { if (bearers.size >= 256) bearers.delete(bearers.keys().next().value); bearers.set(proofHex, { atMs: now(), keys }); }
    return keys;
  }
  const stands = (proofHex, id, lockedMsat, { seat, sig }) => {
    try { return verify(fromHex(sig), digestOf(proofHex, id, lockedMsat), fromHex(seat)) === true; } catch { return false; }
  };

  /** As many of `words` as decide the claim, or null. An honest list holds only good ones, so the first bad one ends it. */
  async function decisive(proofHex, id, lockedMsat, words) {
    const keys = await keysOf(proofHex), good = new Map();
    for (const w of words.slice(0, WORDS_READ)) {
      const said = { seat: String(w?.seat || '').toLowerCase(), sig: String(w?.sig || '').toLowerCase() };
      if (good.has(said.seat) || !keys.some((k) => k.shares.has(said.seat))) continue;
      if (!stands(proofHex, id, lockedMsat, said)) return null;
      good.set(said.seat, said);
      if (enough(keys, [...good.values()])) return [...good.values()];
    }
    return null;
  }

  /**
   * Asks every holder of the census key for its word on a claim this seat holds: `claim` as POST /slash-claim takes it, `own` whether this seat judged it
   * itself. -> { words } once they decide it, { words: null } where every holder was asked and they do not, null where the holders are not read here.
   */
  function gather(proofHex, { id, lockedMsat, claim, own }) {
    const name = `${proofHex}:${id}:${lockedMsat}`;
    if (!asking.has(name)) asking.set(name, ask(proofHex, { id, lockedMsat, claim, own }).finally(() => asking.delete(name)));
    return asking.get(name);
  }
  async function ask(proofHex, { id, lockedMsat, claim, own }) {
    const keys = await keysOf(proofHex), bases = await basesOf(proofHex);
    if (!keys.length) return null;
    const words = own ? [word(proofHex, id, lockedMsat)] : [], body = JSON.stringify({ slash: proofHex, ...claim, word: true });
    const seats = [...new Set(keys.flatMap((k) => [...k.shares.keys()]))].filter((s) => s !== me && bases.get(s) && !(now() - silent.get(s) < SILENT_MS));
    await new Promise((done) => {
      let left = seats.length;
      if (!left || enough(keys, words)) done();
      for (const seat of seats) {
        post(bases.get(seat), body, AbortSignal.timeout(askMs)).then((got) => {
          const said = { seat, sig: String(got?.word?.sig || '').toLowerCase() };
          if (stands(proofHex, id, lockedMsat, said)) words.push(said);
        }).catch((e) => { if (e?.name === 'TimeoutError') silent.set(seat, now()); })
          .finally(() => { left--; if (!left || enough(keys, words)) done(); });
      }
    });
    return { words: enough(keys, words) ? [...words] : null };
  }

  return { word, decisive, gather };
}
