// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4844 (audit wf20 f0-collusion-installer-1): ONE release key of a 2-of-3 publisher set (below the threshold) plus ONE colluding census
// node - or one of several sources - pinned every node's release offer on a made-up version for good: latest.json is believed under a single key,
// the newest offer won and the reader never went lower than the one held, so an offer for 2099.0.0 that no threshold-signed SHA256SUMS backs hid
// the real next release and auto update stalled on "refused". Safe: an offer counts (held, over another, from a node) only when its own
// SHA256SUMS passes the threshold; the genuine next release is offered.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import * as rl from '../src/release-latest.js';
import { sumsSigned, sumsVerdict, resolveKeyset } from '../../arena-installer/src/release-verify.js';

const keyPair = () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return { privateKey, hex: publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('hex') };
};
const sha = (b) => createHash('sha256').update(b).digest('hex');

test('#4844: one key below the threshold plus one census node or source do not pin the offer on a version no threshold signs', async () => {
  const k1 = keyPair(), k2 = keyPair(), k3 = keyPair();
  const keyset = { seq: 0, threshold: 2, keys: [k1.hex, k2.hex, k3.hex] };
  const files = new Map();   // url -> bytes
  const sigLine = (b, ks) => ks.map((k) => `${k.hex} ${sign(null, b, k.privateKey).toString('base64')}`).join('\n') + '\n';
  // a release: its asset, SHA256SUMS signed by `ks`, latest.json (signed by `offerKey` alone, as an offer is) at `at`
  const release = (version, host, ks, offerKey, at) => {
    const base = `https://${host}/v${version}/`, name = `bitcoin-arena-node-${version}-linux-x64.tar.gz`, asset = Buffer.from(`asset ${version}`);
    const sums = Buffer.from(`${sha(asset)}  ${name}\n`);
    files.set(`${base}SHA256SUMS`, sums); files.set(`${base}SHA256SUMS.sigs`, Buffer.from(sigLine(sums, ks)));
    const body = Buffer.from(JSON.stringify({ version, assets: { [name]: sha(asset) }, download: { base, parts: { [name]: [name] } } }));
    files.set(at, body); files.set(`${at}.sig`, Buffer.from(sign(null, body, offerKey.privateKey).toString('base64')));
  };
  const fetcher = async (u) => (files.has(u) ? { status: 200, arrayBuffer: async () => files.get(u) } : { status: 404, arrayBuffer: async () => Buffer.alloc(0) });
  const SITE = 'https://site.invalid/release/latest.json', MIRROR = 'https://mirror.invalid/release/latest.json', NODE = 'https://evil-node.invalid/release/latest.json';
  release('2026.2.0', 'site.invalid', [k1, k2], k1, SITE);
  release('2099.0.0', 'evil-node.invalid', [k3], k3, NODE);   // k3 alone signs both the offer and its SHA256SUMS
  const confirm = typeof rl.thresholdConfirm === 'function'
    ? rl.thresholdConfirm({ fetcher, release: (sums, o) => sumsVerdict(sums, { ...o, keyset: resolveKeyset(o.keysets, null, keyset).keyset }) }) : undefined;
  const verify = (b, s) => sumsSigned(b, s, null, keyset);
  let t = 1_000_000;
  const reader = rl.latestReleaseReader({ url: SITE, more: async () => [NODE], fetcher, verify, confirm, now: () => t, ttlMs: 1000, random: () => 0 });
  const first = await reader.read('2026.2.0');
  assert.equal(first.latest.version, '2026.2.0', `a census node's offer no threshold backs is not taken, got ${first.latest.version}`);
  // the publisher releases 2026.3.0 for real (SHA256SUMS signed by the threshold)
  release('2026.3.0', 'site.invalid', [k1, k2], k1, SITE);
  t += 10 * 60_000;
  const later = await reader.read('2026.2.0');
  assert.equal(later.latest.version, '2026.3.0', `the genuine next release must be offered, got ${later.latest.version}`);
  assert.equal(later.newer, true);

  // a publisher with several sources, one compromised (k3's 2099.0.0 there): the backed release wins, and is what is held
  release('2099.0.0', 'mirror.invalid', [k3], k3, MIRROR);
  const two = rl.latestReleaseReader({ url: SITE, urls: [MIRROR], fetcher, verify, confirm });
  assert.equal((await two.read('2026.2.0')).latest.version, '2026.3.0', 'a compromised source with one key does not outrank the backed release');
  // an old, genuinely signed SHA256SUMS re-used under a new number backs nothing
  const old = 'https://site.invalid/v2026.2.0/';
  const reuse = Buffer.from(JSON.stringify({ version: '2099.1.0', assets: JSON.parse(files.get(SITE).toString()).assets, download: { base: old, parts: {} } }));
  files.set(MIRROR, reuse); files.set(`${MIRROR}.sig`, Buffer.from(sign(null, reuse, k3.privateKey).toString('base64')));
  const three = rl.latestReleaseReader({ url: SITE, urls: [MIRROR], fetcher, verify, confirm });
  assert.equal((await three.read('2026.2.0')).latest.version, '2026.3.0', 'an older real SHA256SUMS does not back a made-up version');
});
