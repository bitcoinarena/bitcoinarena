// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// wf1489 r42 census-2: the early reseat's word pull (early-reseat-seat.js pull + takeWords). pull() flattens every seat's GET /claim-key-stalled
// answer in seat order, and takeWords reads only the first WORDS_PER_TABLE (256) items of that flat list. One seat - listed before the members
// whose words count - that answers 256 junk words (any object) fills the whole slice: the honest members' STALLED words are never read, no
// f+1 trigger forms here, and the table is never reseated (P4: one of k-of-n blocks all). Safe behaviour: one seat's answer cannot keep the
// other seats' valid words out (a cap per answer, not one cut over the joined list).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { createEarlyReseat, WORDS_PER_TABLE } from '../src/early-reseat-seat.js';
import { toHex, taggedHash } from '../../arena-protocol/src/hash.js';
import { makeStalled } from '../../arena-protocol/src/early-reseat.js';

const ANCHOR = toHex(new Uint8Array(32).fill(0xa7));
const secrets = Array.from({ length: 8 }, (_, i) => taggedHash('TEST/r42-census-2', Uint8Array.of(i)));
const pks = secrets.map((s) => schnorr.getPublicKey(s));
const seated = pks.slice(0, 7).map(toHex).sort();
const ctx = { anchorHex: ANCHOR, seriesId: null, roundIndex: 0, ownNodes: seated, drawn: pks.slice(0, 7), slots: 7 };
// the word each honest member serves: STALLED for key epoch 1 of the table's own seating
const wordOf = (i) => makeStalled({ anchor: ANCHOR, keyEpoch: 1, tip: 100, nodes: seated, absent: [], signer: toHex(pks[i]) }, (d) => schnorr.sign(d, secrets[i]));

function seatWith(seatUrls, answers) {
  const fetcher = async (u) => {
    const base = Object.keys(answers).find((b) => String(u).startsWith(b));
    return new Response(JSON.stringify(answers[base]), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return createEarlyReseat({ db: openStore(':memory:'), me: pks[7], sign: (d) => schnorr.sign(d, secrets[7]),
    verify: (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } }, fetcher, seats: () => seatUrls, log: () => {} });
}

test('control: the honest members\' words pulled from their seats are all kept', async () => {
  const urls = [1, 2, 3].map((i) => `https://seat${i}.example`);
  const s = seatWith(urls, Object.fromEntries(urls.map((u, j) => [u, { words: [wordOf(j + 1)] }])));
  s.takeWords(await s.pull(ANCHOR), ctx);
  assert.equal(s.wordsOf(ANCHOR).length, 3);
});

test('one seat answering WORDS_PER_TABLE junk words does not keep the honest members\' STALLED words out', async () => {
  const evil = 'https://seat0.example';
  const urls = [evil, ...[1, 2, 3].map((i) => `https://seat${i}.example`)];
  const answers = { [evil]: { words: Array.from({ length: WORDS_PER_TABLE }, () => ({})) } };
  urls.slice(1).forEach((u, j) => { answers[u] = { words: [wordOf(j + 1)] }; });
  const s = seatWith(urls, answers);
  s.takeWords(await s.pull(ANCHOR), ctx);
  const kept = s.wordsOf(ANCHOR).length;
  console.log(`words kept after one seat answered ${WORDS_PER_TABLE} junk items: ${kept} of the 3 honest members' valid words`);
  assert.equal(kept, 3, 'one seat\'s junk answer filled takeWords\' 256-item cut of the joined pull: the honest members\' words were never read');
});
