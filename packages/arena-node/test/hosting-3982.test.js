// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE DAILY HOSTING TEST AND THE DRAW FILTER ON REAL SEATS (kanban #3982, #3925 step 8, spec §25B.6, protocol 41):
//   - a prober's test (hosting-test.js) against a real seat passes; a node answering for another key, a slow line, wrong probe bytes, a changed
//     client or an unsigned one fail at their step; a busy door is no result
//   - the probe door answers a census key only (ruling on kanban #3976 (2)): unsigned 401, a stranger 403, two a day per key, one at a time (429)
//   - the hosting book: the duty node's bundle stands at another seat; a bundle that hides passes this seat holds is refused
//   - the roster: a round of 41 under a hosting root in the chain is drawn from the census less every node without standing - the root naming
//     them in is refused, the root leaving them out stands and its committee has none of them; a round of 40 is drawn as before
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer, request as httpRequest } from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { roundId } from '../../arena-protocol/src/contracts.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { dutyMarkerOutput } from '../../arena-protocol/src/duty.js';
import { signHostingAttest, signHostingProbeAsk, drawHostingProbers, hostingMarkerOutput, hostingRoot, hostingDayOf } from '../../arena-protocol/src/hosting-standing.js';
import { createHostingDoors, probeBytes } from '../src/hosting-doors.js';
import { runHostingTest } from '../src/hosting-test.js';
import { createHostingBook } from '../src/hosting-book.js';
import { gridProtocolOf } from '../src/duty-poster.js';
import { createDayDuty } from '../src/duty-day.js';
import { dutyDrawOrder, dayStartMs } from '../../arena-protocol/src/duty.js';
import { NETWORK_ID_TESTNET4 } from '../../arena-protocol/src/genesis-ids.js';
import { ROCK_PAPER_SCISSORS } from '../../rock-paper-scissors/plugin/rock-paper-scissors.js';
import { testHeadToHeadGame } from './plugins/sign.js';
import { bondedChainSlot, bondedChainFor } from './lock-fixture.js';
import { contractFor, opts } from './window-fixture.js';
import { HOSTED } from './plugins/hosted.js';
import { setTagNetwork } from '../../arena-protocol/src/tag-switch.js';
setTagNetwork('testnet4');   // the tags its fixtures check are testnet4's: this process names its network (tag-switch.js, kanban #5012)

const sha = (b) => createHash('sha256').update(b).digest('hex');
const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const secretOf = (i) => new Uint8Array(32).fill(i);
const keyOf = (i) => toHex(schnorr.getPublicKey(secretOf(i)));
const signer = (i) => (d) => schnorr.sign(d, secretOf(i));
const MiB = 1024 * 1024;

// A HOSTED GAME WITH TWO ASSETS (as #3975's): the client loads A by hash, A loads B
function hostedGame() {
  const dir = mkdtempSync(join(tmpdir(), 'hosting-3982-'));
  const B = Buffer.from('wasm bytes 3982'); const hB = sha(B);
  const A = Buffer.from(`fetch('/asset/${hB}'); // 3982`); const hA = sha(A);
  const client = Buffer.from(`<!doctype html><title>hosted 3982</title><script src="/asset/${hA}"></script>`);
  writeFileSync(join(dir, 'a.js'), A); writeFileSync(join(dir, 'b.wasm'), B); writeFileSync(join(dir, 'client.html'), client);
  const [, core] = [...ROCK_PAPER_SCISSORS.cores][0];
  const g = testHeadToHeadGame({ name: 'hosting-3982', core, clients: [fromHex(sha(client))] });
  const reg = { ...g, clientUrls: [pathToFileURL(join(dir, 'client.html')).href],
    assets: [{ url: pathToFileURL(join(dir, 'a.js')).href, type: 'js' }, { url: pathToFileURL(join(dir, 'b.wasm')).href, type: 'wasm' }] };
  return { reg, game: { id: toHex(g.gameId), clients: [sha(client)] } };
}

