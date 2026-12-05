// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 r51 nostr-1: BYPASS OF #3837 (an ephemeral event is passed on once).
//
// #3837 remembers the ids of the ephemeral events lately passed on in passedEphemeral, a FIFO of REFUSED_SIGS_KEPT (4096) ids kept in memory
// only, and an ephemeral event carries no age limit (eventRefusal refuses only a created_at too far in the FUTURE). So the "once" holds only
// while the id is among the last 4096 ephemeral ids and the relay has not restarted:
//   (a) a stranger who copied a player's NWC pay_invoice (23194) / NIP-46 sign request (24133) sends 4096 ephemeral events of his own (one
//       free key, default verify budget, paced at ~200/s: ~25 s) - the copy's id is pushed out of the FIFO - and re-sends the copy: the
//       wallet service / signer receives it a second time as a new request;
//   (b) after any restart of the relay (a deploy, a crash) a copy of ANY earlier request, however old, is passed on again.
// Safe behaviour: a copy of an ephemeral event already passed on is not passed on again - an old ephemeral event (created_at well in the
// past) is refused, so the dedupe window need only cover the accepted age.
import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { schnorr } from '@noble/curves/secp256k1.js';
import { startRelay, eventId, REFUSED_SIGS_KEPT } from '../src/nostr-relay.js';

const hex = (b) => Buffer.from(b).toString('hex');
const keyOf = (n) => { const sk = new Uint8Array(32).fill(n); return { sk, pk: hex(schnorr.getPublicKey(sk)) }; };
const sign = (k, fields) => {
  const e = { pubkey: k.pk, created_at: Math.floor(Date.now() / 1000), tags: [], content: '', ...fields };
  e.id = eventId(e); e.sig = hex(schnorr.sign(Uint8Array.from(Buffer.from(e.id, 'hex')), k.sk));
  return e;
};
const open = async (port) => {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`); await new Promise((r) => ws.on('open', r));
  const inbox = []; ws.on('message', (m) => inbox.push(JSON.parse(String(m))));
  return { ws, inbox, send: (m) => ws.send(JSON.stringify(m)) };
};
const until = async (f, ms = 3000) => { for (const t = Date.now(); !f() && Date.now() - t < ms;) await new Promise((r) => setTimeout(r, 5)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const player = keyOf(31), wallet = keyOf(32), stranger = keyOf(33);

test('r51 nostr-1a: a stranger who flushes passedEphemeral with 4096 of his own ephemeral events gets a copied NWC request passed on again', async () => {
  const r = await startRelay({ port: 0 });   // default limits
  const socks = [];
  try {
    const w = await open(r.port);
    w.send(['REQ', 'svc', { kinds: [23194], '#p': [wallet.pk] }]);
    await until(() => w.inbox.some((m) => m[0] === 'EOSE'));
    const s = await open(r.port);
    s.send(['REQ', 'spy', { kinds: [23194], '#p': [wallet.pk] }]);
    await until(() => s.inbox.some((m) => m[0] === 'EOSE'));
    const p = await open(r.port);
    const req = sign(player, { kind: 23194, tags: [['p', wallet.pk]], content: 'ciphertext-of-pay_invoice?iv=AAAAAAAAAAAAAAAAAAAAAA==' });
    p.send(['EVENT', req]);
    await until(() => s.inbox.some((m) => m[0] === 'EVENT' && m[2].id === req.id));
    const copy = s.inbox.find((m) => m[0] === 'EVENT' && m[2].id === req.id)[2];
    // as #3837 holds: a copy right away is not passed on
    s.send(['EVENT', copy]);
    await until(() => s.inbox.some((m) => m[0] === 'OK' && m[1] === req.id));
    assert.match(String(s.inbox.find((m) => m[0] === 'OK' && m[1] === req.id)[3]), /^duplicate:/);

    // the flush: REFUSED_SIGS_KEPT + a few of the stranger's own ephemeral events (no p tag: they reach nobody), paced inside the verify budget
    const need = REFUSED_SIGS_KEPT + 8;
    const queue = []; for (let i = 0; i < need; i++) queue.push(sign(stranger, { kind: 23194, content: `junk-${i}` }));
    let passed = 0;
    const t0 = Date.now();
    for (let n = 0; n < 160; n++) {
      const x = await open(r.port); socks.push(x);
      x.ws.on('message', (m) => { const a = JSON.parse(String(m)); if (a[0] !== 'OK') return; if (a[2] === true && !String(a[3]).startsWith('duplicate')) passed++; else if (String(a[3]).startsWith('rate-limited')) queue.push(x.sent.get(a[1])); });
      x.sent = new Map(); x.left = 55;
    }
    let si = 0;
    while (passed < need && Date.now() - t0 < 90000) {
      for (let k = 0; k < 45 && queue.length; k++) {
        let tries = 0; while (socks[si % socks.length].left <= 0 && tries++ < socks.length) si++;
        const x = socks[si % socks.length]; si++;
        if (x.left <= 0) break;
        const e = queue.shift(); x.sent.set(e.id, e); x.left--; x.send(['EVENT', e]);
      }
      await sleep(250);
      if (socks.every((x) => x.left <= 0)) { for (let n = 0; n < 40; n++) { const x = await open(r.port); socks.push(x); x.sent = new Map(); x.left = 55;
        x.ws.on('message', (m) => { const a = JSON.parse(String(m)); if (a[0] !== 'OK') return; if (a[2] === true && !String(a[3]).startsWith('duplicate')) passed++; else if (String(a[3]).startsWith('rate-limited')) queue.push(x.sent.get(a[1])); }); } }
    }
    console.log(`the stranger passed ${passed} of his own ephemeral events in ${Date.now() - t0} ms (default verify budget)`);

    const before = w.inbox.filter((m) => m[0] === 'EVENT' && m[2].id === req.id).length;
    s.send(['EVENT', copy]);
    await until(() => s.inbox.filter((m) => m[0] === 'OK' && m[1] === req.id).length >= 2);
    await sleep(300);
    const got = w.inbox.filter((m) => m[0] === 'EVENT' && m[2].id === req.id).length;
    const ok = s.inbox.filter((m) => m[0] === 'OK' && m[1] === req.id).pop();
    console.log(`the wallet service received the player's one pay_invoice ${got} times (before the re-send: ${before}); the re-send was answered ${JSON.stringify(ok.slice(2))}`);
    for (const x of [w, s, p]) x.ws.terminate();
    assert.equal(got, 1, `one signed NWC pay_invoice reached the wallet service ${got} times: ${passed} junk ephemeral events pushed its id out of passedEphemeral and the copy was passed on as a new request`);
  } finally { for (const x of socks) x.ws.terminate(); await r.close(); }
});

