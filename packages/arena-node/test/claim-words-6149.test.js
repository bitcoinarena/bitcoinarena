// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6149: the holders' words on a claim they cannot judge alike, their attestations of what was locked (spec ruling 20636), and what a seat's
// book makes of both. No server, a clock held here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { createClaimWords } from '../src/claim-words.js';
import { createSlashClaimBook } from '../src/served-file-claims.js';
import { slashClaimWordDigest, slashClaimLockedDigest } from '../../arena-protocol/src/served-file.js';
import { taggedHash, toHex } from '../../arena-protocol/src/hash.js';

const bytes = (tag, n) => taggedHash(`ARENA/test/${tag}`, new TextEncoder().encode(String(n)));
const holder = (n) => { const sk = bytes('Holder6149', n); return { sk, hex: toHex(schnorr.getPublicKey(sk)) }; };
const HOLDERS = [0, 1, 2, 3, 4, 5, 6].map(holder), PROOF = toHex(bytes('Proof', 1)), ID = toHex(bytes('Ticket', 1));
const wordBy = (h, id = ID) => ({ seat: h.hex, sig: toHex(schnorr.sign(slashClaimWordDigest({ slashId: PROOF, ticketId: id }), h.sk)) });
/** A statement as an attestation names it, and holder `h`'s attestation of it. */
const stated = (amountMsat, tag = amountMsat) => ({ amountMsat: String(amountMsat), hash: toHex(bytes('Statement', tag)) });
const attestBy = (h, l, id = ID) => ({ seat: h.hex, sig: toHex(schnorr.sign(slashClaimLockedDigest({ slashId: PROOF, ticketId: id, statement: l.hash, lockedMsat: l.amountMsat }), h.sk)) });

/** The words as seat `me` gathers them: `answers` holder number -> what POST /slash-claim says there. Seven holders, five sign, unless `shares` or `keys` say otherwise. */
function wordsAt(me, answers = {}, { shares = [1, 1, 1, 1, 1, 1, 1], need = 5, keys, now } = {}) {
  const asked = [];
  const w = createClaimWords({ me: HOLDERS[me].hex, sign: (d) => schnorr.sign(d, HOLDERS[me].sk), verify: (sig, d, key) => schnorr.verify(sig, d, key), ...(now && { now }),
    bearersOf: async () => keys ?? [{ shares: new Map(shares.map((n, i) => [HOLDERS[i].hex, n])), need }],
    basesOf: async () => new Map(HOLDERS.map((h, i) => [h.hex, String(i)])),
    post: async (base) => { asked.push(Number(base)); const said = answers[base]; if (said instanceof Error) throw said; return said ?? { ok: false }; } });
  return { ...w, asked };
}
const ask = { id: ID, claim: {}, own: true };

test('#6149 words decide a claim from the signing threshold of shares on, each seat\'s once, over the slash and the ticket and no amount', async () => {
  const w = wordsAt(0), [a, b, c, d, e] = HOLDERS;
  const decided = async (words, at = w) => (await at.decisive(PROOF, ID, words))?.length ?? null;
  assert.equal(await decided([a, b, c, d, e].map((h) => wordBy(h))), 5);
  assert.equal(await decided([a, b, c, d].map((h) => wordBy(h))), null);
  assert.equal(await decided([a, b, c, d, d].map((h) => wordBy(h))), null);
  assert.equal(await decided([...[a, b, c, d].map((h) => wordBy(h)), wordBy(holder('stranger'))]), null);
  assert.equal(await decided([...[a, b, c, d].map((h) => wordBy(h)), wordBy(e, toHex(bytes('Ticket', 2)))]), null);
  assert.equal(await decided([...[a, b, c, d].map((h) => wordBy(h)), attestBy(e, stated(5))]), null, 'an attestation is no word');
  assert.equal(await decided([a, b, c].map((h) => wordBy(h)), wordsAt(0, {}, { shares: [2, 2, 1, 1, 1, 0, 0] })), 3, 'shares count, not seats');
});

