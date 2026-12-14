// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q91 (update path, find-only): a release host / mirror that serves the pieces latest.json names can answer one piece with
// an endless body. The updater reads each piece whole into memory (no byte limit), and only then compares the SHA-256, so the
// release host (or whoever answers for d.base) makes the updater buffer any amount: the seat machine's memory (and, piece after piece,
// its disk under releases/downloads) is filled before the hash check refuses anything.
// SAFE BEHAVIOUR: the updater stops reading a download once it is past the room it checked for a release (RELEASE_ROOM_BYTES, 1 GiB:
// "its archive (about 210 MB) and its unpacked tree (about 550 MB)") and refuses it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { checkOnce, assetNameFor, RELEASE_ROOM_BYTES } from '../src/auto-update.js';

function nodeAt(version = '0.1.0') {
  const root = mkdtempSync(join(tmpdir(), 'wf1489-q91-1-'));
  const home = join(root, 'home'); const rel = join(home, 'releases', `arena-node-${version}-linux-x64`);
  mkdirSync(rel, { recursive: true });
  writeFileSync(join(rel, 'VERSION'), `${version}\n`);
  writeFileSync(join(home, 'arena.conf'), 'port=8470\n');
  writeFileSync(join(home, 'state.json'), JSON.stringify({ release: { path: rel } }));
  return { root, home };
}

test('a release host answering one piece with an endless body: the updater stops reading past the release room', { timeout: 120000 }, async () => {
  const { home } = nodeAt();
  const name = assetNameFor('0.1.1', 'linux', 'x64');
  const base = 'https://testnet.bitcoinarena.io/release/u/folder123/v0.1.1/';
  const genuine = Buffer.from('the genuine asset');
  const want = createHash('sha256').update(genuine).digest('hex');
  const CHUNK = 8 * 2 ** 20;
  const chunk = new Uint8Array(CHUNK);
  let delivered = 0, overran = false, cancelled = false;
  const endless = () => ({
    getReader: () => ({
      read: async () => {
        if (delivered > RELEASE_ROOM_BYTES + 4 * CHUNK) { overran = true; throw new Error('the test stream ends here: the updater read past the release room'); }
        delivered += CHUNK;
        return { done: false, value: chunk };
      },
      cancel: async () => { cancelled = true; },
      releaseLock: () => {},
    }),
    cancel: async () => { cancelled = true; },
  });
  const fetcher = async (url, o = {}) => {
    if (o.method === 'HEAD') return { status: 200, headers: { get: () => null } };
    if (url === `${base}${name}.part00`) return { status: 200, body: endless() };
    return { status: 404, arrayBuffer: async () => Buffer.alloc(0) };
  };
  const latest = async () => ({ latest: { version: '0.1.1', assets: { [name]: want },
    download: { base, sums: 'SHA256SUMS', sig: 'SHA256SUMS.sig', parts: { [name]: [`${name}.part00`] } } }, newer: true });
  let applied = 0;
  const r = await checkOnce({ home, latest, fetcher, platform: 'linux', arch: 'x64', freeBytes: () => 64 * 2 ** 30,
    verifyAsset: () => ({ ok: false, why: 'not reached' }), unpack: () => { throw new Error('unpacked'); }, apply: async () => { applied++; return { ok: true }; } });
  assert.equal(r.ok, false);
  assert.equal(applied, 0);
  assert.equal(overran, false, `the updater read ${Math.round(delivered / 2 ** 20)} MiB of one piece (the release room is ${RELEASE_ROOM_BYTES / 2 ** 20} MiB) and only stopped because the test stream ended: no byte limit on a release download (cancelled: ${cancelled})`);
});
