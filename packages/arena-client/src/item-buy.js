// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AN IN-GAME ITEM, BOUGHT FROM THE PAGE ('s larger truck the first): the player's wallet pays the item's split
// in one federation transaction, the player signs the record, and the seats keep it as the player's for good.
//
//   1. WHO SERVED: every seat's signed FINALs of the 24 h before now (GET /served?finals=1), merged by round and each FINAL checked
//      here (served-nodes.js) - the same list every seat rebuilds when it checks the purchase.
//   2. THE SPLIT: purchaseOutputs over the item's price, those nodes and the two donation sets (purchase.js).
//      A DRAWN PURCHASE IS ASKED ABOUT FIRST (kanban #7968): every node is shown the rounds read (POST /item-purchase/check) and nothing is
//      paid before enough of them said, signed, that they will keep it.
//   3. THE PAYMENT: the lock client's paySubmit (one transaction of pre-expired payout contracts, purchaseImage as their image - kanban #1180),
//      its acceptance read back output by output (lockAccepted).
//   4. THE RECORD: the game, the item, the price, the buyer, the federation, the transaction, every output and the served list,
//      signed with the player's key, handed to a seat (POST /item-purchase), which hands it on to every other.
// No float touches an amount; every step that fails says which, and nothing is paid before the list and the split stand.
import { decodeFinalSig, splitSignedFinalSig, finalSigId } from '../../arena-protocol/src/final-sig.js';
import { servedNodes, mergeServedRounds, SERVED_WINDOW_MS, SERVED_HELD_MAX, SERVED_ANSWER_BYTES_MAX, SERVED_COMMITTEE_MAX } from '../../arena-protocol/src/served-nodes.js';
import { purchaseOutputs, purchaseOutputsReserves, purchaseId, encodePurchase, decodePurchase, purchaseImage, purchaseCheckDigest } from '../../arena-protocol/src/purchase.js';
import { itemOf, itemPriceFor, ITEM_DEV_SHARES, ITEM_DEV_SHARE_DEFAULT } from '../../arena-protocol/src/items.js';
import { itemSplitReserves, itemDevChoices, ITEM_DEV_SHARES_RESERVES, ITEM_DEV_SHARE_RESERVES_DEFAULT } from '../../arena-protocol/src/reserves.js';
import { fetchFees } from './fee-proposal-page.js';
import { gameIdOf } from '../../arena-protocol/src/manifest.js';
import { fetchReserveKey } from './reserves-page.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { itemsSecretFor } from '../../arena-protocol/src/player-key.js';
import { entryItemDigest } from '../../arena-protocol/src/contracts.js';
import { ITEMS_VERSION, RESERVES_VERSION } from '../../arena-protocol/src/constants.js';
import { newestCheckedCensus, clientCommittee } from './committee.js';
import { decodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { receiptsNeeded } from '../../arena-protocol/src/threshold.js';
import { servedPublicationHolds } from '../../arena-protocol/src/client-committee.js';
import { DRAWN_SERVED_VERSION } from '../../arena-protocol/src/served-nodes.js';
import { seatsOf, seatsPossible, seatVoice } from './seat-identity.js';
// the checked census's node keys (hex), the seat keys a host's URLs prove themselves against (kanban #3575, #3577)
const censusKeyList = () => { const c = newestCheckedCensus(); return c ? c.entries.map((e) => toHex(e.pubkey)) : []; };
import { PAID_PURCHASE_PREFIX, PAID_GIFT_PREFIX, paidRecordGet, paidRecordPut, paidRecordPutIf, paidRecordFind, paidRecordWallet, paidRecordDropIf, paidRecordMark, paidRecordKeys, paidRecordTag, paidRecordSubmittedFor, paidUnsureWhy } from './paid-records.js';

/**
 * THE TERMS A GAME VERSION SELLS ITS ITEMS ON: a version requiring protocol 11 the reserves' - nodes 40 %, the
 * protocol reserves 20 %, the developers 40/30/20/10/0 % added on top; an older one 's - nodes 50 %, the developers 50 .. 0 %.
 */
export function itemTermsOf(manifest) {
  return Number(manifest && manifest.requiredProtocolVersion) >= RESERVES_VERSION
    ? { reserves: true, shares: [...ITEM_DEV_SHARES_RESERVES], defaultShare: ITEM_DEV_SHARE_RESERVES_DEFAULT, nodesPct: 40, reservesPct: 20 }
    : { reserves: false, shares: [...ITEM_DEV_SHARES], defaultShare: ITEM_DEV_SHARE_DEFAULT, nodesPct: 50, reservesPct: 0 };
}
/** The buyer's kept share on these terms: as kept when they offer it, else their highest (a kept 50 % is 40 % on the reserves'). */
export function itemShareOn(manifest, kept) {
  const t = itemTermsOf(manifest); const v = Number(kept);
  if (t.shares.includes(v)) return v;
  return Number.isFinite(v) && v > Math.max(...t.shares) ? Math.max(...t.shares) : t.defaultShare;
}
/** What an earlier purchase's kept record says was paid, in sat: never the list price, a smaller developers' share pays less (none: 0, the words then name no amount). */
const keptSat = (rec) => (rec.paidMsat ? Number(BigInt(rec.paidMsat) / 1000n) : rec.priceSat == null ? 0
  : Number(itemPriceOn({ requiredProtocolVersion: rec.reserves ? RESERVES_VERSION : 0 }, rec.priceSat, rec.devsPct)));
/** What the buyer pays for an item of `priceSat` at `devsPct` on the version's terms, in sat (a BigInt). */
export function itemPriceOn(manifest, priceSat, devsPct) {
  const t = itemTermsOf(manifest);
  return t.reserves ? itemSplitReserves({ listMsat: BigInt(priceSat) * 1000n, devsPct: Number(devsPct) }).priceMsat / 1000n : itemPriceFor(BigInt(priceSat), Number(devsPct));
}

/**
 * ONE SEAT'S ANSWER, READ UP TO `maxBytes` (kanban #2365, #1489 a45 refute 9 skeptic 3 of #2239): the bound the seat's own reader keeps
 * (server.js readJsonCapped). A stated length over it is refused unread; a body is read as a stream and dropped once past it. Measured
 * before: a 33.6 MB answer was parsed whole and taken by the page.
 */
export async function readJsonUpTo(r, maxBytes) {
  const len = Number(r.headers && typeof r.headers.get === 'function' ? r.headers.get('content-length') : NaN);
  if (Number.isFinite(len) && len > maxBytes) { try { await r.body?.cancel(); } catch { /* gone already */ } throw new Error(`its answer of ${len} bytes is over ${maxBytes}`); }
  if (!r.body || typeof r.body.getReader !== 'function') {
    if (typeof r.text === 'function') { const t = await r.text(); if (t.length > maxBytes) throw new Error(`its answer is over ${maxBytes} bytes`); return JSON.parse(t); }
    return r.json();                                          // a stand-in fetch with no body stream (tests)
  }
  return JSON.parse(await streamTextUpTo(r, maxBytes));
}
async function streamTextUpTo(r, maxBytes) {
  const reader = r.body.getReader(), parts = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) { try { await reader.cancel(); } catch { /* gone already */ } throw new Error(`its answer is over ${maxBytes} bytes`); }
    parts.push(value);
  }
  const all = new Uint8Array(total); let at = 0;
  for (const p of parts) { all.set(p, at); at += p.byteLength; }
  return new TextDecoder().decode(all);
}

