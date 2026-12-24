// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6149: the holders' words on a claim they cannot judge alike, and what a seat's book makes of them. No server, a clock held here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { createClaimWords } from '../src/claim-words.js';
import { createSlashClaimBook } from '../src/served-file-claims.js';
import { slashClaimWordDigest } from '../../arena-protocol/src/served-file.js';
import { taggedHash, toHex } from '../../arena-protocol/src/hash.js';

const bytes = (tag, n) => taggedHash(`ARENA/test/${tag}`, new TextEncoder().encode(String(n)));
const holder = (n) => { const sk = bytes('Holder6149', n); return { sk, hex: toHex(schnorr.getPublicKey(sk)) }; };
const HOLDERS = [0, 1, 2, 3].map(holder), PROOF = toHex(bytes('Proof', 1)), ID = toHex(bytes('Ticket', 1));
const wordBy = (h, lockedMsat = '5', id = ID) => ({ seat: h.hex, sig: toHex(schnorr.sign(slashClaimWordDigest({ slashId: PROOF, ticketId: id, lockedMsat }), h.sk)) });

/** The words as seat `me` gathers them: `answers` holder number -> what POST /slash-claim says there. */
function wordsAt(me, answers = {}, { shares = [1, 1, 1, 1], keys, now } = {}) {
  const asked = [];
  const w = createClaimWords({ me: HOLDERS[me].hex, sign: (d) => schnorr.sign(d, HOLDERS[me].sk), verify: (sig, d, key) => schnorr.verify(sig, d, key), ...(now && { now }),
    bearersOf: async () => keys ?? [{ shares: new Map(HOLDERS.map((h, i) => [h.hex, shares[i]])), need: 3 }],
    basesOf: async () => new Map(HOLDERS.map((h, i) => [h.hex, String(i)])),
    post: async (base) => { asked.push(Number(base)); const said = answers[base]; if (said instanceof Error) throw said; return said ?? { ok: false }; } });
  return { ...w, asked };
}
const ask = { id: ID, lockedMsat: '5', claim: {}, own: true };

test('#6149 words decide a claim from the signing threshold of shares on, each seat\'s once and only over that statement', async () => {
  const w = wordsAt(0), [a, b, c] = HOLDERS;
  const decided = async (words) => (await w.decisive(PROOF, ID, '5', words))?.length ?? null;
  assert.equal(await decided([wordBy(a), wordBy(b), wordBy(c)]), 3);
  assert.equal(await decided([wordBy(a), wordBy(b)]), null);
  assert.equal(await decided([wordBy(a), wordBy(b), wordBy(b)]), null);
  assert.equal(await decided([wordBy(a), wordBy(b), wordBy(holder('stranger'))]), null);
  assert.equal(await decided([wordBy(a), wordBy(b), wordBy(c, '4')]), null);
  assert.equal(await decided([wordBy(a), wordBy(b), wordBy(c, '5', toHex(bytes('Ticket', 2)))]), null);
  assert.equal((await wordsAt(0, {}, { shares: [2, 1, 1, 1] }).decisive(PROOF, ID, '5', [wordBy(a), wordBy(b)]))?.length, 2, 'shares count, not seats');
});

test('#6149 a gathering ends decided, not decided, or unknown where the holders are not read', async () => {
  const word = (i) => ({ ok: true, word: wordBy(HOLDERS[i]) });
  assert.equal((await wordsAt(0, { 1: word(1), 2: word(2) }).gather(PROOF, ask)).words.length, 3);
  assert.deepEqual(await wordsAt(0, { 1: word(1), 2: { ok: true, word: wordBy(HOLDERS[2], '4') } }).gather(PROOF, ask), { words: null });
  assert.deepEqual(await wordsAt(0, { 1: word(1), 2: word(2) }).gather(PROOF, { ...ask, own: false }), { words: null }, 'a seat that took it on words gives none');
  assert.equal(await wordsAt(0, {}, { keys: [] }).gather(PROOF, ask), null);
});

test('#6149 a holder that let one gathering run into its time limit does not hold up the next', async () => {
  let clock = 1000;
  const slow = Object.assign(new Error('too late'), { name: 'TimeoutError' }), w = wordsAt(0, { 3: slow }, { now: () => clock });
  await w.gather(PROOF, ask);
  await w.gather(PROOF, ask);
  assert.deepEqual(w.asked, [1, 2, 3, 1, 2]);
  clock += 30000;
  await w.gather(PROOF, ask);
  assert.deepEqual(w.asked.slice(5), [1, 2, 3]);
});

