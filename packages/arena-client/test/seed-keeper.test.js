// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE PHRASE IS KEPT IN THE BROWSER (2026-10-01: "safe even if the user closes the browser and loads it again"):
// the page's own arenaSeedKeeper, run on fake storages and a fake clock - a browser opened again gets its phrase back,
// a second open tab is still a second player, a reload keeps its own, an imported phrase is kept too.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tabSeed, importSeed } from '../src/join.js';
import { pageFunction } from './page-script.js';

const html = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const from = html.indexOf('function arenaSeedKeeper(');
const to = html.indexOf('\n    try {\n      window.ARENA_SEED_KEEPER', from);
const Keeper = pageFunction(new URL('../../../src/arena-ui/index.html', import.meta.url), [], html.slice(from, to), '; return arenaSeedKeeper;')();

const store = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), map: m }; };
let clock = 1_000_000;
const rnd = (n) => { const b = new Uint8Array(n); for (let i = 0; i < n; i++) b[i] = (clock * 7 + i * 13 + n) & 255; clock += 1; return b; };
let tabs = 0;
function openTab(L, T = store()) {
  const handlers = {}; const beats = [];
  const k = Keeper({ L, T, now: () => clock, every: (fn) => beats.push(fn), on: (n, fn) => { handlers[n] = fn; }, random: () => `tab${++tabs}` });
  const seed = Buffer.from(tabSeed({ storage: T, random: rnd })).toString('hex');   // what the page then reads (or mints)
  k.beat();
  return { T, seed, tick: () => beats.forEach((f) => f()), close: () => handlers.pagehide && handlers.pagehide(), k };
}

test('a browser closed and opened again gets the same phrase back', () => {
  const L = store();
  const a = openTab(L);
  a.close();                                   // the browser is closed: the tab's session storage is gone
  clock += 60_000;
  const b = openTab(L);                        // a fresh tab, no session storage
  assert.equal(b.seed, a.seed, 'the phrase was lost when the browser closed');
});

test('even with no clean close (a crash), the phrase comes back once its heartbeat is old', () => {
  const L = store();
  const a = openTab(L);
  clock += 13_000;
  assert.equal(openTab(L).seed, a.seed);
});

test('two open tabs stay two players: a second tab does not take a phrase another live tab holds', () => {
  const L = store();
  const a = openTab(L);
  clock += 2_000; a.tick();
  const b = openTab(L);
  assert.notEqual(b.seed, a.seed);
  assert.equal(JSON.parse(L.getItem('arena.seeds')).length, 2, 'both phrases are kept');
});

test('a reload keeps the tab\'s own phrase; an imported phrase is kept, and so is the one it replaced', () => {
  const L = store();
  const a = openTab(L);
  assert.equal(openTab(L, a.T).seed, a.seed, 'a reload changed the phrase');
  const mine = 'ab'.repeat(32);
  importSeed(mine, { storage: a.T }); a.k.beat();
  const kept = JSON.parse(L.getItem('arena.seeds'));
  assert.ok(kept.some((x) => x.hex === mine && x.from === 'imported'));
  assert.ok(kept.some((x) => x.hex === a.seed));
  a.close(); clock += 60_000;
  const c = openTab(L);
  assert.ok([mine, a.seed].includes(c.seed), 'an opened-again browser got neither kept phrase');
});

// ONE TAB PER PHRASE (2026-10-01): a duplicated tab - its session storage copied, phrase and tab id - finds the
// phrase's lock held by the first tab, drops the phrase and starts again as its own player.
test('a duplicated tab does not run the same wallet: it finds the phrase locked, drops it and reloads as another player', async () => {
  const held = new Set();
  // the browser answers a lock request later, as this does
  const locks = { request: (name, opts, cb) => { queueMicrotask(() => { if (held.has(name)) { cb(null); return; } held.add(name); cb({ name }); }); } };
  const settle = () => new Promise((r) => setTimeout(r, 0));
  const L = store();
  const open = (T) => {
    let reloaded = false;
    const k = Keeper({ L, T, now: () => clock, every: () => {}, on: () => {}, random: () => `tab${++tabs}`, locks, reload: () => { reloaded = true; } });
    const seed = Buffer.from(tabSeed({ storage: T, random: rnd })).toString('hex');
    k.beat();
    return { seed, reloaded: () => reloaded };
  };
  const tA = store(); const a = open(tA); await settle();
  assert.equal(a.reloaded(), false, 'the first tab holds its phrase');
  // DUPLICATE: the browser copies the first tab's session storage, phrase and tab id
  const tB = store(); for (const [k, v] of tA.map) tB.setItem(k, v);
  const dup = open(tB);
  assert.equal(dup.seed, a.seed, 'precondition: the copy starts on the same phrase');
  await settle();
  assert.equal(dup.reloaded(), true, 'the duplicate ran the same wallet on');
  assert.equal(tB.getItem('arena.player.seed'), null, 'the duplicate kept the phrase');
  assert.notEqual(tB.getItem('arena.tab.id'), tA.getItem('arena.tab.id'), 'the duplicate kept the copied tab id');
  // ITS RELOAD: a phrase no other tab holds - here a new one
  const b = open(tB); await settle();
  assert.notEqual(b.seed, a.seed, 'after the reload the duplicate is still the first tab\'s player');
  assert.equal(b.reloaded(), false);
});

