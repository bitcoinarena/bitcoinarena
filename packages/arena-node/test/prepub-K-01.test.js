// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// NO OWNER KEY WHERE GAMES RUN (kanban #4858, pre-release audit K-01): /play/<round> runs a game developer's client top-level at the node's
// public origin. The owner page keeps the owner seed or nsec in that origin's localStorage, so a hostile or compromised game could read it
// and sign owner actions. The owner page is not served at the node's public address (the hosting origin), nor through a proxy in front of
// it; it is served on the node's own machine as before. A game's icon (an SVG a developer ships) runs nothing at the node's origin.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { HOSTED, NEXTBLOCK_GAME_ID } from './plugins/hosted.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';

// a GET with the headers a browser behind a tunnel brings (Host among them, which fetch does not let a caller set)
const get = (port, path, headers = {}) => new Promise((done, fail) => {
  const r = request({ host: '127.0.0.1', port, path, headers }, (res) => { let b = ''; res.setEncoding('utf8'); res.on('data', (c) => { b += c; }); res.on('end', () => done({ status: res.statusCode, headers: res.headers, body: b })); });
  r.on('error', fail); r.end();
});
const memory = () => { const m = { owner: null, code: null }; return { read: () => m.owner, write: (o) => { m.owner = o; }, writeCode: (c) => { m.code = c; } }; };

test('#4858 the owner page is refused at the public address where games run, served on the node\'s own machine', async () => {
  const node = await serve(openStore(), { plugins: HOSTED, port: 0, owner: { store: memory() }, publicEndpoint: 'https://quiet-river-4821.trycloudflare.com' });
  try {
    // asked at the hosting origin (the Host a tunnel forwards): refused, with no owner code in the answer
    const pub = await get(node.port, '/Dashboard/owner', { host: 'quiet-river-4821.trycloudflare.com' });
    assert.equal(pub.status, 403);
    assert.doesNotMatch(pub.body, /localStorage|Node Owner<\/title>/);
    assert.equal((await get(node.port, '/dashboard/owner', { host: 'Quiet-River-4821.trycloudflare.com:443' })).status, 403, 'the host in any case, with its default port');
    // through a proxy (forwarding headers) while the node has a public address: refused too
    assert.equal((await get(node.port, '/Dashboard/owner', { 'cf-connecting-ip': '203.0.113.7' })).status, 403);
    assert.equal((await get(node.port, '/Dashboard/owner', { 'x-forwarded-for': '203.0.113.7' })).status, 403);
    // on the node's own machine: the page, with headers that keep it unframed and unsniffed
    const local = await get(node.port, '/Dashboard/owner');
    assert.equal(local.status, 200);
    assert.match(local.body, /Node Owner/);
    assert.equal(local.headers['x-content-type-options'], 'nosniff');
    assert.match(String(local.headers['content-security-policy']), /frame-ancestors 'none'/);
  } finally { await node.close(); }
});

test('#4858 a node without a public address serves its owner page as before', async () => {
  const node = await serve(openStore(), { plugins: HOSTED, port: 0, owner: { store: memory() } });
  try {
    assert.equal((await fetch(`http://127.0.0.1:${node.port}/Dashboard/owner`)).status, 200);
  } finally { await node.close(); }
});

test('#4858 a game icon runs nothing at the node\'s origin', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'prepub-k01-'));
  const icon = join(dir, 'icon.svg');
  writeFileSync(icon, '<svg xmlns="http://www.w3.org/2000/svg"><script>localStorage.getItem("x")</script></svg>');
  const node = await serve(openStore(), { plugins: [{ ...NEXTBLOCK, icon }], port: 0 });
  try {
    const r = await fetch(`http://127.0.0.1:${node.port}/game-icon?game=${toHex(NEXTBLOCK_GAME_ID)}`);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'image/svg+xml');
    assert.match(String(r.headers.get('content-security-policy')), /default-src 'none'.*sandbox/);
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  } finally { await node.close(); }
});
