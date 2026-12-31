// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE LOGIN PAGE'S SIDE OF THE WALLET FRAME (kanban #4895), on testnet only when asked for (?pocket=1, for
// that visit alone; kanban #7592, #6937); never on mainnet. The login page's origin is the trusted origin: wherever it is hosted (GitHub Pages, the player's own copy), it hands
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
export function handoverWallet({ on, seedHex, nwc = null, free = null }) {
  if (on) return { pocket: 1, ...(POCKET_FREE.includes(free) ? { free } : {}) };
  return { seed: String(seedHex), ...(nwc ? { nwc } : {}) };
}

/**
 * NO GAME FOR SATS, AND NO SEED EITHER (kanban #6586, #6144; the owner 2026-12-25: the seed is never handed to a node again). With the pocket on, a node whose rounds no pocket can pay was
 * handed the seed, so a node got the whole wallet by the list it showed. Now the hand-over stays the pocket's, with one word: `norounds` - no node has such a round now; `paused` - games for
 * sats are switched off. The wallet stays at the login page's origin, collects and pays out as ever; only a stake is refused, in the lobby's words (pocket-lobby.js POCKET_FREE_WORDS).
 */
export const POCKET_FREE = Object.freeze(['norounds', 'paused']);
/** So many other nodes are asked for rounds a pocket can pay before the player is told that there are none. */
export const POCKET_OTHER_NODES = 3;
/**
 * ANOTHER NODE WHOSE ROUNDS A POCKET CAN PAY: `nodes` the verified ones [{ node, endpoint }] besides the one chosen; `check(n)` the check a click runs -> { ok, base, ... }; `fits(base)`
 * pocketForNode's answer. POCKET_OTHER_NODES are asked at once, the first in the list's order that passes both is taken. -> { n, c, pf } or null
 */
export async function pocketNodeElsewhere({ nodes, check, fits }) {
  const got = await Promise.all(nodes.slice(0, POCKET_OTHER_NODES).map(async (n) => { try { const c = await check(n); if (!c || !c.ok) return null; const pf = await fits(c.base); return pf && pf.on ? { n, c, pf } : null; } catch { return null; } }));
  return got.find(Boolean) || null;
}

/**
 * THE SWITCH (kanban #5414), one word for each network; a network without one has no pocket, whatever is asked - mainnet has none (kanban #7234, #5240). `asked`: only by ?pocket=1, for that
 * visit alone; under `new-chrome` and `paused` the link counts for nothing. `new-chrome`: for wallets made from then on in Chrome, which have no older copy at a node, and for those that run on one already. `on`: for every sign-in. `paused`: the way back - the wallet stays where it is, there are free games only; never the seed to a node.
 * Under `new-chrome` another browser never gets a pocket for a wallet that runs on one, and never hands its seed over: it is told to open it in Chrome.
 */
export const POCKET_SWITCH = Object.freeze({ testnet4: 'new-chrome' });
/**
 * THE SAFARI WORD (kanban #5414, #8110): may a browser for which canStage is true (below) show the lobby in a frame of the login page, and then count like Chrome for the switch above? `'off'`:
 * never on, such a browser stays what it is without it. `'on'`. `'paused'`, the way back: who has a pocket there keeps it, in the frame, and a wallet made now takes the way of before. Once it was
 * `'on'` in a public page it is set to `'paused'`, never back to `'off'`. This line alone decides it, for a build - no address, no storage and no other word does; Chrome and every browser that can
 * run neither way never read it. Only stageWay and stageNew (below) read it, and any other value counts as `'off'`.
 */
