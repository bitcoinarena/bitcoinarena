// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE CUSTODY AGENT TAKES THE TAG POINT OF ITS NODE'S NETWORK (spec ruling, kanban #5012 comment 15918; kanban #5364): the network its
// bonds are built for (bond.js bondNetworkOf: state.json's mainnet, else testnet4). bin/custody-agent.mjs as the installer starts it, with
// the probe preloaded (arena-node tool-tag-network-5012-probe.mjs), which reports what the agent's process signs once it stops.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { schnorr } from '@noble/curves/secp256k1.js';
import { TAG_SWITCH, tagAt } from '../../arena-protocol/src/tag-switch.js';
import { gatewayClaimHash } from '../../arena-protocol/src/gateway-claim.js';
import { fromHex } from '../../arena-protocol/src/hash.js';

const AGENT = fileURLToPath(new URL('../bin/custody-agent.mjs', import.meta.url));
const PROBE = new URL('../../arena-node/test/tool-tag-network-5012-probe.mjs', import.meta.url).href;
const STOP = 'data:text/javascript,process.on("SIGTERM",()=>process.exit(0))';   // the agent keeps no handler: the probe's exit hook runs on SIGTERM

/** The probe's report from the agent of a node whose state.json is `state`, stopped after its first tick. */
async function agentOn(state) {
  const home = mkdtempSync(join(tmpdir(), 'tag-5364-agent-'));
  const out = join(home, 'seen.json');
  try {
    writeFileSync(join(home, 'state.json'), JSON.stringify(state));
    const child = spawn(process.execPath, ['--import', STOP, '--import', PROBE, AGENT, '--home', home],
      { cwd: home, env: { PATH: process.env.PATH, HOME: home, TAG_PROBE_OUT: out }, stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    child.stdout.on('data', () => child.kill('SIGTERM'));
    child.stderr.on('data', (d) => { err += d; });
    const timer = setTimeout(() => child.kill('SIGTERM'), 30000);
    await new Promise((r) => child.on('exit', r));
    clearTimeout(timer);
    assert.ok(existsSync(out), `the agent ended without the probe's report: ${err}`);
    return JSON.parse(readFileSync(out, 'utf8'));
  } finally { rmSync(home, { recursive: true, force: true }); }
}

for (const [name, state, network] of [['a mainnet node', { network: 'mainnet' }, 'mainnet'], ['a testnet4 node', { network: 'testnet4' }, 'testnet4'],
  ['a node whose state names no network', {}, 'testnet4']]) {
  test(`the custody agent of ${name} takes ${network}'s tag point`, async () => {
    const seen = await agentOn({ step: 'chain', createdMs: 1, ...state });
    assert.equal(seen.error, undefined, seen.error);
    assert.deepEqual(seen.tagSwitch, TAG_SWITCH[network], `${network}'s point`);
    // the probe's claim is past testnet4's point: testnet4 signs ARENA/, mainnet (no point named) BLWP/
    const tag = tagAt('gatewayClaim', { ms: seen.claim.atMs }, TAG_SWITCH[network]);
    assert.equal(tag, network === 'testnet4' ? 'ARENA/v1/GATEWAY_CLAIM' : 'BLWP/v1/GATEWAY_CLAIM');
    assert.ok(schnorr.verify(fromHex(seen.claim.signature), gatewayClaimHash(seen.claim, tag), fromHex(seen.claim.node)), `signed under ${tag}`);
  });
}
