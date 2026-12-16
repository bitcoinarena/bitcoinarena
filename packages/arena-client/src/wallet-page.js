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
import { identitySecretFor } from '../../arena-protocol/src/player-key.js';
import { pageCurve } from './page-curve.js';
import { walletFrameServer, walletOriginOf, WALLET_FRAME_PROTO, walletKeyOf, openSealedWallet } from './wallet-frame.js';
import { rememberLogin, recallLogin, idbKv } from './remember-login.js';
import { clientCommittee } from './committee.js';
import { openPlayerWallet, walletDepositOffer, markSeedRecover } from './page-lock.js';
import { inviteFederationId } from './federations.js';
import { parseConnection, payInvoice } from './nwc.js';

const SELF = location.origin;
const NODES_KEY = 'arena.wallet.nodes', INVITE_KEY = 'arena.wallet.invite';
const PARENT = walletOriginOf((location.ancestorOrigins && location.ancestorOrigins.length ? location.ancestorOrigins[0] : '') || document.referrer || '');
const kv = (() => { try { return idbKv({ db: 'arena-wallet-frame' }); } catch { return null; } })();
// THE WALLET KEY, KEPT HERE TOO (sealed like the seed): a later hand-over's sealed wallet - a newer list of verified nodes - opens without asking again
const keyKv = (() => { try { return idbKv({ db: 'arena-wallet-frame-key' }); } catch { return null; } })();
const t0 = Date.now();
const tell = (o) => { if (PARENT && window.parent !== window) window.parent.postMessage({ proto: WALLET_FRAME_PROTO, t: 'state', ...o, ms: Date.now() - t0 }, PARENT); };

// THE MAIN WALLET: opened lazily from the seed in the federation the login page read (the lock client from this same trusted directory). The
// frame's storage is its own per node (partitioned), so its first open of a seed in each is a recovery from the federation, never a fresh
// join that would read 0 sat (kanban #4903's rule, here per partition).
function mainWalletOf(seedHex) {
  let opened = null, deposits = null;
  const lockClient = async () => { const lock = await import(new URL('blwp_lock_client.js', location.href).href); if (typeof lock.default === 'function') await lock.default(); return lock; };
  const where = () => {
    const invite = localStorage.getItem(INVITE_KEY);
    if (!invite) throw new Error('no federation to open the wallet in yet');
    const federationId = inviteFederationId(invite);
    if (!federationId) throw new Error('the federation handed over does not read');
    return { invite, federationId };
  };
  const open = () => {
    if (!opened) opened = (async () => {
      const lock = await lockClient(), w = where();
      const mark = `arena.frame.opened.${seedHex.slice(0, 16)}`;
      if (!localStorage.getItem(mark)) { markSeedRecover(localStorage, seedHex); localStorage.setItem(mark, '1'); }
      return openPlayerWallet({ ...w, seed: fromHex(seedHex), LockClient: lock.LockClient, storage: localStorage });
    })().catch((e) => { opened = null; throw e; });
    return opened;
  };
  return {
    balanceMsat: async () => (await open()).balanceMsat(),
    sendEcash: async (m) => (await open()).sendEcash(m, `pocket-${Date.now()}`),
    receiveEcash: async (e) => (await open()).receiveEcash(e),
    // a deposit into the main wallet: the same offer the lobby made before (gateways, failover, the claim kept across a reload)
    depositInvoice: async (msat) => {
      await open();
      if (!deposits) { const lock = await lockClient(); deposits = await walletDepositOffer({ ...where(), seed: fromHex(seedHex), LockClient: lock.LockClient, storage: localStorage }); }
      const d = await deposits.invoice(msat);
      return { invoice: d.invoice, amountMsat: String(d.amountMsat) };
    },
  };
}

// NWC STAYS HERE (ruling 14792 point 4): the player's wallet connection pays from this frame, only what wallet-frame.js lets through
function nwcOf(uri) {
  const c = uri ? parseConnection(uri) : null;
  if (!c || !c.ok) return null;
  return { pay: (bolt11) => payInvoice(c, bolt11, { curve: pageCurve, random: (n) => crypto.getRandomValues(new Uint8Array(n)), now: () => Date.now() }) };
}

let server = null, keepWhy = null, sealed = null, login = null;
function start({ seedHex, nwc, nodes, federation }, how) {
  if (typeof federation === 'string' && /^fed1[0-9a-z]{20,}$/.test(federation)) { try { localStorage.setItem(INVITE_KEY, federation); } catch { /* this visit only */ } }
  const seed = fromHex(seedHex), secret = identitySecretFor(seed);
  const identity = { pubkey: pageCurve.pointX(secret), sign: (d) => pageCurve.signSchnorr(d, secret) };
  const endpoints = (nodes || []).map((n) => n.endpoint).filter(Boolean);
  const committeeOf = async (c, ridHex) => {
    const got = await clientCommittee(ridHex, c, endpoints, { curve: pageCurve });
    if (!got || !got.ok) return { ok: false, why: (got && got.why) || 'no committee' };
    const drawn = new Set([...(got.drawn.game || []), ...(got.drawn.settlement || [])].map(toHex));
    const advert = new Map((got.checkedCensus.entries || []).map((e) => [toHex(e.pubkey), e.advert && (e.advert.endpoint || (e.advert.endpoints || [])[0])]));
    const seats = c.nodes.map(toHex).filter((k) => drawn.has(k) && advert.get(k)).map((k) => ({ pubkey: k, endpoint: String(advert.get(k)).replace(/^ws/, 'http') }));
    return seats.length ? { ok: true, seats } : { ok: false, why: 'the round names no seat this frame could check' };
  };
  server = walletFrameServer({ pockets: server ? server.pockets : undefined, nodes, parentOrigin: PARENT, wallet: mainWalletOf(seedHex), identity, committeeOf, verify: pageCurve.verify, nwc: nwcOf(nwc) });
  server.nodes = nodes;
  tell({ paired: true, hoster: server.hoster, keepWhy, how, wantsSealed: true });
}

