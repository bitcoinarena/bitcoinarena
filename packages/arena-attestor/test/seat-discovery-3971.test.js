// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3971 (#3924 step 6, spec §25A.5): "An attestor daemon takes its seats and peers from the chain census of the rounds it attests,
// not from a list given at start". The start list is a hint; each round's seats are its drawn nodes by the census the daemon checked
// itself (src/seat-discovery.js); a round whose committee cannot be built goes where the 1.9 daemon sent it (#3921).
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateKeyPairSync, sign } from 'node:crypto';
import { seatDiscovery, pageCommitteeOf, endpointsOfCensus, allLocal, RETRY_MS } from '../src/seat-discovery.js';
import { attestorKey } from '../src/attestor.js';
import { encodeManifest, manifestBodyId, gameIdOf, RESULT_TYPE, PAYOUT_RULE, NO_PARENT } from '../../arena-protocol/src/manifest.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const key = (n) => toHex(b32(n));
const entry = (n, endpoint) => ({ pubkey: b32(n), advert: { endpoint } });

test('#3971 the seats of a round are its drawn nodes by the checked census; the census nodes join the start list, which stays first', async () => {
  const asked = [];
  let fail = true, t = 0;
  const d = seatDiscovery({ start: ['https://start.example/'], now: () => t, committeeOf: async (id, bytes, nodes) => {
    asked.push(nodes.slice());
    if (fail) return { ok: false, why: 'no two nodes agree on the chain' };
    return { ok: true, keys: [key(1), key(3)], entries: [entry(1, 'wss://n1.example'), entry(2, 'https://n2.example/'), entry(3, 'wss://n3.example/x'),
      entry(4, 'http://127.0.0.1:9'), entry(5, 'https://n5.example/?q=1')] };
  } });
  assert.deepEqual(d.nodes(), ['https://start.example']);
  assert.equal(await d.learnRound('AB'.repeat(32), new Uint8Array(1)), null, 'not built: no seats yet');
  assert.equal(await d.learnRound('ab'.repeat(32), new Uint8Array(1)), null, 'and not asked again before RETRY_MS');
  assert.equal(asked.length, 1);
  fail = false; t += RETRY_MS;
  assert.deepEqual(await d.learnRound('ab'.repeat(32), new Uint8Array(1)), ['https://n1.example', 'https://n3.example/x'], 'the drawn keys\' advertised endpoints');
  assert.deepEqual(d.seatsOf('AB'.repeat(32)), ['https://n1.example', 'https://n3.example/x']);
  assert.deepEqual(d.nodes(), ['https://start.example', 'https://n1.example', 'https://n2.example', 'https://n3.example/x'],
    'the census\'s nodes after the start list; a loopback endpoint and one with a query are not learned on a public network');
  await d.learnRound('ab'.repeat(32), new Uint8Array(1));
  assert.equal(asked.length, 2, 'a round\'s draw is read once');
});

test('#3971 on a devnet (every start node local) local census endpoints are taken; a throw of the committee is a refusal by name', async () => {
  assert.equal(allLocal(['http://127.0.0.1:24001', 'http://localhost:24002']), true);
  assert.equal(allLocal(['http://127.0.0.1:24001', 'https://n1.example']), false);
  assert.deepEqual([...endpointsOfCensus([entry(4, 'ws://127.0.0.1:24004')], { localOk: true }).values()], ['http://127.0.0.1:24004']);
  const logs = [];
  const d = seatDiscovery({ start: ['http://127.0.0.1:24001'], log: (o) => logs.push(o), committeeOf: async () => { throw new Error('boom'); } });
  assert.equal(await d.learnRound('cd'.repeat(32), new Uint8Array(1)), null);
  assert.ok(logs.some((l) => l.step === 'committee not built' && /boom/.test(l.why)), JSON.stringify(logs));
});

test('#3971 the page\'s committee for the daemon: a contract whose chain no node serves is refused by name, never thrown', async () => {
  const c = contractOf(b32(9), BigInt(Date.now()));
  const got = await pageCommitteeOf(toHex(roundId(c)), encodeRoundContract(c), ['http://127.0.0.1:9'], { fetcher: async () => { throw new Error('connect ECONNREFUSED'); } });
  assert.equal(got.ok, false);
  assert.ok(String(got.why).length > 0, JSON.stringify(got));
});

