// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #8110: the seed of a staged lobby's pocket is kept by the login page - a framed page's storage is gone when the browser is quit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as SP from '../src/stage-pocket-seed.js';
const { stagePocketSeed, stagePocketPrint, STAGE_POCKET_KEY, STAGE_POCKET_MOST } = SP;

// one browser: its storage and its locks; a tab holds its locks until it is closed
function browser() {
  const kept = new Map(), taken = new Set(), queue = new Map(), busy = new Set(), unlocked = [];
  const store = { get: (k) => kept.get(k) ?? null, set: (k, v) => { if (!busy.size) unlocked.push(k); kept.set(k, String(v)); return true; } };
  const locks = { request: (name, o, cb) => {
    if (!o.ifAvailable) {
      const run = (queue.get(name) || Promise.resolve()).then(async () => { busy.add(name); try { return await cb({ name }); } finally { busy.delete(name); } });
      queue.set(name, run.catch(() => {}));
      return run;
    }
    if (taken.has(name)) return Promise.resolve(cb(null));
    taken.add(name);
    return Promise.resolve(cb({ name })).finally(() => taken.delete(name));
  } };
  let n = 0;
  const random = (len) => new Uint8Array(len).fill(++n);
  const tab = () => {
    const free = [];
    const t = { held: () => new Promise((r) => free.push(r)), page: new Map(),
      take: (o = {}) => stagePocketSeed({ store, locks, player: PLAYER, origin: NODE, random, held: t.held, ...o }),
      close: async () => { for (const r of free.splice(0)) r(); await new Promise((r) => setTimeout(r, 0)); } };
    return t;
  };
  return { kept, taken, unlocked, store, locks, random, tab };
}
const PLAYER = 'ab'.repeat(32), NODE = 'https://seat1.example';
const listOf = (b) => { const k = [...b.kept.keys()]; assert.equal(k.length, 1); assert.ok(k[0].startsWith(`${STAGE_POCKET_KEY}${PLAYER.slice(0, 16)}.`)); return JSON.parse(b.kept.get(k[0])); };

test('#8110 first time: a new seed, in the list before the answer; after the tab is gone the same seed again', async () => {
  const b = browser(), one = b.tab();
  const a = await one.take();
  assert.match(a.seed, /^[0-9a-f]{64}$/);
  assert.equal(a.again, false);
  assert.deepEqual(listOf(b).map((e) => e.hex), [a.seed]);
  assert.equal(typeof listOf(b)[0].at, 'number');
  await one.close();
  assert.deepEqual(await b.tab().take(), { seed: a.seed, again: true });
});

test('#8110 a second tab while the first holds: another seed, both in the list', async () => {
  const b = browser();
  const a = await b.tab().take(), c = await b.tab().take();
  assert.notEqual(a.seed, c.seed);
  assert.equal(c.again, false);
  assert.deepEqual(listOf(b).map((e) => e.hex), [a.seed, c.seed]);
});

test('#8110 two tabs that ask at the same moment: two seeds, both in the list, written only under the list\'s lock', async () => {
  const b = browser();
  const [a, c] = await Promise.all([b.tab().take(), b.tab().take()]);
  assert.notEqual(a.seed, c.seed);
  assert.deepEqual([a.again, c.again], [false, false]);
  assert.deepEqual(listOf(b).map((e) => e.hex).sort(), [a.seed, c.seed].sort(), 'both, in either order: which tab reaches the lock first is not fixed');
  assert.deepEqual(b.unlocked, []);
});

test('#8110 two tabs that reload: each gets its own seed again, in either order of asking', async () => {
  for (const order of [[0, 1], [1, 0]]) {
    const b = browser(), tabs = [b.tab(), b.tab()];
    const got = [await tabs[0].take(), await tabs[1].take()];
    const prints = await Promise.all(got.map((g) => stagePocketPrint(g.seed)));
    await tabs[0].close(); await tabs[1].close();
    for (const i of order) assert.deepEqual(await b.tab().take({ prefer: prints[i] }), { seed: got[i].seed, again: true }, `order ${order}, tab ${i}`);
  }
});

