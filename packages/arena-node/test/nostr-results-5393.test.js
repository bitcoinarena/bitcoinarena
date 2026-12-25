// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5393 (audit #1489 r41-nostr-1): A STRANGER'S GET /nostr-results QUEUES THE WHOLE ARCHIVE AHEAD OF EVERY NEW ROUND'S RESULT.
// The book publishes "yesterday's rounds, not the whole archive" (lookbackMs, a day) at most perMinute (30) events a minute, oldest
// made_ms first. But the public door GET /nostr-results?round=<id> (server.js -> nostr.eventFor) builds and KEEPS an event for ANY round
// whose settlement this seat holds ACCEPTED, however old - and a kept row with published_ms NULL is what the publisher's `due` query sends.
// A stranger who asks the door for every settled round id (public on the explorer) puts the whole archive in the queue, made before every
// round that settles afterwards: each new round's signed result then waits N / 30 minutes (3,000 archived rounds: 100 minutes).
// SAFE: a round that settles now has its result published on the next tick, whatever old rounds a stranger asked the door for.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { WebSocketServer } from 'ws';
import { nostrResults } from '../src/nostr-results.js';

const SECRET = new Uint8Array(32).fill(7);
const h = (c) => c.repeat(64);
const ridOf = (i) => i.toString(16).padStart(8, '0').repeat(8);

async function fakeRelay() {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise((r) => wss.on('listening', r));
  const f = { got: [], url: `ws://127.0.0.1:${wss.address().port}`, close: () => new Promise((r) => { for (const c of wss.clients) c.terminate(); wss.close(r); }) };
  wss.on('connection', (ws) => ws.on('message', (raw) => {
    const m = JSON.parse(String(raw));
    if (m[0] !== 'EVENT') return;
    f.got.push(m[1]);
    ws.send(JSON.stringify(['OK', m[1].id, true, '']));
  }));
  return f;
}

test('#5393: old settled rounds asked at the public door do not delay a newly settled round\'s published result', async () => {
  const DAY = 86400000;
  let now = 1765000000000;
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE lock_settlements (round_id BLOB PRIMARY KEY, txid TEXT, message BLOB, signature BLOB, state TEXT, why TEXT, made_ms INTEGER);
    CREATE TABLE fed_lock_settlements (round_id BLOB, federation_id TEXT, txid TEXT, message BLOB, signature BLOB, state TEXT, why TEXT, made_ms INTEGER, PRIMARY KEY (round_id, federation_id));`);
  const put = db.prepare('INSERT INTO lock_settlements VALUES (?, ?, ?, ?, ?, ?, ?)');
  // the archive: 300 rounds settled a month ago (outside the book's one-day lookback - never published by the book itself)
  const archive = [];
  for (let i = 1; i <= 300; i++) { const rid = ridOf(i); archive.push(rid); put.run(Buffer.from(rid, 'hex'), h('9'), Buffer.alloc(1), Buffer.alloc(64), 'ACCEPTED', '', now - 30 * DAY + i); }
  const relay = await fakeRelay();
  const resultOf = (rid) => ({ ok: true, result: { game: { name: 'rock-paper-scissors', id: h('a') }, round: rid, federation: h('f'),
    stakeMsat: '1000', finalMs: now - 1000, settlement: [{ federation: h('f'), txid: h('9') }], outcome: null, entries: [] } });
  const book = nostrResults({ db, secret: SECRET, resultOf, relays: [relay.url], perMinute: 30, now: () => now, log: () => {}, timeoutMs: 3000 });
  try {
    // the stranger: GET /nostr-results?round=<id> for every archived round (the door is nostr.eventFor, no sign-in)
    for (const rid of archive) assert.equal(book.eventFor(rid).ok, true);
    // a minute later an honest round settles here
    now += 60000;
    const honest = ridOf(100000);
    put.run(Buffer.from(honest, 'hex'), h('9'), Buffer.alloc(1), Buffer.alloc(64), 'ACCEPTED', '', now - 10);
    now += 1000;
    await book.tick();
    const row = book.row(honest);
    assert.ok(row, 'the newly settled round has its result built');
    const sentIds = new Set(relay.got.map((e) => e.id));
    const archivedSent = relay.got.length - (sentIds.has(row.event.id) ? 1 : 0);
    assert.ok(sentIds.has(row.event.id) && row.publishedMs !== null,
      `the newly settled round's result was not published on the next tick: the tick sent ${archivedSent} archived results a stranger had queued at the public door instead ` +
      `(${archive.length} queued ahead of it at 30 a minute = ${Math.ceil(archive.length / 30)} minutes of delay; the archive is outside the book's own one-day lookback)`);
  } finally { book.stop(); await relay.close(); }
});
