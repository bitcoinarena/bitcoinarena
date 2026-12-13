// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4617 (wf20 c0-outsider-nostr-1): GAP IN #4135 - a FUTURE-dated ephemeral event stretches how long its id is held, so a stranger fills
// passedEphemeral (EPHEMERAL_KEPT) and the relay refuses every honest NWC (23194/23195) and NIP-46 (24133) frame.
//
// #4135 bounds the ephemeral dedupe set by time: an ephemeral event is refused when its created_at is older than EPHEMERAL_WINDOW_S
// (300 s), an id is held "until its created_at leaves the window", and a full set refuses new ephemeral events. Its stated reason
// why the cap is never reached by honest traffic: "more than the relay's whole verify budget (VERIFY_PER_S + both reserves, 300 a
// second) can pass in the window" - 300/s x 300 s = 90,000 < 131,072.
// But eventRefusal lets any event be dated up to FUTURE_S (900 s) AHEAD. A stranger dates each of his own ephemeral events
// now + ~890 s: the relay passes it on and holds its id until created_at + 300 s, i.e. ~1190 s after it arrived - four times the
// window. At the shared verify budget alone (200/s) that is 238,000 ids held at once, at 300/s 357,000: the set (131,072) fills in
// ~11 min at 200/s and is kept full with ~110 fresh events a second. From then on every honest ephemeral frame (a player's NWC
// pay_invoice for a zap, the wallet's answer, a NIP-46 sign request) is answered 'rate-limited: too many ephemeral events lately'.
// Safe behaviour: an ephemeral event is not held longer than the window the cap was sized for - one dated beyond the window ahead
// is refused (or held from its arrival), so the most a stranger can pass inside a hold span at the relay's full verify rate stays
// under EPHEMERAL_KEPT.
import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { schnorr } from '@noble/curves/secp256k1.js';
import { startRelay, eventId, EPHEMERAL_WINDOW_S, EPHEMERAL_KEPT, VERIFY_PER_S, VERIFY_STANDING_PER_S, VERIFY_CLEAN_PER_S, EPHEMERAL_FUTURE_S } from '../src/nostr-relay.js';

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
const okOf = (x, id) => x.inbox.find((m) => m[0] === 'OK' && m[1] === id);
const stranger = keyOf(71), wallet = keyOf(72);

test('wf20 c0-outsider-nostr-1: a stranger\'s ephemeral event dated ~890 s ahead is passed on and its id held ~1190 s, so the verify budget fills EPHEMERAL_KEPT', async () => {
  let clockMs = Date.now();
  const r = await startRelay({ port: 0, now: () => clockMs });   // default limits; the relay's own clock injected
  try {
    const w = await open(r.port);   // a wallet service listening for its requests
    w.send(['REQ', 'svc', { kinds: [23194], '#p': [wallet.pk] }]);
    await until(() => w.inbox.some((m) => m[0] === 'EOSE'));
    const s = await open(r.port);
    const t0 = Math.floor(clockMs / 1000);
    const ahead = sign(stranger, { kind: 23194, created_at: t0 + 890, tags: [['p', wallet.pk]], content: 'junk-ahead' });
    s.send(['EVENT', ahead]);
    await until(() => okOf(s, ahead.id));
    const first = okOf(s, ahead.id);
    // kanban #4617: an honest client whose clock runs a little ahead is still served
    const skewed = sign(stranger, { kind: 23194, created_at: t0 + 30, tags: [['p', wallet.pk]], content: 'skewed' });
    s.send(['EVENT', skewed]);
    await until(() => okOf(s, skewed.id));
    const skewedOk = okOf(s, skewed.id);
    // how long its id stays held: re-send it ~1100 s later on the relay's clock (well past EPHEMERAL_WINDOW_S)
    clockMs += 1100 * 1000;
    const s2 = await open(r.port);
    s2.send(['EVENT', ahead]);
    await until(() => okOf(s2, ahead.id));
    const later = okOf(s2, ahead.id);
    const heldS = first && first[2] === true && later && /^duplicate:/.test(String(later[3])) ? (ahead.created_at + EPHEMERAL_WINDOW_S) - t0 : 0;
    const rate = VERIFY_PER_S + VERIFY_STANDING_PER_S + VERIFY_CLEAN_PER_S;
    console.log(`an ephemeral event dated +890 s was answered ${JSON.stringify(first && first.slice(2))}; 1100 s later a re-send was answered ${JSON.stringify(later && later.slice(2))}`);
    console.log(`so one id is held ~${heldS} s (the window is ${EPHEMERAL_WINDOW_S} s): at the shared budget alone ${VERIFY_PER_S}/s x ${heldS} s = ${VERIFY_PER_S * heldS} ids, at the full verify rate ${rate}/s = ${rate * heldS}; EPHEMERAL_KEPT = ${EPHEMERAL_KEPT}`);
    for (const x of [w, s, s2]) x.ws.terminate();
    assert.equal(skewedOk && skewedOk[2], true, `an ephemeral event dated 30 s ahead was refused: ${JSON.stringify(skewedOk)}`);
    assert.ok(rate * (EPHEMERAL_WINDOW_S + EPHEMERAL_FUTURE_S) < EPHEMERAL_KEPT, 'the whole verify budget fits EPHEMERAL_KEPT over the longest hold span');
    assert.ok(!(first && first[2] === true), `the relay passed on a stranger's ephemeral event dated ${890} s ahead (${JSON.stringify(first && first.slice(2))}) and still held its id ${1100} s later - past the ${EPHEMERAL_WINDOW_S} s window the cap was sized for`);
    assert.ok(VERIFY_PER_S * Math.max(heldS, EPHEMERAL_WINDOW_S) < EPHEMERAL_KEPT,
      `ids held ${heldS} s each: the shared verify budget alone passes ${VERIFY_PER_S * heldS} ephemeral ids inside one hold span, more than EPHEMERAL_KEPT (${EPHEMERAL_KEPT}) - a stranger fills the set and every honest NWC/NIP-46 frame is refused`);
  } finally { await r.close(); }
});

