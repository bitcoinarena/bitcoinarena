// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE WALLET FRAME (kanban #4895, spec ruling 14792; owner 2026-12-14: "a bad node must never take more than its bond", and seamless play).
//
// The seed, the main balance and the wallet connection (NWC) never leave the TRUSTED ORIGIN - the origin of the login page the player came from:
// arena-verify.github.io, or the player's own copy (SELF-HOST.md: an own web server, an IPFS gateway, localhost). Nothing here names an origin;
// the login page hands its own to the node page, and the node page frames wallet.html from that origin. Inside the node's page the frame:
//
//   - talks only to its parent, and only when the parent's origin is one of the nodes the login page verified (handed over at pairing);
//   - answers the lobby's few asks over postMessage (each side names the other's origin as targetOrigin): hello, balance, pockets, pocket.fund,
//     pocket.return, pocket.spent, pocket.session, pay;
//   - funds a POCKET for one paid entry only: the round's seats (the committee the frame itself checked, never the node's word) sign a pocket
//     ticket for this hoster - the node of the parent's origin, never a hoster the page names - and only a threshold of them is funded against;
//     the amount is the entry's stake and fees, at most the player's own limit (arena-protocol pocket.js);
//   - shows the WHOLE balance: main wallet + open pockets, "x sat in play this round" (owner 2026-12-14).
//
// PAIRING, IN THE SAME TAB (storage partitioning: a frame's storage is kept apart per top site, so the frame at seat1 starts empty; the steps
// live in wallet-page.js, kanban #5089): an earlier pairing kept in the frame's own partitioned storage; else the sealed wallet the hand-over
// left at the node (ciphertext only), opened by the wallet key in the trusted origin's cookie (walletKeyOf / openSealedWallet), after the
// Storage Access API where third-party cookies are blocked; refused, the player's tap opens the login page as the pairing popup (pairPopupUrl,
// a 'paired' message to this frame, our own origin as target). A login tab that opened this one (top.opener) is still asked too - a hostile
// node can cut the opener, never read the answer. What the frame gets stays in its partitioned storage, which the node cannot read.
//
// THE LOBBY (pocket-lobby.js, kanban #4895 part 4): with the flag on the hand-over carries no seed and no wallet connection; the lobby runs
// on a session seed made at the node origin, whose wallet is the pocket, mounts this frame (mountWalletFrame) and asks it for the balance,
// deposits and each entry's pocket; what the pocket still holds afterwards goes back here (receive).
import { toHex, fromHex, sha256 } from '../../arena-protocol/src/hash.js';
import { decodeRoundContract, decodeEntryContract, entryId, roundId } from '../../arena-protocol/src/contracts.js';
import { decodeBolt11 } from '../../arena-protocol/src/bolt11.js';
import { signsPaidEntry } from '../../arena-protocol/src/constants.js';
import { MIN_ORDER_MSAT, MAX_ORDER_MSAT } from '../../arena-protocol/src/order-book.js';
import { dayEntryPlayerDigest, pocketEntryDigest } from '../../arena-protocol/src/entry-proof.js';
import { refundKeyOf } from '../../arena-protocol/src/stake-lock.js';
import { pocketAmountFor, pocketTicketId, pocketTicketToJson, pocketTicketFromJson, pocketTicketStands, pocketThreshold, POCKET_ISSUE_SKEW_MS, pocketScopeDigest, pocketScopeStands, wholeBalance, POCKET_HOST_FULL, POCKET_ORDERS } from '../../arena-protocol/src/pocket.js';

export const WALLET_FRAME_PROTO = 'arena-wallet/1';
// THE PAIRING MESSAGES BY NAME (kanban #5088): their kinds and the one builder of a 'paired' message, used by the login page and its popup alike
export const WALLET_MSG = Object.freeze({ state: 'state', sealed: 'sealed', paired: 'paired' });
/** THE ONE PAIRING MESSAGE (kanban #5088, review #4916 F3): the seed, the wallet connection, the verified nodes and the federation (and the
 *  popup's wallet key, kanban #4895), to a frame of our origin only. */
export const pairedMessage = (p, nonce = null) => ({ proto: WALLET_FRAME_PROTO, t: WALLET_MSG.paired, ...(nonce === null ? {} : { nonce: String(nonce || '') }),
  seed: p.seedHex, nwc: p.nwc || null, nodes: p.nodes || [], federation: p.federation || null, ...(p.before ? { before: p.before } : {}), ...(p.elsewhere ? { elsewhere: true } : {}), ...(Number.isSafeInteger(p.made) ? { made: p.made } : {}),
  ...(/^[0-9a-f]{64}$/.test(String(p.walletKey || '')) ? { walletKey: p.walletKey } : {}) });
/** How long the lobby waits for one answer of the frame (a pocket's tickets ask every seat). */
export const WALLET_CALL_MS = 20000;
/** THE ASKS THAT TALK TO THE FEDERATION OR EVERY SEAT (kanban #5540): funding a pocket (federation spend + a ticket from every seat), its key,
 *  a payment, a give-back and a collect took longer than WALLET_CALL_MS on a loaded testnet (devnet RPS pocket round 0a7c0b52, 12-18: player B
 *  refused with "the wallet did not answer" while the frame was still funding). They wait this long; the plain reads keep WALLET_CALL_MS. */
export const WALLET_LONG_CALL_MS = 90000;
export const WALLET_LONG_ASKS = Object.freeze(['pocket.fund', 'pocket.key', 'pocket.return', 'pocket.dayconsent', 'pocket.entry', 'pocket.paidentry', 'pay', 'collect', 'deposit', 'receive', 'place']);
/** A pocket's notes leave the main wallet at most this long after they were asked for (the lobby waits WALLET_LONG_CALL_MS); not confirmed this long after they left, they are taken back. */
export const POCKET_SEND_MS = 60000, POCKET_TAKE_BACK_MS = 120000;
/** Each seat is asked for its ticket signature at most this long; a threshold answering is enough. */
export const POCKET_TICKET_ASK_MS = 6000;

/** THE FRAME'S LOCK CLIENT BROKE (kanban #6823): said while the frame loads itself again, and when it broke once more soon after. */
export const WALLET_STOPPED = 'Your wallet stopped and is opening again. Nothing is paid until it is open.';
export const WALLET_STOPPED_AGAIN = 'Your wallet could not be opened. Please reload the page.';
const NO_ANSWER = 'the wallet did not answer';

/** An origin as compared here: scheme://host[:port], lower case; null for anything else. */
export function walletOriginOf(u) {
  try { const x = new URL(String(u)); if (x.protocol !== 'https:' && x.protocol !== 'http:') return null; return x.origin.toLowerCase(); } catch { return null; }
}

/** THE LOGIN PAGE'S ORIGINS (kanban #6937): a wallet frame, a login address and a way back are taken only from these - the same list stands in index.html
 *  (ARENA_OUR_LOGIN) and verify-sw.html. On a page of this device itself (a devnet) this device's login page counts too. A copy hosted elsewhere does not. */
export const LOGIN_ORIGINS = Object.freeze(['https://arena-verify.github.io']);
const nearHost = (u) => { try { return /^(localhost|127\.0\.0\.1|\[::1\])$|\.localhost$/.test(new URL(String(u)).hostname); } catch { return false; } };
export function ourLogin(u, here = globalThis.location ? globalThis.location.href : '') {
  const o = walletOriginOf(u);
  return !!o && (LOGIN_ORIGINS.includes(o) || (nearHost(o) && nearHost(here)));
}

/** The address of the trusted origin's file next to the login page: `trusted` is the login page's directory URL (its origin + path). */
export function trustedFile(trusted, file) {
  const base = new URL(String(trusted)); if (!base.pathname.endsWith('/')) base.pathname = base.pathname.replace(/[^/]*$/, '');
  return new URL(file, base).href;
}

/**
 * ASK THE ROUND'S SEATS FOR A POCKET TICKET (each seat's POST /pocket-ticket, all at once). `seats` [{ pubkey hex, endpoint }]; `signTicket(id)`
 * the player's BIP-340 signature (hex). Resolves once `need` seats signed or every seat answered: { sigs: [{ seat, sig }], full, refusals, held, issueOff }
 * (`held` the tickets named by seats that hold another one of this round key, `issueOff` how many take its issue time no more).
 */
export async function askPocketTicket({ ticket, seats, need, signTicket, verify = null, fetcher = fetch, ms = POCKET_TICKET_ASK_MS }) {
  // A SIGNATURE COUNTS ONCE IT VERIFIES (kanban #6160): one seat's junk made up the number, the last honest seat was not waited for, and every pocket was refused
  const signs = (s, j) => { if (!verify) return true; try { return verify(fromHex(String(j.sig)), id, fromHex(String(s.pubkey))) === true; } catch { return false; } };
  const id = pocketTicketId(ticket), body = JSON.stringify({ ticket: pocketTicketToJson(ticket), playerSig: await signTicket(id) });
  const sigs = [], refusals = [], held = []; let full = false, belowVersion = false, issueOff = 0;
  await new Promise((resolve) => {
    let left = seats.length; if (!left) resolve();
    const done = () => { if (--left <= 0 || sigs.length >= need) resolve(); };
    for (const s of seats) {
      const ctl = typeof AbortController === 'function' ? new AbortController() : null;
      const t = setTimeout(() => ctl && ctl.abort(), ms);
      Promise.resolve().then(() => fetcher(`${String(s.endpoint).replace(/\/+$/, '')}/pocket-ticket`, { method: 'POST', headers: { 'content-type': 'application/json' }, body, ...(ctl ? { signal: ctl.signal } : {}) }))
        .then(async (r) => { let j = null; try { j = await r.json(); } catch { j = null; }
          if (j && j.ok && String(j.seat).toLowerCase() === String(s.pubkey).toLowerCase() && j.id === toHex(id) && signs(s, j)) sigs.push({ seat: String(j.seat).toLowerCase(), sig: String(j.sig) });
          else { if (j && j.full) full = true; if (j && j.belowVersion) belowVersion = true; if (j && j.issueOff) issueOff += 1; if (j && j.held && typeof j.held === 'object') held.push(j.held); refusals.push(`${s.pubkey.slice(0, 8)}: ${(j && j.why) || `HTTP ${r.status}`}`); } })
        .catch((e) => refusals.push(`${String(s.pubkey).slice(0, 8)}: ${e && e.name === 'AbortError' ? 'no answer' : (e && e.message) || e}`))
        .finally(() => { clearTimeout(t); done(); });
    }
  });
  return { id, sigs, full, belowVersion, refusals, held, issueOff };
}

/** The refusal when a ticket was funded already (#5152 F3): the page asks again with another order (another round key, another ticket). */
/** How long the frame waits for one seat's word on a pocket's lock (pocket.spent, kanban #5086). */
export const POCKET_LOCK_READ_MS = 8000;
/**
 * THE PLAYER'S LOCK IN THE ROUND, AS THE ROUND'S SEATS SAY (spec ruling on #5086, 2026-12-18): the frame asks each seat of the committee it
 * checked itself - never the hoster, never the node page - for the locks it verified under `refundHex` (GET /stake-lock, the read the lobby's
 * findLock makes). -> { seen, asked }: how many distinct seats named such a lock. A seat that does not answer, or answers something that is not
 * a list of locks under that refund key, names none.
 */
export async function seatsSawLock({ seats, roundHex, refundHex, fetcher = fetch, ms = POCKET_LOCK_READ_MS }) {
  const bySeat = new Map();
  for (const s of seats || []) { const k = String((s && s.pubkey) || '').toLowerCase(); if (/^[0-9a-f]{64}$/.test(k) && s.endpoint && !bySeat.has(k)) bySeat.set(k, String(s.endpoint).replace(/\/+$/, '')); }
  const said = await Promise.all([...bySeat.values()].map(async (base) => {
    try {
      const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(ms) : undefined;
      const r = await fetcher(`${base}/stake-lock?round=${roundHex}&refund=${refundHex}`, signal ? { signal } : {});
      if (!r || r.status !== 200) return false;
      const j = await r.json();
      return Array.isArray(j) && j.some((l) => l && typeof l === 'object' && l.fields && typeof l.fields === 'object'
        && String(l.fields.refundPk || '').toLowerCase() === refundHex && typeof l.outpoint === 'string' && /^[0-9a-f]{64}:\d+$/.test(l.outpoint));
    } catch { return false; }
  }));
  return { seen: said.filter(Boolean).length, asked: bySeat.size };
}

