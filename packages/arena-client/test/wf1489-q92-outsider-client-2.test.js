// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q92 outsider-client 2: the #3030 cap still lets ANY one relay of the login list freeze the page for minutes.
// #3030 capped the proof of work publishWithPow mines at POW_MINE_MAX = 28 ("the game relay's POW_MAX"), but the cap applies to every
// relay of the list, not only the game's own. One public relay (role c: relay.snort.social, nos.lol, relay.primal.net - the default
// NOSTR_RELAYS - or any relay of a custom list) answers the new seed event / profile with ["OK", id, false, "pow: difficulty 28 required"]:
// the page runs nostr-tools minePow(…, 28) - a synchronous loop on the page's one thread, ~2^28 SHA-256 of the serialized event - even
// after the game's own relay already KEPT the event. Measured below: the hash rate makes that minutes of a frozen tab on the first Nostr login.
// SAFE: one relay that is not the game's own relay cannot make the login wait more than a few seconds (here: 20 s).
import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker, isMainThread, workerData, parentPort } from 'node:worker_threads';
import { WebSocketServer } from 'ws';

if (!isMainThread) {
  const { localSigner, seedFor } = await import('../nostr/nostr-login.js');
  const { generateSecretKey } = await import('nostr-tools/pure');
  const { SimplePool } = await import('nostr-tools/pool');
  const pool = new SimplePool();
  const t0 = Date.now();
  try {
    const got = await seedFor(localSigner(generateSecretKey()), { pool, relays: workerData.relays, fresh: true, maxWait: 3000 });
    parentPort.postMessage({ done: true, ms: Date.now() - t0, created: got.created, relays: got.relays });
  } catch (e) { parentPort.postMessage({ done: true, ms: Date.now() - t0, error: String(e.message) }); }
} else {
  test('q92-2: one public login relay asking "pow: difficulty 28" (the #3030 cap) must not freeze the first Nostr login', { timeout: 90000 }, async () => {
    const { minePow } = await import('nostr-tools/nip13');
    // the page's hash rate, measured on this machine: difficulty 12 a few times
    const t = Date.now(); let n = 0;
    for (let i = 0; i < 8; i++) { const m = minePow({ kind: 30078, created_at: 1, tags: [['d', 'bitcoin-arena/seed']], content: 'x'.repeat(200) + i, pubkey: 'a'.repeat(64) }, 12); n += Number(m.tags.find((x) => x[0] === 'nonce')[1]); }
    const perSec = n / Math.max(0.001, (Date.now() - t) / 1000);
    console.log(`minePow: ${Math.round(perSec)} hashes/s here; difficulty 28 expects 2^28 = ${2 ** 28} hashes = ~${Math.round(2 ** 28 / perSec)} s of a blocked thread`);
    const { startRelay } = await import('../../arena-node/src/nostr-relay.js');
    const honest = await startRelay({ port: 0 });
    const evil = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise((r) => evil.on('listening', r));
    evil.on('connection', (ws) => ws.on('message', (raw) => {
      const m = JSON.parse(String(raw));
      if (m[0] === 'REQ') ws.send(JSON.stringify(['EOSE', m[1]]));
      if (m[0] === 'EVENT') ws.send(JSON.stringify(['OK', m[1].id, false, 'pow: difficulty 28 required']));
    }));
    const relays = [`ws://127.0.0.1:${honest.port}`, `ws://127.0.0.1:${evil.address().port}`];
    const w = new Worker(new URL(import.meta.url), { workerData: { relays } });
    const out = await new Promise((resolve) => {
      const tm = setTimeout(() => resolve({ done: false }), 20000);
      w.on('message', (m) => { clearTimeout(tm); resolve(m); });
      w.on('error', (e) => { clearTimeout(tm); resolve({ done: true, error: `worker: ${e.message}` }); });
    });
    await w.terminate();
    evil.close();
    await honest.close();
    console.log(`seedFor: ${JSON.stringify(out)}`);
    assert.equal(out.done, true, 'seedFor did not return within 20 s: the page thread is in minePow(…, 28) on one public relay\'s say-so, after the game relay kept the seed');
  });
}
