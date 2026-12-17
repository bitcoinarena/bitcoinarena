// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// The UTF-8 codec, checked against the platform's and then past it.
//
// It exists because TextEncoder is a Web API rather than ECMAScript, and the
// engine shells do not have it - but the reason to keep it is stricter than
// portability: TextEncoder silently substitutes U+FFFD for an unpaired
// surrogate, and two implementations disagreeing about whether a substitution
// happened is a protocol fork.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { utf8Encode, utf8Decode } from '../src/utf8.js';

const SAMPLES = ['', 'mempool', 'a b', 'Gruesse', 'Grüße', 'ß', 'é',
                 '日本語', '🚀', '🐋 x'];

test('it agrees with the platform encoder on well-formed input', () => {
  const platform = new TextEncoder();
  for (const s of SAMPLES) {
    const mine = utf8Encode(s), theirs = platform.encode(s);
    assert.deepEqual([...mine], [...theirs], JSON.stringify(s));
  }
});

test('every sample round-trips', () => {
  for (const s of SAMPLES) assert.equal(utf8Decode(utf8Encode(s)), s, JSON.stringify(s));
});

test('unpaired surrogates are refused, not replaced', () => {
  assert.throws(() => utf8Encode('\uD800'), /surrogate/);
  assert.throws(() => utf8Encode('\uD800a'), /surrogate/);
  assert.throws(() => utf8Encode('\uDC00'), /surrogate/);
  // and the platform's answer, for contrast: it substitutes silently
  assert.deepEqual([...new TextEncoder().encode('\uD800')], [0xef, 0xbf, 0xbd]);
});

test('malformed input is rejected rather than repaired', () => {
  const bad = {
    'overlong two-byte NUL': [0xc0, 0x80],
    'overlong three-byte': [0xe0, 0x80, 0x80],
    'surrogate encoded as UTF-8': [0xed, 0xa0, 0x80],
    'beyond U+10FFFF': [0xf5, 0x80, 0x80, 0x80],
    'lone continuation': [0x80],
    'truncated sequence': [0xe2, 0x82],
  };
  for (const [what, bytes] of Object.entries(bad))
    assert.throws(() => utf8Decode(new Uint8Array(bytes)), undefined, what + ' was accepted');
});

// kanban #5215: a seat keeps tens of thousands of decoded contracts; a string built a character at a time stayed a cons-string tree
// (~0.8 KB for a 40-character relay URL). The decoded strings must be flat: 20,000 kept 64-character URLs: ~34 MB of heap as trees before the fix.
test('decoded strings are flat: 20,000 kept URLs stay a few MB of heap', async () => {
  const { spawnSync } = await import('node:child_process');
  const src = new URL('../src/utf8.js', import.meta.url).href;
  const code = `
    const { utf8Encode, utf8Decode } = await import(${JSON.stringify(src)});
    const b = utf8Encode('wss://relay-' + 'x'.repeat(40) + '.example/nostr');
    const keep = []; gc(); gc();
    const before = process.memoryUsage().heapUsed;
    for (let i = 0; i < 20000; i++) keep.push(utf8Decode(b));
    gc(); gc();
    console.log(JSON.stringify({ mb: (process.memoryUsage().heapUsed - before) / 1048576, n: keep.length }));`;
  const r = spawnSync(process.execPath, ['--expose-gc', '--input-type=module', '-e', code], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const { mb, n } = JSON.parse(r.stdout.trim().split('\n').pop());
  assert.equal(n, 20000);
  assert.ok(mb < 8, `20,000 decoded URLs took ${mb.toFixed(1)} MB of heap (a cons-string tree each)`);
});

test('a long string and surrogate pairs across the 4096-unit chunks round-trip', () => {
  const s = 'a'.repeat(4095) + '🚀'.repeat(3000) + 'Grüße'.repeat(2000);
  assert.equal(utf8Decode(utf8Encode(s)), s);
  assert.equal(utf8Decode(new TextEncoder().encode(s)), s);
});
