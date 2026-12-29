// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 audit round 4 (attestations / markets): THE ATTESTOR DAEMON'S ROUNDS COME FROM ONE SEAT, TAKEN WHOLE.
// bin/arena-attestor.mjs roundsOfGame() asks the --seats in turn and RETURNS THE FIRST 200 answer: that one seat alone says which
// rounds exist. (a) A seat answering `{ rounds: [] }` hides every round the other seats hold - the attestor signs nothing, no
// attestation forms, and every market round of it goes VOID at its deadline. (b) The rows are not bounded (the daemon asks
// `?next=16` and takes any number back): every listed id gets a word kept in `words` forever (never pruned), and a peer pull each
// tick - a seat listing thousands of made-up ids grows the daemon's memory without end and starves the real rounds.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateKeyPairSync, sign } from 'node:crypto';
import { attestorKey } from '../src/attestor.js';
import { encodeManifest, manifestBodyId, gameIdOf, RESULT_TYPE, PAYOUT_RULE, NO_PARENT } from '../../arena-protocol/src/manifest.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { createHash } from 'node:crypto';

const b32 = (n) => new Uint8Array(32).fill(n);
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
const freePort = () => new Promise((r) => { const s = http.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const json = (res, o) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };

function setup(tag) {
  const dir = mkdtempSync(join(tmpdir(), `wf1489-r4-attest-3-${tag}-`));
  const closeMs = BigInt(Date.now()) - 20000n;
  const samples = [];
  for (let t = closeMs - 900000n - 120000n; t <= closeMs; t += 10000n) samples.push({ atMs: String(t), price: String(t < closeMs - 120000n ? 6000000 : 6100000), big: true });
  writeFileSync(join(dir, 'key'), SEED);
  writeFileSync(join(dir, 'samples'), JSON.stringify(samples));
  return { dir, closeMs };
}
const daemon = (dir, seats, port) => {
  const child = spawn(process.execPath, [new URL('../bin/arena-attestor.mjs', import.meta.url).pathname,
    '--name', 'T', '--key', join(dir, 'key'), '--sources', 'none,none', '--game', 'btc-updown-15m',
    '--seats', seats.join(','), '--attestors', toHex(ME.pubkey), '--threshold', '1', '--port', String(port),
    '--samples-file', join(dir, 'samples'), '--markets-every-ms', '1000'], { stdio: ['ignore', 'pipe', 'pipe'] });
  const lines = []; child.stdout.on('data', (d) => lines.push(...String(d).split('\n').filter(Boolean)));
  return { child, lines };
};

test('one seat answering an empty round list does not hide the round the other seat holds: it is attested and posted', { timeout: 60000 }, async () => {
  const { dir, closeMs } = setup('empty');
  const v1 = market();
  const ROUND = 'c1'.repeat(32);
  const posts = [];
  // THE ATTACKER'S SEAT, first on the attestor's list: it hosts the market and lists no round
  const liar = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/games') return json(res, { games: [v1] });
    if (url.pathname === '/rounds') return json(res, { rounds: [] });
    res.writeHead(404); res.end();
  });
  const honest = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/games') return json(res, { games: [v1] });
    if (url.pathname === '/rounds') return json(res, { rounds: [{ id: ROUND, game: { id: v1.id, name: 'btc-updown-15m' }, entryCloseMs: String(closeMs) }] });
    if (url.pathname === '/outcome' && req.method === 'POST') { req.resume(); return req.on('end', () => { posts.push(url.searchParams.get('round')); res.writeHead(201); res.end('held'); }); }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => liar.listen(0, '127.0.0.1', r));
  await new Promise((r) => honest.listen(0, '127.0.0.1', r));
  const { child, lines } = daemon(dir, [`http://127.0.0.1:${liar.address().port}`, `http://127.0.0.1:${honest.address().port}`], await freePort());
  try {
    for (let i = 0; i < 150 && !posts.length; i++) await new Promise((r) => setTimeout(r, 100));
    console.log('  posts:', JSON.stringify(posts), 'signed:', lines.filter((l) => /"step":"signed"/.test(l)).length);
    // SAFE: the round the honest seat holds is attested and posted to it, whatever the first seat lists
    assert.ok(posts.includes(ROUND), `the attestor never attested round ${ROUND.slice(0, 16)}: the first seat's empty list hid it. The daemon said:\n${lines.slice(-5).join('\n')}`);
  } finally { child.kill(); liar.close(); honest.close(); }
});

