// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6780: A WALLET WHOSE READ-BACK WAS CUT OFF IS READ BACK, NEVER JOINED EMPTY. After "already spent" the page empties the wallet's store and recovers it from the federation. Closed, or
// refused, before the lock client had set itself up in that store, the wallet was joined there: a client config, no notes, 0 sat on that device for good. The lock client below is the
// real one's outline: a store with a config (row 2f) is opened as it is; without one, join makes an empty
// wallet and recover finds the notes the federation holds for the secret. The config is written first, then the client's state (31), row by row: a full storage can stop between the two.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openPlayerWallet, walletStoreFor, walletSecretFor, markSeedRecover, setElsewhereSettleMs } from '../src/page-lock.js';

setElsewhereSettleMs(5);
const fed = new Uint8Array(32).fill(0x67), seed = new Uint8Array(32).fill(0x80), INVITE = 'fed11qgqpw9thwvaz7te3xgmjuvpwxqhrzw' + 'q'.repeat(20), hex = (b) => Buffer.from(b).toString('hex');
const tab = () => { const m = new Map(); return { m, get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null, getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); } }; };
/** The federation holds `good`; `spent` was spent elsewhere. `recover`: 'ok', 'hang' or 'refuse', both before anything is set up, or set up and then closed ('half') or refused ('break'), or out of room between the config and the state ('full'). */
function world({ good = { aa02: 700 }, spent = { aa01: 1000 } } = {}) {
  const W = { recover: 'ok', calls: [] }, notesIn = (st) => new Map(JSON.parse(st.entries()).filter(([k]) => /^aa/.test(k)).map(([k, v]) => [k, parseInt(v, 16)])), has = (st) => JSON.parse(st.entries()).some(([k]) => k === '2f');
  const client = (st) => { const notes = notesIn(st); return { issuingDetail: async () => '[]', balanceMsat: async () => String([...notes.values()].reduce((a, b) => a + b, 0)),
    sendEcash: async (msat) => { const [k] = [...notes].find(([, v]) => v >= Number(msat)) || []; if (!k) throw new Error('insufficient funds'); if (spent[k]) throw new Error('2-The note is already spent'); notes.delete(k); st.remove(k); return 'sent'; } }; };
  const fill = (st) => { for (const [k, v] of Object.entries(good)) st.put(k, v.toString(16)); return client(st); };
  W.LC = { join: async (i, f, s, st) => { W.calls.push(has(st) ? 'opened' : 'joined empty'); if (!has(st)) { st.put('2f', 'c0'); st.put('31', '00'); } else if (JSON.parse(st.entries()).some(([k]) => k === '40')) { st.remove('40'); return fill(st); } return client(st); },
    recover: async (i, f, s, st) => { if (has(st)) { W.calls.push('opened'); return client(st); } W.calls.push(`recover ${W.recover}`); if (W.recover === 'hang') return new Promise(() => {}); if (W.recover === 'refuse') throw new Error('no guardian answered');
      st.put('2f', 'c0'); if (W.recover === 'full') throw new Error('QuotaExceededError'); st.put('31', '01'); if (W.recover === 'half' || W.recover === 'break') { st.put('40', '01'); if (W.recover === 'break') throw new Error('the line broke'); return new Promise(() => {}); } return fill(st); } };
  W.kept = () => { const s = tab(), st = walletStoreFor(s, fed, walletSecretFor(seed, fed)); st.entries(); st.put('2f', 'c0'); st.put('31', '00'); for (const [k, v] of Object.entries({ ...spent, ...good })) st.put(k, v.toString(16)); return s; };
  return W;
}
const open = (W, storage, L = openPlayerWallet) => L({ federationId: fed, invite: INVITE, seed, LockClient: W.LC, storage, joinWaitMs: 2000 });
const reload = async (n) => (await import(`../src/page-lock.js?reload-6780-${n}`)).openPlayerWallet, wait = (ms) => new Promise((r) => setTimeout(r, ms)), marks = (s) => [...s.m.keys()].filter((k) => k.startsWith('arena.wallet.recovering.'));

