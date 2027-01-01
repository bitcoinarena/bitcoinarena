// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wallet.html - THE WALLET FRAME'S PAGE (kanban #4895, ruling 14792). Served from the TRUSTED ORIGIN (the login page's own directory - GitHub Pages
// or the player's own copy, SELF-HOST.md), framed, invisible, by the node's lobby. It holds the seed, the main wallet and NWC; the node's page asks
// it over postMessage (wallet-frame.js). Bundled by tools/bundle-wallet.js into one self-contained file next to the login page.
//
// PAIRING, IN THE SAME TAB (owner 2026-12-14): kept from an earlier pairing in this frame's own (partitioned) storage, sealed under a key this
// browser cannot hand out (remember-login.js); else the sealed wallet the hand-over left at the node (ciphertext, from the parent) opened by the
// wallet key in OUR OWN ORIGIN'S COOKIE - readable where third-party cookies are allowed, else after the Storage Access API on the player's
// first paid tap, which the lobby lays over this frame; refused, that same tap opens the login page as the pairing popup (?pair=1), which
// posts the wallet to this frame, our own origin as target. A login tab that opened this one (top.opener) is still asked too, and a login page
// that is the page on top, with the lobby as a frame in it, is asked without a tap (kanban #5414).
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { identitySecretFor, playerSecretFor } from '../../arena-protocol/src/player-key.js';
import { matchProofId } from '../../arena-protocol/src/match.js';
import { pocketClaimSecret, pocketSessionSecret, pocketNeedOf } from '../../arena-protocol/src/pocket.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { decodeBolt11 } from '../../arena-protocol/src/bolt11.js';
import { pageCurve } from './page-curve.js';
import { walletFrameServer, walletOriginOf, WALLET_FRAME_PROTO, WALLET_STOPPED, WALLET_STOPPED_AGAIN, walletKeyOf, openSealedWallet, pairPopupUrl, WALLET_MSG, pairingPath, loadPockets, savePockets, placeLock, pocketLedger, sharedLock, madeJustNow } from './wallet-frame.js';
import { rememberLogin, recallLogin, idbKv } from './remember-login.js';
import { clientCommittee } from './committee.js';
import { holdRoundGame } from './games.js';
import { openPlayerWallet, walletDepositOffer, markSeedRecover, lookOwed, collectIntoPlayerWallet, collectWithin, withdrawCollected, takeSavedLock, savedLock, walletRestoring, restoringWords, healDue, healNote, healWallet, pendingDeposits, phraseWalletEntries, resumeDeposits, depositEnded, shutWalletStores, useRestorePoints, askFullRead, readAgainDue, keepFirstPoint, walletSecretFor, walletBusy, lockBackOf, namedLockBackOf, findOwedRounds, collectedHere, stakeWasReturned, lockExpired } from './page-lock.js';
import { restorePoints, usedMarks, pocketWord } from './wallet-point.js';
import { readBorn } from './wallet-born.js';
import { frameDues, frameSent } from './frame-dues.js';
import { frameEarlier } from './frame-earlier.js';
import { collectFacts } from './collect-facts.js';
import { EARLIER_HELP, earlierLine } from './stake-back-words.js';
import { locksTakenUntilMs } from './lock-return.js';
import { claimPocketsAfterSlash, claimWords } from './pocket-claims.js';
import { inviteFederationId, federationIsKnown, federationStatuses } from './federations.js';
import { NETWORK_ID_REGTEST, NETWORK_ID_TESTNET4 } from '../../arena-protocol/src/genesis-ids.js';
import { bondMinDefaultSats } from '../../arena-protocol/src/census-median.js';
import { frameRoutes } from './second-route.js';

const SELF = location.origin;
const NODES_KEY = 'arena.wallet.nodes', INVITE_KEY = 'arena.wallet.invite';
// THE POCKETS THIS FRAME FUNDED, KEPT ACROSS A RELOAD (review #4916 F2, kanban #5087): wallet-frame.js loadPockets/savePockets (framePockets below)
const LOCK = sharedLock();
const PLACE = placeLock();   // the wallet's place, shared by the money asks of every tab, taken alone by a move
// kanban #5414: each player's pockets and tickets under keys of his own - two accounts of one browser share nothing here
const storeOf = (player) => ({ getItem: (k) => localStorage.getItem(`${k}.${player}`), setItem: (k, v) => localStorage.setItem(`${k}.${player}`, v) });
const PARENT = walletOriginOf((location.ancestorOrigins && location.ancestorOrigins.length ? location.ancestorOrigins[0] : '') || document.referrer || '');
const kv = (() => { try { return idbKv({ db: 'arena-wallet-frame' }); } catch { return null; } })();
// THE WALLET KEY, KEPT HERE TOO (sealed like the seed): a later hand-over's sealed wallet - a newer list of verified nodes - opens without asking again
const keyKv = (() => { try { return idbKv({ db: 'arena-wallet-frame-key' }); } catch { return null; } })();
const t0 = Date.now();
const tell = (o) => { if (PARENT && window.parent !== window) window.parent.postMessage({ proto: WALLET_FRAME_PROTO, t: WALLET_MSG.state, ...o, ms: Date.now() - t0 }, PARENT); };

// TEST HOOKS (kanban #5094): set only by the test-only entry tools/wallet-page-test-entry.js, never from a page global - the shipped wallet.html bundles
// this file as an iife with no global name, so nothing on a real page can reach useFrameHooks
let hooks = {};
export function useFrameHooks({ openWallet, committeeOf, inviteFor } = {}) {
  hooks = { openWallet: typeof openWallet === 'function' ? openWallet : null, committeeOf: typeof committeeOf === 'function' ? committeeOf : null, inviteFor: typeof inviteFor === 'function' ? inviteFor : null };
}

// A LOCK CLIENT THAT BROKE IS NOTICED, AND THE FRAME STARTS AFRESH ONCE (kanban #6823). After a trap its calls never answer or read wrong memory, so: every open call and every new ask is
// answered with the words, its store takes no more writes, and this document alone is loaded again - once in ten minutes, never where that cannot be counted. A payment of the player's
// wallet connection does not run in the lock client: it is waited for to its end (bounded by nwc.js); what was under way in the lock client is found by the next open in its store
const RESTART_KEY = 'arena.wallet.restarted', RESTART_AGAIN_MS = 600000, ASKS_END_MS = 10000;
const broken = { why: null, atMs: 0, asks: 0, paying: 0, calls: new Set() };
const isTrap = (e) => typeof WebAssembly === 'object' && e instanceof WebAssembly.RuntimeError;
function stopped(e) {
  if (broken.why || !isTrap(e)) return;
  let last = null; try { last = Number(sessionStorage.getItem(RESTART_KEY) || 0); } catch { last = null; }
  // the wallet's own page (not framed) is never reloaded under the player: a withdrawal may be running in it
  const may = window.top !== window && last !== null, since = Math.abs(Date.now() - last);
  const counted = () => { try { sessionStorage.setItem(RESTART_KEY, String(Date.now())); return Number(sessionStorage.getItem(RESTART_KEY)) > 0; } catch { return false; } };
  const again = may && !(since < RESTART_AGAIN_MS) && counted();
  broken.why = again ? WALLET_STOPPED : WALLET_STOPPED_AGAIN; broken.atMs = Date.now();
  shutWalletStores(broken.why);
  console.error(`[arena] #6823 the lock client broke (${e.message}): ${again ? 'this frame loads again' : 'not loaded again by itself'}`);
  for (const no of [...broken.calls]) no(new Error(broken.why));
  tell({ paired: false, stopped: broken.why });
  const go = () => { if (broken.paying > 0 || (broken.asks > 0 && Date.now() - broken.atMs < ASKS_END_MS)) { setTimeout(go, 50); return; } location.reload(); };
  if (again) setTimeout(go, 50);   // the answers above are on their way first
  else if (may && since < RESTART_AGAIN_MS) setTimeout(() => { if (counted()) go(); }, RESTART_AGAIN_MS - since);   // the ten minutes over: once more, for a player who did not reload
}
// MONEY ON ITS WAY AT A START'S SERVER (kanban #7202): an ask that moves sats is counted while it runs, and the wallet goes to another federation only with none running. While a move is
// being decided a new one waits for it (BUSY_MS at most) and then runs on the server of that moment. `begun` tells a decision that one ran while it was reading
const MONEY_ASKS = ['pocket.fund', 'pocket.return', 'pocket.entry', 'collect', 'receive', 'deposit', 'pay'];
const moneyCount = () => ({ n: 0, begun: 0, deciding: null });
// an ask holds its count and the lock this long at most: one that never ends would refuse every move of every tab for ever
const ASK_COUNTS_MS = 120000;
// `look` is taken with the lock held, just before the ask is counted: the wallet may have been moved while it waited. MOVED_UNDER: nothing ran, the ask is to be answered anew
const MOVED_UNDER = Symbol('moved under the ask'), TOO_LATE = Symbol('waited too long to be paid');
// A STAKE THAT WAITED LONGER THAN THIS FOR ITS TURN IS NOT STARTED (kanban #7202). The frame's POCKET_SEND_MS (60 s) counts from when the ask came, this wait, the wallet's check and the seats' answers
// all in it: after that no notes leave, well under the lobby's 90 s
const FUND_WAIT_MS = 25000;
const onItsWay = async (work, look) => {
  for (const until = Date.now() + BUSY_MS; server.money.deciding && Date.now() < until;) await within(server.money.deciding, until - Date.now()).catch(() => {});
  let reply;
  await PLACE(server.place, { mode: 'shared' }, () => {
    const no = look && look();
    if (no) { reply = no === TOO_LATE ? TOO_LATE : MOVED_UNDER; return undefined; }
    const m = server.money; m.n += 1; m.begun += 1;
    return new Promise((free) => {
      let timer = null, held = true; const from = Date.now();
      const give = () => { if (!held) return; held = false; clearTimeout(timer); m.n -= 1; free(); };
      const tick = () => { if (Date.now() - from < ASK_COUNTS_MS) { timer = setTimeout(tick, 1000); return; } console.warn(`[arena] #7202 a money ask has run ${ASK_COUNTS_MS / 1000} s: a move no longer waits for it`); give(); };
      timer = setTimeout(tick, 1000);
      reply = (async () => work())(); reply.then(give, give);
    });
  });
  return reply;   // the ask's own answer, however late: only the count and the lock were given back
};
// A MOVE HAS THE PLACE ALONE (kanban #7202): no money ask of any tab runs beside it. Waited for BUSY_MS at most; `busy` when it was not got
const movingAlone = async (work, busy) => {
  const stop = new AbortController(), t = setTimeout(() => stop.abort(), BUSY_MS); let got = false;
  try { return await PLACE(server.place, { mode: 'exclusive', signal: stop.signal }, () => { got = true; clearTimeout(t); return work(); }); }
  catch (e) { if (got || !stop.signal.aborted) throw e; return busy; } finally { clearTimeout(t); }
};
/** One call into the lock client: its answer, or the words once the client broke. */
const alive = (work) => new Promise((ok, no) => {
  if (broken.why) { no(new Error(broken.why)); return; }
  broken.calls.add(no); const end = (f) => (v) => { broken.calls.delete(no); f(v); };
  Promise.resolve().then(work).then(end(ok), (e) => { stopped(e); end(no)(broken.why ? new Error(broken.why) : e); });
});
window.addEventListener('error', (ev) => stopped(ev && ev.error));
window.addEventListener('unhandledrejection', (ev) => stopped(ev && ev.reason));

