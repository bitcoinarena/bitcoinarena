// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AUDIT nostr a9-2-2 (gap in #2738): #2738 bounds what ONE REQ reads and parses (REQ_READ_BYTES, 8 MB of stored JSON), but nothing bounds how
// many such REQs the relay runs: each socket may send 60 messages per 10 s and sockets are free (#3044 gave EVENT signatures a relay-wide
// budget; REQ has none). And the 8 MB is charged per filter row read, before the de-duplication across filters, so ten IDENTICAL filters
// parse ten times what is sent. A stranger keeps ~130 of his own 63 KB kind-8 events of ~5,800 two-letter tags (three free keys, inside
// the author quota), then sends REQs of 10 identical filters {authors, kinds:[8], limit:13}: each parses ~8 MB of JSON on the relay's one
// thread and sends ~0.8 MB. Two sockets' 120 REQs hold the relay for seconds, and he may repeat it every 10 s per socket.
// SAFE: the relay parses the stranger's stored events once a REQ and not at all for a socket that does not read, so an honest REQ sent behind
// the stranger's REQs waits for little (counted: the rows parsed, not the milliseconds).
import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { schnorr } from '@noble/curves/secp256k1.js';
import { startRelay, eventId } from '../src/nostr-relay.js';

const hex = (b) => Buffer.from(b).toString('hex');
const keyOf = (n) => { const sk = new Uint8Array(32); sk[0] = 9; sk[31] = n; return { sk, pk: hex(schnorr.getPublicKey(sk)) }; };
const sign = (k, { kind, content = '', tags = [], created_at = Math.floor(Date.now() / 1000) }) => {
  const e = { pubkey: k.pk, created_at, kind, tags, content };
  e.id = eventId(e);
  e.sig = hex(schnorr.sign(Uint8Array.from(Buffer.from(e.id, 'hex')), k.sk));
  return e;
};
const client = async (port) => {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`);
  await new Promise((r, j) => { ws.on('open', r); ws.on('error', j); });
  const inbox = [];
  ws.on('message', (m) => { const s = String(m); if (s.length < 2000) inbox.push(JSON.parse(s)); else inbox.push(['BIG']); });
  const next = async (pred, ms = 20000) => { for (const t = Date.now(); Date.now() - t < ms; await new Promise((r) => setTimeout(r, 2))) { const i = inbox.findIndex(pred); if (i >= 0) return inbox.splice(i, 1)[0]; } return null; };
  return { ws, send: (m) => ws.send(JSON.stringify(m)), next, inbox };
};

test('a stranger\'s REQs of identical filters over his own huge-tag events do not hold the relay for everyone', { timeout: 120000 }, async (t) => {
  const r = await startRelay({ port: 0 });
  try {
    const keys = [keyOf(1), keyOf(2), keyOf(3)];
    const w = await client(r.port);
    let kept = 0, n = 0;
    const now = Math.floor(Date.now() / 1000);
    for (const k of keys) {
      for (let i = 0; i < 45; i++) {
        const tags = [['p', 'a'.repeat(64)]]; for (let j = 0; j < 5800; j++) tags.push(['xx', String(j % 10)]);
        const e = sign(k, { kind: 8, content: '', tags, created_at: now - 1000 + n++ });
        w.send(['EVENT', e]);
        const ok = await w.next((m) => m[0] === 'OK' && m[1] === e.id);
        if (ok && ok[2] === true) kept++;
        if (n % 50 === 0) await new Promise((res) => setTimeout(res, 3000));   // the socket's message budget (60 / 10 s)
      }
    }
    assert.ok(kept >= 120, `the stranger's own events are kept (${kept})`);
    const filter = { authors: keys.map((k) => k.pk), kinds: [8], limit: 13 };
    const attackers = [await client(r.port), await client(r.port)];
    const honest = await client(r.port);
    await new Promise((res) => setTimeout(res, 100));
    // the relay runs in this thread: every stored event it parses passes here, and so does each socket's last message
    const parse = JSON.parse;
    let parsed = 0, ended = 0;
    JSON.parse = (s, ...more) => { if (typeof s === 'string') { if (s.length > 30000) parsed++; else if (s === '["DONE"]') ended++; } return parse(s, ...more); };
    t.after(() => { JSON.parse = parse; });
    const REQS = 59, EVERY_TIME = attackers.length * REQS * filter.limit;   // one socket's 60 messages in 10 s: the REQs and a last one
    // the stranger does not read his answers (nothing of them costs the test's own thread; the relay pays the reads and parses)
    for (const a of attackers) a.ws._socket.pause();
    for (const a of attackers) {
      for (let q = 0; q < REQS; q++) a.send(['REQ', `x${q}`, ...Array.from({ length: 10 }, () => filter)]);
      a.send(['DONE']);
    }
    const t0 = Date.now();
    honest.send(['REQ', 'login', { kinds: [30078], authors: [keyOf(7).pk], '#d': ['bitcoin-arena/seed'] }]);
    assert.ok(await honest.next((m) => m[0] === 'EOSE' && m[1] === 'login', 60000), 'the honest REQ is answered');
    const waited = Date.now() - t0;
    // one socket's messages are handled in order: its last one handled, all its REQs were. A relay over the bound may drop the socket
    // before that, so the wait ends there too.
    while (ended < attackers.length && parsed < EVERY_TIME / 2) await new Promise((res) => setTimeout(res, 5));
    console.log(`honest REQ waited ${waited} ms behind ${attackers.length * REQS} stranger REQs (sockets not reading), ${parsed} stored events parsed`);
    for (const a of [...attackers, honest, w]) a.ws.terminate();
    assert.ok(parsed >= filter.limit, 'the stored events were read, and counted');
    assert.ok(parsed < EVERY_TIME / 2, `two stranger sockets' REQs of 10 identical filters made the relay parse ${parsed} stored events (the bound is ${EVERY_TIME / 2}, half of what every REQ alone would read)`);
  } finally { await r.close(); }
});
