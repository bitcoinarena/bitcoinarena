// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AUDIT nostr a9-2-1 (gap in #2715/#1752 after #2839): the EVENT fan-out checks every kept subscription of every socket on the relay's one
// thread. #1752/#2715 made one filter's check cost min(filter values, event values), and #2839 bounds the relay's kept values at
// SUB_VALUES_TOTAL (400,000) - so one event's fan-out still costs up to ~400,000 Set lookups. A stranger who holds the relay-wide value
// budget with 100 idle sockets (20 REQs of {kinds:[24133], '#p': 198 values} each, never matching) and then sends fresh-key ephemeral
// kind-24133 events with 199 distinct `p` tags (never stored, no quota, no PoW) makes every one of them cost ~8 ms of fan-out on top of
// its signature check: 200 events (the shared verify burst) hold the relay ~1.6 s, and the stranger may do it again every second.
// SAFE: an honest REQ sent behind the stranger's events is answered about as fast as it is without the stranger's idle subscriptions.
import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { schnorr } from '@noble/curves/secp256k1.js';
import { startRelay, eventId } from '../src/nostr-relay.js';

const hex = (b) => Buffer.from(b).toString('hex');
const keyOf = (n) => { const sk = new Uint8Array(32); sk[0] = 7; sk[30] = (n >> 8) & 255; sk[31] = n & 255; return { sk, pk: hex(schnorr.getPublicKey(sk)) }; };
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
  ws.on('message', (m) => inbox.push(JSON.parse(String(m))));
  const next = async (pred, ms = 20000) => { for (const t = Date.now(); Date.now() - t < ms; await new Promise((r) => setTimeout(r, 2))) { const i = inbox.findIndex(pred); if (i >= 0) return inbox.splice(i, 1)[0]; } return null; };
  return { ws, send: (m) => ws.send(JSON.stringify(m)), next, inbox };
};

// the stranger's events, signed beforehand (signing is the stranger's own CPU, not the relay's)
const EVENTS = 200, SENDERS = 4;
const strangerEvents = (tagBase) => Array.from({ length: EVENTS }, (_, i) => sign(keyOf(1000 + i), {
  kind: 24133, content: 'x', tags: Array.from({ length: 199 }, (_, j) => ['p', `${tagBase}${i}-${j}`]) }));

async function honestWaitBehindStranger({ flood }) {
  const r = await startRelay({ port: 0 });
  const socks = [];
  try {
    if (flood) {
      // 100 idle sockets x 20 subscriptions, each charged 200 values (1 kind + 198 #p + 1): 400,000, the relay-wide budget
      for (let s = 0; s < 100; s++) {
        const c = await client(r.port); socks.push(c);
        for (let q = 0; q < 20; q++) c.send(['REQ', `q${q}`, { kinds: [24133], '#p': Array.from({ length: 198 }, (_, v) => `idle-${s}-${q}-${v}`) }]);
      }
      for (const c of socks) for (let q = 0; q < 20; q++) assert.ok(await c.next((m) => m[0] === 'EOSE' && m[1] === `q${q}`), 'the idle subscription is kept');
    }
    const evs = strangerEvents(flood ? 'f' : 'n');
    const senders = []; for (let i = 0; i < SENDERS; i++) senders.push(await client(r.port));
    const honest = await client(r.port);
    await new Promise((res) => setTimeout(res, 50));
    evs.forEach((e, i) => senders[i % SENDERS].send(['EVENT', e]));
    const t0 = Date.now();
    honest.send(['REQ', 'login', { kinds: [30078], authors: [keyOf(1).pk], '#d': ['bitcoin-arena/seed'] }]);
    assert.ok(await honest.next((m) => m[0] === 'EOSE' && m[1] === 'login', 30000), 'the honest REQ is answered');
    const waited = Date.now() - t0;
    // every stranger event was taken (not rate-limited): the cost is the fan-out, not a refusal
    let okTrue = 0; for (const s of senders) okTrue += s.inbox.filter((m) => m[0] === 'OK' && m[2] === true).length;
    for (const s of senders) s.ws.terminate(); honest.ws.terminate();
    return { waited, okTrue };
  } finally { for (const c of socks) c.ws.terminate(); await r.close(); }
}

test('an honest REQ is not held behind a stranger\'s ephemeral events fanned out over the relay-wide subscription budget', { timeout: 120000 }, async () => {
  const base = await honestWaitBehindStranger({ flood: false });
  const hit = await honestWaitBehindStranger({ flood: true });
  console.log(`honest REQ waited ${base.waited} ms behind ${EVENTS} events without idle subscriptions (${base.okTrue} taken), ${hit.waited} ms with 400,000 idle subscription values (${hit.okTrue} taken)`);
  assert.ok(hit.waited < Math.max(500, 2 * base.waited),
    `an honest REQ waited ${hit.waited} ms behind ${EVENTS} stranger ephemeral events fanned out over 400,000 idle subscription values (${base.waited} ms without them)`);
});
