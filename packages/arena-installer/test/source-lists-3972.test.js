// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE INSTALLER'S SOURCE LISTS (§25A.6, kanban #3972, #3924 step 7): "The installer's chain bridge, chain test and faucet addresses become
// lists of this table; one address of the developers may be in a list and may never be the only entry."
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultSources, sourceListRefusal, sourcesOf, editSources, electrumOf, electrumEntry, electrumServersOf, esplorasOf, chainTestListOf,
  faucetsOf, chainOperators, isDevelopers, hostOf, SOURCE_KINDS, ARENA_FAUCET } from '../src/source-lists.js';
import { TESTNET4_ELECTRUM } from '../src/chain-test.js';
import { ARENA_ESPLORA } from '../src/chain-bridge.js';
import { nodeState } from '../src/state.js';
import { createWizard, FAUCET_URL } from '../src/wizard.js';
import { main } from '../src/bitcoinarena.js';

const RELEASE = resolve(fileURLToPath(import.meta.url), '../../../..');
const ENV = {};

test('this release\'s lists: each passes its own rule, one address of the developers in each, and three other chain operators', () => {
  const d = defaultSources(ENV);
  for (const k of SOURCE_KINDS) {
    assert.equal(sourceListRefusal(k, d[k]), null, k);
    assert.equal(d[k].filter((x) => isDevelopers(hostOf(k, x))).length, 1, `${k}: one of the developers'`);
  }
  assert.equal(d.esplora[0], ARENA_ESPLORA);
  assert.equal(d.faucet[0], ARENA_FAUCET); assert.equal(ARENA_FAUCET, FAUCET_URL);
  assert.ok(chainOperators({}, ENV).length >= 3, `operators: ${chainOperators({}, ENV)}`);
  // the Electrum entries read back as the servers the bridge takes
  for (const e of TESTNET4_ELECTRUM) {
    const got = electrumOf(electrumEntry(e));
    assert.deepEqual([got.host, got.port, got.tls, !!got.ws, got.path || null], [e.host, e.port, e.tls !== false, !!e.ws, e.ws ? e.path : null]);
  }
  assert.deepEqual(electrumServersOf({}, ENV).map((x) => x.host), TESTNET4_ELECTRUM.map((x) => x.host));
  assert.equal(chainTestListOf({}, ENV).length, d.electrum.length + d.esplora.length);
  assert.deepEqual(faucetsOf({}, ENV).apis, [ARENA_FAUCET]);
  assert.equal(faucetsOf({}, ENV).pages.length, 3);
  assert.equal(defaultSources({ ARENA_FAUCET_URL: 'https://faucet.example.org/f' }).faucet[0], 'https://faucet.example.org/f', 'ARENA_FAUCET_URL first');
});