export const POCKET_STAGE = 'off';
export const POCKET_WORDS = Object.freeze(['asked', 'new-chrome', 'on', 'paused', 'all-paused']);
/** The words under which a wallet that runs on a pocket has only free games. */
// NOT TO BE USED YET (kanban #5414): under 'paused' a wallet this browser has no note of is asked for at one relay, and that relay's "nothing there" hands its seed to the node's page, in Chrome too
export const POCKET_PAUSED = Object.freeze(['paused', 'all-paused']);
/** Where the login page notes that a wallet runs on a pocket: from then on it does in this browser, whatever the switch says to others - it never goes back to a second copy at a node. */
export const POCKET_RUNS_KEY = 'arena.login.pocket.';
/** Chrome and the browsers built on it, by what they say of themselves; not on an iPhone or iPad, where every browser is Safari's engine. */
export const isChromium = (nav = globalThis.navigator) => !!(nav && nav.userAgentData && Array.isArray(nav.userAgentData.brands) && nav.userAgentData.brands.some((b) => b && b.brand === 'Chromium'));
/** Can this browser show the lobby in a frame of the login page (verify-stage.js), and is it not Chrome? By what it has: https, ancestorOrigins (the node's page sees who frames it), a service worker, Web Locks (without them no pocket seed is made, stage-pocket-seed.js). */
export const canStage = (win) => !!(win && win.location && win.location.protocol === 'https:' && win.location.ancestorOrigins && win.navigator && win.navigator.serviceWorker && win.navigator.locks && typeof win.navigator.locks.request === 'function' && !isChromium(win.navigator));
/** Does this browser show the lobby in that frame? Under the Safari word `'on'` and `'paused'`. */
export const stageWay = (win, word = POCKET_STAGE) => (word === 'on' || word === 'paused') && canStage(win);
/** Does a wallet made now in this browser count like one made in Chrome? Only under `'on'`. */
export const stageNew = (win, word = POCKET_STAGE) => word === 'on' && canStage(win);
/**
 * Does THIS wallet run on a pocket? `made` it was made on this page just now, `runs` it was on one here before, `asked` ?pocket=1 on this visit, `relay` what the relay says of it (wallet-point.js
 * pocketWord). `stage` a wallet made now in this browser counts like one made in Chrome, as it can run one in a frame (stageNew). `on` and `all-paused`: every wallet does. `new-chrome` and `paused`, its way back: those that run on one and the ones made in Chrome from now on. The others still hand their
 * seed over until the word is `on`: only a wallet the relay SAYS has never been on a pocket ('none'), or one made just now in another browser. `relay` null: it did not answer, and that moves
 * no wallet to a pocket: it goes on as before the switch, which hands its seed to the node (walletSays below names the price). Not asked at all: a pocket. `all-paused` is for after `on` only: before it, it would move every wallet.
 */
export function pocketForWallet({ word = POCKET_SWITCH.testnet4, asked = false, made = false, runs = false, chromium = false, stage = false, relay = undefined }) {
  if (word === 'on' || word === 'all-paused') return true;
  if (word !== 'new-chrome' && word !== 'paused') return !!asked;
  return runs || (made ? chromium || stage : relay === 'runs' || relay === undefined);
}
/** What this browser notes of a wallet under POCKET_RUNS_KEY: '1' it runs on a pocket; 'new' it was made for one, and the relay does not know yet; 'old' the relay said once that it runs on none. */
export const runsOf = (note) => note === '1' || note === 'new';
/**
 * MAY THIS WALLET GO TO A NODE NOW, AND HOW (kanban #5414)? `stage` this browser can run a pocket in a frame (stageWay), `stageNew` a wallet made now in it goes on one (stageNew). `note` this browser's (above), `says(ms)` and `tell(ms)` the relay (wallet-point.js pocketWord). A wallet not known here is asked for
 * at the relay, with the short wait: silent, it goes on as before the switch and nothing new is noted. A wallet made for a pocket goes only when the relay keeps that word: else his next browser
 * would hand its seed over. Under `new-chrome` and `paused` ?pocket=1 counts for nothing: a test link moves no wallet for good. -> { on, note: what to note, or null } or { stop: the player's words }: then no seed goes, no pocket is made and nothing is noted but `new`
 */