/** Said when a pocket's notes were already spent (kanban #5414): this copy of the main wallet was behind another node's. Short: the page cuts at 140 characters. */
export const NOTES_STALE = 'your wallet was used elsewhere and is being restored here now: nothing was staked. Play the next round once it is done';
export const POCKET_TRY_NEXT = 'Your first try in this round did not reach enough nodes. Nothing was paid: tap again';
/** Only a round whose entry stays open this much longer is tried again under the next order. */
export const POCKET_NEXT_ORDER_MS = 15 * 60 * 1000;
export const TICKET_FUNDED = 'this pocket ticket was funded already - the seats count it once; ask with another order';
// HOW MANY SEATS MUST SPEAK (kanban #6157): the number the checked committee brings, never one read off the contract the page handed in. Where a checked
// seating holds fewer seats than slots, the hoster among them, all the others: with the hoster still as many as the threshold
const needOf = (cm, hoster) => {
  const keys = cm.seats.map((s) => s.pubkey.toLowerCase());
  return cm.need ? (cm.seated ? Math.min(cm.need, keys.filter((k) => k !== hoster).length) : cm.need) : pocketThreshold({ nodes: keys.map(fromHex) });
};
const fundedOnce = (rec) => !!rec && (rec.state === 'funding' || rec.state === 'funded');
const notesHash = (ecash) => toHex(sha256(new TextEncoder().encode(String(ecash))));

/**
 * THE TICKETS THIS WALLET FUNDED (state machine audit #5152 F3/F5): ticket id -> { state funding | funded | unsent | returned, round, amountMsat,
 * paidMsat, notes (hash of the notes sent), at, entryId (the one entry signed for it, pocket.entry) }. Over `store` ({ getItem, setItem }: the login origin's localStorage, which every tab and every
 * frame of that origin at one node shares) it is read fresh on every ask, so a reloaded frame or another tab sees what was sent; without a
 * store it lives in memory. Old entries (past the round's close + a day) are dropped when it grows past 500.
 */
export function pocketLedger(store = null, { key = 'arena.wallet.tickets', now = () => Date.now() } = {}) {
  const mem = new Map();
  const read = () => { if (!store) return mem; try { return new Map(Object.entries(JSON.parse(store.getItem(key) || '{}'))); } catch { return new Map(); } };
  const write = (m) => {
    if (!store) return;
    let e = [...m.entries()];
    if (e.length > 500) { const asked = e.filter(([, r]) => r.state === 'asked').slice(0, -50).map(([id]) => id); e = e.filter(([id]) => !asked.includes(id)); }   // the ones only asked for go first
    if (e.length > 500) e = e.filter(([, r]) => fundedOnce(r) || !(Number(r.at) < now() - 7 * 86_400_000)).slice(-500);
    store.setItem(key, JSON.stringify(Object.fromEntries(e)));
  };
  return {
    get: (id) => { const r = read().get(String(id)); return r ? { ...r } : null; },
    /** Did notes leave for this round, or may they have? (written before they do) */
    paidRound: (ridHex, order = null) => [...read().values()].some((r) => r && fundedOnce(r) && r.round === ridHex && (order === null || !Number.isInteger(r.order) || r.order === order)),
    set: (id, rec) => { const m = read(); m.set(String(id), { ...rec }); write(m); },
  };
}

/** One ask at a time per name within this page (the in-memory lock; the wallet page passes navigator.locks, which every tab shares). */
export function inRealmLock() {
  const tails = new Map();
  return (name, fn) => {
    const prev = tails.get(name) || Promise.resolve();
    const run = prev.then(fn, fn);
    const tail = run.then(() => {}, () => {});
    tails.set(name, tail);
    tail.then(() => { if (tails.get(name) === tail) tails.delete(name); });
    return run;
  };
}
/** navigator.locks as a lock (exclusive per name across every tab of the origin), or the in-memory one where the browser has none. */
export function sharedLock(nav = globalThis.navigator) {
  const own = inRealmLock();
  if (!nav || !nav.locks || typeof nav.locks.request !== 'function') return own;
  return (name, fn) => nav.locks.request(name, { mode: 'exclusive' }, () => fn());
}
/** Many shared holders or one exclusive per name, first come first served, so that a waiting exclusive holds back the shared asks that come after it. An aborted `signal` leaves the queue. */
export function inRealmPlaceLock() {
  const names = new Map();
  const pump = (name) => {
    const s = names.get(name); if (!s) return;
    while (s.queue.length && !s.alone && (s.queue[0].mode === 'shared' || !s.shared)) s.queue.shift().grant();
    if (!s.queue.length && !s.shared && !s.alone) names.delete(name);
  };
  return (name, { mode = 'exclusive', signal } = {}, fn) => new Promise((ok, no) => {
    if (signal && signal.aborted) { no(signal.reason); return; }
    const s = names.get(name) || { queue: [], shared: 0, alone: false }; names.set(name, s);
    const gone = () => { s.queue.splice(s.queue.indexOf(w), 1); no(signal.reason); pump(name); };
    const w = { mode, grant: () => {
      if (signal) signal.removeEventListener('abort', gone);
      if (mode === 'shared') s.shared += 1; else s.alone = true;
      Promise.resolve().then(fn).finally(() => { if (mode === 'shared') s.shared -= 1; else s.alone = false; pump(name); }).then(ok, no);
    } };
    if (signal) signal.addEventListener('abort', gone, { once: true });
    s.queue.push(w); pump(name);
  });
}
const realmPlaces = inRealmPlaceLock();
/** The lock of the wallet's place (kanban #7202): navigator.locks in the two modes, which every tab shares, or the in-memory one of this page. */
export function placeLock(nav = globalThis.navigator) {
  if (!nav || !nav.locks || typeof nav.locks.request !== 'function') return realmPlaces;
  return (name, { mode = 'exclusive', signal } = {}, fn) => nav.locks.request(name, signal ? { mode, signal } : { mode }, () => fn());
}

/**
 * THE FRAME'S SIDE. `nodes` the verified nodes [{ node hex, endpoint }] the login page handed over (the parent must be one of them);
 * `parentOrigin` the frame's parent's origin as the browser reports it (location.ancestorOrigins[0], else document.referrer's);
 * `wallet` { balanceMsat(), sendEcash(msatStr) -> JSON { ecash }, receiveEcash(ecash) -> JSON { state } } - the main wallet (the lock client);
 * `identity` { pubkey (32), sign(digest) -> 64 bytes } - the player's key; `committeeOf(contract, roundIdHex)` -> { ok, seats: [{ pubkey hex,
 * endpoint }] } the round's committee as the frame checked it; `nwc` { pay(bolt11) } or null; `playerMostMsat` the player's own limit or null.
 * `handle(data, origin)` answers one ask (a promise of the reply, or null for a message that is not ours).
 */
