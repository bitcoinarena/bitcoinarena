// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE WALLET FRAME (kanban #4895, spec ruling 14792; owner 2026-12-14: "a bad node must never take more than its bond", and seamless play).
//
// The seed, the main balance and the wallet connection (NWC) never leave the TRUSTED ORIGIN - the origin of the login page the player came from:
// arena-verify.github.io, or the player's own copy (SELF-HOST.md: an own web server, an IPFS gateway, localhost). Nothing here names an origin;
// the login page hands its own to the node page, and the node page frames wallet.html from that origin. Inside the node's page the frame:
//
//   - talks only to its parent, and only when the parent's origin is one of the nodes the login page verified (handed over at pairing);
//   - answers the lobby's few asks over postMessage (each side names the other's origin as targetOrigin): hello, balance, pocket.fund,
//     pocket.return, pocket.spent, pay;
//   - funds a POCKET for one paid entry only: the round's seats (the committee the frame itself checked, never the node's word) sign a pocket
//     ticket for this hoster - the node of the parent's origin, never a hoster the page names - and only a threshold of them is funded against;
//     the amount is the entry's stake and fees, at most the player's own limit (arena-protocol pocket.js);
//   - shows the WHOLE balance: main wallet + open pockets, "x sat in play this round" (owner 2026-12-14).
//
// PAIRING (storage partitioning: a frame's storage is kept apart per top site, so the frame at seat1 starts empty): the sealed wallet the
// hand-over left at the node (ciphertext) opened by the wallet key in the login origin's own cookie, else - on the player's first paid tap - the
// Storage Access API or the pairing popup the frame opens itself (wallet-page.js); what it gets is kept in its own partitioned storage.
//
// THE LOBBY (pocket-lobby.js, kanban #4895 part 4): with the flag on the hand-over carries no seed and no wallet connection; the lobby runs
// on a session seed made at the node origin, whose wallet is the pocket, mounts this frame (mountWalletFrame) and asks it for the balance,
// deposits and each entry's pocket; what the pocket still holds afterwards goes back here (receive).
import { toHex, fromHex, sha256 } from '../../arena-protocol/src/hash.js';
import { decodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { decodeBolt11 } from '../../arena-protocol/src/bolt11.js';
import { dayEntryPlayerDigest } from '../../arena-protocol/src/entry-proof.js';
import { pocketAmountFor, pocketTicketId, pocketTicketToJson, pocketTicketFromJson, pocketTicketStands, pocketThreshold, pocketScopeDigest, pocketScopeStands, wholeBalance, POCKET_HOST_FULL } from '../../arena-protocol/src/pocket.js';

export const WALLET_FRAME_PROTO = 'arena-wallet/1';
export const WALLET_FRAME_FILE = 'wallet.html';
/** How long the lobby waits for one answer of the frame (a pocket's tickets ask every seat). */
export const WALLET_CALL_MS = 20000;
/** Each seat is asked for its ticket signature at most this long; a threshold answering is enough. */
export const POCKET_TICKET_ASK_MS = 6000;

/** An origin as compared here: scheme://host[:port], lower case; null for anything else. */
export function walletOriginOf(u) {
  try { const x = new URL(String(u)); if (x.protocol !== 'https:' && x.protocol !== 'http:') return null; return x.origin.toLowerCase(); } catch { return null; }
}

/** The address of the trusted origin's file next to the login page: `trusted` is the login page's directory URL (its origin + path). */
export function trustedFile(trusted, file) {
  const base = new URL(String(trusted)); if (!base.pathname.endsWith('/')) base.pathname = base.pathname.replace(/[^/]*$/, '');
  return new URL(file, base).href;
}

/**
 * ASK THE ROUND'S SEATS FOR A POCKET TICKET (each seat's POST /pocket-ticket, all at once). `seats` [{ pubkey hex, endpoint }]; `signTicket(id)`
 * the player's BIP-340 signature (hex). Resolves once `need` seats signed or every seat answered: { sigs: [{ seat, sig }], full, refusals }.
 */
export async function askPocketTicket({ ticket, seats, need, signTicket, fetcher = fetch, ms = POCKET_TICKET_ASK_MS }) {
  const id = pocketTicketId(ticket), body = JSON.stringify({ ticket: pocketTicketToJson(ticket), playerSig: await signTicket(id) });
  const sigs = [], refusals = [], held = []; let full = false, belowVersion = false;
  await new Promise((resolve) => {
    let left = seats.length; if (!left) resolve();
    const done = () => { if (--left <= 0 || sigs.length >= need) resolve(); };
    for (const s of seats) {
      const ctl = typeof AbortController === 'function' ? new AbortController() : null;
      const t = setTimeout(() => ctl && ctl.abort(), ms);
      Promise.resolve().then(() => fetcher(`${String(s.endpoint).replace(/\/+$/, '')}/pocket-ticket`, { method: 'POST', headers: { 'content-type': 'application/json' }, body, ...(ctl ? { signal: ctl.signal } : {}) }))
        .then(async (r) => { let j = null; try { j = await r.json(); } catch { j = null; }
          if (j && j.ok && String(j.seat).toLowerCase() === String(s.pubkey).toLowerCase() && j.id === toHex(id)) sigs.push({ seat: String(j.seat).toLowerCase(), sig: String(j.sig) });
          else { if (j && j.full) full = true; if (j && j.belowVersion) belowVersion = true; if (j && j.held && typeof j.held === 'object') held.push(j.held); refusals.push(`${s.pubkey.slice(0, 8)}: ${(j && j.why) || `HTTP ${r.status}`}`); } })
        .catch((e) => refusals.push(`${String(s.pubkey).slice(0, 8)}: ${e && e.name === 'AbortError' ? 'no answer' : (e && e.message) || e}`))
        .finally(() => { clearTimeout(t); done(); });
    }
  });
  return { id, sigs, full, belowVersion, refusals, held };
}

/** The refusal when a ticket was funded already (#5152 F3): the page asks again with another order (another round key, another ticket). */
export const TICKET_FUNDED = 'this pocket ticket was funded already - the seats count it once; ask with another order';
const fundedOnce = (rec) => !!rec && (rec.state === 'funding' || rec.state === 'funded');
const notesHash = (ecash) => toHex(sha256(new TextEncoder().encode(String(ecash))));

/**
 * THE TICKETS THIS WALLET FUNDED (state machine audit #5152 F3/F5): ticket id -> { state funding | funded | unsent | returned, round, amountMsat,
 * paidMsat, notes (hash of the notes sent), at }. Over `store` ({ getItem, setItem }: the login origin's localStorage, which every tab and every
 * frame of that origin at one node shares) it is read fresh on every ask, so a reloaded frame or another tab sees what was sent; without a
 * store it lives in memory. Old entries (past the round's close + a day) are dropped when it grows past 500.
 */
export function pocketLedger(store = null, { key = 'arena.wallet.tickets', now = () => Date.now() } = {}) {
  const mem = new Map();
  const read = () => { if (!store) return mem; try { return new Map(Object.entries(JSON.parse(store.getItem(key) || '{}'))); } catch { return new Map(); } };
  const write = (m) => {
    if (!store) return;
    let e = [...m.entries()];
    if (e.length > 500) e = e.filter(([, r]) => fundedOnce(r) || !(Number(r.at) < now() - 7 * 86_400_000)).slice(-500);
    store.setItem(key, JSON.stringify(Object.fromEntries(e)));
  };
  return {
    get: (id) => { const r = read().get(String(id)); return r ? { ...r } : null; },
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
// main wallet. `onPockets(map)` is told after every change, so the pockets outlive a reload (review #4916 F2).
export function walletFrameServer({ nodes, parentOrigin, wallet, identity, committeeOf, verify, nwc = null, playerMostMsat = null, fetcher = fetch, now = () => Date.now(),
  askTicket = askPocketTicket, pockets: given = undefined, keys = null, collect = null, onPockets = () => {}, ledger = pocketLedger(), lock = inRealmLock() }) {
  const parent = walletOriginOf(parentOrigin);
  const hosterOf = new Map((nodes || []).map((n) => [walletOriginOf(n.endpoint), String(n.node).toLowerCase()]).filter(([o, k]) => o && /^[0-9a-f]{64}$/.test(k)));
  const hoster = parent ? hosterOf.get(parent) || null : null;
  const pockets = given instanceof Map ? given : new Map();   // round hex -> { round, amountMsat, state, ticketId, scope, paidMsat } (kept across a restart)
  // A MAIN WALLET THAT DOES NOT OPEN IS SAID, NEVER SHOWN AS 0 SAT (review #4916 F10)
  const balance = async () => {
    let main; try { main = BigInt(await wallet.balanceMsat()); } catch (e) { return { ok: false, why: `the main wallet did not open: ${(e && e.message) || e}` }; }
    const b = wholeBalance({ mainMsat: main, pockets: [...pockets.values()] });
    return { ok: true, mainMsat: String(b.mainMsat), pocketMsat: String(b.pocketMsat), totalMsat: String(b.totalMsat), line: b.line };
  };
  const saved = () => { try { onPockets(pockets); } catch { /* kept for this visit only */ } };
  const withBalance = async (o) => { saved(); const b = await balance(); return b.ok ? { ...o, balance: b } : o; };
  const HEX64F = /^[0-9a-f]{64}$/;
  const orderOf = (o) => { const n = Number(o ?? 0); return Number.isInteger(n) && n >= 0 && n <= 0xffffffff ? n : null; };
  // THE ENTRY'S ROUND KEY, HELD HERE (frame-signed entries, kanban #4895): with `keys`, else the identity (an older page's frame)
  const roundKeyOf = (rid, order) => (keys ? keys.roundKey(rid, order) : identity);
  const consentOf = (rid, k) => (keys && typeof keys.consent === 'function' ? keys.consent(rid, k.pubkey) : null);
  const refuse = (why, extra = {}) => ({ ok: false, why, ...extra });
  const asks = {
    hello: async () => ({ ok: true, player: toHex(identity.pubkey), hoster, framedKeys: !!keys }),
    // THE ENTRY'S ROUND KEY (kanban #4895 protocol 42): the key a paid entry names, made here; the node page deals the stake and builds the
    // entry under it, but cannot collect what the round pays it. { player, order, identityPubkey, identitySig }
    'pocket.key': async ({ contract: hexContract, order }) => {
      if (!keys) return refuse('this wallet makes no round keys');
      const n = orderOf(order); if (n === null) return refuse('an order number is a whole number from 0');
      let c; try { c = decodeRoundContract(fromHex(String(hexContract))); } catch { return refuse('that is not a round contract'); }
      const rid = roundId(c), k = roundKeyOf(rid, n), cs = consentOf(rid, k);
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
    // WHAT A ROUND OWES THIS FRAME'S ROUND KEY, INTO THE MAIN WALLET (its payout, its stake back, its refund): only this frame holds the key
    collect: async ({ contract: hexContract, order }) => {
      if (!collect) return refuse('this wallet collects nothing');
      const n = orderOf(order); if (n === null) return refuse('an order number is a whole number from 0');
      let c; try { c = decodeRoundContract(fromHex(String(hexContract))); } catch { return refuse('that is not a round contract'); }
      const rid = roundId(c);
      let got; try { got = await collect({ contract: c, roundId: rid, order: n }); } catch (e) { return refuse(`not collected: ${(e && e.message) || e}`); }
      const p = pockets.get(toHex(rid)); if (p && got && got.collected) p.collected = true;
      return withBalance({ ok: true, collected: !!(got && got.collected), creditedMsat: String((got && got.creditedMsat) || 0n), why: (got && got.why) || null });
    },
    balance: async () => balance(),
    // ONE ENTRY'S POCKET: { contract (hex), needMsat, session (hex, the node page's session key) }; no session key, no pocket (review #4916 F1d)
    'pocket.fund': async ({ contract: hexContract, needMsat, session, order }) => {
      if (!/^[0-9a-f]{64}$/.test(String(session || ''))) return refuse('a pocket is funded only for the node page\'s session key (32 bytes hex)');
      const n = orderOf(order); if (n === null) return refuse('an order number is a whole number from 0');
      let c; try { c = decodeRoundContract(fromHex(String(hexContract))); } catch { return refuse('that is not a round contract'); }
      const rid = roundId(c), ridHex = toHex(rid);
      const amount = pocketAmountFor(c, { needMsat: BigInt(String(needMsat || 0)), playerMostMsat });
      if (!amount.ok) return refuse(amount.why);
      if (!(BigInt(now()) < BigInt(c.entryCloseMs))) return refuse('that round\'s entry is closed');
      const was = pockets.get(ridHex);
      if (was && was.state === 'funded') return refuse('this round\'s pocket is already funded');
      const cm = await committeeOf(c, ridHex);
      if (!cm || !cm.ok) return refuse(`the round's seats could not be checked: ${(cm && cm.why) || 'no answer'}`);
      // THE TICKET NAMES THE ENTRY'S ROUND KEY (made here) AND THIS PLAYER'S CLAIM KEY AT THIS HOSTER (protocol 42, #4894 spec 14810 point 2)
      const rk = roundKeyOf(rid, n);
      const claimKey = keys && typeof keys.claimKey === 'function' ? keys.claimKey(fromHex(hoster)).pubkey : identity.pubkey;
      // THE TICKET SIGNS ITS ISSUE TIME (spec ruling #5226 comment 15743, kanban #5247): the time this frame asks at; each seat signs it only within
      // 2 minutes of its own clock
      let ticket = { hoster: fromHex(hoster), round: rid, player: rk.pubkey, claimKey, amountMsat: amount.amountMsat, expiryMs: BigInt(c.entryCloseMs), issuedMs: BigInt(now()) };
      // ONE TICKET IS FUNDED ONCE (state machine audit #5152 F3): the seats count a ticket id once, so the frame never sends a second pocket on it
      // - unless the first came back whole (the very notes it sent, taken as new: pocket.return). Kept in storage every tab of this origin shares.
      let tid = toHex(pocketTicketId(ticket));
      if (fundedOnce(ledger.get(tid))) return refuse(TICKET_FUNDED);
      const need = pocketThreshold(c), seats = cm.seats.filter((s) => s.pubkey.toLowerCase() !== hoster);
      let asked = await askTicket({ ticket, seats, need, signTicket: async (id) => toHex(await rk.sign(id)), fetcher });
      // THIS ROUND KEY'S TICKET, SIGNED BEFORE (a retry, a reload, another tab): a seat answers the one it holds; the same ticket in every field but
      // the issue time is asked again once, with the issue time the seats signed - and it is the same ticket for the funded-once ledger
      const same = (j) => { try { const h = pocketTicketFromJson(j); return toHex(h.hoster) === hoster && toHex(h.round) === ridHex && toHex(h.player) === toHex(rk.pubkey)
        && toHex(h.claimKey) === toHex(claimKey) && h.amountMsat === amount.amountMsat && h.expiryMs === BigInt(c.entryCloseMs) ? h : null; } catch { return null; } };
      const earlier = asked.sigs.length < need ? (asked.held || []).map(same).find(Boolean) : null;
      if (earlier && earlier.issuedMs !== ticket.issuedMs) {
        ticket = earlier; tid = toHex(pocketTicketId(ticket));
        if (fundedOnce(ledger.get(tid))) return refuse(TICKET_FUNDED);
        asked = await askTicket({ ticket, seats, need, signTicket: async (id) => toHex(await rk.sign(id)), fetcher });
      }
      if (asked.sigs.length === 0 && asked.belowVersion) return refuse('that round is below protocol 42: no pocket ticket is signed for it', { belowVersion: true });
      const st = pocketTicketStands(ticket, asked.sigs, { seats: cm.seats.map((s) => s.pubkey), need, verify });
      if (!st.ok) return refuse(asked.full ? POCKET_HOST_FULL : st.why, { full: asked.full, refusals: asked.refusals.slice(0, 7) });
      // WRITE AHEAD, UNDER THE LOCK EVERY TAB SHARES: the ticket is marked before the notes leave; two asks (or two tabs) cannot both pass
      const took = await lock(`arena-pocket-ticket-${tid}`, async () => {
        if (fundedOnce(ledger.get(tid))) return { ok: false };
        ledger.set(tid, { state: 'funding', round: ridHex, amountMsat: String(amount.amountMsat), paidMsat: '0', at: now() });
        return { ok: true };
      });
      if (!took.ok) return refuse(TICKET_FUNDED);
      let sent; try { sent = JSON.parse(await wallet.sendEcash(String(amount.amountMsat))); } catch (e) {
        ledger.set(tid, { ...ledger.get(tid), state: 'unsent' });   // the frame handed no notes out: nothing of this ticket is in the node page's hands
        return refuse(`the main wallet could not pay the pocket: ${(e && e.message) || e}`);
      }
      if (!sent || typeof sent.ecash !== 'string') { ledger.set(tid, { ...ledger.get(tid), state: 'unsent' }); return refuse('the main wallet answered no notes'); }
      ledger.set(tid, { ...ledger.get(tid), state: 'funded', notes: notesHash(sent.ecash) });
      const scope = { session: String(session), ticketId: toHex(st.id), mostMsat: String(amount.amountMsat), expiryMs: String(c.entryCloseMs) };
      const scopeSig = toHex(await identity.sign(pocketScopeDigest({ ...scope, session: fromHex(scope.session), ticketId: st.id })));
      pockets.set(ridHex, { round: ridHex, amountMsat: amount.amountMsat, state: 'funded', ticketId: toHex(st.id), paidMsat: 0n, closeMs: Number(c.entryCloseMs), scope: { ...scope, sig: scopeSig },
        order: n, contract: String(hexContract), ticket: { ...pocketTicketToJson(ticket), sigs: asked.sigs } });
      const cs = consentOf(rid, rk);
      return withBalance({ ok: true, round: ridHex, order: n, player: toHex(rk.pubkey), ...(cs ? { identityPubkey: toHex(cs.identityPubkey), identitySig: toHex(cs.identitySig) } : {}),
        amountMsat: String(amount.amountMsat), ecash: sent.ecash, ticket: { ...pocketTicketToJson(ticket), sigs: asked.sigs }, scope: { ...scope, sig: scopeSig } });
    },
    // WHAT THE POCKET STILL HOLDS, BACK AT ONCE (ruling point 1): the notes received into the main wallet
    'pocket.return': async ({ round, ecash }) => {
      const p = pockets.get(String(round || '').toLowerCase());
      if (!p) return refuse('no pocket of that round');
      if (typeof ecash === 'string' && ecash) {
        let got; try { got = JSON.parse(await wallet.receiveEcash(ecash)); } catch (e) { return refuse(`the notes were not taken: ${(e && e.message) || e}`); }
        if (!got || (got.state !== 'Success' && got.state !== 'AlreadyReceived')) return refuse(`the notes were not taken: ${got && got.state}`);
        // THE TICKET IS FREE AGAIN ONLY FOR THE VERY NOTES IT SENT, TAKEN AS NEW (#5152 F3): a part, other notes or notes taken before free nothing
        const rec = p.ticketId ? ledger.get(p.ticketId) : null;
        if (rec && rec.state === 'funded' && got.state === 'Success' && rec.notes === notesHash(ecash)) ledger.set(p.ticketId, { ...rec, state: 'returned' });
      }
      p.state = 'returned';
      return withBalance({ ok: true });
    },
    // THE POCKET WENT INTO THE ROUND'S LOCK (the payout names the main wallet): no longer shown as in play
    'pocket.spent': async ({ round }) => {
      const p = pockets.get(String(round || '').toLowerCase());
      if (!p) return refuse('no pocket of that round');
      if (p.state === 'funded') p.state = 'spent';
      return withBalance({ ok: true });
    },
    // WHAT THE NODE PAGE HANDS BACK (the rest of a pocket after its lock, a round's payout or refund collected into the session wallet): notes
    // into the main wallet. Giving money is no risk, so no pocket is needed; a round named marks its pocket returned.
    receive: async ({ ecash, round }) => {
      if (typeof ecash !== 'string' || !ecash) return refuse('no notes to take');
      let got; try { got = JSON.parse(await wallet.receiveEcash(ecash)); } catch (e) { return refuse(`the notes were not taken: ${(e && e.message) || e}`); }
      if (!got || (got.state !== 'Success' && got.state !== 'AlreadyReceived')) return refuse(`the notes were not taken: ${got && got.state}`);
      const p = round ? pockets.get(String(round).toLowerCase()) : null;
      if (p && p.state === 'funded') p.state = 'returned';
      return withBalance({ ok: true });
    },
    // THE POCKETS THIS FRAME FUNDED (a lobby that missed an answer learns what exists: review #4916 F10)
    pockets: async () => ({ ok: true, pockets: [...pockets.values()].map((p) => ({ round: p.round, amountMsat: String(p.amountMsat), state: p.state, closeMs: p.closeMs })) }),
    // A DEPOSIT INTO THE MAIN WALLET: an invoice of the main wallet (money in; the lobby shows it)
    deposit: async ({ msat }) => {
      if (typeof wallet.depositInvoice !== 'function') return refuse('this wallet makes no deposit invoices');
      let m; try { m = BigInt(String(msat)); } catch { return refuse('a deposit names its amount in msat'); }
      if (m <= 0n) return refuse('a deposit is more than 0 sat');
      try { const d = await wallet.depositInvoice(m); return { ok: true, invoice: String(d.invoice), amountMsat: String(d.amountMsat ?? m) }; }
      catch (e) { return refuse(`no deposit invoice: ${(e && e.message) || e}`); }
    },
    // NWC STAYS HERE (ruling point 4): the node page asks per payment; paid only within a live pocket's amount
    pay: async ({ round, bolt11 }) => {
      if (!nwc) return refuse('no wallet connection');
      const p = pockets.get(String(round || '').toLowerCase());
      if (!p || p.state !== 'funded' || !(now() < p.closeMs)) return refuse('no live pocket of that round to pay from');
      // THE SCOPE THIS FRAME SIGNED STILL STANDS (ruling 14792 point 3): signed by this player, not expired
      const sc = pocketScopeStands(p.scope || {}, { player: identity.pubkey, verify, nowMs: now() });
      if (!sc.ok) return refuse(`that pocket's scope does not stand: ${sc.why}`);
      let inv; try { inv = decodeBolt11(String(bolt11)); } catch { inv = null; }
      const msat = inv && inv.amountMsat != null ? BigInt(inv.amountMsat) : null;
      if (msat === null || msat <= 0n) return refuse('an invoice without an amount is not paid');
      // WRITE AHEAD (state machine audit #5152 F5): the amount is counted in the storage every frame of this origin reads BEFORE the payment
      // goes out, so a frame re-added (or another tab) while it is out does not pay it again; it is taken back only on a definite failure
      const room = await lock(`arena-pocket-ticket-${p.ticketId}`, async () => {
        const rec = p.ticketId ? ledger.get(p.ticketId) : null;
        const had = rec && /^\d+$/.test(String(rec.paidMsat || '')) ? BigInt(rec.paidMsat) : 0n;
        if (had > p.paidMsat) p.paidMsat = had;
        if (p.paidMsat + msat > p.amountMsat) return { ok: false };
        p.paidMsat += msat;
        if (rec) ledger.set(p.ticketId, { ...rec, paidMsat: String(p.paidMsat) });
        saved();
        return { ok: true };
      });
      if (!room.ok) return refuse(`that invoice asks more than the pocket's ticket (${p.amountMsat - p.paidMsat} msat left)`);
      const unpay = () => {
        p.paidMsat -= msat;
        const rec = p.ticketId ? ledger.get(p.ticketId) : null;
        if (rec) { let had = 0n; try { had = BigInt(rec.paidMsat || 0); } catch { had = 0n; } ledger.set(p.ticketId, { ...rec, paidMsat: String(had >= msat ? had - msat : 0n) }); }
        saved();
      };
      let paid; try { paid = await nwc.pay(String(bolt11)); } catch (e) { unpay(); return refuse(`not paid: ${(e && e.message) || e}`); }
      // a wallet that may have paid (the relay failed after the request went out) keeps the amount counted against the pocket
      if (paid && paid.ok === false) { if (!paid.unknown) unpay(); return refuse(`not paid: ${paid.why}`, { unknown: !!paid.unknown }); }
      saved();
      return { ok: true, paid };
    },
  };
  return {
    hoster,
    pockets,
    /** One message: from the parent's origin only, which must be a verified node; null when it is not ours to answer. */
    async handle(data, origin) {
      if (!data || data.proto !== WALLET_FRAME_PROTO || typeof data.ask !== 'string') return null;
      if (!parent || walletOriginOf(origin) !== parent) return null;
      const reply = (o) => ({ proto: WALLET_FRAME_PROTO, id: data.id, ...o });
      if (!hoster) return reply(refuse('this page is not at a node the login page verified'));
      const f = Object.prototype.hasOwnProperty.call(asks, data.ask) ? asks[data.ask] : null;
      if (!f) return reply(refuse(`no such ask: ${data.ask}`));
      try { return reply(await f(data.args || {})); } catch (e) { return reply(refuse(String((e && e.message) || e))); }
    },
  };
}

/**
 * THE LOBBY'S SIDE: `frame` the frame's window (iframe.contentWindow), `trustedOrigin` the login page's origin handed over. Every ask is posted
 * with that origin as target; a reply is taken only from that window and that origin.
 */
export function walletFrameClient(frame, trustedOrigin, { listen = (f) => globalThis.addEventListener('message', f), ms = WALLET_CALL_MS } = {}) {
  const origin = walletOriginOf(trustedOrigin);
  if (!origin) throw new Error('the wallet frame\'s origin is the login page\'s own, and none was handed over');
  const waiting = new Map(); let n = 0;
  listen((ev) => {
    if (!ev || ev.source !== frame || walletOriginOf(ev.origin) !== origin) return;
    const d = ev.data; if (!d || d.proto !== WALLET_FRAME_PROTO || !waiting.has(d.id)) return;
    const w = waiting.get(d.id); waiting.delete(d.id); clearTimeout(w.t); w.resolve(d);
  });
  const ask = (name, args = {}) => new Promise((resolve) => {
    const id = `${Date.now().toString(36)}-${++n}`;
    const t = setTimeout(() => { waiting.delete(id); resolve({ ok: false, why: 'the wallet did not answer' }); }, ms);
    waiting.set(id, { resolve, t });
    frame.postMessage({ proto: WALLET_FRAME_PROTO, id, ask: name, args }, origin);
  });
  return { origin, ask, balance: () => ask('balance'), hello: () => ask('hello'),
    fund: (o) => ask('pocket.fund', o), giveBack: (round, ecash) => ask('pocket.return', { round, ecash }), spent: (round) => ask('pocket.spent', { round }), pay: (round, bolt11) => ask('pay', { round, bolt11 }),
    receive: (ecash, round = null) => ask('receive', { ecash, round }), pockets: () => ask('pockets'), deposit: (msat) => ask('deposit', { msat: String(msat) }),
    key: (contract, order = 0) => ask('pocket.key', { contract, order }), collect: (contract, order = 0) => ask('collect', { contract, order }),
    dayConsent: (contract, order, entryId) => ask('pocket.dayconsent', { contract, order, entryId }) };
}

/**
 * THE LOGIN PAGE ANSWERS A PAIRING (its own origin only: a wallet frame of this origin inside a verified node's page asks over top.opener, or the
 * pairing popup answers the frames of its opener). What it hands: the seed, the wallet connection, the verified nodes and the trusted origin.
 * `ev` a message event at the login page; `pairing()` -> { seedHex, nwc, nodes } or null (not signed in).
 */
export function pairingAnswer(ev, { selfOrigin, pairing }) {
  if (!ev || walletOriginOf(ev.origin) !== walletOriginOf(selfOrigin) || !ev.data || ev.data.proto !== WALLET_FRAME_PROTO || ev.data.ask !== 'pair') return null;
  const p = pairing(); if (!p || !p.seedHex) return null;
  return pairedMessage(p, String(ev.data.nonce || ''));
}
/** THE ONE PAIRING MESSAGE (review #4916 F3): the seed, the wallet connection, the verified nodes and the federation, to a frame of our origin only. */
export function pairedMessage(p, nonce = '') {
  return { proto: WALLET_FRAME_PROTO, t: 'paired', nonce, seed: p.seedHex, nwc: p.nwc || null, nodes: p.nodes || [], federation: p.federation || null,
    ...(/^[0-9a-f]{64}$/.test(String(p.walletKey || '')) ? { walletKey: p.walletKey } : {}) };
}

/** The keys the node's hand-over page keeps the trusted origin's two addresses and the sealed wallet under (verify-sw.html, kanban #4895). */
export const WALLET_FRAME_KEY = 'arena.wallet.frame', WALLET_LOGIN_KEY = 'arena.wallet.login', WALLET_SEALED_KEY = 'arena.wallet.sealed';
/** The login origin's cookie that holds the wallet key (64 hex). */
export const WALLET_KEY_COOKIE = 'arena_wk';

const b64P = (u) => { let s = ''; for (let i = 0; i < u.length; i += 4096) s += String.fromCharCode(...u.subarray(i, i + 4096)); return btoa(s); };
const unb64P = (t) => Uint8Array.from(atob(String(t)), (c) => c.charCodeAt(0));
const aesKey = (hex, use, subtle) => subtle.importKey('raw', fromHex(hex), { name: 'AES-GCM' }, false, [use]);
/** THE WALLET SEALED FOR THE HAND-OVER: { seed, nwc, nodes, federation } under the wallet key (AES-GCM), "v1.<base64 iv || ciphertext>". */
export async function sealWallet(keyHex, w, { subtle = globalThis.crypto.subtle, random = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n)) } = {}) {
  if (!/^[0-9a-f]{64}$/.test(String(keyHex)) || !/^[0-9a-f]{64}$/.test(String(w && w.seed))) throw new Error('a wallet is sealed by a 32-byte key and names a 32-byte seed');
  const iv = random(12), plain = new TextEncoder().encode(JSON.stringify({ seed: w.seed, nwc: w.nwc || null, nodes: w.nodes || [], federation: w.federation || null }));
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
    return /^[0-9a-f]{64}$/.test(String(j.seed)) ? { seed: j.seed, nwc: j.nwc || null, nodes: Array.isArray(j.nodes) ? j.nodes : [], federation: typeof j.federation === 'string' ? j.federation : null } : null;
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
export function mountWalletFrame({ doc = globalThis.document, win = globalThis.window, store = globalThis.localStorage, onState = () => {} } = {}) {
  let src = null, login = null, sealed = null;
  try { src = store.getItem(WALLET_FRAME_KEY); login = store.getItem(WALLET_LOGIN_KEY); sealed = store.getItem(WALLET_SEALED_KEY); } catch { src = null; }
  const origin = walletOriginOf(src);
  if (!origin || walletOriginOf(login) !== origin) return null;
  const frame = doc.createElement('iframe');
  frame.src = src; frame.title = 'Bitcoin Arena wallet'; frame.setAttribute('aria-hidden', 'true'); frame.tabIndex = -1;
  frame.style.cssText = 'position:absolute;width:0;height:0;border:0;visibility:hidden';
  doc.body.appendChild(frame);
  const state = { paired: false, hoster: null, ms: null, needsTap: false, how: null };
  let paired; const ready = new Promise((r) => { paired = r; });
  let tapped = null;
  win.addEventListener('message', (ev) => {
    if (ev.source !== frame.contentWindow || walletOriginOf(ev.origin) !== origin) return;
    const d = ev.data; if (!d || d.proto !== WALLET_FRAME_PROTO || d.t !== 'state') return;
    // the frame asks for the sealed wallet the hand-over left here (ciphertext: this page cannot open it)
    if (d.wantsSealed) frame.contentWindow.postMessage({ proto: WALLET_FRAME_PROTO, t: 'sealed', sealed, login }, origin);
    Object.assign(state, { paired: !!d.paired, hoster: d.hoster || null, ms: d.ms, needsTap: !!d.needsTap, how: d.how || null });
    onState({ ...state });
    if (state.paired) { paired({ ...state }); if (tapped) { const t = tapped; tapped = null; unlay(); t({ ...state }); } }
  });
  const client = walletFrameClient(frame.contentWindow, origin, { listen: (f) => win.addEventListener('message', f) });
  // THE FIRST PAID TAP LANDS IN THE FRAME (the Storage Access API takes a tap in the frame's own document): the frame is laid over the
  // button for that one tap, nearly invisible; the frame then reaches its own origin's cookie (or opens the pairing popup itself) and says paired
  const unlay = () => { frame.style.cssText = 'position:absolute;width:0;height:0;border:0;visibility:hidden'; };
  const overlay = (el) => new Promise((resolve) => {
    const r = el.getBoundingClientRect();
    frame.style.cssText = `position:fixed;left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px;border:0;opacity:0.01;z-index:2147483647`;
    tapped = resolve;
  });
  return { client, frame, state, ready, overlay };
}
