// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHICH CLAIM A PAYOUT LIST MUST CARRY WHERE THE HOLDERS CANNOT JUDGE IT ALIKE, AND AT WHICH AMOUNT (kanban #6149, spec ruling 20636; models
// spec/tla/slash-disputed, slash-grown). A ticket can stand at one honest holder and be unreadable at another (a round seated by an early reseat shows no
// certificate), and each would refuse the other's whole list. Two questions, with separate answers:
// IS THE CLAIM REAL: a holder that judged the ticket says so with its key, over the slash and the ticket alone, and the words of holders with enough
// shares to sign the payout decide it for everyone: with them a holder takes a claim it cannot judge, and without them nobody insists on it. They are
// the same shares that could sign any payout; a claim every honest holder can judge always finds them; and a statement that grows leaves them standing.
// WHAT WAS LOCKED: the largest statement of the round's seats. A holder that cannot read one takes the amount of the statement that holders with one
// share more than a payout can do without attest: of any such holders one is honest and read it. Each attests the one statement it holds, by its hash.
// SEVERAL CENSUS KEYS can hold money of one slash: the holders of any one of them decide, each key by its own shares. Not modelled.
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { slashClaimWordDigest, slashClaimLockedDigest } from '../../arena-protocol/src/served-file.js';

/** The most words, or attestations, of one claim that are read. */
const WORDS_READ = 256;
/** How long who holds the census key is kept, and how long one that did not answer in time is asked nothing. */
const BEARERS_MS = 60000, SILENT_MS = 30000;

/**
 * `me` this seat's key hex, `sign(digest)`, `verify(sig, digest, key)`; `bearersOf(proof hex)` -> [{ shares: Map(node hex -> shares), need }] for each census
 * key that holds money of the slash, every holder of it named, empty where it is not read here; `basesOf(proof hex)` -> Map(node hex -> address);
 * `post(base, body, signal)` -> the answer of POST /slash-claim there.
 */