// `keys` (kanban #4895 protocol 42; frame-signed entries): { roundKey(roundId 32 bytes, order) -> { pubkey, sign(digest) } the entry's round key made
// from the seed HERE (the node page never holds it: the round's payout, its stake back and its refund are made to this key, so only this frame
// collects them - into the main wallet); claimKey(hoster 32 bytes) -> { pubkey } (pocket.js pocketClaimSecret); consent(roundId, entryKey) ->
// { identityPubkey, identitySig } the identity's consent the entry names (join.js entryIdentityFor) }. Without `keys` the ticket names the identity
// key as before (a frame of an older page). `collect({ contract, roundId, order })` collects what a round owes this frame's round key into the
// main wallet; `over`: the lobby says its join ended without an entry (kanban #7819). `onPockets(map)` is told after every change, so the pockets outlive a reload (review #4916 F2).
export function walletFrameServer({ nodes, parentOrigin, wallet, identity, committeeOf, verify, nwc = null, playerMostMsat = null, fetcher = fetch, now = () => Date.now(),
  askTicket = askPocketTicket, pockets: keptPockets = undefined, keys = null, collect = null, onPockets = () => {}, ledger = pocketLedger(), lock = inRealmLock(),
  parentWindow = null, persist = () => {}, dues = null, takeLock = null, sent = null, earlier = null }) {
  const parent = walletOriginOf(parentOrigin);
  const hosterOf = new Map((nodes || []).map((n) => [walletOriginOf(n.endpoint), String(n.node).toLowerCase()]).filter(([o, k]) => o && /^[0-9a-f]{64}$/.test(k)));
  const hoster = parent ? hosterOf.get(parent) || null : null;
  // round hex -> { round, amountMsat, state, ticketId, scope, paidMsat, ticket, order, contract }; kanban #5087: the caller's own map when given, so
  // a server built again (a newer node list) keeps the pockets in play, their paid amounts and the one-pocket-a-round rule (#5382)
  const pockets = keptPockets instanceof Map ? keptPockets : new Map();
  // A WALLET THAT CANNOT BE READ IS SAID SO (kanban #5095, review #4916 F10): it answered main 0 before, and the player saw a balance of 0 for a wallet that failed to open
  const balance = async () => {
    const now0 = wallet.restoring ? wallet.restoring() : null; if (now0) return { ok: false, why: now0, restoring: true };
    if (wallet.checked) await wallet.checked();   // kanban #7593: whether another copy of the wallet was used since
    const busy = wallet.restoring ? wallet.restoring() : null; if (busy) return { ok: false, why: busy, restoring: true };   // said at once, not after the restore (kanban #5414)
    let main;
    try { main = BigInt(await wallet.balanceMsat()); } catch (e) { return { ok: false, why: `the wallet could not be read: ${(e && e.message) || e}` }; }
    const b = wholeBalance({ mainMsat: main, pockets: [...pockets.values()] });
    const note = wallet.note ? wallet.note() : null;   // kanban #6824
    return { ok: true, mainMsat: String(b.mainMsat), pocketMsat: String(b.pocketMsat), totalMsat: String(b.totalMsat), line: b.line, ...(note ? { note } : {}), ...(wallet.federation && wallet.federation() ? { federation: wallet.federation() } : {}) };   // kanban #7202: where the lobby's rest belongs
  };
  // kanban #5087 / review #4916 F2: the pockets kept over a reload after every change (the caller's hooks: onPockets(map) and persist())
  const saved = () => { try { onPockets(pockets); } catch { /* kept for this visit only */ } try { persist(); } catch { /* kept for this visit only */ } };
  const withBalance = async (o) => { saved(); const b = await balance(); return b.ok ? { ...o, balance: b } : o; };
  const HEX64F = /^[0-9a-f]{64}$/;
  const orderOf = (o) => { const n = Number(o ?? 0); return Number.isInteger(n) && n >= 0 && n <= 0xffffffff ? n : null; };
  // AN ENTRY'S ORDER IS ONE THE CLAIM LOOKS FOR (kanban #6205): the page names it, and a pocket funded under a higher one could never be claimed back from the
  // host's slashed bond (pocket-claims.js finds the ticket's key among the first POCKET_ORDERS)
  const entryOrderOf = (o) => { const n = orderOf(o); return n !== null && n < POCKET_ORDERS ? n : null; };
  // THE ENTRY'S ROUND KEY, HELD HERE (frame-signed entries, kanban #4895): with `keys`, else the identity (an older page's frame)
  const roundKeyOf = (rid, order) => (keys ? keys.roundKey(rid, order) : identity);
  const consentOf = (rid, k) => (keys && typeof keys.consent === 'function' ? keys.consent(rid, k.pubkey) : null);
  const refuse = (why, extra = {}) => ({ ok: false, why, ...extra });
  // ONE POCKET AN ENTRY (kanban #7307; one a round until then, so a second order in one market window had none): held under pocketKey, the round and its order. An ask of an older lobby names the
  // round alone: the newest pocket of it that is funded, else the newest. Notes given back go by the notes themselves (pocketOfNotes)
  const pocketsOf = (round) => { const r = String(round || '').toLowerCase(); return [...pockets.values()].filter((p) => p.round === r); };
  const pocketAt = (round, order) => { if (order !== undefined && order !== null) return pockets.get(pocketKey(String(round || ''), order)); const all = pocketsOf(round); return all.filter((p) => p.state === 'funded').pop() || all.pop(); };
  const pocketOfNotes = (round, ecash) => { const h = typeof ecash === 'string' && ecash ? notesHash(ecash) : null; return h ? pocketsOf(round).find((p) => p.ticketId && (ledger.get(p.ticketId) || {}).notes === h) : undefined; };
  const onlyOne = (round) => { const all = pocketsOf(round); return all.length === 1 ? all[0] : undefined; };   // which of two is never guessed
  const pocketBack = (round, order, ecash) => (order !== undefined && order !== null ? pocketAt(round, order) : pocketOfNotes(round, ecash) || onlyOne(round));
  async function fundPocket(c, rid, ridHex, amount, session, n, hexContract, confirms, askedMs) {   // kanban #5382: the body of pocket.fund once its place is taken
      const cm = await committeeOf(c, ridHex);
      if (!cm || !cm.ok) return refuse(`the round's seats could not be checked: ${(cm && cm.why) || 'no answer'}`);
      // NEVER MORE THAN THE HOST'S BOND IN ONE POCKET (kanban #6157): the seats' own rule, held here too - they may be colluding
      if (typeof cm.mostMsat === 'function' && amount.amountMsat > cm.mostMsat(hoster)) return refuse(POCKET_HOST_FULL, { full: true });
      // THE TICKET NAMES THE ENTRY'S ROUND KEY (made here) AND THIS PLAYER'S CLAIM KEY AT THIS HOSTER (protocol 42, #4894 spec 14810 point 2)
      const rk = roundKeyOf(rid, n);
      const claimKey = keys && typeof keys.claimKey === 'function' ? keys.claimKey(fromHex(hoster)).pubkey : identity.pubkey;
      // THE TICKET SIGNS ITS ISSUE TIME (spec ruling #5226 comment 15743, kanban #5247): the time this frame asks at; each seat signs it only within
      // 2 minutes of its own clock
      // THE SAME TICKET IS ASKED FOR AGAIN WHILE A SEAT STILL TAKES ITS ISSUE TIME (kanban #6409, #7020): with too few seats there the first time (a roll), a second try with a time of its own was
      // signed by the seat that had come back alone, while the others held the first one: 4 against 1, until the round's entry closed
      const askRow = `ask:${ridHex}:${n}`, askedAt = Number((ledger.get(askRow) || {}).issuedMs) || 0, again = askedAt > 0 && now() >= askedAt && now() - askedAt < POCKET_ISSUE_SKEW_MS - 15000;
      let ticket = { hoster: fromHex(hoster), round: rid, player: rk.pubkey, claimKey, amountMsat: amount.amountMsat, expiryMs: BigInt(c.entryCloseMs), issuedMs: BigInt(again ? askedAt : now()) };
      if (!again) { try { ledger.set(askRow, { state: 'asked', issuedMs: Number(ticket.issuedMs), at: now() }); } catch { /* asked anew the next time */ } }
      // ONE TICKET IS FUNDED ONCE (state machine audit #5152 F3): the seats count a ticket id once, so the frame never sends a second pocket on it
      // - unless the first came back whole (the very notes it sent, taken as new: pocket.return). Kept in storage every tab of this origin shares.
      let tid = toHex(pocketTicketId(ticket));
      if (fundedOnce(ledger.get(tid))) return refuse(TICKET_FUNDED, { funded: true });
      // kept before a seat is asked: a ticket the seats hold and this ledger does not know was asked for before the ledger was lost, and may have been paid
      try { ledger.set(tid, { ...ledger.get(tid), state: (ledger.get(tid) || {}).state || 'asked', at: now() }); } catch { /* not kept: a second ask of it then counts as paid */ }
      const need = needOf(cm, hoster), seats = cm.seats.filter((s) => s.pubkey.toLowerCase() !== hoster);
      let asked = await askTicket({ ticket, seats, need, signTicket: async (id) => toHex(await rk.sign(id)), verify, fetcher });
      // THIS ROUND KEY'S TICKET, SIGNED BEFORE (a retry, a reload, another tab): a seat answers the one it holds; the same ticket in every field but
      // the issue time is asked again once, with the issue time the seats signed - and it is the same ticket for the funded-once ledger
      const same = (j) => { try { const h = pocketTicketFromJson(j); return toHex(h.hoster) === hoster && toHex(h.round) === ridHex && toHex(h.player) === toHex(rk.pubkey)
        && toHex(h.claimKey) === toHex(claimKey) && h.amountMsat === amount.amountMsat && h.expiryMs === BigInt(c.entryCloseMs) ? h : null; } catch { return null; } };
      // THE ISSUE TIME MOST SEATS NAME (kanban #6207): `held` is unsigned, and one seat's made-up time, sent first, was the only one asked again
      const named = asked.sigs.length < need ? (asked.held || []).map(same).filter(Boolean) : [], told = (h) => named.filter((x) => x.issuedMs === h.issuedMs).length;
      const earlier = named.sort((a, b) => told(b) - told(a))[0] || null;
      if (earlier && earlier.issuedMs !== ticket.issuedMs) {
        ticket = earlier; tid = toHex(pocketTicketId(ticket));
        if (fundedOnce(ledger.get(tid))) return refuse(TICKET_FUNDED, { funded: true });
        asked = await askTicket({ ticket, seats, need, signTicket: async (id) => toHex(await rk.sign(id)), verify, fetcher });
        // A TICKET THE SEATS HOLD AND THIS FRAME DOES NOT KNOW COUNTS AS PAID: a browser may forget the ledger, and the seats count a ticket once. On the signatures of as many seats as
        // a ticket needs, never on fewer: a time one seat makes up uses up no order
        if (!ledger.get(tid) && pocketTicketStands(ticket, asked.sigs, { seats: cm.seats.map((s) => s.pubkey), need, verify }).ok) return refuse(TICKET_FUNDED, { funded: true });
      }
      if (asked.sigs.length === 0 && asked.belowVersion) return refuse('that round is below protocol 42: no pocket ticket is signed for it', { belowVersion: true });
      const st = pocketTicketStands(ticket, asked.sigs, { seats: cm.seats.map((s) => s.pubkey), need, verify });
      if (!st.ok) {
        // NO TRY AFTER THIS ONE CAN REACH ENOUGH SEATS (kanban #6409, #7020): those that did not sign take its issue time no more, or hold another ticket of this round key. A ticket of the next
        // order can (another round key) - when enough seats are there, and only in a round that stays open: in a short one the next round is nearer, and its few places are not used up
        if (!asked.sigs.length && !asked.held.length) { try { ledger.set(askRow, { state: 'asked', issuedMs: 0, at: now() }); } catch { /* the same time once more */ } }   // no seat has it: the next try names a time of its own
        const never = asked.held.length + (Number(asked.issueOff) || 0);
        const next = !asked.full && asked.sigs.length > 0 && seats.length - never < need && asked.sigs.length + never >= need && Number(c.entryCloseMs) - now() > POCKET_NEXT_ORDER_MS && n + 1 < POCKET_ORDERS;
        // a ticket the seats hold and this browser knows nothing of may have been paid before it forgot: said as that, not as "nothing was paid"
        if (next && !ledger.get(tid)) return refuse(TICKET_FUNDED, { funded: true });
        return refuse(asked.full ? POCKET_HOST_FULL : next ? POCKET_TRY_NEXT : st.why, { full: asked.full, refusals: asked.refusals.slice(0, 7), ...(next ? { next: true } : {}) });
      }
      // NOTHING LEAVES FOR A LOBBY THAT NO LONGER WAITS (kanban #5414): the wallet open first, then the time
      if (wallet.ready) { try { await wallet.ready(); } catch (e) { return refuse(`your wallet did not open: ${(e && e.message) || e}. Nothing was paid`); } }
      const late = () => now() - askedMs > POCKET_SEND_MS || !(BigInt(now()) < BigInt(c.entryCloseMs)), TOO_LATE = 'your wallet took too long for this round: nothing was paid. Try again';
      if (late()) return refuse(TOO_LATE);
      // WRITE AHEAD, UNDER THE LOCK EVERY TAB SHARES (#5152 F3): the ticket is marked before the notes leave; two asks (or two tabs) cannot both pass
      const took = await lock(`arena-pocket-ticket-${tid}`, async () => {
        if (fundedOnce(ledger.get(tid))) return { ok: false };
        // AGAIN AFTER THE WAIT FOR THE LOCK (kanban #7202): a take-back of an earlier send of this ticket holds it for as long as its wallet call takes
        if (late()) return { ok: false, late: true };
        const signed = ledger.get(tid)?.entryId;   // a ticket funded again after its notes came back still has its one entry
        ledger.set(tid, { state: 'funding', round: ridHex, order: n, amountMsat: String(amount.amountMsat), paidMsat: '0', at: now(), ...(signed && { entryId: signed }) });
        return { ok: true };
      });
      if (took.late) return refuse(TOO_LATE);
      if (!took.ok) return refuse(TICKET_FUNDED, { funded: true });
      // THE ROW THE FRAME COLLECTS BY, BEFORE THE NOTES LEAVE (frame-dues.js): the payout goes to a key only this frame makes, and the lobby's list ends with its tab
      if (dues && !dues.keep(ridHex, n, hexContract)) {
        ledger.set(tid, { ...ledger.get(tid), state: 'unsent' });
        return refuse('this browser cannot keep one more round to collect: nothing was paid');
      }
      if (sent && sent.get(tid)) { ledger.set(tid, { ...ledger.get(tid), state: 'unsent' }); return refuse('your last payment for this round is still being taken back: try again in three minutes'); }
      const row = { round: ridHex, intent: `pocket-${tid.slice(0, 16)}-${now()}`, atMs: now(), confirms: !!confirms, fed: toHex(c.federationId) };
      if (sent && !sent.keep(tid, row)) { ledger.set(tid, { ...ledger.get(tid), state: 'unsent' }); return refuse('this browser cannot keep the notes of a stake: nothing was paid'); }
      let out; try { out = JSON.parse(await wallet.sendEcash(String(amount.amountMsat), row.intent)); } catch (e) {
        if (sent) { try { if (JSON.parse(await wallet.sentEcash(row.intent)) === null) sent.drop(tid); } catch { /* not known: the row stays and takeBack asks */ } }
        ledger.set(tid, { ...ledger.get(tid), state: 'unsent' });   // the frame handed no notes out: nothing of this ticket is in the node page's hands
        return refuse(`the main wallet could not pay the pocket: ${(e && e.message) || e}`);
      }
      if (!out || typeof out.ecash !== 'string') { ledger.set(tid, { ...ledger.get(tid), state: 'unsent' }); return refuse('the main wallet answered no notes'); }
      ledger.set(tid, { ...ledger.get(tid), state: 'funded', notes: notesHash(out.ecash) });
      if (sent) sent.keep(tid, { ...row, atMs: now(), ecash: out.ecash });   // no room for them: the row keeps the intent, and the wallet names the notes by it
      // kanban #5086 ruling point 1: the scope names the hoster origin the asks may come from (the parent's), signed with the rest
      const scope = { session: String(session).toLowerCase(), ticketId: toHex(st.id), mostMsat: String(amount.amountMsat), expiryMs: String(c.entryCloseMs), origin: parent };
      const scopeSig = toHex(await identity.sign(pocketScopeDigest({ ...scope, session: fromHex(scope.session), ticketId: st.id })));
      // kanban #5086 ruling point 4: the threshold-signed ticket is held with the pocket (and kept over a reload), checked again at every ask
      pockets.set(pocketKey(ridHex, n), { round: ridHex, amountMsat: amount.amountMsat, state: 'funded', ticketId: toHex(st.id), paidMsat: 0n, closeMs: Number(c.entryCloseMs),
        scope: { ...scope, sig: scopeSig }, order: n, contract: String(hexContract),
        ticket: { ticket: pocketTicketToJson(ticket), sigs: asked.sigs, seats: cm.seats.map((x) => String(x.pubkey).toLowerCase()), need } });
      const cs = consentOf(rid, rk);
      return withBalance({ ok: true, round: ridHex, order: n, player: toHex(rk.pubkey), ...(cs ? { identityPubkey: toHex(cs.identityPubkey), identitySig: toHex(cs.identitySig) } : {}),
        amountMsat: String(amount.amountMsat), ecash: out.ecash, ticket: { ...pocketTicketToJson(ticket), sigs: asked.sigs }, scope: { ...scope, sig: scopeSig } });
  }
  // NOTES GO BACK ONLY WHERE THEY CAME FROM (kanban #7202): the wallet of another federation cannot take them, and its word must not drop their row
  const elsewhere = (r) => !!(r && r.fed && wallet.federation && wallet.federation() !== r.fed);
  // THE FEDERATION A POCKET IS OF (kanban #7202): its own round contract says it, also after pocket.taken has dropped the row; without one its row; else not known
  const pocketFed = (p) => {
    try { return toHex(decodeRoundContract(fromHex(String(p.contract || ''))).federationId); } catch { /* no contract kept */ }
    const r = sent && p.ticketId ? sent.get(p.ticketId) : null;
    return r ? r.fed : null;
  };
  const OF_BEFORE = 'these notes are of the federation your wallet was in before: they are taken back there';
  /**
   * NOTES NO LOBBY CONFIRMED, BACK INTO THE MAIN WALLET (kanban #5414), after POCKET_TAKE_BACK_MS, also after a restart. The federation spends a note once: notes a lobby did take are
   * refused here and nothing moves; a lobby that takes them later is refused itself. A row goes only on the federation's word.
   */
  async function takeBack() {
    for (const tid of sent ? sent.ids() : []) await lock(`arena-pocket-ticket-${tid}`, async () => {
      const r = sent.get(tid); if (!r || now() - Number(r.atMs) < POCKET_TAKE_BACK_MS || elsewhere(r)) return;
      let ecash = r.ecash, got;
      try { if (!ecash && wallet.sentEcash) ecash = (JSON.parse(await wallet.sentEcash(r.intent)) || {}).ecash;
        // a send that never happened: gone after a day (another tab may still be at it)
        if (!ecash) { if (now() - Number(r.atMs) > 86_400_000) sent.drop(tid); return; }
        got = JSON.parse(await wallet.receiveEcash(ecash)); } catch { return; }
      if (!got || !['Success', 'AlreadyReceived', 'Rejected'].includes(got.state)) return;
      sent.drop(tid);
      const rec = ledger.get(tid), p = [...pockets.values()].find((x) => x.ticketId === tid);
      if (got.state === 'Rejected' && r.confirms && wallet.recheck) wallet.recheck();   // a lobby confirms what it takes: these were spent before (kanban #5414)
      if (got.state !== 'Success') return;
      if (rec) ledger.set(tid, { ...rec, state: 'returned' });   // the very notes it sent, taken as new: the ticket is free again (as pocket.return)
      if (p && p.ticketId === tid) { p.state = 'returned'; saved(); }
    });
  }
  // THE SESSION KEY'S SCOPE LIMITS WHAT THE NODE PAGE MAY ASK (ruling 14792 point 3, kanban #5086): an ask that moves a pocket names the
  // session key the pocket was funded for, and the scope this frame signed must stand - signed by this player's identity key, naming this
  // pocket's ticket, unexpired where money goes out (pay). Taking notes back (return) and a report of a lock (spent, taken only on the seats'
  // word) move no money out of the main wallet, so an expired scope does not stop them (spec ruling on #5086); a stranger session key or a
  // scope that does not read does.
  // The session key is NAMED by the ask, not proven - any script of the parent's origin can name it. RULED (spec, #5086): the gap is accepted;
  // the node page's origin is the untrusted party as a whole and what bounds it is the scope: asks from the scope's origin only, mostMsat summed
  // over the ticket, each ask id answered once, nothing after expiry, and a threshold-signed ticket the frame holds - at most the one pocket.
  const paidLock = (ridHex, n) => `arena-paid-entry-${ridHex}.${n}`;
  const ticketHeld = (p) => {
    const h = p && p.ticket; if (!h || typeof h !== 'object') return false;
    try {
      const t = pocketTicketFromJson(h.ticket);
      // the ticket names the entry's round key this frame made for the pocket's order (protocol 42), else the identity (an older page's frame)
      const rk = keys ? roundKeyOf(fromHex(String(p.round)), Number(p.order) || 0) : identity;
      if (toHex(t.player) !== toHex(rk.pubkey) || (hoster && toHex(t.hoster) !== hoster)) return false;
      const st = pocketTicketStands(t, h.sigs, { seats: h.seats, need: Number(h.need), verify });
      return st.ok && toHex(st.id) === String(p.ticketId).toLowerCase();
    } catch { return false; }
  };
  const scopeHolds = (p, session, { live }) => {
    const sc = p && p.scope;
    if (!sc || typeof sc !== 'object') return refuse('that pocket has no scope the player signed');
    if (!/^[0-9a-f]{64}$/.test(String(session || '').toLowerCase()) || String(session).toLowerCase() !== String(sc.session).toLowerCase()) return refuse('the ask is not from that pocket\'s session key');
    if (!p.ticketId || String(sc.ticketId).toLowerCase() !== String(p.ticketId).toLowerCase()) return refuse('the scope names another ticket');
    if (!sc.origin || walletOriginOf(sc.origin) !== sc.origin || sc.origin !== parent) return refuse('the scope names no hoster origin, or another one');
    const st = pocketScopeStands(sc, { player: identity.pubkey, verify, nowMs: live ? now() : 0 });
    if (!st.ok) return refuse(`that pocket's scope does not stand: ${st.why}`);
    if (!ticketHeld(p)) return refuse('the frame holds no threshold-signed ticket for that pocket');
    return null;
  };
  // what has been paid under one ticket id, over every pocket that names it (kanban #5086 ruling point 2: the bound is cumulative per ticket)
  const paidUnder = (ticketId) => { let n = 0n; for (const q of pockets.values()) if (q.ticketId && q.ticketId === ticketId) n += BigInt(q.paidMsat || 0n); return n; };
  const asks = {
    hello: async () => ({ ok: true, player: toHex(identity.pubkey), hoster, framedKeys: !!keys, restoring: wallet.restoring ? wallet.restoring() : null }),
    // THE ENTRY'S ROUND KEY (kanban #4895 protocol 42): the key a paid entry names, made here; the node page deals the stake and builds the
    // entry under it, but cannot collect what the round pays it. { player, order, identityPubkey, identitySig }
    'pocket.key': async ({ contract: hexContract, order }) => {
      if (!keys) return refuse('this wallet makes no round keys');
      const n = entryOrderOf(order); if (n === null) return refuse(`an entry's order number is a whole number from 0 to ${POCKET_ORDERS - 1}`);
      let c; try { c = decodeRoundContract(fromHex(String(hexContract))); } catch { return refuse('that is not a round contract'); }
      const rid = roundId(c), k = roundKeyOf(rid, n), cs = consentOf(rid, k);
      // the row before the entry (kanban #5414): one paid from sats the lobby still held funds no pocket, and its payout, stake back and refund go to this key all the same
      if (dues && c.stakeMsat > 0n && !dues.keep(toHex(rid), n, hexContract)) return refuse('this browser cannot keep one more round to collect: nothing was paid');
      return { ok: true, round: toHex(rid), order: n, player: toHex(k.pubkey), ...(cs ? { identityPubkey: toHex(cs.identityPubkey), identitySig: toHex(cs.identitySig) } : {}) };
    },
    // A DAY ROUND'S ENTRY CONSENT BY THE ROUND KEY (kanban #4601): the frame makes the digest itself from the entry id - it never signs a
    // digest the node page names (the round key is the payout and refund key: a signature over a digest of the page's choice could be a spend)
    'pocket.dayconsent': async ({ contract: hexContract, order, entryId }) => {
      if (!keys) return refuse('this wallet makes no round keys');
      const n = orderOf(order); if (n === null) return refuse('an order number is a whole number from 0');
      if (!HEX64F.test(String(entryId || ''))) return refuse('an entry id is 32 bytes hex');
      let c; try { c = decodeRoundContract(fromHex(String(hexContract))); } catch { return refuse('that is not a round contract'); }
      const k = roundKeyOf(roundId(c), n);
      return { ok: true, sig: toHex(await k.sign(dayEntryPlayerDigest(fromHex(String(entryId))))) };
    },
    // A HOSTED ROUND'S SESSION KEY (kanban #6120): the same for the same round after the lobby's tab was closed. The one secret handed to the node
    // page, which made this key itself before: bound to the parent's own node (pocket.js pocketSessionSecret), it signs play frames and no money
    'pocket.session': async ({ round, index, draw }) => {
      if (!keys || typeof keys.sessionSecret !== 'function') return refuse('this wallet makes no session keys');
      const i = orderOf(index), d = orderOf(draw), rid = String(round || '').toLowerCase();
      if (!HEX64F.test(rid) || i === null || d === null) return refuse('a session key names its round (32 bytes hex), an index and a draw');
      return { ok: true, round: rid, secret: toHex(keys.sessionSecret(fromHex(hoster), fromHex(rid), i, d)) };
    },
    /**
     * THE PLAYER'S SIGNATURE UNDER THE ENTRY HIS POCKET PAYS FOR (kanban #6149, spec ruling 19760): { round, session, order (of its round key), entry (its bytes, hex) }, asked once
     * the lock is made and before the entry goes out. There is no tap, so the frame signs only its own: an entry of a round and round key it holds a
     * ticket for, of a stake no larger than the ticket (a seat counts a lock only at exactly the amount its entry names), and one entry a ticket. The
     * same entry is signed again however often, also after a reload. Without `entry` it only says which one is signed: the page asks before it locks.
     */
    'pocket.entry': async ({ round, session, order = 0, entry }) => {
      const p = pocketAt(round, order);
      if (!p || !p.ticketId || !p.ticket || (Number(p.order) || 0) !== Number(order)) return refuse('this wallet holds no ticket for that entry', { noTicket: true });
      const no = scopeHolds(p, session, { live: false }); if (no) return no;
      // the entry's row knows the entry too (kanban #7234)
      const n = Number(p.order) || 0, rowOf = () => { const r = dues && keys ? dues.entryOf(p.round, n) : null; return r && signsPaidEntry(r.contract.protocolVersion) ? r : null; };
      const signedOne = () => ledger.get(p.ticketId)?.entryId || p.entryId || rowOf()?.entryId || null;
      if (entry === undefined) return { ok: true, signed: signedOne() };
      let e; try { e = decodeEntryContract(fromHex(String(entry))); } catch { return refuse('that is not an entry'); }
      const rk = keys ? roundKeyOf(fromHex(p.round), Number(p.order) || 0) : identity, t = pocketTicketFromJson(p.ticket.ticket);
      if (toHex(e.roundId) !== p.round) return refuse('that entry is for another round than the ticket');
      if (toHex(e.playerPubkey) !== toHex(rk.pubkey)) return refuse('that entry is under another key than the ticket', { noTicket: true });
      if (e.stakeMsat > t.amountMsat) return refuse(`that entry stakes ${e.stakeMsat} msat, more than the ticket's ${t.amountMsat} msat`);
      const id = entryId(e), idHex = toHex(id);
      // written before it is signed, under the lock every tab shares: two asks at once cannot both be the first
      const took = await lock(`arena-pocket-ticket-${p.ticketId}`, async () => {
        const signed = signedOne();
        if (signed && signed !== idHex) return { ok: false, signed };
        if (rowOf() && !await lock(paidLock(p.round, n), async () => dues.signed(p.round, n, idHex))) return { ok: false, signed: rowOf()?.entryId || null };
        ledger.set(p.ticketId, { state: 'funded', round: p.round, amountMsat: String(p.amountMsat), paidMsat: String(p.paidMsat), at: now(), ...ledger.get(p.ticketId), entryId: idHex });
        return { ok: true };
      });
      if (!took.ok) return refuse('your wallet signed another entry for this round\'s ticket already: one entry a ticket', { signed: took.signed });
      p.entryId = idHex; saved();
      return { ok: true, sig: toHex(await rk.sign(pocketEntryDigest(id))) };
    },
    /**
     * THE PLAYER'S SIGNATURE UNDER AN ENTRY WITHOUT A TICKET (kanban #7234): { round, order, contract, entry (its bytes, hex) }. The round key was
     * handed out by pocket.key, whose row names the round's contract; only an entry of that round, under that key, of that round's stake is signed, and one a key. The
     * same entry is signed again however often. Where the frame holds a ticket, pocket.entry alone signs. Without `entry` it only says which one is signed.
     */
    'pocket.paidentry': async ({ round, order, contract: hexContract, entry }) => {
      if (!keys || !dues) return refuse('this wallet makes no round keys');
      const n = entryOrderOf(order), ridHex = String(round || '').toLowerCase(); if (n === null || !HEX64F.test(ridHex)) return refuse('an entry names its round (32 bytes hex) and its order number');
      const p = pocketAt(ridHex, n); if (p && p.ticketId && p.ticket && (Number(p.order) || 0) === n) return refuse('this wallet holds a ticket for that entry: it is signed with the ticket only');
      const row = dues.entryOf(ridHex, n); if (!row) return refuse('this wallet made no key for that round, or no longer keeps it');
      const c = row.contract, rid = fromHex(ridHex);
      if (toHex(roundId(c)) !== ridHex || (hexContract !== undefined && String(hexContract).toLowerCase() !== row.contractHex)) return refuse('that is another contract than the one this round\'s key was made for');
      if (!signsPaidEntry(c.protocolVersion) || !(c.stakeMsat > 0n)) return refuse('an entry of that round needs no signature of its player');
      if (entry === undefined) return { ok: true, signed: row.entryId };
      let e; try { e = decodeEntryContract(fromHex(String(entry))); } catch { return refuse('that is not an entry'); }
      const rk = roundKeyOf(rid, n);
      if (toHex(e.roundId) !== ridHex) return refuse('that entry is for another round');
      if (toHex(e.playerPubkey) !== toHex(rk.pubkey)) return refuse('that entry is under another key than this round\'s');
      // an order in a book stakes its own amount (round.js #checkStake), every other entry exactly the round's
      const book = c.marketKind === 'book' && e.limitPrice !== undefined && e.limitPrice !== null;
      if (book ? e.stakeMsat < MIN_ORDER_MSAT || e.stakeMsat > MAX_ORDER_MSAT : e.stakeMsat !== c.stakeMsat) return refuse(`that entry stakes ${e.stakeMsat} msat, and that round asks ${book ? `${MIN_ORDER_MSAT} to ${MAX_ORDER_MSAT}` : c.stakeMsat} msat`);
      const id = entryId(e), idHex = toHex(id);
      // written before it is signed, under the lock every tab shares: two asks at once cannot both be the first
      if (!await lock(paidLock(ridHex, n), async () => dues.signed(ridHex, n, idHex))) {
        const signed = dues.entryOf(ridHex, n)?.entryId || null;
        return signed && signed !== idHex ? refuse('your wallet signed another entry for this round already: one entry a round key', { signed }) : refuse('this browser cannot keep which entry is signed');
      }
      return { ok: true, sig: toHex(await rk.sign(pocketEntryDigest(id))) };
    },
    // WHAT A ROUND OWES THIS FRAME'S ROUND KEY, INTO THE MAIN WALLET (its payout, its stake back, its refund): only this frame holds the key
    collect: async ({ contract: hexContract, order, over }) => {
      if (!collect) return refuse('this wallet collects nothing');
      const n = orderOf(order); if (n === null) return refuse('an order number is a whole number from 0');
      let c; try { c = decodeRoundContract(fromHex(String(hexContract))); } catch { return refuse('that is not a round contract'); }
      const rid = roundId(c);
      let got; try { got = await collect({ contract: c, roundId: rid, order: n, over: over === true }); } catch (e) { return refuse(`not collected: ${(e && e.message) || e}`); }
      const p = pocketAt(toHex(rid), n); if (p && got && got.collected) p.collected = true;
      return withBalance({ ok: true, collected: !!(got && got.collected), creditedMsat: String((got && got.creditedMsat) || 0n), why: (got && got.why) || null,
        final: !!(got && got.final), ...(got && got.paid ? { paid: got.paid, open: !!got.open, lost: !!got.lost, back: got.back || null, elsewhere: got.elsewhere || null, stakeOpen: !!got.stakeOpen, settled: !!got.settled, payoutTaken: got.payoutTaken === true } : {}) });   // kanban #5845, #6823: the lobby judges no payout of this key, it says what is answered here
    },
    // THE ENTRY'S LOCK AS THE LOBBY MADE IT (its stored record): it comes back to this frame's round key, also when no seat ever named it. Kept for the collect; a
    // record that does not read, or whose lock comes back to another key, is not. An entry paid from notes the pocket still held gets its row here
    'pocket.lock': async ({ contract: hexContract, order, lock: raw, round, aside }) => {
      if (!dues || !takeLock || !keys) return refuse('this wallet keeps no locks');
      // handed again by a lobby that knows the round alone (kanban #5414: its tab closed before the first hand-over): for an entry this frame still has a row of
      if (hexContract === undefined) {
        const took = dues.rows().some((r) => { const rid = roundId(r.contract); return toHex(rid) === String(round || '').toLowerCase() && takeLock({ roundId: rid, playerPubkey: roundKeyOf(rid, r.order).pubkey, raw, aside: !!aside }); });
        return took ? { ok: true } : refuse('that lock is not kept');
      }
      const n = orderOf(order); if (n === null) return refuse('an order number is a whole number from 0');
      let c; try { c = decodeRoundContract(fromHex(String(hexContract))); } catch { return refuse('that is not a round contract'); }
      const rid = roundId(c);
      if (!dues.keep(toHex(rid), n, hexContract) || !takeLock({ roundId: rid, playerPubkey: roundKeyOf(rid, n).pubkey, raw })) return refuse('that lock is not kept');
      return { ok: true };
    },
    balance: async ({ quiet, holds } = {}) => { if (wallet.sayQuiet && typeof quiet === 'boolean') wallet.sayQuiet(quiet); if (wallet.lobbyHolds && Array.isArray(holds)) wallet.lobbyHolds(holds.slice(0, 8).map(String)); return balance(); },
    // THE LOBBY IS IDLE (kanban #6892): the look for rounds of his other browsers may go on a moment; what it found so far. Amounts and round ids, as the lobby shows them
    earlier: async () => (earlier ? { ok: true, ...earlier() } : refuse('this wallet does not look for earlier rounds')),
    // ONE ENTRY'S POCKET: { contract (hex), needMsat, session (hex, the node page's session key), order }
    'pocket.fund': async ({ contract: hexContract, needMsat, session, order, confirms }, askedMs = now()) => {   // askedMs: when the ask came, before any wait of this frame (kanban #7202)
      // kanban #5086 (review #4916 F1d): no pocket without the node page's session key - the scope the player signs names it
      if (!/^[0-9a-f]{64}$/.test(String(session || '').toLowerCase())) return refuse('a pocket needs the node page\'s session key, 32 bytes hex');
      const n = entryOrderOf(order); if (n === null) return refuse(`an entry's order number is a whole number from 0 to ${POCKET_ORDERS - 1}`);
      let c; try { c = decodeRoundContract(fromHex(String(hexContract))); } catch { return refuse('that is not a round contract'); }
      const rid = roundId(c), ridHex = toHex(rid);
      const amount = pocketAmountFor(c, { needMsat: BigInt(String(needMsat || 0)), playerMostMsat });
      if (!amount.ok) return refuse(amount.why);
      if (!(BigInt(now()) < BigInt(c.entryCloseMs))) return refuse('that round\'s entry is closed');
      // kanban #5414: a wallet still being restored here pays nothing for minutes - said at once, as the lobby says it of its own
      if (wallet.checked && !(wallet.restoring && wallet.restoring())) await wallet.checked();   // kanban #7593
      const restoring = wallet.restoring ? wallet.restoring() : null; if (restoring) return refuse(restoring, { restoring: true });
      // ONE POCKET AN ENTRY FOR THE FRAME'S LIFE (kanban #5382, #7307): an entry (round and order) that has one in any state - being funded, funded, spent or given
      // back - gets no second; a re-fund (after a spent/return without notes, or several asks in the same tick) took the player's money
      // past the bond. The place is taken before the first await. Across tabs and reloads the funded-once ledger (#5152 F3) holds per ticket.
      // The one way back (#5152 F3, the honest retry): a pocket that came back WHOLE - returned with the very notes it sent, taken as new, so
      // its ticket is 'returned' in the ledger - may be funded again; a spent pocket, a return without those notes, or one being funded never.
      const at = pocketKey(ridHex, n), was = pockets.get(at);
      if (was) {
        const rec = was.ticketId ? ledger.get(was.ticketId) : null;
        if (!(was.state === 'returned' && rec && rec.state === 'returned')) return refuse('this round\'s pocket is already funded');
      }
      pockets.delete(at);   // funded again it is the newest
      pockets.set(at, { round: ridHex, order: n, amountMsat: 0n, state: 'funding', paidMsat: 0n, closeMs: Number(c.entryCloseMs) });
      let r;
      try { r = await fundPocket(c, rid, ridHex, amount, session, n, hexContract, confirms, askedMs); }
      finally {
        if (!(r && r.ok) && pockets.get(at) && pockets.get(at).state === 'funding') { if (was) pockets.set(at, was); else pockets.delete(at); saved(); }
      }
      return r;
    },
    // THE LOBBY HAS THE NOTES (kanban #5414): they are not taken back
    'pocket.taken': async ({ round, session, order }) => {
      const p = pocketAt(round, order); if (!p) return refuse('no pocket of that round');
      const no = scopeHolds(p, session, { live: false }); if (no) return no;
      if (sent) sent.drop(p.ticketId);
      return { ok: true };
    },
    // WHAT THE POCKET STILL HOLDS, BACK AT ONCE (ruling point 1): the notes received into the main wallet
    'pocket.return': async ({ round, ecash, session, order }) => {
      const p = pocketBack(round, order, ecash);
      if (!p) return refuse(pocketsOf(round).length ? 'those notes are of no pocket your wallet paid in this round: nothing was moved' : 'no pocket of that round');
      const no = scopeHolds(p, session, { live: false }); if (no) return no;
      // UNDER THE LOCK takeBack AND A NEW FUNDING HOLD (kanban #5841, critic): another tab may have taken these very notes back and funded the ticket again meanwhile. The ledger is read
      // inside it, and what is kept of a payment (`sent`) goes only with its own notes: a new stake keeps its way back
      if (typeof ecash === 'string' && ecash) {
        const no = await lock(`arena-pocket-ticket-${p.ticketId}`, async () => {
          const own = p.ticketId ? ledger.get(p.ticketId) : null, same = !!own && own.notes === notesHash(ecash);
          if (same && own.state === 'returned') { p.state = 'returned'; return { ok: true }; }   // taken back already (takeBack, or another tab)
          if (elsewhere({ fed: pocketFed(p) })) return refuse(OF_BEFORE);
          let got; try { got = JSON.parse(await wallet.receiveEcash(ecash)); } catch (e) { return refuse(`the notes were not taken: ${(e && e.message) || e}`); }
          // THE VERY NOTES IT SENT, SPENT BEFORE (kanban #5414): the wallet is read back from the federation, which finds the good notes among them again. The ticket stays funded once:
          // the frame cannot tell notes spent at another node from notes this page took and handed back, so no second pocket goes out for this round
          if (got && got.state === 'Rejected' && same) {
            p.state = 'returned'; if (sent) sent.drop(p.ticketId); if (wallet.recheck) wallet.recheck();
            saved(); return refuse(NOTES_STALE, { stale: true });
          }
          if (!got || (got.state !== 'Success' && got.state !== 'AlreadyReceived')) return refuse(`the notes were not taken: ${got && got.state}`);
          // THE TICKET IS FREE AGAIN ONLY FOR THE VERY NOTES IT SENT, TAKEN AS NEW (#5152 F3): a part, other notes or notes taken before free nothing
          if (same && own.state === 'funded' && got.state === 'Success') { ledger.set(p.ticketId, { ...own, state: 'returned' }); if (sent) sent.drop(p.ticketId); }
          // other notes, taken before: nothing came of them now, and the pocket the ticket was funded for since is in play as it was
          return got.state === 'AlreadyReceived' && !same && own && own.state === 'funded' ? { ok: true } : null;
        });
        if (no) return no.ok ? withBalance({ ok: true }) : no;
      }
      p.state = 'returned';
      return withBalance({ ok: true });
    },
    // THE POCKET WENT INTO THE ROUND'S LOCK (the payout names the main wallet): no longer shown as in play.
    // A REPORT ONLY (spec ruling on #5086, 2026-12-18): the node page's word never lowers what the player can claim. The pocket is marked
    // spent only when a threshold of the round's seats - asked here, the committee this frame checked, never the hoster - name the player's
    // lock under the pocket's round key. A "spent" with no such lock (early, late, or made up) changes nothing: the pocket stays funded and
    // its ticket claimable after a slash (#4894/#5226). Allowed after the scope's expiry: it moves no money.
    'pocket.spent': async ({ round, session, order }) => {
      const p = pocketAt(round, order);
      if (!p) return refuse('no pocket of that round');
      const no = scopeHolds(p, session, { live: false }); if (no) return no;
      if (p.state !== 'funded') return withBalance({ ok: true, state: p.state });
      let c; try { c = decodeRoundContract(fromHex(String(p.contract || ''))); } catch { return refuse('the frame holds no round contract for that pocket: its lock cannot be checked'); }
      const rid = roundId(c), ridHex = toHex(rid);
      if (ridHex !== p.round) return refuse('the pocket\'s round contract names another round');
      const cm = await committeeOf(c, ridHex);
      if (!cm || !cm.ok) return refuse(`the round's seats could not be checked: ${(cm && cm.why) || 'no answer'}`);
      const rk = roundKeyOf(rid, Number(p.order) || 0), need = needOf(cm, hoster);
      const seen = await seatsSawLock({ seats: cm.seats.filter((s) => String(s.pubkey).toLowerCase() !== hoster), roundHex: ridHex,
        refundHex: toHex(refundKeyOf(rk.pubkey)), fetcher });
      if (!(need > 0 && seen.seen >= need)) {
        return refuse(`no lock of this pocket verified by the round's seats (${seen.seen} of ${need} named it): the pocket stays open and its ticket claimable`,
          { lockSeats: seen.seen, need });
      }
      if (p.state === 'funded') p.state = 'spent';
      return withBalance({ ok: true, state: p.state });
    },
    // WHAT THE NODE PAGE HANDS BACK (the rest of a pocket after its lock, a round's payout or refund collected into the session wallet): notes
    // into the main wallet. Giving money is no risk, so no pocket is needed; a round named marks its pocket returned.
    receive: async ({ ecash, round, order }) => {
      if (typeof ecash !== 'string' || !ecash) return refuse('no notes to take');
      const restoring = wallet.restoring ? wallet.restoring() : null; if (restoring) return refuse(restoring, { restoring: true });   // the lobby keeps them meanwhile (kanban #5414)
      const p = round ? pocketBack(round, order, ecash) : null;
      if (p && elsewhere({ fed: pocketFed(p) })) return refuse(OF_BEFORE);
      let got; try { got = JSON.parse(await wallet.receiveEcash(ecash)); } catch (e) { return refuse(`the notes were not taken: ${(e && e.message) || e}`); }
      if (!got || (got.state !== 'Success' && got.state !== 'AlreadyReceived')) return refuse(`the notes were not taken: ${got && got.state}`, { state: (got && got.state) || null });
      if (p && p.state === 'funded') p.state = 'returned';
      return withBalance({ ok: true, state: got.state });
    },
    // THE POCKETS THIS FRAME FUNDED (a lobby that missed an answer learns what exists: review #4916 F10)
    // kanban #5095: a pocket.fund reply that came after the node page stopped waiting is found here - the notes may have moved - so the page
    // reconciles instead of funding blind. Round, amount, state, ticket, close; never notes or keys
    pockets: async () => ({ ok: true, pockets: [...pockets.values()].map((p) => ({ round: p.round, amountMsat: String(p.amountMsat), state: p.state, ticketId: p.ticketId || null, closeMs: p.closeMs, order: Number(p.order) || 0 })) }),
    // A DEPOSIT INTO THE MAIN WALLET: an invoice of the main wallet (money in; the lobby shows it)
    deposit: async ({ msat }) => {
      if (typeof wallet.depositInvoice !== 'function') return refuse('this wallet makes no deposit invoices');
      const restoring = wallet.restoring ? wallet.restoring() : null; if (restoring) return refuse(restoring, { restoring: true });   // no new invoice into a wallet about to be read back (kanban #5414)
      let m; try { m = BigInt(String(msat)); } catch { return refuse('a deposit names its amount in msat'); }
      if (m <= 0n) return refuse('a deposit is more than 0 sat');
      const open = wallet.openInvoice ? wallet.openInvoice(m) : null;   // kanban #5414
      if (open && open.invoice && open.msat === String(m)) return { ok: true, invoice: open.invoice, amountMsat: open.msat };
      if (open) return refuse(open.invoice ? `You still have an open invoice over ${Number(BigInt(open.msat) / 1000n)} sat. Choose that amount to see it again, or make a new one when it has run out`
        : `Your last invoice has just run out. A new one can be made in ${open.minutes} min`);
      try { const d = await wallet.depositInvoice(m); return { ok: true, invoice: String(d.invoice), amountMsat: String(d.amountMsat ?? m) }; }
      catch (e) { return refuse(`no deposit invoice: ${(e && e.message) || e}`); }
    },
    // NWC STAYS HERE (ruling point 4): the node page asks per payment; paid only within a live pocket's amount
    pay: async ({ round, bolt11, session, order }) => {
      if (!nwc) return refuse('no wallet connection');
      const p = pocketAt(round, order);
      if (!p || p.state !== 'funded' || !(now() < p.closeMs)) return refuse('no live pocket of that round to pay from');
      const no = scopeHolds(p, session, { live: true }); if (no) return no;
      let inv; try { inv = decodeBolt11(String(bolt11)); } catch { inv = null; }
      const msat = inv && inv.amountMsat != null ? BigInt(inv.amountMsat) : null;
      if (msat === null || msat <= 0n) return refuse('an invoice without an amount is not paid');
      // COUNTED BEFORE ANYTHING IS AWAITED (kanban #5086 ruling point 2): in this pocket, under the ticket's cumulative scope bound, and kept
      // (savePockets) the same tick - so many asks at once, or a reload while NWC pays, cannot reopen the sum
      const most = BigInt(String(p.scope.mostMsat));
      const rec0 = p.ticketId ? ledger.get(p.ticketId) : null;
      const had0 = rec0 && /^\d+$/.test(String(rec0.paidMsat || '')) ? BigInt(rec0.paidMsat) : 0n;
      if (had0 > p.paidMsat) p.paidMsat = had0;
      if (p.paidMsat + msat > p.amountMsat) return refuse(`that invoice asks more than the pocket's ticket (${p.amountMsat - p.paidMsat} msat left)`);
      const under = paidUnder(p.ticketId);
      if (under + msat > most) return refuse(`that invoice asks more than the scope allows (${most - under} msat left of ${most} under this ticket)`);
      p.paidMsat += msat; saved();
      // WRITE AHEAD ACROSS TABS (state machine audit #5152 F5): under the lock every tab of this origin shares, the ticket's paid sum in the
      // shared ledger takes this amount BEFORE the payment goes out; past the ticket's amount there (another tab paid meanwhile) nothing is paid
      const room = await lock(`arena-pocket-ticket-${p.ticketId}`, async () => {
        const rec = p.ticketId ? ledger.get(p.ticketId) : null;
        if (!rec) return { ok: true };
        const had = /^\d+$/.test(String(rec.paidMsat || '')) ? BigInt(rec.paidMsat) : 0n;
        if (had + msat > p.amountMsat) return { ok: false, why: `that invoice asks more than the pocket's ticket (${p.amountMsat > had ? p.amountMsat - had : 0n} msat left)` };
        ledger.set(p.ticketId, { ...rec, paidMsat: String(had + msat) });
        return { ok: true };
      });
      if (!room.ok) { p.paidMsat -= msat; saved(); return refuse(room.why); }
      // taken back only when the wallet said for certain that nothing went out; a throw stays counted (kanban #5086: a script cannot make NWC
      // throw to pay again - the frame cannot know that nothing went out)
      const unpay = () => {
        p.paidMsat -= msat;
        const rec = p.ticketId ? ledger.get(p.ticketId) : null;
        if (rec) { let had = 0n; try { had = BigInt(rec.paidMsat || 0); } catch { had = 0n; } ledger.set(p.ticketId, { ...rec, paidMsat: String(had >= msat ? had - msat : 0n) }); }
        saved();
      };
      let paid; try { paid = await nwc.pay(String(bolt11)); } catch (e) { return refuse(`not paid (counted against the pocket: the frame cannot tell nothing went out): ${(e && e.message) || e}`); }
      // a wallet that may have paid (the relay failed after the request went out) keeps the amount counted against the pocket
      if (paid && paid.ok === false) { if (!paid.unknown) unpay(); return refuse(`not paid: ${paid.why}`, { unknown: !!paid.unknown }); }
      saved();
      return { ok: true, paid };
    },
  };
  // ASKS THAT MOVE A POCKET ARE ANSWERED ONCE PER ID (kanban #5086 ruling point 3): a repeated id gets the first answer and moves nothing again.
  // In flight and answered ids are held here; the answers are also kept with their pocket (and over a reload, savePockets).
  const MOVES = new Set(['pay', 'pocket.return', 'pocket.spent']);
  const answered = new Map();
  const keptAnswer = (aid) => { for (const q of pockets.values()) if (q.answers && Object.prototype.hasOwnProperty.call(q.answers, aid)) return q.answers[aid]; return null; };
  const run = async (f, args, cameMs) => { try { return await f(args, cameMs); } catch (e) { return refuse(String((e && e.message) || e)); } };
  return {
    hoster,
    pockets,
    takeBack,
    /** One message: from the parent's origin only, which must be a verified node (and, given `parentWindow`, from that window); null when it is
     *  not ours to answer. An ask that moves a pocket is dropped unless it comes from the hoster origin its signed scope names. */
    async handle(data, origin, source, cameMs) {   // cameMs: the caller's own note of when the ask came, never read from the ask itself
      if (!data || data.proto !== WALLET_FRAME_PROTO || typeof data.ask !== 'string') return null;
      if (!parent || walletOriginOf(origin) !== parent) return null;
      if (parentWindow && source !== parentWindow) return null;
      const reply = (o) => ({ proto: WALLET_FRAME_PROTO, id: data.id, ...o });
      if (!hoster) return reply(refuse('this page is not at a node the login page verified'));
      const f = Object.prototype.hasOwnProperty.call(asks, data.ask) ? asks[data.ask] : null;
      if (!f) return reply(refuse(`no such ask: ${data.ask}`));
      const args = data.args && typeof data.args === 'object' ? data.args : {};
      if (!MOVES.has(data.ask)) return reply(await run(f, args, cameMs));
      const p = data.ask === 'pocket.return' ? pocketBack(args.round, args.order, args.ecash) : pocketAt(args.round, args.order);
      if (p && p.scope && p.scope.origin && p.scope.origin !== walletOriginOf(origin)) return null;   // ruling point 1: another origin is dropped
      const aid = typeof data.id === 'string' && /^[A-Za-z0-9._:-]{1,80}$/.test(data.id) ? data.id : null;
      if (!aid) return reply(refuse('an ask that moves a pocket carries its own id'));
      if (answered.has(aid)) return reply(await answered.get(aid));
      const kept = keptAnswer(aid); if (kept) return reply(kept);
      const once = run(f, args); answered.set(aid, once);
      if (answered.size > 1024) answered.delete(answered.keys().next().value);
      const out = await once;
      if (p) { const a = { ...(p.answers || {}), [aid]: out }; const ks = Object.keys(a); for (const k of ks.slice(0, Math.max(0, ks.length - 32))) delete a[k]; p.answers = a; saved(); }
      return reply(out);
    },
  };
}