// A NEW TAB THAT FINDS A KEPT PHRASE'S LOCK TAKEN BY ANOTHER TAB'S COLLECT DOES NOT MINT ((b), 2026-10-07):
// measured on 0.0.2842 (comment 695), tab B took the free kept phrase adddd868 while tab A was collecting its record under
// arena.phrase.adddd868..., found the lock taken, dropped the phrase, reloaded and minted a new one (13ea16be). It now waits
// for the collect to let go and keeps the phrase; a phrase a LIVE tab holds is still dropped (two tabs, two players).
function fakeLocks(taken) {
  const asked = [];
  return { asked, request: (name, opts, cb) => { if (typeof opts === 'function') { cb = opts; opts = {}; } asked.push({ name, wait: !opts.ifAvailable });
    if (taken.has(name) && opts.ifAvailable) return Promise.resolve(cb(null)); return Promise.resolve(cb({ name })); } };
}

test('a kept phrase whose lock a collect holds: the new tab keeps it and waits, no reload, no new phrase', () => {
  const L = store();
  const a = openTab(L); const p = a.seed; a.close(); clock += 60_000;      // a kept phrase, no tab on it
  L.setItem('arena.seed.collecting.' + p.slice(0, 16), JSON.stringify({ at: clock }));   // another tab is collecting its record
  const locks = fakeLocks(new Set(['arena.phrase.' + p.slice(0, 16)]));
  let reloads = 0; const T = store();
  const k = Keeper({ L, T, now: () => clock, every: () => {}, on: () => {}, random: () => `tab${++tabs}`, locks, reload: () => { reloads++; } });
  k.beat();
  assert.equal(T.getItem('arena.player.seed'), p, 'the tab dropped the kept phrase');
  assert.equal(reloads, 0, 'the tab reloaded to take a new phrase');
  assert.equal(JSON.parse(L.getItem('arena.seeds')).length, 1, 'a phrase was minted for a collision');
  assert.ok(locks.asked.some((x) => x.name === 'arena.phrase.' + p.slice(0, 16) && x.wait), 'it waits for the lock');
});

test('a kept phrase a live tab holds (a duplicated tab): still dropped, as before', () => {
  const L = store();
  const a = openTab(L); const p = a.seed;
  const locks = fakeLocks(new Set(['arena.phrase.' + p.slice(0, 16)]));
  let reloads = 0; const T = store(); T.setItem('arena.player.seed', p); T.setItem('arena.tab.id', 'dup');
  const k = Keeper({ L, T, now: () => clock, every: () => {}, on: () => {}, random: () => `tab${++tabs}`, locks, reload: () => { reloads++; } });
  k.beat();
  assert.equal(reloads, 1);
  assert.equal(T.getItem('arena.player.seed'), null);
});

// kanban #8249: a kept pocket that carries a player's name is taken only when the browser's note ('arena.pocket.player', a public key) says that player is signed in
const A = 'a1'.repeat(32), B = 'b2'.repeat(32), PA = 'c1'.repeat(32), PB = 'c2'.repeat(32);
const FRAME = { 'arena.wallet.frame': 'https://arena-verify.github.io/wallet.html', 'arena.wallet.login': 'https://arena-verify.github.io/login.html' };
const kept = (list, { note = null, framed = true } = {}) => {
  const L = store(); L.setItem('arena.seeds', JSON.stringify(list));
  if (framed) for (const [k, v] of Object.entries(FRAME)) L.setItem(k, v);
  if (note !== null) L.setItem('arena.pocket.player', note);
  return L;
};
const taken = (L) => { const T = store(); Keeper({ L, T, now: () => clock, every: () => {}, on: () => {}, random: () => `tab${++tabs}` }); return T.getItem('arena.player.seed'); };
const list = (L) => JSON.parse(L.getItem('arena.seeds'));

