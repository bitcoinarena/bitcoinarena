// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7119: back from a dead game node with a paid entry out and its start still ahead, the tile offers the round. The page's own letGo, moveOn, offer and
// ARENA_HOSTER_WAITS, cut from index.html (PAGE_HTML names it), over the real handoff functions
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as H from '../src/handoff.js';
import { askRunBegun } from '../src/run-begun.js';
import { INPUTS_READ_HEADER, INPUTS_READ_SKEW_MS, parseInputsRead } from '../../arena-protocol/src/inputs-read.js';

const PAGE = readFileSync(process.env.PAGE_HTML || new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const cut = (a, b) => { const i = PAGE.indexOf(a), j = PAGE.indexOf(b, i); assert.ok(i > 0 && j > i, `not in the page: ${a}`); return PAGE.slice(i, j); };
const RID = 'ab'.repeat(32), GID = 'cd'.repeat(32), OTHER = '99'.repeat(32), CLIENT = 'ef'.repeat(32), ENTRY = '77'.repeat(32), PUB = '12'.repeat(32);
const node = (i) => String(i).repeat(64), at = (i) => `https://n${i}.example`;
const flush = async () => { for (let i = 0; i < 60; i++) await new Promise((r) => setImmediate(r)); };
const h = H.handoffMake({ roundId: RID, entryId: ENTRY, gameId: GID, clientHash: CLIENT, sessionKeyPkcs8: '302e020100300506032b657004220420' + '5a'.repeat(32),
  committee: [1, 2, 3].map((i) => ({ node: node(i), endpoint: at(i) })), hoster: { node: node(1), rank: 1 }, expiresMs: Date.now() + 3600000, back: 'https://lobby.example/' });
// the browser's Web Locks, one for all its tabs
const lockManager = () => { const held = new Set(); return { held, request: async (k, o, f) => {
  if (held.has(k)) { if (o.ifAvailable) return f(null); return new Promise((_, no) => o.signal.addEventListener('abort', () => no(new Error('timeout')))); }
  held.add(k); try { return await f({ name: k }); } finally { held.delete(k); } } }; };
const storage = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };

