#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE HEADER CHAIN THE PAGE SHIPS (kanban #6017): written before a page is built, committed with it.
//
//     node tools/chain-base.mjs <seat url> <seat url> [...] [--network <64 hex>] [--root <tree>]
//     node tools/chain-base.mjs --check [--root <tree>]
//
// The chain is the one the client itself would take: read from the seats named, agreed by its own rule (headers.js agreedChain: two independent
// sources, most work, the network's anchor), cut BASE_DEEP blocks below the tip so no reorganisation seen on testnet4 (11-14 blocks) reaches it. It
// writes src/arena-ui/chain-<sha256>.bin (headers.js packChain) and names it in packages/arena-client/src/chain-base-compiled.js. Then the
// bundles are built as after any change of the client's source. The older file stays where it is and is named: it goes with the commit that no longer
// needs it.
// HOW OLD IT MAY GET: a base never stops working, each day only adds 80 bytes a block to every seat's answer (about 170 blocks a day on testnet4,
// 14 KB). --check, run before a page is built, refuses one whose last block is over BASE_DAYS old and one whose file is not the pinned one.
import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { agreedChain, agreedChainKey, httpProvider, packChain, unpackChain } from '../packages/arena-client/src/headers.js';
import { chainAnchorsFor } from '../packages/arena-client/src/directory.js';
import { chainWork, blockHashOf } from '../packages/arena-protocol/src/chain.js';
import { NETWORK_ID_TESTNET4 } from '../packages/arena-protocol/src/genesis-ids.js';
import { sha256, toHex, fromHex } from '../packages/arena-protocol/src/hash.js';

export const BASE_DEEP = 144;
export const BASE_DAYS = 14;
const PINS = 'packages/arena-client/src/chain-base-compiled.js', PAGE = 'src/arena-ui';
const timeOf = (h) => new DataView(h.buffer, h.byteOffset + 68, 4).getUint32(0, true);

/** The base cut from an agreed chain: { sha256, headers, bytes, tipTime }. */
export function baseOf(headers, deep = BASE_DEEP) {
  const kept = headers.slice(0, headers.length - deep);
  if (!kept.length) throw new Error(`${headers.length} headers are not more than the ${deep} left out`);
  const bytes = packChain(kept);
  return { sha256: toHex(sha256(bytes)), headers: kept.length, bytes, tipTime: timeOf(kept[kept.length - 1]) };
}

/** Why the pinned files of `root` do not stand, [] when they do. `bases` the pins, `nowMs` the time their age is counted to (null: not counted). */
export function baseRefusals(root, bases, nowMs = null) {
  const why = [];
  for (const [key, pin] of Object.entries(bases)) {
    const file = join(root, PAGE, `chain-${pin.sha256}.bin`);
    if (!existsSync(file)) { why.push(`${key}: ${PAGE}/chain-${pin.sha256}.bin is not there`); continue; }
    const bytes = new Uint8Array(readFileSync(file));
    if (toHex(sha256(bytes)) !== pin.sha256) { why.push(`${key}: the file is not the pinned one`); continue; }
    const headers = unpackChain(bytes), hashes = new Set(headers.map((h) => toHex(blockHashOf(h))));
    if (headers.length !== pin.headers) why.push(`${key}: it holds ${headers.length} headers, the pin says ${pin.headers}`);
    if (!chainWork(headers).ok) why.push(`${key}: its headers are not mined`);
    if (!chainAnchorsFor(key === 'mainnet' ? undefined : fromHex(key)).some((a) => hashes.has(toHex(a)))) why.push(`${key}: it does not hold the network's anchor`);
    const days = nowMs === null ? 0 : (nowMs / 1000 - timeOf(headers[headers.length - 1])) / 86400;
    if (days > BASE_DAYS) why.push(`${key}: its last block is ${days.toFixed(1)} days old, more than ${BASE_DAYS}: write a new one before the page is built`);
  }
  return why;
}

/** Writes `base` for network key `key` into `root`: the file, and the pins with that key's line replaced. Answers the pins' text. */
export function writeBase(root, key, base, bases) {
  const next = { ...bases, [key]: { sha256: base.sha256, headers: base.headers } };
  const at = join(root, PINS), was = readFileSync(at, 'utf8'), head = 'export const CHAIN_BASES = Object.freeze(';
  const from = was.indexOf(head);
  if (from < 0) throw new Error(`${PINS} has no CHAIN_BASES`);
  writeFileSync(join(root, PAGE, `chain-${base.sha256}.bin`), base.bytes);
  const text = `${was.slice(0, from)}${head}${JSON.stringify(next, null, 1)});\n`;
  writeFileSync(at, text);
  return text;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const opt = (k) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args.splice(i, 2)[1] : null; };
  const root = resolve(opt('root') || join(dirname(fileURLToPath(import.meta.url)), '..')), network = opt('network') || toHex(NETWORK_ID_TESTNET4);
  const { CHAIN_BASES } = await import(join(root, PINS));
  if (args[0] === '--check') {
    const why = baseRefusals(root, CHAIN_BASES, Date.now());
    console.log(why.length ? why.join('\n') : `${Object.keys(CHAIN_BASES).length} shipped chain(s) stand`);
    process.exit(why.length ? 1 : 0);
  }
  if (args.length < 2) { console.error('usage: chain-base.mjs <seat url> <seat url> [...] [--network <hex>] [--root <tree>] | --check'); process.exit(2); }
  const got = await agreedChain(args.map((u) => httpProvider(`${u.replace(/\/+$/, '')}/headers`, { tag: u.replace(/\/+$/, '') })), { anchor: chainAnchorsFor(fromHex(network)) });
  if (!got.ok) { console.error(`no chain: ${got.why}${got.refused ? ` (${got.refused})` : ''}`); process.exit(1); }
  const base = baseOf(got.headers);
  writeBase(root, agreedChainKey(fromHex(network)), base, CHAIN_BASES);
  console.log(`${PAGE}/chain-${base.sha256}.bin: ${base.headers} headers in ${base.bytes.length} bytes, up to ${new Date(base.tipTime * 1000).toISOString()}, agreed by ${got.agreed}`);
  const older = readdirSync(join(root, PAGE)).filter((f) => /^chain-[0-9a-f]{64}\.bin$/.test(f) && f !== `chain-${base.sha256}.bin`);
  if (older.length) console.log(`older: ${older.join(', ')}`);
}
