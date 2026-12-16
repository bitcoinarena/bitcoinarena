// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ONE STRICT READER FOR THE OUTER SHA256SUMS FILE (kanban #5041): installer, node and release tools must agree on what every line
// means, refusing a repeated file name (same or different hash) and any malformed line.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkAsset, sumsVerdict, resolveKeyset, parseSums as verifyParseSums, sumsHashOf } from '../src/release-verify.js';
import { checkAssetTrusted, publisherString, changeTrust, emptyTrust } from '../src/release-publishers.js';
import { thresholdConfirm } from '../../arena-node/src/release-latest.js';
import { sumsLine } from '../../arena-node/src/app-bundle.js';
import { parseSums } from '../../../tools/release/sign-part.mjs';
import { sumsWith } from '../../../tools/release/page-bundle.mjs';

const REPO = fileURLToPath(new URL('../../../', import.meta.url));
const sha = (b) => createHash('sha256').update(b).digest('hex');
const mkKey = () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return { priv: privateKey, hex: publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('hex') };
};
const signLines = (ks, bytes) => ks.map((k) => `${k.hex} ${sign(null, bytes, k.priv).toString('base64')}`).join('\n') + '\n';

const k1 = mkKey(), k2 = mkKey();
const keyset = { seq: 1, threshold: 2, keys: [k1.hex, k2.hex] };
const pub = { name: 'Test Pub', genesis: { threshold: 2, keys: [k1.hex, k2.hex] }, sources: [] };
const trust = changeTrust(emptyTrust(), { add: publisherString(pub) }).trust;

const ASSET = 'bitcoin-arena-node-2026.2.0-linux-x64.tar.gz';
const BYTES = Buffer.from('release archive bytes for 5041');
const GOOD = sha(BYTES);
const OTHER = 'f'.repeat(64);
const ALT = 'e'.repeat(64);