/** The served list of the 24 h before `toMs`, from every seat that answers. Answers { ok, served, seats } or { ok: false, why }. */
// `bondedKeys` (kanban #1896): the node keys (hex) of a census this page checked. A round's committee counts only when all its keys are
// among them (mergeServedRounds `bonded`); with none the page cannot tell a node from a URL, and nothing is read.
// `drawnOf` (kanban #3867, RULED 2026-11-28): async (roundIdHex, contract bytes) -> { keys: Set of hex, threshold } | null - the round's committee as this page
// draws it from its census and beacon (pageDrawOf). A round is credited only when its committee is that draw and enough of it signed; a round whose
// draw this page cannot verify (no contract, a census it cannot load) is left out, never credited undrawn - the seats' drawn merge, the same root.
// Answers also `speaks37`: an answer names a round of DRAWN_SERVED_VERSION or later (the network has rolled: the record is marked drawn),
// and `evidence` (kanban #7968): what the nodes are shown, the drawn rounds behind the list as GET /served hands them (servedEvidence).
export async function servedFromSeats({ seats, toMs, fetch, verify, timeoutMs = 15000, bondedKeys = null, drawnOf = null }) {
  if (typeof drawnOf !== 'function') return { ok: false, why: 'this page cannot draw the rounds\' committees, so it reads no served list (kanban #3867)' };
  const bonded = bondedKeys ? new Set([...bondedKeys].map((k) => String(k).toLowerCase())) : null;
  if (!bonded || !bonded.size) return { ok: false, why: 'this page has checked no census, so it cannot tell which keys are nodes: no served list is read' };
  const fromMs = BigInt(toMs) - BigInt(SERVED_WINDOW_MS);
  // kept in the order the seats are listed, not the order they answer (kanban #1522): between two committees named by equally many
  // seats the one held first stands (mergeServedRounds), and that must not be whichever seat answered fastest
  const held = [];
  // kanban #1698 #1766: one seat is one answer - a seat listed twice (or with a trailing slash) is asked once, as the merge counts
  // seats, not entries
  const once = [...new Set((seats || []).map((s) => String(s).replace(/\/$/, '')))];
  await Promise.all(once.map(async (s, i) => {
    try {
      const r = await fetch(`${String(s).replace(/\/$/, '')}/served?to=${toMs}&finals=1`, { signal: AbortSignal.timeout(timeoutMs) });
      if (!r.ok) return;
      const a = await readJsonUpTo(r, SERVED_ANSWER_BYTES_MAX);   // kanban #2365: one seat's answer is read up to a bound, as on the seat
      held[i] = (a.held || []).slice(0, SERVED_HELD_MAX).map((x) => ({ roundId: fromHex(x.roundId), committee: x.committee.map(fromHex), finals: x.finals.map(fromHex),
        contract: typeof x.contract === 'string' ? fromHex(x.contract) : null,   // kanban #3867: with its contract, to draw it
        publication: x.publication && typeof x.publication.transaction === 'string' ? x.publication : null }));   // kanban #4315: proven below its beacon
    } catch { /* a seat that does not answer adds nothing */ }
  }));
  const answered = held.filter(Boolean).length;
  if (!answered) return { ok: false, why: 'no seat answered who served a round in the last 24 hours' };
  // kanban #3867: each distinct round (its contract as named) drawn once - the draw is per census and beacon, which pageDrawOf caches
  const draws = new Map();
  let speaks37 = false;
  const todo = [];
  for (const a of held.filter(Boolean)) for (const r of a) {
    const k = `${toHex(r.roundId)}:${r.contract instanceof Uint8Array ? toHex(r.contract) : ''}`;   // a round named without its contract: drawOf answers null for it
    // kanban #4315: every publication proof the seats hand for it (a few), the first that holds is taken
    if (draws.has(k)) { const t = todo.find((x) => x[0] === k); if (t && r.publication && t[2].length < 4) t[2].push(r.publication); continue; }
    draws.set(k, null);
    todo.push([k, r, r.publication ? [r.publication] : []]);
  }
  for (let i = 0; i < todo.length; i += 8) {
    await Promise.all(todo.slice(i, i + 8).map(async ([k, r, pubs]) => {
      try { const d = await drawnOf(toHex(r.roundId), r.contract, pubs); draws.set(k, d && d.keys instanceof Set ? d : null); } catch { draws.set(k, null); }
      try { if (r.contract && Number(decodeRoundContract(r.contract).protocolVersion) >= DRAWN_SERVED_VERSION) speaks37 = true; } catch { /* not a contract */ }
    }));
  }
  const contracts = new Map();   // round id -> the contract its draw passed with
  const drawn = (rid, contract) => {
    const d = draws.get(`${toHex(rid)}:${contract instanceof Uint8Array ? toHex(contract) : ''}`) || null;
    if (d && contract instanceof Uint8Array) contracts.set(toHex(rid), toHex(contract));
    return d;
  };
  // every signature checked is remembered: the evidence names only what was checked, and checks it once
  const checks = new Map(), said = (sg, m, k) => `${toHex(sg)}:${toHex(m)}:${toHex(k)}`;
  const checking = typeof verify === 'function' ? (sg, m, k) => {
    const key = said(sg, m, k);
    if (!checks.has(key)) { let good = false; try { good = !!verify(sg, m, k); } catch { good = false; } checks.set(key, good); }
    return checks.get(key);
  } : verify;
  // kanban #2361: the page holds no record of its own - no answer's rounds are taken as the reader's, every answer's checks are charged
  const merged = mergeServedRounds(held.filter(Boolean), { own: false, bonded, drawn }).rounds;
  const served = servedNodes({ rounds: merged, fromMs, toMs: BigInt(toMs), verify: checking });
  if (!served.nodes.length) return { ok: false, why: 'no node served a round in the last 24 hours: the nodes\' half has nobody to go to' };
  const wasChecked = (sg, m, k) => checks.get(said(sg, m, k)) === true;
  return { ok: true, served, seats: answered, speaks37, evidence: servedEvidence({ rounds: merged, contracts, fromMs, toMs: BigInt(toMs), wasChecked, verify: checking }) };
}

/**
 * WHAT THE NODES ARE SHOWN (kanban #7968): every merged (drawn) round with at least one checked FINAL signed in [fromMs, toMs), also below
 * its threshold, in the wire form of GET /served: one checked FINAL a signer, the one inside the window before any other. A signer of whom
 * servedNodes checked no FINAL (none verifies, or its answers spent their budget) is left out: nothing unchecked is sent.
 */
function servedEvidence({ rounds, contracts, fromMs, toMs, wasChecked, verify }) {
  const rows = [];
  for (const r of rounds) {
    const rid = toHex(r.roundId), committee = new Set(r.committee.map(toHex)), bySigner = new Map();
    for (const bytes of r.finals) {
      let x, signature;
      try { ({ signature } = splitSignedFinalSig(bytes)); x = decodeFinalSig(bytes.subarray(0, bytes.length - signature.length)); } catch { continue; }
      const key = toHex(x.signerPubkey);
      if (toHex(x.roundId) !== rid || !committee.has(key)) continue;
      if (!bySigner.has(key)) bySigner.set(key, []);
      bySigner.get(key).push({ bytes, ask: [signature, finalSigId(x), x.signerPubkey], inside: x.signedAtMs >= fromMs && x.signedAtMs < toMs });
    }
    const finals = [];
    let inside = false;
    for (const list of bySigner.values()) {
      if (!list.some((f) => wasChecked(...f.ask))) continue;
      const one = list.sort((a, b) => Number(b.inside) - Number(a.inside)).find((f) => verify(...f.ask));
      finals.push(toHex(one.bytes));
      inside ||= one.inside;
    }
    if (inside) rows.push({ roundId: rid, committee: r.committee.map(toHex), finals: finals.slice(0, SERVED_COMMITTEE_MAX), contract: contracts.get(rid) ?? null });
  }
  return rows;
}

// the most a node reads of a check (its PURCHASE_CHECK_BODY_MOST), and the time one node has to answer it: CHECK_MS and 1 s for each
// 60,000 bytes sent (all nodes are sent the body at once, over the buyer's uplink), at most CHECK_MS_MOST
const CHECK_BODY_MOST = 6 * 1024 * 1024;
const CHECK_MS = 15000;
const CHECK_MS_MOST = 120000;
const checkMs = (bytes) => Math.min(CHECK_MS_MOST, CHECK_MS + Math.ceil(bytes / 60));
const HAND_MS = 60000;   // one seat's time to take a paid record
// the node's refusal of a window that does not end about now (status 400): the buyer's clock is wrong
const CHECK_CLOCK_WHY = /window of 24 hours that ends now/;
// a node's words as plain text, at most 160 characters
const plainWhy = (t) => String(t ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069<>]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160).replace(/[.\s]+$/, '');

