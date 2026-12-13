// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// TWELVE WORDS FOR A NEW WALLET (kanban #4889, the owner 2026-12-13): a new wallet is written down as 12 BIP-39 words (128 bits and a 4-bit
// checksum); the wallet's 32-byte seed is the tagged hash of those 128 bits, so the same 12 words always open the same wallet. Every
// existing wallet keeps its 24 words: restore takes 12 or 24.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { newShortWallet, seedFromPhrase, phraseFromSeed, seedHexFromInput, SHORT_PHRASE_WORDS } from '../src/bip39.js';

test('#4889 a new wallet: 12 words, and those 12 words give its seed back', () => {
  const w = newShortWallet(() => new Uint8Array(16).fill(9));
  assert.equal(SHORT_PHRASE_WORDS, 12);
  assert.equal(w.words.length, 12);
  assert.equal(w.seed.length, 32);
  const back = seedFromPhrase(w.phrase);
  assert.equal(back.ok, true, back.why);
  assert.deepEqual([...back.seed], [...w.seed]);
  assert.equal(seedFromPhrase(w.words.map((x) => x.toUpperCase()).join('  ')).ok, true, 'case and spaces do not count');
});

test('#4889 12 words are checked: a wrong word or a broken checksum is refused, never another wallet', () => {
  const w = newShortWallet(() => new Uint8Array(16).fill(9));
  const bad = [...w.words]; bad[3] = bad[3] === 'abandon' ? 'ability' : 'abandon';
  assert.equal(seedFromPhrase(bad.join(' ')).ok, false);
  const typo = [...w.words]; typo[0] = 'zebrafoxq';
  assert.match(seedFromPhrase(typo.join(' ')).why, /not in the wordlist/);
  assert.match(seedFromPhrase(w.words.slice(0, 11).join(' ')).why, /12 or 24 words/);
});

test('#4889 an existing wallet\'s 24 words still restore it, and the hex as before', () => {
  const seed = new Uint8Array(32).fill(5);
  const p = phraseFromSeed(seed);
  assert.deepEqual([...seedFromPhrase(p.phrase).seed], [...seed]);
  assert.equal(seedHexFromInput(p.phrase).hex, '05'.repeat(32));
  const w = newShortWallet(() => new Uint8Array(16).fill(1));
  assert.equal(seedHexFromInput(w.phrase).ok, true);
  assert.match(seedHexFromInput('hello world').why, /12 or 24 words/);
});

test('#4889 the login page makes new wallets with 12 words, asks three of them back, restores 12 or 24', () => {
  const js = readFileSync(new URL('../src/verify-page.js', import.meta.url), 'utf8');
  const html = readFileSync(new URL('../src/verify-page.html', import.meta.url), 'utf8');
  assert.match(js, /const w = newShortWallet\(\);/);
  assert.match(js, /showWords\(w\.seed, w\.words\)/);
  assert.match(js, /new Uint32Array\(words\.length\)/);
  assert.ok(!/(?<!12 or )24 words/.test(html.replace(/<!--[\s\S]*?-->/g, '')), 'the page says 12 or 24 words, never 24 alone');
});