function makeDir(sumsText) {
  const dir = mkdtempSync(join(tmpdir(), 'arena-5041-'));
  const file = join(dir, ASSET);
  writeFileSync(file, BYTES);
  const sums = Buffer.from(sumsText, 'utf8');
  const sig = sign(null, sums, k1.priv).toString('base64');
  const sigs = signLines([k1, k2], sums);
  return { dir, file, sums, sig, sigs, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

async function confirmWith(sums, sigs, assets = { [ASSET]: GOOD }) {
  const base = 'https://rel.invalid/v2026.2.0/';
  const files = new Map([
    [`${base}SHA256SUMS`, sums],
    [`${base}SHA256SUMS.sigs`, Buffer.from(sigs)],
  ]);
  const fetcher = async (u) => (files.has(u) ? { status: 200, arrayBuffer: async () => files.get(u) } : { status: 404, arrayBuffer: async () => Buffer.alloc(0) });
  const confirm = thresholdConfirm({ fetcher, release: (b, o) => sumsVerdict(b, { ...o, keyset: resolveKeyset(o.keysets, null, keyset).keyset }) });
  return confirm({ version: '2026.2.0', assets, download: { base, parts: { [ASSET]: [ASSET] } } });
}

test('#5041 installer and node accept a clean outer SHA256SUMS (two-space, binary *, CRLF)', async () => {
  assert.equal(parseSums, verifyParseSums, 'sign-part.mjs and release-verify.js share the one parseSums reader');
  assert.equal(sumsHashOf(Buffer.from(`${GOOD}  ${ASSET}\n`), ASSET), GOOD);
  assert.equal(sumsHashOf(Buffer.from(`${GOOD}  ${ASSET}\n${OTHER}  ${ASSET}\n`), ASSET), null);
  for (const text of [
    `${GOOD}  ${ASSET}\n`,
    `${GOOD} *${ASSET}\r\n`,
    `${GOOD}  ${ASSET}\n${ALT}  PAGE-SHA256SUMS\n`,
  ]) {
    const f = makeDir(text);
    try {
      assert.equal(checkAsset({ file: f.file, sums: f.sums, sig: f.sig, sigs: f.sigs, trusted: keyset }).ok, true);
      assert.equal(checkAssetTrusted({ file: f.file, bytes: BYTES, sums: f.sums, sig: f.sig, sigs: f.sigs, trust }).ok, true);
      assert.equal((await confirmWith(f.sums, f.sigs)).ok, true);
      assert.equal(sumsLine(f.sums, ASSET), GOOD);
      assert.equal(parseSums(f.sums)?.get(ASSET), GOOD);
    } finally { f.cleanup(); }
  }
});

test('#5041 repeated file name (same hash) is refused by installer, node and release tools', async () => {
  const text = `${GOOD}  ${ASSET}\n${GOOD}  ${ASSET}\n`;
  const f = makeDir(text);
  try {
    assert.equal(checkAsset({ file: f.file, sums: f.sums, sig: f.sig, sigs: f.sigs, trusted: keyset }).ok, false, 'checkAsset must refuse repeated name');
    assert.equal(checkAssetTrusted({ file: f.file, bytes: BYTES, sums: f.sums, sig: f.sig, sigs: f.sigs, trust }).ok, false, 'checkAssetTrusted must refuse repeated name');
    assert.equal((await confirmWith(f.sums, f.sigs)).ok, false, 'thresholdConfirm must refuse repeated name');
    assert.equal(sumsLine(f.sums, ASSET), null, 'app-bundle sumsLine must refuse repeated name');
    assert.equal(parseSums(f.sums), null, 'parseSums must refuse repeated name');
    assert.throws(() => sumsWith(text, { 'PAGE-SHA256SUMS': Buffer.from('x') }), 'sumsWith must refuse repeated name');
  } finally { f.cleanup(); }
});

test('#5041 same file under two hashes is refused regardless of order (no first-wins vs last-wins split)', async () => {
  for (const [label, text] of [
    ['good first, wrong second', `${GOOD}  ${ASSET}\n${OTHER}  ${ASSET}\n`],
    ['wrong first, good second', `${OTHER}  ${ASSET}\n${GOOD}  ${ASSET}\n`],
  ]) {
    const f = makeDir(text);
    try {
      assert.equal(checkAsset({ file: f.file, sums: f.sums, sig: f.sig, sigs: f.sigs, trusted: keyset }).ok, false, `checkAsset (${label})`);
      assert.equal(checkAssetTrusted({ file: f.file, bytes: BYTES, sums: f.sums, sig: f.sig, sigs: f.sigs, trust }).ok, false, `checkAssetTrusted (${label})`);
      assert.equal((await confirmWith(f.sums, f.sigs)).ok, false, `thresholdConfirm (${label})`);
      assert.equal(sumsLine(f.sums, ASSET), null, `app-bundle sumsLine (${label})`);
      assert.equal(parseSums(f.sums), null, `parseSums (${label})`);
    } finally { f.cleanup(); }
  }
});

test('#5041 malformed lines (bad hex, extra blanks, slash, dot-segments, junk) are refused everywhere', async () => {
  const cases = [
    ['junk line', `${GOOD}  ${ASSET}\nnot a sums line\n`],
    ['short hash', `${GOOD}  ${ASSET}\nabcd  other.tar.gz\n`],
    ['uppercase hash', `${GOOD.toUpperCase()}  ${ASSET}\n`],
    ['single space separator', `${GOOD} ${ASSET}\n`],
    ['name with interior space', `${GOOD}  ${ASSET}\n${ALT}  foo bar.tar.gz\n`],
    ['name with slash', `${GOOD}  ${ASSET}\n${ALT}  dir/other.tar.gz\n`],
    ['name with backslash', `${GOOD}  ${ASSET}\n${ALT}  dir\\other.tar.gz\n`],
    ['dot-dot name', `${GOOD}  ${ASSET}\n${ALT}  ..\n`],
    ['whitespace-only line', `${GOOD}  ${ASSET}\n   \n`],
  ];
  for (const [label, text] of cases) {
    const f = makeDir(text);
    try {
      assert.equal(checkAsset({ file: f.file, sums: f.sums, sig: f.sig, sigs: f.sigs, trusted: keyset }).ok, false, `checkAsset (${label})`);
      assert.equal(checkAssetTrusted({ file: f.file, bytes: BYTES, sums: f.sums, sig: f.sig, sigs: f.sigs, trust }).ok, false, `checkAssetTrusted (${label})`);
      assert.equal((await confirmWith(f.sums, f.sigs)).ok, false, `thresholdConfirm (${label})`);
      assert.equal(sumsLine(f.sums, ASSET), null, `app-bundle sumsLine (${label})`);
      assert.equal(parseSums(f.sums), null, `parseSums (${label})`);
      assert.throws(() => sumsWith(text, { 'PAGE-SHA256SUMS': Buffer.from('x') }), `sumsWith (${label})`);
    } finally { f.cleanup(); }
  }
});

test('#5041 latest.mjs and unlisted.mjs refuse repeated names and malformed lines', () => {
  for (const [label, text] of [
    ['repeated name', `${GOOD}  ${ASSET}\n${OTHER}  ${ASSET}\n`],
    ['malformed line', `${GOOD}  ${ASSET}\nmalformed line here\n`],
    ['name with space', `${GOOD}  ${ASSET}\n${ALT}  bad name.tar.gz\n`],
  ]) {
    const dir = mkdtempSync(join(tmpdir(), 'arena-5041-cli-'));
    try {
      writeFileSync(join(dir, ASSET), BYTES);
      writeFileSync(join(dir, 'SHA256SUMS'), text);
      writeFileSync(join(dir, 'SHA256SUMS.sig'), 'sig\n');
      writeFileSync(join(dir, 'SHA256SUMS.sigs'), 'sigs\n');
      const out = join(dir, 'out');
      const rLatest = spawnSync(process.execPath, [join(REPO, 'tools/release/latest.mjs'), '2026.2.0', 'a'.repeat(40), dir, out], { encoding: 'utf8' });
      assert.notEqual(rLatest.status, 0, `latest.mjs must refuse ${label}`);
      const page = join(dir, 'page');
      const rUnlisted = spawnSync(process.execPath, [join(REPO, 'tools/release/unlisted.mjs'), '2026.2.0', dir, page, 'folder1234', join(dir, 'dl.json')], { encoding: 'utf8' });
      assert.notEqual(rUnlisted.status, 0, `unlisted.mjs must refuse ${label}`);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

test('#5041 a SHA256SUMS that starts with a byte-order mark is refused as bytes and as text', () => {
  const text = `﻿${GOOD}  ${ASSET}\n`;
  const f = makeDir(text);
  try {
    assert.equal(parseSums(f.sums), null, 'bytes with a BOM');
    assert.equal(parseSums(text), null, 'text with a BOM');
    assert.equal(sumsHashOf(f.sums, ASSET), null);
    assert.equal(sumsLine(f.sums, ASSET), null);
    assert.equal(checkAsset({ file: f.file, sums: f.sums, sig: f.sig, sigs: f.sigs, trusted: keyset }).ok, false);
  } finally { f.cleanup(); }
});
