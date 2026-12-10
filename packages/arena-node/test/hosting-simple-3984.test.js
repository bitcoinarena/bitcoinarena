// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// HOSTING SIMPLE TO USE (kanban #3984, #3925 step 10, spec §25B.9): the owner page's one line (hosting-status.js) - ready, test tomorrow, not ready
// with the one reason and the one fix - and the warning before standing is lost; "Test now" from three census nodes on real seats; the installer's
// check at the end of an install (hosting-check.js) says the line without any hosting step. A new node: "test tomorrow"; after its first day with
// five passes: "Hosting: ready".
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { hostingStatusOf, AT_STAKE } from '../src/hosting-status.js';
import { hostingSelfCheck } from '../../arena-installer/src/hosting-check.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { drawHostingProbers, signHostingAttest, hostingDayOf } from '../../arena-protocol/src/hosting-standing.js';
import { ROCK_PAPER_SCISSORS } from '../../rock-paper-scissors/plugin/rock-paper-scissors.js';
import { testHeadToHeadGame } from './plugins/sign.js';

const sha = (b) => createHash('sha256').update(b).digest('hex');

test('#3984 the one line: no address, a shared address, a slow line, yesterday\'s fails, a new node, ready, and the warning', () => {
  const day = (passes, fails) => ({ day: 1, passes, fails, tested: passes + fails > 0 });
  const none = hostingStatusOf({ address: null, inAnchorToday: true });
  assert.deepEqual([none.state, none.line], ['not-ready', 'Hosting: not ready - this node has no public address - run bitcoinarena-install --reach to give it one']);
  assert.equal(none.stake, AT_STAKE);
  const shared = hostingStatusOf({ address: 'wss://tn4.example.io/guardian-3', inAnchorToday: true });
  assert.equal(shared.line, 'Hosting: not ready - this node shares its address with other nodes - give it its own address');
  const slow = hostingStatusOf({ address: 'https://n1.example', inAnchorToday: true, days: [day(9, 0)],
    lastTest: { atMs: 1, results: [{ passed: false, step: 3, why: 'your line reached 9.0 Mbit/s, 20 are needed' }, { passed: false, step: 3, why: 'your line reached 8.7 Mbit/s, 20 are needed' }, { passed: true, mbps: 25 }] } });
  assert.equal(slow.line, 'Hosting: not ready - your line reached 9.0 Mbit/s, 20 are needed - a faster line or a permanent tunnel fixes this');
  const failed = hostingStatusOf({ address: 'https://n1.example', inAnchorToday: true, days: [day(3, 6), day(9, 0), day(2, 7)] });
  assert.equal(failed.line, 'Hosting: not ready - 6 of its probers failed its test yesterday (3 passed, 5 are needed) - press Test now to see why');
  assert.match(failed.warning, /two of its last three daily tests failed/);
  const fresh = hostingStatusOf({ address: 'https://n1.example', inAnchorToday: false, days: [day(0, 0)] });
  assert.deepEqual([fresh.state, fresh.line], ['test-tomorrow', 'Hosting: test tomorrow']);
  const ready = hostingStatusOf({ address: 'wss://n1.example', inAnchorToday: true, days: [day(7, 2), day(9, 0), day(5, 4)], lastTest: { atMs: Date.UTC(2026, 11, 4, 18, 30), results: [{ passed: true, mbps: 41.2 }, { passed: true, mbps: 33.9 }] } });
  assert.deepEqual([ready.state, ready.line, ready.warning], ['ready', 'Hosting: ready - https://n1.example (last test: 33.9 Mbit/s, 2026-12-04 18:30 UTC)', null]);
  // one failed day of three: no warning yet
  assert.equal(hostingStatusOf({ address: 'https://n1.example', inAnchorToday: true, days: [day(9, 0), day(2, 7), day(9, 0)] }).warning, null);
});

// A HOSTED GAME every seat of the test holds
function hostedGame() {
  const dir = mkdtempSync(join(tmpdir(), 'hosting-3984-'));
  const client = Buffer.from('<!doctype html><title>hosted 3984</title>');
  writeFileSync(join(dir, 'client.html'), client);
  const [, core] = [...ROCK_PAPER_SCISSORS.cores][0];
  const g = testHeadToHeadGame({ name: 'hosting-3984', core, clients: [fromHex(sha(client))] });
  return { ...g, clientUrls: [pathToFileURL(join(dir, 'client.html')).href] };
}