test('#8110 the preferred seed held by another tab (a duplicated tab): another entry; a prefer that names none: the first free', async () => {
  const b = browser(), one = b.tab(), two = b.tab();
  const a = await one.take(), c = await two.take();
  await two.close();
  assert.deepEqual(await b.tab().take({ prefer: await stagePocketPrint(a.seed) }), { seed: c.seed, again: true });
  await one.close();
  assert.deepEqual(await b.tab().take({ prefer: '0'.repeat(16) }), { seed: a.seed, again: true });
});

test('#8110 a second run in the same page takes what the page holds, not a further pocket', async () => {
  const b = browser(), one = b.tab();
  const [a, c] = await Promise.all([one.take({ page: one.page }), one.take({ page: one.page })]);
  assert.deepEqual(a, c);
  assert.deepEqual(await one.take({ page: one.page }), a);
  assert.equal(listOf(b).length, 1);
});

test('#8110 a list that does not read stops and stays as it is', async () => {
  for (const raw of ['{', '{}', '[{"hex":"12"}]', '[null]', JSON.stringify([{ hex: 'AB'.repeat(32) }, { hex: 5 }])]) {
    const b = browser();
    await b.tab().take();
    const k = [...b.kept.keys()][0];
    b.kept.set(k, raw);
    const r = await b.tab().take();
    assert.ok(r.stop && !r.seed, raw);
    assert.equal(b.kept.get(k), raw);
  }
});

test('#8110 a write that is not kept stops; no locks stops; a failed run is asked again by the same page', async () => {
  const b = browser(), lost = { get: () => null, set: () => false }, one = b.tab();
  assert.deepEqual(await one.take({ store: lost, page: one.page }), { stop: 'this browser keeps nothing for this page' });
  assert.equal(b.taken.size, 0, 'no lock for a seed that is not kept');
  assert.equal((await one.take({ page: one.page })).again, false);
  assert.ok((await b.tab().take({ locks: null })).stop);
});

test('#8110 eight held and none free: stop, no entry dropped', async () => {
  const b = browser();
  for (let i = 0; i < STAGE_POCKET_MOST; i++) assert.ok((await b.tab().take()).seed);
  const before = JSON.stringify(listOf(b));
  assert.ok((await b.tab().take()).stop);
  assert.equal(STAGE_POCKET_MOST, 8);
  assert.equal(JSON.stringify(listOf(b)), before);
});

test('#8110 another player or another node origin has its own list', async () => {
  const b = browser();
  const a = await b.tab().take();
  const other = await b.tab().take({ player: 'cd'.repeat(32) }), there = await b.tab().take({ origin: 'https://seat2.example' });
  assert.equal(other.again, false); assert.equal(there.again, false);
  assert.equal(new Set([a.seed, other.seed, there.seed]).size, 3);
  assert.equal(b.kept.size, 3);
});

// ---- EVERY POCKET AFTER A QUIT (kanban #8110): one tab is handed the others too ----
// `n` tabs that each made a pocket, then the browser is quit: every lock is gone, the list stays
async function quit(n) {
  const b = browser(), tabs = [];
  for (let i = 0; i < n; i++) { const t = b.tab(); tabs.push([t, (await t.take()).seed]); }
  for (const [t] of tabs) await t.close();
  assert.equal(b.taken.size, 0);
  return { b, seeds: tabs.map(([, s]) => s) };
}
// what a tab holds of the extras until the test lets go
const bounded = () => { const free = []; return { heldMore: () => new Promise((r) => free.push(r)), free, end: async () => { for (const r of free.splice(0)) r(); await new Promise((r) => setTimeout(r, 0)); } }; };