export async function walletSays({ word = POCKET_SWITCH.testnet4, asked = false, made = false, note = null, chromium = false, stage = false, stageNew = stage, says, tell }) {
  const who = { word, asked, made, runs: runsOf(note), chromium, stage: stageNew }, staged = word === 'new-chrome' || word === 'paused';
  
  // A WALLET NOT MADE NOW AND WITHOUT A NOTE OF A POCKET IS ASKED FOR AT THE RELAY, IN EVERY BROWSER (kanban #5414): only 'runs' moves it.
  // THE PRICE: a wallet that runs on a pocket, opened in a browser without its note (a second browser, the same one after its data was cleared, a framed lobby), hands its seed over as before
  // the switch when the one relay says "nothing there" wrongly OR does not answer within 3 s. One relay is no gate for a sign-in: no answer moves nothing and notes nothing new.
  let relay; if (staged && !who.made && !who.runs) { relay = await says(3000).catch(() => null); if (relay === null && note === 'old') relay = 'none'; }
  if (word === 'new-chrome' && !chromium && !stage && relay === 'runs') return { stop: 'This wallet lives in the browser where you made it (Chrome, Edge or Brave on a computer or Android). Open it there to play for sats.' };
  const on = pocketForWallet({ ...who, relay });
  if (!on) return { on, note: relay === 'none' ? 'old' : null };
  const isNew = staged && (made || note === 'new');
  const told = tell().catch(() => false);   // at every hand-over: it writes only where the word is not there
  if (isNew && !(await told)) return { stop: 'We could not set up your wallet just now. Try again in a moment.', note: 'new' };
  return { on, note: word === 'asked' ? null : '1' };
}

/** How far ahead, and how many of the chosen node's rounds, the login page reads to decide the pocket (kanban #5412). */
export const POCKET_LOOK_AHEAD_MS = 36 * 3600 * 1000;
export const POCKET_ROUNDS_READ = 8;
/** At most this many of a node's listed rounds are read for one a pocket can pay. */
export const POCKET_ROUNDS_MOST = 64;
/** A paid game counts as playable from a pocket when a round of the pocket rule starts this soon (Up or Down: every 15 minutes). */
export const POCKET_SOON_MS = 60 * 60 * 1000;
/** A listed round still counts this long after its entry close: a device clock may be fast (the seats let a ticket's time be off by as much), and one just closed has the next behind it. */
export const POCKET_CLOCK_MS = 2 * 60 * 1000;

/**
 * THE POCKET ONLY WHERE ITS ROUNDS ARE (kanban #5412, decision (a1) 2026-12-18): the seats sign a pocket ticket only on rounds of protocol 42
 * or later, and a day's rounds keep the protocol of their grid - so during a roll, and on the day after it, a node offers 41 rounds only. With
 * the pocket on, such a node's tab holds no seed and no money of its own, and no paid entry could be made there. So the flag alone does not
 * decide: the node must have a paid round of the pocket rule soon (within POCKET_LOOK_AHEAD_MS, read POCKET_ROUNDS_READ at a time);
 * else another node is asked, and no seed is handed over (POCKET_FREE). A round counts only by its contract read from the node, whose bytes
 * must hash to the id it is listed under. `readJson(url)`, `readBytes(url)` the page's bounded readers. -> { on, why, round?, protocol? }
 */
export async function pocketForNode({ base, readJson, readBytes, decode = decodeRoundContract, idOf = roundIdOf, most = POCKET_ROUNDS_READ, nowMs = Date.now() }) {
  let listed = null; try { listed = await readJson(`${base}/rounds?next=1&ahead=${POCKET_LOOK_AHEAD_MS}`); } catch { listed = null; }
  const rows = ((listed && Array.isArray(listed.rounds)) ? listed.rounds : []).filter((r) => r && /^[0-9a-f]{64}$/.test(String(r.id)));
  if (!rows.length) return { on: false, why: 'the node lists no round' };
  // asked twice: one read that does not come is no word about the node
  const readOne = async (r) => {
    let b = null; for (let i = 0; i < 2 && !b; i++) { try { b = await readBytes(`${base}/round?id=${r.id}`); } catch { b = null; } }
    let c = null; try { c = b ? decode(b) : null; } catch { c = null; }
    return c && toHex(idOf(c)) === r.id ? { id: r.id, protocol: Number(c.protocolVersion), pays: BigInt(c.stakeMsat || 0) > 0n, name: String((r.game && r.game.name) || toHex(c.gameId)), startMs: Number(c.startTimeMs), closeMs: Number(c.entryCloseMs) } : null;
  };
  // ONE GAME FOR SATS IS ENOUGH (kanban #6586, critic 2026-12-25). While the way out was the seed, every paid game had to have a round (#6065, #5414), as one without could not have been
  // paid; with no seed for anybody that refused every node because of a single game with its next round in five hours. A round fits that takes a stake by the pocket rule, can still be entered
  // and starts within POCKET_SOON_MS - by its entry close, not its start: a node lists a round as its next one until the entry closes, 45 to 80 s after the start (measured 2026-12-22); and
  // POCKET_CLOCK_MS more, for a device clock that is fast. A game without one is refused by the lobby alone, which looks again all the time (pocketOffers). Read until one fits
  const read = [];
  for (let i = 0; i < Math.min(rows.length, POCKET_ROUNDS_MOST); i += most) {
    read.push(...await Promise.all(rows.slice(i, Math.min(i + most, POCKET_ROUNDS_MOST)).map(readOne)));
    const fit = read.find((x) => x && runsPocketRule(x.protocol) && x.pays && x.closeMs > nowMs - POCKET_CLOCK_MS && x.startMs <= nowMs + POCKET_SOON_MS);
    if (fit) return { on: true, why: null, round: fit.id, protocol: fit.protocol };
  }
  const seen = read.filter(Boolean); if (!seen.length) return { on: false, why: 'no round of the node read' };
  return { on: false, why: `the node's rounds run protocol ${protocolsOf(seen)}: no paid round for a pocket soon${seen.length < read.length ? ', and one did not read' : ''}` };
}
const protocolsOf = (rows) => [...new Set(rows.map((x) => x.protocol))].join(', ');

