// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6824: A WALLET THAT WAS JOINED EMPTY AFTER A READ-BACK THAT NEVER GOT GOING (#6780) IS READ BACK, once, at a quiet moment. It is known by the copy kept when its store was emptied and
// by the lock client's own word that it is a new wallet. The lock client below is the real one's outline; row 31 has the bytes the shipped client writes (measured 2026-12-22).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openPlayerWallet, walletStoreFor, walletSecretFor, setElsewhereSettleMs, healDue, healNote, healWallet, walletRestoring, restoringWords, HEAL_WORDS, HEAL_AGAIN_MS } from '../src/page-lock.js';

setElsewhereSettleMs(5);
// the relay: it answers at once and keeps nothing; no test asks the real one
globalThis.WebSocket = class extends EventTarget { constructor() { super(); setTimeout(() => this.onopen && this.onopen(), 0); } close() {} send(t) { const m = JSON.parse(t); setTimeout(() => this.onmessage && this.onmessage({ data: JSON.stringify(m[0] === 'REQ' ? ['EOSE', m[1]] : ['OK', m[1].id, true, '']) }), 0); } };
const fed = new Uint8Array(32).fill(0x68), seed = new Uint8Array(32).fill(0x24), secret = walletSecretFor(seed, fed), INVITE = 'fed11qgqpw9thwvaz7te3xgmjuvpwxqhrzw' + 'q'.repeat(20), hex = (b) => Buffer.from(b).toString('hex');
const FRESH = '01020000', FRESH_PENDING = '00020000', RECOVER_PENDING = '0003010100', RECOVERED = '01020100', wait = (ms) => new Promise((r) => setTimeout(r, ms)), realNow = Date.now.bind(Date); let shift = 0; Date.now = () => realNow() + shift;
const tab = () => { const m = new Map(); return { m, get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null, getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); } }; };
/** The federation holds the notes `all` for this seed; this browser's wallet holds `here`, says `state`, and `old` is the copy kept beside it. */
function world({ all = { aa01: 3000, aa02: 500 }, here = {}, state = FRESH, old = [['2f', 'c0'], ['aa01', 'bb8']], pays = false } = {}) {
  const W = { recover: 'ok', reads: 0, s: tab() }, get = (st, k) => new Map(JSON.parse(st.entries())).get(k), name = () => W.s.key(0).split('.').slice(2, 4).join('.');
  const client = (st) => ({ issuingDetail: async () => { if (W.whileAsked) await W.whileAsked(); return W.issuing ? '[{"txid":"ab"}]' : '[]'; }, withdrawableMsat: async () => '400', withdraw: () => new Promise((ok, no) => { W.withdrawn = ok; W.failed = no; if (pays) st.put('a1ff77', '00'); }), gatewayFees: () => new Promise(() => {}), balanceMsat: async () => String(JSON.parse(st.entries()).filter(([k]) => /^aa/.test(k)).reduce((n, [, v]) => n + parseInt(v, 16), 0)) });
  const fill = (st) => { for (const [k, v] of Object.entries(all)) st.put(k, v.toString(16)); st.put('31', RECOVERED); return client(st); };
  W.LC = { join: async (i, f, x, st) => { if (get(st, '31') === RECOVER_PENDING) { W.resumed = (W.resumed || 0) + 1; return fill(st); } if (get(st, '2f') === undefined) { W.empty = true; st.put('2f', 'c0'); st.put('31', FRESH); } return client(st); },
    recover: async (i, f, x, st) => { W.reads++; if (W.recover === 'refuse') throw new Error('no guardian answered'); st.put('2f', 'c0'); st.put('31', RECOVER_PENDING); if (W.recover === 'half') return new Promise(() => {}); return fill(st); } };
  const st = walletStoreFor(W.s, fed, secret); st.entries(); st.put('2f', 'c0'); if (state) st.put('31', state); for (const [k, v] of Object.entries(here)) st.put(k, v.toString(16));
  W.put = (k, v) => { const x = walletStoreFor(W.s, fed, secret); x.entries(); x.put(k, v); };
  if (old) W.s.setItem(`arena.walletstale.${name()}`, JSON.stringify({ atMs: 1, rows: old }));
  W.open = async (n) => (n ? await import(`../src/page-lock.js?reload-6824-${n}`) : { openPlayerWallet }).openPlayerWallet({ federationId: fed, invite: INVITE, seed, LockClient: W.LC, storage: W.s, joinWaitMs: 2000 });
  W.heal = async (c, o = {}) => healWallet(c, { storage: W.s, seed, federationId: fed, ...o }); W.due = (o) => healDue(W.s, seed, fed, o); W.copies = () => [...W.s.m.keys()].filter((k) => k.startsWith('arena.walletstale.')); return W;
}

