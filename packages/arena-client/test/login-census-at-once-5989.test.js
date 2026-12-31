// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5989 (measured on the live page: the census checked after 4 to 11.5 s, the hand-over's federation after 11 to 18 s): the login page asks and
// checks what does not depend on each other at once. Every check stays: each of the first four rounds is checked, the highest census wins, and
// the page moves to a node only when all four guard files are the signed ones.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as V from '../src/verify-page.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';
const NEXTBLOCK_GAME_ID = new Uint8Array(32).fill(0x47);
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId as idOfDonationSet } from '../../arena-protocol/src/donation.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { NETWORK_ID_TESTNET4 } from '../../arena-protocol/src/genesis-ids.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const contractAt = (censusHeight) => ({
  networkId: NETWORK_ID_TESTNET4, configHash: b32(0x43), censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7, gameId: NEXTBLOCK_GAME_ID, simCoreHash: b32(1),
  startTimeMs: 1788200000000n, entryCloseMs: 1788200060000n,
  objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20,
  slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: [],
  donationSetId: idOfDonationSet(TEST_DONATION_SET_REGTEST.recipients),
  censusHeight, censusRoot: b32(2), committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash',
  stakeMsat: 100000n, bondMinSats: 100000n, blockTicks: 9000,
  exposureReference: 12451840, corridorHalfWidth: 3014656, spawnFreeRadius: 1441792,
  timeFloor: 16384, timeCeil: 98304, minScore: 1,
  rankNumerator: 3, rankDenominator: 4,
  nodes: [b32(4), b32(7), b32(9)],
});

const SRC = readFileSync(new URL('../src/verify-page.js', import.meta.url), 'utf8');
const { censusFromChain, FED_AHEAD_MS } = V;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('#5989 the rounds of all nodes are read and checked at once, each checked, the highest census taken', async () => {
  const at = [10, 40, 20, 30].map((h) => { const c = contractAt(h); return { h, c, id: toHex(roundId(c)), bytes: encodeRoundContract(c) }; });
  const hosts = at.map((_, i) => `https://n${i}.example`);
  const real = globalThis.fetch;
  globalThis.fetch = async (u) => {
    await wait(60);
    const i = hosts.findIndex((h) => String(u).startsWith(h));
    if (String(u).includes('/rounds?')) return new Response(JSON.stringify({ rounds: [{ id: at[i].id }] }));
    return new Response(at.find((x) => String(u).includes(x.id)).bytes);
  };
  const seen = []; let now = 0, most = 0;
  try {
    const t0 = Date.now();
    const got = await censusFromChain(hosts, { entriesOf: (c) => [{ pubkey: new Uint8Array(32).fill(Number(c.censusHeight)) }],
      check: async (id, c, nodes, o) => { seen.push({ id, o }); now++; most = Math.max(most, now); await wait(60); now--; return { ok: true }; } });
    assert.equal(got.ok, true);
    assert.equal(got.height, 40);
    assert.equal(seen.length, 4, 'every round is checked');
    assert.equal(most, 4, 'at once');
    assert.ok(Date.now() - t0 < 500, `${Date.now() - t0} ms`);   // one after another: 4 x 180 ms
    for (const s of seen) { assert.equal(s.o.least, 2, 'two chain sources, as before'); assert.equal(s.o.compare, false); assert.deepEqual([...s.o.roles], []); }
  } finally { globalThis.fetch = real; }
});

function ahead({ now }) {
  const at = SRC.indexOf('  let fedAhead = null;'), end = SRC.indexOf('  const goNodeSite = async', at);
  assert.ok(at > 0 && end > at);
  const reads = [];
  const ctx = vm.createContext({ verifiedAt: new Map([['aa', 'https://in.example'], ['bb', 'https://out.example']]), FED_AHEAD_MS, Date: { now }, reads, console });
  vm.runInContext(`let checkedCensus = { height: 1 }, censusKeys = new Set(['aa']), federationAhead = () => {}, answer = 'invite';
    const readFederation = async (nodes) => { reads.push(nodes); return answer; };
    ${SRC.slice(at, end)}
    this.start = () => federationAhead(); this.take = () => federationForHandover(['https://in.example']); this.census = (c) => { checkedCensus = c; }; this.says = (a) => { answer = a; };`, ctx);
  return { ctx, reads };
}

test('#5989 the federation is read beside the sign-in, from census nodes only, and read again when old, empty or of another census', async () => {
  let t = 1000; const mk = () => { t = 1000; return ahead({ now: () => t }); };
  let x = mk(); x.ctx.start();
  assert.deepEqual([...x.reads[0]], ['https://in.example'], 'a host outside the checked census is not asked');
  assert.equal(await x.ctx.take(), 'invite'); assert.equal(x.reads.length, 1, 'the read beside the sign-in is the one used');
  t += FED_AHEAD_MS; await x.ctx.take(); assert.equal(x.reads.length, 2, 'too old: read again');
  x = mk(); x.ctx.start(); x.ctx.census({ height: 2 }); await x.ctx.take(); assert.equal(x.reads.length, 2, 'a newer census: read again');
  x = mk(); x.ctx.says(null); x.ctx.start(); await x.reads[0]; await wait(1); x.ctx.says('later'); assert.equal(await x.ctx.take(), 'later', 'none found: read again');
});

