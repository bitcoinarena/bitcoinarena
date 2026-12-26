// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE LOBBY'S SIDE OF THE POCKET (kanban #4895 part 4, ruling 14792; owner 2026-12-15). With the pocket flag on, the node's page never holds
// the player's seed: the hand-over gives it none, and the lobby runs on a SESSION SEED made at the node origin (the ruling's session key) -
// every round key, lock and wallet of this tab comes from that seed, and its wallet is the POCKET. The seed, the main balance and the wallet
// connection stay with the wallet frame at the login page's origin (wallet-frame.js), which this tab mounts and asks:
//
//   - for each paid entry, the pocket: the frame gets the round's seats to sign a pocket ticket for this node and sends e-cash for that one
//     entry's stake and fees to this tab, with a scope signed by the player for this tab's session key. The scope and the ticket are checked
//     here (pocketStands) before the notes are taken; a scope that does not stand sends the notes straight back.
//   - what the pocket still holds afterwards - the rest after the lock, a payout or a refund collected into the session wallet - goes back to
//     the main wallet at once (sweep).
//   - the balance the player sees: the main wallet plus what is in play.
//
// A bad node therefore holds at most the open pockets of its players, and the seats sign those only up to its bond (ruling point 2).
import { toHex, fromHex, taggedHash } from '../../arena-protocol/src/hash.js';
import { pocketScopeStands, pocketTicketFromJson, pocketTicketId } from '../../arena-protocol/src/pocket.js';
import { walletOriginOf, mountWalletFrame, WALLET_FRAME_KEY, WALLET_LOGIN_KEY } from './wallet-frame.js';
import { decodeRoundContract, decodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { roundEndMs } from '../../arena-protocol/src/first-mark.js';
import { runsPocketRule, POCKET_VERSION } from '../../arena-protocol/src/constants.js';

/**
 * "SPENT" ASKED AGAIN UNTIL THE SEATS NAME THE LOCK (kanban #5086, spec 16364): the frame marks a pocket spent only once a threshold of the
 * round's seats name the player's lock - and right after the lock is made they have not verified it yet, so the first ask is refused. A refusal
 * is "not yet": the lobby asks again with a growing pause (SPENT_FIRST_WAIT_MS doubling up to SPENT_MOST_WAIT_MS) until the frame takes it, the
 * pocket is no longer funded (returned, or spent already - the frame answers its state), the frame holds no pocket of that round, or the round
 * has ended (its contract's end, else SPENT_FALLBACK_MS from the first ask). At most SPENT_MOST_ASKS asks.
 */
export const SPENT_FIRST_WAIT_MS = 2000;
export const SPENT_MOST_WAIT_MS = 60000;
export const SPENT_FALLBACK_MS = 2 * 3600 * 1000;
export const SPENT_MOST_ASKS = 120;

/** How the tab's seed is marked when it is a pocket's session seed (sessionStorage arena.player.seed.from). */
export const POCKET_SEED_FROM = 'pocket';
const SEED_KEY = 'arena.player.seed', FROM_KEY = 'arena.player.seed.from';
const HEX64P = /^[0-9a-f]{64}$/;

/** Is this tab in pocket mode? Its seed is a session seed of its own and a wallet frame of one http(s) origin was handed over. */
export function pocketMode({ session, local }) {
  try {
    if (session.getItem(FROM_KEY) !== POCKET_SEED_FROM) return false;
    const f = walletOriginOf(local.getItem(WALLET_FRAME_KEY));
    return !!f && walletOriginOf(local.getItem(WALLET_LOGIN_KEY)) === f;
  } catch { return false; }
}

/**
 * THE TAB'S SESSION SEED (the node's hand-over page, verify-sw.html, keeps it): the one this tab already holds as a pocket - it may still hold
 * sats - else a fresh one. A seed of any other kind this tab held before is never used as the pocket. Nothing goes in the kept phrase list.
 */
export function keepPocketSeed(session, { random = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n)) } = {}) {
  const held = String(session.getItem(SEED_KEY) || '').toLowerCase();
  if (HEX64P.test(held) && session.getItem(FROM_KEY) === POCKET_SEED_FROM) return held;
  const fresh = toHex(random(32));
  session.setItem(SEED_KEY, fresh); session.setItem(FROM_KEY, POCKET_SEED_FROM);
  return fresh;
}

