// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE PLAYER'S 32 BYTES AS 24 WORDS HE CAN WRITE DOWN, AND BACK AGAIN (BIP-39).
//
// This is real Bitcoin: the phrase has to restore the same wallet in any other tool, so the encoding is
// BIP-39's and not ours. 256 bits of entropy - the seed `tabSeed` already mints, unchanged, never
// re-minted to make the mapping prettier - plus an 8-bit checksum, read 11 bits at a time, is 24 words.
//
// THE CHECKSUM IS THE POINT OF THE LAST WORD. Without it a mistyped word gives a different VALID seed and
// the player restores an empty wallet with no error anywhere. With it, a wrong word is a wrong phrase and
// `seedFromPhrase` refuses instead of handing back 32 plausible bytes.
import { sha256, taggedHash } from '../../arena-protocol/src/hash.js';
import { BIP39_ENGLISH } from './bip39-wordlist.js';

export const PHRASE_WORDS = 24;          // 256 bits of entropy + 8 of checksum, 11 bits a word
// TWELVE WORDS FOR A NEW WALLET (kanban #4889, the owner 2026-12-13): 128 bits of entropy + 4 of checksum; the wallet's 32-byte seed is
// taggedHash(SHORT_SEED_TAG, those 16 bytes), so the 12 words always open the same wallet. A wallet made before keeps its 24 words.
export const SHORT_PHRASE_WORDS = 12;
export const SHORT_SEED_TAG = 'arena/wallet-seed/12-words/v1';
const SHORT_ENTROPY_BYTES = 16;
const seedOfShort = (entropy) => taggedHash(SHORT_SEED_TAG, entropy);
const wordsOfEntropy = (bytes) => { const bits = bitsOf(bytes) + checksumBits(bytes); const words = []; for (let at = 0; at < bits.length; at += 11) words.push(BIP39_ENGLISH[parseInt(bits.slice(at, at + 11), 2)]); return words; };
/** THE 12-WORD WALLET OF 16 BYTES (#8435): { entropy, words, phrase, seed }. The entropy is as secret as the seed. */
export function shortWalletOf(entropy) {
  if (!(entropy instanceof Uint8Array) || entropy.length !== SHORT_ENTROPY_BYTES) throw new Error('a 12-word wallet starts from 16 random bytes');
  const words = wordsOfEntropy(entropy);
  return { entropy, words, phrase: words.join(' '), seed: seedOfShort(entropy) };
}
/** THE 12 WORDS OF A SEED (#8435), or null: a seed is a hash of its 16 bytes, so only `entropy` that gives this very seed counts. Takes bytes or 32 hex. */
export function wordsFor(seed, entropy) {
  const bytes = typeof entropy === 'string' && /^[0-9a-f]{32}$/.test(entropy) ? Uint8Array.from(entropy.match(/../g), (x) => parseInt(x, 16)) : entropy;
  if (!(seed instanceof Uint8Array) || !(bytes instanceof Uint8Array) || bytes.length !== SHORT_ENTROPY_BYTES) return null;
  const made = shortWalletOf(bytes);
  return seed.length === made.seed.length && made.seed.every((b, i) => b === seed[i]) ? made.words : null;
}
/** A NEW WALLET (kanban #4889): 16 random bytes as 12 words, and the seed they open. `random(n)` -> n bytes. */
export function newShortWallet(random = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n))) {
  return shortWalletOf(random(SHORT_ENTROPY_BYTES));
}
const ENTROPY_BYTES = 32;
const INDEX_OF = new Map(BIP39_ENGLISH.map((w, i) => [w, i]));

const bitsOf = (bytes) => {
  let s = '';
  for (const b of bytes) s += b.toString(2).padStart(8, '0');
  return s;
};

/** The first `ENTROPY_BYTES / 4` bits of sha256(entropy) - 8 bits for a 32-byte seed. */
const checksumBits = (seed) => bitsOf(sha256(seed)).slice(0, (seed.length * 8) / 32);

/**
 * 32 BYTES -> 24 WORDS. Refuses anything that is not the seed this wallet uses, rather than padding it.
 */
