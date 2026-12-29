// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7593: NOTES A POCKET SENT BACK AND NO FRAME TOOK (arena.pocket.back.*, a tab closed in that moment) are taken by the lobby of the same player once the pocket is off - paid once, another
// player's left alone, nothing lost when the federation does not answer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { schnorr } from '@noble/curves/secp256k1.js';
import { encodeEcash, A, B } from './ecash-1149-rig.js';
import { takePocketBacks } from '../src/pocket-lobby.js';
import { walletSecretFor } from '../src/page-lock.js';
import { sha256, fromHex } from '../../arena-protocol/src/hash.js';
import { identitySecretFor } from '../../arena-protocol/src/player-key.js';

const hex = (b) => Buffer.from(b).toString('hex'), seed = new Uint8Array(32).fill(0x31), other = new Uint8Array(32).fill(0x32), curve = { pointX: (sk) => schnorr.getPublicKey(sk) }, playerOf = (s) => hex(curve.pointX(identitySecretFor(s)));
function scene() {
  const m = new Map(), storage = { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); }, key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; } };
  const spent = new Set(), W = { msat: 0, asks: 0, down: false }; let n = 0;
  const wallet = { receiveEcash: async (e) => { W.asks++; await 0; if (W.down) throw new Error('no answer'); if (spent.has(e)) return '{"state":"Rejected"}'; spent.add(e); const v = [...kept.values()].find((x) => x.ecash === e).msat; W.msat += v; return JSON.stringify({ state: 'Success', msat: String(v) }); } };
  const kept = new Map(), put = (msat, { fed = A, who = seed, state = 'kept' } = {}) => { const ecash = encodeEcash(fed, msat, ++n), key = `arena.pocket.back.${playerOf(who).slice(0, 16)}.${n}.ab`; kept.set(key, { ecash, msat }); storage.setItem(key, JSON.stringify({ v: 3, state, ...(state === 'intent' ? {} : { ecash }), msat: String(msat), atMs: 1 })); return key; };
  return { m, W, put, spent, kept, take: (o = {}) => takePocketBacks({ storage, seed, curve, federation: A, wallet, ...o }) };
}
test('#7593 the player\'s own notes of this federation are taken, once, and their records go; another player\'s, another federation\'s and an unfinished send stay', async () => {
  const s = scene(), mine = [s.put(4096), s.put(2048)], stay = [s.put(1024, { who: other }), s.put(512, { fed: B }), s.put(256, { state: 'intent' })];
  assert.deepEqual((await s.take()).map((r) => [r.ok, r.msat]), [[true, '4096'], [true, '2048']]); assert.equal(s.W.msat, 6144); for (const k of mine) assert.ok(!s.m.has(k)); for (const k of stay) assert.ok(s.m.has(k));
  assert.deepEqual(await s.take(), []); assert.equal(s.W.msat, 6144); assert.equal((await s.take({ federation: B })).length, 1);
});
test('#7593 two tabs at once: paid once; no answer: kept and taken the next time; taken by the frame before: nothing is counted, the record stays as evidence and the wallet is read on at its next open', async () => {
  const s = scene(); s.put(4096); await Promise.all([s.take(), s.take()]); assert.equal(s.W.msat, 4096); assert.equal(s.W.asks, 1);
  const t = scene(), k = t.put(4096); t.W.down = true; assert.equal((await t.take())[0].ok, false); assert.ok(t.m.has(k)); t.W.down = false; assert.equal((await t.take())[0].ok, true); assert.equal(t.W.msat, 4096);
  const u = scene(), key = u.put(4096); const row = `arena.wallet.pocketread.${A.slice(0, 16)}.${hex(sha256(walletSecretFor(seed, fromHex(A)))).slice(0, 16)}`; u.m.set(row, 'frame'); u.spent.add(u.kept.get(key).ecash); assert.equal((await u.take())[0].refused, true); assert.equal(u.W.msat, 0); assert.ok(!u.m.has(row)); assert.equal(JSON.parse(u.m.get(key)).state, 'refused'); assert.deepEqual(await u.take(), []);
});
test('#7593 the lobby asks for them when a wallet of its own is open, never in pocket mode', async () => {
  const src = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8'), a = src.indexOf('          if (!window.ARENA_POCKET && ARENACLIENT.takePocketBacks'); assert.ok(a > src.indexOf('function combineIn(main, fedHex')); const code = src.slice(a, src.indexOf('          let kept = [];', a));
  const run = async (win, from = 'imported') => { const asked = []; await new (Object.getPrototypeOf(async () => {}).constructor)('window', 'ARENACLIENT', 'sessionStorage', 'cur', 'L', 'main', 'fedHex', 'console', code)({ ARENA_CURVE: 'curve', ...win }, { fromHex: (x) => x, takePocketBacks: async (o) => { asked.push(o); return [{ ok: true, msat: '1' }]; } }, { getItem: () => from }, hex(seed), 'store', 'wallet', A, { log: () => {} }); return asked; };
  assert.deepEqual((await run({})).map((o) => [o.storage, o.seed, o.curve, o.federation, o.wallet]), [['store', hex(seed), 'curve', A, 'wallet']]); assert.equal((await run({ ARENA_POCKET: {} })).length, 0); assert.equal((await run({}, 'pocket')).length, 0);
});
