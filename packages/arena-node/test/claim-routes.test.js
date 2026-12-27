// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE CLAIM AND SEATING ROUTES OVER HTTP (§23A.9 / §23A.10): measured on the seats rolled to protocol 16, every one
// answered 400 "answer is not defined" - the guardians could never fetch each other's gateway or liquidity seatings. On a running
// seat: a claim file served 200 as it is, none 404 with why; a seating not signed 404 with why.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { joinedWithLock } from './lock-fixture.js';

test('on a running seat: /gateway-claim, /liquidity-claim, /liquidity-seating, /gateway-seating, /gateway-seats answer JSON', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'claims-'));
  const was = { g: process.env.ARENA_GATEWAY_CLAIM_FILE, l: process.env.ARENA_LIQUIDITY_CLAIM_FILE };
  const liq = { node: 'aa'.repeat(32), freeSats: '600000', channels: [] };
  writeFileSync(join(dir, 'liq.json'), JSON.stringify(liq));
  process.env.ARENA_LIQUIDITY_CLAIM_FILE = join(dir, 'liq.json'); delete process.env.ARENA_GATEWAY_CLAIM_FILE;
  const s = await joinedWithLock({});
  try {
    const base = `http://127.0.0.1:${s.d.port}`;
    const get = async (p) => { const r = await fetch(base + p); return [r.status, r.headers.get('content-type'), await r.json()]; };
    assert.deepEqual(await get('/liquidity-claim'), [200, 'application/json', liq], 'the provider\'s claim, as written');
    const [gs, , gb] = await get('/gateway-claim');
    assert.deepEqual([gs, gb.why], [404, 'this node stands for no gateway seat']);
    // its own owner page asks quietly (the 2026.1.9.11 install test: a 404 in the console at every load): none is a 200 null; a claim as before
    assert.deepEqual(await get('/gateway-claim?quiet=1'), [200, 'application/json', null]);
    assert.deepEqual(await get('/liquidity-claim?quiet=1'), [200, 'application/json', liq]);
    // a file caught half written: not "I am no provider"
    writeFileSync(join(dir, 'liq.json'), '{"node":'); const half = await get('/liquidity-claim'); assert.deepEqual([half[0], half[2].ok], [503, false]); writeFileSync(join(dir, 'liq.json'), JSON.stringify(liq));
    // the claims a guardian holds for an epoch's list (#6983): none on this seat, whatever is asked
    for (const e of ['1165', '', 'x', '-1']) assert.deepEqual(await get(`/liquidity-claim?held=${e}`), [200, 'application/json', { claims: [] }]);
    // the pages' icon (the 2026.1.9.11 install test: a missing favicon.ico at every load)
    const ico = await fetch(base + '/favicon.ico');
    assert.deepEqual([ico.status, ico.headers.get('content-type')], [200, 'image/x-icon']);
    assert.deepEqual([...new Uint8Array(await ico.arrayBuffer()).slice(0, 4)], [0, 0, 1, 0], 'an icon file');
    const [ls, , lb] = await get(`/liquidity-seating?federation=${'f0'.repeat(32)}&epoch=1090`);
    assert.deepEqual([ls, lb.ok], [404, false]); assert.match(lb.why, /signed no liquidity seating/);
    const [ss, , sb] = await get(`/gateway-seating?federation=${'f0'.repeat(32)}&epoch=1090`);
    assert.deepEqual([ss, sb.ok], [404, false]); assert.match(sb.why, /signed no seating/);
    const [ws, , wb] = await get('/gateway-seats');
    assert.equal(ws, 404); assert.match(wb.why, /runs no guardian/);
  } finally {
    for (const [k, v] of [['ARENA_GATEWAY_CLAIM_FILE', was.g], ['ARENA_LIQUIDITY_CLAIM_FILE', was.l]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    await s.d.close(); rmSync(dir, { recursive: true, force: true });
  }
});