/**
 * ASK THE NODES BEFORE PAYING (kanban #7968): `body` POSTed to every node of the list (POST /item-purchase/check), one that answers 503
 * asked once more after `retryMs`. A yes is one with ok true, our own root and a valid signature over `digest` by a node key of the checked
 * census. One node one yes: at most one a node of the list (seatsOf), a node that proved a key only by that key, each key once over all.
 * -> { checked: [{ node, signature }] of those counted, listed: the distinct nodes listed, enough }: `enough` is N - floor((N - 1) / 3)
 * of the N listed, f = floor((N - 1) / 3). A node with an address that answers 404 and none that answers otherwise is from before the check (old). Only when more than f are
 * old (the nodes are being updated, `need` can not be reached) an old node is taken as today, when it was not asked: yes + old reach `need`.
 * What was signed is handed in either way.
 * For the words, when not enough: old (their number), silent (no address answered), reason (the most frequent one of the nodes that said no,
 * a status other than 200 before it; '' when not more than f gave it), clock (most of those that answered, and more than f, refused the window).
 */
async function askNodes({ seats, body, digest, root, keys, verify, fetch, retryMs }) {
  const list = [...new Set((seats || []).map((s) => String(s).replace(/\/$/, '')))].slice(0, 64);
  const census = new Set([...(keys || [])].map((k) => String(k).toLowerCase()));
  let groups;
  try { groups = await seatsOf(list, { keys: [...census], verify, fetcher: fetch, ms: CHECK_MS }); }   // kanban #3577: two URLs of one box are one node
  catch { groups = list.map((u) => ({ id: u, urls: [u], silent: 0 })); }
  const listed = seatsPossible(groups), gone = new Set(), said = new Map();   // said: address -> the yes it answered
  const ms = checkMs(new TextEncoder().encode(body).length);
  const heard = new Set(), refused = new Map();   // addresses that answered; address -> { status, text } of its no
  await Promise.all(list.map(async (s) => {
    try {
      const ask = () => fetch(`${s}/item-purchase/check`, { method: 'POST', body, signal: AbortSignal.timeout(ms) });
      let r = await ask();
      if (r.status === 503) { await new Promise((res) => { setTimeout(res, retryMs); }); r = await ask(); }
      heard.add(s);
      if (r.status === 404) { gone.add(s); return; }
      if (!r.ok) {
        refused.set(s, { status: r.status, text: '' });
        refused.get(s).text = plainWhy(r.body && typeof r.body.getReader === 'function' ? await streamTextUpTo(r, 64 * 1024) : await r.text());
        return;
      }
      const a = await readJsonUpTo(r, 64 * 1024);
      if (a.ok === false) refused.set(s, { status: 200, text: plainWhy(a.why) });
      if (a.ok !== true || a.root !== root || !census.has(a.node) || typeof a.signature !== 'string') return;
      if (verify(fromHex(a.signature), digest, fromHex(a.node)) === true) said.set(s, { node: a.node, signature: a.signature });
    } catch { /* no answer is no yes */ }
  }));
  // ONE NODE ONE YES (kanban #7968): yeses counted by key over all addresses let one box with five paths bring five. The nodes that proved
  // a key come first, so that no address without one takes their key from them.
  const yes = new Map(), kept = new Set();   // kept: the nodes whose yes counts
  for (const g of [...groups].sort((a, b) => Number(!a.key) - Number(!b.key))) {
    const one = g.urls.map((u) => said.get(String(u).replace(/\/$/, ''))).find((y) => y && (g.key ? y.node === g.key : !yes.has(y.node)));
    if (one) { yes.set(one.node, one.signature); kept.add(g); }
  }
  // a node is old only when every one of its addresses answered 404: a silent one may be an honest node that says no
  const isGone = (g) => g.urls.every((u) => gone.has(String(u).replace(/\/$/, '')));
  const old = groups.filter(isGone).length;
  // one node one reason
  const reasons = new Map();
  let silent = 0, saidNo = 0, window = 0;
  for (const g of groups) {
    if (kept.has(g) || isGone(g)) continue;
    const urls = g.urls.map((u) => String(u).replace(/\/$/, ''));
    const no = urls.map((u) => refused.get(u)).find(Boolean);
    if (!no) { if (!urls.some((u) => heard.has(u))) silent += 1; continue; }
    saidNo += 1;
    if (no.status === 400 && CHECK_CLOCK_WHY.test(no.text)) window += 1;
    const words = no.status === 200 ? no.text : `${no.status} ${no.text}`.trim();
    if (words) reasons.set(words, (reasons.get(words) || 0) + 1);
  }
  const f = Math.floor((listed - 1) / 3), need = listed - f;   // which N counts: the listed nodes
  // ONE DISHONEST NODE HAS NO SAY ON THE SCREEN (kanban #7968): words are shown, and the clock blamed, only when more than f nodes say so
  const [top, times] = [...reasons].sort((a, b) => b[1] - a[1])[0] || ['', 0];
  const reason = times > f ? top : '';
  return { checked: [...yes].map(([node, signature]) => ({ node, signature })), listed, enough: yes.size >= need || (old > f && yes.size + old >= need),
    old, silent, reason, clock: window > f && window * 2 > yes.size + saidNo };
}

/** Why nothing was paid, as the buyer reads it (kanban #7968). */
function whyNotKept({ checked, listed, old, silent, reason, clock }) {
  if (clock) return 'Nothing was paid: the clock of this device is wrong by several minutes. Set it to automatic and try again.';
  return `Nothing was paid: ${listed} nodes were asked, ${checked.length} would keep this purchase.`
    + (reason ? ` The most frequent reason: ${reason}.` : '') + (silent ? ` ${silent} did not answer.` : '')
    + (old ? ' The nodes are being updated. Please try again later.' : ' Please try again in a minute.');
}

/**
 * THE PAGE'S DRAW OF A SERVED ROUND (kanban #3867): the round's game and settlement committees as clientCommittee derives them from the round's census
 * and beacon over this page's own headers - never a seat's word - as { keys, threshold }, or null when it cannot be drawn here. The census and its
 * check are kept by census root (committee.js), so the rounds of one series or table cost one census load; each round is drawn in memory from it.
 */
// KANBAN #4315 (ruling #4437 (c)): and only a round whose contract is proven published below its beacon in this page's agreed headers - its own
// publication or its series' (`publications`, what the seats' GET /served hand beside it; servedPublicationHolds), as the seats keep it
// (Roster#publishedBelowBeacon). A hand-made free round, or one ground after its beacon, has none and is credited to nobody.
export function pageDrawOf({ seats, curve, fetch, draw = clientCommittee }) {
  const kept = new Map();
  return async (ridHex, contractBytes, publications = []) => {
    let c; try { c = decodeRoundContract(contractBytes); } catch { return null; }
    if (toHex(roundId(c)) !== String(ridHex)) return null;
    const k = `${ridHex}:${toHex(contractBytes)}`;
    if (kept.has(k) && kept.get(k)) return kept.get(k);
    let got; try { got = await draw(ridHex, c, seats, { curve, fetcher: fetch, compare: false }); } catch { got = null; }
    let out = null;
    const proven = got && got.ok && Array.isArray(got.agreedHeaders) && (publications || []).some((p) => {
      try { return servedPublicationHolds({ contract: c, roundId: fromHex(ridHex), publication: p, headers: got.agreedHeaders, firstHeight: got.headers.firstHeight }).ok; } catch { return false; }
    });
    if (proven && got.drawn) {
      const keys = new Set();
      for (const role of ['game', 'settlement']) for (const x of got.drawn[role] || []) keys.add(toHex(x instanceof Uint8Array ? x : x.pubkey).toLowerCase());
      if (keys.size) out = { keys, threshold: Math.min(receiptsNeeded(c.gameVerifySlots), receiptsNeeded(c.settlementSlots)) };
    }
    kept.set(k, out);
    return out;
  };
}

