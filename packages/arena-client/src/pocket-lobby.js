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
import { signsPaidEntry } from '../../arena-protocol/src/constants.js';
import { toHex, fromHex, taggedHash } from '../../arena-protocol/src/hash.js';
import { pocketCapMsat, pocketScopeStands, pocketTicketFromJson, pocketTicketId } from '../../arena-protocol/src/pocket.js';
import { walletOriginOf, ourLogin, mountWalletFrame, WALLET_FRAME_KEY, WALLET_LOGIN_KEY, POCKET_TAKE_BACK_MS } from './wallet-frame.js';
import { backWhen } from './stake-back-words.js';
import { decodeRoundContract, decodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { roundEndMs } from '../../arena-protocol/src/first-mark.js';
import { identitySecretFor } from '../../arena-protocol/src/player-key.js';
import { sendKeptEcash, receiveKeptEcash, recoverEcashIntent, readEcashTransfer, ecashFaceValue, ecashTransferMsatInFlight, ecashTransferLanded } from './ecash-transfer.js';
import { POCKET_USED_KEY, readOnAgain, nearAmount } from './page-lock.js';
import { runsPocketRule, POCKET_VERSION } from '../../arena-protocol/src/constants.js';

/**
 * "SPENT" ASKED AGAIN UNTIL THE SEATS NAME THE LOCK (kanban #5086, spec 16364): the frame marks a pocket spent only once a threshold of the
 * round's seats name the player's lock - and right after the lock is made they have not verified it yet, so the first ask is refused. A refusal
 * is "not yet": the lobby asks again with a growing pause (SPENT_FIRST_WAIT_MS doubling up to SPENT_MOST_WAIT_MS) until the frame takes it, the
 * pocket is no longer funded (returned, or spent already - the frame answers its state), the frame holds no pocket of that round, or the round
 * has ended (its contract's end, else SPENT_FALLBACK_MS from the first ask). At most SPENT_MOST_ASKS asks.
 */
/** kanban #8415: said at the join when the wallet frame names no node for this page, and how long a newer list of nodes is waited for first. */
export const NO_HOSTER_WORDS = 'your wallet does not know this node: go back to the login page and choose it again. Nothing was staked';
export const HOSTER_WAIT_MS = 3000;
export const SPENT_FIRST_WAIT_MS = 2000;
export const SPENT_MOST_WAIT_MS = 60000;
export const SPENT_FALLBACK_MS = 2 * 3600 * 1000;
export const SPENT_MOST_ASKS = 120;
/** The pauses before each "I have the notes" (kanban #6972): at once, then again while the frame has not answered. */
export const POCKET_TAKEN_PAUSES_MS = Object.freeze([0, 2000, 5000, 10000, 20000, 30000]);

/** How the tab's seed is marked when it is a pocket's session seed (sessionStorage arena.player.seed.from). */
export const POCKET_SEED_FROM = 'pocket';
const SEED_KEY = 'arena.player.seed', FROM_KEY = 'arena.player.seed.from';
const HEX64P = /^[0-9a-f]{64}$/;

/**
 * SATS ON THEIR WAY BACK TO THE MAIN WALLET (kanban #5414): notes the lobby took out of its wallet for the frame are kept here, at the node, from before the send until the frame says it has
 * them - a frame that is slow or a tab that closes loses none. One record per hand-over (ecash-transfer.js), under the main wallet's player: another account's frame never gets them.
 */
export const POCKET_BACK_PREFIX = 'arena.pocket.back.';
const pocketBackKeys = (storage, player) => Array.from({ length: Number(storage && storage.length) || 0 }, (_, i) => storage.key(i)).filter((k) => k && k.startsWith(`${POCKET_BACK_PREFIX}${String(player).slice(0, 16)}.`));

/** A pocket that stakes nothing (verify-pocket.js POCKET_FREE; the hand-over page keeps the word for this tab), as the player reads it on a tile. */
export const POCKET_FREE_WORDS = Object.freeze({ norounds: 'No node has a game for sats right now. Your sats are safe in your wallet, and the free games are open.',
  paused: 'Games for sats are paused. Your sats are safe in your wallet, and the free games are open.' });
const contractOf = (hex) => { try { return decodeRoundContract(fromHex(String(hex))); } catch { return null; } };
/** `round` (a decoded contract) one he wants to pay: a round a pocket can pay ends the word that there was none (`norounds` is of the moment he signed in). */
const freeWords = (session, round = null) => {
  if (round && runsPocketRule(round.protocolVersion)) { try { if (session.getItem('arena.pocket.free') === 'norounds') session.removeItem('arena.pocket.free'); } catch { /* no storage */ } }
  let w = null; try { w = session.getItem('arena.pocket.free'); } catch { w = null; } return w && Object.hasOwn(POCKET_FREE_WORDS, w) ? POCKET_FREE_WORDS[w] : null; };
/**
 * THE SAME NOTES TAKEN BY THE LOBBY ITSELF (kanban #7593): only a pocket's lobby handed them to the frame, so with the pocket off nobody took them. This tab holds the main wallet's seed: the notes
 * kept for its player, of the federation `wallet` is in, go into it - each record claimed, and gone only once they are in (receiveKeptEcash). Another player's stay. Refused as spent, the frame had taken them, or a page of ours that ended before it knew:
 * the record stays, and the wallet is read on from its own point at its next open, which finds them. -> the answers, one per record
 */
export async function takePocketBacks({ storage, seed, curve, federation, wallet, nowMs = () => Date.now() }) {
  const said = [], fed = String(federation).toLowerCase(); if (!storage || !(seed instanceof Uint8Array) || !curve || typeof curve.pointX !== 'function' || !wallet || typeof wallet.receiveEcash !== 'function') return said;
  for (const key of pocketBackKeys(storage, toHex(curve.pointX(identitySecretFor(seed))))) {
    const rec = readEcashTransfer(storage, key); if (!rec || rec.state !== 'kept') continue;
    let face = null; try { face = ecashFaceValue(rec.ecash); } catch { face = null; }
    if (!face || face.federation !== fed) continue;   // of another federation, or it does not say: left as it is
    const r = await receiveKeptEcash({ storage, key, rec, federation: fed, nowMs, receive: (e) => wallet.receiveEcash(e) });
    if (r.refused) readOnAgain(storage, seed, fromHex(fed));
    said.push({ key, msat: String(rec.msat), ...r });
  }
  return said;
}

/** Is this tab in pocket mode? Its seed is a session seed of its own and a wallet frame of one http(s) origin was handed over. */
export function pocketMode({ session, local }) {
  try {
    if (session.getItem(FROM_KEY) !== POCKET_SEED_FROM) return false;
    const f = walletOriginOf(local.getItem(WALLET_FRAME_KEY));
    return !!f && walletOriginOf(local.getItem(WALLET_LOGIN_KEY)) === f && ourLogin(f);   // kanban #6937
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
 * AN ORDER ABOVE THE ROUND'S POCKET AMOUNT, SAID BEFORE ANYTHING IS PAID (kanban #7307): a pocket holds its round's stake and fees and no
 * more, so the whole need of an order - `needOf(stakeMsat)`, its stake and fees in msat - is held against that amount. The words name the
 * highest whole-sat stake that still fits. null: the order fits, the round's stake is fixed (no `stakeMsat` of the order's own), the round is
 * free or older than the pocket.
 */
export async function pocketOrderTooHigh(contract, stakeMsat, needOf) {
  const cap = pocketCapMsat(contract);
  if (stakeMsat === undefined || stakeMsat === null || cap <= 0n || !runsPocketRule(contract.protocolVersion)) return null;   // nor a round the frame pays nothing of
  const fits = async (s) => s <= cap && BigInt(await needOf(s)) <= cap;   // the frame takes no stake above the amount either
  if (await fits(BigInt(stakeMsat))) return null;
  let sat = 0n, most = cap / 1000n;
  while (sat < most) { const mid = (sat + most + 1n) / 2n; if (await fits(mid * 1000n)) sat = mid; else most = mid - 1n; }
  return `The highest stake for one order in this round is ${sat} sat. Nothing was paid.`;
}

/** Notes the main wallet took are counted as on their way this long at most. */
export const LANDING_MS = 60000;
/**
 * THE LOBBY'S POCKET: `client` a walletFrameClient (or the mount's), `sessionSeedHex` this tab's session seed, `curve` { pointX }, `verify`
 * BIP-340. fund({ contractHex, needMsat, receive(ecash) }), spent(round), sweep({ haveMsat, send(msat) -> ecash }), balance().
 */
export function pocketLobby({ client, sessionSeedHex, curve, verify, now = () => Date.now(), storage = null, sleep = (ms) => new Promise((ok) => setTimeout(ok, ms)) }) {
  const session = sessionKeyOf(sessionSeedHex, curve);
  let hello = null;
  const endOf = new Map();   // round hex -> the round's end (ms), from the contract its pocket was funded for
  const asking = new Map();  // round hex -> the running spent loop (one per round)
  const who = async () => {
    if (hello && hello.ok) return hello;
    hello = await client.hello();
    return hello;
  };
  // the kept notes handed to the frame, one after another: taken twice they are paid once (the wallet knows its own receive); refused as spent they are kept aside, never said as a loss
  // TAKEN, AND NOT YET IN THE BALANCE (kanban #6892, four wallets on the test network: 9,900 sat, for 3 to 12 s 9,880, 9,900 again): the main wallet says Success once the federation has
  // the notes, and counts them only when its own are made. Until its balance has risen above what it held before - or LANDING_MS - they are still on their way
  let landing = [];
  const handBack = async (player) => {
    let last = null;
    for (const key of pocketBackKeys(storage, player)) {
      const rec = readEcashTransfer(storage, key); if (!rec || rec.state !== 'kept') continue;
      let held = null, again = false;   // `again`: taken at an earlier hand-over, so its balance has them already
      last = await receiveKeptEcash({ storage, key, rec, nowMs: now, holds: async () => { const b = await client.balance(); held = b && b.ok ? BigInt(b.mainMsat) : null; return held; },
        receive: async (ecash) => { const r = await client.receive(ecash, null); if (r && r.ok) { again = r.state === 'AlreadyReceived'; return JSON.stringify({ state: 'Success', msat: rec.msat }); }
          if (r && (r.state === 'Rejected' || /: Rejected$/.test(String(r.why)))) return '{"state":"Rejected"}'; throw new Error((r && r.why) || 'the wallet did not take the notes'); } });
      if (last.ok && !last.short && !again && held !== null && /^\d+$/.test(String(rec.msat))) landing.push({ msat: BigInt(rec.msat), held, atMs: now() });
      if (last.retry && !last.busy) break;   // the frame is away or restoring: later
    }
    return last;
  };
  // "I HAVE THE NOTES", SAID UNTIL THE FRAME HAS ANSWERED (kanban #6972): lost once, the frame took a stake that was in for notes nobody took, heard that they were spent, and read the whole
  // wallet back - minutes without a paid round. Said before its own two minutes (POCKET_TAKE_BACK_MS) are over; a second time changes nothing. Any answer ends it, also an older frame's "no such ask"
  const confirmTaken = async (round, order) => {
    const t0 = now();
    for (const pause of POCKET_TAKEN_PAUSES_MS) {
      if (pause) await sleep(pause);
      if (now() - t0 > POCKET_TAKE_BACK_MS) return;
      const r = await client.taken(round, session, order).catch(() => null);
      if (r && !/^the wallet did not answer/.test(String(r.why || ''))) return;
    }
  };
  let sweeping = null;
  return {
    session,
    who,
    /** What the main wallet took and does not count yet, by its balance now (msat, or null: not known). */
    landing(mainMsat) {
      const main = mainMsat === null || mainMsat === undefined ? null : BigInt(mainMsat);
      landing = landing.filter((x) => now() - x.atMs < LANDING_MS && !(main !== null && main > x.held));
      return landing.reduce((t, x) => t + x.msat, 0n);
    },
    /** What is kept from an earlier hand-over, handed over again (at each connect and with each sweep). */
    async handBack() { if (!storage) return null; const h = await client.hello(); return h && h.ok && !h.restoring ? handBack(h.player) : null; },
    async fund({ contractHex, needMsat, receive, order = 0, full = null }) {
      const pays = pocketPaysRound(contractHex);   // kanban #5412: an older round is not asked of the frame
      if (!pays.ok) return { ok: false, why: pays.why };
      // kanban #7307: `needMsat` is what the tab's wallet lacks; `full` { contract, stakeMsat, needOf } is the order as a whole
      const above = full ? await pocketOrderTooHigh(full.contract, full.stakeMsat, full.needOf) : null;
      if (above) return { ok: false, why: above };
      const h = await who();
      if (!h || !h.ok || !HEX64P.test(String(h.player || ''))) return { ok: false, why: `the wallet is not ready: ${(h && h.why) || 'no answer'}` };
      const r = await client.fund({ contract: String(contractHex), needMsat: String(needMsat), session, order });
      if (!r || !r.ok) return { ok: false, why: (r && r.why) || 'the wallet did not answer', full: !!(r && r.full), ...(r && r.funded ? { funded: true } : {}), ...(r && r.next ? { next: true } : {}) };
      const st = pocketStands(r, { player: h.player, session, verify, nowMs: now() });
      if (!st.ok) {
        // NOT TAKEN: the notes go straight back to the main wallet
        let back = null; try { back = await client.giveBack(r.round, r.ecash, session, r.order); } catch { back = null; }
        return { ok: false, why: `the pocket was not taken: ${st.why}`, returned: !!(back && back.ok) };
      }
      let got; try { got = await receive(r.ecash); } catch (e) {
        let back = null; try { back = await client.giveBack(r.round, r.ecash, session, r.order); } catch { back = null; }
        return { ok: false, why: `the pocket's notes were not taken here: ${(e && e.message) || e}`, returned: !!(back && back.ok) };
      }
      // REFUSED BY THE FEDERATION IS NOT FUNDED (kanban #5414: a "Rejected" went on as a stake): the frame gets them back and says why
      const state = (typeof got === 'string' ? (() => { try { return JSON.parse(got); } catch { return {}; } })() : got || {}).state;
      if (state !== undefined && state !== 'Success' && state !== 'AlreadyReceived') {
        let back = null; try { back = await client.giveBack(r.round, r.ecash, session, r.order); } catch { back = null; }
        return { ok: false, why: (back && !back.ok && back.stale && back.why) || `your wallet's notes were not accepted (${state}): nothing was staked. Try again`, returned: !!(back && back.ok) };
      }
      if (client.taken) confirmTaken(r.round, r.order).catch(() => {});   // kanban #5414: the frame need not take them back; beside the join, which does not wait for it
      try { endOf.set(String(r.round).toLowerCase(), Number(roundEndMs(decodeRoundContract(fromHex(String(contractHex)))))); } catch { /* no end read: the fallback bound */ }
      return { ok: true, round: r.round, amountMsat: BigInt(String(r.amountMsat)), received: got, balance: r.balance || null, player: r.player || null, order: r.order ?? order };
    },
    /**
     * The entry's lock took the pocket: the frame no longer shows it in play once the round's seats have verified the lock - asked again
     * until then (kanban #5086, bounded; see SPENT_FIRST_WAIT_MS). -> the frame's last answer, with `asks` and, when it gave up, `gaveUp`.
     */
    spent(round, { sleep = (ms) => new Promise((res) => setTimeout(res, ms)), untilMs = null, order = undefined } = {}) {
      const rh = `${String(round).toLowerCase()}${order ? `:${order}` : ''}`;
      if (asking.has(rh)) return asking.get(rh);
      const end = endOf.get(String(round).toLowerCase()), until = Number.isFinite(untilMs) ? untilMs : end !== undefined ? end : now() + SPENT_FALLBACK_MS;
      const run = (async () => {
        let wait = SPENT_FIRST_WAIT_MS, last = null;
        for (let asks = 1; ; asks++) {
          try { last = await client.spent(String(round), session, order); } catch (e) { last = { ok: false, why: `the wallet did not answer: ${(e && e.message) || e}` }; }   // kanban #5086: an ask that moves a pocket names its session key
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
    async sweep({ haveMsat, send, round = null, order = undefined, wallet = null }) {
      const have = BigInt(haveMsat || 0n);
      if (storage && wallet) {
        if (sweeping) return { ok: false, why: 'the notes before are still on their way' };
        sweeping = (async () => {
          // asked before a note leaves this wallet: a main wallet still being restored takes nothing yet
          const h = await client.hello();
          if (!h || !h.ok || !HEX64P.test(String(h.player || ''))) return { ok: false, why: `the wallet is not ready: ${(h && h.why) || 'no answer'}` };
          if (h.restoring) return { ok: false, restoring: true, why: h.restoring };
          // a tab closed in the very send: the wallet that made it names the notes
          for (const key of pocketBackKeys(storage, h.player)) { const rec = readEcashTransfer(storage, key); if (rec && rec.state === 'intent' && now() - Number(rec.atMs) > 60000 && wallet.sentEcash && JSON.parse(await wallet.sentEcash(key))) await recoverEcashIntent({ storage, key, rec, wallet }); }
          if (have > 0n) {
            const s = await sendKeptEcash({ storage, wallet, amountMsat: have, key: `${POCKET_BACK_PREFIX}${h.player.slice(0, 16)}.${now()}.${Math.random().toString(16).slice(2, 10)}`, nowMs: now() });
            if (!s.sent && !s.nothing) return { ok: false, why: `the pocket could not send its notes: ${s.why}` };
            if (s.memoryOnly) { const r = await client.receive(s.rec.ecash, null); return r && r.ok ? { ok: true, sentMsat: have, balance: r.balance || null } : { ok: false, why: (r && r.why) || 'the wallet did not take the notes', ecash: s.rec.ecash }; }
          }
          const back = await handBack(h.player), left = pocketBackKeys(storage, h.player).some((k) => (readEcashTransfer(storage, k) || {}).state === 'kept');
          return left ? { ok: false, onWay: true, why: `kept here until your wallet has them: ${(back && back.why) || 'on their way'}` } : { ok: true, sentMsat: have };
        })().finally(() => { sweeping = null; });
        return sweeping;
      }
      if (have <= 0n) return { ok: true, sentMsat: 0n };
      let ecash; try { ecash = await send(have); } catch (e) { return { ok: false, why: `the pocket could not send its notes: ${(e && e.message) || e}` }; }
      const r = await client.receive(ecash, round, order);
      if (!r || !r.ok) return { ok: false, why: (r && r.why) || 'the wallet did not take the notes', ecash };
      return { ok: true, sentMsat: have, balance: r.balance || null };
    },
    balance: () => client.balance(),
    deposit: (msat) => client.deposit(msat),
    /** THE ENTRY'S ROUND KEY FROM THE FRAME (frame-signed entries): { ok, player, order, identityPubkey, identitySig } as hex. */
    key: (contractHex, order = 0) => client.key(String(contractHex), order),
    /** THE PLAYER'S SIGNATURE UNDER THE ENTRY A POCKET PAYS FOR (kanban #6149; `entry` its bytes as hex), or, without `entry`, the id of the one signed. */
    entrySig: (round, order, entry) => client.entrySig({ round: String(round), order: Number(order) || 0, session, ...(entry !== undefined && { entry }) }),
    /** The same for an entry without a ticket (kanban #7234): `contractHex` the one the round key was asked for with. */
    paidEntry: (round, order, contractHex, entry) => client.paidEntry({ round: String(round), order: Number(order) || 0, contract: String(contractHex), ...(entry !== undefined && { entry }) }),
    /** WHAT A ROUND OWES THE FRAME'S ROUND KEY, COLLECTED BY THE FRAME INTO THE MAIN WALLET. */
    collect: (contractHex, order = 0, over = false) => client.collect(String(contractHex), order, over),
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
/** A STAKE THAT COMES BACK BY ITSELF, SAID WITH ITS TIME (kanban #6892): `back` as the frame answers it, `calledOff` more than half the round's seats say that every stake of it goes back. */
export function backByItselfLine(back, calledOff, settled = false) {   // `settled`: its payout is decided, the stake alone is still in its lock
  if (!back) return '';
  return `${settled ? 'Your' : calledOff ? 'This round was called off. Your' : 'This round has no result yet. If it stays without one, your'} stake of ${(BigInt(back.msat) / 1000n).toLocaleString('en-US')} sat comes back by itself ${backWhen(back)}`;
}
const backOf = (b) => (b && /^[1-9]\d*$/.test(String(b.msat)) && [b.block, b.now, b.blockSecs].every((x) => Number.isInteger(x) && x > 0) ? { msat: String(b.msat), block: b.block, now: b.now, blockSecs: b.blockSecs } : null);
export const FRAMED_BACK_MS = 600000;   // a stake that came back with the payout still undecided: this long the winnings may follow it (kanban #6050, #6823)
export const FRAMED_OPEN_MAX_MS = 2 * 3600 * 1000;   // and after that the stake is said, the round kept open for the winnings this long (kanban #7436)
const FRAMED_LATE_ASKS = 4;   // a minute apart
const FRAMED_ASKING = new WeakSet();
export function framedRoundOf(framed, roundIdHex, order = 0) {
  if (!framed || typeof framed !== 'object') return null;
  const r = framed[`${String(roundIdHex).toLowerCase()}:${Number(order) || 0}`];
  return r && typeof r === 'object' && typeof r.contractHex === 'string' ? r : null;
}
/** THE ORDER A ROUND'S NEXT ENTRY TAKES AFTER ONE THE WALLET HAD PAID ALREADY: a browser that forgot the frame's store does not say what became of that one, so the player is asked by the
 *  words before anything is paid a second time, and his next tap enters under the next order (another round key, another ticket). */
export const POCKET_PAID_BEFORE = 'Your wallet already paid an entry in this round, before this browser was restarted. Nothing was paid now. Tap again only if you want one more entry';
const POCKET_NEXT = 'arena.pocket.next.';
export function pocketPaidBefore(storage, roundIdHex, order = 0) { try { storage.setItem(POCKET_NEXT + roundIdHex, String((Number(order) || 0) + 1)); } catch { /* the next tap is told the same */ } return POCKET_PAID_BEFORE; }
/** Nothing was paid, and only the next order's ticket can still find enough seats (wallet-frame.js POCKET_TRY_NEXT, kanban #6409, #7020): his next tap enters under it. -> the words to say */
export function pocketNext(storage, roundIdHex, order, why) { pocketPaidBefore(storage, roundIdHex, order); return why; }
export function pocketOrder(storage, roundIdHex, order = 0) { let n = 0; try { n = Number(storage.getItem(POCKET_NEXT + roundIdHex)) || 0; } catch { n = 0; } return Math.max(Number(order) || 0, n); }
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
/** Seats that offer a round hand a lock that entered nothing back two minutes after its entry close (server.js unenteredGraceMs); 5 s more for their clocks. */
export const FRAMED_RETURN_MS = 125000;
/**
 * ITS STAKE WAS LOCKED AND THE SEATS TOOK NO ENTRY (kanban #6902): asked now, for a round they refuse as a whole gives the lock back at once, and else once more when
 * the seats that still offer it do. In between nobody is asked: the growing pauses of the ordinary asks could end minutes after that.
 */
export function framedRefused(r, closeMs) {
  if (!r || r.done) return;
  if (!(Number(closeMs) > 0)) { delete r.returnMs; return; }   // the entry stands after all: its payout is waited for as ever
  if (r.returnMs === Number(closeMs) + FRAMED_RETURN_MS) return;   // said already
  r.returnMs = Number(closeMs) + FRAMED_RETURN_MS; r.nextMs = 0; r.tries = 0;
}
/** ONE ASK OF THE FRAME FOR ONE ROUND (the minute timer and the tab's look both): null when not due, done, or already being asked. A refused entry's ask says
 *  that the join is over: the frame cannot see it, and signs for a refused lock before the close on that word alone (kanban #7819). */
export async function collectFramedRound(pocket, r, { nowMs = Date.now() } = {}) {
  if (!r || r.done || (r.nextMs && nowMs < r.nextMs) || FRAMED_ASKING.has(r)) return null;
  FRAMED_ASKING.add(r);
  let got;
  try { got = await pocket.collect(r.contractHex, r.order || 0, r.returnMs > 0); } catch (e) { got = { ok: false, why: (e && e.message) || String(e) }; }
  finally { FRAMED_ASKING.delete(r); }
  if (got && got.ok) { if (backOf(got.back)) r.back = backOf(got.back); else delete r.back; }
  // his other device had the payout, the stake is still in its lock (kanban #6892): not over - said, and asked on
  if (got && got.ok) { r.settled = got.settled === true; if (got.elsewhere && got.stakeOpen === true) { r.tries = (r.tries || 0) + 1; r.nextMs = nowMs + Math.min(600000, 30000 * r.tries); return got; } }
  // his other device was first (kanban #6892): over, and said as that - not for the stake alone while the pot is known to be owed (kanban #7436)
  if (got && got.ok && got.elsewhere && ['payout', 'stake'].includes(got.elsewhere.what) && /^[1-9]\d*$/.test(String(got.elsewhere.msat))
    && !(r.potOwed && got.elsewhere.what === 'stake')) { r.done = true; r.elsewhere = { what: got.elsewhere.what, msat: String(got.elsewhere.msat) }; return got; }
  // THE FRAME MAY HAVE TAKEN IT BEFORE ANYBODY ASKED (kanban #6823: its own pass each minute): `paid` names what came to its key, so a winner is never told "No payout" because the money was
  // already there. The stake back some seconds before the winnings (`open`) ends nothing yet
  const paid = got && got.ok && got.paid && ['payoutMsat', 'stakeMsat', 'refundMsat'].every((k) => /^\d+$/.test(String(got.paid[k]))) ? got.paid : null;
  const sum = paid ? BigInt(paid.payoutMsat) + BigInt(paid.stakeMsat) + BigInt(paid.refundMsat) : 0n;
  // lost, with another stake beside it (kanban #7814): as the newest answer that says anything has it
  if (paid && (paid.besideMsat !== undefined || sum > 0n)) r.besideMsat = /^\d+$/.test(String(paid.besideMsat)) ? String(paid.besideMsat) : undefined;
  const stakeSum = paid ? BigInt(paid.stakeMsat) + BigInt(paid.refundMsat) : 0n, credit = got && got.ok && got.collected && /^[1-9]\d*$/.test(String(got.creditedMsat)) ? BigInt(got.creditedMsat) : 0n;
  // `paid` COUNTS WHAT IS ONLY OWED TOO, AND A FRAME OF AN OLDER BUILD NAMES NO `stakeOpen` (kanban #6556): its stake has come only once the sats its answers said they credited
  // (`cameMsat`, summed on every path) reach all that `paid` names, or its answer is final. What it took unasked is never in that sum: less is said then, never more
  // CREDITS ARE AFTER THE FEDERATION'S FEE AND `paid` IS BEFORE IT (nearAmount). With a pot in `paid`, more has to have come than the pot alone or the stake alone could be
  const unnamed = !!(got && got.ok && got.stakeOpen === undefined);
  if (unnamed && credit > 0n) r.cameMsat = String(BigInt(r.cameMsat || 0) + credit);
  const came = BigInt(r.cameMsat || 0), potSum = paid ? BigInt(paid.payoutMsat) : 0n;
  const stakeSaid = !!paid && (got.stakeOpen === false || (unnamed && stakeSum > 0n && nearAmount(came, sum) && (potSum === 0n || (came > potSum && came > stakeSum))));
  const stakeUnsaid = !!(got && got.ok) && got.final === false && !stakeSaid && !r.returnMs;
  // THE POT IS ONLY OWED (kanban #7436): no win and no end, whatever else the answer says. A stake that came in is said as come back, one that still waits is not; asked on until the pot is in
  if (paid && got.payoutTaken === false && BigInt(paid.payoutMsat) > 0n) {
    r.potOwed = true;
    if (got.stakeOpen !== true && BigInt(paid.stakeMsat) + BigInt(paid.refundMsat) > 0n) r.stakeBack = { payoutMsat: '0', stakeMsat: paid.stakeMsat, refundMsat: paid.refundMsat };
    r.tries = (r.tries || 0) + 1; r.nextMs = nowMs + Math.min(600000, 30000 * r.tries); return got;
  }
  // THE POT IS IN THE WALLET AND A STAKE OR FEE LOCK STILL WAITS (kanban #7436): the win is said now with the sums so far, and the round is asked on for the rest. Only a payout the
  // frame names as taken: one that is only owed, or a frame that does not say, counts as before. What a waiting lock will bring is not among the sums said
  if (paid && got.payoutTaken === true && BigInt(paid.payoutMsat) > 0n && (got.stakeOpen === true || !(got.collected || got.final === true))) {
    r.won = r.won || (got.stakeOpen === true || (r.potOwed && r.stakeBack) ? { payoutMsat: paid.payoutMsat, stakeMsat: '0', refundMsat: '0' } : paid);
    r.tries = (r.tries || 0) + 1; r.nextMs = nowMs + Math.min(600000, 30000 * r.tries); return got;
  }
  // (a round called off gives the stake back and never has a payout to wait for: said after FRAMED_BACK_MS; an entry the seats refused never had one, `returnMs`: its
  // stake is said to be back as soon as it is - measured 2026-12-23: the money at 02:56:10, the words at 03:06:53)
  if (paid && got.open && !r.returnMs && (got.collected || sum > 0n)) {
    r.backMs = r.backMs || nowMs;
    if (nowMs - r.backMs < FRAMED_BACK_MS || !(sum > 0n)) { r.nextMs = nowMs + 15000; return got; }
    // THE STAKE IS BACK, THE WINNINGS ARE STILL OPEN (kanban #7436, live 12-24 round c0a173bd: said after 10 minutes and the round closed, the pot came later and the winner
    // never read that he won): the stake is said and the round stays open for what the pot brings
    // (over only after some more asks past those hours: the first one of a laptop that slept through them may not reach the nodes, and the pot was never said)
    // (a pot once named as owed is waited for until it is in or a settlement ends the round)
    if (BigInt(paid.payoutMsat) === 0n && (r.potOwed || nowMs - r.backMs < FRAMED_OPEN_MAX_MS || (r.lateAsks = (r.lateAsks || 0) + 1) < FRAMED_LATE_ASKS)) { if (!(unnamed && stakeUnsaid)) r.stakeBack = paid; r.nextMs = nowMs + (r.potOwed && nowMs - r.backMs >= FRAMED_OPEN_MAX_MS ? 600000 : 60000); return got; }
  }
  // COLLECTED, NOT FINAL AND NO WORD ABOUT THE STAKE (kanban #6556: a frame of an older build names no `stakeOpen`): the payout may be in alone, the stake still locked. The sum so far
  // is kept (`partMsat`, not `collectedMsat`, which says the round is over) and the round asked on until an answer says final or names the stake as done, or the late asks are used up.
  // A refused entry never had a payout: its stake back is the end
  // (a stake alone whose hours above are over ends here too, `lone`: it is not named when nothing says that it came)
  const lone = unnamed && got.final === false && !r.returnMs && !!paid && !!got.open && sum > 0n && potSum === 0n;
  // (the stake's credits may reach all that `paid` names while a pot in it is only owed: an answer that brought nothing does not enter here for that stake, a kept part does)
  if (got && got.ok && (r.partMsat !== undefined || (stakeUnsaid && got.collected) || lone || (unnamed && stakeSaid && (potSum === 0n || got.collected)))) {
    // only what the answers say they brought is added; `paid` already counts everything that came to this key, so it is never added on top
    let part = unnamed ? came : BigInt(r.partMsat || 0) + credit;
    // while the stake is not said as come, `paid`'s stake and refund may be only owed: of `paid` the payout alone counts then (of a stake alone nothing: what came is said)
    const named = paid && (stakeUnsaid || lone) ? potSum : sum;
    // (and a stake credited before is not said as a part of the payout)
    if (named > part || (unnamed && stakeUnsaid && named > 0n)) part = named;
    if (stakeUnsaid) {
      r.partMsat = String(part); r.partMs = r.partMs || (lone && r.backMs) || nowMs;
      if (!(paid && BigInt(paid.payoutMsat) === 0n)) r.partPayout = true;   // a stake that came alone is never said as a payout
      if (nowMs - r.partMs < FRAMED_OPEN_MAX_MS || (r.lateAsks = (r.lateAsks || 0) + 1) < FRAMED_LATE_ASKS) { r.tries = (r.tries || 0) + 1; r.nextMs = nowMs + Math.min(600000, 30000 * r.tries); return got; }
    }
    // closed by the late limit with the stake never said as come: `paid` is not kept, its stake would be said as back. Of a stake alone the sats that did come are named, as no payout
    if (got.final !== undefined || got.collected) {
      r.done = true; r.collectedMsat = String(part);
      if (lone && part > 0n && part < sum) r.paid = { payoutMsat: '0', stakeMsat: BigInt(paid.stakeMsat) > 0n ? String(part) : '0', refundMsat: BigInt(paid.stakeMsat) > 0n ? '0' : String(part) };
      else if (paid && !stakeUnsaid) r.paid = paid;
      return got;
    }
  }
  if (got && got.ok && (got.collected || (sum > 0n && (got.final === true || got.open)))) { r.done = true; r.collectedMsat = /^[1-9]\d*$/.test(String(got.creditedMsat)) ? String(got.creditedMsat) : String(sum); if (paid) r.paid = paid; return got; }
  // a frame that read the round final and found nothing owed (a lost round): the tab says its own line
  if (got && got.ok && got.final === true) { r.done = true; if (got.lost === true && !r.stakeBack && !r.won) r.lost = true; else r.nothingOwed = true; return got; }
  // an answer, and nothing back yet: once more at the return time (one that did not come is asked for again as ever)
  if (r.returnMs > nowMs && got && got.ok) { r.nextMs = r.returnMs; return got; }
  r.tries = (r.tries || 0) + 1; r.nextMs = nowMs + Math.min(600000, 30000 * r.tries);
  // ONLY AN OLDER FRAME'S REAL ANSWER COUNTS (kanban #6823): a frame that is restoring, stopped or cut off has said nothing about the round, and one that names `final` says when it is over.
  // Counted, five such silences let the tab judge a round whose key it does not hold - "No payout" to a winner
  if (got && got.ok && got.final === undefined) { if (r.finalSeen) r.afterFinal = (r.afterFinal || 0) + 1; if (r.tries > 200) r.done = true; }
  return got || { ok: false, why: 'the wallet did not answer' };
}
/** What the tab does with its own look of a framed round: hold (keep it open and its pending line), won (the pot is in the wallet, a lock still waits), collected
 *  (creditedMsat), or released. */
export function framedHold(r) {
  const beside = r && r.besideMsat !== undefined ? { besideMsat: BigInt(r.besideMsat) } : {};
  if (r && r.won && !r.elsewhere) {
    const over = r.collectedMsat !== undefined || r.nothingOwed || r.done || (r.afterFinal || 0) >= FRAMED_AFTER_FINAL_ASKS, at = (x, k) => BigInt((x && x[k]) || 0), now = (over && r.paid) || r.won;
    const sums = (x) => ({ payoutMsat: at(r.won, 'payoutMsat'), stakeMsat: at(x, 'stakeMsat'), refundMsat: at(x, 'refundMsat'), creditedMsat: at(r.won, 'payoutMsat') + at(x, 'stakeMsat') + at(x, 'refundMsat') });
    // what came after the win was said: less what that sentence and an earlier "came back" have named already, so nothing is counted twice
    const later = (k) => { const said = at(r.won, k) > at(r.stakeBack, k) ? at(r.won, k) : at(r.stakeBack, k); return at(now, k) > said ? at(now, k) - said : 0n; };
    return over ? { state: 'collected', ...sums(now), laterMsat: later('stakeMsat') + later('refundMsat') } : { state: 'won', ...sums(r.won) };
  }
  if (r && r.collectedMsat !== undefined) {
    const credited = BigInt(/^\d+$/.test(String(r.collectedMsat)) ? r.collectedMsat : 0);
    if (!r.paid) return { state: 'collected', creditedMsat: credited, ...beside };
    // a stake said as back before the pot came is not said again beside it (kanban #7436)
    const said = r.stakeBack && BigInt(r.paid.payoutMsat) > 0n ? r.stakeBack : null;
    const rest = (k) => { const v = BigInt(r.paid[k]) - BigInt((said && said[k]) || 0); return v > 0n ? v : 0n; };
    const sums = { payoutMsat: BigInt(r.paid.payoutMsat), stakeMsat: rest('stakeMsat'), refundMsat: rest('refundMsat') };
    return { state: 'collected', creditedMsat: said ? sums.payoutMsat + sums.stakeMsat + sums.refundMsat : credited, ...sums, ...beside };
  }
  if (r && r.elsewhere) return { state: 'elsewhere', ...r.elsewhere };
  // a payout is in and the stake not spoken of yet (kanban #6556): said as won, the round kept open
  if (r && r.partPayout && BigInt(r.partMsat) > 0n) {
    const part = BigInt(r.partMsat);
    if (r.nothingOwed || r.done || (r.afterFinal || 0) >= FRAMED_AFTER_FINAL_ASKS) return { state: 'collected', creditedMsat: part };
    return { state: 'won', payoutMsat: part, stakeMsat: 0n, refundMsat: 0n, creditedMsat: part };
  }
  if (r && r.lost) return { state: 'lost' };
  if (r && r.stakeBack && !r.done && !r.nothingOwed && (r.afterFinal || 0) < FRAMED_AFTER_FINAL_ASKS) return { state: 'back', creditedMsat: BigInt(r.stakeBack.stakeMsat) + BigInt(r.stakeBack.refundMsat), payoutMsat: 0n, stakeMsat: BigInt(r.stakeBack.stakeMsat), refundMsat: BigInt(r.stakeBack.refundMsat) };
  // a round already said as 'back' is never judged after that as if nothing came back (critic, kanban #7436): the stake's sums stand
  if (r && r.stakeBack && (r.nothingOwed || r.done || (r.afterFinal || 0) >= FRAMED_AFTER_FINAL_ASKS)) return { state: 'collected', creditedMsat: BigInt(r.stakeBack.stakeMsat) + BigInt(r.stakeBack.refundMsat), payoutMsat: 0n, stakeMsat: BigInt(r.stakeBack.stakeMsat), refundMsat: BigInt(r.stakeBack.refundMsat) };
  if (!r || r.nothingOwed || r.done || (r.afterFinal || 0) >= FRAMED_AFTER_FINAL_ASKS) return { state: 'released' };
  return { state: 'hold', ...beside };
}

/**
 * THE ENTRIES A POCKET PAYS FOR, SIGNED BY THE PLAYER (kanban #6149, spec rulings 19753 and 19760). The seats take such an entry only with the round
 * key's signature, that key is the frame's, and the frame signs ONE entry a ticket. A join that is tried again - a refused entry, a lost answer, a reload -
 * therefore sends the same bytes: every entry is kept in this tab with its choice and secrets BEFORE the frame is asked for it, and `kept` gives it back.
 * `pocket` and `framed` answer the page's ARENA_POCKET and ARENA_POCKET_FRAMED. A throw carries `stop`: the entry must not go out.
 */
const POCKET_ENTRIES_KEY = 'arena.pocket.entries';
export const ENTRY_SIGN_WAIT_MS = 60000;   // a frame that is not connected yet, or does not answer, is asked again this long
export function pocketEntries({ pocket, framed, session, own = null, now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  let all = null;   // this page's own copy, should the storage take nothing
  const read = () => { if (!all) { try { all = JSON.parse(session.getItem(POCKET_ENTRIES_KEY) || '{}') || {}; } catch { all = {}; } } return all; };
  const lockOf = (o) => (o && o.txid ? `${toHex(o.txid)}:${String(o.outIdx)}` : '');
  const slot = (roundIdHex, order) => `${String(roundIdHex).toLowerCase()}:${Number(order) || 0}`;
  const stop = (why) => Object.assign(new Error(why), { stop: true });
  const answer = async (call) => {
    const P = pocket(), until = now() + ENTRY_SIGN_WAIT_MS;
    for (;;) {
      let r; try { r = P ? await call(P) : null; } catch (e) { r = { ok: false, why: (e && e.message) || String(e) }; }
      if (r && (r.ok || (!r.wait && !/did not answer/.test(String(r.why || ''))))) return r;
      if (now() >= until) return r || { ok: false, why: 'your wallet at the login page is not connected' };
      await sleep(1500);
    }
  };
  const ask = (roundIdHex, order, hex) => answer((P) => P.entrySig(roundIdHex, order, hex));
  // An entry without a ticket (kanban #7234): the round's own contract says whether
  const paid43 = (f) => { try { const c = decodeRoundContract(fromHex(f.contractHex)); return signsPaidEntry(c.protocolVersion) && c.stakeMsat > 0n; } catch { return false; } };
  const askPaid = async (f, roundIdHex, order, hex) => {
    const r = await answer((P) => (P.paidEntry ? P.paidEntry(roundIdHex, order, f.contractHex, hex) : { ok: false, why: 'no such ask' }));
    return !r.ok && /^no such ask/.test(String(r.why)) ? { ok: false, why: 'your login page is too old for this round: reload it' } : r;
  };
  return {
    /** Why no lock may be made for this entry, or null: asked before the lock, as a lock the frame signs no entry for is stuck until it runs out. */
    async refusal(roundIdHex, order = 0, full = null) {
      const above = full ? await pocketOrderTooHigh(full.contract, full.stakeMsat, full.needOf) : null;   // kanban #7307: with no pocket funded too
      if (above) return above;
      const f = framedRoundOf(framed(), roundIdHex, order); if (!f) return null;
      let r = await ask(roundIdHex, order);
      if (r.noTicket && !f.funded && paid43(f)) r = await askPaid(f, roundIdHex, order);
      if (r.ok) return r.signed ? 'your wallet signed an entry for this round already, and it signs one a round. Nothing was locked: join another round' : null;
      if (r.noTicket) return f.funded ? 'your wallet at the login page no longer holds this round\'s ticket. Nothing was locked: join another round' : null;
      return `your wallet at the login page cannot sign this entry: ${r.why}. Nothing was locked`;
    },
    /** The entry made before for this very lock and choice, { entry, keep }, or null. Another choice after the frame signed the first: a throw. */
    async kept(roundIdHex, order, outpoint, choice) {
      const f = framedRoundOf(framed(), roundIdHex, order); if (!f) return null;
      const k = read()[slot(roundIdHex, order)];
      if (!k || !lockOf(outpoint) || k.lock !== lockOf(outpoint)) return null;
      const entry = decodeEntryContract(fromHex(k.entry));
      if (k.choice === String(choice)) return { entry, keep: k.keep };
      let r = await ask(roundIdHex, order);
      if (r.noTicket && paid43(f)) r = await askPaid(f, roundIdHex, order);
      if (!r.ok && !r.noTicket) throw stop(`your wallet at the login page did not say what it signed: ${r.why}. Try again`);
      if (r.signed !== toHex(entryId(entry))) return null;
      throw stop('your wallet signed your first choice for this round already, and one stake carries one choice. Make the same choice again, or leave the round: the stake comes back when its lock runs out');
    },
    /** True where this entry is sent without the frame's signature (kanban #7234). Known without the frame, so nobody waits for it. */
    unsigned: (roundIdHex, order, version) => { const f = framedRoundOf(framed(), roundIdHex, order); return !signsPaidEntry(version) && !(f && (f.funded || f.ticketed || paid43(f))); },
    /** The player's signature under the entry (`bytes`) as hex, '' where it needs none. `version`: the round's (kanban #7234); a round key of this tab signs by `own`. */
    async sign(roundIdHex, order, bytes, { choice, keep = {}, version = 0 } = {}) {
      const f = framedRoundOf(framed(), roundIdHex, order);
      if (!f) {
        const e = signsPaidEntry(version) ? decodeEntryContract(bytes) : null; if (!e || !(e.stakeMsat > 0n)) return '';
        let sig = null; try { sig = own ? await own(roundIdHex, order, e) : null; } catch { sig = null; }
        if (/^[0-9a-f]{128}$/.test(String(sig))) return String(sig);
        throw stop('this tab holds no key that can sign this entry. It was not sent; a stake left locked comes back when its lock runs out');
      }
      read()[slot(roundIdHex, order)] = { lock: lockOf(decodeEntryContract(bytes).stakeLockOutpoint), choice: String(choice), entry: toHex(bytes), keep };
      try { session.setItem(POCKET_ENTRIES_KEY, JSON.stringify(all)); } catch { /* this page only */ }
      let r = await ask(roundIdHex, order, toHex(bytes));
      if (r.noTicket && (paid43(f) || (signsPaidEntry(version) && decodeEntryContract(bytes).stakeMsat > 0n))) r = await askPaid(f, roundIdHex, order, toHex(bytes));
      if (r.ok && /^[0-9a-f]{128}$/.test(String(r.sig))) return String(r.sig);
      if (r.noTicket) return '';
      throw stop(`your wallet at the login page did not sign this entry: ${r.why || 'no signature came'}. It was not sent. Try again; a stake left locked comes back when its lock runs out`);
    },
  };
}

const OTHER_BACK_KEY = 'arena.pocket.other.back';

/**
 * WHAT: the tab's pocket is noted for another player (kanban #6938): a pocket of his own, and the page again. In the login page's frame
 * (window.ARENA_TO_LOGIN) nothing is made here and the seed stays: the tab goes back to the login page, once. WHY (kanban #8306): the frame's
 * storage goes when the browser is quit, so only the login page may make a play wallet there. Says other words for the refusal, else nothing
 */
export function otherPlayerPocket({ win, session, local = null, player = null }) {
  if (!win || typeof win.ARENA_TO_LOGIN !== 'function') {
    session.removeItem(SEED_KEY); const hex = keepPocketSeed(session);
    // `player`, whose pocket the new one is, kept with it at once (kanban #8379)
    if (local && HEX64P.test(String(player))) try { const l = JSON.parse(local.getItem('arena.seeds') || '[]'); if (Array.isArray(l)) local.setItem('arena.seeds', JSON.stringify([...l, { hex, from: POCKET_SEED_FROM, player, at: Date.now() }])); } catch { /* not kept now: the lobby notes it */ }
    if (win && win.location) win.location.reload(); return undefined;
  }
  // it went back once and was handed the same pocket again: not a second time
  if (session.getItem(OTHER_BACK_KEY)) return 'this play wallet is noted for another player in this browser, so nothing is paid from it here: sign in again in a new tab';
  session.setItem(OTHER_BACK_KEY, '1');
  win.ARENA_TO_LOGIN('again', win.ARENA_LOGIN_PAGE_URL ? win.ARENA_LOGIN_PAGE_URL() : undefined);
  return undefined;
}

/**
 * THE LOBBY'S POCKET, STARTED (index.html, once at load, in pocket mode only - else null): the wallet frame mounted; its balance read once
 * paired and every `everyMs` into onBalance(b); the pocket itself (pocketLobby) made at first use, once the page's curve is loaded. Where the
 * browser keeps the frame from its own origin's cookie (WebKit, third-party cookies off) the frame waits for one tap: `connect(el)` lays the
 * frame over that element (the lobby's "Connect your wallet"), and the tap lands in the frame, which asks storage access or opens the pairing
 * popup itself.
 */
export function startPocketLobby({ win = globalThis.window, doc = globalThis.document, session = globalThis.sessionStorage, local = globalThis.localStorage,
  curveOf = () => (globalThis.window ? globalThis.window.ARENA_CURVE : null), onBalance = () => {}, onState = () => {}, onEarlier = () => {}, idle = () => false, everyMs = 15000, quietMs = 1000, mount = mountWalletFrame, quiet = null, holds = () => [], nameLeft = null,
  // another player signed in on this tab (kanban #6938, #8306)
  onOtherPlayer = (player) => otherPlayerPocket({ win, session, local, player }) } = {}) {
  if (!pocketMode({ session, local })) return null;
  let m = null;
  // the federations this tab's own wallet still holds sats of a pocket in (kanban #7202): the main wallet does not leave one of them while they are on their way back to it
  const holding = () => { try { return holds().filter((f) => HEX64P.test(String(f))).slice(0, 8); } catch { return []; } };
  // THE COPY OF THE MAIN WALLET THIS NODE MAY KEEP FROM BEFORE IS OLD FROM HERE ON (kanban #7593): noted at the start, and each time the main balance is another one; the next sign-in without a
  // pocket reads that copy back (page-lock.js openPlayerWallet)
  const used = () => { try { local.setItem(POCKET_USED_KEY, String(Date.now())); } catch { /* no room: the frame's address says it once */ } };
  let mainWas = null;
  const seen = (b) => { if (!b || !b.ok || b.mainMsat === undefined) return; if (mainWas !== null && mainWas !== String(b.mainMsat)) used(); mainWas = String(b.mainMsat); };
  const read = async () => {
    if (!m || !m.state.paired) return last;
    const b = await m.client.balance(quiet ? !!quiet() : undefined, holding()); last = b; seen(b);
    try { onBalance(b); } catch { /* the page's own fault */ }
    return b;
  };
  let last = null;
  // the frame's wallet stopped (kanban #6823): the balance read before is no balance now - the words instead, and read again as soon as it is back
  // notes that came after the join had given up are back in the main wallet, or the frame takes them back itself (kanban #5841): the balance says so at once
  const onLateReturn = (round, r) => { console.log(`[arena] #5841 round ${String(round).slice(0, 8)}: its stake came after the join had given up: ${r && r.ok ? 'back in the main wallet' : `the wallet takes it back itself within three minutes (${(r && r.why) || 'no answer'})`}`); after(r); };
  m = mount({ doc, win, store: local, onLateReturn, onState: (st) => { try { onState(st); } catch { /* the page's own fault */ }
    if (!st.paired && st.stopped) { last = { ok: false, why: st.stopped, stopped: true }; try { onBalance(last); } catch { /* the page's own fault */ } }
    if (st.paired && (!last || last.stopped)) read(); } });
  if (!m) return null;
  used();
  let inner = null;
  const pocket = () => {
    if (inner) return inner;
    const c = curveOf();
    if (!c || typeof c.pointX !== 'function' || typeof c.verify !== 'function') throw new Error('the page\'s curve is not loaded yet');
    inner = pocketLobby({ client: m.client, sessionSeedHex: String(session.getItem(SEED_KEY) || '').toLowerCase(), curve: c, verify: c.verify, storage: local });
    return inner;
  };
  // WHOSE POCKET A KEPT PHRASE IS (kanban #6937): the player the frame named is noted beside this tab's phrase, once; `owns` says of a kept phrase (hex, or its
  // first 16) that it is a pocket of the very player signed in here - only then its leftovers come over by themselves. One without a note waits for the tap
  const keptPhrases = () => { try { const l = JSON.parse(local.getItem('arena.seeds') || '[]'); return Array.isArray(l) ? l : []; } catch { return []; } };
  const entryOf = (l, hex) => { const h = String(hex || '').toLowerCase().slice(0, 16); return /^[0-9a-f]{16}$/.test(h) ? l.find((x) => x && x.from === POCKET_SEED_FROM && String(x.hex).toLowerCase().startsWith(h)) : null; };
  const note = () => { try { const l = keptPhrases(), me = entryOf(l, session.getItem(SEED_KEY)); if (owner && me && !me.player && !me.out) { me.player = owner; local.setItem('arena.seeds', JSON.stringify(l)); } } catch { /* not noted: it waits for the tap */ } };
  const owns = (hex) => { if (!owner) return false; const l = keptPhrases(), me = entryOf(l, session.getItem(SEED_KEY)), x = entryOf(l, hex); return !!(me && x && me.player === owner && x.player === owner); };
  let owner = null;   // the main wallet's player, as the frame said hello: his kept notes only are shown and handed over
  const kept = () => (owner ? pocketBackKeys(local, owner).map((k) => readEcashTransfer(local, k)).filter((r) => r && (r.state === 'kept' || r.state === 'intent')) : []);
  // A STAKE WHOSE TAB CLOSED BEFORE ITS WALLET ANSWERED (kanban #7924) is named by the page (left-locks.js) BESIDE the hand-over, never before it: records with a
  // transaction are not held up, and a named one is a new id for `handed`, so the next round hands it over
  const name = () => { if (nameLeft) Promise.resolve().then(nameLeft).catch((e) => console.warn(`[arena] #7924 ${(e && e.message) || e}`)); };
  const timer = setInterval(() => { read().catch(() => {}); hand().catch(() => {}); handBack().catch(() => {}); name(); }, everyMs);
  // THE POCKET OF THE PLAYER BEFORE STAYS HIS (kanban #6938): a tab keeps its pocket when another player signs in on it. Its phrase names whose it is (note), so before anything
  // is funded into it or goes back out of it the two are compared; not the same, and the tab takes a new pocket. The old one stays kept here and goes home to its player at his next sign-in
  // A row a log out marked `out` names nobody and counts as another's (kanban #8261): no name is noted into it, it waits for its owner's tap
  let other = false, otherWords = null;
  const sameRefusal = async () => {
    if (!owner) { const h = await m.client.hello(); if (!h || !h.ok || !HEX64P.test(String(h.player || ''))) return { ok: false, why: `the wallet is not ready: ${(h && h.why) || 'no answer'}` }; owner = h.player; }
    note();
    const me = entryOf(keptPhrases(), session.getItem(SEED_KEY));
    if (other || (me && (me.out || (me.player && me.player !== owner)))) {
      if (!other) { other = true; otherWords = onOtherPlayer(owner); }
      return { ok: false, why: typeof otherWords === 'string' ? otherWords : 'another player signed in on this tab: it opens again with a pocket of its own' };
    }
    // this player's pocket: a later one of another may go back to the login page again (kanban #8306)
    if (session.getItem(OTHER_BACK_KEY)) session.removeItem(OTHER_BACK_KEY);
    return null;
  };
  const handBack = async () => { if (!m.state.paired || await sameRefusal()) return; if (kept().length) { const r = await pocket().handBack(); if (r) read().catch(() => {}); } };
  // EVERY LOCK THIS ORIGIN KEEPS, HANDED TO THE FRAME ONCE IT ANSWERS (kanban #5414): a tab closed in the lock, or an ask nobody answered, left a refund only the frame's key can take
  // known to this storage alone. The frame keeps those of its own entries and refuses the others
  const handed = new Set(); let handing = false;
  const hand = async () => {
    if (handing || !m.state.paired || !m.client.lockOf) return;
    handing = true;
    try {
      for (const k of Array.from({ length: Number(local.length) || 0 }, (_, i) => local.key(i))) {
        const [, kind, round] = /^arena\.lock\.(saved|intent|orphan)\.([0-9a-f]{64})\./.exec(k || '') || [], raw = round && local.getItem(k), id = `${k}|${raw}`;
        if (!raw || handed.has(id)) continue;
        const r = await m.client.lockOf(round, raw, kind !== 'saved');
        if (r && !/did not answer/.test(String(r.why))) handed.add(id);
      }
    } finally { handing = false; }
  };
  // THE ROUNDS OF HIS OTHER BROWSERS (kanban #6892): the frame looks for them only while this is asked, and it is asked only while `idle()` - no game, nothing tapped. Each second while the
  // look goes on, then each minute as long as something found is on its way
  let earlierAtMs = 0, earlierRuns = false, noEarlier = false;
  const earlier = async () => {
    if (earlierRuns || noEarlier || Date.now() < earlierAtMs || !m.state.paired || !m.client.earlier || !idle()) return;
    earlierRuns = true;
    try {
      const r = await m.client.earlier();
      if (r && !r.ok && /^no such ask|does not look/.test(String(r.why))) { noEarlier = true; return; }
      const found = (r && r.ok && Array.isArray(r.found) ? r.found : []).slice(0, 40).filter((f) => f && HEX64P.test(String(f.round)) && /^[1-9]\d{0,18}$/.test(String(f.msat)) && (f.state === 'coming' || (f.state === 'waiting' && backOf(f.back))));
      earlierAtMs = Date.now() + (!r || !r.ok ? 30000 : !r.done ? 0 : 60000);
      if (r && r.ok) onEarlier(found);
    } finally { earlierRuns = false; }
  };
  const idleTimer = setInterval(() => { earlier().catch(() => {}); }, quietMs);
  if (m.ready) m.ready.then(() => { hand().catch(() => {}); name(); return handBack(); }).catch(() => {});
  const after = (r) => { if (r && r.balance && r.balance.ok) { last = r.balance; seen(last); try { onBalance(last); } catch { /* the page's own fault */ } } else read().catch(() => {}); return r; };
  const notPaired = () => ({ ok: false, why: m.state.stopped && !m.state.needsTap ? m.state.stopped : m.state.needsTap ? 'tap "Connect your wallet" first: your wallet stays at your login page and this node asks it for each stake'
    : 'your wallet at the login page is not connected yet - try again in a moment' });
  /** kanban #8415: false only where the frame is connected and says it names no node for this page (a frame that says no such field: true) */
  const hosterKnown = () => !(m.state.paired && m.state.hoster === null);
  return {
    mount: m, state: m.state, balance: () => last, read, hosterKnown,
    /** Why nothing is staked from this pocket, or null. */
    free: (round = null) => freeWords(session, round),
    fund: async (o) => (freeWords(session, contractOf(o && o.contractHex)) ? { ok: false, why: freeWords(session) } : m.state.paired ? await sameRefusal() || after(await pocket().fund(o)) : notPaired()),
    spent: async (round, order) => (m.state.paired ? after(await pocket().spent(round, { order })) : notPaired()),
    sweep: async (o) => (m.state.paired ? await sameRefusal() || after(await pocket().sweep(o)) : notPaired()),
    /** Sats out of this tab's wallet that the main wallet does not hold yet (msat): shown until they are there, and once. */
    onWay: () => { let t = 0n; for (const rec of kept()) if (!ecashTransferLanded(rec, last && last.ok ? last.mainMsat : null)) t += ecashTransferMsatInFlight(rec); return t + (inner ? inner.landing(last && last.ok ? last.mainMsat : null) : 0n); },
    kept: () => kept().length > 0,
    owns,
    deposit: (msat) => (m.state.paired ? m.client.deposit(msat) : Promise.resolve(notPaired())),
    // no entry of a player begins on the pocket of the one before (kanban #6938): asked here too, as a pocket that still holds enough is not funded
    key: async (contractHex, order = 0) => (freeWords(session, contractOf(contractHex)) ? { ok: false, why: freeWords(session) } : m.state.paired ? await sameRefusal() || m.client.key(String(contractHex), order) : notPaired()),
    collect: async (contractHex, order = 0, over = false) => (m.state.paired ? after(await m.client.collect(String(contractHex), order, over)) : notPaired()),
    dayConsent: async (contractHex, order, entryId) => (m.state.paired ? m.client.dayConsent(String(contractHex), order, String(entryId)) : notPaired()),
    /** Connected? Waits for it `ms` at most (no `ms`: until it is), and not at all where it needs the player's tap first. { ok, why } */
    ready: async (ms = null) => {
      if (ms === null) await m.ready;
      else if (!m.state.paired && !m.state.needsTap) await Promise.race([m.ready, new Promise((res) => setTimeout(res, ms))]);
      // kanban #8415: a wallet that names no node for this page refuses every ask - the session key too, which is asked only after the lock. So the join stops here.
      // A kept, older list of nodes may be what it runs on just now, the newer one on its way: that is waited for a moment. A frame that says no `hoster` at all: as before
      for (const end = Date.now() + Math.min(ms === null ? HOSTER_WAIT_MS : ms, HOSTER_WAIT_MS); !hosterKnown() && Date.now() < end;) await new Promise((res) => setTimeout(res, 50));
      if (!hosterKnown()) return { ok: false, why: NO_HOSTER_WORDS };
      return m.state.paired ? { ok: true } : notPaired();
    },
    /**
     * A HOSTED ROUND'S SESSION SECRET FROM THE FRAME (kanban #6120), hex: this tab's own seed ends with the tab, and a staked move nobody can open
     * is FORFEIT. null: not connected (nothing can be staked), or a frame of an older page - the tab's seed makes the key, as before. A connected
     * frame that does not answer throws: a key only this tab knows is never taken in silence.
     */
    sessionSecret: async (round, index = 0, draw = 0) => {
      if (!m.state.paired) { if (m.state.stopped) throw new Error(m.state.stopped); return null; }   // kanban #6823: connected before, so this round's key may be the frame's
      const r = await m.client.session(String(round), index, draw);
      if (r && r.ok && HEX64P.test(String(r.secret))) return String(r.secret);
      if (r && /^no such ask/.test(String(r.why))) return null;
      throw new Error(`your wallet made no session key for this round: ${(r && r.why) || 'no answer'}`);
    },
    /** The entry's lock record handed to the frame, whose key takes it back; a frame of an older page refuses the ask. */
    lock: async (contractHex, order, raw) => (m.state.paired ? m.client.lock(String(contractHex), order, raw) : notPaired()),
    entrySig: async (round, order, entry) => (m.state.paired ? pocket().entrySig(round, order, entry) : { ...notPaired(), wait: true }),
    paidEntry: async (round, order, contractHex, entry) => (m.state.paired ? pocket().paidEntry(round, order, contractHex, entry) : { ...notPaired(), wait: true }),
    framedKeys: async () => {
      if (!m.state.paired) { if (m.state.stopped) throw new Error(m.state.stopped); return false; }
      const h = await m.client.hello();
      // kanban #8415: a frame that names no node for this page refuses hello too: this tab's own key is not taken for a lock made beside it
      if (h && !h.ok && !hosterKnown() && !/^no such ask/.test(String(h.why))) throw new Error(NO_HOSTER_WORDS);
      return !!(h && h.ok && h.framedKeys);
    },
    entrySig: async (round, order, entry) => (m.state.paired ? pocket().entrySig(round, order, entry) : { ...notPaired(), wait: true }),
    connect: (el) => m.overlay(el),
    stop: () => { clearInterval(timer); clearInterval(idleTimer); },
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
