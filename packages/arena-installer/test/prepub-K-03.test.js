// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// PREPUB K-03 (kanban #4860): the installer's last button and `bitcoinarena open` handed the node's full master seed to the owner page on the
// public site, which kept it in localStorage on an origin that loads remote scripts. The seed also makes the node's wallet, its identity and
// the emergency code. Now only what the owner page needs leaves this machine: the owner key and the developer key the words derive.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { webcrypto } from 'node:crypto';
import { ownerKeyOf as handoffKeyOf, allOwnerKeys, serveHandoff } from '../src/owner-handoff.js';
import { createWizard } from '../src/wizard.js';
import { nodeState } from '../src/state.js';
import { newSeed, ownerKeyOf } from '../src/seed.js';
import { ownerSecretFromSeed } from '../../arena-node/src/owner.js';
import { devSeedFromSeed } from '../../arena-node/src/owner-dev.js';
import { schnorr } from '@noble/curves/secp256k1.js';

const ROOT = resolve(fileURLToPath(import.meta.url), '../../../..');
const hex = (b) => Buffer.from(b).toString('hex');
const seed = '1f'.repeat(32);
const seedNode = (seedHex = seed) => {
  const home = mkdtempSync(join(tmpdir(), 'k03-'));
  writeFileSync(join(home, 'state.json'), JSON.stringify({ owner: { mode: 'seed' } }));
  writeFileSync(join(home, 'seed.hex'), seedHex + '\n');
  return home;
};

test('K-03 bitcoinarena open: the owner key and developer key the words derive are handed over, never the seed', async () => {
  const home = seedNode();
  const key = handoffKeyOf(home);
  assert.ok(!JSON.stringify(key).includes(seed), 'the master seed is not in the hand-over');
  assert.deepEqual(key, { kind: 'owner', secret: hex(ownerSecretFromSeed(Buffer.from(seed, 'hex'))), dev: hex(devSeedFromSeed(Buffer.from(seed, 'hex'))) });
  const all = allOwnerKeys([{ home, key: 'a1'.repeat(32), instance: '', port: 8470 }], 'https://testnet.bitcoinarena.io/owner/');
  assert.ok(!JSON.stringify(all.keys).includes(seed));
  const { url, done } = await serveHandoff({ home, key, target: 'https://testnet.bitcoinarena.io/owner/#node=ab&owner-handoff', ttlMs: 2000 });
  const page = await (await fetch(url)).text();
  assert.ok(!/seed: k\.seed/.test(page), 'the one-time page posts no seed field');
  const answered = await (await fetch(url + '/key')).json();
  assert.ok(!JSON.stringify(answered).includes(seed));
  await done;
  rmSync(home, { recursive: true, force: true });
});

test('K-03 the installer\'s GET /api/owner/handoff answers the owner key of the words, not the words\' seed', async () => {
  const words = newSeed();
  const seedHex = hex(words.seed);
  const pub = ownerKeyOf(words.seed).pubkey;
  const home = mkdtempSync(join(tmpdir(), 'k03-w-'));
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, 'seed.hex'), seedHex + '\n', { mode: 0o600 });
  const ALL = ['start', 'chain', 'roles', 'apps', 'seed', 'emergency', 'owner', 'reach', 'service', 'lightning', 'federation', 'promise', 'bond'];
  nodeState(home).save({ origin: 'new', control: 'words', seedOwnerPubkey: pub, owner: { mode: 'seed', pubkey: pub }, done: Object.fromEntries(ALL.map((k) => [k, 1])) });
  const w = createWizard({ state: nodeState(home), release: ROOT, seatPort: 1 });
  const server = http.createServer((q, s) => w.handle(q, s));
  try {
    await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
    const base = `http://127.0.0.1:${server.address().port}`;
    const first = await fetch(`${base}/?t=${w.token}`, { redirect: 'manual', headers: { 'x-arena-wizard': '1' } });
    const cookie = String(first.headers.get('set-cookie') || '').split(';')[0];
    const h = await (await fetch(`${base}/api/owner/handoff`, { headers: { cookie, 'x-arena-wizard': '1' } })).json();
    assert.equal(h.ok, true, h.why);
    assert.ok(!JSON.stringify(h).includes(seedHex), 'the master seed does not leave the installer');
    assert.equal(h.kind, 'owner');
    assert.equal(hex(schnorr.getPublicKey(Buffer.from(h.secret, 'hex'))), pub, 'the owner key the node is bound to');
    assert.equal(h.dev, hex(devSeedFromSeed(words.seed)), 'the developer key the words make');
  } finally { server.close(); rmSync(home, { recursive: true, force: true }); }
});

test('K-03 the pages that take the hand-over keep no seed: the owner page, the node dashboard, the installer\'s Done step', async () => {
  const owner = readFileSync(join(ROOT, 'packages/arena-node/pages/owner.html'), 'utf8');
  const site = readFileSync(join(ROOT, 'packages/arena-web/dist/owner-page.html'), 'utf8');
  const dash = readFileSync(join(ROOT, 'packages/arena-node/src/dashboard.js'), 'utf8');
  const wiz = readFileSync(join(ROOT, 'packages/arena-installer/www/wizard.js'), 'utf8');
  const jsx = readFileSync(join(ROOT, 'packages/arena-web/src/installer/FinishSteps.jsx'), 'utf8');
  for (const [name, text] of [['owner.html', owner], ['owner-page.html', site]]) {
    assert.ok(!/keep\(HSTORE, d\.seed\)/.test(text) && !/keep\('arena-owner-seed:node:' \+ k\.node, k\.seed\)/.test(text), `${name} keeps no handed-over seed`);
    assert.ok(/kind ?=== ?["']owner["']/.test(text), `${name} takes the owner key`);
  }
  assert.ok(!/keep\('arena-owner-seed:'\+base,d\.seed\)/.test(dash), 'the node dashboard keeps no handed-over seed');
  assert.ok(!/seed:\w\.seed/.test(wiz) && /type:"arena-owner-key",kind:\w\.kind,secret:\w\.secret,dev:\w\.dev/.test(wiz), 'the installer bundle posts no seed');
  assert.ok(!/seed: h\.seed/.test(jsx));
  // an older installer still posting a seed: the owner page derives the same owner and developer keys from it and keeps those only
  const line = owner.split('\n').find((l) => l.startsWith('const ownerOfSeed = '));
  assert.ok(line, 'the page derives the keys from a seed an older installer posts');
  const ownerOfSeed = new Function('crypto', `${line.replace(/^const ownerOfSeed = /, 'return ')}`)(webcrypto);
  const got = JSON.parse(await ownerOfSeed(seed));
  assert.deepEqual(got, { how: 'owner', secret: hex(ownerSecretFromSeed(Buffer.from(seed, 'hex'))), dev: hex(devSeedFromSeed(Buffer.from(seed, 'hex'))) });
});
