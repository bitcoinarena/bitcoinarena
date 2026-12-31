// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE STAGE (kanban #5414): the login page stays in the address bar and shows the lobby of the node it checked in a frame. One way of two: 'move' goes to the node's page as ever, 'stage' is
// this one. The frame is https://<node>/site/verify-sw.html, the same page a move opens; it takes only a pocket's hand-over there, so no seed and no wallet connection ever goes this way.
//
// WHAT THE LOBBY MAY SAY TO THE LOGIN PAGE: window.parent.postMessage(m, <the login page's origin>), m exactly one of
//   { t: 'arena-stage/1', ask: 'login', why }      back to the sign-in; `why` one of STAGE_WHY:
//        'logout'   the player logged out. The lobby has forgotten its own login first; the login page forgets the one it remembers
//        'again'    the player wants to sign in again
//        'release'  a new release is out: the node is checked again
//        'sats'     "Sign in" at the test sats
//        'guard'    the guard stopped, or lost its list
//   { t: 'arena-stage/1', ask: 'place', search }   where the player is: the lobby's own search part, '' or '?...' of at most STAGE_PLACE_MAX characters out of [A-Za-z0-9_=&%.,-], the form
//        verify-sw.html takes. Kept for this tab and handed back as `search` in the next hand-over to the same node; '' takes it away, and so does a log-out
//   { t: 'arena-stage/1', ask: 'play', on, framed }   a game runs (`on` true) or not (false); `framed` true: it is framed in the lobby, else its own page takes this frame. While on, and after a game
//        that took this frame until the stage closes, the back key moves the login page only (kanban #8110, stage-back.js)
//   { t: 'arena-stage/1', ask: 'pocket', print }   the lobby's tab took a pocket back (kanban #8110): `print` its stagePocketPrint, 16 hex, never the seed. `ok` says the form is right, not that it is kept
//   { t: 'arena-stage/1', ask: 'born', print, federation, n }   the first point of that pocket (kanban #8375): `n` items of that federation's history; 0: void, the player reads everything again
// THE ANSWER, to that frame at the node's origin only:
//   { t: 'arena-stage-answer/1', ask, ok: true }   or   { t: 'arena-stage-answer/1', ask, ok: false, why }   why: 'reason' | 'search' | 'play' | 'pocket' | 'born' | 'ask'
//   After an answered 'login' the frame is taken away: the lobby does nothing more. Messages of any other window or origin are neither acted on nor answered.

import { stageBack } from './stage-back.js';   // kanban #8110

export const STAGE_ASK = 'arena-stage/1';
export const STAGE_ANSWER = 'arena-stage-answer/1';
export const STAGE_WHY = Object.freeze(['logout', 'again', 'release', 'sats', 'guard']);
export const STAGE_PLACE_MAX = 512;
export const STAGE_PLACE_KEY = 'arena.login.place';
export const STAGE_NODE_KEY = 'arena.login.staged';   // the node whose lobby this tab shows
export const STAGE_SENTENCE = 'We never ask for your words here.';
/** What the frame may do, at whatever address it goes on to: the node, which holds these rights, chooses that address, and Next Block is played at the hosting seat's own. What the lobby gives on to a game (index.html, #arena-play-frame) and the screen lock it takes itself; not given here, a game lacks it too. */
export const STAGE_ALLOW = Object.freeze(['fullscreen', 'autoplay', 'clipboard-write', 'screen-wake-lock']);

const placeOk = (s) => typeof s === 'string' && s.length <= STAGE_PLACE_MAX && (s === '' || /^\?[\w=&%.,-]*$/.test(s));

// what is kept of the shown node: its id and address, nothing else
const nodeOf = (k) => (k && typeof k.node === 'string' && /^[0-9a-f]{64}$/.test(k.node) && typeof k.endpoint === 'string' && new URL(k.endpoint).protocol === 'https:' ? { node: k.node, endpoint: k.endpoint } : null);

/** Where the login page goes when the lobby asks for the sign-in: its own address, never one the lobby names. */
export function stageLoginAddress(loc, why) {
  const q = new URLSearchParams(loc.search);
  for (const k of ['returned', 'via', 'logout']) q.delete(k);
  if (why === 'logout') q.set('logout', '1');
  const s = q.toString();
  return `${loc.origin}${loc.pathname}${s ? `?${s}` : ''}`;
}

/**
 * The stage of one login page. `win` its window.
 *   placeAt(base)            the search part kept for this node, or ''
 *   show({ url, handover, node, pocketTaken, pocketBorn })  the frame in place of the page. false, and nothing is shown, when the hand-over is not a pocket's or holds a secret. A shown node is kept for this tab:
 *                            everything its round keeps in this browser lies at that node's origin, so a reload has to open the same node
 *                            pocketTaken(print): called when the lobby says its tab took that pocket back; pocketBorn({ print, federation, n }): its first point
 *   nodeKept()               that node ({ node, endpoint }), or null. A log-out takes it away
 *   close()                  takes the frame away; nothing it says counts any more
 */
