// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7017: A DEPOSIT PAID AFTER THE PLAYER HAD LEFT IS FOUND ON ANOTHER DEVICE - in a browser that keeps no record of it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as PL from '../src/page-lock.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const HTML = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8'), hex = toHex(new Uint8Array(32).fill(7));
const store = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), key: (i) => [...m.keys()][i], get length() { return m.size; } }; };

// THE DEPOSIT: the page's ARENA_KEEP_WALLET, its clock in our hand
const at = HTML.indexOf('      const RESUMED = new Set();'), KEEP = HTML.slice(at, HTML.indexOf('\n      };\n', at) + 9), FED = 'aa'.repeat(32);
function kept(more = {}) {
  const scans = [], timers = [], window = { ARENA_WALLETS: new Map(), ARENA_READ_BALANCE: () => {}, ARENA_MONEY_ALERT: { credited: (m) => scans.push(['credited', m]), lost: () => {}, settled: () => {} }, ARENA_COMBINE_IN: async () => {}, ...more };
  const C = { fromHex, rememberedInvite: () => 'invite', resumeDeposits: async (o) => { C.asked = o; return []; }, pendingDeposits: () => [], scanLostDeposits: async (o) => { scans.push(['scan', o.lost.length]); o.onClaimed({ amountMsat: 99000n }); return { read: true, found: 1, msat: 99000n }; } };
  new Function('window', 'ARENACLIENT', 'vault', 'paintHistory', 'setTimeout', 'clearTimeout', KEEP)(window, C, () => store(), () => {}, (f, ms) => { timers.push({ f, ms }); return timers.length; }, (t) => { if (t) timers[t - 1].f = () => {}; });
  window.ARENA_KEEP_WALLET(FED, { balanceMsat: async () => '0' });
  return { scans, window, C, run: () => { for (const t of timers.splice(0)) t.f(); } };
}
test('a deposit no record tells of is looked for once a load, at the federation, and credited', async () => {
  const p = kept(); p.run(); p.run(); assert.deepEqual(p.scans, [['scan', 0], ['credited', 99000n]]);
});
test('one the wallet lost a moment before: one look for both', async () => {
  const p = kept(); p.C.asked.onLost({ operation: 'x' }); p.run(); p.run(); assert.deepEqual(p.scans, [['scan', 1], ['credited', 99000n]]);
});
test('not for a wallet made in this page or a pocket\'s; while a game runs it waits', async () => {
  for (const more of [{ ARENA_NEW_WALLET: true }, { ARENA_POCKET: {} }]) { const p = kept(more); p.run(); p.run(); assert.deepEqual(p.scans, []); }
  const p = kept({ ARENA_PLAY_FRAME_END: () => {} }); p.run(); p.run(); assert.deepEqual(p.scans, []); delete p.window.ARENA_PLAY_FRAME_END; p.run(); assert.equal(p.scans.length, 2);
});