test('a list is never empty, names no source twice, at most one of the developers\' and never only theirs', () => {
  assert.match(sourceListRefusal('esplora', ['https://tn4.bitcoinarena.io/esplora']), /only the developers'.*never be the only entry/);
  assert.match(sourceListRefusal('electrum', ['wss://tn4.bitcoinarena.io/electrum', 'ssl://x.bitcoin-arena.io:50002', 'ssl://mempool.space:40002']), /2 addresses of the developers/);
  assert.match(sourceListRefusal('faucet', []), /empty/);
  assert.match(sourceListRefusal('esplora', ['ftp://x']), /no esplora source/);
  assert.match(sourceListRefusal('electrum', ['mempool.space:40002']), /no electrum source/);
  assert.match(sourceListRefusal('esplora', ['https://a.example/api', 'https://a.example/api/']), /twice/);
  assert.match(sourceListRefusal('relays', ['wss://r']), /no source list/);
  assert.equal(sourceListRefusal('faucet', ['https://tn4.bitcoinarena.io/faucet', 'page:https://mempool.space/testnet4/faucet']), null, 'a public page is another operator\'s entry');
  assert.equal(sourceListRefusal('esplora', ['https://blockstream.info/testnet4/api']), null, 'none of the developers\' is fine');
});

test('edits: add (at a place), remove, set, reset; an edit that leaves only the developers\' is refused; a saved list is read', () => {
  let s = {};
  let r = editSources(s, { op: 'add', kind: 'esplora', entries: ['https://esplora.example.net/testnet4/api'], at: 1 }, ENV);
  assert.equal(r.ok, true, r.why); s = { sources: r.sources };
  assert.equal(sourcesOf(s, ENV).esplora[0], 'https://esplora.example.net/testnet4/api');
  assert.equal(esplorasOf(s, ENV).length, 4);
  r = editSources(s, { op: 'set', kind: 'esplora', entries: ['https://tn4.bitcoinarena.io/esplora'] }, ENV);
  assert.equal(r.ok, false); assert.match(r.why, /never be the only entry/);
  r = editSources(s, { op: 'remove', kind: 'esplora', entries: ['https://nope.example/api'] }, ENV);
  assert.match(r.why, /does not name/);
  r = editSources({ sources: { electrum: ['wss://tn4.bitcoinarena.io/electrum', 'ssl://mempool.space:40002'] } }, { op: 'remove', kind: 'electrum', entries: ['ssl://mempool.space:40002'] }, ENV);
  assert.equal(r.ok, false, 'removing the last other operator is refused');
  r = editSources(s, { op: 'reset', kind: 'esplora' }, ENV);
  assert.equal(r.ok, true); assert.equal(r.sources.esplora, undefined);
  assert.deepEqual(sourcesOf({ sources: r.sources }, ENV).esplora, defaultSources(ENV).esplora);
  // a list written by hand that breaks the rule is not read: this release's list is
  assert.deepEqual(sourcesOf({ sources: { esplora: ['https://tn4.bitcoinarena.io/esplora'] } }, ENV).esplora, defaultSources(ENV).esplora);
  // the bridge's servers follow the node's list
  assert.deepEqual(electrumServersOf({ sources: { electrum: ['tcp://electrum.example.org:50001', 'ssl://mempool.space:40002'] } }, ENV).map((x) => `${x.host}:${x.port}:${x.tls}`),
    ['electrum.example.org:50001:false', 'mempool.space:40002:true']);
});

test('headless: bitcoinarena sources shows and edits the lists in state.json; the setup page\'s door does the same', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arena-sources-'));
  try {
    const home = join(root, 'n'), out = [], err = [];
    const io = { out: (l) => out.push(l), err: (l) => err.push(l) };
    assert.equal(await main(['sources'], { home, io }), 0);
    assert.ok(out.some((l) => /^esplora \(this release's list\):/.test(l)), out.join('\n'));
    assert.equal(await main(['sources', 'add', 'esplora', 'https://esplora.example.net/api', '--at', '2'], { home, io }), 0, err.join('\n'));
    assert.equal(nodeState(home).read().sources.esplora[1], 'https://esplora.example.net/api');
    assert.equal(await main(['sources', 'set', 'faucet', 'https://tn4.bitcoinarena.io/faucet'], { home, io }), 2);
    assert.match(err.at(-1), /never be the only entry/);
    const w = createWizard({ state: nodeState(home), release: RELEASE, seatPort: 1 });
    const got = await w['GET /api/sources']();
    assert.equal(got.sources.esplora[1], 'https://esplora.example.net/api');
    const r = await w['POST /api/sources']({ kind: 'faucet', op: 'add', entries: ['https://faucet.example.org/f'], at: 1 });
    assert.equal(r.ok, true, r.why);
    assert.equal(nodeState(home).read().sources.faucet[0], 'https://faucet.example.org/f');
    assert.equal((await w['POST /api/sources']({ kind: 'electrum', op: 'set', entries: ['wss://tn4.bitcoinarena.io/electrum'] })).ok, false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the faucets are tried in the list\'s order: one that does not answer is passed over for the next', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arena-faucets-'));
  try {
    const st = nodeState(join(root, 'n'));
    st.writeSecret('seed.hex', 'cc'.repeat(32));
    st.save({ roles: ['verify'], chain: { kind: 'core', url: 'http://x/' }, done: { chain: 1, roles: 1, apps: 1, seed: 1, owner: 1, reach: 1, service: 1 },
      sources: { faucet: ['https://tn4.bitcoinarena.io/faucet', 'https://faucet.example.org/f', 'page:https://mempool.space/testnet4/faucet'] } });
    const asked = [];
    const chainKit = { coinsOf: async () => ({ tip: 157544, coins: [] }), broadcast: async () => 'ef'.repeat(32) };
    const fetcher = async (url, init) => {
      if (init && init.method === 'POST') asked.push(url);
      if (url === 'https://tn4.bitcoinarena.io/faucet') throw new Error('the developers\' faucet is down');
      if (url === 'https://faucet.example.org/f') return new Response(JSON.stringify({ ok: true, txid: '34'.repeat(32), sats: JSON.parse(init.body).sats }));
      throw new Error('offline');
    };
    const w = createWizard({ state: st, release: RELEASE, seatPort: 1, chainKit, fetcher });
    const r = await w['POST /api/coins/auto']({});
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(asked.filter((u) => /faucet/.test(u)), ['https://tn4.bitcoinarena.io/faucet', 'https://faucet.example.org/f'], 'in order, and a page is never posted to');
    assert.equal(st.read().faucet.txid, '34'.repeat(32));
    const none = createWizard({ state: st, release: RELEASE, seatPort: 1, chainKit, fetcher: async () => { throw new Error('offline'); } });
    const no = await none['POST /api/coins/auto']({});
    assert.equal(no.ok, false); assert.equal(no.guided, true);
    assert.deepEqual(no.pages, ['https://mempool.space/testnet4/faucet']);
    assert.match(no.why, /tn4\.bitcoinarena\.io\/faucet: .*; https:\/\/faucet\.example\.org\/f: /);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