/**
 * Is the pocket flow on in this browser? ONLY WHEN ASKED FOR, on testnet: ?pocket=1, for this visit alone (owner decision 2026-12-23: the pocket comes after the progress bars and
 * the fast games; kanban #7592). On by default (2026-12-17, kanban #5152) it went on by itself as soon as every paid game had a round of protocol 42, and in WebKit no game
 * opened by a tap on its tile: the wallet frame wants a tap of its own there. Nothing is kept in the browser (kanban #6937). Mainnet: off, whatever is asked (unchanged).
 */
export function pocketFlag({ search, store, testnet, word = POCKET_SWITCH.testnet4 }) {
  if (!testnet || !POCKET_WORDS.includes(word)) return false;
  const q = new URLSearchParams(search || '').get('pocket');
  try { if (store.get(POCKET_FLAG_KEY)) store.set(POCKET_FLAG_KEY, ''); } catch { /* no storage: nothing kept */ }
  return word !== 'asked' || q === '1';
}
/** An address's search without the pocket word: what the page goes on with, so the way back and the log out do not carry it into another visit. */
export function withoutPocket(search) { const q = new URLSearchParams(search || ''); q.delete('pocket'); const s = q.toString(); return s ? `?${s}` : ''; }

/** Where the login page keeps, for each wallet (its print), the federation it was first handed to a wallet frame with. */
export const MAIN_FEDERATION_KEY = 'arena.login.federation.', FEDERATION_GONE_MS = 7 * 86_400_000;
/** ... and the one it was last handed over with, a pocket or not: named again when no reading names one (kanban #7094). */
export const LAST_FEDERATION_KEY = 'arena.login.federation.last.';
/** The same over the login page's `store`: what is kept for the wallet `print` is read, and written again. */
export function keptFederation({ store, print, pick, open, idOf, takes, nowMs = Date.now() }) {
  const key = MAIN_FEDERATION_KEY + print, since = Number(store.get(`${key}.missed`)) || 0, r = mainFederation({ kept: store.get(key) || null, pick, open, idOf, takes, missedMs: since ? nowMs - since : 0 });
  // a wallet this browser has never handed over: which of several federations its sats are in is not known here
  if (!store.get(key) && open.filter((f) => f && f.status === 'OPEN' && (takes || (() => true))(String(f.federation).toLowerCase())).length > 1) r.elsewhere = true;
  if (r.keep) store.set(key, r.keep);
  if (r.missed) { if (!since) store.set(`${key}.missed`, String(nowMs)); } else if (since) store.set(`${key}.missed`, '');
  return r;
}
/**
 * THE FEDERATION A WALLET IS HANDED OVER WITH (kanban #7202). `pick` the one new money goes to now: another one from day to day, while the sats of a wallet lie in ONE. So the wallet keeps the
 * one it began with (`kept`) while that takes deposits; once it takes none the pick is named, with the kept one beside it as `before`: the frame goes on there until it is empty.
 * `open` the federations read just now { federation id hex, invite, status }, on the reviewed list; `missedMs` for how long none of them has named the kept one. -> { federation, before, keep,
 * missed? }, invites
 */
