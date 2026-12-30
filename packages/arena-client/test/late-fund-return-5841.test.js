// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5841: a pocket.fund answered after the lobby gave up is handed straight back with its very notes. What the frame does by itself where no answer ever comes stands in frame-dues (#5414).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { framedRoundOf } from '../src/pocket-lobby.js';
import { walletFrameClient, WALLET_FRAME_PROTO } from '../src/wallet-frame.js';

const TRUSTED = 'https://arena-verify.github.io', session = 'ab'.repeat(32), ROUND = 'cd'.repeat(32);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const client = ({ ms = 20, longMs = 40 } = {}) => { let on = null; const posted = [], returned = [], frame = { postMessage: (m) => posted.push(m) };
  const c = walletFrameClient(frame, `${TRUSTED}/login.html`, { listen: (f) => { on = f; }, ms, longMs, onLateReturn: (round, r) => returned.push({ round, r }) });
  return { c, posted, returned, say: (id, data, from = {}) => on({ source: frame, origin: TRUSTED, ...from, data: { proto: WALLET_FRAME_PROTO, id, ...data } }) }; };

test('#5841 a late pocket.fund answer with notes is returned at once; a late answer without notes is not', async () => {
  const { c, posted, returned, say } = client(), notes = { ok: true, round: ROUND, ecash: 'notes1' };
  assert.equal((await c.fund({ contract: '00', session })).why, 'the wallet did not answer');
  say(posted[0].id, notes, { origin: 'https://seat1.example' }); say(posted[0].id, notes, { source: {} }); assert.equal(posted.length, 1, 'only the frame itself is heard');
  say(posted[0].id, notes); assert.equal(posted.length, 2, 'the late notes are handed back'); assert.equal(posted[1].ask, 'pocket.return'); assert.deepEqual(posted[1].args, { round: ROUND, ecash: 'notes1', session });
  say(posted[1].id, { ok: true }); await sleep(5); assert.deepEqual(returned, [{ round: ROUND, r: { proto: WALLET_FRAME_PROTO, id: posted[1].id, ok: true } }]);
  say(posted[0].id, notes); assert.equal(posted.length, 2, 'a second copy of the same answer does nothing more');
  await c.fund({ contract: '00', session }); say(posted[2].id, { ok: false, why: 'x' }); assert.equal(posted.length, 3, 'a refused fund answered late moves nothing');
  await c.balance(); say(posted[3].id, { ok: true, ecash: 'n', round: 'ee' }); assert.equal(posted.length, 4, 'a late answer of a plain read is ignored');
});
test('#5841 an answer in time is the lobby\'s, and a second copy of it hands nothing back: the stake may be in', async () => {
  const { c, posted, say } = client(), p = c.fund({ contract: '00', session }); say(posted[0].id, { ok: true, round: ROUND, ecash: 'notes1' }); assert.equal((await p).ecash, 'notes1');
  await sleep(60); say(posted[0].id, { ok: true, round: ROUND, ecash: 'notes1' }); assert.equal(posted.length, 1);
});
test('#5841 the frame loads itself again while the stake is asked for: told at once, and should the answer come all the same, it is handed back', async () => {
  const { c, posted, returned, say } = client({ ms: 5000, longMs: 5000 }), p = c.fund({ contract: '00', session }); c.gone('it was loaded again', { drop: true }); assert.equal((await p).ok, false);
  // still away: nobody to hand them to - said so, and the frame takes them back by itself
  say(posted[0].id, { ok: true, round: ROUND, ecash: 'notes1' }); await sleep(5); assert.equal(posted.length, 1); assert.equal(returned[0].r.ok, false);
  c.gone(null); const q = c.fund({ contract: '00', session }); c.gone('it was loaded again', { drop: true }); await q; c.gone(null); say(posted[1].id, { ok: true, round: ROUND, ecash: 'notes2' }); assert.equal(posted[2].ask, 'pocket.return'); assert.equal(posted[2].args.ecash, 'notes2');
});
test('#5841 the page: a join given up while the wallet made the pocket takes no notes, and no sweep has the wallet between the notes and the lock', async () => {
  const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8'), i = PAGE.indexOf('receive: async (ecash) => { await hosterWord(named);'), j = PAGE.indexOf("txStep('<- pocket');", i); assert.ok(i > 0 && j > i);
  const src = PAGE.slice(i + 'receive: '.length, PAGE.lastIndexOf(' });', j)), took = [], RID = 'ab'.repeat(32);
  // the page's own pocketRow, which the taking calls: the row of this entry says that a ticket pays it
  const h = PAGE.lastIndexOf('const pocketRow = (what) => {', i), helper = PAGE.slice(h, PAGE.indexOf('const r = await window.ARENA_POCKET.fund(', h)); assert.ok(h > 0 && h + helper.length < i);
  const framed = () => ({ ARENA_POCKET_FRAMED: { [`${RID}:0`]: { contractHex: 'aa', order: 0 } } }), row = (w) => w.ARENA_POCKET_FRAMED[`${RID}:0`];
  const make = (thisJoin, window) => new Function('hosterWord', 'named', 'noHomeFor', 'clockWrong', 'thisJoin', 'window', 'c', 'ARENACLIENT', 'player', 'sessionStorage', `${helper} return (${src});`)(async () => {}, { roundIdHex: RID, round: { entryCloseMs: 5000n } }, () => null, () => null, thisJoin, window, { receiveEcash: async (e) => { took.push(e); return '{"state":"Success"}'; } }, { framedRoundOf }, { order: 0 }, { setItem() {} });
  const left = framed(); await assert.rejects(make({ cancelled: true }, left)('n1'), /given up/); assert.deepEqual(took, []); assert.equal(row(left).ticketed, undefined, 'a join given up is not noted as paid'); assert.equal(left.ARENA_POCKET_FOR, undefined);
  const w = { ...framed(), ARENA_ORDER_BUSY_UNTIL: Date.now() - 1000 }, t0 = Date.now(); const join = { state: 'joining' }; assert.equal((await make(join, w)('n2')).state, 'Success'); assert.ok(w.ARENA_ORDER_BUSY_UNTIL >= t0 + 60000); assert.equal(w.ARENA_POCKET_FOR.join, join); assert.equal(w.ARENA_POCKET_FOR.untilMs, 20000); assert.deepEqual(took, ['n2']); assert.equal(row(w).ticketed, true);
  const far = { ARENA_ORDER_BUSY_UNTIL: t0 + 600000 }; await make(null, far)('n3'); assert.equal(far.ARENA_ORDER_BUSY_UNTIL, t0 + 600000, 'never shortened');
});
test('#5841 the page: the sweep stays away while the join the pocket was funded for goes on, however long, and comes back with its end, its giving up or its lock', async () => {
  const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8'), i = PAGE.indexOf('    window.ARENA_POCKET_SWEEP = async (why) => {'), j = PAGE.indexOf('    setInterval(() => { if (window.ARENA_POCKET) window.ARENA_POCKET_SWEEP', i); assert.ok(i > 0 && j > i);
  const window = { ARENA_POCKET: { state: { paired: true }, sweep: async () => ({ ok: true, sentMsat: 5n }) }, ARENA_ORDER_BUSY_UNTIL: Date.now() - 600000, ARENA_BROWSER_STORE: () => ({ getItem: () => 'inv' }), ARENA_WALLETS: new Map([['ff', { balanceMsat: async () => '5' }]]) };
  new Function('window', 'ARENACLIENT', 'console', PAGE.slice(i, j))(window, { inviteFederationId: () => 'ff', toHex: (x) => x }, { log() {} }); const sweeps = async () => !!(await window.ARENA_POCKET_SWEEP('x'));
  assert.equal(await sweeps(), true); const join = { state: 'joining' }, held = window.ARENA_POCKET_FOR = { join, untilMs: Date.now() + 60000 }; assert.equal(await sweeps(), false); held.untilMs = Date.now() - 1; assert.equal(await sweeps(), true, 'the round is closed: a step that hangs holds nothing up');
  held.untilMs += 60000; join.cancelled = true; assert.equal(await sweeps(), true); held.join = { state: 'refused' }; assert.equal(await sweeps(), true); window.ARENA_POCKET_FOR = null; assert.equal(await sweeps(), true);
  const lock = PAGE.indexOf('window.ARENA_POCKET_FOR = null;'); assert.ok(lock > PAGE.indexOf('const made = await ARENACLIENT.lockStake(') && lock < PAGE.indexOf("window.ARENA_POCKET_SWEEP('after the lock')"), 'let go right after the lock');
});
test('#7202 the page: the rest of a pocket goes back from the federation the wallet frame says it is in, an older frame\'s from the one handed to this page', async () => {
  const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8'), i = PAGE.indexOf('    window.ARENA_POCKET_SWEEP = async (why) => {'), j = PAGE.indexOf('    setInterval(() => { if (window.ARENA_POCKET) window.ARENA_POCKET_SWEEP', i);
  const A = 'aa'.repeat(32), B = 'bb'.repeat(32), swept = [], of = (msat) => ({ balanceMsat: async () => msat }), window = { ARENA_POCKET: { state: { paired: true }, sweep: async ({ haveMsat }) => { swept.push(haveMsat); return { ok: true, sentMsat: haveMsat }; } }, ARENA_BROWSER_STORE: () => ({ getItem: () => 'inv' }), ARENA_WALLETS: new Map([[A, of('1')], [B, of('2')]]) };
  new Function('window', 'ARENACLIENT', 'console', PAGE.slice(i, j))(window, { inviteFederationId: () => A, toHex: (x) => x }, { log() {} });
  await window.ARENA_POCKET_SWEEP('x'); window.ARENA_POCKET_BALANCE = { ok: true, federation: B }; await window.ARENA_POCKET_SWEEP('x'); assert.deepEqual(swept, [1n, 2n]);
});
