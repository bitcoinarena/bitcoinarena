// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// The census: which bonds exist at a height, canonicalised and Merkle-rooted.
//
// Two decisions here are load-bearing and both look like details.

import { newestUpdates, updatesInBlock } from './advert-update.js';
import { ancestorMarker, ancestorAdvertId, decodeAncestorAdvert } from './ancestor.js';
import { reaffirmedBonds } from './reaffirm.js';
import { protocolVersionName } from './protocol-version.js';
import { Writer } from './encode.js';
import { taggedHash, fromHex, toHex } from './hash.js';
import { TAG, ROLES, PROTOCOL_VERSION, TYPE_CENSUS_LEAF, BOND_SUM_VERSION, networkOf, chainCensusSumPoint, namesNoDraw } from './constants.js';
import { roleFloorSats } from './rules.js';
import { parseTransaction, parseTransactionKept, keptForBlock, commitmentsOf, committedIds, witnessRunsOf, blockMerkleRoot } from './tx.js';

// ONE PARSE PER TRANSACTION (kanban #586/#587, measured 2026-10-23 17:11Z on a test host seat after a restart: 10 min at 100 % CPU,
// decodeAdvert 23 %, sha256 13 %, parseTransaction 7 %, readSlice 6 % - every census height parsed every transaction of its 2,017
// blocks again, and decoded every advertisement again, though the blocks themselves are kept, one copy shared by every view): a
// transaction's parse, its txid in hex and the advertisement it commits to are kept with its raw bytes (a WeakMap: they go with the
// block). The same bytes parse to the same transaction, so a kept answer is the answer.
// (kanban #4063: the parse is now kept in tx.js, one cache for every reader of the same blocks - newestUpdates parsed them all again.)
const txidHexKept = new WeakMap();
const advertKept = new WeakMap();
const parsedTx = parseTransactionKept;
// A PARSE NOT KEPT, FOR THE READINGS THAT ARE KEPT PER BLOCK THEMSELVES (kanban #5527, live-object sampling of an isolated copy of a testnet4
// seat: the census warm-up's merkle roots kept a parse of every transaction of the ~11,000-block window through parseTransactionKept -
// 405 of the 711 MB the seat held after 12 min). The merkle root, the bond candidates and the chain facts of a block are kept by block
// (keptForBlock, factsKept), so the parses they are read from are let go; a reader asking one transaction again parses it kept as before.
const parsedOnce = (raw) => (raw instanceof Uint8Array ? parseTransaction(raw) : parsedTx(raw));
function txidHexOf(tx) {
  let h = txidHexKept.get(tx);
  if (h === undefined) { h = toHex(tx.txid); txidHexKept.set(tx, h); }
  return h;
}
import {
  recognizeBond, isTaprootOutput, BOND_UNCHECKED, chainWork, merkleRootOf, blockHashOf,
  paysBondMarker, paysMarkerProgram, provesTransaction,
} from './chain.js';
import { decodeAdvert, splitSignedAdvert, advertId, hostsGame } from './advert.js';
import { BOND_TEMPLATE_V3, TAPLEAF_VERSION, maturityStands, slashStartLeaf } from './bond-script.js';
import { bondPresigStands } from './slash-presig.js';
import { bondNamesStandingKey } from './census-key.js';
import { boundOperatorOf } from './operator-binding.js';
import { poolOfRole, GAME_VERIFY } from './fee.js';
import { genesisFor } from './genesis.js';
import { dropsAbsent, withoutAbsent, absenceWithinCap, ABSENT_WHY } from './presence.js';
import { isPartialBlock, markPartial } from './partial-view.js';
import { readSlashMark, SLASH_OFFENCE_CODE, SLASH_MARK_DEPTH } from './served-file.js';
import { arbitrationCommitmentsIn } from './arbitration-tx.js';
import { runsPocketRule } from './constants.js';
export { isPartialBlock, positionIn, txCountOf, branchIn, partialViewOf } from './partial-view.js';

/**
 * One census entry, encoded.
 *
 * The outpoint leads because it is what the entry is sorted and identified by.
 *
 * `pubkey` IS THE ADVERTISEMENT'S DECLARED KEY, not a candidate's claim about
 * it. RESOLVE overwrites the field with `advert.nodePubkey` before anything
 * hashes it, for the same reason it overwrites `roles`: the body is what the
 * bond committed to, and the row beside it is somebody's transcription. A leaf
 * over the transcription would let a publisher put a key that never bonded
 * into the census, and the committee seed, the receipts and the payout all
 * read that key.
 */
// Recognition lives in `chain.js` now: it answers about an OUTPUT, and both
// this file and `acceptAdvert` need it, so it cannot sit in either one of
// them and be imported by the other. Re-exported here because the census is
// where most callers meet it.
export { recognizeBond, isTaprootOutput, BOND_UNCHECKED };

/**
 * HOW FAR BACK A CENSUS READS (§5A.2 "maturity is not expiry": a bond stands until it is spent). A census read only the 2,016 blocks below its
 * height, so a bond older than that left it with no exclusion and no reason, though it was unspent and its node served. Measured on testnet4
 * 2026-10-30: the seven guardians of federation 337ae01a, bonded together at 156,037, were last in the census of 158,052; from 158,053 the
 * federation had 0 guardian seats and no reserve key while its guardians ran, and the test host seats' bonds would have followed at 158,282-158,298.
 * the owner: "die bond muss weiterhin gültig bleiben". A round's census_root commits to its census, so the rule moves at a census height, never
 * under rounds already posted: from `fromHeight` a network's census reads from `firstBlock` - testnet4's the first block of the window of the
 * last census that held them all, so no bond but those comes back.
 */
export const CENSUS_LOOKBACK = 2016;
// EVERY NETWORK, ONE TABLE (kanban #925, spec ruling #1101 A, 2026-11-03: "Every network reads every unspent bond since its first block ... one
// table, and no fallback to a window"): §5A.2 counts a bond while it is confirmed and unspent at census_height - "it does not expire" - so a
// funding vote's season-old bond and a serving guardian's bond stay in. Mainnet from its genesis_height (genesis_parameters, #1048), from
// genesis: no mainnet round exists. Regtest from block 0, from now on: a regtest round lives one run. Testnet4 as #820 left it. A network with
// no row derives no census rather than reading a window. CENSUS_LOOKBACK stays only for testnet4's census heights below its row.
export const CENSUS_WHOLE = Object.freeze({
  testnet4: Object.freeze({ fromHeight: 158226, firstBlock: 156036 }),   // the newest posted round's census was 158,119
  regtest: Object.freeze({ fromHeight: 0, firstBlock: 0 }),
  mainnet: Object.freeze({ fromHeight: 0, firstBlock: 'genesis' }),
});
export function censusFirstBlock(censusHeight, network, { genesisHeight = null } = {}) {
  const whole = Object.hasOwn(CENSUS_WHOLE, String(network)) ? CENSUS_WHOLE[network] : null;
  if (!whole) throw new Error(`no census rule for the network ${network}: a census is not derived on it (§5A.2, kanban #925)`);
  if (whole.firstBlock === 'genesis') {
    if (!Number.isInteger(genesisHeight) || genesisHeight < 0) throw new Error(`the ${network} census reads from genesis_height, and none was given`);
    return Math.min(censusHeight, genesisHeight);
  }
  const window = Math.max(0, censusHeight - CENSUS_LOOKBACK);
  return censusHeight >= whole.fromHeight ? Math.min(window, whole.firstBlock) : window;
}

export function encodeEntry(e) {
  const w = new Writer();
  w.bytes32(e.txid);
  w.u32(e.vout);
  w.bytes32(e.pubkey);
  w.u64(e.bondSats);
  w.u32(e.height);
  w.vec([...e.roles].sort(), (r, ww) => ww.u8(ROLES.indexOf(r)),
        { sortedBy: (a, b) => (a < b ? -1 : a > b ? 1 : 0) });
  // AND THE GAMES IT HOSTS (§0A.4), for the reason `roles` is here: the game/verify draw reads them, so the
  // root commits to them. Taken off the advertisement by RESOLVE, as the roles are.
  if (!Array.isArray(e.hostedGames)) throw new Error('a census entry names the games its node hosts ([] for none)');
  w.vec(e.hostedGames, (g, ww) => ww.bytes32(g));
  return w.finish();
}

export const leafHash = (e) => taggedHash(TAG.censusLeaf, encodeEntry(e));

/**
 * Compare two entries by (txid, vout).
 *
 * NOT by H(pubkey), which earlier drafts specified and which looks equivalent.
 * It is not: a node can grind a pubkey until its hash lands wherever it likes,
 * and the census order feeds the committee seed. A txid cannot be chosen after
 * the funding transaction is confirmed.
 */
/**
 * HOW MANY BONDED NODES A ROUND OF THIS NETWORK NEEDS, and where that comes
 * from.
 *
 * `census_min_nodes` is a GENESIS parameter - "everything above that a network
 * cannot change about itself lives in one block, fixed when the network is
 * created and committed in `network_id`" - and the three networks name 10, 3
 * and 2. Measured before this: it was written into the network id and read by
 * nothing. Not one file in any `src/` and not one test consulted it, so the
 * one number that says whether a round can be held at all was decoration.
 *
 * A caller does not get to pass it. That is the same discipline the
 * arbitration set needed in 24 and the confirmation depth needed in 25: a
 * number a caller picks is a number the operator picks, and an operator who
 * can lower the minimum can hold a round on a census of one.
 *
 * PER ROLE, WITH ONE FIELD. The spec writes `census_min_nodes per role`; this
 * build carries a single `u16`, so the one number is applied to each role
 * separately - which is stricter than splitting it and does not move a single
 * network id. The gap is written down in TASKBOOK rather than closed by
 * inventing a second genesis field.
 */
export function censusMinimumFor(contract) {
  if (!contract || !contract.networkId)
    throw new Error('that round names no network, so nothing says how small a census is too small');
  const network = networkOf(contract.networkId);
  if (network === null)
    throw new Error('that round names a network this build has no genesis for');
  const minimum = genesisFor(network).censusMinNodes;
  if (!Number.isInteger(minimum) || minimum <= 0)
    throw new Error(`${network} names no minimum census, so no round of it can be held`);
  return { network, minimum };
}

/**
 * IS THIS CENSUS BIG ENOUGH TO HOLD A ROUND FOR THAT ROLE?
 *
 * Answered by name, because "false" tells a node nothing it can act on and
 * nothing it can show a player. The count is of entries DECLARING THE ROLE,
 * which is what 5A.3 makes eligibility mean - a settlement node is not a game
 * node that happens to be bonded.
 */
/**
 * MAY THIS ENTRY SERVE THIS ROUND IN THIS ROLE: it declares the role, and for the game/verify pool (game, verify) it hosts
 * the round's game (§0A.4). Settlement and relay are game-agnostic: they sign payout tables and hold
 * custody, never replay, so they are drawn from the whole census.
 */
export function eligibleFor(e, contract, role) {
  if (!(e.roles || []).includes(role)) return false;
  if (poolOfRole(role) !== GAME_VERIFY) return true;
  // A MARKET WITH A SOURCE (kanban #920): every bonded node hosts it, whatever its advertisement lists. The whitelist of sources is another matter: the ballot's (#921)
  if (contract && contract.event && contract.event.allBonded === true) return true;
  return hostsGame(e, contract && contract.gameId);
}

/**
 * THE FLOOR THE DRAW ADMITS A KEY AT, FOR THAT ROLE (§5A.3 "bond_amount >= bond_min(role)", §6 bond_min per role): the role's own
 * floor where the contract names its rules, its bond_min otherwise; one draw for both roles (a v2 round) takes the higher of the two.
 * selectCommittee admits and weighs at this floor, and meetsCensusMinimum counts at it, so the two cannot answer about different nodes.
 */
export function drawFloorSats(contract, role) {
  return namesNoDraw(contract)
    ? [roleFloorSats(contract, 'game'), roleFloorSats(contract, 'settlement')].reduce((a, b) => (a > b ? a : b))
    : roleFloorSats(contract, role);
}

/** MAY THE DRAW TAKE THIS ENTRY FOR THAT ROLE: eligibleFor the role, and for one draw for both roles (a v2 round) eligible for both. */
export const drawEligible = (e, contract, role) => (namesNoDraw(contract)
  ? eligibleFor(e, contract, 'game') && eligibleFor(e, contract, 'settlement')
  : eligibleFor(e, contract, role));

export function meetsCensusMinimum(entries, contract, role) {
  const { network, minimum } = censusMinimumFor(contract);
  // DISTINCT NODE KEYS AT OR ABOVE THE ROUND'S FLOOR, NOT ROWS (kanban #2850, #1489 r26-census-1): protocol 19 keeps every bond output as its own
  // row, so one key with several outputs (or a row below bond_min) met census_min_nodes alone and selectCommittee then drew a committee of one key.
  // The rows are merged by key first - summed under protocol 19, each row on its own before - and only keys at the round's floor count.
  // AT THE ROLE'S FLOOR, NOT bond_min (kanban #3571): a contract naming its rules names a floor per role (§6), and the draw admits only keys
  // at it (selectCommittee). Counting at bond_min let a creator name bond_min at the floor in force - every honest node counted - and a role
  // floor only their own bonds reach: the minimum was met by nodes the draw never takes, and the committee was the creator's keys alone.
  // The census of a role is the nodes eligible for it (§5A.3 bond_amount >= bond_min(role)), so census_min_nodes is counted there - and
  // under one draw for both roles, over the keys that draw can take.
  const floor = contract && typeof contract.bondMinSats === 'bigint' ? drawFloorSats(contract, role) : null;
  const byKey = new Map();
  for (const e of (entries || []).filter((x) => x && drawEligible(x, contract, role))) {
    if (!e || !(e.pubkey || (e.advert && e.advert.nodePubkey))) continue;
    const k = nodeKeyOf(e).split('|')[0], b = BigInt(e.bondSats || 0);
    byKey.set(k, sumsBonds(contract) ? (byKey.get(k) || 0n) + b : ((byKey.get(k) || 0n) > b ? byKey.get(k) : b));
  }
  const have = [...byKey.values()].filter((b) => floor === null || b >= floor).length;
  // FOR GAME/VERIFY ONLY THE NODES HOSTING THE ROUND'S GAME COUNT (§0A.4): a game too few nodes host has no
  // paying rounds, and says why
  if (have < minimum && poolOfRole(role) === GAME_VERIFY)
    return {
      ok: false, have, need: minimum, network,
      why: `that census carries ${have} ${role} node${have === 1 ? '' : 's'} where ${network} was born needing ${minimum}, counting only `
        + `the nodes that host game ${contract.gameId instanceof Uint8Array ? toHex(contract.gameId).slice(0, 16) : '(none)'} (§0A.4): no round of it is drawn`,
    };
  if (have < minimum)
    return {
      ok: false, have, need: minimum, network,
      why: `that census carries ${have} ${role} node${have === 1 ? '' : 's'} where `
        + `${network} was born needing ${minimum}`,
    };
  return { ok: true, have, need: minimum, network };
}

