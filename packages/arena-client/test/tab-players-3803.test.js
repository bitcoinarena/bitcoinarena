// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3803 (feedback #580): each new tab of one browser opened as another player - its own name and report list - beside the same
// balance, and nothing said so. The identity stays per tab (the user's ruling); the page now names the other open tabs' players in a
// notice that can be closed, and Settings says the rule beside the name. One tab alone: no notice. The other tab closes: the notice goes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as TP from '../src/tab-players.js';

const A = { name: 'brave-otter-0042', who: 'aaaaaaaaaaaaaaaa', phrase: '1111111111111111' };
const B = { name: 'calm-heron-0007', who: 'bbbbbbbbbbbbbbbb', phrase: '2222222222222222' };
const C = { name: 'able-fox-0100', who: 'cccccccccccccccc', phrase: '3333333333333333' };

function memStore() {
  const m = new Map();
  return { m, get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null, getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); } };
}

test('#3803 two tabs of two players: each names the other; one tab alone names nobody', () => {
  const s = memStore();
  TP.beatTabPlayer(s, { tab: 't1', ...A, now: 1000 });
  assert.deepEqual(TP.otherTabPlayers(s, { tab: 't1', who: A.who, now: 1000 }), [], 'one tab alone: nobody else');
  assert.equal(TP.tabPlayerNotice({ name: A.name, others: [] }).text, '');
  TP.beatTabPlayer(s, { tab: 't2', ...B, now: 2000 });
  const forA = TP.otherTabPlayers(s, { tab: 't1', who: A.who, now: 2000 });
  const forB = TP.otherTabPlayers(s, { tab: 't2', who: B.who, now: 2000 });
  assert.deepEqual(forA, [{ name: B.name, who: B.who }]);
  assert.deepEqual(forB, [{ name: A.name, who: A.who }]);
  assert.equal(TP.tabPlayerNotice({ name: A.name, others: forA }).text,
    'This tab plays as brave-otter-0042. Your other open tab plays as calm-heron-0007: each tab is a separate player with its own name and reports. Your balance is shared.');
  assert.equal(TP.tabPlayerNotice({ name: B.name, others: forB }).text,
    'This tab plays as calm-heron-0007. Your other open tab plays as brave-otter-0042: each tab is a separate player with its own name and reports. Your balance is shared.');
});

test('#3803 three tabs: both others named, in one line', () => {
  const s = memStore();
  for (const [t, p] of [['t1', A], ['t2', B], ['t3', C]]) TP.beatTabPlayer(s, { tab: t, ...p, now: 5000 });
  const others = TP.otherTabPlayers(s, { tab: 't2', who: B.who, now: 5000 });
  assert.equal(TP.tabPlayerNotice({ name: B.name, others }).text,
    'This tab plays as calm-heron-0007. Your other open tabs play as able-fox-0100 and brave-otter-0042: each tab is a separate player with its own name and reports. Your balance is shared.');
});

test('#3803 the other tab closes: its record goes and the notice with it', () => {
  const s = memStore();
  TP.beatTabPlayer(s, { tab: 't1', ...A, now: 1000 });
  TP.beatTabPlayer(s, { tab: 't2', ...B, now: 1000 });
  TP.leaveTabPlayer(s, 't2');
  assert.deepEqual(TP.otherTabPlayers(s, { tab: 't1', who: A.who, now: 1000 }), []);
  assert.ok(s.getItem(TP.TAB_PLAYER_KEY + 't1'), 'only the leaving tab\'s own record went');
});

test('#3803 a crashed tab stops counting after 12 s; a hidden tab that beats late still counts while it holds its phrase lock', () => {
  const s = memStore();
  TP.beatTabPlayer(s, { tab: 't2', ...B, now: 1000 });
  assert.equal(TP.otherTabPlayers(s, { tab: 't1', who: A.who, now: 1000 + 12000 }).length, 1);
  assert.equal(TP.otherTabPlayers(s, { tab: 't1', who: A.who, now: 1000 + 12001 }).length, 0, 'no beat for 12 s and no lock: gone');
  const held = new Set([B.phrase]);
  assert.equal(TP.otherTabPlayers(s, { tab: 't1', who: A.who, now: 1000 + 60000, live: (p) => held.has(p) }).length, 1, 'throttled hidden tab: its lock is held');
  // a dead record is dropped by the next beat after ten minutes, a held one is kept
  TP.beatTabPlayer(s, { tab: 't1', ...A, now: 1000 + TP.TAB_PLAYER_KEEP_MS + 1, live: (p) => held.has(p) });
  assert.ok(s.getItem(TP.TAB_PLAYER_KEY + 't2'));
  held.clear();
  TP.beatTabPlayer(s, { tab: 't1', ...A, now: 1000 + TP.TAB_PLAYER_KEEP_MS + 1, live: (p) => held.has(p) });
  assert.equal(s.getItem(TP.TAB_PLAYER_KEY + 't2'), null);
});