const lockName = 'arena.hoster.wait.' + RID.slice(0, 16) + '.' + ENTRY.slice(0, 16);
// `of`: a second tab of the same browser and wallet - the same store and locks, nothing of its own in the tab
function page({ door = false, n = 3, threshold = 2, alive = false, startIn = 25000, resultType = 1, own = true, of = null, late = false } = {}) {
  const store = of ? of.store : storage(), locks = of ? of.locks : lockManager(), tab = storage(), w = { asked: [], handed: [], opened: [], ticks: [], clicks: [], offset: 0, store, tab, locks };
  if (!own) locks.held.add(lockName);
  const ids = Array.from({ length: n }, (_, i) => i + 1);
  // what each node says of the run: how far it is, or null (it says nothing). The node he was sent to is silent, the others hold nothing of it
  w.read = []; w.reads = []; w.runAt = Object.fromEntries(ids.map((i) => [at(i), i === 1 ? null : 0]));
  const hosters = ids.map((i) => ({ node: node(i), endpoint: at(i), origin: at(i), rank: i }));
  if (!of) H.handoffRemember(store, { round: RID, game: GID, entry: ENTRY, session: PUB, name: '', drawn: hosters.map((x) => x.node), threshold, index: 0, clients: [CLIENT], hosters,
    sent: [{ node: node(1), origin: at(1), rank: 1, atMs: Date.now() }], expires: h.expires, stake: 100 });
  // a node's advert names a second door (kanban #4902): the hand-off's committee holds it after the ranks, under the same node
  const kept = door ? H.handoffMake({ ...{ roundId: RID, entryId: ENTRY, gameId: GID, clientHash: CLIENT, sessionKeyPkcs8: h.session, hoster: { node: node(1), rank: 1 }, expiresMs: h.expires, back: h.back },
    committee: [...h.committee, { node: node(2), endpoint: 'https://door2.example' }] }) : n === 3 ? h : H.handoffMake({ roundId: RID, entryId: ENTRY, gameId: GID, clientHash: CLIENT, sessionKeyPkcs8: h.session,
    committee: ids.map((i) => ({ node: node(i), endpoint: at(i) })), hoster: { node: node(1), rank: 1 }, expiresMs: h.expires, back: h.back });
  if (!of) H.handoffPendingKeep(tab, kept, { clients: [CLIENT], threshold: 2, ...(startIn === null ? {} : { startByMs: Date.now() + startIn }) });
  const tile = (game) => { const t = { dataset: { game }, boxes: [], querySelector: () => t.boxes[0] || null, append: (b) => { b.remove = () => t.boxes.splice(t.boxes.indexOf(b), 1); t.boxes.push(b); } }; return t; };
  w.tile = tile(GID); w.other = tile(OTHER);
  const document = { querySelectorAll: (s) => (s === '.arena-tile-offer' ? [...w.tile.boxes, ...w.other.boxes] : [w.other, w.tile]),
    createElement: () => ({ style: {}, setAttribute: () => {}, textContent: '' }), addEventListener: (k, f) => { if (k === 'click') w.clicks.push(f); } };
  const window = { ARENA_GAMES_FULL: [{ id: GID, manifest: { resultType } }], ARENA_HANDOFF: async (o) => { w.handed.push(o); return { ok: true }; },
    ARENA_HOSTED_SESSION_KEY: async () => ({ pubHex: PUB, pkcs8Hex: h.session }) };
  w.win = window; if (late) delete window.ARENA_GAMES_FULL;
  const env = { C: { ...H, keptMoveSession: async () => PUB, askRunBegun: (a) => { const p = askRunBegun(a); w.reads.push(p); return p; } }, window, document, store: () => store, tab: () => tab, openingMoves: new Map(), HOSTER_WAIT: 'arena.hoster.wait.v1',
    walletTag: () => 'w', openEntry: () => null, notMine: new Set(), navigator: { locks }, location: { href: 'https://lobby.example/', origin: 'https://lobby.example', pathname: '/', search: '' },
    card: () => {}, close: () => {}, roundCrumbs: () => [], openKeptMove: async (p) => { w.opened.push(p.handoff.round); },
    fetch: async (u, init) => {
      if (new URL(u).pathname === '/transcript') {
        w.read.push({ url: u, headers: init.headers }); const t = w.runAt[new URL(u).origin];
        if (t === null || t === undefined) throw new Error('silent');
        return { ok: true, headers: { get: (k) => (k === 'x-ticks' ? String(t) : null) } };
      }
      w.asked.push(new URL(u).origin); if (!alive) throw new Error('refused'); return { status: 200 }; },
    setInterval: (f) => w.ticks.push(f), clearInterval: (n) => { w.ticks[n - 1] = null; }, Date: { now: () => globalThis.Date.now() + w.offset }, console: { log: () => {}, warn: () => {}, error: () => {} } };
  const src = [cut('      // also an entry another tab of this wallet', '      let waiting = null, waitSaid = null;'), cut('      const waitOwned = new Map()', '      // THE TAB WAS CLOSED WHILE HE WAITED'), cut('      const letGo = (p, rec) => ', '      // LEAVING THIS PAGE WHILE A MOVE'),
    cut(PAGE.includes('      // BACK FROM A GAME NODE THAT IS DEAD') ? '      // BACK FROM A GAME NODE THAT IS DEAD' : '      let movingOn = false;', '      window.ARENA_HOSTED_MOVE_ON = moveOn;'), 'return { moveOn };'].join('\n');
  Object.assign(w, new Function(...Object.keys(env), src)(...Object.values(env)));
  w.waits = () => window.ARENA_HOSTER_WAITS();
  w.words = () => w.tile.boxes.map((b) => b.textContent).join('|');
  w.tick = async () => { for (const f of w.ticks) if (f) f(); await flush(); };
  w.press = async (t = w.tile) => { const ev = { stopped: false, target: { closest: () => t }, preventDefault: () => {}, stopImmediatePropagation: () => { ev.stopped = true; } };
    for (const f of w.clicks) f(ev); await flush(); await Promise.all(w.reads); await flush(); return ev.stopped; };
  w.returned = () => !!H.handoffRecordOf(store, RID).returned;
  w.pending = () => !!H.handoffPendingOf(tab);
  return w;
}
const asToday = (w) => { assert.equal(w.words(), ''); assert.equal(w.handed.length, 0); assert.equal(w.returned(), true); assert.equal(w.pending(), false); assert.equal(w.waits(), false); };

