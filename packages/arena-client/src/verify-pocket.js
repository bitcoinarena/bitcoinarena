// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE LOGIN PAGE'S SIDE OF THE WALLET FRAME (kanban #4895), behind the testnet flag ?pocket=1 (kept in this browser as arena.pocket = 1;
// ?pocket=0 forgets it). The login page's origin is the trusted origin: wherever it is hosted (GitHub Pages, the player's own copy), it hands
// that origin to the node page and answers the wallet frames of that origin only.
//
// SAME TAB (owner 2026-12-14): this tab moves to the node's /site/ as today. A frame of the login origin inside the node's page has its storage
// partitioned by the top site, so it starts empty at every node; it reaches the login origin's OWN cookie instead (third-party cookies where
// the browser allows them, else the Storage Access API on the player's first paid tap, which lands in the frame). That cookie holds only a
// WALLET KEY; the seed, NWC and the verified nodes travel sealed under it in the hand-over (the node keeps only ciphertext it cannot open).
// The cookie goes nowhere but the trusted origin's own server - which serves the wallet code anyway, so no new party is trusted.
// Where the browser refuses storage access, the opener/popup path stays: the frame opens this page as a popup (?pair=1) on that same tap.
import { pairingAnswer, originOf, WALLET_FRAME_PROTO, WALLET_KEY_COOKIE, sealWallet, pairedMessage } from './wallet-frame.js';

export const POCKET_FLAG_KEY = 'arena.pocket';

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

/** The wallet key: kept in this origin's cookie (SameSite=None so the frame inside a node's page can read it; 30 days), made once. */
export function walletKeyCookie(doc, { random = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n)), secure = true } = {}) {
  const m = /(?:^|;\s*)arena_wk=([0-9a-f]{64})/.exec(String(doc.cookie || ''));
  if (m) return m[1];
  const k = Array.from(random(32), (x) => x.toString(16).padStart(2, '0')).join('');
  doc.cookie = `${WALLET_KEY_COOKIE}=${k}; Path=/; Max-Age=2592000; SameSite=None${secure ? '; Secure' : ''}`;
  return k;
}

/** THE SECRETS A HAND-OVER CARRIES (kanban #5086, ruling 16257/16263 on #5092): with the wallet frame on, none - the seed and the NWC
 *  string stay at the login page's origin, the node page gets the sealed wallet and its own session key, so the ticket's player key (the
 *  claim key) never reaches the hoster. Off, as before: the seed and NWC go with the hand-over. */
export function handoverSecrets({ pocketOn, seedHex, nwc }) {
  if (pocketOn) return {};
  return { seed: seedHex, ...(nwc ? { nwc } : {}) };
}

/**
 * Install the login page's side. `win` the window; `pairing()` -> { seedHex, nwc, nodes } or null; `on` the flag. Returns:
 *   prepare()   (after sign-in) the wallet key made or read, the wallet sealed under it for the hand-over;
 *   handover()  what the hand-over carries for the frame: { wallet: <wallet.html at this origin>, login: <this page>, walletSealed };
 *   go()        always false: this tab moves to the node as today (owner: the same tab);
 *   pairOnly    this page is the pairing popup (?pair=1 with an opener);
 *   pairOpener() hands the seed to the opener (the frame that opened it) and its frames, our origin as target, then closes.
 */
export function installPocket({ win = globalThis.window, pairing, on }) {
  const self = originOf(win.location.href);
  const q = new URLSearchParams(win.location.search);
  const pairOnly = !!(on && q.get('pair') === '1' && win.opener);
  if (!on) return { on: false, pairOnly: false, go: () => false, handover: () => ({}), prepare: async () => ({ ok: false, why: 'the wallet frame is off' }), pairOpener: () => false };
  // the frames of this origin inside a verified node's page ask over top.opener
  win.addEventListener('message', (ev) => {
    const a = pairingAnswer(ev, { selfOrigin: self, pairing });
    if (a && ev.source) { try { ev.source.postMessage(a, self); } catch { /* that frame is gone */ } }
  });
  let sealed = null;
  // A SEALING THAT FAILED IS SAID SO (kanban #5095): { ok, why } - it was a bare false the sign-in ignored, and the node page then had no wallet
  const prepare = async () => {
    const p = pairing(); if (!p || !p.seedHex) return { ok: false, why: 'no signed-in wallet to seal' };
    try { sealed = await sealWallet(walletKeyCookie(win.document, { secure: win.location.protocol === 'https:' || win.location.hostname === 'localhost' || win.location.hostname.endsWith('.localhost') }),
      { seed: p.seedHex, nwc: p.nwc || null, nodes: p.nodes || [] }); } catch (e) { sealed = null; return { ok: false, why: `the wallet could not be sealed for the node: ${(e && e.message) || e}` }; }
    return sealed ? { ok: true } : { ok: false, why: 'the wallet could not be sealed for the node' };
  };
  const go = () => false;
  const handover = () => ({ wallet: new URL('wallet.html', win.location.href).href, login: loginAddress(win.location), ...(sealed ? { walletSealed: sealed } : {}) });
  const pairOpener = () => {
    const p = pairing(); if (!p || !p.seedHex || !win.opener) return false;
    let sent = 0;
    // the frame that opened this popup on the player's tap (storage access refused), else the frames of the page that opened it
    try { win.opener.postMessage(pairedMessage(p), self); sent++; } catch { /* not ours */ }
    try { for (let i = 0; i < win.opener.frames.length; i++) { win.opener.frames[i].postMessage(pairedMessage(p), self); sent++; } } catch { /* the opener went away */ }
    setTimeout(() => { try { win.close(); } catch { /* not ours to close */ } }, 50);
    return sent > 0;
  };
  return { on: true, pairOnly, go, prepare, handover, pairOpener };
}