export function compareEntries(a, b) {
  for (let i = 0; i < 32; i++) {
    if (a.txid[i] !== b.txid[i]) return a.txid[i] < b.txid[i] ? -1 : 1;
  }
  return a.vout === b.vout ? 0 : a.vout < b.vout ? -1 : 1;
}

/**
 * Merkle root over the sorted leaves.
 *
 * An odd node is PROMOTED, not duplicated. Duplicating the last leaf is what
 * Bitcoin does and it is why CVE-2012-2459 exists: two different leaf sets can
 * produce one root. Promotion has no such pair.
 */
export function merkleRoot(leaves) {
  if (leaves.length === 0) return new Uint8Array(32);
  let level = leaves;
  while (level.length > 1) {
    const next = [];
    for (let i = 0; i < level.length; i += 2) {
      if (i + 1 === level.length) { next.push(level[i]); continue; }
      const pair = new Uint8Array(64);
      pair.set(level[i], 0);
      pair.set(level[i + 1], 32);
      next.push(taggedHash(TAG.censusBranch, pair));
    }
    level = next;
  }
  return level[0];
}

/**
 * THE HEIGHT AND THE DEPTH, BOTH OFF THE CONTRACT.
 *
 * 5A.11: "The Round Contract contains: `census_height, census_confirmations`."
 * The height was taken from the contract already and the depth beside it was
 * still an argument, so a caller could recompute an honest census at a depth
 * nobody signed up to - and a census is what picks the committee.
 *
 * AND THE TIP IS THE CHAIN'S. It used to be a caller's integer, and the old
 * comment here said that was fine because "the tip is OBSERVED chain state,
 * not a rule". Observed from what? There was no chain in this file to observe
 * it from, so it was asserted: a high tip matured a shallow bond and a low one
 * emptied the census. It is now the last height of the view the census was
 * read from, which is what makes that sentence true.
 */
function depthRuleOf(contract, view) {
  if (!contract || !Number.isInteger(contract.censusHeight))
    throw new Error('that round names no census height');
  if (!Number.isInteger(contract.censusConfirmations))
    throw new Error('that round names no confirmation depth');

  // A TIP BELOW THE CENSUS HEIGHT IS NOT A SHALLOW CHAIN, IT IS THE WRONG
  // QUESTION. The census is the chain up to `census_height`, so a view that
  // ends before it has not reached the census yet - and the arithmetic said so
  // by printing "-979 confirmations deep", which is not a depth and not an
  // answer.
  // `beforeCensus` says so in a field: the one refusal here that a longer chain
  // answers, so a caller can wait for the chain instead of reading the sentence.
  if (view.tipHeight < contract.censusHeight)
    throw Object.assign(new Error(
      `that chain ends at height ${view.tipHeight}, before this round's census `
      + `height ${contract.censusHeight}`), { beforeCensus: true });

  // AND A VIEW THAT BEGINS AFTER IT CARRIES NO BLOCK THE CENSUS IS ABOUT.
  // Measured: it returned ok, an empty census, and the reason "no such outpoint
  // between height 900001 and 900000" - a range that runs backwards, from a
  // view that had not seen a single block at or before the census height. The
  // mirror of the rule above: one end of the window has to be on each side of
  // `census_height` or the view is not looking at this census at all.
  if (view.firstHeight > contract.censusHeight)
    throw new Error(
      `that chain begins at height ${view.firstHeight}, after this round's census `
      + `height ${contract.censusHeight}`);

  return {
    censusHeight: contract.censusHeight,
    censusConfirmations: contract.censusConfirmations,
    tipHeight: view.tipHeight,
  };
}

/**
 * 5A.4 STEPS 4 AND 5: sort by outpoint, hash the leaves, root them.
 *
 * Immutable per height by construction - the same inputs give the same root,
 * which is what lets a node compute it once and cache it forever.
 *
 * NO ROOT OVER AN UNRESOLVED ENTRY. Every entry must carry the id of the
 * advertisement it resolved to, and RESOLVE is the only thing that puts one
 * there. This is not a flag: `advertId` is the hash the bond output committed
 * to, the thing step 2 exists to find. Without the guard the natural way to
 * use this package - scan, then root - skipped steps 2 and 3 in silence and
 * produced a root over nodes nobody had checked.
 *
 * 5A.4 wants that hash IN the leaf ("outpoint || advertisement hash || ..."),
 * where this leaf still carries a pubkey. That divergence is recorded and not
 * fixed here because it moves every census root; requiring the hash to be
 * KNOWN costs nothing and moves nothing.
 *
 * The height, depth and spend filters are re-applied rather than trusted from
 * upstream. SCAN read them off the chain; repeating them here means a set that
 * reaches this function by some other road cannot smuggle a late or spent
 * output into a root.
 */
export function commitCensus(entries, { contract, view }) {
  const { censusHeight, censusConfirmations } = depthRuleOf(contract, viewOrThrow(view));
  return censusRootOf(entries, { censusHeight, censusConfirmations });
}

/**
 * THE ROOT OF A SET OF RESOLVED ENTRIES AT A HEIGHT AND DEPTH, with no chain view (spec 5A.6): the same
 * filters, sort and tree `commitCensus` applies - it calls this - so a client that verified each entry against headers
 * it agreed itself computes byte for byte the root a seat derives from blocks, and compares it with the round's.
 */
export function censusRootOf(entries, { censusHeight, censusConfirmations }) {
  for (const e of entries)
    if (!(e.advertId instanceof Uint8Array) || e.advertId.length !== 32)
      throw new Error('that entry has not been resolved: no advertisement stands behind it');

  const eligible = entries
    .filter((e) => e.height <= censusHeight)
    // DEPTH AT THE CENSUS HEIGHT, as SCAN measures it (5A.4 step 1, "unspent AT census_height with >= census_confirmations
    // depth"): measured against the tip, a bond shallow at the census became deep once the chain grew, and the root a
    // node committed to depended on when it asked (TASKBOOK 23145; the spec audit of 2026-10-04 found these two left).
    .filter((e) => censusHeight - e.height + 1 >= censusConfirmations)
    .filter((e) => !e.spent)
    .sort(compareEntries);

  for (let i = 1; i < eligible.length; i++)
    if (compareEntries(eligible[i - 1], eligible[i]) === 0)
      throw new Error('duplicate outpoint in census');

  const leaves = eligible.map(leafHash);
  return { entries: eligible, leaves, root: merkleRoot(leaves) };
}

/**
 * THE ENTRIES A ROOT WAS TAKEN OVER, AS ONE HASH.
 *
 * 5A.4 makes the root a function of a set and a height: "census_root[role] =
 * Merkle root over their canonical serialization". So a check that a contract
 * names the right root is a comparison against a SET, and a set an accuser
 * chooses is no check at all - hand in a different list and any honest
 * contract looks wrong.
 *
 * The same discipline `payoutInputsId` needed for row 3 of 5A.3, and for the
 * same reason: whoever presents the accusation must be bound to the inputs
 * before the arithmetic is worth anything.
 *
 * SORTED THE CENSUS'S OWN WAY, by outpoint, not by a second rule invented
 * here. 5A.4 is explicit that sorting by `H(node_pubkey)` is grindable - "a
 * node can mine a pubkey to sit anywhere it likes" - and the census already
 * sorts by `(funding_txid, vout)`, which cannot be chosen after the fact.
 */
export function censusInputsId({ contract, view, entries }) {
  const chain = viewOrThrow(view);
  const { censusHeight, censusConfirmations, tipHeight } = depthRuleOf(contract, chain);
  const firstHeight = chain.firstHeight;
  const w = new Writer();
  w.u8(TYPE_CENSUS_LEAF);
  w.u16(PROTOCOL_VERSION);
  w.u32(censusHeight);
  w.u32(censusConfirmations);
  w.u32(tipHeight);

  // AND WHERE THE CHAIN THE ROOT WAS TAKEN OVER STARTED. Measured: a view
  // beginning after a bond's funding block reports that bond as "no such
  // outpoint" and derives a DIFFERENT root, ok and all - so two parties with
  // the same chain but different windows agreed on nothing and were told
  // nothing. 5A.2 says the eligible set is "a pure function of the chain up to
  // census_height", and a window is not the chain. Committing the start does
  // not make a short window correct; it makes it a different set of inputs,
  // which is what `boundTo` is for.
  w.u32(firstHeight);
  w.vec([...entries].sort(compareEntries), (e, ww) => {
    ww.bytes(encodeEntry(e), encodeEntry(e).length);
    ww.u8(e.spent ? 1 : 0);
  });
  return taggedHash(TAG.censusInputs, w.finish());
}

/**
 * DOES THIS ROUND NAME THE ROOT ITS OWN CENSUS DERIVES TO?
 *
 * 5A.4: "The Round Contract names `census_height` and both roots. Any
 * participant recomputes them; A CONTRACT WHOSE ROOTS DO NOT MATCH THE CHAIN
 * IS INVALID and no honest node will issue receipts against it."
 *
 * Until this, `censusRoot` was named by every contract and read by no code at
 * all - measured with a grep before the check was written. A round could name
 * any thirty-two bytes and be played, which makes the committee whatever the
 * round's author said it was.
 *
 * THE HEIGHT IS THE CONTRACT'S, not the caller's. Recomputing at another
 * height is recomputing a different census, and a caller who could choose it
 * could make an honest contract look wrong.
 *
 * Answered rather than thrown, like every other decision in this package: a
 * malformed census is a refusal with a reason, not an exception handed to
 * whoever asked whether a round may be played.
 */
export function censusRootMatchesRound(contract, { entries, view, boundTo }) {
  if (!contract || !(contract.censusRoot instanceof Uint8Array)
      || contract.censusRoot.length !== 32)
    return { ok: false, why: 'that round names no census root' };
  if (!Number.isInteger(contract.censusHeight))
    return { ok: false, why: 'that round names no census height' };
  if (!Number.isInteger(contract.censusConfirmations))
    return { ok: false, why: 'that round names no confirmation depth' };
  if (!Array.isArray(entries))
    return { ok: false, why: 'no census entries to derive a root from' };

  // AND THE ENTRIES ARE THE PUBLISHED ONES, not whichever set the asker
  // brought. A root is a function of a SET and a height, so a caller free to
  // choose the set can make any honest contract look wrong by handing in a
  // different list - the same free variable row 3 of 5A.3 had before its
  // inputs were bound, and the same fix: whoever presents the question is
  // bound to the inputs before the arithmetic means anything.
  if (!(boundTo instanceof Uint8Array) || boundTo.length !== 32)
    return { ok: false, why: 'no committed census inputs to check those entries against' };

  let bound;
  try { bound = censusInputsId({ contract, view, entries }); }
  catch (e) { return { ok: false, why: `those census inputs cannot be committed to: ${e.message}` }; }
  if (!bound.every((b, i) => b === boundTo[i]))
    return {
      ok: false,
      why: 'those are not the census entries that were published: the set, the '
        + 'height or the depth rule differs from what was committed to',
    };

  let census;
  try {
    census = commitCensus(entries, { contract, view });
  } catch (e) {
    return { ok: false, why: `that census cannot be built: ${e.message}` };
  }

  const same = census.root.every((b, i) => b === contract.censusRoot[i]);
  return same
    ? { ok: true, root: census.root, entries: census.entries.length, why: 'the censusRoot is the one those entries derive to' }
    : {
      ok: false,
      root: census.root,
      entries: census.entries.length,
      why: 'the censusRoot this round names is not the one its entries derive '
        + `to at height ${contract.censusHeight}`,
    };
}

/**
 * Only `chainViewOf` can stamp a view as checked, and the stamp PINS the
 * numbers a caller could otherwise override. A symbol alone was not enough:
 * `{ ...verified, tipHeight: 999999 }` copies symbol-keyed properties too, so
 * a caller holding an honest view could have spread it and named any tip.
 */
const VERIFIED = Symbol('a chain view this module checked itself');
const stampOf = (v) => `${v.firstHeight}:${v.blocks.length}:${v.tipHeight}`;

/**
 * THE CHAIN A CENSUS IS READ FROM, AND THE PROOF THAT IT IS ONE.
 *
 * 5A.2: "The eligible set is therefore a pure function of THE CHAIN up to
 * `census_height`. Two parties with the same chain compute the same census."
 * That sentence has a load-bearing word in it, and until this the census took
 * a bag of `{height, transactions}` - no header, no work, no link - so two
 * chains that disagreed about Bitcoin both derived cleanly, to different
 * roots, and nothing in the package could say which was the chain.
 *
 * A VIEW IS `{ blocks, firstHeight }`, each block `{ header, transactions }`,
 * and four things are checked, none of them optional:
 *
 *   mined      every header's hash meets the target it claims. `chainWork`
 *              adds a header's work only after that, "because a header nobody
 *              mined contributes whatever difficulty its author felt like
 *              writing down".
 *   linked     each header names the one before it. A list that does not link
 *              is not a chain however long it is.
 *   contained  each block's transactions hash to the merkle root ITS OWN
 *              header commits to. Without this the headers are decoration: a
 *              real mined header with a fabricated transaction list would
 *              pass, which is precisely the forgery 25.1 says a provider must
 *              not be able to commit ("a list provider can then OMIT but not
 *              FORGE").
 *   placed     heights are positional from `firstHeight`, so nobody asserts
 *              one, and the TIP is the last block's height rather than a
 *              number a caller chose.
 *
 * The work is returned so competing views can be compared, which is 25.1's
 * rule: "block headers from several independent sources, MOST WORK WINS".
 */
function merkleKept(txs) {
  return keptForBlock(txs, 'merkle', () => {
    const ids = txs.map((raw) => parsedOnce(raw).txid);
    return { count: ids.length, root: ids.length ? blockMerkleRoot(ids) : null };
  });
}

