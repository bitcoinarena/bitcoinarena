// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Reading Bitcoin without trusting whoever handed it to you.
//
// Section 25.1 is normative about this, and says why it is normative rather
// than advisory: "A client MUST verify every census entry against block
// headers it obtained independently. It MUST NOT take a census, a committee or
// an endpoint on the word of any API, including one operated by the same party
// that ships the client... A client that silently trusts a chain API behaves
// exactly like one that verifies - same screens, same rounds, same results -
// right up until the API returns a census that suits whoever runs it, and then
// the player has been playing against a committee that was never selected.
// There is no symptom to notice and nothing for the player to check."
//
// So these are the primitives that make a provider usable without being
// trusted. They fetch nothing: a proof and a header are handed in, and what
// comes back is whether they hold together. "A list provider can then OMIT but
// not FORGE, and omission is answered by asking a second one."
//
// NOTHING HERE IS BITCOIN CONSENSUS. It does not validate scripts, amounts or
// difficulty retargeting; it answers two questions only - is this transaction
// in this header's block, and which of these header chains carries the most
// work. That is what discovery needs and it is deliberately not more.
import { ancestorMarker } from './ancestor.js';
import { advertId, decodeAdvert, splitSignedAdvert } from './advert.js';
import {
  bondInternalKey, bondOutputKeyMatches, bondMaturityOf, bond3OutputKeyMatches, BOND_TEMPLATE_V3,
} from './bond-script.js';
import {
  hash256, parseTransaction, parseTransactionKept, commitmentsOf, committedIds, witnessRunsOf,
} from './tx.js';
import { fromHex } from './hash.js';
import { bytesEqual } from './bytes.js';
import { bondMarker } from './constants.js';

export { hash256 };

/** A block header is exactly this, and a shorter one is not a header. */
export const HEADER_BYTES = 80;

/**
 * BITCOIN'S FIRST BLOCK, in hashing order.
 *
 * Not a parameter and not a choice: this number IS mainnet, the way a network
 * id is. Anyone can check it, it can never go stale, and no operator can
 * change it. It is here because a chain has to be anchored to something the
 * client already knows - a set of headers that link and are mined is only a
 * chain of SOMETHING, and mining a short easy one costs almost nothing.
 *
 * WHAT IT COSTS TO USE THIS ONE. Section 25.1 says "80 bytes a block; under
 * 4 MB for all of history". That figure is wrong: at 900,000 blocks it is
 * 68.7 MB, seventeen times what the spec says, and no browser will fetch it to
 * open a round. So a deployment will anchor on a later block instead - which is
 * a constant somebody must choose and keep - and choosing it is not this
 * slice's to make. What is decided here is that there MUST be one.
 */
export const BITCOIN_MAINNET_GENESIS = fromHex(
  '6fe28c0ab6f1b372c1a6a246ae63f74f931e8365e15a089c68d6190000000000');

/**
 * TESTNET4'S ANCHOR (2026-10-10: "A"): block 154000 (000000000071bdcfebf7356cac050858e1044bbbbeb10705bba51052da193495), below every bond the testnet4 seats
 * carried from the ancestor (154172). Its genesis would mean 12.5 MB of headers per session on a phone; a block a player
 * trusts because it is compiled into the client is what genesis is on mainnet. Chosen by the round's own network id
 * (arena-client directory.js chainAnchorFor), never by a page.
 */
/**
 * REGTEST'S GENESIS (kanban #3980), in hashing order (0f9188f1...466e2206 as bitcoind prints it): the same first block on every regtest chain.
 * A regtest round is anchored to it as well as to mainnet's genesis (directory.js chainAnchorsFor): a browser can then play a round of a
 * developer's own regtest devnet, where no other block can be known in advance. Regtest money is no money; mainnet and testnet4 rounds
 * keep their one anchor.
 */
export const REGTEST_GENESIS = fromHex(
  '06226e46111a0b59caaf126043eb5bbf28c34f3a5e332a1fc7b2b73cf188910f');

export const TESTNET4_ANCHOR = fromHex(
  '953419da5210a5bb0507b1bebb4b04e1580805ac6c35f7ebcfbd710000000000');
export const TESTNET4_ANCHOR_HEIGHT = 154000;