test('#8110 after a quit one tab is told of every other pocket kept for this wallet, in the list\'s order; nothing is written', async () => {
  const { b, seeds } = await quit(3), m = bounded(), before = JSON.stringify(listOf(b)), one = b.tab();
  const r = await one.take({ page: one.page, heldMore: m.heldMore });
  assert.deepEqual(r, { seed: seeds[0], again: true, more: [seeds[1], seeds[2]] });
  assert.deepEqual(await one.take({ page: one.page, heldMore: m.heldMore }), r, 'a second run in this page hands the same');
  assert.equal(JSON.stringify(listOf(b)), before);
  assert.equal(b.taken.size, 3, 'its own and the two others');
});

test('#8110 two tabs at the same moment after a quit: each one pocket of its own, the others to exactly one', async () => {
  const { b, seeds } = await quit(3), m = bounded();
  // which of the two wins the list's lock is the browser's choice: the winner is told of the kept ones, the other makes a new pocket
  const got = await Promise.all([b.tab().take({ heldMore: m.heldMore }), b.tab().take({ heldMore: m.heldMore })]);
  const [x, y] = got[0].again ? got : [got[1], got[0]];
  assert.deepEqual(x, { seed: seeds[0], again: true, more: [seeds[1], seeds[2]] });
  assert.equal(y.again, false); assert.ok(!('more' in y)); assert.ok(!seeds.includes(y.seed));
});

test('#8110 a pocket another tab has open is not handed as a further one', async () => {
  const { b, seeds } = await quit(3), m = bounded();
  assert.equal((await b.tab().take({ prefer: await stagePocketPrint(seeds[1]) })).seed, seeds[1]);
  assert.deepEqual(await b.tab().take({ heldMore: m.heldMore }), { seed: seeds[0], again: true, more: [seeds[2]] });
});

test('#8110 the further pockets are held for a bounded time: then a second tab takes one, the first keeps its own', async () => {
  const { b, seeds } = await quit(2), m = bounded();
  assert.deepEqual((await b.tab().take({ heldMore: m.heldMore })).more, [seeds[1]]);
  await m.end();
  assert.deepEqual([...b.taken], [`arena.stage.pocket.${await stagePocketPrint(seeds[0])}`]);
  assert.deepEqual(await b.tab().take({ heldMore: m.heldMore }), { seed: seeds[1], again: true });
});

test('#8110 the bounded time is three minutes when nothing else is said', async (t) => {
  const { b, seeds } = await quit(2), other = `arena.stage.pocket.${await stagePocketPrint(seeds[1])}`;
  const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
  t.mock.timers.enable({ apis: ['setTimeout'] });
  assert.deepEqual((await b.tab().take()).more, [seeds[1]]);
  t.mock.timers.tick(3 * 60_000 - 1); await settle(); assert.equal(b.taken.has(other), true);
  t.mock.timers.tick(1); await settle(); assert.equal(b.taken.has(other), false);
});

test('#8110 a full list: all are handed, the last one not held, so that a second tab still opens - also at the same moment', async () => {
  for (const together of [false, true]) {
    const { b, seeds } = await quit(STAGE_POCKET_MOST), m = bounded(), take = () => b.tab().take({ heldMore: m.heldMore });
    const one = take(), first = together ? null : await one, two = take(), got = [first || await one, await two];
    // at the same moment the list's lock decides which of the two is first: one gets the first pocket and the others, the other the last one
    const [r, second] = together && !got[0].more ? [got[1], got[0]] : got;
    assert.deepEqual(r, { seed: seeds[0], again: true, more: seeds.slice(1) });
    assert.deepEqual(second, { seed: seeds.at(-1), again: true }, `together ${together}`);
    assert.equal(listOf(b).length, STAGE_POCKET_MOST);
  }
});

// ---- A POCKET TAKEN BACK IN THE LOBBY (kanban #8110): the login page is told which one, by its print ----
test('#8110 the kept list names a pocket by its print, for this player at this node only, read afresh', async () => {
  const b = browser(), a = await b.tab().take(), print = await stagePocketPrint(a.seed), has = (o = {}) => SP.stagePocketHas({ store: b.store, player: PLAYER, origin: NODE, print, ...o });
  assert.equal(await has(), true);
  assert.equal(await has({ player: 'cd'.repeat(32) }), false); assert.equal(await has({ origin: 'https://seat2.example' }), false);
  for (const p of ['0'.repeat(16), '', null, a.seed]) assert.equal(await has({ print: p }), false);
  const later = await b.tab().take(); assert.equal(await has({ print: await stagePocketPrint(later.seed) }), true, 'one another tab made since');
  b.kept.set([...b.kept.keys()][0], '{'); assert.equal(await has(), false);
});