test('#8249 the owner\'s own new tab finds his pocket: the note names the pocket\'s player (either case)', () => {
  assert.equal(taken(kept([{ hex: PA, from: 'pocket', player: A }], { note: A })), PA);
  assert.equal(taken(kept([{ hex: PA, from: 'pocket', player: A.toUpperCase() }], { note: A })), PA);
});

test('#8249 without a note a named pocket is left where it is, untouched', () => {
  const entry = { hex: PA, from: 'pocket', player: A, at: 1 }, L = kept([entry]);
  assert.equal(taken(L), null);
  assert.deepEqual(list(L), [entry]);
});

test('#8249 the note names another player: his new tab does not take the pocket, and it is not marked', () => {
  const entry = { hex: PA, from: 'pocket', player: A, at: 1 }, L = kept([entry], { note: B });
  assert.equal(taken(L), null);
  assert.deepEqual(list(L), [entry]);
});

test('#8249 a nameless kept pocket is never taken (kanban #8379: nothing shows whose it is), and one marked out neither', () => {
  for (const note of [null, '', A]) {
    for (const player of [undefined, null, '', 'x']) for (const framed of [true, false]) assert.equal(taken(kept([{ hex: PA, from: 'pocket', player }], { note, framed })), null);
    assert.equal(taken(kept([{ hex: PA, from: 'pocket', out: 1 }], { note })), null);
  }
  assert.equal(taken(kept([{ hex: PA, from: 'pocket', player: A, out: 1 }], { note: A })), null);
  assert.equal(taken(kept([{ hex: PA, from: 'pocket', player: A }], { note: A, framed: false })), null);
});

test('#8249 two named pockets, B signed in: B\'s is taken, A\'s is not, though kept first', () => {
  const both = [{ hex: PA, from: 'pocket', player: A }, { hex: PB, from: 'pocket', player: B }], L = kept(both, { note: B });
  assert.equal(taken(L), PB);
  assert.deepEqual(list(L), both);
});

test('#8249 the note is written when the module says the tab\'s pocket is the signed-in player\'s, and not before; it is the public key', () => {
  const at = html.indexOf('window.ARENA_NOTE_POCKET_PLAYER = ');
  assert.notEqual(at, -1, 'the page has no function that notes who is signed in');
  const win = {}; new Function('window', html.slice(at, html.indexOf('\n    };\n', at) + 7))(win);
  const L = kept([{ hex: PA, from: 'pocket', player: A.toUpperCase() }]), T = store(); T.setItem('arena.player.seed', PA);
  let mine = false; const asked = [];
  const call = () => win.ARENA_NOTE_POCKET_PLAYER({ L, T, pocket: { owns: (hex) => { asked.push(hex); return mine; } } });
  call(); assert.equal(L.getItem('arena.pocket.player'), null, 'noted before the module said so');
  mine = true; call();
  assert.equal(L.getItem('arena.pocket.player'), A);
  assert.deepEqual(asked, [PA, PA], 'the module is asked about this tab\'s own phrase');
  assert.ok(![...L.map].some(([k, v]) => k === 'arena.pocket.player' && (v === PA || v === PB)), 'never the seed');
  // written only when it differs; another player's note is replaced
  let writes = 0; const set = L.setItem; L.setItem = (k, v) => { writes++; set(k, v); };
  call(); assert.equal(writes, 0);
  set('arena.pocket.player', B); call(); assert.equal(L.getItem('arena.pocket.player'), A);
  // no name on this tab's entry, or no entry: nothing is written
  for (const entries of [[{ hex: PA, from: 'pocket' }], []]) {
    const L2 = kept(entries); win.ARENA_NOTE_POCKET_PLAYER({ L: L2, T, pocket: { owns: () => true } });
    assert.equal(L2.getItem('arena.pocket.player'), null);
  }
});

