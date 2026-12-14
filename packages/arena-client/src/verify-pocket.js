// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE LOGIN PAGE'S SIDE OF THE WALLET FRAME (kanban #4895), behind the testnet flag ?pocket=1 (kept in this browser as arena.pocket = 1;
// ?pocket=0 forgets it). The login page's origin is the trusted origin: wherever it is hosted (GitHub Pages, the player's own copy), it hands
// that origin to the node page and answers the wallet frames of that origin only.
//
// SEAMLESS PAIRING, MEASURED (MacBook headless Chrome, 390 px, 2026-12-14): a frame of the login origin inside a node's page has its storage
// partitioned by the top site, so it starts empty at every node. This page therefore opens the lobby in a NEW TAB at the Sign in / Create
// click (the tab is opened at the click - the browser allows a window only on a click - and its address set once the node passed its check)
// and stays as that tab's opener: the frame asks it over top.opener and is paired 30-50 ms after the node's page loads, at every node the
// tab moves to, with nothing to click. Without an opener (a remembered sign-in, which opens no window without a click; this tab closed) the
// lobby opens this page as a small popup on the player's first tap that needs the wallet (?pair=1&node=<the node>): it signs in as always
// (remembered: nothing to type), hands the seed to the frames of its opener - our own origin as target - and closes itself (1.25 s).
import { pairingAnswer, originOf, WALLET_FRAME_PROTO } from './wallet-frame.js';

export const POCKET_FLAG_KEY = 'arena.pocket';
export const LOBBY_TAB_NAME = 'arena-lobby';

/** Is the pocket flow on in this browser? ?pocket=1 turns it on (kept), ?pocket=0 off; testnet only. */
export function pocketFlag({ search, store, testnet }) {
  if (!testnet) return false;
  const q = new URLSearchParams(search || '').get('pocket');
  try { if (q === '1') store.set(POCKET_FLAG_KEY, '1'); else if (q === '0') store.set(POCKET_FLAG_KEY, ''); } catch { /* this visit only */ }
  let kept = ''; try { kept = store.get(POCKET_FLAG_KEY) || ''; } catch { kept = ''; }
  return q === '1' || (q !== '0' && kept === '1');
}

/** The login page's own address without its fragment and pair/logout words: what the node page opens as the pairing popup. */
export function loginAddress(loc) {
  const u = new URL(String(loc.href)); u.hash = '';
  for (const k of ['pair', 'logout', 'returned', 'via']) u.searchParams.delete(k);
  return u.href;
}

/**
 * Install the login page's side. `win` the window; `pairing()` -> { seedHex, nwc, nodes } or null; `on` the flag. Returns:
 *   go(url)     the lobby opened in the tab pre-opened at the click (true), or false (the caller moves this tab as today);
 *   handover()  what the hand-over carries for the frame: { wallet: <wallet.html at this origin>, login: <this page> };
 *   pairOnly    this page is the pairing popup (?pair=1 with an opener);
 *   pairOpener() hands the seed to the opener's frames of our origin, then closes this popup.
 */
export function installPocket({ win = globalThis.window, pairing, on }) {
  const self = originOf(win.location.href);
  const q = new URLSearchParams(win.location.search);
  const pairOnly = !!(on && q.get('pair') === '1' && win.opener);
  let tab = null;
  if (!on) return { on: false, pairOnly: false, go: () => false, handover: () => ({}), pairOpener: () => false };
  // the frames of this origin inside a verified node's page ask over top.opener
  win.addEventListener('message', (ev) => {
    const a = pairingAnswer(ev, { selfOrigin: self, pairing });
    if (a && ev.source) { try { ev.source.postMessage(a, self); } catch { /* that frame is gone */ } }
  });
  // the lobby's tab, opened at the click that signs in (no click, no window: then this tab moves as today)
  win.document.addEventListener('click', (ev) => {
    if (pairOnly || (tab && !tab.closed)) return;
    const t = ev.target && ev.target.closest ? ev.target.closest('#signin, #create, #restore, #restore-go') : null;
    if (!t) return;
    try {
      tab = win.open('', LOBBY_TAB_NAME);
      if (tab && tab.document) { tab.document.title = 'Bitcoin Arena'; tab.document.body.style.cssText = 'font:16px system-ui;margin:24px;color:#888;background:#111'; tab.document.body.textContent = 'Opening your lobby…'; }
    } catch { tab = null; }
  }, true);
  const go = (url) => {
    if (!tab || tab.closed) return false;
    try { tab.location.href = url; } catch { return false; }
    return true;
  };
  const handover = () => ({ wallet: new URL('wallet.html', win.location.href).href, login: loginAddress(win.location) });
  const pairOpener = () => {
    const p = pairing(); if (!p || !p.seedHex || !win.opener) return false;
    let sent = 0;
    try { for (let i = 0; i < win.opener.frames.length; i++) { win.opener.frames[i].postMessage({ proto: WALLET_FRAME_PROTO, t: 'paired', seed: p.seedHex, nwc: p.nwc || null, nodes: p.nodes || [] }, self); sent++; } } catch { /* the opener went away */ }
    setTimeout(() => { try { win.close(); } catch { /* not ours to close */ } }, 50);
    return sent > 0;
  };
  return { on: true, pairOnly, go, handover, pairOpener };
}