const HTML = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const KEEPER = (() => { const at = HTML.indexOf('function arenaSeedKeeper('); return HTML.slice(at, HTML.indexOf('\n    }\n', at) + 6); })();
const X = '7a'.repeat(32), MINE = '5b'.repeat(32), SEAT = 'https://seat1.example';
// a tab of the lobby on MINE, whose browser keeps X of a tab that is gone; `went`: what happened, in order
function lobby({ tell, idle = () => true } = {}) {
  const went = [], out = [], ticks = [], T = new Map([['arena.player.seed', MINE], ['arena.player.seed.from', 'pocket']]), L = new Map([['arena.seeds', JSON.stringify([{ hex: X, from: 'pocket' }])]]);
  const st = (m, name) => ({ getItem: (k) => m.get(k) ?? null, setItem: (k, v) => { m.set(k, String(v)); if (name && k === 'arena.player.seed') went.push(`seed ${v === X ? 'X' : v}`); }, removeItem: (k) => m.delete(k) });
  const keeper = new Function(`${KEEPER}\nreturn arenaSeedKeeper;`)()({ L: st(L), T: st(T, true), now: () => Date.now(), every: (f) => { ticks.push(f); return 0; }, on: (n, f) => { if (n === 'pagehide') out.push(f); }, random: () => 'tab',
    locks: { request: async (n, o, f) => f({ name: n }) }, reload: () => { went.push('reload'); for (const f of [...out]) f({}); }, ...(tell ? { tell } : {}) });
  return { went, T, ticks, press: () => { keeper.takeBack(X.slice(0, 16), 'r1')(idle); } };
}
// the page's own word to the login page, cut from index.html
const wordOf = (went, posted) => { const m = /window\.ARENA_STAGE_POCKET = (function \(hex\) \{.*\});\n/.exec(HTML); assert.ok(m, 'the lobby has a word for a pocket taken back');
  return new Function('page', 'from', 'crypto', 'TextEncoder', `return ${m[1]};`)({ postMessage: (d, to) => { went.push('told'); posted.push([d, to]); } }, SEAT, globalThis.crypto, TextEncoder); };
const until = async (f) => { for (let i = 0; i < 200 && !f(); i++) await new Promise((r) => setTimeout(r, 5)); assert.ok(f()); };

test('#8110 taking a pocket back tells the login page its print, after this tab has it; not in the stage: a reload at once and no word', async () => {
  const plain = lobby(); plain.press(); assert.deepEqual(plain.went, ['reload', 'seed X']);
  const posted = [], l = lobby({ tell: (hex) => wordOf(l.went, posted)(hex) });
  l.press(); await until(() => l.went.includes('told'));
  assert.deepEqual(l.went, ['reload', 'seed X', 'told']);
  assert.deepEqual(posted, [[{ t: 'arena-stage/1', ask: 'pocket', print: await stagePocketPrint(X) }, SEAT]]);
  assert.ok(!JSON.stringify(posted).includes(X), 'never the seed');
});

test('#8110 a print that cannot be made: the pocket is taken back all the same; a page not idle as it goes takes none and says none', async () => {
  const l = lobby({ tell: () => { throw new Error('no digest'); } }); l.press(); await until(() => l.went.length); assert.deepEqual(l.went, ['reload', 'seed X']);
  const r = lobby({ tell: async () => { throw new Error('no digest'); } }); r.press(); await until(() => r.went.length); assert.deepEqual(r.went, ['reload', 'seed X']);
  const posted = [], b = lobby({ tell: (hex) => wordOf(b.went, posted)(hex), idle: () => false }); b.press(); await until(() => b.went.length); assert.deepEqual([b.went, posted], [['reload'], []]);
});