test('r51 nostr-1b: after a relay restart a copy of an hour-old NWC request is passed on to the wallet again', async () => {
  const req = sign(player, { kind: 23194, created_at: Math.floor(Date.now() / 1000) - 3600, tags: [['p', wallet.pk]], content: 'ciphertext-of-pay_keysend?iv=AAAAAAAAAAAAAAAAAAAAAA==' });
  // first life of the relay: the player's request is passed on once (the stranger keeps the copy)
  const r1 = await startRelay({ port: 0, now: () => Date.now() - 3600000 });   // kanban #4135: the first life is an hour ago, when the request was new
  let first;
  try {
    const w = await open(r1.port); w.send(['REQ', 'svc', { kinds: [23194], '#p': [wallet.pk] }]); await until(() => w.inbox.some((m) => m[0] === 'EOSE'));
    const p = await open(r1.port); p.send(['EVENT', req]);
    await until(() => w.inbox.some((m) => m[0] === 'EVENT'));
    first = w.inbox.filter((m) => m[0] === 'EVENT' && m[2].id === req.id).length;
    w.ws.terminate(); p.ws.terminate();
  } finally { await r1.close(); }
  // the relay restarts (a deploy); the stranger re-sends the hour-old copy
  const r2 = await startRelay({ port: 0 });
  try {
    const w = await open(r2.port); w.send(['REQ', 'svc', { kinds: [23194], '#p': [wallet.pk] }]); await until(() => w.inbox.some((m) => m[0] === 'EOSE'));
    const s = await open(r2.port); s.send(['EVENT', req]);
    await until(() => s.inbox.some((m) => m[0] === 'OK'));
    await sleep(200);
    const again = w.inbox.filter((m) => m[0] === 'EVENT' && m[2].id === req.id).length;
    console.log(`first life: delivered ${first}; after the restart the hour-old copy was answered ${JSON.stringify(s.inbox.find((m) => m[0] === 'OK').slice(2))} and delivered ${again} more time(s)`);
    w.ws.terminate(); s.ws.terminate();
    assert.equal(first + again, 1, `one hour-old NWC request was delivered ${first + again} times across a restart: an ephemeral event has no age limit and the dedupe is memory only`);
  } finally { await r2.close(); }
});
