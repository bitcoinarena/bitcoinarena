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
// posts the wallet to this frame, our own origin as target. A login tab that opened this one (top.opener) is still asked too.
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { identitySecretFor, playerSecretFor } from '../../arena-protocol/src/player-key.js';
import { matchProofId } from '../../arena-protocol/src/match.js';
import { pocketClaimSecret, pocketSessionSecret, pocketNeedOf } from '../../arena-protocol/src/pocket.js';
import { decodeBolt11 } from '../../arena-protocol/src/bolt11.js';
import { pageCurve } from './page-curve.js';
import { walletFrameServer, walletOriginOf, WALLET_FRAME_PROTO, WALLET_STOPPED, WALLET_STOPPED_AGAIN, walletKeyOf, openSealedWallet, pairPopupUrl, WALLET_MSG, pairingPath, loadPockets, savePockets, pocketLedger, sharedLock, madeJustNow } from './wallet-frame.js';
import { rememberLogin, recallLogin, idbKv } from './remember-login.js';
import { clientCommittee } from './committee.js';
import { openPlayerWallet, walletDepositOffer, markSeedRecover, lookOwed, collectIntoPlayerWallet, collectWithin, withdrawCollected, takeSavedLock, savedLock, walletRestoring, restoringWords, healDue, healNote, healWallet, pendingDeposits, phraseWalletEntries, resumeDeposits, depositEnded, shutWalletStores, useRestorePoints, askFullRead, readAgainDue } from './page-lock.js';
import { restorePoints } from './wallet-point.js';
import { frameDues, frameSent } from './frame-dues.js';
import { claimPocketsAfterSlash, claimWords } from './pocket-claims.js';
import { inviteFederationId, federationIsKnown } from './federations.js';
import { NETWORK_ID_REGTEST, NETWORK_ID_TESTNET4 } from '../../arena-protocol/src/genesis-ids.js';
import { bondMinDefaultSats } from '../../arena-protocol/src/census-median.js';

const SELF = location.origin;
const NODES_KEY = 'arena.wallet.nodes', INVITE_KEY = 'arena.wallet.invite';
// THE POCKETS THIS FRAME FUNDED, KEPT ACROSS A RELOAD (review #4916 F2, kanban #5087): wallet-frame.js loadPockets/savePockets (framePockets below)
const LOCK = sharedLock();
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
export function useFrameHooks({ openWallet, committeeOf } = {}) {
  hooks = { openWallet: typeof openWallet === 'function' ? openWallet : null, committeeOf: typeof committeeOf === 'function' ? committeeOf : null };
}

// WHICH FEDERATION THE WALLET FRAME OPENS WITH (kanban #7351): one on the reviewed list; a frame on this device (a devnet's) takes the one handed over
const mayHoldMain = (invite) => { if (/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname)) return true; try { return federationIsKnown(inviteFederationId(invite)); } catch { return false; } };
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
/** One call into the lock client: its answer, or the words once the client broke. */
const alive = (work) => new Promise((ok, no) => {
  if (broken.why) { no(new Error(broken.why)); return; }
  broken.calls.add(no); const end = (f) => (v) => { broken.calls.delete(no); f(v); };
  Promise.resolve().then(work).then(end(ok), (e) => { stopped(e); end(no)(broken.why ? new Error(broken.why) : e); });
});
window.addEventListener('error', (ev) => stopped(ev && ev.error));
window.addEventListener('unhandledrejection', (ev) => stopped(ev && ev.reason));

