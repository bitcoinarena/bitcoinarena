// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE COMMITTEE THIS CLIENT DEALS TO, BUILT BY THE CLIENT (spec 5A.6). It used to be asked of every node
// (`fetchSettlementSignerNodes`, GET /committee) and taken when they agreed - seats that agree can name anybody. Now:
//   1. the headers, agreed from the round's nodes' GET /headers (at least two sources, most work, from the network's
//      compiled-in anchor - directory.js chainAnchorFor);
//   2. the round's census as evidence from GET /census, every entry checked against those headers and the set against
//      the round's census_root (arena-protocol client-committee.js);
//   3. the beacon off the same headers, and the seat's own sortition.
// The nodes' /committee answers are still read, and only compared: a seat naming another set is named in the answer.
// Kept per census and committee time: every round of a series shares them, so a series' second join asks nothing new.
import { verifySeating, seatingLater, seatingStanding } from '../../arena-protocol/src/seating.js';
import { slotsForRole, drawsSignedOnly } from '../../arena-protocol/src/sortition.js';
import { committeeFromChain, evidenceAhead, absenceFromChain, censusKeyRecordFromEvidence, censusKeyRecordDueFromItem, evidenceNamesCensusKey, evidenceIsSigned } from '../../arena-protocol/src/client-committee.js';
import { dropsAbsent } from '../../arena-protocol/src/presence.js';
import { blockHashOf, TESTNET4_ANCHOR_HEIGHT } from '../../arena-protocol/src/chain.js';
import { networkOf, SUPPORTED_PROTOCOL_VERSIONS } from '../../arena-protocol/src/constants.js';
import { bondMinDefaultSats } from '../../arena-protocol/src/census-median.js';
import { versionInForce, writtenVersionRefusal } from '../../arena-protocol/src/version-in-force.js';   // kanban #4189
import { NETWORK_ID_TESTNET4, ARBITRATION_KEYS_TESTNET4, ARBITRATION_KEYS_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { genesisFor, committeesStand, censusKeyFirstHeight } from '../../arena-protocol/src/genesis.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { tableAnchorOf } from '../../arena-protocol/src/known-game.js';
import { setListingCensus } from '../../arena-protocol/src/game-registry.js';
import { seriesRoundIdOf } from '../../arena-protocol/src/contracts.js';
import { reseatDigest, reseatChecks, wordsSeatingProved, RESEATS_KEPT } from '../../arena-protocol/src/early-reseat.js';   // kanban #4455
import { receiptsNeeded } from '../../arena-protocol/src/threshold.js';
import { agreedChain, agreedChainKey, answeredProvider, httpProvider, builtInUnasked, headerSources, headerSourceKey, isBuiltIn, keepAgreedChain, keptAgreedChain, pageStore, STORED_WAIT_MS } from './headers.js';
import { fetchRound } from './join.js';
import { explorerAgrees } from './explorer-check.js';
import { explorerBaseFor } from './balance-view.js';
import { chainAnchorsFor } from './directory.js';
import { readWithOneRetry, READ_MS } from './reread.js';
import { noteAdverts } from './seat-identity.js';
import { peerAnswer, readableAsText, peerRows } from '../../arena-protocol/src/peer-answer.js';
import { bytesUpTo } from './reread.js';   // kanban #2740 reader, moved there for join.js fetchRound (kanban #3848)
// A SEAT'S ANSWER IS READ UP TO A BOUND (kanban #2740, #1489 r6-census-1): GET /census, /committee and /seating were read whole (json, arrayBuffer,
// text), bounded only by READ_MS - one seat streaming 64 MiB of whitespace made the tab hold all of it before the honest providers were asked
// (a phone's tab froze; the join never finished). Each is read chunk by chunk up to its cap, the stream cancelled past it (that seat refused).
const CENSUS_ANSWER_MAX = 4 * 1024 * 1024, COMMITTEE_ANSWER_MAX = 64 * 1024;
export const SEATING_ANSWER_MAX = 256 * 1024;
// the reader itself now lives in reread.js, shared with join.js fetchRound (kanban #3848)
// a test's stand-in answer with no stream and no arrayBuffer is read by its own json()/text()
// kanban #6739: every seat's answer is read through this one, its types checked
const jsonUpTo = async (r, max, onPart = null) => readableAsText(await (r.body === undefined && typeof r.arrayBuffer !== 'function' && typeof r.json === 'function' ? r.json() : JSON.parse(new TextDecoder().decode(await bytesUpTo(r, max, onPart)))));
const textUpTo = async (r, max) => (r.body === undefined && typeof r.arrayBuffer !== 'function' && typeof r.text === 'function' ? r.text() : new TextDecoder().decode(await bytesUpTo(r, max)));

/**
 * THE ARBITRATION SET AND BOND TERMS A BOND IS REBUILT WITH, per network: genesis' own (testnetShape: 5 of the 7 keys,
 * template-1 maturity 100). Read from genesis-ids.js rather than genesis.js, which the page's bundle does not carry;
 * client-committee.test.js holds them equal to genesisFor(network).
 */
export const BOND_TERMS = Object.freeze({
  testnet4: Object.freeze({ arbitrationKeys: ARBITRATION_KEYS_TESTNET4, arbitrationK: 5, bondMaturity: 100 }),
  regtest: Object.freeze({ arbitrationKeys: ARBITRATION_KEYS_REGTEST, arbitrationK: 5, bondMaturity: 100 }),
});

const CHAIN_KEPT_MS = 180000;
const STANDING_KEPT = new Map();  // network id -> { below, keys }: the keys read, and the census height they were read for
const CENSUS_KEY_SEATS_ASKED = 3;
export const COMPARE_GRACE_MS = 400;
/** How long a seat whose committee differs has to say it again (kanban #6928): a seat that lies and then stalls does not hold the join (#3870). */
export const RECOMMITTEE_MS = 1500;
/** How old the seats' answers asked beside headers and census may be when the draw is there (kanban #6928); older, they are asked again. */
export const EARLY_GOOD_MS = 1500;
const SEATING_ASK_MS = 6000;
/** Resolves once every promise settled, or `graceMs` after more than half did - whichever is first (kanban #625: no wait for the slowest seat). */
/**
 * DOES SEATING `a` REPLACE SEATING `b` (kanban #2564; the seats' rule, seating-agent.js `replaces`, #1681 / #1741): `a` leaves out at least one member of `b`, and
 * each node it seats that `b` did not ranks after every member of `b` in the round's draw (`drawn`, score order) - `b` less a withholding member, the next
 * reserves in. Never both ways round. Keys as bytes or hex.
 */
export function seatingReplaces(a, b, drawn) {
  const hx = (k) => (typeof k === 'string' ? k.toLowerCase() : toHex(k));
  const A = (a || []).map(hx), B = (b || []).map(hx), rank = new Map((drawn || []).map((k, i) => [hx(k), i]));
  const inA = new Set(A), inB = new Set(B);
  if (!B.some((k) => !inA.has(k)) || !A.every((k) => rank.has(k)) || !B.every((k) => rank.has(k))) return false;
  const last = Math.max(...B.map((k) => rank.get(k)));
  return A.filter((k) => !inB.has(k)).every((k) => rank.get(k) > last);
}

export function majorityThenGrace(promises, graceMs) {
  return new Promise((resolve) => {
    let done = 0, timer = null;
    const one = () => {
      done++;
      if (done === promises.length) { clearTimeout(timer); resolve(); }
      else if (!timer && done * 2 > promises.length) timer = setTimeout(resolve, graceMs);
    };
    if (!promises.length) resolve();
    for (const p of promises) Promise.resolve(p).then(one, one);
  });
}
const keptChains = new Map();     // network:explorer -> [{ at, chain, firstHeight }], newest last
const censusNetwork = new WeakMap();   // a checked census's entries -> its network (hex)
/** The tip of the newest chain this page agreed on (from two sources at least) in the network of a census it checked, or null. */
export function checkedTipFor(entries) {
  const net = entries && typeof entries === 'object' ? censusNetwork.get(entries) : null; let tip = null;
  if (net) for (const [key, list] of keptChains) if (key.startsWith(net + ':')) for (const k of list) tip = Math.max(tip ?? 0, k.firstHeight + k.chain.headers.length - 1);
  return tip;
}
const keptCensus = new Map();     // round's census root -> evidence
const keptTooOld = new Map();     // round's census root -> the nodes a seat left out for their protocol version
const seatedRoots = new Set();   // kanban #4252: census roots a checked seating certificate seated a round on (newestCheckedCensus prefers these)
const SEATING_ROLES_KEPT = ['game', 'settlement'];
const keptChecked = new Map();    // round's census root -> the census this client checked (entries), for the series' other rounds
const keptAbsence = new Map();    // a 22 round's census root -> the absent claim this client checked against it (kanban #727)

const baseOf = (u) => String(u).replace(/\/+$/, '');

/**
 * AN EARLY RESEAT OF A TABLE (kanban #4455, spec ruling #4455 comment 13599 (7)): a table whose claim key could not form is seated anew by the
 * seats - f+1 of its seated members signed STALLED, H and the excluded nodes follow from their words, the draw is on the census and the
 * block at H. Every seat answers GET /reseat?table= with the reseats it holds, each signed by it. The page takes a reseat when its words are
 * f+1 valid STALLED words of the seating it replaces (the certified seating this page checked, or one a certificate beside the words proves
 * against this page's own draw), its H and exclusions are those words', and threshold members of its new settlement seating signed it; a
 * later reseat of that seating likewise, link by link. The draw itself (a census at H) is the seats': a page holds none at H, and each
 * signing member drew it from its own chain. null: no reseat stands - the page's own seating stays.
 * `base` the certified settlement seating (keys), `drawn` this page's settlement draw (keys).
 */
const RESEAT_ANSWERS = new Map();   // table hex -> { at, answers }: the seats' GET /reseat answers, read again after RESEAT_KEEP_MS
const RESEAT_KEEP_MS = 15000;
export const forgetReseats = () => RESEAT_ANSWERS.clear();
// the seats' answers, one read shared by every caller while it is under way and for RESEAT_KEEP_MS after (kanban #5989: the committee starts it
// beside the seating read; what is done with an answer - every check below - is unchanged)
// NOT HELD FOR A DEAD SEAT (kanban #6928, measured 2026-12-23: one seat in a restart held every draw 6.0 s): a reseat stands only with the signatures of `need` members
// of its new seating, each handed by that member's own answer. So once every seat heard handed none and fewer than `need` are still out, the rest cannot make one
// stand, whatever they would say: the answer is the one all of them would give. A seat that handed one, or `need` still out: every seat is waited for, as before
// `again`: asked anew whatever is kept (an early answer without a reseat is asked again once the draw is there, kanban #6928)
function reseatAnswers({ anchorHex, nodes, fetcher, contract, now = Date.now(), again = false }) {
  let need = -1; try { need = receiptsNeeded(slotsForRole(contract, 'settlement')); } catch { /* slots no round has: every seat is waited for */ }
  const kept = RESEAT_ANSWERS.get(anchorHex), of = `${need} ${nodes.join()}`;
  if (!again && kept && now - kept.at < RESEAT_KEEP_MS && kept.of === of) return kept.answers;
  const heard = nodes.map(() => null);
  const reads = nodes.map(async (u) => {
    try {
      const r = await fetcher(`${baseOf(u)}/reseat?table=${anchorHex}`, { signal: AbortSignal.timeout(SEATING_ASK_MS) });
      if (!r.ok) return null;
      const j = JSON.parse(new TextDecoder().decode(await bytesUpTo(r, SEATING_ANSWER_MAX)));
      return j && Array.isArray(j.reseats) && typeof j.node === 'string' ? j : null;
    } catch { return null; }
  });
  const answers = new Promise((resolve) => {
    let out = reads.length, handed = false;
    if (!out) resolve([]);
    reads.forEach((p, i) => p.then((a) => {
      heard[i] = a; out--; if (a && a.reseats.length) handed = true;
      if (!out || (!handed && out < need)) resolve([...heard]);
    }));
  });
  RESEAT_ANSWERS.set(anchorHex, { at: now, of, answers });
  if (RESEAT_ANSWERS.size > 64) RESEAT_ANSWERS.delete(RESEAT_ANSWERS.keys().next().value);
  return answers;
}
export async function earlyReseatOf({ anchorHex, contract, nodes, fetcher = fetch, verify, base, drawn, now = Date.now() }) {
  if (!Array.isArray(base) || !base.length || !Array.isArray(nodes) || !nodes.length) return null;
  const answers = await reseatAnswers({ anchorHex, nodes, fetcher, contract, now });
  // each distinct reseat (by what its members sign) with every signature handed for it. kanban #4653: the digest does not cover the
  // STALLED words the checks read H and the exclusions from, so one seat ahead of the honest ones handing the signed reseat with its
  // words emptied must not shadow theirs - every distinct words list handed for a digest is kept and checked with the pooled signatures
  // (bounded: at most RESEATS_KEPT reseats per seat's answer, as before)
  const byDigest = new Map();
  for (const a of answers) {
    if (!a) continue;
    for (const r of a.reseats.slice(0, RESEATS_KEPT)) {
      let d, w; try { d = toHex(reseatDigest(r)); w = JSON.stringify(r.words ?? null); } catch { continue; }
      if (!byDigest.has(d)) byDigest.set(d, { copies: new Map(), sigs: [] });
      const e = byDigest.get(d);
      if (!e.copies.has(w)) e.copies.set(w, r);
      if (typeof r.sig === 'string') e.sigs.push({ node: String(a.node).toLowerCase(), sig: r.sig });
    }
  }
  if (!byDigest.size) return null;
  const candidates = [...byDigest.values()].flatMap(({ copies, sigs }) => [...copies.values()].map((r) => ({ r, sigs })));
  const slots = slotsForRole(contract, 'settlement');
  // THE NEWEST RESEAT THAT STANDS, AS THE SEATS TAKE IT (kanban #5209, live 2026-12-16 ~21:55Z, RPS table 9fb81bd6: two early reseats of the
  // one certified seating - H 166740 excluding two members, H 166752 excluding three others - eight seats answered the committee of the H 166752
  // one, six that of the H 166740 one; this page took the LOWEST H and refused every paid join, "8 seats name other seats"). The seats seat a
  // table's rounds by the newest reseat they hold (server.js seatedOfRound, early-reseat-seat latest(), ruling #4455 (5)); so does the page now:
  // every reseat is checked against the seating it replaces (the certified one for scope 0, the reseat at its scope for a later link), in H
  // order, and of those that stand the one of the highest H is taken.
  // TWO AT ONE H: the seats keep one (early-reseat-seat.js ranksBefore, kanban #5367) - scope 0 before a link, then the lower base - so the first
  // that stands at an H in that order is the one; the other is no seating of the table's, and nothing links on it. (An H or scope that is no whole
  // number is dropped before the sort: it stands nowhere, and it would leave the order to the seat that sent it.)
  const ranksBefore = (a, b) => (a.scope !== b.scope ? a.scope < b.scope : String(a.base) < String(b.base));
  const inOrder = candidates.filter(({ r }) => Number.isInteger(r.H) && Number.isInteger(r.scope))
    .sort((a, b) => a.r.H - b.r.H || (ranksBefore(a.r, b.r) ? -1 : ranksBefore(b.r, a.r) ? 1 : 0));
  const base0 = base.map((k) => toHex(k)).sort();
  const reach = new Map();   // H of a reseat that stands -> its settlement seating (sorted hex)
  let taken = null;
  for (const { r, sigs } of inOrder) {
    if (reach.has(r.H)) continue;
    let seatingOf;
    if (r.scope === 0) {
      seatingOf = base0;
      // the first link: the seating the words name may be one a certificate beside them proves (a check-in this page did not take)
      const wordsNodes = Array.isArray(r.words) && r.words[0] && Array.isArray(r.words[0].nodes) ? r.words[0].nodes : null;
      if (wordsNodes && wordsNodes.join() !== base0.join()
        && wordsSeatingProved(r.words, { anchor: anchorHex, seriesId: contract.seriesId, roundIndex: contract.roundIndex, nodesHex: wordsNodes, drawn, slots, verify })) seatingOf = wordsNodes;
    } else if (reach.has(r.scope)) seatingOf = reach.get(r.scope);
    else continue;
    const v = reseatChecks(r, { anchor: anchorHex, scope: r.scope, nodes: seatingOf, sigs, verify, slots });
    if (!v.ok) continue;
    reach.set(r.H, [...r.seated.settlement].sort());
    taken = r;
  }
  return taken;
}
// ONE SOURCE PER SEAT, as join.js counts its chain sources (sourceKey): the origin and the first path segment - testnet4's
// seats share one public host and are told apart by their path

/** The height of the network's anchor block: testnet4's compiled-in one, else Bitcoin's genesis. */
export const anchorHeightFor = (networkId) => (networkId instanceof Uint8Array && toHex(networkId) === toHex(NETWORK_ID_TESTNET4) ? TESTNET4_ANCHOR_HEIGHT : 0);

/**
 * THE AGREED CHAIN THE PAGE READS FOR A ROUND (kanban #4174, ruling #4395 1): headers from at least `least` of the seats as independent
 * sources (headers.js agreedChain), anchored, kept CHAIN_KEPT_MS like the committee's read. -> { ok, chain: { headers }, firstHeight } | { ok: false, why }
 */
export async function agreedChainFor(contract, nodes, { fetcher = fetch, least = 2, nowMs = Date.now(), anchorAt = null } = {}) {
  return chainFor(contract, nodes, { fetcher, least, nowMs, anchorAt });
}
async function chainFor(contract, nodes, { fetcher, least, nowMs, anchorAt, explorer = null }) {
  // ONE AGREED CHAIN FOR EVERY ROUND IT HOLDS (kanban #618, 2026-10-24: "Order submitted in 16.78 s"; measured on UI 363: 16.2 s of
  // a first order were this read, done again for every round - the lobby's round and the order's, same census and beacon - because the
  // kept chain was keyed by the round's committee time): a chain read in the last CHAIN_KEPT_MS serves any round whose census height it
  // holds and whose beacon - the first block after committee_time (beacon.js) - is already in it; else it is read again
  const key = `${toHex(contract.networkId)}:${explorer || ''}`;
  const serves = (k) => {
    if (!k || nowMs - k.at >= CHAIN_KEPT_MS) return false;
    const last = k.firstHeight + k.chain.headers.length - 1;
    if (Number(contract.censusHeight) < k.firstHeight || Number(contract.censusHeight) > last) return false;
    const timeOf = (h) => BigInt(new DataView(h.buffer, h.byteOffset + 68, 4).getUint32(0, true)) * 1000n;
    return k.chain.headers.some((h) => timeOf(h) > BigInt(contract.committeeTimeMs));
  };
  const had = (keptChains.get(key) || []).filter(serves).pop();
  if (had) return had;
  // AND THE CHAIN THIS CLIENT AGREED FOR ANOTHER PURPOSE (kanban #5373: the endpoint's proof, directory.js discover, read the same 1 MB
  // a moment before and a round's committee then read it again, in a busy tab, inside the page's 60 s wait): taken when it serves this
  // round, under the client's own anchors only
  if (!anchorAt && !explorer) {
    const other = keptAgreedChain(agreedChainKey(contract.networkId), { nowMs, maxAgeMs: CHAIN_KEPT_MS });
    const got = other && placed(other.chain, contract, null, other.at);
    if (got && serves(got)) return got;
  }
  // ONE READ AT A TIME PER CHAIN (kanban #3289, measured on the live page 2026-11-22 at 390x844: 16 GET /headers of 686 KB each, 11 MB, in one
  // RPS load - the games screen's federation check, the lobby's round and the warm-up each read the same chain at once, none kept yet): a
  // caller that finds a read of this chain under way waits for it and takes it if it serves its round; else it reads, as before
  const going = chainReads.get(key);
  if (going) { const got = await going.catch(() => null); if (got && got.ok && serves(got)) return got; }
  const read = readChain(contract, nodes, { fetcher, least, anchorAt, explorer, key, nowMs });
  chainReads.set(key, read);
  try { return await read; } finally { if (chainReads.get(key) === read) chainReads.delete(key); }
}
// an agreed chain placed at its heights by the anchor it holds -> { ok, at, chain, firstHeight } | null
function placed(chain, contract, anchorAt, at) {
  const held = anchorAt ? anchorAt.hash : chain.anchor;   // kanban #3980: the anchor the agreed chain holds (a regtest round has two)
  const i = held ? chain.headers.findIndex((h) => toHex(blockHashOf(h)) === toHex(held)) : -1;
  if (i < 0) return null;
  return { ok: true, at, chain, firstHeight: (anchorAt ? anchorAt.height : anchorHeightFor(contract.networkId)) - i, explorer: null };
}
/** kanban #4708: how many more turns of header sources readChain asks after the first four failed. */
export const HEADER_TURNS = 4;
const chainReads = new Map();     // network:explorer -> the chain read under way
async function readChain(contract, nodes, { fetcher, least, anchorAt, explorer, key, nowMs }) {
  const anchor = anchorAt ? anchorAt.hash : chainAnchorsFor(contract.networkId);
  // A FEW SEATS, NOT EVERY ONE (headers.js headerSources): two must agree, two may be slow
  const withKnown = !(Array.isArray(anchor) && anchor.length > 1);   // a regtest round's two anchors: no hint of ours holds them (kanban #7064)
  const picked = headerSources(nodes, { withKnown });
  // WHAT THE BUILT-IN NODES ANSWERED HOLDS FOR THE WHOLE READ (kanban #7064; headers.js fills it): source -> its chain, or null where only some of its
  // headers were seen. One that failed or was silent is not in it
  const builtInSaid = new Map();
  const sourceOf = (u) => headerSourceKey(u) || String(u);
  // `called`: the sources a request really went to. A KEPT NODE DECIDES ONLY WHEN EVERY BUILT-IN ONE WAS ASKED AND FAILED (kanban #7064)
  const called = new Set(), left = () => (withKnown ? builtInUnasked(nodes, called).length : 0);
  const provider = (u) => {
    const tag = sourceOf(u), p = httpProvider(baseOf(u) + '/headers', { tag, fetcher });
    return Object.assign((...a) => { called.add(tag); return p(...a); }, p);
  };
  const providers = picked.map(provider);
  // kanban #5378: with a chain this client agreed before (kept per network), each seat is asked only for the headers past it
  const keep = anchorAt ? undefined : agreedChainKey(contract.networkId);
  // a later turn: a built-in node's chain is weighed again beside `some`, without asking it again: a kept node's word never counts against it. Where its
  // chain was not read whole, it is asked again (kanban #7064)
  const turnOf = (some, builtInLeft) => {
    const inSome = new Set(some.map(sourceOf));
    const before = [...builtInSaid].filter(([tag]) => !inSome.has(tag)).map(([tag, headers]) => (headers ? answeredProvider(headers, { tag }) : provider(tag)));
    const more = [...before, ...some.map(provider)];
    return agreedChain(more, { least: Math.min(least, more.length), anchor, keep, builtInSaid, builtInLeft });
  };
  const askedKeys = new Set(picked.map(sourceOf)), unasked = withKnown ? builtInUnasked(nodes, askedKeys) : [];
  let chain = await agreedChain(providers, { least: Math.min(least, providers.length), anchor, keep, builtInSaid, builtInLeft: unasked.length });
  // THE OTHER BUILT-IN NODES NEXT, ALL AT ONCE (kanban #7064), when the ones drawn settled nothing or hold less than others showed: dead ones cost one
  // wait together. Beside them the others of the first draw again, so that one built-in node that answers, or a kept one when none does, is not alone
  if (unasked.length && (!chain.ok || chain.short)) {
    const again = await turnOf([...unasked, ...picked.filter((u) => !isBuiltIn(u))], 0);
    if (again.ok ? !chain.ok || again.headers.length > chain.headers.length : false) chain = again;
    else if (!chain.ok) chain = { ...chain, why: `${chain.why}; the other ${unasked.length} built-in nodes: ${again.why}` };
    for (const u of unasked) askedKeys.add(sourceOf(u));
  }
  // AND THE OTHER SEATS WHEN TOO FEW OF THOSE ANSWERED (playtest 2026-10-24 21:08Z: "no agreed headers: only 1 of 4 providers gave a
  // chain" - two of the four picked were second-host seats answering /headers in 4-15 s right after a restart, while 12 others answered in
  // 0.2 s): every seat not asked yet is asked, the same two needed to agree
  // IN TURNS OF FOUR, NOT ALL AT ONCE (kanban #4708, live 2026-12-12: "the other 41 seat(s): only 1 of 41" - 41 reads of ~1 MB each started
  // together through one browser, and every one was aborted at its 10 s): the next few, then the next, until two agree or HEADER_TURNS are used
  if (!chain.ok) {
    const rest = headerSources(nodes, { n: 64, withKnown }).filter((u) => !askedKeys.has(sourceOf(u)));
    const turn = Math.max(2, picked.length || 4);
    for (let i = 0, k = 0; !chain.ok && i < rest.length && k < HEADER_TURNS; i += turn, k++) {
      const some = rest.slice(i, i + turn);
      const again = await turnOf(some, left());
      chain = again.ok ? again : { ...chain, why: `${chain.why}; seats ${i + 1}-${i + some.length} of the other ${rest.length}: ${again.why}` };
    }
  }
  if (!chain.ok) return { ok: false, why: `no agreed headers: ${chain.why}` };
  const place = placed(chain, contract, anchorAt, nowMs);
  if (!place) return { ok: false, why: 'the agreed headers do not hold the anchor' };
  if (!anchorAt) keepAgreedChain(agreedChainKey(contract.networkId), chain, nowMs);   // kanban #5373: for the endpoint's proof too
  const firstHeight = place.firstHeight;
  // A PARTY OUTSIDE THE NETWORK (§5A.4): with an explorer named, the agreed chain's block at the CENSUS HEIGHT must be the
  // explorer's - another block refuses the round by name. The TIP is asked too and only said: testnet4 reorganises 11-14 blocks deep,
  // so a tip that differs can be either side's lag. An explorer that cannot be asked is said, never taken as agreement.
  let explorerSaid = null;
  if (explorer) {
    const at = (height) => (height >= firstHeight && height < firstHeight + chain.headers.length ? [{ height, hash: blockHashOf(chain.headers[height - firstHeight]) }] : []);
    // both at once (kanban #6928: one after the other stood between the headers and everything behind them). The tip only says something: it is not waited for past the census's answer
    const tipP = explorerAgrees({ base: explorer, points: at(firstHeight + chain.headers.length - 1), fetcher });
    const census = await explorerAgrees({ base: explorer, points: at(Number(contract.censusHeight)), fetcher });
    if (census.mismatch) return { ok: false, why: `the census does not stand outside the network: ${census.why}`, explorer: { census } };
    let late; const tip = await Promise.race([tipP, new Promise((ok) => { late = setTimeout(() => ok({ ok: false, unreachable: true, checked: 0, why: 'the explorer had not named the newest block yet' }), COMPARE_GRACE_MS); })]).finally(() => clearTimeout(late));
    explorerSaid = { census, tip };
  }
  const got = { ok: true, at: nowMs, chain, firstHeight, explorer: explorerSaid };
  keptChains.set(key, [...(keptChains.get(key) || []).filter((k) => nowMs - k.at < CHAIN_KEPT_MS).slice(-3), got]);
  return got;
}

/** How many independent providers a bond list must come from before the client pays (§25.1 RULED 2026-11-07, kanban #1312/#1333). */
export const CENSUS_PROVIDERS_TO_LOCK = 2;
/**
 * THE BOND LIST FROM TWO PROVIDERS, AS THEIR UNION (§25.1 RULED 2026-11-07, kanban #1312/#1333): "Omission is the attack, so the second source is
 * normative: a client that pays takes bond lists from at least two independent providers and uses the union ... A list that one provider serves
 * alone is enough to look, not to lock." Each provider is a distinct node (its endpoint root); the entries are joined by bond outpoint, so a bond
 * one of them left out is back in the union - and a union that no longer matches the round's census_root is then refused by the root check.
 * One provider alone answers { ok: false, lookOnly: true }. Not yet here: §25.1's completeness from BIP158 filters since a census checkpoint
 * (no filter source in the browser yet).
 */
export async function evidenceFor(roundIdHex, contract, nodes, { fetcher, skip = new Set(), providers = CENSUS_PROVIDERS_TO_LOCK, have = [], stored = true, hedgeMs = CENSUS_HEDGE_MS, random = Math.random, verify = null }) {
  const key = toHex(contract.censusRoot);
  if (keptCensus.has(key) && !skip.size) return { ok: true, entries: keptCensus.get(key), from: 'kept' };
  // ONE READ OF A CENSUS AT A TIME (kanban #3289, measured on the live page: 56 GET /census in one load, every seat asked by each of four
  // callers at the same moment): with nothing skipped, a caller that finds a read of the same census root under way takes its answer
  // when it stands (`providers` distinct seats); else it reads, as before
  if (!skip.size && providers === CENSUS_PROVIDERS_TO_LOCK) {
    const going = censusReads.get(key);
    if (going) { const got = await going.catch(() => null); if (got && got.ok) return got; }
    // the copy kept from an earlier visit first: the caller hashes it against the round's root as it does a seat's (kanban #5990)
    const read = (async () => (stored && await storedCensus(key)) || readEvidence(roundIdHex, contract, nodes, { fetcher, skip, providers, key, hedgeMs, random, verify }))();
    censusReads.set(key, read);
    try { return await read; } finally { if (censusReads.get(key) === read) censusReads.delete(key); }
  }
  return readEvidence(roundIdHex, contract, nodes, { fetcher, skip, providers, key, have, hedgeMs, random, verify });
}
/** after this silence of a seat (no answer, no further byte) the next one is asked beside it; doubled after each such silence */
export const CENSUS_HEDGE_MS = 800;
// THE CENSUS KEPT BETWEEN VISITS, BY ITS ROOT (kanban #5990, #6017: 1.1-1.6 MB read again on every load). Only a list this client checked is written, and a
// stored one is checked against the round's root like a seat's on every use; one that does not hash to it is thrown out and read anew. CENSUS_STORED_MAX roots
export const CENSUS_STORED_MAX = 4;
const STORED_CENSUS = (root) => `arena.census.${root}`, STORED_INDEX = 'arena.census.index';
async function storedCensus(key) {
  const st = pageStore(); if (!st) return null;
  try {
    let late; const rec = await Promise.race([st.get(STORED_CENSUS(key)), new Promise((ok) => { late = setTimeout(() => ok(null), STORED_WAIT_MS); })]).finally(() => clearTimeout(late));   // a silent store holds nothing
    return rec && Array.isArray(rec.entries) && rec.entries.length ? { ok: true, entries: rec.entries, tooOld: Array.isArray(rec.tooOld) ? rec.tooOld : [], from: 'stored' } : null;
  } catch { return null; }
}
let censusWrites = Promise.resolve();   // one write at a time: the index is read and written back
function storeCensus(key, entries, tooOld) {
  const st = pageStore(); if (!st) return;
  censusWrites = censusWrites.then(async () => {
    const index = (await st.get(STORED_INDEX) || []).filter((k) => k !== key);
    index.push(key);
    while (index.length > CENSUS_STORED_MAX) await st.set(STORED_CENSUS(index.shift()), null);
    await st.set(STORED_CENSUS(key), { entries, tooOld });
    await st.set(STORED_INDEX, index);
  }).catch(() => { /* not kept: read again next visit */ });
}
const dropStoredCensus = (key) => { const st = pageStore(); if (st) censusWrites = censusWrites.then(() => st.set(STORED_CENSUS(key), null)).catch(() => {}); };
const censusReads = new Map();    // census root -> the read under way
async function readEvidence(roundIdHex, contract, nodes, { fetcher, skip, providers, key, have = [], hedgeMs, random, verify }) {
  // TWO SEATS ASKED, MORE ONLY ON SILENCE, A FAILURE OR A LIST THAT DOES NOT STAND (kanban #5990, #6017: every seat was asked at once, and the twelve lists
  // nobody used came down all the same). Still `providers` distinct seats, each list checked as before: only who is asked first and how much is downloaded
  // for nothing differ. A silent seat (no answer, no further byte) has the next one asked beside it after hedgeMs (kanban #3010: a slow seat never holds the
  // tap), a failed one at once; once enough lists are here the others are broken off - nobody needs them. `have`: lists that stand, from the read before
  const refused = [], got = [...have], roots = new Set(have.map((h) => String(baseOf(h.from)).toLowerCase()));
  const ask = async (u, signal, heard) => {
    const root = String(baseOf(u)).toLowerCase();
    try {
      const r = await readWithOneRetry(fetcher, `${baseOf(u)}/census?round=${roundIdHex}`, { signal });
      heard();
      if (!r.ok) { refused.push(`${u}: ${r.status}`); return; }
      const j = await jsonUpTo(r, CENSUS_ANSWER_MAX, heard);   // kanban #2740: bounded
      if (!j || !Array.isArray(j.entries)) { refused.push(`${u}: no entries`); return; }
      if (got.length >= providers || roots.has(root)) return;
      // the nodes this seat left out for their protocol version: shown, never counted
      // EACH ITEM'S SHAPE TOO (kanban #4145, audit #4138 q90-page-census-1): one seat's speaks 'x' (or {}) threw in approvalWords for every
      // paying lobby row of that census root and froze the lobby; speaks is a short list of small integers, else the item is dropped
      // ONLY WHAT EVERY TAKEN PROVIDER SAYS (kanban #4153, audit #4138 q90-page-census-2): the list of the last provider taken was kept,
      // so one seat alone put honest nodes on the paying line as left out; a seat that leaves the field out says nobody was left out
      const tooOld = (Array.isArray(j.tooOld) ? j.tooOld : []).slice(0, 64).filter((x) => x && /^[0-9a-f]{64}$/.test(String(x.node))
        && (x.speaks === undefined || (Array.isArray(x.speaks) && x.speaks.length <= 64 && x.speaks.every((v) => Number.isSafeInteger(v) && v >= 0 && v < 65536))))
        .map((x) => ({ node: String(x.node), speaks: Array.isArray(x.speaks) ? x.speaks.slice() : [] }));
      roots.add(root); got.push({ from: u, entries: peerRows(j.entries), tooOld });   // kanban #6629: an entry that is no object is none
    } catch (e) { refused.push(`${u}: ${e.message}`); }
  };
  let queue = []; const seen = new Set(roots);
  for (const u of nodes) {
    const root = String(baseOf(u)).toLowerCase();
    if (skip.has(u) || seen.has(root)) continue;
    seen.add(root); queue.push(u);
  }
  // not always the same two: in the order headers are asked (headers.js headerSources: drawn by chance, verified and public addresses first), the rest behind
  // Its order only: a list is checked against the round's census_root, so no built-in node takes a listed seat's place (kanban #7064)
  { const first = headerSources(queue, { n: queue.length, random, withKnown: false }); queue = [...first, ...queue.filter((u) => !first.includes(u))]; }
  await new Promise((resolve) => {
    const flights = new Set();   // the reads under way: { stop, timer, counted - whether it is still expected to hand its list in time }
    let silence = hedgeMs, over = false;
    const fill = () => {
      while (!over && got.length + [...flights].filter((f) => f.counted).length < providers && queue.length) launch(queue.shift());
      if (over || (got.length < providers && (flights.size || queue.length))) return;
      over = true;
      for (const f of flights) { clearTimeout(f.timer); clearTimeout(f.limit); f.stop.abort(); }
      resolve();
    };
    const launch = (u) => {
      const f = { stop: new AbortController(), timer: 0, limit: 0, counted: true };
      flights.add(f);
      const heard = () => {
        if (over) return;
        clearTimeout(f.timer); f.counted = true;
        f.timer = setTimeout(() => { f.counted = false; silence *= 2; fill(); }, silence);
      };
      heard();
      f.limit = setTimeout(() => f.stop.abort(new Error('signal timed out')), READ_MS);
      ask(u, f.stop.signal, heard).then(() => { clearTimeout(f.timer); clearTimeout(f.limit); flights.delete(f); fill(); });
    };
    fill();
  });
  if (!got.length) return { ok: false, why: `no node handed over the census: ${refused.join('; ')}` };
  if (got.length >= providers) {
    const byAll = got[0].tooOld.filter((x) => got.every((g) => g.tooOld.some((y) => y.node === x.node)));
    keptTooOld.set(key, byAll);
  }
  if (got.length < providers) return { ok: false, lookOnly: true, from: got[0].from, entries: got[0].entries, refused,
    why: `only ${got.length} provider handed over the census - a bond list one provider serves alone is enough to look, not to lock (${refused.join('; ') || 'no other answered'})` };
  return { ok: true, entries: unionOfEntries(got.map((g) => g.entries), verify), from: got.map((g) => g.from).join(' + '), fromNodes: got.map((g) => g.from), lists: got.map((g) => g.entries), answers: got, refused };
}
/**
 * Census entries from several providers, joined by bond; the first copy of each bond is kept. A seat's GET /census entry is the bond's evidence
 * ({ transaction, position, branch, update }), so a bond is its raw transaction there; an entry naming txid and vout is keyed by them (#1333:
 * keyed by txid:vout alone, the 18 live entries all became "undefined:undefined" - one entry, a root that never matched).
 */
// A BOND IS KEYED BY WHAT IT READS AS, NOT HOW IT IS SPELLED (kanban #1708, then on 1.9 #2160, #2228, #2301; ported to 2.0 with #2500): lower-casing was not enough - fromHex
// reads ' d', '+d' and 'd ' as 0x0d too, so a repeat spelled that way kept two copies, censusRootOf threw 'duplicate outpoint' and both
// providers were skipped, the honest one with the liar. The key is the transaction's txid (witness bytes do not change it), with the
// re-affirmation's for a carried bond - the client derives one entry from exactly that pair.
const txidKeyOf = (t) => {
  if (t === undefined || t === null) return '';
  try { return toHex(parseTransaction(t instanceof Uint8Array ? t : fromHex(String(t))).txid); }
  catch { return `raw:${typeof t === 'string' ? t.toLowerCase() : JSON.stringify(t)}`; }
};
// THE TRANSACTION FIRST (kanban #2500, #1489 a44-refute-48-s2): an entry carrying its transaction was keyed by the txid / vout fields the
// provider wrote beside it whenever it wrote them, so one seat repeating a bond with made-up txid / vout fields kept two copies in the
// union (1.9: past the own-list repeat check), the union threw 'duplicate outpoint' and the honest co-provider was skipped with it. An entry with a transaction is keyed
// by that transaction (what the client derives the bond from); provider-written txid / vout key only an entry that carries none.
// A RE-AFFIRMATION THAT READS AS NONE KEYS AS NONE (kanban #4193, audit #4138 q91-page-census-1): reaffirm { transaction: 0 } (or false, [])
// keyed 'raw:0' while the entry is read as a plain bond, so one seat's copy of an honest list differed in key only, the union held the bond
// twice, the root threw 'duplicate outpoint' and the honest co-provider was skipped with it. A re-affirmation that does not decode keys as ''
const reaffirmKeyOf = (r) => { if (!r || typeof r !== 'object') return ''; const k = txidKeyOf(r.transaction); return k.startsWith('raw:') ? '' : k; };
// A SIGNATURE IS NOT UNDER THE TXID, so the seats asked could agree to blank an honest node's and take it out of this page's draw. A bond that comes
// unsigned, or in copies that differ, is read from the explorer: a party outside the network, whose copy counts when it hashes to the same txid.
// EVERY ONE IN DOUBT, with no number to run into: whoever posts more outputs than are asked would hide one. In turns, and no further once a whole
// turn went unanswered; an explorer that does not answer is said and proves nothing, as for the headers (readChain).
const WITNESS_TURN = 32, WITNESS_MS = 8000;   // as long as explorerAgrees waits
const witnessKept = new Map();    // txid -> the transaction as the explorer has it
async function witnessesFrom(base, doubted, { fetcher }) {
  const shown = new Map();
  for (let i = 0; i < doubted.length; i += WITNESS_TURN) {
    const before = shown.size;
    await Promise.all(doubted.slice(i, i + WITNESS_TURN).map(async (key) => {
      try {
        if (!witnessKept.has(key)) {
          const r = await fetcher(`${base}/tx/${toHex(fromHex(key).reverse())}/hex`, { signal: AbortSignal.timeout(WITNESS_MS) });
          if (!r.ok) throw new Error(`answered ${r.status}`);
          const said = new TextDecoder().decode(await bytesUpTo(r, 1 << 20)).trim().toLowerCase();
          if (txidKeyOf(said) !== key) throw new Error('handed another transaction');
          witnessKept.set(key, said);
          if (witnessKept.size > 1024) witnessKept.delete(witnessKept.keys().next().value);
        }
        shown.set(key, witnessKept.get(key));
      } catch (err) { console.warn(`[arena] the explorer did not show bond ${key.slice(0, 16)}: ${err.message}`); }
    }));
    if (shown.size === before) break;
  }
  return shown;
}
const bondKeyOf = (e) => (e && e.transaction !== undefined
  ? `t:${txidKeyOf(e.transaction)}:${reaffirmKeyOf(e.reaffirm)}`
  : e && e.txid !== undefined && e.vout !== undefined
    ? `o:${Array.isArray(e.txid) || e.txid instanceof Uint8Array ? toHex(Uint8Array.from(e.txid)) : String(e.txid)}:${e.vout}`
    : `j:${JSON.stringify(e)}`);
// OF TWO COPIES THAT DIFFER, THE ONE ITS NODE SIGNED (`verify`: BIP-340): the draw leaves out an output its node did not sign, and a seat can blank the
// signature of a true bond without changing its txid - the first copy alone would let one seat take an honest node out of this page's draw
export function unionOfEntries(lists, verify = null) {
  const byBond = new Map();
  for (const list of lists) for (const e of list || []) {
    const k = bondKeyOf(e);
    const had = byBond.get(k);
    if (!byBond.has(k)) byBond.set(k, e);
    else if (verify && had && e && had.transaction !== e.transaction && !evidenceIsSigned(had, verify) && evidenceIsSigned(e, verify)) byBond.set(k, e);
  }
  return [...byBond.values()];
}
export { evidenceFor as censusEvidenceFor };

/**
 * THE CENSUS KEYS THAT STAND, AS THIS CLIENT CHECKS THEM (5A.3B, kanban #1048): "the records from a seat, each checked against its signatures and its anchor in the chain the client reads".
 * Asked of a few seats, since a seat can leave a key out and cannot make one up (client-committee.js censusKeyRecordFromEvidence): every anchor one of them hands is judged, in chain order,
 * each against the census it names. Only a census holding a template-3 bond comes here. A record that does not stand is left out and said, and the bond naming it then fails
 * as any other evidence does. `chain`: { headers, firstHeight }. Answers { ok, keys, refused }.
 */
export async function standingKeysFor({ contract, nodes, chain, bond, verify, genesis = null, fetcher = fetch }) {
  const network = networkOf(contract.networkId);
  // EVERY SEAT'S COPY IS KEPT (kanban #4544, audit d0-page-halt-1): seen kept only the first seat's copy of a transaction, so one seat listing an honest
  // anchor first - with a made-up height, or then failing its own census read - hid the honest seats' copies, the epoch's key was missing and every
  // template-3 bond on it failed. Each transaction keeps one copy per seat; each copy is judged at its own seat until one stands, and the height
  // that counts is the one the anchor is proven at in the agreed headers, not the one a seat wrote.
  const seen = new Map();          // transaction hex -> [{ item, from }], one per seat
  let doorFirst = null;
  const refused = [];
  await Promise.all(headerSources(nodes, { n: CENSUS_KEY_SEATS_ASKED, withKnown: false }).map(async (u) => {
    try {
      const r = await readWithOneRetry(fetcher, `${baseOf(u)}/census-key/records`);
      if (!r.ok) { refused.push(`${u}: ${r.status}`); return; }
      // BOUNDED, AS /census IS (kanban #4627, the door #2740 missed): a seat's padded answer was read whole by r.json() and every record in it acted on
      const j = await jsonUpTo(r, CENSUS_ANSWER_MAX);
      if (Number.isInteger(j && j.firstHeight)) doorFirst = j.firstHeight;
      for (const item of (j && Array.isArray(j.records) ? j.records : [])) {
        if (!item || typeof item.transaction !== 'string' || !item.transaction) continue;
        const copies = seen.get(item.transaction) || [];
        if (!copies.some((c) => c.from === u)) copies.push({ item, from: u });     // a seat's first copy of a transaction is its copy
        seen.set(item.transaction, copies);
      }
    } catch (e) { refused.push(`${u}: ${e.message}`); }
  }));
  // REGTEST ALONE TAKES A SEAT'S WORD FOR WHERE KEYS BEGIN: a harness names its own, and a network with a page has its height in this build
  const keyFirstHeight = network === 'regtest' ? doorFirst : censusKeyFirstHeight(network, genesis);
  if (keyFirstHeight === null || keyFirstHeight === undefined) return { ok: false, why: `${network} names no first census key height` };
  const keys = genesis && genesis.censusKey0 ? [{ epoch: 0, publicKey: genesis.censusKey0.publicKey, height: 0 }] : [];
  const taken = new Set(keys.map((k) => k.epoch));
  const num = (x) => (Number.isFinite(Number(x)) ? Number(x) : Infinity);
  const lowest = (copies) => copies.reduce((a, c) => Math.min(a, num(c.item.height)), Infinity);
  const lowestPos = (copies) => copies.reduce((a, c) => Math.min(a, num(c.item.position)), Infinity);
  // a transaction every copy of which places above this census is not read; one honest copy at or below it is enough to judge it
  let left = [...seen.values()].filter((copies) => lowest(copies) <= Number(contract.censusHeight))
    .sort((a, b) => lowest(a) - lowest(b) || lowestPos(a) - lowestPos(b));
  const censusAt = new Map();      // `${from}|${censusHeight}` -> entries or null: each door is read once
  let readFailed = false;
  // seat-written heights only order the reading: a record judged before the key it needs stands below it is judged again once a pass added a key
  for (let progress = true; progress && left.length;) {
    progress = false;
    const still = [];
    for (const copies of left) {
      let done = false;
      for (const { item, from } of copies) {
        // THE ANCHOR FIRST, THEN ITS CENSUS (kanban #4627, audit c0-page-census-2): each record a seat listed bought a serial census read (up to READ_MS
        // each) before its transaction was even parsed, so one seat listing 400 junk records held the join for hours. The record is proved into the agreed
        // headers and held to censusKeyRecordDue first; a record that fails costs no read, and the census read is the one its epoch names (one per seat
        // and epoch), not the height the seat wrote. The census answer is bounded as /census is.
        const pre = censusKeyRecordDueFromItem({ item, networkId: contract.networkId, network, keyFirstHeight, censusConfirmations: Number(contract.censusConfirmations ?? 0),
          headers: chain.headers, firstHeight: chain.firstHeight });
        if (!pre.ok) { refused.push(`${from}: ${pre.why}`); continue; }
        const door = `${from}|${pre.censusHeight}`;
        if (!censusAt.has(door)) {
          let evidence = null;
          try { const r = await readWithOneRetry(fetcher, `${baseOf(from)}/census-key/census?height=${pre.censusHeight}`); if (r.ok) { const e = (await jsonUpTo(r, CENSUS_ANSWER_MAX)).entries; if (Array.isArray(e)) evidence = e; } } catch { /* said below */ }
          censusAt.set(door, evidence);
        }
        const evidence = censusAt.get(door);
        if (!evidence) { readFailed = true; refused.push(`${from}: no census at ${pre.censusHeight}`); continue; }
        const got = censusKeyRecordFromEvidence({ item, evidence, networkId: contract.networkId, network, genesis, keyFirstHeight, censusConfirmations: Number(contract.censusConfirmations ?? 0),
          headers: chain.headers, firstHeight: chain.firstHeight, bond: { ...bond, standingKeys: keys }, verify });
        if (!got.ok) { refused.push(`${from}: ${got.why}`); continue; }
        done = true;
        if (got.key.height > Number(contract.censusHeight)) break;    // proven above this census: not a key of it
        if (taken.has(got.key.epoch)) break;       // the first valid record of an epoch stands
        taken.add(got.key.epoch);
        keys.push(got.key);
        progress = true;
        break;
      }
      if (!done) still.push(copies);
    }
    left = still;
  }
  // a record left unread because a seat's census read failed is not a settled answer: the caller does not keep this list for later rounds
  return { ok: true, keys, refused, partial: left.length > 0 && readFailed };
}

/** The absent claim of a 22 round's census root, checked here (client-committee.js absenceFromChain); no claim held anywhere: none. */
// ONE SEAT'S /absent ANSWER IS THAT SEAT'S (kanban #4642, audit wf20 d0-seat-client 2): the seats were asked one after another with no deadline and
// the first answer carrying `claims` was the claim - one seat answering a claim that cannot stand refused the round from any place in the list
// (the honest ones answer 404 where nobody is left out), and one that never answered held the join for ever. Now every seat is asked at once,
// each under ABSENT_ASK_MS and ABSENT_ANSWER_MAX; each distinct claim is checked on its own (its census reads bounded the same way), and the first
// that stands is taken. A claim that does not stand is named in `refused` and refuses the round only when every seat that answered at all
// answered a claim and none stood (no seat said "no claim"). A seat that could not be read leaves a claimless answer `partial` (not kept).
const ABSENT_ASK_MS = 8000, ABSENT_ANSWER_MAX = 4 * 1024 * 1024;
const within = (p, ms) => { let t; return Promise.race([p, new Promise((_, no) => { t = setTimeout(() => no(new Error(`no answer within ${ms} ms`)), ms); })]).finally(() => clearTimeout(t)); };
const absentJson = (fetcher, url) => within((async () => {
    const r = await readWithOneRetry(fetcher, url, { signal: AbortSignal.timeout(ABSENT_ASK_MS) });
    return r.ok ? { body: await jsonUpTo(r, ABSENT_ANSWER_MAX) } : { body: null };
  })(), ABSENT_ASK_MS);
/** Every seat asked for the claim of a census root: `heard` fills as they answer, `enough` is the wait below. It needs the root alone, so it may begin before the draw. */
function readAbsent(contract, nodes, fetcher) {
  const rootHex = toHex(contract.censusRoot);
  // NOT HELD FOR THE SLOWEST SEAT (kanban #5989: one dead seat cost every first round of a census ABSENT_ASK_MS): once more than half of the seats
  // ANSWERED (a failed read is no answer), the rest get COMPARE_GRACE_MS, as the seating and the committee reads. A seat not heard by then is
  // an unread one, as one that ran into the limit always was (`partial`, not kept) - and a refusal is never decided on part of the seats: see the end
  const heard = nodes.map(() => null);
  const reads = nodes.map(async (u, i) => { heard[i] = await absentJson(fetcher, `${baseOf(u)}/absent?root=${rootHex}`).catch(() => null); });
  const state = { heard, reads, left: reads.length };
  state.enough = new Promise((resolve) => {
    let timer = null, answered = 0;
    if (!state.left) resolve();
    reads.forEach((p, i) => p.then(() => {
      state.left--; if (heard[i]) answered++;
      if (!state.left) { clearTimeout(timer); resolve(); } else if (!timer && answered * 2 > nodes.length) timer = setTimeout(resolve, COMPARE_GRACE_MS);
    }));
  });
  return state;
}
/** The verdict of absenceFor, kept per census root once every seat has answered: now, or when the late ones have (kanban #4642, #7766). */
export async function keptAbsenceFor(contract, nodes, reads) {
  const rootHex = toHex(contract.censusRoot);
  const kept = keptAbsence.get(rootHex);
  if (kept) return kept;
  const { whole, ...verdict } = await absenceFor(contract, nodes, reads);
  if (verdict.ok && !verdict.partial) keptAbsence.set(rootHex, verdict);
  if (whole) whole.then((all) => { const { partial, ...full } = verdict; if (all && !keptAbsence.has(rootHex)) keptAbsence.set(rootHex, full); }).catch(() => {});
  return verdict;
}
async function absenceFor(contract, nodes, { fetcher, headers, firstHeight, entries, bond, verify, asked = readAbsent(contract, nodes, fetcher) }) {
  const readJson = (url) => absentJson(fetcher, url), { heard, reads } = asked;
  await asked.enough;
  const said = [...heard];
  const first = await judgeAbsence(said);
  // A LATE SEAT STILL COUNTS FOR WHAT IS KEPT (kanban #7766): `whole` - every seat unread so far has answered, and none with a claim that was not checked above
  if (first.ok && first.partial) {
    const claim = (s) => (s && s.body && Array.isArray(s.body.claims) ? JSON.stringify(s.body) : null);
    const checked = new Set(said.map(claim));
    return { ...first, whole: Promise.all(reads).then(() => heard.every((s, i) => said[i] !== null || (s !== null && (claim(s) === null || checked.has(claim(s)))))) };
  }
  if (first.ok || !asked.left) return first;
  // no claim heard so far stands and no seat said "no claim": every seat is waited for before the round is refused
  await Promise.all(reads);
  return judgeAbsence([...heard]);

  async function judgeAbsence(said) {
    const unread = said.some((s) => s === null);
    const noClaim = said.some((s) => s !== null && !(s.body && Array.isArray(s.body.claims)));
    const claims = [];    // distinct claims in the nodes' order: { claim, from }
    const seen = new Set();
    said.forEach((s, i) => {
      if (!s || !s.body || !Array.isArray(s.body.claims)) return;
      let k; try { k = JSON.stringify(s.body); } catch { return; }
      if (!seen.has(k)) { seen.add(k); claims.push({ claim: s.body, from: nodes[i] }); }
    });
    if (!claims.length) return { ok: true, absent: [], ...(unread ? { partial: true } : {}) };
    const refused = [];
    let last = null;
    for (const { claim, from } of claims) {
      const order = [from, ...nodes.filter((x) => x !== from)];
      const evidence = new Map();
      await Promise.all(Object.keys(claim.contracts || {}).slice(0, 64).map(async (rid) => {
        for (const u of order) {
          try { const j = (await readJson(`${baseOf(u)}/census?round=${rid}`)).body; if (j && Array.isArray(j.entries)) { evidence.set(rid, j.entries); return; } } catch { /* the next */ }
        }
      }));
      let r;
      try { r = absenceFromChain({ contract, claim, evidenceOf: (rid) => evidence.get(rid) || [], headers, firstHeight, bond, verify, entries }); }
      catch (e) { r = { ok: false, why: `its claim cannot be checked: ${e && e.message ? e.message : String(e)}` }; }
      if (r.ok) return { ...r, from, refused };
      refused.push({ node: from, why: `its absent claim: ${r.why}` });
      last = { ...r, from };
    }
    // no claim stood: a seat that said it holds none is believed over the seats whose claims fail; with none such the round is refused
    if (noClaim) return { ok: true, absent: [], refused, ...(unread ? { partial: true } : {}) };
    return { ...last, refused };
  }
}

/**
 * THIS ROUND'S COMMITTEES, AS THIS CLIENT DERIVES THEM. `curve`: the page's (ARENA_CURVE: bondTweakPoint, bondCombine, verify).
 * Answers { ok, committees: { game, settlement }, beacon, census, headers: { from, agreed, firstHeight, count }, seats: [{ node,
 * agrees, why }] } or { ok: false, why }. `compare: false` skips asking the nodes' /committee.
 */
// `anchorAt` ({ hash, height }) is for a test's own chain only: a page never passes it, and takes the network's compiled-in one.
// A SEATING CERTIFICATE CHECKED ONCE (kanban #1391, the owner 2026-11-09 "Make sure it is everything fast"; profiled on live UI 604: 2.1 s of every minute of an
// RPS page went to verifySeating - every seat hands the same table certificate, for every round of the table): its answer kept under everything it was
// checked with - the certificate, the round, the role, the drawn keys, the slots
const SEATING_CHECKED = new Map(), SEATING_CHECKED_MAX = 5000;
const seatingChecked = (certHex, o) => {
  const k = [String(certHex), toHex(o.roundId), o.role, (o.drawn || []).map((x) => toHex(x.key || x)).join(','), JSON.stringify(o.slots)].join('|');
  let v = SEATING_CHECKED.get(k);
  if (!v) { v = verifySeating(fromHex(certHex), o); if (SEATING_CHECKED.size >= SEATING_CHECKED_MAX) SEATING_CHECKED.delete(SEATING_CHECKED.keys().next().value); SEATING_CHECKED.set(k, v); }
  return v;
};
// EACH ANSWER OF THE CURVE ONCE, WITHIN ONE DRAW (kanban #6993): kept under every byte it was asked with, so the work done while the line is awaited (evidenceAhead) is not done again in the check
// itself. What throws is kept nowhere. `combine` stays the page's own function: bond-script.js keeps its sums by it
function onceEach(curve) {
  const said = new Map(), keyOf = (name, args) => (args.every((x) => x instanceof Uint8Array) ? `${name}|${args.map(toHex).join('|')}` : null);
  const once = (name, fn, out = (x) => x) => (...args) => { const k = keyOf(name, args); if (k && said.has(k)) return out(said.get(k)); const v = fn(...args); if (k) said.set(k, v); return out(v); };
  return { verify: once('v', curve.verify), tweakPoint: once('t', curve.bondTweakPoint, (x) => (x && x.outputKey instanceof Uint8Array ? { ...x, outputKey: x.outputKey.slice() } : x)) };
}
/** THE PAGE'S VERSION FLOOR (kanban #4189): the refusal's words for a round (not of a series) below the version in force on its checked census, or null. */
export function joinVersionRefusal(contract, entries) {
  if (!contract || contract.seriesId instanceof Uint8Array || !Array.isArray(entries)) return null;
  const network = networkOf(contract.networkId);
  if (!network) return null;
  const w = versionInForce(entries, { network, versions: SUPPORTED_PROTOCOL_VERSIONS }).version;
  const why = writtenVersionRefusal({ written: contract.protocolVersion, inForce: w });
  return why ? `the round is refused: ${why}` : null;
}

export async function clientCommittee(roundIdHex, contract, nodes, { curve, fetcher = fetch, least = 2, compare = true, nowMs = Date.now(),
  roles = ['game', 'settlement'], anchorAt = null, explorer = null, genesis = null, early = false } = {}) {
  if (!Array.isArray(nodes) || !nodes.length) return { ok: false, why: 'no node to ask for the chain and the census' };
  if (!curve || typeof curve.bondTweakPoint !== 'function' || typeof curve.bondCombine !== 'function' || typeof curve.verify !== 'function')
    return { ok: false, why: 'this page brings no curve to rebuild the bonds with' };
  const network = networkOf(contract.networkId);
  // A CONTRACT BOUND TO ITS GENESIS (§5A.7 / §27A.62026-10-16: "the client refuses to join and names the
  // mismatched parameter, at join time"): where the network's genesis binds (mainnet; a binding test genesis passed as `genesis`), a
  // contract naming other committee slots, threshold or census confirmations is refused by that parameter's name, as the seat refuses
  // it at POST /round. testnet4's genesis does not bind (2026-10-14 ruling): its contracts keep their own values.
  const binds = committeesStand(contract, genesis || (network ? genesisFor(network) : null));
  if (!binds.ok) return { ok: false, why: `the round is refused: ${binds.why}`, genesisOff: binds.off };
  if (!network) return { ok: false, why: 'that round names a network this client has no genesis for' };
  const g = BOND_TERMS[network];
  if (!g) return { ok: false, why: `this client carries no bond terms for ${network}` };
  const t0 = Date.now();
  // THE SEATS' QUESTIONS BESIDE THE HEADERS AND THE CENSUS (kanban #6928, seven recorded page loads 2026-12-23: 0.5 to 1.2 s went by between the checked census and the
  // seats' last answer, waves of questions of which none needs an answer of the one before): the seating, the reseat and the seats' own committee need the contract alone
  // for their address. With `early` (the round a player tapped; a draw made ahead leaves him the line) they are asked now, else once the draw is there, all at once either
  // way, and judged in the order and by the checks of before. What was asked before the draw may be older than it (the critic, 12-23): a seating or a reseat nobody had yet
  // is asked for again, and so is all of it when the draw took longer than EARLY_GOOD_MS: an old seating and an old committee would agree with each other
  const roundId = Uint8Array.from(roundIdHex.match(/../g).map((h) => parseInt(h, 16)));
  // A TABLE'S ROUND IS SEATED BY ITS TABLE'S FIRST ROUND (pick (c)): that round's certificate, asked and checked as its own
  const anchor = tableAnchorOf(contract);
  const seatId = anchor ? anchor.anchorId : roundId;
  const seatHex = toHex(seatId);
  // EVERY SEAT ASKED AT ONCE, EACH WITHIN SEATING_ASK_MS (kanban #625, measured 2026-10-24 20:07Z: asked one after the other with no
  // limit, a restarting seat held an order's committee 20 s): read in the seats' order once more than half answered and the grace passed
  const readSeating = (role) => {
    const said = new Array(nodes.length).fill(null);
    const all = nodes.map(async (u, i) => {
      try { const r = await fetcher(`${baseOf(u)}/seating?round=${seatHex}&role=${role}${anchor ? `&at=${toHex(roundId)}` : ''}`, { signal: AbortSignal.timeout(SEATING_ASK_MS) }); said[i] = { status: r.status, ok: r.ok, body: await textUpTo(r, SEATING_ANSWER_MAX) }; }
      catch { said[i] = null; }
    });
    return { said, all, enough: majorityThenGrace(all, COMPARE_GRACE_MS) };
  };
  // one seat's committee of every role (kanban #5989: both roles at once), as it says it: { role: { keys } | { agrees: null, why } }
  const readCommittee = async (u) => Object.fromEntries(await Promise.all(roles.map(async (role) => {
    try {
      const r = await readWithOneRetry(fetcher, `${baseOf(u)}/committee?role=${role}&round=${roundIdHex}`);
      if (!r.ok) return [role, { agrees: null, why: `answered ${r.status}` }];
      const b = await bytesUpTo(r, COMMITTEE_ANSWER_MAX);   // kanban #2740: bounded
      const keys = []; for (let i = 0; i + 32 <= b.length; i += 32) keys.push(toHex(b.subarray(i, i + 32)));
      return [role, { keys: keys.sort() }];
    } catch (e) { return [role, { agrees: null, why: e.message }]; }
  })));
  const askSeats = (again = false) => {
    const heard = nodes.map(() => null);
    const committee = compare ? { heard, enough: majorityThenGrace(nodes.map(async (u, i) => { heard[i] = await readCommittee(u); }), COMPARE_GRACE_MS) } : null;
    const reseat = anchor && roles.includes('settlement') ? { answers: null } : null;
    if (reseat) reseatAnswers({ anchorHex: seatHex, nodes, fetcher, contract, again }).then((a) => { reseat.answers = a; }, () => {});
    return { seating: Object.fromEntries(roles.map((role) => [role, readSeating(role)])), committee, reseat };
  };
  // THE TERMS EVERY BOND HERE IS REBUILT WITH, AND THE KEYS A TEMPLATE-3 BOND MAY NAME: read only when this census holds such a bond, so a network with none asks nothing new
  const checked = onceEach(curve);
  const bondTerms = { arbitrationKeys: g.arbitrationKeys, arbitrationK: g.arbitrationK, bondMaturity: g.bondMaturity, tweakPoint: checked.tweakPoint, combine: curve.bondCombine };
  const chainP = chainFor(contract, nodes, { fetcher, least, nowMs, anchorAt, explorer }), evidenceP = evidenceFor(roundIdHex, contract, nodes, { fetcher, verify: curve.verify });   // the headers are asked first, as before
  const drawP = Promise.all([chainP, evidenceP]);
  // headers and census in hand already (another round of this census): the draw is there at once, and nothing is asked before it
  let drawn = false; drawP.then(() => { drawn = true; }, () => { drawn = true; });
  for (let i = 0; early && i < 16 && !drawn; i++) await null;
  const earlyAt = Date.now(); let asked = early && !drawn ? askSeats() : null;
  // THE CENSUS'S SIGNATURES WHILE THE HEADERS AND THE EXPLORER ARE AWAITED (kanban #6993; measured 2026-12-23: the check took 0.21 to 0.36 s behind them, and the thread stood idle before it): one entry a
  // turn, until the draw is there. Nothing is decided by it: committeeFromChain asks everything again, and finds the curve's answers for the very same bytes
  evidenceP.then(async (e) => {
    if (keptChecked.has(toHex(contract.censusRoot))) return;
    for (const item of ((e && e.entries) || []).slice(0, 4096)) { if (drawn) return; evidenceAhead(item, { contract, bond: bondTerms, verify: checked.verify }); await new Promise((r) => setTimeout(r, 0)); }
  }).catch(() => {});
  let [chain, evidence] = await drawP;
  if (!chain.ok) {
    // A CENSUS THAT DOES NOT STAND OUTSIDE THE NETWORK IS OBJECTED (§5A.4): handed to every seat, each checks it on its
    // own chain against the same explorer; upheld, the round takes no new entry there - so other clients refuse it too
    if (chain.explorer && chain.explorer.census && chain.explorer.census.mismatch && explorer) {
      chain.objected = await Promise.all(nodes.map(async (u) => {
        try { const r = await fetcher(`${baseOf(u)}/census-objection`, { method: 'POST', body: JSON.stringify({ round: roundIdHex, explorer }) }); return { node: u, upheld: r.ok }; }
        catch { return { node: u, upheld: false }; }
      }));
    }
    return chain;
  }
  const t1 = Date.now();
  const withKeys = async (evidenceNow) => {
    if (network !== 'regtest' && censusKeyFirstHeight(network, genesis) === null) return bondTerms;
    const name = toHex(contract.networkId), height = Number(contract.censusHeight);
    let kept = STANDING_KEPT.get(name);
    if (!kept || kept.below < height) {
      if (!evidenceNamesCensusKey(evidenceNow.entries)) return bondTerms;
      const read = await standingKeysFor({ contract, nodes, chain: { headers: chain.chain.headers, firstHeight: chain.firstHeight }, bond: bondTerms, verify: curve.verify, genesis, fetcher });
      if (!read.ok) return bondTerms;
      kept = { below: height, keys: read.keys };
      if (!read.partial) STANDING_KEPT.set(name, kept);    // kanban #4544: a list short only for a failed census read is used, not kept
    }
    return { ...bondTerms, standingKeys: kept.keys.filter((k) => k.height <= height) };
  };
  // A CENSUS THAT DOES NOT HASH TO THE CONTRACT'S ROOT NAMES ITS SEAT, AND THE NEXT SEAT IS ASKED (the spec's "The client computes the
  // committee itself": "A census entry missing from what a node sent shows as a root that does not match the contract's census_root,
  // and the client asks another source"measured 2026-10-16: one seat's census with an entry dropped refused the whole
  // round and named nobody)
  const censusRefused = []; const skip = new Set();
  let got, bondRead = bondTerms;
  const tryEntries = (entries, census) => {
    try {
      return committeeFromChain({ contract, roundId, headers: chain.chain.headers, firstHeight: chain.firstHeight, evidence: entries, roles,
        bond: bondRead, verify: checked.verify, census });
    } catch (e) { return { ok: false, why: `that census cannot be committed: ${e && e.message ? e.message : String(e)}` }; }
  };
  const refusedWhy = /^(the census the seats handed over hashes to |that census cannot be committed: )/;
  for (;;) {
    if (!evidence.ok) return { ...evidence, why: evidence.why + (censusRefused.length ? `; ${censusRefused.map((x) => `${x.node}: ${x.why}`).join('; ')}` : ''), censusRefused };
    bondRead = await withKeys(evidence);
    // A THROW WHILE CHECKING A PROVIDER'S EVIDENCE IS THAT PROVIDER'S FAULT (kanban #2532, as 1.9's #2160): a refusal by name, never a throw out of the join
    got = tryEntries(evidence.entries, skip.size ? null : keptChecked.get(toHex(contract.censusRoot)) || null);
    // A STORED COPY THAT DOES NOT HASH TO THE ROOT IS THROWN OUT AND THE SEATS ARE ASKED (kanban #5990)
    if (!got.ok && evidence.from === 'stored' && refusedWhy.test(String(got.why))) {
      dropStoredCensus(toHex(contract.censusRoot));
      evidence = await evidenceFor(roundIdHex, contract, nodes, { fetcher, skip, stored: false, verify: curve.verify });
      continue;
    }
    // A CENSUS THAT CANNOT BE COMMITTED IS A PROVIDER'S FAULT TOO (kanban #1708): a union with one outpoint twice (any encoding of one bond)
    // threw in censusRootOf, which is not a root mismatch, so the loop stopped and never asked the other seats - its providers are skipped
    if (got.ok || evidence.from === 'kept' || !refusedWhy.test(String(got.why))) break;
    censusRefused.push({ node: evidence.from, why: `its census ${String(got.why).replace(/^the census the seats handed over |^that census /, '')}` });
    // each provider of a union that did not hash to the root is skipped (#1333: skipping the joined "a + b" skipped nobody, and the same pair came back forever)
    // - BUT NOT AN HONEST ONE WITH THE LIAR (kanban #2532, #1489 a44-refute-48-s2): the union keeps the first copy of each bond, so one seat
    // listed first with a broken copy of a true bond (a wrong position or branch, the same txid) dropped the honest copy, and both providers
    // were skipped - on three seats the last one alone was look-only and the join refused. Each provider's own list is checked alone then:
    // when some stand and some do not, only those that do not are skipped (the next union pairs the others again); when none or all
    // stand alone, every provider of the union is skipped, as before.
    const providers = evidence.fromNodes || [evidence.from];
    let faulty = providers;
    if (providers.length > 1 && Array.isArray(evidence.lists) && evidence.lists.length === providers.length) {
      const alone = evidence.lists.map((entries) => tryEntries(entries, null));
      const bad = providers.filter((_, i) => !alone[i].ok);
      if (bad.length && bad.length < providers.length) faulty = bad;
    }
    for (const n of faulty) skip.add(n);
    // the lists that stand on their own are kept: only as many seats more are asked as are missing
    evidence = await evidenceFor(roundIdHex, contract, nodes, { fetcher, skip, verify: curve.verify, have: (evidence.answers || []).filter((x) => !skip.has(x.from)) });
  }
  if (!got.ok) return { ...got, censusRefused };
  if (evidence.from !== 'kept' && drawsSignedOnly(contract)) {
    const [first, ...others] = evidence.lists || [], written = (e) => String(e && e.transaction).toLowerCase(), same = new Set((first || []).map(written));
    // the largest first: an explorer that stops answering has then said the most of the draw's weight
    const unsigned = got.checkedCensus.entries.filter((e) => e.nodeSigned === false).sort((a, b) => (b.bondSats > a.bondSats ? 1 : b.bondSats < a.bondSats ? -1 : 0)).map((e) => toHex(e.txid));
    const doubted = [...new Set([...unsigned, ...others.flat().filter((e) => e && !same.has(written(e))).map((e) => txidKeyOf(e.transaction))])];
    let named = null; try { named = globalThis.ARENA_BROWSER_STORE().getItem('arena.explorer'); } catch { /* the default */ }
    const base = explorer || explorerBaseFor(network, named);
    if (doubted.length && base) {
      const shown = await witnessesFrom(base, doubted, { fetcher });
      const entries = evidence.entries.map((e) => { const t = shown.get(txidKeyOf(e.transaction)); return t ? { ...e, transaction: t } : e; });
      const again = tryEntries(entries, null);
      if (again.ok) {
        const was = new Set(unsigned), hidden = again.checkedCensus.entries.filter((e) => e.nodeSigned !== false && was.has(toHex(e.txid))).length;
        // seats that hid a signature are not believed about the bonds the explorer did not show, nor is a list of theirs kept from an earlier visit
        if (hidden && shown.size < doubted.length) { dropStoredCensus(toHex(contract.censusRoot)); return { ok: false, censusRefused, why: `the seats asked hid the signature of ${hidden} bond(s), and the explorer did not show every bond in doubt: no committee is derived from their list` }; }
        got = again; evidence = { ...evidence, entries };
      }
    }
  }
  // A ROUND WRITTEN BELOW THE VERSION IN FORCE AT ITS CENSUS HEIGHT IS NOT JOINED (kanban #4189, ruling #4393 2): the seats refuse it as a new
  // round by the same words; read off the census this page just checked. A series round is the seats' to judge (its run-out reads a census
  // 1,008 blocks earlier, which this page does not hold).
  { const why = joinVersionRefusal(contract, got.checkedCensus && got.checkedCensus.entries);
    if (why) return { ok: false, why, censusRefused }; }
  keptCensus.set(toHex(contract.censusRoot), evidence.entries);
  if (evidence.from === 'stored') keptTooOld.set(toHex(contract.censusRoot), evidence.tooOld);
  else if (evidence.from !== 'kept') storeCensus(toHex(contract.censusRoot), evidence.entries, keptTooOld.get(toHex(contract.censusRoot)) || []);
  keptChecked.set(toHex(contract.censusRoot), got.checkedCensus ? { ...got.checkedCensus, height: Number(contract.censusHeight), bondMin: typeof contract.bondMinSats === 'bigint' ? contract.bondMinSats : null,
    floor: (() => { try { return bondMinDefaultSats(networkOf(contract.networkId) || 'mainnet'); } catch { return null; } })() } : got.checkedCensus);   // kanban #4252
  if (got.checkedCensus && got.checkedCensus.entries) censusNetwork.set(got.checkedCensus.entries, toHex(contract.networkId));
  // (kanban #3730) the checked census's adverts name each key's own address: a seat's proof is believed there, not at a path relaying it
  try { noteAdverts(got.checkedCensus && got.checkedCensus.entries); } catch { /* nothing noted */ }
  const before = !!asked && Date.now() - earlyAt <= EARLY_GOOD_MS;   // what was asked early is still good
  if (!before) asked = askSeats(!!asked);
  // A 22 CENSUS LEAVES OUT A NODE ONLY WITH PROOF, AND THE CLIENT CHECKS IT TOO (§5A.3, kanban #727, the owner 2026-10-27): the claim held
  // for the root (GET /absent), each named seating drawn here from its round's contract and census evidence, every certificate checked
  // on that draw. A wrong proof refuses the round. No claim at any node: nothing named, nothing to check - an omission without a claim
  // is a root no honest seat serves.
  const checkAbsence = async () => {
    const rootHex = toHex(contract.censusRoot);
    let absence = keptAbsence.get(rootHex);
    if (!absence) {
      absence = await keptAbsenceFor(contract, nodes, { fetcher, headers: chain.chain.headers, firstHeight: chain.firstHeight, entries: got.checkedCensus ? got.checkedCensus.entries : [],
        bond: bondRead, verify: curve.verify });
      for (const x of absence.refused || []) censusRefused.push(x);
    }
    return absence;
  };
  // BESIDE THE SEATING, NOT BEFORE IT (kanban #5989): neither read needs the other's answer. Its verdict still comes first - a round whose claim
  // does not stand is refused before any seating is taken (below)
  const absenceP = dropsAbsent(contract) ? checkAbsence() : null;
  if (absenceP) absenceP.catch(() => {});
  // THE SEATING (§5A.7 reserve seats): each role's certificate, asked of the seats and checked against the draw
  // this client made itself - every seated node signed it, in score order, within the seats and at least the threshold. A
  // checked certificate's seated are the committee. `seating[role]`: { seated, from } checked; { missing } when a seat
  // speaks seating but none handed one that stands; null where no seat speaks seating at all (seats before).
  got.seating = {};
  // the seatings a standing certificate superseded, per role, as sorted keys (kanban #2537): a seat still naming one is behind, not lying
  const supersededOf = {};
  // ONE READ OF A ROLE'S SEATING. `every`: wait for every seat, not for a majority and the grace (kanban #3870: a read again of a role that had
  // a certificate waits only for those). `read`: the answers to judge - none given, the seats are asked now
  const askSeating = async (role, every = false, read = readSeating(role)) => {
    let spoke = false; const refused = [];
    // A CERTIFICATE OF ANOTHER ROUND (kanban #1389, the owner's playtest 2026-11-09 ~11:05Z, UI 594: the old test host's seats, on an older tree, seated each
    // round of an RPS table on its own and answered that round's certificate, where the table's first round seats it): no lie about this round's
    // seating, so it does not refuse the round when a checked certificate stands - it is said in the console; with none standing it still counts
    const other = [];
    let found = null;
    // HOW MANY SEATS HAND EACH CERTIFICATE THAT CHECKS (kanban #2595): `${index}|seated hex` -> { seated, from, index, n }
    const handed = new Map();
    if (every) await Promise.all(read.all); else await read.enough;
    const said = [...read.said];
    for (const [i, u] of nodes.entries()) {
      try {
        const r = said[i];
        if (!r) continue;
        const body = r.body;
        if (r.status === 404 && /no seating certificate/.test(body)) { spoke = true; continue; }
        if (!r.ok) continue;
        spoke = true;
        const answered = JSON.parse(body), cert = answered.cert;
        // AN INDEX IS ONLY A TABLE'S (kanban #2813, #1489 r22-census-1; #2537 did not hold): `index` is unsigned JSON, and on a round of no table the
        // certificate was checked against this round whatever it said - one seat answering a superseded seating with index 999 beat every honest
        // seat's certified one (the highest index stands). With no table anchor every seating is this round's own: index 0
        const index = anchor ? (Number.isInteger(answered.index) && answered.index >= 0 ? answered.index : 0) : 0;
        // A TABLE'S LATER SEATING (kanban #1020): a check-in of this table at or before this round; of those a seat hands, the newest stands
        if (anchor && index > contract.roundIndex) { refused.push(`${u}: a seating of a later round of the table`); continue; }
        const v = seatingChecked(cert, { roundId: anchor && index > 0 ? seriesRoundIdOf(contract.seriesId, index) : seatId, role, drawn: got.drawn[role], slots: slotsForRole(contract, role), verify: curve.verify });
        if (v.ok) {
          // OF TWO CERTIFICATES THAT CHECK, THE REPLACEMENT (kanban #2564, feedback #019, measured 2026-11-12 on RPS round 12594418 of federation 337ae01a: the
          // drawn fed2 seats held the seating without fed2-2 - it withheld, and they moved to the next one (#1509) - while the seven guardian seats, not drawn,
          // kept the first certificate they saw, with fed2-2; this client took guardian-1's, derived 6 where the committee's seats name 5, and refused the
          // round): the seats' own rule (seating-agent #1681) - of a seating and the one that replaces it, the replacement stands - is applied here too
          if (!found || index > found.index || (index === found.index && seatingReplaces(v.seating.seated, found.seated, got.drawn[role])))
            found = { seated: v.seating.seated, from: u, index };
          { const hk = `${index}|${v.seating.seated.map((k) => toHex(k)).join(',')}`;
            const e = handed.get(hk) || handed.set(hk, { seated: v.seating.seated, cert: v.seating, copies: new Set(), from: u, index, n: 0 }).get(hk); e.n++; e.copies.add(v.seating); }
          continue;
        }
        if (/names another round/.test(String(v.why))) other.push(`${u}: ${v.why}`); else refused.push(`${u}: ${v.why}`);
      } catch { /* that seat says nothing */ }
    }
    // NOT THE FIRST CERTIFICATE THAT CHECKS, THE LATEST (kanban #2537, wf1489 r13 census-1): one member that drove the honest seats on and then
    // signed the seating they left completes it with their old signatures (#1812); the seats refuse it as superseded, and the page took it
    // whenever that member came first in `nodes` - every honest seat then "named another committee" and was called a liar. A seating that comes
    // before another standing one (the seats' own rule, seating.js seatingStanding, kanban #6477: the steps, then #738's order) is dropped from
    // `handed`; two left at one index that are not ordered and neither replaces the other (#2564) are equivocation: the round is refused, naming the
    // signers they share.
    // ON A TABLE'S ROUND TOO (kanban #4119, audit #1489 r80-census-1): the step ran only for a round of no table, so two colluding seats handing
    // S (signed before T, fewer seated) at a table's index beat the #2595 guard (it acts on a certificate ONE seat hands) and the page derived
    // the committee from S, naming every honest seat. Superseded is judged per index (the table's check-in), so it holds for tables as well.
    if (handed.size) {
      const drawnKeys = (got.drawn[role] || []).map((k) => toHex(k));
      const drawnRank = new Map(drawnKeys.map((k, i) => [k, i]));
      const all = [...handed.entries()].map(([hk, e]) => ({ hk, e, hex: e.seated.map((k) => toHex(k)) }));
      // ONLY BY ONE HANDED BY AT LEAST AS MANY SEATS (kanban #4230, audit #4138): a withholder that signed the first seating S late (after the seats
      // certified its replacement R, #1509) and served S alone had R - before S in #738 order, every honest seat's - dropped as superseded, and
      // the page took S, the seats' refused certificate, past the #2595 guard
      // WHAT A PAGE HOLDS IS EVERY COPY THE SEATS HANDED IT (kanban #6477): a step counts from any of them. A seat's certificate carries every step it holds
      // to the seating it names, so where the seats that hold the same signatures name one, the page names it too; another copy can only add steps away
      const standing = (index) => seatingStanding(drawnRank, all.filter((x) => x.e.index === index).flatMap((x) => [...x.e.copies]));
      const later = (y, x) => (x.e.cert.seen ? y.e.copies.has(standing(x.e.index)) : seatingLater(drawnRank, y.e.cert, x.e.cert));
      const superseded = all.filter((x) => all.some((y) => y !== x && y.e.index === x.e.index && later(y, x) && y.e.n >= x.e.n));
      for (const x of superseded) {
        (supersededOf[role] || (supersededOf[role] = new Set())).add([...x.hex].sort().join(','));
        handed.delete(x.hk);
      }
      if (superseded.length) {
        console.warn(`[arena] #2537 ${role} seating of ${seatHex.slice(0, 8)}: ${superseded.map((x) => x.e.from).join(', ')} handed a superseded seating`);
        if (found && superseded.some((x) => x.hex.join(',') === found.seated.map((k) => toHex(k)).join(','))) {
          let best = null;
          for (const e of handed.values()) if (!best || e.index > best.index || (e.index === best.index && (e.n > best.n || (e.n === best.n && seatingReplaces(e.seated, best.seated, got.drawn[role]))))) best = e;
          found = best ? { seated: best.seated, from: best.from, index: best.index } : null;
        }
      }
      if (found) {
        const fh = found.seated.map((k) => toHex(k));
        for (const e of handed.values()) {
          const eh = e.seated.map((k) => toHex(k));
          if (e.index !== found.index || eh.join(',') === fh.join(',')) continue;
          if (seatingReplaces(e.seated, found.seated, got.drawn[role]) || seatingReplaces(found.seated, e.seated, got.drawn[role])) continue;
          const shared = eh.filter((k) => fh.includes(k));
          refused.push(`${e.from}: a ${role} seating that is not ordered with ${found.from}'s - equivocation by ${shared.map((k) => k.slice(0, 8)).join(', ') || 'no shared signer'}`);
        }
      }
    }
    // A CERTIFICATE THAT DID NOT CHECK IS KEPT BESIDE THE ONE THAT DID (measured 2026-10-16 on live testnet4: guardian-1 handing a
    // seating with another node seated was refused here, and guardian-2's standing certificate dropped that refusal - the lying seat
    // went unnamed); settlementSignerNodesFrom refuses the round on it
    // A CERTIFICATE ONE SEAT ALONE HANDS DOES NOT OVERRIDE, AT ITS INDEX, ONE MORE SEATS HAND (kanban #2595): an ordered #738 pair is replace-shaped as well -
    // S of the fewer PRESENTs, then T every honest seat moved to - and S stands once the member that signed T first signs S late (wf1489 r6 census-1). The
    // seats hold T; that member served S from its own door, this client took it by the rule above, and every honest seat was named for answering T. The
    // replacement is still taken when more than one seat hands it (#2564: the drawn seats that moved), or when no other one is handed by more seats.
    // NOR AT A HIGHER INDEX (kanban #4173, audit #1489 q90 seat-census-1): a seated member that withholds its signature at a table's check-in
    // (the seats keep the table's earlier seating, #1020) completes the check-in's seating alone and hands it at the higher index; the count
    // rule compared one index only, so that lone certificate beat the seating every other seat hands and every honest seat was named. A lone
    // certificate yields to the newest seating more than one seat hands, at its own index first (the #2595 rule as it was).
    if (found) {
      const all = [...handed.values()];
      const mine = all.find((e) => e.index === found.index && e.seated.map((k) => toHex(k)).join(',') === found.seated.map((k) => toHex(k)).join(','));
      const many = all.filter((e) => e.n > 1);
      if (mine && mine.n === 1 && many.length) {
        let best = null;
        for (const e of many) if (!best || e.index > best.index || (e.index === best.index && (e.n > best.n || (e.n === best.n && seatingReplaces(e.seated, best.seated, got.drawn[role]))))) best = e;
        found = { seated: best.seated, from: best.from, index: best.index };
      }
    }
    if (found && other.length) console.warn(`[arena] #1389 ${role} seating of ${seatHex.slice(0, 8)}: ${other.length} seat(s) answered another round's certificate (an older seat): ${other.join('; ')}`);
    return { found, spoke, refused: found ? refused : [...refused, ...other], other, answered: said.some(Boolean) };
  };
  const keepSeating = (role, s) => {
    // NO ANSWER AT ALL IS NOT "NO SEATING" (kanban #1036, the owner's Android 2026-11-02 ~17:05Z: every seat refused, and the client's list held the offline b36828fa; reproduced
    // with the game role's read failing, 6 of 12 live rounds refused, 0 of 12 with it working): the client's draw stood in for the certificate, an offline node at the top of a
    // draw is what seating leaves out, so a read that came back empty looked like every seat lying. `unread` says so.
    got.seating[role] = s.found ? { ...s.found, refused: s.refused } : s.spoke ? { missing: true, refused: s.refused } : s.answered ? null : { unread: true, refused: s.refused };
    // A CENSUS THE SEATS SEATED A ROUND ON (kanban #4252, audit #4138; a gap in #3304): a link round no seat holds - bond_min 1 sat, its root over a
    // hand-picked subset of real bonds - was checked and kept, and newestCheckedCensus (lowest bond_min first) made the attacker's pick the page's
    // "network's bonded nodes". A census of a round a checked seating certificate seats (every seated node signed it) is preferred there
    if (s.found && SEATING_ROLES_KEPT.includes(role)) seatedRoots.add(toHex(contract.censusRoot));
    if (s.found) got.committees[role] = s.found.seated;
  };
  // EVERY ROLE'S SEATING AT ONCE (kanban #5989; one role after the other was two rounds of every seat and two graces): each role's certificates are
  // judged against that role's own draw, so neither waits for the other. The table's reseat answers are asked for beside them, checked after
  // ASKED BEFORE THE DRAW, NOTHING THERE: ASKED AGAIN (kanban #6928): the seats may have seated the round, or its table anew, since. A certificate or a reseat that
  // came early is checked like any; one not heard yet counts as not there
  if (before && asked.reseat && !(asked.reseat.answers || []).some((a) => a && a.reseats.length)) reseatAnswers({ anchorHex: seatHex, nodes, fetcher, contract, again: true }).catch(() => {});
  const seatingP = Promise.all(roles.map(async (role) => {
    let s = await askSeating(role, false, asked.seating[role]);
    if (before && !s.found) s = await askSeating(role);
    return !s.found && !s.answered ? askSeating(role) : s;
  }));
  seatingP.catch(() => {});
  if (absenceP) {
    const absence = await absenceP;
    if (!absence.ok) return { ok: false, why: `the round's census leaves out a node without proof: ${absence.why}`, absentRefused: absence };
    got.absent = absence.absent;
    if (absence.stalled) got.stalled = absence.stalled;
  }
  for (const [i, s] of (await seatingP).entries()) keepSeating(roles[i], s);
  // AN EARLY RESEAT OF THE TABLE (kanban #4455): its seated members are the committee - a seat still on the replaced seating (an outside
  // node on older code) is outvoted as any unsigned answer against a checked seating (#2643)
  if (anchor && roles.includes('settlement') && got.seating.settlement && Array.isArray(got.seating.settlement.seated)) {
    let re = null;
    try { re = await earlyReseatOf({ anchorHex: seatHex, contract, nodes, fetcher, verify: curve.verify, base: got.seating.settlement.seated, drawn: got.drawn.settlement || [] }); } catch { re = null; }
    if (re) {
      for (const role of roles) {
        got.committees[role] = re.seated[role === 'game' ? 'game' : 'settlement'].map((k) => fromHex(k));
        got.seating[role] = { seated: got.committees[role], from: 'early reseat', index: Number.MAX_SAFE_INTEGER, refused: [], reseatH: re.H };
      }
      got.earlyReseat = { H: re.H, excluded: re.excluded, keyEpoch: re.keyEpoch };
    }
  }
  // EVERY SEAT'S ANSWER FOR EVERY ROLE, against this client's own (the settlement role alone was compared). A seat agrees
  // when every role it answered is the client's; null when it answered none (a seat that does not hold the round: not a lie)
  const seats = [];
  if (compare) {
    // NOT HELD FOR THE SLOWEST SEAT (kanban #625, measured 2026-10-24 19:10Z: one stalled seat held an order's committee 4.9 s while
    // every other seat answered in ms): once more than half the seats answered, the rest get COMPARE_GRACE_MS more; one that has not
    // answered by then is named as not answering (agrees null - as a seat that does not hold the round), and a lie it tells later is
    // still no part of the committee this client derived itself
    const judge = (role, keys) => {
      const mine = (got.committees[role] || []).map(toHex).sort().join(',');
      // A SEATING THE STANDING ONE SUPERSEDED (kanban #2537): this client holds a certificate after it, so that answer is a seating the seats left -
      // said in the console, not counted, and nobody is called a liar for it (the seat that served it would otherwise close the round anyway)
      if (keys.join(',') !== mine && supersededOf[role] && supersededOf[role].has(keys.join(',')))
        return { agrees: null, why: `names the ${role} seating a later certificate superseded (kanban #2537)` };
      const agrees = keys.join(',') === mine;
      return { agrees, why: agrees ? null : `names another ${role} committee (${keys.map((k) => k.slice(0, 8)).join(', ') || 'none'}) than the one this client derived (${mine.split(',').map((k) => k.slice(0, 8)).join(', ')})` };
    };
    const verdict = (said) => {
      const answered = Object.values(said).filter((x) => x.agrees !== null);
      const differ = Object.values(said).filter((x) => x.agrees === false);
      return { agrees: answered.length ? !differ.length : null, why: differ.length ? differ.map((x) => x.why).join('; ') : answered.length ? null : Object.values(said).map((x) => x.why).join('; ') };
    };
    const judged = (said) => Object.fromEntries(Object.entries(said).map(([role, x]) => [role, x.keys ? { ...x, ...judge(role, x.keys) } : x]));
    await asked.committee.enough;
    for (const [i, u] of nodes.entries()) {
      const heard = asked.committee.heard[i], said = heard && judged(heard);
      seats.push(said ? { node: u, ...verdict(said), roles: said } : { node: u, agrees: null, why: `no committee answer within ${COMPARE_GRACE_MS} ms of the other seats` });
    }
    // ITS ANSWER IS OLDER THAN THE SEATING IT IS HELD AGAINST (kanban #6928: both were asked at once): a seat that differs is asked again before that counts, and its
    // newer word is the one judged; one that says nothing in RECOMMITTEE_MS keeps the word it gave (so a seat that lies and then stalls costs a join up to that long before
    // the seating is read again below). Asked before the draw, a seat may not have held the round yet: unless as many agree as make up more than half of the round's seats,
    // the ones that named no committee are asked again too, so that no fewer are compared than when they were asked last
    const few = before && seats.filter((s) => s.agrees === true).length * 2 <= Math.max(...roles.map((role) => (got.committees[role] || []).length));
    const unsure = seats.filter((s) => s.agrees === false || (few && s.agrees === null));
    if (unsure.length) {
      const news = unsure.map(() => null), reads = unsure.map(async (s, i) => { news[i] = await readCommittee(s.node); }); let late;
      await Promise.race([Promise.all([Promise.all(reads.filter((_, i) => unsure[i].agrees === false)), majorityThenGrace(reads, COMPARE_GRACE_MS)]),
        new Promise((ok) => { late = setTimeout(ok, RECOMMITTEE_MS); })]).finally(() => clearTimeout(late));
      for (const [i, s] of unsure.entries()) {
        const now = news[i]; if (!now) continue;
        const had = s.roles || {};
        s.roles = judged(Object.fromEntries(roles.map((role) => [role, now[role].keys || !had[role] ? now[role] : had[role]]))); Object.assign(s, verdict(s.roles));
      }
    }
    // A SEAT THAT DIFFERS IS ASKED ABOUT ONCE MORE BEFORE ANYONE IS CALLED A LIAR (kanban #1036, the owner 2026-11-02: "Eine Runde darf fuer den client nicht fehlschlagen, nur
    // weil eine Node offline ist"): the certificate may be what this client missed, in a read that came back empty or in the seats that fell outside the grace. Every seat is
    // waited for now, and the comparison is made again on what they hand.
    if (seats.some((s) => s.agrees === false)) {
      // ONE SEAT DOES NOT HOLD EVERY JOIN (kanban #3870, wf1489 r40 census-2: one seat answering /committee with a made-up list and letting
      // GET /seating run to SEATING_ASK_MS held every join 2 x 6 s - 12.8 s against 46 ms): a role whose first read already found a checked
      // certificate is read again fresh (no kept answers) but waits only for a majority and the grace, as the first read; only a role with no
      // certificate yet still waits for every seat. The roles are read side by side, not one after the other.
      const again = await Promise.all(roles.map((role) => {
        const had = got.seating[role] && Array.isArray(got.seating[role].seated);
        return had ? askSeating(role) : askSeating(role, true);
      }));
      for (const [i, role] of roles.entries()) {
        const s = again[i];
        if (s.found || !got.seating[role] || got.seating[role].unread) {
          if (!s.found || !got.seating[role] || !(got.seating[role].index > s.found.index)) keepSeating(role, s);
        }
      }
      for (const s of seats) {
        if (!s.roles) continue;
        for (const [role, x] of Object.entries(s.roles)) if (x.keys) Object.assign(x, judge(role, x.keys));
        Object.assign(s, verdict(s.roles));
      }
    }
  }
  return { ...got, censusRefused, explorer: chain.explorer || null, headers: { from: chain.chain.from, agreed: chain.chain.agreed, firstHeight: chain.firstHeight, count: chain.chain.headers.length },
    agreedHeaders: chain.chain.headers,   // kanban #4315: a served round's publication is proven in them (item-buy.js pageDrawOf)
    seats, ms: { chainAndCensus: t1 - t0, total: Date.now() - t0 } };
}

/**
 * WHAT A JOIN DEALS TO (replaces `fetchSettlementSignerNodes`): the settlement committee this client derived. Refused when the client
 * cannot derive it - and, by the spec's "The client computes the committee itself" (RULED 2026-09-28), when ANY seat's committee
 * answer or seating certificate differs from the client's own computation: "the round is refused, the lobby says which node answered
 * what, and no share is sealed, no stake locked, no entry signed" (measured 2026-10-16 on live testnet4: one seat
 * forging its /committee was named and the join still dealt to the client's seven). Kanban #2643: against a certificate the client checked itself, an
 * unsigned differing answer is named, not refusing, unless at least as many seats differ as agree.
 */
export async function clientSettlementSignerNodes(roundIdHex, contract, nodes, opts = {}) {
  return settlementSignerNodesFrom(await clientCommittee(roundIdHex, contract, nodes, opts));
}
/** The decision of clientSettlementSignerNodes over a derivation (clientCommittee's answer): the signer nodes, or a refusal naming who answered what. */
export function settlementSignerNodesFrom(got) {
  if (!got || !got.ok) throw new Error(`this client could not build the round's committee itself: ${got ? got.why : 'nothing derived'}`);
  // NO ENTRY WITHOUT A CHECKED SEATING where the seats seat (§5A.7): the stake is dealt to who a certificate seats
  for (const role of ['game', 'settlement']) {
    const st = got.seating && got.seating[role];
    if (st && st.missing) throw new Error(`that round has no seats yet: no certificate naming its ${role} seats stands${st.refused.length ? ` (${st.refused[0]})` : ''} - nothing is entered (§5A.7)`);
  }
  const named = [], who = [];
  // AN UNSIGNED ANSWER AGAINST A CHECKED CERTIFICATE IS NAMED, IT DOES NOT CLOSE THE ROUND (kanban #2643, wf1489 r1 census-2): a seat's
  // /committee list and a seating certificate that does not verify carry no signature - they prove nothing and risk no bond - so where
  // this client holds a certificate it checked itself (every seated node's signature, score order, threshold), ONE seat answering junk
  // refused every round for every client. Against such a certificate a differing seat is named (on `refused` and in the console) and the
  // round stands, unless at least as many seats differ as agree; a role with no checked certificate is refused as before.
  const certified = (role) => !!(got.seating && got.seating[role] && Array.isArray(got.seating[role].seated));
  const contra = [];
  for (const s of got.seats || []) {
    if (s.agrees !== false) continue;
    const differ = s.roles ? Object.entries(s.roles).filter(([, x]) => x && x.agrees === false).map(([r]) => r) : ['game', 'settlement'];
    if (differ.length && differ.every(certified)) contra.push(s); else { named.push(`${s.node} ${s.why}`); who.push(s.node); }
  }
  const agreeing = (got.seats || []).filter((s) => s.agrees === true).length;
  const outvoted = contra.length < agreeing;
  if (!outvoted) for (const s of contra) { named.push(`${s.node} ${s.why}`); who.push(s.node); }
  const noted = outvoted ? contra.map((s) => `${s.node} ${s.why} (unsigned, against a checked certificate)`) : [];
  // NOT A LIE, AN UNANSWERED READ (kanban #1036): the client has no certificate to hold the seats against, so nobody is named, the round is not closed, and the next try reads again
  if (who.length && ['game', 'settlement'].some((role) => got.seating && got.seating[role] && got.seating[role].unread)) {
    console.warn(`[arena] #1036 seating unread: ${named.join('; ')}`);
    throw new Error('the seats did not answer in time - nothing is sealed, locked or signed. Try again.');
  }
  for (const role of ['game', 'settlement']) {
    const st = got.seating && got.seating[role];
    for (const why of (st && Array.isArray(st.refused) ? st.refused : [])) (certified(role) ? noted : named).push(`a ${role} seating certificate that does not match this client's draw - ${why}`);
  }
  if (noted.length) console.warn(`[arena] #2643 named, the checked certificate stands: ${noted.join('; ')}`);
  if (named.length) {
    // ONE LINE ON THE SCREEN (kanban #1036, the owner's phone: nine seats with two lists of seven ids each filled it and could not be read): who, in a few words; the rest on
    // the error's `detail` and in the console, as "the lobby says which node answered what" asks
    const detail = named.join('; ');
    console.warn(`[arena] the round is refused: ${detail}`);
    const line = who.length === 1 && named.length === 1 ? `${who[0]} names other seats than this client worked out` : who.length ? `${who.length} seat${who.length === 1 ? '' : 's'} name other seats than this client worked out` : 'a seating certificate does not match this client\'s draw';
    const e = new Error(`the round is refused: ${line} - nothing is sealed, locked or signed`);
    e.detail = detail;
    throw e;
  }
  return { signerNodes: got.committees.settlement, agreed: (got.seats || []).filter((s) => s.agrees).length,
    refused: [...(got.censusRefused || []).map((x) => `${x.node}: ${x.why}`), ...noted], derived: got };
}

/**
 * THE NODES LEFT OUT FOR THEIR PROTOCOL VERSION (scope 3, "the page shows node X: protocol too old"): as the seat that
 * handed over the census named them ([{ node, speaks }]), or []. Shown beside the facts, never counted: the census root decides.
 */
export const tooOldFor = (contract) => keptTooOld.get(toHex(contract.censusRoot)) || [];
/** The census this client checked for a round's census root (its entries, with their advertisements), or null. */
// null for a contract naming no census root (the page hands this whole, and names no contract field itself: join.test.js)
export const checkedCensusFor = (contract) => { if (!contract || !(contract.censusRoot instanceof Uint8Array)) return null; const c = keptChecked.get(toHex(contract.censusRoot)); return c ? c.entries : null; };
/** The same, only when a checked seating certificate seated a round on it (kanban #4252: a census no seat stands on may be a hand-picked one) - what a version's listing may be read from. */
export const seatedCensusFor = (contract) => (contract && contract.censusRoot instanceof Uint8Array && seatedRoots.has(toHex(contract.censusRoot)) ? checkedCensusFor(contract) : null);
/**
 * THE NEWEST CENSUS THIS CLIENT CHECKED, and how many nodes it bonds (2026-10-12: "in the same settings
 * window show how many nodes the network currently has"): the census at the highest height among the rounds this page checked,
 * its distinct node keys counted. null before any census is checked.
 */
// AT THE NETWORK'S FLOOR, NOT ONE ROUND'S BRACKET (kanban #3304, audit census-a5-2-1): a round's census holds only the nodes bonded at or above ITS
// bond_min, and any round may name a stricter one (every seat takes it) - checked one block later it became "the network's bonded nodes", so
// served rounds of the smaller-bond nodes were dropped from an item purchase's served list and the collect scan. The census of the lowest
// bond_min checked is taken, the newest of those.
export function newestCheckedCensus() {
  let best = null;
  const lower = (a, b) => (a.bondMin !== null && a.bondMin !== undefined && b.bondMin !== null && b.bondMin !== undefined && a.bondMin !== b.bondMin ? a.bondMin < b.bondMin : null);
  // kanban #4252: a census of a round naming a bond_min under the network's floor (no seat takes such a round, bondMinStands) is never the network's;
  // and of the rest, those a checked seating seated a round on, when there are any
  const fit = [...keptChecked].filter(([, c]) => c && Array.isArray(c.entries)
    && !(typeof c.bondMin === 'bigint' && typeof c.floor === 'bigint' && c.bondMin < c.floor));
  const seated = fit.filter(([root]) => seatedRoots.has(root));
  for (const [, c] of seated.length ? seated : fit) {
    const lo = best ? lower(c, best) : true;
    if (!best || lo === true || (lo === null && (c.height || 0) > (best.height || 0))) best = c;
  }
  if (!best) return null;
  const keys = new Set(best.entries.map((e) => toHex(e.pubkey)));
  return { height: best.height || null, nodes: keys.size, entries: best.entries };
}
// THE CENSUS A GAME IS LISTED BY (§25A.2, kanban #3967): the newest this page verified
setListingCensus(newestCheckedCensus);

/**
 * A ROUND'S DRAWN ATTESTORS, AS THIS PAGE DERIVES THEM (kanban #630): its contract read by id from the seats (it hashes to the id), and
 * the 7 drawn on the census and beacon this page checks itself (client-committee.js attestors) - hex keys, or null. Kept per round:
 * a round's draw never changes.
 */
const ATTESTORS_KEPT = new Map();
export async function roundAttestors(roundIdHex, nodes, { curve, fetcher = fetch } = {}) {
  if (ATTESTORS_KEPT.has(roundIdHex)) return ATTESTORS_KEPT.get(roundIdHex);
  let contract;
  try { contract = (await fetchRound(roundIdHex, nodes, { fetcher })).contract; } catch { return null; }
  if (!contract) return null;
  const got = await clientCommittee(roundIdHex, contract, nodes, { curve, fetcher, compare: false, roles: ['settlement'] });
  const keys = got && got.ok && Array.isArray(got.attestors) ? got.attestors.map((k) => toHex(k)) : null;
  if (keys) { ATTESTORS_KEPT.set(roundIdHex, keys); if (ATTESTORS_KEPT.size > 500) ATTESTORS_KEPT.delete(ATTESTORS_KEPT.keys().next().value); }
  return keys;
}