export function chainViewOf(view) {
  if (!view || !Array.isArray(view.blocks) || !view.blocks.length)
    return { ok: false, why: 'a chain view is at least one block' };
  if (!Number.isInteger(view.firstHeight))
    return { ok: false, why: 'a chain view says which height it starts at' };

  const headers = [];
  for (const block of view.blocks) {
    if (!block || !(block.header instanceof Uint8Array))
      return { ok: false, why: 'every block in a chain view carries its header' };
    if (!Array.isArray(block.transactions))
      return { ok: false, why: 'every block in a chain view carries its transactions' };
    headers.push(block.header);
  }

  const linked = chainWork(headers);
  if (!linked.ok)
    return { ok: false, why: `that is not a chain: ${linked.why}`, at: linked.at };

  const blocks = [];
  for (let i = 0; i < view.blocks.length; i++) {
    const height = view.firstHeight + i;
    // A PARTIAL BLOCK (kanban #925): its kept transactions, each proved into this header by its own branch, instead of the whole list
    if (isPartialBlock(view.blocks[i])) {
      const proved = partialBlockProved(view.blocks[i], height);
      if (!proved.ok) return proved;
      blocks.push(proved.block);
      continue;
    }
    if (view.blocks[i].positions !== undefined)
      return { ok: false, why: `block ${height} is offered as part of a block, and only a seat's own index (partialViewOf) makes one` };
    // THE ROOT OF A BLOCK'S TRANSACTIONS, READ ONCE PER LIST (kanban #4063: every census of a ~8,300-block view hashed every transaction's
    // merkle tree again - 0.9 s of each derivation on a test machine). Compared with this header's claim on every call, as before.
    let read;
    try { read = merkleKept(view.blocks[i].transactions); }
    catch (e) { return { ok: false, why: `block ${height} carries something that is not a transaction: ${e.message}` }; }

    const claimed = merkleRootOf(view.blocks[i].header);
    if (read.count) {
      const root = read.root;
      if (!root.every((b, k) => b === claimed[k]))
        return {
          ok: false,
          why: `block ${height} does not contain the transactions offered with it`,
        };
    } else if (!claimed.every((b) => b === 0)) {
      // AND A BLOCK CANNOT BE EMPTIED BY OFFERING NOTHING FOR IT. Measured: a
      // real header committing to a real merkle root, handed over with its
      // transaction list stripped, was accepted as a chain and the bond in it
      // simply vanished from the census. 25.1 allows a provider to OMIT, and
      // the answer to omission is asking another - but a view that CONTRADICTS
      // ITS OWN HEADER is not omitting, it is claiming a block Bitcoin does
      // not have. Every real block has at least a coinbase, so the only
      // transaction list consistent with no transactions is a root of zero.
      return {
        ok: false,
        why: `block ${height} is offered with no transactions, and its header `
          + 'commits to some',
      };
    }
    blocks.push({ height, header: view.blocks[i].header, transactions: view.blocks[i].transactions });
  }

  const checked = {
    ok: true,
    blocks,
    work: linked.work,
    firstHeight: view.firstHeight,
    tipHeight: view.firstHeight + view.blocks.length - 1,
  };
  checked[VERIFIED] = stampOf(checked);
  return checked;
}

/**
 * A PROVEN PARTIAL VIEW (kanban #925 part 2 step 2, spec ruling #1101 A). A seat's Arena index (arena-node/src/arena-index.js) keeps
 * every header and, of each block, only the transactions that carry a Bitcoin Arena output or spend a bond it watches - each with its
 * position and its merkle branch. A view built from it carries every header (so it is checked mined and linked exactly as a whole view
 * is) and, per block, those transactions: `{ header, transactions, positions, branches, txCount }`. In place of the whole-list merkle
 * root, every transaction it carries is proved into its own header (chain.js provesTransaction) at its position, with a branch as long
 * as a tree of txCount leaves is deep.
 *
 * A BRANCH PROVES INCLUSION, NOT COMPLETENESS. It says a transaction is in that block at that position; it cannot say the block holds no
 * other transaction a reader would have wanted. §25.1: "a list provider can then OMIT but not FORGE" - and here the list provider is
 * the seat itself: the index was filled from this seat's own bitcoind, block by block, by the same recognisers the readers use, and its
 * completeness rests on that, not on anything in the view. So a partial block is taken only from a view this module built itself
 * (partialViewOf, which registers each block object it makes); a block handed in from anywhere else that says it is partial is refused,
 * as a whole view that omits a transaction always was. Readers that want a transaction's position or branch ask positionIn / branchIn,
 * which answer the same for a whole block.
 */
function partialBlockProved(block, height) {
  const { transactions, positions, branches, txCount } = block;
  if (!Array.isArray(transactions) || !Array.isArray(positions) || !Array.isArray(branches)
      || transactions.length !== positions.length || transactions.length !== branches.length)
    return { ok: false, why: `block ${height} is offered in part, and its transactions, positions and branches do not pair up` };
  if (!Number.isInteger(txCount) || txCount < 1) return { ok: false, why: `block ${height} is offered in part with no transaction count` };
  let depth = 0; while ((1 << depth) < txCount) depth++;
  for (let k = 0; k < transactions.length; k++) {
    const p = positions[k];
    if (!Number.isInteger(p) || p < 0 || p >= txCount || (k && p <= positions[k - 1]))
      return { ok: false, why: `block ${height} offers a transaction at position ${p}, out of order or outside its ${txCount}` };
    let tx;
    try { tx = parsedTx(transactions[k]); }
    catch (e) { return { ok: false, why: `block ${height} carries something that is not a transaction: ${e.message}` }; }
    if (!Array.isArray(branches[k]) || branches[k].length !== depth || !provesTransaction(block.header, tx.txid, branches[k], p))
      return { ok: false, why: `block ${height} does not contain the transaction offered at position ${p}` };
  }
  const out = markPartial({ height, header: block.header, transactions, positions, branches, txCount });
  return { ok: true, block: out };
}

/**
 * A view, verified, or the reason it is not one - as a throw, because the
 * functions below it are the ones that already throw on a malformed round.
 *
 * THE `ok` FLAG IS NOT TAKEN ON TRUST. An earlier draft short-circuited on
 * `view.ok === true`, and the vector generator promptly handed in
 * `{ ok: true, blocks: [], tipHeight: 900100 }` - a "chain" with no blocks
 * asserting any tip it liked, which is exactly the hole this letter closed
 * wearing a different hat. The stamp below is a module-private symbol, so only
 * `chainViewOf` can put it there.
 */
function viewOrThrow(view) {
  if (view && view[VERIFIED] && view[VERIFIED] === stampOf(view)) return view;
  const seen = chainViewOf(view);
  if (!seen.ok) throw new Error(seen.why);
  return seen;
}

/**
 * MOST WORK WINS, and it is Bitcoin's rule rather than a vote.
 *
 * 25.1: "block headers from several independent sources, most work wins... A
 * list provider can then OMIT but not FORGE, and omission is answered by
 * asking a second one." A view that is not a chain is not in the running - it
 * is not a competing answer, it is a bad source.
 *
 * A TIE IS BROKEN BY THE TIP HASH, NOT BY WHICHEVER ARRIVED FIRST.
 *
 * `mostWork` takes the first of an equal pair, which is right for a NODE
 * choosing its own tip - that is Bitcoin's first-seen rule, and a node is
 * allowed to have been somewhere when a block arrived. A CENSUS is not allowed
 * that: 5A.2 says "two parties with the same chain compute the same census",
 * and measured before this, two equal-work chains gave eligible 1 offered one
 * way round and eligible 0 the other, from the same two inputs.
 *
 * The tip hash is the intrinsic value to break it on: it is the work itself,
 * so nobody can pick it after the fact, and both parties compute the same
 * comparison from the same two chains. Lower hash wins, arbitrarily but
 * fixed - what matters is that it is the same everywhere.
 */
export function bestChainView(views) {
  const offered = Array.isArray(views) ? views : [views];
  const checked = offered.map(chainViewOf);
  const running = checked.filter((v) => v.ok);
  if (!running.length)
    return { ok: false, why: checked.length ? checked[0].why : 'no chain to read the census from' };

  const tipOf = (v) => blockHashOf(v.blocks[v.blocks.length - 1].header);
  let best = running[0];
  for (const v of running) {
    if (v.work > best.work) { best = v; continue; }
    if (v.work < best.work) continue;
    const a = tipOf(v);
    const b = tipOf(best);
    for (let i = 0; i < 32; i++) {
      if (a[i] === b[i]) continue;
      if (a[i] < b[i]) best = v;
      break;
    }
  }
  return { ...best, refused: checked.filter((v) => !v.ok).map((v) => v.why) };
}

/**
 * 5A.4 STEP 1, SCAN: the chain says where an output was and whether it is
 * still there. Not the party handing the census over.
 *
 * "SCAN all outputs created at or before census_height whose script matches
 * the bond template (5A.3B) and that are unspent at census_height with >=
 * census_confirmations depth."
 *
 * WHAT THIS DOES AND WHAT IT CANNOT. Three of those four conjuncts are read
 * off the blocks here: WHERE an outpoint was created, WHETHER it was spent at
 * or before the census height, and HOW DEEP it is. `commitCensus` applies all
 * three too - to fields the caller supplied. That is the difference: a
 * census used to be a bag of entries someone asserted heights and spends for,
 * and this derives both from the chain, so a publisher who lies about either
 * is caught by anyone holding the same blocks.
 *
 * THE FOURTH CONJUNCT IS NOT HERE AND IS NOT FAKED. Finding which outputs are
 * bonds at all needs `BOND_MARKER` - 25.1's single dust address that puts every
 * bond in the compact filters - and `BOND_MARKER` is `null` in this protocol
 * by a decision recorded in `constants.js`: it is a genesis parameter, fixed
 * once before the first bond exists, and writing a plausible address into a
 * source tree would settle it by accident. `bondMarker()` throws for exactly
 * that reason. So the candidate outpoints come IN - from the advertisements a
 * node already holds, which name `bondTxid` and `bondVout` - and enumerating
 * them from the chain alone waits on that parameter, not on a daemon.
 *
 * A BLOCK IS `{ height, transactions }`, transactions being raw bytes. Nothing
 * here fetches: the caller brings the blocks, and two callers holding the same
 * blocks get the same census or neither does.
 */
/**
 * WHEN EACH OUTPOINT APPEARED AND WHETHER IT WAS SPENT, read off the blocks.
 *
 * One reader, used by SCAN and by RESOLVE, because two readers of the same
 * chain are two answers waiting to differ. 5A.2 makes the census "a pure
 * function of the chain up to census_height", so nothing after that height is
 * looked at: a block later than the census is a block the census did not see,
 * and reading it would make the answer depend on when a node happened to ask.
 */
export function chainFactsAt(blocks, censusHeight) {
  const kept = chainFactsKept(blocks, censusHeight);
  if (kept) return kept;
  return chainFactsRead(blocks, censusHeight);
}