// THE MAIN WALLET: opened lazily from the seed in the federation the login page read (the lock client from this same trusted directory). The
// frame's storage is its own per node (partitioned), so its first open of a seed in each is a recovery from the federation, never a fresh
// join that would read 0 sat (kanban #4903's rule, here per partition).
// AN INVOICE THAT CAN STILL BE PAID (kanban #5414): its claim is an operation of the wallet's store, which a read-back empties. Ten minutes past its expiry it holds nothing up
const DEPOSIT_CLAIM_MS = 600000, DEPOSIT_WORD_MS = 20000;
const payableUntil = (d) => { let until = Number(d.atMs || 0) + 3600000; try { const i = decodeBolt11(d.invoice); until = (i.timestamp + i.expirySecs) * 1000; } catch { /* no invoice kept: an hour, as they are made */ } return until; };
const RECHECK_KEY = 'arena.wallet.recheck.', RECHECK_AGAIN_MS = 600000;
// WHAT CAME IN OVER THE WIRE (kanban #6019): the lock client reads the federation over WebSockets, which the browser's own timings do not count
const WIRE = { bytes: 0 };
if (typeof globalThis.WebSocket === 'function') globalThis.WebSocket = class extends globalThis.WebSocket {
  constructor(...a) { super(...a); this.addEventListener('message', (e) => { const d = e.data; WIRE.bytes += d ? Number(d.byteLength ?? d.size ?? d.length) || 0 : 0; }); }
};
// ONE LOCK CLIENT FOR THE FRAME'S LIFE (kanban #6823): its default() looks whether it runs only before it loads, so two callers at once started it twice, and the second start took the
// first one's memory from under the open wallet ("memory access out of bounds", the balance gone). One promise for every caller; a load that failed is tried again by the next
let lockLoading = null;
const lockClient = () => { if (!lockLoading) lockLoading = (async () => { const lock = await import(new URL('blwp_lock_client.js', location.href).href); if (typeof lock.default === 'function') await lock.default(); return lock; })().catch((e) => { lockLoading = null; throw e; }); return lockLoading; };
useRestorePoints(restorePoints({ curve: pageCurve }));   // kanban #6019
const PLAIN_KEY = 'arena.wallet.plain.';   // + player: '1' this copy was opened as new, never read back; 'look' something of it was taken elsewhere: read back at the next quiet moment
function mainWalletOf(seedHex, player, made = null) {
  let opened = null, deposits = null, rechecking = null, recheckedMs = 0, healing = null, quietAt = 0;
  const doubt = () => { try { return localStorage.getItem(RECHECK_KEY + player) === '1'; } catch { return false; } };
  const where = () => {
    const invite = localStorage.getItem(INVITE_KEY);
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
  let decided = false;   // the open under way has chosen: what it writes meanwhile is no doubt
  const toRecover = () => {
    if (asNew()) return true;
    if (!localStorage.getItem(mark) || nothingKept()) { markSeedRecover(localStorage, seedHex); localStorage.setItem(mark, '1'); }
    return false;
  };
  const plain = () => { try { return localStorage.getItem(PLAIN_KEY + player); } catch { return null; } };
  const openNow = () => {
    if (!opened) opened = (async () => {
      if (hooks.openWallet) return hooks.openWallet(fromHex(seedHex));   // a test page's own wallet (test entry only, kanban #5094)
      const lock = await lockClient(), w = where();
      const isNew = toRecover(); decided = true;
      const t = Date.now(), b = WIRE.bytes, full = !isNew && !!walletRestoring(localStorage, fromHex(seedHex), w.federationId);
      const c = await openPlayerWallet({ ...w, seed: fromHex(seedHex), LockClient: lock.LockClient, storage: localStorage });
      if (isNew) { localStorage.setItem(mark, '1'); localStorage.setItem(PLAIN_KEY + player, '1'); }   // only once it is open: cut short before, the next open is in doubt and reads in full
      console.log(`[arena] #6019 the main wallet ${isNew ? 'opened as new' : full ? 'read back in full' : 'opened again'}: ${((Date.now() - t) / 1000).toFixed(1)} s, ${Math.round((WIRE.bytes - b) / 1024)} KB from the federation, ${((Date.now() - t0) / 1000).toFixed(1)} s after the frame's start`);
      readAgainDue(localStorage, fromHex(seedHex), w.federationId).then((due) => { if (due) recheck(IDLE.get(player)); }).catch(() => {});   // kanban #6019: read in full on another device since
      resumeDeposits({ client: c, storage: localStorage, federationId: w.federationId }).catch(() => {});   // paid before a reload: its history row, and its record gone once it is claimed
      return c;
    })().catch((e) => { opened = null; decided = false; throw e; });
    return opened;
  };
  const open = () => alive(openNow);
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
      try { if (typeof c.recoverAfresh === 'function') await alive(() => c.recoverAfresh({ idle, invoices: false, rounds: false })); } catch (e) { if (e && e.waits) { putOff = true; waits = e.waits; console.log(`[arena] #6019 the main wallet is not read back yet: ${waits}`); } throw e; }
      localStorage.removeItem(RECHECK_KEY + player); localStorage.removeItem(PLAIN_KEY + player); })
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
    open, ready: open, heal, sayQuiet: (yes) => { quietAt = yes ? Date.now() : 0; }, note: () => { try { return healNote(...of(), { invoices: false, idle: quiet() }); } catch { return null; /* no federation yet */ } }, recheck: () => recheck(IDLE.get(player)), doubt,
    // THE PLAYER ASKS FOR A FULL READ (kanban #6019): { ok } once it is through, else why not yet - asked for it stays, and the next quiet moment does it
    readAll: async () => {
      if (rechecking || healing) return { ok: false, why: 'your wallet is being read back already' };
      askFullRead(localStorage, fromHex(seedHex), where().federationId); recheckedMs = 0;
      putOff = false; waits = null; recheck(IDLE.get(player)); if (rechecking) await rechecking; else if (!invoiceOpen()) { putOff = true; waits = 'something is going on'; }
      return doubt() ? { ok: false, why: invoiceOpen() ? 'you have an open invoice: it is read once that is paid or has run out' : putOff && waits ? `${waits === 'something is going on' ? 'your wallet is busy, for example with a withdrawal' : waits}. Try again when that is through` : 'it was not read to the end: it goes on when you open this page again' } : { ok: true };
    },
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
    balanceMsat: () => alive(async () => (await openNow()).balanceMsat()),
    sendEcash: (m, intent) => alive(async () => (await openNow()).sendEcash(m, intent || `pocket-${Date.now()}`)),
    receiveEcash: (e) => alive(async () => (await openNow()).receiveEcash(e)),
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
function roundRefused(c) {
  const network = toHex(c.networkId) === toHex(NETWORK_ID_TESTNET4) ? 'testnet4'
    : toHex(c.networkId) === toHex(NETWORK_ID_REGTEST) && /^(localhost|127\.0\.0\.1)$/.test(new URL(location.href).hostname) ? 'regtest' : null;
  if (!network) return 'that round is not on this wallet\'s network';
  const floor = bondMinDefaultSats(network);
  if (![c.bondMinSats, ...(c.rules ? [c.rules.bondMinGameVerifySats, c.rules.bondMinSettlementSats] : [])].every((b) => b >= floor)) return `that round counts bonds under ${floor} sat`;
  let mine = null; try { mine = inviteFederationId(localStorage.getItem(INVITE_KEY)); } catch { mine = null; }   // none yet: the wallet does not open either
  if (mine && toHex(mine) !== toHex(c.federationId)) return 'that round is in another federation than your wallet';
  return null;
}
// NO PAYMENT FROM THE PLAYER'S WALLET CONNECTION AT THE NODE PAGE'S WORD (kanban #6152, #6142): a pocket leaves whole, as notes, so its ticket has no room
// for an invoice beside it - a page took the pocket and had NWC pay its amount again, once per return and fund. No lobby asks `pay`; the connection is
// kept with the login only, and the server gets none (it refuses the ask)
const IDLE = new Map();   // player -> () => no notes of his are out unconfirmed
let collecting = null;   // the running look over them, and its timer
let server = null, keepWhy = null, sealed = null, login = null;
let mine = null;   // { player, seedHex, pockets, save }: the account the frame runs now; its pockets outlive a refresh() and a reload (kanban #5087)
function start({ seedHex, nwc, nodes, federation, made = null }, how) {
  if (typeof federation === 'string' && /^fed1[0-9a-z]{20,}$/.test(federation) && mayHoldMain(federation)) { try { localStorage.setItem(INVITE_KEY, federation); } catch { /* this visit only */ } }
  const seed = fromHex(seedHex), secret = identitySecretFor(seed);
  const identity = { pubkey: pageCurve.pointX(secret), sign: (d) => pageCurve.signSchnorr(d, secret) };
  if (!mine || mine.seedHex !== seedHex) {
    const store = storeOf(toHex(identity.pubkey).slice(0, 16)); let pockets; try { pockets = loadPockets(store); } catch { pockets = new Map(); }
    mine = { seedHex, store, pockets, save: () => { try { savePockets(store, pockets); } catch { /* this visit only */ } } };
  }
  const own = mine, endpoints = (nodes || []).map((n) => n.endpoint).filter(Boolean);
  const committeeOf = async (c, ridHex) => {
    if (hooks.committeeOf) return hooks.committeeOf(c, ridHex);   // a test page's own committee, no chain (test entry only, kanban #5094)
    // the network, the bond floor and the federation are the page's word too, until held against this frame's own (kanban #6157, second review)
    const off = roundRefused(c); if (off) return { ok: false, why: off };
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
  const player = toHex(identity.pubkey).slice(0, 16), sent = frameSent({ storage: localStorage, player }); IDLE.set(player, () => !sent.ids().length);
  const main = mainWalletOf(seedHex, player, made), dues = frameDues({ storage: localStorage, player: toHex(identity.pubkey) });   // dues: the rounds this frame still has to collect
  const collectNow = async ({ contract, roundId, order }) => {
    const lock = await lockClient();
    const invite = localStorage.getItem(INVITE_KEY);
    if (!invite) throw new Error('no federation to collect into yet');
    // looked at through the main wallet: only the federation says whether a lock's time is over (its refund) and whether anything is left - and only the round's own
    if (toHex(inviteFederationId(invite) || new Uint8Array(0)) !== toHex(contract.federationId)) throw new Error('that round is in another federation than the main wallet');
    const round = { ...contract, id: roundId };
    const look = await lookOwed({ round, roundId, seed, curve: pageCurve, nodes: endpoints, storage: localStorage, order, LockClient: lock.LockClient, client: await main.open() });
    // paid out to this very key, and not by this frame: the wallet is used at another place too. One opened as new has never been read back - now it is, once nothing is open (kanban #6019)
    if (look.payout.state === 'gone') main.takenElsewhere();
    const got = await collectIntoPlayerWallet({ look, round, roundId, invite, seed, curve: pageCurve, LockClient: lock.LockClient, storage: localStorage, nodes: endpoints, order });
    // nothing known of it, on the word of more than two thirds of the round's own seats, listed here (kanban #5414: one listed seat was enough) and drawn - never because they could not be reached
    const own = (nodes || []).filter((n) => contract.nodes.some((k) => toHex(k) === String(n.node).toLowerCase())), none = own.filter((n) => String(look.settledWhy).includes(`${n.endpoint}: NONE`)).length;
    // did those seats answer where a lock of this key is (lookOwed's word a seat: its address and how many it named; an error or a status is no answer)
    const said = (look.lockAnswers && look.lockAnswers.said) || [], heard = own.filter((n) => { const at = `${n.endpoint.replace(/^https?:\/\//, '').slice(0, 40)} `; return said.some((x) => x.startsWith(at) && /^\d{1,2}$/.test(x.slice(at.length))); }).length;
    // what this round paid this key, whoever asked first (kanban #6823: the frame's own minute pass had it, and a lobby asking after that read "nothing"). A payout that is gone went to this
    // very key; a stake that is gone may have gone to the pool, so only one this frame took itself is named. `open`: whether there is a payout is not decided yet
    const took = (x, how) => (['owed', 'collected'].includes(x.state) && (how === undefined || (x.how === 'refund') === how) ? BigInt(x.msat || 0n) : 0n);
    const paid = { payoutMsat: String(look.payout.state === 'gone' ? BigInt(look.payout.msat || 0n) : took(look.payout)), stakeMsat: String(took(look.stake, false)), refundMsat: String(took(look.stake, true)) };
    // the settlement names no payout of this key and took the stake of the lock kept here
    const lost = look.final && look.payout.state === 'none' && (look.stake.state === 'lost' || (look.stake.state === 'gone' && look.stake.how !== 'refund')) && !!savedLock(localStorage, { roundId, playerPubkey: keys.roundKey(roundId, order).pubkey });
    // (a stake back by its own expiry ends the round: no payout comes after that)
    return { ...got, paid, lost, open: BigInt(paid.refundMsat) === 0n && !['none', 'gone', 'owed', 'collected'].includes(look.payout.state), final: look.final, lock: !!look.stake.msat, asked: heard * 3 > own.length * 2 && heard * 3 > Number(contract.settlementSlots) * 2, nothing: !look.settled && look.owedMsat === 0n && !(look.stake.state === 'waiting' && look.stake.msat) && none * 3 > own.length * 2 && none * 3 > Number(contract.settlementSlots) * 2 };
  };
  // one collect of a round at a time over every tab of this origin; bounded, so a step that never returns holds up no other
  const collect = (o) => LOCK(`arena-frame-collect-${toHex(o.roundId)}`, () => collectWithin(() => alive(() => collectNow(o))));
  if (collecting) clearInterval(collecting.timer);
  const pass = () => { if (collecting.run || broken.why) return; collecting.run = collectWithin(() => server.takeBack()).catch(() => {}).then(() => { if (main.doubt() || (main.lookDue() && dues.rows().every((r) => r.nothing))) main.recheck(); else if (dues.rows().every((r) => r.nothing)) main.heal(); return dues.run(collect); }).catch(() => {}).finally(() => { collecting.run = null; }); };
  collecting = { run: collecting ? collecting.run : null, timer: setInterval(pass, 60000) };
  // kanban #5087 / #5086: one pockets map for the frame's life (loadPockets/savePockets: validated rows, never notes or keys); asks only from the parent window
  server = walletFrameServer({ pockets: own.pockets, nodes, parentOrigin: PARENT, wallet: main, identity, committeeOf, verify: pageCurve.verify, nwc: null,
    keys, collect, dues, sent, takeLock: (o) => takeSavedLock(localStorage, o), parentWindow: window.parent, persist: own.save,
    // THE TICKETS FUNDED AND WHAT WAS PAID, SHARED BY EVERY TAB AND FRAME OF THIS ORIGIN, UNDER ONE LOCK (state machine audit #5152 F3/F5)
    ledger: pocketLedger(own.store), lock: LOCK });
  server.nodes = nodes;
  tell({ paired: true, hoster: server.hoster, keepWhy, how, wantsSealed: true });
  main.open().catch(() => {});   // read back from the federation from the first moment on: until it is, no pocket is funded (restoring)
  pass();
  if (window.top === window) ownPage({ seed, wallet: main, endpoints });
}

// THE PAYOUT SURFACE AT THE TRUSTED ORIGIN (kanban #4895 part 2): wallet.html opened by itself (the login page's "Your wallet" link) shows the main
// wallet's balance, withdraws it over Lightning to an invoice the player pastes, and claims open pocket tickets of a node slashed for a
// foreign file (#4894). Nothing here is reachable from a node's page: a framed wallet.html never draws it.
function ownPage({ seed, wallet, endpoints }) {
  if (document.getElementById('arena-own-wallet')) return;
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
  const said = line('p', ''), waits = line('p', '');
  const stand = line('p', '');
  document.body.appendChild(box);
  // THE SATS OF A WALLET READ BACK ARE IN IT SOME SECONDS AFTER THE READ HAS ENDED (kanban #6019: an old wallet on a new device went on saying 0 sat): looked for every 2 s for half a minute,
  // and 0 is not said before that; then at every look below
  let sure = Infinity;
  const read = async () => { try { const sat = Math.floor(Number(await wallet.balanceMsat()) / 1000); bal.textContent = sat > 0 || Date.now() >= sure ? `Balance: ${sat} sat` : 'Reading your balance\u2026'; } catch (e) { bal.textContent = `Balance not read: ${(e && e.message) || e}`; } };
  const ended = () => { sure = Date.now() + 29000; for (let i = 0; i <= 15; i++) { const t = setTimeout(read, i * 2000); if (t && t.unref) t.unref(); } };
  read().then(ended);
  // NO LOBBY SAYS HERE THAT IT IS QUIET (kanban #6824): this page does, after three minutes without a tap - and shows what a lobby would beside the balance
  let lastTap = Date.now(), busy = false; for (const n of ['pointerdown', 'keydown']) document.addEventListener(n, () => { lastTap = Date.now(); }, true);
  setInterval(() => {
    wallet.sayQuiet(Date.now() - lastTap > 180000); const was = busy, words = wallet.restoring(); busy = !!words;
    waits.textContent = words || wallet.note() || ''; if (busy !== was) go.disabled = busy;
    if (was && !busy) ended(); else if (!busy) read();
  }, 20000);
  go.onclick = async () => {
    go.disabled = true; said.textContent = 'Withdrawing\u2026';
    try {
      const r = await alive(async () => withdrawCollected({ client: await wallet.open(), invoiceFor: async () => ({ ok: true, invoice: inv.value.trim() }), onStep: (w) => { said.textContent = w; } }));
      said.textContent = r.ok ? `Sent ${r.invoiceMsat == null ? '' : `${Number(r.invoiceMsat) / 1000} sat`}.` : r.why;
    } catch (e) { said.textContent = broken.why ? `${broken.why} The withdrawal may have gone out: look at your balance before you send it again.` : `Not sent: ${(e && e.message) || e}`; }
    go.disabled = false; read();
  };
  all.onclick = async () => {
    all.disabled = true; said.textContent = 'Reading your whole history from the federation (about 200 MB, several minutes). Keep this page open.';
    try { const r = await wallet.readAll(); said.textContent = r.ok ? 'Done: this is your full balance.' : `Not done: ${r.why}.`; } catch (e) { said.textContent = `Not done: ${(e && e.message) || e}`; }
    all.disabled = false; ended();
  };
  const claims = async (file) => {
    let nodes = []; try { nodes = JSON.parse(localStorage.getItem(NODES_KEY) || '[]'); } catch { nodes = []; }
    const seats = nodes.filter((n) => n && n.endpoint && /^[0-9a-f]{64}$/.test(String(n.node || ''))).map((n) => ({ base: String(n.endpoint).replace(/^ws/, 'http').replace(/\/+$/, ''), pubkey: n.node }));
    return claimPocketsAfterSlash({ seed, curve: pageCurve, seats, file });
  };
  // how the claims stand, read from the seats each time the page opens (kanban #6149): a claim that waits or was left out is told after a reload too
  claims(false).then((r) => { if (r.claims.length && !claim.disabled) stand.textContent = claimWords(r); }).catch(() => { /* read again with the button */ });
  claim.onclick = async () => {
    claim.disabled = true; stand.textContent = 'Asking the seats\u2026';
    try { stand.textContent = claimWords(await claims(true)); } catch (e) { stand.textContent = `Not claimed: ${(e && e.message) || e}`; }
    claim.disabled = false;
  };
}

async function paired(w, how) {
  if (server && mine.seedHex === w.seed) return;   // another account signed in: the frame is its from here on (kanban #5414)
  try { localStorage.setItem(NODES_KEY, JSON.stringify(w.nodes || [])); } catch { /* kept for this visit only */ }
  if (kv) { try { await rememberLogin(kv, { seed: fromHex(w.seed), nwc: w.nwc || null }); } catch (e) { keepWhy = `not kept: ${(e && e.message) || e}`; } }
  start({ seedHex: w.seed, nwc: w.nwc || null, nodes: w.nodes || [], federation: w.federation || null, made: w.made }, how);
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
async function refresh() {
  if (!keyKv || !sealed) return false;
  let k = null; try { k = await recallLogin(keyKv); } catch { k = null; }
  const w = k && k.seed ? await openSealedWallet(toHex(k.seed), sealed) : null;
  if (!w) return false;
  const was = JSON.stringify(server ? server.nodes || [] : []);
  if (server && mine.seedHex === w.seed && JSON.stringify(w.nodes) === was) return true;
  if ((server ? mine.seedHex : keptSeed) !== w.seed) { await paired(w, 'kept-key'); return true; }   // the hand-over is another account's: kept from now on instead of the one before
  try { localStorage.setItem(NODES_KEY, JSON.stringify(w.nodes)); } catch { /* this visit only */ }
  // the running server's pockets stay (review #4916 F2: a node-list refresh dropped a funded pocket's in-play line and its NWC cap)
  start({ seedHex: w.seed, nwc: w.nwc, nodes: w.nodes, federation: w.federation, made: w.made }, 'kept-key');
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

window.addEventListener('message', async (ev) => {
  const d = ev.data;
  // the pairing: from our own origin only (the login page over the opener, or the pairing popup)
  if (d && d.proto === WALLET_FRAME_PROTO && d.t === WALLET_MSG.paired && walletOriginOf(ev.origin) === walletOriginOf(SELF) && /^[0-9a-f]{64}$/.test(String(d.seed || ''))) {
    // the popup also hands its origin's wallet key: the sealed wallet the hand-over left at the node opens with it (its federation, kept for next time)
    let fed = typeof d.federation === 'string' ? d.federation : null, made = null;
    if (/^[0-9a-f]{64}$/.test(String(d.walletKey || ''))) {
      // the message names no time of creation: the hand-over's own word is in the sealed wallet (kanban #6019: Safari pairs this way, and every new player there got the full restore)
      const w = sealed ? await openSealedWallet(String(d.walletKey), sealed) : null;
      if (w && w.seed === d.seed) { fed = fed || w.federation; made = w.made; }
      if (keyKv) { try { await rememberLogin(keyKv, { seed: fromHex(String(d.walletKey)) }); } catch { /* asked again next time */ } }
    }
    await paired({ seed: d.seed, nwc: d.nwc || null, nodes: d.nodes || [], federation: fed, made }, ev.source === window.parent ? 'opener' : 'popup');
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
  let reply; try { reply = await server.handle(d, ev.origin, ev.source); } finally { broken.asks -= 1; if (pays) broken.paying -= 1; }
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
  if (opener) { try { opener.postMessage({ proto: WALLET_FRAME_PROTO, ask: 'pair', nonce: toHex(crypto.getRandomValues(new Uint8Array(16))) }, SELF); } catch { /* the opener is gone */ } }
})();