export function phraseFromSeed(seed) {
  if (!(seed instanceof Uint8Array) || seed.length !== ENTROPY_BYTES)
    return { ok: false, why: `a seed is ${ENTROPY_BYTES} bytes and that is ${seed && seed.length}` };
  const bits = bitsOf(seed) + checksumBits(seed);
  const words = [];
  for (let at = 0; at < bits.length; at += 11) words.push(BIP39_ENGLISH[parseInt(bits.slice(at, at + 11), 2)]);
  return { ok: true, words, phrase: words.join(' ') };
}

/**
 * 24 WORDS -> 32 BYTES, or a refusal that says why.
 *
 * A word outside the list, a wrong count, or a checksum that does not match are each a refusal. None of
 * them returns bytes: a phrase that does not check is not a seed.
 */
export function seedFromPhrase(phrase) {
  const words = (Array.isArray(phrase) ? phrase : String(phrase || '').trim().toLowerCase().split(/\s+/))
    .map((w) => String(w).trim().toLowerCase()).filter(Boolean);
  if (words.length !== PHRASE_WORDS && words.length !== SHORT_PHRASE_WORDS)
    return { ok: false, why: `a phrase is 12 or 24 words and that is ${words.length}` };
  const size = words.length === SHORT_PHRASE_WORDS ? SHORT_ENTROPY_BYTES : ENTROPY_BYTES;
  let bits = '';
  for (const [i, w] of words.entries()) {
    const at = INDEX_OF.get(w);
    if (at === undefined) return { ok: false, why: `word ${i + 1}, "${w}", is not in the wordlist`, wrongAt: i };
    bits += at.toString(2).padStart(11, '0');
  }
  const entropy = new Uint8Array(size);
  for (let i = 0; i < size; i++) entropy[i] = parseInt(bits.slice(i * 8, i * 8 + 8), 2);
  if (bits.slice(size * 8) !== checksumBits(entropy))
    return { ok: false, why: 'that phrase does not check out - one of the words is wrong' };
  // kanban #4889: 12 words are the wallet's 16 bytes, its seed their tagged hash; 24 words are the seed itself
  return size === SHORT_ENTROPY_BYTES ? { ok: true, seed: seedOfShort(entropy), entropy, words: words.length } : { ok: true, seed: entropy, words: words.length };
}

/**
 * WHAT THE PLAYER TYPED, AS THE 64 HEX importSeed TAKES (2026-10-04): the 24 words of his backup -
 * checked, so a wrong word is refused by name and never restores an empty wallet - or the 64 hex digits as before.
 * The words encode the 32-byte seed directly (no BIP-39 key stretching: the keys stay this game's own hash of the
 * seed), so they restore this game's wallet and nothing else. Answers { ok, hex, from: 'words' | 'hex' } or { ok:false, why }.
 */
export function seedHexFromInput(text) {
  const t = String(text == null ? '' : text).trim();
  if (/^[0-9a-fA-F]{64}$/.test(t)) return { ok: true, hex: t.toLowerCase(), from: 'hex' };
  // A PLAIN SENTENCE FOR WHAT WAS TYPED (kanban #2884, feedback #106): "hello world" read "a phrase is 24 words and that is 2 (24 words, or the
  // 64 hex digits)" - the bracket repeated the message - and 64 characters that are not hex were counted as "1 word"
  if (!t) return { ok: false, why: 'Enter your 12 or 24 words, or your 64-digit hex seed' };
  if (!/\s/.test(t) && t.length >= 32) return { ok: false, why: `A hex seed is 64 digits 0-9 and a-f${/^[0-9a-fA-F]+$/.test(t) ? ` (you entered ${t.length})` : ' only'}` };
  const got = seedFromPhrase(t);
  if (!got.ok) {
    const n = t.split(/\s+/).filter(Boolean).length;
    return { ok: false, why: n !== PHRASE_WORDS && n !== SHORT_PHRASE_WORDS ? `Enter your 12 or 24 words (you entered ${n})` : got.why.replace(/^./, (c) => c.toUpperCase()) };
  }
  let hex = '';
  for (const b of got.seed) hex += b.toString(16).padStart(2, '0');
  return { ok: true, hex, from: 'words' };
}