export function createStage({ win }) {
  const doc = win.document, back = stageBack({ win });
  let box = null, frame = null, origin = null, taken = null, born = null;
  const kept = () => { try { const k = JSON.parse(win.sessionStorage.getItem(STAGE_PLACE_KEY) || 'null'); return k && placeOk(k.search) ? k : null; } catch { return null; } };
  const keep = (search) => { try { if (search) win.sessionStorage.setItem(STAGE_PLACE_KEY, JSON.stringify({ origin, search })); else win.sessionStorage.removeItem(STAGE_PLACE_KEY); } catch { /* storage blocked: the lobby opens at its start */ } };
  const keepNode = (n) => { try { const k = nodeOf(n); if (k) win.sessionStorage.setItem(STAGE_NODE_KEY, JSON.stringify(k)); else win.sessionStorage.removeItem(STAGE_NODE_KEY); } catch { /* storage blocked: a reload picks as before */ } };
  const nodeKept = () => { try { return nodeOf(JSON.parse(win.sessionStorage.getItem(STAGE_NODE_KEY) || 'null')); } catch { return null; } };
  const placeAt = (base) => { const k = kept(); return k && k.origin === new URL(base).origin ? k.search : ''; };
  const close = () => {
    win.removeEventListener('message', heard);
    back.off();
    if (box) box.remove();
    box = null; frame = null; origin = null; taken = null; born = null;
    doc.body.classList.remove('staged');
  };
  // ONLY THIS FRAME'S WINDOW, AT THE NODE'S ORIGIN: a frame that went on to another site keeps its window, and a frame inside the lobby may have the node's origin
  function heard(ev) {
    if (!frame || ev.source !== frame.contentWindow || ev.origin !== origin) return;
    const m = ev.data;
    if (!m || typeof m !== 'object' || m.t !== STAGE_ASK) return;
    const ask = m.ask === 'login' || m.ask === 'place' || m.ask === 'play' || m.ask === 'pocket' || m.ask === 'born' ? m.ask : null;
    const no = ask === null ? 'ask' : ask === 'login' && !STAGE_WHY.includes(m.why) ? 'reason' : ask === 'place' && !placeOk(m.search) ? 'search' : ask === 'play' && typeof m.on !== 'boolean' ? 'play' : (ask === 'pocket' || ask === 'born') && !(typeof m.print === 'string' && /^[0-9a-f]{16}$/.test(m.print)) ? ask
      : ask === 'born' && !(typeof m.federation === 'string' && /^[0-9a-f]{64}$/.test(m.federation) && Number.isSafeInteger(m.n) && m.n >= 0) ? 'born' : null;
    try { ev.source.postMessage({ t: STAGE_ANSWER, ask, ok: !no, ...(no ? { why: no } : {}) }, origin); } catch { /* that page is gone */ }
    if (no) return;
    if (ask === 'place') { keep(m.search); return; }
    if (ask === 'play') { back.say(m.on, m.framed === true); return; }
    if (ask === 'pocket') { if (taken) Promise.resolve(taken(m.print)).catch(() => {}); return; }
    if (ask === 'born') { if (born) Promise.resolve(born({ print: m.print, federation: m.federation, n: m.n })).catch(() => {}); return; }
    if (m.why === 'logout') { keep(''); keepNode(null); }
    close();
    win.location.replace(stageLoginAddress(win.location, m.why));
  }
  const show = ({ url, handover, node, pocketTaken = null, pocketBorn = null }) => {
    if (!handover || handover.pocket !== 1 || 'seed' in handover || 'nwc' in handover) return false;
    // kanban #8110: the pocket's own seed, kept by the login page for the frame - 64 hex or nothing is shown
    if ('pocketSeed' in handover && !(typeof handover.pocketSeed === 'string' && /^[0-9a-f]{64}$/.test(handover.pocketSeed))) return false;
    // kanban #8110, #8306: the player's public key only with the pocket's seed; other pockets, one to eight, only with that key; all 64 hex
    const h64 = (h) => typeof h === 'string' && /^[0-9a-f]{64}$/.test(h);
    if ('pocketPlayer' in handover && !(h64(handover.pocketPlayer) && h64(handover.pocketSeed))) return false;
    if ('pocketMore' in handover && !('pocketPlayer' in handover && Array.isArray(handover.pocketMore) && handover.pocketMore.length >= 1 && handover.pocketMore.length <= 8 && handover.pocketMore.every(h64))) return false;
    close();
    const u = new URL(url), el = (tag, id, text) => { const e = doc.createElement(tag); if (id) e.id = id; if (text) e.textContent = text; return e; };
    origin = u.origin; taken = pocketTaken; born = pocketBorn;
    // the strip and the frame stand one under the other, never over one another: whatever the node draws ends below the strip
    box = el('div', 'stage');
    const strip = el('div', 'stage-strip');
    strip.append(el('b', 'stage-node', u.host), el('span', 'stage-words', STAGE_SENTENCE));
    frame = el('iframe', 'stage-frame');
    frame.title = 'Your lobby';
    frame.setAttribute('allow', STAGE_ALLOW.map((f) => `${f} *`).join('; '));
    frame.referrerPolicy = 'strict-origin';   // the node's page takes a hand-over only from a login page the browser names (kanban #6937)
    frame.src = url;
    frame.addEventListener('load', back.loaded);
    box.append(strip, frame);
    win.addEventListener('message', heard);
    doc.body.classList.add('staged');
    doc.body.append(box);
    keepNode(node);
    return true;
  };
  return { show, close, placeAt, nodeKept };
}
