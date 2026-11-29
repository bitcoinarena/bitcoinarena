// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 bypass of #1472 (kanban #3685): ordinal-numbered seeds ("1st abandon 2nd ..."),
// connector "and", CamelCase seeds with prefixes/connectors/non-English words, and literal
// \n / \r\n / \t escape-joined seeds (e.g. from a JSON export) must be scrubbed without
// false positives on normal English prose.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openFeedbackStore, scrubKeys, FEEDBACK_KIND } from '../src/feedback-store.js';
import { feedbackDecide } from '../src/faucet.js';
import { redact } from '../src/log-level.js';
import { eventId } from '../src/nostr-relay.js';

const hex = (b) => Buffer.from(b).toString('hex');
const key = (n) => {
  const secret = new Uint8Array(32).fill(n);
  return { secret, pubkey: hex(schnorr.getPublicKey(secret)) };
};
const signed = (k, content, tags = [['t', 'bug']]) => {
  const e = { pubkey: k.pubkey, created_at: Math.floor(Date.now() / 1000), kind: FEEDBACK_KIND, tags, content };
  e.id = eventId(e);
  e.sig = hex(schnorr.sign(Buffer.from(e.id, 'hex'), k.secret));
  return e;
};
const STEPS = ' Steps: opened the lobby, joined a round, watched the screen and waited.';

function shown(text, n) {
  const store = openFeedbackStore(':memory:');
  const e = signed(key(n), JSON.stringify({ happened: text + STEPS, expected: 'my funds stay mine' }));
  const r = store.take(e);
  assert.equal(r.ok, true, JSON.stringify(r));
  const kept = store.report(e.id).happened;
  const post = feedbackDecide({ text: text + STEPS }, []);
  return { kept, post: String(post.text || ''), logged: redact(text) };
}

const ord = (i) => {
  const n = i + 1;
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  return `${n}${['th', 'st', 'nd', 'rd'][n % 10] || 'th'}`;
};

const W12 = 'abandon ability able about above absent absorb abstract absurd abuse access accident'.split(' ');
const W24 = [...W12, ...'account accuse achieve acid acoustic acquire across act action actor actress actual'.split(' ')];
const ARRIVE12 = 'arrive arrow art artefact artist artwork ask aspect assault asset assist assume'.split(' ');
const IT12 = ['andrea', 'anello', 'angelo', 'angolare', 'angusto', 'anima', 'annegare', 'annidato', 'anno', 'annuncio', 'anonimo', 'anticipo'];

test('wf1489-13 #3685 ordinal-numbered seeds are removed from report, chat post and logs', () => {
  const forms = [
    ['ordinals basic', W12.map((w, i) => `${ord(i)} ${w}`).join(' '), 'absorb'],
    ['ordinals arrive', ARRIVE12.map((w, i) => `${ord(i)} ${w}`).join(' '), 'aspect'],
    ['ordinals colon', W12.map((w, i) => `${ord(i)}: ${w}`).join(', '), 'absorb'],
    ['ordinals upper', W12.map((w, i) => `${ord(i).toUpperCase()}. ${w}`).join(' '), 'absorb'],
    ['ordinals grid', W12.map((w, i) => `${ord(i)}\n${w}`).join('\n'), 'absorb'],
    ['ordinals 24', W24.map((w, i) => `${ord(i)} ${w}`).join(' '), 'acquire'],
  ];
  forms.forEach(([name, v, mark], idx) => {
    const { kept, post, logged } = shown(`my seed: ${v} - restore failed`, 10 + idx);
    assert.ok(!kept.includes(mark), `kept report still shows ${name}: ${kept.slice(0, 120)}`);
    assert.ok(!post.includes(mark), `chat post still shows ${name}: ${post.slice(0, 120)}`);
    assert.ok(!logged.includes(mark), `log redact still shows ${name}: ${logged.slice(0, 120)}`);
  });
  assert.equal(scrubKeys(`my seed: ${W12.map((w, i) => `${ord(i)} ${w}`).join(' ')} - lost`), 'my seed: [removed] - lost');
});

test('wf1489-13 #3685 literal \\n, \\r\\n and \\t escape-joined seeds are removed', () => {
  const forms = [
    ['literal \\n', W12.join('\\n'), 'absorb'],
    ['literal \\r\\n', W12.join('\\r\\n'), 'absorb'],
    ['literal \\t', W12.join('\\t'), 'absorb'],
    ['json quoted \\n', `"${W12.join('\\n')}"`, 'absorb'],
    ['ordinal + literal \\n', W12.map((w, i) => `${ord(i)} ${w}`).join('\\n'), 'absorb'],
    ['literal \\n with n/r/t words', [...W12.slice(0, 9), 'near', 'real', 'tree'].join('\\n'), 'absorb'],
    ['bare backslash with n/r/t words', [...W12.slice(0, 9), 'near', 'real', 'tree'].join('\\'), 'absorb'],
  ];
  forms.forEach(([name, v, mark], idx) => {
    const { kept, post, logged } = shown(`export: ${v} end`, 30 + idx);
    assert.ok(!kept.includes(mark), `kept report still shows ${name}: ${kept.slice(0, 120)}`);
    assert.ok(!post.includes(mark), `chat post still shows ${name}: ${post.slice(0, 120)}`);
    assert.ok(!logged.includes(mark), `log redact still shows ${name}: ${logged.slice(0, 120)}`);
  });
});

