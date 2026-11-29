#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3972: the installer's source lists measured read-only on testnet4. A fresh node home edited by `bitcoinarena sources` alone, with the
// developers' Electrum server and block API both unreachable (dead addresses in their place), then the chain bridge from that home's lists
// and the chain test against them.
//     node tools/source-lists-measure-3972.mjs <empty dir>
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { main } from '../src/bitcoinarena.js';
import { nodeState } from '../src/state.js';
import { electrumServersOf, esplorasOf, chainTestListOf } from '../src/source-lists.js';
import { createBridge } from '../src/chain-bridge.js';
import { testConnection } from '../src/chain-test.js';

const home = process.argv[2];
if (!home) { console.error('usage: source-lists-measure-3972.mjs <empty dir>'); process.exit(2); }
mkdirSync(home, { recursive: true });
const io = { out: (l) => console.log(`  ${l}`), err: (l) => console.log(`  ERR ${l}`) };
const run = async (...a) => { console.log(`$ bitcoinarena ${a.join(' ')}`); const c = await main(a, { home, io }); console.log(`  -> exit ${c}`); return c; };
// the developers' entries stand where they are, but answer nothing (127.0.0.1:9 refuses)
await run('sources', 'set', 'electrum', 'tcp://127.0.0.1:9', 'ssl://mempool.space:40002', 'ssl://blackie.c3-soft.com:57010', 'wss://tn4.bitcoinarena.io/electrum');
await run('sources', 'set', 'esplora', 'http://127.0.0.1:9/api', 'https://mempool.space/testnet4/api', 'https://blockstream.info/testnet4/api');
await run('sources', 'set', 'esplora', 'https://tn4.bitcoinarena.io/esplora');
await run('sources');
const st = nodeState(home).read();
const servers = electrumServersOf(st);
writeFileSync(join(home, 'state.json'), JSON.stringify({ ...st, chain: { kind: 'electrum', ...servers[0] } }, null, 2));
const t0 = Date.now();
const bridge = createBridge({ electrum: servers[0], fallbacks: servers, esplora: esplorasOf(st), home, log: (l) => console.log(`  ${l}`) });
let count = null;
for (let i = 0; i < 4 && count === null; i++) { try { count = await bridge.call('getblockcount', []); } catch (e) { console.log(`  getblockcount: ${e.message}`); } }
console.log(`bridge: getblockcount ${count} after ${Date.now() - t0} ms`);
const hash = await bridge.call('getblockhash', [count - 6]);
const t1 = Date.now();
const raw = await bridge.call('getblock', [hash, 0]);
console.log(`bridge: block ${count - 6} ${hash.slice(0, 16)} ${raw.length / 2} bytes, checked against its header, ${Date.now() - t1} ms (first block API dead)`);
bridge.close();
const r = await testConnection({ kind: 'electrum', ...servers[1] }, { list: chainTestListOf(st) });
console.log(`chain test of ${servers[1].host}:${servers[1].port} with the list's second sources: ${r.ok ? 'ok' : 'NO'} - ${r.why || ''} (second ${r.second && r.second.endpoint})`);
process.exit(0);