/**
 * And the eighty bytes themselves, so a chain can actually START here.
 *
 * The hash above is enough to REFUSE with; this is what an honest chain has to
 * contain, and it is written down rather than fetched because it has been the
 * same eighty bytes since 2009 and will not change. Nothing takes it on trust:
 * `blockHashOf` of these bytes is the hash above, and a test says so, which is
 * the only reason to believe either of them.
 */
export const BITCOIN_MAINNET_GENESIS_HEADER = fromHex(
  '01000000000000000000000000000000000000000000000000000000000000000000000'
  + '03ba3edfd7a7b12b27ac72c3e67768f617fc81bc3888a51323a9fb8aa4b1e5e4a29ab5f'
  + '49ffff001d1dac2b7c');

const sameBytes = bytesEqual;

function header(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length !== HEADER_BYTES)
    throw new Error(`a block header is ${HEADER_BYTES} bytes, got ${bytes && bytes.length}`);
  return bytes;
}

/** The previous block's hash, bytes 4..36, in the order the header stores it. */
export const previousHashOf = (h) => header(h).slice(4, 36);

/** The merkle root the header commits to, bytes 36..68. */
export const merkleRootOf = (h) => header(h).slice(36, 68);

/** A block's own id: the double hash of its 80 bytes. */
// A HEADER'S HASH AND ITS WORK CHECK ONCE (kanban #1391, the owner 2026-11-09 "Make sure it is everything fast"; profiled on live UI 602: 6 s of every minute
// of an RPS page went to SHA-256 in JS - every chain read checked the same headers again, two double hashes each): kept by the header's 80 bytes, the
// oldest let go past HASHED_MAX; the hash handed out as a copy, since a caller may reverse it in place
const HASHED = new Map(), HASHED_MAX = 50000;
// FIRST BY THE HEADER OBJECT ITSELF (kanban #5527, every allocation sampled on an isolated copy of a testnet4 seat around its start-up heap
// peak: the link checks of every view read - viewLinks over ~11,000 blocks per series pull, chainWork - made an 80-char key string, a
// subarray and a hash copy per block per read, ~1.9 GB of garbage in 5 min). The kept entry remembers the bytes it was made of, so a header
// object changed in place is hashed again; a link check compares the kept hash in place (follows), no copy.
const HASHED_BY_HEADER = new WeakMap();
const sameHeader = (a, b) => { for (let i = 0; i < 80; i++) if (a[i] !== b[i]) return false; return true; };
const hashedOf = (b) => {
  let e = HASHED_BY_HEADER.get(b);
  if (e && sameHeader(e.bytes, b)) return e;
  const k = String.fromCharCode.apply(null, b);
  e = HASHED.get(k);
  if (!e) { e = { hash: hash256(b), meets: undefined, bytes: b.slice() }; if (HASHED.size >= HASHED_MAX) HASHED.delete(HASHED.keys().next().value); HASHED.set(k, e); }
  HASHED_BY_HEADER.set(b, e);
  return e;
};
export const blockHashOf = (h) => hashedOf(header(h)).hash.slice();

/** Does header `h` name header `prev` as the block before it (bytes 4..36 equal to prev's hash)? No copies. */
export function follows(prev, h) {
  const p = hashedOf(header(prev)).hash, b = h;
  if (!(b instanceof Uint8Array) || b.length < 36) return false;
  for (let k = 0; k < 32; k++) if (p[k] !== b[4 + k]) return false;
  return true;
}

/**
 * The time a header claims, from bytes 68..72, LITTLE-ENDIAN and in SECONDS.
 *
 * It is a claim and not a clock: a miner may write a timestamp up to two hours
 * ahead of its own, and a header's time need not exceed the one before it.
 * Nothing may compare this to a protocol instant on its own - that is what the
 * median time past is for.
 */
export const blockTimeOf = (h) => {
  const b = header(h);
  return ((b[71] << 24) | (b[70] << 16) | (b[69] << 8) | b[68]) >>> 0;
};

/**
 * The target a header CLAIMS, from its compact form at bytes 72..76.
 *
 * Claims, because these four bytes are written by whoever hands the header
 * over. Nothing about them is proof of anything until `meetsTarget` compares
 * them against the hash, and that is the whole reason this is a separate
 * function from the work it implies.
 */