// THE SAME FACTS, READ ONCE PER CHAIN AND KEPT AS IT GROWS (kanban #4063, measured 2026-12-02: a live testnet4 seat's census reads every block
// from 156,036 - ~8,300 blocks, 88,000 transactions - and chainFactsAt built its four maps over all of them twice per census, every census
// height again; a posted series derives seven, and with newestUpdates and the merkle checks a posting held a seat's loop ~2 min).
// A view of consecutive heights is read into one index per first block, extended block by block as later heights are asked, and answered at
// any height it covers by the heights it holds: created where the first copy of a txid appeared, spent at the last spend at or below the
// height - what reading the blocks up to that height gives. The blocks are compared by their transaction lists (the very objects, shared
// by every view of the block cache), so a view on another branch is another index. At most FACTS_LINEAGES are kept.
const FACTS_LINEAGES = 3;
const FACTS_ROLLBACK_MAX = 288;     // the most blocks a kept index is rolled back by (two days of blocks); a view leaving it deeper reads its own
const factsKept = [];
/** How many chain-facts indexes are kept (for tests, kanban #5527). */
export const chainFactsLineages = () => factsKept.length;
function chainFactsKept(blocks, censusHeight) {
  if (!Array.isArray(blocks) || !blocks.length || !Number.isInteger(censusHeight)) return null;
  const first = blocks[0] && blocks[0].height;
  if (!Number.isInteger(first)) return null;
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (!b || b.height !== first + i || !Array.isArray(b.transactions)) return null;
  }
  const n = Math.max(0, Math.min(blocks.length, censusHeight - first + 1));
  let state = null, fork = null;
  for (const s of factsKept) {
    if (s.first !== first) continue;
    const upTo = Math.min(n, s.txs.length);
    let i = 0;
    while (i < upTo && s.txs[i] === blocks[i].transactions) i++;
    if (i === upTo) { state = s; break; }
    if (i > 0 && s.txs.length - i <= FACTS_ROLLBACK_MAX && (!fork || i > fork.at)) fork = { s, at: i };
  }
  // A VIEW THAT LEAVES A KEPT INDEX NEAR ITS TOP IS THE SAME CHAIN WITH ANOTHER TIP (kanban #5527: heap snapshots of an isolated testnet4 seat
  // copy on the live 42 tree, 30 min after start - two lineages of 11,130 and 11,131 blocks from the same first block, 162.5 MB each, that
  // differed only in their last block: a tip block replaced, as testnet4's min-difficulty blocks often are, read the whole window into a
  // second index, and three were kept). The index is rolled back to the last block both hold and extended from there; what it answers
  // is what reading those blocks gives, so it is the same as a fresh index of them. Every reader of an index is synchronous (scanCensus,
  // resolveCensus), so none is holding one while it is rolled back.
  if (!state && fork) { state = fork.s; rollFactsBack(state, fork.at); }
  if (!state) {
    state = { first, txs: [], created: new Map(), spent: new Map(), spentIn: new Map() };
    factsKept.push(state);
    while (factsKept.length > FACTS_LINEAGES) factsKept.shift();
  } else { factsKept.splice(factsKept.indexOf(state), 1); factsKept.push(state); }
  try {
    for (let i = state.txs.length; i < n; i++) {
      const block = blocks[i];
      const height = block.height;
      for (const raw of block.transactions) {
        const tx = parsedOnce(raw);
        const txid = txidHexOf(tx);
        // the raw, not the parse's outputs (kanban #5527: heap snapshots of an isolated testnet4 seat copy on the live 42 tree - the three
        // lineages held 232 MB, the created map of the census window 97 MB of it, mostly every output's value and script view of ~120,000
        // transactions). An output is asked for only of a bond candidate; it is read again from the raw then (parsedTx, kept with it).
        if (!state.created.has(txid)) state.created.set(txid, { height, raw, n: tx.outputs.length });
        for (const input of tx.inputs) {
          const key = `${toHex(input.previousTxid)}:${input.previousVout}`;
          const had = state.spent.get(key);
          if (had === undefined) { state.spent.set(key, height); state.spentIn.set(key, raw); }
          else if (Array.isArray(had)) { had.push(height); state.spentIn.get(key).push(raw); }
          else { state.spent.set(key, [had, height]); state.spentIn.set(key, [state.spentIn.get(key), raw]); }
        }
      }
      state.txs.push(block.transactions);
    }
  } catch (e) {
    // a block that does not parse: this index is dropped (it may hold part of that block) and the error is the caller's, as before
    const at = factsKept.indexOf(state);
    if (at >= 0) factsKept.splice(at, 1);
    throw e;
  }
  return chainFactsIndexedAt(state, first + n - 1);
}
// Takes the blocks from `at` on out of a kept index: a txid first seen in them is no longer created, and their spends are dropped (each
// outpoint's spends are kept in height order, so they are the last ones).
function rollFactsBack(state, at) {
  const cut = state.first + at;
  for (let i = state.txs.length - 1; i >= at; i--) {
    for (const raw of state.txs[i]) {
      const tx = parsedOnce(raw);
      const txid = txidHexOf(tx);
      const rec = state.created.get(txid);
      if (rec && rec.height >= cut) state.created.delete(txid);
      for (const input of tx.inputs) {
        const key = `${toHex(input.previousTxid)}:${input.previousVout}`;
        const had = state.spent.get(key);
        if (had === undefined) continue;
        if (!Array.isArray(had)) { if (had >= cut) { state.spent.delete(key); state.spentIn.delete(key); } continue; }
        const ins = state.spentIn.get(key);
        while (had.length && had[had.length - 1] >= cut) { had.pop(); ins.pop(); }
        if (!had.length) { state.spent.delete(key); state.spentIn.delete(key); }
        else if (had.length === 1) { state.spent.set(key, had[0]); state.spentIn.set(key, ins[0]); }
      }
    }
  }
  state.txs.length = at;
}
function chainFactsIndexedAt(state, top) {
  const createdOf = (key) => {
    if (typeof key !== 'string') return null;
    const at = key.lastIndexOf(':');
    if (at < 0) return null;
    const rec = state.created.get(key.slice(0, at));
    if (!rec || rec.height > top) return null;
    const vs = key.slice(at + 1);
    const v = Number(vs);
    if (!Number.isInteger(v) || v < 0 || String(v) !== vs || v >= rec.n) return null;
    return { height: rec.height, get output() { return parsedTx(rec.raw).outputs[v]; } };
  };
  // the last spend at or below the height, and the transaction that made it (spentIn, holdOfStart)
  const spendOf = (key) => {
    const had = state.spent.get(key);
    if (had === undefined) return null;
    if (!Array.isArray(had)) return had <= top ? { height: had, tx: parsedTx(state.spentIn.get(key)) } : null;
    for (let i = had.length - 1; i >= 0; i--) if (had[i] <= top) return { height: had[i], tx: parsedTx(state.spentIn.get(key)[i]) };
    return null;
  };
  const spentOf = (key) => { const s = spendOf(key); return s ? s.height : undefined; };
  return {
    createdAt: { get: (k) => { const r = createdOf(k); return r ? r.height : undefined; }, has: (k) => createdOf(k) !== null },
    spentAt: { get: (k) => spentOf(k), has: (k) => spentOf(k) !== undefined },
    spentIn: { get: (k) => { const s = spendOf(k); return s ? s.tx : undefined; }, has: (k) => spendOf(k) !== null },
    outputAt: { get: (k) => { const r = createdOf(k); return r ? r.output : undefined; }, has: (k) => createdOf(k) !== null },
  };
}

/** chainFactsAt as it always read: every block at or below the height, four maps. Kept for views that are not consecutive heights. */
function chainFactsRead(blocks, censusHeight) {
  const createdAt = new Map();
  const spentAt = new Map();
  const spentIn = new Map();          // and the transaction that spent it: a slash start does not end a bond (holdOfStart)
  // AND THE OUTPUT ITSELF, for a caller that wants the script without going
  // back to the blocks. RESOLVE does not need it: a resolved transaction is
  // pinned to the entry's txid, and a transaction with that txid cannot have
  // different outputs - the txid IS the hash of them. Reading the script here
  // and comparing it there would be a check that can never fail, which is a
  // worse thing to have than no check at all.
  const outputAt = new Map();

  for (const block of blocks) {
    if (block.height > censusHeight) continue;

    for (const raw of block.transactions) {
      const tx = parsedTx(raw);
      const txid = txidHexOf(tx);
      for (let vout = 0; vout < tx.outputs.length; vout++) {
        const key = `${txid}:${vout}`;
        if (createdAt.has(key)) continue;
        createdAt.set(key, block.height);
        outputAt.set(key, tx.outputs[vout]);
      }
      for (const input of tx.inputs) {
        const key = `${toHex(input.previousTxid)}:${input.previousVout}`;
        spentAt.set(key, block.height);
        spentIn.set(key, tx);
      }
    }
  }
  return { createdAt, spentAt, spentIn, outputAt };
}

/**
 * A HOLD OUTPUT IS STILL THE BOND (5A.2, 5A.3B, kanban #972, ruling #1050): a spend through path B of a template-3 bond is the one spend that does not end it. The census reads its output 0
 * as the same bond with the same weight until that output is spent, by a release, a return or the fallback. `key` is the bond's outpoint as chainFactsAt names it, `nodeKey` the bond's node.
 *
 *   the spend   input 0 the bond, its leaf `<node_key> CHECKSIGVERIFY <census_key> CHECKSIG`. Bitcoin already checked the leaf is in the bond's tree and both signatures, so a leaf that
 *               reads so with this node's key is path B, and only a template-3 bond has one
 *   output 0    the whole bond amount, to a taproot output. slash_presig fixes both by SIGHASH_SINGLE. The leaves under that output key are the round's panels, which this census
 *               decides, so a census cannot rebuild it: what stands behind output 0 is the node's own signature on it
 *
 * Answers { txid, vout, height }, the hold output, while it is unspent at the census height. Null for any other spend, and for a hold output already spent.
 */
export function holdOfStart(facts, key, nodeKey) {
  const txid = slashStartOf(facts, key, nodeKey);
  return txid && !facts.spentAt.has(`${txid}:0`) ? { txid, vout: 0, height: facts.spentAt.get(key) } : null;
}

/** The txid (hex) of the slash start that spent this bond, or null. */
export function slashStartOf(facts, key, nodeKey) {
  const tx = facts.spentIn.get(key);
  if (!tx || !(nodeKey instanceof Uint8Array)) return null;
  const input = tx.inputs[0], stack = tx.witnesses && tx.witnesses[0];
  if (!input || !stack || `${toHex(input.previousTxid)}:${input.previousVout}` !== key) return null;
  const items = stack.length > 2 && stack[stack.length - 1][0] === 0x50 ? stack.slice(0, -1) : stack;
  const leaf = items[items.length - 2];
  if (!leaf || leaf.length !== 68 || toHex(slashStartLeaf(nodeKey, leaf.slice(35, 67))) !== toHex(leaf)) return null;
  const hold = tx.outputs[0], bond = facts.outputAt.get(key);
  if (!hold || !bond || hold.value !== bond.value || hold.script.length !== 34 || hold.script[0] !== 0x51 || hold.script[1] !== 0x20) return null;
  return txidHexOf(tx);
}

/**
 * THE SLASH MARK A TRANSACTION'S OUTPUTS CARRY (kanban #5084): the first arbitration commitment whose hint reads as a slash mark, or null.
 * CONSENSUS: it looks past commitments that are no mark (unlike arbitrationCommitmentIn, which takes only the first) - keep it so.
 */
export function slashMarkOf(outputs) {
  for (const c of arbitrationCommitmentsIn(outputs)) { const mark = readSlashMark(c.hint); if (mark) return mark; }
  return null;
}

/**
 * A MARKED START AS ITS OWN BYTES SAY IT (kanban #7118): { key, censusKey, bond } in hex, `bond` the outpoint input 0 spends, or null. The
 * transaction carries a SERVED_FOREIGN_FILE mark and its input 0 shows, under leaf version 0xc0, the slash leaf of the key the mark names.
 * These are bytes anybody can write: only the spent output says whether Bitcoin ran that leaf (barredByMarks).
 */
function markedStartOf(tx) {
  const mark = slashMarkOf(tx.outputs);
  if (!mark || mark.offence !== SLASH_OFFENCE_CODE.SERVED_FOREIGN_FILE) return null;
  const input = tx.inputs[0], stack = tx.witnesses && tx.witnesses[0];
  if (!input || !stack) return null;
  const items = stack.length > 2 && stack[stack.length - 1][0] === 0x50 ? stack.slice(0, -1) : stack;
  const control = items[items.length - 1], leaf = items[items.length - 2];
  if (!leaf || leaf.length !== 68 || (control[0] & 0xfe) !== TAPLEAF_VERSION) return null;
  const censusKey = leaf.slice(35, 67);
  if (toHex(slashStartLeaf(mark.key, censusKey)) !== toHex(leaf)) return null;
  return { key: toHex(mark.key), censusKey: toHex(censusKey), bond: `${toHex(input.previousTxid)}:${input.previousVout}` };
}

/**
 * THE KEYS A SLASH MARK BARS (kanban #4894, #7118, spec 14807 point 1): a mark bars a key only when its transaction, SLASH_MARK_DEPTH deep at
 * `censusHeight`, spends as input 0 a template-3 bond of that key through the bond's slash leaf. `bondAt(outpoint)` answers the bond this
 * census knows there, spent or not, or null (bondsSeen); an outpoint it does not know bars nobody. Such a bond's output key commits to its
 * two leaves and to no key anybody can sign with, so Bitcoin ran the slash leaf and checked the node's signature and the census key's.
 * -> Set of node key hex.
 */
export function barredByMarks(blocks, censusHeight, network, bondAt) {
  const out = new Set();
  for (const block of blocks || []) {
    if (!(block.height <= censusHeight - SLASH_MARK_DEPTH + 1)) continue;
    for (const start of bondsAndStartsIn(block.transactions, network).starts) {
      const advert = (bondAt(start.bond) || {}).advert;
      if (!advert || advert.bondScriptTemplateVersion !== BOND_TEMPLATE_V3) continue;
      if (toHex(advert.nodePubkey) === start.key && toHex(advert.censusKey) === start.censusKey) out.add(start.key);
    }
  }
  return out;
}

/**
 * THE BOND AT AN OUTPOINT, AMONG THE BONDS THE SCAN SAW (kanban #7118): a slashed bond is spent, so it is looked for in what the scan left out
 * too, and held to the resolver every bond passes - its body, its output key rebuilt, its maturity, a standing census key - without a view,
 * which would leave it out for the spend, and without the round's floor. Answers `(outpoint) -> the resolved entry | null`.
 */
function bondsSeen(scanned, { contract, resolve, verifyAdvert, bond }) {
  let seen = null;
  return (outpoint) => {
    if (!seen) {
      seen = new Map();
      for (const e of [...scanned.entries, ...scanned.excluded]) if (Number.isInteger(e.height)) seen.set(`${toHex(e.txid)}:${e.vout}`, e);
    }
    const e = seen.get(outpoint);
    if (!e) return null;
    const r = resolveCensus([e], { contract: { ...contract, bondMinSats: 0n }, resolve, verifyAdvert, bond, versionAfterUpdates: true });
    return (r.ok && r.eligible[0]) || null;
  };
}

/**
 * WHAT ENDED A BOND (5A.2, kanban #1054): { txid (hex), height } of the spend that took it out of the census: the spend of the bond itself, or for a started bond the spend of its hold
 * output, which is what ends it (5A.3B). A guardian's row in a federation record reads this, so a seat needs no chain read of its own for it.
 */
function bondEndOf(facts, key, nodeKey) {
  const start = slashStartOf(facts, key, nodeKey), at = start ? `${start}:0` : key;
  const tx = facts.spentIn.get(at);
  return tx ? { txid: txidHexOf(tx), height: facts.spentAt.get(at) } : null;
}

/**
 * WHICH ADVERTISEMENT DOES THIS TRANSACTION COMMIT TO?
 *
 * 5A.2: the bond output "commits to H(NodeAdvertisement)... the body itself
 * travels in the witness of the same transaction, so it is retrievable by
 * anyone with the chain and there is nothing to serve and nothing to keep
 * running". So a transaction answers this about itself, and SCAN and RESOLVE
 * ask it the same way rather than two ways.
 */
/**
 * A VIEW'S BLOCKS READ AHEAD, A SLICE AT A TIME (kanban #4063): what a census reads of each block - its merkle root, the bonds it pays the
 * marker for, the advertisement updates it carries, and the chain facts up to it - read for at most `budgetMs` from block `at` of a view
 * (`{ firstHeight, blocks }`), so the first census of a view read after a restart finds them kept instead of holding the loop for all of
 * them. The same readings a census makes, kept where it keeps them; nothing a census answers depends on whether they were read ahead.
 * Returns the next block to read (`view.blocks.length` when done).
 */
