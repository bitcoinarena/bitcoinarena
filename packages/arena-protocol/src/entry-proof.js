// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// AN ENTRY PROVES ITS SESSION KEY AT THE DOOR (kanban #3824, RULED 2026-11-28, spec answer (a)). An entry travels with an entry proof: a signature
// by the entry's session key over tagged_hash("ARENA/v1/EntryProof", entry_id). POST /entry carries it, the seat-to-seat relay carries it
// unchanged, and a seat stores it with the entry. A seat refuses an entry without a valid proof (400) before any other check; it is never taken,
// never relayed, and never holds a session key. So only the owner of a session key can make an entry that names it, and the one-entry-per-session-key
// rule of #1479/#1597 only ever meets entries that key signed.
// The proof is an envelope beside the Entry Contract: the entry id, the commitment and every signed result are unchanged.
// The session key is the key the run's marks are signed with (Ed25519, round.js), so the proof is a signature of that key's scheme.
// Every round, free and paid, of every game; gated by the round's protocol version (ENTRY_PROOF_VERSION): a round of an earlier version is taken and
// relayed as before, so a mixed committee agrees per round. Old seats ignore the extra header.
import { taggedHash, fromHex } from './hash.js';
import { toHex, isBytes32 } from './bytes.js';

export const ENTRY_PROOF_VERSION = 40;   // kanban #3921: 37 is the 1.9 line's (late settlement, no publisher) and 1.9 has no entry proof - 2.0-only, so 40
export const ENTRY_PROOF_TAG = 'ARENA/v1/EntryProof';
/** The header POST /entry, the relay and GET /entry carry the proof in: 64 bytes as hex (a day round's: 128, kanban #4601). */
export const ENTRY_PROOF_HEADER = 'x-arena-entry-proof';

/** Does this round require the proof? By the round's own version, never the seat's. */
export const requiresEntryProof = (contract) => !!contract && Number.isInteger(contract.protocolVersion) && contract.protocolVersion >= ENTRY_PROOF_VERSION;

/** What the session key signs: tagged_hash("ARENA/v1/EntryProof", entry_id). */
export const entryProofDigest = (entryId) => {
  if (!(entryId instanceof Uint8Array) || entryId.length !== 32) throw new Error('an entry id is 32 bytes');
  return taggedHash(ENTRY_PROOF_TAG, entryId);
};

/** Is `proof` (64 bytes) the session key's signature over this entry id? `verify(sig, msg, pubkey)` is the session scheme's (Ed25519; the curve is
 *  injected, as everywhere in this package). Never throws. */
export function entryProofHolds({ entryId, sessionPubkey, proof, verify }) {
  if (!(proof instanceof Uint8Array) || (proof.length !== 64 && proof.length !== DAY_ENTRY_PROOF_BYTES)) return false;   // kanban #4601: or the day round's 128
  if (!(sessionPubkey instanceof Uint8Array) || sessionPubkey.length !== 32) return false;
  try { return !!verify(proof.subarray(0, 64), entryProofDigest(entryId), sessionPubkey); } catch { return false; }
}

/** A header value (hex) as 64 bytes (or 128: a day round's entry proof with its round key's consent, kanban #4601), or null. */
export function entryProofFromHeader(value) {
  const s = String(Array.isArray(value) ? value[0] : (value || '')).trim().toLowerCase();
  if (!/^(?:[0-9a-f]{128}|[0-9a-f]{256})$/.test(s)) return null;
  return fromHex(s);
}

// A DAY ROUND'S ENTRY IS ITS PLAYER'S OWN (kanban #4601, audit wf20 c0-outsider-entry-1): a day round (#3990) counts a player's attempts and his
// one-run-at-a-time rule by the entry's round key (player_pubkey), which the day board shows to everyone - so a stranger with no bond posted one free
// entry under a victim's round key, signed by his own session key, at the round's last entry tick, and every later attempt of the victim was refused
// for the day. On a day round the entry proof is 128 bytes: the session key's signature as above, then the ROUND KEY's BIP340 signature over
// tagged_hash("ARENA/v1/DayEntryPlayer", entry_id). The same header, store and relay carry it; a round of any other kind keeps the 64-byte proof
// (a 128-byte one is taken there too, its tail unread). The entry id and every signed result are unchanged.
export const DAY_ENTRY_PLAYER_TAG = 'ARENA/v1/DayEntryPlayer';
export const DAY_ENTRY_PROOF_BYTES = 128;
/** What the round key signs for a day round's entry: tagged_hash("ARENA/v1/DayEntryPlayer", entry_id). */
export const dayEntryPlayerDigest = (entryId) => {
  if (!(entryId instanceof Uint8Array) || entryId.length !== 32) throw new Error('an entry id is 32 bytes');
  return taggedHash(DAY_ENTRY_PLAYER_TAG, entryId);
};
/** Does the 128-byte proof carry the round key's consent to this entry? `verify(sig, msg, pubkey)` is BIP340 (x-only). Never throws. */
export function dayEntryPlayerHolds({ entryId, playerPubkey, proof, verify }) {
  if (!(proof instanceof Uint8Array) || proof.length !== DAY_ENTRY_PROOF_BYTES) return false;
  if (!(playerPubkey instanceof Uint8Array) || playerPubkey.length !== 32) return false;
  try { return !!verify(proof.subarray(64), dayEntryPlayerDigest(entryId), playerPubkey); } catch { return false; }
}

