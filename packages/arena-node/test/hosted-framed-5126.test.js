// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5126 (the owner 2026-12-15: "Der Einsatz findet aktuell in einem neuen Tab statt, warum?", "Keine neuen Tabs für Einsätze", #5128 "Spiel
// wird in die Lobby eingebettet"): a hosted client framed by the lobby asks the lobby (window.parent) and opens no window; Up or Down v30 is
// 1.9's screen over v28/v29's order. The browser run (both engines, framed, no page opened) is tools' harness; these are the parts a sandbox reads.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { playCsp, frameAncestorsOf } from '../src/hosted-client.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const HOSTED = readFileSync(join(ROOT, 'tools/hosted-games/hosted.js'), 'utf8');
const RID = 'ab'.repeat(32), BACK = 'https://lobby.example/', ORIGIN = 'https://lobby.example';

/** hosted.js's page part in a sandbox: a handoff kept for the address's round, a window whose parent is `parent` (or itself). */
function page({ framed }) {
  const listeners = [], opened = [], posted = [], assigned = [];
  const h = { v: 1, round: RID, game: 'cd'.repeat(32), hoster: '01'.repeat(32), rank: 1, back: BACK, committee: [{ endpoint: 'https://n1.example' }, { endpoint: 'https://n2.example' }], session: '00', expires: Date.now() + 600000 };
  const W = {
    addEventListener: (t, f) => { if (t === 'message') listeners.push(f); },
    removeEventListener: (t, f) => { const i = listeners.indexOf(f); if (i >= 0) listeners.splice(i, 1); },
    open: (...a) => { opened.push(a); return null; },
    sessionStorage: { getItem: () => JSON.stringify(h), setItem: () => {}, removeItem: () => {} },
  };
  const parent = { postMessage: (m, o) => posted.push({ m, o }), closed: false };
  W.parent = framed ? parent : W;
  W.ARENACLIENT = {
    CONFIRM_REQUEST: 'arena-confirm-request', CONFIRM_ANSWER: 'arena-confirm-answer', CONFIRM_READY: 'arena-confirm-ready', CONFIRM_PRICE_SCALE: 100000,
    handoffDecode: () => ({ ok: false, why: 'none' }), handoffCheck: (x) => ({ ok: true, handoff: x }), confirmUrl: (x) => `${x.back}?confirm=${x.round}`,
    handoffReturnUrl: (x) => `${x.back}?returned=${x.round}`, fromHex: () => new Uint8Array(48), fetchGames: () => new Promise(() => {}), joinFromQuery: () => new Promise(() => {}),
  };
  const ctx = { window: W, document: {}, location: { pathname: '/play/' + RID, hash: '', assign: (u) => assigned.push(u) }, history: { replaceState: () => {} },
    crypto: { subtle: { importKey: () => new Promise(() => {}) } }, console: { log: () => {} }, setInterval, clearInterval, setTimeout, URL, Date, Math, Promise, JSON, Object, Error, Number, String };
  runInNewContext(HOSTED, ctx);
  return { A: W.ARENA_HOSTED, W, parent, listeners, opened, posted, assigned };
}

test('#5126 framed by the lobby: the order goes to window.parent at the login page\'s origin at once, no window is opened, the answer comes from it', async () => {
  const p = page({ framed: true });
  p.A.ready.catch(() => {});
  assert.equal(p.A.framedBy(p.W), p.parent);
  const asked = p.A.askOrder({ side: 0, price: 65000, size: 152, expiry: Date.now() + 60000 });
  assert.equal(p.opened.length, 0, 'no new tab or window');
  assert.equal(p.posted.length, 1);
  assert.equal(p.posted[0].o, ORIGIN);
  const req = p.posted[0].m;
  assert.deepEqual([req.type, req.v, req.round, req.kind, req.side, req.price, req.size], ['arena-confirm-request', 1, RID, 'order', 0, 65000, 152]);
  // another frame's or another origin's answer is not taken
  for (const f of [...p.listeners]) f({ source: {}, origin: ORIGIN, data: { type: 'arena-confirm-answer', v: 1, id: req.id, ok: true, result: { entry: 'ff'.repeat(32) } } });
  for (const f of [...p.listeners]) f({ source: p.parent, origin: 'https://evil.example', data: { type: 'arena-confirm-answer', v: 1, id: req.id, ok: true, result: { entry: 'ff'.repeat(32) } } });
  for (const f of [...p.listeners]) f({ source: p.parent, origin: ORIGIN, data: { type: 'arena-confirm-answer', v: 1, id: req.id, ok: true, result: { entry: 'ee'.repeat(32) } } });
  const a = await asked;
  assert.equal(a.ok, true);
  assert.equal(a.result.entry, 'ee'.repeat(32));
});