export function createClaimWords({ me, sign, verify, bearersOf, basesOf, post, now = Date.now, askMs = 8000 }) {
  const bearers = new Map(), silent = new Map(), asking = new Map();
  const wordDigest = (proofHex, id) => slashClaimWordDigest({ slashId: proofHex, ticketId: id });
  const lockedDigest = (proofHex, id, { hash, amountMsat }) => slashClaimLockedDigest({ slashId: proofHex, ticketId: id, statement: hash, lockedMsat: amountMsat });
  const sharesOf = (k, said) => said.reduce((n, w) => n + (k.shares.get(w.seat) || 0), 0);
  const enough = (keys, words) => keys.some((k) => sharesOf(k, words) >= k.need);
  const attesting = (keys, attests) => keys.some((k) => sharesOf(k, attests) > [...k.shares.values()].reduce((a, b) => a + b, 0) - k.need);
  const word = (proofHex, id) => ({ seat: me, sig: toHex(sign(wordDigest(proofHex, id))) });
  /** This seat's attestation of a statement it read itself: `locked` { amountMsat, hash }. */
  const attest = (proofHex, id, { amountMsat, hash }) => ({ seat: me, sig: toHex(sign(lockedDigest(proofHex, id, { amountMsat, hash }))), amountMsat, hash });
  /** What travels of a statement an attestation can name, or null. */
  const named = (locked) => {
    const l = { amountMsat: String(locked?.amountMsat ?? ''), hash: String(locked?.hash ?? '').toLowerCase() };
    return /^(0|[1-9]\d{0,18})$/.test(l.amountMsat) && /^[0-9a-f]{64}$/.test(l.hash) ? l : null;
  };

  async function keysOf(proofHex) {
    const had = bearers.get(proofHex);
    if (had && now() - had.atMs < BEARERS_MS) return had.keys;
    const keys = await bearersOf(proofHex);
    if (keys.length) { if (bearers.size >= 256) bearers.delete(bearers.keys().next().value); bearers.set(proofHex, { atMs: now(), keys }); }
    return keys;
  }
  const signed = (digest, { seat, sig }) => {
    try { return verify(fromHex(sig), digest, fromHex(seat)) === true; } catch { return false; }
  };
  /**
   * As many of `list`, each holder's once and over `digest`, as `reach` takes, or null. An honest list holds only good ones, so the first bad one ends
   * it; `every`: the list is of several senders, one of each, and a bad one is passed over.
   */
  async function reached(proofHex, digest, list, reach, every = false) {
    const keys = await keysOf(proofHex), good = new Map();
    for (const w of (Array.isArray(list) ? list : []).slice(0, WORDS_READ)) {
      if (typeof w?.seat !== 'string') continue;   // an object there threw out of the whole list, the honest words with it (kanban #6184)
      const said = { seat: w.seat.toLowerCase(), sig: typeof w.sig === 'string' ? w.sig.toLowerCase() : '' };
      if (good.has(said.seat) || !keys.some((k) => k.shares.has(said.seat))) continue;
      if (!signed(digest, said)) { if (every) continue; return null; }
      good.set(said.seat, said);
      if (reach(keys, [...good.values()])) return [...good.values()];
    }
    return null;
  }
  /** As many of `words` as say the claim is real for everyone, or null. */
  const decisive = (proofHex, id, words) => reached(proofHex, wordDigest(proofHex, id), words, enough);
  /**
   * A statement as it travels, { amountMsat, hash, attests }, where enough holders attest that very one: { amountMsat, hash, sigs: [], attests }, the
   * signatures of the round's seats left out as nobody here read them, or null. `every` as `reached` takes it.
   */
  async function attested(proofHex, id, locked, { every = false } = {}) {
    const l = named(locked), attests = l && await reached(proofHex, lockedDigest(proofHex, id, l), locked.attests, attesting, every);
    return attests ? { ...l, sigs: [], attests } : null;
  }

  /**
   * Asks every holder of the census key about a claim this seat holds: `claim` as POST /slash-claim takes it, `own` whether this seat judged its ticket
   * itself. -> { words: those that say it is real, or null, locked: the largest statement enough of them attest, or null }, once every holder was asked;
   * null where the holders are not read here. A seat that judged the ticket reads the statement too: its ask ends with the words, and `locked` is null.
   */
  function gather(proofHex, { id, claim, own }) {
    const name = `${proofHex}:${id}`;
    if (!asking.has(name)) asking.set(name, ask(proofHex, { id, claim, own }).finally(() => asking.delete(name)));
    return asking.get(name);
  }
  async function ask(proofHex, { id, claim, own }) {
    const keys = await keysOf(proofHex), bases = await basesOf(proofHex);
    if (!keys.length) return null;
    const words = own ? [word(proofHex, id)] : [], stated = new Map(), body = JSON.stringify({ slash: proofHex, ...claim, word: true });
    const seats = [...new Set(keys.flatMap((k) => [...k.shares.keys()]))].filter((s) => s !== me && bases.get(s) && !(now() - silent.get(s) < SILENT_MS));
    const ended = () => own && enough(keys, words);
    await new Promise((done) => {
      let left = seats.length;
      if (!left || ended()) done();
      for (const seat of seats) {
        post(bases.get(seat), body, AbortSignal.timeout(askMs)).then((got) => {
          const said = { seat, sig: String(got?.word?.sig || '').toLowerCase() };
          if (signed(wordDigest(proofHex, id), said)) words.push(said);
          const l = named(got?.attest), by = { seat, sig: String(got?.attest?.sig || '').toLowerCase() };
          if (!l || !signed(lockedDigest(proofHex, id, l), by)) return;
          const at = `${l.hash}:${l.amountMsat}`;
          stated.set(at, { ...l, attests: [...(stated.get(at)?.attests || []), by] });
        }).catch((e) => { if (e?.name === 'TimeoutError') silent.set(seat, now()); })
          .finally(() => { left--; if (!left || ended()) done(); });
      }
    });
    const most = own ? null : [...stated.values()].filter((l) => attesting(keys, l.attests)).reduce((a, l) => (a && BigInt(a.amountMsat) >= BigInt(l.amountMsat) ? a : l), null);
    return { words: enough(keys, words) ? [...words] : null, locked: most && { ...most, sigs: [], attests: [...most.attests] } };
  }

  return { word, attest, decisive, attested, gather };
}
