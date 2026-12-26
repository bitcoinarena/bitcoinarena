// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE CUSTODY AGENT TAKES THE TAG POINT OF ITS SEAT'S NETWORK (spec ruling, kanban #5012 comment 15918; kanban #5364): the network the
// installer writes into the seat's arena.conf (state.js seatNetworkOf), so the seat accepts the claims the agent signs. bin/custody-agent.mjs
// as the installer starts it, with the probe preloaded (arena-node tool-tag-network-5012-probe.mjs), which reports what the agent's
// process signs once it stops.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { schnorr } from '@noble/curves/secp256k1.js';
import { TAG_SWITCH, setTagNetwork, tagAt } from '../../arena-protocol/src/tag-switch.js';
import { checkGatewayClaim, gatewayClaimHash } from '../../arena-protocol/src/gateway-claim.js';
import { fromHex } from '../../arena-protocol/src/hash.js';
import { parseConf, confToRun } from '../../arena-node/src/arena-conf.js';
import { seatConf } from '../src/state.js';
import { main } from '../src/bitcoinarena.js';

const AGENT = fileURLToPath(new URL('../bin/custody-agent.mjs', import.meta.url));
const RELEASE = fileURLToPath(new URL('../../..', import.meta.url));
const PROBE = new URL('../../arena-node/test/tool-tag-network-5012-probe.mjs', import.meta.url).href;
const STOP = 'data:text/javascript,process.on("SIGTERM",()=>process.exit(0))';   // the agent keeps no handler: the probe's exit hook runs on SIGTERM
const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };

/** The probe's report from the agent of a node whose state.json is `state` (null: no state.json yet), stopped after its first tick. */
async function agentOn(state) {
  const home = mkdtempSync(join(tmpdir(), 'tag-5364-agent-'));
  const out = join(home, 'seen.json');
  try {
    if (state) writeFileSync(join(home, 'state.json'), JSON.stringify(state));
    const child = spawn(process.execPath, ['--import', STOP, '--import', PROBE, AGENT, '--home', home],
      { cwd: home, env: { PATH: process.env.PATH, HOME: home, TAG_PROBE_OUT: out }, stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    child.stdout.on('data', () => child.kill('SIGTERM'));
    child.stderr.on('data', (d) => { err += d; });
    const timer = setTimeout(() => child.kill('SIGTERM'), 30000);
    const code = await new Promise((r) => child.on('exit', r));
    clearTimeout(timer);
    assert.equal(code, 0, `the agent ran until stopped: ${err}`);
    assert.ok(existsSync(out), `the agent ended without the probe's report: ${err}`);
    return JSON.parse(readFileSync(out, 'utf8'));
  } finally { rmSync(home, { recursive: true, force: true }); }
}

/** The network the seat of `state` runs on: the state through seatConf, parseConf and confToRun, as run.js starts main.js with it. */
function seatNetworkFrom(state) {
  const home = mkdtempSync(join(tmpdir(), 'tag-5364-seat-'));
  try {
    const { values, errors } = parseConf(seatConf(state, { home, release: RELEASE }));
    assert.deepEqual(errors, []);
    return confToRun(values, { home }).env.ARENA_DONATION_NETWORK;
  } finally { rmSync(home, { recursive: true, force: true }); }
}

for (const [name, state] of [['a mainnet node', { network: 'mainnet' }], ['a testnet4 node', { network: 'testnet4' }],
  ['a node whose state names no network', {}]]) {
  test(`the custody agent of ${name} takes its seat's tag point, testnet4's`, async () => {
    const seen = await agentOn({ step: 'chain', createdMs: 1, ...state });
    assert.equal(seen.error, undefined, seen.error);
    assert.deepEqual(seen.tagSwitch, TAG_SWITCH.testnet4, "testnet4's point");
    // the probe's claim is past testnet4's point: it signs ARENA/
    const tag = tagAt('gatewayClaim', { ms: seen.claim.atMs }, TAG_SWITCH.testnet4);
    assert.equal(tag, 'ARENA/v1/GATEWAY_CLAIM');
    assert.ok(verify(fromHex(seen.claim.signature), gatewayClaimHash(seen.claim, tag), fromHex(seen.claim.node)), `signed under ${tag}`);
  });
}

test('the custody agent of a fresh install, before the wizard wrote any state, starts on testnet4\'s tag point', async () => {
  const seen = await agentOn(null);
  assert.equal(seen.error, undefined, seen.error);
  assert.deepEqual(seen.tagSwitch, TAG_SWITCH.testnet4);
});

// THE SAME STATE ON BOTH SIDES (review of PR #381): the seat checks the agent's claims under the network its arena.conf names
for (const network of ['testnet4', 'mainnet']) {
  test(`a ${network} state: the seat the installer configures accepts the claims its custody agent signs`, async () => {
    const state = { step: 'chain', createdMs: 1, port: 8470, network };
    const seen = await agentOn(state);
    assert.equal(seen.error, undefined, seen.error);
    const seatNetwork = seatNetworkFrom(state);
    setTagNetwork(seatNetwork);
    assert.deepEqual(checkGatewayClaim(seen.claim, verify), { ok: true }, `the ${seatNetwork} seat takes the claim`);
  });
}

test('the network of a node can be changed and not taken away: a seat with none named does not start', async () => {
  const home = mkdtempSync(join(tmpdir(), 'tag-5364-conf-')), file = join(home, 'arena.conf'), said = [];
  try {
    writeFileSync(file, seatConf({ network: 'testnet4' }, { home, release: RELEASE }));
    const run = (...args) => main(['config', ...args], { home, io: { out: () => {}, err: (l) => said.push(l) } });
    const before = readFileSync(file, 'utf8');
    assert.equal(await run('unset', 'donation_network'), 2);
    assert.match(said.join(' '), /cannot be unset/);
    assert.equal(readFileSync(file, 'utf8'), before);
    assert.equal(await run('set', 'donation_network', 'regtest'), 0);
    assert.equal(parseConf(readFileSync(file, 'utf8')).values.donation_network, 'regtest');
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('a settings file that names only `network` still gives its seat a network, and `donation_network` goes before it', () => {
  const networkOf = (text) => confToRun(parseConf(text).values).env.ARENA_DONATION_NETWORK;
  assert.equal(networkOf('network=testnet4\nroles=verify\n'), 'testnet4');
  assert.equal(networkOf('network=mainnet\ndonation_network=testnet4\n'), 'testnet4');
  assert.equal(networkOf('roles=verify\n'), undefined);
});