async function paired(w, how) {
  if (server) return;
  try { localStorage.setItem(NODES_KEY, JSON.stringify(w.nodes || [])); } catch { /* kept for this visit only */ }
  if (kv) { try { await rememberLogin(kv, { seed: fromHex(w.seed), nwc: w.nwc || null }); } catch (e) { keepWhy = `not kept: ${(e && e.message) || e}`; } }
  start({ seedHex: w.seed, nwc: w.nwc || null, nodes: w.nodes || [], federation: w.federation || null }, how);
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
async function refresh() {
  if (!keyKv || !sealed) return false;
  let k = null; try { k = await recallLogin(keyKv); } catch { k = null; }
  const w = k && k.seed ? await openSealedWallet(toHex(k.seed), sealed) : null;
  if (!w) return false;
  const was = JSON.stringify(server ? server.nodes || [] : []);
  if (server && JSON.stringify(w.nodes) === was) return true;
  try { localStorage.setItem(NODES_KEY, JSON.stringify(w.nodes)); } catch { /* this visit only */ }
  // the running server's pockets stay (review #4916 F2: a node-list refresh dropped a funded pocket's in-play line and its NWC cap)
  start({ seedHex: w.seed, nwc: w.nwc, nodes: w.nodes, federation: w.federation }, 'kept-key');
  return true;
}
// THE PLAYER'S TAP, LAID OVER THE LOBBY'S BUTTON (mountWalletFrame overlay): storage access asked on it; refused (or no key there), the pairing
// popup opened from here on the same tap - it posts to this frame, its opener
let refused = false;
const popup = (granted, why) => {
  if (!login) return false;
  const u = new URL(login); u.searchParams.set('pair', '1'); u.searchParams.set('pocket', '1'); if (PARENT) u.searchParams.append('node', PARENT);
  const opened = window.open(u.href, 'arena-pair', 'popup,width=420,height=640');
  tell({ paired: false, needsTap: !opened, popup: !!opened, storageAccess: granted, why });
  return !!opened;
};
document.addEventListener('click', async () => {
  if (server) return;
  // refused before (this visit, or the browser says denied): the pairing popup on this tap, while the tap still counts
  let state = null; try { state = navigator.permissions ? (await navigator.permissions.query({ name: 'storage-access' })).state : null; } catch { state = null; }
  // WEBKIT (Safari, every iOS browser): its Storage Access API is a browser question; the pairing popup asks nothing - it is used first there
  const webkit = /Apple/.test(String(navigator.vendor || ''));
  if (webkit || refused || state === 'denied' || typeof document.requestStorageAccess !== 'function') { popup(false, webkit ? 'webkit: no browser question' : refused ? 'refused before' : state === 'denied' ? 'denied' : 'no Storage Access API'); return; }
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
  if (d && d.proto === WALLET_FRAME_PROTO && d.t === 'paired' && walletOriginOf(ev.origin) === walletOriginOf(SELF) && /^[0-9a-f]{64}$/.test(String(d.seed || ''))) {
    // the popup also hands its origin's wallet key: the sealed wallet the hand-over left at the node opens with it (its federation, kept for next time)
    let fed = typeof d.federation === 'string' ? d.federation : null;
    if (!fed && /^[0-9a-f]{64}$/.test(String(d.walletKey || '')) && sealed) {
      const w = await openSealedWallet(String(d.walletKey), sealed);
      if (w && w.seed === d.seed) { fed = w.federation; if (keyKv) { try { await rememberLogin(keyKv, { seed: fromHex(String(d.walletKey)) }); } catch { /* asked again next time */ } } }
    }
    await paired({ seed: d.seed, nwc: d.nwc || null, nodes: d.nodes || [], federation: fed }, ev.source === window.parent ? 'opener' : 'popup');
    return;
  }
  // the sealed wallet the hand-over left at the node (ciphertext), from the parent; opened by the wallet key in our own origin's cookie
  if (d && d.proto === WALLET_FRAME_PROTO && d.t === 'sealed' && ev.source === window.parent && walletOriginOf(ev.origin) === PARENT) {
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
  const reply = await server.handle(d, ev.origin);
  if (reply) window.parent.postMessage(reply, PARENT);
});

(async () => {
  let kept = null;
  if (kv) { try { kept = await recallLogin(kv); } catch (e) { kept = null; keepWhy = `not read: ${(e && e.message) || e}`; } }
  let nodes = []; try { nodes = JSON.parse(localStorage.getItem(NODES_KEY) || '[]'); } catch { nodes = []; }
  if (kept && kept.seed) { start({ seedHex: toHex(kept.seed), nwc: kept.nwc || null, nodes }, 'kept'); return; }
  tell({ paired: false, kept: !!kv, keepWhy, wantsSealed: true });
  let opener = null; try { opener = window.top.opener; } catch { opener = null; }
  if (opener) { try { opener.postMessage({ proto: WALLET_FRAME_PROTO, ask: 'pair', nonce: toHex(crypto.getRandomValues(new Uint8Array(16))) }, SELF); } catch { /* the opener is gone */ } }
})();