// ONLY A FEDERATION ON THE REVIEWED LIST HOLDS THE MAIN WALLET (kanban #7351), the lobby's rule for new money; a frame on this device (a devnet's) takes the one
// handed over. An unlisted one is not kept: the wallet opens where it was, or says it has no federation yet
const onThisDevice = () => /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
const mayHoldMain = (invite) => { if (onThisDevice()) return true; try { return federationIsKnown(inviteFederationId(invite)); } catch { return false; } };
// THE FEDERATION OF A PLAYER'S MAIN WALLET, KEPT FOR HIM (kanban #7202). A hand-over names the federation new money goes to, and another one from day to day; taken as it came, the wallet opened
// empty beside his sats and the payouts of earlier rounds were not collected. A wallet stays where it was opened. `next`, the one named since, is taken once nothing can leave the kept one any
// more and no round of it is open (moveOn)
const fedOf = (invite) => { try { return toHex(inviteFederationId(invite)); } catch { return null; } };
const readInvite = (k) => { const v = localStorage.getItem(k); return fedOf(v) && mayHoldMain(v) ? v : null; };
/** Under this, and with no way out by a gateway's fees, a wallet counts as empty. More than this never does, also when no gateway answers and nothing can be withdrawn just now. */
const LEFT_BEHIND_MSAT = 100_000n;
const inviteOf = (player) => localStorage.getItem(`${INVITE_KEY}.${player}`) || localStorage.getItem(INVITE_KEY);
const PLACE_SAY_MS = 7 * 86_400_000;
/** A STAY IN AN EARLIER FEDERATION for a round found there (kanban #7202): this long with nothing to take, then back to where he can play, and there again after AWAY_AGAIN_MS. */
const AWAY_STAY_MS = 30 * 60_000, AWAY_AGAIN_MS = 6 * 3_600_000;
const awayOf = (player) => { try { const a = JSON.parse(localStorage.getItem(`${INVITE_KEY}.${player}.away`)); return a && a.fed ? a : null; } catch { return null; } };
/** His rounds in another federation than `at`, found by their seats' lists and not known to be over. */
const roundsAway = (rows, at) => rows.filter((r) => toHex(r.contract.federationId) !== at && !r.nothing);
/** Gone to `fed` now; the visits before are remembered too, so two earlier federations do not send him from one to the other. */
const setAway = (player, fed) => { const a = awayOf(player), were = { ...(a && a.were), ...(a ? { [a.fed]: a.atMs } : {}) }; delete were[fed]; localStorage.setItem(`${INVITE_KEY}.${player}.away`, JSON.stringify({ fed, atMs: Date.now(), were })); };
const wasThere = (player, fed) => { const a = awayOf(player), at = a && (a.fed === fed ? a.atMs : (a.were || {})[fed]); return !!at && Date.now() - at < AWAY_AGAIN_MS; };
/** THE EARLIER FEDERATIONS WHERE SATS OF HIS WERE LEFT (kanban #7202): fed -> { invite, sat, atMs }, `sat` null where the balance was not read. No round's row takes one away, only a balance read there. */
const placesOf = (player) => { try { const p = JSON.parse(localStorage.getItem(`${INVITE_KEY}.${player}.places`)); return p && typeof p === 'object' ? p : {}; } catch { return {}; } };
const setPlace = (player, fed, place) => { const p = placesOf(player); delete p[fed]; if (place) p[fed] = { ...place, atMs: Date.now() }; localStorage.setItem(`${INVITE_KEY}.${player}.places`, JSON.stringify(p)); };
/** A round he knew of when he chose to leave 100 sat or more there: it does not take him back by itself, the tap does. A round found since does. */
const leftThere = (player) => { const p = placesOf(player); return (r) => { const x = p[toHex(r.contract.federationId)]; return !!x && Number(x.sat) * 1000 >= Number(LEFT_BEHIND_MSAT) && (x.rounds || []).includes(toHex(roundId(r.contract))); }; };
/** The invite of today's federation while the wallet's own is another one, else null: an earlier one, whoever sent it there (a look of its own, a tap, or a hand-over that names another since). */
const todaysOf = (player) => { const at = fedOf(inviteOf(player)), next = readInvite(`${INVITE_KEY}.${player}.next`); return next && fedOf(next) !== at ? next : null; };
const STILL_BACK = 'Sats of your last entry are still on their way back into your wallet. Try again in a minute';
const BACK_HOME = "Back to today's games", BUSY_MS = 15000, READ_MS = 8000;
const within = (p, ms) => { let t; return Promise.race([p, new Promise((_, no) => { t = setTimeout(() => no(new Error('no answer')), ms); })]).finally(() => clearTimeout(t)); };
let seenHere = { fed: null, msat: 0n };   // the balance last read, and where
/** The one tap beside the note: { go: 'home' | federation, label }, or null. */
function placeWay(player) {
  if (todaysOf(player)) return { go: 'home', label: BACK_HOME };
  const p = Object.entries(placesOf(player)).find(([f]) => f !== fedOf(inviteOf(player))); return p ? { go: p[0], label: 'Go to the earlier federation' } : null;
}
/** What the player reads beside his balance about the place of his sats (kanban #7202), for a week, or null. */
function placeNote(player) {
  const at = fedOf(inviteOf(player)), out = [];
  if (todaysOf(player) && seenHere.fed === at && seenHere.msat >= LEFT_BEHIND_MSAT) return `These ${seenHere.msat / 1000n} sat lie in an earlier federation. Withdraw them, or tap "${BACK_HOME}": they stay yours and are kept noted here`;
  for (const [f, p] of Object.entries(placesOf(player))) if (f !== at) out.push(p.sat === null ? 'Your balance in an earlier federation was not read. Your wallet looks there again by itself' : p.sat === 0 && (p.rounds || []).length ? 'A round of yours was open in an earlier federation when you left. What it owes you lands there' : `${p.sat} sat wait in an earlier federation${p.sat * 1000 >= Number(LEFT_BEHIND_MSAT) && (p.rounds || []).length ? ', and what is still owed to you from your rounds there' : ''}`);
  const more = placeNoteOld(player); if (more) out.push(more);
  return out.length ? out.join('. ') : null;
}
function placeNoteOld(player) {
  const own = `${INVITE_KEY}.${player}`, now = Date.now(); let left = null; try { left = JSON.parse(localStorage.getItem(`${own}.left`)); } catch { left = null; }
  if (left && Number(left.sat) > 0 && now - Number(left.atMs) < PLACE_SAY_MS) return `Your wallet moved to another federation. ${Number(left.sat)} sat stayed behind in the old one: too few to pay the fee for taking them along`;
  const far = roundsAway(frameDues({ storage: localStorage, player }).rows(), fedOf(inviteOf(player))).filter((r) => !leftThere(player)(r));
  if (far.length) { const sat = far.reduce((t, r) => t + BigInt(r.contract.stakeMsat || 0n), 0n) / 1000n;
    return `${far.length === 1 ? 'A round' : `${far.length} rounds`} of yours, entered with ${sat} sat, ${far.length === 1 ? 'is' : 'are'} in another federation. What is owed to you there is kept for you. Your wallet goes there by itself to collect it once it is empty here: withdraw or play your sats first`; }
  if (now - (Number(localStorage.getItem(`${own}.elsewhere`)) || 0) < PLACE_SAY_MS) return 'This browser is new to your wallet. Your rounds of the last 7 days are looked for by themselves. If sats are missing here, they may be in another federation: they are safe there, and a browser that has opened this wallet before still shows them';
  return null;
}
function settleFederation(player, seedHex, named, before) {
  const own = `${INVITE_KEY}.${player}`, good = (i) => (typeof i === 'string' && /^fed1[0-9a-z]{20,}$/.test(i) && fedOf(i) && mayHoldMain(i) ? i : null), to = good(named), shared = readInvite(INVITE_KEY);
  // his own row; else the one of a page before this rule, where a wallet of this phrase was opened; else where the login page knows he was before; else the one named
  let kept = readInvite(own) || (shared && phraseWalletEntries(localStorage, seedHex, fedOf(shared)) > 0 ? shared : null) || good(before) || to || shared;
  if (!kept) return;
  if (to && fedOf(to) === fedOf(kept)) kept = to;   // the same federation, named with the guardians of today
  localStorage.setItem(own, kept); localStorage.setItem(INVITE_KEY, kept);
  if (to && fedOf(to) !== fedOf(kept)) localStorage.setItem(`${own}.next`, to); else localStorage.removeItem(`${own}.next`);
}
// THE MAIN WALLET: opened lazily from the seed in the federation the login page read (the lock client from this same trusted directory). The
// frame's storage is its own per node (partitioned), so its first open of a seed in each is a recovery from the federation, never a fresh
// join that would read 0 sat (kanban #4903's rule, here per partition).
// AN INVOICE THAT CAN STILL BE PAID (kanban #5414): its claim is an operation of the wallet's store, which a read-back empties. Ten minutes past its expiry it holds nothing up
const DEPOSIT_CLAIM_MS = 600000, DEPOSIT_WORD_MS = 20000;
const payableUntil = (d) => { let until = Number(d.atMs || 0) + 3600000; try { const i = decodeBolt11(d.invoice); until = (i.timestamp + i.expirySecs) * 1000; } catch { /* no invoice kept: an hour, as they are made */ } return until; };
const RECHECK_KEY = 'arena.wallet.recheck.', RECHECK_AGAIN_MS = 600000;
const ROUTES = typeof location !== 'undefined' && typeof fetch === 'function' ? frameRoutes({ scope: globalThis, href: location.href, storage: (() => { try { return localStorage; } catch { return null; } })(), fetch: (...a) => fetch(...a), setTimeout }) : null;   // kanban #8110
// WHAT CAME IN OVER THE WIRE (kanban #6019): the lock client reads the federation over WebSockets, which the browser's own timings do not count
const WIRE = { bytes: 0 };
if (typeof globalThis.WebSocket === 'function') globalThis.WebSocket = class extends globalThis.WebSocket {
  constructor(...a) { super(...a); this.addEventListener('message', (e) => { const d = e.data; WIRE.bytes += d ? Number(d.byteLength ?? d.size ?? d.length) || 0 : 0; }); }
};
// ONE LOCK CLIENT FOR THE FRAME'S LIFE (kanban #6823): its default() looks whether it runs only before it loads, so two callers at once started it twice, and the second start took the
// first one's memory from under the open wallet ("memory access out of bounds", the balance gone). One promise for every caller; a load that failed is tried again by the next
let lockLoading = null;
const lockClient = () => { if (!lockLoading) lockLoading = (async () => { if (ROUTES) await ROUTES.ready(); const lock = await import(new URL('blwp_lock_client.js', location.href).href); if (typeof lock.default === 'function') await lock.default(); return lock; })().catch((e) => { lockLoading = null; throw e; }); return lockLoading; };
useRestorePoints(restorePoints({ curve: pageCurve }));   // kanban #6019
const MARKS = usedMarks({ curve: pageCurve }), RUNS = pocketWord({ curve: pageCurve }), BORN_LATE_MS = 600000;
const PLAIN_KEY = 'arena.wallet.plain.';   // + player: '1' this copy was opened as new, never read back; 'look' something of it was taken elsewhere: read back at the next quiet moment
// THE OPENS AS NEW UNDER WAY IN THIS DOCUMENT (kanban #8110), by wallet and federation: the frame may start twice for one wallet, and the second start would take what the first is just
// writing for a doubt and read everything back. It waits until that open has ended, well or badly, and judges then
const OPENING_NEW = new Map();
// The same opens until the relay's word is noted (`seen`, which follows the open). A second start asked the relay before that note was there: it waits for it and asks again
const NOTED_NEW = new Map();
function mainWalletOf(seedHex, player, invite, made = null) {   // `invite`: of the one federation this wallet is in for as long as this page runs it
  let opened = null, deposits = null, rechecking = null, recheckedMs = 0, healing = null, quietAt = 0, held = { feds: [], atMs: 0 };   // `held`: where the lobby says its own wallet still has sats of a pocket
  const doubt = () => { try { return localStorage.getItem(RECHECK_KEY + player) === '1'; } catch { return false; } };
  const where = () => {
    if (!invite) throw new Error('no federation to open the wallet in yet');
    const federationId = inviteFederationId(invite);
    if (!federationId) throw new Error('the federation handed over does not read');
    if (!mayHoldMain(invite)) throw new Error('the federation handed over is not on this wallet\'s list');
    return { invite, federationId };
  };
  // THE FIRST OPEN HERE READS THE FEDERATION'S HISTORY, except a wallet made just now (kanban #6019), whose history is empty: true when it may be opened as new. Asked again right before
  // the open: time that passed meanwhile, a mark of an earlier open or anything kept of it is a doubt
  const mark = `arena.frame.opened.${seedHex.slice(0, 16)}`;
  const nothingKept = () => !(phraseWalletEntries(localStorage, seedHex, toHex(where().federationId)) > 0);
  const asNew = () => !localStorage.getItem(mark) && madeJustNow(made) && nothingKept();
  let decided = false, asNewNow = false; const place = `${seedHex} ${fedOf(invite)}`;   // decided: the open under way has chosen: what it writes meanwhile is no doubt; asNewNow: it is the one in OPENING_NEW
  const toRecover = () => {
    if (OPENING_NEW.has(place) || asNew()) return true;
    if (!localStorage.getItem(mark) || nothingKept()) { markSeedRecover(localStorage, seedHex); localStorage.setItem(mark, '1'); }
    return false;
  };
  const plain = () => { try { return localStorage.getItem(PLAIN_KEY + player); } catch { return null; } };
  const openNow = () => {
    if (!opened) opened = (async () => {
      if (hooks.openWallet) { tellHow(localStorage.getItem(mark) ? 'again' : 'full'); return hooks.openWallet(fromHex(seedHex)); }   // a test page's own wallet (test entry only, kanban #5094)
      const lock = await lockClient(), w = where();
      for (let other; (other = OPENING_NEW.get(place));) await other.catch(() => { /* judged afresh below */ });
      const isNew = toRecover(); decided = true; if (isNew) { asNewNow = true; OPENING_NEW.set(place, opened); }
      const t = Date.now(), b = WIRE.bytes, full = !isNew && !!walletRestoring(localStorage, fromHex(seedHex), w.federationId); tellHow(isNew ? 'new' : full ? 'full' : 'again');
      if (full) await leave().catch(() => { /* told when it has ended */ });
      const c = await openPlayerWallet({ ...w, seed: fromHex(seedHex), LockClient: lock.LockClient, storage: localStorage });
      if (isNew) {
        localStorage.setItem(mark, '1'); localStorage.setItem(PLAIN_KEY + player, '1');   // only once it is open: cut short before, the next open is in doubt and reads in full
        // the next place this wallet opens at reads from here on, not the whole history (kanban #6019). Beside the open, which nobody waits for longer
        Promise.resolve().then(async () => { const g = JSON.parse(await c.guardians()), n = await readBorn({ invite: w.invite, nominal: Number(g.guardians), threshold: Number(g.threshold) }, { WebSocketCtor: globalThis.WebSocket });
          // the history went on meanwhile (a device that slept in between): some of what lies before the count may be this wallet's
          const kept = n !== null && Date.now() - t < BORN_LATE_MS && await keepFirstPoint(localStorage, fromHex(seedHex), w.federationId, n); console.log(`[arena] #6019 a new wallet's first point: ${kept ? `item ${n}` : 'none, its next place reads everything'}`); }).catch(() => { /* none: as before */ });
      }
      console.log(`[arena] #6019 the main wallet ${isNew ? 'opened as new' : full ? 'read back in full' : 'opened again'}: ${((Date.now() - t) / 1000).toFixed(1)} s, ${Math.round((WIRE.bytes - b) / 1024)} KB from the federation, ${((Date.now() - t0) / 1000).toFixed(1)} s after the frame's start`);
      readAgainDue(localStorage, fromHex(seedHex), w.federationId).then((due) => { if (due) recheck(IDLE.get(player)); }).catch(() => {});   // kanban #6019: read in full on another device since
      resumeDeposits({ client: c, storage: localStorage, federationId: w.federationId }).catch(() => {});   // paid before a reload: its history row, and its record gone once it is claimed
      return c;
    })().catch((e) => { opened = null; decided = false; throw e; }).finally(() => { if (asNewNow) { asNewNow = false; OPENING_NEW.delete(place); } });
    return opened;
  };
  const open = () => alive(openNow);
  // ANOTHER COPY OF THIS WALLET WAS USED SINCE (kanban #7593, #5414: "My wallet", opened a second time after a win at a node, went on saying the old balance). Each place keeps a copy; the one
  // that changes something leaves its name at the relay (wallet-point.js usedMarks). At its open a copy looks: another's name it has not read on from yet, none where it never looked, or a relay
  // that does not answer - and it is read on from the wallet's last point before its number is said (recheck). Reading issues the notes anew, so that is a use as well
  const about = () => { const f = where().federationId; return { secret: walletSecretFor(fromHex(seedHex), f), federation: toHex(f) }; }, rowAt = (n) => `arena.wallet.${n}.${player}.${fedOf(invite).slice(0, 16)}`;
  const copyId = () => { let c = localStorage.getItem(rowAt('copy')); if (!/^[0-9a-f]{32}$/.test(String(c))) { c = toHex(crypto.getRandomValues(new Uint8Array(16))); localStorage.setItem(rowAt('copy'), c); } return c; };
  let marking = null, markAgain = false, behind = false, found = null;
  const row = (n) => { try { return localStorage.getItem(rowAt(n)); } catch { return null; } }, setRow = (n, v) => { try { if (v === null) localStorage.removeItem(rowAt(n)); else localStorage.setItem(rowAt(n), v); } catch { /* this visit only */ } };
  // ANOTHER COPY'S NAME IS NOT WRITTEN OVER UNREAD (`unread`, kept until this copy has been read on): this one, still open, was used after the other, and its own name lay over what it had missed.
  const used = () => {
    setRow('untold', '1');
    if (marking) { markAgain = true; return; }
    marking = (async () => { do { markAgain = false; const r = await MARKS.save({ ...about(), copy: copyId(), over: (m) => { if (keyOf(m) !== row('seen')) { setRow('unread', keyOf(m)); behind = true; } } });
      if (r && !markAgain) setRow('untold', null); } while (markAgain); })().catch(() => { /* told at the next use or open */ }).finally(() => { marking = null; });
  };
  const keyOf = (m) => (m ? `${m.copy}:${m.at}` : 'none'), lookUsed = async () => { const got = await MARKS.load(about()); return { ...got, key: keyOf(got.mark), others: !!got.mark && got.mark.copy !== copyId(), other: !got.heard || row('unread') !== null || (got.mark ? got.mark.copy !== copyId() : true) && row('seen') !== keyOf(got.mark) }; };
  // ITS OWN NAME BEFORE IT READS: the other copy's next use finds it there and leaves a new one, also one made while this read runs. The name written over stays `unread` until the read has ended
  let due = null, deaf = false; const leave = async () => { if (!deaf) { used(); await marking; } deaf = false; due = row('unread'); };
  const readOn = () => { if (found) setRow('seen', found); const left = row('unread'); if (left !== null && (left === due || left === found)) setRow('unread', null); behind = row('unread') !== null; used(); };
  // once for each page: before it is through no balance is said and no stake is paid. The name is asked for before a read begins, so a use during it is not missed
  let looked = null, tellHow; const howP = new Promise((ok) => { tellHow = ok; });   // 'new', 'full' (read back whole at this open) or 'again'
  const checked = () => { if (!looked) looked = (async () => {
    const asking = lookUsed(), opening = openNow(), how = await Promise.race([howP, opening.then(() => howP)]);
    if (how !== 'again') {   // up to date from here on
      const noted = opening.then(async () => { const l = await asking; found = l.heard ? l.key : null; readOn(); }).catch(() => { /* opened again later */ });
      if (how === 'new') { NOTED_NEW.set(place, noted); noted.finally(() => { if (NOTED_NEW.get(place) === noted) NOTED_NEW.delete(place); }); }
      return;
    }
    // (the wait is short: the open has ended when 'again' is reached after it, and each relay read ends by itself, wallet-point.js POINT_READ_MS)
    const first = NOTED_NEW.get(place), l = first ? await first.then(lookUsed) : await asking; found = l.heard ? l.key : null; deaf = !l.heard;
    // (a name it could not leave after its last read: the other copy never heard that it was read, and may have been used since without a word)
    if (l.other || (l.others && row('untold') !== null)) { console.log(`[arena] #7593 the main wallet is read on: ${l.heard ? 'another copy of it was used since' : 'the relay does not say whether another copy was used'}`); recheck(IDLE.get(player)); }
    else if (row('untold') !== null) used();
  })().catch(() => { looked = null; /* no federation yet, or it did not open: with the next ask */ }); return looked; };
  // while the page stays open it is only said: two open pages would else read behind each other for ever
  const lookAgain = async () => { if (!looked || rechecking || doubt()) return; const l = await lookUsed(); if (!l.heard) return; behind = l.other && !!l.mark; if (row('untold') !== null) used(); };
  // THIS COPY OF THE WALLET READ BACK FROM THE FEDERATION (kanban #5414: notes of it were already spent, at another node); marked until it is done, also over a reload; at most every
  // ten minutes, whatever a page asks. Nothing is funded meanwhile (restoring), and none is out unconfirmed (`idle`): the recovery would find those notes a second time
  const invoices = () => { try { return pendingDeposits(localStorage, where().federationId).filter((d) => !d.phrase16 || d.phrase16 === seedHex.slice(0, 16)); } catch { return []; /* no federation yet */ } };
  const invoiceOpen = () => invoices().some((d) => Date.now() < payableUntil(d) + DEPOSIT_CLAIM_MS);
  // EVERY INVOICE'S LAST WORD BEFORE THE STORE IS EMPTIED (kanban #5414: one paid just before the tab closed was never claimed, its player back after it had run out). Its clock does not
  // say whether it was paid, the wallet does: claimed, expired or failed drops its record; no word in time, and the read-back is put off. One this store does not know has nothing to lose
  let putOff = false, waits = null;   // put off: `waits` says why, in a player's words
  const settled = async (c) => {
    const word = async (d) => {
      let t; const late = new Promise((ok) => { t = setTimeout(() => ok(null), DEPOSIT_WORD_MS); });
      try { const w = await Promise.race([c.awaitReceive(d.operation), late]); if (w) depositEnded(localStorage, where().federationId, d.operation, w, { invoice: d.invoice, amountMsat: BigInt(d.msat || 0), ...(d.row ? { row: d.row } : {}) }); return !!w; }
      catch (e) { return /operation not found/i.test(String((e && e.message) || e)); } finally { clearTimeout(t); }
    };
    return (await Promise.all(invoices().map(word))).every(Boolean);
  };
  const recheck = (idle = () => true) => {
    try { localStorage.setItem(RECHECK_KEY + player, '1'); } catch { /* this visit only */ }
    if (rechecking || invoiceOpen() || !idle() || Date.now() - recheckedMs < RECHECK_AGAIN_MS) return;
    recheckedMs = Date.now();
    rechecking = LOCK(`arena-wallet-recheck-${player}`, async () => {   // one tab at a time over the one store; the next finds it done
      if (!doubt()) return; const c = await open();
      waits = null; putOff = !(await settled(c)); if (putOff) { waits = 'the federation says nothing of an invoice yet'; console.log('[arena] #5414 the main wallet is not read back yet: the federation says nothing of an invoice'); return; }
      // kanban #6019: not while a payment of it is under way or a call of it runs; the mark stays, and it is asked for again. (An open round holds nothing up: its payout is not in this store)
      await leave();
      try { if (typeof c.recoverAfresh === 'function') await alive(() => c.recoverAfresh({ idle, invoices: false, rounds: false })); } catch (e) { if (e && e.waits) { putOff = true; waits = e.waits; console.log(`[arena] #6019 the main wallet is not read back yet: ${waits}`); } throw e; }
      localStorage.removeItem(RECHECK_KEY + player); localStorage.removeItem(PLAIN_KEY + player); readOn(); })
      .catch(() => { /* again on a later pass */ }).finally(() => { rechecking = null; });
  };
  // A WALLET JOINED EMPTY BEFORE #6780 IS READ BACK (kanban #6824; page-lock.js healWallet): asked by the frame's own look over its rounds, once a day at most, while the
  // lobby says it is quiet (no game open, nothing tapped for some minutes; said with every look at the balance). The invoices are this frame's to see to (`settled`): a record that never ends
  // holds nothing up
  const of = () => [localStorage, fromHex(seedHex), where().federationId], quiet = () => (IDLE.get(player) || (() => true))() && !doubt() && !rechecking && !invoiceOpen() && Date.now() - quietAt < 45000;
  const heal = () => {
    const idle = quiet;
    let due = false; try { due = !healing && idle() && healDue(...of(), { invoices: false }); } catch { /* no federation yet */ } if (!due) return;
    healing = LOCK(`arena-wallet-recheck-${player}`, async () => { const c = await open(); if (!(await settled(c))) return; const [storage, seed, federationId] = of(); await alive(() => healWallet(c, { storage, seed, federationId, idle, invoices: false })); })
      .catch((e) => { console.log(`[arena] #6824 the wallet is not read back now: ${(e && e.message) || e}`);
        // it had begun, and the store is empty: from here on it is owed like any other read-back, and asked for again (kanban #6019)
        try { if (walletRestoring(...of())) localStorage.setItem(RECHECK_KEY + player, '1'); } catch { /* the next open goes on with it */ } }).finally(() => { healing = null; });
  };
  return {
    open, ready: open, madeHere: () => plain() !== null || madeJustNow(made), heal, sayQuiet: (yes) => { quietAt = yes ? Date.now() : 0; }, checked, lookAgain, note: () => { try {
      if (doubt() || behind) return doubt() ? `Your wallet was used at another place: this number may not be right yet. It is read again ${invoiceOpen() ? 'once your open invoice is paid or has run out' : putOff && waits ? `when ${waits === 'something is going on' ? 'nothing else is going on' : `this is through: ${waits}`}` : 'in a moment'}` : 'Your wallet was just used at another place: this number may not be right. It is read again when you open this page the next time';
      const said = placeNote(player); if (said) return said;
      return healNote(...of(), { invoices: false, idle: quiet() }); } catch { return null; /* no federation yet */ } }, recheck: () => recheck(IDLE.get(player)), doubt,
    // THE PLAYER ASKS FOR A FULL READ (kanban #6019): { ok } once it is through, else why not yet - asked for it stays, and the next quiet moment does it
    readAll: async () => {
      if (rechecking || healing) return { ok: false, why: 'your wallet is being read back already' };
      askFullRead(localStorage, fromHex(seedHex), where().federationId); recheckedMs = 0;
      putOff = false; waits = null; recheck(IDLE.get(player)); if (rechecking) await rechecking; else if (!invoiceOpen()) { putOff = true; waits = 'something is going on'; }
      return doubt() ? { ok: false, why: invoiceOpen() ? 'you have an open invoice: it is read once that is paid or has run out' : putOff && waits ? `${waits === 'something is going on' ? 'your wallet is busy, for example with a withdrawal' : waits}. Try again when that is through` : 'it was not read to the end: it goes on when you open this page again' } : { ok: true };
    },
    federation: () => fedOf(invite), invoiceOpen, lobbyHolds: (feds) => { held = { feds: feds.map((f) => f.toLowerCase()), atMs: Date.now() }; }, heldByLobby: () => Date.now() - held.atMs < 120000 && held.feds.includes(fedOf(invite)),
    // `few`: what lies there under the threshold is not asked about (he leaves by his own tap, and it is noted with its number): only whether more is still coming
    spent: (few) => alive(async () => { const c = await openNow(); return BigInt(await c.balanceMsat()) < LEFT_BEHIND_MSAT && (few || BigInt(await c.withdrawableMsat()) <= 0n) && !(JSON.parse(await c.issuingDetail()) || []).length && !walletBusy(localStorage, fromHex(seedHex), where().federationId); }),
    takenElsewhere: () => { if (plain() === '1') localStorage.setItem(PLAIN_KEY + player, 'look'); }, lookDue: () => plain() === 'look',
    // kanban #5414: the words for a player whose wallet is still being read back from the federation here (its open started if none runs), or null
    restoring: () => {
      let r = null; if (doubt()) recheck(IDLE.get(player));
      // while the read-back only waits for an open invoice, paid play goes on (kanban #5414: it stood shut for up to 70 minutes with nothing running). A note spent elsewhere is no stake
      // then either: the federation refuses it, the lobby stakes nothing, and the read-back finds the good notes handed out beside it
      // (nor while it is put off: tried again every ten minutes, twenty seconds each)
      if (healing) return restoringWords({ heal: true });
      if (rechecking || (doubt() && !invoiceOpen() && !putOff)) return restoringWords(null);
      try { if (!decided) toRecover(); r = walletRestoring(localStorage, fromHex(seedHex), where().federationId); } catch { return null; }
      if (r) open().catch(() => {});
      return r ? restoringWords(r) : null;
    },
    // WHILE A READ-BACK IS DUE NO SECOND INVOICE IS MADE (its wait would have no end): { invoice, msat } the open one, to be shown again, or { minutes } until a new one can be made; null: make one
    openInvoice: (msat) => {
      if (!doubt() || putOff) return null;
      const open = invoices().filter((d) => typeof d.invoice === 'string' && Date.now() < payableUntil(d)), d = open.find((x) => String(x.msat) === String(msat)) || open[open.length - 1];
      return d ? { invoice: d.invoice, msat: String(d.msat) } : { minutes: Math.max(1, Math.ceil((Math.max(0, ...invoices().map(payableUntil)) + DEPOSIT_CLAIM_MS - Date.now()) / 60000)) };
    },
    sentEcash: (intent) => alive(async () => (await openNow()).sentEcash(intent)),
    // (a deposit, a payout or a withdrawal changes the number: that is a use as well, also when the page was closed before it was asked)
    used,
    balanceMsat: () => alive(async () => { const b = String(await (await openNow()).balanceMsat()); seenHere = { fed: fedOf(invite), msat: BigInt(b) }; const last = row('last'); if (last !== b) setRow('last', b); if (last !== null && last !== b) used(); return b; }),
    sendEcash: (m, intent) => alive(async () => { const c = await openNow(); used(); return c.sendEcash(m, intent || `pocket-${Date.now()}`); }),
    receiveEcash: (e) => alive(async () => { const c = await openNow(), r = await c.receiveEcash(e); used(); return r; }),
    // a deposit into the main wallet: the same offer the lobby made before (gateways, failover, the claim kept across a reload)
    depositInvoice: (msat) => alive(async () => {
      await openNow();
      if (!deposits) { const lock = await lockClient(); deposits = await walletDepositOffer({ ...where(), seed: fromHex(seedHex), LockClient: lock.LockClient, storage: localStorage }); }
      const d = await deposits.invoice(msat);
      return { invoice: d.invoice, amountMsat: String(d.amountMsat) };
    }),
  };
}

