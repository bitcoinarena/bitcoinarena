// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A SEAT TAKES THE TAG POINT OF THE CHAIN IT RUNS ON (spec ruling, kanban #5012 comment 15918; kanban #5364): main.js as it is started,
// ARENA_DONATION_NETWORK naming its chain, with the probe preloaded (tool-tag-network-5012-probe.mjs), which reports what the seat's
// process signs once it stops. mainnet takes mainnet's own point; testnet4 and regtest theirs, as before; a network with no point refuses to start.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { schnorr } from '@noble/curves/secp256k1.js';
import { TAG_SWITCH, tagAt } from '../../arena-protocol/src/tag-switch.js';
import { gatewayClaimHash } from '../../arena-protocol/src/gateway-claim.js';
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

for (const network of ['mainnet', 'testnet4', 'regtest']) {
  test(`a ${network} seat takes ${network}'s tag point`, async () => {
    const { code, err, bound, seen } = await seat(network);
    assert.ok(bound, `${network}: the seat started (exit ${code}): ${err.trim().split('\n').slice(-2).join(' | ')}`);
    assert.equal(seen.error, undefined, `${network}: ${seen.error}`);
    assert.deepEqual(seen.tagSwitch, TAG_SWITCH[network], `${network}'s point`);
    // the probe's claim is past testnet4's point: testnet4 signs ARENA/, mainnet and regtest (no point named) BLWP/
    const tag = tagAt('gatewayClaim', { ms: seen.claim.atMs }, TAG_SWITCH[network]);
    assert.equal(tag, network === 'testnet4' ? 'ARENA/v1/GATEWAY_CLAIM' : 'BLWP/v1/GATEWAY_CLAIM');
    assert.ok(signedUnder(seen.claim, tag), `${network}: signed under ${tag}`);
  });
}

test('a seat on a network with no tag point refuses to start, and says so', async () => {
  const { code, err, bound } = await seat('signet');
  assert.equal(code, 2);
  assert.equal(bound, false);
  assert.match(err, /ARENA_DONATION_NETWORK is regtest, testnet4 or mainnet, not signet/);
});
