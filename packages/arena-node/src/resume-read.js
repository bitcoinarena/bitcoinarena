// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Which read for a resume starts work at the peers (kanban #8094): only one the entry's own player signed. No read is ever refused: where the seat
// has no room or the pull takes too long, it is answered with the run held.
import { decodeEntryContract } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { INPUTS_READ_HEADER, inputsReadDigest, parseInputsRead } from '../../arena-protocol/src/inputs-read.js';
import { verifyEd25519Compat } from './ed25519.js';

/** True when `headerValue` (x-arena-inputs-read) is signed by the session key of the entry `entryBytes`, over this round and entry. The header's time
 * is NOT held against the seat's clock: a player's device clock may be minutes off, and this only decides whether work is started. */
export function playerSignedRead(headerValue, roundId, entryId, entryBytes) {
  try {
    const h = parseInputsRead(headerValue);
    if (!h) return false;
    const digest = inputsReadDigest(roundId, entryId, h.atMs), sig = Buffer.from(h.signature, 'hex'), key = Buffer.from(h.signer, 'hex');
    return toHex(decodeEntryContract(entryBytes).sessionPubkey) === h.signer && verifyEd25519Compat(sig, digest, key);
  } catch { return false; }
}

/** How long a signed read waits for its pull; the client gives a read 30 s, and a seat receipts no mark more than 25 s behind the round's clock. */
export const CATCH_UP_WAIT_MS = 8000;

/** What GET /transcript does before it answers an entry's run (#8094): the player's own signed read waits for a pull of the peers' marks, at most
 * CATCH_UP_WAIT_MS; the pull runs on to its end. held=1 (a seat that catches up itself), no entry, a read the player did not sign, a round that is
 * not open and an entry of another round: nothing started. */
export async function catchUpBeforeRead(verifier, req, url, roundId, entryId, entryBytes) {
  if (!entryBytes || url.searchParams.get('held') === '1' || !playerSignedRead(req.headers[INPUTS_READ_HEADER], roundId, entryId, entryBytes)) return;
  const pull = verifier.catchUpMarks(roundId, entryId);
  if (!pull) return;
  let timer;
  const late = new Promise((ok) => { timer = setTimeout(ok, verifier.catchUpWaitMs ?? CATCH_UP_WAIT_MS); timer.unref?.(); });   // catchUpWaitMs: tests
  await Promise.race([pull, late]);
  clearTimeout(timer);
}
