// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE LOGIN PAGE'S SIDE OF THE WALLET FRAME (kanban #4895), on by default on testnet since protocol 42 (kanban #5152; ?pocket=0 opts out,
// kept in this browser as arena.pocket = 0; ?pocket=1 opts in again); never on mainnet. The login page's origin is the trusted origin: wherever it is hosted (GitHub Pages, the player's own copy), it hands
// that origin to the node page and answers the wallet frames of that origin only.
//
// SAME TAB (owner 2026-12-14): this tab moves to the node's /site/ as today. A frame of the login origin inside the node's page has its storage
// partitioned by the top site, so it starts empty at every node; it reaches the login origin's OWN cookie instead (third-party cookies where
// the browser allows them, else the Storage Access API on the player's first paid tap, which lands in the frame). That cookie holds only a
// WALLET KEY; the seed, NWC and the verified nodes travel sealed under it in the hand-over (the node keeps only ciphertext it cannot open).
// The cookie goes nowhere but the trusted origin's own server - which serves the wallet code anyway, so no new party is trusted.
// Where the browser refuses storage access, the opener/popup path stays: the frame opens this page as a popup (?pair=1) on that same tap.
import { pairingAnswer, pairedMessage, walletOriginOf, WALLET_KEY_COOKIE, walletKeyOf, sealWallet } from './wallet-frame.js';
import { decodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { runsPocketRule } from '../../arena-protocol/src/constants.js';
import { toHex } from '../../arena-protocol/src/hash.js';

export const POCKET_FLAG_KEY = 'arena.pocket';

/**
 * THE WALLET PART OF THE HAND-OVER (kanban #4895 part 4, review #4916 F1b): with the pocket flag on the node's page gets NO seed and NO wallet
 * connection - only the mark that it runs on a pocket (its own session seed, the wallet frame of this origin holding the rest); off, as before.
 */
export function handoverWallet({ on, seedHex, nwc = null }) {
  if (on) return { pocket: 1 };
  return { seed: String(seedHex), ...(nwc ? { nwc } : {}) };
}

/** How far ahead, and how many of the chosen node's rounds, the login page reads to decide the pocket (kanban #5412). */
export const POCKET_LOOK_AHEAD_MS = 36 * 3600 * 1000;
export const POCKET_ROUNDS_READ = 8;
/** At most this many listed rounds decide the pocket; a node that lists more keeps the seed hand-over (kanban #6065). */
export const POCKET_ROUNDS_MOST = 64;

/**
 * THE POCKET ONLY WHERE ITS ROUNDS ARE (kanban #5412, decision (a1) 2026-12-18): the seats sign a pocket ticket only on rounds of protocol 42
 * or later, and a day's rounds keep the protocol of their grid - so during a roll, and on the day after it, a node offers 41 rounds only. With
 * the pocket on, such a node's tab holds no seed and no money of its own, and no paid entry could be made there. So the flag alone does not
 * decide: the pocket goes to the node only when every one of its listed rounds (within POCKET_LOOK_AHEAD_MS; read POCKET_ROUNDS_READ at a time, kanban #6065)
 * runs the pocket rule (kanban #6026: one 41 round among them keeps the seed); else the seed is handed over as before the pocket. A round counts only by its contract read from the node, whose bytes
 * must hash to the id it is listed under. `readJson(url)`, `readBytes(url)` the page's bounded readers. -> { on, why, round?, protocol? }
 */
export async function pocketForNode({ base, readJson, readBytes, decode = decodeRoundContract, idOf = roundIdOf, most = POCKET_ROUNDS_READ }) {
  let listed = null; try { listed = await readJson(`${base}/rounds?next=1&ahead=${POCKET_LOOK_AHEAD_MS}`); } catch { listed = null; }
  const rows = ((listed && Array.isArray(listed.rounds)) ? listed.rounds : []).filter((r) => r && /^[0-9a-f]{64}$/.test(String(r.id)));
  if (!rows.length) return { on: false, why: 'the node lists no round' };
  if (rows.length > POCKET_ROUNDS_MOST) return { on: false, why: `the node lists ${rows.length} rounds, more than are read` };
  const readOne = async (r) => {
    let b = null; try { b = await readBytes(`${base}/round?id=${r.id}`); } catch { b = null; }
    let c = null; try { c = b ? decode(b) : null; } catch { c = null; }
    return c && toHex(idOf(c)) === r.id ? { id: r.id, protocol: Number(c.protocolVersion) } : null;
  };
  // kanban #6065: EVERY LISTED ROUND, not the first `most`. The list is sorted by start: once Next Block and Rock Paper Scissors run at 42 all day,
  // the first 8 can all be theirs while Up or Down (41) and Orange Pill Run (40) stand behind them - the pocket went on and could pay neither.
  // `most` at a time, and no more once one is found that takes no pocket.
  const read = [];
  for (let i = 0; i < rows.length; i += most) {
    read.push(...await Promise.all(rows.slice(i, i + most).map(readOne)));
    if (!read.every((x) => x && runsPocketRule(x.protocol))) break;
  }
  // kanban #6026: EVERY round read must take the pocket. A node that lists today's 41 rounds beside the next day's 42 grid (posted a day
  // ahead) keeps the seed hand-over: a pocket tab holds no seed and could pay none of today's rounds (12-21: every paid entry refused).
  const all = read.length > 0 && read.every((x) => x && runsPocketRule(x.protocol));
  if (all) return { on: true, why: null, round: read[0].id, protocol: read[0].protocol };
  const seen = read.filter(Boolean).map((x) => x.protocol);
  return { on: false, why: seen.length ? `the node's rounds run protocol ${[...new Set(seen)].join(', ')}` : 'no round of the node read' };
}

/**
 * Is the pocket flow on in this browser? ON BY DEFAULT ON TESTNET with protocol 42 (owner decision 2026-12-17, kanban #5152): no ?pocket=1
 * needed. The opt-out stays: ?pocket=0 turns it off and is kept in this browser (arena.pocket = '0'), ?pocket=1 turns it on again. Mainnet: off,
 * whatever is asked or kept (unchanged).
 */
export function pocketFlag({ search, store, testnet }) {
  if (!testnet) return false;
  const q = new URLSearchParams(search || '').get('pocket');
  try { if (q === '1') store.set(POCKET_FLAG_KEY, '1'); else if (q === '0') store.set(POCKET_FLAG_KEY, '0'); } catch { /* this visit only */ }
  if (q === '1') return true;
  if (q === '0') return false;
  let kept = ''; try { kept = store.get(POCKET_FLAG_KEY) || ''; } catch { kept = ''; }
  return kept !== '0';
}

/** The login page's own address without its fragment and pair/logout words: what the node page opens as the pairing popup. */
export function loginAddress(loc) {
  const u = new URL(String(loc.href)); u.hash = '';
  for (const k of ['pair', 'logout', 'returned', 'via']) u.searchParams.delete(k);
  return u.href;
}

/** The wallet key: kept in this origin's cookie (SameSite=None so the frame inside a node's page can read it; 30 days), made once. */
export function walletKeyCookie(doc, { random = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n)), secure = true } = {}) {
  const had = walletKeyOf(doc.cookie);
  if (had) return had;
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
 * Install the login page's side. `win` the window; `pairing()` -> { seedHex, nwc, nodes, federation } or null; `on` the flag. Returns:
 *   prepare()   (after sign-in) the wallet key made or read, the wallet sealed under it for the hand-over: { ok, why };
 *   handover()  what the hand-over carries for the frame: { wallet: <wallet.html at this origin>, login: <this page>, walletSealed };
 *   pairOnly    this page is the pairing popup (?pair=1 with an opener);
 *   pairOpener() hands the seed to the opener (the frame that opened it) and its frames, our origin as target, then closes.
 */
export function installPocket({ win = globalThis.window, pairing, on }) {
  const self = walletOriginOf(win.location.href);
  const q = new URLSearchParams(win.location.search);
  const pairOnly = !!(on && q.get('pair') === '1' && win.opener);
  if (!on) return { on: false, pairOnly: false, handover: () => ({}), prepare: async () => ({ ok: false, why: 'the wallet frame is off' }), pairOpener: () => false };
  // the frames of this origin inside a verified node's page ask over top.opener
  win.addEventListener('message', (ev) => {
    const a = pairingAnswer(ev, { selfOrigin: self, pairing });
    if (a && ev.source) { try { ev.source.postMessage(a, self); } catch { /* that frame is gone */ } }
  });
  let sealed = null;
  let extra = {};
  // A SEALING THAT FAILED IS SAID SO (kanban #5095): { ok, why } - it was a bare false the sign-in ignored, and the node page then had no wallet
  const prepare = async (more = {}) => {
    const p0 = pairing(); if (!p0 || !p0.seedHex) return { ok: false, why: 'no signed-in wallet to seal' };
    extra = { ...extra, ...more }; const p = { ...p0, ...extra };
    try { sealed = await sealWallet(walletKeyCookie(win.document, { secure: win.location.protocol === 'https:' || win.location.hostname === 'localhost' || win.location.hostname.endsWith('.localhost') }),
      { seed: p.seedHex, nwc: p.nwc || null, nodes: p.nodes || [], federation: p.federation || null }); } catch (e) { sealed = null; return { ok: false, why: `the wallet could not be sealed for the node: ${(e && e.message) || e}` }; }
    return sealed ? { ok: true, why: null } : { ok: false, why: 'the wallet could not be sealed for the node' };
  };
  const handover = () => ({ wallet: new URL('wallet.html', win.location.href).href, login: loginAddress(win.location), ...(sealed ? { walletSealed: sealed } : {}) });
  const pairOpener = () => {
    const p0 = pairing(); if (!p0 || !p0.seedHex || !win.opener) return false;
    // the wallet key from this origin's cookie too: the frame opens the sealed wallet the hand-over left at the node with it (its federation)
    const p = { ...p0, ...extra, walletKey: walletKeyOf(win.document.cookie) };
    let sent = 0;
    // the frame that opened this popup on the player's tap (storage access refused), else the frames of the page that opened it
    const msg = pairedMessage(p);
    try { win.opener.postMessage(msg, self); sent++; } catch { /* not ours */ }
    try { for (let i = 0; i < win.opener.frames.length; i++) { win.opener.frames[i].postMessage(msg, self); sent++; } } catch { /* the opener went away */ }
    setTimeout(() => { try { win.close(); } catch { /* not ours to close */ } }, 50);
    return sent > 0;
  };
  return { on: true, pairOnly, prepare, handover, pairOpener };
}