export function targetOf(h) {
  const b = header(h);
  const exponent = b[75];
  const mantissa = (b[74] << 16) | (b[73] << 8) | b[72];
  // The high bit of the mantissa is a sign bit. A negative target is not a
  // target, and Bitcoin has never had a valid header carrying one.
  if (mantissa === 0 || (mantissa & 0x800000)) return 0n;
  return exponent <= 3
    ? BigInt(mantissa) >> BigInt(8 * (3 - exponent))
    : BigInt(mantissa) << BigInt(8 * (exponent - 3));
}

/**
 * WAS THIS HEADER ACTUALLY MINED?
 *
 * The one question that makes "most work wins" mean anything. Without it the
 * work of a chain is a number the provider chose: the difficulty lives in four
 * bytes of the header, so anybody can write down a target of 1, claim
 * 5.8 * 10^76 of work for a header nobody mined, and outweigh the whole of
 * Bitcoin by thirty-two orders of magnitude. Measured before this existed: one
 * fabricated header beat mainnet 499998-500000 by exactly that.
 *
 * The comparison is numeric, and the byte order is the usual trap: a block
 * hash is stored and displayed reversed from the way it is read as a number,
 * so it is the REVERSED bytes that must come out below the target.
 */
export function meetsTarget(h) {
  const e = hashedOf(header(h));
  if (e.meets !== undefined) return e.meets;
  const target = targetOf(h);
  let ok = false;
  if (target > 0n) { let value = 0n; for (let i = 31; i >= 0; i--) value = (value << 8n) | BigInt(e.hash[i]); ok = value <= target; }
  e.meets = ok;
  return ok;
}

/**
 * The work one header stands for.
 *
 * Work is 2^256 / (target + 1), which is how much hashing the block is
 * expected to have cost. BigInt because the numbers are far past what a double
 * can hold exactly, and a comparison that silently rounded would pick the
 * wrong chain. It says nothing about whether the work was DONE - see
 * `meetsTarget` - and a caller that sums this without asking that question is
 * adding up somebody else's arithmetic.
 */
export function workOf(h) {
  const target = targetOf(h);
  if (target <= 0n) return 0n;
  return (1n << 256n) / (target + 1n);
}

/**
 * Is this a chain - each header naming the one before it - and what is it
 * worth?
 *
 * A list of headers that do not link is not a chain and is worth nothing,
 * however many of them there are. Answering with `false` rather than throwing
 * because a caller is comparing sources, and a bad source is an ordinary
 * event.
 */
export function chainWork(headers) {
  if (!headers.length) return { ok: false, why: 'no headers', work: 0n };
  let work = 0n;
  for (let i = 0; i < headers.length; i++) {
    try { header(headers[i]); } catch (e) { return { ok: false, at: i, why: e.message, work: 0n }; }
    if (i > 0 && !follows(headers[i - 1], headers[i]))
      return { ok: false, at: i, why: 'this header does not follow the one before it', work: 0n };
    // Before its work is added, not after: a header nobody mined contributes
    // whatever difficulty its author felt like writing down.
    if (!meetsTarget(headers[i]))
      return {
        ok: false, at: i, work: 0n,
        why: 'this header was not mined: its hash does not meet the target it claims',
      };
    work += workOf(headers[i]);
  }
  return { ok: true, work };
}

/**
 * Most work wins, which is Bitcoin's own rule and not a vote.
 *
 * Section 25.1: "block headers from several independent sources, most work
 * wins". A chain that does not link is not in the running at all - it is not a
 * chain - and ties go to the first source offered, so the answer does not
 * depend on the order two equal chains happened to arrive in.
 */
export function mostWork(sources) {
  let best = null;
  for (let i = 0; i < sources.length; i++) {
    const seen = chainWork(sources[i]);
    if (!seen.ok) continue;
    if (best === null || seen.work > best.work) best = { at: i, work: seen.work, headers: sources[i] };
  }
  return best;
}

/**
 * Does this header's block contain this transaction?
 *
 * BYTE ORDER IS THE TRAP HERE, and it is the reason this takes bytes rather
 * than the hex strings an API hands over. A txid is displayed reversed from
 * the way it is hashed, and so is a merkle root; the header stores the root in
 * hashing order. Everything below is in HASHING order, and a caller that
 * passes what an API printed will get a refusal rather than a wrong answer,
 * because the root will simply not match.
 *
 * `position` is the transaction's index in the block, and its bits say which
 * side each step of the branch goes on - the low bit first. That is Bitcoin's
 * encoding, not a choice made here.
 */
