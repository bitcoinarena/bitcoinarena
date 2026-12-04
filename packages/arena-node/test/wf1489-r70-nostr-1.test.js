// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 r70-nostr-1 (bypass angle on #4028): the near misses an EVENT causes are charged to the SUBSCRIBERS' address, never to the
// sender (ruling on #4021). So a stranger who holds no subscription at all can send fresh-key ephemeral events whose `p` tags copy the
// honest players' own keys under another kind: every event reaches each honest {kinds:[24133], '#p':[own key]} subscription, never matches,
// and is charged to THEIR address. Players behind one address (a carrier NAT, a household, a bunker/NWC service holding many users' filters)
// cross the 50,000 share and ALL their subscriptions are CLOSED "rate-limited", their REQs refused for a cool-down (doubling to 10 min).
// SAFE: honest, narrow subscriptions (each names only its owner's key) are not closed, and their address not cooled down, by events a
// stranger chose to send.
import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { schnorr } from '@noble/curves/secp256k1.js';
import { startRelay, eventId } from '../src/nostr-relay.js';

const hex = (b) => Buffer.from(b).toString('hex');
const keyOf = (n) => { const sk = new Uint8Array(32); sk[0] = 9; sk[29] = (n >> 16) & 255; sk[30] = (n >> 8) & 255; sk[31] = n & 255; return { sk, pk: hex(schnorr.getPublicKey(sk)) }; };
const sign = (k, { kind, content = '', tags = [] }) => {
  const e = { pubkey: k.pk, created_at: Math.floor(Date.now() / 1000), kind, tags, content };
  e.id = eventId(e);
  e.sig = hex(schnorr.sign(Uint8Array.from(Buffer.from(e.id, 'hex')), k.sk));
  return e;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const client = async (port, ip) => {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { 'x-forwarded-for': ip } });
  await new Promise((r, j) => { ws.on('open', r); ws.on('error', j); });
  const inbox = [];
  ws.on('message', (m) => inbox.push(JSON.parse(String(m))));
  const next = async (pred, ms = 20000) => { for (const t = Date.now(); Date.now() - t < ms; await sleep(2)) { const i = inbox.findIndex(pred); if (i >= 0) return inbox.splice(i, 1)[0]; } return null; };
  return { ws, send: (m) => ws.send(JSON.stringify(m)), next, inbox };
};

test('a stranger\'s events, not the players\' own narrow subscriptions, must not cool down the players\' address', { timeout: 90000 }, async () => {
  const r = await startRelay({ port: 0, trustProxy: ['127.0.0.1'] });
  try {
    // 150 honest players behind one public address, each waiting for its own NIP-46 answers: {kinds:[24133], '#p':[own key]}
    const PLAYERS = 150, players = [];
    for (let i = 0; i < PLAYERS; i++) {
      const k = keyOf(100 + i), c = await client(r.port, '203.0.113.50');
      c.send(['REQ', 'signer', { kinds: [24133], '#p': [k.pk] }]);
      assert.ok(await c.next((m) => m[0] === 'EOSE' && m[1] === 'signer'));
      players.push({ k, c });
    }
    // the stranger, another address, no subscription: fresh-key kind-23194 (ephemeral, never stored) events tagging every player
    const tags = players.map(({ k }) => ['p', k.pk]);
    const senders = [];
    for (let s = 0; s < 8; s++) senders.push(await client(r.port, '198.51.100.66'));
    let sent = 0;
    for (let i = 0; i < 400; i++) {
      const e = sign(keyOf(5000 + i), { kind: 23194, content: `x${i}`, tags });
      senders[i % senders.length].send(['EVENT', e]); sent++;
      if (i % 20 === 19) await sleep(30);
    }
    await sleep(1500);
    const oks = senders.reduce((n, c) => n + c.inbox.filter((m) => m[0] === 'OK' && m[2] === true).length, 0);
    const closed = players.filter(({ c }) => c.inbox.some((m) => m[0] === 'CLOSED' && m[1] === 'signer')).length;
    const why = (players.flatMap(({ c }) => c.inbox).find((m) => m[0] === 'CLOSED') || [])[2];
    // a player's fresh REQ after the flood
    players[0].c.send(['REQ', 'again', { kinds: [24133], '#p': [players[0].k.pk] }]);
    const again = await players[0].c.next((m) => m[1] === 'again');
    console.log(JSON.stringify({ sent, accepted: oks, playersClosed: closed, why, nextReq: again && again[0], nextWhy: again && again[2] }));
    assert.equal(closed, 0, `the stranger's ${oks} events closed ${closed} of ${PLAYERS} players' narrow subscriptions: ${why}`);
    assert.equal(again && again[0], 'EOSE', `a player's next REQ was refused: ${again && again[2]}`);
  } finally { await r.close(); }
});