/**
 * HAND A PAID RECORD TO THE SEATS (kanban #2420): POSTed to every seat at once (60 s each), not stopping at the first 200 - a seat
 * that answers 200 and keeps nothing must not be the only one that ever saw it. Kept when two seats answer 200 (the one seat, when
 * only one is listed): GET /items names a purchase only when two seats do. Answers { keptBy: the first keeping seat in list order or
 * null, kept: how many kept it, last: the last refusal }.
 */
// TWO SEATS, NOT TWO URLS OF ONE BOX (kanban #3577, audit client-a7-1-4): the 200s were counted per list entry, so a lobby link naming
// http://liar.test/a and /b (game.nodes keeps both, #3253) was the two keeping seats #2420 asks for - the record was dropped while no honest
// seat held it, and the paid item never came. The list is grouped into seats (seat-identity.js seatsOf: one host one seat unless each of its
// URLs proves a distinct key of the checked census - `keys`, default newestCheckedCensus; `verify`, default the page's curve); every URL is
// still posted to, and a seat keeps the record only when its URLs all said 200 (one that also refused has no vote). `need` counts seats.
const handVerify = () => { const c = globalThis.ARENA_CURVE; return c && typeof c.verify === 'function' ? (sg, m, k) => { try { return !!c.verify(sg, m, k); } catch { return false; } } : null; };
export async function handToSeats({ seats, door, body, fetch, timeoutMs = HAND_MS, keys = null, verify = null }) {
  const list = (seats || []).slice(0, 64);
  let groups;
  try { groups = await seatsOf(list, { keys: keys || censusKeyList(), verify: verify || handVerify(), fetcher: fetch, ms: 15000 }); }
  catch { groups = list.map((u) => ({ id: u, urls: [u], silent: 0 })); }
  const why = [];
  const kept = await Promise.all(list.map(async (s, i) => {
    try {
      const r = await fetch(`${String(s).replace(/\/$/, '')}/${door}`, { method: 'POST', body, signal: AbortSignal.timeout(timeoutMs) });
      if (r.ok) return true;
      why[i] = `${s}: ${r.status} ${(await r.text()).trim().slice(0, 200)}`;
    } catch (e) { why[i] = `${s}: ${e.message}`; }
    return false;
  }));
  // (kanban #3577) per seat: kept when every URL of it said 200
  const keeping = groups.filter((g) => g.urls.every((u) => kept[list.indexOf(u)])).map((g) => g.urls[0]);
  const n = keeping.length;
  const need = Math.min(2, seatsPossible(groups));   // kanban #7613
  const refusals = why.filter(Boolean);
  const last = !list.length ? 'no seat to hand it to' : refusals.length ? refusals[refusals.length - 1] : 'no seat to hand it to';
  return { keptBy: list.length && n >= need ? keeping[0] : null, kept: n,
    last: n && n < need ? `only ${n} of ${groups.length} seats kept it (two must): ${last}` : last };
}

// ONE ITEM, ONE PAYMENT OVER ALL PRESSES AND TABS (kanban #7968): a second press waits for the nodes while the first pays, is kept and drops its
// record - the second then found no record and paid again; a tab still showing Buy paid again long after. An item is bought once: where the
// nodes keep a purchase and its record is dropped, a small row stays (the item's key and the time), and while it is younger than a day a press
// of that item pays nothing. The age is taken when the rows are read; a row from the future (a clock set back) is young.
const BOUGHT_ROWS_KEY = 'arena.bought';
const BOUGHT_ROWS_MOST = 50;
const BOUGHT_ROW_MS = 86400000;
const BOUGHT_WHY = 'You have this item already.';
const UNREAD_WHY = 'What you own could not be read, so nothing was paid. Try again.';
const purchaseKey = (dev, gameName, itemId, playerHex) => `${PAID_PURCHASE_PREFIX}${dev.slice(0, 16)}.${gameName}.${itemId}.${playerHex.slice(0, 16)}`;
const boughtRows = (storage) => { const rows = paidRecordGet(storage, BOUGHT_ROWS_KEY); return Array.isArray(rows) ? rows.filter(Boolean) : []; };
// the record of what the nodes keep is dropped only once its row is written: with a store too full for the row it stays, is handed in again
// later and never paid again, so another press still finds it
function keptDrop(storage, key, rec, now) {
  if (key.startsWith(PAID_PURCHASE_PREFIX)) {
    let item;
    try { const p = decodePurchase(fromHex(JSON.parse(rec.body).purchase)); item = purchaseKey(toHex(p.gameDevPubkey), p.gameName, p.itemId, toHex(p.playerPubkey)); }
    catch { item = key.replace(/\.[0-9a-f]{24}$/, ''); }
    try {
      const rows = boughtRows(storage).filter((r) => now - r.at <= BOUGHT_ROW_MS);
      paidRecordPut(storage, BOUGHT_ROWS_KEY, [...rows, { item, at: now }].slice(-BOUGHT_ROWS_MOST));
    } catch { return; }
  }
  paidRecordDropIf(storage, key, rec);   // kanban #3105: only this record, a newer payment kept under the key since stays
}

// THE SEATS OF NOW AS WELL (kanban #4707, audit #1489 a20 d1-longrun-client-1): a paid record froze the seats of the day it was paid
// (rec.seats) and every later press and page load handed it only to those URLs - quick-tunnel seat URLs change on every restart and seats
// leave the census, so a record no two seats kept that day never reached a seat again (the recipient never learned of the payout contract,
// the paid item never came, the same gift button stayed dead). It is now handed to the seats the page names now first, then to the ones it
// was paid with: each URL once, at most 64 (handToSeats' bound).
export function paidRecordSeats(recSeats, seats) {
  const list = [...(Array.isArray(seats) ? seats : []), ...(Array.isArray(recSeats) ? recSeats : [])];
  return [...new Set(list.filter((s) => s != null && String(s)).map((s) => String(s).replace(/\/$/, '')))].slice(0, 64);
}

/**
 * BUY ONE ITEM. `manifest` the game's (it sells `itemId`); `networkSet` / `gameSet` the donation sets (paying keys); `wallet` the
 * player's lock client in the federation `federationId` (hex); `player` { pubkey (32 bytes), sign(digest) -> 64-byte BIP340 };
 * `seats` the game's seats; `verify` BIP340; `devsPct` the developers' share the buyer chose (one of ITEM_DEV_SHARES, default
 * 50 - the nodes' half is paid whatever it is). Answers { ok, purchaseId, txid, priceSat, paidSat, devsPct, outputs, keptBy } or { ok: false, step, why }.
 */
// `bondedKeys`: the node keys (hex) of a census this page checked (kanban #1896); left out, the newest census this page checked.
// `payAgain` (kanban #4110, spec #4441 (c)): the player's explicit second step after an answer with `unsure` - only that press drops an
// earlier write-ahead whose payment the wallet cannot tell, and pays anew.
// ONE TAB AT A TIME (kanban #7968): while one tab is inside the payment the wallet still says "not submitted", so another press dropped its
// write-ahead and paid again. All of a purchase runs under the item's lock; a tab that is gone frees it, and "not submitted" is then true.
const ELSEWHERE_WHY = 'nothing paid: this item is being bought in another tab or by another press. Wait for it, then look again.';
const YOUNG_MS = 300000;
// kanban #7968: a write-ahead dated after now (this device's clock was ahead when it was written) counts from when this page first saw it, not from
// its date: young for 5 minutes, then as any old one
const seenAhead = new Map();
function youngSince(key, rec, now) {
  const at = Number(rec.boughtAtMs), id = `${key}#${rec.mark}`;
  let first = seenAhead.get(id);
  if (first === undefined && !(at > now)) return at;
  first = Math.min(first === undefined ? now : first, now);
  seenAhead.set(id, first);
  return first;
}
const YOUNG_WHY = 'nothing paid: a payment for this item was started less than 5 minutes ago. Wait until it is over, then look again.';
const buying = new Set();   // the items this page is buying, where there is no navigator.locks
export async function buyItem(opts) {
  const { manifest, itemId, player, locks = globalThis.navigator && globalThis.navigator.locks } = opts;
  if (!manifest || manifest.gameDevPubkey == null) return { ok: false, step: 'item', why: `"${manifest && manifest.gameName}" sells no item "${itemId}"` };
  const key = purchaseKey(toHex(manifest.gameDevPubkey), manifest.gameName, itemId, toHex(player.pubkey));
  const busy = { ok: false, step: 'payment', why: ELSEWHERE_WHY };
  if (locks) return locks.request(`arena.buy.${key}`, { ifAvailable: true }, async (lock) => (lock ? buyLocked(opts, locks) : busy));
  if (buying.has(key)) return busy;
  buying.add(key);
  try { return await buyLocked(opts, null); } finally { buying.delete(key); }
}