const WARM_WRAPPED = new WeakMap();
// ONE { height, transactions } PER BLOCK OBJECT, NOT ONE PER BLOCK PER VIEW (kanban #5527, heap snapshots of an isolated copy of a testnet4
// seat: every kept view - one per census height and committee time, up to 512 of them - wrapped each of its ~10,700 blocks in an object of
// its own, ~200 MB of identical wrappers). A block object sits at one height (the block cache keys it by its hash), so its wrapper is the
// same for every view that holds it; a view keeps only its array of them.
const WARM_BLOCK = new WeakMap();
export const warmWrapOf = (b, height) => {
  if (!b || typeof b !== 'object') return { height, transactions: b && b.transactions };
  let w = WARM_BLOCK.get(b);
  if (!w || w.height !== height || w.transactions !== b.transactions) { w = { height, transactions: b.transactions }; WARM_BLOCK.set(b, w); }
  return w;
};
export function censusReadsStep(view, network, at = 0, budgetMs = 15, now = () => Date.now()) {
  if (!view || !Array.isArray(view.blocks) || !Number.isInteger(view.firstHeight)) return 0;
  const blocks = view.blocks;
  const t0 = now();
  let i = at;
  try {
    while (i < blocks.length) {
      const txs = blocks[i] && blocks[i].transactions;
      if (!Array.isArray(txs)) return blocks.length;
      merkleKept(txs);
      bondsAndStartsIn(txs, network);
      keptForBlock(txs, `updates:${network}`, () => updatesInBlock(txs, network));
      i++;
      if (now() - t0 >= budgetMs) break;
    }
    let wrapped = WARM_WRAPPED.get(view);
    if (!wrapped || wrapped.length !== blocks.length) {
      wrapped = blocks.map((b, k) => warmWrapOf(b, view.firstHeight + k));
      WARM_WRAPPED.set(view, wrapped);
    }
    if (i > 0) chainFactsKept(wrapped, view.firstHeight + i - 1);
  } catch { return blocks.length; }   // a block that does not parse: the census says so when it reads it
  return i;
}

/** The advertisement a bond transaction commits to (raw bytes or parsed), or null - as SCAN reads it. */
export function advertInTransaction(raw) {
  try { return committedAdvertIn(raw instanceof Uint8Array ? parsedTx(raw) : raw); } catch { return null; }
}

/** The ancestor advertisement a BLWP-era bond transaction commits to (ancestor.js), or null. */
function committedAncestorAdvertIn(tx) {
  const commitments = commitmentsOf(tx);
  if (!commitments.length) return null;
  const committed = committedIds(commitments);
  for (const item of witnessRunsOf(tx)) {
    try {
      const { body } = splitSignedAdvert(item);
      const id = ancestorAdvertId(body);
      if (committed(id)) return decodeAncestorAdvert(body);
    } catch { /* not a signed body */ }
  }
  return null;
}

function committedAdvertIn(tx) {
  if (advertKept.has(tx)) return advertKept.get(tx);
  const advert = committedAdvertInFresh(tx);
  advertKept.set(tx, advert);
  return advert;
}
function committedAdvertInFresh(tx) {
  const commitments = commitmentsOf(tx);
  if (!commitments.length) return null;
  const committed = committedIds(commitments);
  for (const item of witnessRunsOf(tx)) {
    try {
      const { body } = splitSignedAdvert(item);
      const advert = decodeAdvert(body);
      const id = advertId(advert);
      if (committed(id)) return advert;
    } catch { /* not a signed body; most witness items are not */ }
  }
  return null;
}

/**
 * FINDING THE BONDS WITHOUT BEING TOLD WHERE THEY ARE, 5A.4 step 1.
 *
 * Until now SCAN threw unless a caller handed it the outpoints, so every
 * census in this tree was a census of a list somebody else made - and 25.1
 * answers "which nodes count?" with "Bitcoin: bond outputs", not "whatever you
 * were given". A census that has to be told what to look for is a directory
 * with extra steps.
 *
 * The rule is 5A.2's own findability: a funding transaction MUST pay a dust
 * output to this network's BOND_MARKER, "without it the census is unfindable
 * in practice". So a marked transaction is one to read, and the body it
 * commits to says which of its outputs is the bond.
 *
 * WHAT IS *NOT* DONE HERE. The output is not recomputed against the template
 * and the advertisement's signature is not checked - both belong to RESOLVE
 * and both already happen there. A scan that quietly dropped a marked
 * transaction whose output does not recompute would turn an exclusion anybody
 * can audit into a silence nobody can: the entry is FOUND here and refused by
 * name later.
 */
export function candidatesIn(blocks, censusHeight, network) {
  const found = [];
  for (const block of blocks) {
    if (block.height > censusHeight) continue;
    // ONE READING PER BLOCK AND NETWORK (kanban #4063): what a block's transactions pay the marker for does not change; each entry is a
    // fresh object per census, as before
    for (const c of bondsAndStartsIn(block.transactions, network).bonds) found.push({ ...c });
  }
  return found;
}
/** What one block's transactions say of bonds, read in one walk and kept: { bonds } as bondCandidateOf, { starts } as markedStartOf (kanban #7118). */
const bondsAndStartsIn = (transactions, network) => keptForBlock(transactions, `candidates:${network}`, () => {
  const bonds = [], starts = [];
  for (const raw of transactions) {
    let tx;
    try { tx = parsedOnce(raw); } catch { continue; }
    const bond = bondCandidateOf(tx, network), start = markedStartOf(tx);
    if (bond) bonds.push(bond);
    if (start) starts.push(start);
  }
  return { bonds, starts };
});

/**
 * ONE TRANSACTION, AS SCAN READS IT (candidatesIn, and the seat's index - arena-index.js, kanban #925 - which keeps every
 * transaction this answers for): the bond candidate it carries, { txid, vout, pubkey, roles, hostedGames[, ancestor] }, or null.
 */
export function bondCandidateOf(tx, network) {
  // THIS NETWORK'S BONDS BY ITS MARKER, AND THE ANCESTOR'S BY ITS OWN (spec 0A.9): a bond the BLWP
  // network's operators posted is found, read by the ancestor's layout and id, and counts here only once its
  // operator re-affirmed it for this network (deriveCensus)
  let ancestor = false;
  if (!paysBondMarker(tx, network)) {
    if (!paysMarkerProgram(tx, ancestorMarker(network))) return null;
    ancestor = true;
  }

  const advert = ancestor ? committedAncestorAdvertIn(tx) : committedAdvertIn(tx);
  if (!advert) return null;
  // THE BODY NAMES THE OUTPOINT, and a body that names an output this
  // transaction does not have has named no outpoint at all - there is
  // nothing for RESOLVE to read and nothing to exclude by name.
  if (!tx.outputs[advert.bondVout]) return null;

  // NO AMOUNT. The scan used to copy the output's value in beside the
  // outpoint, and measured, nothing ever read it: RESOLVE takes
  // `output.valueSats` off the funding transaction itself and overwrites
  // the field before the floor is applied or a leaf is hashed. A number
  // carried along that no rule consults is one a later caller can start
  // trusting, so the scan stops writing one.
  return {
    txid: tx.txid,
    vout: advert.bondVout,
    pubkey: advert.nodePubkey,
    roles: advert.roles,
    hostedGames: advert.hostedGames,
    ...(ancestor ? { ancestor: true } : {}),
  };
}

export function scanCensus(view, { contract, candidates }) {
  const chain = viewOrThrow(view);
  const { censusHeight, censusConfirmations, tipHeight } = depthRuleOf(contract, chain);
  const blocks = chain.blocks;
  const firstHeight = chain.firstHeight;

  const facts = chainFactsAt(blocks, censusHeight);
  const { createdAt, spentAt } = facts;

  // GIVEN A LIST, THIS IS WHAT IT ALWAYS WAS. Absent one, the chain is asked -
  // which is what 5A.4 step 1 says a participant does, and what makes the
  // census a function of Bitcoin rather than of whoever answered first.
  // A ROUND THAT NAMES NO NETWORK IS NOT A ROUND TO SCAN FOR. This used to
  // fall back to regtest - `network || 'regtest'` - so a contract that simply
  // had no `networkId` was answered with regtest's marker and told nothing.
  // 5A.2 makes the marker the whole of findability, and which marker is the
  // round's own network's, so a census that cannot say where to look cannot
  // say a bond is findable. It is refused, on both paths: the marker decides
  // eligibility whether the outpoints were scanned or handed in.
  if (!contract || !contract.networkId)
    throw new Error('that round names no network, so there is nowhere to look for its bonds');
  const network = networkOf(contract.networkId);
  if (network === null)
    throw new Error('that round names a network this build has no genesis for');
  // A LIST THAT IS NOT A LIST IS STILL A MISTAKE. Omitting it means "ask the
  // chain"; handing something that is not an array means a caller built one
  // and got it wrong, and scanning the chain instead would bury that.
  if (candidates !== undefined && !Array.isArray(candidates))
    throw new Error('scan takes the outpoints as a list, or none at all and reads the chain');
  const looking = candidates === undefined
    ? candidatesIn(blocks, censusHeight, network)
    : candidates;

  const found = [];
  const excluded = [];
  for (const c of looking) {
    const key = `${toHex(c.txid)}:${c.vout}`;
    const height = createdAt.get(key);

    // AN OUTPOINT THE CHAIN DOES NOT CARRY IS NOT AN ENTRY. It is named rather
    // than silently dropped: a census that quietly lost a bond and one that
    // never had it look identical from the root alone.
    //
    // AND THE REASON SAYS WHAT THIS VIEW ACTUALLY KNOWS. A window that begins
    // after a bond's funding block cannot tell "not in the chain" from "below
    // where I start", and it used to claim the first. It still excludes the
    // entry - there is nothing else it could do with an outpoint it cannot see
    // - but it no longer asserts something it has not looked at.
    if (height === undefined) {
      excluded.push({
        ...c,
        why: firstHeight > 0
          ? `no such outpoint between height ${firstHeight} and ${censusHeight}, `
            + 'and this chain view does not reach further back'
          : 'no such outpoint at or before that height',
      });
      continue;
    }

    const hold = spentAt.has(key) ? holdOfStart(facts, key, c.pubkey) : null;
    const entry = { ...c, height, spent: spentAt.has(key) && !hold, ...(hold ? { hold } : {}) };

    // SCAN APPLIES ITS OWN CONJUNCTS. It used to hand its findings to the
    // commit step and let that do the filtering, which made SCAN a lookup and
    // the root the only place the rules lived. 5A.4 puts "unspent at
    // census_height with >= census_confirmations depth" in step 1, so step 1
    // decides it, and says which rule dropped whom.
    if (entry.spent) {
      excluded.push({ ...entry, why: 'that output was already spent at the census height', spentBy: bondEndOf(facts, key, c.pubkey) });
      continue;
    }
    // DEPTH IS MEASURED AT THE CENSUS HEIGHT, NOT AT THE TIP.
    //
    // Found by a mutant that survived: swapping `tipHeight` for `censusHeight`
    // here broke nothing, because every fixture had the two close enough
    // together not to matter. They are not the same rule. 5A.4 step 1 is
    // "unspent AT CENSUS_HEIGHT with >= census_confirmations depth", and the
    // whole point of "given census_height, EVERY PARTICIPANT RUNS THE SAME
    // FIVE STEPS" is that the answer cannot depend on when it is asked.
    //
    // Measured against the tip it did: a bond two blocks under census_height
    // was shallow to a node whose view ended at the census and deep to a node
    // ten blocks later, so two honest participants deriving the same round
    // would get different committees - the divergence 5A.2 exists to remove.
    // `depthRuleOf` already refuses a view that ends before census_height, so
    // this number is always the one the census asks about.
    const depth = censusHeight - height + 1;
    if (depth < censusConfirmations) {
      excluded.push({
        ...entry,
        why: `that output is ${depth} confirmations deep where this round needs ${censusConfirmations}`,
      });
      continue;
    }

    found.push(entry);
  }

  // NO `census` FIELD. It used to return one, and it was a root taken before
  // RESOLVE and FILTER had run - the most natural way to use this package gave
  // back a census over nodes whose advertisements nobody had read. A premature
  // root is not a return value; `deriveCensus` is where a root comes from.
  return { entries: found, excluded };
}

/**
 * 5A.4 STEP 2 (RESOLVE) AND THE 5A.3 FILTERS THAT NEED NOTHING PARKED.
 *
 * "RESOLVE: for each, read the committed H(advertisement) and retrieve the
 * body from the node, a mirror, or any peer. Hash must match. UNRETRIEVABLE
 * BODY -> EXCLUDED (identically for everyone: the hash is public, the content
 * is missing for all)."
 *
 * That parenthesis is the whole reason this can be a rule at all. A missing
 * body is missing for every participant, so excluding it keeps the census
 * canonical instead of making it depend on who could reach what. An entry
 * nobody can resolve is OUT, and it is out the same way everywhere.
 *
 * THREE OF 5A.3's SIX CRITERIA ARE APPLIED HERE, and they are the three that
 * wait on nothing parked:
 *
 *   - the committed advertisement body is retrievable and hash-matching
 *   - `bond_amount >= bond_min(role)`, the floor the ROUND names: "bond_min
 *     (role) is named in the Round Contract, not global"
 *   - the advertisement declares the role and a supported protocol version
 *
 * THE OTHER THREE ARE NOT WORKED AROUND. The bond script template cannot be
 * read off a taproot output - 5A.3B is explicit that the paths nobody uses are
 * never revealed - which is the same wall `BOND_MARKER` stands behind. And the
 * advertisement signature needs a curve this package does not carry, exactly
 * as `provesEquivocation` needs one from its caller. Both are named in the
 * answer rather than silently passed.
 *
 * `resolve` is injected. It is handed an entry and returns the transaction
 * that funded it, or nothing: retrieval is a fetch, and this package fetches
 * nothing. A resolver that throws is a resolver that failed, and a body that
 * cannot be had is excluded rather than allowed to break the census.
 */
/**
 * The body an output commits to, or why there is none.
 *
 * The same reading `acceptAdvert` does, without its inclusion proof: bodies
 * ride in the witness, an output commits to one by its tagged id, and the one
 * taken is the one committed to. Order decides nothing - a transaction
 * committing to two bodies would be one operator advertising twice, not an
 * ambiguity to settle here.
 */