test('#6149 an amount is attested by one share more than a payout can do without, all over one statement: two of seven move nobody, three do', async () => {
  const w = wordsAt(6), [a, b, c] = HOLDERS, five = stated(5);
  const amount = async (locked, at = w, o) => (await at.attested(PROOF, ID, locked, o))?.amountMsat ?? null;
  assert.equal(await amount({ ...five, attests: [a, b].map((h) => attestBy(h, five)) }), null, 'the two dishonest of seven name no amount');
  const three = [a, b, c].map((h) => attestBy(h, five));
  assert.deepEqual(await w.attested(PROOF, ID, { ...five, sigs: ['unread'], attests: three }), { ...five, sigs: [], attests: three });
  assert.equal(await amount({ ...five, attests: [a, b, b].map((h) => attestBy(h, five)) }), null, 'a holder counts once');
  assert.equal(await amount({ ...five, attests: [attestBy(a, five), attestBy(b, five), attestBy(holder('stranger'), five)] }), null);
  assert.equal(await amount({ ...five, attests: [attestBy(a, five), attestBy(b, five), attestBy(c, stated(5, 'another'))] }), null, 'another statement that carries the same amount');
  assert.equal(await amount({ ...five, attests: [attestBy(a, five), attestBy(b, five), attestBy(c, stated(7))] }), null, 'a larger statement attests no smaller one');
  assert.equal(await amount({ ...five, amountMsat: '6', attests: [a, b, c].map((h) => attestBy(h, five)) }), null, 'the amount is signed with the hash');
  assert.equal(await amount({ ...five, attests: [a, b, c].map((h) => attestBy(h, five, toHex(bytes('Ticket', 2)))) }), null);
  assert.equal(await amount({ ...five, attests: [a, b, c].map((h) => wordBy(h)) }), null, 'a word is no attestation');
  assert.equal(await amount({ ...five, attests: [attestBy(a, five)] }, wordsAt(6, {}, { shares: [3, 1, 1, 1, 1, 0, 0] })), '5', 'shares count, not seats');
  const bad = attestBy(a, stated(9));
  assert.equal(await amount({ ...five, attests: [bad, ...[a, b, c].map((h) => attestBy(h, five))] }), null, 'one sender\'s list ends at its first bad one');
  assert.equal(await amount({ ...five, attests: [{ ...bad, seat: HOLDERS[3].hex }, ...[a, b, c].map((h) => attestBy(h, five))] }, w, { every: true }), '5', 'a list of several senders does not');
  const two = [{ shares: new Map([a, b, c].map((h) => [h.hex, 1])), need: 3 }, { shares: new Map(HOLDERS.map((h) => [h.hex, 1])), need: 5 }];
  assert.equal(await amount({ ...five, attests: [attestBy(a, five)] }, wordsAt(6, {}, { keys: two })), '5', 'several census keys: the holders of any one of them');
});

test('#6149 a gathering ends with the words or without, or unknown where the holders are not read; a seat that read the statement itself takes no amount from it', async () => {
  const word = (i) => ({ ok: true, word: wordBy(HOLDERS[i]) });
  assert.equal((await wordsAt(0, { 1: word(1), 2: word(2), 3: word(3), 4: word(4) }).gather(PROOF, ask)).words.length, 5);
  assert.deepEqual(await wordsAt(0, { 1: word(1), 2: word(2), 3: word(3), 4: { ok: true, word: wordBy(HOLDERS[4], toHex(bytes('Ticket', 2))) } }).gather(PROOF, ask), { words: null, locked: null });
  assert.deepEqual(await wordsAt(0, { 1: word(1), 2: word(2), 3: word(3), 4: word(4) }).gather(PROOF, { ...ask, own: false }), { words: null, locked: null }, 'a seat that took it on words gives none');
  const five = stated(5), saying = (i, l = five) => ({ ...word(i), attest: { ...attestBy(HOLDERS[i], l), ...l } });
  const read = await wordsAt(0, { 1: saying(1), 2: saying(2), 3: saying(3), 4: saying(4) }).gather(PROOF, ask);
  assert.deepEqual([read.words.map((x) => x.seat), read.locked], [[0, 1, 2, 3, 4].map((i) => HOLDERS[i].hex), null]);
  assert.equal(await wordsAt(0, {}, { keys: [] }).gather(PROOF, ask), null);
});