for (const marked of [false, true]) test(`#6780 A: the page is reloaded while the emptied store is being read back, seed ${marked ? 'brought from another device' : 'made in this browser'}: read back, not joined empty`, async () => {
  const W = world(), s = W.kept(); if (marked) { markSeedRecover(s, hex(seed)); s.setItem(`arena.wallet.recovered.${hex(fed).slice(0, 16)}.${s.key(0).split('.')[3]}`, '1'); }
  W.recover = 'hang'; (await open(W, s)).sendEcash('900').catch(() => {}); await wait(30); assert.deepEqual(W.calls, ['opened', 'recover hang']);
  W.recover = 'ok'; const w = await open(W, s, await reload(marked ? 2 : 1)); assert.equal(await w.balanceMsat(), '700', W.calls.join()); assert.ok(!W.calls.includes('joined empty')); await wait(5); assert.deepEqual(marks(s), []);
});
for (const marked of [false, true]) test(`#6780 B: the read-back is refused before it began, seed ${marked ? 'brought from another device' : 'made in this browser'}: the next look reads it back, and one refused again leaves it owed`, async () => {
  const W = world(), s = W.kept(), w = await open(W, s); if (marked) markSeedRecover(s, hex(seed));
  W.recover = 'refuse'; await assert.rejects(w.sendEcash('900'), /no guardian answered/); await assert.rejects(w.balanceMsat(), /no guardian answered/); assert.ok(!W.calls.includes('joined empty'), W.calls.join());
  W.recover = 'ok'; assert.equal(await w.balanceMsat(), '700'); assert.equal(await w.sendEcash('600'), 'sent'); assert.deepEqual(marks(s), []);
});
test('#6780 closed after the lock client was set up in the store: opened, and the lock client goes on with it - not emptied again', async () => {
  const W = world(), s = W.kept(); W.recover = 'half'; (await open(W, s)).sendEcash('900').catch(() => {}); await wait(30);
  W.recover = 'ok'; const w = await open(W, s, await reload(3)); assert.equal(await w.balanceMsat(), '700'); assert.deepEqual(W.calls, ['opened', 'recover half', 'opened']);
});
test('#6780 refused after the lock client was set up in the store: the next look opens it, the lock client goes on, and nothing says "being restored" any more', async () => {
  const W = world(), s = W.kept(), w = await open(W, s); W.recover = 'break'; await assert.rejects(w.sendEcash('900'), /the line broke/); assert.equal(marks(s).length, 1);
  assert.equal(await w.balanceMsat(), '700'); assert.deepEqual(W.calls, ['opened', 'recover break', 'opened']); assert.deepEqual(marks(s), []);
});
test('#6780 a second tab looks while the first one\'s store is empty: it reads back too, and neither ends with an empty wallet', async () => {
  const W = world(), s = W.kept(), other = await reload(4), b = await open(W, s, other), a = await open(W, s); let go; const real = W.LC.recover;
  W.LC.recover = async (...x) => { await new Promise((r) => { go = r; }); return real(...x); }; const spending = a.sendEcash('600'); await wait(30); W.LC.recover = real;
  assert.equal(await b.balanceMsat(), '700'); go(); assert.equal(await spending, 'sent'); assert.ok(!W.calls.includes('joined empty'), W.calls.join());
});
test('#6780 a tab that finishes while another one has just emptied the store leaves its mark: closed then, the wallet is read back, not joined empty', async () => {
  const W = world(), s = W.kept(), b = await open(W, s, await reload(6)), a = await open(W, s); let go; const join = W.LC.join;
  walletStoreFor(s, fed, walletSecretFor(seed, fed)).put('aa09', '1');   // a write of some tab: b opens again, slowly
  W.LC.join = async (...x) => { const c = await join(...x); await new Promise((r) => { go = r; }); return c; }; const looking = b.balanceMsat().catch(() => {}); await wait(20); W.LC.join = join;
  W.recover = 'hang'; a.recoverAfresh().catch(() => {}); await wait(20); assert.equal(marks(s).length, 1); go(); await looking; assert.equal(marks(s).length, 1, 'the mark of the other tab');
  W.recover = 'ok'; assert.equal(await (await open(W, s, await reload(7))).balanceMsat(), '700', W.calls.join()); assert.ok(!W.calls.includes('joined empty'));
});
test('#6780 no room left between the config and the state: not a wallet yet, read back again - in this page and after a reload', async () => {
  for (const again of [false, true]) { const W = world(), s = W.kept(), w = await open(W, s); W.recover = 'full'; await assert.rejects(w.sendEcash('900'), /Quota/); W.recover = 'ok'; assert.equal(await (again ? await open(W, s, await reload(8)) : w).balanceMsat(), '700', W.calls.join()); assert.deepEqual(marks(s), []); }
});
test('#6780 a new wallet is joined plainly, nothing read back; a kept one is opened as it is', async () => {
  const W = world({ good: {}, spent: {} }), s = tab(); assert.equal(await (await open(W, s)).balanceMsat(), '0'); await (await open(W, s, await reload(5))).balanceMsat(); assert.deepEqual(W.calls, ['joined empty', 'opened']); assert.deepEqual(marks(s), []);
});
test('#6780 no room to mark what is owed: nothing is emptied', async () => {
  const W = world(), s = W.kept(), w = await open(W, s), set = s.setItem; s.setItem = (k, v) => { if (k.startsWith('arena.wallet.recovering.')) throw new Error('QuotaExceededError'); set(k, v); };
  await assert.rejects(w.sendEcash('900'), /Quota/); assert.equal(await w.balanceMsat(), '1700'); assert.ok(!W.calls.some((c) => /recover|empty/.test(c)));
});
