// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q90-seat-nostr-1: ONE SEAT DRAINS THE KEEP RESERVE EVERY OTHER SEAT NEEDS (gap in #3377). #3377 gave the seats' `keep` keys a verify
// reserve no stranger reaches - but it is ONE bucket for all keep keys (nostr-relay.js keepBucket). One bonded seat running modified code
// signs new, valid events under its own node key (fresh ids, e.g. ephemeral 24133 frames that cost it no quota): every one is good, so no
// #3174 refund, and with the shared bucket empty (the seat can empty it itself) each spends a keep-reserve token. Every other seat's signed
// 30762 round result / NIP-58 badge event is then answered 'rate-limited'.
// Safe: one keep key's own writes cannot spend the verify reserve another keep key's round result needs.
import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { schnorr } from '@noble/curves/secp256k1.js';
import { startRelay, eventId } from '../src/nostr-relay.js';

const hex = (b) => Buffer.from(b).toString('hex');
const keyOf = (n) => { const sk = new Uint8Array(32).fill(n); return { sk, pk: hex(schnorr.getPublicKey(sk)) }; };
let tick = 0;
const sign = (k, fields) => {
  const e = { pubkey: k.pk, created_at: Math.floor(Date.now() / 1000) - 100 + (tick++), tags: [], content: '', ...fields };
  e.id = eventId(e); e.sig = hex(schnorr.sign(Uint8Array.from(Buffer.from(e.id, 'hex')), k.sk));
  return e;
};
const open = async (port) => {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`); await new Promise((r) => ws.on('open', r));
  const inbox = []; ws.on('message', (m) => inbox.push(JSON.parse(String(m))));
  return { ws, inbox, send: (m) => ws.send(JSON.stringify(m)) };
};
const until = async (f, ms = 3000) => { for (const t = Date.now(); !f() && Date.now() - t < ms;) await new Promise((r) => setTimeout(r, 5)); };
const answers = (sock, id) => sock.inbox.filter((m) => m[0] === 'OK' && m[1] === id);

const honestSeat = keyOf(5), badSeat = keyOf(6);

test('one seat\'s own new signed events do not spend the keep verify reserve another seat\'s round result needs', async () => {
  // small budgets, no refill: the shared bucket empty (in production a flood, or the bad seat's own frames, hold it so), the keep reserve 3
  const r = await startRelay({ port: 0, keep: [honestSeat.pk, badSeat.pk],
    limits: { verifyBurst: 0, verifyPerS: 0, verifyStandingBurst: 3, verifyStandingPerS: 0, verifyCleanBurst: 3, verifyCleanPerS: 0 } });
  try {
    const a = await open(r.port);
    // the bad seat: new, valid ephemeral NIP-46 frames under its own node key - each passed on, nothing kept, no quota spent
    const frames = [];
    for (let i = 0; i < 3; i++) { const e = sign(badSeat, { kind: 24133, tags: [['p', honestSeat.pk]], content: `x${i}` }); frames.push(e); a.send(['EVENT', e]); }
    await until(() => frames.every((e) => answers(a, e.id).length));
    console.log('  bad seat frames:', frames.map((e) => { const m = answers(a, e.id)[0]; return m ? `${m[2]} ${m[3]}` : 'none'; }).join(' | '));

    const s = await open(r.port);
    const next = sign(honestSeat, { kind: 30762, tags: [['d', 'arena:result:r1']], content: '{"round":"r1"}' });
    s.send(['EVENT', next]);
    await until(() => answers(s, next.id).length);
    const ans = answers(s, next.id)[0];
    console.log(`  FACTS: honest seat's round result: ${ans ? (ans[2] ? 'kept' : `refused: ${ans[3]}`) : 'no answer'}`);
    s.ws.terminate(); a.ws.terminate();
    assert.ok(ans && ans[2] === true, `the honest seat's signed round result was refused after another keep seat signed 3 frames: ${ans && ans[3]}`);
  } finally { await r.close(); }
});