test('#6149 a seat that cannot read the statement gathers the largest one that enough holders attest, whoever stays silent', async () => {
  const five = stated(5), seven = stated(7), nine = stated(9), blind = { ...ask, own: false };
  const says = (i, l) => ({ ok: true, word: wordBy(HOLDERS[i]), attest: { ...attestBy(HOLDERS[i], l), ...l } });
  const locked = async (answers) => (await wordsAt(6, answers).gather(PROOF, blind)).locked;
  assert.equal(await locked({ 0: says(0, seven), 1: says(1, seven) }), null, 'two attestations move no holder');
  const three = await locked({ 0: says(0, seven), 1: says(1, seven), 2: says(2, seven) });
  assert.deepEqual({ ...three, attests: three.attests.map((x) => x.seat) }, { ...seven, sigs: [], attests: [0, 1, 2].map((i) => HOLDERS[i].hex) }, 'three do, and four silent ones change nothing');
  assert.equal((await locked({ 0: says(0, five), 1: says(1, five), 2: says(2, five), 3: says(3, seven), 4: says(4, seven), 5: says(5, seven) })).amountMsat, '7', 'the largest of two');
  assert.equal((await locked({ 0: says(0, five), 1: says(1, five), 2: says(2, five), 3: says(3, nine), 4: says(4, nine) })).amountMsat, '5', 'two name no larger one');
  assert.equal(await locked({ 0: says(0, five), 1: says(1, seven), 2: says(2, nine) }), null, 'three statements, one holder each');
  const forged = { ok: true, attest: { ...attestBy(HOLDERS[2], five), ...seven } };
  assert.equal(await locked({ 0: says(0, seven), 1: says(1, seven), 2: forged }), null, 'an attestation of another statement is none of this one');
});

test('#6149 a holder that let one gathering run into its time limit does not hold up the next', async () => {
  let clock = 1000;
  const slow = Object.assign(new Error('too late'), { name: 'TimeoutError' }), w = wordsAt(0, { 3: slow }, { now: () => clock });
  await w.gather(PROOF, ask);
  await w.gather(PROOF, ask);
  assert.deepEqual(w.asked, [1, 2, 3, 4, 5, 6, 1, 2, 4, 5, 6]);
  clock += 30000;
  await w.gather(PROOF, ask);
  assert.deepEqual(w.asked.slice(11), [1, 2, 3, 4, 5, 6]);
});

/** A book with one settled claim in it, and what it sent. */
function bookWith(claim = {}) {
  const db = openStore(':memory:'), t = { now: 1_000_000 }, sent = [];
  const book = createSlashClaimBook({ db, peers: () => [{ base: 'http://peer' }], settleMs: 1000, gapMs: 0, now: () => t.now, fetchFn: async (_, o) => { sent.push(JSON.parse(o.body)); return {}; } });
  const of = (o = {}) => ({ ticket: { id: ID }, payTo: 'aa', sig: 'bb', atMs: 5, stamp: { seat: 'cc', atMs: 5, sig: 'dd' }, raw: { ticket: { id: ID }, sigs: [] }, locked: { amountMsat: '5', sigs: [] }, ...claim, ...o });
  book.take(PROOF, of());
  t.now += 2000;
  return { book, t, sent, of, listed: (asked) => book.claims(PROOF, asked).filter((c) => !c.apart).length, at: (asked) => book.claims(PROOF, asked)[0].lockedMsat };
}
const WORDS = HOLDERS.slice(0, 5).map((h) => wordBy(h));
const theirs = new Map([[ID, { atMs: 5, payTo: 'aa', sig: 'bb', lockedMsat: '5' }]]), none = new Map();

test('#6149 a claim without the holders\' words is in no list and required of no asker, and one whose asker has it is', () => {
  const { book, listed } = bookWith(), restsOn = book.wire(PROOF, [ID]);
  assert.equal(book.unborne(PROOF, restsOn, none).length, 1, 'to be asked for before it is insisted on');
  assert.equal(book.borne(PROOF, ID, null), false);
  assert.deepEqual([listed(null), listed(none), listed(theirs)], [0, 0, 1]);
  assert.deepEqual([book.unborne(PROOF, restsOn, none), book.refusal(PROOF, restsOn, { asked: none, why: null })], [[], null]);
});

test('#6149 a claim alone is asked for again after a minute, then twice as long each time up to an hour', () => {
  const { book, t } = bookWith(), waits = [];
  for (let k = 0; k < 9; k++) {
    book.borne(PROOF, ID, null);
    let ms = 0;
    while (!book.aloneDue(PROOF).length) { ms += 60e3; t.now += 60e3; }
    waits.push(ms / 60e3);
  }
  assert.deepEqual(waits, [1, 2, 4, 8, 16, 32, 60, 60, 60]);
});

test('#6149 once the holders decide a claim alone it is listed, required, and passed on with their words', () => {
  const { book, listed, sent, t } = bookWith(), restsOn = book.wire(PROOF, [ID]);
  book.borne(PROOF, ID, null);
  t.now += 2000;
  assert.equal(book.borne(PROOF, ID, WORDS), true);
  assert.deepEqual([listed(null), listed(none)], [1, 1]);
  assert.deepEqual(book.unborne(PROOF, restsOn, none), []);
  assert.match(book.refusal(PROOF, restsOn, { asked: none, why: null }).why, /^this seat holds a claim your list leaves out/);
  assert.deepEqual(sent.at(-1).words, WORDS);
  book.borne(PROOF, ID, null);
  assert.equal(listed(null), 1, 'a later gathering that found fewer takes nothing back');
});

