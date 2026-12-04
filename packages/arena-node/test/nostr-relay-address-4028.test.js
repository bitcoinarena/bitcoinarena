// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4028 (follow-up of #4021, ruling 2026-12-01, card comment 12445): #4021 closed the subscriptions that waste the most fan-out work,
// but a stranger who closed and reopened his idle subscriptions before any became the worst was never closed - a reopened subscription started
// at zero and closing gave its count back. SAFE: the near misses are charged to the remote address (IPv4; IPv6 by /64) over a sliding window
// and stay there when a subscription or socket closes; an address over its share (50,000 in 10 s) has all its subscriptions CLOSED
// "rate-limited" and its REQs refused for a cool-down (30 s, doubling on a repeat within 10 minutes, at most 10 minutes). Only when the whole
// budget is past with no address over its share does #4021's worst-first run, and then the reason names the filter.
import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { schnorr } from '@noble/curves/secp256k1.js';
import * as relay from '../src/nostr-relay.js';

const { startRelay, eventId } = relay;

// kanban #4109 (ruling #4403): a filter naming kinds is indexed by (kind, value), so one for another kind is never reached; the idle
// filters here name another AUTHOR instead (OTHER_AUTHOR) - reached through their tag values, checked, never matched: the near misses still charged.
const OTHER_AUTHOR = 'f'.repeat(64);
const hex = (b) => Buffer.from(b).toString('hex');
const keyOf = (n) => { const sk = new Uint8Array(32); sk[0] = 7; sk[29] = (n >> 16) & 255; sk[30] = (n >> 8) & 255; sk[31] = n & 255; return { sk, pk: hex(schnorr.getPublicKey(sk)) }; };
const sign = (k, { kind, content = '', tags = [], created_at = Math.floor(Date.now() / 1000) }) => {
  const e = { pubkey: k.pk, created_at, kind, tags, content };
  e.id = eventId(e);
  e.sig = hex(schnorr.sign(Uint8Array.from(Buffer.from(e.id, 'hex')), k.sk));
  return e;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// a client from `ip`: the relay trusts 127.0.0.1 as its proxy, so the address it charges is the X-Forwarded-For the test sends
const client = async (port, ip) => {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`, ip ? { headers: { 'x-forwarded-for': ip } } : {});
  await new Promise((r, j) => { ws.on('open', r); ws.on('error', j); });
  const inbox = [];
  ws.on('message', (m) => inbox.push(JSON.parse(String(m))));
  const next = async (pred, ms = 20000) => { for (const t = Date.now(); Date.now() - t < ms; await sleep(2)) { const i = inbox.findIndex(pred); if (i >= 0) return inbox.splice(i, 1)[0]; } return null; };
  return { ws, send: (m) => ws.send(JSON.stringify(m)), next, inbox };
};
const VALUES = Array.from({ length: 198 }, (_, v) => hex(schnorr.getPublicKey(keyOf(50000 + v).sk)));
const closedBy = (cs, re) => cs.reduce((n, c) => n + c.inbox.filter((m) => m[0] === 'CLOSED' && re.test(m[2])).length, 0);
const eoses = (cs) => cs.reduce((n, c) => n + c.inbox.filter((m) => m[0] === 'EOSE').length, 0);

test('the address is the unit: IPv4 as it is, IPv6 by /64, a proxy\'s report only from a trusted proxy', () => {
  const { addressKey, clientAddress } = relay;
  assert.equal(typeof addressKey, 'function'); assert.equal(typeof clientAddress, 'function');
  assert.equal(addressKey('203.0.113.7'), '203.0.113.7');
  assert.equal(addressKey('::ffff:203.0.113.7'), '203.0.113.7');
  assert.equal(addressKey('2001:db8:1:2:aaaa::1'), addressKey('2001:db8:1:2:ffff:1:2:3'), 'one /64');
  assert.notEqual(addressKey('2001:db8:1:2::1'), addressKey('2001:db8:1:3::1'), 'another /64');
  assert.equal(addressKey('2001:0db8:0001:0002::1'), '2001:db8:1:2::/64');
  const trust = { trustProxy: ['127.0.0.1', '::1'] };
  assert.equal(clientAddress('127.0.0.1', { 'x-forwarded-for': '198.51.100.9, 203.0.113.7' }, trust), '203.0.113.7', 'the right-most entry the trusted proxy added');
  assert.equal(clientAddress('::ffff:127.0.0.1', { 'x-forwarded-for': '203.0.113.7, 127.0.0.1' }, trust), '203.0.113.7', 'past trusted proxies in the list');
  assert.equal(clientAddress('198.51.100.1', { 'x-forwarded-for': '203.0.113.7' }, trust), '198.51.100.1', 'an untrusted peer\'s header is not read');
  assert.equal(clientAddress('127.0.0.1', { 'x-forwarded-for': '203.0.113.7' }, {}), '127.0.0.1', 'no trusted proxy: the peer');
  assert.equal(clientAddress('127.0.0.1', { 'cf-connecting-ip': '2001:db8::5' }, { ...trust, proxyHeader: 'CF-Connecting-IP' }), '2001:db8::5');
});

test('near misses stay charged to the address when its subscription and socket close; the cool-down doubles on a repeat', { timeout: 60000 }, async () => {
  const r = await startRelay({ port: 0, trustProxy: ['127.0.0.1'], limits: { fanoutAddressWaste: 500, fanoutCoolMs: 1000 } });
  try {
    const sender = await client(r.port, '198.51.100.1');
    let n = 0;
    const fire = async () => { const e = sign(keyOf(900 + n++), { kind: 24133, content: `e${n}`, tags: VALUES.slice(0, 100).map((v) => ['p', v]) }); sender.send(['EVENT', e]); assert.ok(await sender.next((m) => m[0] === 'OK' && m[1] === e.id && m[2] === true)); await sleep(50); };
    // 4 idle filters of 100 values: 400 near misses an event, under the share of 500
    let a = await client(r.port, '203.0.113.7');
    for (let q = 0; q < 4; q++) a.send(['REQ', `q${q}`, { authors: [OTHER_AUTHOR], '#p': VALUES.slice(0, 100) }]);
    for (let q = 0; q < 4; q++) assert.ok(await a.next((m) => m[0] === 'EOSE' && m[1] === `q${q}`));
    await fire();
    assert.equal(closedBy([a], /./), 0, 'under its share nothing is closed');
    // close everything, the socket too, and come back on a fresh socket: the address keeps its 400
    a.ws.terminate(); await sleep(100);
    a = await client(r.port, '203.0.113.7');
    for (let q = 0; q < 4; q++) a.send(['REQ', `q${q}`, { authors: [OTHER_AUTHOR], '#p': VALUES.slice(0, 100) }]);
    for (let q = 0; q < 4; q++) assert.ok(await a.next((m) => m[0] === 'EOSE' && m[1] === `q${q}`), 'reopened');
    const other = await client(r.port, '192.0.2.44');   // another address with the same load is counted apart
    for (let q = 0; q < 4; q++) other.send(['REQ', `o${q}`, { authors: [OTHER_AUTHOR], '#p': VALUES.slice(0, 100) }]);
    for (let q = 0; q < 4; q++) assert.ok(await other.next((m) => m[0] === 'EOSE' && m[1] === `o${q}`));
    await fire();
    await sleep(100);
    assert.equal(closedBy([a], /^rate-limited: this address/), 4, 'all four reopened subscriptions are closed: closing gave nothing back');
    assert.equal(closedBy([other], /./), 0, 'the other address, at 400, stays open');
    a.send(['REQ', 'again', { kinds: [1] }]);
    const refused = await a.next((m) => m[1] === 'again');
    assert.equal(refused[0], 'CLOSED'); assert.match(refused[2], /^rate-limited: .*try again in 1 s/);
    await sleep(1100);
    a.send(['REQ', 'q0', { authors: [OTHER_AUTHOR], '#p': VALUES.slice(0, 100) }]);
    assert.ok(await a.next((m) => m[0] === 'EOSE' && m[1] === 'q0'), 'after the cool-down a REQ is taken');
    for (let q = 1; q < 6; q++) { a.send(['REQ', `q${q}`, { authors: [OTHER_AUTHOR], '#p': VALUES.slice(0, 100) }]); assert.ok(await a.next((m) => m[0] === 'EOSE' && m[1] === `q${q}`)); }
    a.inbox.length = 0;
    await fire();   // 600 at once: over again within 10 minutes
    await sleep(100);
    const again = a.inbox.find((m) => m[0] === 'CLOSED');
    assert.match(again[2], /refused for 2 s/, 'the repeat doubles the cool-down');
  } finally { await r.close(); }
});

const EVENTS_PER_CYCLE = 1, CYCLES = 5, SOCKETS = 400, PER = 5;
async function churn({ flood }) {
  const r = await startRelay({ port: 0, trustProxy: ['127.0.0.1'] });
  const all = [];
  try {
    const stranger = [];
    if (flood) for (let s = 0; s < SOCKETS; s++) { const c = await client(r.port, '203.0.113.7'); stranger.push(c); all.push(c); }
    // the same kind of idle filters, lighter, from a second address: under its share
    const second = await client(r.port, '192.0.2.44'); all.push(second);
    for (let q = 0; q < 10; q++) second.send(['REQ', `b${q}`, { authors: [OTHER_AUTHOR], '#p': VALUES.slice(0, 20) }]);
    // 300 loose honest filters from 30 other addresses: their own key and a `d` value the stranger's events share
    const loose = [];
    for (let a = 0; a < 30; a++) { const c = await client(r.port, `10.7.0.${a + 1}`); loose.push(c); all.push(c); for (let q = 0; q < 10; q++) c.send(['REQ', `l${q}`, { authors: [keyOf(70000 + a * 10 + q).pk], '#d': ['shared'] }]); }
    const sender = await client(r.port, '198.51.100.1'); all.push(sender);
    const honest = await client(r.port, '192.0.2.200'); all.push(honest);
    await sleep(200);
    let n = 0, waited = 0, asked = 0;
    for (let cyc = 0; cyc < CYCLES; cyc++) {
      // every 2 s the stranger's 2,000 subscriptions are opened again (a REQ under the same id closes and reopens one)
      for (const c of stranger) for (let q = 0; q < PER; q++) c.send(['REQ', `s${q}`, { authors: [OTHER_AUTHOR], '#p': VALUES.slice(0, 150) }]);   // 2,000 x 151 values: inside #2998's 400,000
      await sleep(400);
      for (let i = 0; i < EVENTS_PER_CYCLE; i++) sender.send(['EVENT', sign(keyOf(3000 + n++), { kind: 24133, content: `c${n}`, tags: [...VALUES.map((v) => ['p', v]), ['d', 'shared']] })]);
      const t0 = Date.now();
      honest.send(['REQ', `login${cyc}`, { kinds: [30078], authors: [keyOf(1).pk], '#d': ['bitcoin-arena/seed'] }]);
      assert.ok(await honest.next((m) => m[0] === 'EOSE' && m[1] === `login${cyc}`, 30000), 'the honest REQ is answered');
      waited += Date.now() - t0; asked++;
      await sleep(1600);
    }
    return { waited: Math.round(waited / asked), strangerLimited: closedBy(stranger, /^rate-limited: this address/), strangerEose: eoses(stranger),
      secondClosed: closedBy([second], /./), looseClosed: closedBy(loose, /./), looseEose: eoses(loose) };
  } finally { for (const c of all) c.ws.terminate(); await r.close(); }
}

test('gap 1: 2,000 idle subscriptions reopened every 2 s from one address are closed in the first window and refused in the cool-down; another address and loose honest filters stay open', { timeout: 180000 }, async () => {
  const base = await churn({ flood: false });
  const hit = await churn({ flood: true });
  console.log(`honest REQ ${base.waited} ms without the stranger, ${hit.waited} ms with; stranger: ${hit.strangerLimited} subscriptions closed rate-limited, ${hit.strangerEose} REQs taken of ${SOCKETS * PER * CYCLES}`);
  assert.equal(hit.strangerEose, SOCKETS * PER, 'the stranger\'s first 2,000 are taken; every reopen after the first event is refused (cool-down)');
  assert.equal(hit.strangerLimited, SOCKETS * PER * CYCLES, 'the first 2,000 are closed rate-limited, every later REQ is refused rate-limited');
  assert.equal(hit.secondClosed, 0, 'the second address, under its share, is counted apart');
  assert.equal(hit.looseClosed, 0, 'the 300 loose honest filters from other addresses stay open');
  assert.equal(hit.looseEose, 300);
  assert.ok(hit.waited < Math.max(300, 3 * base.waited), `the honest REQ waited ${hit.waited} ms (${base.waited} ms without the stranger)`);
});

test('gap 2 (ii): the whole budget past from 50 addresses each under its share - worst first runs, and the reason names the filter', { timeout: 120000 }, async () => {
  const r = await startRelay({ port: 0, trustProxy: ['127.0.0.1'] });
  const all = [];
  try {
    for (let a = 0; a < 50; a++) { const c = await client(r.port, `10.9.0.${a + 1}`); all.push(c); for (let q = 0; q < 10; q++) c.send(['REQ', `w${q}`, { authors: [OTHER_AUTHOR], '#p': VALUES }]); }
    for (const c of all) for (let q = 0; q < 10; q++) assert.ok(await c.next((m) => m[0] === 'EOSE' && m[1] === `w${q}`));
    const sender = await client(r.port, '198.51.100.1');
    // 50 x 10 x 198 = 99,000 near misses an event; 8 events: ~792,000 in all, each address ~15,840 (under 50,000)
    for (let i = 0; i < 8; i++) { const e = sign(keyOf(4000 + i), { kind: 24133, content: `w${i}`, tags: VALUES.map((v) => ['p', v]) }); sender.send(['EVENT', e]); assert.ok(await sender.next((m) => m[0] === 'OK' && m[1] === e.id)); }
    await sleep(200);
    const narrowed = closedBy(all, /^rate-limited: narrow the filter/);
    assert.ok(narrowed > 0, 'worst-first closes ran');
    assert.equal(closedBy(all, /this address/), 0, 'no address was over its share');
    sender.ws.terminate();
  } finally { for (const c of all) c.ws.terminate(); await r.close(); }
});
