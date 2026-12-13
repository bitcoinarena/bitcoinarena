// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4881 (wf20 f0-pat-installer-1, P5 no limits, outside stranger): GET /owner/bond needs no owner signature, and on a seat set up by hand
// (ARENA_BOND_CLI) it runs the bond wallet's CLI (`getbalances`, execFileSync - the seat's whole event loop waits for it) on EVERY
// request, uncached. A stranger who only knows the seat's address asks it in a loop: the seat's thread is held for as long as the
// bond wallet's bitcoin-cli takes, once per request, and the wallet's balances are answered to anyone.
// SAFE: a stranger's GET does not run the bond wallet's CLI once per request (at most once per interval, or only for the owner).
// The handler is run as server.js has it (its text cut out of server.js and run against stubs, as audit-census-a10-3-1 does).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SRC = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
const start = SRC.indexOf("if (req.method === 'GET' && url.pathname === '/owner/bond') {");
const endMark = "says: 'a withdrawn bond takes this node out of the census from the next census height on' });";
const end = SRC.indexOf(endMark, start);
assert.ok(start > 0 && end > start, 'the GET /owner/bond handler is in server.js');
let body = SRC.slice(start, end + endMark.length) + '\n}';
body = body.replace("import('./add-bond-wallet.js')", `import(${JSON.stringify(new URL('../src/add-bond-wallet.js', import.meta.url).href)})`);

test('audit-4881: a stranger\'s GET /owner/bond does not run the bond wallet CLI on every request', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf20-f0-1-'));
  const count = join(dir, 'calls.txt');
  writeFileSync(count, '');
  // the bond wallet's "bitcoin-cli": counts each run, takes 30 ms as a loaded bitcoind would take longer
  const cliJs = join(dir, 'cli.cjs');
  writeFileSync(cliJs, `const fs=require('fs');fs.appendFileSync(${JSON.stringify(count)},'x');const t=Date.now();while(Date.now()-t<30){}
process.stdout.write(JSON.stringify({mine:{trusted:1.5,untrusted_pending:0,immature:0}}));`);
  const prev = { home: process.env.ARENA_HOME, cli: process.env.ARENA_BOND_CLI };
  delete process.env.ARENA_HOME;
  process.env.ARENA_BOND_CLI = `${process.execPath} ${cliJs}`;
  try {
    const AsyncFunction = (async () => {}).constructor;
    const names = ['req', 'url', 'answer', 'ownBondNow', 'chainTip', 'oldBondsHere', 'ownOutputsNow', 'lockAt', 'ownHoldsNow', 'toHex', 'round', 'ownAdvert', 'chain',
      'FEDERATION_CLOCKS', 'guardianFloor', 'bondLapseOf', 'fundingSchedule', 'process'];
    const run = new AsyncFunction(...names, body + '\nreturn null;');
    const bond = { txid: 'ab'.repeat(32), vout: 0, sats: '100000', maturity: 500 };
    const ctx = {
      ownBondNow: () => ({ bond, network: 'testnet4' }), chainTip: async () => 400, oldBondsHere: () => ({ list: [] }), ownOutputsNow: async () => ({ outputs: [] }),
      lockAt: () => ({ open: false }), ownHoldsNow: async () => [], toHex: (b) => Buffer.from(b).toString('hex'), round: { pubkey: new Uint8Array(32).fill(7) },
      ownAdvert: null, chain: 'testnet4', FEDERATION_CLOCKS: {}, guardianFloor: () => 0n, bondLapseOf: () => ({}), fundingSchedule: { season: 144 }, process,
    };
    const answers = [];
    const N = 20;
    for (let i = 0; i < N; i++) {
      await run({ method: 'GET' }, new URL('http://seat.example/owner/bond'), (code, b) => { answers.push({ code, b }); return code; }, ...names.slice(3).map((k) => ctx[k]));
    }
    const runs = readFileSync(count, 'utf8').length;
    console.log(`  MEASURED: ${N} unsigned GET /owner/bond -> ${runs} runs of the bond wallet CLI (each blocking the event loop); the answer shows wallet ${JSON.stringify(answers[0] && answers[0].b.wallet)}`);
    assert.equal(answers.length, N);
    assert.ok(runs <= 1, `${N} requests from a stranger ran the bond wallet's CLI ${runs} times, synchronously on the seat's thread`);
  } finally {
    if (prev.home === undefined) delete process.env.ARENA_HOME; else process.env.ARENA_HOME = prev.home;
    if (prev.cli === undefined) delete process.env.ARENA_BOND_CLI; else process.env.ARENA_BOND_CLI = prev.cli;
  }
});