/** A proxy in front of `target` that may change what passes: `onBody(path, buf)` -> buf, `rateBps` a slow line. */
function proxy(target, { onBody = null, rateBps = 0 } = {}) {
  const srv = createServer((req, res) => {
    const up = httpRequest(`${target}${req.url}`, { method: req.method, headers: { ...req.headers, host: new URL(target).host } }, async (r) => {
      const chunks = []; for await (const c of r) chunks.push(c);
      let body = Buffer.concat(chunks);
      if (onBody) body = onBody(req.url, body);
      const h = { ...r.headers }; delete h['content-length']; delete h['transfer-encoding'];
      res.writeHead(r.statusCode, h);
      if (!rateBps) return res.end(body);
      const step = 16384;
      for (let at = 0; at < body.length; at += step) { res.write(body.subarray(at, at + step)); await new Promise((ok) => setTimeout(ok, (step * 8 * 1000) / rateBps)); }
      res.end();
    });
    up.on('error', () => { res.writeHead(502); res.end(); });
    req.pipe(up);
  });
  return new Promise((ok) => srv.listen(0, '127.0.0.1', () => ok({ base: `http://127.0.0.1:${srv.address().port}`, close: () => new Promise((c) => { srv.closeAllConnections(); srv.close(c); }) })));
}