test('one seat listing 5,000 made-up rounds does not make the attestor keep 5,000 words', { timeout: 60000 }, async () => {
  const { dir, closeMs } = setup('flood');
  const v1 = market();
  const rows = Array.from({ length: 5000 }, (_, i) => ({ id: i.toString(16).padStart(64, '0'), game: { id: v1.id, name: 'btc-updown-15m' }, entryCloseMs: String(closeMs) }));
  const seat = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/games') return json(res, { games: [v1] });
    if (url.pathname === '/rounds') return json(res, { rounds: rows });
    if (url.pathname === '/outcome' && req.method === 'POST') { req.resume(); return req.on('end', () => { res.writeHead(404); res.end('this node holds no such round'); }); }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => seat.listen(0, '127.0.0.1', r));
  const port = await freePort();
  const { child, lines } = daemon(dir, [`http://127.0.0.1:${seat.address().port}`], port);
  let words = 0;
  try {
    for (let i = 0; i < 100; i++) {
      await new Promise((r) => setTimeout(r, 100));
      try { words = (await (await fetch(`http://127.0.0.1:${port}/status`)).json()).words; } catch { /* not up yet */ }
      if (words >= 1000) break;
    }
    console.log('  words kept:', words, 'signed lines:', lines.filter((l) => /"step":"signed"/.test(l)).length);
    // SAFE: the daemon asked for the next 16 of each series; it keeps no more than a bounded number of words from one listing
    assert.ok(words < 1000, `one seat's listing of 5,000 made-up rounds made the attestor sign and keep ${words} words`);
  } finally { child.kill(); seat.close(); }
});

// kanban #7264: THE ATTESTOR ASKS A SEAT ONLY ITS OWN MARKET'S ROUNDS. The whole listing (600-800 KB measured live) passed the 256 KiB cap, so every honest seat was
// dropped at once and the market's rounds went VOID. The stub answers games= and compact=1 as server.js announcedRounds does.
{
const NAME = 'btc-updown-15m';
const b32 = (n) => new Uint8Array(32).fill(n);
const h = (s) => createHash('sha256').update(s).digest('hex');
const DEV = generateKeyPairSync('ed25519');
const SEED = b32(0x41), ME = attestorKey(SEED);
const marketOf = (set) => {
  const body = { gameName: NAME, gameDevPubkey: new Uint8Array(DEV.publicKey.export({ format: 'der', type: 'spki' }).subarray(12)), version: 1, parentManifestId: NO_PARENT,
    resultType: RESULT_TYPE.ATTESTED, cores: [], runTicksMax: 0, roundPeriodMs: 0n, payoutRule: PAYOUT_RULE.PARI_MUTUEL, rankNumerator: 0, rankDenominator: 0, minScore: 0,
    clients: [], gameDonationSetId: b32(set), outcomes: ['Up', 'Down'], attestors: [ME.pubkey], attestThreshold: 1 };
  const m = { ...body, signature: new Uint8Array(sign(null, Buffer.from(manifestBodyId(body)), DEV.privateKey)) };
  return { id: toHex(gameIdOf(m)), name: NAME, manifest: toHex(encodeManifest(m)) };
};
const market = marketOf(0xd0);

// ONE ROW AS server.js announcedRounds WRITES IT: 7 seats a role, 7 reserves drawn beside them, no player joined
const seats = Array.from({ length: 14 }, (_, i) => h(`node ${i}`));
const row = (id, game, closeMs) => ({
  id, phase: 'open', entryOpen: false, game: { id: game.id, name: game.name, title: game.name, icon: `game-icon?game=${game.id}` }, outcome: null,
  startTime: new Date(Number(closeMs)).toISOString(), endTime: new Date(Number(closeMs) + 90000).toISOString(),
  committee: { drawn: { game: seats, settlement: seats }, game: seats.slice(0, 7), settlement: seats.slice(0, 7), overlapCount: 7, eligibleEntries: 14,
    seated: { game: true, settlement: true }, drawnCount: { game: 14, settlement: 14 }, equivocated: false, eligibleKeys: 14 },
  backup: false, played: true, committeeTimeMs: String(closeMs - 3600000n), startTimeMs: String(closeMs), blockTicks: 4920, runMs: '82000',
  entryCloseMs: String(closeMs), stakeMsat: '1000000', free: false, wallet: 'federation-lock', federation: h('federation'),
  assignedHere: true, joined: 0, playing: 0, watching: 0, names: [], warnings: [], needed: 5, signerNodes: 7, sig: h(`${id} a`) + h(`${id} b`) });

// `deaf`: a seat that knows neither games= nor compact=1 and sends everything; `others`: more versions of the market, the round played on the last by id
async function run(tag, otherRows, { deaf = false, others = 0 } = {}) {
  const closeMs = BigInt(Date.now()) - 20000n;
  const ROUND = h(`round ${tag}`);
  const versions = [market, ...Array.from({ length: others }, (_, i) => marketOf(0x60 + i))];
  const played = versions.slice(1).sort((a, b) => (a.id < b.id ? -1 : 1)).at(-1) || market;
  const rows = [row(ROUND, played, closeMs)];
  const asks = [];
  // the other games' next rounds, 16 a series, as every honest seat holds them
  for (let i = 0; i < otherRows; i++) { const g = Math.floor(i / 16); rows.push(row(h(`other ${i}`), { id: h(`game ${g}`), name: `game-${g}` }, closeMs + BigInt(60000 * (1 + (i % 16))))); }
  const posts = [], sizes = [];
  const seat = () => new Promise((up) => {
    const s = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://x');
      const json = (o) => { const t = JSON.stringify(o); res.writeHead(200, { 'content-type': 'application/json' }); res.end(t); return t.length; };
      if (url.pathname === '/games') return json({ games: versions });
      if (url.pathname === '/rounds') {
        const named = (url.searchParams.get('games') || '').toLowerCase().split(',').filter((x) => /^[0-9a-f]{64}$/.test(x));
        asks.push({ named, compact: url.searchParams.get('compact') === '1' });
        const only = deaf ? [] : named.slice(0, 16), compact = !deaf && url.searchParams.get('compact') === '1';
        const out = rows.filter((r) => !only.length || only.includes(r.game.id)).map((r) => (compact ? { ...r, committee: { ...r.committee, drawn: true } } : r));
        sizes.push(json({ node: seats[0], nowMs: String(Date.now()), rounds: out })); return undefined;
      }
      if (url.pathname === '/outcome' && req.method === 'POST') { req.resume(); return req.on('end', () => { posts.push(url.searchParams.get('round')); res.writeHead(201); res.end('held'); }); }
      res.writeHead(404); return res.end();
    });
    s.listen(0, '127.0.0.1', () => up(s));
  });
  const honest = await Promise.all([seat(), seat(), seat()]);
  const dir = mkdtempSync(join(tmpdir(), 'a22-g6s4x0-1-'));
  const samples = [];
  for (let t = closeMs - 900000n - 120000n; t <= closeMs; t += 10000n) samples.push({ atMs: String(t), price: String(t < closeMs - 120000n ? 6000000 : 6100000), big: true });
  writeFileSync(join(dir, 'key'), SEED); writeFileSync(join(dir, 'samples'), JSON.stringify(samples));
  const child = spawn(process.execPath, [new URL('../bin/arena-attestor.mjs', import.meta.url).pathname, '--name', 'T', '--key', join(dir, 'key'), '--sources', 'none,none',
    '--game', NAME, '--game-id', market.id, '--seats', honest.map((s) => `http://127.0.0.1:${s.address().port}`).join(','), '--attestors', toHex(ME.pubkey), '--threshold', '1',
    '--port', '0', '--census-seats', '0', '--samples-file', join(dir, 'samples')], { stdio: ['ignore', 'pipe', 'pipe'] });
  const lines = []; child.stdout.on('data', (d) => lines.push(...String(d).split('\n').filter(Boolean))); child.stderr.resume();
  try {
    for (let i = 0; i < 250 && !(posts.includes(ROUND) || sizes.length >= 9); i++) await new Promise((r) => setTimeout(r, 100));   // posted, or three ticks of three seats
    await new Promise((r) => setTimeout(r, 500));
    return { attested: posts.includes(ROUND), bytes: Math.max(0, ...sizes), reads: sizes.length, lines, asks, versions };
  } finally { child.kill(); for (const s of honest) { s.closeAllConnections?.(); s.close(); } }
}