test('#3803 the same identity in another load (a duplicated tab before the keeper drops it, a reload) is not another player', () => {
  const s = memStore();
  TP.beatTabPlayer(s, { tab: 't1', ...A, now: 1000 });
  TP.beatTabPlayer(s, { tab: 't1b', ...A, now: 1000 });
  assert.deepEqual(TP.otherTabPlayers(s, { tab: 't1', who: A.who, now: 1000 }), []);
  s.setItem(TP.TAB_PLAYER_KEY + 'junk', '{not json');
  assert.deepEqual(TP.otherTabPlayers(s, { tab: 't1', who: A.who, now: 1000 }), [], 'an unreadable record names nobody');
});

test('#3803 the notice\'s key changes with the set of other players; the Settings line names the rule always', () => {
  assert.notEqual(TP.tabPlayerNotice({ name: A.name, others: [B] }).key, TP.tabPlayerNotice({ name: A.name, others: [B, C] }).key);
  assert.equal(TP.tabPlayerHint({ others: [] }), 'Each tab of this browser is a separate player with its own name and reports. Your balance is shared.');
  assert.equal(TP.tabPlayerHint({ others: [B] }), TP.TAB_PLAYER_HINT + ' Your other open tab plays as calm-heron-0007.');
});

// ---------------------------------------------------------------- the page: index.html's ARENA_TAB_PLAYERS, two tabs on one shared store
const html = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const start = html.indexOf('window.ARENA_TAB_PLAYERS = (() => {');
const end = html.indexOf('\n      })();', start);
const pageSrc = start > 0 && end > start ? html.slice(start, end) + '\n      })();' : null;

// one browser: a shared store whose writes reach every OTHER tab as a storage event, as browsers do
function browser() {
  const tabs = [];
  const raw = memStore();
  const shared = { get length() { return raw.length; }, key: raw.key, getItem: raw.getItem,
    setItem: (k, v) => { const was = raw.getItem(k); raw.setItem(k, v); for (const t of tabs) if (t.store !== null) t.fire('storage', { key: k, oldValue: was, newValue: String(v) }, shared.writer); },
    removeItem: (k) => { raw.removeItem(k); for (const t of tabs) t.fire('storage', { key: k, oldValue: null, newValue: null }, shared.writer); } };
  const clock = { now: 10000 };
  const held = new Set();
  const open = (who) => {
    const on = {};
    const el = { textContent: '', children: [], onclick: null, cls: new Set(),
      classList: { add: (c) => el.cls.add(c), remove: (c) => el.cls.delete(c), toggle: (c, f) => (f ? el.cls.add(c) : el.cls.delete(c)), contains: (c) => el.cls.has(c) },
      appendChild: (c) => { el.children.push(c); }, setAttribute() {} };
    const session = memStore();
    session.setItem('arena.player.seed', who.phrase.repeat(4));
    const intervals = [];
    const tab = { store: shared, el, session, intervals, closed: false,
      fire: (name, e, from) => { if (tab.closed || from === tab) return; for (const fn of on[name] || []) fn(e); },
      shown: () => (el.cls.has('show') ? el.textContent : '') };
    const run = (fn) => { const was = shared.writer; shared.writer = tab; try { return fn(); } finally { shared.writer = was; } };
    tab.beat = () => run(() => intervals.forEach((f) => f()));
    tab.close = () => { run(() => (on.pagehide || []).forEach((fn) => fn({ persisted: false }))); tab.closed = true; held.delete(who.phrase); };
    const ARENACLIENT = { ...TP, tabIdentity: ({ storage }) => {
      const seed = storage.getItem('arena.player.seed'); if (!seed) throw new Error('no seed');
      const p = [A, B, C].find((x) => x.phrase === seed.slice(0, 16));
      return { name: p.name, pubkeyHex: p.who + '0'.repeat(48) };
    } };
    const window = { ARENA_BROWSER_STORE: () => shared, ARENA_CURVE: {}, sessionStorage: session,
      ARENA_SEED_KEEPER: { lockSeen: (hex) => held.has(String(hex).slice(0, 16)) },
      addEventListener: (n, fn) => { (on[n] = on[n] || []).push(fn); } };
    const ctx = { window, ARENACLIENT, sessionStorage: session, console: { log() {}, error() {} },
      document: { getElementById: (id) => (id === 'arena-tab-notice' ? el : null), createElement: () => ({ setAttribute() {}, onclick: null, textContent: '' }), createTextNode: (t) => ({ t }) },
      setInterval: (fn) => { intervals.push(fn); return intervals.length; }, clearInterval() {},
      Date: { now: () => clock.now }, crypto: { getRandomValues: (a) => { for (let i = 0; i < a.length; i++) a[i] = Math.floor(Math.random() * 256); return a; } },
      JSON, Number, String, Math, Array, Set, Map, Object, Uint8Array };
    held.add(who.phrase);
    tabs.push(tab);
    run(() => vm.runInNewContext(pageSrc, ctx));
    tab.api = window.ARENA_TAB_PLAYERS;
    return tab;
  };
  return { open, clock, held };
}

