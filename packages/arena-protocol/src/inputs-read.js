// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
/**
 * NOBODY READS ANOTHER ENTRY'S INPUTS WHILE A SHARED-WORLD ROUND RUNS (kanban #4093, spec ruling #4355 part 1, comment 12639; #4012 C made
 * binding). §13D took "the later joiner is the copy" from join order, and the round clock lets an earlier joiner trail by up to 1,500 ticks:
 * one that read a later joiner's inputs live (GET /replay/transcript) replayed them and had the honest original ruled the copy. The doors that
 * answer an entry's inputs (GET /transcript, /replay/transcript, /canonical) of a running shared-world round now answer only a request signed by
 * that entry's session key (the player's own page, a reload) or by a key of the round's committee (a seat), 403 to anyone else until the
 * round's end. A door rule, in no signed byte.
 *
 * The request carries INPUTS_READ_HEADER: "<signer hex>:<atMs>:<signature hex>" over inputsReadDigest(round, entry, atMs) - an Ed25519
 * signature for a session key, a BIP-340 one for a committee node key - and atMs within INPUTS_READ_SKEW_MS of the seat's clock.
 */
import { sha256, toHex } from './hash.js';

export const INPUTS_READ_HEADER = 'x-arena-inputs-read';
export const INPUTS_READ_SKEW_MS = 5 * 60 * 1000;

// kanban #4093: not `hexOf` - the page bundler (arena-client tools/bundle.js) concatenates modules and payout-spend.js has a top-level hexOf
const inputsHexOf = (b) => (b instanceof Uint8Array ? toHex(b) : String(b || '').toLowerCase());
/** What the reader signs: one round, one entry, one moment. */
export const inputsReadDigest = (roundId, entryId, atMs) => sha256(new TextEncoder().encode(`ARENA/v1/InputsRead:${inputsHexOf(roundId)}:${inputsHexOf(entryId)}:${Math.floor(Number(atMs))}`));

/** The header value: `sign(digest)` answers the 64-byte signature (sync or async) of `signer` (32-byte key). */
export async function inputsReadHeader({ roundId, entryId, signer, sign, atMs = Date.now() }) {
  const at = Math.floor(Number(atMs));
  const sig = await sign(inputsReadDigest(roundId, entryId, at));
  return `${inputsHexOf(signer)}:${at}:${toHex(sig)}`;
}

/** Parses a header value: { signer (hex), atMs, signature (hex) } or null. */
export function parseInputsRead(value) {
  const m = /^([0-9a-f]{64}):(\d{1,16}):([0-9a-f]{128})$/.exec(String(value || '').trim().toLowerCase());
  return m ? { signer: m[1], atMs: Number(m[2]), signature: m[3] } : null;
}