test('#7119 its node dead: the round is offered on its tile, nothing is sent and the hand-off stays', async () => {
  const w = page(); await w.moveOn(); await flush();
  assert.deepEqual(w.asked, [at(1)], 'the node he was sent to is asked, once');
  assert.match(w.words(), /^Your paid round is waiting\. Play it now\. 2[45] s left$/);
  assert.equal(w.handed.length, 0); assert.equal(w.returned(), false); assert.equal(w.pending(), true);
  assert.equal(w.waits(), true, 'no other entry is made meanwhile');
  await w.moveOn(); await flush(); assert.equal(w.asked.length, 1, 'the pageshow after it asks nothing again');
});
test('#7119 one press: the same entry and session go on, the silent node skipped; the tap reaches no join', async () => {
  const w = page(); await w.moveOn(); await flush();
  assert.equal(await w.press(w.other), false, 'another tile is not caught');
  assert.equal(await w.press(), true);
  assert.equal(await w.press(), false);
  assert.equal(w.handed.length, 1);
  const o = w.handed[0];
  assert.equal(o.roundIdHex, RID); assert.equal(o.entryIdHex, ENTRY); assert.equal(o.sessionKeyPkcs8, h.session); assert.equal(o.sessionPubHex, PUB);
  assert.deepEqual(o.skip, [node(1)]); assert.deepEqual(o.committee.map((c) => c.node), [1, 2, 3].map(node));
  assert.equal(o.staked, true); assert.equal(o.offMs, 0); assert.ok(o.startByMs > Date.now()); assert.equal(o.moved, undefined);
  assert.equal(w.words(), '');
});
test('#7119 its node answers: he left, as before', async () => { const w = page({ alive: true }); await w.moveOn(); await flush(); assert.equal(w.asked.length, 1); asToday(w); });
test('#7119 the start is over: let go, and no node is asked', async () => { const w = page({ startIn: -1000 }); await w.moveOn(); await flush(); assert.equal(w.asked.length, 0); asToday(w); });
test('#7119 no start deadline kept (a free entry, or a record from before): as before', async () => { const w = page({ startIn: null }); await w.moveOn(); await flush(); assert.equal(w.asked.length, 0); asToday(w); });
test('#7119 the offer ends at the start deadline', async () => {
  const w = page(); await w.moveOn(); await flush(); w.offset = 30000; await w.tick();
  asToday(w); assert.equal(await w.press(), false);
});
test('#7119 the offer ends when the record says he came back', async () => {
  const w = page(); await w.moveOn(); await flush();
  H.handoffRemember(w.store, { ...H.handoffRecordOf(w.store, RID), returned: Date.now() }); await w.tick();
  asToday(w);
});
test('#7119 a hidden choice is opened first, nothing offered', async () => { const w = page({ resultType: 3 }); await w.moveOn(); await flush(); assert.deepEqual(w.opened, [RID]); asToday(w); });
test('#7119 another tab has the entry: no offer, and its record is left as it is', async () => {
  const w = page({ own: false }); w.moveOn(); await flush();
  assert.equal(w.words(), ''); assert.equal(w.asked.length, 0); assert.equal(w.returned(), false);
});