// a block's merkle tree has fewer levels than this: each doubles its transactions, and a block of 4,000,000 bytes holds fewer than 2^17
export const MERKLE_STEPS_MOST = 32;
export function merkleRootFromProof(txid, branch, position) {
  if (!(txid instanceof Uint8Array) || txid.length !== 32)
    throw new Error('a txid is 32 bytes in hashing order');
  if (!Number.isInteger(position) || position < 0)
    throw new Error('a position is a non-negative whole number');
  if (branch.length > MERKLE_STEPS_MOST)
    throw new Error(`a merkle branch has at most ${MERKLE_STEPS_MOST} steps`);

  let node = txid.slice();
  let index = position;
  for (const step of branch) {
    if (!(step instanceof Uint8Array) || step.length !== 32)
      throw new Error('every step of a merkle branch is 32 bytes');
    const pair = new Uint8Array(64);
    if (index & 1) { pair.set(step, 0); pair.set(node, 32); }
    else { pair.set(node, 0); pair.set(step, 32); }
    node = hash256(pair);
    index >>= 1;
  }
  return node;
}

/**
 * THE BRANCH ITSELF, from a block's txids (hashing order) - what a node that
 * holds the block hands a client, so the client can rebuild the root with
 * `merkleRootFromProof` and check it against a header it agreed on. Bitcoin's
 * tree: an odd level pairs its last hash with itself.
 */
export const merkleBranchOf = (txids, position) => merkleBranchesOf(txids)(position);
/** The same for several positions of one block: its tree is built once. Answers a function of the position. */
export function merkleBranchesOf(txids) {
  const levels = [];
  let level = txids.map((t) => t.slice());
  while (level.length > 1) {
    levels.push(level);
    const next = [];
    for (let i = 0; i < level.length; i += 2) {
      const pair = new Uint8Array(64);
      pair.set(level[i], 0); pair.set(level[i + 1] || level[i], 32);
      next.push(hash256(pair));
    }
    level = next;
  }
  return (position) => {
    if (!Number.isInteger(position) || position < 0 || position >= txids.length)
      throw new Error(`no transaction at position ${position} of ${txids.length}`);
    return levels.map((l, k) => { const index = position >> k; return (l[index ^ 1] || l[index]).slice(); });
  };
}

/**
 * The whole question, in one answer: is this transaction in this block?
 *
 * This is what makes an advertisement worth reading. A provider hands over a
 * transaction and a branch; if they do not rebuild the root the header already
 * commits to, the provider is making it up, and nothing further is looked at.
 */
export function provesTransaction(headerBytes, txid, branch, position) {
  const root = merkleRootOf(headerBytes);
  try { return sameBytes(merkleRootFromProof(txid, branch, position), root); }
  catch { return false; }
}

/**
 * IS THIS OUTPUT A BOND? Answered from chain data, not from being told.
 *
 * The census used to take a caller's word for which output was the bond. It
 * checked the transaction and the commitment and never looked at the OUTPUT,
 * so an entry could point anywhere in a real bond transaction and be counted -
 * measured before this existed: a candidate at vout 1, the OP_RETURN, value
 * zero, was accepted as a bond by `deriveCensus`. A publisher could point an
 * entry at a change output instead and inflate its own weight.
 *
 * TWO OF THE FIVE RULES CAN BE READ, AND THREE CANNOT:
 *
 *   readable   the output is P2TR. 5A.3B: "A P2TR output with three spend
 *              paths". The paths are hidden; the class is not - witness v1,
 *              a 32-byte program, `OP_1 <32 bytes>`. An OP_RETURN or a P2PKH
 *              is not the thing 5A.3B describes, whatever else is true.
 *   readable   the advertisement names THIS outpoint. 5A.1 makes the bond
 *              outpoint mandatory, so a body that points somewhere else is
 *              not this output's body. The all-zero txid is read as "the
 *              transaction carrying me", the same reading `acceptAdvert`
 *              settled: 25.1 puts the body in the transaction it names, so
 *              the txid is not knowable when the body is signed.
 *
 *   readable   the dust output to BOND_MARKER (25.1) on regtest and testnet.
 *              Mainnet still has no marker. A funding transaction without that
 *              output cannot be found in compact filters and is not a bond.
 *   BLOCKED    the script tree is 5A.3B's template. Taproot reveals a branch
 *              only when it is spent, which is the point of using it.
 *   BLOCKED    the advertisement signature. No curve in this package.
 *
 * So this says "counts as a bond as far as the chain can show" and names what
 * it could not look at. It never says "is a bond" - nothing here can.
 */