test('#3982 the hosting test against a real seat: passes; another key, a slow line, wrong bytes, a changed or unsigned client fail at their step', async () => {
  const h = hostedGame();
  const d = await serve(openStore(), { plugins: [h.reg], port: 0 });
  const base = `http://127.0.0.1:${d.port}`;
  const subject = toHex(d.round.pubkey), prober = keyOf(0x21), sign = signer(0x21);
  const run = (over = {}) => runHostingTest({ base, subject, prober, sign, verify, game: h.game, allowHttp: true, n: 4 * MiB, ...over });
  const extra = [];
  try {
    const ok = await run();
    assert.equal(ok.passed, true, JSON.stringify(ok));
    console.log(`pass: first byte ${ok.ttfbMs.toFixed(1)} ms, 4 MiB in ${ok.bodyMs.toFixed(1)} ms (${ok.mbps.toFixed(0)} Mbit/s)`);
    // https only, unless the caller allows a devnet's http
    assert.deepEqual([(await run({ allowHttp: false })).step, (await run({ allowHttp: false })).why], [1, 'the address is not https: a browser would not take it for a game']);
    // the address answers for another key
    assert.equal((await run({ subject: keyOf(0x22) })).step, 1);
    // a game the node does not host
    const other = await run({ game: { id: '77'.repeat(32), clients: h.game.clients } });
    assert.deepEqual([other.step, other.passed], [2, false]);
    // a slow line: 4 MiB at 8 Mbit/s
    const slow = await proxy(base, { rateBps: 8e6 }); extra.push(slow);
    const s = await run({ base: slow.base });
    assert.equal(s.step, 3, JSON.stringify(s));
    assert.match(s.why, /^your line reached \d+\.\d Mbit\/s, 20 are needed$/);
    console.log(`slow: ${s.why}`);
    // one probe byte changed
    const bad = await proxy(base, { onBody: (u, b) => { if (u.startsWith('/hosting/probe') && b.length > 1000) b[999] ^= 1; return b; } }); extra.push(bad);
    const b3 = await run({ base: bad.base });
    assert.deepEqual([b3.step, b3.why], [3, 'the probe\'s bytes are not the ones its seed names']);
    // a changed client; a client served without the signature
    const changed = await proxy(base, { onBody: (u, b) => (u.startsWith('/hosting/client') ? Buffer.concat([b, Buffer.from(' ')]) : b) }); extra.push(changed);
    assert.match((await run({ base: changed.base })).why, /not the one its manifest names/);
    // that was this address's fourth probe in 10 min (a seat without the hosting test keeps #3976's by-address stopgap): busy, no result
    const busy = await run();
    assert.deepEqual([busy.busy, busy.passed], [true, undefined], JSON.stringify(busy));
    const d2 = await serve(openStore(), { plugins: [h.reg], port: 0 }); extra.push({ close: () => d2.close() });
    const base2 = `http://127.0.0.1:${d2.port}`;
    const unsigned = createServer((req, res) => {
      const up = httpRequest(`${base2}${req.url}`, { headers: req.headers }, (r) => { const hh = { ...r.headers }; delete hh['x-arena-served']; res.writeHead(r.statusCode, hh); r.pipe(res); });
      req.pipe(up);
    });
    await new Promise((ok) => unsigned.listen(0, '127.0.0.1', ok)); extra.push({ close: () => new Promise((c) => { unsigned.closeAllConnections(); unsigned.close(c); }) });
    const u = await run({ base: `http://127.0.0.1:${unsigned.address().port}`, subject: toHex(d2.round.pubkey) });
    assert.deepEqual([u.step, /without the node's signature/.test(u.why)], [4, true]);
  } finally { for (const x of extra) await x.close(); await d.close(); }
});

test('#3982 the probe door answers a census key only: unsigned 401, a stranger 403, two a day per key, one at a time', async () => {
  const node = schnorr.getPublicKey(secretOf(0x31));
  const census = new Set([keyOf(0x32), keyOf(0x33)]);
  let now = Date.UTC(2026, 11, 4, 12);
  const doors = createHostingDoors({ roundOf: () => null, hosted: new Map(), committeeOf: () => null, nodePubkey: node, sign: signer(0x31), nowMs: () => now,
    verify, isCensusKey: (k) => census.has(k) });
  const srv = createServer((req, res) => { const u = new URL(req.url, 'http://x'); doors.probe(req, res, Object.fromEntries(u.searchParams)); });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const ask = (i, n = 1000, over = {}) => { const q = { ...signHostingProbeAsk({ subject: node, seed: '5e'.repeat(32), n, prober: keyOf(i), atMs: now }, signer(i)), ...over };
    return fetch(`${base}/hosting/probe?${new URLSearchParams(q)}`); };
  try {
    const plain = await fetch(`${base}/hosting/probe?seed=${'5e'.repeat(32)}&n=1000`);
    assert.equal(plain.status, 401, await plain.text());
    assert.equal((await ask(0x34)).status, 403, 'a key not in the census');
    assert.equal((await ask(0x32, 1000, { n: 999 })).status, 401, 'a signature over another length');
    const r = await ask(0x32);
    assert.equal(r.status, 200);
    assert.ok(Buffer.from(await r.arrayBuffer()).equals(probeBytes(fromHex('5e'.repeat(32)), 1000)));
    // one at a time: a probe left unread holds the line; the second key is told to come back
    const held = new AbortController();
    const big = await fetch(`${base}/hosting/probe?${new URLSearchParams(signHostingProbeAsk({ subject: node, seed: '5e'.repeat(32), n: 16 * MiB, prober: keyOf(0x33), atMs: now }, signer(0x33)))}`, { signal: held.signal });
    assert.equal(big.status, 200);
    const second = await ask(0x32);
    assert.equal(second.status, 429);
    assert.equal(second.headers.get('retry-after'), '20');
    held.abort();
    await new Promise((ok) => setTimeout(ok, 100));
    // the retry is the key's second and last ask of the day
    assert.equal((await ask(0x32)).status, 200);
    const third = await ask(0x32);
    assert.equal(third.status, 429); assert.match((await third.json()).why, /at most 2 probes a day/);
    now += 86400000;
    assert.equal((await ask(0x32)).status, 200, 'a new day');
  } finally { srv.closeAllConnections(); await new Promise((c) => srv.close(c)); }
});

// THE BOOK'S WORLD: twelve census nodes, entries as the anchor census holds them
const NODES = Array.from({ length: 12 }, (_, i) => 0x41 + i);
const ENTRIES = NODES.map((i) => ({ pubkey: schnorr.getPublicKey(secretOf(i)), txid: new Uint8Array(32).fill(i), vout: 0, bondSats: 100000n }));
const NID = toHex(NETWORK_ID_REGTEST);

test('#3982 the hosting book: the duty node\'s bundle stands at another seat; one hiding passes that seat holds is refused', async () => {
  const now = Date.UTC(2026, 11, 4, 12), day = hostingDayOf(now) - 1;
  const anchorCensus = async (dd) => (dd === day ? { ok: true, anchor: 812, subjects: ENTRIES, probers: ENTRIES } : { ok: false, why: 'no such day here' });
  const attests = [];
  for (const i of NODES) {
    const s = keyOf(i);
    for (const p of drawHostingProbers({ networkId: NETWORK_ID_REGTEST, day, subject: s, entries: ENTRIES })) {
      const pi = NODES.find((j) => keyOf(j) === p);
      attests.push(signHostingAttest({ node: s, day, prober: p, passed: i !== 0x44, at: now - 3600000 }, signer(pi)));
    }
  }
  // A takes the attests while the day is open: only those count for its absence rule (kanban #4665)
  let tA = now - 13 * 3600000;   // 23:00 of day `day`
  const A = createHostingBook({ db: new DatabaseSync(':memory:'), networkIdHex: NID, verify, anchorCensus, nowMs: () => tA });
  const took = A.takeLines(attests.map(toHex).join('\n'));
  tA = now;
  assert.deepEqual(took, { took: attests.length, refused: [] });
  assert.match(A.takeLines('00ff').refused[0], /not a HOSTING_ATTEST/);
  const own = await A.bundleFor(day);
  assert.equal(own.ok, true, own.why);
  assert.deepEqual(own.bundle.noStanding, [keyOf(0x44)]);
  assert.equal(A.verdict(own.bundle.root).ok, true);
  // seat B holds nothing: not yet, then the bundle fetched from A stands and its proofs are B's attests now
  const B = createHostingBook({ db: new DatabaseSync(':memory:'), networkIdHex: NID, verify, anchorCensus, nowMs: () => now, fetchBundle: async (r) => A.bundleBody(r) });
  assert.equal(B.verdict(own.bundle.root).notYet, true);
  await B.ensure(own.bundle.root);
  const vb = B.verdict(own.bundle.root);
  assert.deepEqual([vb.ok, vb.standing.size, [...vb.noStanding]], [true, 11, [keyOf(0x44)]]);
  assert.equal(B.held(day).length, 11 * 5, 'the proofs were taken');
  // a poster that leaves node 0x45 without standing although its probers passed it: seat A holds those passes and refuses the root
  const hide = keyOf(0x45);
  const C = createHostingBook({ db: new DatabaseSync(':memory:'), networkIdHex: NID, verify, anchorCensus, nowMs: () => now });
  C.takeLines(attests.filter((b) => toHex(b.subarray(3, 35)) !== hide).map(toHex).join('\n'));
  const hidden = await C.bundleFor(day);
  assert.ok(hidden.ok && hidden.bundle.noStanding.includes(hide));
  const v = await A.judge(hidden.bundle.root, hidden.bundle);
  assert.equal(v.ok, false); assert.match(v.why, /holds 5 passing tests/);
  // the miss that would justify it is not under the root: the answer's fault, not cached - the next seat is asked (kanban #4819)
  assert.equal(v.peer, true); assert.notEqual(A.verdict(hidden.bundle.root).refused, true);
});

test('#3982 the roster: a round of 41 is drawn from the census less the nodes without standing; 40 as before; an unjudged root is not yet', async () => {
  const slot = bondedChainSlot();
  const holder = { dayMs: 86400000, answer: null, asked: [], verdict(root) { this.asked.push(root); return this.answer ? this.answer(root) : { ok: false, notYet: true, why: 'not judged' }; } };
  const d = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, ...opts, stakeLocks: slot.port, chainFor: slot.chainFor, randomnessFor: slot.randomnessFor, hosting: { holder } });
  try {
    const sec = [d.round.identity.secret, secretOf(0x52), secretOf(0x53)];
    const nodes = [d.round.pubkey, schnorr.getPublicKey(sec[1]), schnorr.getPublicKey(sec[2])];
    const out = toHex(nodes[2]);
    // the duty posting's hosting marker, ten blocks below the census height, of the day before the census block's
    const root = toHex(hostingRoot({ day: 0, anchor: 899000, noStanding: [out] }));
    slot.extra = { 899990: [rawTx([hostingMarkerOutput(0, root), dutyMarkerOutput(0, 'rps-day')])] };
    const versions = Array.from({ length: 41 }, (_, i) => i + 1);
    const roundAt = (v, censusRoot = null) => {
      const drafted = { ...contractFor(nodes, 1000n, [`http://127.0.0.1:${d.port}`]), protocolVersion: v };
      const c = { ...drafted, censusRoot: censusRoot || bondedChainFor(drafted.nodes, drafted, slot, { protocolVersions: versions, signers: sec,
        endpoints: [`ws://127.0.0.1:${d.port}`, 'ws://n2.example', 'ws://n3.example'] }).censusRoot };
      d.round.open(c);
      return { c, rid: roundId(c) };
    };
    const full = roundAt(41);
    // not judged yet: the census is not yet, never derived without the filter
    const pending = d.roster.censusFor(full.rid);
    assert.equal(pending.ok, false); assert.equal(pending.notYet, true, pending.why);
    assert.ok(holder.asked.length >= 1 && holder.asked.every((r) => r === root), 'the root that governs is the marker\'s');
    // judged: the root naming every node is refused, and the chain's census at 41 is the one without the node
    holder.answer = (r) => (r === root ? { ok: true, standing: new Set([toHex(nodes[0]), toHex(nodes[1])]) } : { ok: false, refused: true });
    const refused = d.roster.censusFor(full.rid);
    assert.equal(refused.ok, false); assert.match(refused.why, /names census root .* and the chain gives/);
    const less = roundAt(41, refused.root);
    const got = d.roster.censusFor(less.rid);
    assert.equal(got.ok, true, got.why);
    assert.deepEqual(got.hosting.without, [out]);
    assert.ok(got.excluded.some((e) => e.step === 'hosting' && toHex(e.pubkey) === out));
    for (const role of ['game', 'settlement']) {
      const cm = d.roster.committeeFor(less.rid, role);
      assert.equal(cm.ok, true, cm.why);
      assert.ok(!cm.committee.some((e) => toHex(e.pubkey) === out), `${role}: the node without standing is not drawn`);
    }
    // a round of 40 is drawn from the whole census
    const forty = roundAt(40);
    const c40 = d.roster.censusFor(forty.rid);
    assert.equal(c40.ok, true, c40.why);
    assert.equal(new Set(c40.entries.map((e) => toHex(e.pubkey))).size, 3);
    // a root this seat refused governs nothing: the whole census again
    holder.answer = () => ({ ok: false, refused: true, why: 'refused here' });
    const again = roundAt(41);
    assert.equal(d.roster.censusFor(again.rid).ok, true);
  } finally { await d.close(); }
});

