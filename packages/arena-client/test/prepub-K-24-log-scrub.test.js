// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// PREPUB K-21..K-27 (kanban #4877), "the feedback console-log redaction has gaps": the page keeps its console lines (arena.clientlog, in
// localStorage) and "Copy client logs" / the feedback form hand them out. Only this browser's own seeds and their phrases were cut, by
// exact value, at copy time: a phrase cut short by the 300-character line limit, one typed with other separators or in capitals, someone
// else's phrase, a mistyped one, an nsec, an extended key, a WIF key or a 64-hex secret went through - and the kept copy on disk was raw.
// Now each line is scrubbed by shape when it is kept and again when copied (log-scrub.js scrubLogLine, ARENACLIENT.scrubLogLine).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { scrubLogLine } from '../src/log-scrub.js';
import { phraseFromSeed } from '../src/bip39.js';

const phrase = phraseFromSeed(new Uint8Array(32).fill(7)).words;

test('K-24 a phrase in any spelling, cut short, or with a mistyped word is removed', () => {
  for (const t of [
    `[arena] restore with ${phrase.join(' ')}`,
    `[arena] restore with ${phrase.slice(0, 9).join(' ')}`,                     // cut short by the line limit
    `[arena] ${phrase.map((w) => w.toUpperCase()).join(', ')}`,
    `[arena] ${phrase.map((w, i) => `${i + 1}. ${w}`).join(' ')}`,
    `[arena] ${JSON.stringify(phrase.slice(0, 12))}`,
    `[arena] ${[...phrase.slice(0, 5), 'zebrafoxq', ...phrase.slice(6, 14)].join(' ')}`,   // one word mistyped
  ]) {
    const out = scrubLogLine(t);
    const left = phrase.filter((w) => new RegExp(`\\b${w}\\b`, 'i').test(out));
    assert.ok(left.length <= 2, `${t} -> ${out}`);
  }
});

test('K-24 keys by their shape: nsec, extended keys, WIF, long hex, e-cash', () => {
  const xprv = 'xprv9s21ZrQH143K3QTDL4LXw2F7HEK3wJUD2nW2nRk4stbPy6cq3jPPqjiChkVvvNKmPGJxWUtg6LnF5kejMRNNU3TGtRBeJgk33yuGBxrMPHi';
  for (const k of ['nsec1' + 'q'.repeat(58), xprv, 'cVt4o7BGAig1UXywgGSmARhxMdzP5qvQsxKkSsc1XEkw3tDTQFpy', 'ab'.repeat(32), 'fedimint' + 'a'.repeat(60)]) {
    const out = scrubLogLine(`[arena] got ${k} here`);
    assert.ok(!out.includes(k.slice(8, 30)), `${k} -> ${out}`);
    assert.match(out, /^\[arena\] got .* here$/);
  }
});

test('K-24 an ordinary log line stays as it is', () => {
  for (const t of ['[arena] #4708 the wallet opens on the federation this browser used last', '[arena] round 3f2a9c1b hosted by node ab12cd34 (rank 1)',
    'socket open seat5.testnet.bitcoinarena.io/site/ws', '[arena] player wallet open before any round, 8290 ms'])
    assert.equal(scrubLogLine(t), t);
});

test('K-24 the page scrubs each kept line and the copy with ARENACLIENT.scrubLogLine, and the bundle exports it', () => {
  const page = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
  const keeper = page.slice(page.indexOf("const KEY = 'arena.clientlog'"), page.indexOf('window.ARENA_COPY_LOGS'));
  assert.match(keeper, /const keep = \(kind, text\) => \{\s*lines\.push\(at\(\) \+ ' ' \+ kind \+ ' ' \+ scrub\(text\)\.slice\(0, LONGEST\)\)/);
  assert.match(keeper, /return scrub\(clean\(JSON\.stringify\(report, null, 1\), secrets\(\)\)\);/);
  const bundle = readFileSync(new URL('../tools/bundle.js', import.meta.url), 'utf8');
  assert.match(bundle, /walk\(SRC \+ 'log-scrub\.js'\)/);
  assert.match(bundle, /scrubLogLine: scrubLogLine/);
});
