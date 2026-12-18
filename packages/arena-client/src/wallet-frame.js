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
//     pocket.return, pocket.spent, pay;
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
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { decodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { decodeBolt11 } from '../../arena-protocol/src/bolt11.js';
import { pocketAmountFor, pocketTicketId, pocketTicketToJson, pocketTicketFromJson, pocketTicketStands, pocketThreshold, pocketScopeDigest, pocketScopeStands, wholeBalance, POCKET_HOST_FULL } from '../../arena-protocol/src/pocket.js';

export const WALLET_FRAME_PROTO = 'arena-wallet/1';
// THE PAIRING MESSAGES BY NAME (kanban #5088): their kinds and the one builder of a 'paired' message, used by the login page and its popup alike
export const WALLET_MSG = Object.freeze({ state: 'state', sealed: 'sealed', paired: 'paired' });
export const pairedMessage = (p, nonce = null) => ({ proto: WALLET_FRAME_PROTO, t: WALLET_MSG.paired, ...(nonce === null ? {} : { nonce: String(nonce || '') }),
  seed: p.seedHex, nwc: p.nwc || null, nodes: p.nodes || [] });
/** How long the lobby waits for one answer of the frame (a pocket's tickets ask every seat). */
export const WALLET_CALL_MS = 20000;
/** Each seat is asked for its ticket signature at most this long; a threshold answering is enough. */
export const POCKET_TICKET_ASK_MS = 6000;

/** An origin as compared here: scheme://host[:port], lower case; null for anything else. */
export function originOf(u) {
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
  const sigs = [], refusals = []; let full = false;
  await new Promise((resolve) => {
    let left = seats.length; if (!left) resolve();
    const done = () => { if (--left <= 0 || sigs.length >= need) resolve(); };
    for (const s of seats) {
      const ctl = typeof AbortController === 'function' ? new AbortController() : null;
      const t = setTimeout(() => ctl && ctl.abort(), ms);
      Promise.resolve().then(() => fetcher(`${String(s.endpoint).replace(/\/+$/, '')}/pocket-ticket`, { method: 'POST', headers: { 'content-type': 'application/json' }, body, ...(ctl ? { signal: ctl.signal } : {}) }))
        .then(async (r) => { let j = null; try { j = await r.json(); } catch { j = null; }
          if (j && j.ok && String(j.seat).toLowerCase() === String(s.pubkey).toLowerCase() && j.id === toHex(id)) sigs.push({ seat: String(j.seat).toLowerCase(), sig: String(j.sig) });
          else { if (j && j.full) full = true; refusals.push(`${s.pubkey.slice(0, 8)}: ${(j && j.why) || `HTTP ${r.status}`}`); } })
        .catch((e) => refusals.push(`${String(s.pubkey).slice(0, 8)}: ${e && e.name === 'AbortError' ? 'no answer' : (e && e.message) || e}`))
        .finally(() => { clearTimeout(t); done(); });
    }
  });
  return { id, sigs, full, refusals };
}

/**
 * THE FRAME'S SIDE. `nodes` the verified nodes [{ node hex, endpoint }] the login page handed over (the parent must be one of them);
 * `parentOrigin` the frame's parent's origin as the browser reports it (location.ancestorOrigins[0], else document.referrer's);
 * `wallet` { balanceMsat(), sendEcash(msatStr) -> JSON { ecash }, receiveEcash(ecash) -> JSON { state } } - the main wallet (the lock client);
 * `identity` { pubkey (32), sign(digest) -> 64 bytes } - the player's key; `committeeOf(contract, roundIdHex)` -> { ok, seats: [{ pubkey hex,
 * endpoint }] } the round's committee as the frame checked it; `nwc` { pay(bolt11) } or null; `playerMostMsat` the player's own limit or null.
 * `handle(data, origin)` answers one ask (a promise of the reply, or null for a message that is not ours).
 */
export function walletFrameServer({ nodes, parentOrigin, wallet, identity, committeeOf, verify, nwc = null, playerMostMsat = null, fetcher = fetch, now = () => Date.now(),
  askTicket = askPocketTicket, pockets: keptPockets = null, parentWindow = null, persist = () => {} }) {
  const parent = originOf(parentOrigin);
  const hosterOf = new Map((nodes || []).map((n) => [originOf(n.endpoint), String(n.node).toLowerCase()]).filter(([o, k]) => o && /^[0-9a-f]{64}$/.test(k)));
  const hoster = parent ? hosterOf.get(parent) || null : null;
  // round hex -> { round, amountMsat, state, ticketId, scope, paidMsat }; kanban #5087: the caller's own map when given, so a server built
  // again (a newer node list) keeps the pockets in play, their paid amounts and the one-pocket-a-round rule (#5382)
  const pockets = keptPockets instanceof Map ? keptPockets : new Map();
  // A WALLET THAT CANNOT BE READ IS SAID SO (kanban #5095): it answered main 0 before, and the player saw a balance of 0 for a wallet that failed to open
  const balance = async () => {
    let main;
    try { main = BigInt(await wallet.balanceMsat()); } catch (e) { return { ok: false, why: `the wallet could not be read: ${(e && e.message) || e}` }; }
    const b = wholeBalance({ mainMsat: main, pockets: [...pockets.values()] });
    return { ok: true, mainMsat: String(b.mainMsat), pocketMsat: String(b.pocketMsat), totalMsat: String(b.totalMsat), line: b.line };
  };
  const refuse = (why, extra = {}) => ({ ok: false, why, ...extra });
  async function fundPocket(c, rid, ridHex, amount, session) {   // kanban #5382: the body of pocket.fund once its place is taken
      const cm = await committeeOf(c, ridHex);
      if (!cm || !cm.ok) return refuse(`the round's seats could not be checked: ${(cm && cm.why) || 'no answer'}`);
      const ticket = { hoster: fromHex(hoster), round: rid, player: identity.pubkey, amountMsat: amount.amountMsat, expiryMs: BigInt(c.entryCloseMs) };
      const need = pocketThreshold(c), seats = cm.seats.filter((s) => s.pubkey.toLowerCase() !== hoster);
      const asked = await askTicket({ ticket, seats, need, signTicket: async (id) => toHex(await identity.sign(id)), fetcher });
      const st = pocketTicketStands(ticket, asked.sigs, { seats: cm.seats.map((s) => s.pubkey), need, verify });
      if (!st.ok) return refuse(asked.full ? POCKET_HOST_FULL : st.why, { full: asked.full, refusals: asked.refusals.slice(0, 7) });
      let sent; try { sent = JSON.parse(await wallet.sendEcash(String(amount.amountMsat))); } catch (e) { return refuse(`the main wallet could not pay the pocket: ${(e && e.message) || e}`); }
      if (!sent || typeof sent.ecash !== 'string') return refuse('the main wallet answered no notes');
      // kanban #5086 ruling point 1: the scope names the hoster origin the asks may come from (the parent's), signed with the rest
      const scope = { session: String(session).toLowerCase(), ticketId: toHex(st.id), mostMsat: String(amount.amountMsat), expiryMs: String(c.entryCloseMs), origin: parent };
      let scopeSig = null;
      scopeSig = toHex(await identity.sign(pocketScopeDigest({ ...scope, session: fromHex(scope.session), ticketId: st.id })));
      // kanban #5086 ruling point 4: the threshold-signed ticket is held with the pocket (and kept over a reload), checked again at every ask
      pockets.set(ridHex, { round: ridHex, amountMsat: amount.amountMsat, state: 'funded', ticketId: toHex(st.id), paidMsat: 0n, closeMs: Number(c.entryCloseMs),
        scope: { ...scope, sig: scopeSig }, ticket: { ticket: pocketTicketToJson(ticket), sigs: asked.sigs, seats: cm.seats.map((x) => String(x.pubkey).toLowerCase()), need } });
      return { ok: true, round: ridHex, amountMsat: String(amount.amountMsat), ecash: sent.ecash, ticket: { ...pocketTicketToJson(ticket), sigs: asked.sigs }, scope: { ...scope, sig: scopeSig },
        balance: await balance() };
  }
  // THE SESSION KEY'S SCOPE LIMITS WHAT THE NODE PAGE MAY ASK (ruling 14792 point 3, kanban #5086): an ask that moves a pocket names the
  // session key the pocket was funded for, and the scope this frame signed must stand - signed by this player's identity key, naming this
  // pocket's ticket, unexpired where money goes out (pay). Taking notes back (return) and marking a lock (spent) move no money out of the
  // main wallet, so an expired scope does not stop them; a stranger session key or a scope that does not read does.
  // The session key is NAMED by the ask, not proven - any script of the parent's origin can name it. RULED (spec, #5086): the gap is accepted;
  // the node page's origin is the untrusted party as a whole and what bounds it is the scope: asks from the scope's origin only, mostMsat summed
  // over the ticket, each ask id answered once, nothing after expiry, and a threshold-signed ticket the frame holds - at most the one pocket.
  const ticketHeld = (p) => {
    const h = p && p.ticket; if (!h || typeof h !== 'object') return false;
    try {
      const t = pocketTicketFromJson(h.ticket);
      if (toHex(t.player) !== toHex(identity.pubkey) || (hoster && toHex(t.hoster) !== hoster)) return false;
      const st = pocketTicketStands(t, h.sigs, { seats: h.seats, need: Number(h.need), verify });
      return st.ok && toHex(st.id) === String(p.ticketId).toLowerCase();
    } catch { return false; }
  };
  const scopeHolds = (p, session, { live }) => {
    const sc = p && p.scope;
    if (!sc || typeof sc !== 'object') return refuse('that pocket has no scope the player signed');
    if (!/^[0-9a-f]{64}$/.test(String(session || '').toLowerCase()) || String(session).toLowerCase() !== String(sc.session).toLowerCase()) return refuse('the ask is not from that pocket\'s session key');
    if (!p.ticketId || String(sc.ticketId).toLowerCase() !== String(p.ticketId).toLowerCase()) return refuse('the scope names another ticket');
    if (!sc.origin || originOf(sc.origin) !== sc.origin || sc.origin !== parent) return refuse('the scope names no hoster origin, or another one');
    const st = pocketScopeStands(sc, { player: identity.pubkey, verify, nowMs: live ? now() : 0 });
    if (!st.ok) return refuse(`that pocket's scope does not stand: ${st.why}`);
    if (!ticketHeld(p)) return refuse('the frame holds no threshold-signed ticket for that pocket');
    return null;
  };
  // what has been paid under one ticket id, over every pocket that names it (kanban #5086 ruling point 2: the bound is cumulative per ticket)
  const paidUnder = (ticketId) => { let n = 0n; for (const q of pockets.values()) if (q.ticketId && q.ticketId === ticketId) n += BigInt(q.paidMsat || 0n); return n; };
  const asks = {
    hello: async () => ({ ok: true, player: toHex(identity.pubkey), hoster }),
    balance: async () => balance(),
    // THE POCKETS AS THE FRAME HOLDS THEM (kanban #5095): a pocket.fund reply that came after the node page stopped waiting is found here -
    // the notes may have moved - so the page reconciles instead of funding blind. Round, amount, state, ticket; never notes or keys
    pockets: async () => ({ ok: true, pockets: [...pockets.values()].map((p) => ({ round: p.round, amountMsat: String(p.amountMsat), state: p.state, ticketId: p.ticketId || null })) }),
    // ONE ENTRY'S POCKET: { contract (hex), needMsat, session (hex, the node page's session key) }
    'pocket.fund': async ({ contract: hexContract, needMsat, session }) => {
      let c; try { c = decodeRoundContract(fromHex(String(hexContract))); } catch { return refuse('that is not a round contract'); }
      const rid = roundId(c), ridHex = toHex(rid);
      const amount = pocketAmountFor(c, { needMsat: BigInt(String(needMsat || 0)), playerMostMsat });
      if (!amount.ok) return refuse(amount.why);
      if (!(BigInt(now()) < BigInt(c.entryCloseMs))) return refuse('that round\'s entry is closed');
      // kanban #5086: no pocket without the node page's session key - the scope the player signs names it; a missing or bad one was a null signature
      if (!/^[0-9a-f]{64}$/.test(String(session || '').toLowerCase())) return refuse('a pocket needs the node page\'s session key, 32 bytes hex');
      // ONE POCKET A ROUND FOR THE FRAME'S LIFE (kanban #5382): a round that has one in any state - being funded, funded, spent or given
      // back - gets no second; the seats count one ticket per round and hoster against the bond, so a re-fund (after a spent/return without
      // notes, or several asks in the same tick) took the player's money past the bond. The place is taken before the first await.
      if (pockets.has(ridHex)) return refuse('this round\'s pocket is already funded');
      pockets.set(ridHex, { round: ridHex, amountMsat: 0n, state: 'funding', paidMsat: 0n, closeMs: Number(c.entryCloseMs) });
      let r;
      try { r = await fundPocket(c, rid, ridHex, amount, session); }
      finally { if (!(r && r.ok) && pockets.get(ridHex) && pockets.get(ridHex).state === 'funding') pockets.delete(ridHex); }
      return r;

    },
    // WHAT THE POCKET STILL HOLDS, BACK AT ONCE (ruling point 1): the notes received into the main wallet
    'pocket.return': async ({ round, ecash, session }) => {
      const p = pockets.get(String(round || '').toLowerCase());
      if (!p) return refuse('no pocket of that round');
      const no = scopeHolds(p, session, { live: false }); if (no) return no;
      if (typeof ecash === 'string' && ecash) {
        let got; try { got = JSON.parse(await wallet.receiveEcash(ecash)); } catch (e) { return refuse(`the notes were not taken: ${(e && e.message) || e}`); }
        if (!got || (got.state !== 'Success' && got.state !== 'AlreadyReceived')) return refuse(`the notes were not taken: ${got && got.state}`);
      }
      p.state = 'returned';
      return { ok: true, balance: await balance() };
    },
    // THE POCKET WENT INTO THE ROUND'S LOCK (the payout names the main wallet): no longer shown as in play
    'pocket.spent': async ({ round, session }) => {
      const p = pockets.get(String(round || '').toLowerCase());
      if (!p) return refuse('no pocket of that round');
      const no = scopeHolds(p, session, { live: false }); if (no) return no;
      if (p.state === 'funded') p.state = 'spent';
      return { ok: true, balance: await balance() };
    },
    // NWC STAYS HERE (ruling point 4): the node page asks per payment; paid only within a live pocket's amount
    pay: async ({ round, bolt11, session }) => {
      if (!nwc) return refuse('no wallet connection');
      const p = pockets.get(String(round || '').toLowerCase());
      if (!p || p.state !== 'funded' || !(now() < p.closeMs)) return refuse('no live pocket of that round to pay from');
      const no = scopeHolds(p, session, { live: true }); if (no) return no;
      let inv; try { inv = decodeBolt11(String(bolt11)); } catch { inv = null; }
      const msat = inv && inv.amountMsat != null ? BigInt(inv.amountMsat) : null;
      if (msat === null || msat <= 0n) return refuse('an invoice without an amount is not paid');
      if (p.paidMsat + msat > p.amountMsat) return refuse(`that invoice asks more than the pocket's ticket (${p.amountMsat - p.paidMsat} msat left)`);
      const under = paidUnder(p.ticketId), most = BigInt(String(p.scope.mostMsat));
      if (under + msat > most) return refuse(`that invoice asks more than the scope allows (${most - under} msat left of ${most} under this ticket)`);
      // counted and kept BEFORE the wallet pays (a reload while NWC pays must not reopen the sum); a pay that fails stays counted - the frame
      // cannot know that nothing went out, and the bound is what the player signed, not what NWC reported
      p.paidMsat += msat; persist();
      try { return { ok: true, paid: await nwc.pay(String(bolt11)) }; } catch (e) { return refuse(`not paid (counted against the pocket: the frame cannot tell nothing went out): ${(e && e.message) || e}`); }
    },
  };
  // ASKS THAT MOVE A POCKET ARE ANSWERED ONCE PER ID (kanban #5086 ruling point 3): a repeated id gets the first answer and moves nothing again.
  // In flight and answered ids are held here; the answers are also kept with their pocket (and over a reload, savePockets).
  const MOVES = new Set(['pay', 'pocket.return', 'pocket.spent']);
  const answered = new Map();
  const keptAnswer = (aid) => { for (const q of pockets.values()) if (q.answers && Object.prototype.hasOwnProperty.call(q.answers, aid)) return q.answers[aid]; return null; };
  const run = async (f, args) => { try { return await f(args); } catch (e) { return refuse(String((e && e.message) || e)); } };
  return {
    hoster,
    pockets,
    /** One message: from the parent's origin only, which must be a verified node (and, given `parentWindow`, from that window); null when it is
     *  not ours to answer. An ask that moves a pocket is dropped unless it comes from the hoster origin its signed scope names. */
    async handle(data, origin, source) {
      if (!data || data.proto !== WALLET_FRAME_PROTO || typeof data.ask !== 'string') return null;
      if (!parent || originOf(origin) !== parent) return null;
      if (parentWindow && source !== parentWindow) return null;
      const reply = (o) => ({ proto: WALLET_FRAME_PROTO, id: data.id, ...o });
      if (!hoster) return reply(refuse('this page is not at a node the login page verified'));
      const f = Object.prototype.hasOwnProperty.call(asks, data.ask) ? asks[data.ask] : null;
      if (!f) return reply(refuse(`no such ask: ${data.ask}`));
      const args = data.args && typeof data.args === 'object' ? data.args : {};
      if (!MOVES.has(data.ask)) return reply(await run(f, args));
      const p = pockets.get(String(args.round || '').toLowerCase());
      if (p && p.scope && p.scope.origin && p.scope.origin !== originOf(origin)) return null;   // ruling point 1: another origin is dropped
      const aid = typeof data.id === 'string' && /^[A-Za-z0-9._:-]{1,80}$/.test(data.id) ? data.id : null;
      if (!aid) return reply(refuse('an ask that moves a pocket carries its own id'));
      if (answered.has(aid)) return reply(await answered.get(aid));
      const kept = keptAnswer(aid); if (kept) return reply(kept);
      const once = run(f, args); answered.set(aid, once);
      if (answered.size > 1024) answered.delete(answered.keys().next().value);
      const out = await once;
      if (p) { const a = { ...(p.answers || {}), [aid]: out }; const ks = Object.keys(a); for (const k of ks.slice(0, Math.max(0, ks.length - 32))) delete a[k]; p.answers = a; persist(); }
      return reply(out);
    },
  };
}

/**
 * THE LOBBY'S SIDE: `frame` the frame's window (iframe.contentWindow), `trustedOrigin` the login page's origin handed over. Every ask is posted
 * with that origin as target; a reply is taken only from that window and that origin.
 */
export function walletFrameClient(frame, trustedOrigin, { listen = (f) => globalThis.addEventListener('message', f), ms = WALLET_CALL_MS } = {}) {
  const origin = originOf(trustedOrigin);
  if (!origin) throw new Error('the wallet frame\'s origin is the login page\'s own, and none was handed over');
  const waiting = new Map(); let n = 0;
  listen((ev) => {
    if (!ev || ev.source !== frame || originOf(ev.origin) !== origin) return;
    const d = ev.data; if (!d || d.proto !== WALLET_FRAME_PROTO || !waiting.has(d.id)) return;
    const w = waiting.get(d.id); waiting.delete(d.id); clearTimeout(w.t); w.resolve(d);
  });
  const ask = (name, args = {}) => new Promise((resolve) => {
    const id = `${Date.now().toString(36)}-${++n}`;
    const t = setTimeout(() => { waiting.delete(id); resolve({ ok: false, why: 'the wallet did not answer' }); }, ms);
    waiting.set(id, { resolve, t });
    frame.postMessage({ proto: WALLET_FRAME_PROTO, id, ask: name, args }, origin);
  });
  return { origin, ask, balance: () => ask('balance'), hello: () => ask('hello'), pockets: () => ask('pockets'),
    fund: (o) => ask('pocket.fund', o), giveBack: (round, ecash, session) => ask('pocket.return', { round, ecash, session }), spent: (round, session) => ask('pocket.spent', { round, session }),
    pay: (round, bolt11, session) => ask('pay', { round, bolt11, session }) };
}

/**
 * THE LOGIN PAGE ANSWERS A PAIRING (its own origin only: a wallet frame of this origin inside a verified node's page asks over top.opener, or the
 * pairing popup answers the frames of its opener). What it hands: the seed, the wallet connection, the verified nodes and the trusted origin.
 * `ev` a message event at the login page; `pairing()` -> { seedHex, nwc, nodes } or null (not signed in).
 */
export function pairingAnswer(ev, { selfOrigin, pairing }) {
  if (!ev || originOf(ev.origin) !== originOf(selfOrigin) || !ev.data || ev.data.proto !== WALLET_FRAME_PROTO || ev.data.ask !== 'pair') return null;
  const p = pairing(); if (!p || !p.seedHex) return null;
  return pairedMessage(p, ev.data.nonce);
}

/** THE POCKETS KEPT OVER A RELOAD (kanban #5087): round, amount, state, ticket, paid and close in the frame's own storage - never notes or keys -
 *  so a reloaded frame still shows a pocket in play, holds its paid cap and refuses a second pocket for the round (#5382). A day past its
 *  round's entry close a pocket is dropped. */
export const WALLET_POCKETS_KEY = 'arena.wallet.pockets';
const POCKET_STATES = ['funding', 'funded', 'spent', 'returned'];
// the scope kept beside a pocket (kanban #5086: public - a session public key, a ticket id, two numbers and the player's signature), so a reloaded
// frame still checks every ask against it; a row that does not read keeps no scope and its pocket is refused pay/return/spent
const scopeRow = (sc) => (sc && /^[0-9a-f]{64}$/.test(String(sc.session)) && /^[0-9a-f]{64}$/.test(String(sc.ticketId)) && /^\d+$/.test(String(sc.mostMsat))
  && /^\d+$/.test(String(sc.expiryMs)) && /^[0-9a-f]{128}$/.test(String(sc.sig))
  ? { session: String(sc.session), ticketId: String(sc.ticketId), mostMsat: String(sc.mostMsat), expiryMs: String(sc.expiryMs),
    ...(sc.origin != null && originOf(sc.origin) === String(sc.origin) ? { origin: String(sc.origin) } : {}), sig: String(sc.sig) } : null);
// kanban #5086: the threshold-signed ticket held with a pocket (public: the ticket, the seats' signatures, the committee's keys, the threshold)
const ticketRow = (h) => (h && h.ticket && typeof h.ticket === 'object' && Array.isArray(h.sigs) && h.sigs.length <= 64 && Array.isArray(h.seats) && h.seats.length <= 64
  && h.seats.every((k) => /^[0-9a-f]{64}$/.test(String(k))) && Number.isInteger(Number(h.need)) && Number(h.need) > 0
  ? { ticket: { hoster: String(h.ticket.hoster), round: String(h.ticket.round), player: String(h.ticket.player), amountMsat: String(h.ticket.amountMsat), expiryMs: String(h.ticket.expiryMs) },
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
    ...(p.answers ? { answers: p.answers } : {}) }));
  try { storage.setItem(WALLET_POCKETS_KEY, JSON.stringify(rows)); return true; } catch { return false; }
}
export function loadPockets(storage, nowMs = Date.now()) {
  const out = new Map();
  let rows = []; try { rows = JSON.parse(storage.getItem(WALLET_POCKETS_KEY) || '[]'); } catch { rows = []; }
  for (const r of Array.isArray(rows) ? rows.slice(0, 256) : []) {
    if (!r || !/^[0-9a-f]{64}$/.test(String(r.round)) || !POCKET_STATES.includes(r.state) || !/^\d+$/.test(String(r.amountMsat)) || !/^\d+$/.test(String(r.paidMsat))) continue;
    if (!(Number(r.closeMs) + 86400000 > nowMs)) continue;
    // a funding the reload cut short is kept as funded: its notes may have moved, so the round gets no second pocket and the line shows it
    out.set(r.round, { round: r.round, amountMsat: BigInt(r.amountMsat), state: r.state === 'funding' ? 'funded' : r.state, ticketId: r.ticketId || null,
      paidMsat: BigInt(r.paidMsat), closeMs: Number(r.closeMs), ...(scopeRow(r.scope) ? { scope: scopeRow(r.scope) } : {}),
      ...(ticketRow(r.ticket) ? { ticket: ticketRow(r.ticket) } : {}), ...(answersRow(r.answers) ? { answers: answersRow(r.answers) } : {}) });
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

const b64 = (u) => { let s = ''; for (let i = 0; i < u.length; i += 4096) s += String.fromCharCode(...u.subarray(i, i + 4096)); return btoa(s); };
const unb64 = (t) => Uint8Array.from(atob(String(t)), (c) => c.charCodeAt(0));
const aesKey = (hex, use, subtle) => subtle.importKey('raw', fromHex(hex), { name: 'AES-GCM' }, false, [use]);
/** THE WALLET SEALED FOR THE HAND-OVER: { seed, nwc, nodes } under the wallet key (AES-GCM), "v1.<base64 iv || ciphertext>". */
export async function sealWallet(keyHex, w, { subtle = globalThis.crypto.subtle, random = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n)) } = {}) {
  if (!/^[0-9a-f]{64}$/.test(String(keyHex)) || !/^[0-9a-f]{64}$/.test(String(w && w.seed))) throw new Error('a wallet is sealed by a 32-byte key and names a 32-byte seed');
  const iv = random(12), plain = new TextEncoder().encode(JSON.stringify({ seed: w.seed, nwc: w.nwc || null, nodes: w.nodes || [] }));
  const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, await aesKey(keyHex, 'encrypt', subtle), plain));
  const out = new Uint8Array(12 + ct.length); out.set(iv, 0); out.set(ct, 12);
  return `v1.${b64(out)}`;
}
/** The sealed wallet opened by the wallet key: { seed, nwc, nodes } or null (another key, altered, not one). */
export async function openSealedWallet(keyHex, sealed, { subtle = globalThis.crypto.subtle } = {}) {
  try {
    if (!/^[0-9a-f]{64}$/.test(String(keyHex)) || !/^v1\.[A-Za-z0-9+/=]{40,16000}$/.test(String(sealed))) return null;
    const b = unb64(String(sealed).slice(3));
    const plain = await subtle.decrypt({ name: 'AES-GCM', iv: b.subarray(0, 12) }, await aesKey(keyHex, 'decrypt', subtle), b.subarray(12));
    const j = JSON.parse(new TextDecoder().decode(plain));
    return /^[0-9a-f]{64}$/.test(String(j.seed)) ? { seed: j.seed, nwc: j.nwc || null, nodes: Array.isArray(j.nodes) ? j.nodes : [] } : null;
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
 * a client that talks to it only, and its state ({ paired, hoster, ms }) as it reports it. `pairPopup()` opens the login page as the pairing
 * popup - call it from a tap (a window only opens on one). { client, frame, state, ready (promise of the first paired state), pairPopup }.
 */
export function mountWalletFrame({ doc = globalThis.document, win = globalThis.window, store = globalThis.localStorage, onState = () => {} } = {}) {
  let src = null, login = null, sealed = null;
  try { src = store.getItem(WALLET_FRAME_KEY); login = store.getItem(WALLET_LOGIN_KEY); sealed = store.getItem(WALLET_SEALED_KEY); } catch { src = null; }
  const origin = originOf(src);
  if (!origin || originOf(login) !== origin) return null;
  const frame = doc.createElement('iframe');
  frame.src = src; frame.title = 'Bitcoin Arena wallet'; frame.setAttribute('aria-hidden', 'true'); frame.tabIndex = -1;
  frame.style.cssText = 'position:absolute;width:0;height:0;border:0;visibility:hidden';
  doc.body.appendChild(frame);
  const state = { paired: false, hoster: null, ms: null, needsTap: false, how: null };
  let paired; const ready = new Promise((r) => { paired = r; });
  let tapped = null;
  win.addEventListener('message', (ev) => {
    if (ev.source !== frame.contentWindow || originOf(ev.origin) !== origin) return;
    const d = ev.data; if (!d || d.proto !== WALLET_FRAME_PROTO || d.t !== WALLET_MSG.state) return;
    // the frame asks for the sealed wallet the hand-over left here (ciphertext: this page cannot open it)
    if (d.wantsSealed) frame.contentWindow.postMessage({ proto: WALLET_FRAME_PROTO, t: WALLET_MSG.sealed, sealed, login }, origin);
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
  const pairPopup = () => {
    return win.open(pairPopupUrl(login, win.location.origin), 'arena-pair', 'popup,width=420,height=640');
  };
  return { client, frame, state, ready, pairPopup, overlay };
}