export function isTaprootOutput(script) {
  // OP_1 (0x51) then a 32-byte push (0x20): a witness v1 program, BIP341.
  return script instanceof Uint8Array && script.length === 34
    && script[0] === 0x51 && script[1] === 0x20;
}

/**
 * WHAT A BOND OUTPUT KEY IS SUPPOSED TO BE, when a caller can work it out.
 *
 * The output is thirty-two bytes that look like every other taproot key (25.1),
 * so "is this a bond" was only ever "is it taproot, does it pay the marker, is
 * anything at stake". Given the network's arbitration set and maturity, and a
 * curve, it is also answerable properly: rebuild the key from the node key the
 * advertisement names and see whether it is the one on chain.
 *
 * AND THE MATURITY IS THE NETWORK'S. A poster free to choose it would choose
 * one already passed - a bond withdrawable the moment it is posted, at no risk,
 * counted by a census as though it were at stake, which is the Sybil door 5A.3
 * exists to shut. It comes from genesis, never from the body.
 */
// TEMPLATE 2: the maturity is the advertisement's own `bond_maturity_height`, and the key is rebuilt
// with it - so a body naming any height but the one in the leaf rebuilds another key and is refused here. Whether
// that height is far enough from the bond's confirmation is the census' question (`maturityStands`): this one has no
// chain to read a confirmation off. Template 1 keeps genesis' maturity where it is still read (`bondMaturityOf`).
export function bondKeyMatches(script, advert, { arbitrationKeys, arbitrationK, bondMaturity,
  tweakPoint, combine, network } = {}) {
  if (!isTaprootOutput(script)) return { ok: false, why: 'that output is not taproot' };
  if (!Array.isArray(arbitrationKeys) || !arbitrationKeys.length)
    return { ok: false, why: 'no arbitration set was given to rebuild the bond with' };
  if (!Number.isInteger(bondMaturity))
    return { ok: false, why: 'no bond maturity was given to rebuild the bond with' };
  const maturity = bondMaturityOf(advert, { genesisMaturity: bondMaturity, network });
  if (!maturity.ok) return maturity;

  // TEMPLATE 3: path A the owner key the advertisement names, path B the census key it names, an unspendable internal key (kanban #1093
  // part 1, ruling #1103). Whether that census key may be named is the census' question.
  if (advert.bondScriptTemplateVersion === BOND_TEMPLATE_V3)
    return bond3OutputKeyMatches(script.subarray(2, 34), {
      nodeKey: advert.nodePubkey, ownerKey: advert.ownerPubkey, censusKey: advert.censusKey, bondMaturity: maturity.maturity,
    }, { tweakPoint });

  const derived = bondInternalKey(
    { nodeKey: advert.nodePubkey, arbitrationKeys }, { combine });
  if (!derived.ok) return derived;

  return bondOutputKeyMatches(script.subarray(2, 34), {
    nodeKey: advert.nodePubkey, arbitrationKeys, arbitrationK, bondMaturity: maturity.maturity,
    internalKey: derived.internalKey,
  }, { tweakPoint, combine });
}

export const BOND_UNCHECKED = [
  'the bond script template (5A.3B: a taproot output hides it until spent)',
  'the advertisement signature (no curve in this package)',
];

const sameScript = bytesEqual;

export function paysBondMarker(tx, network = 'regtest') {
  return paysMarkerProgram(tx, bondMarker(network));
}

/** Whether `tx` pays the dust output of one marker program (this network's, or its ancestor's: ancestor.js). */
export function paysMarkerProgram(tx, program) {
  if (!(program instanceof Uint8Array)) return false;
  return tx.outputs.some((o) =>
    isTaprootOutput(o.script)
    && sameScript(o.script.subarray(2, 34), program)
    && o.value > 0n && o.value <= 546n);
}