/** THE ROUNDS THIS FRAME PAYS FOR: the network the pocket runs on (regtest is anyone's to mine, kanban #4527: only where this page itself is local), its
 *  bond floor, and the federation the main wallet is in. -> why not, or null */
function roundRefused(c, invite) {
  const network = toHex(c.networkId) === toHex(NETWORK_ID_TESTNET4) ? 'testnet4'
    : toHex(c.networkId) === toHex(NETWORK_ID_REGTEST) && /^(localhost|127\.0\.0\.1)$/.test(new URL(location.href).hostname) ? 'regtest' : null;
  if (!network) return 'that round is not on this wallet\'s network';
  const floor = bondMinDefaultSats(network);
  if (![c.bondMinSats, ...(c.rules ? [c.rules.bondMinGameVerifySats, c.rules.bondMinSettlementSats] : [])].every((b) => b >= floor)) return `that round counts bonds under ${floor} sat`;
  let mine = null; try { mine = inviteFederationId(invite); } catch { mine = null; }   // none yet: the wallet does not open either
  if (mine && toHex(mine) !== toHex(c.federationId)) return 'that round is in another federation than your wallet';
  return null;
}
// NO PAYMENT FROM THE PLAYER'S WALLET CONNECTION AT THE NODE PAGE'S WORD (kanban #6152, #6142): a pocket leaves whole, as notes, so its ticket has no room
// for an invoice beside it - a page took the pocket and had NWC pay its amount again, once per return and fund. No lobby asks `pay`; the connection is
// kept with the login only, and the server gets none (it refuses the ask)
// THE CHAIN'S RECENT PACE, as this browser saw the federation's block count grow (kanban #6892): seconds a block over the last hours, ten minutes until six blocks were seen
const PACE_KEY = 'arena.wallet.pace', PACE_KEEP_MS = 2 * 86_400_000;
function blockSecs(block, nowMs = Date.now()) {
  let was = null; try { was = JSON.parse(localStorage.getItem(PACE_KEY)); } catch { was = null; }
  const good = was && Number.isInteger(was.block) && was.block <= block && was.atMs <= nowMs && nowMs - was.atMs < PACE_KEEP_MS;
  if (!good) { try { localStorage.setItem(PACE_KEY, JSON.stringify({ block, atMs: nowMs })); } catch { /* ten minutes then */ } }
  return good && block - was.block >= 6 ? Math.max(1, Math.round((nowMs - was.atMs) / 1000 / (block - was.block))) : 600;
}
const IDLE = new Map();   // player -> () => no notes of his are out unconfirmed
let collecting = null;   // the running look over them, and its timer
let server = null, keepWhy = null, sealed = null, login = null;
let mine = null;   // { player, seedHex, pockets, save }: the account the frame runs now; its pockets outlive a refresh() and a reload (kanban #5087)
function start({ seedHex, nwc, nodes, federation, before = null, elsewhere = false, made = null }, how) {
  const seed = fromHex(seedHex), secret = identitySecretFor(seed);
  const identity = { pubkey: pageCurve.pointX(secret), sign: (d) => pageCurve.signSchnorr(d, secret) }, player = toHex(identity.pubkey).slice(0, 16);
  // this browser does not know in which federation the wallet's sats are (kanban #7202): said beside the number until he was asked or a week has passed
  try { if (elsewhere && !readInvite(`${INVITE_KEY}.${player}`)) localStorage.setItem(`${INVITE_KEY}.${player}.elsewhere`, String(Date.now())); } catch { /* not said */ }
  try { settleFederation(player, seedHex, federation, before); } catch { /* no room: this visit opens where it was */ }
  const invite = inviteOf(player);   // read once: another tab may move the wallet on, and this one goes on with the federation it has open
  if (!mine || mine.seedHex !== seedHex) {
    mineBy = how;
    const store = storeOf(toHex(identity.pubkey).slice(0, 16)); let pockets; try { pockets = loadPockets(store, Date.now(), pocketLedger(store)); } catch { pockets = new Map(); }
    mine = { seedHex, store, pockets, save: () => { try { savePockets(store, pockets); } catch { /* this visit only */ } } };
  }
  const own = mine, endpoints = (nodes || []).map((n) => n.endpoint).filter(Boolean);
  // the game's signed manifest is held here before anything is drawn (kanban #7935)
  const holdGameOf = (c, ridHex) => holdRoundGame({ gameId: c.gameId, roundHex: ridHex, nodes: endpoints });
  const committeeOf = async (c, ridHex) => {
    if (hooks.committeeOf) return hooks.committeeOf(c, ridHex);   // a test page's own committee, no chain (test entry only, kanban #5094)
    // the network, the bond floor and the federation are the page's word too, until held against this frame's own (kanban #6157, second review)
    const off = roundRefused(c, invite); if (off) return { ok: false, why: off };
    await holdGameOf(c, ridHex);
    const got = await clientCommittee(ridHex, c, endpoints, { curve: pageCurve });
    if (!got || !got.ok) return { ok: false, why: (got && got.why) || 'no committee' };
    // THE SEATS AND THE THRESHOLD ARE THIS FRAME'S OWN DRAW (kanban #6157, a22-s00-collusion-pocket-6): `nodes` and what the page says of them are the
    // page's word - a made-up round naming one colluding seat took the whole wallet on its signature. The seats of a checked seating, else
    // everyone drawn (reserves too: which of them sit is not known yet), and the slots' own threshold
    let need; try { need = pocketNeedOf(c); } catch (e) { return { ok: false, why: e.message }; }
    const seated = !!(got.seating && got.seating.settlement && Array.isArray(got.seating.settlement.seated)), sat = seated ? got.committees.settlement : got.drawn.settlement;
    const entries = got.checkedCensus.entries || [], advert = new Map(entries.map((e) => [toHex(e.pubkey), e.advert && (e.advert.endpoint || (e.advert.endpoints || [])[0])]));
    const seats = [...new Set((sat || []).map(toHex))].filter((k) => advert.get(k)).map((k) => ({ pubkey: k, endpoint: String(advert.get(k)).replace(/^ws/, 'http') }));
    // the most one pocket may hold: the hoster's bond in the round's census, as every honest seat counts it (pocket-door.js)
    const mostMsat = (hoster) => entries.reduce((a, e) => (toHex(e.pubkey) === hoster ? a + BigInt(e.bondSats || 0n) : a), 0n) * 1000n;
    return seats.length >= need ? { ok: true, seats, need, seated, mostMsat } : { ok: false, why: `only ${seats.length} of the round's drawn seats can be asked, ${need} must sign` };
  };
  // FRAME-SIGNED ENTRIES (kanban #4895, protocol 42): the entry's round key is made HERE from the seed, as join.js playerFor makes it - so
  // the round's payout, its stake back and its refund go to a key only this frame holds, and it collects them into the main wallet
  const keys = {
    roundKey: (rid, order) => { const sk = playerSecretFor(seed, rid, order); return { pubkey: pageCurve.pointX(sk), sign: (d) => pageCurve.signSchnorr(d, sk) }; },
    claimKey: (hoster) => ({ pubkey: pageCurve.pointX(pocketClaimSecret(seed, hoster)) }),
    sessionSecret: (hoster, rid, index, draw) => pocketSessionSecret(seed, hoster, rid, index, draw),   // kanban #6120
    consent: (rid, entryKey) => ({ identityPubkey: identity.pubkey, identitySig: pageCurve.signSchnorr(matchProofId({ roundId: rid, entryId: entryKey, identityKey: identity.pubkey }), secret) }),
  };
  // WHAT A ROUND OWES THIS FRAME'S ROUND KEY: looked at the round's seats (this frame's verified nodes, never the node page's word) and
  // collected into the main wallet - the same look and collect the lobby runs for its own keys
  const sent = frameSent({ storage: localStorage, player }); IDLE.set(player, () => !sent.ids().length);
  const main = mainWalletOf(seedHex, player, invite, made), dues = frameDues({ storage: localStorage, player: toHex(identity.pubkey) });   // dues: the rounds this frame still has to collect
  const collectNow = async ({ contract, roundId, order, over = false }) => {
    const lock = await lockClient();
    if (!invite) throw new Error('no federation to collect into yet');
    // looked at through the main wallet: only the federation says whether a lock's time is over (its refund) and whether anything is left - and only the round's own
    if (toHex(inviteFederationId(invite) || new Uint8Array(0)) !== toHex(contract.federationId)) throw new Error('that round is in another federation than the main wallet');
    const round = { ...contract, id: roundId };
    const look = await lookOwed({ round, roundId, seed, curve: pageCurve, nodes: endpoints, storage: localStorage, order, LockClient: lock.LockClient, client: await main.open(),
      joining: !over && Date.now() < locksTakenUntilMs(round) });   // the lobby's join cannot be seen from this origin: it says when it is over (kanban #7819)
    // paid out to this very key, and not by this frame: the wallet is used at another place too. One opened as new has never been read back - now it is, once nothing is open (kanban #6019)
    if (look.payout.state === 'gone') main.takenElsewhere();
    const got = await collectIntoPlayerWallet({ look, round, roundId, invite, seed, curve: pageCurve, LockClient: lock.LockClient, storage: localStorage, nodes: endpoints, order });
    if (got.got && [got.got.payout, got.got.stake, got.got.refund].some((x) => x && x.ok)) main.used();   // the player's other copies hear of it now: nobody may ask for the balance before this tab is closed
    // what this round paid this key, whoever asked first (kanban #6823: the frame's own minute pass had it, and a lobby asking after that read "nothing"). A payout that is gone went to this
    // very key; a stake that is gone may have gone to the pool, so only one this frame took itself is named. `open`: whether there is a payout is not decided yet
    const took = (x, how) => (['owed', 'collected'].includes(x.state) && (how === undefined || (x.how === 'refund') === how) ? BigInt(x.msat || 0n) : 0n);
    const paid = { payoutMsat: String(look.payout.state === 'gone' ? BigInt(look.payout.msat || 0n) : took(look.payout)), stakeMsat: String(took(look.stake, false)), refundMsat: String(took(look.stake, true)),
      ...(look.stake.lostBeside ? { besideMsat: String(look.stake.msat) } : {}) };   // lost, and another stake beside it: the round is not over here until that one is back (kanban #7814)
    // the settlement names no payout of this key and took the stake of the lock kept here
    // GONE, AND NOT BY THIS BROWSER: his other device was first (kanban #6892). Said as that, never as won here and never as lost
    const pub = keys.roundKey(roundId, order).pubkey, ridHex = toHex(roundId), here = (what) => (what === 'payout' ? [got.got && got.got.payout] : [got.got && got.got.stake, got.got && got.got.refund]).some((x) => x && x.ok) || collectedHere(localStorage, contract.federationId, ridHex, what);
    const stakeGone = look.stake.state === 'gone' && BigInt(look.stake.msat || 0n) > 0n;
    let elsewhere = look.payout.state === 'gone' && !here('payout') ? { what: 'payout', msat: String(look.payout.msat) } : null, handed = false;
    if (stakeGone && look.stake.how !== 'refund' && look.payout.state === 'none') { try { handed = await stakeWasReturned({ roundId, playerPubkey: pub, nodes: endpoints, curve: pageCurve, LockClient: lock.LockClient }); } catch { handed = false; } }
    // (gone with no settlement known and its expiry past: only its owner could take it)
    if (stakeGone && !look.settled && look.payout.state !== 'none') { try { handed = await lockExpired({ client: await main.open(), kept: savedLock(localStorage, { roundId, playerPubkey: pub }), roundId, playerPubkey: pub, nodes: endpoints }); } catch { handed = false; } }
    if (!elsewhere && stakeGone && handed && !here('stake')) elsewhere = { what: 'stake', msat: String(look.stake.msat) };
    const lost = !handed && look.final && look.payout.state === 'none' && (look.stake.state === 'lost' || (look.stake.state === 'gone' && look.stake.how !== 'refund')) && !!savedLock(localStorage, { roundId, playerPubkey: pub });
    // (a stake back by its own expiry ends the round: no payout comes after that)
    // NOT SETTLED, ITS LOCK STILL HELD: it comes back by itself at the lock's expiry - the lobby says when (kanban #6892). A silent federation says nothing here, and the collect stands
    // (whatever its amount: with no seat saying where the lock is there is none to name, and the stake is as open as before)
    const stakeOpen = ['waiting', 'owed'].includes(look.stake.state) && !(got.got && [got.got.stake, got.got.refund].some((x) => x && x.ok));
    let back = null; if ((!look.settled || stakeOpen) && !got.collected) try { const c = await main.open(), kept = savedLock(localStorage, { roundId, playerPubkey: pub }); back = kept ? await lockBackOf(c, kept) : look.stake.msat ? await namedLockBackOf(c, { roundId, playerPubkey: pub, nodes: endpoints, LockClient: lock.LockClient }) : null; } catch { back = null; }
    if (back) back = { msat: String(back.msat), block: back.block, now: back.now, blockSecs: blockSecs(back.now) };
    if (elsewhere && elsewhere.what === 'payout') paid.payoutMsat = '0';   // nothing of it came here
    // THE PAYOUT IS IN THIS WALLET, not only owed to it (kanban #7436): `paid` counts both, and the lobby says a win before every lock is back only on this word. A history
    // row is the round's, not the order's, and stands as soon as a payout was owed: it counts only for a payout that is gone
    const payoutTaken = !elsewhere && (look.payout.state === 'collected' || !!(got.got && got.got.payout && got.got.payout.ok && !got.arrivingMsat) || (look.payout.state === 'gone' && here('payout')));
    return { ...got, back, paid, payoutTaken, elsewhere, stakeOpen, settled: !!look.settled, lost, open: BigInt(paid.refundMsat) === 0n && !['none', 'gone', 'owed', 'collected'].includes(look.payout.state), final: look.final, ...collectFacts({ look, contract, nodes }) };
  };
  // one collect of a round at a time over every tab of this origin; bounded, so a step that never returns holds up no other
  const collect = (o) => LOCK(`arena-frame-collect-${toHex(o.roundId)}`, () => collectWithin(() => alive(() => collectNow(o))));
  // THE ROUNDS OF HIS OTHER BROWSERS (kanban #6892): one endpoint a node, its key the only one whose signed list counts; the wallet open first
  const hosts = [...new Map((nodes || []).filter((n) => n.endpoint).map((n) => [String(n.node).toLowerCase(), n.endpoint]))];
  const earlier = frameEarlier({ storage: localStorage, player, nodes: hosts.length, lock: LOCK, rows: () => dues.rows().map((r) => ({ rid: toHex(roundId(r.contract)), order: r.order, found: r.found })),
    find: async (o) => { await main.open(); return findOwedRounds({ seed, curve: pageCurve, nodes: hosts.map(([, e]) => e), bonded: hosts.map(([k]) => k), ...o }); },
    // a round of another federation too: its row waits until the wallet goes there (moveOn)
    ours: (c) => !!invite && !roundRefused(c, null) && (onThisDevice() || federationIsKnown(c.federationId)), keep: (f) => dues.keep(f.roundIdHex, f.order, toHex(encodeRoundContract(f.round)), true), went: () => pass() });
  if (main.madeHere()) earlier.fresh();
  if (collecting) clearInterval(collecting.timer);
  // ON TO THE FEDERATION NAMED SINCE (kanban #7202), when the kept one has nothing left to give, and the seats have said which rounds of his other browsers were there: no sat that can leave it, none on its way, no round, invoice or note of it open
  // AND BACK TO AN EARLIER ONE for a round of his found there (a browser that never had this wallet): only when nothing is left here, `.next` names the way back; one that gives nothing within
  // AWAY_STAY_MS does not keep him from playing
  const here = () => dues.rows().filter((r) => toHex(r.contract.federationId) === fedOf(invite)), restHere = () => here().every((r) => r.nothing);
  const inviteFor = async (c) => {
    if (hooks.inviteFor) return hooks.inviteFor(c);   // test entry only
    await holdGameOf(c, toHex(roundId(c)));
    const got = await clientCommittee(toHex(roundId(c)), c, endpoints, { curve: pageCurve }); if (!got || !got.ok) return null;
    const fed = toHex(c.federationId), f = (await federationStatuses({ nodes: endpoints, census: got.checkedCensus.entries, verify: pageCurve.verify, only: fed })).get(fed);
    return f && f.invite && f.status !== 'HALTED' ? f.invite : null;
  };
  // WHAT STAYS OWED IN THE FEDERATION LEFT IS NOTED (kanban #7202): sats (`sat` null: not read, or an invoice open), or a round of his still open there. Only 0 sat with no round takes a place away
  const notePlace = (at, sat) => {
    const rounds = here().filter((r) => !r.nothing).map((r) => toHex(roundId(r.contract)));
    const is = sent.ids(at).length ? null : sat;   // notes on their way back to it: the way there stays, and the wallet's own look goes there
    setPlace(player, at, is === 0 && !rounds.length ? null : { invite, sat: is, rounds });
  };
  // what lies here, read as it is left (READ_MS a call), or null: under the threshold with more still coming (notes being issued, a claim running) it is not read, never 0 or the few read now
  const readLeft = async () => {
    let busy = false;
    if (collecting.run) await within(collecting.looks, BUSY_MS).catch(() => { busy = true; });
    try { const spent = await within(main.spent(true), READ_MS), msat = BigInt(await within(main.balanceMsat(), READ_MS));
      return { busy, msat, sat: !busy && !main.restoring() && !main.doubt() && (spent || msat >= LEFT_BEHIND_MSAT) ? Number(msat / 1000n) : null }; } catch { return { busy, msat: null, sat: null }; }
  };
  const moveOn = async () => {
    const own = `${INVITE_KEY}.${player}`, next = readInvite(`${own}.next`), at = fedOf(invite), was = own1, away = awayOf(player), stays = away && away.fed === at;
    const money = was.money, seen = money.begun;
    const far = farOf(at), long = stays && !!next && Date.now() - away.atMs > AWAY_STAY_MS, tired = long && here().length > 0;   // its rows stay, and are gone back to
    const shut = () => server !== was || money.n > 0 || money.begun !== seen || sent.ids(at).length || (!tired && here().length > 0), unsure = () => !!(main.restoring() || main.doubt());
    if (!(next || far.length) || broken.why || main.invoiceOpen() || main.heldByLobby() || shut()) return;
    if (!long && (!earlier.answered() || unsure())) return;
    let left = 0n, unread = false;
    const read = async () => { if (!(await main.spent()) || shut()) return false; left = BigInt(await main.balanceMsat()); return true; };
    try { if (!(await within(read(), long ? READ_MS : BUSY_MS))) return; } catch (e) { if (!long) throw e; unread = true; }   // it does not answer: he is not kept from playing, and the place is noted
    if (long && unsure()) unread = true;   // half read is not read
    if (left >= LEFT_BEHIND_MSAT || shut()) return;
    let to = next;
    // the first one that names its invite; one that does not hides none behind it, and stays on the list
    if (!tired && !unread) for (const f of far) { const i = await within(f.invite(), READ_MS).catch(() => null); if (shut()) return; if (i && fedOf(i) === f.fed && mayHoldMain(i)) { to = i; break; } }
    const stays2 = () => !to || shut() || movedTo() || broken.why || main.invoiceOpen() || main.heldByLobby() || (!unread && unsure() && !long) || (to === next && !tired && !unread && !earlier.answeredNow());
    if (stays2()) return;
    await movingAlone(async () => {   // the last checks and the move itself with no money ask of any tab beside them; what was checked before is checked again
      if (!unread) { try { left = BigInt(await within(main.balanceMsat(), READ_MS)); } catch { return; } }
      if (left >= LEFT_BEHIND_MSAT || stays2()) return;
      const goes = to !== next;
      if (left >= 1000n) localStorage.setItem(`${own}.left`, JSON.stringify({ sat: Number(left / 1000n), atMs: Date.now() })); else localStorage.removeItem(`${own}.left`);
      notePlace(at, unread ? null : 0);   // gone while tired of its rounds: they keep the place
      if (goes || tired || unread) setAway(player, goes ? fedOf(to) : at);
      go(to, next, unread ? 'its balance was not read' : tired ? 'nothing to take yet' : 'nothing is left');
    });
  };
  // where a round of his waits, or a balance that was not read: one entry a federation, its rounds asked in turn; not one he was in a moment ago
  const farOf = (at) => {
    const m = new Map(), open = (f) => f !== at && !wasThere(player, f);
    const stays = leftThere(player); for (const r of roundsAway(dues.rows(), at)) if (!stays(r)) { const f = toHex(r.contract.federationId); if (open(f) && Number(r.contract.entryCloseMs) <= Date.now()) m.set(f, [...(m.get(f) || []), r.contract]); }
    const list = [...m].map(([fed, cs]) => ({ fed, invite: () => inviteFor(cs[Math.floor(Date.now() / 60000) % cs.length]) }));
    for (const [fed, p] of Object.entries(placesOf(player))) if (p.sat === null && open(fed) && !m.has(fed)) list.push({ fed, invite: async () => p.invite });
    return list;
  };
  const go = (to, next, why) => {
    const own = `${INVITE_KEY}.${player}`, back = to !== next ? next || invite : next;
    localStorage.setItem(own, to); localStorage.setItem(INVITE_KEY, to); localStorage.removeItem(`${own}.next`); localStorage.removeItem(PLAIN_KEY + player);   // how the copy left behind was opened says nothing of this one
    console.log(`[arena] #7202 the main wallet goes on in federation ${String(fedOf(to)).slice(0, 8)}: ${why} in ${String(fedOf(invite)).slice(0, 8)}`);
    start({ seedHex, nwc, nodes, federation: back }, how);
  };
  // THE PLAYER'S OWN WAY (kanban #7202): `where` 'home', or an earlier federation noted here. What lies here is noted before it is left; `few`: only when that is less than LEFT_BEHIND_MSAT
  // (a deposit asked for). A federation that does not answer holds him up for seconds, never for good
  let going = null;
  const alone = (work) => {   // one move at a time; new money asks wait for it
    if (!going) { const money = own1.money; let done; money.deciding = new Promise((ok) => { done = ok; }); going = work().finally(() => { money.deciding = null; done(); going = null; }); }
    return going;
  };
  const travel = (where, few) => alone(() => travelNow(where, few));
  // ANOTHER TAB MOVED THE WALLET ON (kanban #7202): `invite` was read once; the way home and the notes are read from what all tabs share. So this one goes on after it before it says or
  // moves anything of it: with nothing running here, and nothing the lobby still holds for this federation. Nothing is written, that tab did. null, or why not
  const movedTo = () => { const to = readInvite(`${INVITE_KEY}.${player}`); return to && fedOf(to) !== fedOf(invite) ? to : null; };
  const followNow = () => movingAlone(async () => followHeld(), { ok: false, why: STILL_BACK });
  const followHeld = async () => {
    const was = own1, at = fedOf(invite), stays = () => was.money.n > 0 || main.heldByLobby();
    if (server !== was || !movedTo()) return { ok: true };
    if (stays()) return { ok: false, why: STILL_BACK };
    const { busy, sat } = await readLeft();   // noted as the player's own way notes it, before this tab is gone
    const to = movedTo(); if (server !== was || !to) return { ok: true };
    if (stays()) return { ok: false, why: STILL_BACK };
    notePlace(at, main.invoiceOpen() ? null : sat); collecting.run = null;   // a pass still waiting on the old start holds none of the new one back
    console.log(`[arena] #7202 another tab moved the main wallet on to federation ${String(fedOf(to)).slice(0, 8)}: this one follows from ${String(fedOf(invite)).slice(0, 8)}`);
    start({ seedHex, nwc, nodes, federation: readInvite(`${INVITE_KEY}.${player}.next`) || to }, how);
    return { ok: true };
  };
  const follow = async () => { if (going) await going.catch(() => {}); if (!movedTo()) return null; const r = await alone(followNow); return r.ok ? null : r; };
  const travelNow = async (where, few) => {
    if (where === fedOf(invite) || (where === 'home' && !todaysOf(player))) return { ok: true };   // nothing to move: no lock
    return movingAlone(() => travelHeld(where, few), { ok: false, why: STILL_BACK });
  };
  const travelHeld = async (where, few) => {
    if (movedTo()) { const f = await followHeld(); return f.ok ? server.travelHeld(where, few) : f; }   // another tab moved while this one waited: from where the wallet is now
    const was = own1, at = fedOf(invite), no = (why) => ({ ok: false, why });
    const next = readInvite(`${INVITE_KEY}.${player}.next`), place = placesOf(player)[where], to = where === 'home' ? todaysOf(player) : place && mayHoldMain(place.invite) ? place.invite : null;
    if (where === at || (where === 'home' && !to)) return { ok: true };
    if (!to) return no('that federation is not on your wallet\'s list');
    const money = was.money;
    const seen = money.begun;
    const stop = () => (broken.why ? broken.why : money.n > 0 || money.begun !== seen || sent.ids(at).length || main.heldByLobby() ? STILL_BACK : main.invoiceOpen() ? 'You have an open invoice in an earlier federation. Try again once it is paid or has run out' : null);
    let sat = null, busy = false;
    if (collecting.run) await within(collecting.looks, BUSY_MS).catch(() => { busy = true; });
    if (server !== was) return { ok: true };   // it went by itself meanwhile
    if (stop()) return no(stop());
    try { const spent = await within(main.spent(true), READ_MS), msat = BigInt(await within(main.balanceMsat(), READ_MS)); if (few && msat >= LEFT_BEHIND_MSAT) return no(`${msat / 1000n} sat of yours lie in an earlier federation, and a deposit goes to today's. Withdraw them, or tap "${BACK_HOME}", then deposit`);
      // under the threshold with more still coming (notes being issued, a claim running): the place is kept as not read, never as 0 or as the few read now
      if (!busy && !main.restoring() && !main.doubt() && (spent || msat >= LEFT_BEHIND_MSAT)) sat = Number(msat / 1000n); } catch { sat = null; }
    if (server !== was) return { ok: true };
    if (stop()) return no(stop());
    notePlace(at, sat); setAway(player, where === 'home' ? at : fedOf(to)); collecting.run = null;   // as in followHeld
    go(to, next, 'the player asked for it, or for a deposit');
    return { ok: true };
  };
  // THIS WALLET RUNS ON A POCKET, said where every browser's login page asks (kanban #5414), looked for once by every page loaded and until it is kept there; never by the wallet's own page, which an older wallet may open too
  let said = false; const sayPocket = async () => { if (window.top !== window && !said) said = await RUNS.tell(seed, 8000); };
  let own1 = null;   // this start's server: a late look of a wallet that has gone on since does nothing
  // `collecting.run` is the whole pass, its own move included: a start made by that move begins no second pass beside it. `collecting.looks` is what a tap or a follow waits for while it
  // holds the place: the looks alone, for the pass's own move waits for that very place (kanban #7202)
  const pass = () => { if (collecting.run || broken.why || (own1 && server !== own1)) return;
    const looks = collectWithin(() => server.takeBack()).catch(() => {}).then(() => { if (main.doubt() || (main.lookDue() && restHere())) main.recheck(); else if (restHere()) main.heal(); return dues.run(collect, earlier.looked); }).then(() => main.lookAgain()).then(sayPocket);
    collecting.looks = looks.catch(() => {}); const run = looks.then(moveOn).catch(() => {}).finally(() => { if (collecting.run === run) collecting.run = null; }); collecting.run = run; };   // its own only: a tap or a follow may have dropped it
  collecting = { run: collecting ? collecting.run : null, looks: collecting ? collecting.looks : null, timer: setInterval(pass, 60000) };
  // kanban #5087 / #5086: one pockets map for the frame's life (loadPockets/savePockets: validated rows, never notes or keys); asks only from the parent window
  const earlierServer = server;   // a refresh of the same player keeps the count of the asks still running
  server = walletFrameServer({ pockets: own.pockets, nodes, parentOrigin: PARENT, wallet: main, identity, committeeOf, verify: pageCurve.verify, nwc: null,
    keys, collect, dues, sent, earlier: () => (main.restoring() || broken.why ? { done: false, found: [] } : earlier.ask()), takeLock: (o) => takeSavedLock(localStorage, o), parentWindow: window.parent, persist: own.save,
    // THE TICKETS FUNDED AND WHAT WAS PAID, SHARED BY EVERY TAB AND FRAME OF THIS ORIGIN, UNDER ONE LOCK (state machine audit #5152 F3/F5)
    ledger: pocketLedger(own.store), lock: LOCK });
  server.nodes = nodes; server.openFed = main.federation; own1 = server; server.place = `arena-wallet-place-${player}`; server.money = earlierServer && earlierServer.place === server.place ? earlierServer.money : moneyCount(); server.travel = travel; server.travelHeld = travelHeld; server.way = () => placeWay(player); server.away = () => !!todaysOf(player); server.holds = (feds) => main.lobbyHolds(feds); server.moved = () => !!movedTo(); server.follow = follow;
  tell({ paired: true, hoster: server.hoster, keepWhy, how, wantsSealed: true });
  sayPocket().catch(() => { /* with the next look */ });
  main.checked();   // read back from the federation from the first moment on: until it is, no pocket is funded (restoring)
  pass();
  if (window.top === window) ownPage({ seed, wallet: main, endpoints, earlier: () => earlier.ask({ always: true }) });
}