export function mainFederation({ kept = null, pick = null, open = [], idOf, takes = () => true, missedMs = 0 }) {
  const id = (i) => { try { return i ? toHex(idOf(i)) : null; } catch { return null; } }, was = id(kept);
  if (!was || was === id(pick)) return { federation: pick, before: null, keep: pick || kept };
  const now = open.find((f) => f && f.invite && String(f.federation).toLowerCase() === was);
  if (!pick) return { federation: kept, before: null, keep: kept };   // nothing read just now: where it was
  // not named this once is no word that it is gone: the frame is told where he was, and this page goes on remembering it for a week
  if (!now) return missedMs > FEDERATION_GONE_MS ? { federation: pick, before: null, keep: pick } : { federation: pick, before: kept, keep: kept, missed: true };
  return now.status === 'OPEN' && takes(was) ? { federation: now.invite, before: null, keep: now.invite } : { federation: pick, before: now.invite, keep: now.invite };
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
 *   way         how the lobby opens (verify-stage.js): 'move', or 'stage' where stageWay says so (kanban #5414, #8110); never read from an address or a storage;
 *   pairOnly    this page is the pairing popup (?pair=1 with an opener);
 *   pairOpener() hands the seed to the opener (the frame that opened it) and its frames, our origin as target, then closes.
 */
export function installPocket({ win = globalThis.window, pairing, on, way = 'move' }) {
  const self = walletOriginOf(win.location.href);
  const q = new URLSearchParams(win.location.search);
  const pairOnly = !!(on && q.get('pair') === '1' && win.opener);
  if (!on) return { on: false, pairOnly: false, handover: () => ({}), prepare: async () => ({ ok: false, why: 'the wallet frame is off' }), pairOpener: () => false };
  // the frames of this origin inside a verified node's page ask over top.opener
  win.addEventListener('message', (ev) => {
    // the wallet key too (kanban #5414): the frame opens the next hand-over's sealed wallet with it, whose ever account that is
    // and on the stage what the sealing knows, as pairOpener names it: this answer may reach the frame before the sealed wallet does, and it must know the federation, and that the wallet was made just now (kanban #8110)
    const a = pairingAnswer(ev, { selfOrigin: self, pairing: () => { const p = pairing(); return p && { ...p, ...(way === 'stage' ? { ...extra, made: fresh && fresh.seed === p.seedHex ? fresh.made : null } : {}), walletKey: walletKeyOf(win.document.cookie) }; } });
    if (a && ev.source) { try { ev.source.postMessage(a, self); } catch { /* that frame is gone */ } }
  });
  let sealed = null;
  let extra = {}, fresh = null;   // fresh: the latest sealing's word that its wallet was made just now, and that wallet's seed (kanban #8110)
  // A SEALING THAT FAILED IS SAID SO (kanban #5095): { ok, why } - it was a bare false the sign-in ignored, and the node page then had no wallet
  const prepare = async (more = {}) => {
    const p0 = pairing(); if (!p0 || !p0.seedHex) return { ok: false, why: 'no signed-in wallet to seal' };
    const { made = null, ...keep } = more;   // the mark of a new wallet is for this one sealing (kanban #6019)
    extra = { ...extra, ...keep }; const p = { ...p0, ...extra };
    try { sealed = await sealWallet(walletKeyCookie(win.document, { secure: win.location.protocol === 'https:' || win.location.hostname === 'localhost' || win.location.hostname.endsWith('.localhost') }),
      { seed: p.seedHex, nwc: p.nwc || null, nodes: p.nodes || [], federation: p.federation || null, before: p.before || null, elsewhere: !!p.elsewhere, made }); fresh = sealed ? { seed: p.seedHex, made } : null; } catch (e) { sealed = null; fresh = null; return { ok: false, why: `the wallet could not be sealed for the node: ${(e && e.message) || e}` }; }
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
  return { on: true, way, pairOnly, prepare, handover, pairOpener };
}
