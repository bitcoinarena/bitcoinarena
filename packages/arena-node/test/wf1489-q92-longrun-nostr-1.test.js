// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q92 longrun-nostr-1: THE #3592 FIX DOES NOT HOLD ON A LONG-RUNNING RELAY. keep_sigs (the seats' (id, sig) pairs verified good, so a
// re-sent copy of a seat event the relay no longer keeps is not BIP-340-checked from the keep reserve again) keeps only the newest
// KEEP_SIGS_KEPT = 65,536 rows, shared by EVERY keep key (all seats' node keys). Each seat signs one 30762 per round plus badge awards and
// definitions, so after enough rounds (days to weeks of uptime) the pairs of the seats' oldest events are trimmed - and those events were
// rolled out of the store long before (500 per author). From then on #3592 is back: a stranger re-sends archived seat events (public: GET
// /nostr-results, any relay), each costs a keep-reserve token (good signature: never given back), is then refused 'older', and the seat's
// next round result is 'rate-limited'. The replay re-inserts the pair at the newest rowid and trims another, so with > 65,536 archived
// seat events the stranger rotates the table for good (the code's comment: "no stranger can fill or rotate it").
// Here: the real KEEP_SIGS_KEPT; the 65,536 other seat pairs of weeks of uptime are written straight into keep_sigs (the table holds only
// id and sig); the shared bucket held empty (#3145 flood), the keep reserve 3 tokens, no refill - as in audit-nostr-a7-2-1.
// SAFE: a seat event this relay once verified good is never checked from the keep reserve again, however long the relay has run.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import WebSocket from 'ws';
import { schnorr } from '@noble/curves/secp256k1.js';
import { startRelay, eventId, KEEP_SIGS_KEPT } from '../src/nostr-relay.js';

const hex = (b) => Buffer.from(b).toString('hex');
const keyOf = (n) => { const sk = new Uint8Array(32).fill(n); return { sk, pk: hex(schnorr.getPublicKey(sk)) }; };
const sign = (k, fields, at) => {
  const e = { pubkey: k.pk, created_at: at, tags: [], content: '', ...fields };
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

const seat = keyOf(5);

test('q92 longrun-nostr-1: after KEEP_SIGS_KEPT seat events, re-sent old seat results drain the keep reserve again (#3592 does not hold)', async () => {
  const dbPath = join(mkdtempSync(join(tmpdir(), 'wf1489-q92-longrun-nostr-1-')), 'relay.db');
  const now = Math.floor(Date.now() / 1000);
  // the seat's first round results (in production: its first weeks); the author quota (2 here, 500 live) rolls the older ones out
  const results = Array.from({ length: 6 }, (_, i) => sign(seat, { kind: 30762, tags: [['d', `arena:result:r${i}`]], content: `{"round":"r${i}"}` }, now - 900000 + i));
  {
    const r = await startRelay({ port: 0, dbPath, keep: [seat.pk], limits: { authorEvents: 2 } });
    const s = await open(r.port);
    for (const e of results) { s.send(['EVENT', e]); await until(() => answers(s, e.id).length); }
    s.ws.terminate();
    await r.close();
  }
  // the weeks after: the seats (all keep keys share the table) sign KEEP_SIGS_KEPT more events, each pair kept in keep_sigs
  {
    const db = new DatabaseSync(dbPath);
    const ins = db.prepare('INSERT OR IGNORE INTO keep_sigs (id, sig) VALUES (?, ?)');
    db.exec('BEGIN');
    for (let i = 0; i < KEEP_SIGS_KEPT; i++) ins.run(hex(randomBytes(32)), hex(randomBytes(64)));
    db.exec('COMMIT');
    const n = db.prepare('SELECT COUNT(*) AS n FROM keep_sigs').get().n;
    db.close();
    console.log(`  keep_sigs rows before the restart: ${n} (KEEP_SIGS_KEPT ${KEEP_SIGS_KEPT})`);
  }
  // the relay as it runs now: shared bucket held empty by a flood (#3145), the keep reserve 3 tokens, no refill
  const r = await startRelay({ port: 0, dbPath, keep: [seat.pk],
    limits: { authorEvents: 2, verifyBurst: 0, verifyPerS: 0, verifyStandingBurst: 3, verifyStandingPerS: 0, verifyCleanBurst: 3, verifyCleanPerS: 0 } });
  try {
    const seatSock = await open(r.port);
    // the seat's round result of today: kept (one keep token); its pair goes in, the oldest pairs are trimmed
    const today = sign(seat, { kind: 30762, tags: [['d', 'arena:result:t1']], content: '{"round":"t1"}' }, now);
    seatSock.send(['EVENT', today]);
    await until(() => answers(seatSock, today.id).length);
    assert.equal(answers(seatSock, today.id)[0][2], true, 'the seat\'s result of today is kept');
    // a stranger re-sends 2 of the seat's first (rolled-out, archived) results
    const a = await open(r.port);
    const replays = results.slice(0, 2);
    for (const e of replays) a.send(['EVENT', e]);
    await until(() => replays.every((e) => answers(a, e.id).length));
    console.log('  replayed old seat results:', replays.map((e) => { const m = answers(a, e.id)[0]; return m ? `${m[2]} ${m[3]}` : 'no answer'; }).join(' | '));
    // the seat's next round result
    const next = sign(seat, { kind: 30762, tags: [['d', 'arena:result:t2']], content: '{"round":"t2"}' }, now + 1);
    seatSock.send(['EVENT', next]);
    await until(() => answers(seatSock, next.id).length);
    const ans = answers(seatSock, next.id)[0];
    console.log(`  FACTS: seat's next round result: ${ans ? (ans[2] ? 'kept' : `refused: ${ans[3]}`) : 'no answer'}`);
    seatSock.ws.terminate(); a.ws.terminate();
    assert.ok(ans && ans[2] === true, `the seat's signed round result was refused after a stranger re-sent 2 of its old results whose pairs keep_sigs trimmed: ${ans && ans[3]}`);
  } finally { await r.close(); }
});
