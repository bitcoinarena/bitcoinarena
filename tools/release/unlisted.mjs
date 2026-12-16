#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A RELEASE FOR NODES ONLY (2026-10-19: "Publish it on a but unlisted for now, only nodes see it. Later it's going to be
// on public GitHub"): each asset of <dir> split into pieces under Cloudflare Pages' 25 MiB file limit, written beside SHA256SUMS and its
// signature into <page>/release/u/<folder>/v<version>/ - a path no page links; the signed latest.json names it (latest.mjs's 5th argument).
// A node joins the pieces and checks the whole asset's SHA-256 (auto-update.js).
//     [ARENA_RELEASE_SITE=https://testnet.bitcoinarena.io] node tools/release/unlisted.mjs <version> <dir: assets + SHA256SUMS + SHA256SUMS.sig + SHA256SUMS.sigs [+ KEYSET-*.json]> <page dir> <folder> <out download.json>
import { readFileSync, writeFileSync, mkdirSync, readdirSync, statSync, copyFileSync, openSync, readSync, closeSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { parseSums } from '../../packages/arena-installer/src/release-verify.js';
const PIECE = 24 * 1024 * 1024;
const [version, dir, page, folder, outFile] = process.argv.slice(2);
if (!version || !dir || !page || !/^[A-Za-z0-9_-]{8,}$/.test(folder || '') || !outFile) { console.error('usage: unlisted.mjs <version> <dir> <page> <folder (8+ of A-Za-z0-9_-)> <out download.json>'); process.exit(2); }
// kanban #5048 (review 1214): the site the pieces are published on is the publisher's - ARENA_RELEASE_SITE, the testnet site by default
const site = String(process.env.ARENA_RELEASE_SITE || 'https://testnet.bitcoinarena.io').replace(/\/+$/, '');
if (!/^https:\/\/[a-z0-9.-]+(:[0-9]+)?$/i.test(site)) { console.error(`ARENA_RELEASE_SITE: an https origin, not '${site}'`); process.exit(2); }
const parsed = parseSums(readFileSync(join(dir, 'SHA256SUMS'), 'utf8'));
if (!parsed || !parsed.size) { console.error(`${dir}/SHA256SUMS is empty, malformed or repeats a file name`); process.exit(2); }
const sums = [...parsed.keys()];
const rel = `release/u/${folder}/v${version}`;
const to = join(page, rel);
mkdirSync(to, { recursive: true });
const parts = {};
for (const name of sums) {
  const file = join(dir, name);
  const size = statSync(file).size;
  const fd = openSync(file, 'r');
  parts[name] = [];
  for (let off = 0, i = 0; off < size; off += PIECE, i++) {
    const n = Math.min(PIECE, size - off);
    const buf = Buffer.alloc(n); readSync(fd, buf, 0, n, off);
    const piece = `${name}.part${String(i).padStart(2, '0')}`;
    writeFileSync(join(to, piece), buf);
    parts[name].push(piece);
  }
  closeSync(fd);
}
for (const f of ['SHA256SUMS', 'SHA256SUMS.sig']) copyFileSync(join(dir, f), join(to, f));
// 2-of-3 (kanban #3920): every key's signature, and the key-set changes (rotation) a node must apply before it checks them
if (!existsSync(join(dir, 'SHA256SUMS.sigs'))) { console.error('no SHA256SUMS.sigs: run tools/release/combine-sigs.mjs first (2 of 3 keys)'); process.exit(2); }
copyFileSync(join(dir, 'SHA256SUMS.sigs'), join(to, 'SHA256SUMS.sigs'));
const keysets = readdirSync(dir).filter((f) => /^KEYSET-\d+\.json$/.test(f)).sort((a, b) => Number(a.slice(7, -5)) - Number(b.slice(7, -5)));
for (const f of keysets) copyFileSync(join(dir, f), join(to, f));
writeFileSync(outFile, JSON.stringify({ base: `${site}/${rel}/`, sums: 'SHA256SUMS', sig: 'SHA256SUMS.sig', sigs: 'SHA256SUMS.sigs', ...(keysets.length ? { keysets } : {}), parts }, null, 2) + '\n');
console.log(`${rel}: ${Object.keys(parts).length} assets in ${Object.values(parts).reduce((a, p) => a + p.length, 0)} pieces`);
