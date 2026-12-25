// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// EVERY TOOL TAKES THE TAG POINT OF THE NETWORK IT RUNS ON (spec ruling, kanban #5012 comment 15918): its own flag or env names it -
// regtest no switch (BLWP/ tags), mainnet its own point, testnet4 its point. Each tool is run as it is started, with the probe preloaded
// into its process (tool-tag-network-5012-probe.mjs): it stops at its first missing setting, and the probe reports what it signs then.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { schnorr } from '@noble/curves/secp256k1.js';
import { TAG_SWITCH, setTagNetwork, tagAt } from '../../arena-protocol/src/tag-switch.js';
import { checkGatewayClaim, gatewayClaimHash } from '../../arena-protocol/src/gateway-claim.js';
import { fromHex } from '../../arena-protocol/src/hash.js';

const TOOLS = fileURLToPath(new URL('../tools/', import.meta.url));
const PROBE = new URL('./tool-tag-network-5012-probe.mjs', import.meta.url).href;
const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };

/** What `tool` signs in its own process, started with `args` and `env` and nothing else of this one's environment. */
function signedBy(tool, { args = [], env = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'tag-5012-'));
  const out = join(dir, 'seen.json');
  try {
    const r = spawnSync(process.execPath, ['--import', PROBE, join(TOOLS, tool), ...args],
      { cwd: dir, env: { PATH: process.env.PATH, HOME: dir, TAG_PROBE_OUT: out, ...env }, encoding: 'utf8', timeout: 60000 });
    assert.ok(existsSync(out), `${tool} ended without the probe's report: ${r.error || r.stderr}`);
    const seen = JSON.parse(readFileSync(out, 'utf8'));
    assert.equal(seen.error, undefined, `${tool}: ${seen.error}\n${r.stderr}`);
    return seen;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
/** The claim is signed under `tag` (the probe's atMs is past testnet4's point, so testnet4 signs ARENA/ and no point BLWP/). */
const signedUnder = (claim, tag) => verify(fromHex(claim.signature), gatewayClaimHash(claim, tag), fromHex(claim.node));

const REGTEST_RUNS = [
  ['rehearsal-20.mjs'], ['rehearsal-20b.mjs'], ['rehearsal-26.mjs'], ['host-group-founding-regtest.mjs'],
  ['run-testnet4-paid.mjs', { env: { ARENA_TN4_NETWORK: 'regtest' } }],
  ['seat-gateway-claim.mjs', { args: ['--network', 'regtest'] }],
];
test('regtest: what each tool signs is what a regtest seat accepts, under the BLWP/ tags', () => {
  setTagNetwork('regtest');   // a regtest seat's own check (server.js: bitcoin-regtest names regtest)
  for (const [tool, how] of REGTEST_RUNS) {
    const seen = signedBy(tool, how);
    const what = `${tool} ${JSON.stringify(how || {})}`;
    assert.deepEqual(seen.tagSwitch, TAG_SWITCH.regtest, `${what}: regtest's point`);
    assert.ok(signedUnder(seen.claim, 'BLWP/v1/GATEWAY_CLAIM'), `${what}: signed under BLWP/`);
    assert.deepEqual(checkGatewayClaim(seen.claim, verify), { ok: true }, `${what}: a regtest seat takes it`);
  }
});

// What run-testnet4-paid.mjs and seat-gateway-claim.mjs signed on testnet4 at 36fff4c45f (testnet4 named by hand): the same bytes now.
const TESTNET4_AT_BASE = {
  claimSignature: '212d75b06b7dca659209f1961eb12ed7e69ab852e21714400c544a0cb9386644623794aba4384fdf74426e3655c0eed816b95ed05c44ebef461f3f4e3a667d03',
  duty: ['c74f2c6a2c0612cba563d496bc81e61d17f4a5a552f07b7eb1cc6e82449d4d3c', 'f441a07e58db1e92af28f40d40dcbc6747b6bfe173d275c2942e8727d92421f2'],
  founding: ['706037e3cc89ad992c2223e702ae805974f1d39d8cd7ae08622baa3b456cd975', 'e174f5ee95a198344012adf3055fba2c71b7f2624ad1e3b19d369242d6160390'],
};
test('testnet4: each tool signs the bytes it signed before, named or by its default', () => {
  for (const [tool, how] of [['run-testnet4-paid.mjs'], ['run-testnet4-paid.mjs', { env: { ARENA_TN4_NETWORK: 'testnet4' } }],
    ['seat-gateway-claim.mjs'], ['seat-gateway-claim.mjs', { args: ['--network', 'testnet4'] }]]) {
    const seen = signedBy(tool, how);
    const what = `${tool} ${JSON.stringify(how || {})}`;
    assert.deepEqual(seen.tagSwitch, TAG_SWITCH.testnet4, `${what}: testnet4's point`);
    assert.deepEqual({ claimSignature: seen.claim.signature, duty: seen.duty, founding: seen.founding }, TESTNET4_AT_BASE, what);
  }
});

test("mainnet: each tool takes mainnet's own point, and a mainnet seat accepts what it signs", () => {
  setTagNetwork('mainnet');
  for (const [tool, how] of [['run-testnet4-paid.mjs', { env: { ARENA_TN4_NETWORK: 'mainnet' } }], ['seat-gateway-claim.mjs', { args: ['--network', 'mainnet'] }]]) {
    const seen = signedBy(tool, how);
    const what = `${tool} ${JSON.stringify(how)}`;
    assert.deepEqual(seen.tagSwitch, TAG_SWITCH.mainnet, `${what}: mainnet's point`);
    assert.ok(signedUnder(seen.claim, tagAt('gatewayClaim', { ms: seen.claim.atMs }, TAG_SWITCH.mainnet)), `${what}: signed under mainnet's tag`);
    assert.deepEqual(checkGatewayClaim(seen.claim, verify), { ok: true }, `${what}: a mainnet seat takes it`);
  }
});
