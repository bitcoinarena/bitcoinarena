// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHERE TO TALK, AND WHY.
//
// Section 25.1: "A client finds nodes by reading Bitcoin. There is no
// directory, no relay network and no seed list belonging to this protocol."
// This file is the client's half of step 4 - "where do I reach them? the
// NodeAdvertisement, carried by the bond funding transaction".
//
// WHAT IT REPLACES. The endpoint used to be `BLWP_NODE`, a page global. Every
// stranger who loaded the page reached whatever address whoever shipped the
// page had written into it, and there was nothing in the client that could
// tell a real node from any other server. Section 25.1 is normative about
// exactly that: a client "MUST NOT take a census, a committee or an endpoint on
// the word of any API, including one operated by the same party that ships the
// client", because "there is no symptom to notice and nothing for the player to
// check".
//
// A PAGE MAY STILL CARRY THE BYTES. That is not the same thing and it is the
// whole design: the page hands over a transaction, a branch and headers, and
// none of those are things it can choose. The txid is computed from the
// transaction, the branch has to rebuild a header's own merkle root, and the
// endpoint is only read out of a body an output of that transaction commits
// to. A page that swaps the endpoint is refused by name.
//
// WHAT IS STILL MISSING, AND IT IS NOT THIS SLICE. Where the headers come from.
// One source cannot be weighed: "block headers from several independent
// sources, most work wins", and then "a list provider can omit but not forge,
// and omission is answered by asking a second one". `mostWork` is here and takes
// as many chains as it is given - nothing fetches yet, and until something does,
// a client is only as sure as the chain it was handed.
import {
  acceptAdvert, mostWork, chainWork, blockHashOf, BITCOIN_MAINNET_GENESIS, TESTNET4_ANCHOR, REGTEST_GENESIS,
} from '../../arena-protocol/src/chain.js';
import { NETWORK_ID_TESTNET4, NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { networkOf } from '../../arena-protocol/src/constants.js';
import { agreedChain, keepAgreedChain, agreedChainKey, answeredProvider, isBuiltIn } from './headers.js';
import { askForBond } from './bond.js';

const BONDS_KEPT = new WeakMap();   // proof headers -> (bond providers -> a bond that held), see discover
import { advertId } from '../../arena-protocol/src/advert.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { acceptAncestorEndpoint } from '../../arena-protocol/src/ancestor-endpoint.js';
import { readAdvertUpdate } from '../../arena-protocol/src/advert-update.js';
import { provesTransaction } from '../../arena-protocol/src/chain.js';
// kanban #3124
import { localHostName } from './node-discovery.js';

/**
 * Is this a socket address at all?
 *
 * Section 25.1: "Then connect `wss://` to the `endpoint` from the verified
 * advertisement." The endpoint is a string a bonded operator committed to on
 * chain, which makes it THEIRS - it does not make it a URL. Without this the
 * client would take whatever was committed and hand it to `WebSocket` after a
 * blind `replace(/^ws/, 'http')`, so a body carrying `http://...`, a bare
 * host, or something that is not an address at all would become the base a
 * round is played on.
 *
 * `ws://` is allowed for loopback only, because a test node on this machine
 * has no certificate and refusing it would mean the tests could not drive the
 * real door. Nothing else: a plaintext socket to another host is exactly the
 * one thing a committed endpoint must not be able to ask a player for.
 */
const LOOPBACK = /^ws:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/;
// THE ROUND DOOR TAKES NO MORE THAN THE NODE LIST (kanban #3124, #3125; wf1489 refute of #3108): node-discovery's nodeEndpointRefusal kept a
// LAN/loopback/query endpoint out of the page's node list, but Client.at plays the round on the proven committee node's raw advert
// endpoint, and this took any wss://host/any/path?query and ws://127.0.0.1:<port>/<anything>?<query> - a bond committing
// 'wss://192.168.1.1/admin/cgi?x=' made every player's browser send <that>/round/... to its own LAN, the query swallowing the door. Now the
// same shape as the node list (an origin with at most one path segment, no query, fragment or user info), and never a loopback / private /
// local-only host (localHostName) - unless `localOk` is true (the page passes it to Client.at only when it is itself served from a local
// host: a devnet; no file here reads the page). ws:// stays loopback only: taken when `localOk` is true, and when it is not given at all
// (the tests and tools in Node that drive a node on this machine); `localOk: false` (a page on a public host) refuses it too.
export function isSocketAddress(endpoint, { localOk } = {}) {
  if (typeof endpoint !== 'string') return false;
  if (!/^wss?:\/\/[^/?#\s]+(\/|$)/.test(endpoint)) return false;
  let u; try { u = new URL(endpoint); } catch { return false; }
  if (u.username || u.password || u.search || u.hash || endpoint.includes('?') || endpoint.includes('#')) return false;
  if (u.pathname.replace(/\/+$/, '').split('/').filter(Boolean).length > 1) return false;
  if (u.protocol === 'ws:') return LOOPBACK.test(endpoint) && localOk !== false;
  return localOk === true || !localHostName(u.hostname);
}

/**
 * The endpoint, or the reason there is not one.
 *
 * The proof is tried against every header of the best chain rather than
 * against a header named by the caller: being handed a header is not being
 * handed a block, and a header that is not in the chain the client accepted is
 * one somebody made up. The transaction has to be in a block that is in the
 * chain, not merely in something 80 bytes long.
 *
 * AND THE NODE HAS TO BE ONE OF THIS ROUND'S. Section 25.1 is four steps, and
 * step 3 - "which are on the committee?" - is computed rather than fetched, so
 * the answer is already in the round's own contract. Step 4 is "where do I
 * reach THEM". Proving an advertisement without reading step 3's answer proves
 * only that somebody, somewhere, posted a bond: a page could hand over a real,
 * bonded, header-proven node with no standing in this round and the client
 * would open the round there and publish its whole section 11 transcript to a
 * stranger before the first receipt refused. A committee is therefore
 * REQUIRED, not optional - an absent one is a refusal, because the version of
 * this that takes an empty list and shrugs is the version that ships.
 */
export function reach({
  chain, chains, transaction, signedAdvert, branch, position, committee, bond, network, update, reaffirm, localOk,
}) {
  if (!committee || !committee.length)
    return { ok: false, why: 'no committee to check the node against' };

  // A CHAIN THAT WAS ALREADY AGREED, or a list to weigh here. `chain` is what
  // `agreedChain` hands back after two independent providers were compared,
  // and it is the one a live client should be passing: weighing a single list
  // handed over by one party is arithmetic, not evidence. Both are re-checked
  // - every header must link and must have met the target it claims - so a
  // fabricated block cannot be the one a bond is proven into whichever door it
  // came through.
  let headers; let work; let from = null;
  if (chain) {
    const linked = chainWork(chain);
    if (!linked.ok) return { ok: false, why: `that is not a mined chain: ${linked.why}` };
    headers = chain; work = linked.work;
  } else {
    const best = mostWork(chains || []);
    if (!best) return { ok: false, why: 'no chain of headers to check against' };
    headers = best.headers; work = best.work; from = best.at;
  }

  let refusal = 'the transaction is not in any block of that chain';
  // A CARRIED BOND (§0A.9): an ancestor bond with its re-affirmation and its advertisement update, all three
  // proved into this chain; the three signatures by the bond's key are listed for Client.at to verify (`checks`)
  if (update || reaffirm) {
    const carried = acceptAncestorEndpoint({ chain: headers, transaction, branch, position, update, reaffirm });
    if (carried.ok) {
      if (!committee.some((n) => toHex(n) === toHex(carried.nodePubkey)))
        return { ok: false, why: `the advertisement is for ${toHex(carried.nodePubkey)}, which is not on this round's committee` };
      if (!isSocketAddress(carried.endpoint, { localOk }))
        return { ok: false, why: `the advertisement's endpoint ${JSON.stringify(carried.endpoint)} is not a secure socket address` };
      return { ok: true, endpoint: carried.endpoint, nodePubkey: carried.nodePubkey, signature: carried.signature,
        advertId: carried.advertId, txid: carried.txid, blockHash: blockHashOf(carried.header), work, from, checks: carried.checks };
    }
    refusal = carried.why;
  }
  for (const header of headers) {
    // The bond option travels with it: a page holding the network's
    // arbitration set and a curve can have the output key rebuilt, and one
    // that holds neither gets exactly what it got before.
    const seen = acceptAdvert({ transaction, signedAdvert, header, branch, position, bond, network });
    if (!seen.ok) {
      // A header that proves the transaction and then fails on the commitment
      // is a more specific answer than "not in this one", and it is the answer
      // that matters: the block is real and the endpoint was swapped anyway.
      if (seen.why !== 'the transaction is not in that block') refusal = seen.why;
      continue;
    }

    if (!committee.some((n) => toHex(n) === toHex(seen.nodePubkey))) {
      return {
        ok: false,
        why: `the advertisement is for ${toHex(seen.nodePubkey)}, `
          + "which is not on this round's committee",
      };
    }
    // THE NEWEST ADVERTISEMENT DECIDES (spec 5A.2, kanban #5538): "the census reads, for each unspent bond, the newest valid update
    // confirmed at or below census_height, else the advertisement the bond committed to at creation". The door read an update only
    // for a carried ancestor bond, so a native bond's seat that moved by update was dialled at its first endpoint (devnet 2026-12-18:
    // seats moved from ws:// to their wss fronts; every Next Block session refused "an http:// node from an https:// page"). The update
    // the seat hands beside its bond counts when it is proved into this chain no earlier than the bond, for this bond's outpoint, by
    // this bond's key; its signature and advertisement id go on to Client.at, which verifies them before anything is sent.
    let now = { endpoint: seen.endpoint, signature: seen.signature, advertId: advertId(seen.advert) };
    if (update && update.transaction) {
      const u = updateOfNativeBond({ headers, bondHeader: header, update, txid: seen.txid, vout: seen.advert.bondVout, nodePubkey: seen.nodePubkey, network });
      if (u) now = { endpoint: u.advert.endpoint, signature: u.signature, advertId: u.advertId };
    }
    if (!isSocketAddress(now.endpoint, { localOk })) {
      return {
        ok: false,
        why: `the advertisement's endpoint ${JSON.stringify(now.endpoint)} `
          + 'is not a secure socket address',
      };
    }

    return {
      ok: true,
      endpoint: now.endpoint,
      nodePubkey: seen.nodePubkey,
      signature: now.signature,
      advertId: now.advertId,
      txid: seen.txid,
      blockHash: blockHashOf(header),
      work,
      from,
    };
  }
  return { ok: false, why: refusal };
}

// kanban #5538: a native bond's advertisement update, or null - read, proved into `headers` at or after the bond's block, naming the
// bond's outpoint and signed (by its body) with the bond's key; the signature itself is verified by Client.at
function updateOfNativeBond({ headers, bondHeader, update, txid, vout, nodePubkey, network }) {
  const read = readAdvertUpdate(update.transaction, network ? { network } : {});
  if (!read.ok) return null;
  const at = headers.findIndex((h) => provesTransaction(h, read.txid, update.branch || [], update.position | 0));
  if (at < 0 || at < headers.indexOf(bondHeader)) return null;
  if (toHex(read.bondTxid) !== toHex(txid) || read.bondVout !== vout) return null;
  if (toHex(read.nodePubkey) !== toHex(nodePubkey)) return null;
  return read;
}

/**
 * The base URL a client talks to, from a proven advertisement only.
 *
 * Throws rather than answering, because there is no degraded mode here: a
 * client that could not prove where to go has nothing to fall back to that
 * would not be the page's word again.
 *
 * THIS DOES NOT CHECK THE SIGNATURE - it cannot, because verifying is
 * asynchronous in a browser and this answer is wanted synchronously, and
 * because a curve does not belong in this package. It is a gate, not the door:
 * `Client.at` is the door, it is asynchronous, and nothing is sent to the node
 * until the signature has verified there.
 */
export function endpointFor(discovery) {
  const seen = reach(discovery);
  if (!seen.ok) throw new Error(`no proven endpoint: ${seen.why}`);
  // 25.1 connects `wss://` to the endpoint; the client's own base is the HTTP
  // origin of the same node, and `connect()` turns it back into a socket.
  return seen.endpoint.replace(/^ws/, 'http');
}

/**
 * THE WHOLE OF STEP 4, FROM PROVIDERS RATHER THAN FROM A PAGE.
 *
 * Everything above this was a library nothing used. `reach` verified whatever
 * chain it was handed, which proves that a chain and a proof agree with each
 * other and NOTHING about Bitcoin: a page that wrote both wrote a consistent
 * pair. Section 25.1 is normative about what a CLIENT does, so until the door
 * asks providers itself, the chain source is not the client's chain source.
 *
 * A PROVIDER IS A FUNCTION AND THE CLIENT SPEAKS BITCOIN'S OWN SHAPES:
 * 80-byte headers back to back, and a merkle proof as 32-byte hashes with an
 * index. No explorer's JSON is parsed in here and no host or path is written
 * here. Translating a real chain API into these functions is an adapter, it
 * belongs to whoever runs the page or the node, and it is deliberately not
 * part of this package - a client that spoke one explorer's schema would have
 * adopted a second protocol without saying so.
 *
 * `anchor` is an argument for the same reason: which block a deployment
 * anchors on is a constant somebody must choose, and choosing it here would
 * settle it by accident.
 */
/** Two, and it is the whole property rather than a setting. */
export const PROVIDERS_NEEDED = 2;

/** How long the client waits on a provider before giving up on it. */
export const PROVIDER_WAIT_MS = 10000;

/**
 * THE BLOCK A CLIENT ANCHORS A ROUND'S CHAIN TO, by the round's own network id: the client's constants, never
 * a page's. Testnet4: block 154000; any other network: mainnet's genesis, as before.
 */
export function chainAnchorFor(networkId) {
  if (networkId instanceof Uint8Array && toHex(networkId) === toHex(NETWORK_ID_TESTNET4)) return TESTNET4_ANCHOR;
  return BITCOIN_MAINNET_GENESIS;
}
// THE CHAIN READ OF `discover`. FOR A PAGE (`pageRead`: join.js's list; kanban #7064) the nodes it was built with settle it, and what is agreed
// here is kept for the committee's read. THE OTHER BUILT-IN NODES ARE ASKED ONCE (kanban #8019, as committee.js readChain): the sources drawn can
// hold no built-in node that answers. When the read failed or was cut short, `moreHeaders(askedTags)` gives providers for the built-in ones not
// asked, asked together beside the drawn ones that are not built in; never a third turn. What a built-in node answered in the first read stays in
// `builtInSaid` and is weighed again without asking it; where its chain was not read whole, it is asked again
// ONLY A BUILT-IN NODE CONFIRMS A JOIN'S CHAIN, in the second read too: `builtInLeft` never says none is left, or two nodes this device merely
// kept could confirm a chain of their own while every built-in one is down
async function readAgreedChain(providers, options, { pageRead, moreHeaders }) {
  if (!pageRead) return agreedChain(providers, options);
  const builtInSaid = new Map();
  const first = await agreedChain(providers, { ...options, builtInSaid });
  if (first.ok && !first.short) return first;
  if (Array.isArray(options.anchor) && options.anchor.length > 1) return first;   // a regtest round's two anchors: no node of ours holds them
  const more = moreHeaders ? moreHeaders(providers.map((p) => p.tag)) : [];
  if (!more.length) return first;
  const said = [...builtInSaid].map(([tag, chain]) => (chain ? answeredProvider(chain, { tag }) : providers.find((p) => p.tag === tag)));
  const again = await agreedChain([...said, ...more, ...providers.filter((p) => !isBuiltIn(p.tag))], { ...options, builtInSaid, builtInLeft: 1 });
  if (again.ok && (!first.ok || again.headers.length > first.headers.length)) return again;
  return first.ok ? first : { ...first, why: `${first.why}; the other ${more.length} built-in nodes: ${again.why}` };
}

/**
 * EVERY BLOCK A ROUND'S CHAIN MAY HOLD AS ITS ANCHOR (kanban #3980): chainAnchorFor's one - and for a regtest round also regtest's genesis
 * (REGTEST_GENESIS, height 0 like mainnet's), so a page or a hosted client plays a round of a developer's own regtest devnet. Mainnet and
 * testnet4 rounds: their one anchor, as before.
 */
export function chainAnchorsFor(networkId) {
  const one = chainAnchorFor(networkId);
  return networkId instanceof Uint8Array && toHex(networkId) === toHex(NETWORK_ID_REGTEST) ? [one, REGTEST_GENESIS] : [one];
}

export async function discover({
  headers, bonds, anchor, committee, signedAdvert, ask, least, timeoutMs, proved, networkId, localOk, pageRead, moreHeaders,
}) {
  // THE RULES ARE THE CLIENT'S. THE PAGE SAYS WHERE TO ASK, AND NOTHING ELSE.
  //
  // Each of these was a caller's argument, which meant a page's argument, and
  // each one alone undoes the whole chain source:
  //
  //   least       set it to 1 and "several independent sources, most work
  //               wins" becomes one source, whose short chain and whose
  //               hidden block are the same bytes. Measured before this was
  //               refused: a page passing `least: 1` opened a round on a
  //               single provider it also supplied.
  //   timeoutMs   how long a client waits is the client's patience, not the
  //               page's. Zero refuses every honest provider; enormous hangs
  //               the run on one the page controls.
  //
  // `ask` is deliberately NOT here. It names the range of chain to fetch, and
  // a lie about it can only omit - which is what a second provider answers.
  // AND EVERY PROVIDER HAS TO SAY WHO IT IS.
  //
  // "Several independent SOURCES" is the rule, and a source is a server, not a
  // call. Two functions closing over one address are one source however they
  // are listed, and on this path the page writes the functions - so without a
  // declared tag the two-provider floor counted calls, which is weaker than
  // the words and is the same shape of hole as `least`: a rule that held in
  // the library and never fired at the door.
  //
  // A tag is a DECLARATION and not a proof. A page that puts two different
  // tags on one machine is believed, and cannot be caught from in here: two
  // honest providers on the same chain return the same bytes, so there is no
  // signal to read. What the tag buys is that the obvious case - one address
  // listed twice - is refused, and that a lie has to be written down as a lie
  // rather than being the default.
  for (const [what, list] of [['header', headers], ['bond', bonds]]) {
    const said = new Map();
    for (let i = 0; i < (list || []).length; i++) {
      const tag = list[i] && list[i].tag;
      if (typeof tag !== 'string' || !tag.length)
        return {
          ok: false,
          why: `${what} provider ${i} does not say which source it is: a `
            + 'provider must carry a tag, or two calls to one server count as two sources',
        };
      if (said.has(tag))
        return {
          ok: false,
          why: `${what} providers ${said.get(tag)} and ${i} are the same source, `
            + `${tag}: one server listed twice is not two`,
        };
      said.set(tag, i);
    }
  }

  for (const [name, value] of [['least', least], ['timeoutMs', timeoutMs]]) {
    if (value !== undefined)
      return {
        ok: false,
        why: `${name} is the client's own and may not be supplied: how many `
          + 'providers must agree, and how long to wait for them, are not '
          + 'settings for whoever handed over the providers',
      };
  }

  // THE ANCHOR IS THE CLIENT'S, AND A PAGE THAT OFFERS ONE IS REFUSED.
  //
  // This was the last hop where the whole chain source came apart. Weighing,
  // mining and the bond proof were all honest, and then the block everything
  // was anchored TO arrived from the page - so an attacker who supplied the
  // providers supplied the block he wanted to sit on, and his own little mined
  // world contained it by construction. An anchor somebody else chooses is not
  // an anchor; it is the same trust, one level down, wearing the word.
  //
  // Genesis is the one block that needs no decision from anybody: it is
  // mainnet's identity, it cannot go stale, and anyone can check it. Whether a
  // deployment later anchors on a nearer block to avoid carrying history is a
  // constant somebody must choose, and choosing it here would settle it by
  // accident.
  if (anchor !== undefined)
    return {
      ok: false,
      why: 'the anchor is the client\'s own and may not be supplied: a block '
        + 'chosen by whoever handed over the chain is not a block the client knows',
    };

  // A CHAIN THIS PAGE HAS ALREADY PROVED IS NOT PROVED AGAIN FOR THE NEXT ROUND (2026-09-18 16:45).
  //
  // Measured in two real browsers: on PLAY again both tabs joined the next round and neither got a client, because
  // this read wants both signer nodes inside PROVIDER_WAIT_MS and a starved tab took 8746 ms for 240 bytes - where
  // curl on the same host gets them in 0.52 s. The page then sat in a joined round with nothing publishing, and the
  // other tab was shown no truck at all for the whole round.
  //
  // Headers do not change behind us: a chain proved a minute ago is the same chain, and the round that follows is
  // played under it. So a caller may hand back what it proved, and only a page that has never proved one reads.
  // WHAT IS NOT REUSED IS THE BOND: it is checked against the chain every time, and a bond in a block the old proof
  // does not reach refuses here - which is the one case that falls back to a fresh read rather than failing.
  let chain = proved && proved.ok && Array.isArray(proved.headers) && proved.headers.length ? proved : null;
  // kanban #5373: what this door agrees is kept in headers.js for the round's committee (committee.js), and the page hands the chain
  // the client agreed there back here as `proved` (keptAgreedChain) - its bond is still proved into it, with a fresh read if it does not reach
  const netKey = agreedChainKey(networkId);
  let reusedChain = !!chain;
  if (!chain) {
    chain = await readAgreedChain(headers, {
      anchor: chainAnchorsFor(networkId), ask,
      least: PROVIDERS_NEEDED, timeoutMs: PROVIDER_WAIT_MS,
      keep: agreedChainKey(networkId),   // kanban #5378: a delta read when this client holds a chain it agreed
    }, { pageRead, moreHeaders });
    if (!chain.ok) return { ok: false, why: `no chain: ${chain.why}`, refused: chain.refused };
    keepAgreedChain(netKey, chain);
  }

  // A BOND ALREADY PROVEN INTO THIS SAME PROOF BY THESE SAME PROVIDERS IS NOT ASKED AGAIN (2026-10-02, the join's
  // 2-3 s): the page proves the chain and the bond at the PLAY click (warmTheSession) and the session hands back that very
  // proof - asked again it was 0.29 s of a funded paid join after the lock. Kept by the proof's headers and the providers
  // themselves (the objects, not their words), only an answer that held.
  const keptBonds = BONDS_KEPT.get(chain.headers);
  let bond = keptBonds && keptBonds.get(bonds);
  if (!bond) {
    bond = await askForBond(bonds, {
      chain: chain.headers, ask, timeoutMs: PROVIDER_WAIT_MS,
    });
    if (bond.ok && chain.headers && typeof chain.headers === 'object' && bonds && typeof bonds === 'object') {
      if (!BONDS_KEPT.has(chain.headers)) BONDS_KEPT.set(chain.headers, new WeakMap());
      BONDS_KEPT.get(chain.headers).set(bonds, bond);
    }
  }
  if (!bond.ok && reusedChain) {
    // THE KEPT PROOF DID NOT CARRY THIS ROUND'S BOND: read the chain afresh once and try again, rather than playing
    // under a chain that cannot reach it. IF THAT READ FAILS, the answer is still the BOND's own refusal: the kept
    // proof was good enough to be asked, and replacing the reason with "no chain" would name the wrong fault.
    const bondWhy = bond.why, bondRefused = bond.refused;
    reusedChain = false;
    const fresh = await readAgreedChain(headers, {
      anchor: chainAnchorsFor(networkId), ask,
      least: PROVIDERS_NEEDED, timeoutMs: PROVIDER_WAIT_MS,
      keep: agreedChainKey(networkId),   // kanban #5378: a delta read when this client holds a chain it agreed
    }, { pageRead, moreHeaders });
    if (!fresh.ok) return { ok: false, why: `no bond: ${bondWhy}`, refused: bondRefused };
    chain = fresh;
    keepAgreedChain(netKey, chain);
    bond = await askForBond(bonds, { chain: chain.headers, ask, timeoutMs: PROVIDER_WAIT_MS });
  }
  if (!bond.ok) return { ok: false, why: `no bond: ${bond.why}`, refused: bond.refused, clear: bond.clear };   // kanban #6656

  // THE ROUND'S NETWORK'S MARKER (2026-10-16 06:24Z on his phone: "Not joined ... no proven endpoint: that
  // transaction has no dust output to BOND_MARKER"): acceptAdvert looks for the regtest marker unless it is told the network, and
  // this door never told it - every seat bonded on testnet4 itself (bond template 2, 580d64fc) was refused at the player's PLAY
  const network = networkOf(networkId);
  const seen = reach({
    ...(network ? { network } : {}),
    chain: chain.headers,
    transaction: bond.transaction,
    branch: bond.branch,
    position: bond.position,
    signedAdvert,
    committee,
    update: bond.update || undefined,
    reaffirm: bond.reaffirm || undefined,
    localOk,   // kanban #3125
  });
  // kanban #6656: `bonds.none` (join.js): every seat of the committee said that it holds no bond, and the one named bond is no seat's of this round
  if (!seen.ok) return bonds && bonds.none === true ? { ...seen, clear: true } : seen;
  return {
    ...seen,
    work: chain.work,
    agreed: chain.agreed,
    fromChain: chain.from,
    fromBond: bond.from,
    // WHAT WAS PROVED, so the next round of this same page can be opened from it instead of reading the headers
    // again, and whether this call read or reused.
    chain,
    reusedChain,
  };
}