test('#4392 the floor (ruling 12701 (3)): a set that would bring a role under the census minimum is not applied - the whole census, said why', async () => {
  const slot = bondedChainSlot();
  const holder = { dayMs: 86400000, answer: null, verdict(root) { return this.answer(root); } };
  const d = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, ...opts, stakeLocks: slot.port, chainFor: slot.chainFor, randomnessFor: slot.randomnessFor, hosting: { holder } });
  try {
    const sec = [d.round.identity.secret, secretOf(0x52), secretOf(0x53)];
    const nodes = [d.round.pubkey, schnorr.getPublicKey(sec[1]), schnorr.getPublicKey(sec[2])];
    // two of the three without standing: regtest's census minimum is 2, so the set would leave one game node
    const root = toHex(hostingRoot({ day: 0, anchor: 899000, noStanding: [toHex(nodes[1]), toHex(nodes[2])] }));
    slot.extra = { 899990: [rawTx([hostingMarkerOutput(0, root), dutyMarkerOutput(0, 'rps-day')])] };
    holder.answer = (r) => (r === root ? { ok: true, standing: new Set([toHex(nodes[0])]) } : { ok: false, refused: true });
    const versions = Array.from({ length: 41 }, (_, i) => i + 1);
    const drafted = { ...contractFor(nodes, 1000n, [`http://127.0.0.1:${d.port}`]), protocolVersion: 41 };
    const c = { ...drafted, censusRoot: bondedChainFor(drafted.nodes, drafted, slot, { protocolVersions: versions, signers: sec,
      endpoints: [`ws://127.0.0.1:${d.port}`, 'ws://n2.example', 'ws://n3.example'] }).censusRoot };
    d.round.open(c);
    const got = d.roster.censusFor(roundId(c));
    assert.equal(got.ok, true, got.why);
    assert.equal(new Set(got.entries.map((e) => toHex(e.pubkey))).size, 3, 'the whole census: the set is not applied');
    assert.equal(got.hosting.root, root);
    assert.ok(['game', 'verify', 'settlement', 'relay'].includes(got.hosting.notApplied), got.hosting.notApplied);
    assert.match(got.hosting.why, /under the census minimum of 2/);
    const cm = d.roster.committeeFor(roundId(c), 'game');
    assert.equal(cm.ok, true, cm.why);
  } finally { await d.close(); }
});