// THE DAEMON: the first node of its start list down, the second serving the round - attested and posted (fall-through); the committee of
// this made-up census cannot be built, so the post goes where 1.9 sent it (the start list and the nodes listing the round)
const DEV = generateKeyPairSync('ed25519').privateKey;
const SEED = b32(0x41);
const ME = attestorKey(SEED);
const market = () => {
  const body = {
    gameName: 'btc-updown-15m', gameDevPubkey: b32(0xde), version: 1, parentManifestId: NO_PARENT, resultType: RESULT_TYPE.ATTESTED,
    cores: [], runTicksMax: 0, roundPeriodMs: 0n, payoutRule: PAYOUT_RULE.PARI_MUTUEL, rankNumerator: 0, rankDenominator: 0, minScore: 0,
    clients: [], gameDonationSetId: b32(0xd0), outcomes: ['Up', 'Down'], attestors: [ME.pubkey], attestThreshold: 1,
  };
  const m = { ...body, signature: new Uint8Array(sign(null, Buffer.from(manifestBodyId(body)), DEV)) };
  return { id: toHex(gameIdOf(m)), name: 'btc-updown-15m', manifest: toHex(encodeManifest(m)) };
};
function contractOf(gameId, closeMs) {
  return {
    networkId: b32(0x4e), configHash: b32(0x43), censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7, gameId, simCoreHash: b32(1),
    startTimeMs: closeMs - 900000n, entryCloseMs: closeMs, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20,
    slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'], donationSetId: b32(0xd0),
    censusHeight: 964900, censusRoot: b32(2), committeeTimeMs: closeMs - 1500000n, randomnessRule: 'bitcoin-block-hash', stakeMsat: 100000n, bondMinSats: 100000n,
    blockTicks: 9000, exposureReference: 12451840, corridorHalfWidth: 3014656, spawnFreeRadius: 1441792, timeFloor: 16384, timeCeil: 98304,
    minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [b32(4), b32(7), b32(9)],
  };
}
const freePort = () => new Promise((r) => { const s = http.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const json = (res, o) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
const serve = (handler) => new Promise((r) => { const s = http.createServer(handler); s.listen(0, '127.0.0.1', () => r(s)); });

test('#3971 the daemon: the first start node down, the next one serves the round - attested and posted; the census not readable: 1.9\'s seats', { timeout: 60000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'seat-discovery-3971-'));
  const closeMs = BigInt(Date.now()) - 20000n;
  const samples = [];
  for (let t = closeMs - 900000n - 120000n; t <= closeMs; t += 10000n) samples.push({ atMs: String(t), price: String(t < closeMs - 120000n ? 6000000 : 6100000), big: true });
  writeFileSync(join(dir, 'key'), SEED);
  writeFileSync(join(dir, 'samples'), JSON.stringify(samples));
  const v1 = market();
  const real = contractOf(fromHex(v1.id), closeMs);
  const ROUND = toHex(roundId(real));
  const posts = [];
  const asked = [];
  const seat = await serve((req, res) => {
    const url = new URL(req.url, 'http://x');
    asked.push(url.pathname);
    if (url.pathname === '/games') return json(res, { games: [v1] });
    if (url.pathname === '/rounds') return json(res, { rounds: [{ id: ROUND, game: { id: v1.id, name: 'btc-updown-15m' }, entryCloseMs: String(closeMs) }] });
    if (url.pathname === '/round') { res.writeHead(200, { 'content-type': 'application/octet-stream' }); return res.end(Buffer.from(encodeRoundContract(real))); }
    if (url.pathname === '/outcome' && req.method === 'POST') { req.resume(); return req.on('end', () => { posts.push(url.searchParams.get('round')); res.writeHead(201); res.end('held'); }); }
    res.writeHead(404); res.end();
  });
  const down = `http://127.0.0.1:${await freePort()}`;
  const child = spawn(process.execPath, [new URL('../bin/arena-attestor.mjs', import.meta.url).pathname,
    '--name', 'T', '--key', join(dir, 'key'), '--sources', 'none,none', '--game', 'btc-updown-15m',
    '--nodes', `${down},http://127.0.0.1:${seat.address().port}`, '--attestors', toHex(ME.pubkey), '--threshold', '1', '--port', String(await freePort()),
    '--samples-file', join(dir, 'samples'), '--markets-every-ms', '1000'], { stdio: ['ignore', 'pipe', 'pipe'] });
  const lines = []; child.stdout.on('data', (d) => lines.push(...String(d).split('\n').filter(Boolean)));
  try {
    for (let i = 0; i < 150 && !(posts.length && lines.some((l) => /committee not built/.test(l))); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(posts.includes(ROUND), `not posted:\n${lines.slice(-6).join('\n')}`);
    const up = JSON.parse(lines.find((l) => /"step":"up"/.test(l)));
    assert.deepEqual([up.seats, up.censusSeats], [[down, `http://127.0.0.1:${seat.address().port}`], true], 'the start list from --nodes');
    assert.ok(lines.some((l) => /"step":"committee not built"/.test(l) && l.includes(ROUND)), `the census was tried for the round:\n${lines.slice(-6).join('\n')}`);
  } finally { child.kill(); seat.close(); }
});