// THE PAYOUT SURFACE AT THE TRUSTED ORIGIN (kanban #4895 part 2): wallet.html opened by itself (the login page's "Your wallet" link) shows the main
// wallet's balance, withdraws it over Lightning to an invoice the player pastes, and claims open pocket tickets of a node slashed for a
// foreign file (#4894). Nothing here is reachable from a node's page: a framed wallet.html never draws it.
let ownNow = null;   // the wallet the page shows: another one once it has gone on to another federation (moveOn)
function ownPage(now) {
  ownNow = now; if (document.getElementById('arena-own-wallet')) return;
  const box = document.createElement('div'); box.id = 'arena-own-wallet';
  box.style.cssText = 'max-width:440px;margin:40px auto;padding:18px;border-radius:12px;background:#15171c;color:#eee;font:15px system-ui,sans-serif';
  const line = (tag, text) => { const e = document.createElement(tag); if (text) e.textContent = text; box.appendChild(e); return e; };
  line('h3', 'Your wallet');
  const bal = line('p', 'Reading the balance\u2026');
  const inv = line('textarea'); inv.placeholder = 'Paste a Lightning invoice to withdraw to'; inv.rows = 3; inv.style.cssText = 'width:100%;box-sizing:border-box';
  const go = line('button', 'Withdraw'); go.type = 'button';
  const claim = line('button', 'Claim tickets of a slashed node'); claim.type = 'button'; claim.style.marginLeft = '8px';
  // kanban #6019: a restore starts where an earlier read had come to; should that ever have missed a note, this finds it, here and then on the player's other devices
  const all = line('button', 'Balance too low? Read everything'); all.type = 'button'; all.style.cssText = 'display:block;margin-top:8px';
  const said = line('p', ''), waits = line('p', ''), stand = line('p', '');
  const way = line('button', ''); way.type = 'button'; way.style.cssText = 'display:none;margin-top:8px;max-width:100%';
  const showWay = () => { const w = server && server.way ? server.way() : null; way.style.display = w ? 'block' : 'none'; way.textContent = w ? w.label : ''; way.disabled = false; };
  way.onclick = async () => { const w = server.way(); if (!w) return; way.disabled = true; const r = await server.travel(w.go, false).catch((e) => ({ ok: false, why: String((e && e.message) || e) })); if (!r.ok) said.textContent = r.why; showWay(); read(); };
  // his rounds of other browsers (kanban #6892), and how far back they are found
  const old = line('p', ''), help = line('p', EARLIER_HELP); help.style.cssText = 'color:#9aa3af;font-size:13px';
  const look = () => { const r = ownNow.earlier(); if (r.found.length) old.textContent = r.found.map((f) => earlierLine(f)).join(' '); }; look(); setInterval(look, 5000);
  document.body.appendChild(box);
  // THE SATS OF A WALLET READ BACK ARE IN IT SOME SECONDS AFTER THE READ HAS ENDED (kanban #6019: an old wallet on a new device went on saying 0 sat): looked for every 2 s for half a minute,
  // and 0 is not said before that; then at every look below
  let sure = Infinity;
  const read = async () => { try { await ownNow.wallet.checked(); const w = ownNow.wallet.restoring(); if (w) { bal.textContent = 'Reading your balance\u2026'; waits.textContent = w; setTimeout(() => { if (!ownNow.wallet.restoring()) ended(); }, 3000); return; } const sat = Math.floor(Number(await ownNow.wallet.balanceMsat()) / 1000); bal.textContent = sat > 0 || Date.now() >= sure ? `Balance: ${sat} sat` : 'Reading your balance\u2026'; } catch (e) { bal.textContent = `Balance not read: ${(e && e.message) || e}`; } };
  const ended = () => { sure = Date.now() + 29000; for (let i = 0; i <= 15; i++) { const t = setTimeout(read, i * 2000); if (t && t.unref) t.unref(); } };
  read().then(ended);
  // NO LOBBY SAYS HERE THAT IT IS QUIET (kanban #6824): this page does, after three minutes without a tap - and shows what a lobby would beside the balance
  let lastTap = Date.now(), busy = false; for (const n of ['pointerdown', 'keydown']) document.addEventListener(n, () => { lastTap = Date.now(); }, true);
  setInterval(() => {
    ownNow.wallet.sayQuiet(Date.now() - lastTap > 180000); const was = busy, words = ownNow.wallet.restoring(); busy = !!words;
    waits.textContent = words || ownNow.wallet.note() || ''; showWay(); if (busy !== was) go.disabled = busy;
    if (was && !busy) ended(); else if (!busy) read();
  }, 20000);
  go.onclick = async () => {
    go.disabled = true; said.textContent = 'Withdrawing\u2026';
    try {
      const r = await onItsWay(() => alive(async () => withdrawCollected({ client: await ownNow.wallet.open(), invoiceFor: async () => ({ ok: true, invoice: inv.value.trim() }), onStep: (w) => { said.textContent = w; } })));
      said.textContent = r.ok ? `Sent ${r.invoiceMsat == null ? '' : `${Number(r.invoiceMsat) / 1000} sat`}.` : r.why;
    } catch (e) { said.textContent = broken.why ? `${broken.why} The withdrawal may have gone out: look at your balance before you send it again.` : `Not sent: ${(e && e.message) || e}`; }
    go.disabled = false; read();
  };
  all.onclick = async () => {
    all.disabled = true; said.textContent = 'Reading your whole history from the federation (about 200 MB, several minutes). Keep this page open.';
    try { const r = await ownNow.wallet.readAll(); said.textContent = r.ok ? 'Done: this is your full balance.' : `Not done: ${r.why}.`; } catch (e) { said.textContent = `Not done: ${(e && e.message) || e}`; }
    all.disabled = false; ended();
  };
  const claims = async (file) => {
    let nodes = []; try { nodes = JSON.parse(localStorage.getItem(NODES_KEY) || '[]'); } catch { nodes = []; }
    const seats = nodes.filter((n) => n && n.endpoint && /^[0-9a-f]{64}$/.test(String(n.node || ''))).map((n) => ({ base: String(n.endpoint).replace(/^ws/, 'http').replace(/\/+$/, ''), pubkey: n.node }));
    return claimPocketsAfterSlash({ seed: ownNow.seed, curve: pageCurve, seats, file });
  };
  // how the claims stand, read from the seats each time the page opens (kanban #6149): a claim that waits or was left out is told after a reload too
  claims(false).then((r) => { if (r.claims.length && !claim.disabled) stand.textContent = claimWords(r); }).catch(() => { /* read again with the button */ });
  claim.onclick = async () => {
    claim.disabled = true; stand.textContent = 'Asking the seats\u2026';
    try { stand.textContent = claimWords(await claims(true)); } catch (e) { stand.textContent = `Not claimed: ${(e && e.message) || e}`; }
    claim.disabled = false;
  };
}