test('#3982 the duty poster writes 41 once its nodes hold 80 % of the capital, else 40', async () => {
  const drawable = async () => ({ ok: true });
  // 42 (kanban #5109) is tried before 41 the same way: here its nodes hold under 80 %
  assert.deepEqual(await gridProtocolOf({ templateVersion: 40, required: 40, floor: null, drawableAt: drawable, capitalAt: async (v) => (v === 42 ? { ok: false, why: 'under 80 %' } : { ok: true, bps: 9000 }) }),
    { version: 41, raised: true, why: null });
  assert.deepEqual(await gridProtocolOf({ templateVersion: 40, required: 40, floor: null, drawableAt: drawable, capitalAt: async (v) => (v >= 41 ? { ok: false, why: 'under 80 %' } : { ok: true }) }),
    { version: 40, raised: false, why: null });
  assert.deepEqual(await gridProtocolOf({ templateVersion: 33, required: 0, floor: null, drawableAt: drawable, capitalAt: async () => ({ ok: true }) }),
    { version: 33, raised: false, why: null }, 'a day below 40 is not raised');
});

test('#3982 a seat with the hosting test: its doors take and serve attests, answer a game-level ready and the client, and the probe asks a census key', async () => {
  const h = hostedGame();
  const now = Date.now(), day = hostingDayOf(now);
  const holder = { book: null, dayMs: 86400000, verdict(r) { return this.book ? this.book.verdict(r) : { ok: false, notYet: true }; } };
  const d = await serve(openStore(), { plugins: [h.reg], port: 0,
    hosting: { holder, dayMs: 86400000, networkIdHex: NID, anchorCensus: async () => ({ ok: true, anchor: 812, subjects: ENTRIES, probers: ENTRIES }) } });
  const base = `http://127.0.0.1:${d.port}`;
  try {
    assert.ok(holder.book, 'the seat opened its hosting book into the holder');
    const s = keyOf(0x41), p = drawHostingProbers({ networkId: NETWORK_ID_REGTEST, day, subject: s, entries: ENTRIES })[0];
    const a = signHostingAttest({ node: s, day, prober: p, passed: true, at: now }, signer(NODES.find((j) => keyOf(j) === p)));
    const post = await fetch(`${base}/hosting/attest`, { method: 'POST', body: `${toHex(a)}\nzz` });
    assert.equal(post.status, 201); assert.deepEqual(await post.json(), { took: 1, refused: ['a line that is not hex'] });
    assert.deepEqual(await (await fetch(`${base}/hosting/attests?day=${day}&node=${s}`)).json(), { day, attests: [toHex(a)] });
    assert.equal((await fetch(`${base}/hosting/standing?root=${'00'.repeat(32)}`)).status, 404);
    assert.equal((await fetch(`${base}/hosting/state`)).status, 200);
    // a game-level ready, and the client it names
    const nonce = 'ab'.repeat(32);
    const ready = await (await fetch(`${base}/hosting/ready?game=${h.game.id}&nonce=${nonce}`)).json();
    assert.deepEqual([ready.round, ready.game, ready.client, ready.nonce], ['00'.repeat(32), h.game.id, h.game.clients[0], nonce]);
    const cl = await fetch(`${base}/hosting/client?game=${h.game.id}`);
    assert.equal(sha(Buffer.from(await cl.arrayBuffer())), h.game.clients[0]);
    assert.ok(cl.headers.get('x-arena-served'));
    // the probe door is keyed here: a plain ask is refused, a key not in the census this seat read too
    assert.equal((await fetch(`${base}/hosting/probe?seed=${'5e'.repeat(32)}&n=10`)).status, 401);
    const q = signHostingProbeAsk({ subject: d.round.pubkey, seed: '5e'.repeat(32), n: 10, prober: keyOf(0x41), atMs: Date.now() }, signer(0x41));
    assert.equal((await fetch(`${base}/hosting/probe?${new URLSearchParams(q)}`)).status, 403);
  } finally { await d.close(); }
});

