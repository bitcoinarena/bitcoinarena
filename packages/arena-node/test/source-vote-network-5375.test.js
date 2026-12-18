// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5375 (Codex review of PR #381, #5364): the owner's source vote (POST /owner/source-vote) looked the proposal up by id alone and,
// for a NO vote, called the bond wallet's `send` without checking the proposal's network or that this seat knows its own. Saved proposals
// load across networks, so a seat restarted on another chain (mainnet) with its old testnet4 database and a configured wallet paid a real
// fee for an unrelated test-network vote. SAFE: such a vote is refused and the wallet never runs; the honest same-network vote is sent.
// The handler and chainNetworkId are run as server.js has them (their text cut out of server.js), as audit-4881 does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CHOICE, voteMessage, encodeVote } from '../../arena-protocol/src/ballot.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { NETWORK_ID_REGTEST, NETWORK_ID_TESTNET4 } from '../../arena-protocol/src/genesis-ids.js';
import { schnorr } from '../src/schnorr.js';
import { bondCliFrom } from '../src/add-bond-wallet.js';

const SRC = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
const cut = (startMark, endMark) => {
  const a = SRC.indexOf(startMark), b = SRC.indexOf(endMark, a);
  assert.ok(a > 0 && b > a, `${startMark} is in server.js`);
  return SRC.slice(a, b + endMark.length);
};
const handler = cut("if (url.pathname === '/owner/source-vote') {", "catch (e) { return answer(400, { ok: false, why: `The vote could not be sent: ${e.message}` }); }\n        }");
const netLine = cut('const chainNetworkId = () =>', 'return n ? toHex(n) : null; };');
const AsyncFunction = (async () => {}).constructor;
const names = ['url', 'body', 'answer', 'owner', 'proposals', 'tryExample', 'round', 'chain', 'CHOICE', 'voteMessage', 'encodeVote', 'schnorr', 'toHex', 'fromHex',
  'bondCliFrom', 'NETWORK_ID_REGTEST', 'NETWORK_ID_TESTNET4'];
const run = new AsyncFunction(...names, `${netLine}\n${handler}\nreturn null;`);

// the bond wallet's "bitcoin-cli": records every run, answers a txid
const dir = mkdtempSync(join(tmpdir(), 'vote-net-5375-'));
const calls = join(dir, 'calls.txt');
const cliJs = join(dir, 'cli.cjs');
writeFileSync(cliJs, `require('fs').appendFileSync(${JSON.stringify(calls)}, JSON.stringify(process.argv.slice(2)) + '\\n'); process.stdout.write(JSON.stringify({ txid: 'ee'.repeat(32) }));`);
const walletRuns = () => { try { return readFileSync(calls, 'utf8').split('\n').filter(Boolean).length; } catch { return 0; } };

const PID = 'ab'.repeat(32);
const savedTestnet4 = { id: PID, networkId: toHex(NETWORK_ID_TESTNET4), publishedAt: 100, added: [{ host: 'example.org' }] };
const vote = async (chain, choice) => {
  const prev = { home: process.env.ARENA_HOME, cli: process.env.ARENA_BOND_CLI };
  delete process.env.ARENA_HOME;
  process.env.ARENA_BOND_CLI = `${process.execPath} ${cliJs}`;
  try {
    let got = null;
    const secret = new Uint8Array(32).fill(3);
    await run(new URL('http://seat.example/owner/source-vote'), { args: { proposalId: PID, choice } }, (code, b) => { got = { code, b }; return code; },
      { authorize: () => ({ ok: true }) }, { list: () => [savedTestnet4] }, async () => ({ ok: true }), { identity: { secret } }, chain,
      CHOICE, voteMessage, encodeVote, schnorr, toHex, fromHex, bondCliFrom, NETWORK_ID_REGTEST, NETWORK_ID_TESTNET4);
    return got;
  } finally {
    if (prev.home === undefined) delete process.env.ARENA_HOME; else process.env.ARENA_HOME = prev.home;
    if (prev.cli === undefined) delete process.env.ARENA_BOND_CLI; else process.env.ARENA_BOND_CLI = prev.cli;
  }
};

test('#5375: an authorized NO vote on a saved testnet4 proposal from a mainnet seat is refused and the wallet never runs', async () => {
  const before = walletRuns();
  const got = await vote('bitcoin-mainnet', 'NO');
  console.log(`  MEASURED: mainnet seat, testnet4 proposal, NO -> ${got.code} ${JSON.stringify(got.b)}; wallet runs ${walletRuns() - before}`);
  assert.equal(walletRuns() - before, 0, 'the bond wallet sent a vote for a proposal of another network');
  assert.equal(got.b.ok, false);
  assert.equal(got.b.sent, undefined);
});

test('#5375: a seat on another known network (regtest) refuses the testnet4 proposal too', async () => {
  const before = walletRuns();
  const got = await vote('bitcoin-regtest', 'NO');
  console.log(`  MEASURED: regtest seat, testnet4 proposal, NO -> ${got.code}; wallet runs ${walletRuns() - before}`);
  assert.equal(walletRuns() - before, 0);
  assert.equal(got.code, 409);
});

test('#5375: the honest vote on the seat\'s own network is still sent', async () => {
  const before = walletRuns();
  const got = await vote('bitcoin-testnet4', 'NO');
  console.log(`  MEASURED: testnet4 seat, testnet4 proposal, NO -> ${got.code} sent=${got.b.sent} txid=${String(got.b.txid).slice(0, 8)}; wallet runs ${walletRuns() - before}`);
  assert.equal(got.code, 200);
  assert.equal(got.b.sent, true);
  assert.equal(walletRuns() - before, 1);
});