test('#8110 a print that comes after the press is over reloads nothing', async () => {
  let give; const l = lobby({ tell: () => new Promise((r) => { give = r; }) }); l.press(); await until(() => give);
  for (let i = 0; i < 10; i++) l.ticks.at(-1)();
  give(() => l.went.push('told')); await new Promise((r) => setTimeout(r, 10)); assert.deepEqual(l.went, []);
});

test('#8110 the page gives its seed keeper that word only where it has one (the stage)', () => {
  assert.match(HTML, /tell: window\.ARENA_STAGE_POCKET\b/);
  const at = HTML.indexOf('    if (staged) {\n'), staged = HTML.slice(at, HTML.indexOf('\n    }\n', at));
  assert.ok(staged.includes('window.ARENA_STAGE_POCKET = '), 'set in the stage alone'); assert.equal(HTML.split('ARENA_STAGE_POCKET = ').length, 2);
});

// ---- A POCKET THE TAB TOOK BACK STAYS ITS OWN (kanban #8110): for the page's life, not for the three minutes ----
const keep = (b, t, print, o = {}) => SP.stagePocketKeep({ store: b.store, locks: b.locks, player: PLAYER, origin: NODE, print, held: t.held, page: t.page, ...o });
const lockName = async (seed) => `arena.stage.pocket.${await stagePocketPrint(seed)}`;

test('#8110 a pocket kept by its print is not handed to a second tab after the three minutes, as own or as one of more', async () => {
  // while it is one of `more`, and after its three minutes are over (then the lock is taken anew)
  for (const late of [false, true]) {
    const { b, seeds } = await quit(3), m = bounded(), one = b.tab();
    assert.deepEqual((await one.take({ page: one.page, heldMore: m.heldMore })).more, [seeds[1], seeds[2]]);
    if (late) await m.end();
    assert.equal(await keep(b, one, await stagePocketPrint(seeds[1])), true);
    if (!late) await m.end();
    assert.equal(await keep(b, one, await stagePocketPrint(seeds[1])), true, 'kept once, it answers true again');
    const r = await b.tab().take({ heldMore: m.heldMore });
    assert.equal(r.seed, seeds[2], `late ${late}`); assert.ok(!('more' in r), `late ${late}`);
    await one.close();
    assert.equal(b.taken.has(await lockName(seeds[1])), false, 'it goes with the page');
  }
});

test('#8110 kept while its three minutes still run: the same lock stays (never free in between)', async () => {
  const { b, seeds } = await quit(2), m = bounded(), one = b.tab(), name = await lockName(seeds[1]), asked = [];
  const request = b.locks.request; b.locks.request = (n, o, cb) => { asked.push(n); return request(n, o, cb); };
  await one.take({ page: one.page, heldMore: m.heldMore });
  assert.equal(await keep(b, one, await stagePocketPrint(seeds[1])), true);
  assert.equal(b.taken.has(name), true);
  await m.end();
  assert.equal(b.taken.has(name), true);
  assert.equal(asked.filter((n) => n === name).length, 1, 'asked for once: never given back and taken again');
});

test('#8110 a print not in the list, or held by another tab, is not kept', async () => {
  const { b, seeds } = await quit(2), one = b.tab(), two = b.tab();
  assert.equal((await two.take({ prefer: await stagePocketPrint(seeds[1]) })).seed, seeds[1]);
  assert.equal((await one.take({ page: one.page })).seed, seeds[0]);
  const x = await stagePocketPrint(seeds[1]);
  assert.equal(await keep(b, one, x), false);
  for (const p of ['0'.repeat(16), '', null, seeds[0]]) assert.equal(await keep(b, one, p), false);
  const own = await stagePocketPrint(seeds[0]);
  assert.equal(await keep(b, one, own, { player: 'cd'.repeat(32) }), false); assert.equal(await keep(b, one, own, { origin: 'https://seat2.example' }), false);
  await two.close();
  assert.equal(await keep(b, one, x), true, 'free now: an answer of no is not kept');
});

