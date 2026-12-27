// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6940: one signature for a list of rounds - the question's one form, the hash of the rows, what the signature covers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { listQuestion, listingBounds, listingGames, lobbyListHash, lobbyListId, LOBBY_LIST_MOST_ROWS } from '../src/lobby-list.js';

const q = (s) => listQuestion(new URLSearchParams(s)), A = 'aa'.repeat(32), B = 'bb'.repeat(32);
const sha = (...b) => { const h = createHash('sha256'); for (const x of b) h.update(x); return h.digest(); };

test('#6940 one list has one question: order, case, escapes and unknown words do not change it, every value that is read does', () => {
  const page = `next=8&compact=1&games=${A},${B}`;
  assert.equal(q(page), page, 'the page\'s own ask is its question');
  for (const same of [`games=${B},${A}&compact=1&next=8`, `games=${B}%2C${A.toUpperCase()}&next=8&compact=1`, `${page}&probe=1`, `${page}&form=2`, `${page}&games=${A}`, `${page},nothex,${A}`]) assert.equal(q(same), page, same);
  assert.equal(new Set(['', 'all=1', 'next=1', 'next=8', 'ahead=900000', 'next=1&ahead=900000', 'compact=1', `games=${A}`, `games=${B}`].map(q)).size, 9);
  assert.equal(q('ahead=50h&next=1'), 'next=1&ahead=180000000');
  assert.equal(q('games=nothex'), '', 'nothing well-formed named: every game');
});

test('#6940 asked by its question, the seat lists what the address asked, and the question of a question is itself', () => {
  const some = (v) => [null, ...v];
  for (const all of some(['1', '0'])) for (const next of some(['', '0', '8', '00000012', '64', '10000', '99999999999999999999', '-1', 'x'])) {
    for (const ahead of some(['', '0', '900000', '50h', '8760h', '99999999999999999999', 'soon'])) for (const games of some(['', 'x', A, `${B},${A},${A}`, Array.from({ length: 20 }, (_, i) => String(i).padStart(64, '0')).join(',')])) {
      const p = new URLSearchParams(); for (const [k, v] of Object.entries({ all, next, ahead, games })) if (v !== null) p.set(k, v);
      const one = listQuestion(p), o = new URLSearchParams(one);
      assert.deepEqual(listingBounds(o, 5), listingBounds(p, 5), `${p} -> ${one}`); assert.deepEqual(listingGames(o), listingGames(p)); assert.equal(listQuestion(o), one);
    }
  }
});

test('#6940 the rows\' hash: every id with the hash of its line, by ascending id, in whatever order they came; a list that is not one is refused', () => {
  const a = { id: A, line: `{"id":"${A}","n":"é\u{1f3ae}"}` }, b = { id: B, line: `{"id":"${B}"}` };
  const want = sha(Buffer.from(A, 'hex'), sha(a.line), Buffer.from(B, 'hex'), sha(b.line)).toString('hex'), hex = (rows) => Buffer.from(lobbyListHash(rows)).toString('hex');
  assert.equal(hex([a, b]), want); assert.equal(hex([b, a]), want);
  assert.equal(hex([{ ...a, line: new TextEncoder().encode(a.line) }, b]), want, 'a line\'s bytes as they came');
  assert.notEqual(hex([{ ...a, line: `${a.line} ` }, b]), want); assert.notEqual(hex([a]), want);
  assert.equal(hex([]), sha('').toString('hex'));
  assert.throws(() => lobbyListHash([a, a]), /once/); assert.throws(() => lobbyListHash([{ ...a, id: A.toUpperCase() }]), /small hex/); assert.throws(() => lobbyListHash([{ line: '' }]), /small hex/);
  assert.throws(() => lobbyListHash(Array.from({ length: LOBBY_LIST_MOST_ROWS + 1 }, (_, i) => ({ id: String(i).padStart(64, '0'), line: '' }))), /at most/);
});

test('#6940 the signature covers every word of the head', () => {
  const head = { nodePubkey: new Uint8Array(32).fill(1), nowMs: '1790600000000', builtMs: 1790600000500, question: 'next=8', rows: 3, listHash: new Uint8Array(32).fill(2) };
  const id = (x) => Buffer.from(lobbyListId({ ...head, ...x })).toString('hex'), seen = new Set([id({})]);
  for (const x of [{ nodePubkey: new Uint8Array(32).fill(3) }, { nowMs: 1790600000001 }, { builtMs: 1790600000501 }, { question: 'next=9' }, { rows: 4 }, { listHash: new Uint8Array(32).fill(4) }]) seen.add(id(x));
  assert.equal(seen.size, 7); assert.equal(id({ nowMs: 1790600000000n }), id({}), 'the same time as text, number or bigint');
  assert.throws(() => lobbyListId({ ...head, rows: -1 })); assert.throws(() => lobbyListId({ ...head, listHash: null })); assert.throws(() => lobbyListId({ ...head, nodePubkey: 'aa' }));
});