test('#7119 a second tab opened while the offer stands leaves it', async () => {
  const a = page(); await a.moveOn(); await flush(); assert.match(a.words(), /Play it now/);
  const b = page({ of: a }); await b.moveOn(); await flush();
  assert.equal(a.returned(), false, 'the second tab marked the record as come back'); assert.deepEqual(b.opened, []);
  await a.tick(); assert.match(a.words(), /Play it now/);
  assert.equal(await a.press(), true); assert.equal(a.handed.length, 1);
});
test('#7119 the first tab closed: the second one does as before', async () => {
  const a = page(); await a.moveOn(); await flush(); a.locks.held.clear();
  const b = page({ of: a }); await b.moveOn(); await flush();
  assert.equal(b.returned(), true); assert.equal(b.words(), ''); assert.equal(b.waits(), false); assert.deepEqual(b.opened, [RID]);
});
// a newer record of another round: the older one is then looked at by letGoRecords alone
const newer = (w) => { const r = H.handoffRecordOf(w.store, RID), id = 'bb'.repeat(32);
  H.handoffRemember(w.store, { ...r, round: id, entry: '88'.repeat(32), sent: [{ ...r.sent[0], atMs: Date.now() + 1000 }] }); return id; };
for (const held of [true, false]) test(`#7119 an older round with a hidden choice, ${held ? 'another tab has it: left alone' : 'its tab closed: looked for from here'}`, async () => {
  const a = page(); const id = newer(a); if (held) a.locks.held.add(lockName);
  const b = page({ of: a, resultType: 3 }); await b.moveOn(); await flush();
  assert.deepEqual(b.opened, held ? [id] : [id, RID]); assert.equal(b.returned(), !held);
});

// THE ORDER OF THE REAL PAGE: moveOn runs at page start, the list of the games is set later
const NEWER = 'aa'.repeat(32), LIST = [NEWER, GID].map((id) => ({ id, name: 'game', devKey: 'dd', manifest: { resultType: 1 } }));   // as the page has it: every version its own entry
const until = async (ok) => { for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 20)); assert.ok(ok()); };
test('#7119 the games are read after moveOn: held meanwhile, then offered on the tile of a newer version', async () => {
  const w = page({ late: true }); w.tile.dataset.game = NEWER; const run = w.moveOn(); await flush();
  assert.equal(w.waits(), true, 'no second entry meanwhile'); assert.equal(w.words(), ''); assert.deepEqual(w.asked, []); assert.equal(w.returned(), false);
  const b = page({ of: w, late: true }); await b.moveOn(); assert.equal(w.returned(), false, 'a second tab leaves it while the list is read');
  w.win.ARENA_GAMES_FULL = LIST; await run; await flush();
  assert.match(w.words(), /Play it now/); assert.equal(await w.press(), true); assert.equal(w.handed.length, 1);
});
test('#7119 the games never come: at the start deadline let go, as before', async () => {
  const w = page({ late: true }); const run = w.moveOn(); await flush(); assert.equal(w.returned(), false);
  w.offset = 30000; await run; await flush(); asToday(w); assert.deepEqual(w.asked, []); assert.equal(w.locks.held.size, 0);
});
test('#7119 a hidden choice, the games read late: opened first, nothing offered', async () => {
  const w = page({ late: true }); const run = w.moveOn(); await flush(); assert.deepEqual(w.opened, []);
  w.win.ARENA_GAMES_FULL = [{ id: GID, manifest: { resultType: 3 } }]; await run; await flush(); assert.deepEqual(w.opened, [RID]); asToday(w);
});
test('#7119 no start deadline: nothing waits for the games', async () => { const w = page({ late: true, startIn: null }); await w.moveOn(); await flush(); asToday(w); });
test('#7119 no tile of the page carries the game: the other games are not held', async () => {
  const w = page(); w.tile.dataset.game = OTHER; await w.moveOn(); await flush();
  assert.equal(w.waits(), false); assert.equal(await w.press(w.other), false, 'another tile joins'); assert.equal(w.returned(), false);
});