async function buyLocked({ manifest, itemId, networkSet, gameSet, wallet, federationId, player, seats, fetch, verify, nowMs = () => Date.now(), devsPct = null, reserveNeeded = 5, storage = null, bondedKeys = null, walletOf = null, wallets = null, drawnOf = null, curve = null, payAgain = false, checkRetryMs = 5000, ownedNow = null, onStep = null }, locks) {
  const no = (step, why) => ({ ok: false, step, why });
  const tell = (s) => { try { if (onStep) onStep(s); } catch { /* the page's words only */ } };   // 'asking' the nodes, then 'paying'
  // kanban #4811: the item is looked up only after a kept paid purchase - one paid under a version that no longer sells it is still finished
  const item = itemOf(manifest, itemId);
  const terms = itemTermsOf(manifest);
  // THIS ITEM PAID BEFORE AND ITS RECORD NOT KEPT (kanban #2274): the kept purchase goes on - acceptance, record, seats - and nothing is paid again
  // ONE GAME'S DEVELOPER, ONE KEY (kanban #4234, audit #4138 q92-game-client-1): the key named the game and item by name only, so a same-name
  // game another developer signed (fetchGames lists it as a tile of its own) wrote its paid record under the genuine game's key - every later
  // Buy of the genuine item resumed the hostile record and paid nothing. The key now carries the developer key, and a record names it too.
  const dev = toHex(manifest.gameDevPubkey);
  const keptKey = purchaseKey(dev, manifest.gameName, itemId, toHex(player.pubkey));
  // kanban #3117: also a paid record kept beside the key (paidRecordPutIf), when another tab's payment held it
  // a record written before #4234 under the key without the developer is still resumed - unless it names another developer
  const legacy = paidRecordFind(storage, `${PAID_PURCHASE_PREFIX}${manifest.gameName}.${itemId}.${toHex(player.pubkey).slice(0, 16)}`);
  const found = paidRecordFind(storage, keptKey) || (legacy && legacy.rec && (legacy.rec.gameDevPubkey == null || legacy.rec.gameDevPubkey === dev) ? legacy : null);
  const kept = found && found.rec;
  if (kept && kept.submitted) return finishPurchase({ rec: kept, keptKey: found.key, storage, manifest, item, itemId, terms, wallet, federationId, walletOf, wallets, player, seats, fetch, again: true, nowMs });
  if (kept) {   // written ahead, the page gone before the federation answered
    // kanban #4110 (spec #4441): the wallet is asked for the payment tagged with this write-ahead - handed on: finished from it, nothing paid
    // again; never handed on: dropped and paid anew; the wallet cannot say: no new payment until the player's explicit second step
    const own = kept.federationId === federationId ? wallet : paidRecordWallet({ walletOf, wallets }, kept.federationId);
    const look = await paidRecordSubmittedFor(own, kept);
    if (look.state === 'submitted') {
      kept.submitted = look.submitted;
      let k = found.key;
      try { k = paidRecordPutIf(storage, found.key, kept); } catch { /* finished below all the same */ }
      return finishPurchase({ rec: kept, keptKey: k, storage, manifest, item, itemId, terms, wallet, federationId, walletOf, wallets, player, seats, fetch, again: true, nowMs });
    }
    // kanban #7968: without navigator.locks another page may be inside that payment right now - a write-ahead younger than 5 minutes is never
    // dropped, whatever the wallet's look says, "pay again" or not (a clock set back: young)
    const now = nowMs();
    if (!locks && now - youngSince(found.key, kept, now) < YOUNG_MS) return { ...no('payment', YOUNG_WHY), unsure: false };
    if (look.state !== 'not submitted' && !payAgain) return { ...no('payment', `${paidUnsureWhy('item', keptSat(kept))} (started ${new Date(Number(kept.boughtAtMs)).toISOString()}; ${look.why})`), unsure: true };
    paidRecordDropIf(storage, found.key, kept);   // kanban #3105: only this record, never one another tab wrote since
  }
  if (!item) return no('item', `"${manifest.gameName}" sells no item "${itemId}"`);
  // THE FEES THE SEATS CHECK WITH (kanban #4711, audit #1489 a20 d1-reorg-donate-1): an item on the reserves' terms was split at today's fees
  // (purchaseOutputsReserves without `fees`), while every seat checks it at feesAtHeight(its tip) - once an accepted fee proposal changed
  // itemNodesPct / itemReservesPct / itemDevsPct, every seat refused the paid record and the item never came. The fees in force are now read
  // from the game's seats first (GET /fees, one vote per seat, `reserveNeeded` alike - fetchFees, as the join and fee pages read them); the
  // split, the share choices and the price take them. Nothing is paid while the seats do not agree on them.
  if (!bondedKeys) { const c = newestCheckedCensus(); bondedKeys = c ? c.entries.map((e) => toHex(e.pubkey)) : null; }
  let fees = null;
  if (terms.reserves) {
    const f = await fetchFees({ nodes: seats, needed: reserveNeeded, fetcher: fetch, keys: bondedKeys && [...bondedKeys], verify });
    if (!f.ok) return no('fees', `nothing paid: the fees in force are not known yet (${f.why})`);
    // without a census one box's addresses are as many votes as it has (kanban #7857)
    if (!f.checked) return no('fees', 'nothing paid: this page could not check the network\'s census yet, so it cannot tell which seats named the fees');
    fees = f.fees;
  }
  const shares = terms.reserves ? itemDevChoices(fees) : terms.shares;
  if (devsPct === null || devsPct === undefined) devsPct = terms.reserves ? Math.max(...shares) : terms.defaultShare;
  if (!shares.includes(Number(devsPct))) return no('share', `a developers' share is one of ${shares.join(', ')} %`);
  // THE RESERVES' KEY FIRST: on the reserves' terms nothing is paid before five of the game's nodes name the
  // same reserve key for the federation the wallet pays from
  let reserveKey = null;
  if (terms.reserves) {
    const rk = await fetchReserveKey({ federationId: fromHex(federationId), nodes: seats, needed: reserveNeeded, fetcher: fetch });
    if (!rk.ok) return no('reserves', rk.why);
    reserveKey = rk.key;
  }
  const toMs = BigInt(nowMs() - 60000);                     // a minute back: the newest FINALs have reached every seat
  // kanban #3867: the page draws every round it credits (its curve: the page's ARENA_CURVE)
  if (!drawnOf) { const cv = curve || (typeof globalThis !== 'undefined' ? globalThis.ARENA_CURVE : null); if (cv) drawnOf = pageDrawOf({ seats, curve: cv, fetch }); }
  const got = await servedFromSeats({ seats, toMs, fetch, verify, bondedKeys, drawnOf });
  if (!got.ok) return no('served', got.why);
  let built;
  try {
    built = terms.reserves
      ? purchaseOutputsReserves({ priceSat: item.priceSat, servedKeys: got.served.nodes.map((n) => n.key), networkSet, gameSet, devsPct: Number(devsPct), reserveKey, fees })
      : purchaseOutputs({ priceSat: item.priceSat, servedKeys: got.served.nodes.map((n) => n.key), networkSet, gameSet, devsPct: Number(devsPct) });
  } catch (e) { return no('split', e.message); }
  // THE PAYMENT NAMES THE ITEM (kanban #1180): every contract's image commits to the buyer, the game, the item, its price and the served
  // window (purchaseImage), so this payment stands for this item's record alone
  const image = toHex(purchaseImage({ playerPubkey: player.pubkey, gameDevPubkey: manifest.gameDevPubkey, gameName: manifest.gameName, itemId, priceSat: item.priceSat,
    servedFromMs: got.served.fromMs, servedToMs: got.served.toMs }));
  // THE NODES ARE ASKED BEFORE A SAT LEAVES (kanban #7968): page and nodes each work out who served, and one answer that differs made every
  // node refuse a purchase already paid. Only a drawn purchase is judged by what the buyer brings, so only that one is asked about.
  const drawn = !!(got.speaks37 && terms.reserves);
  let yes = null;
  if (drawn) {
    const q = { gameDevPubkey: manifest.gameDevPubkey, gameName: manifest.gameName, itemId, priceSat: item.priceSat, gameId: gameIdOf(manifest), playerPubkey: player.pubkey,
      servedFromMs: got.served.fromMs, servedToMs: got.served.toMs, servedRoot: fromHex(got.served.root) };
    const body = JSON.stringify({ gameDevPubkey: dev, gameName: q.gameName, itemId, priceSat: String(item.priceSat), playerPubkey: toHex(player.pubkey), gameId: toHex(q.gameId), federationId,
      servedFromMs: Number(q.servedFromMs), servedToMs: Number(q.servedToMs), servedRoot: got.served.root, drawn: true, series: false, served: got.evidence });
    const bytes = new TextEncoder().encode(body).length;
    if (bytes > CHECK_BODY_MOST) return no('served', `Nothing was paid: the list of who served is too large to send to the nodes (${(bytes / 1048576).toFixed(1)} MB, at most ${CHECK_BODY_MOST / 1048576} MB).`);
    tell('asking');
    const asked = await askNodes({ seats, body, digest: purchaseCheckDigest(q), root: got.served.root, keys: bondedKeys, verify, fetch, retryMs: checkRetryMs });
    if (asked.enough) yes = asked.checked.length ? asked : null;   // none signed: no node knows the check
    else return no('served', whyNotKept(asked));
  }
  // WHAT IS OWNED IS NEVER PAID AGAIN (kanban #7968): read from the game's seats at this press - bought in another browser, or longer ago than
  // the rows reach. Not readable: nothing is paid. A paid record kept here is finished above without this read.
  if (ownedNow) {
    let owned;
    try { owned = await ownedNow(); } catch { return no('owned', UNREAD_WHY); }
    // one developer key, not one name: the seats are asked by the game's name, and a same-name game of another key sells its own items
    if (owned.some((o) => o.itemId === itemId && String(o.gameDev).toLowerCase() === dev)) return { ...no('owned', BOUGHT_WHY), owned: true };
  }
  // WRITTEN AHEAD (kanban #2274): the purchase is kept before the payment and again with its transaction the moment the federation
  // answers it, so a record the seats do not keep is handed again on the next press, never paid again. One that cannot be written pays nothing.
  const rec = { gameDevPubkey: dev, seats: [...(seats || [])], federationId, devsPct: Number(devsPct), servedFromMs: String(got.served.fromMs), servedToMs: String(got.served.toMs),
    servedRoot: got.served.root, drawn, reserveKey: reserveKey ? toHex(reserveKey) : null, reserveMsat: built.reserve ? String(built.reserve.msat) : null,
    outputs: built.outputs.length, boughtAtMs: String(nowMs()), submitted: null, body: null, mark: paidRecordMark(), ...(typeof wallet?.readBacks === 'function' ? { readBacks: wallet.readBacks() } : {}), paidMsat: terms.reserves && built.split && built.split.priceMsat != null ? String(built.split.priceMsat) : null,   // kanban #4711: at the fees in force
    // kanban #4811: what the record is built from is kept with the payment - the price, the terms and the version paid under - never read
    // again from a later manifest (a game update between payment and record named the new price over outputs that paid the old one)
    priceSat: String(item.priceSat), reserves: !!terms.reserves, gameId: terms.reserves ? toHex(gameIdOf(manifest)) : null,
    // kanban #7968: the nodes' yes and the list they signed it for, kept with the payment - what they were shown is not (some MB)
    ...(yes ? { checked: yes.checked, nodes: got.served.nodes.map(({ key, rounds }) => ({ key, rounds })) } : {}) };
  rec.submitTag = paidRecordTag(keptKey, rec);   // kanban #4110: the lock client keeps it with the transaction (paySubmittedFor)
  // kanban #3117: read again right before the write-ahead (the reads above awaited the seats) - another tab that wrote this purchase
  // meanwhile is never written over; nothing is paid, the next press goes on with that one
  // kanban #7968: nothing is awaited between these two looks and the write-ahead
  if (boughtRows(storage).some((r) => r.item === keptKey && nowMs() - r.at <= BOUGHT_ROW_MS)) return { ...no('payment', BOUGHT_WHY), owned: true };
  if (paidRecordFind(storage, keptKey)) return no('payment', 'nothing paid: another payment of this item was started meanwhile (another tab) - press Buy again to go on with it');
  try { paidRecordPut(storage, keptKey, rec); } catch (e) { return no('payment', `nothing paid: the purchase could not be written ahead (${e && e.message || e})`); }
  tell('paying');
  try {
    rec.submitted = JSON.parse(await wallet.paySubmit(JSON.stringify(built.outputs.map((o) => ({ pk: toHex(o.pk), msat: String(o.msat), image }))), rec.submitTag));
  } catch (e) {
    // kanban #4110 (spec #4441 point 3): a thrown paySubmit may still have handed the payment on - asked before anything is dropped
    const why = String(e && e.message || e);
    const look = await paidRecordSubmittedFor(wallet, rec);
    if (look.state === 'not submitted') { paidRecordDropIf(storage, keptKey, rec); return no('payment', why); }
    if (look.state !== 'submitted') return { ...no('payment', `${why}: ${paidUnsureWhy('item', keptSat(rec))}`), unsure: true };
    rec.submitted = look.submitted;
  }
  // kanban #3117: never over another tab's payment kept under the key since - beside it then, and finished under that key
  let ownKey = keptKey;
  try { ownKey = paidRecordPutIf(storage, keptKey, rec); } catch { /* the payment stands; the record is built and handed below */ }
  return finishPurchase({ rec, keptKey: ownKey, storage, manifest, item, itemId, terms, wallet, federationId, walletOf, wallets, player, seats, fetch, again: false, served: yes ? got.evidence : null, nowMs });
}