const witnessBodiesKept = new WeakMap();
function resolveBody(seen, entry, verifyAdvert) {
  // an ancestor's bond (scan found it by the ancestor's marker) is read by the ancestor's layout and id (ancestor.js)
  const ancestor = !!entry.ancestor;
  let tx;
  try { tx = parsedTx(seen.transaction); }
  catch (e) { return { ok: false, why: `that is not a transaction: ${e.message}` }; }

  // IT HAS TO BE THIS ENTRY'S OWN TRANSACTION. 5A.4 resolves the body "for
  // each" output, and a body is only that output's if the transaction is the
  // one the outpoint names. Found by a test that failed honestly: handing back
  // ANOTHER node's bond resolved happily, because a coherent transaction
  // commits to its own body - so an entry at one outpoint could be resolved
  // with an advertisement from somewhere else entirely, endpoint and all.
  if (!entry.txid.every((b, i) => b === tx.txid[i]))
    return { ok: false, why: 'that is a different transaction than the entry names' };

  const commitments = commitmentsOf(tx);
  if (!commitments.length)
    return { ok: false, why: 'no output of that transaction commits to anything' };

  // THE SIGNATURE IS KEPT WITH THE BODY, not dropped on the way past. It used
  // to be discarded here - `const { body } = split...` and the other half
  // thrown away - so a census entry was built from a body nobody had shown was
  // its author's, and the gap was named in `unchecked` instead. Naming a gap
  // is right when nothing can close it; it is not right once a caller can.
  const offered = [];
  const committed = committedIds(commitments);
  const read = (bytes, into = offered) => {
    try {
      const { body, signature } = splitSignedAdvert(bytes);
      const advert = ancestor ? decodeAncestorAdvert(body) : decodeAdvert(body);
      const id = ancestor ? ancestorAdvertId(body) : advertId(advert);
      if (committed(id)) into.push({ advert, signature, id });   // a body this transaction commits to, or none of its
    } catch { /* not a signed body; most witness items are not */ }
  };
  // THE WITNESS'S BODIES DECODED ONCE PER TRANSACTION (kanban #4063: every census decoded every bond's body again), per layout
  let kept = witnessBodiesKept.get(tx);
  if (!kept) { kept = {}; witnessBodiesKept.set(tx, kept); }
  const layout = ancestor ? 'ancestor' : 'own';
  if (!kept[layout]) { const list = []; for (const item of witnessRunsOf(tx)) { read(item, list); if (list.length) break; } kept[layout] = list; }   // the first is the one taken
  for (const o of kept[layout]) offered.push(o);
  if (seen.signedAdvert) read(seen.signedAdvert);

  const taken = offered[0];
  if (!taken)
    return { ok: false, why: 'the bond output commits to a different advertisement' };

  // AND IF THE CALLER BROUGHT A CURVE, THE SIGNATURE IS CHECKED HERE.
  //
  // This package carries none and must not: it is the one every other package
  // reads, and a hash that pins money should not gain a dependency whose
  // version could change its answer. So `verifyAdvert` is injected the way
  // `provesEquivocation` takes one - and when it is absent the gap is named in
  // `unchecked` exactly as before, rather than a body being called signed
  // because nobody looked.
  //
  // A KEY OF NOTHING AND A SIGNATURE OF NOTHING VERIFY EACH OTHER on ed25519,
  // measured: zero decodes to a point of small order and the equation closes
  // trivially. That is refused here whatever the caller's curve says, because
  // no census entry should rest on a key nobody holds.
  if (verifyAdvert) {
    const zero = (b) => b.every((v) => v === 0);
    if (zero(taken.advert.nodePubkey))
      return { ok: false, why: 'that advertisement names the zero key, which nobody holds' };
    if (zero(taken.signature))
      return { ok: false, why: 'that advertisement carries an empty signature' };
    if (!verifyAdvert(taken.signature, taken.id, taken.advert.nodePubkey))
      return { ok: false, why: 'that advertisement is not signed by the node it names' };
  }

  return {
    ok: true, advert: taken.advert, advertId: taken.id, tx, signature: taken.signature,
    signatureChecked: !!verifyAdvert,
  };
}

export function resolveCensus(entries, { contract, resolve, verifyAdvert, bond, view, versionAfterUpdates = false }) {
  if (!contract || typeof contract.bondMinSats !== 'bigint')
    return { ok: false, why: 'that round names no bond floor to measure against' };

  // THE VERSION IS THE ROUND'S. It used to be an argument with a default, so
  // whoever called this decided which nodes were selectable - and a version
  // the caller picks is a version the OPERATOR picks, the same fault that
  // moved the objection window and the minimum service into the contract.
  // 27A.7.5 puts it on the round: a node "simply stops being selectable for
  // rounds naming the new hash, exactly as with protocol versions".
  if (!Number.isInteger(contract.protocolVersion))
    return { ok: false, why: 'that round names no protocol version' };
  if (typeof resolve !== 'function')
    return { ok: false, why: 'no way to retrieve an advertisement body' };

  // THE CHAIN'S OWN ANSWER ABOUT EACH OUTPOINT, when a caller brings the view.
  //
  // 5A.2: "a node is in the census if and only if it has a bond output on
  // Bitcoin, CONFIRMED AND UNSPENT at census_height". Until now this function
  // re-applied that RULE to values the entry carried - `e.height`, `e.spent` -
  // so whoever composed the entries decided whether a bond was live. A node
  // resolving a census from somebody else's list could be told a spent bond
  // was unspent, on the single criterion the whole of eligibility rests on.
  //
  // Re-applying a rule to a claimed fact is not verification. With a view the
  // facts are READ, the claims are compared against them, and a disagreement
  // excludes the entry by name rather than being quietly overwritten - a list
  // that lies about the chain is a list to distrust, not to correct.
  // WHICH NETWORK THIS ROUND IS FOR, off its own contract. A contract naming a
  // network this build has no genesis for is refused rather than checked
  // against a guess: `networkOf` answers null, and a census that cannot say
  // where to look for a bond cannot say a bond is findable.
  // AND THE SAME REFUSAL HERE, for the same reason: `recognizeBond` defaults
  // to regtest, so a round with no `networkId` was checked against regtest's
  // marker on every chain rather than being refused.
  if (!contract.networkId)
    return { ok: false, why: 'that round names no network, so its bond marker cannot be checked' };
  const network = networkOf(contract.networkId);
  if (network === null)
    return { ok: false, why: 'that round names a network this build has no genesis for' };

  // AND A SET IS THIS NETWORK'S SET, OR IT IS NOT A SET. The template check
  // rebuilds the output key from the arbitration keys, the threshold and the
  // maturity, so a caller passing its own - an empty list, a shorter one, its
  // own maturity - would not be checking the 5A.3B template at all: every
  // honest bond would fail the recompute and be excluded by name, which reads
  // like a chain full of liars rather than like a caller holding the wrong
  // set. These are genesis facts (letter 24's ruling), so they are compared
  // against genesis and a mismatch is refused before any entry is judged.
  if (bond) {
    const g = genesisFor(network);
    const same = (a, b) => a instanceof Uint8Array && b instanceof Uint8Array
      && a.length === b.length && a.every((x, i) => x === b[i]);
    const keys = bond.arbitrationKeys;
    if (!Array.isArray(keys) || keys.length !== g.arbitrationKeys.length
        || !keys.every((k, i) => same(k, g.arbitrationKeys[i])))
      return { ok: false, why: `that is not the arbitration set ${network} was born with` };
    if (bond.arbitrationK !== g.arbitrationK || bond.bondMaturity !== g.bondMaturity)
      return {
        ok: false,
        why: `that names ${bond.arbitrationK}-of-${keys.length} at maturity `
          + `${bond.bondMaturity} where ${network} was born `
          + `${g.arbitrationK}-of-${g.arbitrationKeys.length} at ${g.bondMaturity}`,
      };
    if (typeof bond.tweakPoint !== 'function' || typeof bond.combine !== 'function')
      return { ok: false, why: 'a template check needs both curve operations, and one is missing' };
  }

  let facts = null;
  let depth = null;
  if (view) {
    const chain = viewOrThrow(view);
    depth = depthRuleOf(contract, chain);
    facts = chainFactsAt(chain.blocks, depth.censusHeight);
  }

  let eligible = [];
  const excluded = [];
  const namedKeys = {};
  const ownSignatures = new Map();

  for (const e of entries) {
    let seen = null;
    try { seen = resolve(e); }
    catch { seen = null; }

    if (!seen || !seen.transaction) {
      excluded.push({ ...e, why: 'the committed advertisement body could not be retrieved' });
      continue;
    }

    // INCLUSION IS NOT RE-PROVED HERE, and that is deliberate. `acceptAdvert`
    // bundles a merkle proof with the resolution because it is used where
    // nothing has established the transaction is in the chain. SCAN has: it
    // read the blocks. Demanding a header and a branch again would make
    // RESOLVE ask for what step 1 already answered, and 5A.4 asks something
    // narrower of it - read the committed hash, retrieve the body, match.
    const read = resolveBody(seen, e, verifyAdvert);
    if (!read.ok) { excluded.push({ ...e, why: read.why }); continue; }

    // AND THE OUTPUT ITSELF HAS TO LOOK LIKE A BOND. Until this, the census
    // checked the transaction and the commitment and never the output, so an
    // entry could name any vout of a real bond transaction - the OP_RETURN
    // included - and be counted.
    // AND WITH THE NETWORK'S OWN SET AND A CURVE, THE OUTPUT KEY TOO. A door
    // nobody walks through is not a door: `recognizeBond` learned to rebuild
    // the key a node's own keys produce, and the census is where that has to
    // be asked, because this is what decides who may hold a round. Without the
    // set the census counts what it always counted and still lists the gap.
    // THE MARKER IS CHECKED ON THE CONTRACT'S OWN NETWORK. `recognizeBond`
    // defaults to regtest, and the census held the round's `networkId` and
    // never passed it - so a testnet4 census would have looked for the regtest
    // marker, which is a different address, and accepted a bond posted on
    // another chain. 5A.2 makes that dust output the whole of findability.
    const output = recognizeBond(read.tx, e.vout, read.advert, {
      ...(bond ? { bond } : {}),
      ...(network ? { network } : {}),
      ...(e.ancestor ? { ancestor: true } : {}),
    });
    if (!output.ok) { excluded.push({ ...e, why: output.why }); continue; }
    // A REAL BOND LEFT OUT STAYS READABLE AS ONE (§23A.5, kanban #1059): every exclusion from here on is an output its node's own script holds, and an ABANDONED row's reader acts on it. Not in any leaf or root
    const heldOut = { advert: read.advert, bondSats: output.valueSats };

    let chainSays = null;
    if (facts) {
      const key = `${toHex(e.txid)}:${e.vout}`;
      const height = facts.createdAt.get(key);
      if (height === undefined) {
        excluded.push({ ...e, why: 'the chain does not carry that outpoint at or before the census height' });
        continue;
      }
      if (Number.isInteger(e.height) && e.height !== height) {
        excluded.push({
          ...e,
          why: `that entry claims height ${e.height} and the chain says ${height}`,
        });
        continue;
      }
      if (facts.spentAt.has(key) && !holdOfStart(facts, key, read.advert.nodePubkey)) {
        excluded.push({
          ...e,
          why: `that bond was spent at height ${facts.spentAt.get(key)}, so nothing is at stake`,
          spentBy: bondEndOf(facts, key, read.advert.nodePubkey),
        });
        continue;
      }
      const deep = depth.censusHeight - height + 1;   // at the census height, as SCAN and COMMIT measure it
      if (deep < depth.censusConfirmations) {
        excluded.push({
          ...e,
          why: `that bond is ${deep} block(s) deep and this round asks for `
            + `${depth.censusConfirmations}`,
        });
        continue;
      }
      // The chain's own numbers replace the claimed ones from here on: an
      // entry that agreed is an entry whose height came from the blocks.
      chainSays = { height, spent: false };
    }

    // A TEMPLATE-2 BOND MATURES AT ITS OWN HEIGHT, AND THAT HEIGHT IS AT LEAST ITS CONFIRMATION PLUS THE NETWORK'S
    // OFFSET (5A.3B). The key above was rebuilt with the advertisement's height, so the leaf on chain
    // carries it; this asks whether it is far enough from the block the bond confirmed in - read off the chain when a
    // view was brought, else the entry's own height. One block short is a bond its node could take back before the
    // network's maturity, and it is excluded by name.
    const confirmed = chainSays ? chainSays.height : e.height;
    const matures = maturityStands(read.advert, confirmed, network, { txid: e.txid, vout: e.vout }, contract.censusHeight);   // #3669
    if (!matures.ok) { excluded.push({ ...e, ...heldOut, why: matures.why }); continue; }
    // A TEMPLATE-3 BOND NAMES A KEY NEWEST WITHIN census_confirmations OF ITS CONFIRMATION (5A.3B, kanban #1031). `bond.standingKeys` is the reader's list.
    const named = bondNamesStandingKey(read.advert, confirmed, bond && bond.standingKeys, Number(contract.censusConfirmations ?? 0));
    if (!named.ok) { excluded.push({ ...e, ...heldOut, why: named.why }); continue; }
    // WHO STILL NAMES A KEY (5A.3B "Retired"): an unspent bond or a hold output, whatever the rest of this census makes of its node. A floor, a version or serving = false keeps a node
    // out of a census and takes no bond off a key. The body read here is the one the bond's own script was built from
    if (named.epoch !== undefined) { const k = toHex(read.advert.censusKey); namedKeys[k] = (namedKeys[k] || 0) + 1; }
    // AND A BOND LEFT OUT FROM HERE ON IS LEFT OUT FOR WHAT ITS NODE SAYS, NOT FOR WHAT IT IS (kanban #6134): template, maturity and key are checked, so its script goes with it as with a
    // counted one. A slash started on it is read by that (the seat's startedIn), whatever the node's advertisement says since. Not in any leaf or root
    const stands = { ...heldOut, ...(read.advert.bondScriptTemplateVersion === BOND_TEMPLATE_V3 ? { script: read.tx.outputs[e.vout].script } : {}) };

    // AND THE AMOUNT IS THE CHAIN'S. This was the entry's own claim, measured:
    // an output worth 60000 sats, an entry claiming 100000000000, accepted -
    // and carrying weight 2000000 into `selectCommittee` instead of weight 1.
    //
    // 5A.3 says why that is not a detail: "The bond is what makes identity
    // expensive. Without it, a Sybil attacker creates arbitrarily many nodes
    // for free and buys arbitrarily many selection chances - the flaw that
    // made v4.4 unsafe." A bond that is asserted rather than observed costs
    // nothing, so believing the claim reinstates exactly that flaw. The leaf
    // hashes this number too, so the lie went into the census root.
    const bondSats = output.valueSats;

    // THE FLOOR IS THE ROUND'S. 5A.3: "bond_min(role) is named in the Round
    // Contract, not global... a node is eligible for THAT ROUND or not."
    if (!sumsBonds(contract) && bondSats < contract.bondMinSats) {
      excluded.push({
        ...e,
        ...stands,
        why: `that bond is ${bondSats} where this round's floor is ${contract.bondMinSats}`,
      });
      continue;
    }

    // AND THE ADVERTISEMENT HAS TO DECLARE WHAT IT IS. A body that names no
    // role this census is for, or speaks no version this software does, is a
    // node that has not said it can serve the round it is being counted into.
    const roles = read.advert.roles || [];
    if (!roles.length) { excluded.push({ ...e, ...stands, why: 'that advertisement declares no role' }); continue; }
    // STEPPED OUT (§5A.3 "advertisement declares serving = true"): with updates to come, the newest one decides below
    if (!versionAfterUpdates && read.advert.serving === false) {
      excluded.push({ ...e, ...stands, notServing: true, why: 'that advertisement says serving = false: its node stepped out of the census, its bond untouched' });
      continue;
    }

    // THE VERSION IS READ OFF THE NEWEST ADVERTISEMENT (2026.0.2measured 2026-10-13 05:20Z: the first v2 grid's
    // census came out EMPTY - every node announced version 2 in an advertisement update confirmed at 156338, and this pass
    // refused each one on the version its bond committed to at creation, before deriveCensus applied the update). With
    // updates to come (`versionAfterUpdates`), deriveCensus asks the version of the newest advertisement instead.
    const versions = read.advert.protocolVersions || [];
    if (!versionAfterUpdates && !versions.includes(contract.protocolVersion)) {
      excluded.push({
        ...e,
        ...stands,
        // PROTOCOL TOO OLD, BY NAME (scope 3): a node left out for the version it speaks, as the page shows it
        tooOld: true, speaks: versions,
        why: `that advertisement speaks ${versions.map(protocolVersionName).join(', ') || 'no version'} and this `
          + `round runs ${protocolVersionName(contract.protocolVersion)}`,
      });
      continue;
    }

    // THE RESOLVED BODY REPLACES WHATEVER THE ENTRY CLAIMED - the roles, and
    // the key. The body is what the bond committed to; the entry beside it is
    // somebody's summary. The key mattered more than the roles and was missed
    // the first time: the leaf hashes `pubkey`, so a census over transcriptions
    // would name a key that never bonded, and the committee seed, the receipts
    // and the payout table all read that key afterwards.
    eligible.push({
      ...e,
      // The chain's height and spend state where a view gave them, so what
      // goes into a root is what the blocks said and not what a list claimed.
      ...(chainSays || {}),
      bondSats,
      pubkey: read.advert.nodePubkey,
      roles,
      hostedGames: read.advert.hostedGames,
      advert: read.advert,
      advertId: read.advertId,
      // A TEMPLATE-3 BOND'S OUTPUT, as the chain has it: its slash_presig signs over this script (slash-presig.js), and only the census read it. Not in any leaf or root
      ...(read.advert.bondScriptTemplateVersion === BOND_TEMPLATE_V3 ? { script: read.tx.outputs[e.vout].script } : {}),
    });
    ownSignatures.set(`${Array.from(e.txid).join(',')}:${e.vout}`, read.signature);
  }

  // FROM PROTOCOL 19 THE FLOOR IS THE NODE'S SUM (kanban #544): each output was checked on its own above, and here a node's
  // outputs (same key, same operator) stand or fall together by their sum
  if (sumsBonds(contract)) {
    const f = floorOnSums(eligible, contract);
    eligible = f.kept;
    excluded.push(...f.out);
  }

  return {
    ok: true,
    eligible,
    excluded,
    namedKeys,
    ownSignatures,   // kanban #2994: each eligible output's creation-body signature, by outpoint (deriveCensus checks it with verifyUpdate)
    // WHAT IS STILL UNCHECKED SHRINKS WHEN A CALLER BRINGS A CURVE. Reporting
    // the signature as unchecked after checking it would be as wrong as not
    // checking it: the list is what a reader is asked to take on trust.
    // WHAT IS STILL UNCHECKED SHRINKS AS CALLERS BRING WHAT IT TAKES: the
    // signature needs a curve, the script template needs the network's set and
    // a curve. Reporting either as unchecked after checking it would be as
    // wrong as not checking it.
    chainChecked: !!view,
    unchecked: [
      ...BOND_UNCHECKED.filter((u) => {
        if (verifyAdvert && /advertisement signature/.test(u)) return false;
        if (bond && /script template/.test(u)) return false;
        return true;
      }),
      // AND THE ONE THIS FUNCTION ITSELF CANNOT ANSWER WITHOUT A CHAIN. Named
      // rather than silently taken from the entry, because "the list said so"
      // is not a check and a reader deserves to know which it got.
      ...(view ? [] : ['whether the output is unspent and deep enough at '
        + 'census_height (no chain view was given, so the entry was believed)']),
    ],
  };
}