/**
 * THE LOBBY'S SIDE: `frame` the frame's window (iframe.contentWindow), `trustedOrigin` the login page's origin handed over. Every ask is posted
 * with that origin as target; a reply is taken only from that window and that origin.
 */
export function walletFrameClient(frame, trustedOrigin, { listen = (f) => globalThis.addEventListener('message', f), ms = WALLET_CALL_MS, longMs = WALLET_LONG_CALL_MS, onLateReturn = () => {} } = {}) {
  const origin = walletOriginOf(trustedOrigin);
  if (!origin) throw new Error('the wallet frame\'s origin is the login page\'s own, and none was handed over');
  const waiting = new Map(); let n = 0;
  const named = (order) => (order === undefined || order === null ? {} : { order });   // kanban #7307
  // A POCKET FUNDED AFTER THE LOBBY GAVE UP (kanban #5841, devnet 12-18: 1,020 sat): the join is over, nobody takes these notes. They are handed back at once, the very notes, which also
  // frees their ticket for the next try. Should that fail, or no answer ever come, the frame takes them back by itself after POCKET_TAKE_BACK_MS (takeBack): a note is spent once,
  // so whoever is second moves nothing. Ask id -> the session key the pocket was asked for; the newest are kept
  const late = new Map(), LATE_MOST = 32;
  const gaveUp = (id, w) => { if (w.fund === undefined) return; late.set(id, w.fund); if (late.size > LATE_MOST) late.delete(late.keys().next().value); };
  listen((ev) => {
    if (!ev || ev.source !== frame || walletOriginOf(ev.origin) !== origin) return;
    const d = ev.data; if (!d || d.proto !== WALLET_FRAME_PROTO) return;
    if (late.has(d.id)) {
      const session = late.get(d.id); late.delete(d.id);
      if (d.ok && d.round && typeof d.ecash === 'string' && d.ecash) ask('pocket.return', { round: d.round, ecash: d.ecash, session, ...named(d.order) }).then((r) => onLateReturn(d.round, r), (e) => onLateReturn(d.round, { ok: false, why: String(e) })).catch(() => { /* the page's own fault */ });
      return;
    }
    if (!waiting.has(d.id)) return;
    const w = waiting.get(d.id); waiting.delete(d.id); clearTimeout(w.t); w.resolve(d);
  });
  // THE FRAME IS LOADING AGAIN (kanban #6823): an ask of the document before gets no answer any more, one made now reaches nobody - both are told so at once, as a frame that did not answer
  let away = null;
  const lost = () => ({ ok: false, why: `${NO_ANSWER}: ${away}` });
  const gone = (why, { drop = false } = {}) => { away = why || null; if (away && drop) for (const [id, w] of [...waiting]) { waiting.delete(id); clearTimeout(w.t); gaveUp(id, w); w.resolve(lost()); } };
  const ask = (name, args = {}) => away ? Promise.resolve(lost()) : new Promise((resolve) => {
    const id = `${Date.now().toString(36)}-${++n}`;
    const w = { resolve, t: null, ...(name === 'pocket.fund' ? { fund: args.session || null } : {}) };
    w.t = setTimeout(() => { waiting.delete(id); gaveUp(id, w); resolve({ ok: false, why: NO_ANSWER }); }, WALLET_LONG_ASKS.includes(name) ? Math.max(ms, longMs) : ms);
    waiting.set(id, w);
    frame.postMessage({ proto: WALLET_FRAME_PROTO, id, ask: name, args }, origin);
  });
  return { origin, ask, gone, balance: (quiet, holds = []) => ask('balance', { ...(typeof quiet === 'boolean' ? { quiet } : {}), ...(holds.length ? { holds } : {}) }), earlier: () => ask('earlier'), place: (go) => ask('place', { go }), hello: () => ask('hello'), pockets: () => ask('pockets'),
    fund: (o) => ask('pocket.fund', { ...o, confirms: true }), taken: (round, session, order) => ask('pocket.taken', { round, session, ...named(order) }), giveBack: (round, ecash, session, order) => ask('pocket.return', { round, ecash, session, ...named(order) }), spent: (round, session, order) => ask('pocket.spent', { round, session, ...named(order) }),
    pay: (round, bolt11, session, order) => ask('pay', { round, bolt11, session, ...named(order) }),
    receive: (ecash, round = null, order = undefined) => ask('receive', { ecash, round, ...named(order) }), deposit: (msat) => ask('deposit', { msat: String(msat) }),
    key: (contract, order = 0) => ask('pocket.key', { contract, order }), collect: (contract, order = 0, over = false) => ask('collect', { contract, order, ...(over ? { over } : {}) }),
    entrySig: (o) => ask('pocket.entry', o), paidEntry: (o) => ask('pocket.paidentry', o),
    dayConsent: (contract, order, entryId) => ask('pocket.dayconsent', { contract, order, entryId }), session: (round, index = 0, draw = 0) => ask('pocket.session', { round, index, draw }),
    lock: (contract, order, lock) => ask('pocket.lock', { contract, order, lock }), lockOf: (round, lock, aside = false) => ask('pocket.lock', { round, lock, aside }) };
}

