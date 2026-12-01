// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// #4062 (from #3899): bitcoin-cli got only -datadir, -chain and -rpcwallet, so a bitcoind whose RPC port is set on its command line (the devnet's
// regtest bitcoind) was not reached. Optional rpcport, rpcconnect and rpccookiefile (OPR_BITCOIN_RPCPORT, OPR_BITCOIN_RPCCONNECT,
// OPR_BITCOIN_RPCCOOKIEFILE) now go to every call, checked when the chain is made; unset, the calls are as before. A stand-in bitcoin-cli answers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bitcoinCliChain } from '../server/opr-chain.mjs';

const TXID = 'ab'.repeat(32);
function fakeCli() {
  const dir = mkdtempSync(join(tmpdir(), 'opr-cli-4062-'));
  const calls = join(dir, 'calls.txt'), cli = join(dir, 'bitcoin-cli');
  writeFileSync(cli, `#!/usr/bin/env node
const fs = require('fs'); const a = process.argv.slice(2); fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(a) + '\\n');
const m = a.find((x) => !x.startsWith('-'));
if (m === 'createrawtransaction') console.log('rawhex');
else if (a.includes('fundrawtransaction')) console.log(JSON.stringify({ hex: 'fundedhex', fee: 0.000001 }));
else if (m === 'signrawtransactionwithwallet') console.log(JSON.stringify({ hex: 'signedhex', complete: true }));
else if (m === 'sendrawtransaction') console.log('${TXID}');
else if (m === 'gettransaction') console.log(JSON.stringify({ confirmations: 1, blockheight: 101 }));
`);
  chmodSync(cli, 0o755);
  return { cli, calls: () => readFileSync(calls, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) };
}
const both = async (c) => { assert.equal(await c.post('00'), TXID); assert.deepEqual(await c.status(TXID), { confirmations: 1, height: 101 }); };

test('#4062 with OPR_BITCOIN_RPCPORT set, every bitcoin-cli call carries -rpcport', async () => {
  const f = fakeCli();
  await both(bitcoinCliChain({ cli: f.cli, datadir: '/x/regtest', chain: 'regtest', wallet: 'arena-opr', rpcport: '18443' }));
  const lines = f.calls();
  assert.equal(lines.length, 5);
  for (const l of lines) {
    assert.deepEqual(l.filter((x) => x.startsWith('-rpcport')), ['-rpcport=18443'], JSON.stringify(l));
    assert.ok(l.indexOf('-rpcport=18443') < l.indexOf('-rpcwallet=arena-opr'), 'the flags come before the command');
  }
  assert.deepEqual(lines[0].slice(0, 4), ['-datadir=/x/regtest', '-chain=regtest', '-rpcport=18443', '-rpcwallet=arena-opr']);
});

test('#4062 rpcconnect and rpccookiefile go to every call as well; a port as a number is taken', async () => {
  const f = fakeCli();
  await both(bitcoinCliChain({ cli: f.cli, chain: 'regtest', wallet: 'arena-opr', rpcport: 18443, rpcconnect: 'bitcoind.invalid', rpccookiefile: '/x/regtest/.cookie' }));
  for (const l of f.calls()) {
    assert.deepEqual(l.slice(0, 5), ['-chain=regtest', '-rpcconnect=bitcoind.invalid', '-rpcport=18443', '-rpccookiefile=/x/regtest/.cookie', '-rpcwallet=arena-opr']);
  }
});

test('#4062 unset (or empty), no extra flag: the calls are as before', async () => {
  for (const unset of [{}, { rpcport: null, rpcconnect: null, rpccookiefile: null }, { rpcport: '', rpcconnect: '', rpccookiefile: '' }]) {
    const f = fakeCli();
    await both(bitcoinCliChain({ cli: f.cli, datadir: '/x/tn4', wallet: 'arena-opr', ...unset }));
    const lines = f.calls();
    for (const l of lines) assert.equal(l.filter((x) => /^-rpc(port|connect|cookiefile)/.test(x)).length, 0, JSON.stringify(l));
    assert.deepEqual(lines[0].slice(0, 3), ['-datadir=/x/tn4', '-rpcwallet=arena-opr', 'createrawtransaction']);
  }
});

test('#4062 a bad port, host or cookie path is refused when the chain is made', () => {
  const f = fakeCli();
  const make = (o) => bitcoinCliChain({ cli: f.cli, wallet: 'arena-opr', ...o });
  for (const rpcport of ['0', '65536', '-1', '18443 ', ' 18443', '18443x', '1e3', '0x50', '18443 -rpcuser=x', '-rpcuser=x', 1.5, 70000, 'abc']) {
    assert.throws(() => make({ rpcport }), /OPR_BITCOIN_RPCPORT/, `rpcport ${JSON.stringify(rpcport)} taken`);
  }
  for (const rpcconnect of ['-rpcuser=x', 'host -rpcpassword=x', 'host\n', 'a;b', 'a b', 'host=x']) {
    assert.throws(() => make({ rpcconnect }), /OPR_BITCOIN_RPCCONNECT/, `rpcconnect ${JSON.stringify(rpcconnect)} taken`);
  }
  for (const rpccookiefile of ['-rpcuser=x', '/x/.cookie -rpcpassword=x', '/x/\n.cookie', '/x/a b', '/x/.cookie\0']) {
    assert.throws(() => make({ rpccookiefile }), /OPR_BITCOIN_RPCCOOKIEFILE/, `rpccookiefile ${JSON.stringify(rpccookiefile)} taken`);
  }
  for (const ok of [{ rpcport: '1' }, { rpcport: '65535' }, { rpcconnect: 'localhost' }, { rpcconnect: 'node-1.example' }, { rpccookiefile: 'regtest/.cookie' }]) {
    assert.ok(make(ok), JSON.stringify(ok));
  }
});