// ADD TO BOND (spec §5A "Multiple bond outputs", kanban #544, 2026-10-19: "this is also the default way. E.g increase your
// bond by 32000 sats"): a node raises its bond by posting a second bond output beside the first, each valid on its own; from
// protocol 19 the census counts them as their sum.
export const sumsBonds = (contract) => !!contract && (contract.sumsBonds === true || Number(contract.protocolVersion) >= BOND_SUM_VERSION);
/**
 * THE CHAIN'S OWN CENSUS AT A HEIGHT (kanban #1063): what a seat reads when no round names the census: a federation record's basis, the ballot, a founding, the duty order, the arbitration set. At
 * the network's CHAIN_CENSUS_SUM_HEIGHT and above it sums (`sumsBonds`, ruling #1058 reading 3: the cap follows what is left, `bond_i` is the sum), or a node with 40,000 sat three times reads as not
 * held at all and as abandoned after one spend. Below that point, or on a network that names none, it reads as before (ruling #1064): the height read decides, and this is the one place it does.
 * `sumFrom` is a harness's own point. The version stays PROTOCOL_VERSION: reading this at BOND_SUM_VERSION would put out every node whose advertisement does not list 19, and take its signature off the records it signed.
 * A round's census is its contract's: decodeRoundContract sets no `sumsBonds`, so no round's census moves.
 */
export const chainCensusContract = ({ networkId, height, bondMinSats, censusConfirmations = 1, sumFrom = chainCensusSumPoint(networkOf(networkId)) }) => ({ networkId, censusHeight: height, censusConfirmations,
  bondMinSats, protocolVersion: PROTOCOL_VERSION, sumsBonds: Number.isInteger(sumFrom) && height >= sumFrom });
const bondHexOf = (x) => (typeof x === 'string' ? x.toLowerCase() : x ? toHex(x) : '');
/** A node is its key AND its operator: two operators never merge, even under one key. */
const nodeKeyOf = (e) => `${bondHexOf(e.pubkey || (e.advert && e.advert.nodePubkey))}|${String((e.advert && e.advert.operatorId) || e.operatorId || '')}`;
/**
 * Another output's advertisement, with this output's own lock: the maturity, census key, owner key and template its own script was built from. THE OWNER KEY TOO (kanban #6134, #7429):
 * a template-3 bond's path A and its hold's return are the owner key of its own body. With the newest body's key on it, a node that named another owner key after a slash start, or
 * posted a body of another template, left its started bond with a hold no seat could rebuild, and a round's presig plan with a bond it could not build. In no leaf and no root.
 */
const ownMaturity = (advert, own) => (own ? { ...advert, bondMaturityHeight: own.bondMaturityHeight, censusKey: own.censusKey, ownerPubkey: own.ownerPubkey, bondScriptTemplateVersion: own.bondScriptTemplateVersion } : advert);

/**
 * A NODE'S BONDS, SUMMED: census entries grouped by node key and operator id into { pubkey (hex), operatorId, bondSats (bigint, their
 * sum), outputs: [{ txid (hex), vout, bondSats, maturity }], entry (the lowest outpoint's), advert }. Entries may carry keys and txids
 * as bytes or hex, and bondSats as bigint, number or string - the census's own entries and the JSON a seat serves alike.
 */
export function nodeBonds(entries) {
  const groups = new Map();
  for (const e of entries || []) {
    if (!e || !(e.pubkey || (e.advert && e.advert.nodePubkey))) continue;
    const k = nodeKeyOf(e), sats = BigInt(e.bondSats || 0);
    const maturity = e.advert && Number.isInteger(e.advert.bondMaturityHeight) ? e.advert.bondMaturityHeight : (e.maturity ?? null);
    const out = { txid: bondHexOf(e.txid), vout: e.vout, bondSats: sats, maturity };
    const g = groups.get(k);
    if (!g) {
      const [pubkey, operatorId] = k.split('|');
      groups.set(k, { pubkey, operatorId, bondSats: sats, outputs: [out], entry: e, advert: e.advert || null });
      continue;
    }
    g.bondSats += sats;
    g.outputs.push(out);
    if (e.txid instanceof Uint8Array && g.entry.txid instanceof Uint8Array && compareEntries(e, g.entry) < 0) { g.entry = e; g.advert = e.advert || g.advert; }
  }
  return [...groups.values()];
}

/** The summed bond of the node `pubkey` (hex or bytes) in `entries` - the operator of its first entry - or null when it has none. */
export function nodeBondOf(entries, pubkey) {
  const want = bondHexOf(pubkey);
  const first = (entries || []).find((e) => e && bondHexOf(e.pubkey || (e.advert && e.advert.nodePubkey)) === want);
  if (!first) return null;
  return nodeBonds((entries || []).filter((e) => e && nodeKeyOf(e) === nodeKeyOf(first)))[0];
}

/** Protocol 19's floor: every output of a node whose outputs sum below the round's bond_min is excluded, by that sum. */
export function floorOnSums(eligible, contract) {
  const sums = new Map(nodeBonds(eligible).map((g) => [`${g.pubkey}|${g.operatorId}`, g]));
  const kept = [], out = [];
  for (const e of eligible) {
    const g = sums.get(nodeKeyOf(e));
    if (g && g.bondSats >= BigInt(contract.bondMinSats)) { kept.push(e); continue; }
    out.push({ ...e, why: `that node's bonds sum to ${g ? g.bondSats : e.bondSats} (${g ? g.outputs.length : 1} output(s)) where this round's floor is ${contract.bondMinSats}` });
  }
  return { kept, out };
}

/**
 * THE NEWEST ADVERTISEMENT OF EACH NODE over all its outputs: per node key, { u } (an update, as newestUpdates gives it) or { own } (an
 * output's own advertisement, at its bond's height) - the higher block wins, then the later position (an update beats a bond in one
 * block), then the larger txid, so every seat picks the same one.
 */
// A BODY THE NODE SIGNED BEATS ONE IT DID NOT (kanban #2994, audit census r2-1): `signedOwn` (deriveCensus) is the set of outputs whose
// creation body verifies under the node key it names; an update is always signed. Measured before: a stranger's 330-sat output to
// bondOutputKey(victim), committing an UNSIGNED body {serving: false}, was in a later block than the victim's bond and so decided for every
// output of the node - the victim stepped out. Without `signedOwn` every body counts as signed, as before.
// A REPLAYED SIGNED BODY DECIDES NOTHING EITHER (kanban #3142, refute of #2994; the #2426 timestamp rule): an output's own body ranks with the
// signed ones only when it is in `updates.freshOwn` (advert-update.js newestUpdates) - strictly newer than every body of the node in an
// earlier block. Every signed body is public, so a stranger's dust bond to the node's key could carry one; a replay is never newer than
// what it copies. Without `freshOwn` (an updates map built by hand) every signed body ranks, as before.
export function newestPerNode(eligible, updates, signedOwn = null) {
  const best = new Map();
  const fresh = updates && updates.freshOwn instanceof Set ? updates.freshOwn : null;
  for (const e of eligible) {
    const key = `${Array.from(e.txid).join(',')}:${e.vout}`;
    const u = updates.get(key);
    const c = u ? { u, height: u.height, pos: Number.isInteger(u.position) ? u.position : 0, tie: bondHexOf(u.txid), signed: true }
      : { own: e, height: e.height, pos: -1, tie: bondHexOf(e.txid), signed: (!signedOwn || signedOwn.has(key)) && (!fresh || fresh.has(key)) };
    const k = nodeKeyOf(e), b = best.get(k);
    if (b && c.signed !== b.signed) { if (c.signed) best.set(k, c); continue; }
    if (!b || c.height > b.height || (c.height === b.height && (c.pos > b.pos || (c.pos === b.pos && c.tie > b.tie)))) best.set(k, c);
  }
  return best;
}

/**
 * 5A.4, ALL FIVE STEPS, AND THE ONLY PLACE A CENSUS ROOT COMES FROM.
 *
 * "Given `census_height`, EVERY PARTICIPANT RUNS THE SAME FIVE STEPS." Five
 * steps that only join when a caller remembers to join them are not a
 * derivation, they are parts - and the parts were reachable in the wrong
 * order. `scanCensus` handed back a root of its own with steps 2 and 3
 * unrun, so the shortest path through this package produced a census over
 * nodes whose advertisements nobody had read. That is the defect this closes:
 *
 *   1. SCAN     the blocks say where each candidate outpoint was created,
 *               whether it was spent by the census height, and how deep it is.
 *   2. RESOLVE  the committed advertisement body, retrieved and hash-matched.
 *   3. FILTER   5A.3's objective criteria, the three that wait on nothing.
 *   4. SORT     ascending by (funding_txid, vout), which cannot be ground.
 *   5. COMMIT   the tagged leaves, Merkle-rooted, promotion on an odd level.
 *
 * Steps 1 and 2-3 are still separately callable, because a node wants to know
 * WHY somebody was dropped and at which step. Neither of them returns a root.
 *
 * Every exclusion comes back, from either step, carrying the step that made it
 * and the reason. A census that quietly lost a bond and one that never had it
 * look identical from the root alone, and a node accused of publishing the
 * wrong census needs to be able to point at the rule that removed a name.
 *
 * The two 5A.3 criteria this cannot apply come back in `unchecked` as they do
 * from RESOLVE: the bond script template is unreadable until the output is
 * spent, and the advertisement signature needs a curve this package does not
 * carry. Neither is skipped quietly.
 */