// THE PAID PURCHASE FINISHED (kanban #2274): its acceptance read back, the record signed and kept with its body, handed to every seat
// (kept when two keep it, #2420); dropped only then. A purchase kept from an earlier press goes on from where it stood - its body as it was.
async function finishPurchase({ rec, keptKey, storage, manifest, item, itemId, terms, wallet, federationId, walletOf = null, wallets = null, player, seats = null, fetch, again, served = null, nowMs = () => Date.now() }) {
  const no = (step, why) => ({ ok: false, step, why });
  const txid = rec.submitted.txid;
  // THE PURCHASE AS IT WAS PAID (kanban #4811, audit #1489 a20 d2-update-donate-1): a record finished after a game update was built from the
  // newest manifest - its price, its terms, its game id - over outputs split at the old price: no seat kept it, under either version, and
  // the item paid for never came. The write-ahead keeps them now; a record written before it falls back to the manifest given.
  const priceSat = rec.priceSat != null ? BigInt(rec.priceSat) : item ? item.priceSat : null;
  const reserves = rec.reserves != null ? !!rec.reserves : rec.reserveKey != null ? true : terms.reserves;
  if (!rec.body && priceSat === null) return no('item', `paid (transaction ${txid}), but "${manifest.gameName}" no longer sells "${itemId}" and the payment kept no price: nothing is paid again`);
  if (!rec.body) {
    // kanban #3116: the record's own federation's wallet reads its acceptance (or the guardians' refusal), whatever wallet the page picked to pay
    const own = rec.federationId === federationId ? wallet : paidRecordWallet({ walletOf, wallets }, rec.federationId);
    if (!own || typeof own.lockAccepted !== 'function') return no('record', `paid (transaction ${txid}) from federation ${rec.federationId.slice(0, 8)}: open that federation's wallet to finish the record, nothing is paid again`);
    let accepted;
    try { accepted = JSON.parse(await own.lockAccepted(JSON.stringify(rec.submitted))); } catch (e) {
      // REFUSED BY THE GUARDIANS IS NOT PAID (kanban #3081, feedback #360): the federation answered that it will not accept the transaction (an
      // input already spent - another tab of the same player merged those notes first): nothing was paid, so the record is dropped and the next
      // press builds a new payment. Before, it was kept as "paid, acceptance not read yet" and handed again forever; the item never came.
      const why = String((e && e.message) || e);
      if (/did not accept the lock transaction/i.test(why)) { paidRecordDropIf(storage, keptKey, rec);   // kanban #3105: only if the key still holds THIS refused payment
        return no('payment', `not paid: the federation refused the payment (${why.replace(/^.*did not accept the lock transaction:\s*/i, '').slice(0, 160)}) - press Buy again`); }
      return no('record', `paid (transaction ${txid}), its acceptance not read yet (${String(e && e.message || e)}): pressed again, it is read again, never paid again`); }
    const outs = accepted.donations || [];
    if (outs.length !== rec.outputs || !outs.every((d) => d.ids_match)) return no('payment', 'the federation does not hold the outputs as they were built');
    const record = { gameDevPubkey: manifest.gameDevPubkey, gameName: manifest.gameName, itemId, priceSat, devsPct: rec.devsPct, playerPubkey: player.pubkey,
      federationId: fromHex(rec.federationId), txid: fromHex(txid), servedFromMs: BigInt(rec.servedFromMs), servedToMs: BigInt(rec.servedToMs), servedRoot: fromHex(rec.servedRoot),
      outputs: outs.map((d) => ({ outIdx: Number(d.out_idx), pk: fromHex(d.recipient_pk), msat: BigInt(d.amount_msat) })), boughtAtMs: BigInt(rec.boughtAtMs),
      ...(reserves ? { gameId: rec.gameId ? fromHex(rec.gameId) : gameIdOf(manifest), reserveKey: fromHex(rec.reserveKey) } : {}), ...(rec.drawn ? { drawn: true } : {}) };   // kanban #3867: layout 37
    rec.body = JSON.stringify({ purchase: toHex(encodePurchase(record)), signature: toHex(player.sign(purchaseId(record))),
      ...(rec.checked ? { checked: rec.checked, nodes: rec.nodes } : {}) });   // kanban #7968
    rec.purchaseId = toHex(purchaseId(record));
    try { keptKey = paidRecordPutIf(storage, keptKey, rec); } catch { /* kanban #3117: never over another payment; handed below; a failed hand-over is then kept in nothing but this answer's retry */ }
  }
  // HANDED TO EVERY SEAT, KEPT ONLY WHEN TWO KEEP IT (kanban #2420): no longer the first seat that answers 200 - one lying seat listed
  // first said 200, dropped the record and never handed it on, the page said "bought" and no honest seat held the paid item
  // kanban #7968: the first hand-in brings the rounds as well, from memory only; a kept record is handed again with the yes and the list
  const body = served ? JSON.stringify({ ...JSON.parse(rec.body), served }) : rec.body;
  // what carries the rounds is as large as the check and has its time by size, never less than a hand-in has
  const timeoutMs = served ? Math.max(HAND_MS, checkMs(new TextEncoder().encode(body).length)) : HAND_MS;
  const { keptBy, last } = await handToSeats({ seats: paidRecordSeats(rec.seats, seats), door: 'item-purchase', body, fetch, timeoutMs });   // kanban #4707: today's seats too
  if (!keptBy) return { ok: false, step: 'record', paid: true, why: `${again ? 'an earlier purchase of this item was ' : ''}paid (transaction ${txid}), but no seat kept the record yet: ${last} - it is handed again, never paid again`,
    purchaseId: rec.purchaseId, txid, retry: rec.body };
  keptDrop(storage, keptKey, rec, nowMs());
  return { ok: true, purchaseId: rec.purchaseId, txid, priceSat, paidSat: rec.paidMsat ? BigInt(rec.paidMsat) / 1000n
    : priceSat === null ? null : itemPriceOn({ requiredProtocolVersion: reserves ? RESERVES_VERSION : 0 }, priceSat, rec.devsPct),
    devsPct: rec.devsPct, outputs: rec.outputs, keptBy, ...(again ? { earlier: true } : {}), ...(reserves ? { reserveKey: rec.reserveKey, reserveMsat: BigInt(rec.reserveMsat) } : {}) };
}

