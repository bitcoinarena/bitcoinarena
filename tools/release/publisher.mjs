#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// BECOME A RELEASE PUBLISHER (kanban #3929, spec §27A.10): a publisher is a key set - 2..16 Ed25519 keys, a threshold of at least 2. This
// prints its id (SHA-256("arena-release-publisher/1" || its first set, keys sorted)) and the string an operator pastes on his owner page
// (arena-publisher:<base64url of { name, genesis, sources }>). Publish both where your users can compare them (your site, your repository).
// Only public keys go in; each key holder signs with tools/release/sign-part.mjs on his own machine, combine-sigs.mjs --publisher checks.
//
//     node tools/release/publisher.mjs --name "<label>" --threshold 2 --key <hex> --key <hex> [--key ...] [--source https://.../latest.json]
//     node tools/release/publisher.mjs --show <arena-publisher:...>      the id, name, keys and sources a string names
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { publisherId, publisherString, parsePublisherString, validGenesis } from '../../packages/arena-installer/src/release-publishers.js';

export function makePublisher(argv) {
  const all = (k) => argv.flatMap((a, i) => (a === k ? [argv[i + 1]] : [])).filter((x) => x !== undefined);
  const one = (k) => all(k)[0];
  const genesis = validGenesis({ threshold: Number(one('--threshold')), keys: all('--key').map((k) => String(k).toLowerCase()) });
  if (!genesis) return { ok: false, why: 'give 2..16 distinct 64-hex public keys (--key) and a threshold of at least 2, at most the keys (--threshold)' };
  const p = { name: one('--name') || 'Unnamed publisher', genesis, sources: all('--source') };
  return { ok: true, id: publisherId(genesis), string: publisherString(p), ...p };
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const a = process.argv.slice(2);
  const show = a.indexOf('--show');
  const r = show >= 0 ? (() => { const x = parsePublisherString(a[show + 1]); return x.ok ? { ok: true, ...x.publisher, string: a[show + 1] } : x; })() : makePublisher(a);
  if (!r.ok) { console.error(r.why); process.exit(2); }
  console.log(`name       ${r.name}\nid         ${r.id}\nshown as   ${r.name} (${r.id.slice(0, 16)})\nthreshold  ${r.genesis.threshold} of ${r.genesis.keys.length}`);
  for (const k of r.genesis.keys) console.log(`key        ${k}`);
  for (const s of r.sources || []) console.log(`source     ${s}`);
  console.log(`\n${r.string}`);
}