test('#5126 framed: the way back is a message to the lobby, the frame does not load the login page itself', () => {
  const p = page({ framed: true });
  p.A.ready.catch(() => {});
  p.A.back('the player');
  assert.deepEqual(p.assigned, []);
  assert.deepEqual(JSON.parse(JSON.stringify(p.posted)), [{ m: { type: 'arena-hosted-back', v: 1, round: RID, url: `${BACK}?returned=${RID}` }, o: ORIGIN }]);
});

test('#5126 not framed (a hoster\'s address opened on its own): the confirmation window as before, and the way back by the address', () => {
  const p = page({ framed: false });
  p.A.ready.catch(() => {});
  assert.equal(p.A.framedBy(p.W), null);
  return p.A.askOrder({ side: 1, price: 50000, size: 10, expiry: 0 }).then(() => assert.fail('a blocked window is refused'), (e) => {
    assert.match(e.message, /allow pop-ups/);
    assert.equal(p.opened.length, 1);
    assert.equal(p.opened[0][0], `${BACK}?confirm=${RID}`);
    p.A.back('the player');
    assert.deepEqual(p.assigned, [`${BACK}?returned=${RID}`]);
  });
});

test('#5126 a play page may be framed by an https page (the lobby), and by http only at a plain http node', () => {
  assert.equal(frameAncestorsOf('https://n.example'), 'https:');
  assert.equal(frameAncestorsOf('http://127.0.0.1:9'), 'https: http:');
  assert.match(playCsp({ origin: 'https://n.example', client: Buffer.from('<p>x</p>'), peers: [] }), /; frame-ancestors https:$/);
});

test('#5126 Up or Down v30: 1.9\'s order as 2.0 takes it, the book most seats hand, the outcome most seats name, each order\'s line', () => {
  const W = {};
  runInNewContext(readFileSync(join(ROOT, 'tools/hosted-games/updown-v30.js'), 'utf8'), { window: W, Math, Number, Object, JSON, Array, String });
  const U = W.ARENA_UPDOWN_V30;
  const most = ({ size, price }) => Math.ceil(size * price / 100000 * 1.01);
  const o = U.orderOf({ side: 0, limitPrice: 65000, expiryMs: 123, stakeMsat: 100000, most });
  assert.deepEqual({ ...o }, { side: 0, price: 65000, size: 152, expiry: 123, costSats: 100 });
  assert.ok(most({ size: o.size + 1, price: o.price }) > 100, 'the most shares within the amount');
  assert.equal(U.orderOf({ side: 0, limitPrice: 99000, expiryMs: 0, stakeMsat: 0, most }), null);
  assert.equal(U.orderOf({ side: 1, limitPrice: 50000, expiryMs: 0, stakeMsat: 5000, most }).expiry, 0, 'a limit order without expiry rests to the close');
  const good = { batches: [{ price: 52000 }] }, padded = { batches: [{ price: 52000 }, { price: 1 }] };
  assert.deepEqual(U.majorityBook([good, good, padded], 3), good);
  assert.equal(U.majorityBook([padded, good], 2), null, 'no two seats agree: no book');
  assert.deepEqual(U.majorityBook([padded], 1), padded, 'a one-seat committee');
  assert.equal(U.agreedOutcome([{ outcome: 0 }, { state: 'OPEN' }, { state: 'OPEN' }], 3), null, 'one seat early is not agreed (#4780)');
  assert.equal(U.agreedOutcome([{ outcome: 1, label: 'Down' }, { outcome: 1 }, null], 3).outcome, 1);
  const order = { entry: 'ee'.repeat(32), round: RID, pick: 0 };
  assert.equal(U.lineOf(order, null, null).state, 'open');
  assert.deepEqual({ ...U.lineOf(order, { outcome: 0, final: false, finalAtMs: 9 }, { shares: [180000, 0], cost: 99000 }) },
    { entry: order.entry, round: RID, pick: 0, text: 'order', state: 'settled', payoutMsat: 180000, netMsat: 99000, final: false, finalAtMs: 9 });
  assert.equal(U.lineOf(order, { outcome: 1 }, { shares: [180000, 0], cost: 99000 }).payoutMsat, 0, 'lost: nothing paid');
  assert.equal(U.lineOf(order, { outcome: 0 }, null).state, 'refunded', 'nothing filled: refunded');
});