test('#3803 page: one tab alone shows no notice', () => {
  assert.ok(pageSrc, 'index.html has window.ARENA_TAB_PLAYERS');
  const b = browser();
  const t1 = b.open(A);
  t1.beat();
  assert.equal(t1.shown(), '');
});

test('#3803 page: two tabs of two players - each tab names the other, at once', () => {
  assert.ok(pageSrc, 'index.html has window.ARENA_TAB_PLAYERS');
  const b = browser();
  const t1 = b.open(A);
  const t2 = b.open(B);
  assert.match(t1.shown(), /^This tab plays as brave-otter-0042\. Your other open tab plays as calm-heron-0007: each tab is a separate player/);
  assert.match(t2.shown(), /^This tab plays as calm-heron-0007\. Your other open tab plays as brave-otter-0042: each tab is a separate player/);
  assert.match(t1.shown(), /Your balance is shared\.$/);
});

test('#3803 page: the other tab closes - the notice goes, at once', () => {
  assert.ok(pageSrc, 'index.html has window.ARENA_TAB_PLAYERS');
  const b = browser();
  const t1 = b.open(A);
  const t2 = b.open(B);
  assert.notEqual(t1.shown(), '');
  t2.close();
  assert.equal(t1.shown(), '', 'gone on the storage event of the closing tab');
  t1.beat();
  assert.equal(t1.shown(), '');
});

test('#3803 page: a hidden tab that beats late stays named while its lock is held; a crashed one goes after 12 s', () => {
  assert.ok(pageSrc, 'index.html has window.ARENA_TAB_PLAYERS');
  const b = browser();
  const t1 = b.open(A);
  b.open(B);
  b.clock.now += 60000; t1.beat();
  assert.match(t1.shown(), /calm-heron-0007/, 'lock held: still open');
  b.held.delete(B.phrase); b.clock.now += 1; t1.beat();
  assert.equal(t1.shown(), '', 'no lock, no beat for 12 s: gone');
});

test('#3803 page: closed by the player it stays closed for the same tabs, and comes back for a new one', () => {
  assert.ok(pageSrc, 'index.html has window.ARENA_TAB_PLAYERS');
  const b = browser();
  const t1 = b.open(A);
  b.open(B);
  assert.notEqual(t1.shown(), '');
  t1.api.close();
  assert.equal(t1.shown(), '');
  t1.beat();
  assert.equal(t1.shown(), '', 'stays closed while the same other player is open');
  b.open(C);
  assert.match(t1.shown(), /Your other open tabs play as able-fox-0100 and calm-heron-0007/);
});

test('#3803 page: Settings\' name card is handed the rule (and the other players open)', () => {
  const at = html.indexOf('const drawName = () => window.ArenaSettings.name(');
  assert.ok(at > 0);
  const call = html.slice(at, html.indexOf('\n', at));
  assert.match(call, /note: window\.ARENA_TAB_PLAYERS \? window\.ARENA_TAB_PLAYERS\.hint\(\) : ''/);
});

test('#3803 page: a tab logged out (no phrase) is nobody\'s player - the other tab\'s notice goes on its next beat', () => {
  assert.ok(pageSrc, 'index.html has window.ARENA_TAB_PLAYERS');
  const b = browser();
  const t1 = b.open(A);
  const t2 = b.open(B);
  assert.notEqual(t1.shown(), '');
  t2.session.removeItem('arena.player.seed');
  t2.beat();
  assert.equal(t1.shown(), '');
  assert.equal(t2.shown(), '');
});
