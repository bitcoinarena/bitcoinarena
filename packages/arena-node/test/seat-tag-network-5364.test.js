// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A SEAT TAKES THE TAG POINT OF THE CHAIN IT RUNS ON (spec ruling, kanban #5012 comment 15918; kanban #5364): main.js as it is started,
// ARENA_DONATION_NETWORK naming its chain, with the probe preloaded (tool-tag-network-5012-probe.mjs), which reports what the seat's
// process signs once it stops. testnet4 and regtest take their points; a mainnet seat is refused until the mainnet switch-on, while
// serve() handed bitcoin-mainnet already takes mainnet's point; a chain with no point is refused.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { schnorr } from '@noble/curves/secp256k1.js';
import { TAG_SWITCH, setTagNetwork, tagSwitch, tagAt } from '../../arena-protocol/src/tag-switch.js';
import { checkGatewayClaim, gatewayClaimHash, signGatewayClaim } from '../../arena-protocol/src/gateway-claim.js';
import { serve } from '../src/server.js';
import { openStore } from '../src/store.js';
import { fromHex } from '../../arena-protocol/src/hash.js';

const MAIN = fileURLToPath(new URL('../src/main.js', import.meta.url));
const PROBE = new URL('./tool-tag-network-5012-probe.mjs', import.meta.url).href;

/** main.js on `network`: { code, err, bound, seen } - stopped with SIGTERM once it binds, `seen` the probe's report. */
async function seat(network) {
  const dir = mkdtempSync(join(tmpdir(), 'tag-5364-'));
  const out = join(dir, 'seen.json');
  try {
    const child = spawn(process.execPath, ['--import', PROBE, MAIN, '0', join(dir, 'node.db')],
      { cwd: dir, env: { PATH: process.env.PATH, HOME: dir, TAG_PROBE_OUT: out, ARENA_DONATION_NETWORK: network }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', err = '';
    child.stdout.on('data', (d) => { stdout += d; if (/arena-node on http/.test(stdout)) child.kill('SIGTERM'); });
    child.stderr.on('data', (d) => { err += d; });
    const timer = setTimeout(() => child.kill('SIGKILL'), 60000);
    const code = await new Promise((r) => child.on('exit', (c) => r(c)));
    clearTimeout(timer);
    return { code, err, bound: /arena-node on http/.test(stdout), seen: existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : null };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const signedUnder = (claim, tag) => verify(fromHex(claim.signature), gatewayClaimHash(claim, tag), fromHex(claim.node));

for (const network of ['testnet4', 'regtest']) {
  test(`a ${network} seat takes ${network}'s tag point`, async () => {
    const { code, err, bound, seen } = await seat(network);
    assert.ok(bound, `${network}: the seat started (exit ${code}): ${err.trim().split('\n').slice(-2).join(' | ')}`);
    assert.equal(seen.error, undefined, `${network}: ${seen.error}`);
    assert.deepEqual(seen.tagSwitch, TAG_SWITCH[network], `${network}'s point`);
    // the probe's claim is past testnet4's point: testnet4 signs ARENA/, regtest (no point named) BLWP/
    const tag = tagAt('gatewayClaim', { ms: seen.claim.atMs }, TAG_SWITCH[network]);
    assert.equal(tag, network === 'testnet4' ? 'ARENA/v1/GATEWAY_CLAIM' : 'BLWP/v1/GATEWAY_CLAIM');
    assert.ok(signedUnder(seen.claim, tag), `${network}: signed under ${tag}`);
  });
}

// NO MAINNET SEAT BEFORE THE MAINNET SWITCH-ON (review of PR #381): a seat on a testnet4 database could spend for a saved testnet4 vote
test('a mainnet seat refuses to start until the mainnet switch-on, and says so', async () => {
  const { code, err, bound } = await seat('mainnet');
  assert.equal(code, 2);
  assert.equal(bound, false);
  assert.equal(err, 'mainnet seats start only after the mainnet switch-on (kanban #5364)\n');
});

// kanban #5012: a seat with none named would start and refuse at its first tag, hours in
test('a seat that names no network refuses to start at once, and says what to set', async () => {
  const { code, err, bound } = await seat(undefined);
  assert.equal(code, 2);
  assert.equal(bound, false);
  assert.equal(err, 'ARENA_DONATION_NETWORK names the network this seat runs on: set it to testnet4 or regtest\n');
});

test('a seat on a network with no tag point refuses to start, and says so', async () => {
  const { code, err, bound } = await seat('signet');
  assert.equal(code, 2);
  assert.equal(bound, false);
  assert.equal(err, 'ARENA_DONATION_NETWORK is regtest or testnet4, not signet\n');
});

// SERVE() ON MAINNET'S CHAIN TAKES MAINNET'S POINT (the switch-on then only lifts main.js's refusal); a chain with no point is refused,
// as serve's promise, with the network left as it was
test('serve() handed bitcoin-mainnet takes mainnet\'s tag point; handed bitcoin-signet it refuses and names nothing', async () => {
  setTagNetwork('testnet4');
  await assert.rejects(serve(openStore(':memory:'), { port: 0, chain: 'bitcoin-signet' }),
    { message: 'serve: chain bitcoin-signet is not bitcoin-regtest, bitcoin-testnet4 or bitcoin-mainnet: refused' });
  assert.deepEqual(tagSwitch(), TAG_SWITCH.testnet4, 'the refused chain named no network');
  const node = await serve(openStore(':memory:'), { port: 0, chain: 'bitcoin-mainnet' });
  try {
    assert.deepEqual(tagSwitch(), TAG_SWITCH.mainnet, "mainnet's point");
    const secret = new Uint8Array(32).fill(9);
    const claim = signGatewayClaim({ node: Buffer.from(schnorr.getPublicKey(secret)).toString('hex'), federationId: 'ab'.repeat(32), gatewayUrl: 'https://gw.example/',
      lightningPubkey: `02${'cd'.repeat(32)}`, capacitySats: 1, pegInSats: 1, atMs: Date.parse('2026-12-01T00:00:00Z') }, (h) => schnorr.sign(h, secret, new Uint8Array(32)));
    // past testnet4's point, mainnet (no point named) still signs and checks BLWP/
    assert.ok(signedUnder(claim, 'BLWP/v1/GATEWAY_CLAIM'), 'signed under BLWP/');
    assert.deepEqual(checkGatewayClaim(claim, verify), { ok: true });
  } finally { await node.close(); }
});