/** The session key the frame signs a pocket's scope for: x-only public key of a key derived from the session seed (hex). */
export function sessionKeyOf(sessionSeedHex, curve) {
  if (!HEX64P.test(String(sessionSeedHex || ''))) throw new Error('a session key comes from the tab\'s 32-byte session seed');
  return toHex(curve.pointX(taggedHash('arena/pocket/session/v1', fromHex(String(sessionSeedHex)))));
}

/**
 * DOES THE FRAME'S POCKET STAND (ruling 14792 point 3)? `reply` the frame's answer to pocket.fund; `player` the player's key the frame said
 * hello with; `session` this tab's session key. The scope must name this session, be signed by the player and not have expired, name the
 * ticket that was signed, and cover the amount sent. { ok, why }.
 */
export function pocketStands(reply, { player, session, verify, nowMs }) {
  const sc = reply && reply.scope;
  if (!sc || typeof sc !== 'object') return { ok: false, why: 'the pocket came without its scope' };
  if (String(sc.session).toLowerCase() !== String(session).toLowerCase()) return { ok: false, why: 'the scope is for another session' };
  const st = pocketScopeStands(sc, { player: String(player), verify, nowMs });
  if (!st.ok) return st;
  let t; try { t = pocketTicketFromJson(reply.ticket); } catch (e) { return { ok: false, why: `the pocket's ticket does not read: ${e.message}` }; }
  if (toHex(pocketTicketId(t)) !== String(sc.ticketId).toLowerCase()) return { ok: false, why: 'the scope names another ticket' };
  // the ticket names the entry's round key the frame made (frame-signed entries, protocol 42) - the key the frame's answer names - or, from
  // a frame without round keys, the player's identity key
  const roundKey = String((reply && reply.player) || player).toLowerCase();
  if (toHex(t.player) !== roundKey) return { ok: false, why: 'the ticket is another player\'s' };
  if (reply && reply.player && !/^[0-9a-f]{64}$/.test(roundKey)) return { ok: false, why: 'the pocket names no round key' };
  let amount; try { amount = BigInt(String(reply.amountMsat)); } catch { return { ok: false, why: 'the pocket names no amount' }; }
  if (amount > BigInt(String(sc.mostMsat)) || amount > t.amountMsat) return { ok: false, why: 'the pocket holds more than its scope' };
  return { ok: true, why: null };
}

/**
 * A POCKET PAYS ONLY ROUNDS THAT TAKE ONE (kanban #5412, decision (a1) 2026-12-18): the seats sign a pocket ticket only on a round of protocol
 * POCKET_VERSION or later, and the join takes a frame-held round key only there (join.js runsPocketRule). On an older round the frame is not
 * asked at all - the seats would refuse the ticket ("signed by 0 of the round's seats") - and the player is told why, with nothing paid.
 * `contractHex` the round's contract. { ok, why }.
 */
export function pocketPaysRound(contractHex) {
  let c; try { c = decodeRoundContract(fromHex(String(contractHex || ''))); } catch { return { ok: false, why: 'the round\'s contract does not read' }; }
  if (runsPocketRule(c.protocolVersion)) return { ok: true, why: null };
  return { ok: false, why: `this round runs protocol ${Number(c.protocolVersion)}, and a wallet that stays at your login page pays only rounds of protocol ${POCKET_VERSION} or later. Nothing was paid` };
}

/**
 * THE LOBBY'S POCKET: `client` a walletFrameClient (or the mount's), `sessionSeedHex` this tab's session seed, `curve` { pointX }, `verify`
 * BIP-340. fund({ contractHex, needMsat, receive(ecash) }), spent(round), sweep({ haveMsat, send(msat) -> ecash }), balance().
 */
