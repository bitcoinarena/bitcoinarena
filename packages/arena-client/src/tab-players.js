// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
//
// EACH TAB IS A SEPARATE PLAYER, AND THE PAGE SAYS SO (kanban #3803, feedback #580): every new tab of one browser opened as another
// player - its own name and its own report list - beside the same balance, and nothing said why. The identity stays per tab by
// design (`tabSeed` in sessionStorage, join.js; one tab per phrase, the seed keeper in index.html); the ruling on #3803 is to say it
// plainly, not to change it. So each tab that plays keeps a small record in the browser's shared storage - its shown name, the first
// 16 hex of its identity key, the first 16 hex of its phrase (what the keeper's lock is named by) and when it last beat - and a tab
// that finds another live tab of another player names it in a notice. No network, no key, no wallet and no money path is touched.
//
// LIVE: a record that beat within TAB_PLAYER_LIVE_MS (the keeper's own 12 s), or one whose phrase lock is held now (`live(phrase)`):
// a hidden tab's timers are throttled to once a minute, but the lock it holds its phrase with stays held while it lives. A closed tab
// drops its record on pagehide; a crashed one stops beating, its lock goes with it, and its record is dropped by the next beat after
// TAB_PLAYER_KEEP_MS.

/** A tab's record is `TAB_PLAYER_KEY + <its instance id>`, in the browser's shared storage. */
export const TAB_PLAYER_KEY = 'arena.tab.player.';
export const TAB_PLAYER_BEAT_MS = 4000;
export const TAB_PLAYER_LIVE_MS = 12000;
export const TAB_PLAYER_KEEP_MS = 10 * 60 * 1000;
/** Where a tab keeps the notice it closed (the set of other players it named), in its own session storage. */
export const TAB_PLAYER_CLOSED_KEY = 'arena.tab.notice.closed';
/** The line beside the name in Settings: always there, so the rule can be found without a second tab open. */
export const TAB_PLAYER_HINT = 'Each tab of this browser is a separate player with its own name and reports. Your balance is shared.';

const HEX16 = /^[0-9a-f]{16}$/;
const recordOf = (text) => {
  let r = null;
  try { r = JSON.parse(text || 'null'); } catch { return null; }
  if (!r || typeof r !== 'object' || typeof r.name !== 'string' || !r.name || !HEX16.test(String(r.who)) || !Number.isFinite(Number(r.at))) return null;
  return { name: r.name.slice(0, 64), who: String(r.who), phrase: HEX16.test(String(r.phrase)) ? String(r.phrase) : '', at: Number(r.at) };
};
const keysOf = (store) => {
  const out = [];
  try { for (let i = 0; i < store.length; i++) { const k = store.key(i); if (k && k.startsWith(TAB_PLAYER_KEY)) out.push(k); } } catch { /* unreadable: none */ }
  return out;
};
const isLive = (r, now, live) => {
  if (Number(now) - r.at <= TAB_PLAYER_LIVE_MS) return true;
  if (typeof live !== 'function' || !r.phrase) return false;
  try { return !!live(r.phrase); } catch { return false; }
};

/**
 * THIS TAB BEATS: its record written again, and other tabs' records dead for TAB_PLAYER_KEEP_MS dropped. `tab` is this page load's
 * own id (a duplicated tab copies the session's ids, so not those); `who` and `phrase` 16 lowercase hex. A full store refuses the
 * write: then this tab is not named elsewhere, nothing else changes.
 */
export function beatTabPlayer(store, { tab, name, who, phrase = '', now, live = null } = {}) {
  if (!store || !tab || !name || !HEX16.test(String(who))) return false;
  for (const k of keysOf(store)) {
    if (k === TAB_PLAYER_KEY + tab) continue;
    const r = recordOf(store.getItem(k));
    if (!r || (Number(now) - r.at > TAB_PLAYER_KEEP_MS && !isLive(r, now, live))) { try { store.removeItem(k); } catch { /* left */ } }
  }
  try { store.setItem(TAB_PLAYER_KEY + tab, JSON.stringify({ name: String(name), who: String(who), phrase: HEX16.test(String(phrase)) ? String(phrase) : '', at: Number(now) })); return true; }
  catch { return false; }
}

/** THIS TAB GOES (pagehide): its own record only. */
export function leaveTabPlayer(store, tab) {
  if (!store || !tab) return;
  try { store.removeItem(TAB_PLAYER_KEY + tab); } catch { /* left: it stops being live by itself */ }
}

/** THE OTHER PLAYERS OPEN IN THIS BROWSER NOW: live records of other tabs whose identity is not this tab's, one per identity, by name. */
export function otherTabPlayers(store, { tab, who, now, live = null } = {}) {
  if (!store) return [];
  const seen = new Map();
  for (const k of keysOf(store)) {
    if (k === TAB_PLAYER_KEY + tab) continue;
    const r = recordOf(store.getItem(k));
    if (!r || r.who === who || !isLive(r, now, live)) continue;
    const had = seen.get(r.who);
    if (!had || r.at > had.at) seen.set(r.who, r);
  }
  return [...seen.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : (a.who < b.who ? -1 : 1)))
    .map((r) => ({ name: r.name, who: r.who }));
}

const listed = (names) => (names.length < 2 ? names.join('') : names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1]);

/**
 * THE NOTICE: '' while no other player is open in this browser. `key` names the set of other players, so a notice closed for one tab
 * comes back when another player opens.
 */
export function tabPlayerNotice({ name, others } = {}) {
  const list = Array.isArray(others) ? others.filter((o) => o && o.name) : [];
  if (!name || !list.length) return { text: '', key: '' };
  const names = list.map((o) => o.name);
  const they = list.length === 1 ? 'Your other open tab plays as ' + names[0] : 'Your other open tabs play as ' + listed(names);
  return { text: 'This tab plays as ' + name + '. ' + they + ': each tab is a separate player with its own name and reports. Your balance is shared.',
    key: list.map((o) => o.who).sort().join(',') };
}

/** The Settings line beside the name: the rule, and the other players open now, if any. */
export function tabPlayerHint({ others } = {}) {
  const names = (Array.isArray(others) ? others : []).filter((o) => o && o.name).map((o) => o.name);
  if (!names.length) return TAB_PLAYER_HINT;
  return TAB_PLAYER_HINT + (names.length === 1 ? ' Your other open tab plays as ' : ' Your other open tabs play as ') + listed(names) + '.';
}