test('#6149 a statement that grows opens no claim again: the words stay, and a claim alone stays alone', () => {
  const { book, of, listed } = bookWith();
  book.borne(PROOF, ID, WORDS);
  book.take(PROOF, of({ locked: { amountMsat: '7', sigs: [] } }));
  assert.deepEqual([book.held(PROOF, ID).locked.amountMsat, book.held(PROOF, ID).words, listed(null)], ['7', WORDS, 1]);
  const alone = bookWith();
  alone.book.borne(PROOF, ID, null);
  alone.book.take(PROOF, alone.of({ locked: { amountMsat: '7', sigs: [] } }));
  assert.deepEqual([alone.book.held(PROOF, ID).locked.amountMsat, !!alone.book.held(PROOF, ID).alone, alone.listed(null), alone.book.aloneDue(PROOF).length], ['7', true, 0, 0], 'asked for again by its own time');
});

test('#6149 no list is built with a claim below the statement held, alone or not, and the refusal hands the larger one back', () => {
  for (const words of [WORDS, null]) {
    const { book, of, t, at } = bookWith();
    book.borne(PROOF, ID, words);
    book.take(PROOF, of({ locked: { amountMsat: '7', sigs: ['seats'] } }));
    assert.equal(at(theirs), '7', 'at once: the settle window is for a claim\'s version, not for what was locked');
    assert.deepEqual(book.unborne(PROOF, [], theirs), [], 'the amount needs no words');
    const refusal = book.refusal(PROOF, [], { asked: theirs, why: null });
    assert.match(refusal.why, /^this seat holds a claim your list leaves out or has worse/);
    assert.deepEqual(refusal.claims.map((c) => c.locked), [{ amountMsat: '7', sigs: ['seats'] }], 'also where the larger statement took it out of this seat\'s own list');
    assert.equal(book.refusal(PROOF, [], { asked: new Map([[ID, { ...theirs.get(ID), lockedMsat: '7' }]]), why: null }), null);
  }
});

test('#6149 a claim taken on the holders\' words has no amount until holders attest one: it is in no list, and asked for again', () => {
  const five = { ...stated(5), sigs: [], attests: ['a', 'b', 'c'] };
  const { book, of, listed, at } = bookWith({ words: WORDS, byWords: true, locked: null });
  assert.deepEqual([listed(null), listed(none), book.claims(PROOF)[0].apart, book.unborne(PROOF, book.wire(PROOF, [ID]), none)], [0, 0, true, []]);
  assert.equal(book.aloneDue(PROOF).length, 1, 'nobody was asked about it yet, as after a restart: it is due for asking by itself');
  assert.equal(book.borne(PROOF, ID, WORDS), false, 'the words alone are not all it waits for');
  assert.deepEqual([!!book.held(PROOF, ID).alone, book.aloneDue(PROOF).length], [true, 0], 'asked just now: again by its own time');
  book.take(PROOF, of({ locked: five }));
  assert.deepEqual([listed(null), at(null), book.held(PROOF, ID).alone, book.wire(PROOF, [ID])[0].locked], [1, '5', undefined, five]);
  assert.equal(book.borne(PROOF, ID, null), true);
});

test('#6149 this seat\'s own judgement replaces what it took from the holders: of the ticket, and of a statement no smaller', () => {
  const five = { ...stated(5), sigs: [], attests: ['a', 'b', 'c'] }, read = { ...stated(5), sigs: ['seats'] };
  const { book, of } = bookWith({ words: WORDS, byWords: true, locked: five });
  book.take(PROOF, of({ byWords: true, locked: { ...read, amountMsat: '4' } }));
  assert.deepEqual([book.held(PROOF, ID).byWords, book.held(PROOF, ID).locked], [true, five]);
  book.take(PROOF, of({ atMs: 4, words: undefined, byWords: undefined, locked: { ...read, amountMsat: '4' }, raw: { ticket: { id: ID }, sigs: ['own'] } }));
  assert.deepEqual([book.held(PROOF, ID).atMs, book.held(PROOF, ID).byWords, book.held(PROOF, ID).raw.sigs, book.held(PROOF, ID).locked, book.held(PROOF, ID).words], [4, undefined, ['own'], five, WORDS]);
  book.take(PROOF, of({ words: undefined, byWords: undefined, locked: read }));
  assert.deepEqual(book.held(PROOF, ID).locked, read, 'the statement it read itself, which it can attest');
});