export function pocketLobby({ client, sessionSeedHex, curve, verify, now = () => Date.now() }) {
  const session = sessionKeyOf(sessionSeedHex, curve);
  let hello = null;
  const endOf = new Map();   // round hex -> the round's end (ms), from the contract its pocket was funded for
  const asking = new Map();  // round hex -> the running spent loop (one per round)
  const who = async () => {
    if (hello && hello.ok) return hello;
    hello = await client.hello();
    return hello;
  };
  return {
    session,
    who,
    async fund({ contractHex, needMsat, receive, order = 0 }) {
      const pays = pocketPaysRound(contractHex);   // kanban #5412: an older round is not asked of the frame
      if (!pays.ok) return { ok: false, why: pays.why };
      const h = await who();
      if (!h || !h.ok || !HEX64P.test(String(h.player || ''))) return { ok: false, why: `the wallet is not ready: ${(h && h.why) || 'no answer'}` };
      const r = await client.fund({ contract: String(contractHex), needMsat: String(needMsat), session, order });
      if (!r || !r.ok) return { ok: false, why: (r && r.why) || 'the wallet did not answer', full: !!(r && r.full) };
      const st = pocketStands(r, { player: h.player, session, verify, nowMs: now() });
      if (!st.ok) {
        // NOT TAKEN: the notes go straight back to the main wallet
        let back = null; try { back = await client.giveBack(r.round, r.ecash, session); } catch { back = null; }
        return { ok: false, why: `the pocket was not taken: ${st.why}`, returned: !!(back && back.ok) };
      }
      let got; try { got = await receive(r.ecash); } catch (e) {
        let back = null; try { back = await client.giveBack(r.round, r.ecash, session); } catch { back = null; }
        return { ok: false, why: `the pocket's notes were not taken here: ${(e && e.message) || e}`, returned: !!(back && back.ok) };
      }
      try { endOf.set(String(r.round).toLowerCase(), Number(roundEndMs(decodeRoundContract(fromHex(String(contractHex)))))); } catch { /* no end read: the fallback bound */ }
      return { ok: true, round: r.round, amountMsat: BigInt(String(r.amountMsat)), received: got, balance: r.balance || null, player: r.player || null, order: r.order ?? order };
    },
    /**
     * The entry's lock took the pocket: the frame no longer shows it in play once the round's seats have verified the lock - asked again
     * until then (kanban #5086, bounded; see SPENT_FIRST_WAIT_MS). -> the frame's last answer, with `asks` and, when it gave up, `gaveUp`.
     */
    spent(round, { sleep = (ms) => new Promise((res) => setTimeout(res, ms)), untilMs = null } = {}) {
      const rh = String(round).toLowerCase();
      if (asking.has(rh)) return asking.get(rh);
      const until = Number.isFinite(untilMs) ? untilMs : endOf.has(rh) ? endOf.get(rh) : now() + SPENT_FALLBACK_MS;
      const run = (async () => {
        let wait = SPENT_FIRST_WAIT_MS, last = null;
        for (let asks = 1; ; asks++) {
          try { last = await client.spent(String(round), session); } catch (e) { last = { ok: false, why: `the wallet did not answer: ${(e && e.message) || e}` }; }   // kanban #5086: an ask that moves a pocket names its session key
          if (last && last.ok) return { ...last, asks };
          // a pocket the frame does not hold (never, or gone) is no "not yet"
          if (last && /no pocket of that round/.test(String(last.why || ''))) return { ...last, asks, gaveUp: 'the frame holds no pocket of that round' };
          if (asks >= SPENT_MOST_ASKS) return { ...(last || { ok: false }), asks, gaveUp: `${asks} asks` };
          if (now() + wait >= until) return { ...(last || { ok: false }), asks, gaveUp: 'the round has ended' };
          await sleep(wait);
          wait = Math.min(wait * 2, SPENT_MOST_WAIT_MS);
        }
      })().finally(() => { asking.delete(rh); });
      asking.set(rh, run);
      return run;
    },
    /** WHAT THE SESSION WALLET HOLDS, BACK TO THE MAIN WALLET (the rest of a pocket, a payout, a refund). */
    async sweep({ haveMsat, send, round = null }) {
      const have = BigInt(haveMsat || 0n);
      if (have <= 0n) return { ok: true, sentMsat: 0n };
      let ecash; try { ecash = await send(have); } catch (e) { return { ok: false, why: `the pocket could not send its notes: ${(e && e.message) || e}` }; }
      const r = await client.receive(ecash, round);
      if (!r || !r.ok) return { ok: false, why: (r && r.why) || 'the wallet did not take the notes', ecash };
      return { ok: true, sentMsat: have, balance: r.balance || null };
    },
    balance: () => client.balance(),
    deposit: (msat) => client.deposit(msat),
    /** THE ENTRY'S ROUND KEY FROM THE FRAME (frame-signed entries): { ok, player, order, identityPubkey, identitySig } as hex. */
    key: (contractHex, order = 0) => client.key(String(contractHex), order),
    /** THE PLAYER'S SIGNATURE UNDER THE ENTRY A POCKET PAYS FOR (kanban #6149; `entry` its bytes as hex), or, without `entry`, the id of the one signed. */
    entrySig: (round, order, entry) => client.entrySig({ round: String(round), order: Number(order) || 0, session, ...(entry !== undefined && { entry }) }),
    /** WHAT A ROUND OWES THE FRAME'S ROUND KEY, COLLECTED BY THE FRAME INTO THE MAIN WALLET. */
    collect: (contractHex, order = 0) => client.collect(String(contractHex), order),
  };
}