// kanban #552: a seat that guards two federations (its own and its successor, guardian-next) stands for a gateway in each - one claim file per
// federation, ?federation= picks it; without the question the first, as before
test('/gateway-claim with several claim files: ?federation= answers that federation\'s claim, none for another; without it the first', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'claims2-'));
  const was = process.env.ARENA_GATEWAY_CLAIM_FILE;
  const a = { node: 'aa'.repeat(32), federationId: 'b1'.repeat(32), gatewayUrl: 'https://gw-b.example/' }, b = { ...a, federationId: '4d'.repeat(32) };
  writeFileSync(join(dir, 'a.json'), JSON.stringify(a)); writeFileSync(join(dir, 'b.json'), JSON.stringify(b));
  process.env.ARENA_GATEWAY_CLAIM_FILE = `${join(dir, 'a.json')}, ${join(dir, 'b.json')},${join(dir, 'missing.json')}`;
  const s = await joinedWithLock({});
  try {
    const get = async (p) => { const r = await fetch(`http://127.0.0.1:${s.d.port}${p}`); return [r.status, await r.json()]; };
    assert.deepEqual(await get('/gateway-claim'), [200, a]);
    assert.deepEqual(await get(`/gateway-claim?federation=${'4D'.repeat(32)}`), [200, b]);
    assert.deepEqual(await get(`/gateway-claim?federation=${'b1'.repeat(32)}`), [200, a]);
    const [st, no] = await get(`/gateway-claim?federation=${'33'.repeat(32)}`);
    assert.deepEqual([st, no.why], [404, 'this node stands for no gateway seat of that federation']);
  } finally {
    if (was === undefined) delete process.env.ARENA_GATEWAY_CLAIM_FILE; else process.env.ARENA_GATEWAY_CLAIM_FILE = was;
    await s.d.close(); rmSync(dir, { recursive: true, force: true });
  }
});

// THE HELD PROOF'S DOORS (§23A.3a, kanban #998): the lock kept beside a claim file is served with the claim, the claim's signature untouched; the two doors answer JSON on a running seat
test('/gateway-claim carries the held lock kept beside its file; /held-proof and /held-read answer JSON and refuse by name', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'claims3-'));
  const was = process.env.ARENA_GATEWAY_CLAIM_FILE;
  const fid = 'b1'.repeat(32), claim = { node: 'aa'.repeat(32), federationId: fid, gatewayUrl: 'https://gw-b.example/' }, held = { federationId: fid, epoch: 40, outpoint: 'cc'.repeat(32) + ':0', reads: [] };
  writeFileSync(join(dir, 'g.json'), JSON.stringify(claim)); writeFileSync(join(dir, 'g.json.held-lock.json'), JSON.stringify(held));
  process.env.ARENA_GATEWAY_CLAIM_FILE = join(dir, 'g.json');
  const s = await joinedWithLock({});
  try {
    const base = `http://127.0.0.1:${s.d.port}`;
    const got = await (await fetch(`${base}/gateway-claim?federation=${fid}`)).json();
    assert.deepEqual(got, { ...claim, heldLock: held });
    const bad = await fetch(`${base}/held-proof?federation=nope`);
    assert.equal(bad.status, 400); assert.match((await bad.json()).why, /hex id/);
    const unknown = await fetch(`${base}/held-proof?federation=${'ee'.repeat(32)}`);
    assert.equal(unknown.headers.get('content-type'), 'application/json'); assert.equal((await unknown.json()).ok, false);
    const post = (body) => fetch(`${base}/held-read`, { method: 'POST', body });
    const notJson = await post('{'); assert.equal(notJson.status, 400); assert.match((await notJson.json()).why, /is JSON/);
    const unsigned = await post(JSON.stringify({ federationId: fid })); assert.equal(unsigned.status, 400); assert.match((await unsigned.json()).why, /names a federation/);
  } finally {
    if (was === undefined) delete process.env.ARENA_GATEWAY_CLAIM_FILE; else process.env.ARENA_GATEWAY_CLAIM_FILE = was;
    await s.d.close(); rmSync(dir, { recursive: true, force: true });
  }
});