// THE FEDERATION'S LIST, as its server keeps it: a claimed contract is taken out, the numbers go on; a read behind the end is held
function federation(mine = []) {
  const F = { list: new Map(), end: 0, asked: [], pay: (who) => { F.list.set(F.end, who); F.end += 1; } }; for (const w of mine) F.pay(w);
  F.client = (me, { ends = true } = {}) => ({ balanceMsat: async () => '0', scanDeposits: async (start) => { const from = Number(start); F.asked.push(from); if (!(F.end > from)) return new Promise(() => {});
    const l = [...F.list].filter(([i]) => i >= from).slice(0, 128); return JSON.stringify({ next: String(l.length ? l.at(-1)[0] + 1 : F.end), done: l.length < 128, found: l.filter(([, w]) => w === me).map(([i]) => ({ operation: `op${i}`, msat: '1000' })) }); },
  awaitReceive: async (op) => { if (!ends) throw new Error('slow'); F.list.delete(Number(op.slice(2))); return 'Claimed'; } });
  return F;
}
test('a second look reads only what came since; what was found is credited once', async () => {
  const F = federation(['x', 'me', ...Array(60).fill('x')]), L = store(), id32 = fromHex(FED), look = (from, o) => { let got = 0n; return PL.scanLostDeposits({ client: F.client('me', o), storage: L, federationId: id32, from, onClaimed: (d) => { got += BigInt(d.amountMsat); } }).then((r) => ({ ...r, got })); };
  const a = await look('0'); assert.equal(a.got, 1000n); assert.equal(a.next, '62'); assert.equal(a.open, 0);
  const b = await look('61'); assert.equal(b.read, true); assert.equal(b.got, 0n); assert.equal(b.next, '62');
  F.pay('me'); const c = await look('61'); assert.equal(c.got, 1000n); assert.equal(c.next, '63'); F.pay('me'); assert.equal((await look('62', { ends: false })).open, 1);
});
// a lock client that is only its store: opened, it writes what makes a wallet; `fail` spends as one whose notes went elsewhere
const lockClient = () => { const C = { how: [] }; const wallet = (how) => async (invite, fed, secret, st) => { C.how.push(how); st.put('2f', 'c0'); st.put('31', '01'); return { balanceMsat: async () => '0', issuingDetail: async () => '[]' }; }; C.join = wallet('join'); C.recover = wallet('recover'); return C; };
test('a wallet whose store is new here is looked for from the start again: typed in anew, or read back; one that is kept goes on from where it was', async () => {
  const L = store(), seed = new Uint8Array(32).fill(7), id = fromHex(FED), key = PL.depositSeenKey(FED, hex), invite = 'fed11qgqpw9thwvaz7te3xgmjuvpwxqhrzwqqqqqqqqqqqqqqqqqqqq', open = () => PL.openPlayerWallet({ federationId: id, invite, seed, LockClient: lockClient(), storage: L, joinWaitMs: 5000 });
  await open(); L.setItem(key, '62'); await open(); assert.equal(L.getItem(key), '62', 'kept');
  assert.ok(PL.forgetPhrase(L, hex) >= 0); for (let i = L.length - 1; i >= 0; i--) if (L.key(i).startsWith('arena.walletdb.')) L.removeItem(L.key(i));
  await open(); assert.equal(L.getItem(key), null, 'the store was gone');
  L.setItem(key, '62'); const c = await open(); assert.equal(L.getItem(key), '62'); assert.equal(typeof c.recoverAfresh, 'function'); await c.recoverAfresh({ asked: true, idle: () => true }); assert.equal(L.getItem(key), null, 'read back');
});
test('found, its claim cut off, the store emptied: the next look starts at the beginning and credits it once', async () => {
  const F = federation(['x', 'me', 'x']), L = store(), id32 = fromHex(FED), look = async (o) => { let got = 0n; const from = L.getItem('seen') ? String(Number(L.getItem('seen')) - 1) : '0', r = await PL.scanLostDeposits({ client: o.client, storage: L, federationId: id32, from, onClaimed: (d) => { got += BigInt(d.amountMsat); } }); if (r.read && !r.open) L.setItem('seen', r.next); return { got, from, open: r.open }; };
  assert.deepEqual(await look({ client: F.client('me', { ends: false }) }), { got: 0n, from: '0', open: 1 }); assert.equal(L.getItem('seen'), null);
  assert.deepEqual(await look({ client: F.client('nobody') }), { got: 0n, from: '0', open: 0 }, 'the wallet knows it: neither found nor open'); assert.equal(L.getItem('seen'), '3');
  L.removeItem('seen');   // as openPlayerWallet does with an emptied store
  assert.deepEqual(await look({ client: F.client('me') }), { got: 1000n, from: '0', open: 0 }); assert.equal((await look({ client: F.client('me') })).got, 0n);
});
test('the page keeps where the look ended, by phrase and federation: not when a claim did not end; a read that got nothing starts over', async () => {
  const L = store(), froms = []; let answer = { read: true, found: 0, msat: 0n, open: 0, next: '40' };
  const load = async (lost = false) => {
    const timers = [], window = { ARENA_WALLETS: new Map(), ARENA_READ_BALANCE: () => {}, ARENA_MONEY_ALERT: { credited: () => {}, lost: () => {}, settled: () => {} }, ARENA_COMBINE_IN: async () => {}, sessionStorage: { getItem: () => hex } };
    const C = { fromHex, depositSeenKey: PL.depositSeenKey, rememberedInvite: () => 'invite', resumeDeposits: async (o) => { C.asked = o; return []; }, pendingDeposits: () => [], scanLostDeposits: async (o) => { froms.push(o.from); return answer; } };
    new Function('window', 'ARENACLIENT', 'vault', 'paintHistory', 'setTimeout', 'clearTimeout', 'sessionStorage', KEEP)(window, C, () => L, () => {}, (f) => { timers.push(f); return timers.length; }, (t) => { if (t) timers[t - 1] = () => {}; }, window.sessionStorage);
    window.ARENA_KEEP_WALLET(FED, { balanceMsat: async () => '0' }); if (lost) C.asked.onLost({ operation: 'x' }); for (const f of timers.splice(0)) f(); await new Promise((r) => setTimeout(r, 5));
  };
  await load(); await load(); await load(true); answer = { ...answer, open: 1, next: '50' }; await load(); await load(); answer = { read: false, msat: 0n, found: 0 }; await load(); await load(); assert.deepEqual(froms, ['0', '39', '0', '39', '39', '39', '0']);
});