/**
 * THE LOBBY'S PLAYER IN POCKET MODE (frame-signed entries, kanban #4895 protocol 42): the round key is the frame's, never this tab's - the
 * entry names it, the stake is dealt and locked under it, and what the round pays goes to it. `got` the frame's pocket.key answer, `roundId`
 * 32 bytes. -> { pubkey, roundId, order, framed: true, identityPubkey, identitySig } or throws.
 */
export function framedPlayer(got, roundId) {
  if (!got || !got.ok || !HEX64P.test(String(got.player || ''))) throw new Error(`your wallet made no key for this round: ${(got && got.why) || 'no answer'}`);
  const out = { pubkey: fromHex(String(got.player)), roundId, order: Number(got.order) || 0, framed: true };
  if (HEX64P.test(String(got.identityPubkey || '')) && /^[0-9a-f]{128}$/.test(String(got.identitySig || ''))) { out.identityPubkey = fromHex(got.identityPubkey); out.identitySig = fromHex(got.identitySig); }
  return out;
}

/**
 * A ROUND ENTERED UNDER THE FRAME'S ROUND KEY, SHOWN BY WHAT THE FRAME COLLECTS (kanban #5845, devnet RPS pocket round 211cb9f3, 12-18: the
 * winner read "No payout · No stake back: this tab keeps no lock for this round" the moment the round was final, the pending line went, and
 * the 1,800 sat came in ~4 min later at the frame's next minute collect). The tab's own look runs on the session seed, which holds no key of
 * a framed entry, so its "none" is no answer for that round: the round stays open until the frame's collect answers, the frame is asked at
 * once when the tab sees the round final, and the amount the frame credited is what the tab says.
 * `framed` is index.html's ARENA_POCKET_FRAMED ({ '<round hex>:<order>': { contractHex, order, ... } }); each entry is kept in place.
 */
export const FRAMED_AFTER_FINAL_ASKS = 5;   // an older frame never says final: its "not collected" this many times past the final releases the round
const FRAMED_ASKING = new WeakSet();
export function framedRoundOf(framed, roundIdHex, order = 0) {
  if (!framed || typeof framed !== 'object') return null;
  const r = framed[`${String(roundIdHex).toLowerCase()}:${Number(order) || 0}`];
  return r && typeof r === 'object' && typeof r.contractHex === 'string' ? r : null;
}
/** A framed round noted, in place: a join tried again keeps what the row knows (`funded`, how far its collect is). -> the map with it. */
export function noteFramedRound(framed, roundIdHex, order, contractHex) {
  const all = framed && typeof framed === 'object' ? framed : {}, n = Number(order) || 0;
  all[`${String(roundIdHex).toLowerCase()}:${n}`] = Object.assign(framedRoundOf(all, roundIdHex, n) || {}, { contractHex, order: n });
  return all;
}
/** The tab's own look read the round final: the frame is asked on the next step, its backoff started again. */
export function framedSawFinal(r) {
  if (!r || r.finalSeen) return;
  r.finalSeen = true; r.nextMs = 0; r.tries = 0;
}
/** ONE ASK OF THE FRAME FOR ONE ROUND (the minute timer and the tab's look both): null when not due, done, or already being asked. */
export async function collectFramedRound(pocket, r, { nowMs = Date.now() } = {}) {
  if (!r || r.done || (r.nextMs && nowMs < r.nextMs) || FRAMED_ASKING.has(r)) return null;
  FRAMED_ASKING.add(r);
  let got;
  try { got = await pocket.collect(r.contractHex, r.order || 0); } catch (e) { got = { ok: false, why: (e && e.message) || String(e) }; }
  finally { FRAMED_ASKING.delete(r); }
  if (got && got.ok && got.collected) { r.done = true; r.collectedMsat = String(got.creditedMsat || '0'); return got; }
  // a frame that read the round final and found nothing owed (a lost round): the tab says its own line
  if (got && got.ok && got.final === true) { r.done = true; r.nothingOwed = true; return got; }
  r.tries = (r.tries || 0) + 1; r.nextMs = nowMs + Math.min(600000, 30000 * r.tries);
  if (r.finalSeen) r.afterFinal = (r.afterFinal || 0) + 1;
  if (r.tries > 200) r.done = true;
  return got || { ok: false, why: 'the wallet did not answer' };
}
/** What the tab does with its own look of a framed round: hold (keep it open and its pending line), collected (creditedMsat), or released. */
export function framedHold(r) {
  if (r && r.collectedMsat !== undefined) return { state: 'collected', creditedMsat: BigInt(/^\d+$/.test(String(r.collectedMsat)) ? r.collectedMsat : 0) };
  if (!r || r.nothingOwed || r.done || (r.afterFinal || 0) >= FRAMED_AFTER_FINAL_ASKS) return { state: 'released' };
  return { state: 'hold' };
}

