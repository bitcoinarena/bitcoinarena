// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A NODE STARTED FROM ITS ENV AND A SERIES FILE, AS THE UNITS START IT (plan comment 249, Go 2026-10-05).
// `node src/main.js 0 <store>` runs as a child process on port 0 (the bound port read from its first line), with
// ARENA_SERIES_FILE, ARENA_ATTACH_PROOF_DIR and ARENA_DONATION_NETWORK=regtest; the chain half gives it a fake bitcoind (JSON-RPC
// with a cookie file) serving a short mined chain that holds the node's bond and the round's publication.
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
import { NETWORK_ID_REGTEST, NETWORK_ID_TESTNET4 } from '../../arena-protocol/src/genesis-ids.js';
import { genesisFor } from '../../arena-protocol/src/genesis.js';
import { donationSetId as idOfDonationSet } from '../../arena-protocol/src/donation.js';
import { TEST_DONATION_SET_TESTNET4 } from '../../arena-protocol/src/test-donation-sets.js';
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
import { deriveCensus, censusFirstBlock } from '../../arena-protocol/src/census.js';
import { bondTransaction } from '../../arena-protocol/tools/bond.js';
import { chainOf, publicationOf } from '../../arena-protocol/tools/chainview.js';
import { NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
const NEXTBLOCK_REGISTRATION = new URL('../../nextblock/plugin/nextblock.js', import.meta.url).pathname;

const MAIN = new URL('../src/main.js', import.meta.url).pathname;
const CWD = new URL('..', import.meta.url).pathname;

const starting = new Set();   // the nodes of this file not up yet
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
  starting.add(child);
  const started = () => starting.delete(child);
  child.up.then(started, started);      // (a refusal test awaits `exited`, not `up`)
  return child;
}
const nodeKeyOf = (store) => { const db = openStore(store); const { pubkey } = nodeIdentity(db); db.close?.(); return pubkey; };
// the series running now and the next day's, both naming this node, with the 82 s run every 90 s series takes
function templates(nodeKey) {
  const base = { ...contractFor([nodeKey, b32(0x33)], 3000n, ['wss://r.example']), stakeMsat: 0n, blockTicks: RUN_82_TICKS, censusHeight: 900000 };
  const k = seriesIndexAt(NETWORK_ID_REGTEST, Date.now()) - 1;
  return [seriesTemplate(base, k), seriesTemplate(base, k + 1), seriesTemplate(base, k + 2)];
}
const line = (t, more = '') => `${toHex(encodeRoundContract(t))}${more ? ` ${more}` : ''}\n`;
const get = async (port, path) => { const r = await fetch(`http://127.0.0.1:${port}${path}`); return { status: r.status, body: r.headers.get('content-type')?.includes('json') ? await r.json() : await r.text() }; };

// THE SERIES FILE IS LOOKED AT ONCE A MINUTE (server.js seriesEveryMs, 60 s), here every 3 s (ARENA_SERIES_EVERY_MS, kanban #5830): two
// nodes run side by side so that one look shows both - an appended series taken, an unreadable file leaving the held series standing.
async function seriesFile() {
  const dir = mkdtempSync(join(tmpdir(), 'main-process-'));
  const store = join(dir, 'node.db'), store2 = join(dir, 'node2.db');
  const [a, b, c] = templates(nodeKeyOf(store));
  const [a2, b2] = templates(nodeKeyOf(store2));
  const file = join(dir, 'series.txt'), file2 = join(dir, 'series2.txt');
  const CUT = 5;
  writeFileSync(file, `# the series this node holds\n${line(a, 'count=960')}${line(b, `cut=${CUT}`)}`);
  writeFileSync(file2, `${line(a2)}${line(b2)}`);
  const proofs = join(dir, 'proofs');
  const env = { ARENA_DONATION_NETWORK: 'regtest', ARENA_FUND_FREE_ROUNDS: '1', ARENA_SERIES_EVERY_MS: '3000' };
  const child = startMain(store, { ...env, ARENA_SERIES_FILE: file, ARENA_ATTACH_PROOF_DIR: proofs });
  const other = startMain(store2, { ...env, ARENA_SERIES_FILE: file2 });
  try {
    const [port, port2] = await Promise.all([child.up, other.up]);
    const s = await get(port, '/series');
    assert.equal(s.status, 200);
    const listed = new Map(s.body.series.map((x) => [x.series, x]));
    assert.deepEqual([...listed.keys()].sort(), [toHex(seriesId({ ...a, seriesCount: 960 })), toHex(seriesId(b))].sort(), 'both series, by their ids');
    const cut = listed.get(toHex(seriesId(b)));
    assert.ok(cut.written <= CUT && (!cut.last || cut.last.index < CUT), `the cut series writes no round from index ${CUT}: ${JSON.stringify(cut)}`);
    assert.equal((await get(port2, '/series')).body.series.length, 2);
    // the reload, one look for both: a line appended to one file, an unreadable line to the other
    appendFileSync(file, line(c));
    appendFileSync(file2, line(a2, 'count=x'));
    let now = null;
    for (let i = 0; i < 300 && !now; i++) {
      await new Promise((r) => setTimeout(r, 250));
      const again = await get(port, '/series');
      if (again.body.series.some((x) => x.series === toHex(seriesId(c)))) now = again.body.series;
    }
    assert.ok(now, 'the appended series is served without a restart');
    assert.equal(now.length, 3);
    assert.match(child.out, /\[series\] [0-9a-f]{16}: taken from the series file without a restart/);
    for (let i = 0; i < 40 && !/the series file did not read/.test(other.err); i++) await new Promise((r) => setTimeout(r, 250));
    assert.match(other.err, /\[series\] the series file did not read: a series line names count=x, not count=N, cut=N, period=N, grid or creator=<signature> - the series held stay/);
    assert.equal((await get(port2, '/series')).body.series.length, 2, 'an unreadable file: the series held stay');
    // the launcher's proofs: absent at start, served once written, read again at every ask
    assert.equal((await get(port, '/headers')).status, 404);
    assert.equal((await get(port, '/bond')).status, 404);
    mkdirSync(proofs);
    writeFileSync(join(proofs, 'headers.bin'), Buffer.alloc(80, 7));
    writeFileSync(join(proofs, 'bond.json'), JSON.stringify({ txid: 'ab'.repeat(32), height: 101 }));
    const h = await fetch(`http://127.0.0.1:${port}/headers`);
    assert.equal(h.status, 200);
    assert.deepEqual(Buffer.from(await h.arrayBuffer()), Buffer.alloc(80, 7));
    assert.deepEqual((await get(port, '/bond')).body, { txid: 'ab'.repeat(32), height: 101 });
    writeFileSync(join(proofs, 'bond.json'), JSON.stringify({ txid: 'cd'.repeat(32), height: 102 }));
    assert.deepEqual((await get(port, '/bond')).body, { txid: 'cd'.repeat(32), height: 102 }, 'read again at the next ask');
    child.kill('SIGTERM');
    const e = await child.exited;
    assert.deepEqual([e.code, e.signal], [0, null], 'SIGTERM: exit 0');
    assert.ok(existsSync(store), 'the store stays');
  } finally { child.kill('SIGKILL'); other.kill('SIGKILL'); }
}

