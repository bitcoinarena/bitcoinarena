// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489-n90-fixbypass-settle-1 (bypass of #1494 "any HTTP peer spends the seats' nonce pairs" and of the arbiter memory fixes #1592 / #1724 /
// #1953): the arbitration set's POST /musig/nonce draws 7 secret nonce pairs per call and keeps them in a Map keyed by a caller-chosen session id,
// for ANY node key no proof accuses (tools/arbiter.mjs `allow`: a made-up key is never accused). Nothing binds a session to who opened it, nothing
// caps the Map and nothing ever expires a session but a partial. So a stranger (no bond, no seat) opens sessions without end with tiny bodies,
// each pinning the set's nonce pairs and its key aggregation in the arbiter's memory - and can squat a coordinator's session id beforehand.
//
// SAFE BEHAVIOUR: what one stranger opens at the arbiter's nonce door is bounded (refused past a cap, or the oldest dropped).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { arbitrationMembers, serveArbiter } from '../src/arbiter.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { randomBytes } from 'node:crypto';

const set = arbitrationMembers('regtest');
// the production policy of tools/arbiter.mjs: a release only for a node no handled or open proof accuses (none here)
const open = new Set(); const handled = {};
const allow = ({ nodeKey }) => (open.has(toHex(nodeKey)) || Object.values(handled).some((v) => v.node === toHex(nodeKey))
  ? { ok: false, why: 'a slash proof against this node is open or was posted' } : { ok: true });

const N = 1500;

test('wf1489-n90-fixbypass-settle-1: a stranger\'s /musig/nonce sessions pile up in the arbiter without bound', async () => {
  const arb = await serveArbiter({ set, allow });
  const base = `http://127.0.0.1:${arb.port}`;
  const post = async (path, body) => { const r = await fetch(`${base}${path}`, { method: 'POST', body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
  try {
    // made-up node key: the stranger's own random key, bonded nowhere
    const nodeKey = toHex(schnorr.getPublicKey(randomBytes(32)));
    const tweak = toHex(randomBytes(32)), msg = toHex(randomBytes(32));
    global.gc && global.gc();
    const heapBefore = process.memoryUsage().heapUsed;
    let opened = 0, refused = 0, bodyBytes = 0;
    const t0 = Date.now();
    for (let i = 0; i < N; i++) {
      const body = { sessionId: `s${i}`, nodeKey, tweak, msg };
      bodyBytes += JSON.stringify(body).length;
      const r = await post('/musig/nonce', body);
      if (r.status === 200 && r.body.ok) opened++; else refused++;
    }
    const ms = Date.now() - t0;
    global.gc && global.gc();
    const heapGrowthMB = Math.round((process.memoryUsage().heapUsed - heapBefore) / 1e5) / 10;
    // is the first one still held? A partial with garbage aggnonce: 'no such session' if it was dropped, else it is consumed
    const first = await post('/musig/partial', { sessionId: 's0', aggnonce: '00' });
    // A COORDINATOR'S SESSION ID SQUATTED (the regtest tool's 'release-1'): the stranger opens it first, the real open is refused
    await post('/musig/nonce', { sessionId: 'release-1', nodeKey, tweak, msg });
    const realNode = toHex(schnorr.getPublicKey(randomBytes(32)));
    const real = await post('/musig/nonce', { sessionId: 'release-1', nodeKey: realNode, tweak, msg });
    console.log('  FACTS (n90-fixbypass-settle-1):', JSON.stringify({ asked: N, opened, refused, ms, bodyBytes, heapGrowthMB,
      firstStillHeld: first.body.why !== 'no such session', firstPartial: first.body.why, squattedRealOpen: real.status, squattedWhy: real.body.why }));
    assert.ok(opened < N || first.body.why === 'no such session',
      `one stranger opened ${opened} of ${N} MuSig sessions for a made-up node key, each holding 7 secret nonce pairs; none was refused or dropped (heap +${heapGrowthMB} MB)`);
  } finally { await arb.close(); }
});