/**
 * THE ENTRIES A POCKET PAYS FOR, SIGNED BY THE PLAYER (kanban #6149, spec rulings 19753 and 19760). The seats take such an entry only with the round
 * key's signature, that key is the frame's, and the frame signs ONE entry a ticket. A join that is tried again - a refused entry, a lost answer, a reload -
 * therefore sends the same bytes: every entry is kept in this tab with its choice and secrets BEFORE the frame is asked for it, and `kept` gives it back.
 * `pocket` and `framed` answer the page's ARENA_POCKET and ARENA_POCKET_FRAMED. A throw carries `stop`: the entry must not go out.
 */
const POCKET_ENTRIES_KEY = 'arena.pocket.entries';
export const ENTRY_SIGN_WAIT_MS = 60000;   // a frame that is not connected yet, or does not answer, is asked again this long
export function pocketEntries({ pocket, framed, session, now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  let all = null;   // this page's own copy, should the storage take nothing
  const read = () => { if (!all) { try { all = JSON.parse(session.getItem(POCKET_ENTRIES_KEY) || '{}') || {}; } catch { all = {}; } } return all; };
  const lockOf = (o) => (o && o.txid ? `${toHex(o.txid)}:${String(o.outIdx)}` : '');
  const slot = (roundIdHex, order) => `${String(roundIdHex).toLowerCase()}:${Number(order) || 0}`;
  const stop = (why) => Object.assign(new Error(why), { stop: true });
  const ask = async (roundIdHex, order, hex) => {
    const P = pocket(), until = now() + ENTRY_SIGN_WAIT_MS;
    for (;;) {
      let r; try { r = P ? await P.entrySig(roundIdHex, order, hex) : null; } catch (e) { r = { ok: false, why: (e && e.message) || String(e) }; }
      if (r && (r.ok || (!r.wait && !/did not answer/.test(String(r.why || ''))))) return r;
      if (now() >= until) return r || { ok: false, why: 'your wallet at the login page is not connected' };
      await sleep(1500);
    }
  };
  return {
    /** Why no lock may be made for this entry, or null: asked before the lock, as a lock the frame signs no entry for is stuck until it runs out. */
    async refusal(roundIdHex, order = 0) {
      const f = framedRoundOf(framed(), roundIdHex, order); if (!f) return null;
      const r = await ask(roundIdHex, order);
      if (r.ok) return r.signed ? 'your wallet signed an entry for this round already, and it signs one a round. Nothing was locked: join another round' : null;
      if (r.noTicket) return f.funded ? 'your wallet at the login page no longer holds this round\'s ticket. Nothing was locked: join another round' : null;
      return `your wallet at the login page cannot sign this entry: ${r.why}. Nothing was locked`;
    },
    /** The entry made before for this very lock and choice, { entry, keep }, or null. Another choice after the frame signed the first: a throw. */
    async kept(roundIdHex, order, outpoint, choice) {
      if (!framedRoundOf(framed(), roundIdHex, order)) return null;
      const k = read()[slot(roundIdHex, order)];
      if (!k || !lockOf(outpoint) || k.lock !== lockOf(outpoint)) return null;
      const entry = decodeEntryContract(fromHex(k.entry));
      if (k.choice === String(choice)) return { entry, keep: k.keep };
      const r = await ask(roundIdHex, order);
      if (!r.ok && !r.noTicket) throw stop(`your wallet at the login page did not say what it signed: ${r.why}. Try again`);
      if (r.signed !== toHex(entryId(entry))) return null;
      throw stop('your wallet signed your first choice for this round already, and one stake carries one choice. Make the same choice again, or leave the round: the stake comes back when its lock runs out');
    },
    /** The player's signature under the entry (`bytes`) as hex, '' where no ticket pays for it. */
    async sign(roundIdHex, order, bytes, { choice, keep = {} } = {}) {
      if (!framedRoundOf(framed(), roundIdHex, order)) return '';
      read()[slot(roundIdHex, order)] = { lock: lockOf(decodeEntryContract(bytes).stakeLockOutpoint), choice: String(choice), entry: toHex(bytes), keep };
      try { session.setItem(POCKET_ENTRIES_KEY, JSON.stringify(all)); } catch { /* this page only */ }
      const r = await ask(roundIdHex, order, toHex(bytes));
      if (r.ok && /^[0-9a-f]{128}$/.test(String(r.sig))) return String(r.sig);
      if (r.noTicket) return '';
      throw stop(`your wallet at the login page did not sign this entry: ${r.why || 'no signature came'}. It was not sent. Try again; a stake left locked comes back when its lock runs out`);
    },
  };
}

/**
 * THE LOBBY'S POCKET, STARTED (index.html, once at load, in pocket mode only - else null): the wallet frame mounted; its balance read once
 * paired and every `everyMs` into onBalance(b); the pocket itself (pocketLobby) made at first use, once the page's curve is loaded. Where the
 * browser keeps the frame from its own origin's cookie (WebKit, third-party cookies off) the frame waits for one tap: `connect(el)` lays the
 * frame over that element (the lobby's "Connect your wallet"), and the tap lands in the frame, which asks storage access or opens the pairing
 * popup itself.
 */
export function startPocketLobby({ win = globalThis.window, doc = globalThis.document, session = globalThis.sessionStorage, local = globalThis.localStorage,
  curveOf = () => (globalThis.window ? globalThis.window.ARENA_CURVE : null), onBalance = () => {}, onState = () => {}, everyMs = 15000, mount = mountWalletFrame } = {}) {
  if (!pocketMode({ session, local })) return null;
  let m = null;
  const read = async () => {
    if (!m || !m.state.paired) return last;
    const b = await m.client.balance(); last = b;
    try { onBalance(b); } catch { /* the page's own fault */ }
    return b;
  };
  let last = null;
  m = mount({ doc, win, store: local, onState: (st) => { try { onState(st); } catch { /* the page's own fault */ } if (st.paired && !last) read(); } });
  if (!m) return null;
  let inner = null;
  const pocket = () => {
    if (inner) return inner;
    const c = curveOf();
    if (!c || typeof c.pointX !== 'function' || typeof c.verify !== 'function') throw new Error('the page\'s curve is not loaded yet');
    inner = pocketLobby({ client: m.client, sessionSeedHex: String(session.getItem(SEED_KEY) || '').toLowerCase(), curve: c, verify: c.verify });
    return inner;
  };
  const timer = setInterval(() => { read().catch(() => {}); }, everyMs);
  const after = (r) => { if (r && r.balance && r.balance.ok) { last = r.balance; try { onBalance(last); } catch { /* the page's own fault */ } } else read().catch(() => {}); return r; };
  const notPaired = () => ({ ok: false, why: m.state.needsTap ? 'tap "Connect your wallet" first: your wallet stays at your login page and this node asks it for each stake'
    : 'your wallet at the login page is not connected yet - try again in a moment' });
  return {
    mount: m, state: m.state, balance: () => last, read,
    fund: async (o) => (m.state.paired ? after(await pocket().fund(o)) : notPaired()),
    spent: async (round) => (m.state.paired ? after(await pocket().spent(round)) : notPaired()),
    sweep: async (o) => (m.state.paired ? after(await pocket().sweep(o)) : notPaired()),
    deposit: (msat) => (m.state.paired ? m.client.deposit(msat) : Promise.resolve(notPaired())),
    key: async (contractHex, order = 0) => (m.state.paired ? m.client.key(String(contractHex), order) : notPaired()),
    collect: async (contractHex, order = 0) => (m.state.paired ? after(await m.client.collect(String(contractHex), order)) : notPaired()),
    dayConsent: async (contractHex, order, entryId) => (m.state.paired ? m.client.dayConsent(String(contractHex), order, String(entryId)) : notPaired()),
    entrySig: async (round, order, entry) => (m.state.paired ? pocket().entrySig(round, order, entry) : { ...notPaired(), wait: true }),
    framedKeys: async () => { if (!m.state.paired) return false; const h = await m.client.hello(); return !!(h && h.ok && h.framedKeys); },
    connect: (el) => m.overlay(el),
    stop: () => clearInterval(timer),
  };
}

/** THE DEPOSIT CHOICES of a deposit into the main wallet (plain amounts; page-lock.js walletDepositChoices' amounts). */
const FRAME_DEPOSIT_SATS = [1000, 5000, 10000, 50000];
/**
 * A DEPOSIT OFFER WHOSE INVOICES ARE THE MAIN WALLET'S (pocket mode): the same shape page-lock.js depositOffer gives the lobby's deposit box,
 * but each invoice is made by the wallet frame at the login page's origin - the money goes into the main wallet, never into this tab. The claim
 * is seen as the main balance rising by the invoice's amount (read every `everyMs`, at most `waitMs`). `pocket` startPocketLobby's answer.
 */
export function frameDepositOffer(pocket, { onDeposit = () => {}, onClaimed = () => {}, everyMs = 3000, waitMs = 3600000 } = {}) {
  let settle, fail, decide;
  const claimed = new Promise((res, rej) => { settle = res; fail = rej; }); claimed.catch(() => {});
  const outcome = new Promise((res) => { decide = res; });
  const made = [], watchers = [];
  let closed = false;
  const mainOf = (b) => (b && b.ok && /^\d+$/.test(String(b.mainMsat)) ? BigInt(b.mainMsat) : null);
  const invoice = async (msat) => {
    const amount = BigInt(msat);
    if (amount <= 0n) throw new Error('a deposit is more than 0 sat');
    const before = mainOf(await pocket.read());
    const r = await pocket.deposit(amount);
    if (!r || !r.ok) throw new Error((r && r.why) || 'your wallet made no invoice');
    const d = { invoice: String(r.invoice), amountMsat: amount, creditsMsat: null, gateway: null, tried: [], into: 'main' };
    made.push(d); onDeposit(d);
    const t0 = Date.now();
    (async () => {
      while (!closed && Date.now() - t0 < waitMs) {
        await new Promise((res) => setTimeout(res, everyMs));
        const now = mainOf(await pocket.read().catch(() => null));
        // the federation's own fee on a deposit is under 1 %: the main balance rose by 99 % of the invoice or more
        if (before !== null && now !== null && now - before >= amount * 99n / 100n) {
          for (const w of watchers) { try { w(d, 'Claimed'); } catch { /* a watcher's own fault */ } }
          try { onClaimed(d); } catch { /* the page's own fault */ }
          settle(d); decide({ funded: true }); return;
        }
      }
    })();
    return d;
  };
  return { stakeMsat: 0n, perRoundStake: 0n, haveMsat: null, needMsat: null, invoice, claimed, made, restMsat: null, restPayMsat: null,
    choices: [...FRAME_DEPOSIT_SATS.map((sat) => ({ key: `sat${sat}`, label: `${sat.toLocaleString('en-US')} sat`, rounds: null, msat: BigInt(sat) * 1000n })),
      { key: 'custom', label: 'Custom', rounds: null, msat: null }],
    outcome, decided: (o) => decide(o), watch: (fn) => { watchers.push(fn); },
    close: (why) => { closed = true; fail(new Error(why || 'the deposit was closed: nothing was paid')); }, client: null, intoMain: true };
}
