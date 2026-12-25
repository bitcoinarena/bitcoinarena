// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// DO THESE BYTES CARRY THE NAME A RESULT GIVES THEM? One answer for every place that compares a published transcript with its hash.
//
// From version 40 a run's transcript hash covers each mark's body and not its signature (kanban #4321, transcriptHashFor). The relay door, the read-back
// and the read from a peer still hashed the raw bytes, signatures included: no run with a mark could be published, "0 of 5 postings held in time", and
// every played run ended VOID (live 2026-12-21, rounds 837cc40c, 175aca3c, b4b0ba00) - a winner's prize too. A run without marks has one hash either way.
//
// The name no longer says which signatures the bytes hold, so they are checked here: bytes with a mark the session key did not sign carry no name.
import { decodeTranscript, transcriptHashFor, transcriptHashCoversIds } from '../../arena-protocol/src/transcript.js';
import { transcriptBytesHash } from '../../arena-protocol/src/posting.js';
import { splitSigned, decodeCheckpoint, checkpointId } from '../../arena-protocol/src/checkpoint.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { verifyEd25519Compat } from './ed25519.js';

const decoded = (bytes) => { try { return decodeTranscript(bytes); } catch { return null; } };

/** The hex name of `bytes` in a round of `protocolVersion`: a transcript's by the round's rule, anything else's (a reveal record) over the bytes. */
export function publishedNameOf(bytes, protocolVersion) {
  const t = transcriptHashCoversIds(protocolVersion) ? decoded(bytes) : null;
  return toHex(t ? transcriptHashFor(t, protocolVersion) : transcriptBytesHash(bytes));
}

/** True when `bytes` carry the name `nameHex` and, where the name does not cover them, every mark's signature is `sessionPubkey`'s. */
export function carriesName(bytes, nameHex, { protocolVersion, sessionPubkey }) {
  if (publishedNameOf(bytes, protocolVersion) !== nameHex) return false;
  const t = transcriptHashCoversIds(protocolVersion) ? decoded(bytes) : null;
  if (!t || !t.marks.length) return true;
  if (!sessionPubkey) return false;
  try {
    return t.marks.every((m) => { const sp = splitSigned(m); return verifyEd25519Compat(sp.signature, checkpointId(decodeCheckpoint(sp.body)), sessionPubkey); });
  } catch { return false; }
}