/** A book with one settled claim in it, and what it sent. */
function bookWith(claim = {}) {
  const db = openStore(':memory:'), t = { now: 1_000_000 }, sent = [];
  const book = createSlashClaimBook({ db, peers: () => [{ base: 'http://peer' }], settleMs: 1000, gapMs: 0, now: () => t.now, fetchFn: async (_, o) => { sent.push(JSON.parse(o.body)); return {}; } });
  const of = (o = {}) => ({ ticket: { id: ID }, payTo: 'aa', sig: 'bb', atMs: 5, stamp: { seat: 'cc', atMs: 5, sig: 'dd' }, raw: { ticket: { id: ID }, sigs: [] }, locked: { amountMsat: '5', sigs: [] }, ...claim, ...o });
  book.take(PROOF, of());
  t.now += 2000;
  return { book, t, sent, of, listed: (asked) => book.claims(PROOF, asked).filter((c) => !c.apart).length };
}
const WORDS = [wordBy(HOLDERS[0]), wordBy(HOLDERS[1]), wordBy(HOLDERS[2])];
const theirs = new Map([[ID, { atMs: 5, payTo: 'aa', sig: 'bb', lockedMsat: '5' }]]), none = new Map();

test('#6149 a claim without the holders\' words is in no list and required of no asker, and one whose asker has it is', () => {
  const { book, listed } = bookWith(), restsOn = book.wire(PROOF, [ID]);
  assert.equal(book.unborne(PROOF, restsOn, none).length, 1, 'to be asked for before it is insisted on');
  assert.equal(book.borne(PROOF, ID, '5', null), true);
  assert.deepEqual([listed(null), listed(none), listed(theirs)], [0, 0, 1]);
  assert.deepEqual([book.unborne(PROOF, restsOn, none), book.refusal(PROOF, restsOn, { asked: none, why: null })], [[], null]);
});

test('#6149 a claim alone is asked for again after a minute, then twice as long each time up to an hour', () => {
  const { book, t } = bookWith(), waits = [];
  for (let k = 0; k < 9; k++) {
    book.borne(PROOF, ID, '5', null);
    let ms = 0;
    while (!book.aloneDue(PROOF).length) { ms += 60e3; t.now += 60e3; }
    waits.push(ms / 60e3);
  }
  assert.deepEqual(waits, [1, 2, 4, 8, 16, 32, 60, 60, 60]);
});

test('#6149 once the holders decide a claim alone it is listed, required, and passed on with their words', () => {
  const { book, listed, sent, t } = bookWith(), restsOn = book.wire(PROOF, [ID]);
  book.borne(PROOF, ID, '5', null);
  t.now += 2000;
  book.borne(PROOF, ID, '5', WORDS);
  assert.deepEqual([listed(null), listed(none)], [1, 1]);
  assert.deepEqual(book.unborne(PROOF, restsOn, none), []);
  assert.match(book.refusal(PROOF, restsOn, { asked: none, why: null }).why, /^this seat holds a claim your list leaves out/);
  assert.deepEqual(sent.at(-1).words, WORDS);
  book.borne(PROOF, ID, '5', null);
  assert.equal(listed(null), 1, 'a later gathering that found fewer takes nothing back');
});

test('#6149 a claim taken on the holders\' words stays one this seat did not judge until it judges that very statement', () => {
  const { book, of } = bookWith({ words: WORDS, byWords: true });
  book.take(PROOF, of({ atMs: 4, words: undefined, byWords: undefined, locked: { amountMsat: '4', sigs: [] } }));
  assert.equal(book.held(PROOF, ID).atMs, 4, 'the better claim is kept');
  assert.deepEqual([book.held(PROOF, ID).byWords, book.held(PROOF, ID).locked.amountMsat], [true, '5']);
  book.take(PROOF, of({ words: undefined, byWords: undefined, locked: { amountMsat: '5', sigs: ['own'] } }));
  assert.deepEqual([book.held(PROOF, ID).byWords, book.held(PROOF, ID).locked.sigs, book.held(PROOF, ID).words], [undefined, ['own'], WORDS]);
});

test('#6149 the words of a smaller statement do not count for a larger one', () => {
  const { book, of } = bookWith();
  book.borne(PROOF, ID, '5', WORDS);
  book.take(PROOF, of({ locked: { amountMsat: '7', sigs: [] } }));
  assert.deepEqual([book.held(PROOF, ID).locked.amountMsat, book.held(PROOF, ID).words], ['7', undefined]);
  assert.equal(book.borne(PROOF, ID, '5', WORDS), false);
});
