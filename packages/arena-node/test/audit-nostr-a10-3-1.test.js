// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Audit nostr round 3, finding 1 (gap in #4028): the relay charges fan-out near misses to the remote address, an IPv6 address by its /64.
// One IPv6 /48 holds 65,536 /64s, so a stranger who spreads the #4028 "close and reopen" churn over many /64s of ONE /48 keeps every /64
// under its share (50,000 near misses in 10 s): no cool-down ever starts, the relay falls back to #4021's worst-first close, and a reopened
// subscription starts at zero again - exactly the gap #4028 closed for one address.
// SAFE: one network (an IPv6 /48) is held to the address share as one address is - after it has cost the fan-out more than the share, its
// reopened subscriptions are refused (cool-down), as nostr-relay-address-4028.test.js asserts for one IPv4 address.
import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { schnorr } from '@noble/curves/secp256k1.js';
import { startRelay, eventId } from '../src/nostr-relay.js';

const hex = (b) => Buffer.from(b).toString('hex');
const keyOf = (n) => { const sk = new Uint8Array(32); sk[0] = 9; sk[29] = (n >> 16) & 255; sk[30] = (n >> 8) & 255; sk[31] = n & 255; return { sk, pk: hex(schnorr.getPublicKey(sk)) }; };
const sign = (k, { kind, content = '', tags = [], created_at = Math.floor(Date.now() / 1000) }) => {
  const e = { pubkey: k.pk, created_at, kind, tags, content };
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
const VALUES = Array.from({ length: 198 }, (_, v) => hex(schnorr.getPublicKey(keyOf(50000 + v).sk)));
const closedBy = (cs, re) => cs.reduce((n, c) => n + c.inbox.filter((m) => m[0] === 'CLOSED' && re.test(m[2])).length, 0);
const eoses = (cs) => cs.reduce((n, c) => n + c.inbox.filter((m) => m[0] === 'EOSE').length, 0);

// The idle filter: since #4109 a filter that names kinds is indexed by (kind, tag value), so the audit's {kinds:[1], '#p'} is no longer touched by a
// kind-24133 event. This one is: it names the event's kind and 150 of its p values, and an e value no event carries, so every event walks its
// 150 p entries and it never matches - the same 150 near misses per subscription and event (kanban #4391).
const IDLE = { kinds: [24133], '#p': VALUES.slice(0, 150), '#e': ['0'.repeat(64)] };
const CYCLES = 5, SOCKETS = 400, PER = 5, BURST = 40;
// the #4028 gap-1 churn (2,000 idle subscriptions reopened every 2 s), from one /48: each socket its own /64 of 2001:db8:77::/48
async function churn({ flood, net = true }) {
  const r = await startRelay({ port: 0, trustProxy: ['127.0.0.1'] });
  const all = [];
  try {
    const stranger = [];
    if (flood) for (let s = 0; s < SOCKETS; s++) { const c = await client(r.port, net ? `2001:db8:77:${s.toString(16)}::1` : '2001:db8:77:1::1'); stranger.push(c); all.push(c); }
    const sender = await client(r.port, '198.51.100.1'); all.push(sender);
    const honest = await client(r.port, '192.0.2.200'); all.push(honest);
    await sleep(200);
    let n = 0, waited = 0, asked = 0;
    for (let cyc = 0; cyc < CYCLES; cyc++) {
      for (const c of stranger) for (let q = 0; q < PER; q++) c.send(['REQ', `s${q}`, IDLE]);
      await sleep(400);
      const burst = []; for (let i = 0; i < BURST; i++) burst.push(sign(keyOf(3000 + n++), { kind: 24133, content: `c${n}`, tags: VALUES.map((v) => ['p', v]) }));
      const t0 = Date.now();
      for (const e of burst) sender.send(['EVENT', e]);
      honest.send(['REQ', `login${cyc}`, { kinds: [30078], authors: [keyOf(1).pk], '#d': ['bitcoin-arena/seed'] }]);
      assert.ok(await honest.next((m) => m[0] === 'EOSE' && m[1] === `login${cyc}`, 30000), 'the honest REQ is answered');
      waited += Date.now() - t0; asked++;
      await sleep(1600);
    }
    await sleep(300);
    return { waited: Math.round(waited / asked), strangerLimited: closedBy(stranger, /^rate-limited: this address/),
      strangerNarrowed: closedBy(stranger, /^rate-limited: narrow the filter/), strangerEose: eoses(stranger) };
  } finally { for (const c of all) c.ws.terminate(); await r.close(); }
}

test('#4028 gap: the close-and-reopen churn spread over 400 /64s of one IPv6 /48 is never cooled down', { timeout: 240000 }, async () => {
  const base = await churn({ flood: false });
  const one = await churn({ flood: true, net: false });
  const hit = await churn({ flood: true });
  console.log(`the same churn from ONE /64: honest REQ ${one.waited} ms; ${one.strangerEose} REQs taken, ${one.strangerLimited} closed 'this address'`);
  console.log(`honest REQ ${base.waited} ms without the stranger, ${hit.waited} ms with; stranger (one /48, ${SOCKETS} /64s): ${hit.strangerEose} REQs taken of ${SOCKETS * PER * CYCLES}, `
    + `${hit.strangerLimited} closed 'this address', ${hit.strangerNarrowed} closed by #4021 worst-first`);
  // the /48 cost the fan-out ~300,000 near misses per event (6x the address share) - as one address it would be cooled after the first event
  assert.ok(hit.waited < Math.max(300, 3 * one.waited), `the honest REQ (sent behind ${BURST} events) waited ${hit.waited} ms with the /48, ${one.waited} ms with one /64, ${base.waited} ms with nobody`);
  assert.equal(hit.strangerEose, SOCKETS * PER, `the /48's reopened subscriptions are refused after its first window (taken: ${hit.strangerEose})`);
});