test('#3984 a new operator: "test tomorrow", Test now from three census nodes passes, and after its first day "Hosting: ready" - no hosting step', async () => {
  const reg = hostedGame();
  const now = Date.now(), today = hostingDayOf(now);
  const holderOf = () => ({ book: null, dayMs: 86400000, verdict() { return this.book ? this.book.verdict('00') : { ok: false, notYet: true }; } });
  // three census peers, each with the hosting test (a devnet's plain http: chain regtest)
  const peers = [];
  for (let i = 0; i < 3; i++) peers.push(await serve(openStore(), { plugins: [reg], port: 0, chain: 'bitcoin-regtest', hosting: { holder: holderOf(), dayMs: 86400000, networkIdHex: toHex(NETWORK_ID_REGTEST), anchorCensus: async () => ({ ok: false, why: 'not in this test' }) } }));
  const census = new Set(peers.map((p) => toHex(p.round.pubkey)));
  let anchor = { [today]: [] };   // the new node is in no anchor census yet
  const entriesOf = (keys) => keys.map((k, i) => ({ pubkey: fromHex(k), txid: new Uint8Array(32).fill(0x70 + i), vout: 0, bondSats: 100000n }));
  // the new node: public address its own, peers known, nothing set up for hosting
  const port = 20000 + Math.floor(Math.random() * 10000);
  const node = await serve(openStore(), { plugins: [reg], port, chain: 'bitcoin-regtest', publicEndpoint: `http://127.0.0.1:${port}`, peers: peers.map((p) => `http://127.0.0.1:${p.port}`),
    hosting: { holder: holderOf(), dayMs: 86400000, networkIdHex: toHex(NETWORK_ID_REGTEST), isCensusKey: (k) => census.has(k),
      anchorCensus: async (d) => (anchor[d] ? { ok: true, anchor: 800 + d % 100, subjects: entriesOf(anchor[d]), probers: entriesOf(anchor[d]) } : { ok: false, why: 'no anchor' }) } });
  const me = toHex(node.round.pubkey);
  try {
    // THE INSTALLER'S CHECK at the end of the install (loopback): the test from three peers, and the line
    const said = await hostingSelfCheck({ port });
    assert.equal(said.ok, true, said.why);
    assert.equal(said.results.length, 3);
    assert.ok(said.results.every((r) => r.passed), JSON.stringify(said.results));
    assert.deepEqual(said.results.map((r) => r.peer).sort(), [...census].sort(), 'each peer tested with its own key');
    assert.equal(said.line, 'Hosting: test tomorrow');
    console.log(`install end: ${said.line}; ${said.results.map((r) => `${r.mbps} Mbit/s`).join(', ')}`);
    // the owner page's line reads the same
    assert.equal((await fetch(`http://127.0.0.1:${port}/owner/hosting`)).status, 404, 'GET /owner/hosting is the owner area\'s (this test node runs without one)');
    // the self-test is the installer's, on the node's own machine: through a proxy it is refused
    assert.equal((await fetch(`http://127.0.0.1:${port}/hosting/self-test`, { headers: { 'x-forwarded-for': '1.2.3.4' } })).status, 403);
    // ITS FIRST DAY: in yesterday's anchor census, and five of its drawn probers passed it
    const yesterday = today - 1;
    const keys = [me, ...census];
    const secrets = new Map([[me, node.round.identity.secret], ...peers.map((p) => [toHex(p.round.pubkey), p.round.identity.secret])]);
    for (let i = 0; i < 6; i++) { const s = new Uint8Array(32).fill(0x90 + i); const k = toHex(schnorr.getPublicKey(s)); keys.push(k); secrets.set(k, s); }
    anchor = { [today]: keys, [yesterday]: keys };
    const probers = drawHostingProbers({ networkId: NETWORK_ID_REGTEST, day: yesterday, subject: me, entries: entriesOf(keys) });
    const lines = probers.slice(0, 5).map((p) => toHex(signHostingAttest({ node: me, day: yesterday, prober: p, passed: true, at: now - 3600000 }, (d) => schnorr.sign(d, secrets.get(p)))));
    const took = await (await fetch(`http://127.0.0.1:${port}/hosting/attest`, { method: 'POST', body: lines.join('\n') })).json();
    assert.equal(took.took, 5);
    const after = await (await fetch(`http://127.0.0.1:${port}/hosting/self-test`)).json();
    assert.equal(after.status.state, 'ready', JSON.stringify(after.status));
    assert.match(after.status.line, new RegExp(`^Hosting: ready - http://127\\.0\\.0\\.1:${port} \\(last test: \\d+(\\.\\d)? Mbit/s, `));
    console.log(`after its first day: ${after.status.line}`);
  } finally { await node.close(); for (const p of peers) await p.close(); }
});

// kanban #4508 (live seats on rc5, 2026-12-10): every node also hosts older versions whose signed manifests name clients it does not hold (the
// in-page legacy clients, no clientUrls). The tester took the first game of its list the testee named - such an old one - and every test failed at
// step 2 ("holds no client of that game"). Only a game whose client a node holds is named or picked.
test('#4508 Test now passes when both sides also host a game whose manifest names a client nobody holds', async () => {
  const reg = hostedGame();
  const [, core] = [...ROCK_PAPER_SCISSORS.cores][0];
  const legacy = testHeadToHeadGame({ name: 'hosting-4508-legacy', core, clients: [fromHex(sha(Buffer.from('a client nobody holds')))] });
  const plugins = [legacy, reg];   // the old version first, as ARENA_APPS lists them
  const holderOf = () => ({ book: null, dayMs: 86400000, verdict() { return { ok: false, notYet: true }; } });
  const peers = [];
  for (let i = 0; i < 3; i++) peers.push(await serve(openStore(), { plugins, port: 0, chain: 'bitcoin-regtest', hosting: { holder: holderOf(), dayMs: 86400000, networkIdHex: toHex(NETWORK_ID_REGTEST), anchorCensus: async () => ({ ok: false, why: 'not in this test' }) } }));
  const census = new Set(peers.map((p) => toHex(p.round.pubkey)));
  const port = 20000 + Math.floor(Math.random() * 10000);
  const node = await serve(openStore(), { plugins, port, chain: 'bitcoin-regtest', publicEndpoint: `http://127.0.0.1:${port}`, peers: peers.map((p) => `http://127.0.0.1:${p.port}`),
    hosting: { holder: holderOf(), dayMs: 86400000, networkIdHex: toHex(NETWORK_ID_REGTEST), isCensusKey: (k) => census.has(k), anchorCensus: async () => ({ ok: false, why: 'no anchor' }) } });
  try {
    const said = await hostingSelfCheck({ port });
    assert.equal(said.ok, true, said.why);
    assert.equal(said.results.length, 3);
    assert.ok(said.results.every((r) => r.passed), JSON.stringify(said.results));
  } finally { await node.close(); for (const p of peers) await p.close(); }
});
