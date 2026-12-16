#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE NEWEST RELEASE, FOR THE OWNER PAGE ("a new release is available"). Writes <out>/latest.json from a release's
// SHA256SUMS: its version, tag, commit, release page and assets; tools/release/sign-part.mjs <out>/latest.json <key> per key holder and
// combine-sigs.mjs <out> latest.json sign it (kanban #3920: key 1 in latest.json.sig for older nodes), and both are published at https://testnet.bitcoinarena.io/release/. A seat reads them (/owner/version) and offers
// the update only when the signature verifies.
//
//     [ARENA_RELEASE_NETWORK=testnet4] [ARENA_RELEASE_REPO=bitcoinarena/bitcoinarena] node tools/release/latest.mjs <version> <commit> <dir holding SHA256SUMS> <out dir>
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { parseSums } from '../../packages/arena-installer/src/release-verify.js';
// [download.json]: where nodes fetch the assets (tools/release/unlisted.mjs) - signed with the rest
const [version, commit, dir, out, downloadFile] = process.argv.slice(2);
if (!version || !/^[0-9a-f]{40}$/.test(commit || '') || !dir || !out) { console.error('usage: latest.mjs <version> <commit> <dir with SHA256SUMS> <out dir>'); process.exit(2); }
const parsed = parseSums(readFileSync(`${dir}/SHA256SUMS`, 'utf8'));
if (!parsed || !parsed.size) { console.error(`${dir}/SHA256SUMS is empty, malformed or repeats a file name`); process.exit(2); }
const assets = Object.fromEntries(parsed);
const tag = `v${version}`;
const download = downloadFile ? JSON.parse(readFileSync(downloadFile, 'utf8')) : undefined;
// kanban #5048 (review 1214): the network and the release repository are the publisher's, not fixed here - ARENA_RELEASE_NETWORK (testnet4,
// mainnet, ...) and ARENA_RELEASE_REPO (owner/name), the current values by default
const network = process.env.ARENA_RELEASE_NETWORK || 'testnet4';
const repo = process.env.ARENA_RELEASE_REPO || 'bitcoinarena/bitcoinarena';
if (!/^[a-z0-9]{2,32}$/.test(network)) { console.error(`ARENA_RELEASE_NETWORK: a network name (testnet4, mainnet), not '${network}'`); process.exit(2); }
if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) { console.error(`ARENA_RELEASE_REPO: owner/name, not '${repo}'`); process.exit(2); }
const latest = { network, version, tag, commit, publishedMs: Date.now(), release: `https://github.com/${repo}/releases/tag/${tag}`, assets, ...(download ? { download } : {}) };
mkdirSync(out, { recursive: true });
writeFileSync(`${out}/latest.json`, JSON.stringify(latest, null, 2) + '\n');
console.log(`${out}/latest.json: ${tag}, ${Object.keys(assets).length} assets`);
