// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE PROTOCOL BUMP GATE (kanban #5113, prevention after 2026-12-14): in the release checklist and before every seat roll, every hosted game
// version's creation version - max(its floor, min(the network's newest, the most its pinned client reads)) - is put to its pinned client
// (client-reads.js, #5110). A newest version that cannot read it, or an apps.lock pin that says another most than the client reads, fails.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gate, registrationsOf, treeAppModules } from '../tools/client-reads-gate.mjs';
import { fromHex } from '../../arena-protocol/src/hash.js';

const sha = (b) => createHash('sha256').update(b).digest('hex');
const DEV = JSON.parse(readFileSync(new URL('../../../apps.lock.json', import.meta.url), 'utf8')).protocolMostDeveloper;
const lib = (list) => `const PROTOCOL_VERSION = 1;\nconst SUPPORTED_PROTOCOL_VERSIONS = Object.freeze([${list.join(', ')}]);\n`;
function reg(gameName, version, list, { required = 40, dev = 'ee'.repeat(32) } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'gate-5113-'));
  const s = Buffer.from(lib(list)); writeFileSync(join(dir, 'a.js'), s);
  const html = Buffer.from(`<!doctype html><script src="/asset/${sha(s)}"></script>`); writeFileSync(join(dir, 'client.html'), html);
  return { manifest: { gameName, version, gameDevPubkey: fromHex(dev), clients: [fromHex(sha(html))], requiredProtocolVersion: required },
    clientUrls: [pathToFileURL(join(dir, 'client.html')).href], assets: [{ url: pathToFileURL(join(dir, 'a.js')).href, type: 'js', hash: sha(s) }] };
}
const TO40 = ['PROTOCOL_VERSION', 2, 38, 40], TO41 = [...TO40, 41];

test('#5113 every game version this tree hosts is readable at the version its rounds would be created at', async () => {
  const { regs } = await registrationsOf({ modules: treeAppModules() });
  const r = gate(regs);
  for (const x of r.rows.filter((y) => y.newest)) console.log(`  ${x.level} ${x.game}@${x.version}: ${x.why}`);
  assert.ok(regs.length >= 4, `the tree's apps are loaded (${regs.length})`);
  assert.ok(r.rows.some((x) => x.game === 'orange-pill-run' && x.level === 'pass' && x.creation === 40), 'Orange Pill Run created at 40, read by its client');
  assert.equal(r.ok, true, r.rows.filter((x) => !x.ok).map((x) => `${x.game}@${x.version}: ${x.why}`).join('; '));
});

test('#5113 a bump that leaves the newest version without a readable version fails; an older version only warns', () => {
  // the manifest's floor is 41 and its client reads to 40: no version its rounds can be created at is readable
  const r = gate([reg('g', 2, TO40, { required: 41 }), reg('g', 1, TO40, { required: 41 })], { network: 41 });
  assert.equal(r.ok, false);
  assert.deepEqual(r.rows.map((x) => [x.version, x.level]), [[2, 'fail'], [1, 'warn']]);
  assert.match(r.rows[0].why, /created at 41 .* cannot read protocol 41/);
  assert.equal(gate([reg('g', 2, TO41, { required: 41 })], { network: 41 }).ok, true);
  assert.equal(gate([reg('g', 2, TO40)], { network: 41 }).rows[0].creation, 40, 'min(network, client most): 40, readable');
});

test('#5113 an apps.lock pin ABOVE what the pinned client reads fails (the hand-kept text drifted)', () => {
  // apps.lock.json pins btc-updown-15m@28 at 41; a client of that name and version that reads only to 40 is a drift
  const r = gate([reg('btc-updown-15m', 28, TO40, { dev: DEV })], { network: 41 });
  assert.equal(r.ok, false);
  assert.match(r.rows[0].why, /apps\.lock\.json protocolMost says 41, the pinned client [0-9a-f]{8} reads up to 40/);
  assert.equal(gate([reg('btc-updown-15m', 28, TO41, { dev: DEV })], { network: 41 }).ok, true);
});

test('#6147 a client past a list limit fails the gate for the newest version, and warns for an older one', () => {
  const long = [...TO41, ...Array.from({ length: 1500 }, () => 41)];
  const r = gate([reg('g', 2, long), reg('g', 1, long)], { network: 41 });
  assert.equal(r.ok, false);
  assert.deepEqual(r.rows.map((x) => [x.version, x.level]), [[2, 'fail'], [1, 'warn']]);
  assert.match(r.rows[0].why, /list is longer than 4096 bytes/);
});

test('#5113 the gate is in the release checklist: CI\'s release test job and tools/release/README.md', () => {
  const ci = readFileSync(new URL('../../../.github/workflows/release.yml', import.meta.url), 'utf8');
  assert.match(ci, /node tools\/client-reads-gate\.mjs/);
  const doc = readFileSync(new URL('../../../tools/release/README.md', import.meta.url), 'utf8');
  assert.match(doc, /client-reads-gate\.mjs/);
  assert.match(doc, /before every seat roll/i);
});

test('#5254 an apps.lock pin BELOW what the pinned client reads is an intended cap (ruling #5234 (a)): it passes and caps the creation version', () => {
  // apps.lock.json pins btc-updown-15m@28 at 41; a client of that name and version reading up to 42 is capped at 41, not a drift
  const r = gate([reg('btc-updown-15m', 28, [...TO41, 42], { dev: DEV })], { network: 42 });
  assert.equal(r.ok, true, r.rows.map((x) => x.why).join('; '));
  assert.equal(r.rows[0].creation, 41, 'created at the pin, not at the client most');
  // the other side stays: a pin of 41 over a client that reads only to 40 still fails
  assert.equal(gate([reg('btc-updown-15m', 28, TO40, { dev: DEV })], { network: 41 }).ok, false);
});
