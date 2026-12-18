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
import { walletFrameServer, originOf, WALLET_FRAME_PROTO, walletKeyOf, openSealedWallet, pairPopupUrl, WALLET_MSG, pairingPath, loadPockets, savePockets } from './wallet-frame.js';
import { rememberLogin, recallLogin, idbKv } from './remember-login.js';
import { clientCommittee } from './committee.js';
import { openPlayerWallet } from './page-lock.js';

const SELF = location.origin;
const NODES_KEY = 'arena.wallet.nodes';
const PARENT = originOf((location.ancestorOrigins && location.ancestorOrigins.length ? location.ancestorOrigins[0] : '') || document.referrer || '');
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

// THE MAIN WALLET: opened lazily from the seed (the lock client from this same trusted directory); the frame's balance asks it
function mainWalletOf(seed) {
  let opened = null;
  const open = () => {
    if (!opened) opened = (async () => {
      if (hooks.openWallet) return hooks.openWallet(seed);   // a test page's own wallet (test entry only, kanban #5094)
      const lock = await import(new URL('blwp_lock_client.js', location.href).href);
      if (typeof lock.default === 'function') await lock.default();
      const invite = localStorage.getItem('arena.wallet.invite');
      if (!invite) throw new Error('no federation to open the wallet in yet');
      return openPlayerWallet({ invite, seed, LockClient: lock.LockClient, storage: localStorage });
    })();
    return opened;
  };
  return {
    balanceMsat: async () => (await open()).balanceMsat(),
    sendEcash: async (m) => (await open()).sendEcash(m, `pocket-${Date.now()}`),
    receiveEcash: async (e) => (await open()).receiveEcash(e),
  };
}

let server = null, keepWhy = null, sealed = null, login = null;
const framePockets = (() => { try { return loadPockets(localStorage); } catch { return new Map(); } })();   // kanban #5087: outlives a refresh() and a reload
function start({ seedHex, nwc, nodes }, how) {
  const seed = fromHex(seedHex), secret = identitySecretFor(seed);
  const identity = { pubkey: pageCurve.pointX(secret), sign: (d) => pageCurve.signSchnorr(d, secret) };
  const endpoints = (nodes || []).map((n) => n.endpoint).filter(Boolean);
  const committeeOf = async (c, ridHex) => {
    if (hooks.committeeOf) return hooks.committeeOf(c, ridHex);   // a test page's own committee, no chain (test entry only, kanban #5094)
    const got = await clientCommittee(ridHex, c, endpoints, { curve: pageCurve });
    if (!got || !got.ok) return { ok: false, why: (got && got.why) || 'no committee' };
    const drawn = new Set([...(got.drawn.game || []), ...(got.drawn.settlement || [])].map(toHex));
    const advert = new Map((got.checkedCensus.entries || []).map((e) => [toHex(e.pubkey), e.advert && (e.advert.endpoint || (e.advert.endpoints || [])[0])]));
    const seats = c.nodes.map(toHex).filter((k) => drawn.has(k) && advert.get(k)).map((k) => ({ pubkey: k, endpoint: String(advert.get(k)).replace(/^ws/, 'http') }));
    return seats.length ? { ok: true, seats } : { ok: false, why: 'the round names no seat this frame could check' };
  };
  server = walletFrameServer({ nodes, parentOrigin: PARENT, wallet: mainWalletOf(seed), identity, committeeOf, verify: pageCurve.verify, pockets: framePockets,
    parentWindow: window.parent, persist: () => { try { savePockets(localStorage, framePockets); } catch { /* this visit only */ } },   // kanban #5086
    nwc: null });   // kanban #5086: NWC from the frame comes with the lobby wiring; until then no stub that answers pay with a throw
  server.nodes = nodes;
  tell({ paired: true, hoster: server.hoster, keepWhy, how, wantsSealed: true });
}

async function paired(w, how) {
  if (server) return;
  try { localStorage.setItem(NODES_KEY, JSON.stringify(w.nodes || [])); } catch { /* kept for this visit only */ }
  if (kv) { try { await rememberLogin(kv, { seed: fromHex(w.seed), nwc: w.nwc || null }); } catch (e) { keepWhy = `not kept: ${(e && e.message) || e}`; } }
  start({ seedHex: w.seed, nwc: w.nwc || null, nodes: w.nodes || [] }, how);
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
  server = null; start({ seedHex: w.seed, nwc: w.nwc, nodes: w.nodes }, 'kept-key');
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
  if (d && d.proto === WALLET_FRAME_PROTO && d.t === WALLET_MSG.paired && originOf(ev.origin) === originOf(SELF) && /^[0-9a-f]{64}$/.test(String(d.seed || ''))) {
    await paired({ seed: d.seed, nwc: d.nwc || null, nodes: d.nodes || [] }, ev.source === window.parent ? 'opener' : 'popup');
    return;
  }
  // the sealed wallet the hand-over left at the node (ciphertext), from the parent; opened by the wallet key in our own origin's cookie
  if (d && d.proto === WALLET_FRAME_PROTO && d.t === WALLET_MSG.sealed && ev.source === window.parent && originOf(ev.origin) === PARENT) {
    if (typeof d.sealed === 'string') sealed = d.sealed;
    if (originOf(d.login) === originOf(SELF)) login = String(d.login);
    if (await refresh()) return;
    if (!server && !(await fromCookie('cookie'))) {
      let has = false; try { has = typeof document.hasStorageAccess === 'function' ? await document.hasStorageAccess() : false; } catch { has = false; }
      tell({ paired: false, needsTap: true, storageAccess: has, sealed: !!sealed });
    }
    return;
  }
  // the lobby's asks: the parent's origin only (wallet-frame.js checks it is a verified node)
  if (!server || ev.source !== window.parent) return;
  const reply = await server.handle(d, ev.origin, ev.source);
  try { savePockets(localStorage, framePockets); } catch { /* this visit only */ }   // kanban #5087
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