// AN ENTRY PAID FROM A POCKET IS ITS PLAYER'S OWN TOO (kanban #6149, spec rulings 19753 and 19760): what a player locked is taken off his claim on a
// slashed hoster, and anybody can make a lock that refunds to his key. So the player's round key - the pocket ticket's player - signs the entry id,
// which binds round, session key and lock. It travels as a day round's consent does (128 bytes), under a tag of its own: a day round's consent, which
// the wallet frame gives for any entry id, is never one.
export const POCKET_ENTRY_TAG = 'ARENA/v1/PocketEntry';
export const pocketEntryDigest = (entryId) => {
  if (!(entryId instanceof Uint8Array) || entryId.length !== 32) throw new Error('an entry id is 32 bytes');
  return taggedHash(POCKET_ENTRY_TAG, entryId);
};
/** The round key's 64 bytes of an entry proof, or null. */
export const playerSigOf = (proof) => (proof instanceof Uint8Array && proof.length === DAY_ENTRY_PROOF_BYTES ? proof.slice(64) : null);
/** Did the player sign this entry with `sig` (64 bytes)? `verify(sig, msg, pubkey)` is BIP340 (x-only). Never throws. */
export function pocketEntryHolds({ entryId, playerPubkey, sig, verify }) {
  if (!(sig instanceof Uint8Array) || sig.length !== 64 || !(playerPubkey instanceof Uint8Array) || playerPubkey.length !== 32) return false;
  try { return !!verify(sig, pocketEntryDigest(entryId), playerPubkey); } catch { return false; }
}

// A HEAD-TO-HEAD REVEAL IS SIGNED BY THE ENTRY'S SESSION KEY TOO (kanban #4381, ruling #4439 (a), version 40): POST /reveal, and every reveal a seat
// carries from a peer (GET /reveals), carries `proof` - the session key's signature over tagged_hash("ARENA/v1/RevealProof", round_id || entry_id ||
// move (1 byte) || salt). A seat takes no unsigned reveal of a round of ENTRY_PROOF_VERSION or later. It binds a reveal to its entry, not only to the
// commitment: a copy of another player's session key and commitment (#3825) can no longer reveal that player's move as its own. Earlier rounds as before.
export const REVEAL_PROOF_TAG = 'ARENA/v1/RevealProof';
/** Does this round's reveal need the session key's signature? The entry proof's version, by the round's own version. */
export const requiresRevealProof = requiresEntryProof;
/**
 * A FROZEN CLIENT THAT CANNOT SIGN ITS REVEAL (kanban #4885, 2026-12-13): Rock Paper Scissors version 16 (game 8842175c...) was signed with a hosted
 * client whose frozen library sends a bare { move, salt } (#4736), and its days were posted before version 17 could be: every 2-player reveal of it
 * was answered 403 and both entries FORFEITed. A round of such a game takes an UNSIGNED reveal as a round below 40 does - a reveal that carries a
 * proof is still held to it. What the reveal proof added stays closed for these rounds by the entry proof (#3824, also from 40): only the owner of a
 * session key makes an entry naming it, and the commitment is H(round || session key || move || salt) - so a move and salt open the commitment of
 * their own player's entries only; a copy under another key (#3825) cannot reveal with them (audit-h2h-a10-3-1). By game id, never by a field a
 * creator writes; the list is only ever the signed versions whose client predates #4736.
 */
export const UNSIGNED_REVEAL_GAMES = Object.freeze(['8842175c7ff0a02d32f20686f50fc847f5d1dba2dd55729eca45c0d78f138ccf']);
const hexOf32 = (b) => (isBytes32(b) ? toHex(b) : '');
/** Does a reveal of this round need the session key's proof, `proof` given or not (null/undefined: none)? `games`: the game ids whose client
 *  cannot sign (UNSIGNED_REVEAL_GAMES). A round below 40: never; a round of such a game without a proof: no; otherwise as requiresRevealProof. */
export function revealProofNeeded(contract, proof, games = UNSIGNED_REVEAL_GAMES) {
  if (!requiresRevealProof(contract)) return false;
  if (proof != null) return true;
  const id = hexOf32(contract.gameId);
  return !(id && [...games].some((g) => String(g).toLowerCase() === id));
}
/** What the session key signs for a reveal: tagged_hash("ARENA/v1/RevealProof", round_id || entry_id || move || salt). */
export function revealProofDigest({ roundId, entryId, move, salt }) {
  if (!(roundId instanceof Uint8Array) || roundId.length !== 32) throw new Error('a round id is 32 bytes');
  if (!(entryId instanceof Uint8Array) || entryId.length !== 32) throw new Error('an entry id is 32 bytes');
  if (!Number.isInteger(move) || move < 0 || move > 255) throw new Error('a move is a byte');
  if (!(salt instanceof Uint8Array) || salt.length !== 32) throw new Error('a salt is 32 bytes');
  const m = new Uint8Array(97);
  m.set(roundId, 0); m.set(entryId, 32); m[64] = move; m.set(salt, 65);
  return taggedHash(REVEAL_PROOF_TAG, m);
}
/** Is `proof` (64 bytes) the session key's signature over this reveal? `verify` is the session scheme's (Ed25519). Never throws. */
export function revealProofHolds({ roundId, entryId, move, salt, sessionPubkey, proof, verify }) {
  if (!(proof instanceof Uint8Array) || proof.length !== 64) return false;
  if (!(sessionPubkey instanceof Uint8Array) || sessionPubkey.length !== 32) return false;
  try { return !!verify(proof, revealProofDigest({ roundId, entryId, move, salt }), sessionPubkey); } catch { return false; }
}