/**
 * THE LOGIN PAGE ANSWERS A PAIRING (its own origin only: a wallet frame of this origin inside a verified node's page asks over top.opener, or the
 * pairing popup answers the frames of its opener). What it hands: the seed, the wallet connection, the verified nodes and the trusted origin.
 * `ev` a message event at the login page; `pairing()` -> { seedHex, nwc, nodes } or null (not signed in).
 */
export function pairingAnswer(ev, { selfOrigin, pairing }) {
  if (!ev || walletOriginOf(ev.origin) !== walletOriginOf(selfOrigin) || !ev.data || ev.data.proto !== WALLET_FRAME_PROTO || ev.data.ask !== 'pair') return null;
  const p = pairing(); if (!p || !p.seedHex) return null;
  return pairedMessage(p, ev.data.nonce);
}

/** THE POCKETS KEPT OVER A RELOAD (kanban #5087): round, amount, state, ticket, paid and close in the frame's own storage - never notes or keys -
 *  so a reloaded frame still shows a pocket in play, holds its paid cap and refuses a second pocket for the round (#5382). A day past its
 *  round's entry close a pocket is dropped. */
/** Where an entry's pocket is held: the round, and its order when that is not the first. */
export const pocketKey = (round, order = 0) => { const n = Number(order) || 0; return n ? `${String(round).toLowerCase()}:${n}` : String(round).toLowerCase(); };
export const WALLET_POCKETS_KEY = 'arena.wallet.pockets';
const POCKET_STATES = ['funding', 'funded', 'spent', 'returned'];
// the scope kept beside a pocket (kanban #5086: public - a session public key, a ticket id, two numbers and the player's signature), so a reloaded
// frame still checks every ask against it; a row that does not read keeps no scope and its pocket is refused pay/return/spent
const scopeRow = (sc) => (sc && /^[0-9a-f]{64}$/.test(String(sc.session)) && /^[0-9a-f]{64}$/.test(String(sc.ticketId)) && /^\d+$/.test(String(sc.mostMsat))
  && /^\d+$/.test(String(sc.expiryMs)) && /^[0-9a-f]{128}$/.test(String(sc.sig))
  ? { session: String(sc.session), ticketId: String(sc.ticketId), mostMsat: String(sc.mostMsat), expiryMs: String(sc.expiryMs),
    ...(sc.origin != null && walletOriginOf(sc.origin) === String(sc.origin) ? { origin: String(sc.origin) } : {}), sig: String(sc.sig) } : null);