test('#8110 the page\'s own print is kept without a second lock', async () => {
  const { b, seeds } = await quit(2), one = b.tab(), asked = [];
  const request = b.locks.request; b.locks.request = (n, o, cb) => { asked.push(n); return request(n, o, cb); };
  const m = bounded();
  await one.take({ page: one.page, heldMore: m.heldMore });
  assert.equal(await keep(b, one, await stagePocketPrint(seeds[0])), true);
  const name = await lockName(seeds[0]);
  assert.equal(asked.filter((n) => n === name).length, 1);
});

// ---- THE FIRST POINT BESIDE THE SEED (kanban #8375) ----
const FEDERATION = 'fe'.repeat(32), bornOf = async (b, seed, o = {}) => SP.stagePocketBorn({ store: b.store, locks: b.locks, player: PLAYER, origin: NODE, print: await stagePocketPrint(seed), federation: FEDERATION, n: 70_000, drew: true, ...o });
test('#8375 the point of a seed drawn just now is kept beside it, under the list\'s lock, and handed with it after a quit', async () => {
  const b = browser(), one = b.tab(), { seed } = await one.take(); assert.equal(await bornOf(b, seed), true); assert.deepEqual(b.unlocked, []);
  assert.deepEqual(listOf(b).map((e) => [e.hex, e.born]), [[seed, { federation: FEDERATION, n: 70_000 }]]); await one.close();
  assert.deepEqual(await b.tab().take(), { seed, again: true, born: { federation: FEDERATION, n: 70_000 } });
});
test('#8375 no point: a seed this page load did not draw, an entry of ten minutes or of a later clock, a second one, a print not in the list', async () => {
  const b = browser(), { seed } = await b.tab().take(), at = listOf(b)[0].at, before = b.kept.get([...b.kept.keys()][0]);
  for (const o of [{ drew: false }, { now: () => at + 600_000 }, { now: () => at - 1 }, { print: '0'.repeat(16) }]) assert.equal(await bornOf(b, seed, o), false);
  assert.equal([...b.kept.values()][0], before); const two = await Promise.all([bornOf(b, seed), bornOf(b, seed, { n: 90_000 })]);
  assert.equal(two.filter(Boolean).length, 1, 'one of two at once is taken, whichever has the list first');
  assert.equal(listOf(b)[0].born.n, two[0] ? 70_000 : 90_000, 'and its own point is the one kept'); assert.equal(await bornOf(b, seed, { n: 95_000 }), false);
});
test('#8375 a full read voids the point for good, whoever drew the seed and however old, also for a second run of this page', async () => {
  const b = browser(), first = b.tab(), { seed } = await first.take(); await bornOf(b, seed); await first.close();
  const t = b.tab(), page = t.page; assert.equal((await t.take({ page })).born.n, 70_000); assert.equal(await bornOf(b, seed, { n: 0, drew: false, page, now: () => Date.now() + 9e8 }), true);
  assert.ok(!('born' in await t.take({ page }))); await t.close(); assert.ok(!('born' in await b.tab().take())); assert.equal(await bornOf(b, seed), false, 'none is taken after it');
});
test('#8375 the frame\'s own word: the print of that seed with its point, never the seed; without one the word of a pocket taken back', async () => {
  const posted = [], page = { postMessage: (m, to) => posted.push([JSON.parse(JSON.stringify(m)), to]) }, m = /window\.ARENA_STAGE_POCKET = (function \(hex\) \{.*\});\n/.exec(HTML), word = new Function('page', 'from', `return ${m[1]}`)(page, 'login'), print = await stagePocketPrint(X);
  (await word(X))({ ask: 'born', federation: FEDERATION, n: 0 }); (await word(X))();
  assert.deepEqual(posted, [[{ t: 'arena-stage/1', ask: 'born', print, federation: FEDERATION, n: 0 }, 'login'], [{ t: 'arena-stage/1', ask: 'pocket', print }, 'login']]);
});
