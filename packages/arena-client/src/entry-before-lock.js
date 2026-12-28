// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE ENTRY OF A JOIN, SETTLED BEFORE ANY SATS MOVE (kanban #7803): it was first built after the lock, so an entry that could not be made left
// the whole stake locked with no entry. A join goes in one of four ways, and the page calls three steps for each of them: `entryChoice` at the
// press, `buildChosenEntry` once the stake is dealt, and `fillEntry` (join.js) after the lock. Only the last needs the lock.
import { fromHex } from '../../arena-protocol/src/hash.js';
import { buildEntry } from './join.js';
import { hiddenMove, moveCommitment } from './head-to-head.js';

/**
 * WHICH WAY A JOIN GOES IN, and the player's choice for it with its session key. The first given of `asked` (a stake its hosted game asked for),
 * `hiding` (a head-to-head move) and `chosen` (a market's pick or order); none of them is a run. A choice no entry can be made of is a throw.
 * `newKey` makes a fresh Ed25519 key { pub, pkcs8Hex, priv }, `orderKey` an order's own { pub, pkcs8Hex }; `lockKept`: this round's stake is
 * locked already. -> { way, choice, ... }, `choice` the words the wallet frame keeps an entry under (pocket-lobby.js)
 */
export async function entryChoice(round, { asked = null, hiding = null, chosen = null, lockKept = false, random, newKey, orderKey }) {
  if (asked) {
    const commit = asked.commit !== undefined ? fromHex(asked.commit) : null, pick = asked.pick !== undefined ? asked.pick : null;
    if (commit && commit.length !== 32) throw new Error('a commit is exactly 32 bytes (' + commit.length + ' asked)');
    if (commit && pick !== null) throw new Error('a stake carries a commit or a pick, not both');
    // the stake confirmed is the stake locked (kanban #4511, #4514, #4516)
    const stakeSats = Number(BigInt(round.stakeMsat || 0) / 1000n);
    if (!Number.isSafeInteger(asked.stakeSats) || asked.stakeSats !== stakeSats)
      throw new Error('the request named a stake of ' + asked.stakeSats + ' sat; this round stakes ' + stakeSats + ' sat' + (lockKept ? '' : ' - nothing was locked'));
    return { way: 'asked', asked, commit, pick, sessionPubkey: fromHex(asked.session),
      choice: 'asked:' + asked.session + ':' + (asked.commit !== undefined ? asked.commit : '') + ':' + (pick !== null ? pick : '') };
  }
  if (!hiding && !chosen) return { way: 'run', choice: '' };
  const order = !hiding && !!chosen.limitPrice;
  // a browser without WebCrypto Ed25519: random bytes, as no mark is ever checked against them - but an order is cancelled with its key
  const spare = random(32), key = await Promise.resolve().then(order ? orderKey : newKey).catch(() => null);
  if (order && !key) throw new Error('this browser cannot make the Ed25519 key an order is cancelled with');
  const sessionPubkey = key ? key.pub : spare, keyPkcs8 = key ? key.pkcs8Hex : null;
  if (hiding) {
    const hidden = hiddenMove(hiding.move, random);
    return { way: 'move', hiding, hidden, sessionPubkey, keyPkcs8, commit: moveCommitment({ roundId: round.id, sessionPubkey, move: hidden.move, salt: hidden.salt }), choice: 'move:' + hiding.move };
  }
  return { way: 'pick', chosen, pick: chosen.pick, ...(order ? { limitPrice: chosen.limitPrice, keyPkcs8 } : { keyPkcs8: null, priv: key && key.priv }), sessionPubkey,
    choice: 'pick:' + chosen.pick + ':' + (chosen.limitPrice || '') };
}

/** The entry of that choice, all but its lock (join.js buildEntry). A run's session names itself later (client.js), every other entry is whole. */
export function buildChosenEntry({ way, commit = null, pick = null, limitPrice, sessionPubkey }, round, how) {
  const built = buildEntry(round, { ...how, ...(pick !== null ? { pick } : {}), ...(limitPrice ? { limitPrice } : {}) });
  if (way !== 'run') Object.assign(built.entry, { roundId: round.id, sessionPubkey }, commit ? { commit } : {});
  return built;
}