import { inviteForGuardians } from '../../arena-node/src/invite.js';
import { identitySecretFor } from '../../arena-protocol/src/player-key.js';
import { pageCurve } from '../src/page-curve.js';
const player = hex(pageCurve.pointX(identitySecretFor(seed))).slice(0, 16), inv = (f) => inviteForGuardians(f, [{ url: 'wss://g.example/', peer: 0 }]);
const NEXT = new Uint8Array(32).fill(0x79), A = inv(fed), B = inv(NEXT);
const DROP = (W, k) => { const x = walletStoreFor(W.s, fed, secret); x.entries(); x.remove(k); };
async function page(W, name, federation) {
  const s = W.s, set = (k, value) => Object.defineProperty(globalThis, k, { value, configurable: true, writable: true }), made = [], every = [], heard = [], real = globalThis.setInterval;
  set('localStorage', s); set('location', { origin: 'http://localhost', hostname: 'localhost', href: 'http://localhost/wallet.html' });
  set('document', { cookie: '', referrer: '', addEventListener() {}, getElementById: () => null, body: { appendChild() {} }, createElement: () => { const e = { style: {}, appendChild() {} }; made.push(e); return e; } });
  const win = { opener: null, addEventListener: (t, f) => { if (t === 'message') heard.push(f); } }; win.top = win; win.parent = win; set('window', win); globalThis.setInterval = (f, ms) => { every.push([ms, f]); return 0; };
  const p = await import(`../src/wallet-page.js?${name}`); const c = await W.open(); p.useFrameHooks({ openWallet: async () => c }); await wait(50);
  for (const f of heard) await f({ origin: 'http://localhost', source: null, data: { proto: 'arena-wallet/1', t: 'paired', seed: hex(seed), nodes: [], federation } }); await wait(80);
  const tick = async (ms) => { shift += ms; for (const e of [20000, 60000]) for (const [x, f] of [...every]) if (x === e) f(); await wait(120); };
  return { s, made, tick, client: c, says: () => made.map((e) => String(e.textContent || '')).join(' | '), done: () => { globalThis.setInterval = real; } };
}
const OP = '15'.repeat(32), PAY = `a1${OP}0000fd0213${OP}c93725060100`;   // the running step of a Lightning payment out, as the shipped client writes it (this file's own row above)
const own = (s) => s.getItem(`arena.wallet.invite.${player}`);
function empty() { const W = world({ all: {}, here: {}, state: RECOVERED, old: null }); const o = W.LC.join; W.LC.join = async (...a) => { const c = await o(...a); c.withdrawableMsat = async () => '0'; return c; };
  W.s.setItem(`arena.wallet.invite.${player}`, A); W.s.setItem('arena.wallet.invite', A); W.s.setItem(`arena.frame.opened.${hex(seed).slice(0, 16)}`, '1'); return W; }

test('control: an empty wallet with nothing under way goes on to the federation named since', async () => {
  const W = empty(), P = await page(W, 'ctl', B); for (let i = 0; i < 3; i++) await P.tick(61000); P.done(); assert.equal(own(P.s), B);
});
test('RED? the whole balance is being withdrawn (its running step is in the store): the wallet stays in its federation until that has ended', async () => {
  const W = empty(); W.put(PAY, '07'); const P = await page(W, 'pay', B); for (let i = 0; i < 3; i++) await P.tick(61000); P.done();
  assert.equal(own(P.s), A, 'moved on while the payment out was running: a refund of it lands where nobody opens again');
});
test('RED? the own wallet page, opened a second time after a win at a node: the balance is right, or it says that it may not be', async () => {
  const W = world({ here: { aa02: 500 }, state: RECOVERED, old: null });   // read back here at the first visit: 500; the node's copy won 3000 since
  W.s.setItem(`arena.wallet.invite.${player}`, A); W.s.setItem('arena.wallet.invite', A); W.s.setItem(`arena.frame.opened.${hex(seed).slice(0, 16)}`, '1');
  const P = await page(W, 'own', A); for (let i = 0; i < 12; i++) await P.tick(61000); P.done(); console.log('SHOWN: ' + P.says());
  assert.ok(/Balance: 3500|Balance: 3 sat/.test(P.says()) || /may|checked again|restored/.test(P.says()), P.says());
  assert.ok(W.reads > 0, 'nothing was read');
});
