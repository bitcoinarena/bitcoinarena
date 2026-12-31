// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6083: the lobby's own code (index.html, cut as it stands, its start() included) over the real records of handoff.js: one storage for the browser, one for each tab,
// each wallet its own session key. A critic of the change wrote the first of these; each says what the player was promised.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as K from '../src/kept-move.js';
import * as H from '../src/handoff.js';
import { forgetRounds } from '../src/join.js';
import { rpsTable } from './rps-table-6083.js';
import { fastClock } from './fast-clock.js';

fastClock();
const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const until = async (f, ms) => { const t0 = Date.now(); while (!f() && Date.now() - t0 < ms) await wait(50); };
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
const shelf = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); } }; };
// the page's own code (as the author's `confirming` cuts it) over the REAL records of handoff.js; `local` = localStorage (all tabs), `tab` = sessionStorage (this tab)
const page = (t, { local, tab, stake = null, fetcher = t.fetch, search = '', kept = null }) => {
  const cut = (x, y, from = 0) => { const i = PAGE.indexOf(x, from), j = PAGE.indexOf(y, i); assert.ok(i > 0 && j > i, x); return PAGE.slice(i, j); };
  const lob = cut('      const openingMoves = new Map();', '      window.ARENA_HOSTED_MOVE_ON = moveOn;'), ret = cut('      const returnedSearch = ', '      // THE CONFIRMATION PAGE');
  const conf = cut('        const hiddenStake = (req) =>', '        const onRequest = async (event) => {'), start = cut('      const start = () => {\n        const rid = C.handoffReturned', '      if (document.readyState');
  const C = { ...H, ...K, handoffSignedResult: async () => ({ ok: false, why: 'x' }) }, cards = [], location = { search, pathname: '/site/', assign() {} };
  const window = { ...(kept ? { ARENA_KEPT_LOCK: (r, player) => (String(player) === String(t.player) ? kept : null) } : {}), ARENA_CONFIRM_ACTS: { stake }, ARENA_STAKE_MADE: {}, ARENA_PLAY_FRAME_AT: { round: t.handoff.round } };
  const ctx = { C, window, emb: {}, rid: t.handoff.round, rec: H.handoffRecordOf(local, t.handoff.round), verify: t.verify, tab: () => tab, store: () => local, rebuilt: async () => null, fetch: fetcher, confirmPage() {},
    card: (...x) => { cards.push(x[0]); return {}; }, close() {}, setInterval, clearInterval, setTimeout, URLSearchParams, location, history: { replaceState() {} }, document: { addEventListener() {}, createElement: () => ({ style: {}, setAttribute() {}, append() {} , remove() {} }), body: { appendChild() {} } },
    console: { log() {}, warn() {}, error() {} }, Date, Set, Map, String, Math, Number, Promise, Array, Object, crypto };
  vm.runInNewContext('let offered = null;\n' + lob + ret + start + '{\n' + conf + '\nconst req = { kind: "stake", session: "' + t.session + '", commit: "ab".repeat(32), stake: 100 };\nwindow.stake = async () => settleStake(req, await act(req)); }\nwindow.moveOn = moveOn; window.start = start;', ctx);
  return { window, cards };
};
const record = (t, over) => ({ round: t.handoff.round, game: t.handoff.game, entry: null, session: t.session, stake: 100, drawn: t.handoff.committee.map((x) => x.node), threshold: 5, index: 0, clients: [t.handoff.client],
  hosters: [], sent: [{ node: t.handoff.hoster, origin: t.seats[0], rank: 1, atMs: Date.now() }], expires: t.handoff.expires, ...over });
const reopen = (t, local, session) => { const was = H.handoffRecordOf(local, t.handoff.round);   // index.html ARENA_HANDOFF: the record written anew for the wallet of the tab that opens the round
  H.handoffRemember(local, record(t, { session, entry: K.keptStakeEntry(was, { session, resultType: 3 }) })); };