test('#3982 the day\'s primary carries the hosting root beside its duty marker; a backup does not', async () => {
  const DAY = 20753, T0 = dayStartMs(DAY), H = 3600000;
  const secrets = [1, 2, 3, 4, 5].map((n) => new Uint8Array(32).fill(n)), pubs = secrets.map((x) => schnorr.getPublicKey(x));
  const entries = pubs.map((k, i) => ({ pubkey: k, txid: new Uint8Array(32).fill(0x40 + i), vout: 0, bondSats: 1_000_000n }));
  const order = dutyDrawOrder({ networkId: NETWORK_ID_TESTNET4, slot: DAY, entries });
  const GID = 'c4'.repeat(32);
  const root = toHex(hostingRoot({ day: DAY - 1, anchor: 812, noStanding: [] }));
  const run = async (role, rank, refuseTwo = false) => {
    const blocks = []; const header = (t, n) => { const hh = new Uint8Array(80); hh[0] = n & 255; hh[1] = (n >> 8) & 255; new DataView(hh.buffer).setUint32(68, t, true); return hh; };
    const nowMs = T0 + 3 * H;
    for (let t = T0 - 40 * H, i = 0; t <= nowMs; t += 600000, i++) blocks.push({ header: header(Math.floor(t / 1000), i), transactions: [] });
    const tip = 1000 + blocks.length - 1, got = [], said = [];
    const e = createDayDuty({ game: 'nextblock', item: 'nextblock-day', role, emergencyOn: false, postedPrimary: async () => false, networkId: NETWORK_ID_TESTNET4, local: new Set([toHex(order[rank])]),
      dir: mkdtempSync(join(tmpdir(), 'duty3982-')),
      chain: { view: async () => ({ blocks, firstHeight: 1000 }), censusEntriesAt: async () => entries, seatUrls: async () => ['http://s1'] },
      chainCall: async (m, p) => { if (m === 'getrawmempool') return []; if (m === 'getblockhash') return `hash-${p[0]}`; if (m === 'getblockcount') return tip; throw new Error(`no ${m}`); },
      walletRpc: async () => { throw new Error('no'); },
      gridBase: async (g, slot, o2 = {}) => ({ ok: true, fields: { gameId: fromHex(GID) }, periodMs: 90000, version: 24, id: GID, censusHeight: tip - (o2.depth || 6), censusHash: `hash-${tip - (o2.depth || 6)}`, donationSetId: new Uint8Array(32) }),
      openGrid: async (kind, o2) => { got.push(o2.extraOutputs); if (refuseTwo && o2.extraOutputs.length === 2) return { ok: false, why: 'sendrawtransaction: multi-op-return (code 64)' }; return { ok: true, txid: 'e'.repeat(64), series: ['ab'.repeat(32)], lines: ['line'], rounds: o2.slots }; },
      postSeries: async () => ({ took: 1, of: 1, refused: [] }), fedsNow: async () => ['33'.repeat(32)],
      seatCatalog: async () => new Map([[GID, { id: GID, name: 'nextblock', version: 24, dev: 'ab'.repeat(32) }]]), devOf: { nextblock: 'ab'.repeat(32) },
      fetchFn: async () => ({ ok: true, json: async () => ({ rounds: [] }) }), canPay: async () => ({ ok: true }), now: () => nowMs, say: (o) => said.push(o),
      hostingMarkerFor: async () => ({ ok: true, output: hostingMarkerOutput(DAY - 1, root), day: DAY - 1, root, without: 0 }) });
    await e.look();
    return { got, said };
  };
  const primary = await run('primary', 0);
  assert.equal(primary.got.length, 1, JSON.stringify(primary.said.slice(-3)));
  assert.equal(primary.got[0].length, 2);
  assert.equal(toHex(primary.got[0][1].script), toHex(hostingMarkerOutput(DAY - 1, root).script));
  assert.ok(primary.said.some((o) => o.dutyDay === 'hosting root'));
  const backup = await run('backup', 1);
  assert.equal(backup.got.length, 1, JSON.stringify(backup.said.slice(-3)));
  assert.equal(backup.got[0].length, 1, 'a backup carries its backup marker only');
  // kanban #4392 ruling 12701 (2): a relay that refuses the second OP_RETURN never stops the day's posting - posted again without the root
  const old = await run('primary', 0, true);
  assert.deepEqual(old.got.map((x) => x.length), [2, 1], JSON.stringify(old.said.slice(-3)));
  assert.ok(old.said.some((o) => o.dutyDay === 'hosting root left out'));
  assert.ok(old.said.some((o) => o.dutyDay === 'published'));
});

/** A version-2 transaction with one input and these outputs (no witness). */
function rawTx(outs) {
  const raw = []; const u32 = (n) => raw.push(n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255);
  u32(2); raw.push(1, ...new Array(32).fill(0x3a)); u32(0); raw.push(0); u32(0xffffffff);
  raw.push(outs.length);
  for (const o of outs) raw.push(...new Array(8).fill(0), o.script.length, ...o.script);
  u32(0);
  return Uint8Array.from(raw);
}
