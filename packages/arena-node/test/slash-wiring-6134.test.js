// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A NEW SEAT, STARTED AS main.js STARTS IT, READS A SPENT START THE CENSUS AT ITS TIP NAMES (kanban #6134): main.js keeps `heldStarts` beside its census and hands them on under the
// census keys that stand (censusSpentAt), server.js reads them behind the scan of those keys (spentAtTip), and the release run writes the row. The seat is the real process beside a
// Bitcoin node that is a list of mined blocks; nothing between main.js and the row is stood in for.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { bondTransaction } from '../../arena-protocol/tools/bond.js';
import { chainOf } from '../../arena-protocol/tools/chainview.js';
import { medianTimePast } from '../../arena-protocol/src/beacon.js';
import { bond3OutputKey, releaseLeaf, slashStartLeaf } from '../../arena-protocol/src/bond-script.js';
import { serializeSpend } from '../../arena-protocol/src/bond-spend.js';
import { blockHashOf } from '../../arena-protocol/src/chain.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { tweakPoint } from '../src/curve.js';

const b32 = (n) => new Uint8Array(32).fill(n), pk = (n) => schnorr.getPublicKey(b32(n)), display = (x) => toHex(Uint8Array.from(x).reverse());
const KEY = pk(3), panels = { panelA: [4, 5, 6].map(pk), panelB: [7, 8, 9].map(pk) }, BOND = 1_000_000n, MATURITY = 2000, TIP = 60;
const spend = (from, leaf, to, value) => serializeSpend({ inputs: [{ txid: parseTransaction(from).txid, vout: 0, sequence: 0xfffffffd }], outputs: [{ value, script: fromHex(`5120${toHex(pk(to))}`) }],
  witnesses: [[new Uint8Array(64), leaf, Uint8Array.from([0xc0, ...b32(9)])]] });
/** A template-3 bond of node `n` under `censusKey`, its start, and the release that spends the hold. */
function slashed(n, censusKey) {
  const nodeKey = pk(n), ownerKey = pk(n + 1);
  const bond = bondTransaction({ nodePubkey: nodeKey, operatorId: 'op', protocolVersions: [22], hostedGames: [NEXTBLOCK_GAME_ID], roles: ['game'], endpoint: 'ws://node', region: 'eu-west', capacityClass: 1, softwareHash: b32(2),
    settlementCapabilities: 0, lightningCapabilities: 0, bondTxid: b32(0), bondVout: 0, bondScriptTemplateVersion: 3, bondMaturityHeight: MATURITY, censusKey, ownerPubkey: ownerKey, payoutPubkey: pk(10), guardianOf: [],
    timestamp: 1788700000000n, guardianCapable: false, guardianEndpoint: '' },
  { previousTxid: b32(n), value: Number(BOND), network: 'regtest', outputKey: bond3OutputKey({ nodeKey, ownerKey, censusKey, bondMaturity: MATURITY }, { tweakPoint }).outputKey });
  const start = spend(bond, slashStartLeaf(nodeKey, censusKey), 11, BOND);
  return { bond, start, spent: spend(start, releaseLeaf({ ...panels, holdBlocks: 1 }), 12, BOND - 100_000n), id: display(parseTransaction(start).txid) };
}
// THE SEAT'S BOND UNDER THE NETWORK'S CENSUS KEY, started in block 40 and its hold spent in 45; before it a stranger's bond under a key of his own, started in 30 and spent in 35
const real = slashed(1, KEY), strangers = slashed(21, pk(23));
const at = { 20: [strangers.bond, real.bond], 30: [strangers.start], 35: [strangers.spent], 40: [real.start], 45: [real.spent] };
const coinbase = (h) => serializeSpend({ inputs: [{ txid: new Uint8Array(32), vout: 0xffffffff, sequence: 0xffffffff, script: Uint8Array.from([2, h, 0]) }], outputs: [{ value: 5_000_000_000n, script: Uint8Array.of(0x51) }], witnesses: [[new Uint8Array(32)]] });
const { blocks } = chainOf(Array.from({ length: TIP + 1 }, (_, h) => ({ transactions: [coinbase(h), ...(at[h] || [])] })));
const headers = blocks.map((b) => b.header), hashes = headers.map((h) => display(blockHashOf(h)));
const raw = new Map(blocks.flatMap((b) => b.transactions.map((x) => [display(parseTransaction(x).txid), toHex(x)])));

