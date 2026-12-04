// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4021 (follow-up of #3953, ruling 2026-11-29): after #3953 an event is checked only against the kept filters that name one of its
// values. A stranger can still keep idle filters that copy the tag values of their own events but ask for another kind, so every such event
// reaches them and never matches: 2,000 filters of {kinds:[1], '#p': the same 198 values} against kind-24133 events carrying those 198 tags
// (measured: an honest REQ waited 1265 ms against 411 ms without the idle filters).
// SAFE: the subscriptions that waste the most fan-out work (near misses) are CLOSED, as #2998 does for subscription values, so the honest REQ
// is answered about as fast as without them; an honest subscriber whose filter matches every one of those events stays open and gets them all.
import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { schnorr } from '@noble/curves/secp256k1.js';
import { startRelay, eventId, liveIndex, compileFilter, eventTagSets } from '../src/nostr-relay.js';

// kanban #4109 (ruling #4403): a filter naming kinds is indexed by (kind, value), so one for another kind is never reached; the idle
// filters here name another AUTHOR instead (OTHER_AUTHOR) - reached through their tag values, checked, never matched: the near misses still charged.
const OTHER_AUTHOR = 'f'.repeat(64);
const hex = (b) => Buffer.from(b).toString('hex');
const keyOf = (n) => { const sk = new Uint8Array(32); sk[0] = 9; sk[30] = (n >> 8) & 255; sk[31] = n & 255; return { sk, pk: hex(schnorr.getPublicKey(sk)) }; };
const sign = (k, { kind, content = '', tags = [], created_at = Math.floor(Date.now() / 1000) }) => {
  const e = { pubkey: k.pk, created_at, kind, tags, content };
  e.id = eventId(e);
  e.sig = hex(schnorr.sign(Uint8Array.from(Buffer.from(e.id, 'hex')), k.sk));
  return e;
};
// kanban #4028: each party from its own address (the relay trusts 127.0.0.1 as its proxy): the stranger's idle filters are charged to his address
const client = async (port, ip) => {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`, ip ? { headers: { 'x-forwarded-for': ip } } : {});
  await new Promise((r, j) => { ws.on('open', r); ws.on('error', j); });
  const inbox = [];
  ws.on('message', (m) => inbox.push(JSON.parse(String(m))));
  const next = async (pred, ms = 20000) => { for (const t = Date.now(); Date.now() - t < ms; await new Promise((r) => setTimeout(r, 2))) { const i = inbox.findIndex(pred); if (i >= 0) return inbox.splice(i, 1)[0]; } return null; };
  return { ws, send: (m) => ws.send(JSON.stringify(m)), next, inbox };
};

const EVENTS = 200, SENDERS = 4, SOCKETS = 100, REQS = 20;
const VALUES = Array.from({ length: 198 }, (_, v) => hex(schnorr.getPublicKey(keyOf(5000 + v).sk)));   // the 198 `p` values all of them name
// the stranger's events, signed beforehand (signing is the stranger's own CPU, not the relay's): fresh keys, kind 24133, the same 198 tags
const strangerEvents = () => Array.from({ length: EVENTS }, (_, i) => sign(keyOf(1000 + i), {
  kind: 24133, content: `x${i}`, tags: VALUES.map((v) => ['p', v]) }));

async function run({ flood }) {
  const r = await startRelay({ port: 0, trustProxy: ['127.0.0.1'] });
  const socks = [];
  try {
    if (flood) {
      // 100 idle sockets x 20 subscriptions of {kinds:[1], '#p': VALUES}: each charged 200 values, 400,000 in all (the relay-wide budget)
      for (let s = 0; s < SOCKETS; s++) {
        const c = await client(r.port, '203.0.113.7'); socks.push(c);
        for (let q = 0; q < REQS; q++) c.send(['REQ', `q${q}`, { authors: [OTHER_AUTHOR], '#p': VALUES }]);
      }
      for (const c of socks) for (let q = 0; q < REQS; q++) assert.ok(await c.next((m) => m[0] === 'EOSE' && m[1] === `q${q}`), 'the idle subscription is kept');
    }
    // an honest subscriber whose filter matches every one of the events (#2998 may make room for it by closing one idle subscription)
    const fan = await client(r.port, '192.0.2.10');
    fan.send(['REQ', 'all', { kinds: [24133], '#p': VALUES }]);
    assert.ok(await fan.next((m) => m[0] === 'EOSE' && m[1] === 'all'), 'the honest subscription is kept');
    const evs = strangerEvents();
    const senders = []; for (let i = 0; i < SENDERS; i++) senders.push(await client(r.port, `198.51.100.${i + 1}`));
    const honest = await client(r.port, '192.0.2.200');
    await new Promise((res) => setTimeout(res, 50));
    evs.forEach((e, i) => senders[i % SENDERS].send(['EVENT', e]));
    const t0 = Date.now();
    honest.send(['REQ', 'login', { kinds: [30078], authors: [keyOf(1).pk], '#d': ['bitcoin-arena/seed'] }]);
    assert.ok(await honest.next((m) => m[0] === 'EOSE' && m[1] === 'login', 30000), 'the honest REQ is answered');
    const waited = Date.now() - t0;
    // every stranger event was taken (not rate-limited): the cost is the fan-out, not a refusal
    let okTrue = 0;
    for (const s of senders) for (let t = Date.now(); Date.now() - t < 20000 && s.inbox.filter((m) => m[0] === 'OK').length < EVENTS / SENDERS;) await new Promise((res) => setTimeout(res, 5));
    for (const s of senders) okTrue += s.inbox.filter((m) => m[0] === 'OK' && m[2] === true).length;
    for (let t = Date.now(); Date.now() - t < 20000 && fan.inbox.filter((m) => m[0] === 'EVENT' && m[1] === 'all').length < okTrue;) await new Promise((res) => setTimeout(res, 5));
    const fanGot = new Set(fan.inbox.filter((m) => m[0] === 'EVENT' && m[1] === 'all').map((m) => m[2].id)).size;
    const fanClosed = fan.inbox.filter((m) => m[0] === 'CLOSED');
    const idleClosed = socks.reduce((n, c) => n + c.inbox.filter((m) => m[0] === 'CLOSED' && /fan-out/.test(m[2])).length, 0);
    for (const s of senders) s.ws.terminate(); honest.ws.terminate(); fan.ws.terminate();
    return { waited, okTrue, fanGot, fanClosed, idleClosed };
  } finally { for (const c of socks) c.ws.terminate(); await r.close(); }
}

test('near misses: a stranger\'s idle filters that name the events\' tags but never match are closed; an honest REQ is not held behind them', { timeout: 180000 }, async () => {
  const base = await run({ flood: false });
  const hit = await run({ flood: true });
  console.log(`honest REQ waited ${base.waited} ms behind ${EVENTS} events without idle filters (${base.okTrue} taken), ${hit.waited} ms with ${SOCKETS * REQS} idle near-miss filters (${hit.okTrue} taken, ${hit.idleClosed} idle subscriptions closed)`);
  assert.equal(base.okTrue, EVENTS, 'every event is taken');
  assert.equal(hit.okTrue, EVENTS, 'every event is taken under the flood too');
  assert.ok(hit.waited < Math.max(500, 2 * base.waited),
    `an honest REQ waited ${hit.waited} ms behind ${EVENTS} events fanned out over ${SOCKETS * REQS} idle near-miss filters (${base.waited} ms without them)`);
  assert.ok(hit.idleClosed > 0, 'the wasteful idle subscriptions are CLOSED with a reason');
  // the honest subscriber, whose candidates all match, stays open and gets every event - with and without the flood
  for (const [name, x] of [['without', base], ['with', hit]]) {
    assert.deepEqual(x.fanClosed, [], `the matching subscriber is not closed (${name} the idle filters)`);
    assert.equal(x.fanGot, EVENTS, `the matching subscriber gets every event (${name} the idle filters)`);
  }
});

test('liveIndex counts, per subscription an event reached and did not match, the posting entries it walked; a match is charged nothing', () => {
  const L = liveIndex();
  const sub = (sid, ...fs) => { const s = fs.map(compileFilter); s.sid = sid; L.add(s); return s; };
  const near = sub('near', { authors: [OTHER_AUTHOR], '#p': ['a', 'b', 'c'] });   // names the event's tags, asks for another author
  const otherKind = sub('otherKind', { kinds: [1], '#p': ['a', 'b', 'c'] });   // kanban #4109: names the event's tags, asks for another kind - never reached
  const partial = sub('partial', { '#p': ['a'], '#e': ['nowhere'] });          // one of its two letters is hit
  const good = sub('good', { kinds: [24133], '#p': ['a', 'b', 'c'] });          // matches
  const two = sub('two', { authors: [OTHER_AUTHOR], '#p': ['a'] }, { '#p': ['b'] });         // its second filter matches: the subscription is sent the event
  const away = sub('away', { '#p': ['zzz'] });                                  // never reached
  const e = { id: 'ee', pubkey: 'pp', kind: 24133, created_at: 1, content: '', tags: [['p', 'a'], ['p', 'b'], ['p', 'c']] };
  const missed = [];
  const hits = L.matching(e, eventTagSets(e), missed);
  assert.deepEqual(hits.map((s) => s.sid).sort(), ['good', 'two']);
  assert.deepEqual(missed.map((s) => [s.sid, s.touches]).sort(), [['near', 3], ['partial', 1]]);
  assert.ok(!missed.includes(good) && !missed.includes(two) && !missed.includes(away));
  assert.ok(!missed.includes(otherKind) && !hits.includes(otherKind) && otherKind.touches === undefined, 'kanban #4109: a filter for another kind is not checked');
  L.remove(near);
  const again = [];
  L.matching(e, eventTagSets(e), again);
  assert.deepEqual(again.map((s) => s.sid), ['partial'], 'a removed subscription is not reached');
  assert.equal(partial.touches, 1);
});
