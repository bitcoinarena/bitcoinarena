// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q91-longrun-nostr-2: THE RELAY'S SIGNATURE BUDGET RUNS ON THE WALL CLOCK, AND A CLOCK STEPPED BACK EMPTIES IT FOR AS LONG.
// nostr-relay.js take(): k.left = min(burst, k.left + (Date.now() - k.at) * perS / 1000). When the host's wall clock is stepped back
// (an NTP correction of a clock that ran ahead during days of uptime, a VM restored, an operator fixing the time) Date.now() - k.at is
// negative, so every bucket (shared, keep, standing, clean) goes deeply negative - by perS tokens per second of the step - and refills
// only after the clock has caught up again. For that whole time every EVENT whose signature is not already known is answered
// 'rate-limited': a seat's signed round result (30762), a new player's profile, a badge award, a zap receipt.
// SAFE BEHAVIOUR: a single honest event, sent well inside every rate, is kept after the clock was stepped back ten minutes.
import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { schnorr } from '@noble/curves/secp256k1.js';
import { startRelay, eventId } from '../src/nostr-relay.js';

const hex = (b) => Buffer.from(b).toString('hex');
const key = () => { const s = schnorr.utils.randomSecretKey(); return { s, pub: hex(schnorr.getPublicKey(s)) }; };
const ev = (k, kind, at, tags = []) => {
  const e = { pubkey: k.pub, created_at: at, kind, tags, content: '' };
  e.id = eventId(e); e.sig = hex(schnorr.sign(Buffer.from(e.id, 'hex'), k.s));
  return e;
};
const open = async (port) => { const ws = new WebSocket(`ws://127.0.0.1:${port}`); await new Promise((x) => ws.on('open', x)); return ws; };
const okOf = (ws, e) => new Promise((x) => { const h = (raw) => { const a = JSON.parse(String(raw)); if (a[0] === 'OK' && a[1] === e.id) { ws.off('message', h); x(a); } }; ws.on('message', h); ws.send(JSON.stringify(['EVENT', e])); });

test('a wall clock stepped back ten minutes does not make the relay refuse every new event', async () => {
  const seatKey = key();
  const realNow = Date.now;
  const r = await startRelay({ port: 0, keep: [seatKey.pub] });
  const ws = await open(r.port);
  try {
    const t = Math.floor(realNow() / 1000);
    const before = await okOf(ws, ev(key(), 0, t, []));
    assert.equal(before[2], true, `before the step: ${JSON.stringify(before)}`);
    // the host's clock had run ten minutes ahead; NTP steps it back
    const step = 10 * 60 * 1000;
    Date.now = () => realNow() - step;
    await new Promise((x) => setTimeout(x, 1500));
    const ts = Math.floor(Date.now() / 1000);
    const profile = await okOf(ws, ev(key(), 0, ts, []));
    const result = await okOf(ws, ev(seatKey, 30762, ts, [['d', `arena:result:${'ab'.repeat(32)}`]]));
    console.log('after the step:', JSON.stringify(profile), JSON.stringify(result));
    assert.equal(profile[2], true, `a new player's profile after the clock step: ${profile[3]}`);
    assert.equal(result[2], true, `a seat's signed round result after the clock step: ${result[3]}`);
  } finally { Date.now = realNow; ws.terminate(); await r.close(); }
});