/** AT LOAD (kanban #2274): every kept paid record that has its signed body is handed again to the seats it names - and to `seats`, the
 *  seats the page names now (kanban #4707); the kept ones are dropped. Answers [{ key, ok, why }]. */
export async function resendPaidRecords({ storage, fetch, seats = null, nowMs = () => Date.now() }) {
  const said = [];
  for (const key of paidRecordKeys(storage)) {
    const rec = paidRecordGet(storage, key);
    if (!rec || !rec.body) continue;
    const { keptBy, last } = await handToSeats({ seats: paidRecordSeats(rec.seats, seats), door: key.startsWith(PAID_GIFT_PREFIX) ? 'donation-gift' : 'item-purchase', body: rec.body, fetch });
    if (keptBy) keptDrop(storage, key, rec, nowMs());
    said.push({ key, ok: !!keptBy, why: keptBy ? `kept by ${keptBy}` : last });
  }
  return said;
}

/**
 * THE ITEMS A PLAYER OWNS (GET /items): [{ id, gameName, itemId, ... }]. Kanban #1558: every seat is asked (15 s each) and the answers
 * are merged by purchase id - no longer the first seat's answer as it is, where one seat answering [] hid a purchase every other seat
 * keeps, or named a made-up one. A purchase is kept when two seats name it (one, when only one seat answered); the record kept is the
 * first seat's in list order.
 * Kanban #2421: agreement is on the record that matters (id, itemId, gameName), not the id alone - one seat naming the player's real
 * purchase id with another itemId was counted with the honest seats and its record kept, so the entry named an item never bought and
 * every seat refused it. A purchase of another game than the one asked is skipped; an id two variants both reach `need` for is not kept.
 */