// kanban #5086: the threshold-signed ticket held with a pocket (public: the ticket, the seats' signatures, the committee's keys, the threshold)
const ticketRow = (h) => (h && h.ticket && typeof h.ticket === 'object' && Array.isArray(h.sigs) && h.sigs.length <= 64 && Array.isArray(h.seats) && h.seats.length <= 64
  && h.seats.every((k) => /^[0-9a-f]{64}$/.test(String(k))) && Number.isInteger(Number(h.need)) && Number(h.need) > 0
  ? { ticket: { hoster: String(h.ticket.hoster), round: String(h.ticket.round), player: String(h.ticket.player), ...(h.ticket.claimKey != null ? { claimKey: String(h.ticket.claimKey) } : {}),
    amountMsat: String(h.ticket.amountMsat), expiryMs: String(h.ticket.expiryMs), ...(h.ticket.issuedMs != null ? { issuedMs: String(h.ticket.issuedMs) } : {}) },
    sigs: h.sigs.map((x) => ({ seat: String(x && x.seat), sig: String(x && x.sig) })), seats: h.seats.map(String), need: Number(h.need) } : null);
// kanban #5086: the answers to a pocket's asks by id (at most 32), so a repeated id after a reload still gets its first answer
const answersRow = (a) => {
  if (!a || typeof a !== 'object' || Array.isArray(a)) return null;
  const out = {}; for (const [k, v] of Object.entries(a).slice(-32)) if (/^[A-Za-z0-9._:-]{1,80}$/.test(k) && v && typeof v === 'object' && typeof v.ok === 'boolean') out[k] = v;
  return Object.keys(out).length ? out : null;
};
export function savePockets(storage, pockets) {
  const rows = [...pockets.values()].map((p) => ({ round: p.round, amountMsat: String(p.amountMsat), state: p.state, ticketId: p.ticketId || null,
    paidMsat: String(p.paidMsat || 0n), closeMs: Number(p.closeMs), ...(p.scope ? { scope: p.scope } : {}), ...(p.ticket ? { ticket: p.ticket } : {}),
    ...(p.answers ? { answers: p.answers } : {}), ...(Number.isInteger(p.order) ? { order: p.order } : {}), ...(typeof p.contract === 'string' ? { contract: p.contract } : {}),
    ...(p.collected ? { collected: true } : {}), ...(p.entryId ? { entryId: p.entryId } : {}) }));
  try { storage.setItem(WALLET_POCKETS_KEY, JSON.stringify(rows)); return true; } catch { return false; }
}
export const POCKETS_KEPT = 256;
export function loadPockets(storage, nowMs = Date.now(), ledger = null) {
  let out = new Map();
  let rows = []; try { rows = JSON.parse(storage.getItem(WALLET_POCKETS_KEY) || '[]'); } catch { rows = []; }
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r || !/^[0-9a-f]{64}$/.test(String(r.round)) || !POCKET_STATES.includes(r.state) || !/^\d+$/.test(String(r.amountMsat)) || !/^\d+$/.test(String(r.paidMsat))) continue;
    if (!(Number(r.closeMs) + 86400000 > nowMs)) continue;
    // CUT SHORT BEFORE ANY NOTES LEFT (kanban #7126): the seats were still being asked. The ledger is written before the notes go; it knows none of this round, so nothing was paid and the
    // round is free. Left standing, the player read "already funded" until a day after its close
    if (r.state === 'funding' && ledger && !ledger.paidRound(r.round, Number.isInteger(r.order) ? r.order : null)) continue;
    // a funding the reload cut short is kept as funded: its notes may have moved, so the round gets no second pocket and the line shows it
    out.set(pocketKey(r.round, r.order), { round: r.round, amountMsat: BigInt(r.amountMsat), state: r.state === 'funding' ? 'funded' : r.state, ticketId: r.ticketId || null,
      paidMsat: BigInt(r.paidMsat), closeMs: Number(r.closeMs), ...(scopeRow(r.scope) ? { scope: scopeRow(r.scope) } : {}),
      ...(ticketRow(r.ticket) ? { ticket: ticketRow(r.ticket) } : {}), ...(answersRow(r.answers) ? { answers: answersRow(r.answers) } : {}),
      // protocol 42 (kanban #4895): the order of the entry's round key and the round's contract, so a reloaded frame still knows the pocket's key
      ...(Number.isInteger(r.order) && r.order >= 0 && r.order <= 0xffffffff ? { order: r.order } : {}),
      ...(typeof r.contract === 'string' && /^[0-9a-f]{2,20000}$/.test(r.contract) ? { contract: r.contract } : {}), ...(r.collected === true ? { collected: true } : {}),
      ...(/^[0-9a-f]{64}$/.test(String(r.entryId)) ? { entryId: String(r.entryId) } : {}) });   // the one entry signed for its ticket (pocket.entry)
  }
  // OVER THE LIMIT THE OLDEST ROUNDS THAT ARE OVER GO (kanban #7622): the rows stand oldest first, so a cut at the end took the pocket in play. One whose round is still open always stays
  if (out.size > POCKETS_KEPT) {
    const over = [...out].filter(([, p]) => p.closeMs <= nowMs).sort(([, a], [, b]) => a.closeMs - b.closeMs).slice(0, out.size - POCKETS_KEPT), gone = new Set(over.map(([k]) => k));
    out = new Map([...out].filter(([k]) => !gone.has(k)));
  }
  return out;
}