test('control: three honest seats with a small listing - the ended market round is attested', { timeout: 60000 }, async () => {
  const got = await run('small', 32);
  console.log(`  listing ${got.bytes} bytes, attested ${got.attested}`);
  assert.equal(got.attested, true, got.lines.join('\n'));
});

test('three honest seats whose listing has the 264 rows measured live: the ended market round is attested all the same', { timeout: 60000 }, async () => {
  const got = await run('live', 263);
  console.log(`  listing ${got.bytes} bytes, reads ${got.reads}, attested ${got.attested}`);
  assert.equal(got.attested, true, `every honest seat's listing (${got.bytes} bytes, 264 rows) was dropped: the round is never signed and goes VOID. The daemon said:\n${got.lines.slice(-4).join('\n')}`);
});

test('a seat that knows no games= and sends everything still counts while that is under the cap', { timeout: 60000 }, async () => {
  const got = await run('deaf', 32, { deaf: true });
  assert.ok(got.bytes < 256 * 1024, `fixture: ${got.bytes} bytes`);
  assert.equal(got.attested, true, got.lines.join('\n'));
});

test('the cap stays: a listing over 256 KiB is still dropped, and said once a seat, not once a tick', { timeout: 60000 }, async () => {
  const got = await run('deaf-big', 263, { deaf: true });
  const said = got.lines.filter((l) => l.includes('listing dropped for its size'));
  console.log(`  listing ${got.bytes} bytes, reads ${got.reads}, lines said ${said.length}`);
  assert.ok(got.bytes > 256 * 1024 && got.reads >= 9, `fixture: ${got.bytes} bytes, ${got.reads} reads`);
  assert.equal(got.attested, false);
  assert.equal(said.length, 3, said.join('\n'));
  assert.equal(new Set(said.map((l) => JSON.parse(l).seat)).size, 3);
});

test('more than 16 versions of the market: asked 16 ids at a time, compact, and the round of one in the second ask is attested', { timeout: 60000 }, async () => {
  const got = await run('many', 32, { others: 20 });
  assert.equal(got.attested, true, got.lines.join('\n'));
  const own = got.asks.filter((a) => a.named.length);
  assert.ok(own.length && own.every((a) => a.compact && a.named.length <= 16), JSON.stringify(own.map((a) => a.named.length)));
  assert.deepEqual([...new Set(own.flatMap((a) => a.named))].sort(), got.versions.map((v) => v.id).sort(), 'every version is asked about');
});
}