const go = () => { const at = SRC.indexOf('const goNodeSite = async ({ skipped = false } = {}) => {'); return SRC.slice(at, SRC.indexOf('\n  const signed = ', at)); };
const lineOf = (start) => { const at = SRC.indexOf(start); assert.ok(at > 0, start); return SRC.slice(at, SRC.indexOf('\n', at)); };   // the page's own
async function move({ bad = null, newWalletMs = 0 }) {
  const assigned = [], stopped = [], sealed = []; let now = 0, most = 0;
  const ctx = vm.createContext({
    checked: { base: 'https://n.example', bundle: 'b1', files: new Map([['verify-sw.js', { sha256: 's', size: 1 }], ['verify-sw.html', { sha256: 's', size: 1 }]]), listText: '', release: {} },
    picked: { endpoint: 'https://n.example', node: '11'.repeat(32) }, crumb() {}, progress() {}, say() {}, $: () => ({}), stateOk() {}, stateBad: (m) => stopped.push(m),
    EVIDENCE_SLACK: 1, SIGNED_FILES_REQUIRED: true, SERVED_FILE_NOTICE: '', reportServed() {},
    signedFile: async (url) => { now++; most = Math.max(most, now); await wait(url === bad ? 40 : 10); now--; return { bytes: new Uint8Array(1), got: url === bad ? 'x' : 's', signed: { ok: true, tuple: {} } }; },
    fetch: async () => ({ ok: false }), federationForHandover: async () => 'invite', getJson: async () => null, get: async () => null,
    pocketForNode: async () => ({ on: true, round: '00'.repeat(32), protocol: 42 }), pocket: { on: true, prepare: async (o) => { sealed.push(o); return { ok: true }; }, handover: () => ({}) },
    fedsRead: [], store: { get: () => null, set() {} }, keptFederation: ({ pick }) => ({ federation: pick, before: null, keep: pick }), POCKET_RUNS_KEY: 'k', LAST_FEDERATION_KEY: 'l.', walletSays: async () => ({ on: true, note: null }), pocketSaid: { tell: async () => true }, POCKET_PAUSED: [], isChromium: () => true, pocketAsked: true, inviteFederationId: () => null, takesDeposits: () => true, POCKET_SWITCH: { testnet4: 'asked' },
    pageCurve: { pointX: (x) => x }, identitySecretFor: (x) => x, handoverWallet: () => ({}), verifiedAt: new Map(), unsafe: new Set(), walletNodes: () => [], nwc: null, justCreated: false, seed: new Uint8Array(1), hex: () => '', W: { walletMarkOf: () => '00'.repeat(32) }, hostName: String, nodeName: String, T() {},
    location: { origin: '', pathname: '', search: '' }, setTimeout, console, TextEncoder, sha256: async () => 's',
    document: { createElement: () => ({ click() { assigned.push(this.href); }, remove() {} }), body: { appendChild() {} } },   // kanban #6937: the move is a link's
  });
  vm.runInContext(`let newWalletMs = ${newWalletMs}, seedMade = 'w', madeAgain = false;\n${lineOf('const madeNow = ')}\n${lineOf('const takeNewWallet = ')}\n${lineOf('const toNode = ')}\n${go()}\nthis.goNodeSite = goNodeSite; this.marked = () => newWalletMs;`, ctx);
  await ctx.goNodeSite();
  return { assigned, stopped, sealed, most, marked: ctx.marked() };
}

test('#5989 the four guard files are checked at once; one that is not the signed one stops the move before the wallet is sealed', async () => {
  const good = await move({});
  assert.equal(good.most, 4);
  assert.equal(good.assigned.length, 1); assert.equal(good.sealed.length, 1);
  for (const f of ['app/b1/verify-sw.js', 'app/b1/verify-sw.html', 'site/verify-sw.js', 'site/verify-sw.html']) {
    const r = await move({ bad: `https://n.example/${f}` });
    assert.deepEqual([r.assigned.length, r.sealed.length, r.stopped.length], [0, 0, 1], f);
  }
});

test('#6019 a wallet made just now is marked in its first hand-over, once; one from longer ago is not, and a stopped move keeps the mark', async () => {
  const at = Date.now(), fresh = await move({ newWalletMs: at }); assert.equal(fresh.sealed[0].federation, 'invite'); assert.ok(fresh.sealed[0].made >= at); assert.equal(fresh.marked, 0, 'used up');
  for (const ms of [0, at - 1000000]) assert.ok(!('made' in (await move({ newWalletMs: ms })).sealed[0]));
  assert.equal((await move({ newWalletMs: at, bad: 'https://n.example/site/verify-sw.js' })).marked, at);
});