/** HOW A TAP PAIRS (kanban #5087): by what the browser can do, not by its vendor. A browser whose permissions API cannot report the
 *  'storage-access' state (WebKit: Safari and every iOS browser) asks the player its own question for Storage Access, so the pairing popup
 *  (which asks nothing) goes first there; so it does after a refusal, a denied state, or with no Storage Access API. Else the API is asked.
 *  { popup: bool, why } */
export function pairingPath({ permissionState = null, refused = false, hasStorageAccessApi = false } = {}) {
  if (permissionState === null) return { popup: true, why: 'storage-access state unknown: the browser asks its own question' };
  if (refused) return { popup: true, why: 'refused before' };
  if (permissionState === 'denied') return { popup: true, why: 'denied' };
  if (!hasStorageAccessApi) return { popup: true, why: 'no Storage Access API' };
  return { popup: false, why: null };
}

/** THE PAIRING POPUP'S ADDRESS, BUILT IN ONE PLACE (kanban #5093): the login page with pair=1, the pocket flag and the node's origin. */
export function pairPopupUrl(login, nodeOrigin) {
  const u = new URL(login); u.searchParams.set('pair', '1'); u.searchParams.set('pocket', '1');
  if (nodeOrigin) u.searchParams.append('node', nodeOrigin);
  return u.href;
}

