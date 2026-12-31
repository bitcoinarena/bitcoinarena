// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// GET /round-publication?round=<64 hex> (kanban #7936): the proof that a held round, or its series, was published in a block -
// what a reader checks with its own headers (servedPublicationHolds) before it trusts a round's draw. GET /served hands the same
// proof, but only for rounds already served. The door judges nothing about the beacon: that is the reader's check.
import { decodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

export function roundPublicationDoor({ url, res, round, presence, cors, text, stopped }) {
  const q = String(url.searchParams.get('round') || '');
  if (!/^[0-9a-f]{64}$/i.test(q)) return text(res, 400, 'a round publication is asked for by its round id');
  const hex = q.toLowerCase();
  // held first: an id this node does not hold asks nothing of the chain view
  const row = round.get(fromHex(hex));
  if (!row) return text(res, 404, 'this node does not hold that round');
  let c = null; try { c = decodeRoundContract(new Uint8Array(row.contract)); } catch { /* answered without a signature */ }
  const rule = c && round.seriesPublicationRule(c);
  const publication = presence.publicationProofOf(hex, rule, { newBlocks: true, stopped });   // the book reads by time (kanban #7936)
  if (publication?.reading) {
    res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8', 'retry-after': '2', 'access-control-expose-headers': 'retry-after', ...cors });
    return res.end('this node is still reading its chain');
  }
  if (!publication) return text(res, 404, "this node's chain holds no confirmed publication of that round yet");
  // the creator's signature over a series' publication (kanban #4284), of the very transaction handed over
  // where that signature counts and none is known for it, the answer says so: the reader asks another node (kanban #7936)
  let sig = null;
  try {
    if (c?.seriesId instanceof Uint8Array) sig = round.seriesPublicationSigOf(c.seriesId, toHex(parseTransaction(fromHex(publication.transaction)).txid));
  } catch { sig = null; }
  res.writeHead(200, { 'content-type': 'application/json', ...cors });
  return res.end(JSON.stringify({ round: hex, publication, ...(sig ? { sig: toHex(sig) } : rule ? { unsigned: true } : {}) }));
}
