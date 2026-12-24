// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHICH CENSUS KEYS A SLASH STILL NEEDS (kanban #6134; the table "What a seat keeps" of spec/tla/slash-close/DESIGN.md). A census names a key while a bond or a hold output under it is
// unspent (census.js namedKeys), and a key nobody names is reshared no more (census-key.js censusKeyPlan). Once a hold is spent its escrow can still need the key: 30 days on for its
// closing, and for good where the census key itself made the escrow, which then has no other leaf. So a spent hold names its key for 31 days of median time, and for as long as something
// its spend left under that key is unspent.
//
// FROM THE CHAIN ALONE, so every node plans the same reshares, one that never heard of the slash too. A stranger prolongs nothing: a hold is there only by the census key's signature, and
// what counts as left under the key are outputs of the transactions that spent the hold and then its escrow, never a payment to the same script from outside, nor the owner's return. Nor
// does an output below dust (spec ruling, #6134 comment 19724).
//
// FROM PROTOCOL 44 ON, AND THE CENSUS ITSELF SAYS WHETHER THAT IS IN FORCE: version-in-force.js over its own entries, as #3801's rule for a record's body. No height is named.
import { candidatesIn, chainFactsAt, chainViewOf, slashStartOf } from './census.js';
import { P2TR_DUST_SATS } from './arbitration-tx.js';
import { medianTimePast } from './beacon.js';
import { HOLD_INTERNAL_KEY, TAPLEAF_VERSION, escrowLeafOfRelease, fallbackLeaf, tapBranchHash, tapLeafHash, tapTweak } from './bond-script.js';
import { SLASH_HELD_VERSION, SUPPORTED_PROTOCOL_VERSIONS, runsSlashHeld } from './constants.js';
import { toHex } from './hash.js';
import { versionInForce } from './version-in-force.js';

export const CENSUS_KEY_HELD_SEC = 31 * 86400;

/** What spent an outpoint at or below the view's height: { tx, height, leaf }, `leaf` the tapscript it ran, null for any other spend. Null while it is unspent. */
function spendOf(facts, outpoint) {
  const tx = facts.spentIn.get(outpoint);
  if (!tx) return null;
  const at = tx.inputs.findIndex((x) => `${toHex(x.previousTxid)}:${x.previousVout}` === outpoint), stack = (tx.witnesses && tx.witnesses[at]) || [];
  const items = stack.length > 2 && stack[stack.length - 1][0] === 0x50 ? stack.slice(0, -1) : stack, control = items[items.length - 1];
  // ONLY LEAF VERSION 0xc0 RAN AS A SCRIPT: Bitcoin takes a leaf of any other version without a signature
  const ran = items.length > 1 && control.length >= 33 && (control[0] & 0xfe) === TAPLEAF_VERSION;
  return { tx, height: facts.spentAt.get(outpoint), leaf: ran ? items[items.length - 2] : null };
}

/** The script of the escrow a hold's spend by `leaf` may leave: with the panels' leaf after a release, the census key's alone after a fallback, none after the owner's return. */
function escrowScriptOf(leaf, censusKey, { holdBlocks, fallbackBlocks }, tweakPoint) {
  const fallback = fallbackLeaf({ censusKey, fallbackBlocks }), release = escrowLeafOfRelease(leaf, holdBlocks);
  if (!release && toHex(leaf) !== toHex(fallback)) return null;
  const root = release ? tapBranchHash(tapLeafHash(release), tapLeafHash(fallback)) : tapLeafHash(fallback);
  return `5120${toHex(tweakPoint(HOLD_INTERNAL_KEY, tapTweak(HOLD_INTERNAL_KEY, root)).outputKey)}`;
}

/** Whether an output to `script` of `spend`, or of a later spend of such an output, is unspent. One below dust is none. */
function leftUnspent(facts, spend, script) {
  const open = [spend.tx];
  while (open.length) {
    const tx = open.pop(), txid = toHex(tx.txid);
    for (const [i, o] of tx.outputs.entries()) {
      if (o.value < P2TR_DUST_SATS || toHex(o.script) !== script) continue;
      const next = spendOf(facts, `${txid}:${i}`);
      if (!next) return true;
      open.push(next.tx);
    }
  }
  return false;
}

/** Whether the census of these `entries` is one of protocol 44: the version in force over them. A regtest's always is, until builds list 44. */
export const censusRunsHeld = (entries, network) => network === 'regtest'
  || runsSlashHeld(versionInForce(entries, { network, versions: [...SUPPORTED_PROTOCOL_VERSIONS, SLASH_HELD_VERSION] }).version);

/**
 * THE SPENT HOLDS THAT STILL NAME THEIR KEY in the census at `height`: [{ key (hex), txid (the start's, hex as a census' `hold.txid`), height (the start's block) }]; none in a census
 * below 44. `view` and `entries` the census' own; `clocks` the network's hold clocks (slash-presig.js holdClocksOf); `tweakPoint` the caller's curve. Where the view is too short for a
 * median time, the hold counts. A seat reads the starts off this that it has no row of (arena-node slash-starts.js): once a hold is spent, no census shows its bond any more, and this
 * walk is the one place the chain still says that a slash is open. It reads no block the census has not read.
 */
export function censusHoldsSpent(view, { entries, height, network, clocks, tweakPoint }) {
  if (!censusRunsHeld(entries, network)) return [];
  const chain = chainViewOf(view);
  if (!chain.ok) throw new Error(chain.why);
  const facts = chainFactsAt(chain.blocks, height), headers = chain.blocks.map((b) => b.header), secAt = (h) => medianTimePast(headers, chain.firstHeight, h), now = secAt(height);
  const held = [];
  for (const bond of candidatesIn(chain.blocks, height, network)) {
    const outpoint = `${toHex(bond.txid)}:${bond.vout}`, startTxid = slashStartOf(facts, outpoint, bond.pubkey), start = startTxid && spendOf(facts, outpoint);
    const spent = start && start.leaf && spendOf(facts, `${startTxid}:0`);
    if (!spent) continue;
    const censusKey = start.leaf.slice(35, 67), since = secAt(spent.height), script = spent.leaf && escrowScriptOf(spent.leaf, censusKey, clocks, tweakPoint);
    if (now === null || since === null || now - since <= CENSUS_KEY_HELD_SEC || (script && leftUnspent(facts, spent, script))) held.push({ key: toHex(censusKey), txid: startTxid, height: start.height });
  }
  return held;
}
/** The keys those holds name: { key hex: how many holds }, beside a census' namedKeys. */
export const keysOfHolds = (holds) => { const held = {}; for (const h of holds) held[h.key] = (held[h.key] || 0) + 1; return held; };
/** The keys that spent holds still name in the census at `height`: keysOfHolds over censusHoldsSpent. */
export const censusKeysHeld = (view, opts) => keysOfHolds(censusHoldsSpent(view, opts));