/** The keys the node's hand-over page keeps the trusted origin's two addresses and the sealed wallet under (verify-sw.html, kanban #4895). */
export const WALLET_FRAME_KEY = 'arena.wallet.frame', WALLET_LOGIN_KEY = 'arena.wallet.login', WALLET_SEALED_KEY = 'arena.wallet.sealed';
/** The login origin's cookie that holds the wallet key (64 hex). */
export const WALLET_KEY_COOKIE = 'arena_wk';

const b64P = (u) => { let s = ''; for (let i = 0; i < u.length; i += 4096) s += String.fromCharCode(...u.subarray(i, i + 4096)); return btoa(s); };
const unb64P = (t) => Uint8Array.from(atob(String(t)), (c) => c.charCodeAt(0));
const aesKey = (hex, use, subtle) => subtle.importKey('raw', fromHex(hex), { name: 'AES-GCM' }, false, [use]);
/**
 * A WALLET MADE JUST NOW (kanban #6019): `made`, sealed with it, is the time of the first hand-over after its creation, and only of that one (verify-page.js). Until then the wallet had no
 * place to receive anything, so its history needs no reading: the frame opens it as new. In doubt - older than MADE_NEW_MS, a time ahead of this clock, no number - it is read in full.
 */
export const MADE_NEW_MS = 120000;
export const madeJustNow = (made, nowMs = Date.now()) => Number.isSafeInteger(made) && made <= nowMs && nowMs - made < MADE_NEW_MS;
/**
 * THE NODES A WALLET IS HANDED, THE CHOSEN ONE ALWAYS AMONG THEM (kanban #8415): the frame finds its hoster by the origin of the node's page in this list, so a
 * node typed by its address and missing here has every ask refused. `verifiedAt` (node hex -> address, from the node list) is only read: its other readers keep
 * the address a listed node is known at. `chosen` { node, endpoint }, the node picked and checked, or null. It goes at the address it was chosen at, marked
 * `keep` (sealWallet drops it last of none); where it is not listed so, it stands first, and an entry of another key at its origin is left out.
 */
export function nodesForWallet(verifiedAt, chosen = null) {
  const listed = [...verifiedAt].map(([node, endpoint]) => ({ node, endpoint }));
  if (!chosen || !chosen.node || !chosen.endpoint) return listed;
  const at = walletOriginOf(chosen.endpoint), same = (n) => n.node === chosen.node && n.endpoint === chosen.endpoint;
  if (listed.some(same)) return listed.map((n) => (same(n) ? { ...n, keep: true } : n));
  return [{ node: chosen.node, endpoint: chosen.endpoint, keep: true }, ...listed.filter((n) => !at || walletOriginOf(n.endpoint) !== at || n.node === chosen.node)];
}
/** The longest sealed wallet the frame opens, and the longest address of a node sealed with it (kanban #6714). */
const SEALED_MOST = 16000, NODE_ADDRESS_MOST = 512;
/** THE WALLET SEALED FOR THE HAND-OVER: { seed, nwc, nodes, federation, before?, made? } (`before`: where the login page knows this wallet was; `elsewhere`: it does not know, and there is more than one place, kanban #7202) under the wallet key (AES-GCM), "v1.<base64 iv || ciphertext>". */
export async function sealWallet(keyHex, w, { subtle = globalThis.crypto.subtle, random = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n)) } = {}) {
  if (!/^[0-9a-f]{64}$/.test(String(keyHex)) || !/^[0-9a-f]{64}$/.test(String(w && w.seed))) throw new Error('a wallet is sealed by a 32-byte key and names a 32-byte seed');
  // ONE NODE'S ADDRESS DOES NOT KEEP THE WALLET SHUT (kanban #6714): the frame opens at most SEALED_MOST characters. A node with an address longer than any real one is left out, and where
  // it is still too much the longest ones go first: the wallet opens at every other node. The chosen one (`keep`, #8415) is not dropped for its length
  let nodes = (w.nodes || []).filter((n) => n && String(n.endpoint || '').length <= NODE_ADDRESS_MOST);
  const textOf = () => new TextEncoder().encode(JSON.stringify({ seed: w.seed, nwc: w.nwc || null, nodes, federation: w.federation || null, ...(typeof w.before === 'string' ? { before: w.before } : {}), ...(w.elsewhere === true ? { elsewhere: true } : {}), ...(Number.isSafeInteger(w.made) ? { made: w.made } : {}) }));
  let plain = textOf(); const most = Math.floor(SEALED_MOST * 3 / 4) - 32;   // base64 of iv, text and the cipher's tag
  while (plain.length > most && nodes.some((n) => !n.keep)) { const longest = nodes.filter((n) => !n.keep).reduce((a, n) => (String(n.endpoint).length >= String(a.endpoint).length ? n : a)); nodes = nodes.filter((n) => n !== longest); plain = textOf(); }
  if (plain.length > most) throw new Error('its wallet connection is too long');
  const iv = random(12);
  const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, await aesKey(keyHex, 'encrypt', subtle), plain));
  const out = new Uint8Array(12 + ct.length); out.set(iv, 0); out.set(ct, 12);
  return `v1.${b64P(out)}`;
}
/** The sealed wallet opened by the wallet key: { seed, nwc, nodes } or null (another key, altered, not one). */
export async function openSealedWallet(keyHex, sealed, { subtle = globalThis.crypto.subtle } = {}) {
  try {
    if (!/^[0-9a-f]{64}$/.test(String(keyHex)) || !/^v1\.[A-Za-z0-9+/=]{40,16000}$/.test(String(sealed))) return null;
    const b = unb64P(String(sealed).slice(3));
    const plain = await subtle.decrypt({ name: 'AES-GCM', iv: b.subarray(0, 12) }, await aesKey(keyHex, 'decrypt', subtle), b.subarray(12));
    const j = JSON.parse(new TextDecoder().decode(plain));
    return /^[0-9a-f]{64}$/.test(String(j.seed)) ? { seed: j.seed, nwc: j.nwc || null, nodes: Array.isArray(j.nodes) ? j.nodes : [], federation: typeof j.federation === 'string' ? j.federation : null, ...(typeof j.before === 'string' ? { before: j.before } : {}), ...(j.elsewhere === true ? { elsewhere: true } : {}), ...(Number.isSafeInteger(j.made) ? { made: j.made } : {}) } : null;
  } catch { return null; }
}
/** The wallet key from a cookie string, or null. */
export const walletKeyOf = (cookie) => { const m = new RegExp(`(?:^|;\\s*)${WALLET_KEY_COOKIE}=([0-9a-f]{64})`).exec(String(cookie || '')); return m ? m[1] : null; };

/** What the header shows (owner 2026-12-14): the whole balance, and "x sat in play this round" beside it while a pocket is open. */
export function balanceLabel(b) {
  if (!b || !b.ok || !/^\d+$/.test(String(b.totalMsat))) return { sats: null, line: null };
  return { sats: (BigInt(b.totalMsat) / 1000n).toString(), line: b.line || null };
}

/**
 * THE LOBBY MOUNTS THE FRAME (the node's page, kanban #4895): an invisible iframe of the wallet page at the trusted origin the hand-over named,
 * a client that talks to it only, and its state ({ paired, hoster, ms }) as it reports it; `overlay(el)` lays the frame over a button for the
 * player's first paid tap (the frame asks storage access or opens the pairing popup itself). { client, frame, state, ready, overlay }.
 */
export function mountWalletFrame({ doc = globalThis.document, win = globalThis.window, store = globalThis.localStorage, onState = () => {}, onLateReturn = () => {} } = {}) {
  let src = null, login = null, sealed = null;
  try { src = store.getItem(WALLET_FRAME_KEY); login = store.getItem(WALLET_LOGIN_KEY); sealed = store.getItem(WALLET_SEALED_KEY); } catch { src = null; }
  const origin = walletOriginOf(src);
  if (!origin || walletOriginOf(login) !== origin || !ourLogin(src)) return null;   // kanban #6937: the login page's own frame only
  const frame = doc.createElement('iframe');
  frame.src = src; frame.title = 'Bitcoin Arena wallet'; frame.setAttribute('aria-hidden', 'true'); frame.tabIndex = -1;
  frame.style.cssText = 'position:absolute;width:0;height:0;border:0;visibility:hidden';
  doc.body.appendChild(frame);
  const state = { paired: false, hoster: null, ms: null, needsTap: false, how: null, stopped: null };
  let paired, ready; const wait = () => { ready = new Promise((r) => { paired = r; }); }; wait();
  let tapped = null;
  win.addEventListener('message', (ev) => {
    if (ev.source !== frame.contentWindow || walletOriginOf(ev.origin) !== origin) return;
    const d = ev.data; if (!d || d.proto !== WALLET_FRAME_PROTO || d.t !== WALLET_MSG.state) return;
    // the frame asks for the sealed wallet the hand-over left here (ciphertext: this page cannot open it)
    if (d.wantsSealed) frame.contentWindow.postMessage({ proto: WALLET_FRAME_PROTO, t: WALLET_MSG.sealed, sealed, login }, origin);
    // the frame's wallet stopped and loads again, or could not be opened (kanban #6823): the words stand until it is paired again, and `ready` waits for that
    const was = state.paired; if (was && !d.paired) wait();
    const why = d.paired ? null : typeof d.stopped === 'string' && d.stopped ? (d.stopped === WALLET_STOPPED ? WALLET_STOPPED : WALLET_STOPPED_AGAIN) : state.stopped;
    if (d.paired) client.gone(null); else if (why) client.gone(why, { drop: !!d.fresh }); else if (was && d.fresh) client.gone('it was loaded again', { drop: true });
    Object.assign(state, { stopped: why, paired: !!d.paired, hoster: d.hoster === undefined ? undefined : d.hoster || null, ms: d.ms, needsTap: !!d.needsTap, how: d.how || null });
    onState({ ...state });
    if (state.paired) { paired({ ...state }); if (tapped) { const t = tapped; tapped = null; unlay(); t({ ...state }); } }
  });
  const client = walletFrameClient(frame.contentWindow, origin, { listen: (f) => win.addEventListener('message', f), onLateReturn });
  // THE FIRST PAID TAP LANDS IN THE FRAME (the Storage Access API takes a tap in the frame's own document): the frame is laid over the
  // button for that one tap, nearly invisible; the frame then reaches its own origin's cookie (or opens the pairing popup itself) and says paired
  const unlay = () => { frame.style.cssText = 'position:absolute;width:0;height:0;border:0;visibility:hidden'; };
  const overlay = (el) => new Promise((resolve) => {
    const r = el.getBoundingClientRect();
    frame.style.cssText = `position:fixed;left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px;border:0;opacity:0.01;z-index:2147483647`;
    tapped = resolve;
  });
  // no pairPopup here (review #4916 F3): the frame opens the pairing popup itself (wallet-page.js, pairPopupUrl), never the node's page
  return { client, frame, state, get ready() { return ready; }, overlay };
}
