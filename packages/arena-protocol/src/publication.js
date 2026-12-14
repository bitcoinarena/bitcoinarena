// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A ROUND EXISTS ONLY ONCE ITS HASH IS ON BITCOIN, BELOW ITS BEACON BLOCK.
//
// Section 5A.5 (v4.6.2, P1): "a Round Contract exists only once its hash is in
// a Bitcoin block before the beacon block."
//
//     publication_txid   a transaction carrying
//                        OP_RETURN "ARN" ROUND H(RoundContract)   (36 bytes)
//                        confirmed at a height strictly below the beacon block
//
// THE HOLE IT CLOSES. 4.6.1 ordered a contract against its beacon by timestamp
// receipts, which were free: a creator published a thousand candidate rounds,
// waited for the beacon, and promoted the one whose committee was his. On chain
// every candidate costs a transaction, and the ordering is objective - the
// beacon block's hash did not exist when the publication confirmed.
//
// WHY THE TXID IS NOT IN THE CONTRACT although section 6 lists it: the
// transaction carries H(RoundContract), which is the round id, so a contract
// holding that transaction's id has no fixed point. It rides beside the
// contract, as `round_id` and `creator_signature` do.
//
// THE KIND BYTE IS OURS. The spec writes `ROUND` and fixes no value for it; it
// is 0x52, 'R', in keeping with the ASCII "ARN". A vote (27A.7.3) is "ARN" 'V'
// (ballot.js, 2026-10-13), 77 bytes: the kind byte keeps them apart.
import { commitmentsOf, parseTransactionKept, OP_RETURN } from './tx.js';
import { MIN_PUBLICATION_LEAD_MS } from './constants.js';

export const PUBLICATION_MAGIC = Uint8Array.from([0x41, 0x52, 0x4e]);   // "ARN"
export const PUBLICATION_KIND_ROUND = 0x52;                             // 'R'
export const PUBLICATION_BYTES = 36;

const pubIs32 = (b) => b instanceof Uint8Array && b.length === 32;

/** The 36 bytes a round's publication carries: "ARN", ROUND, round id. */
export function publicationPayload(roundIdBytes) {
  if (!pubIs32(roundIdBytes)) throw new TypeError('a publication commits to a 32-byte round id');
  const out = new Uint8Array(PUBLICATION_BYTES);
  out.set(PUBLICATION_MAGIC, 0);
  out[3] = PUBLICATION_KIND_ROUND;
  out.set(roundIdBytes, 4);
  return out;
}

/** The output a creator adds to publish a round: zero value, one direct push. */
export function publicationOutput(roundIdBytes) {
  const payload = publicationPayload(roundIdBytes);
  const script = new Uint8Array(2 + PUBLICATION_BYTES);
  script[0] = OP_RETURN;
  script[1] = PUBLICATION_BYTES;
  script.set(payload, 2);
  return { value: 0n, script };
}

/** Does this parsed transaction publish that round? */
export function publishesRound(tx, roundIdBytes) {
  const want = publicationPayload(roundIdBytes);
  return commitmentsOf(tx).some((p) => p.length === PUBLICATION_BYTES
    && p.every((b, i) => b === want[i]));
}

/**
 * WHERE A ROUND WAS PUBLISHED, IN A CHAIN VIEW THIS NODE READ ITSELF.
 *
 * The same view the census is derived from - `{ firstHeight, blocks: [{
 * header, transactions }] }` - so the height is the chain's, and nobody has to
 * be believed about a txid. The LOWEST publication counts: a creator who
 * publishes the same round twice gained nothing by the second.
 */
export function findPublication(view, roundIdBytes) {
  if (!view || !Array.isArray(view.blocks) || !Number.isInteger(view.firstHeight)) return null;
  for (let i = 0; i < view.blocks.length; i++) {
    for (const raw of view.blocks[i].transactions || []) {
      let tx;
      try { tx = parseTransactionKept(raw); } catch { continue; }
      if (publishesRound(tx, roundIdBytes)) return { tx, height: view.firstHeight + i };
    }
  }
  return null;
}

/** The time in a block header, in ms: four little-endian bytes at offset 68. */
export function headerTimeMs(header) {
  const h = typeof header === 'string' ? Uint8Array.from(header.match(/../g).map((x) => parseInt(x, 16))) : header;
  return BigInt(new DataView(h.buffer, h.byteOffset, h.byteLength).getUint32(68, true)) * 1000n;
}

/**
 * THE LEAD OF A PUBLICATION (kanban #1015, 5A.5: "committee_time >= published_at + min_publication_lead", reference 5 minutes). published_at is the time in the header of the
 * block that holds the publication, so every node reads the same number. A round whose committee forms sooner gave nobody the time to see it coming. Regtest mines on demand
 * and is not held to it, and a free round is not published at all, so the roster does not ask.
 */
export function publicationLeadHolds({ committeeTimeMs, publishedAtMs, network = null, leadMs = MIN_PUBLICATION_LEAD_MS }) {
  if (network === 'regtest') return { ok: true };
  if (typeof committeeTimeMs !== 'bigint' || typeof publishedAtMs !== 'bigint') return { ok: false, why: 'that round\'s publication has no time to measure its lead from' };
  if (committeeTimeMs < publishedAtMs + leadMs)
    return { ok: false, why: `that round's committee forms at ${committeeTimeMs}, ${committeeTimeMs - publishedAtMs} ms after its publication at ${publishedAtMs}, where this protocol asks for ${leadMs}` };
  return { ok: true };
}

/**
 * IS THIS ROUND PUBLISHED, AND BEFORE ITS BEACON?
 *
 * The heights are the caller's own chain's - where the transaction confirmed
 * and which block the beacon rule named - never a number the creator wrote.
 * Missing either is a refusal: "I do not know when it confirmed" and "it
 * confirmed in time" must never be the same answer. So is an equal height,
 * because a publication in the beacon block itself was made knowing nothing of
 * that block's hash only if the miner says so.
 */
export function publicationIsBeforeBeacon({ roundId, tx, txHeight, beaconHeight } = {}) {
  if (!pubIs32(roundId)) return { ok: false, why: 'that publication names no 32-byte round id' };
  if (!tx || !Array.isArray(tx.outputs)) return { ok: false, why: 'there is no publication transaction to read' };
  if (!publishesRound(tx, roundId))
    return { ok: false, why: 'that transaction does not carry OP_RETURN "ARN" ROUND and this round\'s id' };
  if (!Number.isInteger(txHeight) || txHeight < 0)
    return { ok: false, why: 'that publication names no height, so nothing says it came before the beacon' };
  if (!Number.isInteger(beaconHeight) || beaconHeight < 0)
    return { ok: false, why: 'there is no beacon height to measure the publication against' };
  if (txHeight >= beaconHeight)
    return {
      ok: false,
      why: `that round was published at height ${txHeight}, at or after its beacon block `
        + `${beaconHeight} - its creator could have seen the beacon first`,
    };
  return { ok: true, txHeight, beaconHeight };
}
