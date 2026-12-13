// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4652 (wf20 c0-outsider-nostr-2): GAP IN #4135 ("no replay after a restart") - the ids of the ephemeral events passed on live in memory only,
// so a copy of a player's NWC request (or NIP-46 sign request) taken in the minutes before a relay restart is passed on again after it.
//
// #4135 made an ephemeral event older than EPHEMERAL_WINDOW_S (300 s) refused and claimed: "a restart forgets nothing a copy could still
// use". But passedEphemeral is a Map in the relay process: a restart (a deploy, a crash, the node's update) empties it, and every
// ephemeral event passed on in the last 300 s before the restart is still inside the age window. A stranger subscribed to the public
// {kinds:[23194]} filter keeps the copies and re-sends them right after the relay is back: the wallet service receives each NWC request a
// second time as a new one (pay_keysend has no invoice to dedupe - the wallet pays twice), a remote signer signs each NIP-46 request again.
// Safe behaviour: a copy of an ephemeral event the relay already passed on is not passed on again, across a restart too (the ids of the
// window kept with the store on disk, or the window counted from the relay's start).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { schnorr } from '@noble/curves/secp256k1.js';
import { startRelay, eventId } from '../src/nostr-relay.js';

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
const player = keyOf(81), wallet = keyOf(82);

test('wf20 c0-outsider-nostr-2: a copy of an NWC request passed on a minute before a relay restart is passed on to the wallet again after it', async () => {
  const dbPath = join(mkdtempSync(join(tmpdir(), 'wf20-c0-2-')), 'relay.db');   // the same store on disk across the restart, as a node runs it
  const t0 = Date.now();
  const req = sign(player, { kind: 23194, created_at: Math.floor(t0 / 1000), tags: [['p', wallet.pk]], content: 'ciphertext-of-pay_keysend?iv=AAAAAAAAAAAAAAAAAAAAAA==' });
  let first = 0, copy = null;
  const r1 = await startRelay({ port: 0, dbPath, now: () => t0 });
  try {
    const w = await open(r1.port); w.send(['REQ', 'svc', { kinds: [23194], '#p': [wallet.pk] }]); await until(() => w.inbox.some((m) => m[0] === 'EOSE'));
    const spy = await open(r1.port); spy.send(['REQ', 'spy', { kinds: [23194] }]); await until(() => spy.inbox.some((m) => m[0] === 'EOSE'));
    const p = await open(r1.port); p.send(['EVENT', req]);
    await until(() => w.inbox.some((m) => m[0] === 'EVENT') && spy.inbox.some((m) => m[0] === 'EVENT'));
    first = w.inbox.filter((m) => m[0] === 'EVENT' && m[2].id === req.id).length;
    copy = spy.inbox.find((m) => m[0] === 'EVENT' && m[2].id === req.id)[2];
    // as #4135 holds while the relay runs: the copy is a duplicate
    spy.send(['EVENT', copy]); await until(() => spy.inbox.some((m) => m[0] === 'OK'));
    console.log(`before the restart the copy was answered ${JSON.stringify(spy.inbox.find((m) => m[0] === 'OK').slice(2))}`);
    for (const x of [w, spy, p]) x.ws.terminate();
  } finally { await r1.close(); }
  // the relay restarts a minute later (a deploy); the stranger re-sends the copy at once
  const r2 = await startRelay({ port: 0, dbPath, now: () => t0 + 60000 });
  try {
    const w = await open(r2.port); w.send(['REQ', 'svc', { kinds: [23194], '#p': [wallet.pk] }]); await until(() => w.inbox.some((m) => m[0] === 'EOSE'));
    const s = await open(r2.port); s.send(['EVENT', copy]);
    await until(() => s.inbox.some((m) => m[0] === 'OK'));
    await sleep(200);
    const again = w.inbox.filter((m) => m[0] === 'EVENT' && m[2].id === req.id).length;
    console.log(`after the restart the 60 s old copy was answered ${JSON.stringify(s.inbox.find((m) => m[0] === 'OK').slice(2))}; the wallet service received the one pay_keysend ${first + again} times`);
    w.ws.terminate(); s.ws.terminate();
    assert.equal(first + again, 1, `one signed NWC pay_keysend reached the wallet service ${first + again} times: passedEphemeral is memory only and the copy is inside the ${300} s window after the restart`);
  } finally { await r2.close(); }
});
