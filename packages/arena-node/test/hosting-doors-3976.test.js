// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// GET /hosting/ready AND GET /hosting/probe (kanban #3976, #3925 step 2, spec §25B.3, §25B.6) on a real seat: ready is signed for a protocol-40
// round the seat's roster draws it for and refused where /play refuses; the probe sends exactly the seeded bytes, fast, and is held to its limits.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { roundId } from '../../arena-protocol/src/contracts.js';
import { ROCK_PAPER_SCISSORS } from '../../rock-paper-scissors/plugin/rock-paper-scissors.js';
import { testHeadToHeadGame } from './plugins/sign.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { checkHostingReady, HOSTING_PROBE_BYTES, HOSTING_TTFB_MS, HOSTING_MIN_MBPS } from '../../arena-protocol/src/hosting.js';
import { probeBytes, probeChunk, PROBE_CHUNK, PROBE_PER_ASKER } from '../src/hosting-doors.js';
import { bondedChainSlot, bondedChainFor } from './lock-fixture.js';
import { contractFor, opts } from './window-fixture.js';
import { HOSTED } from './plugins/hosted.js';

const sha = (b) => createHash('sha256').update(b).digest('hex');
const verify = (sig, m, k) => schnorr.verify(sig, m, k);
const SEED = '5e'.repeat(32);

// computed apart from the code (Python hashlib.shake_256 per 64 KiB chunk) and kept
const PROBE_VECTORS = { chunk0head: 'ec9f2508b2d2b6505cae433d7e211efa', chunk1head: '062757907839c8ab6152f58ee4b0fa52',
  sha100k: 'b62a6b69b89517b5a20ef678f4122df166da25526bd6feac0df21ec278e1dc4e', sha16m: '3693071620d273fbf5352a3231851e91353cb107d7d5a48feaba696a3306050a' };

test('#3976 probe bytes vectors: chunk j = SHAKE256(tag || seed || u64 j), cut to n', () => {
  const seed = fromHex(SEED);
  const all = probeBytes(seed, HOSTING_PROBE_BYTES);
  const got = { chunk0head: probeChunk(seed, 0).subarray(0, 16).toString('hex'), chunk1head: probeChunk(seed, 1).subarray(0, 16).toString('hex'),
    sha100k: sha(probeBytes(seed, 100000)), sha16m: sha(all) };
  assert.deepEqual(got, PROBE_VECTORS);
  assert.equal(PROBE_CHUNK, 65536);
  assert.deepEqual(probeBytes(seed, 100000), all.subarray(0, 100000), 'a shorter answer is a prefix of the longer one');
  assert.notDeepEqual(probeBytes(fromHex('5f'.repeat(32)), 64), all.subarray(0, 64), 'another seed, other bytes');
});

async function seatWithRound(protocolVersion = 40, { sits = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'hosting-3976-'));
  const client = Buffer.from('<!doctype html><title>hosted 3976</title><script>1</script>');
  writeFileSync(join(dir, 'client.html'), client);
  const [, core] = [...ROCK_PAPER_SCISSORS.cores][0];
  const g = testHeadToHeadGame({ name: 'hosting-3976', core, clients: [fromHex(sha(client))], revealWindowMs: 3600000n });
  const reg = { ...g, clientUrls: [pathToFileURL(join(dir, 'client.html')).href] };
  const slot = bondedChainSlot();
  const d = await serve(openStore(':memory:'), { plugins: [...HOSTED, reg], port: 0, ...opts, stakeLocks: slot.port, chainFor: slot.chainFor, randomnessFor: slot.randomnessFor });
  const other = new Uint8Array(32).fill(0x44), otherPk = schnorr.getPublicKey(other);
  const third = new Uint8Array(32).fill(0x45), thirdPk = schnorr.getPublicKey(third);
  const nodes = sits ? [d.round.pubkey, otherPk] : [otherPk, thirdPk];
  const signers = sits ? [d.round.identity.secret, other] : [other, third];
  const drafted = { ...contractFor(nodes, 1000n, [`http://127.0.0.1:${d.port}`]), gameId: g.gameId, protocolVersion,
    simCoreHash: fromHex(core.hash), configHash: fromHex([...core.configs.keys()][0]), minScore: 2 };
  const versions = Array.from({ length: 40 }, (_, i) => i + 1);
  const c = { ...drafted, censusRoot: bondedChainFor(drafted.nodes, drafted, slot, { endpoints: [`ws://127.0.0.1:${d.port}`, 'https://other-node.example'],
    hostedGames: [g.gameId], protocolVersions: versions, signers }).censusRoot };
  const rid = roundId(c);
  d.round.open(c);
  return { d, rid, client, game: toHex(g.gameId), base: `http://127.0.0.1:${d.port}` };
}