export function recognizeBond(tx, vout, advert, { network = 'regtest', bond, ancestor = false } = {}) {
  if (!tx || !Array.isArray(tx.outputs))
    return { ok: false, why: 'that is not a parsed transaction' };
  if (!Number.isInteger(vout) || vout < 0 || vout >= tx.outputs.length)
    return { ok: false, why: 'that transaction has no such output' };

  if (!isTaprootOutput(tx.outputs[vout].script))
    return {
      ok: false,
      why: 'that output is not a taproot output, so it is not the bond 5A.3B describes',
    };

  // AN ANCESTOR'S BOND PAID THE ANCESTOR'S MARKER (spec 0A.9): the census found it by that marker, and it is
  // carried into this network only by its operator's re-affirmation (census.js deriveCensus)
  if (ancestor ? !paysMarkerProgram(tx, ancestorMarker(network)) : !paysBondMarker(tx, network))
    return {
      ok: false,
      why: ancestor ? 'that transaction has no dust output to the ancestor\'s BOND_MARKER' : 'that transaction has no dust output to BOND_MARKER',
    };

  // AND AN OUTPUT HOLDING NOTHING IS NOT A BOND, whatever shape it is. 5A.3:
  // "The bond is what makes identity expensive. Without it, a Sybil attacker
  // creates arbitrarily many nodes for free and buys arbitrarily many
  // selection chances - the flaw that made v4.4 unsafe." A zero-value output
  // costs its fee and nothing else, so a census that counted them would be
  // that flaw with extra steps. The ROUND's floor is a separate question and
  // a round may set it low; nothing may set it to nothing.
  if (tx.outputs[vout].value <= 0n)
    return { ok: false, why: 'that output holds nothing, so there is no bond at stake' };

  if (!advert || !Number.isInteger(advert.bondVout))
    return { ok: false, why: 'that advertisement names no bond output' };
  if (advert.bondVout !== vout)
    return {
      ok: false,
      why: `that advertisement names output ${advert.bondVout} as its bond, not ${vout}`,
    };

  const carriesUs = advert.bondTxid.every((b) => b === 0);
  if (!carriesUs && !bytesEqual(advert.bondTxid, tx.txid))
    return { ok: false, why: 'that advertisement names a different bond transaction' };

  // AND THE KEY ITSELF, when the caller brought what it takes to rebuild one.
  // Without it this still says what it always said: taproot, marked, funded,
  // and named by a body - with the template listed as unchecked, because it
  // is.
  if (bond) {
    const key = bondKeyMatches(tx.outputs[vout].script, advert, { ...bond, network });
    if (!key.ok) return { ok: false, why: key.why };
    return {
      ok: true,
      valueSats: tx.outputs[vout].value,
      outputKey: key.outputKey,
      unchecked: BOND_UNCHECKED.filter((u) => !/script template/.test(u)),
    };
  }

  return { ok: true, valueSats: tx.outputs[vout].value, unchecked: BOND_UNCHECKED };
}

/**
 * The whole of step 4: where do I reach this node, and why should I believe it?
 *
 * Section 5A.1: "The advertisement is not what makes a node eligible. The bond
 * output is. The advertisement is the body that the bond output commits to, so
 * that chain data alone identifies both the node and its terms."
 *
 * WHAT IS HANDED IN IS RAW BYTES, NOT FINDINGS. The transaction, a branch, a
 * header. The txid is computed from the transaction and the commitment is read
 * out of its outputs, because the earlier shape of this function took both as
 * arguments and that made the proof theatre: whoever handed over the
 * advertisement also handed over the hash of the advertisement they wanted,
 * their own txid to go with it, and every check passed. The page could put any
 * endpoint it liked behind a real block. Now the only inputs are bytes whose
 * hashes it does not control.
 *
 *   the transaction is really in the block   or a provider invented it
 *   an output really commits to THIS body    or a provider swapped the endpoint
 *
 * The second is the one that matters in practice, because a swapped endpoint
 * is invisible: the node is real, the bond is real, and the player connects to
 * whoever the provider preferred. So the answer names which failed.
 *
 * The body may come from the transaction's own witness (25.1: "the body of
 * 5A.1 is carried in the witness of the funding transaction") or be handed in
 * beside it. It does not matter which, and that is the point - the witness is
 * not covered by the txid, so a body from either place has to earn its standing
 * from the committed output, and one that cannot is refused the same way.
 *
 * THE SIGNATURE IS RETURNED, NOT CHECKED. 5A.1 ends the body with "signature -
 * by node_pubkey over all of the above", and this package carries no crypto on
 * purpose: a curve in here would be an implementation of the thing that pins
 * money, sitting in every consumer, that nobody audits. So a body must ARRIVE
 * signed - 64 bytes beside it, or it is not an advertisement - and the caller
 * that owns a verifier is the one that says whether the signature is good.
 * `arena-client` refuses the session if it is not.
 */