test('#7119 the doors of a node\'s advert go along with the offer: the next node is handed them again', async () => {
  const w = page({ door: true }); await w.moveOn(); await flush();
  assert.equal(await w.press(), true);
  const o = w.handed[0];
  assert.deepEqual(o.committee.map((c) => c.endpoint.replace(/\/$/, '')), [at(1), at(2), at(3), 'https://door2.example']);
  assert.deepEqual(o.committee.map((c) => c.node), [1, 2, 3, 2].map(node));
  assert.equal(o.nodes.length, 3, 'the ranks alone are asked for the round');
  // a door repeats its node: the record and the notice name each node once
  assert.equal([...PAGE.matchAll(/drawn(?:: |\()\[\.\.\.new Set\(o\.committee\.map\(/g)].length, 2);
});

const ASKING = 'Your paid round: asking its nodes whether it had begun.';
test('#7119 its node took a first mark and is gone, two others hold the run: not offered, he left, never begun a second time', async () => {
  const w = page(); w.runAt[at(2)] = 40; w.runAt[at(3)] = 40;
  await w.moveOn(); await flush();
  assert.equal(w.read.length, 3, 'every node of the round is asked');
  assert.match(w.read[0].url, new RegExp(`/transcript\\?round=${RID}&entry=${ENTRY}$`));
  assert.match(w.read[0].headers['x-arena-inputs-read'], /^[0-9a-f]{64}:\d+:[0-9a-f]{128}$/, 'the read is signed by the entry\'s session key');
  asToday(w);
  assert.equal(await w.press(), false); assert.equal(w.handed.length, 0);
});
test('#7119 one node alone holds the run: that is enough not to offer it', async () => {
  const w = page({ n: 7, threshold: 5 }); w.runAt[at(7)] = 1;
  await w.moveOn(); await flush(); asToday(w);
});
test('#7119 four of seven silent: not offered and the tap held, then they answer and it is offered', async () => {
  const w = page({ n: 7, threshold: 5 }); for (const i of [2, 3, 4]) w.runAt[at(i)] = null;
  await w.moveOn(); await flush();
  assert.equal(w.words(), ASKING); assert.equal(w.returned(), false); assert.equal(w.pending(), true); assert.equal(w.waits(), true);
  assert.equal(await w.press(), true, 'the tap reaches no join'); assert.equal(w.handed.length, 0);
  for (const i of [2, 3, 4]) w.runAt[at(i)] = 0;
  const before = w.read.length; await w.tick(); assert.equal(w.read.length, before, 'not asked again before 3 s');
  w.offset = 3000; await w.tick(); await Promise.all(w.reads); await flush(); await w.tick();
  assert.equal(w.read.length, before + 7);
  assert.match(w.words(), /^Your paid round is waiting/);
  await w.press(); assert.equal(w.handed.length, 1);
});
test('#7119 too few ever answer: at the start deadline it is let go as before, nothing handed over', async () => {
  const w = page({ n: 7, threshold: 5 }); for (const i of [2, 3, 4]) w.runAt[at(i)] = null;
  await w.moveOn(); await flush(); w.offset = 30000; await w.tick(); asToday(w);
});
test('#7119 begun between the offer and the press (its node had come back): no hand-over', async () => {
  const w = page(); await w.moveOn(); await flush();
  assert.match(w.words(), /^Your paid round is waiting/);
  const before = w.read.length; w.runAt[at(1)] = 12;
  assert.equal(await w.press(), true);
  assert.equal(w.read.length, before + 3, 'asked again right before the hand-over'); asToday(w);
});
test('#7119 a device\'s clock 6 min off: the read is signed with the nodes\' time, so they answer and the round is offered', async () => {
  const w = page({ n: 7, threshold: 5 }); let asked = 0;
  w.win.ARENA_CLOCK_ASK = async () => { asked++; }; w.win.ARENA_CLOCK_BEHIND = () => (asked ? 360000 : null);
  const before = Date.now(); await w.moveOn(); await flush(); await Promise.all(w.reads); await flush();
  const signed = w.read.map((r) => parseInputsRead(r.headers[INPUTS_READ_HEADER]).atMs);
  assert.equal(signed.length, 7); for (const t of signed) assert.ok(Math.abs(t - before - 360000) < INPUTS_READ_SKEW_MS / 2, `signed ${t - before} ms ahead`);
  assert.match(w.words(), /^Your paid round is waiting/);
});

// kanban #8110: a round already sent out is never opened again with its hand-over, but for the #7119 offer, which asks twice whether the run had begun.
// The page builds the address with the hand-over in ARENA_HANDOFF alone (stubbed here): `addresses` records what that call would open, by the page's own handoffPlayUrl
const addresses = (w) => { const opened = []; const hand = w.win.ARENA_HANDOFF;
  w.win.ARENA_HANDOFF = async (o) => { opened.push(H.handoffPlayUrl(at(2), h)); return hand(o); };
  return () => opened.filter((u) => u.includes('arena-handoff=')); };
const WHOLE_RUN = 5400;
test('#8110 a run its nodes hold to its end is not offered and not opened again', async () => {
  const w = page(), opened = addresses(w); w.runAt[at(2)] = WHOLE_RUN; w.runAt[at(3)] = WHOLE_RUN;
  await w.moveOn(); await flush();
  assert.deepEqual(w.asked, [at(1)], 'the node he was sent to is asked whether it stands, once');
  assert.equal(w.read.length, 3, 'every node of the round is asked how far the run is');
  assert.equal(w.words(), '', 'no offer on the tile');
  assert.equal(await w.press(), false, 'the tile is the join\'s again');
  assert.deepEqual(opened(), []); asToday(w);
});
test('#8110 the run ends between the offer and the press', async () => {
  const w = page(), opened = addresses(w); await w.moveOn(); await flush();
  assert.match(w.words(), /^Your paid round is waiting/); assert.equal(w.reads.length, 1, 'the first ask: not begun');
  for (const i of [1, 2, 3]) w.runAt[at(i)] = WHOLE_RUN;
  assert.equal(await w.press(), true);
  assert.equal(w.reads.length, 2, 'asked again right before the hand-over');
  assert.deepEqual(opened(), []); asToday(w);
});
// another tab of the same browser and wallet: the entry kept without its session key, and the page's own openEntry and ARENA_HOSTER_REOPEN, the way to such an entry.
// The start's run() behind it is stood in for by the one hand-over it ends in
async function otherTab(sent) {
  const store = storage(), locks = { query: async () => ({ held: [] }) }, handed = [], keys = [];
  H.handoffRemember(store, { round: RID, game: GID, entry: ENTRY, session: PUB, name: '', drawn: [1, 2, 3].map(node), threshold: 2, index: 0, clients: [CLIENT],
    hosters: [1, 2, 3].map((i) => ({ node: node(i), endpoint: at(i), origin: at(i), rank: i })), sent: sent ? [{ node: node(1), origin: at(1), rank: 1, atMs: Date.now() }] : [], expires: h.expires, stake: 100 });
  store.setItem('arena.hoster.open.v1', JSON.stringify({ roundIdHex: RID, entryIdHex: ENTRY, gameId: GID, sessionKeyPkcs8: null, sessionPubHex: PUB, startByMs: Date.now() + 25000, wallet: 'w' }));
  const window = { ARENA_HOSTED_SESSION_KEY: async () => { keys.push(1); return { pubHex: PUB, pkcs8Hex: h.session }; }, ARENA_HANDOFF: async (o) => { handed.push(o); return { ok: true }; } };
  const env = { C: H, window, store: () => store, document: { hidden: false }, navigator: { locks }, notMine: new Set(), HOSTER_OPEN: 'arena.hoster.open.v1', waitKey: () => lockName };
  const src = [cut('      const openEntry = () => {', '      // AND IN THIS BROWSER, WITHOUT ITS SESSION KEY'), cut('      window.ARENA_HOSTER_REOPEN = async', '      // BACK WITHOUT ?returned')].join('\n');
  new Function(...Object.keys(env), src)(...Object.values(env));
  const o = await window.ARENA_HOSTER_REOPEN(); if (o) await window.ARENA_HANDOFF(o);
  return { handed, keys };
}
test('#8110 opened by another tab: a record with `sent` is no open entry', async () => {
  const gone = await otherTab(true);
  assert.equal(gone.handed.length, 0, 'no ARENA_HANDOFF call'); assert.equal(gone.keys.length, 0, 'no session key is made for it');
  const kept = await otherTab(false);
  assert.equal(kept.handed.length, 1, 'the same entry, never sent out, is opened: the way is driven'); assert.equal(kept.handed[0].sessionKeyPkcs8, h.session);
});
