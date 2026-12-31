// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AN ARENA-LOCK ROUND'S `nodes` IS ONE SEAT'S WORD (kanban #6990). The id of a draw-free round leaves the list out, so the copy fetchRound kept
// may swap, add, drop or double a seat. Both the lock's claim keys (the list, in the encoder's ascending order) and the bonds the session is
// proved with were taken from it: both are set right here, before a lock.
import { decodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { namedClaims, namedClaimKeys } from '../../arena-protocol/src/arena-lock.js';
import { compareBytes } from '../../arena-protocol/src/bytes.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { bytesUpTo } from './reread.js';
import { committeeBonds, bondProvider, COMMITTEE_BONDS_ASKED } from './join.js';
import { Client } from './client.js';

const SEATED_COPY_MAX = 64 * 1024;   // a round's bytes, as fetchRound takes them
const SEATED_COPY_ASK_MS = 6000;

/**
 * Writes the seats this client derived (`seated`) into `named.round.nodes`, in place: the deposit, the lock and the game client all hold that
 * object, and the next join of the round starts from `named.keptRound`. A kept list naming other seats is replaced only when a threshold of the round's nodes serve a copy that names the derived ones: on
 * fewer no entry would stand, and lockStake refuses the list left as it was. Where the join's bonds were picked by a list naming other seats,
 * they are read again and the session is opened as far as it goes without an entry; what cannot be read or proved throws, and nothing is locked.
 */
export async function takeSeatedList(named, seated, { curve, localOk = false, fetcher = fetch } = {}) {
  const { round, roundIdHex, nodes, chain, advert } = named;
  if (!namedClaims(round)) return;
  const names = (keys) => keys.map(toHex).sort().join();
  const want = names(seated);
  // the list is the round's, not the join's: read where its joins share it, as another of them may prove it while this one waits
  const listed = () => names((named.keptRound || round).nodes) === want;
  if (!listed()) {
    const asked = [...new Set(nodes.map((u) => String(u).replace(/\/+$/, '')))].map(async (u) => {
      try {
        const r = await fetcher(`${u}/round?id=${roundIdHex}`, { signal: AbortSignal.timeout(SEATED_COPY_ASK_MS) });
        return r.ok && names(decodeRoundContract(await bytesUpTo(r, SEATED_COPY_MAX)).nodes) === want;
      } catch { return false; }
    });
    if ((await Promise.all(asked)).filter(Boolean).length < namedClaimKeys({ ...round, nodes: seated }).threshold && !listed()) return;
  }
  const list = [...seated].sort(compareBytes);
  if (names(chain.seatsRead) !== want) {
    const found = await committeeBonds({ bond: chain.bond, nodes, committee: list, fetcher, enough: COMMITTEE_BONDS_ASKED });
    const bonds = found.length ? found.slice(0, COMMITTEE_BONDS_ASKED).map((b) => bondProvider(b.where, { fetcher, body: b.body }))
      : [bondProvider(chain.bond, { fetcher })];
    const contract = { ...round, nodes: list };
    const session = await Client.at({ headers: chain.headers, pageRead: chain.pageRead, moreHeaders: chain.moreHeaders, bonds, committee: list, nodes,
      signedAdvert: advert && advert.signedAdvert ? fromHex(advert.signedAdvert) : undefined },
    { core: { hash: () => new Uint8Array(32) }, sign: async () => new Uint8Array(64), verify: curve.verify, contract, roundIdGiven: fromHex(roundIdHex), localOk });
    await session.openRound(contract);
    chain.bonds = bonds;
    chain.seatsRead = list;
  }
  round.nodes = list;
  if (named.keptRound) named.keptRound.nodes = list;
}
