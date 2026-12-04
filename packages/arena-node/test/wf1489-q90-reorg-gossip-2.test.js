// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q90-reorg-gossip-2: A ROUND'S CHAIN VIEW IS NEVER READ AGAIN ONCE IT REACHED ITS BEACON, SO A REORG BELOW IT STALLS THE SEAT.
//
// main.js chainFor keeps one view per (census height, committee time, depth). A view read short of its beacon is read on as the chain
// grows (and read whole when the new blocks do not link); a view that reached its beacon's depth (`shortOfBeacon` false) is answered
// as it is for the life of the process. beacon-source.js (#727) does follow a reorg: every 30 s its tip window is read again, a held
// beacon whose height now holds another block is dropped and read again - so randomnessFor names the new branch's beacon while the
// round's view still holds the old branch's blocks. Roster.committeeFor checks the beacon against that view ("is it the block this
// node's own chain names?") and refuses it: the seat draws no committee for the round (GET /committee 409; no seating, PRESENT, close or
// settlement) until it restarts, while a seat that started after the reorg reads the new view and draws. Every seat that was running
// through the reorg is stuck the same way - the measured #727 branch (157901-157911, beacon 8 deep) is that case.
//
// SAFE: after the chain reorganised past the beacon, the seat follows it - its view and its beacon name the same block, and the round
// still has a committee here (GET /committee 200), as on a seat started after the reorg.
//
// The fake bitcoind, the round's chain and the process start are main-process.test.js's (copied: that file exports nothing).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore, nodeIdentity } from '../src/store.js';
import { contractFor, b32 } from './window-fixture.js';
import { RUN_82_TICKS } from '../tools/round-2of2.mjs';
import { encodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { seriesTemplate, seriesIndexAt, seriesId } from '../../arena-protocol/src/series.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { createServer } from 'node:http';
import { schnorr } from '@noble/curves/secp256k1.js';
import { presentDay } from './window-fixture.js';
import { bondFor } from './curve.js';
import { bondSetFor } from '../src/curve.js';
import { roundId, decodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { serializeSpend } from '../../arena-protocol/src/bond-spend.js';
import { blockHashOf } from '../../arena-protocol/src/chain.js';
import { medianTimePast, beaconFromChain } from '../../arena-protocol/src/beacon.js';
import { deriveCensus } from '../../arena-protocol/src/census.js';
import { bondTransaction } from '../../arena-protocol/tools/bond.js';
import { chainOf, publicationOf } from '../../arena-protocol/tools/chainview.js';
import { NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
const NEXTBLOCK_REGISTRATION = new URL('../../nextblock/plugin/nextblock.js', import.meta.url).pathname;

const MAIN = new URL('../src/main.js', import.meta.url).pathname;
const CWD = new URL('..', import.meta.url).pathname;

// A node process: resolves once it prints its address, with the port it bound
function startMain(store, env, { args } = {}) {
  const child = spawn(process.execPath, [MAIN, ...(args || ['0', store])], { cwd: CWD, env: { ...process.env, ARENA_BITCOIND_URL: '', ARENA_BITCOIND_COOKIE: '',
    ARENA_STAKE_LOCK_BIN: '', ARENA_FEDERATION_CLIENT_DIR: '',
    // AS THE UNITS WILL RUN IT: main.js names no game, the launcher names nextblock in ARENA_APPS
    ARENA_APPS: NEXTBLOCK_REGISTRATION, PATH: process.env.PATH.split(':').filter((d) => !/fedimint|patched/.test(d)).join(':'), ...env },
  stdio: ['ignore', 'pipe', 'pipe'] });
  child.out = ''; child.err = '';
  child.stdout.on('data', (d) => { child.out += d; });
  child.stderr.on('data', (d) => { child.err += d; });
  child.exited = new Promise((r) => child.on('exit', (code, signal) => r({ code, signal })));
  child.up = new Promise((resolve, reject) => {
    const look = setInterval(() => {
      const m = /arena-node on http:\/\/[^:]+:(\d+)/.exec(child.out);
      if (m) { clearInterval(look); resolve(Number(m[1])); }
    }, 50);
    child.exited.then((e) => { clearInterval(look); reject(new Error(`main.js exited ${e.code}: ${child.err.trim().split('\n').slice(-2).join(' | ')}`)); });
  });
  child.up.catch(() => {});      // a refusal test awaits `exited`, not `up`
  return child;
}
// passes committee time: blocks 0..30 at the committee second, one second a block after) - and every call logged.
const nodeKeyOf = (store) => { const db = openStore(store); const { pubkey } = nodeIdentity(db); db.close?.(); return pubkey; };
function blockBytes(b) {
  const n = b.transactions.length;
  return Buffer.concat([Buffer.from(b.header), Buffer.from([n]), ...b.transactions.map((t) => Buffer.from(t))]);
}
// `fake.serve(view)` swaps the chain it serves (growth, a reorg); `fake.failBlocks = true` fails every getblock,
// `fake.failHeaders = true` every getblockheader; a failed call is logged with `failed: true`
async function fakeBitcoind(view, cookie) {
  const calls = [];
  const display = (header) => toHex(Uint8Array.from(blockHashOf(header)).reverse());
  let byHash, tip;
  const fake = {};
  fake.serve = (v) => {
    view = v; tip = v.firstHeight + v.blocks.length - 1;
    byHash = byHash || new Map();
    v.blocks.forEach((b, h) => byHash.set(display(b.header), { b, h }));   // blocks of an older branch stay readable by hash
  };
  fake.serve(view);
  fake.failBlocks = false;
  fake.failHeaders = false;
  const srv = createServer((req, res) => { let body = ''; req.on('data', (d) => { body += d; }).on('end', () => {
    const authed = req.headers.authorization === `Basic ${Buffer.from(cookie).toString('base64')}`;
    if (!authed) { calls.push({ method: null, params: [], authed, atMs: Date.now() }); res.writeHead(401); return res.end(); }
    // A BATCH (JSON-RPC, as bitcoind takes it): the node reads its chain views in batches since #1968 (chain-rpc.js call.batch) -
    // each call answered as one, in one array (kanban #2915: this fake took single calls only, so no view was ever read)
    const parsed = JSON.parse(body);
    if (Array.isArray(parsed)) return res.end(JSON.stringify(parsed.map((one) => answerOne(one))));
    return res.end(JSON.stringify(answerOne(parsed)));
  }); });
  function answerOne({ id, method, params = [] }) {
    calls.push({ method, params, id, authed: true, atMs: Date.now() });   // `id`: the reader's label (kanban #3541: 'departure' for the anchor scan)
    if ((method === 'getblock' && fake.failBlocks) || (method === 'getblockheader' && fake.failHeaders)) {
      calls[calls.length - 1].failed = true;
      return { id, result: null, error: { code: -1, message: `the fake fails ${method === 'getblock' ? 'block' : 'header'} reads` } };
    }
    const at = (hash) => byHash.get(String(hash));
    const result = {
      getblockchaininfo: () => ({ chain: 'regtest', blocks: tip, headers: tip }),
      getblockcount: () => tip,
      getblockhash: () => display(view.blocks[params[0] - view.firstHeight].header),
      getblock: () => blockBytes(at(params[0]).b).toString('hex'),
      getblockheader: () => (params[1] === false ? toHex(at(params[0]).b.header)
        : { hash: params[0], height: at(params[0]).h, mediantime: medianTimePast(view.blocks.map((x) => x.header), 0, at(params[0]).h) }),
    }[method];
    return result ? { id, error: null, result: result() } : { id, result: null, error: { code: -32601, message: `no ${method}` } };
  }
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return Object.assign(fake, { url: `http://127.0.0.1:${srv.address().port}`, calls, close: () => new Promise((r) => srv.close(r)) });
}

// THE ROUND AND ITS CHAIN: the node's key and a second one, each bonded at 20; the round's publication at 21; census 40.
// `build({ length, branchFrom })` mines `length` blocks - from `branchFrom` on, another branch (other coinbases, so other
// headers) - blocks 0..30 at the committee second and one second a block after, so the beacon is block 36 on either branch.
// `committeePast`: the round's committee time 20 s ago - a round posted ahead of its beacon, which the node's sweep assigns
// only once committee time has passed (server.js: assign posted rounds, every 5 s)
function chainFixture(prefix, { committeePast = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const store = join(dir, 'node.db');
  const keys = [nodeKeyOf(store), schnorr.getPublicKey(b32(0x44))];
  const CENSUS = 40;
  const ahead = presentDay({ ...contractFor(keys, 3000n, ['wss://r.example']), stakeMsat: 0n, censusHeight: CENSUS }, Date.now() + 600000);
  const shift = committeePast ? BigInt(Date.now() - 20000) - ahead.committeeTimeMs : 0n;
  const drafted = { ...ahead, committeeTimeMs: ahead.committeeTimeMs + shift, startTimeMs: ahead.startTimeMs + shift, entryCloseMs: ahead.entryCloseMs + shift };
  const committeeSec = Math.floor(Number(drafted.committeeTimeMs) / 1000);
  const bonds = keys.map((key, i) => bondTransaction({
    nodePubkey: key, operatorId: `operator${i}`, protocolVersions: [1], hostedGames: [NEXTBLOCK_GAME_ID], roles: ['game', 'settlement'], endpoint: `ws://node${i}`,
    region: 'eu-west', capacityClass: 1, softwareHash: b32(2), settlementCapabilities: 0, lightningCapabilities: 0,
    bondTxid: new Uint8Array(32), bondVout: 0, bondScriptTemplateVersion: 1, payoutPubkey: b32(3), guardianOf: [], timestamp: 1788700000000n,
  }, { previousTxid: b32(0xa0 + i), previousVout: 0, outputKey: bondFor(key) }));
  // every block opens with a coinbase-shaped transaction (the node reads no block without one); its value carries the height
  // and the branch, so another branch is other transactions and other headers
  const coinbase = (h, branch) => serializeSpend({ inputs: [{ txid: new Uint8Array(32), vout: 0xffffffff, sequence: 0xffffffff, script: Uint8Array.from([2, h, branch]) }],
    outputs: [{ value: 5000000000n + BigInt(h) + 1000000n * BigInt(branch), script: Uint8Array.from([0x51]) }], witnesses: [[new Uint8Array(32)]] });
  const build = (contract, { length = 61, branchFrom = Infinity } = {}) => chainOf(Array.from({ length }, (_, h) => ({ transactions: [coinbase(h, h >= branchFrom ? 1 : 0),
    ...(h === 20 ? bonds : h === 21 && contract ? [publicationOf(contract)] : [])] })), 0, { timeOf: (h) => committeeSec + Math.max(0, h - 30) });
  // the census these bonds derive, over the blocks the node reads (0 .. the census height)
  const pre = build(null);
  const byTxid = new Map(bonds.map((raw) => [toHex(parseTransaction(raw).txid), raw]));
  const census = deriveCensus({ firstHeight: 0, blocks: pre.blocks.slice(0, CENSUS + 1) }, { contract: decodeRoundContract(encodeRoundContract(drafted)),
    bond: bondSetFor('regtest'), resolve: (e) => { const raw = byTxid.get(toHex(e.txid)); return raw ? { transaction: raw } : null; } });
  assert.ok(census.ok, census.why);
  const contract = { ...drafted, censusRoot: census.root };
  const cookie = join(dir, '.cookie');
  writeFileSync(cookie, '__cookie__:s3cret');
  const named = (view) => beaconFromChain(contract, { headers: view.blocks.map((b) => b.header), firstHeight: 0 });
  return { dir, store, contract, cookie, CENSUS, build: (o) => build(contract, o), named, rid: toHex(roundId(contract)),
    env: (btc) => ({ ARENA_BITCOIND_URL: btc.url, ARENA_BITCOIND_COOKIE: cookie, ARENA_DONATION_NETWORK: 'regtest', ARENA_FUND_FREE_ROUNDS: '1' }) };
}
const postRound = async (port, contract) => {
  const r = await fetch(`http://127.0.0.1:${port}/round`, { method: 'POST', body: encodeRoundContract(contract) });
  return { status: r.status, text: (await r.text()).slice(0, 200) };
};
const randomness = async (port, rid) => {
  const r = await fetch(`http://127.0.0.1:${port}/randomness?round=${rid}`);
  return r.status === 200 ? { status: 200, height: r.headers.get('x-height'), hash: toHex(new Uint8Array(await r.arrayBuffer())) } : { status: r.status, text: await r.text() };
};
const until = async (what, ms, fn) => { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error(`${what}: not within ${ms} ms`); await new Promise((r) => setTimeout(r, 250)); } };
const ASSIGNED = (rid) => new RegExp(`\\[round\\] ${rid.slice(0, 16)} posted ahead: signer nodes assigned at its beacon`);
function byHashHeight(view, hash) {
  return view.blocks.findIndex((b) => toHex(Uint8Array.from(blockHashOf(b.header)).reverse()) === String(hash));
}

test('q90-2: a reorg of the beacon block after the round\'s view was read leaves the seat with a committee on the chain\'s beacon', { timeout: 180000 }, async () => {
  const f = chainFixture('q90-reorg-');
  const view = f.build();
  const other = f.build({ branchFrom: 30, length: 62 });
  assert.notEqual(toHex(f.named(other).hash), toHex(f.named(view).hash), 'the branches differ at the beacon');
  const btc = await fakeBitcoind(view, '__cookie__:s3cret');
  const child = startMain(f.store, f.env(btc));
  try {
    const port = await child.up;
    await until('POST /round answers 201', 30000, async () => (await postRound(port, f.contract)).status === 201);
    const committee = async () => { const r = await fetch(`http://127.0.0.1:${port}/committee?round=${f.rid}`); return { status: r.status, text: r.status === 200 ? '' : await r.text() }; };
    const before = await until('a committee on the first branch', 30000, async () => { const c = await committee(); return c.status === 200 && c; });
    assert.equal(before.status, 200);
    const r0 = await randomness(port, f.rid);
    assert.deepEqual([r0.status, r0.hash], [200, toHex(f.named(view).hash)], 'the first branch\'s beacon');

    // THE REORG: from block 30 on, another branch, one block longer - the beacon (36) is another block now
    btc.serve(other);
    const r1 = await until('the seat names the new branch\'s beacon', 90000, async () => { const r = await randomness(port, f.rid); return r.status === 200 && r.hash === toHex(f.named(other).hash) && r; });
    console.log(`  FACTS: after the reorg /randomness names ${r1.hash.slice(0, 16)} at ${r1.height} (the chain's block 36)`);
    // give the view every chance to follow (main.js VIEW_REREAD_MS is 10 s)
    await new Promise((r) => setTimeout(r, 15000));
    const after = await committee();
    console.log(`  FACTS: GET /committee after the reorg: ${after.status} ${after.text.slice(0, 300)}`);
    assert.equal(after.status, 200, `the seat draws no committee for the round after the reorg: ${after.text}`);
  } finally { child.kill('SIGKILL'); await btc.close(); }
});