test('#8249 a tab left open: once it saw its player noted and the note is gone or another\'s, it never notes again', () => {
  const at = html.indexOf('window.ARENA_NOTE_POCKET_PLAYER = ');
  const win = {}; new Function('window', html.slice(at, html.indexOf('\n    };\n', at) + 7))(win);
  const T = store(); T.setItem('arena.player.seed', PA);
  const tab = (L, mem) => () => win.ARENA_NOTE_POCKET_PLAYER({ L, T, pocket: { owns: () => true }, mem });
  // a log out (or the next sign-in) takes the note away: the tab that noted him stays silent, however often it is asked
  { const L = kept([{ hex: PA, from: 'pocket', player: A }]), mem = {}, call = tab(L, mem);
    call(); assert.equal(L.getItem('arena.pocket.player'), A);
    L.removeItem('arena.pocket.player'); call(); call();
    assert.equal(L.getItem('arena.pocket.player'), null, 'a tab left open wrote the earlier player back');
    L.setItem('arena.pocket.player', A); call(); L.removeItem('arena.pocket.player'); call();
    assert.equal(L.getItem('arena.pocket.player'), null, 'silent for good, also when the note was his again in between'); }
  // the next player is noted by his own tab: the earlier player's tab does not replace him
  { const L = kept([{ hex: PA, from: 'pocket', player: A }]), mem = {}, call = tab(L, mem);
    call(); L.setItem('arena.pocket.player', B); call(); call();
    assert.equal(L.getItem('arena.pocket.player'), B, 'the earlier player\'s open tab replaced the one signed in now'); }
  // it only SAW him noted (another tab of his wrote it): the same
  { const L = kept([{ hex: PA, from: 'pocket', player: A }]), mem = {}, call = tab(L, mem);
    L.setItem('arena.pocket.player', A); let writes = 0; const set = L.setItem; L.setItem = (k, v) => { writes++; set(k, v); };
    call(); assert.equal(writes, 0); L.removeItem('arena.pocket.player'); call();
    assert.equal(L.getItem('arena.pocket.player'), null); }
  // the browser's word that the note was taken away reaches a tab that had not noted yet: it never does
  for (const event of [{ key: 'arena.pocket.player', newValue: null }, { key: null }]) {
    const L = kept([{ hex: PA, from: 'pocket', player: A }]), mem = {}, call = tab(L, mem);
    win.ARENA_NOTE_POCKET_PLAYER({ mem, event }); call();
    assert.equal(L.getItem('arena.pocket.player'), null, 'noted after the browser said the note was taken away'); }
  // another key, or the note being written, stops nothing
  for (const event of [{ key: 'arena.seeds', newValue: null }, { key: 'arena.pocket.player', newValue: A }]) {
    const L = kept([{ hex: PA, from: 'pocket', player: A }]), mem = {}, call = tab(L, mem);
    win.ARENA_NOTE_POCKET_PLAYER({ mem, event }); call();
    assert.equal(L.getItem('arena.pocket.player'), A); }
  // the page gives each tab one memory and passes the browser's storage events on
  assert.match(html, /const whoMem = \{\}, noteWho = \(\) => window\.ARENA_NOTE_POCKET_PLAYER\(\{[^\n]*mem: whoMem \}\)/);
  assert.match(html, /addEventListener\('storage', \(e\) => window\.ARENA_NOTE_POCKET_PLAYER\(\{ mem: whoMem, event: e \|\| \{ key: null \} \}\)\)/);
});

test('#8249 only the tab of the newest sign-in notes: a tab whose sign-in mark is an older one, or none where the browser has one, writes nobody', () => {
  const at = html.indexOf('window.ARENA_NOTE_POCKET_PLAYER = ');
  const win = {}; new Function('window', html.slice(at, html.indexOf('\n    };\n', at) + 7))(win);
  const tabOf = (mark) => { const T = store(); T.setItem('arena.player.seed', PA); if (mark) T.setItem('arena.pocket.signin', mark); return T; };
  const note = (L, T) => { win.ARENA_NOTE_POCKET_PLAYER({ L, T, pocket: { owns: () => true }, mem: {} }); return L.getItem('arena.pocket.player'); };
  const browser = (mark, noted = null) => { const L = kept([{ hex: PA, from: 'pocket', player: A }]); if (mark) L.setItem('arena.pocket.signin', mark); if (noted) L.setItem('arena.pocket.player', noted); return L; };
  // the next player signed in (the browser's mark is his): the earlier player's tab, its wallet frame answering only now, writes nothing - over no note and over the next player's
  assert.equal(note(browser('m2'), tabOf('m1')), null, 'an older sign-in\'s tab noted its player');
  assert.equal(note(browser('m2', B), tabOf('m1')), B, 'an older sign-in\'s tab replaced the player signed in now');
  assert.equal(note(browser('m2'), tabOf(null)), null, 'a tab without a mark noted where the browser has one');
  assert.equal(note(browser(null), tabOf('m1')), null, 'after a log out the tab of the sign-in before noted');
  // the newest sign-in's own tab notes, also over another's note; a browser and tab that both have no mark (a page from before this one) as before
  assert.equal(note(browser('m2'), tabOf('m2')), A);
  assert.equal(note(browser('m2', B), tabOf('m2')), A);
  assert.equal(note(browser(null), tabOf(null)), A);
});