test('#3976 GET /hosting/ready: signed for a round the seat sits on, with the client /play serves', async () => {
  const { d, rid, client, game, base } = await seatWithRound(40);
  try {
    const nonce = randomBytes(32).toString('hex');
    const t0 = performance.now();
    const r = await fetch(`${base}/hosting/ready?round=${toHex(rid)}&nonce=${nonce}`);
    const ms = performance.now() - t0;
    const a = await r.json();
    assert.equal(r.status, 200, JSON.stringify(a));
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.ok(ms < HOSTING_TTFB_MS, `answered in ${ms.toFixed(0)} ms`);
    assert.deepEqual(checkHostingReady(a, { round: toHex(rid), nonce, node: toHex(d.round.pubkey), client: sha(client), verify }), { ok: true, why: null });
    assert.equal(a.game, game);
    const play = await fetch(`${base}/play/${toHex(rid)}`);
    assert.equal(play.headers.get('x-arena-client'), a.client, 'ready names the client /play serves');
    await play.arrayBuffer();
    console.log(`ready in ${ms.toFixed(1)} ms, client ${a.client.slice(0, 16)}`);
    // what it refuses
    const ask = async (q) => { const x = await fetch(`${base}/hosting/ready?${q}`); return [x.status, (await x.json()).why]; };
    assert.equal((await ask(`round=${toHex(rid)}&nonce=ab`))[0], 400);
    assert.equal((await ask(`nonce=${nonce}`))[0], 400);
    assert.deepEqual((await ask(`round=${'00'.repeat(32)}&nonce=${nonce}`)), [404, 'this node holds no such round']);
  } finally { await d.close(); }
});

test('#3976 GET /hosting/ready refuses where /play refuses: a round below 40, a round the seat does not sit on', async () => {
  for (const [v, sits, status, why] of [[38, true, 409, /played in the frontend/], [40, false, 404, /does not sit on that round/]]) {
    const { d, rid, base } = await seatWithRound(v, { sits });
    try {
      const r = await fetch(`${base}/hosting/ready?round=${toHex(rid)}&nonce=${'01'.repeat(32)}`);
      const b = await r.json();
      assert.equal(r.status, status, JSON.stringify(b));
      assert.match(b.why, why);
      assert.equal((await fetch(`${base}/play/${toHex(rid)}`)).status, status, '/play the same');
    } finally { await d.close(); }
  }
});

test('#3976 GET /hosting/probe: exactly the seeded bytes, above the floor on this line, and held to its limits', async () => {
  const { d, base } = await seatWithRound(40);
  try {
    const t0 = performance.now();
    const r = await fetch(`${base}/hosting/probe?seed=${SEED}&n=${HOSTING_PROBE_BYTES}`);
    const body = Buffer.from(await r.arrayBuffer());
    const s = (performance.now() - t0) / 1000;
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-length'), String(HOSTING_PROBE_BYTES));
    assert.equal(r.headers.get('cache-control'), 'no-store, no-transform');
    assert.ok(body.equals(probeBytes(fromHex(SEED), HOSTING_PROBE_BYTES)), 'the seeded bytes');
    const mbps = (body.length * 8) / s / 1e6;
    console.log(`16 MiB in ${s.toFixed(2)} s: ${mbps.toFixed(0)} Mbit/s over loopback`);
    assert.ok(mbps > HOSTING_MIN_MBPS);
    const odd = Buffer.from(await (await fetch(`${base}/hosting/probe?seed=${SEED}&n=70001`)).arrayBuffer());
    assert.ok(odd.equals(probeBytes(fromHex(SEED), 70001)), 'n that is no multiple of the chunk');
    for (const q of [`seed=${SEED}&n=0`, `seed=${SEED}&n=${HOSTING_PROBE_BYTES + 1}`, `seed=${SEED}&n=1e3`, 'seed=ab&n=10', `n=10`]) {
      const x = await fetch(`${base}/hosting/probe?${q}`); await x.arrayBuffer();
      assert.equal(x.status, 400, q);
    }
    // two asks have been answered (16 MiB, 70001): the rest of PROBE_PER_ASKER, then 429 with nothing sent
    for (let i = 2; i < PROBE_PER_ASKER; i++) { const x = await fetch(`${base}/hosting/probe?seed=${SEED}&n=10`); await x.arrayBuffer(); assert.equal(x.status, 200); }
    const over = await fetch(`${base}/hosting/probe?seed=${SEED}&n=10`);
    const ob = await over.json();
    assert.equal(over.status, 429, JSON.stringify(ob));
    assert.match(ob.why, /at most 4 in 10 min/);
  } finally { await d.close(); }
});

test('#3976 GET /hosting/probe: at most two at a time, a reader that goes away frees its place', async () => {
  const { d, base } = await seatWithRound(40);
  try {
    const slow = [];
    for (let i = 0; i < 2; i++) {
      const ac = new AbortController();
      const r = await fetch(`${base}/hosting/probe?seed=${SEED}&n=${HOSTING_PROBE_BYTES}`, { signal: ac.signal });
      assert.equal(r.status, 200);
      slow.push({ ac, r });   // headers read, the body left unread: the seat waits on backpressure
    }
    const third = await fetch(`${base}/hosting/probe?seed=${SEED}&n=10`);
    assert.equal(third.status, 503, await third.text());
    for (const { ac } of slow) ac.abort();
    let status = 0;
    for (let i = 0; i < 40 && status !== 200; i++) {
      await new Promise((ok) => setTimeout(ok, 50));
      const x = await fetch(`${base}/hosting/probe?seed=${SEED}&n=10`); await x.arrayBuffer(); status = x.status;
    }
    assert.equal(status, 200, 'the places came back once the readers left');
  } finally { await d.close(); }
});