export function acceptAdvert({
  transaction, signedAdvert, header, branch, position, bond, network,
}) {
  let tx;
  try { tx = parseTransactionKept(transaction); }   // asked for each header of a chain with the same bytes (directory.js reach)
  catch (e) { return { ok: false, why: `that is not a transaction: ${e.message}` }; }

  if (!provesTransaction(header, tx.txid, branch, position))
    return { ok: false, why: 'the transaction is not in that block' };

  const commitments = commitmentsOf(tx);
  if (!commitments.length)
    return { ok: false, why: 'no output of that transaction commits to anything' };

  // Every body on offer, from the witness first, and the one handed in last:
  // order decides nothing, since a body is taken only if an output commits to
  // it, and a transaction that committed to two of them would be one operator
  // advertising twice rather than an ambiguity to resolve here.
  const offered = [], committed = committedIds(commitments);
  const read = (bytes) => {
    try {
      const { body, signature } = splitSignedAdvert(bytes), advert = decodeAdvert(body);
      if (committed(advertId(advert))) offered.push({ advert, signature });
    } catch { /* not a signed body; most witness items are not */ }
  };
  for (const item of witnessRunsOf(tx)) { read(item); if (offered.length) break; }   // the first is the one taken
  if (signedAdvert) read(signedAdvert);

  const taken = offered[0];
  if (!taken)
    return { ok: false, why: 'the bond output commits to a different advertisement' };

  // THE OUTPUT IT POINTS AT HAS TO BE A BOND. This used to check only that the
  // vout existed, so an advertisement declaring the OP_RETURN as its bond was
  // accepted and its endpoint handed back - measured: a transaction with no
  // bond in it at all presented as a bonded node, on the door the PLAYER walks
  // through. 25.1 step 2 is "which nodes count? Bitcoin: bond outputs", and
  // step 4 reads the endpoint from that same transaction, so an endpoint whose
  // bond is a zero-value OP_RETURN is a node with nothing at stake.
  //
  // The same recognition the census uses, for the same reason and with the
  // same three rules it cannot read.
  // THE DOOR A PLAYER WALKS THROUGH asks the same question the census asks,
  // and with the same answer when it is given the same facts: an endpoint
  // whose bond is not the bond that node's keys produce is an endpoint backed
  // by somebody else's output.
  // THE MARKER IS THE ONE THE ROUND'S NETWORK USES, and this door had no
  // opinion about which network it was on - so it looked for the regtest dust
  // output whatever the round said, and a bond posted on another chain would
  // have satisfied 5A.2's findability rule here. The census learned this a
  // commit ago; the door a PLAYER walks through is the one where it matters
  // most, because what comes back is an endpoint they will connect to.
  //
  // It arrives from the caller, like `bond`: this function is handed a
  // transaction and a proof, never a contract, so it cannot read the network
  // off anything it holds.
  const seen = recognizeBond(tx, taken.advert.bondVout, taken.advert, {
    ...(bond ? { bond } : {}),
    ...(network ? { network } : {}),
  });
  if (!seen.ok) return { ok: false, why: seen.why };

  return {
    ok: true,
    endpoint: taken.advert.endpoint,
    nodePubkey: taken.advert.nodePubkey,
    signature: taken.signature,
    txid: tx.txid,
    bondVout: taken.advert.bondVout,
    bondSats: seen.valueSats,
    unchecked: seen.unchecked,
    advert: taken.advert,
  };
}
