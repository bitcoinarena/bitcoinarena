// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5400: the play page's inline hashes are found in one linear pass, with the same blocks as before
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { inlineHashes } from '../src/hosted-client.js';

const old = (bytes, tag) => {
  const html = Buffer.from(bytes).toString('utf8');
  const re = tag === 'script' ? /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi : /<style\b([^>]*)>([\s\S]*?)<\/style\s*>/gi;
  const out = [];
  for (const m of html.matchAll(re)) { if (tag === 'script' && /(^|\s)src\s*=/i.test(m[1])) continue; out.push(`'sha256-${createHash('sha256').update(m[2], 'utf8').digest('base64')}'`); }
  return out;
};

test('#5400 same hashes as the old regex on honest and odd clients', () => {
  const cases = [
    '<html><script>a()</script><script src="/asset/x.js"></script><SCRIPT type="module">b()</SCRIPT ><style>p{}</style><Style media=x>q{}</style  ></html>',
    '<script>one</script >two</script><script>three',
    '<scripts>no</scripts><script>x</script><style>y</style',
    '<script\n src = "a"></script><script data-src="b">c</script>',
    '',
  ];
  for (const c of cases) for (const t of ['script', 'style']) assert.deepEqual(inlineHashes(Buffer.from(c), t), old(Buffer.from(c), t), `${t}: ${c}`);
});

test('#5400 512 KiB of unclosed openers is linear, not seconds', () => {
  for (const unit of ['<script>', '<style>', '<script', '</script x']) {
    const big = Buffer.from(unit.repeat(Math.ceil(512 * 1024 / unit.length)));
    for (const t of ['script', 'style']) {
      const t0 = performance.now(); inlineHashes(big, t); const ms = performance.now() - t0;
      assert.ok(ms < 200, `${unit} ${t}: ${ms.toFixed(0)} ms`);
    }
  }
});