export function deriveCensus(views, { contract, candidates, resolve, verifyAdvert, bond, verifyUpdate, absent = null }) {
  // MOST WORK WINS, HERE, before anything is read. Two chains that disagree
  // about Bitcoin are not two censuses: one of them is the chain.
  const chain = bestChainView(views);
  if (!chain.ok) return { ok: false, why: `that census cannot be scanned: ${chain.why}` };

  // A ROOT IS NOT PUBLISHED WITH THE TEMPLATE UNCHECKED.
  //
  // 5A.3's criterion is that the output is "a bond output built to the 5A.3B
  // template", and rebuilding that key is a point addition this package
  // cannot do: it carries no curve on purpose, because every other package
  // reads it. So `resolveCensus` has always been able to run without one and
  // say so - the template sits in `unchecked` and the entry is counted.
  //
  // That is honest for a STEP and wrong for a CENSUS. This is the composed
  // five steps, the thing a node publishes a root from, and a root computed
  // without the template check is a census over outputs nobody proved were
  // bonds - a stranger's taproot key among them is indistinguishable, and 5A.3
  // says exactly why that matters: "the bond is what makes identity
  // expensive". A door nobody walks through is not a door. So the composed
  // census refuses, by name, and the caller brings a curve.
  //
  // `commitCensus` is deliberately NOT given this rule. It takes entries a
  // caller assembled and already believes about `advertId`; a stamp checked
  // there would be a check on the caller's own word rather than on the chain.
  // The guarantee lives on the only path that runs all five steps.
  const network = contract && contract.networkId ? networkOf(contract.networkId) : null;
  if (network !== null) {
    const set = genesisFor(network).arbitrationKeys;
    if (set && set.length && !bond)
      return {
        ok: false,
        why: `that census would be a root with the bond script template unchecked: `
          + `${network} names an arbitration set and no curve was injected`,
      };
  }

  let scanned;
  try {
    scanned = scanCensus(chain, { contract, candidates });
  } catch (e) {
    return { ok: false, why: `that census cannot be scanned: ${e.message}`, ...(e.beforeCensus ? { beforeCensus: true } : {}) };
  }

  // THE CHAIN GOES DOWN WITH THEM. Derive holds the view it just scanned, so
  // resolving from entries whose height and spend state it could re-read and
  // did not would be the door-nobody-walks-through fault one function deeper.
  const resolved = resolveCensus(scanned.entries, {
    contract, resolve, verifyAdvert, bond, view: chain, versionAfterUpdates: typeof verifyUpdate === 'function',
  });
  if (!resolved.ok) return resolved;

  // THE NEWEST ADVERTISEMENT, NOT THE FIRST (§5A.2; 2026-09-28): for each resolved bond, the newest valid
  // update confirmed at or below census_height - signed by the bond's own node key (`verifyUpdate`) - replaces the
  // advertisement the bond committed to at creation. The census's own filters then read the updated body: an update
  // that declares no role, or not this round's version, takes the node out of this census. With no `verifyUpdate`
  // nothing is applied: an update nobody checked is not an update.
  // A BOND OF THE ANCESTOR COUNTS ONLY ONCE ITS OPERATOR RE-AFFIRMED IT FOR THIS NETWORK (§27A.8.3, spec 0A.9; kanban
  //): a re-affirmation at or below census_height, at or above the bond, signed by the bond's node key for this
  // network id and this bond - checked with the same BIP-340 verify an update is (`verifyUpdate`). Opt-in per operator:
  // a bond nobody re-affirmed stays the ancestor's, and is named here, not counted.
  const reaffirmOut = [];
  let carried = resolved.eligible;
  const ancestors = resolved.eligible.filter((e) => e.ancestor);
  if (ancestors.length) {
    const said = typeof verifyUpdate === 'function'
      ? reaffirmedBonds(chain, ancestors, { atHeight: contract.censusHeight, networkId: contract.networkId, verify: verifyUpdate })
      : new Map();
    carried = [];
    for (const e of resolved.eligible) {
      if (!e.ancestor) { carried.push(e); continue; }
      const r = said.get(`${Array.from(e.txid).join(',')}:${e.vout}`);
      if (!r) {
        reaffirmOut.push({ ...e, why: typeof verifyUpdate === 'function'
          ? 'a bond of the ancestor network that its operator has not re-affirmed for this network'
          : 'a bond of the ancestor network, and no signature check was given to read a re-affirmation with' });
        continue;
      }
      carried.push({ ...e, reaffirmedBy: r });
    }
  }

  let eligible = carried;
  const updatedOut = [];
  const presigOut = [];
  // A TEMPLATE-3 BOND COUNTS ONLY WITH ITS slash_presig census_confirmations DEEP (5A.3B, RULED 2026-11-02, kanban #1053). The earliest update that posted one is taken and any later update
  // leaves it standing: one signature check over the bond, its advertisement and its census key, no panels and no earlier census. Asked before the newest advertisement is read, so an output
  // that does not count decides nothing for its node's others. A census with no such bond pays nothing here.
  const presigs = new Map();
  const outKey = (e) => `${Array.from(e.txid).join(',')}:${e.vout}`;
  const wantsPresig = (e) => e.advert && e.advert.bondScriptTemplateVersion === BOND_TEMPLATE_V3;
  const presigDeep = Math.max(1, Number(contract.censusConfirmations ?? 0));
  const seenPresig = eligible.some(wantsPresig) ? (e, read, height) => {
    if (!wantsPresig(e) || !read.advert.slashPresig || presigs.has(outKey(e)) || contract.censusHeight - height + 1 < presigDeep) return;
    if (!bond || typeof bond.tweakPoint !== 'function' || !e.script) return;
    if (bondPresigStands({ presig: read.advert.slashPresig, bond: { txid: e.txid, vout: e.vout, value: BigInt(e.bondSats), script: e.script }, advert: e.advert, networkId: contract.networkId, tweakPoint: bond.tweakPoint, verify: verifyUpdate }))
      presigs.set(outKey(e), { txid: read.txid, height });
  } : null;
  if (typeof verifyUpdate === 'function') {
    // kanban #2994: which outputs' own creation bodies the node signed - only those decide for its other outputs or set its newest timestamp
    const signedOwn = new Set();
    for (const e of eligible) {
      const key = `${Array.from(e.txid).join(',')}:${e.vout}`;
      const sig = resolved.ownSignatures && resolved.ownSignatures.get(key);
      let ok = false;
      try { ok = sig instanceof Uint8Array && sig.some((b) => b !== 0) && !!verifyUpdate(sig, e.advertId, e.advert.nodePubkey); } catch { ok = false; }
      if (ok) signedOwn.add(key);
    }
    const updates = newestUpdates(chain, eligible, { atHeight: contract.censusHeight, network: network || 'regtest', verify: verifyUpdate, seen: seenPresig, signedOwn });
    if (seenPresig) {
      const kept = [];
      for (const e of eligible) {
        if (!wantsPresig(e) || presigs.has(outKey(e))) { kept.push(presigs.has(outKey(e)) ? { ...e, presigBy: presigs.get(outKey(e)) } : e); continue; }
        presigOut.push({ ...e, why: `that template-3 bond has no slash_presig ${presigDeep} block(s) deep` });
        updates.delete(outKey(e));
      }
      eligible = kept;
    }
    const deciders = sumsBonds(contract) ? newestPerNode(eligible, updates, signedOwn) : null;
    const before = eligible;
    eligible = [];
    for (const raw of before) {
      let e = raw;
      const rawKey = `${Array.from(raw.txid).join(',')}:${raw.vout}`;
      let u = updates.get(rawKey);
      // FROM PROTOCOL 19 THE NODE'S NEWEST ADVERTISEMENT, over all its outputs, decides for each of them (kanban #544): an update
      // of another output, or another output's own (newer) advertisement - each output keeping its own maturity
      if (deciders) {
        const d = deciders.get(nodeKeyOf(e));
        if (d && d.u) u = d.u;
        else if (d && d.own && d.own !== e) {
          u = null;
          e = { ...e, advert: ownMaturity(d.own.advert, e.advert), advertId: d.own.advertId, roles: d.own.roles, hostedGames: d.own.hostedGames,
            decidedBy: { txid: d.own.txid, vout: d.own.vout } };
        }
      }
      if (!u) {
        if (e.advert && e.advert.serving === false) {
          updatedOut.push({ ...e, notServing: true, why: 'that advertisement says serving = false: its node stepped out of the census, its bond untouched' });
          continue;
        }
        // no update: the version the bond's own advertisement speaks (resolveCensus left that question for here)
        const own = (e.advert && e.advert.protocolVersions) || [];
        if (!own.includes(contract.protocolVersion)) {
          updatedOut.push({ ...e, tooOld: true, speaks: own, why: `that advertisement speaks ${own.map(protocolVersionName).join(', ') || 'no version'} and this `
            + `round runs ${protocolVersionName(contract.protocolVersion)}` });
          continue;
        }
        // NODE-SIGNED (kanban #3348, #3806): whether this output's OWN creation body is one its node signed - never inherited from the
        // group's decider (a stranger's unsigned bond copying the victim's public operator id joins the group for advert fields only)
        eligible.push({ ...e, nodeSigned: signedOwn.has(rawKey) });
        continue;
      }
      const roles = u.advert.roles || [];
      const versions = u.advert.protocolVersions || [];
      if (!roles.length) {
        updatedOut.push({ ...e, why: 'its newest advertisement update declares no role' });
        continue;
      }
      // STEPPED OUT (§5A.3): "From the first series whose census_height is at or above that update's block, the node is
      // not in the census and is never drawn"; an update with serving = true brings it back the same way
      if (u.advert.serving === false) {
        updatedOut.push({ ...e, notServing: true, why: `its newest advertisement update (block ${u.height}) says serving = false: its node stepped out of the census, its bond untouched` });
        continue;
      }
      if (!versions.includes(contract.protocolVersion)) {
        updatedOut.push({ ...e, tooOld: true, speaks: versions, why: `its newest advertisement update speaks `
          + `${versions.map(protocolVersionName).join(', ') || 'no version'} and this round runs ${protocolVersionName(contract.protocolVersion)}` });
        continue;
      }
      // the update's games replace the bond's first advertisement's (a hosted-games change is an update); nodeSigned stays on this
      // output's own creation body (kanban #3806), so a decider's update for another output of the group never marks an unsigned bond signed
      eligible.push({ ...e, advert: sumsBonds(contract) ? ownMaturity(u.advert, e.advert) : u.advert, advertId: u.advertId, roles, hostedGames: u.advert.hostedGames,
        updatedBy: { txid: u.txid, height: u.height, position: u.position }, nodeSigned: signedOwn.has(rawKey) });
    }
  } else if (eligible.some(wantsPresig)) {
    // no signature check, so no update is read, so no presig was: the bond is named, as an ancestor's is above, and not counted
    presigOut.push(...eligible.filter(wantsPresig).map((e) => ({ ...e, why: 'a template-3 bond, and no signature check was given to read its slash_presig with' })));
    eligible = eligible.filter((e) => !wantsPresig(e));
  }

  // A KEY A SLASH MARK BARS (kanban #4894, spec 14807 point 1): a SERVED_FOREIGN_FILE slash start of its own bond, 6 deep at the census
  // height, takes its node out of every census for good - the slashed bond and every later bond of that key. Read off the chain, so every seat draws alike.
  // VERSION 42 (kanban #4895, owner 2026-12-16: the pocket ships in protocol 42 with #5109): a census of a round of 42+ only; 40 and
  // 41 draw as they always did, so a seat of this build and one of the release before draw one committee for every round below 42.
  const barredOut = [];
  if (runsPocketRule(contract.protocolVersion)) {
    const barred = barredByMarks(chain.blocks, contract.censusHeight, network, bondsSeen(scanned, { contract, resolve, verifyAdvert, bond }));
    if (barred.size) {
      for (const e of eligible) if (barred.has(toHex(e.pubkey))) barredOut.push({ ...e, why: 'its node key is barred by a SERVED_FOREIGN_FILE slash mark' });
      eligible = eligible.filter((e) => !barred.has(toHex(e.pubkey)));
    }
  }

  // AND THE FLOOR ON THE SUMS AGAIN (protocol 19): an output the re-affirmation or the update left out no longer counts toward its node
  const sumOut = [];
  if (sumsBonds(contract)) {
    const f = floorOnSums(eligible, contract);
    eligible = f.kept;
    sumOut.push(...f.out);
  }

  // AND THE ABSENT NODES (§5A.3, protocol 22, kanban #727): a node that seating certificates prove drawn and not present at 3 or more
  // seatings of the 24 h before the census, and present at none, leaves it, every output of it. The list is the posting node's claim
  // (presence.js absentFrom), whose proofs every seat and the client check (checkAbsenceProof) - this only applies it, so the root
  // commits to the set the claim names. Below 22, or with no claim, nothing.
  const absentOut = [];
  if (Array.isArray(absent) && absent.length && dropsAbsent(contract)) {
    // THE CAP (kanban #1291): the absent weigh at most 20 % of the census they leave - a claim over it is refused, not trimmed here
    const cap = absenceWithinCap(eligible, absent);
    if (!cap.ok) return { ok: false, why: cap.why };
    const kept = withoutAbsent(eligible, absent);
    const keptSet = new Set(kept);
    for (const e of eligible) if (!keptSet.has(e)) absentOut.push({ ...e, absent: true, why: ABSENT_WHY });
    eligible = kept;
  }

  // EACH NODE'S BOUND OPERATOR (kanban #3385, operator-binding.js): its advert's operatorId only when that key signed the binding for
  // this network, else the node's own key - what the founding draw and the gateway seats group by. Not in the leaf: the root is unchanged.
  { const net = networkOf(contract.networkId) || '';
    eligible = eligible.map((e) => ({ ...e, operator: boundOperatorOf(e.advert, net, verifyUpdate) || toHex(e.pubkey) })); }

  let census;
  try {
    census = commitCensus(eligible, { contract, view: chain });
  } catch (e) {
    return { ok: false, why: `that census cannot be committed: ${e.message}` };
  }

  return {
    ok: true,
    entries: census.entries,
    leaves: census.leaves,
    root: census.root,
    work: chain.work,
    tipHeight: chain.tipHeight,
    refusedChains: chain.refused || [],
    namedKeys: resolved.namedKeys,
    excluded: [
      ...scanned.excluded.map((e) => ({ ...e, step: 'scan' })),
      ...resolved.excluded.map((e) => ({ ...e, step: 'resolve' })),
      ...reaffirmOut.map((e) => ({ ...e, step: 'reaffirm' })),
      ...presigOut.map((e) => ({ ...e, step: 'presig' })),
      ...updatedOut.map((e) => ({ ...e, step: 'update' })),
      ...sumOut.map((e) => ({ ...e, step: 'sum' })),
      ...absentOut.map((e) => ({ ...e, step: 'absent' })),
      ...barredOut.map((e) => ({ ...e, step: 'barred' })),
    ],
    unchecked: resolved.unchecked,
    chainChecked: resolved.chainChecked,
  };
}