test('#5126 Up or Down v30\'s market screen is 1.9\'s script with its listed changes only: no exchange asked, nothing of the lobby\'s window read', () => {
  const src = readFileSync(join(ROOT, 'tools/hosted-games/updown-v30-market.js'), 'utf8');
  assert.doesNotMatch(src, /coinbase|polymarket\.com|window\.parent\.ARENA_GAME|https?:\/\/(?!polymarket)/);
  assert.match(src, /^window\.ARENA_UPDOWN_MARKET = function \(A\) \{$/m);
  assert.match(src, /const canCancel = !!A\.market\.cancel && /);
  // no fetch of its own: every read goes through the market it is handed (the round's seats)
  assert.doesNotMatch(src, /\bfetch\(/);
});

test('#5126 cancel and sell go to the framing lobby too, offered once its ready names them; never from another frame or origin', async () => {
  const p = page({ framed: true });
  p.A.ready.catch(() => {});
  const seen = [];
  p.A.onLobbyKinds((k) => seen.push(k.join(',')));
  // another source or origin naming kinds is not taken
  for (const f of [...p.listeners]) f({ source: {}, origin: ORIGIN, data: { type: 'arena-confirm-ready', v: 1, round: RID, kinds: ['order', 'cancel', 'sell'] } });
  for (const f of [...p.listeners]) f({ source: p.parent, origin: 'https://evil.example', data: { type: 'arena-confirm-ready', v: 1, round: RID, kinds: ['cancel'] } });
  assert.deepEqual(seen, ['order,stake']);
  for (const f of [...p.listeners]) f({ source: p.parent, origin: ORIGIN, data: { type: 'arena-confirm-ready', v: 1, round: RID, kinds: ['order', 'stake', 'cancel', 'sell'] } });
  assert.deepEqual(seen, ['order,stake', 'order,stake,cancel,sell']);
  const asked = p.A.askCancel({ entry: 'EE'.repeat(32) });
  assert.equal(p.opened.length, 0);
  const req = p.posted[0].m;
  assert.deepEqual([req.kind, req.entry, p.posted[0].o], ['cancel', 'ee'.repeat(32), ORIGIN]);
  for (const f of [...p.listeners]) f({ source: p.parent, origin: ORIGIN, data: { type: 'arena-confirm-answer', v: 1, id: req.id, ok: true, result: {} } });
  assert.equal((await asked).ok, true);
  const sold = p.A.askSell({ entry: 'ee'.repeat(32), side: 1, price: 40000, size: 25 });
  const s = p.posted[1].m;
  assert.deepEqual([s.kind, s.side, s.price, s.size], ['sell', 1, 40000, 25]);
  for (const f of [...p.listeners]) f({ source: p.parent, origin: ORIGIN, data: { type: 'arena-confirm-answer', v: 1, id: s.id, ok: false, why: 'declined' } });
  assert.equal((await sold).why, 'declined');
  await assert.rejects(p.A.askSell({ entry: 'ee'.repeat(32), side: 1, price: 40000, size: 0 }), /at least one share/);
});

test('#5126 Up or Down v30\'s prices: the round\'s seats\' samples, each as two seats hand it; tick 0 is the price to beat, the newest is BTC now', () => {
  const W = {};
  runInNewContext(readFileSync(join(ROOT, 'tools/hosted-games/updown-v30.js'), 'utf8'), { window: W, Math, Number, Object, JSON, Array, String });
  const P = W.ARENA_UPDOWN_V30.pricesOf;
  const a = { samples: [{ tick: 0, priceCents: 8650000 }, { tick: 3, priceCents: 8661234 }] };
  const liar = { samples: [{ tick: 0, priceCents: 1 }, { tick: 4, priceCents: 99999999 }] };
  assert.deepEqual({ ...P([a, a, liar], 3) }, { beat: 8650000, now: 8661234, tick: 3 });
  assert.deepEqual({ ...P([a, liar], 2) }, { beat: null, now: null, tick: null }, 'no two seats agree: not known');
  assert.deepEqual({ ...P([{ samples: [] }, null, { nope: 1 }], 3) }, { beat: null, now: null, tick: null }, 'seats that serve none');
  assert.deepEqual({ ...P([a], 1) }, { beat: 8650000, now: 8661234, tick: 3 }, 'a one-seat committee');
});
