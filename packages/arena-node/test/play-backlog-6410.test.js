// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A /play SOCKET HAS A BOUND ON WHAT WAITS FOR IT (kanban #6410): every answer was sock.send() whatever was queued, and 'nonce' is 5 bytes in,
// 135 out. A socket past PLAY_BACKLOG_BYTES is ended; a player who reads is served as before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { WebSocket, WebSocketServer } from 'ws';
import { boundPlaySends, PLAY_BACKLOG_BYTES, GHOST_BACKLOG_BYTES } from '../src/server.js';
import { GHOST_BYTES } from '../../arena-protocol/src/ghost.js';
import { GHOST_SUBSCRIPTIONS } from '../../arena-protocol/src/interest.js';
import { SIGNED_RECEIPT_BYTES } from '../../arena-protocol/src/receipt.js';
import { seat, open, ask, memory, wait } from './play-seat-fixture.js';

test('a22 n00-outsider-play-2: the unread answers of one /play socket are bounded', { timeout: 100000 }, async () => {
  const s = await seat();
  const ws = await open(s.node.port);
  ws.on('error', () => {});
  try {
    const before = await memory();
    ws._socket.pause();                                       // a stranger that never reads
    const N = 120000;
    for (let i = 0; i < N && ws.readyState === 1; i++) { ws.send('nonce'); if (i % 2000 === 1999) await wait(0); }
    const queued = () => [...s.node.wss.clients].reduce((n, c) => n + c.bufferedAmount, 0);
    let last = -1; for (let i = 0; i < 100 && (ws.bufferedAmount > 0 || queued() !== last); i++) { last = queued(); await wait(200); }
    const after = await memory();
    const facts = { frames: N, sentBytes: N * 11, queuedBytes: queued(), heapGrowthMiB: +((after.heap - before.heap) / 1048576).toFixed(1), buffersGrowthMiB: +((after.buffers - before.buffers) / 1048576).toFixed(1), serverSockets: s.node.wss.clients.size };
    console.log('  FACTS:', JSON.stringify(facts));
    assert.ok(facts.queuedBytes <= 1048576, `${N} 'nonce' frames (${facts.sentBytes} bytes on the wire) from one socket that reads nothing left ${facts.queuedBytes} bytes of answers queued in the seat, its heap ${facts.heapGrowthMiB} MiB larger, the socket still served`);
  } finally { ws.terminate(); await s.node.close(); }
});

// WHAT MUST STAY: a player on a slow link keeps his socket. The most a seat has queued for a player who reads NOTHING for a whole Next Block run:
// pictures up to GHOST_BACKLOG_BYTES (shed past it) and one more set, and an answer to each of at most 10 frames a second for 82 s.
const HONEST_MOST = GHOST_BACKLOG_BYTES + GHOST_SUBSCRIPTIONS * (GHOST_BYTES + 4) + 10 * 82 * (SIGNED_RECEIPT_BYTES + 4);

test('the bound is at least four times what a seat ever has queued for an honest Next Block player', () => {
  console.log('  FACTS:', JSON.stringify({ honestMost: HONEST_MOST, bound: PLAY_BACKLOG_BYTES }));
  assert.ok(PLAY_BACKLOG_BYTES >= 4 * HONEST_MOST, `${PLAY_BACKLOG_BYTES} against ${HONEST_MOST}`);
});

const pair = async (most) => {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await once(wss, 'listening');
  const server = once(wss, 'connection');
  const client = new WebSocket(`ws://127.0.0.1:${wss.address().port}`);
  client.on('error', () => {});
  await once(client, 'open');
  const [sock] = await server;
  if (most !== undefined) boundPlaySends(sock, most); else boundPlaySends(sock);
  return { sock, client, close: () => { client.terminate(); wss.close(); } };
};

test('a player who reads nothing for a whole run and then reads again has every byte, and his socket', { timeout: 60000 }, async () => {
  const p = await pair();
  try {
    let got = 0; p.client.on('message', (d) => { got += d.length; });
    p.client._socket.pause();
    const chunk = Buffer.alloc(1000, 7);
    for (let sent = 0; sent < HONEST_MOST; sent += chunk.length) p.sock.send(chunk);
    assert.equal(p.sock.readyState, p.sock.OPEN);
    p.client._socket.resume();
    for (let i = 0; i < 200 && got < HONEST_MOST; i++) await wait(50);
    assert.ok(got >= HONEST_MOST, `${got} of ${HONEST_MOST} bytes arrived`);
    assert.equal(p.sock.readyState, p.sock.OPEN);
  } finally { p.close(); }
});

test('pings from a socket that reads nothing count too: the pongs queued for it end it', { timeout: 60000 }, async () => {
  const p = await pair(65536);
  try {
    p.client._socket.pause();
    const ping = Buffer.alloc(125, 1);
    for (let i = 0; i < 200000 && p.sock.readyState === p.sock.OPEN; i++) { p.client.ping(ping); if (i % 1000 === 999) await wait(0); }
    for (let i = 0; i < 100 && p.sock.readyState === p.sock.OPEN; i++) await wait(50);
    assert.notEqual(p.sock.readyState, p.sock.OPEN, 'the seat still holds the socket');
    assert.ok(p.sock.bufferedAmount < 1048576);
  } finally { p.close(); }
});
