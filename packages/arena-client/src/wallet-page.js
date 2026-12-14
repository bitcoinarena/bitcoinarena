// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wallet.html - THE WALLET FRAME'S PAGE (kanban #4895, ruling 14792). Served from the TRUSTED ORIGIN (the login page's own directory - GitHub Pages
// or the player's own copy, SELF-HOST.md), framed, invisible, by the node's lobby. It holds the seed, the main wallet and NWC; the node's page asks
// it over postMessage (wallet-frame.js). Bundled by tools/bundle-wallet.js into one self-contained file next to the login page.
//
// PAIRING: kept from an earlier pairing in this frame's own (partitioned) storage, sealed under a key this browser cannot hand out
// (remember-login.js); else asked of the login page that opened this tab (top.opener, our own origin as target); else the pairing popup
// (pair: the login page opened with ?pair=1 by the lobby on a tap) posts it to this frame, again only to our own origin.
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { identitySecretFor } from '../../arena-protocol/src/player-key.js';
import { pageCurve } from './page-curve.js';
import { walletFrameServer, originOf, WALLET_FRAME_PROTO } from './wallet-frame.js';
import { rememberLogin, recallLogin, idbKv } from './remember-login.js';
import { clientCommittee } from './committee.js';
import { openPlayerWallet } from './page-lock.js';

const SELF = location.origin;
const NODES_KEY = 'arena.wallet.nodes';
const PARENT = originOf((location.ancestorOrigins && location.ancestorOrigins.length ? location.ancestorOrigins[0] : '') || document.referrer || '');
const kv = (() => { try { return idbKv({ db: 'arena-wallet-frame' }); } catch { return null; } })();
const t0 = Date.now();
const tell = (o) => { if (PARENT && window.parent !== window) window.parent.postMessage({ proto: WALLET_FRAME_PROTO, t: 'state', ...o, ms: Date.now() - t0 }, PARENT); };

// THE MAIN WALLET: opened lazily from the seed (the lock client from this same trusted directory); the frame's balance asks it
function mainWalletOf(seed) {
  let opened = null;
  const open = () => {
    if (!opened) opened = (async () => {
      if (typeof window.ARENA_FRAME_WALLET === 'function') return window.ARENA_FRAME_WALLET(seed);   // a test page's own wallet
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

let server = null, keepWhy = null;
function start({ seedHex, nwc, nodes }) {
  const seed = fromHex(seedHex), secret = identitySecretFor(seed);
  const identity = { pubkey: pageCurve.pointX(secret), sign: (d) => pageCurve.signSchnorr(d, secret) };
  const endpoints = (nodes || []).map((n) => n.endpoint).filter(Boolean);
  const committeeOf = async (c, ridHex) => {
    if (typeof window.ARENA_FRAME_COMMITTEE === 'function') return window.ARENA_FRAME_COMMITTEE(c, ridHex);   // a test page's own committee (no chain)
    const got = await clientCommittee(ridHex, c, endpoints, { curve: pageCurve });
    if (!got || !got.ok) return { ok: false, why: (got && got.why) || 'no committee' };
    const drawn = new Set([...(got.drawn.game || []), ...(got.drawn.settlement || [])].map(toHex));
    const advert = new Map((got.checkedCensus.entries || []).map((e) => [toHex(e.pubkey), e.advert && (e.advert.endpoint || (e.advert.endpoints || [])[0])]));
    const seats = c.nodes.map(toHex).filter((k) => drawn.has(k) && advert.get(k)).map((k) => ({ pubkey: k, endpoint: String(advert.get(k)).replace(/^ws/, 'http') }));
    return seats.length ? { ok: true, seats } : { ok: false, why: 'the round names no seat this frame could check' };
  };
  server = walletFrameServer({ nodes, parentOrigin: PARENT, wallet: mainWalletOf(seed), identity, committeeOf, verify: pageCurve.verify,
    nwc: nwc ? { pay: async () => { throw new Error('NWC payments from the frame come with the lobby part'); } } : null });
  tell({ paired: true, hoster: server.hoster, keepWhy });
}

window.addEventListener('message', async (ev) => {
  const d = ev.data;
  // the pairing: from our own origin only (the login page over the opener, or the pairing popup)
  if (d && d.proto === WALLET_FRAME_PROTO && d.t === 'paired' && originOf(ev.origin) === originOf(SELF) && /^[0-9a-f]{64}$/.test(String(d.seed || ''))) {
    if (server) return;
    try { localStorage.setItem(NODES_KEY, JSON.stringify(d.nodes || [])); } catch { /* kept for this visit only */ }
    if (kv) { try { await rememberLogin(kv, { seed: fromHex(d.seed), nwc: d.nwc || null }); } catch (e) { keepWhy = `not kept: ${(e && e.message) || e}`; } }
    start({ seedHex: d.seed, nwc: d.nwc || null, nodes: d.nodes || [] });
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
  if (kept && kept.seed) { start({ seedHex: toHex(kept.seed), nwc: kept.nwc || null, nodes }); return; }
  tell({ paired: false, kept: !!kv, keepWhy });
  let opener = null; try { opener = window.top.opener; } catch { opener = null; }
  if (opener) { try { opener.postMessage({ proto: WALLET_FRAME_PROTO, ask: 'pair', nonce: toHex(crypto.getRandomValues(new Uint8Array(16))) }, SELF); } catch { /* the opener is gone */ } }
})();
