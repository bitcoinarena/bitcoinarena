// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A LOG LINE WITH NO SECRET IN IT (prepub K-24, kanban #4877). The page keeps its console lines in this browser's store and hands them out
// ("Copy client logs", the feedback form). It cut only this browser's own seeds and phrases, by exact value, at copy time - a phrase cut
// short by the line limit, typed with other separators or in capitals, another wallet's or a mistyped one, and keys of every other
// spelling went through, and the kept copy was raw. scrubLogLine removes them by their shape:
//   a run of 6 or more BIP-39 words (any case, any separators of up to 8 non-letters between them - list numbers, commas, JSON quotes),
//   with at most one non-word among them (a typo);
//   nsec/ncryptsec keys, extended private keys, WIF keys, hex runs of 32 or more digits, fedimint e-cash notes.
// Ordinary log lines stay as they are.
import { BIP39_ENGLISH } from './bip39-wordlist.js';

const WORDS = new Set(BIP39_ENGLISH);
const RUN_LEAST = 6, GAP_MOST = 8;
const KEYS = [
  [/\b(?:nsec|ncryptsec)1[0-9a-z]{20,}\b/gi, '[key]'],
  [/\b[xtyzuvXYZUV]prv[1-9A-HJ-NP-Za-km-z]{100,112}\b/g, '[key]'],
  [/fedimint[0-9a-z]{40,}/gi, '[ecash]'],
  [/\b[5KLc9][1-9A-HJ-NP-Za-km-z]{50,51}\b/g, '[key]'],
  [/(?<![0-9a-f])[0-9a-f]{32,}(?![0-9a-f])/gi, '[hex]'],
];

/** The [from, to) spans of phrase-like runs of BIP-39 words in `s`. */
export function wordRunSpans(s) {
  const spans = [];
  let run = null;   // { from, to, words, miss: { from, to } | null, missUsed }
  const close = () => { if (run && run.words >= RUN_LEAST) spans.push([run.from, run.to]); run = null; };
  let prevEnd = -1;
  for (const m of s.matchAll(/[A-Za-z]+/g)) {
    const from = m.index, to = from + m[0].length;
    const gapOk = prevEnd >= 0 && from - prevEnd <= GAP_MOST;
    prevEnd = to;
    // a line's tag ("[arena]") is not part of a phrase
    if (s[from - 1] === '[' && s[to] === ']') { close(); continue; }
    const word = WORDS.has(m[0].toLowerCase());
    if (run && !gapOk) close();
    if (word) {
      if (!run) run = { from, to, words: 1, miss: null, missUsed: false };
      else { run.to = to; run.words++; if (run.miss) { run.missUsed = true; run.miss = null; } }
    } else if (run) {
      if (run.miss || run.missUsed) close();
      else run.miss = { from, to };
    }
  }
  close();
  return spans;
}

/** `line` with phrase-like word runs and keys removed. */
export function scrubLogLine(line) {
  let s = String(line ?? '');
  for (const [re, by] of KEYS) s = s.replace(re, by);
  for (const [a, b] of wordRunSpans(s).reverse()) s = s.slice(0, a) + '[words]' + s.slice(b);
  return s;
}
