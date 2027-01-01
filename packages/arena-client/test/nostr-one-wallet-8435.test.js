// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ONE NOSTR ACCOUNT, ONE WALLET (kanban #8435): an nsec makes no second wallet while a keeper is away, and opens its own again when no relay holds it.
import test from 'node:test'; import assert from 'node:assert/strict';
import * as N from '../nostr/nostr-login.js';
const hex = (b) => Buffer.from(b).toString('hex'), [H, K2] = N.SEED_KEEPERS;
const net = () => { const db = new Map(), down = new Set();
  return { db, down, ensureRelay: async (u) => { if (down.has(u)) throw new Error('down'); return { subscribe: (f, o) => { queueMicrotask(() => { const e = db.get(u); if (e) o.onevent(e); o.oneose(); }); return { close() {} }; } }; },
    publish: (us, e) => us.map(async (u) => { if (down.has(u)) throw new Error('down'); const h = db.get(u); if (!h || e.created_at > h.created_at) db.set(u, e); return 'ok'; }) }; };
const ext = (s) => ({ ...s, method: 'extension', secret: undefined });
const o = (pool, more = {}) => ({ pool, maxWait: 200, recheck: 200, settle: 5, ...more });
test('control: a signer makes no second wallet while a keeper is away', async () => { const p = net(), { signer } = N.newAccount();
  await N.seedFor(ext(signer), o(p)); p.db.clear(); p.down.add(K2); await assert.rejects(N.seedFor(ext(signer), o(p))); });
test('3: an nsec makes no second wallet while a keeper is away', async () => { const p = net(), { signer } = N.newAccount();
  const a = await N.seedFor(ext(signer), o(p)); const kept = p.db.get(K2); p.db.clear(); p.db.set(K2, kept); p.down.add(K2);
  await new Promise((r) => setTimeout(r, 1100));
  const b = await N.seedFor(signer, o(p)).catch(() => null); p.down.clear();
  const c = await N.seedFor(ext(signer), o(p));
  assert.deepEqual([b && hex(b.seed) !== hex(a.seed), hex(c.seed) === hex(a.seed), p.db.get(K2).content === kept.content], [null, true, true], '[second wallet made, later login opens the first, first copy still there]'); });
test('4: the nsec opens its own wallet again in the browser that knew it', async () => { const p = net(), { signer } = N.newAccount();
  const a = await N.seedFor(signer, o(p, { fresh: true })); p.db.clear();
  const b = await N.seedFor(signer, o(p, { hadWallet: 'derived' })); assert.equal(hex(b.seed), hex(a.seed));
  p.db.clear(); await assert.rejects(N.seedFor(signer, o(p, { hadWallet: true })), /No new one was made/, 'a wallet that was not the nsec\'s own is not replaced');
  await assert.rejects(N.seedFor(ext(signer), o(p, { hadWallet: 'derived' })), /No new one was made/, 'a signer cannot give it again'); });