// WHO THIS TAB IS, SAYS THE LOGIN PAGE ON TOP (kanban #8110): the sealed wallet at the node is one for all tabs, the last sign-in's. Once the page on top has named its account, no other one
// starts here; one that a sealed wallet started before that gives way to it. null: no such page, or it has not answered
let topSeed = null, mineBy = null;   // mineBy: what brought the account the frame runs now
const notTops = (seed) => topSeed !== null && topSeed !== seed;
const BY_SEALED = ['kept-key', 'cookie', 'storage-access'];
// this account runs already and the hand-over brings nothing it lacks: one that runs without a federation takes the hand-over that names one
const runs = (w) => !!server && mine.seedHex === w.seed && (!!server.openFed() || !(w.federation || w.before));
async function paired(w, how) {
  if (notTops(w.seed)) return;
  if (runs(w)) return;   // another account signed in: the frame is its from here on (kanban #5414)
  try { localStorage.setItem(NODES_KEY, JSON.stringify(w.nodes || [])); } catch { /* kept for this visit only */ }
  if (kv) { try { await rememberLogin(kv, { seed: fromHex(w.seed), nwc: w.nwc || null }); } catch (e) { keepWhy = `not kept: ${(e && e.message) || e}`; } }
  if (notTops(w.seed) || runs(w)) return;   // meanwhile the page on top answered, or a hand-over beside this one started this account: not a second time (kanban #8110)
  start({ seedHex: w.seed, nwc: w.nwc || null, nodes: w.nodes || [], federation: w.federation || null, before: w.before || null, elsewhere: w.elsewhere === true, made: w.made }, how);
}
// THE WALLET KEY IN OUR OWN ORIGIN'S COOKIE: readable here where the browser allows third-party cookies, or once storage access is granted
async function fromCookie(how) {
  const key = walletKeyOf(document.cookie);
  if (!key || !sealed) return false;
  const w = await openSealedWallet(key, sealed);
  if (!w) return false;
  if (keyKv) { try { await rememberLogin(keyKv, { seed: fromHex(key) }); } catch { /* asked again next time */ } }
  await paired(w, how);
  return true;
}
// A NEWER SEALED WALLET (another hand-over: a newer node list), opened by the kept key: the frame starts again with its nodes
let keptSeed = null;
// is the lobby itself a frame of the login page (kanban #5414)? Where the lobby is the page on top, nothing of that way is used
const lobbyFramed = () => window.top !== window && window.top !== window.parent;
let fedTried = null;   // the account and federation a wallet without one was started again for: once, for a federation this wallet does not take would start it with every hand-over
async function refresh() {
  if (!keyKv || !sealed) return false;
  let k = null; try { k = await recallLogin(keyKv); } catch { k = null; }
  const w = k && k.seed ? await openSealedWallet(toHex(k.seed), sealed) : null;
  if (!w) return false;
  if (notTops(w.seed)) return true;   // another tab's: left as it is
  const was = JSON.stringify(server ? server.nodes || [] : []);
  if (server && mine.seedHex === w.seed && JSON.stringify(w.nodes) === was) {
    // A WALLET THAT RUNS WITHOUT A FEDERATION TAKES THE SEALED ONE (kanban #5414): the answer that paired it may have named none, and every balance ask fails until it has one
    const named = w.federation || w.before, tried = `${w.seed} ${named}`;
    if (!lobbyFramed() || server.openFed() || !named || fedTried === tried) return true;
    fedTried = tried;
  }
  if ((server ? mine.seedHex : keptSeed) !== w.seed) { await paired(w, 'kept-key'); return true; }   // the hand-over is another account's: kept from now on instead of the one before
  try { localStorage.setItem(NODES_KEY, JSON.stringify(w.nodes)); } catch { /* this visit only */ }
  // the running server's pockets stay (review #4916 F2: a node-list refresh dropped a funded pocket's in-play line and its NWC cap)
  start({ seedHex: w.seed, nwc: w.nwc, nodes: w.nodes, federation: w.federation, before: w.before, elsewhere: w.elsewhere === true, made: w.made }, 'kept-key');
  return true;
}
// THE PLAYER'S TAP, LAID OVER THE LOBBY'S BUTTON (mountWalletFrame overlay): storage access asked on it; refused (or no key there), the pairing
// popup opened from here on the same tap - it posts to this frame, its opener
let refused = false;
const popup = (granted, why) => {
  if (!login) return false;
  const opened = window.open(pairPopupUrl(login, PARENT), 'arena-pair', 'popup,width=420,height=640');
  tell({ paired: false, needsTap: !opened, popup: !!opened, storageAccess: granted, why });
  return !!opened;
};
document.addEventListener('click', async () => {
  if (server) return;
  // refused before (this visit, or the browser says denied): the pairing popup on this tap, while the tap still counts
  let state = null; try { state = navigator.permissions ? (await navigator.permissions.query({ name: 'storage-access' })).state : null; } catch { state = null; }
  // kanban #5087: by capability, not by vendor (pairingPath) - where the state cannot be read (WebKit) the popup goes first
  const path = pairingPath({ permissionState: state, refused, hasStorageAccessApi: typeof document.requestStorageAccess === 'function' });
  if (path.popup) { popup(false, path.why); return; }
  tell({ paired: false, tapped: true, permission: state });
  let granted = false, why = null;
  try { await document.requestStorageAccess(); granted = true; } catch (e) { why = String((e && e.name) || e); }
  if (granted && await fromCookie('storage-access')) return;
  // refused now: a refusal takes the tap's activation, so the next tap opens the popup (the frame stays laid over the button)
  refused = true;
  tell({ paired: false, needsTap: true, storageAccess: granted, why: why || 'no wallet key in the cookie', popupNext: true });
});