// kanban #8262: a kept list that does not read is set aside unchanged and never written over (a pocket's entry is the only key of its sats)
const CUT = `[{"hex":"${PA}","from":"pocket","at":1},{"hex":"${PB}","from":"pocket","at":2},{"hex":"c3`;
function damaged(text, set) {
  const L = store(), writes = [], put = L.setItem;
  put('arena.seeds', text);
  L.setItem = (k, v) => { writes.push(k); if (set) set(k, v, put); else put(k, v); };
  const copies = () => [...L.map.keys()].filter((k) => k.startsWith('arena.seeds.broken.'));
  return { L, writes, copies };
}
function setAside(text) {
  const d = damaged(text), a = openTab(d.L);
  a.tick();
  assert.equal(d.copies().length, 1, 'one copy of the damaged text');
  assert.match(d.copies()[0], /^arena\.seeds\.broken\.\d+$/);
  assert.equal(d.L.getItem(d.copies()[0]), text, 'the copy is the text, unchanged');
  assert.ok(d.writes.indexOf(d.copies()[0]) < d.writes.indexOf('arena.seeds'), 'the copy stands before the list is written');
  assert.deepEqual(list(d.L).map((x) => x.hex), [a.seed], 'then a fresh list with this tab\'s entry');
}

test('#8262 a list that does not parse, holding two pockets: set aside unchanged under arena.seeds.broken.<time>, only then a fresh list', () => setAside(CUT));

test('#8262 a list that parses but is no array is set aside the same way', () => setAside('{"a":1}'));

test('#8262 the copy cannot be written, or does not read back: the damaged text stays under arena.seeds and the keeper goes on', () => {
  const refused = {
    throws: (k, v, put) => { if (k.startsWith('arena.seeds.broken.')) throw new Error('QuotaExceededError'); put(k, v); },
    dropped: (k, v, put) => { if (!k.startsWith('arena.seeds.broken.')) put(k, v); },
    cut: (k, v, put) => put(k, k.startsWith('arena.seeds.broken.') ? v.slice(0, -1) : v),
  };
  for (const [how, set] of Object.entries(refused)) {
    const d = damaged(CUT, set), a = openTab(d.L);        // two beats: the keeper's own and the tab's
    assert.equal(d.L.getItem('arena.seeds'), CUT, how);
    assert.ok(!d.writes.includes('arena.seeds'), how + ': the list is not written');
    assert.equal(JSON.parse(d.L.getItem('arena.seed.held.' + a.seed.slice(0, 16))).at <= clock, true, how + ': the held mark as always');
    const tries = d.writes.filter((k) => k.startsWith('arena.seeds.broken.')).length;
    clock += 4_000; a.tick();
    assert.equal(d.writes.filter((k) => k.startsWith('arena.seeds.broken.')).length, tries + 1, how + ': tried again at the next beat');
    assert.equal(d.L.getItem('arena.seeds'), CUT, how);
  }
});

test('#8262 control: a list that reads is not copied and gets this tab\'s entry', () => {
  const before = [{ hex: PA, from: 'pocket', player: A, at: 1 }], d = damaged(JSON.stringify(before)), a = openTab(d.L);
  assert.deepEqual(d.copies(), []);
  assert.deepEqual(list(d.L).map((x) => x.hex), [PA, a.seed]);
  assert.deepEqual(list(d.L)[0], before[0]);
});

test('#8262 the READ of the list throws, the write works: nothing is written or copied; once it reads again the pocket is listed and the good list is whole', () => {
  const good = [{ hex: PA, from: 'pocket', at: 1 }, { hex: PB, from: 'pocket', at: 2 }], text = JSON.stringify(good), d = damaged(text);
  const get = d.L.getItem; let down = true, thrown = 0;
  d.L.getItem = (k) => { if (k === 'arena.seeds' && down) { thrown += 1; throw new Error('read failed'); } return get(k); };
  const T = store(); T.setItem('arena.player.seed', 'c3'.repeat(32)); T.setItem('arena.player.seed.from', 'pocket');
  const a = openTab(d.L, T);
  clock += 4_000; a.tick();
  assert.ok(thrown >= 2, 'the read threw at the beats');
  assert.equal(get('arena.seeds'), text, 'the list was written over');
  assert.deepEqual(d.writes.filter((k) => k.startsWith('arena.seeds')), [], 'after a read that threw, no list and no copy is written');
  down = false;
  clock += 4_000; a.tick();
  assert.deepEqual(list(d.L).map((x) => x.hex), [PA, PB, a.seed]);
  assert.deepEqual(list(d.L).slice(0, 2), good);
});