test('#6083 one wallet, staked, the lobby reloaded - the move is opened', async () => {
  forgetRounds(); const t = await rpsTable({ closeInMs: 1000 }), local = shelf(), tab = shelf(); H.handoffPendingKeep(tab, t.handoff, { threshold: 5 }); H.handoffRemember(local, record(t, { entry: t.mine }));
  page(t, { local, tab }).window.start(); await until(() => t.revealed.size === 7, 10500); assert.equal(t.revealed.size, 7); t.close();
});
test('#6083 two wallets in two tabs of one browser at one table: A staked, B opened the table and staked, A reloads - A\'s move is still opened', async () => {
  forgetRounds(); const t = await rpsTable({ closeInMs: 1000 }), local = shelf(), tabA = shelf(); H.handoffPendingKeep(tabA, t.handoff, { threshold: 5 }); H.handoffRemember(local, record(t, { entry: t.mine }));
  reopen(t, local, t.oppSession); H.handoffRemember(local, { ...H.handoffRecordOf(local, t.handoff.round), entry: t.opp });   // B's stake goes out (index.html "named in the round's record too")
  page(t, { local, tab: tabA }).window.start(); await until(() => t.revealed.size === 7, 11500); assert.equal(t.revealed.size, 7, 'no seat holds A\'s move at close + 10 s: FORFEIT'); t.close();
});
test('#6083 B only opened that table and staked nothing: A\'s move is still opened', async () => {
  forgetRounds(); const t = await rpsTable({ closeInMs: 1000 }), local = shelf(), tabA = shelf(); H.handoffPendingKeep(tabA, t.handoff, { threshold: 5 }); H.handoffRemember(local, record(t, { entry: t.mine })); reopen(t, local, t.oppSession);
  page(t, { local, tab: tabA }).window.start(); await until(() => t.revealed.size === 7, 10500); assert.equal(t.revealed.size, 7); t.close();
});
test('#6083 A\'s stake is not confirmed yet, B opens the same table: A is not told "Not entered" while his stake may count', async () => {
  forgetRounds(); const t = await rpsTable({ closeInMs: 4000 }), local = shelf(), tabA = shelf(); H.handoffPendingKeep(tabA, t.handoff, { threshold: 5 }); H.handoffRemember(local, record(t, {}));
  const p = page(t, { local, tab: tabA, stake: async () => { H.handoffRemember(local, record(t, { entry: t.mine })); p.window.ARENA_STAKE_MADE[t.handoff.round] = { entries: [t.mine], maybe: true, held: false }; reopen(t, local, t.oppSession); return { ok: false, why: 'no seat took it' }; } });
  const out = await p.window.stake(), at = Date.now(); assert.ok(out.ok || at >= t.closeMs, `said "${out.why}" ${t.closeMs - at} ms before the close`); t.close();
});
test('#6083 the tab\'s storage refuses the handoff: "not confirmed before the table closed" is not said before the table closed, and the entry stays named', async () => {
  forgetRounds(); const t = await rpsTable({ closeInMs: 4000 }), local = shelf(), tab = { getItem: () => null, setItem() { throw new Error('QuotaExceededError'); }, removeItem() {} }; H.handoffPendingKeep(tab, t.handoff, { threshold: 5 }); H.handoffRemember(local, record(t, {}));
  const p = page(t, { local, tab, stake: async () => { H.handoffRemember(local, record(t, { entry: t.mine })); p.window.ARENA_STAKE_MADE[t.handoff.round] = { entries: [t.mine], maybe: true, held: false }; return { ok: false, why: 'no seat took it' }; } });
  const out = await p.window.stake(), at = Date.now(); assert.ok(out.ok || at >= t.closeMs, `said "${out.why}" ${t.closeMs - at} ms before the close; entry in the record: ${H.handoffRecordOf(local, t.handoff.round).entry}`); t.close();
});
test('#6083 the browser\'s storage refuses the record: a stake that may count is not called "Not entered" before the close', async () => {
  forgetRounds(); const t = await rpsTable({ closeInMs: 4000 }), local = shelf(), tab = shelf(); H.handoffPendingKeep(tab, t.handoff, { threshold: 5 }); H.handoffRemember(local, record(t, {})); local.setItem = () => { throw new Error('QuotaExceededError'); };
  const p = page(t, { local, tab, stake: async () => { H.handoffRemember(local, record(t, { entry: t.mine })); p.window.ARENA_STAKE_MADE[t.handoff.round] = { entries: [t.mine], maybe: true, held: false }; return { ok: false, why: 'no seat took it' }; } });
  const out = await p.window.stake(), at = Date.now(); assert.ok(out.ok || at >= t.closeMs, `said "${out.why}" ${t.closeMs - at} ms before the close`); t.close();
});
test('#6083 staked, back to the lobby, another game that takes the whole tab, back from it (?returned=<that round>): the first move is opened', async () => {
  forgetRounds(); const t = await rpsTable({ closeInMs: 1000 }), local = shelf(), tab = shelf(); H.handoffPendingKeep(tab, t.handoff, { threshold: 5 }); H.handoffRemember(local, record(t, { entry: t.mine }));
  page(t, { local, tab, search: '?returned=' + 'cc'.repeat(32) }).window.start(); await until(() => t.revealed.size === 7, 10500); assert.equal(t.revealed.size, 7); t.close();
});
const b33 = new Uint8Array(33).fill(2), FIELDS = { paymentImage: { kind: 'point', bytes: b33 }, amountMsat: 100000n, claimPk: b33, refundPk: b33, expiration: 1000 };
const lock = (over = {}) => { const k = { kept: { state: 'accepted', entry: null, committedTo: null, lock: { fields: FIELDS, feeLock: { fields: FIELDS } }, ...over }, claimFor: null, done: 0, committed: () => { k.done += 1; } }; return k; };
test('#6083 reloaded after the entry went out and before a seat had its lock: the kept lock is handed on, for that entry, until the seats hold it', async () => {
  forgetRounds(); const t = await rpsTable({ closeInMs: 5000 }), local = shelf(), tab = shelf(), k = lock({ entry: t.mine }); H.handoffPendingKeep(tab, t.handoff, { threshold: 5 }); H.handoffRemember(local, record(t, { entry: t.mine })); const at = Date.now();
  t.accepted = () => Date.now() > at + 1500 || t.locks.length >= 60;   // posts without a pause leave the test's clock standing: they end at the number that is too many
  page(t, { local, tab, kept: k }).window.start(); await until(() => k.done, 4800); assert.equal(k.done, 1, 'noted as committed once');
  assert.ok(t.locks.every((x) => x.entry === t.mine) && new Set(t.locks.filter((x) => x.door === '/lock').map((x) => x.seat)).size === 7 && t.locks.some((x) => x.door === '/fee-lock')); assert.ok(t.locks.length < 60, `${t.locks.length} posts`); t.close();
});
test('#6083 a lock the seats hold already is not handed again', async () => {
  forgetRounds(); const t = await rpsTable({ closeInMs: 1500 }), local = shelf(), tab = shelf(); H.handoffPendingKeep(tab, t.handoff, { threshold: 5 }); H.handoffRemember(local, record(t, { entry: t.mine }));
  page(t, { local, tab, kept: lock({ entry: t.mine, committedTo: t.mine }) }).window.start(); await wait(1000); assert.equal(t.locks.length, 0); t.close();
});
test('#6083 the entry named but never sent: no seat knows it, so the player may choose again with the lock he has', async () => {
  forgetRounds(); const t = await rpsTable({ closeInMs: 9000 }), local = shelf(), tab = shelf(), lost = 'de'.repeat(32); H.handoffPendingKeep(tab, t.handoff, { threshold: 5 }); H.handoffRemember(local, record(t, { entry: lost }));
  page(t, { local, tab, kept: lock({ entry: lost }) }).window.start(); await until(() => H.handoffRecordOf(local, t.handoff.round).entry === null, 6000); assert.equal(H.handoffRecordOf(local, t.handoff.round).entry, null); assert.equal(t.locks.length, 0); t.close();
});
test('#6083 the guardians accept the lock after the join stopped waiting: it is handed on, and the game is told "entered" then', async () => {
  forgetRounds(); const t = await rpsTable({ closeInMs: 6000 }), local = shelf(), tab = shelf(), k = lock({ entry: t.mine }); H.handoffPendingKeep(tab, t.handoff, { threshold: 5 }); H.handoffRemember(local, record(t, {})); const at = Date.now(); t.accepted = () => Date.now() > at + 2000;
  const p = page(t, { local, tab, kept: k, stake: async () => { H.handoffRemember(local, record(t, { entry: t.mine })); p.window.ARENA_STAKE_MADE[t.handoff.round] = { entries: [t.mine], maybe: true, held: false }; return { ok: false, why: 'the federation did not decide on it within 60 s' }; } });
  const out = await p.window.stake(); assert.equal(out.ok, true); assert.ok(Date.now() < t.closeMs && Date.now() > at + 2000); t.close();
});
test('#6083 the guardians refuse the lock: said at once, and nothing is promised', async () => {
  forgetRounds(); const t = await rpsTable({ closeInMs: 6000 }), local = shelf(), tab = shelf(), k = lock({ entry: t.mine }); t.accepted = () => false; H.handoffPendingKeep(tab, t.handoff, { threshold: 5 }); H.handoffRemember(local, record(t, {})); setTimeout(() => { k.kept.state = 'refused'; }, 800);
  const p = page(t, { local, tab, kept: k, stake: async () => { H.handoffRemember(local, record(t, { entry: t.mine })); p.window.ARENA_STAKE_MADE[t.handoff.round] = { entries: [t.mine], maybe: true, held: false }; return { ok: false, why: 'x' }; } });
  const out = await p.window.stake(); assert.equal(out.why, K.KEPT_STAKE_REFUSED); assert.ok(Date.now() < t.closeMs); assert.equal(H.handoffRecordOf(local, t.handoff.round).entry, null, 'free to choose again'); assert.match(PAGE, /lockRefusedByFederation\(sent\.why \|\| ''\)/); t.close();
});
test('#6083 after a reload the tile does not open the table he is at: another round is picked, and that one answers in words', async () => {
  forgetRounds(); const t = await rpsTable({ closeInMs: 1500 }), local = shelf(), tab = shelf(); H.handoffPendingKeep(tab, t.handoff, { threshold: 5 }); H.handoffRemember(local, record(t, { entry: t.mine })); const p = page(t, { local, tab });
  assert.equal(p.window.ARENA_AT_TABLE(t.handoff.round), false); p.window.start(); await until(() => p.window.ARENA_AT_TABLE(t.handoff.round), 1000); assert.equal(p.window.ARENA_AT_TABLE(t.handoff.round), true); assert.equal(p.window.ARENA_AT_TABLE('ee'.repeat(32)), false);
  await until(() => !p.window.ARENA_AT_TABLE(t.handoff.round), 11000); assert.equal(p.window.ARENA_AT_TABLE(t.handoff.round), false, 'over: let go');
  const rows = PAGE.indexOf('const openRows = () =>'); assert.match(PAGE.slice(rows, rows + 900), /!\(window\.ARENA_AT_TABLE && window\.ARENA_AT_TABLE\(r\.id\)\)/);
  const go = PAGE.indexOf('window.ARENA_HANDOFF = async (o) => {'), refuse = PAGE.indexOf('if (stands && !o.entryIdHex) return { ok: false', go), sends = PAGE.indexOf('C.handoffRemember(store(), { round: o.roundIdHex', go); assert.ok(refuse > go && sends > refuse, 'before the record is written anew'); t.close();
});