// THE LOBBY'S ASKS, WITH THE PLACE OF THE WALLET (kanban #7202): 'place' is the tap on the way beside the note; a deposit asked for while the wallet is away goes to today's federation, never
// into the earlier one; an entry refused meanwhile names the way back
async function answer(d, ev, again = 0, cameMs = Date.now()) {
  const run = () => server.handle(d, ev.origin, ev.source, cameMs), plain = (look) => (d && MONEY_ASKS.includes(d.ask) ? onItsWay(run, look) : run());   // counted here, after the travel of a deposit: it does not wait for itself
  if (!d || d.proto !== WALLET_FRAME_PROTO || !['place', 'deposit', 'balance', 'pocket.fund', 'pay'].includes(d.ask)) return plain();
  if (d.ask !== 'pay' && server.moved()) {   // another tab's move first: a deposit never goes into the federation that one left
    const known = await server.handle({ ...d, ask: 'hello', args: {} }, ev.origin, ev.source); if (!known || !known.ok) return known;
    if (d.ask === 'balance' && Array.isArray(d.args && d.args.holds)) server.holds(d.args.holds.slice(0, 8).map(String));   // what the lobby holds says whether this tab may go (critic F4)
    const late = await server.follow(); if (late && d.ask !== 'balance') return { proto: WALLET_FRAME_PROTO, id: d.id, ...late };
  }
  if (d.ask === 'place' || (d.ask === 'deposit' && server.away())) {
    const known = await server.handle({ ...d, ask: 'hello', args: {} }, ev.origin, ev.source); if (!known || !known.ok) return known;   // the checks of every ask
    const t = await server.travel(d.ask === 'place' ? String((d.args || {}).go) : 'home', d.ask === 'deposit').catch((e) => ({ ok: false, why: String((e && e.message) || e) }));
    if (d.ask === 'place' || !t.ok) return { proto: WALLET_FRAME_PROTO, id: d.id, ...t, ...(t.ok ? {} : { way: server.way() }) };
  }
  // a stake or an invoice that waited behind a move looks again where the wallet is: else it would be asked of the federation the move went to (or left)
  const look = d.ask === 'pocket.fund' || d.ask === 'deposit' ? () => (d.ask === 'pocket.fund' && Date.now() - cameMs > FUND_WAIT_MS ? TOO_LATE : server.moved() || (d.ask === 'deposit' && server.away())) : null;
  const reply = await plain(look);
  if (reply === TOO_LATE) return { proto: WALLET_FRAME_PROTO, id: d.id, ok: false, why: 'your wallet took too long for this round: nothing was paid. Try again' };
  if (reply === MOVED_UNDER) return again < 3 ? answer(d, ev, again + 1, cameMs) : { proto: WALLET_FRAME_PROTO, id: d.id, ok: false, why: STILL_BACK };
  const way = server.way();
  if (!reply || !way) return reply;
  if (d.ask === 'balance') return { ...reply, way };
  if (reply.ok || d.ask === 'deposit' || !server.away()) return reply;
  return { ...reply, why: `${reply.why}. Your wallet is in an earlier federation just now: tap "${BACK_HOME}" to play`, way };
}