test('wf1489-13 #3685 connector "and" bridges seed runs without counting as a seed word or typo', () => {
  const typoBeforeAnd = [...W12.slice(0, 10), 'acces'];
  const forms = [
    ['and before last', `${W12.slice(0, 11).join(', ')}, and ${W12[11]}`, 'absorb'],
    ['and between every word', W12.join(' and '), 'absorb'],
    ['typo adjacent to and', `${typoBeforeAnd.join(', ')}, and ${W12[11]}`, 'absorb'],
    ['italian with and', `${IT12.slice(0, 11).join(', ')}, and ${IT12[11]}`, 'annegare'],
    ['real seed containing then and word', [...W12.slice(0, 10), 'then', 'word'].join(' '), 'absorb'],
  ];
  forms.forEach(([name, v, mark], idx) => {
    const { kept, post, logged } = shown(`my seed: ${v} - restore failed`, 50 + idx);
    assert.ok(!kept.includes(mark), `kept report still shows ${name}: ${kept.slice(0, 120)}`);
    assert.ok(!post.includes(mark), `chat post still shows ${name}: ${post.slice(0, 120)}`);
    assert.ok(!logged.includes(mark), `log redact still shows ${name}: ${logged.slice(0, 120)}`);
  });
  // 11 BIP39 words + "and" is still only 11 seed words and must NOT be scrubbed
  const elevenWithAnd = `${W12.slice(0, 10).join(', ')}, and ${W12[10]}`;
  assert.equal(scrubKeys(elevenWithAnd), elevenWithAnd);
});

test('wf1489-13 #3685 CamelCase seeds (plain, prefixed, with "and", 4-letter prefixes, non-English) are removed', () => {
  const cap = (w) => w[0].toUpperCase() + w.slice(1);
  const forms = [
    ['PascalCase', W12.map(cap).join(''), 'Absorb'],
    ['lowerCamelCase', W12[0] + W12.slice(1).map(cap).join(''), 'Absorb'],
    ['prefixed CamelCase', `myPhrase${W12.map(cap).join('')}`, 'Absorb'],
    ['CamelCase with And', `${W12.slice(0, 11).map(cap).join('')}And${cap(W12[11])}`, 'Absorb'],
    ['CamelCase 4-letter prefixes', W12.map((w) => cap(w.slice(0, 4))).join(''), 'Abso'],
    ['Italian CamelCase', IT12.map(cap).join(''), 'Annegare'],
  ];
  forms.forEach(([name, v, mark], idx) => {
    const { kept, post, logged } = shown(`backup ${v} failed`, 70 + idx);
    assert.ok(!kept.includes(mark), `kept report still shows ${name}: ${kept.slice(0, 120)}`);
    assert.ok(!post.includes(mark), `chat post still shows ${name}: ${post.slice(0, 120)}`);
    assert.ok(!logged.includes(mark), `log redact still shows ${name}: ${logged.slice(0, 120)}`);
  });
});

test('wf1489-13 #3685 normal English prose with ordinals, "and", escapes and CamelCase stays intact', () => {
  const prose = [
    'On the 1st day of the 2nd round, the 3rd player took 4th place and claimed the prize.',
    'Step 1st: open the lobby. Step 2nd: join a round. Step 3rd: wait and check the balance.',
    'Logs showed error\\nline two\\nline three\\twith tabs\\r\\nand a final line in the output.',
    'Check the 1st, 2nd, 3rd, 4th, 5th, 6th, 7th, 8th, 9th, 10th, 11th, and 12th items in the list.',
    'The withdraw button did nothing when I clicked it twice after the round closed again today.',
    'First I opened the wallet, then I checked my balance, and then I tried to send funds.',
    'KindOfLongCamelCaseWordThatIsNotAKeyAtAll and anotherOrdinaryCamelCaseIdentifier.',
    W12.slice(0, 11).map((w, i) => `${ord(i)} ${w}`).join(' '),
    W12.slice(0, 11).join('\\n'),
  ];
  for (const s of prose) {
    assert.equal(scrubKeys(s), s, `false positive on prose: ${s}`);
    assert.equal(redact(s), s, `redact false positive on prose: ${s}`);
  }
});