/** A Bitcoin node that has those blocks and no more: the calls main.js makes of it. `asked(txid)` is told each transaction read by itself. */
function bitcoind(asked) {
  const heightOf = (hash) => hashes.indexOf(hash);
  const rpc = { getblockcount: () => TIP, getblockhash: ([h]) => hashes[h], gettxout: () => null,
    getblock: ([hash]) => { const b = blocks[heightOf(hash)]; return Buffer.concat([b.header, Uint8Array.of(b.transactions.length), ...b.transactions]).toString('hex'); },
    getblockheader: ([hash, verbose]) => (verbose === false ? toHex(headers[heightOf(hash)]) : { hash, height: heightOf(hash), mediantime: medianTimePast(headers, 0, heightOf(hash)) }),
    getrawtransaction: ([txid]) => { asked(txid); return raw.get(txid); } };
  const one = ({ id, method, params = [] }) => { const result = rpc[method]?.(params); return result === undefined ? { id, result: null, error: { code: -8, message: method } } : { id, result, error: null }; };
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; }).on('end', () => { const call = JSON.parse(body); res.end(JSON.stringify(Array.isArray(call) ? call.map(one) : one(call))); });
  });
  return new Promise((done) => { server.listen(0, '127.0.0.1', () => done(server)); });
}

test('a seat with a new store, run as main.js runs it, reads the start of a hold already spent, and derives no census for a stranger\'s start under a key that never stood', { timeout: 60000 }, async (t) => {
  let read;
  const startRead = new Promise((done) => { read = done; }), node = await bitcoind((txid) => { if (txid === real.id) read(); });
  const dir = mkdtempSync(join(tmpdir(), 'wiring-6134-')), store = join(dir, 'node.db');
  writeFileSync(join(dir, 'cookie'), 'u:p');
  writeFileSync(join(dir, 'key0'), JSON.stringify({ publicKey: toHex(KEY), holders: [toHex(pk(13))], threshold: 1 }));
  const seat = spawn(process.execPath, [new URL('../src/main.js', import.meta.url).pathname, '0', store], { cwd: new URL('..', import.meta.url).pathname, stdio: 'ignore',
    env: { PATH: process.env.PATH, HOME: dir, ARENA_BITCOIND_URL: `http://127.0.0.1:${node.address().port}`, ARENA_BITCOIND_COOKIE: join(dir, 'cookie'), ARENA_DONATION_NETWORK: 'regtest',
      ARENA_CENSUS_KEY_FIRST_HEIGHT: '1', ARENA_CENSUS_KEY_0: join(dir, 'key0'), ARENA_CENSUS_KEY_EVERY_MS: '500' } });
  const stopped = new Promise((done) => { seat.once('exit', done); });
  t.after(() => { seat.kill('SIGKILL'); node.closeAllConnections(); node.close(); });
  await startRead;                                // the release run reads a start's bytes once its census of that block has shown the bond started
  seat.kill('SIGKILL');
  await stopped;
  const db = new DatabaseSync(store), censuses = db.prepare("SELECT key FROM census_kept WHERE key LIKE 'chain:censuskey-held:%'").all().map((r) => Number(r.key.split(':')[3]));
  db.close();
  assert.deepEqual([40, 30].map((h) => censuses.includes(h)), [true, false], `a census of the true start's block, and none of the stranger's, which is named first: censuses of ${censuses.sort((a, b) => a - b)}`);
});