// THE LOGIN PAGE ABOVE THE LOBBY (kanban #5414): it may be the page in the address bar, the lobby a frame in it. Then window.top is that page and is asked for the wallet, with
// our own origin as target: the browser delivers it to nobody else. Where the lobby is on top (it is the parent) nothing is asked of it
let topAsk = null;   // { win, nonce }: the window asked by this load of the frame

window.addEventListener('message', async (ev) => {
  const d = ev.data;
  // the pairing: from our own origin only (the login page over the opener or on top, or the pairing popup)
  if (d && d.proto === WALLET_FRAME_PROTO && d.t === WALLET_MSG.paired && walletOriginOf(ev.origin) === walletOriginOf(SELF) && /^[0-9a-f]{64}$/.test(String(d.seed || ''))) {
    // the page on top answers with the nonce of its ask, and that nonce is taken from that window only; after another way paired the frame it changes nothing,
    // but for a sealed wallet, which may be another tab's (kanban #8110)
    const fromTop = !!topAsk && ev.source === topAsk.win;
    if (topAsk && (fromTop ? d.nonce !== topAsk.nonce || topSeed !== null || (!!server && !BY_SEALED.includes(mineBy)) : d.nonce === topAsk.nonce)) return;
    if (fromTop) topSeed = d.seed;
    // the popup also hands its origin's wallet key: the sealed wallet the hand-over left at the node opens with it (its federation, kept for next time)
    let fed = typeof d.federation === 'string' ? d.federation : null, made = fromTop && Number.isSafeInteger(d.made) ? d.made : null, before = typeof d.before === 'string' ? d.before : null, elsewhere = lobbyFramed() && d.elsewhere === true;
    let nodes = d.nodes || [];
    if (/^[0-9a-f]{64}$/.test(String(d.walletKey || ''))) {
      // a popup's message names no time of creation (the page on top's does, kanban #8110): the hand-over's own word is in the sealed wallet (kanban #6019: Safari pairs this way, every new player there got the full restore)
      const w = sealed ? await openSealedWallet(String(d.walletKey), sealed) : null;
      if (w && w.seed === d.seed) { fed = fed || w.federation; made = w.made; before = before || w.before; elsewhere = elsewhere || w.elsewhere === true; }
      // kanban #8415: the message's list may be older than the sealed wallet's and miss a node typed by hand: both are taken, the sealed one's last (it names the node at an address both know)
      if (w && w.seed === d.seed) { const both = new Map(); for (const n of [...nodes, ...(w.nodes || [])]) { const at = n && `${n.node} ${n.endpoint}`; if (at) both.set(at, both.get(at)?.keep ? both.get(at) : n); } nodes = [...both.values()]; }
      if (keyKv) { try { await rememberLogin(keyKv, { seed: fromHex(String(d.walletKey)) }); } catch { /* asked again next time */ } }
    }
    await paired({ seed: d.seed, nwc: d.nwc || null, nodes, federation: fed, before, elsewhere, made }, fromTop ? 'top' : ev.source === window.parent ? 'opener' : 'popup');
    return;
  }
  // the sealed wallet the hand-over left at the node (ciphertext), from the parent; opened by the wallet key in our own origin's cookie
  if (d && d.proto === WALLET_FRAME_PROTO && d.t === WALLET_MSG.sealed && ev.source === window.parent && walletOriginOf(ev.origin) === PARENT) {
    if (typeof d.sealed === 'string') sealed = d.sealed;
    if (walletOriginOf(d.login) === walletOriginOf(SELF)) login = String(d.login);
    if (await refresh()) return;
    if (!server && !(await fromCookie('cookie'))) {
      let has = false; try { has = typeof document.hasStorageAccess === 'function' ? await document.hasStorageAccess() : false; } catch { has = false; }
      tell({ paired: false, needsTap: true, storageAccess: has, sealed: !!sealed });
    }
    return;
  }
  // the lobby's asks: the parent's origin only (wallet-frame.js checks it is a verified node)
  if (!server || ev.source !== window.parent) return;
  if (broken.why) { if (d && d.proto === WALLET_FRAME_PROTO && typeof d.ask === 'string' && walletOriginOf(ev.origin) === PARENT) window.parent.postMessage({ proto: WALLET_FRAME_PROTO, id: d.id, ok: false, why: broken.why }, PARENT); return; }   // kanban #6823
  const pays = !!d && d.ask === 'pay'; broken.asks += 1; if (pays) broken.paying += 1;
  let reply; try { reply = await answer(d, ev); } finally { broken.asks -= 1; if (pays) broken.paying -= 1; }
  mine.save();   // kanban #5087
  if (reply) window.parent.postMessage(reply, PARENT);
});

