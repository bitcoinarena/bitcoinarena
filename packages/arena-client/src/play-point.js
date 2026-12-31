// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE PLAY WALLET'S FIRST POINT (kanban #8375). In Safari the framed lobby's storage ends with the browser; the login page keeps the seed it drew, and beside it the item the federation's history
// had then (stage-pocket-seed.js). Handed over again, the wallet is read from that item and not from the first. `note`: { seed, federation, n } for this tab's seed; without n: drawn just now.
import { pointText, pointOfText } from './restore-point.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { walletSecretFor } from './page-lock.js';
import { readBorn } from './wallet-born.js';

/** What useRestorePoints takes (page-lock.js), or null without a number: the point of the handed seed in the handed federation, none for any other wallet. Later points stay in this tab's storage. */
export function handedPoint(note) {
  if (!note || !(note.n > 0)) return null;
  const mine = toHex(walletSecretFor(fromHex(note.seed), fromHex(note.federation)));
  return { load: async ({ secret }) => ({ heard: true, point: toHex(secret) === mine ? pointOfText(pointText({ n: note.n })) : null }), save: async () => true };
}
/** Counts for a seed drawn just now and tells the login page, which alone decides whether it is kept: `tell`: ARENA_STAGE_POCKET (index.html). */
export async function tellBorn(client, { note, federation, invite, tell, born = {} }) {
  const g = JSON.parse(await client.guardians()), n = await readBorn({ invite, nominal: Number(g.guardians), threshold: Number(g.threshold) }, { WebSocketCtor: globalThis.WebSocket, ...born });
  if (n > 0) (await tell(note.seed))({ ask: 'born', federation, n });
}