// kanban #2802 (audit r21 client-2): GET /items was read whole - one seat's 64 MiB answer was pulled and parsed on the page's only thread
export const OWNED_ITEMS_BYTES_MAX = 4 * 1024 * 1024;
// ONE SEAT, ONE ANSWER (kanban #3575, audit client-a7-1-2): every list entry was a seat - a link naming http://liar.test and http://liar.test/
// gave one box the two answers `need` asks for, and its made-up purchase was signed into the entry (every honest seat refused the join). The
// list is now grouped into seats (seat-identity.js seatsOf: each source once, one host one seat unless each of its URLs proves a distinct key of
// the checked census - `keys`, default newestCheckedCensus; `verify` BIP-340), and a seat's answers are one answer, none when they disagree
const ownedRecordKey = (it) => JSON.stringify([it.id, String(it.itemId), String(it.gameName)]);
// A SERVED PURCHASE IS THE PLAYER'S OWN (kanban #4178, audit #1489 q90 collusion-client-1; the second half of #1558's fix idea): two colluding seats,
// each its own host, served one made-up record and `need` kept it - the entry then named a purchase every honest seat refuses, after the stake was
// locked. A record counts only when the purchase bytes it carries decode, hash to its id, name this player, its game and item, and (with the page's
// `verify`, BIP-340) carry the player's items-key signature over that id - only the player can make one, so no number of seats can invent it.
const servedPurchaseHolds = (it, player, verify) => {
  try {
    if (!/^[0-9a-f]+$/i.test(String(it.purchase)) || !/^[0-9a-f]{128}$/i.test(String(it.signature))) return false;
    const p = decodePurchase(fromHex(String(it.purchase).toLowerCase()));
    const id = purchaseId(p);
    if (toHex(id) !== String(it.id).toLowerCase() || toHex(p.playerPubkey) !== toHex(player)) return false;
    if (p.gameName !== it.gameName || p.itemId !== String(it.itemId)) return false;
    if (toHex(p.gameDevPubkey) !== String(it.gameDev || '').toLowerCase()) return false;   // kanban #4187: the developer it was bought from, as signed
    return typeof verify === 'function' ? !!verify(fromHex(String(it.signature).toLowerCase()), id, player) : true;
  } catch { return false; }
};
export async function ownedItems({ seats, player, gameName = null, fetch, keys = null, verify = null, heard = false }) {
  const groups = await seatsOf(seats || [], { keys: keys || censusKeyList(), verify, fetcher: fetch, ms: 15000 });
  const urls = groups.flatMap((g) => g.urls.map((u) => ({ g, u })));
  const perUrl = await Promise.all(urls.map(async ({ u: s }) => {
    try {
      const r = await fetch(`${String(s).replace(/\/$/, '')}/items?player=${toHex(player)}${gameName ? `&game=${encodeURIComponent(gameName)}` : ''}`, { signal: AbortSignal.timeout(15000) });
      if (!r.ok) return null;
      const items = (await readJsonUpTo(r, OWNED_ITEMS_BYTES_MAX)).items;   // kanban #2802: one seat's answer read up to a bound
      return Array.isArray(items) ? items.slice(0, 1000) : [];
    } catch { return null; }
  }));
  const answers = groups.map((g) => {
    const said = perUrl.filter((_, i) => urls[i].g === g);
    // the seat's word: its URLs' lists agree when they name the same records
    return seatVoice(said, (items) => (items ? JSON.stringify([...new Set(items.filter((it) => it && typeof it.id === 'string').map(ownedRecordKey))].sort()) : null));
  });
  const answered = answers.filter((a) => a);
  if (heard && !answered.length) throw new Error('no seat said what you own');   // kanban #7968: nobody heard is not "owns nothing"
  const need = answered.length >= 2 ? 2 : 1;
  const byRecord = new Map();
  for (const items of answered) {
    const seen = new Set();
    for (const it of items) {
      if (!it || typeof it.id !== 'string' || seen.has(it.id)) continue;
      if (gameName && it.gameName !== gameName) continue;     // kanban #2421: only the game asked
      if (!servedPurchaseHolds(it, player, verify)) continue;   // kanban #4178
      seen.add(it.id);
      const k = ownedRecordKey(it);
      const e = byRecord.get(k);
      if (e) e.n++; else byRecord.set(k, { it, n: 1 });
    }
  }
  // kanban #2421: one variant per purchase id reaches `need`, else the seats disagree on what was bought and none is kept
  const byId = new Map();
  for (const e of byRecord.values()) if (e.n >= need) byId.set(e.it.id, byId.has(e.it.id) ? null : e.it);
  return [...byId.values()].filter(Boolean);
}

/**
 * THE PLAYER'S ITEMS KEY: the same in every round, from the seed (protocol player-key.js itemsSecretFor) - it buys an
 * item and signs, per entry, that the entry plays with it. `curve` the page's (pointX, signSchnorr). Answers { secret, pubkey, sign }.
 */
export function itemsKeyFor(seed, curve) {
  const secret = itemsSecretFor(seed);
  const pubkey = curve.pointX(secret);
  return { secret, pubkey, sign: (digest) => curve.signSchnorr(digest, secret) };
}

/** WHAT A GAME'S ITEMS UNLOCK: its manifest's catalogue as { item id: unlock hex } ({} when it sells none). */
export function itemUnlocksOf(manifest) {
  const out = {};
  for (const it of (manifest && manifest.items) || []) out[it.id] = toHex(it.unlock);
  return out;
}

/**
 * THE SHOP OF A GAME: the items its newest manifest that sells any names, from the lobby's games (games.js fetchGames, one entry per
 * version) of that game. Answers { game, items: [{ id, name, priceSat }] } or null when no version sells anything.
 * `game` is the chosen tile ({ name, devKey }) or a game name.
 * ONE DEVELOPER KEY, NOT ONE NAME (kanban #2243, #1810 variant): #1810 keeps only manifests their own key signed, and any stranger
 * signs with a key of his own - one seat listing a same-name manifest under its own key, version + 1, took the shop of the honest
 * tile (its items, its price, its seats). A version of a game is a new manifest under the same developer key and name (§5,
 * oneTilePerGame's group), so the shop is the newest selling version of the tile's own key; for a bare name, the key of the
 * name's first game that names one (fetchGames' order, the tile the page chooses).
 */
export const devKeyOfGame = (g) => (g && (g.devKey || (g.manifest && g.manifest.gameDevPubkey && toHex(g.manifest.gameDevPubkey)))) || null;
export function gameDevKeyFor(games, game) {
  if (game && typeof game === 'object') return devKeyOfGame(game);
  const first = (games || []).find((g) => g && g.manifest && (g.name === game || g.manifest.gameName === game) && devKeyOfGame(g));
  return devKeyOfGame(first);
}
export function shopOf(games, game) {
  const gameName = game && typeof game === 'object' ? game.name : game;
  const devKey = gameDevKeyFor(games, game);
  const selling = (games || []).filter((g) => g && g.manifest && g.manifest.gameName === gameName && devKeyOfGame(g) === devKey
    && (g.manifest.items || []).length)
    .sort((a, b) => Number(b.manifest.version) - Number(a.manifest.version));
  if (!selling.length) return null;
  const chosen = selling[0];
  // kanban #7968: each item names its developer key - what is owned counts only with it (ShopItems)
  const gameDev = chosen.manifest.gameDevPubkey ? toHex(chosen.manifest.gameDevPubkey) : String(devKey);
  return { game: chosen, items: chosen.manifest.items.map((it) => ({ id: it.id, name: it.name, priceSat: it.priceSat, gameDev })) };
}

/**
 * THE ITEMS AN ENTRY PLAYS WITH (protocol 10): of the purchases this player owns (ownedItems) of the round's game, the
 * ones `use` names and the game sells, each with its owner's proof for THIS entry - the items key's signature over
 * entryItemDigest(round, the entry's per-round key, purchase). Sorted by item id, one purchase per item. [] on a round before
 * version 10, or with nothing to play with: the entry then names no items at all.
 */
export function entryItemsFor({ round, roundId, playerPubkey, owned, use = null, manifest, key }) {
  if (!(Number(round && round.protocolVersion) >= ITEMS_VERSION)) return [];
  const sells = itemUnlocksOf(manifest);
  // kanban #4187: a purchase of the round game's own developer only - a same-name game of another key sells the same item id, and every
  // honest seat refuses an entry naming that purchase (round.js: not one this seat keeps for this game) after the stake is locked
  const dev = manifest && manifest.gameDevPubkey instanceof Uint8Array ? toHex(manifest.gameDevPubkey) : null;
  const byItem = new Map();
  for (const o of owned || []) {
    if (!sells[o.itemId] || (use && !use.includes(o.itemId)) || byItem.has(o.itemId)) continue;
    if (dev && String(o.gameDev || '').toLowerCase() !== dev) continue;
    byItem.set(o.itemId, o);
  }
  return [...byItem.values()].sort((a, b) => (a.itemId < b.itemId ? -1 : 1)).map((o) => {
    const purchaseId = fromHex(o.id);
    return { itemId: o.itemId, purchaseId, ownerSig: key.sign(entryItemDigest({ roundId, playerPubkey, purchaseId })) };
  });
}

/** THE UNLOCKS A RUN STARTS WITH: an entry's items as its game's catalogue unlocks them, in the entry's order ([] for none). */
export function entryUnlocks(entry, manifest) {
  const sells = itemUnlocksOf(manifest);
  return ((entry && entry.items) || []).map((it) => sells[it.itemId]).filter(Boolean);
}