(async () => {
  let kept = null;
  if (kv) { try { kept = await recallLogin(kv); } catch (e) { kept = null; keepWhy = `not read: ${(e && e.message) || e}`; } }
  let nodes = []; try { nodes = JSON.parse(localStorage.getItem(NODES_KEY) || '[]'); } catch { nodes = []; }
  // THE KEPT LOGIN MAY BE ANOTHER ACCOUNT'S (kanban #5414: a second player signed in on this browser and played on the first one's wallet): inside a node's page the frame
  // starts only on what the last hand-over sealed (refresh), which it asks the parent for; what it cannot open is asked of the login page, by a tap
  if (kept && kept.seed) keptSeed = toHex(kept.seed);
  if (keptSeed && window.top === window) { start({ seedHex: keptSeed, nwc: kept.nwc || null, nodes }, 'kept'); }
  tell({ paired: false, kept: !!kv, keepWhy, wantsSealed: true, fresh: true });   // fresh: a new document - what was asked of the one before is not answered any more (kanban #6823)
  let opener = null; try { opener = window.top.opener; } catch { opener = null; }
  const pairAsk = () => ({ proto: WALLET_FRAME_PROTO, ask: 'pair', nonce: toHex(crypto.getRandomValues(new Uint8Array(16))) });
  if (opener) { try { opener.postMessage(pairAsk(), SELF); } catch { /* the opener is gone */ } }
  if (lobbyFramed()) {
    const ask = pairAsk(); topAsk = { win: window.top, nonce: ask.nonce };
    try { window.top.postMessage(ask, SELF); } catch { /* no page above */ }
  }
})();