async function refusals() {
  const dir = mkdtempSync(join(tmpdir(), 'main-process-'));
  const store = join(dir, 'node.db');
  const [a] = templates(nodeKeyOf(store));
  const cases = [
    ['a line that is not a series', `${'ab'.repeat(40)}\n`, {}, /^ARENA_SERIES_FILE: a line is not a series: /],
    ['count=x', line(a, 'count=x'), {}, /^ARENA_SERIES_FILE: a line is not a series: a series line names count=x, not count=N, cut=N, period=N, grid or creator=<signature>$/],
    ['a donation network of mainnet', line(a), { ARENA_DONATION_NETWORK: 'mainnet' }, /^mainnet seats start only after the mainnet switch-on \(kanban #5364\)$/],
    ['a donation network of signet', line(a), { ARENA_DONATION_NETWORK: 'signet' }, /^ARENA_DONATION_NETWORK is regtest or testnet4, not signet$/],
  ];
  for (const [name, text, env, why] of cases) {
    const file = join(dir, `${name.replace(/\W+/g, '-')}.txt`);
    writeFileSync(file, text);
    const child = startMain(store, { ARENA_SERIES_FILE: file, ARENA_DONATION_NETWORK: 'regtest', ...env });
    const e = await child.exited;
    assert.equal(e.code, 2, `${name}: exit 2`);
    assert.match(child.err.trim().split('\n').pop(), why, name);
    assert.doesNotMatch(child.out, /arena-node on http/, `${name}: never bound`);
  }
}

// ---- THE CHAIN HALF: a fake bitcoind serving a mined chain of 61 blocks - the round's two bonds at 20, its publication at 21,
// its census at 33 (so the node's 2016-block lookback starts at 0), its beacon at 36 (the first block whose median time
// passes committee time: blocks 0..30 at the committee second, one second a block after) - and every call logged.
function blockBytes(b) {
  const n = b.transactions.length;
  return Buffer.concat([Buffer.from(b.header), Buffer.from([n]), ...b.transactions.map((t) => Buffer.from(t))]);
}
// `fake.serve(view)` swaps the chain it serves (growth, a reorg); `fake.failBlocks = true` fails every getblock,
// `fake.failHeaders = true` every getblockheader; a failed call is logged with `failed: true`;
// `fake.holdBlocks()` answers no getblock (`fake.holdBlocks('getblockheader')`: no header) until the function it returns is called;
// `fake.failTips = n` fails the next n getblockcount answers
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
  fake.failTips = 0;
  let held = null, heldMethod = null;
  fake.heldAsks = 0;
  fake.holdBlocks = (method = 'getblock') => { let open; heldMethod = method; held = new Promise((r) => { open = r; }); return () => { held = null; open(); }; };
  const srv = createServer((req, res) => { let body = ''; req.on('data', (d) => { body += d; }).on('end', () => {
    const authed = req.headers.authorization === `Basic ${Buffer.from(cookie).toString('base64')}`;
    if (!authed) { calls.push({ method: null, params: [], authed, atMs: Date.now() }); res.writeHead(401); return res.end(); }
    // A BATCH (JSON-RPC, as bitcoind takes it): the node reads its chain views in batches since #1968 (chain-rpc.js call.batch) -
    // each call answered as one, in one array (kanban #2915: this fake took single calls only, so no view was ever read)
    const parsed = JSON.parse(body);
    const answer = () => res.end(JSON.stringify(Array.isArray(parsed) ? parsed.map((one) => answerOne(one)) : answerOne(parsed)));
    if (!(held && [parsed].flat().some((one) => one.method === heldMethod))) return answer();
    fake.heldAsks++;   // a held call is logged in `calls` only once it is answered
    return held.then(answer);
  }); });
  function answerOne({ id, method, params = [] }) {
    calls.push({ method, params, id, authed: true, atMs: Date.now() });   // `id`: the reader's label (kanban #3541: 'departure' for the anchor scan)
    if ((method === 'getblock' && fake.failBlocks) || (method === 'getblockheader' && fake.failHeaders)) {
      calls[calls.length - 1].failed = true;
      return { id, result: null, error: { code: -1, message: `the fake fails ${method === 'getblock' ? 'block' : 'header'} reads` } };
    }
    if (method === 'getblockcount' && fake.failTips > 0) { fake.failTips--; return { id, result: null, error: { code: -1, message: 'the fake fails a tip read' } }; }
    const at = (hash) => byHash.get(String(hash));
    // a height this chain does not have, as bitcoind answers it (case (i)'s chain begins above 0)
    if (method === 'getblockhash' && !view.blocks[params[0] - view.firstHeight]) return { id, result: null, error: { code: -8, message: 'Block height out of range' } };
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

// THE ROUND AND ITS CHAIN: the node's key and a second one, each bonded at 20; the round's publication at 21; census 33.
// THE CENSUS IS THE SHORT CHAIN'S TIP (kanban #5850): at 40 a view read to tip 33 ended below it, and POST /round answered 409
// "that chain ends at height 33, before this round's census height 40" for good. The 202 of (a), (b), (d) and (e) came only when the
// POST was answered before the view was read ("no chain view"), which a loaded runner lost.
// `build({ length, branchFrom })` mines `length` blocks - from `branchFrom` on, another branch (other coinbases, so other
// headers) - blocks 0..30 at the committee second and one second a block after, so the beacon is block 36 on either branch.
// `committeePast`: the round's committee time 20 s ago - a round posted ahead of its beacon, which the node's sweep assigns
// only once committee time has passed (server.js: assign posted rounds, every 5 s)
// `census`: the round's census height; above the short chain's tip for (h)
// `testnet4: { first }` (for (i)): a testnet4 round on a chain whose first block is `first` - only there does a census read from a
// block above 0. The bonds are at the census's first block + 20, and the clock runs from census - 10, so the beacon is census - 4
function chainFixture(prefix, { committeePast = false, census: CENSUS = 33, testnet4 = null } = {}) {
  const network = testnet4 ? 'testnet4' : 'regtest';
  const first = testnet4 ? testnet4.first : 0;
  const readFrom = censusFirstBlock(CENSUS, network);
  const [bondsAt, quietTo] = testnet4 ? [readFrom + 20, CENSUS - 10] : [20, 30];
  const g = genesisFor(network);
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const store = join(dir, 'node.db');
  const keys = [nodeKeyOf(store), schnorr.getPublicKey(b32(0x44))];
  const ahead = presentDay({ ...contractFor(keys, 3000n, ['wss://r.example']), stakeMsat: 0n, censusHeight: CENSUS,
    ...(testnet4 ? { networkId: NETWORK_ID_TESTNET4, donationSetId: idOfDonationSet(TEST_DONATION_SET_TESTNET4.recipients) } : {}) }, Date.now() + 600000);
  const shift = committeePast ? BigInt(Date.now() - 20000) - ahead.committeeTimeMs : 0n;
  const drafted = { ...ahead, committeeTimeMs: ahead.committeeTimeMs + shift, startTimeMs: ahead.startTimeMs + shift, entryCloseMs: ahead.entryCloseMs + shift };
  const committeeSec = Math.floor(Number(drafted.committeeTimeMs) / 1000);
  const bonds = keys.map((key, i) => bondTransaction({
    nodePubkey: key, operatorId: `operator${i}`, protocolVersions: [1], hostedGames: [NEXTBLOCK_GAME_ID], roles: ['game', 'settlement'], endpoint: `ws://node${i}`,
    region: 'eu-west', capacityClass: 1, softwareHash: b32(2), settlementCapabilities: 0, lightningCapabilities: 0,
    bondTxid: new Uint8Array(32), bondVout: 0, bondScriptTemplateVersion: 1, payoutPubkey: b32(3), guardianOf: [], timestamp: 1788700000000n,
  }, { previousTxid: b32(0xa0 + i), previousVout: 0, network, outputKey: bondFor(key, { maturity: g.bondMaturity, set: g.arbitrationKeys }) }));
  // every block opens with a coinbase-shaped transaction (the node reads no block without one); its value carries the height
  // and the branch, so another branch is other transactions and other headers
  const coinbase = (h, branch) => serializeSpend({ inputs: [{ txid: new Uint8Array(32), vout: 0xffffffff, sequence: 0xffffffff, script: Uint8Array.from([2, h, branch]) }],
    outputs: [{ value: 5000000000n + BigInt(h) + 1000000n * BigInt(branch), script: Uint8Array.from([0x51]) }], witnesses: [[new Uint8Array(32)]] });
  const build = (contract, { length = 61, branchFrom = Infinity } = {}) => chainOf(Array.from({ length }, (_, i) => first + i).map((h) => ({ transactions: [coinbase(h, h >= branchFrom ? 1 : 0),
    ...(h === bondsAt ? bonds : h === bondsAt + 1 && contract ? [publicationOf(contract)] : [])] })), first, { timeOf: (i) => committeeSec + Math.max(0, first + i - quietTo) });
  // the census these bonds derive, over the blocks the node reads (the census's first block .. the census height)
  const pre = build(null, { length: Math.max(61, CENSUS + 1 - first) });
  const byTxid = new Map(bonds.map((raw) => [toHex(parseTransaction(raw).txid), raw]));
  const census = deriveCensus({ firstHeight: readFrom, blocks: pre.blocks.slice(readFrom - first, CENSUS + 1 - first) }, { contract: decodeRoundContract(encodeRoundContract(drafted)),
    bond: bondSetFor(network), resolve: (e) => { const raw = byTxid.get(toHex(e.txid)); return raw ? { transaction: raw } : null; } });
  assert.ok(census.ok, census.why);
  const contract = { ...drafted, censusRoot: census.root };
  const cookie = join(dir, '.cookie');
  writeFileSync(cookie, '__cookie__:s3cret');
  const named = (view) => beaconFromChain(contract, { headers: view.blocks.map((b) => b.header), firstHeight: first });
  return { dir, store, contract, cookie, CENSUS, readFrom, build: (o) => build(contract, o), named, rid: toHex(roundId(contract)),
    env: (btc) => ({ ARENA_BITCOIND_URL: btc.url, ARENA_BITCOIND_COOKIE: cookie, ARENA_DONATION_NETWORK: network, ARENA_FUND_FREE_ROUNDS: '1' }) };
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
// kanban #7568: AN EVENT WAITED FOR, with no deadline of its own - a starved seat can miss its 10 s connect to bitcoind and rest a minute
// before it reads. The node ending, or the test's own timeout, ends a wait for what never comes.
const seen = async (what, child, signal, fn) => {
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (child.exitCode !== null || signal.aborted)
      throw new Error(`${what}: not seen before ${signal.aborted ? 'the test timed out' : `main.js ended (${child.exitCode})`}: ${child.err.trim().split('\n').slice(-3).join(' | ')}`);
    await new Promise((r) => setTimeout(r, 250));
  }
};
const ASSIGNED = (rid) => new RegExp(`\\[round\\] ${rid.slice(0, 16)} posted ahead: signer nodes assigned at its beacon`);
const heightsRead = (btc, view, since) => btc.calls.filter((c) => c.method === 'getblock' && c.atMs >= since).map((c) => byHashHeight(view, c.params[0]));

async function onAChain() {
  const f = chainFixture('main-chain-');
  const view = f.build();
  const named = f.named(view);
  assert.equal(named.height, 36, 'the fixture\'s beacon');
  const btc = await fakeBitcoind(view, '__cookie__:s3cret');
  const child = startMain(f.store, f.env(btc));
  try {
    const port = await child.up;
    let posted = null;
    for (let i = 0; i < 60; i++) {
      posted = await postRound(port, f.contract);
      if (posted.status === 201) break;
      await new Promise((res) => setTimeout(res, 500));
    }
    assert.equal(posted.status, 201, `POST /round ${posted.status}; node said: ${(child.out + child.err).trim().split('\n').slice(-6).join(' | ')}`);
    assert.ok(btc.calls.every((c) => c.authed), 'every call carried the cookie\'s credentials');
    assert.ok(btc.calls.some((c) => c.method === 'getblockcount'));
    const blocksRead = new Set(heightsRead(btc, view, 0));
    for (let h = 0; h <= f.CENSUS; h++) assert.ok(blocksRead.has(h), `the census read block ${h}`);
    const r = await randomness(port, f.rid);
    assert.deepEqual([r.status, r.height, r.hash], [200, '36', toHex(named.hash)], 'the beacon block\'s hash');
    child.kill('SIGTERM');
    assert.equal((await child.exited).code, 0);
  } finally { child.kill('SIGKILL'); await btc.close(); }
}

// (f) THE SAME CHAIN WITH THE ARENA INDEX ON (kanban #925 part 2 step 3): ARENA_ARENA_INDEX=1 reads every block once into the store's
// index, and the round's census is read from the index's proven partial view - the root the round names (derived from whole blocks
// above) is the one it gives, so POST /round is taken, and the beacon is the same block.
async function onAChainIndexed(t) {
  // kanban #7568: started once the other cases' nodes are up. Started together they starve a small machine past the seat's own 10 s connect
  // to bitcoind; the index then rests a minute, and the census reads the same blocks beside it
  do await new Promise((r) => setTimeout(r, 250)); while (starting.size);
  const f = chainFixture('main-index-');
  const view = f.build();
  const btc = await fakeBitcoind(view, '__cookie__:s3cret');
  const child = startMain(f.store, { ...f.env(btc), ARENA_ARENA_INDEX: '1', ARENA_ARENA_INDEX_EVERY_MS: '500' });
  try {
    const port = await child.up;
    await seen('the index read the chain', child, t.signal, async () => /\[index\] \d+ block\(s\) read, to 60 of 60/.test(child.out));
    const posted = await seen('POST /round answers 201', child, t.signal, async () => { const p = await postRound(port, f.contract); return p.status === 201 && p; });
    assert.equal(posted.status, 201);
    // the index says only the FIRST census it serves - another reader's census (the seat's own, at the tip less its depth: 54 here) can come
    // before the round's at 33; that the round's census read from the index is shown below: it read no block again
    assert.match(child.out, /\[index\] the census at \d+ read from the index: 0-\d+, 3 transaction\(s\) kept/);
    // every block was read once, by the index; the census read none again
    const reads = heightsRead(btc, view, 0);
    assert.equal(reads.length, new Set(reads).size, `a block read twice: ${reads.join(',')}`);
    const r = await randomness(port, f.rid);
    assert.deepEqual([r.status, r.height, r.hash], [200, '36', toHex(f.named(view).hash)]);
    child.kill('SIGTERM');
    assert.equal((await child.exited).code, 0);
  } finally { child.kill('SIGKILL'); await btc.close(); }
}

// (a) A VIEW READ SHORT OF ITS BEACON IS READ ON AS THE CHAIN GROWS (main.js:206-232): posted at tip 33, before beacon 36 -
// 202, stored and waiting, no randomness; the chain grows to 61 and within ~15 s the node reads only the new blocks, its
// roster assigns the round, and /randomness names block 36.
async function growTheChain() {
  const f = chainFixture('main-grow-', { committeePast: true });
  const full = f.build();
  const btc = await fakeBitcoind(f.build({ length: 34 }), '__cookie__:s3cret');
  const child = startMain(f.store, f.env(btc));
  try {
    const port = await child.up;
    // the first ask starts the read and is refused while there is no view; the next is the 202 once the short view is in
    const posted = await until('POST /round answers 202', 20000, async () => { const p = await postRound(port, f.contract); return p.status === 202 && p; });
    assert.equal(posted.status, 202, 'stored, awaiting the beacon');
    // the sweep asks for the round's view: read to the tip, 33, short of the beacon
    await until('the short view is read', 20000, async () => heightsRead(btc, full, 0).includes(33));
    const shortRead = new Set(heightsRead(btc, full, 0));
    assert.ok([...Array(34).keys()].every((h) => shortRead.has(h)) && !shortRead.has(34), 'the short view: blocks 0..33');
    const early = await randomness(port, f.rid);
    assert.equal(early.status, 409, 'no randomness yet');
    assert.match(early.text, /no randomness yet/);
    await new Promise((r) => setTimeout(r, 6000));
    assert.doesNotMatch(child.out, ASSIGNED(f.rid), 'not assigned while short of the beacon');
    const grownAt = Date.now();
    btc.serve(full);
    await until('the round assigned', 25000, async () => ASSIGNED(f.rid).test(child.out));
    const took = Date.now() - grownAt;
    const r = await randomness(port, f.rid);
    assert.deepEqual([r.status, r.height, r.hash], [200, '36', toHex(f.named(full).hash)], 'block 36\'s hash');
    const after = heightsRead(btc, full, grownAt);
    assert.ok(after.length > 0 && after.every((h) => h >= 34), `only the new blocks were read: ${after.join(',')}`);
    assert.ok([34, 35, 36].every((h) => after.includes(h)), `blocks 34..36, to the beacon: ${after.join(',')}`);
    child.kill('SIGTERM');                         // a clean exit writes the process's V8 coverage
    assert.equal((await child.exited).code, 0);
    return { took };
  } finally { child.kill('SIGKILL'); await btc.close(); }
}

// (b) BLOCKS THAT DO NOT LINK (main.js:227): read to 33 on one branch, then a chain whose blocks from 30 are another branch,
// grown to 61 - its block 34 does not link to the 33 the node holds, so the node reads the whole view again.
async function unlinked() {
  const f = chainFixture('main-unlink-', { committeePast: true });
  const other = f.build({ branchFrom: 30 });
  const btc = await fakeBitcoind(f.build({ length: 34 }), '__cookie__:s3cret');
  const child = startMain(f.store, f.env(btc));
  try {
    const port = await child.up;
    await until('POST /round answers 202', 20000, async () => (await postRound(port, f.contract)).status === 202);
    const mine = f.build();
    await until('the short view is read', 20000, async () => heightsRead(btc, mine, 0).includes(33));
    await new Promise((r) => setTimeout(r, 1000));
    const swappedAt = Date.now();
    btc.serve(other);
    await until('the round assigned on the other branch', 25000, async () => ASSIGNED(f.rid).test(child.out));
    const r = await randomness(port, f.rid);
    assert.deepEqual([r.status, r.height, r.hash], [200, '36', toHex(f.named(other).hash)], 'the other branch\'s block 36');
    assert.notEqual(toHex(f.named(other).hash), toHex(f.named(mine).hash), 'the branches differ at the beacon');
    const hashesAsked = btc.calls.filter((c) => c.method === 'getblockhash' && c.atMs >= swappedAt).map((c) => c.params[0]);
    for (let h = 0; h <= f.CENSUS; h++) assert.ok(hashesAsked.includes(h), `the whole view asked again: getblockhash ${h}`);
    const blocks = heightsRead(btc, other, swappedAt);
    assert.ok([30, 31, 32, 33].every((h) => blocks.includes(h)), `the other branch's 30..33 read: ${blocks.join(',')}`);
    child.kill('SIGTERM');                         // a clean exit writes the process's V8 coverage
    assert.equal((await child.exited).code, 0);
  } finally { child.kill('SIGKILL'); await btc.close(); }
}

// (c) A VIEW THAT DID NOT READ (main.js:244-247): every block read fails for half the rest. One "[chain] view ... did not read" line,
// no second read within the rest after it, then a good read and the round taken. The rest is 60 s; ARENA_BLOCK_REST_MS sets it (kanban #5830).
const REST_MS = 15000;
async function failedReads() {
  const f = chainFixture('main-fail-', { committeePast: true });
  const view = f.build();
  const btc = await fakeBitcoind(view, '__cookie__:s3cret');
  btc.failBlocks = true;
  // THE READERS THIS CASE IS ABOUT: the round's view, the census reads and the waiting list, which rest a minute after a failed block
  // read. Three readers read census past that minute by rule (hold: false), so they are kept out here: the day duty (2830fb8ee, #702
  // 2026-10-26, measured: held by old views' failed reads, the day's anchor census was never read), the census key (e2c28a68c, on regtest
  // from block 0 since 645f4f62a), and the hosting prober's daily anchor census (#3982, main.js:845: fires 60 s after start, before the
  // failed read's minute ends, reading blocks 0..10 with hold: false; ARENA_DUTY_DAY_MS: '10000' keeps its anchor past the fixture's tip)
  // AND THE DEPARTURE-ANCHOR SCAN (kanban #3541): it reads blocks 30 s after the start and every 60 s, labelled 'departure'; its own test is (g)
  const child = startMain(f.store, { ...f.env(btc), ARENA_DUTY_POST: 'off', ARENA_CENSUS_KEY_FIRST_HEIGHT: 'off', ARENA_DEPARTURE_SCAN: '0', ARENA_DUTY_DAY_MS: '10000', ARENA_BLOCK_REST_MS: String(REST_MS) });
  try {
    const port = await child.up;
    await postRound(port, f.contract);
    await until('the failure is logged', 10000, async () => /did not read/.test(child.err));
    // kanban #5148: time the rest from the fake bitcoind's failed block read, not from when this test saw the log line
    const firstFailed = btc.calls.filter((c) => c.method === 'getblock' && c.failed);
    assert.ok(firstFailed.length > 0, 'the failed block read was recorded by fake bitcoind');
    const failedAt = firstFailed[firstFailed.length - 1].atMs;
    const firstTry = btc.calls.filter((c) => c.method === 'getblock').length;
    setTimeout(() => { btc.failBlocks = false; }, REST_MS / 2);
    let assignedBy = null;
    // the sweep asks for the view every 5 s, and a launcher may post again: none of it reads within the rest
    try {
      // assigned either way once the view reads: a POST then answers 201 (assigned on the spot), or the sweep logs it
      assignedBy = await until('the round assigned after a good read', REST_MS + 35000, async () => {
        const p = await postRound(port, f.contract);
        return (p.status === 201 && 'POST /round 201') || (ASSIGNED(f.rid).test(child.out) && 'the sweep');
      });
    } catch (e) {
      const rd = btc.calls.filter((c) => c.method === 'getblock').slice(firstTry).map((c) => Math.round((c.atMs - failedAt) / 1000));
      const posts = [];
      throw new Error(`${e.message}; getblock after the failure at s: ${rd.slice(0, 5).join(',')}..${rd.slice(-3).join(',')} (${rd.length}); methods after: ${[...new Set(btc.calls.filter((c) => c.atMs > failedAt + REST_MS).map((c) => c.method))].join(',')}; out: ${child.out.trim().split('\n').slice(-3).join(' | ')}; err: ${child.err.trim().split('\n').slice(-3).join(' | ')}`);
    }
    const r = await randomness(port, f.rid);
    const reads = btc.calls.filter((c) => c.method === 'getblock').slice(firstTry);
    const inside = reads.filter((c) => c.atMs < failedAt + REST_MS - 1000);
    assert.equal(inside.length, 0, `no block read within ${REST_MS} ms of the failure (${inside.length})`);
    const nextRead = reads.length ? reads[0].atMs - failedAt : null;
    assert.ok(nextRead !== null && nextRead >= REST_MS - 1000, `the next read came ${nextRead} ms after the failure`);
    assert.deepEqual([r.status, r.height], [200, '36'], 'block 36 named');
    assert.equal((child.err.match(/\[chain\] view [0-9]+:[0-9]+:1 did not read: /g) || []).length, 1, 'exactly one "did not read" line');
    assert.match(child.err, /\[chain\] view 33:\d+:1 did not read: .*the fake fails block reads/);
    const tookMs = nextRead;
    const good = new Set(heightsRead(btc, view, failedAt + REST_MS - 1000));
    for (let h = 0; h <= 36; h++) assert.ok(good.has(h), `the good read: the whole view to the beacon, block ${h}`);
    void assignedBy;
    assert.equal(btc.calls.filter((c) => c.id === 'departure').length, 0, 'the scan is off: no departure read');
    child.kill('SIGTERM');                         // a clean exit writes the process's V8 coverage
    assert.equal((await child.exited).code, 0);
    return { tookMs, assignedBy };
  } finally { child.kill('SIGKILL'); await btc.close(); }
}
// (d) A RE-READ THAT FAILS PARTWAY (main.js:233, its .catch): as (a), but every getblock fails while the chain has grown. The
// node stays up, assigns nothing from the half read, and at its next look (~10 s on, VIEW_REREAD_MS) reads on and assigns.
async function reReadFails() {
  const f = chainFixture('main-reread-fail-', { committeePast: true });
  const full = f.build();
  const btc = await fakeBitcoind(f.build({ length: 34 }), '__cookie__:s3cret');
  // the departure-anchor scan off, as (c): its pass from height 0 is not the view's re-read (kanban #3541)
  const child = startMain(f.store, { ...f.env(btc), ARENA_DEPARTURE_SCAN: '0' });
  try {
    const port = await child.up;
    await until('POST /round answers 202', 20000, async () => (await postRound(port, f.contract)).status === 202);
    await until('the short view is read', 20000, async () => heightsRead(btc, full, 0).includes(33));
    btc.failBlocks = true;
    btc.serve(full);
    const failedRead = await until('a re-read meets a failing getblock', 25000, async () => btc.calls.find((c) => c.method === 'getblock' && c.failed));
    await new Promise((r) => setTimeout(r, 1500));
    assert.doesNotMatch(child.out, ASSIGNED(f.rid), 'nothing assigned from a half read');
    assert.equal((await fetch(`http://127.0.0.1:${port}/identity`)).status, 200, 'the node is up');
    btc.failBlocks = false;
    const healedAt = Date.now();
    await until('the round assigned at a later look', 30000, async () => ASSIGNED(f.rid).test(child.out));
    const tookMs = Date.now() - failedRead.atMs;
    assert.ok(tookMs >= 8000, `the next look came ${tookMs} ms after the failed read (VIEW_REREAD_MS 10 s)`);
    const after = heightsRead(btc, full, healedAt);
    assert.ok(after.length > 0 && after.every((h) => h >= 34), `read on from 34: ${after.join(',')}`);
    assert.equal(btc.calls.filter((c) => c.id === 'departure').length, 0, 'the scan is off: no departure read');
    const r = await randomness(port, f.rid);
    assert.deepEqual([r.status, r.height, r.hash], [200, '36', toHex(f.named(full).hash)]);
    child.kill('SIGTERM');                         // a clean exit writes the process's V8 coverage
    assert.equal((await child.exited).code, 0);
    return { tookMs };
  } finally { child.kill('SIGKILL'); await btc.close(); }
}

// (g) THE DEPARTURE-ANCHOR SCAN, ON BY DEFAULT (kanban #2612, #3541): its reads carry the label 'departure' (the request id), the chain
// view's never do, and one pass reads at most 64 blocks - on a 100-block chain the first pass (30 s after the start, here 10 s:
// ARENA_FIRST_PULL_MS, kanban #5830) reads 0..63, each once
async function departureScan() {
  const f = chainFixture('main-departure-');
  const view = f.build({ length: 100 });
  const btc = await fakeBitcoind(view, '__cookie__:s3cret');
  const child = startMain(f.store, { ...f.env(btc), ARENA_FIRST_PULL_MS: '10000' });
  try {
    await child.up;
    const startedAt = Date.now();
    const first = await until('the scan reads', 25000, async () => btc.calls.find((c) => c.id === 'departure'));
    assert.ok(first.atMs - startedAt >= 8333, `the first pass came ${first.atMs - startedAt} ms after the start (10 s; at least 25/30 of it, as the 30 s bound was)`);
    await new Promise((r) => setTimeout(r, 4000));
    const scan = btc.calls.filter((c) => c.id === 'departure');
    assert.deepEqual([...new Set(scan.map((c) => c.method))].sort(), ['getblock', 'getblockhash'], 'the scan reads blocks and their hashes');
    const blocks = scan.filter((c) => c.method === 'getblock').map((c) => byHashHeight(view, c.params[0]));
    assert.deepEqual(blocks, Array.from({ length: 64 }, (_, h) => h), 'one pass: 64 blocks at most, from height 0, each once');
    assert.ok(btc.calls.filter((c) => c.id !== 'departure' && c.method === 'getblock').every((c) => typeof c.id === 'number' || c.id === 'arena' || c.id === 'pending'),
      'no other reader carries the label (the view\'s: \'arena\' or a batch\'s number; GET /pending\'s: \'pending\')');
    child.kill('SIGTERM');
    assert.equal((await child.exited).code, 0);
  } finally { child.kill('SIGKILL'); await btc.close(); }
}

// (e) A BEACON REFRESH THAT FAILS (main.js:259, its .catch): /randomness asked before the beacon while every getblockheader
// fails - 409 "no randomness yet", the node up; healed and grown, /randomness names block 36.
async function refreshFails() {
  const f = chainFixture('main-refresh-fail-', { committeePast: true });
  const full = f.build();
  const btc = await fakeBitcoind(f.build({ length: 34 }), '__cookie__:s3cret');
  const child = startMain(f.store, f.env(btc));
  try {
    const port = await child.up;
    await until('POST /round answers 202', 20000, async () => (await postRound(port, f.contract)).status === 202);
    btc.failHeaders = true;
    // ONE BLOCK MORE (kanban #4147 / #3919): since the written-version floor (#4189) POST /round reads the round's census view - and with it
    // the beacon's header window - before it answers, so at an unchanged tip the refresh reads no header at all; a new block makes the
    // refresh (and the short view's re-read) ask for its header, which fails
    btc.serve(f.build({ length: 35 }));
    const askedAt = Date.now();
    const early = await randomness(port, f.rid);
    assert.equal(early.status, 409);
    assert.match(early.text, /no randomness yet/);
    await until('the refresh meets a failing getblockheader', 10000, async () => btc.calls.some((c) => c.method === 'getblockheader' && c.failed && c.atMs >= askedAt));
    await new Promise((r) => setTimeout(r, 1000));
    assert.equal((await fetch(`http://127.0.0.1:${port}/identity`)).status, 200, 'the node is up');
    assert.equal((await randomness(port, f.rid)).status, 409, 'still no randomness, still answering');
    btc.failHeaders = false;
    btc.serve(full);
    const r = await until('the healed chain names the beacon', 20000, async () => { const x = await randomness(port, f.rid); return x.status === 200 && x; });
    assert.deepEqual([r.height, r.hash], ['36', toHex(f.named(full).hash)]);
    child.kill('SIGTERM');
    assert.equal((await child.exited).code, 0);
  } finally { child.kill('SIGKILL'); await btc.close(); }
}

// (h) A CENSUS ABOVE THE SEAT'S TIP IS NOT YET, WHICHEVER COMES FIRST, THE POST OR THE VIEW (kanban #5936): census 40 on a chain
// that ends at 33. One round is posted while no block is answered (no view), a second of the same view once the seat says
// its view ends below the census: 202 both. The chain grows to 38 (past the beacon at 36, short of the census), then to 61:
// both are assigned with no restart. A round naming another census root is still the 409 it was.
async function censusAboveTip() {
  const f = chainFixture('main-census-ahead-', { committeePast: true, census: 40 });
  const full = f.build();
  const btc = await fakeBitcoind(f.build({ length: 34 }), '__cookie__:s3cret');
  const child = startMain(f.store, f.env(btc));
  const committee = async (port, rid) => { const r = await fetch(`http://127.0.0.1:${port}/committee?round=${rid}`); return { status: r.status, text: await r.text() }; };
  try {
    const port = await child.up;
    const sibling = { ...f.contract, publicationRelays: ['wss://r2.example'] };
    const siblingRid = toHex(roundId(sibling));
    const release = btc.holdBlocks();
    const beforeView = await postRound(port, f.contract);
    assert.equal(beforeView.status, 202, `posted before the view was read: ${beforeView.text}`);
    release();
    await until('the seat says its view ends below the census', 20000, async () => /ends at height 33, before this round's census height 40/.test((await committee(port, f.rid)).text));
    const afterView = await postRound(port, sibling);
    assert.equal(afterView.status, 202, `posted after the view was read: ${afterView.text}`);
    btc.serve(f.build({ length: 39 }));
    await until('the view read on to 38', 30000, async () => /ends at height 38, before this round's census height 40/.test((await committee(port, f.rid)).text));
    btc.serve(full);
    // each ask for the committee asks for the view, so its next read starts as soon as it may; the sweep then assigns
    await until('both rounds assigned', 30000, async () => { await committee(port, f.rid); return ASSIGNED(f.rid).test(child.out) && ASSIGNED(siblingRid).test(child.out); });
    assert.deepEqual([(await committee(port, f.rid)).status, (await committee(port, siblingRid)).status], [200, 200]);
    const refused = await postRound(port, { ...f.contract, censusRoot: b32(9) });
    assert.equal(refused.status, 409);
    assert.match(refused.text, /names census root/);
    child.kill('SIGTERM');
    assert.equal((await child.exited).code, 0);
  } finally { child.kill('SIGKILL'); await btc.close(); }
}

// (i) A TIP BELOW THE FIRST BLOCK THE CENSUS READS IS NOT YET EITHER (kanban #5936 round 2, a seat still syncing): a testnet4
// census 3000 reads from block 984, and the chain ends at 983. One round is posted before the seat has looked at its chain, a
// second of the same view after it has: 202 both (the second was 409 "a chain view is at least one block", from a view of no
// blocks kept for good). The chain grows to 3021: both are assigned with no restart.
async function tipBelowFirstBlock() {
  const CENSUS = 3000, BELOW = 434;   // 434 blocks below the census's first: the beacon's window of 400 headers is on the chain
  const f = chainFixture('main-below-first-', { committeePast: true, census: CENSUS, testnet4: { first: censusFirstBlock(CENSUS, 'testnet4') - BELOW } });
  const full = f.build({ length: BELOW + CENSUS + 22 - f.readFrom });
  const btc = await fakeBitcoind(f.build({ length: BELOW }), '__cookie__:s3cret');
  const child = startMain(f.store, f.env(btc));
  const committee = async (port, rid) => { const r = await fetch(`http://127.0.0.1:${port}/committee?round=${rid}`); return { status: r.status, text: await r.text() }; };
  try {
    const port = await child.up;
    const sibling = { ...f.contract, publicationRelays: ['wss://r2.example'] };
    const siblingRid = toHex(roundId(sibling));
    // no header answered: a view read that asks for its beacon first, as every one did, does not land
    const release = btc.holdBlocks('getblockheader');
    const beforeLook = await postRound(port, f.contract);
    assert.equal(beforeLook.status, 202, `posted before the seat looked at its chain: ${beforeLook.text}`);
    release();
    // what the seat makes of its chain is settled a second after it asks the tip again (a read of no blocks asks nothing more)
    const released = Date.now();
    await until('the seat asked its chain\'s tip', 20000, async () => { await committee(port, f.rid); return btc.calls.some((c) => c.method === 'getblockcount' && c.atMs >= released); });
    await new Promise((r) => setTimeout(r, 1000));
    assert.equal((await committee(port, f.rid)).status, 409);
    const afterLook = await postRound(port, sibling);
    assert.equal(afterLook.status, 202, `posted after the seat looked at its chain: ${afterLook.text}`);
    assert.doesNotMatch(child.err, /did not read/);
    btc.serve(full);
    await until('both rounds assigned', 60000, async () => { await committee(port, f.rid); return ASSIGNED(f.rid).test(child.out) && ASSIGNED(siblingRid).test(child.out); });
    assert.deepEqual([(await committee(port, f.rid)).status, (await committee(port, siblingRid)).status], [200, 200]);
    // a view of no blocks from anything else is still refused, and not as "not yet": the census itself says so
    const none = deriveCensus({ firstHeight: f.readFrom, blocks: [] }, { contract: f.contract, bond: bondSetFor('testnet4'), resolve: () => null });
    assert.deepEqual([none.ok, none.why, none.beforeCensus], [false, 'that census cannot be scanned: a chain view is at least one block', undefined]);
    child.kill('SIGTERM');
    assert.equal((await child.exited).code, 0);
  } finally { child.kill('SIGKILL'); await btc.close(); }
}

// (j) A CHAIN THAT DROPS BELOW THE FIRST BLOCK WHILE ITS VIEW IS READ (kanban #5936 round 3, from the review of round 2): the
// shared tip says 984, the census's first block, and the exact tip asked after the beacon's refresh says 983. Headers are held so
// the read stops inside that refresh, and the chain is cut to 983 there. A round posted after that read is 202, not the 409 of a
// view of no blocks kept for good, and the chain grown past the census assigns both rounds with no restart.
async function tipDropsBelowFirstBlock() {
  const CENSUS = 3000, BELOW = 434;
  const f = chainFixture('main-drop-first-', { committeePast: true, census: CENSUS, testnet4: { first: censusFirstBlock(CENSUS, 'testnet4') - BELOW } });
  const full = f.build({ length: BELOW + CENSUS + 22 - f.readFrom });
  const btc = await fakeBitcoind(f.build({ length: BELOW + 1 }), '__cookie__:s3cret');
  const release = btc.holdBlocks('getblockheader');
  const child = startMain(f.store, f.env(btc));
  const committee = async (port, rid) => { const r = await fetch(`http://127.0.0.1:${port}/committee?round=${rid}`); return { status: r.status, text: await r.text() }; };
  try {
    const port = await child.up;
    const sibling = { ...f.contract, publicationRelays: ['wss://r2.example'] };
    const siblingRid = toHex(roundId(sibling));
    const first = await postRound(port, f.contract);
    assert.equal(first.status, 202, `posted while the view read waits on the beacon: ${first.text}`);
    await until('the view read asked its beacon\'s headers', 20000, async () => btc.heldAsks > 0);
    btc.serve(f.build({ length: BELOW }));
    const cut = Date.now();
    release();
    await until('the view read asked the exact tip', 20000, async () => btc.calls.some((c) => c.method === 'getblockcount' && c.atMs >= cut));
    await new Promise((r) => setTimeout(r, 1000));
    const after = await postRound(port, sibling);
    assert.equal(after.status, 202, `posted after the chain dropped below the first block: ${after.text}`);
    btc.serve(full);
    await until('both rounds assigned', 60000, async () => { await committee(port, f.rid); return ASSIGNED(f.rid).test(child.out) && ASSIGNED(siblingRid).test(child.out); });
    assert.deepEqual([(await committee(port, f.rid)).status, (await committee(port, siblingRid)).status], [200, 200]);
    child.kill('SIGTERM');
    assert.equal((await child.exited).code, 0);
  } finally { child.kill('SIGKILL'); await btc.close(); }
}

function byHashHeight(view, hash) {
  return view.blocks.findIndex((b) => toHex(Uint8Array.from(blockHashOf(b.header)).reverse()) === String(hash));
}

// (k) A FAILED TIP READ FAILS NO VIEW AND IS NOT KEPT (kanban #5936, from its review: the shared tip kept a rejected answer 5 s,
// so one failed getblockcount failed every waiting view and each rested a minute). Eight views wait on one tip read that fails:
// all are read. Then the chain reorganises and one view's check of it meets a failed tip read: the next view's asks again.
async function tipReadFails() {
  const f = chainFixture('main-tip-fails-', { committeePast: true });
  const btc = await fakeBitcoind(f.build(), '__cookie__:s3cret');
  // the background readers of the tip with a switch are off, as in (c), so that the failures below meet the views' asks
  const child = startMain(f.store, { ...f.env(btc), ARENA_DUTY_POST: 'off', ARENA_CENSUS_KEY_FIRST_HEIGHT: 'off', ARENA_DEPARTURE_SCAN: '0', ARENA_BALLOT_EVERY_MS: '3600000' });
  try {
    const port = await child.up;
    // a first round, and its beacon asked once: the eight share it, so their posts ask no tip of their own
    await postRound(port, f.contract);
    await until('the beacon held', 25000, async () => (await randomness(port, f.rid)).status === 200);
    // the shared tip is read again after 5 s without an ask. The node's own timers ask it too: had one renewed it just now, the views
    // would go past it, and the ask that fails below would be one view's own, whose failure is that view's (kanban #7717)
    const tips = () => btc.calls.filter((c) => c.method === 'getblockcount');
    for (let quiet = false, tries = 1; !quiet; tries++) {
      assert.ok(tries <= 5, 'the node asked the tip beside every refused post');
      await until('the shared tip old', 30000, async () => Date.now() - tips().at(-1).atMs > 5100);
      const before = tips().length;
      // POST /round asks a tip of its own for the version floor, kept 5 s: a refused post reads it now, so that no post below waits
      assert.match((await postRound(port, { ...f.contract, gameId: b32(7) })).text, /does not host game/);
      quiet = tips().length === before + 1;
    }
    const release = btc.holdBlocks('getblockcount');
    const rounds = Array.from({ length: 8 }, (_, i) => ({ ...f.contract, censusHeight: f.CENSUS - 1 - i }));
    const posting = Promise.all(rounds.map((c) => postRound(port, c)));
    await until('the views ask the tip', 20000, async () => btc.heldAsks > 0);
    // a post that reads the version floor's tip again (more than 5 s on) is answered only once released: not waited for
    await Promise.race([posting, new Promise((r) => setTimeout(r, 3000))]);
    btc.failTips = 1;
    release();
    await posting;
    const failures = () => child.err.match(/did not read: .*the fake fails a tip read/g)?.length ?? 0;
    const unread = async (c) => /no chain view/.test(await (await fetch(`http://127.0.0.1:${port}/committee?round=${toHex(roundId(c))}`)).text());
    await until('every view read or failed', 20000, async () => (await Promise.all(rounds.map(unread))).filter((x) => x).length === failures());
    assert.equal(failures(), 0, 'no view failed with the shared tip read');
    assert.equal(btc.failTips, 0, 'the failed tip read was answered');
    // THE FAILURE IS NOT KEPT FOR THE NEXT ASK: 10 s after their read the complete views are checked against the chain again, here
    // another branch from block 30. The first view's check meets a failed tip read and leaves it; the others, asked within the same
    // 5 s, read the tip again and one of them sees the branch.
    const ask = (c) => fetch(`http://127.0.0.1:${port}/committee?round=${toHex(roundId(c))}`);
    await new Promise((r) => setTimeout(r, 10100));
    // the node's own timers check views too: the failure is armed once no tip was read for 5 s, so the first view's check reads it
    await until('the shared tip old', 30000, async () => Date.now() - btc.calls.findLast((c) => c.method === 'getblockcount').atMs > 5100);
    btc.serve(f.build({ length: 62, branchFrom: 30 }));
    btc.failTips = 1;
    await ask(rounds[0]);
    await until('the first view\'s check asked the tip', 30000, async () => btc.failTips === 0);
    await new Promise((r) => setTimeout(r, 500));   // the node has the failure before the others ask
    await Promise.all(rounds.slice(1).map(ask));
    await until('a view asked after the failed read sees the reorganisation', 4000, async () => /is another on the chain now/.test(child.out));
    assert.doesNotMatch(child.out, new RegExp(`view ${rounds[0].censusHeight}:\\d+:\\d+: block \\d+ is another`), 'the failed read was the first view\'s');
    child.kill('SIGTERM');
    assert.equal((await child.exited).code, 0);
  } finally { child.kill('SIGKILL'); await btc.close(); }
}

// ONE PARENT, ITS CASES CONCURRENT: the series file's look, the failed read's rest and the first pull run side by side.
test('main.js as the units run it', { concurrency: true }, async (t) => {
  const took = {};
  await Promise.all([
    t.test('with a series file: both series listed, count and cut read, an appended line served without a restart, an unreadable file leaves the series held, the launcher\'s proofs read at every ask, SIGTERM exits 0', seriesFile),
    t.test('refused before it binds: a series line that is not a series, count=x, a donation network that is not regtest or testnet4', refusals),
    t.test('on a chain: POST /round makes the node read the census from bitcoind under the cookie, and GET /randomness answers the beacon block\'s hash', onAChain),
    t.test('(a) a view read short of its beacon: 202 and no randomness at tip 33; grown to 61, only the new blocks read, the round assigned, block 36 named', async () => { took.grow = (await growTheChain()).took; }),
    t.test('(b) blocks that do not link: another branch from 30, its 34 not on the 33 held - the whole view read again', unlinked),
    t.test('(c) a view that did not read: one "did not read" line, no read within its rest, then a good read and the round taken', async () => { const x = await failedReads(); took.fail = x.tookMs; took.failBy = x.assignedBy; }),
    t.test('(d) a re-read that fails partway: the node up, nothing assigned from the half read, read on and assigned at the next look', async () => { took.reread = (await reReadFails()).tookMs; }),
    t.test('(e) a beacon refresh that fails: /randomness 409 "no randomness yet", the node up; healed, block 36 named', refreshFails),
    t.test('(f) with ARENA_ARENA_INDEX=1: every block read once into the index, the census read from it, POST /round 201, block 36 named', onAChainIndexed),
    t.test('(h) a census above the tip: 202 posted before the view and after it; grown to 38 and then 61, both rounds assigned; another census root still 409', censusAboveTip),
    t.test('(i) a tip below the first block the census reads: 202 posted before the seat looked at its chain and after; grown past the census, both rounds assigned', tipBelowFirstBlock),
    t.test('(j) a chain that drops below the first block while its view is read (shared tip 984, exact tip 983): the round posted after is 202; grown past the census, both rounds assigned', tipDropsBelowFirstBlock),
    t.test('(k) one failed tip read: eight views waiting on it are all read, and a view\'s reorg check after it asks again', tipReadFails),
    t.test('(g) the departure-anchor scan: its reads labelled \'departure\', 64 blocks at most a pass', departureScan),
  ]);
  t.diagnostic(`grow: the beacon named ${took.grow} ms after the chain grew; failed read: the next read ${took.fail} ms after the failure, then assigned by ${took.failBy}; failed re-read: assigned ${took.reread} ms after it`);
});
